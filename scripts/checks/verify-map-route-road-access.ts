/**
 * 校验 POI 接入道路时的垂直回退规则。
 *
 * 背景：`spatial.defaultY` 表示 POI 所在高度（2.5D/地形高度）。道路数据若仍按地图默认 Y 参与
 * 路由，强制“POI 与道路必须完全同层”会让海拔相差 1 格的临街 POI 拿不到任何接入候选，
 * 表现为地图导航退化成直线估算、打车方案消失。
 *
 * 期望：
 * 1. 严格同层道路存在时优先使用它（保留不同高度道路的隔离语义）；
 * 2. 严格同层没有任何道路时，回退为按二维距离接入最近道路，而不是直接判定不可达。
 *
 * 运行：pnpm exec tsx scripts/checks/verify-map-route-road-access.ts
 */
import assert from 'node:assert/strict';
import {
  buildMarkerRoadAccessIndex,
  buildRoadRouteGraph,
} from '../../apps/web/lib/map-route-plan/engine';
import type {
  CenterableMarker,
  EndpointGroupMarker,
  PointMarker,
} from '../../apps/web/lib/map-route-plan/types';

const mapDefaultY = 64;
const worldId = 'lindong-overworld';
const allowedModes = ['walk', 'taxi', 'bus', 'coach'] as const;

function createRoad(input: {
  id: string;
  label: string;
  coordinates: Array<[number, number]>;
  coordinateY?: Array<number | null>;
}): EndpointGroupMarker {
  return {
    id: input.id,
    label: input.label,
    sourceLabel: input.label,
    categoryId: 'road',
    hasCurrentLanguageLabel: true,
    geometry: { type: 'LineString', coordinates: input.coordinates },
    spatial: {
      networkKind: 'road',
      direction: 'both',
      allowedModes: [...allowedModes],
      ...(input.coordinateY ? { coordinateY: input.coordinateY } : {}),
    },
  } as unknown as EndpointGroupMarker;
}

function createPoi(input: {
  id: string;
  label: string;
  coordinate: [number, number];
  defaultY?: number;
  addressRoadMarkerId?: string;
}): PointMarker {
  return {
    id: input.id,
    label: input.label,
    sourceLabel: input.label,
    categoryId: 'scenery',
    hasCurrentLanguageLabel: true,
    geometry: { type: 'Point', coordinates: input.coordinate },
    ...(input.defaultY === undefined && !input.addressRoadMarkerId
      ? {}
      : {
          spatial: {
            worldId,
            ...(input.defaultY === undefined ? {} : { defaultY: input.defaultY }),
          },
        }),
    ...(input.addressRoadMarkerId ? { addressRoadMarkerId: input.addressRoadMarkerId } : {}),
  } as unknown as PointMarker;
}

function createShapePoi(input: {
  id: string;
  label: string;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  addressRoadMarkerId?: string;
}): CenterableMarker {
  return {
    id: input.id,
    label: input.label,
    sourceLabel: input.label,
    categoryId: 'facility',
    hasCurrentLanguageLabel: true,
    geometry: { type: 'Rectangle', bounds: input.bounds },
    ...(input.addressRoadMarkerId ? { addressRoadMarkerId: input.addressRoadMarkerId } : {}),
  } as unknown as CenterableMarker;
}

function buildGraph(roads: EndpointGroupMarker[]) {
  const graph = buildRoadRouteGraph(roads, 30, mapDefaultY, 0, worldId);
  assert.ok(graph, '测试路网应能构建出道路图');
  return graph;
}

// 场景 1：临街 POI 的高度与道路不同（地形/2.5D 底座），仍应拿到道路接入候选。
{
  const roads = [
    createRoad({
      id: 'road:ground',
      label: '临街路',
      coordinates: [
        [0, 0],
        [100, 0],
      ],
    }),
  ];
  const graph = buildGraph(roads);
  const poi = createPoi({
    id: 'poi:elevated',
    label: '海拔高1格的临街地点',
    coordinate: [50, 1],
    defaultY: 65,
  });
  const access = buildMarkerRoadAccessIndex([poi], graph);
  const candidates = access.get(poi.id) ?? [];
  assert.ok(candidates.length > 0, '高度差 1 格的临街 POI 仍应接入道路');
  assert.equal(candidates[0]?.roadId, 'road:ground');
}

// 场景 2：严格同层道路存在时，即使另一条不同高度道路更近，也应优先同层道路。
{
  const roads = [
    createRoad({
      id: 'road:same-level',
      label: '同层路',
      coordinates: [
        [0, -2],
        [100, -2],
      ],
      coordinateY: [65, 65],
    }),
    createRoad({
      id: 'road:lower-level',
      label: '低层路',
      coordinates: [
        [0, 0],
        [100, 0],
      ],
    }),
  ];
  const graph = buildGraph(roads);
  const poi = createPoi({ id: 'poi:level', label: '同层地点', coordinate: [50, 0], defaultY: 65 });
  const candidates = buildMarkerRoadAccessIndex([poi], graph).get(poi.id) ?? [];
  assert.ok(candidates.length > 0, '同层 POI 应接入道路');
  assert.equal(candidates[0]?.roadId, 'road:same-level', '同层道路应优先于更近的不同高度道路');
}

// 场景 3：绑定指定道路时继续尊重显式绑定，不因高度差放弃接入。
{
  const roads = [
    createRoad({
      id: 'road:bound',
      label: '绑定路',
      coordinates: [
        [0, 5],
        [100, 5],
      ],
    }),
    createRoad({
      id: 'road:other',
      label: '其它路',
      coordinates: [
        [0, 0],
        [100, 0],
      ],
    }),
  ];
  const graph = buildGraph(roads);
  const poi = createPoi({
    id: 'poi:bound',
    label: '绑定道路的地点',
    coordinate: [50, 3],
    defaultY: 70,
    addressRoadMarkerId: 'road:bound',
  });
  const candidates = buildMarkerRoadAccessIndex([poi], graph).get(poi.id) ?? [];
  assert.equal(candidates.length, 1, '显式绑定道路时应只返回绑定道路的接入候选');
  assert.equal(candidates[0]?.roadId, 'road:bound');
}

// 场景 4：没有高度信息的 POI 行为保持不变。
{
  const roads = [
    createRoad({
      id: 'road:plain',
      label: '普通路',
      coordinates: [
        [0, 0],
        [100, 0],
      ],
    }),
  ];
  const graph = buildGraph(roads);
  const poi = createPoi({ id: 'poi:plain', label: '普通地点', coordinate: [50, 1] });
  const candidates = buildMarkerRoadAccessIndex([poi], graph).get(poi.id) ?? [];
  assert.ok(candidates.length > 0, '无高度信息的 POI 应正常接入道路');
}

// 场景 5：区域/楼栋（Rectangle / Polygon）端点也必须有道路接入候选，不能退回直线估算。
{
  const roads = [
    createRoad({
      id: 'road:frontage',
      label: '临街路',
      coordinates: [
        [0, 0],
        [100, 0],
      ],
    }),
  ];
  const graph = buildGraph(roads);
  const shape = createShapePoi({
    id: 'shape:building',
    label: '没有入口子 POI 的楼栋',
    bounds: { minX: 35, maxX: 65, minZ: 12, maxZ: 40 },
  });
  const candidates = buildMarkerRoadAccessIndex([shape], graph).get(shape.id) ?? [];
  assert.ok(candidates.length > 0, '区域/楼栋端点也必须拿到道路接入候选');
  assert.equal(candidates[0]?.roadId, 'road:frontage');
}

// 场景 6：显式绑定的道路不存在时，退回最近道路而不是整条路线失败。
{
  const roads = [
    createRoad({
      id: 'road:fallback',
      label: '兜底路',
      coordinates: [
        [0, 0],
        [100, 0],
      ],
    }),
  ];
  const graph = buildGraph(roads);
  const shape = createShapePoi({
    id: 'shape:stale-binding',
    label: '地址道路失效的楼栋',
    bounds: { minX: 35, maxX: 65, minZ: 2, maxZ: 20 },
    addressRoadMarkerId: 'road:deleted',
  });
  const candidates = buildMarkerRoadAccessIndex([shape], graph).get(shape.id) ?? [];
  assert.ok(candidates.length > 0, '绑定道路失效时应回退到最近可路由道路');
  assert.equal(candidates[0]?.roadId, 'road:fallback');
}

console.log(
  '地图路线规划 POI 道路接入校验通过：高度差回退、同层优先、显式绑定、普通接入、区域/楼栋接入、绑定失效兜底。',
);
