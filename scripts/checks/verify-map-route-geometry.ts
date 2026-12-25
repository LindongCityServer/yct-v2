/**
 * 校验路线几何：真实路网 fixture 上的端点连接与 OD 路线对比（#147③）。
 *
 * 背景：生产地图设置 `roadTiming.junctionSnapTolerance` 为 64 时，端点会被吸附到目标道路
 * 几十格外的中段，即使同一目标道路上几格外就有端点接入点，路线上出现跨路段的“瞬移”连接
 * （#147③ 的 60.14 格 `terminus_snap`）。本检查用 2026-12-19 抓取的真实路网 fixture：
 *
 * 1. 容差 64 下不得出现「近处有接入点却被跳过、改吸附远处中段」的假连接；
 * 2. 真实存在的端点到端点路口（河沿路 998,-328 ↔ 兴岛路 1010,-328）应按 12 格续接；
 * 3. 14 组真实 OD 路线距离与当前修复结果对齐，防止后续改动悄悄改变路线走向；
 * 4. 容差 30 时连接距离不超过 30，保留止血口径作为对照。
 *
 * 运行：`pnpm map:route-geometry:check`
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectMapRoadConnectionProjections,
  type MapRoadConnectionSegment,
} from '../../apps/web/lib/map-road-geometry.ts';
import {
  buildRoadRouteGraph,
  findRoadRouteBetweenCoordinates,
} from '../../apps/web/lib/map-route-plan/engine.ts';
import type { EndpointGroupMarker } from '../../apps/web/lib/map-route-plan/types.ts';
import { LINDONG_ROAD_NETWORK } from './fixtures/lindong-road-network.ts';

type Coordinate = [number, number];

const MAP_DEFAULT_Y = 64;
const WORLD_ID = 'lindong-overworld';
const SAFE_SNAP_DISTANCE = 30;
const JUNCTION_SNAP_TOLERANCE = 64;

const roadMarkers: EndpointGroupMarker[] = LINDONG_ROAD_NETWORK.map((road, index) => ({
  id: `real-road-${index}`,
  label: road.label,
  sourceLabel: road.label,
  categoryId: 'road',
  hasCurrentLanguageLabel: true,
  geometry: { type: 'MultiPoint', coordinates: road.coordinates },
  spatial: { networkKind: 'road', direction: 'both' },
})) as EndpointGroupMarker[];

const roadMarkerByLabel = new Map(roadMarkers.map((marker) => [marker.label, marker]));

function buildGraph(tolerance: number) {
  const graph = buildRoadRouteGraph(roadMarkers, tolerance, MAP_DEFAULT_Y, 0, WORLD_ID);
  assert.ok(graph, '真实路网 fixture 应能构建出道路图');
  return graph;
}

function buildConnectionSegments(): MapRoadConnectionSegment[] {
  const segments: MapRoadConnectionSegment[] = [];
  for (const marker of roadMarkers) {
    const coordinates = marker.geometry.coordinates as Coordinate[];
    for (let index = 1; index < coordinates.length; index += 1) {
      segments.push({
        id: `${marker.id}:${index - 1}`,
        roadId: marker.id,
        start: coordinates[index - 1]!,
        end: coordinates[index]!,
        startIsRoadTerminus: index === 1,
        endIsRoadTerminus: index === coordinates.length - 1,
      });
    }
  }
  return segments;
}

function projectOntoSegment(
  point: Coordinate,
  start: Coordinate,
  end: Coordinate,
): { coordinate: Coordinate; distance: number } {
  const deltaX = end[0] - start[0];
  const deltaZ = end[1] - start[1];
  const lengthSquared = deltaX ** 2 + deltaZ ** 2;
  const ratio =
    lengthSquared === 0
      ? 0
      : Math.min(
          1,
          Math.max(
            0,
            ((point[0] - start[0]) * deltaX + (point[1] - start[1]) * deltaZ) / lengthSquared,
          ),
        );
  const coordinate: Coordinate = [start[0] + deltaX * ratio, start[1] + deltaZ * ratio];
  return {
    coordinate,
    distance: Math.hypot(point[0] - coordinate[0], point[1] - coordinate[1]),
  };
}

/** 目标道路上与端点最近的接入点距离（含被“目标端点/近似平行”规则跳过的地方）。 */
function getNearestTargetRoadDistance(
  point: Coordinate,
  targetRoadId: string,
  segments: readonly MapRoadConnectionSegment[],
): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (const segment of segments) {
    if (segment.roadId !== targetRoadId) {
      continue;
    }
    nearest = Math.min(nearest, projectOntoSegment(point, segment.start, segment.end).distance);
  }
  return nearest;
}

function getRoadDistance(
  graph: ReturnType<typeof buildGraph>,
  originLabel: string,
  destinationLabel: string,
): number {
  const origin = roadMarkerByLabel.get(originLabel)?.geometry.coordinates[0];
  const destinationCoordinates = roadMarkerByLabel.get(destinationLabel)?.geometry.coordinates;
  const destination = destinationCoordinates?.[destinationCoordinates.length - 1];
  assert.ok(origin && destination, `${originLabel} → ${destinationLabel} 的起终点应存在于 fixture`);

  const route = findRoadRouteBetweenCoordinates(
    origin,
    destination,
    graph,
    undefined,
    undefined,
    undefined,
    'shortest',
    'walk',
  );
  assert.ok(
    route,
    `${originLabel} → ${destinationLabel} 应能在真实路网上找到接入点，而不是退化为直线兜底`,
  );
  assert.ok(
    route.roadSegments.length > 0,
    `${originLabel} → ${destinationLabel} 的路线应由真实路段组成`,
  );
  return route.distance;
}

test('真实路网 fixture 按设置容差构图', () => {
  assert.ok(
    roadMarkers.length >= 100,
    `fixture 应包含 ≥100 条真实道路，实际 ${roadMarkers.length}`,
  );
  const graph = buildGraph(JUNCTION_SNAP_TOLERANCE);
  assert.ok(graph.nodes.length >= 500, `路网节点应 ≥500，实际 ${graph.nodes.length}`);
  assert.ok(graph.roadSegments.length >= 400, `路段应 ≥400，实际 ${graph.roadSegments.length}`);
  assert.equal(graph.junctionSnapTolerance, JUNCTION_SNAP_TOLERANCE);
});

test('容差 64 下不再产生“近处有接入点、却吸附远处中段”的假连接', () => {
  const segments = buildConnectionSegments();
  const connections = collectMapRoadConnectionProjections(segments, JUNCTION_SNAP_TOLERANCE);
  assert.ok(connections.length > 0, '真实路网应产生连接');

  for (const connection of connections) {
    assert.ok(
      connection.distance <= JUNCTION_SNAP_TOLERANCE,
      `连接距离 ${connection.distance.toFixed(2)} 不应超过设置容差 ${JUNCTION_SNAP_TOLERANCE}`,
    );
    if (connection.kind !== 'terminus_snap' || connection.distance <= SAFE_SNAP_DISTANCE) {
      continue;
    }
    const targetSegment = segments.find((segment) => segment.id === connection.rightSegmentId);
    assert.ok(targetSegment, '连接应指向已知目标路段');
    const nearestTargetRoadDistance = getNearestTargetRoadDistance(
      connection.leftCoordinate,
      targetSegment.roadId,
      segments,
    );
    // 目标道路上若有不到吸附距离一半的接入点被规则跳过，就不该改吸附到远处中段。
    assert.ok(
      nearestTargetRoadDistance > connection.distance / 2,
      `端点 ${connection.leftCoordinate.map((value) => value.toFixed(1))} 吸附到 ${connection.distance.toFixed(2)} 格外，` +
        `但目标道路上 ${nearestTargetRoadDistance.toFixed(2)} 格处已有接入点，属于假连接`,
    );
  }
});

test('真实端点到端点路口按 12 格续接，而不是吸附到 44.55 格外的中段', () => {
  const segments = buildConnectionSegments();
  const connections = collectMapRoadConnectionProjections(segments, JUNCTION_SNAP_TOLERANCE);
  const heyanTerminus: Coordinate = [998, -328];
  const xingdaoTerminus: Coordinate = [1010, -328];

  const continuation = connections.find(
    (connection) =>
      connection.kind === 'terminus_continuation' &&
      connection.distance > 0 &&
      connection.distance <= 12.5 &&
      ((Math.hypot(
        connection.leftCoordinate[0] - heyanTerminus[0],
        connection.leftCoordinate[1] - heyanTerminus[1],
      ) <= 0.01 &&
        Math.hypot(
          connection.rightCoordinate[0] - xingdaoTerminus[0],
          connection.rightCoordinate[1] - xingdaoTerminus[1],
        ) <= 0.01) ||
        (Math.hypot(
          connection.rightCoordinate[0] - heyanTerminus[0],
          connection.rightCoordinate[1] - heyanTerminus[1],
        ) <= 0.01 &&
          Math.hypot(
            connection.leftCoordinate[0] - xingdaoTerminus[0],
            connection.leftCoordinate[1] - xingdaoTerminus[1],
          ) <= 0.01)),
  );
  assert.ok(continuation, '河沿路终点应和兴岛路终点按 12 格续接');

  const falseSnap = connections.find(
    (connection) =>
      connection.kind === 'terminus_snap' &&
      connection.distance > SAFE_SNAP_DISTANCE &&
      Math.hypot(
        connection.leftCoordinate[0] - heyanTerminus[0],
        connection.leftCoordinate[1] - heyanTerminus[1],
      ) <= 0.01,
  );
  assert.equal(falseSnap, undefined, '河沿路终点不应再吸附到兴岛路 44.55 格外的中段');
});

test('容差 30 的止血口径保持：连接距离不超过 30', () => {
  const segments = buildConnectionSegments();
  const connections = collectMapRoadConnectionProjections(segments, SAFE_SNAP_DISTANCE);
  for (const connection of connections) {
    assert.ok(
      connection.distance <= SAFE_SNAP_DISTANCE,
      `容差 30 时连接距离 ${connection.distance.toFixed(2)} 不应超过 30`,
    );
  }
});

test('14 组真实 OD 路线对比：距离与修复后的路线结果一致', () => {
  const graph = buildGraph(JUNCTION_SNAP_TOLERANCE);
  const expectedRoutes: Array<{ from: string; to: string; distance: number }> = [
    { from: '市府大路', to: '文化街', distance: 3130.74 },
    { from: '丰兴路', to: '拉布尼路', distance: 3055.67 },
    { from: '河沿路', to: '兴岛路', distance: 331.54 },
    { from: '远航路', to: '冰雪大马路', distance: 3820.01 },
    { from: '翠竹大街', to: '南环路', distance: 10765.2 },
    { from: '青年大街', to: '河沿路', distance: 7324.65 },
    { from: '兴岛路', to: '红树街', distance: 5259.16 },
    { from: '钟楼大街', to: '学院路', distance: 882 },
    { from: '府后街', to: '中华路', distance: 1501.31 },
    { from: '南一马路', to: '胜利南街', distance: 1991 },
    { from: '曙光路', to: '临港大街', distance: 10512.88 },
    { from: '泉眼背路', to: '南环路', distance: 868.24 },
    { from: '雪龙大街', to: '魂雪路', distance: 773.85 },
    { from: '宣实后巷', to: '怒江街', distance: 1055.86 },
  ];
  assert.ok(expectedRoutes.length >= 10, 'OD 对比至少 10 组');

  for (const route of expectedRoutes) {
    const actual = getRoadDistance(graph, route.from, route.to);
    const tolerance = Math.max(1, route.distance * 0.005);
    assert.ok(
      Math.abs(actual - route.distance) <= tolerance,
      `${route.from} → ${route.to} 路线距离 ${actual.toFixed(2)} 与期望 ${route.distance} 相差超过 ${tolerance.toFixed(2)}`,
    );
  }
});

test('真实 OD 的开放双向单线升级为单条 MultiLineString 后保留步行接近和离开候选', () => {
  const origin = roadMarkerByLabel.get('丰兴路')!.geometry.coordinates[0] as Coordinate;
  const destination = roadMarkerByLabel.get('拉布尼路')!.geometry.coordinates.at(-1) as Coordinate;
  const routes = (['LineString', 'MultiLineString'] as const).map((type) => {
    const markers: EndpointGroupMarker[] = roadMarkers.map((marker) => {
      const coordinates = marker.geometry.coordinates as Coordinate[];
      return {
        ...marker,
        geometry:
          type === 'LineString' ? { type, coordinates } : { type, coordinates: [coordinates] },
      };
    });
    const graph = buildRoadRouteGraph(markers, JUNCTION_SNAP_TOLERANCE, MAP_DEFAULT_Y, 0, WORLD_ID);
    assert.ok(graph);
    const route = findRoadRouteBetweenCoordinates(origin, destination, graph);
    assert.ok(route);
    assert.ok(Math.abs(route.distance - 3055.67) < 0.01);
    assert.ok(route.roadSegments.some((segment) => segment.kind === 'approach'));
    assert.ok(route.roadSegments.some((segment) => segment.kind === 'depart'));
    return route;
  });
  assert.deepEqual(routes[1], routes[0]);
});
