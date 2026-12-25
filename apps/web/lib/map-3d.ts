/**
 * 真 3D 地图的数据准备：把地图标记的几何/体块/样式翻译成 world 空间的楼体。
 *
 * 与 `map-extrusion.ts` 的 2.5D 屏幕近似不同，这里的单位就是 Minecraft 方块：
 * X 向东、Z 向南、Y 向上。高度由显式 volume 或默认高度公式给出，渲染层只负责
 * 三角化和上色。
 */
import type { MapGeometry, MapMarkerSpatialMetadata } from '@yct/contracts';
import {
  BUILDING_ROOF_COLOR,
  getDefaultBuildingHeightBlocks,
  getExtrusionPalette,
  getRingFootprintMetrics,
} from './map-extrusion';
import { resolvePoiSemanticColor, resolvePoiBuildingColor } from './map-poi-semantic-colors';

export type Map3DRing = Array<[number, number]>;

export interface Map3DShape {
  markerId: string;
  label: string;
  categoryId?: string;
  center: [number, number];
  /** 方块高度；0 表示平面覆盖（院落/场地）。 */
  height: number;
  /** ring 0 是外边界，其余是内环。 */
  rings: Map3DRing[];
  roofColor: string;
  wallColors: readonly [string, string, string, string];
  opacity: number;
  flatColor: string;
  flatOpacity: number;
  /** 分类语义色：选中态把整个体块染成该颜色（与 2D 选中样式一致）。 */
  selectionColor: string;
  selected: boolean;
}

export interface Map3DShapeOptions {
  courtyardAreaIds: ReadonlySet<string>;
  areaColorByCategory: ReadonlyMap<string, string>;
  focusedMarkerId?: string | null;
}

interface MarkerLike {
  id: string;
  label: string;
  categoryId?: string;
  iconFileName?: string;
  geometry: MapGeometry;
  spatial?: MapMarkerSpatialMetadata;
  accentColor?: string;
}

function rectangleRing(bounds: {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}): Map3DRing {
  return [
    [bounds.minX, bounds.minZ],
    [bounds.maxX, bounds.minZ],
    [bounds.maxX, bounds.maxZ],
    [bounds.minX, bounds.maxZ],
  ];
}

/** 每个子图形的环列表；MultiPolygon 的每个多边形单独一组。 */
function getGeometryShapeRings(geometry: MapGeometry): Map3DRing[][] {
  switch (geometry.type) {
    case 'Rectangle':
      return [[rectangleRing(geometry.bounds)]];
    case 'MultiRectangle':
      return geometry.rectangles.map((bounds) => [rectangleRing(bounds)]);
    case 'Polygon':
      return [geometry.coordinates as Map3DRing[]];
    case 'MultiPolygon':
      return geometry.coordinates as Map3DRing[][];
    default:
      return [];
  }
}

export function isMap3DAreaGeometry(geometry: MapGeometry): boolean {
  return (
    geometry.type === 'Rectangle' ||
    geometry.type === 'MultiRectangle' ||
    geometry.type === 'Polygon' ||
    geometry.type === 'MultiPolygon'
  );
}

/** 显式体块高度（方块）；没有体块时返回 undefined。 */
function getExplicitHeight(
  spatial: MapMarkerSpatialMetadata | undefined,
  shapeIndex: number,
): number | undefined {
  const volume = spatial?.volume;
  if (!volume) return undefined;
  if (volume.type === 'ExtrudedRectangle' || volume.type === 'ExtrudedPolygon') {
    return Math.max(0, volume.maxY - volume.minY);
  }
  const item = volume.volumes[shapeIndex] ?? volume.volumes[0];
  return item ? Math.max(0, item.maxY - item.minY) : undefined;
}

/** 3D 视图给楼栋的高度下限：大占地楼栋按 6 格画会像平板，至少抬到 10 格。 */
export const MAP_3D_MIN_BUILDING_HEIGHT = 10;

/**
 * 区域标记每个子图形在 3D 视图里的方块高度，顺序与几何子形状一致。
 *
 * 规则与 `/map` 的 3D 渲染完全一致：
 * - 院落（显式或启发式）恒为 0，保持平面；
 * - 有显式 `spatial.volume` 时用 `maxY - minY`，逐形状取值；
 * - 否则按类目与占地估算，并套用 3D 视图的 10 格下限。
 *
 * 后台几何工作台用它预填「体块高度」，避免编辑器写死的默认值与地图观感不一致。
 */
export function getMap3DShapeHeights(
  geometry: MapGeometry,
  spatial: MapMarkerSpatialMetadata | undefined,
  categoryId: string | null | undefined,
  options: Readonly<{ isCourtyard?: boolean }> = {},
): number[] {
  if (!isMap3DAreaGeometry(geometry)) return [];
  const isCourtyard = Boolean(options.isCourtyard);
  return getGeometryShapeRings(geometry).map((rings, shapeIndex) => {
    const outer = rings[0];
    if (!outer || outer.length < 3) return 0;
    if (isCourtyard) return 0;
    const explicitHeight = getExplicitHeight(spatial, shapeIndex);
    if (explicitHeight !== undefined) return explicitHeight;
    const footprint = getRingFootprintMetrics(outer);
    return Math.max(
      MAP_3D_MIN_BUILDING_HEIGHT,
      getDefaultBuildingHeightBlocks(categoryId, footprint.area, footprint.aspect, {
        forceBuilding: spatial?.areaKind === 'building',
      }),
    );
  });
}

/** 标记在 world 平面的代表点，用于相机取景和标签。 */
export function getMap3DMarkerCenter(marker: MarkerLike): [number, number] {
  const geometry = marker.geometry;
  if (geometry.type === 'Point') return geometry.coordinates;
  if (geometry.type === 'MultiPoint') {
    const points = geometry.coordinates;
    if (points.length === 0) return [0, 0];
    return [
      points.reduce((sum, point) => sum + point[0], 0) / points.length,
      points.reduce((sum, point) => sum + point[1], 0) / points.length,
    ];
  }
  if (geometry.type === 'LineString') {
    if (geometry.coordinates.length === 0) return [0, 0];
    const middle = geometry.coordinates[Math.floor(geometry.coordinates.length / 2)];
    return middle ?? [0, 0];
  }
  if (geometry.type === 'MultiLineString') {
    const coordinates = geometry.coordinates.flat();
    if (coordinates.length === 0) return [0, 0];
    const middle = coordinates[Math.floor(coordinates.length / 2)];
    return middle ?? [0, 0];
  }
  const rings = getGeometryShapeRings(geometry).flat();
  const points = rings.flat();
  if (points.length === 0) return [0, 0];
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return [(minX + maxX) / 2, (minZ + maxZ) / 2];
}

/**
 * 把区域 POI 转成可渲染的楼体。
 *
 * 简化：显式负向子图形暂不做布尔减法（只保留同一多边形内部的内环）；
 * 这与 2.5D 渲染的遮罩语义略有差异，正式版应接入多边形并集/差集。
 */
export function buildMap3DShapes(
  markers: readonly MarkerLike[],
  options: Map3DShapeOptions,
): Map3DShape[] {
  const shapes: Map3DShape[] = [];
  for (const marker of markers) {
    const geometry = marker.geometry;
    if (!isMap3DAreaGeometry(geometry)) continue;
    const shapeRings = getGeometryShapeRings(geometry);
    if (shapeRings.length === 0) continue;
    const isCourtyard = options.courtyardAreaIds.has(marker.id);
    const selected = options.focusedMarkerId === marker.id;
    const semanticColor = resolvePoiSemanticColor(
      marker.categoryId,
      options.areaColorByCategory,
      marker.iconFileName,
    );
    const baseColor = resolvePoiBuildingColor(
      marker,
      options.areaColorByCategory,
      BUILDING_ROOF_COLOR,
      isCourtyard || selected,
    );
    const palette = getExtrusionPalette(baseColor);
    const center = getMap3DMarkerCenter(marker);
    const heights = getMap3DShapeHeights(geometry, marker.spatial, marker.categoryId, {
      isCourtyard,
    });
    shapeRings.forEach((rings, shapeIndex) => {
      const outer = rings[0];
      if (!outer || outer.length < 3) return;
      shapes.push({
        markerId: marker.id,
        label: marker.label,
        categoryId: marker.categoryId,
        center,
        height: heights[shapeIndex] ?? 0,
        rings,
        roofColor: palette.roof,
        wallColors: palette.walls,
        opacity: selected ? 0.94 : isCourtyard ? 0.32 : 0.86,
        flatColor: baseColor,
        flatOpacity: isCourtyard ? 0.3 : 0.16,
        selectionColor:
          marker.spatial?.style?.strokeColor ?? marker.spatial?.style?.fillColor ?? semanticColor,
        selected,
      });
    });
  }
  return shapes;
}
