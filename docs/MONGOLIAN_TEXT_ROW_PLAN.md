# 蒙文第三种行（`kind: 'mn'`）实现方案

更新时间：2026-12-01

状态：**已实现并通过校验**（`wayfinding-city-style:check` 127 项全过、`tsc --noEmit` 通过、
呼和浩特样张已出图）。本文件同时记录落地口径与遗留待办。

## 已确认的口径

| 项       | 结论                                                                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 位置     | 蒙文在**最上**：蒙文 / 中文 / 英文（蒙汉顺序对调发生在两线开通之后，故先按蒙文在上）                                                        |
| 字号     | 取**主文本字号**档（`mainFontSize`，2026-12-01 由副文本档上调）                                                                             |
| 列高     | 主文本行高的 **1.5 倍**；竖排超出列高时按 `scaleY` **上下压缩**，最多 3 轮收敛，不改字号、不断词                                            |
| 列排布   | 按词分列，列自左向右，列间距 ≈ **0.54 个字号**（原 0.9 的 60%）                                                                             |
| 列长估算 | 每个蒙文字母 **0.30 个字号**（Baiti 连写实测 0.26、留 15% 余量；Noto 实测 0.47，见下方告警）；FVS/MVS/零宽连接符不占宽                      |
| 压缩阈值 | 列长超出列高 **8% 以内不压缩**（`METRO_WAYFINDING_MN_COMPRESS_TOLERANCE`），超过才按 scaleY 压到列高                                        |
| 线路名   | **序数词词尾 + ᠱᠤᠭᠤᠮ**（`1号线 → ᠳ᠋ᠦᠭᠡᠷ ᠱᠤᠭᠤᠮ`、`2号线 → ᠳ᠋ᠤᠭᠠᠷ ᠱᠤᠭᠤᠮ`），数字由相邻的编号大文本负责，口径照 CGo hohhot 线路徽标            |
| 字体     | 优先系统 **Mongolian Baiti**（`C:\Windows\Fonts\monbaiti.ttf`，不进货）；缺失回退仓库内 Noto Sans Mongolian                                 |
| 数据     | OpenMap `data_stations.js` 的 `mn` 字段（`OpenMapStationRecord.mn` → `MaterialTransitNetworkNode.mn` → `MetroWayfindingExampleStation.mn`） |

> ⚠️ 字号上调到主文本档后，列高仍是 1.5×主行 = 1.5 个字号，部分 4 字母以上的词仍会触发
> scaleY 压缩。按实测推进量标定后（原先高估近 2 倍，导致「压缩阈值还差些」），
> 呼和浩特 19 个模板共 52 列里只有 19 列（37%）被压缩，中位 scaleY = 1.000。
> 若仍觉得压得扁，把 `METRO_WAYFINDING_MN_COLUMN_HEIGHT_FACTOR` 抬到 2× 或 2.5×，
> 代价是高度预算被摊薄、中文一起变小。
>
> ⚠️ 推进量系数按 **Mongolian Baiti（Windows）** 标定。非 Windows 环境回退 Noto Sans
> Mongolian 时实际推进量约 1.8 倍，估算会偏短 —— 表现得「该压的没压」，列可能压到中文行上。
> 跨平台精确需要按当前可用字体给两套系数，暂未做。

## 落地口径（与最初方案的差异，以此为准）

1. **插行范围 = 每个模板的每个顶层文本元素**（不只是站名）。
   - 文案来源两段：**专名**（本站 / 终点站）取 OpenMap `mn`；**固定标识语**（出口 / 卫生间 /
     换乘 / 号线 …）查词表 `apps/web/lib/metro-wayfinding-hohhot-mn.ts`。
   - **查不到译法就不插行**（宁可留白，也不给假蒙文）。
   - **组合框（线路徽标）内文本不插**：框是固定尺寸，多一行会把框撑破；
     **大文本不插**：内容是编号 / 字母，没有可翻译的中文。
2. **竖排（`writingMode: 'vertical'`）元素的蒙文单独一行、渲染成一根竖列**。
   - 最初口径是「并进副文本行」，实测会退化成逐字直立的**不连写假蒙文**（见
     `hohhot-mn-站外线路标识` 的旧图），与「宁可不显示也不给假蒙文」冲突；
   - 竖排元素每行就是一列，`一词一列` 放到 128px 宽的竖向牌面会把整块挤到不及一半，
     故竖排改为**整句连写单列**，超出牌面高度按 `scaleY` 压缩。
3. **列短时在列高内居中**（同 CGo hohhot 的 `text-align: center`），否则短词列车全部贴着
   行顶、与中文之间留一条不规则空白。
4. **字体优先级**：`material-renderer.ts` 的 `resolveMongolianFontFiles()` 在 Windows 上先
   加载系统 `monbaiti.ttf`，再补仓库内 Noto；SVG 的 `font-family` 同一顺序。

## 呼和浩特实拍版式微调（`applyHohhotRowLayoutRules`）

以下四条**只作用于 `hohhot` 本地样式**，模板本身与其它城市样式不受影响：

1. **「开往 X」→「X 方向」**（英文仍保留 `To X`）；蒙文对应为「专名 + ᠵᠦᠭ」，
   词表新增 `方向` 词条与 `^(.+?)方向$` 规则。
2. **「乘车」的英文按实拍改为 `To Metro`，并挪到地铁标与线路编号之间**
   （原顺序是「地铁标 → 线号徽标 → 乘车」）。
3. **出口图标与相邻设施图标相连时略去出口图标**，并把出口的黄色前景过继给该设施图标
   （`出口、电梯与卫生间` 只留电梯图标且为黄色、`出口与上楼` 只留扶梯图标）。
   「出口 + 编号大文本」不算相连（大文本不是设施图标），仍保留出口图标。
4. 「出口」蒙文按实拍改为**单词** `ᠭᠠᠷᠠᠬᠤ`（原为「ᠭᠠᠷᠠᠬᠤ ᠭᠠᠵᠠᠷ」两词）。

校验：`verify-wayfinding-city-style.ts` 里「实拍版式微调」4 项 + 「规则不外溢」1 项。

## 代码地图

| 关注点                 | 位置                                                                                                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 行模型 / 度量 / 归一化 | `apps/web/lib/metro-wayfinding.ts`（`MetroWayfindingMnTextRow`、`resolveMetroWayfindingTextMetrics`、`withMetroWayfindingMnTextRow`、`sortMetroWayfindingTextRowsForLayout`） |
| 渲染                   | `apps/web/lib/metro-wayfinding-svg.ts`（`renderMetroMnColumns` 横排逐词分列、`renderMetroVerticalMnRun` 竖排单列）                                                            |
| 插行策略               | `apps/web/lib/metro-wayfinding-city-style.ts`（`withHohhotMnTextRow`、`resolveHohhotRowLineNumber`）                                                                          |
| 蒙文词表（**待校订**） | `apps/web/lib/metro-wayfinding-hohhot-mn.ts`（含线路序数词表 `resolveMetroWayfindingHohhotMnLineText`）                                                                       |
| 数据透传               | `packages/contracts/src/domain.ts`、`apps/web/lib/openmap-transit-network.ts`、`apps/web/components/material-studio-panel.tsx`、`apps/web/lib/metro-wayfinding-examples.ts`   |
| 编辑器                 | `metro-wayfinding-editor.tsx`（行标题 / 输入框 / 新增蒙文行按钮）、`metro-wayfinding-canvas.tsx`（行命中带）                                                                  |
| 校验                   | `scripts/checks/verify-wayfinding-city-style.ts`（新增 20 项蒙文断言）                                                                                                        |
| 样张                   | `tmp/render-hohhot.ts` → `tmp/hohhot-mn-*.png`；站名数据 `tmp/fetch-hohhot-mn.mjs`                                                                                            |
| 字宽标定               | `tmp/render-mn-advance.ts`（出标定图）+ `tmp/measure-mn-rendered.py`（量墨迹长度）                                                                                            |

## 遗留待办

1. **蒙文词表待母语者校订**：`METRO_WAYFINDING_HOHHOT_MN_GLOSSARY` 全部条目都是初稿译法，
   没有经过母语使用者确认。改词表一处即可全局生效。词条清单见
   `METRO_WAYFINDING_HOHHOT_MN_GLOSSARY_TERMS`。
   已按实拍改为**单词**：`出口 = ᠭᠠᠷᠠᠬᠤ`、`入口 = ᠣᠷᠣᠬᠤ`（原先是「ᠭᠠᠷᠠᠬᠤ ᠭᠠᠵᠠᠷ」两词）。
2. **组合框内文本的蒙文**：目前跳过（撑破固定框）。若要做，需要先给组合框做「多一行时
   等比放大框高」的版式规则。
3. **跨平台字宽**：推进量按 Baiti 标定，Noto 回退时偏短（见上）。
4. **出口描述（如「新华广场 南」）没有蒙文数据**：出口描述来自 OpenMap 出口资料，只有中文，
   词表也覆盖不到，故这类文本不插蒙文行。
5. 缩略图（模板库网格）里蒙文按横排渲染（`small.is-mn` 用蒙文字体栈），不是竖排；
   正式出图走 SVG 渲染才是竖排。

## 已知坑（保留，仍然适用）

- `row.kind` 消费点很多，多数把「非 main」当 secondary 处理（直接读 `.value`）。mn 行也有
  `.value`，不会崩，但**会被当成副文本**渲染 —— 新增消费点必须显式处理三种 kind。
- `resolveMetroWayfindingTextMetrics` 的高度公式按「main 行数 + secondary 行数」推算，
  加 mn 行必须同步改公式（现在是 `+ mnRowCount × 1.5`）。
- PNG 导出走 resvg，字体只认显式传入的 fontFiles +（条件开启的）系统字体；Baiti 只在
  Windows 上可用，其它平台回退 Noto。
