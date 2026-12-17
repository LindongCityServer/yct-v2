# 雨城通 v2 地图与集成链路性能实测报告（只读）

- 被测对象：`https://yct.shangxiaoguan.top/map`（地图页；站点根 `/` 是运营首页，不含地图）
- 测试时间：2026-12-17 12:41–13:25（Asia/Shanghai），冷启动 4 次、同会话二次访问 1 次、交互 2 轮
- 测试方式：Playwright + 本机 Chrome 157（headless，1440×900，DPR 1），CDP 采集网络瀑布；仅 GET，不登录、不写数据、不压测
- 出网链路：沙箱统一出口代理 `127.0.0.1:18080`；实测有效带宽 **约 2–4 Mbps**（单连接下载 5.6 MB 字体耗时 17–29 s）
- 原始数据：`perf-audit/raw/run-*.json`；截图：`perf-audit/screens/`

> 结论先行：**首屏地图冷启动 48–84 s（4 次样本中位约 74 s），同一会话二次访问 8.3 s。** 主因不是接口慢，而是 **20.6 MB 首屏流量里 17.1 MB（83%）是三份未压缩的 HarmonyOS Sans SC TTF 字体**，它把 JS 分包、markers 接口和瓦片一起挤到后面；其次是 markers 582 KB 未压缩响应在主线程串行阻塞了瓦片模板应用；再次是瓦片层几乎没有 HTTP 缓存（上游无 `Cache-Control`，代理未启用且被中间件覆盖为 `no-store`）。

---

## 一、首屏时间线（冷启动，单位 ms）

| 指标 | 冷启动 A | 冷启动 B | 冷启动 C | 中位 |
|---|---:|---:|---:|---:|
| HTML TTFB | 1 221 | 470 | 7 142 | 1 221 |
| DOMContentLoaded | 1 390 | 1 630 | 7 898 | 1 630 |
| FCP（页面外壳首绘） | 1 876 | 2 112 | 8 352 | 2 112 |
| 地图数据接口波次开始 | 22 877 | 20 405 | 26 346 | 22 877 |
| markers 响应耗时 | 21 034 | 10 234 | 23 056 | 21 034 |
| **首个瓦片请求** | **43 989** | **30 868** | **49 473** | **43 989** |
| WebGL canvas 创建 | 69 646 | 48 475 | 76 995 | 69 646 |
| 首次 WebGL 绘制 | 70 306 | 49 259 | 78 182 | 70 306 |
| **地图影像可见（截图色方差判定）** | **84 177** | **63 347** | **84 402** | **84 177** |
| 网络基本静止 | 104 198 | 83 360 | 104 433 | 104 198 |
| 首屏总传输字节 | 20.64 MB | 20.62 MB | 20.62 MB | 20.62 MB |
| 主线程长任务累计 | 46 950 | 35 552 | 38 521 | 38 521 |

二次访问（同上下文、Service Worker 已接管）：FCP 1 652 ms、canvas 1 963 ms、**地图影像可见 8 321 ms**、总传输 **19.5 KB**（字体/Script/Stylesheet/177 张瓦片全部命中磁盘或 SW 缓存）。

首屏关键瀑布（冷启动 A，相对导航起点）：

```
1.2s  HTML 首包
1.3s  ├─ 3 × HarmonyOS Sans SC TTF 开始下载（5.6 MB / 5.6 MB / 5.6 MB）
      └─ 字体分别耗时 72.8s / 78.1s / 98.6s 才完成 ← 全程占满带宽
2.9s  第二批 JS 分块（22 941ms 才发出第三批：map-stage / three.js 相关 178 KB）
22.9s 地图数据接口波（5 个并行 + 2 个交运接口）
43.9s markers 582 KB 读完并解析完
44.0s 首批瓦片请求（2D 图层，56 张）
69.6s canvas 创建（178 KB 3D 分块耗时 44.6–46.7s 才下载完）
70.3s 首次 WebGL 绘制
84.2s 地图瓦片/建筑完整可见
```

## 二、首屏流量构成（冷启动 A，encoded 字节）

| 类型 | 请求数 | 字节 | 占比 |
|---|---:|---:|---:|
| Font（3 份 HarmonyOS TTF + 1 份图标 woff2） | 4 | 17 111 340 | **83.0%** |
| Image（177 张瓦片 + POI 图标） | ~240 | 1 538 923 | 7.5% |
| Fetch（业务 API JSON） | 33 | 1 109 026 | 5.4% |
| Script | 27 | 742 326 | 3.6% |
| Stylesheet | 10 | 122 589 | 0.6% |
| Document | 1 | 11 107 | 0.05% |
| **合计** | ~317 | **20 635 311** | 100% |

- 字体文件为 **TTF 全量字符集**（5.6 MB/份），未做 woff2、未子集化、未按 unicode-range 分片：`apps/web/app/styles/10-base.css:2-24`。
- 地图 3D 标签还会**显式等待字体**后才烘焙标签纹理：`apps/web/components/map-3d-scene.tsx:98-119`、`1641-1649`。`document.fonts.ready` 实测在 44.0–100.0 s 才 resolve。

## 三、瓦片链路：代理请求数、耗时与缓存命中

### 3.1 代理实际未被使用

4 次冷启动共发起 **708 次瓦片请求，`/api/map/tile-proxy` 命中 0 次**。线上 `tile-providers` 返回的首选源为 `safe-https-static`，模板直指上游静态站：

```
https://map.shangxiaoguan.top/tiles/zoom.{z}/{xd}/{yd}/tile.{x}.{y}.webp
```

即浏览器**跨域直连瓦片站**，代理层不在链路上（`apps/web/app/api/map/tile-providers/route.ts:31-40`、`apps/web/lib/map-tile-templates.ts:83-100`）。

### 3.2 上游瓦片响应头：无 Cache-Control

```
HTTP/1.1 200 OK
Content-Type: image/webp       Content-Length: 11900
Last-Modified: Sun, 13 Dec 2026 12:40:49 GMT
ETag: "6b1e9251-2e7c"
Access-Control-Allow-Origin: *
（没有 Cache-Control / Expires）
```

浏览器只能走启发式缓存（约 `10% × (Date − Last-Modified)`），实测命中率不稳定。

### 3.3 首屏瓦片（177 张 / 1.47 MB）

| 指标 | A | B | C |
|---|---:|---:|---:|
| 瓦片请求数 | 177 | 177 | 177 |
| 传输字节 | 1.47 MB | 1.47 MB | 1.47 MB |
| 单张耗时 p50 / max | 2 458 / 9 225 ms | 1 186 / 5 360 ms | 1 093 / 2 755 ms |
| 命中磁盘缓存 | 56（32%） | 56（32%） | 56（32%） |
| 其中 2D 图层（canvas 之前） | 56 | 56 | 56 |
| 其中 3D 图层（canvas 之后） | 121 | 121 | 121 |

> 56 次磁盘命中恰好等于 2D 图层提前请求的瓦片数：3D 图层复用了 2D 图层已下载的同 URL 瓦片，这是目前唯一的"缓存收益"。

### 3.4 代理路由自身的问题（实测）

| 请求 | 结果 |
|---|---|
| `tile-proxy?source=safe-https-static&…` | **404 `not_configured`**（仅 `fresh-http` / `unmined-static` 有模板） |
| `tile-proxy?source=fresh-http&…` | 200 webp，首页 13.77 s、二次 1.24 s；响应头 `cache-control: no-store, max-age=0, must-revalidate` |
| `tile-proxy?version=2026-07-18&…` | 200 jpeg，0.38 s，`public, max-age=31536000, immutable` + ETag（正常） |

`fresh-http` 分支本应输出 `public, max-age=300, stale-while-revalidate=3600`（`apps/web/app/api/map/tile-proxy/route.ts:211-236`），但被全局中间件覆盖成 `no-store`（`apps/web/proxy.ts:16-26`，放行条件只认带 `version` 的请求，见 `proxy.ts:45-50`）。结果是**代理瓦片 100% 不可缓存**，且路由内 `fetch(..., { cache: 'no-store' })`（`route.ts:69-72`）让服务端也零缓存，每张瓦片都回源。

### 3.5 格式回退导致的整层 404（实测命中一次）

2026-12-17 13:15Z 的一次冷启动中，`tile-providers` 返回的模板退化为 `.jpeg`，**177 张瓦片全部 404 并被 `ERR_BLOCKED_BY_ORB` 拦截，地图底图全空**；同一时段 curl 复测 10 次均返回 `.webp`。链路是：

- 元信息探测 3 s 超时即判定失败，失败结果负缓存 30 s：`apps/web/lib/unmined-map-metadata.ts:15-19`、`106-125`
- 失败后回退历史默认 `jpeg`：`unmined-map-metadata.ts:63-73`
- 站点实际只有 webp，`.jpeg` 返回 404（实测 `tile.0.0.jpeg` → 404，`tile.0.0.webp` → 200）

一次探测抖动即可让所有用户在该 30 s 窗口内看到空白底图。

## 四、markers 与 POI 接口在首屏耗时中的占比

### 4.1 接口数据（服务端侧，curl 5 次，已扣除 ~45 ms TLS）

| 接口 | 大小 | TTFB 中位 | TTFB 最大 | 压缩 |
|---|---:|---:|---:|---|
| `/api/map/markers` | **582 185 B** | 0.93 s | **3.79 s**（另观测到 13.66 s） | **无 gzip/br** |
| `/api/transit/overview?includePlanned=1` | 423 319 B | 0.86 s | 0.94 s | **无 gzip/br** |
| `/api/transit/station-details` | 33 796 B | 0.64 s | 1.31 s | 无 |
| `/api/map/poi-categories` | 6 081 B | 0.02 s | 0.64 s | 无 |
| `/api/map/tile-providers` | 1 029 B | 0.02 s | 0.02 s | 无 |
| `/api/map/player-locations` | 4 059 B | 0.02 s | 0.69 s | 无 |
| `/api/map/unmined-regions` | 18 449 B | 0.02 s | 0.02 s | 无 |

显式带 `Accept-Encoding: gzip, br` 请求 markers，响应仍 **无 `Content-Encoding`**：1.0 MB 业务 JSON 全程裸传。

### 4.2 首屏关键路径占比

- 地图数据接口波在 **20.4 / 22.9 / 26.3 s** 才开始（取决于 JS 分块下载完成时间）。
- 该波次内 markers 耗时 **10.2 / 21.0 / 23.1 s**，是 **wall-clock 的唯一决定性项**：`poi-categories` 2.4–9.7 s、`tile-providers` 1.7–6.9 s 均被它盖住，并行不等于可提前。
- **首个瓦片请求发生在 markers 响应完成后的 78 / 229 / 71 ms**（43 989 vs 43 911；30 868 vs 30 639；49 473 vs 49 402），三次完全一致。对照 `tile-providers` 完成时刻，瓦片被推迟 **8.7–17.7 s**。
- 代码原因：`apps/web/components/map-stage.tsx:1424-1472` 用 `Promise.all` 拿响应后，**串行 `await` 每个 `.json()`**（`tileResult.json()` → `markerResult.json()` → …），最后才统一 `setState` 应用瓦片模板。582 KB 的 markers body 因此阻塞了 1 KB 的瓦片模板生效。
- 量化结论：**首屏数据阶段 100% 的 wall-clock 由 markers 决定；markers 占首屏业务 API 字节的 53%，与 transit/overview 合计 92%。** POI 分类接口仅 6 KB，不是瓶颈，但同样被串行 `await` 绑定在 markers 之后。

## 五、连续平移/缩放后的请求行为

操作序列：地图中心 6 次拖拽（每次 140×90 px）+ 4 次滚轮放大（−400）+ 4 次滚轮缩小（+400），间隔 300–400 ms。

| 指标 | 冷启动 A | 冷启动 B | 冷启动 C | 二次访问（缓存热） |
|---|---:|---:|---:|---:|
| 瓦片请求数 | 1 455 | 1 501 | 1 497 | 1 296 |
| 唯一瓦片 URL | 797 | 797 | 797 | 797 |
| 命中磁盘缓存 | 706（48.5%） | 757（50.4%） | 753（50.3%） | 539（41.6%） |
| 传输字节 | 4.07 MB | 4.07 MB | 4.07 MB | 4.07 MB |
| 单张耗时 p50 / p90 | 1 662 / 4 952 ms | 7 849 / 11 026 ms | 7 854 / 9 753 ms | 223 / 1 600 ms |
| 主线程帧间隔 p50 | 533 ms（2 fps） | 533 ms | 517 ms | 533 ms |

- **逐级放大都整层重建**：请求落在 4 个层级（zoom 0/1/2/3），唯一瓦片 137 / 210 / 225 / 225 张，合计 797 张；总请求 1 296–1 501 次，即**同一 URL 平均被请求 1.6–1.9 次，最多 5 次**。
- 原因：`apps/web/components/map-3d-scene.tsx:2112-2200` 每 220 ms 就 `disposeGroup(groundGroup)` 全量重建地面瓦片网格，**没有 in-flight 去重**（`tileTextureCache` 只在 `onLoad` 后写入，未完成前会重复发起），叠加 3.4 节的无 `Cache-Control`，命中率只有 42–50%。
- **放大后地面空白**：截图 `screens/coldcold-03-after-zoomin.png` 显示 4 次放大后建筑与标签在、地面瓦片全白，需等新层级瓦片补齐（p50 数秒）才恢复。
- **404 图标风暴**：每轮交互触发 `/api/material-symbols/location_on` **404 共 45–61 次**（`apps/web/components/ui/material-symbol.tsx:32-38` 对未收录图标逐个探测，失败无负缓存；`public/material-symbols/outlined/` 下确实没有该资源）。
- **轮询叠加**：`/api/map/player-locations` 每 10 s 一次（`apps/web/components/map-stage.tsx:1505-1532`），负载下出现过单请求 **46.3 s**、与下一轮重叠排队；`/api/operations/server-status` 同期出现 40.3 s 单请求。

## 六、瓶颈定位（按影响排序）

| # | 瓶颈 | 量化证据 | 代码位置 |
|---|---|---|---|
| 1 | 3 份 5.6 MB TTF 字体占 83% 带宽，且地图显式等待字体 | 17.1 MB / 20.6 MB；字体 1.3 s 开始、72–99 s 结束；`fonts.ready` 44–100 s | `app/styles/10-base.css:2-24`；`components/map-3d-scene.tsx:98-119,1641-1649` |
| 2 | markers 582 KB 无压缩 + 串行 `await` 锁住瓦片模板 | 首瓦片紧随 markers 完成（+71~229 ms），被推迟 8.7–17.7 s；markers TTFB 0.8–3.8 s | `components/map-stage.tsx:1424-1472` |
| 3 | 瓦片零 HTTP 缓存：上游无 `Cache-Control`、代理未启用、代理被 `no-store` 覆盖 | 交互 1 296–1 501 次请求 / 4.07 MB，命中 42–50%；同 URL 最多 5 次 | `app/api/map/tile-proxy/route.ts:69-72,211-236`；`apps/web/proxy.ts:16-26,45-50` |
| 4 | 瓦片层 220 ms 全量重建、无 in-flight 去重 | 4 个层级各 137–225 张，重复请求 1.6–1.9× | `components/map-3d-scene.tsx:2112-2200` |
| 5 | 业务 JSON 无压缩、无缓存头；服务端偶发抖动 | 1.0 MB JSON 裸传；`/map` 单次 >40 s 无响应、markers 13.66 s | `app/api/map/*/route.ts` + 中间件统一下发 `no-store` |
| 6 | uNmINeD 格式探测失败 → 回退 jpeg → 整层 404 | 177/177 瓦片 `ERR_BLOCKED_BY_ORB`，底图全空 | `lib/unmined-map-metadata.ts:15-19,63-73`；`app/api/map/tile-providers/route.ts:31-40` |
| 7 | 404 图标探测风暴 | 45–61 次/交互轮 | `components/ui/material-symbol.tsx:32-38,59-70` |
| 8 | 10 s 轮询无超时/去重 | 单请求 46.3 s、请求叠加 | `components/map-stage.tsx:1505-1532` |

## 七、优先级与建议（含预期收益）

### P0 — 阻断级（直接决定首屏能否可用）

1. **字体 woff2 化 + 子集化 + 不阻塞地图**
   - 3 × 5.6 MB TTF → woff2 子集（常用汉字 3 500 字）预计 **1.5–2.5 MB**，按当前 3 Mbps 可省 **30–35 s**；同时给 `font-display: swap` 之外再加 `size-adjust` 兜底。
   - `ensureProjectFontsLoaded` 加 300–500 ms 超时降级（先用系统字体烘焙标签，字体到达后已实现 `invalidateAllTextureCaches()` 重建）。
2. **markers 瘦身 + 解除串行依赖**
   - 改为并行 `Promise.all([r.json(), …])`，或让 `setTileResponse` 先落地（单点改动即可把首个瓦片提前 9–18 s）。
   - 响应启用 gzip/br（582 KB → 约 70–90 KB）、加 `ETag`/`Cache-Control: private, max-age=60`，支持 bbox 裁剪或分页。

### P1 — 高（决定交互是否可用、是否稳定）

3. **瓦片缓存三件套**
   - 上游或代理统一加 `Cache-Control: public, max-age=86400, immutable`（静态瓦片可长期缓存）；
   - `proxy.ts` 放行 `tile-proxy`（去掉 `version` 限制），让代理的 `max-age=300` 生效；
   - 客户端加内存 LRU + in-flight 去重（同一 URL 只发一次），并把全量 `disposeGroup` 改为增量复用。
   - 预期交互瓦片请求下降 **50–80%**，4.07 MB → <1 MB。
4. **服务端压缩与缓存**：Next Route 输出统一 br/gzip（`Content-Encoding` 目前完全缺失），markers 快照服务端缓存 30–60 s；同步排查 `/map` 偶发 >40 s 无响应。
5. **格式回退加固**：探测失败时不要直接改模板；先用 HEAD 探测 `.jpeg`/`.webp` 是否存在，或将负缓存缩短到 3–5 s 且只影响探测本身。

### P2 — 中

6. `MaterialSymbol` 对 404 结果做负缓存（当前每次挂载都探测），补齐 `location_on` / `person_pin_circle` 静态资源。
7. `player-locations` 与 `server-status` 轮询加 3–5 s 超时、失败退避、页面不可见暂停、上一轮未完成不叠加。
8. 缩放/平移期间保留上一层级瓦片作为占位（当前放大后地面全白数秒），并对 `refreshTiles` 加 120–200 ms 防抖合并。

### P3 — 低

9. 补 RUM：LCP 在本次全部采集为 `null`（画布不计入 LCP），建议上报 `canvas.firstDraw`、`firstTileVisible`、`tileCacheHitRate` 三个自定义指标，用真实用户数据校验本次结论。

## 八、测量限制（结论适用范围）

1. **带宽**：沙箱出口实测 2–4 Mbps（单连接 0.28–0.47 MB/s），低于国内宽带用户。绝对秒数偏悲观，需按 `字节 ÷ 带宽` 折算；**占比、请求次数、字节数、缓存命中率为与带宽无关的可靠结论**。
2. **渲染**：headless + SwiftShader 软件 WebGL，帧间隔（533 ms）与长任务偏大，不能代表真实 GPU 设备；瓦片纹理烘焙的 CPU 成本需在真机复测。
3. **登录态**：未登录，`/api/account/locale-preference` 返回 401（预期），不影响地图链路。
4. **采样**：冷启动 4 次样本（3 次有效 + 1 次格式回退异常样本）+ 1 次二次访问；服务端 TTFB 每接口 5 次 curl 采样；站点在 12:45–13:20 期间出现 2 次 `/map` >40 s 无响应，属实测抖动，已计入"服务端稳定性"结论。

## 九、复现与数据

| 文件 | 内容 |
|---|---|
| `perf-audit/raw/run-coldA.json` / `run-coldB.json` / `run-coldC.json` | 3 次冷启动全量 CDP 请求、时间线、长任务、交互 |
| `perf-audit/raw/run-warm.json` | 同会话二次访问（SW 接管）+ 交互 |
| `perf-audit/raw/run-X.json` | 瓦片格式回退（.jpeg 全 404）异常样本 |
| `perf-audit/raw/summary.json` | 上表数值的机器可读汇总 |
| `perf-audit/screens/coldcold-01-first-screen-map.png` | 冷启动首屏完整渲染（84 s） |
| `perf-audit/screens/coldcold-03-after-zoomin.png` | 连续放大后地面空白 |
| `perf-audit/screens/warmrun-02-warm-map.png` | 二次访问 8.3 s 时的地图 |

复现脚本（临时目录，未入库）：`/tmp/perf/measure2.mjs`，env：`BASE/TARGET_PATH/MODE/OUT/SHOT_DIR/WARM/INTERACT/MAX_WAIT`。
