# 问一问意图路由（第 0 轮）

更新时间：2026-12-16

这份文档说明 `/ask` 与 QQ 机器人 `/api/assistant/chat` 在进入主模型之前的确定性意图分类：
它判断一句话需不需要本人账号、当前位置、Wiki 玩家资料或某个工具，并决定注入哪些上下文。

代码位置：

- 分类器与预检：`apps/web/lib/assistant/intent.ts`
- 路由接入：`apps/web/app/api/assistant/chat/route.ts`
- 检索位置注入：`apps/web/lib/assistant/retrieval.ts`
- 校验：`scripts/checks/verify-assistant-intent.ts`（`pnpm assistant:intent:check`）

## 1. 目标与边界

意图层只做三件事：

1. 判断问题类型，决定回答需要哪些上下文；
2. 在明显不能回答时直接给出可读提示，不让主模型编造；
3. 群聊里拦住需要本人账号的问题，避免误用私聊账号数据。

它**不做**这些事：

- 不替代主模型，不生成知识性回答；
- 不访问数据库、不发网络请求、不接收完整账号对象；
- 不判断权限。真正的账号校验仍然在 `resolveCurrentPlayerLocation` / `resolveViewerProfile` 里完成；
- 不因为分类结果放宽任何接口的授权；
- 不把 `ldpassUserId`、openid、坐标写进日志。

默认只走确定性规则，**不额外调用模型**。规则命中不了时返回 `unknown`，保持现有检索 + 工具 + 主模型流程。

## 2. 输出结构

```ts
interface AssistantIntentResult {
  intent:
    | 'self_location'
    | 'nearby'
    | 'route'
    | 'identity'
    | 'account_data'
    | 'public_info'
    | 'server_status'
    | 'site_help'
    | 'smalltalk'
    | 'feedback'
    | 'unknown';
  confidence: 'high' | 'medium' | 'low';
  needsAccount: boolean;
  needsLocation: boolean;
  needsProfile: boolean;
  privateOnly: boolean;
  accountDataKind?: 'orders' | 'tickets' | 'ride_code' | 'favorites' | 'reminders';
  toolHints: string[];
  reasonCode: string;
}
```

`privateOnly` 表示“这个意图只能使用本人的私密账号数据”，不表示当前渠道一定是私聊。
群聊不再按渠道整体拦截：有签名账号上下文时，身份、位置和路线都可以回答；位置由检索层
模糊化，票务/订单等账号数据仍然没有工具。没有账号上下文时由预检提示绑定。

## 3. 意图矩阵

| 意图                | 典型问法                                                                            | 需要账号 | 需要位置                                                                   | 需要 Wiki 资料 | privateOnly | 工具提示                                                                      | 说明                                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------- | -------------- | ----------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `self_location`     | 我在哪、我现在在哪里、我的位置、我的坐标                                            | 是       | 是                                                                         | 否             | 是          | 无                                                                            | 用最后记录位置回答，并说明不是实时定位                                                                                           |
| `nearby`            | 离我最近、我附近、我这附近、附近有什么                                              | 是       | 是                                                                         | 否             | 是          | 无                                                                            | 以本人位置为锚点复用地图周边计算                                                                                                 |
| `route`             | 从我这去临东站、我的位置怎么去临东站                                                | 是       | 是                                                                         | 否             | 是          | `plan_route`（步行/打车时加 `plan_navigation`，涉及班次时加 `plan_journey`）  | 起点是“我”时才需要账号位置                                                                                                       |
| `route`             | 从临东站到市政府、临东站到市政府怎么走                                              | 否       | 否                                                                         | 否             | 否          | `plan_route`（步行/打车时加 `plan_navigation`，涉及班次时加 `plan_journey`）  | 起终点明确，公开信息即可                                                                                                         |
| `navigation_status` | 我走到哪了、还有多远、下个路口怎么走、偏航了吗、到了吗、播报关了吗、改目的地/重规划 | 否       | 实时且带位置时为真（位置来自 `page.navigation`，不要求账号位置）；模拟为否 | 否             | 否          | 无（状态/动作问题不调路线工具）                                               | 仅 `/map/navigate` 且带 `page.navigation` 时启用；先依据当前导航上下文短答；动作请求只说明不支持，不执行；模拟/过期/离线必须明说 |
| `account_data`      | 我的票、我的订单、我的乘车码、我的收藏                                              | 是       | 否                                                                         | 否             | 是          | 无                                                                            | 当前没有工具，预检直接回答“暂未接入”                                                                                             |
| `public_info`       | 临东站有哪些线路、临东站在哪、运营公告                                              | 否       | 否                                                                         | 否             | 否          | `search_transit` / `search_places` / `search_site_content` / `wiki_search` 等 | 显式地点、线路、班次、公告、Wiki 都是公开信息                                                                                    |
| `server_status`     | 服务器在线吗、现在几个人、谁在线                                                    | 否       | 否                                                                         | 否             | 否          | `get_server_status`                                                           | 返回在线人数与在线玩家名单，不注入位置                                                                                           |
| `site_help`         | 怎么绑定、账号设置在哪、问一问怎么用                                                | 否       | 否                                                                         | 否             | 否          | `search_site_content`                                                         | 可用身份提示判断是否已经绑定                                                                                                     |
| `site_help`         | 最近更新了什么、版本更新日志、新版本功能                                            | 否       | 否                                                                         | 否             | 否          | `search_release_notes`                                                        | 归到常开的站内帮助范围，不随通用问答关闭                                                                                         |
| `smalltalk`         | 你好、谢谢、你是谁                                                                  | 否       | 否                                                                         | 否             | 否          | 无                                                                            | 不检索、不注入位置和身份、不开工具                                                                                               |
| `feedback`          | 打不开、报错、建议、bug                                                             | 否       | 否                                                                         | 否             | 否          | 无                                                                            | 保留现有 Issue 入口检索                                                                                                          |
| `unknown`           | 规则没有命中                                                                        | 否       | 否                                                                         | 否             | 否          | 无                                                                            | 保持现有行为，交回通用检索和主模型                                                                                               |

## 4. 关键区分

| 问法                     | 结果                             | 原因                                 |
| ------------------------ | -------------------------------- | ------------------------------------ |
| 临东站在哪               | `public_info`，不需要位置        | 显式地名，不是“我”                   |
| 离临东站最近             | `public_info`，不需要账号位置    | 锚点是临东站，不是本人               |
| 离我最近                 | `nearby`，需要账号位置           | 锚点是本人                           |
| 从临东站到市政府         | `route`，不需要账号              | 起终点都明确                         |
| 从我这去临东站           | `route`，需要账号位置            | 起点是“我这”                         |
| 我是谁                   | `identity`                       | 需要 viewer / Wiki 资料              |
| 我的票                   | `account_data`，`toolHints` 为空 | 目前没有票务工具                     |
| 我的世界是什么           | `unknown`                        | 不包含订单、票、收藏等账号数据名词   |
| 这里附近有什么（地图上） | `public_info`，用页面高亮锚点    | 页面正在查看某个地点，不需要本人位置 |
| 这里附近有什么（无线索） | `nearby`，需要账号位置           | 没有显式锚点，按“我附近”处理         |

## 5. 渠道行为

| 场景                         | 网页 `/ask`                        | QQ 单聊 `qq-c2c`                       | QQ 群聊 `qq-group`                                 |
| ---------------------------- | ---------------------------------- | -------------------------------------- | -------------------------------------------------- |
| 公开信息 / 服务器状态 / 帮助 | 正常回答                           | 正常回答                               | 正常回答                                           |
| `self_location` / `nearby`   | 未登录提示登录；无位置提示手动定位 | 未绑定提示绑定；无位置提示手动定位     | 未识别账号提示绑定；有账号时按模糊位置回答         |
| `route`（起点是“我”）        | 同上                               | 同上；可用 `plan_route` 从最后位置出发 | 同上；群里只给路线结论，不展示坐标                 |
| `identity`                   | 未登录提示登录；否则用账号资料     | 未绑定提示绑定；否则用账号资料         | 未识别账号提示绑定；否则用账号资料，群里注意隐私   |
| `account_data`               | 直接回答“暂未接入”                 | 直接回答“暂未接入”                     | 回答“暂未接入”，并说明群聊不读取账号数据           |
| 群聊账号上下文               | —                                  | 由 HMAC 头传入并校验                   | 由 HMAC 头传入并校验（scope=group + group_openid） |

群聊和单聊都从机器人签名头解析 `accountContext`，但 scope 必须与渠道一致：
单聊头不能用于群聊，群聊头必须带 `group_openid`。群聊的服务器账号快照由临东通
绑定反查结果直接签入上下文，不再要求用户先登录雨城通网页。

## 6. 预检顺序

`buildAssistantIntentPrecheck` 按以下顺序短路，命中即直接返回 SSE 文案，不调用主模型：

1. `accountDataKind`：回答“账号数据查询暂未接入”，并说明登录/绑定不会改变这一点；
2. `needsAccount && !hasAccountContext`：
   - QQ 单聊 / 群聊：提示可以点机器人按需发出的一键绑定链接，或发送 `/绑定`；
     预检同时返回 `action: { type: 'bind_qq', scope }`，机器人据此直接发链接；
   - 网页：提示在「账号设置」登录并验证服务器账号；
3. `needsAccount && !hasVerifiedAccount`：提示完成服务器账号验证；
4. `needsLocation && !hasLocation`：明确说明“没有最后记录位置”，并给地图手动定位入口。

预检回答在 `meta` 事件里可以带 `action`。机器人看到 `action.type === 'bind_qq'`
时会抑制流式文本，改为发送绑定链接；群聊链接仍要求用户回群发送 6 位确认码，
单聊链接在登录后可一键完成。没有链接能力时回退到预检文本。

## 7. 上下文注入规则

| 上下文            | 注入条件                                                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `currentLocation` | `intent.needsLocation`；群聊只在检索层做模糊化，不输出坐标                                                                                                       |
| 位置提示词        | 同上；群聊提示词明确要求“只用附近地名，不给坐标/精确距离”                                                                                                        |
| viewer profile    | 除 `smalltalk`、`server_status` 外注入；`identity` 依赖它回答                                                                                                    |
| 页面上下文        | 除 `smalltalk`、`server_status`、`identity` 外注入；`/map/navigate` 额外带 `page.navigation` 白名单上下文                                                        |
| 预检索            | 除 `smalltalk`、`server_status`、`identity`、`navigation_status` 外执行；彩蛋问法保留彩蛋资料                                                                    |
| 工具              | `smalltalk`、`navigation_status` 与导航页帮助问法（`site_help.navigation_help`）关闭工具；其他意图保留全部工具，`toolHints` 只调整顺序不裁剪                     |
| 导航位置锚点      | 导航页「我附近」用 `page.navigation.position`（模拟为模拟位置；过期/离线不估算且不退回账号位置）；「终点附近」用 `page.navigation.destination`；准备态用路线起点 |

`retrieval.ts` 不再用正则二次判断“要不要位置”：调用方确认 `needsLocation` 后同时传入
`currentLocation` 与 `currentLocationIntent: true`，检索层才生成当前位置资料。
只传位置对象不会注入，避免将来其他调用方误把账号位置带进普通问答。
这样“离我最近”不再依赖旧正则的枚举。

`nearby` 意图还会把最后记录位置转成一个临时锚点，复用地图的周边距离计算，
因此“离我最近的公交站有哪些”能拿到按距离排序的地点，而不是只拿到一句坐标。
`public_info` 里的“临东站附近/离临东站最近”和“页面正在查看某地点时的这里附近”
也会启用同一套空间计算，但锚点是显式地点或页面高亮，不读取账号位置。

彩蛋资料有两条触发路径：真正问来历/身份时用 `isEasterEggQuery`；用户拿回答质量开玩笑
（“你不太聪明”“你答错了”）时用 `isAssistantTeasingQuery`。两者都只影响服务端上下文，
其中只有前者会触发网页的“关于问一问”卡片；后者注入守门员段子的自嘲说明和纠错边界。

### 7.1 导航页 `page.navigation`（2026-12-16）

导航页 `/map/navigate` 在每次状态变化时上报只读 `page.navigation`，由
`normalizeAssistantNavigationContext`（`apps/web/lib/assistant/chat.ts`）做白名单与截断：

- 结构：`phase`、`simulated`、`mode`、`optionId`、`title`、`summary`、`roadLabels`、
  `currentRoadLabel`、`origin`、`destination`、`progress`（含 0 基 `legIndex` / `stepIndex`）、
  `nextAction`、`voiceMode`、`position`、`offRoute`、`routeEvent`。
- 仅当 `pathname` 是 `/map/navigate` 且来自网页端时保留；QQ 与其它页面丢弃；不进入
  URL、日志或公开缓存，也不作为登录、权限、计费依据。
- 模拟导航的 `position.source` 必须是 `simulated`；实时导航只有拿到新鲜位置时才带
  `position`，过期/离线时保留旧位置仅用于展示并标 `stale`（模型必须说明，不据此估算距离）。
- 导航状态问题（`navigation_status`）不跑全站检索、不启用工具，避免调用
  `plan_route` / `plan_navigation` 重新规划或因缺少账号位置而失败；动作请求只回一句
  “导航页不支持该操作”，自动重规划仍由导航页策略触发。
- 导航页帮助问法（`site_help.navigation_help`）由页面指南直接回答，不调用工具。
- 短答要求：先给结论、只输出 1 句约 60–80 字（必要时分号两小句）、不编造路名/距离/
  转向、不使用 Markdown/列表/标题/引用编号、工具结果只输出短结论。导航页前端还会
  按句号截断，只显示第一句；不展示引用/卡片/历史。

实现与验收细节见 [MAP_NAVIGATION_LIVE_AND_ASK_PLAN.md](./MAP_NAVIGATION_LIVE_AND_ASK_PLAN.md)，
能力边界见 [ASK_COVERAGE_GAPS.md](./ASK_COVERAGE_GAPS.md)。

## 8. 仍然没有工具的账号能力

当前账号链路只提供：

- 服务器账号名与验证状态（来自临东通 QQ 绑定反查快照，或已验证的 `YctUserLink` / 网页会话）；
- Wiki 玩家名与备注角色（`readWikiPlayerProfiles`）；
- 最后记录位置与最后出现时间（`readPlayerLocationSnapshot`）。

**没有**对应工具的账号数据：

- 订单；
- 车票、船票、机票、门票；
- 乘车码；
- 收藏；
- 提醒/订阅。

这些意图会被分类为 `account_data`，`toolHints` 为空，并由预检直接回答“暂未接入”。
群聊现在会携带账号上下文，但只用于身份、位置和路线；票务、订单、乘车码、收藏和提醒
仍然没有工具，群聊不会因为用户绑定过账号就拿到任何账号数据。

## 9. 关于可选的模型分类

当前**没有**启用第 0 轮模型分类，也没有新增相关环境变量。确定性规则已经覆盖任务要求的问法，
额外模型调用会增加延迟和费用，还会给“我的世界”这类句子带来误判风险。

如果以后要加，必须同时满足：

- 只对规则返回 `unknown` 且包含“我/我的/账号/订单/票/附近/最近”等触发词的句子调用；
- 输入只包含当前问题、channel、页面标题，不带历史、账号、位置；
- `temperature: 0`，严格 JSON schema；
- 超时 1.5 秒，失败回退规则结果；
- 结果只用于选上下文和工具，不用于权限；
- 默认关闭，通过环境变量显式开启，不进入默认必经路径。

## 10. 校验

```powershell
pnpm assistant:intent:check   # 纯函数意图矩阵
pnpm assistant:check          # 场景校验（包含意图层与位置资料衔接）
pnpm --filter @yct/web exec tsc --noEmit
pnpm --filter @yct/web build
pnpm qqbot:test
```

QQ 机器人侧不需要改代码：`channel` 已经由 `assistant-client.mjs` 发送，
预检直出的 SSE 与正常回答结构一致；机器人仍会按现有逻辑清洗 Markdown、链接和卡片。
