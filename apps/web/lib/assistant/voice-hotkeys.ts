/**
 * 问一问语音输入的两条 Shift 触发手势：
 *
 * 1. 面板触发：问一问界面已打开、输入框未聚焦时，按住 Shift 1000ms，期间没有按其他键；
 * 2. 全局触发：任意页面双击 Shift，第二下按住 1000ms，期间没有按其他键。
 *
 * 只按 Shift 不产生字符，所以“长按 Shift”不会影响输入法；一旦按下任何其他键就
 * 取消手势，避免用户按住 Shift 打大写、按快捷键时误录音。
 *
 * 这里只做状态机，不碰 React / 浏览器 API，方便校验脚本用假时钟覆盖边界。
 */
export type ShiftVoiceShortcutSource = 'panel' | 'global';

export interface ShiftVoiceShortcutContext {
  /** 问一问浮层或 /ask 页面当前处于打开状态。 */
  panelActive: boolean;
  /** 焦点在 input / textarea / contentEditable 里。 */
  editableFocus: boolean;
  /** 问一问入口被关闭，或当前页面不允许打开问一问。 */
  disabled: boolean;
}

export interface ShiftVoiceShortcutKeyEvent {
  key: string;
  repeat?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export interface ShiftVoiceShortcutOptions {
  getContext: () => ShiftVoiceShortcutContext;
  /** 已经开始录音/识别时不再重复触发。 */
  isVoiceBusy: () => boolean;
  onStart: (source: ShiftVoiceShortcutSource) => void;
  /** 手势触发后松开 Shift，结束录音并开始识别。 */
  onStop: () => void;
  /** 录音期间按下其他键、窗口失焦等，丢弃本次录音。 */
  onCancel: () => void;
  /** 普通双击 Shift（没有按住 1 秒）的既有行为：打开问一问。 */
  onOpenPanel: () => void;
  holdDurationMs?: number;
  doubleTapWindowMs?: number;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => unknown;
  cancelSchedule?: (handle: unknown) => void;
}

type ScheduleHandle = unknown;

const defaultHoldDurationMs = 1_000;
const defaultDoubleTapWindowMs = 400;

export class ShiftVoiceShortcut {
  private readonly options: ShiftVoiceShortcutOptions;
  private readonly holdDurationMs: number;
  private readonly doubleTapWindowMs: number;
  private readonly now: () => number;
  private readonly schedule: (callback: () => void, delayMs: number) => ScheduleHandle;
  private readonly cancelSchedule: (handle: ScheduleHandle) => void;

  private holdTimer: ScheduleHandle | null = null;
  private shiftHeld = false;
  private cleanPress = false;
  private secondTap = false;
  private startedVoice = false;
  private lastShiftUpAt: number | null = null;

  constructor(options: ShiftVoiceShortcutOptions) {
    this.options = options;
    this.holdDurationMs = options.holdDurationMs ?? defaultHoldDurationMs;
    this.doubleTapWindowMs = options.doubleTapWindowMs ?? defaultDoubleTapWindowMs;
    this.now = options.now ?? (() => Date.now());
    this.schedule =
      options.schedule ??
      ((callback, delayMs) => {
        if (typeof window !== 'undefined') {
          return window.setTimeout(callback, delayMs);
        }
        return setTimeout(callback, delayMs);
      });
    this.cancelSchedule =
      options.cancelSchedule ??
      ((handle) => {
        if (typeof window !== 'undefined') {
          window.clearTimeout(handle as number);
          return;
        }
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      });
  }

  handleKeyDown(event: ShiftVoiceShortcutKeyEvent): void {
    if (event.key === 'Shift') {
      if (event.repeat) {
        return;
      }
      this.beginShiftPress(event);
      return;
    }

    // 其他按键一旦按下，本次 Shift 手势就不再是“只按住 Shift”，直接作废。
    this.cancelGesture();
    this.lastShiftUpAt = null;
  }

  handleKeyUp(event: ShiftVoiceShortcutKeyEvent): void {
    if (event.key !== 'Shift') {
      return;
    }
    this.endShiftPress();
  }

  /** 面板关闭、窗口失焦或入口被关闭时清空手势；正在录音时交给 onCancel。 */
  reset(options: { cancelVoice?: boolean } = {}): void {
    this.clearHoldTimer();
    this.shiftHeld = false;
    this.cleanPress = false;
    this.secondTap = false;
    this.lastShiftUpAt = null;
    if (this.startedVoice) {
      this.startedVoice = false;
      if (options.cancelVoice !== false) {
        this.options.onCancel();
      }
    }
  }

  dispose(): void {
    this.reset({ cancelVoice: true });
  }

  private beginShiftPress(event: ShiftVoiceShortcutKeyEvent): void {
    this.clearHoldTimer();
    this.shiftHeld = true;
    this.startedVoice = false;
    this.secondTap = false;

    const context = this.options.getContext();
    const otherModifier = Boolean(event.altKey || event.ctrlKey || event.metaKey);
    // 面板内的单次长按要求输入框未聚焦；全局双击按住不限制焦点，但同样不允许组合键。
    const trackable = !context.disabled && !otherModifier;
    this.cleanPress = trackable;
    if (!trackable) {
      this.lastShiftUpAt = null;
      return;
    }

    const pressedAt = this.now();
    this.secondTap =
      this.lastShiftUpAt !== null && pressedAt - this.lastShiftUpAt <= this.doubleTapWindowMs;

    const source: ShiftVoiceShortcutSource | null = this.secondTap
      ? 'global'
      : !context.editableFocus && context.panelActive
        ? 'panel'
        : null;
    if (!source) {
      return;
    }

    this.holdTimer = this.schedule(() => {
      this.holdTimer = null;
      if (!this.shiftHeld || !this.cleanPress || this.startedVoice) {
        return;
      }
      if (this.options.getContext().disabled || this.options.isVoiceBusy()) {
        return;
      }
      this.startedVoice = true;
      this.secondTap = false;
      this.options.onStart(source);
    }, this.holdDurationMs);
  }

  private endShiftPress(): void {
    this.shiftHeld = false;
    this.clearHoldTimer();

    const context = this.options.getContext();
    const wasStarted = this.startedVoice;
    const wasClean = this.cleanPress;
    const wasSecondTap = this.secondTap;

    this.startedVoice = false;
    this.cleanPress = false;
    this.secondTap = false;

    if (wasStarted) {
      this.lastShiftUpAt = null;
      this.options.onStop();
      return;
    }

    if (!wasClean || context.disabled) {
      this.lastShiftUpAt = null;
      return;
    }

    if (wasSecondTap) {
      // 双击后没有按住：保持既有的“双击 Shift 打开问一问”行为。
      this.lastShiftUpAt = null;
      if (!context.editableFocus) {
        this.options.onOpenPanel();
      }
      return;
    }

    this.lastShiftUpAt = this.now();
  }

  private cancelGesture(): void {
    this.clearHoldTimer();
    this.shiftHeld = false;
    this.cleanPress = false;
    this.secondTap = false;
    if (this.startedVoice) {
      this.startedVoice = false;
      this.options.onCancel();
    }
  }

  private clearHoldTimer(): void {
    if (this.holdTimer !== null) {
      this.cancelSchedule(this.holdTimer);
      this.holdTimer = null;
    }
  }
}
