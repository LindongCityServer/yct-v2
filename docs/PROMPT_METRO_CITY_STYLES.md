# 提示词：继续实现「福州 / 南京 / 上海 / 香港 / 重庆 / 成都」导视牌本地样式

更新时间：2026-12-02

状态：**上海 / 香港 / 南京 / 福州首轮已实现（「完善中」）；沈阳为「标准基线」；重庆 / 成都等 OpenMap 数据源**。福州 2026-12-02 起升级为「完善中」并纳入机器人随机物料。当前总览见 [`METRO_CITY_STYLE_PROGRESS.md`](./METRO_CITY_STYLE_PROGRESS.md)，重庆 / 成都预案见 [`METRO_CITY_STYLE_CHONGQING_CHENGDU_PLAN.md`](./METRO_CITY_STYLE_CHONGQING_CHENGDU_PLAN.md)。本文件是一份可直接粘贴给下一个会话的开工提示词，
附带落地口径与验收清单，避免上下文丢失。已实现的城市样式（北京经典 / 大连 / 长春 / 哈尔滨 / 呼和浩特 / **上海** / **香港** / **南京** / **福州**）作为参照样板。

> 2026-12-01 追加：六城公开资料调研已写入 [`METRO_CITY_STYLE_EVIDENCE.md`](./METRO_CITY_STYLE_EVIDENCE.md)，
> **上海 / 香港首轮已实现**（样式 id `shanghai` / `hongkong`，落地口径见
> [`METRO_WAYFINDING_CITY_TEMPLATES.md`](./METRO_WAYFINDING_CITY_TEMPLATES.md) §3.7 / §3.8；
> 上海方案记录见 [`METRO_CITY_STYLE_SHANGHAI_PLAN.md`](./METRO_CITY_STYLE_SHANGHAI_PLAN.md)）。
> 调研结论修正了原提示词的两处假设：
>
> 1. **重庆 / 成都当前不在 CGo OpenMap 数据源**（`city/chongqing`、`city/chengdu` 数据不存在），
>    模板库不会出现这两城的「本地样式」入口，必须先等数据源接入，光写样式代码无法验收；
> 2. 南京 / 福州只能先做线路色 + 命名 + 双语，出口/站名牌造型等实拍；
>    **上海 / 香港 OpenMap 都没有 `data_exits.js` / `data_facilities.js`**，出口编号与站台设施数据为空。
>    福州 2026-12-02 已升级为「完善中」并开放机器人随机物料（仍按近似还原口径）；重庆 / 成都等数据源。

---

## 0. 直接粘贴用的提示词（复制这一段）

```
在 C:\Users\20828\Documents\yct-v2 里继续「导视牌本地样式」的实现，本轮目标城市：
福州、南京、上海、香港、重庆、成都。

先读这几份文件，它们是当前实现的完整口径与代码地图：
- docs/METRO_WAYFINDING_CITY_TEMPLATES.md（城市模板差异清单 + §3 各城已落地项）
- apps/web/lib/metro-wayfinding-city-style.ts（本地样式变换主文件 + 样式 id + 城市映射）
- apps/web/lib/metro-wayfinding-city-style-spec.ts（北京经典的颜色/规格来源）
- scripts/checks/verify-wayfinding-city-style.ts（140+ 项断言的写法与检索手段）

要求：
1. 每个城市**先给方案再动手**：从实拍图 / 官方线网图里整理出差异清单，逐条列出「与沈阳新版
   相比改什么、与北京经典相比改什么」，我确认后再写代码。
2. 一次只做一个城市，做完立刻出图给我看（tmp 下渲 PNG），我说过了再做下一个。
3. 不许臆造：拿不到实拍依据的差异项写进「未还原元素（如实）」，不要猜。
4. 每个城市都要有校验断言，并补 docs/METRO_WAYFINDING_CITY_TEMPLATES.md 的 §3 条目。
5. 中途不提交编译不通过的半成品；改完先给我看图。

请先读文档与代码，然后给我第一座城市（建议按 上海 → 南京 → 重庆 → 成都 → 福州 → 香港 或
按我指定的顺序）的方案清单，不要直接改代码。
```

---

## 1. 已经做好什么（复用即可，别重写）

| 城市     | 样式 id           | 与「北京经典」的差异                                                                                                                                                     |
| -------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 北京     | `beijing-classic` | 基线：深蓝 `#092F52`、线路色车头标、绿色出口字标、8 方向箭头                                                                                                             |
| 大连     | `dalian`          | 深灰底 `#262626`；**车头标不染线路色**；出口用普通 `exit` 图标并保留「出口 / EXIT」文本；**开往 X → X 方向**                                                             |
| 长春     | `changchun`       | 深灰底；出口字标**去底色**、缩放 **0.85**                                                                                                                                |
| 哈尔滨   | `harbin`          | 深灰底；线路标拆成「方框大文本 + 号线文本」；无框**黄色**出口图标（`#FFD100`），出口侧箭头/文本同步改黄；两侧颜色不同时去掉分割线                                        |
| 呼和浩特 | `hohhot`          | 哈尔滨口径 + 深蓝底、出口加框、线路方框 1:1、地铁图标不染线路色、**线路编号字统一 scale 1**、**蒙文行**（`kind: 'mn'`）、开往→方向、乘车/To Metro 挪位、相邻出口图标省略 |

新增一座城市需要动的固定几处（照抄现有城市的写法）：

1. `apps/web/lib/metro-wayfinding-city-style.ts`
   - `MetroWayfindingCityStyleId` 联合类型加一个 id；
   - `export const METRO_WAYFINDING_<CITY>_STYLE_ID`；
   - `METRO_WAYFINDING_CITY_LOCAL_STYLES` 城市登记表加一条（机器人白名单与默认样式都靠它）；
   - `METRO_WAYFINDING_LOCAL_STYLE_IDS`（模板库样式下拉的顺序表）追加；
   - `resolveMetroWayfindingLocalStyleBackground` 加本城底色；
   - `applyMetroWayfindingLocalStyle` 里加本城分支（出口 / 车头标 / 文本 / 箭头）。
2. `apps/web/components/metro-wayfinding-editor.tsx`
   - `METRO_LOCAL_STYLE_LABEL_KEYS` 加一行（样式下拉的标签）。
3. `apps/web/lib/i18n-catalog.ts` + `client-i18n.ts`
   - `metroWayfindingEditor.examples.style<City>` 三语（zh-CN / zh-Hant / en）+ 键联合类型。
4. `scripts/checks/verify-wayfinding-city-style.ts`
   - 城市 → 样式映射断言、各差异项断言。
5. `docs/METRO_WAYFINDING_CITY_TEMPLATES.md` §3 追加一条。
6. `scripts/checks/verify-qq-bot-materials.ts` 的 `resolveOpenMapCityLocalStyle` 断言补一行。

## 2. 每座城市需要先收集的资料

动手前必须拿到（缺一项就在方案里标「待补」）：

- **实拍图**：进站牌、出站牌、双向线路标识、站名牌、出口牌各至少一张，能看清配色与文字排法；
- **官方线网图**：确认线路色（取官方口径，不要用近似色）、线路命名规则（「1号线 / Line 1」还是别的）；
- **双语/多语规则**：是否英文、是否还有其他语言（如香港的中英、呼和浩特的中蒙英）、
  语序、大小写（`EXIT` 还是 `Exit`）；
- **符号口径**：地铁标 / 出口标 / 无障碍 / 电梯 / 卫生间等图标的造型与着色规则；
- **字体与字距**：如果有明显字距或字体差异，记下来（目前字距尚未支持，见差异清单 #13）。

## 3. 各城市的已知线索（开工前先核实，不要照抄）

> 以下只是**待验证线索**，必须用实拍图确认后才能写进代码。

- **上海**：官方线网图是「线路号 + 线路色方块」体系，站名牌常见深色底白字；换乘站牌信息量大，
  可能要用到「两行 + 分割线」版式。需要确认：线路号是否带「号线」字样、英文是 `Line N` 还是去字母。
- **南京**：线路色偏红/蓝，出口标识造型与沈阳差异较大，需确认出口牌是否带「出口」字样与编号框。
- **重庆**：跨座式单轨线路（2/3 号线）在牌面上是否与地铁同样处理；线路色与官方色卡要核对。
- **成都**：站名英文常见全大写拼音，需确认是否使用「站」字（`XX Station` vs `XX`）。
- **福州**：线路较少，牌面信息密度低，重点看出口牌与站名牌的中英排法。
- **香港**：**中英双语**、繁体字、线网图以「线路色 + 终点站」表达方向；出口编号是字母（A/B/C）；
  港铁体（MTR Song / 华康）不可商用，**必须换开源近似字体并记录差异**，不要引入未授权字体。

## 4. 实现口径（硬约束）

1. **只作用于模板库示例**：`applyMetroWayfindingLocalStyle` 只变换示例，不写回存档格式；
   用户套用后得到普通工程。
2. **不臆造**：拿不到依据的差异项写进「未还原元素（如实）」，并在 UI 说明里保持「近似还原、
   效果会有折损」的提示（已有 i18n 文案，不要删）。
3. **样式 id 与序列化值稳定**：新增城市用新 id；已有 id 的**行为可以改进但不能删**，
   历史 id（`beijing-classic-shenyang-background`）保留只作兼容。
4. **箭头样式**：15 方向箭头（`public/metro-arrows/*.svg`，箭柄已统一缩到 90%）与 8 方向箭头
   （`style: 'classic'`）是两套资源，别混用；新城市如果实拍是新版箭头就别改成 classic。
5. **字体**：只允许使用仓库内已打包字体（`apps/web/app/fonts/*`）或系统字体；
   新引入字体必须有明确许可并写进文档。
6. **蒙文行**（只呼和浩特用）：`kind: 'mn'` 行的排版口径见 `docs/MONGOLIAN_TEXT_ROW_PLAN.md`，
   别在城市样式里另写一套。
7. **校验先行**：每个差异项都要能在 `verify-wayfinding-city-style.ts` 里用数据结构断言，
   不要只靠肉眼看图。

## 5. 验收命令

```bash
pnpm wayfinding-city-style:check      # 现 179 项，只增不减
pnpm --filter @yct/web exec tsc --noEmit
```

另外这几个套件与本地样式强相关，改完一起跑：

```bash
node_modules\.bin\tsx.CMD scripts/checks/verify-metro-wayfinding-features.ts
node_modules\.bin\tsx.CMD scripts/checks/verify-transit-material-workspace.ts
node_modules\.bin\tsx.CMD scripts/checks/verify-qq-bot-materials.ts
node_modules\.bin\tsx.CMD scripts/checks/verify-openmap-transit-network.ts
```

出图对比用 `tmp/render-city-styles.ts`（大连 / 长春 / 呼和浩特三城对照），
把城市换成目标城市即可；生成的 PNG 放在 `tmp/city-<slug>-<模板>.png`。

## 6. 交接给下一轮时要留什么

- 本轮新增 / 修改的样式 id 与城市映射；
- 每座城市的「已还原 / 未还原」清单（文档 §3）；
- 待补证据（哪些差异项缺实拍图）；
- 出图路径；
- 校验项数量的变化（147 → 179）。
