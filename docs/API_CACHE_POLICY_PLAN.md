# API 缓存策略收窄改动清单（#150b）

本文件是 #150b 的执行清单。当前 `apps/web/proxy.ts` 被 #119/#128/#130/#131 占用，本 PR **只提交策略表与验证脚本，不修改 `proxy.ts`**；等占用 PR 清理后再按本清单落地。

> 定位：本 PR 是「策略表 + 改动清单」，**本身不改变运行时缓存行为**。`proxy.ts` 与 Route Handler 仍按现状运行；#150 不能因为本 PR 合并而关闭，必须等 `proxy.ts`/Route Handler 接入并完成生产验收后再关闭。

## 目标

- `proxy.ts` 只对 `private-no-store` 路径写 `no-store`；公开只读路径不再被全局策略覆盖。
- `apps/web/lib/api-cache-policy.ts` 的 `apiCachePolicies` 是**目标**唯一事实源：接入后 proxy、Route Handler、测试、nginx 生成脚本都从它读取。
- 公开接口按接口分档缓存，任何 `max-age` / `s-maxage` / `stale-while-revalidate` 都不超过 1 天（`86400s`）。
- 私有、写操作、实时、随机、用户态接口继续 `private-no-store`。

## 策略语义（唯一命名）

表、文档、验证脚本统一使用下面四个策略名，不用 `no-store`、`条件缓存` 等其他名字指代策略：

| 策略名             | 语义                                                     | 谁写 `Cache-Control`                        | 当前使用                                                           |
| ------------------ | -------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------ |
| `private-no-store` | 私有、写操作、实时、随机、用户态；未列出的 `/api/*` 兜底 | `proxy.ts` 写 `no-store`                    | `alwaysNoStoreApiPrefixes` 与所有未列出的 `/api/*`                 |
| `public-cacheable` | 公开只读，按接口分档                                     | Route Handler 按表写                        | 公开 JSON 与公开图标                                               |
| `route-controlled` | 公开但需按资源状态决定是否可缓存                         | Route Handler 自行判断后写；`proxy.ts` 不写 | 当前无启用项；投稿图片状态门禁落地后才使用                         |
| `pass-through`     | proxy 不接管、不写缓存头；由现有路由/上游自写            | 不写                                        | `/api/v1/public/*`（路由自写，默认 30s，按路由 15/30/60/300/3600） |

`resolveApiCacheControl` 只为 `public-cacheable` 返回字符串；`private-no-store`、`route-controlled`、`pass-through` 都返回 `undefined`。验证脚本会断言这一点。

`pass-through` 不等于无缓存：`/api/v1/public/*` 由 `apps/web/lib/public-api.ts` 的 `createPublicJsonResponse` 写 `public, max-age=<cacheSeconds>, stale-while-revalidate=120`（默认 30s，按路由分档）；`proxy.ts` 不覆盖。

## 当前已知漂移（本表是目标值，不是已生效事实源）

在后续接入 PR 完成前，不要引用本表作为「已生效」或「唯一事实源」；它只是目标值与验证基线。

| 项                               | 策略表目标                                         | 现网 / 现状                                                                                                                                                                     | 由谁收敛                                                                       | 说明                                                                   |
| -------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `/api/map/poi-icons`             | `max-age=86400, immutable`                         | 路由仍为 `max-age=31536000, immutable`                                                                                                                                          | 后续接入 PR（待开）                                                            | 合并本 PR 不会改变现网                                                 |
| `/api/map/marker-icons`          | `max-age=86400, immutable`                         | 路由仍为 `max-age=31536000, immutable`                                                                                                                                          | 后续接入 PR（待开）                                                            | 合并本 PR 不会改变现网                                                 |
| `/api/map/tile-proxy`            | `max-age=300, stale-while-revalidate=3600`（目标） | `proxy.ts` 当前覆盖为 `no-store`（现网生效值）；表值 `300/swr3600` 是目标值；#119 合入后其 `tile-proxy-policy.ts` 为 `max-age=300, s-maxage=3600, stale-while-revalidate=86400` | 后续接入 PR（待开）先解除 proxy 的 no-store，再 import/委托；#119 仅引入该文件 | `no-store` 是当前生效值；表值不是现网值；#119 合入后才形成第二份事实源 |
| version 历史瓦片                 | 1 天上限                                           | `map-history.ts:323` 仍为 31536000 immutable                                                                                                                                    | 后续 PR 或产品例外                                                             | #119 只加 `X-Content-Type-Options`，未改 31536000                      |
| `/api/map/poi-submission-images` | `private-no-store`                                 | 路由 1 年 immutable，且 `.png` 可绕过 `no-store`；404 当前无 `Cache-Control`                                                                                                    | 热修 [#163](https://github.com/LindongCityServer/yct-v2/pull/163)              | 本 PR 只保留防回归用例；实际修复见 #163                                |
| 公开路径集合                     | `apiCachePolicies`                                 | #131 合入后才会出现 `publiclyCacheableApiPaths` 三个硬编码路径                                                                                                                  | 后续接入 PR（待开）删除                                                        | 第二份公开路径列表                                                     |
| 运行时缓存行为                   | 本表                                               | `proxy.ts` 仍是全局 `no-store`                                                                                                                                                  | 后续接入 PR（待开）                                                            | 本 PR 零运行时影响                                                     |

> 投稿图片过渡：#163 合入后按 `route-controlled` 切换——已发布公开引用才 immutable，其余 `404 + no-store`；#163 未合并前本 PR 不改变运行时。

## 当前占用与冲突边界

| 文件                                                                              | 占用 PR                | 处理                                           |
| --------------------------------------------------------------------------------- | ---------------------- | ---------------------------------------------- |
| `apps/web/proxy.ts`                                                               | #119、#128、#130、#131 | 等清理后再改                                   |
| `apps/web/lib/http-cache.ts`                                                      | #131                   | 等清理后再加 helper                            |
| `apps/web/app/api/map/markers/route.ts`                                           | #128、#130、#131       | 等清理后再改                                   |
| `apps/web/app/api/map/poi-categories/route.ts`                                    | #130、#131             | 等清理后再改                                   |
| `apps/web/app/api/travel/schedules/route.ts`                                      | #131                   | 等清理后再改                                   |
| `apps/web/app/api/map/administrative-areas/route.ts`                              | #128                   | 等清理后再改                                   |
| `apps/web/app/api/map/tile-proxy/route.ts`                                        | #119、#128             | 等清理后再改                                   |
| `apps/web/app/api/settings/bootstrap/route.ts`                                    | #119                   | 等清理后再改                                   |
| `package.json`、`.github/workflows/ci.yml`                                        | #128、#130、#131、#140 | 等清理后再加脚本与 CI 门禁                     |
| `docs/DEPLOYMENT.md`                                                              | #128                   | 等清理后再补文档                               |
| `deploy/nginx/*`、`docs/ROOT_PATH_MIGRATION.md`、`scripts/web-build-artifact.ps1` | #140                   | 由 #150a 的新增 include 文件隔离，不改现有文件 |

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
- 保留 `/api/v1/public/*` 与带 `version` 的 `tile-proxy` 现有豁免。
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

同时把 `markResponseNoStore` 的泛型约束从 `NextResponse` 放宽到 `Response`，以便 `Response.json()` 与 `NextResponse` 共用。

### 3. 公开 Route Handler 清单

所有成功（2xx）分支都调用 `applyApiCachePolicy(response, '<path>')`；4xx/5xx 分支保持 `no-store`。

| 文件                                                       | 策略路径                        | 备注                                                                              |
| ---------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------- |
| `apps/web/app/api/map/markers/route.ts`                    | `/api/map/markers`              | try 与两个降级成功分支都要加；502 分支 no-store                                   |
| `apps/web/app/api/map/administrative-areas/route.ts`       | `/api/map/administrative-areas` | #128 占用                                                                         |
| `apps/web/app/api/map/poi-categories/route.ts`             | `/api/map/poi-categories`       | 502 分支 no-store                                                                 |
| `apps/web/app/api/map/tile-providers/route.ts`             | `/api/map/tile-providers`       | 配置型数据                                                                        |
| `apps/web/app/api/map/spatial-profile/route.ts`            | `/api/map/spatial-profile`      | 发布型数据                                                                        |
| `apps/web/app/api/map/unmined-regions/route.ts`            | `/api/map/unmined-regions`      | 502 分支 no-store                                                                 |
| `apps/web/app/api/transit/overview/route.ts`               | `/api/transit/overview`         | 30/60/120                                                                         |
| `apps/web/app/api/transit/legacy-overview/route.ts`        | `/api/transit/legacy-overview`  | 60/300/600                                                                        |
| `apps/web/app/api/transit/network-health/route.ts`         | `/api/transit/network-health`   | 300/900/3600                                                                      |
| `apps/web/app/api/transit/station-details/route.ts`        | `/api/transit/station-details`  | 300/900/3600                                                                      |
| `apps/web/app/api/transit/service-notices/route.ts`        | `/api/transit/service-notices`  | 60/300/600                                                                        |
| `apps/web/app/api/transit/mode-profiles/route.ts`          | `/api/transit/mode-profiles`    | 300/900/3600                                                                      |
| `apps/web/app/api/transit/screen/route.ts`                 | `/api/transit/screen`           | 30/60/120                                                                         |
| `apps/web/app/api/travel/schedules/route.ts`               | `/api/travel/schedules`         | #131 占用                                                                         |
| `apps/web/app/api/travel/journeys/route.ts`                | `/api/travel/journeys`          | 400/503 分支 no-store                                                             |
| `apps/web/app/api/travel/holiday-calendars/route.ts`       | `/api/travel/holiday-calendars` | 3600/86400/86400，已到 1 天上限                                                   |
| `apps/web/app/api/services/entries/route.ts`               | `/api/services/entries`         | 300/900/3600                                                                      |
| `apps/web/app/api/operations/feed/route.ts`                | `/api/operations/feed`          | 60/300/600                                                                        |
| `apps/web/app/api/operations/legacy-assets/route.ts`       | `/api/operations/legacy-assets` | 300/900/3600                                                                      |
| `apps/web/app/api/settings/bootstrap/route.ts`             | `/api/settings/bootstrap`       | #119 占用                                                                         |
| `apps/web/app/api/search/wiki/route.ts`                    | `/api/search/wiki`              | 空查询分支也统一走 helper，补 `stale-while-revalidate=600`                        |
| `apps/web/app/api/image-placeholder/route.ts`              | `/api/image-placeholder`        | 404 no-store                                                                      |
| `apps/web/app/api/material-symbols/[iconName]/route.ts`    | `/api/material-symbols`         | 保留 ETag；404 no-store                                                           |
| `apps/web/app/api/map/poi-icons/[iconId]/route.ts`         | `/api/map/poi-icons`            | 由 1 年 immutable 降为 `max-age=86400, immutable`                                 |
| `apps/web/app/api/map/marker-icons/[...iconPath]/route.ts` | `/api/map/marker-icons`         | 由 1 年 immutable 降为 `max-age=86400, immutable`；所有错误分支 no-store          |
| `apps/web/app/api/map/tile-proxy/route.ts`                 | `/api/map/tile-proxy`           | 非 version 分支用表值；version 分支继续由 `map-history.ts` 管理；400/404 no-store |

### 4. 投稿图片继续保持 `private-no-store`

`/api/map/poi-submission-images` 在状态门禁实现前不放开：

- 当前路由无条件返回 `public, max-age=31536000, immutable`，但只按文件名读取，不校验投稿是否已发布、公开、驳回或归档。
- 本 PR 的策略表把它放在 `alwaysNoStoreApiPrefixes`，`proxy.ts` 继续写 `Cache-Control: no-store`（策略名 `private-no-store`）。
- 后续单独实现 `route-controlled`：仅 `status === 'published' && visibility === 'public'` 的引用可升级为缓存；待审/驳回/私有/归档/查询失败一律 `404 + no-store`（fail closed）。
- #163 合入后按 `route-controlled` 切换：已发布公开引用才 immutable，其余 `404 + no-store`；#163 未合并前本 PR 不改变运行时。
- 该事项不阻塞本 PR；在状态门禁落地前不得把该前缀改成公开缓存。

#### 4.1 `.png` 扩展名绕过 no-store 的根因

`apps/web/proxy.ts:4-5` 的 `staticAssetPattern` 包含 `png`、`jpg`、`jpeg`、`gif`、`webp`、`avif` 等扩展名。当前条件先命中静态资源例外，所以：

```text
GET /api/map/poi-submission-images/abc.png
→ staticAssetPattern.test(pathname) === true
→ proxy.ts 不写 no-store
→ 路由自己的 public, max-age=31536000, immutable 直接生效
```

已确认 `apps/web/app/api/map/poi-submission-images/[imageId]/route.ts` **不按扩展名分支**：所有图片都走同一个 handler，按 `imageId` 读取文件。根因在代理层顺序，不在扩展名判断。

该缺陷已由热修 [#163](https://github.com/LindongCityServer/yct-v2/pull/163) 承接（分支 `fix/poi-submission-image-cache-privacy`）；本 PR 只保留策略表约束与验证用例，避免重复改路由或 proxy。后续接入时仍需保证：

- `/api/*` 必须先按 `resolveApiCachePolicy` 判定；静态资源例外只用于非 `/api/*` 路径。
- `alwaysNoStoreApiPrefixes` 的 `/api/map/poi-submission-images` 已覆盖 `.png`、`.jpg`、`.jpeg`、`.gif`、`.webp`、`.avif`、`.svg`、`.json` 等所有子路径。
- 验证脚本新增扩展名用例，并在 proxy 行为门禁中断言 `.png` 返回 `no-store`（当前门禁会以「`.png 投稿图片仍绕过 no-store`」失败，证明缺口存在）。
- 当前投稿图 404 响应没有 `Cache-Control`；#163 部署后才会写 `no-store`。
- 状态门禁落地前，不允许把该前缀改成 `public-cacheable` 或 `route-controlled`。

### 5. 与 #119 `tile-proxy-policy.ts`、图标 31536000 的收敛顺序

现状差异：

| 项                      | 本策略表                                   | 现网 / #119 合入后                                                                                                                                                     | 说明                                                                  |
| ----------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `/api/map/tile-proxy`   | `max-age=300, stale-while-revalidate=3600` | `proxy.ts` 当前覆盖为 `no-store`（现网生效值）；表 `300/swr3600` 是目标值；#119 合入后 `tileCacheControl` = `max-age=300, s-maxage=3600, stale-while-revalidate=86400` | #119 合入后才形成第二份事实源                                         |
| `/api/map/poi-icons`    | `max-age=86400, immutable`                 | 路由仍为 `max-age=31536000, immutable`                                                                                                                                 | 表是目标值，尚未生效                                                  |
| `/api/map/marker-icons` | `max-age=86400, immutable`                 | 路由仍为 `max-age=31536000, immutable`                                                                                                                                 | 同上                                                                  |
| version 历史瓦片        | 1 天上限                                   | `map-history.ts:323` 仍为 31536000 immutable                                                                                                                           | 后续 PR 或产品例外；#119 只加 `X-Content-Type-Options`，未改 31536000 |

收敛顺序（建议）：

1. **#119 先合**。`apps/web/lib/tile-proxy-policy.ts` 的 `tileCacheControl` 成为瓦片代理的唯一值；后续接入 PR（待开）不在策略表里复制第二份瓦片常量，改为从该模块 import，或在 `resolveApiCacheControl('/api/map/tile-proxy')` 中委托给它。
2. **#128/#130/#131 合入**。处理它们对 `proxy.ts`、公开 Route Handler、`http-cache.ts` 的改动；如果 #131 合入，特别是 `publiclyCacheableApiPaths` 与 `markResponsePubliclyCacheable`（见第 6 节）。
3. **后续接入 PR（待开）接入**。此时才：
   - 非 version 瓦片使用 #119 的 `tileCacheControl`；
   - poi-icons / marker-icons 从 31536000 降到 86400；
   - version 历史瓦片按第 5.1 节收口。
4. **生产验收**。在后续接入 PR 完成前，不要把表里的 86400 描述成「已生效」；现网仍是 31536000。

#### 5.1 version 历史瓦片 1 年 immutable

`apps/web/lib/map-history.ts:323` 的 version 历史瓦片仍为 `public, max-age=31536000, immutable`，超过本次 1 天新鲜度上限。该路径已由 `proxy.ts:47-50` 单独豁免；历史瓦片 31536000 由后续 PR 或产品例外收敛，#119 只加 `X-Content-Type-Options`，未改 31536000。二选一：

- 改为 `max-age=86400, immutable`，与本表一致；
- 或在产品验收中明确记录“历史版本瓦片按版本不可变，允许超过 1 天”的例外。

### 6. 与 #131 `markResponsePubliclyCacheable` 的合并范式（#131 合入后适用）

如果 #131 合入，会带来两份需要收口的实现（未合入前不存在）：

- `apps/web/proxy.ts` 的 `publiclyCacheableApiPaths`：硬编码 markers / poi-categories / schedules 三个公开路径。
- `apps/web/lib/http-cache.ts` 的 `markResponsePubliclyCacheable(response, maxAgeSeconds)`：按 `maxAge * 10` 生成 `stale-while-revalidate`。

合并原则：**公开路径只保留 `apiCachePolicies` 一份，缓存值只保留表内 `cacheControl` 一份。**

具体做法：

1. 如果 #131 合入，删除 `proxy.ts` 的 `publiclyCacheableApiPaths`，`proxy.ts` 只调用 `resolveApiCachePolicy(stripBasePath(pathname), request.method)`。`/api/*` 必须先于 `staticAssetPattern` 判定，修复 `.png` 绕过。
2. #131 合入后，保留 `markResponsePubliclyCacheable` 作为底层写头函数，但把第二个参数改为完整 `Cache-Control` 字符串；不要再按 `maxAge * 10` 推导 `stale-while-revalidate`，否则 1 天上限会被放大到 10 天。
3. 新增 `applyApiCachePolicy(response, pathname)`：查 `resolveApiCacheControl(pathname)`，2xx 时调用 `markResponsePubliclyCacheable(response, cacheControl)`，非 2xx 时 `markResponseNoStore(response)`。
4. #131 合入后，把三个调用点（markers、poi-categories、schedules）改为 `applyApiCachePolicy`，后续新增公开接口也只改策略表。
5. 在门禁里增加源码断言：`proxy.ts` 不得再出现 `publiclyCacheableApiPaths` 或硬编码的公开路径字面量。该断言是行为门禁的补充，不替代真实 `proxy` 调用。

### 7. `YCT_REQUIRE_PROXY_CACHE_POLICY` 清障后接入片段（不落盘）

当前状态：`YCT_REQUIRE_PROXY_CACHE_POLICY` 未启用；默认 9 pass / 2 skip。**合并本 PR 不会自动拦截缓存漂移**，必须手动运行门禁，或在清障后接入 CI。

前置条件：`proxy.ts` 已按本清单接入策略表；如果 #131 已合入，`publiclyCacheableApiPaths` 已删除。未满足前置条件时门禁按预期失败（当前首条为 `.png` 绕过）。

`package.json` / `ci.yml` 当前被 #128/#130/#131/#140 占用，本 PR 不抢这两处；清障后建议补以下入口：

```diff
--- a/package.json
+++ b/package.json
@@
+    "api:cache-policy:check": "tsx --test scripts/checks/verify-api-cache-policy.ts",
+    "api:cache-policy:gate": "YCT_REQUIRE_PROXY_CACHE_POLICY=1 tsx --test scripts/checks/verify-api-cache-policy.ts",
```

```diff
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@
+      - name: API cache policy
+        run: pnpm api:cache-policy:check
+      - name: API cache policy proxy gate
+        run: pnpm api:cache-policy:gate
```

门禁不是源码正则：它通过 `apps/web/lib/api-cache-policy-proxy-probe.ts` 直接调用真实的 `proxy.ts`，断言公开/私有/`.png`/POST/HEAD 的实际响应头。源码断言只用于检查「有没有第二份公开路径列表」。

## 验证

```bash
pnpm exec tsx --test scripts/checks/verify-api-cache-policy.ts
pnpm --filter @yct/web typecheck
pnpm build
```

proxy 接入后追加：

```bash
YCT_REQUIRE_PROXY_CACHE_POLICY=1 pnpm exec tsx --test scripts/checks/verify-api-cache-policy.ts
```

当前预期：

- 默认：9 pass / 2 skip（两条 proxy 行为门禁跳过）。
- 门禁模式：2 fail；首条应为 `.png 投稿图片仍绕过 no-store`，第二条为 `proxy.ts` 仍有硬编码公开路径或未导入策略表。接入完成后应变为 11 pass。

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
3. 无数据迁移、无 schema 变更。
