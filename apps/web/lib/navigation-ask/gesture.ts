/**
 * 导航页「长按屏幕任意位置问一问」的目标判定。
 *
 * 只拦截真正的交互控件与已打开的弹层区域；地图画布、指令卡空白、概览/准备/
 * 到达面板的非控件区域，以及问一问浮层自身的文字区域仍可长按（可用于替换当前
 * 回答/提醒）。这样短按、拖动、滑动、点击仍按原行为工作，长按只由本手势接管。
 */
/**
 * 长按候选/录音期间通知地图：候选阶段只用于让地图跳过触屏 500ms POI 长按；
 * 真正开始问一问录音时派发 start 事件，让地图立刻结束当前拖拽、释放指针捕获，
 * 避免松手后地图仍保留 dragging=true 造成“虚空拖动”。
 */
export const navigationAskGestureStartEventName = 'yct:navigation-ask-gesture-start';

let gesturePending = false;

export function setNavigationAskGesturePending(pending: boolean): void {
  gesturePending = pending;
}

export function isNavigationAskGesturePending(): boolean {
  return gesturePending;
}

export const navigationAskLongPressIgnoreSelector = [
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'option',
  'label',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="slider"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="textbox"]',
  '[role="menuitem"]',
  '[contenteditable="true"]',
  '[data-navigation-ask-ignore]',
  '.map-navigation-progress-rail',
  '.map-navigation-modal',
].join(', ');

export function isNavigationAskLongPressBlockedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return true;
  }
  return Boolean(target.closest(navigationAskLongPressIgnoreSelector));
}

/** 焦点在输入控件里时（全局面板语义）不把单次按住 Shift 视为问一问。 */
export function isNavigationAskEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  if (target.matches('input, textarea, select')) {
    return true;
  }
  return target instanceof HTMLElement && target.isContentEditable;
}
