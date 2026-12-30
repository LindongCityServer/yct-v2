/**
 * 交通线路走向的纯坐标解析。
 *
 * 地图上的线路标记（`transit-line-*`）会把线路停站与途经点解析成坐标序列，再由
 * `/api/map/markers` 投影成 `transitLineSegments`。站点标记不一定是点：后台允许把站台面
 * 画成 Rectangle / MultiRectangle / Polygon / MultiPolygon 等区域几何。这时必须用区域代表点
 * 参与连线，否则整条线路会少一段；但标记本身仍按原几何渲染，区域标记不会被改成点。
 *
 * 代表点统一取包围盒中心：与 `getMap3DMarkerCenter` 的取景语义、
 * `getGeometryRepresentativeCoordinate` 的列表/标签语义保持一致。
 */
import type { MapGeometry, MapMarkerSnapshot } from '@yct/contracts';
import { getGeometryRepresentativeCoordinate } from './map-geometry-coordinate';
import type { TransitLineStopSummary, TransitLineSummary } from './legacy-transit';
import {
  isTransitLineDirectionIncluded,
  type TransitLineTravelDirection,
} from './transit-line-direction';
import { getTransitStopLocationMarkerIdsForDirection } from './transit-stop-location';
import {
  buildBusEntranceIndex,
  findBusEntrance,
  getBusStopBindingIds,
  type BusEntranceIndex,
} from './transit-bus-entrance';
import { getTransitStationNameMatchKeys } from './transit-station-detail-match';
import {
  getTransitPoiMarkerModes,
  isTransitPoiMarkerCompatibleWithStation,
} from './transit-station-mode';

export type TransitStationMarker = MapMarkerSnapshot['markers'][number];

/** 可作为站点候选的标记类别：线路找不到同方式标记时，允许同名同类车站兜底。 */
const transitStationCategoryIds = new Set([
  'airport',
  'bus-stop',
  'coach-station',
  'ferry-port',
  'metro-station',
  'railway-station',
  'tram-station',
]);

function isStationLikeMarker(marker: TransitStationMarker): boolean {
  return (
    transitStationCategoryIds.has(marker.categoryId ?? '') ||
    getTransitPoiMarkerModes(marker).length > 0
  );
}

/** 站点坐标索引：按名称归一化分组用于兜底匹配，按标记 ID 用于显式站点绑定。 */
export interface TransitStationCoordinateIndex {
  byLabel: ReadonlyMap<string, TransitStationMarker[]>;
  byId: ReadonlyMap<string, TransitStationMarker>;
  entrances: BusEntranceIndex;
}

export interface TransitLineControlCollection {
  coordinates: Array<[number, number]>;
  entrances?: Map<number, [number, number]>;
  /** 站点坐标在坐标序列中的下标；相邻两站之间即为一个可投影的道路区段。 */
  stationPositions: Array<{ index: number; stop: TransitLineStopSummary }>;
}

/** 站点名称匹配口径：去掉所有空白与竖线分隔符（与地图标记归一化一致）。 */
export function normalizeTransitStationMatchText(value: string): string {
  return value
    .replace(/[\s\u3000]+/g, '')
    .replace(/[|｜]+/g, '')
    .trim();
}

/** 可作为站点坐标的几何：点标记，或需要取代表点的区域几何。 */
function isTransitStationGeometry(geometry: MapGeometry): boolean {
  return (
    geometry.type === 'Point' ||
    geometry.type === 'Rectangle' ||
    geometry.type === 'MultiRectangle' ||
    geometry.type === 'Polygon' ||
    geometry.type === 'MultiPolygon'
  );
}

/** 读取站点标记的代表坐标；非点标记用包围盒中心，语义同 `getMap3DMarkerCenter`。 */
export function getTransitStationMarkerCoordinate(
  marker: Pick<TransitStationMarker, 'geometry'>,
): [number, number] | undefined {
  if (!isTransitStationGeometry(marker.geometry)) {
    return undefined;
  }
  return getGeometryRepresentativeCoordinate(marker.geometry);
}

export function buildTransitStationCoordinateIndex(
  markers: readonly TransitStationMarker[],
): TransitStationCoordinateIndex {
  const byLabel = new Map<string, TransitStationMarker[]>();
  const byId = new Map<string, TransitStationMarker>();

  for (const marker of markers) {
    if (!getTransitStationMarkerCoordinate(marker)) {
      continue;
    }

    byId.set(marker.id, marker);
    // 同名归一化之外还写入「去掉临东前缀/去掉站与客运站后缀/去掉区县前缀」等变体，
    // 让线路站名与地图标记名称略有差异时也能自动匹配。
    for (const key of getTransitStationNameMatchKeys(marker.label)) {
      const group = byLabel.get(key) ?? [];
      group.push(marker);
      byLabel.set(key, group);
    }
  }

  return { byLabel, byId, entrances: buildBusEntranceIndex(markers) };
}

/**
 * 解析单个站点的地图坐标。
 *
 * 优先级：显式 `stopLocationRefs` / `stationMarkerIds` 绑定 > 同类别同名标记 > 同名站类标记兜底。
 * 候选标记不再要求 `Point`，区域几何改用包围盒中心作为站点坐标。
 */
export function findTransitStationCoordinate(input: {
  stop: TransitLineStopSummary;
  line: TransitLineSummary;
  direction: TransitLineTravelDirection;
  index: TransitStationCoordinateIndex;
}): [number, number] | undefined {
  const marker = findTransitStationCoordinateMarker(input);
  return marker && getTransitStationMarkerCoordinate(marker);
}

function findTransitStationCoordinateMarker(input: {
  stop: TransitLineStopSummary;
  line: TransitLineSummary;
  direction: TransitLineTravelDirection;
  index: TransitStationCoordinateIndex;
}): TransitStationMarker | undefined {
  const { stop, line, direction, index } = input;
  const hasCoordinate = (marker: TransitStationMarker): boolean =>
    getTransitStationMarkerCoordinate(marker) !== undefined;
  const isCompatibleStationMarker = (marker: TransitStationMarker): boolean =>
    hasCoordinate(marker) && isTransitPoiMarkerCompatibleWithStation(marker, [line.mode]);

  const configuredLocationMarkerIds = new Set(
    (stop.stopLocationRefs ?? []).map((ref) => ref.markerId),
  );
  const markerIds = [
    ...getTransitStopLocationMarkerIdsForDirection(stop.stopLocationRefs, direction),
    ...(stop.stationMarkerIds ?? []).filter(
      (markerId) => !configuredLocationMarkerIds.has(markerId),
    ),
  ];
  const boundMarkers = markerIds
    .flatMap((markerId) => {
      const marker = index.byId.get(markerId);
      return marker ? [marker] : [];
    })
    .filter(hasCoordinate);
  // 先看显式绑定里是否有「同交通方式」的站点；旧数据的绑定经常指向换乘站（如公交站绑到地铁站），
  // 这种跨方式绑定不能压过同名且同方式的车站坐标。
  const compatibleBound = boundMarkers.find(isCompatibleStationMarker);
  if (compatibleBound) {
    return compatibleBound;
  }

  // 按站名兜底：用「去临东前缀 / 站后缀 / 客运站后缀 / 区县前缀」等键多路匹配。
  // 同方式同名站优先于任何跨方式显式绑定。
  const nameKeys = getTransitStationNameMatchKeys(stop.stationName);
  const candidates = [...new Set(nameKeys.flatMap((key) => index.byLabel.get(key) ?? []))].filter(
    hasCoordinate,
  );
  const compatibleName = candidates
    .filter(isCompatibleStationMarker)
    .sort(compareStationMarkerPreference)[0];
  if (compatibleName) {
    return compatibleName;
  }

  // 同方式同名站不存在时，才回退到跨方式的显式绑定（如地方铁路借用公交站）；
  // 不做跨方式的「同名猜测」，避免把公交线连到旁边的地铁站/火车站。
  return boundMarkers.find(isStationLikeMarker);
}

/**
 * 同名候选标记的优先级：点标记优先，其次按 ID 稳定排序。
 *
 * 历史上站点坐标只认 `Point`，区域内同名 POI（如「九二八商场」的点状公交站与矩形商圈）
 * 不会参与匹配。保留点标记优先可以避免区域几何上线后改变既有站点坐标；只有该名称下
 * 没有兼容的点标记时，才回退到区域代表点（例如只有站台面几何的冰岭西路）。
 */
function compareStationMarkerPreference(
  left: TransitStationMarker,
  right: TransitStationMarker,
): number {
  const leftIsPoint = left.geometry.type === 'Point';
  const rightIsPoint = right.geometry.type === 'Point';
  if (leftIsPoint !== rightIsPoint) {
    return leftIsPoint ? -1 : 1;
  }
  return left.id.localeCompare(right.id, 'zh-CN');
}

/**
 * 按方向收集线路的坐标控制点：站点坐标 + 显式途经点。
 *
 * 站点坐标缺失时该站会被跳过（历史行为），相邻幸存站点仍会连成一段；
 * 调用方若拿到不足两个控制点则保持原标记不变。
 */
export function collectTransitLineControlCoordinates(
  line: TransitLineSummary,
  direction: TransitLineTravelDirection,
  index: TransitStationCoordinateIndex,
): TransitLineControlCollection {
  const stopByStationId = new Map(
    line.stationStops.flatMap((stop) =>
      stop.stationSourceId ? [[stop.stationSourceId, stop] as const] : [],
    ),
  );
  const stationPositions: TransitLineControlCollection['stationPositions'] = [];
  const entrances = new Map<number, [number, number]>();
  const appendStopCoordinate = (
    coordinates: Array<[number, number]>,
    stop: TransitLineStopSummary | undefined,
  ) => {
    if (!stop) {
      return;
    }
    const marker = findTransitStationCoordinateMarker({ stop, line, direction, index });
    let coordinate = marker && getTransitStationMarkerCoordinate(marker);
    if (line.mode === 'bus' && line.routeMode !== 'straight') {
      const ids = getBusStopBindingIds(stop, direction);
      if (!ids.length && marker) ids.push(marker.id);
      // 直接绑定出入口时可能没有独立的公交站 POI。
      const reference = coordinate ?? ids.flatMap((id) => index.entrances.get(id) ?? [])[0];
      const entrance = reference && findBusEntrance(index.entrances, ids, reference);
      if (entrance) {
        entrances.set(coordinates.length, entrance);
        coordinate ??= entrance;
      }
    }
    if (!coordinate) {
      return;
    }
    coordinates.push(coordinate);
    stationPositions.push({ index: coordinates.length - 1, stop });
  };

  if (line.routeNodes?.length) {
    const coordinates: Array<[number, number]> = [];
    const directionalNodes = line.routeNodes.filter((node) => {
      if (!isTransitLineDirectionIncluded(node.direction, direction)) {
        return false;
      }
      if (node.kind === 'waypoint') {
        return true;
      }
      return isTransitLineDirectionIncluded(
        stopByStationId.get(node.stationSourceId)?.oneWay,
        direction,
      );
    });
    if (direction === 'reverse') {
      directionalNodes.reverse();
    }
    for (const node of directionalNodes) {
      if (node.kind === 'waypoint') {
        coordinates.push([node.x, node.z]);
      } else {
        appendStopCoordinate(coordinates, stopByStationId.get(node.stationSourceId));
      }
    }
    if (coordinates.length >= 2) {
      return { coordinates, stationPositions, entrances };
    }
    stationPositions.length = 0;
    entrances.clear();
  }

  const pathBySegment = new Map<
    string,
    { path: NonNullable<typeof line.segmentPaths>[number]; reverse: boolean }
  >();
  for (const path of line.segmentPaths ?? []) {
    pathBySegment.set(`${path.fromStationSourceId}\u0000${path.toStationSourceId}`, {
      path,
      reverse: false,
    });
    pathBySegment.set(`${path.toStationSourceId}\u0000${path.fromStationSourceId}`, {
      path,
      reverse: true,
    });
  }
  const directionalStops = line.stationStops
    .filter((stop) => isTransitLineDirectionIncluded(stop.oneWay, direction))
    .sort((left, right) => left.sequence - right.sequence);
  if (direction === 'reverse') {
    directionalStops.reverse();
  }
  const coordinates: Array<[number, number]> = [];
  for (const [stopIndex, stop] of directionalStops.entries()) {
    appendStopCoordinate(coordinates, stop);
    const nextStop = directionalStops[stopIndex + 1];
    if (!stop.stationSourceId || !nextStop?.stationSourceId) {
      continue;
    }
    const configuredPath = pathBySegment.get(
      `${stop.stationSourceId}\u0000${nextStop.stationSourceId}`,
    );
    const waypoints = (configuredPath?.path.waypoints ?? []).filter((waypoint) =>
      isTransitLineDirectionIncluded(waypoint.direction, direction),
    );
    if (configuredPath?.reverse) {
      waypoints.reverse();
    }
    for (const waypoint of waypoints) {
      coordinates.push([waypoint.x, waypoint.z]);
    }
  }
  return { coordinates, stationPositions, entrances };
}
