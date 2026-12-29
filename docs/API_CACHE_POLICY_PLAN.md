# API 缓存策略收窄改动清单（#150b）

本文件是 #150b 的执行清单。当前 `apps/web/proxy.ts` 尚未接入策略表，本 PR **只提交策略表与验证脚本，不修改 `proxy.ts`**；等占用 PR 清理后再按本清单落地。

> 定位：本 PR 是「策略表 + 改动清单」，**本身不改变运行时缓存行为**。`proxy.ts` 与 Route Handler 仍按现状运行；#150 不能因为本 PR 合并而关闭，必须等 `proxy.ts`/Route Handler 接入并完成生产验收后再关闭。
>
> 基线：本分支 rebase 到 `main@acb49b9`。此时 #163（投稿图片发布态门禁）已合入，投稿图片与占位图已由路由按访问者/发布态写头；#119、#128、#130、#131、#140 的产物在代码中尚不存在（无 `apps/web/lib/tile-proxy-policy.ts`，无 `publiclyCacheableApiPaths`）。

## 目标

- `proxy.ts` 只对 `private-no-store` 路径写 `no-store`；公开只读路径不再被全局策略覆盖。
- `apps/web/lib/api-cache-policy.ts` 的 `apiCachePolicies` 是**目标**唯一事实源：接入后 proxy、Route Handler、测试、nginx 生成脚本都从它读取。
- 公开接口按接口分档缓存，任何 `max-age` / `s-maxage` / `stale-while-revalidate` 都不超过 1 天（`86400s`）；并且**最坏陈旧窗口**也要落在 1 天内：
  - 浏览器：`max-age + stale-while-revalidate ≤ 86400`；
  - 共享缓存：`(s-maxage ?? max-age) + stale-while-revalidate ≤ 86400`。
- 私有、写操作、实时、随机、用户态接口继续 `private-no-store`。
- 同一路径上既有公开分支又有私有分支的接口（占位图、投稿图片、瓦片代理）用 `route-controlled`，由路由写头，proxy 不覆盖。

## 策略语义（唯一命名）

表、文档、验证脚本统一使用下面四个策略名，不用 `no-store`、`条件缓存` 等其他名字指代策略：

| 策略名             | 语义                                                     | 谁写 `Cache-Control`                        | 当前使用                                                                        |
| ------------------ | -------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------- |
| `private-no-store` | 私有、写操作、实时、随机、用户态；未列出的 `/api/*` 兜底 | `proxy.ts` 写 `no-store`                    | `alwaysNoStoreApiPrefixes` 与所有未列出的 `/api/*`                              |
| `public-cacheable` | 公开只读，按接口分档                                     | Route Handler 按表写                        | 公开 JSON 与公开图标                                                            |
| `route-controlled` | 公开但需按资源状态决定是否可缓存                         | Route Handler 自行判断后写；`proxy.ts` 不写 | `/api/image-placeholder`、`/api/map/poi-submission-images`、`/api/map/tile-proxy` |
| `pass-through`     | proxy 不接管、不写缓存头；由现有路由/上游自写            | proxy 不写（路由自写）                      | `/api/v1/public/*`（路由自写，默认 30s，按路由 15/30/60/300/3600）              |

`resolveApiCacheControl` 只为 `public-cacheable` 返回字符串；`private-no-store`、`route-controlled`、`pass-through` 都返回 `undefined`。验证脚本会断言这一点。

`pass-through` 不等于无缓存：`/api/v1/public/*` 由 `apps/web/lib/public-api.ts` 的 `createPublicJsonResponse` 写 `public, max-age=<cacheSeconds>, stale-while-revalidate=120`（默认 30s，按路由分档）；`proxy.ts` 不覆盖。

## 当前已知漂移（本表是目标值，不是已生效事实源）

在后续接入 PR 完成前，不要引用本表作为「已生效」或「唯一事实源」；它只是目标值与验证基线。

| 项                               | 策略表目标                                                     | 现网 / 现状                                                                                                                                                                   | 由谁收敛                                   | 说明                                                                         |
| -------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------- |
| `/api/map/poi-icons`             | `max-age=86400, immutable`                                     | 路由仍为 `max-age=31536000, immutable`                                                                                                                                        | 后续接入 PR（待开）                        | 合并本 PR 不会改变现网                                                       |
| `/api/map/marker-icons`          | `max-age=86400, immutable`                                     | 路由仍为 `max-age=31536000, immutable`                                                                                                                                        | 后续接入 PR（待开）                        | 合并本 PR 不会改变现网                                                       |
| `/api/map/tile-proxy`            | `route-controlled`：当前瓦片 `max-age=300, swr=3600` 由路由写   | 路由写 `300/swr=3600`；`proxy.ts` 目前把非 version 请求覆盖为 `no-store`                                                                                                       | 后续接入 PR（待开）解除 proxy 覆盖         | 表里不再写死 300，避免接入后误伤 version 历史瓦片                            |
| version 历史瓦片                 | `route-controlled`：保持 1 年 immutable                        | `map-history.ts:323` 为 `max-age=31536000, immutable`；`proxy.ts:47-50` 按 `?version` 豁免                                                                                     | 产品例外，长期保留                         | #160 评审确认保持原策略，不再规划降到 1 天                                   |
| `/api/image-placeholder`         | `route-controlled`                                             | 匿名公开占位 `public, max-age=300, must-revalidate`；管理员预览投稿图 `private, no-store`；404 `no-store`；无扩展名路径仍被 proxy 写 `no-store`                                 | 后续接入 PR（待开）                        | 有私有分支，不能按 public 统一改写                                           |
| `/api/map/poi-submission-images` | `route-controlled`                                             | #163 已实现：已发布公开引用 `public, max-age=31536000, immutable`；管理员预览 `private, no-store`；其余 `404 + no-store`（fail closed）                                        | 已完成（#163）                             | 该前缀已从 `alwaysNoStoreApiPrefixes` 移出，改由路由按发布态决定             |
| `/api/travel/holiday-calendars`  | `max-age=3600, s-maxage=43200, swr=43200`                      | 路由未写 `Cache-Control`（`force-dynamic`），现网由 proxy 写 `no-store`                                                                                                       | 后续接入 PR（待开）                        | 最坏 13h（浏览器）/ 24h（共享缓存），不再出现 25h/48h                        |
| 公开路径集合                     | `apiCachePolicies`                                             | 当前代码没有第二份公开路径列表（`publiclyCacheableApiPaths` 不存在；#131 若合入才会出现）                                                                                     | 若 #131 合入，由后续接入 PR 删除           | 第二份公开路径列表                                                           |
| 运行时缓存行为                   | 本表                                                           | `proxy.ts` 仍是全局 `no-store`（AI 公开面、version 瓦片、静态资源除外）                                                                                                        | 后续接入 PR（待开）                        | 本 PR 零运行时影响                                                           |

## 当前占用与冲突边界

基线 `main@acb49b9` 上下列文件尚未出现被占用 PR 的产物；如果这些 PR 在本 PR 之后合入，按本表重新核对再接入。

| 文件                                                                              | 相关 PR               | 处理                                                             |
| --------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------- |
| `apps/web/proxy.ts`                                                               | #119、#128、#130、#131 | 等清理后再改                                                     |
| `apps/web/lib/http-cache.ts`                                                      | #131                  | 等清理后再加 helper（当前只有 `markResponseNoStore`）            |
| `apps/web/app/api/map/markers/route.ts`                                           | #128、#130、#131       | 等清理后再改                                                     |
| `apps/web/app/api/map/poi-categories/route.ts`                                    | #130、#131             | 等清理后再改                                                     |
| `apps/web/app/api/travel/schedules/route.ts`                                      | #131                  | 等清理后再改                                                     |
| `apps/web/app/api/map/administrative-areas/route.ts`                              | #128                  | 等清理后再改                                                     |
| `apps/web/app/api/map/tile-proxy/route.ts`                                        | #119、#128             | 等清理后再改                                                     |
| `apps/web/app/api/settings/bootstrap/route.ts`                                    | #119                  | 等清理后再改                                                     |
| `package.json`、`.github/workflows/ci.yml`                                        | #128、#130、#131、#140 | 本 PR 已加 `api:cache-policy:check`（只读校验）；gate 版本待接入后再加 CI |
| `docs/DEPLOYMENT.md`                                                              | #128                  | 等清理后再补文档                                                 |
| `deploy/nginx/*`、`docs/ROOT_PATH_MIGRATION.md`、`scripts/web-build-artifact.ps1` | #140                  | 由 #150a 的新增 include 文件隔离，不改现有文件                   |

## 计划改动

### 1. `apps/web/proxy.ts`

当前 `:16-26` 对所有非静态、非 AI 公开面、非 version 瓦片请求写：

```ts
response.headers.set('Cache-Control', 'no-store, max-age=0, must-revalidate');
response.headers.set('Pragma', 'no-cache');
```

改为：

```ts
const appRelativePathname = resolveRewrittenPathname(pathname) ?? pathname;
const cachePolicy = resolveApiCachePolicy(appRelativePathname, request.method);
const isApiPath = appRelativePathname.startsWith('/api/');

if (
  !isAiPublicSurface(pathname) &&
  !isMapTileProxySurface(request) &&
  (isApiPath
    ? cachePolicy === 'private-no-store'
    : isServiceWorker ||
      (!pathname.includes('/_next/static/') &&
        !pathname.includes('/_next/image') &&
        !staticAssetPattern.test(pathname)))
) {
  response.headers.set('Cache-Control', 'no-store, max-age=0, must-revalidate');
  response.headers.set('Pragma', 'no-cache');
}
```

要点：

- `/api/*` 只在 `private-no-store` 时写头；`public-cacheable` 与 `route-controlled` 不写 `Cache-Control`、`Pragma`、`Expires`。
- 非 `/api/*` 的 HTML、RSC、`sw.js` 维持现有 `no-store`。
- 保留 `/api/v1/public/*` 与带 `version` 的 `tile-proxy` 现有豁免；`route-controlled` 的判断也不能落在 `staticAssetPattern` 之后，否则 `.png` 路径会绕开策略分支。
- 策略函数接收应用内路径（去掉 `NEXT_PUBLIC_YCT_BASE_PATH`），不要直接拿带 basePath 的 pathname 匹配。

### 2. `apps/web/lib/http-cache.ts`

新增统一 helper，Route Handler 不再手写缓存字符串：

```ts
export function applyApiCachePolicy<T extends Response>(response: T, pathname: string): T {
  const cacheControl = resolveApiCacheControl(pathname);
  if (cacheControl && response.ok) {
    response.headers.set('Cache-Control', cacheControl);
    return response;
  }
  return markResponseNoStore(response);
}
```

同时把 `markResponseNoStore` 的泛型约束从 `NextResponse` 放宽到 `Response`，以便 `Response.json()` 与 `NextResponse` 共用。`route-controlled` 路径不要调用该 helper，保持路由自己的分支写头。

### 3. 公开 Route Handler 清单

所有成功（2xx）分支都调用 `applyApiCachePolicy(response, '<path>')`；4xx/5xx 分支保持 `no-store`。

| 文件                                                       | 策略路径                        | 备注                                                                                |
| ---------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------- |
| `apps/web/app/api/map/markers/route.ts`                    | `/api/map/markers`              | try 与两个降级成功分支都要加；502 分支 no-store                                     |
| `apps/web/app/api/map/administrative-areas/route.ts`       | `/api/map/administrative-areas` | #128 占用                                                                           |
| `apps/web/app/api/map/poi-categories/route.ts`             | `/api/map/poi-categories`       | 502 分支 no-store                                                                   |
| `apps/web/app/api/map/tile-providers/route.ts`             | `/api/map/tile-providers`       | 配置型数据                                                                          |
| `apps/web/app/api/map/spatial-profile/route.ts`            | `/api/map/spatial-profile`      | 发布型数据                                                                          |
| `apps/web/app/api/map/unmined-regions/route.ts`            | `/api/map/unmined-regions`      | 502 分支 no-store                                                                   |
| `apps/web/app/api/transit/overview/route.ts`               | `/api/transit/overview`         | 30/60/120                                                                           |
| `apps/web/app/api/transit/legacy-overview/route.ts`        | `/api/transit/legacy-overview`  | 60/300/600                                                                          |
| `apps/web/app/api/transit/network-health/route.ts`         | `/api/transit/network-health`   | 300/900/3600                                                                        |
| `apps/web/app/api/transit/station-details/route.ts`        | `/api/transit/station-details`  | 300/900/3600                                                                        |
| `apps/web/app/api/transit/service-notices/route.ts`        | `/api/transit/service-notices`  | 60/300/600                                                                          |
| `apps/web/app/api/transit/mode-profiles/route.ts`          | `/api/transit/mode-profiles`    | 300/900/3600                                                                        |
| `apps/web/app/api/transit/screen/route.ts`                 | `/api/transit/screen`           | 30/60/120                                                                           |
| `apps/web/app/api/travel/schedules/route.ts`               | `/api/travel/schedules`         | #131 占用                                                                           |
| `apps/web/app/api/travel/journeys/route.ts`                | `/api/travel/journeys`          | 400/503 分支 no-store                                                               |
| `apps/web/app/api/travel/holiday-calendars/route.ts`       | `/api/travel/holiday-calendars` | 3600/43200/43200；最坏 13h（浏览器）/ 24h（共享缓存）                               |
| `apps/web/app/api/services/entries/route.ts`               | `/api/services/entries`         | 300/900/3600                                                                        |
| `apps/web/app/api/operations/feed/route.ts`                | `/api/operations/feed`          | 60/300/600                                                                          |
| `apps/web/app/api/operations/legacy-assets/route.ts`       | `/api/operations/legacy-assets` | 300/900/3600                                                                        |
| `apps/web/app/api/settings/bootstrap/route.ts`             | `/api/settings/bootstrap`       | #119 占用                                                                           |
| `apps/web/app/api/search/wiki/route.ts`                    | `/api/search/wiki`              | 空查询分支也统一走 helper，补 `stale-while-revalidate=600`                          |
| `apps/web/app/api/map/poi-icons/[iconId]/route.ts`         | `/api/map/poi-icons`            | 由 1 年 immutable 降为 `max-age=86400, immutable`；错误分支 no-store                |
| `apps/web/app/api/map/marker-icons/[...iconPath]/route.ts` | `/api/map/marker-icons`         | 由 1 年 immutable 降为 `max-age=86400, immutable`；所有错误分支 no-store            |

`/api/image-placeholder`、`/api/map/poi-submission-images`、`/api/map/tile-proxy` 是 `route-controlled`，**不进入** `applyApiCachePolicy`，按下一节与第 5 节保持路由自写。

### 4. 投稿图片与占位图：`route-controlled`（#163 已落地）

#163 已合入 `main@acb49b9`，运行时行为如下：

- `apps/web/app/api/map/poi-submission-images/[imageId]/route.ts`
  - 管理员（会话或管理 Token）：`Cache-Control: private, no-store`；
  - 匿名且图片被至少一条「已发布且公开」投稿引用：`public, max-age=31536000, immutable`；
  - 待审/驳回/私有/归档/查询失败/文件不存在：`404` + `Cache-Control: no-store`（fail closed）。
- `apps/web/app/api/image-placeholder/route.ts`
  - 普通占位图：`public, max-age=300, must-revalidate`；
  - 投稿图片占位：沿用同一套发布态判定，管理员预览 `private, no-store`，非管理员且已发布公开 `public, max-age=300, must-revalidate`；
  - 无权/404：`no-store`。
- 策略表因此把它俩都登记为 `route-controlled`，`resolveApiCacheControl` 返回 `undefined`，proxy 接入时不得写入任何缓存头。

#### 4.1 为什么还在意 `staticAssetPattern`

`apps/web/proxy.ts:4-5` 的 `staticAssetPattern` 包含 `png`、`jpg`、`jpeg`、`gif`、`webp`、`avif` 等扩展名，且当前判断在 API 策略之前：

```text
GET /api/map/poi-submission-images/abc.png
→ staticAssetPattern.test(pathname) === true
→ proxy.ts 不写 no-store
→ 路由自己的发布态缓存头生效（#163 后：公开引用 immutable / 管理员 private no-store / 其余 404 no-store）
```

#163 之前的缺口是「路由无条件 immutable，proxy 又跳过 `.png`」；#163 之后路由已按发布态写头，**该缺口不再是隐私问题**。验证脚本据此调整：

- 策略表用例断言投稿图片/占位图/瓦片代理都是 `route-controlled`，且不提供 `cacheControl`；
- proxy 行为门禁断言 proxy **不再给 `.png` 投稿图片写 `no-store`**（`route-controlled` 不应被覆盖），而不是像旧版那样期望 `no-store`。

后续接入时仍需保证：

- `/api/*` 的策略判定先于 `staticAssetPattern`；`route-controlled` 不写头，`private-no-store` 才写 `no-store`。
- 不得把 `/api/map/poi-submission-images` 或 `/api/image-placeholder` 改回 `public-cacheable`，否则会把私有分支改写成公开可缓存。

### 5. 瓦片代理与 version 历史瓦片

| 项                    | 路由现状                                                                 | 策略表                                         | 说明                                                       |
| --------------------- | ------------------------------------------------------------------------ | ---------------------------------------------- | ---------------------------------------------------------- |
| 当前瓦片（无 version） | `apps/web/app/api/map/tile-proxy/route.ts` 写 `max-age=300, swr=3600`    | `route-controlled`（不写死值）                 | proxy 目前覆盖为 `no-store`，接入后只跳过、不写头          |
| version 历史瓦片       | `apps/web/lib/map-history.ts:323` 写 `max-age=31536000, immutable` + ETag | `route-controlled`，保持 1 年 immutable        | #160 评审确认保持原策略；`proxy.ts:47-50` 继续按 `?version` 豁免 |
| 历史瓦片缺图/越界      | `createHistoryTileEmptyResponse` 写 `404 + no-store`                      | 不接管                                         | 保持 fail closed                                           |

`/api/map/poi-icons`、`/api/map/marker-icons` 仍在路由写 1 年 immutable，策略表目标为 `max-age=86400, immutable`，由后续接入 PR 收敛；本 PR 不改。

### 6. 与 #131 `markResponsePubliclyCacheable` 的合并范式（#131 合入后适用）

基线 `main@acb49b9` 上 #131 尚未合入（不存在 `publiclyCacheableApiPaths`，`http-cache.ts` 只有 `markResponseNoStore`）。如果它之后合入，会带来两份需要收口的实现：

- `apps/web/proxy.ts` 的 `publiclyCacheableApiPaths`：硬编码 markers / poi-categories / schedules 三个公开路径。
- `apps/web/lib/http-cache.ts` 的 `markResponsePubliclyCacheable(response, maxAgeSeconds)`：按 `maxAge * 10` 生成 `stale-while-revalidate`。

合并原则：**公开路径只保留 `apiCachePolicies` 一份，缓存值只保留表内 `cacheControl` 一份。**

具体做法：

1. 删除 `proxy.ts` 的 `publiclyCacheableApiPaths`，`proxy.ts` 只调用 `resolveApiCachePolicy(stripBasePath(pathname), request.method)`。`/api/*` 必须先于 `staticAssetPattern` 判定。
2. 保留 `markResponsePubliclyCacheable` 作为底层写头函数，但把第二个参数改为完整 `Cache-Control` 字符串；不要再按 `maxAge * 10` 推导 `stale-while-revalidate`，否则 1 天上限会被放大到 10 天。
3. 新增 `applyApiCachePolicy(response, pathname)`：查 `resolveApiCacheControl(pathname)`，2xx 时调用 `markResponsePubliclyCacheable(response, cacheControl)`，非 2xx 时 `markResponseNoStore(response)`。
4. 把三个调用点（markers、poi-categories、schedules）改为 `applyApiCachePolicy`，后续新增公开接口也只改策略表。
5. 在门禁里增加源码断言：`proxy.ts` 不得再出现 `publiclyCacheableApiPaths` 或硬编码的公开路径字面量。该断言是行为门禁的补充，不替代真实 `proxy` 调用。

### 7. `YCT_REQUIRE_PROXY_CACHE_POLICY` 门禁

本 PR 已把入口落盘：

- `package.json`
  - `api:cache-policy:check`：`tsx --test scripts/checks/verify-api-cache-policy.ts`；
  - `api:cache-policy:gate`：`YCT_REQUIRE_PROXY_CACHE_POLICY=1 tsx --test scripts/checks/verify-api-cache-policy.ts`。
- `.github/workflows/ci.yml`：在 Typecheck 之后新增 `API cache policy regressions` 步骤，只跑 `pnpm api:cache-policy:check`。

**CI 只跑默认模式**：`api:cache-policy:gate` 的前置条件是 `proxy.ts` 已按本清单接入策略表，未满足时按设计失败，放进 CI 会直接红灯，因此保留为手动/接入后门禁。

门禁不是源码正则：它通过 `apps/web/lib/api-cache-policy-proxy-probe.ts` 直接调用真实的 `proxy.ts`，断言公开/私有/`.png`/POST/HEAD 的实际响应头。源码断言只用于检查「有没有第二份公开路径列表」。

## 验证

```bash
pnpm api:cache-policy:check
pnpm typecheck
pnpm build
```

proxy 接入后追加：

```bash
pnpm api:cache-policy:gate
```

当前预期（`main@acb49b9` + 本 PR，14 条用例）：

- 默认：**12 pass / 2 skip**（两条 proxy 行为门禁用例跳过）。
- 门禁模式：**12 pass / 2 fail**，失败项固定为：
  1. `proxy.ts 实际行为与策略表一致`：首个失败断言是「公开 GET 仍被 proxy.ts 写成 no-store」（`/api/map/markers`）；
  2. `proxy.ts 不保留第二份公开路径列表`：`proxy.ts` 未导入 `resolveApiCachePolicy`。
- `proxy.ts` 按本清单接入后：**14 pass / 0 skip / 0 fail**。

2026-12 的生产评审（#160）确认过的三条基线，已固化进用例：

- `/api/image-placeholder` 不得是 `public-cacheable`（管理员预览是 `private, no-store`）；
- version 历史瓦片保持 1 年 immutable，不被降到 300s；
- 公开缓存最坏陈旧窗口不超过 1 天（`holiday-calendars` 从 25h/48h 收敛到 13h/24h）。

线上抽样：

```bash
BASE=https://yct.shangxiaoguan.top
for p in /api/admin/overview /api/map/markers /api/search/wiki?q=test /api/travel/schedules; do
  echo "== $p"
  curl -sS -o /dev/null -D - "$BASE$p" \
    | grep -iE '^(HTTP/|cache-control|vary|age|x-cache)'
done
```

验收口径：

- 私有接口仍为 `no-store`，且响应不含 `public`。
- 公开接口返回表内目标值；`search/wiki` 的 `s-maxage=300` 不再被覆盖。
- 两个不同登录态请求同一公开接口，响应体与缓存头一致；私有接口不产生共享缓存命中。
- 未知 `/api/*` 默认 `no-store`。
- 仓库中不存在第二份公开路径列表；nginx 生成物与策略表一致。

## 回滚

1. `proxy.ts` 恢复 `:16-26` 的一刀切 `no-store`。
2. Route Handler 的缓存头可保留（会被 proxy 覆盖），也可按提交回滚。
3. 移除 `package.json` 的 `api:cache-policy:*` 与 `ci.yml` 的 `API cache policy regressions` 步骤。
4. 无数据迁移、无 schema 变更。
