import {
  addOperatingDays,
  getOperatingWeekday,
  isValidOperatingDate,
  toShanghaiDateString,
} from '../operating-calendar';

export interface ParsedServiceDate {
  /** 标准日期；无法确定具体日期时为 undefined。 */
  serviceDate?: string;
  /** 用户是否明确说了日期。 */
  explicit: boolean;
  /** 归一化后的日期描述，供工具与提示词展示。 */
  label: string;
}

const weekdayMap: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

/**
 * 解析北京时间的运营日。支持今天/明天/后天/周X/下周X/YYYY-MM-DD。
 * baseDate 只用于测试跨日边界；生产调用不要传服务器本地日期。
 */
export function parseServiceDate(query: string, now: Date = new Date()): ParsedServiceDate {
  const text = query.replace(/[\s\u3000]+/g, '');
  const today = toShanghaiDateString(now);

  if (!text) {
    return { explicit: false, label: '未指定日期' };
  }

  const explicitIso = /(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/u.exec(text);
  if (explicitIso) {
    const date = `${explicitIso[1]}-${explicitIso[2].padStart(2, '0')}-${explicitIso[3].padStart(2, '0')}`;
    if (isValidOperatingDate(date)) {
      return { serviceDate: date, explicit: true, label: date };
    }
  }

  const relative: Array<{ pattern: RegExp; offset: number; label: string }> = [
    { pattern: /今天|今日|本日/u, offset: 0, label: '今天' },
    { pattern: /昨天|昨日/u, offset: -1, label: '昨天' },
    { pattern: /明天|明日/u, offset: 1, label: '明天' },
    { pattern: /大后天|大後天/u, offset: 3, label: '大后天' },
    { pattern: /后天|後天/u, offset: 2, label: '后天' },
  ];
  for (const item of relative) {
    if (item.pattern.test(text)) {
      const serviceDate = addOperatingDays(today, item.offset);
      return { serviceDate, explicit: true, label: `${item.label}（${serviceDate}）` };
    }
  }

  const weekday = /(下?)(?:周|週|星期)([日天一二三四五六])/u.exec(text);
  if (weekday?.[2]) {
    const target = weekdayMap[weekday[2]];
    if (target !== undefined) {
      const current = getOperatingWeekday(today);
      const isNextWeek = weekday[1] === '下';
      const daysUntilTarget = (target - current + 7) % 7;
      // 北京时间以周一为一周起点。“下周三”= 下一自然周的周三；
      // 周三说“下周三”是 7 天后，周四说“下周三”是 6 天后。
      const daysUntilNextMonday = (8 - current) % 7 || 7;
      const mondayBasedTarget = target === 0 ? 7 : target;
      const offset = isNextWeek ? daysUntilNextMonday + mondayBasedTarget - 1 : daysUntilTarget;
      const serviceDate = addOperatingDays(today, offset);
      return {
        serviceDate,
        explicit: true,
        label: `${isNextWeek ? '下周' : ''}周${weekday[2]}（${serviceDate}）`,
      };
    }
  }

  return { explicit: false, label: '未指定日期' };
}

/** 工具入参既可能是自然语言，也可能是模型已经归一化的 YYYY-MM-DD。 */
export function normalizeToolServiceDate(value: unknown, now = new Date()): string | undefined {
  if (typeof value !== 'string' || !value.trim()) {
    return undefined;
  }
  const parsed = parseServiceDate(value, now);
  return parsed.serviceDate ?? (isValidOperatingDate(value.trim()) ? value.trim() : undefined);
}
