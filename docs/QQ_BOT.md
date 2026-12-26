# QQ 机器人接入（问一问）

更新时间：2026-12-05

本文说明如何把雨城通「问一问」接到 QQ 官方机器人：平台侧需要准备什么、配置文件怎么写、
Windows 服务器怎么部署、出错时先看哪里，以及服务器上的 `codex` 能帮到什么程度。

代码在 [`integrations/qq-bot`](../integrations/qq-bot/README.md)，是一个**独立的 Node.js 进程**，
不进入 Next.js 部署包；卡片在机器人本地渲染，网页发版不会改变机器人发出的卡片。

随机数、算式、中文电码、GB2312、天气、IP 属地、历史上的今天、对对联、随机地点、服务器人数和铁路查询这些快捷指令不走问一问，
它们的用法、外部接口和部署注意见 [QQ_BOT_COMMANDS.md](./QQ_BOT_COMMANDS.md)。

## 1. 接入方式

```text
QQ 群 / 单聊
   │  ① 群里 @机器人，或直接给机器人发单聊消息
   ▼
QQ 开放平台网关（wss://api.bot.qq.com/websocket/）
   │  ② GROUP_AT_MESSAGE_CREATE / C2C_MESSAGE_CREATE
   ▼
integrations/qq-bot（常驻 Node 进程）
   │  ③ POST http://127.0.0.1:3300/api/assistant/chat（SSE）
   ▼
雨城通 Next.js：检索、工具调用、模型回答
   │  ④ SSE：meta / delta / references / done
   ▼
机器人转成 QQ 纯文本，用 msg_id + msg_seq 被动回复
```

选择 WebSocket 而不是 Webhook 的原因：

- 只需要**出站** 443 连接，不用公网回调地址、不用给机器人单独配 HTTPS 证书。
- 不和现有 Next.js 服务的路由、反代、鉴权混在一起，网页发版不受影响。
- 机器人必须保持 WebSocket 在线才能调用发消息接口，常驻进程本来就要维持连接。

问一问本身没有新增接口：机器人调用的是网页端同一个 `/api/assistant/chat`，
提示词、检索和工具都和站内一致，模型 Key 放在机器人自己的 `.env` 里。

区别只在回答形式。网页 `/ask` 面向阅读，会给 Markdown、引用编号、结构化卡片和追问建议；
QQ 是聊天窗口，长回答会刷屏、Markdown 符号会原样显示、引用编号也没有可点的地方。因此机器人：

1. 在请求里带 `channel: 'qq-group' | 'qq-c2c'`，服务端在系统提示末尾追加聊天风格规则：
   先给结论、约 120-180/150-220 字、纯文本、不输出引用编号和链接、不提网页操作、同类条目最多列 3 个。
2. 回答超过约 240 字时，机器人会再调用一次模型把它改写成 180 字左右的群聊消息
   （`QQ_BOT_CONDENSE`）；改写失败或关闭时，本地按整句取舍：保留结论和要点，整段舍弃后面的解释。
3. `QQ_BOT_STYLE=chat` 时还有 360 字的硬上限（`QQ_BOT_CHAT_MAX_CHARS`），到上限也只在完整句子处停，
   不补省略号；同时删掉“打开入口/到页面上点筛选器”这类网页操作说明，默认不附「参考：」标题。
4. 如果模型仍然输出了网页版的 ```ui 卡片指令，机器人会按引用把卡片还原成
   「· 地点名」「线路：A → B → C」「· 班次（08:40 → 09:20）」，而不是丢掉整块，
   避免正文出现“附近有 3 家超市：”后面什么都没有。
5. 客户端始终会去掉链接（包括 `www.` 和裸域名），把 Markdown 表格转成
   「· 170路：首班 06:00，末班 21:30」这样的自然语言列表，避免群里出现竖线和长网址。
6. 服务端在进入主模型前会先做一次确定性的意图分类，判断需不需要本人账号位置、Wiki 资料或
   特定工具；群聊里的“我在哪/离我最近/我是谁/我的票”会直接提示私聊，不会读取账号数据。
   规则和路由矩阵见 [ASSISTANT_INTENT_ROUTING.md](./ASSISTANT_INTENT_ROUTING.md)。

网页端不传 `channel`，提示词和输出完全不变。机器人也要兼容旧版网页：即使服务端还没更新，
最坏情况只是回答仍偏长，客户端会先精炼、再按整句取舍，不会截半句。

## 2. 平台侧准备（一次性）

以下操作只能在 [QQ 开放平台](https://q.qq.com) 完成，`codex` 或任何本地脚本都代替不了。

1. **创建机器人**：`q.qq.com` → 创建机器人 → 在「开发设置」里取得 `AppID` 和 `AppSecret`。
2. **申请事件权限**：在机器人管理端的事件订阅/权限页面勾选「群聊消息」和「单聊消息」，
   对应 `GROUP_AND_C2C_EVENT (1 << 25)`。没有权限时连接会直接以 `4013/4014` 关闭。
3. **配置沙箱**：机器人未上线时只能连沙箱环境（否则报 `4914`）。在沙箱配置里加入测试群或测试成员，
   先用沙箱把流程跑通，再提交上线审核。
4. **把机器人拉进群**：由群主或管理员在群设置里添加机器人；单聊则由用户从机器人资料卡发起。
   机器人不在群里时发消息会报 `40034101/40054003`。
5. **普通问答不需要 Markdown / URL 权限**：本适配只发纯文本和图片消息，且默认去掉回答里的链接，
   避免 `40054010`。手机 QQ 对 Markdown 图片兼容性差，回答配图和指令卡片都改为独立图片消息；
   群聊里图片走主动消息，不占用 `msg_seq`，因此文字仍然只 @ 发起者一次。
   但**群聊绑定会发送一次性链接**；如果没有 URL/链接权限，平台可能拦截并报 `40054010`，
   需要先在开放平台申请。群绑定使用已有的「群聊消息」事件，不需要新增 intent。

官方文档：

- [接入总览](https://bot.q.qq.com/wiki/develop/api-v2/)
- [获取 access_token](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html)
- [WebSocket 方式](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/websocket.html)
- [事件与 Intents](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/payload.html)
- [发送群聊消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages.post.html)
- [发送单聊消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html)

## 3. 配置文件

编辑 [`integrations/qq-bot/.env`](../integrations/qq-bot/.env)（已被 `.gitignore` 忽略）。
同名进程环境变量优先于文件内容，方便以后用 PM2、计划任务或密钥管理工具注入。

### 必填

| 配置项              | 说明                                                              |
| ------------------- | ----------------------------------------------------------------- |
| `QQ_BOT_APP_ID`     | QQ 开放平台机器人 AppID                                           |
| `QQ_BOT_APP_SECRET` | QQ 开放平台机器人 AppSecret                                       |
| `YCT_ASSISTANT_KEY` | 问一问使用的模型 API Key（DeepSeek / GLM / MiMo），不是 QQ 的密钥 |

### 常用

| 配置项                        | 默认值                      | 说明                                                                                                                                   |
| ----------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `YCT_BASE_URL`                | `http://127.0.0.1:3300`     | 网页服务地址；同机部署用本机端口，跨机用公网 `https://` 地址                                                                           |
| `YCT_ASSISTANT_PROVIDER`      | `deepseek`                  | `deepseek` / `glm` / `mimo`                                                                                                            |
| `YCT_ASSISTANT_MODEL`         | `deepseek-v4-flash`         | 模型名，需与网页端支持的模型一致                                                                                                       |
| `YCT_ASSISTANT_LOCALE`        | `zh-CN`                     | `zh-CN` / `zh-Hant` / `en`                                                                                                             |
| `YCT_PUBLIC_BASE_URL`         | 空                          | 站点公网 HTTPS 地址；用于回答配图，指令卡片不再需要                                                                                    |
| `LDPASS_API_BASE_URL`         | 空                          | 临东通 API 根地址；QQ 绑定功能需要                                                                                                     |
| `QQ_BOT_LINK_SECRET`          | 空                          | 临东通内部 QQ 绑定接口的 Bearer secret，必须与临东通一致                                                                               |
| `QQ_BOT_LINK_TIMEOUT_MS`      | `20000`                     | 绑定接口请求超时；公网偶发慢请求时可调大，范围 3-60 秒                                                                                 |
| `QQ_BOT_CONTEXT_SECRET`       | 空                          | 问一问账号上下文签名 secret，必须与网页 `YCT_QQ_CONTEXT_SECRET` 一致                                                                   |
| `QQ_BOT_MATERIAL_SECRET`      | 空                          | 物料渲染 + 问一问请求签名 secret，必须与网页 `YCT_QQ_MATERIAL_SECRET` 一致；未配置时网页启用问一问登录门禁后机器人问一问会被拒绝       |
| `QQ_GROUP_LINK_ENABLED`       | `1`                         | 群聊绑定开关；关闭后群内 `/绑定`、`/确认`、`/我的绑定`、`/解绑` 都提示未开启                                                           |
| `QQ_BOT_GROUP_LINK_TTL_MS`    | `300000`                    | 群 token 缓存 TTL；实际取它和临东通 `expiresAt` 中更早者                                                                               |
| `QQ_BOT_GROUP_LINK_CACHE_MAX` | `10000`                     | 群 token 缓存条数上限；超限按最早过期时间淘汰                                                                                          |
| `QQ_BOT_GROUP_ALLOWLIST`      | 空                          | 只响应这些群 openid，逗号或空格分隔；空表示不限制                                                                                      |
| `QQ_BOT_USER_QPM`             | `6`                         | 每个用户每分钟最多提问次数                                                                                                             |
| `QQ_BOT_GROUP_QPM`            | `20`                        | 每个群每分钟最多提问次数                                                                                                               |
| `QQ_BOT_MAX_CONCURRENCY`      | `3`                         | 同时处理的问一问数量；超出的排队，单会话最多再挂 2 条                                                                                  |
| `QQ_BOT_TRACE`                | `0`                         | 排障用：每条网关事件打一行 `[trace]`（打码后的群/成员、消息 id、内容长度）                                                             |
| `QQ_BOT_STREAM_FIRST`         | `0`                         | 流式首段：模型还在生成时先发第一个完整句子，缩短等待                                                                                   |
| `QQ_BOT_STREAM_MIN_CHARS`     | `100`                       | 首段先发的最小字数，且必须以句号/问号等结尾；表格和代码块会等完整                                                                      |
| `QQ_BOT_STYLE`                | `chat`                      | `chat` 为简短聊天风格；`full` 使用网页版完整格式                                                                                       |
| `QQ_BOT_CHAT_MAX_CHARS`       | `360`                       | chat 模式下客户端兜底上限；提示词已经要求更短                                                                                          |
| `QQ_BOT_CONDENSE`             | `1`                         | 长回答超过阈值时再调用一次模型精炼，关掉可省一次调用                                                                                   |
| `QQ_BOT_CONDENSE_CHARS`       | `180`                       | 精炼目标字数；触发阈值约为该值 + 60 字                                                                                                 |
| `QQ_BOT_SEGMENT_CHARS`        | `900`                       | 单条 QQ 消息的字数上限，超长会切段                                                                                                     |
| `QQ_BOT_ACK`                  | `1`                         | 先发「正在查资料」提示；群聊占一次被动回复，单聊用输入中状态                                                                           |
| `QQ_BOT_APPEND_SOURCES`       | `0`（chat）/ `1`（full）    | 在回答末尾附上参考标题（不带链接）                                                                                                     |
| `QQ_BOT_LINKS`                | `0`                         | 是否保留回答里的 URL；没申请到 URL 权限时保持关闭                                                                                      |
| `QQ_BOT_FOLLOWUPS`            | `0`                         | 是否附上模型生成的追问建议                                                                                                             |
| `QQ_BOT_ANSWER_TIMEOUT_MS`    | `120000`                    | 单次问一问请求超时                                                                                                                     |
| `QQ_BOT_WEATHER_CITY`         | 空                          | `/天气` 兜底城市；默认地点优先按本群随机物料数据源推断（OpenMap 城市中文名 / 示例线网沈阳），推断不出时用这里的真实城市名，例如 `上海` |
| `QQ_BOT_AMAP_KEY`             | 空                          | 高德 Web 服务 Key；配置后天气优先走高德，否则回退 wttr.in（两种来源的「昨天」都另外走 Open-Meteo 免费历史日数据，失败自动省略）        |
| `QQ_BOT_STATE_PATH`           | `state/qq-bot-state.json`   | 签到、发言统计和运势的本地状态文件；更新时保留该目录                                                                                   |
| `QQ_BOT_IMAGES`               | `1`                         | 是否把回答引用里的运营封面作为主动图片发送；需要 `YCT_PUBLIC_BASE_URL`                                                                 |
| `QQ_BOT_CARDS`                | `1`                         | 是否在机器人本地渲染并发送指令结果卡片                                                                                                 |
| `QQ_BOT_CARD_FONT_DIR`        | 空（使用 `assets/fonts`）   | 卡片字体目录；部署时可由 `qqbot:card:assets` 生成                                                                                      |
| `QQ_BOT_CARD_ASSET_DIR`       | 空（使用 `assets`）         | 卡片品牌图标、格纸模板和签文插图目录                                                                                                   |
| `QQ_BOT_BILIBILI`             | `1`                         | 识别消息里的 B 站视频链接，回复标题、UP 主、链接和封面                                                                                 |
| `QQ_BOT_FORTUNE_TEXTS_PATH`   | `data/fortune-texts.txt`    | 今日运势文案，一行一条；修改后重启机器人                                                                                               |
| `QQ_BOT_GROUP_NOTICES_PATH`   | `data/group-notices.json`   | 按群配置的入群/被踢/退群文案                                                                                                           |
| `QQ_BOT_GROUP_ALIASES`        | 空                          | `群openid=旧群号` 映射，把官方 openid 对应到文案配置里的群号                                                                           |
| `QQ_BOT_GROUP_CONFIG_PATH`    | `state/group-modules.json`  | 按群功能开关文件；放在 `state/` 下，更新机器人时保留                                                                                   |
| `QQ_BOT_MODULE_AUDIT_PATH`    | `state/module-audit.jsonl`  | 开关变更审计文件；群号和 openid 打码                                                                                                   |
| `QQ_BOT_MODULE_EDITORS`       | `owner,admin`               | 允许在群里改开关的群身份；留空则只能靠白名单                                                                                           |
| `QQ_BOT_MODULE_ADMINS`        | 空                          | `群openid:成员openid` 白名单，平台不下发角色时兜底                                                                                     |
| `QQ_BOT_MODULE_HINTS`         | `1`                         | 功能关闭后是否提示；同群同功能按下面的 TTL 节流                                                                                        |
| `QQ_BOT_MODULE_HINT_TTL_MS`   | `600000`                    | 关闭提示的节流时间，默认 10 分钟                                                                                                       |
| `QQ_BOT_ACK_DELAY_MS`         | `1000`                      | 有问一问范围被关闭时延后「正在查资料」，避免秒回拦截时先提示再没下文                                                                   |
| `QQ_BOT_PLAYER_EVENTS`        | `0`                         | 是否轮询站内玩家位置；具体发到哪些群由 `/模块 开 玩家进出播报` 决定                                                                    |
| `QQ_BOT_PLAYER_POLL_MS`       | `30000`                     | 玩家位置轮询间隔，最小 10 秒                                                                                                           |
| `QQ_BOT_PLAYER_JOIN_TEXT`     | `🟢 {name} 进入了服务器`    | 玩家进服文案，支持 `{name}`                                                                                                            |
| `QQ_BOT_PLAYER_LEAVE_TEXT`    | `🔴 {name} 离开了服务器`    | 玩家退服文案，支持 `{name}`                                                                                                            |
| `QQ_BOT_EVENT_PORT`           | `0`（关闭）                 | 事件桥监听端口；开启后接 OneBot、游戏服务器事件和 `/ops` 运维提醒                                                                      |
| `QQ_BOT_EVENT_BIND`           | `127.0.0.1`                 | 事件桥绑定地址；默认只允许本机插件访问                                                                                                 |
| `QQ_BOT_EVENT_TOKEN`          | 空                          | 事件桥 Bearer Token；绑定非回环地址时必须设置                                                                                          |
| `QQ_BOT_EVENT_GROUP_MAP`      | 空                          | `旧群号=官方群openid` 映射，用于把 OneBot 群事件对到官方群                                                                             |
| `QQ_BOT_OPS_TOKEN`            | 空                          | `/ops` 运维提醒接口的 Bearer Token；为空时接口关闭，至少 16 位随机串                                                                   |
| `QQ_BOT_OPS_STATE_PATH`       | `state/ops-reminders.json`  | 运维提醒的幂等和 pending 状态；更新机器人时保留                                                                                        |
| `QQ_BOT_OPS_RECIPIENT_PATH`   | `state/ops-recipients.json` | 私聊过机器人的好友列表；运维提醒只发给这些好友                                                                                         |
| `QQ_BOT_IMAGE_HOSTS`          | 空                          | 额外允许的配图域名，逗号分隔；默认只允许站点自己的域名                                                                                 |
| `QQ_BOT_LOG_LEVEL`            | `info`                      | `debug` / `info` / `warn` / `error`                                                                                                    |

`QQ_BOT_API_BASE`、`QQ_BOT_INTENTS`、`QQ_BOT_MAX_QUESTION_CHARS` 一般不用改。
`QQ_BOT_API_BASE` 默认 `https://api.bot.qq.com`，只有平台域名调整时才需要改。

管理后台动态提醒相关配置：

- `QQ_BOT_ADMIN_ACTIVITY_TOKEN`（默认空）：`/admin-activity` 后台动态提醒接口的 Bearer Token；为空时接口关闭，至少 16 位随机串。
- `QQ_BOT_ADMIN_ACTIVITY_STATE_PATH`（默认 `state/admin-activity.json`）：后台动态提醒的幂等状态；更新机器人时保留。

### 铁路查询（可选）

`铁路介绍`、`车站`、`电报码`、`同城`、`随机车站`、`车次号`、`车次`、`大屏`、`车组` 是铁路查询指令，
**默认开启**（加不加 `/` 都能触发）；发送 `铁路介绍` 可看总览、离线/联网范围和快照版本。群主或群管理员
可以用 `/模块 关 铁路查询` 按群关闭。完整用法、输出和降级文案见
[QQ_BOT_COMMANDS.md](./QQ_BOT_COMMANDS.md) 的「铁路查询」。

| 配置项                                  | 默认值                              | 说明                                                                         |
| --------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------- |
| `QQ_BOT_RAILWAY`                        | `1`                                 | 铁路查询总开关；设成 `0` 后全部铁路指令都提示未开启                          |
| `QQ_BOT_RAIL_PROVIDER`                  | `auto`                              | `auto` / `railgo` / `12306` / `railre`；默认按查询类型自动选数据源           |
| `QQ_BOT_RAIL_TIMEOUT_MS`                | `8000`                              | 单次上游请求超时，单位毫秒                                                   |
| `QQ_BOT_RAIL_CACHE_TRAIN_MS`            | `300000`                            | 车次时刻缓存，5 分钟                                                         |
| `QQ_BOT_RAIL_CACHE_DELAY_MS`            | `120000`                            | 正晚点缓存，2 分钟                                                           |
| `QQ_BOT_RAIL_CACHE_EMU_MS`              | `900000`                            | 交路和车组缓存，15 分钟                                                      |
| `QQ_BOT_RAIL_CACHE_BOARD_MS`            | `90000`                             | 车站大屏缓存，默认 90 秒                                                     |
| `QQ_BOT_RAIL_RATE_PER_GROUP_PER_MIN`    | `8`                                 | 每个群每分钟铁路查询上限；离线车站档案不计入                                 |
| `QQ_BOT_RAIL_MAX_STOPS`                 | `12`                                | 车次文字回复每段最多展示的经停站数（卡片始终是完整经停表）                   |
| `QQ_BOT_RAIL_STATION_MEDIA`             | `1`                                 | 是否加载求闻百科外观图/简介、更新时间与同城卡城市封面；`0` 关闭配图          |
| `QQ_BOT_RAIL_TRAIN_MEDIA`               | `1`                                 | 车次卡 / 行程卡是否按车型加载求闻百科车型/客车封面；`0` 关闭（车组卡不适用） |
| `QQ_BOT_RAIL_STATION_PHOTOS`            | `1`                                 | 车站卡是否从条目多张照片里按日期取一组并轮换；`0` 只用页面主图               |
| `QQ_BOT_RAIL_STATION_PHOTO_DAILY_COUNT` | `3`                                 | 每天每站最多缓存/轮换几张照片（1-6）；1 = 每日一图                           |
| `QQ_BOT_RAIL_CACHE_STATION_MEDIA_MS`    | `604800000`                         | 车站配图/简介/城市封面缓存，默认 7 天                                        |
| `QQ_BOT_RAIL_QIUWEN_BASE`               | `https://www.qiuwenbaike.cn`        | 求闻百科 API 根地址（车站卡配图/简介、同城卡城市封面）                       |
| `QQ_BOT_RAIL_JOURNEY_STATE_PATH`        | `state/railway-journeys.json`       | 铁路漫游小游戏的旅程与排行榜状态文件（模块默认关闭）                         |
| `QQ_BOT_RAIL_RAILGO_BASE`               | `https://rg-api.zenglingkun.cn`     | RailGo 车次接口根地址                                                        |
| `QQ_BOT_RAIL_RAILGO_EMU_BASE`           | `https://emu.railgo.zenglingkun.cn` | RailGo 车组接口根地址                                                        |
| `QQ_BOT_RAIL_RE_BASE`                   | `https://api.rail.re`               | rail.re 兜底接口根地址                                                       |
| `QQ_BOT_RAIL_12306_MOBILE_BASE`         | `https://mobile.12306.cn`           | 12306 微信小程序接口根地址                                                   |

车站档案保存在共享查询包 `packages/railway-query/data/railway-stations.json`，由 `scripts/sync-railway-stations.mjs` 生成，机器人与网页问一问共用。在
`integrations/qq-bot` 目录下运行：

```powershell
node scripts/sync-railway-stations.mjs
```

车次 / 正晚点 / 车站大屏 / 车组 / 字头表的查询实现也在这个共享包（`queryTrain` /
`queryStationBoard` / `queryEmu` / `loadPrefixBook`），机器人只保留交路（RailGo EMU / rail.re 取数）、
QQ 文案、卡片和限流；网页问一问与 `/api/mcp` 复用同一套上游解析。
表里的 `QQ_BOT_RAIL_*` 根地址、超时和缓存 TTL 会注入共享包，行为与迁移前一致（默认值也相同）。
字头表在 `packages/railway-query/data/railway-prefixes.json`，调图 / 字头调整时直接改这份。

调图、新线开通或车站改名后手动刷新一次，重新启动机器人后生效；文件缺失时，`/车站`、`/电报码`、
`/同城` 会提示管理员先生成，联网的车次与车组查询仍可用。

`rail.re/station.js` 的车站表停留在 2023-03，新站（如北京通州）缺 TMIS / 省份。同步脚本会：
以 12306 为主表；rail.re 只作补丁；按同城既有站多数票补路局/省份（不再把电报码以 `I` 结尾的新站
误判为口岸站）；rail.re 请求失败时只用 12306 继续生成，不中断同步。仍有缺失的值可在
`data/railway-station-overrides.json` 按站名/电报码手工补齐（格式见
[QQ_BOT_COMMANDS.md](./QQ_BOT_COMMANDS.md) 的「车站快照与手工补丁」）。车站文字回复和同城卡会
显示快照日期，缺 TMIS 时显示 `TMIS 暂无`。

铁路查询的数据来自 12306、rail.re 和 RailGo 的非官方接口，不是铁路官方渠道，可能变更、限速或返回
缺失数据，仅供参考，实际以 12306 App 为准；RailGo 要求标注来源、不得商用。上游失败时自动降级，
不影响问一问和其他指令。

### 天气来源（可选）

`/天气` 的查询逻辑已迁到共享包 `packages/weather-query`（`@yct/weather-query`，2026-12-03，P1），
`integrations/qq-bot/src/weather.mjs` 只保留 re-export，`commands.mjs` 与既有测试的 import 路径不变。

- 配置 `QQ_BOT_AMAP_KEY` 时走高德天气（中文、有配额）；
- 未配置时自动回退 wttr.in，并把英文观测点映射成中文；
- 昨日天气来自 Open-Meteo（按经纬度，失败静默省略）；
- 气象预警来自中央气象台公开列表（按省/市/区标题过滤，失败静默省略）；
- 同省同名区县（沈阳铁西 / 鞍山铁西）用高德 geocode 的省/市/区补全，不会串卡；
- 文本、字段名、缓存 TTL（高德 1 小时 / wttr 10 分钟 / 预警 10 分钟 / 昨日 6 小时）与迁移前一致。

网页问一问的 `weather_current` 工具与 `/天气` 共用同一个查询包；它调用第三方接口，网页端仅登录用户可用，
QQ 单聊 / 群聊（带机器人签名）可用，匿名 MCP 不暴露；服务端 Key 读取顺序
`YCT_WEATHER_AMAP_KEY` → `WEATHER_AMAP_KEY` → `AMAP_KEY`（见
[DEPLOYMENT.md](./DEPLOYMENT.md) 的天气与 MCP 小节）。

## 4. 本机自检

在 `integrations/qq-bot` 目录执行（自检不会发消息，只读接口）：

```powershell
node src/index.mjs --check
```

它会依次检查：

1. `.env` 必填项、地址和数值范围；
2. QQ `access_token` 能否获取（只打印前几位）；
3. `/gateway` 能否拿到网关地址；
4. `YCT_BASE_URL/api/health` 是否正常，并打印当前 `buildId`。

全部通过时最后一行是「检查通过，可以启动机器人」。

再分别验证回答链路和事件权限：

```powershell
node src/index.mjs --ask "中华路沿线有哪些公交站"
node src/index.mjs --probe
```

- `--ask` 不连接 QQ，直接调用问一问并打印回答、引用和用时；用来确认模型 Key 和网页服务。
- `--probe` 连接网关等待 `READY`，成功后立即退出；用来确认 AppID/AppSecret 和事件权限。
  如果这里报 `4014`，说明「群聊/单聊消息」事件权限还没批下来。

## 5. 部署到 Windows 服务器

### 5.1 目录布局

机器人和网页是两个独立目录，互不覆盖：

```text
C:\wwwroot\yct-v2\   # 现有网页部署目录（不要动）
C:\wwwroot\qq-bot\   # 机器人：把 integrations\qq-bot 整个目录复制过来（含 node_modules 和 assets）
├─ .env                       # 只放在服务器上，不要提交、不要放进网页部署包
├─ src\
├─ data\                      # 电码/GB2312 静态表，随代码更新
├─ state\                     # 签到、发言统计、运势、按群开关和审计，更新时保留
├─ start-qq-bot.ps1
├─ notify-ops.ps1
├─ install-qq-bot-task.ps1
└─ logs\                      # 运行时生成
```

不需要构建 Next.js，也不需要把机器人放进 `apps\web\.next`。首次部署先在仓库根目录执行
`pnpm install`、`pnpm qqbot:card:assets` 和 `pnpm qqbot:card:build`，再把包含
`node_modules`、`assets` 的目录复制过去；机器人只对网页发起本机 HTTP 请求，不需要改 Nginx，
也不需要开放入站端口。推荐运行 `pnpm qqbot:package` 生成 `artifacts/qq-bot-时间戳.zip`，
再把真实 `.env` 单独放进解压后的目录。

### 5.2 上传

本地把 `integrations\qq-bot` 目录压缩后上传，解压到 `C:\wwwroot\qq-bot`，或直接用远程桌面复制。
不要上传本地测试用的 `logs`；`.env` 是否随包上传取决于你是否愿意让密钥经过压缩包，稳妥做法是
在服务器上单独创建 `.env` 并粘贴内容。

服务器上确认 Node 版本（本机器人用到内置 WebSocket，要求 Node.js 22+；当前部署机是 **Node 24**）：

```powershell
C:\node-v24\node.exe -v
```

机器人卡片直接读取 `integrations\qq-bot\assets\card-templates\telegram-row.svg` 和
`answer-sheet-row.svg`，以及 `assets\fortune-stickers\` 下的签文插图，由 `pnpm qqbot:card:assets`
从网页同源资源同步；网页发版不再影响机器人卡片。
如果模板或字体缺失，卡片仍可渲染，但电码/GB2312 格纸底图会退回无底图版本；签文插图缺失时
今日运势卡只显示文字。

### 5.3 先跑自检

```powershell
cd C:\wwwroot\qq-bot
C:\node-v24\node.exe src\index.mjs --check
C:\node-v24\node.exe src\index.mjs --probe
```

### 5.4 常驻启动

临时前台运行（关掉窗口就停）：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\start-qq-bot.ps1 -NodePath "C:\node-v24\node.exe"
```

`start-qq-bot.ps1` 会做四件事：

- 在机器人目录启动 `src\index.mjs`，退出后自动重启；
- 连续快速失败时把重启间隔从 5 秒逐步拉到 60 秒，避免刷爆日志；
- 日志按天写入 `logs\qq-bot-yyyyMMdd.log`，超过 10MB 顺延为 `.1.log`；
- 控制台和日志都按 UTF-8 处理：Node 输出不会被 GBK 解码成乱码，旧版留下的 UTF-16 日志会自动改名为 `.utf16`。

脚本必须用 PowerShell 7（`pwsh`）运行。Windows PowerShell 5.1 会把无 BOM 的 UTF-8 脚本本身读成乱码，
这属于解释器编码问题，不是机器人输出问题。

开机自启（需要管理员权限的 PowerShell）：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\install-qq-bot-task.ps1 -NodePath "C:\node-v24\node.exe"
```

脚本会注册名为 `YCT QQBOT` 的计划任务，使用 `SYSTEM` 账户、开机触发、忽略重复实例。
卸载：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\install-qq-bot-task.ps1 -Uninstall
```

如果不用计划任务，也可以交给宝塔「进程守护管理器」、NSSM 或 PM2：

- 工作目录：`C:\wwwroot\qq-bot`
- 启动命令：`C:\node-v24\node.exe src\index.mjs`
- 机器人自己读取同目录 `.env`，不需要在进程管理器里重复配置变量。

注意：直接用 `node src\index.mjs` 时，工作目录必须是机器人目录，否则找不到 `.env`。
用 `--env` 可以显式指定配置文件路径。

### 5.5 更新与回滚

机器人不写站内数据库；签到、发言统计和运势保存在本地 `state/`，对话上下文只保存在内存里。更新步骤：

1. 停止计划任务或进程（`Stop-ScheduledTask -TaskName "YCT QQBOT"`）；
2. 覆盖 `src\`、`data\` 和三个 `.ps1` 脚本（含 `notify-ops.ps1`）；
3. 保留服务器上的 `.env` 和 `state\`（`group-modules.json`、`module-audit.jsonl`、
   `ops-reminders.json` 都在这里）；
4. 重新 `--check`，再启动。

回滚只需要把旧目录换回来。网页更新（`deploy-yct-web.ps1`）不会碰到机器人目录；
但网页重启期间机器人调用会失败，用户会收到「连不上问一问服务」的提示，等网页恢复即可。

## 6. 运行行为与平台限制

| 场景    | 被动回复窗口 | 每条用户消息最多回复 | 本适配的行为                     |
| ------- | ------------ | -------------------- | -------------------------------- |
| QQ 群聊 | 5 分钟       | 5 次                 | 先发提示占 1 次，答案最多 4 段   |
| QQ 单聊 | 60 分钟      | 4 次                 | 输入中状态占 1 次，答案最多 3 段 |

- **回复预算**：文字使用被动回复；群聊指令卡片可用主动图片发送，私聊图片占被动回复次数。
  同一条消息的所有文字与被动图片共用连续的 `msg_seq`，群聊最多 5 次、私聊最多 4 次。
- **快捷指令与自然触发**：`/随机`、`/算`、`/电码`、`/gb2312`、`/天气`、`/ip`、`/历史`、`/对联`、`/随机地点`、`/人数`
  由本地规则识别；也支持“计算 1+2”“上海天气”“历史上的今天”“菜单”等自然触发词。
  `天气北京怎么样`、`天气 北京 如何` 保留城市「北京」；`天气是什么`、`骰子是什么`、`计算1+2怎么用` 等解释性问句交给问一问。
  `地铁线` 与 `地铁线路` 是相同的自然别名；识别依据固定规则模板，不使用 LLM 语义分类。
  IP 查询必须带 IPv4/IPv6 地址，省略时要求补充，绝不查询机器人所在服务器的出口 IP。
- **批量指令（群聊 / 私聊）**：用换行或 `；`/`;` 分隔，至少 2 段、最多 5 段。任一段以 `/` 开头时保留所有段，
  已识别的本地段按顺序各执行一次；未知段合并，在本地段执行后交给问一问一次。
  没有斜杠时，只有每段都是明确自然指令或新对话才拆分，普通多行聊天整体处理；符合批量条件但超过 5 段则零执行。
  每段执行前重新读取模块开关与权限，批量新对话会清当前对话上下文。合并文字按长度和群 5 / 私聊 4 的被动预算发送，
  有未知段时预留 1 次问答；整批最多首张卡片，群聊可主动发图，私聊被动序号从文字之后继续。
  详细规则见 [QQ_BOT_COMMANDS.md](./QQ_BOT_COMMANDS.md) 的「一条消息多个指令」。
- **地铁查询**：`/地铁 站|线路 …`、`/地铁查询 …` 查询 CGo OpenMap 城市数据；单独 `/地铁` 仍是随机物料。
  车站可展示已收录的适用首末班（包括沈阳），无数据时隐藏相应区域；线路卡完整展示主交路与独立支线。
  直通/共线依据网页侧白名单（上海 11／苏州 11 花桥为跨城换乘），车站/线路查询在本地渲染 PNG 卡片。
  显式城市优先；未写城市时，只有本群物料配置为 `source=openmap` 且恰好一个城市，才优先用该城市。
  `/数据源 沈阳` 存为 `sample`，不设置地铁查询默认城市；多城 OpenMap、sample、server 或未配置时按站名/线路名跨城检索。
  范围为地铁 API 城市目录中所有可用、非 `offline` 城市，**不受随机物料的样式白名单限制**。
  唯一候选自动查详情，多候选完整列出；`partial` 会提示部分城市尚未加载完。候选页当前引导补城市，
  同时支持 `/地铁 选择 N` 或纯数字续选；pending 10 分钟，群聊按群共享、私聊按用户保存，显式新查询清掉旧 pending。
  跨城索引只加载站点/线路两个轻量文件，并发 10、单城 2.5 秒、总体 8 秒，返回部分结果后后台继续补齐，缓存 10 分钟。
  跨城检索用于查找车站/线路，不提供跨城路线规划。同城不同线路的同名地铁节点在查询显示层合并，铁路类型与国铁散点不参与，
  仅允许可由所属线名/ID 验证的线路括注别名参与，不改原始拓扑；详见 [CGo OpenMap 城市数据源](./OPENMAP_DATA_SOURCE.md) 的归组说明。
- **随机物料数据源**：默认服务器线网（19 个系统模板都可用）；`/数据源 示例` 切到沈阳示例线网、
  `/数据源 北京 大连` 直接切到 CGo OpenMap 官方城市数据（1..12 个城市，`开放地图` 前缀可省），两者只开放地铁物料。
  **OpenMap 随机物料只从已有本地样式（或已确认可直接复用其他城市样式）的城市抽取**：当前为北京、大连、长春、哈尔滨、呼和浩特、上海、香港、南京、福州（沈阳走示例线网）；苏州、成都等尚无本地样式的城市会返回可读提示、不写配置，`/数据源 全部` 也只启用这些城市。福州于 2026-12-02 升级为「完善中」并纳入随机物料。
  **沈阳以外的城市只出导视牌并套当地本地样式**（近似还原，**效果会有折损**、与当地正式物料存在差异；大连 / 长春为北京经典版式 + 沈阳默认深灰底，哈尔滨 / 呼和浩特为专属样式；线路图 / 站牌 / 路牌等的本地样式还原补齐前不变）：
  `/盲盒`、`/地铁` 在只有非沈阳城市时仍能出本地样式导视牌；多城混选含沈阳时沈阳仍出全部地铁模板。
  成功回复和 `/数据源` 查看都会提示；沈阳示例与服务器线网行为不变。完整说明见
  [QQ_BOT_COMMANDS.md](./QQ_BOT_COMMANDS.md) 的「随机物料（物料盲盒）」。
- **群互动**：签到、签到榜、发言统计/发言榜、今日运势；状态在 `state/`，更新时保留。
- **按群功能开关**：群主和群管理员可以在群里用 `/模块` 关闭本群不需要的指令、问一问范围、
  进退群提示和玩家进出播报；支持一次开关多个目标（`/模块 关 天气 铁路`）、`/模块 全关`/`全开` 与
  `/模块 关 临东服` 整组切换。问一问范围拆成「临东服资料 / 公交与线路 / 公告与运营 / 地图与地点」
  和「现实查询 / 通用问答」，机器人被拉进新群时默认只开现实查询与通用问答。玩家进出和服务器消息默认关，需要按群开启；
  运维提醒不走群模块，改为私聊机器人好友。配置在 `state/group-modules.json`，每次修改写入
  `state/module-audit.jsonl`；没有配置文件时按注册表默认值。权限、锁定和问一问范围划分见
  [QQ_BOT_GROUP_MODULES.md](./QQ_BOT_GROUP_MODULES.md)。
- **运势文案**：默认读取 `data/fortune-texts.txt`，一行一条，可直接编辑；状态里只保存文案索引，
  修改文件后重启机器人即可生效。签文区右下角会按文案配一张手绘表情：图片放在
  `apps/web/public/fortune-stickers/`，文案到文件名的对照表在
  `apps/web/lib/qq-bot-fortune-stickers.ts`；一张手绘可以覆盖多条语义相近的签文，
  没有配图的签文只显示文字，正文变长时插图会自动缩小。
- **玩家进出播报**：设置 `QQ_BOT_PLAYER_EVENTS=1` 后，每 `QQ_BOT_PLAYER_POLL_MS` 轮询站内
  `/api/map/player-locations`，只在在线名单变化时发消息；首次轮询只建基线，不补发历史，
  机器人启动时已经在线的人不会触发“进服”。**具体发到哪些群由 `/模块 开 玩家进出播报` 决定**，
  该模块默认关闭。只开 `/模块` 不会启动轮询，只配环境变量也不会给没开模块的群发消息；
  旧版 `QQ_BOT_PLAYER_EVENT_GROUPS` 已废弃，配置后只提示、不生效。
- **服务器消息**：`/模块 开 服务器消息` 默认关闭；开启后，游戏服务器插件 POST 到 `/server` 的
  `chat` / `server_chat` 消息才会发到这个群。它依赖 `QQ_BOT_EVENT_PORT` 事件桥。
- **B 站链接**：消息里出现 `bilibili.com/video/...` 或 `b23.tv/...` 时，读取视频标题、UP 主、
  标准链接和封面，文字与海报各占一次被动回复；可用 `QQ_BOT_BILIBILI=0` 关闭。
- **群进退群文案**：`data/group-notices.json` 按群配置 `welcome` / `kick` / `leave`，
  支持 `{name}`、`{id}` 和旧文案占位符。官方 QQ 机器人不保证下发普通成员进退群事件；
  若平台不下发，需要由 OneBot/群管事件桥接后再调用对应事件处理。
- **事件桥**：设置 `QQ_BOT_EVENT_PORT` 后监听 `POST /onebot`、`POST /server` 和 `POST /ops`。
  OneBot 群消息会补全发言统计，进退群通知按 `data/group-notices.json` 发送；
  游戏服务器可以把 `join`、`leave`、`chat` 事件 POST 到 `/server`，由机器人按
  `playerEvents` / `serverMessages` 模块过滤后广播。事件桥默认只绑定 `127.0.0.1`，
  非本机访问请设置 `QQ_BOT_EVENT_TOKEN`；旧版 `QQ_BOT_EVENT_GROUPS` 已废弃，配置后只提示、不生效。
- **管理后台动态提醒**：配置 `QQ_BOT_ADMIN_ACTIVITY_TOKEN` 后，网页端新增待审核项时会调用
  `/admin-activity`，私聊发给曾给机器人发过消息的好友；失败 pending 与运维提醒共用 `/运维` 补发。
  完整流程见 [QQ 机器人管理后台动态提醒](./QQ_BOT_ADMIN_ACTIVITY.md)。
- **运维提醒**：配置 `QQ_BOT_OPS_TOKEN` 后，`/ops` 接受部署脚本的更新开始/完成/异常/回滚/取消通知，
  并私聊发给机器人发过消息的好友（个人认证下就是核心管理员）。私聊主动消息被 `40034105`
  拒绝时，通知保留为 pending，好友私聊机器人发送 `/运维` 可补发。完整流程见
  [QQ 机器人运维提醒](./QQ_BOT_OPS_REMINDER.md)。
- **群消息统计范围**：官方机器人只收到 `GROUP_AT_MESSAGE_CREATE` 时，统计只能覆盖 @机器人 的消息；
  需要在 QQ 开放平台开通“接收所有消息”，或用 OneBot 事件桥把全部群消息 POST 到 `/onebot`。
  开启事件桥并配置 `QQ_BOT_EVENT_GROUP_MAP` 后，机器人会把该群的全部消息计入统计，并跳过重复的官方 @ 事件。
- **服务器人数**：`/人数` / `/在线人数` / `/谁在线` / `/在线玩家` 读取站内服务器状态，返回在线人数和在线玩家名单；
  站内问一问的 `get_server_status` 工具复用同一份数据。状态未知时会明确说“无法确认”，不会把未知当成 0 人。
- **随机地点**：`/随机地点` / `手气不错` 调用站内 `/api/map/random-poi`，返回 POI 文字和分享卡片；
  卡片带地点名、类型、描述、地址、营业时间、坐标和地图链接。
- **账号上下文**：单聊和群聊绑定临东通后，机器人用 LDPASS openid 反查绑定，再以短期 HMAC 头把
  `ldpassUserId`、scope、群 openid 和服务器账号验证快照传给问一问；问一问据此复用身份、
  最后记录位置和 Wiki 玩家资料。群聊会带上当前发送者的账号上下文，但位置只做模糊化：
  回答只说“在某某附近”，不输出 X/Z 坐标或精确距离；“从我这去某地”由路线工具用坐标在服务端
  算好方案，再把结论发回群里。网页侧需要 `YCT_QQ_CONTEXT_SECRET`，机器人侧
  `QQ_BOT_CONTEXT_SECRET` 必须与它一致。
- **问一问请求签名（2026-12-02 起，2026-12-16 加 nonce）**：网页版问一问的大模型回答只允许登录用户，机器人没有浏览器
  登录态，必须用 `QQ_BOT_MATERIAL_SECRET`（网页 `YCT_QQ_MATERIAL_SECRET`）对请求体签名，
  请求头 `x-yct-bot-signature: <unix秒>.<nonce>.<hex签名>`，与物料接口同一套格式。每次请求生成新的
  nonce，网页端在 ±60 秒时间窗内对同一 `<时间戳>.<nonce>` 只接受一次，避免截获的请求被重放。
  **先升级机器人包，再部署网页包**：网页先上而机器人未升级（仍是旧的 `<unix秒>.<hex>` 两段格式）时，
  机器人问一问会收到 `bot_signature_required` 并提示升级；`QQ_BOT_MATERIAL_SECRET`
  未配置时同样会被拒绝。未登录网页访客只能使用站内搜索 / 地图 / 班次，不能用大模型回答。
- **群聊绑定**：问一问判断需要本人账号时，机器人会按需发一条群专属绑定链接，不再要求先发
  `/绑定`。用户登录临东通网页后会看到 6 位确认码，回同一个群发送 `/确认 482913` 完成绑定；
  **群聊不会登录即绑定**，因为链接在群里公开，必须保留发送者回群确认这一步，避免被其他人抢先。
  单聊链接只发给本人，可以登录后一键完成。`/我的绑定` 查询，`/解绑 确认` 只解除当前群。
  群绑定只使用事件里的 `group_openid` + `author.member_openid`，与单聊的 `user_openid` 不互通；
  群主/管理员没有特权；token 只存在内存，进程重启丢失，不会落库或写日志。
  管理后台的「QQ 绑定」页面可以按用户/群查看打码后的绑定并解除，作为用户自己无法操作时的兜底。

事件桥请求示例：

```http
POST http://127.0.0.1:8765/server
Authorization: Bearer <QQ_BOT_EVENT_TOKEN>
Content-Type: application/json

{"type":"chat","player":"小明","message":"晚上好"}
```

```http
POST http://127.0.0.1:8765/ops
Authorization: Bearer <QQ_BOT_OPS_TOKEN>
Content-Type: application/json

{"system":"yct","phase":"start","updateId":"ops-20261123-200000-a1b2c3d4","version":"2.26.0","expectedMinutes":10}
```

```json
// POST /onebot
{
  "post_type": "message",
  "message_type": "group",
  "group_id": 1062878744,
  "user_id": 10001,
  "sender": { "nickname": "小明" },
  "message_id": 123,
  "raw_message": "大家好"
}
```

- **指令卡片**：除签到、帮助、关于机器人和新对话等无卡指令外，`QQ_BOT_CARDS=1` 时在本地渲染并上传 720px 宽 PNG，
  版式对齐地图分享卡片（主题色淡面性色块、Material Symbols 图标、原始 `yct-logo-wordmark.svg`
  字标，页脚显示来源、发送人和发送时间）；电码/GB2312 使用同步到机器人资源目录的 SVG 行模板，今日运势按签文配手绘表情。
  不需要网页卡片路由或 `YCT_PUBLIC_BASE_URL`，封面/二维码在机器人进程内预取；批量只保留首张卡片。
  群聊可先主动发图再发被动文字，不占文字预算；私聊在文字之后发被动图片，沿用已消耗后的回复序号与预算。
- **回答配图**：运营内容引用带封面时，可在文字后补一张图片（需 `YCT_PUBLIC_BASE_URL` 和
  `QQ_BOT_IMAGES=1`）；群聊主动图片不占被动次数，私聊图片占一次被动回复。
- **路线优先公共交通**：问“怎么走”时先给一条公共交通方案，写明乘坐几路/几号线和换乘点；
  资料里没有公交方案时明确说明“这段没有可用的公共交通方案”，再给步行或打车建议。
- **游客身份**：机器人请求不带网页站点登录态。单聊/群聊绑定临东通后，由账号上下文提供
  当前发送者已验证的服务器账号、Wiki 资料和最后记录位置；没绑定时问一问按游客回答。
  群聊的位置只做模糊化，路线由工具在服务端算完后只返回结论；意图分类不会伪造群绑定。
- **必须 @ 机器人**：群聊只处理 `GROUP_AT_MESSAGE_CREATE`。如果开放平台开启了「接收所有消息」，
  机器人会看到 `GROUP_MESSAGE_CREATE`，但只在日志里提醒一次，不会逐条回答。只引用回复、没有 @ 机器人的群消息不会触发回答；同时 @ 了机器人的引用回复会把被引用内容带入提问上下文。
- **去重**：平台可能重复推送同一条消息，机器人按消息 id 在 10 分钟内只回答一次。
- **限流**：默认每个用户 6 次/分钟、每个群 20 次/分钟；同时处理的问题数由
  `QQ_BOT_MAX_CONCURRENCY` 控制（默认 3），超出的按会话排队，同一会话最多再挂 2 条，
  超过会直接提示稍后再试。QPM 很少成为瓶颈，真正限制吞吐的是「并发数 ÷ 单次回答耗时」。
- **上下文**：群聊按「群 + 用户」、单聊按用户保存最近 3 轮，30 分钟无活动自动过期；
  发送「新对话」「重置」清空，发送「帮助」查看说明。
- **精炼**：回答超过阈值（默认 240 字）时再调用一次模型，改写成 180 字左右的群聊消息；
  失败或关闭时本地按整句取舍。二次调用会增加约 1-3 秒和少量 token，可用 `QQ_BOT_CONDENSE=0` 关闭。
- **首段先发**：`QQ_BOT_STREAM_FIRST=1` 时，模型还在生成就先发第一个完整句子（至少
  `QQ_BOT_STREAM_MIN_CHARS` 字并以句号/问号等结尾），剩余内容随后再发；表格和代码块会等完整，
  精炼只作用于剩余部分，群聊会多占一次被动回复。
- **事件探针**：`QQ_BOT_TRACE=1` 时每条网关事件打一行 `[trace]`，含事件类型、消息 id、
  打码后的群/成员、角色和内容长度。它放在所有过滤之前，所以“有 trace 没回答”是机器人内部拦截，
  “没有 trace”是事件根本没到进程。不改配置时也可以用只读脚本
  `node integrations/qq-bot/scripts/watch-state.mjs` 盯 `state/qq-bot-state.json` 的群消息计数：
  有人 @ 后计数不涨，同样说明事件没有进进程。
- **长度**：精炼后再按 `QQ_BOT_SEGMENT_CHARS` 切段；硬上限 360 字（`QQ_BOT_CHAT_MAX_CHARS`），
  超出被动回复次数时截断并提示。
- **卡片指令**：网页版的地点列表、线路条、班次卡会按引用还原成纯文本列表；引用缺失时只跳过那一块，
  不会把 JSON 原样发进群里。
- **回答风格**：默认 `chat`，群聊 2-3 句、120-180 字；单聊 3-4 句、150-220 字，不带 Markdown、
  引用编号和链接；用户明确要完整清单时允许稍长。需要网页版那种完整格式时改 `QQ_BOT_STYLE=full`，
  并建议同时打开 `QQ_BOT_APPEND_SOURCES=1`。
- **不提网页操作**：客户端会删掉“打开入口”“到页面上点筛选器”“打开后选择左侧方案”这类句子，
  避免群里出现无法执行的指引；需要详情时只说“在雨城通里搜一下”。
- **链接**：默认去掉所有 URL、`www.` 和裸域名，因为部分机器人未申请 URL 权限会报 `40054010`，
  链接在手机 QQ 群里也不方便点；参考标题仍会保留。只有明确申请到 URL 权限并希望保留时才设
  `QQ_BOT_LINKS=1`。
- **表格**：Markdown 表格会转成「· 对象：列名 值，列名 值」的自然语言列表，不会出现 `|` 和分隔线。
- **日志**：首次收到某个群的消息时会打印打码后的群 openid；完整值请从开放平台复制，再写入
  `QQ_BOT_GROUP_ALLOWLIST`。

## 7. 常见问题

| 现象 / 错误码               | 原因                                                                                                   | 处理                                                                                                                                                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `4013` / `4014`             | intents 无效或没有权限                                                                                 | 在开放平台申请「群聊消息」「单聊消息」事件；确认 `QQ_BOT_INTENTS=33554432`                                                                                                                                                                                      |
| `4914`                      | 机器人未上线，只能连沙箱                                                                               | 用沙箱成员测试，或提交上线审核                                                                                                                                                                                                                                  |
| `4915`                      | 机器人被封禁                                                                                           | 在开放平台申诉                                                                                                                                                                                                                                                  |
| `--probe` 一直超时          | 服务器出站 443 被拦、网络不通                                                                          | 检查安全组/防火墙的出站 443；本适配不内置代理，需要代理时在系统层解决                                                                                                                                                                                           |
| `--check` 获取 token 失败   | AppID/AppSecret 错误、含空格或 IP 受限                                                                 | 重新复制密钥；确认开放平台没有限制来源 IP                                                                                                                                                                                                                       |
| `40034128`                  | 被动回复超时或次数用完                                                                                 | 模型响应太慢或一次回答段数过多；调小 `QQ_BOT_SEGMENT_CHARS`、检查模型延迟                                                                                                                                                                                       |
| `40054007` / `40054018`     | 消息长度超限                                                                                           | 调小 `QQ_BOT_SEGMENT_CHARS`（建议 600–900）                                                                                                                                                                                                                     |
| `304103` / `40034005`       | 回复的消息 ID 已过期                                                                                   | 群聊 5 分钟、单聊 60 分钟内回复；检查模型是否过慢或机器人在排队                                                                                                                                                                                                 |
| `40054010`                  | 机器人没有 URL 权限                                                                                    | 保持 `QQ_BOT_LINKS=0`；确需发链接时先在开放平台申请                                                                                                                                                                                                             |
| `40034006`                  | 内容违规                                                                                               | 模型输出被平台拦截，换个问法；必要时在提示词层面收窄                                                                                                                                                                                                            |
| `40034100`                  | 主动消息频控                                                                                           | 群聊卡片/配图可使用不带 `msg_id` 的主动图片；检查主动图片配额与发送频率，文字仍受被动预算约束                                                                                                                                                                   |
| `40034101` / `40054003`     | 机器人不在群 / 被移出                                                                                  | 重新把机器人拉进群                                                                                                                                                                                                                                              |
| `40054005`                  | 消息被去重                                                                                             | 同一 `msg_id + msg_seq` 重复发送；重启后仍出现说明两次提问拿到了同一消息 id                                                                                                                                                                                     |
| 群里 @ 了但没反应           | 没 @、不在白名单、群或成员不在沙箱、事件权限没批                                                       | 开 `QQ_BOT_TRACE=1` 让他 @ 一次：没有 `[trace]` 行就是事件没到，查平台侧；有 trace 再对照第 2 节                                                                                                                                                                |
| 回答要几十秒、群里排队      | 问一问要跑检索和工具调用；并发满了就排队                                                               | 看日志「回答完成…（排队/问一问/精炼/发送）」：问一问占大头查网页服务和模型，排队占大头调 `QQ_BOT_MAX_CONCURRENCY`                                                                                                                                               |
| 指令出图慢                  | 本地渲染和上传各占一段时间                                                                             | 看「指令处理完成：…ms」和「指令卡片…渲染 …ms，上传发送 …ms」；物料盲盒走网页渲染                                                                                                                                                                                |
| 问一问返回 401              | `YCT_ASSISTANT_KEY` 缺失或失效                                                                         | 重新填 Key，`--ask` 验证                                                                                                                                                                                                                                        |
| `/天气` 提示城市查不到      | 高德/wttr 没有该地名                                                                                   | 先看本群 `/数据源` 是否切到 OpenMap 城市或沈阳示例（默认地点会跟随）；把 `QQ_BOT_WEATHER_CITY` 改成真实城市兜底，例如 `上海`                                                                                                                                    |
| `/天气` 报 INVALID_USER_KEY | 高德 Key 类型不对、额度用完或启用了域名白名单                                                          | 确认是高德「Web 服务」Key，并在控制台检查配额和域名限制                                                                                                                                                                                                         |
| `/ip` 或 `/历史` 失败       | 服务器无法出站访问对应接口                                                                             | 检查出站 443；这两个功能失败不影响问一问和其他指令                                                                                                                                                                                                              |
| 回答「连不上问一问服务」    | 网页进程没起、端口不对、`YCT_BASE_URL` 写错                                                            | 先在服务器上 `Invoke-WebRequest http://127.0.0.1:3300/api/health`                                                                                                                                                                                               |
| `/盲盒` 等物料提示超时      | 网页端冷启动要拉地图标记、线网、CGo OpenMap 城市和字体；慢请求又会占满 2 个渲染并发槽                  | 网页端 18 秒软超时 < 机器人 `QQ_BOT_MATERIAL_TIMEOUT_MS`（默认 20 秒），先返回可读 504；部署后先打一次 `/api/health` 会触发后台预热。日志里的「耗时 …ms，超时 …ms，目标 …」和网页 `material.bot_render` / `material.data_slow` 的 `ms` 可定位是取数据还是渲染慢 |
| `/盲盒` 只出导视牌          | 本群 `/数据源` 选了沈阳以外的 OpenMap 城市：这些城市只出本地样式导视牌（且只从已有本地样式的城市抽取） | 属预期限制：多城混选时沈阳仍出全部模板；切 `/数据源 服务器` 或 `/数据源 示例` 恢复全部模板，成功回复和 `/数据源` 查看都有提示                                                                                                                                   |
| 启动脚本或日志中文乱码      | 用 `powershell.exe` 5.1 运行，或旧日志是 UTF-16                                                        | 改用 `pwsh` 7；脚本已强制 UTF-8，旧日志会自动改名 `.utf16`                                                                                                                                                                                                      |
| 计划任务启动后没日志        | `node.exe` 路径不对、工作目录不对                                                                      | 用绝对路径；先在计划任务里手动「运行」一次看 `logs`                                                                                                                                                                                                             |

#### 物料连续超时的定位（2026-12-05）

物料服务返回的 `X-Yct-Material-Request-Id` 会写进机器人成功 / HTTP 失败日志；网页
`material.bot_render` 用相同 `requestId` 记录 `stage`、各阶段累计 `stageMs`、实际抽中的
`templateId`、`seed` 和尝试次数 `attempt`。先按时间和请求编号对照两端日志，再判断卡在哪里：

- `data`：等待数据或装配候选池；`select`：候选排序；`prepare`：从候选解析牌面字段。
- `render`：生成 SVG、加载字形及光栅化；`postprocess`：裁切 / 压缩；`share`：分享短链落盘。
- 机器人「阶段 headers」超时表示还没收到响应头；「阶段 body」表示已收到响应头但 JSON
  图片仍未读完。此时仍按超时提示，不能归为响应缺图或普通出图失败。

分享是可选步骤：最多等待 1 秒，且不超过整次请求的 18 秒预算；失败或超时仍返回图片，
只省略分享二维码。日志出现 `material.share_failed` 与 `shareCreated: false` 可确认该降级。
底层已开始的原子写入可能稍后完成，响应与渲染槽不再等待它。

公交候选生成复用与站表同批加载的线网快照，缓存命中后不再重建全站道路匹配；横版线路详情
仍需读取道路数据生成示意图。路牌 / 楼牌和 OpenMap 城市仍有各自的数据读取路径，不能据此
假定所有 `prepare` 阶段都不联网。示例线网预热使用与真实盲盒相同的地铁模板缓存键。

排查旧版时优先保留故障时段机器人「请求物料服务失败 / 物料服务返回」以及网页
`material.bot_render`、`material.data_slow`、`material.render_slow`、分享落盘异常日志。
截图不能区分网页 504 与机器人 20 秒截止，也不能独立证明网络或 CPU 是根因。

离线回归命令（Node 22.13+）：

```powershell
node --experimental-test-module-mocks --import tsx --test scripts/checks/verify-qq-bot-material-timeouts.test.ts
node --import tsx --test scripts/checks/verify-qq-bot-material-cache.test.mjs
```

日志里出现 `WebSocket 已关闭：code ...` 时，先对照上表和官方 WebSocket 错误码；
`code 4009`、`4900–4913` 属于正常断线重连范围，机器人会自动 Resume。

## 8. 服务器上的 codex 能帮什么

结论：**codex 适合做运维辅助，不适合负责构建和部署**。

`docs/DEPLOYMENT.md` 已经明确不建议在 2 核 4G 的云服务器上拉仓库跑 Next.js 构建：
构建会同时吃 CPU、内存和 `.next/cache` 磁盘，`codex` 自己也要占内存。机器人本身不需要构建，
但网页发版仍应在本地或 CI 打包，服务器只负责解压、保留运行时数据、重启进程。

适合交给 codex 的事：

1. **读日志定位问题**。例如：

   ```text
   读取 C:\wwwroot\qq-bot\logs\qq-bot-20261117.log，
   找出最后一次断线原因、对应的 QQ 错误码和当时执行的配置项。
   只给结论和需要改的 .env 字段，不要修改任何文件。
   ```

2. **核对配置**。让它执行并解读 `node src/index.mjs --check` 的输出，比对 `--probe` 的报错码。
3. **写只读巡检脚本**。例如每天检查 `/api/health`、机器人进程和最近日志关键字，发现问题只告警。
4. **检查计划任务和路径**。确认 `SYSTEM` 账户下的 `node.exe` 路径、工作目录、日志权限。
5. **整理发布记录**。把本次改了哪些 `.env` 字段、哪个脚本版本记进运维笔记。

不要让 codex 做的事：

- 不要在服务器上 `pnpm install`、`pnpm build` 或重新拉整个仓库；
- 不要让它改 `apps\web\.next`、覆盖网页部署目录；
- 不要把 `.env`、AppSecret、模型 Key 贴进对话、提交到 Git 或写进公开日志；
- 它无法代替你在 QQ 开放平台点权限、加沙箱成员或提交上线审核。

## 9. 安全与运维

- `.env` 只放在服务器机器人目录，配合 NTFS 权限限制为管理员和 `SYSTEM` 可读；
  不要复制进网页部署包，也不要提交到仓库。
- 更换 AppSecret 或模型 Key 后重启机器人（停止计划任务再启动）。
- `QQ_BOT_OPS_TOKEN` 只放在服务器 `.env` 或 `-TokenFile`，不要写进部署包、群消息或仓库；
  它和 `QQ_BOT_EVENT_TOKEN` 分开，泄露一个不影响另一个。
- `state/ops-recipients.json` 保存私聊过机器人的 `user_openid`，只放在服务器 `state/` 下，
  更新机器人时保留；不要提交到仓库或放进公开日志。
- 模型 Key 有额度，建议上线后配置 `QQ_BOT_GROUP_ALLOWLIST` 和较低的 `QQ_BOT_USER_QPM`。
- 机器人只读问一问，不写数据库、不改站点数据、不读取账号或后台信息。
- 日志会打印打码后的群/用户 openid、回答长度、错误码，以及排队和各阶段耗时
  （问一问、精炼、发送、卡片渲染/上传），但不打印 AppSecret、模型 Key、完整回答、
  绑定 token/链接或确认码。

## 10. 上线检查清单

- [ ] `.env` 三个必填项已填，`--check` 通过
- [ ] `--ask` 能拿到正常回答
- [ ] `--probe` 能收到 `READY`
- [ ] 沙箱群里 @ 机器人能收到答案，日志里有一次完整回答记录
- [ ] 单聊能收到「输入中」状态和答案
- [ ] 计划任务或进程守护已配置，重启服务器后机器人自动上线
- [ ] 需要运维提醒时，`QQ_BOT_OPS_TOKEN` 和 `QQ_BOT_EVENT_PORT` 已配置，`/health` 返回 `ops: true`
- [ ] 需要管理后台动态提醒时，`QQ_BOT_ADMIN_ACTIVITY_TOKEN` 已配置，`/health` 返回 `adminActivity: true`，
      网页端 `YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN` 与机器人端同值
- [ ] 先私聊机器人发一条消息（记录接收人），再运行 `notify-ops.ps1` 能收到开始/完成消息
- [ ] `logs` 目录有当天日志，磁盘空间足够
- [ ] 按需配置群白名单和限流
- [ ] 记录 AppID、负责人和 Key 的轮换时间（不要记录密钥本身）
