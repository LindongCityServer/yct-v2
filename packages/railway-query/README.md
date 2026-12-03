# @yct/railway-query

雨城通铁路查询共享层（POC，2026-12-03 起）。

## 当前范围

- 本地车站快照：`data/railway-stations.json`（12306 站名表 + rail.re 补丁，约 3400 站）；
- 车站索引与解析：站名、电报码、拼音 / 简拼、站名前缀、城市名（含快照原始顺序，供漫游候选站使用）；
- 车次查询：RailGo 主源 + 12306 微信小程序备用，返回完整经停、正晚点、车型/担当；
- 车站大屏：12306 到发班次，返回出发 / 到达 / 全部方向的结构化行；
- 车组查询：RailGo EMU 主源 + rail.re 备用，返回配属（路局 / 动车所 / 车型）与近期担当车次；
- 车次字头表：`data/railway-prefixes.json`（2026-11-25 普速新字头等），含加载与「车次号 → 字头」解析；
- 只读、无 QQ/网页文案；QQ 机器人保留 QQ 排版与卡片适配，网页问一问用结构化卡片。

## 使用

```js
import {
  loadStationIndex,
  loadPrefixBook,
  findPrefixEntry,
  resolveStations,
  queryEmu,
  queryTrain,
  queryStationBoard,
} from '@yct/railway-query';

const index = loadStationIndex();
const { list } = resolveStations(index, '北京南');
const { model } = await queryTrain({ trainCode: 'G1' });
const board = await queryStationBoard({ station: list[0], direction: 'departure' });
const emu = await queryEmu({ unit: 'CR400BF-A-5057' });
const prefix = findPrefixEntry(loadPrefixBook(), 'G1');
```

网页 TS 声明在 `src/index.d.ts`；包本身是 ESM JS，纯 Node 机器人可直接 import。

`queryTrain` / `queryStationBoard` / `queryEmu` 支持注入上游根地址、超时与缓存 TTL，QQ 机器人把
`QQ_BOT_RAIL_RAILGO_BASE` / `QQ_BOT_RAIL_RAILGO_EMU_BASE` / `QQ_BOT_RAIL_RE_BASE` /
`QQ_BOT_RAIL_12306_MOBILE_BASE` / `QQ_BOT_RAIL_CACHE_*` 等配置透传进来，不传时使用与机器人默认值
一致的生产地址和 TTL。

## 数据同步

`data/railway-stations.json` 由 `integrations/qq-bot/scripts/sync-railway-stations.mjs` 生成唯一一份：
`packages/railway-query/data/railway-stations.json`。`data/railway-prefixes.json` 是手工维护的字头表，
调图 / 字头调整时直接改这里，机器人与网页都从这里读。

机器人 `railway.mjs`、`railjourney.mjs` 与网页问一问都通过本包读取，不再维护
`integrations/qq-bot/data/railway-stations.json`、`railway-prefixes.json` 副本。

## 后续

- 天气查询已单独建包 `@yct/weather-query`（2026-12-03，P1），不放进铁路包；
- 机器人只保留 QQ 文案、卡片和群限流适配（车站 / 车次 / 大屏 / 车组 / 字头都已迁入本包）；
- 网页问一问已补齐车组（`railway_emu`）/ 字头（`railway_prefix`）工具与 `list` 卡片；剩余 `/railway`
  落地页与卡片深链（P2）。
