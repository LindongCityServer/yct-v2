# [perf] 按路由拆分 11 个全局 CSS，首屏只交付 core 层

- 仓库：`yct-v2`
- 严重级别：**高**（影响全站首屏渲染阻塞与 LCP；影响面覆盖 41 个页面路由）
- 改动层：**应用层**（`apps/web/app/layout.tsx`、`apps/web/app/styles/*`、部分校验脚本）
- 前置 issue：`http2-enablement-on-nginx.md`（拆分会把 CSS 请求数从 1 提到 2–3，h1 下收益会被连接数上限吃掉）
- 状态：草稿（未建分支、未改代码、未提交 issue）

---

## 1. 现状与实测证据

### 1.1 口径校准（先纠正两个数字）

| 原始描述 | 仓库实测 | 结论 |
| --- | --- | --- |
| 10 个全局 CSS | `layout.tsx:24-34` 实际 **11 个** `import`，另加 `:2` 的 `@yct/design-tokens/tokens.css`（8,939 B） | issue 正文按 **11 个 + tokens** 写 |
| 共 806KB | 源文件原始字节 **1,058,998 B（1,034 KB）**；本地去注释/压缩估算 **833 KB**；gzip 合计 **184,102 B（180 KB）** | 806KB 与「生产压缩后」同口径，合理；正文用「806KB（生产压缩后）／1,034KB（源）／180KB（gzip）」三者并列，避免争议 |

### 1.2 逐个文件体积与阻塞属性

| 文件 | 源字节 | 压缩估算 | gzip | 规则数（近似） | `!important` |
| --- | --- | --- | --- | --- | --- |
| `10-base.css` | 145,723 | 116,403 | 26,683 | 770 | 26 |
| `20-layout.css` | 142,893 | 107,867 | 26,125 | 767 | 3 |
| `30-components.css` | 124,086 | 101,571 | 18,835 | 854 | 112 |
| `40-admin.css` | 127,250 | 107,786 | 16,710 | 796 | 0 |
| `50-materials.css` | 154,207 | 120,987 | 25,042 | 882 | 6 |
| `60-pages.css` | 137,385 | 106,927 | 25,309 | 746 | 14 |
| `65-map-navigation.css` | 45,289 | 34,768 | 7,699 | 214 | 9 |
| `66-map-navigation-ask.css` | 9,138 | 4,810 | 2,946 | 36 | 0 |
| `70-data.css` | 59,558 | 46,192 | 12,066 | 285 | 98 |
| `80-controls-board.css` | 19,814 | 14,483 | 4,635 | 125 | 2 |
| `90-compat-standard.css` | 93,655 | 71,452 | 18,052 | 564 | 7 |
| **合计** | **1,058,998** | **833,246** | **184,102** | **5,745** | **277** |

- 阻塞属性：11 个都是根布局级全局 CSS（[layout.tsx](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/layout.tsx#L24-L34)），由 Next 合并进布局级 CSS chunk，浏览器以 `<link rel="stylesheet">` 同步阻塞首屏渲染。
- 无内联兜底：`next.config.mjs` 未启用 `experimental.inlineCss` / `optimizeCss`，因此**不存在**关键 CSS 内联这一层缓冲。
- 每次请求都全量下发：根布局 [layout.tsx:37](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/layout.tsx#L37) `export const dynamic = 'force-dynamic'`，页面 HTML 每次服务端渲染，CSS chunk 引用固定为全量。

### 1.3 跨域混装（关键反证：文件边界 ≠ 路由边界）

以「类名出现次数」为近似口径统计各文件内的领域分布：

| 文件 | 主要领域分布 | 说明 |
| --- | --- | --- |
| `10-base.css` | `.map-*` 出现 563 次、`.hero*` 87 次、`.material*` 66 次、`.topbar*` 54 次 | 「base」里混入大量地图与物料样式 |
| `20-layout.css` | `.metro-*` 301 次、`.map-*` 272 次、`.material*` 184 次 | 「layout」里混入地铁导视与物料 |
| `30-components.css` | `.telegraph-*` 607 次、`.admin-*` 329 次 | 「components」主体是电报页与后台 |
| `40-admin.css` | admin 专属 41KB，但仍含 cross-route 25KB | 后台文件里只有约 1/3 是真后台专属 |
| `50-materials.css` | cross-route 79KB / admin 9KB | 绝大部分被多路由共用，不能整文件下沉 |
| `90-compat-standard.css` | cross-route 48KB，467 个选择器 | 兼容层被所有路由需要 |

### 1.4 可达性实测（拆分收益上限）

方法：以 `app/page.tsx` 等 14 条代表路由为入口，沿相对 import 解析模块图，收集可达模块中出现的类名字符串；某条 CSS 规则的全部类名都出现在某路由的可达集合中，即记为「该路由需要」。合计规则文本 918 KB。

| 代表性路由 | 当前需要（规则文本） | 占全量 |
| --- | --- | --- |
| `/`（首页） | 200 KB | 21.7% |
| `/services` | 186 KB | 20.3% |
| `/map` | 306 KB | 33.3% |
| `/map/navigate` | 192 KB | 20.9% |
| `/ask` | 184 KB | 20.1% |
| `/travel` | 190 KB | 20.7% |
| `/admin` | 190 KB | 20.7% |
| `/admin/transit` | 229 KB | 24.9% |
| `/services/transit-materials` | 315 KB | 34.3% |
| `/services/telegraph` | 238 KB | 25.9% |
| `/dev/controls` | 257 KB | 28.0% |

**结论：最重的路由也只用到约 1/3，首页只用到约 1/5。** 按规则桶聚合：

| 桶 | 规则数 | 规则文本 | 处置建议 |
| --- | --- | --- | --- |
| 被 ≥9 条路由需要 | 885 | 171 KB | core 层（常驻） |
| 被 5–8 条路由需要 | 31 | 5.8 KB | core 层 |
| 被 2–4 条路由需要 | 585 | 97 KB | 按「共享集团」下沉，或暂留 core |
| 仅 1 条路由需要 | 2,243 | 345 KB | 完全可按路由切分 |
| 无类名（元素级/`@media` 内元素规则） | 49 | 13.1 KB | core 层 |
| 14 条采样路由都未命中 | 1,952 | 286 KB | 死样式候选或动态类名误判，需人工确认 |

按路由组统计「组独占」：map 129 KB、materials 126 KB、telegraph 53 KB、admin 47 KB、controls 25 KB、travel 4.6 KB。

> 方法局限必须先声明：类名字符串匹配无法识别 `className={\`x-${state}\`}` 这类动态拼接，也无法覆盖本次未采样的 27 条路由。因此**所有数字只用于估算与排序，不能直接作为删除依据**；下文第 5 节用「取并集 + Coverage 交叉」的方式来补偿。

## 2. 根因（文件/函数）

1. **[layout.tsx:24-34](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/layout.tsx#L24-L34) 的导入方式**：11 个全局样式全部挂在根布局，等于宣告「所有路由共享同一份全量样式表」。这是唯一的结构性根因。
2. **文件命名表达的是级联顺序，不是作用域**：`10-`…`90-` 的前缀只保证「谁压谁」，来自 [PHASE3_CSS_SPLIT_PLAN.md](file:///workspace/yct-v2-ncf4b0x0/docs/PHASE3_CSS_SPLIT_PLAN.md#L140-L141) 记录的顺序保持拆分（一次「原地切块」，而非按功能重组）。因此 [UI_COMPONENTIZATION_PLAN.md:122](file:///workspace/yct-v2-ncf4b0x0/docs/UI_COMPONENTIZATION_PLAN.md#L122) 的退出标准只承诺了「视觉零回归」，没有承诺「按需加载」。
3. **兼容层被设计成全局收口**：[90-compat-standard.css](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles/90-compat-standard.css) 承载 467 个选择器（含 iOS 16.7 安全区、LQIP、媒体查询收口），必须排在最后。它与其它文件的同名选择器只有 9 个（2%），说明兼容层主要靠**不同选择器 + 更高特异性**覆盖，这一点决定了拆分后它可以留在 core，但必须靠视觉回归兜底（见第 9 节）。
4. **没有按需加载的落点**：目前只有 [app/admin/layout.tsx](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/admin/layout.tsx) 与 [app/services/faq/layout.tsx](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/services/faq/layout.tsx) 两个嵌套布局，`map`/`services`/`travel` 等分组还没有可挂载路由级 CSS 的布局节点。
5. **样式债务未清理**：277 个 `!important`（`30-components` 112、`70-data` 98 为主）与 286 KB「采样路由未命中」规则，是拆分时最大的两个不确定源。

## 3. 拆分边界与加载策略

### 3.1 目标结构

```
packages/design-tokens/src/tokens.css        # 不动，仍是唯一 token 源
apps/web/app/styles/
  core/00-reset.css          # @font-face、reset、html/body、基础排版、原生控件（来自 10-base）
  core/10-shell.css          # 顶栏/底栏/页面骨架/安全区/弹窗/Toast/焦点环（来自 20-layout 的 shell 部分 + 30-components 的通用部分）
  core/90-compat.css         # 兼容收口层，保持「最后」语义（来自 90-compat-standard）
  routes/admin.css           # 40-admin 的 admin 专属 41KB + 50-materials 中 admin 独占 9KB
  routes/transit.css         # admin/transit 专属（35KB 独占）与 admin 后台交通域
  routes/materials.css       # transit-materials / road-materials / 后台物料工作台（组独占 126KB）
  routes/map.css             # map 页面与地图悬浮件（组独占 129KB）
  routes/map-navigation.css  # 65 + 66（navigate 独占 33KB + 共享部分）
  routes/pages.css           # services / travel / search / account 的页面级样式
  routes/telegraph.css       # 30-components 的 telegraph 部分 + 70-data + 60-pages 相关段（组独占 53KB）
  routes/controls-board.css  # 80-controls-board，仅 /dev/controls（25KB 独占）
```

### 3.2 加载策略（三层，按优先级）

1. **首选：由领域入口组件 import 全局 CSS。** App Router 允许在 `app/` 下的**任意组件或布局**中 import 全局 CSS，Next 会按模块可达性把它并入该路由的 CSS bundle。这样「组件在哪用，样式跟到哪」，无需为每个分组新建布局，也和上面第 1.4 节的可达性口径天然一致。
2. **次选：路由分组布局 import。** 适合整组共用（如 `app/admin/layout.tsx` 引 `routes/admin.css`，`app/map/layout.tsx` 引 `routes/map.css`）。需要新增 `app/map/layout.tsx`、`app/services/layout.tsx`、`app/travel/layout.tsx`。
3. **禁止：CSS `@import`。** [PHASE3_CSS_SPLIT_PLAN.md](file:///workspace/yct-v2-ncf4b0x0/docs/PHASE3_CSS_SPLIT_PLAN.md) 已记录：`@import` 必须位于所有规则之前，与现有 `@font-face` 冲突，且会串行化下载。

**顺序保证**：同一次 import 序列内部顺序稳定；**跨 chunk 顺序不保证**。因此必须遵守：
- 所有「靠顺序覆盖别人」的规则留在 `core/`（尤其 `90-compat` 与 277 个 `!important` 中的跨域部分）；
- 同一路由 chunk 内部按「reset → shell → 领域 → compat 若下沉」的固定次序书写；
- 每个 stage 合并前用第 6 节的构建产物核对真实拼接顺序。

### 3.3 与 90-compat 的冲突处理（本 issue 最大的技术决策）

`core/90-compat.css` 在文档流里先于路由 chunk 到达，理论上会被路由 chunk 中同特异性的规则反压。实测同名选择器只有 9 个（2%），风险主要在「不同选择器、相同特异性」的隐式覆盖。

三档方案，按成本递增：

- **方案 A（默认，S2 采用）**：compat 留在 core，靠现有特异性 + 视觉回归验证。若 P95 差异 ≤1%，直接通过。
- **方案 B（S2 失败时）**：把 compat 中「确实需要压过路由层」的少量规则复制到对应路由 chunk 末尾，并加注释标明来源。代价是少量重复字节。
- **方案 C（长期，S5 可选）**：引入 CSS Cascade Layers，在 core 顶部声明 `@layer tokens, base, shell, routes, compat;`。这是唯一能「与加载顺序解耦」的正解，但需要给 1,034 KB 规则加层包裹，属于独立大改，不应与本 issue 混做。

## 4. 首屏与非首屏的判定

`首屏` 的判定必须同时满足以下 4 类证据，取**并集**（宁可多留，不可漏判）：

1. **路由可达（静态证据）**：规则的全部类名出现在当前路由可达模块中 → 归入该路由 chunk。用于给出初始归属。
2. **运行时覆盖率（动态证据）**：Chrome DevTools Protocol 的 CSS Coverage，逐路由采集 used/unused 字节。
   - 阈值：首屏 used/unused 比例中，**unused ≤ 15%**；
   - 任何「首屏 used 但被判定为非首屏」的规则必须回收到首屏 chunk。
3. **视口与交互时点（体验证据）**：首屏 = 视口高度 + 24px 安全区。只在「滚动后 / 打开浮层 / 切换 tab」出现的样式（`.navigation-ask-*`、`.modal-*`、`.toast-*`、后台抽屉/工作台）算**非首屏**。
   - 但注意：这些浮层若在首屏内一次点击就出现，必须与该页放在**同一 chunk**，不允许再拆成懒加载 CSS，否则会出现「点开一瞬间无样式」的闪烁。
4. **构建产物核对**：`next build` 后对比 `.next/static/css/*.css` 的实际 chunk 归属与体积，确认没有把某个业务域 CSS 打进所有路由。

**明确反对**按类名前缀切分（如「`.admin-*` 全进 admin.css」）：第 1.3 节已证明 `40-admin.css` 里有 25 KB 是 cross-route，`10-base.css` 里有 563 次 `.map-*` 引用，前缀切分会直接造成视觉回归。

## 5. 具体改动范围

### 5.1 必改文件

| 文件 | 改动 |
| --- | --- |
| [apps/web/app/layout.tsx:24-34](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/layout.tsx#L24-L34) | 缩减为 tokens + `core/00-reset` + `core/10-shell` + `core/90-compat` |
| [apps/web/app/styles/](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles) 下 11 个文件 | 按 3.1 迁移规则到 `core/` 与 `routes/`；原文件删除或保留为说明桩（参照 `app/globals.css` 现状） |
| [apps/web/app/admin/layout.tsx](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/admin/layout.tsx) | import `routes/admin.css`、`routes/transit.css` |
| 新增 `apps/web/app/map/layout.tsx`、`apps/web/app/services/layout.tsx`、`apps/web/app/travel/layout.tsx` | import 各自 chunk（若采用 3.2 策略 2） |
| `apps/web/app/map/navigate/page.tsx` 或 `components/map-navigation-stage.tsx` | import `routes/map-navigation.css`（策略 1 落点） |

### 5.2 必须先改的校验脚本（否则静默失效，风险高）

| 文件 | 现状 | 必须的改动 |
| --- | --- | --- |
| [scripts/checks/app-styles.ts:10-18](file:///workspace/yct-v2-ncf4b0x0/scripts/checks/app-styles.ts#L10-L18) | `readdirSync(stylesUrl)` **非递归**，只读 `styles/*.css` 顶层 | 改为递归遍历 `styles/**/*.css`，否则移入子目录后所有基于该类名的断言全部空跑（该文件注释已明确警告这一点） |
| [scripts/checks/verify-metro-wayfinding-features.ts:1730](file:///workspace/yct-v2-ncf4b0x0/scripts/checks/verify-metro-wayfinding-features.ts#L1730) | 硬编码 `app/styles/20-layout.css` | 改为按内容定位或跟随新路径 |
| [scripts/ui-plan.mjs:23-25](file:///workspace/yct-v2-ncf4b0x0/scripts/ui-plan.mjs#L23-L25) | `globals` + `stylesDir`，`walkFiles` 已递归 | 无需改路径；确认 `:350` 的 `splitCssFiles >= 6` 仍成立（拆后文件更多，只会更满足） |
| [scripts/ui-breakpoints.mjs:17](file:///workspace/yct-v2-ncf4b0x0/scripts/ui-breakpoints.mjs#L17) | `globSync('apps/web/app/**/*.css')` 已递归 | 无需改 |
| [scripts/codemods/split-globals-css.mjs](file:///workspace/yct-v2-ncf4b0x0/scripts/codemods/split-globals-css.mjs#L100-L131) | 硬编码 9 个文件名 | 属历史一次性脚本，加「已失效，勿重跑」的头部注释即可，不要复用 |

### 5.3 不在本 issue 范围

- 不改设计 token（`packages/design-tokens`）。
- 不做 CSS-in-JS / CSS Modules 迁移（全仓当前 0 个 `*.module.css`）。
- 不做视觉改版；不改任何组件 DOM 结构。

## 6. 实施步骤（每个 Stage 独立 PR，可独立回滚）

**S0 基线采集（必做，先于任何搬迁）**

1. `pnpm install`（仓库约定 Node ≥22.5、pnpm 11.7.0）。
2. 构建并记录产物：`pnpm --filter @yct/web build`，统计 `.next/static/css/*.css` 的文件数、单文件字节、gzip 字节 —— 用于核对「当前是否为 1 个约 806KB 的阻塞样式表」这一前提。
3. 采集视觉基线：`node scripts/visual-regression/capture-controls.mjs`（默认 `.screenshots/controls-baseline`）。注意：`.screenshots/` 在 [.gitignore:10](file:///workspace/yct-v2-ncf4b0x0/.gitignore#L10) 内且仓库中不存在，历史 24 张基线需重新采集。
4. 采集逐路由 CSS Coverage（14 条路由 × 亮/暗 × mobile/tablet/desktop），落盘为 JSON，作为 S1–S5 的对比基准。

**S1 无风险样本（工具链验证，约 25% 收益，零selector 搬迁）**

5. 只做整文件迁移：`80-controls-board.css` → `routes/controls-board.css`（25 KB 独占，仅 `/dev/controls`）；`66-map-navigation-ask.css` → 并入 `routes/map-navigation.css`。
6. 同步修 5.2 中的 `app-styles.ts` 递归读取。
7. 验收：`/` 与 `/map` 的 CSS 字节不变；`/dev/controls` 与 `/map/navigate` 的阻塞 CSS 减少；视觉 diff P95 ≤1%。

**S2 core 层定型（最大的一步，含 compat 决策）**

8. 建立 `core/00-reset.css`、`core/10-shell.css`、`core/90-compat.css`，按第 1.4 节的「≥9 路由共享」桶 + 元素级规则迁移；`core/` 目标 ≤ 280 KB（源）。
9. 采用 3.3 方案 A 验证 compat；若 P95 >1%，改方案 B。
10. `layout.tsx` 只留 4 个 import。

**S3 领域块下沉（收益主体）**

11. 依次迁移 `routes/map.css`（129 KB 独占）、`routes/materials.css`（126 KB）、`routes/telegraph.css`（53 KB），每块单独 PR + 单独视觉验收。
12. 每块迁完立刻复跑 Coverage，确认「该路由 used 未下降、其它路由 unused 上升」。

**S4 后台子树**

13. `40-admin.css` 的 41 KB admin 专属 + `50-materials` 的 9 KB admin 独占 → `routes/admin.css`，挂到 `app/admin/layout.tsx`；`admin/transit` 的 35 KB 独占 → `routes/transit.css`。

**S5 收尾（可选，独立评估）**

14. 286 KB「采样路由未命中」规则：先按 `ui:controls:check` 与 Coverage 双向确认，确认无引用的进入删除 PR（不与搬迁混做）。
15. 可选：启用 `experimental.inlineCss` 把 core 内联进首屏 HTML，进一步省掉 1 个 RTT；需单独压测 HTML 体积膨胀。

## 7. 量化验收指标

| # | 指标 | 基线 | 目标 | 测量方式 |
| --- | --- | --- | --- | --- |
| 1 | 首页首屏阻塞 CSS（压缩后） | 806 KB | **≤ 250 KB**（降幅 ≥69%） | 构建产物 + Coverage |
| 2 | 首页首屏阻塞 CSS（gzip） | 180 KB | **≤ 60 KB** | `curl --compressed` 计字节 |
| 3 | 任一路由阻塞 CSS 上限 | 806 KB | **≤ 320 KB** | 14 条路由矩阵 |
| 4 | 首页 CSS 请求数 | 1 | **≤ 2**（core + home） | DevTools Network |
| 5 | 全站 CSS 请求数上限 | 1 | **≤ 3**（进入某路由后累计） | 同上 |
| 6 | 首屏未使用 CSS 比例 | 未测（预计 >70%） | **≤ 15%** | CDP CSS Coverage |
| 7 | 视觉回归 | — | P95 差异 **≤1%**、单张最大 ≤1%（沿用 Phase 3 的 0.864% 记录） | `compare-controls.mjs` |
| 8 | 样式总量（防重复膨胀） | 1,034 KB 源 | **≤ 1,050 KB 源**（拆分会带来少量重复，需设上限） | 各 chunk 求和 |
| 9 | `!important` 总数 | 277 | **不新增**（≤277） | 逐文件正则计数 |
| 10 | CI 门禁 | 全绿 | 全绿 | `typecheck`、`ui:controls:check`、`portal:tokens:check`、`ui:breakpoints:check`、`ui:plan:check`（[ci.yml](file:///workspace/yct-v2-ncf4b0x0/.github/workflows/ci.yml#L27-L56)） |
| 11 | 死样式归类 | 286 KB 未归类 | **100% 有结论**（保留或删除，不含「未知」） | S5 清单 |

## 8. 回归验证方式

1. **视觉回归（像素级）**：沿用仓库既有设施 `scripts/visual-regression/capture-controls.mjs` + `compare-controls.mjs`（pngjs + pixelmatch，默认 1% 噪声阈值，Phase 3 实测重复截图噪声 0.75%）。本 issue 需把采集矩阵从单一 `/dev/controls` 扩展到 8 条代表路由（`/`、`/services`、`/map`、`/map/navigate`、`/ask`、`/travel`、`/admin/materials`、`/dev/controls`）× 亮/暗 × mobile/tablet/desktop。
2. **CSS 覆盖率回归（字节级）**：每个 Stage 后用 CDP `CSS.startRuleUsageTracking` 对比 used 规则集合，断言「used 集合是上一阶段的超集」——任何 used 规则丢失都视为回归，即使截图看不出来（例如 hover/focus 态）。
3. **静态断言**：
   - `pnpm typecheck`；
   - `pnpm ui:controls:check`（依赖 `scripts/checks/app-styles.ts` 的递归修复）；
   - `pnpm ui:breakpoints:check`（`@media` 断点必须仍登记在 `breakpoints.json`，搬文件不会改变数值，但新增文件必须被 glob 到）；
   - `pnpm ui:plan:check`（债务只降不升；`splitCssFiles >= 6` 仍成立）。
4. **SSR/HTML 断言**：`curl -s https://<preview>/ | grep -o 'rel="stylesheet"' | wc -l`，首屏 HTML 的样式表数量与预期一致；`view-source` 确认顺序为 tokens → core → 当前 chunk；未 hydrate 状态下截图应完全正常（证明不是靠 JS 补样式）。
5. **BasePath 双构建断言**：分别用 `NEXT_PUBLIC_YCT_BASE_PATH=''` 与 `'/v2'` 构建，抓取 HTML 中 `<link href>` 与 CSS 内 `url()` 解析结果，确认无 404（见第 9 节）。
6. **逐路由冒烟**：41 条路由（`find apps/web/app -name page.tsx | wc -l` = 41）全部访问一次，断言无 4xx/5xx、无 console 报错、无「无样式」白屏帧。

## 9. 与 BasePath、SSR 的关系

### 9.1 BasePath

- 现状：`next.config.mjs` 用 `assetPrefix: normalizedBasePath`，即 `assetPrefix` 与 `basePath` 同源（[next.config.mjs:32](file:///workspace/yct-v2-ncf4b0x0/apps/web/next.config.mjs#L32) 与 `env` 注入）；`appPath()` 在 [app-paths.ts](file:///workspace/yct-v2-ncf4b0x0/apps/web/lib/app-paths.ts) 处理页面路径。**Next 生成的 CSS chunk URL 会自动带 basePath，拆分不需要手改任何 URL。**
- 但 CSS 内的 `url()` 不参与 basePath 改写，共 10 处，分两类：
  - **绝对路径 5 处**：`/fonts/telegraph/*`、`/fonts/chill-jinshu-song-wide-bold.otf`（[10-base.css:28](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles/10-base.css#L28)、[:36](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles/10-base.css#L36)、[:45](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles/10-base.css#L45)）、`/telegraph/telegraph-building.webp`（[70-data.css:687](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles/70-data.css#L687)、[:828](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles/70-data.css#L828)）。线上为根路径部署（runbook「BasePath 根路径时为空」），当前无影响；**若将来回到 `/v2` 部署，这 5 处会 404**。拆分是顺手修掉它的最佳时机（改成相对路径或与 `appPath` 对齐的写法）。
  - **相对路径 5 处**：`url('../fonts/harmonyos-sans/*')`、`url('../fonts/material-symbols/*')`、`url('../fonts/noto-sans-mongolian/*')`（[10-base.css:4](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles/10-base.css#L4)、[:12](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles/10-base.css#L12)、[:20](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles/10-base.css#L20)、[:53](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles/10-base.css#L53)、[:5608](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/styles/10-base.css#L5608)）。**这类路径依赖文件所在目录深度**：`styles/10-base.css` 移动到 `styles/core/00-reset.css` 后，`../fonts/` 会从 `app/fonts/` 变成 `styles/fonts/`，字体直接 404。这是拆分最容易踩的坑，必须在 S2 的 PR 里同批修正并保留 `@font-face` 的 `font-display` 语义。

### 9.2 SSR

- 根布局是异步组件 + `dynamic = 'force-dynamic'`（[layout.tsx:37](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/layout.tsx#L37)），HTML 每次服务端渲染，因此「首屏只含 core + 当前 chunk」这件事是由服务端 HTML 决定的，不依赖客户端 JS；这也意味着**不能被客户端懒加载样式兜底**，否则 SSR 首帧会闪。
- 拆分后在 SSR 侧检查点：根布局的 `<head>` 只出现 core 层样式表；进入 `/admin/*` 时 HTML 额外出现 admin/transit chunk；进入 `/map` 时额外出现 map chunk。用 `curl` 判断即可，不需要浏览器。
- 现有根布局挂了 12 个 bridge 组件（`AnalyticsBridge`、`EmbeddedAuthBridge`、`PwaBridge` 等，[layout.tsx:104-115](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/layout.tsx#L104-L115)），它们属于 shell 语义，样式必须留在 core，不能随业务 chunk 下沉。

## 10. 风险与回滚

| # | 风险 | 级别 | 触发信号 | 缓解 | 回滚 |
| --- | --- | --- | --- | --- | --- |
| 1 | 跨 chunk 级联顺序改变，局部样式被反压 | **阻断** | 视觉 diff >1%；Coverage 出现 used 规则丢失 | 顺序敏感的规则（compat、跨域 `!important`）全部留 core；每 Stage 单独验收 | revert 该 Stage 的 PR（只涉及 import 与文件移动，无数据面） |
| 2 | 相对字体路径断裂 | **高** | 字体回退成系统字体；Network 出现 404 `*.ttf/.woff2` | S2 同批修正 5 处相对路径；BasePath 双构建断言 | 同上 |
| 3 | 动态类名漏判把「实际需要」判成非首屏 | **高** | 某交互态（hover/focus/空态/错误态）无样式 | 用 Coverage used 集合做超集校验，而不是只信类名字符串 | 把该规则回收进 core 或对应 chunk |
| 4 | 校验脚本硬编码路径静默失效（断言空跑也算通过） | **高** | CI 绿但截图明显异常 | 5.2 的脚本先改；`app-styles.ts` 加「读到 0 个文件即 fail」的保护 | 单独 revert 脚本改动 |
| 5 | 兼容层被路由层反压（iOS 安全区、LQIP、媒体收口） | **高** | iOS 16.7 顶/底栏压住指示条；LQIP 闪烁 | 3.3 方案 A→B；专项 iOS 实机抽查 | 回退 S2，compat 回 root layout 最后一位 |
| 6 | CSS 总量因重复而膨胀 | 中 | 指标 #8 超 1,050 KB | 复用的 compat 片段集中放 core，不复制 | 删除重复块 |
| 7 | 拆出过多请求，在 HTTP/1.1 下变慢 | 中 | 首屏 `Load` 变慢、瀑布图排队 | 依赖 HTTP/2 issue 先行；首页请求数硬上限 2 | 合并 chunk |
| 8 | 死样式清理误删 | 中 | 低流量页面（`/offline`、`/s/[code]`、`/operations/[id]`）异常 | 只在 S5 做，且以 41 路由全量冒烟 + Coverage 双向确认 | 单独 revert 删除 PR |

**总回滚**：所有 Stage 都是「文件移动 + import 变更」，不涉及数据迁移、不改 API、不改数据库。回滚 = revert 对应 PR + `pnpm build`；无灰度期残留状态。

## 11. 依赖与顺序

1. **前置**：`http2-enablement-on-nginx.md`（先开 h2，再增加 CSS 请求数）。
2. **前置**：S0 基线（构建产物核对 + 24 张视觉基线 + 逐路由 Coverage）。当前仓库无 `.screenshots` 基线，必须先采集，否则第 7 节指标 #7 无法判定。
3. **内部顺序**：S0 → S1 → S2 → S3 → S4 → S5。S1 必须在前，因为它是「工具链是否可用」的探针（脚本递归、视觉对比、Coverage 采集都在 S1 一次性打通）。
4. **与 BasePath 迁移的关系**：解耦，但建议先确认线上 `basePath` 为空（runbook 表格）；若同期做 `/v2`→根路径迁移，CSS 拆分的 PR 需要 rebase，避免同一批 import 冲突。
5. **不建议并行**：`50-materials` / `60-pages` / `90-compat` 的搬迁（S2、S3）彼此有级联关系，串行做。

## 12. 工作量估算

| 阶段 | 内容 | 人力 |
| --- | --- | --- |
| S0 | 构建核对 + 视觉基线重采 + Coverage 采集脚本扩展（8 路由 × 2 主题 × 3 断点） | 1–1.5 人日 |
| S1 | 两个整文件迁移 + `app-styles.ts` 递归修复 + 验收 | 0.5–1 人日 |
| S2 | core 三层定型（含 compat 决策与 5 处字体相对路径修正） | 1.5–2.5 人日 |
| S3 | map / materials / telegraph 三块下沉（每块一次独立验收） | 3–5 人日 |
| S4 | admin + transit 子树下沉 | 0.5–1 人日 |
| S5 | 286 KB 未命中规则归类 + 可选 `inlineCss` 评估 | 2–3 人日 |
| **合计** | | **8.5–14 人日** |

> 估算基于：11 个源文件、5,745 条规则、14 条采样路由、41 条真实路由；不含视觉改版与设计 token 调整。评审与 CI 等待时间未计入。
