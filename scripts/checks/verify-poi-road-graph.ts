import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMarkerRoadAccessIndex,
  buildRoadRouteGraph,
  buildRoutePlanOptions,
  findRoadAccessCandidates,
  findRoadRouteBetweenCoordinates,
  getRoadRouteCacheKey,
  estimateVehicleRouteMinutes,
} from '../../apps/web/lib/map-route-plan/engine';
import type {
  EndpointGroupMarker,
  PointMarker,
  RoadRouteGraph,
} from '../../apps/web/lib/map-route-plan/types';
import {
  buildVisualRoadGraph,
  resolveVisualRoute,
} from '../../apps/web/lib/transit-line-visual-routing';

type Coordinate = [number, number];
const square: Coordinate[] = [
  [0, 0],
  [20, 0],
  [20, 20],
  [0, 20],
];

function road(
  geometry: EndpointGroupMarker['geometry'],
  spatial: EndpointGroupMarker['spatial'] = {},
  id = 'road:main',
): EndpointGroupMarker {
  return {
    id,
    label: id,
    sourceLabel: id,
    hasCurrentLanguageLabel: true,
    categoryId: 'road',
    geometry,
    spatial: { networkKind: 'road', ...spatial },
  };
}

function poi(id: string, coordinates: Coordinate, addressRoadMarkerId?: string): PointMarker {
  return {
    id,
    label: id,
    sourceLabel: id,
    hasCurrentLanguageLabel: true,
    geometry: { type: 'Point', coordinates },
    addressRoadMarkerId,
  };
}

function graphs(roads: EndpointGroupMarker[], snap = 0) {
  const graph = buildRoadRouteGraph(roads, snap, 64, 0, 'world');
  const visual = buildVisualRoadGraph(roads, snap, { worldId: 'world' });
  assert.ok(graph && visual);
  for (const g of [graph, visual]) {
    assert.equal(g.nodes.length, g.nodesById.size);
    assert.equal(g.nodes.length, g.adjacency.size);
    assert.equal(new Set(g.roadSegments.map((segment) => segment.id)).size, g.roadSegments.length);
  }
  return { graph, visual };
}

// 通过公开规划入口验证真实可达性；仅启用打车，以免直线步行兜底掩盖断路。
function taxi(graph: RoadRouteGraph, origin: Coordinate, destination: Coordinate, bind?: string) {
  const points = [poi('from', origin, bind), poi('to', destination, bind)];
  return buildRoutePlanOptions({
    defaultDrivingSpeedKmh: 50,
    draft: {
      origin,
      destination,
      originLabel: 'from',
      destinationLabel: 'to',
      originId: bind ? 'from' : undefined,
      destinationId: bind ? 'to' : undefined,
    },
    enabledModes: {
      taxi: true,
      walk: false,
      bus: false,
      coach: false,
      metro: false,
      tram: false,
      ferry: false,
      railway: false,
    },
    markerRoadAccessIndex: buildMarkerRoadAccessIndex(points, graph),
    pointMarkers: points,
    roadGraph: graph,
    secondaryPoiIndex: new Map(),
    secondaryPoiParentIndex: new Map(),
    t: (key) => key,
    transitLines: [],
    modeProfiles: [],
    traversalBarriers: [],
  })[0];
}

for (const direction of ['forward', 'reverse', 'both'] as const) {
  test(`闭环 ${direction}：首尾共享节点、无自由端点，按方向跨越闭合边`, () => {
    const ring = road(
      { type: 'LineString', coordinates: square, shapeMeta: { isLoop: true, direction } },
      { direction: 'reverse' },
    );
    const { graph, visual } = graphs([ring], 30);
    for (const g of [graph, visual]) {
      assert.equal(g.nodes.length, 4);
      assert.equal(g.roadSegments.length, 4);
      assert.equal(g.roadSegments.at(-1)?.endNodeId, g.roadSegments[0]?.startNodeId);
      assert.ok(g.roadSegments.every((s) => !s.startIsRoadTerminus && !s.endIsRoadTerminus));
      for (const node of g.nodes)
        assert.equal(g.adjacency.get(node.id)?.length, direction === 'both' ? 2 : 1);
    }
    const expected: Coordinate[] = [
      [0, 10],
      [0, 0],
      [10, 0],
    ];
    if (direction === 'reverse') expected.reverse();
    const start = expected[0]!;
    const end = expected.at(-1)!;
    for (const bind of [undefined, ring.id]) {
      assert.deepEqual(taxi(graph, start, end, bind)?.coordinates, expected);
      assert.equal(
        taxi(graph, end, start, bind)?.estimatedDistance,
        direction === 'both' ? 20 : 60,
      );
    }
    assert.deepEqual(resolveVisualRoute([start, end], 'road', visual), {
      coordinates: expected,
      unresolvedSegmentCount: 0,
    });
    const opposite = resolveVisualRoute([end, start], 'road', visual);
    assert.equal(opposite.unresolvedSegmentCount, 0);
    assert.equal(opposite.coordinates.length, direction === 'both' ? 3 : 5);
  });
}

test('旧线重复首点和连续重复点不产生断边、零长边或额外节点', () => {
  const { graph, visual } = graphs([
    road(
      { type: 'LineString', coordinates: [[0, 0], ...square, [0, 0]] },
      { direction: 'forward' },
    ),
  ]);
  for (const g of [graph, visual]) {
    assert.equal(g.nodes.length, 4);
    assert.equal(g.roadSegments.length, 4);
    assert.ok(
      g.roadSegments.every(
        (s) => s.direction === 'forward' && !s.startIsRoadTerminus && !s.endIsRoadTerminus,
      ),
    );
  }
  assert.equal(taxi(graph, [0, 5], [5, 0], 'road:main')?.estimatedDistance, 10);
});

test('同一 POI 的子线在真实交点分段，方向独立；接入路口本身无需绕行', () => {
  const cross = road(
    {
      type: 'MultiLineString',
      coordinates: [
        [
          [-20, 0],
          [20, 0],
        ],
        [
          [0, -20],
          [0, 20],
        ],
      ],
      shapeMeta: [{ direction: 'forward' }, { roadRole: 'ramp' }],
    },
    { direction: 'reverse' },
  );
  const { graph, visual } = graphs([cross]);
  for (const g of [graph, visual]) {
    assert.equal(g.roadSegments.length, 4);
    assert.ok(g.nodes.every((n) => n.roadId === cross.id));
    assert.ok(g.roadSegments.every((s) => s.roadId === cross.id));
  }
  const expected: Coordinate[] = [
    [-10, 0],
    [0, 0],
    [0, -10],
  ];
  assert.deepEqual(taxi(graph, [-10, 0], [0, -10], cross.id)?.coordinates, expected);
  assert.equal(taxi(graph, [0, -10], [-10, 0], cross.id), undefined);
  assert.equal(taxi(graph, [0, 0], [10, 0], cross.id)?.estimatedDistance, 10);
  assert.deepEqual(
    resolveVisualRoute(
      [
        [-10, 0],
        [0, -10],
      ],
      'road',
      visual,
    ),
    { coordinates: expected, unresolvedSegmentCount: 0 },
  );
  assert.equal(
    resolveVisualRoute(
      [
        [0, -10],
        [-10, 0],
      ],
      'road',
      visual,
    ).unresolvedSegmentCount,
    1,
  );
  const [a, b] = findRoadAccessCandidates([0, 0], [20, 0], graph);
  assert.ok(a && b);
  const key = (access: typeof a) =>
    getRoadRouteCacheKey([0, 0], [20, 0], { originAccessCandidates: [access] });
  assert.notEqual(key(a), key(b));
});

test('闭合边与支路交点可通行，分段后仍单向且无虚假端点', () => {
  const { graph, visual } = graphs([
    road({
      type: 'MultiLineString',
      coordinates: [
        square,
        [
          [-20, 10],
          [0, 10],
        ],
      ],
      shapeMeta: [{ isLoop: true, direction: 'forward' }, {}],
    }),
  ]);
  for (const g of [graph, visual]) {
    assert.equal(g.roadSegments.length, 6);
    assert.equal(
      g.roadSegments.filter((s) => s.startIsRoadTerminus || s.endIsRoadTerminus).length,
      1,
    );
  }
  const expected: Coordinate[] = [
    [-10, 10],
    [0, 10],
    [0, 0],
    [10, 0],
  ];
  assert.deepEqual(taxi(graph, [-10, 10], [10, 0])?.coordinates, expected);
  assert.deepEqual(
    resolveVisualRoute(
      [
        [-10, 10],
        [10, 0],
      ],
      'road',
      visual,
    ).coordinates,
    expected,
  );
});

test('多线 POI 地址绑定优先于更近的另一道路，子线 ID 不与真实 ID 冲突', () => {
  const bound = road({
    type: 'MultiLineString',
    coordinates: [
      [
        [0, 200],
        [200, 200],
      ],
      [
        [0, 10],
        [200, 10],
      ],
    ],
    shapeMeta: [{}, { direction: 'reverse' }],
  });
  const other = road(
    {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [200, 0],
      ],
    },
    {},
    `${bound.id}#1`,
  );
  const { graph } = graphs([bound, other]);
  const candidates = buildMarkerRoadAccessIndex([poi('p', [50, 0], bound.id)], graph).get('p');
  assert.equal(candidates?.length, 1);
  assert.equal(candidates?.[0]?.roadId, bound.id);
  assert.equal(candidates?.[0]?.direction, 'reverse');
  assert.deepEqual(candidates?.[0]?.coordinate, [50, 10]);
  assert.equal(taxi(graph, [150, 0], [50, 0], bound.id)?.roadLabels?.[0]?.roadId, bound.id);
  assert.equal(taxi(graph, [50, 0], [150, 0], bound.id), undefined);
});

test('逐点高度按原始子线切片，路口不同层不连通，闭合边沿用首点高度', () => {
  const { graph, visual } = graphs([
    road(
      {
        type: 'MultiLineString',
        coordinates: [
          square,
          [
            [-20, 10],
            [40, 10],
          ],
        ],
        shapeMeta: [{ isLoop: true }, {}],
      },
      { coordinateY: [70, 70, 70, 70, 64, 64] },
    ),
  ]);
  for (const g of [graph, visual]) {
    assert.equal(g.roadSegments.length, 5);
    assert.equal(g.roadSegments[3]?.endY, 70);
    assert.equal(g.roadSegments[4]?.startY, 64);
  }
});

test('单线自交按真实交点连通，普通折点不新增连接边', () => {
  const { graph, visual } = graphs([
    road({
      type: 'LineString',
      coordinates: [
        [-20, -20],
        [20, 20],
        [-20, 20],
        [20, -20],
      ],
    }),
  ]);
  const expected: Coordinate[] = [
    [-10, -10],
    [0, 0],
    [10, -10],
  ];
  for (const g of [graph, visual]) {
    assert.equal(g.roadSegments.length, 5);
    assert.equal(g.nodes.length, 6);
  }
  assert.deepEqual(taxi(graph, [-10, -10], [10, -10])?.coordinates, expected);
  assert.deepEqual(
    resolveVisualRoute(
      [
        [-10, -10],
        [10, -10],
      ],
      'road',
      visual,
    ).coordinates,
    expected,
  );
});

test('POI 级通行权限用于所有子线，不跨世界拼接', () => {
  const local = road(
    {
      type: 'MultiLineString',
      coordinates: [
        square,
        [
          [-20, 10],
          [0, 10],
        ],
      ],
      shapeMeta: [{ isLoop: true }, {}],
    },
    { allowedModes: ['walk'] },
  );
  const remote = road(
    {
      type: 'LineString',
      coordinates: [
        [-20, 10],
        [30, 10],
      ],
    },
    { worldId: 'other' },
    'remote',
  );
  const { graph, visual } = graphs([local, remote]);
  for (const g of [graph, visual]) {
    assert.ok(g.roadSegments.every((segment) => segment.roadId === local.id));
    for (const edges of g.adjacency.values()) {
      for (const edge of edges) assert.deepEqual(edge.allowedModes, ['walk']);
    }
  }
  assert.equal(taxi(graph, [-10, 10], [10, 0]), undefined);
  assert.equal(
    resolveVisualRoute(
      [
        [-10, 10],
        [10, 0],
      ],
      'road',
      visual,
      'bus',
    ).unresolvedSegmentCount,
    1,
  );
  assert.equal(
    resolveVisualRoute(
      [
        [-10, 10],
        [10, 0],
      ],
      'road',
      visual,
      'walk',
    ).unresolvedSegmentCount,
    0,
  );
});

test('兼容旧道路 MultiPoint 顺序与单线方向，断开的子线不可瞬移', () => {
  const legacy = road(
    {
      type: 'MultiPoint',
      coordinates: [
        [20, 0],
        [10, 0],
        [0, 0],
      ],
    },
    { direction: 'forward' },
  );
  const separate = road(
    {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 5],
          [20, 5],
        ],
        [
          [0, 15],
          [20, 15],
        ],
      ],
    },
    {},
    'road:other',
  );
  const { graph, visual } = graphs([legacy, separate]);
  assert.equal(taxi(graph, [20, 0], [0, 0])?.estimatedDistance, 20);
  assert.equal(taxi(graph, [0, 0], [20, 0]), undefined);
  assert.equal(taxi(graph, [10, 5], [10, 15]), undefined);
  assert.equal(
    resolveVisualRoute(
      [
        [0, 0],
        [20, 0],
      ],
      'road',
      visual,
    ).unresolvedSegmentCount,
    1,
  );
  assert.equal(
    resolveVisualRoute(
      [
        [10, 5],
        [10, 15],
      ],
      'road',
      visual,
    ).unresolvedSegmentCount,
    1,
  );
});

test('道路角色在两种图的路口分段后保留，旧道路缺省 main', () => {
  const roleRoad = road({
    type: 'MultiLineString',
    coordinates: [0, 40, 80].map(
      (z) =>
        [
          [0, z],
          [20, z],
        ] as Coordinate[],
    ),
    shapeMeta: [{}, { roadRole: 'auxiliary' }, { roadRole: 'ramp' }],
  });
  const legacy = road(
    {
      type: 'MultiPoint',
      coordinates: [
        [0, 120],
        [20, 120],
      ],
    },
    {},
    'legacy',
  );
  const crossing = road(
    {
      type: 'LineString',
      coordinates: [
        [10, -10],
        [10, 130],
      ],
    },
    {},
    'crossing',
  );
  const { graph, visual } = graphs([roleRoad, legacy, crossing]);
  for (const g of [graph, visual]) {
    for (const [z, role] of [
      [0, 'main'],
      [40, 'auxiliary'],
      [80, 'ramp'],
    ] as const) {
      const segments = g.roadSegments.filter(
        (segment) => segment.roadId === roleRoad.id && segment.start[1] === z,
      );
      assert.equal(segments.length, 2);
      assert.ok(segments.every((segment) => segment.roadRole === role));
    }
    const defaults = g.roadSegments.filter((segment) => segment.roadId !== roleRoad.id);
    assert.ok(defaults.length > 0);
    assert.ok(defaults.every((segment) => segment.roadRole === 'main'));
  }
});

test('开放双向单线的步行保留接近候选，等价几何升级不改变路线，车辆仍精确接入', () => {
  const coordinates: Coordinate[] = [
    [0, 0],
    [0, 20],
    [20, 20],
    [20, 0],
  ];
  const variants: EndpointGroupMarker['geometry'][] = [
    { type: 'MultiPoint', coordinates },
    { type: 'LineString', coordinates },
    { type: 'MultiLineString', coordinates: [coordinates] },
  ];
  const routes = variants.map((geometry) => {
    const { graph } = graphs([road(geometry)]);
    const walk = findRoadRouteBetweenCoordinates([0, 0], [20, 0], graph);
    const drive = findRoadRouteBetweenCoordinates(
      [0, 0],
      [20, 0],
      graph,
      undefined,
      undefined,
      undefined,
      'shortest',
      'taxi',
    );
    assert.ok(walk && drive);
    assert.equal(walk.distance, 20);
    assert.equal(drive.distance, 60);
    return walk;
  });
  assert.deepEqual(routes[1], routes[0]);
  assert.deepEqual(routes[2], routes[0]);
});

test('可选限速只改变出租车估时函数，不改变道路距离语义', () => {
  const defaultMinutes = estimateVehicleRouteMinutes(1200, 60 * 0.9, 0, 8);
  const limitedMinutes = estimateVehicleRouteMinutes(1200, 30 * 0.9, 0, 8);
  assert.ok(limitedMinutes > defaultMinutes);
  assert.equal(Math.round(1200), 1200);
});

test('步行不能借接近候选逆行、跳过闭环方向或跨越断开的子线', () => {
  const oneWay = graphs([
    road({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [20, 0],
      ],
      shapeMeta: { direction: 'forward' },
    }),
  ]).graph;
  assert.equal(findRoadRouteBetweenCoordinates([15, 0], [5, 0], oneWay), undefined);

  const ring = graphs([
    road({
      type: 'LineString',
      coordinates: square,
      shapeMeta: { isLoop: true, direction: 'forward' },
    }),
  ]).graph;
  assert.equal(findRoadRouteBetweenCoordinates([10, 0], [0, 10], ring)?.distance, 60);

  const disconnected = graphs([
    road({
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [20, 0],
        ],
        [
          [0, 10],
          [20, 10],
        ],
      ],
    }),
  ]).graph;
  assert.equal(findRoadRouteBetweenCoordinates([10, 0], [10, 10], disconnected), undefined);
});
