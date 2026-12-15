/** 地图浮窗拖动时的最小留白（CSS 像素）。 */
export const mapOverlayDragInset = 8;

/**
 * 顶部会覆盖地图视口的固定/吸顶栏。
 * 地图页的 `.app-shell > .topbar` 是 fixed，地图视口从屏幕顶部开始，
 * 浮窗一旦被拖到顶栏下面就会被遮住，指针也落在顶栏上，之后很难再拖出来。
 */
const topOverlaySelectors = ['.app-shell > .topbar', '.secondary-topbar'] as const;

/**
 * 浮窗可拖动到的最高位置（相对 offsetParent 顶部的像素）。
 * 返回的是 `top` 值而不是屏幕坐标；没有顶部覆盖物时退回最小留白。
 */
export function resolveMapOverlayTopBoundary(
  parent: HTMLElement | null,
  inset: number = mapOverlayDragInset,
): number {
  if (!parent) {
    return inset;
  }

  const parentRect = parent.getBoundingClientRect();
  let boundary = inset;

  for (const selector of topOverlaySelectors) {
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') {
        continue;
      }
      const rect = element.getBoundingClientRect();
      // 只处理真正与浮窗父容器重叠的顶栏；嵌入页或顶栏在文档流里时让位给原有逻辑。
      if (rect.height <= 0 || rect.bottom <= parentRect.top) {
        continue;
      }
      boundary = Math.max(boundary, rect.bottom - parentRect.top + inset);
    }
  }

  return boundary;
}
