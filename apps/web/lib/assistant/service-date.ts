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

/** 明确说了日期但解析失败时的统一返回；不能静默回退到今天。 */
const unspecifiedDate: ParsedServiceDate = { explicit: false, label: '未指定日期' };

/**
 * 解析北京时间的运营日。支持今天/明天/后天/周X/上周X/下周X/下个星期X/YYYY-MM-DD/M月D日。
 * baseDate（now）只用于测试跨日边界；生产调用不要传服务器本地日期。
 */
export function parseServiceDate(query: string, now: Date = new Date()): ParsedServiceDate {
  const text = query.replace(/[\s\u3000]+/g, '');
  const today = toShanghaiDateString(now);

  if (!text) {
    return unspecifiedDate;
  }

  const explicitIso = /(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/u.exec(text);
  if (explicitIso) {
    const date = `${explicitIso[1]}-${explicitIso[2].padStart(2, '0')}-${explicitIso[3].padStart(2, '0')}`;
    // 明确写了年月日却不存在时（2026-02-30），不能悄悄换成今天。
    return isValidOperatingDate(date)
      ? { serviceDate: date, explicit: true, label: date }
      : unspecifiedDate;
  }

  // 只写“M月D日”时取最近一次出现（今年已过就取明年），解析不出来就返回未指定。
  const monthDay = /(?:^|[^\d])(\d{1,2})月(\d{1,2})(?:日|号)/u.exec(text);
  if (monthDay) {
    const month = Number(monthDay[1]);
    const day = Number(monthDay[2]);
    const currentYear = getShanghaiYear(today);
    const candidates = [currentYear, currentYear + 1]
      .map((year) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`)
      .filter((date) => isValidOperatingDate(date));
    if (candidates.length === 0) {
      return unspecifiedDate;
    }
    const serviceDate = candidates.find((date) => date >= today) ?? candidates[0];
    return {
      serviceDate,
      explicit: true,
      label: `${month}月${day}日（${serviceDate}）`,
    };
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

  const weekday = /(上上|上|下下|下|本|这)?个?(?:周|週|星期|礼拜)([日天一二三四五六])/u.exec(text);
  if (weekday?.[2]) {
    const target = weekdayMap[weekday[2]];
    if (target !== undefined) {
      const current = getOperatingWeekday(today);
      // 北京时间以周一为一周起点。周一=0…周日=6 的“距本周一”偏移用于整周平移。
      const daysSinceMonday = (current + 6) % 7;
      const daysUntilTarget = (target - current + 7) % 7;
      const mondayBasedTarget = target === 0 ? 7 : target;
      const prefix = weekday[1] ?? '';
      let offset = daysUntilTarget;
      let weekLabel = '';
      switch (prefix) {
        case '上上':
          offset = -daysSinceMonday - 14 + (mondayBasedTarget - 1);
          weekLabel = '上上周';
          break;
        case '上':
          offset = -daysSinceMonday - 7 + (mondayBasedTarget - 1);
          weekLabel = '上周';
          break;
        case '下下':
          offset = 7 - daysSinceMonday + 7 + (mondayBasedTarget - 1);
          weekLabel = '下下周';
          break;
        case '下':
          offset = 7 - daysSinceMonday + (mondayBasedTarget - 1);
          weekLabel = '下周';
          break;
        case '本':
        case '这':
          weekLabel = '本';
          break;
        default:
          break;
      }
      const serviceDate = addOperatingDays(today, offset);
      return {
        serviceDate,
        explicit: true,
        label: `${weekLabel}周${weekday[2]}（${serviceDate}）`,
      };
    }
  }

  return unspecifiedDate;
}

function getShanghaiYear(date: string): number {
  return Number(date.slice(0, 4));
}

/** 工具入参既可能是自然语言，也可能是模型已经归一化的 YYYY-MM-DD。 */
export function normalizeToolServiceDate(value: unknown, now = new Date()): string | undefined {
  if (typeof value !== 'string' || !value.trim()) {
    return undefined;
  }
  const parsed = parseServiceDate(value, now);
  return parsed.serviceDate ?? (isValidOperatingDate(value.trim()) ? value.trim() : undefined);
}
