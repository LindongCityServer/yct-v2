import { findCoordinateChainProjection } from '../map-spatial';
import {
  LIVE_NAVIGATION_CONFIG,
  getLiveOffRouteThresholds,
  type LiveNavigationMode,
  type LiveOffRouteThresholds,
} from './live-config';
import {
  getNavigationElapsedAtDistance,
  getNavigationHeadingAtDistance,
  type NavigationIndex,
  type NavigationLegIndex,
} from './progress';
import type { RouteNavigationPoint } from '../map-route-plan/types';

/**
 * 实时导航的纯逻辑：玩家坐标 → 路线投影 → 进度/偏航/到达/大跳/走反/朝向/速度。
 *
 * 设计依据：docs/MAP_NAVIGATION_LIVE_AND_ASK_PLAN.md（v3）§0.2、§3.3、§3.4。
 * 约定：
 * - 距离单位与路线一致（格，1 格≈1 米）；时间用毫秒时间戳。
 * - 所有函数无副作用、不读时钟（除非调用方既没传 observedAt/ageMs 也没传 nowMs）；
 *   状态是只含数字/布尔/坐标对象的可序列化纯对象，可直接放进 ref 或 JSON 持久化。
 * - 朝向与 `getNavigationHeadingAtDistance` 完全一致：`atan2(-dx, -dz) * 180 / π`
 *   （实际范围 (-180, 180]；正东 = -90；正北/-Z = 0；+Z = -180；如需 0–360 显示用 (h+360)%360）。
 */

export type LiveCoordinate = [number, number];
export type LivePositionLike = { x: number; z: number } | readonly [number, number];
export type LiveFreshness = 'fresh' | 'warn' | 'stale';

export interface LiveFix {
  x: number;
  z: number;
  /** 服务端计算的 fix 年龄（ms）；提供时优先于 observedAt 与 nowMs 的差值。 */
  ageMs?: number;
  /** 服务端观测时间：毫秒时间戳或 ISO 字符串。 */
  observedAt?: number | string;
  /** 调用方已判定陈旧/离线；为 true 时只输出 stale，不推进任何状态。 */
  stale?: boolean;
}

export interface LiveFixState {
  x: number;
  z: number;
}

export interface LiveProjectionOptions {
  /** 上次路线进度（格）作为 hint；提供时只在 hint ± windowMeters 内投影，无 hint 时全局投影。 */
  previousDistance?: number;
  /** 搜索窗口半径（格）；默认 LIVE_NAVIGATION_CONFIG.projection.windowMeters。 */
  windowMeters?: number;
  /** 判定 onRoute 的走廊半径（格）；默认取 mode 的偏航进入阈值（缺省 walk 16）。 */
  corridorDistance?: number;
  /** 出行方式，仅用于默认走廊半径（步行 16 / 打车 30）。 */
  mode?: LiveNavigationMode;
  /** 忽略 hint 做全局投影。 */
  global?: boolean;
}

export interface LivePositionProjection {
  /** 投影点在整条路线上的累计里程（格），已 clamp 到 [0, totalDistance]。 */
  distance: number;
  /** 玩家 fix 到路线折线的垂距（格）。 */
  offRouteDistance: number;
  /** 投影所在 leg；按 getNavigationView 的接壤规则判定（到达 leg 终点即切到下一 leg），空路线为 -1。 */
  legIndex: number;
  /** 是否在路线走廊内：offRouteDistance ≤ 进入偏航阈值（步行 16 / 打车 30）。 */
  onRoute: boolean;
  /** 投影点（路线折线上的最近点）[x, z]。 */
  snapped: LiveCoordinate;
  /** 投影处路线切线朝向，约定同 getNavigationHeadingAtDistance（(-180, 180]，正东 -90）。 */
  heading: number;
}

export interface LiveProgressState {
  /** 上次已处理的新鲜 fix（用于速度/朝向/走反/大跳）。 */
  lastFix?: LiveFixState;
  /** 上次新鲜 fix 的时间（ms）：observedAt，或 nowMs - ageMs，或 nowMs。 */
  lastFixAtMs?: number;
  /** 上次实际发生坐标变化的 fix 时间（ms）；同一坐标重复刷新不更新它。 */
  lastMoveAtMs?: number;
  /** 实际采用的路线进度（格）；偏航/到达后不再前进时保留上次有效进度。 */
  distance: number;
  /** 是否已确认偏航（滞回）；到达后恒为 false。 */
  offRoute: boolean;
  /** 连续“垂距 > enterDistance”的新鲜 fix 数；进入偏航后保持 ≥ confirmFixes。 */
  offRouteFixes: number;
  /** 连续进入到达围栏的新鲜 fix 数。 */
  arrivalFixes: number;
  /** 是否已到达（到达后不再偏航/重算，状态冻结）。 */
  arrived: boolean;
  /** 连续“看起来在走反”的新鲜 fix 数。 */
  wrongWayFixes: number;
  /** 上次估算速度（km/h）；未知时缺省。 */
  speedKmh?: number;
  /** 上次朝向（度，约定同路线 heading）。 */
  heading: number;
  /** 上次已处理 fix 的投影垂距（格）；stale 时用来保留展示。 */
  offRouteDistance: number;
}

export interface LiveEvaluateOptions {
  /** 出行方式：决定偏航阈值（walk 16/8，taxi 30/15）与速度上限；默认 walk。 */
  mode?: LiveNavigationMode;
  /** 调用方当前时间（ms），用于 fix 年龄与速度间隔；默认 Date.now()。 */
  nowMs?: number;
  /** 覆盖过期阈值（ms）；默认 config.freshness.staleAfterMs。 */
  staleAfterMs?: number;
  /** 覆盖警告阈值（ms）；默认 config.freshness.warnAfterMs。 */
  warnAfterMs?: number;
  /** 覆盖投影搜索窗口（格）；默认 config.projection.windowMeters。 */
  windowMeters?: number;
}

export interface LiveProgressEvaluation {
  /** 本次 fix 的路线投影（空路线/无有效几何/非法坐标时为 undefined）。 */
  projection?: LivePositionProjection;
  /** 本次评估后实际采用的路线进度（= state.distance）；偏航时保留上次有效进度。 */
  distance: number;
  /** 已确认的偏航状态（滞回）；到达后为 false。 */
  offRoute: boolean;
  /** 本次投影垂距（格）；无投影时回退到上次值。stale 时为陈旧 fix 的诊断投影，不用于推进。 */
  offRouteDistance: number;
  /** 是否已到达（含之前已到达）。 */
  arrived: boolean;
  /** 连续到达围栏计数（stale 时为保留值）。 */
  arrivalFixes: number;
  /** 陈旧/离线/非法 fix：本次未推进任何状态。 */
  stale: boolean;
  /** 'fresh'（≤15s）/ 'warn'（15–30s）/ 'stale'（>30s 或 fix.stale）。 */
  freshness: LiveFreshness;
  /** 本次 fix 年龄（ms）；无时间信息时为 0。 */
  fixAgeMs: number;
  /** 是否疑似走反（仅提示；在路线外、陈旧、大跳、到达时不判）。 */
  suspectedWrongWay: boolean;
  /** 本次估算速度（km/h）；首帧、间隔异常、大跳、stale 时为 undefined。 */
  speedKmh?: number;
  /** 本次朝向：位移 ≥ 4 格用移动方向，否则回退路线切线（与 getNavigationHeadingAtDistance 同约定）。 */
  heading: number;
  /** 本次是否为大跳/载具快速移动且落在路线走廊内（jumped=true 时应直接 seek 到 projection.distance）。 */
  jumped: boolean;
  /** 本次是否从非偏航进入偏航。 */
  enteredOffRoute: boolean;
  /** 本次是否从偏航退出（回到路线或到达）。 */
  leftOffRoute: boolean;
  /** 本次进度是否明显回退（> progressDecreasedEpsilon）。 */
  progressDecreased: boolean;
  /** 下一份可序列化状态；可直接放 ref 或 JSON 持久化。 */
  state: LiveProgressState;
}

const EPSILON = 1e-9;
const CANDIDATE_EPSILON = 0.01;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** 归一化 -0 → 0（避免 deepEqual/JSON 里出现 -0）。 */
function normalizeHeading(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value === 0 ? 0 : value;
}

function normalizePosition(position: LivePositionLike): LiveFixState {
  if (position && typeof position === 'object' && 'x' in position) {
    return { x: position.x, z: position.z };
  }
  const tuple = position as readonly [number, number];
  return { x: tuple[0], z: tuple[1] };
}

function parseTimestamp(value: number | string | undefined): number | undefined {
  if (isFiniteNumber(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** 取某个距离所在的当前 leg 下标（与 getNavigationView 的 0.01 接壤规则一致）。 */
function findActiveLegPosition(legs: readonly NavigationLegIndex[], distance: number): number {
  for (let position = 0; position < legs.length; position += 1) {
    const leg = legs[position]!;
    if (distance < leg.endDistance - 0.01) return position;
  }
  return Math.max(0, legs.length - 1);
}

/** 初始状态：可直接作为 evaluateLiveProgress 的 prevState，也可传 undefined。 */
export function createLiveProgressState(): LiveProgressState {
  return {
    distance: 0,
    offRoute: false,
    offRouteFixes: 0,
    arrivalFixes: 0,
    arrived: false,
    wrongWayFixes: 0,
    heading: 0,
    offRouteDistance: 0,
  };
}

function normalizeProgressState(state: LiveProgressState | undefined): LiveProgressState {
  if (!state) return createLiveProgressState();
  const arrived = state.arrived === true;
  return {
    ...state,
    distance: isFiniteNumber(state.distance) ? Math.max(0, state.distance) : 0,
    offRoute: arrived ? false : state.offRoute === true,
    offRouteFixes: isFiniteNumber(state.offRouteFixes)
      ? Math.max(0, Math.floor(state.offRouteFixes))
      : 0,
    arrivalFixes: isFiniteNumber(state.arrivalFixes)
      ? Math.max(0, Math.floor(state.arrivalFixes))
      : 0,
    arrived,
    wrongWayFixes: isFiniteNumber(state.wrongWayFixes)
      ? Math.max(0, Math.floor(state.wrongWayFixes))
      : 0,
    heading: normalizeHeading(state.heading),
    offRouteDistance: isFiniteNumber(state.offRouteDistance)
      ? Math.max(0, state.offRouteDistance)
      : 0,
  };
}

/** 把 fix 投影到路线的某条 leg 上（全局搜索）。 */
function projectLegGlobally(
  leg: NavigationLegIndex,
  chain: LiveCoordinate[],
  fix: LiveFixState,
): ProjectionCandidate | undefined {
  if (chain.length === 0) return undefined;
  const projection = findCoordinateChainProjection([fix.x, fix.z], chain);
  if (!projection) return undefined;
  const chainLength = getChainLength(chain);
  const legSpan = Math.max(0, leg.endDistance - leg.startDistance);
  // 真实路线里 leg.distance 就是折线长度（chainLength === legSpan），此时 scale 恰为 1，
  // 直接乘避免 (mileage / chainLength) * legSpan 引入浮点误差（如 60/206*206 = 59.99999999999999）。
  const scale = chainLength > 0 && legSpan > 0 ? legSpan / chainLength : 0;
  const localMileage = clampNumber(projection.mileage, 0, chainLength);
  const distance = scale > 0 ? leg.startDistance + localMileage * scale : leg.startDistance;
  return {
    distance: clampNumber(
      distance,
      leg.startDistance,
      Math.max(leg.startDistance, leg.endDistance),
    ),
    offRouteDistance: Math.max(0, projection.distance),
    point: [projection.coordinate[0], projection.coordinate[1]],
  };
}

/**
 * 在全局里程窗口 [windowStart, windowEnd] 内把 fix 投影到 leg 上。
 * 只考虑窗口覆盖的折线段，并把最近点 clamp 到窗口边界，避免折返/并行/自交路段把投影吸走。
 */
function projectLegInWindow(
  leg: NavigationLegIndex,
  chain: LiveCoordinate[],
  fix: LiveFixState,
  windowStart: number,
  windowEnd: number,
): ProjectionCandidate | undefined {
  const chainLength = getChainLength(chain);
  const legSpan = Math.max(0, leg.endDistance - leg.startDistance);
  // 单点/零长 leg 无法按里程窗口切分：仅当 leg 起点落在窗口内时用全局投影（仍取该 leg 的几何最近点）。
  if (legSpan <= 0 || chainLength <= 0) {
    if (leg.startDistance >= windowStart - EPSILON && leg.startDistance <= windowEnd + EPSILON) {
      return projectLegGlobally(leg, chain, fix);
    }
    return undefined;
  }
  const overlapStart = Math.max(leg.startDistance, windowStart);
  const overlapEnd = Math.min(leg.endDistance, windowEnd);
  if (overlapStart > overlapEnd + EPSILON) return undefined;
  const scale = legSpan / chainLength;
  const localStart = clampNumber((overlapStart - leg.startDistance) / scale, 0, chainLength);
  const localEnd = clampNumber((overlapEnd - leg.startDistance) / scale, 0, chainLength);
  let best: ProjectionCandidate | undefined;
  let segmentStart = 0;
  for (let index = 1; index < chain.length; index += 1) {
    const from = chain[index - 1]!;
    const to = chain[index]!;
    const deltaX = to[0] - from[0];
    const deltaZ = to[1] - from[1];
    const segmentLength = Math.hypot(deltaX, deltaZ);
    const segmentEnd = segmentStart + segmentLength;
    if (segmentEnd < localStart - EPSILON || segmentStart > localEnd + EPSILON) {
      segmentStart = segmentEnd;
      continue;
    }
    let localMileage: number;
    let snappedX: number;
    let snappedZ: number;
    if (segmentLength <= 0) {
      localMileage = segmentStart;
      snappedX = from[0];
      snappedZ = from[1];
    } else {
      const rangeStart = Math.max(segmentStart, localStart);
      const rangeEnd = Math.min(segmentEnd, localEnd);
      const rawRatio =
        ((fix.x - from[0]) * deltaX + (fix.z - from[1]) * deltaZ) / (segmentLength * segmentLength);
      const ratio = clampNumber(
        rawRatio,
        (rangeStart - segmentStart) / segmentLength,
        (rangeEnd - segmentStart) / segmentLength,
      );
      localMileage = segmentStart + segmentLength * ratio;
      snappedX = from[0] + deltaX * ratio;
      snappedZ = from[1] + deltaZ * ratio;
    }
    const offRouteDistance = Math.hypot(fix.x - snappedX, fix.z - snappedZ);
    const distance = clampNumber(
      leg.startDistance + localMileage * scale,
      leg.startDistance,
      leg.endDistance,
    );
    const candidate: ProjectionCandidate = {
      distance,
      offRouteDistance,
      point: [snappedX, snappedZ],
    };
    if (!best || offRouteDistance < best.offRouteDistance - CANDIDATE_EPSILON) {
      best = candidate;
    } else if (Math.abs(offRouteDistance - best.offRouteDistance) <= CANDIDATE_EPSILON) {
      // 同一 leg 内并列时取更靠后的投影（如恰好落在顶点/接壤处）。
      if (distance > best.distance + CANDIDATE_EPSILON) best = candidate;
    }
    segmentStart = segmentEnd;
  }
  return best;
}

interface ProjectionCandidate {
  distance: number;
  offRouteDistance: number;
  point: LiveCoordinate;
}

function getChainLength(chain: readonly LiveCoordinate[]): number {
  let total = 0;
  for (let index = 1; index < chain.length; index += 1) {
    const previous = chain[index - 1]!;
    const current = chain[index]!;
    total += Math.hypot(current[0] - previous[0], current[1] - previous[1]);
  }
  return total;
}

function getChainCoordinates(
  points: readonly RouteNavigationPoint[] | undefined,
): LiveCoordinate[] {
  const coordinates: LiveCoordinate[] = [];
  for (const point of points ?? []) {
    if (isFiniteNumber(point.x) && isFiniteNumber(point.z)) {
      coordinates.push([point.x, point.z]);
    }
  }
  return coordinates;
}

/**
 * 在候选投影中择优：先比垂距；垂距接近时用上次距离 hint 消歧（折返/并行/自交）；
 * 再并列时取更靠后的进度；最后保留先出现的候选。
 */
function pickBestCandidate(
  candidates: readonly ProjectionCandidate[],
  hint: number | undefined,
): ProjectionCandidate | undefined {
  let best: ProjectionCandidate | undefined;
  for (const candidate of candidates) {
    if (!best) {
      best = candidate;
      continue;
    }
    const offDifference = candidate.offRouteDistance - best.offRouteDistance;
    if (Math.abs(offDifference) > CANDIDATE_EPSILON) {
      if (offDifference < 0) best = candidate;
      continue;
    }
    if (hint !== undefined) {
      const hintDifference = Math.abs(candidate.distance - hint) - Math.abs(best.distance - hint);
      if (Math.abs(hintDifference) > CANDIDATE_EPSILON) {
        if (hintDifference < 0) best = candidate;
        continue;
      }
    }
    if (candidate.distance > best.distance + CANDIDATE_EPSILON) best = candidate;
  }
  return best;
}

/**
 * 把玩家坐标投影到整条多 leg 路线的折线上。
 *
 * - 各 leg 的 `points` 按实际折线里程映射到 `NavigationIndex` 的累计里程（leg 起止距离）；
 * - 提供 `previousDistance` 时只在 `hint ± windowMeters` 内搜索，无 hint / global 时全局投影；
 *   窗口内无候选（hint 越界等）自动回退全局；
 * - 折线/单点/重复点可容错；空路线（无 leg 或无有效点）返回 undefined；
 * - `legIndex` 与 `getNavigationView` 的接壤规则一致；`heading` 与 `getNavigationHeadingAtDistance` 一致。
 */
export function projectLivePosition(
  index: NavigationIndex,
  fix: LivePositionLike,
  options: LiveProjectionOptions = {},
): LivePositionProjection | undefined {
  const position = normalizePosition(fix);
  if (!isFiniteNumber(position.x) || !isFiniteNumber(position.z)) return undefined;
  const legs = index.legs ?? [];
  if (legs.length === 0) return undefined;
  const totalDistance = isFiniteNumber(index.totalDistance)
    ? Math.max(0, index.totalDistance)
    : Math.max(0, legs.at(-1)?.endDistance ?? 0);
  const windowMeters = isFiniteNumber(options.windowMeters)
    ? Math.max(0, options.windowMeters)
    : LIVE_NAVIGATION_CONFIG.projection.windowMeters;
  const hint = options.global
    ? undefined
    : isFiniteNumber(options.previousDistance)
      ? Math.max(0, options.previousDistance)
      : undefined;
  const corridorDistance =
    options.corridorDistance !== undefined && isFiniteNumber(options.corridorDistance)
      ? Math.max(0, options.corridorDistance)
      : getLiveOffRouteThresholds(options.mode).enterDistance;

  const collect = (windowed: boolean): ProjectionCandidate[] => {
    const candidates: ProjectionCandidate[] = [];
    for (const leg of legs) {
      const chain = getChainCoordinates(leg.leg.points);
      if (chain.length === 0) continue;
      let candidate: ProjectionCandidate | undefined;
      if (!windowed || hint === undefined || windowMeters <= 0) {
        candidate = projectLegGlobally(leg, chain, position);
      } else {
        const windowStart = Math.max(0, hint - windowMeters);
        const windowEnd = Math.min(totalDistance, hint + windowMeters);
        if (windowStart <= windowEnd + EPSILON) {
          candidate = projectLegInWindow(leg, chain, position, windowStart, windowEnd);
        }
      }
      if (candidate) candidates.push(candidate);
    }
    return candidates;
  };

  let candidates = collect(hint !== undefined);
  if (candidates.length === 0 && hint !== undefined) {
    candidates = collect(false);
  }
  if (candidates.length === 0) return undefined;
  const best = pickBestCandidate(candidates, hint);
  if (!best) return undefined;

  const distance = clampNumber(best.distance, 0, totalDistance);
  const activeLegPosition = findActiveLegPosition(legs, distance);
  let heading = 0;
  try {
    heading = normalizeHeading(getNavigationHeadingAtDistance(index, distance));
  } catch {
    heading = 0;
  }
  return {
    distance,
    offRouteDistance: Math.max(0, best.offRouteDistance),
    legIndex: legs[activeLegPosition]!.legIndex,
    onRoute: best.offRouteDistance <= corridorDistance + 1e-6,
    snapped: [best.point[0], best.point[1]],
    heading,
  };
}

/**
 * 估计实时朝向（0–360 约定同路线 heading：atan2(-dx, -dz) * 180 / π，实际 (-180, 180]）。
 * 位移不足 minDisplacement（默认 4 格）或没有上一帧时回退 fallbackHeading。
 */
export function estimateLiveHeading(
  prevFix: LivePositionLike | undefined | null,
  currentFix: LivePositionLike,
  fallbackHeading: number,
  minDisplacement: number = LIVE_NAVIGATION_CONFIG.heading.minDisplacement,
): number {
  const fallback = normalizeHeading(fallbackHeading);
  if (!prevFix) return fallback;
  const previous = normalizePosition(prevFix);
  const current = normalizePosition(currentFix);
  if (
    !isFiniteNumber(previous.x) ||
    !isFiniteNumber(previous.z) ||
    !isFiniteNumber(current.x) ||
    !isFiniteNumber(current.z)
  ) {
    return fallback;
  }
  const deltaX = current.x - previous.x;
  const deltaZ = current.z - previous.z;
  const displacement = Math.hypot(deltaX, deltaZ);
  const threshold = isFiniteNumber(minDisplacement) ? Math.max(0.01, minDisplacement) : 4;
  if (displacement < threshold) return fallback;
  return normalizeHeading((Math.atan2(-deltaX, -deltaZ) * 180) / Math.PI);
}

/** 路线终点：最后 leg 的最后有效点（最后 leg 无点时回退到前面 leg）。 */
function getLiveDestinationPoint(index: NavigationIndex): LiveFixState | undefined {
  for (let legPosition = index.legs.length - 1; legPosition >= 0; legPosition -= 1) {
    const points = index.legs[legPosition]?.leg.points ?? [];
    for (let pointPosition = points.length - 1; pointPosition >= 0; pointPosition -= 1) {
      const point = points[pointPosition]!;
      if (isFiniteNumber(point.x) && isFiniteNumber(point.z)) {
        return { x: point.x, z: point.z };
      }
    }
  }
  return undefined;
}

/**
 * 用本次 fix 评估实时导航进度/偏航/到达/大跳/走反/速度/朝向。
 *
 * 关键语义（与设计 v3 §3.3–§3.4 对齐）：
 * - 陈旧/离线（fix.stale、ageMs/observedAt > staleAfterMs、坐标非法）：只返回 stale=true，
 *   `arrived`/`offRoute`/计数/进度/速度/朝向全部保留上次值，`projection` 仅作诊断，不推进逻辑；
 * - 到达优先：围栏内（≤10 格）连续 2 个新鲜 fix，或 ≤5 格 1 个新鲜 fix 即到达；
 *   到达后 `offRoute` 清空、不再偏航/重算，`leftOffRoute` 标记从偏航直接到达；
 * - 大跳/载具：相邻 fix 位移 >120 格或投影进度跳变 >80 格时先全局投影；若投影在路线走廊内
 *   （垂距 ≤ 进入偏航阈值）则 `jumped=true`、直接 seek 到新进度、不进入偏航；
 *   若投影离路线远则仍按偏航滞回处理（`jumped=false`）；
 * - 偏航滞回：垂距 > 进入阈值（步行 16 / 打车 30）连续 2 个新鲜 fix 才 `offRoute=true`；
 *   已偏航时垂距 ≤ 退出阈值（8 / 15）才退出；偏航期间 `state.distance` 保留上次有效进度
 *   （`projection.distance` 仍给出几何最近投影），退出/大跳时按新投影 seek；
 * - 走反：仅在路线走廊内、非大跳、未到达、有上一帧时判断；相邻位移 ≥4 格且
 *   （位移方向与投影处切线余弦 ≤ -0.5 或进度回退 ≥3 格）→ `suspectedWrongWay`；
 *   `wrongWay.confirmFixes` 默认 1，可调大降噪；静止/小抖动不判；
 * - 速度：相邻坐标变化 fix 的位移 / 时间间隔；时间优先 observedAt，其次 nowMs - ageMs，最后 nowMs；
 *   同一坐标重复返回（位置源刷新快于实际位置更新）时，holdMs 内沿用上次非零速度，超过后为 0；
 *   间隔异常（<500ms 或 >120s）、大跳、stale、首帧时为 undefined；按 mode clamp（walk≤30，taxi≤200）；
 * - 朝向：位移 ≥4 格用移动方向，否则回退路线切线。
 */
export function evaluateLiveProgress(
  prevState: LiveProgressState | undefined,
  index: NavigationIndex,
  fix: LiveFix,
  options: LiveEvaluateOptions = {},
): LiveProgressEvaluation {
  const config = LIVE_NAVIGATION_CONFIG;
  const prev = normalizeProgressState(prevState);
  const mode: LiveNavigationMode = options.mode === 'taxi' ? 'taxi' : 'walk';
  const thresholds: LiveOffRouteThresholds = getLiveOffRouteThresholds(mode);
  const nowMs = isFiniteNumber(options.nowMs) ? options.nowMs : Date.now();
  const staleAfterMs = isFiniteNumber(options.staleAfterMs)
    ? Math.max(0, options.staleAfterMs)
    : config.freshness.staleAfterMs;
  const warnAfterMs = isFiniteNumber(options.warnAfterMs)
    ? Math.max(0, options.warnAfterMs)
    : config.freshness.warnAfterMs;

  const position = normalizePosition(fix);
  const fixValid = isFiniteNumber(position.x) && isFiniteNumber(position.z);
  const observedAtMs = parseTimestamp(fix.observedAt);
  const hasAgeMs = isFiniteNumber(fix.ageMs);
  const fixAgeMs = hasAgeMs
    ? Math.max(0, fix.ageMs as number)
    : observedAtMs !== undefined
      ? Math.max(0, nowMs - observedAtMs)
      : 0;
  const stale = !fixValid || fix.stale === true || fixAgeMs > staleAfterMs;
  const freshness: LiveFreshness = stale ? 'stale' : fixAgeMs > warnAfterMs ? 'warn' : 'fresh';
  const fixTimeMs = observedAtMs ?? (hasAgeMs ? nowMs - fixAgeMs : nowMs);

  const prevFix =
    prev.lastFix && isFiniteNumber(prev.lastFix.x) && isFiniteNumber(prev.lastFix.z)
      ? { x: prev.lastFix.x, z: prev.lastFix.z }
      : undefined;
  const hasPreviousFix = prevFix !== undefined;
  const previousDistance = hasPreviousFix ? prev.distance : undefined;
  const displacement =
    hasPreviousFix && fixValid
      ? Math.hypot(position.x - prevFix!.x, position.z - prevFix!.z)
      : undefined;
  const jumpDisplacement = displacement !== undefined && displacement > config.jump.minDisplacement;
  // 大跳候选、已偏航、偏航待确认、首帧：全局投影；正常在路线走廊内行走：hint 窗口投影。
  const useGlobalProjection =
    jumpDisplacement || prev.offRoute || prev.offRouteFixes > 0 || previousDistance === undefined;
  const projection = projectLivePosition(index, position, {
    previousDistance: useGlobalProjection ? undefined : previousDistance,
    windowMeters: options.windowMeters,
    corridorDistance: thresholds.enterDistance,
    mode,
    global: useGlobalProjection,
  });
  const buildPreservedResult = (input: {
    stale: boolean;
    freshness: LiveFreshness;
  }): LiveProgressEvaluation => ({
    projection,
    distance: prev.distance,
    offRoute: prev.offRoute,
    offRouteDistance: projection?.offRouteDistance ?? prev.offRouteDistance,
    arrived: prev.arrived,
    arrivalFixes: prev.arrivalFixes,
    stale: input.stale,
    freshness: input.freshness,
    fixAgeMs,
    suspectedWrongWay: false,
    heading: prev.heading,
    jumped: false,
    enteredOffRoute: false,
    leftOffRoute: false,
    progressDecreased: false,
    state: prevState ?? createLiveProgressState(),
  });

  // 陈旧/离线/非法 fix：不推进任何状态（投影只作诊断）。
  if (stale) {
    return buildPreservedResult({ stale: true, freshness });
  }
  // 空路线/无有效几何：无法推进；保留状态。
  if (!projection) {
    return {
      ...buildPreservedResult({ stale: false, freshness }),
      offRouteDistance: prev.offRouteDistance,
    };
  }
  // 到达后状态冻结：不再偏航/重算/走反/大跳。
  if (prev.arrived) {
    return {
      ...buildPreservedResult({ stale: false, freshness }),
      arrived: true,
      offRoute: false,
      state: prev,
    };
  }

  // ---- 到达判定（优先于偏航/重算） ----
  const destination = getLiveDestinationPoint(index);
  const distanceToDestination = destination
    ? Math.hypot(position.x - destination.x, position.z - destination.z)
    : undefined;
  const inArrivalFence =
    distanceToDestination !== undefined && distanceToDestination <= config.arrival.radius + 1e-6;
  const inArrivalSingle =
    distanceToDestination !== undefined &&
    distanceToDestination <= config.arrival.singleConfirmRadius + 1e-6;
  const arrivalFixes = inArrivalFence ? prev.arrivalFixes + 1 : 0;
  const arrivedNow =
    inArrivalFence && (inArrivalSingle || arrivalFixes >= config.arrival.confirmFixes);

  // ---- 大跳/进度跳变 ----
  const progressDelta = previousDistance !== undefined ? projection.distance - previousDistance : 0;
  const jumpProgress =
    previousDistance !== undefined && Math.abs(progressDelta) > config.jump.minProgressDelta;
  const jumpSignal = jumpDisplacement || jumpProgress;
  const jumped = jumpSignal && projection.onRoute;

  // ---- 偏航滞回与进度采纳 ----
  let nextOffRoute = prev.offRoute;
  let offRouteFixes = prev.offRouteFixes;
  let acceptedDistance = previousDistance ?? projection.distance;
  let enteredOffRoute = false;
  let leftOffRoute = false;

  if (arrivedNow) {
    // 到达优先：清空偏航并按终点附近投影收口。
    leftOffRoute = prev.offRoute;
    nextOffRoute = false;
    offRouteFixes = 0;
    acceptedDistance = projection.distance;
  } else if (jumped) {
    // 载具/大跳落在路线走廊内：直接 seek 到新进度，不误判偏航。
    leftOffRoute = prev.offRoute;
    nextOffRoute = false;
    offRouteFixes = 0;
    acceptedDistance = projection.distance;
  } else if (prev.offRoute) {
    if (projection.offRouteDistance <= thresholds.exitDistance + 1e-6) {
      // 回到路线：按较低退出阈值解除偏航并 seek。
      leftOffRoute = true;
      nextOffRoute = false;
      offRouteFixes = 0;
      acceptedDistance = projection.distance;
    } else {
      // 仍在偏航：保留上次有效进度；投影仅作展示/重算参考。
      acceptedDistance = previousDistance ?? projection.distance;
    }
  } else if (projection.offRouteDistance > thresholds.enterDistance + 1e-6) {
    // 偏航候选：连续新鲜 fix 确认；确认前不推进进度。
    offRouteFixes = prev.offRouteFixes + 1;
    acceptedDistance = previousDistance ?? projection.distance;
    if (offRouteFixes >= config.offRoute.confirmFixes) {
      nextOffRoute = true;
      enteredOffRoute = true;
    }
  } else {
    // 在路线走廊内：正常推进进度，清空偏航候选。
    offRouteFixes = 0;
    acceptedDistance = projection.distance;
  }

  const progressDecreased =
    hasPreviousFix &&
    previousDistance !== undefined &&
    acceptedDistance < previousDistance - config.progressDecreasedEpsilon;

  // ---- 疑似走反（仅提示；路线外/大跳/到达/到达围栏内不判） ----
  let wrongWayFixes = 0;
  let suspectedWrongWay = false;
  const wrongWayEligible =
    !arrivedNow &&
    !nextOffRoute &&
    !jumped &&
    inArrivalFence === false &&
    projection.onRoute &&
    hasPreviousFix &&
    previousDistance !== undefined &&
    displacement !== undefined &&
    displacement > 0;
  if (wrongWayEligible) {
    const tangentRadians = (projection.heading * Math.PI) / 180;
    const forwardX = -Math.sin(tangentRadians);
    const forwardZ = -Math.cos(tangentRadians);
    const moveX = position.x - prevFix!.x;
    const moveZ = position.z - prevFix!.z;
    const directionCos = (moveX * forwardX + moveZ * forwardZ) / displacement!;
    const progressRegression = previousDistance! - acceptedDistance;
    const oppositeDirection = directionCos <= config.wrongWay.maxDirectionCos;
    const clearRegression = progressRegression >= config.wrongWay.minProgressRegression;
    const backwardEvidence =
      displacement! >= config.wrongWay.minDisplacement && (oppositeDirection || clearRegression);
    if (backwardEvidence) {
      wrongWayFixes = prev.wrongWayFixes + 1;
      suspectedWrongWay = wrongWayFixes >= config.wrongWay.confirmFixes;
    }
  } else {
    wrongWayFixes = 0;
  }

  // ---- 速度估算 ----
  // 位置源常被轮询得比实际坐标更新更快：同一坐标重复返回时不能直接算成 0，
  // 否则速度表大部分时间都是 0，语音倍率也会被压到下限。短暂沿用上次非零速度，
  // 超过 holdMs 仍没有位移才认为真的停下来了；之后以最新 fix 为新基线。
  let speedKmh: number | undefined;
  const moved = displacement !== undefined && displacement > config.speed.samePositionEpsilon;
  const lastMoveAtMs = prev.lastMoveAtMs ?? prev.lastFixAtMs;
  if (!jumpSignal && hasPreviousFix && prevFix && fixValid) {
    if (!moved) {
      speedKmh =
        isFiniteNumber(prev.speedKmh) &&
        prev.speedKmh > 0 &&
        isFiniteNumber(lastMoveAtMs) &&
        fixTimeMs - lastMoveAtMs <= config.speed.holdMs
          ? prev.speedKmh
          : 0;
    } else if (isFiniteNumber(lastMoveAtMs)) {
      const intervalMs = fixTimeMs - lastMoveAtMs;
      if (
        intervalMs > 0 &&
        intervalMs >= config.speed.minIntervalMs &&
        intervalMs <= config.speed.maxIntervalMs
      ) {
        const rawSpeedKmh = (displacement! / (intervalMs / 1000)) * 3.6;
        const maxKmh = mode === 'taxi' ? config.speed.maxTaxiKmh : config.speed.maxWalkKmh;
        speedKmh = clampNumber(rawSpeedKmh, config.speed.minKmh, maxKmh);
      }
    }
  }
  const nextLastMoveAtMs = !hasPreviousFix
    ? fixTimeMs
    : moved || speedKmh === 0
      ? fixTimeMs
      : isFiniteNumber(lastMoveAtMs)
        ? lastMoveAtMs
        : fixTimeMs;

  // ---- 朝向 ----
  const heading = estimateLiveHeading(prevFix, position, projection.heading);

  // ---- 下一状态（纯对象、可序列化） ----
  const nextState: LiveProgressState = {
    lastFix: { x: position.x, z: position.z },
    lastFixAtMs: fixTimeMs,
    lastMoveAtMs: nextLastMoveAtMs,
    distance: acceptedDistance,
    offRoute: nextOffRoute,
    offRouteFixes,
    arrivalFixes,
    arrived: arrivedNow,
    wrongWayFixes,
    heading,
    offRouteDistance: projection.offRouteDistance,
    ...(speedKmh !== undefined ? { speedKmh } : {}),
  };

  return {
    projection,
    distance: acceptedDistance,
    offRoute: nextOffRoute,
    offRouteDistance: projection.offRouteDistance,
    arrived: arrivedNow,
    arrivalFixes,
    stale: false,
    freshness,
    fixAgeMs,
    suspectedWrongWay,
    ...(speedKmh !== undefined ? { speedKmh } : {}),
    heading,
    jumped,
    enteredOffRoute,
    leftOffRoute,
    progressDecreased,
    state: nextState,
  };
}

/**
 * 实时剩余分钟：与现有 HUD 一致的比例法：
 * `ceil(remainingElapsed / totalElapsed * totalMinutes)`，最小 1；totalElapsed = 0 时返回 fallback。
 * 调用方传 `Math.max(1, Math.round(plan.estimatedMinutes))` 作为 fallbackMinutes。
 */
export function getLiveRemainingMinutes(
  index: NavigationIndex,
  distance: number,
  fallbackMinutes = 1,
): number {
  const fallback = isFiniteNumber(fallbackMinutes) ? Math.max(1, fallbackMinutes) : 1;
  const totalElapsed = index.totalElapsedSeconds;
  if (!isFiniteNumber(totalElapsed) || totalElapsed <= 0) return fallback;
  const totalDistance = isFiniteNumber(index.totalDistance) ? Math.max(0, index.totalDistance) : 0;
  const target = isFiniteNumber(distance) ? clampNumber(distance, 0, totalDistance) : 0;
  const elapsed = getNavigationElapsedAtDistance(index, target);
  const remainingElapsed = Math.max(0, totalElapsed - elapsed);
  return Math.max(1, Math.ceil((remainingElapsed / totalElapsed) * fallback));
}

/**
 * 实时速度表的惯量显示：
 * - 有新鲜速度时返回 speedKmh；随着距离上次真实位移越来越久，按摩擦/发动机制动线性衰减；
 * - 到 holdMs（默认 20s）衰减到 0；没有速度样本（从未移动/状态缺失）直接返回 0；
 * - 实时界面不再用路线配速顶替，避免定位还没样本时显示一个“假速度”。
 */
export function getLiveInertiaSpeedKmh(
  state: Pick<LiveProgressState, 'speedKmh' | 'lastMoveAtMs'> | undefined,
  nowMs: number,
  holdMs: number = LIVE_NAVIGATION_CONFIG.speed.holdMs,
): number {
  if (!state) return 0;
  const speed = state.speedKmh;
  if (!isFiniteNumber(speed) || speed <= 0) return 0;
  const lastMoveAt = state.lastMoveAtMs;
  if (!isFiniteNumber(lastMoveAt)) return speed;
  const horizon = Math.max(
    1,
    isFiniteNumber(holdMs) ? holdMs : LIVE_NAVIGATION_CONFIG.speed.holdMs,
  );
  const elapsed = Math.max(0, (isFiniteNumber(nowMs) ? nowMs : 0) - lastMoveAt);
  return speed * Math.max(0, 1 - elapsed / horizon);
}

/**
 * 实时语音倍率：实际速度 / 当前 leg 的规划平均速度（路线时钟按该平均速度推进），
 * clamp 到 [0.25, 4]；无速度/未知道路配速时返回 1；静止（0）返回下限 0.25（放大剩余时间、不触发近提醒）。
 * 供 voice.ts 的 remainingSeconds = (nextElapsed - elapsed) / speed 使用。
 */
export function getLiveVoiceSpeedRate(
  index: NavigationIndex,
  distance: number,
  speedKmh?: number,
): number {
  const { min, max } = LIVE_NAVIGATION_CONFIG.voiceSpeedRate;
  if (!isFiniteNumber(speedKmh)) return 1;
  if (!index.legs || index.legs.length === 0) return 1;
  const totalDistance = isFiniteNumber(index.totalDistance) ? Math.max(0, index.totalDistance) : 0;
  const target = isFiniteNumber(distance) ? clampNumber(distance, 0, totalDistance) : 0;
  const activeLeg = index.legs[findActiveLegPosition(index.legs, target)]!;
  const legDistance = Math.max(0, activeLeg.leg.distance);
  const durationSeconds = Math.max(0, activeLeg.leg.durationSeconds);
  if (legDistance <= 0 || durationSeconds <= 0) return 1;
  const plannedSpeedKmh = (legDistance / durationSeconds) * 3.6;
  if (!(plannedSpeedKmh > 0)) return 1;
  const actualSpeedKmh = Math.max(0, speedKmh);
  if (actualSpeedKmh <= 0) return min;
  return clampNumber(actualSpeedKmh / plannedSpeedKmh, min, max);
}

/**
 * 自动重算 mode 选择：剩余 legs（含当前 leg）中有 taxi → 'taxi'，否则 'walk'。
 * 步行方案始终 walk；打车方案在起点步行 leg / 车程 leg 上为 taxi，进入下车后的终点步行 leg 后为 walk；
 * 空路线回退 fallbackMode。当前 leg 按 getNavigationView 的接壤规则判定。
 */
export function pickLiveReplanMode(
  index: NavigationIndex,
  distance: number,
  fallbackMode: LiveNavigationMode = 'walk',
): LiveNavigationMode {
  const fallback: LiveNavigationMode = fallbackMode === 'taxi' ? 'taxi' : 'walk';
  if (!index.legs || index.legs.length === 0) return fallback;
  const target = isFiniteNumber(distance) ? Math.max(0, distance) : 0;
  const activePosition = findActiveLegPosition(index.legs, target);
  for (let position = activePosition; position < index.legs.length; position += 1) {
    if (index.legs[position]!.leg.mode === 'taxi') return 'taxi';
  }
  return 'walk';
}
