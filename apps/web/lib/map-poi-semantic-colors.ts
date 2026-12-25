/**
 * POI 语义色口径。
 *
 * 规则（2026-12-18 起）：语义色粒度从分类下放到单个图标。
 *   - 同一分类下不同图标可以配置不同语义色；
 *   - 覆盖地图标签、区域填充/描边、2.5D / 3D 体块语义色；
 *   - 编号徽标（`dynamicSymbol`）保留自身颜色，不由语义色覆盖；
 *   - 道路线描边显式 `accentColor` 优先，未指定时使用图标语义色。
 *
 * 色值来源顺序：
 *   1. marker 实际使用的图标对应的逐图标色；
 *   2. marker 没有图标时分类默认图标的逐图标色；
 *   3. 后台配置的分类色；
 *   4. 本文件的分类兜底表；
 *   5. 最后的防御性兜底 `poiLabelFallbackColor`。
 *
 * 本文件只做数据与纯函数，不引入渲染逻辑，避免和地图渲染色板的改动互相踩。
 */
import type { MapMarkerSpatialMetadata, PoiCategory } from '@yct/contracts';
import { isTransparentRoadIcon } from './map-marker-presentation';
import { getMapRoadMarkerKind } from './map-road-geometry';

/** 分类都无法命中时的最终兜底文字色（与道路/步行路同族的 text-muted）。 */
export const poiLabelFallbackColor = '#7A8684';

/**
 * 分类 → 语义色兜底表。
 *
 * 覆盖生产端 `/api/map/poi-categories` 当前返回的 24 个分类，外加旧数据里可能
 * 出现的 `water`。生产端已配置的色值原样保留；未配置的分类按语义 token /
 * 内置地图分类色补齐，具体来源见 `docs/MAP_POI_SEMANTIC_COLORS.md` §4。
 */
export const poiCategorySemanticColors: Readonly<Record<string, string>> = {
  road: '#7A8684',
  'metro-station': '#078DED',
  'metro-entrance': '#078DED',
  'bus-stop': '#2584E8',
  'ordinary-entrance': '#168F78',
  'tram-station': '#C64255',
  'railway-station': '#DB1C1C',
  'coach-station': '#DB1C1C',
  'ferry-port': '#525288',
  airport: '#8957A1',
  parking: '#2077D4',
  park: '#169544',
  scenery: '#832B13',
  museum: '#832B13',
  education: '#2077D4',
  medical: '#DB1C1C',
  dining: '#E8580A',
  'pedestrian-path': '#7A8684',
  commerce: '#713CAD',
  'public-service': '#DB1C1C',
  residence: '#7C8CA6',
  industry: '#8B7863',
  sports: '#169544',
  facility: '#0ABDD9',
  water: '#3B7FC4',
};

const iconColorKeySeparator = '\u0000';
const defaultIconColorKeySuffix = `${iconColorKeySeparator}__default__`;

function getIconColorOverrideKey(categoryId: string, iconFileName: string): string {
  return `${categoryId}${iconColorKeySeparator}${iconFileName}`;
}

function getDefaultIconColorOverrideKey(categoryId: string): string {
  return `${categoryId}${defaultIconColorKeySuffix}`;
}

/**
 * 把 `/api/map/poi-categories` 的分类配置转换成运行时取色表。
 * 同一个 Map 同时保存分类色、逐图标色和默认图标色，调用方不用再传多份结构。
 */
export function createPoiSemanticColorOverrides(
  categories: readonly PoiCategory[],
): Map<string, string> {
  const overrides = new Map<string, string>();
  for (const category of categories) {
    if (category.color) {
      overrides.set(category.id, category.color);
    }
    const iconColors = category.iconMapping.iconColors ?? {};
    for (const [iconFileName, color] of Object.entries(iconColors)) {
      if (color && !isTransparentRoadIcon(iconFileName)) {
        overrides.set(getIconColorOverrideKey(category.id, iconFileName), color);
      }
    }
    const defaultIcon = category.iconMapping.defaultIconFileName;
    const defaultColor =
      defaultIcon && !isTransparentRoadIcon(defaultIcon) ? iconColors[defaultIcon] : undefined;
    if (defaultColor) {
      overrides.set(getDefaultIconColorOverrideKey(category.id), defaultColor);
    }
  }
  return overrides;
}

/** 分类是否为该图标显式配置了逐图标语义色。 */
export function hasExplicitPoiIconColor(
  categoryId: string,
  iconFileName: string | undefined,
  overrides?: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): boolean {
  const lookup = (key: string): string | undefined =>
    overrides instanceof Map
      ? overrides.get(key)
      : overrides
        ? (overrides as Readonly<Record<string, string>>)[key]
        : undefined;
  const normalizedIcon = iconFileName?.trim();
  if (normalizedIcon && !isTransparentRoadIcon(normalizedIcon)) {
    return Boolean(lookup(getIconColorOverrideKey(categoryId, normalizedIcon)));
  }
  return Boolean(lookup(getDefaultIconColorOverrideKey(categoryId)));
}

/**
 * 解析一个 POI 的语义色。
 *
 * @param categoryId 分类 id；为空时直接返回最终兜底色
 * @param overrides 运行时配置色（通常由 `createPoiSemanticColorOverrides` 构建）
 * @param iconFileName marker 实际使用的图标文件名；缺省时尝试分类默认图标色
 */
export function resolvePoiSemanticColor(
  categoryId: string | undefined,
  overrides?: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
  iconFileName?: string,
): string {
  if (!categoryId) {
    return poiLabelFallbackColor;
  }
  const lookup = (key: string): string | undefined =>
    overrides instanceof Map
      ? overrides.get(key)
      : overrides
        ? (overrides as Readonly<Record<string, string>>)[key]
        : undefined;

  const normalizedIcon = iconFileName?.trim();
  if (normalizedIcon && !isTransparentRoadIcon(normalizedIcon)) {
    const iconColor = lookup(getIconColorOverrideKey(categoryId, normalizedIcon));
    if (iconColor) {
      return iconColor;
    }
  } else {
    const defaultIconColor = lookup(getDefaultIconColorOverrideKey(categoryId));
    if (defaultIconColor) {
      return defaultIconColor;
    }
  }

  return lookup(categoryId) ?? poiCategorySemanticColors[categoryId] ?? poiLabelFallbackColor;
}

/** 保留未配置图标色的普通建筑底色。显式样式在选中和未选中时都优先。 */
export function resolvePoiBuildingColor(
  marker: { categoryId?: string; iconFileName?: string; spatial?: MapMarkerSpatialMetadata },
  overrides: ReadonlyMap<string, string>,
  fallback: string,
  highlight: boolean,
): string {
  return (
    marker.spatial?.style?.fillColor ??
    (highlight ||
    (marker.categoryId &&
      hasExplicitPoiIconColor(marker.categoryId, marker.iconFileName, overrides))
      ? resolvePoiSemanticColor(marker.categoryId, overrides, marker.iconFileName)
      : fallback)
  );
}

export interface PoiLinearStrokeMarker {
  accentColor?: string;
  categoryId?: string;
  iconFileName?: string;
  label?: string;
  spatial?: MapMarkerSpatialMetadata;
}

/**
 * 线性 POI 描边色：显式 accentColor 永远优先；配置了逐图标语义色时使用图标色；
 * 否则道路沿用现有 highway/road 颜色兜底，非道路使用语义色。
 */
export function resolvePoiLinearStrokeColor(
  marker: PoiLinearStrokeMarker,
  overrides?: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): string {
  const accentColor = marker.accentColor?.trim();
  if (accentColor) {
    return accentColor;
  }
  if (
    marker.categoryId &&
    hasExplicitPoiIconColor(marker.categoryId, marker.iconFileName, overrides)
  ) {
    return resolvePoiSemanticColor(marker.categoryId, overrides, marker.iconFileName);
  }
  const roadKind = getMapRoadMarkerKind({
    categoryId: marker.categoryId,
    iconFileName: marker.iconFileName,
    label: marker.label ?? '',
    spatial: marker.spatial,
  });
  if (roadKind) {
    return roadKind === 'highway' ? '#c2552d' : '#65706d';
  }
  return resolvePoiSemanticColor(marker.categoryId, overrides, marker.iconFileName);
}
