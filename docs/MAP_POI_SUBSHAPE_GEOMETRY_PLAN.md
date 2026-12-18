# POI 统一子形状几何需求整理（讨论稿）

更新时间：2026-12-18

> 状态：需求整理，**未实现**。按当前安排不随现有版本（2.34.x）发版。
> 范围：POI 几何数据格式、后台几何工作台、POI 语义色、地图渲染与路网、旧标记点兼容。
> 相关：[多形状区域现状](MAP_POI_TRANSLATIONS_AND_SHAPES.md)、[地图接入](MAP_INTEGRATION.md)、
> [25D 挤出](MAP_25D_EXTRUSION.md)、[管理后台测试](ADMIN_TESTING.md)。

## 1. 需求摘要

### 1.1 已明确的方向

1. **区域几何保留矩形与多边形的区分，但单形状不再是能力终点**：`Rectangle` / `Polygon`
   仍是不同的形状类型（矩形不降级为普通多边形环）；当前只是单形状的 POI 也要能继续添加
   同类区域子形状。同一区域 POI 只能全部是矩形或全部是多边形，暂不允许两种形状共存。
2. **单形状默认就是第一个子形状**：已有单形状几何进入新模型时，默认作为第一个
   **正向**子形状；原有几何数据不应丢失。
3. **点和线也要支持多个子形状**：点不仅是一个点或一组点；线也不应只有一条
   `LineString`，要能继续添加另一条线。
4. **道路行驶方向只对线性子形状开放**：POI 编辑窗口中的“路网与通行 → 方向”菜单，改为
   每个线子形状属性面板里的“方向”菜单；不同线子形状可以有不同的方向。`networkKind`
   和 `allowedModes` 继续留在 POI 级（见 3.3）。
5. **线性子形状增加环路闭合属性，字段不使用 `closed`**：避免与“已关闭”等状态语义冲突，
   建议字段名 `isLoop`；不重复保存首点，隐式补上“末点 → 首点”的闭合段；旧数据首尾坐标
   相同的线按闭合处理。用于环岛等首尾相接的线状 POI。
6. **道路子形状增加角色属性，但不改变共用图标**：角色取值为主路（默认）/ 辅路 / 匝道，
   只是同一个 POI 内部线子形状的分类，不涉及 POI 分类，也不为不同角色画不同图标；
   高速 / 快速路仍属于道路种类，并可与主路 / 辅路 / 匝道角色叠加。透明占位图标视为
   无图标；图标仍按编号徽标 > 非透明旧 `iconFileName` > 分类默认图标选择。
7. **同一个 POI 暂不支持混用不同几何族**：几何族固定为点族 / 线族 / 面族之一；
   区域族内部矩形与多边形也不能在同一 POI 共存。
8. **旧标记点编辑后立即升级**：旧标记点（含旧覆盖记录）一旦在后台编辑并保存，就立即
   写入新格式；未编辑的旧数据继续只读兼容。
9. **POI 语义色粒度下放到单个图标**：同一分类下不同图标可以有不同的语义色；覆盖地图
   标签、区域填充/描边与 2.5D / 3D 体块；编号徽标保留自身颜色不被覆盖；道路线描边
   若有 `accentColor` 则优先使用它，否则使用图标语义色（详见 3.7）。
10. **地铁出入口可绑定接驳路径**：`metro-entrance` 类 POI 允许绑定一条从出口点出发、
    终点位于所属车站区域内的路径；普通出入口不适用（详见 3.8）。
11. **跨层考虑**：数据格式、几何工作台、地图渲染（2D / 2.5D / 3D）、旧标记点兼容都要
    纳入同一次设计，不能只改后台界面。

### 1.2 尚待确认的点

- 道路角色是否扩展服务道路、步行道等取值（当前先保留主路 / 辅路 / 匝道）。
- `isLoop` 的最终字段名、每条线是否只允许一个闭合属性、旧数据首尾相同的线在适配层是否
  统一去掉重复末点。
- `roadKind` 去留：是否还作为没有 `accentColor` 时的道路线颜色兜底，还是颜色完全交给
  图标语义色、`roadKind` 只保留分类/优先级用途。
- 旧 `spatial.direction` 的兜底与物化策略，以及新格式对外发布（公开地图接口、生产端
  同步）的先后顺序。
- 地铁出入口接驳路径的载体：是独立的线性 POI、父子关系，还是站内路径实体？是否新增
  专用分类 / 隐藏规则？详见 3.8。
- “所属车站区域”的权威绑定来源、路径起点/终点校验是阻断保存还是告警、路径是仅用于
  展示还是参与步行/进站导航，均待确认（详见 3.8）。

## 2. 现状与问题定位

### 2.1 当前几何模型

`MapGeometry` 目前是 7 种类型的判别联合：

| 几何族 | 单形状       | 多形状           |
| ------ | ------------ | ---------------- |
| 点     | `Point`      | `MultiPoint`     |
| 线     | `LineString` | 无               |
| 区域   | `Rectangle`  | `MultiRectangle` |
| 区域   | `Polygon`    | `MultiPolygon`   |

定义见 [packages/contracts/src/domain.ts](../packages/contracts/src/domain.ts#L160-L171)，
校验见 [packages/schemas/src/map.ts](../packages/schemas/src/map.ts#L74-L108)。

现状的不对称点：

- **单形状没有“追加形状”能力**：工作台只有 `MultiPoint` / `MultiRectangle` /
  `MultiPolygon` 显示添加按钮；`Rectangle`、`Polygon`、`LineString` 只能编辑当前形状。
  见 [admin-poi-panel.tsx](../apps/web/components/admin-poi-panel.tsx#L9695-L9726)。
- **区域形状类型区分保留，但单形状缺少继续添加的能力**：矩形与多边形仍是不同的形状
  类型（本轮不要求把矩形转成多边形环）；当前的问题只是 `Rectangle` / `Polygon` 不能
  继续添加区域子形状。体块也仍按矩形 / 多边形分别使用
  `MultiExtrudedRectangle` / `MultiExtrudedPolygon`。
- **线没有多形状类型**：没有 `MultiLineString`，一条线只能是一个 `LineString`。
- **方向是 POI 级全局属性**：`spatial.direction` 只有一份，存放在
  [MapMarkerSpatialMetadata](../packages/contracts/src/domain.ts#L234-L255)，编辑入口在
  “路网与通行”区域
  [admin-poi-panel.tsx](../apps/web/components/admin-poi-panel.tsx#L2851-L2897)；路网构建时
  也按 marker 读取这一份方向
  [engine.ts](../apps/web/lib/map-route-plan/engine.ts#L1510)。
- **没有闭合属性**：线性几何只能靠坐标首尾相同表达闭合，渲染和路网没有独立语义。
- **子形状相关属性是多个平行数组**：`shapeRoles`（几何上）、`spatial.volume`（按形状
  索引）、`spatial.coordinateY`（按展平后的坐标顺序）分别对齐，新增逐形状属性会让对齐
  关系更多、更脆弱。
- **子形状提取逻辑散落在多处**：2D、2.5D、3D、路网、检索等约 30 多个文件各自对
  `geometry.type` 做 `switch` / `if`，同一个“展开成子形状”的规则被重复实现。

### 2.2 旧标记点与特殊旧数据

- 旧标记点（`unmined-marker-*`）通过覆盖存储保存编辑补丁，补丁的 `geometry` / `spatial`
  同样受上述 schema 约束
  [legacy-map-marker-override-store.ts](../apps/web/lib/legacy-map-marker-override-store.ts)。
- **`MultiPoint` 不一定表示“多个点”**：
  - 道路端点组 `road-endpoints-*` 是用 `MultiPoint` 表示一条按顺序重排后连成的道路
    [legacy-map-marker-override-store.ts](../apps/web/lib/legacy-map-marker-override-store.ts#L178-L180)；
  - 线路型 POI 也可能用 `MultiPoint` 表示线
    [map-stage.tsx](../apps/web/components/map-stage.tsx#L16123-L16134)。
- 因此，新模型不能简单地“看到 `MultiPoint` 就拆成 N 个点子形状”，必须先按类别和旧规则
  识别其真实语义，否则会改变旧道路、线路的渲染与路网行为。

### 2.3 道路角色与图标的现状

- 目前没有“主路 / 辅路 / 匝道”这类显式角色。道路种类靠启发式推断：只有分类为 `road`
  或 `spatial.networkKind === 'road'` 的对象才参与路网，名称含“高速 / 快速”或图标名含
  `highway` / `toll` 时判为 `highway`，否则判为普通道路，见
  [getMapRoadMarkerKind](../apps/web/lib/map-road-geometry.ts#L36-L57)。
- 道路线颜色也沿用这一二分：高速 / 快速路橙色、普通道路灰绿色
  [map-stage.tsx](../apps/web/components/map-stage.tsx#L13450-L13460)；3D 视图同样依赖名称
  和图标推断 [map-3d-scene.tsx](../apps/web/components/map-3d-scene.tsx#L2400-L2420)。
- 图标是 **marker 级**的：道路图标 `road.png` / `roadpoint.png` 等通常被当作透明占位，
  不显示；只有高速编号类图标会作为编号徽标出现
  [map-marker-presentation.ts](../apps/web/lib/map-marker-presentation.ts#L31-L41)、
  [map-stage.tsx](../apps/web/components/map-stage.tsx#L15150-L15185)。图标文件名也是
  道路种类推断依据之一，导致道路种类与图标名耦合。
- 按照新需求，道路角色（主路 / 辅路 / 匝道）是子形状级属性，与现有道路种类（高速 /
  快速路 / 普通道路）叠加；角色不决定图标，图标仍保持 marker 级，一个 marker 被拆成
  多段道路后仍只显示一个共用图标 / 编号徽标。

### 2.4 POI 语义色现状

- 现在语义色是**分类级**：`PoiCategory.color` 只有一份，分类下的多个图标共用这一颜色，
  见 [PoiCategory](../packages/contracts/src/domain.ts#L385-L399) 和
  [resolvePoiSemanticColor](../apps/web/lib/map-poi-semantic-colors.ts#L56-L76)。
- 取色顺序是“后台分类色 → 内置分类色表 → 兜底色”，只接收 `categoryId`，不接收
  `iconFileName`；同一分类换了图标，标签、区域和 3D 语义色都不会变。
- 语义色同时用于地图标签文字色、区域填充/描边、2.5D / 3D 的区域与选中语义色；
  现有口径见 [MAP_POI_SEMANTIC_COLORS.md](MAP_POI_SEMANTIC_COLORS.md)，其中标签色明确要求
  取分类语义色，不回退到 `accentColor`。
- 若语义色改按图标区分，需要同步调整上述文档和所有调用 `resolvePoiSemanticColor` 的
  入口，不能只改后台配置界面。

### 2.5 地铁出入口与车站区域现状

- 地铁出入口目前是 `metro-entrance` 分类的 `Point` 标记；普通出入口（`ordinary-entrance`）
  在现有架构中与地铁出入口分开，后者描述建筑准入，不是地铁站内接驳。
- 出入口可带 `parentMarkerId` 指向所属车站/地点；另有 `boundRegionMarkerIds` 用于绑定区域
  POI。站内楼层、设施、换乘和出口数据还通过独立的“站内信息”绑定关联到线路与班次数据
  （`PoiStationBindingsSection`），目前没有“出入口 → 一条到车站区域的路径”的绑定字段
  或渲染逻辑。
- 设计文档 [MAP_SPATIAL_ROUTING_ARCHITECTURE.md](MAP_SPATIAL_ROUTING_ARCHITECTURE.md) §5
  已提出“地铁出口标记点 → 通道 → 站厅 → 站台/换乘点”的显式连通目标；相关站内路径实体
  尚未在 POI 数据中落地。
- 本地生产快照核查（2026-12-09）：65 个 `metro-entrance` 中只有 6 个带 `parentMarkerId`，
  其中父级为 `MultiRectangle` 车站区域的只有 3 个，`boundRegionMarkerIds` 全部为空；
  `metro-station` 标记主要是 Point（29 个），另有 1 个 Polygon。也就是说，多数出入口当前
  没有可直接校验的“所属车站区域”，实现路径绑定前需要先补区域/车站绑定或在编辑时选择。

## 3. 目标模型建议

### 3.1 核心概念：以子形状为编辑和渲染单位

一个 POI 的几何由一组**有序子形状**组成。子形状是选择、拖拽、增删、设置属性、以及
计算高度/方向的最小单位。

建议每个子形状至少能携带：

| 属性        | 适用几何族        | 说明                                                          |
| ----------- | ----------------- | ------------------------------------------------------------- |
| 形状类型    | 全部              | 点 / 线 / 面；区域形状仍区分矩形与多边形，同一区域 POI 不混用 |
| 坐标与高度  | 全部              | 点坐标、线折点、面外环与内环；逐坐标 Y 可保留或收敛进形状     |
| 正向 / 负向 | 仅区域            | 原 `shapeRoles` 的语义：`add` 合并、`subtract` 减去           |
| 方向        | 仅线（路网）      | `both` / 沿点序单向 / 逆点序单向                              |
| 环路闭合    | 仅线              | 字段建议 `isLoop`；不重复首点，隐式补“末点 → 首点”            |
| 道路角色    | 仅线（道路/路网） | 主路（默认）/ 辅路 / 匝道；与道路种类（高速/普通）正交        |
| 体块高度    | 仅区域            | 长期建议作为形状属性；短期可继续由 `spatial.volume` 映射      |

约束建议：

- **同一 POI 的几何族保持一致**（点族 / 线族 / 面族），暂不支持在同一个 POI 里把点、
  线、面混在一起；区域族内的矩形与多边形也不能在同一 POI 共存（见 3.2）。
- 子形状增删、排序时，它的全部属性必须跟着走，不能出现角色/高度/方向错位。
- “第一个正向子形状”只对区域有正负语义；点、线没有正负角色，不强行赋予。

### 3.2 数据格式：采用方案 A（保留现有类型，增量扩展）

按当前确认，同一 POI 不混用不同几何族，同一区域 POI 也不允许矩形与多边形共存，因此
不需要统一的多形状容器或混合区域列表；采用保留现有类型、做增量扩展的方案：

- 新增 `MultiLineString`；区域仍是 `Rectangle` / `MultiRectangle` / `Polygon` /
  `MultiPolygon`，矩形与多边形的类型区分保留。
- 给各几何类型增加子形状属性（方向、`isLoop`、`roadRole` 等）；单形状类型也允许带一份
  子形状属性。
- 单形状添加第二个形状时，自动提升为对应的 `Multi*`（`Point` → `MultiPoint`、
  `LineString` → `MultiLineString`、`Rectangle` → `MultiRectangle`、`Polygon` →
  `MultiPolygon`）；移除回一个时可保留 `Multi*` 或降级为单形状（需确定写回规则）。
- 优点：改动面小，现有渲染/路网/外部消费者大多能继续工作；不需要引入混合形状容器。
- 缺点：区域仍是矩形 / 多边形两套多形状类型；子形状属性仍是多个平行数组，数据对齐问题
  继续存在。

配套要求：

- 无论采用哪种存储，**先建立一份共享的“子形状展开/归一化”适配层**（例如
  `listPoiSubShapes(geometry, spatial)`），工作台、渲染、路网、检索统一消费它；旧的 7 种
  类型、旧道路点组、旧线路 `MultiPoint` 都在这一层处理。这样后续即使需要调整存储模型，
  主要改动的也只是适配层。
- 不建议在本次需求里顺带重写所有几何消费者；先让新模型在适配层收敛，再逐个替换
  `geometry.type` 分支。

### 3.3 方向下沉

- 把 `spatial.direction` 从 POI 级移到线子形状属性；每个线子形状独立设置。
- **方向只对线性子形状开放**；点、区域子形状不显示方向。对于用 `MultiPoint` 表示的
  旧道路/线路，适配层把它视作“一条合成线子形状”，方向语义保持原样。
- 作为背景：`networkKind` 是 POI 级的**路网类型**，目前取值 `road`（道路）和
  `pedestrian`（通道 / 步行路），决定该 POI 是否作为路网参与寻路以及默认允许的通行
  方式；界面上的“网络类型”正对应它。`allowedModes` 是 POI 级的**允许通行方式**
  （步行 / 出租车 / 公交 / 客运），缺省时道路默认全部方式、步行路默认仅步行。按当前
  决定，这两项继续留在 POI 级，不随方向下沉到子形状。
- 旧数据没有逐形状方向时，继续用 `spatial.direction` 作为**所有线子形状的默认值**；
  兼容期不要强行批量改写。
- 路网构建需要从“一个 marker 一条路径”改为“一个 marker 可贡献多条子路径”，每条路径
  使用自己的方向；允许通行方式、垂直连接等仍取 POI 级属性。当前
  [buildRoadRouteGraph](../apps/web/lib/map-route-plan/engine.ts#L1450-L1523) 与
  [buildVisualRoadGraph](../apps/web/lib/transit-line-visual-routing.ts#L88-L135) 的节点 id
  和线段划分都要按子形状拆分，避免多个子形状的节点互相覆盖。
- 方向目前主要影响路网寻路，不是地图可见的箭头；是否要在图上表达方向另议，不在本次
  必做范围。

### 3.4 环路闭合（`isLoop`）

- 字段名不使用 `closed`，避免与“已关闭 / 关闭状态”等语义混淆；建议使用 `isLoop`。
- `isLoop: true` 表示线子形状有“最后一点 → 第一点”的闭合段；`false` / 缺省为开放折线。
- 新数据存点**不重复**首点，闭合由 `isLoop` 隐式补上最后一段；读取旧 `LineString` 时，
  首尾坐标相同的线按闭合处理（同时避免重复画出零长度闭合段）。数据核查记录：2026-12-18
  查看本地 `.yct-data/production-map-poi-snapshot.json`，94 条 `LineString` 中未发现首尾
  坐标相同的记录；生产线上及其他数据源仍需在实施前确认。
- 闭合线至少需要 3 个不重复坐标；闭合后的渲染、面积/长度估算、环内判断、路网闭环都
  按闭合环处理。
- 环岛场景：画一条闭合线，设置方向（单向绕行 / 双向），路网闭合成环，方向沿环生效；
  2D 渲染闭合路径，2.5D/3D 是否将线性闭合环渲染为体块不在本次必做范围。
- 这只影响线子形状；区域的环本来就是闭合的，不新增 `isLoop` 字段。

### 3.5 点、线、区域的交互统一

- “POI 形式”按方案 A 沿用现有类型列法；无论哪种类型，都不能再因为当前是单形状就没有
  添加子形状的入口。
- 点：添加一个点即新增一个点子形状；旧 `MultiPoint` 的点组在非特殊类别下可展开为多个
  点子形状，但旧道路点组、线路型 `MultiPoint` 走特殊适配。
- 线：单条 `LineString` 是一条线子形状；可继续添加第二、第三条，存储为新的多线表示。
- 面：矩形与多边形仍是不同形状类型；`Rectangle` / `Polygon` 作为第一个正向子形状，
  继续添加同类区域子形状（矩形只能加矩形，多边形只能加多边形，同一区域 POI 暂不共存
  两种形状）。正负角色、体块高度、面类型等属性跟随子形状。
- 点、线、面不跨族混用；类型切换仍按现有习惯提供（点 ↔ 线 ↔ 面），但切换会重置几何，
  需保留确认/锚点行为，并在子形状模式下重新明确提示。

### 3.6 道路角色

- 在线性子形状上增加道路角色属性，建议命名为 `roadRole`（避免与区域正负语义的
  `MapShapeRole`、`shapeRoles` 混淆）。角色作用在**整条线子形状**上；若同一条物理道路
  中途从主路变成辅路或分岔出匝道，应在角色变化处拆分并为新子形状单独设置角色。
- 角色初始取值：`main`（主路，默认）、`auxiliary`（辅路）、`ramp`（匝道）。后续是否
  扩展服务道路、步行道等另议。缺省或旧数据没有角色时按主路处理。
- **高速 / 快速路仍是“道路种类”**，不是这里的角色：现有 `highway` / `road` 的道路种类
  判断保留，高速 / 快速路也可以设置主路 / 辅路 / 匝道角色，两者叠加。
- **角色是同一 POI 内部线子形状的分类，不涉及 POI 分类，也不决定共用图标**：主路 /
  辅路 / 匝道不各自映射图标，不对应不同的 POI 分类或语义色。整个 marker 仍只用一个
  图标，该图标按现有规则选择：
  1. 编号徽标（`dynamicSymbol`，例如高速 / 国道编号）；
  2. 非透明占位的旧 `iconFileName`；
  3. 分类默认图标（若它本身是透明占位，则最终视为无图标）。
     透明占位（如 `road.png` / `roadpoint.png`）视为“没有图标”，直接进入下一级。
- 一个 POI 有多条线子形状且角色不同时，不需要、也不应据此切换共用图标；图标仍只由
  marker 的编号徽标 / 旧图标 / 分类默认图标决定。
- 渲染：图标继续按 marker 级选择，多线道路仍只画一个共用图标 / 编号徽标；标签的锚点和
  数量是否随子形状变化另议，本需求不强制逐子形状标签。
- 样式：角色第一版只作为子形状数据的分类保存和展示，不改变图标、语义色，也不影响
  通行权限或路网代价；后续若要用于线宽 / 线色，需要另行确认。
- 编辑：几何工作台的线子形状属性面板增加“道路角色”选择（只在道路 / 路网线性子形状上
  显示）；点、区域以及非路网线不显示。若一个 POI 有多条线，每条可独立选择；界面需说明
  角色只是内部线型分类，不会改变 marker 图标。
- 旧数据兼容：旧道路没有显式角色时按主路处理；道路种类仍按现有 `highway` / `road`
  启发式，marker 图标仍按编号徽标 > 非透明旧图标 > 分类默认图标选择。

### 3.7 POI 语义色下放到单个图标

- 数据上给 `PoiIconMapping` 增加逐图标语义色（示意，字段名待定）：

```jsonc
{
  "iconMapping": {
    "categoryId": "dining",
    "iconFileNames": ["cafe.png", "western-restaurant.png"],
    "defaultIconFileName": "cafe.png",
    "iconColors": {
      "cafe.png": "#E8580A",
      "western-restaurant.png": "#...",
    },
  },
  "color": "#E8580A", // 分类默认色，继续作为兜底
}
```

- 建议做成新增的可选字段（如 `iconColors?: Record<string, string>`），不破坏现有
  `iconFileNames` / `defaultIconFileName` 结构和旧分类数据；校验时要求键属于该分类的
  图标列表、值为合法颜色。`PoiCategory.color` 保留为该分类的默认色 / 兜底色。
- 取色优先级建议：**marker 实际使用的图标 → 该图标的语义色 → 分类默认色 → 内置分类色
  表 → 最终兜底色**。marker 没有显式图标时用分类默认图标；自定义上传图标、不在分类
  图标列表中的图标没有逐图标色，直接落到分类色。
- **范围（已确认）**：覆盖地图标签文字色、区域填充/描边、2.5D / 3D 体块语义色；显式的
  `spatial.style.fillColor` / `strokeColor` 仍优先于语义色。所有调用
  `resolvePoiSemanticColor` 的入口都改为按 marker 的图标取色。
- **编号徽标**：`dynamicSymbol` 有自己的背景色 / 文字色，**不能被逐图标语义色覆盖**；
  有编号徽标的 marker 继续按徽标自身颜色显示。标签/区域/体块仍按图标语义色取色。
- **道路线描边**：显式 `accentColor` 优先于语义色（指定了 accentColor 就使用它）；
  未指定时使用 marker 图标的语义色。关于现有的 `roadKind`：它不是存储字段，而是
  `getMapRoadMarkerKind` 按分类、`networkKind`、名称（高速/快速）和图标名运行时推断的
  `highway` / `road` 分类，目前主要影响道路线颜色（高速橙色、普通灰绿）、浏览优先级和
  分类行为。语义色下放后建议颜色只由 `accentColor` / 图标语义色决定，`roadKind` 不再
  充当颜色兜底，仅保留分类和优先级用途；由于用户暂不确定 roadKind 的去留，这一点仍需
  确认。
- 图标仍由整个 POI marker 共用；道路角色（主路/辅路/匝道）只是同一 POI 内部子形状的
  分类，**不改变图标，也不改变语义色**。因此语义色也是 **marker 级**，同一 POI 的多个
  子形状共享同一个图标语义色，不按子形状分别设色。
- 阴影/文字可读性：逐图标色可能是浅色或高饱和色，标签描边和不透明底仍按现有规则处理；
  实施时需要验证深色模式下各图标色与标签描边/底色的对比度。
- 后台：分类配置弹窗的图标列表增加逐图标“地图色”设置，分类原有“地图色”改为默认色；
  保存时校验颜色格式。若图标重命名或删除，需要同步迁移/清理对应 `iconColors` 键。
- 旧数据兼容：没有 `iconColors` 的分类行为完全不变；不批量补写逐图标色。公开的
  `/api/map/poi-categories` 增加该可选字段，旧消费者可忽略。
- 实施时需同步更新 [MAP_POI_SEMANTIC_COLORS.md](MAP_POI_SEMANTIC_COLORS.md) 中“标签色 =
  分类语义色”的口径，以及分类拉取/校验脚本和相关测试。

### 3.8 地铁出入口的接驳路径

- 需求：`metro-entrance` 类 POI 允许绑定一条路径，路径从出入口点出发，终点落在
  “所属车站区域”内；普通出入口不适用此绑定。
- 因为同一 POI 暂不混用几何族，出入口几何仍是 `Point`，路径不能作为出入口 POI 的第二段
  几何。优先考虑两种载体：
  - **方案 A（建议）**：路径作为独立的线性 POI / 线性子形状保存，出入口通过一个可选
    绑定字段（如 `accessPathMarkerId`）指向它；入口侧保存引用，路径自身保存几何。
    这样可直接复用几何工作台，且不需要破坏“一个 POI 一个几何族”的约束。
  - **方案 B**：作为站内路径实体保存，接入
    [MAP_SPATIAL_ROUTING_ARCHITECTURE.md](MAP_SPATIAL_ROUTING_ARCHITECTURE.md) §5 的
    “出口点 → 通道 → 站厅 → 站台/换乘点”连通图；更接近长期站内导航，但需要楼层、
    无障碍、站内设施等完整模型，工作量更大。
- 第一版建议采用 A，并保留以后迁移到 B 或与 B 对接的空间。若采用 A，需要确定：
  - 路径是否需要专用分类（例如站内通道 / 出入口接驳），是否从普通 POI 搜索列表隐藏；
  - 绑定字段放在出入口侧还是路径侧；是否复用现有 `parentMarkerId` / 子地点关系；
  - 是否允许一个出入口绑定多条路径（当前需求按“一条”考虑）。
- “所属车站区域”的权威来源需要确定：现有 `parentMarkerId`、`boundRegionMarkerIds`、
  站内信息绑定（`PoiStationBindingsSection`），还是新增显式的车站区域 / 车站标记绑定。
  区域必须是矩形 / 多边形等区域几何，才能判断路径终点“在区域内”。
- 第一版校验建议：
  - 路径为一条开放的线性子形状（`isLoop` 为 false），按“出口 → 车站”方向保存；
  - 起点与出入口坐标一致（允许少量坐标误差）；
  - 终点位于所属车站区域几何内（含边界）；
  - 保存时校验失败给出明确提示。是阻断保存还是仅告警、误差容差取多少，待定。
- 渲染与用途：路径应能在出入口 / 车站图层中预览和显示（具体在什么缩放级别可见、是否
  仅选中时显示待定）；是否参与步行或进站导航、是否影响路线规划，需要与站内路径架构
  一起定。若只做展示，应明确标注不参与寻路。
- 兼容：没有绑定字段的旧出入口行为不变，普通出入口不受影响。若路径是独立线性 POI，
  还需要处理它作为普通 POI 出现在搜索 / 列表 / 随机 POI 中的规则。
- 现有数据观察（见 2.5）：本地快照中大多数地铁出入口没有可用的车站区域绑定，因此该
  功能落地时还需要补齐区域绑定或提供后台选择入口。

## 4. 兼容与迁移

### 4.1 旧几何的读取映射

| 旧数据           | 新模型读取结果                                                  | 备注                                             |
| ---------------- | --------------------------------------------------------------- | ------------------------------------------------ |
| `Point`          | 点族，1 个点子形状                                              | 第一个正向子形状；`coordinateY[0]` 保留          |
| `MultiPoint`     | 普通类别：点族，N 个点子形状；旧道路点组/线路：1 条合成线子形状 | 必须按类别区分语义                               |
| `LineString`     | 线族，1 条线子形状                                              | 沿用原有坐标顺序；首尾相同的按 `isLoop` 闭合处理 |
| `Rectangle`      | 面族，1 个正向矩形子形状（保留 bounds）                         | 原有体块 `ExtrudedRectangle` 要能映射到该矩形    |
| `MultiRectangle` | 面族，N 个矩形子形状；角色缺省全为 `add`                        | 顺序与原有数组一致                               |
| `Polygon`        | 面族，1 个多边形子形状（外环 + 内环）                           | 角色 `add`                                       |
| `MultiPolygon`   | 面族，N 个多边形子形状；角色缺省全为 `add`                      | 内环语义保持                                     |

- 旧 `shapeRoles` 缺省按全正向；已有 `subtract` 原样保留。
- 旧 `spatial.volume` 只有一组 `minY/maxY` 时沿用现有“复制到每个形状”的兼容行为；
  逐形状体块按原索引映射到对应面。
- `coordinateY` 目前按展平坐标顺序对齐；新模型必须明确“先按子形状顺序，再按形状内
  坐标顺序”的映射，并在增删/排序时一起迁移，避免 Y 错位。
- 旧 `spatial.areaKind`、`traversalBarrier`、`style`、`dynamicSymbol` 等仍留在 POI 级，
  行为不变；矩形保留 bounds、多边形保留环后，相关“仅区域可用”的 schema 校验应继续
  识别区域族。
- 旧道路没有 `roadRole`：按 `main`（主路）处理；角色不改变图标。图标仍按编号徽标 >
  非透明旧 `iconFileName` > 分类默认图标的优先级选择，透明占位视为无图标。
  `iconFileName`、`dynamicSymbol`、`accentColor` 继续是 marker 级共享数据，不拆给各
  子形状；道路种类仍由现有 `getMapRoadMarkerKind` 与名称/图标启发式决定。
- 旧语义色没有逐图标覆盖：继续使用分类色；`iconColors` 缺省时行为不变，不批量补写。
  新增字段只影响后台配置过逐图标色的分类，且必须保持“图标色 → 分类色”兜底可用。
- 地铁出入口的路径绑定是可选字段：没有绑定的旧出入口照旧；普通出入口不读取该字段。
  若路径作为独立线性 POI 保存，它进入搜索 / 列表 / 随机 POI 的规则需另行明确。

### 4.2 旧标记点

- 不应批量改写生产快照或旧覆盖记录；旧覆盖补丁里的旧几何类型必须继续可读。
- 按当前决定，**旧标记点在后台编辑并保存后立即升级为新格式**，不等待后续批量迁移；
  未编辑的旧数据保持原样并可继续读取。升级后的新格式必须能被所有读端识别，尤其是
  公开地图接口、生产端同步、旧标记点覆盖和地图渲染。
- `road-endpoints-*` 等旧点组的隐藏/覆盖逻辑依赖 `MultiPoint` 语义，迁移时不能破坏
  “覆盖点组同时隐藏源点”的现有逻辑。
- 旧标记点编辑入口、投稿编辑入口、远程 PATCH / 批量接口都要接受新格式；后台校验
  失败时要给出可定位到子形状的错误信息。

### 4.3 发布顺序与外部消费者

- 新几何类型/字段一旦进入公开地图接口和生产端同步，就要先保证消费端（地图渲染、路网、
  随机 POI、线路视觉路由、翻译后台、生产快照脚本等）能识别；否则旧消费者可能把新形状
  当成未知类型直接忽略。
- 逐图标语义色同样是公开分类接口的新可选字段，也应按“先读后写”发布；它和几何子形状
  改动没有强依赖，可以独立排期。
- 建议顺序：**先发只读兼容（能解析新格式）→ 再发写入（后台可保存新格式）→ 最后清理
  旧类型分支**；如果外部消费者不可控，需对新格式做版本门控或双写。由于旧标记点编辑后
  立即升级，写端启用前必须先确认所有读端已支持新格式。
- 本次需求不随 2.34.x 发版；在实施前应先明确 `MultiLineString` 等新增几何格式和
  出入口路径绑定字段在公开接口的版本策略。

## 5. 影响面清单

| 层             | 主要位置                                                                                                                                                                                                                                                                                                                                    | 影响                                                                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 契约           | [domain.ts](../packages/contracts/src/domain.ts#L146-L255)、[PoiIconMapping](../packages/contracts/src/domain.ts#L385-L399)、[MapMarkerSnapshot](../packages/contracts/src/providers.ts#L25-L67)                                                                                                                                            | `MapGeometry`、`MapShapeRole`、`MapMarkerSpatialMetadata` 新类型/字段；`PoiIconMapping` 增加逐图标语义色；出入口路径绑定字段进入投稿 / marker 快照      |
| Schema         | [map.ts](../packages/schemas/src/map.ts#L71-L231)、[分类 schema](../packages/schemas/src/map.ts#L344-L357)                                                                                                                                                                                                                                  | 几何校验、体块/院落/阻断校验、POI 投稿与旧标记更新、行政区边界；分类图标的逐图标色校验与键清理                                                          |
| 几何工作台     | [admin-poi-panel.tsx](../apps/web/components/admin-poi-panel.tsx#L242-L249)                                                                                                                                                                                                                                                                 | 草稿类型、类型选择、图层树、添加/删除/排序、属性检查器、正负角色、体块高度、坐标 Y、方向菜单、`isLoop`、`roadRole`、构建/解析校验                       |
| 地图 2D        | [map-stage.tsx](../apps/web/components/map-stage.tsx#L11677-L11726)                                                                                                                                                                                                                                                                         | 形状展开、区域/线渲染、遮罩、标签、选中、交互；闭合线渲染；图标仍按 marker 选择，角色不切换图标；出入口路径显示                                         |
| 道路角色与图标 | [map-road-geometry.ts](../apps/web/lib/map-road-geometry.ts#L36-L57)、[map-marker-presentation.ts](../apps/web/lib/map-marker-presentation.ts#L31-L76)、[map-3d-scene.tsx](../apps/web/components/map-3d-scene.tsx#L2400-L2420)                                                                                                             | 子形状道路角色只作内部线型分类，不映射或切换图标；图标按编号徽标 > 非透明旧图标 > 分类默认图标；透明占位无图标；道路种类启发式保留                      |
| POI 语义色     | [map-poi-semantic-colors.ts](../apps/web/lib/map-poi-semantic-colors.ts#L56-L76)、[map-stage.tsx](../apps/web/components/map-stage.tsx#L7418-L7424)、[map-25d-overlay.tsx](../apps/web/components/map-25d-overlay.tsx#L145)、[map-3d.ts](../apps/web/lib/map-3d.ts#L194)、[分类配置界面](../apps/web/components/admin-poi-panel.tsx#L10483) | `resolvePoiSemanticColor` 增加图标维度；标签/区域/2.5D/3D 体块取色；编号徽标自身颜色不被覆盖；道路线 accentColor 优先；分类默认色兜底；后台逐图标色配置 |
| 地铁出入口路径 | [MapMarkerSnapshot](../packages/contracts/src/providers.ts#L25-L67)、[PoiSubmission](../packages/contracts/src/domain.ts#L410-L438)、[几何/设施编辑](../apps/web/components/admin-poi-panel.tsx#L3719-L3755)、[路线规划](../apps/web/lib/map-route-plan/service.ts)                                                                         | `metro-entrance` 增加可选路径绑定；路径载体、起点/终点校验、显示与是否参与寻路；旧入口与普通出入口不受影响                                              |
| 2.5D           | [map-25d-overlay.tsx](../apps/web/components/map-25d-overlay.tsx#L57-L95)                                                                                                                                                                                                                                                                   | 子形状环展开、逐形状高度、区域遮罩；新增形状类型                                                                                                        |
| 3D             | [map-3d.ts](../apps/web/lib/map-3d.ts#L67-L125)、[map-3d-scene.tsx](../apps/web/components/map-3d-scene.tsx)                                                                                                                                                                                                                                | 子形状环、高度、拾取/选中；新几何族的处理                                                                                                               |
| 路网/导航      | [map-route-plan/engine.ts](../apps/web/lib/map-route-plan/engine.ts#L1450-L1523)、[helpers.ts](../apps/web/lib/map-route-plan/helpers.ts#L91-L104)、[transit-line-visual-routing.ts](../apps/web/lib/transit-line-visual-routing.ts#L88-L135)、[map-road-geometry.ts](../apps/web/lib/map-road-geometry.ts)                                 | 多子路径、逐形状方向、闭合环、允许通行方式                                                                                                              |
| 空间查询/检索  | [map-spatial.ts](../apps/web/lib/map-spatial.ts#L80-L147)、[random-explore.ts](../apps/web/lib/random-explore.ts)、[random-poi route](../apps/web/app/api/map/random-poi/route.ts)                                                                                                                                                          | 取坐标/中心/范围、区域内判断、随机点；新类型展开                                                                                                        |
| 后台其他       | [admin-transit-panel.tsx](../apps/web/components/admin-transit-panel.tsx#L7244-L7286)、[admin-transit-line-map-editor.tsx](../apps/web/components/admin-transit-line-map-editor.tsx#L3047-L3098)、[admin-entity-translations-panel.tsx](../apps/web/components/admin-entity-translations-panel.tsx#L484-L492)                               | 线路/站点/翻译面板对几何类型的分类；至少要不把新类型误判为非线/非点                                                                                     |
| 兼容层         | [legacy-map-marker-override-store.ts](../apps/web/lib/legacy-map-marker-override-store.ts#L152-L180)、公开地图接口                                                                                                                                                                                                                          | 旧标记点覆盖、旧 `MultiPoint` 道路/线路、编辑后立即升级、接口版本                                                                                       |
| 文档/校验      | 本文、[MAP_POI_TRANSLATIONS_AND_SHAPES.md](MAP_POI_TRANSLATIONS_AND_SHAPES.md)、`poi:volume:check` / `poi:area-kind:check` 等                                                                                                                                                                                                               | 字段说明、迁移说明、校验脚本补充                                                                                                                        |

注：上述只是主要入口，仓库内仍有大量 `geometry.type` 分支；实施时应先完成共享适配层，再
按模块替换，避免遗漏。

## 6. 建议分期

1. **阶段 0：定案**  
   确认 `isLoop` 字段名、`roadKind` 是否还作颜色兜底、旧 `spatial.direction` 兜底与
   物化策略；确认地铁出入口路径的载体、车站区域来源、校验/用途；确认外部接口版本策略。
2. **阶段 1：契约与适配层（只读）**  
   新增几何类型/字段与 schema；实现旧 7 种类型、旧 `MultiPoint` 特殊语义的子形状展开
   （含旧首尾相同线的 `isLoop` 归一化）；渲染/路网/检索接入共享适配层，但暂不支持后台
   新增形状。此阶段先保证旧数据行为不变。
3. **阶段 2：几何工作台与分类配置**  
   统一子形状列表与添加入口；单形状提升为多形状（同类）；点/线追加、删除、排序、复制；
   `isLoop` 开关；方向与道路角色移入线子形状属性面板；分类配置增加逐图标语义色；同步
   处理体块、Y、角色、负向形状；图标优先级调整（编号徽标 > 非透明旧图标 > 分类默认
   图标）。
4. **阶段 3：路网、语义色与渲染收尾**  
   逐形状方向、闭合环、道路角色在寻路/渲染/检索中的完整行为；逐图标语义色解析与各入口
   接入（标签 / 区域 / 体块）；编号徽标自身颜色、道路线 `accentColor` 优先与 `roadKind`
   决策；旧标记点编辑即升级的新格式写入；2D / 2.5D / 3D 回归；旧标记点与旧接口回归；
   补充校验与手工验收项。
5. **阶段 4：地铁出入口接驳路径**（可独立排期）  
   确定路径载体与车站区域来源；后台绑定、起点/终点校验、地图显示；若参与寻路再单独
   接入站内路径；旧出入口与普通出入口回归。
6. **阶段 5（可选）：清理旧类型**  
   在确认所有读端升级、旧数据可迁移后，再考虑删除旧类型分支或做批量迁移；不急于随
   当前版本推进。

## 7. 待确认问题

1. 道路角色后续是否扩展服务道路、步行道等取值（当前先保留主路 / 辅路 / 匝道）。
2. `isLoop` 字段名是否最终采用；旧数据首尾坐标相同的线是否统一去掉重复末点后再标
   `isLoop`（目前只检查了本地生产快照，未发现此类记录）。
3. 旧 `spatial.direction` 是否保留为兜底，并在保存时保留原值还是物化到每个线子形状？
4. `roadKind` 是否还作为没有 `accentColor` 时的道路线颜色兜底，还是颜色完全交给图标
   语义色、`roadKind` 只保留分类/优先级用途？
5. 地铁出入口路径的载体：独立线性 POI、父子关系，还是站内路径实体？路径是否用专用
   分类、是否从搜索/列表/随机 POI 隐藏？
6. “所属车站区域”的权威来源是什么？路径起点/终点校验是阻断保存还是只告警？路径只做
   展示还是参与步行/进站导航？
7. 新格式对外接口的版本策略：是否允许公开接口直接出现新格式，还是需要版本门控 / 双写？
   旧标记点编辑即升级后，所有读端必须先完成支持。

## 8. 验收标准（草案）

- 现有 7 种几何类型、旧标记点和 `road-endpoints-*` 的加载、渲染、路网和覆盖逻辑无回归。
- 单形状区域（矩形 / 多边形）都能继续添加同类形状；旧单形状作为第一个正向子形状保留；
  矩形与多边形的类型区分不丢失；同一区域 POI 不混用矩形与多边形；点、线、面不跨族混用。
- 点、线支持增删多个子形状，顺序和属性稳定；旧 `MultiPoint` 道路/线路不被误拆成普通点组。
- 每个线子形状可独立设置方向；旧 `spatial.direction` 兜底生效；多子路径路网节点不冲突。
- 线子形状可设置 `isLoop` 并保存、渲染为闭合路径，不重复首点、隐式补闭合段；路网按闭环
  处理，方向绕环正确；旧数据首尾相同的线按闭合处理且不重复画闭合段。
- 道路线子形状可设置主路 / 辅路 / 匝道角色；角色是同一 POI 内部线子形状分类，不改变
  POI 分类、共用图标或语义色；多条线角色不同也不切换图标。
- 图标按“编号徽标 > 非透明旧 `iconFileName` > 分类默认图标”选择；透明占位（`road.png` /
  `roadpoint.png` 等）视为无图标；高速 / 快速路仍作为道路种类，可与道路角色叠加。
- 增删/排序/复制子形状时，正负角色、逐形状体块高度、逐坐标 Y、`isLoop`、道路角色不错位。
- 新格式在后台创建/编辑、旧标记编辑、投稿审核和远程更新入口均能正确校验与保存；旧标记
  点编辑保存后立即升级为新格式，未编辑的旧数据继续可读。
- 公开地图接口、随机 POI、线路视觉路由、翻译/线路管理面板不会把新类型静默丢弃。
- 同一分类下两个不同图标可配置不同语义色，地图标签、区域填充/描边、2.5D / 3D 体块语义色
  按 marker 实际图标取色；未配置逐图标色时保持原分类色，显式 `spatial.style` 仍优先。
- 编号徽标（`dynamicSymbol`）自身背景色/文字色不被语义色覆盖；道路线指定了
  `accentColor` 时必须使用 accentColor，未指定时使用图标语义色；`roadKind` 是否仍作
  颜色兜底按阶段 0 结论执行。
- 分类后台可保存/校验逐图标色；图标重命名或删除后对应颜色被同步迁移或清理；公开分类
  接口的新字段不破坏旧消费者。
- 地铁出入口可绑定一条从出口点出发、终点落在所属车站区域内的开放路径；起点/终点校验
  按阶段 0 结论执行；旧出入口和普通出入口不受影响；路径若为独立线性 POI，其搜索/
  列表/随机 POI 规则已明确且不破坏现有展示。
