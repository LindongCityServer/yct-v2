import type { RoutePlanOption, RoutePlanSortMode } from './types';

/** 换乘时间惩罚：排序时每次换乘附加的分钟数，避免为省几分钟而多换乘一次。 */
export const routeTransferPenaltyMinutes = 8;

/** 绕行比例超过该阈值后才开始计惩罚，正常线路不会被误伤。 */
const routeDetourRatioThreshold = 2.5;

/** 绕行比例每超出阈值 1 倍附加的分钟数。 */
const routeDetourPenaltyMinutesPerRatio = 4;

/**
 * 方案总里程相对起终点直线距离的绕行比例。
 * 起终点重合或缺少坐标时按 1 处理，避免除零。
 */
export function getRouteDetourRatio(option: RoutePlanOption): number {
  const start = option.coordinates[0];
  const end = option.coordinates.at(-1);
  if (!start || !end) {
    return 1;
  }
  const straightDistance = Math.hypot(end[0] - start[0], end[1] - start[1]);
  if (straightDistance <= 0.01) {
    return 1;
  }
  return option.estimatedDistance / straightDistance;
}

function getRouteDetourPenalty(option: RoutePlanOption): number {
  const ratio = option.detourRatio ?? getRouteDetourRatio(option);
  return Math.max(0, ratio - routeDetourRatioThreshold) * routeDetourPenaltyMinutesPerRatio;
}

function getSortableRouteFare(option: RoutePlanOption): number {
  if (!option.fare || option.fare.status === 'unavailable') {
    return Number.POSITIVE_INFINITY;
  }
  return option.fare.totalAmount ?? option.fare.knownSubtotal ?? Number.POSITIVE_INFINITY;
}

/**
 * 统一的主排序分值；数值越小越优。
 * 时间口径把换乘惩罚与过度绕行惩罚一并计入，保证排序与展示口径一致。
 */
export function getRoutePlanScore(
  option: RoutePlanOption,
  mode: RoutePlanSortMode = 'time',
): number {
  switch (mode) {
    case 'arrival':
      return option.arrivalSortMinutes ?? Number.MAX_SAFE_INTEGER;
    case 'walking':
      return option.walkingDistance;
    case 'transfers':
      return option.transferCount;
    case 'fare':
      return getSortableRouteFare(option);
    case 'time':
    default:
      return (
        option.estimatedMinutes +
        option.transferCount * routeTransferPenaltyMinutes +
        getRouteDetourPenalty(option)
      );
  }
}

const tieBreakerReaders: Record<RoutePlanSortMode, Array<(option: RoutePlanOption) => number>> = {
  time: [(option) => option.walkingDistance, (option) => option.transferCount],
  arrival: [(option) => option.estimatedMinutes, (option) => option.walkingDistance],
  walking: [(option) => option.estimatedMinutes, (option) => option.transferCount],
  transfers: [(option) => option.estimatedMinutes, (option) => option.walkingDistance],
  fare: [(option) => option.estimatedMinutes, (option) => option.walkingDistance],
};

export function compareRoutePlanOptions(
  left: RoutePlanOption,
  right: RoutePlanOption,
  mode: RoutePlanSortMode = 'time',
): number {
  const scoreDifference = getRoutePlanScore(left, mode) - getRoutePlanScore(right, mode);
  if (scoreDifference !== 0) {
    return scoreDifference;
  }
  for (const readValue of tieBreakerReaders[mode]) {
    const difference = readValue(left) - readValue(right);
    if (difference !== 0) {
      return difference;
    }
  }
  return (
    left.estimatedDistance - right.estimatedDistance ||
    left.title.localeCompare(right.title, 'zh-CN')
  );
}
