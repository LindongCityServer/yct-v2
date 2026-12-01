# 重庆 / 成都本地样式：阻塞说明与预案（2026-12-02）

## 1. 当前结论：代码侧无法开工，阻塞在数据源

CGo OpenMap 官方仓库的 `city/` 目录当前有 41 个城市目录（`beijing`…`yibin`），
**没有 `chongqing` / `chengdu`**（GitHub Contents API 实测，2026-12-02）。
因此：

- 模板库数据源选不到这两个城市，`resolveMetroWayfindingCityStyleContext` 永远不会给出「本地样式」；
- 写样式代码也**无法在真实数据上验收**（没有线网 / 站点 / 线路色可渲染）；
- 按「不许臆造」原则，本仓库**暂不注册**这两个样式 id，也不在机器人白名单里。

## 2. 已有的公开依据（只到「说明」层，不足以写代码）

- **重庆**（[EVIDENCE §3](./METRO_CITY_STYLE_EVIDENCE.md)）：
  - 官方媒体摘要 + 地方标准《重庆市轨道交通客运服务标志标准》：**「白进黄出」**（进站白、出站黄）颜色规则、
    数字出入口编号；跨座式单轨（2/3 号线）与地铁是否统一表达未核实；
  - 线路色仅有维基 / OpenMap 两套公开值，**官方色卡未获取**；
  - 站名牌（立柱式）、黄色出口信息牌、出口图形标、单轨站牌面均**待实拍**。
- **成都**（[EVIDENCE §4](./METRO_CITY_STYLE_EVIDENCE.md)）：
  - 官方科普：出入口编号 **A / A1 / A2**（字母 + 距离编号）、LED 门匾；
  - 站名英文的「全大写拼音 / 是否带 Station」待实拍；
  - 站名牌底版、出口牌、线路标、官方线路色均**待实拍**。

> 两城的「可确认项」都只到**文字 / 编号规则**层；出口牌、站名牌、线路标等视觉口径全部是 D 级（无依据），
> 与已实现城市的 B 级照片依据不同，不能按现有城市模板套用。

## 3. 数据源接入后的首轮预案（先方案、后代码）

以重庆为例（成都同理，替换官方规则）：

1. **样式注册**：`MetroWayfindingCityStyleId` 加 `chongqing`；`METRO_WAYFINDING_CITY_LOCAL_STYLES`
   加 `{ cityId: 'chongqing', cityName: '重庆', styleId: 'chongqing', kind: 'dedicated', robotMaterialEligible: false }`；
   先 `robotMaterialEligible: false`，等实拍确认后再开。
2. **画布 / 前景**：等站名牌实拍；在拿到依据前先沿用北京经典深蓝兜底并写「未确认」。
3. **颜色规则**：按官方「白进黄出」做与哈尔滨 / 呼和浩特同构的「出站侧强调色」分支
   （`applyHarbinRowAccent` 变体；黄色取值待官方色卡 / 实拍取样）。
4. **线路命名**：数字线路「X 号线 / Line X」；跨座式单轨 2/3 号线是否单独命名待实拍。
5. **出口编号**：数字编号属数据层，样式层不改，写进「未还原」。
6. **断言与出图**：`verify-wayfinding-city-style` 加城市映射 / 默认样式 / 画布 / 出口强调色 / 机器人资格断言；
   出图脚本 `tmp/render-<city>-style.ts`。
7. **文档**：EVIDENCE §7.1、METRO 模板文档 §3.11+、PROGRESS 总表同步；机器人白名单按实拍情况决定是否打开。

## 4. 需要外部配合的事

- CGo OpenMap 侧：新增 `city/chongqing`、`city/chengdu` 数据（至少 `data.js` 注册 + `data_lines.js` + `data_stations.js`；
  有 `data_exits.js` / `data_facilities.js` 才能出出口牌与站台设施牌）。
- 用户侧：站名牌、出口牌、线路标、箭头 / 设施图标实拍，以及官方线路色卡或官方线网图取色。
