# QQ 机器人管理后台动态提醒

更新时间：2026-12-20

**启用前必读：** 此功能默认关闭。机器人不会识别网页管理员身份；任何可添加好友或私聊的用户都可能进入接收名单。公众机器人不要配置提醒令牌。仅对受控实例启用，先检查历史名单和待补发记录。更新时先停机器人，保留原 .env 和整个 state 目录，更新后检查 /health，再启用 Web 端。Web 仅运行一个写进程，保留 .yct-data 并定时运行部署包的 run-yct-internal-tasks.ps1。关闭时先清空 Web 提醒令牌，再清空机器人提醒令牌并分别重启；已排队记录仍需核对。

状态：已实现。管理员后台新出现待审核/待处理项时，雨城通网页端通过 QQ 机器人事件桥私聊通知管理员；复用运维提醒的私聊接收人、失败 pending 和 `/运维` 补发机制。

## 1. 做什么

以下内容新进入待审核队列时，向**给机器人发过私聊消息的好友**发一条纯文本私聊：

| 类别               | 触发事件                                                                                                                    | 说明                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 内容               | `ContentSubmitted`                                                                                                          | 内容修订提交审核                                                       |
| 内容素材           | `ContentAssetUploaded` / `ContentAssetImported`                                                                             | 上传或旧站导入素材，进入待审核                                         |
| 服务入口           | `ServiceEntrySubmitted`                                                                                                     | 服务入口提交审核                                                       |
| 交通数据           | `TransitDataRevisionSubmitted`                                                                                              | 交通数据版本提交审核                                                   |
| 交通数据           | `TransitLineApprovalChanged` / `TransitLinesApprovalBatchChanged`                                                           | 线路提交审核（`nextStatus = pending_review` 或批量 `action = submit`） |
| 班次数据           | `TravelScheduleRevisionSubmitted`                                                                                           | 班次版本提交审核                                                       |
| 班次数据           | `TravelScheduleTripApprovalChanged` / `TravelScheduleTripsApprovalBatchChanged`                                             | 班次提交审核（`nextStatus = pending_review` 或批量 `action = submit`） |
| POI 投稿           | `PoiSubmitted`                                                                                                              | 新 POI 投稿或草稿提交审核                                              |
| 物料               | `MaterialDraftSubmitted`                                                                                                    | 物料草稿提交审核                                                       |
| 用户（临东通）     | `UserRegistrationSubmitted` / `UserAvatarChangeSubmitted`                                                                   | 新用户注册、重新提交资料或用户头像待审核                               |
| 发卡方（临东通）   | `ProviderSubmitted` / `ProviderProfileChangeSubmitted` / `ProviderApiKeyChangeSubmitted` / `ProviderWebhookChangeSubmitted` | 发卡方入驻、资料、API 密钥或 Webhook 配置待审核                        |
| 卡面模板（临东通） | `PassTemplateCreated` / `PassTemplateUpdateSubmitted`                                                                       | 新模板或模板新版待审核                                                 |
| 票券（临东通）     | `PassTicketUpdateSubmitted`                                                                                                 | 票券字段变更待审核                                                     |
| 争议（临东通）     | `DisputeStatusChanged`（`toStatus = Submitted`）                                                                            | 新争议提交                                                             |
| 存储（临东通）     | `StorageAlertRaised`                                                                                                        | 服务器存储空间告警                                                     |

审核通过/驳回、发布、归档、编辑、浏览类事件不推送，也不发群消息。临东通通过 relay 调用本接口，使用独立的 `YCT_QQ_BOT_ADMIN_ACTIVITY_URL` / `YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN` 配置；请求体字段与雨城通相同。

文案示例：

```text
【管理后台·新动态】POI 投稿
新公园
说明：分类：park
来源：用户
时间：12-19 21:50
请登录管理后台查看。
```

同一条事件重复推送（例如事件 Outbox 重放）只发一次：网页按 `eventId` 去重入队，机器人再按 `eventId` 去重发送。

## 2. 链路

```text
网页业务事件（新待审核项）
  │  领域事件监听器 best-effort 入队
  ▼
.yct-data/admin-activity-notifications.json（网页本地队列）
  │  POST http://127.0.0.1:<QQ_BOT_EVENT_PORT>/admin-activity
  │  Authorization: Bearer <YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN>
  ▼
机器人事件桥 /admin-activity（QQ_BOT_ADMIN_ACTIVITY_TOKEN 校验）
  │  state/admin-activity.json 按 eventId 幂等
  ▼
state/ops-recipients.json（私聊过机器人的好友）
  │  逐个 sendC2CMessage
  ├─ 成功：直接送达
  └─ 失败：写入 state/ops-reminders.json 的 pending，私聊 /运维 可补发
```

网页端不会等待机器人或 QQ 响应：事件监听器只负责落本地队列并异步尝试发送，机器人不可用时也不会让投稿/编辑请求失败。统一内部任务（Web 包内为 `run-yct-internal-tasks.ps1`）和事件 Outbox 重放接口会继续重试网页队列。

## 3. 配置

机器人 `.env`（`integrations/qq-bot/.env`）：

```dotenv
# 必填：/admin-activity 的独立 token，至少 16 位随机串；为空时接口关闭
QQ_BOT_ADMIN_ACTIVITY_TOKEN=<随机串>

# 必填：事件桥端口；0 时 /admin-activity 不会监听
QQ_BOT_EVENT_PORT=8765
QQ_BOT_EVENT_BIND=127.0.0.1

# 可选：后台动态幂等状态；更新机器人时保留
QQ_BOT_ADMIN_ACTIVITY_STATE_PATH=state/admin-activity.json

# 接收人和 pending 沿用运维提醒配置，不要改丢
QQ_BOT_OPS_RECIPIENT_PATH=state/ops-recipients.json
QQ_BOT_OPS_STATE_PATH=state/ops-reminders.json
```

网页 `.env`：

```dotenv
# 机器人事件桥地址；端口不同时改这里
YCT_QQ_BOT_ADMIN_ACTIVITY_URL=http://127.0.0.1:8765/admin-activity

# 与机器人端 QQ_BOT_ADMIN_ACTIVITY_TOKEN 同值；留空 = 关闭
YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN=<同一个随机串>

# 可选：网页端待发送队列，更新网页时保留
YCT_ADMIN_ACTIVITY_NOTIFICATION_STORE_PATH=.yct-data/admin-activity-notifications.json
```

`QQ_BOT_ADMIN_ACTIVITY_TOKEN` 和 `YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN` 不要写进仓库、部署包或群消息。它与 `QQ_BOT_OPS_TOKEN`、`QQ_BOT_EVENT_TOKEN` 都是独立 token。

接收人不需要手工配置：机器人会记录给机器人发过任意私聊消息的用户和 `FRIEND_ADD` 用户。新增管理员后，先私聊机器人发一条消息（例如 `/运维`）。

## 4. 请求格式

```http
POST http://127.0.0.1:8765/admin-activity
Authorization: Bearer <QQ_BOT_ADMIN_ACTIVITY_TOKEN>
Content-Type: application/json
```

```json
{
  "eventId": "event_7c8b6b1e-4d07-4a77-9f04-2c1e4b3f0a11",
  "category": "poi",
  "title": "新公园",
  "detail": "分类：park",
  "actorType": "user",
  "occurredAt": "2026-12-19T13:50:00.000Z"
}
```

| 字段         | 必填 | 说明                                                                                                                                                                        |
| ------------ | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `eventId`    | 是   | 1-120 位，只能包含字母、数字和 `. _ : -`；重复推送用同一个 id                                                                                                               |
| `category`   | 是   | `content` / `content_asset` / `service` / `transit` / `schedule` / `poi` / `material`，以及临东通使用的 `user` / `provider` / `template` / `ticket` / `dispute` / `storage` |
| `title`      | 是   | 最多 120 字，超出截断                                                                                                                                                       |
| `detail`     | 否   | 最多 200 字，超出截断                                                                                                                                                       |
| `actorType`  | 否   | `anonymous` / `user` / `provider` / `admin` / `system` / `adapter`                                                                                                          |
| `occurredAt` | 否   | ISO 时间；聊天文案按 `Asia/Shanghai` 显示                                                                                                                                   |

成功返回示例：

```json
{
  "ok": true,
  "duplicate": false,
  "eventId": "event_7c8b6b1e-4d07-4a77-9f04-2c1e4b3f0a11",
  "category": "poi",
  "sent": 1,
  "failed": [],
  "failureCodes": [],
  "pending": 0,
  "recipients": 1,
  "hint": ""
}
```

- `duplicate: true`：同一个 `eventId` 已发送过，不重复发。
- `reason: "no_recipients"`：还没有好友私聊过机器人。
- `pending > 0`：部分/全部 QQ 主动私聊失败，已写入运维提醒 pending，私聊机器人发送 `/运维` 可补发。
- `failureCodes` / `hint`：例如 `40034105` 会提示检查主动消息权限。

网页只在机器人确认已发送、已转入 pending 或已经处理过时移除记录；明确返回 `400 invalid_admin_activity` 的无效请求不再重试。无接收人、未确认、鉴权失败、超时或服务不可用时保留记录，首次失败后 1 分钟可重试，间隔逐次翻倍，最长 6 小时。请确保统一内部任务定时运行；实际重试时间取决于任务周期。

网页本地队列适用于单 Web 进程，最多保留 30 天、5000 条。机器人去重窗口为最近 30 天内的 500 条动态；后台动态与部署运维分别保留最多 500 和 50 条待补发记录。一次 `/运维` 放不下的提醒会留给下一次，只移除成功补发的完整消息。

## 5. 验证

```powershell
# 1. 配置生效后重启，机器人启动日志应有事件桥监听
#    事件桥已监听 http://127.0.0.1:8765

# 2. 检查机器人 /health
Invoke-RestMethod http://127.0.0.1:8765/health
#    应返回 adminActivity: true

# 3. 手动发一条测试动态（把 token 换成机器人 .env 里的值）
$body = @{
  eventId = 'test-admin-activity-1'
  category = 'poi'
  title = '测试地点'
  actorType = 'user'
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8765/admin-activity `
  -Headers @{ Authorization = 'Bearer <QQ_BOT_ADMIN_ACTIVITY_TOKEN>' } `
  -ContentType 'application/json' -Body $body

# 4. 重复发同一个 eventId 应返回 duplicate: true；不重复发私聊

# 5. 如果提示 pending，私聊机器人发送 /运维 补发
```

网页端离线校验：

```powershell
pnpm admin:activity:check
pnpm qqbot:test
```

## 6. 安全边界

- `/admin-activity` 只监听事件桥地址（默认 `127.0.0.1`），不经过公网 Nginx；跨机调用需要显式改 bind、设置 token、加防火墙。
- 只发送类别、标题、简短说明、来源类型和时间；不发送正文、坐标、图片或用户资料。
- 日志只打印打码后的 openid，不打印 token 或完整接收人。
- 接收人取自运维好友列表，不会逐个核验网页管理员身份。启用前请确认只有获授权的管理员能添加或私聊机器人，并检查已记录的接收人。若机器人面向公众开放，请勿启用此功能。
- 这是提醒通道，不替代后台待审核列表；最终以管理后台的待审核/待处理列表为准。
