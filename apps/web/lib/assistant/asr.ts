import { resolveAssistantSiteDefault, resolveAssistantSiteDefaultKey } from './default-key';
import type { AssistantMediaSiteAuth } from './media-auth';
import {
  getAssistantProvider,
  isAssistantProviderId,
  type AssistantProvider,
  type AssistantProviderId,
} from './providers';

/**
 * 问一问语音输入的服务端 ASR 实现，按用户配置的服务商分发：
 *
 * - DeepSeek：`POST /v1/tools/asr`，multipart `file`，16 位 PCM WAV / Ogg Opus，
 *   最长 120 秒、最大 8 MiB，返回 `{ text, duration_ms }`。
 * - GLM：`POST /audio/transcriptions`，multipart `file` + `model=glm-asr-2512`，
 *   WAV / MP3，单次音频时长 ≤30 秒；超过 30 秒的 16 位 PCM WAV 会按 29 秒切片后
 *   顺序转写并拼接文本；非可切分 WAV / MP3 超过 30 秒直接返回清晰错误。
 * - MiMo：`POST /chat/completions`，`model=mimo-v2.5-asr`，音频以 base64 data URL
 *   放进 `input_audio`，支持 WAV / MP3，base64 数据上限 10 MB。
 *
 * 站点默认（无访客 Key、已登录）优先使用站点默认服务商；旧版 DeepSeek 语音 Key
 * （`YCT_DEEPSEEK_ASR_KEY` / `DEEPSEEK_API_KEY`）继续兼容。
 */

export const ASSISTANT_ASR_TIMEOUT_MS = 60_000;
export const MAXIMUM_ASR_AUDIO_BYTES = 8 * 1024 * 1024;
export const MAXIMUM_ASR_KEY_LENGTH = 512;

export const GLM_ASR_MODEL = 'glm-asr-2512';
/** GLM 官方限制：单次音频时长 ≤30 秒。 */
export const GLM_ASR_MAXIMUM_DURATION_MS = 30_000;
/** 切片目标时长：留出 1 秒余量，避免编码/帧对齐后被判超过 30 秒。 */
export const GLM_ASR_CHUNK_DURATION_MS = 29_000;
export const GLM_ASR_MAXIMUM_AUDIO_BYTES = 25 * 1024 * 1024;

export const MIMO_ASR_MODEL = 'mimo-v2.5-asr';
/** MiMo 的 `input_audio.data` 是 data URL 字符串，官方上限 10 MB。 */
export const MAXIMUM_MIMO_ASR_BASE64_BYTES = 10 * 1024 * 1024;
/** 按 base64 上限反推的原始音频上限；路由可据此提前拒绝，避免把 8 MiB 读进内存。 */
export const MAXIMUM_MIMO_ASR_AUDIO_BYTES =
  Math.floor((MAXIMUM_MIMO_ASR_BASE64_BYTES - 32) / 4) * 3;

export type AssistantAsrAudioKind = 'wav' | 'ogg' | 'mp3';

export interface AssistantAsrResult {
  text: string;
  durationMs?: number;
}

export interface TranscribeAssistantAudioInput {
  audio: Blob;
  /** 路由已经读过的音频字节；缺省时内部从 `audio` 读取。 */
  audioBytes?: Uint8Array;
  audioKind: AssistantAsrAudioKind;
  apiKey: string;
  /** 缺省按 DeepSeek 处理，兼容旧调用。 */
  providerId?: string;
  signal?: AbortSignal;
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
 * 语音识别 Key 的旧版 DeepSeek-only 解析顺序（保留给兼容测试 / 旧调用方）：
 * 1. 访客在账号设置里配置的 DeepSeek Key（浏览器每个请求带上）；
 * 2. 站点级默认语音 Key（`YCT_DEEPSEEK_ASR_KEY`）；
 * 3. 站点默认聊天 Key（`YCT_WEB_ASSISTANT_KEY`），仅当默认服务商是 DeepSeek 时；
 * 4. 常见的 DEEPSEEK_API_KEY 环境变量，方便已有 DeepSeek 账号的部署直接复用。
 *
 * 新代码请使用 `resolveAssistantAsrSiteAuth`，它按站点默认服务商选择 Key。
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

/**
 * 站点默认（无访客 Key、已登录）时的 ASR 服务商与 Key：
 * - 站点默认服务商由 `YCT_WEB_ASSISTANT_PROVIDER` 决定（缺省 DeepSeek）；
 * - 站点默认服务商是 DeepSeek 且配置了旧版 `YCT_DEEPSEEK_ASR_KEY` 时继续优先旧 Key；
 * - 站点没有配置 `YCT_WEB_ASSISTANT_KEY` 时，保留旧版 DeepSeek ASR Key / `DEEPSEEK_API_KEY`
 *   回退，后端只把这些 DeepSeek Key 发给 DeepSeek；
 * - 站点默认服务商是 GLM / MiMo 时只使用 `YCT_WEB_ASSISTANT_KEY`，不会把 DeepSeek Key
 *   或旧版专用 ASR Key 发给别的服务商。
 */
export function resolveAssistantAsrSiteAuth(
  environment: Record<string, string | undefined> = process.env,
): AssistantMediaSiteAuth | null {
  const site = resolveAssistantSiteDefault(environment);
  const siteKey = resolveAssistantSiteDefaultKey(environment);
  const legacyDeepseekKey = (environment.YCT_DEEPSEEK_ASR_KEY ?? '').trim();
  const environmentDeepseekKey = (environment.DEEPSEEK_API_KEY ?? '').trim();

  if (site.available && siteKey) {
    if (site.providerId === 'deepseek' && legacyDeepseekKey) {
      return { providerId: 'deepseek', apiKey: legacyDeepseekKey };
    }
    return { providerId: site.providerId, apiKey: siteKey };
  }

  if (legacyDeepseekKey) {
    return { providerId: 'deepseek', apiKey: legacyDeepseekKey };
  }
  if (environmentDeepseekKey) {
    return { providerId: 'deepseek', apiKey: environmentDeepseekKey };
  }
  return null;
}

/** 按文件内容判断音频容器；不信任上传时声明的 MIME 类型。 */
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

  if (looksLikeMp3(bytes)) {
    return 'mp3';
  }

  return null;
}

const supportedAssistantAsrAudioKinds: Record<
  AssistantProviderId,
  readonly AssistantAsrAudioKind[]
> = {
  deepseek: ['wav', 'ogg'],
  glm: ['wav', 'mp3'],
  mimo: ['wav', 'mp3'],
};

/** 服务商是否支持该音频容器（DeepSeek 不支持 MP3；GLM / MiMo 不支持 Ogg Opus）。 */
export function isAssistantAsrAudioKindSupported(
  providerId: AssistantProviderId,
  audioKind: AssistantAsrAudioKind,
): boolean {
  return supportedAssistantAsrAudioKinds[providerId].includes(audioKind);
}

function unsupportedAudioMessage(providerId: AssistantProviderId): string {
  switch (providerId) {
    case 'deepseek':
      return 'DeepSeek 语音识别仅支持 WAV 或 Ogg Opus 音频。';
    case 'glm':
      return 'GLM 语音识别仅支持 WAV 或 MP3 音频。';
    case 'mimo':
      return 'MiMo 语音识别仅支持 WAV 或 MP3 音频。';
  }
}

/** 把一段完整录音转交给对应服务商的 ASR；异常统一转换为带 HTTP 状态码的 AssistantAsrError。 */
export async function transcribeAssistantAudio(
  input: TranscribeAssistantAudioInput,
): Promise<AssistantAsrResult> {
  const providerId = normalizeAsrProviderId(input.providerId);
  if (!providerId) {
    throw new AssistantAsrError(400, 'invalid_provider', '不支持的语音服务商。');
  }
  const provider = getAssistantProvider(providerId);
  if (!provider) {
    throw new AssistantAsrError(503, 'provider_error', '语音识别服务没有配置。');
  }
  if (!isAssistantAsrAudioKindSupported(providerId, input.audioKind)) {
    throw new AssistantAsrError(400, 'invalid_audio', unsupportedAudioMessage(providerId));
  }

  let bytes: Uint8Array;
  try {
    bytes = input.audioBytes ?? new Uint8Array(await input.audio.arrayBuffer());
  } catch {
    throw new AssistantAsrError(400, 'invalid_audio', '无法读取音频内容，请重新录制。');
  }
  if (bytes.length === 0) {
    throw new AssistantAsrError(400, 'invalid_audio', '录音是空的，请重新录制。');
  }
  if (bytes.length > MAXIMUM_ASR_AUDIO_BYTES) {
    throw new AssistantAsrError(413, 'audio_too_large', '录音过长，无法上传识别。');
  }

  return runAssistantAsrOperation(input.signal, async (signal) => {
    switch (providerId) {
      case 'deepseek':
        return transcribeWithDeepseek({
          provider,
          apiKey: input.apiKey,
          audioKind: input.audioKind,
          bytes,
          signal,
        });
      case 'glm':
        return transcribeWithGlm({
          provider,
          apiKey: input.apiKey,
          audioKind: input.audioKind,
          bytes,
          signal,
        });
      case 'mimo':
        return transcribeWithMimo({
          provider,
          apiKey: input.apiKey,
          audioKind: input.audioKind,
          bytes,
          signal,
        });
    }
  });
}

function normalizeAsrProviderId(value: unknown): AssistantProviderId | null {
  if (value === undefined || value === null || value === '') {
    return 'deepseek';
  }
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return 'deepseek';
  }
  return isAssistantProviderId(normalized) ? normalized : null;
}

async function runAssistantAsrOperation<T>(
  requestSignal: AbortSignal | undefined,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ASSISTANT_ASR_TIMEOUT_MS);
  const handleAbort = () => controller.abort();
  if (requestSignal) {
    if (requestSignal.aborted) {
      controller.abort();
    } else {
      requestSignal.addEventListener('abort', handleAbort, { once: true });
    }
  }

  try {
    return await operation(controller.signal);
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
    requestSignal?.removeEventListener('abort', handleAbort);
  }
}

async function transcribeWithDeepseek(input: {
  provider: AssistantProvider;
  apiKey: string;
  audioKind: AssistantAsrAudioKind;
  bytes: Uint8Array;
  signal: AbortSignal;
}): Promise<AssistantAsrResult> {
  const form = new FormData();
  form.append(
    'file',
    createAssistantAsrAudioBlob(input.bytes, input.audioKind),
    input.audioKind === 'ogg' ? 'question.ogg' : 'question.wav',
  );

  const response = await fetch(`${input.provider.baseUrl}/v1/tools/asr`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${input.apiKey}` },
    body: form,
    signal: input.signal,
  });
  if (!response.ok) {
    throw createAssistantAsrHttpError(response.status);
  }

  const payload = await readAssistantAsrJson(response);
  const record = isRecord(payload) ? payload : {};
  return {
    text: typeof record.text === 'string' ? record.text.trim() : '',
    durationMs: readDurationMs(record.duration_ms) ?? readDurationMs(record.durationMs),
  };
}

interface AssistantAsrChunk {
  bytes: Uint8Array;
  audioKind: AssistantAsrAudioKind;
  filename: string;
}

/**
 * 准备 GLM 的单次请求音频：
 * - 时长 ≤30 秒：原样发送；
 * - 16 位 PCM WAV 且 >30 秒：按 29 秒切片并重建 WAV 头；
 * - 其他音频（MP3 / 非 PCM16 WAV）且 >30 秒：返回清晰的 invalid_audio（无法切片）。
 */
function prepareGlmAsrChunks(
  bytes: Uint8Array,
  audioKind: AssistantAsrAudioKind,
): { chunks: AssistantAsrChunk[]; durationMs?: number } {
  const durationMs = estimateAssistantAudioDurationMs(bytes, audioKind);
  if (durationMs !== undefined && durationMs > GLM_ASR_MAXIMUM_DURATION_MS) {
    if (audioKind !== 'wav') {
      throw new AssistantAsrError(
        400,
        'invalid_audio',
        'GLM 语音识别仅支持 30 秒以内的音频，请缩短录音后重试。',
      );
    }
    const chunks = splitAssistantPcm16Wav(bytes, { chunkDurationMs: GLM_ASR_CHUNK_DURATION_MS });
    if (!chunks || chunks.length === 0) {
      throw new AssistantAsrError(
        400,
        'invalid_audio',
        '这段音频超过 30 秒且不是可切分的 16 位 PCM WAV，请缩短录音后重试。',
      );
    }
    return {
      chunks: chunks.map((chunk, index) => ({
        bytes: chunk,
        audioKind: 'wav' as const,
        filename: `question-${index + 1}.wav`,
      })),
      durationMs,
    };
  }

  return {
    chunks: [
      {
        bytes,
        audioKind,
        filename: audioKind === 'mp3' ? 'question.mp3' : 'question.wav',
      },
    ],
    durationMs,
  };
}

async function transcribeWithGlm(input: {
  provider: AssistantProvider;
  apiKey: string;
  audioKind: AssistantAsrAudioKind;
  bytes: Uint8Array;
  signal: AbortSignal;
}): Promise<AssistantAsrResult> {
  const prepared = prepareGlmAsrChunks(input.bytes, input.audioKind);
  const parts: string[] = [];
  let durationMs = 0;
  let chunksWithDuration = 0;

  for (const chunk of prepared.chunks) {
    const form = new FormData();
    form.append('file', createAssistantAsrAudioBlob(chunk.bytes, chunk.audioKind), chunk.filename);
    form.append('model', GLM_ASR_MODEL);

    const response = await fetch(`${input.provider.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${input.apiKey}` },
      body: form,
      signal: input.signal,
    });
    if (!response.ok) {
      throw createAssistantAsrHttpError(response.status);
    }

    const payload = await readAssistantAsrJson(response);
    const text = extractGlmAsrText(payload);
    if (text) {
      parts.push(text);
    }
    const chunkDuration =
      readProviderDurationMs(payload) ??
      estimateAssistantAudioDurationMs(chunk.bytes, chunk.audioKind);
    if (chunkDuration !== undefined) {
      durationMs += chunkDuration;
      chunksWithDuration += 1;
    }
  }

  return {
    text: joinAssistantTranscriptParts(parts),
    durationMs:
      chunksWithDuration === prepared.chunks.length && chunksWithDuration > 0
        ? Math.round(durationMs)
        : prepared.durationMs,
  };
}

async function transcribeWithMimo(input: {
  provider: AssistantProvider;
  apiKey: string;
  audioKind: AssistantAsrAudioKind;
  bytes: Uint8Array;
  signal: AbortSignal;
}): Promise<AssistantAsrResult> {
  if (input.bytes.length > MAXIMUM_MIMO_ASR_AUDIO_BYTES) {
    throw new AssistantAsrError(413, 'audio_too_large', '录音过长，无法上传识别。');
  }
  const mime = input.audioKind === 'mp3' ? 'audio/mpeg' : 'audio/wav';
  const dataUrl = `data:${mime};base64,${encodeBase64(input.bytes)}`;
  if (dataUrl.length > MAXIMUM_MIMO_ASR_BASE64_BYTES) {
    throw new AssistantAsrError(413, 'audio_too_large', '录音过长，无法上传识别。');
  }

  const payload = {
    model: MIMO_ASR_MODEL,
    messages: [
      {
        role: 'user',
        content: [{ type: 'input_audio', input_audio: { data: dataUrl } }],
      },
    ],
    asr_options: { language: 'auto' },
  };

  const response = await fetch(`${input.provider.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: input.signal,
  });
  if (!response.ok) {
    throw createAssistantAsrHttpError(response.status);
  }

  const result = await readAssistantAsrJson(response);
  return {
    text: extractMimoAsrText(result),
    durationMs:
      readProviderDurationMs(result) ??
      estimateAssistantAudioDurationMs(input.bytes, input.audioKind),
  };
}

/** 上游 HTTP 状态 → 客户端已支持的错误码（不引入 `service_busy` / `upload_timeout` 等新码）。 */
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
  if (status === 413) {
    return new AssistantAsrError(413, 'audio_too_large', '录音过长，无法上传识别。');
  }
  if (status === 429) {
    return new AssistantAsrError(429, 'rate_limited', '语音识别请求过多，请稍后再试。');
  }
  if (status === 408 || status === 504) {
    return new AssistantAsrError(504, 'timeout', '语音识别超时，请稍后重试。');
  }
  if (status === 503) {
    return new AssistantAsrError(503, 'provider_error', '语音识别服务繁忙，请稍后再试。');
  }
  return new AssistantAsrError(502, 'provider_error', '语音识别服务暂不可用，请稍后再试。');
}

async function readAssistantAsrJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new AssistantAsrError(
      502,
      'provider_error',
      '语音识别服务返回了无法解析的结果，请稍后再试。',
    );
  }
}

function createAssistantAsrAudioBlob(bytes: Uint8Array, kind: AssistantAsrAudioKind): Blob {
  const type = kind === 'ogg' ? 'audio/ogg' : kind === 'mp3' ? 'audio/mpeg' : 'audio/wav';
  // 复制到独立的 ArrayBuffer，避免把 Buffer 池或视图偏移带进 Blob。
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type });
}

function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readDurationMs(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.max(0, Math.trunc(value));
}

function readProviderDurationMs(payload: unknown): number | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }
  return (
    readDurationMs(payload.duration_ms) ??
    readDurationMs(payload.durationMs) ??
    readDurationMs(payload.audio_duration_ms)
  );
}

function extractAssistantAsrTextValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') {
          return part;
        }
        if (isRecord(part)) {
          if (typeof part.text === 'string') {
            return part.text;
          }
          if (typeof part.content === 'string') {
            return part.content;
          }
        }
        return '';
      })
      .join('');
  }
  if (isRecord(value) && typeof value.text === 'string') {
    return value.text;
  }
  return '';
}

/**
 * 提取 GLM ASR 文本：新版返回 `{ text }`；旧版 chat-completion 形态返回
 * `choices[0].message.content`（字符串或文本片段数组），这里都做兼容。
 */
export function extractGlmAsrText(payload: unknown): string {
  if (!isRecord(payload)) {
    return '';
  }
  const direct = extractAssistantAsrTextValue(payload.text);
  if (direct.trim()) {
    return direct.trim();
  }

  const choices = payload.choices;
  if (Array.isArray(choices)) {
    for (const choice of choices) {
      if (!isRecord(choice)) {
        continue;
      }
      if (isRecord(choice.message)) {
        const content = extractAssistantAsrTextValue(choice.message.content);
        if (content.trim()) {
          return content.trim();
        }
      }
      const text = extractAssistantAsrTextValue(choice.text);
      if (text.trim()) {
        return text.trim();
      }
    }
  }

  for (const key of ['result', 'transcription', 'transcript']) {
    const value = extractAssistantAsrTextValue(payload[key]);
    if (value.trim()) {
      return value.trim();
    }
  }
  return '';
}

/**
 * 提取 MiMo ASR 文本：优先 `choices[0].message.content`（字符串或文本片段数组），
 * 否则回退到顶层 `text` / `transcription`。
 */
export function extractMimoAsrText(payload: unknown): string {
  if (!isRecord(payload)) {
    return '';
  }

  const choices = payload.choices;
  if (Array.isArray(choices)) {
    for (const choice of choices) {
      if (!isRecord(choice)) {
        continue;
      }
      if (isRecord(choice.message)) {
        const content = extractAssistantAsrTextValue(choice.message.content);
        if (content.trim()) {
          return content.trim();
        }
        const messageText = extractAssistantAsrTextValue(choice.message.text);
        if (messageText.trim()) {
          return messageText.trim();
        }
      }
      const text = extractAssistantAsrTextValue(choice.text);
      if (text.trim()) {
        return text.trim();
      }
    }
  }

  for (const key of ['text', 'transcription', 'transcript', 'result']) {
    const value = extractAssistantAsrTextValue(payload[key]);
    if (value.trim()) {
      return value.trim();
    }
  }
  return '';
}

/**
 * 拼接分片转写：中文直接相连；两侧都是拉丁字母/数字（或前一段以英文标点结尾）时补一个空格，
 * 避免英文分片粘成一个词。
 */
export function joinAssistantTranscriptParts(parts: readonly string[]): string {
  let result = '';
  for (const part of parts) {
    const next = part.trim();
    if (!next) {
      continue;
    }
    if (!result) {
      result = next;
      continue;
    }
    const needsSpace = /[A-Za-z0-9.,!?;:]$/.test(result) && /^[A-Za-z0-9]/.test(next);
    result = needsSpace ? `${result} ${next}` : `${result}${next}`;
  }
  return result;
}

// ---------------------------------------------------------------------------
// WAV / MP3 解析与切片（纯函数，便于校验脚本直接覆盖）
// ---------------------------------------------------------------------------

export interface AssistantWavInfo {
  formatTag: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  byteRate: number;
  blockAlign: number;
  dataOffset: number;
  dataSize: number;
  /** 按 dataSize / byteRate 估算的整数毫秒；非 PCM WAV 也能算。 */
  durationMs: number;
}

const riffHeaderBytes = 12;
const wavFmtChunkBytes = 16;
const wavHeaderBytes = 44;

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let text = '';
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(bytes[offset + index]);
  }
  return text;
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

/**
 * 解析 RIFF/WAVE：返回 fmt 参数、data 块位置与实际时长。
 * 只依赖标准库；缺少 fmt/data、参数非法时返回 null。用于 GLM 切片和时长统计。
 */
export function parseAssistantWavInfo(bytes: Uint8Array): AssistantWavInfo | null {
  if (bytes.length < riffHeaderBytes) {
    return null;
  }
  if (readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WAVE') {
    return null;
  }

  let format: {
    formatTag: number;
    channels: number;
    sampleRate: number;
    byteRate: number;
    blockAlign: number;
    bitsPerSample: number;
  } | null = null;
  let dataOffset = -1;
  let dataSize = 0;
  let offset = riffHeaderBytes;

  while (offset + 8 <= bytes.length) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = readUint32(bytes, offset + 4);
    const payloadOffset = offset + 8;

    if (chunkId === 'fmt ') {
      if (chunkSize < wavFmtChunkBytes || payloadOffset + wavFmtChunkBytes > bytes.length) {
        return null;
      }
      format = {
        formatTag: readUint16(bytes, payloadOffset),
        channels: readUint16(bytes, payloadOffset + 2),
        sampleRate: readUint32(bytes, payloadOffset + 4),
        byteRate: readUint32(bytes, payloadOffset + 8),
        blockAlign: readUint16(bytes, payloadOffset + 12),
        bitsPerSample: readUint16(bytes, payloadOffset + 14),
      };
    } else if (chunkId === 'data') {
      dataOffset = payloadOffset;
      const available = bytes.length - payloadOffset;
      // 少数流式 WAV 的 data 长度是 0xFFFFFFFF，这里按实际可用字节截断。
      dataSize = chunkSize > available ? available : chunkSize;
      if (format) {
        break;
      }
    }

    const nextOffset = payloadOffset + chunkSize + (chunkSize % 2);
    if (nextOffset <= offset) {
      break;
    }
    offset = nextOffset;
    if (format && dataOffset >= 0) {
      break;
    }
  }

  if (!format || dataOffset < 0) {
    return null;
  }
  if (format.channels <= 0 || format.sampleRate <= 0 || format.bitsPerSample <= 0) {
    return null;
  }

  let blockAlign = format.blockAlign;
  if (blockAlign <= 0) {
    blockAlign = format.channels * Math.ceil(format.bitsPerSample / 8);
  }
  let byteRate = format.byteRate;
  if (byteRate <= 0) {
    byteRate = format.sampleRate * blockAlign;
  }
  if (blockAlign <= 0 || byteRate <= 0) {
    return null;
  }

  const durationMs = Math.round((dataSize / byteRate) * 1000);
  return {
    formatTag: format.formatTag,
    channels: format.channels,
    sampleRate: format.sampleRate,
    bitsPerSample: format.bitsPerSample,
    byteRate,
    blockAlign,
    dataOffset,
    dataSize,
    durationMs,
  };
}

/**
 * 把 16 位 PCM WAV 切成若干段（默认每段 ≤29 秒），每段都重建标准 44 字节 WAV 头。
 * 不是 16 位 PCM WAV 或数据为空时返回 null；正常返回至少一段。
 */
export function splitAssistantPcm16Wav(
  bytes: Uint8Array,
  options: { chunkDurationMs?: number } = {},
): Uint8Array[] | null {
  const info = parseAssistantWavInfo(bytes);
  if (!info || info.formatTag !== 1 || info.bitsPerSample !== 16) {
    return null;
  }
  const bytesPerFrame = info.channels * 2;
  if (info.channels <= 0 || bytesPerFrame <= 0 || info.sampleRate <= 0) {
    return null;
  }
  const totalFrames = Math.floor(info.dataSize / bytesPerFrame);
  if (totalFrames <= 0) {
    return null;
  }

  const requestedChunkMs = options.chunkDurationMs;
  const chunkDurationMs =
    typeof requestedChunkMs === 'number' &&
    Number.isFinite(requestedChunkMs) &&
    requestedChunkMs > 0
      ? Math.min(Math.max(requestedChunkMs, 1_000), GLM_ASR_MAXIMUM_DURATION_MS)
      : GLM_ASR_CHUNK_DURATION_MS;
  const framesPerChunk = Math.max(1, Math.floor((info.sampleRate * chunkDurationMs) / 1000));

  const chunks: Uint8Array[] = [];
  for (let frameOffset = 0; frameOffset < totalFrames; frameOffset += framesPerChunk) {
    const frameCount = Math.min(framesPerChunk, totalFrames - frameOffset);
    const chunkDataBytes = frameCount * bytesPerFrame;
    const dataStart = info.dataOffset + frameOffset * bytesPerFrame;
    const chunk = new Uint8Array(wavHeaderBytes + chunkDataBytes);
    writeAssistantPcm16WavHeader(chunk, {
      channels: info.channels,
      sampleRate: info.sampleRate,
      dataBytes: chunkDataBytes,
    });
    chunk.set(bytes.subarray(dataStart, dataStart + chunkDataBytes), wavHeaderBytes);
    chunks.push(chunk);
  }
  return chunks;
}

function writeAssistantPcm16WavHeader(
  target: Uint8Array,
  input: { channels: number; sampleRate: number; dataBytes: number },
): void {
  const view = new DataView(target.buffer, target.byteOffset, target.byteLength);
  writeAsciiToView(view, 0, 'RIFF');
  view.setUint32(4, 36 + input.dataBytes, true);
  writeAsciiToView(view, 8, 'WAVE');
  writeAsciiToView(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, input.channels, true);
  view.setUint32(24, input.sampleRate, true);
  view.setUint32(28, input.sampleRate * input.channels * 2, true);
  view.setUint16(32, input.channels * 2, true);
  view.setUint16(34, 16, true);
  writeAsciiToView(view, 36, 'data');
  view.setUint32(40, input.dataBytes, true);
}

function writeAsciiToView(view: DataView, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}

// ---------------------------------------------------------------------------
// MP3 时长估算（用于判断是否超过 GLM 的 30 秒限制；不引入额外依赖）
// ---------------------------------------------------------------------------

interface AssistantMp3FrameHeader {
  frameBytes: number;
  sampleRate: number;
  samplesPerFrame: number;
  bitrateKbps: number;
}

const mp3BitrateTables = {
  mpeg1: {
    layer1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    layer2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    layer3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  },
  mpeg2: {
    layer1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    layer2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    layer3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  },
} as const;

function parseAssistantMp3FrameHeader(
  bytes: Uint8Array,
  offset: number,
): AssistantMp3FrameHeader | null {
  if (offset < 0 || offset + 4 > bytes.length) {
    return null;
  }
  if (bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe0) !== 0xe0) {
    return null;
  }
  const versionBits = (bytes[offset + 1] >> 3) & 0x03;
  if (versionBits === 1) {
    return null; // reserved
  }
  const layerBits = (bytes[offset + 1] >> 1) & 0x03;
  if (layerBits === 0) {
    return null;
  }
  const bitrateIndex = (bytes[offset + 2] >> 4) & 0x0f;
  const sampleRateIndex = (bytes[offset + 2] >> 2) & 0x03;
  if (bitrateIndex === 0 || bitrateIndex === 15 || sampleRateIndex === 3) {
    return null;
  }
  const padding = (bytes[offset + 2] >> 1) & 0x01;
  const isMpeg1 = versionBits === 3;
  const isMpeg2 = versionBits === 2;
  const layer = layerBits === 3 ? 1 : layerBits === 2 ? 2 : 3;

  const bitrateTable = isMpeg1
    ? layer === 1
      ? mp3BitrateTables.mpeg1.layer1
      : layer === 2
        ? mp3BitrateTables.mpeg1.layer2
        : mp3BitrateTables.mpeg1.layer3
    : layer === 1
      ? mp3BitrateTables.mpeg2.layer1
      : layer === 2
        ? mp3BitrateTables.mpeg2.layer2
        : mp3BitrateTables.mpeg2.layer3;
  const bitrateKbps = bitrateTable[bitrateIndex];
  if (!bitrateKbps) {
    return null;
  }

  const sampleRateTable = isMpeg1
    ? [44100, 48000, 32000]
    : isMpeg2
      ? [22050, 24000, 16000]
      : [11025, 12000, 8000];
  const sampleRate = sampleRateTable[sampleRateIndex];
  if (!sampleRate) {
    return null;
  }

  let samplesPerFrame: number;
  let frameBytes: number;
  if (layer === 1) {
    samplesPerFrame = 384;
    frameBytes = Math.floor((12 * bitrateKbps * 1000) / sampleRate + padding) * 4;
  } else if (layer === 2) {
    samplesPerFrame = 1152;
    frameBytes = Math.floor((144 * bitrateKbps * 1000) / sampleRate) + padding;
  } else {
    samplesPerFrame = isMpeg1 ? 1152 : 576;
    frameBytes = Math.floor(((isMpeg1 ? 144 : 72) * bitrateKbps * 1000) / sampleRate) + padding;
  }
  if (!Number.isFinite(frameBytes) || frameBytes < 4) {
    return null;
  }
  return { frameBytes, sampleRate, samplesPerFrame, bitrateKbps };
}

function readId3v2TagSize(bytes: Uint8Array): number {
  if (bytes.length < 10 || readAscii(bytes, 0, 3) !== 'ID3') {
    return 0;
  }
  const size =
    ((bytes[6] & 0x7f) << 21) |
    ((bytes[7] & 0x7f) << 14) |
    ((bytes[8] & 0x7f) << 7) |
    (bytes[9] & 0x7f);
  return 10 + size + ((bytes[5] & 0x10) !== 0 ? 10 : 0);
}

function looksLikeMp3(bytes: Uint8Array): boolean {
  if (bytes.length >= 3 && readAscii(bytes, 0, 3) === 'ID3') {
    return true;
  }
  const searchLimit = Math.min(bytes.length - 4, 4096);
  for (let index = 0; index <= searchLimit; index += 1) {
    if (parseAssistantMp3FrameHeader(bytes, index)) {
      return true;
    }
  }
  return false;
}

/** 逐帧扫描 MP3 估算时长（毫秒）；无法识别帧头时返回 undefined。 */
export function estimateAssistantMp3DurationMs(bytes: Uint8Array): number | undefined {
  let offset = readId3v2TagSize(bytes);
  let end = bytes.length;
  if (end - offset >= 128 && readAscii(bytes, end - 128, 3) === 'TAG') {
    end -= 128; // ID3v1
  }
  while (offset + 4 <= end && !parseAssistantMp3FrameHeader(bytes, offset)) {
    offset += 1;
  }
  if (offset + 4 > end) {
    return undefined;
  }

  const firstFrameOffset = offset;
  const firstFrame = parseAssistantMp3FrameHeader(bytes, offset);
  let totalSeconds = 0;
  let frames = 0;
  while (offset + 4 <= end && frames < 500_000) {
    const frame = parseAssistantMp3FrameHeader(bytes, offset);
    if (!frame) {
      offset += 1;
      continue;
    }
    if (offset + frame.frameBytes > end) {
      break;
    }
    totalSeconds += frame.samplesPerFrame / frame.sampleRate;
    offset += frame.frameBytes;
    frames += 1;
  }
  if (frames === 0 || !firstFrame) {
    return undefined;
  }
  const scannedMs = Math.max(0, Math.round(totalSeconds * 1000));
  if (frames > 1) {
    return scannedMs;
  }
  // 只有一帧（例如截断文件 / 帧头后跟填充数据）时，逐帧累计会严重低估；
  // 改用首帧码率对剩余字节做 CBR 估算，保证 GLM 的 30 秒限制判断不至于漏放。
  const cbrMs = Math.round(((end - firstFrameOffset) * 8) / firstFrame.bitrateKbps);
  return Math.max(scannedMs, cbrMs);
}

/**
 * 估算音频时长：WAV 走 RIFF 头（支持非 PCM 的 byteRate 推算），MP3 逐帧累计，
 * Ogg Opus 不做估算（返回 undefined；GLM / MiMo 本来也不接受 Ogg）。
 */
export function estimateAssistantAudioDurationMs(
  bytes: Uint8Array,
  audioKind: AssistantAsrAudioKind,
): number | undefined {
  if (audioKind === 'wav') {
    return parseAssistantWavInfo(bytes)?.durationMs;
  }
  if (audioKind === 'mp3') {
    return estimateAssistantMp3DurationMs(bytes);
  }
  return undefined;
}
