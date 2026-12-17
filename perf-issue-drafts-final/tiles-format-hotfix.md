> 路径约定：本文所有路径均为仓库相对路径（相对 yct-v2 根），不使用本机绝对路径。
> 拆分说明：本文为 06-A（阻断热修），由原「markers 与瓦片解耦」草稿独立成篇，可单独发布；配套改造见 06-B（`markers-tile-decoupling.md`）。

# Issue 06-A：阻断热修 —— 瓦片格式回退 jpeg 导致整层 404、底图全空

- 仓库：yct-v2
- 严重级别：**阻断**
- 建议标签：`bug`、`map`、`tiles`、`hotfix`
- 影响面：`/map` 全部瓦片渲染
- 证据来源：性能实测 + 2026-12-17 上游站实测探测
- 预估：**0.5–1 人日**，可单独合入、可单独回滚

## A1. 现状与实测证据

客户端实测（4 次冷启动中的一轮）：

| 指标 | 实测 |
| --- | --- |
| 格式探测失败后一轮瓦片 | 177/177 = 404，底图全空 |
| 探测超时 | 3s |
| 失败后负缓存 | 30s（期间持续错误） |
| 恢复方式 | 只能人工改配置 / 等下次探测成功 |

上游站实测（2026-12-17）：

```
GET  https://map.shangxiaoguan.top/unmined.map.properties.js
     → 200, 444B, 0.13s, imageFormat: "webp", minZoom -9, maxZoom 3
HEAD https://map.shangxiaoguan.top/tiles/zoom.0/0/0/tile.0.0.webp
     → 200, Content-Type: image/webp, Content-Length: 11900, ETag "6b1e9251-2e7c"
GET  .../tile.0.0.jpeg → 404
```

结论：站点是 `webp`，代码在探测失败时回退 `jpeg` → 「探测一超时，整层必然 404」。文档 `docs/MAP_INTEGRATION.md:37` 仍写「当前静态站为 `jpeg`」，已过期；同文件 46-49 行把 `YCT_UNMINED_TILE_FORMAT` 描述为「仅兜底」，与实现「显式配置优先」口径相反。

## A2. 根因（文件 / 函数）

- `apps/web/lib/unmined-map-metadata.ts:15-22`：`metadataTimeoutMs = 3000`、`metadataFailureTtlMs = 30 * 1000`，失败结果以 `null` 进 `metadataCache`（第 49-53 行）。
- `apps/web/lib/map-tile-templates.ts:51`、`80-84`：`defaultUnminedTileImageFormat = 'jpeg'`，`buildUnminedTileTemplate` 在格式未知时直接写 `.jpeg`。
- `apps/web/lib/unmined-map-metadata.ts:63-73`：`pickUnminedTileImageFormat` 的优先级是「显式配置 → 探测 → jpeg」，探测失败即落到 jpeg；而 `docs/MAP_INTEGRATION.md:46-49` 声明 env「只用于 properties 读不到时兜底」，文档与实现口径相反。
- `apps/web/components/map-stage.tsx:8841-8849`：当前瓦片 `<img>` 无 `onError`，404 后没有任何降级或提示。
- 运维环境 `YCT_UNMINED_TILE_FORMAT` 为空（`.env.example:95`），所以每次冷启动都依赖那次 3s 探测。

## A3. 改动范围（只碰格式回退链路，不动代理与部署）

| 文件 | 改动 |
| --- | --- |
| 部署环境变量 | 显式配置 `YCT_UNMINED_TILE_FORMAT=webp`（当前站点实测值），并在 `.env.example:95` 补注释说明取值与影响 |
| `apps/web/lib/map-tile-templates.ts` | 兜底从固定 `jpeg` 改为候选链 `webp → png → jpeg` 的首项；导出候选链常量供前端降级复用 |
| `apps/web/lib/unmined-map-metadata.ts` | `metadataFailureTtlMs` 30s → 5s；`pickUnminedTileImageFormat` 返回值附带来源标记（config / probe / fallback） |
| `apps/web/components/map-stage.tsx` | `TileLayerView`（8841-8849）与 `HistoryTileView`（8883-8901）加 `onError` 扩展名降级：`webp → png → jpeg`；每源每会话只探测一次（`sessionStorage`）；降级生效时 HUD 提示一次 |
| `scripts/checks/verify-map-tile-formats.ts` | 新增用例：声明 webp 时不得产出 jpeg；负缓存 ≤ 5s；候选链顺序固定 |
| `docs/MAP_INTEGRATION.md:36-49` | 两处一起改：37 行「当前静态站为 jpeg」→「webp」；46-49 行的取值优先级由「env 仅兜底」改为「显式配置优先 → properties 探测 → 候选链」，并写明配置后站点换格式需同步更新配置（或依赖降级链自愈） |

**口径统一决定**：本 issue 以「`YCT_UNMINED_TILE_FORMAT` 显式配置优先」为准（改动落点为文档，不动实现优先级）。理由：探测是 3s 网络调用，故障时无法保证确定格式；显式配置让阻断热修可以只靠一条配置止血。文档 46-49 行是本 issue 的必改项，与代码同步后不再存在「仅兜底」的矛盾表述。

明确不改：`apps/web/proxy.ts`、`deploy/nginx/*`、`/api/map/tile-providers` 的响应时序（时序改造属于 06-B，避免热修扩大范围）。

## A4. 实施步骤

1. 部署侧配置 `YCT_UNMINED_TILE_FORMAT=webp`（最先落地，单条配置即可止血），同时把 `docs/MAP_INTEGRATION.md:46-49` 改为「显式配置优先」，消除与实现的矛盾。
2. 改 `map-tile-templates.ts` 兜底与候选链，补单测。
3. 改 `unmined-map-metadata.ts` 负缓存时长与来源标记。
4. 加前端 `onError` 降级链与会话内一次性探测；HUD 提示复用现有 `MapHudChip`。
5. 更新文档与 `verify-map-tile-formats.ts`，跑 `pnpm map:tiles:check`。

## A5. 量化验收指标

| 指标 | 当前 | 目标 | 采集方式 |
| --- | --- | --- | --- |
| 抽检 10 张瓦片 HTTP 状态 | 全 404 | 10/10 = 200 | `curl` 采样 |
| 一轮瓦片 404 数 | 177 | 0 | 浏览器 Network |
| 探测失败后的自愈时间 | 30s 且仍错 | ≤ 5s 且降级到可用格式 | 断网模拟 + 计时 |
| 降级链额外请求 | 无 | ≤ 1 次/源/会话 | Network 去重统计 |
| `pnpm map:tiles:check` | 绿 | 绿（新增用例通过） | CI |

## A6. 风险与回滚

| 风险 | 缓解 | 回滚 |
| --- | --- | --- |
| 运维显式配置 webp 后站点又改格式 | 保留候选链与 `onError` 降级；HUD 提示便于发现 | 清空 `YCT_UNMINED_TILE_FORMAT` 回到探测 |
| `onError` 降级链放大请求 | 只对失败瓦片触发，每源每会话一次 | 移除 `onError` 降级，仅保留配置 |
| 负缓存缩短后探测频率上升 | 5s 仅作用于失败；成功仍缓存 5 分钟 | 恢复 30s |

## A7. 依赖与顺序

- 无前置依赖，**应最先合入**；06-B 与壳层 issue 的 preload 都以本项为前提。
- 与 06-B 共享 `apps/web/lib/map-tile-templates.ts`、`apps/web/lib/unmined-map-metadata.ts`，06-B 在本项合入后基于新实现继续改（避免冲突）。
