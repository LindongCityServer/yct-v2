import type { AssistantPreviousReference } from './conversation';
import { normalizeLineName } from './entity-normalize';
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
  /**
   * 关键槽位是否已经足够确定：为 true 时 route 才允许跳过模型直接强制调用 preferredTool。
   * 只识别出“船票/机场”等泛词、没有起终点/班次号/线路时不能强制查询。
   */
  actionable: boolean;
  /** 可直接传给现有工具 schema 的参数；不包含整句自然语言。 */
  toolInput: Record<string, unknown>;
}

export interface DetectScheduleIntentOptions {
  now?: Date;
  previousReferences?: AssistantPreviousReference[];
}

/**
 * 班次/客运类名词。只收“班次语义”的词：单字“船”、“机场”、“码头”单独出现时
 * 多是地点或路线问题（“去机场怎么走”“机场附近有什么”），必须交给意图层与
 * 槽位解析（见 actionable）判断，不能直接当成班次查询强制调用工具。
 */
const travelWordPattern = /船班|轮渡|渡轮|航班|飞机票|客运|大巴|长途汽车|汽车票|船票|机票|班车/u;
const genericTravelPattern = /班次|客车|发车|出发|到达|时刻表/u;
const cityLinePattern = /(?:[A-Za-z]?\d{1,4}|[一二三四五六七八九十百两]+)\s*(?:路|号线|线)/u;
const timetableWordPattern = /首班|末班|发车|时刻|几点|多久一班/u;
const scheduleFollowUpPattern =
  /班次|船|航班|客运|大巴|票|首班|末班|时刻|几点|发车|明天|今天|后天|昨天|周[日天一二三四五六]|还有|下一班|呢$/u;
const realRailwayPattern = /高铁|动车|火车|12306|铁路|车次号|[GDCZK]\d{1,4}/iu;
const travelServiceNounSource =
  '船班|航班|班次|客车|客运|大巴|长途汽车|轮渡|渡轮|船票|机票|飞机|船';
/** 槽位清洗后仍是日期/纯数字时不是站名，不能当起终点（“11月5日有哪些班次”）。 */
const dateLikeSlotPattern =
  /^(?:20\d{2}年)?\d{1,2}月\d{1,2}(?:日|号)?$|^20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}$/u;
/** 路线类问法只有在明确问班次/时刻时才允许被强制成班次查询。 */
const timetableQueryPattern =
  /班次|首班|末班|发车|时刻|几点|几班|下一班|有哪些|有没有|查询|查一下|船班|轮渡|渡轮|航班|大巴|客运|长途汽车|车次|船票|机票/u;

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
      actionable: true,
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
  const hasSlot = Boolean(origin || destination || tripCode);
  const isTravel =
    explicitTravel ||
    (serviceKind !== undefined && hasSlot) ||
    (genericTravelPattern.test(query) &&
      (hasSlot || /有哪些|有没有|查询|查一下|列表|班次|客运|船|航班/u.test(query))) ||
    (Boolean(origin && destination) && genericTravelPattern.test(query));

  if (!isTravel) {
    return undefined;
  }

  const actionable = Boolean(origin || destination || tripCode);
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
    confidence: actionable ? 'high' : 'medium',
    date,
    serviceDate: date.serviceDate,
    origin,
    destination: origin && destination === origin ? undefined : destination,
    tripCode,
    serviceKind,
    timeScope,
    preferredTool: 'query_travel_schedules',
    actionable,
    toolInput,
  };
}

/**
 * route 是否应该跳过模型、直接强制调用班次工具。
 *
 * 只改强制调用的入口判断：intent/route 层的结果与槽位确定度共同决定，
 * 周边、路线、站内帮助、反馈、寒暄、身份等问法即使夹带“机场/船票”也不强制。
 */
export function shouldForceScheduleTool(input: {
  scheduleIntent: ScheduleIntent | undefined;
  intent: { intent: string; reasonCode: string } | undefined;
  query: string;
}): boolean {
  const { scheduleIntent, intent, query } = input;
  if (!scheduleIntent?.actionable) {
    return false;
  }
  // 没有意图结果时只按槽位判断；route 正常流程一定会有意图结果。
  if (!intent) {
    return true;
  }
  if (
    [
      'nearby',
      'site_help',
      'feedback',
      'smalltalk',
      'identity',
      'self_location',
      'server_status',
      'account_data',
    ].includes(intent.intent)
  ) {
    return false;
  }
  if (
    intent.reasonCode === 'public_info.place_nearby' ||
    intent.reasonCode === 'public_info.page_anchor'
  ) {
    return false;
  }
  if (intent.intent === 'route') {
    // 路线类问题默认交给路线/换乘工具；“有哪些班次/首末班”这类才是班次查询。
    return timetableQueryPattern.test(query);
  }
  return true;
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

/** 线路名先归一成阿拉伯数字（三号线→3号线、十二路→12路），工具与数据源都按归一值匹配。 */
function extractLineName(query: string): string | undefined {
  const match = query.match(/(?:[A-Za-z]?\d{1,4}|[一二三四五六七八九十百两]+)\s*(?:路|号线|线)/u);
  const raw = match?.[0]?.replace(/\s+/g, '');
  return raw ? normalizeLineName(raw) : undefined;
}

function extractOrigin(query: string): string | undefined {
  const fromTo = query.match(
    /(?:从|由)\s*([^，。！？?\s]{2,20}?)\s*(?:出发)?\s*(?:到|去|往|前往|去往)\s*/u,
  );
  if (fromTo?.[1]) {
    return fromTo[1];
  }
  // “从临东港出发的船班”“由临东站发车的班次”
  return query.match(/(?:从|由)\s*([^，。！？?\s]{2,20}?)\s*(?:出发|发车|始发)/u)?.[1];
}

function extractDestination(query: string): string | undefined {
  // 1）最明确的“从 A 到/去 B”。
  const fromTo = query.match(
    /(?:从|由)?\s*[^，。！？?\s]{2,20}?\s*(?:到|去|往|前往|去往)\s*([^，。！？?\s]{2,24})/u,
  );
  const fromToValue = cleanDestinationText(fromTo?.[1]);
  if (fromToValue) {
    return fromToValue;
  }

  // 2）“去/到/往 + 目的地 + 的/有 + 船班类名词”：去临东港的船班、到临东港的船班。
  const directional = query.match(
    new RegExp(
      `(?:去|到|往|前往|去往)\\s*([^，。！？?\\s]{2,20}?)(?:的|有|还有|有没有)?(?:${travelServiceNounSource})`,
      'u',
    ),
  );
  const directionalValue = cleanDestinationText(directional?.[1]);
  if (directionalValue) {
    return directionalValue;
  }

  // 3）“目的地 + 的 + 船班类名词”：临东港的船班；前置“从/由”的从句是起点，不是终点。
  const possessive = query.match(
    new RegExp(`([^，。！？?\\s]{2,24})的(?:${travelServiceNounSource})`, 'u'),
  );
  if (possessive?.[1] && !/^(?:从|由)/u.test(possessive[1])) {
    const value = cleanDestinationText(possessive[1]);
    if (value) {
      return value;
    }
  }

  // 4）“目的地 + 有哪些/有没有 + 船班类名词”：明天临东港有哪些船班。
  const listing = query.match(
    new RegExp(
      `([^，。！？?\\s]{2,24}?)(?:有哪些|有没有|有什么|有几班)(?:${travelServiceNounSource})`,
      'u',
    ),
  );
  if (listing?.[1] && !/^(?:从|由)/u.test(listing[1])) {
    return cleanDestinationText(listing[1]);
  }

  return undefined;
}

/** 去掉目的地后面的班次名词、疑问词与“怎么走”等路线尾词。 */
function cleanDestinationText(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const stripped = value.replace(
    /(?:有哪些|有什么|有没有|查询|查一下|帮我看看|请问|的)?(?:船班|航班|班次|客车|客运|大巴|长途汽车|时刻表|发车时间|船票|机票|轮渡|渡轮|飞机|船|票|怎么走|怎么去|怎么坐|如何走|如何坐|怎么换乘|吗|呢|吧|啊|呀|$).*/u,
    '',
  );
  return cleanStationSlot(stripped);
}

function cleanStationSlot(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const cleaned = value
    // 中文之间的空格是输入法/排版噪声，英文之间的空格保留。
    .replace(/(?<=[\u4e00-\u9fff])[\s\u3000]+|[\s\u3000]+(?=[\u4e00-\u9fff])/gu, '')
    .replace(
      /^(?:请问|帮我|我想|想问|查一下|查询|麻烦|请|明天|今天|后天|大后天|明日|今日|本日|昨天|昨日)+/u,
      '',
    )
    .replace(/^(?:从|由|去|到|往|前往|去往|乘坐|坐车|坐|乘)+/u, '')
    .replace(/(?:出发|发车|乘车|坐车|始发|有|还有|是否有)$/u, '')
    .trim();
  if (cleaned.length < 2 || dateLikeSlotPattern.test(cleaned)) {
    return undefined;
  }
  return cleaned.slice(0, 40);
}

function extractTripCode(query: string): string | undefined {
  if (!/(?:班次|车次)/u.test(query)) {
    return undefined;
  }
  // 字母+数字车次（G123/K881）按车次号取；纯数字必须紧跟在“班次号/车次号”之后。
  // 旧规则的 `[A-Z]{0,3}\d{2,6}` 会把“2026年11月5日”里的 2026、11 当班次号，
  // 再传给 searchText 过滤成空结果。
  const letterCode = query.match(/(?:^|[^A-Za-z0-9])([A-Za-z]{1,3}\d{1,6})(?![A-Za-z0-9])/u)?.[1];
  if (letterCode) {
    return letterCode.toUpperCase();
  }
  return query.match(
    /(?:班次号|车次号)\s*(?:为|是|[:：])?\s*(\d{1,6})(?![A-Za-z0-9年月日点时分])/u,
  )?.[1];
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
