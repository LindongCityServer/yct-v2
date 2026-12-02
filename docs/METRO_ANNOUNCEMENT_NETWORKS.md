# 报站用「地铁线网名」维护表（2026-12-02 建立）

> 目的：地铁报站（欢迎语、换乘提示、线路播报等）需要稳定的线网 / 系统名称。
> 当前覆盖沈阳（标准基线）+ 9 个「完善中」城市：北京、大连、长春、哈尔滨、呼和浩特、上海、香港、南京、福州。
> **同一张表也是 OpenMap 运营单位 wordmark 的默认中英文名来源**（2026-12-02 起）：
> `buildOpenMapCityOperators()` 找不到公司级覆盖时，直接取本表的中文 / 英文线网名；
> 公司级覆盖见 [`openmap-operator-display-names.ts`](../apps/web/lib/data/openmap-operator-display-names.ts)。
> 数据文件：[`apps/web/lib/data/metro-announcement-networks.ts`](../apps/web/lib/data/metro-announcement-networks.ts)；
> 校验：`pnpm announcement:networks:check`（已并入 `pnpm metro:check`）。

## 1. 维护内容

| 字段                | 说明                                                                     |
| ------------------- | ------------------------------------------------------------------------ |
| `cityId`            | CGo OpenMap 城市 id，与本地样式登记表一致                                |
| `cityNameZh/En`     | 城市名（报站文案里可能要和线网名一起出现）                               |
| `networkNameZh`     | 中文线网名，例如「北京地铁」「长春轨道交通」                             |
| `networkNameZhHant` | 繁体线网名（目前仅香港「港鐵」需要）                                     |
| `networkNameEn`     | 运营方官方英文名，例如 `Beijing Subway`、`Changchun Rail Transit`、`MTR` |
| `networkNameMn`     | 传统蒙古文线网名（目前仅呼和浩特）                                       |
| `operatorNameZh`    | 中文运营主体（资料展示 / 版权页用，不参与报站朗读）                      |
| `sourceNote`        | 名称来源与核对状态；改名前先读它                                         |

读取方法：

```ts
resolveMetroAnnouncementNetworkName('hohhot', 'zh-CN'); // 呼和浩特地铁
resolveMetroAnnouncementNetworkName('hohhot', 'mn'); // ᠬᠥᠬᠡᠬᠣᠲᠠ ᠶᠢᠨ ᠮᠧᠲ᠋ᠷᠣ᠋
resolveMetroAnnouncementNetworkName('hongkong', 'zh-Hant'); // 港鐵
resolveMetroAnnouncementNetworkName('hongkong', 'en'); // MTR
```

## 2. 各城市名称

| cityId      | 中文线网名   | 英文线网名             | 备注                           |
| ----------- | ------------ | ---------------------- | ------------------------------ |
| `shenyang`  | 沈阳地铁     | Shenyang Metro         | 标准基线                       |
| `beijing`   | 北京地铁     | Beijing Subway         | 京港地铁等其它运营方不在本表   |
| `dalian`    | 大连地铁     | Dalian Metro           |                                |
| `changchun` | 长春轨道交通 | Changchun Rail Transit | 官方英文，不写 Changchun Metro |
| `harbin`    | 哈尔滨地铁   | Harbin Metro           |                                |
| `hohhot`    | 呼和浩特地铁 | Hohhot Metro           | 另有蒙文线网名                 |
| `shanghai`  | 上海地铁     | Shanghai Metro         |                                |
| `hongkong`  | 港铁 / 港鐵  | MTR                    | 简繁分开维护                   |
| `nanjing`   | 南京地铁     | Nanjing Metro          |                                |
| `fuzhou`    | 福州地铁     | Fuzhou Metro           |                                |

## 3. 呼和浩特三语说明

- 车站站名、线网图、温馨提示均已确认**汉 / 蒙 / 英三语**（维基导游、现场照片资料）。
- 线网名蒙文：按维基百科条目转写 `Xöxexota yin mëtro`（西里尔 `Хөх хотын метро`）复原为
  `ᠬᠥᠬᠡᠬᠣᠲᠠ ᠶᠢᠨ ᠮᠧᠲ᠋ᠷᠣ᠋`；**接入报站前需再对照官方导视牌 / 报站录音核对**。
- 线路级蒙文名 CGo OpenMap 已提供：`city/hohhot/data_lines.js` 的 `mn` 字段
  （1 号线 `ᠳ᠋ᠦᠭᠡᠷ ᠰᠤᠭᠤᠮ` / 实际值以数据文件为准，2 号线 `ᠳ᠋ᠤᠭᠠᠷ ᠱᠤᠭᠤᠮ`），
  报站若需要「1 号线」蒙文可直接复用，不必在本表重复维护。
- 现有蒙文相关代码：[`apps/web/lib/metro-wayfinding-hohhot-mn.ts`](../apps/web/lib/metro-wayfinding-hohhot-mn.ts)
  （导视牌蒙文站名 / 线名），报站功能应复用同一份词表口径。

## 4. 尚未覆盖 / 后续

- **线路名**不在本表：报站若需要「1 号线 / Line 1」「八通线 / Batong Line」「滨海快线 / Binhai Express」
  等线路级中英文名，需要再建线路名覆盖表（中文名以 CGo OpenMap `data_lines.js` 的 `name` 为准，
  英文名目前 OpenMap 未提供，需人工维护并标注参考译名）。
- 其它 OpenMap 城市（尚无本地样式的苏州 / 成都等）暂不维护；接入报站前按同样字段补。
- 报站文案的语种顺序（例如呼和浩特「汉 → 蒙 → 英」）属于播报模板，不在本表维护。
