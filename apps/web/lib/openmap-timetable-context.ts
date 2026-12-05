/**
 * Safe TypeScript port of CGoDayType.resolve / CGoTimetable.getSeason.
 * Rule and fallback data are audited against the revision in the pinned snapshot.
 * Runtime sources supply literals only: imported JavaScript is never executed.
 */
import { parseJsAssignmentLiteral } from './js-literal';
import pinnedRules from './openmap-timetable-rules.snapshot.json';

export const OPENMAP_TIMETABLE_RULE_REVISION = pinnedRules.ruleRevision;
export const OPENMAP_TIMETABLE_TIME_ZONE = 'Asia/Shanghai' as const;

export type OpenMapTimetableDayType = 'workday' | 'restday';
export type OpenMapTimetableSeason = 'summer' | 'winter';
export type OpenMapTimetableDayTypeSource = 'city-calendar' | 'national-calendar' | 'weekday';

export interface OpenMapTimetableContext {
  cityId: string;
  date: string;
  timeZone: typeof OPENMAP_TIMETABLE_TIME_ZONE;
  dayType: OpenMapTimetableDayType;
  dayTypeSource: OpenMapTimetableDayTypeSource;
  season?: OpenMapTimetableSeason;
  source: 'CGo OpenMap';
  /** Revision of this rule port and of any pinned fallback, not of fetched source text. */
  ruleRevision: string;
  calendarSource: string;
  nationalCalendarSource: string;
  cityCalendarSource?: string;
  seasonSource?: string;
}

export interface OpenMapTimetableContextOptions {
  cityId: string;
  now?: Date | string | number;
  rendererSource?: string | null;
  serviceSource?: string | null;
  timetableSource?: string | null;
}

export interface OpenMapTimetableTimes {
  first?: string;
  last?: string;
  firstWorkday?: string;
  firstRestday?: string;
  lastWorkday?: string;
  lastRestday?: string;
  firstSummer?: string;
  firstWinter?: string;
  lastSummer?: string;
  lastWinter?: string;
}

type DateList = string[] | Record<string, string[]>;
interface Calendar {
  holidayDates?: DateList;
  workdayDates?: DateList;
}
interface SeasonConfig {
  summerFrom: number;
  summerTo: number;
}
interface SourceData<T> {
  value: T;
  source: string;
}

const shanghaiDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: OPENMAP_TIMETABLE_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
});

/** City overrides > national overrides > weekday, exactly as CGoDayType.resolve. */
export function resolveOpenMapTimetableContext(
  options: OpenMapTimetableContextOptions,
): OpenMapTimetableContext {
  const cityId = options.cityId.trim().toLowerCase();
  const now = options.now ?? new Date();
  const instant = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(instant.getTime())) throw new RangeError('Invalid OpenMap timetable date');
  const parts = Object.fromEntries(
    shanghaiDateFormatter.formatToParts(instant).map((part) => [part.type, part.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const nationalCalendar = loadRule(
    options.rendererSource,
    pinnedRules.nationalCalendar.path,
    pinnedRules.nationalCalendar.variable,
    pinnedRules.nationalCalendar,
    parseCalendar,
  );
  const cityCalendar =
    cityId === 'dalian'
      ? loadRule(
          options.timetableSource,
          pinnedRules.cityCalendars.dalian.path,
          pinnedRules.cityCalendars.dalian.variable,
          pinnedRules.cityCalendars.dalian,
          parseCalendar,
        )
      : undefined;
  const cityDayType = classifyDate(cityCalendar?.value, date, parts.year!);
  const nationalDayType = classifyDate(nationalCalendar.value, date, parts.year!);
  const dayType =
    cityDayType ??
    nationalDayType ??
    (parts.weekday === 'Sat' || parts.weekday === 'Sun' ? 'restday' : 'workday');
  const dayTypeSource = cityDayType
    ? 'city-calendar'
    : nationalDayType
      ? 'national-calendar'
      : 'weekday';
  const seasonConfig = loadSeasonConfig(cityId, options.serviceSource);
  const month = Number(parts.month);
  const season = seasonConfig
    ? isSummerMonth(month, seasonConfig.value)
      ? 'summer'
      : 'winter'
    : undefined;
  return {
    cityId,
    date,
    timeZone: OPENMAP_TIMETABLE_TIME_ZONE,
    dayType,
    dayTypeSource,
    ...(season ? { season } : {}),
    source: 'CGo OpenMap',
    ruleRevision: OPENMAP_TIMETABLE_RULE_REVISION,
    calendarSource: cityDayType
      ? cityCalendar!.source
      : nationalDayType
        ? nationalCalendar.source
        : 'weekday',
    nationalCalendarSource: nationalCalendar.source,
    ...(cityCalendar ? { cityCalendarSource: cityCalendar.source } : {}),
    ...(seasonConfig ? { seasonSource: seasonConfig.source } : {}),
  };
}

/**
 * Select current values without discarding any variants or mutating the source.
 * Existing bot priority: day-type overrides first, then seasonal overrides.
 */
export function selectOpenMapTimetableTimes<T extends OpenMapTimetableTimes>(
  entry: T,
  context: Pick<OpenMapTimetableContext, 'dayType' | 'season'>,
): T {
  const selected = { ...entry };
  for (const field of ['first', 'last'] as const) {
    const dayKey = `${field}${context.dayType === 'restday' ? 'Restday' : 'Workday'}` as const;
    const dayValue = entry[dayKey];
    if (typeof dayValue === 'string' && dayValue.trim()) selected[field] = dayValue;
    if (context.season) {
      const seasonKey = `${field}${context.season === 'summer' ? 'Summer' : 'Winter'}` as const;
      const seasonValue = entry[seasonKey];
      if (typeof seasonValue === 'string' && seasonValue.trim()) selected[field] = seasonValue;
    }
  }
  return selected;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Missing, malformed or executable assignments all use the audited fallback. */
function loadRule<T>(
  source: string | null | undefined,
  path: string,
  variable: string,
  fallback: T,
  parse: (value: unknown) => T | undefined,
): SourceData<T> {
  if (source) {
    try {
      const value = parse(parseJsAssignmentLiteral(source, variable));
      if (value !== undefined) return { value, source: `runtime:${path}#${variable}` };
    } catch {
      // parseJsAssignmentLiteral only parses literals; never execute fallback JS.
    }
  }
  return {
    value: fallback,
    source: `pinned:${OPENMAP_TIMETABLE_RULE_REVISION}:${path}#${variable}`,
  };
}

function parseCalendar(value: unknown): Calendar | undefined {
  if (!isRecord(value)) return undefined;
  const calendar: Calendar = {};
  for (const field of ['holidayDates', 'workdayDates'] as const) {
    const dates = value[field];
    if (dates === undefined) continue;
    if (Array.isArray(dates)) {
      if (!dates.every(isIsoDate)) return undefined;
      calendar[field] = dates;
    } else if (isRecord(dates)) {
      const years: Record<string, string[]> = {};
      for (const [year, list] of Object.entries(dates)) {
        if (!/^\d{4}$/u.test(year) || !Array.isArray(list) || !list.every(isIsoDate))
          return undefined;
        years[year] = list;
      }
      calendar[field] = years;
    } else {
      return undefined;
    }
  }
  return calendar;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function dateList(dates: DateList | undefined, year: string): string[] {
  return Array.isArray(dates) ? dates : (dates?.[year] ?? []);
}

function classifyDate(
  calendar: Calendar | undefined,
  iso: string,
  year: string,
): OpenMapTimetableDayType | undefined {
  if (dateList(calendar?.workdayDates, year).includes(iso)) return 'workday';
  if (dateList(calendar?.holidayDates, year).includes(iso)) return 'restday';
  return undefined;
}

function loadSeasonConfig(
  cityId: string,
  serviceSource: string | null | undefined,
): SourceData<SeasonConfig> | undefined {
  const config =
    cityId === 'changchun'
      ? pinnedRules.seasonConfigs.changchun
      : cityId === 'shenyang'
        ? pinnedRules.seasonConfigs.shenyang
        : undefined;
  if (!config) return undefined;
  return loadRule(serviceSource, config.path, config.variable, config, parseSeasonConfig);
}

function parseSeasonConfig(value: unknown): SeasonConfig | undefined {
  if (!isRecord(value)) return undefined;
  // CGo getSeason defaults absent/zero bounds to 1 and 12 respectively.
  const summerFrom = Number(value.summerFrom) || 1;
  const summerTo = Number(value.summerTo) || 12;
  if (
    ![summerFrom, summerTo].every((month) => Number.isInteger(month) && month >= 1 && month <= 12)
  ) {
    return undefined;
  }
  return { summerFrom, summerTo };
}

function isSummerMonth(month: number, config: SeasonConfig): boolean {
  return config.summerFrom <= config.summerTo
    ? month >= config.summerFrom && month <= config.summerTo
    : month >= config.summerFrom || month <= config.summerTo;
}
