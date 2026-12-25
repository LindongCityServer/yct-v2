/**
 * POI 线性几何的子形状视图与兼容规则。
 *
 * - `LineString` 是 1 个线子形状；`MultiLineString` 的每条线是一个线子形状。
 * - `shapeMeta.direction` 优先，缺省回退旧 POI 级 `spatial.direction`。
 * - `shapeMeta.roadRole` 缺省为 `main`。
 * - 旧数据首尾坐标相同的线按闭合处理；新的闭合数据由 `isLoop: true` 表达，
 *   坐标不重复首点，读取/渲染时隐式补上最后一段。
 */
import type {
  MapGeometry,
  MapLineShapeMeta,
  MapMarkerSpatialMetadata,
  MapNetworkDirection,
  MapRoadRole,
} from '@yct/contracts';

export type PoiLineCoordinate = [number, number];

export type PoiLineGeometry = Extract<MapGeometry, { type: 'LineString' | 'MultiLineString' }>;

export interface PoiLineShapeView {
  index: number;
  id: string;
  coordinates: PoiLineCoordinate[];
  meta: MapLineShapeMeta;
  direction: MapNetworkDirection;
  isLoop: boolean;
  roadRole: MapRoadRole;
  speedLimitKmh?: number;
  /** 与该线坐标一一对应的 Y；整体缺省时为 undefined。 */
  coordinateYs?: Array<number | null>;
}

export function isPoiLineGeometry(geometry: MapGeometry): geometry is PoiLineGeometry {
  return geometry.type === 'LineString' || geometry.type === 'MultiLineString';
}

/** 仅返回线性几何的子形状坐标；非线几何返回空数组。 */
export function getPoiLineShapeCoordinates(geometry: MapGeometry): PoiLineCoordinate[][] {
  if (geometry.type === 'LineString') {
    return [geometry.coordinates];
  }
  if (geometry.type === 'MultiLineString') {
    return geometry.coordinates;
  }
  return [];
}

/** 仅返回线性几何的 `shapeMeta`，数量与线子形状对齐；缺项补空对象。 */
export function getPoiLineShapeMetas(geometry: MapGeometry): MapLineShapeMeta[] {
  if (geometry.type === 'LineString') {
    return [geometry.shapeMeta ?? {}];
  }
  if (geometry.type === 'MultiLineString') {
    return geometry.coordinates.map((_, index) => geometry.shapeMeta?.[index] ?? {});
  }
  return [];
}

export function getPoiLineShapeCount(geometry: MapGeometry): number {
  if (geometry.type === 'LineString') {
    return 1;
  }
  if (geometry.type === 'MultiLineString') {
    return geometry.coordinates.length;
  }
  return 0;
}

function coordinatesHaveSameEndpoints(coordinates: readonly PoiLineCoordinate[]): boolean {
  const first = coordinates[0];
  const last = coordinates[coordinates.length - 1];
  return Boolean(first && last && first[0] === last[0] && first[1] === last[1]);
}

/**
 * 是否为闭合线子形状。
 * 显式 `isLoop` 或旧数据首尾坐标相同都按闭合处理。
 */
export function isPoiLineShapeLoop(
  coordinates: readonly PoiLineCoordinate[],
  meta?: MapLineShapeMeta,
): boolean {
  if (coordinates.length < 2) {
    return false;
  }
  if (meta?.isLoop) {
    return true;
  }
  return coordinatesHaveSameEndpoints(coordinates);
}

/**
 * 渲染/几何计算使用的坐标序列：闭合线在没有重复首点时会隐式补上首点。
 * 这样调用方可以继续用首尾相同的普通折线绘制闭合路径。
 */
export function getPoiLineShapeClosedCoordinates(
  coordinates: readonly PoiLineCoordinate[],
  meta?: MapLineShapeMeta,
): PoiLineCoordinate[] {
  if (!isPoiLineShapeLoop(coordinates, meta) || coordinatesHaveSameEndpoints(coordinates)) {
    return [...coordinates];
  }
  const first = coordinates[0];
  return first ? [...coordinates, [first[0], first[1]]] : [...coordinates];
}

/** 标准化线性几何的子形状属性；非线几何返回空数组。 */
export function getPoiLineShapes(
  geometry: MapGeometry,
  spatial?: MapMarkerSpatialMetadata,
): PoiLineShapeView[] {
  if (!isPoiLineGeometry(geometry)) {
    return [];
  }
  const coordinateSets = getPoiLineShapeCoordinates(geometry);
  const metas = getPoiLineShapeMetas(geometry);
  const fallbackDirection = spatial?.direction ?? 'both';
  const allCoordinateY = spatial?.coordinateY;
  let coordinateOffset = 0;
  return coordinateSets.map((coordinates, index) => {
    const meta = metas[index] ?? {};
    const coordinateYs = allCoordinateY
      ? allCoordinateY.slice(coordinateOffset, coordinateOffset + coordinates.length)
      : undefined;
    coordinateOffset += coordinates.length;
    return {
      index,
      id: meta.id ?? `legacy-line-${index}`,
      coordinates,
      meta,
      direction: meta.direction ?? fallbackDirection,
      isLoop: isPoiLineShapeLoop(coordinates, meta),
      roadRole: meta.roadRole ?? 'main',
      speedLimitKmh: meta.speedLimitKmh,
      coordinateYs,
    };
  });
}

export function getPoiLineShapeDirection(
  meta: MapLineShapeMeta | undefined,
  spatial?: MapMarkerSpatialMetadata,
): MapNetworkDirection {
  return meta?.direction ?? spatial?.direction ?? 'both';
}

export function getPoiLineShapeRoadRole(meta: MapLineShapeMeta | undefined): MapRoadRole {
  return meta?.roadRole ?? 'main';
}
