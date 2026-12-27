import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  MapRoadJunction,
  MapDirectionSignPlacement,
  MapDirectionSignAsset,
  MapSignageSnapshot,
} from '../../packages/contracts/src';
import {
  mapSignageUpdateSchema,
  mapSignageSnapshotSchema,
} from '../../packages/schemas/src/map-signage';
import { createTranslator } from '../../apps/web/lib/i18n-catalog';
import { createFacilityGuidance } from '../../apps/web/lib/map-navigation/facility-guidance';
import {
  buildNavigationIndex,
  getNavigationVehicleSpeedRatio,
  getNavigationView,
} from '../../apps/web/lib/map-navigation/progress';
import {
  createNavigationVoiceState,
  advanceNavigationVoice,
} from '../../apps/web/lib/map-navigation/voice';
import {
  buildRoadRouteGraph,
  buildRoutePlanOptions,
} from '../../apps/web/lib/map-route-plan/engine';
import {
  planMapNavigation,
  planMapNavigationReplan,
} from '../../apps/web/lib/map-route-plan/service';
import type {
  EndpointGroupMarker,
  RouteNavigationLeg,
} from '../../apps/web/lib/map-route-plan/types';
import { writePublicMapMarkerSnapshot } from '../../apps/web/lib/map-marker-public-snapshot-store';
import {
  clearMapSignageSnapshotCache,
  readMapSignageSnapshot,
  replaceMapSignageSnapshot,
} from '../../apps/web/lib/map-signage-store';
import { parseGuideAudit, previewGuideAudit } from '../../apps/web/lib/map-signage-audit';
import { previewSignageImport } from '../../apps/web/lib/map-signage-import';

const t = createTranslator('zh-CN');
const worldId = 'lindong-overworld';
const now = '2026-12-27T09:00:00.000Z';
const published = {
  status: 'published',
  createdAt: now,
  createdBy: 'editor',
  updatedAt: now,
  updatedBy: 'editor',
} as const;
const license = {
  licenseName: '测试',
  licenseUrl: 'https://example.org/rights',
  rightsConfirmed: true,
  attribution: 'fixture',
};
const road = (
  id: string,
  label: string,
  geometry: EndpointGroupMarker['geometry'],
): EndpointGroupMarker => ({
  id,
  label,
  sourceLabel: label,
  hasCurrentLanguageLabel: true,
  categoryId: 'road',
  spatial: { networkKind: 'road', worldId },
  geometry,
});
const roads = [
  road('east', '东西路', {
    type: 'MultiLineString',
    coordinates: [
      [
        [0, 0],
        [1400, 0],
      ],
      [
        [0, 120],
        [1400, 120],
      ],
    ],
    shapeMeta: [{ id: 'main' }, { id: 'parallel', roadRole: 'auxiliary' }],
  }),
  road('north', '建设路', {
    type: 'LineString',
    coordinates: [
      [700, -600],
      [700, 600],
    ],
    shapeMeta: { id: 'north-axis' },
  }),
];
const junction: MapRoadJunction = {
  id: 'j',
  worldId,
  title: '测试路口',
  x: 700,
  z: 0,
  groundY: 64,
  ...published,
  approaches: [
    {
      id: 'eastbound',
      roadMarkerId: 'east',
      roadShapeId: 'main',
      headingDegrees: 90,
      lanes: [
        { id: 'a', movements: ['left'] },
        { id: 'b', movements: ['straight', 'left'] },
        { id: 'c', movements: ['right'] },
      ],
    },
  ],
};
const assets: MapDirectionSignAsset[] = (['road_guide', 'traffic_signal'] as const).map(
  (kind, i) => ({
    id: kind,
    kind,
    title: '测试',
    pixelWidth: 384,
    pixelHeight: 192,
    sha256: String(i).repeat(64),
    imageUrl: `/api/map/signage-images/${String(i).repeat(24)}.png`,
    ...published,
  }),
);
const empty = { assets, revision: 1, placements: [], junctions: [junction] };
const row = ['1', ['东站', '市中心', '南站', '建设路', '东', '', '', '', '', '', ''], 0, 1, 16];
const report = parseGuideAudit({ errors: [], signs: [['固化', 11, [0, 650, 69, -3], row]] });
const guide: MapDirectionSignPlacement = {
  ...previewGuideAudit(
    report,
    { id: 'gb:0:650:69:-3', moduleVersion: '1.22.17', groundY: 64, assetId: 'road_guide', license },
    empty,
    worldId,
  ).drafts[0]!,
  junctionId: 'j',
  approachId: 'eastbound',
  ...published,
};
const signal: MapDirectionSignPlacement = {
  ...previewSignageImport(
    {
      format: 'yct.facilities.v1',
      worldId,
      dimension: 'minecraft:overworld',
      license,
      moduleId: 'LDSignal',
      moduleVersion: '1.8.7',
      pages: {
        'ls1:minecraft:overworld:43,4,0': JSON.stringify([
          ['2g3mt4p'],
          { '58': [0, '35 GRGGRRRR', 0, 0, true, 0] },
        ]),
      },
      records: [
        {
          type: 'signal',
          sourceRecordId: 'light1',
          assetId: 'traffic_signal',
          groundY: 64,
          block: [700, 69, 0],
          blockId: 'lds:through',
          title: '测试灯',
          size: [1, 2],
          facing: 'west',
        },
      ],
    },
    empty,
    worldId,
  ).drafts[0]!,
  junctionId: 'j',
  approachId: 'eastbound',
  ...published,
};
const sample: MapSignageSnapshot = mapSignageSnapshotSchema.parse({
  ...empty,
  placements: [guide, signal],
});
const route = (
  snapshot: MapSignageSnapshot | undefined,
  origin: [number, number] = [40, 0],
  destination: [number, number] = [700, -450],
  mode: 'walk' | 'taxi' = 'taxi',
  markers = roads,
) => {
  const graph = buildRoadRouteGraph(markers, 0, 64, 0, worldId);
  assert.ok(graph);
  const [option] = buildRoutePlanOptions({
    defaultDrivingSpeedKmh: 55,
    draft: { origin, destination, originLabel: '起点', destinationLabel: '终点' },
    enabledModes: {
      taxi: mode === 'taxi',
      walk: mode === 'walk',
      coach: false,
      metro: false,
      bus: false,
      railway: false,
      ferry: false,
      tram: false,
    },
    roadGraph: graph,
    pointMarkers: [],
    markerRoadAccessIndex: new Map(),
    secondaryPoiIndex: new Map(),
    secondaryPoiParentIndex: new Map(),
    transitLines: [],
    modeProfiles: [],
    traversalBarriers: [],
    t,
    enrichNavigationLeg: snapshot ? createFacilityGuidance(snapshot, markers, worldId) : undefined,
  });
  assert.ok(option?.navigation);
  return option.navigation;
};

test('巡检报告和 1.8.7 控制箱 → 真实路网动作 → 播报：使用来路而非新道路，保留直左混合车道', () => {
  const plan = route(sample);
  const first = plan.legs[0]!.actions[0]!;
  assert.equal(first.kind, 'left');
  assert.equal(first.roadLabel, '建设路');
  assert.deepEqual(first.approach, {
    roadMarkerId: 'east',
    roadShapeId: 'main',
    groundY: 64,
    headingDegrees: 90,
    length: 660,
  });
  assert.deepEqual(first.guidance, {
    signalized: true,
    destination: '市中心',
    lanes: [
      { movements: ['left'], recommended: true },
      { movements: ['straight', 'left'], recommended: true },
      { movements: ['right'], recommended: false },
    ],
  });
  const before = route(undefined);
  assert.deepEqual(plan.legs[0]!.points, before.legs[0]!.points);
  assert.equal(plan.durationSeconds, before.durationSeconds);
  assert.equal(plan.distance, before.distance);
  const index = buildNavigationIndex(plan);
  const prompt = advanceNavigationVoice(createNavigationVoiceState(index, 0, 0), {
    density: 'standard',
    elapsedSeconds: first.durationFromLegStartSeconds - 9,
    distance: 530,
    index,
    t,
  });
  assert.match(prompt?.text ?? '', /信号灯/);
  assert.match(prompt?.text ?? '', /市中心/);
  assert.match(prompt?.text ?? '', /左侧/);
  assert.doesNotMatch(prompt?.text ?? '', /绿灯|红灯|倒计时/);
  assert.equal(getNavigationView(index, 661).nextAction?.action.guidance, undefined);
});

test('错误世界、楼层、过期绑定、相邻路口、对向和同名子线不会借用提示', () => {
  for (const patch of [
    { worldId: 'nether' },
    { groundY: undefined },
    { groundY: 71 },
    { x: 720 },
    { status: 'draft' as const },
    { status: 'archived' as const },
  ]) {
    assert.equal(
      route({ ...sample, junctions: [{ ...junction, ...patch }] }).legs[0]!.actions[0]!.guidance,
      undefined,
    );
  }
  for (const patch of [
    { headingDegrees: 270 },
    { roadShapeId: 'parallel' },
    { roadMarkerId: 'north' },
    { roadShapeId: undefined },
    { roadShapeId: 'legacy-line-0' },
  ]) {
    const j = { ...junction, approaches: [{ ...junction.approaches[0]!, ...patch }] };
    assert.equal(route({ ...sample, junctions: [j] }).legs[0]!.actions[0]!.guidance, undefined);
  }
  assert.equal(
    route({ ...sample, junctions: [junction, { ...junction, id: 'j2', x: 702 }] }).legs[0]!
      .actions[0]!.guidance,
    undefined,
  );
  assert.equal(route(sample, [1300, 0], [700, -510]).legs[0]!.actions[0]!.guidance, undefined);
  assert.equal(route(sample, [70, 120], [700, 550]).legs[0]!.actions[0]!.guidance, undefined);
  const reversedRoads = [
    road('east', '东西路', {
      type: 'MultiLineString',
      shapeMeta: [{ id: 'parallel' }, { id: 'main' }],
      coordinates: [
        [
          [0, 120],
          [1400, 120],
        ],
        [
          [1400, 0],
          [0, 0],
        ],
      ],
    }),
    roads[1]!,
  ];
  assert.equal(
    route(sample, undefined, undefined, 'taxi', reversedRoads).legs[0]!.actions[0]!.guidance
      ?.destination,
    '市中心',
  );
});

test('只认发布的朝向正确的牌面与灯头；信号按进口合并；多牌冲突、断头路不输出误导性去向', () => {
  const hint = (placements: MapDirectionSignPlacement[], images = sample.assets) =>
    route({ ...sample, placements, assets: images }).legs[0]!.actions[0]!.guidance;
  for (const patch of [
    { status: 'draft' as const },
    { backAssetId: 'missing' },
    { groundY: 70 },
    { yawDegrees: 90 },
    { junctionId: 'other' },
    { approachId: 'other' },
    { z: 55 },
    { worldId: 'other' },
    { x: 750 },
  ]) {
    const result = hint([
      { ...guide, ...patch },
      { ...signal, ...patch },
    ]);
    assert.equal(result?.destination, undefined);
    assert.equal(result?.signalized, undefined);
    assert.ok(result?.lanes);
  }
  const hidden = hint(
    [guide, signal],
    assets.map((a) => ({ ...a, status: 'archived' })),
  );
  assert.ok(hidden?.lanes && !hidden.signalized && !hidden.destination);
  assert.deepEqual(hint([signal, { ...signal, id: 'other' }]), hint([signal]));
  assert.equal(
    hint([
      {
        ...signal,
        source: {
          ...signal.source!,
          type: 'signal',
          moduleId: 'LDSignal',
          blockId: 'lds:ped_button',
        },
      },
    ])?.signalized,
    undefined,
  );
  assert.ok(guide.source?.type === 'guide');
  const conflicting = {
    ...guide,
    id: 'second',
    source: { ...guide.source, semantics: { left: '另一方向' } },
  };
  assert.equal(hint([guide, conflicting])?.destination, undefined);
  assert.deepEqual(
    hint([signal, { ...guide, source: { ...guide.source, semantics: { deadEnds: ['left'] } } }]),
    { signalized: true },
  );
});

test('直穿同名道路提供去重提示，绝不改变速度；步行只认行人灯，不推荐车道', () => {
  const straight = route(sample, [65, 0], [1360, 0]);
  const without = route(undefined, [65, 0], [1360, 0]);
  assert.deepEqual(
    straight.legs[0]!.actions.map((a) => a.kind),
    ['straight', 'arrive'],
  );
  const action = straight.legs[0]!.actions[0]!;
  assert.ok(action.guidanceOnly && action.guidance?.signalized);
  assert.equal(action.guidance?.destination, '东站');
  assert.equal(action.distanceFromLegStart, 635);
  assert.equal(
    getNavigationVehicleSpeedRatio(buildNavigationIndex(straight), 635),
    getNavigationVehicleSpeedRatio(buildNavigationIndex(without), 635),
  );
  assert.equal(
    route(sample, [610, 0], [1360, 0]).legs[0]!.actions.some((a) => a.guidanceOnly),
    false,
  );
  const walk = (snapshot: MapSignageSnapshot) =>
    route(snapshot, [40, 0], [700, -450], 'walk').legs[0]!.actions[0]!.guidance;
  assert.deepEqual(walk(sample), { destination: '市中心' });
  assert.ok(signal.source?.type === 'signal');
  assert.deepEqual(
    walk({
      ...sample,
      placements: [{ ...signal, source: { ...signal.source, blockId: 'lds:ped_column' } }],
    }),
    { signalized: true },
  );
});

test('只有牌面与信号的路口无需虚构车道，待核实状态和显式分布互斥', () => {
  const withApproach = (
    lanesPending: boolean | undefined,
    lanes: MapRoadJunction['approaches'][number]['lanes'],
  ) => ({
    ...sample,
    junctions: [{ ...junction, approaches: [{ ...junction.approaches[0]!, lanesPending, lanes }] }],
  });
  const partial = mapSignageSnapshotSchema.parse(withApproach(true, []));
  assert.deepEqual(route(partial).legs[0]!.actions[0]!.guidance, {
    signalized: true,
    destination: '市中心',
  });
  assert.equal(
    mapSignageSnapshotSchema.safeParse(withApproach(true, junction.approaches[0]!.lanes)).success,
    false,
  );
  assert.equal(mapSignageSnapshotSchema.safeParse(withApproach(undefined, [])).success, false);
  assert.equal(mapSignageSnapshotSchema.safeParse(withApproach(false, [])).success, false);
});

test('首条路段高度和偏移都来自实际走过的子线；无路段与接驳腿不装饰', () => {
  const enrich = createFacilityGuidance(sample, roads, worldId);
  const leg = route(undefined).legs[0]!;
  const edge = {
    kind: 'road' as const,
    roadId: 'east',
    roadShapeId: 'main',
    label: '东西路',
    coordinates: [
      [70, 0],
      [700, 0],
    ] as [number, number][],
    startY: 64,
    endY: 64,
  };
  assert.equal(enrich(leg, [edge], 30, t).actions[0]?.guidance?.destination, '市中心');
  assert.equal(enrich(leg, [{ ...edge, startY: 77, endY: 77 }], 30, t), leg);
  for (const quality of ['access', 'direct'] as const) {
    const access: RouteNavigationLeg = { ...leg, quality };
    assert.equal(enrich(access, [edge], 30, t), access);
  }
});

test('服务端：发布检查道路/子线；首次导航与偏航重算使用同一设施来源，撤回、坏库都回退原导航', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'yct-facility-route-'));
  const original = process.env;
  const store = path.join(dir, 'signs.json');
  process.env = {
    ...original,
    YCT_RUNTIME_ROOT: dir,
    YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH: path.join(dir, 'markers.json'),
    YCT_MAP_SIGNAGE_STORE_PATH: store,
    YCT_MAP_SPATIAL_PROFILE_STORE_PATH: path.join(dir, 'spatial.json'),
  };
  try {
    await writePublicMapMarkerSnapshot({
      snapshot: { markers: roads, fetchedAt: now },
      iconBaseUrl: '',
      meta: { sourceStatus: 'ready', generatedAt: now },
    });
    await writeFile(
      store,
      JSON.stringify({ ...sample, junctions: [{ ...junction, status: 'draft' }] }),
    );
    const save = (v: MapSignageSnapshot) =>
      replaceMapSignageSnapshot({
        actorId: 'tester',
        update: mapSignageUpdateSchema.parse({ ...v, baseRevision: v.revision }),
      });
    const wrong = await save({
      ...sample,
      junctions: [
        { ...junction, approaches: [{ ...junction.approaches[0]!, roadShapeId: 'ghost' }] },
      ],
    });
    assert.ok(!wrong.ok && wrong.reason === 'invalid_road_binding');
    assert.equal((await readMapSignageSnapshot()).revision, 1);
    const good = await save(sample);
    assert.ok(good.ok);
    const request = {
      origin: { coordinate: [40, 0] as [number, number] },
      destination: { coordinate: [700, -450] as [number, number] },
      mode: 'taxi' as const,
      optionId: 'taxi-fewest-segments',
    };
    const initial = await planMapNavigation(request);
    assert.equal(initial.navigation.legs[0]!.actions[0]?.guidance?.destination, '市中心');
    const replan = await planMapNavigationReplan({ ...request, origin: { coordinate: [130, 0] } });
    assert.ok(replan.navigation.legs[0]!.actions[0]?.guidance?.signalized);
    const reverse = await planMapNavigationReplan({
      ...request,
      origin: { coordinate: [1330, 0] },
    });
    assert.equal(reverse.navigation.legs[0]!.actions[0]?.guidance, undefined);
    assert.ok(
      (await save({ ...good.snapshot, junctions: [{ ...junction, status: 'archived' }] })).ok,
    );
    assert.equal(
      (await planMapNavigationReplan(request)).navigation.legs[0]!.actions[0]?.guidance,
      undefined,
    );
    await writeFile(store, 'invalid JSON');
    clearMapSignageSnapshotCache();
    const fallback = await planMapNavigation(request);
    assert.equal(fallback.navigation.legs[0]!.actions[0]?.guidance, undefined);
    assert.equal(fallback.estimatedDistance, initial.estimatedDistance);
    assert.equal(fallback.estimatedMinutes, initial.estimatedMinutes);
  } finally {
    clearMapSignageSnapshotCache();
    process.env = original;
    assert.equal(path.dirname(dir), path.resolve(tmpdir()));
    assert.ok(path.basename(dir).startsWith('yct-facility-route-'));
    await rm(dir, { recursive: true, force: true });
  }
});
