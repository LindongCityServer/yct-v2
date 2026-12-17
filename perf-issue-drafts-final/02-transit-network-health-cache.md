# [高] `/api/transit/network-health` TTFB p50 6.30s / p95 35.5s：每次请求重复做 O(站点×地点) 覆盖扫描且无任何结果缓存

- 仓库：`yct-v2`
- 范围：`apps/web/app/api/transit/network-health/route.ts`、`apps/web/lib/transit-network-health.ts`、`apps/web/lib/transit-network-planning-data.ts`、`apps/web/lib/server-cache.ts`、`apps/web/lib/transit-cache-invalidation-listeners.ts`
- 类型：性能 / 缓存 / 算法复杂度
- 状态：本地草稿，未发布 GitHub、未建分支、未改源码

## 0. 一句话结论

`network-health` 的最终报告**没有任何缓存**：每个请求都重新构建站点/路段/运营方拓扑，并对“站点 × 规划地点”做多轮 600 米半径全量扫描；页面 SSR 与 API 还会各算一遍。同时，规划数据源失败时负结果没有缓存，源站慢/超时会叠加到 p95。建议先做**报告级 stale-while-revalidate 缓存 + 发布事件失效 + 失败负缓存**（低风险，直接压掉重复计算），再做**空间网格索引**把冷计算从秒级降到百毫秒级；文件预计算作为多实例/冷启动兜底，不作为第一步。

## 1. 现状与实测证据

| 指标 | 实测 |
|---|---|
| TTFB p50 | 6.30 s |
| TTFB p95 | 35.5 s |
| 计算模式 | 每个请求重复 O(站点×地点) 的 600 米覆盖扫描 |
| 结果缓存 | 无 |
| 页面与 API | 同一份报告各计算一次 |

代码事实：

- API 路由强制动态且不设缓存头：`apps/web/app/api/transit/network-health/route.ts:4`、`:6-8`。
- 页面同样强制动态并直接调用同一函数：`apps/web/app/services/transit-network-health/page.tsx:9`、`:12`。
- 底层数据有缓存，但**报告没有缓存**：
  - 线网总览进程缓存 30s：`apps/web/lib/transit-data.ts:28`、`:42-44`。
  - 规划地点数据进程缓存 5min：`apps/web/lib/transit-network-planning-data.ts:25`、`:48-56`。
  - `readTransitNetworkHealthReport()` 只负责取数后立刻 `buildTransitNetworkHealthReport()`：`apps/web/lib/transit-network-health.ts:133-139`。

因此“数据”是缓存的，“计算”没有缓存；每个请求仍要重新跑完整分析。

## 2. 根因

### 2.1 报告没有结果缓存，也没有“过期旧值”降级

`apps/web/lib/transit-network-health.ts:133-139`：

```ts
export async function readTransitNetworkHealthReport(): Promise<TransitNetworkHealthReport> {
  const [overview, planningData] = await Promise.all([
    readTransitOverview(),
    readTransitNetworkPlanningData().catch(() => emptyPlanningData),
  ]);
  return buildTransitNetworkHealthReport(overview, planningData);
}
```

- 没有任何 `createTimedCache` / `revalidate` / ETag。
- `buildTransitNetworkHealthReport()` 每次都会重新执行全部统计与建议生成（`:141-155`）。
- 页面和 API 各自调用，意味着一次页面访问 + 一次前端 API 刷新会算两遍。

### 2.2 一次 build 内部存在多轮全量扫描，且按模式重复

`buildTransitNetworkHealthReport()`：

- 先算“全部线路”一份：`:145`。
- 再对每个出现的 mode 各算一份：`:146`、`:157-184`（`buildScopeStats` 在 `:169-183` 被重复调用）。
- 每个 scope 内部：

| 扫描 | 代码位置 | 复杂度 |
|---|---|---|
| 每个停靠点解析站点坐标：`points.find` + `points.filter` | `lib/transit-network-planning-data.ts:67-84`，在 `transit-network-health.ts:221-224` 每个 stop 调用 | O(站点数 × 地点数) |
| 道路节点覆盖：`roadPoints.filter(locatedStations.some(...))` | `transit-network-health.ts:409-416` | O(道路点 × 站点) |
| 已覆盖规划地点：`analyzedPoints.filter(locatedStations.some(...))` | `:460-469` | O(地点 × 站点) |
| 站点需求：`locatedStations.map(... analyzedPoints.filter ...)` | `:470-499` | O(站点 × 地点) |
| 潜在需求热点：`analyzedPoints.map(... analyzedPoints.filter ...)` | `:500-534` | **O(地点²)** |
| 分类周边统计：每个分类再对 `stationDemand × analyzedPoints` 扫描 | `:555-579`（7 个分类） | O(7 × 站点 × 地点) |
| 建议：未覆盖地点扫描 | `:958-972` | O(地点 × 站点) |
| 建议：未覆盖道路扫描 | `:997-1006` | O(道路点 × 站点) |
| 建议：高需求站点目标 | `:1037-1061` → `:1212-1263` | O(站点 × 地点) |

单 scope 约为 **11–12 × 站点数 × 地点数 + 地点数²**；再乘以 `1 + 模式数`（模式数由数据决定，通常为个位数）。若模式数为 6–7，整体约为 **80–90 × S×P + 7–8 × P²** 次 `Math.hypot` 距离计算（`coordinateDistance` 在 `:1584-1586`）。

按“站点约 1e3、规划地点约 2e3”的量级估算，单次请求就是上亿次距离计算，与 p50 6.3s 相符；冷启动/缓存同时过期时叠加远程取数，出现 35.5s p95。

> S/P 为按 582 KB 标记快照与 423 KB 线路快照的规模估算，实施前应在目标数据上打印实际计数作为基线。

### 2.3 规划数据源失败没有负缓存，失败会反复打满超时

- 默认标记源超时 6s：`apps/web/lib/runtime-config.ts:432`（`YCT_MARKER_BDSLM_TIMEOUT_MS ?? 6000`）。
- `readTransitNetworkPlanningData()` 的 loader 失败时，`createTimedCache` 会恢复旧 entry 并抛出（`apps/web/lib/server-cache.ts:22-35`）。
- 调用方在缓存外层 `.catch(() => emptyPlanningData)`（`transit-network-health.ts:136`），所以**失败结果不会进入缓存**：下一次请求继续尝试远程，继续等最多 6s。
- 远程源慢或间歇失败时，这会直接抬高 p95，并且与 2.2 的计算耗时叠加。

### 2.4 页面与 API 重复计算

`page.tsx:12` 与 `route.ts:7` 都调用 `readTransitNetworkHealthReport()`。没有共享缓存时，两个入口各自跑一遍完整分析。

### 2.5 `analyzedAt` 每次变化，无法做 ETag/304

`transit-network-health.ts:149` 每次都写 `analyzedAt: new Date().toISOString()`。即使其他字段完全相同，响应体也不同，无法用内容哈希做稳定 ETag。缓存报告后 `analyzedAt` 会随缓存周期稳定，才具备做条件请求的基础。

## 3. 改动范围

| 文件 | 改动 |
|---|---|
| `apps/web/lib/server-cache.ts` | 新增 `createStaleWhileRevalidateCache`：单 key 在途加载去重 + `generation` 防失效回写（或给 `createTimedCache` 增加可选 SWR 参数，保持现有调用行为不变） |
| `apps/web/lib/transit-network-health.ts` | `readTransitNetworkHealthReport()` 接入 SWR 缓存；导出 `clearTransitNetworkHealthReportCache()` |
| `apps/web/lib/transit-network-planning-data.ts` | 失败负缓存（短 TTL）；导出 `clearTransitNetworkPlanningDataCache()` |
| `apps/web/lib/transit-cache-invalidation-listeners.ts` | 在现有数据集/POI/班次变更事件上同时清报告缓存与规划数据缓存 |
| `apps/web/app/api/transit/network-health/route.ts` | 增加 `Cache-Control`（依赖草稿 1 的 no-store 收窄）与可选 `ETag` |
| `apps/web/app/api/health/route.ts` 或内部任务 | 生产启动后触发一次后台预热（复用 `scheduleQqBotMaterialWarmup` 模式） |
| `scripts/checks/verify-transit-network-health.ts`（新增） | 同数据下报告逐字段一致性、缓存命中、失效行为、网格索引正确性 |
| （可选）`apps/web/app/api/internal/tasks/transit-network-health/recompute/route.ts` | 文件预计算入口，受内部 token 保护 |
| （可选）`.yct-data/transit-network-health-report.json` | 预计算产物，原子写入 |

## 4. 方案对比与推荐

| 方案 | 做法 | 优点 | 缺点 | 建议 |
|---|---|---|---|---|
| A. 进程内 SWR 缓存 | 报告按 5min TTL 缓存；过期先返回旧值，后台单飞刷新 | 改动小、无新存储、立刻消除重复计算 | 单实例有效；发布后最多 TTL 才能看到新数据（用事件失效缩短） | **第一步必做** |
| B. 算法索引 | 600 米网格分桶 + 站点/地点索引；复用需求统计 | 冷计算从秒级降到百毫秒级；多实例也受益 | 改动较大，需要严格验证边界与浮点一致性 | **第二步做** |
| C. 文件异步预计算 | 内部任务/发布事件后写 `.yct-data/transit-network-health-report.json`，接口读文件 | 冷启动也快；可跨进程共享（同一文件系统） | 新增产物与原子写/并发写约束；JSON 存储多实例仍不安全 | **可选，第三步** |

推荐路线：**A → B →（按需）C**。A 解决“每次请求重复算”，B 解决“冷计算本身慢”，C 只在多实例或冷启动 SLA 必须保证时启用。

## 5. 实施步骤

### 5.1 第一步：报告级 SWR 缓存（低风险）

在 `apps/web/lib/server-cache.ts` 增加一个独立的 SWR 缓存，不动现有 `createTimedCache` 语义：

```ts
interface SwrEntry<T> {
  key: string;
  value: T;
  freshUntil: number;
  staleUntil: number;
}

interface InflightLoad<T> {
  key: string;
  promise: Promise<T>;
}

export function createStaleWhileRevalidateCache<T>(ttlMs: number, staleMs: number) {
  let entry: SwrEntry<T> | undefined;
  let inflight: InflightLoad<T> | undefined;
  let generation = 0;

  function startLoad(key: string, loader: () => Promise<T>): Promise<T> {
    // 并发去重：同一 key 的在途加载只有一个，所有调用方复用同一个 promise
    if (inflight?.key === key) {
      return inflight.promise;
    }

    const startedGeneration = generation;
    let promise: Promise<T>;
    promise = loader()
      .then((value) => {
        // 失效发生在加载期间：丢弃旧结果，避免覆盖 clear() 之后的新状态
        if (startedGeneration === generation) {
          entry = {
            key,
            value,
            freshUntil: Date.now() + ttlMs,
            staleUntil: Date.now() + ttlMs + staleMs,
          };
        }
        return value;
      })
      .finally(() => {
        if (inflight?.promise === promise) {
          inflight = undefined;
        }
      });

    inflight = { key, promise };
    return promise;
  }

  return {
    read(key: string, loader: () => Promise<T>): Promise<T> {
      const now = Date.now();

      if (entry?.key === key) {
        if (entry.freshUntil > now) {
          return Promise.resolve(entry.value);
        }
        if (entry.staleUntil > now) {
          // stale-while-revalidate：立即返回旧值，后台复用同一个 inflight
          void startLoad(key, loader).catch((error) => {
            console.warn('[transit-network-health] 后台刷新失败，继续使用旧值。', error);
          });
          return Promise.resolve(entry.value);
        }
      }

      return startLoad(key, loader);
    },

    clear(): void {
      generation += 1;        // 让所有在途 load 的结果失效
      entry = undefined;
      inflight = undefined;   // 后续请求重新加载；旧 promise 仍会完成，但不会提交
    },
  };
}
```

在 `transit-network-health.ts`：

```ts
const reportCache = createStaleWhileRevalidateCache<TransitNetworkHealthReport>(
  5 * 60 * 1000,   // 5 分钟新鲜
  30 * 60 * 1000,  // 之后 30 分钟仍可先返回旧值
);

export async function readTransitNetworkHealthReport(): Promise<TransitNetworkHealthReport> {
  return reportCache.read('transit-network-health', async () => {
    const [overview, planningData] = await Promise.all([
      readTransitOverview(),
      readTransitNetworkPlanningData(),
    ]);
    return buildTransitNetworkHealthReport(overview, planningData);
  });
}

export function clearTransitNetworkHealthReportCache(): void {
  reportCache.clear();
}
```

**并发去重与失效时序**

| 时刻 | 事件 | 行为 |
|---|---|---|
| t0 | A 请求，无缓存 | `startLoad` 创建 L1；B 同时到达，命中同一 `inflight`，复用 L1，loader 只执行一次 |
| t0+5m | C 请求，进入 stale 窗口 | 立即返回旧值；`startLoad` 创建刷新 L2；D 同时到达复用 L2 |
| L2 完成 | 刷新成功 | 以**完成时刻**写入 `freshUntil = now + 5m`、`staleUntil = now + 35m` |
| T | 发布事件调用 `clear()` | `generation++`，清空 `entry` 与 `inflight`；T 之后的 E 请求创建 L3 |
| T 之后 | 旧 L2 完成 | `startedGeneration !== generation`，结果被丢弃，不覆盖 L3/新 entry |
| L3 失败 | 无可用缓存 | 请求收到错误，下一次重试；**不会**回退到已失效的旧报告 |
| stale 窗口内 L2 失败 | 未调用 `clear()` | 保留旧 `entry` 与旧值，直到 `staleUntil`；后续请求仍可返回旧值 |

关键点：

- **并发去重**：`inflight` 是唯一在途槽；冷启动、stale 刷新、失效后重算都复用它，避免多请求同时打满 CPU。
- **失效时序**：`clear()` 递增 `generation` 并丢弃 `inflight`；旧加载即使后完成也不会写回，保证“先失效、后加载”的顺序。
- **失败语义**：stale 窗口内刷新失败保留旧值；`clear()` 之后失败不保留旧值，避免发布后继续展示旧报告。
- **单 key 约束**：本缓存只服务 `transit-network-health` 一个固定 key；若未来多 key，`entry`/`inflight` 必须改为 `Map`，不能直接复用。

要点：

- TTL 5 分钟与 `transit-network-planning-data.ts:25` 对齐，避免“报告比地点数据更新”的错觉。
- 过期后返回旧值时不要 `await` 刷新，避免把 p95 拉回秒级。
- 刷新失败保留旧值，不把错误抛给页面；日志记录一次失败原因。
- 首次无缓存时仍需等待完整计算，因此配合 5.5 的启动预热。

### 5.2 发布/编辑事件失效

复用现有事件入口 `apps/web/lib/transit-cache-invalidation-listeners.ts:28-40`：

- 事件列表已包含 `TransitDataRevisionPublished`、`TransitDataRevisionStationUpdated`、`TransitDataRevisionLine*`、`TransitModeProfile*` 等（`:6-24`）。
- 在同一循环里追加：
  - `clearTransitNetworkHealthReportCache()`
  - `clearTransitNetworkPlanningDataCache()`（新增导出）
- POI 变化也会影响规划地点：把 `PoiPublished`、`PoiSubmissionUpdated`（几何/空间字段变化）、`PoiArchived` 加入需要清报告缓存的订阅，或复用 `routing-topology-invalidation-listeners.ts:13-29` 的同一批事件。
- 注意注册时机：监听器在 `transit-data-workflow.ts:44`、`transit-mode-profile-workflow.ts:8`、`/api/internal/events/process` 中注册；确认发布路径会 import 到，避免“发布了但没清缓存”。

效果：正常发布后首个请求就能看到新报告；事件没覆盖到的极端情况下，最坏 5 分钟 TTL 兜底。

### 5.3 规划数据失败负缓存

把失败处理从“缓存外层 catch”移到缓存函数内，成功/失败分别使用不同 TTL：

```ts
const planningDataCache = createTimedCache<TransitNetworkPlanningData>(5 * 60 * 1000);
let planningFailure:
  | { key: string; data: TransitNetworkPlanningData; expiresAt: number }
  | undefined;

export async function readTransitNetworkPlanningData(): Promise<TransitNetworkPlanningData> {
  const config = readRuntimeConfig();
  const cacheKey = [
    config.unminedMapBaseUrl,
    config.markerBdslmTimeoutMs,
    config.poiSubmissionStorePath,
  ].join('|');

  if (planningFailure?.key === cacheKey && planningFailure.expiresAt > Date.now()) {
    return planningFailure.data;
  }

  try {
    return await planningDataCache.read(cacheKey, readTransitNetworkPlanningDataUncached);
  } catch (error) {
    const data: TransitNetworkPlanningData = {
      points: [],
      sourceMessage: `规划地点源暂不可用：${
        error instanceof Error ? error.message : '未知错误'
      }`,
      staticSourceAvailable: false,
    };
    planningFailure = { key: cacheKey, data, expiresAt: Date.now() + 60 * 1000 };
    return data;
  }
}
```

核心约束：

1. **失败结果缓存 30–60s**，避免连续请求各等 6s；
2. 失败缓存到期后重新尝试源站；
3. 成功结果仍按 5 分钟缓存；
4. `sourceMessage` 保留可诊断信息，页面/接口仍能区分 `staticSourceAvailable=false`；
5. 改造后删除 `transit-network-health.ts:136` 外层的 `.catch(() => emptyPlanningData)`，避免两层降级语义混淆。

同时导出：

```ts
export function clearTransitNetworkPlanningDataCache(): void {
  planningDataCache.clear();
  planningFailure = undefined;
}
```

### 5.4 第二步：空间网格索引替换重复全量扫描

目标：保持数值完全一致，只改变“候选集生成”。

1. **站点/地点索引**
   - 为 `planningData.points` 建两个索引：
     - `markerId → point`（替换 `resolveTransitStationCoordinate` 的 `points.find`，`transit-network-planning-data.ts:67`）；
     - `normalizedLabel → point[]`（替换 `points.filter`，`:77`；必须复用 `normalizeMarkerLabel` 的同一套归一化，`transit-network-planning-data.ts:195-200`）。
   - 站点坐标解析从 O(停靠点 × 地点数) 降为 O(停靠点)。

2. **600 米网格**
   - 以 `catchmentRadius = 600`（`transit-network-health.ts:28`）为网格边长，把规划地点分桶：`cellKey = floor(x/600), floor(z/600)`。
   - 查询某站点/地点周边 600 米时，只遍历自身及相邻 8 个格子（3×3），再做一次精确 `coordinateDistance <= 600` 判断。
   - **边界正确性**：3×3 邻域足以覆盖半径 600 的所有点（点在相邻格最多跨一格）；必须保留原始距离判断，不能只按格子命中。
   - 这样 `coveredPointIds`、`stationDemand`、`placeCategories`、建议扫描都只处理邻域候选，整体从 O(S×P) 降为 O((S+P)×k)。

3. **复用中间结果**
   - `stationDemand`（`:470-499`）计算时已经得到每个站点的 `nearbyPoints`，把它保留下来供 `demandHotspots`（`:580-594`）、`placeCategories`（`:555-579`）、`buildDemandSuggestionTargets`（`:1212-1263`）复用，避免重复 `filter`。
   - `coveredPointIds`（`:460-469`）与热点扫描（`:500-534`）共用同一份网格索引与点邻域候选，消除 O(P²) 的重复邻域构建。
   - `buildSpatialStats` 的道路覆盖（`:409-416`）复用同一网格索引。

4. **模式维度**
   - `buildModeStats`（`:157-184`）仍按模式过滤线路，但把“地点网格索引”和“点邻域结果”在 `buildTransitNetworkHealthReport` 顶层构建一次并传入各 scope，避免每个模式重建。
   - `buildScopeStats` 的入参增加只读的 `planningIndex`，不要在每个 scope 内重建。

5. **数值一致性**
   - 继续使用同一个 `coordinateDistance` 与 `roundMetric`（`:1628-1630`），不要改成近似距离或提前取整。
   - 索引只决定“候选集”，最终仍用原始距离判断 `<= catchmentRadius`。

### 5.5 启动预热

复用已有预热模式（`apps/web/lib/qq-bot-material-warmup.ts:15-40`，由 `/api/health` 触发）：

- 新增 `scheduleTransitNetworkHealthWarmup('health')`，生产环境延迟到事件循环后执行一次。
- 预热只调用 `readTransitNetworkHealthReport()`，失败只记日志，不影响健康检查返回。
- 避免把预热放进 `instrumentation.ts`：仓库已有注释说明 Next dev 会把 instrumentation 再编译到 Edge/浏览器（`qq-bot-material-warmup.ts:1-12`），沿用 health 触发更稳。

### 5.6 HTTP 缓存与条件请求

依赖草稿 1 的 no-store 收窄后，在 `route.ts` 设置：

```ts
export const dynamic = 'force-dynamic';

return NextResponse.json(report, {
  headers: {
    'Cache-Control': 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
  },
});
```

可选 ETag：

- 用报告中的 `analyzedAt` 作为弱 ETag（`W/"<analyzedAt>"`），缓存期间稳定。
- 请求头 `If-None-Match` 命中返回 304，减少重复传输。
- 不要在每次请求重新 `JSON.stringify` 后做哈希；大对象哈希本身有成本。

### 5.7 可选第三步：文件异步预计算

只有在以下条件成立时再做：

- 需要多实例共享；或
- 冷启动/部署后首个请求必须低于 2s，且预热不可靠。

实现：

- 新增内部路由 `POST /api/internal/tasks/transit-network-health/recompute`，使用 `lib/internal-task-auth.ts` 的 `authorizeInternalTaskRequest`（参考 `app/api/internal/tasks/run/route.ts:20-23`）。
- 计算完成后原子写入 `.yct-data/transit-network-health-report.json`：先写 `*.tmp`，`fs.rename` 覆盖；不要原地截断写。
- 接口读取顺序：内存 SWR → 文件产物（校验 `schemaVersion` 与 `generatedAt` 在 15 分钟内）→ 现场计算。
- 触发方式：
  - 计划任务每 10 分钟调用一次；或
  - 订阅 `TransitDataRevisionPublished` / `PoiPublished` 后 debounce 5s 触发一次。
- 并发约束：yct-v2 当前是 JSON 文件存储 + 单 Node 实例（`docs/DEPLOYMENT.md:227`、`:365-374`）；文件写入必须单写者、原子替换，多实例部署前必须换成共享存储，否则会出现后写覆盖与读到半文件的问题。

## 6. 验收指标

### 6.1 性能

| 指标 | 目标 |
|---|---|
| 缓存命中 TTFB p50 | ≤ 150 ms |
| 缓存命中 TTFB p95 | ≤ 400 ms |
| 缓存未命中（索引后）计算耗时 p95 | ≤ 1.2 s |
| 端到端 TTFB p50 | ≤ 300 ms（当前 6.30 s） |
| 端到端 TTFB p95 | ≤ 1.5 s（当前 35.5 s） |
| 部署后首个请求 | ≤ 3 s（有预热则 ≤ 1 s） |
| 缓存命中率 | ≥ 95%（5 分钟 TTL 下） |
| 进程内存增量 | ≤ 20 MB |

### 6.2 正确性

- 同一数据集下，改造前后报告逐字段一致：
  ```bash
  curl -sS "$BASE/api/transit/network-health" | jq -S 'del(.analyzedAt)' > after.json
  # 与改造前保存的 before.json 做 diff，必须为空
  diff -u before.json after.json
  ```
- `buildTransitNetworkHealthReport` 的纯函数测试：用固定 fixture 对比“暴力扫描”和“网格索引”输出，浮点字段完全相等。
- 边界用例：距离恰好 600、跨网格边界、空地点集、站点无坐标、地点无分类。

### 6.3 缓存与失效

- 连续 10 次请求，只有第 1 次执行完整计算（日志/计数器验证）。
- **冷启动并发去重**：50 个并发请求同时打空缓存，loader 只执行 1 次，所有响应 `analyzedAt` 相同。
- **stale 并发去重**：进入 stale 窗口后 50 个并发请求，刷新只执行 1 次，所有请求立即拿到旧值。
- **失效时序**：在刷新进行中触发 `clear()`，旧刷新完成后不得写回；`clear()` 之后的新请求拿到新 `analyzedAt`，旧值不出现。
- **失效后失败**：`clear()` 之后加载失败，请求返回错误并允许重试，不得回退到已失效的旧报告。
- 发布一次线路数据集后，≤ 60s 内报告中的 `lineCount`/`analyzedAt` 更新。
- 规划源不可达时：首个请求 ≤ 6s 失败，后续 60s 内请求 ≤ 200ms 返回降级结果且 `staticSourceAvailable=false`。
- 页面与 API 在同一 TTL 窗口内 `analyzedAt` 相同（共享缓存生效）。
- 多实例说明：当前为单实例；若扩容，需确认每个实例的缓存与事件失效行为，或切换到文件/共享存储方案。

## 7. 风险与回滚

| 风险 | 说明 | 缓解 |
|---|---|---|
| 缓存陈旧 | 发布后最长 5 分钟才更新 | 事件失效（5.2）+ TTL 上限；验收要求 60s 内可见 |
| 在途刷新回写 | `clear()` 后旧加载才完成，把旧报告写回缓存 | `generation` 校验丢弃旧结果；`clear()` 同时清空 `inflight`；用“刷新中失效”用例覆盖 |
| 事件未注册 | 某些发布路径没 import 监听器 | 在发布工作流与 `/api/internal/events/process` 双入口注册；补测试 |
| 多实例不一致 | 事件总线是进程内 `InMemoryEventBus`（`lib/app-event-bus.ts:10`），缓存也在进程内 | 当前单实例可接受；扩容前改文件预计算或外部缓存，并在文档标注 |
| 负缓存掩盖恢复 | 源恢复后最长 60s 仍返回降级 | 失败缓存 TTL 控制在 30–60s；`sourceMessage` 可见 |
| 网格索引漏点 | 只查 1 格或未做精确距离判断 | 3×3 邻域 + 原始 `<= 600` 判断 + 边界单测 |
| 数值漂移 | 索引改变遍历顺序导致排序/舍入差异 | 保持原比较器与 `roundMetric`；fixture 全量 diff |
| 内存增长 | 缓存报告 + 索引常驻 | 报告单份（约百 KB 级）；索引请求级构建，不长期持有 |
| 文件预计算并发写 | JSON 文件被并发覆盖/读到半文件 | 单写者 + 临时文件 + `rename`；多实例前禁用 |

回滚：

1. `readTransitNetworkHealthReport` 去掉缓存包装，恢复每次计算（单文件改动）。
2. 删除新增的事件失效调用与负缓存；`server-cache.ts` 的新函数可保留但不再使用。
3. HTTP 缓存头移除，`proxy.ts` 恢复 no-store（与草稿 1 一并回滚即可）。
4. 文件预计算方案回滚：删除内部路由与产物，接口回退到内存缓存/现场计算；无数据迁移。

## 8. 依赖与顺序

- **依赖草稿 1**：HTTP 缓存验收（`s-maxage=900`）需要先完成 no-store 收窄；进程内缓存不依赖草稿 1，可先上。
- 依赖现有事件总线与监听器注册机制（`transit-cache-invalidation-listeners.ts`、`routing-topology-invalidation-listeners.ts`）。
- 文件预计算依赖 `.yct-data` 可写与部署目录持久化（`docs/DEPLOYMENT.md:227`、`:365-374`）。
- 建议顺序：
  1. 5.1 SWR 缓存 + 5.5 预热（当天可验证 p50/p95 下降）
  2. 5.2 事件失效 + 5.3 负缓存（保证正确性与 p95）
  3. 5.4 网格索引（降低冷计算）
  4. 5.6 HTTP 缓存（与草稿 1 同步上线）
  5. 5.7 文件预计算（仅按需）

## 9. 工作量估算

| 工作项 | 估算 |
|---|---|
| SWR 缓存 + 预热 + 失效监听 | 1–1.5 人日 |
| 规划源负缓存与降级 | 0.25–0.5 人日 |
| 网格/名称索引 + 中间结果复用 | 2–3 人日 |
| 一致性 fixture + 边界测试 + 压测 | 1 人日 |
| HTTP 缓存头 + ETag（配合 #1） | 0.25–0.5 人日 |
| 文件预计算（可选） | 1.5–2 人日 |
| **合计（不含可选）** | **4.5–6.5 人日** |
| **合计（含可选）** | **6–8.5 人日** |

## 附录 A：定位基线与计数

```bash
BASE=${BASE:-https://yct.shangxiaoguan.top}

# TTFB 分布（20 次）
for i in $(seq 1 20); do
  curl -sS -o /dev/null -w '%{time_starttransfer}\n' "$BASE/api/transit/network-health"
done | sort -n | awk '{a[NR]=$1} END {print "p50=" a[int(NR*0.5)], "p95=" a[int(NR*0.95)]}'

# 保存改造前报告，供逐字段 diff
curl -sS "$BASE/api/transit/network-health" | jq -S 'del(.analyzedAt)' > /tmp/network-health-before.json
```

## 附录 B：复杂度自查清单

- `transit-network-health.ts:145` 全量 scope + `:146` 每模式 scope：实际跑了 `1 + 模式数` 次。
- `:500-534` 的 `analyzedPoints × analyzedPoints` 是唯一的 O(P²)，优先消除。
- `:555-579` 是 7 个分类 × 站点 × 地点，索引后应只遍历邻域候选。
- `transit-network-planning-data.ts:67`、`:77` 的 `find`/`filter` 是每个停靠点都会执行的隐藏 O(站点×地点)，先做索引收益明显。
- `:1584-1586` 的 `Math.hypot` 可保留；如索引后仍是热点，再评估 `Math.sqrt(dx*dx+dz*dz)`，但必须做数值一致性测试。
