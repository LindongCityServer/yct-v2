import { resolveAssistantSiteDefault, resolveAssistantSiteDefaultKey } from './default-key';
import type { AssistantMediaSiteAuth } from './media-auth';
import {
  getAssistantProvider,
  isAssistantProviderId,
  type AssistantProvider,
  type AssistantProviderId,
} from './providers';

/**
 * 问一问 / 导航问一问的 LLM 语音合成（TTS）服务端实现：
 *
 * - DeepSeek：`POST /v1/tools/tts`，`{ text, voice_id, format: 'wav', filter_markdown: true }`，
 *   直接返回 `audio/wav`；`stella`（女）/ `tide`（男）；不支持语速。
 * - GLM：`POST /audio/speech`，`{ model: 'glm-tts', input, voice, response_format: 'wav', speed: 1, volume: 1 }`；
 *   `tongtong`（女）/ `xiaochen`（男）；`input` 最长 1024 字符。
 * - MiMo：`POST /chat/completions`，`{ model: 'mimo-v2.5-tts', messages: [...], audio: { format: 'wav', voice } }`；
 *   音频在 `choices[0].message.audio.data`（base64）；中文 `冰糖` / `茉莉`（女）、`苏打` / `白桦`（男），
 *   英文 `Chloe`（女）/ `Milo`（男）。目标文本放在 assistant 消息；粤语时另加 user 自然语言风格指令。
 *
 * 文本统一限制 1024 字符；`gender` 缺省/auto 取女声；`language` 缺省/auto/zh 用中文音色，
 * `en` 对 MiMo 用英文音色，`yue` 用中文音色、user 风格指令并在 MiMo 文本前加 `(粤语)` 风格标签。
 */

export const ASSISTANT_TTS_TIMEOUT_MS = 45_000;
export const MAXIMUM_TTS_TEXT_LENGTH = 1024;
export const MAXIMUM_TTS_KEY_LENGTH = 512;
/** TTS 请求体上限：1024 字符 JSON 远小于该值，留出转义与字段余量。 */
export const MAXIMUM_TTS_BODY_BYTES = 32 * 1024;
export const MAXIMUM_TTS_AUDIO_BYTES = 32 * 1024 * 1024;

export const GLM_TTS_MODEL = 'glm-tts';
export const MIMO_TTS_MODEL = 'mimo-v2.5-tts';

export type AssistantTtsGender = 'auto' | 'female' | 'male';
export type AssistantTtsLanguage = 'auto' | 'zh' | 'yue' | 'en';
export type AssistantTtsResolvedGender = 'female' | 'male';
export type AssistantTtsResolvedLanguage = 'zh' | 'yue' | 'en';

export const assistantTtsVoiceTable = {
  deepseek: { female: 'stella', male: 'tide' },
  glm: { female: 'tongtong', male: 'xiaochen' },
  mimo: {
    zh: { female: '冰糖', male: '苏打' },
    yue: { female: '冰糖', male: '苏打' },
    en: { female: 'Chloe', male: 'Milo' },
  },
} as const;

export interface AssistantTtsVoice {
  voice: string;
  gender: AssistantTtsResolvedGender;
  language: AssistantTtsResolvedLanguage;
}

export interface AssistantTtsResult {
  audio: Uint8Array;
  contentType: 'audio/wav';
  providerId: AssistantProviderId;
  voice: string;
}

export interface SynthesizeAssistantSpeechInput {
  text: string;
  /** 缺省按 DeepSeek 处理。 */
  providerId?: string;
  gender?: unknown;
  language?: unknown;
  apiKey: string;
  signal?: AbortSignal;
}

export class AssistantTtsError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AssistantTtsError';
    this.status = status;
    this.code = code;
  }
}

/**
 * 站点默认 TTS：只用 `YCT_WEB_ASSISTANT_KEY` + `resolveAssistantSiteDefault().providerId`。
 * 旧版 `YCT_DEEPSEEK_ASR_KEY` / `DEEPSEEK_API_KEY` 是 ASR 专用回退，不用于 TTS。
 */
export function resolveAssistantTtsSiteAuth(
  environment: Record<string, string | undefined> = process.env,
): AssistantMediaSiteAuth | null {
  const site = resolveAssistantSiteDefault(environment);
  const siteKey = resolveAssistantSiteDefaultKey(environment);
  if (!site.available || !siteKey) {
    return null;
  }
  return { providerId: site.providerId, apiKey: siteKey };
}

export function normalizeAssistantTtsText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeAssistantTtsGender(value: unknown): AssistantTtsGender {
  if (value === 'female' || value === 'male') {
    return value;
  }
  return 'auto';
}

export function normalizeAssistantTtsLanguage(value: unknown): AssistantTtsLanguage {
  if (value === 'zh' || value === 'yue' || value === 'en') {
    return value;
  }
  return 'auto';
}

/**
 * 解析实际使用的音色：
 * - gender：male → 男声；female / auto / 缺省 / 未知值 → 女声；
 * - language：en → MiMo 英文音色；yue → 中文音色（文本前加 `(粤语)` 风格标签）；zh / auto / 未知值 → 中文音色；
 * - DeepSeek / GLM 只有预置通用音色，language 不改变 voice 选择（DeepSeek 按文本自动识别中文/粤语/英文等语种）。
 */
export function resolveAssistantTtsVoice(input: {
  providerId: AssistantProviderId;
  gender?: unknown;
  language?: unknown;
}): AssistantTtsVoice {
  const requestedGender = normalizeAssistantTtsGender(input.gender);
  const requestedLanguage = normalizeAssistantTtsLanguage(input.language);
  const gender: AssistantTtsResolvedGender = requestedGender === 'male' ? 'male' : 'female';
  const language: AssistantTtsResolvedLanguage =
    requestedLanguage === 'en' ? 'en' : requestedLanguage === 'yue' ? 'yue' : 'zh';

  switch (input.providerId) {
    case 'glm':
      return { voice: assistantTtsVoiceTable.glm[gender], gender, language };
    case 'mimo':
      return { voice: assistantTtsVoiceTable.mimo[language][gender], gender, language };
    case 'deepseek':
    default:
      return { voice: assistantTtsVoiceTable.deepseek[gender], gender, language };
  }
}

/** 合成语音，返回 WAV 字节；异常统一转换为带 HTTP 状态码的 AssistantTtsError。 */
export async function synthesizeAssistantSpeech(
  input: SynthesizeAssistantSpeechInput,
): Promise<AssistantTtsResult> {
  const providerId = normalizeTtsProviderId(input.providerId);
  if (!providerId) {
    throw new AssistantTtsError(400, 'invalid_provider', '不支持的语音服务商。');
  }
  const provider = getAssistantProvider(providerId);
  if (!provider) {
    throw new AssistantTtsError(503, 'provider_error', '语音合成服务没有配置。');
  }

  const text = normalizeAssistantTtsText(input.text);
  if (!text) {
    throw new AssistantTtsError(400, 'invalid_request', '语音合成文本不能为空。');
  }
  if (text.length > MAXIMUM_TTS_TEXT_LENGTH) {
    throw new AssistantTtsError(
      400,
      'invalid_request',
      `语音合成文本最长 ${MAXIMUM_TTS_TEXT_LENGTH} 个字符。`,
    );
  }

  const voice = resolveAssistantTtsVoice({
    providerId,
    gender: input.gender,
    language: input.language,
  });

  return runAssistantTtsOperation(input.signal, async (signal) => {
    let audio: Uint8Array;
    switch (providerId) {
      case 'deepseek':
        audio = await synthesizeWithDeepseek({
          provider,
          apiKey: input.apiKey,
          text,
          voice: voice.voice,
          signal,
        });
        break;
      case 'glm':
        audio = await synthesizeWithGlm({
          provider,
          apiKey: input.apiKey,
          text,
          voice: voice.voice,
          signal,
        });
        break;
      case 'mimo':
        audio = await synthesizeWithMimo({
          provider,
          apiKey: input.apiKey,
          text,
          voice: voice.voice,
          language: voice.language,
          signal,
        });
        break;
    }

    if (audio.length === 0) {
      throw new AssistantTtsError(502, 'provider_error', '语音合成服务没有返回音频，请稍后再试。');
    }
    if (audio.length > MAXIMUM_TTS_AUDIO_BYTES) {
      throw new AssistantTtsError(502, 'provider_error', '语音合成返回的音频过大，请稍后再试。');
    }
    return { audio, contentType: 'audio/wav', providerId, voice: voice.voice };
  });
}

function normalizeTtsProviderId(value: unknown): AssistantProviderId | null {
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

async function runAssistantTtsOperation<T>(
  requestSignal: AbortSignal | undefined,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ASSISTANT_TTS_TIMEOUT_MS);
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
    if (error instanceof AssistantTtsError) {
      throw error;
    }
    if (controller.signal.aborted) {
      throw new AssistantTtsError(504, 'timeout', '语音合成超时，请稍后重试。');
    }
    throw new AssistantTtsError(502, 'provider_error', '无法连接语音合成服务，请检查网络后重试。');
  } finally {
    clearTimeout(timeout);
    requestSignal?.removeEventListener('abort', handleAbort);
  }
}

async function synthesizeWithDeepseek(input: {
  provider: AssistantProvider;
  apiKey: string;
  text: string;
  voice: string;
  signal: AbortSignal;
}): Promise<Uint8Array> {
  const response = await fetch(`${input.provider.baseUrl}/v1/tools/tts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      text: input.text,
      voice_id: input.voice,
      format: 'wav',
      filter_markdown: true,
    }),
    signal: input.signal,
  });
  return readAssistantTtsResponse(response);
}

async function synthesizeWithGlm(input: {
  provider: AssistantProvider;
  apiKey: string;
  text: string;
  voice: string;
  signal: AbortSignal;
}): Promise<Uint8Array> {
  const response = await fetch(`${input.provider.baseUrl}/audio/speech`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: GLM_TTS_MODEL,
      input: input.text,
      voice: input.voice,
      response_format: 'wav',
      speed: 1,
      volume: 1,
    }),
    signal: input.signal,
  });
  return readAssistantTtsResponse(response);
}

async function synthesizeWithMimo(input: {
  provider: AssistantProvider;
  apiKey: string;
  text: string;
  voice: string;
  language: AssistantTtsResolvedLanguage;
  signal: AbortSignal;
}): Promise<Uint8Array> {
  // MiMo TTS 支持在目标文本开头用 `(粤语)` 风格标签切换粤语；中英文通过预置音色区分。
  // 另按文档在 user 消息里补充自然语言风格指令，帮助模型稳定输出粤语口语。
  const isCantonese = input.language === 'yue';
  const content = isCantonese ? `(粤语)${input.text}` : input.text;
  const messages = [
    ...(isCantonese
      ? [
          {
            role: 'user',
            content:
              '请用自然、地道的粤语（广东话）口语朗读下面的内容，保持原文意思，不要改成普通话朗读。',
          },
        ]
      : []),
    { role: 'assistant', content },
  ];
  const response = await fetch(`${input.provider.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MIMO_TTS_MODEL,
      messages,
      audio: { format: 'wav', voice: input.voice },
    }),
    signal: input.signal,
  });
  if (!response.ok) {
    throw createAssistantTtsHttpError(response.status);
  }
  const payload = await readAssistantTtsJson(response);
  const base64 = extractAssistantTtsBase64(payload);
  if (!base64) {
    throw new AssistantTtsError(502, 'provider_error', '语音合成服务没有返回音频，请稍后再试。');
  }
  return decodeAssistantTtsBase64(base64);
}

/** DeepSeek / GLM 正常返回 audio/wav 字节；网关返回 JSON 时兼容 base64 音频字段。 */
async function readAssistantTtsResponse(response: Response): Promise<Uint8Array> {
  if (!response.ok) {
    throw createAssistantTtsHttpError(response.status);
  }
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('json')) {
    const payload = await readAssistantTtsJson(response);
    const base64 = extractAssistantTtsBase64(payload);
    if (!base64) {
      throw new AssistantTtsError(502, 'provider_error', '语音合成服务没有返回音频，请稍后再试。');
    }
    return decodeAssistantTtsBase64(base64);
  }
  if (contentType.startsWith('text/')) {
    throw new AssistantTtsError(
      502,
      'provider_error',
      '语音合成服务返回了无法识别的内容，请稍后再试。',
    );
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await response.arrayBuffer();
  } catch {
    throw new AssistantTtsError(502, 'provider_error', '无法读取语音合成返回的音频，请稍后再试。');
  }
  if (buffer.byteLength === 0) {
    throw new AssistantTtsError(502, 'provider_error', '语音合成服务没有返回音频，请稍后再试。');
  }
  if (buffer.byteLength > MAXIMUM_TTS_AUDIO_BYTES) {
    throw new AssistantTtsError(502, 'provider_error', '语音合成返回的音频过大，请稍后再试。');
  }
  return new Uint8Array(buffer);
}

async function readAssistantTtsJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new AssistantTtsError(
      502,
      'provider_error',
      '语音合成服务返回了无法解析的结果，请稍后再试。',
    );
  }
}

function createAssistantTtsHttpError(status: number): AssistantTtsError {
  if (status === 400) {
    return new AssistantTtsError(
      400,
      'invalid_request',
      '语音合成服务无法处理这段文本，请调整后重试。',
    );
  }
  if (status === 401 || status === 403) {
    return new AssistantTtsError(401, 'invalid_key', '语音合成 Key 无效或没有访问权限。');
  }
  if (status === 413) {
    return new AssistantTtsError(413, 'too_large', '语音合成文本过长，无法合成。');
  }
  if (status === 429) {
    return new AssistantTtsError(429, 'rate_limited', '语音合成请求过多，请稍后再试。');
  }
  if (status === 408 || status === 504) {
    return new AssistantTtsError(504, 'timeout', '语音合成超时，请稍后重试。');
  }
  if (status === 503) {
    return new AssistantTtsError(503, 'provider_error', '语音合成服务繁忙，请稍后再试。');
  }
  return new AssistantTtsError(502, 'provider_error', '语音合成服务暂不可用，请稍后再试。');
}

/**
 * 从各服务商响应里提取 base64 音频：
 * - MiMo：`choices[0].message.audio.data`；
 * - 兼容 `audio.data` / `audio` / `data` / `audioContent` / `result` 等字段；
 * - 去掉 `data:audio/wav;base64,` 前缀。
 */
export function extractAssistantTtsBase64(payload: unknown): string | null {
  if (!isRecord(payload)) {
    return null;
  }

  const choices = payload.choices;
  if (Array.isArray(choices)) {
    for (const choice of choices) {
      if (!isRecord(choice)) {
        continue;
      }
      if (isRecord(choice.message)) {
        const fromMessage = readBase64AudioValue(choice.message.audio);
        if (fromMessage) {
          return fromMessage;
        }
      }
      const fromChoice = readBase64AudioValue(choice.audio);
      if (fromChoice) {
        return fromChoice;
      }
    }
  }

  for (const key of ['audio', 'data', 'audioContent', 'audio_content', 'result']) {
    const value = readBase64AudioValue(payload[key]);
    if (value) {
      return value;
    }
  }
  return null;
}

function readBase64AudioValue(value: unknown): string | null {
  if (typeof value === 'string') {
    return normalizeBase64Audio(value);
  }
  if (isRecord(value)) {
    if (typeof value.data === 'string') {
      return normalizeBase64Audio(value.data);
    }
    if (typeof value.base64 === 'string') {
      return normalizeBase64Audio(value.base64);
    }
    if (typeof value.audio === 'string') {
      return normalizeBase64Audio(value.audio);
    }
  }
  return null;
}

function normalizeBase64Audio(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const withoutDataUrl = trimmed.replace(/^data:[^;,]+;base64,/i, '').trim();
  return withoutDataUrl || null;
}

function decodeAssistantTtsBase64(value: string): Uint8Array {
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length === 0) {
    throw new AssistantTtsError(502, 'provider_error', '语音合成服务没有返回音频，请稍后再试。');
  }
  if (decoded.length > MAXIMUM_TTS_AUDIO_BYTES) {
    throw new AssistantTtsError(502, 'provider_error', '语音合成返回的音频过大，请稍后再试。');
  }
  const bytes = new Uint8Array(decoded.length);
  bytes.set(decoded);
  return bytes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
