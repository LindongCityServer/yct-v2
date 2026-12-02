import {
  AssistantAsrError,
  MAXIMUM_ASR_AUDIO_BYTES,
  MAXIMUM_ASR_KEY_LENGTH,
  detectAssistantAsrAudioKind,
  resolveAssistantAsrApiKey,
  transcribeAssistantAudio,
} from '../../../../lib/assistant/asr';
import { consumeAssistantVoiceRateLimit } from '../../../../lib/assistant/voice-rate-limit';
import { readWebAssistantAccess } from '../../../../lib/assistant/web-access';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** multipart 边界和字段名会额外占一点体积，避免把正常录音误判成超限。 */
const maximumMultipartOverheadBytes = 256 * 1024;
const maximumKeyLength = MAXIMUM_ASR_KEY_LENGTH;

/**
 * 问一问语音输入的服务端入口。
 *
 * 浏览器把录好的 16 位 PCM WAV 传到这里，再转给 DeepSeek /v1/tools/asr。
 * Key 优先使用访客自己的 DeepSeek Key（请求头），否则回退到站点默认语音 Key；
 * 使用默认 Key 时按来源 IP 做进程内限流，避免匿名请求放大费用。
 */
export async function POST(request: Request) {
  // 语音识别也会产生上游费用：网页版问一问只允许登录用户使用。
  const access = await readWebAssistantAccess(request);
  if (!access.ok) {
    return jsonError(
      access.reason === 'cross_site_embed' ? 403 : 401,
      'login_required',
      '语音输入需要先用临东通登录。',
    );
  }

  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (
    Number.isFinite(contentLength) &&
    contentLength > MAXIMUM_ASR_AUDIO_BYTES + maximumMultipartOverheadBytes
  ) {
    return jsonError(413, 'audio_too_large', '录音过长，无法上传识别。');
  }

  const visitorKey = request.headers.get('x-yct-provider-key')?.trim() ?? '';
  if (visitorKey.length > maximumKeyLength) {
    return jsonError(401, 'invalid_key', '语音识别 Key 无效。');
  }

  const apiKey = resolveAssistantAsrApiKey(visitorKey);
  if (!apiKey) {
    return jsonError(
      401,
      'voice_key_missing',
      '语音识别需要 DeepSeek API Key：可以在账号设置里填写，或由站点配置默认语音 Key。',
    );
  }

  if (!visitorKey) {
    // 使用站点默认 Key 时只接受同源浏览器请求，避免其他站点通过浏览器放大费用。
    if (isCrossOriginBrowserRequest(request)) {
      return jsonError(403, 'forbidden_origin', '语音识别只接受来自本站页面的请求。');
    }
    const rateLimit = consumeAssistantVoiceRateLimit(resolveClientKey(request));
    if (!rateLimit.allowed) {
      return jsonError(429, 'rate_limited', '语音识别请求过多，请稍后再试。', {
        'Retry-After': String(rateLimit.retryAfterSeconds),
      });
    }
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(400, 'invalid_request', '请求格式不正确。');
  }

  const file = form.get('file');
  if (!file || typeof file === 'string') {
    return jsonError(400, 'invalid_audio', '缺少音频文件。');
  }

  const audio = file as Blob;
  if (audio.size === 0) {
    return jsonError(400, 'invalid_audio', '录音是空的，请重新录制。');
  }
  if (audio.size > MAXIMUM_ASR_AUDIO_BYTES) {
    return jsonError(413, 'audio_too_large', '录音过长，无法上传识别。');
  }

  let audioKind: ReturnType<typeof detectAssistantAsrAudioKind> = null;
  try {
    audioKind = detectAssistantAsrAudioKind(new Uint8Array(await audio.arrayBuffer()));
  } catch {
    return jsonError(400, 'invalid_audio', '无法读取音频内容，请重新录制。');
  }
  if (!audioKind) {
    return jsonError(400, 'invalid_audio', '音频格式不受支持，请使用 WAV 或 Ogg Opus。');
  }

  const controller = new AbortController();
  const handleAbort = () => controller.abort();
  request.signal.addEventListener('abort', handleAbort, { once: true });

  try {
    const result = await transcribeAssistantAudio({
      audio,
      audioKind,
      apiKey,
      signal: controller.signal,
    });
    return jsonResponse(200, {
      text: result.text,
      durationMs: result.durationMs,
    });
  } catch (error) {
    if (error instanceof AssistantAsrError) {
      return jsonError(error.status, error.code, error.message);
    }
    return jsonError(502, 'provider_error', '语音识别服务暂不可用，请稍后再试。');
  } finally {
    request.signal.removeEventListener('abort', handleAbort);
  }
}

function resolveClientKey(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || request.headers.get('x-real-ip')?.trim() || 'anonymous';
}

/**
 * 浏览器跨站 POST 会带 Origin；用站点默认 Key 时要求它和本站 Host 一致。
 * 没有 Origin 的请求（服务器到服务器、本地测试）不在浏览器跨站场景里，按来源 IP 限流处理。
 * 反向代理需要保留 Host 或设置 x-forwarded-host / YCT_PUBLIC_SITE_URL。
 */
function isCrossOriginBrowserRequest(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) {
    return false;
  }
  if (origin === 'null') {
    return true;
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return true;
  }

  const hosts = new Set<string>();
  for (const value of [
    request.headers.get('x-forwarded-host'),
    request.headers.get('host'),
    new URL(request.url).host,
  ]) {
    const host = value?.split(',')[0]?.trim().toLowerCase();
    if (host) {
      hosts.add(host);
    }
  }
  const publicSiteUrl = process.env.YCT_PUBLIC_SITE_URL?.trim();
  if (publicSiteUrl) {
    try {
      hosts.add(new URL(publicSiteUrl).host.toLowerCase());
    } catch {
      // 配置值不合法时忽略，交给 Host / x-forwarded-host 判断。
    }
  }

  return !hosts.has(originHost);
}

function jsonResponse(status: number, payload: unknown, extraHeaders: Record<string, string> = {}) {
  return Response.json(payload, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      ...extraHeaders,
    },
  });
}

function jsonError(
  status: number,
  code: string,
  message: string,
  extraHeaders: Record<string, string> = {},
) {
  return jsonResponse(status, { error: { code, message } }, extraHeaders);
}
