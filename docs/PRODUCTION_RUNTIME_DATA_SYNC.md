# 生产端运行时数据同步（本地测试环境）

更新时间：2026-12-10

> 相关：[地图空间与路线规划架构](MAP_SPATIAL_ROUTING_ARCHITECTURE.md)、[管理员远程批量接口](ADMIN_REMOTE_API.md)、[部署说明](../.deploy/web/DEPLOYMENT.md)

## 1. 为什么需要同步

本地 `apps/web/.yct-data` 中的地图空间设置、交通数据修订和班次修订是历史运行时快照，
不属于 Git 仓库。生产端后续可能调整过：

- `map-spatial-profile-store.json` 里的道路吸附容差、默认限速、票价等地图空间设置；
- 交通数据修订（线路站序、站点与地图标记点的绑定、运营状态）；
- 班次修订（服务、行程、首末班与区间用时）。

本地快照落后时，地图导航会表现为：

- 原本能沿道路规划的地点退化成“直线估算”；
- 打车方案消失、公交/地铁候选变少；
- 站点绑定到旧标记点或不再存在的标记点。

## 2. 同步内容

`scripts/sync-production-runtime-data.mjs` 通过本地 Web 服务的后台接口完成同步，
与管理员页面操作完全一致（导入 → 提交 → 审核 → 发布）：

| 数据          | 来源                                                                           | 写入方式                                   |
| ------------- | ------------------------------------------------------------------------------ | ------------------------------------------ |
| 地图空间设置  | 生产端 `GET /api/map/spatial-profile`                                          | 本地 `PUT /api/admin/map/spatial-profile`  |
| 交通线路/站点 | 本地服务从 `YCT_LEGACY_DATA_REMOTE_BASE_URL`（默认生产端 `/data`）读取旧数据源 | 本地导入新修订、归档生产端未公开线路、发布 |
| 班次          | 本地服务读取当前班次数据源                                                     | 本地导入新修订、发布                       |

同步脚本只读生产端公开接口和公开旧数据文件，**不会写生产端**。
每次运行都会在本地创建新的交通/班次修订并发布，旧修订保留用于追溯。

## 3. 使用方法

前置条件：本地 Web 服务已启动（默认 `http://127.0.0.1:3300`），且
`YCT_LOCAL_ADMIN_AUTH_ENABLED` 未被关闭（仅回环地址可用管理员 Token 登录弹窗或保留的本地管理员接口）。

```bash
# 先看差异，不写入
node scripts/sync-production-runtime-data.mjs --dry-run

# 同步地图空间设置 + 交通 + 班次
node scripts/sync-production-runtime-data.mjs

# 只同步地图空间设置（修复吸附容差导致的路网断裂）
node scripts/sync-production-runtime-data.mjs --skip-transit --skip-schedules
```

可选参数：

- `--local-base <url>`：本地服务地址，默认 `http://127.0.0.1:3300`；
- `--production-base <url>`：生产端地址，默认 `https://yct.shangxiaoguan.top`；
- `--skip-profile` / `--skip-transit` / `--skip-schedules`：跳过对应数据；
- `--dry-run`：只读取和对比，不写本地数据。

## 4. 安全边界

- 运行前请备份 `apps/web/.yct-data`（尤其是 `map-spatial-profile-store.json`、
  `transit-data-store.json`、`travel-schedule-revision-store.json`、`map-marker-public-snapshot.json`）；
- 同步会通过本地后台写入审计事件并创建新的修订版本，不要在共享或生产环境执行；
- 本地管理员入口（管理员 Token 登录弹窗 / 保留的本地管理员接口）仅回环地址可用，不要为此开放公网访问；
- 生产端“已发布”线路/班次可能落后于其旧数据源：脚本会以生产端**公开线路集合**为准归档
  本地多出来的线路，但班次的服务分组仍可能与生产端手工调整后的修订不同。

## 5. 验证

同步完成后：

1. 刷新地图页面，重新打开路线规划；
2. 确认“步行直达”显示“沿道路估算”而不是“直线估算”；
3. 对比本地与生产端公开数据：

```bash
node scripts/sync-production-runtime-data.mjs --dry-run
```

输出的“公开数据核对”应显示本地与生产端公开线路集合一致。

## 6. 已知边界

- 生产端后台的私有修订（例如未通过公开接口暴露的手工调整）无法通过公开接口完整拉取；
  需要 100% 复刻生产端已发布数据时，应在生产后台导出或使用受 Token 保护的
  `/api/admin/remote/batch` 读取后人工核对。
- 本地 POI 的 2.5D 高度数据（`spatial.defaultY`）可能与生产端不同，导航已对
  “POI 高度与道路默认高度不一致”做接入回退，见下方说明。
