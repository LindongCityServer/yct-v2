# 导视牌城市本地样式：总进度与交接（2026-12-02）

> 本文是「城市本地样式 + 4 条新增需求」的总览，取代零散翻 GOALS。
> 依据清单：[METRO_CITY_STYLE_EVIDENCE.md](./METRO_CITY_STYLE_EVIDENCE.md)；
> 落地口径：[METRO_WAYFINDING_CITY_TEMPLATES.md](./METRO_WAYFINDING_CITY_TEMPLATES.md) §3；
> 城市清单与流程：[PROMPT_METRO_CITY_STYLES.md](./PROMPT_METRO_CITY_STYLES.md)。

## 1. 样式总览（`apps/web/lib/metro-wayfinding-city-style.ts`）

| 样式 id             | 城市     | 状态                         | 画布                  | 线路标                             | 出口                         | 箭头              | 机器人随机物料                    | 主要缺口                                            |
| ------------------- | -------- | ---------------------------- | --------------------- | ---------------------------------- | ---------------------------- | ----------------- | --------------------------------- | --------------------------------------------------- |
| `shenyang-standard` | 沈阳     | 基线（不还原）               | `#262626`             | 行内编号 chip                      | 普通出口 + 出口/EXIT         | 非正定（15 方向） | ✅（示例线网）                    | —                                                   |
| `beijing-classic`   | 北京     | 已实现（基线）               | `#092F52`             | 线路色组合框 + 车头标              | 绿色出口字标                 | 正定（8 方向）    | ✅                                | 站名牌底版等差异清单 #9–#22                         |
| `dalian`            | 大连     | 已实现                       | `#262626`             | 组合框 + 不染线路色车头标          | 普通出口 + 文本              | 非正定            | ✅                                | 实拍未逐项核对                                      |
| `changchun`         | 长春     | 已实现                       | `#262626`             | 组合框                             | 出口字标去底色 0.85          | 非正定            | ✅                                | 同上                                                |
| `harbin`            | 哈尔滨   | 已实现                       | `#262626`             | 拆框线路标                         | 无框黄色体系                 | 非正定            | ✅                                | 同上                                                |
| `hohhot`            | 呼和浩特 | 已实现                       | `#092F52`             | 拆框 1:1 + 蒙文行                  | 加框黄色体系                 | 非正定            | ✅                                | 同上                                                |
| `shanghai`          | 上海     | 已实现 + 用户反馈修订        | `#04303F`             | 拆框（宽高比 0.7）+ 不写乘车       | 普通黄出口 + 无框编号        | 非正定            | ✅                                | 官方色卡 / 站名牌 / 出口数字（数据层）              |
| `hongkong`          | 香港     | 已实现 + 用户反馈修订        | `#262626`             | 线名组合框                         | 绿色字标 `#00944F`           | 正定              | ✅                                | 港铁宋（无打包宋体）、出口灯箱、站台编号数据缺失    |
| `nanjing`           | 南京     | 已实现 + 用户反馈修订        | `#092F52`             | 拆框（宽高比 0.6）                 | 保留北京绿色字标（代际冲突） | 正定              | ✅                                | 官方线路色 / 出口牌代际 / 站名牌版式                |
| `fuzhou`            | 福州     | 已注册样式，**机器人暂不抽** | `#092F52`（北京近似） | 编号线路组合框；滨海快线用线名文本 | 北京绿色字标                 | 正定              | ❌ `robotMaterialEligible: false` | 站名牌 / 出口信息牌 / 线路标 / 官方色卡全缺，等实拍 |

**机器人可抽城市**（OpenMap 数据源）：北京 / 大连 / 长春 / 哈尔滨 / 呼和浩特 / 上海 / 香港 / 南京（+ 沈阳示例线网）。
福州已注册样式供模板库预览，但公开依据不足，**不参与机器人随机物料**（避免把北京经典兜底当福州正式样式）。

**无法实现**：重庆 / 成都 —— CGo OpenMap 官方城市目录（41 个城市目录）里没有 `chongqing` / `chengdu`，
模板库不会出现本地样式入口；计划与待办见 [`METRO_CITY_STYLE_CHONGQING_CHENGDU_PLAN.md`](./METRO_CITY_STYLE_CHONGQING_CHENGDU_PLAN.md)。

## 2. 4 条新增需求（用户指定）状态

| #   | 需求                                                                         | 状态 | 位置 / 断言                                                                                                                                                                                                              |
| --- | ---------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 数据源切换城市默认当地样式；无专属样式用北京经典兜底                         | ✅   | `resolveMetroWayfindingDefaultStyleSelection` / `usesFallbackDefaultStyle`；编辑器城市切换 effect；`verify-wayfinding-city-style` 需求1 断言                                                                             |
| 2   | 机器人 OpenMap 随机物料只抽「已有本地样式 / 已确认可直接复用」的城市         | ✅   | 城市登记表 + `robotMaterialEligible` + `supportsMetroWayfindingCityRobotMaterial`；候选池拒绝 `openmap_city_unsupported`；目录接口 `localStyleSupported`；机器人 `/数据源` 过滤与提示；qq-bot-materials / bot tests 断言 |
| 3   | 站台设施牌按实际楼梯 / 扶梯 / 电梯拆牌 + 站台端右侧向上标识；机器人 50% 反转 | ✅   | `buildStationFacilitySignExamples` / `applyQqBotMaterialWayfindingFlip`；`flipEligible`；features 与 qq-bot-materials 断言；出图 `tmp/facility-*.png`                                                                    |
| 4   | 区分进出站语义的样式（哈尔滨 / 呼和浩特）在出站类拆「无障碍电梯（出站）」牌  | ✅   | `applyMetroWayfindingLocalStyleToExamples` / `doesMetroWayfindingLocalStyleDistinguishExitSemantics`；出图 `tmp/exit-elevator-*.png`                                                                                     |

## 3. 模板库 UI / 渲染口径调整（用户指定）

- 样式下拉与「套用车站 / 套用线路」同排；工具条折叠 / 展开按钮；本地样式说明精简为一句折损提示。
- 外框颜色取上一级元素前景色：图标（有填充框）、大文本、组合框的**描边**用行 / 布局前景色，
  元素自身前景色只染图形 / 文字；例外：`rectangle + frameFillMode:none` 的设施图标走单色 framed 素材，暂不拆分。
- 箭头样式展示名：**非正定 / 正定**（原「15 方向 / 8 方向」）。

## 4. 验证与出图

```powershell
pnpm wayfinding-city-style:check     # 198 项
node_modules\.bin\tsx.CMD scripts\checks\verify-metro-wayfinding-features.ts   # 88
node_modules\.bin\tsx.CMD scripts\checks\verify-transit-material-workspace.ts  # 44
node_modules\.bin\tsx.CMD scripts\checks\verify-openmap-transit-network.ts     # 173
node_modules\.bin\tsx.CMD scripts\checks\verify-metro-import-sources.ts        # 225
node_modules\.bin\tsx.CMD scripts\checks\verify-city-template-samples.ts       # 21
node_modules\.bin\tsx.CMD --test scripts\checks\verify-qq-bot-materials.ts     # 21
node --test "integrations/qq-bot/test/*.test.mjs"                              # 383
pnpm --filter @yct/web exec tsc --noEmit                                       # 0 错误
```

出图：`tmp/shanghai-style-sheet.png`、`tmp/hongkong-style-sheet.png`、`tmp/nanjing-style-sheet.png`、
`tmp/fuzhou-style-sheet.png`、`tmp/facility-*.png`、`tmp/exit-elevator-*.png`。

## 5. 待用户输入 / 已解决项

- ✅ ~~香港站台编号~~：已解决 —— 编号来自**港铁实时班次开放数据 API**（`rt.data.gov.hk`，与 CGo OpenMap 香港页面同源），
  工作室与机器人随机物料的双向牌均按「城市 + 站点 + 线路」拉取 `终点站代码 → 站台号`（10 分钟缓存，失败留空）。
- ✅ ~~香港宋体~~：已解决 —— 用仓库已有的怀旧楼栋模板扁平宋体 `chill-jinshu-song-wide-bold.otf`
  （内部 family「寒蝉锦书宋」，浏览器 @font-face 别名 `YctChillJinshuSong`）近似港铁宋；英文仍 Arial。
- ✅ 文字线路名的线路标（房山线 / 滨海快线等）：北京 / 上海 / 福州 / 南京等样式统一装进**组合框**，不再按编号处理。`n- ✅ OpenMap 城市列表：chip 显示本地样式准备度（已实现 / 待实拍 / 北京经典兜底），有本地样式的排前面；加载城市新增第二步，默认只勾地铁线路（无地铁时勾有轨）。
- ✅ 福州单线路「乘车」导视牌：省略线路标。
- ⏳ **福州实拍**：站名牌、出口信息牌 / 空间导视图 / 导乘机、线路标；拿到后打开 `robotMaterialEligible` 并补断言。
- ⏳ **重庆 / 成都数据源**：需 CGo OpenMap 侧接入 `city/chongqing`、`city/chengdu`，否则无法验收。
