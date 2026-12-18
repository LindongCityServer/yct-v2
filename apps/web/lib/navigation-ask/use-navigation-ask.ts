'use client';

import { useEffect, useRef, useState } from 'react';
import { ShiftVoiceShortcut } from '../assistant/voice-hotkeys';
import { readAssistantConfig } from '../client-assistant-config';
import { detectEmbeddedContext, subscribeEmbeddedContextChanged } from '../client-embedded-context';
import {
  readAssistantEntryPreference,
  subscribeAssistantEntryPreferenceChanged,
} from '../client-assistant-entry-preference';
import {
  AssistantVoiceRecorder,
  assistantVoiceMaximumDurationMs,
  transcribeAssistantVoice,
} from '../client-assistant-voice';
import { useI18n } from '../client-i18n';
import {
  isNavigationAskEditableElement,
  isNavigationAskLongPressBlockedTarget,
  navigationAskGestureStartEventName,
  setNavigationAskGesturePending,
} from './gesture';
import { answerNavigationAskLocally } from './local-answers';
import {
  decideNavigationAskRelease,
  isNavigationAskRecordingTooShort,
  navigationAskAnswerAutoDismissMs,
  navigationAskErrorAutoDismissMs,
  navigationAskHoldDurationMs,
  navigationAskLongPressMoveTolerancePx,
  navigationAskReminderDurationMs,
} from './press';
import {
  buildNavigationAskChatRequest,
  buildNavigationAskFailure,
  consumeNavigationAskStream,
  extractNavigationAskCompletedSentence,
  extractNavigationAskSentence,
  mapNavigationAskChatException,
  mapNavigationAskChatHttpError,
  mapNavigationAskStreamError,
  mapNavigationAskVoiceError,
  normalizeNavigationAskQuestion,
  resolveNavigationAskAnswerMaxChars,
  resolveNavigationAskRuntime,
  resolveNavigationAskVoiceConfig,
  type NavigationAskFailureCode,
} from './request';
import {
  buildNavigationAskContextKey,
  buildNavigationAskPageContext,
  type NavigationAskFallbackAction,
  type NavigationAskSnapshot,
} from './types';

export type NavigationAskStatus =
  'idle' | 'requesting' | 'listening' | 'transcribing' | 'thinking' | 'answer' | 'hint' | 'error';

export interface NavigationAskAnswerEvent {
  text: string;
  question: string;
  source: 'local' | 'model';
}

/**
 * 快照来源二选一：
 * - `snapshot`：stage 每次导航状态更新时传入新对象（推荐，可感知重算/到达/切换模式）；
 * - `getSnapshot`：需要时读取最新快照（与 `snapshot` 同时提供时优先 `getSnapshot`）。
 */
export type NavigationAskSnapshotSource =
  | { snapshot: NavigationAskSnapshot; getSnapshot?: () => NavigationAskSnapshot }
  | { getSnapshot: () => NavigationAskSnapshot; snapshot?: NavigationAskSnapshot };

export type UseNavigationAskOptions = NavigationAskSnapshotSource & {
  /**
   * 录音开始/结束回调（含启动失败、取消、设置关闭、组件卸载）。
   * stage 用它取消并抑制导航播报：true 时立即 cancel 当前 TTS 并抑制新播报；
   * false 时按当前进度重建语音基线后再恢复播报（沿用 800ms 静默逻辑）。
   * 回调保证成对：只有 `true` 之后才会收到 `false`。
   */
  onRecordingChange?: (recording: boolean) => void;
  /**
   * 用户手势开始（任意位置长按命中非交互区域 / Shift 双击按住触发）时回调。
   * stage 用它解锁/预热 Web Audio，确保随后开始录音/回答/提醒的提示音能播放。
   */
  onInteractionStart?: () => void;
  /**
   * 回答（本地/模型）出现时回调，供 stage 用语音播报念出回答并按近提醒/普通播报
   * 做打断与补播。只对真正的回答触发；错误、提示、录音过程不会触发。
   */
  onAnswer?: (answer: NavigationAskAnswerEvent) => void;
  /**
   * 提供后，错误兜底的「打开完整问一问」会调用它（例如 stage 用 router.push 跳转）；
   * 不提供时组件渲染普通链接 `/ask?q=...`。
   */
  onOpenFullAsk?: (question: string) => void;
  /** 步骤/更多弹层打开等场景：暂停任意位置长按、Shift 快捷键与提醒。 */
  interactionsDisabled?: boolean;
  /** 长按开始录音的阈值，默认 600ms（测试/特殊场景可覆盖）。 */
  holdDurationMs?: number;
};

export interface NavigationAskController {
  /** 入口是否可用：设置 `enabled && allPages`、非嵌入，且组件已挂载。 */
  available: boolean;
  /** 顶部单句浮层是否显示。 */
  overlayVisible: boolean;
  status: NavigationAskStatus;
  /** 本轮问题文本（转写结果）；聆听/提示阶段为空。 */
  question: string;
  /** 单句回答（已截断第一句）；仅 status==='answer' 时有值。 */
  answer: string;
  /** 回答来源：本地导航状态 / 模型。 */
  answerSource: 'local' | 'model' | null;
  /** 一行错误原因；仅 status==='error' 时有值。 */
  error: string;
  /** 错误兜底链接（打开完整问一问 / 去设置 / 去登录）。 */
  actions: NavigationAskFallbackAction[];
  /** 正在录音（请求麦克风或聆听中）。 */
  recording: boolean;
  /** 本次导航会话内是否已经操作过问一问（用于停止手势提醒；下次导航重新计时）。 */
  used: boolean;
  /** 显示一次长按手势提醒（顶部提示条）；stage 负责提醒节奏与语音开关。 */
  showReminder: () => void;
  /** 延长回答浮层的自动消失计时；回答待播/朗读时间较长时避免提前关闭。 */
  extendAnswerDismiss: (durationMs?: number) => void;
  /** 关闭浮层并取消在途录音/转写/请求（×、Esc、stage 状态变化时可调用）。 */
  dismiss: () => void;
  /** 同 `dismiss`，便于 stage 在重算/到达/切换模式时显式取消。 */
  cancel: () => void;
}

interface NavigationAskInternalState {
  status: NavigationAskStatus;
  question: string;
  answer: string;
  answerSource: 'local' | 'model' | null;
  error: string;
  actions: NavigationAskFallbackAction[];
}

const idleState: NavigationAskInternalState = {
  status: 'idle',
  question: '',
  answer: '',
  answerSource: null,
  error: '',
  actions: [],
};

function readOptionSnapshot(options: UseNavigationAskOptions): NavigationAskSnapshot {
  return options.getSnapshot ? options.getSnapshot() : (options.snapshot as NavigationAskSnapshot);
}

/**
 * 导航页轻量语音问一问的状态机：
 * - 长按屏幕任意位置 600ms（非交互区域；移动超过阈值视为拖动/滑动）或双击按住 Shift
 *   触发录音 → 松开转写 → 本地状态问答（命中直接作答）→ 否则带导航上下文请求
 *   `/api/assistant/chat` → 只显示第一句（约 60–80 字）→ 12s 自动消失；
 * - 短按/点击不录音、不弹提示，保持地图点击原行为；录音期间通过 `onRecordingChange`
 *   与导航播报互斥；
 * - 回答出现时通过 `onAnswer` 交给 stage 做 TTS 与导航播报协调；
 * - 每次导航会话内 `used` 在首次开始录音时置 true，供 stage 停止手势提醒；
 * - 设置关闭、重算/到达/切换模式（上下文 key 变化）、Esc、组件卸载都会取消在途操作。
 */
export function useNavigationAsk(options: UseNavigationAskOptions): NavigationAskController {
  const { t, locale } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const onRecordingChangeRef = useRef(options.onRecordingChange);
  onRecordingChangeRef.current = options.onRecordingChange;
  const onAnswerRef = useRef(options.onAnswer);
  onAnswerRef.current = options.onAnswer;
  const onInteractionStartRef = useRef(options.onInteractionStart);
  onInteractionStartRef.current = options.onInteractionStart;
  const onOpenFullAskRef = useRef(options.onOpenFullAsk);
  onOpenFullAskRef.current = options.onOpenFullAsk;
  const interactionsDisabledRef = useRef(Boolean(options.interactionsDisabled));
  interactionsDisabledRef.current = Boolean(options.interactionsDisabled);

  const currentSnapshot = readOptionSnapshot(options);
  const contextKey = buildNavigationAskContextKey(currentSnapshot);
  const snapshotGetterRef = useRef<() => NavigationAskSnapshot>(() => readOptionSnapshot(options));
  snapshotGetterRef.current = () => readOptionSnapshot(options);

  const holdDurationRef = useRef(options.holdDurationMs ?? navigationAskHoldDurationMs);
  holdDurationRef.current = options.holdDurationMs ?? navigationAskHoldDurationMs;

  const [available, setAvailable] = useState(false);
  const availableRef = useRef(false);
  const [state, setState] = useState<NavigationAskInternalState>(idleState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [used, setUsed] = useState(false);
  const usedRef = useRef(false);

  const holdTimerRef = useRef<number | null>(null);
  const autoStopTimerRef = useRef<number | null>(null);
  const dismissTimerRef = useRef<number | null>(null);
  const suppressTimerRef = useRef<number | null>(null);
  const pressActiveRef = useRef(false);
  const pressSourceRef = useRef<'pointer' | 'keyboard' | null>(null);
  const longPressStartedRef = useRef(false);
  const suppressClickRef = useRef(false);
  const recorderRef = useRef<AssistantVoiceRecorder | null>(null);
  const recorderReadyRef = useRef(false);
  const releaseRequestedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const recordingNotifiedRef = useRef(false);
  const lastContextKeyRef = useRef(contextKey);
  const shortcutRef = useRef<ShiftVoiceShortcut | null>(null);
  const pointerGestureRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    timer: number | null;
    started: boolean;
  } | null>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);

  const actionsRef = useRef<{
    cancelAll: () => void;
    teardown: () => void;
    beginRecording: () => void;
    finishRecording: () => void;
    showReminder: () => void;
    beginShiftRecording: () => void;
    finishShiftRecording: () => void;
    cancelShiftRecording: () => void;
  }>({
    cancelAll: () => undefined,
    teardown: () => undefined,
    beginRecording: () => undefined,
    finishRecording: () => undefined,
    showReminder: () => undefined,
    beginShiftRecording: () => undefined,
    finishShiftRecording: () => undefined,
    cancelShiftRecording: () => undefined,
  });

  // ---- 计时器/录音通知 -----------------------------------------------------

  function clearHoldTimer() {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }

  function clearAutoStopTimer() {
    if (autoStopTimerRef.current !== null) {
      window.clearTimeout(autoStopTimerRef.current);
      autoStopTimerRef.current = null;
    }
  }

  function clearDismissTimer() {
    if (dismissTimerRef.current !== null) {
      window.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
  }

  function clearSuppressTimer() {
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
    }
  }

  function clearAllTimers() {
    clearHoldTimer();
    clearAutoStopTimer();
    clearDismissTimer();
    clearSuppressTimer();
  }

  function notifyRecording(next: boolean) {
    if (recordingNotifiedRef.current === next) {
      return;
    }
    recordingNotifiedRef.current = next;
    try {
      onRecordingChangeRef.current?.(next);
    } catch {
      // 集成方回调异常不应破坏问一问状态机。
    }
  }

  function cancelInFlight() {
    requestIdRef.current += 1;
    const controller = abortRef.current;
    abortRef.current = null;
    controller?.abort();
    const recorder = recorderRef.current;
    recorderRef.current = null;
    recorderReadyRef.current = false;
    releaseRequestedRef.current = false;
    clearAutoStopTimer();
    recorder?.cancel();
    notifyRecording(false);
  }

  function stopPointerGesture() {
    const gesture = pointerGestureRef.current;
    if (gesture?.timer !== null && gesture?.timer !== undefined) {
      window.clearTimeout(gesture.timer);
      gesture.timer = null;
    }
    pointerGestureRef.current = null;
    pointerCleanupRef.current?.();
    pointerCleanupRef.current = null;
    setNavigationAskGesturePending(false);
  }

  function markUsed() {
    if (usedRef.current) {
      return;
    }
    usedRef.current = true;
    setUsed(true);
  }

  function teardown() {
    clearAllTimers();
    stopPointerGesture();
    pressActiveRef.current = false;
    pressSourceRef.current = null;
    longPressStartedRef.current = false;
    suppressClickRef.current = false;
    cancelInFlight();
  }

  /** 关闭浮层并中止一切在途操作；×、Esc、重算/到达/切换模式、设置关闭时调用。 */
  function cancelAll() {
    // 长按中途被取消（如按 Esc/上下文切换）时，手指抬起后浏览器仍可能补一个 click；
    // 短暂拦截它，避免误触地图标记/按钮。
    // 注意：短按/点击不进入这里，也不会弹提示或拦截 click。
    const hadActivePress =
      pressActiveRef.current || longPressStartedRef.current || Boolean(pointerGestureRef.current);
    teardown();
    if (hadActivePress) {
      armClickSuppression(800);
    }
    setState(idleState);
  }

  function scheduleDismiss(durationMs: number) {
    clearDismissTimer();
    dismissTimerRef.current = window.setTimeout(() => {
      dismissTimerRef.current = null;
      actionsRef.current.cancelAll();
    }, durationMs);
  }

  function extendAnswerDismiss(durationMs: number = navigationAskAnswerAutoDismissMs) {
    if (stateRef.current.status !== 'answer') {
      return;
    }
    scheduleDismiss(Math.max(2_000, durationMs));
  }

  // ---- 展示状态 -------------------------------------------------------------

  function showReminder() {
    if (!availableRef.current || stateRef.current.status !== 'idle') {
      return;
    }
    cancelInFlight();
    clearDismissTimer();
    clearHoldTimer();
    pressActiveRef.current = false;
    pressSourceRef.current = null;
    longPressStartedRef.current = false;
    setState({
      status: 'hint',
      question: '',
      answer: '',
      answerSource: null,
      error: '',
      actions: [],
    });
    scheduleDismiss(navigationAskReminderDurationMs);
  }

  function showAnswer(question: string, text: string, source: 'local' | 'model') {
    clearDismissTimer();
    setState({
      status: 'answer',
      question,
      answer: text,
      answerSource: source,
      error: '',
      actions: [],
    });
    scheduleDismiss(navigationAskAnswerAutoDismissMs);
    try {
      onAnswerRef.current?.({ text, question, source });
    } catch {
      // 播报集成异常不应影响回答展示。
    }
  }

  function showFailure(code: NavigationAskFailureCode, question: string) {
    const failure = buildNavigationAskFailure(
      code,
      question,
      tRef.current,
      onOpenFullAskRef.current,
    );
    clearDismissTimer();
    setState({
      status: 'error',
      question,
      answer: '',
      answerSource: null,
      error: failure.message,
      actions: failure.actions,
    });
    scheduleDismiss(navigationAskErrorAutoDismissMs);
  }

  // ---- 录音 / 转写 / 模型请求 ------------------------------------------------

  async function beginRecording() {
    if (!availableRef.current) {
      notifyRecording(false);
      return;
    }
    // 本次导航会话内已操作过问一问：停止后续手势提醒（下次导航重新开始）。
    markUsed();
    // 再次长按直接替换：中止上一轮转写/模型请求，清掉旧回答与自动消失计时。
    cancelInFlight();
    clearDismissTimer();
    clearHoldTimer();
    setState({
      status: 'requesting',
      question: '',
      answer: '',
      answerSource: null,
      error: '',
      actions: [],
    });
    notifyRecording(true);

    const recorder = new AssistantVoiceRecorder();
    recorderRef.current = recorder;
    recorderReadyRef.current = false;
    releaseRequestedRef.current = false;

    try {
      await recorder.start();
    } catch (error) {
      if (recorderRef.current !== recorder) {
        recorder.cancel();
        return;
      }
      recorderRef.current = null;
      recorderReadyRef.current = false;
      notifyRecording(false);
      showFailure(mapNavigationAskVoiceError(error), '');
      return;
    }

    if (recorderRef.current !== recorder) {
      recorder.cancel();
      return;
    }
    // 首次授权/启动期间用户已经松手或手势被取消：本次不录，提示太短。
    if (releaseRequestedRef.current || !pressActiveRef.current) {
      recorderRef.current = null;
      recorderReadyRef.current = false;
      releaseRequestedRef.current = false;
      recorder.cancel();
      notifyRecording(false);
      showFailure('too_short', '');
      return;
    }

    recorderReadyRef.current = true;
    setState({
      status: 'listening',
      question: '',
      answer: '',
      answerSource: null,
      error: '',
      actions: [],
    });
    clearAutoStopTimer();
    autoStopTimerRef.current = window.setTimeout(() => {
      autoStopTimerRef.current = null;
      actionsRef.current.finishRecording();
    }, assistantVoiceMaximumDurationMs);
  }

  function finishRecording() {
    clearAutoStopTimer();
    clearHoldTimer();
    const recorder = recorderRef.current;
    if (!recorder) {
      if (pressActiveRef.current || stateRef.current.status === 'requesting') {
        releaseRequestedRef.current = true;
      }
      return;
    }
    if (!recorderReadyRef.current) {
      releaseRequestedRef.current = true;
      return;
    }

    recorderRef.current = null;
    recorderReadyRef.current = false;
    releaseRequestedRef.current = false;
    pressActiveRef.current = false;
    pressSourceRef.current = null;

    if (isNavigationAskRecordingTooShort(recorder.elapsedMs)) {
      recorder.cancel();
      notifyRecording(false);
      showFailure('too_short', '');
      return;
    }

    const audio = recorder.stop();
    notifyRecording(false);
    if (!audio) {
      showFailure('empty', '');
      return;
    }
    void startTranscription(audio);
  }

  async function startTranscription(audio: Blob) {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    const controller = new AbortController();
    abortRef.current = controller;
    setState({
      status: 'transcribing',
      question: '',
      answer: '',
      answerSource: null,
      error: '',
      actions: [],
    });

    try {
      const visitor = await readAssistantConfig().catch(() => null);
      if (controller.signal.aborted || requestId !== requestIdRef.current) {
        return;
      }
      const voiceConfig = resolveNavigationAskVoiceConfig(visitor);
      const result = await transcribeAssistantVoice(audio, {
        apiKey: voiceConfig?.apiKey,
        providerId: voiceConfig?.providerId,
        signal: controller.signal,
      });
      if (controller.signal.aborted || requestId !== requestIdRef.current) {
        return;
      }
      const question = normalizeNavigationAskQuestion(result.text);
      if (!question) {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        showFailure('empty', '');
        return;
      }

      // 用最新快照回答（转写期间位置/进度可能已更新）。
      const snapshotNow = snapshotGetterRef.current();
      const local = answerNavigationAskLocally(question, snapshotNow, { t: tRef.current });
      if (local.matched) {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        const maxChars = resolveNavigationAskAnswerMaxChars(localeRef.current);
        showAnswer(question, extractNavigationAskSentence(local.text, maxChars), 'local');
        return;
      }

      setState({
        status: 'thinking',
        question,
        answer: '',
        answerSource: null,
        error: '',
        actions: [],
      });
      await requestModelAnswer(question, snapshotNow, controller, requestId);
    } catch (error) {
      if (controller.signal.aborted || requestId !== requestIdRef.current) {
        return;
      }
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      showFailure(mapNavigationAskVoiceError(error), '');
    }
  }

  async function requestModelAnswer(
    question: string,
    snapshotNow: NavigationAskSnapshot,
    controller: AbortController,
    requestId: number,
  ) {
    const release = () => {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    };
    const stale = () => controller.signal.aborted || requestId !== requestIdRef.current;

    try {
      const runtime = await resolveNavigationAskRuntime();
      if (stale()) {
        return;
      }
      if (!runtime) {
        release();
        showFailure('model_key_missing', question);
        return;
      }

      const page = buildNavigationAskPageContext(snapshotNow, { t: tRef.current });
      const request = buildNavigationAskChatRequest({
        runtime,
        locale: localeRef.current,
        question,
        page,
      });

      let response: Response;
      try {
        response = await fetch(request.url, {
          method: 'POST',
          headers: request.headers,
          body: JSON.stringify(request.body),
          cache: 'no-store',
          signal: controller.signal,
        });
      } catch (error) {
        if (stale()) {
          return;
        }
        release();
        showFailure(mapNavigationAskChatException(error), question);
        return;
      }

      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: { code?: unknown; message?: unknown };
        } | null;
        if (stale()) {
          return;
        }
        release();
        const code = typeof payload?.error?.code === 'string' ? payload.error.code : undefined;
        showFailure(mapNavigationAskChatHttpError(response.status, code), question);
        return;
      }

      const maxChars = resolveNavigationAskAnswerMaxChars(localeRef.current);
      let earlyAnswerShown = false;
      let earlyAnswerAllowed = false;
      let result: Awaited<ReturnType<typeof consumeNavigationAskStream>>;
      try {
        result = await consumeNavigationAskStream(response, {
          onMeta: (meta) => {
            if (meta.earlyAnswer) {
              earlyAnswerAllowed = true;
            }
          },
          onDelta: (_delta, accumulated) => {
            if (!earlyAnswerAllowed || earlyAnswerShown || stale()) {
              return;
            }
            // 第一句已完整：立刻展示并开始播报，不等待模型继续输出后续句子。
            const complete = extractNavigationAskCompletedSentence(accumulated, maxChars);
            if (!complete) {
              return;
            }
            earlyAnswerShown = true;
            if (abortRef.current === controller) {
              abortRef.current = null;
            }
            showAnswer(question, complete, 'model');
            // 回答只需要第一句；主动结束流，避免模型继续生成无用内容、拖慢 TTS。
            controller.abort();
          },
        });
      } catch (error) {
        if (earlyAnswerShown || stale()) {
          return;
        }
        release();
        showFailure(mapNavigationAskChatException(error), question);
        return;
      }
      if (earlyAnswerShown || stale()) {
        return;
      }
      release();
      if (result.error) {
        showFailure(mapNavigationAskStreamError(result.error.code), question);
        return;
      }

      const answer = extractNavigationAskSentence(result.text, maxChars);
      if (!answer) {
        showFailure('answer_empty', question);
        return;
      }
      showAnswer(question, answer, 'model');
    } catch {
      if (stale()) {
        return;
      }
      release();
      showFailure('failed', question);
    }
  }

  // ---- 长按/短按手势 --------------------------------------------------------

  function armClickSuppression(expiryMs?: number) {
    suppressClickRef.current = true;
    clearSuppressTimer();
    if (typeof expiryMs === 'number') {
      suppressTimerRef.current = window.setTimeout(() => {
        suppressTimerRef.current = null;
        suppressClickRef.current = false;
      }, expiryMs);
    }
  }

  function clearClickSuppression() {
    clearSuppressTimer();
    suppressClickRef.current = false;
  }

  function endPress(source: 'pointer' | 'keyboard', cancelled: boolean) {
    clearHoldTimer();
    if (!pressActiveRef.current || pressSourceRef.current !== source) {
      return;
    }
    pressActiveRef.current = false;
    pressSourceRef.current = null;
    const outcome = decideNavigationAskRelease({
      longPressStarted: longPressStartedRef.current,
      cancelled,
    });
    longPressStartedRef.current = false;
    if (outcome === 'finish') {
      actionsRef.current.finishRecording();
    } else if (outcome === 'cancel') {
      actionsRef.current.cancelAll();
    }
    // 'ignore'：短按/点击，不录音、不提示，保持地图/控件原行为。
  }

  function beginShiftRecording() {
    if (
      !availableRef.current ||
      interactionsDisabledRef.current ||
      pressActiveRef.current ||
      pointerGestureRef.current
    ) {
      return;
    }
    clearHoldTimer();
    clearClickSuppression();
    try {
      onInteractionStartRef.current?.();
    } catch {
      // 预热失败不影响手势。
    }
    try {
      window.dispatchEvent(new Event(navigationAskGestureStartEventName));
    } catch {
      // 事件派发失败不影响录音。
    }
    pressActiveRef.current = true;
    pressSourceRef.current = 'keyboard';
    longPressStartedRef.current = true;
    void beginRecording();
  }

  function finishShiftRecording() {
    if (pressSourceRef.current !== 'keyboard' || !pressActiveRef.current) {
      return;
    }
    endPress('keyboard', false);
  }

  function cancelShiftRecording() {
    if (
      pressSourceRef.current === 'keyboard' &&
      (pressActiveRef.current || longPressStartedRef.current)
    ) {
      actionsRef.current.cancelAll();
    }
  }

  // 任意位置长按：命中非交互区域后计时；移动超过阈值视为拖动/滑动并让地图继续处理；
  // 短按不拦截，地图点击/按钮点击保持原行为；成立后拦截后续拖动与合成 click。
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return undefined;
    }

    const cleanupListeners = () => {
      window.removeEventListener('pointermove', handleMove, true);
      window.removeEventListener('pointerup', handleUp, true);
      window.removeEventListener('pointercancel', handleCancel, true);
      window.removeEventListener('contextmenu', handleContextMenu, true);
      window.removeEventListener('selectstart', handleSelectStart, true);
      window.removeEventListener('blur', handleWindowBlur);
    };

    const handleMove = (event: PointerEvent) => {
      const gesture = pointerGestureRef.current;
      if (!gesture) {
        return;
      }
      if (gesture.started) {
        // 长按已成立：录音期间不让地图跟着拖拽/旋转。
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.pointerId !== gesture.pointerId) {
        return;
      }
      const moved = Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY);
      if (moved > navigationAskLongPressMoveTolerancePx) {
        // 拖动/滑动：只取消长按候选，不拦截事件，地图手势照常继续。
        stopPointerGesture();
      }
    };

    const handleUp = (event: PointerEvent) => {
      const gesture = pointerGestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) {
        return;
      }
      if (!gesture.started) {
        // 短按/点击：不进入问一问，也不拦截随后的 click。
        stopPointerGesture();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      stopPointerGesture();
      armClickSuppression(350);
      endPress('pointer', false);
    };

    const handleCancel = (event: PointerEvent) => {
      const gesture = pointerGestureRef.current;
      if (!gesture) {
        return;
      }
      if (event.pointerId !== gesture.pointerId && !gesture.started) {
        return;
      }
      const started = gesture.started || pressActiveRef.current;
      stopPointerGesture();
      if (started) {
        armClickSuppression(350);
        endPress('pointer', true);
      }
    };

    const handleContextMenu = (event: Event) => {
      if (!pointerGestureRef.current) {
        return;
      }
      // 长按候选/录音期间抑制浏览器右键与触屏长按菜单。
      event.preventDefault();
      event.stopPropagation();
    };

    const handleSelectStart = (event: Event) => {
      if (!pointerGestureRef.current) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    };

    const handleWindowBlur = () => {
      if (!pointerGestureRef.current) {
        return;
      }
      const started = pointerGestureRef.current.started || pressActiveRef.current;
      stopPointerGesture();
      if (started) {
        armClickSuppression(350);
        endPress('pointer', true);
      }
    };

    const beginPointerGesture = (event: PointerEvent) => {
      if (!availableRef.current || interactionsDisabledRef.current) {
        return;
      }
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
      }
      if (!event.isPrimary) {
        // 双指缩放/多点操作：取消未成立的长按候选，但让地图原手势继续。
        if (pointerGestureRef.current && !pointerGestureRef.current.started) {
          stopPointerGesture();
        }
        return;
      }
      if (pointerGestureRef.current || pressActiveRef.current) {
        if (pointerGestureRef.current && !pointerGestureRef.current.started) {
          stopPointerGesture();
        }
        return;
      }
      if (isNavigationAskLongPressBlockedTarget(event.target)) {
        return;
      }
      // 在 pointerdown 用户手势内预热音频，避免 600ms 后才开始录音的提示音被自动播放策略拦住。
      try {
        onInteractionStartRef.current?.();
      } catch {
        // 预热失败不影响手势。
      }
      // 通知地图：长按候选进行中，触屏 500ms POI 长按先让位给问一问手势。
      setNavigationAskGesturePending(true);

      const gesture = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        timer: null as number | null,
        started: false,
      };
      pointerGestureRef.current = gesture;

      // 先挂监听：浏览器在 600ms 前就可能触发 contextmenu，需要及时抑制。
      window.addEventListener('pointermove', handleMove, { capture: true, passive: false });
      window.addEventListener('pointerup', handleUp, true);
      window.addEventListener('pointercancel', handleCancel, true);
      window.addEventListener('contextmenu', handleContextMenu, true);
      window.addEventListener('selectstart', handleSelectStart, true);
      window.addEventListener('blur', handleWindowBlur);
      pointerCleanupRef.current = cleanupListeners;

      gesture.timer = window.setTimeout(() => {
        gesture.timer = null;
        if (
          pointerGestureRef.current !== gesture ||
          !availableRef.current ||
          interactionsDisabledRef.current
        ) {
          return;
        }
        gesture.started = true;
        longPressStartedRef.current = true;
        pressActiveRef.current = true;
        pressSourceRef.current = 'pointer';
        armClickSuppression();
        // 让地图立刻结束这次拖拽并释放指针捕获；否则地图 dragging 会残留，
        // 松手后鼠标移动会在没有按键时继续拖动地图（虚空拖动）。
        try {
          window.dispatchEvent(new Event(navigationAskGestureStartEventName));
        } catch {
          // 事件派发失败不影响录音。
        }
        actionsRef.current.beginRecording();
      }, holdDurationRef.current);
    };

    document.addEventListener('pointerdown', beginPointerGesture, true);
    return () => {
      document.removeEventListener('pointerdown', beginPointerGesture, true);
      stopPointerGesture();
    };
    // 手势监听只挂一次；可用性、暂停态与录音动作都通过 ref 读取最新值。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 双击 Shift 并按住：保留全局面板的快捷键语义，在导航页直接驱动问一问录音。
  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const shortcut = new ShiftVoiceShortcut({
      getContext: () => ({
        // 导航页没有可打开的常驻面板：只响应“双击第二下按住”。
        panelActive: false,
        editableFocus: isNavigationAskEditableElement(document.activeElement),
        disabled: !availableRef.current || interactionsDisabledRef.current,
      }),
      isVoiceBusy: () => pressActiveRef.current,
      onStart: () => actionsRef.current.beginShiftRecording(),
      onStop: () => actionsRef.current.finishShiftRecording(),
      onCancel: () => actionsRef.current.cancelShiftRecording(),
      onOpenPanel: () => undefined,
    });
    shortcutRef.current = shortcut;
    const handleKeyDown = (event: KeyboardEvent) => shortcut.handleKeyDown(event);
    const handleKeyUp = (event: KeyboardEvent) => shortcut.handleKeyUp(event);
    const handleBlur = () => shortcut.reset({ cancelVoice: true });
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
      // 卸载时不再回调 onCancel（避免卸载后 setState）；麦克风与请求由卸载清理统一处理。
      shortcut.reset({ cancelVoice: false });
      if (shortcutRef.current === shortcut) {
        shortcutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!options.interactionsDisabled) {
      return;
    }
    // 打开步骤/更多弹层时，取消仍在进行的长按候选与 Shift 手势；
    // 已开始的录音交给 cancelAll 释放麦克风与恢复播报。
    const recordingActive = pressActiveRef.current || longPressStartedRef.current;
    stopPointerGesture();
    shortcutRef.current?.reset({ cancelVoice: true });
    if (recordingActive) {
      actionsRef.current.cancelAll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.interactionsDisabled]);

  // 长按后浏览器仍会补一个 click：在捕获阶段吃掉它，避免误触地图标记或按钮。
  useEffect(() => {
    if (typeof document === 'undefined') {
      return undefined;
    }
    const handleClickCapture = (event: MouseEvent) => {
      if (!suppressClickRef.current) {
        return;
      }
      clearClickSuppression();
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('click', handleClickCapture, true);
    return () => document.removeEventListener('click', handleClickCapture, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 副作用：设置门控、上下文变化、Esc、卸载 ---------------------------------

  // 每次渲染把最新闭包登记给计时器/事件使用。
  actionsRef.current = {
    cancelAll,
    teardown,
    beginRecording: () => {
      void beginRecording();
    },
    finishRecording,
    showReminder,
    beginShiftRecording,
    finishShiftRecording,
    cancelShiftRecording,
  };

  useEffect(() => {
    const sync = () => {
      const preference = readAssistantEntryPreference();
      const next = preference.enabled && preference.allPages && !detectEmbeddedContext().embedded;
      if (availableRef.current !== next) {
        availableRef.current = next;
        setAvailable(next);
      }
      if (!next) {
        actionsRef.current.cancelAll();
        shortcutRef.current?.reset({ cancelVoice: true });
      }
    };
    sync();
    const unsubscribePreference = subscribeAssistantEntryPreferenceChanged(sync);
    const unsubscribeEmbedded = subscribeEmbeddedContextChanged(sync);
    return () => {
      unsubscribePreference();
      unsubscribeEmbedded();
    };
  }, []);

  useEffect(() => {
    if (lastContextKeyRef.current === contextKey) {
      return;
    }
    lastContextKeyRef.current = contextKey;
    // 重算/到达/切换模式/换路线：旧回答与在途请求立即作废，关闭浮层并恢复导航播报。
    actionsRef.current.cancelAll();
  }, [contextKey]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      const active =
        stateRef.current.status !== 'idle' ||
        pressActiveRef.current ||
        holdTimerRef.current !== null ||
        pointerGestureRef.current !== null;
      if (!active) {
        return;
      }
      // 导航页还有步骤/更多弹层：Esc 优先关闭问一问浮层/取消录音。
      event.preventDefault();
      event.stopPropagation();
      actionsRef.current.cancelAll();
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => window.removeEventListener('keydown', handleEscape, true);
  }, []);

  useEffect(() => {
    return () => {
      // 卸载时释放麦克风、中止请求并解除播报抑制，但不触发卸载后的 setState。
      actionsRef.current.teardown();
    };
  }, []);

  const recording = state.status === 'requesting' || state.status === 'listening';
  const overlayVisible = state.status !== 'idle';

  return {
    available,
    overlayVisible,
    status: state.status,
    question: state.question,
    answer: state.answer,
    answerSource: state.answerSource,
    error: state.error,
    actions: state.actions,
    recording,
    used,
    showReminder,
    extendAnswerDismiss,
    dismiss: cancelAll,
    cancel: cancelAll,
  };
}
