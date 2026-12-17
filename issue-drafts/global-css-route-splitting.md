# [perf] 按路由拆分 11 个全局 CSS，首屏只交付 core 层

- 仓库：`yct-v2`
- 严重级别：**高**（影响全站首屏渲染阻塞与 LCP；覆盖 41 个页面路由）
- 改动层：**应用层**（`apps/web/app/layout.tsx`、`apps/web/app/styles/*`、部分校验脚本）
- 关联稿件：**01**（`apps/web/proxy.ts` 缓存判定 + nginx gzip/brotli）、**07**（h2 vhost）、**字体稿**（`10-base.css:2-40` 的 `@font-face` 与 `05-fonts.generated.css`）
- 状态：草稿 v3（已按质量与发布评审两轮修订；未建分支、未改代码、未提交 issue）

---

## 0. 跨稿所有权与 Go/No-Go 闸门

拆分本身只动样式归属，但**验收口径依赖另外三稿**，故先固定所有权，避免「拆分做完却无法判定」：

| 事项 | Owner | 本稿是否可代做 |
| --- | --- | --- |
| `apps/web/proxy.ts` 对静态资源与 CSS 的 `Cache-Control` 判定 | **01** | 否 |
| nginx gzip / brotli 压缩开关与压缩级别（当前压缩由 Next 默认 `compress` 提供，01 负责显式化并在反代层统一） | **01** | 否 |
| h2 vhost（`listen 443 … http2`） | **07** | 否 |
| `apps/web/app/styles/10-base.css:2-40` 的 5 个 `@font-face`（HarmonyOS ×3、Telegraph ×2）及其中 `:4`、`:12`、`:20` 三处相对 `url()` | **字体稿** | **否**：本稿不改这些行，也不重复修这几处 url() |
| 新增 `apps/web/app/styles/05-fonts.generated.css`（字体子集生成物）与 `layout.tsx` 中「字体 CSS 先于 10-base」的 import 顺序 | **字体稿** | 否 |

### 0.1 `10-base.css` 的先后顺序（字体稿与 CSS 稿的切分）

- 字体稿的动作：删除 `apps/web/app/styles/10-base.css:2-40` 的整文件 `@font-face`，由生成物 `05-fonts.generated.css` 承担；该生成物必须在 `10-base.css` **之前**引入（字体稿的 `layout.tsx:24` 改动）。字体稿明确保留 Chill `:42-49`、Material Symbols `:51-57`、Noto Sans Mongolian `:5606-5612` 不动。
- 本稿的动作：S2 只从「**字体稿合并之后**的 10-base」生成 `core/00-reset.css`。若本稿先于字体稿执行，会出现两种错误：① 把已删除的整文件 `@font-face` 复活到 `core/00-reset.css`；② `core/00-reset.css` 取代 10-base 后，字体稿「在 10-base 前引入」的锚点消失，生成物顺序失配。
- 因此：**字体稿是 S2 的硬前置**（闸门 G7），本稿在 S2 之前不得改动 `:2-40` 任何一行，也不得改 `:4/:12/:20` 的 `url()`。
- 本稿仍自留的字体职责只有 3 处（不在 `:2-40` 内）：`:45` Chill 的绝对路径、`:53` Material Symbols 的相对路径、`:5608` Mongolian 的相对路径；换目录时必须同步修正。
- 校验时机：字体相关断言（字体 404、`font-display` 语义、woff2 是否被正确引用）**等字体稿合并后再跑一次**，本稿不重复验收字体体积。

### Go/No-Go 闸门（按顺序判定，任一 No-Go 即停止，不进入下一 Stage）

| 闸门 | 判定命令（生产或等价预览环境） | Pass 条件 | No-Go 时的动作 | Owner |
| --- | --- | --- | --- | --- |
| **G0 基线可复现** | 构建后抓首页 HTML 的 CSS URL 列表，逐个量未 gzip 与 gzip 字节 | 未 gzip 合计 806 KB ±5%；gzip 合计 181,579 B ±5% | 停止：说明构建与实测环境不一致，先对齐环境再谈拆分 | 本稿 |
| **G1 h2 已生效** | `curl -s -o /dev/null -w '%{http_version}' https://<host>/` | 输出 `2` | 先做 07；h1 下增加 CSS 请求数会放大队头阻塞 | **07** |
| **G2 压缩口径稳定** | `curl -s -H 'Accept-Encoding: gzip' -o /dev/null -w '%{size_download}' <css>` 与 `curl -s --compressed <css> \| wc -c` 的比值 | 比值 ≤ 0.30（当前实测 181,579 / 约 825,000 ≈ 0.22，已达标） | 若某 chunk 比值 > 0.30（未压缩），交 **01** 在 nginx 侧显式开启并统一，本稿不自行改压缩 | **01** |
| **G3 CSS 缓存头未被 middleware 降级** | `curl -sI <css> \| grep -i cache-control` | 含 `immutable` 或 `max-age` 且**不含** `no-store` | 先做 01：`apps/web/proxy.ts:16-26` 的 `no-store` 只应作用于非静态请求 | **01** |
| **G4 视觉基线就绪** | `ls .screenshots/controls-baseline/*.png \| wc -l` | ≥ 24 | 先跑 `node scripts/visual-regression/capture-controls.mjs` | 本稿 |
| **G5 校验脚本修复已合入** | `pnpm ui:controls:check` 在样式移入子目录后仍能读到全部规则 | 检查脚本递归读取 `styles/**/*.css` | 先合入 `scripts/checks/app-styles.ts` 的递归修复 PR | 本稿 |
| **G6 `!important` 前置盘点** | 统计含 `!important` 的规则，标出被 ≥2 条采样路由命中的「跨路由 `!important`」 | 12 条跨路由 `!important` 规则（3,488 B）100% 归入 core；`!important` 声明总数 ≤ 277 | 若盘点发现新的跨路由 `!important`，先回收进 core 再开始搬迁 | 本稿 |
| **G7 字体稿已合并** | 检查 `apps/web/app/styles/10-base.css:2-40` 已删除、`apps/web/app/styles/05-fonts.generated.css` 已存在且先于 10-base 引入 | 两条同时成立 | 本稿 S2 不得启动，等待字体稿合入 | **字体稿** |

> G1/G2/G3 是硬前置：本稿所有验收数字都在「h2 + gzip + 缓存头正确」的前提下才有意义。三者在 01/07 未完成前，本稿只能停在 S0。

---

## 1. 现状与实测证据

### 1.1 口径定义（三套字节，互不替代）

| 口径 | 数值 | 含义 | 用途 |
| --- | --- | --- | --- |
| 源文件原始字节 | **1,058,998 B**（1,034 KB） | `apps/web/app/styles/*.css` 11 个文件含注释与缩进的磁盘字节 | 描述代码体量 |
| 构建产物未 gzip 字节 | **806 KB** | 生产构建后首屏阻塞样式表的**未 gzip** 字节 | 本稿主验收口径 #1 |
| 构建产物 gzip 字节 | **181,579 B** | 同一份产物经 gzip 后的传输字节（评审实测） | 本稿主验收口径 #2 |
| 本地 minified 估算 | 833,246 B | 本地去注释/压缩的估算值，**仅用于交叉校验**，不作为验收口径 | 佐证 806 KB 量级合理 |

> 说明：806 KB 是**未 gzip** 的字节，不是压缩后体积；gzip 后为 181,579 B。本地对源码直接 gzip 曾估得 184,102 B，与 181,579 B 的差异来自「源码含注释空白」与「构建产物已压缩」两个不同输入，**验收一律以 181,579 B 为准**。

### 1.2 阻塞来源

- 11 个全局样式全部挂在根布局：`apps/web/app/layout.tsx:24-34`（另加 `:2` 的 `@yct/design-tokens/tokens.css`，8,939 B）。浏览器以 `<link rel="stylesheet">` 同步阻塞首屏渲染。
- 无内联兜底：`apps/web/next.config.mjs` 未启用 `experimental.inlineCss` / `optimizeCss`。
- 每次请求全量下发：根布局 `apps/web/app/layout.tsx:37` 为 `export const dynamic = 'force-dynamic'`。
- 压缩与缓存不归仓库：`apps/web/next.config.mjs` 无压缩配置；`apps/web/proxy.ts:4-5` 的静态资源正则把 `.css` 排除在 `no-store` 之外，`apps/web/proxy.ts:77-79` 的 matcher 也排除了 `_next/static`。因此 CSS 的传输字节由 **01** 的 nginx gzip 与缓存策略决定。

### 1.3 逐文件体量（源字节）

| 文件 | 源字节 | 规则数（近似） | `!important` 声明次数 |
| --- | --- | --- | --- |
| `apps/web/app/styles/10-base.css` | 145,723 | 770 | 26 |
| `apps/web/app/styles/20-layout.css` | 142,893 | 767 | 3 |
| `apps/web/app/styles/30-components.css` | 124,086 | 854 | 112 |
| `apps/web/app/styles/40-admin.css` | 127,250 | 796 | 0 |
| `apps/web/app/styles/50-materials.css` | 154,207 | 882 | 6 |
| `apps/web/app/styles/60-pages.css` | 137,385 | 746 | 14 |
| `apps/web/app/styles/65-map-navigation.css` | 45,289 | 214 | 9 |
| `apps/web/app/styles/66-map-navigation-ask.css` | 9,138 | 36 | 0 |
| `apps/web/app/styles/70-data.css` | 59,558 | 285 | 98 |
| `apps/web/app/styles/80-controls-board.css` | 19,814 | 125 | 2 |
| `apps/web/app/styles/90-compat-standard.css` | 93,655 | 564 | 7 |
| **合计** | **1,058,998** | **5,745** | **277** |

### 1.4 跨域混装（关键反证：文件边界 ≠ 路由边界）

以「类名出现次数」为近似口径：

| 文件 | 领域分布 | 说明 |
| --- | --- | --- |
| `apps/web/app/styles/10-base.css` | `.map-*` 563 次、`.hero*` 87 次、`.material*` 66 次、`.topbar*` 54 次 | 「base」里混入地图与物料 |
| `apps/web/app/styles/20-layout.css` | `.metro-*` 301 次、`.map-*` 272 次、`.material*` 184 次 | 「layout」里混入地铁导视与物料 |
| `apps/web/app/styles/30-components.css` | `.telegraph-*` 607 次、`.admin-*` 329 次 | 「components」主体是电报页与后台 |
| `apps/web/app/styles/40-admin.css` | admin 专属 41 KB，cross-route 25 KB | 后台文件只有约 1/3 是真后台专属 |
| `apps/web/app/styles/50-materials.css` | cross-route 79 KB，admin 9 KB | 绝大部分被多路由共用，不能整文件下沉 |
| `apps/web/app/styles/90-compat-standard.css` | cross-route 48 KB，467 个选择器 | 兼容层被所有路由需要 |

### 1.5 可达性实测（拆分收益上限）

方法：以 14 条代表路由为入口，沿相对 import 解析模块图，收集可达模块中的类名字符串；某条规则的全部类名都出现在某路由的可达集合中，即记为「该路由需要」。规则文本合计 918 KB。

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

**结论：最重路由只用约 1/3，首页只用约 1/5。** 按规则桶聚合：

| 桶 | 规则数 | 规则文本 | 处置 |
| --- | --- | --- | --- |
| 被 ≥9 条路由需要 | 885 | 171 KB | core（常驻） |
| 被 5–8 条路由需要 | 31 | 5.8 KB | core |
| 被 2–4 条路由需要 | 585 | 97 KB | 按共享集团下沉，或暂留 core |
| 仅 1 条路由需要 | 2,243 | 345 KB | 可按路由切分 |
| 无类名（元素级 / `@media` 内元素规则） | 49 | 13.1 KB | core |
| 14 条采样路由都未命中 | 1,952 | 286 KB | 死样式候选或动态类名误判，需人工归类 |

组独占：map 129 KB、materials 126 KB、telegraph 53 KB、admin 47 KB、controls 25 KB、travel 4.6 KB。

> 方法局限：类名字符串匹配无法识别 `className={\`x-${state}\`}` 这类动态拼接，也未覆盖未采样的 27 条路由。**所有数字只用于估算与排序，不能作为删除依据**；第 5 节用「取并集 + Coverage 交叉」补偿。

### 1.6 路由级收益核算（含明确的「重路由无收益」区间）

上面的「当前需要」不等于「拆分后下载」。真正要算的是：**拆分后下载 = core + 该路由专属**。core 取下限 = 元素级规则（13.1 KB）+ 被 ≥5 条路由共享的规则（177.1 KB）= **190.2 KB**。基线为全量 918.3 KB（对应构建产物 806 KB）。

| 路由 | 现状下载 | 拆分后下载 | 节省 | 节省% | 该路由理论下界 | core 冗余（多付） |
| --- | --- | --- | --- | --- | --- | --- |
| `/` | 918.3 KB | 205.5 KB | 712.8 KB | 77.6% | 199.7 KB | +5.8 KB（2.9%） |
| `/services` | 918.3 KB | 191.7 KB | 726.6 KB | 79.1% | 186.3 KB | +5.4 KB |
| `/map` | 918.3 KB | 306.4 KB | 611.9 KB | 66.6% | 306.1 KB | **+0.3 KB** |
| `/map/navigate` | 918.3 KB | 229.9 KB | 688.4 KB | 75.0% | 191.7 KB | **+38.2 KB（19.9%）** |
| `/ask` | 918.3 KB | 190.2 KB | 728.1 KB | 79.3% | 184.4 KB | +5.8 KB |
| `/travel` | 918.3 KB | 195.9 KB | 722.4 KB | 78.7% | 190.4 KB | +5.5 KB |
| `/search` | 918.3 KB | 191.1 KB | 727.2 KB | 79.2% | 187.8 KB | +3.3 KB |
| `/account` | 918.3 KB | 207.5 KB | 710.8 KB | 77.4% | 205.5 KB | +2.0 KB |
| `/admin` | 918.3 KB | 195.9 KB | 722.4 KB | 78.7% | 190.5 KB | +5.4 KB |
| `/admin/materials` | 918.3 KB | 253.9 KB | 664.4 KB | 72.3% | 253.5 KB | **+0.4 KB** |
| `/admin/transit` | 918.3 KB | 233.0 KB | 685.3 KB | 74.6% | 228.8 KB | **+4.2 KB** |
| `/services/transit-materials` | 918.3 KB | 315.2 KB | 603.1 KB | 65.7% | 314.8 KB | **+0.4 KB** |
| `/services/telegraph` | 918.3 KB | 243.9 KB | 674.4 KB | 73.4% | 238.1 KB | +5.8 KB |
| `/dev/controls` | 918.3 KB | 257.4 KB | 660.9 KB | 72.0% | 257.4 KB | **+0.0 KB** |

**「重路由无收益」的准确含义与边界（这是本表要回答的问题）：**

- 节省一列全部为正（65.7%–79.3%），**不存在「某条路由拆分后完全没收益」**。收益来自「不再下载别的路由的规则」，与「该路由自己需要多少」无关。
- 但 **core 冗余**一列说明：`/map`、`/admin/materials`、`/admin/transit`、`/services/transit-materials`、`/dev/controls` 的下界本身就高（229–315 KB），且拆分后多付 ≤ 4.2 KB。**这 5 条路由再往下按更细的粒度「重路由」不会有额外收益**——它们的需要集合已与 core 近似互为超集。结论：整块保留，不做二级细分（对应 `routes/map.css`、`routes/materials.css`、`routes/transit.css`、`routes/controls-board.css`）。
- `/map/navigate` 是唯一的高冗余项（+38.2 KB，19.9%）：它与 `/map` 大量共享样式，但按「≥5 路由」口径没进 core。处置：导航页**直接复用** `routes/map.css`，把 navigate 与 map 视为同一组，冗余降到 map 组水平（≤0.5 KB）。
- **决策规则（写进评审）**：若某路由「core 冗余 / 下界 ≥ 10%」，先合并进共享组再评估；若某组「节省 < 20 KB」，不再细分。按此规则，14 条采样路由中只有 `/map/navigate` 需要合并处理，其余直接落地。

### 1.7 根布局 bridge 组件的样式归属（core 下限的实测依据）

根布局挂了 12 个 bridge（`apps/web/app/layout.tsx:104-115`）。按「组件可达类名 → 规则全部命中」统计：

| Bridge 组件 | 命中规则 | 规则文本 | 主要类族 | 归属结论 |
| --- | --- | --- | --- | --- |
| `AnalyticsBridge` | 2 | 0.1 KB | `.content` | core |
| `EmbeddedContextBridge` | 0 | 0 | 无 DOM 样式 | — |
| `EmbeddedAuthBridge` | 31 | 5.4 KB | `.embedded-*`、`.secondary-*`、`.brand*` | core |
| `EmbeddedHostBridges` | 0 | 0 | 无 DOM 样式 | — |
| `ClientDialogBridge` | 38 | 7.7 KB | `.client-dialog*`、`.modal-*`、`.secondary-*` | core |
| `GlobalSearchHost` | **379** | **58.8 KB** | `.global-*` 170、`.assistant-*` 111、`.markdown-*` 33、`.smart-*` 33、`.search-*` 21 | core（最大单一来源） |
| `KeyboardShortcutBridge` | 56 | 9.8 KB | `.shortcut-*` 20、`.modal-*` 12、`.secondary-*` 7 | core |
| `LoginRequiredBridge` | 0 | 0 | 无 DOM 样式 | — |
| `PreferenceBridge` | 0 | 0 | 无 DOM 样式 | — |
| `LiquidMaterialBridge` | **246** | **66.8 KB** | `.map-*` 79、`.telegraph-*` 48、`.material-*` 43、`.modal-*` 28、`.metro-*` 25 | core（跨域最广） |
| `PwaBridge` | 0 | 0 | 无 DOM 样式 | — |
| `ToastViewport` | 15 | 3.2 KB | `.app-toast*`、`.brand*` | core |
| **12 个合并** | **698** | **135.5 KB**（608 个唯一选择器） | — | 全部必须留 core |

结论有三条，直接影响拆分边界：

1. core 下限 190.2 KB 中有 **135.5 KB 由这 12 个 bridge 的可达样式决定**——这是「为什么 core 压不到 50 KB」的实测答案，不是保守取值。
2. `GlobalSearchHost`（58.8 KB）与 `LiquidMaterialBridge`（66.8 KB）合计 125.6 KB，占 bridge 总量的 93%。**若要把首屏再压下去，唯一路径是把这两个组件从根布局改为按需挂载**；这涉及交互行为（搜索面板、材质模式浮层），属独立 issue，不在本稿范围。
3. 5 个 bridge（`EmbeddedContextBridge`、`EmbeddedHostBridges`、`LoginRequiredBridge`、`PreferenceBridge`、`PwaBridge`）命中 0 条规则，说明它们不下发 DOM 或只复用已有类；`core/10-shell.css` 不需要为它们单独保留选择器。


## 2. 根因（文件/函数）

1. `apps/web/app/layout.tsx:24-34` 的导入方式：11 个全局样式挂在根布局，等于宣告所有路由共享同一份全量样式表。这是唯一的结构性根因。
2. 文件命名表达的是级联顺序，不是作用域：`10-`…`90-` 前缀只保证「谁压谁」，源自 `docs/PHASE3_CSS_SPLIT_PLAN.md:140-141` 记录的顺序保持拆分（原地切块，非按功能重组）；`docs/UI_COMPONENTIZATION_PLAN.md:122` 的退出标准只承诺「视觉零回归」，未承诺按需加载。
3. 兼容层被设计成全局收口：`apps/web/app/styles/90-compat-standard.css` 承载 467 个选择器（iOS 16.7 安全区、LQIP、媒体查询收口），必须排最后；与其他文件的同名选择器只有 9 个（2%），说明它主要靠不同选择器 + 更高特异性覆盖，这决定了它可以留在 core，但必须靠视觉回归兜底（第 3.3 节）。
4. 缺按需加载落点：目前只有 `apps/web/app/admin/layout.tsx` 与 `apps/web/app/services/faq/layout.tsx` 两个嵌套布局，`map` / `services` / `travel` 等分组还没有可挂载路由级 CSS 的布局节点。
5. 样式债务未清理：277 处 `!important` 声明（分布在 121 条规则里，`30-components` 112 处、`70-data` 98 处为主）与 286 KB「采样路由未命中」规则，是拆分时最大的两个不确定源。其中跨路由的 `!important` 只有 12 条，已前置为闸门 G6。

## 3. 拆分边界与加载策略

### 3.1 目标结构

```
packages/design-tokens/src/tokens.css            # 不动，仍是唯一 token 源
apps/web/app/styles/05-fonts.generated.css       # 字体稿生成物，必须先于 core/00-reset 引入（见 0.1）
apps/web/app/styles/
  core/00-reset.css          # reset、html/body、基础排版、原生控件（来自字体稿合并后的 10-base；不含 :2-40）
  core/10-shell.css          # 顶栏/底栏/页面骨架/安全区/弹窗/Toast/焦点环
  core/90-compat.css         # 兼容收口层，保持「最后」语义
  routes/admin.css           # 40-admin 的 admin 专属 41 KB + 50-materials 的 admin 独占 9 KB
  routes/transit.css         # admin/transit 专属 35 KB
  routes/materials.css       # 物料工作台（组独占 126 KB）
  routes/map.css             # 地图页与悬浮件（组独占 129 KB）
  routes/map-navigation.css  # 65 + 66（navigate 独占 33 KB；navigate 复用 map 组，见 1.6）
  routes/pages.css           # services / travel / search / account 页面级
  routes/telegraph.css       # 30-components 的 telegraph 段 + 70-data + 60-pages 相关（53 KB）
  routes/controls-board.css  # 80-controls-board，仅 /dev/controls（25 KB）
```

> `core/00-reset.css` 是 `10-base.css` 的继任者，因此 **`05-fonts.generated.css` 必须排它之前**；`layout.tsx` 的最终 import 顺序为：`05-fonts.generated.css` → `tokens.css` → `core/00-reset.css` → `core/10-shell.css` → `core/90-compat.css`。

### 3.2 加载策略（三层，按优先级）

1. **策略 1（须先通过 spike，未验证前不得当作既定方案）：由领域入口组件 import 全局 CSS。** App Router 允许在 `app/` 下任意组件或布局 import 全局 CSS，理论上 Next 会按模块可达性并入该路由 bundle。**这一条目前只有框架文档依据，没有本仓实测数据**，故列为 P1 spike（判据见 6.1）；未通过则全稿退回策略 2，S1–S5 的收益目标不变。
2. **次选：路由分组布局 import。** 适合整组共用，如 `apps/web/app/admin/layout.tsx` 引 `routes/admin.css`；需新增 `apps/web/app/map/layout.tsx`、`apps/web/app/services/layout.tsx`、`apps/web/app/travel/layout.tsx`。
3. **禁止：CSS `@import`。** `docs/PHASE3_CSS_SPLIT_PLAN.md` 已记录：`@import` 必须位于所有规则之前，与现有 `@font-face` 冲突，且会串行化下载。

**顺序保证**：同一次 import 序列内部顺序稳定，**跨 chunk 顺序不保证**。约束：
- 所有「靠顺序覆盖别人」的规则留在 `core/`（尤其 compat 与跨域 `!important`）；
- 同一 chunk 内部按「reset → shell → 领域 → compat（若下沉）」固定次序书写；
- 每个 Stage 合并前用第 8.2 节的构建产物核对真实拼接顺序。

### 3.3 与 90-compat 的冲突处理（本稿最大技术决策）

`core/90-compat.css` 在文档流里先于路由 chunk 到达，理论上会被路由 chunk 中同特异性规则反压。实测同名选择器只有 9 个（2%），风险主要在「不同选择器、相同特异性」的隐式覆盖。三档方案：

- **方案 A（默认，S2 采用）**：compat 留 core，靠现有特异性 + 视觉回归验证；P95 ≤1% 即通过。
- **方案 B（A 失败时）**：把确实需要压过路由层的少量 compat 规则复制到对应 chunk 末尾，并注释来源；代价是少量重复字节。
- **方案 C（长期，S5 可选）**：引入 Cascade Layers，在 core 顶部声明 `@layer tokens, base, shell, routes, compat;`。唯一能与加载顺序解耦的正解，但需给 1,034 KB 规则加层包裹，属独立大改，不与本稿混做。

## 4. 首屏与非首屏的判定

必须同时满足以下 4 类证据，取**并集**（宁可多留，不可漏判）：

1. **路由可达（静态证据）**：规则全部类名出现在当前路由可达模块 → 归入该路由 chunk。用于初始归属。
2. **运行时覆盖率（动态证据）**：CDP CSS Coverage 逐路由采集 used/unused 字节。阈值：首屏 **unused ≤ 15%**；任何「首屏 used 但被判非首屏」的规则必须收回首屏 chunk。
3. **视口与交互时点（体验证据）**：首屏 = 视口高度 + 24px 安全区。只在滚动后/打开浮层/切 tab 出现的样式（`.navigation-ask-*`、`.modal-*`、`.toast-*`、后台抽屉与工作台）算非首屏；但这些浮层若一次点击即出现，必须与所在页同 chunk，不允许再拆懒加载 CSS，否则会出现「点开瞬间无样式」。
4. **构建产物核对**：`next build` 后对比 `.next/static/css/*.css` 的 chunk 归属与体积，确认没有把某业务域 CSS 打进所有路由。

**明确反对**按类名前缀切分：第 1.4 节已证明 `40-admin.css` 有 25 KB 跨路由、`10-base.css` 有 563 次 `.map-*` 引用，前缀切分必然回归。

## 5. 具体改动范围

### 5.1 必改文件

| 文件 | 改动 |
| --- | --- |
| `apps/web/app/layout.tsx:24-34` | 缩减为 `05-fonts.generated.css`（字体稿提供）+ tokens + `core/00-reset` + `core/10-shell` + `core/90-compat` |
| `apps/web/app/styles/` 下 11 个文件 | 按 3.1 迁移规则到 `core/` 与 `routes/`；原文件删除或保留说明桩（参照 `apps/web/app/globals.css` 现状）。**`10-base.css:2-40` 不属本稿改动范围**（见 0.1），只迁移 `:41` 之后的内容 |
| `apps/web/app/admin/layout.tsx` | import `routes/admin.css`、`routes/transit.css` |
| 新增 `apps/web/app/map/layout.tsx`、`apps/web/app/services/layout.tsx`、`apps/web/app/travel/layout.tsx` | import 各自 chunk（采用 3.2 策略 2 时） |
| `apps/web/components/navigation-ask-overlay.tsx` | spike 用：将 `66` 的样式改为组件级 import（6.1，仅验证，不合并） |
| `apps/web/components/map-navigation-stage.tsx` 或 `apps/web/app/map/navigate/page.tsx` | import `routes/map-navigation.css`（策略 1 通过 spike 后的落点） |

### 5.2 必须先改的校验脚本（否则静默失效）

| 文件 | 现状 | 必须的改动 |
| --- | --- | --- |
| `scripts/checks/app-styles.ts:13-17` | `readdirSync(stylesUrl)` **非递归**，只读 `styles/*.css` 顶层 | 改为递归 `styles/**/*.css`；并加「读到 0 个文件即 fail」的保护。该文件注释已警告「否则断言静默失效」 |
| `scripts/checks/verify-metro-wayfinding-features.ts:1730` | 硬编码 `apps/web/app/styles/20-layout.css` | 改为按内容定位或跟随新路径 |
| `scripts/ui-plan.mjs:23-25` | `globals` + `stylesDir`，`walkFiles` 已递归 | 路径无需改；确认 `:350` 的 `splitCssFiles >= 6` 仍成立 |
| `scripts/ui-breakpoints.mjs:17` | `globSync('apps/web/app/**/*.css')` 已递归 | 无需改 |
| `scripts/codemods/split-globals-css.mjs:100-131` | 硬编码 9 个文件名 | 历史一次性脚本，加「已失效，勿重跑」头部注释，不要复用 |

### 5.3 不在本稿范围

- 不改设计 token（`packages/design-tokens`）。
- 不做 CSS-in-JS / CSS Modules 迁移（全仓当前 0 个 `*.module.css`）。
- 不做视觉改版；不改组件 DOM。
- `apps/web/proxy.ts` 的缓存判定与 nginx gzip 属 **01**；h2 vhost 属 **07**。

## 6. 实施步骤（每个 Stage 独立 PR，可独立回滚）

**S0 基线采集（先过 G0–G7）**

1. `pnpm install`（仓库约定 Node ≥22.5、pnpm 11.7.0）。
2. `pnpm --filter @yct/web build`，记录 `.next/static/css/*.css` 的文件数、单文件未 gzip 字节与 gzip 字节；核对 G0 的 806 KB / 181,579 B。
3. 采集视觉基线：`node scripts/visual-regression/capture-controls.mjs`（`.screenshots/controls-baseline`，`.gitignore:10` 已忽略，仓库内不存在，必须重采）。
4. 采集逐路由 CSS Coverage（14 条路由 × 亮/暗 × mobile/tablet/desktop），落盘 JSON 作为 S1–S5 基准。
5. 执行 G6 的 `!important` 盘点（见 6.2），把 12 条跨路由规则固化到 core 清单。

### 6.1 组件级 import spike（P1，可与 S1 并行，不阻塞主线）

目的：用最小代价验证策略 1 是否成立，避免把整稿建立在一个未实测的框架行为上。

- **实验对象**：`apps/web/app/styles/66-map-navigation-ask.css`（9.1 KB，仅 `/map/navigate` 使用）。
- **做法**：从 `layout.tsx` 移除该 import，改在 `apps/web/components/navigation-ask-overlay.tsx` 顶部 `import '../app/styles/routes/map-navigation-ask.css';`，只跑构建与本地预览，不合并。
- **五项观察（缺一不可）**：
  1. **产物归属**：构建后该 CSS 只出现在 navigate 路由的 chunk，`/` 的 chunk 不含它；
  2. **SSR**：`curl /map/navigate` 的 HTML 含该 CSS `<link>`，`curl /` 不含；
  3. **客户端导航**：从 `/map` 点进 `/map/navigate` 时 CSS 在路由切换前完成加载（Network 无「先渲染后补样式」的时序）；
  4. **闪烁**：切换瞬间逐帧截图无「无样式帧」；
  5. **去重**：同一 CSS 没有被 map 与 navigate 各打包一份（两份字节完全相同即视为重复，需回退）。
- **通过判据**：1–5 全部成立 → 策略 1 可写入 S3/S4 的落点；任一失败 → 全稿改用策略 2（路由分组布局），S1–S5 的收益目标与验收阈值不变。
- **产出**：一页 spike 记录（构建产物清单 + 时序截图 + 结论），挂在本稿 PR 描述里，不单独发 issue。

### 6.2 `!important` 前置清单（G6 的产出格式）

- 现状：含 `!important` 的规则共 **121 条**（`!important` 声明 277 处，一条规则内可多次出现）。
- 跨路由（被 ≥2 条采样路由命中）**12 条 / 3,488 B**，分布：`60-pages.css` 4、`10-base.css` 2、`20-layout.css` 2、`65-map-navigation.css` 2、`90-compat-standard.css` 2。
- 其中有跨域聚合选择器，例如 `:is(.topbar, .bottom-nav, .app-toast, .modal-panel, .map-route-plan-card, .map-marker-list, .map-poi-detail-panel, .map-layer-panel, .telegraph-history-panel, .telegraph-confirm-dialog)` —— 这类规则**必须整条留在 core**，拆开就会失去跨域覆盖。
- 处置顺序：先把这 12 条逐条标注「留 core / 随组下沉」，再开始任何搬迁；搬迁后复跑 G6，数量只能 ≤12，不得新增。

**S1 无风险样本（验证工具链，零选择器搬迁）**

6. 整文件迁移：`80-controls-board.css` → `routes/controls-board.css`（25 KB 独占，仅 `/dev/controls`）；`66-map-navigation-ask.css` 并入 `routes/map-navigation.css`。
7. 同步合入 5.2 的 `app-styles.ts` 递归修复（G5）。
8. 验收：`/` 首屏字节**不变**（对照组）；`/dev/controls`、`/map`、`/map/navigate` 均下降（`66` 原本被 `/map` 也加载）；视觉 diff P95 ≤1%。

**S2 core 层定型（最大一步，含 compat 决策）**

9. 先过 G7：确认字体稿已合并（`10-base.css:2-40` 已删、`05-fonts.generated.css` 已先于 10-base 引入）。**未过 G7 不启动本步。**
10. 从字体稿合并后的 `10-base.css:41` 起生成 `core/00-reset.css`、`core/10-shell.css`、`core/90-compat.css`，按「≥9 路由共享」桶 + 元素级规则迁移；core 目标 ≤ 280 KB（源字节）。
11. 按 3.3 方案 A 验证 compat；P95 >1% 则改方案 B。
12. `layout.tsx` 最终 5 个 import：`05-fonts.generated.css` → tokens → `core/00-reset` → `core/10-shell` → `core/90-compat`。

**S3 领域块下沉（收益主体）**

13. 依次迁移 `routes/map.css`（129 KB）、`routes/materials.css`（126 KB）、`routes/telegraph.css`（53 KB），每块独立 PR + 独立视觉验收；`/map/navigate` 复用 map 组（见 1.6）。
14. 每块迁完复跑 Coverage，确认「该路由 used 未下降、其他路由 unused 上升」。

**S4 后台子树**

15. `40-admin.css` 的 41 KB admin 专属 + `50-materials` 的 9 KB admin 独占 → `routes/admin.css`，挂 `apps/web/app/admin/layout.tsx`；`admin/transit` 的 35 KB → `routes/transit.css`。

**S5 收尾（可选，独立评估）**

16. 286 KB 未命中规则按 `ui:controls:check` + Coverage 双向确认后，无引用者进入删除 PR（不与搬迁混做）。
17. 可选启用 `experimental.inlineCss` 内联 core，省 1 个 RTT；需单独评估 HTML 体积膨胀。

## 7. 量化验收指标

| # | 指标（可判定） | 基线 | 目标（硬阈值） | 判定命令 | 不通过即阻断 |
| --- | --- | --- | --- | --- | --- |
| 1 | **首页首屏阻塞 CSS 未 gzip 字节** | 806 KB | **≤ 256,000 B** | `u=$(curl -s https://<host>/ \| grep -o '/_next/static/css/[^"]*\.css' \| sort -u); t=0; for f in $u; do n=$(curl -s --compressed "https://<host>$f" \| wc -c); t=$((t+n)); done; echo $t` | 是 |
| 2 | **首页首屏阻塞 CSS gzip 字节** | 181,579 B | **≤ 60,000 B** | 同 #1，但改为 `curl -s -H 'Accept-Encoding: gzip' "https://<host>$f" \| wc -c`（不加 `--compressed`，量的是压缩后传输字节） | 是 |
| 3 | 任一路由阻塞 CSS 未 gzip | 806 KB | **≤ 327,680 B** | 对 14 条路由重复 #1 | 是 |
| 4 | 首页 CSS 请求数 | 1 | **≤ 2**（core + home） | DevTools Network 计数 | 否（软告警） |
| 5 | 单路由累计 CSS 请求数 | 1 | **≤ 3** | 同上 | 是 |
| 6 | 首屏未使用 CSS 比例 | 未测 | **≤ 15%** | CDP CSS Coverage | 是 |
| 7 | 视觉回归 | — | P95 ≤1%，单张最大 ≤1%（Phase 3 记录 0.864%） | `compare-controls.mjs` | 是 |
| 8 | 样式总量（防重复膨胀） | 1,034 KB 源 | **≤ 1,050 KB 源** | 各 chunk 求和 | 是 |
| 9 | `!important` 总数 | 277 | **≤ 277**（不新增） | 逐文件正则计数 | 是 |
| 10 | CI 门禁 | 全绿 | 全绿 | `pnpm typecheck`、`ui:controls:check`、`portal:tokens:check`、`ui:breakpoints:check`、`ui:plan:check`（`.github/workflows/ci.yml:27-56`） | 是 |
| 11 | 死样式归类 | 286 KB 未归类 | 100% 有结论（保留或删除，无「未知」） | S5 清单 | 否 |

> 指标 1/2 的阈值与 G2 的压缩比一致（60,000 / 256,000 = 0.234，略高于当前实测比 0.22），为拆分后新增 chunk 的压缩率波动留出余量，两条不会互相打架。
>
> 命令按根路径部署书写；若线上 `NEXT_PUBLIC_YCT_BASE_PATH` 非空，CSS 前缀应改为 `/<basePath>/_next/static/css/…`，阈值不变。

## 8. 回归验证方式

1. **视觉回归（像素级）**：沿用 `scripts/visual-regression/capture-controls.mjs` + `compare-controls.mjs`（pngjs + pixelmatch，默认 1% 噪声阈值，Phase 3 实测重复截图噪声 0.75%）。本稿把采集矩阵从单一 `/dev/controls` 扩展到 8 条代表路由（`/`、`/services`、`/map`、`/map/navigate`、`/ask`、`/travel`、`/admin/materials`、`/dev/controls`）× 亮/暗 × mobile/tablet/desktop。
2. **CSS 覆盖率回归（字节级）**：每个 Stage 后用 CDP `CSS.startRuleUsageTracking` 对比 used 规则集合，断言「used 集合是上一阶段超集」——任何 used 规则丢失即视为回归，即使截图看不出（如 hover/focus 态）。
3. **静态断言**：`pnpm typecheck`；`pnpm ui:controls:check`（依赖 5.2 的递归修复）；`pnpm ui:breakpoints:check`；`pnpm ui:plan:check`。
4. **SSR/HTML 断言**：`curl -s https://<preview>/ | grep -o 'rel="stylesheet"' | wc -l` 与预期一致；`view-source` 顺序为 tokens → core → 当前 chunk；未 hydrate 截图应完全正常。
5. **BasePath 双构建断言**：分别用 `NEXT_PUBLIC_YCT_BASE_PATH=''` 与 `'/v2'` 构建，抓 HTML `<link href>` 与 CSS 内 `url()` 解析结果，确认无 404（见第 9 节）。
6. **逐路由冒烟**：41 条路由（`find apps/web/app -name page.tsx | wc -l` = 41）全部访问，断言无 4xx/5xx、无 console 报错、无「无样式」白屏帧。
7. **缓存头回归（交接 01）**：`curl -sI <css> | grep -i -E 'cache-control|content-encoding'`，确认拆分后新 chunk 同样命中 `immutable`，且 gzip 生效。
8. **字体只读复验（G7 之后，交接字体稿）**：`curl -sI <05-fonts.generated.css 引用到的 woff2>` 全部 200；确认 `font-display` 未被 `core/00-reset.css` 覆盖；确认 `core/00-reset.css` 中不出现任何 `10-base.css:2-40` 的整文件 `@font-face`。字体体积指标不属本稿验收。

## 9. 与 BasePath、SSR 的关系

### 9.1 BasePath

- 现状：`apps/web/next.config.mjs:32` 为 `assetPrefix: normalizedBasePath || undefined`，与 `basePath` 同源（`NEXT_PUBLIC_YCT_BASE_PATH` 见 `:4`、`:34`）；`apps/web/lib/app-paths.ts` 的 `appPath()` 处理页面路径。**Next 生成的 CSS chunk URL 自动带 basePath，拆分不需要手改 URL。**
- CSS 内 `url()` 不参与 basePath 改写，共 10 处，分两类：
  - **本稿负责的 5 处**（不在 `10-base.css:2-40` 内）：
    - 绝对路径 3 处：`:45` `url('/fonts/chill-jinshu-song-wide-bold.otf')`、`apps/web/app/styles/70-data.css:687` 与 `:828` 的 `url('/telegraph/telegraph-building.webp')`。线上为根路径部署，当前无影响；**若回到 `/v2` 部署会 404**。
    - 相对路径 2 处：`10-base.css:53` `url('../fonts/material-symbols/MaterialSymbolsOutlined.woff2')`、`:5608` `url('../fonts/noto-sans-mongolian/NotoSansMongolian-Regular.ttf')`。**依赖文件所在目录深度**：从 `styles/10-base.css` 移到 `styles/core/00-reset.css` 后，`../fonts/` 会从 `app/fonts/` 变成 `styles/fonts/`，字体直接 404。必须在 S2 同批修正并保留 `font-display` 语义。
  - **字体稿负责的 5 处**（本稿不改、不重复修）：`:4`、`:12`、`:20` 三处 HarmonyOS 相对 `url()`，以及 `:28`、`:36` 两处 Telegraph 绝对 `url()`——它们都在 `10-base.css:2-40` 的 `@font-face` 内，会随字体稿整块删除并由 `05-fonts.generated.css` 重建。本稿在 G7 通过后仅做一次**只读校验**（字体请求 200、`font-display` 语义保留），不承担修复责任。

### 9.2 SSR

- 根布局是异步组件且 `dynamic = 'force-dynamic'`（`apps/web/app/layout.tsx:37`），HTML 每次服务端渲染，因此「首屏只含 core + 当前 chunk」由服务端 HTML 决定，不依赖客户端 JS；也意味着**不能靠客户端懒加载样式兜底**，否则 SSR 首帧会闪。
- 拆分后的 SSR 检查点：根布局 `<head>` 只出现 core 层样式表；`/admin/*` 额外出现 admin/transit chunk；`/map` 额外出现 map chunk。`curl` 即可判断，无需浏览器。
- 根布局挂了 12 个 bridge 组件（`apps/web/app/layout.tsx:104-115`），属 shell 语义，样式必须留 core，不能随业务 chunk 下沉。

## 10. 风险与回滚

| # | 风险 | 级别 | 触发信号 | 缓解 | 回滚 |
| --- | --- | --- | --- | --- | --- |
| 1 | 跨 chunk 级联顺序改变，局部样式被反压 | **阻断** | 视觉 diff >1%；Coverage 出现 used 规则丢失 | 顺序敏感规则（compat、跨域 `!important`）全留 core；每 Stage 单独验收 | revert 该 Stage PR（仅 import 与文件移动） |
| 2 | 相对字体路径断裂（仅本稿负责的 `:53`、`:5608`） | **高** | 字体回退成系统字体；Network 出现 404 `*.woff2/.ttf` | S2 同批修正这 2 处相对路径；`:4/:12/:20` 由字体稿负责，G7 后复验；BasePath 双构建断言 | 同上 |
| 3 | 动态类名漏判把「实际需要」判成非首屏 | **高** | 交互态（hover/focus/空态/错误态）无样式 | Coverage used 集合超集校验，不只信类名匹配 | 规则回收进 core 或对应 chunk |
| 4 | 校验脚本硬编码路径静默失效（断言空跑也算通过） | **高** | CI 绿但截图异常 | 先合入 5.2；`app-styles.ts` 读到 0 文件即 fail | 单独 revert 脚本改动 |
| 5 | 兼容层被路由层反压（iOS 安全区、LQIP、媒体收口） | **高** | iOS 16.7 顶/底栏压住指示条；LQIP 闪烁 | 方案 A→B；iOS 实机抽查 | 回退 S2，compat 回 root layout 末位 |
| 6 | 拆分后新 chunk 未命中缓存/压缩策略 | 中 | 指标 7 发现新 chunk 无 `immutable` 或无 `content-encoding` | 与 **01** 对齐 location 与 gzip 范围 | 由 01 修正配置，本稿无需回滚 |
| 7 | CSS 总量因重复而膨胀 | 中 | 指标 8 超 1,050 KB | 复用片段集中放 core，不复制 | 删除重复块 |
| 8 | 拆出过多请求，h1 下变慢 | 中 | 首屏 `Load` 变慢、瀑布图排队 | G1 强制 h2 先行；首页请求数硬上限 2 | 合并 chunk |
| 9 | 死样式清理误删 | 中 | 低流量页（`/offline`、`/s/[code]`、`/operations/[id]`）异常 | 只在 S5 做，41 路由全量冒烟 + Coverage 双向确认 | 单独 revert 删除 PR |

**总回滚**：所有 Stage 都是「文件移动 + import 变更」，不涉及数据迁移、不改 API、不改存储。回滚 = revert 对应 PR + `pnpm build`，无灰度残留状态。

## 11. 依赖与顺序

1. **前置 07**：h2 必须先上线（G1）。拆分把 CSS 请求从 1 提到 2–3，h1 的 6 连接上限会吃掉收益。
2. **前置 01**：`proxy.ts` 缓存判定需先确认（G3）；gzip 口径需先测得 181,579 B 的基线（G2，当前已达标，由 01 保持显式可控），否则本稿主验收口径（未 gzip / gzip 双字节）无稳定基线。
3. **前置 字体稿（仅 S2）**：`10-base.css:2-40` 与 `05-fonts.generated.css` 必须先落地（G7），否则 S2 会复活已删除的 `@font-face` 或打乱生成物顺序。S1 不受影响，可先行。
4. **前置 G4**：视觉基线必须重采（仓库内无 `.screenshots`）。
5. **内部顺序**：S0 → S1 → S2 → S3 → S4 → S5。S1 必须最先，因为它是工具链探针（脚本递归、视觉对比、Coverage 采集在 S1 一次性打通）；6.1 的 spike 与 S1 并行，不阻塞主线。
6. **与 BasePath 迁移的关系**：解耦；但建议先确认线上 `basePath` 为空（`docs/SERVER_PRODUCTION_CONFIG_RUNBOOK.md:40`）。若同期做 `/v2` → 根路径迁移，本稿 PR 需 rebase，避免 import 冲突。
7. **不建议并行**：`50-materials` / `60-pages` / `90-compat` 的搬迁（S2、S3）彼此有级联关系，串行执行。

## 12. 工作量估算

| 阶段 | 内容 | 人力 |
| --- | --- | --- |
| S0 | 构建核对 + 过 G0–G7 + 视觉基线重采 + Coverage 采集脚本扩展 + `!important` 盘点（6.2） | 1.5–2 人日 |
| P1 spike | 6.1 组件级 import 五项观察 + 记录 | 0.5 人日 |
| S1 | 两个整文件迁移 + `app-styles.ts` 递归修复 + 验收 | 0.5–1 人日 |
| S2 | core 三层定型（含 compat 决策与 `:53`、`:5608` 两处相对路径修正；不含 `:2-40`） | 1.5–2.5 人日 |
| S3 | map / materials / telegraph 三块下沉（每块独立验收） | 3–5 人日 |
| S4 | admin + transit 子树下沉 | 0.5–1 人日 |
| S5 | 286 KB 未命中规则归类 + 可选 `inlineCss` 评估 | 2–3 人日 |
| 字体稿对接 | G7 校验 + 合并后只读复验 | 0.25 人日 |
| **合计** | | **9.75–15.25 人日** |

> 估算基于：11 个源文件、5,745 条规则、14 条采样路由、41 条真实路由；不含视觉改版与 token 调整，不含 01/07 与字体稿自身的前置工期。
