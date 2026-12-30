/** 运行：pnpm exec tsx scripts/checks/verify-transit-route-entrance.ts */
import assert from 'node:assert/strict';
import {
  buildMarkerRoadAccessIndex,
  buildRoadRouteGraph,
  buildTransitSegmentRoute,
  resolveTransitRouteStop,
} from '../../apps/web/lib/map-route-plan/engine';
import type {
  PointMarker,
  TransitLineStopForMap,
  TransitOverviewLine,
} from '../../apps/web/lib/map-route-plan/types';
import { buildBusEntranceIndex } from '../../apps/web/lib/transit-bus-entrance';

function point(id: string, x: number, z: number, parentMarkerId?: string): PointMarker {
  return {
    id,
    label: id,
    sourceLabel: id,
    hasCurrentLanguageLabel: true,
    categoryId: parentMarkerId ? 'entrance' : 'bus-stop',
    parentMarkerId,
    geometry: { type: 'Point', coordinates: [x, z] },
  };
}

const graph = buildRoadRouteGraph(
  [
    {
      id: 'road',
      label: '路',
      sourceLabel: '路',
      hasCurrentLanguageLabel: true,
      categoryId: 'road',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [400, 0],
        ],
      },
      spatial: { networkKind: 'road', direction: 'both', allowedModes: ['bus'] },
    },
  ],
  2,
  64,
  0,
  'fixture',
);
assert.ok(graph);
const a = point('A', 50, 12);
const b = point('B', 150, 90);
const c = point('C', 350, 60);
const entrance = point('in', 175, 5, 'B');
const reverseEntrance = point('out', 225, 7, 'B');
const markers = [a, b, c, entrance, reverseEntrance];
const entrances = buildBusEntranceIndex(markers);
const access = buildMarkerRoadAccessIndex(markers, graph);
const stops: TransitLineStopForMap[] = [a, b, c].map(({ id }, sequence) => ({
  stationSourceId: id,
  stationName: id,
  stationMarkerIds: [id],
  sequence,
}));
stops[1]!.stopLocationRefs = [
  { scope: 'down', markerId: 'in', label: '入口' },
  { scope: 'up', markerId: 'out', label: '出口' },
];
const line: TransitOverviewLine = {
  id: 'fixture',
  mode: 'bus',
  name: '测试线',
  routeMode: 'road',
  stationNames: ['A', 'B', 'C'],
  stationStops: stops,
  routeNodes: [
    { kind: 'station', stationSourceId: 'A', direction: 'both' },
    { kind: 'waypoint', x: 100, z: 20, direction: 'both' },
    { kind: 'station', stationSourceId: 'B', direction: 'both' },
    { kind: 'station', stationSourceId: 'C', direction: 'both' },
  ],
};
for (const direction of ['forward', 'reverse'] as const) {
  const located = stops.map((stop, index) => {
    const resolved = resolveTransitRouteStop(stop, direction, markers[index], markers, entrances);
    assert.ok(resolved);
    return { ...resolved, index };
  });
  assert.deepEqual(located[1]!.center, [150, 90], '接驳坐标不得改写');
  if (direction === 'reverse') located.reverse();
  const route = buildTransitSegmentRoute(located, 'bus', line, direction, graph, access);
  assert.ok(route.resolved, '站中心没有道路投影，但出入口可接入');
  const [x, z] = (direction === 'forward' ? entrance : reverseEntrance).geometry.coordinates;
  const expected = [
    [50, 0],
    [100, 0],
    [x, 0],
    [x, z],
    [x, 0],
    [350, 0],
  ];
  assert.deepEqual(route.coordinates, direction === 'forward' ? expected : expected.reverse());
  assert.equal(route.distance, 300 + 2 * z);
  assert.equal(
    route.measurements.reduce((sum, segment) => sum + segment.distance, 0),
    route.distance,
  );
  delete located[1]!.busEntrance;
  assert.equal(
    buildTransitSegmentRoute(located, 'bus', line, direction, graph, access).resolved,
    false,
    '无出入口且站点超出 60 格时，不能接入全局最近道路',
  );
}
console.log('公交规划和详情走向检查通过：双向出入口、接驳坐标、投影、里程与超距保护。');
