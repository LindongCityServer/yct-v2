/**
 * POI 文本标签的语义色口径。
 *
 * 规则（用户 2026-12-09 明确）：地图页所有 POI 文本标签的**文字颜色**统一取该
 * POI 分类的语义色，不论对应的区域、体块是否染色或填充；不得回退到
 * `accentColor`、白字或任何随填充状态变化的颜色。
 *
 * 色值来源顺序：
 *   1. 后台配置的分类色（`/api/map/poi-categories` 的 `items[].color`，运行时通过
 *      `areaColorByCategory` 传入）；
 *   2. 本文件的分类兜底表（生产端未配置 color 的 8 个分类也在其中，
 *      见 `docs/MAP_POI_SEMANTIC_COLORS.md`）；
 *   3. 最后的防御性兜底 `poiLabelFallbackColor`，保证永远返回一个可用的文字色。
 *
 * 本文件只做数据与纯函数，不引入渲染逻辑，避免和地图渲染色板的改动互相踩。
 */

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

/**
 * 解析一个 POI 分类的语义色。后台配置优先，其次兜底表，最后 `poiLabelFallbackColor`。
 *
 * @param categoryId 分类 id；为空时直接返回最终兜底色
 * @param overrides 运行时从 `/api/map/poi-categories` 读到的后台配置色
 */
export function resolvePoiSemanticColor(
  categoryId: string | undefined,
  overrides?: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): string {
  if (!categoryId) {
    return poiLabelFallbackColor;
  }
  const configured =
    overrides instanceof Map
      ? overrides.get(categoryId)
      : overrides
        ? (overrides as Readonly<Record<string, string>>)[categoryId]
        : undefined;
  return configured ?? poiCategorySemanticColors[categoryId] ?? poiLabelFallbackColor;
}
