/**
 * 校验线路走向的道路吸附半径（横版公交线路详情的走向图依赖它）。
 *
 * 背景：站点附近没有已测绘道路时，旧逻辑会退回到「全局最近道路」，
 * 整条线路每个区间都被接到同一个远处路口，横版线路详情右侧的走向图
 * 于是呈放射状。这里把「超出吸附半径 → 回退直线」固化成断言。
 *
 * 运行：`pnpm exec tsx scripts/checks/verify-visual-route-road-access.ts`
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { MapMarkerSnapshot } from '@yct/contracts';
import {
  buildBusEntranceIndex,
  findBusEntrance,
  getBusStopBindingIds,
} from '../../apps/web/lib/transit-bus-entrance';
import {
  buildVisualRoadGraph,
  resolveVisualRoute,
} from '../../apps/web/lib/transit-line-visual-routing';

type Marker = MapMarkerSnapshot['markers'][number];
type Coordinate = [number, number];

const worldId = 'verify-route-world';
const defaultY = 64;

function roadMarker(id: string, coordinates: Coordinate[]): Marker {
  return {
    id,
    label: '测试路',
    categoryId: 'road',
    iconFileName: 'road',
    geometry: { type: 'LineString', coordinates },
    spatial: { worldId, direction: 'both', defaultY },
  };
}

function buildGraph(markers: Marker[]) {
  const graph = buildVisualRoadGraph(markers, 30, {
    defaultY,
    verticalTolerance: 0,
    worldId,
  });
  assert.ok(graph, '测试路网应能构建');
  return graph;
}

function assertStraightRoute(label: string, stations: Coordinate[], roadX: number): void {
  const graph = buildGraph([
    roadMarker('road-far', [
      [roadX, -1000],
      [roadX, 1000],
    ]),
  ]);
  const resolution = resolveVisualRoute(stations, 'road', graph, 'bus');
  assert.deepEqual(
    resolution.coordinates,
    stations,
    `${label}：超出吸附半径时应回退为站点直线，不能接到远处道路`,
  );
  assert.equal(
    resolution.unresolvedSegmentCount,
    stations.length - 1,
    `${label}：每个区间的回退都要计入 unresolvedSegmentCount`,
  );
}

let passed = 0;
function check(name: string, run: () => void): void {
  run();
  passed += 1;
  console.log(`✅ ${name}`);
}

// 1. 生产环境 170 路的实际形状：站点在路网西侧约 2000 格，最近道路只有一个路口。
const productionStations: Coordinate[] = [
  [-2623, -768],
  [-2929, -1029],
  [-2929, -1359],
  [-3157, -1540],
  [-3468, -1377],
  [-3468, -1047],
  [-3468, -767],
  [-3468, -447],
  [-3468, -87],
  [-3468, 233],
  [-3122, 420],
  [-2922, 600],
  [-3254, 966],
  [-3507, 1101],
  [-3299, 1273],
  [-2959, 1273],
];
check('170 路式场景：站点远离路网时不再汇聚到同一路口', () => {
  const graph = buildGraph([
    roadMarker('road-hub', [
      [-654.5, -1801.9],
      [-838.1, -1803.2],
      [-843.6, -1677.5],
    ]),
  ]);
  const resolution = resolveVisualRoute(productionStations, 'road', graph, 'bus');
  assert.deepEqual(resolution.coordinates, productionStations, '应回退为站点直线');
  assert.equal(resolution.unresolvedSegmentCount, productionStations.length - 1);
  const hub = [-843.6, -1677.5];
  assert.ok(
    !resolution.coordinates.some(
      (coordinate) => coordinate[0] === hub[0] && coordinate[1] === hub[1],
    ),
    '走向图不应包含远处路口的坐标',
  );
});

// 2. 吸附半径内仍然沿道路走。
check('吸附半径内（59 格）仍沿道路解析', () => {
  const stations: Coordinate[] = [
    [0, -10],
    [0, 10],
  ];
  const graph = buildGraph([
    roadMarker('road-near', [
      [59, -1000],
      [59, 1000],
    ]),
  ]);
  const resolution = resolveVisualRoute(stations, 'road', graph, 'bus');
  assert.equal(resolution.unresolvedSegmentCount, 0, '半径内不应回退');
  assert.ok(
    resolution.coordinates.some((coordinate) => coordinate[0] === 59),
    '应包含道路上的接入点',
  );
  assert.deepEqual(resolution.coordinates, [
    [59, -10],
    [59, 10],
  ]);
});

const road = buildGraph([
  roadMarker('road', [
    [0, 0],
    [300, 0],
  ]),
]);
check('公交、客运只经过投影，折线和步行换乘仍保留原始坐标', () => {
  const controls: Coordinate[] = [
    [0, 5],
    [150, 60],
    [300, -8],
  ];
  for (const mode of ['bus', 'coach'] as const) {
    const result = resolveVisualRoute(controls, 'road', road, mode);
    assert.deepEqual(result.coordinates, [
      [0, 0],
      [150, 0],
      [300, 0],
    ]);
    assert.equal(result.unresolvedSegmentCount, 0);
  }
  assert.deepEqual(resolveVisualRoute(controls, 'straight', road).coordinates, controls);
  assert.deepEqual(resolveVisualRoute(controls.slice(0, 2), 'road', road, 'walk').coordinates, [
    [0, 5],
    [0, 0],
    [150, 0],
    [150, 60],
  ]);
});

check('中间站无可用投影时标出两段，不跳站或污染其他路段', () => {
  const result = resolveVisualRoute(
    [
      [0, 5],
      [75, 5],
      [150, 61],
      [225, 5],
      [300, 5],
    ],
    'road',
    road,
  );
  assert.deepEqual(result.missingAccessIndices, [2]);
  assert.deepEqual(
    result.segments.map((s) => s.resolved),
    [true, false, false, true],
  );
  assert.deepEqual(result.coordinates, [
    [0, 0],
    [75, 0],
    [150, 61],
    [225, 0],
    [300, 0],
  ]);
});

check('单行道路口的共用投影允许顺向通过，逆向仍不可通行', () => {
  const marker = roadMarker('one-way', [
    [0, 0],
    [150, 0],
    [300, 0],
  ]);
  const graph = buildGraph([{ ...marker, spatial: { ...marker.spatial, direction: 'forward' } }]);
  const controls: Coordinate[] = [
    [0, 5],
    [150, 5],
    [300, 5],
  ];
  const result = resolveVisualRoute(controls, 'road', graph);
  assert.equal(result.unresolvedSegmentCount, 0);
  assert.deepEqual(result.coordinates, [
    [0, 0],
    [150, 0],
    [300, 0],
  ]);
  assert.equal(resolveVisualRoute(controls.reverse(), 'road', graph).unresolvedSegmentCount, 2);
});

check('两条平行道路之间不能在中间站跨路拼接', () => {
  const graph = buildGraph([
    roadMarker('a', [
      [0, 0],
      [300, 0],
    ]),
    roadMarker('b', [
      [0, 50],
      [300, 50],
    ]),
  ]);
  const result = resolveVisualRoute(
    [
      [0, 0],
      [150, 25],
      [300, 50],
    ],
    'road',
    graph,
  );
  assert.equal(result.unresolvedSegmentCount, 0);
  assert.equal(new Set(result.coordinates.map((p) => p[1])).size, 1);
  assert.deepEqual(result.segments[0]?.coordinates.at(-1), result.segments[1]?.coordinates[0]);
});

check('优先匹配当前方向的出入口，经过其原坐标而非站中心；无绑定不猜测', () => {
  const index = buildBusEntranceIndex([
    {
      id: 'east',
      label: '东门',
      categoryId: 'bus-stop',
      geometry: { type: 'Point', coordinates: [150, 80] },
    },
    {
      id: 'other',
      parentMarkerId: 'east',
      label: '便利店',
      geometry: { type: 'Point', coordinates: [160, 80] },
    },
    {
      id: 'gate',
      parentMarkerId: 'east',
      label: '站口',
      iconFileName: 'way-in.png',
      geometry: { type: 'Point', coordinates: [150, 8] },
    },
    { id: 'west', label: '出入口', geometry: { type: 'Point', coordinates: [130, 5] } },
  ]);
  const stop = {
    stopLocationRefs: [
      { markerId: 'east', label: '东门', scope: 'down' as const },
      { markerId: 'west', label: '出入口', scope: 'up' as const },
    ],
  };
  const center: Coordinate = [150, 80];
  const entrance = findBusEntrance(index, getBusStopBindingIds(stop, 'forward'), center);
  assert.deepEqual(entrance, [150, 8]);
  assert.deepEqual(findBusEntrance(index, getBusStopBindingIds(stop, 'reverse'), center), [130, 5]);
  assert.equal(findBusEntrance(index, ['unrelated'], center), undefined);
  const points: Coordinate[] = [[0, 5], center, [300, 5]];
  const entrances = new Map([[1, entrance!]]);
  const result = resolveVisualRoute(points, 'road', road, 'bus', entrances);
  assert.deepEqual(result.coordinates, [
    [0, 0],
    [150, 0],
    [150, 8],
    [150, 0],
    [300, 0],
  ]);
  assert.equal(result.unresolvedSegmentCount, 0);
  assert.deepEqual(
    resolveVisualRoute(points, 'straight', road, 'bus', entrances).coordinates,
    points,
  );
  assert.deepEqual(
    resolveVisualRoute(points, 'road', road, 'coach', entrances).missingAccessIndices,
    [1],
  );
});

// 3. 刚好超出吸附半径（61 格）回退直线，避免把阈值改成“无限远”。
check('刚好超出吸附半径（61 格）回退直线', () => {
  assertStraightRoute(
    '61 格',
    [
      [0, -10],
      [0, 10],
    ],
    61,
  );
});

// 4. 反向也成立：站点在道路东侧同样不能跨街区吸附。
check('站点在道路东侧且超出半径时同样回退直线', () => {
  const stations: Coordinate[] = [
    [1000, -100],
    [1000, 0],
    [1000, 100],
  ];
  const graph = buildGraph([
    roadMarker('road-west', [
      [-1000, -1000],
      [-1000, 1000],
    ]),
  ]);
  const resolution = resolveVisualRoute(stations, 'road', graph, 'bus');
  assert.deepEqual(resolution.coordinates, stations);
  assert.equal(resolution.unresolvedSegmentCount, 2);
});

// 5. 物料走向图的路网必须用「合并后的地点/道路标记」，而不是原始 uNmINeD 点标记：
//    原始标记只有 Point，buildVisualRoadGraph 会直接忽略，路网为空/稀疏。
check('物料走向图使用与地点候选相同的合并标记集', () => {
  const source = readFileSync(
    resolve(import.meta.dirname, '../../apps/web/lib/material-location-source.ts'),
    'utf8',
  );
  assert.match(
    source,
    /export async function listMaterialMapMarkers[\s\S]{0,400}?readMaterialLocations\(\)/,
    'listMaterialMapMarkers 应读取合并后的地点条目',
  );
  assert.match(
    source,
    /createRoadEndpointEntries\(staticEntries\)/,
    '合并条目应包含同名道路端点归并出的道路',
  );
});

console.log(`\n${passed} 项检查通过。`);
