/**
 * 导航问一问的状态提示音（Web Audio 短音，独立于导航语音播报与 TTS）。
 *
 * - start：开始录音/聆听（两音上行）；
 * - stop：松手结束、进入转写（两音下行）；
 * - answer：回答就绪（高音钟声，与导航近播报的 C5 钟声区分）；
 * - error：失败/未登录/太短等（低音下行）；
 * - reminder：手势提醒出现（柔和上行）。
 *
 * 所有音都很短（≤ 0.3s）、峰值较低，避免压住回答/提醒语音。
 * 这里只定义音符与状态映射，实际振荡器调度在 stage 的 Web Audio 助手完成，便于测试。
 */
export type NavigationAskCueKind = 'start' | 'stop' | 'answer' | 'error' | 'reminder';

export type NavigationAskCueStatus =
  'idle' | 'requesting' | 'listening' | 'transcribing' | 'thinking' | 'answer' | 'error' | 'hint';

export interface NavigationAskCueTone {
  frequency: number;
  /** 相对本组提示音起点的偏移（毫秒）。 */
  offsetMs: number;
  durationMs: number;
  /** 增益峰值（0–1）；低音量、短衰减。 */
  peak: number;
  type?: OscillatorType;
}

export const navigationAskCues: Record<NavigationAskCueKind, readonly NavigationAskCueTone[]> = {
  start: [
    { frequency: 659.25, offsetMs: 0, durationMs: 80, peak: 0.11 },
    { frequency: 880, offsetMs: 70, durationMs: 120, peak: 0.12 },
  ],
  stop: [
    { frequency: 880, offsetMs: 0, durationMs: 70, peak: 0.085 },
    { frequency: 659.25, offsetMs: 60, durationMs: 110, peak: 0.075 },
  ],
  answer: [
    { frequency: 1174.66, offsetMs: 0, durationMs: 160, peak: 0.1 },
    { frequency: 1760, offsetMs: 0, durationMs: 80, peak: 0.035 },
  ],
  error: [
    { frequency: 392, offsetMs: 0, durationMs: 120, peak: 0.095 },
    { frequency: 329.63, offsetMs: 110, durationMs: 160, peak: 0.085 },
  ],
  reminder: [
    { frequency: 783.99, offsetMs: 0, durationMs: 110, peak: 0.085 },
    { frequency: 1046.5, offsetMs: 100, durationMs: 140, peak: 0.09 },
  ],
};

/**
 * 根据问一问状态变化选择提示音：
 * - 真正开始聆听（requesting → listening）才响“开始录音”音，避免麦克风授权弹窗时误提示；
 * - 进入转写（松手/自动停止且录音有效）响结束音；
 * - 回答就绪、错误、手势提醒分别响对应提示音；
 * - 请求麦克风、转写中、思考中、自动消失等其余变化不额外响铃。
 */
export function resolveNavigationAskCueKind(
  previous: NavigationAskCueStatus | null | undefined,
  next: NavigationAskCueStatus,
): NavigationAskCueKind | null {
  if (!previous || previous === next) {
    return null;
  }
  if (next === 'listening') {
    return 'start';
  }
  if (next === 'transcribing') {
    return 'stop';
  }
  if (next === 'answer') {
    return 'answer';
  }
  if (next === 'error') {
    return 'error';
  }
  if (next === 'hint') {
    return 'reminder';
  }
  return null;
}
