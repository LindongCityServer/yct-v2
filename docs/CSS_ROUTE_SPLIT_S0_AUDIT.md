# yct-v2 issue #156 S0 只读盘点回执

- 仓库/分支：`yct-v2` @ `ce8b5e6`，`trae/agent-49ceaee29a2b27da`（未建分支、未 commit、未 push）
- 盘点时间：2026-12-19
- 口径：Node 22.23.4；CSS 规则解析自写解析器（保留 `@media`/`@supports` 上下文）；gzip = `zlib` level 9；minified = lightningcss 1.33.0 `--minify`
- 结论：**issue 的 `!important` 与跨路由盘点可以逐字节复现（121/277、12 条/3,488 B 完全一致）**；字节总账有 3 处小偏差需在 S0 记录里更正；G4、G5、G7 当前为 No-Go。

---

## 1. 字节口径核对

### 1.1 11 个文件三套口径

| 文件 | 源字节 | gzip-9 | brotli-11 | minified | 规则数 | 声明数 | `!important` 规则/声明 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `10-base.css` | 145,723 | 26,672 | 21,305 | 113,677 | 748 | 3,131 | 5 / 26 |
| `20-layout.css` | 142,761 | 25,977 | 20,848 | 106,934 | 759 | 2,848 | 3 / 3 |
| `30-components.css` | 124,086 | 18,688 | 15,005 | 91,323 | 837 | 2,779 | 58 / 112 |
| `40-admin.css` | 127,250 | 16,435 | 13,299 | 107,388 | 785 | 2,922 | 0 / 0 |
| `50-materials.css` | 154,207 | 24,953 | 19,802 | 119,970 | 862 | 3,073 | 6 / 6 |
| `60-pages.css` | 137,385 | 25,143 | 20,015 | 101,814 | 733 | 2,345 | 6 / 14 |
| `65-map-navigation.css` | 45,289 | 7,601 | 6,254 | 33,922 | 207 | 825 | 3 / 9 |
| `66-map-navigation-ask.css` | 9,138 | 2,983 | 2,382 | 4,755 | 30 | 105 | 0 / 0 |
| `70-data.css` | 59,558 | 12,119 | 10,219 | 43,982 | 278 | 947 | 35 / 98 |
| `80-controls-board.css` | 19,814 | 4,628 | 3,733 | 14,093 | 121 | 402 | 1 / 2 |
| `90-compat-standard.css` | 93,655 | 18,086 | 14,722 | 69,801 | 529 | 1,782 | 4 / 7 |
| **合计** | **1,058,866** | **183,285** | **147,584** | **807,659** | **5,889** | **21,159** | **121 / 277** |

另：`packages/design-tokens/src/tokens.css` = 8,939 B，与 issue 一致，不参与拆分。

### 1.2 与 issue 数值的差异（需在 S0 记录更正）

| 项目 | issue | 本次实测 | 差异 | 判断 |
| --- | ---: | ---: | ---: | --- |
| 源字节合计 | 1,058,998 | 1,058,866 | −132 B | `20-layout.css` 实际 142,761，issue 写 142,893；其余 10 个文件逐字节一致 |
| gzip | 181,579（构建产物） | 183,285（源码直压） | +1,706 B | 输入不同（issue 已说明），非错误；验收仍以构建产物为准 |
| minified | 833,246（本地估算） | 807,659（lightningcss） | −25,587 B | issue 为粗估，仅交叉校验，不影响验收 |
| 规则数 | 5,745 | 5,889 | +144 | 统计边界不同（`@media` 内规则、`@font-face` 计法）；量级一致 |
| 构建产物未 gzip | 806 KB | 未测 | — | 本环境无 `node_modules`，未执行构建，G0 未复现 |

> 结论：除 `20-layout.css` 的 132 B 笔误外，三套口径与 issue 全部自洽；**806 KB / 181,579 B 仍是唯一验收基线**，本次源码 gzip 只作交叉校验。

### 1.3 `layout.tsx` import 顺序（已核对）

`apps/web/app/layout.tsx:2` 先引入 `@yct/design-tokens/tokens.css`；`:24-34` 依次为
`10-base → 20-layout → 30-components → 40-admin → 50-materials → 60-pages → 65-map-navigation → 66-map-navigation-ask → 70-data → 80-controls-board → 90-compat-standard`。
11 条 import 与磁盘 11 个文件一一对应，无缺项、无重复；`90-compat-standard` 确为最后一条。`globals.css` 现状为说明桩，未参与 import。

### 1.4 `10-base.css` 字体声明分布（8 个 `@font-face`）

| 行号 | font-family | 字重 | `src` 形式 | 归属 |
| --- | --- | --- | --- | --- |
| 2–9 | HarmonyOS Sans SC | 400 | 相对 `../fonts/…Regular.ttf` | 字体稿（`:2-40`，本稿不改） |
| 10–17 | HarmonyOS Sans SC | 500–600 | 相对 `../fonts/…Medium.ttf` | 字体稿 |
| 18–25 | HarmonyOS Sans SC | 700–900 | 相对 `../fonts/…Bold.ttf` | 字体稿 |
| 26–33 | Telegraph Handwriting | 400 | 绝对 `/fonts/telegraph/…ttf` | 字体稿 |
| 34–41 | Telegraph Dot Matrix | 400 | 绝对 `/fonts/telegraph/…otf` | 字体稿 |
| 43–49 | YctChillJinshuSong | 400 | 绝对 `/fonts/chill-jinshu-song-wide-bold.otf` | **本稿负责**（S2 移目录时必须改） |
| 51–57 | Material Symbols Outlined | 100–700 | 相对 `../fonts/material-symbols/…woff2` | **本稿负责**（S2 相对路径会断） |
| 5606–5612 | Noto Sans Mongolian | 400 | 相对 `../fonts/noto-sans-mongolian/…ttf` | **本稿负责**（S2 相对路径会断） |

- 5 个 `@font-face` 位于 `:2-40`，与 issue 一致；`:42-49` Chill、`:51-57` Material Symbols、`:5606-5612` Mongolian 与 issue 描述一致。
- 本稿在 S2 只有 3 处路径责任：`:45`（绝对）、`:53`、`:5608`（相对）。从 `styles/` 移到 `styles/core/` 后，`../fonts/` 解析基准从 `app/fonts` 变为 `styles/fonts`，必须同批改为 `../../fonts/`。
- `:root` 的字体 token 在 `60-66`（`--yct-font-family-harmony` 等），不在 `@font-face` 内，随 reset 迁移即可。

---

## 2. S0 盘点

### 2.1 `!important` 总账（G6 已可判 Pass）

- 总：**121 条规则 / 277 处声明**，与 issue 完全一致；逐文件声明分布也逐项一致（26/3/112/0/6/14/9/0/98/2/7）。
- 主要来源：`30-components.css` 58 条 / 112 处，`70-data.css` 35 条 / 98 处，两者占声明总数 76%。
- `40-admin.css`、`66-map-navigation-ask.css` 各为 0，迁移时无 `!important` 风险。
- 逐条清单见 [CSS_ROUTE_SPLIT_IMPORTANT_INVENTORY.csv](CSS_ROUTE_SPLIT_IMPORTANT_INVENTORY.csv)（121 行，含命中路由、`@media` 上下文、处置结论）。

### 2.2 12 条跨路由 `!important` 逐条结论

判定口径与 issue 一致：以 14 条采样路由为入口，沿相对 import 建模块图，**规则全部类名都出现在该路由可达集合**才记「命中」；命中 ≥2 条即跨路由。复算结果 **12 条 / 3,488 B**，分布 `10-base` 2、`20-layout` 2、`60-pages` 4、`65-map-navigation` 2、`90-compat` 2，与 issue §6.2 完全吻合。

| # | 位置 | 字节 | 命中路由 | 选择器要点 | 结论 |
| --- | --- | ---: | ---: | --- | --- |
| 1 | [10-base.css:4473-4486](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/10-base.css#L4473-L4486) | 484 | 14 | `:root[data-material-mode] :is(.map-source-chip,.map-coordinate-chip)` | **留 core**：`map-source-chip` 由 `components/ui/chip.tsx` 原语输出，14 路由可达 |
| 2 | [10-base.css:4490-4493](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/10-base.css#L4490-L4493) | 90 | 14 | `.map-source-chip > span, .map-coordinate-chip > span` | **留 core**（同上，跟随 #1） |
| 3 | [20-layout.css:3081-3095](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/20-layout.css#L3081-L3095) | 421 | 2 | `.material-template-data-source-badge` | **随组下沉**：materials 组（`/admin/materials`、`/services/transit-materials`）；需先修订 G6「100% core」口径 |
| 4 | [20-layout.css:3899-3907](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/20-layout.css#L3899-L3907) | 167 | 4 | `.material-checkbox-row,.material-radio-row,.checkbox-row,.radio-row` | **留 core**：勾选/单选行原语，跨 admin/dev/services |
| 5 | [60-pages.css:4265-4286](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/60-pages.css#L4265-L4286) | 591 | 14 | `prefers-reduced-transparency` 下 topbar/rail/toast/map 面板/modal | **留 core**：壳层聚合选择器，拆开即失去覆盖 |
| 6 | [60-pages.css:4288-4297](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/60-pages.css#L4288-L4297) | 388 | 13 | 顶栏按钮/链接降级不透明表面 | **留 core**（同上） |
| 7 | [60-pages.css:4299-4301](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/60-pages.css#L4299-L4301) | 101 | 13 | `.topbar-material-layers { display:none }` | **留 core**（壳层） |
| 8 | [60-pages.css:4303-4306](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/60-pages.css#L4303-L4306) | 147 | 14 | `.modal-backdrop` 去背景滤镜 | **留 core**（壳层） |
| 9 | [65-map-navigation.css:1161-1170](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/65-map-navigation.css#L1161-L1170) | 412 | 14 | 导航指令卡 hover/focus 深色底 | **随组下沉**：map-navigation 组；14 命中来自 `liquid-material-bridge` 的选择器字符串，实际 DOM 仅 `/map/navigate`（`map-navigation-loader.tsx` 唯一入口） |
| 10 | [65-map-navigation.css:1227-1231](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/65-map-navigation.css#L1227-L1231) | 177 | 14 | `@supports` 无滤镜时导航指令卡深色底 | **随组下沉**：map-navigation 组（同上） |
| 11 | [90-compat-standard.css:64-79](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/90-compat-standard.css#L64-L79) | 377 | 14 | `:is(.topbar,.bottom-nav,.app-toast,.modal-panel,.map-*,.telegraph-*)` | **留 core**：跨域聚合选择器，必须整条保留 |
| 12 | [90-compat-standard.css:2438-2441](file:///workspace/yct-v2-mm7as0oj/apps/web/app/styles/90-compat-standard.css#L2438-L2441) | 133 | 14 | `.global-search-answer-disclaimer` | **留 core**：GlobalSearchHost 挂在根布局，14 路由常驻 |

**结论：9 条留 core，3 条随组下沉（#3 materials 组、#9/#10 map-navigation 组），3,488 B 全部有归属、无新增。**

处置建议（守 G6 原文）：S1–S2 先把 12 条全部放 core，满足「100% 归入 core」的硬阈值；#3/#9/#10 登记为 S3 下沉候选，若要在 S3 真正搬走，需先把 G6 改为「跨路由 `!important` 必须由 core 或该规则命中路由的组文件承载」，并复跑本表。

### 2.3 bridge 选择器清单复核

口径：以组件为入口取可达模块，规则全部类名命中才计数（与 issue §1.7 相同）。

| Bridge | 本次规则数 | 本次规则文本 | issue 规则数 | issue 文本 | 主要类族 | 归属 |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| AnalyticsBridge | 2 | 0.1 KB | 2 | 0.1 KB | `.content` | core |
| EmbeddedContextBridge | 0 | 0 | 0 | 0 | 无 DOM 样式 | — |
| EmbeddedAuthBridge | 31 | 5.3 KB | 31 | 5.4 KB | `.embedded-*`、`.secondary-*`、`.brand*` | core |
| EmbeddedHostBridges | 0 | 0 | 0 | 0 | 无 | — |
| ClientDialogBridge | 38 | 7.4 KB | 38 | 7.7 KB | `.client-dialog*`、`.modal-*` | core |
| **GlobalSearchHost** | **383** | **59.2 KB** | 379 | 58.8 KB | `.global-*`、`.assistant-*`、`.markdown-*` | **core** |
| KeyboardShortcutBridge | 56 | 9.6 KB | 56 | 9.8 KB | `.shortcut-*`、`.modal-*` | core |
| LoginRequiredBridge | 0 | 0 | 0 | 0 | 无 | — |
| PreferenceBridge | 0 | 0 | 0 | 0 | 无 | — |
| **LiquidMaterialBridge** | **247** | **67.0 KB** | 246 | 66.8 KB | `.map-*`、`.telegraph-*`、`.material-*` | **core** |
| PwaBridge | 0 | 0 | 0 | 0 | 无 | — |
| ToastViewport | 15 | 3.2 KB | 15 | 3.2 KB | `.app-toast*`、`.brand*` | core |
| **合计** | **703** | **136.0 KB**（648 唯一选择器） | 698 | 135.5 KB（608） | — | 全部 core |

- 差异：GlobalSearchHost +4 条、LiquidMaterialBridge +1 条、合并 +5 条、唯一选择器 +40。原因是 `:is()`/`:has()` 内嵌选择器展开与规则边界计法不同，**不改变「12 个 bridge 全部留 core」的结论**。
- 关键结论仍成立：两个 bridge 合计 126.2 KB，占 bridge 总量 93%；要把首屏再压下去，只能把 GlobalSearchHost / LiquidMaterialBridge 改为按需挂载（独立 issue，不在 #156 范围）。

### 2.4 归属分桶（14 采样路由，规则文本口径）

| 桶 | 规则数 | 本次文本 | issue | 处置 |
| --- | ---: | ---: | ---: | --- |
| 被 ≥9 路由需要 | 890 | 171.7 KB | 885 / 171 KB | core |
| 被 5–8 路由需要 | 31 | 5.7 KB | 31 / 5.8 KB | core |
| 被 2–4 路由需要 | 607 | 100.2 KB | 585 / 97 KB | 共享组下沉，未定前留 core |
| 仅 1 路由需要 | 2,285 | 348.5 KB | 2,243 / 345 KB | 可下沉 |
| 无类名（元素级/`@media` 内元素） | 194 | 23.0 KB | 49 / 13.1 KB | core |
| 14 路由均未命中 | 1,882 | 273.9 KB | 1,952 / 286 KB | 死样式候选，S5 归类 |

> 元素级桶 194 vs issue 49，差在「`@media` 内元素规则」是否单列，归类结论相同（都进 core），不影响 core 组成。
> 规则文本合计 923.0 KB（issue 918.3 KB），差别来自选择器/注释重建方式；比例与排序一致。

---

## 3. 14 路由下载量：现状与拆分后预期

口径：规则文本 KB（14 路由基线 923.0 KB，对应构建产物 806 KB）；「拆分后」= 该路由需要的规则 + core 中该路由不需要但必须常驻的规则（保守，含 core 冗余）；节省% 相对 923.0 KB。

| # | 路由 | 现状 | 拆分后（保守） | 节省% | core 冗余% | issue 拆分后 | 结论 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `/` | 923.0 KB | 192.5 KB | 79.1% | 3.0% | 205.5 KB | 直接落地 |
| 2 | `/services` | 923.0 KB | 178.9 KB | 80.6% | 3.0% | 191.7 KB | 直接落地 |
| 3 | `/map` | 923.0 KB | 293.4 KB | 68.2% | 0.1% | 306.4 KB | ★ 整块保留，不做二级细分 |
| 4 | `/map/navigate` | 923.0 KB | 218.1 KB | 76.4% | **17.5%** | 229.9 KB | **并入 map 组**，冗余降到 ≤0.5% |
| 5 | `/ask` | 923.0 KB | 177.4 KB | 80.8% | 3.2% | 190.2 KB | 直接落地 |
| 6 | `/travel` | 923.0 KB | 183.1 KB | 80.2% | 2.9% | 195.9 KB | 直接落地 |
| 7 | `/search` | 923.0 KB | 178.3 KB | 80.7% | 1.8% | 191.1 KB | 直接落地 |
| 8 | `/account` | 923.0 KB | 194.7 KB | 78.9% | 1.0% | 207.5 KB | 直接落地 |
| 9 | `/admin` | 923.0 KB | 185.3 KB | 79.9% | 2.9% | 195.9 KB | 直接落地 |
| 10 | `/admin/materials` | 923.0 KB | 243.8 KB | 73.6% | 0.1% | 253.9 KB | ★ 整块保留 |
| 11 | `/admin/transit` | 923.0 KB | 224.5 KB | 75.7% | 1.8% | 233.0 KB | ★ 整块保留 |
| 12 | `/services/transit-materials` | 923.0 KB | 304.4 KB | 67.0% | 0.1% | 315.2 KB | ★ 整块保留，**最重路由** |
| 13 | `/services/telegraph` | 923.0 KB | 231.0 KB | 75.0% | 2.5% | 243.9 KB | 组内独占 52.9 KB，无二级细分空间 |
| 14 | `/dev/controls` | 923.0 KB | 246.0 KB | 73.3% | 0.0% | 257.4 KB | ★ 整块保留 |

**预期收益最低、不建议二级细分的路由（与 issue §1.6 一致）：**
`/services/transit-materials`（304.4 KB / 67.0%）、`/map`（293.4 KB / 68.2%）、`/dev/controls`（246.0 KB）、`/admin/materials`（243.8 KB）、`/admin/transit`（224.5 KB）。
共同特征：core 冗余 ≤0.2%，说明「该路由需要」已近似覆盖 core+专属集合，再细分只会增加请求数。

**唯一需要合并的组**：`/map/navigate` 冗余 17.5%（38 KB），与 `/map` 共享度高；按 issue §1.6 直接复用 `routes/map.css`，不要单独出 `map-navigate.css`。

**阈值余量提醒（新发现）**：issue 指标 3 要求「任一路由阻塞 CSS 未 gzip ≤ 327,680 B」；本次最重的 `/services/transit-materials` 保守估计 304.4 KB = **311,706 B，仅余 4.9%**。类名匹配无法识别动态拼接，一旦漏判该路由的交互态样式，容易触线。建议把该路由列为 S3 第一优先观察项，Coverage 采集单独加一条「used 集合超集」断言。

---

## 4. 开工顺序与闸门

### 4.1 G0–G7 当前状态（只读复核）

| 闸门 | 判定 | 当前证据 | 结论 |
| --- | --- | --- | --- |
| **G0 基线可复现** | 构建产物 CSS 合计 806 KB ±5% / gzip 181,579 B ±5% | 本环境无 `node_modules`，未构建；源码合计 1,058,866 B（issue 1,058,998，差 132 B，在 ±5% 内） | **未复现**，需在可构建环境补跑 |
| **G1 h2 已生效** | `curl -w '%{http_version}'` 输出 `2` | 依赖 **#162**（原稿 07）；仓库内无 vhost 配置 | **No-Go（外部依赖）** |
| **G2 压缩口径稳定** | gzip/原文字节比 ≤0.30 | 源码口径 183,285 / 1,058,866 ≈ 0.173；构建基线按 issue 0.22 | **待 #127 确认线上口径**（源码侧已达标） |
| **G3 CSS 缓存头未降级** | 含 `max-age`/`immutable` 且无 `no-store` | [proxy.ts:4-5](file:///workspace/yct-v2-mm7as0oj/apps/web/proxy.ts#L4-L5) 静态资源正则含 `css`；[proxy.ts:16-26](file:///workspace/yct-v2-mm7as0oj/apps/web/proxy.ts#L16-L26) `no-store` 分支排除静态资源；`matcher` 排除 `_next/static` | 代码侧成立，**线上待验**（#127） |
| **G4 视觉基线就绪** | 基线截图 ≥24 | `.screenshots/` 不存在，`controls-baseline` 0 张 | **No-Go**：需先跑 `node scripts/visual-regression/capture-controls.mjs`（依赖外部 `PLAYWRIGHT_MODULE_PATH`） |
| **G5 校验脚本可递归** | `app-styles.ts` 读到 `styles/**/*.css` | [app-styles.ts:13-17](file:///workspace/yct-v2-mm7as0oj/scripts/checks/app-styles.ts#L13-L17) 仍是 `readdirSync(stylesUrl)` 顶层读取；[verify-metro-wayfinding-features.ts:1730](file:///workspace/yct-v2-mm7as0oj/scripts/checks/verify-metro-wayfinding-features.ts#L1730) 硬编码 `20-layout.css` | **No-Go**：必须先合入递归修复 + 去硬编码 |
| **G6 `!important` 前置盘点** | 121 规则 / 277 声明；12 条跨路由 100% 有归属 | 本次实测完全吻合：121/277、12 条/3,488 B、分布一致 | **Pass**（本回执即 G6 交付物） |
| **G7 字体稿已合并** | `10-base:2-40` 已删、`05-fonts.generated.css` 已存在且先于 10-base | `05-fonts.generated.css` 不存在；`10-base.css:2-40` 仍在 | **No-Go**：字体稿未落地，S2 不得启动 |

### 4.2 建议开工顺序（S0 → S1 → S2 → S3 → S4 → S5）

1. **S0 收尾（当前）**：G6 已完成；补 G0（构建基线）、G4（视觉基线）、Coverage 采集脚本 14 路由。
2. **G5 修复先行（与 S0 并行，0.5 人日）**：`app-styles.ts` 递归 + 读到 0 文件即 fail；`verify-metro-wayfinding-features.ts:1730` 改为按内容定位。**这是所有后续 Stage 的前置，否则校验静默空跑。**
3. **S1（不依赖字体稿）**：`80-controls-board.css` 整文件 → `routes/controls-board.css`；`66-map-navigation-ask.css` 并入 `routes/map-navigation.css`；验收 `/` 字节不变、`/dev/controls` 与 `/map/navigate` 下降。
4. **S2（硬依赖字体稿 + G7）**：字体稿合并后才生成 `core/00-reset.css`、`core/10-shell.css`、`core/90-compat.css`；同批修正 `10-base:45/:53/:5608` 三处 `url()`；`layout.tsx` 收敛为 5 条 import。**G7 未过不得动 `:2-40` 任何一行。**
5. **S3（收益主体）**：`routes/map.css`（含 navigate 复用）→ `routes/materials.css` → `routes/telegraph.css`，逐块独立 PR。
6. **S4**：`routes/admin.css` + `routes/transit.css` 挂 `apps/web/app/admin/layout.tsx`。
7. **S5（可选）**：273.9 KB「14 路由未命中」规则人工归类，只做删除 PR，不与搬迁混做。

### 4.3 外部依赖与串并行

- **#162（h2，原稿 07）**：G1 硬前置。h1 下 CSS 请求从 1 提到 2–3 会放大队头阻塞，未上线前只能停在 S0。
- **#127（proxy 缓存 + nginx gzip，原稿 01）**：G2/G3 硬前置；决定 806 KB / 181,579 B 基线是否稳定。
- **字体稿**：只阻塞 S2（G7），S1 可先行；本稿在 S2 前不改 `10-base.css:2-40`。
- **不建议并行**：`50-materials` / `60-pages` / `90-compat` 三者级联相关，S2 与 S3 串行；`map` 与 `map-navigation` 因共用组，必须同一批次验收。

### 4.4 第一阶段派活建议（3 条可独立开工的线）

| 线 | 内容 | 前置 | 产出 |
| --- | --- | --- | --- |
| A（最高优先） | G5：脚本递归 + 去硬编码；补「读到 0 文件即 fail」 | 无 | 独立 PR，0.5 人日 |
| B | S0 构建基线 + 视觉基线重采 + 14 路由 Coverage 脚本 | 可构建环境 + Playwright 注入 | 基线 JSON + 截图，1–1.5 人日 |
| C | S1：80 整文件迁移 + 66 并入 map-navigation | A 合入；不依赖字体稿 | 独立 PR + 视觉核对，0.5–1 人日 |

---

## 5. 待确认事项

1. **编号映射**：父任务称依赖 `#127`、`#162`，仓库与 issue 正文使用「01 / 07」稿件编号，未找到 GitHub issue 引用。本回执按 **#127 ≈ 01（proxy/压缩）、#162 ≈ 07（h2 vhost）** 处理，请确认后再写进 PR 描述。
2. **132 B 笔误**：`20-layout.css` 应以实测 142,761 B 为准，S0 记录同步更正；其余文件无需改。
3. **G6 口径是否放宽**：若坚持「12 条 100% core」，则 #3/#9/#10 不搬；若要下沉，需先改 G6 判定并在 S3 复跑。
4. **元素级规则计数**：issue 49 条 / 13.1 KB 与本次 194 条 / 23.0 KB 的差异属统计边界，建议在 S0 记录里写清「`@media` 内元素规则单列」，避免后续对不上账。

---

### 附：本次只读盘点产物

- 主回执：本文件
- 121 条 `!important` 逐条清单：[CSS_ROUTE_SPLIT_IMPORTANT_INVENTORY.csv](CSS_ROUTE_SPLIT_IMPORTANT_INVENTORY.csv)
- 未改动任何 CSS / TSX / 脚本；工作区仅新增以上 2 个文件，未 commit、未 push、未建分支。
