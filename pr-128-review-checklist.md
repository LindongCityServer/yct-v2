# PR #128 质量门禁复核清单（基于 head 6ec8bc8，共 10 项）

> 复检方式：生产构建 + `next start` + 手工损坏 `.yct-data` 存储文件实测；`transit:state:check` 7/7、`content:service:archive:check` 5/5、`map:data:health:check` 11/11、typecheck exit 0、`@yct/web build` exit 0。
> 每条都可按“复现 → 观察 → 修复”逐条标注。

| # | 级别 | 位置 | 问题 | 修复建议 |
|---|---|---|---|---|
| 1 | **阻断/高** | `apps/web/lib/transit-data-store.ts:146`（`JSON.parse(source) as TransitDataStoreSnapshot`），消费侧 `apps/web/lib/transit-data.ts:152-178`、`apps/web/lib/map-transit-line-markers.ts:40,139-157` | 存储只做 `JSON.parse` 直接断言，无结构校验。实测把 `transit-data-store.json` 写成 `{"version":1,"revisions":[{"revisionId":"r1","datasetId":"d1","status":"bogus","createdAt":"..."}]}`（revision 缺 `lines`/`stations`）后，冷启动请求：`/api/map/markers` → **500**、`/api/transit/overview` → **500**、`/api/transit/network-health` → **500**，响应体为空；服务端栈 `TypeError: d.lines is not iterable` | 读取时校验结构（`lines`/`stations` 必须是数组，缺字段或未知 status → `invalid`），读取方返回 `not_configured`/`unavailable` 而不是抛；`/api/health` 增加 transit 存储健康项；补“损坏存储不 500”的检查脚本 |
| 2 | **高** | `packages/domain/src/transit-state.ts:24`、`packages/domain/src/poi-state.ts:21`、`packages/domain/src/travel-schedule-state.ts:25` | 三处状态机直接索引 `Transitions[current]`，未知状态即 `TypeError`；路由 `status: result.status ?? 500` 直接 500。实测 `transitionTransitDataRevisionStatus('bogus'/' '/undefined,'archived')` 三例全抛；`/api/admin/transit/datasets/{revisionId}/archive` 命中即 500。本 PR 只修了 content / service-entry，且 `transit:state:check` 7/7 未覆盖非法状态 | 照抄 `packages/domain/src/content-state.ts:30-40` 的 `is*Status` 前置校验（三个模块各一份），并在各自检查脚本补“非法状态返回受控失败、不抛 TypeError”的用例 |
| 3 | **高** | `apps/web/lib/administrative-area-store.ts:97`（`isAdministrativeAreaRecord` 只校验 `status ∈ {draft,published,archived}`） | 区划记录残缺仍被判为已发布。实测 `{"version":1,"areas":[{"id":"a1","status":"published"}]}`（缺 name 等）→ `/api/health` 返回 `status:"ready", publishedCount:1`，`/api/map/administrative-areas` 200 且原样下发残缺对象 | 校验必填字段（名称、几何、父级等），不合法 → `invalid`（health `invalid` + 列表 503），并补该用例 |
| 4 | **高（已修，保留回归）** | `apps/web/app/api/health/route.ts:23-24`、`apps/web/lib/map-marker-snapshot-health.ts`、`apps/web/lib/administrative-area-store.ts:28-38` | 上轮问题：health 泄露存储路径 / 拼接 `error.message`。复核确认已消除：在 transit 存储损坏、区划损坏、地图快照损坏三种情况下，`/api/health` 响应体均无 `/tmp/`、`storePath`、`.yct-data`、`ENOENT`、`Error:`；`administrativeAreas` 仅 `status/areaCount/publishedCount/message`，`mapMarkerSnapshot` 仅 `status/refreshedAt/ageSeconds/markerCount` | 保持现状，把“响应体不含路径”写成断言（`verify-map-data-health.ts` 已有类似用例，建议扩展到 transit 存储损坏场景） |
| 5 | **中（本 head 新引入）** | `apps/web/proxy.ts:45-49`（整条 `/api/map/tile-proxy` 豁免 no-store）+ `apps/web/app/api/map/tile-proxy/route.ts:57,65`（400/404 分支无 Cache-Control） | 实测 400（参数缺失/越界）响应已无 `cache-control`（此前由中间件兜底 no-store）；404（源未配置）属默认可启发式缓存状态码，配置修复后瓦片可能延迟生效 | 两个分支显式 `Cache-Control: no-store`（PR #119 已如此实现，可直接对齐） |
| 6 | **中** | `apps/web/lib/map-marker-snapshot-refresh.ts:35`（`timeoutMs = 10_000`）、`:88`（`AbortSignal.timeout`） | 内部刷新 10s 超时可能短于接口冷启动：实测 `/api/map/markers` 冷进程首请求 16.0s（3 次一致，含不可达上游等待）。刷新会反复失败 → 快照长期 `stale` | 内部刷新默认 30s（或按环境可配）；失败时把 `checkedAt`/失败原因落到可查询状态 |
| 7 | **中** | `apps/web/lib/internal-task-runner.ts:169`（删除了 `mapMarkerSnapshot.status === 'failed'` 的 warning 判定） | 快照刷新改为只调度后，runner 结果恒为 `scheduled/skipped`，任务 HTTP 200 不再反映快照失败；只看任务结果的监控会漏 | runner summary 输出“最近刷新时间/最近失败原因”（可与 `/api/health` 的 `stale/missing` 共用状态） |
| 8 | **低** | `apps/web/app/api/map/administrative-areas/route.ts:12,35` | health 与列表两次独立读文件，存在 TOCTOU：两次读之间文件变化会出现 health=ready 但列表 0 条（或反之） | 一次读取同时返回 `items` 与 `health`，列表直接用同一次结果 |
| 9 | **低** | `apps/web/app/api/map/administrative-areas/route.ts:25` | `missing` 与 `empty` 都返回 200 `sourceStatus=not_configured`，机器可读状态被合并，监控无法区分“没配”与“配了没发布” | 保留 200，但把 `health.status`（`missing`/`empty`）额外透出，例如 `dataStatus` |
| 10 | **低** | `scripts/checks/verify-map-data-health.ts:250,323`、`scripts/checks/verify-transit-state-machine.ts` | 瓦片用例只断言 header 工厂函数，不覆盖路由 400/404，因此第 5 项不会被 CI 抓到；transit 状态机检查无非法状态用例，因此第 2 项即使只修一半也会全绿 | 补两类用例：路由层 400/404 缓存头断言；三个状态机的非法状态断言 |

## 附：复核确认已消除的旧问题（供全栈勾选）

- health / 列表口径矛盾：损坏 JSON → health `invalid` + 列表 503；文件缺失 → `missing` + 200 `not_configured`；仅草稿 → `empty` + 200；已发布 → `ready` + 200 `items`。
- 快照刷新阻塞关键任务：`triggerPublicMapMarkerSnapshotRefresh()` 60ms 返回，第二次返回 `skipped`（`refreshInFlight` 去重），后台独立执行。
- 归档幂等与并发：内容 / 服务条目重复归档 409、非法状态 409 均有测试覆盖；交通 11 处迁移带 `expectedStatus`，并发变更返回 409。
- 瓦片运行行为：合法 source + 上游不可达 → `503` + `no-store` + `Retry-After: 30`；未知历史版本 → 404 + no-store；普通 API 仍 `no-store, max-age=0, must-revalidate`。
