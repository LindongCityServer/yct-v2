# 历史瓦片版本配置

历史地图的数据由运维人工归档：把某一期的瓦片快照放到独立目录（或独立静态站点），
再在本仓库的环境变量里登记一条版本。服务端只读取登记过的版本，客户端无法自造版本。

配置入口：`YCT_TILE_HISTORY_VERSIONS`，值为 JSON 数组。示例见 `.env.example`。

## 版本粒度

粒度由运维决定（推荐按年份或季度），但每条版本必须提供：

| 字段            | 说明                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| `id`            | 稳定标识，仅小写字母、数字、连字符，最多 64 字符；进入 URL 与缓存键。**发布后不能改**。               |
| `name`          | 展示名称，例如「2024 年初」。                                                                         |
| `worldDataDate` | 世界数据日期 `YYYY-MM-DD`；**确实未知时必须写 `null`**，不能用归档/上传日期代替。                     |
| `dateNote`      | 可选补充说明，例如「仅覆盖主城」。                                                                    |
| `tileTemplate`  | 该快照的瓦片模板，必须包含 `{x}`、`{y}`、`{z}`；支持 `{xd}`、`{yd}`。仅服务端使用，不会下发给客户端。 |
| `coverage`      | 快照覆盖的世界矩形：`minX`、`minZ`、`maxX`、`maxZ`。视口/瓦片超出覆盖范围时直接留空，不发请求。       |
| `zoomRange`     | 该快照可用的瓦片缩放范围 `minZoom` / `maxZoom`。超出时切换会收拢并提示。                              |
| `status`        | `active` 或 `archived`；`archived` 不再出现在选择列表，也不再被代理服务提供。                         |

排序与切换：日期已知的 `active` 版本按 `worldDataDate` 升序，日期未知的版本排在最后，
且不参与「上一期/下一期」。首尾没有相邻版本时按钮禁用。

## 归档上一版静态地图（同一站点版本化子目录）

`map.shangxiaoguan.top` 是 uNmINeD 的纯静态输出，重新生成时 uNmINeD 会覆盖 `tiles/`。
只要在生成前把上一版的 `tiles/` 挪到同一站点的版本化子目录，就能直接作为历史版本登记：
同一个站点的静态文件，同盘移动不占额外空间，也不需要新的服务器或对象存储。

### 目录约定

下面以 `C:\wwwroot` 为例，实际路径按服务器现状替换：

```text
C:\wwwroot\map.shangxiaoguan.top\          # uNmINeD 的输出目录，随时会被重新生成覆盖
C:\wwwroot\map-archive\2026-12-14\tiles\   # 上一版瓦片；归档目录放在输出目录之外
```

归档目录不要放在 uNmINeD 的输出目录内部：重新生成时工具会清理输出目录下的地图文件，
放在外面才能保证快照长期不变。只归档 `tiles/` 就够了；如果想继续用 uNmINeD 自带的浏览页
看旧快照，把 `index.html`、`unmined.js` 等整站文件一并复制到 `C:\wwwroot\map-archive\<id>\` 即可，
YCT 不会读取它们。

### 1. 移动旧瓦片（在生成新地图之前）

同一块盘用 `Move-Item` 几秒完成，跨盘只能复制：

```powershell
$mapRoot = 'C:\wwwroot\map.shangxiaoguan.top'
$archiveId = '2026-12-14'
$archiveRoot = "C:\wwwroot\map-archive\$archiveId"

New-Item -ItemType Directory -Force -Path $archiveRoot | Out-Null
Move-Item -LiteralPath "$mapRoot\tiles" -Destination "$archiveRoot\tiles"
Copy-Item -LiteralPath "$mapRoot\unmined.map.properties.js" -Destination $archiveRoot
Copy-Item -LiteralPath "$mapRoot\unmined.map.regions.js" -Destination $archiveRoot
```

`properties.js` / `regions.js` 只是留档，用于事后核对日期、层级和瓦片格式；历史模式不会读取它们。

### 2. 让归档目录可以被 HTTP 读取

在 `map.shangxiaoguan.top` 的 Nginx server 块里加一条只读路由（宝塔：网站 → 配置文件），
这样归档和 uNmINeD 的覆盖范围彻底解耦：

```nginx
location ^~ /archive/ {
    alias C:/wwwroot/map-archive/;
    autoindex off;
    limit_except GET HEAD { deny all; }
    expires 365d;
}
```

```powershell
curl.exe -I "https://map.shangxiaoguan.top/archive/2026-12-14/tiles/zoom.0/-1/-1/tile.-5.-4.jpeg"
# 期望 200；Content-Type 为 image/*。返回 octet-stream 也能用（代理会按文件头识别），
# 但建议顺手在 Nginx 里补 image/webp 等 MIME，便于其他客户端直接访问。
```

### 3. 登记版本

`YCT_TILE_HISTORY_VERSIONS` 追加一条。`tileTemplate` 指向归档目录，**扩展名用快照自己的格式**：
这一版是 jpeg 就写 `.jpeg`；以后用 webp 导出的快照写 `.webp`，两者可以并存：

```dotenv
YCT_TILE_HISTORY_VERSIONS=[{"id":"2026-12-14","name":"2026 年 12 月","worldDataDate":"2026-12-14","tileTemplate":"https://map.shangxiaoguan.top/archive/2026-12-14/tiles/zoom.{z}/{xd}/{yd}/tile.{x}.{y}.jpeg","coverage":{"minX":-102400,"minZ":-25600,"maxX":14848,"maxZ":19968},"zoomRange":{"minZoom":-8,"maxZoom":3},"status":"active"}]
```

必须现场核对的点：

- `id` 发布后不能改（进 URL 与缓存键）；建议直接用归档日期。
- `worldDataDate` 是**世界数据日期**，不是归档日期；不确定就写 `null`。
- `zoomRange` 按快照实际导出的层级填；写窄了只会让切换被收拢并提示，不会报错。
- `coverage` 是**世界坐标矩形，不是探索区域轮廓**。不要直接抄 `unmined.map.properties.js`
  的 `minRegionX/minRegionZ/maxRegionX/maxRegionZ`：uNmINeD 只保证「至少探索过一点」，
  世界边缘一个孤立 chunk 就能把这些值撑到整张世界地图，覆盖框随之失去意义。
  上例按 2026-12 的探索现状取主区矩形（x 约 -102400…14848，z 约 -25600…19968），
  已经剔除几处几十万格开外的孤立区块；框外区域在历史模式下留白。
- 历史模式不读 `regions` 索引，只按 `coverage` 矩形决定取哪些瓦片，
  所以 `coverage` 必须自己给，且宁可按主区收一点。

### 4. 验证

```powershell
# 版本清单：history 数组应出现新版本
curl.exe -s "https://yct.shangxiaoguan.top/api/map/tile-providers"

# 历史瓦片：期望 200 + X-YCT-Tile-Version: 2026-12-14
curl.exe -s -o NUL -D - "https://yct.shangxiaoguan.top/api/map/tile-proxy?version=2026-12-14&z=0&x=-5&y=-4"
```

再到 `/map` 打开「历史地图」，确认瓦片能加载、上一期/下一期按日期排序、分享链接能复现视图。
缺图会显示斜线占位并提示缺失数量，属于预期行为。

### 5. 再生成新地图

确认旧版本可切换之后，才让 uNmINeD 重新生成到 `C:\wwwroot\map.shangxiaoguan.top\`。
新瓦片的扩展名由站点 `imageFormat` 决定（jpeg / png / webp），YCT 的静态 Provider 会自动跟随，
不需要改模板或环境变量。

### 6. 后续维护

- 空间：整套 12 个层级大约 50 万张瓦片（按当前探索区域估算），现有 jpeg 在 5 GB 量级，
  高层级占绝大多数；换成 webp 导出后通常还能再小一半左右。
- 磁盘紧张时只归档低层级（例如从 `zoom.-8` 到 `zoom.1`），`zoomRange` 相应收窄即可。
- 不再需要某个快照时，把 `status` 改成 `archived`：它从选择列表消失、代理不再提供，
  文件可以保留，旧分享链接会回退到当前地图并提示。

## 缺数据与不回退

历史模式只渲染所选版本自己的瓦片：

- 瓦片不存在或上游失败时，`/api/map/tile-proxy` 返回 `404` + `X-YCT-Tile-Empty`，
  前端显示斜线占位并提示缺失数量；
- 不会把当前地图瓦片作为兜底，也不会请求当前瓦片；
- 超出 `coverage` 的区域不请求，显示为空白底色。

## URL、缓存与分享

- `GET /api/map/tile-proxy?version=<id>&z=...&x=...&y=...`：`version` 优先于 `source`；
  未知、格式非法或已下架的版本一律返回 404，绝不回退当前瓦片。
- 历史瓦片响应带 `Cache-Control: public, max-age=31536000, immutable`，
  `ETag` 形如 `W/"yct-history-<id>-<upstream>"`，不同版本永远不同。
  缺图响应为 `Cache-Control: no-store`，避免空图被长期缓存。
- 最近视口不再使用 `regionIndex`（它描述当前地图），只按版本 `coverage` 裁剪。
- 分享链接：`/map?hv=<id>&hx=<x>&hz=<z>&hzoom=<zoom>`。坐标保留 1 位小数；
  打开链接后首次解析一次，之后视图稳定时同步回地址栏。版本不存在/已下架会回到当前地图
  并显示提示，非法视图参数会回到默认视图并显示提示。
- 未登录用户与登录用户读取同一份服务端版本清单，链接结果一致；版本选择不写入 localStorage。

## 运维检查清单

1. 快照目录完整、模板能直接取到图片（404 应为真实缺失，而不是路径写错）；
   `tileTemplate` 的扩展名与快照实际格式一致（jpeg / png / webp 都支持，但不做自动探测）。
2. `worldDataDate` 与快照实际数据日期一致；不确定就写 `null`。
3. `coverage` 与快照范围一致，避免把大片空白算进覆盖区；不要用 `minRegionX` 那组世界边界代替。
4. `status` 置为 `archived` 前，确认旧分享链接可以接受回退到当前地图。
5. 发布后检查 `/api/map/tile-providers` 的 `history` 数组与日志中的配置告警。
