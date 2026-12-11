import type { MapGeometry, MapMarkerSpatialMetadata } from '@yct/contracts';

export type PoiVolume = NonNullable<MapMarkerSpatialMetadata['volume']>;
export interface PoiVolumeHeightBounds {
  minY: number;
  maxY: number;
}

export function getVolumeShapeCount(geometry: MapGeometry | undefined): number {
  if (!geometry) return 0;
  if (geometry.type === 'MultiRectangle') return geometry.rectangles.length;
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.length;
  return geometry.type === 'Rectangle' || geometry.type === 'Polygon' ? 1 : 0;
}

export function getPerShapeVolumeBounds(
  volume: PoiVolume | undefined,
  shapeCount: number,
  fallbackMinY: number,
): PoiVolumeHeightBounds[] {
  const fallback = { minY: fallbackMinY, maxY: fallbackMinY + 4 };
  return Array.from({ length: shapeCount }, (_, index) => {
    if (!volume) return { ...fallback };
    const item =
      volume.type === 'ExtrudedRectangle' || volume.type === 'ExtrudedPolygon'
        ? volume
        : (volume.volumes[index] ?? volume.volumes[0]);
    return item ? { minY: item.minY, maxY: item.maxY } : { ...fallback };
  });
}

/** Preserve input order, including temporarily invalid ranges while editing. */
export function buildMapVolumeFromGeometry(
  geometry: MapGeometry,
  minY: number,
  maxY: number,
  perShapeBounds?: PoiVolumeHeightBounds[],
): PoiVolume | undefined {
  const shapeBounds = (index: number) => perShapeBounds?.[index] ?? { minY, maxY };
  if (geometry.type === 'Rectangle') {
    return { type: 'ExtrudedRectangle', bounds: geometry.bounds, minY, maxY };
  }
  if (geometry.type === 'MultiRectangle') {
    return {
      type: 'MultiExtrudedRectangle',
      volumes: geometry.rectangles.map((bounds, index) => ({ bounds, ...shapeBounds(index) })),
    };
  }
  if (geometry.type === 'Polygon') {
    return { type: 'ExtrudedPolygon', coordinates: geometry.coordinates, minY, maxY };
  }
  if (geometry.type === 'MultiPolygon') {
    return {
      type: 'MultiExtrudedPolygon',
      volumes: geometry.coordinates.map((coordinates, index) => ({
        coordinates,
        ...shapeBounds(index),
      })),
    };
  }
  return undefined;
}

/** The 2D region owns the footprint; old volumes retain their per-shape heights. */
export function synchronizePoiVolumeGeometry(
  spatial: MapMarkerSpatialMetadata | undefined,
  geometry: MapGeometry,
): MapMarkerSpatialMetadata | undefined {
  if (!spatial?.volume) return spatial;
  const heights = getPerShapeVolumeBounds(
    spatial.volume,
    getVolumeShapeCount(geometry),
    spatial.defaultY ?? 64,
  );
  const first = heights[0] ?? { minY: 64, maxY: 68 };
  return {
    ...spatial,
    volume: buildMapVolumeFromGeometry(geometry, first.minY, first.maxY, heights),
  };
}

export function getPoiVolumeHeightError(bounds: PoiVolumeHeightBounds[]): string | undefined {
  if (bounds.some(({ minY, maxY }) => !Number.isFinite(minY) || !Number.isFinite(maxY))) {
    return '请填写完整、有效的体块底部和顶部 Y。';
  }
  if (bounds.some(({ minY, maxY }) => maxY <= minY)) {
    return '体块顶部 Y 必须大于底部 Y。';
  }
  return undefined;
}
