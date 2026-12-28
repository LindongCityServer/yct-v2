# 雨城通 v2 部署说明

本文档记录当前 Next.js 版本的推荐部署流程，重点是减少云服务器构建时的内存和磁盘压力。

`yct.shangxiaoguan.top` 从 `/v2` 首次切到域名根路径、保留旧静态站、合入 WordPress 快照及后续根路径发版的逐步说明见 [ROOT_PATH_MIGRATION.md](./ROOT_PATH_MIGRATION.md)。该流程对生产 `.env`、素材外置、Nginx 路由、回滚和旧 Service Worker 退役有额外约束，首次切换不要只照本文的通用替换步骤执行。

如果 WordPress 和旧 `content_data.js` 已经迁移完成，后续普通发版请直接按 [POST_MIGRATION_DEPLOYMENT.md](./POST_MIGRATION_DEPLOYMENT.md) 执行。该流程会保留上次部署后产生的数据，并明确禁止重跑一次性迁移。

## 2.34.3 普通升级

1. Web 和机器人均使用 Node.js 22.13+ 或 24 LTS（最低 22.5.0；22.5–22.12 需开启 --experimental-sqlite）。停写后备份原部署、环境文件、Web 的 .yct-data、runtime-assets、上传目录和机器人 state。按 POST_MIGRATION_DEPLOYMENT.md 替换 Web；无需重跑迁移。回滚时停止新进程，恢复上一版程序及配置，保留最新业务数据和队列。
2. 清理反向代理或 CDN 中旧的 POI 投稿原图与低清占位响应；已下发的浏览器长缓存不能由服务端撤回。抽查未发布图片匿名请求为 404，管理员预览为 private, no-store，公开已发布图正常显示。
3. 地图默认按 WebP、JPEG、PNG 尝试识别瓦片；若已确认静态站仅提供 WebP，可在 Web 环境设置 YCT_UNMINED_TILE_FORMAT=webp 并重启。不要在未知格式时强制指定。检查 /api/map/tile-providers 返回的模板、实际瓦片和导航路线；保留现有路口吸附容差。所有探测均失败时仍可能回退 JPEG。
4. 线网健康报告使用单进程缓存。若 /api/transit/network-health 返回 503 且 Retry-After 为 60，检查规划地点源，60 秒后复查，勿把空结果作为正常报告。HTTP/2 属于独立运维变更，另见 NGINX_HTTP2_ALPN_RUNBOOK.md，应用包不会替换生产站点配置。
5. QQ 提醒与快速绑定均可保持关闭。若需提醒，先更新机器人，再更新 Web，按下文验证。快速绑定须先按机器人 README 的要求完成真实私聊和群聊映射核验。

## 构建产物在哪里

直接运行：

```powershell
pnpm --filter @yct/web build
```

默认构建目录在：

```text
apps/web/.next
```

启用 `output: 'standalone'` 后，还会生成可部署运行目录：

```text
apps/web/.next/standalone
```

注意：`.next` 是构建输出和缓存目录，不建议手动整目录上传。推荐使用仓库提供的打包脚本生成部署包。

## 推荐流程

在本地开发机或 CI 上构建部署包：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/web-build-artifact.ps1
```

生成 `zip` 时脚本会优先使用 7-Zip，其次回退到 `tar.exe -a`，最后才使用 PowerShell `Compress-Archive`。脚本调用 7-Zip 时会显式加 `-mcu=on`，强制 zip 条目名使用 UTF-8 并写入 EFS 标志位。

部署包里的 `apps\web\public\legacy-assets` 存在大量中文目录和文件名。不要手工去掉 `-mcu=on`：中文 Windows 上 7-Zip 默认按 ANSI（GBK）写入非 ASCII 文件名且不设置标志位，服务器用 UTF-8 解压后目录名会变成乱码，浏览器请求 `/legacy-assets/...` 时全部 404。手工重新打包时也应保证 UTF-8 文件名，或改用 `tar.gz`。

如果 7-Zip 不在 PATH 或常见安装目录，可以显式指定：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/web-build-artifact.ps1 -SevenZipPath "C:\Program Files\7-Zip\7z.exe"
```

也可以通过环境变量复用同一路径：

```powershell
$env:YCT_7Z_PATH = "C:\Program Files\7-Zip\7z.exe"
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/web-build-artifact.ps1
```

如果没有可用的 7-Zip，且 zip 压缩在 Windows 上耗时过长或留下 0 字节临时文件，可以改用 `tar.gz`：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/web-build-artifact.ps1 -ArchiveFormat tar.gz
```

如果压缩本身仍然很慢，可以生成不压缩的 `tar` 包：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/web-build-artifact.ps1 -ArchiveFormat tar
```

如果上一次命令已经完成 staging，只是在归档阶段中断，可以复用 `.deploy/web` 直接重试归档：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/web-build-artifact.ps1 -ArchiveFormat zip -SkipBuild -SkipStaging
```

当前已部署在站点根路径，直接使用默认命令：

```powershell
pnpm web:artifact
```

也可以先设置环境变量，再使用快捷脚本：

```powershell
$env:YCT_DEPLOY_BASE_PATH = "v2"
pnpm web:artifact
```

脚本会：

- 运行 `@yct/web` 的生产构建。
- 使用 Next.js standalone 输出作为部署主体。
- 额外把 `deploy-yct-web.ps1`、`start-yct-web.ps1`、`init-yct-admin.ps1`、运行时配置检查、烟雾检查和统一任务脚本一起放进部署包根目录。
- 补齐 `apps/web/.next/static` 和 `apps/web/public`。
- 补齐 pnpm workspace 下 Next standalone 可能漏掉的 `@next/*`、`@swc/*` 等运行时依赖。
- 跳过本机上传素材目录 `apps/web/public/content-assets`，运行时静态资源目录 `runtime-assets` 也由部署脚本从旧部署目录保留；旧内容图片目录 `apps/web/public/legacy-assets` 同样由部署脚本保留，避免线上转码或补充过的旧资源被包内版本覆盖。
- 不打包 `.env`、`.env.*`、`.yct-data`、`runtime-assets`、日志和本地缓存。
- 在 `artifacts/` 下生成 `yct-web-时间戳.zip`、`yct-web-时间戳.tar.gz` 或 `yct-web-时间戳.tar`。
- 压缩时先写入临时文件，成功后再改名为最终产物，避免失败时留下看似可用的坏包。
- 在 Windows 上生成 zip 时优先使用 7-Zip，避免 `tar.exe -a` 或 `Compress-Archive` 处理大量文件时非常慢；需要更稳定的大包压缩时仍可使用 `tar.gz`。
- 支持 `-SkipBuild -SkipStaging` 复用已经完成的 `.deploy/web`，只重新生成归档文件。

如果只想验证当前 staging 目录里的 standalone 产物是否完整，而不重新压缩大包，可以使用：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/web-build-artifact.ps1 -SkipBuild -SkipStaging -ValidateOnly
```

复用旧 staging 时注意：如果 `.deploy/web` 是在引入 `vhost\extension\yct.shangxiaoguan.top\*.conf` 与 `apps\web\lib\data\content-image-variants.json` 之前生成的，`-SkipBuild -SkipStaging -ValidateOnly` 会因缺少这些文件直接失败；先重新执行一次 staging（去掉 `-SkipStaging`），再复用。

该校验会检查 staged HTML/RSC 引用的 `_next/static`、图标、manifest 和 service worker 是否存在；当脚本本次重新生成 staging 时，还会检查 `apps/web/public/sw.js` 的 `YCT_SW_VERSION` 是否已经被改写为本次构建号。当 `BasePath` 为 `/v2` 时，也会拦截没有 `/v2` 前缀的同源静态资源链接。

## 云服务器运行

### 推荐目录布局

推荐把解压后的部署目录直接作为运行根目录，并把真实环境变量文件和运行时数据放在同一层级。以 `C:\wwwroot\yct-v2` 为例：

```text
C:\wwwroot\yct-v2\
├─ start-yct-web.ps1
├─ DEPLOYMENT.txt
├─ AI_ACCESS.md
├─ .env                         # 推荐放这里
├─ .env.production              # 如果你习惯拆环境文件，也放这里
├─ .yct-data\                   # 包含动态图标元数据等运行时仓储
├─ runtime-assets\
│  └─ material-symbols\         # 管理员确认后固化的单图标 SVG
├─ apps\
│  └─ web\
│     ├─ server.js
│     ├─ .next\
│     └─ public\
│        ├─ content-assets\     # 运行时上传素材，需要持久化
│        ├─ icons\
│        └─ legacy-assets\      # 如果打包机已有该目录，会随部署包进入
└─ package.json
```

`.env`、`.env.production`、`.env.local` 这类真实环境变量文件，推荐都放在部署根目录，也就是和 `start-yct-web.ps1`、`.yct-data` 同级，而不是放到 `apps\web` 里。这样当前备份/替换脚本、手工启动命令和绝大多数进程管理方式都更一致。当前部署包里的 `start-yct-web.ps1` 会在启动前主动读取部署根目录下这些 `.env*` 文件，再启动 Next standalone；这一步是为了绕开 Next standalone 运行时先切到 `apps\web` 工作目录、导致默认读不到部署根目录 `.env` 的问题。

生产部署必须显式关闭仅供本机开发使用的管理员登录入口：

```dotenv
YCT_LOCAL_ADMIN_AUTH_ENABLED=0
```

该开关控制仅限本地开发的“管理员 Token 登录”弹窗（以及保留的 `/api/auth/local-admin` 兜底接口），且只有在 `NODE_ENV=development` 时才会由应用代码启用；生产启动脚本会强制设置 `NODE_ENV=production`，即使环境变量误配置为 `1` 也不会接受这些入口。部署验收时不要把 `/account` 页面里的“管理员 Token 登录”当作生产登录方式，生产后台必须使用真实 `ldpass` 会话。

如果后续改用 PM2、Windows 服务或宝塔守护进程，除了保留这些文件在部署根目录，还要确保“工作目录”就是部署根目录，或者把同样的环境变量显式写进进程管理器配置；不要假设进程管理器一定会自动读取某个 `.env` 文件。

如果你怀疑线上虽然有 `.env` 但应用仍提示 `ldpass_not_configured`，可以先在部署目录运行：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\check-runtime-config.ps1
```

如果当前实例通过启动参数挂载在 `/v2`，建议显式带上：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\check-runtime-config.ps1
```

如果你只是想在本地临时验证某个访问入口会生成什么回调地址，也可以额外传入实际访问的 Origin：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\check-runtime-config.ps1 -Origin http://localhost:3300
```

这个脚本会按生产环境优先级检查 `.env`、`.env.production`、`.env.local`、`.env.production.local`，只输出配置项是否存在、来源文件、推导出的回调地址和告警，不会打印敏感值。部署包根目录也会附带同名脚本，解压后无需依赖仓库源码或 `tsx`。
如果检测到 `YCT_LOCAL_ADMIN_AUTH_ENABLED` 为真值，脚本会把它列为生产告警；生产环境应改为 `0` 后再启动。

如果需要在只有 standalone 部署包、没有 pnpm 的服务器上指定首位或追加雨城通管理员，可在部署根目录运行：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\init-yct-admin.ps1 -LdpassUserId "<ldpassUserId>"
```

脚本默认写入 `.yct-data\admin-memberships.json`；如果配置了 `YCT_ADMIN_STORE_PATH`，则写入该变量指向的管理员成员文件。这个文件属于运行时数据，替换部署包时要随 `.yct-data` 一起保留，不要提交到 GitHub。

如果是在源码目录而不是 standalone 包内操作，`pnpm admin:init <ldpassUserId>` 和 `npm run admin:init -- <ldpassUserId>` 都可以；不要使用 `npm admin:init <ldpassUserId>`，那会被 npm 当成不存在的内置命令。

如果当前重点是在排查 `ldpass` 登录回跳是否仍落到 `localhost:3300`，建议在启动前后都做这两个最小检查：

1. 运行 `check-runtime-config.ps1`，确认推导出的 `redirect_uri` 是 `https://yct.shangxiaoguan.top/auth/ldpass/callback` 而不是 `localhost:3300`。
2. 启动后直接访问 `https://yct.shangxiaoguan.top/auth/ldpass/callback?state=test`：
   - 如果能被 302 回账号页，说明应用路由和反代都接通了。
   - 如果这里是 404，说明 `/auth/ldpass/callback` 没有正确转发到 Next standalone，和 `ldpass` 本身是否登录无关。

如果你准备把“旧客运公告变更后自动重算运营提醒”挂到计划任务，现在可以直接调用内部同步入口：

```powershell
Invoke-RestMethod `
  -Method Post `
  -Uri "https://yct.shangxiaoguan.top/api/internal/operations/reminders/sync" `
  -Headers @{ Authorization = "Bearer <YCT_INTERNAL_TASK_TOKEN>" } `
  -ContentType "application/json" `
  -Body '{"force":"false"}'
```

说明：

- 这个入口会读取当前 `ltcx/stop.txt` 公告源，和本地 `.yct-data/operations-reminder-source-state.json` 中保存的上次签名比较。
- 公告源有变化时，会自动发布一次 `OperationsReminderDeliveryRefreshRequested` 事件，复用现有运营提醒候选与 Push 投递重算链路。
- 如果只是想强制重算、跳过“是否变化”的判断，可以把 `force` 传为 `"true"`。

如果你更希望只打一个统一入口，当前 `/api/internal/tasks/run` 已经把这一步并进去了：默认会先同步客运公告源，再重放事件 Outbox、处理到期 Push 投递并清理过期票务占座。仓库和部署包里都附带一个 PowerShell 调用脚本：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\run-yct-internal-tasks.ps1 `
  -Origin http://127.0.0.1:3300 `

```

常用参数：

- `-Limit 50`：同时作为事件和通知处理的共享上限。
- `-EventLimit 100` / `-PushLimit 20`：分别覆盖共享上限。
- `-SkipOperationsReminderSync`：本次跳过客运公告源同步。
- `-ForceOperationsReminderRefresh`：即使公告签名没变化，也强制触发一次运营提醒重算。
- `-Now 2026-07-07T12:00:00+08:00`：为通知和票务过期处理注入调试时间。

如果需要在没有用户访问网站时持续记录玩家上线、移动和下线位置，可以单独运行玩家位置采集器。它只调用受保护的玩家位置同步入口，不会重复执行通知、票务等其他内部任务：

```powershell
pnpm web:player-locations:run
```

部署包中对应脚本为 `run-yct-player-location-poller.ps1`。建议使用 Windows 服务、计划任务守护进程或 PM2 运行它；默认每 15 秒采集一次，停止采集器不会影响 Web 主进程。

玩家位置快照默认使用 `YCT_PLAYER_LOCATION_STORE_PATH=.yct-data/player-location-store.json`。Next standalone 启动时会把工作目录切到 `apps\\web`；部署包提供的 `start-yct-web.ps1` 会把 `*_STORE_PATH`、`*_UPLOAD_DIR`、`*_DATA_DIR` 和 `*_REPORT_PATH` 这类相对路径统一解析到部署根目录，因此使用该启动器时会写入根目录下的 `.yct-data`。如果 PM2、宝塔或 Windows 服务直接启动 `apps\\web\\server.js`，必须把这些运行时路径配置为绝对路径，例如 `C:\\wwwroot\\yct-v2\\.yct-data\\player-location-store.json`，确保应用更新到新的版本目录时仍然写入同一份持久数据。Web 进程和部署脚本必须使用同一份路径；替换部署目录前先停止 Web 进程和玩家位置采集器，避免正在写入的临时文件被搬走。

### 导航实时位置（/map/navigate）

2026-12-25 已接入新版 BDSLM_JS 朝向。地图实时图层与导航共享默认 750ms single-flight 缓存，有朝向时约每 1 秒轮询，缺少朝向时导航保持移动 5 秒、静止或不可用 15 秒。部署环境显式设置的 `YCT_NAV_LIVE_CACHE_MS=2500` 会继续限制实际更新速度，建议随升级调整为 `750`。详情与旧版回退见[玩家朝向核验与接入说明](BDSLM_PLAYER_DIRECTION.md)。下文 C++ 快照实测属于升级前记录。

`/map/navigate` 的「实时导航」读取当前登录且已验证服务器账号的**本人**位置，不扩大地图页玩家位置的公开范围，也不修改上面的采集器与 8 秒缓存链路：

- 窄接口：`GET /api/map/navigation/live-location`（仅本人一条；未登录 401，未绑定/未验证 403；响应 `no-store`）。
- 同步路径：`syncLivePlayerLocations()` 只请求 BDSLM `/api/getPlayerMarkers`，走独立短 single-flight 缓存，不等待外部 Bedrock 探测；地图/采集器确认的 `external_offline` 确认窗内返回 `unavailable`，不把玩家恢复在线。
- 重新规划：`POST /api/map/navigation/replan`（起点坐标只放在请求体，不写 URL/日志；终点优先按 `markerId`，失效时可用坐标兜底；无可用方案返回 422）。
- 前端按 `LIVE_NAVIGATION_CONFIG` **移动中每 5 秒、静止/不可用时每 15 秒**自适应轮询 BDSLM，页面隐藏暂停、恢复可见/网络恢复立即刷新；自动重规划默认开启，偏航步行 16 格 / 打车 30 格（一次越过阈值即确认并立即触发自动重算；成功后清零尝试预算）、冷却（10s）、5 分钟 20 次、失败退避（15s）、请求超时（15s）都在 `apps/web/lib/map-navigation/live-config.ts`。重算失败会按退避自动重试，不需要驾驶员手动点「重新规划」；手动按钮仅作即时重试兜底。进入偏航时先响提示音、再按语音设置播报偏航提示；自动重算会保留这句提示不打断。定位信号弱/中断时按语音设置播报一次。光标/相机在两次位置更新之间**沿规划路径切线方向**外推（最长 20s、20s 线性减速；偏航时才退回实际朝向），新位置到达时用短修正平滑拉回；同坐标重复刷新不会重设速度。实时速度表有样本时用样本，重复坐标期间按摩擦/发动机制动惯性衰减（20s 到 0），无样本时不拿路线配速顶替，从未有样本显示 0。
- 过期/离线/不可用时暂停跟随，不估算距离、不判到达；恢复新鲜后自动继续。进入最后前往终点的纯步行路段（尾段/最终 access 步行）即结束导航，实时与模拟一致；尾段语音「已到达…附近，导航结束，请按现场指引步行前往。」，能判断大致方向时在“导航结束”前插入“目的地在您左/右侧”，目的地几乎正对前方且没有大门位置时省略左右侧。没有尾段的路线，实时仍按终点围栏（≤10 格连续 2 次或 ≤5 格单次）到达。
- 语音：DeepSeek/MiMo 的粤语选项已下线（听感不像粤语），用户只能选中文/英文；MiMo/DeepSeek 请求仍保留粤语后端能力但 UI 不再触发。英文界面默认选“普通话”（说明：普通话 TTS 读拼音地名更准），可改选 English；选普通话时整段用中文 TTS 读“怒江 Street”，选英文时整段用英文 TTS 读英文原文，不再中英音色切换；没有普通话系统音色时浏览器退回英文原文/英语音色。关闭大模型 TTS 时中文界面仍可用系统粤语音色。英文序数（1st/2nd/3rd/21st…）在 TTS 前转成 first/second/third/twenty-first，避免读成“two-nd”。

可调环境变量（2026-12-16 单人在线实测后保留默认值；可按部署环境微调）：

| 变量                         | 默认    | 说明                                                                             |
| ---------------------------- | ------- | -------------------------------------------------------------------------------- |
| `YCT_NAV_LIVE_CACHE_MS`      | `750`   | 导航与地图实时图层共享短缓存，`0` 表示只合并在途请求                             |
| `YCT_NAV_LIVE_STALE_WARN_MS` | `20000` | 位置年龄超过此值显示“延迟”警告，但仍可跟随（静止 15s 轮询下允许一次慢响应/失败） |
| `YCT_NAV_LIVE_STALE_MS`      | `30000` | 位置年龄超过此值视为过期并暂停跟随；建议 `warn < stale`                          |

> 2026-12-16 已完成单人在线走位实测：BDSLM 移动时约 4.8–8.4s 更新、单次步长中位约 53 格、HTTP 平均约 184ms。2026-12-18 复核 BDSLM 源码：`BDSLM/markers.cpp` 用 `Schedule::repeat(updateMarkers, 20)` 在插件内存里刷新玩家标记（20 tick，正常 20 TPS 约 1s；无配置项，实际受服务器 TPS/构建影响）；`getPlayerMarkers` 只返回该快照，`observedAt` 是 Web 拿到响应的时刻，不代表坐标刚变化。因此客户端改为移动 5s / 静止或不可用 15s 自适应轮询、20s 惯性/视觉减速、沿规划路径切线外推（摘要见 `docs/MAP_NAVIGATION_LIVE_AND_ASK_PLAN.md` §8.5）。多人/部分名单、玩家离线转换、打车/载具与部署机到 BDSLM 的网络差异仍建议在部署环境复核。

把 `artifacts/yct-web-*` 上传到服务器后，推荐先解压到一个新的临时目录，再从这个临时目录执行包内的 `deploy-yct-web.ps1`。这个脚本会自动把旧部署目录中的环境文件、`.yct-data`、`runtime-assets`、`apps\web\public\content-assets` 和 `apps\web\public\legacy-assets` 迁走，替换部署文件，再把这些持久数据放回去。

推荐命令：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\deploy-yct-web.ps1 -TargetRoot C:\wwwroot\yct-v2
```

`yct-image-variants-cache.conf` 默认只启用根路径那一段 `alias`（`/v2` 段已注释）；它指向 `C:\wwwroot\yct-v2\apps\web\public\legacy-assets\__variants__\`。如果 `-TargetRoot` 不是 `C:\wwwroot\yct-v2`，部署前先同步修改这段 alias；只有 `/v2` 部署并取消注释时，才需要再改第二段。否则首页变体会全部 404。

如果希望部署完成后直接启动：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\deploy-yct-web.ps1 -TargetRoot C:\wwwroot\yct-v2 -StartAfterDeploy -Port 3300 -HostName 127.0.0.1 -NodePath "C:\node-v22\node.exe"
```

这个脚本默认会保留：

- `.env`
- `.env.production`
- `.env.local`
- `.env.production.local`
- `.yct-data`
- `runtime-assets`
- `apps\web\public\content-assets`
- `apps\web\public\legacy-assets`

执行前仍然要确认旧进程已经停止，并且新包已经解压到一个和正式部署目录不同的新目录里。不要把新包直接覆盖解压到仍保留旧 `.next` 文件的目录里；Next.js 的 `server.js`、`.next/server` 和 `.next/static` 必须来自同一次构建，否则会出现页面能打开但客户端 chunk 404、路线规划或周边地点等交互失效的问题。

如果脚本不可用，或者你想手工确认整个过程，再使用下面这套兜底命令。执行前务必确认旧进程已经停止：

```powershell
$deployRoot = "C:\wwwroot\yct-v2"
$backupRoot = "C:\wwwroot\yct-v2-backup-$(Get-Date -Format yyyyMMdd-HHmmss)"
$artifact = "C:\Users\Administrator\Downloads\yct-web-20260705-230243.zip"

if (-not (Test-Path -LiteralPath $deployRoot)) {
  New-Item -ItemType Directory -Force -Path $deployRoot | Out-Null
}

New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null
foreach ($relativePath in @(
  ".env",
  ".env.production",
  ".env.local",
  ".env.production.local",
  ".yct-data",
  "runtime-assets",
  "apps\web\public\content-assets",
  "apps\web\public\legacy-assets"
)) {
  $source = Join-Path $deployRoot $relativePath
  if (Test-Path -LiteralPath $source) {
    $target = Join-Path $backupRoot $relativePath
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    Move-Item -LiteralPath $source -Destination $target -Force
  }
}

Get-ChildItem -LiteralPath $deployRoot -Force | Remove-Item -Recurse -Force
Expand-Archive -LiteralPath $artifact -DestinationPath $deployRoot -Force

foreach ($relativePath in @(
  ".env",
  ".env.production",
  ".env.local",
  ".env.production.local",
  ".yct-data",
  "runtime-assets",
  "apps\web\public\content-assets",
  "apps\web\public\legacy-assets"
)) {
  $source = Join-Path $backupRoot $relativePath
  if (Test-Path -LiteralPath $source) {
    $target = Join-Path $deployRoot $relativePath
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    Move-Item -LiteralPath $source -Destination $target -Force
  }
}
```

这段命令只适合在确认 `$deployRoot` 是部署目录时使用；不要把 `$deployRoot` 设为磁盘根目录、用户目录或 `wwwroot` 总目录。它本质上就是 `deploy-yct-web.ps1` 在做的事情，只是这里保留成手工兜底版本，方便排障。

### 需要迁移哪些数据

如果你是在“旧版 YCT v2 部署目录”上做原地升级，默认至少要保留这四类内容：

1. `.yct-data`
2. `runtime-assets`
3. `apps\web\public\content-assets`
4. `apps\web\public\legacy-assets`

只复制 `.yct-data` 并不总是足够，因为内容后台上传的图片素材默认不在 `.yct-data` 里，而是在 `apps\web\public\content-assets`。如果不一起保留，历史内容和审核通过的素材链接可能会丢图。

可以按下面理解：

- `.yct-data`：账号会话、账号映射、管理员成员、交通数据版本、POI 投稿、POI 投稿图片、提醒、通知、票务草稿、离线范围请求和物料线网项目等本地仓储；账号会话默认写入 `.yct-data/yct-account-sessions.json`，也可通过 `YCT_SESSION_STORE_PATH` 调整，当前 POI 投稿图片默认在 `.yct-data/poi-submission-images`。RMP 线网草稿默认写入 `.yct-data/material-transit-network-project-store.json`，可通过 `YCT_MATERIAL_TRANSIT_NETWORK_PROJECT_STORE_PATH` 调整。已确认的 Material Symbols 名称与本地文件映射默认写入 `.yct-data/material-symbol-asset-store.json`。
- `runtime-assets`：部署包根目录下的运行时静态资源；当前 POI 分类图标默认在 `runtime-assets/poi-icons`，按需固化的 Material Symbols SVG 默认在 `runtime-assets/material-symbols`。
- `apps\web\public\content-assets`：内容后台上传的真实图片和附件。
- `apps\web\public\legacy-assets`：旧内容的图片资源。它虽然也会随部署包进入，但线上可能已经做过转码、补充或清理，因此部署脚本采用合并恢复：先用部署包覆盖，再用旧部署中的同名文件覆盖，最后补入旧部署独有的文件。这样既保留云端转码或补充的资源，也能让新包里正确命名的文件落盘。不能用整体覆盖恢复，否则旧部署里因压缩编码损坏产生的乱码目录会被原样盖回来，新包的中文文件名会被挤掉。

如果线上 `/legacy-assets/...` 中带中文名的图片返回 404，而同一目录下的 ASCII 文件（例如 `/legacy-assets/mainpage.css`）返回 200，说明旧部署解压时文件名编码已经损坏。处理步骤：

1. 用带 `-mcu=on` 的当前构建脚本重新生成部署包。
2. 按本文流程执行 `deploy-yct-web.ps1`。合并恢复会把新包里的正确文件名写入，同时保留云端同名文件和补充文件。
3. 部署后抽查一个中文目录图片和一个 ASCII 文件，确认都返回 200；后台旧资源报告里的“本地缺失文件”数量应明显下降。
4. 乱码目录不影响访问，但会占用磁盘。确认新包已包含对应资源后，可以手工删除 `apps\web\public\legacy-assets` 下名称包含 `�` 的目录。

所以，对大多数当前部署来说：

- 如果你从一个旧的 YCT v2 目录升级到新的 YCT v2 目录，至少复制 `.yct-data`、`runtime-assets`、`apps\web\public\content-assets` 和 `apps\web\public\legacy-assets`。
- 如果这是第一次把 v2 部署到云端，`.yct-data` 可以先让系统按需创建，但 `.env` 仍然必须手工放好。
- 如果你确认当前没有任何后台上传素材，理论上只复制 `.yct-data` 也能跑，但我不建议把这个当默认流程。

### Material Symbols 动态图标

本版内置字体只包含源码中实际使用的 Material Symbols 子集。后台仍允许输入任意合法图标名：管理员输入时由受保护的预览接口临时访问 Google Fonts；确认图标或相关业务事件通过后，服务端把单图标转换为带内容哈希的本地 SVG，并由本站 `/api/material-symbols/<iconName>` 提供。公开页面不会直接请求 Google Fonts。

生产环境保留以下默认值即可；使用部署包的 `start-yct-web.ps1` 时，相对路径会解析到稳定部署根目录：

```dotenv
YCT_MATERIAL_SYMBOL_ASSET_STORE_PATH=.yct-data/material-symbol-asset-store.json
YCT_MATERIAL_SYMBOL_ASSET_DIR=runtime-assets/material-symbols
```

部署与运维必须满足：

1. Web 进程身份对这两个路径的父目录具有创建、读取、写入和替换文件的权限。若绕过 `start-yct-web.ps1` 直接运行 `apps\web\server.js`，应设置 `YCT_RUNTIME_ROOT`，或把两个变量都改为部署目录之外的绝对持久化路径。
2. 服务器仅在后台预览或首次固化新图标时需要出站 HTTPS 访问 `fonts.googleapis.com:443` 和 `fonts.gstatic.com:443`。不要要求访客浏览器直连这两个域名，也不要给这两个域名配置入站反代。
3. `.yct-data/material-symbol-asset-store.json` 与 `runtime-assets/material-symbols` 是一组数据，必须在停止所有写入进程后一起备份、恢复和迁移。只恢复 JSON 会产生缺失文件，只恢复 SVG 会失去名称映射。包内 `deploy-yct-web.ps1` 默认整体保留 `.yct-data` 和 `runtime-assets`，无需把运行时 SVG 塞回新 zip。
4. 当前实现使用本地 JSON 元数据和文件系统，是单写者方案。不得让多个 Web 实例在各自本地磁盘上分别固化图标，也不得让多个实例并发写同一 JSON 文件。扩容前应把元数据迁到数据库、把 SVG 迁到共享对象存储，并以唯一键或幂等写入保护 `iconName` 与内容哈希。
5. Google Fonts 短时不可用时，已经固化的图标和内置字体子集仍可正常显示；新的任意图标会无法预览或确认，此时应保留原配置并重试，不能通过手工伪造 SVG 或直接改 JSON 绕过校验。
6. 回滚代码时保留上述两个路径。旧版本会忽略新资产，重新升级后仍可继续使用；除非已经验证没有任何记录引用，否则不要在回滚时清空它们。

首次上线后，用真实管理员会话预览一个尚未固化的有效图标并确认保存，再检查元数据文件与 SVG 目录是否同时新增内容。随后从公网打开使用该图标的页面，确认浏览器请求的是本站 `/api/material-symbols/...`，而不是 `fonts.googleapis.com` 或 `fonts.gstatic.com`。

zip 包可以直接右键解压，`tar.gz` 包可以用：

```powershell
tar -xzf .\yct-web-20260704-xxxxxx.tar.gz -C C:\wwwroot\yct-v2
```

不压缩的 `tar` 包使用：

```powershell
tar -xf .\yct-web-20260704-xxxxxx.tar -C C:\wwwroot\yct-v2
```

如果你没有使用 `deploy-yct-web.ps1` 自动启动，也可以在部署目录中手工运行：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\start-yct-web.ps1 -Port 3300 -HostName 127.0.0.1 -NodePath "C:\node-v22\node.exe"
```

如果未来站点不再挂载 `/v2`，需要重新用空 BasePath 构建，并以空 BasePath 启动。

当前这套 `/v2` 测试部署不是使用 Next.js 原生 `basePath`，而是：

- 构建时把同源链接、静态资源和前端跳转统一生成为 `/v2/...`
- 运行时仍由 Node 进程提供根路径路由，例如 `/map`、`/auth/ldpass/callback`
- 当前版本同时会在应用内把传入的 `/v2/...` 请求重写到根路径，因此外层宝塔反代可以直接把 `/v2/...` 原样转发给 Node，也可以继续在反代层剥掉 `/v2` 前缀

因此反代规则必须对页面、API、认证回调和静态资源都一致生效，而不是只代理首页。最容易漏掉的路径包括：

- `/auth/ldpass/callback`
- `/api/...`
- `/_next/static/...`
- `/sw.js`

反代挂载在 `/v2` 时，部署后至少检查以下地址：

```text
https://yct.shangxiaoguan.top/api/health
https://yct.shangxiaoguan.top/map
https://yct.shangxiaoguan.top/api/map/markers
https://yct.shangxiaoguan.top/sw.js
https://yct.shangxiaoguan.top/_next/static/...
```

可以先用 `health` 接口确认当前正在运行的构建号和挂载路径：

```powershell
Invoke-WebRequest -Uri "https://yct.shangxiaoguan.top/api/health?check=$(Get-Date -Format yyyyMMddHHmmss)" -UseBasicParsing -Headers @{ "Cache-Control" = "no-cache"; "Pragma" = "no-cache" } |
  Select-Object -ExpandProperty Content
```

返回 JSON 至少应包含：

```json
{
  "ok": true,
  "name": "Yuchengtong",
  "abbreviation": "YCT",
  "buildId": "20260707-123202",
  "basePath": ""
}
```

如果这里的 `buildId` 仍是旧值，说明当前运行进程、部署目录或反代目标仍没有切到新包，先不要继续排查页面逻辑。

部署包中还会附带一个现成的烟雾检查脚本，可把上面的几步合并成一次检查：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\check-yct-web-smoke.ps1 -Origin "https://yct.shangxiaoguan.top"
```

当前是根路径部署，`/v2` 反代 location 默认是注释状态；只有改用 `/v2` BasePath 且启用对应 location 时，才在命令后追加 `-BasePath "v2"`，避免检查前缀与实际拐点不一致。

它会依次检查：

- `/api/health` 的 `buildId` 与 `basePath`
- `/map`
- `/api/map/markers`
- `/sw.js` 的首行构建号
- `/api/auth/ldpass/start` 的 `location` 与 `yct.ldpass_return_origin` cookie（可用 `-SkipLdpass` 跳过）

发布后还必须单独验收首页图片变体缓存。该命令依赖公网域名和 nginx，不在 CI 中执行，必须显式传公网 `--base-url`：

```bash
# 根路径部署
pnpm content:images:cache:check --base-url https://yct.shangxiaoguan.top

# /v2 部署
pnpm content:images:cache:check --base-url https://yct.shangxiaoguan.top --base-path /v2
```

验收要求：变体 `200` 且带 `public, max-age=31536000, immutable`、不带 `Expires`；缺失变体 `404` 且 `Cache-Control: no-store`、无长缓存。除状态码与响应头外，还会把线上变体原始字节与本地工件做 SHA-256 比对并校验 WebP 魔数，确保 nginx `alias` 指向本次部署根，而不是旧目录或返回 HTML 的兜底路由。`check-yct-web-smoke.ps1` 在服务器上用 staging 里的同一份变体文件做同样的字节比对。

「不带 `Expires`」的前提是变体 location 内 `expires off`（仓库自带配置已加，避免 server 级 `expires` 被继承）。若前置 CDN/反代额外注入 `Expires`，只按变体 location 的 `Cache-Control` 判定，或先关闭上游的 `expires`。

### 首页封面换图流程（必须重新生成变体）

直接在服务器上替换 `apps/web/public/legacy-assets/data/content_banner/` 里的原图不会生效：线上实际请求的是构建期预生成的 WebP 变体，文件名带源图内容哈希并配 `immutable` 一年缓存，旧变体与被缓存的旧图会继续命中。换图必须走完整流程：

1. 把新原图放回仓库 `apps/web/public/legacy-assets/data/content_banner/`（文件名与内容项引用保持一致）。
2. 运行 `pnpm content:images:variants`，重新生成 `apps/web/public/legacy-assets/__variants__/` 与 `apps/web/lib/data/content-image-variants.json`。
3. 跑通 `pnpm content:images:check`，再重新打包发布（`web-build-artifact` + 部署），让新哈希文件名与新 manifest 一起上线。

验证办法：`content-image-variants.json` 里该源的 `hash` 必须等于新原图 SHA-256 的前 8 位，且 `__variants__/*/... .<hash>.webp` 文件名带同一哈希：

```bash
sha256sum apps/web/public/legacy-assets/data/content_banner/yct-v2.jpg | cut -c1-8
node -e "console.log(require('./apps/web/lib/data/content-image-variants.json').sources['/legacy-assets/data/content_banner/yct-v2.jpg'].hash)"
```

仓内原图需与生产同名文件逐字节一致，可用生产 `https://<域名>/data/content_banner/<文件名>` 与仓内文件做 SHA-256 比对确认来源。当前 `yct-v2.jpg`（237646 字节）与生产 `/data/content_banner/yct-v2.jpg` 的 SHA-256 均为 `8e963357…`，逐字节一致。

### 首页图片变体已知限制

- `deferForeground` 下非激活轮播项只请求 32px LQIP。正常部署由构建期变体守卫保证 LQIP 存在；若该 LQIP 仍 404，非激活项不会回退整张原图，切换为激活项后直接改请求响应式变体。

### A+B 公共 AI 入口验收

本次公共 AI 基线不需要单独部署模型、向量数据库或 Worker，但公网反代必须把以下路径转发到同一个 Next standalone 实例，不得落到旧静态站或旧 API：

```text
/robots.txt
/sitemap.xml
/llms.txt
/api/v1/public
/api/v1/public/openapi
```

`check-yct-web-smoke.ps1` 已经包含这些检查。除了 HTTP 状态码，还会确认：

- `robots.txt` 允许版本化公共 API，且 `sitemap.xml` 返回有效 sitemap 文档。
- `llms.txt` 链接到 OpenAPI 文档。
- 公共 API 目录返回 `apiVersion: v1`，OpenAPI 返回 `3.1.x`。
- 公共 API 的 `canonicalUrl` 和 `documentationUrl` 不得指向 `localhost`、`127.0.0.1`、`0.0.0.0` 或内部端口；公网检查时必须匹配当前域名和 BasePath。
- 公共 API 保留 `Access-Control-Allow-Origin: *`、公开短缓存 `Cache-Control` 和 `X-Robots-Tag: noindex`。

生产环境 `YCT_PUBLIC_SITE_URL` 只填写公网 Origin，例如：

```dotenv
YCT_PUBLIC_SITE_URL=https://yct.shangxiaoguan.top
```

不要把 `/v2` 写入 `YCT_PUBLIC_SITE_URL`；挂载路径由构建和启动参数的 `BasePath` 单独控制。反代可以增加限流、访问日志和缓存，但不能改写公共 API 的 `data/meta` 响应结构、查询参数或上述响应头。当前 A+B 只提供只读已发布数据，不需要新增数据库、模型服务或常驻 AI 进程。

可以用下面的命令快速核对云端 Service Worker 是否已经换成当前部署包里的版本：

```powershell
Get-Content .\apps\web\public\sw.js -TotalCount 1
(Invoke-WebRequest -Uri "https://yct.shangxiaoguan.top/sw.js?check=$(Get-Date -Format yyyyMMddHHmmss)" -UseBasicParsing -Headers @{ "Cache-Control" = "no-cache"; "Pragma" = "no-cache" }).Content.Split("`n")[0]
```

两行都应是形如 `const YCT_SW_VERSION = '20260706-xxxxxx';` 的同一个构建号。如果线上仍是旧版本号，优先检查部署目录是否被完整清空后解压、反代是否指向本次目录，以及宝塔/Nginx 是否对 `/sw.js` 施加了额外缓存。

如果登录 `ldpass` 后仍回跳到 `localhost`、`127.0.0.1` 或其他内网地址，再加一条针对登录入口的直接验收：

```powershell
curl.exe -I "https://yct.shangxiaoguan.top/api/auth/ldpass/start?check=$(Get-Date -Format yyyyMMddHHmmss)"
```

理想结果应同时满足：

1. `location` 里的 `redirect_uri=` 指向 `https://yct.shangxiaoguan.top/auth/ldpass/callback`
2. `set-cookie` 同时包含 `yct.ldpass_state` 和 `yct.ldpass_return_origin`

如果这里只有 `yct.ldpass_state`，通常说明当前运行的仍是旧部署包；源码即使已经修复，旧 bundle 里的 `.next/standalone` 也不会自动跟着变。

如果页面 HTML 里出现 `/_next/static/...` 或 `/api/...` 这类没有 `/v2` 的同源链接，通常表示运行的不是按 `/v2` 构建的包，或云端进程仍指向旧构建。

### 天气第三方接口与 MCP 登录限制

网页问一问的天气工具（`weather_current`）会调用第三方接口，属于「登录用户专用」工具。服务端可选配置：

| 变量                   | 说明                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `YCT_WEATHER_AMAP_KEY` | 网页问一问天气工具的高德 Web 服务 Key，优先读取；不配置时自动回退 wttr.in（无需 Key）。不要加 `NEXT_PUBLIC_` 前缀。 |
| `WEATHER_AMAP_KEY`     | 兼容变量名；`YCT_WEATHER_AMAP_KEY` 未设置时读取。                                                                   |
| `AMAP_KEY`             | 兼容变量名；前两者都未设置时读取。                                                                                  |

- 高德天气有每月配额，共享包内按 1 小时缓存（wttr.in 10 分钟）；昨日天气（Open-Meteo）与气象预警（中央气象台）不依赖 Key；
- QQ 机器人继续使用 `QQ_BOT_AMAP_KEY`，与网页 Key 可以相同也可以分开；
- `weather_current` 标记了 `requiresAuth`：网页问一问登录后可用，QQ 单聊 / 群聊（请求带机器人 HMAC 签名）
  同样可用；匿名 MCP 不暴露该工具（只有请求带本站登录 Cookie 时按登录用户处理）；
- 通用机制在 `apps/web/lib/assistant/tools/types.ts`（`AssistantTool.requiresAuth` +
  `AssistantToolRunContext.authenticated`），以后其他外部 API 工具加一行 `requiresAuth: true` 即可。

`/api/mcp` 是无登录态的外部客户端：默认 `authenticated: false`，`tools/list` 只返回免登录工具，
`requiresAuth` 工具不出现，直接 `tools/call` 返回明确的「仅登录可用」错误；只有请求带本站登录 Cookie
（例如站内页面同源调用）时才按已登录用户处理。验收可用：

```powershell
$body = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
(Invoke-WebRequest -Uri 'http://127.0.0.1:3300/api/mcp' -Method POST -ContentType 'application/json' -Body $body).Content
```

匿名响应里不应出现 `weather_current`；相同请求带上浏览器 `Cookie: yct.account_snapshot=...` 时应包含。

### 新老用户看到版本不一致

如果新访客更容易看到新版，而已经访问过的浏览器仍看到旧版，优先按下面顺序排查：

1. 云端是否仍在运行旧进程。用 `Get-NetTCPConnection -LocalPort 3300` 找到 PID，再确认对应命令行是否指向本次解压目录。
2. 部署目录是否混有旧 `.next/static`。如果 `.next/server` 与 `.next/static` 来自不同构建，客户端 chunk 会随机新旧混用。
3. 反向代理或 CDN 是否缓存了 HTML/RSC。临时测试阶段建议不要缓存 `/v2` 下的 HTML、RSC 和 API，只允许 `_next/static` 长缓存。
4. 应用会对 HTML、RSC 和 API 设置 `Cache-Control: no-store, max-age=0, must-revalidate`，但如果宝塔/Nginx 仍额外拼接 `max-age=43200` 一类规则，建议在反代层单独关闭 `/v2` 页面缓存，避免旧 HTML 引用已不存在的旧 chunk。
5. 浏览器是否保留旧 Service Worker 或旧 `yct-*` Cache。生产包会继续注册 PWA；打包脚本会用构建号改写 `sw.js` 缓存版本，并让客户端以 `sw.js?v=构建号` 注册，应用侧会通过 `proxy.ts` 和 `next.config.mjs` 的 headers 对 `/sw.js`、`/sw.js` 等 Service Worker 路径设置 `no-store`，正常部署后旧 `yct-shell-*` 会在新 SW 激活时删除。如果仍看到旧 chunk 404，可以在浏览器开发者工具里 unregister 当前站点 Service Worker 并清理 Cache Storage 后重试。
6. 是否按 `/v2` 构建但以根路径启动，或反过来。构建参数 `-BasePath v2`、启动参数 `-BasePath v2` 和宝塔反代路径必须一致。
7. 如果登录 `ldpass` 后回跳地址仍落到 `localhost:3300`、`127.0.0.1:3300` 或其他内网地址，先检查反代是否保留 `Host`、`X-Forwarded-Host`、`X-Forwarded-Proto`；当前应用会优先用这些头推断对外站点，其次回退到部署根目录 `.env` 的 `YCT_PUBLIC_SITE_URL`。如果公网域名后面被拼出 `:3300`，通常是反代把上游端口写进了 `X-Forwarded-Port`；新版应用会在公网域名场景下忽略这个内部端口，但反代层仍建议只把外部端口写进 `X-Forwarded-Host`。如果两者都不对，`redirect_uri` 和登录后的账号页回跳都可能落回内网地址。当前部署脚本会在发布后打印一次 `Site URL` 和 `Callback URL` 摘要；只要这里仍是 localhost/127.0.0.1，就先不要继续点登录，优先排查目标目录内的 `.env`、`.env.local`、`.env.production.local` 以及 PM2 / shell 里残留的旧环境变量。另一个常见原因是你部署的仍是旧构建包：源码即使已经修了公开地址推断，旧包内的 `.next/standalone` 也不会自动跟着变，必须重新构建并部署新版包后才会生效。
8. 如果“发起登录”已经跳到了正确的公网 `redirect_uri`，但登录成功后账号页仍提示“当前回跳地址是 localhost/127.0.0.1”，说明回调请求阶段的反代头仍不完整。当前新版已经在 `start` 阶段把推导出的公网 origin 写入短期 HttpOnly Cookie，`callback` 会优先复用该值，因此这类问题一般只会出现在旧部署包或被旧进程环境污染的情况下；重新部署新版包后再测一次即可确认。

### 端口无法监听

如果启动时报：

```text
listen EACCES: permission denied 127.0.0.1:3300
```

优先检查端口占用：

```powershell
Get-NetTCPConnection -LocalPort 3300 -ErrorAction SilentlyContinue
netstat -ano | findstr :3300
```

如果没有普通监听进程，再检查 Windows 排除端口段：

```powershell
netsh interface ipv4 show excludedportrange protocol=tcp
```

如果 `3300` 落在排除范围内，直接换一个内部端口，例如：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\start-yct-web.ps1 -Port 3400 -HostName 127.0.0.1 -NodePath "C:\node-v22\node.exe"
```

然后把宝塔反向代理目标同步改为：

```text
http://127.0.0.1:3400
```

## 发版时的 QQ 私聊运维提醒

如果机器人和网页在同一台 Windows 服务器上，可以在雨城通发版开始/结束时私聊通知机器人管理员。
这是可选步骤，不影响网页部署本身；通知失败只记日志，不要让部署中止。

前提：

- 机器人目录 `C:\wwwroot\qq-bot\notify-ops.ps1` 存在（P0 之后的新机器人部署包会自带）；
- 机器人 `.env` 已配置 `QQ_BOT_OPS_TOKEN` 和 `QQ_BOT_EVENT_PORT`（默认示例 `8765`），事件桥已启动；
- 接收人先私聊机器人发一条消息（或先加好友），让 `state/ops-recipients.json` 记录到。

雨城通发版命令（在机器人目录执行）：

```powershell
cd C:\wwwroot\qq-bot

# 1. 开始：先发开始通知，再停网页进程
.\notify-ops.ps1 -System yct -Phase start `
  -UpdateId ops-yct-20261123-2000 `
  -Version 2.27.0 -ExpectedMinutes 10 `
  -Summary "车站资料和在线玩家名单"

# 2. 按本文前面的流程停止 Web 和位置采集器、替换部署目录、启动 Web

# 3. 健康检查通过（/api/health 的 buildId 已是新版本）后发完成
.\notify-ops.ps1 -System yct -Phase end `
  -UpdateId ops-yct-20261123-2000 -Version 2.27.0

# 4. 失败并已回滚时
.\notify-ops.ps1 -System yct -Phase rolled_back `
  -UpdateId ops-yct-20261123-2000 -Version 2.26.0 `
  -Reason "部署后健康检查未通过"
```

机器人自己的更新也必须手动发：

```powershell
# 停机器人之前发开始
.\notify-ops.ps1 -System qqbot -Phase start -UpdateId ops-bot-20261123-2200 `
  -Version 2.27.0 -ExpectedMinutes 3

# 覆盖 src/data/脚本、保留 .env 和 state、--check 通过、启动后再发完成
.\notify-ops.ps1 -System qqbot -Phase end -UpdateId ops-bot-20261123-2200 -Version 2.27.0
```

如果新版本机器人起不来，旧版本回滚启动后发 `rolled_back`；两个版本都起不来时无法自动发完成，
需要人工私聊说明，或等 P1 的独立发信器。

临东通是独立服务器，P0 先在机器人所在服务器手动执行：

```powershell
.\notify-ops.ps1 -System ldpass -Phase start -UpdateId ops-ldpass-20261123-2100 `
  -Version <临东通版本> -ExpectedMinutes 15
# 临东通更新并健康检查通过后
.\notify-ops.ps1 -System ldpass -Phase end -UpdateId ops-ldpass-20261123-2100 `
  -Version <临东通版本>
```

`notify-ops.ps1` 默认请求 `http://127.0.0.1:8765/ops`；事件桥端口不同时加
`-Url http://127.0.0.1:<端口>/ops`。token 建议放 `-TokenFile` 或进程环境变量，不要写进命令历史。
不希望通知失败影响部署脚本时给每条命令加 `-BestEffort`。
如果私聊主动消息被 QQ 拒绝（`40034105`），通知会保留为 pending，管理员私聊机器人发送 `/运维` 可补发。
完整字段、幂等和排障说明见部署包根目录的 `QQ_BOT_OPS_REMINDER.md`。

## 管理员后台动态的 QQ 私聊提醒

**默认关闭。** 接收人为私聊或添加过机器人的好友，不校验后台权限。若公众能加好友或私聊，请保持两端提醒令牌为空。仅限受控实例，启用前核对 state/ops-recipients.json。使用独立的至少 16 位随机令牌，事件桥只绑定回环地址。单 Web 进程运行，定时执行包内 run-yct-internal-tasks.ps1 并配置 YCT_INTERNAL_TASK_TOKEN。

启用后，网页端新增待审核项（内容、内容素材、服务入口、交通数据、线路、班次、POI、物料）时，
会自动调用机器人事件桥的 `POST /admin-activity`，向已登记好友发送私聊；
发送失败会保留在机器人 pending，私聊机器人发送 `/运维` 可补发。它与上面的运维提醒共用接收人，
但使用独立 token：

- 机器人 `.env`：配置 `QQ_BOT_ADMIN_ACTIVITY_TOKEN`，并确保 `QQ_BOT_EVENT_PORT` 非 0；
- 网页 `.env`：配置 `YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN`（与机器人同值）；
  事件桥端口不是 `8765` 时再改 `YCT_QQ_BOT_ADMIN_ACTIVITY_URL`；
- 接收人先私聊机器人发一条消息，确保 `state/ops-recipients.json` 记录到；
- 重启机器人和网页后，`GET http://127.0.0.1:8765/health` 应返回 `adminActivity: true`。

网页端会在机器人暂时不可用时把动态留在 `.yct-data/admin-activity-notifications.json`，
由统一内部任务继续重试；提醒失败不会影响投稿或编辑请求。完整事件清单、请求格式和验证命令见
[QQ 机器人管理后台动态提醒](./QQ_BOT_ADMIN_ACTIVITY.md)。

## Node.js 版本

当前仓库根 `package.json` 要求：

```text
node >=22.5.0
```

项目使用 Next.js 16，并依赖 Node 22.5+ 的 `node:sqlite`。Node 22.5–22.12 需要 `--experimental-sqlite` 标志，建议使用 22.13+ 或 24 LTS。云服务器当前如果仍是 Node.js 18/20，需要先升级；否则即使上传 standalone 包，也可能在分析接口等运行路径失败。

如果宝塔面板的 Node 版本列表最高只有 18.6.0，可以不使用宝塔内置 Node，改用便携版 Node：

1. 在服务器下载 Windows x64 的 Node.js 22 LTS zip。
2. 解压到例如 `C:\node-v22`。
3. 用 `C:\node-v22\node.exe -v` 确认版本。
4. 启动时给 `start-yct-web.ps1` 传入 `-NodePath "C:\node-v22\node.exe"`。

这种方式不需要在云服务器上重新安装依赖或执行构建，只替换运行时使用的 Node 可执行文件。

如果使用宝塔 Node 项目管理器，且它不能选择自定义 `node.exe`，可以改用宝塔的进程守护/计划任务或 Windows 服务工具运行上述 PowerShell 启动命令，反向代理仍然指向 `127.0.0.1:3300`。

## 不建议的做法

不建议在 2 核 4G 的云服务器上新开 Codex 拉仓库再构建，原因是：

- Next.js 生产构建会同时占用 CPU、内存和 `.next/cache` 磁盘空间。
- Codex 自身也会占用一部分内存。
- 云服务器当前剩余磁盘较少，构建缓存和 `node_modules` 容易把空间吃满。

更稳妥的做法是：本地或 CI 构建 zip，服务器只负责解压、保留运行时数据、重启 Node 进程。

## 需要持久化但不进部署包的内容

以下内容应该保存在服务器持久目录或后续数据库/对象存储中，不随每次部署覆盖：

- 部署根目录下的 `.env`、`.env.production`、`.env.local` 等真实环境变量文件。
- `.yct-data` 本地运行时仓储，其中包含 POI 投稿图片目录 `.yct-data/poi-submission-images` 和 RMP 线网草稿；后者默认使用 `.yct-data/material-transit-network-project-store.json`。
- `runtime-assets` 运行时静态资源目录；当前 POI 分类图标默认写入 `runtime-assets/poi-icons`，后续内容素材、旧资源和其他上传文件也会逐步迁入同类目录。
- 后台上传素材目录 `apps/web/public/content-assets`。
- 日志、备份和导入中间文件。

## 后续改进

- 增加正式生产启动/停止脚本，和当前 `web:dev:*` 脚本区分。
- 将 `.yct-data` 替换为数据库与 Transactional Outbox。
- 将 RMP 线网草稿迁移到共享持久化存储，并补充乐观锁、用户配额、过期清理和多实例一致性。
- 将后台上传素材迁移到对象存储或共享静态资源目录。当前部署脚本已经会保留与 `start-yct-web.ps1`、`deploy-yct-web.ps1` 平级的 `runtime-assets` 目录，POI 分类图标默认写入 `runtime-assets\poi-icons`；下一阶段再把内容素材、旧资源和后续可能的 `legacy-assets` 逐步迁到同类运行时静态资源目录，并由应用通过配置生成公开 URL。这样替换 standalone 包时不需要反复把上传素材塞回 `apps\web\public` 内部目录，也更适合多版本并行解压和切换。
- 增加 GitHub Actions 构建 artifact，避免本机手动打包。
