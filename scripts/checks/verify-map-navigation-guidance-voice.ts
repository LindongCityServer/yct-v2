import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  RouteNavigationAction,
  RouteNavigationGuidance,
  RouteNavigationLeg,
} from '../../apps/web/lib/map-route-plan/types';
import { createTranslator } from '../../apps/web/lib/i18n-catalog';
import {
  actionGuidance,
  canPresentGuidance,
  presentGuidance,
  recommendedLaneText,
} from '../../apps/web/lib/map-navigation/guidance-presentation';
import { localizeCantoneseSpeech } from '../../apps/web/lib/map-navigation/cantonese';
import { buildNavigationIndex } from '../../apps/web/lib/map-navigation/progress';
import {
  advanceNavigationVoice,
  buildLiveNavigationStartPrompt,
  buildNavigationCatchUpPrompt,
  buildNavigationStartPrompt,
  confirmNavigationVoicePrompt,
  createNavigationVoiceState,
  type NavigationVoiceDensity,
} from '../../apps/web/lib/map-navigation/voice';
const t = createTranslator('zh-CN');
const lanes: NonNullable<RouteNavigationGuidance['lanes']> = [
  { movements: ['left'], recommended: true },
  { movements: ['straight', 'left'], recommended: true },
  { movements: ['right'], recommended: false },
];
const data = { lanes, signalized: true, destination: '北站' };
const turn: RouteNavigationAction = {
  id: 'turn',
  kind: 'left',
  icon: 'turn_left',
  label: '左转进入建设路',
  baseLabel: '左转进入建设路',
  roadLabel: '建设路',
  point: { x: 1000, z: 0, y: 64 },
  distanceFromLegStart: 1000,
  durationFromLegStartSeconds: 100,
  guidance: data,
};
function fixture(actions = [turn], mode: RouteNavigationLeg['mode'] = 'taxi') {
  const index = buildNavigationIndex({
    legs: [
      {
        id: 'road',
        mode,
        quality: 'road',
        label: '路',
        startLabel: '甲',
        endLabel: '乙',
        actions,
        distance: 2000,
        durationSeconds: 200,
        points: [
          { x: 0, y: 64, z: 0 },
          { x: 2000, y: 64, z: 0 },
        ],
      },
    ],
    distance: 2000,
    durationSeconds: 200,
  });
  const state = createNavigationVoiceState(index, 0, 0);
  const at = (elapsedSeconds: number, density: NavigationVoiceDensity = 'standard') => ({
    index,
    elapsedSeconds,
    distance: elapsedSeconds * 10,
    density,
    t,
  });
  const tick = (elapsedSeconds: number, density?: NavigationVoiceDensity) =>
    advanceNavigationVoice(state, at(elapsedSeconds, density));
  return { state, at, tick, index };
}
test('HUD: lane order, all six movements, shared lanes and distinct recommendations are accessible in all locales', () => {
  const presentation = presentGuidance(
    {
      ...data,
      lanes: [...lanes, { recommended: false, movements: ['uturn', 'merge_left', 'merge_right'] }],
    },
    t,
  );
  assert.match(
    presentation.label,
    /信号灯路口; 往北站方向; 推荐，左起第 1 条车道：左转; 推荐，左起第 2 条车道：直行、左转; 左起第 3 条车道：右转; 左起第 4 条车道：掉头、向左并道、向右并道/,
  );
  assert.deepEqual(presentation.lanes[1]?.movements, ['straight', 'left']);
  assert.match(
    presentGuidance(data, createTranslator('zh-Hant')).label,
    /號誌路口.*往北站方向.*左轉/,
  );
  assert.match(
    presentGuidance(data, createTranslator('en')).label,
    /Traffic lights.*Recommended lane 2 from the left: go straight, turn left/,
  );
});
test('Never infer a dedicated or contiguous lane from mixed or disjoint movements', () => {
  const str = (flags: boolean[]) =>
    recommendedLaneText(
      flags.map((recommended) => ({ recommended, movements: ['left', 'straight'] })),
      t,
    );
  assert.equal(str([true, true, false]), '左侧 2 条车道');
  assert.equal(str([false, true, true]), '右侧 2 条车道');
  assert.equal(str([true, false, true]), '左起第 1 或第 3 条车道');
  assert.equal(str([false, true, false]), '左起第 2 条车道');
  assert.equal(str([false, false, true]), '最右侧车道');
  assert.equal(str([true, false, false]), '最左侧车道');
  assert.equal(str([true, true]), undefined);
  assert.equal(str([false, false]), undefined);
});
test('Card and speech never show vehicle lanes for walking, terminal actions, access legs or empty data', () => {
  assert.equal(actionGuidance(turn, { mode: 'walk', quality: 'road' })?.lanes, undefined);
  assert.equal(actionGuidance(turn, { mode: 'taxi', quality: 'access' }), undefined);
  assert.equal(
    actionGuidance({ ...turn, kind: 'pickup' }, { mode: 'taxi', quality: 'road' }),
    undefined,
  );
  assert.equal(
    actionGuidance(
      { ...turn, guidance: { signalized: false, destination: ' ', lanes: [] } },
      { mode: 'taxi', quality: 'road' },
    ),
    undefined,
  );
  assert.doesNotMatch(fixture([turn], 'walk').tick(41)!.text, /车道/);
});
test('Live: stale, off route, wrong way, pending replan or no fix must hide the card until fresh again', () => {
  const ready = {
    status: 'ready',
    receivedAt: 100,
    ageMs: 500,
    staleAfterMs: 1000,
    suspectedWrongWay: false,
    offRoute: false,
  };
  assert.ok(canPresentGuidance('simulation', null, 1000, false));
  assert.ok(canPresentGuidance('live', ready, 600, false));
  for (const patch of [
    { status: 'offline' },
    { offRoute: true },
    { suspectedWrongWay: true },
    { status: 'stale' },
    { ageMs: 501 },
  ])
    assert.ok(!canPresentGuidance('live', { ...ready, ...patch }, 600, false));
  assert.ok(!canPresentGuidance('live', ready, 600, true));
  assert.ok(!canPresentGuidance('live', null, 600, false));
});
test('No data and concise mode preserve old turn text and nearby cue', () => {
  const old = fixture([{ ...turn, guidance: undefined }]);
  assert.equal(old.tick(40)?.text, '前方约 600 格，左转进入建设路。');
  const brief = fixture();
  assert.equal(brief.tick(40, 'concise'), undefined);
  assert.deepEqual(brief.tick(90, 'concise'), old.tick(90));
});
test('Guidance delivered once per action, suppressed reminders can retry; near cue survives simultaneous thresholds', () => {
  for (const mode of ['standard', 'detailed'] as const) {
    const { state, tick } = fixture();
    if (mode === 'detailed') assert.doesNotMatch(tick(10, mode)!.text, /北站/);
    const advance = tick(40, mode)!;
    assert.match(advance.text, /在信号灯路口左转进入建设路，往北站方向，请使用左侧 2 条车道/);
    confirmNavigationVoicePrompt(state, advance);
    if (mode === 'detailed') assert.doesNotMatch(tick(70, mode)!.text, /北站|信号灯|车道/);
    const near = tick(91, mode)!;
    assert.equal(near.cue, 'near');
    assert.equal(near.text, '前方左转进入建设路。');
  }
  const delayed = fixture();
  delayed.tick(40);
  assert.match(delayed.tick(90)!.text, /北站/);
  const jump = fixture().tick(95, 'detailed')!;
  assert.equal(jump.cue, 'near');
  assert.match(jump.text, /左转.*北站.*车道/);
});
test('Detailed junction prefix combines counts and traffic lights without claiming a count of traffic signals', () => {
  const { state, tick } = fixture([
    {
      ...turn,
      instructionPrefixKind: 'intersection',
      intersectionDistancesToAction: [0, 120, 340],
    },
  ]);
  const prefix = tick(47, 'detailed')!;
  assert.ok(prefix.priority && prefix.junctionPrefix);
  assert.match(prefix.text, /第 3 个路口的信号灯处左转/);
  assert.doesNotMatch(prefix.text, /第 3 个信号灯|路口在/);
  confirmNavigationVoicePrompt(state, prefix);
  const pass = tick(91, 'detailed')!;
  assert.ok(pass.priority);
  assert.equal(pass.cue, 'near');
  assert.match(pass.text, /通过第一个路口.*通过第二个路口.*左转/);
  assert.doesNotMatch(pass.text, /北站|信号灯/);
});
test('Road end and traffic light merge into one prefix; quick start and live catch-up receive guidance', () => {
  const { at, state, tick } = fixture([{ ...turn, instructionPrefixKind: 'roadEnd' }]);
  const immediate = buildNavigationStartPrompt(at(94));
  assert.equal(immediate.cue, 'near');
  assert.match(immediate.text, /在道路尽头的信号灯处左转/);
  assert.equal(immediate.text.match(/道路尽头/g)?.length, 1);
  const live = buildLiveNavigationStartPrompt({
    ...at(55),
    remainingDistance: 1450,
    remainingMinutes: 2,
  });
  assert.match(live.text, /北站/);
  confirmNavigationVoicePrompt(state, live);
  assert.doesNotMatch(buildNavigationCatchUpPrompt({ ...at(94), state })!.text, /北站/);
  assert.match(buildNavigationCatchUpPrompt(at(94))!.text, /北站/);
  assert.equal(tick(95)?.cue, 'near');
});
test('A short straight guidance point must not swallow a subsequent turn, including fast starts and concise mode', () => {
  const a = {
    ...turn,
    kind: 'straight' as const,
    label: '直行',
    baseLabel: '直行',
    id: 's',
    guidance: { signalized: true, destination: '不应挤入长说明' },
  };
  const b = { ...turn, distanceFromLegStart: 1100, durationFromLegStartSeconds: 110 };
  for (const mode of ['standard', 'detailed', 'concise'] as const) {
    const { tick, at } = fixture([a, b]);
    tick(40, mode);
    for (const prompt of [tick(92, mode)!, buildNavigationStartPrompt(at(95, mode))]) {
      assert.equal(prompt.cue, 'near');
      assert.match(prompt.text, /直行.*随后约 100 格，左转进入建设路/);
      assert.doesNotMatch(prompt.text, /长说明|北站|车道/);
    }
  }
});
test('Language variants and repeated destination labels retain original names', () => {
  const en = fixture([
    {
      ...turn,
      label: 'turn left',
      baseLabel: 'turn left',
      guidance: { ...data, destination: 'North Station' },
    },
  ]);
  assert.match(
    buildNavigationStartPrompt({ ...en.at(93), t: createTranslator('en') }).text,
    /at the traffic lights, turn left toward North Station. Use the left 2 lanes/,
  );
  const same = fixture([{ ...turn, guidance: { ...data, destination: '建设路' } }]);
  assert.equal(same.tick(90)?.text.match(/建设路/g)?.length, 1);
  assert.match(
    localizeCantoneseSpeech(fixture().tick(40)!.text),
    /交通燈路口轉左.*北站.*左邊.*行車線/,
  );
});
