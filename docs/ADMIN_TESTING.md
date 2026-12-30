# 管理员侧测试说明

更新时间：2026-12-17

本文档记录当前阶段如何测试雨城通 v2 的后台功能。生产后台身份来自真实 `ldpass` 会话；本地开发环境默认提供仅限回环地址的“管理员 Token 登录”弹窗（原账号页“本地管理员登录”按钮已移除，仅保留 `/api/auth/local-admin` 接口供自动化/本地兜底），用于测试后台页面、写接口与需要真实账号身份的功能（如实时导航、站点默认模型）。YCT 仍会同时接受本地管理员成员记录，以及 `ldpass` 会话中角色为 `admin` / `super_admin` 的 Active 用户。

## 1. 前置条件

本地开发默认启用本地管理员入口：

```powershell
$env:YCT_LOCAL_ADMIN_AUTH_ENABLED = "1"
pnpm web:dev:restart
```

打开 `http://127.0.0.1:3300/account`，点击“管理员 Token 登录”按钮打开弹窗，粘贴个人管理员 Token 并登录（见 §1.1）。该入口只接受 `localhost`、`127.0.0.1`、`0.0.0.0` 和 `::1`，不会在局域网地址或生产环境生效。

部署或生产环境应明确关闭：

```text
YCT_LOCAL_ADMIN_AUTH_ENABLED=0
```

即使误配置为 `1`，只有 `NODE_ENV=development` 才会启用本地管理员入口；生产构建和未设置开发环境的启动方式都会拒绝该入口。

- 已配置 `LDPASS_BASE_URL` 与 `LDPASS_CLIENT_ID`。
- `ldpass` 中已有一个可登录的 Active 用户。
- 测试用户在 `ldpass` 中完成登录后，YCT 能通过 `client-session` 读取到该用户。
- 本地或服务器运行目录可写入 `.yct-data/`。

如果没有配置 `ldpass`，本地后台仍可通过管理员 Token 登录测试（或自动化直接调用保留的 `/api/auth/local-admin` 接口建立合成 `local-admin` 会话）；生产后台 API 和票务订单写接口应返回 `ldpass_not_configured`，这属于正确的安全边界。

如果账号页回跳后显示 `session_cookie_missing` 或“雨城通没有收到临东通共享登录 Cookie”，优先检查 `ldpass` 生产环境是否配置了 `AUTH_COOKIE_DOMAIN=.shangxiaoguan.top`，并在重启 `ldpass` 后退出再重新登录。只在 `ldpass` 域名下能读到登录态、但 YCT 回调拿不到 `ldpass_session` 时，后台身份也无法建立。

### 1.1 管理员 Token 登录（仅本地开发；支持生产端个人 Token）

用途：localhost 无法完成 `ldpass` 回调时，在本地用管理员个人 Token 建立 Token 创建者账号的**正常已登录会话**（例如用自己的生产管理员账号测实时导航、账号状态、站点默认模型）。登录成功后浏览器即被视为已登录用户：`/api/account/status` 为 active、`/api/assistant/config` 的 `signedIn` 为 true，账号页显示该用户与退出入口，不再显示登录/Token 登录按钮。入口只在 `development` + `YCT_LOCAL_ADMIN_AUTH_ENABLED=1` + 回环/`YCT_LOCAL_ADMIN_ALLOWED_HOSTS` 放行的地址可用；生产环境 `localAdminAuthEnabled` 恒为 false，不会暴露。

Token 来源有两种，按顺序识别：

1. **本地个人 Token**：在本地 `/admin/api-tokens` 生成（本机仓储里有哈希），沿用本地成员记录与本地绑定快照校验；
2. **生产个人 Token**：在 `https://yct.shangxiaoguan.top/admin/api-tokens`（生产后台）用自己的生产管理员账号生成，本地仓储查不到时由本地开发服务器向生产做只读校验。**不需要为这个入口单独部署生产代码**，它复用生产已有的 `GET /api/admin/api-tokens` / `GET /api/admin/memberships`。

使用步骤（生产 Token）：

1. 在生产后台 `https://yct.shangxiaoguan.top/admin/api-tokens` 生成一个个人 Token，复制 `yct_admin_...` 明文（只显示一次）。
2. 回到本地 `http://127.0.0.1:3300/account`，点击“管理员 Token 登录”打开弹窗，粘贴并提交。弹窗里支持取消、Esc 关闭与错误提示；提交期间按钮禁用，登录失败不会关闭弹窗。已登录时账号页不再显示该按钮，如需切换账号请先退出雨城通（或直接调用登录接口覆盖会话）。
3. 本地开发服务器先查本地 Token 仓储；未命中时调用生产 `GET {生产基地址}/api/admin/api-tokens`（`Authorization: Bearer <token>`）：
   - 401 → Token 无效/已过期/已撤销；403 → Owner 当前不是有效管理员；200 → 从 `viewer`（旧生产构建则从 Token 摘要的 `owner*` 字段）取得创建者 `ldpassUserId/username/role`；
   - 全局引导 Token 的 viewer 是 `remote-admin-api`，没有真实创建者，会被拒绝（提示使用个人 Token）；
   - 网络失败/超时/生产 5xx/响应不可识别 → 提示“无法连接生产环境验证管理员 Token”，不会误报 Token 无效。
4. 服务器账号绑定按以下优先级解析（**LDpass 用户名可以和游戏内服务器账号不同**）：
   1. **生产 `viewer` 自带的 Token Owner 绑定字段**（本仓库新增的 `viewer.serverAccountName` / `viewer.serverAccountVerified`，来自生产 `YctUserLink`；只返回给 Token Owner 自己，任何管理员角色都可读）。**这需要把该小改动部署到生产**；未部署前生产不会返回这两个字段。
   2. 旧生产 + Owner 是 `super_admin`：读生产 `GET /api/admin/memberships` 的 `users` 完整绑定快照（`serverAccountNameSnapshot` + `serverAccountVerifiedSnapshot`）。
   3. 本地 `YctUserLink` 已验证快照 → Token 所有者用户名 → `YCT_LOCAL_ADMIN_USERNAME`。后两种回退只在本地开发环境视为已验证，不代表生产绑定。
   > 说明：普通管理员（非 super_admin）在生产部署 viewer 字段之前，`/api/admin/memberships` 会 403，现有普通管理员可读接口只返回 `displayName`（优先 LDpass 用户名），拿不到真实服务器账号；此时会回退 Token 所有者用户名。要让普通 admin Token 自动对应真实游戏账号，请部署下面的 viewer 字段改动。
   > 最小生产改动：`apps/web/app/api/admin/api-tokens/route.ts`（GET 的 viewer 读取 Token Owner 自己的 `YctUserLink` 绑定）与 `packages/contracts/src/ldpass.ts`（`viewer` 两个可选字段的类型）。本地开发机上的校验器/登录端点不需要部署到生产；生产只需让 `GET /api/admin/api-tokens` 返回这两个字段。
5. 成功后本地以 Token 创建者身份建立会话并写入会话 Cookie；`serverAccountName/服务器账号已验证/管理员身份` 按上述结果写入。弹窗使用 JSON 请求，接口返回 `{ ok: true, authStatus: 'login_success', user }`，前端随后回到 `/account?auth=login_success`，服务端按已登录状态渲染账号页。登录成功会写入/更新本地 `yct-user-links.json`（本地联调数据，不要提交）。
6. 要测实时导航：生产 Token 的 Owner 需有已验证服务器账号绑定。super_admin 在旧生产即可自动读取；普通 admin 需要生产先部署 viewer 绑定字段（或 Owner 用户名恰好等于游戏内玩家名）。

配置（本地 `.env`，仅这个开发入口使用）：

```dotenv
# 默认 https://yct.shangxiaoguan.top；本地测试/mock 可改为回环地址（非回环 http 会被拒绝）
YCT_LOCAL_ADMIN_TOKEN_VERIFY_BASE_URL=https://yct.shangxiaoguan.top
YCT_LOCAL_ADMIN_TOKEN_VERIFY_TIMEOUT_MS=8000
```

会话与权限规则：

- 生产 Token 创建者按 `ldpass` 继承管理员处理：会话角色取生产 `viewer.role`，后台权限由该角色解析；本地 Token 仍按本地成员记录处理（本地成员管理员的会话 `role=member`，成员停用后不继承管理员）。
- 服务器账号优先用生产绑定快照；`ldpass` 继承管理员若生产没有绑定快照，回退 Owner 用户名，因此若 Owner 用户名不是游戏内玩家名，实时导航会查不到本人位置。
- 只读校验只发 `GET`；Token 只放在 `Authorization` 头，转发到 `YCT_LOCAL_ADMIN_TOKEN_VERIFY_BASE_URL`（HTTPS，回环测试可 HTTP），不跟随重定向，不写日志/URL/浏览器存储；错误只回固定文案。
- 只接受个人管理员 Token；全局 `YCT_ADMIN_API_TOKEN` 没有创建者账号，会被拒绝。
- Token 必须在登录时有效且未撤销/未过期；Owner 必须仍是 active 管理员。撤销/过期只阻止新的登录，已建立的本地浏览器会话不会自动失效（本地开发可接受），测试结束请退出登录或重启开发服务。
- 管理员 Token 原本只代表后台 API 权限；换成本地浏览器会话后会额外具备该账号的用户侧能力（实时位置、票务等），所以**不要在生产环境开启**，也不要复制生产 Token 存储到本地。
- 账号页不再显示“本地管理员登录”按钮；无 Token 的本地兜底改为直接调用 `POST /api/auth/local-admin`（合成 `local-admin` 身份，`serverAccountName=YCT_LOCAL_ADMIN_USERNAME`），仅自动化/本地应急使用。
- 重置：在 `/account` 退出雨城通，或重新用管理员 Token 登录；`/admin/api-tokens` 可撤销测试 Token。
- 校验：`pnpm admin:local-token:check`（15 项：门禁、错误跳转、会话/绑定、JSON 弹窗登录返回已登录用户并写入 Cookie、本地 Token、生产 Token mock 校验、viewer 绑定字段、旧生产 viewer 缺失回退、生产 `GET /api/admin/api-tokens` 的 viewer 字段、全局/403/5xx/网络失败、成员停用不继承管理员）。

## 2. 初始化首位管理员

拿到测试用户的 `ldpassUserId` 后，在项目根目录运行：

这里的 `ldpassUserId` 必须是 `client-session` 返回的 `user.id`。`username`、邮箱、服务器账号名都不会被后台权限校验读取，填这些值即使写进成员文件，运行中的后台仍会返回“当前临东通账号不是雨城通管理员”。

如果测试账号本身已经是 `ldpass` 的 `admin` 或 `super_admin`，则不需要额外运行本地初始化脚本；YCT 会把该会话继承为雨城通管理员。其中 `ldpass` 的 `super_admin` 映射为 YCT `super_admin`，`ldpass` 的 `admin` 映射为 YCT `admin`。本地成员文件仍可用于授予非 `ldpass` 管理员的账号进入 YCT 后台。

```powershell
pnpm admin:init <ldpassUserId>
```

如果服务器只有 `npm` 可用但仍保留源码和 `node_modules`，需要使用 `npm run` 形式传参：

```powershell
npm run admin:init -- <ldpassUserId>
```

该命令会写入 `.yct-data/admin-memberships.json`。这个文件属于运行时数据，不应提交到 GitHub。

如果当前只有 standalone 部署包，没有 pnpm、tsx 或源码脚本，可以在部署包解压后的目录运行随包附带的 PowerShell 脚本：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\init-yct-admin.ps1 -LdpassUserId "<ldpassUserId>"
```

该脚本默认写入当前目录下 `.yct-data/admin-memberships.json`；如果部署目录下的 `.env`、`.env.production`、`.env.local` 或进程环境设置了 `YCT_ADMIN_STORE_PATH`，脚本会先读取这些环境文件，再写入该变量指向的位置。管理员成员文件是运行时数据，替换部署包时需要和 `.env`、`.yct-data` 一起保留或迁移。

## 3. 启动与登录

本地预览统一使用固定脚本：

```powershell
pnpm web:dev:restart
pnpm web:dev:status
```

打开 `http://127.0.0.1:3300/account`，通过临东通入口登录。登录后可用 `/api/account/status` 验证：

- `authenticated` 应为登录态。
- 管理员用户应返回后台相关入口和待办计数。
- 普通用户不应暴露管理员待办。

如果本地或服务器近期刚替换过部署包，建议先确认当前实例是不是目标构建：

```powershell
Invoke-WebRequest -Uri "http://127.0.0.1:3300/api/health?check=$(Get-Date -Format yyyyMMddHHmmss)" -UseBasicParsing |
  Select-Object -ExpandProperty Content
```

返回 JSON 中应能看到当前 `buildId` 与 `basePath`（根路径部署时为空）。线上验收使用：

```powershell
Invoke-WebRequest -Uri "https://yct.shangxiaoguan.top/api/health?check=$(Get-Date -Format yyyyMMddHHmmss)" -UseBasicParsing -Headers @{ "Cache-Control" = "no-cache"; "Pragma" = "no-cache" } |
  Select-Object -ExpandProperty Content
```

若怀疑 `ldpass` 登录仍落到旧实例或错误域名，再补一条直接检查登录入口：

```powershell
curl.exe -I "https://yct.shangxiaoguan.top/api/auth/ldpass/start?check=$(Get-Date -Format yyyyMMddHHmmss)"
```

期望结果：

- `location` 里的 `redirect_uri=` 指向 `https://yct.shangxiaoguan.top/auth/ldpass/callback`
- `set-cookie` 同时包含 `yct.ldpass_state` 与 `yct.ldpass_return_origin`

登录回跳后如果账号页仍显示会话不可用：

- `ldpass_not_configured`：检查 YCT 部署目录根下 `.env` 是否包含 `LDPASS_BASE_URL`、`LDPASS_CLIENT_ID`。
- `session_cookie_missing`：检查 `ldpass` 的 `AUTH_COOKIE_DOMAIN` 与浏览器中旧 host-only Cookie 是否已经清理。
- `session_unavailable_localhost`：本地地址不能读取共享登录 Cookie，改用同主域测试环境或只验证回调地址是否登记正确。
- `session_unavailable`：YCT 已收到疑似共享 Cookie，但 `ldpass client-session` 未返回 Active 用户；检查用户状态、`client_id`、允许来源和 `ldpass` 会话是否仍有效。

## 4. 后台页面入口

当前已实现的后台页面：

- `/admin/operations`：运营内容、首页强提醒、运营提醒投递预览、旧内容素材、旧专题迁移预览。
- `/admin/services`：更多服务入口草稿、审核和发布。
- `/admin/transit`：旧线路数据导入、审核、发布，以及交通方式/可排班服务 Profile。
- `/admin/map-poi`：公开 POI 投稿审核和发布。
- `/admin/api-tokens`：管理员生成、查看、撤销自己的远程接口 Token；超级管理员可管理其他管理员。

这些页面都需要真实登录会话（`ldpass` 登录，或本地开发用管理员 Token 登录建立的 Token 创建者会话），并满足“YCT 本地管理员成员”或“`ldpass` 管理员角色”之一。未登录、未配置 `ldpass` 或非管理员用户访问时，应看到鉴权失败或权限不足，而不是后台数据。

## 5. 最小验证路径

建议按以下顺序测试：

1. 访问 `/api/account/status`，确认当前账号是管理员。
2. 访问 `/admin/operations`，创建一条 Markdown 草稿，提交审核，通过并发布，确认首页和 `/api/operations/feed` 只出现已发布内容。
3. 在 `/admin/operations` 配置一条首页强提醒规则，确认首页出现对应提醒卡片；如果规则关联的是运营内容，未公开或已过期内容不应继续出现在首页强提醒中。若旧站 `ltcx/stop.txt` 可读，还应在“运营提醒投递预览”或首页看到自动生成的“客运调整”候选，无需再手工录入同一条公告。
4. 在同一页面查看“运营提醒投递预览”：已开启“运营提醒”且有活跃浏览器 Push 订阅的登录用户应进入 `queued`；已开启但没有订阅的用户应进入 `skipped`；关闭运营提醒的用户不应进入当前投递队列。自动客运公告候选与手工规则候选应一起参与计算。
5. 在“公告源同步”区点击“同步公告源”后，应能看到旧客运公告源的最近检查时间、候选数量，以及必要时的“最近请求重算”时间；若旧 `ltcx/stop.txt` 内容未变化，同步结果应提示无需重算。点击“强制同步并重算”时，即使公告签名未变化，也应更新“最近请求重算”时间。
6. 在账号设置里切换“运营提醒”通知类型、登记浏览器 Push 订阅或撤销订阅后，回到 `/admin/operations` 刷新“运营提醒投递预览”，确认该用户的运营提醒投递结果会自动重算，旧的无效 `queued` / `skipped` 记录会被标记为 `cancelled`。
7. 如需验证全量重算，在 `/admin/operations` 的“运营提醒投递预览”里点击“重算投递”，确认不修改规则正文也能重新触发一次 `operations` 类型投递计算；适合排查规则、用户偏好和设备订阅是否已经同步到当前运行实例。
8. 点击“运行统一任务”后，应能在同一区块看到最近一轮任务结果摘要：公告源状态、内容型提醒可见性状态、事件重放数、通知处理数、通知失败数和票务过期清理数；如果当前没有待处理事件或到期通知，事件/通知计数允许为 `0`。
9. 最近统一任务卡片需要直接给出任务级摘要状态；当公告源不可用/未配置、事件重放失败数大于 0，或通知失败数大于 0 时，应表现为“有告警”，其余情况表现为“正常”。
10. 连续运行几次统一任务后，后台“最近统一任务”列表应保留最近几次摘要，并区分“管理员触发”还是“系统触发”；历史项只要求展示聚合结果，不需要回放每条通知明细。若存在定时发布内容被首页强提醒规则引用，到点前内容型提醒候选应为 `0`，到点后再次运行统一任务时应能看到“内容型提醒可见性”从无变化或未检查变为已变化，并请求一次运营提醒重算。
11. 访问 `/admin/services`，创建一个服务入口草稿，提交审核，通过并发布，确认 `/services` 和 `/api/services/entries` 出现已发布入口。
12. 访问 `/admin/transit`，导入旧站线路数据，查看校验摘要，提交审核，通过并发布，确认 `/api/transit/overview` 优先读取已发布版本。
13. 使用普通登录用户提交 POI 后，再访问 `/admin/map-poi` 审核并发布，确认 `/api/map/markers` 合并已发布 POI。
14. 提前显示入口验收：创建一条含可识别标题、摘要、封面、正文和分类的运营内容，审核通过后在发布弹窗选择未来时间并勾选“提前显示入口”。到点前访问首页与 `/api/operations/feed`，首页应在“最新资讯”中显示与正式卡片同款的未发布入口，仅带“未发布”标记和通用文案，不显示真实内容或倒计时；响应中只有 `earlyEntries` 的 `id` 与 `publishAt`，不得出现标题、摘要、封面、正文、分类或标签。直接访问 `/operations/:id` 与 `/api/v1/public/operations/:id`，前者只显示简化的通用倒计时界面且无 JSON-LD，后者返回 `404`。保持详情倒计时页打开到发布时刻，页面应自动刷新为正式内容，首页未发布入口也应自动变为正式卡片；未开启该选项的定时内容在到点前不得出现在首页或详情。已到点后首页信息流、搜索、强提醒、站点地图和公开 API 才应出现该内容。

## 6. 需要特别检查的安全边界

- 未登录用户不能访问后台写接口。
- 非管理员用户不能访问后台写接口。
- 后台审核、发布和上传素材必须写入本地仓储并发出对应事件。
- `.yct-data/`、上传素材目录、真实 `.env` 和管理员成员文件不能进入 Git。
- Service Worker 不缓存 `/admin`、`/auth`、`/api/auth` 和 `/api/admin`。

## 7. 当前限制

- 第一阶段管理员角色暂不拆分到具体业务域；权限来源为 YCT 本地管理员成员与 `ldpass` 管理员角色的并集。
- 管理员 PIN 二次确认来源仍待确认。
- 本地 `.yct-data` 仓储只适合开发和单机验证，后续需要替换为数据库和 Transactional Outbox。
- 票务订单草稿接口已存在，但前台不直接启用购票按钮；真实票券、核销、退票和对账仍待接入 `ldpass`。

## 8. 翻译与远程批量管理

### 8.1 翻译后台

访问 `/admin/translations`：

- 默认每页 50 条，可切换 20 / 50 / 100 / 200，并提供上一页 / 下一页与当前筛选总数；
- 「只看缺译」只显示英文或繁体缺失的实体；
- 保存成功 / 失败通过项目统一 toast 提示，同时保留行内状态文本；
- 静态地图 POI 的翻译键是 `label:<源名称>`（道路为 `road-name:<源名称>`），不再使用带数组下标的快照 id。

生产端地图 POI 重拉与初级翻译种子：

```powershell
pnpm map:pois:sync -- --write-seed
pnpm map:pois:check
```

详见 [地图 POI 翻译与多形状区域](MAP_POI_TRANSLATIONS_AND_SHAPES.md)。

### 8.2 远程批量管理接口

1. 以管理员身份打开 `/admin/api-tokens`，填写名称、有效期后生成一个个人 Token；
2. 确认明文 Token 只显示一次，关闭提示后列表只剩前缀；
3. 用该 Token 调用 `GET /api/admin/remote/batch` 确认资源目录返回 6 类资源；
4. 调用 `POST /api/admin/remote/batch`，先 `dryRun: true` 校验路径；
5. 再执行一次真实操作（例如写一条测试翻译），确认响应 `summary.succeeded` 与后台结果一致；
6. 回到 `/admin/api-tokens` 撤销该 Token，再用同一 Token 请求应返回 `401`；
7. 用超级管理员打开同一页面，切换「全部管理员」，确认能看到并撤销其他管理员的 Token；
8. 在后台「审计事件」或事件 Outbox 中确认出现 `AdminRemoteBatchExecuted`、
   `AdminApiTokenCreated` 和 `AdminApiTokenRevoked`。

普通管理员的 Token 不能查看其他管理员 Token，也不能调用超级管理员专属接口；Token 错误 / 过期 /
已撤销返回 `401`，白名单外的路径返回 `400 invalid_remote_admin_batch`。完整字段与示例见
[管理员远程批量管理接口](ADMIN_REMOTE_API.md)。
