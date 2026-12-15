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
  if (!spatial) return spatial;
  const shapeCount = getVolumeShapeCount(geometry);
  // 点 / 线没有区域语义，切换几何时同时移除体块轮廓和显式院落/楼栋。
  if (shapeCount === 0) {
    if (!spatial.volume && !spatial.areaKind) return spatial;
    return { ...spatial, areaKind: undefined, volume: undefined };
  }
  if (!spatial.volume) return spatial;
  const heights = getPerShapeVolumeBounds(spatial.volume, shapeCount, spatial.defaultY ?? 64);
  const first = heights[0] ?? { minY: 64, maxY: 68 };
  return {
    ...spatial,
    volume: buildMapVolumeFromGeometry(geometry, first.minY, first.maxY, heights),
  };
}

/** 把几何工作台的图层路径（如 "2:0"）映射到体块的分形状索引。 */
export function getPoiVolumeShapeIndexForLayer(
  geometryType: MapGeometry['type'],
  layerPath: string,
): number | null {
  if (geometryType === 'Rectangle' || geometryType === 'Polygon') {
    return 0;
  }
  if (geometryType === 'MultiRectangle' || geometryType === 'MultiPolygon') {
    const index = Number(layerPath.split(':')[0]);
    return Number.isFinite(index) ? index : 0;
  }
  return null;
}

/** 体块高度（方块/格）：顶部 Y − 底部 Y。 */
export function getPoiVolumeHeight(bounds: PoiVolumeHeightBounds): number {
  return bounds.maxY - bounds.minY;
}

/** 保持底部 Y 不变，只改顶部 Y。 */
export function withPoiVolumeHeight(
  bounds: PoiVolumeHeightBounds,
  height: number,
): PoiVolumeHeightBounds {
  return { minY: bounds.minY, maxY: bounds.minY + height };
}

/** 保持每个形状自己的底部 Y，把所有形状设为同一高度。 */
export function withUniformPoiVolumeHeight(
  bounds: readonly PoiVolumeHeightBounds[],
  height: number,
): PoiVolumeHeightBounds[] {
  return bounds.map((item) => withPoiVolumeHeight(item, height));
}

/**
 * 高度输入的校验：底部/顶部 Y 必填且顶部大于底部，高度必填且大于 0，
 * 并与顶部减底部一致。允许小数和负海拔。
 */
export function getPoiVolumeHeightInputError(
  bounds: readonly PoiVolumeHeightBounds[],
  heights: readonly number[],
): string | undefined {
  const boundsError = getPoiVolumeHeightError(bounds);
  if (boundsError) {
    return boundsError;
  }
  if (heights.some((height) => !Number.isFinite(height))) {
    return '请填写完整、有效的体块高度。';
  }
  if (heights.some((height) => height <= 0)) {
    return '体块高度必须大于 0。';
  }
  if (
    bounds.some(
      (item, index) => Math.abs(getPoiVolumeHeight(item) - (heights[index] ?? Number.NaN)) > 0.001,
    )
  ) {
    return '体块高度必须等于顶部 Y 减底部 Y。';
  }
  return undefined;
}

export function getPoiVolumeHeightError(
  bounds: readonly PoiVolumeHeightBounds[],
): string | undefined {
  if (bounds.some(({ minY, maxY }) => !Number.isFinite(minY) || !Number.isFinite(maxY))) {
    return '请填写完整、有效的体块底部和顶部 Y。';
  }
  if (bounds.some(({ minY, maxY }) => maxY <= minY)) {
    return '体块顶部 Y 必须大于底部 Y。';
  }
  return undefined;
}
