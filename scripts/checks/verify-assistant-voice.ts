/**
 * 问一问语音校验：WAV 编码、重采样、Shift 手势状态机、ASR 路由（DeepSeek / GLM / MiMo）、
 * GLM 30 秒切片、TTS 路由（三服务商 + BYOK / 站点默认 + 限流）与 TTS 音色。
 *
 * 运行：pnpm assistant:voice:check
 */
import {
  GLM_ASR_CHUNK_DURATION_MS,
  GLM_ASR_MAXIMUM_DURATION_MS,
  GLM_ASR_MODEL,
  MAXIMUM_ASR_AUDIO_BYTES,
  MAXIMUM_ASR_KEY_LENGTH,
  MAXIMUM_MIMO_ASR_AUDIO_BYTES,
  MAXIMUM_MIMO_ASR_BASE64_BYTES,
  MIMO_ASR_MODEL,
  detectAssistantAsrAudioKind,
  estimateAssistantAudioDurationMs,
  estimateAssistantMp3DurationMs,
  extractGlmAsrText,
  extractMimoAsrText,
  isAssistantAsrAudioKindSupported,
  joinAssistantTranscriptParts,
  parseAssistantWavInfo,
  resolveAssistantAsrApiKey,
  resolveAssistantAsrSiteAuth,
  splitAssistantPcm16Wav,
} from '../../apps/web/lib/assistant/asr';
import {
  GLM_TTS_MODEL,
  MAXIMUM_TTS_BODY_BYTES,
  MAXIMUM_TTS_KEY_LENGTH,
  MAXIMUM_TTS_TEXT_LENGTH,
  MIMO_TTS_MODEL,
  extractAssistantTtsBase64,
  normalizeAssistantTtsText,
  resolveAssistantTtsSiteAuth,
  resolveAssistantTtsVoice,
} from '../../apps/web/lib/assistant/tts';
import {
  MAXIMUM_MEDIA_KEY_LENGTH,
  isAssistantMediaCrossOriginBrowserRequest,
  normalizeAssistantMediaProviderId,
  resolveAssistantMediaProviderId,
} from '../../apps/web/lib/assistant/media-auth';
import {
  consumeAssistantVoiceRateLimit,
  resetAssistantVoiceRateLimit,
} from '../../apps/web/lib/assistant/voice-rate-limit';
import { POST as transcribeRoute } from '../../apps/web/app/api/assistant/transcribe/route';
import { POST as ttsRoute } from '../../apps/web/app/api/assistant/tts/route';
import { ensureAssistantLoginSession } from './assistant-check-session';
import {
  ShiftVoiceShortcut,
  type ShiftVoiceShortcutContext,
  type ShiftVoiceShortcutKeyEvent,
} from '../../apps/web/lib/assistant/voice-hotkeys';
import {
  assistantVoiceMaximumDurationMs,
  buildPcm16WavBuffer,
  mergeFloat32Chunks,
  resampleLinear,
} from '../../apps/web/lib/client-assistant-voice';

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail?: string) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------------------
// 通用夹具
// ---------------------------------------------------------------------------

const trackedEnvKeys = [
  'YCT_WEB_ASSISTANT_KEY',
  'YCT_WEB_ASSISTANT_PROVIDER',
  'YCT_DEEPSEEK_ASR_KEY',
  'DEEPSEEK_API_KEY',
  'YCT_PUBLIC_SITE_URL',
] as const;

type TrackedEnvKey = (typeof trackedEnvKeys)[number];

function snapshotTrackedEnv(): Record<TrackedEnvKey, string | undefined> {
  const snapshot = {} as Record<TrackedEnvKey, string | undefined>;
  for (const key of trackedEnvKeys) {
    snapshot[key] = process.env[key];
  }
  return snapshot;
}

function restoreTrackedEnv(snapshot: Record<TrackedEnvKey, string | undefined>): void {
  for (const key of trackedEnvKeys) {
    const value = snapshot[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function clearTrackedEnv(): void {
  for (const key of trackedEnvKeys) {
    delete process.env[key];
  }
}

function bytesOf(value: ArrayBuffer | Uint8Array): Uint8Array {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

/** 生成指定时长的 16 kHz 单声道 16 位 PCM WAV。 */
function createWavWithDuration(durationMs: number, sampleRate = 16_000): ArrayBuffer {
  const sampleCount = Math.max(1, Math.round((sampleRate * durationMs) / 1000));
  return buildPcm16WavBuffer(new Float32Array(sampleCount).fill(0.1), sampleRate);
}

/** 生成 8 位 PCM WAV：时长可解析，但不是可切片的 16 位 PCM WAV。 */
function create8BitPcmWav(durationMs: number, sampleRate = 16_000): ArrayBuffer {
  const dataSize = Math.round((sampleRate * durationMs) / 1000);
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  writeViewAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeViewAscii(view, 8, 'WAVE');
  writeViewAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true); // 8 位单声道
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  writeViewAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);
  return buffer;
}

function writeViewAscii(view: DataView, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}

/**
 * 生成 MPEG1 Layer III、128 kbps、44.1 kHz、无 padding 的静音帧：
 * 每帧 417 字节 / 1152 采样 ≈ 26.12 ms；1200 帧 ≈ 31.35 秒。
 */
function createMp3Frames(frameCount: number): Uint8Array {
  const frameBytes = 417;
  const bytes = new Uint8Array(frameBytes * frameCount);
  for (let index = 0; index < frameCount; index += 1) {
    const offset = index * frameBytes;
    bytes[offset] = 0xff;
    bytes[offset + 1] = 0xfb;
    bytes[offset + 2] = 0x90;
    bytes[offset + 3] = 0x00;
  }
  return bytes;
}

interface RecordedRequest {
  url: string;
  headers: Headers;
  body: unknown;
}

type FetchResponder = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Response | Promise<Response>;

function createMockFetch() {
  const requests: RecordedRequest[] = [];
  let responder: FetchResponder = () => Response.json({ text: '默认转写', duration_ms: 1000 });

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    requests.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: init?.body,
    });
    return responder(input, init);
  };

  return {
    requests,
    fetch: fetchImpl as typeof fetch,
    setResponder(next: FetchResponder) {
      responder = next;
    },
    reset() {
      requests.length = 0;
    },
  };
}

function buildTranscribeRequest(
  options: {
    cookie?: string;
    /** 显式声明匿名请求；不带 cookie 时本身就是匿名。 */
    withoutCookie?: boolean;
    bytes?: ArrayBuffer | Uint8Array;
    key?: string;
    providerId?: string;
    providerField?: string;
    origin?: string;
    filename?: string;
  } = {},
): Request {
  const form = new FormData();
  const bytes = options.bytes ?? new Uint8Array(createWavWithDuration(100));
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), options.filename ?? 'question.wav');
  if (options.providerField !== undefined) {
    form.append('providerId', options.providerField);
  }
  const headers: Record<string, string> = {};
  if (options.cookie && !options.withoutCookie) {
    headers.cookie = options.cookie;
  }
  if (options.key) {
    headers['x-yct-provider-key'] = options.key;
  }
  if (options.providerId) {
    headers['x-yct-provider-id'] = options.providerId;
  }
  if (options.origin) {
    headers.origin = options.origin;
  }
  return new Request('http://127.0.0.1/api/assistant/transcribe', {
    method: 'POST',
    headers,
    body: form,
  });
}

function buildTtsRequest(
  options: {
    cookie?: string;
    /** 显式声明匿名请求；不带 cookie 时本身就是匿名。 */
    withoutCookie?: boolean;
    body?: unknown;
    rawBody?: string;
    key?: string;
    providerId?: string;
    origin?: string;
    signal?: AbortSignal;
  } = {},
): Request {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.cookie && !options.withoutCookie) {
    headers.cookie = options.cookie;
  }
  if (options.key) {
    headers['x-yct-provider-key'] = options.key;
  }
  if (options.providerId) {
    headers['x-yct-provider-id'] = options.providerId;
  }
  if (options.origin) {
    headers.origin = options.origin;
  }
  return new Request('http://127.0.0.1/api/assistant/tts', {
    method: 'POST',
    headers,
    body: options.rawBody ?? JSON.stringify(options.body ?? { text: '请带我去临东港。' }),
    signal: options.signal,
  });
}

function readAscii(view: DataView, offset: number, length: number): string {
  let text = '';
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(view.getUint8(offset + index));
  }
  return text;
}

// ---------------------------------------------------------------------------
// 1. WAV 编码与重采样（浏览器侧，保持不变）
// ---------------------------------------------------------------------------

function checkWavEncoding() {
  console.log('── 1. WAV 编码与重采样 ─────────────────────────');
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2]);
  const buffer = buildPcm16WavBuffer(samples, 16_000);
  const view = new DataView(buffer);

  check(
    'WAV 使用 RIFF/WAVE 容器',
    readAscii(view, 0, 4) === 'RIFF' && readAscii(view, 8, 4) === 'WAVE',
  );
  check(
    'WAV fmt 块是 16 字节的 PCM',
    readAscii(view, 12, 4) === 'fmt ' &&
      view.getUint16(16, true) === 16 &&
      view.getUint16(20, true) === 1,
  );
  check(
    'WAV 单声道 16 位 16 kHz',
    view.getUint16(22, true) === 1 &&
      view.getUint16(34, true) === 16 &&
      view.getUint32(24, true) === 16_000,
  );
  check(
    'WAV 数据块长度正确',
    readAscii(view, 36, 4) === 'data' && view.getUint32(40, true) === samples.length * 2,
  );
  check(
    'WAV 采样按 int16 量化并截断越界值',
    view.getInt16(44, true) === 0 &&
      view.getInt16(46, true) === 16383 &&
      view.getInt16(48, true) === -16384 &&
      view.getInt16(50, true) === 32767 &&
      view.getInt16(52, true) === -32768 &&
      view.getInt16(54, true) === 32767 &&
      view.getInt16(56, true) === -32768,
  );

  const merged = mergeFloat32Chunks([new Float32Array([1, 2]), new Float32Array([3])]);
  check('多段 PCM 可以拼接', merged.length === 3 && merged[2] === 3);

  const sameRate = resampleLinear(new Float32Array([1, 2, 3]), 16_000, 16_000);
  check('同采样率不重采样', sameRate.length === 3 && sameRate[1] === 2);

  const downsampled = resampleLinear(new Float32Array(48_000).fill(0.25), 48_000, 16_000);
  check('48 kHz 重采样到 16 kHz 长度正确', downsampled.length === 16_000);
  check(
    '重采样保持常量信号',
    Math.abs(downsampled[0] - 0.25) < 1e-6 && Math.abs(downsampled[15_999] - 0.25) < 1e-6,
  );
  check('空输入重采样不崩溃', resampleLinear(new Float32Array(0), 48_000, 16_000).length === 0);
}

// ---------------------------------------------------------------------------
// 2. ASR 格式 / Key / 服务商 / WAV 切片 / TTS 音色纯函数
// ---------------------------------------------------------------------------

function checkAsrDetection() {
  console.log('── 2. ASR 格式、Key 与纯函数 ───────────────────');
  const wavHeader = new Uint8Array(12);
  wavHeader.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
  check('识别 WAV 内容', detectAssistantAsrAudioKind(wavHeader) === 'wav');
  check(
    '识别 Ogg Opus 内容',
    detectAssistantAsrAudioKind(new Uint8Array([0x4f, 0x67, 0x67, 0x53])) === 'ogg',
  );
  check('识别裸 MP3 帧', detectAssistantAsrAudioKind(createMp3Frames(1)) === 'mp3');
  check(
    '识别带 ID3 标签的 MP3',
    detectAssistantAsrAudioKind(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0])) === 'mp3',
  );
  check('拒绝未知音频内容', detectAssistantAsrAudioKind(new Uint8Array([1, 2, 3, 4, 5])) === null);
  check('过短内容不误判', detectAssistantAsrAudioKind(new Uint8Array([0x52, 0x49])) === null);

  check(
    'DeepSeek 支持 WAV / Ogg，不支持 MP3',
    isAssistantAsrAudioKindSupported('deepseek', 'wav') &&
      isAssistantAsrAudioKindSupported('deepseek', 'ogg') &&
      !isAssistantAsrAudioKindSupported('deepseek', 'mp3'),
  );
  check(
    'GLM 支持 WAV / MP3，不支持 Ogg',
    isAssistantAsrAudioKindSupported('glm', 'wav') &&
      isAssistantAsrAudioKindSupported('glm', 'mp3') &&
      !isAssistantAsrAudioKindSupported('glm', 'ogg'),
  );
  check(
    'MiMo 支持 WAV / MP3，不支持 Ogg',
    isAssistantAsrAudioKindSupported('mimo', 'wav') &&
      isAssistantAsrAudioKindSupported('mimo', 'mp3') &&
      !isAssistantAsrAudioKindSupported('mimo', 'ogg'),
  );

  check(
    '旧版访客 Key 优先于站点默认 Key',
    resolveAssistantAsrApiKey('  sk-visitor  ', { YCT_DEEPSEEK_ASR_KEY: 'sk-site' }) ===
      'sk-visitor',
  );
  check(
    '旧版没有访客 Key 时回退站点默认 Key',
    resolveAssistantAsrApiKey('', { YCT_DEEPSEEK_ASR_KEY: 'sk-site' }) === 'sk-site',
  );
  check(
    '仍兼容 DEEPSEEK_API_KEY',
    resolveAssistantAsrApiKey('', { DEEPSEEK_API_KEY: 'sk-env' }) === 'sk-env',
  );
  check('旧版都没有时返回空字符串', resolveAssistantAsrApiKey('', {}) === '');

  // 站点默认服务商解析（新逻辑）。
  const siteGlm = resolveAssistantAsrSiteAuth({
    YCT_WEB_ASSISTANT_KEY: 'sk-site',
    YCT_WEB_ASSISTANT_PROVIDER: 'glm',
    YCT_DEEPSEEK_ASR_KEY: 'sk-legacy',
    DEEPSEEK_API_KEY: 'sk-env',
  });
  check(
    '站点默认 GLM 使用 YCT_WEB_ASSISTANT_KEY（不被 DeepSeek 旧 Key 覆盖）',
    siteGlm?.providerId === 'glm' && siteGlm.apiKey === 'sk-site',
  );
  const siteDeepseek = resolveAssistantAsrSiteAuth({
    YCT_WEB_ASSISTANT_KEY: 'sk-site',
    YCT_WEB_ASSISTANT_PROVIDER: 'deepseek',
  });
  check(
    '站点默认 DeepSeek 使用 YCT_WEB_ASSISTANT_KEY',
    siteDeepseek?.providerId === 'deepseek' && siteDeepseek.apiKey === 'sk-site',
  );
  const siteDeepseekLegacy = resolveAssistantAsrSiteAuth({
    YCT_WEB_ASSISTANT_KEY: 'sk-site',
    YCT_DEEPSEEK_ASR_KEY: 'sk-legacy',
  });
  check(
    '站点默认 DeepSeek 优先旧版 YCT_DEEPSEEK_ASR_KEY',
    siteDeepseekLegacy?.providerId === 'deepseek' && siteDeepseekLegacy.apiKey === 'sk-legacy',
  );
  const legacyFallback = resolveAssistantAsrSiteAuth({
    YCT_WEB_ASSISTANT_PROVIDER: 'glm',
    YCT_DEEPSEEK_ASR_KEY: 'sk-legacy',
  });
  check(
    '没有站点默认聊天 Key 时回退旧版 DeepSeek ASR Key',
    legacyFallback?.providerId === 'deepseek' && legacyFallback.apiKey === 'sk-legacy',
  );
  const envFallback = resolveAssistantAsrSiteAuth({ DEEPSEEK_API_KEY: 'sk-env' });
  check(
    '没有站点默认聊天 Key 时回退 DEEPSEEK_API_KEY',
    envFallback?.providerId === 'deepseek' && envFallback.apiKey === 'sk-env',
  );
  check('没有任何站点 ASR Key 时返回 null', resolveAssistantAsrSiteAuth({}) === null);

  // TTS 站点 Key：只用 YCT_WEB_ASSISTANT_KEY，不拿 ASR 专用 Key 兜底。
  const ttsSiteGlm = resolveAssistantTtsSiteAuth({
    YCT_WEB_ASSISTANT_KEY: 'sk-tts',
    YCT_WEB_ASSISTANT_PROVIDER: 'glm',
    YCT_DEEPSEEK_ASR_KEY: 'sk-legacy',
    DEEPSEEK_API_KEY: 'sk-env',
  });
  check(
    'TTS 站点默认 GLM 使用 YCT_WEB_ASSISTANT_KEY',
    ttsSiteGlm?.providerId === 'glm' && ttsSiteGlm.apiKey === 'sk-tts',
  );
  check(
    'TTS 站点默认不拿 ASR 专用 Key 兜底',
    resolveAssistantTtsSiteAuth({
      YCT_DEEPSEEK_ASR_KEY: 'sk-legacy',
      DEEPSEEK_API_KEY: 'sk-env',
    }) === null,
  );
  const ttsSiteDeepseek = resolveAssistantTtsSiteAuth({ YCT_WEB_ASSISTANT_KEY: 'sk-tts' });
  check(
    'TTS 站点默认缺省服务商为 DeepSeek',
    ttsSiteDeepseek?.providerId === 'deepseek' && ttsSiteDeepseek.apiKey === 'sk-tts',
  );

  // GLM / MiMo 响应解析（防御旧格式 / 数组内容）。
  check('GLM 解析 { text }', extractGlmAsrText({ text: '  你好  ' }) === '你好');
  check(
    'GLM 兼容旧版 chat-completion 形态',
    extractGlmAsrText({ choices: [{ message: { content: '旧格式' } }] }) === '旧格式',
  );
  check(
    'GLM 兼容数组形式的 content',
    extractGlmAsrText({
      choices: [{ message: { content: [{ type: 'text', text: '片段' }, '二'] } }],
    }) === '片段二',
  );
  check('GLM 无法解析时返回空字符串', extractGlmAsrText({}) === '');
  check(
    'MiMo 解析 choices[0].message.content',
    extractMimoAsrText({ choices: [{ message: { content: 'MiMo 转写' } }] }) === 'MiMo 转写',
  );
  check(
    'MiMo 兼容文本片段数组',
    extractMimoAsrText({
      choices: [
        {
          message: {
            content: [
              { type: 'text', text: '数组' },
              { type: 'text', text: '内容' },
            ],
          },
        },
      ],
    }) === '数组内容',
  );
  check('MiMo 回退顶层 text', extractMimoAsrText({ text: '回退文本' }) === '回退文本');
  check('MiMo 无法解析时返回空字符串', extractMimoAsrText({ choices: [] }) === '');

  check(
    '分片文本拼接：中文直接相连',
    joinAssistantTranscriptParts(['去临东港', '怎么走']) === '去临东港怎么走',
  );
  check(
    '分片文本拼接：英文补空格',
    joinAssistantTranscriptParts(['go to', 'Lindong Port']) === 'go to Lindong Port',
  );
  check(
    '分片文本拼接：英文句末标点后补空格',
    joinAssistantTranscriptParts(['Turn left.', 'Then go straight.']) ===
      'Turn left. Then go straight.',
  );
  check('分片文本拼接：忽略空白片段', joinAssistantTranscriptParts(['', '  ', '好']) === '好');

  // WAV 解析与 GLM 29 秒切片。
  const wav100 = createWavWithDuration(100);
  const wav100Bytes = bytesOf(wav100);
  const info100 = parseAssistantWavInfo(wav100Bytes);
  check(
    'WAV 解析：格式、声道、采样率、时长',
    info100?.formatTag === 1 &&
      info100.channels === 1 &&
      info100.sampleRate === 16_000 &&
      info100.bitsPerSample === 16 &&
      info100.blockAlign === 2 &&
      info100.byteRate === 32_000 &&
      info100.dataOffset === 44 &&
      info100.dataSize === 3200 &&
      info100.durationMs === 100,
  );
  check('WAV 解析：拒绝非 RIFF 内容', parseAssistantWavInfo(new Uint8Array([1, 2, 3, 4])) === null);

  const wav35Bytes = bytesOf(createWavWithDuration(35_000));
  const info35 = parseAssistantWavInfo(wav35Bytes);
  check('35 秒 WAV 时长解析为 35000ms', info35?.durationMs === 35_000);
  const chunks35 = splitAssistantPcm16Wav(wav35Bytes);
  check('35 秒 WAV 切成 2 段', chunks35?.length === 2);
  const chunkInfos35 = (chunks35 ?? []).map((chunk) => parseAssistantWavInfo(chunk));
  check(
    '切片时长为 29 秒 + 6 秒',
    chunkInfos35[0]?.durationMs === 29_000 && chunkInfos35[1]?.durationMs === 6_000,
  );
  check(
    '每个切片重建标准 44 字节 WAV 头',
    (chunks35 ?? []).every(
      (chunk) =>
        chunk.length >= 44 &&
        readAscii(new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength), 0, 4) ===
          'RIFF' &&
        readAscii(new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength), 8, 4) ===
          'WAVE' &&
        readAscii(new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength), 36, 4) === 'data',
    ),
  );
  const originalPcm = wav35Bytes.subarray(
    info35!.dataOffset,
    info35!.dataOffset + info35!.dataSize,
  );
  const rebuiltPcm = new Uint8Array(
    (chunks35 ?? []).reduce((sum, chunk) => sum + chunk.length - 44, 0),
  );
  let rebuiltOffset = 0;
  for (const chunk of chunks35 ?? []) {
    rebuiltPcm.set(chunk.subarray(44), rebuiltOffset);
    rebuiltOffset += chunk.length - 44;
  }
  check('切片前后 PCM 数据逐字节一致', bytesEqual(originalPcm, rebuiltPcm));

  const chunks60 = splitAssistantPcm16Wav(bytesOf(createWavWithDuration(60_000)));
  check(
    '60 秒 WAV 切成 29 + 29 + 2 秒三段',
    chunks60?.length === 3 &&
      parseAssistantWavInfo(chunks60[0])?.durationMs === 29_000 &&
      parseAssistantWavInfo(chunks60[1])?.durationMs === 29_000 &&
      parseAssistantWavInfo(chunks60[2])?.durationMs === 2_000,
  );

  const chunksShort = splitAssistantPcm16Wav(wav100Bytes);
  check(
    '短 WAV 切片返回 1 段且内容一致',
    chunksShort?.length === 1 && bytesEqual(chunksShort[0], wav100Bytes),
  );

  const chunksCustom = splitAssistantPcm16Wav(wav35Bytes, { chunkDurationMs: 10_000 });
  check(
    '支持自定义切片时长（10 秒 × 3 + 5 秒）',
    chunksCustom?.length === 4 &&
      parseAssistantWavInfo(chunksCustom[0])?.durationMs === 10_000 &&
      parseAssistantWavInfo(chunksCustom[3])?.durationMs === 5_000,
  );
  check(
    '非 16 位 PCM WAV 不可切片',
    splitAssistantPcm16Wav(bytesOf(create8BitPcmWav(35_000))) === null,
  );
  check('未知内容不可切片', splitAssistantPcm16Wav(new Uint8Array([1, 2, 3, 4, 5])) === null);

  // MP3 时长估算：1200 帧 ≈ 31.35 秒，足以触发 GLM 的 30 秒限制。
  const mp3Long = createMp3Frames(1200);
  const mp3LongMs = estimateAssistantMp3DurationMs(mp3Long);
  check('MP3 逐帧估算时长（1200 帧 ≈ 31347ms）', mp3LongMs === 31_347, `actual=${mp3LongMs}`);
  check(
    'MP3 时长估算可按音频类型分发',
    estimateAssistantAudioDurationMs(mp3Long, 'mp3') === 31_347,
  );
  const mp3WithId3 = new Uint8Array(10 + mp3Long.length);
  mp3WithId3.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0], 0);
  mp3WithId3.set(mp3Long, 10);
  check('跳过 ID3v2 标签后估算 MP3 时长', estimateAssistantMp3DurationMs(mp3WithId3) === 31_347);
  const mp3Short = createMp3Frames(192);
  const mp3ShortMs = estimateAssistantAudioDurationMs(mp3Short, 'mp3');
  check(
    '短 MP3 时长估算低于 30 秒',
    mp3ShortMs !== undefined && mp3ShortMs > 4_900 && mp3ShortMs < 5_100,
    `actual=${mp3ShortMs}`,
  );
  const truncatedMp3 = new Uint8Array(500_000);
  truncatedMp3.set([0xff, 0xfb, 0x90, 0x00], 0);
  const truncatedMp3Ms = estimateAssistantMp3DurationMs(truncatedMp3);
  check(
    '单帧 + 填充的截断 MP3 用码率回退估算（500000 B @128kbps ≈ 31250ms）',
    truncatedMp3Ms === 31_250,
    `actual=${truncatedMp3Ms}`,
  );

  // TTS 音色映射。
  const voiceDeepseekAuto = resolveAssistantTtsVoice({ providerId: 'deepseek' });
  check(
    'DeepSeek gender=auto → stella（女声）',
    voiceDeepseekAuto.voice === 'stella' && voiceDeepseekAuto.gender === 'female',
  );
  check(
    'DeepSeek male → tide',
    resolveAssistantTtsVoice({ providerId: 'deepseek', gender: 'male' }).voice === 'tide',
  );
  check(
    'GLM 默认 → tongtong，male → xiaochen',
    resolveAssistantTtsVoice({ providerId: 'glm' }).voice === 'tongtong' &&
      resolveAssistantTtsVoice({ providerId: 'glm', gender: 'male' }).voice === 'xiaochen',
  );
  const mimoZh = resolveAssistantTtsVoice({ providerId: 'mimo', language: 'zh' });
  check(
    'MiMo 中文默认 → 冰糖，male → 苏打',
    mimoZh.voice === '冰糖' &&
      mimoZh.language === 'zh' &&
      resolveAssistantTtsVoice({ providerId: 'mimo', gender: 'male' }).voice === '苏打',
  );
  check(
    'MiMo 英文 → Chloe / Milo',
    resolveAssistantTtsVoice({ providerId: 'mimo', language: 'en' }).voice === 'Chloe' &&
      resolveAssistantTtsVoice({ providerId: 'mimo', language: 'en', gender: 'male' }).voice ===
        'Milo',
  );
  const mimoYue = resolveAssistantTtsVoice({ providerId: 'mimo', language: 'yue' });
  check(
    'MiMo 粤语使用中文音色（不加口音前缀）',
    mimoYue.voice === '冰糖' && mimoYue.language === 'yue',
  );
  check(
    '未知 gender / language 回退 auto 默认（女声、中文）',
    resolveAssistantTtsVoice({
      providerId: 'mimo',
      gender: 'robot',
      language: 'fr',
    }).voice === '冰糖' &&
      resolveAssistantTtsVoice({ providerId: 'mimo', gender: 'robot' }).gender === 'female',
  );
  check(
    'TTS 文本归一：去首尾空白，非字符串视为空',
    normalizeAssistantTtsText('  你好  ') === '你好' &&
      normalizeAssistantTtsText('   ') === '' &&
      normalizeAssistantTtsText(123) === '',
  );
  check(
    'TTS 文本上限 1024 字符，请求体上限 32 KiB',
    MAXIMUM_TTS_TEXT_LENGTH === 1024 && MAXIMUM_TTS_BODY_BYTES === 32 * 1024,
  );
  check(
    '媒体 Key 上限 512，与 ASR / TTS 常量一致',
    MAXIMUM_MEDIA_KEY_LENGTH === 512 &&
      MAXIMUM_ASR_KEY_LENGTH === 512 &&
      MAXIMUM_TTS_KEY_LENGTH === 512,
  );

  // base64 音频提取（MiMo 主路径 + 通用回退）。
  check(
    '提取 MiMo choices[0].message.audio.data',
    extractAssistantTtsBase64({ choices: [{ message: { audio: { data: 'QUJD' } } }] }) === 'QUJD',
  );
  check(
    '提取音频时去掉 data URL 前缀',
    extractAssistantTtsBase64({ audio: 'data:audio/wav;base64,QUJD' }) === 'QUJD',
  );
  check('没有音频字段时返回 null', extractAssistantTtsBase64({ choices: [] }) === null);
}

function checkMediaAuthHelpers() {
  console.log('── 2b. 媒体访问策略纯函数 ───────────────────────');
  check(
    '服务商 ID 归一：大小写 / 空白 / 未知值',
    normalizeAssistantMediaProviderId(' GLM ') === 'glm' &&
      normalizeAssistantMediaProviderId('mimo') === 'mimo' &&
      normalizeAssistantMediaProviderId('unknown') === null &&
      normalizeAssistantMediaProviderId('') === null &&
      normalizeAssistantMediaProviderId(123) === null,
  );

  const headerPreferred = resolveAssistantMediaProviderId({
    headerValue: 'glm',
    bodyValue: 'deepseek',
  });
  check(
    'providerId 请求头优先于请求体',
    headerPreferred.ok && headerPreferred.providerId === 'glm',
  );
  const bodyFallback = resolveAssistantMediaProviderId({ bodyValue: 'mimo' });
  check('缺少请求头时使用请求体 providerId', bodyFallback.ok && bodyFallback.providerId === 'mimo');
  const defaultProvider = resolveAssistantMediaProviderId({});
  check('都没有时缺省 DeepSeek', defaultProvider.ok && defaultProvider.providerId === 'deepseek');
  const invalidHeader = resolveAssistantMediaProviderId({ headerValue: 'nope' });
  check(
    '未知请求头服务商 → invalid_provider',
    !invalidHeader.ok && invalidHeader.status === 400 && invalidHeader.code === 'invalid_provider',
  );
  const invalidBody = resolveAssistantMediaProviderId({ bodyValue: 'nope' });
  check(
    '未知请求体服务商 → invalid_provider',
    !invalidBody.ok && invalidBody.status === 400 && invalidBody.code === 'invalid_provider',
  );
  const nonStringBody = resolveAssistantMediaProviderId({ bodyValue: 42 });
  check('非字符串 providerId → invalid_provider', !nonStringBody.ok);
  const emptyBody = resolveAssistantMediaProviderId({ bodyValue: '   ' });
  check('空白 providerId 回退默认', emptyBody.ok && emptyBody.providerId === 'deepseek');

  const crossOrigin = (url: string, headers: Record<string, string>) =>
    isAssistantMediaCrossOriginBrowserRequest(
      new Request(url, { method: 'POST', headers, body: '{}' }),
    );
  check(
    '同源浏览器请求不判为跨站',
    !crossOrigin('http://127.0.0.1/api/assistant/tts', { origin: 'http://127.0.0.1' }),
  );
  check(
    '跨站 Origin 判为跨站',
    crossOrigin('http://127.0.0.1/api/assistant/tts', { origin: 'https://evil.example' }),
  );
  check(
    '没有 Origin 的服务器请求不判为跨站',
    !crossOrigin('http://127.0.0.1/api/assistant/tts', {}),
  );
  check(
    'Origin: null 判为跨站',
    crossOrigin('http://127.0.0.1/api/assistant/tts', { origin: 'null' }),
  );
  check(
    '反向代理 x-forwarded-host 可匹配 Origin',
    !crossOrigin('http://127.0.0.1/api/assistant/tts', {
      origin: 'https://yct.example',
      'x-forwarded-host': 'yct.example',
    }),
  );
  const originalPublicUrl = process.env.YCT_PUBLIC_SITE_URL;
  try {
    process.env.YCT_PUBLIC_SITE_URL = 'https://public.example';
    check(
      'YCT_PUBLIC_SITE_URL 可匹配 Origin',
      !crossOrigin('http://127.0.0.1/api/assistant/tts', {
        origin: 'https://public.example',
        host: 'internal:3000',
      }),
    );
  } finally {
    if (originalPublicUrl === undefined) {
      delete process.env.YCT_PUBLIC_SITE_URL;
    } else {
      process.env.YCT_PUBLIC_SITE_URL = originalPublicUrl;
    }
  }
}

function checkRateLimits() {
  console.log('── 2c. 语音站点默认限流（ASR 与 TTS 分桶）──────');
  resetAssistantVoiceRateLimit();
  const ttsAttempts = Array.from({ length: 31 }, () =>
    consumeAssistantVoiceRateLimit('ip-tts', 'tts'),
  );
  check(
    'TTS 站点默认按 IP 每分钟 30 次',
    ttsAttempts.filter((attempt) => attempt.allowed).length === 30 &&
      ttsAttempts[30]?.allowed === false &&
      ttsAttempts[30]?.retryAfterSeconds >= 1,
  );
  check('TTS 限流不占用 ASR 配额', consumeAssistantVoiceRateLimit('ip-tts').allowed);

  resetAssistantVoiceRateLimit();
  const asrAttempts = Array.from({ length: 12 }, () => consumeAssistantVoiceRateLimit('ip-asr'));
  check(
    'ASR 站点默认按 IP 每分钟 10 次',
    asrAttempts.filter((attempt) => attempt.allowed).length === 10 &&
      asrAttempts[10]?.allowed === false,
  );
  check('ASR 限流不占用 TTS 配额', consumeAssistantVoiceRateLimit('ip-asr', 'tts').allowed);
  resetAssistantVoiceRateLimit();
}

// ---------------------------------------------------------------------------
// 3. Shift 长按 / 双击按住手势（保持不变）
// ---------------------------------------------------------------------------

interface FakeScheduler {
  advance: (ms: number) => void;
  pendingCount: () => number;
}

function createGestureHarness() {
  let clock = 0;
  let nextId = 1;
  const timers = new Map<number, { dueAt: number; callback: () => void }>();
  const context: ShiftVoiceShortcutContext = {
    panelActive: true,
    editableFocus: false,
    disabled: false,
  };
  const calls: Array<{ type: string; source?: string }> = [];
  let voiceBusy = false;

  const shortcut = new ShiftVoiceShortcut({
    getContext: () => ({ ...context }),
    isVoiceBusy: () => voiceBusy,
    onStart: (source) => {
      voiceBusy = true;
      calls.push({ type: 'start', source });
    },
    onStop: () => {
      voiceBusy = false;
      calls.push({ type: 'stop' });
    },
    onCancel: () => {
      voiceBusy = false;
      calls.push({ type: 'cancel' });
    },
    onOpenPanel: () => calls.push({ type: 'open' }),
    now: () => clock,
    schedule: (callback, delayMs) => {
      const id = nextId;
      nextId += 1;
      timers.set(id, { dueAt: clock + delayMs, callback });
      return id;
    },
    cancelSchedule: (handle) => {
      timers.delete(handle as number);
    },
  });

  const scheduler: FakeScheduler = {
    advance: (ms) => {
      clock += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.dueAt <= clock) {
          timers.delete(id);
          timer.callback();
        }
      }
    },
    pendingCount: () => timers.size,
  };

  const down = (event: Partial<ShiftVoiceShortcutKeyEvent> = {}) =>
    shortcut.handleKeyDown({ key: 'Shift', ...event });
  const up = (event: Partial<ShiftVoiceShortcutKeyEvent> = {}) =>
    shortcut.handleKeyUp({ key: 'Shift', ...event });

  return {
    context,
    calls,
    scheduler,
    shortcut,
    down,
    up,
    setVoiceBusy: (value: boolean) => (voiceBusy = value),
  };
}

function checkVoiceShortcuts() {
  console.log('── 3. Shift 长按 / 双击按住手势 ────────────────');

  {
    const h = createGestureHarness();
    h.down();
    h.scheduler.advance(900);
    check('面板内按住 Shift 未满 1 秒不触发', h.calls.length === 0);
    h.scheduler.advance(100);
    check(
      '面板内按住 Shift 满 1 秒触发面板语音',
      h.calls[0]?.type === 'start' && h.calls[0]?.source === 'panel',
    );
    h.up();
    check('松开 Shift 结束录音', h.calls[1]?.type === 'stop');
  }

  {
    const h = createGestureHarness();
    h.down();
    h.scheduler.advance(400);
    h.shortcut.handleKeyDown({ key: 'a' });
    h.scheduler.advance(1000);
    check('按住期间按其他键不触发', !h.calls.some((call) => call.type === 'start'));
    h.up();
    check('按其他键后松开不会开始识别', h.calls.length === 0);
  }

  {
    const h = createGestureHarness();
    h.context.editableFocus = true;
    h.down();
    h.scheduler.advance(1200);
    check('输入框聚焦时不响应面板内长按 Shift', !h.calls.some((call) => call.type === 'start'));
    h.up();
    h.scheduler.advance(100);
    h.down();
    h.scheduler.advance(1000);
    check(
      '输入框聚焦时仍可双击并按住触发全局语音',
      h.calls.some((call) => call.type === 'start' && call.source === 'global'),
    );
    h.up();
  }

  {
    const h = createGestureHarness();
    h.down();
    h.up();
    h.scheduler.advance(100);
    h.down();
    h.scheduler.advance(1000);
    check(
      '双击后按住 1 秒触发全局语音',
      h.calls[0]?.type === 'start' && h.calls[0]?.source === 'global',
    );
    h.up();
    check('全局语音松开 Shift 结束', h.calls[1]?.type === 'stop');
  }

  {
    const h = createGestureHarness();
    h.down();
    h.up();
    h.scheduler.advance(100);
    h.down();
    h.up();
    check('快速双击 Shift 仍打开问一问', h.calls.length === 1 && h.calls[0]?.type === 'open');
  }

  {
    const h = createGestureHarness();
    h.down();
    h.scheduler.advance(1000);
    h.setVoiceBusy(true);
    h.up();
    check(
      '手势触发后由取消保证不再重复',
      h.calls.filter((call) => call.type === 'start').length === 1,
    );
  }

  {
    const h = createGestureHarness();
    h.context.disabled = true;
    h.down();
    h.scheduler.advance(1200);
    h.up();
    check('问一问入口关闭时不触发语音', h.calls.length === 0);
  }

  {
    const h = createGestureHarness();
    h.context.panelActive = false;
    h.down();
    h.scheduler.advance(1200);
    check('面板未打开时单按 Shift 不触发', h.calls.length === 0);
    h.up();
    h.scheduler.advance(100);
    h.down();
    h.scheduler.advance(1000);
    check(
      '面板未打开时双击并按住仍触发全局语音',
      h.calls[0]?.type === 'start' && h.calls[0]?.source === 'global',
    );
    h.shortcut.reset();
    check(
      '窗口失焦/重置会取消录音',
      h.calls.some((call) => call.type === 'cancel'),
    );
  }

  {
    const h = createGestureHarness();
    h.down();
    h.scheduler.advance(1000);
    h.shortcut.handleKeyDown({ key: 'Enter' });
    check(
      '录音中按其他键取消本次录音',
      h.calls.some((call) => call.type === 'cancel'),
    );
    h.up();
    check('取消后松开 Shift 不再结束录音', !h.calls.some((call) => call.type === 'stop'));
  }

  {
    const h = createGestureHarness();
    h.down();
    h.scheduler.advance(1000);
    h.down({ repeat: true });
    h.scheduler.advance(1000);
    check(
      '按住 Shift 的重复事件不重复触发',
      h.calls.filter((call) => call.type === 'start').length === 1,
    );
    h.up();
  }

  {
    const h = createGestureHarness();
    h.down();
    h.up();
    h.shortcut.handleKeyDown({ key: 'a' });
    h.up();
    h.scheduler.advance(100);
    h.down();
    h.scheduler.advance(1000);
    check('其他键会打断双击链，下一次长按回到面板触发', h.calls[0]?.source === 'panel');
    h.up();
  }

  {
    const h = createGestureHarness();
    h.down({ altKey: true });
    h.scheduler.advance(1200);
    check('已经按住其他修饰键时不触发', h.calls.length === 0);
    h.up();
  }
}

// ---------------------------------------------------------------------------
// 4. 转写路由：BYOK / 站点默认 / 三服务商 / GLM 切片 / 错误映射
// ---------------------------------------------------------------------------

async function checkTranscribeRoute() {
  console.log('── 4. 转写路由：三服务商 ASR 与站点默认 ────────');
  const originalFetch = globalThis.fetch;
  const envBackup = snapshotTrackedEnv();
  const mock = createMockFetch();
  globalThis.fetch = mock.fetch;
  clearTrackedEnv();
  resetAssistantVoiceRateLimit();

  const cookie = await ensureAssistantLoginSession();
  const deepseekUrl = 'https://api.deepseek.com/v1/tools/asr';
  const glmUrl = 'https://open.bigmodel.cn/api/paas/v4/audio/transcriptions';
  const mimoUrl = 'https://api.xiaomimimo.com/v1/chat/completions';
  const wavBytes = new Uint8Array(createWavWithDuration(100));

  const readFormFile = (request: RecordedRequest | undefined): Promise<Uint8Array> => {
    const file = (request?.body as FormData | undefined)?.get('file');
    if (!file || typeof file === 'string') {
      return Promise.resolve(new Uint8Array());
    }
    return (file as Blob).arrayBuffer().then((buffer) => new Uint8Array(buffer));
  };

  try {
    // 1) 未登录且没有访客 Key：voice_key_missing（不是 login_required）。
    mock.reset();
    const anonymous = await transcribeRoute(buildTranscribeRequest());
    const anonymousPayload = (await anonymous.json()) as {
      error?: { code?: string; message?: string };
    };
    check(
      '未登录且没有 Key 的 ASR 返回 401 voice_key_missing',
      anonymous.status === 401 && anonymousPayload.error?.code === 'voice_key_missing',
    );
    check(
      '未登录提示可配置自己的 Key 或登录',
      (anonymousPayload.error?.message ?? '').includes('配置自己的模型 Key') &&
        (anonymousPayload.error?.message ?? '').includes('登录'),
    );
    check('未登录且没有 Key 时不调用上游', mock.requests.length === 0);

    // 2) 匿名 + DeepSeek 访客 Key（没有 providerId 请求头，向后兼容缺省 DeepSeek）。
    mock.reset();
    mock.setResponder(() => Response.json({ text: '明天去临东港怎么走', duration_ms: 1200 }));
    const deepseekByok = await transcribeRoute(
      buildTranscribeRequest({ key: 'sk-visitor', withoutCookie: true }),
    );
    const deepseekPayload = (await deepseekByok.json()) as {
      text?: string;
      durationMs?: number;
    };
    check(
      '匿名 + 访客 Key 可以完成 DeepSeek 转写',
      deepseekByok.status === 200 &&
        deepseekPayload.text === '明天去临东港怎么走' &&
        deepseekPayload.durationMs === 1200,
    );
    const deepseekRequest = mock.requests[0];
    check('缺省服务商仍发往 DeepSeek /v1/tools/asr', deepseekRequest?.url === deepseekUrl);
    check(
      '访客 Key 通过 Authorization 传递',
      deepseekRequest?.headers.get('authorization') === 'Bearer sk-visitor',
    );
    check(
      'DeepSeek 上传文件字段为 file',
      (deepseekRequest?.body as FormData)?.get('file') instanceof Blob,
    );

    // 3) 匿名 + GLM 访客 Key。
    mock.reset();
    mock.setResponder(() => Response.json({ text: '请带我去临东港' }));
    const glmByok = await transcribeRoute(
      buildTranscribeRequest({ key: 'sk-glm', providerId: 'glm', withoutCookie: true }),
    );
    const glmPayload = (await glmByok.json()) as { text?: string; durationMs?: number };
    check(
      '匿名 + 访客 Key 可以完成 GLM 转写',
      glmByok.status === 200 && glmPayload.text === '请带我去临东港',
    );
    const glmRequest = mock.requests[0];
    check('GLM 转写发往 /audio/transcriptions', glmRequest?.url === glmUrl);
    check(
      'GLM 请求带 model=glm-asr-2512',
      (glmRequest?.body as FormData)?.get('model') === GLM_ASR_MODEL,
    );
    check('GLM 请求带 file 字段', (glmRequest?.body as FormData)?.get('file') instanceof Blob);
    check('GLM 使用访客 Key', glmRequest?.headers.get('authorization') === 'Bearer sk-glm');
    check('GLM 未返回时长时按 WAV 估算（100ms）', glmPayload.durationMs === 100);

    // 4) 匿名 + MiMo 访客 Key。
    mock.reset();
    mock.setResponder(() =>
      Response.json({ choices: [{ message: { content: '明天去临东港怎么走' } }] }),
    );
    const mimoByok = await transcribeRoute(
      buildTranscribeRequest({ key: 'sk-mimo', providerId: 'mimo', withoutCookie: true }),
    );
    const mimoPayload = (await mimoByok.json()) as { text?: string; durationMs?: number };
    check(
      '匿名 + 访客 Key 可以完成 MiMo 转写',
      mimoByok.status === 200 && mimoPayload.text === '明天去临东港怎么走',
    );
    const mimoRequest = mock.requests[0];
    check('MiMo 转写发往 /chat/completions', mimoRequest?.url === mimoUrl);
    check('MiMo 使用访客 Key', mimoRequest?.headers.get('authorization') === 'Bearer sk-mimo');
    check(
      'MiMo 请求是 JSON',
      (mimoRequest?.headers.get('content-type') ?? '').includes('application/json'),
    );
    const mimoBody = JSON.parse(String(mimoRequest?.body ?? '{}')) as {
      model?: string;
      messages?: Array<{ role?: string; content?: Array<Record<string, unknown>> }>;
      asr_options?: { language?: string };
    };
    const mimoPart = mimoBody.messages?.[0]?.content?.[0] as
      { type?: string; input_audio?: { data?: string } } | undefined;
    check(
      'MiMo 请求体符合文档（模型 / 角色 / input_audio / asr_options）',
      mimoBody.model === MIMO_ASR_MODEL &&
        mimoBody.messages?.[0]?.role === 'user' &&
        mimoPart?.type === 'input_audio' &&
        typeof mimoPart?.input_audio?.data === 'string' &&
        mimoBody.asr_options?.language === 'auto',
    );
    check(
      'MiMo 音频以 WAV base64 data URL 发送',
      mimoPart?.input_audio?.data === `data:audio/wav;base64,${toBase64(wavBytes)}`,
    );
    check('MiMo 未返回时长时按 WAV 估算（100ms）', mimoPayload.durationMs === 100);

    // 5) 已登录但没有访客 Key、站点也没有 Key：voice_key_missing。
    mock.reset();
    mock.setResponder(() => Response.json({ text: '不应被调用' }));
    const noSiteKey = await transcribeRoute(buildTranscribeRequest({ cookie }));
    const noSiteKeyPayload = (await noSiteKey.json()) as {
      error?: { code?: string; message?: string };
    };
    check(
      '已登录但站点未配置 ASR Key 时返回 401 voice_key_missing',
      noSiteKey.status === 401 && noSiteKeyPayload.error?.code === 'voice_key_missing',
    );
    check('没有可用 Key 时不调用上游', mock.requests.length === 0);

    // 6) 已登录 + 站点默认 GLM：忽略请求头/表单 providerId，使用站点 Key。
    process.env.YCT_WEB_ASSISTANT_KEY = 'sk-site';
    process.env.YCT_WEB_ASSISTANT_PROVIDER = 'glm';
    process.env.YCT_DEEPSEEK_ASR_KEY = 'sk-legacy-asr';
    process.env.DEEPSEEK_API_KEY = 'sk-env-deepseek';
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(() => Response.json({ text: '站点默认 GLM 转写' }));
    const siteGlm = await transcribeRoute(
      buildTranscribeRequest({ cookie, providerId: 'deepseek', providerField: 'mimo' }),
    );
    const siteGlmPayload = (await siteGlm.json()) as { text?: string };
    check(
      '登录后使用站点默认 GLM 转写',
      siteGlm.status === 200 && siteGlmPayload.text === '站点默认 GLM 转写',
    );
    const siteGlmRequest = mock.requests[0];
    check('站点默认 GLM 发往 GLM ASR', siteGlmRequest?.url === glmUrl);
    check(
      '站点默认 GLM 请求带 model=glm-asr-2512',
      (siteGlmRequest?.body as FormData)?.get('model') === GLM_ASR_MODEL,
    );
    check(
      '站点默认 GLM 使用 YCT_WEB_ASSISTANT_KEY（忽略请求头/表单 providerId）',
      siteGlmRequest?.headers.get('authorization') === 'Bearer sk-site',
    );

    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(() => Response.json({ text: '站点忽略非法 providerId' }));
    const siteIgnoresInvalidProvider = await transcribeRoute(
      buildTranscribeRequest({
        cookie,
        providerId: 'not-a-provider',
        providerField: 'not-a-provider',
      }),
    );
    check(
      '站点默认模式忽略请求头/表单里的非法 providerId',
      siteIgnoresInvalidProvider.status === 200 &&
        mock.requests[0]?.url === glmUrl &&
        mock.requests[0]?.headers.get('authorization') === 'Bearer sk-site',
    );

    // 7) 旧版 YCT_DEEPSEEK_ASR_KEY 兼容（站点未配置默认聊天 Key）。
    delete process.env.YCT_WEB_ASSISTANT_KEY;
    delete process.env.YCT_WEB_ASSISTANT_PROVIDER;
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(() => Response.json({ text: '旧版站点 DeepSeek 转写', duration_ms: 800 }));
    const legacySite = await transcribeRoute(buildTranscribeRequest({ cookie }));
    const legacyPayload = (await legacySite.json()) as { text?: string; durationMs?: number };
    check(
      '站点未配置聊天 Key 时兼容 YCT_DEEPSEEK_ASR_KEY',
      legacySite.status === 200 &&
        legacyPayload.text === '旧版站点 DeepSeek 转写' &&
        legacyPayload.durationMs === 800,
    );
    check(
      '旧版站点 Key 使用 DeepSeek ASR',
      mock.requests[0]?.url === deepseekUrl &&
        mock.requests[0]?.headers.get('authorization') === 'Bearer sk-legacy-asr',
    );

    // 8) DEEPSEEK_API_KEY 回退。
    delete process.env.YCT_DEEPSEEK_ASR_KEY;
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(() => Response.json({ text: '环境变量 Key 转写' }));
    const envSite = await transcribeRoute(buildTranscribeRequest({ cookie }));
    check(
      '旧版 DEEPSEEK_API_KEY 仍可作为站点 ASR 回退',
      envSite.status === 200 &&
        mock.requests[0]?.url === deepseekUrl &&
        mock.requests[0]?.headers.get('authorization') === 'Bearer sk-env-deepseek',
    );

    // 9) 站点默认限流：10 次/分钟。
    process.env.YCT_WEB_ASSISTANT_KEY = 'sk-site';
    process.env.YCT_WEB_ASSISTANT_PROVIDER = 'glm';
    delete process.env.YCT_DEEPSEEK_ASR_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(() => Response.json({ text: '站点限流测试' }));
    let rateLimited: Response | undefined;
    for (let index = 0; index < 12; index += 1) {
      const limited = await transcribeRoute(buildTranscribeRequest({ cookie }));
      if (limited.status === 429) {
        rateLimited = limited;
        break;
      }
    }
    const rateLimitedPayload = rateLimited
      ? ((await rateLimited.json()) as { error?: { code?: string } })
      : null;
    check(
      '站点默认 ASR 有按 IP 的进程内限流（10 次/分钟）',
      rateLimited?.status === 429 &&
        rateLimitedPayload?.error?.code === 'rate_limited' &&
        Boolean(rateLimited.headers.get('retry-after')),
    );
    check('ASR 触发限流后不再调用上游', mock.requests.length === 10);

    // 10) 站点默认的同源 / 跨站浏览器校验。
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(() => Response.json({ text: '同源转写' }));
    const sameOrigin = await transcribeRoute(
      buildTranscribeRequest({ cookie, origin: 'http://127.0.0.1' }),
    );
    check('站点默认 ASR 接受同源页面请求', sameOrigin.status === 200);

    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(() => Response.json({ text: '不应被调用' }));
    const crossOrigin = await transcribeRoute(
      buildTranscribeRequest({ cookie, origin: 'https://evil.example' }),
    );
    const crossOriginPayload = (await crossOrigin.json()) as { error?: { code?: string } };
    check(
      '站点默认 ASR 拒绝跨站浏览器请求',
      crossOrigin.status === 403 && crossOriginPayload.error?.code === 'forbidden_origin',
    );
    check('跨站请求不调用上游', mock.requests.length === 0);

    // 10b) 跨站嵌入 Cookie（SameSite=None）且没有访客 Key：403 forbidden_origin。
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(() => Response.json({ text: '不应被调用' }));
    const embeddedCrossSite = await transcribeRoute(
      buildTranscribeRequest({
        cookie: 'yct.account_snapshot_embed=assistant-check-session',
        origin: 'https://evil.example',
      }),
    );
    const embeddedCrossSitePayload = (await embeddedCrossSite.json()) as {
      error?: { code?: string };
    };
    check(
      '跨站嵌入且没有访客 Key 的 ASR 返回 403 forbidden_origin',
      embeddedCrossSite.status === 403 &&
        embeddedCrossSitePayload.error?.code === 'forbidden_origin',
    );
    check('跨站嵌入请求不调用上游', mock.requests.length === 0);

    // 11) 访客自带 Key 的 ASR 不受站点限流影响。
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(() => Response.json({ text: '访客不限流' }));
    const visitorStatuses: number[] = [];
    for (let index = 0; index < 12; index += 1) {
      const response = await transcribeRoute(
        buildTranscribeRequest({ key: 'sk-visitor-2', withoutCookie: true }),
      );
      visitorStatuses.push(response.status);
    }
    check(
      '访客自带 Key 的 ASR 不占用站点限流（12 次均 200）',
      visitorStatuses.every((status) => status === 200),
    );
    check(
      '访客 Key 请求都使用访客自己的 Key',
      mock.requests.every(
        (request) => request.headers.get('authorization') === 'Bearer sk-visitor-2',
      ),
    );

    mock.reset();
    mock.setResponder(() => Response.json({ text: '访客跨站可用' }));
    const visitorCrossSite = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-visitor-3',
        origin: 'https://evil.example',
        withoutCookie: true,
      }),
    );
    check('访客自带 Key 时不限制浏览器来源（跨站也可用）', visitorCrossSite.status === 200);

    // 12) providerId 校验与优先级。
    mock.reset();
    mock.setResponder(() => Response.json({ text: '不应被调用' }));
    const badProvider = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-visitor',
        providerId: 'not-a-provider',
        withoutCookie: true,
      }),
    );
    const badProviderPayload = (await badProvider.json()) as { error?: { code?: string } };
    check(
      '访客 Key + 未知服务商返回 400 invalid_provider',
      badProvider.status === 400 && badProviderPayload.error?.code === 'invalid_provider',
    );
    check('未知服务商不调用上游', mock.requests.length === 0);

    mock.reset();
    mock.setResponder(() => Response.json({ text: '请求头优先' }));
    const headerWins = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-visitor',
        providerId: 'deepseek',
        providerField: 'glm',
        withoutCookie: true,
      }),
    );
    check(
      'providerId 请求头优先于 multipart 字段',
      headerWins.status === 200 && mock.requests[0]?.url === deepseekUrl,
    );

    mock.reset();
    mock.setResponder(() => Response.json({ text: 'multipart 字段' }));
    const fieldWins = await transcribeRoute(
      buildTranscribeRequest({ key: 'sk-visitor', providerField: 'glm', withoutCookie: true }),
    );
    const fieldWinsPayload = (await fieldWins.json()) as { text?: string };
    check(
      '缺少 providerId 请求头时接受 multipart providerId 字段',
      fieldWins.status === 200 &&
        fieldWinsPayload.text === 'multipart 字段' &&
        mock.requests[0]?.url === glmUrl,
    );

    // 13) 服务商与音频容器兼容性。
    const oggBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x01, 0x02, 0x03, 0x04]);
    const shortMp3 = createMp3Frames(1);
    mock.reset();
    mock.setResponder(() => Response.json({ text: '不应被调用' }));
    const glmOgg = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-glm',
        providerId: 'glm',
        bytes: oggBytes,
        withoutCookie: true,
      }),
    );
    const glmOggPayload = (await glmOgg.json()) as { error?: { code?: string; message?: string } };
    check(
      'GLM 拒绝 Ogg 音频并给出清晰提示',
      glmOgg.status === 400 &&
        glmOggPayload.error?.code === 'invalid_audio' &&
        (glmOggPayload.error?.message ?? '').includes('WAV 或 MP3'),
    );
    const mimoOgg = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-mimo',
        providerId: 'mimo',
        bytes: oggBytes,
        withoutCookie: true,
      }),
    );
    const mimoOggPayload = (await mimoOgg.json()) as {
      error?: { code?: string; message?: string };
    };
    check(
      'MiMo 拒绝 Ogg 音频并给出清晰提示',
      mimoOgg.status === 400 &&
        mimoOggPayload.error?.code === 'invalid_audio' &&
        (mimoOggPayload.error?.message ?? '').includes('WAV 或 MP3'),
    );
    const deepseekMp3 = await transcribeRoute(
      buildTranscribeRequest({ key: 'sk-visitor', bytes: shortMp3, withoutCookie: true }),
    );
    const deepseekMp3Payload = (await deepseekMp3.json()) as {
      error?: { code?: string; message?: string };
    };
    check(
      'DeepSeek 拒绝 MP3 音频并给出清晰提示',
      deepseekMp3.status === 400 &&
        deepseekMp3Payload.error?.code === 'invalid_audio' &&
        (deepseekMp3Payload.error?.message ?? '').includes('WAV 或 Ogg Opus'),
    );
    check('不兼容的音频格式不调用上游', mock.requests.length === 0);

    mock.reset();
    mock.setResponder(() => Response.json({ text: 'MP3 转写' }));
    const glmMp3 = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-glm',
        providerId: 'glm',
        bytes: shortMp3,
        filename: 'question.mp3',
        withoutCookie: true,
      }),
    );
    const glmMp3Payload = (await glmMp3.json()) as { text?: string };
    const glmMp3File = (mock.requests[0]?.body as FormData | undefined)?.get('file');
    check(
      'GLM 接受短 MP3 音频并带 model',
      glmMp3.status === 200 &&
        glmMp3Payload.text === 'MP3 转写' &&
        glmMp3File instanceof Blob &&
        glmMp3File.name === 'question.mp3' &&
        (mock.requests[0]?.body as FormData)?.get('model') === GLM_ASR_MODEL,
    );

    // 14) GLM 35 秒 WAV：29 秒 + 6 秒切片、顺序转写、拼接文本、时长求和。
    const wav35 = createWavWithDuration(35_000);
    mock.reset();
    let chunkCall = 0;
    mock.setResponder(() => {
      chunkCall += 1;
      return chunkCall === 1
        ? Response.json({ text: '去临东港', duration_ms: 29_000 })
        : Response.json({ text: '怎么走', duration_ms: 6_000 });
    });
    const chunked35 = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-glm',
        providerId: 'glm',
        bytes: wav35,
        withoutCookie: true,
      }),
    );
    const chunked35Payload = (await chunked35.json()) as { text?: string; durationMs?: number };
    check(
      'GLM 35 秒 WAV 自动切片并拼接文本',
      chunked35.status === 200 && chunked35Payload.text === '去临东港怎么走',
    );
    check('GLM 分片时长求和（29000 + 6000）', chunked35Payload.durationMs === 35_000);
    check('GLM 35 秒 WAV 拆成 2 个请求', mock.requests.length === 2);
    const chunkInfos35: Array<ReturnType<typeof parseAssistantWavInfo>> = [];
    for (const request of mock.requests) {
      const file = (request.body as FormData).get('file');
      if (file instanceof Blob) {
        chunkInfos35.push(parseAssistantWavInfo(new Uint8Array(await file.arrayBuffer())));
      } else {
        chunkInfos35.push(null);
      }
    }
    check(
      'GLM 分片都是合法 WAV 且每段 ≤29 秒',
      chunkInfos35.every((info) => info !== null && info.durationMs <= 29_000),
    );
    check(
      'GLM 分片时长为 29 秒 + 6 秒',
      chunkInfos35[0]?.durationMs === 29_000 && chunkInfos35[1]?.durationMs === 6_000,
    );
    check(
      'GLM 每个分片请求都带 model=glm-asr-2512 与 file',
      mock.requests.every(
        (request) =>
          (request.body as FormData).get('model') === GLM_ASR_MODEL &&
          (request.body as FormData).get('file') instanceof Blob,
      ),
    );

    // 15) GLM 60 秒 WAV：29 + 29 + 2 三段；上游不返回时长时使用分片时长求和。
    mock.reset();
    chunkCall = 0;
    mock.setResponder(() => {
      chunkCall += 1;
      return Response.json({ text: ['第一段', '第二段', '第三段'][chunkCall - 1] ?? '' });
    });
    const wav60 = createWavWithDuration(60_000);
    const chunked60 = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-glm',
        providerId: 'glm',
        bytes: wav60,
        withoutCookie: true,
      }),
    );
    const chunked60Payload = (await chunked60.json()) as { text?: string; durationMs?: number };
    check(
      'GLM 60 秒 WAV 拆成 3 段（29+29+2 秒）',
      chunked60.status === 200 &&
        mock.requests.length === 3 &&
        chunked60Payload.text === '第一段第二段第三段' &&
        chunked60Payload.durationMs === 60_000,
    );
    const chunkDurations60: number[] = [];
    for (const request of mock.requests) {
      const file = (request.body as FormData).get('file');
      if (file instanceof Blob) {
        const info = parseAssistantWavInfo(new Uint8Array(await file.arrayBuffer()));
        chunkDurations60.push(info?.durationMs ?? -1);
      } else {
        chunkDurations60.push(-1);
      }
    }
    check(
      'GLM 60 秒分片时长为 29000 / 29000 / 2000',
      chunkDurations60.join(',') === '29000,29000,2000',
      `actual=${chunkDurations60.join(',')}`,
    );

    // 16) GLM 30 秒整不切片。
    mock.reset();
    mock.setResponder(() => Response.json({ text: '刚好 30 秒' }));
    const wav30 = createWavWithDuration(30_000);
    const just30 = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-glm',
        providerId: 'glm',
        bytes: wav30,
        withoutCookie: true,
      }),
    );
    check('GLM 30 秒整只发 1 个请求', just30.status === 200 && mock.requests.length === 1);

    // 17) GLM >30 秒但不可切片：8 位 PCM WAV → 清晰错误。
    mock.reset();
    mock.setResponder(() => Response.json({ text: '不应被调用' }));
    const nonPcm = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-glm',
        providerId: 'glm',
        bytes: create8BitPcmWav(35_000),
        withoutCookie: true,
      }),
    );
    const nonPcmPayload = (await nonPcm.json()) as { error?: { code?: string; message?: string } };
    check(
      'GLM 超过 30 秒的非 16 位 PCM WAV 返回清晰错误',
      nonPcm.status === 400 &&
        nonPcmPayload.error?.code === 'invalid_audio' &&
        (nonPcmPayload.error?.message ?? '').includes('16 位 PCM WAV'),
    );
    check('不可切片的 >30 秒 WAV 不调用上游', mock.requests.length === 0);

    // 18) GLM >30 秒 MP3 → 清晰错误（无法切片）。
    const longMp3 = createMp3Frames(1200);
    mock.reset();
    mock.setResponder(() => Response.json({ text: '不应被调用' }));
    const longMp3Response = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-glm',
        providerId: 'glm',
        bytes: longMp3,
        filename: 'question.mp3',
        withoutCookie: true,
      }),
    );
    const longMp3Payload = (await longMp3Response.json()) as {
      error?: { code?: string; message?: string };
    };
    check(
      'GLM 超过 30 秒的 MP3 返回清晰错误',
      longMp3Response.status === 400 &&
        longMp3Payload.error?.code === 'invalid_audio' &&
        (longMp3Payload.error?.message ?? '').includes('30 秒以内'),
    );
    check('>30 秒 MP3 不调用上游', mock.requests.length === 0);

    // 19) MiMo base64 上限（10 MB data URL）提前拒绝。
    mock.reset();
    mock.setResponder(() => Response.json({ text: '不应被调用' }));
    const oversizedMimoBytes = new Uint8Array(MAXIMUM_MIMO_ASR_AUDIO_BYTES + 4096);
    oversizedMimoBytes.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
    const oversizedMimo = await transcribeRoute(
      buildTranscribeRequest({
        key: 'sk-mimo',
        providerId: 'mimo',
        bytes: oversizedMimoBytes,
        withoutCookie: true,
      }),
    );
    const oversizedMimoPayload = (await oversizedMimo.json()) as {
      error?: { code?: string };
    };
    check(
      'MiMo 超过 10 MB base64 限制的音频返回 413 audio_too_large',
      oversizedMimo.status === 413 && oversizedMimoPayload.error?.code === 'audio_too_large',
    );
    check('MiMo 超限音频不调用上游', mock.requests.length === 0);

    // 20) 上游错误映射：只使用客户端已支持的错误码。
    const upstreamCases: Array<{
      label: string;
      provider: 'deepseek' | 'glm' | 'mimo';
      upstreamStatus: number;
      expectedStatus: number;
      expectedCode: string;
    }> = [
      {
        label: 'DeepSeek 401',
        provider: 'deepseek',
        upstreamStatus: 401,
        expectedStatus: 401,
        expectedCode: 'invalid_key',
      },
      {
        label: 'GLM 400',
        provider: 'glm',
        upstreamStatus: 400,
        expectedStatus: 400,
        expectedCode: 'invalid_audio',
      },
      {
        label: 'GLM 413',
        provider: 'glm',
        upstreamStatus: 413,
        expectedStatus: 413,
        expectedCode: 'audio_too_large',
      },
      {
        label: 'GLM 429',
        provider: 'glm',
        upstreamStatus: 429,
        expectedStatus: 429,
        expectedCode: 'rate_limited',
      },
      {
        label: 'GLM 503',
        provider: 'glm',
        upstreamStatus: 503,
        expectedStatus: 503,
        expectedCode: 'provider_error',
      },
      {
        label: 'GLM 504',
        provider: 'glm',
        upstreamStatus: 504,
        expectedStatus: 504,
        expectedCode: 'timeout',
      },
      {
        label: 'MiMo 500',
        provider: 'mimo',
        upstreamStatus: 500,
        expectedStatus: 502,
        expectedCode: 'provider_error',
      },
    ];
    for (const testCase of upstreamCases) {
      mock.reset();
      mock.setResponder(
        () =>
          new Response(JSON.stringify({ error: { message: 'upstream failure' } }), {
            status: testCase.upstreamStatus,
            headers: { 'content-type': 'application/json' },
          }),
      );
      const response = await transcribeRoute(
        buildTranscribeRequest({
          key: `sk-${testCase.provider}`,
          providerId: testCase.provider,
          withoutCookie: true,
        }),
      );
      const payload = (await response.json()) as { error?: { code?: string } };
      check(
        `上游 ${testCase.label} → ${testCase.expectedStatus} ${testCase.expectedCode}`,
        response.status === testCase.expectedStatus &&
          payload.error?.code === testCase.expectedCode,
      );
    }

    mock.reset();
    mock.setResponder(() => {
      throw new TypeError('fetch failed');
    });
    const networkError = await transcribeRoute(
      buildTranscribeRequest({ key: 'sk-visitor', withoutCookie: true }),
    );
    const networkErrorPayload = (await networkError.json()) as { error?: { code?: string } };
    check(
      '上游网络异常 → 502 network_error',
      networkError.status === 502 && networkErrorPayload.error?.code === 'network_error',
    );

    // 21) 常量与上限。
    check('最大音频 8 MiB 与 DeepSeek 接口文档一致', MAXIMUM_ASR_AUDIO_BYTES === 8 * 1024 * 1024);
    check('录音上限留出 DeepSeek 120 秒余量', assistantVoiceMaximumDurationMs < 120_000);
    check(
      'GLM 限制 30 秒、切片目标 29 秒',
      GLM_ASR_MAXIMUM_DURATION_MS === 30_000 && GLM_ASR_CHUNK_DURATION_MS === 29_000,
    );
    check('MiMo base64 上限 10 MB', MAXIMUM_MIMO_ASR_BASE64_BYTES === 10 * 1024 * 1024);
  } finally {
    globalThis.fetch = originalFetch;
    restoreTrackedEnv(envBackup);
    resetAssistantVoiceRateLimit();
  }
}

// ---------------------------------------------------------------------------
// 5. TTS 路由：BYOK / 站点默认 / 三服务商 / 音色 / 限流 / 错误与中断
// ---------------------------------------------------------------------------

async function checkTtsRoute() {
  console.log('── 5. TTS 路由：三服务商合成与站点默认 ─────────');
  const originalFetch = globalThis.fetch;
  const envBackup = snapshotTrackedEnv();
  const mock = createMockFetch();
  globalThis.fetch = mock.fetch;
  clearTrackedEnv();
  resetAssistantVoiceRateLimit();

  const cookie = await ensureAssistantLoginSession();
  const deepseekUrl = 'https://api.deepseek.com/v1/tools/tts';
  const glmUrl = 'https://open.bigmodel.cn/api/paas/v4/audio/speech';
  const mimoUrl = 'https://api.xiaomimimo.com/v1/chat/completions';
  const ttsAudioBuffer = buildPcm16WavBuffer(new Float32Array(800).fill(0.2), 16_000);
  const ttsAudioBytes = new Uint8Array(ttsAudioBuffer);
  const ttsAudioBase64 = Buffer.from(ttsAudioBytes).toString('base64');
  const audioResponse = () =>
    new Response(ttsAudioBytes.slice(), {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
    });
  const errorResponse = (status: number) =>
    new Response(JSON.stringify({ error: { message: 'upstream failure' } }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const lastTtsBody = (): Record<string, unknown> => {
    const raw = mock.requests.at(-1)?.body;
    return typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : {};
  };
  const lastUrl = (): string | undefined => mock.requests.at(-1)?.url;

  try {
    // 1) 未登录且没有访客 Key。
    mock.reset();
    const anonymous = await ttsRoute(buildTtsRequest({ body: { text: '请带我去临东港。' } }));
    const anonymousPayload = (await anonymous.json()) as {
      error?: { code?: string; message?: string };
    };
    check(
      '未登录且没有 Key 的 TTS 返回 401 voice_key_missing',
      anonymous.status === 401 && anonymousPayload.error?.code === 'voice_key_missing',
    );
    check(
      'TTS 未登录提示可配置自己的 Key 或登录',
      (anonymousPayload.error?.message ?? '').includes('配置自己的模型 Key') &&
        (anonymousPayload.error?.message ?? '').includes('登录'),
    );
    check('TTS 未登录且没有 Key 时不调用上游', mock.requests.length === 0);

    // 2) 匿名 + DeepSeek 访客 Key：原始 audio/wav 响应。
    mock.reset();
    mock.setResponder(audioResponse);
    const deepseekResponse = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-deepseek',
        withoutCookie: true,
        body: { text: '  请带我去临东港。  ' },
      }),
    );
    const deepseekAudio = new Uint8Array(await deepseekResponse.arrayBuffer());
    check(
      '匿名 + 访客 Key 可以完成 DeepSeek TTS 并返回 WAV 字节',
      deepseekResponse.status === 200 && bytesEqual(deepseekAudio, ttsAudioBytes),
    );
    check(
      'TTS 成功响应 Content-Type 为 audio/wav',
      deepseekResponse.headers.get('content-type') === 'audio/wav',
    );
    check(
      'TTS 成功响应 Cache-Control: no-store 与 X-Robots-Tag: noindex',
      deepseekResponse.headers.get('cache-control') === 'no-store' &&
        deepseekResponse.headers.get('x-robots-tag') === 'noindex',
    );
    const deepseekRequest = mock.requests.at(-1);
    check('DeepSeek TTS 发往 /v1/tools/tts', deepseekRequest?.url === deepseekUrl);
    check(
      'DeepSeek TTS 使用访客 Key',
      deepseekRequest?.headers.get('authorization') === 'Bearer sk-tts-deepseek',
    );
    const deepseekBody = lastTtsBody();
    check(
      'DeepSeek TTS 请求体符合文档（text / voice_id / format / filter_markdown，文本去空白）',
      deepseekBody.text === '请带我去临东港。' &&
        deepseekBody.voice_id === 'stella' &&
        deepseekBody.format === 'wav' &&
        deepseekBody.filter_markdown === true,
    );

    // 3) 匿名 + GLM 访客 Key。
    mock.reset();
    mock.setResponder(audioResponse);
    const glmResponse = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-glm',
        providerId: 'glm',
        withoutCookie: true,
        body: { text: '前方路口左转。' },
      }),
    );
    const glmAudio = new Uint8Array(await glmResponse.arrayBuffer());
    check(
      '匿名 + 访客 Key 可以完成 GLM TTS',
      glmResponse.status === 200 && bytesEqual(glmAudio, ttsAudioBytes),
    );
    const glmRequest = mock.requests.at(-1);
    check('GLM TTS 发往 /audio/speech', glmRequest?.url === glmUrl);
    check('GLM TTS 使用访客 Key', glmRequest?.headers.get('authorization') === 'Bearer sk-tts-glm');
    const glmBody = lastTtsBody();
    check(
      'GLM TTS 请求体符合文档',
      glmBody.model === GLM_TTS_MODEL &&
        glmBody.input === '前方路口左转。' &&
        glmBody.voice === 'tongtong' &&
        glmBody.response_format === 'wav' &&
        glmBody.speed === 1 &&
        glmBody.volume === 1,
    );

    // 4) 匿名 + MiMo 访客 Key：响应音频来自 choices[0].message.audio.data。
    mock.reset();
    mock.setResponder(() =>
      Response.json({ choices: [{ message: { audio: { data: ttsAudioBase64 } } }] }),
    );
    const mimoResponse = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-mimo',
        providerId: 'mimo',
        withoutCookie: true,
        body: { text: '前方路口左转。' },
      }),
    );
    const mimoAudio = new Uint8Array(await mimoResponse.arrayBuffer());
    check(
      '匿名 + 访客 Key 可以完成 MiMo TTS（base64 解码）',
      mimoResponse.status === 200 && bytesEqual(mimoAudio, ttsAudioBytes),
    );
    const mimoRequest = mock.requests.at(-1);
    check('MiMo TTS 发往 /chat/completions', mimoRequest?.url === mimoUrl);
    check(
      'MiMo TTS 使用访客 Key',
      mimoRequest?.headers.get('authorization') === 'Bearer sk-tts-mimo',
    );
    const mimoBody = lastTtsBody();
    const mimoAudioOption = mimoBody.audio as { format?: string; voice?: string } | undefined;
    const mimoMessages = mimoBody.messages as
      Array<{ role?: string; content?: string }> | undefined;
    check(
      'MiMo TTS 请求体符合文档（assistant 文本 + audio.format/voice）',
      mimoBody.model === MIMO_TTS_MODEL &&
        mimoMessages?.[0]?.role === 'assistant' &&
        mimoMessages?.[0]?.content === '前方路口左转。' &&
        mimoAudioOption?.format === 'wav' &&
        mimoAudioOption?.voice === '冰糖',
    );

    // 5) 路由层音色映射：gender / language。
    mock.reset();
    mock.setResponder(audioResponse);
    await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-voice',
        withoutCookie: true,
        body: { text: '男声', gender: 'male' },
      }),
    );
    check('DeepSeek male → tide', lastTtsBody().voice_id === 'tide');

    await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-voice',
        providerId: 'glm',
        withoutCookie: true,
        body: { text: '男声', gender: 'male' },
      }),
    );
    check('GLM male → xiaochen', lastTtsBody().voice === 'xiaochen');

    await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-voice',
        providerId: 'mimo',
        withoutCookie: true,
        body: { text: '中文男声', language: 'zh', gender: 'male' },
      }),
    );
    check('MiMo zh + male → 苏打', (lastTtsBody().audio as { voice?: string })?.voice === '苏打');

    await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-voice',
        providerId: 'mimo',
        withoutCookie: true,
        body: { text: 'English voice', language: 'en' },
      }),
    );
    check('MiMo en 默认 → Chloe', (lastTtsBody().audio as { voice?: string })?.voice === 'Chloe');

    await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-voice',
        providerId: 'mimo',
        withoutCookie: true,
        body: { text: 'English male', language: 'en', gender: 'male' },
      }),
    );
    check('MiMo en + male → Milo', (lastTtsBody().audio as { voice?: string })?.voice === 'Milo');

    await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-voice',
        providerId: 'mimo',
        withoutCookie: true,
        body: { text: '粵語廣播', language: 'yue' },
      }),
    );
    check(
      'MiMo yue → 中文音色（冰糖）',
      (lastTtsBody().audio as { voice?: string })?.voice === '冰糖',
    );
    const yueMessages = lastTtsBody().messages as
      Array<{ role?: string; content?: string }> | undefined;
    check(
      'MiMo yue → user 自然语言风格指令 + assistant (粤语) 标签',
      yueMessages?.[0]?.role === 'user' &&
        /粤语/.test(yueMessages?.[0]?.content ?? '') &&
        yueMessages?.[1]?.role === 'assistant' &&
        yueMessages?.[1]?.content === '(粤语)粵語廣播',
    );

    // 6) providerId 选择：请求头 > JSON 字段 > 缺省 DeepSeek。
    mock.reset();
    mock.setResponder(audioResponse);
    const headerPreferred = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-select',
        providerId: 'glm',
        withoutCookie: true,
        body: { text: '请求头优先', providerId: 'deepseek' },
      }),
    );
    check(
      'TTS providerId 请求头优先于 JSON 字段',
      headerPreferred.status === 200 && lastUrl() === glmUrl,
    );

    const bodyFallback = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-select',
        withoutCookie: true,
        body: { text: 'JSON 字段', providerId: 'glm' },
      }),
    );
    check(
      'TTS 缺少请求头时使用 JSON providerId',
      bodyFallback.status === 200 && lastUrl() === glmUrl,
    );

    const defaultProvider = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-select',
        withoutCookie: true,
        body: { text: '缺省服务商' },
      }),
    );
    check('TTS 缺省服务商为 DeepSeek', defaultProvider.status === 200 && lastUrl() === deepseekUrl);

    const invalidProviderHeader = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-select',
        providerId: 'not-a-provider',
        withoutCookie: true,
        body: { text: '坏服务商' },
      }),
    );
    const invalidProviderHeaderPayload = (await invalidProviderHeader.json()) as {
      error?: { code?: string };
    };
    check(
      'TTS 未知请求头服务商返回 400 invalid_provider',
      invalidProviderHeader.status === 400 &&
        invalidProviderHeaderPayload.error?.code === 'invalid_provider',
    );

    const invalidProviderBody = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-select',
        withoutCookie: true,
        body: { text: '坏服务商', providerId: 'not-a-provider' },
      }),
    );
    check('TTS 未知 JSON 服务商返回 400 invalid_provider', invalidProviderBody.status === 400);

    // 7) 已登录 + 站点默认 GLM：忽略请求头/JSON 里的 providerId。
    process.env.YCT_WEB_ASSISTANT_KEY = 'sk-tts-site';
    process.env.YCT_WEB_ASSISTANT_PROVIDER = 'glm';
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(audioResponse);
    const siteGlm = await ttsRoute(
      buildTtsRequest({
        cookie,
        providerId: 'deepseek',
        body: { text: '站点默认 TTS', providerId: 'deepseek' },
      }),
    );
    const siteGlmAudio = new Uint8Array(await siteGlm.arrayBuffer());
    check(
      '登录后无访客 Key 使用站点默认 GLM TTS',
      siteGlm.status === 200 && bytesEqual(siteGlmAudio, ttsAudioBytes),
    );
    check(
      '站点默认 TTS 发往 GLM 且忽略请求头/JSON providerId',
      lastUrl() === glmUrl &&
        mock.requests.at(-1)?.headers.get('authorization') === 'Bearer sk-tts-site' &&
        lastTtsBody().model === GLM_TTS_MODEL &&
        lastTtsBody().voice === 'tongtong',
    );

    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(audioResponse);
    const siteIgnoresInvalidProvider = await ttsRoute(
      buildTtsRequest({
        cookie,
        providerId: 'not-a-provider',
        body: { text: '站点忽略非法服务商', providerId: 'not-a-provider' },
      }),
    );
    check(
      '站点默认模式忽略请求头/JSON 里的非法 providerId',
      siteIgnoresInvalidProvider.status === 200 && lastUrl() === glmUrl,
    );

    // 8) 登录后站点未配置 TTS Key。
    delete process.env.YCT_WEB_ASSISTANT_KEY;
    delete process.env.YCT_WEB_ASSISTANT_PROVIDER;
    mock.reset();
    const noSiteKey = await ttsRoute(buildTtsRequest({ cookie, body: { text: '无站点 Key' } }));
    const noSiteKeyPayload = (await noSiteKey.json()) as { error?: { code?: string } };
    check(
      '登录后站点未配置 TTS Key 返回 401 voice_key_missing',
      noSiteKey.status === 401 && noSiteKeyPayload.error?.code === 'voice_key_missing',
    );
    check('没有可用 TTS Key 时不调用上游', mock.requests.length === 0);

    // 9) 站点默认 TTS 限流：30 次/分钟，且不占用 ASR 配额。
    process.env.YCT_WEB_ASSISTANT_KEY = 'sk-tts-site';
    process.env.YCT_WEB_ASSISTANT_PROVIDER = 'glm';
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(audioResponse);
    let ttsRateLimited: Response | undefined;
    for (let index = 0; index < 31; index += 1) {
      const response = await ttsRoute(
        buildTtsRequest({ cookie, body: { text: `第 ${index + 1} 句导航语音。` } }),
      );
      if (response.status === 429) {
        ttsRateLimited = response;
        break;
      }
    }
    const ttsRateLimitedPayload = ttsRateLimited
      ? ((await ttsRateLimited.json()) as { error?: { code?: string } })
      : null;
    check(
      '站点默认 TTS 按 IP 每分钟 30 次限流',
      ttsRateLimited?.status === 429 &&
        ttsRateLimitedPayload?.error?.code === 'rate_limited' &&
        Boolean(ttsRateLimited.headers.get('retry-after')),
    );
    check('TTS 触发限流后不再调用上游', mock.requests.length === 30);

    mock.reset();
    mock.setResponder(() => Response.json({ text: 'ASR 独立计数' }));
    const asrAfterTts = await transcribeRoute(
      buildTranscribeRequest({ cookie, bytes: createWavWithDuration(100) }),
    );
    const asrAfterTtsPayload = (await asrAfterTts.json()) as { text?: string };
    check(
      'TTS 限流不占用 ASR 配额（ASR 仍可用站点 Key）',
      asrAfterTts.status === 200 && asrAfterTtsPayload.text === 'ASR 独立计数',
    );

    // 10) 站点默认 TTS 的同源 / 跨站浏览器校验。
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(audioResponse);
    const sameOrigin = await ttsRoute(
      buildTtsRequest({
        cookie,
        origin: 'http://127.0.0.1',
        body: { text: '同源 TTS' },
      }),
    );
    check('站点默认 TTS 接受同源页面请求', sameOrigin.status === 200);

    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(audioResponse);
    const crossOrigin = await ttsRoute(
      buildTtsRequest({
        cookie,
        origin: 'https://evil.example',
        body: { text: '跨站 TTS' },
      }),
    );
    const crossOriginPayload = (await crossOrigin.json()) as { error?: { code?: string } };
    check(
      '站点默认 TTS 拒绝跨站浏览器请求',
      crossOrigin.status === 403 && crossOriginPayload.error?.code === 'forbidden_origin',
    );
    check('跨站 TTS 不调用上游', mock.requests.length === 0);

    // 10b) 跨站嵌入 Cookie（SameSite=None）且没有访客 Key。
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(audioResponse);
    const embeddedCrossSite = await ttsRoute(
      buildTtsRequest({
        cookie: 'yct.account_snapshot_embed=assistant-check-session',
        origin: 'https://evil.example',
        body: { text: '跨站嵌入 TTS' },
      }),
    );
    const embeddedCrossSitePayload = (await embeddedCrossSite.json()) as {
      error?: { code?: string };
    };
    check(
      '跨站嵌入且没有访客 Key 的 TTS 返回 403 forbidden_origin',
      embeddedCrossSite.status === 403 &&
        embeddedCrossSitePayload.error?.code === 'forbidden_origin',
    );
    check('跨站嵌入 TTS 不调用上游', mock.requests.length === 0);

    // 11) 访客自带 Key 的 TTS 不限流（35 次 > 30 次站点上限）。
    resetAssistantVoiceRateLimit();
    mock.reset();
    mock.setResponder(audioResponse);
    const visitorStatuses: number[] = [];
    for (let index = 0; index < 35; index += 1) {
      const response = await ttsRoute(
        buildTtsRequest({
          key: 'sk-tts-visitor',
          providerId: 'deepseek',
          body: { text: `访客 TTS ${index + 1}` },
        }),
      );
      visitorStatuses.push(response.status);
    }
    check(
      '访客自带 Key 的 TTS 不限流（35 次均 200）',
      visitorStatuses.every((status) => status === 200) && mock.requests.length === 35,
    );

    mock.reset();
    mock.setResponder(audioResponse);
    const visitorCrossSite = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-visitor',
        origin: 'https://evil.example',
        body: { text: '访客跨站 TTS' },
      }),
    );
    check('访客自带 Key 的 TTS 不限制浏览器来源（跨站也可用）', visitorCrossSite.status === 200);

    // 12) 文本校验。
    mock.reset();
    mock.setResponder(audioResponse);
    const validationCases: Array<{ name: string; body: unknown; expectSuccess?: boolean }> = [
      { name: '缺少 text', body: {} },
      { name: '空字符串', body: { text: '' } },
      { name: '纯空白', body: { text: '   ' } },
      { name: '非字符串 text', body: { text: 123 } },
    ];
    for (const testCase of validationCases) {
      const response = await ttsRoute(
        buildTtsRequest({ key: 'sk-tts-validate', withoutCookie: true, body: testCase.body }),
      );
      const payload = (await response.json()) as { error?: { code?: string } };
      check(
        `TTS 文本校验：${testCase.name} → 400 invalid_request`,
        response.status === 400 && payload.error?.code === 'invalid_request',
      );
    }
    check('文本校验失败不调用上游', mock.requests.length === 0);

    const maxLengthText = 'a'.repeat(MAXIMUM_TTS_TEXT_LENGTH);
    const atLimit = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-validate',
        withoutCookie: true,
        body: { text: maxLengthText },
      }),
    );
    check(
      'TTS 1024 字符整可以合成',
      atLimit.status === 200 && lastTtsBody().text === maxLengthText,
    );
    const overLimit = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-validate',
        withoutCookie: true,
        body: { text: 'a'.repeat(MAXIMUM_TTS_TEXT_LENGTH + 1) },
      }),
    );
    const overLimitPayload = (await overLimit.json()) as {
      error?: { code?: string; message?: string };
    };
    check(
      'TTS 超过 1024 字符返回 400 invalid_request',
      overLimit.status === 400 &&
        overLimitPayload.error?.code === 'invalid_request' &&
        (overLimitPayload.error?.message ?? '').includes('1024'),
    );

    const invalidJson = await ttsRoute(
      buildTtsRequest({ key: 'sk-tts-validate', withoutCookie: true, rawBody: '{"text":' }),
    );
    const invalidJsonPayload = (await invalidJson.json()) as { error?: { code?: string } };
    check(
      'TTS 非法 JSON 返回 400 invalid_request',
      invalidJson.status === 400 && invalidJsonPayload.error?.code === 'invalid_request',
    );

    const arrayBody = await ttsRoute(
      buildTtsRequest({ key: 'sk-tts-validate', withoutCookie: true, rawBody: '[]' }),
    );
    check('TTS 非对象 JSON 返回 400 invalid_request', arrayBody.status === 400);

    const oversizedBody = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-validate',
        withoutCookie: true,
        rawBody: JSON.stringify({ text: 'x'.repeat(MAXIMUM_TTS_BODY_BYTES) }),
      }),
    );
    const oversizedBodyPayload = (await oversizedBody.json()) as { error?: { code?: string } };
    check(
      'TTS 超过请求体上限返回 413 too_large',
      oversizedBody.status === 413 && oversizedBodyPayload.error?.code === 'too_large',
    );
    check('文本 / 请求体校验失败不额外调用上游', mock.requests.length === 1);

    // 13) 上游错误映射。
    const ttsErrorCases: Array<{
      label: string;
      provider: 'deepseek' | 'glm' | 'mimo';
      upstreamStatus: number;
      expectedStatus: number;
      expectedCode: string;
    }> = [
      {
        label: 'DeepSeek 401',
        provider: 'deepseek',
        upstreamStatus: 401,
        expectedStatus: 401,
        expectedCode: 'invalid_key',
      },
      {
        label: 'GLM 400',
        provider: 'glm',
        upstreamStatus: 400,
        expectedStatus: 400,
        expectedCode: 'invalid_request',
      },
      {
        label: 'GLM 413',
        provider: 'glm',
        upstreamStatus: 413,
        expectedStatus: 413,
        expectedCode: 'too_large',
      },
      {
        label: 'GLM 429',
        provider: 'glm',
        upstreamStatus: 429,
        expectedStatus: 429,
        expectedCode: 'rate_limited',
      },
      {
        label: 'GLM 503',
        provider: 'glm',
        upstreamStatus: 503,
        expectedStatus: 503,
        expectedCode: 'provider_error',
      },
      {
        label: 'MiMo 504',
        provider: 'mimo',
        upstreamStatus: 504,
        expectedStatus: 504,
        expectedCode: 'timeout',
      },
      {
        label: 'MiMo 500',
        provider: 'mimo',
        upstreamStatus: 500,
        expectedStatus: 502,
        expectedCode: 'provider_error',
      },
    ];
    for (const testCase of ttsErrorCases) {
      mock.reset();
      mock.setResponder(() => errorResponse(testCase.upstreamStatus));
      const response = await ttsRoute(
        buildTtsRequest({
          key: 'sk-tts-error',
          providerId: testCase.provider,
          withoutCookie: true,
          body: { text: '错误映射测试' },
        }),
      );
      const payload = (await response.json()) as { error?: { code?: string } };
      check(
        `TTS 上游 ${testCase.label} → ${testCase.expectedStatus} ${testCase.expectedCode}`,
        response.status === testCase.expectedStatus &&
          payload.error?.code === testCase.expectedCode,
      );
    }

    mock.reset();
    mock.setResponder(() => {
      throw new TypeError('fetch failed');
    });
    const networkError = await ttsRoute(
      buildTtsRequest({ key: 'sk-tts-error', withoutCookie: true, body: { text: '网络错误' } }),
    );
    const networkErrorPayload = (await networkError.json()) as { error?: { code?: string } };
    check(
      'TTS 上游网络异常 → 502 provider_error',
      networkError.status === 502 && networkErrorPayload.error?.code === 'provider_error',
    );

    mock.reset();
    mock.setResponder(() => Response.json({ error: { message: 'bad gateway' } }));
    const jsonError = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-error',
        providerId: 'glm',
        withoutCookie: true,
        body: { text: 'JSON 错误' },
      }),
    );
    const jsonErrorPayload = (await jsonError.json()) as { error?: { code?: string } };
    check(
      'GLM 200 JSON 错误 → 502 provider_error',
      jsonError.status === 502 && jsonErrorPayload.error?.code === 'provider_error',
    );

    mock.reset();
    mock.setResponder(() => Response.json({ choices: [{ message: { content: '没有音频' } }] }));
    const mimoMissing = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-error',
        providerId: 'mimo',
        withoutCookie: true,
        body: { text: '缺少音频' },
      }),
    );
    const mimoMissingPayload = (await mimoMissing.json()) as { error?: { code?: string } };
    check(
      'MiMo 没有 audio.data → 502 provider_error',
      mimoMissing.status === 502 && mimoMissingPayload.error?.code === 'provider_error',
    );

    mock.reset();
    mock.setResponder(() => Response.json({ audio: ttsAudioBase64 }));
    const deepseekJsonFailover = await ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-error',
        withoutCookie: true,
        body: { text: 'JSON base64 回退' },
      }),
    );
    const deepseekJsonAudio = new Uint8Array(await deepseekJsonFailover.arrayBuffer());
    check(
      'DeepSeek 返回 JSON base64 音频时也能解码',
      deepseekJsonFailover.status === 200 && bytesEqual(deepseekJsonAudio, ttsAudioBytes),
    );

    // 14) 请求中断：中止上游并返回 504 timeout。
    let upstreamSignal: AbortSignal | undefined;
    let notifyFetch: (() => void) | undefined;
    const fetchStarted = new Promise<void>((resolve) => {
      notifyFetch = resolve;
    });
    mock.reset();
    mock.setResponder(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          upstreamSignal = init?.signal ?? undefined;
          notifyFetch?.();
          const fail = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
          if (upstreamSignal?.aborted) {
            fail();
          } else {
            upstreamSignal?.addEventListener('abort', fail, { once: true });
          }
        }),
    );
    const abortController = new AbortController();
    const pending = ttsRoute(
      buildTtsRequest({
        key: 'sk-tts-abort',
        withoutCookie: true,
        body: { text: '中断测试' },
        signal: abortController.signal,
      }),
    );
    const fetchWasStarted = await Promise.race([
      fetchStarted.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000)),
    ]);
    abortController.abort();
    const abortedResponse = await pending;
    const abortedPayload = (await abortedResponse.json()) as { error?: { code?: string } };
    check('TTS 请求中断会中止上游调用', fetchWasStarted && upstreamSignal?.aborted === true);
    check(
      'TTS 请求中断返回 504 timeout',
      abortedResponse.status === 504 && abortedPayload.error?.code === 'timeout',
    );
  } finally {
    globalThis.fetch = originalFetch;
    restoreTrackedEnv(envBackup);
    resetAssistantVoiceRateLimit();
  }
}

async function main() {
  checkWavEncoding();
  checkAsrDetection();
  checkMediaAuthHelpers();
  checkRateLimits();
  checkVoiceShortcuts();
  await checkTranscribeRoute();
  await checkTtsRoute();

  console.log('');
  console.log(`通过 ${passed}，失败 ${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

void main();
