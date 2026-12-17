# 性能 issue 草稿复审报告（第 2 轮，9 份）

- 评审对象：`/trae/shared/agv2_328abaa6770a353a29ed15a79931324ef70f2530/perf-issue-drafts/`（9 份）
- 评审仓库：`yct-v2`（`/workspace/yct-v2-zlmykf18`，HEAD `1fd29a0`）
- 上一轮报告：[perf-issue-drafts-review-2026-12-17.md](computer:///workspace/yct-v2-zlmykf18/perf-issue-drafts-review-2026-12-17.md)
- 本轮日期：2026-12-17
- 评审方式：**只读**。未改草稿、未改代码、未建分支、未 push、未创建或评论 issue。代码侧新增核对见第 5 节。
- 结论口径：**通过**＝可进入发布流程（仍需消化"合并前必修"）；**打回**＝需补指定项后复审。

---

## 1. 结论表

| # | 草稿 | 上轮 | 本轮 | 依据 |
| --- | --- | --- | --- | --- |
| 1 | `font-subsetting-issue-draft.md` | 打回 | **通过** | woff2/#127 现状、Chill 排除、全 cmap 覆盖契约、渲染后缺字检测、扩子集流程全部补齐；残留 2 项中等问题（见 3.1） |
| 2 | `homepage-image-governance-issue-draft.md` | 通过 | **通过** | 长缓存头已进改动清单并给出 basePath 双重前缀处理；manifest 行为用例 7 类已补；新增 1 项 nginx 文件 owner 提示 |
| 3 | `01-json-compression-and-cache-scope.md` | 通过 | **通过** | 投稿图片改为「已发布公开才 immutable、其余 404+no-store」并 fail closed；白名单改为策略表 + 生成 nginx include + `--check`；残留 theme/ldpass 1 项 |
| 4 | `02-transit-network-health-cache.md` | 通过 | **通过** | SWR 已重写为 `inflight` + `generation` 防回写，并补并发时序用例；残留 `page.tsx:9` 行号 1 项 |
| 5 | `map-ssr-shell.md` | 打回 | **通过** | SSR 零出网（`peekUnminedMapMetadata` 同步 + mock fetch 单测）、中心点来源与共享坐标 lib、TTFB 与预热解耦，两项阻断均真解决 |
| 6 | `tiles-format-hotfix.md`（06-A，新增） | — | **通过** | 阻断项已独立为 0.5–1 人日热修，明确不动 proxy/nginx/接口时序，可单独回滚；2 项必修（文档优先级、强制失败用例） |
| 7 | `markers-tile-decoupling.md`（06-B） | 打回 | **通过** | 已拆分、owner 表、内存预算按实测重算（32MB/4,096 张）、验收加依赖列与降级口径；新增 1 项与 05 的 peek/warm 重复 |
| 8 | `http2-enablement-on-nginx.md` | 通过 | **通过** | 证书续期静默覆盖列为高风险并给出三层处置 + 续期后复跑；SSE 验收可执行（且发现应用已下发 `X-Accel-Buffering: no`）；残留跨源瓦片边界未写 |
| 9 | `global-css-route-splitting.md` | 打回 | **打回** | 口径与 Go/No-Go 已彻底修复（806KB=未 gzip、181,579 B=gzip、G0–G5），但上轮 7 条打回理由中仍有 4 条未处理，其中「与字体稿的文件/顺序冲突」未进 owner 表 |

> 8 通过 / 1 打回。所有草稿的 `file:///` 绝对路径残留已清零（9 份均 0 命中）。

---

## 2. 上一轮打回项闭环核对

### 2.1 `font-subsetting`（上轮 2 阻断 + 6 其他）

| 上轮要求 | 本轮状态 | 证据（草稿行号） |
| --- | --- | --- |
| 交代 woff2 现状与 #127，评估 Chill 能否转 woff2 | ✅ 已解决 | `:38-42` 独立小节写明"只有 `.otf`、历史 woff2 因 format 14 cmap 不合法在 #127 删除、本 issue 只允许 HarmonyOS+Telegraph"；`:117` 脚本收到 Chill 输入直接报错；`:167` CI 检查无 Chill woff2；`:216` 验收 0 个 |
| 子集覆盖口径（POI/站点名/常用字表） | ✅ 已解决 | `:119-124` 新增「覆盖契约（唯一口径）」：产物是全 cmap 分片，语料只决定分桶顺序；运行期 POI/站点名按 `unicode-range` 加载；`:123` 明确 not-in-cmap 走字体栈回退 |
| `unicode-range` 回退链 | ⚠️ 部分解决 | `:123` 覆盖了"源字体没有该字形"的回退，但**未写**"分片 404/加载失败时该 range 落到哪个字体、swap 期度量如何补偿"（`size-adjust` 仅出现在 `:234` 风险表） |
| 渲染后缺字检测 | ✅ 已解决 | `:94`、`:182-190` 新增 `verify-web-font-rendering.mjs`：`document.fonts.ready` + 逐字符 `document.fonts.check` + 三分类 `in-cmap-not-rendered` / `not-in-cmap` / `ok`；`:219` 验收按分类判定 |
| 新字如何扩子集 | ✅ 已解决 | `:191-197` 完整流程：`runtime-glyphs.txt` → 重跑 sync → 双校验 → 不伪造字形 → 按版本整体切换 |
| Canvas 度量二选一 | ❌ 未解决 | `:157`、`:233` 仍是"等待 `document.fonts.load` **或**改用服务端度量" |
| 每页分片预算 vs ≤700KB | ❌ 未解决 | `:144` 仍写"每页 2–4 分片/字重 × 55–67KB × 3 字重 = 400–700KB"，上限 4×67×3=804KB > `:210` 的 ≤700KB |
| 工具链记录 / 双重 check | ⚠️ 部分 | `:253` 记了 Python 依赖；`:96-97`+`:177` 仍同时进根 `build` 与 `apps/web` 前置钩子 |

### 2.2 `map-ssr-shell`（上轮 2 阻断）

| 上轮要求 | 本轮状态 | 证据 |
| --- | --- | --- |
| SSR 不得调用会出网的 `readUnminedMapMetadata` | ✅ 已解决 | `:50` 明确"它是会出网的网络探测"；`:61-65` 新增同步 `peekUnminedMapMetadata()` + `warmUnminedMapMetadata()`；`:82` 在 `page.tsx` 行内标注"禁止调用"；`:89`、`:100`、`:109` 用 mock fetch 离线用例把"SSR 出网 = 0"变成硬验收 |
| preload 中心点来源 | ✅ 已解决 | `:67-75` 四级口径：深链参数（复用 `readMapHistoryParams`）→ `mapDefaults`（`map-stage.tsx:874-880`）→ `getTileZoom`（`:15622`）→ 抽 `map-tile-coordinates.ts` 共用 3×3；`:75` 不做视口裁剪并说明理由 |
| R2 与"明确不做"脱节 | ⚠️ 部分 | `:35-39` 仍列 R2 为根因，`:91` 仍不改 proxy；未标注"该根因本 issue 不修、收益不计入" |
| 首包 JS 基线 / 类名断言 / 视觉基线 | ❌ 未解决 | `:114` 仍为"基线待记录"；`:106` 仍 `grep -c map-stage-skeleton`；全稿未提 `.screenshots` 基线前置（G4） |

### 2.3 `markers-tile-decoupling`（上轮 2 阻断 + 7 其他）

| 上轮要求 | 本轮状态 | 证据 |
| --- | --- | --- |
| 拆出阻断热修 | ✅ 已解决 | `tiles-format-hotfix.md` 独立成篇（0.5–1 人日、`:55` 明确不改 proxy/nginx/接口时序）；06-B `:10` 声明"06-A 已合入"为前提 |
| 文件 owner 冲突 | ✅ 已解决 | 06-B `:43-56` 新增 owner 表：`proxy.ts`/nginx 归 01、h2 归 07、本稿只改代理内部与 markers 链路；`:123`、`:130` 再确认 |
| "512 张 / 128MB" 算术 | ✅ 已解决 | `:58-72` 按实测 11.9KB 重算（512 张 ≈ 6.1MB、128MB ≈ 10,750 张），改为 32MB / 4,096 张字节预算 + 环境变量覆盖 |
| 探测超时 8s 的副作用 | ✅ 已解决 | 8s 超时已从两稿移除；06-B 只保留"元信息不阻塞响应"（`:83`） |
| 环境变量写死与文档约定冲突 | ⚠️ 部分 | 06-A `:48` 仍要求显式配置 webp，仅补了"保留候选链 + onError"作为缓解；与 `docs/MAP_INTEGRATION.md` 的"env 仅兜底"表述仍需一并改口径 |
| 代理命中率未分首访/复访 | ✅ 已解决 | B7 `:103-105` 拆成"服务端回源率"（仅 06-B）与"浏览器层命中 ≥90%"（依赖 01），`:112` 加降级口径 |
| unmined-regions 表述 | ✅ 已解决 | `:89` 改为"与 `tileTemplate` 并行" |

### 2.4 `global-css`（上轮 1 阻断 + 6 其他）

| 上轮要求 | 本轮状态 | 证据 |
| --- | --- | --- |
| 806KB 口径错误、验收不可判定 | ✅ 已解决 | `:40-47` 三套字节定义（源 1,058,998 / 未 gzip 806KB / gzip 181,579 B / minified 833,246 仅交叉校验）；`:245-246` 验收 #1=未 gzip ≤256,000 B、#2=gzip ≤60,000 B，并给出可执行命令与"60,000/256,000=0.234 略高于实测 0.22"的一致性说明 |
| 缺 go/no-go 闸门 | ✅ 已解决 | `:24-36` G0–G5 五道闸门，含 G1 h2（07）、G2 压缩比、G3 CSS 缓存头未 no-store（01）、G4 视觉基线 ≥24 张、G5 脚本递归修复 |
| **与字体稿的文件/顺序冲突** | ❌ 未解决 | `:12-18` owner 表只有 01/07 与"本稿"，**未列字体稿**；`:278` 仍写"5 处相对路径在 S2 同批修正"，而字体稿 `:87` 会把 `10-base.css:2-40` 的 `@font-face`（`:4/:12/:20` 三处相对路径）整体移出 |
| #3 对重路由几乎无收益 | ❌ 未解决 | `:247` 仍为"任一路由 ≤327,680 B"；`:60-70` 自己给出 `/map` 需 306KB 规则文本、`transit-materials` 315KB，剔除后几乎无下降空间 |
| 组件级 import 策略缺 spike/回退 | ❌ 未解决 | `:149` 仍是"首选由领域入口组件 import"，`:173` 只在构建后核对，没有"不生效则退回布局 import"的判定 |
| bridge 组件选择器清单 | ❌ 未解决 | `:284` 仍只有一句"12 个 bridge 组件属 shell 语义，样式必须留 core" |
| `!important`/死样式前置 | ❌ 未解决 | 仍在 S5（`:317`）；277 个 `!important` 与 286KB 未命中规则未前置到 S1 |

---

## 3. 逐项评审（通过项只列合并前必修）

### 3.1 `font-subsetting-issue-draft.md` —— 通过

**新引入/残留问题（均不阻断）**

1. 【中】Canvas 度量仍是二选一（`:157`、`:233`）。物料工作台排版口径是硬约束，需指定唯一方案并给出服务端 PNG 哈希回归。
2. 【中】每页分片预算与 ≤700KB 目标不闭合（`:144` vs `:210`）。需给硬约束：每字重 ≤3 片，或把单片上限压到 ≤58KB，使上限乘积 ≤700KB。
3. 【低】回滚步骤范围与新版改动不一致：`:247` 写"恢复 `10-base.css:2-49`"，但 `:87`/`:148` 已改为只删 `:2-40`（Chill `:42-49` 保留）。按现文回滚会插入重复的 Chill `@font-face`。
4. 【低】`scripts/fonts/runtime-glyphs.txt` 在 `:95` 标"可选"，但 `:193` 的扩子集流程把它作为必需输入；建议去掉"可选"。
5. 【低】HarmonyOS `gzip -9` 记 5.3MB，实测为 5.55/5.59/5.59MB（对应线上 5.5MB 更贴切）。

### 3.2 `homepage-image-governance-issue-draft.md` —— 通过

1. 【中】新增了对 `deploy/nginx/yct-root-locations.conf` 的改动（`:109`、`:266`），而 global-css 的 owner 表（`:12-18`）把 nginx 归 01。建议把 `__variants__` 缓存拆成独立 include（如 `deploy/nginx/yct-variants-cache.conf`），由 01 统一 include，避免三稿改同一片段。
2. 【低】`:270` 关于 `Next headers().source` 是否自动带 basePath 的处理是"以 `curl -I` 实测为准"，这是对的；建议把它固化为 `__variants__` 验收的第 0 步，而不是注释。

### 3.3 `01-json-compression-and-cache-scope.md` —— 通过

**上轮两个必修均已解决且超出预期**：投稿图片从"顺手解禁"改成带状态门禁的 `route-controlled`（`:86-87`、`:149-169`：仅 `published && public` 可 `immutable`，其余 `404 + no-store`，查询异常 fail closed，并复用 `listPublishedPublicPoiSubmissions()`（`poi-submission-store.ts:29-34`，我已核对它确实 filter `published` + `public`）与 `normalizePoiImageUrls()`（`:150`））；白名单改为 `apiCachePolicies` 单一事实源 + `scripts/generate-nginx-cache-policy.mjs --check` 生成 `yct-api-cache-locations.conf`（`:176-186`、`:379`），三方漂移被机器挡住。

1. 【中】`/api/theme/ldpass` 仍在公开表（`:135`），但其路由**所有分支**都调用 `markResponseNoStore`（`apps/web/app/api/theme/ldpass/route.ts:22/40/42`），全仓共 18 个路由在用该 helper。`:78-88` 的文件清单没有它，`:325` 还写着"不改变现有 `markResponseNoStore`"。需在清单里显式列出"把 theme/ldpass 从 `markResponseNoStore` 改为策略表取值"，否则该接口会停留在 no-store 而验收误判为实现 bug。
2. 【低】`search/wiki` 空查询分支（`route.ts:12`）只有 `max-age=60`、缺 `s-maxage`/`swr`/`X-Robots-Tag`；`:134` "保留现有"会把这个不一致固化。
3. 【低】`:227` 仍以手写正则 location 作示例，而 `:3.1` 已改为生成 include；请在示例前标注"本段由生成脚本产出，勿手改"。
4. 【低】`4.5` 仍是表驱动单测；建议把 `:374-379` 的验收项做成"起服务后断言真实响应头"的集成用例，避免"middleware 仍覆盖"这类回归只能靠人工 curl 发现。

### 3.4 `02-transit-network-health-cache.md` —— 通过

**上轮唯一高风险项已解决**：`:139-196` 改为 `inflight` + `generation` 模型，`clear()` 时 `generation += 1` 让在途 load 结果失效（`:194-196`），`:229` 起给出"t0 A 无缓存 / B 命中同一 inflight / loader 只执行一次"的并发时序用例，正是我上轮指出的缺陷所对应的断言。

1. 【低】`:25` 仍写 `page.tsx:9`；实际 `export const dynamic = 'force-dynamic'` 在 `page.tsx:6`，`:9` 是 `generateMetadata` 的结束大括号。
2. 【低】建议把 `createStaleWhileRevalidateCache` 的"刷新成功何时对下一次请求生效"写成一句确定语义（现在是"本次仍返回旧值，下一次请求拿新值"），并纳入并发用例。

### 3.5 `map-ssr-shell.md` —— 通过

两项阻断已真解决，且解决方式比要求更彻底：不是"加超时保护"，而是引入同步 peek + 把"SSR 出网 = 0"做成 mock fetch 的离线单测（`:89`、`:109`），风险从"靠人记得别调用"变成"CI 拦住"。我核对了几处关键引用，全部存在且位置准确：`apps/web/instrumentation.ts` 确实存在且 `:1-10` 就是"不要 import 原生模块"的约束注释（与该稿 `:64` 的描述一致）；`mapDefaults` 在 `map-stage.tsx:874-880`、`getTileZoom` 在 `:15622`、`readMapHistoryParams` 在 `lib/map-history.ts:177`、`readMapSharedCoordinateFocus` 在 `map-stage.tsx:11046`（`:2231/2233` 是调用点）。另外，`mapView` 的中心/层级**没有**写入 localStorage（只有 `MAP_LAYER_PREFERENCES_KEY` 的图层偏好，`map-stage.tsx:1135/1172`），所以"无参数时用 `mapDefaults` 作中心"与客户端初始视图一致，9 张 preload 不会因"上次视图"而猜错——这一点我上轮的疑虑已被代码排除。

1. 【中】`:114` 首包 JS 仍写"基线待记录"。要么先测并写入，要么删掉该行，否则不可判定。
2. 【中】`:106` 用类名 `grep -c map-stage-skeleton` 断言骨架存在，类名一改即失效（正是 global-css `app-styles.ts` 踩过的坑）。建议断言 `[data-map-skeleton]` 属性节点或骨架的宽高。
3. 【中】视觉基线未作为前置闸门：仓库 `.screenshots/` 被 `.gitignore:10` 忽略且当前不存在，而 `:142` 给了 1.5 人日"骨架+CSS+视觉核对"。建议照 global-css 的 G4 加一道"基线 ≥24 张"前置。
4. 【低】`:35-39` 的 R2 与 `:91` 的"明确不做"仍并存，建议给 R2 加一句"本 issue 不修，收益不计入"。
5. 【低】`:64` 要在 `instrumentation.ts` 这个"刻意为空"的钩子里加预热，虽已论证无原生依赖，仍建议在 PR 描述里单列一行变更原因，避免后人误删。

### 3.6 `tiles-format-hotfix.md`（06-A）—— 通过

拆得很干净：只碰格式回退链路，`:55` 明确不改 proxy/nginx/接口时序，`:11` 0.5–1 人日，`:79-81` 回滚只需清空 env 或移除 onError，`:85-86` 只依赖 06-A 自身。`A2` 的行号我逐条核对一致（`unmined-map-metadata.ts:15-22` 的 3000/30000、`:47-55` 的 null 进缓存、`map-tile-templates.ts:51/80-84`、`map-stage.tsx:8841-8849`、`HistoryTileView` 在 `:8858`、`.env.example:95` 为空）。

1. 【中】`A3`/`A4` 第 1 步要求显式配置 `YCT_UNMINED_TILE_FORMAT=webp`，但 `A3` 同时要改的 `docs/MAP_INTEGRATION.md:41-49` 现在写的是"本项只用于 properties 读不到或声明与实际不一致时兜底，不需要改环境变量"。两处口径需要统一成"部署方可显式固定格式（推荐，消除探测抖动）；未配置时探测"，否则文档自相矛盾。
2. 【中】`A5` 验收"抽检 10 张瓦片 200"在 env 已写死 webp 的前提下恒真，测不出回退链是否有效。建议加一条强制失败用例：清空 env + mock 探测超时，断言 `tile-providers` 返回 webp 模板且前端不发生整层 404。
3. 【低】`A3` 的候选链首项写成 `webp` 作为兜底，等于把"默认历史行为 jpeg"改成"默认 webp"；建议在 changelog 里显式记为行为变更。

### 3.7 `markers-tile-decoupling.md`（06-B）—— 通过

拆分、owner 表、内存预算、验收依赖列、降级口径五项全部到位，`:112` 的降级口径尤其好——把"01 未交付时 06-B 只对哪几项负责"写死了，避免联合验收互相甩锅。`:93` 还诚实标注了"Cache API 是否接受 no-store 响应"需要 spike。

1. 【高】与 05 的**新**重叠：05 `:61-65` 要新增 `peekUnminedMapMetadata` / `warmUnminedMapMetadata` 并在 `instrumentation.ts` 预热；06-B `:52` 也写"新增异步/预热 API"，`:83` 还要把 `tile-providers` 改成"返回已知格式 + 后台刷新"——同一能力两处实现。必须指定唯一 owner：建议 **05 提供 peek/warm（它先行且已带离线单测），06-B 只消费**，并把 06-B `:52` 改为"复用 05 的 peek/warm"。
2. 【中】同样地，`tileTemplate` 的 SSR 初值（05 `:98` 的 `initialTileTemplate` prop 与 06-B `:78` 的"支持 SSR 初值"）是同一处 `map-stage.tsx:1861-1868`。两稿都说"建议同 PR"，但没指定谁写；建议 **05 写 prop，06-B 只做状态解耦**。
3. 【低】`B1` 表里的"上游 markers 压缩空间 93.3%"指的是 `custom.markers.js`（上游文件），与 `/api/map/markers` 的压缩收益不是同一对象；建议在表注里点明，避免被当成 582KB→23KB 的预期。

### 3.8 `http2-enablement-on-nginx.md` —— 通过

两项必修都做了，而且比我要求更深：`:182`、`:188-191` 把"证书续期静默覆盖"写成高风险，并给出三层处置（面板开关 → include 片段 → 续期后 24h 复跑）与"失败是静默的、站点照常 200"的识别信号；`:108` 起给出了真正可执行的 SSE 验收（`curl -D -` 查 `x-accel-buffering`、`-w` 比 `time_starttransfer` 与 `time_total`、0.2s 采样文件增长）。另外 `:25`、`:36`、`:44` 新增了一条我上轮没提但很关键的事实：应用侧**已经**下发 `X-Accel-Buffering: no`——我核对了 `apps/web/app/api/assistant/chat/route.ts:98-103`（`assistantSseHeaders`，引用点 `:747`、`:785`），确认准确；于是风险从"会不会缓冲"变成"nginx 是否配置了 `proxy_ignore_headers`"，判据更精确。

1. 【中】仍未写"跨源瓦片不因 h2 受益"。实测 `map.shangxiaoguan.top` 同样只协商 HTTP/1.1，而瓦片是跨源直连；建议加一行边界说明，否则 06-B 的瓦片指标容易被归因给 h2。
2. 【低】`:24` 写 198 个 API Route，与我复核一致；但 `:103` 的验收 6 仍以 `/api/assistant/chat` 为对象，该路由需要登录态，命令里应注明"需带有效会话 Cookie"。

### 3.9 `global-css-route-splitting.md` —— 打回

**先说解决了什么**：口径问题彻底修好（`:40-47` 四行定义 + 一句"806 KB 是未 gzip，不是压缩后"）；验收 #1/#2 改成绝对字节阈值并配可执行 shell（`:245-246`），还自洽地解释了 60,000/256,000 = 0.234 与实测 0.22 的关系；G0–G5 闸门把"h2 未开 / 压缩未显式 / CSS 被 no-store / 无视觉基线 / 脚本未递归"五种"做完也无法判定"的情形全部前置拦掉，这是本轮质量提升最大的一处。`G3` 还准确指出 `proxy.ts:4-5` 的静态正则与 matcher 已排除 `.css`，因此该项当前应能通过——我复核了 `proxy.ts:5` 的 `staticAssetPattern` 确实含 `css`。

**仍必须打回的原因**（上轮 7 条中 4 条未处理，其中 1 条为高）

1. 【高】**与字体稿的冲突未进 owner 表**。`:12-18` 的 owner 表只写了 01 和 07；但字体稿 `:87` 会删除 `10-base.css:2-40` 的 6 个 `@font-face`（其中 `:4`/`:12`/`:20` 正是本稿 `:278` 要求"S2 同批修正"的 3 处相对路径），并把它们搬进新文件 `05-fonts.generated.css`。两稿都改同一文件、同一批 `url()`，且新文件又有自己的路径深度问题。必须：①owner 表加一行"字体稿（`font-subsetting`）"；②明确先后（建议**先字体、后拆分**，拆分时按新文件重算路径）；③把 `:278` 的"5 处相对路径"改成"字体稿落地后实际剩余处数"。
2. 【中】`#3` 对重路由几乎无收益未调整。`:247` 仍是 327,680 B；而 `:60-70` 给出 `/map` 需 306KB、`transit-materials` 315KB。建议按路由分组重设（map ≤ 380KB、轻路由 ≤ 256KB），或明确 `#3` 只约束轻路由。
3. 【中】组件级 import 仍是"首选"但无 spike 与回退判定（`:149`）。建议在 S0 用一个文件做 10 分钟 spike，确认 chunk 归属；不成立就退回"路由分组布局 import"（`:3.2` 策略 2），并把结论写进闸门 G6。
4. 【中】12 个 bridge 组件的选择器清单仍缺（`:284`）。这是 S2 拆 `core/10-shell.css` 时最容易漏的一类。
5. 【中】`!important` 归类与 286KB 死样式仍未前置（`:317` 仍在 S5）。建议移到 S1 作为探针，否则 S3 每块都可能返工。
6. 【低】`:252` 指标 8"总量 ≤1,050 KB 源"与 `#3`"未 gzip ≤327,680 B"之间仍无换算说明，建议补一句"总量上限只防重复膨胀，不保证单路由达标"。

**打回后只需补这 6 项，不需要重写**：证据、口径、闸门、脚本清单均已达标。

---

## 4. 本轮新引入的问题汇总

| 级别 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| 高 | 06-B `:52`/`:83` vs 05 `:61-65` | `peek`/`warm` 元信息 API 与 `tile-providers` 异步化两稿各实现一次 | 05 提供，06-B 消费 |
| 中 | 06-B `:78` vs 05 `:98` | `initialTileTemplate` / SSR 初值同一处两个 owner | 05 写 prop，06-B 只解耦 |
| 中 | home `:109`/`:266` | 新增改 nginx 片段，与 01 的 nginx owner 重叠 | 拆独立 include，由 01 统一 include |
| 中 | global-css `:12-18` | owner 表漏字体稿 | 补行 + 定先后 |
| 中 | 06-A `:48` vs `docs/MAP_INTEGRATION.md:41-49` | "env 仅兜底"与"部署显式固定 webp"两套口径 | 统一为"可显式固定，未配则探测" |
| 中 | 01 `:135`/`:78-88` | theme/ldpass 在公开表但路由用 `markResponseNoStore`，未进文件清单 | 补入清单 |
| 低 | font `:247` | 回滚范围 `2-49` 与现改动 `2-40` 不一致 | 改为 `:2-40` |
| 低 | http2 全稿 | 未写跨源瓦片不受 h2 影响 | 加一行边界 |
| 低 | 02 `:25` | `page.tsx:9` 应为 `:6` | 修正 |

---

## 5. 本轮新增的代码核对（只读）

| 草稿断言 | 核对结果 |
| --- | --- |
| `apps/web/instrumentation.ts` 存在且 `:1-10` 就是"不要 import 原生模块" | ✅ 存在（608 B），`register()` 当前为空 |
| `mapDefaults` 在 `map-stage.tsx:874-880`（-945 / -876 / 0） | ✅ 一致 |
| `getTileZoom` 在 `:15622`、`buildVisibleTiles` 在 `:13159`（公式在 `:13170-13181`） | ✅ 一致 |
| `readMapHistoryParams` 在 `lib/map-history.ts:177`、`readMapSharedCoordinateFocus` 在 `:11046`（调用 `:2231/2233`） | ✅ 存在 |
| 地图视图中心/层级不写 localStorage（仅图层偏好 `MAP_LAYER_PREFERENCES_KEY`） | ✅ 仅 `:1135`/`:1172` 的图层偏好，无中心持久化 |
| `assistant/chat/route.ts:98-103` 有 `X-Accel-Buffering: no` | ✅ `assistantSseHeaders`，引用 `:747`/`:785` |
| `listPublishedPublicPoiSubmissions()`（`poi-submission-store.ts:29-34`）过滤 `published` + `public` | ✅ 一致；`normalizePoiImageUrls` 在 `:150` |
| `unmined-map-metadata.ts:47-55` 失败以 null 进缓存 | ✅ 一致 |
| `map-stage.tsx:8858` 有 `HistoryTileView` | ✅ 存在（06-A 引用的 `8883-8901` 在其内部） |
| `capture-controls.mjs` 支持 `PLAYWRIGHT_MODULE_PATH` / `PLAYWRIGHT_CHANNEL` / `PLAYWRIGHT_EXECUTABLE_PATH` | ✅ `:28`、`:70-72`（字体稿的渲染检测可直接复用） |
| `proxy.ts:5` 的静态正则含 `css`（G3 当前应通过） | ✅ 一致 |

未复核：字体分片真实体积、`next build` 后的 chunk 归属、`#127` 提交内容（仓库为单条 squash，`git log` 无 #127；只能以工作树"仅有 `.otf`"为准）。

---

## 6. 建议合并序列（已按本轮 owner 修订）

```
P0 阻断
  1. 06-A 瓦片格式热修（0.5–1 人日，可当天）
  2. 07 HTTP/2 Stage1+2（运维窗口）

P1 立即收益（互不冲突）
  3. 01 nginx gzip（生成 include）→ no-store 收窄 → 每接口缓存头
  4. 02-A 报告级 SWR + 预热 + 负缓存
  5. 05 步骤 1（坐标 lib + peek/warm + instrumentation 预热，行为不变）

P2
  6. 05 步骤 2–3（骨架 + SSR 注入），preload 需 06-A 已合
  7. 06-B 步骤 1–3（前端解耦 + summary + 代理 LRU）
  8. 首页图片变体（含 __variants__ 缓存 include，交 01 统一 include）
  9. 字体子集化（HarmonyOS/Telegraph，Chill 不参与）
 10. 06-B 步骤 4–5（模板切换 + SW），依赖 01 白名单
 11. 02-B 网格索引
P3
 12. global-css 拆分（依赖 07/01 + G0–G5；补完本轮 6 项后再启动）
```

---

## 7. 一句话结论

四路修订的闭环率很高：上轮 9 条阻断级问题中 8 条**真正解决**（且多处解决得比要求更彻底——SSR 零出网做成 CI 断言、白名单漂移做成生成脚本、证书续期做成静默失败识别），6 条中等问题仍遗留。唯一再次打回的是 `global-css`：它的口径与闸门已经合格，但"与字体稿的文件/顺序冲突"这条高优先级项仍未进 owner 表，且 3 条中等问题原样保留。
