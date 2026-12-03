import type { AssistantPreviousReference } from './conversation';
import { parseServiceDate, type ParsedServiceDate } from './service-date';

export type AssistantScheduleDomain = 'travel' | 'transit';

export interface ScheduleIntent {
  domain: AssistantScheduleDomain;
  confidence: 'high' | 'medium';
  date: ParsedServiceDate;
  serviceDate?: string;
  origin?: string;
  destination?: string;
  line?: string;
  tripCode?: string;
  serviceKind?: 'coach' | 'ferry' | 'flight' | 'railway' | 'custom';
  timeScope?: 'all' | 'upcoming' | 'past';
  preferredTool: 'query_travel_schedules' | 'line_timetable';
  /** 可直接传给现有工具 schema 的参数；不包含整句自然语言。 */
  toolInput: Record<string, unknown>;
}

export interface DetectScheduleIntentOptions {
  now?: Date;
  previousReferences?: AssistantPreviousReference[];
}

const travelWordPattern =
  /船班|轮渡|渡轮|航班|飞机|客运|大巴|长途汽车|汽车票|船票|机票|码头|机场|船/u;
const genericTravelPattern = /班次|客车|发车|出发|到达|时刻表/u;
const cityLinePattern = /(?:[A-Za-z]?\d{1,4}|[一二三四五六七八九十百两]+)\s*(?:路|号线|线)/u;
const timetableWordPattern = /首班|末班|发车|时刻|几点|多久一班/u;
const scheduleFollowUpPattern =
  /班次|船|航班|客运|大巴|票|首班|末班|时刻|几点|发车|明天|今天|后天|昨天|周[日天一二三四五六]|还有|下一班|呢$/u;
const realRailwayPattern = /高铁|动车|火车|12306|铁路|车次号|[GDCZK]\d{1,4}/iu;

/**
 * 轻量、确定性的班次槽位解析。
 * 市内公交线路的“3 路末班”归入 line_timetable；只有客运/船班/航班或明确 OD 班次
 * 才归 query_travel_schedules，避免把公交问题错误送进跨城客运数据源。
 */
export function detectScheduleIntent(
  rawQuery: string,
  options: DetectScheduleIntentOptions = {},
): ScheduleIntent | undefined {
  const query = rawQuery.trim();
  const canUsePreviousSchedule = scheduleFollowUpPattern.test(query);
  const previousText = canUsePreviousSchedule
    ? (options.previousReferences ?? [])
        .filter((reference) => reference.source === '班次' || reference.source === '时刻')
        .map((reference) => `${reference.title} ${reference.snippet ?? ''}`)
        .join(' ')
    : '';
  const date = parseServiceDate(query, options.now);
  const explicitTravel = travelWordPattern.test(query) || travelWordPattern.test(previousText);
  const hasCityLine = cityLinePattern.test(query) || cityLinePattern.test(previousText);
  const wantsTimetable =
    timetableWordPattern.test(query) || timetableWordPattern.test(previousText);

  if (hasCityLine && !explicitTravel && (wantsTimetable || /班次|时刻表/u.test(query))) {
    const line = extractLineName(query) ?? extractLineName(previousText);
    if (!line) {
      return undefined;
    }
    return {
      domain: 'transit',
      confidence: 'high',
      date,
      serviceDate: date.serviceDate,
      line,
      preferredTool: 'line_timetable',
      toolInput: {
        line,
        ...(date.serviceDate ? { serviceDate: date.serviceDate } : {}),
      },
    };
  }

  if (realRailwayPattern.test(query) && !/(?:船|轮渡|航班|客运|大巴)/u.test(query)) {
    return undefined;
  }

  const origin = cleanStationSlot(extractOrigin(query));
  const destination = cleanStationSlot(extractDestination(query));
  const serviceKind = detectServiceKind(query) ?? detectServiceKind(previousText);
  const tripCode = extractTripCode(query);
  const isTravel =
    explicitTravel ||
    serviceKind !== undefined ||
    (genericTravelPattern.test(query) &&
      (Boolean(origin || destination || tripCode) ||
        /有哪些|有没有|查询|查一下|列表|班次|客运|船|航班/u.test(query))) ||
    (Boolean(origin && destination) && genericTravelPattern.test(query));

  if (!isTravel) {
    return undefined;
  }

  const timeScope = detectTimeScope(query);
  const toolInput: Record<string, unknown> = {};
  if (origin) {
    toolInput.origin = origin;
  }
  if (destination) {
    toolInput.destination = destination;
  }
  if (tripCode) {
    toolInput.query = tripCode;
  }
  if (date.serviceDate) {
    toolInput.serviceDate = date.serviceDate;
  }
  if (serviceKind) {
    toolInput.serviceKind = serviceKind;
  }
  if (timeScope && timeScope !== 'all') {
    toolInput.timeScope = timeScope;
  }

  return {
    domain: 'travel',
    confidence: origin || destination || tripCode || serviceKind ? 'high' : 'medium',
    date,
    serviceDate: date.serviceDate,
    origin,
    destination,
    tripCode,
    serviceKind,
    timeScope,
    preferredTool: 'query_travel_schedules',
    toolInput,
  };
}

function detectServiceKind(query: string): ScheduleIntent['serviceKind'] {
  // 先看交通工具/班次类型，再看码头、机场这类地点；否则“去机场的大巴”会误判为航班。
  if (/客运|大巴|长途汽车|汽车票|客车/u.test(query)) {
    return 'coach';
  }
  if (/船班|船票|轮渡|渡轮|轮船/u.test(query)) {
    return 'ferry';
  }
  if (/航班|机票|飞机/u.test(query)) {
    return 'flight';
  }
  if (/码头/u.test(query)) {
    return 'ferry';
  }
  if (/机场/u.test(query)) {
    return 'flight';
  }
  return undefined;
}

function extractLineName(query: string): string | undefined {
  const match = query.match(/(?:[A-Za-z]?\d{1,4}|[一二三四五六七八九十百两]+)\s*(?:路|号线|线)/u);
  return match?.[0]?.replace(/\s+/g, '');
}

function extractOrigin(query: string): string | undefined {
  const match = query.match(
    /(?:从|由)\s*([^，。！？?\s]{2,20}?)\s*(?:出发)?\s*(?:到|去|往|前往|去往)\s*/u,
  );
  return match?.[1];
}

function extractDestination(query: string): string | undefined {
  const fromTo = query.match(
    /(?:从|由)?\s*[^，。！？?\s]{2,20}?\s*(?:到|去|往|前往|去往)\s*([^，。！？?\s]{2,24})/u,
  );
  if (!fromTo?.[1]) {
    return undefined;
  }
  return fromTo[1]
    .replace(
      /(?:有哪些|有什么|有没有|查询|查一下|帮我看看|请问|的)?(?:船班|航班|班次|客车|客运|大巴|时刻表|发车时间|票|吗|呢|吧|啊|呀|$).*/u,
      '',
    )
    .trim();
}

function cleanStationSlot(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const cleaned = value
    .replace(/^(?:请问|帮我|我想|想问|查一下|查询|明天|今天|后天|明日|今日)+/u, '')
    .replace(/(?:出发|乘车|坐车)$/u, '')
    .trim();
  return cleaned.length >= 2 ? cleaned.slice(0, 40) : undefined;
}

function extractTripCode(query: string): string | undefined {
  if (!/(?:班次号|班次|车次)/u.test(query)) {
    return undefined;
  }
  return query.match(/\b[A-Z]{0,3}\d{2,6}\b/iu)?.[0]?.toUpperCase();
}

function detectTimeScope(query: string): ScheduleIntent['timeScope'] {
  if (/已经|已出发|发车了|过去|之前的|昨晚|昨天/u.test(query)) {
    return 'past';
  }
  if (/还有|接下来|以后| upcoming|最近几班|下一班|未来/u.test(query)) {
    return 'upcoming';
  }
  return 'all';
}
