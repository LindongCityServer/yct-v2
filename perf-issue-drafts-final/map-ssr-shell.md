# Issue 草稿：地图页 SSR 壳层不产出任何地图内容，首屏被客户端包体与接口串行拖到 48–84s

> 路径约定：本文所有路径均为仓库相对路径（相对 yct-v2 根），不使用本机绝对路径。
> 修订说明（针对 05 评审）：SSR 不再读取任何可能出网的元信息接口；预连接与 preload 的中心点来源已给出定义与共享算法；TTFB 验收与探测解耦。

- 仓库：yct-v2
- 严重级别：高（首屏可用性；非安全）
- 建议标签：`perf`、`map`、`frontend`、`nextjs`
- 影响面：`/map`（默认 `browseMode = 'satellite'`，瓦片是首屏主体）
- 证据来源：性能实测（4 次冷启动）+ 2026-12-17 上游探测
- 关联 issue：`markers 与瓦片解耦`（本 issue 的 preload 依赖其 06-A 格式热修）

## 1. 现状与实测证据

| 指标 | 实测 | 说明 |
| --- | --- | --- |
| 冷启动首屏地图可用 | 48.2–84.4s | 4 次冷启动 |
| 首个瓦片请求发出 | 30.9–49.5s | 说明首帧之后很久才发起瓦片 |
| 单次冷启动瓦片请求数 | 177（4 次共 708） | 见解耦 issue |
| 首屏 HTML 内容 | 仅一段「加载中」文本 | 无骨架、无瓦片占位、无 preconnect |

补充代码层事实：

- `/map` 的 SSR 只输出 `AppShell` + 一段文字加载面板；地图组件是 `ssr: false` 动态导入。
- 整个仓没有任何 `preconnect` / `dns-prefetch`（`apps`、`packages`、`integrations`、`scripts` 全量 grep 0 命中），瓦片源 `map.shangxiaoguan.top` 要等 `/api/map/tile-providers` 返回后浏览器才第一次做 DNS+TLS。
- 根 layout 声明 `force-dynamic`，`/map` 的 HTML 每次冷启动都重新服务端渲染，无法被 CDN / 浏览器回退缓存。

## 2. 根因（文件 / 函数）

### R1 壳层零地图内容（直接根因）

- `apps/web/app/map/page.tsx:9-15`：页面只渲染 `AppShell` + `MapStageLoader`，不读取任何服务端数据。
- `apps/web/components/map-stage-loader.tsx:6-19`：`dynamic(() => import('./map-stage'), { ssr: false })`，SSR 阶段只渲染 `MapStageLoadingFallback` 的文字面板。首屏 HTML 里没有地图视口尺寸、没有骨架块、没有瓦片占位，LCP 只能等约 568KB 源码规模的地图组件 chunk 下载并 hydrate 后才有内容。

### R2 壳层不可缓存

- `apps/web/app/layout.tsx:37`：`export const dynamic = 'force-dynamic'`（全站）。
- `apps/web/proxy.ts:16-26`：非静态、非 `/api/v1/public`、非带 `version` 的瓦片代理请求，一律注入 `Cache-Control: no-store`。`/map` 文档请求命中该分支。
- 结果：每次冷启动 HTML 都重新算、重新传；浏览器前进/后退、CDN、Service Worker shell（`apps/web/public/sw.js:244-275`）都拿不到可复用的壳。

### R3 首包被「分享」能力污染

- `apps/web/components/map-stage.tsx:40-42` 顶层 import：`html-to-image`、`lz-string`、`qrcode`。
- 这三者只在分享图 / 分享链接流程使用：`apps/web/components/map-stage.tsx:8445`（`QRCode.toDataURL`）、`10937-10941`（`getFontEmbedCSS` / `toBlob`）、`11152-11171`（`LZString`）。
- `apps/web/components/map-stage.tsx` 共 16228 行且是单文件客户端组件，构建器无法把上述依赖裁到按需 chunk。首屏必须为「生成分享图」付下载与解析成本。

### R4 瓦片源发现太晚（无预连接、模板靠接口）

- 无 `preconnect`：见上，全量 grep 无命中。
- 模板来源：`apps/web/components/map-stage.tsx:1424-1443` 请求 `/api/map/tile-providers`；该接口在 `apps/web/app/api/map/tile-providers/route.ts:31-33` 里 `await readUnminedMapMetadata(...)`，而 `readUnminedMapMetadata` 是**会出网的网络探测**（`apps/web/lib/unmined-map-metadata.ts:31-61`、`106-125`，超时 3s、失败负缓存 30s），不是纯内存读。
- 也就是说：DNS/TLS 到瓦片源、瓦片模板、首张 `<img src>`，全部串在「JS 下载 → hydrate → 接口往返 → 网络探测」之后。
- 关键约束：**SSR 路径绝不能调用 `readUnminedMapMetadata()`**，否则 3s 探测会直接把 HTML TTFB 拉到秒级。本 issue 只用两类零网络输入：运行时配置（内存字符串）与「已缓存的元信息快照」（纯内存 peek）。

### R5 壳层自身与地图抢首屏资源

- `apps/web/components/app-shell.tsx:199`：`AppShell` 挂载即 `fetch('/api/account/status', { cache: 'no-store' })`。
- 与地图的 5 个并行接口（`apps/web/components/map-stage.tsx:1424-1443`）在同一时刻争抢连接与带宽，冷启动时叠加更明显。

## 3. 具体改动范围

### 3.1 元信息：新增「只读内存 peek + 启动预热」，SSR 零出网

- `apps/web/lib/unmined-map-metadata.ts` 新增 `peekUnminedMapMetadata(baseUrl)`：**同步**返回 `{ value, ageMs, stale }`，只读现有模块级 `metadataCache`（`apps/web/lib/unmined-map-metadata.ts:21`），**不发请求、不 await**；并新增 `warmUnminedMapMetadata(baseUrl)` 复用现有 `readUnminedMapMetadata` 做后台刷新（去重逻辑沿用 `pendingMetadata`，第 22 行）。
- `apps/web/instrumentation.ts` 的 `register()` 里调用 `warmUnminedMapMetadata()`（`fire-and-forget` + `catch`）。该文件顶部有「不要 import 原生模块」的既有约束（第 1-10 行）；`unmined-map-metadata` 只依赖 `fetch` 与 `apps/web/lib/map-tile-templates.ts`，无原生依赖，符合约束。
- `/api/map/tile-providers` 仍可在内部 `await`（接口不是首屏关键路径），但 SSR 不依赖它。

### 3.2 preload 中心点定义（评审要求的口径）

中心点优先级（全部零网络）：

1. **深链参数**：URL 带 `?x=&z=&zoom=`（分享卡片、线路详情、导航回跳）时，用 `apps/web/lib/map-history.ts` 的 `readMapHistoryParams` 与 `apps/web/components/map-stage.tsx:2230-2235` 的 `readMapSharedCoordinateFocus` / `readMapSharedRoutePlan` 同一套解析；`page.tsx` 从 `searchParams` 读取，不触网。
2. **无参数**：用 `apps/web/components/map-stage.tsx:874-880` 的 `mapDefaults`（`centerX: -945`、`centerZ: -876`、`defaultZoom: 0`）。这是硬编码常量，**不是** `unmined.map.properties.js` 的 `centerX/centerZ`（上游实测为 `0 / 0`，与初始视图不一致，不能拿来当中心）。
3. **层级换算**：与客户端同一函数 `getTileZoom`（`apps/web/components/map-stage.tsx:15622-15624`，`clamp(minZoom -7, maxZoom 3, round(zoom))`）；`defaultZoom 0` → 瓦片层级 `0`。
4. **9 张的取法**：以中心 tile 为原点取 3×3 邻域。tile 坐标由 `buildVisibleTiles` 的同一公式推导（`apps/web/components/map-stage.tsx:13170-13181`：`tileScale = getScale(tileZoom)`、`minTileX = floor(worldMinX * tileScale / tileSize) - 1`）。为避免 SSR 与客户端两套算法漂移，把坐标换算抽到 `apps/web/lib/map-tile-coordinates.ts`，`buildVisibleTiles` 与 SSR 预加载共用。
5. **不做视口裁剪**：SSR 拿不到视口尺寸，固定预算 9 张；超出视口的瓦片作为预取，格式错误时不发 preload（见 3.3）。

### 3.3 改动清单

| 文件 | 改动 |
| --- | --- |
| `apps/web/components/map-stage-skeleton.tsx`（新增） | 服务端可渲染的纯 CSS 骨架：地图视口 + 左侧栏 + 顶部 HUD 占位，尺寸与真实布局共用同一组 CSS 变量 |
| `apps/web/app/map/page.tsx` | 接收 `searchParams`；用运行时配置 + `peekUnminedMapMetadata()` + `mapDefaults` 计算 `initialTileTemplate` / `initialTileOrigin` / `initialZoomRange`；输出 `preconnect`、`dns-prefetch`，仅在格式已知时输出 9 张 `preload`；**禁止**在此文件调用 `readUnminedMapMetadata()` |
| `apps/web/lib/unmined-map-metadata.ts` | 新增 `peekUnminedMapMetadata()`（同步、无网络）与 `warmUnminedMapMetadata()`（后台刷新） |
| `apps/web/instrumentation.ts` | `register()` 内触发一次预热（fire-and-forget） |
| `apps/web/lib/map-tile-coordinates.ts`（新增） | `getTileZoom` + tile 坐标换算，SSR 与 `buildVisibleTiles` 共用 |
| `apps/web/components/map-stage-loader.tsx` | `loading` 与 SSR fallback 统一换成骨架；保持 `ssr: false` 不变 |
| `apps/web/components/map-stage.tsx` | 3 个分享依赖改为函数内 `await import()`；新增 `initialTileTemplate` prop 作为瓦片模板首选来源；坐标换算改为引用共享 lib |
| `apps/web/app/styles/10-base.css:2281` 附近 | `.map-stage-loading` / `.map-loading-panel` 扩展为骨架样式，补齐与 `.map-stage` 一致的宽高与最小高度 |
| `scripts/checks/verify-map-ssr-shell.mjs`（新增） | 断言 SSR HTML 含骨架节点与 preconnect；另加一条「SSR 出网为 0」的离线用例（mock `fetch` 抛错仍应 200） |

明确不做：不改 `apps/web/proxy.ts` 的 `no-store`（HTML 含用户态渲染结果，缓存收益小于风险），不引入新的缓存中间件。

## 4. 实施步骤

1. **共享坐标与 peek（先行，小 PR）**：抽 `apps/web/lib/map-tile-coordinates.ts`；在 `unmined-map-metadata.ts` 加 `peek` / `warm`；`instrumentation.ts` 预热。此时线上行为不变（尚无调用方）。
2. **骨架落地**：新增 `map-stage-skeleton.tsx`，在 `map-stage-loader.tsx` 的 `loading` 与动态 import fallback 同时使用；CSS 复用 `.map-stage` 尺寸变量。
3. **SSR 注入**：`page.tsx` 按 3.2 的口径算出中心 → 输出 `preconnect` / `dns-prefetch` 与 9 张 `preload`（格式未知则只出 preconnect），并把 `initialTileTemplate` 等传给客户端。全程只读内存与 `searchParams`。
4. **客户端优先用 SSR 模板**：`map-stage.tsx:1861-1868` 的 `tileTemplate` 计算增加 SSR 初值分支（SSR 值 → `/api/map/tile-providers` 校正值），使首帧即可渲染瓦片层。
5. **拆分分享依赖**：`qrcode` / `html-to-image` / `lz-string` 改为 `useCallback` 内动态导入；构建后对比路由首包体积。
6. **校验脚本**：`verify-map-ssr-shell.mjs` 起 `next start` 后断言骨架节点 ≥ 1、`rel="preconnect"` ≥ 1、preload 数为 0 或 9（取决于格式是否已知）、并在 `fetch` 被 mock 成 reject 的环境下 HTML 仍返回 200 且 TTFB 不劣化。

## 5. 量化验收指标

| 指标 | 当前 | 目标 | 采集方式 |
| --- | --- | --- | --- |
| SSR HTML 含骨架节点 | 0 | ≥ 1 | `curl -s /map \| grep -c map-stage-skeleton` |
| 含瓦片源 preconnect | 0 | ≥ 1 且等于运行时 `unminedMapBaseUrl` 的 origin | `curl -s /map \| grep -o 'rel="preconnect"'` |
| 首屏瓦片 preload 数 | 0 | 9（格式已知）/ 0（格式未知，允许降级） | `curl -s /map \| grep -c 'rel="preload" as="image"'` |
| **SSR 出网请求数** | 0（无内容） | **0**（硬约束，含元信息探测） | 单测：mock `fetch` 为 reject，`/map` 仍 200；并 `grep` 确认 `page.tsx` 无 `readUnminedMapMetadata` 调用 |
| `/map` HTML TTFB p95 | 未测 | **≤ 500ms**（前提即上一行：SSR 零出网，不等待任何探测） | `curl -w %{time_starttransfer}` ×50（冷进程 + 冷元信息两种状态各一轮） |
| 元信息预热完成 | 无预热 | 启动后 ≤ 30s 内完成（失败按现有负缓存重试） | 预热日志 / `X-YCT-Meta-Warm` 调试头 |
| 骨架绘制（首屏有地图形状） | 48.2–84.4s 到可用 | ≤ 2.0s（4G + 4× CPU 降速） | Lighthouse / Performance 面板 |
| 首个瓦片请求发出 | 30.9–49.5s | ≤ 3.0s | DevTools Network 时间轴 |
| `/map` 路由首包 JS（gzip） | 基线待记录 | 较基线下降 ≥ 20% | `next build` 产物 + bundle 分析 |
| CLS | 未测 | ≤ 0.05 | Lighthouse |

说明：TTFB 与「预热」拆成两个指标——预热发生在后台，不参与任何请求的关键路径；若部署后 30s 内从未访问过地图接口，首次 `/map` 只会少 9 条 preload，不会变慢。

## 6. 风险与回滚

| 风险 | 缓解 | 回滚 |
| --- | --- | --- |
| SSR 误调用会出网的 `readUnminedMapMetadata`，TTFB 退化到秒级 | 新增 `peek` 同步 API；校验脚本用 mock `fetch` 的离线用例兜底；code review 检查项 | 移除 `page.tsx` 中的元信息读取，仅保留 preconnect |
| 骨架与真实布局尺寸不一致，出现跳动 | 骨架与 `.map-stage` 共用同一 CSS 变量与最小高度；纳入视觉回归截图 | 单文件回滚 `map-stage-skeleton.tsx` 与 loader 引用 |
| 9 张 preload 的坐标与客户端算法漂移 | 坐标换算抽到 `apps/web/lib/map-tile-coordinates.ts` 单点实现，双方共用 | 删除 preload 注入，preconnect 保留 |
| preload 的格式错误（webp/jpeg）造成 4xx 噪音 | 格式未知时不出 preload；依赖 06-A 热修后的候选链 | 删除 preload 注入 |
| 启动预热拖慢进程启动 | 预热为 `fire-and-forget`，不阻塞 `register()` 返回；失败只影响 preload 是否出现 | 注释 `instrumentation.ts` 内一行调用 |
| 分享依赖动态导入后首次点击变慢 | 点击前 `onMouseEnter`/`onFocus` 预取 | 恢复顶层 import（单行改动） |

## 7. 依赖与顺序

1. 步骤 1（共享坐标 + peek + 预热）独立可合，不改变线上行为。
2. 步骤 3 的 `preload` 必须排在 **06-A 格式热修**之后：格式仍可能回退 jpeg 时，preload 会放大 404 噪音。
3. `initialTileTemplate` 与 06-B 的「前端状态解耦」共用 `apps/web/components/map-stage.tsx:1861-1868`，建议同一 PR 或紧邻合并。
4. 步骤 5（拆包）与步骤 6（校验脚本）互不依赖，可并行。

## 8. 工作量估算

| 切片 | 人日 |
| --- | --- |
| 共享坐标 lib + peek/预热 + 离线单测 | 1 |
| 骨架 + CSS + 视觉核对 | 1.5 |
| SSR 注入（preconnect / preload / initial 模板） | 1.5 |
| 分享依赖拆包与体积对比 | 1 |
| 校验脚本 + 接入 CI | 1 |
| 合计 | **约 6 人日**（不含 06-A 前置修复） |
