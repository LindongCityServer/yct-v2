# 问一问（/ask）信息覆盖缺口

更新时间：2026-12-15

本文只盘点“站内已经有、但问一问拿不到”的信息。问一问的检索和工具清单在
`apps/web/lib/assistant/retrieval.ts` 与 `apps/web/lib/assistant/tools/`，MCP 复用同一份工具。
账号位置、群聊隐私与“暂未接入”的账号数据路由见
[ASSISTANT_INTENT_ROUTING.md](./ASSISTANT_INTENT_ROUTING.md)。

## 已经覆盖

| 信息                                     | 入口                                                                          |
| ---------------------------------------- | ----------------------------------------------------------------------------- |
| 运营公告、提醒、内容流与正文             | 预检索 + `search_site_content` / `get_operation_detail`                       |
| 服务目录、常见问题、社交入口             | 预检索 + `search_site_content`                                                |
| 地图地点、分类、周边、沿线               | 预检索 + `search_places` / `nearby_places` / `along_line_places`              |
| 公交、地铁、有轨电车线路与站点           | 预检索 + `search_transit`（含未开通线路状态与站序）                           |
| 首末班、下一班、特殊班次                 | `line_timetable`（未开通线路只返回状态，不给首末班）                          |
| 客运班次、起终点换乘                     | `plan_journey` / `query_travel_schedules`                                     |
| 地图路线规划（步行、公交、驾车等）       | `plan_route`                                                                  |
| 路线导航（模拟，不跟随实时位置）         | `plan_route` 返回模拟导航入口，`plan_navigation` 返回逐向导航指令和链接       |
| 真实城市地铁（CGo OpenMap）              | `metro_station` / `metro_line`（含站外换乘、免费/付费规则、对端站与国铁接驳） |
| 版本更新日志与版本说明                   | `search_release_notes`（与 `/services/changelog` 共用发布清单）               |
| 地点公告、客运停运/调整公告              | `poi_notices` / `service_notices`                                             |
| 线网数据健康                             | `network_health`                                                              |
| Wiki 检索                                | `search_wiki`                                                                 |
| 中国铁路车站档案（POC 已接）             | `railway_station`（共享查询包 `@yct/railway-query`）                          |
| 中国铁路车次（POC 已接）                 | `railway_train`（完整经停 / 正晚点 / 车型）                                   |
| 车站大屏（POC 已接）                     | `railway_bigscreen`（12306 出发 / 到达）                                      |
| 动车组车组运用（POC 已接）               | `railway_emu`（配属 + 近期担当，共享包）                                      |
| 车次字头规则（POC 已接）                 | `railway_prefix`（共享包字头表）                                              |
| 城市天气（POC 已接，仅登录）             | `weather_current`（共享包 `@yct/weather-query`）                              |
| 物料模板清单与工作台操作说明             | `list_material_templates` + 页面指南                                          |
| 页面功能说明、界面图例、路线/地图操作    | 页面指南与 UI 指南                                                            |
| 点名玩家的位置（不给在线状态、不列全量） | 预检索 + 玩家位置快照                                                         |
| 当前登录账号绑定的最后位置               | 预检索                                                                        |
| 问一问彩蛋资料                           | 彩蛋提示词                                                                    |

## POC：中国铁路（已接）

- 共享查询包 `packages/railway-query` 提供本地车站快照、车站解析、车次查询（RailGo 主源 + 12306 备用）、
  车站大屏、车组查询（`queryEmu`）和车次字头表；
- 网页问一问工具：`railway_station`、`railway_train`、`railway_bigscreen`、`railway_emu`、`railway_prefix`，
  返回摘要、引用和 `station` / `train` / `board` / `list` 卡片（问一问通过 SSE `cards` 事件渲染）；
- 机器人 `railway.mjs` / `railjourney.mjs` 的车站索引、车次 / 正晚点、车站大屏、车组、字头表都已切到共享包
  （`queryTrain` / `queryStationBoard` / `queryEmu` / `loadPrefixBook`），机器人只保留交路、QQ 文案、卡片和限流；
  网页与 MCP 复用同一套查询实现；
- 铁路工具当前仍匿名可用（是否像天气一样限制登录未定）；网页当前没有全国铁路详情页，卡片先自包含；
  若后续做落地页，建议挂在 `/services/railway`（并入服务目录，而不是单开顶级 `/railway`）。
- 数据边界：站内资料（地图 / 线路 / 班次 / 公告 / Wiki）来自虚构的临东市服务器；`railway_*` 与
  `weather_current` 返回现实世界数据。工具描述、系统提示与 MCP initialize 都要求模型说明来源、
  不要把临东班次和现实车次混用。

## POC：城市天气（已接，仅登录）

- 共享查询包 `packages/weather-query`（`@yct/weather-query`），与 QQ 机器人 `/天气` 共用查询层；
- 工具：`weather_current`（`city` 必填，`days` 1-7 默认 3），返回摘要、1 条天气引用和 `weather` 卡片
  （当前温度大字 + 体感 / 湿度 / 风、多日温度区间条、预警条、昨日一行、数据来源）；
- 数据：高德（服务端配置 Key 时）/ wttr.in、Open-Meteo 昨日、中央气象台预警；上游失败静默降级；
- 访问限制：工具标记 `requiresAuth`。网页问一问登录后可用；QQ 单聊 / 群聊（带机器人签名）可用；
  匿名 MCP 不暴露该工具，直接调用返回「仅登录雨城通（临东通）后可用」；
- 服务端环境变量：`YCT_WEATHER_AMAP_KEY`（优先）→ `WEATHER_AMAP_KEY` → `AMAP_KEY`，都为空则回退 wttr.in；
- 通用机制：`AssistantTool.requiresAuth` + `AssistantToolRunContext.authenticated`，后续第三方接口工具一行开启。

## 没覆盖的公开信息

### 1. 服务器状态与在线玩家数（已补齐）

- 站内接口 [`/api/operations/server-status`](../apps/web/app/api/operations/server-status/route.ts)
  返回 `availability`（online/offline/unknown）、`checkedAt`、`latencyMs`、
  `onlinePlayerCount` 和 `onlinePlayers`（在线玩家 `name`、`x`、`z`、`lastSeenAt`）。
- 该接口已注册为问一问 / MCP 的只读工具 `get_server_status`，回答在线人数和在线玩家名单。
- 顶栏状态胶囊悬停展开在线玩家，QQ 机器人 `/人数`、`/在线人数`、`/谁在线` 也展示同一份名单。
- 仍待定：是否把服务器状态补进 `/api/v1/public`。目前只开放站内接口，避免另起一套公开契约。
- 玩家位置接口 [`/api/map/player-locations`](../apps/web/app/api/map/player-locations/route.ts)
  继续提供带 `presence` 的坐标；问一问的玩家检索
  （`apps/web/lib/assistant/player-retrieval.ts`）仍只返回被点名玩家的位置，不提供按坐标检索任意玩家。

### 2. 更新日志与版本说明（已补齐）

- `apps/web/release-notes.json` 与 `release-history.json` 在构建时合并为发布清单，站内 `/services/changelog` 直接读取；
- 问一问与 MCP 通过只读工具 `search_release_notes` 按版本或关键词检索同一份清单，不再只回答不知道；
- 工具注册在共享工具表，网页问一问、QQ 机器人问一问与 MCP 自动同步。

### 3. 电报工具的码表与资费

- `/services/telegraph` 有完整的中文电码转换、计费、拍发和收报流程；
- 问一问只有页面指南（`ui-guide.ts` 的 telegraph 条目），不能替用户算资费或转电码；
- QQ 机器人已经用站内码表实现了 `/电码`，但网页版问一问没有对应工具。

建议：把电码转换和资费计算抽成只读工具，问一问和 QQ 机器人共用。

### 4. 物料模板的预览信息

- `list_material_templates` 只给模板名称、说明和工作台入口；
- 模板的具体字段、预览图、可填示例没有进入问一问上下文；
- 用户问“某模板长什么样/要填哪些字段”时只能回答大概。

建议：在模板工具里补字段清单和预览图 URL（如果以后做图片回复）。

### 5. 地图测量

- 地图有测距/测量面板，页面指南有说明；
- 没有类似 `plan_route` 的数值测量工具，问一问不能替用户算两点距离或面积。

建议：如确有需求，再加只读测量工具；否则保持页面指南即可。

### 6. 玩家实时在线状态（已补齐）

- `/api/operations/server-status` 的 `onlinePlayers` 提供在线玩家名单，顶栏、问一问和 QQ 机器人共用；
- 地图 `/api/map/player-locations` 继续提供坐标、`presence` 和最后出现时间；
- 离线时名单为空数组，状态未知时不返回名单，避免把过期或不在线的玩家当作实时信息。

## 不应该进入问一问的私有数据

以下数据即使站内存在，也不应注册成问一问或 MCP 工具：

- 账号、登录会话、服务器账号验证结果；
- 后台审核记录、物料审计、分析事件、投稿队列；
- 票务订单、乘车人信息、支付状态；
- 内部任务、调度日志、上传临时文件；
- 未发布草稿、审核中的内容和后台管理数据。

这些数据的读取需要登录态和角色校验，问一问目前以匿名只读为主，不能为了覆盖率破坏边界。

## 建议优先级

| 优先级 | 缺口                      | 理由                                       |
| ------ | ------------------------- | ------------------------------------------ |
| 已完成 | 服务器状态 + 在线玩家名单 | 顶栏、问一问和 QQ 机器人共用同一份接口数据 |
| 已完成 | 更新日志                  | 已有发布清单，工具按版本和关键词返回摘要   |
| P1     | 电报码表与资费            | 站内已有完整逻辑，适合抽成共享工具         |
| P2     | 物料模板字段/预览         | 依赖模板数据结构，收益中等                 |
| P2     | 地图测量                  | 使用频率不确定，先保留页面指南             |

QQ 机器人这边已经先补了电码、天气、IP、历史等本地能力；服务器状态与更新日志已按“网页端先补工具，
机器人通过 `/ask` 复用”的方式接入。
