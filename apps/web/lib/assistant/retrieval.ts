import type { DataSourceStatus, LocaleCode, TransitStationDetailSnapshot } from '@yct/contracts';
import { createApiMeta } from '../api-meta';
import { buildPageGuide } from './page-guide';
import { faqAnswerText } from '../faq-content';
import { getLocalizedFaqContent } from '../faq-translations';
import { getMarkerCategoryLabel } from '../map-marker-categories';
import {
  getMaterialWorkspaceGuide,
  rankMaterialGuides,
  resolveMaterialWorkspace,
  shouldStayInWorkspace,
} from './material-workspaces';
import { readPublicMapMarkerSnapshot } from '../map-marker-public-snapshot-store';
import { readOperationsFeed, readOperationDetail } from '../operations-content';
import {
  findSpatialMarker,
  findTransitLineMarker,
  matchesSpatialCategory,
  queryAlongLineMarkers,
  queryNearbyMarkers,
  toSpatialPlaceItem,
  type SpatialMarker,
  type SpatialMarkerContext,
  type SpatialPlaceItem,
} from '../map-spatial-query';
import { buildPlaceQueryCandidates } from './place-synonyms';
import { stripAdministrativeAreaScope } from './administrative-areas';
import { buildPlayerLocationReferences } from './player-retrieval';
import { buildEasterEggContext, shouldIncludeEasterEggContext } from './easter-egg';
import type { CurrentPlayerLocation } from './current-location';
import { matchUiGuideEntries } from './ui-guide';
import {
  buildCurrentLocationRouteReferences,
  buildDestinationRouteReference,
  buildJourneyReferences,
  buildLineTimetableReferences,
  buildMapRoutePlanReferences,
  buildNetworkHealthReference,
  buildPoiOperationReferences,
  buildServiceNoticeReferences,
  getTransitLineOperationStatusLabel,
  hasExplicitJourneyIntent,
} from './extra-retrieval';
import { readPoiCategories } from '../poi-categories';
import { listAdministrativeAreas } from '../administrative-area-store';
import { readServiceEntryGroups } from '../service-entries';
import { matchSiteSocialLinks } from '../site-social-links';
import { rankSocialPosts, readSocialPosts } from '../social-content';
import {
  buildSearchHaystack,
  buildSearchTokens,
  normalizeSearchText,
  scoreSearchMatch,
} from '../text-search';
import { readTransitStationDetails } from '../transit-station-details';
import { readAssistantTransitOverview } from '../transit-data';
import { readTravelScheduleQuery } from '../travel-schedules';
import { searchWikiWithStatus, type WikiSearchOutcome } from '../wiki-search';
import { withDeadline, isRetrievalTimeoutReason } from './retrieval-deadline';
import { matchEntityNames, normalizeEntityText, normalizeLineName } from './entity-normalize';
import {
  allowsFuzzyEntityRecall,
  buildEntityTypeDisambiguation,
  detectEntityTypeConstraint,
  findSimilarEntityName,
  isAnaphoricEntityQuery,
  isBareEntityQuery,
} from './entity-recall';
import { parseServiceDate } from './service-date';
import type { ScheduleIntent } from './schedule-intent';
import type { AssistantNavigationContext } from './chat';
import { isAssistantNavigationPagePath } from './intent';

import {
  buildExclusionSnippet,
  buildWaypointGuidance,
  detectExclusionQuery,
  detectWaypointQuery,
  findLinesExcludingStation,
} from './query-capabilities';

import {
  buildFacilityMissingGuidance,
  detectStationFacilityQuery,
  findStationExits,
  findStationMention,
  findStationsWithFacility,
  isExitQuery,
} from './station-facilities';

import { buildStationLineIndex, reconcileDescriptionWithLines } from './station-consistency';

import {
  buildOutcomeGuidance,
  detectClarificationState,
  findSimilarEntityNames,
  type AssistantRetrievalOutcome,
  type ClarificationState,
} from './retrieval-outcome';

import { planRetrievalSources } from './retrieval-plan';

export interface AssistantReference {
  id: number;
  title: string;
  source: string;
  href?: string;
  asOf?: string;
  snippet?: string;
  /** 线路/地点自身的标识色，用于引用 chip 着色。 */
  color?: string;
  /** 后台为 POI 分类配置的语义色，只用于回答里的卡片着色。 */
  cardColor?: string;
  /** 可直接展示的配图（目前来自运营内容封面），QQ 机器人可用于发送图片。 */
  imageUrl?: string;
  /** 语义类型：line / station / place / operation / service / faq / wiki / social / page / schedule。 */
  tone?: string;
  /** 只给模型看的正文摘录，不进入前端引用 chip。 */
  context?: string;
}

export interface AssistantRetrieval {
  references: AssistantReference[];
  contextText: string;
  sourceStatus: DataSourceStatus;
  asOf?: string;
  generatedAt: string;
  /** 结构化检索结果状态；空结果、近名、澄清、降级不再混为一谈。 */
  outcome: AssistantRetrievalOutcome;
  failedSources?: string[];
  similarNames?: string[];
}

/** 意图层确认不需要检索时使用，避免为寒暄或服务器状态读取站内数据源。 */
export function createEmptyAssistantRetrieval(): AssistantRetrieval {
  return {
    references: [],
    contextText: '',
    sourceStatus: 'ready',
    generatedAt: new Date().toISOString(),
    outcome: 'found',
  };
}

export interface AssistantRetrievalOptions {
  pathname?: string;
  highlights?: Array<{ kind: string; title: string; detail?: string }>;
  /**
   * 当前登录账号绑定的玩家最后记录位置。
   * 只有 currentLocationIntent 为 true 时才会注入；意图层确认这是本人位置问题后，
   * 同时传入 currentLocation 和 currentLocationIntent。这样普通问答不会因为
   * 调用方多传了一个位置对象就暴露位置。
   */
  currentLocation?: CurrentPlayerLocation;
  /** 调用方已确认这是本人位置问题；没有 currentLocation 时给出地图手动定位入口。 */
  currentLocationIntent?: boolean;
  /**
   * 群聊使用 fuzzy：只给附近地名，不把坐标写进资料和入口。
   * 单聊/网页默认 exact，保留“当前位置”坐标与地图预填链接。
   */
  locationPrivacy?: 'exact' | 'fuzzy';
  /** 调用方已确认这是“我附近/离我最近”类问题，即使问句里没有“附近”也按周边检索。 */
  nearbyIntent?: boolean;
  /** 意图层确认的附近锚点来源；导航页的“我附近/终点附近”优先用导航位置或终点。 */
  nearbyAnchor?: 'self' | 'navigation-current' | 'navigation-destination';
  /**
   * 仅 `/map/navigate` 导航页提供；只用于“我附近/终点附近”的锚点与页面指南，
   * 不用于授权。模拟导航的位置永远不会被账号最后位置替代。
   */
  navigation?: AssistantNavigationContext;
  /** 确定性班次槽位；存在时预检索使用结构化 OD/日期，而不是整句 includes。 */
  scheduleIntent?: ScheduleIntent;
}

/** 导航页附近锚点解析结果：合成一个临时地图锚点，复用现有周边计算。 */
export interface NavigationNearbyAnchor {
  kind: 'position' | 'origin' | 'destination' | 'arrived';
  marker: SpatialMarker;
  label: string;
  /** 给模型/引用看的来源与新鲜度说明；模拟、过期、离线必须写明。 */
  note: string;
  simulated: boolean;
  stale: boolean;
  offline: boolean;
}

/** 只读工具上下文里也能提供的导航锚点子集（完整 page.navigation 同样兼容）。 */
export type NavigationAnchorSource = Pick<
  AssistantNavigationContext,
  'phase' | 'simulated' | 'origin' | 'destination' | 'position'
>;

/**
 * 把导航上下文里的当前位置/终点解析成周边搜索锚点。
 *
 * - `current`：优先用 navigation.position（实时/模拟），没有时准备态按起点、已到达按终点；
 * - `destination`：用导航终点坐标，支持坐标型目的地（不要求地图里有同名地点）。
 * 只使用本人当前导航与路线终点，不读取他人位置。
 */
export function resolveNavigationNearbyAnchor(
  navigation: NavigationAnchorSource,
  kind: 'current' | 'destination',
): NavigationNearbyAnchor | undefined {
  const destinationLabel = navigation.destination.label.trim() || '终点';
  const destinationAnchorLabel =
    destinationLabel === '终点' ? '终点' : `终点（${destinationLabel}）`;
  const makeMarker = (id: string, label: string, coordinate: [number, number]): SpatialMarker => ({
    id,
    label,
    categoryId: 'navigation-anchor',
    geometry: { type: 'Point', coordinates: [coordinate[0], coordinate[1]] },
  });

  if (kind === 'destination') {
    return {
      kind: 'destination',
      marker: makeMarker(
        'navigation-destination',
        destinationAnchorLabel,
        navigation.destination.coordinate,
      ),
      label: destinationAnchorLabel,
      note: navigation.simulated ? '模拟导航的终点（计划目的地）' : '导航终点',
      simulated: navigation.simulated,
      stale: false,
      offline: false,
    };
  }

  const position = navigation.position;
  if (position) {
    const simulated = navigation.simulated || position.source === 'simulated';
    const stale = !simulated && (position.stale === true || position.ageSeconds > 30);
    const offline = !simulated && position.presence === 'offline';
    const label = simulated ? '模拟当前位置' : '当前位置';
    const notes: string[] = [];
    if (simulated) {
      notes.push('模拟导航位置，非真实定位');
    } else if (stale || offline) {
      if (stale) {
        notes.push(
          `导航位置已过期（约 ${Math.max(0, Math.round(position.ageSeconds))} 秒前），按最后位置计算`,
        );
      }
      if (offline) {
        notes.push('玩家已离线，按最后位置计算');
      }
    } else {
      notes.push('导航实时位置');
    }
    return {
      kind: 'position',
      marker: makeMarker('navigation-current', label, [position.x, position.z]),
      label,
      note: notes.join('；'),
      simulated,
      stale,
      offline,
    };
  }

  if (navigation.phase === 'prepare') {
    const label = `${navigation.origin.label.trim() || '路线起点'}（起点）`;
    return {
      kind: 'origin',
      marker: makeMarker('navigation-origin', label, navigation.origin.coordinate),
      label,
      note: navigation.simulated
        ? '模拟导航尚未开始，按路线起点计算（非实时定位）'
        : '导航尚未开始，按路线起点计算',
      simulated: navigation.simulated,
      stale: false,
      offline: false,
    };
  }

  if (navigation.phase === 'arrived') {
    return {
      kind: 'arrived',
      marker: makeMarker(
        'navigation-destination',
        destinationAnchorLabel,
        navigation.destination.coordinate,
      ),
      label: destinationAnchorLabel,
      note: navigation.simulated ? '已到达，按模拟导航终点计算' : '已到达，按导航终点计算',
      simulated: navigation.simulated,
      stale: false,
      offline: false,
    };
  }

  return undefined;
}

const maximumReferences = 10;
const maximumSnippetLength = 320;
const minimumMatchScore = 8;
const retrievalBudgetMs = 4_000;
/** 关键词兜底：站内搜索按整串包含匹配，长问句会漏掉“尚瑞超市”这类条目，这里允许单个关键词命中。 */
const minimumLooseMatchScore = 5;

/** 问句里的语气词、疑问词和泛化方位词，去掉后才是真正的检索关键词。 */
const queryNoisePattern =
  /有哪些|有什么|有没有|哪个|哪些|哪里|哪儿|怎么|怎样|如何|为什么|是不是|能不能|可不可以|请问|帮我|推荐|介绍|告诉|知道|地方|附近|周边|城里|市内|全市|全区|站内|这里|那里|这些|那些|一些|一个|多少|几个|吗|呢|吧|呀|啊/g;

/** 地点检索里太泛的关键词，命中它们不能说明地点相关。 */
const genericPlaceTokenPattern =
  /^(?:公交|线路|经过|调整|运营|公告|通知|地点|地址|道路|车站|城市|服务|设施|信息|情况|目前|现在|查询|查看|使用|相关)$/;

/** 地图已有的空间检索能力：周边按距离、沿线按里程。 */
const spatialNearbyPattern = /(附近|周边)/u;
const spatialAlongLinePattern = /(沿线|沿途|沿路)/u;

/** 导航页帮助/说明类问法：带上 /map/navigate 页面指南，不依赖“这个页面”字样。 */
const navigationPageHelpPattern =
  /导航|实时|模拟|重新规划|播报|语音|声音|步骤|长按|问一问|怎么用|如何使用|区别|退出|暂停|开始|切换|换路线|改路线|改目的地|改终点|模式|路线规划/u;

/** 用户是否在问“当前页面/当前查看的内容”。 */
const pageReferencePattern =
  /这个页面|這頁|这页|当前页面|當前頁面|本页|本頁|此页|此頁|怎么用|怎麼用|能做什么|能做什麼|this page|what can i do/i;
const highlightReferencePattern =
  /这条|這條|这个|這個|这里|這裡|当前|當前|选中|選中|上面|刚才|剛才|它|this\b|current/i;

/** 反馈、报错与建议类问法，需要额外给一个可直接提交的 Issue 入口。 */
const feedbackIntentPattern =
  /反馈|报错|出错|错误|异常|打不开|加载不出|无法加载|白屏|卡住|闪退|崩溃|没反应|不能用|提(?:个|一个)?建议|功能建议|改进建议|意见反馈|bug|issue|crash|broken|not working/i;
/** 项目开源仓库；与设置页保持一致。 */
const feedbackIssueBaseUrl = 'https://github.com/LindongCityServer/yct-v2/issues/new';

export async function buildAssistantRetrieval(
  rawQuery: string,
  locale: LocaleCode,
  options: AssistantRetrievalOptions = {},
): Promise<AssistantRetrieval> {
  const query = rawQuery.trim();
  const normalizedQuery = normalizeSearchText(query);
  const references: AssistantReference[] = [];
  const seen = new Set<string>();
  const statuses: DataSourceStatus[] = [];
  const entityRecallNotes: string[] = [];
  const capabilityNotes: string[] = [];
  const stationAttributeNotes: string[] = [];
  let clarification: ClarificationState | undefined;
  let similarNames: string[] = [];

  if (!normalizedQuery) {
    return {
      references,
      contextText: '',
      sourceStatus: 'not_configured',
      generatedAt: new Date().toISOString(),
      outcome: 'empty',
    };
  }

  // 只有 /map/navigate 的 page.navigation 才参与检索锚点；其它页面/渠道一律忽略。
  const navigationContext =
    options.navigation && options.pathname && isAssistantNavigationPagePath(options.pathname)
      ? options.navigation
      : undefined;
  const navigationNearbyKind =
    navigationContext &&
    (options.nearbyAnchor === 'navigation-current' ||
      options.nearbyAnchor === 'navigation-destination')
      ? options.nearbyAnchor
      : undefined;
  const navigationNearbyAnchor =
    navigationContext && navigationNearbyKind
      ? resolveNavigationNearbyAnchor(
          navigationContext,
          navigationNearbyKind === 'navigation-current' ? 'current' : 'destination',
        )
      : undefined;
  // 导航页的“我附近/终点附近”：有导航锚点时不再用账号最后位置兜底，
  // 模拟导航也绝不会拿账号位置冒充模拟进度。
  const suppressAccountLocation = Boolean(navigationNearbyKind);

  const addReference = (reference: Omit<AssistantReference, 'id'>) => {
    if (references.length >= maximumReferences) {
      return;
    }

    // 同一来源、同一链接下仍可能有不同条目（如工作台总览与模板清单），
    // 去重键必须带上标题，否则后加入的条目会被误判为重复。
    const key = `${reference.source}:${reference.href ?? ''}:${reference.title}`;
    // 同名同类且摘要完全一致的地点对用户没有区分度，合并成一条。
    const contentKey = `${reference.source}|${reference.title}|${reference.snippet ?? ''}`;
    if (seen.has(key) || seen.has(contentKey)) {
      return;
    }

    seen.add(key);
    seen.add(contentKey);
    references.push({
      ...reference,
      id: references.length + 1,
      snippet: reference.snippet?.trim().slice(0, maximumSnippetLength) || undefined,
    });
  };

  const scheduleIntent = options.scheduleIntent;
  // 只有槽位足够确定的班次意图才走结构化预检索；否则按原句关键词兜底，
  // 避免“船票怎么退”“机场附近有什么”这类泛词把当天全部班次灌进上下文。
  const actionableScheduleIntent =
    scheduleIntent?.actionable === false ? undefined : scheduleIntent;
  const travelScheduleIntent =
    actionableScheduleIntent?.domain === 'travel' ? actionableScheduleIntent : undefined;
  const explicitJourney = hasExplicitJourneyIntent(query);
  const wantsSchedule =
    !explicitJourney &&
    (travelScheduleIntent !== undefined ||
      (actionableScheduleIntent?.domain !== 'transit' &&
        /班次|船|航班|车次|列车|大巴|客运|出发|到达|时刻|快线|夜线|直达|特快|ferry|flight|train|schedule|departure|arrival/i.test(
          query,
        )));
  const scheduleQuery = travelScheduleIntent
    ? {
        originStationName: travelScheduleIntent.origin,
        destinationStationName: travelScheduleIntent.destination,
        query: travelScheduleIntent.tripCode,
        serviceKind: travelScheduleIntent.serviceKind,
        serviceDate: travelScheduleIntent.serviceDate,
        timeScope: travelScheduleIntent.timeScope ?? 'all',
      }
    : { query, timeScope: 'all' as const };
  const schedulePromise = wantsSchedule
    ? readTravelScheduleQuery(scheduleQuery, {
        // 未明确日期时，问一问按今天判定运营日；不影响票务/订单的通用查询。
        defaultServiceDate: scheduleIntent?.serviceDate ?? parseServiceDate('今天').serviceDate,
      })
    : Promise.resolve(null);
  const wikiQuery = buildWikiQuery(query);
  const sourceTimeoutNames: string[] = [];
  const sourceFailureNames: string[] = [];
  const recordSourceFailure = (name: string, reason: unknown) => {
    if (isRetrievalTimeoutReason(reason)) {
      sourceTimeoutNames.push(name);
    } else {
      sourceFailureNames.push(name);
    }
  };
  // 这是整轮预检索的总 deadline，不是每个串行阶段各自 4 秒。
  const retrievalDeadlineAt = Date.now() + retrievalBudgetMs;
  const remainingBudget = () => Math.max(0, retrievalDeadlineAt - Date.now());
  // 独立补充检索与主数据源同时启动，避免慢 Wiki 先耗尽预算、换乘方案却还没开始。
  const journeyOutcomePromise = withDeadline(buildJourneyReferences(query), remainingBudget());
  const playerOutcomePromise = withDeadline(
    buildPlayerLocationReferences(query),
    remainingBudget(),
  );
  const serviceNoticeOutcomePromise = withDeadline(
    buildServiceNoticeReferences(query),
    remainingBudget(),
  );
  const healthOutcomePromise = withDeadline(buildNetworkHealthReference(query), remainingBudget());
  // 按意图裁剪来源：班次/时刻问题不再等待 Wiki、社交和地图 POI。
  const sourcePlan = planRetrievalSources({
    query,
    nearbyIntent: options.nearbyIntent,
    scheduleDomain: actionableScheduleIntent?.domain,
  });

  const [
    operationsResult,
    servicesResult,
    transitResult,
    stationsResult,
    markersResult,
    scheduleResult,
    categoriesResult,
    wikiResult,
    socialPostsResult,
    administrativeAreasResult,
  ] = await Promise.all([
    withDeadline(readOperationsFeed(), remainingBudget()),
    sourcePlan.services
      ? withDeadline(readServiceEntryGroups(), remainingBudget())
      : Promise.resolve({
          status: 'fulfilled' as const,
          value: { meta: createApiMeta('ready'), items: [] },
        }),
    withDeadline(readAssistantTransitOverview(), remainingBudget()),
    withDeadline(readTransitStationDetails(), remainingBudget()),
    sourcePlan.markers
      ? withDeadline(readPublicMapMarkerSnapshot(), remainingBudget())
      : Promise.resolve({ status: 'fulfilled' as const, value: undefined }),
    wantsSchedule
      ? withDeadline(schedulePromise, remainingBudget())
      : Promise.resolve({ status: 'fulfilled' as const, value: null }),
    sourcePlan.categories
      ? withDeadline(readPoiCategories(), remainingBudget())
      : Promise.resolve({ status: 'fulfilled' as const, value: [] }),
    sourcePlan.wiki
      ? withDeadline(searchWikiWithStatus(wikiQuery, 3), remainingBudget())
      : Promise.resolve({
          status: 'fulfilled' as const,
          value: { results: [], status: 'empty' as const },
        }),
    sourcePlan.social
      ? withDeadline(readSocialPosts(), remainingBudget())
      : Promise.resolve({ status: 'fulfilled' as const, value: [] }),
    // 行政区名以后台已挂的数据为准，内置列表只兜底旧名。
    sourcePlan.administrativeAreas
      ? withDeadline(listAdministrativeAreas(), remainingBudget())
      : Promise.resolve({ status: 'fulfilled' as const, value: [] }),
  ]);
  const retrievalResults = {
    运营内容: operationsResult,
    服务入口: servicesResult,
    线路: transitResult,
    站点: stationsResult,
    地图地点: markersResult,
    班次: scheduleResult,
    地点分类: categoriesResult,
    Wiki: wikiResult,
    社交: socialPostsResult,
    行政区: administrativeAreasResult,
  } as const;
  for (const [name, result] of Object.entries(retrievalResults)) {
    if (result.status !== 'rejected') {
      continue;
    }
    if (isRetrievalTimeoutReason(result.reason)) {
      sourceTimeoutNames.push(name);
    } else {
      sourceFailureNames.push(name);
    }
  }

  const administrativeAreaNames =
    administrativeAreasResult.status === 'fulfilled'
      ? administrativeAreasResult.value.map((area) => area.name)
      : [];

  const categoryNames = new Map<string, string>(
    categoriesResult.status === 'fulfilled'
      ? categoriesResult.value.map((category) => [category.id, category.name])
      : [],
  );
  // 后台可为 POI 分类配置语义色；引用带上它，问一问的地点卡和引用 chip 才能和地图一致。
  const categoryColors = new Map<string, string>();
  if (categoriesResult.status === 'fulfilled') {
    for (const category of categoriesResult.value) {
      if (category.color) {
        categoryColors.set(category.id, category.color);
      }
    }
  }
  const resolveCategoryColor = (categoryId: string | undefined) =>
    categoryId ? categoryColors.get(categoryId) : undefined;
  // 站点 POI 描述是生成时快照，线路集合以结构化站点实体为准。
  const stationLineIndex =
    stationsResult.status === 'fulfilled'
      ? buildStationLineIndex(stationsResult.value.items)
      : new Map<string, string[]>();
  const stationConsistencyNotes: string[] = [];
  const buildConsistentMarkerSnippet = (marker: SpatialMarker): string => {
    const structuredLines = stationLineIndex.get(marker.label) ?? [];
    const description =
      structuredLines.length > 0
        ? reconcileDescriptionWithLines({
            description: marker.description,
            structuredLines,
          })
        : marker.description;
    if (description !== marker.description) {
      stationConsistencyNotes.push(
        `「${marker.label}」的 POI 描述线路集合与结构化站点实体不一致，已以站点实体（${structuredLines.join('、')}）为准。`,
      );
    }
    return buildMarkerSnippet({ ...marker, description }, categoryNames, locale);
  };

  const highlights = options.highlights ?? [];
  const workspaceId = resolveMaterialWorkspace(options.pathname);
  const workspaceGuide = workspaceId ? getMaterialWorkspaceGuide(workspaceId) : undefined;
  // 物料工作台内默认只答工作台操作；用户明确问外部数据时才放开服务器语料。
  const workspaceScoped = workspaceGuide ? shouldStayInWorkspace(workspaceGuide, query) : false;
  const referencesPage = pageReferencePattern.test(query);
  const referencesHighlight =
    referencesPage ||
    highlightReferencePattern.test(query) ||
    highlights.some((highlight) => query.includes(highlight.title));
  // 导航页帮助类问法（实时/模拟区别、怎么重新规划、怎么切换播报等）也带上页面指南，
  // 避免因为问句里没有“这个页面/怎么用”而答不到导航页能力。
  const referencesNavigationPageGuide =
    Boolean(navigationContext) && navigationPageHelpPattern.test(query);
  const includePageGuide = referencesPage || referencesNavigationPageGuide;

  if (options.pathname && includePageGuide) {
    const guide = buildPageGuide(options.pathname, locale);
    if (guide) {
      addReference({
        title: `${guide.title}（当前页面）`,
        source: '当前页面',
        snippet: guide.summary,
        tone: 'page',
      });
    }
  }

  // 工作台内问题只带工作台语料；用户明确问了服务器数据时才走全站资料。
  if (workspaceGuide && workspaceScoped) {
    const workspaceHref =
      workspaceId === 'road-materials' ? '/services/road-materials' : '/services/transit-materials';
    addReference({
      title: workspaceGuide.title,
      source: '物料工作台',
      href: workspaceHref,
      snippet: workspaceGuide.summary,
      tone: 'service',
    });
    for (const entry of rankMaterialGuides(workspaceGuide, query, 4)) {
      addReference({
        title: entry.title,
        source: '物料工作台',
        href: workspaceHref,
        snippet: entry.content,
        tone: 'service',
      });
    }

    const templatePattern =
      workspaceId === 'road-materials' ? /路牌|地址牌|门牌/ : /公交|地铁|导视|站牌|线路图|站名/;
    // 物料模板的渲染链会加载 @resvg/resvg-js 这类原生模块，
    // 只在物料工作台内按需引入，避免普通问答也把图片渲染依赖带进路由。
    const { listPublishedMaterialTemplates } = await import('../material-workflow');
    const templates = (await listPublishedMaterialTemplates())
      .filter((item) => templatePattern.test(item.template.title))
      .slice(0, 12);
    if (templates.length > 0) {
      addReference({
        title: '当前可用模板',
        source: '物料工作台',
        href: workspaceHref,
        snippet: [...new Set(templates.map((item) => item.template.title))].join('、'),
        tone: 'service',
      });
    }
  }

  if (workspaceScoped) {
    return {
      references,
      contextText: buildContextText(references),
      sourceStatus: 'ready',
      asOf: undefined,
      generatedAt: new Date().toISOString(),
      outcome: references.length > 0 ? 'found' : 'empty',
    };
  }

  // 起终点换乘与玩家查询也受同一 deadline 约束；超时只丢弃该补充结果。
  const [journeyOutcome, playerOutcome] = await Promise.all([
    journeyOutcomePromise,
    playerOutcomePromise,
  ]);
  if (journeyOutcome.status === 'fulfilled') {
    // 起终点方案是强意图结果，必须先于公告/FAQ 占用引用名额。
    for (const reference of journeyOutcome.value) {
      addReference(reference);
    }
  } else if (journeyOutcome.status === 'rejected') {
    recordSourceFailure('换乘方案', journeyOutcome.reason);
  }
  if (playerOutcome.status === 'fulfilled') {
    for (const reference of playerOutcome.value) {
      addReference(reference);
    }
  } else if (playerOutcome.status === 'rejected') {
    recordSourceFailure('玩家位置', playerOutcome.reason);
  }

  // 起终点明确时，直接把起终点带进地图已有的路线规划，不再重复算一套方案。
  const routePlanReferences =
    markersResult.status === 'fulfilled' && markersResult.value
      ? buildMapRoutePlanReferences(query, markersResult.value.snapshot.markers)
      : [];

  // 站内界面与图例是确定性内容，直接作为语料，避免回答“站内没有说明”。
  for (const entry of matchUiGuideEntries(query)) {
    addReference({
      title: entry.title,
      source: '站内说明',
      href: entry.href,
      snippet: entry.content,
      tone: 'page',
    });
  }

  // 问一问形象的彩蛋：只进入模型上下文，不在界面上生成引用来源。
  const easterEggContext = shouldIncludeEasterEggContext(query) ? buildEasterEggContext() : '';

  // 当前账号绑定的玩家位置：是否注入由问一问意图层决定，这里只负责生成资料。
  // 没有位置记录时，只有意图层确认是本人位置问题才给手动定位入口。
  const currentLocation = options.currentLocation;
  const wantsCurrentLocation = Boolean(
    currentLocation && options.currentLocationIntent && !suppressAccountLocation,
  );
  const markerPoints =
    markersResult.status === 'fulfilled' && markersResult.value
      ? markersResult.value.snapshot.markers
      : [];
  if (currentLocation && wantsCurrentLocation) {
    if (options.locationPrivacy === 'fuzzy') {
      const nearestPlace = findNearestPlaceLabel(currentLocation, markerPoints);
      addReference({
        title: '你的位置范围',
        source: '当前位置',
        snippet: nearestPlace
          ? `在「${nearestPlace}」附近；群聊只显示模糊位置，不展示坐标。`
          : '服务器记录了你的最后位置；群聊只显示模糊位置，不展示坐标。',
        tone: 'place',
      });
    } else {
      addReference({
        title: `${currentLocation.playerName}（当前位置）`,
        source: '当前位置',
        href: `/map?x=${Math.round(currentLocation.x)}&z=${Math.round(currentLocation.z)}&label=${encodeURIComponent(currentLocation.playerName)}`,
        asOf: currentLocation.lastSeenAt,
        snippet: [
          `坐标 ${Math.round(currentLocation.x)}, ${Math.round(currentLocation.z)}`,
          '服务器记录的最后位置，以地图上的玩家标记为准',
        ].join(' · '),
        tone: 'place',
      });
      for (const reference of buildCurrentLocationRouteReferences(
        query,
        markerPoints,
        currentLocation,
      )) {
        addReference(reference);
      }
    }
  } else {
    // 没有账号位置时，至少把目的地带到地图上，让用户自己补起点。
    for (const reference of buildDestinationRouteReference(query, markerPoints)) {
      addReference(reference);
    }
    if (options.currentLocationIntent && !suppressAccountLocation) {
      addReference({
        title: '在地图上查看当前位置',
        source: '当前位置',
        href: '/map',
        snippet:
          '还没有拿到你绑定的服务器账号位置记录：需要登录并验证服务器账号，并且服务器近期采集到过你的位置。也可以直接在地图上手动定位当前位置。',
        tone: 'place',
      });
    }
  }
  for (const reference of routePlanReferences) {
    addReference(reference);
  }

  // 路线问法无论能不能解析出起终点，都至少给一个地图入口，避免只回答操作步骤。
  if (
    /怎么走|怎么去|怎么到|如何去|如何到|如何前往|怎么前往|前往|去往|的路线|路线规划|规划路线|步行|驾车|开车|骑车|换乘/u.test(
      query,
    ) &&
    !references.some((reference) => reference.source === '路线规划')
  ) {
    addReference({
      title: '打开地图路线规划',
      source: '路线规划',
      href: '/map',
      snippet:
        '没有解析出可预填的起终点。打开地图后点“路线”按钮，设置起点和终点，即可查看步行、公交、驾车等方案。',
      tone: 'line',
    });
  }

  // 站点设施/出口是结构化属性，不能只在命中站名时作为附属文本带出。
  if (stationsResult.status === 'fulfilled' && stationsResult.value.items.length > 0) {
    const stations = stationsResult.value.items;
    const markers =
      markersResult.status === 'fulfilled' && markersResult.value
        ? markersResult.value.snapshot.markers
        : [];
    const facilityQuery = detectStationFacilityQuery(query);
    if (facilityQuery) {
      const facilityStations = findStationsWithFacility(stations, facilityQuery.type);
      if (facilityStations.length > 0) {
        addReference({
          title: `设有${facilityQuery.label}的站点`,
          source: '站点设施',
          tone: 'station',
          snippet:
            facilityStations
              .slice(0, 12)
              .map(
                (station) =>
                  `${station.stationName}${
                    station.lineNames.length > 0 ? `（${station.lineNames.join('、')}）` : ''
                  }${station.floors.length > 0 ? ` ${station.floors.join('/')}` : ''}`,
              )
              .join('；') +
            (facilityStations.length > 12 ? ` 等 ${facilityStations.length} 个站点` : ''),
        });
      } else {
        stationAttributeNotes.push(buildFacilityMissingGuidance(facilityQuery.label));
      }
    }

    if (isExitQuery(query)) {
      const stationName = findStationMention(query, stations);
      if (stationName) {
        const exits = findStationExits({ stationName, stations, markers });
        if (exits.length > 0) {
          addReference({
            title: `${stationName} 出口`,
            source: '站点出口',
            tone: 'station',
            snippet: exits
              .map(
                (exit) =>
                  `${exit.code}${
                    exit.description ? `（${exit.description}）` : ''
                  }${exit.floor ? ` ${exit.floor}` : ''}${
                    exit.distance !== undefined ? ` 距站 ${exit.distance} 格` : ''
                  }`,
              )
              .join('；'),
          });
          for (const exit of exits.slice(0, 5)) {
            addReference({
              title: `${stationName} ${exit.code} 出口`,
              source: '站点出口',
              href: exit.markerId ? `/map?marker=${encodeURIComponent(exit.markerId)}` : undefined,
              tone: 'station',
              snippet: [
                exit.description,
                exit.floor,
                exit.distance !== undefined ? `距站 ${exit.distance} 格（直线）` : undefined,
              ]
                .filter(Boolean)
                .join(' · '),
            });
          }
        }
      }
    }
  }

  // 多段行程没有对应工具：给出分段指引，不交给模型编造直达方案。
  const waypointQuery = detectWaypointQuery(query);
  if (waypointQuery) {
    const guidance = buildWaypointGuidance(waypointQuery);
    capabilityNotes.push(guidance);
    addReference({
      title: '分段行程规划',
      source: '路线规划',
      href: '/map',
      snippet: guidance,
      tone: 'line',
    });
  }

  // 集合补集：按已收录线路的站点包含关系筛选，明确不是全网穷举。
  const exclusionQuery = detectExclusionQuery(query);
  if (exclusionQuery && transitResult.status === 'fulfilled') {
    const excludedLines = findLinesExcludingStation(
      transitResult.value.lines.map((line) => ({
        name: line.name,
        mode: line.mode,
        stationNames: line.stationNames,
      })),
      exclusionQuery,
    );
    addReference({
      title: `不经过${exclusionQuery.stationName}的${
        exclusionQuery.mode === 'metro' ? '地铁' : '公交'
      }线路`,
      source: '线路筛选',
      snippet: buildExclusionSnippet(excludedLines, exclusionQuery, locale),
      tone: 'line',
    });
  }

  // 只有真正预填了起终点的深链才跳过线路/站点检索；兜底入口不算。
  const hasPrefilledRoutePlan = routePlanReferences.some((reference) =>
    (reference.href ?? '').includes('r=1'),
  );

  // 周边/沿线问题优先用空间数据，社交动态和 Wiki 会挤占引用名额。
  const spatialQueryIntent =
    options.nearbyIntent ||
    spatialNearbyPattern.test(query) ||
    spatialAlongLinePattern.test(query) ||
    /(经过|途经|路过)/u.test(query) ||
    hasPrefilledRoutePlan;

  if (!spatialQueryIntent) {
    for (const link of matchSiteSocialLinks(query).slice(0, 3)) {
      addReference({
        title: link.label,
        source: '社交',
        href: link.href,
        snippet:
          locale === 'en'
            ? `${link.labelEn} · official community link`
            : `${link.label} · 官方社交与社区入口`,
        tone: 'social',
      });
    }
  }

  if (feedbackIntentPattern.test(query)) {
    addReference({
      title: locale === 'en' ? 'Report an issue on GitHub' : '提交 Issue 反馈问题',
      source: '问题反馈',
      href: buildFeedbackIssueUrl(query, locale),
      snippet:
        locale === 'en'
          ? 'Submit a bug report or suggestion. Include the page URL, time, screenshot and steps to reproduce; never paste passwords or model API keys.'
          : '可直接提交问题或建议。请在 Issue 里附上页面地址、出现时间、截图和复现步骤；不要填写账号密码或模型 Key。',
      tone: 'page',
    });
  }

  if (socialPostsResult.status === 'fulfilled' && socialIntentPattern.test(query)) {
    for (const post of rankSocialPosts(socialPostsResult.value, query)) {
      addReference({
        title: post.title,
        source: 'B站动态',
        href: post.href,
        asOf: post.publishedAt,
        snippet: post.text,
        tone: 'social',
      });
    }
  }

  // Wiki 对“临东历史/线路由来”这类问题最相关，优先占用引用名额。
  if (wikiResult.status === 'fulfilled' && !spatialQueryIntent) {
    for (const item of wikiResult.value.results) {
      addReference({
        title: item.title,
        source: 'Wiki',
        href: item.href,
        asOf: item.updatedAt,
        snippet: item.snippet,
        tone: 'wiki',
      });
    }
  }

  if (referencesHighlight) {
    for (const highlight of highlights) {
      if (highlight.kind === 'line' && transitResult.status === 'fulfilled') {
        const line = transitResult.value.lines.find((entry) => {
          if (entry.name === highlight.title) {
            return true;
          }
          return locale === 'zh-CN' ? false : entry.localizedName?.[locale] === highlight.title;
        });
        if (line) {
          const stationNames = line.stationNames.slice(0, 40);
          addReference({
            title: line.name,
            source: '线路',
            href: `/map?line=${encodeURIComponent(line.id)}`,
            color: line.color,
            tone: 'line',
            snippet: [
              stationNames.length > 0
                ? `经过 ${line.stationNames.length} 站：${stationNames.join(' → ')}${
                    line.stationNames.length > stationNames.length ? ' …' : ''
                  }`
                : undefined,
              line.operator,
              line.fare,
            ]
              .filter(Boolean)
              .join(' · '),
          });
        }
        continue;
      }

      if (
        highlight.kind === 'marker' &&
        markersResult.status === 'fulfilled' &&
        markersResult.value
      ) {
        const marker = markersResult.value.snapshot.markers.find(
          (entry) =>
            entry.label === highlight.title ||
            Object.values(entry.localizedLabels ?? {}).includes(highlight.title),
        );
        if (marker) {
          addReference({
            title: marker.label,
            source: '地点',
            href: `/map?marker=${encodeURIComponent(marker.id)}`,
            asOf: markersResult.value.snapshot.fetchedAt,
            color: marker.accentColor,
            tone: 'place',
            snippet: buildConsistentMarkerSnippet(marker),
          });
        }
        continue;
      }

      if (highlight.kind === 'station' && stationsResult.status === 'fulfilled') {
        const station = stationsResult.value.items.find(
          (entry) => entry.stationName === highlight.title,
        );
        if (station) {
          addReference({
            title: `${station.lineName} · ${station.stationName}`,
            source: '站点',
            tone: 'station',
            snippet: [
              `站内设施 ${station.facilities.length} 项`,
              station.transfers.length > 0
                ? `可换乘 ${station.transfers.length} 条线路`
                : undefined,
            ]
              .filter(Boolean)
              .join(' · '),
          });
        }
      }
    }
  }

  // 周边/沿线：复用地图同一套空间计算；只有拿到锚点和坐标时才启用。
  let spatialApplied = false;
  let focusPlace: { id: string; label: string } | undefined;
  if (markersResult.status === 'fulfilled' && markersResult.value) {
    const spatialContext: SpatialMarkerContext = {
      markers: markersResult.value.snapshot.markers,
      fetchedAt: markersResult.value.snapshot.fetchedAt,
      categoryNames,
      locale,
    };
    const mentionedLine =
      transitResult.status === 'fulfilled'
        ? transitResult.value.lines.find((entry) => query.includes(entry.name))
        : undefined;
    const lineLabel = mentionedLine?.name ?? query.match(/[A-Za-z]?\d+路/u)?.[0];
    const alongIntent = spatialAlongLinePattern.test(query) || /(经过|途经|路过)/u.test(query);
    // “中华路沿线”这类道路问法没有数字线路名，改用同名 road 采样点作为沿线锚点。
    const roadLabel =
      alongIntent && !lineLabel ? findRoadLabel(query, spatialContext.markers) : undefined;
    const wantsAlong = Boolean(lineLabel || roadLabel) && alongIntent;
    const wantsNearby = spatialNearbyPattern.test(query) || Boolean(options.nearbyIntent);
    const lineMarker =
      wantsAlong && lineLabel
        ? findTransitLineMarker(spatialContext.markers, {
            lineId: mentionedLine?.id,
            label: lineLabel,
          })
        : undefined;
    const roadMarker =
      wantsAlong && !lineMarker && roadLabel
        ? buildRoadAlongMarker(spatialContext.markers, roadLabel)
        : undefined;
    const alongTarget = lineMarker ?? roadMarker;
    const explicitNearbyAnchor = wantsNearby
      ? ([...new Set(highlights.filter((item) => item.kind === 'marker').map((item) => item.title))]
          .map((title) => findSpatialMarker(spatialContext.markers, { label: title }))
          .find(Boolean) ??
        spatialContext.markers
          .filter(
            (marker) =>
              marker.label.length >= 2 &&
              query.includes(marker.label) &&
              !['player', 'road', 'transit-line'].includes(marker.categoryId ?? ''),
          )
          .sort((left, right) => right.label.length - left.label.length)[0])
      : undefined;
    // “离我最近/我附近”的锚点就是本人最后记录位置。意图层已确认这是本人位置问题，
    // 这里把坐标转成一个临时锚点，复用地图同一套周边计算；它不会写回任何数据。
    // 导航页的“我附近/终点附近”改用 navigation.position / destination（见上方），
    // 不用账号最后位置兜底，避免模拟进度与真实位置冲突。
    const currentLocationAnchor: SpatialMarker | undefined =
      wantsNearby && currentLocation && options.currentLocationIntent && !suppressAccountLocation
        ? {
            id: 'current-location',
            label: '我的位置',
            categoryId: 'player',
            geometry: {
              type: 'Point',
              coordinates: [currentLocation.x, currentLocation.z],
            },
          }
        : undefined;
    // 锚点优先级：导航位置/终点 > 导航页显式地点 > 本人位置（原有 nearby）> 显式地点。
    let anchor: SpatialMarker | undefined;
    if (navigationNearbyAnchor) {
      anchor = navigationNearbyAnchor.marker;
    } else if (navigationContext && explicitNearbyAnchor) {
      anchor = explicitNearbyAnchor;
    } else if (options.nearbyIntent && currentLocationAnchor) {
      anchor = currentLocationAnchor;
    } else {
      anchor = explicitNearbyAnchor ?? currentLocationAnchor;
    }
    // 锚点名称本身可能带“超市/医院”等词，判断分类前先把它去掉。
    const anchorLabel = alongTarget?.label ?? anchor?.label;
    const nearbyQueryText = anchorLabel ? query.split(anchorLabel).join(' ') : query;
    const placeCategories = buildPlaceQueryCandidates(nearbyQueryText);
    // 只问“地铁出口”时把出口当作可检索类别，而不是只查地铁站。
    if (placeCategories.length === 0 && isExitQuery(nearbyQueryText)) {
      placeCategories.push('地铁出入口', 'metro-entrance');
    }

    if (alongTarget) {
      const along = queryAlongLineMarkers(spatialContext, {
        line: alongTarget,
        categories: placeCategories,
        limit: 3,
      });
      const alongItems = along?.items ?? [];
      // 道路只有路名采样点，几何连线不代表真实走向；优先按“道路名开头 + 分类筛选”，几何结果兜底。
      const roadNameItems =
        alongTarget.categoryId === 'road'
          ? queryPlacesByRoadName(spatialContext, alongTarget.label, placeCategories, 6)
          : [];
      const items = roadNameItems.length > 0 ? roadNameItems : alongItems;
      const fromRoadName = roadNameItems.length > 0;

      if (along || items.length > 0) {
        spatialApplied = true;
        const firstPlace = items[0];
        if (firstPlace) {
          focusPlace = { id: firstPlace.id, label: firstPlace.label };
        }
        const distanceUnit = alongTarget.categoryId === 'road' ? '距道路' : '距线路';
        addReference({
          title: `${alongTarget.label}沿线`,
          source: '沿线',
          snippet: [
            placeCategories.length > 0 ? `筛选：${placeCategories.join('、')}` : undefined,
            fromRoadName
              ? `按道路名匹配 ${items.length} 个地点`
              : `走廊 ${along?.corridor ?? 300} 格内共 ${items.length} 个地点，按沿线里程排序`,
          ]
            .filter(Boolean)
            .join(' · '),
          tone: 'place',
        });
        for (const item of items) {
          addReference({
            title: item.label,
            source: '沿线',
            href: `/map?marker=${encodeURIComponent(item.id)}`,
            snippet: [
              item.categoryLabel,
              !fromRoadName && item.mileage !== undefined ? `沿线 ${item.mileage} 格` : undefined,
              fromRoadName ? undefined : `${distanceUnit} ${item.distance} 格`,
              item.address,
            ]
              .filter(Boolean)
              .join(' · '),
            cardColor: resolveCategoryColor(item.categoryId),
            tone: 'place',
          });
        }
      }
    } else if (anchor) {
      const radiusMatch = query.match(/(\d{1,4})\s*(?:格|米|方块)/u);
      const radius = radiusMatch
        ? clampNumber(Number(radiusMatch[1]), 20, 5000)
        : Number.POSITIVE_INFINITY;
      const nearby = queryNearbyMarkers(spatialContext, {
        anchor,
        radius,
        categories: placeCategories,
        limit: 3,
      });
      if (nearby) {
        spatialApplied = true;
        // 临时锚点不是站内 POI，不能拿它去查地点公告。
        if (
          anchor.id &&
          ![
            'current-location',
            'navigation-current',
            'navigation-origin',
            'navigation-destination',
          ].includes(anchor.id)
        ) {
          focusPlace = { id: anchor.id, label: anchor.label };
        }
        // 导航锚点写明来源：模拟位置、过期/离线位置或导航终点，避免被当成实时定位。
        const anchorNote = navigationNearbyAnchor?.note;
        addReference({
          title: `${anchor.label}周边`,
          source: '周边',
          snippet: [
            placeCategories.length > 0 ? `筛选：${placeCategories.join('、')}` : undefined,
            Number.isFinite(radius)
              ? `半径 ${radius} 格内共 ${nearby.items.length} 个地点`
              : `共 ${nearby.items.length} 个最近地点`,
            anchorNote,
            '按距离排序',
          ]
            .filter(Boolean)
            .join(' · '),
          tone: 'place',
        });
        for (const item of nearby.items) {
          addReference({
            title: item.label,
            source: '周边',
            href: `/map?marker=${encodeURIComponent(item.id)}`,
            snippet: [item.categoryLabel, `距${anchor.label} ${item.distance} 格`, item.address]
              .filter(Boolean)
              .join(' · '),
            cardColor: resolveCategoryColor(item.categoryId),
            tone: 'place',
          });
        }
      }
    }
  }

  // 地点关联公告：优先用周边/沿线的锚点，其次用问题里点名的地点。
  if (!focusPlace && markersResult.status === 'fulfilled' && markersResult.value) {
    const labelMatched = markersResult.value.snapshot.markers
      .filter(
        (marker) =>
          marker.label.length >= 2 &&
          query.includes(marker.label) &&
          !['player', 'road', 'transit-line'].includes(marker.categoryId ?? ''),
      )
      .sort((left, right) => right.label.length - left.label.length)[0];
    if (labelMatched) {
      focusPlace = { id: labelMatched.id, label: labelMatched.label };
    }
  }

  if (focusPlace) {
    const poiOperations = await withDeadline(
      buildPoiOperationReferences(focusPlace.id, focusPlace.label),
      remainingBudget(),
    );
    if (poiOperations.status === 'fulfilled') {
      for (const reference of poiOperations.value) {
        addReference(reference);
      }
    } else if (poiOperations.status === 'rejected') {
      recordSourceFailure('地点公告', poiOperations.reason);
    }
  }

  const [serviceNoticeOutcome, healthOutcome] = await Promise.all([
    serviceNoticeOutcomePromise,
    healthOutcomePromise,
  ]);
  if (serviceNoticeOutcome.status === 'fulfilled' && healthOutcome.status === 'fulfilled') {
    for (const reference of [...serviceNoticeOutcome.value, ...healthOutcome.value]) {
      addReference(reference);
    }
  } else {
    if (serviceNoticeOutcome.status === 'rejected') {
      recordSourceFailure('停运公告', serviceNoticeOutcome.reason);
    }
    if (healthOutcome.status === 'rejected') {
      recordSourceFailure('线网健康', healthOutcome.reason);
    }
  }

  if (scheduleResult.status === 'fulfilled' && scheduleResult.value) {
    statuses.push(scheduleResult.value.meta.sourceStatus);
    const trips = scheduleResult.value.item?.trips ?? [];
    for (const trip of trips.slice(0, 3)) {
      addReference({
        title: [trip.tripCode, trip.lineName].filter(Boolean).join(' · '),
        source: '班次',
        href: `/travel/schedules?q=${encodeURIComponent(trip.tripCode ?? trip.lineName)}`,
        asOf: trip.publishedAt,
        tone: 'schedule',
        snippet: [
          `运营日 ${scheduleResult.value.item?.serviceDate ?? scheduleIntent?.serviceDate ?? '今天'}`,
          trip.serviceLabel,
          trip.serviceNature,
          [
            trip.originStationName ?? trip.stationNames[0],
            trip.destinationStationName ?? trip.stationNames.at(-1),
          ]
            .filter(Boolean)
            .join(' - '),
          [trip.departureTime, trip.arrivalTime].filter(Boolean).join(' - '),
          trip.routeNote,
          trip.fareText,
          trip.ticketing?.status === 'order_available'
            ? '可在线购票'
            : trip.ticketing?.status === 'legacy_reference_only'
              ? '仅可查询班次'
              : undefined,
          trip.ticketing?.availableCapacity === undefined
            ? undefined
            : `余票 ${trip.ticketing.availableCapacity}`,
        ]
          .filter(Boolean)
          .join(' · '),
      });
    }
  }

  if (operationsResult.status === 'fulfilled') {
    statuses.push(operationsResult.value.meta.sourceStatus);
    const matches = rankSearchMatches(
      operationsResult.value.items,
      query,
      (item) => [
        item.title,
        item.excerpt,
        item.categoryId,
        ...(item.customTags ?? []),
        ...(item.tags ?? []),
      ],
      2,
      // 路线/空间问题里只保留会影响出行的公告（停运、调整、施工等）。
      {
        // 公告正文命中优先，裸实体名（3路/临东站）也要能召回公告。
        strictEntity: false,
        filter: (item) =>
          !spatialQueryIntent ||
          /(停运|停开|调整|施工|绕行|改道|封路|限行|接驳|站点)/u.test(
            `${item.title} ${item.excerpt ?? ''}`,
          ),
      },
    );
    for (const item of matches) {
      addReference({
        title: item.title,
        source: '运营',
        href: `/operations/${encodeURIComponent(item.id)}`,
        asOf: item.publishedAt,
        snippet: item.excerpt,
        imageUrl: item.coverImageUrl,
        tone: 'operation',
      });
    }

    // 列表接口只有摘要，长公告里的具体项目/时间在正文中；命中前两条时补读正文。
    const topMatches = matches.slice(0, 2);
    const contexts = await Promise.all(
      topMatches.map((item) =>
        readOperationDetail(item.id)
          .then((detail) =>
            detail.item?.markdown ? extractRelevantParagraphs(detail.item.markdown, query) : '',
          )
          .catch(() => ''),
      ),
    );
    for (const [index, context] of contexts.entries()) {
      if (!context) {
        continue;
      }
      const item = topMatches[index];
      const reference = references.find(
        (entry) => entry.source === '运营' && entry.title === item.title,
      );
      if (reference) {
        reference.context = context;
      }
    }
  }

  if (servicesResult.status === 'fulfilled') {
    statuses.push(servicesResult.value.meta.sourceStatus);
    const entries = servicesResult.value.items.flatMap((group) =>
      group.items.map((entry) => ({ entry, groupTitle: group.title })),
    );
    const matches = rankSearchMatches(
      entries,
      query,
      ({ entry, groupTitle }) => [entry.title, entry.description, groupTitle, entry.href],
      2,
      // 服务条目按正文宽召回，裸实体名也能命中“临东站售票”等服务。
      { strictEntity: false },
    );
    for (const { entry, groupTitle } of matches) {
      addReference({
        title: entry.title,
        source: '服务',
        href: entry.href,
        asOf: entry.publishedAt,
        snippet: [groupTitle, entry.description].filter(Boolean).join(' · '),
        tone: 'service',
      });
    }
  }

  let timetableApplied = false;

  if (transitResult.status === 'fulfilled') {
    statuses.push(transitResult.value.meta.sourceStatus);
    const lines = transitResult.value.lines;
    const timetableReferences = buildLineTimetableReferences(query, lines);
    timetableApplied = timetableReferences.length > 0;
    for (const reference of timetableReferences) {
      addReference(reference);
    }
    // 用户点名了具体线路时，只返回这条线，避免其他线路因站点名称里的泛词被带进来。
    // 已经有路线规划入口时不再重复列线路，给地点和公告留引用名额。
    const mentionedLines = lines.filter((line) => query.includes(line.name));
    // 纯线路号（999路/881路支线）必须整名命中；未收录时直接说明，不拿相近线路凑数。
    const lineNumberOnly = /^\s*\d{1,4}路(?:区间|支线)?\s*$/u.test(query);
    if (lineNumberOnly && mentionedLines.length === 0) {
      entityRecallNotes.push(`站内线路资料里没有「${query.trim()}」，不要用相近线路代替。`);
    }
    const matches =
      hasPrefilledRoutePlan || (lineNumberOnly && mentionedLines.length === 0)
        ? []
        : rankSearchMatches(
            mentionedLines.length > 0 ? mentionedLines : lines,
            query,
            (line) => [
              line.name,
              line.operator,
              line.firstStationName,
              line.lastStationName,
              ...line.stationNames,
            ],
            2,
            // 线路号保持整名严格匹配；站名（临东站）按线路站序宽召回。
            { strictEntity: lineNumberOnly },
          );
    for (const line of matches) {
      const stationNames = line.stationNames.slice(0, 40);
      const statusLabel = getTransitLineOperationStatusLabel(line.operationStatus);
      addReference({
        title: statusLabel ? `${line.name}（${statusLabel}）` : line.name,
        source: '线路',
        href: `/map?line=${encodeURIComponent(line.id)}`,
        color: line.color,
        tone: 'line',
        snippet: [
          statusLabel,
          line.firstStationName && line.lastStationName
            ? `${line.firstStationName} → ${line.lastStationName}`
            : undefined,
          stationNames.length > 0
            ? `经过 ${line.stationNames.length} 站：${stationNames.join(' → ')}${
                line.stationNames.length > stationNames.length ? ' …' : ''
              }`
            : (line.operator ?? '站序未登记（以线路详情页为准）'),
          line.fare,
        ]
          .filter(Boolean)
          .join(' · '),
      });
    }
  }

  if (stationsResult.status === 'fulfilled' && !hasPrefilledRoutePlan) {
    statuses.push(stationsResult.value.meta.sourceStatus);
    const matches = rankSearchMatches(
      stationsResult.value.items,
      query,
      (station) => [station.lineName, station.stationName],
      2,
      // 站点名称由“线路 · 站点”组成，按正文宽召回，避免裸站名被整串严格匹配误杀。
      { strictEntity: false },
    );
    for (const station of matches) {
      addReference({
        title: `${station.lineName} · ${station.stationName}`,
        source: '站点',
        tone: 'station',
        snippet: buildStationSnippet(station),
      });
    }
  }

  if (
    markersResult.status === 'fulfilled' &&
    markersResult.value &&
    !spatialApplied &&
    !timetableApplied
  ) {
    statuses.push(markersResult.value.meta.sourceStatus);
    const placeMarkers = markersResult.value.snapshot.markers.filter(
      (marker) => marker.categoryId !== 'player',
    );
    const getMarkerValues = (marker: SpatialMarker) =>
      buildMarkerSearchValues(marker, categoryNames, locale);
    // 地点名称差异大（“尚瑞超市”对“有哪些超市”“工厂”对“产业设施”），允许关键词级兜底并补充分类名。
    const placeCandidates = buildPlaceQueryCandidates(query);
    // 有明确类别意图时先收敛到目标分类：否则城市名等同分项会先占满名额，
    // 让“值得去的地方”退化成数据里最靠前的基础设施。
    const categoryScopedMarkers =
      placeCandidates.length > 0
        ? filterMarkersByCategories(placeMarkers, placeCandidates, categoryNames, locale)
        : [];
    const searchPool = categoryScopedMarkers.length > 0 ? categoryScopedMarkers : placeMarkers;
    // 类型后缀（地铁站/公交站/火车站/停车场）约束实体类别，并先给出同名消歧说明。
    const typeConstraint = detectEntityTypeConstraint(query);
    let markerPool = searchPool;
    if (typeConstraint) {
      const disambiguation = buildEntityTypeDisambiguation({
        constraint: typeConstraint,
        markers: placeMarkers,
        lines: transitResult.status === 'fulfilled' ? transitResult.value.lines : [],
      });
      if (disambiguation.note) {
        entityRecallNotes.push(disambiguation.note);
      }
      for (const candidate of disambiguation.candidates) {
        const marker = placeMarkers.find(
          (entry) => entry.label === candidate.label && entry.categoryId === candidate.categoryId,
        );
        if (!marker) {
          continue;
        }
        addReference({
          title: marker.label,
          source: '地点',
          href: `/map?marker=${encodeURIComponent(marker.id)}`,
          asOf: markersResult.value.snapshot.fetchedAt,
          color: marker.accentColor,
          cardColor: resolveCategoryColor(marker.categoryId),
          tone: 'place',
          snippet: buildMarkerSnippet(marker, categoryNames, locale),
        });
      }
      const typedPool = searchPool.filter((marker) =>
        typeConstraint.categoryIds.includes(marker.categoryId ?? ''),
      );
      // 类型明确但站内没有该类数据时保持空池，不能回退到未过滤地点池。
      markerPool = typedPool;
    }
    const matches = rankSearchMatches(markerPool, query, getMarkerValues, 3, {
      // 只有带明确类别意图时才做关键词兜底；裸实体名不做，避免无关地点占满引用。
      allowLoose: placeCandidates.length > 0 || Boolean(options.nearbyIntent),
      // 类型消歧和裸实体名都走严格候选；类别词走宽召回。
      strictEntity: Boolean(typeConstraint) || placeCandidates.length === 0,
      getLooseValues: (marker) => [marker.label, ...Object.values(marker.localizedLabels ?? {})],
      extraCandidates: placeCandidates,
      areaNames: administrativeAreaNames,
    });
    // 用户问的是某一类地点时，额外补两条同类地点，避免被线路名或站点名挤掉。
    const categoryMatches =
      placeCandidates.length > 0
        ? rankSearchMatches(markerPool, placeCandidates.join(' '), getMarkerValues, 2, {
            extraCandidates: placeCandidates,
            areaNames: administrativeAreaNames,
          })
        : [];
    // 裸实体名没有精确命中时，只提示一条近名候选，并明确“不是同一对象”，不占用引用。
    if (!typeConstraint && matches.length === 0 && categoryMatches.length === 0) {
      const similarName = findSimilarEntityName(
        query,
        placeMarkers.map((marker) => marker.label),
      );
      if (similarName) {
        entityRecallNotes.push(
          `站内没有找到与「${query.trim()}」完全同名的地点；相近名称是「${similarName}」，但它不是同一对象，不能当作该实体回答。`,
        );
      }
    }

    // 没有唯一对象的“那个广场/哪个商场”先澄清，不直接罗列全部结论。
    clarification = detectClarificationState(
      query,
      placeMarkers.map((marker) => marker.label),
    );
    // 两段检索可能命中同一条地点，合并时按 id 去重，避免参考答案出现重复卡片。
    const seenMarkers = new Set<string>();
    const markerMatches = [...matches, ...categoryMatches];
    // 澄清状态把候选地点放进引用，模型只需追问“具体哪一个”。
    if (clarification) {
      for (const candidate of clarification.candidates) {
        const marker = placeMarkers.find((entry) => entry.label === candidate);
        if (marker && !markerMatches.includes(marker)) {
          markerMatches.push(marker);
        }
      }
    }
    for (const marker of markerMatches) {
      if (seenMarkers.has(marker.id)) {
        continue;
      }
      seenMarkers.add(marker.id);
      addReference({
        title: marker.label,
        source: '地点',
        href: `/map?marker=${encodeURIComponent(marker.id)}`,
        asOf: markersResult.value.snapshot.fetchedAt,
        color: marker.accentColor,
        cardColor: resolveCategoryColor(marker.categoryId),
        tone: 'place',
        snippet: buildConsistentMarkerSnippet(marker),
      });
    }
    // 没有精确命中时记录近名候选；只用于“不是同一对象”提示，不当作答案。
    if (!clarification && matches.length === 0 && categoryMatches.length === 0) {
      similarNames = findSimilarEntityNames(
        query,
        placeMarkers.map((marker) => marker.label),
      );
    }
  }

  const faqContent = getLocalizedFaqContent(locale);
  const faqEntries = faqContent.groups.flatMap((group) =>
    group.items.map((item) => ({ item, groupTitle: group.title })),
  );
  const faqMatches = rankSearchMatches(
    faqEntries,
    query,
    ({ item, groupTitle }) => [
      item.question,
      faqAnswerText(item.answer),
      groupTitle,
      ...(item.keywords ?? []),
    ],
    3,
    // FAQ 以自然语言正文为主，短问句也要宽召回，不能用裸实体硬门槛。
    { strictEntity: false },
  );
  for (const { item } of faqMatches) {
    addReference({
      title: item.question,
      source: 'FAQ',
      href: `/services/faq#${item.id}`,
      snippet: faqAnswerText(item.answer),
      tone: 'faq',
    });
  }

  const unavailable = statuses.includes('unavailable') || sourceFailureNames.length > 0;
  const timedOut = sourceTimeoutNames.length > 0;
  const sourceStatus: DataSourceStatus =
    references.length > 0 ? 'ready' : unavailable || timedOut ? 'unavailable' : 'not_configured';
  const asOf = references
    .map((reference) => reference.asOf)
    .filter((value): value is string => Boolean(value))
    .sort((left, right) => right.localeCompare(left))[0];
  const failureSourceNames = [...new Set([...sourceTimeoutNames, ...sourceFailureNames])];
  const failureGuidance = buildEmptyRetrievalGuidance({
    timedOut,
    unavailable,
    sourceNames: failureSourceNames,
  });
  const outcome: AssistantRetrievalOutcome = clarification
    ? 'clarification'
    : references.length > 0
      ? unavailable || timedOut
        ? 'degraded'
        : 'found'
      : unavailable || timedOut
        ? 'unavailable'
        : similarNames.length > 0
          ? 'name_similar'
          : 'empty';
  const outcomeGuidance = buildOutcomeGuidance({
    outcome,
    similarNames,
    clarification,
    failedSources: failureSourceNames,
  });

  return {
    references,
    contextText: [
      buildContextText(references, { timedOut, unavailable }),
      entityRecallNotes.length > 0 ? `实体召回说明：${entityRecallNotes.join(' ')}` : '',
      capabilityNotes.length > 0 ? `组合查询能力说明：${capabilityNotes.join(' ')}` : '',
      stationAttributeNotes.length > 0 ? `站点属性说明：${stationAttributeNotes.join(' ')}` : '',
      stationConsistencyNotes.length > 0
        ? `数据口径说明：${[...new Set(stationConsistencyNotes)].join(' ')}`
        : '',
      spatialApplied
        ? '周边/沿线距离统一按地图坐标的直线距离（地图格）计算；与其他资料中的路径距离不是同一基准，回答时不要混用。'
        : '',
      outcomeGuidance,
      sourceTimeoutNames.length > 0
        ? `以下数据源检索超过 ${retrievalBudgetMs / 1000} 秒并已跳过：${sourceTimeoutNames.join('、')}。超时不等于没有数据。`
        : '',
      sourceFailureNames.length > 0
        ? `以下数据源返回错误或暂时不可用：${sourceFailureNames.join('、')}。不能把这些来源当作“没有收录”。`
        : '',
      references.length === 0 ? failureGuidance : '',
      easterEggContext,
      describeWikiStatus(wikiResult),
    ]
      .filter(Boolean)
      .join('\n\n'),
    sourceStatus,
    asOf,
    generatedAt: new Date().toISOString(),
    outcome,
    failedSources: failureSourceNames.length > 0 ? failureSourceNames : undefined,
    similarNames: similarNames.length > 0 ? similarNames : undefined,
  };
}

/** 空结果时区分“正常检索后没有匹配”和“数据源超时/不可用”。 */
export function buildEmptyRetrievalGuidance(input: {
  timedOut: boolean;
  unavailable: boolean;
  sourceNames?: string[];
}): string {
  if (input.timedOut || input.unavailable) {
    return `部分数据源${input.timedOut ? '检索超时' : '暂时不可用'}${
      input.sourceNames?.length ? `（${input.sourceNames.join('、')}）` : ''
    }：不能据此判断站内没有收录，也不能说“站内没有收录”。请明确告诉用户“数据源暂时不可用或检索超时”，建议稍后重试；只有已完成且正常返回的来源才能说没有匹配。`;
  }
  return '检索已完成，但本轮没有找到匹配的站内资料：只有这种情况下才能说“站内暂未收录/没有匹配”，并可建议用户换用更完整的线路名、站名或稍后再来。';
}

/** 把 Wiki 的检索状态告诉模型，避免把超时或服务不可用说成“站内没有收录”。 */
function describeWikiStatus(wikiResult: PromiseSettledResult<WikiSearchOutcome>): string {
  const status = wikiResult.status === 'fulfilled' ? wikiResult.value.status : 'unavailable';
  if (status === 'timeout') {
    return 'Wiki 检索请求超时：不能据此判断站内没有收录 Wiki 条目。';
  }
  if (status === 'unavailable') {
    return 'Wiki 检索暂时不可用：不能据此判断站内没有收录 Wiki 条目。';
  }
  if (status === 'empty') {
    return 'Wiki 检索已完成，但没有匹配的 Wiki 条目。';
  }
  return '';
}

const wikiQuestionPattern =
  /是什么|是甚麼|是谁|是誰|怎么样|怎麼樣|为什么|為什麼|为啥|為啥|怎么|怎麼|如何|请问|請問|帮我|幫我|我想|我要|能不能|可不可以|可以吗|可以嗎|有哪些|有什么|有什麼|哪里|哪裡|哪些|在哪|在哪儿|多少|多久|吗|嗎|呢/g;

/** Wiki 检索需要去掉疑问词，否则 MediaWiki 难以命中中文短语。 */
function buildWikiQuery(query: string): string {
  const segments = query
    .replace(/[？?！!。，,、；;：:]/g, ' ')
    .replace(wikiQuestionPattern, ' ')
    .split(/\s+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length >= 2);

  if (segments.length === 0) {
    return query.trim();
  }

  return [...segments].sort((left, right) => right.length - left.length)[0].slice(0, 60);
}

/** 从问题里找出站内已收录的道路名，支持“中华路沿线”这种没有数字线路名的问法。 */
function findRoadLabel(query: string, markers: SpatialMarker[]): string | undefined {
  const labels = new Set<string>();
  for (const marker of markers) {
    if (marker.categoryId === 'road' && marker.label.length >= 2 && query.includes(marker.label)) {
      labels.add(marker.label);
    }
  }
  return [...labels].sort((left, right) => right.length - left.length)[0];
}

/** 道路数据是多个同名采样点，按主方向排序后当作一条近似折线。 */
function buildRoadAlongMarker(markers: SpatialMarker[], label: string): SpatialMarker | undefined {
  const points: Array<[number, number]> = [];
  for (const marker of markers) {
    if (marker.categoryId !== 'road' || marker.label !== label) {
      continue;
    }
    if (marker.geometry.type === 'Point') {
      points.push([marker.geometry.coordinates[0], marker.geometry.coordinates[1]]);
    }
  }
  if (points.length < 2) {
    return undefined;
  }

  const xs = points.map((point) => point[0]);
  const zs = points.map((point) => point[1]);
  const xRange = Math.max(...xs) - Math.min(...xs);
  const zRange = Math.max(...zs) - Math.min(...zs);
  const chain = [...points].sort((left, right) =>
    xRange >= zRange ? left[0] - right[0] : left[1] - right[1],
  );

  return {
    id: `road-along-${encodeURIComponent(label)}`,
    label,
    categoryId: 'road',
    geometry: { type: 'MultiPoint', coordinates: chain },
  };
}

/** 道路沿线兜底：按“道路名开头”找地点，再套用同一套分类筛选。 */
function queryPlacesByRoadName(
  context: SpatialMarkerContext,
  roadLabel: string,
  categories: string[],
  limit: number,
): SpatialPlaceItem[] {
  return context.markers
    .filter(
      (marker) =>
        marker.categoryId !== 'player' &&
        marker.categoryId !== 'road' &&
        marker.label.startsWith(roadLabel) &&
        matchesSpatialCategory(marker, categories, context),
    )
    .slice(0, limit)
    .map((marker) => toSpatialPlaceItem(marker, context, { distance: 0 }));
}

/** 地点检索的打分字段；站内搜索与工具调用共用同一套字段，避免结果不一致。 */
export function buildMarkerSearchValues(
  marker: SpatialMarker,
  categoryNames: Map<string, string>,
  locale: LocaleCode,
): Array<string | undefined> {
  return [
    marker.label,
    marker.secondaryLabel,
    marker.categoryId,
    marker.address,
    marker.description,
    marker.floorLabel,
    marker.parentLabel,
    getMarkerCategoryLabel(marker.categoryId, categoryNames, locale),
    ...Object.values(marker.localizedLabels ?? {}),
    ...(marker.facilities?.flatMap((facility) => [facility.description, facility.symbolIcon]) ??
      []),
  ];
}

/** 设施类别 name 到可读标签；未知图标保留原始 id，避免丢失类别信息。 */
const facilityCategoryLabels: Record<string, string> = {
  elevator: '无障碍电梯',
  escalator: '自动扶梯',
  'escalator-and-stairs': '扶梯与楼梯',
  stairs: '楼梯',
  restroom: '卫生间',
  'mens-restroom': '男卫生间',
  'womens-restroom': '女卫生间',
  'accessible-restroom': '无障碍卫生间',
  'family-restroom': '家庭卫生间',
  'nursing-room': '母婴室',
  'wheelchair-lift': '轮椅升降机',
  'accessible-ramp': '无障碍坡道',
  wheelchair: '轮椅',
  'ticket-machine': '售票机',
  'passenger-service-center': '客服中心',
  'waiting-room': '候车室',
  'meeting-point': '集合点',
  exit: '出入口',
};

export function buildMarkerSnippet(
  marker: {
    categoryId?: string;
    address?: string;
    floorLabel?: string;
    description?: string;
    openingHours?: string;
    facilities?: Array<{ symbolIcon?: string; description: string }>;
  },
  categoryNames: Map<string, string>,
  locale: LocaleCode,
): string {
  const facilities = marker.facilities
    ?.map((facility) => {
      const label = facility.symbolIcon
        ? (facilityCategoryLabels[facility.symbolIcon] ?? facility.symbolIcon)
        : '';
      if (!label) {
        return facility.description;
      }
      return facility.description && facility.description !== label
        ? `${label}（${facility.description}）`
        : label;
    })
    .filter(Boolean)
    .slice(0, 8)
    .join('、');

  return [
    getMarkerCategoryLabel(marker.categoryId, categoryNames, locale),
    marker.floorLabel ? `位置：${marker.floorLabel}` : undefined,
    marker.address,
    marker.description,
    marker.openingHours,
    facilities ? `设施：${facilities}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function buildStationSnippet(station: TransitStationDetailSnapshot): string {
  const facilities = [...station.facilities, ...(station.facilitiesUpwards ?? [])]
    .slice(0, 8)
    .map((facility) => [facility.type, facility.floor].filter(Boolean).join('@'))
    .filter(Boolean)
    .join('、');
  const exits = (station.exits ?? [])
    .slice(0, 6)
    .map((exit) => [exit.code, exit.floor, exit.description].filter(Boolean).join(' '))
    .filter(Boolean)
    .join('；');

  return [
    facilities ? `设施：${facilities}` : undefined,
    exits ? `出口：${exits}` : undefined,
    station.transfers.length > 0 ? `可换乘 ${station.transfers.length} 条线路` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function rankSearchMatches<T>(
  items: T[],
  query: string,
  getValues: (item: T) => Array<string | undefined | null>,
  limit: number,
  options: {
    allowLoose?: boolean;
    /** 关键词兜底时只看名称类字段，避免地址或描述里的泛词把无关条目带进来。 */
    getLooseValues?: (item: T) => Array<string | undefined | null>;
    /** 补充口语词对应的站内分类名，例如“工厂”对应“产业设施”。 */
    extraCandidates?: string[];
    /** 后台已挂的行政区名；用于识别“某地有什么”里的范围词。 */
    areaNames?: string[];
    /** 打分前的硬过滤，例如路线问题只保留会影响出行的公告。 */
    filter?: (item: T) => boolean;
    /**
     * 是否允许“一个错别字”的模糊实体兜底。默认只在问句带检索意图时开启：
     * 裸实体名（“万达广场”“中心站”）一旦允许近名，就会被无关地点填满引用。
     */
    allowFuzzyEntity?: boolean;
    /**
     * 裸实体名只接受实体级命中，标题里的二元片段不能单独构成候选。
     * 默认关闭；只有同名类型消歧等明确需要“精确实体”的路径才开启，
     * 避免裸类别词（停车场/超市/医院/工厂）和裸实体名的公告/服务命中被误杀。
     */
    strictEntity?: boolean;
  } = {},
): T[] {
  // 行政区名在“某地有什么”这类问句里表示范围，不参与实体匹配。
  // 否则“临东”会让所有同名前缀地点拿到相同分数，按数据顺序挤满名额。
  const scopedQuery = stripAdministrativeAreaScope(query, options.areaNames);
  // 裸实体名默认走严格候选；类别词、公告、服务、FAQ、站点由调用方显式关闭。
  // 这样 #97 的 999路/万达广场/荧光广场/中心站/那个车几点 默认就是硬门槛。
  const strictEntity = options.strictEntity ?? isBareEntityQuery(scopedQuery);
  const allowFuzzyEntity =
    options.allowFuzzyEntity ??
    (allowsFuzzyEntityRecall(scopedQuery) && !isAnaphoricEntityQuery(scopedQuery));
  const candidates = buildQueryCandidates(scopedQuery);
  // 疑问词只保留语义关键词，避免“有哪些 X”因为“哪些”误命中其他问句。
  const keywordQuery = scopedQuery.replace(queryNoisePattern, ' ').trim() || scopedQuery;
  const keywordTokens = options.allowLoose
    ? buildSearchTokens(keywordQuery).filter((token) => !genericPlaceTokenPattern.test(token))
    : [];
  const synonymCandidates = options.extraCandidates ?? [];
  const sourceItems = options.filter ? items.filter(options.filter) : items;
  const entityCandidates = sourceItems.flatMap((item, index) =>
    getValues(item).flatMap((value) => (value ? [{ index, name: value }] : [])),
  );
  const entityMatches = matchEntityNames(scopedQuery, entityCandidates).filter(
    (match) => allowFuzzyEntity || match.kind !== 'fuzzy',
  );
  // matchEntityNames 按名称去重（同名只留一条）；线路站序里同一个站名会出现在多条线路上，
  // 这里把命中名称还原到所有含该值的数据项，避免“临东站”只召回第一条线路。
  const entityIndexesByName = new Map<string, number[]>();
  for (const candidate of entityCandidates) {
    const key = normalizeEntityText(candidate.name);
    if (!key) {
      continue;
    }
    const indexes = entityIndexesByName.get(key);
    if (indexes) {
      indexes.push(candidate.index);
    } else {
      entityIndexesByName.set(key, [candidate.index]);
    }
  }
  const matchedEntityScores = new Map<number, number>();
  for (const match of entityMatches) {
    for (const index of entityIndexesByName.get(match.normalizedName) ?? [match.index]) {
      matchedEntityScores.set(index, Math.max(matchedEntityScores.get(index) ?? 0, match.score));
    }
  }
  const normalizedEntityCandidates = entityMatches.flatMap((match) => [
    match.normalizedName,
    normalizeLineName(match.name),
  ]);
  const scored = sourceItems.map((item, itemIndex) => {
    const values = getValues(item);
    const haystack = buildSearchHaystack(values);
    // 约定第一个字段是标题：标题命中单独加权，避免“简介里提到一次”压过真正的实体。
    const titleHaystack = buildSearchHaystack(values.slice(0, 1));
    // 实体匹配也要分层：直名 260 > 拼音 220 > 编辑距离兜底 180。
    // 旧实现把模糊实体和直名同样按 260 计分，排序无法把 K881路 纠正回 881路。
    const entityScore = matchedEntityScores.get(itemIndex);
    const entityTitleScore =
      entityScore === undefined ? 0 : entityScore >= 300 ? 260 : entityScore >= 240 ? 220 : 180;
    const titleDirectScore = strictEntity
      ? entityTitleScore
      : Math.max(
          entityTitleScore,
          matchScore(titleHaystack, [...candidates, ...normalizedEntityCandidates], 200),
        );
    const titleScore = strictEntity
      ? titleDirectScore
      : Math.max(titleDirectScore, scoreSearchMatch(titleHaystack, keywordQuery) * 2);
    // 与站内搜索保持一致：整串（或去掉疑问词后的关键词）命中优先级最高。
    const directScore = strictEntity ? 0 : matchScore(haystack, candidates, 100);
    // 用户原话里的关键词比“口语词映射出的分类名”更贴近意图，权重更高。
    const tokenScore = strictEntity ? 0 : matchScore(haystack, keywordTokens, 80);
    const synonymScore = strictEntity ? 0 : matchScore(haystack, synonymCandidates, 60);
    const score = strictEntity
      ? titleDirectScore
      : Math.max(titleScore, directScore, scoreSearchMatch(haystack, keywordQuery));
    const looseScore = strictEntity
      ? titleDirectScore
      : Math.max(
          titleScore,
          directScore,
          tokenScore,
          synonymScore,
          options.getLooseValues
            ? scoreSearchMatch(buildSearchHaystack(options.getLooseValues(item)), keywordQuery)
            : score,
        );
    return { item, score, looseScore, titleMatched: titleDirectScore > 0 };
  });

  // 标题命中严格排在前：只用分数取 max 时，长正文的碎片命中可能反超标题。
  // 标题判定使用整串/去疑问词/空格片段候选，而不是任意二元片段，避免标题沾到一个常用词就被抬高。
  const strict = scored
    .filter((entry) => entry.score >= minimumMatchScore)
    .sort(
      (left, right) =>
        Number(right.titleMatched) - Number(left.titleMatched) || right.score - left.score,
    )
    .slice(0, limit);
  if (!options.allowLoose || strict.length >= limit) {
    return strict.map((entry) => entry.item);
  }

  const chosen = new Set(strict.map((entry) => entry.item));
  const loose = scored
    .filter((entry) => entry.looseScore >= minimumLooseMatchScore && !chosen.has(entry.item))
    .sort(
      (left, right) =>
        Number(right.titleMatched) - Number(left.titleMatched) ||
        right.looseScore - left.looseScore,
    )
    .slice(0, limit - strict.length);

  return [...strict, ...loose].map((entry) => entry.item);
}

/** 只有明确在问动态/视频时才引入 B 站内容，避免每条问题都被社交动态占位。 */
const socialIntentPattern = /(动态|视频|b站|up主|混剪|十周年|作品|发布|照片)/i;

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 按分类 id 或分类名筛地点；候选词既有中文名（景点）也有 id（scenery）。 */
function filterMarkersByCategories(
  markers: SpatialMarker[],
  candidates: string[],
  categoryNames: Map<string, string>,
  locale: LocaleCode,
): SpatialMarker[] {
  const normalizedCandidates = candidates
    .map((candidate) => normalizeSearchText(candidate))
    .filter(Boolean);
  if (normalizedCandidates.length === 0) {
    return markers;
  }

  return markers.filter((marker) => {
    const categoryId = normalizeSearchText(marker.categoryId ?? '');
    const categoryLabel = normalizeSearchText(
      getMarkerCategoryLabel(marker.categoryId, categoryNames, locale) ?? '',
    );

    return normalizedCandidates.some(
      (candidate) =>
        // 英文 id 必须精确匹配：前缀匹配会让 park 吞掉 parking。
        categoryId === candidate || (categoryLabel.length > 0 && categoryLabel.includes(candidate)),
    );
  });
}

/** 命中候选词时按权重计分，越贴近用户原话权重越高。 */
function matchScore(haystack: string, candidates: string[], base: number): number {
  return candidates.reduce(
    (best, candidate) =>
      candidate && haystack.includes(candidate) ? Math.max(best, base + candidate.length) : best,
    0,
  );
}

/** 归一化检索候选：整串、去掉疑问词后的关键词、以及按空格切出的片段。 */
export function buildQueryCandidates(query: string): string[] {
  const candidates = new Set<string>();
  const normalize = (value: string) =>
    normalizeSearchText(value.replace(/[？?！!。，,、；;：:（）()【】[\]"'“”‘’]/g, ' '));

  const whole = normalize(query);
  if (whole) {
    candidates.add(whole);
  }

  const keywords = normalize(query.replace(queryNoisePattern, ' '));
  if (keywords) {
    candidates.add(keywords);
  }

  for (const segment of query.split(/\s+/)) {
    const normalized = normalize(segment);
    if (normalized) {
      candidates.add(normalized);
    }
  }

  return [...candidates].filter((candidate) => candidate.length >= 2);
}

/** 把 ISO 时间转成模型和用户都能直接读的日期。 */
export function formatReferenceDate(value: string | undefined): string {
  if (!value) {
    return '';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 从长公告正文里挑出与问题最相关的段落，供模型回答具体项目与时间。 */
function extractRelevantParagraphs(markdown: string, query: string, limit = 3): string {
  const paragraphs = markdown
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // 按句子切分：长公告里一个段落可能包含多个项目，按句子才能挑到“临东大学”那一句。
    .split(/(?<=[。！？；])|\n+/u)
    .map((paragraph) =>
      paragraph
        .replace(/\*\*|`|>/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((paragraph) => paragraph.length >= 12);
  if (paragraphs.length === 0) {
    return '';
  }

  // 中文问句用 2 字片段打分，避免依赖分词；“2026年”“临东大学”这类词都能命中。
  // 用段落频率做逆权重，避免“临东市服务器”这类全文高频词把真正相关的段落压下去。
  const bigrams = buildBigrams(query);
  const years = [...new Set(query.match(/20\d{2}/g) ?? [])];
  const documentFrequency = new Map<string, number>();
  for (const gram of bigrams) {
    documentFrequency.set(
      gram,
      paragraphs.reduce((count, paragraph) => (paragraph.includes(gram) ? count + 1 : count), 0),
    );
  }

  const scored = paragraphs.map((paragraph, index) => {
    const score = bigrams.reduce((total, gram) => {
      if (!paragraph.includes(gram)) {
        return total;
      }
      return total + 1 / (1 + (documentFrequency.get(gram) ?? 0));
    }, 0);
    // 年份是强限定词：“2026 年计划”不应被“2025 年年度报告”的开头段压过去。
    const yearBonus = years.some((year) => paragraph.includes(year)) ? 3 : 0;
    return { paragraph, index, score: score + yearBonus };
  });

  const matched = scored
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit);
  const selected = (matched.length > 0 ? matched : scored.slice(0, limit)).sort(
    (left, right) => left.index - right.index,
  );

  return selected.map((entry) => entry.paragraph.slice(0, 600)).join('\n');
}

function buildBigrams(query: string): string[] {
  const normalized = query.replace(/[^\p{Letter}\p{Number}]+/gu, '');
  const grams = new Set<string>();
  for (let index = 0; index + 2 <= normalized.length; index += 1) {
    const gram = normalized.slice(index, index + 2);
    // 纯数字片段在长文里噪音太大，只保留带文字的片段。
    if (!/^\d{2}$/u.test(gram)) {
      grams.add(gram);
    }
  }
  return [...grams].slice(0, 80);
}

/** 预填 Issue 标题与模板，减少用户提交反馈的门槛。 */
function buildFeedbackIssueUrl(query: string, locale: LocaleCode): string {
  const summary = query.replace(/\s+/g, ' ').trim().slice(0, 60);
  const title = `${locale === 'en' ? '[Feedback]' : '[问题反馈]'} ${summary}`.trim();
  const body =
    locale === 'en'
      ? [
          '**What happened**',
          '',
          '**Steps to reproduce**',
          '1. ',
          '',
          '**Page**',
          '',
          '**When**',
          '',
          '**Screenshot**',
          '',
        ].join('\n')
      : [
          '**问题描述**',
          '',
          '**复现步骤**',
          '1. ',
          '',
          '**页面地址**',
          '',
          '**出现时间**',
          '',
          '**截图**',
          '',
        ].join('\n');

  return `${feedbackIssueBaseUrl}?${new URLSearchParams({ title, body }).toString()}`;
}

/** 群聊位置模糊化：只取最近的地名，不回传坐标；超过一定距离就不说具体地点。 */
function findNearestPlaceLabel(
  location: { x: number; z: number },
  markers: Array<{
    label: string;
    categoryId?: string;
    geometry: { type: string; coordinates?: unknown };
  }>,
): string | undefined {
  let nearestLabel: string | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const marker of markers) {
    if (marker.geometry.type !== 'Point' || !Array.isArray(marker.geometry.coordinates)) {
      continue;
    }
    const [x, z] = marker.geometry.coordinates as [number, number];
    const category = marker.categoryId?.trim().toLowerCase();
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(z) ||
      !category ||
      category === 'player' ||
      category === 'road' ||
      category === 'transit-line'
    ) {
      continue;
    }
    const distance = Math.hypot(x - location.x, z - location.z);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestLabel = marker.label;
    }
  }
  return nearestDistance <= 600 ? nearestLabel : undefined;
}

function buildContextText(
  references: AssistantReference[],
  status: { timedOut?: boolean; unavailable?: boolean } = {},
): string {
  if (references.length === 0) {
    return status.timedOut || status.unavailable
      ? '（部分数据源超时或暂时不可用，本轮没有取得可引用资料；不能据此判定站内没有收录）'
      : '（已完成检索，站内没有匹配资料）';
  }

  return references
    .map((reference) => {
      const lines = [`[${reference.id}] ${reference.source}：${reference.title}`];
      if (reference.asOf) {
        lines.push(`时间：${formatReferenceDate(reference.asOf)}`);
      }
      if (reference.snippet) {
        lines.push(`摘要：${reference.snippet}`);
      }
      if (reference.context) {
        lines.push(`正文摘录：${reference.context}`);
      }
      if (reference.href) {
        lines.push(`站内入口：${reference.href}`);
      }
      return lines.join('\n');
    })
    .join('\n\n');
}
