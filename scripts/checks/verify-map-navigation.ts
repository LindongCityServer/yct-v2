import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTranslator } from '../../apps/web/lib/i18n-catalog';
import {
  getNavigationArrivalCamera,
  getNavigationArrivalOffRoadRange,
  getNavigationFollowCamera,
} from '../../apps/web/lib/map-navigation/camera';
import { getNavigationModeForRouteOption } from '../../apps/web/lib/map-navigation/eligibility';
import {
  buildNavigationIndex,
  getNavigationDistanceAtElapsed,
  getNavigationEffectiveSpeedRate,
  getNavigationElapsedAtDistance,
  getNavigationPhysicalSpeedKmh,
  getNavigationVehicleSpeedRatio,
  getNavigationView,
  isNavigationOffRoadAtDistance,
} from '../../apps/web/lib/map-navigation/progress';
import { estimateVehicleRouteMinutes } from '../../apps/web/lib/map-route-plan/engine';
import {
  buildMapNavigationPath,
  buildMapNavigationSearchParams,
  buildMapRoutePlanPath,
  readMapNavigationRouteIntent,
} from '../../apps/web/lib/map-navigation/route-intent';
import { localizeCantoneseSpeech } from '../../apps/web/lib/map-navigation/cantonese';
import { expandEnglishAbbreviationsForSpeech } from '../../apps/web/lib/map-navigation/speech';
import {
  advanceNavigationVoice,
  buildNavigationStartPrompt,
  createNavigationVoiceState,
  getApproximateNavigationDistance,
  navigationVoiceSpeechLanguage,
  normalizeNavigationVoiceLanguage,
  selectNavigationVoice,
  type NavigationVoiceDensity,
} from '../../apps/web/lib/map-navigation/voice';
import type {
  RouteNavigationAction,
  RouteNavigationLeg,
  RouteNavigationPlan,
} from '../../apps/web/lib/map-route-plan/types';

const t = createTranslator('zh-CN');

function action(input: {
  distance: number;
  duration: number;
  kind: RouteNavigationAction['kind'];
  label: string;
  roadLabel?: string;
}): RouteNavigationAction {
  return {
    id: `${input.kind}-${input.distance}`,
    kind: input.kind,
    label: input.label,
    roadLabel: input.roadLabel,
    icon: 'straight',
    point: { x: input.distance, y: 64, z: 0 },
    distanceFromLegStart: input.distance,
    durationFromLegStartSeconds: input.duration,
  };
}

function buildLeg(input: {
  id: string;
  mode: RouteNavigationLeg['mode'];
  duration: number;
  distance: number;
  actions: RouteNavigationAction[];
  initialRoadLabel?: string;
}): RouteNavigationLeg {
  return {
    id: input.id,
    mode: input.mode,
    quality: 'road',
    label: input.mode === 'taxi' ? '打车' : '步行',
    startLabel: '起点',
    endLabel: '终点',
    initialRoadLabel: input.initialRoadLabel,
    distance: input.distance,
    durationSeconds: input.duration,
    points: [
      { x: 0, y: 64, z: 0 },
      { x: input.distance, y: 64, z: 0 },
    ],
    actions: input.actions,
  };
}

const basePlan: RouteNavigationPlan = {
  distance: 1000,
  durationSeconds: 1000,
  referenceY: 64,
  legs: [
    buildLeg({
      id: 'leg-0',
      mode: 'walk',
      duration: 1000,
      distance: 1000,
      initialRoadLabel: '起点路',
      actions: [
        action({
          distance: 600,
          duration: 600,
          kind: 'left',
          label: '左转进入测试路',
          roadLabel: '测试路',
        }),
        action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' }),
      ],
    }),
  ],
};
const baseIndex = buildNavigationIndex(basePlan);

function voiceStateAt(elapsed: number) {
  return createNavigationVoiceState(baseIndex, elapsed, elapsed);
}

function advance(
  state: ReturnType<typeof createNavigationVoiceState>,
  elapsed: number,
  density: NavigationVoiceDensity = 'detailed',
  speed = 1,
) {
  return advanceNavigationVoice(state, {
    density,
    distance: elapsed,
    elapsedSeconds: elapsed,
    index: baseIndex,
    speed,
    t,
  });
}

test('导航索引把子段/动作展开为连续距离与时间轴，并在子段边界切换当前路段', () => {
  assert.equal(baseIndex.totalDistance, 1000);
  assert.equal(baseIndex.totalElapsedSeconds, 1000);
  assert.equal(getNavigationDistanceAtElapsed(baseIndex, 250), 250);
  assert.equal(getNavigationElapsedAtDistance(baseIndex, 750), 750);
  const viewAtTurn = getNavigationView(baseIndex, 600);
  assert.equal(viewAtTurn.activeLegIndex, 0);
  assert.equal(viewAtTurn.nextAction?.action.kind, 'arrive');
  assert.equal(viewAtTurn.followingAction, undefined);
  assert.equal(viewAtTurn.roadLabel, '测试路');
  assert.ok(viewAtTurn.nextAction?.globalDistance === 1000);
});

test('3D 沿路视角使用低俯仰角，临近路口抬高并推近；2D 不设置俯仰角', () => {
  const route3d = getNavigationFollowCamera(baseIndex, 0, '3d-route', 16 / 9);
  assert.equal(route3d.pitch, 38);
  assert.ok((route3d.pitch ?? 90) < 40, '3D 沿路常态俯仰角应低于 40°');
  // baseIndex 的首个转向动作在 600 格处；行驶到 550 格时进入路口强调区间，应抬角并推近。
  const approaching = getNavigationFollowCamera(baseIndex, 550, '3d-route', 16 / 9);
  assert.ok((approaching.pitch ?? 0) > (route3d.pitch ?? 0), '临近路口应抬高俯仰角');
  assert.ok(approaching.distance < route3d.distance, '临近路口应推近');
  assert.equal(getNavigationFollowCamera(baseIndex, 0, '2d-route', 16 / 9).pitch, undefined);
  assert.equal(getNavigationFollowCamera(baseIndex, 0, '2d-north', 16 / 9).pitch, undefined);
});

test('沿路相机在路口前保持沿当前行驶方向取景，不因目标越过路口而上浮', () => {
  const plan: RouteNavigationPlan = {
    distance: 1000,
    durationSeconds: 1000,
    referenceY: 64,
    legs: [
      {
        ...buildLeg({
          id: 'leg-corner',
          mode: 'walk',
          duration: 1000,
          distance: 1000,
          initialRoadLabel: '东西路',
          actions: [
            action({
              distance: 600,
              duration: 600,
              kind: 'left',
              label: '左转进入南北路',
              roadLabel: '南北路',
            }),
            action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' }),
          ],
        }),
        points: [
          { x: 0, y: 64, z: 0 },
          { x: 600, y: 64, z: 0 },
          { x: 600, y: 64, z: 400 },
        ],
      },
    ],
  };
  const index = buildNavigationIndex(plan);
  // 距路口 20 格：前视量已超过动作点，但目标仍应沿当前道路向东，不拐到下一路段。
  const camera = getNavigationFollowCamera(index, 580, '2d-route', 16 / 9);
  assert.ok(camera.x > 600, '取景目标应沿当前行驶方向前视');
  assert.ok(Math.abs(camera.z) < 0.01, '取景目标不应跳到转弯后的道路上');
});

test('当前道路 chip 只在虚线的“不沿路”轨迹段隐藏', () => {
  const plan: RouteNavigationPlan = {
    distance: 1000,
    durationSeconds: 1000,
    referenceY: 64,
    legs: [
      {
        ...buildLeg({
          id: 'leg-off-road',
          mode: 'walk',
          duration: 1000,
          distance: 1000,
          initialRoadLabel: '测试路',
          actions: [action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' })],
        }),
        offRoadRanges: [
          { startDistance: 0, endDistance: 100 },
          { startDistance: 400, endDistance: 500 },
        ],
      },
    ],
  };
  const index = buildNavigationIndex(plan);
  assert.equal(isNavigationOffRoadAtDistance(index, 50), true);
  assert.equal(isNavigationOffRoadAtDistance(index, 200), false);
  assert.equal(isNavigationOffRoadAtDistance(index, 450), true);
  assert.equal(isNavigationOffRoadAtDistance(index, 600), false);
});

test('导航结束按最后仍需不沿路步行的完整尾段取景', () => {
  const plan: RouteNavigationPlan = {
    distance: 1100,
    durationSeconds: 1100,
    referenceY: 64,
    legs: [
      buildLeg({
        id: 'leg-car',
        mode: 'taxi',
        duration: 800,
        distance: 800,
        initialRoadLabel: '起点路',
        actions: [action({ distance: 800, duration: 800, kind: 'dropoff', label: '到达下车点' })],
      }),
      {
        ...buildLeg({
          id: 'leg-final-walk',
          mode: 'walk',
          duration: 300,
          distance: 300,
          initialRoadLabel: '临东大学',
          actions: [action({ distance: 300, duration: 300, kind: 'arrive', label: '到达终点' })],
        }),
        offRoadRanges: [{ startDistance: 100, endDistance: 300 }],
        trailingOffRoadWalk: {
          pieceCount: 2,
          distance: 200,
          startDistance: 100,
          startElapsedSeconds: 100,
        },
        // 真实计划里 leg.points 使用世界坐标；尾段在全局 900–1100。
        points: [
          { x: 800, y: 64, z: 0 },
          { x: 1100, y: 64, z: 0 },
        ],
      },
    ],
  };
  const index = buildNavigationIndex(plan);
  // 尾段只在最后一条步行 leg 的后 200 格（全局 900–1100），不是整条步行 leg 或终点单点。
  assert.deepEqual(getNavigationArrivalOffRoadRange(index), {
    startDistance: 900,
    endDistance: 1100,
  });
  const camera3d = getNavigationArrivalCamera(index, '3d-route', 1.6);
  assert.equal(camera3d.overview, true);
  assert.equal(camera3d.pitch, 50);
  assert.ok(camera3d.distance > 300);
  // 尾段沿 +X 直行，取景中心在 900–1100 的中点，朝向对齐尾段整体方向。
  assert.ok(Math.abs(camera3d.x - 1000) < 5);
  assert.ok(Math.abs(camera3d.z) < 5);
  assert.ok(Math.abs(camera3d.heading - -90) < 1);
  const cameraNorth = getNavigationArrivalCamera(index, '2d-north', 1.6);
  assert.equal(cameraNorth.heading, 0);
  assert.equal(cameraNorth.overview, true);

  // 整条最后步行 leg 都是不沿路时，取完整 leg。
  const allOffRoadPlan: RouteNavigationPlan = {
    ...plan,
    legs: [
      plan.legs[0]!,
      {
        ...buildLeg({
          id: 'leg-final-walk',
          mode: 'walk',
          duration: 300,
          distance: 300,
          actions: [action({ distance: 300, duration: 300, kind: 'arrive', label: '到达终点' })],
        }),
        offRoadRanges: [{ startDistance: 0, endDistance: 300 }],
        trailingOffRoadWalk: {
          pieceCount: 3,
          distance: 300,
          startDistance: 0,
          startElapsedSeconds: 0,
        },
        points: [
          { x: 800, y: 64, z: 0 },
          { x: 1100, y: 64, z: 0 },
        ],
      },
    ],
  };
  assert.deepEqual(getNavigationArrivalOffRoadRange(buildNavigationIndex(allOffRoadPlan)), {
    startDistance: 800,
    endDistance: 1100,
  });
});

test('打车从起步缓加速到限速90%，转弯明显减速且减速比加速快', () => {
  const planFor = (mode: 'walk' | 'taxi'): RouteNavigationPlan => ({
    distance: 1000,
    durationSeconds: 1000,
    referenceY: 64,
    legs: [
      {
        ...buildLeg({
          id: `leg-${mode}`,
          mode,
          duration: 1000,
          distance: 1000,
          initialRoadLabel: '起点路',
          actions: [
            action({ distance: 600, duration: 600, kind: 'left', label: '左转进入测试路' }),
            action({ distance: 900, duration: 900, kind: 'straight', label: '直行进入下一路' }),
            action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' }),
          ],
        }),
        ...(mode === 'taxi'
          ? {
              bendDistances: [300],
              junctionDistances: [500],
              speedLimitKmh: 60,
            }
          : {}),
      },
    ],
  });
  const taxiIndex = buildNavigationIndex(planFor('taxi'));
  const ratioAt = (distance: number) => getNavigationVehicleSpeedRatio(taxiIndex, distance);
  // 上车从 0 起步，慢慢加速；巡航到最高限速 60 的 90%（54 km/h）。
  assert.equal(ratioAt(0), 0);
  assert.equal(getNavigationPhysicalSpeedKmh(taxiIndex, 0), 0);
  assert.ok(ratioAt(70) > 0.6 && ratioAt(70) < 0.9);
  assert.equal(ratioAt(200), 1);
  assert.ok(Math.abs(getNavigationPhysicalSpeedKmh(taxiIndex, 200) - 54) < 0.2);
  // 左转/直行分别降到 52%/84%，直行只是略减；非路口区间回到巡航。
  assert.ok(Math.abs(ratioAt(600) - 0.52) < 0.01);
  assert.ok(Math.abs(ratioAt(900) - 0.84) < 0.01);
  assert.equal(ratioAt(750), 1);
  assert.ok(Math.abs(getNavigationPhysicalSpeedKmh(taxiIndex, 600) - 54 * 0.52) < 0.3);
  // 非转弯点的普通路口轻微减速（90%），弯道中等减速（72%），都比转弯轻。
  assert.ok(Math.abs(ratioAt(500) - 0.9) < 0.02);
  assert.ok(Math.abs(ratioAt(300) - 0.72) < 0.02);
  assert.ok(ratioAt(300) > ratioAt(600));
  // 到达下车点/终点必须减速到 0。
  assert.equal(ratioAt(1000), 0);
  assert.equal(getNavigationPhysicalSpeedKmh(taxiIndex, 1000), 0);
  // 行车途中改道可带进入速度（27 km/h = 巡航 54 的 50%）；上车起步没有该值，仍从 0 起步。
  const midRouteLeg = { ...planFor('taxi').legs[0]!, initialSpeedKmh: 27 };
  const midRouteIndex = buildNavigationIndex({
    ...planFor('taxi'),
    legs: [midRouteLeg],
  });
  assert.ok(Math.abs(getNavigationVehicleSpeedRatio(midRouteIndex, 0) - 0.5) < 0.02);
  // 同样离动作点 20 格：转弯前减速的降幅明显大于转弯后加速的升幅。
  const before20 = ratioAt(580);
  const after20 = ratioAt(620);
  assert.ok(before20 < 1 && after20 > 0.52);
  assert.ok(before20 - ratioAt(600) > after20 - ratioAt(600));
  // 演示倍速只换算时间流逝：8× 时时钟倍率 = 8 × 物理车速 / 路线平均车速。
  assert.ok(Math.abs(getNavigationEffectiveSpeedRate(taxiIndex, 200, 8) - (8 * 54) / 3.6) < 0.5);

  const walkIndex = buildNavigationIndex(planFor('walk'));
  assert.equal(getNavigationVehicleSpeedRatio(walkIndex, 600), 1);
  assert.ok(Math.abs(getNavigationPhysicalSpeedKmh(walkIndex, 200) - 3.6) < 0.01);
  assert.ok(Math.abs(getNavigationEffectiveSpeedRate(walkIndex, 200, 8) - 8) < 0.01);
});

test('打车路线预计用时会计入转弯减速的额外时间', () => {
  // 5km @ 60km/h = 5 分钟；转弯减速额外 32 秒后进位到 6 分钟。
  assert.equal(estimateVehicleRouteMinutes(5000, 60, 0, 0), 5);
  assert.equal(estimateVehicleRouteMinutes(5000, 60, 0, 0, 32), 6);
  // 巡航按最高限速 90%：5km @ 54km/h ≈ 5.56 分钟，进位为 6 分钟。
  assert.equal(estimateVehicleRouteMinutes(5000, 60 * 0.9, 0, 0), 6);
});

test('语音密度：详细模式覆盖 8 分钟、3 分钟、60 秒与 10 秒节点', () => {
  const state = voiceStateAt(0);
  const at8Min = advance(state, 130);
  assert.equal(at8Min?.kind, 'continue');
  assert.match(at8Min?.text ?? '', /请继续沿起点路步行约/);

  const preview = advance(state, 430);
  assert.equal(preview?.kind, 'action');
  assert.match(preview?.text ?? '', /约 150 格后，左转进入测试路/);

  const early = advance(state, 550);
  assert.match(early?.text ?? '', /前方约 50 格，左转进入测试路/);

  const near = advance(state, 592);
  assert.match(near?.text ?? '', /前方左转进入测试路/);
  assert.doesNotMatch(near?.text ?? '', /前方约|格/, '近提醒不再播报具体距离');
  assert.equal(near?.cue, 'near', '10 秒近播报应标记提示音');
  assert.equal(early?.cue, undefined, '60 秒提前播报不播放提示音');
});

test('语音密度：标准只保留 60/10 秒，简洁只保留 10 秒', () => {
  const standard = voiceStateAt(0);
  assert.equal(advance(standard, 500, 'standard'), undefined);
  const standardEarly = advance(standard, 550, 'standard');
  assert.equal(standardEarly?.kind, 'action');
  assert.match(standardEarly?.text ?? '', /前方约 50 格/);
  assert.ok(advance(standard, 592, 'standard'));

  const concise = voiceStateAt(0);
  assert.equal(advance(concise, 550, 'concise'), undefined);
  const conciseNear = advance(concise, 592, 'concise');
  assert.equal(conciseNear?.kind, 'action');
  assert.match(conciseNear?.text ?? '', /前方左转进入测试路/);
  assert.doesNotMatch(conciseNear?.text ?? '', /前方约|格/);
});

test('语音调度快速跳变时只播最紧迫的一档，不连续补播', () => {
  const state = voiceStateAt(0);
  const prompt = advance(state, 592);
  assert.equal(prompt?.cue, 'near');
  assert.match(prompt?.text ?? '', /前方左转进入测试路/);
  assert.equal(advance(state, 593), undefined);
});

test('语音提醒按当前倍速换算真实秒：4× 时近提醒在剩余 40 秒路程触发', () => {
  // 标准档：近提醒以“真实 10 秒”为准，4× 下对应路程剩余 40 秒。
  const fastState = createNavigationVoiceState(baseIndex, 0, 0, 4);
  const fastEarly = advance(fastState, 540, 'standard', 4);
  assert.match(fastEarly?.text ?? '', /前方约 60 格/);
  const fastNear = advance(fastState, 560, 'standard', 4);
  assert.equal(fastNear?.cue, 'near');
  assert.doesNotMatch(fastNear?.text ?? '', /前方约|格/);

  // 同样在路程剩余 40 秒时，1× 不应触发近提醒。
  const normalState = createNavigationVoiceState(baseIndex, 0, 0, 1);
  advance(normalState, 540, 'standard', 1);
  assert.equal(advance(normalState, 560, 'standard', 1), undefined);
});

test('详细档只在倒数第二/首个非转弯路口前预告一次，并在通过时依次提示', () => {
  const plan: RouteNavigationPlan = {
    distance: 1000,
    durationSeconds: 1000,
    referenceY: 64,
    legs: [
      buildLeg({
        id: 'leg-junction',
        mode: 'walk',
        duration: 1000,
        distance: 1000,
        initialRoadLabel: '起点路',
        actions: [
          {
            ...action({
              distance: 600,
              duration: 600,
              kind: 'right',
              label: '在第 2 个路口右转，进入测试路',
              roadLabel: '测试路',
            }),
            baseLabel: '右转，进入测试路',
            instructionPrefix: '在第 2 个路口',
            instructionPrefixKind: 'intersection',
            intersectionDistancesToAction: [0, 100],
          },
          action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' }),
        ],
      }),
    ],
  };
  const index = buildNavigationIndex(plan);
  const state = createNavigationVoiceState(index, 450, 450);
  const advanceAt = (elapsed: number) =>
    advanceNavigationVoice(state, {
      density: 'detailed',
      distance: elapsed,
      elapsedSeconds: elapsed,
      index,
      t,
    });
  // 距动作点 150 格：离下一个非转弯路口还有 50 格，超过 12 秒提前量，不播。
  assert.equal(advanceAt(450), undefined);
  advanceAt(480);
  // 距下一个非转弯路口约 10 格（10 秒）时，额外播报当前还应在第 2 个路口转弯。
  const junction = advanceAt(490);
  assert.equal(junction?.kind, 'action');
  assert.equal(junction?.cue, undefined);
  assert.equal(junction?.text, '在第 2 个路口右转，进入测试路。');
  assert.equal(advanceAt(491), undefined);
  // 穿过这个唯一的非转弯路口时播“通过第一个路口”，之后不再重复预告。
  const passedFirst = advanceAt(505);
  assert.equal(passedFirst?.kind, 'action');
  assert.equal(passedFirst?.text, '通过第一个路口。');
  assert.equal(advanceAt(506), undefined);
});

test('详细档穿过两个路口时：第二个路口后提示前方距离与转弯指令', () => {
  const plan: RouteNavigationPlan = {
    distance: 1000,
    durationSeconds: 1000,
    referenceY: 64,
    legs: [
      buildLeg({
        id: 'leg-two-junctions',
        mode: 'walk',
        duration: 1000,
        distance: 1000,
        initialRoadLabel: '起点路',
        actions: [
          {
            ...action({
              distance: 600,
              duration: 600,
              kind: 'right',
              label: '在第 3 个路口右转，进入测试路',
              roadLabel: '测试路',
            }),
            baseLabel: '右转，进入测试路',
            instructionPrefix: '在第 3 个路口',
            instructionPrefixKind: 'intersection',
            intersectionDistancesToAction: [0, 100, 200],
          },
          action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' }),
        ],
      }),
    ],
  };
  const index = buildNavigationIndex(plan);
  const state = createNavigationVoiceState(index, 350, 350);
  const advanceAt = (elapsed: number) =>
    advanceNavigationVoice(state, {
      density: 'detailed',
      distance: elapsed,
      elapsedSeconds: elapsed,
      index,
      t,
    });
  advanceAt(380);
  // 倒数第二个非转弯路口（距动作点 200 格）前约 10 秒：预告当前是在第 3 个路口转弯。
  const announce = advanceAt(390);
  assert.equal(announce?.text, '在第 3 个路口右转，进入测试路。');
  // 穿过这个路口：通过第一个路口。
  const passedFirst = advanceAt(401);
  assert.equal(passedFirst?.text, '通过第一个路口。');
  // 再穿过下一个（最后一个非转弯）路口：通过第二个路口 + 剩余距离与指令。
  const passedSecond = advanceAt(501);
  assert.match(passedSecond?.text ?? '', /^通过第二个路口，前方约 100 格右转，进入测试路。$/);
});

test('通过转弯动作后，详细模式播报继续沿新道路行进', () => {
  const state = voiceStateAt(0);
  advance(state, 592);
  const afterTurn = advance(state, 610);
  assert.equal(afterTurn?.kind, 'continue');
  assert.match(afterTurn?.text ?? '', /请继续沿测试路步行约 400 格/);
  // 新动作首次成为 next action 时先建立基线，不会马上补播动作提醒。
  assert.equal(advance(state, 620), undefined);
  assert.match(advance(state, 820)?.text ?? '', /约 200 格后，到达终点/);
});

test('标准/简洁档也移除“在第 X 个路口”，道路尽头前缀保留', () => {
  const makeIndex = (prefixKind: 'intersection' | 'roadEnd') => {
    const plan: RouteNavigationPlan = {
      distance: 1000,
      durationSeconds: 1000,
      referenceY: 64,
      legs: [
        buildLeg({
          id: 'leg-prefix',
          mode: 'walk',
          duration: 1000,
          distance: 1000,
          initialRoadLabel: '起点路',
          actions: [
            {
              ...action({
                distance: 600,
                duration: 600,
                kind: 'right',
                label: '在第 3 个路口右转，进入测试路',
                roadLabel: '测试路',
              }),
              baseLabel: '右转，进入测试路',
              instructionPrefix: '在第 3 个路口',
              instructionPrefixKind: prefixKind,
              intersectionDistancesToAction: prefixKind === 'roadEnd' ? [0, 20] : [0, 20, 40],
            },
            action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' }),
          ],
        }),
      ],
    };
    return buildNavigationIndex(plan);
  };
  const advanceOn = (
    index: ReturnType<typeof makeIndex>,
    state: ReturnType<typeof createNavigationVoiceState>,
    elapsed: number,
  ) =>
    advanceNavigationVoice(state, {
      density: 'standard',
      distance: elapsed,
      elapsedSeconds: elapsed,
      index,
      t,
    });

  const dynamicIndex = makeIndex('intersection');
  const dynamicState = createNavigationVoiceState(dynamicIndex, 0, 0);
  // 标准档 60 秒早提醒：动作与路名照播，但不再带“在第 X 个路口”。
  const dynamicEarly = advanceOn(dynamicIndex, dynamicState, 550);
  assert.equal(dynamicEarly?.text, '前方约 50 格，右转，进入测试路。');
  assert.doesNotMatch(dynamicEarly?.text ?? '', /在第/);
  // 近提醒同样不播路口数。
  const dynamicNear = advanceOn(dynamicIndex, dynamicState, 592);
  assert.equal(dynamicNear?.text, '前方右转，进入测试路。');
  assert.doesNotMatch(dynamicNear?.text ?? '', /在第/);

  const roadEndIndex = makeIndex('roadEnd');
  const roadEndState = createNavigationVoiceState(roadEndIndex, 0, 0);
  const roadEndEarly = advanceOn(roadEndIndex, roadEndState, 550);
  assert.match(roadEndEarly?.text ?? '', /前方约 50 格，在道路尽头右转，进入测试路/);
  assert.doesNotMatch(roadEndEarly?.text ?? '', /第 \d+ 个路口/);
});

test('详细档除专用路口提示外，其他播报不再重复“在第 X 个路口”', () => {
  const makeIndex = (intersectionDistancesToAction: number[]) => {
    const plan: RouteNavigationPlan = {
      distance: 1000,
      durationSeconds: 1000,
      referenceY: 64,
      legs: [
        buildLeg({
          id: 'leg-prefix-detailed',
          mode: 'walk',
          duration: 1000,
          distance: 1000,
          initialRoadLabel: '起点路',
          actions: [
            {
              ...action({
                distance: 600,
                duration: 600,
                kind: 'right',
                label: '在第 3 个路口右转，进入测试路',
                roadLabel: '测试路',
              }),
              baseLabel: '右转，进入测试路',
              instructionPrefix: '在第 3 个路口',
              instructionPrefixKind: 'intersection',
              intersectionDistancesToAction,
            },
            action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' }),
          ],
        }),
      ],
    };
    return buildNavigationIndex(plan);
  };
  const advanceOn = (
    index: ReturnType<typeof makeIndex>,
    state: ReturnType<typeof createNavigationVoiceState>,
    elapsed: number,
  ) =>
    advanceNavigationVoice(state, {
      density: 'detailed',
      distance: elapsed,
      elapsedSeconds: elapsed,
      index,
      t,
    });

  // 3 分钟预告：仍带距离，但不再重复“在第 X 个路口”（专用路口提示稍后才播一次）。
  const previewIndex = makeIndex([0, 50, 100]);
  const previewState = createNavigationVoiceState(previewIndex, 400, 400);
  const preview = advanceOn(previewIndex, previewState, 450);
  assert.equal(preview?.text, '约 150 格后，右转，进入测试路。');
  assert.doesNotMatch(preview?.text ?? '', /在第/);

  // 90 秒早提醒：同样只保留动作与路名，路口数交给专用路口提示。
  const earlyIndex = makeIndex([0, 50, 60]);
  const earlyState = createNavigationVoiceState(earlyIndex, 450, 450);
  const early = advanceOn(earlyIndex, earlyState, 510);
  assert.equal(early?.text, '前方约 90 格，右转，进入测试路。');
  assert.doesNotMatch(early?.text ?? '', /在第/);
});

test('标准模式不产生额外入口提醒', () => {
  const state = voiceStateAt(0);
  advance(state, 592, 'standard');
  assert.equal(advance(state, 610, 'standard'), undefined);
});

function buildFollowingActionIndex(gapSeconds: number) {
  const plan: RouteNavigationPlan = {
    distance: 1000,
    durationSeconds: 1000,
    referenceY: 64,
    legs: [
      buildLeg({
        id: 'leg-following',
        mode: 'walk',
        duration: 1000,
        distance: 1000,
        initialRoadLabel: '起点路',
        actions: [
          action({
            distance: 600,
            duration: 600,
            kind: 'left',
            label: '左转进入测试路',
            roadLabel: '测试路',
          }),
          action({
            distance: 600 + gapSeconds,
            duration: 600 + gapSeconds,
            kind: 'right',
            label: '右转进入下一路',
            roadLabel: '下一路',
          }),
          action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' }),
        ],
      }),
    ],
  };
  return buildNavigationIndex(plan);
}

test('后续动作早提醒落在上一路段时，并入当前近提醒且不重复', () => {
  const index = buildFollowingActionIndex(50);
  const state = createNavigationVoiceState(index, 0, 0);
  const at = (elapsed: number, density: NavigationVoiceDensity = 'detailed') =>
    advanceNavigationVoice(state, {
      density,
      distance: elapsed,
      elapsedSeconds: elapsed,
      index,
      t,
    });

  at(430);
  const early = at(550);
  assert.match(early?.text ?? '', /前方约 50 格，左转进入测试路/);
  assert.doesNotMatch(early?.text ?? '', /随后/);

  // 当前动作 10 秒近提醒与下一动作的 60 秒早提醒在上一路段重合，合并成一次播报。
  const near = at(590);
  assert.equal(near?.cue, 'near');
  assert.match(near?.text ?? '', /前方左转进入测试路，随后约 50 格，右转进入下一路/);
  assert.doesNotMatch(near?.text ?? '', /。\s*随后/);
  // “随后”是下一段自身的长度（600 → 650 的 50 格），不是当前位置到下一动作的 60 格。
  assert.match(near?.text ?? '', /随后约 50 格，右转进入下一路/);
  assert.match(near?.key ?? '', /:then:/);

  // 通过当前动作后，下一动作只保留自己的近提醒，不重复早提醒。
  assert.equal(at(601), undefined);
  const followingNear = at(641);
  assert.match(followingNear?.text ?? '', /前方右转进入下一路/);
  assert.doesNotMatch(followingNear?.text ?? '', /随后/);
});

test('间隔较短的下一动作早提醒并入当前动作的早提醒', () => {
  const index = buildFollowingActionIndex(20);
  const state = createNavigationVoiceState(index, 0, 0);
  const at = (elapsed: number) =>
    advanceNavigationVoice(state, {
      density: 'detailed',
      distance: elapsed,
      elapsedSeconds: elapsed,
      index,
      t,
    });

  at(430);
  const early = at(540);
  assert.match(early?.text ?? '', /前方约 60 格，左转进入测试路/);
  assert.match(early?.text ?? '', /随后约 20 格，右转进入下一路/);

  const near = at(590);
  assert.match(near?.text ?? '', /前方左转进入测试路/);
  assert.doesNotMatch(near?.text ?? '', /随后/);
  assert.equal(at(601), undefined);
  const followingNear = at(611);
  assert.match(followingNear?.text ?? '', /前方右转进入下一路/);
});

test('简洁模式没有早提醒，也不做早提醒合并', () => {
  const index = buildFollowingActionIndex(50);
  const state = createNavigationVoiceState(index, 0, 0);
  const near = advanceNavigationVoice(state, {
    density: 'concise',
    distance: 590,
    elapsedSeconds: 590,
    index,
    t,
  });
  assert.match(near?.text ?? '', /前方左转进入测试路/);
  assert.doesNotMatch(near?.text ?? '', /随后/);
});

test('步行接驳切换到打车路段时，强制播报上车提醒', () => {
  const plan: RouteNavigationPlan = {
    distance: 350,
    durationSeconds: 350,
    referenceY: 64,
    legs: [
      buildLeg({
        id: 'leg-origin-walk',
        mode: 'walk',
        duration: 50,
        distance: 50,
        actions: [action({ distance: 50, duration: 50, kind: 'pickup', label: '到达上车点' })],
      }),
      buildLeg({
        id: 'leg-taxi',
        mode: 'taxi',
        duration: 300,
        distance: 300,
        initialRoadLabel: '乘车路',
        actions: [
          action({ distance: 150, duration: 150, kind: 'left', label: '左转进入乘车路' }),
          action({ distance: 300, duration: 300, kind: 'dropoff', label: '到达下车点' }),
        ],
      }),
    ],
  };
  const index = buildNavigationIndex(plan);
  const state = createNavigationVoiceState(index, 40, 40);
  const prompt = advanceNavigationVoice(state, {
    density: 'standard',
    distance: 60,
    elapsedSeconds: 60,
    index,
    t,
  });
  assert.equal(prompt?.kind, 'transition');
  assert.equal(prompt?.text, t('map.navigation.voice.pickup'));
});

test('打车路段切换到步行接驳时，强制播报下车提醒', () => {
  const plan: RouteNavigationPlan = {
    distance: 150,
    durationSeconds: 150,
    referenceY: 64,
    legs: [
      buildLeg({
        id: 'leg-taxi',
        mode: 'taxi',
        duration: 100,
        distance: 100,
        actions: [action({ distance: 100, duration: 100, kind: 'dropoff', label: '到达下车点' })],
      }),
      buildLeg({
        id: 'leg-destination-walk',
        mode: 'walk',
        duration: 50,
        distance: 50,
        actions: [action({ distance: 50, duration: 50, kind: 'arrive', label: '到达终点' })],
      }),
    ],
  };
  const index = buildNavigationIndex(plan);
  const state = createNavigationVoiceState(index, 90, 90);
  const prompt = advanceNavigationVoice(state, {
    density: 'standard',
    distance: 110,
    elapsedSeconds: 110,
    index,
    t,
  });
  assert.equal(prompt?.kind, 'transition');
  // 新步行段的到达动作只剩 40 秒，属于已越过的 60 秒早提醒，并入下车提示。
  assert.equal(prompt?.text, `${t('map.navigation.voice.dropoff')} 前方约 40 格，到达终点。`);
});

test('开始导航合并首个动作已越过的近/早提醒，及紧随其后的早提醒', () => {
  const buildStartPlan = (actions: RouteNavigationAction[]) => {
    const plan: RouteNavigationPlan = {
      distance: 1000,
      durationSeconds: 1000,
      referenceY: 64,
      legs: [
        buildLeg({
          id: 'leg-start',
          mode: 'walk',
          duration: 1000,
          distance: 1000,
          initialRoadLabel: '起点路',
          actions,
        }),
      ],
    };
    return buildNavigationIndex(plan);
  };
  const arrive = action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' });

  // 首个动作 24 秒后：60 秒早提醒已越过，距离仍保留。
  const earlyIndex = buildStartPlan([
    action({ distance: 24, duration: 24, kind: 'left', label: '左转进入测试路' }),
    arrive,
  ]);
  const earlyPrompt = buildNavigationStartPrompt({
    density: 'standard',
    distance: 0,
    elapsedSeconds: 0,
    index: earlyIndex,
    t,
  });
  assert.equal(
    earlyPrompt.text,
    `${t('map.navigation.voice.start')} 前方约 20 格，左转进入测试路。`,
  );
  assert.equal(earlyPrompt.cue, undefined);

  // 首个动作 6 秒后：近提醒不再播报距离；紧随其后的 30 秒动作早提醒并入。
  const nearIndex = buildStartPlan([
    action({ distance: 6, duration: 6, kind: 'left', label: '左转进入测试路' }),
    action({ distance: 30, duration: 30, kind: 'right', label: '右转进入下一路' }),
    arrive,
  ]);
  const nearPrompt = buildNavigationStartPrompt({
    density: 'standard',
    distance: 0,
    elapsedSeconds: 0,
    index: nearIndex,
    t,
  });
  assert.equal(nearPrompt.text, '开始导航。 前方左转进入测试路，随后约 20 格，右转进入下一路。');
  assert.doesNotMatch(nearPrompt.text, /前方约|格，左转/);
  assert.equal(nearPrompt.cue, 'near');

  // 首个动作还远：开始提示保持原样。
  const farPrompt = buildNavigationStartPrompt({
    density: 'standard',
    distance: 0,
    elapsedSeconds: 0,
    index: buildStartPlan([
      action({ distance: 600, duration: 600, kind: 'left', label: '左转进入测试路' }),
      arrive,
    ]),
    t,
  });
  assert.equal(farPrompt.text, t('map.navigation.voice.start'));
});

test('开始导航播报全程距离与用时', () => {
  const index = buildNavigationIndex({
    distance: 1000,
    durationSeconds: 1000,
    referenceY: 64,
    legs: [
      buildLeg({
        id: 'leg-start-trip',
        mode: 'walk',
        duration: 1000,
        distance: 1000,
        initialRoadLabel: '起点路',
        actions: [
          action({ distance: 600, duration: 600, kind: 'left', label: '左转进入测试路' }),
          action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' }),
        ],
      }),
    ],
  });
  const prompt = buildNavigationStartPrompt({
    density: 'standard',
    distance: 0,
    elapsedSeconds: 0,
    index,
    t,
    totalMinutes: 36,
  });
  assert.equal(prompt.text, '开始导航。全程约 1000 格，约 36 分钟。');
  assert.equal(prompt.cue, undefined);
});

test('最后一段为无路段步行时，提前播报到达附近并结束导航', () => {
  const plan: RouteNavigationPlan = {
    distance: 164,
    durationSeconds: 150,
    referenceY: 64,
    legs: [
      {
        ...buildLeg({
          id: 'leg-taxi-end',
          mode: 'taxi',
          duration: 100,
          distance: 100,
          initialRoadLabel: '临中大街',
          actions: [action({ distance: 100, duration: 100, kind: 'dropoff', label: '到达下车点' })],
        }),
        points: [
          { x: 0, y: 64, z: 0 },
          { x: 100, y: 64, z: 0 },
        ],
      },
      {
        ...buildLeg({
          id: 'leg-final-access',
          mode: 'walk',
          duration: 50,
          distance: 64,
          actions: [action({ distance: 64, duration: 50, kind: 'arrive', label: '到达终点' })],
        }),
        quality: 'access',
        endLabel: '测试目的地',
        points: [
          { x: 100, y: 64, z: 0 },
          { x: 100, y: 64, z: 64 },
        ],
      },
    ],
  };
  const index = buildNavigationIndex(plan);
  const state = createNavigationVoiceState(index, 90, 90);
  const prompt = advanceNavigationVoice(state, {
    density: 'standard',
    distance: 110,
    elapsedSeconds: 110,
    index,
    t,
  });
  assert.equal(prompt?.kind, 'transition');
  assert.equal(prompt?.endNavigation, true);
  assert.equal(prompt?.cue, undefined);
  // 出租车向东行驶，目的地在其右侧（+Z 方向）。
  assert.equal(prompt?.text, '到达测试目的地附近，目的地在您右侧，本次导航结束。');
});

test('终点前连续两段无路段步行时，在尾段起点提前结束导航', () => {
  const plan: RouteNavigationPlan = {
    distance: 1000,
    durationSeconds: 1000,
    referenceY: 64,
    legs: [
      {
        ...buildLeg({
          id: 'leg-tail',
          mode: 'walk',
          duration: 1000,
          distance: 1000,
          initialRoadLabel: '测试路',
          actions: [action({ distance: 1000, duration: 1000, kind: 'arrive', label: '到达终点' })],
        }),
        quality: 'road',
        endLabel: '测试目的地',
        trailingOffRoadWalk: {
          distance: 80,
          pieceCount: 2,
          side: 'left',
          startDistance: 920,
          startElapsedSeconds: 920,
        },
      },
    ],
  };
  const index = buildNavigationIndex(plan);
  const state = createNavigationVoiceState(index, 850, 850);
  const prompt = advanceNavigationVoice(state, {
    density: 'standard',
    distance: 940,
    elapsedSeconds: 940,
    index,
    t,
  });
  assert.equal(prompt?.kind, 'transition');
  assert.equal(prompt?.endNavigation, true);
  assert.equal(prompt?.text, '到达测试目的地附近，目的地在您左侧，本次导航结束。');
  // 同一尾段只触发一次，后续不再重复导航结束提示。
  const again = advanceNavigationVoice(state, {
    density: 'standard',
    distance: 960,
    elapsedSeconds: 960,
    index,
    t,
  });
  assert.notEqual(again?.endNavigation, true);
});

test('上车提示合并新路段首个动作已越过的近提醒', () => {
  const plan: RouteNavigationPlan = {
    distance: 140,
    durationSeconds: 140,
    referenceY: 64,
    legs: [
      buildLeg({
        id: 'leg-access',
        mode: 'walk',
        duration: 40,
        distance: 40,
        actions: [action({ distance: 40, duration: 40, kind: 'pickup', label: '到达上车点' })],
      }),
      buildLeg({
        id: 'leg-taxi-close',
        mode: 'taxi',
        duration: 100,
        distance: 100,
        initialRoadLabel: '乘车路',
        actions: [
          action({ distance: 8, duration: 8, kind: 'left', label: '左转进入乘车路' }),
          action({ distance: 100, duration: 100, kind: 'dropoff', label: '到达下车点' }),
        ],
      }),
    ],
  };
  const index = buildNavigationIndex(plan);
  const state = createNavigationVoiceState(index, 30, 30);
  const prompt = advanceNavigationVoice(state, {
    density: 'standard',
    distance: 45,
    elapsedSeconds: 45,
    index,
    t,
  });
  assert.equal(prompt?.kind, 'transition');
  assert.match(prompt?.text ?? '', /^已到达上车点，接下来开始打车行程。 前方左转进入乘车路。$/);
  assert.equal(prompt?.cue, 'near');
});

test('语音语言可选跟随或对应语言的变体，音色与朗读语言随之切换', () => {
  const voices = [
    { name: 'Microsoft Xiaoxiao', lang: 'zh-CN', localService: true },
    { name: 'Microsoft HsiaoChen', lang: 'zh-TW', localService: true },
    { name: 'Microsoft HiuGaai', lang: 'zh-HK', localService: true },
    { name: 'Microsoft Aria', lang: 'en-US', localService: true },
    { name: 'Microsoft Sonia', lang: 'en-GB', localService: true },
  ];
  assert.equal(
    selectNavigationVoice(voices, 'zh-CN', { language: 'zh-CN' })?.name,
    'Microsoft Xiaoxiao',
  );
  assert.equal(
    selectNavigationVoice(voices, 'zh-CN', { language: 'zh-TW' })?.name,
    'Microsoft HsiaoChen',
  );
  assert.equal(
    selectNavigationVoice(voices, 'zh-CN', { language: 'yue-HK' })?.name,
    'Microsoft HiuGaai',
  );
  assert.equal(selectNavigationVoice(voices, 'en', { language: 'en-US' })?.name, 'Microsoft Aria');
  assert.equal(selectNavigationVoice(voices, 'en', { language: 'en-GB' })?.name, 'Microsoft Sonia');
  // 英文界面下不提供中文变体；中文界面下不提供英文变体，统一退回跟随语言。
  assert.equal(normalizeNavigationVoiceLanguage('en', 'yue-HK'), 'auto');
  assert.equal(normalizeNavigationVoiceLanguage('zh-CN', 'en-GB'), 'auto');
  assert.equal(navigationVoiceSpeechLanguage('zh-CN', 'yue-HK'), 'zh-HK');
  assert.equal(navigationVoiceSpeechLanguage('zh-CN', 'zh-TW'), 'zh-TW');
  assert.equal(navigationVoiceSpeechLanguage('en', 'en-GB'), 'en-GB');
  assert.equal(navigationVoiceSpeechLanguage('en', 'auto'), 'en-US');
});

test('粤语播报文本口语化：动词、路口与距离连接词改为香港口语', () => {
  assert.equal(
    localizeCantoneseSpeech('开始导航。 前方约 40 格，到达上车点。'),
    '而家開始導航。 前面約 40 格，到上車點。',
  );
  assert.equal(
    localizeCantoneseSpeech('开始导航。全程约 2376 格，约 36 分钟。'),
    '而家開始導航。全程約 2376 格，約 36 分鐘。',
  );
  assert.equal(
    localizeCantoneseSpeech('前方到达上车点，随后约 70 格，左转，进入重工街。'),
    '前面到上車點，跟住約 70 格，轉左，入重工街。',
  );
  assert.equal(localizeCantoneseSpeech('在道路尽头右转，进入沙坛村桥'), '去到路尾轉右，入沙坛村桥');
  assert.equal(
    localizeCantoneseSpeech('在第 2 个路口左转，进入文景西街'),
    '喺第二個路口轉左，入文景西街',
  );
  assert.equal(
    localizeCantoneseSpeech('在第 12 个路口右转，进入测试路'),
    '喺第十二個路口轉右，入测试路',
  );
  assert.equal(
    localizeCantoneseSpeech('在第 10 个路口直行，进入测试路'),
    '喺第十個路口直行，入测试路',
  );
  assert.equal(
    localizeCantoneseSpeech('到达麦当劳附近，目的地在您左侧，本次导航结束。'),
    '到咗麦当劳附近，目的喺你左邊，今次導航完喇。',
  );
  assert.equal(
    localizeCantoneseSpeech('已到达下车点，接下来步行至终点。'),
    '到咗落車點，跟住行去終點。',
  );
  assert.equal(localizeCantoneseSpeech('请继续沿测试路步行约 50 格。'), '繼續沿测试路行約 50 格。');
  assert.equal(
    localizeCantoneseSpeech('通过第二个路口，前方约 100 格右转，进入测试路。'),
    '過咗第二個路口，前面約 100 格轉右，入测试路。',
  );
  assert.equal(localizeCantoneseSpeech('在道路盡頭右轉，進入沙壇村橋'), '去到路尾轉右，入沙壇村橋');
});

test('英语语音播报前展开道路与地点缩略词，且不误改普通词', () => {
  assert.equal(expandEnglishAbbreviationsForSpeech('Xinyang Rd.'), 'Xinyang Road.');
  assert.equal(
    expandEnglishAbbreviationsForSpeech('Coming up: go straight onto Heyan Rd..'),
    'Coming up: go straight onto Heyan Road.',
  );
  assert.equal(
    expandEnglishAbbreviationsForSpeech('Turn right onto W 42nd St.'),
    'Turn right onto West 42nd Street.',
  );
  assert.equal(
    expandEnglishAbbreviationsForSpeech("St. Mary's Hospital, 500 N Main St."),
    "Saint Mary's Hospital, 500 North Main Street.",
  );
  assert.equal(
    expandEnglishAbbreviationsForSpeech('Lindo Intl Airport Blvd, Bldg 2, Ste 300'),
    'Lindo International Airport Boulevard, Building 2, Suite 300',
  );
  assert.equal(
    expandEnglishAbbreviationsForSpeech('Take I-95 N to US-1 S'),
    'Take Interstate 95 North to US Route 1 South',
  );
  assert.equal(expandEnglishAbbreviationsForSpeech('No. 5 & 7'), 'Number 5 and 7');
  assert.equal(
    expandEnglishAbbreviationsForSpeech('Main Dr. and Elm Dr'),
    'Main Drive and Elm Drive',
  );
  assert.equal(expandEnglishAbbreviationsForSpeech('Church of St. Mary'), 'Church of Saint Mary');
  assert.equal(expandEnglishAbbreviationsForSpeech("McDonald's"), "McDonald's");
  assert.equal(expandEnglishAbbreviationsForSpeech('前方约 50 格'), '前方约 50 格');
});

test('路线意图 URL 只包含可重建方案的信息，并剔除玩家位置临时标记', () => {
  const params = new URLSearchParams({
    r: '1',
    o: '238,-350',
    d: '-1629,-2403',
    ol: '沙坛村',
    dl: '麦当劳(临东中鼎大厦餐厅)',
    tm: 'walk',
    op: 'walk-direct',
    oi: 'player-location-abc',
    di: 'unmined-marker-183--1629--2403',
  });
  const intent = readMapNavigationRouteIntent(params);
  assert.ok(intent);
  assert.equal(intent.mode, 'walk');
  assert.equal(intent.optionId, 'walk-direct');
  assert.equal(intent.originId, undefined);
  assert.equal(intent.destinationId, 'unmined-marker-183--1629--2403');
  const built = buildMapNavigationSearchParams(intent);
  assert.equal(built.get('oi'), null);
  assert.equal(built.get('tm'), 'walk');
  assert.ok(buildMapNavigationPath(intent).startsWith('/map/navigate?'));
  assert.ok(buildMapRoutePlanPath(intent).startsWith('/map?'));
});

test('只有道路可导航的步行/打车方案才开放导航入口', () => {
  const roadNavigation = basePlan;
  assert.equal(
    getNavigationModeForRouteOption({ modes: ['walk'], navigation: roadNavigation }),
    'walk',
  );
  assert.equal(
    getNavigationModeForRouteOption({ modes: ['taxi'], navigation: roadNavigation }),
    null,
  );
  assert.equal(
    getNavigationModeForRouteOption({
      modes: ['walk'],
      navigation: {
        ...roadNavigation,
        legs: [{ ...roadNavigation.legs[0]!, quality: 'direct' }],
      },
    }),
    null,
  );
  assert.equal(
    getNavigationModeForRouteOption({ modes: ['bus'], navigation: roadNavigation }),
    null,
  );
  assert.equal(getNavigationModeForRouteOption({ modes: ['walk'] }), null);
});

test('Edge 自然语音优先于默认 Huihui，离线时退回本地语音', () => {
  const voices = [
    {
      name: 'Microsoft Huihui - Chinese (Simplified, PRC)',
      lang: 'zh-CN',
      localService: true,
      default: true,
    },
    {
      name: 'Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)',
      lang: 'zh-CN',
      localService: false,
    },
    {
      name: 'Microsoft Yunxi Online (Natural) - Chinese (Mainland)',
      lang: 'zh-CN',
      localService: false,
    },
    {
      name: 'Microsoft Yaoyao - Chinese (Simplified, PRC)',
      lang: 'zh-CN',
      localService: true,
    },
  ];
  const online = selectNavigationVoice(voices, 'zh-CN', { offline: false });
  assert.match(online?.name ?? '', /Xiaoxiao/);
  const offline = selectNavigationVoice(voices, 'zh-CN', { offline: true });
  assert.equal(offline?.localService, true);
});

test('自然语音列表里优先 Xiaoxiao/Xiaoyi 等较自然音色，并避开旧式音色', () => {
  const voices = [
    { name: 'Microsoft Huihui - Chinese (Simplified, PRC)', lang: 'zh-CN', localService: true },
    {
      name: 'Microsoft Xiaoyi Online (Natural) - Chinese (Mainland)',
      lang: 'zh-CN',
      localService: false,
    },
    {
      name: 'Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)',
      lang: 'zh-CN',
      localService: false,
    },
    {
      name: 'Microsoft Yunxi Online (Natural) - Chinese (Mainland)',
      lang: 'zh-CN',
      localService: false,
    },
  ];
  assert.match(selectNavigationVoice(voices, 'zh-CN')?.name ?? '', /Xiaoxiao/);
  const english = selectNavigationVoice(
    [
      { name: 'Microsoft Zira - English (United States)', lang: 'en-US', localService: true },
      { name: 'Microsoft Aria Online (Natural) - English (United States)', lang: 'en-US' },
    ],
    'en',
  );
  assert.match(english?.name ?? '', /Aria/);
});

test('语音音色偏好：男声优先云希/云健，女声优先晓晓/晓伊，离线仅用本地音色', () => {
  const voices = [
    {
      name: 'Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)',
      lang: 'zh-CN',
      localService: false,
    },
    {
      name: 'Microsoft Yunxi Online (Natural) - Chinese (Mainland)',
      lang: 'zh-CN',
      localService: false,
    },
    {
      name: 'Microsoft Yunjian Online (Natural) - Chinese (Mainland)',
      lang: 'zh-CN',
      localService: false,
    },
    {
      name: 'Microsoft Xiaoyi Online (Natural) - Chinese (Mainland)',
      lang: 'zh-CN',
      localService: false,
    },
  ];
  assert.match(selectNavigationVoice(voices, 'zh-CN', { gender: 'male' })?.name ?? '', /Yunxi/);
  assert.match(
    selectNavigationVoice(voices, 'zh-CN', { gender: 'female' })?.name ?? '',
    /Xiaoxiao/,
  );
  assert.match(selectNavigationVoice(voices, 'zh-CN')?.name ?? '', /Xiaoxiao/);

  const localVoices = [
    {
      name: 'Microsoft Huihui - Chinese (Simplified, PRC)',
      lang: 'zh-CN',
      localService: true,
    },
    {
      name: 'Microsoft Kangkang - Chinese (Simplified, PRC)',
      lang: 'zh-CN',
      localService: true,
    },
  ];
  assert.match(
    selectNavigationVoice(localVoices, 'zh-CN', { offline: true, gender: 'male' })?.name ?? '',
    /Kangkang/,
  );
  assert.match(
    selectNavigationVoice(localVoices, 'zh-CN', { offline: true, gender: 'female' })?.name ?? '',
    /Huihui/,
  );

  const englishVoices = [
    {
      name: 'Microsoft Aria Online (Natural) - English (United States)',
      lang: 'en-US',
      localService: false,
    },
    { name: 'Microsoft Guy Online (Natural) - English (United States)', lang: 'en-US' },
  ];
  assert.match(selectNavigationVoice(englishVoices, 'en', { gender: 'male' })?.name ?? '', /Guy/);
  assert.match(
    selectNavigationVoice(englishVoices, 'en', { gender: 'female' })?.name ?? '',
    /Aria/,
  );
});

test('语音距离按整数格近似，不读出小数', () => {
  assert.equal(getApproximateNavigationDistance(0), 0);
  assert.equal(getApproximateNavigationDistance(7), 10);
  assert.equal(getApproximateNavigationDistance(143), 150);
  assert.equal(getApproximateNavigationDistance(470), 450);
  assert.equal(getApproximateNavigationDistance(1260), 1300);
});
