import {
  AssistantTtsError,
  MAXIMUM_TTS_BODY_BYTES,
  MAXIMUM_TTS_KEY_LENGTH,
  MAXIMUM_TTS_TEXT_LENGTH,
  normalizeAssistantTtsText,
  resolveAssistantTtsSiteAuth,
  synthesizeAssistantSpeech,
} from '../../../../lib/assistant/tts';
import {
  authorizeAssistantMediaRequest,
  resolveAssistantMediaProviderId,
} from '../../../../lib/assistant/media-auth';
import type { AssistantProviderId } from '../../../../lib/assistant/providers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const textEncoder = new TextEncoder();

interface TtsRequestBody {
  text?: unknown;
  providerId?: unknown;
  gender?: unknown;
  language?: unknown;
}

/**
 * LLM 语音合成入口（导航问一问 / 问一问朗读）。
 *
 * 请求：JSON `{ text, providerId?, gender?: 'auto'|'female'|'male', language?: 'auto'|'zh'|'yue'|'en' }`。
 * 成功：HTTP 200，原始 `audio/wav` 字节（`Cache-Control: no-store`、`X-Robots-Tag: noindex`）。
 * 失败：JSON `{ error: { code, message } }`。
 *
 * Key 与访问策略与 `/api/assistant/transcribe` 一致：
 * - 请求头带 `x-yct-provider-key`：使用访客自己的服务商（`x-yct-provider-id` 优先，其次 JSON
 *   `providerId`，缺省 DeepSeek）与 Key；匿名可用，不限流；
 * - 没有访客 Key：必须登录后才使用站点默认服务商 + 站点 Key；忽略请求头/请求体里的 providerId；
 *   同源校验 + 按 IP 限流（TTS 30 次/分钟，与 ASR 的 10 次/分钟分开计数）。
 */
export async function POST(request: Request) {
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAXIMUM_TTS_BODY_BYTES) {
    return jsonError(413, 'too_large', '语音合成请求内容过大。');
  }

  const visitorKey = request.headers.get('x-yct-provider-key')?.trim() ?? '';
  if (visitorKey.length > MAXIMUM_TTS_KEY_LENGTH) {
    return jsonError(401, 'invalid_key', '语音合成 Key 无效。');
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return jsonError(400, 'invalid_request', '请求格式不正确。');
  }
  if (textEncoder.encode(rawBody).byteLength > MAXIMUM_TTS_BODY_BYTES) {
    return jsonError(413, 'too_large', '语音合成请求内容过大。');
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return jsonError(400, 'invalid_request', '请求格式不正确。');
  }
  if (!isRecord(parsedBody)) {
    return jsonError(400, 'invalid_request', '请求格式不正确。');
  }
  const body: TtsRequestBody = parsedBody;

  // 访客自带 Key 时解析服务商（请求头优先于 JSON 字段，缺省 DeepSeek）；
  // 没有访客 Key 时不读取请求里的 providerId，站点默认服务商完全由服务端配置决定。
  let visitorProviderId: AssistantProviderId | undefined;
  if (visitorKey) {
    const resolvedProvider = resolveAssistantMediaProviderId({
      headerValue: request.headers.get('x-yct-provider-id'),
      bodyValue: body.providerId,
      defaultProviderId: 'deepseek',
    });
    if (!resolvedProvider.ok) {
      return jsonError(resolvedProvider.status, resolvedProvider.code, resolvedProvider.message);
    }
    visitorProviderId = resolvedProvider.providerId;
  }

  const auth = await authorizeAssistantMediaRequest({
    request,
    kind: 'tts',
    visitorKey,
    resolveSiteAuth: () => resolveAssistantTtsSiteAuth(),
  });
  if (!auth.ok) {
    return jsonError(auth.status, auth.code, auth.message, auth.headers ?? {});
  }

  const providerId =
    auth.source === 'visitor' ? (visitorProviderId ?? 'deepseek') : auth.providerId;

  const text = normalizeAssistantTtsText(body.text);
  if (!text) {
    return jsonError(400, 'invalid_request', '语音合成文本不能为空。');
  }
  if (text.length > MAXIMUM_TTS_TEXT_LENGTH) {
    return jsonError(
      400,
      'invalid_request',
      `语音合成文本最长 ${MAXIMUM_TTS_TEXT_LENGTH} 个字符。`,
    );
  }

  try {
    const result = await synthesizeAssistantSpeech({
      text,
      providerId,
      gender: body.gender,
      language: body.language,
      apiKey: auth.apiKey,
      signal: request.signal,
    });

    // 复制到独立的 ArrayBuffer，保证 Response 持有确定的字节范围。
    const audio = new Uint8Array(result.audio.byteLength);
    audio.set(result.audio);
    return new Response(audio.buffer, {
      status: 200,
      headers: {
        'Content-Type': 'audio/wav',
        'Content-Length': String(audio.byteLength),
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
      },
    });
  } catch (error) {
    if (error instanceof AssistantTtsError) {
      return jsonError(error.status, error.code, error.message);
    }
    return jsonError(502, 'provider_error', '语音合成服务暂不可用，请稍后再试。');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function jsonError(
  status: number,
  code: string,
  message: string,
  extraHeaders: Record<string, string> = {},
) {
  return Response.json(
    { error: { code, message } },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
        ...extraHeaders,
      },
    },
  );
}
