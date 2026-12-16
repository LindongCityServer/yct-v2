import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { appPath } from '../../../../../lib/app-paths';
import { createMaterialShareLink } from '../../../../../lib/material-share-link-workflow';
import { resolvePublicSiteOrigin } from '../../../../../lib/request-site-url';
import { readRuntimeConfig } from '../../../../../lib/runtime-config';
import { qqBotSignatureReplayGuard } from '../../../../../lib/qq-bot-signature';
import {
  QQ_BOT_MATERIAL_RENDER_TIMEOUT_MS,
  QQ_BOT_MATERIAL_SIGNATURE_HEADER,
  QqBotMaterialError,
  consumeQqBotMaterialRateLimit,
  readQqBotMaterialSecret,
  renderQqBotMaterial,
  tryAcquireQqBotMaterialRenderSlot,
  verifyQqBotMaterialSignature,
  type QqBotMaterialRenderProgress,
  type QqBotMaterialRenderRequest,
} from '../../../../../lib/qq-bot-material';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * QQ 机器人内部物料渲染接口：`POST /api/qq-bot/materials/render`。
 *
 * 鉴权（机器人 → 网页端）：
 * - 请求头 `x-yct-bot-signature: <unix秒>.<nonce>.<hex签名>`；
 * - 签名 = HMAC-SHA256(secret, `<unix秒>.<nonce>.<sha256(原始请求体) hex>`)；
 * - secret 读 `YCT_QQ_MATERIAL_SECRET`（兼容 `QQ_BOT_MATERIAL_SECRET`），时间窗 ±60 秒；
 * - 同一 `<时间戳>.<nonce>` 在时间窗内只接受一次，重复请求返回 `invalid_signature`。
 *
 * 限流：进程内全局 60 次/分钟、渲染并发 2。
 * 响应按方案 4.3：出图后立即写入分享记录，返回 shareId / shareUrl 供机器人卡片生成二维码。
 */
const maximumRequestBodyBytes = 8 * 1024;

interface QqBotMaterialErrorBody {
  ok: false;
  error: string;
  message: string;
  retryAfterSeconds?: number;
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  const secret = readQqBotMaterialSecret();
  if (!secret) {
    console.error('[qq-bot-material] 未配置 YCT_QQ_MATERIAL_SECRET，拒绝物料渲染请求。');
    return jsonError(403, 'invalid_signature', '物料渲染接口未配置签名密钥。');
  }

  const declaredLength = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLength) && declaredLength > maximumRequestBodyBytes) {
    return jsonError(400, 'invalid_request', '请求体过大。');
  }

  let bodyText: string;
  try {
    bodyText = await request.text();
  } catch {
    return jsonError(400, 'invalid_request', '请求体读取失败。');
  }
  if (bodyText.length > maximumRequestBodyBytes) {
    return jsonError(400, 'invalid_request', '请求体过大。');
  }

  const verification = verifyQqBotMaterialSignature({
    secret,
    signature: request.headers.get(QQ_BOT_MATERIAL_SIGNATURE_HEADER),
    body: bodyText,
    replayGuard: qqBotSignatureReplayGuard,
  });
  if (!verification.ok) {
    console.warn(`[qq-bot-material] 签名校验失败：${verification.reason}。`);
    return jsonError(
      403,
      'invalid_signature',
      verification.reason === 'expired'
        ? '签名已过期，请检查机器人与本机的时钟偏差。'
        : verification.reason === 'replayed'
          ? '签名已被使用过，请重新发起请求。'
          : '签名校验失败。',
    );
  }

  const rateLimit = consumeQqBotMaterialRateLimit();
  if (!rateLimit.allowed) {
    return jsonError(429, 'rate_limited', '物料渲染请求过于频繁，请稍后重试。', {
      retryAfterSeconds: rateLimit.retryAfterSeconds,
    });
  }
  const release = tryAcquireQqBotMaterialRenderSlot();
  if (!release) {
    return jsonError(429, 'rate_limited', '物料渲染并发已满，请稍后重试。', {
      retryAfterSeconds: 1,
    });
  }

  const requestId = randomUUID();
  const stageMs: Record<string, number> = {};
  let stage = 'validate';
  let stageStartedAt = Date.now();
  let progress: QqBotMaterialRenderProgress | undefined;
  const recordStageTime = () => {
    const now = Date.now();
    stageMs[stage] = (stageMs[stage] ?? 0) + now - stageStartedAt;
    stageStartedAt = now;
  };
  const enterStage = (nextStage: string) => {
    recordStageTime();
    stage = nextStage;
  };
  const renderController = new AbortController();
  // 必须小于机器人侧 QQ_BOT_MATERIAL_TIMEOUT_MS（默认 20 s）：服务端先超时，
  // 机器人才能拿到可读的 504 render_timeout，而不是统一显示「物料生成超时了」。
  const renderTimeoutMs = QQ_BOT_MATERIAL_RENDER_TIMEOUT_MS;
  let renderTimedOut = false;
  let rejectRenderDeadline: ((error: unknown) => void) | undefined;
  const renderDeadline = new Promise<never>((_resolve, reject) => {
    rejectRenderDeadline = reject;
  });
  const renderTimeout = setTimeout(() => {
    renderTimedOut = true;
    renderController.abort();
    rejectRenderDeadline?.(new QqBotMaterialError('render_timeout', '物料生成超时，请稍后重试。'));
  }, renderTimeoutMs);
  const abortOnClientClose = () => renderController.abort();
  request.signal.addEventListener('abort', abortOnClientClose, { once: true });

  try {
    let payload: unknown;
    try {
      payload = JSON.parse(bodyText);
    } catch {
      return jsonError(400, 'invalid_request', '请求体必须是合法的 JSON。');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return jsonError(400, 'invalid_request', '请求体必须是 JSON 对象。');
    }
    try {
      const renderPromise = renderQqBotMaterial(payload as QqBotMaterialRenderRequest, {
        signal: renderController.signal,
        onProgress(next) {
          enterStage(next.stage);
          progress = next;
        },
      });
      // 双保险：即使某个底层调用没有及时响应 abort，也保证在软超时内返回 504，
      // 不让机器人先超时、网页却还在占着渲染并发槽。
      const result = await Promise.race([renderPromise, renderDeadline]);
      // 分享是可选步骤：只等 1 秒，且不能超出整次请求的 18 秒预算。
      // 慢磁盘/写队列不能把已出好的图片拖到机器人 20 秒超时后，也不能继续占渲染槽。
      enterStage('share');
      let share: Awaited<ReturnType<typeof createMaterialShareLink>> | undefined;
      let shareTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const sharePromise = createMaterialShareLink({
          kind: result.kind,
          code: result.code,
          seed: result.seed,
          templateId: result.templateId,
          templateVersion: result.templateVersion,
          templateTitle: result.templateTitle,
          values: result.input,
          canvas: result.canvas,
          dataSource: result.source.kind,
          origin: 'bot',
          shareImageWatermark: false,
          networkName: result.source.name,
          licenseName: result.source.licenseName,
          licenseUrl: result.source.licenseUrl,
        });
        const shareDeadline = new Promise<never>((_resolve, reject) => {
          shareTimeout = setTimeout(() => reject(new Error('share_timeout')), 1_000);
        });
        // race 为迟到的成功/失败保留处理器；底层原子写入可完成，但不再阻塞响应。
        share = await Promise.race([sharePromise, shareDeadline, renderDeadline]);
      } catch (error) {
        console.warn(
          '[qq-bot-material]',
          JSON.stringify({
            event: 'material.share_failed',
            requestId,
            ms: Date.now() - stageStartedAt,
          }),
          error,
        );
      } finally {
        clearTimeout(shareTimeout);
      }
      const shareUrl = share
        ? new URL(
            appPath(`/m/${encodeURIComponent(result.slug)}/${share.link.id}`),
            resolvePublicSiteOrigin(request, readRuntimeConfig().siteUrl),
          ).toString()
        : undefined;
      recordStageTime();
      const elapsedMs = Date.now() - startedAt;
      logRenderResult({
        requestId,
        stage,
        stageMs,
        attempt: progress?.attempt,
        shareCreated: Boolean(share),
        ok: true,
        elapsedMs,
        payload,
        seed: result.seed,
        templateId: result.templateId,
        kind: result.kind,
        dataSource: result.source.kind,
        errorCode: undefined,
      });
      return NextResponse.json(
        {
          ok: true,
          seed: result.seed,
          code: result.code,
          shareId: share?.link.id,
          shareUrl,
          source: result.source,
          pngBase64: result.png.toString('base64'),
          widthPx: result.widthPx,
          heightPx: result.heightPx,
          card: result.card,
          template: {
            id: result.templateId,
            version: result.templateVersion,
            title: result.templateTitle,
            slug: result.slug,
          },
          // 分享记录需要「模板 + 字段值 + 画布」还原工作台；落库后仍随响应返回，方便排查。
          canvas: result.canvas,
          input: result.input,
        },
        {
          headers: {
            'Cache-Control': 'no-store, max-age=0',
            'X-Content-Type-Options': 'nosniff',
            'X-Robots-Tag': 'noindex',
            'X-Yct-Material-Request-Id': requestId,
          },
        },
      );
    } catch (error) {
      const elapsedMs = Date.now() - startedAt;
      const materialError =
        error instanceof QqBotMaterialError
          ? error
          : renderTimedOut
            ? new QqBotMaterialError('render_timeout', '物料生成超时，请稍后重试。')
            : new QqBotMaterialError('render_failed', '物料渲染失败，请稍后重试。');
      if (!(error instanceof QqBotMaterialError)) {
        console.error('[qq-bot-material] 渲染异常：', error);
      }
      recordStageTime();
      logRenderResult({
        requestId,
        stage,
        stageMs,
        attempt: progress?.attempt,
        ok: false,
        elapsedMs,
        payload,
        seed: progress?.seed,
        templateId: progress?.templateId,
        kind: undefined,
        dataSource: undefined,
        errorCode: materialError.code,
      });
      return jsonError(materialError.status, materialError.code, materialError.message, {
        requestId,
      });
    }
  } finally {
    clearTimeout(renderTimeout);
    request.signal.removeEventListener('abort', abortOnClientClose);
    release();
  }
}

function logRenderResult(input: {
  requestId: string;
  stage: string;
  stageMs: Record<string, number>;
  attempt?: number;
  shareCreated?: boolean;
  ok: boolean;
  elapsedMs: number;
  payload: unknown;
  seed: string | undefined;
  templateId: string | undefined;
  kind: string | undefined;
  dataSource: string | undefined;
  errorCode: string | undefined;
}): void {
  // 方案 4.10：只记结构化字段，不记录 QQ openid / session 原文。
  const record = isPlainObject(input.payload) ? input.payload : {};
  const log = {
    event: 'material.bot_render',
    requestId: input.requestId,
    stage: input.stage,
    stageMs: input.stageMs,
    attempt: input.attempt,
    shareCreated: input.shareCreated,
    ok: input.ok,
    kind: typeof record.kind === 'string' ? record.kind : input.kind,
    templateId: typeof record.templateId === 'string' ? record.templateId : input.templateId,
    dataSource: typeof record.dataSource === 'string' ? record.dataSource : input.dataSource,
    seed: input.seed,
    ms: input.elapsedMs,
    errorCode: input.errorCode,
  };
  if (input.ok) {
    console.log('[qq-bot-material]', JSON.stringify(log));
  } else {
    console.warn('[qq-bot-material]', JSON.stringify(log));
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function jsonError(
  status: number,
  error: string,
  message: string,
  extra: { retryAfterSeconds?: number; requestId?: string } = {},
): NextResponse<QqBotMaterialErrorBody> {
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex',
  };
  if (extra.retryAfterSeconds) {
    headers['Retry-After'] = String(extra.retryAfterSeconds);
  }
  if (extra.requestId) {
    headers['X-Yct-Material-Request-Id'] = extra.requestId;
  }
  return NextResponse.json<QqBotMaterialErrorBody>(
    {
      ok: false,
      error,
      message,
      ...(extra.retryAfterSeconds ? { retryAfterSeconds: extra.retryAfterSeconds } : {}),
    },
    { status, headers },
  );
}
