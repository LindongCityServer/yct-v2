# 提示词：把地图 POI 文本标签文字色统一为分类语义色

> 直接整段粘给正在调地图渲染色板的会话即可。规则来自用户 2026-12-09 的明确要求；
> 相邻会话已完成数据下载与色值兜底，本提示词只负责接线。

## 任务

把地图页**所有 POI 文本标签的文字颜色（text color，不是描边、不是填充、不是图标色）**
统一改为该 POI 分类的语义色，**不论对应的区域、体块是否染色或填充**。不允许再回退到
`accentColor`、默认白字或任何随填充状态变化的颜色。

## 代码落点（`apps/web/components/map-stage.tsx`，行号会随你的改动变化，按符号找）

1. `map-shape-poi-center` 的内联 style：现在是
   `'--map-poi-label-color': shape.accentColor`。区域/体块标签取了旧 accent 色，
   区域不染色时最明显。
2. 线性 POI 中心点：现在是 `'--map-poi-label-color': marker.accentColor`，
   且 `marker.roadKind` 时干脆不设置。
3. 点状 marker：只在非道路时设置，且 `getMapAreaFillColor(...)` 对没有分类色的分类
   返回 `undefined` → CSS 回退白字。

## 建议改法

相邻会话已新增 `apps/web/lib/map-poi-semantic-colors.ts`（纯数据 + 纯函数，不碰渲染），
它覆盖生产端 24 个分类 + `water`，且**永远返回一个可用文字色**：

```ts
import { resolvePoiSemanticColor } from '../lib/map-poi-semantic-colors';
```

三处标签都改成同一口径（点/线/面/体块一致）：

```ts
'--map-poi-label-color': resolvePoiSemanticColor(
  marker.categoryId, // 面/区域用 source.categoryId
  areaColorByCategory,
),
'--map-poi-label-stroke-color': 'var(--yct-color-surface-panel)',
```

- 不再用 `accentColor` 作为标签文字色；`accentColor` 继续用于线路/轨迹本身。
- 不再按 `roadKind` 跳过标签色。道路标签也用 road 的语义色 `#7A8684`；
  若产品最终认定道路标签应保留白字，请同步修改 `docs/MAP_POI_SEMANTIC_COLORS.md`
  写明例外，不要只在代码里静默特例。
- 描边色保持 `var(--yct-color-surface-panel)`，保证深色语义色在地图上可读；
  若你调整色板，请顺带检查 `#078DED`、`#713CAD`、`#832B13` 等深色与描边的对比度。
- `getMapAreaFillColor` 可以继续用于填充/描边，但**标签文字色不要再走它**。

## 数据来源

- `artifacts/production-poi-categories-20261209/semantic-colors.json`：24 条分类的
  名称、生效语义色、`colorSource`、图标清单。
- `.yct-data/production-poi-categories.json`：生产端原始响应。
- 重新拉取：`pnpm map:poi-categories:sync`。
- 生产端有 8 个分类没配 `color`（road、metro-entrance、bus-stop、ordinary-entrance、
  tram-station、pedestrian-path、residence、industry），新模块已按语义 token /
  内置色兜底；完整对照见 `docs/MAP_POI_SEMANTIC_COLORS.md`。

## 验收

卫星/路网/交通三种模式、2.5D 开/关、区域染色/不染色、点/线/面 POI 都要看一遍：
标签文字都是分类语义色，没有白字、没有 accent 色、没有随填充状态变化。
