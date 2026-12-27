# 道路方向标志、路口进口车道和限速

## 当前实施模型

- 保留 `place_direction`（地点方向）和 `exit_direction`（出口方向），增加 `road_guide`（路口及其他指路牌）、`bus_stop`（公交站牌）、`traffic_signal`（静态信号设备）。图片资产、摆放和路口由独立仓储管理，不混入 POI 图片相册。
- 摆放实例保存稳定 ID、世界、X/Z、absolute Y、地面 Y、正面朝向、宽高、支撑类型、可选 POI/路口/进口关联及 draft/published/archived 状态。
- 路口以稳定 ID 记录 X/Z。各进口以稳定 ID 关联道路 marker 和可选稳定 roadShape ID，`headingDegrees` 表示车辆驶向路口的方向。车道按驾驶人视角左至右保存，可在管理后台调整顺序，每条车道可指定多个去向和目的地文字。该信息目前不生成任何路网连接，不影响现有路线拓扑。
- 道路线子形状提供稳定 `shapeMeta.id` 和可选 `speedLimitKmh`。创建编辑器草稿时只为缺失 ID 的旧线生成一次 ID，随后写回几何，重排子线保留 ID。
- 限速只参与出租车的逐道路段 ETA，缺省路段采用地图全局 `defaultDrivingSpeedKmh`；出租车巡航速度取法定限速的 90%。步行速度、公交/客运手工区间时间、路网连通和最短路策略保持不变。导航腿当前使用路线距离加权等效限速，因此列表 ETA 可按子段计算，导航时速表仍是整腿近似值，局部速度变化精度留待后续的分段导航速度模型。
- 标志图片采用 SHA-256 内容寻址，公开图像路由只读取已发布资产，管理员可预览 draft。牌面像素限制为 64–8192px 宽、32–8192px 高，允许 PNG、JPEG、WebP，最大 8MB。

## 当前运行状态与边界

后台 `/admin/map-signage` 工作台支持图片草稿上传、发布状态、牌面摆放、POI 关联和坐标复制，路口进口支持稳定 ID、道路关联、朝向、车道左至右排序、去向箭头和目的地文字。公开地图 API 只返回已发布记录，3D 层只在非平视近景显示已发布牌面，按 100 格半径裁剪并使用固定世界尺寸纹理。已关联 POI 的牌面可从 3D 牌面拾取打开 POI。

地图只在 3D 模式独立请求设施快照，不阻塞底图。当相机缩放距离和牌面到视图中心的 X/Z 距离都小于 100 格时才加载纹理，取两者较大值在 60–100 格渐隐。按实际世界筛选；历史地图未启用当前叠加层时隐藏。正背面独立，不镜像正面。没有实时信号控制或路线限制。后台保存后同浏览器的地图页会刷新该图层。

快照与图片分别配置 `YCT_MAP_SIGNAGE_STORE_PATH`、`YCT_MAP_SIGNAGE_IMAGE_DIR`。已登记旧图片仅在新目录缺文件，且旧文件的完整摘要、格式和尺寸均吻合时回读。上传和保存共用进程内写入队列，并以修订号比较、临时文件和原子替换写入。损坏的快照不会回退成空库。多进程/多实例写入仍需外部串行化、文件锁或数据库。

## LDSign / LDSignal 离线接入

`yct.facilities.v1` **是雨城通的交换清单，不是模组原生导出接口**。所查版本没有提供包含全服真实摆放的通用 HTTP 接口。此处仅实现清单消费端；整理实际安装格、成品图和本服索引的工作由服主在授权离线副本上进行。不要向雨城通提供整个存档、原始日志或启动器；不要运行外部模组脚本、扫描在线 LevelDB 或拿演示包覆盖本服索引。

1. 在 `/admin/map-signage` 上传授权的成品 PNG/JPEG/WebP，复制图片 ID。按同一批次使用相同的授权说明；不同许可拆成不同文件。授权链接必须是可公开的 HTTPS 链接，不能带私密参数。原始图、路名数据与代码许可不同，参见 [LDSign 许可与来源](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/README.md) 及 [GB 第三方生成器说明](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/GB.md)。本实现不分发模组素材、字体或生成器。
2. 选择「模组离线导入」，每个 JSON 最多 4 MiB、500 条记录，限主世界，`worldId` 取页面当前值。浏览器仅在本机解析原始索引，预览坐标、正背面、尺寸和来源。确认授权后追加待保存草稿，再点击「保存修订」。一条不合法整批拒绝；同批安装格重复、已有来源 ID、错误世界或版本、图片不存在/已归档/类型不符都不会覆盖原有记录。`sourceRecordId` 使用实例内稳定的字母数字或 `_:-`，不超过 120 字符；勿把可复用的素材槽位当成摆放 ID。
3. 复核位置后另行发布摆放与所有引用的图片；撤销任一面后整条不再显示。上传本身会写入草稿图片；仅预览清单不会保存摆放。**单独发布图片即允许通过图片路由公开访问**，即使摆放未发布。同一字节被多个资产复用时，只要还有一条资产发布，图片仍可访问。已保存来源、世界与图片引用不可原地替换；更换素材需要显式移除旧摆放并保存，再重新导入。公开快照包含已发布设施的规范化来源、署名和许可，不含管理员账号、原始索引、配时或倒数。

以下均为合成示例。请换成本服实际 ID、坐标和许可，核实授权后才可将 `rightsConfirmed` 改为 `true`。可选 `markerId` 是雨城通 POI ID，不是模组的方块、路线或槽位编号。所有坐标数组均为 `[X,Y,Z]`，`groundY` 为当地地面绝对高度。

### LDSign 1.22.14：指路牌、公交站牌

```json
{
  "format": "yct.facilities.v1",
  "worldId": "lindong-overworld",
  "dimension": "minecraft:overworld",
  "moduleId": "LDSign",
  "moduleVersion": "1.22.14",
  "license": {
    "licenseName": "待核实",
    "licenseUrl": "https://example.org/rights",
    "attribution": "示例，勿发布",
    "rightsConfirmed": false
  },
  "busIndex": {
    "slots": [
      ["", []],
      [
        "示例站",
        [
          ["0123456789abcdef", 2, false],
          ["fedcba9876543210", 0, true]
        ],
        "intercity"
      ]
    ],
    "owners": [
      [0, 0, 0],
      [2, 3, 4]
    ],
    "panels": [
      [0, 0, 0],
      [1, 0, 2]
    ],
    "heads": [0, 8],
    "active": [0, 1]
  },
  "records": [
    {
      "type": "guide",
      "sourceRecordId": "g1",
      "title": "示例十字路口",
      "assetId": "guide",
      "groundY": 64,
      "anchor": [12, 70, -25],
      "row": ["1", ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"], 0, 0, 16]
    },
    {
      "type": "bus",
      "sourceRecordId": "b1",
      "title": "示例站牌",
      "assetId": "bus",
      "backAssetId": "rear",
      "groundY": 64,
      "base": [2, 64, -1],
      "dir": 1,
      "widthBlocks": 1,
      "layers": [
        [2, 1],
        [3, 0],
        [4, 2]
      ],
      "head": 8
    }
  ]
}
```

- 指路牌：从相同实例的 `dist/gb/index.json[j][0]` 取 `row`，并从实际放置记录取得 `anchor`。按 [gb.js](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/gb.js) 的起始承载格、[gb_pack.py](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/gb_pack.py) 的贴合深度和 [menu.json](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/gb/menu.json) 的 54 个入口及 4 个旧编号换算版式外框中心。大牌取正面左下格，小牌取中心安装格并等比缩至长边最多 1.875 格；42–51 的标志位 29 区分旧三行和新版两行。正面方向 `0/1/2/3` 对应北/西/南/东；贴合码 `1/2/3/8/16` 分别表示细杆/方杆/粗杆/墙/居中。33–35 用地点方向，43、45、47、48、51 用出口方向，其余用指路牌。仅解析定位和分类所需的字段，不执行文字排版或自动补齐预告牌。请按**整牌**提交正面成品，透明边距要与外框匹配。
- 公交：没有站牌可省略 `busIndex`；有站牌时从同一批的 `dist/bus/index.json` 提取所示五个数组，保持槽位顺序。`base` 是五格底座；`layers` 由下至上取三层 `ldsy:busN_1/2/3` 的 `[N,ldsy:panel]`，缺省面板值为 0；`head` 是 `ldsy:busN_4` 的 N。按 [bus.js](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/bus.js) 三层组合反查活动槽位并核对牌头，不能仅用牌头、站名或附近公交点。`slots` 中各方向为 `[线路键,从0开始的站序,是否始发]`，普通最多六个，`intercity` 最多两个。保留选择顺序，不重算时刻和票价。图片按整杆五格高、实测宽度提交，背面可选，默认不显示。参见 [公交编译说明](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/BUS.md)。

### LDSignal 1.4.4 / 1.6.7：静态设备

```json
{
  "format": "yct.facilities.v1",
  "worldId": "lindong-overworld",
  "dimension": "minecraft:overworld",
  "moduleId": "LDSignal",
  "moduleVersion": "1.6.7",
  "license": {
    "licenseName": "待核实",
    "licenseUrl": "https://example.org/rights",
    "attribution": "示例，勿发布",
    "rightsConfirmed": false
  },
  "pages": {
    "ls1:minecraft:overworld:-1,4,2": "[[\"2g3mt4p\"],{\"291\":[0,\"35 GRGGRRRR\",0,0,true,0]}]"
  },
  "records": [
    {
      "type": "signal",
      "sourceRecordId": "s1",
      "title": "示例静态设备",
      "assetId": "light",
      "block": [-11, 70, 31],
      "groundY": 64,
      "blockId": "lds:through",
      "facing": "east",
      "size": [0.75, 1.875]
    }
  ]
}
```

`pages` 只放相关的 `ls1:` 动态属性**原始字符串值**。按 [1.4.4](https://github.com/LindongCityServer/LDSignal/blob/v1.4.4/BP/scripts/main.js) 和 [1.6.7](https://github.com/LindongCityServer/LDSignal/blob/v1.6.7/BP/scripts/main.js) 的分区和控制箱布局解析设备位置、类别、杆号和通道，再与现场方块 ID、位置逐一核对。只导入 `records` 列出的设施，不把整页自动上图。朝向不在控制箱布局中，需实测正面 `facing`；`size` 为实测宽高，中心按安装格中央估计（太阳能底座上方 0.9 格），必要时在草稿中校准。新版 `~` / `#` 编码中的连续灯带会读过长度字段，暂不把灯带、地砖和道钉作为竖直牌面绘制。信号设备只用授权的静态示意图，不能用通道、配时或本地时钟推算当前红绿灯。

## 验证

`pnpm map:signage:check` 包含模组格式向量、发布撤回、真实磁盘与路由处理器、Three.js 方向与射线测试。可设置 `PLAYWRIGHT_MODULE_PATH` 指向已安装的 Playwright 并运行 `node --import tsx scripts/checks/verify-map-signage-browser.mjs`，用 Edge 验证隔离的上传、导入、保存和发布。两者均使用测试数据，不等同于本服坐标或客户端画面验收。
