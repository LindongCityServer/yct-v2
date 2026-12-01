/**
 * 横版公交线路详情的走向图视野。
 *
 * 渲染层和数据层共用同一套几何：
 * - 渲染层按 `resolveTransitRouteMapView` 把线路与站点等比投影到地图版位，保证线路不被裁切；
 * - 数据层用同一个视野挑周边道路，避免「地图上明明有路，但生成数据时没带到」——
 *   旧逻辑按线路包围盒外扩 12% 取路，而版位按短边铺满后长边方向的可视范围往往更大，
 *   导致地图四周留白处的道路整片缺失。
 */
export interface TransitRouteMapBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface TransitRouteMapView {
  /** 版位可见范围（世界坐标）。 */
  visibleBounds: TransitRouteMapBounds;
  scale: number;
  offsetX: number;
  offsetY: number;
}

/** 线路走向图在版位内四周的留白（layout 单位，对应模板坐标里的像素）。 */
export const TRANSIT_ROUTE_MAP_PADDING = 4;
/**
 * 线路内容再额外缩进版位的比例（每侧）：让几条街区宽的周边路网露出来，
 * 走向图读起来像地图，而不是一条贴满版位的折线。
 */
export const TRANSIT_ROUTE_MAP_CONTENT_MARGIN = 0.08;
/**
 * 走向图最多带多少段周边道路：地图版位只有 72×106，再密也看不清，
 * 同时要保证整段 `routeMapData`（字段上限 16k 字符）放得下。
 */
export const TRANSIT_ROUTE_MAP_MAXIMUM_CONTEXT_ROADS = 280;

export function resolveTransitRouteMapView(
  contentBounds: TransitRouteMapBounds,
  layoutWidth: number,
  layoutHeight: number,
): TransitRouteMapView {
  const padding = Math.max(
    0,
    Math.min(TRANSIT_ROUTE_MAP_PADDING, Math.min(layoutWidth, layoutHeight) / 4),
  );
  const innerWidth = Math.max(layoutWidth - padding * 2, 1);
  const innerHeight = Math.max(layoutHeight - padding * 2, 1);
  const spanX = Math.max(contentBounds.maxX - contentBounds.minX, Number.EPSILON);
  const spanZ = Math.max(contentBounds.maxZ - contentBounds.minZ, Number.EPSILON);
  const centerX = (contentBounds.minX + contentBounds.maxX) / 2;
  const centerZ = (contentBounds.minZ + contentBounds.maxZ) / 2;
  // 线路等比缩放：短边方向按 CONTENT_MARGIN 再缩进一圈，长边方向多出来的版位留给周边路网。
  const contentFitRatio = 1 - Math.min(Math.max(TRANSIT_ROUTE_MAP_CONTENT_MARGIN, 0), 0.2) * 2;
  const scale = Math.min(
    (innerWidth * contentFitRatio) / spanX,
    (innerHeight * contentFitRatio) / spanZ,
  );
  const visibleSpanX = innerWidth / scale;
  const visibleSpanZ = innerHeight / scale;
  return {
    visibleBounds: {
      minX: centerX - visibleSpanX / 2,
      maxX: centerX + visibleSpanX / 2,
      minZ: centerZ - visibleSpanZ / 2,
      maxZ: centerZ + visibleSpanZ / 2,
    },
    scale,
    offsetX: (layoutWidth - visibleSpanX * scale) / 2,
    offsetY: (layoutHeight - visibleSpanZ * scale) / 2,
  };
}

export function projectTransitRouteMapCoordinate(
  coordinate: [number, number],
  view: TransitRouteMapView,
): [number, number] {
  return [
    view.offsetX + (coordinate[0] - view.visibleBounds.minX) * view.scale,
    view.offsetY + (coordinate[1] - view.visibleBounds.minZ) * view.scale,
  ];
}

/** 道路取样范围：地图版位实际可见的世界坐标矩形（额外留半条路宽，避免贴边道路被截掉）。 */
export function resolveTransitRouteMapContextBounds(
  contentBounds: TransitRouteMapBounds,
  layoutWidth: number,
  layoutHeight: number,
): TransitRouteMapBounds {
  const view = resolveTransitRouteMapView(contentBounds, layoutWidth, layoutHeight);
  const margin = Math.max(1 / view.scale, 0);
  return {
    minX: view.visibleBounds.minX - margin,
    maxX: view.visibleBounds.maxX + margin,
    minZ: view.visibleBounds.minZ - margin,
    maxZ: view.visibleBounds.maxZ + margin,
  };
}

export interface TransitRouteMapLayoutSize {
  width: number;
  height: number;
}

/**
 * 走向图周边道路：只保留地图版位实际可见范围里的路段，
 * 去重后按到线路的距离取前 N 段（远的道路在版位上只剩边缘，先保证线路附近的路网完整）。
 */
export function collectTransitRouteMapContextRoads(input: {
  segments: Iterable<[number, number, number, number]>;
  route: Array<[number, number]>;
  layout: TransitRouteMapLayoutSize;
  maximumCount: number;
}): Array<[number, number, number, number]> {
  const contextBounds = resolveTransitRouteMapContextBounds(
    getCoordinateBounds(input.route),
    input.layout.width,
    input.layout.height,
  );
  const seen = new Set<string>();
  const candidates: Array<{ segment: [number, number, number, number]; distance: number }> = [];
  for (const rawSegment of input.segments) {
    if (!isRoadSegmentInsideBounds(rawSegment, contextBounds)) {
      continue;
    }
    const segment = rawSegment.map(roundTransitRouteMapNumber) as [number, number, number, number];
    const key = getRoadSegmentKey(segment);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    candidates.push({
      segment,
      distance: getRoadSegmentDistanceToRoute(rawSegment, input.route),
    });
  }
  candidates.sort((left, right) => left.distance - right.distance);
  return candidates.slice(0, input.maximumCount).map(({ segment }) => segment);
}

function getCoordinateBounds(coordinates: Array<[number, number]>): TransitRouteMapBounds {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const [x, z] of coordinates) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minZ, maxZ };
}

function roundTransitRouteMapNumber(value: number): number {
  return Math.round(value * 10) / 10;
}

function isRoadSegmentInsideBounds(
  [startX, startZ, endX, endZ]: [number, number, number, number],
  bounds: TransitRouteMapBounds,
): boolean {
  return (
    Math.max(startX, endX) >= bounds.minX &&
    Math.min(startX, endX) <= bounds.maxX &&
    Math.max(startZ, endZ) >= bounds.minZ &&
    Math.min(startZ, endZ) <= bounds.maxZ
  );
}

function getRoadSegmentKey([startX, startZ, endX, endZ]: [number, number, number, number]): string {
  const start = `${startX}:${startZ}`;
  const end = `${endX}:${endZ}`;
  return start <= end ? `${start}|${end}` : `${end}|${start}`;
}

/** 路段中点到线路采样点的最短距离：越小说明越靠近线路，优先保留。 */
function getRoadSegmentDistanceToRoute(
  [startX, startZ, endX, endZ]: [number, number, number, number],
  route: Array<[number, number]>,
): number {
  const middleX = (startX + endX) / 2;
  const middleZ = (startZ + endZ) / 2;
  let nearest = Number.POSITIVE_INFINITY;
  for (const [x, z] of route) {
    const distance = (x - middleX) ** 2 + (z - middleZ) ** 2;
    if (distance < nearest) {
      nearest = distance;
    }
  }
  return nearest;
}
