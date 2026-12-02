# 运营单位 wordmark：当前自动拼版 vs 官方差距分析（2026-12-02）

> 结论先说：**差距不在「图形」，在「完整字标」**。CGoUI 内置的城市 / 轨道交通图标已经是各地官方
> logo 形状（北京 B/D/G、上海 S/M、南京梅花、福州榕树、香港 MTR、哈尔滨、长春、大连等），OpenMap
> 自动生成运营单位时已经在用；单纯再引入一个图标库（如 simple-icons）只换左侧图形、文字仍是统一版式，
> **不会更像官方 wordmark**，因此不采用（本日试验已回退）。
>
> 真正缺的是：**官方标准字（字形 / 字重）、品牌色、多运营方图形区分、呼和浩特蒙文**。
> （2026-12-02 更新：名称 + 英文已补；呼和浩特图形已用 CGo OpenMap 注册表 svglogo 兜底。）
>
> 对比图（本地生成，不随仓库提交）：`tmp/operator-wordmark-comparison.png`
>
> **2026-12-02 更新**：第一步「名称 + 英文」已实现——OpenMap 自动拼版默认取报站线网名的中英文，
> 特殊运营方（京港地铁 / 磁浮 / 中国铁路各局等）走公司级覆盖；当前列已补英文。剩余差距为
> 官方标准字、品牌色、多运营方图形区分、呼和浩特蒙文。
> 官方照片参考：[`METRO_OPERATOR_WORDMARK_SIGNAGE_PHOTOS.md`](./METRO_OPERATOR_WORDMARK_SIGNAGE_PHOTOS.md)；
> 官方文件 / 官网链接：[`METRO_OPERATOR_WORDMARK_REFERENCES.md`](./METRO_OPERATOR_WORDMARK_REFERENCES.md)。

## 1. 对比结果（逐城）

| 城市     | 当前自动拼版（OpenMap）                                    | 官方 wordmark（官网 / 官方文件）                                                    | 主要差距                                                                 |
| -------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 北京     | CGoUI 北京图形 + 「北京地铁」，黑色单色                    | 蓝 B/D/G + 「北京地铁 / BEIJING SUBWAY」                                            | 缺英文；无官方标准字（字重 / 字距）；无品牌蓝                            |
| 大连     | CGoUI 大连图形 + 「大连交通」（`shortName` 推导有误）      | 官网当前不可访问；官方文件只有 D/Z 圆形图标                                         | 中文名应为「大连地铁」；缺英文；缺完整字标样张                           |
| 长春     | CGoUI 长春图形 + 「长春轨道交通」                          | 官网字标为「长春市轨道交通集团有限公司 / CHANGCHUN RAILWAY TRAFFIC GROUP CO.,LTD.」 | 官方站点用公司全称、导视常用「长春轨道交通」，需定口径；缺英文；字形不同 |
| 哈尔滨   | CGoUI 哈尔滨图形 + 「哈尔滨地铁」                          | 红图形 + 「哈尔滨地铁 / HARBIN METRO」                                              | 缺英文；无品牌红；字形不同                                               |
| 呼和浩特 | CGo OpenMap svglogo 图形 + 「呼和浩特地铁 / HOHHOT METRO」 | 图形 + 「呼和浩特地铁 / HOHHOT METRO」+ **竖排蒙文**                                | 缺蒙文；字体 / 字重不同；品牌色未用                                      |
| 上海     | CGoUI 上海图形 + 「上海轨道交通」                          | 红 S/M + 「上海地铁 / Shanghai Metro」                                              | 中文名口径（轨道交通 vs 地铁）；缺英文；无品牌红；字形不同               |
| 香港     | CGoUI 香港 MTR 图形 + 「港鐵」                             | MTR 标志（图形本身含 MTR 字形，红色）                                               | 缺 MTR 英文字标组合；单色 vs 品牌红；官方通常「MTR」为主                 |
| 南京     | CGoUI 南京梅花 + 「南京轨道交通」                          | 红梅花 + 「南京地铁 / Nanjing Metro」                                               | 中文名口径；缺英文；无品牌红；字形不同                                   |
| 福州     | CGoUI 福州榕树 + 「福州地铁」                              | 绿榕树 + 「福州地铁 / Fuzhou Metro」+ 小字「绿色地铁 幸福穿梭」                     | 缺英文；无榕城绿；缺小字标语；字形不同                                   |

## 2. 根因（代码 / 数据层）

1. **自动拼版只传中文名**：`buildOpenMapCityOperators()` 调 `composeOperatorWordmarkSvg({ name: shortName, logoSvg })`，
   没有传 `nameEn`；因此所有 OpenMap 城市字标天然缺英文。
2. **`shortName` 是算法推导**：`resolveOpenMapOperatorShortName()` 对「上海轨道交通」「南京轨道交通」
   「呼和浩特城市交通投资建设集团有限公司」等会得到「上海轨道交通 / 南京轨道交通 / 呼和浩特轨道交通」，
   与官方品牌「上海地铁 / 南京地铁 / 呼和浩特地铁」不一致；「大连交通集团」得到「大连交通」也不对。
3. **统一版式字体**：`HarmonyOS Sans SC` 700 只是近似，官方标准字（北京地铁、上海综艺变形、南京黑体、
   福州字形等）都是定制设计，字重 / 字距 / 骨架不同。
4. **单色输出**：wordmark 用 `currentColor`（导视牌需要可染色），官网 / 灯箱多用品牌色；
   当前没有「品牌色可选」层。
5. **一个城市一个图形**：北京有 6 家公司（北京地铁 / 京港地铁 / 京城地铁 / 京投轨道运营 / 北京公交有轨电车 /
   中国铁路北京局），OpenMap 自动拼版给所有公司同一个 CGoUI 北京图形；京港地铁实际是 MTR 风格标志。
6. **CGoUI 城市图标覆盖不全**：`cgo-city-logo-paths.ts` 没有 `hohhot`，所以呼和浩特退化成纯文字。
7. **蒙文缺失**：呼和浩特官方 wordmark 含竖排蒙文，当前字标层完全没有蒙文排版。

## 3. 建议（按收益 / 成本排序）

### 第一步：名称 + 英文（2026-12-02 已实现）

- OpenMap 自动拼版默认使用**报站线网名表**的中文 / 英文（`metro-announcement-networks.ts`）：
  上海轨道交通→上海地铁 / Shanghai Metro，南京轨道交通→南京地铁 / Nanjing Metro，
  呼和浩特城市交通投资建设集团→呼和浩特地铁 / Hohhot Metro，大连交通集团→大连地铁 / Dalian Metro；
- 特殊运营方走公司级覆盖 `openmap-operator-display-names.ts`：京港地铁→Beijing MTR、
  京城地铁→CAPITAL METRO、上海磁浮→Shanghai Maglev、上海申铁→Shanghai Shentie、
  苏州市轨道交通→Suzhou Rail Transit、宁马城际→Ningma Intercity、中国铁路各局→China Railway … Group 等；
- 校验：`pnpm operator:display-names:check`（221 项通过，已并入 `metro:check`）。
- 这一步不改素材、不改字体，但已解决「缺英文 + 中文名口径错」；剩余差距见下。

### 第二步：补官方完整字标（`wordmarkSvg`）

优先补有官方样张、且差异最大的城市：

1. 北京（官方蓝 / BEIJING SUBWAY）—— 官网截图清晰；
2. 上海（红 / Shanghai Metro）—— 官网截图清晰；
3. 南京（红梅花 / Nanjing Metro）—— 官网 PNG 完整字标；
4. 福州（榕城绿 / Fuzhou Metro）—— 官网完整字标；
5. 哈尔滨（红 / HARBIN METRO）—— 维基官方文件带文字；
6. 呼和浩特（HOHHOT METRO + 蒙文）—— 官网截图，注意三语排版；
7. 香港 MTR；
8. 长春（官网字标为公司全称，需先定「导视牌用全称还是长春轨道交通」）；
9. 大连（官网当前不可达，先保留 CGoUI 图形 + 文字，等官方字标样张）。

入库方式仍是 `MetroOperatorBrandSeed.wordmarkSvg` + `wordmarkLogoBox`（参考 `shenyang-metro-wordmark.ts`）：

- 文字与单色图形用 `currentColor`，品牌色可保留在 SVG 里但导视牌支持单色染色；
- 单枚 ≤ 60 KB、必须带 `viewBox`、不能有脚本 / 外部引用；
- 记录 `sourceNote`（官网 / 官方文件 / 描制依据 + 日期）；
- 入库后跑 `pnpm operator:wordmarks:check`。

### 第三步：多运营方与颜色

- 北京：先登记「北京地铁」官方字标；「京港地铁」如要上字标，单独做 MTR 风格字标；
  其余公司（京城 / 京投 / 有轨 / 国铁）继续 CGoUI 图形 + 文字兜底，不共用北京地铁字标。
- 上海：主品牌「上海地铁」；磁浮 / 申铁等子品牌是否共用主品牌字标需拍板。
- 颜色：wordmark 保持 `currentColor`，另加「品牌色」预设（从参考文档记录官方色值），
  由导视牌按需选择单色或品牌色，不把颜色写死。

### 不建议：再引入第三方图标库

simple-icons 等只提供单色图标，且覆盖不全（4 个左右）、增加授权 / 商标说明；
对比图显示 CGoUI 图形已与官方图形一致，**换图标不解决字体 / 英文 / 名称 / 蒙文问题**。

## 4. 对比图的来源与限制

- 当前列：按 OpenMap 实际 `company` 走 `buildOpenMapCityOperators()` 生成（CGoUI 图形 + 统一版式中文），
  以本机 HarmonyOS Sans SC 渲染；颜色为 `currentColor` 黑。
- 官方列来源：
  - 北京、上海、福州、呼和浩特：官网首页截图（本机 headless Edge，2026-12-02）；
  - 南京、长春：官网 logo 文件；
  - 哈尔滨：维基百科 `Harbin Metro logo with text.png`（官方文件）；
  - 香港：维基百科 `HK MTR logo.svg`（MTR 标志本身）；
  - 大连：百度百科词条概述图（官网当前不可访问，只有图标，无完整字标样张）。
- 官方图仅用于差距对照，**不下载入库、不对外分发**；正式入库仍按上文字标规则描制或取得授权。
- 官方样张受商标 / 著作权保护；本分析只做内部设计对照。
