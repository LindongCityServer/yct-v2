# [perf] 在生产 Nginx 启用 HTTP/2（客户端侧 ALPN），HTTP/1.1 保留回退

- 仓库：`yct-v2`
- 严重级别：**高**（非功能阻断；影响全站资源加载并发与 CSS 拆分的前置条件）
- 改动层：**部署层（宝塔 Nginx vhost）**，仓库内无 `listen`/`http2` 指令，仅可选增强验收脚本
- 状态：草稿（未建分支、未改代码、未提交 issue）

---

## 1. 现状与实测证据

| 事实 | 证据位置 |
| --- | --- |
| 线上浏览器协商结果仍是 HTTP/1.1 | 本次性能实测输入（运行时数据，仓库不可复核，需按第 5 节命令在生产复测确认） |
| 反代到 Node 的三处 location 都写死 `proxy_http_version 1.1;` | [yct-root-locations.conf](file:///workspace/yct-v2-ncf4b0x0/deploy/nginx/yct-root-locations.conf#L5)、[:25](file:///workspace/yct-v2-ncf4b0x0/deploy/nginx/yct-root-locations.conf#L25)、[:56](file:///workspace/yct-v2-ncf4b0x0/deploy/nginx/yct-root-locations.conf#L56) |
| 该片段被 include 进「既有 server 块」，自身不含 `server`/`listen`/`ssl` | [yct-root-locations.conf](file:///workspace/yct-v2-ncf4b0x0/deploy/nginx/yct-root-locations.conf#L1) |
| 全仓无 `http2` / `listen 443` / `ssl_certificate` 字样 | `grep -rni "http2\|listen 443\|ssl_certificate"` 在非 `.git` 文件内 0 命中 |
| TLS 与 vhost 本体由宝塔维护 | [prepare-yct-root-migration.ps1](file:///workspace/yct-v2-ncf4b0x0/scripts/prepare-yct-root-migration.ps1#L244-L245)：`C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf`、`C:\BtSoft\nginx\conf\proxy\yct.shangxiaoguan.top` |
| 上游是单实例 Next standalone，监听 `127.0.0.1:3300` | [SERVER_PRODUCTION_CONFIG_RUNBOOK.md](file:///workspace/yct-v2-ncf4b0x0/docs/SERVER_PRODUCTION_CONFIG_RUNBOOK.md#L38)、[conf:4](file:///workspace/yct-v2-ncf4b0x0/deploy/nginx/yct-root-locations.conf#L4)、[:55](file:///workspace/yct-v2-ncf4b0x0/deploy/nginx/yct-root-locations.conf#L55) |
| HTML 与 `/_next/*` 静态资源全部经 Node 返回（仅 `/content-assets/` 走 nginx alias） | [conf:50-52](file:///workspace/yct-v2-ncf4b0x0/deploy/nginx/yct-root-locations.conf#L50-L52) `try_files … @yct_root_app`；[:14-20](file:///workspace/yct-v2-ncf4b0x0/deploy/nginx/yct-root-locations.conf#L14-L20) |
| 站点以公网 HTTPS 提供，反向代理已确认存在 | [SERVER_PRODUCTION_CONFIG_RUNBOOK.md](file:///workspace/yct-v2-ncf4b0x0/docs/SERVER_PRODUCTION_CONFIG_RUNBOOK.md#L4-L5)、[:233](file:///workspace/yct-v2-ncf4b0x0/docs/SERVER_PRODUCTION_CONFIG_RUNBOOK.md#L233) |
| 应用有 198 个 API Route，其中一个是 SSE 流式 | `find apps/web/app/api -name route.ts | wc -l` = 198；[chat/route.ts:99](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/api/assistant/chat/route.ts#L99) `text/event-stream`，`ReadableStream` 在 [:370](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/api/assistant/chat/route.ts#L370)、[:762](file:///workspace/yct-v2-ncf4b0x0/apps/web/app/api/assistant/chat/route.ts#L762) |
| 现有一份部署验收脚本，用 `curl.exe -D -` 取原始响应头 | [check-web-deployment-smoke.ps1](file:///workspace/yct-v2-ncf4b0x0/scripts/check-web-deployment-smoke.ps1#L48)，但**未断言协议版本**（该文件 grep `HTTP/`、`http_version`、`Protocol` 均 0 命中） |
| 内置页面级全局 CSS 为单一 ~806KB 阻塞样式表 | 见同批草稿 `global-css-route-splitting.md` 第 1 节 |

> 口径说明：`proxy_http_version 1.1` 只决定 **nginx → Node** 的协议，与浏览器协商 h2 无关，**不是本次根因，也不应改成 1.0**。

## 2. 根因（文件/函数）

1. **缺失客户端侧 h2 指令**（唯一直接根因）：`listen 443 ssl` 没有携带 `http2`。该行位于宝塔 vhost `C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf`，仓库的 `deploy/nginx/yct-root-locations.conf` 只是被 include 的 location 片段（见该文件第 1 行注释），因此**无法在仓库内修复**。
2. **静态资源不经 nginx 直出**：`location /` 先 `try_files`，未命中的 `/_next/static/*` 也落到 `@yct_root_app`（conf:50-57）。h1 下浏览器每域 6 条连接，`806KB` 样式表 + 首屏十几个 `_next` 资源 + 首屏 API 请求共享这 6 条连接，产生队头阻塞。
3. **上游未配 keepalive**：三处 `proxy_pass` 直连 IP，没有 `upstream` 块与 `proxy_set_header Connection ""`。开着 h2 时客户端并发被多路复用到单连接，但 nginx→Node 侧仍可能逐请求建连，收益被抵消，高并发下还有本地端口耗尽风险。
4. **SSE 路由与代理缓冲的耦合**：`/api/assistant/chat` 用 `ReadableStream` 输出事件流（route.ts:99/370/762）。当前 h1 下浏览器对同一域名的并发连接数天然限制了流式接口的挤占；切到 h2 后多路复用会把「同域所有请求塞进一条 TCP」，若 nginx 对这条 location 开启缓冲，会出现「攒完整段再吐」，表现为助手回答卡住数秒才一次性出现。

## 3. 具体改动范围

| 类别 | 路径 | 改什么 | 是否仓库内 |
| --- | --- | --- | --- |
| A. 主改动 | `C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf` | `listen 443 ssl;` → nginx ≥1.25.1 用 `listen 443 ssl;` + `http2 on;`；<1.25.1 用 `listen 443 ssl http2;` | 否（部署） |
| B. 上游连接复用 | 同上 vhost 或 `proxy\yct.shangxiaoguan.top\*.conf`（与仓库 `deploy/nginx/yct-root-locations.conf` 对应） | 新增 `upstream yct_root { server 127.0.0.1:3300; keepalive 32; }`，三处 `proxy_pass http://yct_root;`，并加 `proxy_set_header Connection "";` | 否（部署），但线上片段应与仓库片段保持一致，建议同步回仓库 |
| C. SSE 保真 | 同上 | 为 `/api/assistant/chat` 单列 location，加 `proxy_buffering off; proxy_read_timeout 300s; proxy_cache off;` | 否（部署） |
| D. 验收增强（可选，独立 PR） | `scripts/check-web-deployment-smoke.ps1` | 复用现有 `curl.exe -D -`（:48）解析状态行，断言 `HTTP/2`，失败即 throw | 是（仓库） |
| E. 观测 | nginx `log_format` 增加 `$server_protocol` | 用于灰度期统计 h2 占比 | 否（部署） |

**明确不做**：不改 `proxy_http_version 1.1`；不改 Next `output: 'standalone'`；不动证书与 DNS；不引入 CDN。

## 4. 前置条件

1. `nginx -V` 输出含 `--with-http_v2_module`（宝塔默认包含）。
2. 确认 nginx 版本以决定写法：≥1.25.1 用 `http2 on;`（`listen ... http2` 已废弃）；<1.25.1 用 `listen 443 ssl http2;`。
3. 443 与证书已由宝塔接管且 `nginx -t` 通过；h2 只在 TLS 上被浏览器采用，纯 80 端口无收益。
4. 若启用 B 阶段 keepalive，需同步确认 `worker_connections` 与 `keepalive_timeout`；宝塔默认值即可，但要在变更记录里写明。
5. 变更前按运行手册硬性规则 6「一次只做一个可回滚变更」（[SERVER_PRODUCTION_CONFIG_RUNBOOK.md:22-23](file:///workspace/yct-v2-ncf4b0x0/docs/SERVER_PRODUCTION_CONFIG_RUNBOOK.md#L22-L23)）执行：本次只动协议，不动代码、不动 Node 进程、不动数据目录。
6. 备份沿用仓库既有约定：[prepare-yct-root-migration.ps1](file:///workspace/yct-v2-ncf4b0x0/scripts/prepare-yct-root-migration.ps1#L243-L251) 的 `nginx` 备份目录结构（vhost 单文件 + proxy 目录递归）。

## 5. 实施步骤

**Stage 1（A：开 h2，最小改动，可 1 分钟回滚）**

1. 备份 vhost：
   ```powershell
   $ts = Get-Date -Format 'yyyyMMdd-HHmmss'
   $bk = "C:\wwwroot\yct-v2\.backup\nginx-$ts"
   New-Item -ItemType Directory -Force $bk | Out-Null
   Copy-Item 'C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf' $bk -Force
   Copy-Item 'C:\BtSoft\nginx\conf\proxy\yct.shangxiaoguan.top' $bk -Recurse -Force
   ```
2. 只改 `listen` 行（保留原行注释掉，便于秒级回滚）。
3. `nginx -t` → `nginx -s reload`（不要 `restart`，避免影响其他站点）。
4. 立即执行第 6 节验收命令 1–3；不通过就执行第 8 节回滚。

**Stage 2（C：SSE 保真，同一天窗口内）**

5. 加 `/api/assistant/chat` 的 `proxy_buffering off;`，`nginx -t` + `reload`。
6. 验收命令 6（SSE 逐块到达）。

**Stage 3（B：上游 keepalive，观察 24h 后）**

7. 加 `upstream yct_root` + `Connection ""`，同步把 `deploy/nginx/yct-root-locations.conf` 的 `proxy_pass` 目标改为 `http://yct_root`（此步会动仓库文件，需单独 PR）。
8. 验收命令 4（h2 占比）+ 观测上游 CPU 与 `TIME_WAIT` 计数。

**Stage 4（D：把断言写进仓库，独立 PR）**

9. 在 `check-web-deployment-smoke.ps1` 增加协议断言，复用 :48 的原始头读取；`-Json` 输出新增 `httpVersion` 字段。

## 6. 量化验收指标

| # | 指标 | 命令 | 通过标准 |
| --- | --- | --- | --- |
| 1 | 首页协议 | `curl -sI --http2 https://yct.shangxiaoguan.top/ \| head -1` | `HTTP/2 200` |
| 2 | 协议版本号 | `curl -s -o /dev/null -w '%{http_version}\n' https://yct.shangxiaoguan.top/` | `2` |
| 3 | ALPN 协商 | `openssl s_client -alpn h2 -connect yct.shangxiaoguan.top:443 </dev/null 2>/dev/null \| grep 'ALPN protocol'` | `ALPN protocol: h2` |
| 4 | h2 覆盖率（灰度 24h） | 按 `$server_protocol` 统计访问日志 | `HTTP/2.0` ≥ 95%（爬虫与旧客户端除外） |
| 5 | 回退可用性 | `curl -sI --http1.1 https://yct.shangxiaoguan.top/` | 仍返回 `HTTP/1.1 200`（未误关 h1） |
| 6 | SSE 不被缓冲 | `curl -N -s -H 'Content-Type: application/json' -d '{...}' https://yct.shangxiaoguan.top/api/assistant/chat \| ts` | 首字节 ≤ 现状 + 50ms，且事件按秒级分批到达（非整段一次性） |
| 7 | 首屏资源加载 | DevTools Network：首页 Protocol 列全部为 `h2`，无 `http/1.1` 混用 | 0 个 h1 资源 |
| 8 | 关键页面性能 | 同一网络、同机、3 次取中位数：`/`、`/map`、`/admin` 的 LCP 与 `Load` | LCP 不劣化；`Load` 事件时间下降或持平（h2 只减并发等待，不应变慢） |
| 9 | 反向代理正确性 | 现有 smoke 脚本 `check-web-deployment-smoke.ps1` 全绿 | 全部断言通过（CORS、缓存头、`X-Robots-Tag`、health） |

## 7. 风险与回滚

| 风险 | 级别 | 触发信号 | 缓解 | 回滚 |
| --- | --- | --- | --- | --- |
| vhost 语法/证书错误导致整站 502/不可达 | **阻断** | `nginx -t` 失败，或 reload 后全站 5xx | 改前备份、先 `nginx -t`、只 reload 不 restart | 恢复备份 vhost → `nginx -t` → `reload`，< 1 分钟 |
| SSE 被缓冲，助手回答「卡住再一次性吐出」 | **高** | 验收 #6 失败 | Stage 2 显式 `proxy_buffering off` | 单独回退该 location 块 |
| h2 打开后上游连接耗尽（未配 keepalive） | 高 | Node 日志 `EMFILE`/`EADDRNOTAVAIL`，`netstat` 大量 `TIME_WAIT` | Stage 3 补 upstream keepalive；必要时 `keepalive_requests` 下调 | 关掉 h2 即回到 h1 的 6 连接行为 |
| 宝塔面板「保存」重写 vhost，改动被覆盖 | 高 | 配置回退到无 `http2` | 在面板 SSL 设置里勾选 HTTP/2，而不是手改文件；或把变更记入运维台账并在面板更新后复核 | 重新应用片段 |
| 部分旧客户端/中间设备不支持 h2 | 低 | 少量 4xx/握手失败 | h1 并存，ALPN 自动降级 | 无需回滚 |
| 静态资源仍经 Node，h2 收益被上游吞吐限制 | 中 | h2 已生效但 LCP 无改善 | 后续单独 issue：把 `/_next/static/*` 交给 nginx 直出并设 immutable 缓存 | 与本 issue 解耦，可独立回退 |

**总回滚路径**：恢复 `nginx-<ts>` 备份的 vhost 与 proxy 目录 → `nginx -t` → `nginx -s reload` → 复跑验收 #5，确认回到 `HTTP/1.1 200`。全程不改代码、不改 Node 进程、不触碰 `.yct-data`，因此无数据面风险。

## 8. 依赖与顺序

- **先行项（本 issue 自身无依赖）**：只需服务器访问权与证书现状确认。
- **必须早于**：`global-css-route-splitting.md`。CSS 拆分后单页 CSS 请求数由 1 增至 2–3，h1 的 6 连接上限与队头阻塞会吃掉拆分收益，甚至更慢。
- **可与**「`/_next/static` 交给 nginx 直出」并行，但不要同一个变更窗口。
- **顺序建议**：本 issue Stage 1+2 → 观察 24h → Stage 3 → 再启动 CSS 拆分 S1。Stage 4（仓库脚本断言）可随时插入。

## 9. 工作量估算

| 阶段 | 内容 | 人力 |
| --- | --- | --- |
| Stage 1 | 备份 + 改 listen + `nginx -t`/reload + 验收 1–3 | 0.5 人日 |
| Stage 2 | SSE location + 验收 6 | 0.25 人日 |
| Stage 3 | upstream keepalive + 同步仓库 nginx 片段（含 PR 评审） | 0.5–1 人日 |
| Stage 4 | smoke 脚本加协议断言 + PR | 0.5 人日 |
| 观测 | 24h 日志统计与结论归档 | 0.25 人日 |
| **合计** | | **2–2.5 人日**（跨 2 个变更窗口） |

> 前置提醒：仓库当前无 `node_modules`，本 issue 不涉及构建；若执行 Stage 3 的仓库片段同步，按仓库约定 Node ≥22.5、pnpm 11.7.0 运行 `pnpm typecheck` 与现有检查脚本。
