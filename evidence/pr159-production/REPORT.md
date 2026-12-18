# PR #159 生产环境核验报告（Nginx HTTP/2 ALPN 与 SSE）

- 任务：按 `docs/NGINX_HTTP2_ALPN_RUNBOOK.md` 在生产环境核验 HTTP/2 ALPN、h1 回退、OAuth 回跳与 SSE 行为
- 仓库：`yct-v2`，PR [#159](https://github.com/LindongCityServer/yct-v2/pull/159)
- 被检 head：`34838e1 docs(deploy): enforce h2 prerequisites and acceptance exit codes`（事件 `pr.updated`，已从 `b630dee` 前进；本报告针对新 head）
- 目标站点：`https://yct.shangxiaoguan.top`（DNS `82.156.183.190`）
- 执行方式：只读；未对生产做任何变更、reload 或重启
- 执行时间：2026-12-18（Asia/Shanghai）

---

## 1. 结论（先结论）

1. **生产当前没有启用 HTTP/2。** 服务端 ALPN 只协商 `http/1.1`；`%{http_version}=1.1`。PR 的目标状态未达成。
2. **手册规定的两个硬前置都未满足，按手册当前不得进入 h2 变更窗口：**
   - **#140（阻断）**：`http://yct.shangxiaoguan.top/` 返回 `200`，不是 301/308；HTTPS 响应无 `Strict-Transport-Security`。实测 HTTP 入口下 OAuth `redirect_uri` 退化为 `http://`，`yct.ldpass_state` 丢失 `Secure`，与手册 §2.6 的判断完全一致。
   - **#150a（阻断）**：`/api/map/markers` 带 `Accept-Encoding: gzip` 与 `identity` 均返回 `582,185` 字节，无 `Content-Encoding`，字节降幅 0%。
3. **手册公网可执行部分行为正确**：§7.3 PASS、§7.5 PASS（含 `http://` 负例自检）、§7.2 与 §2.4 按预期 FAIL 且真实退出码为 1。**§7.5 退出码问题已在新 head `34838e1` 修复，本次实跑验证通过。**
4. **SSE 的实际流式行为未核验。** 无真实登录 Cookie / BYOK Key，匿名请求 `/api/assistant/chat` 返回 `401 login_required`，无法产生 `text/event-stream`；源站直连（`127.0.0.1:3300`）与 `nginx -T` 需要服务器 shell。**没有用沙箱复现冒充生产结果。**
5. **对 PR 的处置建议**：文档本身仍可合并（仅新增文档、一行索引与 `.editorconfig` 的 md LF 覆盖）；但**生产 h2 变更窗口继续保持关闭**，先完成 #140 与 #150a，再按手册执行。生产窗口未执行不构成文档缺陷。

---

## 2. 核验环境与可信度边界

| 项目 | 实际值 | 说明 |
| --- | --- | --- |
| 客户端 | curl 8.14.1（nghttp2/1.64.0）、OpenSSL 3.5.9、Node（支持 ALPN） | 支持 h2/h1 与 ALPN 探测 |
| 出口 | 沙箱强制 egress HTTP 代理 `127.0.0.1:18080`（`HTTPS_PROXY`） | 手册命令需加 `--proxy`/`-proxy` 或依赖环境变量 |
| TLS 终止点 | 证书 `CN=yct.shangxiaoguan.top`，签发者 `Let's Encrypt YR1`，`notBefore 2026-11-02`，`notAfter 2027-01-31` | 证书为源站真实证书，TLS/ALPN 端到端，结论不受代理影响 |
| 协议 | `TLSv1.2 / ECDHE-RSA-AES128-GCM-SHA256`（TLS 1.3 未启用） | 顺带观察，不在本 PR 范围 |
| 可达范围 | 公网 80/443；**无服务器 shell、无 `127.0.0.1:3300`、无 nginx 二进制** | 决定哪些章节只能标注"未核验" |

原始证据与哈希见同目录 [99-manifest.sha256](./99-manifest.sha256)，客户端环境见 [00-environment.txt](./00-environment.txt)。

---

## 3. 逐项核验结果

| 手册章节 | 检查项 | 结果 | 关键输出 | 证据 |
| --- | --- | --- | --- | --- |
| §2.6 | 80→443 跳转 | **FAIL** | `HTTP/1.1 200 OK`，无 `Location` | [01-http-redirect-hsts.txt](./01-http-redirect-hsts.txt) |
| §2.6 | HTTPS HSTS | **FAIL** | 响应头无 `strict-transport-security` | 同上 |
| §2.6 | HTTP 入口对 OAuth 的影响 | **实测断链** | `redirect_uri=http%3A%2F%2Fyct.shangxiaoguan.top%2Fauth%2Fldpass%2Fcallback`；`yct.ldpass_state` 无 `Secure` | [09-health-and-http-oauth.txt](./09-health-and-http-oauth.txt) |
| §2.4 | API gzip（`/api/map/markers`） | **FAIL** | `gzip_bytes=582185 plain_bytes=582185`，退出码 1 | [08-gzip-prereq.txt](./08-gzip-prereq.txt) |
| §2.4 | 首页 gzip（压缩链路可用性） | PASS | `Content-Encoding: gzip` | [11-fallback-and-gzip-home.txt](./11-fallback-and-gzip-home.txt) |
| §7.1 | ALPN 协商 | **FAIL** | `No ALPN negotiated`，退出码 1 | [02-alpn.txt](./02-alpn.txt) |
| §7.1 | ALPN（Node 替代，二次确认） | **FAIL** | 客户端提供 `h2,http/1.1`，服务端选 `http/1.1`，`authorized=true`，退出码 1 | [13-alpn-node.txt](./13-alpn-node.txt) |
| §7.2 | `%{http_version}` / 首行 | **FAIL** | `http_version=1.1`，退出码 1 | [04-protocol-version.txt](./04-protocol-version.txt)、[04b-protocol-exitcode.txt](./04b-protocol-exitcode.txt) |
| §7.2 | `curl --http2` 静默回退 | 已验证退化为 h1 | 首行 `HTTP/1.1 200 OK` | [11-fallback-and-gzip-home.txt](./11-fallback-and-gzip-home.txt) |
| §7.3 | HTTP/1.1 回退 | **PASS** | `HTTP/1.1 200 OK`、`http_version=1.1` | [05-h1-fallback.txt](./05-h1-fallback.txt) |
| §7.5 | OAuth `redirect_uri` 与安全 Cookie | **PASS** | `redirect_uri=https://yct.shangxiaoguan.top/auth/ldpass/callback`；`Secure; HttpOnly`；负例自检 PASS；退出码 0 | [07-oauth-acceptance.txt](./07-oauth-acceptance.txt)、[06-oauth-start-headers.txt](./06-oauth-start-headers.txt) |
| §2.5 | 站点基线与生效 `YCT_PUBLIC_SITE_URL` | **部分核验** | `/api/health` 返回 `siteUrl=https://yct.shangxiaoguan.top`、`buildId=20261218-130214`、`releaseVersion=2.34.2`、`basePath=/`、`ldpassConfigured=true` | [09-health-and-http-oauth.txt](./09-health-and-http-oauth.txt) |
| §7.6 | SSE 流式与缓冲区行为 | **未核验** | 匿名请求 `401 login_required`（JSON），无 `X-Accel-Buffering`/`text/event-stream` | [10-sse-anonymous.txt](./10-sse-anonymous.txt) |
| §2.1/2.2/2.3/3.x/4.x/6.x/7.4 | nginx 版本/模块、`nginx -T`、宝塔开关、续期、变更与回滚 | **未核验** | 无服务器 shell，无法执行 | — |

---

## 4. 关键证据摘录

### 4.1 HTTP/2 未生效（阻断目标）

```text
# 7.1 openssl（沙箱加 -proxy，等价于手册命令）
No ALPN negotiated
FAIL: ALPN is not h2          # 退出码 1

# 7.2
http_version=1.1
FAIL: expected http_version=2, got '1.1'   # 退出码 1

# Node 二次确认
offer=h2,http/1.1 -> alpn=http/1.1 tls=TLSv1.2 authorized=true cn=yct.shangxiaoguan.top
# 客户端确实提供了 h2，服务端只选 h1，排除"客户端没要 h2"
```

### 4.2 #140 未完成，且 HTTP 入口已实际打断 OAuth

```text
# 80 端口
HTTP/1.1 200 OK            # 不是 301/308，没有 Location
# HTTPS 头
（无 strict-transport-security）

# 80 端口发起登录
location: https://ldpass.shangxiaoguan.top/login?...&redirect_uri=http%3A%2F%2Fyct.shangxiaoguan.top%2Fauth%2Fldpass%2Fcallback...
set-cookie: yct.ldpass_state=...; Path=/; Max-Age=600; HttpOnly; SameSite=lax   # 无 Secure
```

这说明手册 §2.6 的"硬前提"不是纸面推论：HTTP 入口会让回调降级为 `http://`、state Cookie 丢 `Secure`，7.5 在该路径必然失败。

### 4.3 #150a 未完成

```text
HTTP/1.1 200 OK
cache-control: no-store, max-age=0, must-revalidate
vary: rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch
gzip_bytes=582185 plain_bytes=582185
FAIL: gzip 字节降幅不足 10%     # 退出码 1
```

与手册 §2.4 表中 `582,185 B` 完全一致，确认取样是同一生产构建；首页 `Content-Encoding: gzip` 说明压缩链路本身可用，缺的是 API 规则。

### 4.4 §7.5 可执行性（新 head 已修复退出码）

负例自检 `http://` 被拒绝并返回非零；正例 `PASS: OAuth redirect_uri and Set-Cookie checks`，整体退出码 0。前一轮提到的"§7.5 退出码问题"在 `34838e1` 已不再存在。

### 4.5 生产基线

```json
{"ok":true,"name":"Yuchengtong","abbreviation":"YCT","buildId":"20261218-130214",
 "releaseVersion":"2.34.2","basePath":"/","siteUrl":"https://yct.shangxiaoguan.top","ldpassConfigured":true}
```

`/api/health` 的 `siteUrl` 来自 `process.env.YCT_PUBLIC_SITE_URL`（[runtime-config.ts 第 143 行](../../apps/web/lib/runtime-config.ts)：未设置时回退 `http://localhost:3000`）。生产返回公网地址，因此**应用进程生效值为公网 HTTPS**；但"来源文件是哪一个 `.env*`/PM2/服务"仍需服务器侧确认。

---

## 5. 生产侧观察与风险清单

| 级别 | 事项 | 依据 | 建议 |
| --- | --- | --- | --- |
| 阻断 | #140 未完成：80 不跳转、无 HSTS | §3 表第 1–3 行 | 先完成 #140 并复跑 §2.6，未 PASS 不开 h2 |
| 阻断 | #150a 未完成：API 无 gzip | `582185/582185` | 完成 #150a 并复跑 §2.4，未 PASS 不进入 h2 窗口 |
| 高 | HTTP/2 目标未达成 | ALPN=h1、`http_version=1.1` | 前置满足后再执行 §3，随后立即跑 §7.1–7.5 |
| 高 | SSE 验收无法签字 | 匿名 401，缺真实凭据 | 提供真实 `yct.account_snapshot` Cookie 或 BYOK Key 后跑 §7.6（h2 与 h1 都跑） |
| 中 | nginx 版本/`http_v2_module`/include 目录/续期方式未知 | 无服务器 shell | 服务器侧执行 §2.1–2.3；版本决定用 `http2 on;` 还是 `listen ... http2`，写错会 `unknown directive` 或重复启用 |
| 中 | 续期可能静默清除 `http2` | 证书 2027-01-31 到期 | 下次续期后 24h 内复跑 §7.1/7.2/7.5/7.6（手册 §4.3 已写明） |
| 低 | TLS 1.3 未启用 | 协商结果 `TLSv1.2` | 不在本 PR 范围，可另开性能/合规项 |
| 低 | 证据采集管道会吞退出码 | `bash -e script.sh \| tee` 时退出码取 `tee` | 巡检用 `set -o pipefail` 或不用管道，避免"FAIL 但退出 0" |

### 文档/代码一致性抽查（PR head `34838e1`）

以下引用核对一致：

- `deploy/nginx/yct-root-locations.conf` 第 5、25、56 行为三处 `proxy_http_version 1.1`，第 6–11、26–31、57–62 行为六行转发头，文件第 1 行确为"included inside the existing server block"。
- `apps/web/lib/yct-session.ts` 第 8 行 `yctSessionCookieName = 'yct.account_snapshot'`（第 6–7 行为 state 与 return-origin Cookie）。
- `apps/web/app/api/assistant/chat/route.ts` 第 98–103 行 SSE 头（含 `X-Accel-Buffering: no`），第 125 行读取 `x-yct-provider-key`，第 169–177 行登录门禁。
- `apps/web/lib/assistant/default-key.ts` 第 76–87 行只从请求体读 `providerId`，缺省返回 400 `invalid_provider`。
- `apps/web/lib/request-site-url.ts` 第 4–30 行 origin 推导、第 90–108 行 `resolveForwardedUrl`、第 133–163 行 `resolveHostHeaderUrl`（文档写作 90–107、133–160，仅差闭合括号，不影响语义）。
- `scripts/check-runtime-config.ps1` 第 407 行、`scripts/web-deploy-artifact.ps1` 第 449–453 行、`docs/DEPLOYMENT.md` 第 552 行均与文档描述一致。

PR 变更范围：新增 `docs/NGINX_HTTP2_ALPN_RUNBOOK.md`（1135 行）、`SERVER_PRODUCTION_CONFIG_RUNBOOK.md` 末尾一行索引、`.editorconfig` 增加 `*.md → LF`；未改应用代码与 nginx 片段，符合"文档 PR"定位。

---

## 6. 未核验清单（需服务器访问或真实凭据）

1. §2.1 nginx 版本与 `--with-http_v2_module`（决定 `http2 on;` 还是 `listen 443 ssl http2;`）。
2. §2.2 `nginx -T` 生效配置、vhost 路径、server 级 `include` 的实际目录/通配符、`proxy_ignore_headers` 层级。
3. §2.3 宝塔 HTTP/2 开关、证书续期方式与续期是否重写 vhost。
4. §3/§4/§6 的备份、变更、reload、回滚（本次只读，未执行）。
5. §7.4 `nginx -T` 配置审计（443 `listen` 去重、转发头计数、`gzip_types`）。
6. §7.6 SSE：源站直连响应头（需 `127.0.0.1:3300`）、h2/h1 时序与并发增长采样（需真实 Cookie/BYOK）。当前匿名仅能证明门禁为 `401 login_required`。
7. §2.5 `YCT_PUBLIC_SITE_URL` 的来源文件（值已通过 `/api/health` 证明为公网 HTTPS，来源需读进程/`.env*`）。
8. 内外网 `/api/health` 构建号一致性（内网不可达；公网为 `20261218-130214`）。

---

## 7. 建议的下一步

1. **#140 owner**：把 80 端口改为 301/308 到 HTTPS 并下发 HSTS，复跑 §2.6 至 PASS。
2. **#150a owner**：补齐 API gzip 与缓存策略，带 `Accept-Encoding: gzip` 复跑 §2.4 至 PASS。
3. **服务器侧**：执行 §2.1–2.3，记录 nginx 版本、`http_v2_module`、include 实际目录、vhost 哈希、宝塔开关与续期方式。
4. **变更窗口**：按 §3 只改一处并 `nginx -t` 后 reload；立即用 §7.1–7.5 验收（建议 `set -o pipefail`，不要只看最后一行）。
5. **SSE 验收**：提供真实登录 Cookie 或 BYOK Key，按 §7.6 同时跑 h2 与 h1，并保留并发增长采样输出。
6. **续期巡检**：把 §4.3 加入运维日历（当前证书 2027-01-31 到期）。

---

## 8. 复跑方式

```bash
cd evidence/pr159-production
# 依赖沙箱出口代理时，openssl 需加 -proxy 127.0.0.1:18080
set -o pipefail
bash -e run-75.sh        # §7.5，退出码 0 为通过
bash -e run-24.sh        # §2.4，当前退出码 1
node alpn-check.mjs      # §7.1 的 Node 替代，当前退出码 1
```

所有命令均为只读，不修改生产配置与数据。
