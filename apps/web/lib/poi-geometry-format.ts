import type { MapGeometry, MapLineShapeMeta, MapMarkerSpatialMetadata } from '@yct/contracts';
import {
  buildMapVolumeFromGeometry,
  getPerShapeVolumeBounds,
  synchronizePoiVolumeGeometry,
} from './poi-volume';

/** 调整子形状顺序或数量时，体块高度跟随对应轮廓。 */
export function remapPoiSpatialForGeometryEdit(
  spatial: MapMarkerSpatialMetadata | undefined,
  previous: MapGeometry | undefined,
  next: MapGeometry | undefined,
): MapMarkerSpatialMetadata | undefined {
  if (!spatial?.volume || !previous || !next) return spatial;
  const shapes = (geometry: MapGeometry): unknown[] =>
    geometry.type === 'Rectangle'
      ? [geometry.bounds]
      : geometry.type === 'MultiRectangle'
        ? geometry.rectangles
        : geometry.type === 'Polygon'
          ? [geometry.coordinates]
          : geometry.type === 'MultiPolygon'
            ? geometry.coordinates
            : [];
  const previousShapes = shapes(previous);
  const nextShapes = shapes(next);
  if (!previousShapes.length || !nextShapes.length)
    return synchronizePoiVolumeGeometry(spatial, next);
  const heights = getPerShapeVolumeBounds(
    spatial.volume,
    previousShapes.length,
    spatial.defaultY ?? 64,
  );
  const keys = previousShapes.map((shape) => JSON.stringify(shape));
  const nextHeights = nextShapes.map((shape, index) => {
    const sourceIndex = keys.indexOf(JSON.stringify(shape));
    return heights[sourceIndex >= 0 ? sourceIndex : Math.min(index, heights.length - 1)]!;
  });
  const first = nextHeights[0]!;
  return {
    ...spatial,
    volume: buildMapVolumeFromGeometry(next, first.minY, first.maxY, nextHeights),
  };
}

/** 合成道路点组按保存时已有点序编辑为一条线，普通 MultiPoint 保持点族语义。 */
export function getLegacyPoiEditableGeometry(markerId: string, geometry: MapGeometry): MapGeometry {
  return markerId.startsWith('road-endpoints-') && geometry.type === 'MultiPoint'
    ? { type: 'MultiLineString', coordinates: [geometry.coordinates] }
    : geometry;
}

function normalizeLine(coordinates: Array<[number, number]>, meta?: MapLineShapeMeta) {
  const first = coordinates[0];
  let end = coordinates.length;
  while (
    end > 2 &&
    first &&
    coordinates[end - 1]?.[0] === first[0] &&
    coordinates[end - 1]?.[1] === first[1]
  ) {
    end -= 1;
  }
  const isLoop = end < coordinates.length || meta?.isLoop;
  return {
    coordinates: coordinates.slice(0, end),
    meta: {
      id: meta?.id ?? createStableLineShapeId(),
      ...meta,
      ...(isLoop ? { isLoop: true } : {}),
    },
  };
}

/** 新保存/编辑的 POI 统一写入 Multi*，旧单形状仍在读取侧兼容。 */
function createStableLineShapeId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `roadshape_${crypto.randomUUID()}`;
  return `roadshape_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
}

export function upgradePoiGeometryToMultiShapes(geometry: MapGeometry): MapGeometry {
  switch (geometry.type) {
    case 'Point':
      return { type: 'MultiPoint', coordinates: [geometry.coordinates] };
    case 'MultiPoint':
      return geometry;
    case 'LineString':
    case 'MultiLineString': {
      const lines =
        geometry.type === 'LineString'
          ? [normalizeLine(geometry.coordinates, geometry.shapeMeta)]
          : geometry.coordinates.map((coordinates, index) =>
              normalizeLine(coordinates, geometry.shapeMeta?.[index]),
            );
      const hasMeta = lines.some((line) => Object.keys(line.meta).length > 0);
      return {
        type: 'MultiLineString',
        coordinates: lines.map((line) => line.coordinates),
        ...(hasMeta ? { shapeMeta: lines.map((line) => line.meta) } : {}),
      };
    }
    case 'Rectangle':
      return { type: 'MultiRectangle', rectangles: [geometry.bounds] };
    case 'MultiRectangle':
      return geometry;
    case 'Polygon':
      return { type: 'MultiPolygon', coordinates: [geometry.coordinates] };
    case 'MultiPolygon':
      return geometry;
  }
}

export function upgradePoiGeometryAndSpatial(
  geometry: MapGeometry,
  spatial: MapMarkerSpatialMetadata | undefined,
): { geometry: MapGeometry; spatial: MapMarkerSpatialMetadata | undefined } {
  const upgradedGeometry = upgradePoiGeometryToMultiShapes(geometry);
  let upgradedSpatial = spatial;
  if (
    spatial?.coordinateY &&
    upgradedGeometry.type === 'MultiLineString' &&
    (geometry.type === 'LineString' || geometry.type === 'MultiLineString')
  ) {
    const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates;
    let offset = 0;
    const coordinateY = lines.flatMap((coordinates, index) => {
      const retainedCount = upgradedGeometry.coordinates[index]!.length;
      const ys = Array.from(
        { length: retainedCount },
        (_, pointIndex) => spatial.coordinateY?.[offset + pointIndex] ?? null,
      );
      offset += coordinates.length;
      return ys;
    });
    upgradedSpatial = { ...spatial, coordinateY };
  }
  return {
    geometry: upgradedGeometry,
    spatial: upgradedSpatial
      ? synchronizePoiVolumeGeometry(upgradedSpatial, upgradedGeometry)
      : upgradedSpatial,
  };
}
