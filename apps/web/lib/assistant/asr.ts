import { getAssistantProvider } from './providers';

/**
 * 问一问语音输入使用的 DeepSeek 语音识别接口。
 *
 * 参考 https://api-docs.deepseek.com/zh-cn/guides/asr/：
 * - POST /v1/tools/asr，multipart/form-data 的 file 字段；
 * - 只接受 16 位 PCM WAV 或 Ogg Opus，最长 120 秒、最大 8 MiB；
 * - 一次请求发送完整音频，返回完整转写文本，不支持流式。
 */
const ASR_TIMEOUT_MS = 60_000;
export const MAXIMUM_ASR_AUDIO_BYTES = 8 * 1024 * 1024;
export const MAXIMUM_ASR_KEY_LENGTH = 512;

export type AssistantAsrAudioKind = 'wav' | 'ogg';

export interface AssistantAsrResult {
  text: string;
  durationMs?: number;
}

export class AssistantAsrError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AssistantAsrError';
    this.status = status;
    this.code = code;
  }
}

/**
 * 语音识别 Key 的解析顺序：
 * 1. 访客在账号设置里配置的 DeepSeek Key（浏览器每个请求带上）；
 * 2. 站点级默认语音 Key（`YCT_DEEPSEEK_ASR_KEY`）；
 * 3. 站点默认聊天 Key（`YCT_WEB_ASSISTANT_KEY`），仅当默认服务商是 DeepSeek 时；
 * 4. 常见的 DEEPSEEK_API_KEY 环境变量，方便已有 DeepSeek 账号的部署直接复用。
 */
export function resolveAssistantAsrApiKey(
  headerKey: string,
  environment: Record<string, string | undefined> = process.env,
): string {
  const visitorKey = headerKey.trim();
  if (visitorKey) {
    return visitorKey;
  }

  const dedicatedKey = (environment.YCT_DEEPSEEK_ASR_KEY ?? '').trim();
  if (dedicatedKey) {
    return dedicatedKey;
  }

  const chatProvider = (environment.YCT_WEB_ASSISTANT_PROVIDER ?? 'deepseek').trim().toLowerCase();
  if (chatProvider === 'deepseek') {
    const chatKey = (environment.YCT_WEB_ASSISTANT_KEY ?? '').trim();
    if (chatKey) {
      return chatKey;
    }
  }

  return (environment.DEEPSEEK_API_KEY ?? '').trim();
}

/** 按文件内容判断 DeepSeek 支持的两种容器；不信任上传时声明的 MIME 类型。 */
export function detectAssistantAsrAudioKind(bytes: Uint8Array): AssistantAsrAudioKind | null {
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  ) {
    return 'wav';
  }

  if (
    bytes.length >= 4 &&
    bytes[0] === 0x4f && // O
    bytes[1] === 0x67 && // g
    bytes[2] === 0x67 && // g
    bytes[3] === 0x53 // S
  ) {
    return 'ogg';
  }

  return null;
}

/** 把一段完整录音转交给 DeepSeek ASR，异常统一转换为带 HTTP 状态码的 AssistantAsrError。 */
export async function transcribeAssistantAudio(input: {
  audio: Blob;
  audioKind: AssistantAsrAudioKind;
  apiKey: string;
  signal?: AbortSignal;
}): Promise<AssistantAsrResult> {
  const provider = getAssistantProvider('deepseek');
  if (!provider) {
    throw new AssistantAsrError(503, 'provider_unavailable', '语音识别服务没有配置。');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ASR_TIMEOUT_MS);
  const handleAbort = () => controller.abort();
  input.signal?.addEventListener('abort', handleAbort, { once: true });

  try {
    const form = new FormData();
    form.append('file', input.audio, input.audioKind === 'ogg' ? 'question.ogg' : 'question.wav');

    const response = await fetch(`${provider.baseUrl}/v1/tools/asr`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${input.apiKey}` },
      body: form,
      signal: controller.signal,
    });

    if (!response.ok) {
      throw createAssistantAsrHttpError(response.status);
    }

    const payload = (await response.json()) as { text?: unknown; duration_ms?: unknown };
    return {
      text: typeof payload.text === 'string' ? payload.text.trim() : '',
      durationMs:
        typeof payload.duration_ms === 'number' && Number.isFinite(payload.duration_ms)
          ? Math.max(0, Math.trunc(payload.duration_ms))
          : undefined,
    };
  } catch (error) {
    if (error instanceof AssistantAsrError) {
      throw error;
    }
    if (controller.signal.aborted) {
      throw new AssistantAsrError(504, 'timeout', '语音识别超时，请稍后重试。');
    }
    throw new AssistantAsrError(502, 'network_error', '无法连接语音识别服务，请检查网络后重试。');
  } finally {
    clearTimeout(timeout);
    input.signal?.removeEventListener('abort', handleAbort);
  }
}

function createAssistantAsrHttpError(status: number): AssistantAsrError {
  if (status === 400) {
    return new AssistantAsrError(
      400,
      'invalid_audio',
      '语音识别服务无法识别这段音频，请重新录制。',
    );
  }
  if (status === 401 || status === 403) {
    return new AssistantAsrError(401, 'invalid_key', '语音识别 Key 无效或没有访问权限。');
  }
  if (status === 408) {
    return new AssistantAsrError(408, 'upload_timeout', '音频上传超时，请稍后重试。');
  }
  if (status === 413) {
    return new AssistantAsrError(413, 'audio_too_large', '录音过长，无法上传识别。');
  }
  if (status === 429) {
    return new AssistantAsrError(429, 'rate_limited', '语音识别请求过多，请稍后再试。');
  }
  if (status === 503) {
    return new AssistantAsrError(503, 'service_busy', '语音识别服务繁忙，请稍后再试。');
  }
  if (status === 504) {
    return new AssistantAsrError(504, 'timeout', '语音识别超时，请稍后重试。');
  }
  return new AssistantAsrError(502, 'provider_error', '语音识别服务暂不可用，请稍后再试。');
}
