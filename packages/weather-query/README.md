# @yct/weather-query

雨城通天气查询共享层（P1，2026-12-03 起）。

## 当前范围

- 高德天气：调用方传入 `amapKey` 时优先（中文、有配额；空则回退 wttr.in）；
- wttr.in：免费 JSON 回退，自动把 `nearest_area` 的英文地名映射成中文；
- 高德 geocode 补全：按区县查询时用 geocode 的省 / 市 / 区补全市名（沈阳铁西 / 鞍山铁西不混卡）；
- Open-Meteo 昨日天气：按经纬度拉 `past_days=1`，失败时静默省略；
- 中央气象台公开预警：取最新 100 条，按省 / 市 / 区标题过滤，接口不可用时静默降级；
- 日出日落 / 昼夜 phase：NOAA 近似公式，按经纬度和北京时间日期计算；
- 进程内缓存：高德 1 小时 / wttr 10 分钟 / 预警 10 分钟 / 昨日 6 小时，`clearWeatherCache()` 可清空。

只读、无 QQ 文案和卡片渲染；QQ 机器人保留 `/天气` 指令与本地卡片，网页问一问用结构化卡片。

## 使用

```js
import { clearWeatherCache, fetchWeather, fetchWeatherReport } from '@yct/weather-query';

// 只要文本（旧调用；内部不拉预警）
const text = await fetchWeather({ city: '上海', amapKey: process.env.QQ_BOT_AMAP_KEY });

// 结构化报告（卡片）
const report = await fetchWeatherReport({ city: '上海', amapKey: process.env.QQ_BOT_AMAP_KEY });
report.current; // { temp, condition, feels, humidity, wind }
report.days; // [{ label: '今天', low, high, condition }, ...]
report.yesterday; // { label: '昨天', low, high, condition } | undefined
report.sun; // { sunrise, sunset, phase, minutes } | undefined
report.alerts; // [{ title, level, type, issuedAt }]
report.text; // 群聊文案；预警 / 昨日会自动插到文本里
```

网页 TS 声明在 `src/index.d.ts`；包本身是 ESM JS，纯 Node 机器人可直接 import。
URL、超时与缓存 TTL 都是包内默认值，机器人通过 `QQ_BOT_AMAP_KEY` 决定是否走高德，
网页问一问从服务端环境变量读高德 Key（空则 wttr.in），两边输出文本与字段完全一致。

## 与机器人

`integrations/qq-bot/src/weather.mjs` 只做 re-export，`commands.mjs` 与既有测试的
import 路径不变；文本、字段名、缓存 TTL、静默降级行为都与迁移前一致。

## 后续

- 天气图标 / 天空色主题可继续留在各端渲染层；
- 若高德 Key 成为站点级配置，统一放到网页 `runtime-config.ts`，本包不读环境变量。
