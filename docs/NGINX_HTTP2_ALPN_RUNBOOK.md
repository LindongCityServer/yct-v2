# Nginx HTTP/2（客户端 ALPN）启用与验收运行手册

- 关联 issue：`yct-v2` #155「[perf] 在生产 Nginx 启用 HTTP/2（客户端侧 ALPN），HTTP/1.1 保留回退」
- 所属批次：2.34.2 性能治理
- 变更层：生产宝塔 Nginx vhost（`C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf`）
- 仓库改动：新增本文档，并在 [SERVER_PRODUCTION_CONFIG_RUNBOOK.md](./SERVER_PRODUCTION_CONFIG_RUNBOOK.md) 增加索引；不改应用代码、不改 `deploy/nginx/yct-root-locations.conf`
- 窗口关系：与 #150a（Nginx gzip + API 缓存策略）同窗口，**先 gzip、后 h2**，各自一次 reload、两份独立验收记录
- 最后核对：2026-12-18

## 0. 先看结论

1. 线上仍是 HTTP/1.1 的直接原因是 vhost 的 `listen 443 ssl` 没有携带 HTTP/2：
   - 仓库里的 [deploy/nginx/yct-root-locations.conf](../deploy/nginx/yct-root-locations.conf) 只是被 include 的 location 片段，第 1 行已注明 `This file is included inside the existing server block`，本身没有 `server` / `listen` / `ssl_certificate`。
   - 三处反代到 Node 的 `proxy_http_version 1.1;`（[第 5、25、56 行](../deploy/nginx/yct-root-locations.conf#L5)）只决定 **Nginx → Node** 的协议，与浏览器协商 h2 无关，本次不改。
2. 本次只改 vhost 的监听协议，不改证书、DNS、Node 进程、`.yct-data`、应用代码；唯一可回滚变更，符合 [SERVER_PRODUCTION_CONFIG_RUNBOOK.md 第 22–23 行](./SERVER_PRODUCTION_CONFIG_RUNBOOK.md#L22-L23) 的「一次只做一个可回滚变更」。
3. 必须保留 `Host`、`X-Forwarded-Host`、`X-Forwarded-Proto`、`X-Forwarded-Port`。YCT 的登录回跳地址由 [request-site-url.ts 第 4–30、90–107、133–160 行](../apps/web/lib/request-site-url.ts#L4-L30) 优先按这些转发头推导；丢失后 `redirect_uri` 会退回 `127.0.0.1:3300`，ldpass OAuth 回跳直接断。
   - **前提**：如果生产已设置公网 `YCT_PUBLIC_SITE_URL`，即使 `X-Forwarded-*` 全丢，`redirect_uri` 仍可能显示公网地址。此时不能只靠 `redirect_uri` 判定，必须同时要求 `Set-Cookie: yct.ldpass_state=...` 含 `Secure`，并用 `redirect_uri` 的 `https://` 协议作为辅助判据（`http://` 一律失败）。
4. **原 issue 的 SSE 验收有两处不可执行，本文已修正**：
   - `X-Accel-Buffering` 会被 Nginx 作为内部指令消费，**不会转发给客户端**。在客户端 `grep x-accel-buffering` 必然失败，不能作为「代理没有忽略该头」的证据。
   - 原第 3 步在 curl 已经结束后再采样文件大小，文件不再增长，必然得到 `growth_events=0`。采样必须与 curl **并发**执行。
5. **SSE 必须同时验收 h2 和 h1**。实验室实测（Nginx 1.26.3）：`proxy_buffering on` + `proxy_ignore_headers X-Accel-Buffering` 时，h1 客户端被整段缓冲（`ttfb ≈ total`、`growth_events=1`），h2 客户端仍按块到达。只测 h2 会漏掉 h1 回退路径的缓冲故障。
6. 证书续期是本次最高风险的「静默回退」：宝塔按模板重写 vhost 时，手写的 `http2` 指令可能被清除，站点仍返回 200，只是退回 HTTP/1.1。优先用宝塔面板的 HTTP/2 开关；nginx ≥ 1.25.1 可把 `http2 on;` 放进不被续期模板重写的 server 级 include；无论哪种，续期后 24 小时内必须复跑第 7 节验收。
7. Windows 版 nginx 是单 worker/select 模型：h2 减少连接与握手，但不提升单 worker 吞吐；验收只看协议、h1 回退与 SSE 保真，不承诺并发容量（见 3.6）。
8. 80→443 与 HSTS 是硬前提（#140）：`curl -I http://yct.shangxiaoguan.top/` 必须 301/308 到 https，HTTPS 响应必须有 HSTS；否则 HTTP 入口会让 OAuth 回跳退成 `http://`、state Cookie 丢 `Secure`，不得开 h2（见 2.6）。

> **PowerShell 块说明**：本文 PowerShell 代码块未在 PowerShell 实跑（沙箱无 `pwsh`）；已做括号配对与变量引用静态检查。首次执行前请在目标机用 `pwsh -NoProfile -Command` 或 ISE 做语法检查。

## 1. 变更边界与文件所有权

| 项目                         | 归属           | 文件/位置                                                                                                                                                       | 本次是否改动                   |
| ---------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| h2 监听                      | 本任务         | `C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf`                                                                                                         | 是（仅 `listen` / `http2` 行） |
| 续期安全的 server 级 include | 本任务         | `C:\BtSoft\nginx\conf\proxy\yct.shangxiaoguan.top\http2.conf` 或 `C:\BtSoft\nginx\conf\vhost\extension\yct.shangxiaoguan.top\http2.conf`（按 2.2 实际值二选一） | 视现场 include 结构            |
| SSE 兜底 location            | 本任务         | 同上实际 include 目录的独立 include（仅在验收失败时）                                                                                                           | 条件性                         |
| gzip / API 缓存 location     | #150a          | **只新增独立 include**（如 `deploy/nginx/yct-api-cache-locations.conf`，由现场已有 include 通配加载），不修改 `deploy/nginx/yct-root-locations.conf`            | **否，禁止改**                 |
| `proxy_http_version 1.1`     | 仓库既有       | `deploy/nginx/yct-root-locations.conf` 第 5、25、56 行                                                                                                          | **否**                         |
| 应用代码 / Node 进程 / 数据  | 其他任务       | `apps/web`、`.yct-data`                                                                                                                                         | **否**                         |
| upstream keepalive           | 后续独立 issue | 需改 `deploy/nginx/yct-root-locations.conf` 三处 `proxy_pass`；与 #150a 的独立 include 不重叠，但仍属共享片段变更                                               | **否，本次不做**               |

窗口顺序：

1. #150a 先落 gzip 与缓存策略：由 #150a **自己执行 `nginx -t && nginx -s reload` 并留档**，本任务不重复 reload；确认大 JSON 出现 `Content-Encoding: gzip`，记录基线。
2. 本任务再开 h2，只 reload 一次，立即跑第 7.1–7.5 节。
3. 同一天内跑第 7.6 节 SSE（h2 + h1）。
4. 24 小时后统计 h2 占比与首屏指标；需要 `$server_protocol` 日志字段时单独再开一个变更窗口，不与本次 reload 合并。

不要在同一个 `nginx -t` / reload 里同时改 gzip、h2、日志格式或 upstream keepalive：任何一项失败都会让回滚点失去意义。

本次明确不改：三处 `proxy_http_version 1.1`（也不改成 1.0）、`output: 'standalone'`、证书与 DNS、Node 进程、`.yct-data`、静态资源直出策略。

## 2. 前置只读核对

以下命令均在服务器上执行，不打印证书私钥或环境变量。

### 2.1 Nginx 版本与 h2 模块

```powershell
# 以现场实际路径为准，宝塔通常是 C:\BtSoft\nginx\nginx.exe
$nginx = 'C:\BtSoft\nginx\nginx.exe'
& $nginx -v
& $nginx -V 2>&1 | Select-String -Pattern 'nginx version|http_v2_module|http_ssl_module|prefix'
```

通过条件：

- `-V` 输出包含 `--with-http_v2_module`（宝塔默认包含）。
- 记录版本号，决定写法：
  - **≥ 1.25.1**：用 `http2 on;`；`listen ... http2` 已废弃，会出现 warning。
  - **< 1.25.1**：只能用 `listen 443 ssl http2;`，没有 `http2` 独立指令。

### 2.2 生效配置快照

```powershell
$nginx = 'C:\BtSoft\nginx\nginx.exe'
$ts = Get-Date -Format 'yyyyMMdd-HHmmss'
$snapshot = "C:\wwwroot\_yct-nginx-backups\effective-$ts.conf"
New-Item -ItemType Directory -Force (Split-Path $snapshot) | Out-Null
& $nginx -T 2>&1 | Set-Content -Encoding utf8 $snapshot
Select-String -Path $snapshot -Pattern 'listen\s+.*443|http2|ssl_certificate|proxy_ignore_headers|proxy_set_header\s+(Host|X-Forwarded)'
```

确认：

- 每条 `listen 443 ssl`（或 `listen 443 ssl http2`）只出现一次；IPv4 与 IPv6 各一条属正常，但不要出现两条同地址同端口的 `listen`。
- vhost 中 `Host` / `X-Forwarded-*` 六行仍在，三处 location 都要有（[片段第 6–11、26–31、57–62 行](../deploy/nginx/yct-root-locations.conf#L6-L11)）。
- **记录 server 级 `include` 的实际目录与通配符**，后续 3.1、4.2、6.3 都使用这个实际值，不要凭目录存在猜测。候选：
  - `C:\BtSoft\nginx\conf\proxy\yct.shangxiaoguan.top\*.conf`
  - `C:\BtSoft\nginx\conf\vhost\extension\yct.shangxiaoguan.top\*.conf`
  - 若 `nginx -T` 显示 include 指向具体文件而不是目录，记录该文件的完整路径。
- 记录 `proxy_ignore_headers` 是否出现、在哪个层级；第 5 节要用。

### 2.3 证书续期方式

在宝塔「网站 → 设置 → SSL」确认：

- 证书是 Let's Encrypt 自动续期、手动上传，还是 DNS 验证。
- 上次续期时间、下次续期时间。
- 面板是否有「HTTP/2」开关（宝塔不同版本位置不同，通常在 SSL 页）。
- 记录 vhost 文件哈希与修改时间：

```powershell
Get-FileHash 'C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf' | Format-List
Get-Item 'C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf' | Select-Object LastWriteTime, Length
```

> 宝塔续期是否重写 vhost 取决于面板版本与证书申请方式，**必须现场确认**，不能凭印象。确认方法：续期前后比较上面的哈希；若变化，立刻 diff 并检查 `http2` 是否还在。

### 2.4 #150a 前置

**2026-12-18 生产实测（复核方提供）**：YCT 的 Next 运行时没有压缩下列 API——带不带 `Accept-Encoding` 字节数完全相同，`Content-Encoding` 为空，`Vary` 不含 `Accept-Encoding`。因此不能用「Next 已压缩」跳过 #150a。

| 路径                          | 不带 AE（identity） | 带 AE（请求 gzip） | `Content-Encoding` | `Vary`                 | 判定    |
| ----------------------------- | ------------------- | ------------------ | ------------------ | ---------------------- | ------- |
| `/api/map/markers`            | 582,185 B           | 582,185 B          | 空                 | 不含 `Accept-Encoding` | 未压缩  |
| `/api/transit/overview`       | 约 423 KB           | 约 423 KB          | 空                 | 不含 `Accept-Encoding` | 未压缩  |
| `/api/transit/network-health` | 269,893 B           | 269,893 B          | 空                 | 不含 `Accept-Encoding` | 未压缩  |
| `/api/travel/schedules`       | 约 471 KB           | 约 471 KB          | 空                 | 不含 `Accept-Encoding` | 未压缩  |
| `/`（首页 HTML）              | 126,186 B           | 29,467 B           | `gzip`             | 未记录                 | 有 gzip |

结论：首页 HTML 有 gzip，说明压缩链路本身可用；缺的是 API 的 gzip 类型/规则（#150a）。`/api/map/markers` 带 AE 仍为 582,185 B，说明不是 Next 压缩，也不是客户端解压问题。

`network-health` 的 269,893 B 为 **2026-12-18 13:02:14** 取样（构建 2.34.2，buildId `20261218-130214`；HTTPS 三次 + HTTP 一次均为该值）；接口版本为无 `/v1` 前缀的站内 API `GET /api/transit/network-health`；`/api/v1/public/transit/network-health` 别名未取样。该接口含实时线路/班次数据，字节数会随数据变化，后续对比需记录同一取样时刻或同一数据快照。

只有在 #150a 合入后，下面的检查才应 PASS；未合入时 FAIL 是预期结果，不要据此认为命令写错。**必须显式发送 `Accept-Encoding: gzip`**，否则 #150a 的 gzip 不会触发，会拿到未压缩长度，导致假失败：

```bash
GZ=/tmp/yct-gzip.body
PLAIN=/tmp/yct-plain.body
URL='https://yct.shangxiaoguan.top/api/map/markers'

curl -sS --max-time 60 -H 'Accept-Encoding: gzip' -D /tmp/yct-gzip.headers -o "$GZ" "$URL"
grep -i -E '^HTTP/|content-encoding|cache-control|vary' /tmp/yct-gzip.headers

curl -sS --max-time 60 -H 'Accept-Encoding: identity' -o "$PLAIN" "$URL"

GZ_BYTES=$(stat -c %s "$GZ")
PLAIN_BYTES=$(stat -c %s "$PLAIN")
echo "gzip_bytes=$GZ_BYTES plain_bytes=$PLAIN_BYTES"

grep -qi '^content-encoding: gzip' /tmp/yct-gzip.headers \
  || { echo "FAIL: missing Content-Encoding: gzip"; exit 1; }
if [ "$GZ_BYTES" -ge $((PLAIN_BYTES * 9 / 10)) ]; then
  echo "FAIL: gzip 字节降幅不足 10%"
  exit 1
fi
```

通过条件：

- `Content-Encoding: gzip` 存在。
- `gzip_bytes < plain_bytes * 0.9`（实际字节降幅 ≥ 10%；`/api/map/markers` 的预期降幅远高于此）。
- 缓存头符合 #150a 的策略。

**未通过就不要进入 h2 窗口**，否则协议与压缩两个变量混在一起，无法判断收益与回滚责任。

### 2.5 基线记录

开 h2 前记录一次 h1 基线，便于 24 小时后对比：

```bash
ORIGIN=https://yct.shangxiaoguan.top
curl -sS -o /dev/null -w 'http_version=%{http_version}\n' "$ORIGIN/"
curl -sS -o /dev/null -w 'ttfb=%{time_starttransfer} total=%{time_total}\n' "$ORIGIN/"
```

同时记录第 7.6 节的 SSE h1 基线（当前只有 h1）。如果 h1 基线本身就被缓冲，先修 SSE，再开 h2。

还要只读记录 **应用进程实际生效的** `YCT_PUBLIC_SITE_URL` 是否设置。不要用跳板机 shell 的 `$env:...` 或 `[Environment]::GetEnvironmentVariable(...,'Process')`，那只是当前 shell 的值，不是 Node 进程的值。按实际启动方式取：

1. **`start-yct-web.ps1` 启动（部署包默认）**：脚本按 `.env` → `.env.production` → `.env.local` → `.env.production.local` 顺序导入，后者覆盖前者；这些值还会覆盖继承的 shell/PM2 同名变量。读部署根目录下这四个文件，取最后一个出现的值；若该值为空，按未设置处理；四个文件都没有时，才回退到 PM2/服务环境：

```powershell
$root = 'C:\wwwroot\yct-v2'
$script = Join-Path $root 'scripts\check-runtime-config.ps1'
if (-not (Test-Path -LiteralPath $script)) {
  Write-Error "FAIL: $script not found; use the .env fallback below"
  exit 1
}
Push-Location $root
try {
  try {
    $cfg = & $script -Json | ConvertFrom-Json
  } catch {
    Write-Error "FAIL: check-runtime-config.ps1 failed: $_"
    exit 1
  }
} finally {
  Pop-Location
}
if (-not $cfg -or -not $cfg.resolvedKeys) {
  Write-Error "FAIL: check-runtime-config.ps1 returned no resolvedKeys"
  exit 1
}
$cfg.resolvedKeys.YCT_PUBLIC_SITE_URL | Select-Object value, source

$site = $cfg.resolvedKeys.YCT_PUBLIC_SITE_URL
if (-not $site.present) {
  Write-Host "PASS: YCT_PUBLIC_SITE_URL=unset (request headers must derive public origin)"
} elseif ([string]::IsNullOrWhiteSpace($site.value)) {
  Write-Error "FAIL: YCT_PUBLIC_SITE_URL is present but empty"
  exit 1
} elseif ($site.value -notmatch '^https://' -or $site.value -match 'localhost|127\.0\.0\.1|0\.0\.0\.0|:3300') {
  Write-Error "FAIL: YCT_PUBLIC_SITE_URL is not a public HTTPS origin: $($site.value)"
  exit 1
} else {
  Write-Host "PASS: YCT_PUBLIC_SITE_URL=$($site.value) source=$($site.source)"
}
```

`source` 会指出实际生效的文件；`value` 是去掉引号后的值。若部署目录没有这个脚本，上面的块会直接 FAIL；此时按 fallback 手工读四个 `.env*`：正则用 `^\s*YCT_PUBLIC_SITE_URL\s*=`，匹配后去掉键名、首尾引号和 BOM，再判断是否为空。

2. **PM2**：读进程自己的 `pm2_env.env`，不要读 shell：

```powershell
pm2 jlist | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const a of JSON.parse(s)) if((a.name||'').includes('yct')) console.log(a.name, (a.pm2_env&&a.pm2_env.env||{}).YCT_PUBLIC_SITE_URL||'unset')})"
```

若 `pm2 jlist` 混入非 JSON 日志，改用 `pm2 describe <app>` 查看 `env` 段。

3. **Windows 服务 / NSSM / 宝塔进程守护**：先找到实际 `server.js` 进程与启动器，再读服务配置：

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Select-Object ProcessId,ParentProcessId,CommandLine
sc.exe qc "REPLACE_SERVICE_NAME"
nssm get "REPLACE_SERVICE_NAME" AppEnvironmentExtra
```

把 `REPLACE_SERVICE_NAME` 换成实际服务名后再执行。

宝塔进程守护则看面板里的启动命令与环境变量配置。以启动器/服务配置里的值为准；不要看跳板机 shell。

4. **容器**：直接读容器进程环境：

```bash
docker inspect <container> --format '{{json .Config.Env}}'
docker exec <container> printenv YCT_PUBLIC_SITE_URL
```

另一种只读证据：部署脚本 [web-deploy-artifact.ps1 第 449–453 行](../scripts/web-deploy-artifact.ps1#L449-L453) 的 `Post-deploy runtime summary` 会打印 `Site URL`（含 `source`）与 `Callback URL`；[check-runtime-config.ps1 第 407 行](../scripts/check-runtime-config.ps1#L407) 的 `- Site URL used for derivation` 也会打印推导值与来源。[DEPLOYMENT.md 第 552 行](./DEPLOYMENT.md#L552) 说的也是部署脚本，不是 `start-yct-web.ps1`；后者本身不打印这两行。

如果该变量已设置，第 7.5 节的 `redirect_uri` 检查不能单独证明 `X-Forwarded-*` 还在；必须同时通过 `Set-Cookie` 的 `Secure` 检查。

### 2.6 80→443 与 HSTS 前置（依赖 #140）

生产 80 端口当前未跳 HTTPS，也没有 HSTS。HTTP 入口下 OAuth `redirect_uri` 会退成 `http://`，state Cookie 会丢 `Secure`，7.5 必然失败。因此 **#140 的 80→443 与 HSTS 是本窗口的硬依赖**；未完成不得开 h2。

```bash
echo '--- quick check ---'
curl -sSI http://yct.shangxiaoguan.top/ | head -n 5 || true

HTTP_HEADERS=$(curl -sS -o /dev/null -D - http://yct.shangxiaoguan.top/ || true)
printf '%s\n' "$HTTP_HEADERS" | head -n 8
printf '%s' "$HTTP_HEADERS" | grep -Eq '^HTTP/1\.[01] (301|308)' \
  || { echo "FAIL: http does not redirect with 301/308"; exit 1; }
printf '%s' "$HTTP_HEADERS" | grep -Eiq '^location: https://yct\.shangxiaoguan\.top/?([[:space:]]|$)' \
  || { echo "FAIL: http redirect is not https://yct.shangxiaoguan.top/"; exit 1; }

HTTPS_HEADERS=$(curl -sS -o /dev/null -D - https://yct.shangxiaoguan.top/ || true)
printf '%s' "$HTTPS_HEADERS" | grep -Eiq '^strict-transport-security:' \
  || { echo "FAIL: HSTS header missing; complete #140 first"; exit 1; }
echo "PASS: 80→443 and HSTS"
```

- 只接受 301/308；302/307 不作为生产入口跳转。
- HSTS 只在 HTTPS 响应上检查；HTTP 响应上不应期待该头。
- 这里失败就停止 #150a/#155 窗口，先完成 #140；不要把 80 端口、HSTS 与 h2 混在同一个窗口。

## 3. Stage 1：vhost 开 HTTP/2

### 3.1 备份

备份放在**部署根目录之外、Nginx include 树之外**，避免发版清目录或被 Nginx 误加载：

```powershell
$ts = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = "C:\wwwroot\_yct-nginx-backups\http2-$ts"
$vhostLive = 'C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf'
$proxyLive = 'C:\BtSoft\nginx\conf\proxy\yct.shangxiaoguan.top'
$extensionLive = 'C:\BtSoft\nginx\conf\vhost\extension\yct.shangxiaoguan.top'
$proxyBackup = Join-Path $backup 'proxy\yct.shangxiaoguan.top'
$extensionBackup = Join-Path $backup 'extension\yct.shangxiaoguan.top'

New-Item -ItemType Directory -Force $backup | Out-Null
Copy-Item -LiteralPath $vhostLive -Destination $backup -Force

$includeBackedUp = $false
if (Test-Path -LiteralPath $proxyLive -PathType Container) {
  New-Item -ItemType Directory -Force $proxyBackup | Out-Null
  if (Get-ChildItem -LiteralPath $proxyLive -Force) {
    Copy-Item (Join-Path $proxyLive '*') $proxyBackup -Recurse -Force
  }
  $includeBackedUp = $true
}
if (Test-Path -LiteralPath $extensionLive -PathType Container) {
  New-Item -ItemType Directory -Force $extensionBackup | Out-Null
  if (Get-ChildItem -LiteralPath $extensionLive -Force) {
    Copy-Item (Join-Path $extensionLive '*') $extensionBackup -Recurse -Force
  }
  $includeBackedUp = $true
}
if (-not $includeBackedUp) {
  Write-Warning "未发现候选 include 目录；如果 2.2 记录的是具体文件，请单独备份该文件。"
}
Get-ChildItem $backup -Recurse | Select-Object FullName, Length
```

备份结构沿用 [prepare-yct-root-migration.ps1 第 243–251 行](../scripts/prepare-yct-root-migration.ps1#L243-L251) 的条件复制：vhost 单文件 + **2.2 记录的实际 include 目录**（`proxy` 或 `vhost\extension`）递归；两者都不存在时只备份 vhost，并由 6.3 按实际值处理。确认备份可读后再改。

### 3.2 首选：宝塔面板开关

优先级最高，因为续期模板会保留面板自己写入的指令：

1. 宝塔 → 网站 → `yct.shangxiaoguan.top` → 设置 → SSL。
2. 打开「HTTP/2」开关，保存。
3. 面板通常会自动 `nginx -t` 并 reload；确认没有报错。如果面板只写了配置没有 reload，手动执行第 3.4 节。
4. 跳到第 3.4 节做校验。

如果面板没有该开关，或保存后配置没有变化，走下节手工改法。

### 3.3 手工改法（按版本二选一）

只改 `listen` 附近，不重写 server 块，不删除 `server_name`、`ssl_certificate`、`ssl_certificate_key`、`include`、日志行。

**nginx ≥ 1.25.1（推荐写法）**

```diff
 server {
     listen 443 ssl;
+    http2 on;
     server_name yct.shangxiaoguan.top;
```

- `http2 on;` 放在 `server` 上下文，作用域只影响本站。
- 不要同时写 `listen 443 ssl http2;`，避免重复启用和废弃警告。
- 如果还有 `listen [::]:443 ssl;`，`http2 on;` 一次即可覆盖 IPv4/IPv6。

**nginx < 1.25.1**

```diff
-    listen 443 ssl;
+    listen 443 ssl http2;
```

- 同地址同端口只能有一条 `listen`；不要在下面再补一条 `listen 443 ssl http2;`。
- 如果存在 IPv6 `listen [::]:443 ssl;`，两条都要加 `http2`。
- 该版本没有 `http2 on;`，写了会 `unknown directive`。

### 3.4 校验与 reload

```powershell
$nginx = 'C:\BtSoft\nginx\nginx.exe'
& $nginx -t
# 只有 -t 成功才继续
& $nginx -s reload
```

要求：

- 先 `-t`，失败就恢复备份，不要 reload。
- 只 `reload`，不 `restart`；同机可能有其他站点，restart 会中断全部连接。
- reload 后 10 秒内完成第 3.5 节；任一失败立即执行第 6 节回滚。

### 3.5 立即验收

按顺序执行第 7.1、7.2、7.3、7.5 节：

1. ALPN 必须是 `h2`。
2. `%{http_version}` 必须是 `2`。
3. `--http1.1` 仍返回 `HTTP/1.1 200`。
4. `/api/auth/ldpass/start` 的 `redirect_uri` 必须是公网 `https://yct.shangxiaoguan.top/auth/ldpass/callback`，且不含 `:3300`、`127.0.0.1`、`localhost`。
5. `Set-Cookie: yct.ldpass_state=...` 必须同时含 `Secure` 与 `HttpOnly`；缺任一，按 7.5 判定失败并回滚。

这五项任一失败，说明协议或转发头已经影响业务，直接回滚，不要继续 SSE 验收。

### 3.6 Windows 单 worker 对 HTTP/2 并发的影响

Nginx 官方 Windows 版是 beta：连接处理只支持 `select()` 与 `poll()`，官方明确「high performance and scalability should not be expected」（[nginx for Windows](https://nginx.org/en/docs/windows.html)）。Windows 构建通常只有一个 worker 真正处理连接，`worker_processes auto` 不会带来 Linux 那种多核线性扩展；`worker_connections` 还受 select 的 fd 上限约束，不要按 Linux 经验直接放大。

对 HTTP/2 的具体影响：

- h2 的多路复用主要减少 TCP/TLS 握手与连接数，把多个请求放到少数连接上；这些流仍由同一个 worker 处理，不会自动分摊到多核。
- SSE 的每个 `text/event-stream` 都是长期占用的流；h2 只把它们复用到少数连接，**不会降低**每流在 worker 内的处理/转发成本。长连接多时，单 worker 更容易出现 ttfb 抖动、其他请求排队，而不是 h2 协议报错。
- 因此本窗口的验收目标是 ALPN/协议版本、h1 回退、SSE 不被整段缓冲，不承诺并发吞吐提升；不要用「开了 h2 就能扛更多并发」作为验收口径。
- 监控看 nginx worker CPU、活动连接数、`worker_connections` 使用率；如果并发是瓶颈，应评估 Linux nginx 或前置 CDN/LB，不在本窗口改。

## 4. 证书续期重写风险与处置

### 4.1 风险机制

- 宝塔的 Let's Encrypt 续期会按自己的模板重写 `vhost/*.conf`。手工插在 `listen` 行上的 `http2` 标记，或独立的 `http2 on;` 行，都可能被覆盖。
- 失败是**静默的**：站点照常 200，证书正常，只是浏览器退回 HTTP/1.1；Nginx error log 通常没有报错。
- 唯一可靠的发现方式是主动验收：ALPN 与 `%{http_version}`。

### 4.2 三种处置（按优先级）

**方案 A：宝塔面板 HTTP/2 开关（首选）**

面板模板自己输出 `http2`，续期时一般会保留。适用所有 nginx 版本，缺点是依赖面板版本；需要现场确认开关存在且保存后 `nginx -T` 能看到。

**方案 B：nginx ≥ 1.25.1，把 `http2 on;` 放进 server 级 include（推荐的手工替代）**

前提：`nginx -T` 显示 vhost 的 `include` 位于 `server { }` 内，且 include 的目录不被续期模板重写。

```nginx
# 写入 2.2 记录的实际 server 级 include 目录，二选一：
# C:\BtSoft\nginx\conf\proxy\yct.shangxiaoguan.top\http2.conf
# C:\BtSoft\nginx\conf\vhost\extension\yct.shangxiaoguan.top\http2.conf
http2 on;
```

vhost 只保留原有的 `include`，不再手写 `http2 on;`。这样续期重写 vhost 时，include 文件仍在。目录以 `nginx -T` 实际展开为准；宝塔版本不同，`vhost\extension\<站点>` 也可能承担 include。

注意：

- 如果 include 位于 `http { }` 层而不是 `server { }` 层，`http2 on;` 会作用于该 Nginx 上所有 SSL server。除非确认全部站点都要开 h2，否则不要这样做。
- 确认现有 include 是通配符（`*.conf`）还是具体文件名。若是具体文件名，`http2.conf` 不会被自动加载：要么写入那个已被 include 的文件，要么在 vhost 增加一行 include（这一行仍可能被续期重写）。
- `http2 on;` 在 `http` 和 `server` 上下文都合法，但不要写在 `location` 里。
- 不要与面板开关或 `listen ... http2` 同时启用；先用 `nginx -T` 确认当前是否已有 h2 指令，二选一。

**方案 C：nginx < 1.25.1（只能改 listen 行）**

- 该版本没有独立 `http2` 指令，`listen 443 ssl http2;` 必须写在 vhost 的 `listen` 行上；无法用独立 include 规避重写。
- 处置：优先用面板开关；没有开关时，接受「续期后重新应用」的运维动作，并把它写进证书续期 SOP。
- 不要为了规避重写去写第二条 `listen`，Nginx 会报 `duplicate listen options` 或行为不确定。

### 4.3 续期后 24 小时巡检

每次证书续期后 24 小时内执行：

```powershell
$vhost = 'C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf'
Get-FileHash $vhost | Format-List
& 'C:\BtSoft\nginx\nginx.exe' -T 2>&1 | Select-String -Pattern 'listen\s+.*443|http2'
$version = & curl.exe -s -o NUL -w '%{http_version}' https://yct.shangxiaoguan.top/
if ($version -ne '2') { throw "HTTP/2 lost after certificate renewal: $version" }
```

然后再跑第 7.1、7.2、7.3、7.5、7.6 节。建议把上面的 `%{http_version}` 检查接入现有运维巡检（与 [check-web-deployment-smoke.ps1](../scripts/check-web-deployment-smoke.ps1) 同源），阈值 `2`，失败告警。

### 4.4 风险清单

| 风险                                           | 级别 | 触发信号                                            | 处置                                                                        |
| ---------------------------------------------- | ---- | --------------------------------------------------- | --------------------------------------------------------------------------- |
| vhost 语法/证书错误导致全站 502 或不可达       | 阻断 | `nginx -t` 失败，或 reload 后全站 5xx               | 改前备份、先 `-t`、只 reload；恢复备份                                      |
| 证书续期重写 vhost，`http2` 被静默清除         | 高   | 续期后 ALPN/`%{http_version}` 退回 1.1，站点仍 200  | 面板开关或 server 级 include；续期后 24h 巡检                               |
| 宝塔面板保存覆盖手写 `http2` 行                | 高   | 面板保存后 `nginx -T` 看不到 h2                     | 用面板开关；记录哈希；保存后复跑验收                                        |
| SSE 被整段缓冲                                 | 高   | h1 或 h2 `ttfb ≈ total`、`growth_events < 2`        | 移除 `proxy_ignore_headers X-Accel-Buffering`；必要时 `proxy_buffering off` |
| 丢失 Host/`X-Forwarded-*`，ldpass OAuth 回跳断 | 高   | `redirect_uri` 出现 `:3300`/`127.0.0.1`/`localhost` | 只改 listen/http2 行；立即恢复备份                                          |
| h2 打开后上游连接耗尽（未配 keepalive）        | 中   | Node `EMFILE`/`EADDRNOTAVAIL`，大量 `TIME_WAIT`     | 记录并另开 upstream keepalive issue；必要时先关 h2                          |
| 静态资源仍经 Node，h2 收益被上游吞吐限制       | 中   | h2 生效但 LCP 无改善                                | 与 `/_next/static` 直出解耦，另开 issue                                     |
| 旧客户端/中间设备不支持 h2                     | 低   | 少量握手失败                                        | h1 并存，ALPN 自动降级，无需回滚                                            |
| gzip 误伤 SSE                                  | 低   | SSE 出现 `Content-Encoding`                         | 确认 `gzip_types` 不含 `text/event-stream`，或 chat location `gzip off`     |

## 5. Stage 2：SSE 保真

### 5.1 默认行为与判定

应用已经在 [chat/route.ts 第 98–103 行](../apps/web/app/api/assistant/chat/route.ts#L98-L103) 固定下发：

```text
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-store, no-transform
X-Accel-Buffering: no
```

Nginx 默认会识别 `X-Accel-Buffering: no` 并关闭该响应的缓冲，**但前提是当前 location/server 没有配置 `proxy_ignore_headers X-Accel-Buffering`**。

判定顺序：

1. 源站直连 `http://127.0.0.1:3300/api/assistant/chat`，确认响应头有 `X-Accel-Buffering: no`（第 7.6.1 节）。
2. `nginx -T` 确认 chat 路径没有 `proxy_ignore_headers X-Accel-Buffering`（第 7.4 节）。
3. 通过 Nginx 分别用 h2 和 h1 测时序与文件增长（第 7.6.3–7.6.5 节）。
4. 客户端**不要**断言 `x-accel-buffering`：Nginx 会消费该头，不会转发。实验室已复现：源站有、经 Nginx 后消失。

### 5.2 只在验收失败时加 location

如果 h1 或 h2 的 `ttfb` / 增长判定失败，并且确认不是模型一次吐完，再加兜底。放在本任务拥有的 server 级 include（不要改 `deploy/nginx/yct-root-locations.conf`，那是仓库共享片段）：

```nginx
location = /api/assistant/chat {
    proxy_pass http://127.0.0.1:3300;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Port $server_port;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_buffering off;
    proxy_read_timeout 300s;
    gzip off;
}
```

要点：

- **不要**写 `proxy_ignore_headers X-Accel-Buffering`；它会让应用下发的 `no` 失效。
- 必须把六行转发头一并写上。location 不会继承另一个 location 的 `proxy_set_header`，漏掉会让该路径的站点来源与客户端 IP 推导退化。
- `proxy_read_timeout 300s` 只在模型长回答会超过默认 60 秒时添加；它不是 h2 的必要条件。
- `gzip off;` 防止 #150a 的 gzip 规则误伤 SSE；如果 #150a 的 `gzip_types` 明确不含 `text/event-stream`，这一行可以省略。
- `location =` 是精确匹配，不会与 #150a 的公开 API 前缀 location 冲突；`/api/assistant/chat` 属于私有接口，本来就不在公开 gzip 白名单。

### 5.3 与 gzip 的交互

- SSE 响应不应出现 `Content-Encoding`。压缩会引入缓冲，破坏逐块到达。
- 检查 `nginx -T` 中的 `gzip_types` 不包含 `text/event-stream`，也不要使用 `gzip_types *`。
- 如果 #150a 使用 `gzip on` 在 server/http 层，本节的 `gzip off;` 只影响 chat 路径，不影响其他 API。
- **验收请求必须带 `Accept-Encoding: gzip`**，否则 Nginx 不会压缩，测不到「SSE 是否被 gzip 误伤」。第 7.6.2 节已带该头，并断言响应中**没有** `Content-Encoding`；出现 `Content-Encoding: gzip` 即失败。

## 6. 回滚

### 6.1 触发条件

出现任一情况立即回滚：

- `nginx -t` 失败，或 reload 后全站 5xx / 502。
- ALPN 不是 `h2`，或 `%{http_version}` 不是 `2`，且确认不是证书/客户端问题（说明改动未生效，先回滚再排查）。
- `/api/auth/ldpass/start` 的 `redirect_uri` 出现 `:3300`、`127.0.0.1`、`localhost`，或不是公网回调（OAuth 会断）。
- `Set-Cookie: yct.ldpass_state=...` 丢失 `Secure` / `HttpOnly`（说明 `X-Forwarded-Proto` 可能丢失）。
- SSE 在 h1 或 h2 下 `ttfb ≈ total` 且 `growth_events < 2`，按第 5.2 节加 location 后仍失败。
- 证书续期后 h2 静默消失，且面板/巡检无法在当日恢复。

### 6.2 快速回滚（只改了一行）

```powershell
# 删除 http2 on; 或把 listen 443 ssl http2; 改回 listen 443 ssl;
& 'C:\BtSoft\nginx\nginx.exe' -t
& 'C:\BtSoft\nginx\nginx.exe' -s reload
```

面板开关：关闭 HTTP/2，保存，确认面板自动 reload。

### 6.3 完整回滚（恢复备份）

```powershell
$backup = 'C:\wwwroot\_yct-nginx-backups\http2-<ts>'
$vhostLive = 'C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf'
$proxyLive = 'C:\BtSoft\nginx\conf\proxy\yct.shangxiaoguan.top'
$extensionLive = 'C:\BtSoft\nginx\conf\vhost\extension\yct.shangxiaoguan.top'
$proxyBackup = Join-Path $backup 'proxy\yct.shangxiaoguan.top'
$extensionBackup = Join-Path $backup 'extension\yct.shangxiaoguan.top'

Copy-Item (Join-Path $backup 'yct.shangxiaoguan.top.conf') $vhostLive -Force

function Restore-YctInclude {
  param([string]$Live, [string]$Saved)
  # 无论备份是否存在，都先删除本次新增的两个 include；否则 extension 目录会留下 h2。
  if (Test-Path -LiteralPath $Live -PathType Container) {
    Remove-Item (Join-Path $Live 'http2.conf'), (Join-Path $Live 'sse.conf') -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $Saved -PathType Container) {
    New-Item -ItemType Directory -Force $Live | Out-Null
    if (Get-ChildItem -LiteralPath $Saved -Force) {
      Copy-Item (Join-Path $Saved '*') $Live -Recurse -Force
    }
  }
}

Restore-YctInclude -Live $proxyLive -Saved $proxyBackup
Restore-YctInclude -Live $extensionLive -Saved $extensionBackup

& 'C:\BtSoft\nginx\nginx.exe' -t
& 'C:\BtSoft\nginx\nginx.exe' -s reload
```

说明：

- 以第 2.2 节记录的**实际 include 目录**为准；上面同时处理 `conf\proxy\` 与 `conf\vhost\extension\` 两个候选，实际只有存在的那一个会生效。
- 如果 2.2 记录的是**具体文件**而不是目录，恢复该文件，并同样删除本次新增的 `http2.conf` / `sse.conf`；如果新增的是 vhost 里的 `include` 行，恢复 vhost 即移除。
- 如果 `vhost\extension\<站点>` 是本次新建、删除两个新文件后已为空，可手动移除该空目录；不要删除含其它文件的目录。
- 如果本次没有新增 include 文件，只恢复了 vhost 的 `listen` / `http2` 行，用第 6.2 节的快速回滚即可，不需要动 include 目录。

### 6.4 回滚后验收

1. `curl -sSI --http1.1 https://yct.shangxiaoguan.top/ | head -1` 返回 `HTTP/1.1 200`。
2. `/api/auth/ldpass/start` 的 `redirect_uri` 回到公网回调。
3. h1 SSE 的 `ttfb < total * 0.8` 且 `growth_events >= 2`（回到开 h2 前基线）。
4. 不需要重启 Node、不需要恢复 `.yct-data`；本次变更没有数据面。

## 7. 验收命令

以下 bash 命令在 Git Bash、WSL 或 Linux 跳板机执行。生产机若不安装 bash，可用 PowerShell 执行 7.1–7.5，Node 22 已随应用部署，可替代 `openssl`。

以下代码块在判定失败时会显式 `exit 1`；用于巡检时请用 `bash -e` 执行并检查退出码，不要只看最后一行输出。7.0 定义的变量与 `AUTH_ARGS` 必须在同一个 shell 会话内；不要把 7.0 和后续代码块拆到不同终端执行。

### 7.0 变量

```bash
ORIGIN=https://yct.shangxiaoguan.top
HOST=yct.shangxiaoguan.top
NODE_ORIGIN=http://127.0.0.1:3300   # 源站直连检查用；以实际 Node 监听端口为准

# 凭据不要写进命令行，也不要用 export COOKIE=...：
# curl 用 --config 读文件，ps/任务管理器只能看到文件名，shell 历史只留“创建文件”的命令。
# 问一问登录门禁用 yct.account_snapshot（apps/web/lib/yct-session.ts 第 8 行），
# 不是 ldpass_session，也不是 issue 原文里的 yct_session。
AUTH_FILE="$HOME/.yct/sse-auth.curl"

# 首次准备（二选一，只执行其中一组；read -s 不回显，输入不会进 shell 历史）：
#   umask 077; mkdir -p "$HOME/.yct"; chmod 700 "$HOME/.yct"
#   read -r -s -p "Cookie: " v; echo
#   printf 'header = "Cookie: %s"\n' "$v" > "$AUTH_FILE"; chmod 600 "$AUTH_FILE"
#   unset v
# 或：
#   read -r -s -p "BYOK key: " v; echo
#   printf 'header = "x-yct-provider-key: %s"\n' "$v" > "$AUTH_FILE"; chmod 600 "$AUTH_FILE"
#   unset v
#
# Windows Git Bash 的 chmod 不等于 NTFS ACL；用 PowerShell 收紧：
#   icacls "$env:USERPROFILE\.yct\sse-auth.curl" /inheritance:r /grant:r "$env:USERNAME:F"
#
# 文件里放 header 行；验收只放 Cookie 或 key 其中一条；值不要包含双引号或换行。
PROVIDER_ID='deepseek'        # BYOK 必填；可选 deepseek / glm / mimo
MODEL=''                     # 留空用该 provider 默认模型；切换 provider 时不要保留上一家的模型名

AUTH_ARGS=()
if [ -r "$AUTH_FILE" ]; then
  AUTH_ARGS+=(--config "$AUTH_FILE")
else
  echo "WARN: $AUTH_FILE 不存在；7.1–7.5 不需要凭据，7.6 会直接 FAIL。"
fi

BODY="{\"providerId\":\"$PROVIDER_ID\",\"model\":\"$MODEL\",\"locale\":\"zh-CN\",\"messages\":[{\"role\":\"user\",\"content\":\"请用 8 段、每段至少 80 字介绍雨城通，逐段输出。\"}]}"
BODY_SHORT="{\"providerId\":\"$PROVIDER_ID\",\"model\":\"$MODEL\",\"locale\":\"zh-CN\",\"messages\":[{\"role\":\"user\",\"content\":\"请用 3 段介绍雨城通。\"}]}"
```

说明：

- `/api/assistant/chat` 的登录门禁见 [route.ts 第 125、169–177 行](../apps/web/app/api/assistant/chat/route.ts#L125)：匿名且无 Key 返回 401，测不到流式行为。
- **Cookie 路径**：`AUTH_FILE` 写 `header = "Cookie: yct.account_snapshot=..."`，服务端必须配置 `YCT_WEB_ASSISTANT_KEY`。
- **BYOK 路径**：`AUTH_FILE` 写 `header = "x-yct-provider-key: ..."`，body 必须带 `providerId`；两条路径不要同时写。
- **BYOK 必须带 `providerId`**：`resolveAssistantRequestAuth` 只从 JSON body 读取 `providerId`（[default-key.ts 第 76–87 行](../apps/web/lib/assistant/default-key.ts#L76-L87)）。缺省或非法会返回 400 `invalid_provider`，不是 401。支持的 ID 与默认模型：`deepseek` → `deepseek-v4-flash`、`glm` → `glm-4-flash`、`mimo` → `mimo-v2.6-pro`；`model` 可省略，省略时用 provider 默认值。
- **Cookie 路径不需要 `providerId`**：没有 `x-yct-provider-key` 时，body 里的 `providerId` 会被忽略，服务端回退到 `YCT_WEB_ASSISTANT_KEY` 的站点默认模型。若该变量未配置，会返回 401 `missing_key`；这不是 SSE 缓冲问题，不要改 Nginx。
- **同一文件同时有 Cookie 与 key 时 BYOK 优先**：只要 `x-yct-provider-key` 非空，就按访客 Key + `providerId` 走；仍建议只放一条 header。
- 如果使用嵌入模式 Cookie（`yct.account_snapshot_embed`），还需要带本站 `Origin`，否则会返回 403 `cross_site_embed`；验收建议用普通登录 Cookie 或 BYOK。
- **禁止**用 `curl -H "Cookie: ..."`、`curl -H "x-yct-provider-key: ..."` 或 `export COOKIE=...`：shell 展开后的 argv 会出现在 `ps`/任务管理器，赋值会进 shell 历史。若已这样做，清理历史并在 ldpass/服务商侧轮换凭据。
- `AUTH_FILE` 只放 header 行；文件权限 600（Windows 用 `icacls`），不要放在仓库、webroot 或 Nginx include 目录。
- 验收结束删除 `AUTH_FILE`（`rm -f "$AUTH_FILE"`）；它仍是明文文件，权限 600 只降低泄露面，不要长期保留。

### 7.1 ALPN 协商

```bash
ALPN_OUT=$(openssl s_client -alpn h2 -connect "$HOST:443" -servername "$HOST" </dev/null 2>/dev/null || true)
printf '%s\n' "$ALPN_OUT" | grep -E 'ALPN protocol|No ALPN' || true
case "$ALPN_OUT" in
  *"ALPN protocol: h2"*) echo "PASS: ALPN h2" ;;
  *) echo "FAIL: ALPN is not h2"; exit 1 ;;
esac
```

通过条件：输出 `ALPN protocol: h2`。

失败形态：`No ALPN negotiated` 或 `ALPN protocol: http/1.1`。

Node 22 替代（Windows 无 openssl 时）：

```bash
node -e "const tls=require('node:tls');const h=process.argv[1];const s=tls.connect({host:h,port:443,servername:h,ALPNProtocols:['h2','http/1.1']},()=>{console.log('alpn='+(s.alpnProtocol||'none'));s.end();process.exit(s.alpnProtocol==='h2'?0:1)})" "$HOST" \
  || { echo "FAIL: ALPN is not h2 (Node)"; exit 1; }
```

通过条件：`alpn=h2`，退出码 0。

### 7.2 协议版本号

```bash
VERSION=$(curl -sS -o /dev/null -w '%{http_version}' "$ORIGIN/" || true)
echo "http_version=$VERSION"
case "$VERSION" in
  2) ;;
  *) echo "FAIL: expected http_version=2, got '$VERSION'"; exit 1 ;;
esac

FIRST_LINE=$(curl -sSI --http2 "$ORIGIN/" | head -1 | tr -d '\r' || true)
echo "first_line=$FIRST_LINE"
case "$FIRST_LINE" in
  "HTTP/2 200"*) ;;
  *) echo "FAIL: expected HTTP/2 200, got '$FIRST_LINE'"; exit 1 ;;
esac
echo "PASS: HTTP/2 200"
```

通过条件：`http_version=2`，首行 `HTTP/2 200`。

注意：`curl --http2` 在服务端不支持 h2 时会**静默回退**到 1.1，命令本身不报错。必须同时看 `%{http_version}` 或首行，不能只看 curl 是否成功。

### 7.3 HTTP/1.1 回退

```bash
curl -sSI --http1.1 "$ORIGIN/" | head -1
curl -sS -o /dev/null -w 'http_version=%{http_version}\n' --http1.1 "$ORIGIN/"
```

通过条件：`HTTP/1.1 200` 且 `http_version=1.1`。这证明没有误关 h1，旧客户端仍可用。

### 7.4 生效配置审计

```bash
# 在服务器上执行；若 nginx 不在 PATH，用 C:\BtSoft\nginx\nginx.exe -T
nginx -T > /tmp/yct-nginx-effective.conf || { echo "FAIL: nginx -T failed"; exit 1; }

echo '--- listen/http2 ---'
grep -nE 'listen\s+.*443|http2' /tmp/yct-nginx-effective.conf || true
echo '--- proxy_ignore_headers ---'
grep -n -i 'proxy_ignore_headers' /tmp/yct-nginx-effective.conf || true
echo '--- forwarded headers ---'
grep -nE 'proxy_set_header\s+(Host|X-Forwarded-Host|X-Forwarded-Proto|X-Forwarded-Port)' /tmp/yct-nginx-effective.conf || true
echo '--- gzip_types ---'
grep -n 'gzip_types' /tmp/yct-nginx-effective.conf || true

if grep -qE '^[^#]*(http2 on;|listen[^;]*443[^;]*http2)' /tmp/yct-nginx-effective.conf; then
  echo "PASS: http2 directive found"
else
  echo "FAIL: no http2 directive for 443"
  exit 1
fi

if grep -qE '^[^#]*proxy_ignore_headers.*X-Accel-Buffering' /tmp/yct-nginx-effective.conf; then
  echo "FAIL: proxy_ignore_headers X-Accel-Buffering is configured"
  exit 1
fi

for h in Host X-Forwarded-Host X-Forwarded-Proto X-Forwarded-Port; do
  count=$(grep -cE "proxy_set_header[[:space:]]+$h" /tmp/yct-nginx-effective.conf || true)
  echo "$h count=$count"
  if [ "${count:-0}" -lt 3 ]; then
    echo "FAIL: $h appears fewer than 3 times"
    exit 1
  fi
done

if grep -qE '^[^#]*gzip_types.*text/event-stream' /tmp/yct-nginx-effective.conf; then
  echo "FAIL: gzip_types contains text/event-stream"
  exit 1
fi
echo "PASS: nginx effective config checks"
```

通过条件：

- 443 的每条 `listen` 只出现一次；IPv4 + IPv6 各一条属正常，不能出现同地址同端口的重复 `listen`。h2 已在新语法 server 级 `http2 on;` 或旧语法 `listen ... http2` 中启用。
- chat 路径没有 `proxy_ignore_headers X-Accel-Buffering`。
- 三处反代都有 `Host`、`X-Forwarded-Host`、`X-Forwarded-Proto`、`X-Forwarded-Port`。
- `gzip_types` 不含 `text/event-stream`。

### 7.5 OAuth 回跳与转发头

**前置：确认 `YCT_PUBLIC_SITE_URL` 是否设置。** 按第 2.5 节从**应用进程自己的环境**（启动脚本加载的 `.env*`、PM2 `pm2_env.env`、服务/容器配置）读取，不要读跳板机 shell 的 `$env:...`。如果已设置，即使 `X-Forwarded-*` 全丢，`redirect_uri` 也可能仍是公网地址；此时必须同时通过下面的 `Secure` Cookie 检查，不能只看 `redirect_uri`。

不登录也能验证：`/api/auth/ldpass/start` 会 307 到 ldpass 登录页（`NextResponse.redirect` 默认 307），`redirect_uri` 参数就是 YCT 的回调地址。解析它，并同时检查安全 Cookie。

```bash
command -v node >/dev/null 2>&1 || { echo "FAIL: node not found"; exit 1; }

check_yct_redirect() {
  EXPECTED_ORIGIN="$ORIGIN" node -e '
const location = process.argv[1];
const expected = process.env.EXPECTED_ORIGIN;
if (!location) { console.error("FAIL: no Location header"); process.exit(1); }
const login = new URL(location);
const redirectUri = login.searchParams.get("redirect_uri");
console.log("login_host=" + login.host);
console.log("redirect_uri=" + redirectUri);
if (!redirectUri) { console.error("FAIL: missing redirect_uri"); process.exit(1); }
const callback = new URL(redirectUri);
if (callback.protocol !== "https:") {
  console.error("FAIL: redirect_uri is not https"); process.exit(1);
}
const expectedUrl = new URL(expected);
if (callback.origin !== expectedUrl.origin || callback.pathname !== "/auth/ldpass/callback") {
  console.error("FAIL: redirect_uri is not the public callback"); process.exit(1);
}
if (/:3300|127\.0\.0\.1|localhost/i.test(redirectUri)) {
  console.error("FAIL: redirect_uri contains an internal host/port"); process.exit(1);
}
console.log("PASS: redirect_uri=" + callback.origin + callback.pathname);
' "$1"
}

# 负例自检：http:// 必须非零退出；若这里返回 0，说明校验器坏了。
BAD_LOCATION='https://ldpass.example/login?redirect_uri=http%3A%2F%2Fyct.shangxiaoguan.top%2Fauth%2Fldpass%2Fcallback'
echo "[selftest] expect a FAIL line below:"
if SELFTEST_OUT=$(check_yct_redirect "$BAD_LOCATION" 2>&1); then
  echo "SELFTEST FAIL: http:// redirect_uri was accepted"
  exit 1
fi
printf '%s\n' "$SELFTEST_OUT"
printf '%s' "$SELFTEST_OUT" | grep -q 'redirect_uri is not https' \
  || { echo "SELFTEST FAIL: did not reach https rejection"; exit 1; }
echo "SELFTEST PASS: http:// redirect_uri rejected (non-zero)"

LOCATION=$(curl -sS -D - -o /dev/null "$ORIGIN/api/auth/ldpass/start" \
  | awk '/^[Ll]ocation:/{sub(/^[^:]+:[[:space:]]*/,""); sub(/\r$/,""); print; exit}')
echo "location=$LOCATION"

if ! check_yct_redirect "$LOCATION"; then
  echo "FAIL: redirect_uri validation failed"
  exit 1
fi

# Secure 是 X-Forwarded-Proto 生效的直接证据；YCT_PUBLIC_SITE_URL 已设置时尤其重要。
COOKIE_LINE=$(curl -sS -D - -o /dev/null "$ORIGIN/api/auth/ldpass/start" \
  | grep -i '^set-cookie: yct\.ldpass_state=' || true)
printf '%s\n' "$COOKIE_LINE"
if ! printf '%s' "$COOKIE_LINE" | grep -qi 'Secure'; then
  echo "FAIL: yct.ldpass_state missing Secure; X-Forwarded-Proto may be lost"
  exit 1
fi
if ! printf '%s' "$COOKIE_LINE" | grep -qi 'HttpOnly'; then
  echo "FAIL: yct.ldpass_state missing HttpOnly"
  exit 1
fi
echo "PASS: OAuth redirect_uri and Set-Cookie checks"
```

通过条件：

- `PASS: redirect_uri=https://yct.shangxiaoguan.top/auth/ldpass/callback`。
- `redirect_uri` 协议必须是 `https://`；`http://` 一律失败。
- `Set-Cookie: yct.ldpass_state=...` 同时包含 `Secure` 和 `HttpOnly`。
- 负例自检必须打印 `SELFTEST PASS`；如果 `http://` 被接受，脚本自身退出 1。每个 FAIL 分支都已显式 `exit 1`，不依赖 `bash -e`。

若 `redirect_uri` 通过但 `Secure` 缺失，说明 `X-Forwarded-Proto` 已丢；优先检查 `Host` / `X-Forwarded-*` 是否被改写（[request-site-url.ts 第 32–41 行](../apps/web/lib/request-site-url.ts#L32-L41) 与 [start/route.ts 第 42–49 行](../apps/web/app/api/auth/ldpass/start/route.ts#L42-L49)）。

### 7.6 SSE 未被整段缓冲

#### 7.6.1 源站响应头（在服务器上执行，直连 Node，绕过 Nginx）

```bash
AUTH_FILE="${AUTH_FILE:-$HOME/.yct/sse-auth.curl}"
[ -r "$AUTH_FILE" ] || { echo "FAIL: missing $AUTH_FILE (see 7.0)"; exit 1; }
AUTH_ARGS=(--config "$AUTH_FILE")

curl -sS -N --max-time 300 -D /tmp/yct-sse-origin.headers -o /dev/null \
  -H 'Content-Type: application/json' \
  -H 'Accept-Encoding: gzip' \
  "${AUTH_ARGS[@]}" \
  -d "$BODY" \
  "$NODE_ORIGIN/api/assistant/chat"

grep -i -E '^HTTP/|content-type|x-accel-buffering|cache-control' /tmp/yct-sse-origin.headers

grep -q '^HTTP/1.1 200' /tmp/yct-sse-origin.headers \
  || { echo "FAIL: origin is not HTTP/1.1 200"; exit 1; }
grep -qi '^content-type: text/event-stream' /tmp/yct-sse-origin.headers \
  || { echo "FAIL: origin content-type is not text/event-stream"; exit 1; }
grep -qi '^x-accel-buffering: no' /tmp/yct-sse-origin.headers \
  || { echo "FAIL: origin missing X-Accel-Buffering: no"; exit 1; }
grep -qi '^cache-control: no-store, no-transform' /tmp/yct-sse-origin.headers \
  || { echo "FAIL: origin cache-control mismatch"; exit 1; }
```

通过条件：

- `HTTP/1.1 200`（这是直连 Node，不是公网协议）。
- `content-type: text/event-stream; charset=utf-8`。
- `x-accel-buffering: no`。
- `cache-control: no-store, no-transform`。

若这里没有 `x-accel-buffering: no`，问题在应用或构建版本，不在 Nginx；不要继续改代理。

#### 7.6.2 经 Nginx 的客户端可见头

```bash
curl -sS -N --http2 --max-time 300 -D /tmp/yct-sse.headers -o /dev/null \
  -H 'Content-Type: application/json' \
  -H 'Accept-Encoding: gzip' \
  "${AUTH_ARGS[@]}" \
  -d "$BODY" \
  "$ORIGIN/api/assistant/chat"

grep -i -E '^HTTP/|content-type|cache-control|content-encoding|x-accel-buffering' /tmp/yct-sse.headers

grep -q '^HTTP/2 200' /tmp/yct-sse.headers \
  || { echo "FAIL: SSE is not HTTP/2 200"; exit 1; }
grep -qi '^content-type: text/event-stream' /tmp/yct-sse.headers \
  || { echo "FAIL: SSE content-type is not text/event-stream"; exit 1; }
if grep -qi '^content-encoding:' /tmp/yct-sse.headers; then
  echo "FAIL: SSE is compressed; gzip must not apply to text/event-stream"
  exit 1
fi
```

通过条件：

- `HTTP/2 200`。
- `content-type: text/event-stream; charset=utf-8`。
- **没有** `content-encoding`。
- **不要**要求出现 `x-accel-buffering`：Nginx 已消费该头，客户端看不到是正常的。它的生效证据是下面 7.6.3–7.6.5 的时序与增长。

#### 7.6.3 h2 时序判定

```bash
if ! STATS=$(curl -sS -N --http2 --max-time 300 -o /tmp/yct-sse-h2.body \
  -H 'Content-Type: application/json' \
  -H 'Accept-Encoding: gzip' \
  "${AUTH_ARGS[@]}" \
  -d "$BODY" \
  -w '%{http_version} %{time_starttransfer} %{time_total}' \
  "$ORIGIN/api/assistant/chat"); then
  echo "FAIL: curl failed"
  exit 1
fi

echo "$STATS"
if ! echo "$STATS" | awk '{printf "http_version=%s ttfb=%.3f total=%.3f\n",$1,$2,$3; exit !($1==2 && $2 < $3*0.8)}'; then
  echo "FAIL: h2 protocol or ttfb/total ratio"
  exit 1
fi
COUNT=$(grep -c '^data:' /tmp/yct-sse-h2.body || true)
COUNT=${COUNT:-0}
echo "data_events=$COUNT"
if [ "$COUNT" -lt 3 ]; then
  echo "FAIL: too few SSE data events"
  exit 1
fi
```

通过条件：

- `http_version=2`。
- `ttfb < total * 0.8`（例如 `ttfb=0.8`、`total=3.0`）。
- `grep -c '^data:'` ≥ 3。

如果 `ttfb ≈ total`，先确认不是「意图预检直出」或模型一次吐完：换一个明确要求长回答的问题；仍失败才按第 5.2 节加 `proxy_buffering off`。

#### 7.6.4 h1 时序判定（必需）

```bash
if ! STATS=$(curl -sS -N --http1.1 --max-time 300 -o /tmp/yct-sse-h1.body \
  -H 'Content-Type: application/json' \
  -H 'Accept-Encoding: gzip' \
  "${AUTH_ARGS[@]}" \
  -d "$BODY" \
  -w '%{http_version} %{time_starttransfer} %{time_total}' \
  "$ORIGIN/api/assistant/chat"); then
  echo "FAIL: curl failed"
  exit 1
fi

echo "$STATS"
if ! echo "$STATS" | awk '{printf "http_version=%s ttfb=%.3f total=%.3f\n",$1,$2,$3; exit !($1=="1.1" && $2 < $3*0.8)}'; then
  echo "FAIL: h1 protocol or ttfb/total ratio"
  exit 1
fi
COUNT=$(grep -c '^data:' /tmp/yct-sse-h1.body || true)
COUNT=${COUNT:-0}
echo "data_events=$COUNT"
if [ "$COUNT" -lt 3 ]; then
  echo "FAIL: too few SSE data events"
  exit 1
fi
```

通过条件：`http_version=1.1`、`ttfb < total * 0.8`、`data:` ≥ 3。

这一步不能省：实验室证实 h1 才会暴露 `proxy_buffering on + proxy_ignore_headers` 的整段缓冲，h2 可能看起来正常。

#### 7.6.5 文件增长采样（与 curl 并发）

下面的循环在 curl 运行期间每 0.2 秒记录一次文件大小；curl 结束后再补一条。**不要**在 curl 结束后才启动采样，那样文件不再增长，必然误判。

```bash
OUT=/tmp/yct-sse-growth.body
SIZE=/tmp/yct-sse-growth.size
: > "$OUT"
: > "$SIZE"

curl -sS -N --http2 --max-time 300 \
  -H 'Content-Type: application/json' \
  -H 'Accept-Encoding: gzip' \
  "${AUTH_ARGS[@]}" \
  -d "$BODY" \
  -o "$OUT" \
  -w 'http_version=%{http_version} ttfb=%{time_starttransfer} total=%{time_total}\n' \
  "$ORIGIN/api/assistant/chat" &
cpid=$!

while kill -0 "$cpid" 2>/dev/null; do
  size=$(stat -c %s "$OUT" 2>/dev/null || echo 0)
  printf '%s %s\n' "$(date +%s.%N)" "$size" >> "$SIZE"
  sleep 0.2
done
if wait "$cpid"; then
  curl_rc=0
else
  curl_rc=$?
fi
size=$(stat -c %s "$OUT" 2>/dev/null || echo 0)
printf '%s %s\n' "$(date +%s.%N)" "$size" >> "$SIZE"

GROWTH=$(awk 'NR>1 && $2>prev {grow++} {prev=$2} END {print grow+0}' "$SIZE")
COUNT=$(grep -c '^data:' "$OUT" || true)
COUNT=${COUNT:-0}
echo "growth_events=$GROWTH"
echo "data_events=$COUNT"
echo "curl_exit=$curl_rc"
if [ "$GROWTH" -lt 2 ] || [ "$COUNT" -lt 3 ] || [ "$curl_rc" -ne 0 ]; then
  echo "FAIL: SSE growth/data/curl"
  exit 1
fi
```

通过条件：

- `growth_events >= 2`（响应体在请求期间至少增长两次）。
- `data:` ≥ 3。
- `curl_exit=0`。

对 h1 再跑一遍，把 `--http2` 换成 `--http1.1`，输出文件换名。两次都必须通过。

#### 7.6.6 h2 与 h1 对照（可选）

同一网络、同一问题、各跑 3 次取中位数：

```bash
for proto in --http2 --http1.1; do
  for i in 1 2 3; do
    curl -sS -N "$proto" --max-time 300 -o /dev/null \
      -H 'Content-Type: application/json' \
      -H 'Accept-Encoding: gzip' \
      "${AUTH_ARGS[@]}" \
      -d "$BODY_SHORT" \
      -w "$proto run=$i ttfb=%{time_starttransfer} total=%{time_total}\n" \
      "$ORIGIN/api/assistant/chat"
  done
done
```

判断：h2 的 `ttfb` 不应比 h1 差 50ms 以上；若 h2 明显更慢，先查上游吞吐和是否仍逐请求建连（upstream keepalive 是后续独立 issue）。

### 7.7 一次性汇总（复制到运维台账）

```text
任务：Nginx HTTP/2（客户端 ALPN）
窗口：<日期 时间>  执行人：<>
Nginx 版本/模块：<version> / http_v2_module=<yes|no>
vhost：C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf
实际 include 目录：<conf\proxy\... | conf\vhost\extension\... | 具体文件>
备份：C:\wwwroot\_yct-nginx-backups\http2-<ts>
改动：<面板开关 | http2 on | listen ... http2>
#150a gzip：<Content-Encoding: gzip | 失败>  gzip_bytes=<>  plain_bytes=<>  降幅=<>
YCT_PUBLIC_SITE_URL：<set | unset>（来源：<.env* | PM2 | 服务 | 容器>）
凭据：<--config 文件，权限 600 | 失败>
ALPN：<h2 | http/1.1 | none>
http_version：<2 | 1.1>
h1 回退：<HTTP/1.1 200 | 失败>
redirect_uri：<https://.../auth/ldpass/callback | 失败>
Set-Cookie Secure：<yes | no>
SSE h2：ttfb=<>, total=<>, growth=<>, data=<>
SSE h1：ttfb=<>, total=<>, growth=<>, data=<>
证书续期方式/下次续期：<>
回滚点：<备份目录 | 不适用>
未执行：<未 restart、未改 Node、未改数据、未改 location 片段、未重复 #150a reload>
```

## 8. 与 #150a / 2.34.2 的窗口编排

| 时间               | 动作                                                                           | 责任人      | 验收                                                                                | 回滚点           |
| ------------------ | ------------------------------------------------------------------------------ | ----------- | ----------------------------------------------------------------------------------- | ---------------- |
| T-2                | #140 完成 80→443 与 HSTS；`curl -I http://yct.shangxiaoguan.top/` 必须 301/308 | #140 owner  | 2.6 全部 PASS                                                                       | #140 自己的回滚  |
| T-1                | #150a 新增独立 gzip/API 缓存 include；自己 `nginx -t && -s reload` 并留档      | #150a owner | 带 `Accept-Encoding: gzip` 时大 JSON 出现 `Content-Encoding: gzip` 且字节降幅 ≥ 10% | #150a 自己的备份 |
| T0                 | 本手册 Stage 1 开 h2                                                           | 本任务      | 7.1–7.5                                                                             | `http2-<ts>`     |
| T0+30m             | SSE h2 + h1                                                                    | 本任务      | 7.6                                                                                 | 同上             |
| T+24h              | h2 占比、LCP/Load、h1 回退抽检                                                 | 质量与发布  | 7.7 记录                                                                            | 同上             |
| 每次证书续期后 24h | 续期巡检                                                                       | 运维        | 7.1/7.2/7.3/7.5/7.6                                                                 | 续期前快照       |

文件所有权再确认：

- #150a **只新增独立 gzip/API 缓存 include**（由现场已有 include 通配加载）；本任务不碰该 include，也不修改 `deploy/nginx/yct-root-locations.conf`。
- 本任务只改 vhost 与 2.2 记录的实际 server 级 include 目录；如果现场没有可用的 server 级 include，就只用面板开关，不为了放 `http2 on;` 去改 #150a 的独立 include。
- upstream keepalive 需要改 `deploy/nginx/yct-root-locations.conf` 三处 `proxy_pass`；它不与 #150a 的独立 include 重叠，但仍属共享片段变更，**另开 issue/PR**，不并入本次。

## 9. 实际可执行性判断（实验室证据）

为确认命令不是纸面方案，本文档的命令在本地实验室按同等结构跑过：

- Nginx 1.26.3（含 `--with-http_v2_module`），自签 TLS 证书。
- Node 22 upstream，模拟 `/`、`/api/health`、`/api/auth/ldpass/start` 与 SSE `/api/assistant/chat`。
- 对照组：`http2 on;` 与无 h2；`proxy_buffering on` + `proxy_ignore_headers X-Accel-Buffering` 与 `proxy_buffering off`；h2 与 h1 客户端。

实测结果：

| 场景                | 命令/配置                              | 结果                                                          |
| ------------------- | -------------------------------------- | ------------------------------------------------------------- |
| ALPN 正常           | `openssl s_client -alpn h2`            | `ALPN protocol: h2`                                           |
| 未开 h2             | 同一命令                               | `No ALPN negotiated`；`%{http_version}` 为 `1.1`              |
| `curl --http2` 回退 | 对未开 h2 的 server                    | 静默回退，首行 `HTTP/1.1 200`，必须看版本号                   |
| h1 回退             | `curl --http1.1`                       | `HTTP/1.1 200`                                                |
| OAuth 正常          | 完整转发头，`YCT_PUBLIC_SITE_URL` 未设 | `redirect_uri=https://yct.test/auth/ldpass/callback`，PASS    |
| OAuth 断链          | Host 改写为 `127.0.0.1:13300` 且无 XFH | `redirect_uri=https://127.0.0.1:13300/...`，检查 FAIL         |
| SSE h2 正常         | `X-Accel-Buffering: no`                | `ttfb=0.26`、`total=1.51`、`growth_events=6`、`data=7`        |
| SSE h2 + ignore 头  | `proxy_buffering on` + ignore 头       | `ttfb=0.26`、`total=1.51`、`growth_events=6`（h2 仍按块到达） |
| SSE h1 被缓冲       | `proxy_buffering on` + ignore 头       | `ttfb=1.51`、`total=1.51`、`growth_events=1`，检查 FAIL       |
| SSE h1 正常         | `proxy_buffering off`                  | `ttfb=0.26`、`total=1.51`、`growth_events=6`、`data=7`        |
| 源站头              | 直连 Node                              | `X-Accel-Buffering: no` 存在                                  |
| 经 Nginx 头         | 同一响应                               | `X-Accel-Buffering` 消失（Nginx 消费，不转发）                |

补充：第 2.4 节的 gzip 命令另用本地 gzip 模拟验证——压缩端点 `gzip_bytes=10784`、`plain_bytes=109793`，PASS；不压缩对照端点报 `FAIL: missing Content-Encoding: gzip`，退出码 1。

结论：

- 第 7.1–7.5 的命令可直接执行，前提是生产机有 Git Bash/WSL（或按 7.1 的 Node 替代）以及支持 HTTP/2 的 curl。
- 第 2.4 节的 gzip 检查显式带 `Accept-Encoding: gzip`，并用 `identity` 对照实际字节数；第 7.6 节的 BYOK 请求体已带 `providerId`。
- 2.4 的 API/首页字节数是复核方 **2026-12-18 生产实测**，不是实验室数据；实验室只验证了 gzip 判定命令的 PASS/FAIL 行为。
- PowerShell 块未在 PowerShell 实跑（沙箱无 `pwsh`）；已对 11 个块做括号配对与变量引用静态检查，无未闭合括号、无未定义变量。
- 第 7.6 的命令可直接执行，但必须满足：真实登录 Cookie 或 BYOK Key、能产生至少 3 个 SSE `data:` 事件的长回答、以及在 curl 运行期间并发采样。
- 原 issue 的两条验收口径不可执行，已分别改为「源站头 + 配置审计 + 时序/增长」和「并发采样」。
- 无法在仓库内验证、必须现场确认的项：宝塔续期模板是否重写 vhost、生产 nginx 的实际版本/路径、同机其他站点、真实模型延迟与 Cookie 有效性。

## 10. 交接清单（质量与发布工程师）

- [ ] 确认 #140 已完成：`curl -I http://yct.shangxiaoguan.top/` 返回 301/308 到 https，HTTPS 响应含 HSTS；否则不进入本窗口。
- [ ] 确认 PR 只新增本文档与一行索引，未改 `deploy/nginx/yct-root-locations.conf`、未改应用代码。
- [ ] 确认分支名为可读英文短语（`docs/nginx-http2-alpn-runbook`），未自动 merge。
- [ ] 确认 #150a 只新增独立 gzip/API 缓存 include，已自跑 `nginx -t && -s reload` 并留档；本任务未重复 reload。
- [ ] 按第 2 节做只读核对，保存 `nginx -T` 快照、vhost 哈希、实际 include 目录，以及 `YCT_PUBLIC_SITE_URL` 是否设置。
- [ ] 按第 3 节执行，保存 `nginx -t` 输出与 reload 时间。
- [ ] 按第 7.5 节同时检查 `redirect_uri` 与 `Set-Cookie ... Secure`；不要只看 `redirect_uri`。
- [ ] 按第 7.6 节用 `bash -e` 跑 h2 与 h1，确认退出码为 0，而不是只看输出。
- [ ] 按第 7.7 节填写台账，附 ALPN、`%{http_version}`、OAuth `redirect_uri`、SSE h2/h1 四项原始输出。
- [ ] 确认回滚备份可读，回滚命令已由执行人复述；确认 `proxy` 与 `vhost\extension` 两个候选目录都被覆盖。
- [ ] 把「证书续期后 24h 巡检」加入运维日历/巡检任务。

## 11. 参考

- [deploy/nginx/yct-root-locations.conf](../deploy/nginx/yct-root-locations.conf)：location 片段，三处 `proxy_http_version 1.1` 与转发头。
- [docs/SERVER_PRODUCTION_CONFIG_RUNBOOK.md](./SERVER_PRODUCTION_CONFIG_RUNBOOK.md)：服务器变更硬性规则、Host/Forwarded 头要求、回滚条件。
- [apps/web/lib/request-site-url.ts](../apps/web/lib/request-site-url.ts)：公网 origin 推导与 `X-Forwarded-*` 优先级。
- [apps/web/app/api/auth/ldpass/start/route.ts](../apps/web/app/api/auth/ldpass/start/route.ts)：登录跳转与 `redirect_uri` 生成。
- [apps/web/app/api/assistant/chat/route.ts](../apps/web/app/api/assistant/chat/route.ts)：SSE 响应头与登录门禁。
- [scripts/prepare-yct-root-migration.ps1](../scripts/prepare-yct-root-migration.ps1)：既有的 Nginx 备份目录结构。
- [scripts/check-web-deployment-smoke.ps1](../scripts/check-web-deployment-smoke.ps1)：现有部署烟雾检查；当前未断言协议版本，本文第 7.2 节先以独立命令补齐。
- [docs/DEPLOYMENT.md](./DEPLOYMENT.md)：standalone 启动、`.env` 加载顺序与进程管理器注意事项。
- [nginx for Windows](https://nginx.org/en/docs/windows.html)：Windows 版只支持 `select()`/`poll()`、不预期高并发的官方依据。
