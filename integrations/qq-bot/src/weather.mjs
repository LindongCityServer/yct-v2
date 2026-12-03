/**
 * 天气查询适配层。
 *
 * 高德天气 / wttr.in / Open-Meteo 昨日天气 / 中央气象台预警的纯查询逻辑
 * 已迁到共享包 `@yct/weather-query`（2026-12-03，P1），机器人只做 re-export，
 * 保持 `commands.mjs` 与现有测试的 import 路径不变。
 *
 * 配置语义不变：`QQ_BOT_AMAP_KEY` 有值时走高德，否则回退 wttr.in；
 * 预警 / 昨日天气失败时静默省略，文本与卡片字段和迁移前完全一致。
 */
export { clearWeatherCache, fetchWeather, fetchWeatherReport } from '@yct/weather-query';
