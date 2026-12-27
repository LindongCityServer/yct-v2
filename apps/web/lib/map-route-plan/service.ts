import type { LocaleCode, MapMarkerSnapshot, TransitFareQuote } from '@yct/contracts';
import { readPublicMapMarkerSnapshot } from '../map-marker-public-snapshot-store';
import { readMapSpatialProfile } from '../map-spatial-profile-store';
import { getMapRoadMarkerKind } from '../map-road-geometry';
import { getRepresentativePointMarkers, isPointFamilyMarker } from '../map-point-markers';
import { getNavigationModeForRouteOption } from '../map-navigation/eligibility';
import { createFacilityGuidance } from '../map-navigation/facility-guidance';
import { readCachedMapSignageSnapshot } from '../map-signage-store';
import { buildMapNavigationOptionPath } from '../map-navigation/route-intent';
import { readTransitRealtimeOverview } from '../transit-data';
import { getBeijingClockMinutes } from '../transit-realtime';
import { buildMapPlaceRelationIndex } from '../map-place-relations';
import { createTranslator } from '../i18n-catalog';
import { buildMarkerRoadAccessIndex, buildRoadRouteGraph, buildRoutePlanOptions } from './engine';
import { compareRoutePlanOptions } from './scoring';
import { buildSecondaryPoiIndex, buildSecondaryPoiParentIndex } from './place-index';
import { clockToServiceDayMinutes, normalizeServiceDayMinutes } from './schedule';
import { formatMarkerDisplayName, getMarkerCenter, resolveLocalizedLabel } from './helpers';
import type {
  CenterableMarker,
  EnabledRouteTransportModes,
  EndpointGroupMarker,
  LocalizedMapMarker,
  PointMarker,
  RegionGeometry,
  RouteNavigationPlan,
  RoutePlanDraft,
  RoutePlanOption,
  RoutePlanTimeContext,
  RoutePlanTimeMode,
  RouteTransportMode,
  RouteTraversalBarrier,
  TransitLineStopForMap,
  TransitModeProfileForMap,
  TransitOverviewLine,
} from './types';

export interface MapRouteEndpointInput {
  markerId?: string;
  name?: string;
  /**
   * 直接给坐标的端点：起点用于“从我的位置出发”，终点用于坐标型目的地（如重规划/地图取点）。
   * 坐标会构造成一个临时 Point 标记参与路网接入，但不会写进地图深链的 oi/di 参数。
   */
  coordinate?: [number, number];
  label?: string;
}

export interface MapRoutePlanRequest {
  origin: MapRouteEndpointInput;
  destination: MapRouteEndpointInput;
  modes?: RouteTransportMode[];
  locale?: LocaleCode;
  limit?: number;
  /** 出行时刻口径，缺省按出发时刻。 */
  timeMode?: RoutePlanTimeMode;
  /** HH:mm；出发模式为期望出发时刻，到达模式为期望到达时刻，缺省为当前时刻。 */
  time?: string;
}

export interface MapRoutePlanEndpoint {
  id?: string;
  label: string;
  coordinate: [number, number];
  categoryId?: string;
}

export interface MapRoutePlanStepSummary {
  kind: string;
  label: string;
  role?: string;
  details?: Array<{ icon: string; label: string; meta?: string }>;
}

export interface MapRoutePlanOptionSummary {
  id: string;
  title: string;
  summary: string;
  modes: RouteTransportMode[];
  estimatedMinutes: number;
  estimatedDistance: number;
  walkingDistance: number;
  transferCount: number;
  serviceLabels?: string[];
  fare?: TransitFareQuote;
  note: string;
  steps: MapRoutePlanStepSummary[];
  /** 时刻来源：scheduled 表示按真实班次推算，estimated 表示按距离估算。 */
  scheduleStatus?: 'scheduled' | 'estimated';
  /** 从起点出发时刻（HH:mm）与跨日天数。 */
  departureTime?: string;
  departureDayOffset?: number;
  /** 上车站实际发车时刻（HH:mm）与跨日天数。 */
  boardTime?: string;
  boardDayOffset?: number;
  /** 到达终点时刻（HH:mm）与跨日天数。 */
  arrivalTime?: string;
  arrivalDayOffset?: number;
  /** 等待上车分钟数。 */
  waitMinutes?: number;
  /** 车上分钟数。 */
  rideMinutes?: number;
  /** 打开地图并自动重建该方案的深链。 */
  mapUrl: string;
  /**
   * 单一步行/打车方案可直接打开的模拟导航链接（逐向指引，不跟随实时位置）。
   * 方案依赖直线估算、含多种交通方式或没有道路几何时不提供。
   */
  navigationUrl?: string;
}

export interface MapRoutePlanResult {
  origin: MapRoutePlanEndpoint;
  destination: MapRoutePlanEndpoint;
  /** 本次规划使用的时刻口径。 */
  timeMode: RoutePlanTimeMode;
  /** 本次规划使用的时刻（HH:mm）；出发模式缺省为当前时刻。 */
  requestedTime: string;
  options: MapRoutePlanOptionSummary[];
  searchedMarkerCount: number;
  asOf?: string;
  sourceStatus: 'ready' | 'unavailable';
  /** 最佳方案对应的地图深链。 */
  mapUrl: string;
}

export interface MapNavigationPlanRequest {
  origin: MapRouteEndpointInput;
  destination: MapRouteEndpointInput;
  mode: 'walk' | 'taxi';
  optionId: string;
  locale?: LocaleCode;
  timeMode?: RoutePlanTimeMode;
  time?: string;
}

export interface MapNavigationReplanRequest {
  /** 当前位置坐标（由服务端包装成临时起点，不写进 URL）。 */
  origin: MapRouteEndpointInput;
  /** 原终点；有 markerId 时优先沿用标记以保留 POI 出入口，否则使用坐标。 */
  destination: MapRouteEndpointInput;
  mode: 'walk' | 'taxi';
  /** 原方案 ID；本次结果中仍可导航时优先沿用，否则按引擎顺序回退。 */
  optionId?: string;
  locale?: LocaleCode;
}

/**
 * 导航页消费的完整方案。与 /map 的方案摘要不同，这里保留整条道路几何、
 * 子段边界、动作点高度和可做语音调度的累计时长。
 */
export interface MapNavigationPlanResult {
  origin: MapRoutePlanEndpoint;
  destination: MapRoutePlanEndpoint;
  mode: 'walk' | 'taxi';
  optionId: string;
  title: string;
  summary: string;
  estimatedDistance: number;
  estimatedMinutes: number;
  navigation: RouteNavigationPlan;
  asOf?: string;
  sourceStatus: 'ready';
}

export class MapRoutePlanError extends Error {
  readonly candidates: MapRoutePlanEndpoint[];
  readonly kind: 'unavailable' | 'not_found' | 'ambiguous' | 'not_navigable';

  constructor(
    message: string,
    candidates: MapRoutePlanEndpoint[] = [],
    kind: 'unavailable' | 'not_found' | 'ambiguous' | 'not_navigable' = 'not_found',
  ) {
    super(message);
    this.name = 'MapRoutePlanError';
    this.candidates = candidates;
    this.kind = kind;
  }
}

const defaultRoutePlanModes: RouteTransportMode[] = ['walk', 'bus', 'metro', 'tram'];

/**
 * 服务端路线规划入口。
 * 数据读取、端点解析和结果裁剪都在这里完成，算法本身复用地图前端的共享引擎。
 */
export async function planMapRoute(input: MapRoutePlanRequest): Promise<MapRoutePlanResult> {
  const prepared = await prepareMapRoutePlanning(input);
  const { markers, origin, destination, enabledModes, timeContext, plannedOptions, requestedTime } =
    prepared;
  const { snapshotRecord } = prepared;

  const limit = Math.min(Math.max(input.limit ?? 5, 1), 10);
  const selectedModes = listEnabledModes(enabledModes);
  // 先按统一评分排序再截断，避免按插入顺序裁剪导致最佳方案（如直达）被丢弃。
  const sortedOptions = [...plannedOptions].sort((left, right) =>
    compareRoutePlanOptions(left, right, 'time'),
  );
  const options = sortedOptions.slice(0, limit).map((option) => {
    const navigationUrl = buildMapNavigationOptionPath({ origin, destination, option });
    return {
      ...summarizeOption(option),
      mapUrl: buildMapRouteUrl(origin, destination, selectedModes, option.id),
      ...(navigationUrl ? { navigationUrl } : {}),
    };
  });
  return {
    origin,
    destination,
    timeMode: timeContext.mode,
    requestedTime,
    options,
    searchedMarkerCount: markers.length,
    asOf: snapshotRecord.snapshot.fetchedAt,
    sourceStatus: 'ready',
    mapUrl: options[0]?.mapUrl ?? buildMapRouteUrl(origin, destination, selectedModes),
  };
}

/** 导航页使用的完整路线方案；只接受选定模式下仍在结果中的方案 ID。 */
export async function planMapNavigation(
  input: MapNavigationPlanRequest,
): Promise<MapNavigationPlanResult> {
  const prepared = await prepareMapRoutePlanning(
    {
      origin: input.origin,
      destination: input.destination,
      modes: [input.mode],
      locale: input.locale,
      timeMode: input.timeMode,
      time: input.time,
    },
    { includeTransit: false },
  );
  const option = prepared.plannedOptions.find((candidate) => candidate.id === input.optionId);
  if (!option) {
    throw new MapRoutePlanError('这条路线方案已经不存在，请返回地图重新选择。', [], 'not_found');
  }
  return buildNavigationPlanResult(
    prepared,
    option,
    input.mode,
    resolveNavigableNavigationPlan(option, input.mode),
  );
}

/**
 * 实时导航重新规划：起点为当前位置坐标，终点优先保留原 markerId 以解析 POI 出入口。
 * 旧 optionId 仍存在且可导航时沿用；否则在同 mode 下按引擎顺序回退到第一条可导航方案。
 */
export async function planMapNavigationReplan(
  input: MapNavigationReplanRequest,
): Promise<MapNavigationPlanResult> {
  const prepared = await prepareMapRoutePlanning(
    {
      origin: input.origin,
      destination: input.destination,
      modes: [input.mode],
      locale: input.locale,
    },
    { includeTransit: false },
  );
  const option = selectMapNavigationReplanOption(prepared.plannedOptions, {
    mode: input.mode,
    optionId: input.optionId,
  });
  return buildNavigationPlanResult(
    prepared,
    option,
    input.mode,
    resolveNavigableNavigationPlan(option, input.mode),
  );
}

/**
 * 重规划方案选择策略（纯函数，便于单测）：
 * 1. 原 optionId 在本次结果中且可导航 → 优先沿用；
 * 2. 否则在同 mode 下按引擎排序选第一条可导航方案（有 navigation、无 direct leg、有 road leg）；
 * 3. 一条都没有 → 抛出 not_navigable。
 *
 * 原方案仍存在但已不可导航（例如退化成直线估算）时也走回退，而不是让重规划直接失败。
 */
export function selectMapNavigationReplanOption(
  options: readonly RoutePlanOption[],
  input: { mode: 'walk' | 'taxi'; optionId?: string },
): RoutePlanOption {
  const navigableOptions = options.filter(
    (option) => getNavigationModeForRouteOption(option) === input.mode,
  );
  const preferredId = input.optionId?.trim();
  const preferred = preferredId
    ? navigableOptions.find((option) => option.id === preferredId)
    : undefined;
  const selected = preferred ?? navigableOptions[0];
  if (!selected) {
    throw new MapRoutePlanError(
      '当前没有可用的逐向导航方案，请返回地图重新选择路线。',
      [],
      'not_navigable',
    );
  }
  return selected;
}

/** 严格导航路径的可导航校验；保留原有错误文案与 not_navigable 语义。 */
function resolveNavigableNavigationPlan(
  option: RoutePlanOption,
  mode: 'walk' | 'taxi',
): RouteNavigationPlan {
  const navigation = option.navigation;
  const hasDirectLeg = Boolean(navigation?.legs.some((leg) => leg.quality === 'direct'));
  const hasRoadLeg = Boolean(
    navigation?.legs.some((leg) => leg.quality === 'road' && leg.mode === mode),
  );
  if (!navigation || hasDirectLeg || !hasRoadLeg) {
    throw new MapRoutePlanError('该方案依赖直线估算，暂时无法提供逐向导航。', [], 'not_navigable');
  }
  return navigation;
}

function buildNavigationPlanResult(
  prepared: PreparedMapRoutePlanning,
  option: RoutePlanOption,
  mode: 'walk' | 'taxi',
  navigation: RouteNavigationPlan,
): MapNavigationPlanResult {
  return {
    origin: prepared.origin,
    destination: prepared.destination,
    mode,
    optionId: option.id,
    title: option.title,
    summary: option.summary,
    estimatedDistance: option.estimatedDistance,
    estimatedMinutes: option.estimatedMinutes,
    navigation,
    asOf: prepared.snapshotRecord.snapshot.fetchedAt,
    sourceStatus: 'ready',
  };
}

interface PreparedMapRoutePlanning {
  destination: MapRoutePlanEndpoint;
  enabledModes: EnabledRouteTransportModes;
  markers: LocalizedMapMarker[];
  origin: MapRoutePlanEndpoint;
  plannedOptions: RoutePlanOption[];
  requestedTime: string;
  snapshotRecord: NonNullable<Awaited<ReturnType<typeof readPublicMapMarkerSnapshot>>>;
  timeContext: RoutePlanTimeContext;
}

async function prepareMapRoutePlanning(
  input: MapRoutePlanRequest,
  options: { includeTransit?: boolean } = {},
): Promise<PreparedMapRoutePlanning> {
  const snapshotRecord = await readPublicMapMarkerSnapshot();
  if (!snapshotRecord) {
    throw new MapRoutePlanError(
      '地图地点快照暂不可用，无法规划路线。请等待后台刷新地图快照后重试。',
      [],
      'unavailable',
    );
  }

  const locale = input.locale ?? 'zh-CN';
  const markers = snapshotRecord.snapshot.markers.map((marker) => localizeMarker(marker, locale));
  const originCoordinateMarker = input.origin.coordinate
    ? createCoordinateMarker(input.origin.coordinate, input.origin.label, {
        markerId: currentLocationCoordinateMarkerId,
        fallbackLabel: '我的位置',
      })
    : undefined;
  if (originCoordinateMarker) {
    markers.push(originCoordinateMarker);
  }
  // 终点与起点对称：只给坐标（无 markerId/name）时也构造临时 Point 标记参与路网接入，
  // 供坐标型目的地（地图取点、实时重规划）生成逐向导航；有 markerId 时仍优先按 POI 解析出入口。
  const destinationCoordinate = input.destination.coordinate;
  const destinationCoordinateMarker =
    !input.destination.markerId?.trim() && !input.destination.name?.trim() && destinationCoordinate
      ? createCoordinateMarker(destinationCoordinate, input.destination.label, {
          markerId: destinationCoordinateMarkerId,
          fallbackLabel: '终点',
        })
      : undefined;
  if (destinationCoordinateMarker) {
    markers.push(destinationCoordinateMarker);
  }
  const originMarker = originCoordinateMarker ?? resolveEndpoint(input.origin, markers);
  const destinationMarker =
    destinationCoordinateMarker ?? resolveEndpoint(input.destination, markers);
  const origin = describeEndpoint(originMarker, { omitId: Boolean(originCoordinateMarker) });
  const destination = describeEndpoint(destinationMarker, {
    omitId: Boolean(destinationCoordinateMarker),
  });

  // Only initial/replanned turn-by-turn navigation needs facility metadata. The layer is
  // optional: corrupt/unavailable signage must never take down normal route planning.
  const [spatialProfile, signage, transitOverview] = await Promise.all([
    readMapSpatialProfile(),
    options.includeTransit === false
      ? readCachedMapSignageSnapshot().catch(() => undefined)
      : undefined,
    options.includeTransit === false
      ? Promise.resolve(undefined)
      : readTransitRealtimeOverview().catch(() => undefined),
  ]);
  const pointMarkers = getRepresentativePointMarkers(markers).filter(shouldRenderAsPointPoi);
  const shapeMarkers = markers.filter(isShapeMarker);
  const parentMarkers: CenterableMarker[] = [...pointMarkers, ...shapeMarkers];
  const placeRelationIndex = buildMapPlaceRelationIndex(markers);
  const secondaryPoiIndex = buildSecondaryPoiIndex(pointMarkers, parentMarkers, placeRelationIndex);
  const secondaryPoiParentIndex = buildSecondaryPoiParentIndex(
    pointMarkers,
    parentMarkers,
    placeRelationIndex,
  );
  const roadMarkers = markers.filter(isEndpointGroupMarker).filter(isRoutableNetworkMarker);
  const graph = buildRoadRouteGraph(
    roadMarkers,
    spatialProfile.roadTiming.junctionSnapTolerance,
    spatialProfile.defaultY,
    spatialProfile.verticalTolerance,
    spatialProfile.worldId,
  );
  // 区域/楼栋端点也要有道路接入候选，否则会退化为直线估算；入口子 POI 仍由后续接入点
  // 解析优先选中，这里为没有入口子 POI 的区域/楼栋提供兜底。
  const markerRoadAccessIndex = graph
    ? buildMarkerRoadAccessIndex(parentMarkers, graph)
    : new Map();
  const traversalBarriers = buildTraversalBarriers(markers);
  const transitLines = transitOverview ? buildTransitLines(transitOverview, locale) : [];
  const enabledModes = buildEnabledModes(input.modes);
  const timeContext = buildRoutePlanTimeContext(input);
  const requestedTime = formatClockTime(timeContext.minutes);

  const draft: RoutePlanDraft = {
    originId: originMarker.id,
    destinationId: destinationMarker.id,
    originLabel: origin.label,
    destinationLabel: destination.label,
    origin: origin.coordinate,
    destination: destination.coordinate,
  };

  const plannedOptions = buildRoutePlanOptions({
    enrichNavigationLeg: signage?.junctions.length
      ? createFacilityGuidance(signage, snapshotRecord.snapshot.markers, spatialProfile.worldId)
      : undefined,
    defaultDrivingSpeedKmh: spatialProfile.defaultDrivingSpeedKmh,
    draft,
    enabledModes,
    markerRoadAccessIndex,
    pointMarkers,
    roadGraph: graph,
    secondaryPoiIndex,
    secondaryPoiParentIndex,
    t: createTranslator(locale),
    transitLines,
    modeProfiles: buildModeProfiles(transitOverview?.modeProfiles),
    roadTiming: spatialProfile.roadTiming,
    taxiFare: spatialProfile.taxiFare,
    transitFare: spatialProfile.transitFare,
    traversalBarriers,
    time: timeContext,
  });

  return {
    destination,
    enabledModes,
    markers,
    origin,
    plannedOptions,
    requestedTime,
    snapshotRecord,
    timeContext,
  };
}

/** 把请求里的时刻参数整理成引擎使用的服务日分钟口径。 */
function buildRoutePlanTimeContext(input: MapRoutePlanRequest): RoutePlanTimeContext {
  const nowMinutes = normalizeServiceDayMinutes(getBeijingClockMinutes());
  const requestedMinutes = clockToServiceDayMinutes(input.time);
  if (input.timeMode === 'arrival') {
    return {
      mode: 'arrival',
      minutes: requestedMinutes ?? nowMinutes + 60,
      nowMinutes,
    };
  }
  return {
    mode: 'departure',
    minutes: requestedMinutes ?? nowMinutes,
    nowMinutes,
  };
}

function formatClockTime(minutes: number): string {
  const minutesInDay = ((minutes % (24 * 60)) + 24 * 60) % (24 * 60);
  return `${String(Math.floor(minutesInDay / 60)).padStart(2, '0')}:${String(minutesInDay % 60).padStart(2, '0')}`;
}

/** 把结构化结果压成适合模型直接回答的文本。 */
export function formatMapRoutePlanSummary(result: MapRoutePlanResult): string {
  const header = `${result.origin.label} → ${result.destination.label}`;
  if (result.options.length === 0) {
    return `${header}：当前道路与班次数据下没有找到可行方案。`;
  }

  const lines = [`${header}，共 ${result.options.length} 个方案：`];
  result.options.forEach((option, index) => {
    const timeText = formatOptionTimeText(option);
    const navigationText = option.navigationUrl ? '，可在网页打开模拟导航' : '';
    lines.push(
      `${index + 1}. ${option.title}：${option.summary}，约 ${option.estimatedMinutes} 分钟，换乘 ${option.transferCount} 次${timeText}${formatFareText(option.fare)}${navigationText}。`,
    );
    if (option.steps.length > 0) {
      lines.push(`   步骤：${option.steps.map((step) => step.label).join(' → ')}`);
    }
  });
  return lines.join('\n');
}

function formatOptionTimeText(option: MapRoutePlanOptionSummary): string {
  if (option.scheduleStatus !== 'scheduled' || !option.arrivalTime) {
    return '';
  }
  const boardText = option.boardTime ? `，${option.boardTime} 发车` : '';
  const waitText = option.waitMinutes ? `，等待 ${option.waitMinutes} 分钟` : '';
  return `${boardText}${waitText}，${option.arrivalTime} 到达`;
}

function summarizeOption(
  option: RoutePlanOption,
): Omit<MapRoutePlanOptionSummary, 'mapUrl' | 'navigationUrl'> {
  return {
    id: option.id,
    title: option.title,
    summary: option.summary,
    modes: option.modes,
    estimatedMinutes: option.estimatedMinutes,
    estimatedDistance: option.estimatedDistance,
    walkingDistance: option.walkingDistance,
    transferCount: option.transferCount,
    serviceLabels: option.serviceLabels,
    fare: option.fare,
    note: option.note,
    scheduleStatus: option.scheduleStatus,
    departureTime: option.departureTime,
    departureDayOffset: option.departureDayOffset,
    boardTime: option.boardTime,
    boardDayOffset: option.boardDayOffset,
    arrivalTime: option.arrivalTime,
    arrivalDayOffset: option.arrivalDayOffset,
    waitMinutes: option.waitMinutes,
    rideMinutes: option.rideMinutes,
    steps: option.steps.slice(0, 30).map((step) => ({
      kind: step.kind,
      label: step.label,
      role: step.role,
      details: step.details?.slice(0, 20).map((detail) => ({
        icon: detail.icon,
        label: detail.label,
        meta: detail.meta,
      })),
    })),
  };
}

function formatFareText(fare: TransitFareQuote | undefined): string {
  if (!fare) {
    return '';
  }
  const amount = fare.totalAmount ?? fare.knownSubtotal;
  if (amount === undefined) {
    return '';
  }
  const prefix = fare.status === 'exact' ? '¥' : '约¥';
  return `，${prefix}${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}

function localizeMarker(
  marker: MapMarkerSnapshot['markers'][number],
  locale: LocaleCode,
): LocalizedMapMarker {
  return {
    ...marker,
    label: resolveLocalizedLabel(marker.label, marker.localizedLabels, locale),
    sourceLabel: marker.label,
    hasCurrentLanguageLabel:
      locale === 'zh-CN' || Boolean(marker.localizedLabels?.[locale]?.trim()),
  };
}

function resolveEndpoint(
  input: MapRouteEndpointInput,
  markers: LocalizedMapMarker[],
): LocalizedMapMarker {
  const markerId = input.markerId?.trim();
  if (markerId) {
    const matched = markers.find((marker) => marker.id === markerId);
    if (!matched) {
      throw new MapRoutePlanError(`地图中没有找到 ID 为“${markerId}”的地点。`);
    }
    return matched;
  }

  const query = input.name?.trim();
  if (!query) {
    throw new MapRoutePlanError('起点和终点需要提供地点名称或地点 ID。');
  }

  const normalizedQuery = normalizeSearchText(query);
  const scored = markers
    .filter((marker) => marker.categoryId !== 'player')
    .flatMap((marker) => {
      const score = scoreMarker(marker, normalizedQuery);
      return score > 0 ? [{ marker, score }] : [];
    })
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.marker.label.length - right.marker.label.length ||
        left.marker.id.localeCompare(right.marker.id),
    );

  if (scored.length === 0) {
    throw new MapRoutePlanError(`地图中没有找到与“${query}”匹配的地点。`);
  }

  const bestScore = scored[0]!.score;
  const bestMatches = scored.filter((entry) => entry.score === bestScore);
  const first = bestMatches[0]!.marker;
  const firstCenter = getMarkerCenter(first);
  const sameLocality = bestMatches.every((entry) => {
    const center = getMarkerCenter(entry.marker);
    return Boolean(
      firstCenter &&
      center &&
      Math.hypot(center[0] - firstCenter[0], center[1] - firstCenter[1]) <= 300,
    );
  });
  if (bestMatches.length > 1 && !sameLocality) {
    const candidates = bestMatches.slice(0, 5).map((entry) => describeEndpoint(entry.marker));
    throw new MapRoutePlanError(
      `“${query}”匹配到多个地点，请改用更完整的名称或地点 ID。`,
      candidates,
      'ambiguous',
    );
  }

  return first;
}

/**
 * 同名地点在雨城通里很常见（例如火车站、地铁站和公交站共用一个名字）。
 * 精确名称优先，其次按地点类别排序，让“临东站”优先落到火车站而不是公交站。
 */
function getCategoryRank(categoryId: string | undefined): number {
  switch (categoryId) {
    case 'railway-station':
    case 'airport':
      return 6;
    case 'metro-station':
    case 'coach-station':
    case 'ferry-port':
    case 'tram-station':
      return 5;
    case 'park':
    case 'scenery':
    case 'museum':
    case 'commerce':
    case 'dining':
    case 'medical':
    case 'education':
    case 'sports':
    case 'residence':
    case 'industry':
    case 'public-service':
    case 'facility':
    case 'parking':
      return 3;
    case 'bus-stop':
      return 2;
    case 'metro-entrance':
    case 'ordinary-entrance':
      return 1;
    default:
      return 0;
  }
}

function scoreMarker(marker: LocalizedMapMarker, normalizedQuery: string): number {
  const names = [
    marker.label,
    marker.sourceLabel,
    ...Object.values(marker.localizedLabels ?? {}),
  ].map(normalizeSearchText);
  const categoryRank = getCategoryRank(marker.categoryId);
  if (names.some((name) => name === normalizedQuery)) {
    return 100 + categoryRank;
  }
  if (names.some((name) => name.includes(normalizedQuery))) {
    return 60 + categoryRank;
  }
  if (names.some((name) => normalizedQuery.includes(name) && name.length >= 2)) {
    return 40 + categoryRank;
  }
  return 0;
}

function describeEndpoint(
  marker: LocalizedMapMarker,
  options: { omitId?: boolean } = {},
): MapRoutePlanEndpoint {
  const coordinate = getMarkerCenter(marker);
  if (!coordinate) {
    throw new MapRoutePlanError(`地点“${marker.label}”缺少可用坐标，无法参与路线规划。`);
  }
  return {
    ...(options.omitId ? {} : { id: marker.id }),
    label: formatMarkerDisplayName(marker.label),
    coordinate,
    categoryId: marker.categoryId,
  };
}

const currentLocationCoordinateMarkerId = '__yct_current_location__';
const destinationCoordinateMarkerId = '__yct_destination_location__';

/**
 * 把坐标端点包装成临时 Point 标记，让路网接入、公交站点和步行段都走现有引擎。
 * 它只存在于本次规划，不写入地图快照；地图深链也只用 o/d 坐标，不带 oi/di 标记 ID。
 * 起点与终点使用不同临时 ID，避免两端都是坐标时在路网/地点索引里互相覆盖。
 */
function createCoordinateMarker(
  coordinate: [number, number],
  label: string | undefined,
  options: { markerId: string; fallbackLabel: string },
): LocalizedMapMarker {
  const markerLabel = label?.trim() || options.fallbackLabel;
  return {
    id: options.markerId,
    label: markerLabel,
    sourceLabel: markerLabel,
    categoryId: 'player',
    geometry: {
      type: 'Point',
      coordinates: [coordinate[0], coordinate[1]],
    },
  } as LocalizedMapMarker;
}

function shouldRenderAsPointPoi(marker: PointMarker): boolean {
  return marker.categoryId !== 'road' || Boolean(marker.spatial?.hideMarkerIcon);
}

function isEndpointGroupMarker(
  marker: MapMarkerSnapshot['markers'][number],
): marker is EndpointGroupMarker {
  return (
    'sourceLabel' in marker &&
    marker.categoryId !== 'transit-line' &&
    ((marker.geometry.type === 'MultiPoint' && !isPointFamilyMarker(marker)) ||
      ((marker.geometry.type === 'LineString' || marker.geometry.type === 'MultiLineString') &&
        (getMapRoadMarkerKind(marker) !== undefined || Boolean(marker.spatial?.networkKind))))
  );
}

function isRoutableNetworkMarker(marker: EndpointGroupMarker): boolean {
  return getMapRoadMarkerKind(marker) !== undefined || Boolean(marker.spatial?.networkKind);
}

function isShapeMarker(marker: MapMarkerSnapshot['markers'][number]): marker is CenterableMarker {
  return (
    'sourceLabel' in marker &&
    marker.geometry.type !== 'Point' &&
    marker.geometry.type !== 'MultiPoint' &&
    !isEndpointGroupMarker(marker)
  );
}

function buildTraversalBarriers(markers: LocalizedMapMarker[]): RouteTraversalBarrier[] {
  return markers.flatMap((marker): RouteTraversalBarrier[] => {
    if (!isRegionGeometry(marker.geometry)) {
      return [];
    }
    const explicitBarrier = marker.spatial?.traversalBarrier;
    const waterCategory = marker.categoryId?.trim().toLowerCase() === 'water';
    if (!waterCategory && explicitBarrier?.kind !== 'blocked_area') {
      return [];
    }
    return [
      {
        blockedModes: explicitBarrier?.blockedModes?.length
          ? explicitBarrier.blockedModes
          : ['walk', 'taxi', 'bus', 'coach'],
        geometry: marker.geometry,
        id: marker.id,
      },
    ];
  });
}

function isRegionGeometry(
  geometry: MapMarkerSnapshot['markers'][number]['geometry'],
): geometry is RegionGeometry {
  return (
    geometry.type === 'Rectangle' ||
    geometry.type === 'MultiRectangle' ||
    geometry.type === 'Polygon' ||
    geometry.type === 'MultiPolygon'
  );
}

function buildTransitLines(
  overview: Awaited<ReturnType<typeof readTransitRealtimeOverview>> | undefined,
  locale: LocaleCode,
): TransitOverviewLine[] {
  if (!overview) {
    return [];
  }
  return overview.lines.map((line) => {
    const stationNameMap = new Map(
      (line.stationStops ?? []).map((stop) => [
        stop.stationName,
        resolveLocalizedLabel(stop.stationName, stop.localizedStationName, locale),
      ]),
    );
    const stationStops: TransitLineStopForMap[] | undefined = line.stationStops?.map((stop) => ({
      ...stop,
      displayStationName: resolveLocalizedLabel(
        stop.stationName,
        stop.localizedStationName,
        locale,
      ),
    }));
    return {
      ...line,
      name: resolveLocalizedLabel(line.name, line.localizedName, locale),
      displayStationNames: line.stationNames.map((name) => stationNameMap.get(name) ?? name),
      stationStops,
      displayFirstStationName: line.firstStationName
        ? (stationNameMap.get(line.firstStationName) ?? line.firstStationName)
        : undefined,
      displayLastStationName: line.lastStationName
        ? (stationNameMap.get(line.lastStationName) ?? line.lastStationName)
        : undefined,
    };
  });
}

function buildModeProfiles(
  profiles:
    | Array<{
        mode: string;
        label: string;
        color: string;
        icon: string;
        sortOrder: number;
        showPlannedSegments?: boolean;
      }>
    | undefined,
): TransitModeProfileForMap[] {
  return (profiles ?? []).map((profile) => ({
    mode: profile.mode,
    label: profile.label,
    color: profile.color,
    icon: profile.icon,
    sortOrder: profile.sortOrder,
    showPlannedSegments: profile.showPlannedSegments,
  }));
}

function buildEnabledModes(modes: RouteTransportMode[] | undefined): EnabledRouteTransportModes {
  const selected = new Set(modes && modes.length > 0 ? modes : defaultRoutePlanModes);
  return {
    walk: selected.has('walk'),
    taxi: selected.has('taxi'),
    bus: selected.has('bus'),
    metro: selected.has('metro'),
    tram: selected.has('tram'),
    coach: selected.has('coach'),
    ferry: selected.has('ferry'),
    railway: selected.has('railway'),
  };
}

function listEnabledModes(enabledModes: EnabledRouteTransportModes): RouteTransportMode[] {
  return (Object.keys(enabledModes) as RouteTransportMode[]).filter((mode) => enabledModes[mode]);
}

/** 复用地图已经支持的 r=1 分享参数，生成可直接打开并自动重建方案的深链。 */
function buildMapRouteUrl(
  origin: MapRoutePlanEndpoint,
  destination: MapRoutePlanEndpoint,
  modes: RouteTransportMode[],
  optionId?: string,
): string {
  const params = new URLSearchParams({
    r: '1',
    o: formatCoordinateForUrl(origin.coordinate),
    d: formatCoordinateForUrl(destination.coordinate),
    ol: origin.label,
    dl: destination.label,
    tm: modes.join(','),
  });
  if (origin.id) {
    params.set('oi', origin.id);
  }
  if (destination.id) {
    params.set('di', destination.id);
  }
  if (optionId) {
    params.set('op', optionId);
  }
  return `/map?${params.toString()}`;
}

function formatCoordinateForUrl([x, z]: [number, number]): string {
  return `${Number.isInteger(x) ? x : x.toFixed(2)},${Number.isInteger(z) ? z : z.toFixed(2)}`;
}

function normalizeSearchText(value: string): string {
  return value.replace(/[|｜\s\u3000]+/g, '').toLowerCase();
}
