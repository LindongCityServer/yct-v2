/**
 * 问一问语音输入校验：WAV 编码、重采样、Shift 手势状态机与转写路由。
 *
 * 运行：pnpm assistant:voice:check
 */
import {
  MAXIMUM_ASR_AUDIO_BYTES,
  detectAssistantAsrAudioKind,
  resolveAssistantAsrApiKey,
} from '../../apps/web/lib/assistant/asr';
import { POST as transcribeRoute } from '../../apps/web/app/api/assistant/transcribe/route';
import { resetAssistantVoiceRateLimit } from '../../apps/web/lib/assistant/voice-rate-limit';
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

function readAscii(view: DataView, offset: number, length: number): string {
  let text = '';
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(view.getUint8(offset + index));
  }
  return text;
}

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

function checkAsrDetection() {
  console.log('── 2. ASR 音频格式与 Key 解析 ──────────────────');
  const wavHeader = new Uint8Array(12);
  wavHeader.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
  check('识别 WAV 内容', detectAssistantAsrAudioKind(wavHeader) === 'wav');
  check(
    '识别 Ogg Opus 内容',
    detectAssistantAsrAudioKind(new Uint8Array([0x4f, 0x67, 0x67, 0x53])) === 'ogg',
  );
  check('拒绝未知音频内容', detectAssistantAsrAudioKind(new Uint8Array([1, 2, 3, 4, 5])) === null);
  check('过短内容不误判', detectAssistantAsrAudioKind(new Uint8Array([0x52, 0x49])) === null);

  check(
    '访客 Key 优先于站点默认 Key',
    resolveAssistantAsrApiKey('  sk-visitor  ', { YCT_DEEPSEEK_ASR_KEY: 'sk-site' }) ===
      'sk-visitor',
  );
  check(
    '没有访客 Key 时回退站点默认 Key',
    resolveAssistantAsrApiKey('', { YCT_DEEPSEEK_ASR_KEY: 'sk-site' }) === 'sk-site',
  );
  check(
    '仍兼容 DEEPSEEK_API_KEY',
    resolveAssistantAsrApiKey('', { DEEPSEEK_API_KEY: 'sk-env' }) === 'sk-env',
  );
  check('都没有时返回空字符串', resolveAssistantAsrApiKey('', {}) === '');
}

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

async function checkTranscribeRoute() {
  console.log('── 4. 转写路由与 DeepSeek ASR ──────────────────');
  const originalFetch = globalThis.fetch;
  const originalSiteKey = process.env.YCT_DEEPSEEK_ASR_KEY;
  const originalDeepseekKey = process.env.DEEPSEEK_API_KEY;
  const requests: Array<{ url: string; headers: Headers; body: FormData }> = [];

  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    requests.push({
      url: String(input),
      headers,
      body: init?.body as FormData,
    });
    return Response.json({ text: '明天去临东港怎么走', duration_ms: 1200 });
  };
  globalThis.fetch = fakeFetch as typeof fetch;
  delete process.env.YCT_DEEPSEEK_ASR_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  resetAssistantVoiceRateLimit();

  const wav = buildPcm16WavBuffer(new Float32Array(1600).fill(0.1), 16_000);
  const cookie = await ensureAssistantLoginSession();
  const buildRequest = (
    options: { key?: string; bytes?: ArrayBuffer; origin?: string; withoutCookie?: boolean } = {},
  ) => {
    const form = new FormData();
    form.append('file', new Blob([options.bytes ?? wav], { type: 'audio/wav' }), 'question.wav');
    const headers: Record<string, string> = {};
    if (!options.withoutCookie) {
      headers.cookie = cookie;
    }
    if (options.key) {
      headers['x-yct-provider-key'] = options.key;
    }
    if (options.origin) {
      headers.origin = options.origin;
    }
    return new Request('http://127.0.0.1/api/assistant/transcribe', {
      method: 'POST',
      headers,
      body: form,
    });
  };

  try {
    const anonymous = await transcribeRoute(buildRequest({ withoutCookie: true }));
    check(
      '未登录时语音识别返回 login_required',
      anonymous.status === 401 &&
        ((await anonymous.json()) as { error?: { code?: string } }).error?.code ===
          'login_required',
    );

    const response = await transcribeRoute(buildRequest({ key: 'sk-visitor' }));
    const payload = (await response.json()) as { text?: string; durationMs?: number };
    check(
      '访客 Key 可以完成转写',
      response.status === 200 &&
        payload.text === '明天去临东港怎么走' &&
        payload.durationMs === 1200,
    );
    check(
      '转写请求发往 DeepSeek /v1/tools/asr',
      requests[0]?.url === 'https://api.deepseek.com/v1/tools/asr',
    );
    check(
      '访客 Key 通过 Authorization 传递',
      requests[0]?.headers.get('authorization') === 'Bearer sk-visitor',
    );
    check('上传文件字段为 file', requests[0]?.body.get('file') instanceof Blob);

    const missing = await transcribeRoute(buildRequest());
    check(
      '没有 Key 时返回 voice_key_missing',
      missing.status === 401 &&
        ((await missing.json()) as { error?: { code?: string } }).error?.code ===
          'voice_key_missing',
    );

    const invalidAudio = await transcribeRoute(
      buildRequest({ key: 'sk-visitor', bytes: new Uint8Array([1, 2, 3, 4]).buffer }),
    );
    check('拒绝不是 WAV/Ogg 的音频', invalidAudio.status === 400);

    process.env.YCT_DEEPSEEK_ASR_KEY = 'sk-site';
    resetAssistantVoiceRateLimit();
    const siteResponse = await transcribeRoute(buildRequest());
    check(
      '没有访客 Key 时使用站点默认 Key',
      siteResponse.status === 200 &&
        requests.at(-1)?.headers.get('authorization') === 'Bearer sk-site',
    );

    let rateLimited = false;
    for (let index = 0; index < 12; index += 1) {
      const limited = await transcribeRoute(buildRequest());
      if (limited.status === 429) {
        rateLimited = true;
        break;
      }
    }
    check('站点默认 Key 有按 IP 的进程内限流', rateLimited);

    resetAssistantVoiceRateLimit();
    const sameOrigin = await transcribeRoute(buildRequest({ origin: 'http://127.0.0.1' }));
    check('站点默认 Key 接受同源页面请求', sameOrigin.status === 200);

    resetAssistantVoiceRateLimit();
    const crossOrigin = await transcribeRoute(buildRequest({ origin: 'https://evil.example' }));
    check(
      '站点默认 Key 拒绝跨站浏览器请求',
      crossOrigin.status === 403 &&
        ((await crossOrigin.json()) as { error?: { code?: string } }).error?.code ===
          'forbidden_origin',
    );

    resetAssistantVoiceRateLimit();
    globalThis.fetch = (async () =>
      Response.json({ error: { message: 'invalid key' } }, { status: 401 })) as typeof fetch;
    const upstream401 = await transcribeRoute(buildRequest({ key: 'sk-bad' }));
    check(
      '上游 401 映射为 invalid_key',
      upstream401.status === 401 &&
        ((await upstream401.json()) as { error?: { code?: string } }).error?.code === 'invalid_key',
    );

    check('最大音频 8 MiB 与接口文档一致', MAXIMUM_ASR_AUDIO_BYTES === 8 * 1024 * 1024);
    check('录音上限留出接口 120 秒余量', assistantVoiceMaximumDurationMs < 120_000);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSiteKey === undefined) {
      delete process.env.YCT_DEEPSEEK_ASR_KEY;
    } else {
      process.env.YCT_DEEPSEEK_ASR_KEY = originalSiteKey;
    }
    if (originalDeepseekKey === undefined) {
      delete process.env.DEEPSEEK_API_KEY;
    } else {
      process.env.DEEPSEEK_API_KEY = originalDeepseekKey;
    }
    resetAssistantVoiceRateLimit();
  }
}

async function main() {
  checkWavEncoding();
  checkAsrDetection();
  checkVoiceShortcuts();
  await checkTranscribeRoute();

  console.log('');
  console.log(`通过 ${passed}，失败 ${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

void main();
