import type { MapGeometry } from '@yct/contracts';

/**
 * 读取任意地图几何的代表坐标（包围盒中心）。
 * 列表筛选、标签绑定与工作台上下文标记共用同一套口径。
 */
export function getGeometryRepresentativeCoordinate(
  geometry: MapGeometry,
): [number, number] | undefined {
  let coordinates: Array<[number, number]> = [];
  switch (geometry.type) {
    case 'Point':
      coordinates = [geometry.coordinates];
      break;
    case 'MultiPoint':
    case 'LineString':
      coordinates = geometry.coordinates;
      break;
    case 'MultiLineString':
      coordinates = geometry.coordinates.flat();
      break;
    case 'Rectangle':
      coordinates = rectangleCoordinates(geometry.bounds);
      break;
    case 'MultiRectangle':
      coordinates = geometry.rectangles.flatMap(rectangleCoordinates);
      break;
    case 'Polygon':
      coordinates = geometry.coordinates.flat();
      break;
    case 'MultiPolygon':
      coordinates = geometry.coordinates.flat(2);
      break;
  }
  if (coordinates.length === 0) return undefined;
  const bounds = coordinates.reduce(
    (current, [x, z]) => ({
      minX: Math.min(current.minX, x),
      maxX: Math.max(current.maxX, x),
      minZ: Math.min(current.minZ, z),
      maxZ: Math.max(current.maxZ, z),
    }),
    {
      minX: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      minZ: Number.POSITIVE_INFINITY,
      maxZ: Number.NEGATIVE_INFINITY,
    },
  );
  return [(bounds.minX + bounds.maxX) / 2, (bounds.minZ + bounds.maxZ) / 2];
}

function rectangleCoordinates(bounds: {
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
  ];
}
