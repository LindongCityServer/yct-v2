# CGo OpenMap 城市数据源

更新时间：2026-12-05

> 状态：已落地（2026-11-29 第二轮；2026-12 增补**地铁查询接口 / 交路站序 / 首末班 / 跨城搜索**）；同名地铁节点归组已于 2026-12-05 实现并通过离线回归。范围：公共交通导视
> 工作台加载 CGo OpenMap 城市 / 上传 OpenMap 工程、**城市出入口与设施资料**、
> **开通时刻/未开通/已关闭排除口径**、**示例线网切到 OpenMap 沈阳**，QQ 机器人把随机物料数据源切换到官方城市
> （1..N 城），以及 `/api/metro/query` 地铁查询（车站/线路/首末班/直通提示）。
> 相关：[CGo OpenMap 官方仓库](https://github.com/CGo-Project/CGo-OpenMap)、[官方站点](https://centralgo.site/dev/openmap/)、[运营单位品牌](METRO_OPERATOR_BRANDS.md)、[自定义线网维护与 OpenMap 导入](CUSTOM_NETWORK_MAINTENANCE_OPTIONS.md)、[城市数据补齐请求](../tmp/OPENMAP-CITY-DATA-REQUEST.md)。

## 0. 先回答「之前支持吗」

- 第一轮（2026-11-27）之前**不支持**：工作台只支持 RMP 上传解析，示例线网是 RMP 画廊的沈阳 JSON，
  官方城市源只能读 `data_stations.js` / `data_lines.js` 的几何。
- 第一轮补齐：官方城市目录、OpenMap 工程上传、QQ 机器人 `/数据源 苏州`（旧写法 `/数据源 开放地图 苏州` 仍兼容）、模板库「计入未开通区段」开关。
- **本轮（2026-11-29）补齐**：`data_exits.js` 出入口 + `data_facilities.js` 设施 → 导视牌站内资料；
  `data_opening.js` / `data_notopen.js` / `data_opening_history.js` → 「当前状态」排除口径
  （关闭「计入未开通区段」时不显示未开通、已关闭/拆除、仅动态沿革演示的线路或车站）；
  **示例线网从 RMP 画廊切到 CGo OpenMap 沈阳**（RMP 只保留「导入工程」上传入口）；
  数据源 `baseUrl` 选项与按数据源分开的缓存；**本地管理员 → localhost:3000 联调**（见 2.3）。

## 1. 官方源是什么

CGo OpenMap 是纯前端、零构建的开源城市轨道交通线路图引擎（AGPL-3.0 / ODbL）。城市数据随仓库部署：

```
city/data.js                       # 城市注册表：id / 名称 / 状态 / 官方外链 / 主理人 / svglogo（CGoUI 未收录时的城市自定义图标）
city/<id>/data_stations.js         # 车站：中英文名 + 示意图坐标 + 类型（dot/tsf/no/rdot）
city/<id>/data_lines.js            # 线路：名称 / 颜色 / 站序 / 运营公司 / 折线 / isPointOnly
# —— 以下文件**可选**：缺失 = 该城市项目没有这项数据，服务端一律按空处理、不报错 ——
city/<id>/data_exits.js            # 出入口：编号 / 所属线路名 / 坐标 / 描述 / 道路 / 方位 / landmarks / closed
city/<id>/data_facilities.js       # 设施：类型 + 位置段（地面-站厅 X出入口 / 站厅-站台 …）
city/<id>/data_opening.js          # 开通时刻表（到点自动转正，CGO_OPENING_SCHEDULE）
city/<id>/data_notopen.js          # 未开通区段走向（NOT_OPEN_LINES，只用于渲染叠线）
city/<id>/data_opening_history.js  # 开通沿革（CGO_OPENING_HISTORY）+ 幽灵站台点（CGO_OFFSTATION_PLATFORMS）
city/<id>/data_virtual_transfers.js # 站外换乘分类：VIRTUAL_FREE_TRANSFER_MAP（免费）/ VIRTUAL_TRANSFER_MAP（付费）
city/<id>/data_timetable.js        # 首末班车（可选，各城市格式不同；见 2.4，无文件 = 该城市未收录）
city/<id>/stacard/data.js          # 车站卡片（可选，目前主要沈阳）：逐站夏/冬季首末班（SHENYANG_STACARD_DATA，见 2.4）
```

- 官方站点根：`https://centralgo.site/dev/openmap/`（默认）；
- 仓库镜像（jsDelivr，官方站不可达时自动回落）：`https://cdn.jsdelivr.net/gh/CGo-Project/CGo-OpenMap@main`；
- 可用环境变量覆盖官方根：`YCT_OPENMAP_BASE_URL`（只改服务端读取地址，不影响前端）；
- 本地管理员联调另有 `YCT_OPENMAP_LOCAL_BASE_URL`（只在 development + 本地管理员会话下生效，见 2.3）。

> 为什么必须服务端拉取：官方静态站没有配置 CORS 响应头，浏览器直接 `fetch` 会被跨域拦截；城市数据是 `.js`
> （含注释、无引号键、`7 / 5.4` 这类算式），也不能直接 `JSON.parse`。

## 2. 服务端数据链路

```
GET /api/materials/openmap-cities              → 城市目录（40 城）
GET /api/materials/openmap-cities/<cityId>     → 单城市线网 + 运营单位 + 站内资料(supplement) + 许可/来源/口径审计

城市目录每条数据除 `id/name/stationCount/available` 外，还带导视牌本地样式字段（2026-12-01）：
`localStyleSupported`（机器人随机物料白名单）、`localStyleId`（已登记样式 id）与
`localStyleReadiness`（`baseline` 标准基线（沈阳：沈阳标准即当地样式，也是近似还原的对照基线）/
`implemented` 完善中（已有可用本地样式，可参与机器人抽取）/ `pending-evidence` 已注册待实拍（目前无城市处于该档）/
`fallback` 北京经典兜底）。
目录按「标准基线 → 完善中 → 待实拍 → 兜底」排序，同档按城市名；工作台城市 chip 据此显示样式准备度。
工作台「从官方源加载城市」为两步：选城市 → 勾选要加载的线路（默认只勾地铁，城市没有地铁时勾有轨，
确认后按所选线路过滤快照再加载）。
        │
        ├─ listOpenMapCities() / loadOpenMapCityBundle()      apps/web/lib/openmap-city-source.ts
        ├─ 当前状态判定（开通时刻/沿革/未开通）                 apps/web/lib/openmap-opening-schedule.ts
        ├─ 出入口/设施 → MaterialTransitStationProfile         apps/web/lib/openmap-station-profiles.ts
        ├─ 快照投影（已开通视图 + unopenedTopology）           apps/web/lib/openmap-transit-network.ts
        ├─ 安全 JS 字面量解析（不 eval）                       apps/web/lib/js-literal.ts
        └─ 快照投影 → MaterialTransitNetworkSnapshot(format:'openmap')
```

要点：

- **安全解析**：`js-literal.ts` 手写扫描对象/数组/字符串/数字/注释，支持四则运算，全程不执行远端代码；
- **可选文件容错**：`data_exits/data_facilities/data_opening/data_notopen/data_opening_history/data_virtual_transfers` 全部按需拉取，
  404 = 城市没有这项数据（哈尔滨没有 facilities/opening，呼和浩特没有 opening 等），网络失败也只在
  `bundle.dataStatus.degradedInputs` 记一条降级说明，**不阻断城市加载**；
- **缓存**：进程内 1 小时，官方站失败时自动回落镜像并记住可用源；**缓存键 = 数据源根地址 + 城市 id**，
  管理员本地 `baseUrl` 联调与官方源互不污染；
- **快照投影**：车站/线路/站序/颜色/换乘线路 → 现有 `MaterialTransitNetworkSnapshot`，物料渲染、导视牌、
  机器人全部复用，不引入第二套渲染器；
- **运营单位**：`data_lines.js` 的 `company` 按**已开通线路**归并，图形优先用 CGoUI 内置城市矢量图标
  （24×24，单色 `currentColor`）；CGoUI 未收录时用注册表 `svglogo` 兜底（官方约定的自定义图标，
  `null` 表示用 CGoUI），两者都没有才纯文字字标；名称 / 英文默认取报站线网名。
  统一 wordmark 版式生成字标并从 wordmark 裁剪 logo；
- **口径审计**：bundle 额外返回 `dataFiles`（哪些可选文件真的读到）、`dataStatus`
  （开通时刻应用/未到点条目、生效未开通区段、被排除的车站/线路、出口与无障碍电梯数量、降级输入）；
- **容量**：与 RMP 同一上限（车站 ≤ 2,000、连接 ≤ 4,000），超限报可读错误。

### 2.1 `supplement`：出入口 / 设施站内资料

`OpenMapCityBundle.supplement`（以及示例线网的 `MaterialTransitNetworkSample.supplement`）形状与
`MaterialTransitNetworkProject.supplement` 一致，按 `snapshot.nodes[].id` 键：

```ts
{
  stations: MaterialTransitStationProfile[], // nodeId / exits / lineGroups / structure / facilities
  operators?: MaterialTransitNetworkOperators,
}
```

- `data_exits.js`：`name` → `code`、`desc` → `description`（方位占位「北口」且有人工 `roads` 时改用
  「元江街 路东」这类实际描述）、`closed` → `status:'closed'`（否则 `'open'`）、`bearing` 8 向中文 →
  `orientation`（北→N … 西北→NW）、`lines` 线路名 → `lineKeys`（`${cityId}:${lineId}`，重名线路/找不到映射时
  跳过该 lineKey）、`landmarks`、原顺序 `order`；**无坐标的联建口保留**（只是没有几何，不影响模板文本）；
- 多线共用口按 `lineGroups` 分组（一条出口可同时出现在多条线路组），平铺 `exits` 去重兜底；
- `data_facilities.js`：
  - 「无障碍电梯推导」：`type` 含 elevator/lift 的设施，位置段是「地面-站厅 X出入口」「地面层 X出入口」
    「地面-过街通道-站厅 X出入口」「站厅-地面 X出入口」时，把 X 出口标成
    `hasAccessibleElevator: true` + `facilities: [{ symbolIcon: 'elevator', … }]`；
    **「站厅-站台 X出入口」这类站内段不算出口无障碍电梯**（实测沈阳有 152 段是这种，误判会让一半出口多出轮椅图标）；
  - 「站内设施」原样下发：每条设施归一化为 `MaterialTransitStationFacility { type, locations[] }`
    （`location` 位置段原文；换乘站的 `{ line, text }` 段只取 `text`），挂在
    `MaterialTransitStationProfile.facilities`。导视牌模板库据此按实际楼梯 / 扶梯 / 电梯拆「站台设施」牌，
    并用「站台层 … 开往 X 方向车头 / 车尾位置」判定站台端（A 方向车头与 B 方向车尾是同一物理端）；
    解析层不做图标映射，语义留给模板层；
- 扶梯不推导 `direction`：`MaterialTransitStationExit.direction` 的仓库语义是「站厅侧（上行侧/下行侧）」，
  与扶梯上行/下行不是同一个概念，宁可不填也不能填反（该字段由站内资料/下一轮数据提供）；
- 契约只**新增可选字段**（与 `TransitStationExitSnapshot` 同名同义）：
  `MaterialTransitStationExit.hasAccessibleElevator?`、`MaterialTransitStationExit.facilities?`、
  `MaterialTransitStationProfile.facilities?`，同步 `packages/schemas/src/materials.ts`。

### 2.2 数据源根地址（管理员 localhost:3000 联调的基础）

`loadOpenMapCityBundle(cityId, { baseUrl?, now? })`、`listOpenMapCities({ baseUrl? })`、
`fetchOpenMapFile(relativePath, { baseUrl? })` 都支持 `baseUrl`：

- 传入 `baseUrl` 时**只**从该地址读取（如 `http://localhost:3000`），不回落官方站/镜像，避免「以为在看本地
  OpenMap 数据、实际看到的是官方源」；
- 缓存键按「根地址 + 城市」隔离（`http://localhost:3000::shenyang` 与 `official::shenyang` 各一份）；
- 显式 `baseUrl`（本地联调源）的请求带 `cache: 'no-store'`，不写 Next data cache；官方源仍保持
  `next: { revalidate: 3600 }`；
- 管理员身份判定与 API 接入见 **2.3**（本模块不读取 cookie/session）。

### 2.3 本地管理员 localhost:3000 联调

本地管理员（雨城通开发环境的本地管理员账号）打开工作台「从官方源加载城市」时，可以让服务端改读
**本机 OpenMap dev server**（如 `http://localhost:3000`），联调尚未发布的城市数据；
非本地管理员 / 生产环境仍走官方源 centralgo.site。

**启用条件（必须同时满足）**

1. 环境变量 `YCT_OPENMAP_LOCAL_BASE_URL` 已配置且是合法 http(s) 地址（首尾空白/尾部斜杠会被归一化）：

   ```powershell
   # .env（只在本机开发时配置；不要提交到仓库）
   YCT_OPENMAP_LOCAL_BASE_URL=http://localhost:3000
   ```

   留空 / 不配置 = **不启用**（没有隐式默认值，避免误连本机端口）。

2. 当前请求的雨城通会话是**本地管理员**：`isLocalAdminUser` 成立，即 `NODE_ENV=development`
   （`YCT_LOCAL_ADMIN_AUTH_ENABLED` 未关闭）且会话用户 id/username 命中
   `YCT_LOCAL_ADMIN_USER_ID` / `YCT_LOCAL_ADMIN_USERNAME`。

判定集中在 `apps/web/lib/openmap-local-source.ts` 的 `resolveOpenMapLocalSource(request)`：

- env 未配置 / 非法 → 官方源（**不读取会话**，普通用户路径零额外开销）；
- 会话读取失败、无会话、只读账号、非本地管理员 → 官方源；
- 本地管理员 → `{ baseUrl: 'http://localhost:3000', sourceKind: 'local-admin' }`；
- 只读会话（不写库、不创建 user link）；任何异常都安全回退官方源，且不会把会话内容写进响应。

**接口行为**

| 场景                         | 数据来源                           | `sourceKind`  | `Cache-Control`                                    |
| ---------------------------- | ---------------------------------- | ------------- | -------------------------------------------------- |
| 普通用户 / 未配置 env / 生产 | 官方源（centralgo.site，镜像回落） | `official`    | `public, max-age=600, stale-while-revalidate=3600` |
| 本地管理员 + env             | 本机 dev server（`baseUrl`）       | `local-admin` | `no-store`                                         |
| 接口失败                     | —                                  | —             | `no-store`                                         |

- 两个接口（`/api/materials/openmap-cities`、`/api/materials/openmap-cities/<cityId>`）响应体都带
  `sourceKind`；city 接口的 `sourceUrl` 指向实际命中的根地址（本地联调时是本机地址），便于核对；
- 两个路由强制 `dynamic = 'force-dynamic'` 并统一带 `Vary: Cookie`，避免 CDN / 浏览器 / Next 静态缓存
  把管理员本地源响应缓存后发给普通用户（缓存串味）；
- 服务端缓存仍按「数据源根 + 城市」隔离，本地源与官方源互不污染；
- 客户端在来源行 / OpenMap 城市弹窗标注「本地联调源」（i18n `transitNetworkSource.openmap.localAdminSource`，
  由客户端任务接入），联调时看到该徽标即说明本次请求确实走了本地 dev server；
- **生产不启用**：`localAdminAuthEnabled` 要求 `NODE_ENV === 'development'`，生产即使误配 env 也不会切本地源；
- 联调自测：先在本机启动 OpenMap dev server（或一个返回 OpenMap 城市数据的临时服务），再把
  `YCT_OPENMAP_LOCAL_BASE_URL` 配给雨城通 dev server 的进程环境并登录本地管理员账号，
  加载城市即可在来源摘要看到本地根地址；若本机服务只监听 `127.0.0.1`，env 直接写
  `http://127.0.0.1:3000`（`localhost` 在部分系统会先解析到 `::1` 导致连不上）；
  离线校验脚本用注入 fetch 覆盖这条链路，不联网。

### 2.4 城市地铁查询接口（`/api/metro/query`，2026-12）

给 QQ 机器人「/地铁查询」与网页问一问「现实查询」共用的**轻量只读接口**。机器人不需要自己解析
OpenMap 原始 `.js`，也不再受「交路线路被投影丢掉」影响：

```
GET /api/metro/query                                   → 可用城市目录（40 城）
GET /api/metro/query?city=shenyang                     → 城市概览（线路清单/站数）
GET /api/metro/query?city=shenyang&station=青年大街     → 车站：线路/换乘/出入口/无障碍/运营单位/开通状态/首末班*
GET /api/metro/query?city=shenyang&line=1号线           → 线路：交路站序/换乘站/首末站/未开通区段/首末班*
GET /api/metro/query?city=shenyang&q=青年               → 站名/线路名模糊搜索（返回候选，不替用户猜）
GET /api/metro/query?q=人民广场                         → 跨城搜索（不带 city；返回各城市候选，kind:'cross-city'）
GET /api/metro/query?station=人民广场                    → 跨城搜索（只查车站）
GET /api/metro/query?line=1号线                         → 跨城搜索（只查线路）
```

（* 首末班只在部分城市收录：大连 / 长春 / 呼和浩特 / 沈阳等；其中沈阳来自车站卡片
`stacard/data.js`，按夏季/冬季分列。哈尔滨等城市会返回 `timetableAvailable:false` + 稳定说明，
详见 2.4「首末班数据」。）

- `city` 支持 OpenMap 城市 id（`shenyang`）或中文名（`沈阳`/`沈阳市`），**不带 `city` 但带
  `station`/`line`/`q` 时走跨城搜索**（见下文「跨城搜索」；唯一候选由机器人直接选取、多城同名返回候选）；
  `station` / `line` / `q` **三选一**（同时传返回 400）；
- 线路结果的站序字段：`ways[].stations` 是**每条交路**的完整站序，`stations` 是按交路顺序去重后的
  完整站序，`firstStation`/`lastStation` 取主交路（第一条 way）两端、`terminals` 列各交路端点；
  未开通车站 `opened: false`，未开通区段汇总在 `unopenedSections`（字符串数组，按交路连续未开通站合并）；
- 参数长度 ≤ 40，拒绝控制字符与 `<>`；错误码：
  `invalid_request`（400）/ `ambiguous`（400，附 `candidates`）/ `not_found`（404）/
  `city_not_found`（404）/ `city_unavailable`（502，数据源不可达）；
- 成功响应统一带 `source`（`name: CGo OpenMap` / `url` / `site` / `license: AGPL-3.0 / ODbL` /
  `licenseUrl` / `sourceUrl` / `fetchedAt`）与 `disclaimer`（不含班次/票价；首末班仅部分城市收录；
  直通以官方为准）；
- 缓存与物料接口一致：`loadOpenMapCityBundle` + `fetchOpenMapFile`（含可选的 `data_timetable.js` /
  `stacard/data.js`，以及共享日期渲染器与支持季节的城市服务模块）的 1 小时 Next data cache；
  数据集进程内缓存按「数据源根 + 城市」隔离，至多 1 小时且最迟在下一个北京时间午夜失效，
  避免跨日后继续返回前一天的日期类型或季节。本地管理员联调源生效时响应 `no-store`。

**响应契约（2026-12 定稿，机器人侧按此对接；类型见 `apps/web/lib/openmap-metro-query.ts`）**

所有成功响应都带 `source`、`disclaimer`，城市/车站/线路/模糊搜索还带 `city` 与 `notes`
（数据集说明 + 本站/本线提示，机器人可直接把第一条当「备注」展示）；`cities` 与 `cross-city` 响应不带单一 `city`。

```jsonc
// 城市列表：GET /api/metro/query
{ "ok": true, "kind": "cities", "count": 40,
  "cities": [{ "id": "shenyang", "name": "沈阳", "status": "active", "stationCount": 224, "available": true }],
  "source": { "name": "CGo OpenMap", "url": "https://github.com/CGo-Project/CGo-OpenMap",
              "site": "https://centralgo.site/dev/openmap/", "license": "AGPL-3.0 / ODbL",
              "licenseUrl": "https://github.com/CGo-Project/CGo-OpenMap/blob/main/LICENSE",
              "sourceUrl": "https://centralgo.site/dev/openmap", "fetchedAt": "2026-12-04T…" },
  "disclaimer": "…不含班次/票价；首末班仅部分城市收录…" }

// 城市概览：?city=shenyang
{ "ok": true, "kind": "city", "city": { "id": "shenyang", "name": "沈阳" },
  "lineCount": 5, "stationCount": 224, "openedStationCount": 219,
  "lines": [{ "id": "SYM01", "name": "1号线", "color": "#CF3517", "operator": "沈阳地铁…",
              "status": "open", "stationCount": 24, "unopenedStationCount": 0 }],
  "source": {}, "disclaimer": "…", "notes": [] }

// 车站：?city=shenyang&station=青年大街
{ "ok": true, "kind": "station", "city": { "id": "shenyang", "name": "沈阳" },
  "station": {
    "id": "0103", "name": "青年大街", "enName": "QINGNIANDAJIE", "opened": true, "status": "open",
    "lines": [{ "id": "SYM01", "name": "1号线", "color": "#CF3517", "operator": "沈阳地铁…",
                "status": "open", "opened": true }],
    "isTransfer": true, "transfer": ["1号线", "2号线"],
    "exits": [{ "code": "A", "description": "青年大街 路东", "landmarks": ["…"],
                "orientation": "E", "status": "open", "accessible": false }],
    "exitsAvailable": true, "accessible": false, "accessibilityKnown": true,
    "operators": ["沈阳地铁…"], "note": "可选：跨城/未开通等提示",
    "timetableAvailable": true,
    "timetable": { "available": true,
      "source": "沈阳地铁官网车站卡片数据（CGo OpenMap Shenyang stacard，AGPL-3.0 / ODbL）",
      "note": "…当前按北京时间季节口径…展示夏季时刻…",
      "directions": [{ "lineId": "SYM01", "lineName": "1号线", "destination": "双马",
        "first": "05:30", "last": "22:30", "lastSummer": "22:30", "lastWinter": "22:20",
        "serviceLabel": "夏季/冬季" }] },
    "officialQueryUrl": "https://www.symtc.com/wwmhm/stationInfo2?stationId=0123&…" },
  "source": {}, "disclaimer": "…", "notes": [] }

// 线路：?city=shenyang&line=11号线（多交路时 ways 有多条；单交路也保留 ways[{key:'main'}]）
{ "ok": true, "kind": "line", "city": { "id": "shanghai", "name": "上海" },
  "line": {
    "id": "SH11", "name": "11号线", "color": "#871C2B", "operator": "上海轨道交通",
    "status": "open", "opened": true, "isLoop": false,
    "stationCount": 39, "unopenedStationCount": 0,
    "firstStation": "花桥", "lastStation": "迪士尼", "terminals": ["花桥", "迪士尼", "嘉定北"],
    "ways": [{ "key": "way1", "name": "花桥—迪士尼",
               "stations": [{ "id": "SH_1114", "name": "花桥", "opened": true, "transfer": true }],
               "firstStation": "花桥", "lastStation": "迪士尼" }],
    "stations": [{ "id": "SH_1114", "name": "花桥", "opened": true, "transfer": true }],
    "transferStations": ["花桥"],
    "unopenedSections": [],
    "timetableAvailable": true,
    "timetable": { "available": true, "source": "…首末班来源见上文…",
      "directions": [{ "direction": "up", "destination": "迪士尼", "first": "05:30", "last": "22:00" }] },
    "notes": ["…"],
    "throughServices": [{ "id": "shanghai-suzhou-line11-transfer", "kind": "cross-city-transfer",
                          "relatedLines": ["上海地铁11号线", "苏州轨道交通11号线"],
                          "note": "…", "source": "…", "sourceUrl": "https://…" }] },
  "source": {}, "disclaimer": "…", "notes": [] }

// 模糊搜索：?city=shenyang&q=青年
{ "ok": true, "kind": "search", "city": {}, "query": "青年",
  "candidates": [{ "type": "station", "id": "0103", "name": "青年大街",
                   "lines": ["1号线", "2号线"], "opened": true }],
  "total": 1, "source": {}, "disclaimer": "…", "notes": [] }
```

环线（`isLoop:true`）另返回 `loopDirection: 'clockwise' | 'counterclockwise' | 'unknown'`。
该字段表示原始主交路站序在 OpenMap **图坐标**中的环行方向：X 向右、Y 向下（向南），
闭合多边形有向面积为正表示顺时针，为负表示逆时针；不把这些坐标当成经纬度。
缺少任一站坐标、有效点少于 3 个或面积退化时返回 `unknown`，不按城市或线路名猜测。
机器人环线卡据此固定双栏：顺时针左倒右正，逆时针左正右倒，并保留原始站序编号，上下以约 20px 圆角的门形折线闭环连接；
未知方向回退为左正右倒的站序布局。此字段描述图上站序，不是实时列车方向。

错误响应统一为 `{ ok: false, error, message }`：`ambiguous` 额外带 `candidates`；
`city_not_found` / `invalid_request`（缺城市）额外带 `cities` 便于机器人提示补城市。
注意 `station` / `line` / `q` 的 HTTP 状态分别为 200/404/400/502，机器人按 `error` 码分流即可。

**首末班数据（`data_timetable.js` / `stacard/data.js`，2026-12 新增）**

OpenMap 部分城市提供可选文件 `city/<id>/data_timetable.js`（各城市格式不同），沈阳另有车站卡片
`city/shenyang/stacard/data.js`（逐站夏/冬季首末班）。接口按文件内容特征自动识别格式（不 eval、不联网），
解析成统一的「方向首末班」。目前适配：

| 城市     | 源文件格式                                                                                                                                                                                                             | 解析方式                                  | 响应里的 `timetable.source`                                               | 覆盖                                                                      |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 大连     | `DALIAN_TIMETABLE_DATA`（车站 × 线路 × 班次，含 `includeWeekdays`）；`DALIAN_TIMETABLE_THROUGH_GROUPS` 描述 13 号线与 3 号线支线贯通区段                                                                               | `parseJsAssignmentLiteral`                | 大连公共交通建设投资集团「站点查询」公开接口（采集 2026-09-28）           | 逐站逐线；工作日/休息日首末班                                             |
| 长春     | `ccLine(...)` helper 构建（行按 `data_lines` 站序，剔除历史演示站 0323 辽宁路）                                                                                                                                        | 小解析器提取调用（不 eval）               | 长春轨道交通集团首末班车时间表                                            | 逐站两方向；首班工作日/休息日、末班夏/冬季                                |
| 呼和浩特 | `GLOBAL_SCHEDULE_DATA[lineId][stationId].directions`（终点站名 → first/last）                                                                                                                                          | `parseJsAssignmentLiteral`                | 呼和浩特地铁官网「列车时刻表」                                            | 逐站、按终点；官网无服务的方向不写入                                      |
| 沈阳     | `stacard/data.js` 的 `SHENYANG_STACARD_DATA[stationId][lineId].serviceHours`（`summer`/`winter` 各一组 first/last，destination 可为 `line-first`/`line-last`/显式站点 ID）；`data_timetable.js` 只提供官网站点查询入口 | `parseJsAssignmentLiteral` + 官网编号规则 | 沈阳地铁官网车站卡片数据（CGo OpenMap Shenyang stacard，AGPL-3.0 / ODbL） | **逐站夏/冬季首末班**；stacard 覆盖 1/2/3 号线全部站、4/9/10 号线仅换乘站 |
| 哈尔滨   | 空骨架                                                                                                                                                                                                                 | —                                         | —                                                                         | 未收录                                                                    |
| 其他     | 未适配格式                                                                                                                                                                                                             | —                                         | —                                                                         | `timetableAvailable:false` +「格式暂未适配」                              |

契约（车站与线路都有 `timetableAvailable`；有数据时给 `timetable`，无数据时给 `timetableNote`，
**不返回空对象、不编造时刻**）：

```ts
station.timetableAvailable: boolean; // 是否收录本站首末班
station.timetableNote?: string; // timetableAvailable=false 时的稳定说明（「该城市暂未收录首末班数据。」等）
station.timetable?: {
  available: true;
  source: string; // 必须展示来源（见上表）
  note?: string; // 贯通区段合并、工作日/休息日、夏/冬季等说明
  retrievedAt?: string; // 源文件提供时
  context: OpenMapTimetableContext; // 当前北京时间日期、日期类型、季节（可选）与上游规则来源，见下文
  directions: Array<{
    lineId: string;
    lineName: string;
    direction?: 'up' | 'down'; // 大连/线路响应带方向；呼和浩特等源数据不标方向的省略
    destination: string;
    first: string; // 已按 context 选择当前适用值；不要求调用方重复按星期或季节猜选
    last: string; // 同上；下列分日/分季字段仍保留供审计
    firstWorkday?: string;
    firstRestday?: string; // 大连：首班分工作日/休息日
    firstSummer?: string;
    firstWinter?: string; // 沈阳：首班分夏季/冬季（夏冬相同时省略）
    lastWorkday?: string;
    lastRestday?: string; // 大连：末班分工作日/休息日（扩展字段）
    lastSummer?: string;
    lastWinter?: string; // 长春/沈阳：末班分夏季/冬季（相同时省略）
    serviceLabel?: string; // 车种/服务标签（如「全程车」「夏季/冬季」）
  }>;
};
station.officialQueryUrl?: string; // 官网站点查询入口（沈阳按官网编号规则生成；大连/长春/呼和浩特来自源文件）
// line.timetableAvailable / line.timetable / line.timetableNote 同上；线路 directions 由线路两端站首末班生成：
// direction 'up' = 首站→末站，'down' = 末站→首站；区间车/小交路不列入。
```

要点：

- 大连 13 号线与 3 号线支线在**九里—开发区**贯通运营：贯通区段车站会**同时展示两条线路**的时刻
  （由 `data_timetable.js` 的 `DALIAN_TIMETABLE_THROUGH_GROUPS` 合并），不会把缺失数据当官方时刻补齐；
- 长春首班分工作日/休息日、末班分夏季/冬季：`first`/`last` 按当前日期类型与季节选择，同时保留分日/分季字段；
  `ccLine` 优先按完整站序匹配；若数据只覆盖已运营部分，只接受行数精确对应的连续已运营区段，
  不按长度猜测或将未知行补位。长春 1 号线上游线网为 21 站（含 6 个规划站），15 行时刻正好对应
  连续已运营区段，因此返回该 15 站的真实时刻，线路图仍保留全线 21 站；既无法匹配完整站序也无法
  严格匹配运营区段时，该方向**不展示**并在 `note` 说明，避免时刻错位；
- 沈阳车站卡片按 `summer`/`winter` 两组给出首末班：**夏/冬不同才写 `firstSummer/firstWinter/lastSummer/lastWinter`**，
  `first`/`last` 按**北京时间季节口径（4–10 月为夏季，其余为冬季）**取当前值，`serviceLabel` 标「夏季/冬季」；
  `destination` 的 `line-first`/`line-last` 解析为线路首/末站名，显式站点 ID（如 0310 甘官）解析为站名；
  车站卡片只覆盖部分线路（1/2/3 号线全部车站，4/9/10 号线仅换乘站），端点未收录的线路（如 10 号线）
  线路首末班如实不可用；
- 车站响应会过滤「往本站」的伪方向；线路响应方向与端点车站首末班保持一致（校验脚本断言）；
- 无数据城市（哈尔滨等）**不推算、不编造**，只返回稳定说明；沈阳同时保留 `officialQueryUrl` 可打开官网查询；
- 数据来源与时效必须随响应展示（`timetable.source`，大连接口另有 `retrievedAt`）。

**首末班日期规则（2026-12-05 对齐上游）**

`apps/web/lib/openmap-timetable-context.ts` 安全移植上游 `CGoDayType.resolve` 与
`CGoTimetable.getSeason` 的纯日期逻辑，规则审核版本为
[`a498702a3a9fe6fc539bb6ea8818c3822b67a4f3`](https://github.com/CGo-Project/CGo-OpenMap/tree/a498702a3a9fe6fc539bb6ea8818c3822b67a4f3)。
日期、星期与月份统一在 `Asia/Shanghai` 计算：北京时间跨午夜即切换日期，不使用服务端本地时区。

- 日期类型按**城市日历 → 全国日历 → 星期**依次判断；每份日历内 `workdayDates` 优先于
  `holidayDates`。两字段均支持扁平日期数组或按年份分组的数组。大连城市日历包含上游收录的
  2026 年放假与调休，全国共享日历目前仅收录 2027 年；城市显式覆盖先于全国安排。
- 未被日历列出的日期，按周一至周五 `workday`、周六日 `restday` 回退。
  **日历并不覆盖所有年份，不会把未知年份的节假日或调休安排补造出来**；例如非大连城市的
  2026 年日期不会自动借用大连日历。日期类型不是生产环境接入全国完整节假日服务的承诺。
- 季节阈值来自城市服务模块的 `SEASON_CONFIG`：**长春 5–10 月为夏季、沈阳 4–10 月为夏季**，
  其余月份为冬季；区间含首尾月，`summerFrom > summerTo` 时支持跨年。未支持季节维度的城市
  不返回 `season`，不能统一套用沈阳的 4–10 月阈值。
- 可用的共享渲染器、城市服务模块与时刻表源码，仅通过 `parseJsAssignmentLiteral` 提取
  `NATIONAL_HOLIDAY_CALENDAR`、`SEASON_CONFIG` 和 `DALIAN_TIMETABLE_CALENDAR` 数据字面量；
  不执行远端 JavaScript、函数或模块。缺失、解析失败或无效配置回退到
  `apps/web/lib/openmap-timetable-rules.snapshot.json` 中上述审核版本的精简快照，快照记录四份
  上游文件的 SHA-256。可解析的运行时字面量整体替换对应快照，不混入旧快照的日期。
- 日期上下文带 `source:'CGo OpenMap'`、`ruleRevision`、`dayTypeSource`
  （`city-calendar` / `national-calendar` / `weekday`）与 `calendarSource`；日历或季节来源使用
  `runtime:<上游路径>#<变量>` 或 `pinned:<审核版本>:<上游路径>#<变量>` 区分，按星期回退时
  `calendarSource:'weekday'`。`nationalCalendarSource`、`cityCalendarSource` 和 `seasonSource`
  保留加载来源；`ruleRevision` 表示本地移植规则及兜底快照的审核版本，不声称实时源也属于该提交。
- `selectOpenMapTimetableTimes` 只选择当前 `first` / `last`：先应用工作日/休息日字段，再应用
  夏/冬季字段；没有该维度值时保留前一步值。原对象及各 `*Workday/*Restday/*Summer/*Winter`
  字段保留，供 API 返回差异审计；不会因选择当前值删掉原始分档。
- 含日期首末班或 `partial:true` 的接口响应使用 HTTP `Cache-Control: no-store`，避免缓存将
  昨日时刻带过午夜，或将尚未补齐的候选固定十分钟；底层源文件与已完整的跨城索引仍复用数据缓存。

离线聚焦回归：`pnpm exec tsx scripts/checks/verify-openmap-timetable-context.ts`，覆盖上海时区跨日、
两城四月季节差异、2027 年元旦与 1 月 31 日调休、大连 2026 日历、城市覆盖优先、跨年季节及安全解析。
本地存在已下载的四份审核上游文件时，还会比对数据字面量和 SHA-256，并断言真实源码经适配器得到
`runtime:` 来源，避免以兜底掩盖解析失败；也可显式传 `--upstream tmp/demo` 指定下载目录并要求四文件齐全。
CI 不依赖这些临时文件。

**跨城搜索（不带 `city`，2026-12 新增）**

`?q=关键词`（或 `?station=关键词`、`?line=关键词`）不带 `city` 时，接口在 OpenMap 城市目录里做**跨城搜索**，
返回 `kind:'cross-city'`：唯一匹配时机器人可直接用候选的 `city.id` 再查详情；多城市同名时列出候选让用户补城市。

```jsonc
// GET /api/metro/query?q=人民广场
{
  "ok": true,
  "kind": "cross-city",
  "query": "人民广场",
  "candidates": [
    {
      "city": { "id": "shenyang", "name": "沈阳", "status": "active" },
      "type": "station",
      "id": "0103",
      "name": "人民广场",
      "enName": "RENMIN GUANGCHANG",
      "lines": [{ "name": "1号线", "color": "#CF3517" }],
      "opened": true,
      "match": "exact",
    },
  ],
  "total": 3,
  "scannedCityCount": 40,
  "partial": false,
  "source": { "...": "同现有 source" },
  "disclaimer": "…",
}
```

- **范围**：地铁 API 城市目录中所有 `available` 且非 `offline` 的城市（约 40 个），**不受机器人物料的本地样式白名单限制**；
  跳过 `status=offline`（含 `beijing_plan` 等规划线网），`demo`/`updating` 保留并在候选 `city.status` 标注；
- **匹配**：车站支持中英文名精确/前缀/包含匹配（站名去尾「站」）；线路名同样支持中文、英文与归一化匹配
  （`1号线`/`一号线`/`地铁1号线`/`S2线`），数字线路只精确匹配（避免「1号线」命中「11号线」）。
  排序为 **完全匹配 > 前缀 > 包含**，同档按车站优先、已开通优先、城市状态（active→updating→demo）与城市名稳定排序；
- **合并**：同城不同地铁线路的同名节点在查询显示层归组为一条 candidate（`lines` 合并并带颜色），
  车站详情与轻量跨城候选使用同一口径；不同城市同名仍返回多条。可验证的线路括注别名与铁路排除规则见下节归组说明；
- **候选数量**：默认返回本次已扫描城市匹配到的全部 `candidates`，机器人同样完整列出，不限前 10 条；
  `searchMetroAcrossCities` 的调用方若显式传 `limit`（或搜索选项 `maxCandidates`）仍可限量，
  `total` 始终保留归组后的候选总量。是否完成所有城市由 `partial` / `pendingCityCount` 表达，
  不因取消候选上限改变这些字段的含义；
- **性能设计**：轻量索引每城只拉 `data_stations.js` 与 `data_lines.js` 两个文件，
  只存城市/站名/英文名/线路名/颜色/开通状态，不加载完整 bundle、出入口、设施或首末班。
  城市按需加载，**并发上限 10**、**单城软截止 2.5 秒**、单次搜索**总 deadline 8 秒**；
  索引缓存 **10 分钟**（按数据源根隔离），失败城市负缓存 60 秒。截止时先返回已完成结果，
  带 `partial:true` + `pendingCityCount`，后台任务继续补齐同一索引；机器人提示「部分城市尚未加载完」，后续查询复用已补齐缓存；
- `station=` 只查车站、`line=` 只查线路、`q=` 两者都查；合法空结果 `ok:true,total:0`。
  跨城检索定位车站或线路，**不等于跨城路线规划**；
- **机器人默认城市与续选**：显式 `city` 优先；没有显式城市时，仅当群物料配置为 `source=openmap` 且恰好一个城市，
  才先查该城，其余情况跨城。`/数据源 沈阳` 存为 `sample`，不会设置地铁默认城市；多个 OpenMap 城市仍跨城。
  唯一候选自动详情，多候选完整列出；候选页当前只引导补城市，但 `/地铁 选择 N`、`/地铁 N` 与纯数字均可续选。
  pending 保存 10 分钟，群聊按群共享、私聊按用户隔离；显式新查询会清掉旧 pending；
- 实现：`searchMetroAcrossCities` / `isMetroCrossCitySearchableCity` / `clearMetroCrossCityIndexCache`；
  缓存键默认 `official`（本地管理员联调源按 baseUrl 隔离）。

**同城同名地铁节点归组（2026-12-05）**

查询显示层将同城不同地铁线路的同名节点归组，完整车站详情与轻量跨城候选必须使用同一组键和别名口径，
避免详情能查到而跨城仍重复候选。不同城市之间不归组，线路与车站的源数据也不重写。

- **线路括注有条件归组**：例如福州「三叉街」与「三叉街(滨海快线)」，只有括注可以由该节点所属线名或线路 ID 验证，
  才将后者作为前者的线路别名归组。括注须描述该节点所属线路，不能只因括号形式相同就删除；
- **保留真实站名差异**：不泛化去掉所有括号，也不删除「南站」「西站」等站名后缀，不把相近站名强制合并；
- **铁路不参与**：铁路类型线路、`isPointOnly` 国铁装饰散点及仅关联这些线路的节点不进入地铁归组。
  不按“火车站”等字样过滤站名；同名的真实地铁节点仍按其地铁线路关系保留；
- **原始拓扑只读**：保留所有原始节点、站序与源拓扑，只在查询显示层聚合所属线路、出入口、设施、运营单位和首末班。
  各项资料按成员合并、保留线路归属；缺失出口/设施/时刻仍为缺失，不用其他站点或经验补造；
- **成员资料可追溯**：合并站响应的 `aliases` 保留原名，`stationAreas` 保留成员 ID、原名、线路、开通状态与已收录的官网入口；所有成员 ID 都能查到同一份合并详情。
- **旧名可查但显示现名**：`data_stations.js` 的 `aliases` 进入查询匹配，完整详情与轻量跨城索引同时消费；
  长春「临河街」「卫星路」「职业学院」都能打开现站「职业技术大学」，展示名仍是现名，不改写源站名。
- **历史站不复活**：跨城轻量索引同样读取 `data_opening_history.js` / `data_notopen.js`，应用终态 `removed`/`suspended`
  与 `CGO_OFFSTATION_PLATFORMS` 幽灵站台点过滤。长春「辽宁路」按沿革 `removed` 永久排除，不并入芙蓉桥站，
  也不作为候选或可换乘站返回；`临河街`/`卫星路` 两个幽灵点不进入任何站序或索引。
  相同编号的出口按编号聚合展示，同时用 `exits[].areas` 保留各站区的完整原出口；位置说明按所属线路标注，冲突的方位/状态不任选其一。
  首末班逐成员读取并合并方向，不把一条线的时刻套给另一条线；成员缺失资料会保留对应提示。
- **保留独立站点与未开通状态**：同一线路的两个独立同名节点不归组，候选按 ID 续选；只用本城线路判断归组，跨城示意线路不改变分组。
  线路站序沿用原 ID 和该成员的开通状态；可换乘线路还要求对应成员已开通，不能因整条线已有部分运营就把未开通站区算成可换乘。
- **不推断换乘设施**：归组和线路合并不代表站内付费区换乘，也不证明联通通道、免出闸或步行可达，实际换乘安排以当地官方信息为准。
- **换乘分类来自上游**：`station.transferInfo[]` 直接采用 `data_virtual_transfers.js` 的分类：
  `VIRTUAL_FREE_TRANSFER_MAP`（含 `VIRTUAL_FREE_CONNECT_LINES`）→ `farePolicy=free`、“免费出站换乘”；
  `VIRTUAL_TRANSFER_MAP`（含 `VIRTUAL_CONNECT_LINES`）→ `farePolicy=paid`、“付费出站换乘”。
  只按站区原始 ID 命中，虚拟换乘对端线路由站索引解析；`lineNames` 同时给出本站与对端线路。
  `counterparts[]` 列出不同名对端站的 `name`、`lines` 与 `railway`（国铁站名加“国铁”前缀）；
  同名站区已合并时不重复，`rdot/rtsf` 等铁路接驳图标只有不在本城地铁索引时才按国铁标注。
  同名归组本身不推断收费；城市未收录该文件、站点未登记或配置解析失败时保留站内/未知说明，并在 `notes` 标注降级。
  该文件没有日期字段，响应里的 `source` 统一为“CGo OpenMap 虚拟换乘配置”。
- **兜底规则**：上游未登记、但已有官方依据的站点（如上海指定站的有条件免费、福州火车站站内换乘）
  放在 `apps/web/lib/openmap-metro-transfer-policy.ts`，匹配城市、站名和两侧已开通本城线路；仅在上游无记录时生效。
  `free` 表示换乘不重复收起步价，而非全程免票。
  `rdot/rtsf` 铁路接驳图标不能单独作为排除证据，实际地铁线路上的节点保留，独立国铁散点仍由线路关系排除。

**关键实现：交路（`stationIds-wayN`）**

OpenMap 的线路有两种站序写法：单站序 `stationIds`，和多交路 `stationIds-way1…N` + `wayNames`
（分支/贯通交路，每条 way 是一条完整运营交路）。**现有快照投影只读 `stationIds`，会把后者整条丢掉**
——实测北京 1 号线（`M1`，北京地铁与八通线贯通的多交路）、上海 5/10/11 号线（`SH5`/`SH10`/`SH11`）
在投影后的 `stationIds` 都为空。因此 `apps/web/lib/openmap-metro-query.ts` 会额外拉原始
`city/<id>/data_lines.js`（同样走 1 小时缓存）自行解析交路，再与投影的「当前状态」口径对齐：

- 已关闭/拆除/仅沿革演示的车站与线路（`dataStatus.excluded*`）不进入查询索引（与物料投影一致）；
- 装饰性线路（`isPointOnly`，如沈阳/北京的 `Rwy` 中国铁路散点）不进入索引；仅属于铁路类型线路或国铁装饰散点的节点
  不进入地铁检索与归组。筛选依据线路类型和节点所属线路，不能按站名里的“火车站”等文字排除真实地铁站；
  同名的铁路节点与地铁节点不归组；
- 跨城示意线路（`foreign`，如上海图里的苏州 11 号线、苏州图里的上海 11 号线）**不计入本城线路**，
  只在车站结果里以 `foreign: true` 标注（例如花桥站会看到「苏州轨道交通11号线（跨城示意）」）；
- 未开通车站/区段保留但**显式标注**（车站 `opened: false`、线路 `status: 'unopened'|'partial'`），
  回答里必须说清「OpenMap 标记为未开通」，不能把规划数据当成已运营线路；
- 「只用交路、投影里没有」的车站（如北京 M1 苹果园）无法用 `bundle.snapshot.nodes` 判断开通状态，
  回退到 `data_stations.js` 的 `type: "no"` + `dataStatus.heldStationIds`；这类车站如果被
  `data_opening.js` 补开，状态可能滞后（见第 7 节数据缺口）。

**直通 / 共线运行（人工白名单，OpenMap 无此字段）**

OpenMap 没有直通/共线字段，接口**不推断**。已确认的少量关系放
`apps/web/lib/openmap-metro-query.ts` 的 `OPENMAP_METRO_THROUGH_SERVICE_NOTES`，只作为降级提示附在响应里
（`line.notes` 文案 + `line.throughServices` 结构化字段，含 `kind` / `relatedLines` / `source` / `sourceUrl` /
`effectiveFrom`），不改写任何线路数据：

| 关系                                | 类型                 | 说明                                                                                          |
| ----------------------------------- | -------------------- | --------------------------------------------------------------------------------------------- |
| 北京 1 号线 ↔ 八通线                | 直通运行             | 2021-08-29 起贯通运营，部分列车直通                                                           |
| 北京 4 号线 ↔ 大兴线                | 直通运行             | 2010-12-30 起贯通运营，部分列车直通                                                           |
| 上海 3 号线 ↔ 4 号线                | 共线运行             | 宝山路—宜山路区段共用轨道                                                                     |
| 上海 11 号线 ↔ 苏州 11 号线（花桥） | 跨城换乘             | 花桥站经 3 条空中连廊换乘（2023-06-24 开通），**不能不下车直通**                              |
| 大连 13 号线 ↔ 3 号线支线           | 直通运行             | 13 号线一期与 3 号线支线贯通，交路普兰店振兴街—开发区，贯通区段**九里—开发区**                |
| 南京 S2 线 ↔ 宁马线                 | 直通运行（同线分段） | 同一条宁马市域铁路的南京段/马鞍山段，跨省贯通；官方口径为「同一条线路的跨省分段」而非两线直通 |

其余线路统一附「若列车为直通/共线运行，线路归属以车内报站和当地官方信息为准」。这些关系是
2026-12 人工核对的公开运营信息（来源 URL 见白名单条目，如大连交通集团公告、南京市政府 2026-06-08 答问、
解放日报花桥换乘通道报道），如有调整以当地运营方公告为准。

**数据边界**：接口不提供班次（车次号/发车间隔）、票价与实时运营状态；首末班只在部分城市收录
（大连、长春、呼和浩特、沈阳等，见上文；沈阳来自车站卡片，按夏季/冬季分列），哈尔滨等城市如实返回
「暂未收录」；出入口数据著作权归高德与各城市地铁官方（OpenMap 仅二次整理），详情见第 7 节。

## 3. 工作台怎么用

### 3.1 从官方源加载城市

线网数据面板 →「从官方源加载城市」→ 城市列表（含状态与站点数）→ 选择城市 → 快照、运营单位与
**出入口/设施资料（supplement）**就位，摘要区显示来源、许可（AGPL-3.0 / ODbL）与只读状态。

- 按**只读快照**使用，不写用户项目（与示例线网一致），切换服务器线网不会删除用户自己的项目；
- 官方城市里除地铁外，还可能有「中国铁路」「有轨电车」「市郊铁路」等线路；工作台会载入**参与拓扑的线路**
  （装饰性的 `isPointOnly` 国铁线路与整线未开通线路除外，见 3.4）；
- 运营单位资料随快照一起加载，导视牌编辑器可直接插入该城市的字标/徽标；
- 出入口资料随快照下发后，导视牌「出口」类模板可直接使用该城市的出口编号、描述、无障碍电梯标记。

### 3.2 上传 OpenMap 工程 JSON

OpenMap Editor「导出工程 JSON」得到的 `openmap_project.json` 可以直接拖入/选择导入：

- 上传入口用 `sniffTransitNetworkProjectFormat()` 嗅探 RMP（`graph.nodes/edges`）与 OpenMap（`nodes/lines/segments`），
  走对应解析器；
- 导入后按现有流程持久化为用户项目（`format: 'openmap'`），可继续补车站资料、运营单位、线路名；
- 工程 JSON 不含运营公司字段（`company` 在城市目录里），导入后运营单位为空，可在「管理运营单位」面板补录；
- **RMP 现在只保留这个「导入工程」入口**：默认示例线网已改为 OpenMap 沈阳，不再从 RMP 画廊拉取。

### 3.3 信息损失（如实告知）

| 信息                      | 带入 | 说明                                                                                                                                                               |
| ------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 站名 / 英文名             | ✅   | 城市数据与工程 JSON 都有                                                                                                                                           |
| 线路名 / 颜色 / 站序      | ✅   | 站序来自 `stationIds`，颜色统一大写 `#RRGGBB`                                                                                                                      |
| 换乘线路 / 换乘站         | ✅   | 节点 lineKeys/lineColors 归并                                                                                                                                      |
| 出入口 / 无障碍电梯       | ✅   | 来自 `data_exits.js` / `data_facilities.js`，见 2.1；**只有城市项目提供了这些文件的城市才有**（见第 7 节数据缺口）                                                 |
| 未开通站 / 未开通区段     | ◐    | 默认不进入「已开通视图」（机器人不会抽到未开通站）；快照额外保存 `unopenedTopology`，模板库可勾选「计入未开通区段」后使用                                          |
| 已关闭 / 拆除 / 沿革演示  | ✅   | **默认与完整拓扑都不计入**（口径见 3.4）；靠 `data_opening_history.js` 终态判定                                                                                    |
| 首末班（部分城市）        | ◐    | 来自 `data_timetable.js` / `stacard/data.js`（格式城市各异，见 2.4）；大连/长春/呼和浩特/沈阳有逐站数据（沈阳分夏/冬季），哈尔滨等暂无；不进快照，只在查询接口输出 |
| 折点 / 圆角 / 并行偏移    | ❌   | 折线退化为直线（`pathKind: 'unknown'`），线路图形态与原图有差异                                                                                                    |
| 水域 / 图例 / 题字 / 装饰 | ❌   | 不进入快照                                                                                                                                                         |
| 运营单位名称              | ◐    | 城市目录有 `company`（只取参与拓扑的线路）；工程 JSON 没有                                                                                                         |
| 运营单位徽标              | ◐    | 有 CGoUI 内置城市图标时生成字标/徽标；CGoUI 未收录时用注册表 svglogo 兜底；都没有则纯文字字标                                                                      |

### 3.4 当前状态口径：默认快照排除什么（本轮明确定义）

判定基准是**服务端当前时刻**（离线测试可注入 `now`），规则实现集中在
`openmap-opening-schedule.ts`，投影在 `openmap-transit-network.ts` 的城市投影里。
**关闭「计入未开通区段」时（默认快照）不得包含**：

| 对象                                                 | 判定来源                                                                                       | 默认快照                                          | 计入未开通区段                |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------- |
| 未开通车站（`type: "no"` / `holdStations` / 未到点） | `data_stations.js` + `data_opening.js`（到点才转正，不抢跑）                                   | ❌ 不出现                                         | ✅ planned                    |
| 整线未开通线路                                       | 该线路所有车站都是 `type: "no"`（如沈阳 SYM06）                                                | ❌ 不进 `lineNames`/`lineCompanies`               | ✅ planned                    |
| 部分未开通线路                                       | 只保留**已开通区段**与线路名（如沈阳 9 号线东延、10 号线南延）                                 | ◐ 保留已开通部分                                  | ✅ 补齐未开通部分             |
| 已关闭/停运（终态 suspended 且无更晚 open）          | `data_opening_history.js` 的 `station-state{suspended}` / `line-state{state:"suspended"}` 终态 | ❌ 不出现                                         | ❌ 仍不出现（不是「未开通」） |
| 已拆除（终态 removed，永不复活）                     | `data_opening_history.js` 的 `state:"removed"`（含 `except` 里的站级 removed）                 | ❌ 不出现                                         | ❌ 仍不出现                   |
| 仅用于动态沿革演示的幽灵站台点                       | `CGO_OFFSTATION_PLATFORMS`（如长春 0124A/B 等 14 个）；以及**不在任何线路站序**里的车站        | ❌ 不出现                                         | ❌ 仍不出现                   |
| 装饰性线路（`isPointOnly: true`，如 Rwy 中国铁路）   | `data_lines.js`                                                                                | ❌ 整条跳过（线路名/运营单位/国铁散点都不进快照） | ❌ 仍跳过                     |

补充说明：

- `data_opening.js` 条目 `opensAt <= now` 才应用：`opensAs` 转正、`merge` 并入既有站并升级
  `mergedAs`（默认 `tsf`）、`holdStations` 仍保持未开通、`notOpenLines` 撤销 `data_notopen.js` 条目；
  **未来条目保持未开通**（`dataStatus.pendingOpeningScheduleIds` 可审计）；
- 已关闭/拆除/演示对象在**两种视图**（默认快照与 `unopenedTopology`）都不出现——打开开关只补
  「未开通（planned）」，不会把已关闭/拆除对象带回来；
- `suspended` 是「最后一笔状态」：后续 `open` 可恢复（如长春西安桥 2023-05-30 恢复），没有更晚 `open` 的
  才算关闭；`station-state{interchange}` 只表示站内换乘启用，不改变运营状态；
- 整线未开通线路因为不从 `lineNames`/`lineCompanies` 出去，默认摘要里的线路数、运营单位也不会带上它；
  打开「计入未开通区段」后完整拓扑里能画出来（线路名回退为从线路键推导的名称，如 `shenyang:SYM06` → `06号线`）。

### 3.5 为未开通线路 / 车站制作物料（模板库「计入未开通区段」）

城市数据里 `type: "no"` 的车站表示**暂缓开通**（例如沈阳 6 号线全线、9 号线东延、10 号线南延在建站）。默认口径下：

- OpenMap 快照的 `nodes/edges` 是**已开通视图**：未开通站被跳过、已关闭/拆除/演示对象被排除，
  线路在未开通处直接跨站连接；
- QQ 机器人、分享图等公共入口只读已开通视图，不会抽到未开通站。

需要**提前制作开通后物料**时，把线网来源切到该 OpenMap 城市（或上传的 OpenMap 工程），打开模板库 →
数据来源区 → 勾选 **「计入未开通区段」**：

- 车站候选、线路候选、导视牌模板库的「当前站 / 线路」、线路图站序（`routeStations`、当前站、下一站、开往终点）
  都会包含未开通车站（`operationStatus: 'planned'`）；
- 已关闭/拆除/仅沿革演示对象仍然不出现（见 3.4）；
- 预览 / 导出 / 模板库套用会把**含未开通站的完整拓扑**发给服务端解析，与开通后使用同一套站序 / 换乘 / 终点推导路径；
- 开关只影响物料工作台，不改变已保存的项目快照与机器人数据源；官方城市仍是内存只读快照。

### 3.6 示例线网 = CGo OpenMap 沈阳

- `GET /api/materials/transit-network-projects/sample` 现在由服务端调用 `loadOpenMapCityBundle('shenyang')`
  构建：`name = 沈阳示例线网`、`fileName = shenyang.json`、`sourceUrl = 实际命中的数据源根`、
  `licenseName = AGPL-3.0 / ODbL`、`licenseUrl = OpenMap LICENSE`、`snapshot = OpenMap 沈阳已开通视图`、
  `operators = 内置沈阳地铁官方字标 + OpenMap 城市源运营单位`、`supplement = 出入口/无障碍电梯资料`；
- **机器人侧「沈阳示例（sample）」与「官方城市 shenyang」现在等价**：两条链路都读同一个 bundle，
  都接 `supplement.stations`（出口 / 无障碍电梯 / 地面站）并按沈阳旧版 / 过渡样式历史区段生成候选；
  差别只在来源名称（`沈阳示例线网` / `CGo OpenMap · 沈阳`）与分享记录的 `dataSource` 分类。
  `/数据源 沈阳` 与 `/数据源 开放地图 沈阳` 统一存为 `sample`；
- 线路键规则不变：`shenyang:<lineId>`（如 `shenyang:SYM01`）；
- RMP 画廊沈阳示例（`railmapgen.org/rmp-gallery`）**已退役**；RMP 仍作为「导入工程」格式保留，
  上传入口与 `rmp-transit-network.ts` 不变；
- 旧静态文件 `data/shenyang-sample-station-exits.json` 仍留给「RMP 键（`stn_*` / `shenyang:sy*`）」的旧路径，
  新的示例线网节点 id 是 OpenMap 车站 id（如 `0101`）、线路键是 `shenyang:SYM*`，**不要混用**。

## 4. QQ 机器人：官方城市数据源（1..N 城）

群主或管理员在群里：

```
/数据源                                   # 查看本群当前来源
/数据源 服务器                            # 切回服务器线网
/数据源 示例                              # 切回沈阳示例线网（现在是 OpenMap 沈阳；/数据源 沈阳 同义）
/数据源 北京                              # 只从北京官方城市项目抽（「开放地图」前缀可省）
/数据源 北京 大连 长春                     # 从多个城市的站点中随机抽（1..12 个）
/数据源 全部                              # 只启用「已有本地样式」的城市，最多 12 个；超过会提示改选
/数据源 开放地图 北京                      # 兼容旧写法，前缀已可省
```

- 城市可用中文名或官方 id；机器人调 `/api/materials/openmap-cities` 解析（中文名/id 精确匹配，唯一模糊匹配），
  找不到会列出候选；
- **2026-12-01 起：随机物料的 OpenMap 数据源只从「已有本地样式」或「已确认可直接复用其他城市样式」的城市抽取**
  （`METRO_WAYFINDING_CITY_LOCAL_STYLES` 登记表；当前为北京 / 大连 / 长春 / 哈尔滨 / 呼和浩特 / 上海 / 香港 / 南京 / 福州 / 沈阳；
  福州于 2026-12-02 升级为「完善中」并纳入随机物料）。
  城市目录接口给每个城市下发 `localStyleSupported` / `localStyleId`，机器人据此在 `/数据源` 阶段就提示；
  未登记城市即使旧配置里已启用，随机物料也会返回 `openmap_city_unsupported` 并列出可抽取城市；
- **2026-12-02 起：沈阳可与其它城市混选**（`/数据源 沈阳 北京`）。随机物料按站抽取、按城市分别收敛——
  沈阳出全部地铁模板，其它城市只出本地样式导视牌；单写「示例」或只选沈阳时仍统一存为示例线网。
  混选里暂无本地样式的城市会被忽略并继续保存（成功回复提示忽略名单），只有全部选中城市都不支持时才不写配置；
- 沈阳单城统一存为示例线网（`/数据源 沈阳`、`/数据源 开放地图 沈阳` 等价），避免同一城市两套配置与两种牌面；
- 官方城市与示例线网一样**只开放地铁物料**（路牌、楼牌、公交站牌请切回服务器线网）；
- **沈阳以外的城市只出「已有本地样式能力」的模板（当前＝导视牌），并套当地本地样式**：机器人侧与工作台共用
  `metro-wayfinding-city-style.ts` 的本地样式口径（大连 / 长春为北京经典版式 + 沈阳默认深灰底，
  哈尔滨 / 呼和浩特为专属样式，未登记城市在网页模板库以北京经典兜底；本地样式均为近似还原、效果会有折损）；
  模板白名单是 `qqBotMaterialLocalStyleTemplateIds`，以后补齐本地样式的模板会自动放开；
- **多城混选按城市分别处理**：沈阳城市出全部地铁模板（含旧版 / 过渡样式历史区段），非沈阳城市只出本地样式导视牌；
  只有非沈阳城市时 `/盲盒` 保持 random、`/地铁` 映射为导视牌族，保证仍能出图；
- 从 N 个城市抽取时：先等概率选城市 → 再按该城市的真实数据对象（地铁站）抽样，换乘站按城市内同名站合并；
- 卡面必须展示来源与许可：`CGo OpenMap · <城市> · AGPL-3.0 / ODbL · centralgo.site`；
- 分享记录（`/m/...`）的 `dataSource` 也新增 `openmap`，后台「分享记录」可按「CGo OpenMap 城市」单独筛选；
  示例线网与官方城市都按第三方授权数据带水印，除非是机器人直接出图的免审图；
- 渲染请求体形如 `{ "kind": "metro_line", "dataSource": "openmap", "cities": ["beijing", "dalian"], "seed": "..." }`；
- **可靠性（2026-12-03 起）**：机器人物料链路给单个城市加载设 14 秒软截止时间（超时只让该城市失败，
  多城混选仍出其它城市）、失败后 45 秒负缓存（避免每次 `/盲盒` 重复等网络超时）；
  候选池按「数据源 + 城市列表 + 模板集合」缓存 10 分钟，部署后健康检查触发一次后台预热；
  整单请求由网页端 18 秒全链路软超时兜底，慢请求不再长期占用 2 个渲染并发槽。
- 官方城市数据不可用时返回 `openmap_unavailable`，群里提示「官方城市数据暂时不可用，可 /数据源 服务器 切回」；
- 按群保存的数据源配置向后兼容：旧文件里的 `sample` / `server` 原样读取，缺 `cities` 视为空。

## 5. 实现位置

| 模块                                            | 文件                                                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 安全 JS 字面量解析                              | `apps/web/lib/js-literal.ts`                                                                                                         |
| OpenMap 解析与快照投影（含城市排除口径）        | `apps/web/lib/openmap-transit-network.ts`                                                                                            |
| 当前状态判定（开通时刻/沿革/幽灵点）            | `apps/web/lib/openmap-opening-schedule.ts`                                                                                           |
| 出入口/设施 → 站内资料                          | `apps/web/lib/openmap-station-profiles.ts`                                                                                           |
| 官方城市源（拉取/缓存/回落/城市目录/baseUrl）   | `apps/web/lib/openmap-city-source.ts`                                                                                                |
| 本地管理员 localhost 联调判定（env + 会话）     | `apps/web/lib/openmap-local-source.ts`                                                                                               |
| 示例线网（OpenMap 沈阳）                        | `apps/web/lib/material-transit-network-sample.ts`、`app/api/materials/transit-network-projects/sample/route.ts`                      |
| 运营单位品牌组装                                | `apps/web/lib/metro-operator-brand.ts`、`apps/web/lib/data/metro-operator-brands.ts`                                                 |
| CGoUI 城市图标 path 数据                        | `apps/web/lib/data/cgo-city-logo-paths.ts`                                                                                           |
| 城市接口                                        | `apps/web/app/api/materials/openmap-cities/route.ts`、`[cityId]/route.ts`                                                            |
| 地铁查询（交路/车站/线路/首末班/直通，2026-12） | `apps/web/lib/openmap-metro-query.ts`（含 `data_timetable.js` 解析）、`app/api/metro/query/route.ts`、`lib/assistant/tools/metro.ts` |
| 工作台数据源 / 运营单位面板                     | `apps/web/components/transit-network-source-control.tsx`、`transit-network-operator-panel.tsx`                                       |
| 未开通拓扑视图 / 合并 helper                    | `apps/web/lib/material-transit-network-view.ts`                                                                                      |
| 机器人数据源                                    | `apps/web/lib/qq-bot-material.ts`、`integrations/qq-bot/src/material-sources.mjs`、`signage.mjs`                                     |

## 6. 验证

```powershell
node_modules\.bin\tsx.CMD scripts\checks\verify-openmap-transit-network.ts
node_modules\.bin\tsx.CMD scripts\checks\verify-metro-query.ts
node_modules\.bin\tsx.CMD scripts\checks\verify-material-unopened-sections.ts
node_modules\.bin\tsx.CMD scripts\checks\verify-transit-network-profiles.ts
node_modules\.bin\tsx.CMD scripts\checks\verify-material-server-source.ts
node --test "integrations/qq-bot/test/*.test.mjs"
node_modules\.bin\tsc.CMD -p apps\web\tsconfig.json --noEmit
```

不联网的 fixture：`scripts/checks/fixtures/openmap-city-fixtures.ts`（精简真实数据，来源与裁剪原则见
`scripts/checks/fixtures/README.md`）。`verify-openmap-transit-network.ts` 里另有一段「真实数据可选核对」，
只在本地存在 `tmp/openmap-data/` 时运行（CI 自动跳过）。

`verify-metro-query.ts` 用同一批城市 fixture **外加脚本内联的「交路 / foreign / 同名站 / 已关闭站 /
北京直通 / 四城首末班 / 跨城多城市」样本**，离线覆盖：`stationIds-wayN` 多交路解析、投影丢失的交路线路被还原、
装饰线与跨城线过滤、未开通/已关闭口径、站名中英文/前缀/歧义匹配、线路名归一化
（`1号线`/`一号线`/`地铁1号线`/`1`/`M1`）、直通白名单与降级文案、`/api/metro/query` 参数校验与
HTTP 状态、问一问 `metro_*` 工具注册/scope/格式化、**首末班**（大连逐站含 13↔3 支线贯通与工作日/休息日、
长春 `ccLine` 不 eval 提取+辽宁路剔除+夏/冬季、呼和浩特 directions、沈阳 stacard 逐站夏/冬季 + 官网入口、
哈尔滨空骨架；季节注入/边界、线路端点首末班与车站一致；无数据城市不出现空对象/不编造）、
**跨城搜索**（多城同名冲突、同城同名站合并、exact>prefix>contains 排序、线路名归一化、
offline/规划城市跳过、`station=`/`line=` 类型限定、合法空结果、partial deadline、
并发上限、10 分钟缓存/TTL/clear、默认全量候选与显式限量时 `total` 保留），以及本文档与 `tmp/feature-interface.md`
的契约是否同步。**不联网。**

同一脚本还覆盖**本地管理员 localhost:3000 联调**（不联网）：注入 fetch 断言 `baseUrl` 进入请求 URL、
按数据源根隔离缓存、本地源 `cache: 'no-store'`、官方源保持 `next.revalidate`；用临时 session store
（`os.tmpdir()`，跑完删除）断言 `resolveOpenMapLocalSource` 在「无 env / 非管理员 / 无会话 / 只读账号 /
本地管理员」下的启用与回退，以及响应头 no-store 与 `Vary: Cookie`。

需要真实联网的冒烟（可选）：

```powershell
node_modules\.bin\tsx.CMD -e "import('./apps/web/lib/openmap-city-source.ts').then(async (m) => { const b = await m.loadOpenMapCityBundle('shenyang'); console.log(b.snapshot.nodes.length, b.snapshot.edges.length, b.dataFiles, b.supplement?.stations.length, b.dataStatus); })"
```

（本机不要直接用 `pnpm`：工作区依赖检查会要求重新安装并因无 TTY 失败。）

## 7. 数据缺口（城市项目侧需补齐的内容）

实测五城（2026-11-29 抓取）的缺口矩阵与建议字段 schema 见
[`tmp/OPENMAP-CITY-DATA-REQUEST.md`](../tmp/OPENMAP-CITY-DATA-REQUEST.md)（可直接转发给城市项目会话）：

| 城市     | data_exits          | data_facilities              | data_opening     | data_timetable                                                         | 主要缺口                                                                |
| -------- | ------------------- | ---------------------------- | ---------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 沈阳     | ✅                  | ✅                           | ✅（空表）       | ✅ 逐站夏/冬季（`stacard/data.js`，1/2/3 号线全站、4/9/10 号线换乘站） | 数据最全；4/9/10 号线车站卡片覆盖不全，端点缺失的线路无法生成线路首末班 |
| 大连     | ✅（无 lines 字段） | ✅（位置段无出口编号）       | ✅（空表）       | ✅ 逐站逐线（含 13↔3 支线贯通区段）                                    | 出口无法按线路分组、无法推导无障碍电梯                                  |
| 长春     | ✅                  | ✅（位置段无「出入口」）     | ✅（2 条已过点） | ✅ 逐站两方向（首班分日、末班分季）                                    | 无法推导无障碍电梯                                                      |
| 哈尔滨   | ✅                  | ❌ 无文件                    | ❌ 无文件        | ❌ 空骨架                                                              | 缺设施/开通语义/首末班文件                                              |
| 呼和浩特 | ✅                  | ❌（文件是层级图，不是设施） | ❌ 无文件        | ✅ 逐站按终点                                                          | 缺设施与开通语义文件                                                    |

雨城通侧消费口径（建议城市项目遵循）：`data_exits.js` 每条口补 `lines`（线路名数组）；
`data_facilities.js` 的 `location` 用「地面-站厅 X出入口」明确到出口编号；`data_opening.js` 统一到点语义；
关闭/拆除状态首选在 `data_opening_history.js` 用终态 `removed`/`suspended` 表达，或后续新增
`data_station_status.js`（`status` / `historyOnly` / `closedAt`）。

与地铁查询相关的新增缺口（2026-12）：

- **交路线路不进入快照投影**：`stationIds-wayN` 线路在 `material-transit-network.ts` 的投影里整条丢失，
  查询接口靠重新解析原始 `data_lines.js` 绕过；物料工作台「从官方源加载城市」仍缺少这些线路。
  建议城市项目同时提供 `stationIds` 汇总站序，或后续把投影层升级为读交路；
- **交路线路上被 `data_opening.js` 补开的车站**：投影快照里没有这些站，查询接口只能用
  `data_stations.js` 的 `type: "no"` + `heldStationIds` 判断，可能滞后；建议城市项目在补开时同步改
  `data_stations.js` 站型，或后续把 `data_opening.js` 的站型映射暴露给查询层；
- **直通/共线/跨城关系**：OpenMap 无字段，目前靠 `OPENMAP_METRO_THROUGH_SERVICE_NOTES` 人工维护；
  新增关系请补白名单并注明来源与生效日期，不要写进线路站序；
- **首末班格式**：`data_timetable.js` 每个城市一套格式，沈阳另有 `stacard/data.js`（`SHENYANG_STACARD_DATA`）。
  接口目前适配大连（`DALIAN_TIMETABLE_DATA`）、长春（`ccLine` 构建）、呼和浩特（`GLOBAL_SCHEDULE_DATA`）、
  沈阳（`SHENYANG_STACARD_DATA` 夏/冬季 + `data_timetable.js` 官网入口）；南京、苏州等城市
  已有首末班文件但格式未适配，会返回 `timetableAvailable:false` +「格式暂未适配」说明。
- **沈阳 `stacard` 覆盖缺口**：车站卡片目前 1/2/3 号线全部车站、4/9/10 号线仅换乘站；10 号线等端点站
  没有卡片数据，线路响应会如实返回「未收录本线首末班」（车站级数据仍可查）。建议城市项目补齐各线全部车站卡片。
  新增城市/格式请按 `buildMetroCityTimetableDataset` 增加解析分支并同步本文件与
  `tmp/feature-interface.md` 第 5 节。
- **跨城搜索冷启动**：跨城索引按需加载约 40 个可用、非 offline 城市，每城只读站点/线路两个轻量文件；
  并发 10、单城软截止 2.5 秒、总体 8 秒。首查可能先返回 `partial:true`，后台继续补齐同一索引，
  索引缓存 10 分钟，后续请求复用缓存；此后台补齐不同于启动时预热全目录。

## 8. 暂未做 / 后续

- 本地管理员联调目前只切换 **「从官方源加载城市」两个接口**；示例线网接口
  （`transit-network-projects/sample`）与 QQ 机器人仍固定读官方源（示例是公开数据，本地联调主要用于
  核对尚未发布的城市数据）；如需示例线网也跟随本地源，需要把请求会话传入 sample 路由后复用同一判定；
- OM 包 ZIP（`*-openmap-bundle.zip`）上传与服务端解压；
- 完整拓扑里，整线未开通线路的线路名回退为从线路键推导（`shenyang:SYM06` → `06号线`），
  因为 `lineNames` 是已开通视图的真源；如需精确名称可后续给 `unopenedTopology` 增补 `lineNames`；
- 模板库的「计入未开通区段」开关不持久化到草稿/分享记录（每次打开工作台默认关闭）；
- 导出回 OpenMap；
- 官方城市目录与仓库的版本差异审计（当前直接跟随官方 `main`，缓存 1 小时）；
- 机器人城市列表的本地离线缓存（接口不可用时目前只给错误提示）。
