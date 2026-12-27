# PR #173 生产环境检查报告

- 仓库：`LindongCityServer/yct-v2`
- PR：<https://github.com/LindongCityServer/yct-v2/pull/173>「feat(map)：完善 POI 子形状与路口车道，接入指路牌、公交站牌和信号灯的 3D 近景展示」
- 被检分支：`refs/pull/173/head` = `6956681`（rebased 于 `main` = `acb49b9`）
- 检查时间：2026-12-27
- 检查环境：沙箱 Node v22.23.4 / pnpm 11.7.0，PR head 独立 worktree + `next build` standalone 产物

---

## 一、结论（先看这里）

1. **PR #173 目前不可能有"线上表现"，因为它没有上线。**
   `git merge-base --is-ancestor pr173 origin/main` 返回否，`main` 中 `map-signage` 相关文件数为 0；线上 `https://yct.shangxiaoguan.top/api/health` 返回 `releaseVersion=2.34.3`、`buildId=20261220-150029`，新增接口 `GET /api/map/signage` 线上为 **404**。线上跑的是合并前代码。
2. **本沙箱没有生产服务器与后台凭据**（无 SSH 私钥、无生产 `.env`、`gh` 无 token），只能对公网接口做外部探测；因此"Nginx 413/401 实测、真实后台上传、3D 近景真实画面"均**无法在线上验证**，不能给出线上功能结论。
3. 改用**生产模式等价验证**（`next build` + standalone + `node server.js`）：类型检查通过，新增回归 **104 项全绿**（68 + 36），构建成功，发版门禁除"沙箱无 GH_TOKEN"外全部通过；上传/发布/撤回/鉴权/尺寸限制等接口行为与设计一致。
4. **发布前有 1 个必须人工完成的阻断项**：Nginx 需为 `/api/admin/map/signage/upload` 放宽 `client_max_body_size` 到 12m，否则 >1MB 的标牌图在进入应用前就被 413 拦截。另有 2 项高风险（原生模块平台绑定、全量快照无缓存）需在上线前确认。

---

## 二、生产环境事实（线上实测）

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 站点可用 | `curl -s https://yct.shangxiaoguan.top/api/health` | `200`，`releaseVersion=2.34.3`，`buildId=20261220-150029` |
| 新增公开接口是否已上线 | `curl -o /dev/null -w '%{http_code}' .../api/map/signage` | **404**（未部署） |
| 既有地图接口基线 | `.../api/map/markers` | `200`，1038 个标记，`meta.sourceStatus=ready`，585KB |
| 瓦片提供方 | `.../api/map/tile-providers` | `200` |
| 地图页基线 | 无头 Chrome 打开 `/map` | 正常渲染，标记面板 978 项，瓦片/3D 底图正常 |
| PR 与 main 关系 | `git merge-base --is-ancestor pr173 origin/main` | 否（未合并） |

结论：线上健康，但与 PR 无关；**线上 404 是新接口未发布的直接证据**，不能用来评价 PR 的功能与质量。

---

## 三、生产模式等价验证（沙箱内，PR head）

### 3.1 静态门禁

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 依赖安装 | `pnpm install --frozen-lockfile` | 成功（lockfile 一致） |
| 类型检查 | `pnpm -r typecheck` | 11/12 包通过，`apps/web` 通过 |
| POI 子形状/路网回归 | `pnpm poi:shapes:check` | **68/68 通过** |
| 标志与 3D 近景回归 | `pnpm map:signage:check` | **36/36 通过** |
| 生产构建 | `pnpm --filter @yct/web build` | 成功，编译 33.2s，59 个静态页，`WEBBUILD_EXIT=0`，无 error |
| 设计/版本门禁 | `ui:plan` `portal:tokens` `ui:breakpoints` `map:measure` `release:version` `ui:controls` `release:fingerprint` | 全部通过 |
| 变更日志门禁 | `node scripts/changelog/check.mjs` | **失败**：沙箱无 `GH_TOKEN` 且浅克隆，属环境限制，非 PR 缺陷 |

构建产物核对：`apps/web/.next/standalone` 197MB；新增 4 条路由均进入产物（`/api/map/signage`、`/api/admin/map/signage`、`/api/admin/map/signage/upload`、`/api/map/signage-images/[imageId]`）；`sharp` 以相对软链 + `@img/sharp-linux-x64` 平台包形式存在。

### 3.2 运行时接口矩阵（standalone，`PORT=3310`，隔离 `YCT_RUNTIME_ROOT`）

| 用例 | 期望 | 实测 |
| --- | --- | --- |
| `GET /api/health` | 200 | 200 |
| `GET /api/map/signage`（空库） | 200 + 空快照 | 200，`revision:0`，8ms |
| `GET /api/admin/map/signage` 无凭据 | 401 | 401 |
| `POST /api/admin/map/signage/upload` 无凭据 | 401（文档验收口径） | 401 |
| 上传 640×320 PNG（带凭据） | 201 | 201，`imageUrl=/api/map/signage-images/<24hex>.png`，61ms（5.6MB 图） |
| 上传 70×40 PNG | 201（下限 64×32） | 201 |
| 上传 9MB | 400 | 400 `invalid_signage_image` |
| 声明 `image/png` 实为 JPEG | 400 | 400 |
| 草稿图片匿名访问 | 404 | 404 |
| 草稿图片带管理凭据 | 200 + `private, no-store` | 200 + `private, no-store` |
| `PUT /api/admin/map/signage` 发布 | 200、`revision` 递增 | 200，`revision=3` |
| 重复提交同一 `baseRevision` | 409 | 409 |
| 发布后图片匿名访问 | 200 | 200，`Content-Type: image/png`，`X-Content-Type-Options: nosniff` |
| `/api/map/signage` 发布后 | 含 published 资产/摆放 | 200，`revision:3` 含已发布记录 |
| 3D 模式触发 | 仅 3D 透视下请求一次 | `/map?map3d=1` 下确实只请求 1 次 `/api/map/signage` |

### 3.3 图片热路径性能（生产产物实测）

- 5.6MB PNG：上传解码 61ms；公开读取 **12–32ms/次**（每次请求都整文件读盘 + sha256 校验），20 并发合计 0.31s。
- 响应头 `Cache-Control: private, no-store`，浏览器与 CDN 均不缓存，每次进入 3D 近景都会重新下载并重算摘要。按 6 块牌 × 双面 × 数百 KB–MB 估算，单次近景带宽/CPU 随牌面数量线性增长。

### 3.4 用线上真实数据做兼容性校验

将线上 `GET /api/map/markers` 的 **1038 条真实几何**逐条喂给 PR 的 `mapGeometrySchema`（`packages/schemas/src/map.ts`）：

- 通过 **1032** 条；失败 **6** 条，均为 `type=MultiPoint` 且 `coordinates: []`：
  `transit-line-bus:51:V105路`、`transit-line-coach:0/1/2/7/8:...`。
- 说明：这 6 条在 PR 之前同样不合规（旧 schema `MultiPoint` 要求 ≥2），PR 把下限放宽到 1 仍未覆盖空数组；该 schema 目前只用于"投稿写入"，不用于标记读取路径，因此**不会**导致线上 500，但属既有脏数据，建议在生产数据侧过滤。

---

## 四、发布风险清单

| 级别 | 问题 | 证据（PR head `6956681`） |
| --- | --- | --- |
| **阻断** | 必须在站点 Nginx 合入 upload 的 12m 限制并 reload，否则 >1MB 标牌图直接 413；该配置不会随应用包下发 | [deploy/nginx/yct-root-locations.conf#L22-L34](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/deploy/nginx/yct-root-locations.conf#L22-L34)、[docs/DEPLOYMENT.md#L16-L24](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/docs/DEPLOYMENT.md#L16-L24) |
| **高** | `sharp`/`@resvg` 以原生模块外置（`serverExternalPackages`），standalone 中携带的是**构建机平台**二进制（本次为 linux-x64）。CI 在 ubuntu 构建、生产在 Windows（`C:/wwwroot`），若误用 CI 产物发布，图片上传与解码会在运行时失败 | [apps/web/next.config.mjs#L32-L33](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/apps/web/next.config.mjs#L32-L33)；产物 `node_modules/.pnpm/@img+sharp-linux-x64@0.34.5/...` |
| **高** | `GET /api/map/signage` 一次性下发**全站**已发布快照（assets + placements + junctions，无按世界/分页/ETag），3D 透视一进入就拉取；牌面与路口数据增长后首屏成本线性上升，且无 `If-None-Match` 复用 | [apps/web/app/api/map/signage/route.ts#L8-L28](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/apps/web/app/api/map/signage/route.ts#L8-L28)、[apps/web/components/map-stage.tsx#L3224-L3245](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/apps/web/components/map-stage.tsx#L3224-L3245) |
| 中 | 公开图片强制 `private, no-store`，每次近景重复下载 + 全量 sha256；带宽与 CPU 随访问量放大（实测 12–32ms/次/图） | [apps/web/app/api/map/signage-images/[imageId]/route.ts#L16-L24](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/apps/web/app/api/map/signage-images/%5BimageId%5D/route.ts#L16-L24)、[apps/web/lib/map-signage-image-store.ts#L83-L99](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/apps/web/lib/map-signage-image-store.ts#L83-L99) |
| 中 | 版本号仍为 `2.34.3`，发布后 `/api/health` 的 `releaseVersion` 不变，只能靠 `buildId` 区分是否包含本 PR，回滚与"是否已上线"判断容易出错 | [package.json#L5](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/package.json#L5)、线上 `/api/health` 实测 |
| 中 | 浏览器端验收（Playwright + Edge，覆盖上传/导入/保存/发布）只写在文档，未接入 CI；当前仅靠人工执行，易漂移 | [docs/MAP_SIGNAGE_IMPLEMENTATION.md#L140](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/docs/MAP_SIGNAGE_IMPLEMENTATION.md#L140) |
| 低 | 写路径为**进程内**串行化 + 5s TTL 快照缓存；文档记录线上当前为单进程，故可用；一旦扩到多进程/集群会出现更新丢失与最长 5s 的撤回延迟 | [apps/web/lib/map-signage-store.ts#L54-L75](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/apps/web/lib/map-signage-store.ts#L54-L75)、[docs/ANALYTICS_PLAN.md#L423-L426](file:///workspace/yct-v2-z03j8sqo/docs/ANALYTICS_PLAN.md#L423-L426) |
| 低 | 仅"资产写入失败"会清理图片；删除/归档资产不回收图片文件，`map-signage-images` 目录只增不减 | [apps/web/lib/map-signage-image-store.ts#L60-L72](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/apps/web/lib/map-signage-image-store.ts#L60-L72) |
| 低 | 公开契约扩展：`MultiPoint` 下限 2→1、新增 `MultiLineString` 与 `shapeMeta`；仓内消费方已有回归，但下游（ldpass、第三方调用 `/api/v1/public/map/markers`）需同步确认 | [packages/schemas/src/map.ts#L83-L110](https://github.com/LindongCityServer/yct-v2/blob/695668121141c427975ff539501089498e82f31c/packages/schemas/src/map.ts#L83-L110) |

---

## 五、上线验收清单（建议照此执行）

1. 合入 Nginx 片段后：`curl -s -o /dev/null -w '%{http_code}\n' -X POST https://yct.shangxiaoguan.top/api/admin/map/signage/upload -F title=t -F kind=place_direction -F 'file=@x.png;type=image/png'` → 必须是 **401**（到达应用层），出现 **413** 说明限制未生效。
2. 带管理凭据上传 ≤8MB 真实标牌图 → **201**，返回 `imageUrl` 形如 `/api/map/signage-images/<24 位 sha256>.png`。
3. 发布后：匿名 `GET` 该 `imageUrl` → **200**；取消发布后 ≤5s 再取 → **404**。
4. `curl -s https://yct.shangxiaoguan.top/api/health` 记录新 `buildId`（`releaseVersion` 不会变），作为"是否已上线/回滚点"的依据。
5. 3D 近景目视：进入 `/map?map3d=1`，确认牌面出现、贴图正常、点击可命中；同时确认首屏 `Network` 中 `/api/map/signage` 与图片请求量在可接受范围。
6. 备份/回滚：`.yct-data/map-signage-store.json` 与 `.yct-data/map-signage-images/` 已在现有 `.yct-data` 备份范围内，回滚旧版本时保留这两个路径即可（旧版本不会读取，但不要删除）。

---

## 六、本次未能验证的内容及原因

| 未验证项 | 原因 |
| --- | --- |
| 线上真实 3D 近景画面（牌面/站牌/信号灯） | PR 未部署；沙箱内生产模式复现时上游瓦片（`ld.cmsy.xyz`）与玩家接口不可达，`/api/map/markers` 返回 502，地图处于"地图数据暂不可用"降级态 |
| Nginx 413/401 实测 | 沙箱无生产 Nginx 与站点配置权限 |
| 线上真实后台上传/发布 | 无管理凭据（仅能用本地注入的测试 token） |
| `changelog:check` 完整结论 | 沙箱无 `GH_TOKEN`，无法读取 PR 元数据 |
| Windows 目标产物 | 沙箱为 Linux，只能验证 linux-x64 原生模块链路 |

---

## 七、给发版的一句话建议

PR 自身的门禁与接口行为质量达标，可以进入发布流程；**但"线上验收"必须等真正部署之后再执行第五节清单**，且部署时务必先落 Nginx 12m 配置、确认构建机与生产平台一致（Windows），并用新 `buildId` 作为上线/回滚判据。
