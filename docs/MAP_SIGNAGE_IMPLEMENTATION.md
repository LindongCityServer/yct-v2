# 道路方向标志、路口进口车道和限速

## 当前实施模型

- 保留 `place_direction`（地点方向）和 `exit_direction`（出口方向），增加 `road_guide`（路口及其他指路牌）、`bus_stop`（公交站牌）、`traffic_signal`（静态信号设备）。图片资产、摆放和路口由独立仓储管理，不混入 POI 图片相册。
- 摆放实例保存稳定 ID、世界、X/Z、absolute Y、地面 Y、正面朝向、宽高、支撑类型、可选 POI/路口/进口关联及 draft/published/archived 状态。
- 路口以稳定 ID 记录 X/Z 和实测路面 `groundY`，未补录高度的旧路口保留但不参与导航。各进口以稳定 ID 关联道路 marker 和可选稳定 roadShape ID，`headingDegrees` 表示车辆驶向路口的方向。车道按驾驶人视角左至右保存，可在管理后台调整顺序，每条车道可指定多个去向和目的地文字。该信息目前不生成任何路网连接，不影响现有路线拓扑。
- 道路线子形状提供稳定 `shapeMeta.id` 和可选 `speedLimitKmh`。创建编辑器草稿时只为缺失 ID 的旧线生成一次 ID，随后写回几何，重排子线保留 ID。
- 限速只参与出租车的逐道路段 ETA，缺省路段采用地图全局 `defaultDrivingSpeedKmh`；出租车巡航速度取法定限速的 90%。步行速度、公交/客运手工区间时间、路网连通和最短路策略保持不变。导航腿当前使用路线距离加权等效限速，因此列表 ETA 可按子段计算，导航时速表仍是整腿近似值，局部速度变化精度留待后续的分段导航速度模型。
- 标志图片采用 SHA-256 内容寻址，公开图像路由只读取已发布资产，管理员可预览 draft。牌面像素限制为 64–8192px 宽、32–8192px 高，允许 PNG、JPEG、WebP，最大 8MB。

## 当前运行状态与边界

后台 `/admin/map-signage` 工作台支持图片草稿上传、发布状态、牌面摆放、POI 关联和坐标复制，路口进口支持稳定 ID、道路关联、朝向、车道左至右排序、去向箭头和目的地文字。公开地图 API 只返回已发布记录，3D 层只在非平视近景显示已发布牌面，按 100 格半径裁剪并使用固定世界尺寸纹理。已关联 POI 的牌面可从 3D 牌面拾取打开 POI。

地图只在 3D 模式独立请求设施快照，不阻塞底图。当相机缩放距离和牌面到视图中心的 X/Z 距离都小于 100 格时才加载纹理，取两者较大值在 60–100 格渐隐。按实际世界筛选；历史地图未启用当前叠加层时隐藏。正背面独立，不镜像正面。没有实时信号控制或路线限制。后台保存后同浏览器的地图页会刷新该图层。

快照与图片分别配置 `YCT_MAP_SIGNAGE_STORE_PATH`、`YCT_MAP_SIGNAGE_IMAGE_DIR`。已登记旧图片仅在新目录缺文件，且旧文件的完整摘要、格式和尺寸均吻合时回读。上传和保存共用进程内写入队列，并以修订号比较、临时文件和原子替换写入。损坏的快照不会回退成空库。多进程/多实例写入仍需外部串行化、文件锁或数据库。

## LDSign / LDSignal 离线接入

`yct.facilities.v1` **是雨城通的交换清单，不是模组原生导出接口**。所查版本没有提供包含全服真实摆放的通用 HTTP 接口。除清单外，还能直接选择 LDSign 离线城市巡检 JSON。整理实际安装格、成品图和本服索引的工作由服主在授权离线副本上进行。不要向雨城通提供整个存档、原始日志或启动器；不要运行外部模组脚本、扫描在线 LevelDB 或拿演示包覆盖本服索引。

1. 在 `/admin/map-signage` 上传授权的成品 PNG/JPEG/WebP，复制图片 ID。按同一批次使用相同的授权说明；不同许可拆成不同文件。授权链接必须是可公开的 HTTPS 链接，不能带私密参数。原始图、路名数据与代码许可不同，参见 [LDSign 许可与来源](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/README.md) 及 [GB 第三方生成器说明](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/GB.md)。本实现不分发模组素材、字体或生成器。
2. 选择「模组离线导入」，每个 JSON 最多 4 MiB、500 条记录，限主世界，`worldId` 取页面当前值。浏览器仅在本机解析原始索引，预览坐标、正背面、尺寸和来源。确认授权后追加待保存草稿，再点击「保存修订」。一条不合法整批拒绝；同批安装格重复、已有来源 ID、错误世界或版本、图片不存在/已归档/类型不符都不会覆盖原有记录。`sourceRecordId` 使用实例内稳定的字母数字或 `_:-`，不超过 120 字符；勿把可复用的素材槽位当成摆放 ID。
3. 复核位置后另行发布摆放与所有引用的图片；撤销任一面后整条不再显示。上传本身会写入草稿图片；仅预览清单不会保存摆放。**单独发布图片即允许通过图片路由公开访问**，即使摆放未发布。同一字节被多个资产复用时，只要还有一条资产发布，图片仍可访问。已保存来源、世界与图片引用不可原地替换；更换素材需要显式移除旧摆放并保存，再重新导入。公开快照包含已发布设施的规范化来源、署名和许可，不含管理员账号、原始索引、配时或倒数。

以下均为合成示例。请换成本服实际 ID、坐标和许可，核实授权后才可将 `rightsConfirmed` 改为 `true`。可选 `markerId` 是雨城通 POI ID，不是模组的方块、路线或槽位编号。所有坐标数组均为 `[X,Y,Z]`，`groundY` 为当地地面绝对高度。

### LDSign 1.22.17：城市巡检报告与双面路名牌

支持 [1.22.17 实验版的巡检格式](https://github.com/LindongCityServer/LDSign/blob/95f60c763f48b285985ac0980fadf15d4b4db6ee/gb_city.py)；既有 [1.22.14](https://github.com/LindongCityServer/LDSign/releases/tag/v1.22.14) 交换清单仍可使用。

1. 在后台「模组离线导入」直接选择离线巡检产出的 `report.json`，无需改为清单。文件上限 4 MiB，`signs`、`errors` 各不超过 10000 项。两个数组均必需，不能为导入方便而手动删除异常。报告不含公交站牌、信号箱或雨城通图片 ID。
2. 仅接受 `['固化', 槽位, [0,X,Y,Z], row]`。主世界以外、预览、只有索引没有坐标、缺块、重复原点、同槽版本冲突和贴图异常会跳过并计数；无法定位的异常拒绝整份报告。实例 ID 以维度和原点生成，例如 `gb:0:650:69:-3`。同一槽位可在不同原点重复摆放。
3. 选择本服实际版本，按路名、坐标或槽位筛选（每次列出前 100 个匹配项），逐条关联已上传的授权图片。填写当地实测地面绝对 Y、许可名称、公开 HTTPS 许可链接和图片署名；核对展示授权后点「预览巡检记录」。确认世界和牌面后只追加到待保存草稿，可切回导入页继续选取。原始报告留在浏览器，不随保存请求上传。
4. 新版 [`AJ2` 菜单版式](https://github.com/LindongCityServer/LDSign/blob/95f60c763f48b285985ac0980fadf15d4b4db6ee/gb/menu.json) 为 3×2；[八字段 `AJ` 设计记录](https://github.com/LindongCityServer/LDSign/blob/95f60c763f48b285985ac0980fadf15d4b4db6ee/gb_studio.py) 以第八项的 `size`（3×1、3×2、4×2 或 5×2）计算外框。有 `back` 必须再选背面成品图，清单用同级 `backAssetId`。背面独立构图，不由正面翻转生成。

### LDSign 1.22.14 / 1.22.17：指路牌、公交站牌清单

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

- 指路牌：从相同实例的 `dist/gb/index.json[j][0]` 取 `row`，并从实际放置记录取得 `anchor`。按 [gb.js](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/gb.js) 的起始承载格、[gb_pack.py](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/gb_pack.py) 的贴合深度和 [menu.json](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/gb/menu.json) 的 54 个入口及 4 个旧编号换算版式外框中心。大牌取正面左下格，小牌取中心安装格并等比缩至长边最多 1.875 格；42–51 的标志位 29 区分旧三行和新版两行。正面方向 `0/1/2/3` 对应北/西/南/东；贴合码 `1/2/3/8/16` 分别表示细杆/方杆/粗杆/墙/居中。33–35 用地点方向，43、45、47、48、51 用出口方向，其余用指路牌。除定位和分类外，只保留下文列出的规范化可见文字，不执行文字排版或自动补齐预告牌。请按**整牌**提交正面成品，透明边距要与外框匹配。
- 公交：没有站牌可省略 `busIndex`；有站牌时从同一批的 `dist/bus/index.json` 提取所示五个数组，保持槽位顺序。`base` 是五格底座；`layers` 由下至上取三层 `ldsy:busN_1/2/3` 的 `[N,ldsy:panel]`，缺省面板值为 0；`head` 是 `ldsy:busN_4` 的 N。按 [bus.js](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/bus.js) 三层组合反查活动槽位并核对牌头，不能仅用牌头、站名或附近公交点。`slots` 中各方向为 `[线路键,从0开始的站序,是否始发]`，普通最多六个，`intercity` 最多两个。保留选择顺序，不重算时刻和票价。图片按整杆五格高、实测宽度提交，背面可选，默认不显示。参见 [公交编译说明](https://github.com/LindongCityServer/LDSign/blob/v1.22.14/BUS.md)。

### LDSignal 1.4.4 / 1.6.7 / 1.6.17 / 1.8.7：静态设备

[1.8.7 布局](https://github.com/LindongCityServer/LDSignal/blob/v1.8.7/BP/scripts/main.js)仍使用 `ls1:`。1.6.7 起大箱支持 128 个设备，并支持立柱式行人灯。仅 1.8.7 接受 [S1 简易配时](https://github.com/LindongCityServer/LDSignal/blob/v1.8.7/BP/scripts/phase.js)，只核对标记和 17 个整数的结构，不保存或应用配时、倒数和感应参数。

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

## 从设施到导航提示

### 运营录入

1. 在「路口进口车道」录入路口 X/Z 和路面 `groundY`，不是灯头或牌面中心的 Y。新增时显示地图默认值，请核对实测值。按驶向路口的方向填写进口航向（北 0°、东 90°、南 180°、西 270°）。选择道路，再选择对应子线。多子线必须有唯一的 `shapeMeta.id`，不要填写数组序号、内部图节点键或 `legacy-line-N`。旧式单线可只关联道路。
2. 新进口默认“车道待核实”（`lanesPending: true`，`lanes: []`），可以先绑定灯头和指路牌，不显示或播报虚构的车道。添加首条车道后开始使用实测分布，删除最后一条则恢复待核实。既有非空车道数据不需要迁移。从驾驶人视角左到右录入车道；同一条车道有直行和左转箭头，就在这一条里同时选择两种去向。不要把指路牌列数、灯头数或路宽当作车道数。车道的目的地备注不作为播报文字。
3. 在「方向标志」把每个摆放关联到同一世界内的路口，再选对应进口。核对正面是否对着来车：例如东行进口是 90°，司机看见的正面朝西、为 270°。仅有 POI 关联、没有进口，不能用作导航依据。切换路口会清空进口；删除进口会解除其摆放关联，不删除已上传图片。
4. 新增或改动已发布绑定时，后台和保存接口都核对公开地图道路。道路快照缺失、跨世界、道路或子线 ID 失效时，先保留草稿再修复；未改动的旧绑定不阻塞无关保存。路口、设施、引用的正背面图片均须发布。单独发布路口可以提供车道提示，但不等于该处有信号灯。

### 提示规则与边界

- **去向**：根据[交叉口布局](https://github.com/LindongCityServer/LDSign/blob/95f60c763f48b285985ac0980fadf15d4b4db6ee/gb_layout.js)和[版式渲染规则](https://github.com/LindongCityServer/LDSign/blob/95f60c763f48b285985ac0980fadf15d4b4db6ee/gb.js)，只从字段齐全、没有自定义覆写的 `1` / `LD` 读取可见的直、左、右去向。隐藏字段不读；“此路不通”不作目的地，也不改变通行规则。交路、严管路及部分版式的正背路名只用于后台核对。旧来源没有语义时不读图、不猜文字，需按原始数据复核后重新导入。多个牌面给出不同去向时不播该去向。
- **匹配**：首次导航与实时重规划使用同一套已发布数据筛选。按实际走过的进口道路、子线、进入方向和路面高度判断，不看路名或相机方向。动作点与路口距离上限 8 格，高度差不超过 2 格，方向差不超过 25°。牌面/灯头侧向偏差不超过 18 格，指路牌只取本次走过的进口段（最远提前 160 格），信号沿行驶方向距路口不超过 30 格。缺高度、重复匹配、过期子线或损坏快照都不产生该提示。导航不请求贴图，不依赖 3D 或 100 格近景开关；已有行程没有实时订阅设施变化，撤回后需重新规划或重开导航，跨进程缓存最多 5 秒。
- **信号**：同一进口的多个机动车灯头合并成一个“信号灯路口”。步行只认行人灯、立柱式行人灯，不使用汽车灯或车道建议。控制箱、按钮、计时器、LED 和屏幕不构成信号提示。没有灯色、放行时间、倒计时或“第几个红绿灯”的推断。
- **车道**：仅打车的道路段按直行、左转或右转高亮对应车道，混合车道保留全部箭头。非连续推荐按左起序号表述；所有车道均可用时不再口头要求选道。轻微转向、接驳、上下车及终点不推断转向车道。
- **播报**：简洁档保持短指令，标准、详细档合并灯口、去向和车道信息。已确认送播的扩展信息不在近提醒里重复。沿同一子线直穿时，只有确认路口且确有提示才补直行点，与其他动作和起终点至少间隔 30 格及约 25 秒；不新增减速或等待。实时定位过期、偏航、疑似逆行或正在重算时隐藏设施提示，重算后重新匹配。路线几何、通行性、估时和费用仍由原引擎决定。

## 验证

`pnpm map:signage:check` 覆盖模组格式向量、巡检异常、绑定、发布撤回、磁盘与路由处理器、Three.js 方向与射线、首次导航和重算；`pnpm map:navigation:check` 覆盖导航卡片模型、分档播报、计数与语言。设置 `PLAYWRIGHT_MODULE_PATH` 指向已安装的 Playwright 并运行 `node --import tsx scripts/checks/verify-map-signage-browser.mjs`，用 Edge 验证隔离的上传、两类导入、绑定和发布。

以上使用合成数据，不代表已核对实际游戏。上线前请在授权的停服副本里选一个地面路口和一个高架交叠路口，逐一比对真实报告、正背面、信号设备、进口方向和车道顺序。分别从正向、反向和辅路试走；再测试撤回后重算、弱网偏航恢复、移动端完整叠层和实际语音设备。
