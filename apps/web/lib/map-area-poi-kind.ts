/**
 * 区域 POI（Rectangle / Polygon / MultiRectangle / MultiPolygon）的粗分类。
 *
 * 语言无关：只看稳定的类目 id、几何结构和显式 `spatial.areaKind`，不看名称。
 *   0. 显式 `areaKind: 'courtyard' | 'building'` 优先，直接决定结果；
 *   1. 类目属于「站场 / 公园 / 停车场 / 机场」等场地类 → 院落；
 *   2. 区域内部包含 ≥2 个其它区域几何（校园、园区里套着楼栋）→ 院落；
 *   3. 其余区域 POI 视为楼栋/场馆 → 半透明白色。
 *
 * 单个标记想覆盖时优先用 `spatial.areaKind`；只改颜色仍可用
 * `spatial.style.fillColor` / `fillOpacity`。等数据侧全部迁移到显式字段后，
 * 可以删掉 1～3 的启发式分支。
 */
import type { MapGeometry } from '@yct/contracts';

/** 场地类目：这些类目的区域几何默认按院落渲染。 */
const SITE_CATEGORY_IDS = new Set([
  'airport',
  'parking',
  'park',
  'railway-station',
  'coach-station',
  'ferry-port',
  'tram-station',
]);

type GeometryMarker = {
  id: string;
  categoryId?: string | null;
  geometry: MapGeometry;
  spatial?: { areaKind?: unknown; volume?: unknown } | null;
};

function geometryBounds(
  geometry: MapGeometry,
): { minX: number; minZ: number; maxX: number; maxZ: number } | null {
  switch (geometry.type) {
    case 'Rectangle':
      return geometry.bounds;
    case 'MultiRectangle':
      return geometry.rectangles.reduce(
        (acc, bounds) => ({
          minX: Math.min(acc.minX, bounds.minX),
          minZ: Math.min(acc.minZ, bounds.minZ),
          maxX: Math.max(acc.maxX, bounds.maxX),
          maxZ: Math.max(acc.maxZ, bounds.maxZ),
        }),
        { ...geometry.rectangles[0] },
      );
    case 'Polygon': {
      const ring = geometry.coordinates[0] ?? [];
      if (!ring.length) return null;
      const xs = ring.map((point) => point[0]);
      const zs = ring.map((point) => point[1]);
      return {
        minX: Math.min(...xs),
        minZ: Math.min(...zs),
        maxX: Math.max(...xs),
        maxZ: Math.max(...zs),
      };
    }
    case 'MultiPolygon': {
      const points = geometry.coordinates.flat(2);
      if (!points.length) return null;
      const xs = points.map((point) => point[0]);
      const zs = points.map((point) => point[1]);
      return {
        minX: Math.min(...xs),
        minZ: Math.min(...zs),
        maxX: Math.max(...xs),
        maxZ: Math.max(...zs),
      };
    }
    default:
      return null;
  }
}

function isAreaGeometry(geometry: MapGeometry): boolean {
  return (
    geometry.type === 'Rectangle' ||
    geometry.type === 'MultiRectangle' ||
    geometry.type === 'Polygon' ||
    geometry.type === 'MultiPolygon'
  );
}

/**
 * 预先计算“院落”集合：与语言无关，完全由类目 id 和几何包含关系决定。
 * 复杂度 O(区域数²)，用包围盒做粗筛，只在区域 POI 数量内。
 */
export function buildCourtyardAreaIndex(markers: readonly GeometryMarker[]): ReadonlySet<string> {
  const areas = markers
    .filter((marker) => isAreaGeometry(marker.geometry))
    .map((marker) => ({
      id: marker.id,
      categoryId: marker.categoryId ?? null,
      bounds: geometryBounds(marker.geometry),
      hasVolume: Boolean(marker.spatial?.volume),
      areaKind:
        marker.spatial?.areaKind === 'courtyard' || marker.spatial?.areaKind === 'building'
          ? marker.spatial.areaKind
          : undefined,
    }))
    .filter(
      (
        area,
      ): area is {
        id: string;
        categoryId: string | null;
        bounds: NonNullable<ReturnType<typeof geometryBounds>>;
        hasVolume: boolean;
        areaKind: 'courtyard' | 'building' | undefined;
      } => Boolean(area.bounds),
    );
  const childrenCount = new Map<string, number>();
  for (const parent of areas) {
    let count = 0;
    for (const child of areas) {
      if (child.id === parent.id) continue;
      const cx = (child.bounds.minX + child.bounds.maxX) / 2;
      const cz = (child.bounds.minZ + child.bounds.maxZ) / 2;
      if (
        cx > parent.bounds.minX &&
        cx < parent.bounds.maxX &&
        cz > parent.bounds.minZ &&
        cz < parent.bounds.maxZ
      ) {
        count += 1;
      }
    }
    childrenCount.set(parent.id, count);
  }
  const courtyardIds = new Set<string>();
  for (const area of areas) {
    // 显式 areaKind 优先于“场地类目 / 嵌套子区域 / volume”启发式。
    if (area.areaKind === 'courtyard') {
      courtyardIds.add(area.id);
      continue;
    }
    if (area.areaKind === 'building') {
      continue;
    }
    // 已自带 volume 高度 = 单柱体楼栋，不再认定为院落。
    if (area.hasVolume) continue;
    if (
      (area.categoryId && SITE_CATEGORY_IDS.has(area.categoryId)) ||
      (childrenCount.get(area.id) ?? 0) >= 2
    ) {
      courtyardIds.add(area.id);
    }
  }
  return courtyardIds;
}

/** 非院落区域 POI（楼栋/场馆）的统一填充色：半透明白色，和体块顶面区分开。 */
export const BUILDING_AREA_FILL_COLOR = '#ffffff';
/** 非院落区域 POI 的填充透明度；院落保持语义色与既有默认透明度。 */
export const BUILDING_AREA_FILL_OPACITY = 0.18;
