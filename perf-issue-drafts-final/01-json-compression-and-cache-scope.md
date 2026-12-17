# [高] JSON 接口未启用压缩，且全局 no-store 覆盖了所有接口自己的缓存策略

- 仓库：`yct-v2`
- 范围：`apps/web/proxy.ts`、`apps/web/next.config.mjs`、公开只读 API Route Handler、`deploy/nginx/*`
- 类型：性能 / 传输体积 / HTTP 缓存
- 状态：本地草稿，未发布 GitHub、未建分支、未改源码

## 0. 一句话结论

当前压缩在 **Next 应用层与 nginx 反代层都没有被显式配置并验证**；同时 `proxy.ts` 对除 `/api/v1/public` 外的全部 API 强制 `no-store`，把 `search/wiki` 的 `s-maxage=300` 等接口级缓存全部覆盖。结果是大 JSON 每次全量未压缩传输，且浏览器/共享缓存完全不可用。建议**由 nginx 反代层独占压缩公开只读 API**，应用层只负责收窄 no-store 白名单并给每个接口写明缓存策略。

## 1. 现状与实测证据

### 1.1 实测数据

同批探针共覆盖 20 个 JSON GET 接口，全部没有 `Content-Encoding`。其中三个大接口：

| 接口 | 未压缩 | gzip 后 | 降幅 | 压缩比 |
|---|---:|---:|---:|---:|
| 地图 markers | 582 KB | 107 KB | 81.6% | 5.44× |
| transit overview 类 | 423 KB | 45 KB | 89.4% | 9.4× |
| travel schedules 类 | 471 KB | 21 KB | 95.5% | 22.4× |
| 三项合计 | 1476 KB | 173 KB | 88.3% | 8.53× |

> 说明：本表字节数来自已完成实测；20 个接口的完整 CSV 建议作为本 issue 的第一条附件。实施前用第 5.0 节的探针重新采样一次作为基线。

其他观测：

- `GET /api/search/wiki?q=...` 代码中设置了 `public, max-age=60, s-maxage=300, stale-while-revalidate=600`（`apps/web/app/api/search/wiki/route.ts:21`），线上实际被覆盖为 `no-store`。
- `GET /api/map/unmined-regions` 设置了 `public, max-age=300, stale-while-revalidate=3600`（`apps/web/app/api/map/unmined-regions/route.ts:42-46`），同样被覆盖。
- 连图片类接口也被覆盖：`/api/image-placeholder` 在注释里已明确写了“proxy.ts 会统一给 API 加上 no-store，这里设置短缓存只作为直连部署时的兜底”（`apps/web/app/api/image-placeholder/route.ts:17-20`）。

### 1.2 部署链路

- Next 16（`apps/web/package.json` 声明 `next: ^16.2.9`），`output: 'standalone'`（`apps/web/next.config.mjs:13`），由 `apps/web/server.js` 运行（`docs/DEPLOYMENT.md:23-26`、`:117-127`、`:398`）。
- nginx 将 `/` 与 `@yct_root_app` 反代到 `http://127.0.0.1:3300`（`deploy/nginx/yct-root-locations.conf:50-63`）。
- 该 nginx include 中没有任何 `gzip` / `gzip_types` / `gzip_proxied` 指令；仓库全局搜索也没有生产 gzip 配置（仅文档中提到概念）。

## 2. 根因

### 2.1 压缩：没有任何一层被显式配置和验证（主因）

1. **应用层**：`apps/web/next.config.mjs:12-65` 没有设置 `compress`，也没有为 `/api/*` 配置压缩相关 header。Next 的默认 gzip 主要覆盖 `next start`/custom server 渲染内容与静态文件；实测这批 Route Handler 的 JSON 响应没有 `Content-Encoding`，说明默认行为没有覆盖到它们（或在上游被绕过）。
2. **反代层**：`deploy/nginx/yct-root-locations.conf:50-63` 只做了 `proxy_pass`，没有 `gzip on`、`gzip_types application/json`、`gzip_proxied any`、`gzip_vary on`。因此 nginx 也不会补上压缩。
3. `proxy.ts` 设置的是 `no-store`，**不是** `no-transform`（`apps/web/proxy.ts:24`），所以它不是压缩缺失的原因；压缩缺失是两层都没有配置。

结论：这是“配置缺口”，不是某个函数 bug。修复必须明确选一层作为压缩责任方。

### 2.2 no-store：`proxy.ts` 的全局兜底覆盖了接口级策略（主因）

`apps/web/proxy.ts:16-26`：

```ts
if (
  !isAiPublicSurface &&
  !isMapTileProxySurface(request) &&
  (isServiceWorker || (...非静态资源...))
) {
  response.headers.set('Cache-Control', 'no-store, max-age=0, must-revalidate');
  response.headers.set('Pragma', 'no-cache');
}
```

- 例外只有三类：`/api/v1/public/*`（`proxy.ts:31-43`）、带 `version` 参数的瓦片代理（`proxy.ts:47-50`）、静态资源与 `sw.js`。
- 其余所有 `/api/*` 都在 `proxy.ts:24` 被强制 `no-store`。实践观察是 **middleware 设置的 header 会覆盖 Route Handler 自己设置的 `Cache-Control`**，所以 `search/wiki`、`unmined-regions`、`tile-proxy`（无 version 时）、`image-placeholder`、`material-symbols/[iconName]` 的缓存策略全部失效。
- 这等于用“全局最保守策略”替代了逐接口分级，导致公开只读接口也无法被浏览器或共享缓存复用，直接放大了 2.1 的传输问题。

### 2.3 为什么不在 `proxy.ts`/Edge middleware 里做 gzip

- Middleware 运行在 Edge 语义下，压缩大响应需要整体缓冲并改写流，增加 TTFB 和内存峰值。
- 与 `no-store` 白名单、`Vary`、`Content-Length` 组合容易出错，且会与 Next 自带压缩产生二次压缩风险。
- 该层拿不到“公开/私有”的完整语义，安全边界不如 nginx 的 location 明确。

因此压缩责任放在 nginx；应用层只负责缓存策略。

## 3. 具体改动范围

### 3.1 文件清单

| 文件 | 改动 |
|---|---|
| `deploy/nginx/yct-root-locations.conf`（或生产 server block） | 新增公开只读 API 的 `location`，在该 location 内开启 gzip |
| `apps/web/lib/api-cache-policy.ts`（新增） | **唯一策略表**：路径 + method → 缓存策略、条件缓存前置条件；导出 `resolveApiCachePolicy()`、`listPublicApiPrefixes()` |
| `apps/web/proxy.ts` | 用策略函数替换 `:16-26` 的一刀切；公开只读 GET/HEAD 不再写 `Cache-Control` |
| 约 20 个公开只读 Route Handler | 通过共享 helper 从策略表读取并写入 `Cache-Control`（见 3.3 表） |
| `apps/web/app/api/map/poi-submission-images/[imageId]/route.ts` | 增加投稿状态门禁：仅已发布公开投稿可 `immutable`，其余 404 + `no-store`（见 3.4） |
| `apps/web/lib/poi-submission-store.ts`（或相邻读模型） | 提供 `imageId/publicPath → 是否被已发布公开投稿引用` 查询；复用 `listPublishedPublicPoiSubmissions()`（`:29-34`）与 `normalizePoiImageUrls()`（`:150`） |
| `scripts/generate-nginx-cache-policy.mjs`（新增） | 从策略表生成 nginx 公开前缀 include，`--check` 防止三处白名单漂移 |
| `deploy/nginx/yct-api-cache-locations.conf`（新增，生成物） | 由脚本生成，不手写；被 `yct-root-locations.conf` include |
| `scripts/checks/verify-api-cache-policy.ts`（新增） | 表驱动测试：公开/私有/例外路径、条件缓存的投稿状态矩阵 |
| `docs/DEPLOYMENT.md` | 补 gzip 与缓存策略的部署验收说明 |

### 3.2 必须保留 `no-store` 的接口（私有/实时/写操作）

按前缀保留，继续走 `proxy.ts:24`：

- 身份与会话：`/api/auth/*`、`/api/account/*`、`/api/account/ride-code`、`/api/auth/ldpass/*`
- 管理后台：`/api/admin/*`（含 token、角色、审核、数据集、班次修订）
- 内部任务与回调：`/api/internal/*`、`/api/analytics/collect`
- 用户内容与素材：`/api/materials/*`（草稿、导出、分享链接、预览）、`/api/map/share-links`、`/api/map/poi-submissions`、`/api/map/poi-submission-images/upload`
- 助手与机器人：`/api/assistant/*`、`/api/mcp`、`/api/qq-bot/*`、`/api/telegraph/*`
- 实时位置与导航：`/api/map/player-locations`、`/api/map/navigation/live-location`、`/api/map/navigation-plan`、`/api/map/navigation/replan`
- 交易与票务：`/api/travel/ticketing/orders*`、`/api/travel/ticketing/journeys`、`/api/travel/ticketing/availability`
- 运维与告警：`/api/health`、`/api/operations/server-status`、`/api/operations/reminders`、`/api/operations/poi-messages/*`、`/api/operations/validate-content`
- 随机/一次性输出：`/api/map/random-poi`（随机结果不能被缓存复用）
- 全局主题计划：`/api/theme/ldpass` 当前所有分支都调用 `markResponseNoStore`（`apps/web/app/api/theme/ldpass/route.ts:22`、`:40`、`:42`），保持 `no-store`。服务端已有 60s 主题计划缓存（`route.ts:15`），源站成本可控；若未来要公开缓存，必须先移除 `markResponseNoStore`、确认响应不含用户态，并补 `Cache-Control` 断言与双账号验证。

**判断规则**：只要响应可能携带 Cookie/Authorization 派生数据、用户身份、写操作结果、实时库存/位置、或每次结果应不同的随机值，就必须 `no-store`。

### 3.3 改为公开缓存的接口与目标策略

| 接口 | 目标 `Cache-Control` | 依据 |
|---|---|---|
| `/api/map/markers` | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | 源快照已有 60s 进程缓存（`app/api/map/markers/route.ts:46`） |
| `/api/map/administrative-areas` | `public, max-age=300, s-maxage=900, stale-while-revalidate=3600` | 发布型行政数据 |
| `/api/map/poi-categories` | 同上 | 5 分钟进程缓存（`lib/poi-categories.ts:11`） |
| `/api/map/tile-providers` | 同上 | 配置型数据 |
| `/api/map/spatial-profile` | 同上 | 发布型地图参数 |
| `/api/map/unmined-regions` | 保留接口现有 `300/3600` | `route.ts:42-46` |
| `/api/map/tile-proxy` | 保留接口现有 `public, max-age=300, swr=3600` | `route.ts:217`；目前只有带 `version` 时才被豁免 |
| `/api/transit/overview` | `public, max-age=30, s-maxage=60, stale-while-revalidate=120` | 进程缓存 30s（`lib/transit-data.ts:28`） |
| `/api/transit/legacy-overview` | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | 历史只读数据 |
| `/api/transit/network-health` | `public, max-age=300, s-maxage=900, stale-while-revalidate=3600` | 重计算，见同批草稿 2 |
| `/api/transit/station-details` | `public, max-age=300, s-maxage=900, stale-while-revalidate=3600` | 发布型站点详情 |
| `/api/transit/service-notices` | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | 公告型数据 |
| `/api/transit/mode-profiles` | `public, max-age=300, s-maxage=900, stale-while-revalidate=3600` | 配置型数据 |
| `/api/transit/screen` | `public, max-age=30, s-maxage=60, stale-while-revalidate=120` | 进程缓存 30s（`lib/transit-screen.ts:17-19`） |
| `/api/travel/schedules` | `public, max-age=30, s-maxage=60, stale-while-revalidate=120` | 查询缓存 30s（`lib/travel-schedules.ts:43-45`） |
| `/api/travel/journeys` | `public, max-age=30, s-maxage=60, stale-while-revalidate=120` | 由班次快照推导 |
| `/api/travel/holiday-calendars` | `public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400` | 年度数据，极少变化 |
| `/api/services/entries` | `public, max-age=300, s-maxage=900, stale-while-revalidate=3600` | 发布型服务目录 |
| `/api/operations/feed` | `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | 公开运营内容 |
| `/api/operations/legacy-assets` | `public, max-age=300, s-maxage=900, stale-while-revalidate=3600` | 资产清单 |
| `/api/settings/bootstrap` | `public, max-age=300, s-maxage=900, stale-while-revalidate=3600` | 全局引导配置，不含用户数据 |
| `/api/search/wiki` | 保留 `public, max-age=60, s-maxage=300, stale-while-revalidate=600` | 接口已实现，只需不再被覆盖 |
| `/api/v1/public/*` | 维持现状 | 已由 `proxy.ts:31-43` 豁免，策略在 `lib/public-api.ts:67-71` |

### 3.4 静态/二进制接口的缓存策略（含投稿图片门禁）

这些接口已有自己的强缓存，但当前被 `no-store` 覆盖；解禁前必须逐条确认资源是否真的不可变：

- `/api/image-placeholder`（`route.ts:20`，`public, max-age=300, must-revalidate`）
- `/api/material-symbols/[iconName]`（`route.ts:24`，`public, max-age=300, swr=3600` + ETag）
- `/api/map/poi-icons/[iconId]`、`/api/map/marker-icons/[...iconPath]`（`public, max-age=31536000, immutable`）
- `/api/map/tile-proxy`（无 `version` 参数时也应保留接口自己的缓存）

#### 3.4.1 高危：投稿图片不能按现状直接 `immutable`

当前 `/api/map/poi-submission-images/[imageId]` 在 `apps/web/app/api/map/poi-submission-images/[imageId]/route.ts:14-19` **无条件**返回：

```ts
'Cache-Control': 'public, max-age=31536000, immutable'
```

而 `readPoiSubmissionImageFile(imageId)` 只按文件名读取（`apps/web/lib/poi-submission-image-store.ts`），**不校验投稿是否已发布、是否公开、是否被驳回**。文件名本身是内容哈希（`poi-submission-image-store.ts:38-58`），所以字节不可变；但“不可变”不等于“可公开”——一旦中间缓存/CDN 按一年 `immutable` 留存，待审、驳回或私有投稿的图片会绕过审核与删除，属于隐私与内容治理高危项。

判定口径：**该 imageId 至少被 1 条 `status === 'published' && visibility === 'public'` 的投稿引用时才可缓存**（可直接复用 `apps/web/lib/poi-submission-store.ts:29-34` 的 `listPublishedPublicPoiSubmissions()` 与 `:150` 的 `normalizePoiImageUrls()`）。同一图片被多条投稿复用是合法场景；只要存在已发布公开引用，即可缓存。

目标行为（按资源状态分流）：

| 投稿状态 | 响应 | 说明 |
|---|---|---|
| `public` 且已发布 | `public, max-age=31536000, immutable` | 仅此时允许进入共享缓存 |
| 待审 / 驳回 / 私有 / 已归档 | `404` + `Cache-Control: no-store` | 不返回 403，避免泄露资源存在性 |
| 状态查询失败 / 数据不一致 | `404` + `no-store`（fail closed） | 宁可多读一次源，不可缓存未审核内容 |

必须同时满足的**隐私前置条件**：

1. 路由先通过 `imageId` 反查“是否被已发布公开投稿引用”，再做状态判定，最后才读取文件；不能只判断文件是否存在。
2. 状态判定必须覆盖 `visibility`、审核状态、发布状态与归档状态，不能只看 `public_pending_review`。
3. 未发布图片不写任何共享缓存头，也不返回可用于探测的差异化错误体。
4. 发布事件后才允许强缓存；驳回/下架后已进入 CDN/浏览器的副本无法靠响应头失效，必须准备 purge 流程，或在产品上明确“已公开图片允许继续留存在缓存中”。
5. 投稿图片若未剥离 EXIF/定位等元数据，应在入库或出图前处理；若现状未做，作为独立安全项跟进，不阻塞本 issue 的状态门禁。
6. 该路径在策略表中登记为“默认 `no-store` + 条件升级”，不能把整条前缀直接写成 `public`。

### 3.5 白名单单一来源（必须）

本 issue 同时涉及 `proxy.ts`、Route Handler 与 nginx 三处。禁止各自维护一份白名单，否则必然漂移（`image-placeholder` 的注释就是在描述这种漂移）。

- **单一事实源**：`apps/web/lib/api-cache-policy.ts` 导出唯一的策略表，例如：

```ts
export const apiCachePolicies = [
  { path: '/api/map/markers', cacheControl: 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' },
  { path: '/api/transit/overview', cacheControl: 'public, max-age=30, s-maxage=60, stale-while-revalidate=120' },
  { path: '/api/map/poi-submission-images', cacheability: 'conditional', defaultCacheControl: 'no-store', upgradeWhen: 'published_public' },
  // ...
] as const;
```

- `proxy.ts`、Route Handler helper、`scripts/checks/verify-api-cache-policy.ts` 全部从该表读取，不写第二份路径列表。
- nginx 不能 import TypeScript：由 `scripts/generate-nginx-cache-policy.mjs` 从同一张表生成 `deploy/nginx/yct-api-cache-locations.conf`；CI 执行 `--check`，手改生成物即失败。
- 如果运维坚持手写 nginx，最低要求是：nginx 只做“公开前缀的 gzip”，缓存头完全由应用设置；测试必须断言 nginx 前缀集合是策略表公开前缀的超集，且私有前缀一个都不出现。
- 投稿图片这类“按资源状态决定是否可缓存”的例外，只允许在策略表登记 `conditional` 规则；`proxy.ts` 对该路径返回 `route-controlled`（不写任何缓存头），由路由先做状态门禁，默认 `no-store`、满足条件才升级为 `immutable`，不能靠 nginx 正则判断。

### 3.6 本 issue 不动的范围

- HTML 页面继续 `no-store`（页面可能含会话态外壳），只在 issue 后续评估。
- 不改 `/api/v1/public` 的公共 API 策略。
- 不引入 CDN 供应商配置；`s-maxage` 先为反向代理/未来 CDN 预留。

## 4. 实施步骤

### 4.0 先重新采样基线（0.5 小时）

对 20 个接口记录：`Content-Encoding`、`Vary`、`Cache-Control`、压缩前后字节数、TTFB。建议输出 CSV 附到 issue。

```bash
BASE=https://yct.shangxiaoguan.top
for p in \
  /api/map/markers /api/transit/overview /api/travel/schedules \
  /api/transit/network-health /api/transit/station-details /api/search/wiki?q=test ; do
  echo "== $p"
  curl -sS -o /dev/null -D - -H 'Accept-Encoding: gzip' "$BASE$p" \
    | grep -iE '^(HTTP/|content-encoding|vary|cache-control|content-length|server-timing)'
done
```

判定：若直连 `http://127.0.0.1:3300` 有 `Content-Encoding` 而经 nginx 没有，根因就在 nginx；若两层都没有，按 4.1 在 nginx 补齐。

### 4.1 nginx 层开启压缩（公开只读前缀）

新增 `scripts/generate-nginx-cache-policy.mjs`，从 `apps/web/lib/api-cache-policy.ts` 的公开前缀生成 `deploy/nginx/yct-api-cache-locations.conf`，再由 `deploy/nginx/yct-root-locations.conf` include。**不要手写第二份前缀列表**；下面只是生成结果示例（放在现有 `location /` 之前/之后均可，正则优先于前缀匹配；注意 `NEXT_PUBLIC_YCT_BASE_PATH` 非空时前缀要同步）：

```nginx
# 仅公开只读 JSON 前缀；不要把 /api/admin、/api/account、/api/auth 等私有接口纳入
location ~ ^/api/(map/(markers|administrative-areas|poi-categories|tile-providers|spatial-profile|unmined-regions|tile-proxy)|transit/(overview|legacy-overview|network-health|station-details|service-notices|mode-profiles|screen)|travel/(schedules|journeys|holiday-calendars)|services/entries|operations/(feed|legacy-assets)|settings/bootstrap|search/wiki) {
    proxy_pass http://127.0.0.1:3300;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Port $server_port;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

    gzip on;
    gzip_comp_level 5;
    gzip_min_length 1024;
    gzip_proxied any;
    gzip_vary on;
    gzip_types application/json;
}
```

要点：

- **不设置** `proxy_set_header Accept-Encoding ""`。让上游（Next）先压缩也可以；nginx 不会对已有 `Content-Encoding` 的响应二次压缩。
- `gzip_proxied any` 必须加，否则上游带 `no-store`/`no-cache` 时 nginx 默认不压缩。
- `gzip_vary on` 负责输出 `Vary: Accept-Encoding`，这是共享缓存正确性的前提。
- 只对公开前缀开启，避免把含会话/密钥的私有 JSON 纳入压缩（BREACH 面）。
- 若生产 nginx 在 `http`/`server` 级已有全局 `gzip_types application/json`，先执行 `nginx -T | grep -n gzip` 审计；如已全局压缩，本步骤只需确认并补 `gzip_vary`，并对 `/api/admin`、`/api/account`、`/api/auth`、`/api/materials` 显式 `gzip off`。

### 4.2 抽出缓存策略纯函数

新增 `apps/web/lib/api-cache-policy.ts`：

```ts
export type ApiCachePolicy =
  | 'private-no-store'
  | 'public-cacheable'
  | 'route-controlled'
  | 'pass-through';

// 唯一事实源：proxy、route helper、测试与 nginx 生成脚本都从这里读取。
export const apiCachePolicies = [
  { path: '/api/map/markers', cacheControl: 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' },
  { path: '/api/map/administrative-areas', cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600' },
  // 条件缓存：proxy 不写头，由路由按投稿状态决定 no-store / immutable
  { path: '/api/map/poi-submission-images', cacheability: 'conditional', defaultCacheControl: 'no-store', upgradeWhen: 'published_public' },
  // ... 按 3.3 / 3.4 表列全；未列出的路径默认 no-store
] as const;

const publicCacheableApiPrefixes = apiCachePolicies
  .filter((policy) => 'cacheControl' in policy && policy.cacheControl.startsWith('public'))
  .map((policy) => policy.path);

const routeControlledApiPrefixes = apiCachePolicies
  .filter((policy) => 'cacheability' in policy && policy.cacheability === 'conditional')
  .map((policy) => policy.path);

const alwaysNoStoreApiPrefixes = [
  '/api/account',
  '/api/admin',
  '/api/auth',
  '/api/internal',
  '/api/assistant',
  '/api/mcp',
  '/api/materials',
  '/api/qq-bot',
  '/api/analytics',
  '/api/metro',
  '/api/travel/ticketing',
  // ...
];

export function resolveApiCachePolicy(pathname: string, method: string): ApiCachePolicy {
  if (method !== 'GET' && method !== 'HEAD') return 'private-no-store';
  if (alwaysNoStoreApiPrefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return 'private-no-store';
  }
  if (routeControlledApiPrefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return 'route-controlled';
  }
  if (publicCacheableApiPrefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return 'public-cacheable';
  }
  // 未知 /api/* 默认按 no-store，避免白名单遗漏造成意外缓存
  return pathname.startsWith('/api/') ? 'private-no-store' : 'pass-through';
}
```

`pass-through` 只用于非 `/api/*` 且不属于静态资源/Service Worker 的路径（保持现状），不会让未知 API 变成可缓存。`route-controlled` 表示 proxy 不写任何缓存头，路由必须显式设置，且默认分支必须是 `no-store`。

### 4.3 修改 `proxy.ts`

- 仅在 `resolveApiCachePolicy(...) === 'private-no-store'` 时设置 `no-store`。
- `public-cacheable` 与 `route-controlled` 时不写 `Cache-Control`，交给 Route Handler；`Pragma`/`Expires` 也不写。
- `route-controlled` 路由必须先完成状态判定再写头：默认 `no-store`，只有满足 `published_public` 才升级为 `immutable`；任何异常路径保持 `no-store`。
- 保留现有静态资源、`sw.js`、`/api/v1/public`、带 `version` 的 tile-proxy 逻辑。
- 对 `/api/*` 的非 GET/HEAD 一律 `private-no-store`（已在策略函数内）。

### 4.4 给公开接口写入缓存头

推荐在 `apps/web/lib/http-cache.ts` 增加一个轻量 helper（不改变现有 `markResponseNoStore`）：

```ts
export function markResponsePublicCache<T extends Response>(
  response: T,
  cacheControl: string,
): T {
  response.headers.set('Cache-Control', cacheControl);
  return response;
}
```

每个公开 Route Handler 在**所有成功分支**的返回前调用一次（例如 `markers` 的 try 分支与两个降级分支都要加），否则降级响应仍会是 no-store：

```ts
return markResponsePublicCache(
  NextResponse.json(response),
  'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
);
```

也可以把“路径 → 策略”集中在 `lib/api-cache-policy.ts`，由 helper 查表，减少每个文件的字符串重复。二选一，但**不要同时在 proxy 和 route 各写一份不同的值**。

### 4.5 测试与验证

- 新增 `scripts/checks/verify-api-cache-policy.ts`，用 `tsx --test` 或项目现有 `tsx` 断言：
  - 公开 GET → `public-cacheable`
  - POST/PUT/PATCH/DELETE → `private-no-store`
  - `/api/admin/*`、`/api/account/*`、`/api/travel/ticketing/orders/*` → `private-no-store`
  - `/api/v1/public/*` → `pass-through`（由 `proxy.ts:31-43` 单独豁免）
  - 未知 `/api/foo` → `private-no-store`（默认保守）
  - `/api/map/poi-submission-images` → `route-controlled`（proxy 不写头）
  - 投稿图片状态矩阵：已发布公开 → `immutable`；待审/驳回/私有/归档 → `404 + no-store`；状态查询异常 → `404 + no-store`
- `node scripts/generate-nginx-cache-policy.mjs --check` 必须通过；修改策略表但未重新生成 nginx include 时 CI 失败。
- 全仓搜索策略表里的公开路径，除 `api-cache-policy.ts` 与生成物外不应出现第二份手写列表。
- 线上验收见第 5 节。

## 5. 验收指标

### 5.1 压缩

- 20 个抽样 JSON 接口中，**响应体 ≥ 1 KB 的请求 100%** 返回 `Content-Encoding: gzip`（或 `br`），并带 `Vary: Accept-Encoding`；小于 `gzip_min_length` 的响应允许不压缩。
- 三个大接口达到：markers ≤ 130 KB、transit ≤ 60 KB、travel ≤ 40 KB（相对实测 107/45/21 留 20% 余量）。
- `curl --compressed` 能正常解析 JSON；`Content-Length` 与实际压缩字节一致，或使用 chunked；无二次压缩。
- p95 TTFB 相对基线不回退超过 10%；nginx gzip CPU 在峰值流量下 < 5%。

### 5.2 缓存策略

- 3.2 私有接口仍返回 `Cache-Control: no-store`，且响应含 `Set-Cookie`/用户数据时绝不出现 `public`。
- 3.3 公开接口返回各自目标值；`search/wiki` 的 `s-maxage=300` 不再被覆盖。
- 3.4 静态二进制接口恢复 `max-age=300` 或 `immutable`；其中投稿图片必须按 3.4.1 分流：
  - 已发布公开投稿的图片返回 `public, max-age=31536000, immutable`；
  - 待审、驳回、私有、已归档投稿的图片返回 `404 + Cache-Control: no-store`，且 CDN/反代侧不存在该对象的缓存条目；
  - 状态查询失败时同样 `404 + no-store`（fail closed）。
- 白名单单一来源：`apiCachePolicies` 是唯一列表；`node scripts/generate-nginx-cache-policy.mjs --check` 通过；除策略表与生成物外，仓库中不存在第二份公开路径手写列表。
- 用两个不同登录态的 Cookie 请求同一公开接口，响应体与 `Cache-Control` 完全一致；请求私有接口不产生共享缓存命中（无 `Age`/`X-Cache: HIT`）。
- 共享缓存命中率（若已有 CDN/反代缓存）在 markers/transit/travel 上 ≥ 80%；浏览器二次访问 markers 不再产生完整 582 KB 下载。
- markers 的内容新鲜度：浏览器缓存上限 60s（`max-age=60`），共享缓存上限 300s（`s-maxage=300`）。如果产品要求“发布后全链路 ≤ 60s 可见”，把 markers 的 `s-maxage` 也设为 60；如果要求秒级，则必须用发布事件做缓存刷新。三选一必须写入产品验收。

## 6. 风险与回滚

| 风险 | 说明 | 缓解 |
|---|---|---|
| BREACH | 压缩含秘密且反射用户输入的响应可能泄露 | 只压缩匿名公开只读前缀；私有接口保持不压缩；审计全局 gzip |
| 缓存脏数据 | 公开接口被浏览器/共享缓存持有旧数据 | 按 3.3 设定短 `max-age`；发布事件/版本参数刷新；标记接口保留 60s 上限 |
| 头部冲突 | proxy 与 route 同时写 `Cache-Control` | 明确单一来源：proxy 只写 private，route 只写 public |
| 二次压缩 | Next 与 nginx 同时压缩 | nginx 检测已有 `Content-Encoding` 不重复压缩；验收用 `curl -D -` 检查 |
| basePath | `NEXT_PUBLIC_YCT_BASE_PATH` 非空时正则不匹配 | nginx location 使用实际 basePath；验收覆盖 `/v2/api/...` |
| 正则 location 覆盖现有路由 | 新 location 抢先匹配 | 只匹配公开前缀；部署前 `nginx -t`，灰度验证各接口 |
| **未审核投稿图片被长缓存** | 图片路由无条件 `immutable`，待审/驳回/私有图片会被 CDN/浏览器留存一年，绕过审核与删除 | 仅“已发布且公开”可 `immutable`；其余 404 + `no-store`；状态查询失败 fail closed；发布/下架事件与 CDN purge 测试 |
| 白名单漂移 | proxy、route、nginx 三处各写一份，新增接口漏改或私有前缀误入 | 以 `apiCachePolicies` 为唯一事实源；nginx include 由脚本生成并 `--check`；CI 断言无私下手写列表 |
| 误把私有接口缓存 | 白名单遗漏/写错 | 未知路径默认 no-store；表驱动测试 + 双账号验证 |

回滚：

1. nginx 删除新增 location（或 `gzip off`），`nginx -t && nginx -s reload`。
2. `proxy.ts` 恢复 `:16-26` 的一刀切 `no-store`。
3. Route Handler 的缓存头可保留（会被 proxy 覆盖），也可按提交回滚。
4. 无数据迁移、无 schema 变更，回滚不影响运行时数据。

## 7. 依赖与顺序

- 需要运维/服务器 nginx 配置权限（生产 nginx 主配置不在仓库内，仓库只提供 include 片段）。
- 与草稿 2 独立，但**草稿 2 的 HTTP 缓存验收依赖本稿的 no-store 收窄**。
- 建议顺序：4.0 基线 → 4.1 nginx gzip（先拿到 5–22× 传输收益）→ 4.2/4.3 策略收窄 → 4.4 接口缓存头 → 4.5 验收。
- 如果短期无法改 nginx，可先只做 4.2–4.4（应用层缓存策略），压缩留待运维窗口；两者不阻塞。

## 8. 工作量估算

| 工作项 | 估算 |
|---|---|
| 基线采样与 nginx 配置/验收 | 0.5–1 人日（含运维） |
| 策略纯函数 + `proxy.ts` 改造 + 单测 | 1–1.5 人日 |
| 约 20 个公开接口写入缓存头 | 1–2 人日 |
| 投稿图片状态门禁（反查投稿状态 + 404/no-store 分流 + 测试） | 0.5–1 人日 |
| 单一来源策略表 + nginx 生成脚本 + CI `--check` | 0.5–1 人日 |
| 双账号缓存泄漏验证 + 灰度/回滚演练 | 0.5–1 人日 |
| 文档更新（DEPLOYMENT） | 0.25 人日 |
| **合计** | **4.25–7.75 人日** |

若选择应用层 gzip helper 作为兜底（无法改 nginx 的环境），额外 1–2 人日。

## 附录 A：20 接口探针模板

```bash
BASE=${BASE:-https://yct.shangxiaoguan.top}
OUT=${OUT:-/tmp/yct-api-cache-baseline.tsv}
: > "$OUT"
for p in \
  /api/map/markers \
  /api/map/administrative-areas \
  /api/map/poi-categories \
  /api/map/tile-providers \
  /api/map/spatial-profile \
  /api/map/unmined-regions \
  /api/transit/overview \
  /api/transit/legacy-overview \
  /api/transit/network-health \
  /api/transit/station-details \
  /api/transit/service-notices \
  /api/transit/mode-profiles \
  /api/transit/screen \
  /api/travel/schedules \
  /api/travel/journeys \
  /api/travel/holiday-calendars?years=2026 \
  /api/services/entries \
  /api/operations/feed \
  /api/operations/legacy-assets \
  /api/settings/bootstrap ; do
  h=$(curl -sS -o /dev/null -D - -H 'Accept-Encoding: gzip' "$BASE$p")
  ce=$(printf '%s' "$h" | awk -F': ' 'tolower($1)=="content-encoding"{print $2}' | tr -d '\r' | paste -sd, -)
  vary=$(printf '%s' "$h" | awk -F': ' 'tolower($1)=="vary"{print $2}' | tr -d '\r' | paste -sd, -)
  cc=$(printf '%s' "$h" | awk -F': ' 'tolower($1)=="cache-control"{print $2}' | tr -d '\r' | paste -sd, -)
  raw=$(curl -sS -H 'Accept-Encoding: gzip' "$BASE$p" | wc -c)
  printf '%s\t%s\t%s\t%s\t%s\n' "$p" "${ce:-none}" "${vary:-none}" "${cc:-none}" "$raw" >> "$OUT"
done
column -t -s $'\t' "$OUT"
```

## 附录 B：判定直连是否有压缩

```bash
# 绕过 nginx，直接看 Next standalone 是否压缩
curl -sS -o /dev/null -D - -H 'Accept-Encoding: gzip' \
  http://127.0.0.1:3300/api/map/markers | grep -iE 'content-encoding|vary|cache-control'
```

同时保留 matrix：`直连有 / 经 nginx 有` → 无需改；`直连无 / 经 nginx 无` → 按 4.1 在 nginx 补；`直连有 / 经 nginx 无` → 检查 nginx 是否剥离了 header。
