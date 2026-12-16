import {
  AssistantAsrError,
  MAXIMUM_ASR_AUDIO_BYTES,
  MAXIMUM_ASR_KEY_LENGTH,
  MAXIMUM_MIMO_ASR_AUDIO_BYTES,
  detectAssistantAsrAudioKind,
  resolveAssistantAsrSiteAuth,
  transcribeAssistantAudio,
} from '../../../../lib/assistant/asr';
import {
  authorizeAssistantMediaRequest,
  resolveAssistantMediaProviderId,
} from '../../../../lib/assistant/media-auth';
import type { AssistantProviderId } from '../../../../lib/assistant/providers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** multipart 边界和字段名会额外占一点体积，避免把正常录音误判成超限。 */
const maximumMultipartOverheadBytes = 256 * 1024;
const maximumKeyLength = MAXIMUM_ASR_KEY_LENGTH;

/**
 * 问一问语音输入的服务端入口：把录音转发给访客自己配置的服务商 ASR（DeepSeek / GLM / MiMo）。
 *
 * Key 与访问策略：
 * - 请求头带 `x-yct-provider-key`：使用访客自己的服务商（`x-yct-provider-id`，缺省 DeepSeek；
 *   也接受 multipart 的 `providerId` 字段）与 Key；匿名可用，不限流；
 * - 没有访客 Key：必须登录后才使用站点默认服务商 + 站点 Key；忽略请求头/表单里的 providerId；
 *   同源校验 + 按 IP 限流（10 次/分钟）；
 * - 上游错误统一映射为客户端已支持的错误码（invalid_key / rate_limited / audio_too_large /
 *   invalid_audio / timeout / provider_error / network_error），不新增错误码。
 */
export async function POST(request: Request) {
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

  // 访客自带 Key 时服务商优先取请求头；请求头缺失时等解析完 multipart 再取 `providerId` 字段。
  let headerProviderId: AssistantProviderId | undefined;
  const providerHeader = request.headers.get('x-yct-provider-id')?.trim() ?? '';
  if (visitorKey && providerHeader) {
    const resolvedProvider = resolveAssistantMediaProviderId({ headerValue: providerHeader });
    if (!resolvedProvider.ok) {
      return jsonError(resolvedProvider.status, resolvedProvider.code, resolvedProvider.message);
    }
    headerProviderId = resolvedProvider.providerId;
  }

  const auth = await authorizeAssistantMediaRequest({
    request,
    kind: 'asr',
    visitorKey,
    resolveSiteAuth: () => resolveAssistantAsrSiteAuth(),
  });
  if (!auth.ok) {
    return jsonError(auth.status, auth.code, auth.message, auth.headers ?? {});
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(400, 'invalid_request', '请求格式不正确。');
  }

  let providerId: AssistantProviderId;
  if (auth.source === 'site') {
    // 站点默认 Key 只按站点默认服务商使用，忽略请求头/表单里的 providerId，避免把站点 Key 发给别的服务商。
    providerId = auth.providerId;
  } else if (headerProviderId) {
    providerId = headerProviderId;
  } else {
    const resolvedProvider = resolveAssistantMediaProviderId({
      bodyValue: form.get('providerId'),
      defaultProviderId: 'deepseek',
    });
    if (!resolvedProvider.ok) {
      return jsonError(resolvedProvider.status, resolvedProvider.code, resolvedProvider.message);
    }
    providerId = resolvedProvider.providerId;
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
  if (providerId === 'mimo' && audio.size > MAXIMUM_MIMO_ASR_AUDIO_BYTES) {
    return jsonError(413, 'audio_too_large', '录音过长，无法上传识别。');
  }

  let audioBytes: Uint8Array;
  try {
    audioBytes = new Uint8Array(await audio.arrayBuffer());
  } catch {
    return jsonError(400, 'invalid_audio', '无法读取音频内容，请重新录制。');
  }

  const audioKind = detectAssistantAsrAudioKind(audioBytes);
  if (!audioKind) {
    return jsonError(
      400,
      'invalid_audio',
      '音频格式不受支持，请使用 WAV、MP3 或 Ogg Opus 格式的录音。',
    );
  }

  try {
    const result = await transcribeAssistantAudio({
      audio,
      audioBytes,
      audioKind,
      apiKey: auth.apiKey,
      providerId,
      signal: request.signal,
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
  }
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
