import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LIVE_NAVIGATION_CONFIG,
  getLiveOffRouteThresholds,
} from '../../apps/web/lib/map-navigation/live-config';
import {
  createLiveProgressState,
  estimateLiveHeading,
  evaluateLiveProgress,
  getLiveInertiaSpeedKmh,
  getLiveRemainingMinutes,
  getLiveVoiceSpeedRate,
  pickLiveReplanMode,
  projectLivePosition,
  type LiveEvaluateOptions,
  type LiveProgressState,
} from '../../apps/web/lib/map-navigation/live-progress';
import {
  canTriggerLiveReplan,
  createLiveReplanState,
  pickLiveReplanMode as pickLiveReplanModeFromReplan,
  recordLiveReplanAttempt,
  recordLiveReplanFailure,
  recordLiveReplanSuccess,
  setLiveReplanning,
} from '../../apps/web/lib/map-navigation/live-replan';
import {
  buildMapNavigationSearchParams,
  buildMapRoutePlanPath,
  readMapNavigationRouteIntent,
} from '../../apps/web/lib/map-navigation/route-intent';
import {
  buildNavigationIndex,
  type NavigationIndex,
} from '../../apps/web/lib/map-navigation/progress';
import { buildLiveNavigationStartPrompt } from '../../apps/web/lib/map-navigation/voice';
import {
  createLiveVisualVelocity,
  hasLiveLocationHeading,
  interpolateHeading,
  resolveLiveLocationHeading,
  resolveLiveVisualHeading,
  sampleLiveVisualMotion,
  updateLiveVisualMotion,
} from '../../apps/web/lib/map-navigation/live-visual';
import type {
  RouteNavigationAction,
  RouteNavigationLeg,
  RouteNavigationPlan,
  RouteNavigationPoint,
} from '../../apps/web/lib/map-route-plan/types';

// ---------------------------------------------------------------------------
// 纯逻辑测试：不读真实数据文件、不访问网络/数据库；所有路线均在测试内构造。
// 构造风格沿用 scripts/checks/verify-map-navigation.ts（leg/action/plan -> buildNavigationIndex）。
// ---------------------------------------------------------------------------

const T0 = 1_700_000_000_000;

function navPoint(x: number, z: number): RouteNavigationPoint {
  return { x, y: 64, z };
}

function makeLeg(input: {
  id: string;
  mode: RouteNavigationLeg['mode'];
  points: Array<[number, number]>;
  durationSeconds: number;
  actions?: RouteNavigationAction[];
  initialRoadLabel?: string;
  speedLimitKmh?: number;
}): RouteNavigationLeg {
  const points = input.points.map(([x, z]) => navPoint(x, z));
  let distance = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    distance += Math.hypot(current.x - previous.x, current.z - previous.z);
  }
  const last = points.at(-1) ?? navPoint(0, 0);
  const actions = input.actions ?? [
    {
      id: `${input.id}-arrive`,
      kind: 'arrive' as const,
      icon: 'flag',
      label: '到达终点',
      point: last,
      distanceFromLegStart: distance,
      durationFromLegStartSeconds: input.durationSeconds,
    },
  ];
  return {
    id: input.id,
    mode: input.mode,
    quality: 'road',
    label: input.mode === 'taxi' ? '打车' : '步行',
    startLabel: '起点',
    endLabel: '终点',
    initialRoadLabel: input.initialRoadLabel,
    distance,
    durationSeconds: input.durationSeconds,
    points,
    actions,
    ...(input.speedLimitKmh !== undefined ? { speedLimitKmh: input.speedLimitKmh } : {}),
  };
}

function makeIndex(legs: RouteNavigationLeg[]): NavigationIndex {
  const plan: RouteNavigationPlan = {
    legs,
    distance: legs.reduce((total, leg) => total + leg.distance, 0),
    durationSeconds: legs.reduce((total, leg) => total + leg.durationSeconds, 0),
    referenceY: 64,
  };
  return buildNavigationIndex(plan);
}

/** 东西向直路：沿 +X 从 (0,0) 到 (length,0)，正东 heading = -90。 */
function straightWalkIndex(length: number, durationSeconds = length / 1.2): NavigationIndex {
  return makeIndex([
    makeLeg({
      id: 'walk',
      mode: 'walk',
      points: [
        [0, 0],
        [length, 0],
      ],
      durationSeconds,
      initialRoadLabel: '测试路',
    }),
  ]);
}

function straightTaxiIndex(length: number, durationSeconds = 100): NavigationIndex {
  return makeIndex([
    makeLeg({
      id: 'taxi',
      mode: 'taxi',
      points: [
        [0, 0],
        [length, 0],
      ],
      durationSeconds,
      initialRoadLabel: '测试路',
      speedLimitKmh: 60,
    }),
  ]);
}

/**
 * 步行 → 打车 → 步行 多 leg 路线（沿 +X 直行）：
 *   leg0 walk (0→100, 100m/100s)，leg1 taxi (100→400, 300m/30s)，leg2 walk (400→450, 50m/50s)。
 * 累计里程：0–100 / 100–400 / 400–450；总里程 450，总时长 180s；终点 (450,0)。
 */
function walkTaxiWalkIndex(): NavigationIndex {
  return makeIndex([
    makeLeg({
      id: 'origin-walk',
      mode: 'walk',
      points: [
        [0, 0],
        [100, 0],
      ],
      durationSeconds: 100,
      initialRoadLabel: '起点路',
    }),
    makeLeg({
      id: 'taxi',
      mode: 'taxi',
      points: [
        [100, 0],
        [400, 0],
      ],
      durationSeconds: 30,
      initialRoadLabel: '车程路',
      speedLimitKmh: 60,
    }),
    makeLeg({
      id: 'dest-walk',
      mode: 'walk',
      points: [
        [400, 0],
        [450, 0],
      ],
      durationSeconds: 50,
      initialRoadLabel: '终点路',
    }),
  ]);
}

function evalLive(
  prev: LiveProgressState | undefined,
  index: NavigationIndex,
  fix: { x: number; z: number; ageMs?: number; observedAt?: number | string; stale?: boolean },
  options?: LiveEvaluateOptions,
) {
  return evaluateLiveProgress(prev, index, fix, options);
}

// ---------------------------------------------------------------------------
// 1. 配置常量
// ---------------------------------------------------------------------------

test('live 配置常量：轮询/新鲜度/偏航滞回/到达/大跳/走反/语音/自动重算', () => {
  const config = LIVE_NAVIGATION_CONFIG;
  assert.equal(config.pollMs, 15_000);
  assert.equal(config.headingPollMs, 1_000);
  assert.equal(config.movingPollMs, 5_000);
  assert.equal(config.freshness.warnAfterMs, 20_000);
  assert.equal(config.freshness.staleAfterMs, 30_000);
  assert.deepEqual(config.offRoute.walk, { enterDistance: 16, exitDistance: 8 });
  assert.deepEqual(config.offRoute.taxi, { enterDistance: 30, exitDistance: 15 });
  assert.equal(config.offRoute.confirmFixes, 1);
  assert.equal(config.arrival.radius, 10);
  assert.equal(config.arrival.singleConfirmRadius, 5);
  assert.equal(config.arrival.confirmFixes, 2);
  assert.equal(config.projection.windowMeters, 150);
  assert.equal(config.jump.minDisplacement, 120);
  assert.equal(config.jump.minProgressDelta, 80);
  assert.equal(config.heading.minDisplacement, 4);
  assert.equal(config.wrongWay.minDisplacement, 4);
  assert.equal(config.wrongWay.confirmFixes, 1);
  assert.ok(config.speed.maxWalkKmh >= 30 && config.speed.maxTaxiKmh >= 120);
  assert.equal(config.speed.holdMs, 20_000);
  assert.equal(config.speed.samePositionEpsilon, 0.01);
  assert.equal(config.voiceSpeedRate.min, 0.25);
  assert.equal(config.voiceSpeedRate.max, 4);
  // 驾驶中自动重算优先：较快冷却、较短失败退避；成功重算不占用尝试预算。
  assert.equal(config.replan.cooldownMs, 10_000);
  assert.equal(config.replan.maxAttempts, 20);
  assert.equal(config.replan.windowMs, 300_000);
  assert.equal(config.replan.requestTimeoutMs, 15_000);
  assert.equal(config.replan.failureBackoffMs, 15_000);
  assert.ok(config.replan.failureBackoffMs > config.replan.cooldownMs);

  assert.deepEqual(getLiveOffRouteThresholds('walk'), { enterDistance: 16, exitDistance: 8 });
  assert.deepEqual(getLiveOffRouteThresholds('taxi'), { enterDistance: 30, exitDistance: 15 });
  assert.deepEqual(getLiveOffRouteThresholds(undefined), { enterDistance: 16, exitDistance: 8 });
  // 支持传入覆盖后的配置对象（调参/测试）。
  const custom = getLiveOffRouteThresholds('taxi', {
    ...config,
    offRoute: { ...config.offRoute, taxi: { enterDistance: 40, exitDistance: 20 } },
  });
  assert.deepEqual(custom, { enterDistance: 40, exitDistance: 20 });
});

// ---------------------------------------------------------------------------
// 2. 投影：直路 / 单点 / 空路线 / 重复点 / 走廊
// ---------------------------------------------------------------------------

test('projectLivePosition：直路投影、垂距、snapped、朝向、走廊与边界 clamp', () => {
  const index = straightWalkIndex(1000);
  const projection = projectLivePosition(index, { x: 250, z: 3 });
  assert.ok(projection);
  assert.equal(projection.distance, 250);
  assert.equal(projection.offRouteDistance, 3);
  assert.equal(projection.legIndex, 0);
  assert.equal(projection.onRoute, true);
  assert.deepEqual(projection.snapped, [250, 0]);
  // 与 getNavigationHeadingAtDistance 一致：正东为 -90。
  assert.equal(projection.heading, -90);

  // 支持 [x,z] 形式。
  const tupleProjection = projectLivePosition(index, [250, 3]);
  assert.ok(tupleProjection);
  assert.equal(tupleProjection.distance, 250);
  assert.equal(tupleProjection.offRouteDistance, 3);

  // 步行走廊默认 16（含边界）；超过 16 判离路线。
  assert.equal(projectLivePosition(index, { x: 250, z: 16 })?.onRoute, true);
  assert.equal(projectLivePosition(index, { x: 250, z: 16.01 })?.onRoute, false);

  // 离路线较远时仍返回路线上的最近点与垂距。
  const far = projectLivePosition(index, { x: 250, z: 25 });
  assert.equal(far?.distance, 250);
  assert.equal(far?.offRouteDistance, 25);
  assert.equal(far?.onRoute, false);

  // 起点之前 / 终点之后：距离 clamp 到 [0, totalDistance]，垂距如实计算。
  const before = projectLivePosition(index, { x: -50, z: 0 });
  assert.equal(before?.distance, 0);
  assert.equal(before?.offRouteDistance, 50);
  assert.deepEqual(before?.snapped, [0, 0]);
  const after = projectLivePosition(index, { x: 1200, z: 0 });
  assert.equal(after?.distance, 1000);
  assert.equal(after?.offRouteDistance, 200);
  assert.deepEqual(after?.snapped, [1000, 0]);
  assert.equal(after?.heading, -90);

  // 打车走廊 30；可用 corridorDistance 覆盖。
  assert.equal(projectLivePosition(index, { x: 250, z: 25 }, { mode: 'taxi' })?.onRoute, true);
  assert.equal(projectLivePosition(index, { x: 250, z: 25 })?.onRoute, false);
  assert.equal(projectLivePosition(index, { x: 250, z: 31 }, { mode: 'taxi' })?.onRoute, false);
  assert.equal(
    projectLivePosition(index, { x: 250, z: 25 }, { corridorDistance: 40 })?.onRoute,
    true,
  );
});

test('projectLivePosition：折线转角处的路线切线朝向（正东 -90 / 向 +Z -180）', () => {
  const corner = makeIndex([
    makeLeg({
      id: 'corner',
      mode: 'walk',
      points: [
        [0, 0],
        [100, 0],
        [100, 100],
      ],
      durationSeconds: 200,
    }),
  ]);
  const eastLeg = projectLivePosition(corner, { x: 50, z: 0 });
  assert.equal(eastLeg?.distance, 50);
  assert.equal(eastLeg?.heading, -90);
  assert.equal(eastLeg?.legIndex, 0);
  const northLeg = projectLivePosition(corner, { x: 100, z: 50 });
  assert.equal(northLeg?.distance, 150);
  assert.equal(northLeg?.heading, -180);
  assert.equal(northLeg?.legIndex, 0);
  // 靠近终点仍在第二段直线上：朝向 -180。
  assert.equal(projectLivePosition(corner, { x: 100, z: 90 })?.heading, -180);
  // 转角附近的点位仍投到最近折线（先去程后回程式直角都按垂距最近）。
  const atCorner = projectLivePosition(corner, { x: 100, z: 0 });
  assert.equal(atCorner?.distance, 100);
});

test('projectLivePosition：单点 / 空路线 / 无点 leg / 重复点 / 非法坐标容错', () => {
  // 单点 leg：投到该点，里程为 0，朝向 0。
  const single = makeIndex([
    makeLeg({ id: 'single', mode: 'walk', points: [[10, 20]], durationSeconds: 10 }),
  ]);
  const singleProjection = projectLivePosition(single, { x: 10, z: 24 });
  assert.ok(singleProjection);
  assert.equal(singleProjection.distance, 0);
  assert.equal(singleProjection.offRouteDistance, 4);
  assert.equal(singleProjection.onRoute, true);
  assert.deepEqual(singleProjection.snapped, [10, 20]);
  assert.equal(singleProjection.heading, 0);
  assert.equal(singleProjection.legIndex, 0);
  assert.equal(projectLivePosition(single, { x: 30, z: 20 })?.onRoute, false);

  // 空路线 → undefined（不抛错）。
  assert.equal(projectLivePosition(makeIndex([]), { x: 0, z: 0 }), undefined);
  // leg 没有有效点 → undefined。
  const noPoints = makeIndex([
    makeLeg({ id: 'no-points', mode: 'walk', points: [], durationSeconds: 10 }),
  ]);
  assert.equal(projectLivePosition(noPoints, { x: 1, z: 1 }), undefined);
  // 非法 fix 坐标 → undefined。
  const index = straightWalkIndex(100);
  assert.equal(projectLivePosition(index, { x: Number.NaN, z: 0 }), undefined);
  assert.equal(projectLivePosition(index, { x: 10, z: Number.POSITIVE_INFINITY }), undefined);

  // 重复点/零长线段：能正常投到实际折线，不产生 NaN。
  const duplicates = makeIndex([
    makeLeg({
      id: 'dup',
      mode: 'walk',
      points: [
        [0, 0],
        [0, 0],
        [100, 0],
        [100, 0],
      ],
      durationSeconds: 100,
    }),
  ]);
  const dupProjection = projectLivePosition(duplicates, { x: 50, z: 5 });
  assert.equal(dupProjection?.distance, 50);
  assert.equal(dupProjection?.offRouteDistance, 5);
  assert.deepEqual(dupProjection?.snapped, [50, 0]);
  assert.equal(dupProjection?.heading, -90);

  // 节点带非法坐标时过滤该点，剩余折线仍可投影。
  const dirty = makeIndex([
    makeLeg({
      id: 'dirty',
      mode: 'walk',
      points: [
        [0, 0],
        [100, 0],
      ],
      durationSeconds: 100,
    }),
  ]);
  dirty.legs[0]!.leg.points[1] = { x: Number.NaN, y: 64, z: Number.NaN };
  assert.equal(projectLivePosition(dirty, { x: 50, z: 0 })?.distance, 0);
});

// ---------------------------------------------------------------------------
// 3. 投影：折返/并行/hint 窗口
// ---------------------------------------------------------------------------

test('projectLivePosition：折返并行路段用 hint 窗口避免跳段；无 hint 全局投影；越界 hint 回退全局', () => {
  // 发夹折返：去程 z=0（0→300），U 形连接（300,0→300,4），回程 z=4（300→0）。
  // 总里程 604：去程 0–300，连接 300–304，回程 304–604。
  const index = makeIndex([
    makeLeg({
      id: 'hairpin',
      mode: 'walk',
      points: [
        [0, 0],
        [300, 0],
        [300, 4],
        [0, 4],
      ],
      durationSeconds: 604 / 1.2,
    }),
  ]);
  // 站在去程与回程之间但更靠近回程（距去程 2.5 格、距回程 1.5 格）。
  const fix = { x: 150, z: 2.5 };

  // 无 hint：全局投影选几何更近的回程（distance = 304 + 150 = 454）。
  const global = projectLivePosition(index, fix);
  assert.equal(global?.distance, 454);
  assert.equal(global?.offRouteDistance, 1.5);
  assert.deepEqual(global?.snapped, [150, 4]);
  assert.equal(global?.onRoute, true);

  // hint=150（在去程）：窗口 [0,300] 不覆盖回程，仍留在去程 150，避免跳到 454。
  const hinted = projectLivePosition(index, fix, { previousDistance: 150, windowMeters: 150 });
  assert.equal(hinted?.distance, 150);
  assert.equal(hinted?.offRouteDistance, 2.5);
  assert.deepEqual(hinted?.snapped, [150, 0]);
  assert.equal(hinted?.onRoute, true);

  // hint=454（在回程）：窗口 [304,604] 选中回程 454。
  const hintedBack = projectLivePosition(index, fix, { previousDistance: 454, windowMeters: 150 });
  assert.equal(hintedBack?.distance, 454);
  assert.equal(hintedBack?.offRouteDistance, 1.5);
  assert.deepEqual(hintedBack?.snapped, [150, 4]);

  // 窄窗口：hint=150、窗口 50 → 只在 [100,200] 内投影，仍为 150。
  const narrow = projectLivePosition(index, fix, { previousDistance: 150, windowMeters: 50 });
  assert.equal(narrow?.distance, 150);
  // 即使固定点在回程附近（离回程 5、离去程 9），hint 在去程时窗口仍不切到回程。
  const nearReturn = projectLivePosition(
    index,
    { x: 150, z: 9 },
    { previousDistance: 150, windowMeters: 150 },
  );
  assert.equal(nearReturn?.distance, 150);
  assert.equal(nearReturn?.offRouteDistance, 9);
  // 同一 fix 无 hint 时会选回程（离回程 5 < 离去程 9）。
  assert.equal(projectLivePosition(index, { x: 150, z: 9 })?.distance, 454);

  // 窗口只允许在 hint±window 内：修正点被 clamp 到窗口边界。
  const clamped = projectLivePosition(
    index,
    { x: 300, z: 0 },
    { previousDistance: 100, windowMeters: 50 },
  );
  assert.equal(clamped?.distance, 150);
  assert.equal(clamped?.offRouteDistance, 150);
  assert.equal(clamped?.onRoute, false);
  assert.deepEqual(clamped?.snapped, [150, 0]);

  // global: true 显式忽略 hint；越界 hint（窗口内无候选）自动回退全局。
  assert.equal(
    projectLivePosition(index, fix, { previousDistance: 150, global: true })?.distance,
    454,
  );
  assert.equal(
    projectLivePosition(index, fix, { previousDistance: 5000, windowMeters: 150 })?.distance,
    454,
  );
});

// ---------------------------------------------------------------------------
// 4. 投影：多 leg（步行 → 打车 → 步行）
// ---------------------------------------------------------------------------

test('projectLivePosition：多 leg 累计里程、接壤 legIndex、跨 leg 窗口与非连续几何', () => {
  const index = walkTaxiWalkIndex();
  const project = (x: number, z: number, options?: Parameters<typeof projectLivePosition>[2]) =>
    projectLivePosition(index, { x, z }, options);

  assert.equal(project(50, 0)?.distance, 50);
  assert.equal(project(50, 0)?.legIndex, 0);

  // 接壤点按 getNavigationView 规则切到下一 leg。
  const boundaryWalkToTaxi = project(100, 0);
  assert.equal(boundaryWalkToTaxi?.distance, 100);
  assert.equal(boundaryWalkToTaxi?.legIndex, 1);

  const inTaxi = project(250, 0);
  assert.equal(inTaxi?.distance, 250);
  assert.equal(inTaxi?.legIndex, 1);
  assert.equal(inTaxi?.heading, -90);

  assert.equal(project(399, 0)?.legIndex, 1);
  const boundaryTaxiToWalk = project(400, 0);
  assert.equal(boundaryTaxiToWalk?.distance, 400);
  assert.equal(boundaryTaxiToWalk?.legIndex, 2);
  assert.equal(project(430, 0)?.distance, 430);
  assert.equal(project(430, 0)?.legIndex, 2);
  assert.equal(project(450, 0)?.distance, 450);

  // hint 窗口跨 leg：hint=380、窗口 40 → 候选只来自 [340,420]，落在 taxi leg 的 390。
  const windowed = project(390, 0, { previousDistance: 380, windowMeters: 40 });
  assert.equal(windowed?.distance, 390);
  assert.equal(windowed?.legIndex, 1);

  // 非连续 leg（leg0 终点 (100,0) 与 leg1 起点 (120,0) 有 20 格间隙）：按各自折线投影取更近点。
  const gapped = makeIndex([
    makeLeg({
      id: 'g0',
      mode: 'walk',
      points: [
        [0, 0],
        [100, 0],
      ],
      durationSeconds: 100,
    }),
    makeLeg({
      id: 'g1',
      mode: 'walk',
      points: [
        [120, 0],
        [400, 0],
      ],
      durationSeconds: 280,
    }),
  ]);
  const gapProjection = projectLivePosition(gapped, { x: 115, z: 0 });
  assert.equal(gapProjection?.distance, 100);
  assert.deepEqual(gapProjection?.snapped, [120, 0]);
  assert.equal(gapProjection?.offRouteDistance, 5);
  assert.equal(gapProjection?.legIndex, 1);

  // 容错：leg 几何长度与 leg.distance 不一致时按比例映射到累计里程（与 action 的 leg.distance 口径一致）。
  const scaledLeg = makeLeg({
    id: 'scaled',
    mode: 'walk',
    points: [
      [0, 0],
      [50, 0],
    ],
    durationSeconds: 100,
  });
  scaledLeg.distance = 100;
  const scaledIndex = makeIndex([scaledLeg]);
  const scaledProjection = projectLivePosition(scaledIndex, { x: 25, z: 0 });
  assert.equal(scaledProjection?.distance, 50);
  assert.deepEqual(scaledProjection?.snapped, [25, 0]);
});

// ---------------------------------------------------------------------------
// 5. evaluate：基线与正常在途
// ---------------------------------------------------------------------------

test('evaluateLiveProgress：首帧建基线、前进更新进度/速度/朝向、状态可序列化且不修改入参', () => {
  const index = straightWalkIndex(1000);
  const first = evalLive(undefined, index, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });
  assert.equal(first.stale, false);
  assert.equal(first.freshness, 'fresh');
  assert.equal(first.fixAgeMs, 0);
  assert.equal(first.projection?.distance, 100);
  assert.equal(first.distance, 100);
  assert.equal(first.offRoute, false);
  assert.equal(first.offRouteDistance, 0);
  assert.equal(first.arrived, false);
  assert.equal(first.arrivalFixes, 0);
  assert.equal(first.suspectedWrongWay, false);
  assert.equal(first.jumped, false);
  assert.equal(first.enteredOffRoute, false);
  assert.equal(first.leftOffRoute, false);
  assert.equal(first.progressDecreased, false);
  assert.equal(first.speedKmh, undefined);
  assert.equal(first.heading, -90); // 首帧回退路线切线
  assert.equal(first.state.lastFix?.x, 100);
  assert.equal(first.state.lastFixAtMs, T0);
  assert.equal(first.state.distance, 100);
  assert.equal(first.state.arrived, false);

  // 状态是纯对象：JSON 往返一致。
  assert.deepEqual(JSON.parse(JSON.stringify(first.state)), first.state);

  // 用 createLiveProgressState() 作为初值：首帧同样只建基线，不算跳变。
  const withInitial = evalLive(
    createLiveProgressState(),
    index,
    { x: 100, z: 0, observedAt: T0 },
    { nowMs: T0 },
  );
  assert.equal(withInitial.distance, 100);
  assert.equal(withInitial.jumped, false);
  assert.equal(withInitial.speedKmh, undefined);

  // 前进 10 格 / 3s → 12 km/h，不触发大跳。
  const snapshot = JSON.parse(JSON.stringify(first.state));
  const second = evalLive(
    first.state,
    index,
    { x: 110, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(second.distance, 110);
  assert.equal(second.jumped, false);
  assert.equal(second.offRoute, false);
  assert.ok(Math.abs((second.speedKmh ?? 0) - 12) < 1e-9);
  assert.equal(second.state.speedKmh, second.speedKmh);
  assert.equal(second.heading, -90);
  assert.equal(second.state.lastFix?.x, 110);
  assert.equal(second.state.lastFixAtMs, T0 + 3000);
  assert.equal(second.progressDecreased, false);
  // 入参状态未被修改。
  assert.deepEqual(first.state, snapshot);

  // 第三帧轻微偏移：仍正常前进，不触发偏航。
  const third = evalLive(
    second.state,
    index,
    { x: 125, z: 3, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(third.distance, 125);
  assert.equal(third.offRoute, false);
  assert.equal(third.jumped, false);
  assert.equal(third.suspectedWrongWay, false);
  assert.ok(Math.abs((third.speedKmh ?? 0) - (Math.hypot(15, 3) / 3) * 3.6) < 1e-9); // 位移 hypot(15,3) / 3s ≈ 18.36 km/h
});

// ---------------------------------------------------------------------------
// 6. 偏航滞回（步行）
// ---------------------------------------------------------------------------

test('偏航判定（步行 16/8）：一次越过 16 格即进入；8 格以下退出；偏航中保留有效进度', () => {
  const index = straightWalkIndex(1000);
  const base = evalLive(undefined, index, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });
  assert.equal(base.distance, 100);

  // 垂距 20 > 16：立即进入偏航（不等第二个 fix），输出本次几何投影但进度保留在 100。
  const entered = evalLive(
    base.state,
    index,
    { x: 110, z: 20, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(entered.projection?.distance, 110);
  assert.equal(entered.projection?.offRouteDistance, 20);
  assert.equal(entered.offRoute, true);
  assert.equal(entered.enteredOffRoute, true);
  assert.equal(entered.leftOffRoute, false);
  assert.equal(entered.state.offRouteFixes, 1);
  assert.equal(entered.distance, 100);
  assert.equal(entered.state.distance, 100);
  assert.equal(entered.offRouteDistance, 20);
  assert.equal(entered.progressDecreased, false);
  assert.equal(entered.suspectedWrongWay, false);

  // 偏航中：仍离路线 25 格（> 8）→ 保持偏航，不推进进度。
  const stillOff = evalLive(
    entered.state,
    index,
    { x: 120, z: 25, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(stillOff.offRoute, true);
  assert.equal(stillOff.enteredOffRoute, false);
  assert.equal(stillOff.leftOffRoute, false);
  assert.equal(stillOff.distance, 100);
  assert.equal(stillOff.projection?.distance, 120);
  assert.equal(stillOff.offRouteDistance, 25);

  // 回到 10 格：已偏航时 10 > 退出阈值 8 → 仍保持偏航（滞回下沿，不因 ≤ 进入阈值就退出）。
  const hysteresis = evalLive(
    stillOff.state,
    index,
    { x: 130, z: 10, observedAt: T0 + 9000 },
    { nowMs: T0 + 9000 },
  );
  assert.equal(hysteresis.offRoute, true);
  assert.equal(hysteresis.leftOffRoute, false);
  assert.equal(hysteresis.distance, 100);
  assert.equal(hysteresis.offRouteDistance, 10);

  // 回到 7 格（≤ 8）：退出偏航并按新投影 seek。
  const back = evalLive(
    hysteresis.state,
    index,
    { x: 140, z: 7, observedAt: T0 + 12_000 },
    { nowMs: T0 + 12_000 },
  );
  assert.equal(back.offRoute, false);
  assert.equal(back.enteredOffRoute, false);
  assert.equal(back.leftOffRoute, true);
  assert.equal(back.state.offRouteFixes, 0);
  assert.equal(back.distance, 140);
  assert.equal(back.state.distance, 140);
  assert.equal(back.projection?.distance, 140);

  // 回到路线后正常前进。
  const resumed = evalLive(
    back.state,
    index,
    { x: 150, z: 0, observedAt: T0 + 15_000 },
    { nowMs: T0 + 15_000 },
  );
  assert.equal(resumed.offRoute, false);
  assert.equal(resumed.distance, 150);
  assert.equal(resumed.jumped, false);
});

// ---------------------------------------------------------------------------
// 7. 偏航滞回（打车 30/15）
// ---------------------------------------------------------------------------

test('偏航判定（打车 30/15）：20 格不算偏航，35 格立即进入，15 格以下退出', () => {
  const index = straightTaxiIndex(1000, 100);
  const base = evalLive(
    undefined,
    index,
    { x: 100, z: 0, observedAt: T0 },
    { nowMs: T0, mode: 'taxi' },
  );
  assert.equal(base.distance, 100);

  // 20 格：打车在 30 走廊内 → 直接采纳进度。
  const within = evalLive(
    base.state,
    index,
    { x: 110, z: 20, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000, mode: 'taxi' },
  );
  assert.equal(within.offRoute, false);
  assert.equal(within.state.offRouteFixes, 0);
  assert.equal(within.distance, 110);
  assert.equal(within.offRouteDistance, 20);

  // 对比：同样的 20 格在步行模式下（20 > 16）立即进入偏航。
  const walkIndex = straightWalkIndex(1000);
  const walkBase = evalLive(undefined, walkIndex, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });
  const walkOff = evalLive(
    walkBase.state,
    walkIndex,
    { x: 110, z: 20, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(walkOff.offRoute, true);
  assert.equal(walkOff.enteredOffRoute, true);
  assert.equal(walkOff.state.offRouteFixes, 1);
  assert.equal(walkOff.distance, 100);

  // 35 格（> 30）：一次确认即进入偏航，进度保留在 110。
  const entered = evalLive(
    within.state,
    index,
    { x: 110, z: 35, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000, mode: 'taxi' },
  );
  assert.equal(entered.offRoute, true);
  assert.equal(entered.enteredOffRoute, true);
  assert.equal(entered.state.offRouteFixes, 1);
  assert.equal(entered.distance, 110);
  assert.equal(entered.offRouteDistance, 35);

  // 32 格：仍 > 30 → 保持偏航，进度仍为 110。
  const stillOff = evalLive(
    entered.state,
    index,
    { x: 120, z: 32, observedAt: T0 + 9000 },
    { nowMs: T0 + 9000, mode: 'taxi' },
  );
  assert.equal(stillOff.offRoute, true);
  assert.equal(stillOff.enteredOffRoute, false);
  assert.equal(stillOff.leftOffRoute, false);
  assert.equal(stillOff.distance, 110);
  assert.equal(stillOff.projection?.distance, 120);

  // 18 格：> 退出阈值 15 → 仍偏航。
  const hysteresis = evalLive(
    stillOff.state,
    index,
    { x: 130, z: 18, observedAt: T0 + 12_000 },
    { nowMs: T0 + 12_000, mode: 'taxi' },
  );
  assert.equal(hysteresis.offRoute, true);
  assert.equal(hysteresis.leftOffRoute, false);
  assert.equal(hysteresis.distance, 110);

  // 12 格：≤ 15 → 退出偏航并 seek 到 140。
  const back = evalLive(
    hysteresis.state,
    index,
    { x: 140, z: 12, observedAt: T0 + 15_000 },
    { nowMs: T0 + 15_000, mode: 'taxi' },
  );
  assert.equal(back.offRoute, false);
  assert.equal(back.leftOffRoute, true);
  assert.equal(back.distance, 140);
  assert.equal(back.state.offRouteFixes, 0);
});

// ---------------------------------------------------------------------------
// 8. 陈旧 / 新鲜度边界
// ---------------------------------------------------------------------------

test('陈旧与新鲜度：20s/30s 边界；陈旧/离线不推进偏航、到达、进度、速度、朝向，状态原样保留', () => {
  const index = straightWalkIndex(1000);
  const base = evalLive(undefined, index, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });
  assert.equal(base.freshness, 'fresh');

  // 年龄边界：≤20s fresh；20–30s warn；>30s stale（ageMs 优先于 observedAt 与 nowMs 的差值）。
  const at = (ageMs: number) =>
    evalLive(
      base.state,
      index,
      { x: 101, z: 0, observedAt: T0 + 3000, ageMs },
      { nowMs: T0 + 3000 },
    );
  assert.equal(at(20_000).stale, false);
  assert.equal(at(20_000).freshness, 'fresh');
  assert.equal(at(20_001).stale, false);
  assert.equal(at(20_001).freshness, 'warn');
  assert.equal(at(30_000).stale, false);
  assert.equal(at(30_000).freshness, 'warn');
  assert.equal(at(30_001).stale, true);
  assert.equal(at(30_001).freshness, 'stale');
  assert.deepEqual(at(30_001).state, base.state);

  // observedAt 推导年龄（无 ageMs）：21s → warn；31s → stale。
  const oldWarn = evalLive(
    base.state,
    index,
    { x: 105, z: 0, observedAt: T0 + 3000 - 21_000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(oldWarn.stale, false);
  assert.equal(oldWarn.freshness, 'warn');
  assert.equal(oldWarn.fixAgeMs, 21_000);
  const oldStale = evalLive(
    base.state,
    index,
    { x: 105, z: 0, observedAt: T0 + 3000 - 31_000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(oldStale.stale, true);
  assert.equal(oldStale.freshness, 'stale');
  assert.equal(oldStale.fixAgeMs, 31_000);

  // fix.stale=true 强制陈旧；fix.stale=false 不能掩盖过期年龄。
  const forcedStale = evalLive(
    base.state,
    index,
    { x: 105, z: 0, observedAt: T0 + 3000, stale: true },
    { nowMs: T0 + 3000 },
  );
  assert.equal(forcedStale.stale, true);
  assert.deepEqual(forcedStale.state, base.state);
  const oldMarkedFresh = evalLive(
    base.state,
    index,
    { x: 105, z: 0, observedAt: T0 + 3000 - 40_000, stale: false },
    { nowMs: T0 + 3000 },
  );
  assert.equal(oldMarkedFresh.stale, true);
  assert.deepEqual(oldMarkedFresh.state, base.state);

  // 非法坐标按陈旧处理：不推进，投影为 undefined。
  const invalid = evalLive(
    base.state,
    index,
    { x: Number.NaN, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(invalid.stale, true);
  assert.equal(invalid.projection, undefined);
  assert.deepEqual(invalid.state, base.state);

  // observedAt 为 ISO 字符串：用于年龄与速度时间戳。
  const iso1 = evalLive(
    undefined,
    index,
    { x: 100, z: 0, observedAt: new Date(T0).toISOString() },
    { nowMs: T0 },
  );
  assert.equal(iso1.state.lastFixAtMs, T0);
  const iso2 = evalLive(
    iso1.state,
    index,
    { x: 112, z: 0, observedAt: new Date(T0 + 3000).toISOString() },
    { nowMs: T0 + 3000 },
  );
  assert.equal(iso2.stale, false);
  assert.equal(iso2.freshness, 'fresh');
  assert.ok(Math.abs((iso2.speedKmh ?? 0) - 14.4) < 1e-9); // 12m / 3s = 14.4 km/h
  const isoStale = evalLive(
    iso2.state,
    index,
    { x: 120, z: 0, observedAt: new Date(T0 + 3000 - 31_000).toISOString() },
    { nowMs: T0 + 3000 },
  );
  assert.equal(isoStale.stale, true);

  // 无时间信息且未传 nowMs：视为新鲜（年龄 0），不判陈旧。
  const noTime = evalLive(undefined, index, { x: 100, z: 0 });
  assert.equal(noTime.stale, false);
  assert.equal(noTime.freshness, 'fresh');
  assert.equal(noTime.fixAgeMs, 0);

  // 服务端可下发覆盖阈值（stage 会把 live.freshness 传进来）：按覆盖值判定 fresh/warn/stale。
  const overrideWarn = evalLive(
    base.state,
    index,
    { x: 105, z: 0, observedAt: T0 + 3000, ageMs: 1500 },
    { nowMs: T0 + 3000, warnAfterMs: 1000, staleAfterMs: 2000 },
  );
  assert.equal(overrideWarn.stale, false);
  assert.equal(overrideWarn.freshness, 'warn');
  const overrideStale = evalLive(
    base.state,
    index,
    { x: 105, z: 0, observedAt: T0 + 3000, ageMs: 2500 },
    { nowMs: T0 + 3000, warnAfterMs: 1000, staleAfterMs: 2000 },
  );
  assert.equal(overrideStale.stale, true);
  assert.equal(overrideStale.freshness, 'stale');
  assert.deepEqual(overrideStale.state, base.state);

  // 首帧即陈旧：不建立基线（无 lastFix、distance 保持 0），等新鲜 fix 再建基线。
  const staleFirst = evalLive(
    undefined,
    index,
    { x: 500, z: 0, observedAt: T0, ageMs: 31_000 },
    { nowMs: T0 },
  );
  assert.equal(staleFirst.stale, true);
  assert.equal(staleFirst.distance, 0);
  assert.equal(staleFirst.arrived, false);
  assert.equal(staleFirst.state.lastFix, undefined);
  assert.equal(staleFirst.state.lastFixAtMs, undefined);
  assert.equal(staleFirst.projection?.distance, 500); // 诊断投影
  const afterStaleFirst = evalLive(
    staleFirst.state,
    index,
    { x: 300, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(afterStaleFirst.stale, false);
  assert.equal(afterStaleFirst.distance, 300);
  assert.equal(afterStaleFirst.jumped, false); // 首帧只有诊断投影，不把 300 当跳变

  // 一次新鲜偏航 fix 即进入偏航；陈旧 fix 不推进、不退出偏航状态。
  const offPending = evalLive(
    base.state,
    index,
    { x: 110, z: 20, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(offPending.offRoute, true);
  assert.equal(offPending.enteredOffRoute, true);
  assert.equal(offPending.state.offRouteFixes, 1);
  const staleOff1 = evalLive(
    offPending.state,
    index,
    { x: 120, z: 25, observedAt: T0 + 6000, ageMs: 30_001 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(staleOff1.stale, true);
  assert.equal(staleOff1.offRoute, true);
  assert.equal(staleOff1.enteredOffRoute, false);
  assert.equal(staleOff1.distance, 100);
  assert.equal(staleOff1.speedKmh, undefined);
  assert.equal(staleOff1.heading, offPending.state.heading);
  assert.deepEqual(staleOff1.state, offPending.state);
  // 诊断投影仍按本次 fix 计算，但不用于推进。
  assert.equal(staleOff1.projection?.distance, 120);
  assert.equal(staleOff1.offRouteDistance, 25);
  const staleOff2 = evalLive(
    staleOff1.state,
    index,
    { x: 125, z: 26, observedAt: T0 + 9000, ageMs: 30_001 },
    { nowMs: T0 + 9000 },
  );
  assert.equal(staleOff2.offRoute, true);
  assert.equal(staleOff2.state.offRouteFixes, 1);
  assert.deepEqual(staleOff2.state, offPending.state);
  // 后续新鲜 fix 仍处于偏航（不再重复 triggered 进入事件），并继续累积偏航计数。
  const confirmed = evalLive(
    staleOff2.state,
    index,
    { x: 125, z: 26, observedAt: T0 + 12_000 },
    { nowMs: T0 + 12_000 },
  );
  assert.equal(confirmed.stale, false);
  assert.equal(confirmed.offRoute, true);
  assert.equal(confirmed.enteredOffRoute, false);
  assert.equal(confirmed.state.offRouteFixes, 1);
  assert.equal(confirmed.distance, 100);
  // 偏航已确认后收到陈旧 fix：偏航状态与进度保留，不退出也不推进。
  const staleWhileOff = evalLive(
    confirmed.state,
    index,
    { x: 150, z: 0, observedAt: T0 + 15_000, ageMs: 30_001 },
    { nowMs: T0 + 15_000 },
  );
  assert.equal(staleWhileOff.stale, true);
  assert.equal(staleWhileOff.offRoute, true);
  assert.equal(staleWhileOff.leftOffRoute, false);
  assert.equal(staleWhileOff.enteredOffRoute, false);
  assert.equal(staleWhileOff.distance, 100);
  assert.deepEqual(staleWhileOff.state, confirmed.state);

  // 陈旧不判到达：围栏内 1 次新鲜到达计数 + 陈旧 fix 不确认到达；后续新鲜 fix 才确认。
  const arrivalIndex = straightWalkIndex(500);
  const aBase = evalLive(undefined, arrivalIndex, { x: 450, z: 0, observedAt: T0 }, { nowMs: T0 });
  const a1 = evalLive(
    aBase.state,
    arrivalIndex,
    { x: 492, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(a1.arrivalFixes, 1);
  assert.equal(a1.arrived, false);
  const aStale = evalLive(
    a1.state,
    arrivalIndex,
    { x: 497, z: 0, observedAt: T0 + 6000, ageMs: 30_001 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(aStale.stale, true);
  assert.equal(aStale.arrived, false);
  assert.equal(aStale.arrivalFixes, 1);
  assert.deepEqual(aStale.state, a1.state);
  const a2 = evalLive(
    aStale.state,
    arrivalIndex,
    { x: 491, z: 0, observedAt: T0 + 9000 },
    { nowMs: T0 + 9000 },
  );
  assert.equal(a2.arrived, true);
  assert.equal(a2.arrivalFixes, 2);
});

// ---------------------------------------------------------------------------
// 9. 到达确认
// ---------------------------------------------------------------------------

test('到达确认：≤10 连续 2 次；≤5 一次确认；离开围栏重置；到达后状态冻结', () => {
  const index = straightWalkIndex(500);
  const base = evalLive(undefined, index, { x: 450, z: 0, observedAt: T0 }, { nowMs: T0 });
  assert.equal(base.arrivalFixes, 0);
  assert.equal(base.arrived, false);

  // 8.5 格：第 1 次计数，不确认。
  const r1 = evalLive(
    base.state,
    index,
    { x: 491.5, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(r1.arrived, false);
  assert.equal(r1.arrivalFixes, 1);
  assert.equal(r1.offRoute, false);
  assert.equal(r1.distance, 491.5);
  // 8 格：第 2 次 → 确认到达。
  const r2 = evalLive(
    r1.state,
    index,
    { x: 492, z: 0, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(r2.arrived, true);
  assert.equal(r2.arrivalFixes, 2);
  assert.equal(r2.state.arrived, true);
  assert.equal(r2.offRoute, false);
  assert.equal(r2.leftOffRoute, false);
  assert.equal(r2.distance, 492);
  assert.equal(r2.jumped, false);

  // ≤5 格：1 个新鲜 fix 即确认到达。
  const single = evalLive(
    base.state,
    index,
    { x: 496, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(single.arrived, true);
  assert.equal(single.arrivalFixes, 1);
  assert.equal(single.distance, 496);
  // 恰好 5 格也属于一次确认半径。
  const atFive = evalLive(
    base.state,
    index,
    { x: 495, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(atFive.arrived, true);
  assert.equal(atFive.arrivalFixes, 1);
  // 恰好 10 格属于到达围栏但非一次确认：需要 2 次。
  const atTen = evalLive(
    base.state,
    index,
    { x: 490, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(atTen.arrived, false);
  assert.equal(atTen.arrivalFixes, 1);
  // 10.5 格：围栏外，计数归零。
  const outside = evalLive(
    base.state,
    index,
    { x: 489.5, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(outside.arrived, false);
  assert.equal(outside.arrivalFixes, 0);

  // 离开围栏会重置连续计数。
  const first = evalLive(
    base.state,
    index,
    { x: 492, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(first.arrivalFixes, 1);
  const leftFence = evalLive(
    first.state,
    index,
    { x: 484, z: 0, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(leftFence.arrived, false);
  assert.equal(leftFence.arrivalFixes, 0);
  const again1 = evalLive(
    leftFence.state,
    index,
    { x: 492, z: 0, observedAt: T0 + 9000 },
    { nowMs: T0 + 9000 },
  );
  assert.equal(again1.arrived, false);
  assert.equal(again1.arrivalFixes, 1);
  const again2 = evalLive(
    again1.state,
    index,
    { x: 491, z: 0, observedAt: T0 + 12_000 },
    { nowMs: T0 + 12_000 },
  );
  assert.equal(again2.arrived, true);
  assert.equal(again2.arrivalFixes, 2);

  // 到达后不再偏航/重算/走反：后续 fix 直接返回 arrived=true，状态冻结。
  const frozen = evalLive(
    again2.state,
    index,
    { x: 200, z: 40, observedAt: T0 + 15_000 },
    { nowMs: T0 + 15_000 },
  );
  assert.equal(frozen.arrived, true);
  assert.equal(frozen.offRoute, false);
  assert.equal(frozen.enteredOffRoute, false);
  assert.equal(frozen.leftOffRoute, false);
  assert.equal(frozen.jumped, false);
  assert.equal(frozen.suspectedWrongWay, false);
  assert.equal(frozen.speedKmh, undefined);
  assert.equal(frozen.distance, again2.distance);
  assert.deepEqual(frozen.state, again2.state);

  // 到达后即使再来一个围栏内的新鲜 fix，也不会重复推进计数。
  const afterArrival = evalLive(
    again2.state,
    index,
    { x: 498, z: 0, observedAt: T0 + 15_000 },
    { nowMs: T0 + 15_000 },
  );
  assert.equal(afterArrival.arrived, true);
  assert.equal(afterArrival.arrivalFixes, 2);
  assert.deepEqual(afterArrival.state, again2.state);
});

test('到达优先于偏航：偏航中进入围栏仍可到达；≤5 格一次确认；到达时清除偏航', () => {
  const index = straightWalkIndex(500);
  const base = evalLive(undefined, index, { x: 450, z: 0, observedAt: T0 }, { nowMs: T0 });
  const off1 = evalLive(
    base.state,
    index,
    { x: 460, z: 20, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(off1.offRoute, true);
  assert.equal(off1.enteredOffRoute, true);
  assert.equal(off1.state.offRouteFixes, 1);
  const off2 = evalLive(
    off1.state,
    index,
    { x: 470, z: 25, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(off2.offRoute, true);
  assert.equal(off2.enteredOffRoute, false);
  assert.equal(off2.distance, 450);

  // (498, 8.5)：到终点直线距离 sqrt(4+72.25) ≈ 8.73 ≤ 10 → 到达计数 +1；
  // 但垂距 8.5 > 步行退出阈值 8 → 偏航保持，状态未到达。
  const fence = evalLive(
    off2.state,
    index,
    { x: 498, z: 8.5, observedAt: T0 + 9000 },
    { nowMs: T0 + 9000 },
  );
  assert.equal(fence.arrived, false);
  assert.equal(fence.arrivalFixes, 1);
  assert.equal(fence.offRoute, true);
  assert.equal(fence.leftOffRoute, false);
  assert.equal(fence.distance, 450);
  assert.equal(fence.projection?.offRouteDistance, 8.5);

  // (499, 7)：到终点约 7.07 ≤ 10 → 第 2 次确认到达，优先于偏航并清除偏航状态。
  const arrived = evalLive(
    fence.state,
    index,
    { x: 499, z: 7, observedAt: T0 + 12_000 },
    { nowMs: T0 + 12_000 },
  );
  assert.equal(arrived.arrived, true);
  assert.equal(arrived.arrivalFixes, 2);
  assert.equal(arrived.offRoute, false);
  assert.equal(arrived.leftOffRoute, true);
  assert.equal(arrived.enteredOffRoute, false);
  assert.equal(arrived.distance, 499);
  assert.equal(arrived.state.arrived, true);
  assert.equal(arrived.state.offRoute, false);
  assert.equal(arrived.state.offRouteFixes, 0);

  // 偏航中直接落进 ≤5 格：一次确认到达。
  const direct = evalLive(
    off2.state,
    index,
    { x: 499, z: 2, observedAt: T0 + 9000 },
    { nowMs: T0 + 9000 },
  );
  assert.equal(direct.arrived, true);
  assert.equal(direct.arrivalFixes, 1);
  assert.equal(direct.offRoute, false);
  assert.equal(direct.leftOffRoute, true);
  assert.equal(direct.distance, 499);
});

// ---------------------------------------------------------------------------
// 10. 多 leg 的实时评估
// ---------------------------------------------------------------------------

test('多 leg 实时评估：leg 切换、步行→打车大跳 seek、终点取最后 leg 末点', () => {
  const index = walkTaxiWalkIndex(); // 终点 (450,0)
  const start = evalLive(undefined, index, { x: 50, z: 0, observedAt: T0 }, { nowMs: T0 });
  assert.equal(start.projection?.legIndex, 0);
  assert.equal(start.distance, 50);
  assert.equal(start.heading, -90);

  // 从步行 leg 跳到打车 leg 中段（位移 250 > 120）：落在路线走廊内 → jumped、seek、不误判偏航。
  const jumped = evalLive(
    start.state,
    index,
    { x: 300, z: 2, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000, mode: 'taxi' },
  );
  assert.equal(jumped.jumped, true);
  assert.equal(jumped.offRoute, false);
  assert.equal(jumped.enteredOffRoute, false);
  assert.equal(jumped.distance, 300);
  assert.equal(jumped.projection?.legIndex, 1);
  assert.equal(jumped.offRouteDistance, 2);
  assert.equal(jumped.speedKmh, undefined);

  // 终点取最后 leg 的最后一点 (450,0)：(445,0) 距终点 5 格 → 一次确认到达。
  const nearEnd = evalLive(
    undefined,
    index,
    { x: 445, z: 0, observedAt: T0 },
    { nowMs: T0, mode: 'taxi' },
  );
  assert.equal(nearEnd.projection?.distance, 445);
  assert.equal(nearEnd.projection?.legIndex, 2);
  assert.equal(nearEnd.arrived, true);
  assert.equal(nearEnd.arrivalFixes, 1);
  assert.equal(nearEnd.distance, 445);

  // 终点不在中间 leg 的末点：(405,0) 距最终终点 45 格 → 不到达。
  const mid = evalLive(
    undefined,
    index,
    { x: 405, z: 0, observedAt: T0 },
    { nowMs: T0, mode: 'taxi' },
  );
  assert.equal(mid.projection?.legIndex, 2);
  assert.equal(mid.arrived, false);
  assert.equal(mid.arrivalFixes, 0);
});

// ---------------------------------------------------------------------------
// 11. 大跳 / 载具
// ---------------------------------------------------------------------------

test('载具大跳：位移 >120 且投影在走廊内 → jumped 沿路线 seek、不误判偏航、速度 undefined', () => {
  const index = straightWalkIndex(1000);
  const base = evalLive(undefined, index, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });

  // 位移 ~200 格、垂距 2 格（在步行走廊 16 内）：直接 seek 到 300。
  const jumped = evalLive(
    base.state,
    index,
    { x: 300, z: 2, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(jumped.jumped, true);
  assert.equal(jumped.offRoute, false);
  assert.equal(jumped.enteredOffRoute, false);
  assert.equal(jumped.leftOffRoute, false);
  assert.equal(jumped.distance, 300);
  assert.equal(jumped.state.distance, 300);
  assert.equal(jumped.state.offRouteFixes, 0);
  assert.equal(jumped.offRouteDistance, 2);
  assert.equal(jumped.suspectedWrongWay, false);
  assert.equal(jumped.progressDecreased, false);
  assert.equal(jumped.speedKmh, undefined);
  assert.equal(jumped.state.speedKmh, undefined);
  assert.equal(jumped.heading, (Math.atan2(-200, -2) * 180) / Math.PI);
  assert.equal(jumped.state.heading, jumped.heading);

  // 大跳后的下一帧恢复平常：不再 jumped，正常算速度。
  const next = evalLive(
    jumped.state,
    index,
    { x: 310, z: 2, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(next.jumped, false);
  assert.equal(next.offRoute, false);
  assert.equal(next.distance, 310);
  assert.ok(Math.abs((next.speedKmh ?? 0) - 12) < 1e-9);
  assert.equal(next.heading, -90);

  // 走廊边界：同一跳（位移 >120、垂距 20）在步行模式（16）不算走廊内 → 不 jumped、按偏航候选计数。
  const walkFar = evalLive(
    base.state,
    index,
    { x: 300, z: 20, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(walkFar.jumped, false);
  assert.equal(walkFar.offRoute, true);
  assert.equal(walkFar.enteredOffRoute, true);
  assert.equal(walkFar.state.offRouteFixes, 1);
  assert.equal(walkFar.distance, 100); // 不丢进度
  assert.equal(walkFar.projection?.distance, 300);
  assert.equal(walkFar.projection?.onRoute, false);
  assert.equal(walkFar.progressDecreased, false);

  // 打车模式（30）下同一跳在走廊内 → jumped 并 seek。
  const taxiIndex = straightTaxiIndex(1000, 100);
  const taxiBase = evalLive(
    undefined,
    taxiIndex,
    { x: 100, z: 0, observedAt: T0 },
    { nowMs: T0, mode: 'taxi' },
  );
  const taxiJump = evalLive(
    taxiBase.state,
    taxiIndex,
    { x: 300, z: 20, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000, mode: 'taxi' },
  );
  assert.equal(taxiJump.jumped, true);
  assert.equal(taxiJump.offRoute, false);
  assert.equal(taxiJump.distance, 300);
  assert.equal(taxiJump.projection?.onRoute, true);

  // 大跳且投影离路线很远（垂距 60 > 16）：jumped=false，按偏航逻辑；连续 2 个新鲜 fix 进入偏航，进度保留。
  const farBase = evalLive(undefined, index, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });
  const far1 = evalLive(
    farBase.state,
    index,
    { x: 300, z: 60, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(far1.jumped, false);
  assert.equal(far1.offRoute, true);
  assert.equal(far1.enteredOffRoute, true);
  assert.equal(far1.state.offRouteFixes, 1);
  assert.equal(far1.distance, 100);
  assert.equal(far1.offRouteDistance, 60);
  const far2 = evalLive(
    far1.state,
    index,
    { x: 310, z: 60, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(far2.jumped, false);
  assert.equal(far2.offRoute, true);
  assert.equal(far2.enteredOffRoute, false);
  assert.equal(far2.state.offRouteFixes, 1);
  assert.equal(far2.distance, 100);
  assert.equal(far2.projection?.distance, 310);
  assert.equal(far2.offRouteDistance, 60);
});

test('大跳：进度跳变 >80 也可触发（抄近路跨折返）；大跳清除偏航；大跳不误判走反', () => {
  // 发夹折返：去程 (0,0)→(100,0)，U 形连接，回程 (100,6)→(0,6)；总里程 206。
  // 玩家从去程 (60,0) 横穿 6 格到回程 (60,6)：位移仅 6 格，但投影进度从 60 跳到 146（+86 > 80）。
  const hairpin = makeIndex([
    makeLeg({
      id: 'hairpin',
      mode: 'walk',
      points: [
        [0, 0],
        [100, 0],
        [100, 6],
        [0, 6],
      ],
      durationSeconds: 206 / 1.2,
    }),
  ]);
  const base = evalLive(undefined, hairpin, { x: 60, z: 0, observedAt: T0 }, { nowMs: T0 });
  assert.equal(base.distance, 60);
  assert.equal(base.offRoute, false);
  const cut = evalLive(
    base.state,
    hairpin,
    { x: 60, z: 6, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(cut.projection?.distance, 146);
  assert.equal(cut.jumped, true);
  assert.equal(cut.offRoute, false);
  assert.equal(cut.enteredOffRoute, false);
  assert.equal(cut.distance, 146);
  assert.equal(cut.state.offRouteFixes, 0);
  assert.equal(cut.speedKmh, undefined);
  assert.equal(cut.suspectedWrongWay, false);
  assert.equal(cut.heading, -180); // 向 +Z 移动

  // 大跳清除已确认的偏航并 seek。
  const straight = straightWalkIndex(1000);
  const b = evalLive(undefined, straight, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });
  const o1 = evalLive(
    b.state,
    straight,
    { x: 110, z: 20, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  const o2 = evalLive(
    o1.state,
    straight,
    { x: 120, z: 25, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(o2.offRoute, true);
  const cleared = evalLive(
    o2.state,
    straight,
    { x: 500, z: 0, observedAt: T0 + 9000 },
    { nowMs: T0 + 9000 },
  );
  assert.equal(cleared.jumped, true);
  assert.equal(cleared.offRoute, false);
  assert.equal(cleared.leftOffRoute, true);
  assert.equal(cleared.enteredOffRoute, false);
  assert.equal(cleared.distance, 500);
  assert.equal(cleared.state.distance, 500);
  assert.equal(cleared.state.offRouteFixes, 0);
  assert.equal(cleared.state.offRoute, false);
  assert.equal(cleared.suspectedWrongWay, false);

  // 反方向大跳（500 → 300）：算 jumped + 进度回退，但不判“疑似走反”（跳变不是步行方向证据）。
  const bigBase = evalLive(undefined, straight, { x: 500, z: 0, observedAt: T0 }, { nowMs: T0 });
  const backJump = evalLive(
    bigBase.state,
    straight,
    { x: 300, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(backJump.jumped, true);
  assert.equal(backJump.distance, 300);
  assert.equal(backJump.progressDecreased, true);
  assert.equal(backJump.suspectedWrongWay, false);
  assert.equal(backJump.state.wrongWayFixes, 0);
  assert.equal(backJump.speedKmh, undefined);
  assert.equal(backJump.heading, 90); // 向西移动
});

test('大跳与到达：跳进围栏且新鲜可到达；只在围栏外的大跳不触发到达', () => {
  const index = straightWalkIndex(500);
  const base = evalLive(undefined, index, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });
  assert.equal(base.distance, 100);

  // 跳到 (480,0)：位移 380 > 120，离终点 20 格（围栏外）→ jumped 但不到达。
  const near = evalLive(
    base.state,
    index,
    { x: 480, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(near.jumped, true);
  assert.equal(near.arrived, false);
  assert.equal(near.arrivalFixes, 0);
  assert.equal(near.distance, 480);
  // 再走 17 格到 (497,0)（离终点 3 格 ≤5）→ 一次确认到达；已是普通移动，不再 jumped。
  const arriveNext = evalLive(
    near.state,
    index,
    { x: 497, z: 0, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(arriveNext.jumped, false);
  assert.equal(arriveNext.arrived, true);
  assert.equal(arriveNext.arrivalFixes, 1);
  assert.equal(arriveNext.distance, 497);

  // 直接跳到围栏内 (498,0)：位移大 + 围栏内 + 新鲜 → 到达优先（jumped 同时为 true，调用方先看 arrived）。
  const direct = evalLive(
    base.state,
    index,
    { x: 498, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(direct.jumped, true);
  assert.equal(direct.arrived, true);
  assert.equal(direct.arrivalFixes, 1);
  assert.equal(direct.distance, 498);
  assert.equal(direct.state.arrived, true);
  assert.equal(direct.state.distance, 498);
  assert.equal(direct.offRoute, false);
});

// ---------------------------------------------------------------------------
// 12. 疑似走反
// ---------------------------------------------------------------------------

test('疑似走反：反向位移 ≥4 格；回退/静止/小抖动/垂直移动不判；路线外与大跳不判', () => {
  const index = straightWalkIndex(1000);
  const base = evalLive(undefined, index, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });

  // 向西走 8 格（反向、位移 8 ≥ 4）：进度回退、方向与切线相反 → 疑似走反。
  const backward = evalLive(
    base.state,
    index,
    { x: 92, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(backward.suspectedWrongWay, true);
  assert.equal(backward.state.wrongWayFixes, 1);
  assert.equal(backward.jumped, false);
  assert.equal(backward.offRoute, false);
  assert.equal(backward.distance, 92);
  assert.equal(backward.progressDecreased, true);
  assert.equal(backward.heading, 90); // 向西移动
  assert.ok(Math.abs((backward.speedKmh ?? 0) - 9.6) < 1e-9);

  // 恢复前进：解除疑似并清零计数。
  const forward = evalLive(
    backward.state,
    index,
    { x: 100, z: 0, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(forward.suspectedWrongWay, false);
  assert.equal(forward.state.wrongWayFixes, 0);
  assert.equal(forward.progressDecreased, false);
  assert.equal(forward.heading, -90);

  // 轻微抖动（位移 0.5 < 4）：不判走反，朝向回退路线切线，进度不显著回退。
  const jitter = evalLive(
    base.state,
    index,
    { x: 99.6, z: 0.3, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(jitter.suspectedWrongWay, false);
  assert.equal(jitter.state.wrongWayFixes, 0);
  assert.equal(jitter.progressDecreased, false);
  assert.equal(jitter.jumped, false);
  assert.equal(jitter.heading, -90);

  // 后退 3 格（< 4）：进度有回退，但不满足最小位移 → 不判走反。
  const smallBack = evalLive(
    base.state,
    index,
    { x: 97, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(smallBack.suspectedWrongWay, false);
  assert.equal(smallBack.state.wrongWayFixes, 0);
  assert.equal(smallBack.progressDecreased, true);
  assert.equal(smallBack.distance, 97);

  // 垂直移动 6 格：方向与切线不相反、进度不变 → 不判走反；在走廊内，进度仍为 100。
  const sideways = evalLive(
    base.state,
    index,
    { x: 100, z: 6, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(sideways.suspectedWrongWay, false);
  assert.equal(sideways.offRoute, false);
  assert.equal(sideways.distance, 100);
  assert.equal(sideways.progressDecreased, false);
  assert.equal(sideways.heading, -180); // 向 +Z 移动

  // “进度明显回退”分支：位移 (-4, +12) 共 12.65 格，方向余弦 -0.316（未到 -0.5），但进度回退 4 ≥ 3 → 疑似。
  const diagonalBack = evalLive(
    base.state,
    index,
    { x: 96, z: 12, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(diagonalBack.projection?.offRouteDistance, 12);
  assert.equal(diagonalBack.offRoute, false);
  assert.equal(diagonalBack.distance, 96);
  assert.equal(diagonalBack.suspectedWrongWay, true);
  assert.equal(diagonalBack.progressDecreased, true);
  assert.equal(diagonalBack.state.wrongWayFixes, 1);

  // 路线外即使方向相反也不判走反：在走廊外时投影 onRoute=false。
  const offFar = evalLive(
    base.state,
    index,
    { x: 60, z: 40, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(offFar.projection?.onRoute, false);
  assert.equal(offFar.offRoute, true);
  assert.equal(offFar.enteredOffRoute, true);
  assert.equal(offFar.state.offRouteFixes, 1);
  assert.equal(offFar.suspectedWrongWay, false);
  assert.equal(offFar.state.wrongWayFixes, 0);
  // 确认偏航后继续反向移动：仍不判走反。
  const offConfirmed = evalLive(
    offFar.state,
    index,
    { x: 50, z: 40, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(offConfirmed.offRoute, true);
  assert.equal(offConfirmed.suspectedWrongWay, false);
  assert.equal(offConfirmed.state.wrongWayFixes, 0);
});

// ---------------------------------------------------------------------------
// 13. 朝向与速度
// ---------------------------------------------------------------------------

test('朝向：移动 ≥4 格用移动方向（atan2(-dx,-dz)），否则回退路线切线；静止不判走反', () => {
  const index = straightWalkIndex(1000);
  const base = evalLive(undefined, index, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });

  // 位移 0.5 < 4 → 回退路线切线 -90。
  const jitter = evalLive(
    base.state,
    index,
    { x: 100.4, z: 0.3, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(jitter.heading, -90);
  assert.equal(jitter.suspectedWrongWay, false);

  // 向 +Z 移动 10 格 → -180（同 getNavigationHeadingAtDistance 的 atan2 约定）。
  const north = evalLive(
    base.state,
    index,
    { x: 100, z: 10, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(north.heading, -180);
  assert.equal(north.suspectedWrongWay, false);

  // 向 -Z 移动 10 格 → 0（-0 归一化为 0）。
  const southBase = evalLive(undefined, index, { x: 100, z: 10, observedAt: T0 }, { nowMs: T0 });
  const south = evalLive(
    southBase.state,
    index,
    { x: 100, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(south.heading, 0);
  assert.equal(Object.is(south.heading, -0), false);

  // 向 +X 移动 12 格 → -90。
  const east = evalLive(
    base.state,
    index,
    { x: 112, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(east.heading, -90);
  assert.equal(east.progressDecreased, false);

  // 静止：位移 0 → 速度 0、朝向回退路线切线、不判走反。
  const still = evalLive(
    base.state,
    index,
    { x: 100, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(still.speedKmh, 0);
  assert.equal(still.heading, -90);
  assert.equal(still.distance, 100);
  assert.equal(still.suspectedWrongWay, false);
  assert.equal(still.state.wrongWayFixes, 0);

  // estimateLiveHeading 独立导出：位移不足回退 fallback；≥4 用移动方向；非法输入安全回退。
  assert.equal(estimateLiveHeading(undefined, { x: 0, z: 0 }, 45), 45);
  assert.equal(estimateLiveHeading(null, { x: 0, z: 0 }, 45), 45);
  assert.equal(estimateLiveHeading({ x: 0, z: 0 }, { x: 3, z: 0 }, 45), 45);
  assert.equal(estimateLiveHeading({ x: 0, z: 0 }, { x: 4, z: 0 }, 45), -90);
  assert.equal(estimateLiveHeading({ x: 0, z: 0 }, { x: -4, z: 0 }, 45), 90);
  assert.equal(estimateLiveHeading({ x: 0, z: 0 }, { x: 0, z: 4 }, 45), -180);
  assert.equal(estimateLiveHeading({ x: 0, z: 0 }, { x: 0, z: -4 }, 45), 0);
  assert.equal(estimateLiveHeading({ x: 0, z: 0 }, { x: 4, z: 0 }, Number.NaN), -90);
  assert.equal(estimateLiveHeading({ x: 0, z: 0 }, { x: 4, z: 0 }, 45, 10), 45);
  assert.equal(estimateLiveHeading({ x: 0, z: 0 }, { x: 10, z: 0 }, 45, 10), -90);
});

test('速度估算：observedAt / ageMs 间隔、异常间隔与大跳返回 undefined、按 mode clamp', () => {
  const index = straightWalkIndex(1000);
  const taxiIndex = straightTaxiIndex(1000, 100);
  const base = evalLive(undefined, index, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });
  const taxiBase = evalLive(
    undefined,
    taxiIndex,
    { x: 100, z: 0, observedAt: T0 },
    { nowMs: T0, mode: 'taxi' },
  );

  // 出租车 45m / 3s = 54 km/h；位移/进度 45 < 80，不算大跳。
  const taxiMove = evalLive(
    taxiBase.state,
    taxiIndex,
    { x: 145, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000, mode: 'taxi' },
  );
  assert.equal(taxiMove.jumped, false);
  assert.ok(Math.abs((taxiMove.speedKmh ?? 0) - 54) < 1e-9);
  assert.equal(taxiMove.heading, -90);

  // 仅 ageMs（nowMs - ageMs 作为 fix 时间）：两次 ageMs=3000、nowMs 相差 3000 → 间隔 3s。
  const ageBase = evalLive(
    undefined,
    taxiIndex,
    { x: 100, z: 0, ageMs: 3000 },
    { nowMs: T0, mode: 'taxi' },
  );
  assert.equal(ageBase.state.lastFixAtMs, T0 - 3000);
  const ageMove = evalLive(
    ageBase.state,
    taxiIndex,
    { x: 145, z: 0, ageMs: 3000 },
    { nowMs: T0 + 3000, mode: 'taxi' },
  );
  assert.ok(Math.abs((ageMove.speedKmh ?? 0) - 54) < 1e-9);

  // 间隔 < 500ms → undefined；间隔 0 → undefined。
  const tooFast = evalLive(
    taxiBase.state,
    taxiIndex,
    { x: 105, z: 0, observedAt: T0 + 400 },
    { nowMs: T0 + 400, mode: 'taxi' },
  );
  assert.equal(tooFast.speedKmh, undefined);
  const sameTime = evalLive(
    taxiBase.state,
    taxiIndex,
    { x: 105, z: 0, observedAt: T0 },
    { nowMs: T0, mode: 'taxi' },
  );
  assert.equal(sameTime.speedKmh, undefined);

  // 间隔 121s > 120s → undefined（当前 fix 年龄 0 仍新鲜；位移 50、进度 50 < 80 不算大跳）。
  const tooLong = evalLive(
    taxiBase.state,
    taxiIndex,
    { x: 150, z: 0, observedAt: T0 + 121_000 },
    { nowMs: T0 + 121_000, mode: 'taxi' },
  );
  assert.equal(tooLong.stale, false);
  assert.equal(tooLong.jumped, false);
  assert.equal(tooLong.speedKmh, undefined);

  // 步行上限 clamp：70m / 3s = 84 km/h → 30；进度跳变 70 < 80、位移 70 < 120 → 不算大跳。
  const walkFast = evalLive(
    base.state,
    index,
    { x: 170, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(walkFast.jumped, false);
  assert.equal(walkFast.speedKmh, 30);

  // 打车上限 clamp：75m / 1s = 270 km/h → 200；进度 75 < 80 → 不算大跳。
  const taxiFast = evalLive(
    taxiBase.state,
    taxiIndex,
    { x: 175, z: 0, observedAt: T0 + 1000 },
    { nowMs: T0 + 1000, mode: 'taxi' },
  );
  assert.equal(taxiFast.jumped, false);
  assert.equal(taxiFast.speedKmh, 200);

  // 负 speed 不会出现：clamp 下限 0（构造逆时间不应产生负速度）。
  const clockSkew = evalLive(
    base.state,
    index,
    { x: 110, z: 0, observedAt: T0 - 1000 },
    { nowMs: T0 + 3000 },
  );
  assert.equal(clockSkew.speedKmh, undefined); // interval = -1000 → 异常

  // 位置源刷新快于实际坐标更新：同一坐标重复返回时沿用上次速度，超过 holdMs 才归零。
  const moved = evalLive(
    base.state,
    index,
    { x: 110, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.ok(Math.abs((moved.speedKmh ?? 0) - 12) < 1e-9);
  const repeated = evalLive(
    moved.state,
    index,
    { x: 110, z: 0, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.equal(repeated.speedKmh, moved.speedKmh);
  assert.equal(repeated.state.lastMoveAtMs, T0 + 3000);
  const expired = evalLive(
    repeated.state,
    index,
    { x: 110, z: 0, observedAt: T0 + 23_001 },
    { nowMs: T0 + 23_001 },
  );
  assert.equal(expired.speedKmh, 0);
  assert.equal(expired.state.lastMoveAtMs, T0 + 23_001);
  const resumed = evalLive(
    expired.state,
    index,
    { x: 120, z: 0, observedAt: T0 + 26_001 },
    { nowMs: T0 + 26_001 },
  );
  assert.ok(Math.abs((resumed.speedKmh ?? 0) - 12) < 1e-9);
});

test('实时速度惯性显示：无样本为 0、不拿路线配速；随间隔衰减，20s 归零', () => {
  const index = straightWalkIndex(1000);
  const base = evalLive(undefined, index, { x: 100, z: 0, observedAt: T0 }, { nowMs: T0 });
  // 从未有速度样本：显示 0，不再回退路线物理车速。
  assert.equal(getLiveInertiaSpeedKmh(base.state, T0), 0);
  assert.equal(getLiveInertiaSpeedKmh(undefined, T0), 0);

  const moved = evalLive(
    base.state,
    index,
    { x: 110, z: 0, observedAt: T0 + 3000 },
    { nowMs: T0 + 3000 },
  );
  assert.ok(Math.abs((moved.state.speedKmh ?? 0) - 12) < 1e-9); // 10 格 / 3s = 12 km/h
  assert.equal(getLiveInertiaSpeedKmh(moved.state, T0 + 3000), 12);
  // 10s 后衰减一半，20s 归零。
  assert.equal(getLiveInertiaSpeedKmh(moved.state, T0 + 13_000), 6);
  assert.equal(getLiveInertiaSpeedKmh(moved.state, T0 + 23_000), 0);

  // 重复坐标：lastMoveAt 不刷新，速度按距离上次真实位移的时间衰减。
  const duplicate = evalLive(
    moved.state,
    index,
    { x: 110, z: 0, observedAt: T0 + 6000 },
    { nowMs: T0 + 6000 },
  );
  assert.ok(Math.abs((duplicate.state.speedKmh ?? 0) - 12) < 1e-9);
  assert.ok(Math.abs(getLiveInertiaSpeedKmh(duplicate.state, T0 + 9000) - 8.4) < 1e-9);
});

test('实时视觉外推：20 秒上限与线性减速、沿路径方向、新位置平滑修正、最短角度', () => {
  const start = { x: 0, z: 0, heading: 170, distance: 0 };
  const velocity = { x: 10, z: 0, distance: 10 };
  const motion = updateLiveVisualMotion(null, {
    point: start,
    velocity,
    nowMs: 0,
    snap: true,
  });
  assert.deepEqual(sampleLiveVisualMotion(motion, 0), start);

  // 5s：v(t) = 10 * (1 - t/20)，行进秒数 = t - t²/(2*20) = 5 - 25/40。
  const five = sampleLiveVisualMotion(motion, 5000)!;
  const fiveSeconds = 5 - 25 / 40;
  assert.ok(Math.abs(five.x - 10 * fiveSeconds) < 1e-9);
  assert.ok(Math.abs(five.distance - 10 * fiveSeconds) < 1e-9);

  // 20s 上限 + 20s 线性减速到 0：之后不再移动。
  const twenty = sampleLiveVisualMotion(motion, 20_000)!;
  assert.ok(Math.abs(twenty.x - 10 * (20 - 400 / 40)) < 1e-9);
  assert.equal(sampleLiveVisualMotion(motion, 25_000)!.x, twenty.x);

  // 新位置到达：先保持视觉连续，再用 600ms 修正到实际位置并继续外推。
  const actual = { x: 200, z: 10, heading: -170, distance: 200 };
  const previousSample = sampleLiveVisualMotion(motion, 6000)!;
  const nextMotion = updateLiveVisualMotion(motion, {
    point: actual,
    velocity,
    nowMs: 6000,
  });
  const atUpdate = sampleLiveVisualMotion(nextMotion, 6000)!;
  assert.ok(Math.abs(atUpdate.x - previousSample.x) < 1e-9);
  assert.ok(Math.abs(atUpdate.z - previousSample.z) < 1e-9);
  assert.ok(Math.abs(atUpdate.distance - previousSample.distance) < 1e-9);
  assert.equal(atUpdate.heading, previousSample.heading);
  // 600ms 后修正归零，朝向完成最短路径过渡。
  const afterCorrection = sampleLiveVisualMotion(nextMotion, 6600)!;
  assert.ok(Math.abs(afterCorrection.x - (actual.x + 10 * (0.6 - 0.36 / 40))) < 1e-9);
  assert.equal(afterCorrection.heading, -170);

  const snap = updateLiveVisualMotion(motion, {
    point: actual,
    velocity: { x: 0, z: 0, distance: 0 },
    nowMs: 6000,
    snap: true,
  });
  assert.deepEqual(sampleLiveVisualMotion(snap, 6000), actual);
  assert.equal(sampleLiveVisualMotion(null, 0), null);

  // 朝向插值走最短路径。
  assert.equal(interpolateHeading(170, -170, 0.5), 180);
  assert.equal(interpolateHeading(-170, 170, 0.5), -180);
  assert.equal(interpolateHeading(10, 20, 0), 10);
  assert.equal(interpolateHeading(10, 20, 1), 20);

  // 外推方向：在路线上用规划路径切线（平行于规划路径），偏航时才退回实际朝向。
  assert.equal(resolveLiveVisualHeading(170, -90, false), -90);
  assert.equal(resolveLiveVisualHeading(170, -90, true), 170);
  assert.equal(resolveLiveVisualHeading(170, undefined, false), 170);
  assert.equal(resolveLiveVisualHeading(Number.NaN, -90, false), -90);

  // 36 km/h = 10 格/秒；-90° 指向 +X。
  const east = createLiveVisualVelocity(36, -90, 1);
  assert.ok(Math.abs(east.x - 10) < 1e-9);
  assert.ok(Math.abs(east.z) < 1e-9);
  assert.equal(east.distance, 10);
  assert.equal(createLiveVisualVelocity(undefined, 0, 1).x, 0);

  // 上游 heading 优先，旧 rotationRadians 仍按导航约定换算，缺失则回退路线/位移朝向。
  assert.equal(hasLiveLocationHeading({ heading: -90 }), true);
  assert.equal(hasLiveLocationHeading({ rotationRadians: Math.PI / 2 }), true);
  assert.equal(hasLiveLocationHeading({}), false);
  assert.equal(resolveLiveLocationHeading({ heading: -90 }, 12), -90);
  assert.equal(resolveLiveLocationHeading({ rotationRadians: Math.PI / 2 }, 12), -90);
  assert.equal(resolveLiveLocationHeading({}, 12), 12);
});

// ---------------------------------------------------------------------------
// 14. 剩余分钟 & 语音倍率
// ---------------------------------------------------------------------------

test('getLiveRemainingMinutes：与 HUD 比例法一致（ceil(剩余/总时长×总分钟)，最小 1；总时长 0 回退 fallback）', () => {
  // 单 leg：720m / 600s，总分钟 10。
  const single = makeIndex([
    makeLeg({
      id: 'walk',
      mode: 'walk',
      points: [
        [0, 0],
        [720, 0],
      ],
      durationSeconds: 600,
    }),
  ]);
  assert.equal(getLiveRemainingMinutes(single, 0, 10), 10);
  assert.equal(getLiveRemainingMinutes(single, 360, 10), 5);
  assert.equal(getLiveRemainingMinutes(single, 100, 10), 9); // ceil(516.67/600*10)=ceil(8.611)
  assert.equal(getLiveRemainingMinutes(single, 720, 10), 1); // 最小 1
  assert.equal(getLiveRemainingMinutes(single, 900, 10), 1); // 超界 clamp
  assert.equal(getLiveRemainingMinutes(single, -50, 10), 10); // 负距离 clamp 到 0
  assert.equal(getLiveRemainingMinutes(single, 0), 1); // 默认 fallback=1

  // 多 leg：walk 100m/100s → taxi 300m/30s → walk 100m/100s；总 500m / 230s，fallback=4 分钟。
  const multi = makeIndex([
    makeLeg({
      id: 'w0',
      mode: 'walk',
      points: [
        [0, 0],
        [100, 0],
      ],
      durationSeconds: 100,
    }),
    makeLeg({
      id: 't',
      mode: 'taxi',
      points: [
        [100, 0],
        [400, 0],
      ],
      durationSeconds: 30,
    }),
    makeLeg({
      id: 'w1',
      mode: 'walk',
      points: [
        [400, 0],
        [500, 0],
      ],
      durationSeconds: 100,
    }),
  ]);
  assert.equal(getLiveRemainingMinutes(multi, 0, 4), 4);
  assert.equal(getLiveRemainingMinutes(multi, 100, 4), 3); // 剩余 130/230*4=2.26 → 3
  assert.equal(getLiveRemainingMinutes(multi, 250, 4), 2); // 剩余 115/230*4=2 → 2
  assert.equal(getLiveRemainingMinutes(multi, 400, 4), 2); // 剩余 100/230*4=1.74 → 2
  assert.equal(getLiveRemainingMinutes(multi, 500, 4), 1);

  // totalElapsed = 0：返回 fallback。
  const zeroElapsed = makeIndex([
    makeLeg({
      id: 'zero',
      mode: 'walk',
      points: [
        [0, 0],
        [100, 0],
      ],
      durationSeconds: 0,
    }),
  ]);
  assert.equal(getLiveRemainingMinutes(zeroElapsed, 0, 7), 7);
  assert.equal(getLiveRemainingMinutes(zeroElapsed, 50, 7), 7);
  assert.equal(getLiveRemainingMinutes(makeIndex([]), 0, 7), 7);
  assert.equal(getLiveRemainingMinutes(makeIndex([]), 0), 1);
});

test('getLiveVoiceSpeedRate：实际速度/当前 leg 规划均速，clamp 0.25–4；无速度 1；静止 0.25', () => {
  // 步行 leg：720m / 600s → 规划 4.32 km/h。
  const walk = makeIndex([
    makeLeg({
      id: 'walk',
      mode: 'walk',
      points: [
        [0, 0],
        [720, 0],
      ],
      durationSeconds: 600,
    }),
  ]);
  assert.equal(getLiveVoiceSpeedRate(walk, 0, 4.32), 1);
  assert.ok(Math.abs(getLiveVoiceSpeedRate(walk, 0, 8.64) - 2) < 1e-9);
  assert.ok(Math.abs(getLiveVoiceSpeedRate(walk, 0, 2.16) - 0.5) < 1e-9);
  assert.equal(getLiveVoiceSpeedRate(walk, 0, 0), 0.25); // 静止 → 下限
  assert.equal(getLiveVoiceSpeedRate(walk, 0, 0.5), 0.25); // 0.5/4.32≈0.116 → clamp 下限
  assert.equal(getLiveVoiceSpeedRate(walk, 0, 100), 4); // 23.1 → clamp 上限
  assert.equal(getLiveVoiceSpeedRate(walk, 0, undefined), 1);
  assert.equal(getLiveVoiceSpeedRate(walk, 0, Number.NaN), 1);
  assert.equal(getLiveVoiceSpeedRate(walk, 0, Number.POSITIVE_INFINITY), 1);

  // 打车 leg：1000m / 100s → 规划 36 km/h。
  const taxi = makeIndex([
    makeLeg({
      id: 'taxi',
      mode: 'taxi',
      points: [
        [0, 0],
        [1000, 0],
      ],
      durationSeconds: 100,
    }),
  ]);
  assert.ok(Math.abs(getLiveVoiceSpeedRate(taxi, 500, 54) - 1.5) < 1e-9);
  assert.ok(Math.abs(getLiveVoiceSpeedRate(taxi, 500, 18) - 0.5) < 1e-9);
  assert.equal(getLiveVoiceSpeedRate(taxi, 500, 0), 0.25);
  assert.equal(getLiveVoiceSpeedRate(taxi, 500, undefined), 1);

  // 多 leg：按当前 leg 的规划均速；接壤点按 getNavigationView 规则切到下一 leg。
  const multi = makeIndex([
    makeLeg({
      id: 'w0',
      mode: 'walk',
      points: [
        [0, 0],
        [100, 0],
      ],
      durationSeconds: 100,
    }), // 3.6 km/h
    makeLeg({
      id: 't',
      mode: 'taxi',
      points: [
        [100, 0],
        [1100, 0],
      ],
      durationSeconds: 100,
    }), // 36 km/h
    makeLeg({
      id: 'w1',
      mode: 'walk',
      points: [
        [1100, 0],
        [1200, 0],
      ],
      durationSeconds: 100,
    }), // 3.6 km/h
  ]);
  assert.ok(Math.abs(getLiveVoiceSpeedRate(multi, 50, 7.2) - 2) < 1e-6); // 步行 leg
  assert.ok(Math.abs(getLiveVoiceSpeedRate(multi, 100, 36) - 1) < 1e-6); // 接壤点切到打车 leg
  assert.ok(Math.abs(getLiveVoiceSpeedRate(multi, 500, 54) - 1.5) < 1e-6);
  assert.ok(Math.abs(getLiveVoiceSpeedRate(multi, 1150, 7.2) - 2) < 1e-6); // 终点步行 leg
  assert.ok(Math.abs(getLiveVoiceSpeedRate(multi, 1200, 7.2) - 2) < 1e-6);

  // 无规划速度（duration=0）或空路线 → 1。
  const noPace = makeIndex([
    makeLeg({
      id: 'no-pace',
      mode: 'walk',
      points: [
        [0, 0],
        [100, 0],
      ],
      durationSeconds: 0,
    }),
  ]);
  assert.equal(getLiveVoiceSpeedRate(noPace, 0, 10), 1);
  assert.equal(getLiveVoiceSpeedRate(makeIndex([]), 0, 10), 1);
});

// ---------------------------------------------------------------------------
// 15. 重算 mode 选择
// ---------------------------------------------------------------------------

test('pickLiveReplanMode：步行方案始终 walk；打车方案按当前 leg 及之后是否含 taxi；空路线回退 fallback', () => {
  const walkOnly = straightWalkIndex(500);
  assert.equal(pickLiveReplanMode(walkOnly, 0, 'taxi'), 'walk');
  assert.equal(pickLiveReplanMode(walkOnly, 250, 'taxi'), 'walk');
  assert.equal(pickLiveReplanMode(walkOnly, 500, 'taxi'), 'walk');

  const taxiOnly = straightTaxiIndex(500, 50);
  assert.equal(pickLiveReplanMode(taxiOnly, 0), 'taxi');
  assert.equal(pickLiveReplanMode(taxiOnly, 250, 'walk'), 'taxi');
  assert.equal(pickLiveReplanMode(taxiOnly, 500, 'walk'), 'taxi'); // 当前仍在最后打车 leg

  // 步行 → 打车 → 步行：leg0 0–100，leg1 100–400，leg2 400–450。
  const multi = walkTaxiWalkIndex();
  assert.equal(pickLiveReplanMode(multi, 0), 'taxi'); // 起点步行 leg：之后还有打车
  assert.equal(pickLiveReplanMode(multi, 50, 'walk'), 'taxi');
  assert.equal(pickLiveReplanMode(multi, 99.9, 'walk'), 'taxi');
  assert.equal(pickLiveReplanMode(multi, 100, 'walk'), 'taxi'); // 接壤切到打车 leg
  assert.equal(pickLiveReplanMode(multi, 250, 'walk'), 'taxi'); // 车程中
  assert.equal(pickLiveReplanMode(multi, 399, 'walk'), 'taxi');
  assert.equal(pickLiveReplanMode(multi, 400, 'taxi'), 'walk'); // 下车后的终点步行 leg
  assert.equal(pickLiveReplanMode(multi, 420, 'taxi'), 'walk');
  assert.equal(pickLiveReplanMode(multi, 450, 'taxi'), 'walk');
  assert.equal(pickLiveReplanMode(multi, Number.NaN, 'taxi'), 'taxi'); // 非法距离按 0 处理

  // 空路线回退 fallbackMode（缺省 walk）。
  const empty = makeIndex([]);
  assert.equal(pickLiveReplanMode(empty, 0), 'walk');
  assert.equal(pickLiveReplanMode(empty, 0, 'walk'), 'walk');
  assert.equal(pickLiveReplanMode(empty, 0, 'taxi'), 'taxi');

  // 两个模块导出的 pickLiveReplanMode 为同一实现（方便只引一个模块）。
  assert.equal(pickLiveReplanModeFromReplan, pickLiveReplanMode);
});

// ---------------------------------------------------------------------------
// 16. 自动重规划策略：冷却 / 5 分钟次数 / 在途 / 失败退避
// ---------------------------------------------------------------------------

test('自动重规划：驾驶优先的冷却/失败退避，成功清零尝试预算', () => {
  const initial = createLiveReplanState();
  assert.deepEqual(initial, { attempts: [], replanning: false });

  const freshGate = canTriggerLiveReplan(initial, { nowMs: T0 });
  assert.equal(freshGate.allowed, true);
  assert.equal(freshGate.reason, undefined);
  assert.equal(freshGate.attemptsInWindow, 0);
  assert.equal(freshGate.remainingMs, 0);
  assert.equal(freshGate.retryAtMs, T0);

  // 第 1 次尝试：记录后进入在途（replanning=true），入参不被修改。
  const attempt1 = recordLiveReplanAttempt(initial, T0);
  assert.deepEqual(initial, { attempts: [], replanning: false });
  assert.deepEqual(attempt1.attempts, [T0]);
  assert.equal(attempt1.lastAttemptAt, T0);
  assert.equal(attempt1.replanning, true);
  assert.deepEqual(JSON.parse(JSON.stringify(attempt1)), attempt1);

  // 在途期间不重复触发（即使冷却已过）。
  const whileReplanning = canTriggerLiveReplan(attempt1, { nowMs: T0 + 20_000 });
  assert.equal(whileReplanning.allowed, false);
  assert.equal(whileReplanning.reason, 'replanning');
  assert.equal(whileReplanning.attemptsInWindow, 1);
  // options.replanning 可覆盖 state.replanning（例如调用方用独立 ref 跟踪在途）。
  const cooling = canTriggerLiveReplan(attempt1, { nowMs: T0 + 1000, replanning: false });
  assert.equal(cooling.allowed, false);
  assert.equal(cooling.reason, 'cooldown');
  assert.equal(cooling.remainingMs, 9_000);
  assert.equal(cooling.retryAtMs, T0 + 10_000);

  // 成功：清除在途、失败退避与尝试预算；冷却从上次尝试起算。
  const success1 = recordLiveReplanSuccess(attempt1, T0 + 5000);
  assert.equal(success1.replanning, false);
  assert.equal(success1.lastSuccessAt, T0 + 5000);
  assert.deepEqual(success1.attempts, []);
  assert.equal('lastFailureAt' in success1, false);
  assert.deepEqual(JSON.parse(JSON.stringify(success1)), success1);
  assert.equal(canTriggerLiveReplan(success1, { nowMs: T0 + 9_999 }).allowed, false);
  assert.equal(canTriggerLiveReplan(success1, { nowMs: T0 + 9_999 }).remainingMs, 1);
  assert.equal(canTriggerLiveReplan(success1, { nowMs: T0 + 10_000 }).allowed, true);
  // 即使 state 无在途，options.replanning=true 仍会拦截。
  assert.equal(
    canTriggerLiveReplan(success1, { nowMs: T0 + 20_000, replanning: true }).reason,
    'replanning',
  );

  // 连续成功不累计尝试次数（驾驶中多次偏航仍可自动重算）。
  const attempt2 = recordLiveReplanAttempt(success1, T0 + 10_000);
  assert.deepEqual(attempt2.attempts, [T0 + 10_000]);
  const success2 = recordLiveReplanSuccess(attempt2, T0 + 11_000);
  assert.deepEqual(success2.attempts, []);
  assert.equal(canTriggerLiveReplan(success2, { nowMs: T0 + 20_000 }).allowed, true);

  // 失败：清除在途、记录失败时间；失败退避 15s 比冷却 10s 更长；失败尝试计入次数。
  const failedAttempt = recordLiveReplanAttempt(success2, T0 + 20_000);
  const failed1 = recordLiveReplanFailure(failedAttempt, T0 + 20_000);
  assert.equal(failed1.replanning, false);
  assert.equal(failed1.lastFailureAt, T0 + 20_000);
  assert.deepEqual(failed1.attempts, [T0 + 20_000]);
  assert.deepEqual(JSON.parse(JSON.stringify(failed1)), failed1);
  const afterCooldown = canTriggerLiveReplan(failed1, { nowMs: T0 + 30_000 });
  assert.equal(afterCooldown.allowed, false);
  assert.equal(afterCooldown.reason, 'failureBackoff');
  assert.equal(afterCooldown.remainingMs, 5_000);
  assert.equal(afterCooldown.retryAtMs, T0 + 35_000);
  assert.equal(canTriggerLiveReplan(failed1, { nowMs: T0 + 34_999 }).allowed, false);
  assert.equal(canTriggerLiveReplan(failed1, { nowMs: T0 + 34_999 }).remainingMs, 1);
  assert.equal(canTriggerLiveReplan(failed1, { nowMs: T0 + 35_000 }).allowed, true);

  // 连续失败达到窗口上限：冷却/退避已过仍被次数上限拦截。
  let failedMany = createLiveReplanState();
  for (let index = 0; index < LIVE_NAVIGATION_CONFIG.replan.maxAttempts; index += 1) {
    const at = T0 + index * 10_000;
    failedMany = recordLiveReplanFailure(recordLiveReplanAttempt(failedMany, at), at);
  }
  const limited = canTriggerLiveReplan(failedMany, { nowMs: T0 + 210_000 });
  assert.equal(limited.allowed, false);
  assert.equal(limited.reason, 'attemptLimit');
  assert.equal(limited.attemptsInWindow, LIVE_NAVIGATION_CONFIG.replan.maxAttempts);
  assert.equal(limited.retryAtMs, T0 + LIVE_NAVIGATION_CONFIG.replan.windowMs);
  assert.equal(limited.remainingMs, 90_000);
  // 最老一次过期后窗口内少一次，允许再次自动重算。
  const afterWindow = canTriggerLiveReplan(failedMany, {
    nowMs: T0 + LIVE_NAVIGATION_CONFIG.replan.windowMs,
  });
  assert.equal(afterWindow.allowed, true);
  assert.equal(afterWindow.attemptsInWindow, LIVE_NAVIGATION_CONFIG.replan.maxAttempts - 1);
  assert.equal(afterWindow.remainingMs, 0);

  // 失败后重试成功：清除失败退避与尝试预算，冷却过后即可再触发。
  const retryAttempt = recordLiveReplanAttempt(failed1, T0 + 35_000);
  const retrySuccess = recordLiveReplanSuccess(retryAttempt, T0 + 36_000);
  assert.equal('lastFailureAt' in retrySuccess, false);
  assert.deepEqual(retrySuccess.attempts, []);
  const afterRetry = canTriggerLiveReplan(retrySuccess, { nowMs: T0 + 46_000 });
  assert.equal(afterRetry.allowed, true);
  assert.equal(afterRetry.attemptsInWindow, 0);

  // 自定义冷却/次数/窗口。
  const custom1 = recordLiveReplanAttempt(undefined, T0);
  const customLimited = canTriggerLiveReplan(custom1, {
    nowMs: T0 + 1000,
    replanning: false,
    cooldownMs: 0,
    maxAttempts: 1,
    windowMs: 10_000,
  });
  assert.equal(customLimited.allowed, false);
  assert.equal(customLimited.reason, 'attemptLimit');
  assert.equal(customLimited.retryAtMs, T0 + 10_000);
  assert.equal(customLimited.remainingMs, 9000);
  assert.equal(
    canTriggerLiveReplan(custom1, {
      nowMs: T0 + 10_000,
      replanning: false,
      cooldownMs: 0,
      maxAttempts: 1,
      windowMs: 10_000,
    }).allowed,
    true,
  );

  // setLiveReplanning：独立控制/清除在途标记。
  const inFlight = setLiveReplanning(undefined, true);
  assert.deepEqual(inFlight, { attempts: [], replanning: true });
  assert.equal(canTriggerLiveReplan(inFlight, { nowMs: T0 }).reason, 'replanning');
  const cleared = setLiveReplanning(inFlight, false);
  assert.equal(cleared.replanning, false);
  assert.equal(canTriggerLiveReplan(cleared, { nowMs: T0 }).allowed, true);
  assert.equal(inFlight.replanning, true); // 不修改入参
  const marked = setLiveReplanning(success1, true);
  assert.deepEqual(marked.attempts, success1.attempts);
  assert.equal(marked.replanning, true);
  assert.equal(canTriggerLiveReplan(marked, { nowMs: T0 + 20_000 }).reason, 'replanning');
});

test('路线意图：live 标记只带入导航页，退出回 /map 时剥离', () => {
  const params = new URLSearchParams({
    r: '1',
    o: '238,-350',
    d: '-1629,-2403',
    ol: '沙坛村',
    dl: '终点',
    tm: 'taxi',
    op: 'taxi-direct',
  });
  const withoutLive = readMapNavigationRouteIntent(params);
  assert.equal(withoutLive?.live, undefined);
  assert.equal('live' in (withoutLive ?? {}), false);

  params.set('live', '1');
  const withLive = readMapNavigationRouteIntent(params);
  assert.equal(withLive?.live, true);
  assert.equal(buildMapNavigationSearchParams(withLive!).get('live'), '1');
  const returnPath = buildMapRoutePlanPath(withLive!);
  assert.ok(returnPath.startsWith('/map?'));
  assert.equal(new URL(returnPath, 'https://example.test').searchParams.has('live'), false);
  assert.equal(new URL(returnPath, 'https://example.test').searchParams.get('op'), 'taxi-direct');

  params.set('live', 'true');
  assert.equal(readMapNavigationRouteIntent(params)?.live, true);
  params.set('live', 'yes');
  assert.equal(readMapNavigationRouteIntent(params)?.live, undefined);
});

test('实时开始提示：按剩余距离/时间播报，不报全程', () => {
  const index = straightWalkIndex(500, 500);
  const calls: Array<{ key: string; vars?: Record<string, unknown> }> = [];
  const t = ((key: string, vars?: Record<string, unknown>): string => {
    calls.push({ key, vars });
    return `${key}|${vars ? JSON.stringify(vars) : ''}`;
  }) as unknown as Parameters<typeof buildLiveNavigationStartPrompt>[0]['t'];
  const prompt = buildLiveNavigationStartPrompt({
    density: 'standard',
    distance: 100,
    elapsedSeconds: 80,
    index,
    speed: 1,
    t,
    remainingDistance: 400,
    remainingMinutes: 5,
  });
  const startCall = calls.find((call) => call.key === 'map.navigation.voice.startLiveTrip');
  assert.ok(startCall, '应使用 startLiveTrip 文案');
  assert.deepEqual(startCall?.vars, { distance: 400, minutes: 5 });
  assert.match(prompt.text, /map\.navigation\.voice\.startLiveTrip/);
  assert.equal(prompt.key, 'start');
  assert.equal(prompt.kind, 'action');
  // 首个动作（到达终点）还远；不应把全程 500 格/8 分钟当作剩余播报。
  assert.equal(prompt.text.includes('"distance":500'), false);
  assert.equal(prompt.text.includes('"minutes":8'), false);
});
