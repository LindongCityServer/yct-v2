import type { LocaleCode } from '@yct/contracts';
import type { CommonMessageKey } from '../client-i18n';
import { createTranslator } from '../i18n-catalog';

/** 与 `map-navigation-stage.tsx` 的导航页路径保持一致。 */
export const navigationAskPathname = '/map/navigate';

/** 翻译函数签名与 `useI18n().t` / `createTranslator(locale)` 一致。 */
export type NavigationAskTranslate = (
  key: CommonMessageKey,
  values?: Record<string, string | number>,
) => string;

export type NavigationAskPhase = 'prepare' | 'running' | 'paused' | 'arrived';
export type NavigationAskMode = 'walk' | 'taxi';
export type NavigationAskVoiceMode = 'off' | 'concise' | 'standard' | 'detailed';
export type NavigationAskPresence = 'online' | 'offline';
export type NavigationAskPositionSource = 'live' | 'simulated';
export type NavigationAskRouteEvent = 'replanned';

export interface NavigationAskCoordinate {
  label: string;
  /** `[x, z]`，与路线规划/导航 URL 的坐标口径一致。 */
  coordinate: [number, number];
}

export interface NavigationAskProgress {
  distance: number;
  totalDistance: number;
  remainingDistance: number;
  remainingMinutes: number;
  /** 0 基下标（第 1 段为 0）；服务端提示词按下标 + 1 展示。 */
  legIndex: number;
  legCount: number;
  /** 0 基下标（第 1 步为 0）；服务端提示词按下标 + 1 展示。 */
  stepIndex: number;
  stepCount: number;
}

export interface NavigationAskNextAction {
  /** 已本地化的动作文字，如「左转进入中山路」。 */
  label: string;
  roadLabel?: string;
  /** 距下一动作的剩余格数（约）。 */
  distance: number;
  followingLabel?: string;
  followingDistance?: number;
}

export interface NavigationAskPosition {
  x: number;
  z: number;
  /** ISO 时间；live 来自本人位置窄接口，模拟时可省略/给模拟时间。 */
  observedAt: string;
  ageSeconds: number;
  presence?: NavigationAskPresence;
  stale?: boolean;
  source: NavigationAskPositionSource;
}

export interface NavigationAskOffRoute {
  /** 离路线垂距（约，格）。 */
  distance: number;
  /** 只表示「疑似」走反（位移方向/进度回退证据），不宣称精确朝向。 */
  suspectedWrongWay?: boolean;
}

/**
 * 导航页问一问的客户端状态快照。
 * 字段与设计 §4.2 的 `page.navigation` 对齐，`buildNavigationAskPageContext`
 * 会把它转换成 `/api/assistant/chat` 的 `page`（不把实时坐标写进 `search`/`highlights`）。
 *
 * 集成方（stage）在每次导航状态变化时重新构造并传给 `useNavigationAsk`：
 * - `simulated`: 模拟导航 `true`，实时导航 `false`；
 * - `position`: 仅 live 且有新鲜位置时提供（含 `ageSeconds`/`stale`/`presence`）；
 * - `offRoute`: 偏航时提供；`routeEvent`: 重算成功后为 `'replanned'`。
 */
export interface NavigationAskSnapshot {
  phase: NavigationAskPhase;
  simulated: boolean;
  mode: NavigationAskMode;
  optionId?: string;
  title?: string;
  summary?: string;
  roadLabels?: string[];
  origin: NavigationAskCoordinate;
  destination: NavigationAskCoordinate;
  progress: NavigationAskProgress;
  nextAction?: NavigationAskNextAction;
  voiceMode: NavigationAskVoiceMode;
  /** 当前所在道路（stage 的 `navigationView.roadLabel`），用于「我在哪」本地回答。 */
  currentRoadLabel?: string;
  position?: NavigationAskPosition;
  offRoute?: NavigationAskOffRoute;
  routeEvent?: NavigationAskRouteEvent;
}

export interface NavigationAskPageNavigation {
  phase: NavigationAskPhase;
  simulated: boolean;
  mode: NavigationAskMode;
  optionId?: string;
  title?: string;
  summary?: string;
  roadLabels?: string[];
  origin: NavigationAskCoordinate;
  destination: NavigationAskCoordinate;
  progress: NavigationAskProgress;
  nextAction?: NavigationAskNextAction;
  voiceMode: NavigationAskVoiceMode;
  currentRoadLabel?: string;
  position?: NavigationAskPosition;
  offRoute?: NavigationAskOffRoute;
  routeEvent?: NavigationAskRouteEvent;
}

export interface NavigationAskPageHighlight {
  kind: string;
  title: string;
  detail?: string;
}

export interface NavigationAskPageContext {
  pathname: string;
  title: string;
  search: string;
  highlights: NavigationAskPageHighlight[];
  navigation: NavigationAskPageNavigation;
}

export interface NavigationAskFallbackAction {
  kind: 'openAsk' | 'openSettings' | 'login';
  href: string;
  label: string;
  /** 仅 `openAsk` 且集成方提供了 `onOpenFullAsk` 时存在。 */
  onClick?: () => void;
}

export const navigationAskMaxRoadLabels = 6;
export const navigationAskMaxRoadLabelLength = 60;
export const navigationAskMaxQuestionLength = 500;

const fallbackTranslator = createTranslator('zh-CN');

export function resolveNavigationAskTranslator(t?: NavigationAskTranslate): NavigationAskTranslate {
  return t ?? fallbackTranslator;
}

/**
 * 只保留安全查询参数：`tm`（步/车）、`op`（方案 id）、`live`（是否实时意图）。
 * 导航 URL 里的 `o`/`d`/`ol`/`dl` 带路线坐标，不进入 `page.search`；
 * 实时位置只通过 `navigation.position` 明确提供。
 */
export function buildNavigationAskSearchParam(
  snapshot: Pick<NavigationAskSnapshot, 'mode' | 'optionId' | 'simulated'>,
): string {
  const params = new URLSearchParams();
  params.set('tm', snapshot.mode === 'taxi' ? 'taxi' : 'walk');
  const optionId = cleanText(snapshot.optionId, 120);
  if (optionId) {
    params.set('op', optionId);
  }
  if (!snapshot.simulated) {
    params.set('live', '1');
  }
  return `?${params.toString()}`;
}

/**
 * 把导航快照转成 `/api/assistant/chat` 的 `page`。
 *
 * - `highlights` 只放路线摘要（不含实时坐标）；
 * - `search` 只放安全参数（不原样带 `window.location.search`）；
 * - 实时位置只出现在 `navigation.position`，并明确标注 `source`/`ageSeconds`/`stale`；
 * - 所有字符串/数字/枚举都做保守清洗与截断，与服务端白名单互为兜底。
 */
export function buildNavigationAskPageContext(
  snapshot: NavigationAskSnapshot,
  options: { t?: NavigationAskTranslate; title?: string } = {},
): NavigationAskPageContext {
  const t = resolveNavigationAskTranslator(options.t);
  const simulated = snapshot.simulated === true;
  const mode: NavigationAskMode = snapshot.mode === 'taxi' ? 'taxi' : 'walk';
  const phase = normalizePhase(snapshot.phase);
  const progress = normalizeProgress(snapshot.progress);
  const origin = normalizeCoordinate(snapshot.origin, t('navigationAsk.local.unknownOrigin'));
  const destination = normalizeCoordinate(
    snapshot.destination,
    t('navigationAsk.local.unknownPlace'),
  );
  const nextAction = normalizeNextAction(snapshot.nextAction);
  const voiceMode = normalizeVoiceMode(snapshot.voiceMode);
  const roadLabels = normalizeRoadLabels(snapshot.roadLabels);
  const currentRoadLabel = cleanText(snapshot.currentRoadLabel, navigationAskMaxRoadLabelLength);
  const position = normalizePosition(snapshot.position, simulated);
  const offRoute = normalizeOffRoute(snapshot.offRoute);
  const routeEvent = snapshot.routeEvent === 'replanned' ? 'replanned' : undefined;
  const optionId = cleanText(snapshot.optionId, 120);
  const title = cleanText(snapshot.title, 200);
  const summary = cleanText(snapshot.summary, 600);

  const navigation: NavigationAskPageNavigation = {
    phase,
    simulated,
    mode,
    ...(optionId ? { optionId } : {}),
    ...(title ? { title } : {}),
    ...(summary ? { summary } : {}),
    ...(roadLabels.length > 0 ? { roadLabels } : {}),
    origin,
    destination,
    progress,
    ...(nextAction ? { nextAction } : {}),
    voiceMode,
    ...(currentRoadLabel ? { currentRoadLabel } : {}),
    ...(position ? { position } : {}),
    ...(offRoute ? { offRoute } : {}),
    ...(routeEvent ? { routeEvent } : {}),
  };

  const modeLabel = t(mode === 'taxi' ? 'navigationAsk.mode.taxi' : 'navigationAsk.mode.walk');
  const highlightTitle = t(
    simulated ? 'navigationAsk.context.routeTitleSimulated' : 'navigationAsk.context.routeTitle',
    {
      mode: modeLabel,
      origin: origin.label,
      destination: destination.label,
    },
  );
  const highlightDetail = buildRouteHighlightDetail({
    t,
    phase,
    progress,
    nextAction,
  });

  return {
    pathname: navigationAskPathname,
    title: options.title?.trim() || t('map.navigation.title'),
    search: buildNavigationAskSearchParam({ mode, optionId, simulated }),
    highlights: [{ kind: 'route', title: highlightTitle, detail: highlightDetail }],
    navigation,
  };
}

function buildRouteHighlightDetail(input: {
  t: NavigationAskTranslate;
  phase: NavigationAskPhase;
  progress: NavigationAskProgress;
  nextAction?: NavigationAskNextAction;
}): string {
  const { t, phase, progress, nextAction } = input;
  const total = Math.max(0, Math.round(progress.totalDistance));
  const remaining = Math.max(0, Math.round(progress.remainingDistance));
  const minutes = Math.max(1, Math.round(progress.remainingMinutes));
  if (phase === 'prepare') {
    return t('navigationAsk.context.routeDetailPrepare', {
      distance: total,
      minutes,
    });
  }
  if (phase === 'arrived') {
    return t('navigationAsk.context.routeDetailArrived', { distance: total });
  }
  const steps = Math.max(1, progress.stepCount);
  const step = clampInt(progress.stepIndex + 1, 1, steps);
  if (nextAction?.label) {
    return t('navigationAsk.context.routeDetail', {
      step,
      steps,
      nextAction: nextAction.label,
      distance: remaining,
      minutes,
    });
  }
  return t('navigationAsk.context.routeDetailNoNext', {
    step,
    steps,
    distance: remaining,
    minutes,
  });
}

/**
 * 用于判断「导航状态是否发生了结构性变化」（起终点/模式/方案/阶段/总里程）。
 * 位置更新、剩余距离与下一动作的逐步变化不会改变它；hook 用它决定是否关闭旧回答并中止在途请求。
 *
 * 注意：`routeEvent` 是瞬时事件（`'replanned'` 之后调用方会清空），不放进 key——
 * 否则事件清空时也会被当成一次状态变化，可能提前关闭刚弹出的回答。
 * 重算通常同时改变 `optionId`/`totalDistance`/`origin`，足以触发关闭；若调用方需要
 * 「重算必关」，可在重算成功时显式调用 `navigationAsk.cancel()`。
 */
export function buildNavigationAskContextKey(snapshot: NavigationAskSnapshot): string {
  const origin = snapshot.origin;
  const destination = snapshot.destination;
  const progress = snapshot.progress;
  return [
    normalizePhase(snapshot.phase),
    snapshot.simulated === true ? 'sim' : 'live',
    snapshot.mode === 'taxi' ? 'taxi' : 'walk',
    cleanText(snapshot.optionId, 120),
    cleanText(origin?.label, 80),
    safeCoordinateKey(origin?.coordinate),
    cleanText(destination?.label, 80),
    safeCoordinateKey(destination?.coordinate),
    Math.round(safeNumber(progress?.totalDistance, 0)),
  ].join('|');
}

function normalizePhase(value: unknown): NavigationAskPhase {
  switch (value) {
    case 'running':
    case 'paused':
    case 'arrived':
    case 'prepare':
      return value;
    default:
      return 'prepare';
  }
}

function normalizeVoiceMode(value: unknown): NavigationAskVoiceMode {
  switch (value) {
    case 'off':
    case 'concise':
    case 'standard':
    case 'detailed':
      return value;
    default:
      return 'standard';
  }
}

function normalizeProgress(value: NavigationAskProgress | undefined): NavigationAskProgress {
  const totalDistance = nonNegativeNumber(value?.totalDistance);
  // 距离/时间只做非负与有限校验，不在客户端互相推导；服务端白名单会再次校验。
  const distance = nonNegativeNumber(value?.distance);
  const remainingDistance = nonNegativeNumber(value?.remainingDistance);
  const legCount = Math.max(0, Math.trunc(safeNumber(value?.legCount, 0)));
  const stepCount = Math.max(0, Math.trunc(safeNumber(value?.stepCount, 0)));
  // legIndex / stepIndex 一律 0 基；count 已知时 clamp 到 [0, count-1]。
  const legIndex =
    legCount > 0 ? clampInt(Math.trunc(safeNumber(value?.legIndex, 0)), 0, legCount - 1) : 0;
  const stepIndex =
    stepCount > 0 ? clampInt(Math.trunc(safeNumber(value?.stepIndex, 0)), 0, stepCount - 1) : 0;
  return {
    distance,
    totalDistance,
    remainingDistance,
    remainingMinutes: nonNegativeNumber(value?.remainingMinutes),
    legIndex,
    legCount,
    stepIndex,
    stepCount,
  };
}

function normalizeCoordinate(
  value: NavigationAskCoordinate | undefined,
  fallbackLabel: string,
): NavigationAskCoordinate {
  const raw = value?.coordinate;
  const coordinate: [number, number] =
    Array.isArray(raw) && Number.isFinite(raw[0]) && Number.isFinite(raw[1])
      ? [Number(raw[0]), Number(raw[1])]
      : [0, 0];
  return {
    label: cleanText(value?.label, 120) || fallbackLabel,
    coordinate,
  };
}

function normalizeNextAction(
  value: NavigationAskNextAction | undefined,
): NavigationAskNextAction | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const roadLabel = cleanText(value.roadLabel, navigationAskMaxRoadLabelLength);
  const label = cleanText(value.label, 120) || roadLabel;
  if (!label) {
    return undefined;
  }
  const followingLabel = cleanText(value.followingLabel, 120);
  const followingDistanceRaw = value.followingDistance;
  const hasFollowingDistance =
    typeof followingDistanceRaw === 'number' && Number.isFinite(followingDistanceRaw);
  return {
    label,
    ...(roadLabel ? { roadLabel } : {}),
    distance: nonNegativeNumber(value.distance),
    ...(followingLabel ? { followingLabel } : {}),
    ...(hasFollowingDistance ? { followingDistance: nonNegativeNumber(followingDistanceRaw) } : {}),
  };
}

function normalizeRoadLabels(value: string[] | undefined): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const labels: string[] = [];
  for (const item of value) {
    const label = cleanText(item, navigationAskMaxRoadLabelLength);
    if (!label) {
      continue;
    }
    labels.push(label);
    if (labels.length >= navigationAskMaxRoadLabels) {
      break;
    }
  }
  return labels;
}

function normalizePosition(
  value: NavigationAskPosition | undefined,
  simulated: boolean,
): NavigationAskPosition | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const x = safeNumber(value.x, Number.NaN);
  const z = safeNumber(value.z, Number.NaN);
  const observedAt = cleanText(value.observedAt, 40);
  if (!Number.isFinite(x) || !Number.isFinite(z) || !observedAt) {
    return undefined;
  }
  const presence =
    value.presence === 'online' || value.presence === 'offline' ? value.presence : undefined;
  // `simulated` 是权威口径：模拟导航一律标 simulated，实时导航一律标 live，
  // 避免调用方传错 source 时提示词/本地回答把模拟进度当成真实位置（或反之）。
  const source: NavigationAskPositionSource = simulated ? 'simulated' : 'live';
  return {
    x,
    z,
    observedAt,
    ageSeconds: nonNegativeNumber(value.ageSeconds),
    ...(presence ? { presence } : {}),
    ...(typeof value.stale === 'boolean' ? { stale: value.stale } : {}),
    source,
  };
}

function normalizeOffRoute(
  value: NavigationAskOffRoute | undefined,
): NavigationAskOffRoute | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const suspectedWrongWay =
    typeof value.suspectedWrongWay === 'boolean' ? value.suspectedWrongWay : undefined;
  const hasDistance = typeof value.distance === 'number' && Number.isFinite(value.distance);
  if (!hasDistance && suspectedWrongWay === undefined) {
    return undefined;
  }
  return {
    distance: nonNegativeNumber(value.distance),
    ...(suspectedWrongWay !== undefined ? { suspectedWrongWay } : {}),
  };
}

function safeCoordinateKey(value: unknown): string {
  if (!Array.isArray(value) || value.length !== 2) {
    return '';
  }
  const [x, z] = value;
  return Number.isFinite(x) && Number.isFinite(z) ? `${Number(x)},${Number(z)}` : '';
}

function cleanText(value: unknown, maximumLength: number): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maximumLength);
}

function safeNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nonNegativeNumber(value: unknown): number {
  const safe = safeNumber(value, 0);
  return safe > 0 ? safe : 0;
}

function clampNumber(value: number, minimum: number, maximum: number): number {
  if (maximum < minimum) {
    return minimum;
  }
  return Math.min(maximum, Math.max(minimum, value));
}

function clampInt(value: number, minimum: number, maximum: number): number {
  return Math.round(clampNumber(value, minimum, maximum));
}

/** 供测试/调用方读取默认页面标题（zh-CN 兜底）。 */
export function defaultNavigationAskPageTitle(locale: LocaleCode = 'zh-CN'): string {
  return createTranslator(locale)('map.navigation.title');
}
