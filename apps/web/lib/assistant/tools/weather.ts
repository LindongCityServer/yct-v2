import { fetchWeatherReport, type WeatherReportResult } from '@yct/weather-query';
import type { AssistantTool, AssistantToolResult } from './types';

interface WeatherCurrentInput {
  city: string;
  days?: number;
}

/** 默认展示今天起 3 天；参数上限对齐共享包最多返回的 5 天。 */
const defaultWeatherDays = 3;
const maximumWeatherDays = 7;

/**
 * 全国城市天气：与 QQ 机器人 `/天气` 共用 `@yct/weather-query`。
 *
 * - 高德天气（服务端配置 Key 时）优先，没有 Key 自动回退 wttr.in；
 * - 昨日天气来自 Open-Meteo，气象预警来自中央气象台，两者失败时静默省略；
 * - 返回文本结论 + 一张天气卡（当前 / 多日 / 预警 / 昨日），风格与铁路卡片一致；
 * - 任何上游异常都收敛成 summary，不让工具异常打断问一问的流。
 */
export const weatherCurrentTool: AssistantTool<WeatherCurrentInput> = {
  name: 'weather_current',
  scope: 'reality',
  title: '城市天气',
  // 会调用高德 / wttr.in / Open-Meteo / 中央气象台等第三方接口，仅登录用户可用。
  requiresAuth: true,
  description:
    '查询中国城市天气：当前温度、体感、天气、风与湿度，今天和未来几天的预报，以及气象预警和昨日天气。支持城市名或区县名（如“北京”“上海”“沈阳铁西”）。不是交通班次或线路时刻。',
  inputSchema: {
    type: 'object',
    properties: {
      city: {
        type: 'string',
        description: '城市或区县名，例如“北京”“上海”“沈阳铁西”。',
      },
      days: {
        type: 'number',
        description: '展示天数（含今天），1-7，默认 3。',
        minimum: 1,
        maximum: 7,
      },
    },
    required: ['city'],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    const city = input.city.trim();
    const dayCount = Math.min(
      Math.max(Math.round(input.days ?? defaultWeatherDays), 1),
      maximumWeatherDays,
    );

    let report: WeatherReportResult;
    try {
      report = await fetchWeatherReport({
        city,
        amapKey: resolveWeatherAmapKey(),
        timeoutMs: 12_000,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '天气服务暂时不可用';
      return {
        summary: `天气查询失败：${message}。可以稍后再试，或换成更具体的城市名（如“北京”“上海”）。`,
        references: [],
      };
    }

    const days = report.days.slice(0, dayCount);
    const sourceLabel = report.source === 'amap' ? '高德天气' : 'wttr.in';
    const currentParts = [
      `${report.current.temp}℃`,
      report.current.condition,
      report.current.feels ? `体感 ${report.current.feels}℃` : '',
      report.current.humidity ? `湿度 ${report.current.humidity}%` : '',
      report.current.wind,
    ].filter(Boolean);
    const nowText = `现在 ${currentParts.join('、') || '天气数据暂缺'}。`;
    const forecastText = days
      .map((day) => `${day.label} ${day.low}~${day.high}℃、${day.condition}`)
      .join('；');
    const alertText = report.alerts
      .map((alert) => `${alert.title}${alert.issuedAt ? `（${alert.issuedAt} 发布）` : ''}`)
      .join('；');
    const yesterdayText = report.yesterday
      ? `昨天 ${report.yesterday.low}~${report.yesterday.high}℃、${report.yesterday.condition}。`
      : '';
    const sourceText = [
      `数据来源：${sourceLabel}`,
      report.yesterday ? '昨日天气来自 Open-Meteo' : '',
      report.alerts.length > 0 ? '预警来自中央气象台' : '',
    ]
      .filter(Boolean)
      .join('；');

    const summary = [
      `${report.place}天气${report.updated ? `（${report.updated}）` : ''}`,
      nowText,
      forecastText ? `${forecastText}。` : '',
      alertText ? `预警：${alertText}。` : '',
      yesterdayText,
      `${sourceText}。`,
    ]
      .filter(Boolean)
      .join('\n');

    const regionLabel = report.regionLabel || report.cardPlace;
    return {
      summary,
      references: [
        {
          title: `${report.place}天气`,
          source: sourceLabel,
          snippet: `${nowText}${forecastText ? ` ${forecastText}。` : ''}`,
          tone: 'weather',
          context: [
            `天气：${report.place}${regionLabel && regionLabel !== report.place ? `（${regionLabel}）` : ''}`,
            `更新时间：${report.updated || '未知'}`,
            nowText,
            forecastText ? `预报：${forecastText}` : '',
            report.yesterday
              ? `昨日：${report.yesterday.low}~${report.yesterday.high}℃、${report.yesterday.condition}`
              : '',
            alertText ? `预警：${alertText}` : '',
            sourceText,
          ]
            .filter(Boolean)
            .join('；'),
        },
      ],
      cards: [
        {
          type: 'weather',
          place: report.place,
          regionLabel,
          updatedAt: report.updated,
          source: sourceLabel,
          current: {
            temp: report.current.temp,
            condition: report.current.condition,
            feels: report.current.feels,
            humidity: report.current.humidity,
            wind: report.current.wind,
          },
          days: days.map((day) => ({
            label: day.label,
            low: day.low,
            high: day.high,
            condition: day.condition,
          })),
          alerts: report.alerts.map((alert) => ({
            title: alert.title,
            level: alert.level,
            type: alert.type,
            issuedAt: alert.issuedAt,
          })),
          ...(report.yesterday
            ? {
                yesterday: {
                  low: report.yesterday.low,
                  high: report.yesterday.high,
                  condition: report.yesterday.condition,
                },
              }
            : {}),
        },
      ],
    };
  },
};

/**
 * 网页服务端高德 Key：统一用 `YCT_*` 前缀，兼容既有的通用变量名。
 *
 * 依次读取 `YCT_WEATHER_AMAP_KEY` → `WEATHER_AMAP_KEY` → `AMAP_KEY`；
 * 都没配置时返回空串，共享包会自动回退 wttr.in（不需要 Key）。
 * 只读服务端环境变量；不要加 `NEXT_PUBLIC_` 前缀，否则 Key 会被打进浏览器包。
 */
function resolveWeatherAmapKey(): string {
  const names = ['YCT_WEATHER_AMAP_KEY', 'WEATHER_AMAP_KEY', 'AMAP_KEY'] as const;
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) {
      return value;
    }
  }
  return '';
}
