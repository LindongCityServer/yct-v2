# 地图 POI 语义色与文本标签规则

> 本文档是地图渲染色板与 POI 文本标签的色值口径。生产端分类数据由
> `pnpm map:poi-categories:sync` 拉取，最近一次拉取时间见
> `artifacts/production-poi-categories-20261209/manifest.json`。
>
> **已实现（2026-12-19）**：POI 语义色已从分类下放到单个图标；见
> [MAP_POI_SUBSHAPE_GEOMETRY_PLAN.md](MAP_POI_SUBSHAPE_GEOMETRY_PLAN.md) §3.7。
> 语义色覆盖标签、区域填充/描边与 2.5D / 3D 体块；编号徽标保留自身颜色；道路线
> 指定 `accentColor` 时优先使用。

## 1. 必须遵守的标签规则

**地图页所有 POI 文本标签的文字颜色（text color）统一取 marker 实际图标的语义色。**

- marker 有图标时取该图标的逐图标语义色；没有图标时取分类默认图标的逐图标语义色。
- 未配置逐图标色时，依次回退到后台分类色、内置分类色表、最终兜底色。
- **与对应区域、体块是否染色无关**：`fillColor`、`fillOpacity`、2.5D 体块着色、
  院落/楼栋判定、卫星/路网/交通模式，都不参与「标签文字色」的决策。
- 不允许回退到 `accentColor`（旧标记/线路 accent 色）或默认白字。
- 线性 POI（道路、线路）的标签同样按图标语义色处理；若产品最终认定道路标签属于
  独立图层需要保留白字，必须在本文件补充例外说明，不能只在代码里静默特例。

落地位置（三个标签入口都注入同一对变量，不再读 accent / 填充色）：

| 位置                                      | 取值                                                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `map-stage.tsx` · `map-shape-poi-center`  | `resolvePoiSemanticColor(source.categoryId, areaColorByCategory, source.iconFileName)`               |
| `map-stage.tsx` · `map-linear-poi-center` | `resolvePoiSemanticColor(sourceMarker?.categoryId, areaColorByCategory, sourceMarker?.iconFileName)` |
| `map-stage.tsx` · `map-marker-dot`        | `resolvePoiSemanticColor(marker.categoryId, areaColorByCategory, marker.iconFileName)`               |

三处同时设置
`--map-poi-label-stroke-color: var(--map-poi-label-stroke-solid, var(--yct-color-surface-panel))`，
描边 3px 且使用不透明实体色（浅色 `#ffffff` / 深色 `#1a1d20`），不会再出现半透明描边。
`10-base.css` 的 `.map-marker-label` 兜底色改为 `#7A8684`，不再回退白字；道路标签
按图标语义色处理，目前没有白字例外。

## 2. 生产端分类数据

- 接口：`https://yct.shangxiaoguan.top/api/map/poi-categories`
- 语义色即后台 `/admin/map-poi`「分类配置」弹窗里的**「默认地图色」和逐图标「地图色」**：
  `PoiCategory.color` 是分类默认/兜底色，`PoiCategory.iconMapping.iconColors` 按图标文件名
  保存逐图标色（`#RRGGBB` 或 `#RRGGBBAA`，与 `colorWithAlphaSchema` 一致）。
- 图标静态源：裸文件名走 `https://map.shangxiaoguan.top/<file>`，
  `/api/map/poi-icons/<file>` 走生产站同源。
- 分类数：24；生产端已配置 `color` 16 个，未配置 8 个（需按 §4 兜底）。

产物：

| 路径                                                                | 内容                                                                             |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `.yct-data/production-poi-categories.json`                          | 生产端原始响应（本机运行时快照，与 `production-map-poi-snapshot.json` 同一惯例） |
| `artifacts/production-poi-categories-20261209/poi-categories.json`  | 同上，随产物归档                                                                 |
| `artifacts/production-poi-categories-20261209/semantic-colors.json` | 归一化后的 24 条分类：名称、生效语义色、色值来源、图标清单                       |
| `artifacts/production-poi-categories-20261209/manifest.json`        | 拉取元信息、图标下载结果、缺失语义色统计                                         |
| `artifacts/production-poi-categories-20261209/icons/`               | 全部分类图标（58 个文件，保留原文件名）                                          |

重新拉取：

```sh
pnpm map:poi-categories:sync
# 可选：--out <dir> / --no-icons / --url <url> / --icon-base <url>
```

## 3. 完整语义色表

代码侧同口径的实现是 `apps/web/lib/map-poi-semantic-colors.ts`：

- `poiCategorySemanticColors`：本表的分类级兜底副本（24 个生产分类 + `water`）；
- `createPoiSemanticColorOverrides(categories)`：把 `/api/map/poi-categories` 的分类色、
  逐图标色和默认图标色合成运行时取色表；
- `resolvePoiSemanticColor(categoryId, overrides, iconFileName)`：已配置图标色 → 图标对应
  分类默认色 → 分类配置色 → 内置分类色表 → 最终兜底色；
- `hasExplicitPoiIconColor(...)`：判断是否配置了显式逐图标色；
- `resolvePoiLinearStrokeColor(marker, overrides)`：道路线描边按
  `accentColor` → 显式图标色 → 现有 highway/road 颜色兜底 → 语义色解析；
- 改色时两处（本文档与模块）必须同步，`pnpm map:poi-categories:sync` 拉取的新分类
  也要补进模块，否则新分类标签会落到 `#7A8684`。

`来源` 列：`production` = 生产端后台已配置；`token` = 项目语义 token 兜底；
`builtin` = 地图内置分类色；`derived` = 由同义分类推导。

| 分类 id           | 名称          | 语义色    | 来源                    | 默认图标                |
| ----------------- | ------------- | --------- | ----------------------- | ----------------------- |
| road              | 道路          | `#7A8684` | token (text-muted)      | road.png                |
| metro-station     | 地铁站        | `#078DED` | production              | lindong-metro.png       |
| metro-entrance    | 出入口        | `#078DED` | derived (metro-station) | way-in.png              |
| bus-stop          | 公交站        | `#2584E8` | token (secondary)       | bus-stop.png            |
| ordinary-entrance | 普通出入口    | `#168F78` | token (primary)         | way-in.png              |
| tram-station      | 有轨电车站    | `#C64255` | token (tram)            | songshanhu-tram.png     |
| railway-station   | 铁路车站      | `#DB1C1C` | production              | railway-station.png     |
| coach-station     | 客运站        | `#DB1C1C` | production              | coach-station.png       |
| ferry-port        | 轮渡码头      | `#525288` | production              | ferry-port.png          |
| airport           | 机场          | `#8957A1` | production              | airport.png             |
| parking           | 停车          | `#2077D4` | production              | parking.png             |
| park              | 公园绿地      | `#169544` | production              | park.png                |
| scenery           | 景点          | `#832B13` | production              | scenery.png             |
| museum            | 展馆          | `#832B13` | production              | museum.png              |
| education         | 教育          | `#2077D4` | production              | school.png              |
| medical           | 医疗          | `#DB1C1C` | production              | hospital.png            |
| dining            | 餐饮          | `#E8580A` | production              | cafe.png                |
| pedestrian-path   | 通道 / 步行路 | `#7A8684` | token (text-muted)      | way-in.png              |
| commerce          | 商业          | `#713CAD` | production              | shop.png                |
| public-service    | 公共服务      | `#DB1C1C` | production              | gov1.png                |
| residence         | 居住区        | `#7C8CA6` | builtin                 | residence.png           |
| industry          | 产业设施      | `#8B7863` | builtin                 | factory.png             |
| sports            | 体育          | `#169544` | production              | stadium.png             |
| facility          | 设施          | `#0ABDD9` | production              | facility / building.png |

## 4. 生产端未配置语义色的 8 个分类

`road`、`metro-entrance`、`bus-stop`、`ordinary-entrance`、`tram-station`、
`pedestrian-path`、`residence`、`industry`。

它们不能留空，也不能回退到 `accentColor`；按上表兜底：

- `road` / `pedestrian-path` → `--yct-color-text-muted` `#7A8684`
- `metro-entrance` → 地铁站色 `#078DED`
- `bus-stop` → `--yct-color-secondary` `#2584E8`
- `ordinary-entrance` → `--yct-color-primary` `#168F78`
- `tram-station` → `--yct-color-tram` `#C64255`
- `residence` → 内置地图分类色 `#7C8CA6`
- `industry` → 内置地图分类色 `#8B7863`

如需在后台直接配置这些分类色，把上表色值写进 `PoiCategory.color` 即可；
`semantic-colors.json` 与 `/api/map/poi-categories` 的 `items[].color` 同构。
