# yct-v2 PR #173 生产环境检查报告

- PR：#173 `feat(map)：完善 POI 子形状与路口车道，接入指路牌、公交站牌和信号灯的 3D 近景展示`
- 链接：https://github.com/LindongCityServer/yct-v2/pull/173
- 事件：`pr.updated`（触发人 beepingflijo）
- 被检提交：`0f139a4 feat(地图导航): 接入模组巡检、路口进口绑定与信号灯和车道引导`（`origin/pr-173` 尖端，区间 `4c7fdc4..0f139a4` 共 8 个提交）
- 检查时间：2026-12-27（Asia/Shanghai）
- 检查环境：Linux 沙箱，Node `v22.23.4`，pnpm `11.7.0`，`pnpm install --frozen-lockfile` 通过
- 检查方式：`pnpm -r build` 生产构建 + 全部 CI 门禁复跑 + 用 `.next/standalone` 起真实生产服务做接口冒烟；代码审查为只读
- 检查分支：`review/pr-173`（从 `origin/pr-173` 创建，未改动任何代码，工作区干净）

---

## 一、结论

**有条件通过（可合并，但发布前必须完成 3 项部署动作）。**

- 构建与门禁：`typecheck`、`pnpm -r build`、CI 全部新增/既有检查 **全部通过**（明细见第二节）。
- 生产运行态：用真实 standalone 产物起服务，对方向标志相关 **17 项接口冒烟全部通过**（鉴权、上传、去重、8MB 上限、发布/撤发布、修订冲突、路径穿越、大请求体）。
- 未发现会导致线上白屏或数据损坏的单实例缺陷；阻断级问题为 0。
- 但本 PR 新增能力对发布工序有 2 个硬前提：Nginx 12m 放行、必须单实例。任一缺失会分别导致 413 与静默丢更新。
- 打包链路：Linux 下直接运行 `.next/standalone` 已实测自包含 `sharp`（`.pnpm/sharp@0.34.5` + `@img/*`）；但 Windows 出包必须走 `scripts/web-build-artifact.ps1`，因为 zip 不保留 pnpm 符号链接，而该脚本的 sharp 探针在缺包时会静默跳过（见 M-2）。

上线前必须执行（详见第五节）：

1. 把 `location ^~ /api/admin/map/signage { client_max_body_size 12m; ... }` 合入生产 Nginx 并 `nginx -t && nginx -s reload`。
2. 确认 Web 仍为单实例部署；不要横向扩容共享同一 `.yct-data`。
3. Windows 出包使用 `scripts/web-build-artifact.ps1`，并确认解包后 `sharp` 可加载。

---

## 二、构建与门禁检查结果

| # | 检查 | 命令 | 结果 |
|---|------|------|------|
| 1 | Node 版本口径 | `pnpm engines:check` | 通过（22.23.4 ≥ 22.5.0，根包与 qq-bot 一致） |
| 2 | 类型检查（11 个工程） | `pnpm typecheck` | 通过 |
| 3 | 生产构建（standalone） | `pnpm -r build` | 通过（Next 16.2.9，输出 `.next/standalone`） |
| 4 | 地铁/物料检查链 | `pnpm metro:check` | 通过，26/26 段 |
| 5 | 方向标志/设施检查 | `pnpm map:signage:check` | 通过，54 项 |
| 6 | POI 子形状/路网 | `pnpm poi:shapes:check` | 通过，68 项 |
| 7 | 3D 拉伸 | `pnpm map:extrusion:check` | 通过 |
| 8 | 实时数据 | `pnpm navigation:live-data:check` | 通过，17/17 |
| 9 | POI 体量 | `pnpm poi:volume:check` | 通过，19/19 |
| 10 | POI 区域类型 | `pnpm poi:area-kind:check` | 通过，16/16 |
| 11 | 路线几何 | `pnpm map:route-geometry:check` | 通过，6/6 |
| 12 | 地铁查询 | `pnpm metro:query:check` | 通过，29/29 |
| 13 | 导航（含新播报用例） | `pnpm map:navigation:check` | 通过，59 项 |
| 14 | QQ 机器人 | `pnpm qqbot:test` | 通过，694/694 |
| 15 | UI 基础组件 | `pnpm ui:primitives:test` | 通过，58/58 |
| 16 | 控件清单 | `pnpm ui:controls:check` | 通过（39 页/179 文件/4280 节点） |
| 17 | 设计令牌 | `pnpm portal:tokens:check` | 通过（19 token） |
| 18 | 断点登记 | `pnpm ui:breakpoints:check` | 通过（20 值） |
| 19 | UI 计划 | `pnpm ui:plan:check` | 通过 |
| 20 | 量距 | `pnpm map:measure:check` | 通过，7/7 |
| 21 | 版本一致性 | `pnpm release:version:check` | 通过（2.34.3） |
| 22 | 发布门禁单测 | `pnpm release:gates:test` | 通过，14/14 |
| 23 | 指纹门禁 | `pnpm release:fingerprint:check` | 按设计跳过（本 PR 未改 `release-notes.json`） |
| 24 | 变更日志覆盖 | `pnpm changelog:check` | **无法验证**：沙箱无 `GH_TOKEN`（GitHub GraphQL 401）且仓库为浅克隆；CI 有 token 与 `fetch-depth: 0` |

补充：`pnpm -r build` 之后 `git status` 为空，构建未污染受版本控制的文件（CI 里 `git checkout -- apps/web/next-env.d.ts` 的还原步骤仍然有效）。

---

## 三、生产运行态冒烟（真实 standalone）

启动方式（等价生产运行方式，数据目录隔离到 `/tmp`）：

```bash
cd apps/web/.next/standalone
PORT=3311 HOSTNAME=127.0.0.1 \
YCT_ADMIN_API_TOKEN=smoke-admin-token-0123456789 \
YCT_MAP_SIGNAGE_STORE_PATH=/tmp/yct-smoke/data/signage.json \
YCT_MAP_SIGNAGE_IMAGE_DIR=/tmp/yct-smoke/images \
node apps/web/server.js
```

补充：不带 `NODE_PATH` 启动时上传链路同样返回 201（说明 Linux 产物自包含 `sharp`）；下表为完整链路结果。

结果（17/17 通过）：

| 用例 | 期望 | 实测 |
|------|------|------|
| `GET /api/map/signage` 空库 | 200，revision 0 | 200，revision 0 |
| `GET /api/admin/map/signage` 无凭据 | 401 | 401 `unauthorized` |
| `GET /api/admin/map/signage` 带 Token | 200 | 200 |
| `POST /api/admin/map/signage/upload` PNG 128×64 | 201，`imageUrl` 为 sha256 前 24 位 | 201 `/api/map/signage-images/<24hex>.png` |
| 草稿资产图片匿名访问 | 404 | 404 |
| 同图重复上传 | 200，`created:false`，同 assetId | 200，同 ID |
| HTML 伪装 PNG | 400 `invalid_signage_image` | 400 |
| 9MB 图片 | 400（应用层拒绝） | 400 |
| 发布资产（PUT revision 1） | 200，revision 2 | 200 |
| 发布后公开快照/图片 | 200、匿名可读 | 200/200 |
| 图片响应头 | `private, no-store`、`nosniff`、`same-origin` | 符合 |
| 过期 `baseRevision` PUT | 409 `map_signage_revision_conflict` | 409 |
| 撤发布后 | 匿名 404、管理员 200 | 404/200 |
| 1.6MB 请求体 PUT | 进入应用校验（400）而非 413 | 400 `invalid_map_signage_update` |
| `../package.json` 等非法图片名 | 404 | 404（3/3） |

结论：新增接口在真实产物中的鉴权、内容校验、发布/撤回、版本冲突和防穿越行为符合设计；`sharp` 解码链路可用（上传与读取均走了真实图片解码）。

---

## 四、发现的问题

> 严重级别：阻断 / 高 / 中 / 低。审查只读，未改代码。

### H-1（高，发布工序）Nginx 12m 前缀是硬前提，缺省 1m 会在应用之前 413

- 证据：[deploy/nginx/yct-root-locations.conf:22-36](deploy/nginx/yct-root-locations.conf#L22-L36) 新增 `location ^~ /api/admin/map/signage { client_max_body_size 12m; ... }`；[docs/DEPLOYMENT.md:16](docs/DEPLOYMENT.md#L16) 说明必须合入站点配置。
- 现状：仓库里没有完整 `nginx.conf`，沙箱也没有 nginx（`which nginx` 为空），无法执行 `nginx -t`。只能静态核对 `^~` 前缀不会遮蔽 `/v2` 的 307 正则（[同文件:53-59](deploy/nginx/yct-root-locations.conf#L53-L59)）。
- 复现命令（部署后；不带凭据应返回 401 才算到达应用层，413 表示前缀没生效）：

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://yct.shangxiaoguan.top/api/admin/map/signage/upload \
  -F title=验收 -F kind=place_direction -F 'file=@fixture.png;type=image/png'

head -c 1600000 /dev/urandom | base64 > /tmp/yct-signage-save-1.6mb.json
curl -s -o /dev/null -w '%{http_code}\n' -X PUT https://yct.shangxiaoguan.top/api/admin/map/signage \
  -H 'Content-Type: application/json' --data-binary @/tmp/yct-signage-save-1.6mb.json
```

- 影响范围：仅 `/admin/map-signage` 的图片上传与大批量保存（>1MB）。前端会表现为上传/保存失败，但接口没有进入应用，日志里也看不到业务错误，排查容易误判为前端问题。

### M-1（中，数据一致性）多实例并发 PUT 会静默丢失更新（不是 409）

- 证据：写入串行化只在进程内（[apps/web/lib/map-signage-store.ts:73-82](apps/web/lib/map-signage-store.ts#L73-L82) `withSignageWrite`），存储为单文件 JSON（[同文件:322-331](apps/web/lib/map-signage-store.ts#L322-L331)），校验依据是文件里的 `revision`（[同文件:84-93](apps/web/lib/map-signage-store.ts#L84-L93)）。[docs/MAP_SIGNAGE_IMPLEMENTATION.md:18](docs/MAP_SIGNAGE_IMPLEMENTATION.md#L18) 已声明多进程需外部串行化。
- 实测（两个 standalone 进程共享同一 `YCT_MAP_SIGNAGE_STORE_PATH`，各发一次 `baseRevision:1` 的 PUT，A 载荷保留资产、B 载荷清空资产）：

```
A:200
B:200
最终 revision 2 assets 0 updatedBy remote-admin-api
```

  两个请求都返回 200，A 的写入被覆盖且没有任何冲突提示。

- 复现命令（脚本化）：起两个 `node apps/web/server.js`（端口 3316/3317，同一 `YCT_MAP_SIGNAGE_STORE_PATH`），先上传一次得到 revision 1，再并发 `curl -X PUT ... --data-binary @payloadA.json & curl ... @payloadB.json &`，最后 `cat` 存储文件对比。
- 影响范围：只要出现多实例/多进程共享 `.yct-data`（含滚动发布时新旧进程短暂并存），就会出现后台保存“提示成功但数据回到旧版”的不可复现故障。单实例不受影响。

### M-2（中，打包门禁）`sharp` 探针在缺包时静默放行；Windows 出包依赖脚本物化符号链接

- 事实核对：Linux 下 `.next/standalone` 是自包含的——`node_modules/.pnpm/sharp@0.34.5` 与 `@img/*` 都在产物内，`apps/web/node_modules/sharp` 的符号链接解析后仍落在 standalone 内；实测不带 `NODE_PATH` 启动，上传仍返回 201。因此“直接运行 standalone 就 500”不成立。
- 风险点：Windows 部署包走 zip，符号链接不会保留，必须由 [scripts/web-build-artifact.ps1:552-612](scripts/web-build-artifact.ps1#L552-L612) 把真实目录复制进 staging；但 [scripts/web-build-artifact.ps1:725-739](scripts/web-build-artifact.ps1#L725-L739) 的 `Assert-YctSharpRuntimeDependency` 在 `sharp/package.json` 缺失时**直接 return**，打包不会失败，问题只在线上暴露。
- 复现（Windows 打包机，本沙箱无法执行 PowerShell，本条为静态审查结论）：把 staging 的 `apps/web/node_modules/sharp` 临时移走后再跑 `pwsh -File scripts/web-build-artifact.ps1 -SkipBuild`，脚本仍成功；解包部署后 `/api/admin/map/signage/upload` 因 `sharp` 加载失败返回 500。
- 影响范围：仅 Windows 打包路径下的标志图片上传/读取与 `/_next/image`。Linux 直接运行 standalone 不受影响。

### M-3（中，可扩展性）公共方向标志快照无缓存、无 ETag、应用层不压缩

- 证据：公开路由 `force-dynamic`（[apps/web/app/api/map/signage/route.ts:6](apps/web/app/api/map/signage/route.ts#L6)），读库走 `getPublishedMapSignageSnapshot()` → `readMapSignageSnapshot()` 全量读文件 + Zod 校验（[apps/web/lib/map-signage-store.ts:309-311](apps/web/lib/map-signage-store.ts#L309-L311)、[同文件:45-53](apps/web/lib/map-signage-store.ts#L45-L53)），没有复用图片路径那套 5s 缓存；代理层对应用路径统一 `no-store`（[apps/web/proxy.ts:15-30](apps/web/proxy.ts#L15-L30)）。
- 实测（直接写 5000 条已发布摆放的存储，2.5MB JSON，起 standalone 后连续请求）：

```
first:200 bytes:1542006 time:0.071
之后 10 次 time_total：0.050–0.055 s
Accept-Encoding: gzip → 无 Content-Encoding，仍为 1542006 字节
cache-control: no-store, max-age=0, must-revalidate（无 ETag）
```

- 复现命令：

```bash
node -e "…生成 5000 条 placements 写入 /tmp/yct-smoke/data4/signage.json…"   # 或用后台批量导入
PORT=3314 YCT_MAP_SIGNAGE_STORE_PATH=/tmp/yct-smoke/data4/signage.json node apps/web/server.js &
for i in $(seq 1 10); do curl -s -o /dev/null -w '%{time_total}\n' http://127.0.0.1:3314/api/map/signage; done
curl -s -D - -o /dev/null -H 'Accept-Encoding: gzip' http://127.0.0.1:3314/api/map/signage
```

- 影响范围：数据量越大成本线性上升。按实测线性估算，500 条量级约 5ms/150KB，可接受；模式上限是 50,000 条（[packages/schemas/src/map-signage.ts:304](packages/schemas/src/map-signage.ts#L304)），届时单次请求约 0.5s CPU + 15MB。地图每次进入都会请求该接口（[apps/web/components/map-stage.tsx:3229](apps/web/components/map-stage.tsx#L3229)）。

### M-4（中，性能）公共图片路由每次请求读盘并 SHA-256，无 ETag，`no-store` 使浏览器无法复用

- 证据：读图时对字节做完整摘要校验（[apps/web/lib/map-signage-image-metadata.ts:66-73](apps/web/lib/map-signage-image-metadata.ts#L66-L73)），每次磁盘读取（[apps/web/lib/map-signage-image-store.ts:75-99](apps/web/lib/map-signage-image-store.ts#L75-L99)），响应头固定 `private, no-store`（[apps/web/app/api/map/signage-images/[imageId]/route.ts:16-24](apps/web/app/api/map/signage-images/%5BimageId%5D/route.ts#L16-L24)），没有 ETag/Last-Modified。
- 实测（3.3MB 牌面图，匿名读取 40 次，预热解码缓存后）：`586ms / 40 次 ≈ 14.7ms/次`，响应头 `etag: null`。
- 复现命令（发布一张 3MB 左右的牌面图后）：

```bash
for i in $(seq 1 40); do curl -s -o /dev/null -w '%{time_total}\n' \
  http://127.0.0.1:3311/api/map/signage-images/<sha256前24位>.png; done
curl -sI http://127.0.0.1:3311/api/map/signage-images/<sha256前24位>.png | grep -i 'etag\|cache-control'
```
- 影响范围：3D 近景一次进入最多加载周边牌面纹理（已按 100 格裁剪），重复进入或多人访问时形成叠加磁盘 IO。撤发布即时生效是刻意设计，但可以用“短 TTL ETag + 撤销时清缓存”兼顾。

### L-1（低，测试门禁）两个新增浏览器验收脚本未接入 CI 或 package 脚本

- 证据：[scripts/checks/verify-map-signage-browser.mjs:1-17](scripts/checks/verify-map-signage-browser.mjs#L1-L17)（需外部 `PLAYWRIGHT_MODULE_PATH`），[docs/MAP_SIGNAGE_IMPLEMENTATION.md:168](docs/MAP_SIGNAGE_IMPLEMENTATION.md#L168) 仅说明手工运行；`package.json` 与 `.github/workflows/ci.yml` 均未引用。同类新脚本 `verify-poi-subshape-browser.cjs` 亦然。
- 影响范围：3D 近景、上传/导入/绑定/发布的真实浏览器路径没有自动回归，渲染类回归只能靠人工。

### L-2（低，文档）部署文档的 `.yct-data` 清单未列出标志仓储与图片目录

- 证据：[docs/DEPLOYMENT.md:374](docs/DEPLOYMENT.md#L374)、[docs/DEPLOYMENT.md:737](docs/DEPLOYMENT.md#L737) 仍只列 POI 投稿图片、RMP 草稿等；新增变量见 [.env.example:57-58](.env.example#L57-L58)。默认值都在 `.yct-data` 内，按现有“整体备份 `.yct-data`”流程不会漏；但若生产把 `YCT_MAP_SIGNAGE_IMAGE_DIR` 指到 `.yct-data` 之外，现有备份清单不会覆盖。

### L-3（低，发布流程）PR 未包含 CHANGELOG 条目，合并后 main 的变更日志门禁需补录

- 证据：[.github/workflows/ci.yml:69-75](.github/workflows/ci.yml#L69-L75) 在 push 到 main 时运行 `changelog:check`；覆盖率按“上次发布以来的已合并 PR”计算（[scripts/changelog/check.mjs:123-137](scripts/changelog/check.mjs#L123-L137)），缺失即失败；本 PR 改动清单中没有 `CHANGELOG.md`/`release-notes.json`。参考 #174 的处理方式（`4c7fdc4 docs(changelog): 补录 #174 控件清单修复`）。
- 影响范围：合并 #173 后 main 会出现一次红，直到补录；不会影响 PR 本身的门禁。

### L-4（低，部署验收）部署烟雾脚本未覆盖新公共接口

- 证据：[scripts/check-web-deployment-smoke.ps1:83](scripts/check-web-deployment-smoke.ps1#L83) 只检查 `/api/map/markers`。建议加一条 `GET /api/map/signage` 200 且 `revision` 为数字的断言，能顺带验证 `.yct-data` 权限与 JSON 仓储可读。

---

## 五、上线前检查清单

1. [ ] Nginx 合入 `location ^~ /api/admin/map/signage`（12m）→ `nginx -t && nginx -s reload`；用第四节的 curl 验证“401 而不是 413”。
2. [ ] 确认单实例；滚动发布期间不要让新旧进程同时写同一 `.yct-data`。
3. [ ] Windows 出包用 `scripts/web-build-artifact.ps1`；解包后人工确认 `apps/web/node_modules/sharp/package.json` 存在并能 `require('sharp')`（该探针缺包时会静默跳过，不能当作已检查）。
4. [ ] 备份整份 `.yct-data`（含 `map-signage-store.json`、`map-signage-images/`）；如自定义了 `YCT_MAP_SIGNAGE_IMAGE_DIR`，单独纳入备份。
5. [ ] 合并后立即补录 CHANGELOG #173，让 main 的 `changelog:check` 转绿。
6. [ ] 授权素材就绪后，用真实图片走一次“上传→草稿→发布→3D 近景→撤发布”的人工验收（浏览器脚本可按文档手工跑）。

---

## 六、无法在沙箱验证的项

| 项 | 原因 | 建议执行位置 |
|----|------|--------------|
| `nginx -t` / 实际 413 行为 | 沙箱无 nginx、无生产站点配置 | 生产服务器 |
| `scripts/web-build-artifact.ps1` 全流程 | PowerShell + 7-Zip，Linux 不可执行 | Windows 打包机 |
| `pnpm changelog:check` | 无 `GH_TOKEN`（GraphQL 401）且浅克隆 | CI（`secrets.GITHUB_TOKEN`，`fetch-depth: 0`） |
| `verify-map-signage-browser.mjs` 等浏览器验收 | 未安装外部 Playwright | 本地/专用回归机 |

以上四项均已在 CI/发布流程中有对应位置，不构成代码缺陷，但本次无法给出“已通过”的结论。
