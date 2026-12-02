# 运营单位品牌：wordmark / logo 与中英文名

> 状态：已落地（2026-11-27）。范围：公共交通导视工作台的服务器线网、示例线网、自定义线网，以及地铁导视牌的「运营单位标志」元素。
> 相关：[自定义线网维护与 OpenMap 导入](CUSTOM_NETWORK_MAINTENANCE_OPTIONS.md)、[CGo OpenMap 数据源](OPENMAP_DATA_SOURCE.md)、[物料模板与线网来源](MATERIAL_TEMPLATE_SOURCE.md)。

## 1. 解决什么问题

导视牌上经常要出现运营方标识：站名灯箱、方向牌、线路图页眉的「XX 地铁」字标，以及只保留图形的圆形徽标。过去工作台只有一行「运营方」纯文本，且从服务器线网取到的 `operator` 字段被写死成空串；示例线网与自定义线网也没有任何运营单位资料。

现在三种线网来源都提供一组运营单位资料：

| 字段            | 含义                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `name`          | 中文名（如「临东地铁集团有限公司」）                                                                                       |
| `nameEn`        | 英文名（如 `Lindong Metro Group Co., Ltd.`）                                                                               |
| `shortName`     | 窄版面用简称                                                                                                               |
| `url`           | 官网 / 公开信息页                                                                                                          |
| `wordmark`      | 完整字标 SVG（图形 + 中英文名）                                                                                            |
| `logo`          | 图形徽标。**允许从 wordmark 裁剪**：`{ cropFromWordmark: { x, y, width, height } }`，取景框使用 wordmark 自身 viewBox 坐标 |
| `lineOperators` | 线路键 → 运营单位 id 的绑定（共线运营取多个）                                                                              |

## 2. 三种线网来源的资料从哪来

### 2.1 服务器线网

服务器线网里的运营方仍是官方线路数据的中文字段（`transitLine.operator`）。工作台按线路读取该字段，再做两层处理：

1. 用内置品牌目录按名称匹配（先去空白/括号归一化），补齐英文名与 wordmark/logo；
2. 未登记的名称按同一版式**生成纯文字字标**（`auto-<hash>` 稳定 id），保证「有名字就有字标」，不会因为缺资产把模板空着。

一个字段里用 `、` / `,` / `/` / `&` 分隔多个运营方时逐个拆开，`lineOperators` 保留线路绑定（例如「临东地铁公共交通有限公司A区、猴市公共交通有限公司」）。

服务器线网的内置品牌目录在 `apps/web/lib/data/metro-operator-brands.ts`（代码内数据），目前登记：

- **临东地铁**（`lindong-metro`，英文名 `Lindong Metro`）：运营方提供的真实 wordmark，明暗两版源文件存档在 `assets/brand/临东地铁wordmark-亮.svg`、`assets/brand/临东地铁wordmark-暗.svg`；两版唯一差异是文字 `fill`（`#000000` / `#FFFFFF`），入库时收敛为一份可染色素材（文字 `currentColor`，品牌蓝 `#008AED` 与灰 `#888888` 保留），logo 按 `16 16 96 96` 从 wordmark 的图形区裁剪。服务器线网 operator 文本「临东地铁集团有限公司」通过别名匹配到该品牌。
- 临东地铁公共交通有限公司A区（未提供字标，用统一版式生成）；
- **沈阳地铁集团有限公司**（`shenyang-metro`，品牌简称「沈阳地铁 / Shenyang Metro」）：运营方按官网 wordmark 描制的矢量字标，源文件存档 `assets/brand/沈阳地铁wordmark.svg`（181×51：红色圆形 S + 「沈阳地铁」+ 灰色 `SHENYANG` + 红色 `METRO`）。入库素材只把黑色文字改为 `currentColor`，品牌红 `#CD0F1B` 与灰 `#B0B1B2` 保留；logo 按 `0 0 51 51` 从字标图形区裁剪。

> 后续如果运营方改名或新增公司，在 `metroOperatorBrandSeeds` 追加一条即可（可用 `aliases` 兼容旧名/全称）；未登记名称仍会自动生成字标，不会阻塞出图。

### 2.2 示例线网（CGo OpenMap · 沈阳）

沈阳示例线网（2026-11-29 起）来自 **CGo OpenMap 官方源的沈阳城市项目**，不再是 RMP 画廊的沈阳 JSON：服务端 `loadOpenMapCityBundle('shenyang')` 构建快照，并合并两组运营单位资料——内置「沈阳地铁集团有限公司」官方 wordmark（`getShenyangSampleOperators()` 生成，线路绑定按「N号线」同名改指 OpenMap 线路键 `shenyang:SYM01…`）+ OpenMap 城市源按 `company` 自动生成的有轨公司文字字标（如沈阳浑南现代有轨电车），随 `/api/materials/transit-network-projects/sample` 的 `operators` / `supplement.operators` 返回，工作台拿到后广播给导视牌编辑器。RMP 只保留「导入工程」上传入口。

#### 2.2.1 OpenMap 运营单位简称（2026-11-30）

OpenMap `data_lines.js` 的 `company` 是工商全称（「北京市地铁运营有限公司」「苏州市轨道交通集团有限公司」
「呼和浩特市城市轨道交通建设管理有限责任公司」），直接拼进 wordmark 会在牌面上印出一长串法务全称。
`buildOpenMapCityOperators` 现在按 `resolveOpenMapOperatorShortName` 推导导视牌简称：

- 规则：`地区 +（城市）+ 地铁 / 轨道交通 / 有轨电车 / 公交 / 巴士 / 轮渡`；地区恰好等于当前城市名时
  归并为「城市 + 业务」（北京市…有限公司 → **北京地铁**），地区还带其它字时保留差异
  （北京京港地铁有限公司 → **北京京港地铁**）；
- 没有业务词时去掉「有限公司 / 集团 / 运营分公司」等法务后缀，过长再回落到「城市 + 地铁 / 轨道交通」；
- **`name` 保留 OpenMap 原始全称**（数据保真，运营单位面板可继续编辑「简称」），`shortName` 存推导结果，
  **wordmark 按简称拼版**；导视牌品牌元素的 `operatorName` 用简称。

回归：`verify-openmap-transit-network.ts`（173 项，含简称推导与 wordmark 按简称拼版断言）。

### 2.2.2 OpenMap 城市运营单位近似 wordmark（2026-12-02 预留投放位）

- **先放本地**：CGo OpenMap 的 `data_lines.js` 只有 `company` 中文全称，没有公司 logo / wordmark 字段；
  要让上游支持需要先设计新字段与资产许可口径。当前把「按公开资料还原的近似字标」放在雨城通本地：
  `apps/web/lib/data/cgo-city-operator-wordmarks.ts`，独立于服务器线网种子（`metro-operator-brands.ts`），
  将来上游提供官方资产时可以整批迁移或删除。
- **关于「只换图标」的取舍（2026-12-02 用户反馈）**：CGoUI（`@centralgo/cgo-ui`，Apache-2.0）内置的
  城市 / 轨道交通图标本身就是各地官方 logo 形状（北京、大连、长春、福州、香港、南京、上海等），
  OpenMap 自动生成运营单位时已经用它拼版；再引入 simple-icons 等第三方图标集**只换左侧图形、文字仍是
  统一版式，对「更像官方 wordmark」没有实质帮助**，反而多一层授权 / 商标说明，因此不采用。
  这个文件只放**完整 wordmark**（图形 + 官方标准字）：运营方提供 / 授权，或按公开资料描制；拿不到时
  继续用 CGoUI 官方图形 + 统一文字兜底。差距清单与对比图见 [`METRO_OPERATOR_WORDMARK_GAP_ANALYSIS.md`](./METRO_OPERATOR_WORDMARK_GAP_ANALYSIS.md)。
- **匹配方式**：种子的 `name` 必须与 OpenMap `company` **全称一致**（简称 / 旧名放 `aliases`）；
  `buildOpenMapCityOperators` 会用 `findBuiltinOperatorBrand(company)` 自动命中，不改渲染链路。
  同一城市可能有多家运营公司（如北京地铁 + 京港地铁），按公司分别登记，不要按城市共用一个字标。
- **名称 + 英文（2026-12-02）**：OpenMap 自动拼版 wordmark 的中文 / 英文名默认取**报站线网名**
  （`apps/web/lib/data/metro-announcement-networks.ts`，例如「上海轨道交通」→「上海地铁 / Shanghai Metro」）；
  特殊运营方（京港地铁、京城地铁、磁浮、申铁、中国铁路各局、宁马城际、苏州轨道交通等）用公司级覆盖
  `apps/web/lib/data/openmap-operator-display-names.ts`。`name` 字段仍保留 OpenMap 的 company 原始字符串，
  wordmark 只印品牌名 + 英文。校验：`pnpm operator:display-names:check`。
- **图形兜底顺序（2026-12-02）**：优先 CGoUI 内置城市矢量图标；CGoUI 未收录的城市用 CGo OpenMap 注册表
  `city/data.js` 的 `svglogo` 兜底（官方约定：有 CGoUI 图标时 `svglogo: null`，未收录才填自定义 SVG；
  没有 `viewBox` 的自定义图标按 100×100 画布补齐）；两者都没有才用纯文字字标。目前呼和浩特即走 `svglogo` 兜底。
- **资产规则**：源 SVG 存档到 `assets/brand/`；文字与单色图形用 `currentColor`，品牌色可保留；
  `viewBox` 必填；`wordmarkLogoBox` 填 wordmark 自身坐标里的图形区裁剪框；单枚 ≤ 60 KB，
  不允许脚本、事件属性、外部引用；`sourceNote` 写清官方来源或描制依据（URL / 截图 / 日期）。
- **验证**：`pnpm operator:wordmarks:check` 校验结构、viewBox、裁剪框与公司名命中；
  再跑 `pnpm openmap:check`、`pnpm wayfinding-city-style:check`。
- **口径**：近似还原、效果会有折损，**不是官方素材**；不得对外宣称是运营方官方文件。
  如果后续 CGo OpenMap 提供官方公司 logo 字段，这里可降级为「本地覆盖」或整体移除。
- **UI 提醒（2026-12-02 用户要求）**：运营单位面板与导视牌 Inspector 的字标区已明确标注「自动拼版 / 手填的近似效果，`n  不是运营方官方文件」；后续版本由用户仿制的 wordmark（`wordmarkSvg`+`wordmarkLogoBox`）替换自动拼版。`n- **相关文档**：官方文件 / 官网链接见 [`METRO_OPERATOR_WORDMARK_REFERENCES.md`](./METRO_OPERATOR_WORDMARK_REFERENCES.md)；
  站内 / 站外实际应用照片见 [`METRO_OPERATOR_WORDMARK_SIGNAGE_PHOTOS.md`](./METRO_OPERATOR_WORDMARK_SIGNAGE_PHOTOS.md)。

### 2.3 自定义线网

自定义线网的运营单位存在项目「资料层」`supplement.operators` 里，和车站出口/结构并列，随 PATCH 持久化：

- RMP 工程本身没有运营单位字段，导入后可在「管理运营单位」面板补录；
- CGo OpenMap 官方城市会自动带出城市线路的 `company` 字段并按城市图标生成字标/徽标（只读快照，不写用户项目）；
- 上传 OpenMap 工程 JSON 时同样没有运营单位，可在面板补录；
- 自定义 wordmark 支持**粘贴 SVG 源码**，保存前走白名单清洗：只允许 `svg/g/path/rect/circle/ellipse/line/polyline/polygon/defs/linearGradient/radialGradient/stop/clipPath/mask/title/desc/text/tspan`；出现 `script`、`foreignObject`、`image`、事件属性（`on*`）、外部 `href` 或 `javascript:`/`data:` 协议直接拒绝并给出原因；必须带 `viewBox`，上限 60 KB。

## 3. wordmark 版式与「logo 从 wordmark 裁剪」

内置与运行时生成的 wordmark 使用同一版式（`composeOperatorWordmarkSvg`）：

> 运营方提供了完整字标时（临东地铁、沈阳地铁）**优先直接使用**，不再拼版；下面的版式只用于未提供字标的运营单位（自动拼版与兜底字标）。

- 画布高 96，宽度按文字实际估计，避免右侧大片空白；
- 单色图形固定在左侧 `8,12,72,72`（24×24 的 CGoUI 图标按比例缩放到 72）；
- 中文名 36px（权重 700）基线 y=50；英文名 15px（权重 600，字距 1.2，统一大写）基线 y=76；
- 图形默认 `currentColor`（可传 `logoFill` 固定品牌色）；文字统一 `currentColor`，导视牌渲染时注入牌面前景色，深色/浅色底都能看清；
- 自动拼版的 logo 默认裁剪框就是 `8 12 72 72`；运营方提供的完整字标（临东地铁 `16 16 96 96`、沈阳地铁 `0 0 51 51`）使用自己的 `wordmarkLogoBox`。裁剪通过**改写 viewBox** 实现，不复制、不重写 SVG 内容。
- 体积与上限：入库字标会做一次**无损语义压缩**（去整张画布的 clipPath、去冗余属性、坐标保留 2 位小数），临东地铁 19 KB→8 KB、沈阳地铁 23 KB→12 KB；导视牌单枚标志的 SVG 上限 32 KB，版式 JSON 字段上限 256 KB，模板字段校验同步放宽，普通文本字段仍限 16 KB。

`parseOperatorAssetMarkup(asset, wordmarkSvg)` 同时支持两种写法：

```jsonc
// 1. 独立 logo SVG
{ "logo": { "svg": "<svg viewBox=...>...</svg>" } }
// 2. 从 wordmark 裁剪
{ "logo": { "cropFromWordmark": { "x": 8, "y": 12, "width": 72, "height": 72 } } }
```

## 4. 地铁导视牌上的「运营单位标志」元素

版式 JSON 新增元素类型：

```ts
interface MetroWayfindingBrandElement {
  id: string;
  type: 'brand';
  brandKind: 'logo' | 'wordmark';
  operatorId?: string;
  operatorName?: string;
  /** 内联 SVG（来自运营单位 wordmark/logo，已受限）。 */
  svgViewBox: string;
  svgContent: string;
  /** 与图标同一缩放语义：1 = 128px 满高。 */
  scale?: number;
}
```

设计要点：

- **自包含**：SVG 直接内联在版式里，不走额外素材请求。预览、导出 PNG、分享链接、机器人出图都用同一份内容，不存在「工作室看得到、导出看不到」。
- **跟随牌面**：渲染时给嵌套 `<svg>` 设 `color` 与 `fill="currentColor"`，运营单位标识自动跟牌面前景色（深底白标、浅底深标）。
- **可编辑**：插入后可缩放、复制、删除；属性面板可切换 logo / wordmark、查看来源运营单位。
- **插入入口**：编辑器「插入建议」区新增运营单位标志按钮，数据来自工作台当前线路绑定的运营单位；没有资料时显示禁用提示，不影响原有编辑。
- 组合框子元素暂不支持运营单位标志（v1 只在行内插入），避免把品牌塞进过窄的色带组合里。
- **可染色**：元素属性面板提供「单色染色」开关（`tint`）。关闭时保留品牌配色（如临东地铁蓝、沈阳地铁红）；开启时整枚标志（含品牌色）统一染成牌面前景色，适合单色丝印/喷绘或底色与品牌色冲突的场景。渲染时通过清理内容里的显式 `fill`/`stroke` 颜色并注入 `currentColor` 实现，`fill="none"` 与裁剪路径保持不变。
- 明暗底适配：内置品牌的主文字统一 `currentColor`；用户提供的临东地铁字标入库前已把明暗两版的文字色收敛为 `currentColor`，因此一份素材即可用于深底/浅底。

### 4.1 沈阳地铁 wordmark 核对与替换（2026-11-27）

运营方官网提供的 wordmark（`https://www.symtc.com/gwweb/20260421/20260421152534_186.png`，181×51）为位图：红色圆形 S 形图形 + 黑色「沈阳地铁」+ 灰色 `SHENYANG` + 红色 `METRO`。

核对过程：

- **图形**：CGoUI（Apache-2.0）内置的 `shenyang` 24×24 矢量图标与官网 wordmark 的图形形状一致；
- **第一版做法（已废弃）**：用 CGoUI 图标 + 统一版式拼字标，字体是 HarmonyOS Sans SC，与官网字形有差异，用户反馈效果不好；
- **现行做法**：用户按官网版式描制了矢量 wordmark（`assets/brand/沈阳地铁wordmark.svg`，181×51），与官网版式一致（红色 S 图形、灰色 SHENYANG、红色 METRO、黑色中文）；项目只做「黑色文字→`currentColor`」与体积压缩后入库，logo 从字标左侧图形区按 `0 0 51 51` 裁剪；
- **结论**：现在是矢量、可无损缩放、可单色染色，版式与官网一致；CGoUI 的 `shenyang` 图标仍用于 CGo OpenMap 城市数据源自动生成运营单位字标（不属于示例线网品牌）。

## 5. 许可与归属

- CGoUI（`@centralgo/cgo-ui`，Apache-2.0）内置城市/轨道交通矢量图标：CGo OpenMap 城市自动生成运营单位字标时使用；提取后的 path 数据在 `apps/web/lib/data/cgo-city-logo-paths.ts`，文件头注明来源与版本（2.2.2）。
- 临东地铁 wordmark 由运营方提供；沈阳地铁 wordmark 由用户按官网版式描制（`assets/brand/沈阳地铁wordmark.svg`）。官网原始素材是位图，不直接入库，避免位图放大失真。
- 临东地铁等虚构运营单位的其它图形为本仓库自绘（与 CGoUI/其他城市运营方无关）。
- 真实城市运营单位的名称、图形与商标归各运营公司所有；本仓库仅按开源项目许可与「示例数据」口径使用，不作为官方授权或商业使用依据。
- 自定义线网上传的 SVG 由用户自行确认有权使用，保存前经过白名单清洗。

## 6. 验证

```powershell
node_modules\.bin\tsx.CMD scripts\checks\verify-openmap-transit-network.ts   # 品牌组装/裁剪/清洗/schema
node_modules\.bin\tsx.CMD scripts\checks\verify-metro-wayfinding-features.ts # 导视牌 brand 元素渲染
node_modules\.bin\tsc.CMD -p apps\web\tsconfig.json --noEmit
```

（本机不要直接用 `pnpm`：工作区依赖检查会要求重新安装并因无 TTY 失败。）

## 7. 暂未做

- 服务器线网品牌目录没有后台编辑界面（新增运营方需要改代码数据）；
- 自定义 logo 的交互式框选裁剪（当前是 4 个数字 + 预览）；
- 运营单位 logo 进入**非导视牌**模板（公交站牌、线路图页眉等）的图片槽位；
- 品牌资产的内容寻址存储与额度治理（当前 SVG 存在项目 JSON / 代码数据里）。
