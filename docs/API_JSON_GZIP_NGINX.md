# 公开 JSON 接口 nginx gzip

本文件说明 issue #150a 的落地方式：由 nginx 对**公开只读 JSON** 前缀开启 gzip，应用层继续只负责 `Cache-Control`。

## 边界

- 只压缩公开只读 JSON：`/api/map/*`、`/api/transit/*`、`/api/travel/*`、`/api/services/entries`、`/api/operations/{feed,legacy-assets}`、`/api/search/wiki`、`/api/settings/bootstrap`、`/api/v1/public/*`。
- 私有 JSON 不压缩：`/api/admin`、`/api/account`、`/api/auth`、`/api/materials`、`/api/travel/ticketing` 等不在该 location 内。
- 本 PR 只新增独立 include 文件，不修改现有 vhost 片段；现有 nginx 配置由 #140 处理。
- 缓存头仍由应用负责；nginx 只补 gzip，不写 `Cache-Control`。

## 合并不等于生效

合并本 PR **不会**把 `yct-api-cache-locations.conf` 带进发布包，发版脚本也不会改 nginx。上线必须手工完成：

1. 先备份当前配置与 `nginx -T` 输出：

```bash
ts=$(date +%Y%m%d-%H%M%S)
nginx -T > /root/nginx-backup-$ts.conf
cp -a /etc/nginx /root/nginx-backup-$ts/
```

2. 手工复制 `deploy/nginx/yct-api-cache-locations.conf` 到 `vhost/extension/<站点>/`，或显式 include 到 `server { }`，并放在 `location ~ ^/v2...` 之前。
3. 确认只加载一次：

```bash
nginx -T | grep -c 'yct-api-cache-locations.conf'  # 必须为 1
```

目录 include 与显式 include 同时存在会导致 duplicate location。

4. `nginx -t` 通过后 `nginx -s reload`。
5. 失败回滚：移除 include，`nginx -t && nginx -s reload`。

`scripts/web-build-artifact.ps1` 当前被 #140 占用，本 PR 不改打包脚本；发布包不含该 include 是已知状态。

## 文件

| 文件                                        | 作用                                        |
| ------------------------------------------- | ------------------------------------------- |
| `apps/web/lib/api-cache-policy.ts`          | 策略表（来自 #160；接入后为目标唯一事实源） |
| `scripts/generate-nginx-cache-policy.mjs`   | 从策略表生成 nginx include，支持 `--check`  |
| `deploy/nginx/yct-api-cache-locations.conf` | 生成物，不要手改                            |

## 生成

```bash
pnpm exec tsx scripts/generate-nginx-cache-policy.mjs
pnpm exec tsx scripts/generate-nginx-cache-policy.mjs --check
```

默认生成根路径前缀。若部署在 `/v2`，使用与应用相同的 basePath 重新生成：

```bash
NEXT_PUBLIC_YCT_BASE_PATH=/v2 pnpm exec tsx scripts/generate-nginx-cache-policy.mjs
```

`--check` 会把**当前环境的 basePath** 与生成物比较。basePath 不钉死就会误报：

- 生成物是用 `/v2` 生成的，CI 没设 `NEXT_PUBLIC_YCT_BASE_PATH`，`--check` 会报不一致。
- 生成物是根路径，CI 全局环境却设了 `/v2`，同样会误报。
- 生成的 include 头部会记录 `# 当前部署 basePath: ...`，先对照这一行，再确认 CI/本地环境变量。

CI 接入时必须显式带上该变量（根路径用空字符串）：

```yaml
- name: Nginx public JSON gzip include
  env:
    # 必须与生成物一致：根路径部署用空字符串，/v2 部署改为 /v2
    NEXT_PUBLIC_YCT_BASE_PATH: ''
  run: pnpm exec tsx scripts/generate-nginx-cache-policy.mjs --check
```

## 部署路径前提：根路径 vs `/v2`

当前提交的生成物是**根路径**（`basePath` 空）。如果生产实际以 `/v2` 暴露 API，`/v2/api/...` 不会匹配根路径前缀，include 对这批请求不生效。上线前必须：

1. 在目标机执行 `nginx -T | grep -nE 'location ~ .*v2|proxy_pass'`，核实公网实际路径和 307 location。
2. 如果确认是 `/v2`，用与应用相同的 basePath 重新生成并提交：

```bash
NEXT_PUBLIC_YCT_BASE_PATH=/v2 pnpm exec tsx scripts/generate-nginx-cache-policy.mjs
# 检查生成的正则以 /v2/api/ 开头
grep -n '^location ~' deploy/nginx/yct-api-cache-locations.conf
```

3. 如果保持根路径生成物，则本 include **仅支持根路径部署**，不能宣称覆盖 `/v2/api/...`。`--check` 也必须带同一个 `NEXT_PUBLIC_YCT_BASE_PATH`。

## `/v2/` 老反代风险（独立跟进，不在本 PR 处理）

2026-12-18 生产探测：

- `/v2/api/map/markers` 返回 200、`cache-control: max-age=43200`，但无 `Content-Encoding`；
- `/v2/api/account/status` 同样返回 200 与 `max-age=43200`，未登录状态可能被缓存。

这是老 `/v2` 反代/缓存层在到达 Next 或本 include 之前的行为，不是本 include 能修复的。本 PR 只覆盖配置的 basePath；如果上线后仍走 `/v2` 老反代，必须先单独跟进该层的缓存与转发清理，不能把本 include 当作修复。

### 可直接执行的服务器侧修复（独立于本 PR）

`/v2/api/account/status` 的 12 小时公共缓存是跨用户泄露风险：未登录或 A 用户的响应可能被缓存给 B。必须在服务器侧尽快处理，不由 #157 代码修复。

在宝塔 `/v2/` 反代配置中，为 `/api/account/` 增加独立 location（放在通用 `/v2/` location 之前）：

```nginx
location ~ ^/v2/api/account/ {
    proxy_no_cache 1;
    proxy_cache_bypass 1;
    # 可选但推荐：去掉上游 max-age=43200/no-cache，避免与 no-store 并存
    proxy_hide_header Cache-Control;
    add_header Cache-Control "no-store" always;

    # 保留原 /v2/ 反代的 proxy_pass 与必要 proxy_set_header
}
```

如果该 location 未启用 `proxy_cache`，只需：

```nginx
proxy_hide_header Cache-Control;
add_header Cache-Control "no-store" always;
```

改前/改后验证：

```bash
curl -sI https://yct.shangxiaoguan.top/v2/api/account/status \
  | grep -iE '^(HTTP/|cache-control|expires|age|x-cache)'
curl -sI -H 'Cookie:' https://yct.shangxiaoguan.top/v2/api/account/status \
  | grep -iE '^(HTTP/|cache-control|expires|age|x-cache)'
```

要求：响应中没有 `Cache-Control: public`、没有 12 小时过期头；无 Cookie 请求不再命中缓存（`X-Cache: MISS` 或 `Age` 缺失/回源）。改完后 `nginx -t && nginx -s reload`。

这是独立于本 PR 的线上高危项，需尽快在服务器侧处理；#157 只提供文档，不做代码修复。

## 与 `/v2` 307 location 的顺序（必须写在前面）

`/v2` 部署时，生成的正则**必须排在 `location ~ ^/v2...` 之前**。nginx 的 regex location 按配置中出现的顺序匹配，先命中先返回；若 include 排在 307 location 之后，`/v2/api/map/markers` 会先被 307 重定向，gzip location 永远不会执行。

不要依赖目录 glob 的字典序来保证这个顺序。文件名没有顺序含义，不要靠排序。请显式写出 include 位置：

```nginx
server {
    # ... 其他 server 级配置

    # 必须放在下面的 /v2 307 location 之前
    include /path/to/yct-api-cache-locations.conf;

    # 现有的 /v2 -> / 重定向
    location ~ ^/v2(?<yct_root_path>/.*)$ {
        return 307 $yct_root_path$is_args$args;
    }
}
```

## 安装

`yct-api-cache-locations.conf` 是 `server { }` 内的 location 片段。推荐在 `server { }` 中显式 include，并把 include 行放在 `location ~ ^/v2...` 之前（见上一节）。

如果使用主配置的目录 include（例如 `include vhost/extension/<site>/*.conf;`），必须确认该目录的加载位置也在 `/v2` 307 location 之前；不能只靠文件名排序推断。

```nginx
include /path/to/yct-api-cache-locations.conf;
```

不要重复引入同一个文件；主配置已经 include 目录时，再写一次 `include` 会导致 duplicate location。部署运行手册中的安装步骤见 [POST_MIGRATION_DEPLOYMENT.md](POST_MIGRATION_DEPLOYMENT.md) 的「公开 JSON 接口 gzip include」。

## 校验

```bash
nginx -t
nginx -s reload

# 公开 JSON：应有 Content-Encoding: gzip 与 Vary: Accept-Encoding
curl -sS -o /dev/null -D - -H 'Accept-Encoding: gzip' \
  https://yct.shangxiaoguan.top/api/map/markers \
  | grep -iE '^(HTTP/|content-encoding|vary|cache-control)'

# 私有 JSON：应返回 401 application/json，且没有 Content-Encoding
curl -sS -D - -H 'Accept-Encoding: gzip' \
  https://yct.shangxiaoguan.top/api/account/push-preferences \
  | grep -iE '^(HTTP/|content-type|content-encoding|vary|cache-control)'
```

私有对照必须用真实的私有 JSON 接口。`/api/account/profile` 在当前 main/生产不存在，会落到 404 HTML；404 HTML 既不是 JSON，也可能被 Next 压缩，不能作为对照。`/api/account/push-preferences`（未登录 401 JSON）或 `/api/account/map-favorites` 都可作为对照。

验收口径：

- 公开 JSON 返回 `Content-Encoding: gzip`，并带 `Vary: Accept-Encoding`。
- 以响应字节降幅作为收益判据，例如生产 `markers` 从约 582 KB 降到约 106 KB（约 82% 降幅）；不要再把 `gzip_min_length` 或「响应体 ≥ 1 KB」当作压缩门槛。Next 流式响应是 chunked，`gzip_min_length` 对 chunked 不生效，本 include 也不配置该指令。
- `curl --compressed` 能正常解析 JSON，无二次压缩。
- 私有 JSON 返回 401/403 JSON 且没有 `Content-Encoding`；二进制接口（图标、占位图、瓦片）不进入该 gzip location。

## 2026-12-18 生产复测：include 不是空转

质量侧曾静态判断「Next 默认已压缩 JSON，nginx include 空转」。2026-12-18 对生产 `https://yct.shangxiaoguan.top` 复测后，结论相反：**JSON Route Handler 没有压缩，HTML 才有**。

复测命令（同时看 HEAD 头与 GET 体积）：

```bash
BASE=https://yct.shangxiaoguan.top
for p in /api/map/markers /api/transit/overview /api/transit/network-health /api/travel/schedules; do
  echo "== $p"
  curl -sI -H 'Accept-Encoding: gzip' "$BASE$p" \
    | grep -iE '^(HTTP/|content-encoding|vary|cache-control|content-type)'
  curl -sS -o /tmp/yct-body -D /tmp/yct-head -H 'Accept-Encoding: gzip' "$BASE$p"
  printf 'gzip-request bytes: '; wc -c < /tmp/yct-body
  curl -sS -o /tmp/yct-body-raw -D /tmp/yct-head-raw "$BASE$p"
  printf 'raw-request bytes:  '; wc -c < /tmp/yct-body-raw
done
```

复测结果：

| 路径 | `Content-Encoding` | `Vary` | gzip 请求体积 | 无 `Accept-Encoding` 体积 |
|---|---|---|---|---:|---:|
| `/api/map/markers` | 无 | `rsc, next-router-state-tree, ...`（不含 `Accept-Encoding`） | 582185 | 582185 |
| `/api/transit/overview` | 无 | 同上 | 423307 | 423307 |
| `/api/transit/network-health` | 无 | 同上 | 269893 | 269893 |
| `/api/travel/schedules` | 无 | 同上 | 470764 | 470764 |
| `/api/account/push-preferences`（未登录，私有 JSON 对照） | 无 | `rsc, ...`（不含 `Accept-Encoding`） | 70 | 70 |
| `/`（HTML 对照） | `gzip` | 含 `Accept-Encoding` | 29467 | 126186 |

结论：

- 这批 JSON 接口在 2026-12-18 仍未压缩，且 `cache-control` 仍是 `proxy.ts` 写入的 `no-store`。
- HTML 对照有 `Content-Encoding: gzip`，说明 Next 的默认压缩覆盖了页面渲染，但没有覆盖这些 Route Handler 的 JSON 响应。
- 因此本 include 不是空转；在 #150b 收窄 `no-store` 之外，它仍能提供独立的传输体积收益。
- `/api/map/administrative-areas`（51 B）与 `/api/search/wiki?q=test`（14 B）返回体太小，不作为压缩证据。
- 私有对照用真实未登录的 `/api/account/push-preferences`：返回 401 `application/json`、无 `Content-Encoding`。`/api/account/profile` 在当前 main/生产不存在（404 HTML），不能作为私有 JSON 对照。

### 对照验证：证明压缩来自 nginx

在维护窗口内，临时在公开 location 内加一行，剥掉上游的 `Accept-Encoding`，再测同一接口：

```nginx
location ~ ^/api/(...公开前缀...) {
    proxy_pass http://127.0.0.1:3300;
    # 仅用于对照验证，验证后删除
    proxy_set_header Accept-Encoding "";
    gzip on;
    # ...
}
```

判定：

| 配置                                                   | 预期                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| include + 剥离上游 `Accept-Encoding`                   | 仍返回 `Content-Encoding: gzip` 与 `Vary: Accept-Encoding`，`curl --compressed` 可解析 JSON      |
| 移除 include / `gzip off` + 剥离上游 `Accept-Encoding` | 不返回 `Content-Encoding`，体积等于未压缩                                                        |
| include + 正常转发 `Accept-Encoding`                   | 若上游将来开始压缩，nginx 不会二次压缩；此时以 `Content-Encoding` 是否存在判断是否仍需要 include |

注意：

- 对照验证完成后必须删除临时的 `proxy_set_header Accept-Encoding ""`，不要把它留在生产配置里。
- 若上游已经压缩，剥离 `Accept-Encoding` 后 nginx 会自行压缩，这仍然证明 nginx 生效；如果上游压缩且 nginx 未开启 gzip，则会直接透传上游压缩体。两种情况都不要重复压缩。

## 上游压缩与 Vary

当前生产的上游（Next Route Handler）不压缩 JSON，所以 `gzip_vary on` 会为 nginx 自己压缩的响应补 `Vary: Accept-Encoding`。如果上游将来开始压缩 JSON：

- nginx 检测到 `Content-Encoding` 后不会再压缩，也不会替上游补 `Vary`。
- 如果上游没有返回 `Vary: Accept-Encoding`，CDN 可能把 gzip 版本缓存下来，再发给不支持 gzip 的客户端（或反过来），导致缓存错版本。
- 处理顺序：
  1. 优先让上游（Next/Route Handler）在压缩时补 `Vary: Accept-Encoding`。
  2. 上游无法补时，在 nginx 用 `add_header Vary Accept-Encoding always;` 追加一个 `Vary` 头；若上游已有其他 `Vary` 值（如 `rsc`），确认 CDN 会合并多个 `Vary` 头，而不是只取第一条。
  3. 若无法保证 `Vary` 正确，关闭本 location 的 gzip，让上游独占压缩与 `Vary`。

上线后定期用 `curl -sI -H 'Accept-Encoding: gzip'` 检查：出现 `Content-Encoding: gzip` 时，必须同时看到 `Vary` 含 `Accept-Encoding`。

## location 级 proxy_set_header 的继承风险

nginx 的 `proxy_set_header` 是**整体继承**：只要 location 内写了任意一条 `proxy_set_header`，server / http 级的全部 `proxy_set_header` 都不再继承。生成的 include 复制了 6 条转发头，因此：

- server 级如果还有 `Upgrade`、`Connection`、`X-Forwarded-Server`、自定义灰度头等，会在这个 location 内丢失。
- `proxy_read_timeout`、`proxy_connect_timeout`、`proxy_send_timeout` 是独立指令，按各自规则继承；如果生产只在被覆盖的 location 里配置超时，本 location 也不会自动拿到，需要显式补齐。
- 本 include 保留完整 6 条头，是为了在 server 级没有这些头时也能独立工作。

如果生产 server 级已经有统一的转发头，建议改用「只覆盖必要头」或「完全不覆盖」的写法：

```nginx
location ~ ^/api/(...公开前缀...) {
    proxy_pass http://127.0.0.1:3300;
    proxy_http_version 1.1;
    # 不写任何 proxy_set_header：完全继承 server 级
    # 若 server 级缺少 Host/X-Forwarded-For，请把公共头移到 server 级统一维护，
    # 或只在这里补最少的两条：
    # proxy_set_header Host $host;
    # proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

    gzip on;
    gzip_comp_level 5;
    gzip_proxied any;
    gzip_vary on;
    gzip_types application/json;
}
```

选择原则：

- **server 级已有完整转发头**：用上面的最小写法，避免 location 级屏蔽。
- **server 级没有转发头**：保留生成 include 的完整 6 条，或先把 6 条移到 server 级，再让本 location 只开 gzip。
- **生产有 WebSocket/Upgrade 需求**：不要把本 location 用在 `/api/*` 之外的 upgrade 路径；如必须，显式补 `proxy_set_header Upgrade $http_upgrade;` 与 `proxy_set_header Connection $connection_upgrade;`。

## 清障后接入 package.json / CI（不落盘）

`package.json` 与 `.github/workflows/ci.yml` 当前被 #128/#130/#131/#140 占用。`--check` **未接入 CI**；发布前手工执行：

```bash
node scripts/generate-nginx-cache-policy.mjs --check
```

如果运行环境不支持脚本内的 `.ts` import，改用 `pnpm exec tsx scripts/generate-nginx-cache-policy.mjs --check`。不要声称 CI 已接入。占用清理后，再考虑补以下入口（本 PR 不直接修改这两个文件）：

```diff
--- a/package.json
+++ b/package.json
@@
+    "nginx:cache-policy:check": "tsx scripts/generate-nginx-cache-policy.mjs --check",
```

上面的脚本名只有在应用这段 `package.json` 片段后才存在；未应用前请直接运行 `pnpm exec tsx scripts/generate-nginx-cache-policy.mjs --check`。

```diff
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@
+      - name: Nginx public JSON gzip include
+        env:
+          # 必须与生成物一致：根路径部署用空字符串，/v2 部署改为 /v2
+          NEXT_PUBLIC_YCT_BASE_PATH: ""
+        run: pnpm exec tsx scripts/generate-nginx-cache-policy.mjs --check
```

`tsx` 已在根 `devDependencies` 中，不需要新增依赖。接入后 CI 会在策略表或 basePath 与生成物不一致时失败。不要把 `NEXT_PUBLIC_YCT_BASE_PATH` 只放在 CI 全局环境里而不与生成物对齐，否则 `--check` 会误报。

## 合并与出包顺序

按批次协调结果，**先合 #160，再合 #157**：

1. #160 先合入策略表与验证清单（运行时零影响）。
2. #157 的 PR base 是 #160 分支，不新增 `apps/web/lib/api-cache-policy.ts`，直接使用 #160 的文件，避免 add/add 冲突；#160 合入后把 #157 retarget 到 main。
3. 出包前执行（否则指纹校验失败）：

```bash
pnpm changelog:gen
pnpm release:prepare --amend
```

4. 再按 `docs/POST_MIGRATION_DEPLOYMENT.md` 的「公开 JSON 接口 gzip include」安装并验收。

当前 `scripts/web-build-artifact.ps1` 未包含该 include（仍被 #140 占用），**构建产物不会自动携带**；部署时必须手工复制 `deploy/nginx/yct-api-cache-locations.conf`。当前也没有 `package.json`/CI 入口，`--check` 需要手动运行；等占用清理后再接入。

不要颠倒顺序；#157 的生成脚本依赖 `apps/web/lib/api-cache-policy.ts`，先合 #160 可以避免两条 PR 同时引入同一份策略表，也避免 add/add 冲突。

## 全局 gzip 审计

如果生产 nginx 在 `http` / `server` 级已经开启 `gzip_types application/json`，本 location 仍然只对公开前缀显式 `gzip on`，但私有路径会被全局配置压缩。此时需要先审计：

```bash
nginx -T | grep -n gzip
```

再对私有前缀显式关闭：

```nginx
location ~ ^/api/(admin|account|auth|materials|travel/ticketing|assistant|qq-bot|telegraph|internal)(/|$) {
    gzip off;
    # 保留原有 proxy_pass 配置
}
```

## 回滚

1. 从 `server { }` 移除 include，或把 `gzip on` 改为 `gzip off`。
2. `nginx -t && nginx -s reload`。
3. 应用侧无数据迁移、无 schema 变更。
