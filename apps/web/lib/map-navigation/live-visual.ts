/**
 * 实时导航视觉外推：
 * 位置源可能几秒甚至十几秒才给出新坐标，直接跳变会让光标/相机瞬移。
 * 两次真实位置之间，用最近一次估算速度向前外推，并带减速（默认 20 秒线性衰减到 0），
 * 最多外推 20 秒；外推方向由调用方传入（实时导航用规划路径切线，不再用当前实际朝向）。
 * 新位置到达时再用短修正把光标从旧预测位置平滑拉回实际位置。
 * 这里只影响光标/相机的视觉，逻辑进度仍由 evaluateLiveProgress 决定。
 */
export interface LiveVisualPoint {
  x: number;
  z: number;
  heading: number;
  distance: number;
}

export interface LiveVisualVelocity {
  x: number;
  z: number;
  distance: number;
}

export interface LiveVisualMotion {
  base: LiveVisualPoint;
  velocity: LiveVisualVelocity;
  correction: { x: number; z: number; distance: number };
  headingFrom: number;
  headingTo: number;
  startedAtMs: number;
  horizonMs: number;
  decelerationMs: number;
  correctionMs: number;
  headingBlendMs: number;
}

export interface LiveVisualMotionUpdate {
  point: LiveVisualPoint;
  velocity: LiveVisualVelocity;
  nowMs: number;
  /** 首帧/大跳时直接对齐，不做修正。 */
  snap?: boolean;
  horizonMs?: number;
  decelerationMs?: number;
  correctionMs?: number;
  headingBlendMs?: number;
}

export const LIVE_VISUAL_HORIZON_MS = 20_000;
const DEFAULT_DECELERATION_MS = 20_000;
const DEFAULT_CORRECTION_MS = 600;
const DEFAULT_HEADING_BLEND_MS = 400;

/**
 * 实时位置外推的朝向选择：
 * - 在路线上（未偏航）时，始终沿规划路径当前位置的切线方向外推，平行于规划路径，
 *   不跟随玩家当前实际朝向（避免在路口/贴边/侧身时把预测点推离路线）；
 * - 偏航时没有可信的规划方向，退回真实朝向，相机跟随真实位置等待重算。
 */
export function resolveLiveVisualHeading(
  actualHeading: number,
  routeHeading: number | undefined,
  offRoute: boolean,
): number {
  if (!offRoute && Number.isFinite(routeHeading)) return routeHeading as number;
  return Number.isFinite(actualHeading) ? actualHeading : 0;
}

/**
 * 读取上游玩家朝向。heading 已是导航约定的角度（0 北、东 -90），
 * 老版本只提供 OpenLayers imageRotation 时按弧度换算，缺失时回退位移/路线估计。
 */
export function hasLiveLocationHeading(input: {
  heading?: number;
  rotationRadians?: number;
}): boolean {
  return Number.isFinite(input.heading) || Number.isFinite(input.rotationRadians);
}

export function resolveLiveLocationHeading(
  input: { heading?: number; rotationRadians?: number },
  fallbackHeading: number,
): number {
  if (Number.isFinite(input.heading)) return normalizeHeading(input.heading as number);
  if (Number.isFinite(input.rotationRadians)) {
    return normalizeHeading(-((input.rotationRadians as number) * 180) / Math.PI);
  }
  return Number.isFinite(fallbackHeading) ? normalizeHeading(fallbackHeading) : 0;
}

/**
 * 由当前估算速度（km/h）与朝向生成视觉速度（格/秒）。
 * 朝向约定与 live-progress 一致：0 指向 -Z，-90 指向 +X。
 * distanceRateSign 用于路线距离外推方向：沿路线前进 1、后退 -1、偏航/未知 0。
 */
export function createLiveVisualVelocity(
  speedKmh: number | undefined,
  heading: number,
  distanceRateSign: 1 | -1 | 0 = 1,
): LiveVisualVelocity {
  const speed =
    Number.isFinite(speedKmh) && (speedKmh as number) > 0 ? (speedKmh as number) / 3.6 : 0;
  if (speed <= 0) {
    return { x: 0, z: 0, distance: 0 };
  }
  const radians = ((Number.isFinite(heading) ? heading : 0) * Math.PI) / 180;
  return {
    x: -Math.sin(radians) * speed,
    z: -Math.cos(radians) * speed,
    distance: speed * distanceRateSign,
  };
}

export function updateLiveVisualMotion(
  previous: LiveVisualMotion | null | undefined,
  update: LiveVisualMotionUpdate,
): LiveVisualMotion {
  const nowMs = Number.isFinite(update.nowMs) ? update.nowMs : 0;
  const previousSample = previous && !update.snap ? sampleLiveVisualMotion(previous, nowMs) : null;
  const horizonMs = normalizePositive(update.horizonMs, LIVE_VISUAL_HORIZON_MS);
  const decelerationMs = Math.max(
    horizonMs,
    normalizePositive(update.decelerationMs, DEFAULT_DECELERATION_MS),
  );
  return {
    base: update.point,
    velocity: update.velocity,
    correction: previousSample
      ? {
          x: previousSample.x - update.point.x,
          z: previousSample.z - update.point.z,
          distance: previousSample.distance - update.point.distance,
        }
      : { x: 0, z: 0, distance: 0 },
    headingFrom: previousSample ? previousSample.heading : update.point.heading,
    headingTo: update.point.heading,
    startedAtMs: nowMs,
    horizonMs,
    decelerationMs,
    correctionMs: normalizeNonNegative(update.correctionMs, DEFAULT_CORRECTION_MS),
    headingBlendMs: normalizeNonNegative(update.headingBlendMs, DEFAULT_HEADING_BLEND_MS),
  };
}

export function sampleLiveVisualMotion(
  motion: LiveVisualMotion | null | undefined,
  nowMs: number,
): LiveVisualPoint | null {
  if (!motion) return null;
  const elapsedMs = Math.min(
    motion.horizonMs,
    Math.max(0, (Number.isFinite(nowMs) ? nowMs : 0) - motion.startedAtMs),
  );
  const seconds = elapsedMs / 1000;
  const decelerationSeconds = Math.max(0.001, motion.decelerationMs / 1000);
  // 速度随时间线性轻微衰减：v(t) = v0 * (1 - t / decel)，积分得到行进时间。
  const travelSeconds = seconds - (seconds * seconds) / (2 * decelerationSeconds);
  const correctionFactor =
    motion.correctionMs > 0 ? Math.max(0, 1 - elapsedMs / motion.correctionMs) : 0;
  const headingProgress =
    motion.headingBlendMs > 0 ? Math.min(1, elapsedMs / motion.headingBlendMs) : 1;
  return {
    x: motion.base.x + motion.velocity.x * travelSeconds + motion.correction.x * correctionFactor,
    z: motion.base.z + motion.velocity.z * travelSeconds + motion.correction.z * correctionFactor,
    distance:
      motion.base.distance +
      motion.velocity.distance * travelSeconds +
      motion.correction.distance * correctionFactor,
    heading: interpolateHeading(motion.headingFrom, motion.headingTo, headingProgress),
  };
}

/** 角度插值走最短路径，结果归一化回 [-180, 180]。 */
export function interpolateHeading(from: number, to: number, progress: number): number {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return Number.isFinite(to) ? to : 0;
  const ratio = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
  if (ratio <= 0) return from;
  if (ratio >= 1) return to;
  const delta = ((((to - from) % 360) + 540) % 360) - 180;
  return normalizeHeading(from + delta * ratio);
}

function normalizeHeading(value: number): number {
  let wrapped = value;
  while (wrapped > 180) wrapped -= 360;
  while (wrapped < -180) wrapped += 360;
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

function normalizePositive(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value as number) > 0 ? (value as number) : fallback;
}

function normalizeNonNegative(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value as number) >= 0 ? (value as number) : fallback;
}
