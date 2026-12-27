import type { MapGeometry, MapMarkerSnapshot } from '@yct/contracts';
import { getMapRoadMarkerKind } from './map-road-geometry';

export type MapMarker = MapMarkerSnapshot['markers'][number];

/**
 * 是否为“点族”标记：普通 Point，或不属于道路/线路语义的点组 MultiPoint。
 * 旧道路端点组与线路型 MultiPoint 仍走线性渲染。
 */
export function isPointFamilyMarker(marker: MapMarker): boolean {
  if (marker.geometry.type === 'Point') {
    return true;
  }
  if (marker.geometry.type !== 'MultiPoint') {
    return false;
  }
  if (marker.categoryId === 'transit-line') {
    return false;
  }
  if (marker.geometry.coordinates.length === 1) return true;
  if (marker.id.startsWith('road-endpoints-') || marker.spatial?.networkKind !== undefined) {
    return false;
  }
  return getMapRoadMarkerKind(marker) === undefined;
}

/** 单坐标消费者（站点、父子关系、接入索引）使用首个实际点，不生成虚拟 POI ID。 */
export function getRepresentativePointMarkers<T extends MapMarker>(
  markers: readonly T[],
): Array<Omit<T, 'geometry'> & { geometry: Extract<MapGeometry, { type: 'Point' }> }> {
  return markers.flatMap((marker) => {
    if (!isPointFamilyMarker(marker)) return [];
    const geometry = marker.geometry;
    const first =
      geometry.type === 'Point'
        ? geometry.coordinates
        : geometry.type === 'MultiPoint'
          ? geometry.coordinates[0]
          : undefined;
    return first ? [{ ...marker, geometry: { type: 'Point' as const, coordinates: first } }] : [];
  });
}

export function getPointMarkerSourceId(marker: { id: string; sourceMarkerId?: string }): string {
  return marker.sourceMarkerId ?? marker.id;
}

export type RenderPointMarker<T extends MapMarker = MapMarker> = Omit<T, 'geometry'> & {
  geometry: Extract<MapGeometry, { type: 'Point' }>;
  sourceMarkerId: string;
};

/**
 * 把点族标记展开成渲染层可直接投影的点：
 * - Point 保持原 id；
 * - 普通 MultiPoint 的每个点拆成一个 Point，id 使用 `<原id>#<index>`，
 *   通过 `sourceMarkerId` 仍指向原 POI。道路/线路型 MultiPoint 原样跳过。
 */
export function expandPointFamilyMarkers<T extends MapMarker>(
  markers: readonly T[],
): Array<RenderPointMarker<T>> {
  const expanded: Array<RenderPointMarker<T>> = [];
  for (const marker of markers) {
    if (marker.geometry.type === 'Point') {
      expanded.push({
        ...marker,
        sourceMarkerId: marker.id,
      } as RenderPointMarker<T>);
      continue;
    }
    if (marker.geometry.type !== 'MultiPoint' || !isPointFamilyMarker(marker)) {
      continue;
    }
    marker.geometry.coordinates.forEach((coordinate, index) => {
      expanded.push({
        ...marker,
        id: `${marker.id}#${index}`,
        sourceMarkerId: marker.id,
        geometry: { type: 'Point', coordinates: coordinate },
        ...(marker.spatial?.coordinateY
          ? {
              spatial: {
                ...marker.spatial,
                coordinateY: [marker.spatial.coordinateY[index] ?? null],
              },
            }
          : {}),
      } as RenderPointMarker<T>);
    });
  }
  return expanded;
}
