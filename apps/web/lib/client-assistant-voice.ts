'use client';

import { appPath } from './app-paths';

/**
 * 问一问语音输入的浏览器侧实现：
 * 麦克风采集 → 单声道 PCM → 重采样到 16 kHz → 16 位 PCM WAV → /api/assistant/transcribe。
 *
 * 浏览器统一输出 16 位 PCM WAV，服务端按用户配置的服务商分发：
 * - DeepSeek /v1/tools/asr（≤120 秒、≤8 MiB）
 * - GLM glm-asr-2512（≤30 秒，服务端会按 29 秒切片；≤25 MB）
 * - MiMo mimo-v2.5-asr（wav/mp3，base64 ≤10 MB）
 * MediaRecorder 在 Chrome 上默认输出 WebM、Safari 输出 MP4，都不能直接上传，
 * 因此这里用 Web Audio 直接采集 PCM，结束时自己编码 WAV。
 */
export const assistantVoiceTargetSampleRate = 16_000;
// 留出上传和编码余量，低于接口 120 秒上限。
export const assistantVoiceMaximumDurationMs = 110_000;
export const assistantVoiceMinimumDurationMs = 300;
const captureBufferSize = 4096;

export type AssistantVoiceStatus = 'idle' | 'requesting' | 'listening' | 'transcribing' | 'error';

export type AssistantVoiceErrorCode =
  | 'unsupported'
  | 'insecure_context'
  | 'permission_denied'
  | 'device_unavailable'
  | 'capture_failed'
  | 'voice_key_missing'
  | 'invalid_key'
  | 'login_required'
  | 'invalid_audio'
  | 'empty_transcript'
  | 'rate_limited'
  | 'audio_too_large'
  | 'timeout'
  | 'network_error'
  | 'provider_error';

export class AssistantVoiceError extends Error {
  code: AssistantVoiceErrorCode;
  status?: number;

  constructor(code: AssistantVoiceErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'AssistantVoiceError';
    this.code = code;
    this.status = status;
  }
}

export interface AssistantVoiceTranscript {
  text: string;
  durationMs?: number;
}

interface AudioContextConstructor {
  new (options?: AudioContextOptions): AudioContext;
}

/**
 * 麦克风录音器。一次录音对应一个实例，stop() 后不可复用。
 * 不直接抛出界面文案，调用方根据错误码决定显示什么。
 */
export class AssistantVoiceRecorder {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleRate = assistantVoiceTargetSampleRate;
  private startedAt = 0;
  private durationMs = 0;
  private totalFrames = 0;
  private stopped = false;

  get isCapturing(): boolean {
    return this.stream !== null;
  }

  get elapsedMs(): number {
    if (this.stopped || !this.startedAt) {
      return this.durationMs;
    }
    return Math.max(0, now() - this.startedAt);
  }

  async start(): Promise<void> {
    if (this.stream) {
      return;
    }
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
      throw new AssistantVoiceError('unsupported', '当前环境不支持语音输入。');
    }
    if (window.isSecureContext === false) {
      throw new AssistantVoiceError('insecure_context', '语音输入需要 HTTPS 或 localhost。');
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new AssistantVoiceError('unsupported', '当前浏览器不支持语音输入。');
    }

    const AudioContextCtor = resolveAudioContextConstructor();
    if (!AudioContextCtor) {
      throw new AssistantVoiceError('unsupported', '当前浏览器不支持语音输入。');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      throw describeMicrophoneError(error);
    }

    let context: AudioContext | null = null;
    try {
      context = new AudioContextCtor({ latencyHint: 'interactive' });
      if (context.state === 'suspended') {
        await context.resume();
      }
      const source = context.createMediaStreamSource(stream);
      // ScriptProcessor 虽然已标记为过时，但兼容性最好；这里只负责收集 PCM。
      const processor = context.createScriptProcessor(captureBufferSize, 1, 1);
      const sink = context.createGain();
      sink.gain.value = 0;

      this.chunks = [];
      this.totalFrames = 0;
      this.stopped = false;
      this.sampleRate =
        Number.isFinite(context.sampleRate) && context.sampleRate > 0
          ? context.sampleRate
          : assistantVoiceTargetSampleRate;

      processor.onaudioprocess = (event) => {
        if (this.stopped) {
          return;
        }
        const channel = event.inputBuffer.getChannelData(0);
        if (channel.length === 0) {
          return;
        }
        // 浏览器给的 buffer 会被复用，必须复制一份。
        this.chunks.push(new Float32Array(channel));
        this.totalFrames += channel.length;
        // 后台标签页的定时器可能被节流，这里再做一层硬上限，避免无限增长。
        const maximumFrames = (this.sampleRate * (assistantVoiceMaximumDurationMs + 5_000)) / 1_000;
        if (this.totalFrames >= maximumFrames) {
          this.chunks = [mergeFloat32Chunks(this.chunks).slice(0, maximumFrames)];
          this.totalFrames = maximumFrames;
        }
      };

      source.connect(processor);
      processor.connect(sink);
      sink.connect(context.destination);

      this.stream = stream;
      this.context = context;
      this.source = source;
      this.processor = processor;
      this.sink = sink;
      this.startedAt = now();
      this.durationMs = 0;
    } catch {
      stopStream(stream);
      if (context && context.state !== 'closed') {
        void context.close().catch(() => undefined);
      }
      throw new AssistantVoiceError('capture_failed', '麦克风启动失败，请重试。');
    }
  }

  /** 结束采集并返回 16 kHz 单声道 16 位 PCM WAV；没有采到数据时返回 null。 */
  stop(): Blob | null {
    const hadStream = this.stream !== null;
    this.durationMs = this.elapsedMs;
    const chunks = this.chunks;
    const sampleRate = this.sampleRate;
    this.cleanup();
    this.chunks = [];
    this.totalFrames = 0;

    if (!hadStream || chunks.length === 0) {
      return null;
    }

    const merged = mergeFloat32Chunks(chunks);
    if (merged.length === 0) {
      return null;
    }
    const resampled =
      sampleRate === assistantVoiceTargetSampleRate
        ? merged
        : resampleLinear(merged, sampleRate, assistantVoiceTargetSampleRate);
    return encodePcm16Wav(resampled, assistantVoiceTargetSampleRate);
  }

  /** 放弃本次录音，释放麦克风。 */
  cancel(): void {
    this.cleanup();
    this.chunks = [];
    this.totalFrames = 0;
  }

  private cleanup(): void {
    this.stopped = true;
    try {
      this.processor?.disconnect();
    } catch {
      // 已经断开时忽略。
    }
    try {
      this.source?.disconnect();
    } catch {
      // 已经断开时忽略。
    }
    try {
      this.sink?.disconnect();
    } catch {
      // 已经断开时忽略。
    }
    if (this.processor) {
      this.processor.onaudioprocess = null;
    }
    if (this.stream) {
      stopStream(this.stream);
    }
    if (this.context && this.context.state !== 'closed') {
      void this.context.close().catch(() => undefined);
    }

    this.stream = null;
    this.context = null;
    this.source = null;
    this.processor = null;
    this.sink = null;
  }
}

/**
 * 请求服务端转写。
 * - 带访客 Key 时同时传 providerId，服务端使用该服务商的 ASR（匿名也可用）；
 * - 不带 Key（已登录）时由服务端按站点默认服务商回退站点语音 Key。
 */
export async function transcribeAssistantVoice(
  audio: Blob,
  options: { apiKey?: string; providerId?: string; signal?: AbortSignal } = {},
): Promise<AssistantVoiceTranscript> {
  const form = new FormData();
  form.append('file', audio, 'question.wav');
  const headers: Record<string, string> = {};
  const apiKey = options.apiKey?.trim();
  if (apiKey) {
    headers['x-yct-provider-key'] = apiKey;
    if (options.providerId?.trim()) {
      headers['x-yct-provider-id'] = options.providerId.trim();
    }
  }

  let response: Response;
  try {
    response = await fetch(appPath('/api/assistant/transcribe'), {
      method: 'POST',
      headers,
      body: form,
      cache: 'no-store',
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    throw new AssistantVoiceError('network_error', '无法连接语音识别服务，请检查网络后重试。');
  }

  const payload = (await response.json().catch(() => null)) as {
    text?: unknown;
    durationMs?: unknown;
    error?: { code?: unknown; message?: unknown };
  } | null;

  if (!response.ok) {
    const message =
      typeof payload?.error?.message === 'string' && payload.error.message.trim()
        ? payload.error.message.trim()
        : '语音识别失败，请稍后重试。';
    throw new AssistantVoiceError(
      normalizeVoiceErrorCode(payload?.error?.code),
      message,
      response.status,
    );
  }

  return {
    text: typeof payload?.text === 'string' ? payload.text.trim() : '',
    durationMs:
      typeof payload?.durationMs === 'number' && Number.isFinite(payload.durationMs)
        ? Math.max(0, Math.trunc(payload.durationMs))
        : undefined,
  };
}

/** 把多段单声道 PCM 拼接成一段。 */
export function mergeFloat32Chunks(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

/** 线性插值重采样；语音场景足够，避免引入额外依赖。 */
export function resampleLinear(
  input: Float32Array,
  inputRate: number,
  outputRate: number,
): Float32Array {
  if (
    !Number.isFinite(inputRate) ||
    inputRate <= 0 ||
    !Number.isFinite(outputRate) ||
    outputRate <= 0 ||
    input.length === 0
  ) {
    return new Float32Array(0);
  }
  if (inputRate === outputRate) {
    return input;
  }

  const ratio = inputRate / outputRate;
  const outputLength = Math.max(0, Math.floor(input.length / ratio));
  const output = new Float32Array(outputLength);
  for (let index = 0; index < outputLength; index += 1) {
    const position = index * ratio;
    const left = Math.min(Math.floor(position), input.length - 1);
    const right = Math.min(left + 1, input.length - 1);
    const weight = position - left;
    output[index] = input[left] * (1 - weight) + input[right] * weight;
  }
  return output;
}

/** 编码单声道 16 位 PCM WAV（DeepSeek ASR 支持的格式之一）。 */
export function encodePcm16Wav(samples: Float32Array, sampleRate: number): Blob {
  const buffer = buildPcm16WavBuffer(samples, sampleRate);
  return new Blob([buffer], { type: 'audio/wav' });
}

export function buildPcm16WavBuffer(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : 16_000;
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk 长度
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // 单声道
  view.setUint32(24, safeRate, true);
  view.setUint32(28, safeRate * 2, true); // 每秒字节数
  view.setUint16(32, 2, true); // 每个采样字节数
  view.setUint16(34, 16, true); // 位深
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index] ?? 0;
    const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
    view.setInt16(44 + index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }

  return buffer;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}

function describeMicrophoneError(error: unknown): AssistantVoiceError {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return new AssistantVoiceError(
      'permission_denied',
      '没有获得麦克风权限，请在浏览器地址栏允许后重试。',
    );
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return new AssistantVoiceError('device_unavailable', '没有找到可用的麦克风。');
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return new AssistantVoiceError('device_unavailable', '麦克风被其他程序占用，请稍后重试。');
  }
  return new AssistantVoiceError('capture_failed', '麦克风启动失败，请重试。');
}

function resolveAudioContextConstructor(): AudioContextConstructor | null {
  const scope = window as Window &
    typeof globalThis & { webkitAudioContext?: AudioContextConstructor };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // 已经停止时忽略。
    }
  }
}

function normalizeVoiceErrorCode(value: unknown): AssistantVoiceErrorCode {
  switch (value) {
    case 'unsupported':
    case 'insecure_context':
    case 'permission_denied':
    case 'device_unavailable':
    case 'capture_failed':
    case 'voice_key_missing':
    case 'invalid_key':
    case 'login_required':
    case 'invalid_audio':
    case 'empty_transcript':
    case 'rate_limited':
    case 'audio_too_large':
    case 'timeout':
    case 'network_error':
    case 'provider_error':
      return value;
    default:
      return 'provider_error';
  }
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
