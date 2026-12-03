/**
 * @yct/weather-query 类型声明。
 *
 * 网页问一问的 TypeScript 工具直接 import 本包，声明要覆盖运行时会用到的全部字段；
 * 包本身是 ESM JS，QQ 机器人（纯 Node）也直接 import，不经过这层声明。
 */

/** 每日预报：今天起最多 5 天；昨日天气复用同一结构。 */
export interface WeatherDailyForecast {
  /** 「今天」「明天」或「MM-DD」。 */
  label: string;
  /** 最低温，字符串；上游缺数据时为空串。 */
  low: string;
  /** 最高温，字符串；上游缺数据时为空串。 */
  high: string;
  condition: string;
}

/** Open-Meteo 补的昨日天气；请求失败或日期对不上时整字段省略。 */
export interface WeatherYesterdayForecast extends WeatherDailyForecast {
  label: '昨天';
}

/** 中央气象台预警条目；预警接口不可用时列表为空，不影响天气主流程。 */
export interface WeatherAlert {
  /** 预警标题原文，例如「上海市气象台发布大风蓝色预警信号」。 */
  title: string;
  /** 蓝色 / 黄色 / 橙色 / 红色；标题没有级别时为空串。 */
  level: string;
  /** 预警类型，例如「大风」「寒潮」；解析不到时为空串。 */
  type: string;
  /** 发布时间原文，例如「2026/11/24 10:00」。 */
  issuedAt: string;
}

export type WeatherDayPhase = 'night' | 'dawn' | 'day' | 'dusk';

/** 日出日落与昼夜阶段；拿不到坐标或极昼极夜时整字段省略。 */
export interface WeatherSun {
  /** HH:mm（UTC+8）。 */
  sunrise: string;
  /** HH:mm（UTC+8）。 */
  sunset: string;
  /** 按查询时刻计算的昼夜阶段；缓存天气也会实时重算。 */
  phase?: WeatherDayPhase;
  /** 当地分钟数（0-1439），卡片做天空色连续取色用。 */
  minutes?: number;
}

/** 当前实况；上游没有的字段用空串，不伪造占位符。 */
export interface WeatherCurrent {
  /** 温度字符串，例如「15」；拿不到时为「--」。 */
  temp: string;
  condition: string;
  /** 体感温度；高德没有该字段，为空串。 */
  feels: string;
  /** 湿度百分比数值字符串；未知为空串。 */
  humidity: string;
  /** 风描述，例如「西北风 ≤3级」「风 11 km/h」；未知为空串。 */
  wind: string;
}

/** 经纬度（经度在前，和 wttr.in 原始顺序相反）。 */
export interface WeatherCoordinates {
  longitude: number;
  latitude: number;
}

/** geocode 命中的行政区划；预警归属判断也用它。 */
export interface WeatherLocation {
  province: string;
  city: string;
  district: string;
}

/**
 * 一次天气查询的结构化结果（`fetchWeatherReport` 返回值的公共部分）。
 * 文本与卡片直接使用这里字段，不再从格式化文本里正则反解。
 */
export interface WeatherReport {
  /** 群聊 / 文本回复用的完整文案。 */
  text: string;
  /** 完整地点标题，例如「上海（浦东，中国）」「辽宁省沈阳市铁西区」。 */
  place: string;
  /** 卡片标题（查询区县时写区名，否则写市名），例如「铁西」。 */
  cardPlace: string;
  /** 卡片副标题「省+市」，例如「辽宁沈阳」。 */
  regionLabel: string;
  /** 查询命中的行政区划。 */
  location: WeatherLocation;
  /** 预警归属判断用的行政区划（当前与 location 相同）。 */
  alertLocation: WeatherLocation;
  /** 更新时间，例如「11-17 20:00更新」；wttr.in 来源为空串。 */
  updated: string;
  /** 预报首日 YYYY-MM-DD（北京日期）。 */
  date: string;
  current: WeatherCurrent;
  /** 今天起最多 5 天。 */
  days: WeatherDailyForecast[];
  sun?: WeatherSun;
  coordinates?: WeatherCoordinates;
  /** 行政区关键词（兼容旧调用和排查用）。 */
  alertKeywords: string[];
  source: 'amap' | 'wttr';
}

/** `fetchWeatherReport` 的完整返回值：基础报告 + 昨日 + 预警。 */
export interface WeatherReportResult extends WeatherReport {
  /** Open-Meteo 昨日天气；拿不到坐标或历史接口失败时省略。 */
  yesterday?: WeatherYesterdayForecast;
  /** 按地点过滤后的中央气象台预警；没有预警时为空数组。 */
  alerts: WeatherAlert[];
}

export interface WeatherFetchOptions {
  /** 城市或区县名，例如「上海」「沈阳铁西」；为空会抛错提示配置默认城市。 */
  city: string;
  /** 高德 Key；空串回退 wttr.in（机器人从 QQ_BOT_AMAP_KEY 读取）。 */
  amapKey?: string;
  /** 单次上游请求超时，默认 12000ms。 */
  timeoutMs?: number;
  /** 可注入的 fetch 实现，测试用；默认全局 fetch。 */
  fetchImpl?: typeof fetch;
  /** 可注入的当前时间（毫秒），测试用；默认 Date.now。 */
  now?: () => number;
  /** 是否拉取中央气象台预警，默认 true；机器人的 `fetchWeather` 固定传 false。 */
  includeAlerts?: boolean;
}

/** 兼容旧调用：只返回格式化文本；内部调 `fetchWeatherReport` 且不拉预警。 */
export function fetchWeather(
  options?: Omit<Partial<WeatherFetchOptions>, 'includeAlerts'>,
): Promise<string>;

/** 结构化天气报告：当前 / 多日 / 预警 / 昨日 / 日出日落；静默降级行为与机器人一致。 */
export function fetchWeatherReport(options: WeatherFetchOptions): Promise<WeatherReportResult>;

/** 清空天气、adcode、预警、昨日四类进程内缓存；测试和手动排查用。 */
export function clearWeatherCache(): void;
