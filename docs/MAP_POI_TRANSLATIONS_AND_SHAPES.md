# 地图 POI 翻译与多形状区域

更新时间：2026-12-09

> 状态：已落地（初版）。范围：生产端地图 POI 重拉、多语言标签策略、初级翻译种子、
> 多矩形 / 多重多边形区域的正负形状与分形状高度。
> 相关：[管理员远程接口](ADMIN_REMOTE_API.md)、[地图接入](MAP_INTEGRATION.md)、[后台测试](ADMIN_TESTING.md)。

## 1. 重新拉取生产端 POI

```powershell
# 只拉取并统计（默认写入 .yct-data/production-map-poi-snapshot.json）
pnpm map:pois:sync

# 同时更新初级翻译种子
pnpm map:pois:sync -- --write-seed

# 离线调试：用本地保存的响应生成
pnpm map:pois:sync -- --file tmp/markers.json --write-seed
```

- 数据源默认 `https://yct.shangxiaoguan.top/api/map/markers`，可用
  `YCT_PRODUCTION_MAP_POI_API_URL` 或 `--url` 覆盖；
- 只读取生产端公开地图标记接口，不写生产数据；
- 快照包含静态标记、生产端已发布本地 POI、线路型 POI 与生产端已有译名；
- 生产端已有 `localizedLabels` 的语种原样保留，只给缺失语种补初级翻译。

## 2. 稳定翻译键（为什么不能再用快照 id）

uNmINeD 静态标记 id 形如 `unmined-marker-12--1981--1005`，其中 `12` 是数组下标。
生产端每次重拉 POI、调整顺序或增删标记后，同一个地点的 id 都可能变化。若翻译按快照 id
保存，下一次重拉就会全部失配。

因此：

| 实体                   | 稳定翻译键              | 说明                                           |
| ---------------------- | ----------------------- | ---------------------------------------------- |
| 道路                   | `road-name:<源名称>`    | 沿用既有道路译名/路牌拼音记录                  |
| 静态地图 POI（非道路） | `label:<源名称>`        | 跨快照按名称复用；全角/半角、™、间隔号会归一化 |
| 本地投稿 POI           | `poi-<submissionId>`    | 投稿 id 本身稳定，保持原 id                    |
| 线路 / 车站            | 线路 id / 车站 sourceId | 沿用原实体 id                                  |

地图接口在应用翻译时按以下顺序合并（先命中优先，逐语种补齐）：

1. `map_marker` + 快照 id（兼容生产端已有记录）；
2. 线路型 POI 的 `transit_line` + 线路 id；
3. 道路 `road-name:` 键；
4. 静态 POI `label:` 键。

因此重拉快照后，旧记录仍可用，新种子也能生效；后台翻译页对静态 POI 使用同一套稳定键。

## 3. 一次性英文译名表 + 规则兜底

初版约 800 个名称，维护一个复杂翻译引擎并不划算。当前策略是：

1. **一次性把现有名称翻译完**：`apps/web/lib/data/map-poi-translations.en.json` 保存
   `源名称 -> English label` 的完整对照表（当前 719 条，本轮由大模型按统一风格一次生成，
   生产端已有 86 条人工译名单独保留）；这是初级译名，仍建议后续人工抽查高频 POI；
2. **生成种子时优先查表**：`map-poi-translations.seed.json` 由重拉脚本生成，英文优先使用
   对照表，生产端已有的人工译名（86 条）继续保留；
3. **规则只做兜底**：新增 POI 不在对照表时，才用「地名拼音 + 类别英文后缀」规则生成一个
   可读的临时译名，并在重拉报告里计入 `规则兜底`；后续可在后台直接改，或补进对照表。
4. **后续维护走后台或远程接口**，不必重新攒引擎：翻译后台可逐条修改；批量脚本可调用
   `/api/admin/remote/batch` 写 `entity-translations`。

种子生成细节：

- 繁体中文：OpenCC 标准简繁转换（`cn → t`，不做地区用词替换）；
- 英文：生产端已有译名 > 一次性对照表 > 规则兜底；
- 道路同时生成大写路牌拼音（`roadSignPinyin`），供物料/路牌复用；
- 重拉报告会区分 `生产已有译名 / 一次性译名表 / 规则兜底`，便于判断是否需要补表。

种子在翻译仓储**首次读取时增量导入** `.yct-data/entity-translation-store.json`：

- 只补缺失的 `(entityKind, entityId)`，不覆盖管理员已保存的译名；
- 种子自身生成的记录（`updatedBy: seed:production-map-poi`）在种子版本变化时会随表刷新；
  管理员保存过的记录保持不变；
- 导入后写入 `seedRevision`（当前为种子 `generatedAt`），同一版本不重复扫描；
- 管理员清空某条译名会留下空记录墓碑，避免下次更新种子时被补回来。

## 4. 地图标签策略

地图不再「所有 POI 都抢标签」，而是：

1. **当前语言有名称字段的 POI 优先**：英文/繁体界面下存在对应 `localizedLabels` 的 POI，
   获得额外标签优先级；
2. **当前语言没有字段的 POI 默认只显示图标**：不显示简体中文回退名称，避免语言混杂；
3. 点击/搜索/聚焦某个 POI 时仍显示其标签，作为显式交互；
4. 简体中文界面下源名称就是当前语言字段，行为与之前一致；
5. 公交站等原本默认不显示文字标签的类别保持不变。

逻辑集中在 `apps/web/components/map-stage.tsx` 的 `projectPointMarkers` 与
`LocalizedMapMarker.hasCurrentLanguageLabel`。

## 5. 多矩形 / 多重多边形区域

### 5.1 正向与负向形状

`MultiRectangle` 与 `MultiPolygon` 新增可选 `shapeRoles`，与形状数组一一对应：

```jsonc
{
  "type": "MultiRectangle",
  "rectangles": [
    ,/* 矩形 1 */
    /* 矩形 2 */
  ],
  "shapeRoles": ["add", "subtract"],
}
```

- `add`：正向图形，与其他正向图形**合并**（并集）；
- `subtract`：负向图形，从合并结果中**减去**；
- 未填写时全部按 `add` 处理，兼容历史数据；
- 多边形第 0 环是外边界，后续环仍是该多边形自己的洞；负向多边形的所有环都参与减去；
- 渲染使用 SVG 遮罩：白色正向路径先合并，黑色负向路径再挖掉；重叠的正向图形不会因
  绕向不同而互相抵消；
- 后台多矩形/多重多边形编辑器为每个形状提供「正向（合并）/ 负向（减去）」选择。

### 5.2 分形状高度

现有 `spatial.volume` 已支持 `MultiExtrudedRectangle` / `MultiExtrudedPolygon`，
每个形状有独立 `minY` / `maxY`。后台在 POI 设置弹窗「高级」和几何工作台属性
检查器中都提供体块高度输入：

- 底部 Y 与顶部 Y 都是世界绝对高度（海拔）；“体块高度”= 顶部 Y − 底部 Y，
  1 格约 1 米。2.5D 投影只使用高差，不会按底部 Y 抬高体块；
- 单矩形/单多边形显示一组「底部 Y / 高度 / 顶部 Y」；
- 多矩形/多重多边形显示「形状 N 底部 Y / 高度 / 顶部 Y」，并可输入统一高度
  应用到全部形状（各自保留底部 Y）；
- 几何工作台选中某个形状时直接编辑该形状高度，未选中时编辑整体/统一高度；
  矩形和多矩形同样可用；
- 没有显式体块时，用“体块高度 + 启用显式体块”创建，不再使用原来的
  “按当前区域生成 2.5D 体块”复选框；“恢复默认高度”会移除显式体块；
- 地图 2.5D 透视会按每个形状自己的拉伸高度计算偏移；
- 几何本身不新增高度字段，避免与体块数据重复。

### 5.3 显式院落 / 楼栋

`spatial.areaKind` 允许管理员覆盖运行时启发式：

- `'courtyard'`：平面院落，使用分类语义色，不参与 2.5D/3D 挤出；
- `'building'`：楼栋，参与挤出；场地类目也会获得非零默认高度，可再用 `volume` 固定；
- 缺省：场地类目或嵌套 ≥2 个区域几何 → 院落；带 `volume` → 楼栋；其余 → 楼栋；
- 院落与 `spatial.volume` 不能同时存在（schema 拒绝）；
- 几何切换为点/线时，`areaKind` 与 `volume` 一起清除；
- 后台入口在 POI 设置弹窗「高级」和几何工作台全局属性；远程 PATCH 直接写 `spatial.areaKind`，但必须同时带区域几何。

### 5.4 兼容性

- 旧数据没有 `shapeRoles`，按全正向渲染；
- 旧体块数据若只有一组 `minY/maxY`，读取时复制到每个形状，保存后才变成逐形状独立值；
- 行政区划边界 schema 也接受 `shapeRoles`，为后续区划正负形状渲染预留；当前 POI 渲染已生效。

## 6. 验证

```powershell
pnpm map:pois:check
pnpm poi:area-kind:check
pnpm admin:remote:check
pnpm --filter @yct/web typecheck
pnpm map:pois:sync -- --sample 30   # 人工抽查译名
```

后台手工验收：

1. 打开 `/admin/translations`，确认分页、每页条数、只看缺译、保存 toast；
2. 打开 `/admin/map-poi`，编辑一个多矩形/多重多边形 POI，设置正负角色与逐形状高度；
3. 地图切到 English / 繁體中文，确认有译名的 POI 显示译文，无译名的 POI 只显示图标；
4. 重拉生产快照后再打开地图，确认既有译名仍然命中（稳定名称键）。
