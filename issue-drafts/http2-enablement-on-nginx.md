# [perf] 在生产 Nginx 启用 HTTP/2（客户端侧 ALPN），HTTP/1.1 保留回退

- 仓库：`yct-v2`
- 编号：**07**
- 严重级别：**高**（非功能阻断；影响全站资源加载并发，是 CSS 拆分的前置条件）
- 改动层：**部署层（宝塔 Nginx vhost）**，仓库内无 `listen` / `http2` 指令，仅可选增强验收脚本
- 关联稿件：**01**（`apps/web/proxy.ts` 缓存判定 + nginx gzip/brotli）
- 状态：草稿 v2（已按质量与发布评审补充证书续期风险与可执行 SSE 验收；未建分支、未改代码、未提交 issue）

---

## 1. 现状与实测证据

| 事实 | 证据位置（仓库相对路径） |
| --- | --- |
| 线上浏览器协商结果仍是 HTTP/1.1 | 本次性能实测输入（运行时数据，仓库不可复核，需按第 6 节命令在生产复测确认） |
| 反代到 Node 的三处 location 都写死 `proxy_http_version 1.1;` | `deploy/nginx/yct-root-locations.conf:5`、`:25`、`:56` |
| 该片段被 include 进「既有 server 块」，自身不含 `server` / `listen` / `ssl` | `deploy/nginx/yct-root-locations.conf:1`（首行注释） |
| 全仓无 `http2` / `listen 443` / `ssl_certificate` 字样 | 对非 `.git` 文件 grep，0 命中 |
| TLS 与 vhost 本体由宝塔维护 | `scripts/prepare-yct-root-migration.ps1:244-245`：`C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf`、`C:\BtSoft\nginx\conf\proxy\yct.shangxiaoguan.top` |
| 上游是单实例 Next standalone，监听 `127.0.0.1:3300` | `docs/SERVER_PRODUCTION_CONFIG_RUNBOOK.md:38`、`deploy/nginx/yct-root-locations.conf:4`、`:55` |
| HTML 与 `/_next/*` 静态资源全部经 Node 返回（仅 `/content-assets/` 走 nginx alias） | `deploy/nginx/yct-root-locations.conf:50-52`（`try_files … @yct_root_app`）、`:14-20` |
| 站点以公网 HTTPS 提供 | `docs/SERVER_PRODUCTION_CONFIG_RUNBOOK.md:4-5`、`:233` |
| 应用有 198 个 API Route，其中一个是 SSE 流式 | `find apps/web/app/api -name route.ts \| wc -l` = 198；`apps/web/app/api/assistant/chat/route.ts:99`（`text/event-stream`），`ReadableStream` 在 `:370`、`:762` |
| 该 SSE 路由**已在应用层**声明 `X-Accel-Buffering: no` 与 `no-transform` | `apps/web/app/api/assistant/chat/route.ts:98-103`（`assistantSseHeaders`），引用处 `:747`、`:785` |
| 现有一份部署验收脚本，用 `curl.exe -D -` 取原始响应头 | `scripts/check-web-deployment-smoke.ps1:48`，但**未断言协议版本**（该文件 grep `HTTP/`、`http_version`、`Protocol` 均 0 命中） |
| 首屏有一个约 806 KB（未 gzip）/ 181,579 B（gzip）的阻塞样式表 | 见 `global-css-route-splitting.md` 第 1 节 |

> 口径说明：`proxy_http_version 1.1` 只决定 **nginx → Node** 的协议，与浏览器协商 h2 无关，**不是本次根因，也不应改成 1.0**。

## 2. 根因（文件/函数）

1. **缺失客户端侧 h2 指令**（唯一直接根因）：`listen 443 ssl` 没有携带 `http2`。该行位于宝塔 vhost `C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf`，仓库的 `deploy/nginx/yct-root-locations.conf` 只是被 include 的 location 片段（见该文件第 1 行注释），因此**无法在仓库内修复**。
2. **静态资源不经 nginx 直出**：`location /` 先 `try_files`，未命中的 `/_next/static/*` 也落到 `@yct_root_app`（`deploy/nginx/yct-root-locations.conf:50-57`）。h1 下浏览器每域 6 条连接，806 KB 样式表 + 首屏十几个 `_next` 资源 + 首屏 API 请求共享这 6 条连接，产生队头阻塞。
3. **上游未配 keepalive**：三处 `proxy_pass` 直连 IP，没有 `upstream` 块与 `proxy_set_header Connection ""`。开 h2 后客户端并发被多路复用到单连接，但 nginx→Node 仍可能逐请求建连，收益被抵消，高并发下还有本地端口耗尽风险。
4. **SSE 路由与代理缓冲的耦合**：`/api/assistant/chat` 用 `ReadableStream` 输出事件流，应用侧已设 `X-Accel-Buffering: no`（`route.ts:101`），但该响应头只有在 nginx **未配置** `proxy_ignore_headers X-Accel-Buffering` 时才生效。这是 h2 上线的必检项，不能假定「应用设了就一定流式」。

## 3. 具体改动范围

| 类别 | 路径 | 改什么 | 是否仓库内 |
| --- | --- | --- | --- |
| A. 主改动 | `C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf` | `listen 443 ssl;` → nginx ≥1.25.1 用 `listen 443 ssl;` + `http2 on;`；<1.25.1 用 `listen 443 ssl http2;` | 否（部署） |
| B. 上游连接复用 | 同上 vhost 或 `proxy\yct.shangxiaoguan.top\*.conf`（对应仓库 `deploy/nginx/yct-root-locations.conf`） | 新增 `upstream yct_root { server 127.0.0.1:3300; keepalive 32; }`，三处 `proxy_pass http://yct_root;`，并加 `proxy_set_header Connection "";` | 否（部署）；线上片段应与仓库片段保持一致，建议同步回仓库 |
| C. SSE 保真 | 同上 | 为 `/api/assistant/chat` 单列 location：`proxy_buffering off; proxy_read_timeout 300s;`，并确认该 location **没有**配置 `proxy_ignore_headers X-Accel-Buffering`（忽略该头会让应用下发的 `no` 失效） | 否（部署） |
| D. 验收增强（可选，独立 PR） | `scripts/check-web-deployment-smoke.ps1` | 复用 `:48` 的原始头读取，解析状态行并断言 `HTTP/2`，失败即 throw | 是（仓库） |
| E. 观测 | nginx `log_format` 增加 `$server_protocol` | 灰度期统计 h2 占比 | 否（部署） |

**明确不做**：不改 `proxy_http_version 1.1`；不改 `output: 'standalone'`；不动证书与 DNS；不引入 CDN。

## 4. 前置条件

1. `nginx -V` 输出含 `--with-http_v2_module`（宝塔默认包含）。
2. 确认 nginx 版本以决定写法：≥1.25.1 用 `http2 on;`（`listen ... http2` 已废弃）；<1.25.1 用 `listen 443 ssl http2;`。
3. 443 与证书已由宝塔接管且 `nginx -t` 通过；h2 只在 TLS 上被浏览器采用，纯 80 端口无收益。
4. 若启用 B 阶段 keepalive，需同步确认 `worker_connections` 与 `keepalive_timeout`，并在变更记录写明取值。
5. 变更前按运行手册硬性规则 6「一次只做一个可回滚变更」（`docs/SERVER_PRODUCTION_CONFIG_RUNBOOK.md:22-23`）执行：本次只动协议，不动代码、不动 Node 进程、不动数据目录。
6. 备份沿用仓库既有约定：`scripts/prepare-yct-root-migration.ps1:243-251` 的 `nginx` 备份目录结构（vhost 单文件 + proxy 目录递归）。
7. **明确证书续期责任**：确认续期方式（宝塔面板 Let's Encrypt 自动续期 / 手动上传），并确认续期是否会重写 vhost 文件（见第 8 节风险 3）。

## 5. 实施步骤

**Stage 1（A：开 h2，最小改动，1 分钟内可回滚）**

1. 备份 vhost：
   ```powershell
   $ts = Get-Date -Format 'yyyyMMdd-HHmmss'
   $bk = "C:\wwwroot\yct-v2\.backup\nginx-$ts"
   New-Item -ItemType Directory -Force $bk | Out-Null
   Copy-Item 'C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf' $bk -Force
   Copy-Item 'C:\BtSoft\nginx\conf\proxy\yct.shangxiaoguan.top' $bk -Recurse -Force
   ```
2. 只改 `listen` 行（原行注释保留，便于秒级回滚）。优先使用宝塔「网站 → 设置 → SSL → HTTP/2」开关，避免手改被面板模板覆盖。
3. `nginx -t` → `nginx -s reload`（不要 `restart`，避免影响同机其他站点）。
4. 立即执行第 6 节验收 1–3；不通过就执行第 9 节回滚。

**Stage 2（C：SSE 保真，同一天窗口内）**

5. 确认该 location 未配置 `proxy_ignore_headers X-Accel-Buffering`（有则移除），并加 `proxy_buffering off;` 兜底；应用侧 `X-Accel-Buffering: no` 见 `apps/web/app/api/assistant/chat/route.ts:101`。
6. 执行验收 6（可执行 SSE 命令），确认逐块到达而非整段一次性返回。

**Stage 3（B：上游 keepalive，观察 24h 后）**

7. 加 `upstream yct_root` + `Connection ""`，同步把 `deploy/nginx/yct-root-locations.conf` 的 `proxy_pass` 目标改为 `http://yct_root`（此步会动仓库文件，单独 PR）。
8. 执行验收 4（h2 占比）+ 观测上游 CPU 与 `TIME_WAIT` 计数。

**Stage 4（D：把断言写进仓库，独立 PR）**

9. 在 `scripts/check-web-deployment-smoke.ps1` 增加协议断言，复用 `:48` 的原始头读取；`-Json` 输出新增 `httpVersion` 字段。

**Stage 5（续期后复核，长期）**

10. 按第 8 节风险 3 的巡检方案，在每次证书续期后 24h 内复跑验收 1–3，并记录到运维台账。

## 6. 量化验收指标

| # | 指标 | 命令 | 通过标准 |
| --- | --- | --- | --- |
| 1 | 首页协议 | `curl -sI --http2 https://yct.shangxiaoguan.top/ \| head -1` | `HTTP/2 200` |
| 2 | 协议版本号 | `curl -s -o /dev/null -w '%{http_version}\n' https://yct.shangxiaoguan.top/` | `2` |
| 3 | ALPN 协商 | `openssl s_client -alpn h2 -connect yct.shangxiaoguan.top:443 </dev/null 2>/dev/null \| grep 'ALPN protocol'` | `ALPN protocol: h2` |
| 4 | h2 覆盖率（灰度 24h） | 按 `$server_protocol` 统计访问日志 | `HTTP/2.0` ≥ 95%（爬虫与旧客户端除外） |
| 5 | 回退可用性 | `curl -sI --http1.1 https://yct.shangxiaoguan.top/` | 仍返回 `HTTP/1.1 200`（未误关 h1） |
| 6 | SSE 未被缓冲（可执行，见 6.1） | 两条：`curl -D -` 查 `x-accel-buffering`；`curl -N -w` 比 `time_starttransfer` 与 `time_total`；再按 0.2s 采样文件增长 | 响应头含 `x-accel-buffering: no`；`ttfb < total`；采样期间字节数至少 2 次递增 |
| 7 | 首屏资源协议一致 | DevTools Network：首页 Protocol 列全部为 `h2` | 0 个 h1 资源 |
| 8 | 关键页面性能 | 同一网络、同机、3 次取中位数：`/`、`/map`、`/admin` 的 LCP 与 `Load` | LCP 不劣化；`Load` 时间下降或持平 |
| 9 | 反向代理正确性 | `scripts/check-web-deployment-smoke.ps1` | 全部断言通过（CORS、缓存头、`X-Robots-Tag`、health） |

### 6.1 SSE 可执行验收命令

前置：需要**已登录**的会话 Cookie，或走 BYOK（请求头 `x-yct-provider-key`）。该路由的登录门禁见 `apps/web/app/api/assistant/chat/route.ts:125`（访客 Key）与 `:169`（登录校验）；匿名且无 Key 会直接 401，测不到流式行为。

```bash
# 变量：生产域名、登录 Cookie、可选的自带模型 Key
HOST=https://yct.shangxiaoguan.top
COOKIE='yct_session=<从已登录浏览器复制>'     # 或使用 x-yct-provider-key 走 BYOK
PROVIDER_KEY='<可选，BYOK 时必填>'
BODY='{"locale":"zh-CN","messages":[{"role":"user","content":"介绍一下雨城通"}]}'
```

**第 1 步：确认响应头没有被代理改写**

```bash
curl -sS -N --http2 -D /tmp/sse.headers -o /dev/null \
  -H 'Content-Type: application/json' \
  -H "Cookie: $COOKIE" \
  ${PROVIDER_KEY:+-H "x-yct-provider-key: $PROVIDER_KEY"} \
  -d "$BODY" \
  "$HOST/api/assistant/chat"

grep -i -E '^HTTP/|content-type|x-accel-buffering|cache-control' /tmp/sse.headers
# 通过条件：HTTP/2 200；content-type: text/event-stream；x-accel-buffering: no
```

**第 2 步：判定是否被整段缓冲（TTFB 与总时长对比）**

```bash
curl -sS -N --http2 -o /tmp/assistant.sse \
  -H 'Content-Type: application/json' \
  -H "Cookie: $COOKIE" \
  ${PROVIDER_KEY:+-H "x-yct-provider-key: $PROVIDER_KEY"} \
  -d "$BODY" \
  -w 'http_version=%{http_version} ttfb=%{time_starttransfer} total=%{time_total}\n' \
  "$HOST/api/assistant/chat"
# 通过条件：http_version=2；ttfb 明显小于 total（例如 ttfb < total * 0.8），
#          若 ttfb ≈ total，说明整段被缓冲或回答一次吐完。
```

**第 3 步：判定是否逐块到达（0.2s 采样文件增长）**

```bash
: > /tmp/assistant.sse.size
for i in $(seq 1 15); do
  printf '%s %s\n' "$(date +%s.%N)" "$(stat -c %s /tmp/assistant.sse)" >> /tmp/assistant.sse.size
  sleep 0.2
done
awk 'NR>1 && $2>prev {grow++} {prev=$2} END {print "growth_events=" grow+0}' /tmp/assistant.sse.size
# 通过条件：growth_events >= 2（说明响应体在请求期间分多次到达，而不是最后一次写满）
grep -c '^data:' /tmp/assistant.sse   # 通过条件：>= 2
```

**第 4 步：h1 基线对照（可选，用于证明 h2 未使流式劣化）**

```bash
curl -sS -N --http1.1 -o /dev/null \
  -H 'Content-Type: application/json' \
  -H "Cookie: $COOKIE" \
  ${PROVIDER_KEY:+-H "x-yct-provider-key: $PROVIDER_KEY"} \
  -d "$BODY" \
  -w 'http1 ttfb=%{time_starttransfer} total=%{time_total}\n' \
  "$HOST/api/assistant/chat"
# 通过条件：h2 的 ttfb 不超过 h1 的 ttfb + 0.05s
```

> 若第 1 步拿不到 `x-accel-buffering: no`，问题在代理配置（`proxy_ignore_headers` 或 location 未透传），不是应用；`route.ts:98-103` 已固定下发该头。

## 7. 风险与回滚

| 风险 | 级别 | 触发信号 | 缓解 | 回滚 |
| --- | --- | --- | --- | --- |
| vhost 语法/证书错误导致整站 502 或不可达 | **阻断** | `nginx -t` 失败，或 reload 后全站 5xx | 改前备份、先 `nginx -t`、只 reload 不 restart | 恢复备份 vhost → `nginx -t` → `reload`，< 1 分钟 |
| SSE 被缓冲，助手回答「卡住再一次性吐出」 | **高** | 验收 6 第 1/3 步失败 | Stage 2 显式 `proxy_buffering off`；确认未忽略 `X-Accel-Buffering` | 单独回退该 location 块 |
| **证书续期重写 vhost，`http2 on;` 被静默清除** | **高** | 续期后验收 1/2 从 `HTTP/2` 掉回 `HTTP/1.1`，且无任何报错 | 优先用宝塔面板 HTTP/2 开关（面板模板会保留）；手改则把指令放在不被续期模板重写的 include 片段；续期后 24h 内复跑验收 1–3 并记台账 | 重新应用 listen/http2 行并 reload；必要时回退到续期前备份 |
| h2 打开后上游连接耗尽（未配 keepalive） | 高 | Node 日志 `EMFILE`/`EADDRNOTAVAIL`，`netstat` 大量 `TIME_WAIT` | Stage 3 补 upstream keepalive；必要时下调 `keepalive_requests` | 关掉 h2 即回到 h1 的 6 连接行为 |
| 宝塔面板「保存」重写 vhost，手改被覆盖 | 高 | 配置回到无 `http2` | 用面板开关而非手改；变更记入运维台账，面板更新后复核 | 重新应用片段 |
| 部分旧客户端/中间设备不支持 h2 | 低 | 少量握手失败 | h1 并存，ALPN 自动降级 | 无需回滚 |
| 静态资源仍经 Node，h2 收益被上游吞吐限制 | 中 | h2 已生效但 LCP 无改善 | 后续独立 issue：`/_next/static/*` 交 nginx 直出 + immutable 缓存 | 与本稿解耦，可独立回退 |

**证书续期专项说明（对应上表第 3 行）**

- 宝塔的 Let's Encrypt 续期会**按自己的模板重写** `vhost/*.conf`：手工插在 `listen` 行上的 `http2` 标记或独立 `http2 on;` 行都有被覆盖的风险，且**失败是静默的**——站点照常 200，只是退回 HTTP/1.1。
- 处置优先级：① 用面板 SSL 页的 HTTP/2 开关（由面板模板输出）；② 若必须手改，把 `http2 on;` 放进不被续期模板重写的 include 片段（与 `deploy/nginx/yct-root-locations.conf` 同级的 proxy 目录），vhost 仅保留 `include`；③ 无论哪种，都必须在续期后 24h 内复跑验收 1–3。
- 巡检建议：把 `curl -s -o /dev/null -w '%{http_version}'` 接入现有运维巡检（与 `scripts/check-web-deployment-smoke.ps1` 同源），阈值 `2`，失败告警。

**总回滚路径**：恢复 `nginx-<ts>` 备份的 vhost 与 proxy 目录 → `nginx -t` → `nginx -s reload` → 复跑验收 5，确认回到 `HTTP/1.1 200`。全程不改代码、不改 Node 进程、不触碰 `.yct-data`，无数据面风险。

## 8. 依赖与顺序

- **先行项**：只需服务器访问权与证书现状确认。
- **必须早于**：`global-css-route-splitting.md`（其第 0 节 G1 以本稿为硬前置）。CSS 拆分后单页 CSS 请求数由 1 增至 2–3，h1 的 6 连接上限与队头阻塞会吃掉拆分收益，甚至更慢。
- **与 01 的关系**：01 负责 nginx gzip/brotli 与 `apps/web/proxy.ts` 缓存判定；本稿只管协议。两者可同日不同窗口，但验收数字要分开记录（本稿看协议与 TTFB，01 看传输字节）。
- **可与**「`/_next/static` 交 nginx 直出」并行，但不要同一变更窗口。
- **顺序建议**：本稿 Stage 1+2 → 观察 24h → Stage 3 → Stage 5（续期巡检）长期化 → 再启动 CSS 拆分 S1。Stage 4（仓库脚本断言）可随时插入。

## 9. 工作量估算

| 阶段 | 内容 | 人力 |
| --- | --- | --- |
| Stage 1 | 备份 + 改 listen + `nginx -t`/reload + 验收 1–3 | 0.5 人日 |
| Stage 2 | SSE location + 验收 6（含 4 步命令） | 0.5 人日 |
| Stage 3 | upstream keepalive + 同步仓库 nginx 片段（含 PR 评审） | 0.5–1 人日 |
| Stage 4 | smoke 脚本加协议断言 + PR | 0.5 人日 |
| Stage 5 | 续期后复核方案与巡检接入 | 0.5 人日 |
| 观测 | 24h 日志统计与结论归档 | 0.25 人日 |
| **合计** | | **2.75–3.25 人日**（跨 2 个变更窗口） |

> 本稿不涉及构建；若执行 Stage 3 的仓库片段同步，按仓库约定 Node ≥22.5、pnpm 11.7.0 运行 `pnpm typecheck` 与现有检查脚本。
