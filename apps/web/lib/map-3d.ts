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
import { resolvePoiSemanticColor } from './map-poi-semantic-colors';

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

/** 标记在 world 平面的代表点，用于相机取景和标签。 */
export function getMap3DMarkerCenter(marker: MarkerLike): [number, number] {
  const geometry = marker.geometry;
  if (geometry.type === 'Point') return geometry.coordinates;
  if (geometry.type === 'MultiPoint') {
    const points = geometry.coordinates;
    return [
      points.reduce((sum, point) => sum + point[0], 0) / points.length,
      points.reduce((sum, point) => sum + point[1], 0) / points.length,
    ];
  }
  if (geometry.type === 'LineString') {
    const middle = geometry.coordinates[Math.floor(geometry.coordinates.length / 2)];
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
    const semanticColor = resolvePoiSemanticColor(marker.categoryId, options.areaColorByCategory);
    const baseColor =
      marker.spatial?.style?.fillColor ?? (isCourtyard ? semanticColor : BUILDING_ROOF_COLOR);
    const palette = getExtrusionPalette(selected ? semanticColor : baseColor);
    const center = getMap3DMarkerCenter(marker);
    shapeRings.forEach((rings, shapeIndex) => {
      const outer = rings[0];
      if (!outer || outer.length < 3) return;
      const footprint = getRingFootprintMetrics(outer);
      const explicitHeight = getExplicitHeight(marker.spatial, shapeIndex);
      // 3D 里大占地楼栋如果只有 6 格高，会像一块巨大的平板；给楼栋一个更高的
      // 下限，显式 volume 仍然优先。显式/启发式院落始终是平面。
      const height = isCourtyard
        ? 0
        : explicitHeight !== undefined
          ? explicitHeight
          : Math.max(
              10,
              getDefaultBuildingHeightBlocks(marker.categoryId, footprint.area, footprint.aspect, {
                forceBuilding: marker.spatial?.areaKind === 'building',
              }),
            );
      shapes.push({
        markerId: marker.id,
        label: marker.label,
        categoryId: marker.categoryId,
        center,
        height,
        rings,
        roofColor: palette.roof,
        wallColors: palette.walls,
        opacity: selected ? 0.94 : isCourtyard ? 0.32 : 0.86,
        flatColor: isCourtyard ? semanticColor : baseColor,
        flatOpacity: isCourtyard ? 0.3 : 0.16,
        selectionColor: semanticColor,
        selected,
      });
    });
  }
  return shapes;
}
