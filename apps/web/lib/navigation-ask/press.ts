import { assistantVoiceMinimumDurationMs } from '../client-assistant-voice';

/** 长按开始录音的判定时长（任意位置长按与双击按住 Shift 的触发手势共用语义）。 */
export const navigationAskHoldDurationMs = 600;

/** 长按候选期间允许的指针位移（px）；超过即视为拖动/滑动/地图平移，不触发问一问。 */
export const navigationAskLongPressMoveTolerancePx = 12;

/** 手势提醒（长按任意位置问一问）自动消失时间；留足阅读与听清时间。 */
export const navigationAskReminderDurationMs = 9_000;

/**
 * 每次导航开始后到手势提醒的等待时间。
 * 提醒只在运行/暂停态触发，准备页与到达页不提示；每次导航只提醒一次。
 */
export const navigationAskReminderFirstDelayMs = 20_000;

/** 回答（本地/模型）自动消失时间。 */
export const navigationAskAnswerAutoDismissMs = 12_000;

/** 错误提示（带兜底链接）自动消失时间；与回答一致，留足点击时间。 */
export const navigationAskErrorAutoDismissMs = 12_000;

export type NavigationAskReleaseOutcome = 'ignore' | 'finish' | 'cancel';

/**
 * 松手/取消时的纯决策：
 * - 取消（pointercancel/Esc/失焦）→ cancel；
 * - 已过长按阈值 → finish（结束录音并转写）；
 * - 未到阈值（短按/点击）→ ignore：不录音、不请求、也不弹提示，保持地图点击原行为。
 */
export function decideNavigationAskRelease(input: {
  longPressStarted: boolean;
  cancelled?: boolean;
}): NavigationAskReleaseOutcome {
  if (input.cancelled) {
    return 'cancel';
  }
  return input.longPressStarted ? 'finish' : 'ignore';
}

/** 与全局面板一致：录音不足 300ms 视为过短，不转写。 */
export function isNavigationAskRecordingTooShort(elapsedMs: number): boolean {
  return !(
    typeof elapsedMs === 'number' &&
    Number.isFinite(elapsedMs) &&
    elapsedMs >= assistantVoiceMinimumDurationMs
  );
}
