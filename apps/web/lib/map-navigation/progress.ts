import type {
  RouteNavigationAction,
  RouteNavigationLeg,
  RouteNavigationPlan,
  RouteNavigationPoint,
} from '../map-route-plan/types';

export interface NavigationLegIndex {
  leg: RouteNavigationLeg;
  legIndex: number;
  startDistance: number;
  endDistance: number;
  startElapsedSeconds: number;
  endElapsedSeconds: number;
}

export interface NavigationActionIndex {
  action: RouteNavigationAction;
  legIndex: number;
  globalDistance: number;
  globalElapsedSeconds: number;
}

export interface NavigationIndex {
  actions: NavigationActionIndex[];
  legs: NavigationLegIndex[];
  totalDistance: number;
  totalElapsedSeconds: number;
}

export interface NavigationView {
  activeLegIndex: number;
  followingAction?: NavigationActionIndex;
  leg: NavigationLegIndex;
  localDistance: number;
  nextAction?: NavigationActionIndex;
  remainingDistance: number;
  remainingElapsedSeconds: number;
  roadLabel?: string;
}

/** 把各子段线和动作点的局部距离/时间展开为整条路线的连续坐标轴。 */
export function buildNavigationIndex(plan: RouteNavigationPlan): NavigationIndex {
  const legs: NavigationLegIndex[] = [];
  const actions: NavigationActionIndex[] = [];
  let startDistance = 0;
  let startElapsedSeconds = 0;

  plan.legs.forEach((leg, legIndex) => {
    const endDistance = startDistance + Math.max(0, leg.distance);
    const durationSeconds = Math.max(0, leg.durationSeconds);
    const endElapsedSeconds = startElapsedSeconds + durationSeconds;
    legs.push({
      endDistance,
      endElapsedSeconds,
      leg,
      legIndex,
      startDistance,
      startElapsedSeconds,
    });
    for (const action of leg.actions) {
      const localDistance = clamp(action.distanceFromLegStart, 0, leg.distance);
      const localElapsed = clamp(action.durationFromLegStartSeconds, 0, durationSeconds);
      actions.push({
        action,
        globalDistance: startDistance + localDistance,
        globalElapsedSeconds: startElapsedSeconds + localElapsed,
        legIndex,
      });
    }
    startDistance = endDistance;
    startElapsedSeconds = endElapsedSeconds;
  });

  return {
    actions,
    legs,
    totalDistance: startDistance,
    totalElapsedSeconds: startElapsedSeconds,
  };
}

export function getNavigationDistanceAtElapsed(
  index: NavigationIndex,
  elapsedSeconds: number,
): number {
  const elapsed = clamp(elapsedSeconds, 0, index.totalElapsedSeconds);
  for (const leg of index.legs) {
    if (elapsed <= leg.endElapsedSeconds || leg.legIndex === index.legs.length - 1) {
      const duration = Math.max(0, leg.endElapsedSeconds - leg.startElapsedSeconds);
      const ratio = duration > 0 ? clamp((elapsed - leg.startElapsedSeconds) / duration, 0, 1) : 1;
      return leg.startDistance + (leg.endDistance - leg.startDistance) * ratio;
    }
  }
  return index.totalDistance;
}

export function getNavigationElapsedAtDistance(index: NavigationIndex, distance: number): number {
  const target = clamp(distance, 0, index.totalDistance);
  for (const leg of index.legs) {
    if (target <= leg.endDistance || leg.legIndex === index.legs.length - 1) {
      const legDistance = Math.max(0, leg.endDistance - leg.startDistance);
      const ratio = legDistance > 0 ? clamp((target - leg.startDistance) / legDistance, 0, 1) : 1;
      return leg.startElapsedSeconds + (leg.endElapsedSeconds - leg.startElapsedSeconds) * ratio;
    }
  }
  return index.totalElapsedSeconds;
}

/**
 * 计算当前子段、下一条动作和当前道路。
 * 到达子段终点后立即切到下一子段，避免在接驳点同时显示上一条“到达”动作。
 */
export function getNavigationView(index: NavigationIndex, distance: number): NavigationView {
  const target = clamp(distance, 0, index.totalDistance);
  let activeLeg = index.legs.at(-1);
  if (activeLeg) {
    for (const leg of index.legs) {
      if (target < leg.endDistance - 0.01) {
        activeLeg = leg;
        break;
      }
    }
  }

  if (!activeLeg) {
    throw new Error('Navigation plan has no legs.');
  }

  const localDistance = clamp(target - activeLeg.startDistance, 0, activeLeg.leg.distance);
  const legActions = index.actions.filter((entry) => entry.legIndex === activeLeg.legIndex);
  const nextIndex = legActions.findIndex(
    (entry) => entry.action.distanceFromLegStart > localDistance + 0.01,
  );
  const nextAction = nextIndex >= 0 ? legActions[nextIndex] : undefined;
  let followingAction = nextIndex >= 0 ? legActions[nextIndex + 1] : undefined;
  if (!followingAction) {
    const nextLeg = index.legs[activeLeg.legIndex + 1];
    if (nextLeg) {
      followingAction = index.actions.find((entry) => entry.legIndex === nextLeg.legIndex);
    }
  }

  let roadLabel = activeLeg.leg.initialRoadLabel;
  for (const entry of legActions) {
    if (entry.action.distanceFromLegStart <= localDistance + 0.01 && entry.action.roadLabel) {
      roadLabel = entry.action.roadLabel;
    }
  }

  return {
    activeLegIndex: activeLeg.legIndex,
    followingAction,
    leg: activeLeg,
    localDistance,
    nextAction,
    remainingDistance: Math.max(0, index.totalDistance - target),
    remainingElapsedSeconds: Math.max(
      0,
      index.totalElapsedSeconds - getNavigationElapsedAtDistance(index, target),
    ),
    roadLabel,
  };
}

export function getNavigationPointAtDistance(
  index: NavigationIndex,
  distance: number,
): RouteNavigationPoint {
  const target = clamp(distance, 0, index.totalDistance);
  const leg = index.legs.find((entry) => target < entry.endDistance - 0.01) ?? index.legs.at(-1);
  const points = leg?.leg.points ?? [];
  if (!leg || points.length === 0) {
    return { x: 0, y: 0, z: 0 };
  }
  if (points.length === 1) {
    return points[0]!;
  }
  let remaining = clamp(target - leg.startDistance, 0, leg.leg.distance);
  for (let pointIndex = 1; pointIndex < points.length; pointIndex += 1) {
    const previous = points[pointIndex - 1]!;
    const current = points[pointIndex]!;
    const segmentDistance = Math.hypot(current.x - previous.x, current.z - previous.z);
    if (remaining <= segmentDistance || pointIndex === points.length - 1) {
      const ratio = segmentDistance > 0 ? clamp(remaining / segmentDistance, 0, 1) : 1;
      return {
        x: previous.x + (current.x - previous.x) * ratio,
        y: previous.y + (current.y - previous.y) * ratio,
        z: previous.z + (current.z - previous.z) * ratio,
      };
    }
    remaining -= segmentDistance;
  }
  return points[points.length - 1]!;
}

/** 当前路线位置的切线方向，返回 0–360 度，供沿路视角与指北针使用。 */
export function getNavigationHeadingAtDistance(index: NavigationIndex, distance: number): number {
  const current = getNavigationPointAtDistance(index, distance);
  const ahead = getNavigationPointAtDistance(index, Math.min(index.totalDistance, distance + 12));
  let dx = ahead.x - current.x;
  let dz = ahead.z - current.z;
  if (Math.hypot(dx, dz) < 0.01) {
    const behind = getNavigationPointAtDistance(index, Math.max(0, distance - 12));
    dx = current.x - behind.x;
    dz = current.z - behind.z;
  }
  if (Math.hypot(dx, dz) < 0.01) {
    return 0;
  }
  return (Math.atan2(-dx, -dz) * 180) / Math.PI;
}

/** 车辆巡航速度相对最高限速的比例。 */
export const TAXI_CRUISE_SPEED_RATIO = 0.9;

/**
 * 车辆（打车）经过路口/转弯时的速度比例（1 = 90% 限速巡航）。
 * 减速区间短、加速区间长，且用匀变速曲线（速度平方随距离线性变化），
 * 所以减速比加速更急；直行通过路口只轻微减速，转弯减速更明显。
 */
const vehicleSlowdownProfiles: Partial<
  Record<RouteNavigationAction['kind'], { after: number; before: number; min: number }>
> = {
  left: { after: 135, before: 44, min: 0.52 },
  right: { after: 135, before: 44, min: 0.52 },
  slight_left: { after: 110, before: 38, min: 0.7 },
  slight_right: { after: 110, before: 38, min: 0.7 },
  straight: { after: 90, before: 30, min: 0.84 },
  // 到达下车点必须减速到 0，不能带着余速结束。
  dropoff: { after: 0, before: 60, min: 0 },
  arrive: { after: 0, before: 60, min: 0 },
};

/** 普通非转弯点路口的轻微减速。 */
const vehicleJunctionSlowdown = { after: 68, before: 26, min: 0.9 };
/** 非转弯点的弯道：比转弯轻，但比普通路口明显。 */
const vehicleBendSlowdown = { after: 90, before: 32, min: 0.72 };

/** 上车起步从 0 开始；若 leg 带有中途改道进入速度则从该速度接续。 */
const TAXI_START_ACCEL_DISTANCE = 150;

function getActiveLeg(index: NavigationIndex, target: number) {
  let activeLeg = index.legs.at(-1);
  for (const leg of index.legs) {
    if (target < leg.endDistance - 0.01) {
      activeLeg = leg;
      break;
    }
  }
  return activeLeg;
}

/** 把动作点/路口/弯道的减速曲线叠加到当前速度比例上：减速短、加速长，取最小比例。 */
function applyVehicleSlowdown(
  ratio: number,
  delta: number,
  profile: { after: number; before: number; min: number },
): number {
  if (delta >= 0) {
    if (delta > profile.before) return ratio;
    // 减速：匀减速，越接近动作点速度越低。
    const progress = 1 - delta / Math.max(0.01, profile.before);
    return Math.min(ratio, Math.sqrt(Math.max(0, 1 - (1 - profile.min ** 2) * progress)));
  }
  const after = -delta;
  if (after > profile.after) return ratio;
  // 加速：从动作点速度缓慢恢复，区间明显长于减速区间。
  const progress = clamp(after / Math.max(0.01, profile.after), 0, 1);
  return Math.min(ratio, Math.sqrt(profile.min ** 2 + (1 - profile.min ** 2) * progress));
}

/**
 * 当前行驶位置的车辆速度比例：上车从 0 缓加速到 1（90% 限速），
 * 转弯/直行/普通路口/弯道分别减速，到达下车点减速到 0；步行段恒为 1。
 */
export function getNavigationVehicleSpeedRatio(index: NavigationIndex, distance: number): number {
  const target = clamp(distance, 0, index.totalDistance);
  const activeLeg = getActiveLeg(index, target);
  if (!activeLeg || activeLeg.leg.mode !== 'taxi') return 1;
  let ratio = 1;
  const legProgress = target - activeLeg.startDistance;
  if (legProgress < TAXI_START_ACCEL_DISTANCE) {
    const u = clamp(legProgress / TAXI_START_ACCEL_DISTANCE, 0, 1);
    // 上车起步没有 initialSpeedKmh，按 0 起步；中途改道可从当前车速接续。
    const cruiseSpeedKmh = (activeLeg.leg.speedLimitKmh ?? 60) * TAXI_CRUISE_SPEED_RATIO;
    const initialRatio = clamp(
      (activeLeg.leg.initialSpeedKmh ?? 0) / Math.max(1, cruiseSpeedKmh),
      0,
      1,
    );
    ratio = Math.min(ratio, Math.sqrt(initialRatio ** 2 + (1 - initialRatio ** 2) * u));
  }
  for (const entry of index.actions) {
    if (entry.legIndex !== activeLeg.legIndex || entry.action.guidanceOnly) continue;
    const profile = vehicleSlowdownProfiles[entry.action.kind];
    if (!profile) continue;
    ratio = applyVehicleSlowdown(ratio, entry.globalDistance - target, profile);
  }
  // 普通非转弯点路口：轻微减速，不抢转弯的明显减速。
  for (const junctionDistance of activeLeg.leg.junctionDistances ?? []) {
    ratio = applyVehicleSlowdown(
      ratio,
      activeLeg.startDistance + junctionDistance - target,
      vehicleJunctionSlowdown,
    );
  }
  // 非转弯点的弯道：中等减速，介于普通路口与转弯之间。
  for (const bendDistance of activeLeg.leg.bendDistances ?? []) {
    ratio = applyVehicleSlowdown(
      ratio,
      activeLeg.startDistance + bendDistance - target,
      vehicleBendSlowdown,
    );
  }
  return clamp(ratio, 0, 1);
}

/** 当前物理车速（km/h）：打车按最高限速 90% 巡航并随加减速变化；步行按步行速度。 */
export function getNavigationPhysicalSpeedKmh(index: NavigationIndex, distance: number): number {
  const target = clamp(distance, 0, index.totalDistance);
  const activeLeg = getActiveLeg(index, target);
  if (!activeLeg) return 0;
  const baseSpeedKmh =
    activeLeg.leg.durationSeconds > 0
      ? (activeLeg.leg.distance / activeLeg.leg.durationSeconds) * 3.6
      : 0;
  if (activeLeg.leg.mode !== 'taxi') return baseSpeedKmh;
  return (
    (activeLeg.leg.speedLimitKmh ?? 60) *
    TAXI_CRUISE_SPEED_RATIO *
    getNavigationVehicleSpeedRatio(index, target)
  );
}

/**
 * 演示时钟倍率：把物理车速换算成“路线时间/真实秒”，再乘以用户选择的演示倍速。
 * 打车巡航 54 km/h 时，按路线平均速度 41 km/h 计，时钟会比演示倍速略快，保证画面车速与速度表一致。
 */
export function getNavigationEffectiveSpeedRate(
  index: NavigationIndex,
  distance: number,
  playbackSpeed: number,
): number {
  const target = clamp(distance, 0, index.totalDistance);
  const activeLeg = getActiveLeg(index, target);
  if (!activeLeg) return Math.max(0.25, playbackSpeed || 1);
  const baseSpeedKmh =
    activeLeg.leg.durationSeconds > 0
      ? (activeLeg.leg.distance / activeLeg.leg.durationSeconds) * 3.6
      : 0;
  const physicalSpeedKmh = getNavigationPhysicalSpeedKmh(index, target);
  const playback = Math.max(0.25, playbackSpeed || 1);
  if (baseSpeedKmh <= 0.05) return playback;
  return playback * (physicalSpeedKmh / baseSpeedKmh);
}

/** 当前是否正处在不沿路的轨迹区间（虚线尾段/接驳段），用于隐藏当前道路 chip。 */
export function isNavigationOffRoadAtDistance(index: NavigationIndex, distance: number): boolean {
  const view = getNavigationView(index, distance);
  const ranges = view.leg.leg.offRoadRanges;
  if (!ranges || ranges.length === 0) return false;
  return ranges.some(
    (range) =>
      view.localDistance >= range.startDistance - 0.5 &&
      view.localDistance <= range.endDistance + 0.5,
  );
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
