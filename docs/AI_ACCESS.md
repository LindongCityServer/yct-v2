# AI 接入基线

更新时间：2026-12-15

雨城通采用“A+B+D”的 AI 接入路线：先建设可发现的语义化页面和稳定公共只读 API，再通过 MCP 提供只读工具服务。当前不部署大模型、Embedding、向量数据库或站内 RAG Worker；网页版问一问优先使用访问者自己配置的模型 Key，也可以由站点配置可选的默认 Key。

## 当前公开边界

公共层只读取已经发布或明确公开的读模型，不读取草稿、审核记录、账号、后台、内部任务、票务订单和登录会话。

当前公共 API 入口：

| 能力               | 路径                              |
| ------------------ | --------------------------------- |
| API 目录           | `/api/v1/public`                  |
| OpenAPI            | `/api/v1/public/openapi`          |
| 运营内容           | `/api/v1/public/operations`       |
| 单条运营内容       | `/api/v1/public/operations/{id}`  |
| 服务目录           | `/api/v1/public/services`         |
| 公共交通概览       | `/api/v1/public/transit/overview` |
| 站内设施详情       | `/api/v1/public/transit/stations` |
| 地图地点和线路标记 | `/api/v1/public/map/markers`      |
| 地图路线规划       | `/api/v1/public/map/route-plan`   |
| 周边地点           | `/api/v1/public/map/nearby`       |
| 沿线地点           | `/api/v1/public/map/along-line`   |
| 班次查询           | `/api/v1/public/travel/schedules` |

公共响应统一使用 `data` 和 `meta`：

```ts
interface PublicApiMeta {
  apiVersion: 'v1';
  generatedAt: string;
  sourceStatus: 'ready' | 'not_configured' | 'unavailable';
  locale: 'zh-CN' | 'zh-Hant' | 'en';
  timezone: 'Asia/Shanghai';
  asOf?: string;
  canonicalUrl?: string;
  message?: string;
}

interface PublicApiErrorResponse {
  error: {
    code: 'not_found' | 'source_unavailable';
    message: string;
  };
  meta: PublicApiMeta;
}
```

AI 或第三方客户端处理时间敏感数据时，必须同时检查 `sourceStatus`、`generatedAt`、`asOf` 和 `timezone`，不能只根据正文作出“当前状态”判断。

## A 层：可发现性

当前提供：

- `/robots.txt`：允许公开页面，禁止账号、后台、认证和内部接口。
- `/sitemap.xml`：包含公开固定页面、已发布运营内容和交通线路详情。
- `/llms.txt`：提供页面、API 和 OpenAPI 的导航，不复制整库内容。
- 根布局 `WebSite` JSON-LD。
- 运营内容页 `Article` JSON-LD。
- FAQ 页 `FAQPage` JSON-LD。

`llms.txt` 只是辅助导航，不是事实源。时间敏感事实必须回到公共 API，并引用 `canonicalUrl`。

## B 层：公共只读 API

公共接口运行在现有 Next.js standalone 应用内，复用当前已发布读模型。默认响应使用短缓存和 `Access-Control-Allow-Origin: *`，但不会开放写入能力。

地图标记接口优先读取 `.yct-data/map-marker-public-snapshot.json` 中最近一次成功快照；内部任务 `runInternalTasks` 只调度后台刷新（响应的 `mapMarkerSnapshot.status` 为 `scheduled/skipped`，并携带上一次刷新结果 `lastRefresh`），不阻塞事件与通知等关键任务。刷新最长 120s，结果写入同目录 `map-marker-snapshot-refresh-status.json`，并反映在 `/api/health` 的 `mapMarkerSnapshot.lastRefresh`。公开 AI 请求和 `/api/map/markers` 本身都不再写快照。响应中的 `asOf` 表示快照数据时间，不能把请求时间当成地图数据更新时间。

生产部署需要确认：

1. `YCT_PUBLIC_SITE_URL` 使用真实公网地址，不能是 `localhost` 或 `127.0.0.1`。
2. 反向代理保留正确的公网 Host 和 HTTPS 协议。
3. 公共 API 的限流、缓存和访问日志由 Nginx 或上游网关承担。
4. 普通发版继续保留 `.env*`、`.yct-data` 和上传素材，不把这些内容打进发布包。

部署包会把本文复制为根目录 `AI_ACCESS.md`，并附带 `check-yct-web-smoke.ps1`。生产启动后执行：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass `
  -File '.\check-yct-web-smoke.ps1' `
  -Origin 'https://yct.shangxiaoguan.top' `
  -BasePath '/'
```

烟雾检查会验证 `robots.txt`、`sitemap.xml`、`llms.txt`、公共 API 目录和 OpenAPI，同时拦截以下配置错误：

- canonical URL 或文档 URL 指向本机、内网端口、错误域名或错误 BasePath。
- `robots.txt` 的 `Host` 或 `Sitemap` 指向 localhost、错误域名或错误 BasePath。
- 公共 API 缺少 `Access-Control-Allow-Origin: *`。
- 反代把公开短缓存覆盖成全局 `no-store`。
- 公共 JSON 接口缺少 `X-Robots-Tag: noindex`。
- 地图标记接口不是 HTTP 200，或无法返回 `apiVersion: v1`。

如果反代需要限流，应根据实际流量和服务器容量在 Nginx 或上游网关中配置，并保留查询参数、`data/meta` JSON 结构和应用响应头。没有确认容量前不要在部署模板中猜测固定限额。

## QQ 机器人（问一问的聊天渠道）

[`integrations/qq-bot`](../integrations/qq-bot/README.md) 是问一问的 QQ 官方机器人接入层，作为独立 Node 进程运行，不进入 Next.js 部署包。它通过 WebSocket 接收群 @ 和单聊消息，再调用 `/api/assistant/chat`，模型 Key 只保存在机器人自己的 `.env` 里。

聊天渠道和网页的差异通过请求体里的 `channel` 表达：`qq-group` / `qq-c2c` 会在系统提示末尾追加更短、纯文本、不带引用编号和链接的回复规则；网页端不传该字段，行为不变。QQ 回复还会按被动消息窗口和次数切段，平台侧限制见 [QQ_BOT.md](./QQ_BOT.md)。

网页版问一问自 2026-12-02 起只允许登录用户使用大模型回答；QQ 机器人没有浏览器登录态，改为用机器人 / 网页端共享的 HMAC secret 对请求体签名（`x-yct-bot-signature`，与物料渲染接口同一套 secret：机器人 `QQ_BOT_MATERIAL_SECRET` ↔ 网页 `YCT_QQ_MATERIAL_SECRET`）。**部署顺序：先升级机器人包，再部署网页包**；网页先上而机器人未升级时，机器人问一问会收到 `bot_signature_required` 并提示升级。网页端未配置该 secret 时机器人问一问返回 `bot_signature_required`（服务端 503）。

## 网页版问一问的登录要求

2026-12-02 起，网页版问一问的**大模型回答**只允许登录用户使用：

- 覆盖 `POST /api/assistant/chat`（聊天）、`POST /api/assistant/suggestions`（AI 推荐项）和 `POST /api/assistant/transcribe`（语音识别）；未登录返回 401 `login_required`，前端沿用站内统一的登录提示并跳转临东通登录。
- 未登录访客仍可使用站内搜索、地图、班次、运营信息和常见问题，只是不能调用模型；访客即使自带模型 Key 也需要先登录。
- QQ 机器人是独立渠道：使用机器人自己的模型 Key，并以共享 secret 签名证明请求来自机器人进程，不受网页登录限制；QQ 用户要用到本人位置 / Wiki 资料时仍需私聊绑定并验证服务器账号。
- 嵌入模式（FluentOS / KJ OS）使用 `SameSite=None` 的独立会话 Cookie，读取登录态时会额外校验请求来自本站页面（同源 `Sec-Fetch-Site` 或本站 Origin），避免被跨站页面借用登录态。

## 网页版问一问的模型 Key

网页版问一问优先使用访客自己配置的模型 Key；部署方也可以配置站点级默认模型，让登录后的访客无需填写 Key 直接提问（大模型回答仍要求登录，见上一节）：

| 环境变量                     | 说明                                                     |
| ---------------------------- | -------------------------------------------------------- |
| `YCT_WEB_ASSISTANT_KEY`      | 站点默认模型 Key；留空则不启用                           |
| `YCT_WEB_ASSISTANT_PROVIDER` | 默认服务商：`deepseek` / `glm` / `mimo`，默认 `deepseek` |
| `YCT_WEB_ASSISTANT_MODEL`    | 默认模型名；留空使用该服务商的默认模型                   |

解析顺序：登录校验 → 访客 Key → 站点默认 Key → 401 `missing_key`。访客配置自己的 Key 时优先使用访客的，费用也记在访客账上。`GET /api/assistant/config` 只告诉浏览器“站点是否提供默认模型 + 服务商/模型”，不返回 Key；前端据此决定直接提问还是引导访客配置。

使用站点默认 Key 时，聊天和推荐项接口按来源 IP 做进程内限流（聊天 8 次/分钟、推荐项 20 次/分钟）；公网部署仍应由 Nginx 或上游网关承担主要限流。聊天接口只接受 JSON 请求体，语音转写接口接受 multipart 上传，因此后者在使用站点默认 Key 时额外校验同源 `Origin`。

## 网页版问一问的语音输入

问一问的语音输入由 DeepSeek 语音识别（`POST https://api.deepseek.com/v1/tools/asr`）提供，接口说明见 [DeepSeek 语音识别](https://api-docs.deepseek.com/zh-cn/guides/asr/)。浏览器只在用户主动录音时采集麦克风，把单声道 PCM 重采样为 16 kHz、16 位 PCM WAV，再上传到 `/api/assistant/transcribe`；服务端只负责转发和错误映射，不保存录音。接口限制与计费以 DeepSeek 文档为准（单段不超过 120 秒 / 8 MiB，按音频时长计费）。

触发方式（期间没有按下其他键，松开 Shift 结束录音并转写）：

- 问一问浮层或 `/ask` 页面已打开、输入框未聚焦时，按住 Shift 1 秒；
- 任意页面双击 Shift，并按住第二下 1 秒（输入框聚焦时单按 Shift 不触发，这条双击按住仍可用）；
- 长按顶栏（或二级页头部）的问一问图标约 0.6 秒，松开结束；短按仍是原来的打开搜索/问一问；
- **导航页 `/map/navigate`**：长按屏幕任意位置约 0.6 秒（按钮、输入框、进度条、弹层等交互区域除外；移动超过约 12px 视为拖动/滑动，短按/点击不触发、保持地图原行为），或双击并按住 Shift；不挂全局面板。导航页问一问的**回答会由语音播报念出**（即使导航语音播报设为关闭）；回答期间普通导航播报延后到回答结束按最新情况补播，近提醒会打断回答并在播报完成后从被打断那句的开头继续。顶部单句界面无图标/标题眉/材质背景/按钮，文字白色常规字重居中，顶端色带向下均匀淡化；点击界面外区域或按 Esc 关闭。录音开始/结束、回答就绪、错误和手势提醒有短提示音（独立于导航语音播报）。手势提醒仅在运行/暂停态出现、开始导航约 20 秒后只提醒一次（准备页/到达页不提示；更多 → 问一问手势提醒一个开关同时控制文字与语音；用过一次或关闭 allPages 后不再提醒）。

焦点在输入框里时不会响应单次长按 Shift，避免和输入法、大小写输入冲突；普通双击 Shift 打开问一问的既有行为保留。转写结果写入输入框，不会自动发送。

语音识别 Key 的优先级：

1. 访客在账号设置里配置的 DeepSeek Key（服务商选 DeepSeek 时自动复用）；
2. 站点级专用语音 Key `YCT_DEEPSEEK_ASR_KEY`；
3. 站点默认聊天 Key `YCT_WEB_ASSISTANT_KEY`（仅当默认服务商是 DeepSeek）；
4. 环境里已有的 `DEEPSEEK_API_KEY`；
5. 都没有时返回 `voice_key_missing`，界面提示配置 Key。

使用站点默认 Key 时，`/api/assistant/transcribe` 只接受同源浏览器请求（校验 `Origin` 与 Host；反向代理需要保留 Host，或配置 `x-forwarded-host` / `YCT_PUBLIC_SITE_URL`），并按来源 IP 做进程内限流（每分钟 10 次）；公网部署仍应由 Nginx 或上游网关承担主要限流。

语音识别只负责把录音转成文字，不改变聊天侧的 Key 规则；语音转写同样要求登录（2026-12-02 起），未登录返回 401 `login_required`。

## 事件边界

公共只读请求本身不发布领域事件。未来如果增加搜索索引或 MCP 审计，应由现有业务事件驱动监听器：

| 事件                           | 后续消费者               |
| ------------------------------ | ------------------------ |
| `ContentPublished`             | 更新运营内容索引         |
| `ContentArchived`              | 删除运营内容索引         |
| `EntityTranslationUpdated`     | 更新实体名称和别名索引   |
| `TransitDataRevisionPublished` | 更新线路、站点和拓扑索引 |
| `TravelSchedulePublished`      | 更新班次索引             |
| 对应的 POI 发布/更新事件       | 更新地图地点索引         |

监听器只能读取已发布投影并执行异步副作用，不能绕过审核直接改变公共数据。

## D：MCP（已实现）

`/api/mcp` 提供无状态、只读的 Streamable HTTP MCP 服务，与问一问共用同一份工具清单（`apps/web/lib/assistant/tools`），工具变更只注册一次，两端自动同步。

当前工具：

| 工具                      | 能力                                                           |
| ------------------------- | -------------------------------------------------------------- |
| `search_places`           | 按名称或类别检索地图地点                                       |
| `search_transit`          | 检索公交/地铁线路与站点详情，含未开通线路状态                  |
| `nearby_places`           | 以地点为圆心的周边检索                                         |
| `along_line_places`       | 线路沿线地点检索                                               |
| `line_timetable`          | 线路运营状态、首末班、上下行下一班与特殊班次标注               |
| `plan_journey`            | 按客运班次规划起终点换乘                                       |
| `plan_route`              | 地图路线规划（步行、打车、公共交通），可导航方案附模拟导航链接 |
| `plan_navigation`         | 步行/打车路线的逐向导航指令与模拟导航链接                      |
| `poi_notices`             | 地点当前生效的运营公告                                         |
| `service_notices`         | 客运停运与调整公告                                             |
| `network_health`          | 线网数据健康摘要                                               |
| `search_wiki`             | 检索临东 Wiki，区分超时与无结果                                |
| `list_material_templates` | 已发布的物料模板                                               |
| `search_site_content`     | 运营公告、服务目录与 FAQ 检索                                  |
| `search_release_notes`    | 按版本/关键词检索版本更新日志                                  |
| `get_operation_detail`    | 按 ID 读取运营公告正文                                         |
| `query_travel_schedules`  | 按站点、日期、类型浏览客运班次列表                             |
| `get_server_status`       | 服务器状态与在线玩家名单                                       |
| `railway_station`         | 中国铁路车站档案                                               |
| `railway_train`           | 中国铁路车次时刻、经停与正晚点                                 |
| `railway_bigscreen`       | 12306 车站出发/到达大屏                                        |
| `railway_emu`             | 动车组车组配属与近期担当                                       |
| `railway_prefix`          | 车次字头规则                                                   |
| `weather_current`         | 城市天气（需要登录）                                           |
| `metro_station`           | 真实城市地铁车站（含站外换乘/国铁接驳与出入口）                |
| `metro_line`              | 真实城市地铁线路（站序、首末班与未开通区段）                   |

约束：

- 匿名可用，不读取账号、后台、票务订单和登录会话，也没有写入能力。
- 协议版本为 `2025-06-18` / `2025-03-26` / `2024-11-05`，不支持 resources、prompts 和批量请求。
- 引用链接在 MCP 响应中会转换为绝对地址；`initialize` 的 instructions 会给出站点地址与 MCP 端点。
- 当前限流为进程内内存（来源 IP 每分钟 60 次）。多实例部署时应改由上游网关限流，或替换为共享存储实现，否则每个实例会独立计数。
- 工具复用已发布的读模型；`sourceStatus`、`asOf`、时区等时间语义仍以公共 API 或引用中的 `asOf` 为准。
- 问一问里的工具结果还可能带结构化卡片；MCP 只接收 `summary` 与 `references`，不渲染卡片，因此需要 MCP 客户端也能看到的信息必须写进 `summary` 或 `references`。
