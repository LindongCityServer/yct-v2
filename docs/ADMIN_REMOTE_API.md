# 管理员远程批量管理接口

更新时间：2026-12-09

> 状态：已落地（初版）。范围：POI、实体翻译、行政区划、地图设置、线路、班次。
> 入口：`POST /api/admin/remote/batch`；目录：`GET /api/admin/remote/batch`。
> 相关：[管理员测试说明](ADMIN_TESTING.md)、[部署说明](DEPLOYMENT.md)。

## 1. 它是什么

后台页面已有的 `/api/admin/**` 写接口需要临东通登录 Cookie，脚本、CI、远程运维工具不方便直接使用。
远程批量接口提供一个**受 Token 保护的统一入口**：一次请求按顺序执行多条后台操作，内部仍然调用原有
`/api/admin/**` 路由，因此参数校验、工作流、版本、审计事件和页面操作完全一致，不存在第二套写库逻辑。

初版只开放以下资源前缀（白名单之外一律 400）：

| 资源 id                | 覆盖能力                                     | 允许的路径前缀                                                                                                                                                               |
| ---------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pois`                 | POI 列表、旧标记点改名/改分类/归档、投稿审阅 | `/api/admin/map/legacy-markers`、`poi-submissions`、`poi-categories`、`poi-conflict-decisions`、`poi-submission-image-reviews`、`poi-station-bindings`、`poi-category-icons` |
| `translations`         | 实体翻译读写                                 | `/api/admin/entity-translations`                                                                                                                                             |
| `administrative-areas` | 行政区划新增/修改/状态                       | `/api/admin/map/administrative-areas`                                                                                                                                        |
| `map-settings`         | 地图空间设置读取/保存                        | `/api/admin/map/spatial-profile`                                                                                                                                             |
| `routes`               | 交通线路、站点、数据集流程                   | `/api/admin/transit`                                                                                                                                                         |
| `schedules`            | 班次修订、班次增删改、发布                   | `/api/admin/travel/schedule-revisions`                                                                                                                                       |

> 线路与班次的大部分写操作都要求先有 `revisionId`。典型流程：先 `GET` 列表拿到修订 id，再用
> `POST .../submit`、`POST .../publish` 推进状态；批量接口按数组顺序执行，可以一次完成「读 id → 写入 → 提交」。

## 2. 认证

### 2.1 后台自助生成 Token（推荐）

打开 `/admin/api-tokens`：

- 每个管理员可以生成、查看、撤销**自己**的 Token；
- 超级管理员可以切换「全部管理员」，查看、替其他管理员生成、撤销其他管理员的 Token；
- Token 明文只在创建响应/页面提示中显示一次，仓储只保存 SHA-256 哈希，列表只显示前缀；
- 有效期可选 7 / 30 / 90 / 365 天或永不过期；
- 撤销立即生效；Owner 被停用或删除后，个人 Token 不再通过鉴权。

> 本地开发还可在 `/account` 通过“管理员 Token 登录”弹窗，用个人 Token 换取 Token 创建者账号的本地浏览器会话（仅 `development` + 本地管理员开关；全局 Token 不接受；登录后按正常已登录用户处理，用于绕过本机无法完成临东通回调的限制）。本地仓储查不到时，开发服务器会只读调用生产 `GET /api/admin/api-tokens` 校验生产个人 Token；`viewer` 现在会附带 Token Owner 自己的 `serverAccountName` / `serverAccountVerified`（来自生产 `YctUserLink`，只返回给本人），用于把 LDpass 账号对应到真实游戏账号。该字段尚未部署到旧生产时：super_admin 仍会读 `GET /api/admin/memberships` 的完整绑定快照，普通 admin 暂时回退 Token 所有者用户名。Token 本身不写入本地仓储；该能力不改变远程接口鉴权。详见 [ADMIN_TESTING.md](./ADMIN_TESTING.md) §1.1。

个人 Token 格式为 `yct_admin_<随机串>`，同样通过以下任一请求头传递：

```http
Authorization: Bearer <token>
```

```http
x-yct-admin-api-token: <token>
```

### 2.2 全局引导 Token（可选）

`YCT_ADMIN_API_TOKEN` 仍保留为运维/引导用途，未配置时不影响后台个人 Token：

```dotenv
YCT_ADMIN_API_TOKEN=<long-random-admin-api-token>
YCT_ADMIN_API_TOKEN_STORE_PATH=.yct-data/admin-api-tokens.json
```

校验规则：

- 未携带 Token：仍按原有临东通登录会话校验，后台页面可以直接调用；
- 携带个人 Token 或全局 Token 但无效 / 过期 / 已撤销：返回 `401 invalid_admin_api_token`；
- 个人 Token 的 Owner 已不是有效管理员：返回 `403 api_token_owner_forbidden`；
- 全局 Token 权限等价于超级管理员；个人 Token 继承 Owner 当前的管理员权限，Owner 是普通管理员
  时仍受「只有超级管理员可以管理管理员成员/其他管理员 Token」等既有权限限制；
- Token 不会改变现有 `YCT_INTERNAL_TASK_TOKEN` 的用途。

生产环境必须通过 HTTPS 访问，并只在可信运维环境保存 Token；不要把 Token 写进前端代码、截图或日志。

## 3. 请求与响应

```http
POST /api/admin/remote/batch
Content-Type: application/json
Authorization: Bearer <token>

{
  "dryRun": false,
  "operations": [
    { "method": "GET", "path": "/api/admin/map/poi-submissions?status=published" },
    { "method": "POST", "path": "/api/admin/entity-translations", "body": { "...": "..." } }
  ]
}
```

响应：

```jsonc
{
  "ok": false,
  "dryRun": false,
  "summary": { "total": 2, "succeeded": 1, "failed": 1 },
  "results": [
    {
      "index": 0,
      "method": "GET",
      "path": "/api/admin/map/poi-submissions?status=published",
      "resource": "pois",
      "status": 200,
      "ok": true,
      "body": { "items": [] },
      "durationMs": 42,
    },
    {
      "index": 1,
      "method": "POST",
      "path": "/api/admin/entity-translations",
      "resource": "translations",
      "status": 400,
      "ok": false,
      "body": { "error": "invalid_entity_translation_update", "message": "..." },
      "durationMs": 8,
    },
  ],
}
```

约定：

- **顺序执行**，后一个操作可以使用前一个操作刚写入的结果；
- 单个操作失败不会中断后续操作；`ok` 只有全部成功才为 `true`；
- `dryRun: true` 只校验路径/方法/白名单与请求体大小，不执行写操作，适合上线前演练；
- 单次最多 **50** 个操作；单个 `body` 最多 **512 KB**；单个响应最多截断到 **1 MB**（`truncated: true`）；
- 白名单按 `URL.pathname` 判断，允许查询串；不含 Token、Cookie 的操作不会转发。

## 4. 常用示例

### 4.1 批量写翻译（POI / 站名 / 线路名）

```json
{
  "operations": [
    {
      "method": "POST",
      "path": "/api/admin/entity-translations",
      "body": {
        "entityKind": "map_marker",
        "entityId": "label:临东市政府",
        "sourceText": "临东市政府",
        "localizedLabels": { "en": "Lindong Municipal Government", "zh-Hant": "臨東市政府" }
      }
    }
  ]
}
```

> 静态地图 POI 的稳定翻译键是 `label:<源名称>`；道路是 `road-name:<源名称>`；本地投稿 POI、线路、车站
> 使用各自实体 id。重拉生产快照后 `unmined-marker-*` 的数组下标会变化，因此不要再用快照 id 写静态 POI 翻译。

### 4.2 修改旧标记点（改名 / 改分类 / 归档）

```json
{
  "operations": [
    {
      "method": "PATCH",
      "path": "/api/admin/map/legacy-markers/unmined-marker-12--1981--1005",
      "body": { "label": "中华路（新）", "categoryId": "road" }
    },
    {
      "method": "DELETE",
      "path": "/api/admin/map/legacy-markers/unmined-marker-13--1981--1010"
    }
  ]
}
```

### 4.3 行政区划

```json
{
  "operations": [
    { "method": "GET", "path": "/api/admin/map/administrative-areas" },
    {
      "method": "POST",
      "path": "/api/admin/map/administrative-areas/example-area/status",
      "body": { "action": "publish" }
    }
  ]
}
```

### 4.4 地图设置

```json
{
  "operations": [
    { "method": "GET", "path": "/api/admin/map/spatial-profile" },
    {
      "method": "PUT",
      "path": "/api/admin/map/spatial-profile",
      "body": {
        "worldName": "临东",
        "defaultY": 64,
        "verticalTolerance": 2,
        "defaultDrivingSpeedKmh": 40,
        "roadTiming": {
          "defaultBusSpeedKmh": 25,
          "junctionSnapTolerance": 3,
          "taxiJunctionDelaySeconds": 20,
          "busJunctionDelaySeconds": 30
        },
        "taxiFare": {
          "baseFareCents": 800,
          "baseDistanceMeters": 2500,
          "incrementDistanceMeters": 500,
          "incrementFareCents": 200,
          "longDistanceThresholdMeters": 15000,
          "longDistanceSurchargePermille": 500,
          "longDistanceSurchargeScope": "excess_distance"
        },
        "transitFare": {
          "busDefaultFareCents": 200,
          "ferryDefaultFareCents": 300,
          "railDistanceBands": [{ "maximumDistanceMeters": 6000, "fareCents": 200 }]
        }
      }
    }
  ]
}
```

> `PUT` 是**整体替换**，请先 `GET` 当前 profile，只改需要改的字段后再整体提交，避免把未填字段清空。

### 4.5 线路与班次

```json
{
  "operations": [
    { "method": "GET", "path": "/api/admin/transit/datasets" },
    {
      "method": "POST",
      "path": "/api/admin/transit/datasets/<revisionId>/lines",
      "body": { "name": "示例线", "mode": "bus", "color": "#2E7D32" }
    },
    { "method": "GET", "path": "/api/admin/travel/schedule-revisions" },
    {
      "method": "PATCH",
      "path": "/api/admin/travel/schedule-revisions/<revisionId>/trips",
      "body": { "creates": [], "updates": [] }
    }
  ]
}
```

线路/班次的 body 字段较多，且随 schema 版本变化；建议先在后台页面完成一次操作，用浏览器开发者工具
复制真实请求体，再改造成脚本。远程接口不提供另一套字段定义。

### 4.6 区域 POI 的显式院落 / 楼栋

区域 POI 可以在 `spatial.areaKind` 写 `"courtyard"`（平面院落）或 `"building"`（挤出楼栋）；
缺省时按“场地类目 / 嵌套子区域 / volume”启发式判断。

```json
{
  "operations": [
    { "method": "GET", "path": "/api/admin/map/poi-submissions?status=published" },
    {
      "method": "PATCH",
      "path": "/api/admin/map/poi-submissions/<poiId>",
      "body": {
        "title": "示例公园",
        "categoryId": "park",
        "geometry": {
          "type": "Rectangle",
          "bounds": { "minX": 0, "minZ": 0, "maxX": 40, "maxZ": 30 }
        },
        "spatial": { "areaKind": "building" }
      }
    }
  ]
}
```

注意：

- 两条 PATCH 都是**整表单/整对象替换**语义，`spatial` 会整体覆盖；请先 `GET` 当前记录，把
  原有 `volume/style/defaultY` 等字段一并回传，否则会被清空；
- 设置 `areaKind` 时必须同时提供区域 `geometry`，且只允许矩形/多矩形/多边形/多重多边形；
- `"courtyard"` 不能与 `spatial.volume` 同时存在，schema 会返回 400；
- 旧标记点路径是 `PATCH /api/admin/map/legacy-markers/<markerId>`，必填字段是 `label` 而不是 `title`；
- 已发布投稿修改后会按公开快照重新读取，无需额外发布动作。

## 5. 审计与故障排查

- 每次非 `dryRun` 的批量调用会发布 `AdminRemoteBatchExecuted` 领域事件，记录操作数量、成功/失败数、
  资源、方法、路径、状态码与耗时，**不记录请求正文**；可在后台「审计事件」或事件 Outbox 中查看；
- 401：Token 错误、已过期、已撤销，或未携带 Token 且没有有效后台会话；
- 403 `api_token_owner_forbidden`：个人 Token 的所有者已不是有效管理员；
- 400 `invalid_remote_admin_batch`：`operations` 为空/超 50/路径不在白名单/body 超限；
- 单个操作 4xx/5xx：直接透传原后台接口的 `error` 与 `message`，按原接口文档修正参数；
- 内部请求使用当前请求的 `origin`，如果反向代理改写了 Host 导致自请求失败，会返回
  `502 remote_admin_subrequest_failed`；请让反向代理保留正确的 `Host`/`X-Forwarded-Host`。

## 6. 后续可扩展

- 按资源拆分的 REST 路由（当前统一走 batch）；
- 幂等键与失败重试；
- 操作级并发（当前严格顺序）；
- 更细的只读/写入 scope（当前个人 Token 继承 Owner 的管理员角色，全局 Token 等价超级管理员）。
