import type { MapGeometry, MapMarkerSnapshot } from '@yct/contracts';
import {
  getCoordinateBounds,
  getCoordinateChainDistance,
  getGeometryCoordinates,
} from '../map-spatial';
import { collectMapRoadConnectionProjections, orderMapRoadCoordinates } from '../map-road-geometry';
import { getPoiLineShapeClosedCoordinates, getPoiLineShapes } from '../map-poi-geometry-shapes';
import { getTransitStopLocationMarkerIdsForDirection } from '../transit-stop-location';
import {
  isTransitLineDirectionIncluded,
  type TransitLineTravelDirection,
} from '../transit-line-direction';
import { getTransitStationNameMatchKeys } from '../transit-station-detail-match';
import type {
  CenterableMarker,
  RegionGeometry,
  RoadRouteNode,
  RoadRouteSegment,
  TransitLineStopForMap,
  TransitOverviewLine,
} from './types';

/** 去掉地图标记文本里的分隔符和多余空白，供搜索、匹配和展示共用。 */
export function normalizeMarkerDisplayText(value: string): string {
  return value
    .replace(/[|｜]+/g, '')
    .replace(/[\s\u3000]+/g, ' ')
    .trim();
}

/** 与地图端一致的实体名称本地化：中文源文本保留紧凑写法，其他语言优先使用译名。 */
export function resolveLocalizedLabel(
  sourceText: string,
  localizedLabels: Partial<Record<string, string>> | undefined,
  locale: string,
): string {
  const normalizedSourceText =
    sourceText.replace(/[\s\u3000|｜]+/g, '').trim() || sourceText.trim();
  if (locale === 'zh-CN') {
    return normalizedSourceText;
  }
  return localizedLabels?.[locale]?.trim() || normalizedSourceText;
}

export function formatMarkerDisplayName(value: string): string {
  return normalizeMarkerDisplayText(value) || value.trim();
}

export function normalizeMarkerSearchText(value: string): string {
  return normalizeMarkerDisplayText(value)
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase();
}

export function getMarkerIconBaseName(fileName?: string): string {
  return (
    fileName
      ?.trim()
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.[^.]+$/, '')
      .toLowerCase() ?? ''
  );
}

export function isExitMarkerIcon(fileName?: string): boolean {
  return getMarkerIconBaseName(fileName).startsWith('exit');
}

export function isWayAccessMarkerIcon(fileName?: string): boolean {
  const baseName = getMarkerIconBaseName(fileName);
  return baseName === 'way-in' || baseName === 'way-out';
}

export function getMarkerCenter(marker: CenterableMarker): [number, number] | undefined {
  if (marker.geometry.type === 'Point') {
    return marker.geometry.coordinates;
  }

  const coordinates = getGeometryCoordinates(marker.geometry);
  if (coordinates.length === 0) {
    return undefined;
  }
  const bounds = getCoordinateBounds(coordinates);
  return [(bounds.minX + bounds.maxX) / 2, (bounds.minZ + bounds.maxZ) / 2];
}

/**
 * 道路走向：只有真正乱序的坐标才需要按最近邻重排。
 * 新建的线性道路（LineString）按录入顺序保存；旧道路分类散点也会在接口侧预先排序，
 * 这两类数据再排一次会被重新选起点、把走向打乱甚至反向，因此只在重排后明显更短时才采用。
 */
export function getRoadTraceCoordinates(marker: {
  geometry: MapGeometry;
}): Array<[number, number]> {
  if (marker.geometry.type === 'LineString' || marker.geometry.type === 'MultiLineString') {
    return (
      getPoiLineShapes(marker.geometry)
        .map((shape) => getPoiLineShapeClosedCoordinates(shape.coordinates, shape.meta))
        .sort(
          (left, right) => getCoordinateChainDistance(right) - getCoordinateChainDistance(left),
        )[0] ?? []
    );
  }
  const coordinates = getGeometryCoordinates(marker.geometry);
  if (coordinates.length < 3) {
    return coordinates;
  }
  const ordered = orderMapRoadCoordinates(coordinates);
  const orderedDistance = getCoordinateChainDistance(ordered);
  return orderedDistance < getCoordinateChainDistance(coordinates) * 0.98 ? ordered : coordinates;
}

/** 两种路由共用的原始路段。只有检测路口时按子线分组，不能把子线 ID 当成 POI ID。 */
export function buildRoadGraphBase(
  markers: MapMarkerSnapshot['markers'],
  defaultY: number,
  verticalTolerance: number,
  junctionSnapTolerance: number,
  worldId?: string,
) {
  const nodes: RoadRouteNode[] = [];
  const segments: RoadRouteSegment[] = [];
  for (const marker of markers) {
    if (worldId && marker.spatial?.worldId && marker.spatial.worldId !== worldId) continue;
    const { geometry, spatial } = marker;
    const allowedModes: RoadRouteSegment['allowedModes'] = spatial?.allowedModes
      ? [...new Set(spatial.allowedModes)]
      : spatial?.networkKind === 'pedestrian' || marker.categoryId === 'pedestrian-path'
        ? ['walk']
        : ['walk', 'taxi', 'bus', 'coach'];
    if (!allowedModes.length) continue;
    const verticalConnector = Boolean(spatial?.verticalConnectorKind);
    const roadLabel = formatMarkerDisplayName(marker.label);
    const fallbackY = spatial?.defaultY ?? defaultY;
    // 旧道路点组沿用原先的走向推断；重排时高度跟随原坐标，不能按重排后的下标取值。
    const shapes =
      geometry.type === 'MultiPoint'
        ? [
            {
              id: `legacy-line-0`,
              meta: { id: undefined },
              coordinates: getRoadTraceCoordinates(marker),
              coordinateYs: spatial?.coordinateY,
              direction: spatial?.direction ?? 'both',
              isLoop: false,
              roadRole: 'main' as const,
              speedLimitKmh: undefined,
              index: 0,
            },
          ]
        : getPoiLineShapes(geometry, spatial);
    const legacyYs =
      geometry.type === 'MultiPoint' && spatial?.coordinateY
        ? new Map(geometry.coordinates.map((point, index) => [point, spatial.coordinateY?.[index]]))
        : undefined;
    for (const shape of shapes) {
      const shapeId = JSON.stringify([marker.id, shape.id]);
      const points: RoadRouteNode[] = [];
      shape.coordinates.forEach((coordinate, index) => {
        const previous = points.at(-1)?.coordinate;
        if (previous && previous[0] === coordinate[0] && previous[1] === coordinate[1]) return;
        const y = legacyYs ? legacyYs.get(coordinate) : shape.coordinateYs?.[index];
        points.push({
          id: `${shapeId}:${index}`,
          roadId: marker.id,
          roadLabel,
          coordinate,
          y: y ?? fallbackY,
        });
      });
      const first = points[0];
      const last = points.at(-1);
      if (!first || !last || points.length < 2) continue;
      // 旧线可能显式重复首点。闭合边必须回到原节点（包括其高度），而非同坐标的新节点。
      const repeated =
        first.coordinate[0] === last.coordinate[0] && first.coordinate[1] === last.coordinate[1];
      const loop = shape.isLoop || repeated;
      if (repeated) points.pop();
      if (loop && new Set(points.map((point) => point.coordinate.join(','))).size < 3) continue;
      nodes.push(...points);
      if (loop) points.push(first);
      for (let index = 1; index < points.length; index += 1) {
        const start = points[index - 1]!;
        const end = points[index]!;
        if (!verticalConnector && Math.abs(start.y - end.y) > verticalTolerance) continue;
        segments.push({
          id: `${shapeId}:${index - 1}`,
          shapeId,
          roadShapeId: shape.meta.id,
          roadId: marker.id,
          roadLabel,
          allowedModes,
          direction: shape.direction,
          roadRole: shape.roadRole,
          speedLimitKmh: shape.meta.speedLimitKmh,
          allowsWalkingAccess: shapes.length === 1 && !loop && shape.direction === 'both',
          verticalConnector,
          start: start.coordinate,
          startY: start.y,
          startNodeId: start.id,
          startIsRoadTerminus: !loop && index === 1,
          end: end.coordinate,
          endY: end.y,
          endNodeId: end.id,
          endIsRoadTerminus: !loop && index === points.length - 1,
        });
      }
    }
  }
  if (nodes.length < 2 || nodes.length > 1200) return undefined;
  const connections = collectMapRoadConnectionProjections(
    segments.map((segment) => ({ ...segment, roadId: segment.shapeId })),
    junctionSnapTolerance,
  );
  // 同一子线也可能自交或再次经过已有节点。只补真实交点，不在相邻折线段之间推断吸附。
  const segmentsByShape = new Map<string, RoadRouteSegment[]>();
  for (const segment of segments) {
    const group = segmentsByShape.get(segment.shapeId) ?? [];
    group.push(segment);
    segmentsByShape.set(segment.shapeId, group);
  }
  for (const group of segmentsByShape.values()) {
    const byId = new Map(group.map((segment) => [segment.id, segment]));
    connections.push(
      ...collectMapRoadConnectionProjections(
        group.map((segment) => ({ ...segment, roadId: segment.id })),
        0,
      ).filter((candidate) => {
        const left = byId.get(candidate.leftSegmentId)!;
        const right = byId.get(candidate.rightSegmentId)!;
        return (
          left.startNodeId !== right.startNodeId &&
          left.startNodeId !== right.endNodeId &&
          left.endNodeId !== right.startNodeId &&
          left.endNodeId !== right.endNodeId
        );
      }),
    );
  }
  return { nodes, segments, connections };
}

/** 控制点已经落在道路上时，不允许从另一处接入来绕过单行限制或跨越断路。 */
export function preferExactRoadAccess<T extends { distanceToPoint: number }>(candidates: T[]): T[] {
  const exact = candidates.filter((candidate) => candidate.distanceToPoint <= 0.01);
  return exact.length ? exact : candidates;
}

export function getDirectionalLineStops(
  line: TransitOverviewLine,
  direction: TransitLineTravelDirection,
): TransitLineStopForMap[] {
  const sourceStops: TransitLineStopForMap[] =
    line.stationStops && line.stationStops.length > 0
      ? line.stationStops
      : line.stationNames.map((stationName, sequence) => ({
          stationName,
          operationStatus: 'operating' as const,
          displayStationName: line.displayStationNames?.[sequence],
          sequence,
        }));

  const filteredStops = sourceStops
    .filter((stop) => isTransitLineStopVisibleInDirection(stop, direction))
    .map((stop) => {
      const configuredLocationMarkerIds = new Set(
        (stop.stopLocationRefs ?? []).map((ref) => ref.markerId),
      );
      return {
        ...stop,
        stationMarkerIds: [
          ...getTransitStopLocationMarkerIdsForDirection(stop.stopLocationRefs, direction),
          ...(stop.stationMarkerIds ?? []).filter(
            (markerId) => !configuredLocationMarkerIds.has(markerId),
          ),
        ].filter((markerId, index, markerIds) => markerIds.indexOf(markerId) === index),
      };
    });

  const sortedStops = [...filteredStops].sort((left, right) => left.sequence - right.sequence);
  return direction === 'forward' ? sortedStops : sortedStops.reverse();
}

function isTransitLineStopVisibleInDirection(
  stop: TransitLineStopForMap,
  direction: TransitLineTravelDirection,
): boolean {
  return isTransitLineDirectionIncluded(stop.oneWay, direction);
}

export function isTransitStationPoi(marker: MapMarkerSnapshot['markers'][number]): boolean {
  return Boolean(
    marker.categoryId &&
    [
      'airport',
      'bus-stop',
      'coach-station',
      'ferry-port',
      'metro-station',
      'railway-station',
      'tram-station',
    ].includes(marker.categoryId),
  );
}

export function isMetroStationPoi(
  marker: Pick<MapMarkerSnapshot['markers'][number], 'categoryId'>,
): boolean {
  return marker.categoryId === 'metro-station';
}

export function getMarkerStationNameMatchKeys(marker: {
  label: string;
  sourceLabel?: string;
}): string[] {
  return dedupeValues([
    ...getTransitStationNameMatchKeys(marker.sourceLabel ?? marker.label),
    ...getTransitStationNameMatchKeys(marker.label),
  ]);
}

export function dedupeValues<T>(values: T[]): T[] {
  return [...new Set(values)];
}

export function isCoordinateInsideRegion(
  coordinate: [number, number],
  region: RegionGeometry,
): boolean {
  if (region.type === 'Rectangle') {
    return isCoordinateInsideRectangle(coordinate, region.bounds);
  }
  if (region.type === 'MultiRectangle') {
    return region.rectangles.some((bounds) => isCoordinateInsideRectangle(coordinate, bounds));
  }
  if (region.type === 'Polygon') {
    return isCoordinateInsidePolygon(coordinate, region.coordinates);
  }
  return region.coordinates.some((polygon) => isCoordinateInsidePolygon(coordinate, polygon));
}

function isCoordinateInsideRectangle(
  [x, z]: [number, number],
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number },
): boolean {
  return x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ;
}

function isCoordinateInsidePolygon(
  coordinate: [number, number],
  rings: Array<Array<[number, number]>>,
): boolean {
  let inside = false;
  for (const ring of rings) {
    if (isCoordinateOnRingBoundary(coordinate, ring)) {
      return true;
    }
    if (isCoordinateInsideRing(coordinate, ring)) {
      inside = !inside;
    }
  }
  return inside;
}

function isCoordinateOnRingBoundary(
  coordinate: [number, number],
  ring: Array<[number, number]>,
): boolean {
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const start = ring[previous];
    const end = ring[index];
    if (start && end && isCoordinateOnSegment(coordinate, start, end)) {
      return true;
    }
  }
  return false;
}

export function isCoordinateOnSegment(
  [x, z]: [number, number],
  [startX, startZ]: [number, number],
  [endX, endZ]: [number, number],
): boolean {
  const cross = (x - startX) * (endZ - startZ) - (z - startZ) * (endX - startX);
  if (Math.abs(cross) > 1e-9) {
    return false;
  }
  return (
    x >= Math.min(startX, endX) &&
    x <= Math.max(startX, endX) &&
    z >= Math.min(startZ, endZ) &&
    z <= Math.max(startZ, endZ)
  );
}

function isCoordinateInsideRing([x, z]: [number, number], ring: Array<[number, number]>): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const currentPoint = ring[index];
    const previousPoint = ring[previous];
    if (!currentPoint || !previousPoint) {
      continue;
    }
    const intersects =
      currentPoint[1] > z !== previousPoint[1] > z &&
      x <
        ((previousPoint[0] - currentPoint[0]) * (z - currentPoint[1])) /
          (previousPoint[1] - currentPoint[1]) +
          currentPoint[0];
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

export function rectangleBoundsToMapCoordinates(bounds: {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}): Array<[number, number]> {
  return [
    [bounds.minX, bounds.minZ],
    [bounds.maxX, bounds.minZ],
    [bounds.maxX, bounds.maxZ],
    [bounds.minX, bounds.maxZ],
    [bounds.minX, bounds.minZ],
  ];
}

export function interpolateCoordinate(
  from: [number, number],
  to: [number, number],
  ratio: number,
): [number, number] {
  return [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio];
}
