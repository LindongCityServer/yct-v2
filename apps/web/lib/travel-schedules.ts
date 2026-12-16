import type {
  ApiItemResponse,
  HolidayCalendarYearSnapshot,
  HolidayCalendarYearState,
  TicketableServiceKind,
  TransitServiceNotice,
  TransitScreenGate,
  TransitScreenSnapshot,
  TransitScreenTrip,
  TravelScheduleQuery,
  TravelScheduleQueryResult,
  TravelScheduleRevision,
  TravelScheduleServiceSummary,
  TravelScheduleServiceProfile,
  TravelScheduleTimeScope,
  TravelTripInstance,
} from '@yct/contracts';
import { normalizeLegacyCoachStationName } from '@yct/legacy-import';
import { createApiMeta } from './api-meta';
import { fetchTextWithRetry } from './outbound-fetch';
import { readRuntimeConfig } from './runtime-config';
import { readTransitScreenSnapshot } from './transit-screen';
import { readTransitServiceNotices } from './transit-service-notices';
import { attachTicketingAvailability } from './travel-ticketing';
import { readPublishedTravelScheduleEntitySnapshot } from './published-travel-schedule-read-model';
import { readTravelServiceProfiles } from './travel-service-profile-store';
import { createTimedCache } from './server-cache';
import { readTravelJourneyTransferOptions } from './travel-journey-transfers';
import {
  createHolidayLookup,
  getOperatingWeekdayKey,
  getShanghaiYear,
  resolveTripOperatingDay,
  toShanghaiDateString,
  type OperatingHolidayLookup,
} from './operating-calendar';
import { buildHolidayCalendarStates, readHolidayCalendarYears } from './holiday-calendar-store';
import { ensureHolidayCalendarFreshness, shouldPreloadNextYear } from './holiday-calendar-fetcher';
import { getBeijingClockMinutes } from './transit-realtime';

const targetFlightAirport = '临东金桦';
const targetFlightOperator = '临东航空';
const flightFetchMaxAttempts = 3;
/** 单次读取航班源的超时时间。 */
const flightFetchAttemptTimeoutMs = 5_000;
/** 整轮航班源读取（含重试与退避）的总时限。 */
const flightFetchTotalBudgetMs = 12_000;
const travelScheduleQueryCache = createTimedCache<ApiItemResponse<TravelScheduleQueryResult>>(
  30 * 1000,
);
const flightSourceCache = createTimedCache<
  { ok: true; text: string } | { ok: false; message: string }
>(60 * 1000);

interface TravelScheduleSourceResult {
  meta: ReturnType<typeof createApiMeta>;
  trips: TravelTripInstance[];
  sourceFiles: string[];
}

interface FlightSegment {
  airportName: string;
  action: 'departure' | 'stopover' | 'arrival';
  time: string;
  dayOffset: number;
  position?: string;
}

type TravelScheduleReadSource = 'published_or_live' | 'live';

export async function readTravelScheduleQuery(
  query: TravelScheduleQuery = {},
  options: { source?: TravelScheduleReadSource; defaultServiceDate?: string } = {},
): Promise<ApiItemResponse<TravelScheduleQueryResult>> {
  const config = readRuntimeConfig();
  const source = options.source ?? 'published_or_live';
  // 只有问一问等自然语言入口传 defaultServiceDate；票务/订单缺省查询保持历史行为，
  // 避免用“今天”过滤掉调用方稍后按 tripInstanceId 查找的其他日期班次。
  const defaultServiceDate = normalizeServiceDate(options.defaultServiceDate);
  const effectiveQuery =
    !query.serviceDate && defaultServiceDate
      ? { ...query, serviceDate: defaultServiceDate }
      : query;
  const publishedRevision =
    source === 'published_or_live' ? await readPublishedTravelScheduleEntitySnapshot() : undefined;
  return travelScheduleQueryCache.read(
    buildTravelScheduleQueryCacheKey(effectiveQuery, config, {
      publishedRevision,
      source,
    }),
    () =>
      publishedRevision
        ? readPublishedTravelScheduleQueryUncached(effectiveQuery, publishedRevision)
        : readLiveTravelScheduleQueryUncached(effectiveQuery),
  );
}

export function clearTravelScheduleQueryCache(): void {
  travelScheduleQueryCache.clear();
}

async function readLiveTravelScheduleQueryUncached(
  query: TravelScheduleQuery = {},
): Promise<ApiItemResponse<TravelScheduleQueryResult>> {
  const [profiles, screen, serviceNotices] = await Promise.all([
    readTravelServiceProfiles(),
    readTransitScreenSnapshot(),
    readTransitServiceNotices(),
  ]);
  const flight = await readFlightTrips(profiles);
  const coachTrips =
    screen.item && screen.meta.sourceStatus === 'ready'
      ? buildCoachTripInstances(screen.item, profiles)
      : [];
  const enabledKinds = new Set(
    profiles.filter((profile) => profile.enabled).map((profile) => profile.kind),
  );
  const trips = [...coachTrips, ...flight.trips].filter((trip) =>
    enabledKinds.has(trip.serviceKind),
  );
  const transferOptions = await readTravelJourneyTransferOptions(
    trips.flatMap((trip) => trip.stationNames),
  );
  const serviceDate = normalizeServiceDate(query.serviceDate);
  const calendarContext = await readHolidayCalendarContext(serviceDate);
  const filteredTrips = await attachTicketingAvailability(
    filterTrips(trips, { ...query, serviceDate }, calendarContext.lookup),
  );
  const sourceMessages = [
    screen.meta.message,
    flight.meta.message,
    serviceNotices.meta.message,
  ].filter(Boolean);
  const sourceFiles = buildScheduleSourceFiles({
    coachSnapshot: screen.item,
    flight,
    serviceNotices: serviceNotices.items,
  });

  if (trips.length === 0) {
    return {
      meta:
        screen.meta.sourceStatus !== 'not_configured'
          ? screen.meta
          : flight.meta.sourceStatus !== 'not_configured'
            ? flight.meta
            : createApiMeta('not_configured', sourceMessages.join('；') || '班次数据源尚未配置。'),
      item: {
        services: buildServiceSummaries({
          coachSnapshot: screen.item,
          coachTrips,
          coachStatus: screen.meta.sourceStatus,
          coachMessage: screen.meta.message,
          flight,
          profiles,
        }),
        trips: [],
        serviceNotices: serviceNotices.items,
        stationOptions: [],
        transferOptions: [],
        sourceFiles,
        serviceDate,
        holidayCalendars: calendarContext.snapshots,
        holidayCalendarStates: calendarContext.states,
      },
    };
  }

  return {
    meta: createApiMeta('ready', sourceMessages.join('；') || undefined),
    item: {
      services: buildServiceSummaries({
        coachSnapshot: screen.item,
        coachTrips,
        coachStatus: screen.meta.sourceStatus,
        coachMessage: screen.meta.message,
        flight,
        profiles,
      }),
      trips: filteredTrips,
      serviceNotices: serviceNotices.items,
      stationOptions: uniqueSorted(trips.flatMap((trip) => trip.stationNames)),
      transferOptions,
      sourceFiles,
      serviceDate,
      notice: screen.item?.notice,
      holidayCalendars: calendarContext.snapshots,
      holidayCalendarStates: calendarContext.states,
    },
  };
}

async function readPublishedTravelScheduleQueryUncached(
  query: TravelScheduleQuery,
  revision: TravelScheduleRevision,
): Promise<ApiItemResponse<TravelScheduleQueryResult>> {
  const serviceDate = normalizeServiceDate(query.serviceDate);
  const calendarContext = await readHolidayCalendarContext(serviceDate);
  const filteredTrips = await attachTicketingAvailability(
    filterTrips(revision.trips, { ...query, serviceDate }, calendarContext.lookup),
  );
  const transferOptions = await readTravelJourneyTransferOptions(
    revision.trips.flatMap((trip) => trip.stationNames),
  );

  return {
    meta: createApiMeta(
      'ready',
      `使用已发布班次版本 ${revision.revisionId}，发布时间 ${formatPublishedScheduleRevisionTime(
        revision.publishedAt,
      )}。`,
    ),
    item: {
      services: revision.services,
      trips: filteredTrips,
      serviceNotices: revision.serviceNotices,
      stationOptions: revision.stationOptions,
      transferOptions,
      sourceFiles: revision.sourceFiles,
      serviceDate,
      notice: revision.notice,
      holidayCalendars: calendarContext.snapshots,
      holidayCalendarStates: calendarContext.states,
    },
  };
}

interface HolidayCalendarContext {
  snapshots: HolidayCalendarYearSnapshot[];
  states: HolidayCalendarYearState[];
  lookup: OperatingHolidayLookup;
}

/**
 * 读取判定所需的年度快照；缺失只记录状态并异步刷新，绝不阻塞查询。
 * 跨年日期按自身年份读取，不做互相推断。
 */
async function readHolidayCalendarContext(
  serviceDate: string | undefined,
): Promise<HolidayCalendarContext> {
  const currentYear = getShanghaiYear();
  const targetYear = serviceDate ? Number(serviceDate.slice(0, 4)) : currentYear;
  const preloadYear = shouldPreloadNextYear();
  const years = uniqueSorted(
    [targetYear, currentYear, currentYear + 1, preloadYear]
      .filter((year): year is number => Number.isInteger(year))
      .map(String),
  ).map(Number);

  for (const year of years) {
    void ensureHolidayCalendarFreshness(year).catch((error) => {
      console.warn(
        `[holiday-calendar] ${year} 年新鲜度检查失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
  }

  const results = await readHolidayCalendarYears(years);
  const snapshots = results.flatMap((result) =>
    result.status === 'ready' && result.snapshot ? [result.snapshot] : [],
  );

  return {
    snapshots,
    states: buildHolidayCalendarStates(results),
    lookup: createHolidayLookup(snapshots),
  };
}

function buildScheduleSourceFiles(input: {
  coachSnapshot?: TransitScreenSnapshot;
  flight: TravelScheduleSourceResult;
  serviceNotices: TransitServiceNotice[];
}): string[] {
  return uniqueSorted([
    ...(input.coachSnapshot?.sourceFiles ?? []),
    ...input.flight.sourceFiles,
    ...input.serviceNotices.map((notice) => notice.sourcePath).filter(isDefinedString),
  ]);
}

function buildServiceSummaries(input: {
  coachSnapshot?: TransitScreenSnapshot;
  coachTrips: TravelTripInstance[];
  coachStatus: 'ready' | 'not_configured' | 'unavailable';
  coachMessage?: string;
  flight: TravelScheduleSourceResult;
  profiles: TravelScheduleServiceProfile[];
}): TravelScheduleServiceSummary[] {
  const coachStationCount = input.coachSnapshot
    ? new Set(input.coachSnapshot.trips.flatMap((trip) => trip.stationNames)).size
    : 0;
  const flightStationCount = new Set(input.flight.trips.flatMap((trip) => trip.stationNames)).size;

  return [
    buildServiceSummary('coach', input.profiles, {
      serviceId: 'legacy-coach',
      status: input.coachStatus === 'ready' ? 'active' : 'not_connected',
      tripCount: input.coachTrips.length,
      stationCount: coachStationCount,
      message: input.coachStatus === 'ready' ? undefined : input.coachMessage,
    }),
    buildServiceSummary('ferry', input.profiles, {
      serviceId: 'future-ferry',
      status: 'not_connected',
      tripCount: 0,
      stationCount: 0,
      message: '轮渡班次尚未接入统一平台。',
    }),
    buildServiceSummary('flight', input.profiles, {
      serviceId: 'haojin-flight',
      status: input.flight.meta.sourceStatus === 'ready' ? 'active' : 'not_connected',
      tripCount: input.flight.trips.length,
      stationCount: flightStationCount,
      message:
        input.flight.meta.sourceStatus === 'ready'
          ? undefined
          : (input.flight.meta.message ?? '航班班次尚未接入统一平台。'),
    }),
  ]
    .filter((service) => getServiceProfile(service.kind, input.profiles).enabled)
    .sort((left, right) => left.sortOrder - right.sortOrder);
}

function buildServiceSummary(
  kind: TicketableServiceKind,
  profiles: TravelScheduleServiceProfile[],
  input: Omit<TravelScheduleServiceSummary, 'kind' | 'label' | 'color' | 'icon' | 'sortOrder'>,
): TravelScheduleServiceSummary {
  const profile = getServiceProfile(kind, profiles);
  return {
    ...input,
    kind,
    label: profile.label,
    color: profile.color,
    icon: profile.icon,
    sortOrder: profile.sortOrder,
  };
}

function buildCoachTripInstances(
  snapshot: TransitScreenSnapshot,
  profiles: TravelScheduleServiceProfile[],
): TravelTripInstance[] {
  const stationNameById = new Map(
    snapshot.stations.map((station) => [
      station.stationId,
      normalizeLegacyCoachStationName(station.name),
    ]),
  );
  const gatesByLine = groupGatesByLine(snapshot.gates);
  const profile = getServiceProfile('coach', profiles);

  return snapshot.trips.map((trip) => {
    const gateText = formatGates(gatesByLine.get(trip.lineName) ?? [], stationNameById);
    const stationNames = trip.stationNames.map(normalizeLegacyCoachStationName);

    return {
      tripInstanceId: trip.sourceId,
      tripCode: trip.tripId,
      serviceId: 'legacy-coach',
      serviceKind: 'coach',
      serviceLabel: profile.label,
      departureTime: trip.departureTime,
      routeNote: undefined,
      lineName: trip.lineName,
      stationNames,
      originStationName: stationNames[0],
      destinationStationName: stationNames[stationNames.length - 1],
      fareText: trip.fare,
      operator: trip.operator,
      bookingUrl: normalizeBookingUrl(trip.bookingUrl),
      runtimeText: trip.runtimeText,
      gateText,
      availability: trip.bookingUrl ? 'booking_reference' : 'query_only',
      sourcePath: trip.sourcePath,
    };
  });
}

async function readFlightTrips(
  profiles: TravelScheduleServiceProfile[],
): Promise<TravelScheduleSourceResult> {
  const config = readRuntimeConfig();
  try {
    const sourceResult = await flightSourceCache.read(config.flightDataUrl, () =>
      fetchFlightSource(config.flightDataUrl),
    );
    if (!sourceResult.ok) {
      return {
        meta: createApiMeta('unavailable', sourceResult.message),
        trips: [],
        sourceFiles: [config.flightDataUrl],
      };
    }

    const trips = parseFlightScheduleSource(sourceResult.text, config.flightDataUrl, profiles);
    return {
      meta: createApiMeta(
        'ready',
        trips.length > 0
          ? undefined
          : `航班数据已读取，但没有符合 ${targetFlightAirport} 或 ${targetFlightOperator} 范围的航班。`,
      ),
      trips,
      sourceFiles: [config.flightDataUrl],
    };
  } catch (error) {
    return {
      meta: createApiMeta(
        'unavailable',
        error instanceof Error ? error.message : '航班数据源暂不可用。',
      ),
      trips: [],
      sourceFiles: [config.flightDataUrl],
    };
  }
}

function buildTravelScheduleQueryCacheKey(
  query: TravelScheduleQuery,
  config: ReturnType<typeof readRuntimeConfig>,
  input: {
    publishedRevision?: TravelScheduleRevision;
    source: TravelScheduleReadSource;
  },
): string {
  return [
    input.source,
    input.publishedRevision?.revisionId ?? 'live',
    input.publishedRevision?.publishedAt ?? '',
    config.legacyDataSource,
    config.legacyDataDir ?? '',
    config.legacyDataRemoteBaseUrl,
    config.legacyPublicBaseUrl,
    config.legacyDataFetchTimeoutMs,
    config.flightDataUrl,
    config.travelScheduleRevisionStorePath,
    config.travelServiceProfileStorePath,
    config.ticketingCatalogStorePath,
    query.serviceKind ?? 'all',
    query.query ?? '',
    query.stationName ?? '',
    query.originStationName ?? '',
    query.destinationStationName ?? '',
    query.serviceDate ?? '',
    query.timeScope ?? 'all',
  ].join('|');
}

async function fetchFlightSource(
  url: string,
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  // 单次 5 秒超时 + 12 秒总预算：上游故障时快速失败，而不是串行重试三次把页面拖住。
  const result = await fetchTextWithRetry(url, {
    attempts: flightFetchMaxAttempts,
    attemptTimeoutMs: flightFetchAttemptTimeoutMs,
    totalBudgetMs: flightFetchTotalBudgetMs,
  });
  if (result.ok) {
    return { ok: true, text: result.text };
  }

  return {
    ok: false,
    message: `航班数据源读取失败（已尝试 ${result.attempts} 次${
      result.timedOut ? '，含超时' : ''
    }）：${result.message}`,
  };
}

function parseFlightScheduleSource(
  source: string,
  sourcePath: string,
  profiles: TravelScheduleServiceProfile[],
): TravelTripInstance[] {
  return source
    .split(/\r?\n/)
    .map((line) => parseFlightScheduleLine(line, sourcePath, profiles))
    .filter((trip): trip is TravelTripInstance => Boolean(trip))
    .sort(compareTrips);
}

function parseFlightScheduleLine(
  rawLine: string,
  sourcePath: string,
  profiles: TravelScheduleServiceProfile[],
): TravelTripInstance | undefined {
  const line = rawLine.trim();
  if (!line.includes('【') || !line.includes('《航班结束》')) {
    return undefined;
  }

  const match = line.match(
    /【([^】]+)】\s*〈([^〉]*)〉\s*«([^»]*)»\s*〔([^〕]*)〕\s*『([^』]*)』([\s\S]*?)《航班结束》/,
  );
  if (!match) {
    return undefined;
  }

  const [, flightNumber, routeNote, daysText, aircraftModel, operator, body] = match;
  if (!flightNumber || !aircraftModel || !operator || !body) {
    return undefined;
  }

  const segments = parseFlightSegments(body);
  if (segments.length < 2 || !isRelevantFlight(operator, segments)) {
    return undefined;
  }

  const departureSegment =
    segments.find((segment) => segment.action === 'departure') ?? segments[0];
  const arrivalSegment =
    [...segments].reverse().find((segment) => segment.action === 'arrival') ??
    segments[segments.length - 1];
  if (!departureSegment || !arrivalSegment) {
    return undefined;
  }

  const routeName = `${departureSegment.airportName} - ${arrivalSegment.airportName}`;
  const fareText = parseFlightFareText(line);
  const profile = getServiceProfile('flight', profiles);

  return {
    tripInstanceId: `flight:${flightNumber.trim()}:${departureSegment.time}`,
    tripCode: flightNumber.trim(),
    serviceId: 'haojin-flight',
    serviceKind: 'flight',
    serviceLabel: profile.label,
    departureTime: departureSegment.time,
    arrivalTime: arrivalSegment.time,
    arrivalDayOffset: arrivalSegment.dayOffset,
    lineName: routeName,
    routeNote: routeNote?.trim() || undefined,
    stationNames: segments.map((segment) => segment.airportName),
    originStationName: departureSegment.airportName,
    destinationStationName: arrivalSegment.airportName,
    fareText,
    operator: operator.trim(),
    runtimeText: formatFlightRuntime(departureSegment, arrivalSegment),
    gateText: formatFlightPositions(segments),
    vehicleModelText: aircraftModel.trim(),
    operatingDays: parseOperatingDays(daysText),
    availability: 'query_only',
    sourcePath,
  };
}

function getServiceProfile(
  kind: TicketableServiceKind,
  profiles: TravelScheduleServiceProfile[],
): TravelScheduleServiceProfile {
  const profile = profiles.find((item) => item.kind === kind);
  if (profile) {
    return profile;
  }

  return {
    kind,
    label: kind,
    color: '#168F78',
    icon: 'route',
    sortOrder: 999,
    enabled: false,
  };
}

function parseFlightSegments(value: string): FlightSegment[] {
  return Array.from(
    value.matchAll(/《([^《》]+?)(出发|经停|到达)》\s*\{([^}]+)\}\s*#\+(-?\d+)#\s*@([^@]*)@/g),
  ).flatMap((match) => {
    const [, airportName, actionText, timeText, dayOffsetText, position] = match;
    if (!airportName || !actionText || !timeText || !dayOffsetText) {
      return [];
    }

    return [
      {
        airportName: airportName.trim(),
        action: normalizeFlightAction(actionText),
        time: normalizeClockText(timeText),
        dayOffset: Number(dayOffsetText),
        position: position?.trim() || undefined,
      },
    ];
  });
}

function normalizeFlightAction(value: string): FlightSegment['action'] {
  if (value === '出发') {
    return 'departure';
  }

  if (value === '经停') {
    return 'stopover';
  }

  return 'arrival';
}

function isRelevantFlight(operator: string, segments: FlightSegment[]): boolean {
  return (
    operator.trim() === targetFlightOperator ||
    segments.some((segment) => segment.airportName === targetFlightAirport)
  );
}

function parseFlightFareText(line: string): string | undefined {
  const fares = Array.from(line.matchAll(/[§θ△]([^§θ△]+)[§θ△]/g))
    .map((match) => match[1]?.trim())
    .filter((fare): fare is string => Boolean(fare));
  return fares.length > 0 ? fares.join(' / ') : undefined;
}

function parseOperatingDays(value: string | undefined): string[] | undefined {
  const days = value
    ?.split(',')
    .map((day) => day.trim())
    .filter(Boolean);
  return days && days.length > 0 ? days : undefined;
}

function formatFlightRuntime(departure: FlightSegment, arrival: FlightSegment): string | undefined {
  const minutes = timeWithDayOffsetToMinutes(arrival) - timeWithDayOffsetToMinutes(departure);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return undefined;
  }

  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return hours > 0 ? `${hours}小时${restMinutes}分钟` : `${restMinutes}分钟`;
}

function formatFlightPositions(segments: FlightSegment[]): string | undefined {
  const parts = segments.flatMap((segment) => {
    if (!segment.position) {
      return [];
    }

    if (segment.action === 'departure') {
      return [`值机 ${segment.position}`];
    }

    if (segment.action === 'stopover') {
      return [`经停 ${segment.airportName} ${segment.position}`];
    }

    return [`到达 ${segment.position}`];
  });

  return parts.length > 0 ? parts.join(' / ') : undefined;
}

function timeWithDayOffsetToMinutes(segment: Pick<FlightSegment, 'time' | 'dayOffset'>): number {
  const match = segment.time.match(/^(\d{2}):(\d{2})$/);
  if (!match) {
    return Number.NaN;
  }

  return segment.dayOffset * 24 * 60 + Number(match[1]) * 60 + Number(match[2]);
}

function filterTrips(
  trips: TravelTripInstance[],
  query: TravelScheduleQuery,
  holiday: OperatingHolidayLookup,
): TravelTripInstance[] {
  const serviceKind = query.serviceKind ?? 'all';
  const timeScope = query.timeScope ?? 'all';
  const stationName = normalizeQueryValue(query.stationName);
  const originStationName = normalizeQueryValue(query.originStationName);
  const destinationStationName = normalizeQueryValue(query.destinationStationName);
  const searchText = normalizeQueryValue(query.query);
  const serviceDateState = getServiceDateState(query.serviceDate);
  const serviceDay = getServiceDay(query.serviceDate);
  const currentMinutes =
    serviceDateState === 'today' || serviceDateState === 'unspecified'
      ? getCurrentAdjustedMinutes()
      : undefined;

  return trips
    .filter((trip) => serviceKind === 'all' || trip.serviceKind === serviceKind)
    .filter((trip) => filterByServiceDay(trip, serviceDay, query.serviceDate, holiday))
    .filter((trip) => filterByStationPair(trip, originStationName, destinationStationName))
    .filter(
      (trip) =>
        !stationName ||
        getStoppingStationNames(trip).some((name) => normalizeQueryValue(name) === stationName),
    )
    .filter((trip) => filterByTime(trip, timeScope, serviceDateState, currentMinutes))
    .filter((trip) => {
      if (!searchText) {
        return true;
      }

      return normalizeQueryValue(buildTripSearchText(trip)).includes(searchText);
    })
    .sort(compareTrips);
}

function groupGatesByLine(gates: TransitScreenGate[]): Map<string, TransitScreenGate[]> {
  const map = new Map<string, TransitScreenGate[]>();
  for (const gate of gates) {
    const group = map.get(gate.lineName) ?? [];
    group.push(gate);
    map.set(gate.lineName, group);
  }
  return map;
}

function formatGates(
  gates: TransitScreenGate[],
  stationNameById: Map<string, string>,
): string | undefined {
  if (gates.length === 0) {
    return undefined;
  }

  return gates
    .map((gate) => {
      const stationName = stationNameById.get(gate.stationId);
      return stationName ? `${stationName} ${gate.gate}` : gate.gate;
    })
    .join('、');
}

function filterByTime(
  trip: Pick<TransitScreenTrip, 'departureTime'>,
  timeScope: TravelScheduleTimeScope,
  serviceDateState: ServiceDateState,
  currentMinutes: number | undefined,
): boolean {
  if (timeScope === 'all') {
    return true;
  }

  if (serviceDateState === 'future') {
    return timeScope === 'upcoming';
  }

  if (serviceDateState === 'past') {
    return timeScope === 'past';
  }

  if (currentMinutes === undefined) {
    return true;
  }

  const tripMinutes = parseAdjustedTime(trip.departureTime);
  return timeScope === 'upcoming' ? tripMinutes >= currentMinutes : tripMinutes < currentMinutes;
}

type ServiceDateState = 'unspecified' | 'past' | 'today' | 'future';

function filterByServiceDay(
  trip: TravelTripInstance,
  serviceDay: string | undefined,
  serviceDate: string | undefined,
  holiday: OperatingHolidayLookup,
): boolean {
  if (serviceDate && trip.operatingCalendar) {
    const decision = resolveTripOperatingDay(trip, serviceDate, holiday);
    // unknown 不隐藏班次：规则确实无法判定时宁可保留并让调用方展示状态，避免误删服务。
    return decision.status !== 'closed';
  }

  if (!serviceDay || !trip.operatingDays?.length) {
    return true;
  }

  return trip.operatingDays.includes(serviceDay);
}

function filterByStationPair(
  trip: TravelTripInstance,
  originStationName: string,
  destinationStationName: string,
): boolean {
  if (!originStationName && !destinationStationName) {
    return true;
  }

  const stationNames = getStoppingStationNames(trip).map(normalizeQueryValue);
  const originIndex = originStationName ? stationNames.indexOf(originStationName) : -1;
  const destinationIndex = destinationStationName
    ? stationNames.indexOf(destinationStationName)
    : -1;

  if (originStationName && originIndex < 0) {
    return false;
  }

  if (destinationStationName && destinationIndex < 0) {
    return false;
  }

  return !originStationName || !destinationStationName || originIndex <= destinationIndex;
}

function getStoppingStationNames(trip: TravelTripInstance): string[] {
  return trip.stopTimes?.length
    ? trip.stopTimes.filter((stopTime) => stopTime.isStop).map((stopTime) => stopTime.stationName)
    : trip.stationNames;
}

function getServiceDateState(serviceDate: string | undefined): ServiceDateState {
  if (!serviceDate) {
    return 'unspecified';
  }

  const today = toDateInputValue(new Date());
  if (serviceDate === today) {
    return 'today';
  }

  return serviceDate > today ? 'future' : 'past';
}

function getServiceDay(serviceDate: string | undefined): string | undefined {
  return serviceDate ? getOperatingWeekdayKey(serviceDate) : undefined;
}

function normalizeServiceDate(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || !/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return undefined;
  }

  const [yearText, monthText, dayText] = trimmed.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? trimmed
    : undefined;
}

function toDateInputValue(date: Date): string {
  return toShanghaiDateString(date);
}

function formatPublishedScheduleRevisionTime(value: string | undefined): string {
  if (!value) {
    return '未知';
  }

  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function compareTrips(left: TravelTripInstance, right: TravelTripInstance): number {
  return (
    parseAdjustedTime(left.departureTime) - parseAdjustedTime(right.departureTime) ||
    left.lineName.localeCompare(right.lineName, 'zh-CN', { numeric: true }) ||
    left.tripInstanceId.localeCompare(right.tripInstanceId, 'zh-CN', { numeric: true })
  );
}

function parseAdjustedTime(value: string): number {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    return Number.MAX_SAFE_INTEGER;
  }

  return getAdjustedMinutes(Number(match[1]), Number(match[2]));
}

function getCurrentAdjustedMinutes(): number {
  // 与运营日判断保持同一北京时间口径，不能随部署服务器时区漂移。
  const beijingMinutes = getBeijingClockMinutes();
  return getAdjustedMinutes(Math.floor(beijingMinutes / 60), beijingMinutes % 60);
}

function getAdjustedMinutes(hours: number, minutes: number): number {
  const total = hours * 60 + minutes;
  return total < 180 ? total + 24 * 60 : total;
}

function buildTripSearchText(trip: TravelTripInstance): string {
  return [
    trip.tripInstanceId,
    trip.tripCode,
    trip.serviceLabel,
    trip.serviceNature,
    trip.departureTime,
    trip.arrivalTime,
    trip.lineName,
    trip.routeNote,
    ...trip.stationNames,
    trip.fareText,
    trip.operator,
    trip.runtimeText,
    trip.gateText,
    trip.vehicleTypeText,
    trip.vehicleModelText,
    ...(trip.operatingDays ?? []),
  ]
    .filter(Boolean)
    .join(' ');
}

function normalizeQueryValue(value: string | undefined): string {
  return (value ?? '')
    .replace(/[|\s\u3000]+/g, '')
    .trim()
    .toLowerCase();
}

function normalizeBookingUrl(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  try {
    return new URL(value, 'https://yct.shangxiaoguan.top/').toString();
  } catch {
    return value;
  }
}

function normalizeClockText(value: string): string {
  const match = value.trim().match(/^(\d{1,2}):(\d{1,2})$/);
  if (!match) {
    return value.trim();
  }

  return `${match[1]?.padStart(2, '0')}:${match[2]?.padStart(2, '0')}`;
}

function uniqueSorted(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean))).sort((left, right) =>
    left.localeCompare(right, 'zh-CN', { numeric: true }),
  );
}

function isDefinedString(value: string | undefined): value is string {
  return Boolean(value);
}
