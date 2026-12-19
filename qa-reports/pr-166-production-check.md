# yct-v2 PR #166 生产环境检查报告

- PR：[fix(map): 消除端点吸附假连接并恢复按设置容差生效 (#165)](https://github.com/LindongCityServer/yct-v2/pull/166)
- 检查人：质量与发布工程师
- 检查时间：2026-12-19
- 被检提交：`b724267`（base `ce8b5e6` = `origin/main`，mergeStateStatus `CLEAN`，PR CI `SUCCESS`）

## 一、放行结论

**建议放行（Approve），无阻断项。**

依据：

1. 用线上 `/api/map/markers` 的生产快照复算，容差 60（线上实际设置）时端点吸附假连接由 **2 条降为 0 条**，且没有新增连接。
2. 容差确实按地图设置生效：代码已无 30 格封顶，运行时把设置从 60 切到 30，同一 PR 构建的路线结果随之变化。
3. 连通性未退化（连通块数量与最大连通块节点数在 60/64/30 三档均与 main 相同），未出现断网或直线兜底。
4. 生产构建、类型检查、相关回归门禁与 CI 全部通过。

存在 2 个中等风险改进项（测试未覆盖线上真实容差 60、回归 fixture 与生产快照不一致），均不影响本次放行，建议合并后尽快跟进。

## 二、检查环境与方法

| 项 | 值 |
| --- | --- |
| 线上站点 | `https://yct.shangxiaoguan.top`，版本 `2.34.2`，buildId `20261218-130214` |
| 线上地图设置 | `/api/map/spatial-profile`：`roadTiming.junctionSnapTolerance = 60`（updatedAt `2026-10-30T06:49:52.738Z`） |
| 线上地图快照 | `/api/map/markers`：1035 个标记，`snapshot.fetchedAt = 2026-12-19T06:12:40.369Z` |
| PR 代码 | `origin/pr-166`（`b724267`），独立 worktree 检出，未改动工作区 |
| 生产构建 | `pnpm --filter @yct/web build`（Next.js 16.2.9 production），BUILD_ID `acvzKIlNP0N_XOMKynT8O` |
| 生产运行 | `next start -p 3300`，注入线上 markers 快照与线上 spatial-profile（容差 60），`/map` 返回 200 |
| 对照基线 | `origin/main`（`ce8b5e6`）同一快照、同一容差下的连接与路线结果 |

> 说明：PR 尚未部署到线上，无法直接在公网观察修复后行为。因此以“PR head 的生产构建 + 线上真实数据/设置”作为生产环境检查；线上部署实例仅用于核对设置、快照与同路径导航结果。连接级结论来自与生产相同的 `buildRoadRouteGraph` / `collectMapRoadConnectionProjections` 函数复算，未做人工地图目视走查。

生产快照中参与路网的道路标记共 **120** 个：

- 100 个 `road-endpoints-*` 点组（84 个 `LineString`，坐标数 2–17；16 个 `MultiPoint`）；
- 10 个上游 `LineString` 道路；
- 10 个本地已发布 POI 道路（含本次假连接目标「兴东隧道」）。

判定“假连接”的口径：`terminus_snap` 连接距离 > 30，且目标道路上实际最近接入距离 < 连接距离 / 2（即“近处有接入点却被跳过，反而吸附到远处中段”）。

## 三、证据

### 3.1 端点吸附假连接（生产快照，main vs PR）

| 容差 | main 连接数 | main 假连接 | PR 连接数 | PR 假连接 | 被删 / 新增 | 最大吸附距离 |
| --- | --- | --- | --- | --- | --- | --- |
| 60（线上实际） | 237 | 2 | 234 | **0** | 3 / 0 | 55.90 → 55.90 |
| 64（PR 描述假设） | 238 | 2 | 235 | **0** | 3 / 0 | 61.00 → 61.00 |
| 30（历史止血口径） | 217 | 0 | 216 | 0 | 1 / 0 | 29.18 → 29.18 |

容差 60 下被删除的 3 条连接：

| 源 → 目标 | 连接距离 | 目标道路最近接入距离 | 判定 |
| --- | --- | --- | --- |
| 市府大路 → 兴东隧道 | 33.41 | 8.24 | 假连接（近处端点因 `nearTargetTerminus` 被跳过，改吸中段） |
| 丰兴路 → 兴东隧道 | 33.52 | 8.67 | 假连接（同上） |
| 河沿路 → 兴岛路 | 28.24 | 7.36 | 冗余吸附（已有更近端点接入点） |

诊断结果与 #165 描述的成因一致：以「市府大路」终点 (670, -530) 对「兴东隧道」投影，`poi-local_poi_...:10` 在 **8.24 格**处命中目标端点（`endIsRoadTerminus = true`，按规则跳过），而原实现转而吸附到 `:9` 段的 **33.41 格**中点；PR 规则以“同一目标道路被跳过接入距离 × 2 + 2 格”拒绝，假连接消失。容差 64 时同样的两条也被移除，最大吸附 61.00 ≤ 64，说明“撤销 30 格封顶”已生效。

### 3.2 容差按设置生效

- `apps/web/lib/map-road-geometry.ts` 中已无 30 格封顶，唯一的 `Math.min(tolerance, 2)` 是端点越线容差（第 163 行），与设置容差无关。
- 生产快照构图时 `graph.junctionSnapTolerance` 等于传入设置；线路由器在 30/60 两档结果不同：
  - 远航路 → 冰雪大马路：`3574.59`（30）vs `3741.93`（60）
  - 翠竹大街 → 南环路：`11135.16`（30）vs `11120.74`（60）
- 本地生产服务端切换设置后立即生效（同一构建、同一快照）：
  - 设置 60：`/api/map/navigation-plan` 返回 `3806.41`
  - 设置 30：同一请求返回 `3820.83`
  - `/api/map/spatial-profile` 同步返回切换后的值，重复请求稳定复现。

### 3.3 连通性与路线回归（生产快照）

连通块（main 与 PR 完全一致）：

| 容差 | 连通块数 | 最大连通块节点数 |
| --- | --- | --- |
| 60 | 4 / 4 | 632 / 639 |
| 64 | 4 / 4 | 633 / 640 |
| 30 | 6 / 6 | 606 / 630 |

14 组 OD（引擎级，容差 60）：13 组与 main 完全一致；唯一变化是「青年大街 → 河沿路」`7154.74`（28 段）→ `7181.93`（32 段），+27.19 格（+0.38%），仍是沿真实路网的可达路线，无断网、无直线兜底。

HTTP 层线上与 PR 构建对照（生产快照、容差 60）结果一致，未观察到用户可见差异：

| 起终点 | 线上 2.34.2 | PR 生产构建 |
| --- | --- | --- |
| (998,-328) → (1010,-328) | 19.80 | 19.80 |
| (-241,2559) → (514.1,5367.38) | 3806.41 | 3806.41 |
| (-1080,-6020) → (1011.36,-322.92) | 7697.13 | 7697.13 |
| (670,-530) → (671.77,-521.95) | 8.24 | 8.24 |

### 3.4 构建与门禁

在 PR worktree（Node v22.23.4、pnpm 11.7.0）实际执行：

| 命令 | 结果 |
| --- | --- |
| `pnpm map:route-geometry:check` | 5/5 通过（约 6.5s） |
| `pnpm map:navigation:check` | 49/49 通过 |
| `pnpm map:route-plan:check` | 5/5 通过 |
| `pnpm route:visual:check` | 5 项通过 |
| `pnpm map:measure:check` | 通过 |
| `pnpm changelog:check` | 通过 |
| `pnpm ui:plan:check` / `portal:tokens:check` / `ui:breakpoints:check` / `ui:controls:check` | 全部通过 |
| `pnpm typecheck` | 通过 |
| `pnpm --filter @yct/web build` | 通过（BUILD_ID `acvzKIlNP0N_XOMKynT8O`） |
| GitHub Actions（PR #166） | `SUCCESS` |

## 四、问题清单

### P1【中】回归测试未覆盖线上真实容差 60，PR 描述与线上设置不符

- 证据：`scripts/checks/verify-map-route-geometry.ts:32-33` 只定义 `SAFE_SNAP_DISTANCE = 30`、`JUNCTION_SNAP_TOLERANCE = 64`；高容差断言只在 64 下执行（`:154`、`:236`），30 只做“距离不超过 30”的对照（`:225`）。PR 正文写“生产 `roadTiming.junctionSnapTolerance = 64`”，而线上 `/api/map/spatial-profile` 当前返回 **60**。
- 影响：CI 不会覆盖真实生产容差；若后续数据在 60 档产生新假连接，测试仍可能通过。本次已在 60 档人工复算通过（假连接 2→0）。
- 建议：把容差参数化（至少 60 与 64 双档），或直接读取生产 profile 生成断言。

### P2【中】回归 fixture 与生产快照不一致，未覆盖本次生产实际假连接

- 证据：`scripts/checks/fixtures/lindong-road-network.ts:1-10` 声明来源为公网 `custom.markers.js`（1010 标记 / 415 道路点 / 102 条多点道路），仅包含上游道路点；生产快照参与路网的是 **120** 条（100 个 `road-endpoints-*` 点组、10 条上游 `LineString`、10 条本地 POI 道路），并包含 admin override 后的几何。
- 影响：本次生产实测的两条假连接目标都是「兴东隧道」，该道路 **不在 fixture 中**，现有回归无法拦截这一案例；fixture 的 OD 基线也与生产快照有偏差，例如「市府大路 → 文化街」3130.74 vs 生产 3173.48、「翠竹大街 → 南环路」10765.20 vs 生产 11120.74（最大约 3.3%）。
- 建议：用 `/api/map/markers` 的生产快照（含 override 与本地 POI）生成/更新 fixture，至少补充「兴东隧道」这一真实假连接案例。

### P3【低】PR 描述中的容差 30 连接总数与当前实测不符

- 证据：PR 表格写“容差 30（止血）连接总数 160”，当前 fixture 与最终代码实测为 **145**（`main` 与 PR 均为 145，无差异）；容差 64 的 169、24 条 >30 与实测一致。
- 影响：仅文档准确性，可能来自中间提交阶段的测量。建议校正描述，避免后续以错误基线判断“止血口径”。

### P4【低】新检查未纳入发布构建门禁

- 证据：根 `package.json:12` 的 `build` 只包含 `ui:plan`、`portal:tokens`、`ui:breakpoints`、`map:measure`、`changelog`，未包含新增的 `map:route-geometry:check`（脚本定义在 `package.json:36`，CI 步骤在 `.github/workflows/ci.yml:47-48`）。
- 影响：`pnpm build` / `web:artifact` 打包流程不会执行该回归，只能依赖 CI 或人工。建议加入根 `build` 或发布 checklist。

### P5【低】修复带来的轻微路线变化需地图侧知悉

- 证据：生产快照引擎级「青年大街 → 河沿路」7154.74 → 7181.93（+27.19 格，+0.38%，28 → 32 段）。这是删除「河沿路 → 兴岛路」冗余 28.24 格吸附后的替代路径，仍连通；HTTP 层未观察到差异。
- 影响：可接受，但建议地图数据维护方确认该绕行符合预期。

### P6【提示】生产上游标记源与公网文件不一致，需运维核实

- 证据：线上快照中 `unmined-marker-*` 仅 668 个，而当前公网 `https://map.shangxiaoguan.top/custom.markers.js` 解析出 1010 个标记（419 个道路点）；fixture 基于公网版本。
- 影响：本次检查已直接使用线上快照，结论不受影响；但这会持续放大 fixture 与生产数据的偏离，且可能说明生产侧存在缓存/源地址差异。建议运维核实生产抓取链路（非本 PR 引入）。

### 补充提示：规则为启发式阈值

新增规则为“候选吸附距离 > 最近被跳过接入距离 × 2 + 2 格则拒绝”（`apps/web/lib/map-road-geometry.ts:243-248`）。生产快照上 30 档仅比 main 少 1 条冗余连接，60 档无额外断网；但在密集折返路网仍可能误删合法连接，建议后续给被拒连接加可观测日志或指标。

## 五、跟进建议（非阻断）

1. 合并后补充容差 60 的回归（P1），并把生产快照纳入 fixture（P2）。
2. 将 `map:route-geometry:check` 纳入根 `build` 或发布 checklist（P4）。
3. 校正 PR 描述中的 64 / 160 两个数字（P1、P3）。
4. 运维核实生产标记源 668 vs 公网 1010 的差异（P6）。
5. 地图侧确认「青年大街 → 河沿路」+27.19 格的路线变化（P5）。

## 六、复现命令

```bash
# 生产设置与快照
curl -s https://yct.shangxiaoguan.top/api/map/spatial-profile
curl -s https://yct.shangxiaoguan.top/api/map/markers -o /tmp/prod-markers.json

# PR 代码
git fetch origin '+refs/pull/166/head:refs/remotes/origin/pr-166'
git worktree add /tmp/pr166 origin/pr-166 --detach
cd /tmp/pr166 && pnpm install --frozen-lockfile

# 门禁
pnpm map:route-geometry:check
pnpm map:navigation:check
pnpm map:route-plan:check
pnpm route:visual:check
pnpm typecheck
pnpm --filter @yct/web build

# 生产构建 + 线上快照/设置运行
cd apps/web && YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH=/tmp/prod-snapshot.json \
  YCT_MAP_SPATIAL_PROFILE_STORE_PATH=/tmp/prod-profile.json \
  NODE_ENV=production ./node_modules/.bin/next start -p 3300

curl -s http://127.0.0.1:3300/api/map/spatial-profile
curl -s "http://127.0.0.1:3300/api/map/navigation-plan?o=-241,2559&d=514.1,5367.38&tm=walk&op=walk-direct"
```

> 检查过程只读：团队工作区 `git status` 为空，所有验证在 `/tmp` 独立 worktree 内完成。
