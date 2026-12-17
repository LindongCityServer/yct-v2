> 路径约定：本文所有路径均为仓库相对路径（相对 yct-v2 根），不使用本机绝对路径。
> 拆分说明：本文为 06-B（改造），由原「markers 与瓦片解耦」草稿独立成篇，可单独发布；阻断前置见 06-A（`tiles-format-hotfix.md`）。

# Issue 06-B：markers（582KB）与瓦片串行耦合，瓦片链路无缓存、代理空转

- 仓库：yct-v2
- 严重级别：高
- 建议标签：`perf`、`map`、`api`、`caching`
- 影响面：`/map` 首屏、`/api/map/markers`、`/api/map/tile-providers`、`/api/map/tile-proxy`、Service Worker 瓦片策略
- 前置：06-A 已合入
- 预估：**约 7.5 人日**（与 06-A 的 1 人日、缓冲 1 人日合计约 9.5 人日；原 10 人日中的探测异步化已移交 05）

## B1. 现状与实测证据

| 指标 | 实测 |
| --- | --- |
| markers 响应体 | 582KB，无压缩 |
| 瓦片被 markers 推迟 | 8.7–17.7s |
| 单次冷启动瓦片请求数 | 177（总计 708） |
| 瓦片代理命中 | 0（全部直连 `map.shangxiaoguan.top`） |
| 交互后瓦片缓存命中 | 42–50%（同一 URL 最多 5 次） |
| 上游瓦片响应头 | 有 `ETag`/`Last-Modified`，**无 `Cache-Control`** |
| 上游 markers 压缩空间 | 348,231B identity → 23,405B gzip（93.3%） |

## B2. 根因（文件 / 函数）

### C1 前端串行 await，瓦片模板排在 582KB JSON 解析之后

`apps/web/components/map-stage.tsx:1424-1472`：1424-1443 五个请求虽 `Promise.all` 并行发出，但 1445-1453 依次 `await *.json()`（其中 markers 为 582KB），`setTileResponse` 在 1456 行、`setLoadStatus('ready')` 在 1463-1472 行。`tileTemplate` 完全来自 `tileResponse`（1813-1868），`visibleTiles` 又要求 `tilesVisible && tileTemplate`（4034-4061）→ markers 的下载+解析时间 1:1 变成瓦片空白，与实测 8.7–17.7s 推迟一致。

### C2 markers 接口重且不可缓存

`apps/web/app/api/map/markers/route.ts`：48-67 每请求读 7 个数据源；70-105 做合并/翻译/关系注入；331-416 对每条 `transit-line` 重建道路图与投影（不随 provider 快照缓存）；**122 行 `await writePublicMapMarkerSnapshot(response)`** 每请求把约 582KB 落盘（`apps/web/lib/map-marker-public-snapshot-store.ts:26-45`）且阻塞响应；响应无 `Cache-Control`/`ETag`，`createApiMeta` 的 `generatedAt` 每请求变化（`apps/web/lib/api-meta.ts:3-8`），整包哈希做 ETag 不成立。

### C4 瓦片链路无缓存、代理空转（C3 格式问题由 06-A 处理；元信息读取接口由 05 提供）

- 默认源直连上游：`apps/web/app/api/map/tile-providers/route.ts:66-82`；代理模板只用于 `fresh-http`（84-90）与历史版本（`apps/web/components/map-stage.tsx:1863-1865`）→ 708 次请求代理命中 0。
- 上游瓦片无 `Cache-Control` → 浏览器只能启发式缓存 → 命中 42–50%，同 URL 最多 5 次。
- 跨源瓦片被 SW 跳过：`apps/web/public/sw.js:119-122`（`url.origin !== self.location.origin` 直接 return）。
- 代理内部无缓存、无合并：`apps/web/app/api/map/tile-proxy/route.ts:68-92` 每次 `fetch(..., { cache: 'no-store' })`；`resolveSourceTemplate` 对 `unmined-static` 还会再读一次元信息（201-205）。
- 元信息读取不阻塞响应、启动预热、SSR 初值这三项能力由 **05** 交付（`peekUnminedMapMetadata` / `warmUnminedMapMetadata` / `initialTileTemplate`）；06-B 只消费，不在本 issue 内重复实现或改造探测时序。

## B3. 文件 owner（评审要求）

| 文件 / 能力 | Owner issue | 06-B 的动作 |
| --- | --- | --- |
| `apps/web/proxy.ts`（`no-store` 白名单） | **01** | 只提交需求与验收口径，不改文件；`/api/map/*` 只读 GET 白名单由 01 落地 |
| `deploy/nginx/*`（gzip / `Vary`） | **01** | 只提交需求，不改文件 |
| HTTP/2 vhost | **07** | 不涉及；瓦片同源并发收益以 07 为前提，不计入 06-B 交付 |
| `apps/web/app/api/map/tile-proxy/route.ts` | 06-B | **仅代理内部**：LRU、in-flight 合并、`Cache-Control`/`ETag` 透传、`Server-Timing` |
| `apps/web/app/api/map/tile-providers/route.ts` | 06-B | **仅切换默认静态源到代理模板**；元信息读取改为调用 05 的 `peekUnminedMapMetadata()` |
| `apps/web/lib/unmined-map-metadata.ts`、`apps/web/lib/map-tile-templates.ts` | 06-A（格式逻辑） | 06-B 只调用现有函数，不新增 `peek`/`warm` |
| `apps/web/lib/unmined-map-metadata.ts`（`peek` / `warm`） | **05** | 只消费，不定义 |
| `apps/web/instrumentation.ts`（启动预热） | **05** | 不涉及 |
| `initialTileTemplate` prop / SSR 注入 | **05** | 只消费入参，不重复定义 owner |
| `apps/web/lib/map-tile-cache.ts`（新增） | 06-B | 代理内部 LRU 实现 |
| `apps/web/app/api/map/markers/route.ts`、`apps/web/app/api/map/markers/summary/route.ts` | 06-B | 瘦身接口、ETag/304、落盘去阻塞 |
| `apps/web/components/map-stage.tsx` | 06-B（初值契约归 05） | 状态解耦、瓦片渲染属性；`initialTileTemplate` 由 05 定义，06-B 只消费 |
| `apps/web/public/sw.js` | 06-B（瓦片策略） | 新增瓦片缓存分支；上线前须与 01 对齐缓存键 |

## B4. 瓦片代理内存预算（按实测重算）

原稿写「512 张 / 128MB」不成立，重算如下：

- 实测单张 webp 瓦片 `Content-Length: 11900` ≈ **11.9KB**（未压缩，落盘为原始字节，不做解码）。
- 512 张 × 11.9KB ≈ **6.1MB**，不是 128MB。
- 128MB ÷ 11.9KB ≈ **10,750 张**，约为当前单屏 177 张的 60 倍，属于明显过量。
- 参照：单屏 177 张 × 11.9KB ≈ 2.1MB；一次冷启动 708 张 ≈ 8.4MB。

结论与选型：

- 缓存按**字节预算**管理，不按固定张数：默认上限 **32MB**（≈ 2,690 张），另设张数上限 **4,096** 兜底防止小块碎片。
- 预留约 20% 结构开销（`Map` 键、`Buffer` 头、淘汰链表）→ 32MB 预算对应有效载荷约 26.8MB。
- 可用 `YCT_TILE_PROXY_CACHE_BYTES` 覆盖，默认 32MB；命中率不达标时按 2 倍递增，而非直接跳到 128MB。
- 淘汰策略：LRU by bytes；命中时把条目移到队尾，不重新分配 buffer。

## B5. 改动范围

| 文件 | 改动 |
| --- | --- |
| `apps/web/components/map-stage.tsx` | 拆 5 个接口为独立 state 与独立 effect；`loadStatus` 拆 `tileStatus/markerStatus/categoryStatus`；`tileTemplate` 优先消费 05 传入的 `initialTileTemplate`；img 补 `loading="lazy" decoding="async"`、中心 9 张 `fetchpriority="high"` |
| `apps/web/app/api/map/markers/summary/route.ts`（新增） | 只返回 `id/label/categoryId/symbolIcon/accentColor/x/z/transitOperationStatus`；`Cache-Control: public, max-age=30, stale-while-revalidate=300` |
| `apps/web/app/api/map/markers/route.ts` | 抽 `buildMergedMarkerSnapshot()`；加 `ETag` + `If-None-Match` → 304（哈希只覆盖 snapshot，不含 `meta.generatedAt`）；落盘改为「快照变化才写 + 不阻塞响应」 |
| `apps/web/app/api/map/tile-proxy/route.ts` | 接入 `map-tile-cache`：LRU + 同 URL in-flight 合并；透传 `ETag`/`Last-Modified`；保留现有 `Cache-Control: public, max-age=300, stale-while-revalidate=3600`（211-236）；加 `Server-Timing` |
| `apps/web/lib/map-tile-cache.ts`（新增） | 字节预算 LRU（默认 32MB / 4,096 张），键为 `url + etag` |
| `apps/web/app/api/map/tile-providers/route.ts` | 默认静态源改用 `buildMapTileProxyTemplate('unmined-static')`；元信息读取调用 05 的 `peekUnminedMapMetadata()`，探测时序不在本 issue 改 |
| `apps/web/public/sw.js` | 新增 `/api/map/tile-proxy` 的 cache-first 分支（条数上限约 600 + activate 清理），缓存名纳入 `YCT_CACHE_PREFIX` |
| `scripts/checks/verify-map-tile-proxy-cache.mjs`（新增） | 断言代理二次请求不再回源、`Server-Timing` 出现、LRU 不超预算 |

## B6. 实施步骤

1. **前端解耦**：拆 `loadMapData`（1414-1491）为 5 个 effect；`loadStatus` 三态化；`/api/map/unmined-regions` 与 `tileTemplate` 并行（4225-4254）。此步不依赖其他 issue。
2. **markers 瘦身**：先加 `summary`，前端首屏改用 summary；全量接口保留并加 ETag/304；落盘去阻塞。
3. **代理内部缓存**：实现 `map-tile-cache`，接 LRU + in-flight；用 `Server-Timing` 暴露 `hit`/`miss`/`upstream`。
4. **模板切换**：`tile-providers` 默认源切代理；元信息读取改用 05 的 `peek`（探测时序与预热由 05 交付，本 issue 不改）。
5. **SW 瓦片策略**：加 cache-first 分支；上线前 spike 验证「Cache API 是否接受带 `no-store` 的响应」（若 01 尚未放行 `proxy.ts`，此条为前置条件）。
6. **联合验收**：与 01 一起核对白名单、gzip；与 07 一起记录 h2 下的并发表现（仅记录，不作 06-B 门槛）。

## B7. 量化验收指标

| 指标 | 当前 | 目标 | 采集方式 | 依赖 |
| --- | --- | --- | --- | --- |
| 首个瓦片请求发出 | 30.9–49.5s | ≤ 3.0s | DevTools Network | 06-B + 05（预连接） |
| 瓦片首屏实际渲染 | 未单独测 | ≤ 6.0s | Performance 面板 | 06-A |
| 单次冷启动瓦片请求数 | 177 | ≤ 60 | Network 过滤 `tile` | 无 |
| 同一瓦片 URL 重复请求 | 最多 5 次 | ≤ 1 | Network 去重 | 01 白名单 + SW |
| 服务端瓦片回源率 | 每次请求 1 次回源 | 同 URL 二次请求回源 0 | `Server-Timing` | 仅 06-B |
| 浏览器层瓦片命中 | 42–50% | ≥ 90% | Network | 01 交付白名单后 |
| markers 全量传输 | 582KB 无压缩 | ≤ 120KB gzip | `curl -H 'Accept-Encoding: gzip'` | 01（gzip） |
| markers/summary 传输 | 不存在 | ≤ 80KB gzip | 同上 | 01（gzip） |
| `/api/map/markers` TTFB p95 | 含 582KB 落盘 | ≤ 400ms | 50 次串行采样 | 无 |
| `/api/map/tile-providers` TTFB p95 | 含 3s 探测 | ≤ 100ms | 50 次采样 | 05（peek/预热） |
| 代理内存占用 | 无缓存 | ≤ 32MB（≈2,690 张） | `/api/map/tile-proxy` 内部计数 | 无 |

降级口径：若 01 未交付 `proxy.ts` 白名单与 nginx gzip，则「浏览器层命中 ≥ 90%」「markers ≤ 120KB gzip」转为联合验收项，06-B 单独交付时只对前四项与「服务端回源率」「代理内存」负责。

## B8. 风险与回滚

| 风险 | 缓解 | 回滚 |
| --- | --- | --- |
| 同源代理放大带宽（单张 11.9KB × 60 张 ≈ 714KB/次） | 32MB LRU + SW 缓存，使每个瓦片只回源一次；压测单机 QPS | 恢复直连模板（`tile-providers` 单行） |
| 32MB 内存在高并发下被放大 | 进程级单例 LRU（非按请求），字节预算硬上限 | 下调 `YCT_TILE_PROXY_CACHE_BYTES` |
| ETag/304 写错导致地图长期不更新 | ETag 覆盖 `snapshot.fetchedAt`；不使用 `immutable`；当前瓦片保持 300s | 移除 ETag，回退无条件 200 |
| summary 与全量不一致 | 由同一 `mergedSnapshot` 派生 + 一致性用例 | 前端回退全量接口 |
| SW 缓存了 404/透明瓦片 | 仅缓存 `status === 200` 且 `Content-Type: image/*`；加条数上限与版本清理 | 下线 SW 瓦片分支（`sw.js` 单 PR 回滚） |
| 与 01/07 的改动冲突 | owner 表已固化；`proxy.ts`、nginx、h2 不在本 issue 改动范围 | 按 owner 回滚各自文件 |

## B9. 依赖与顺序

1. **06-A** 先合（格式正确），否则 06-B 的所有缓存都在缓存错误内容。
2. **05** 提供 `peekUnminedMapMetadata()` / 启动预热 / `initialTileTemplate`；06-B 只消费，不重复实现（对应 B3 owner 表）。
3. 步骤 1（前端解耦）可与 01、05 并行，不依赖外部交付。
4. 步骤 4 的模板切换依赖 05 的 `peek`；SW 分支依赖 **01** 的 `proxy.ts` 白名单；01 未交付前只做步骤 1–3。
5. `apps/web/proxy.ts`、`deploy/nginx/*` 由 01 改；h2 vhost 由 07 改；06-B 不改这些文件。
6. `apps/web/components/map-stage.tsx:1861-1868` 的初值契约由 05 定义，06-B 只消费；两 issue 同文件，建议 05 先合或同 PR。

## B10. 工作量估算

| 切片 | 人日 |
| --- | --- |
| 前端状态解耦（步骤 1） | 1.5 |
| markers summary + ETag/304 + 落盘去阻塞（步骤 2） | 2 |
| 代理内部 LRU / in-flight / Server-Timing（步骤 3） | 2 |
| 模板切换（步骤 4，探测时序由 05 负责） | 0.5 |
| SW 瓦片策略 + spike（步骤 5） | 1 |
| 校验脚本与回归（`map:tiles` / `map:measure` / `map:navigation`） | 0.5 |
| 合计 | **约 7.5 人日** |
| 06-A | 1 人日 |
| 缓冲 | 1 人日 |
| 总计 | **约 9.5 人日** |

## B11. 证据复现命令

```bash
# 上游瓦片无 Cache-Control、体积基准
curl -sI https://map.shangxiaoguan.top/tiles/zoom.0/0/0/tile.0.0.webp
# 单张 11900B → 512 张 ≈ 6.1MB；128MB ≈ 10750 张

# markers 压缩空间
curl -s -o /dev/null -w 'identity=%{size_download}\n' -H 'Accept-Encoding: identity' \
  https://map.shangxiaoguan.top/custom.markers.js
curl -s -o /dev/null -w 'gzip=%{size_download}\n' -H 'Accept-Encoding: gzip, br' \
  https://map.shangxiaoguan.top/custom.markers.js
```
