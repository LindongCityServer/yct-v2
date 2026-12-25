import type { MapGeometry, MapMarkerSnapshot } from '@yct/contracts';
import { getPoiLineShapes } from './map-poi-geometry-shapes';
import { getCoordinateDistance, isCoordinateInsideRegionGeometry } from './map-spatial';

type Marker = MapMarkerSnapshot['markers'][number];
export type PoiEntrance = Partial<
  Pick<
    Marker,
    | 'id'
    | 'geometry'
    | 'categoryId'
    | 'parentMarkerId'
    | 'boundRegionMarkerIds'
    | 'accessPathMarkerId'
  >
>;

function isRegion(geometry: MapGeometry) {
  return (
    geometry.type === 'Rectangle' ||
    geometry.type === 'MultiRectangle' ||
    geometry.type === 'Polygon' ||
    geometry.type === 'MultiPolygon'
  );
}

// 只使用显式关系，不从同名/最近的站点猜测归属。车站本身也可以是绑定了区域的点。
function stationRegions(entrance: PoiEntrance, byId: ReadonlyMap<string, Marker>) {
  const regions = new Set<Marker>();
  const parent = entrance.parentMarkerId && byId.get(entrance.parentMarkerId);
  const station =
    parent && ['metro-station', 'railway-station'].includes(parent.categoryId ?? '')
      ? parent
      : undefined;
  if (station && isRegion(station.geometry)) regions.add(station);
  for (const id of station?.boundRegionMarkerIds ?? []) {
    const region = byId.get(id);
    if (region && isRegion(region.geometry)) regions.add(region);
  }
  // 父车站已有明确范围时，不能拿其他绑定的区域绕过校验。
  if (!regions.size) {
    for (const id of entrance.boundRegionMarkerIds ?? []) {
      const region = byId.get(id);
      if (
        region &&
        isRegion(region.geometry) &&
        (['metro-station', 'railway-station'].includes(region.categoryId ?? '') ||
          (station && region.parentMarkerId === station.id))
      )
        regions.add(region);
    }
  }
  return regions;
}

function checkBinding(
  entrance: PoiEntrance,
  byId: ReadonlyMap<string, Marker>,
): string | undefined {
  const id = entrance.accessPathMarkerId?.trim();
  if (!id) return;
  if (entrance.categoryId !== 'metro-entrance') return '只有地铁出入口可以绑定接驳路径。';
  if (entrance.id === id) return '接驳路径不能指向出入口自身。';
  const path = byId.get(id);
  if (!path || path.transitOperationStatus === 'closed')
    return '接驳路径不存在或不可用，请选择已发布的路径。';
  const lines = getPoiLineShapes(path.geometry);
  const line = lines[0];
  if (
    path.categoryId === 'transit-line' ||
    path.categoryId === 'player' ||
    lines.length !== 1 ||
    !line ||
    line.isLoop ||
    line.coordinates.length < 2
  )
    return '接驳路径必须是独立 POI，且只有一条开放折线。';
  const geometry = entrance.geometry;
  const points =
    geometry?.type === 'Point'
      ? [geometry.coordinates]
      : geometry?.type === 'MultiPoint'
        ? geometry.coordinates
        : [];
  if (!points.some((point) => getCoordinateDistance(point, line.coordinates[0]!) <= 1)) {
    return '路径起点须在出入口点 1 格内，请检查路径点序。';
  }
  const regions = stationRegions(entrance, byId);
  if (!regions.size) return '请先选择有区域的父车站，或绑定所属车站区域。';
  const end = line.coordinates.at(-1)!;
  if (![...regions].some((region) => isCoordinateInsideRegionGeometry(end, region.geometry))) {
    return '路径终点必须位于所属车站区域内（含外边界）。';
  }
}

export function getPoiAccessPathError(entrance: PoiEntrance, markers: readonly Marker[]) {
  if (!entrance.accessPathMarkerId) return;
  return checkBinding(entrance, new Map(markers.map((marker) => [marker.id, marker])));
}

/** 选中出口或其车站时展示接驳线；绑定本身不生成路网边。失效的旧引用不绘制。 */
export function getFocusedPoiAccessPaths<T extends Marker>(
  markers: readonly T[],
  focusedId?: string | null,
): T[] {
  if (!focusedId) return [];
  const byId = new Map(markers.map((marker) => [marker.id, marker]));
  const paths = new Set<T>();
  for (const entrance of markers) {
    if (!entrance.accessPathMarkerId) continue;
    if (
      entrance.id !== focusedId &&
      entrance.parentMarkerId !== focusedId &&
      ![...stationRegions(entrance, byId)].some((region) => region.id === focusedId)
    )
      continue;
    const path = byId.get(entrance.accessPathMarkerId);
    if (path && !checkBinding(entrance, byId)) paths.add(path);
  }
  return [...paths];
}
