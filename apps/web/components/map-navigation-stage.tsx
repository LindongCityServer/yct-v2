'use client';

import type {
  ApiListResponse,
  LocaleCode,
  MapMarkerSnapshot,
  MapTileProvidersResponse,
  PoiCategory,
  TileProviderDescriptor,
} from '@yct/contracts';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { appPath } from '../lib/app-paths';
import { useI18n, type CommonMessageKey } from '../lib/client-i18n';
import {
  readSelectedMapTileProviderId,
  writeSelectedMapTileProviderId,
} from '../lib/client-map-settings';
import { publishToastRequested } from '../lib/client-toast-events';
import { buildCourtyardAreaIndex } from '../lib/map-area-poi-kind';
import {
  getNavigationArrivalCamera,
  getNavigationFollowCamera,
  type NavigationViewMode,
} from '../lib/map-navigation/camera';
import { LIVE_NAVIGATION_CONFIG } from '../lib/map-navigation/live-config';
import {
  fetchLiveNavigationLocation,
  fetchNavigationReplan,
  type LiveLocationFetchResult,
  type LiveNavigationLocation,
} from '../lib/map-navigation/live-fetch';
import { getLiveLocationFreshnessLevel } from '../lib/map-navigation/live-location';
import {
  createLiveProgressState,
  evaluateLiveProgress,
  getLiveRemainingMinutes,
  getLiveVoiceSpeedRate,
  pickLiveReplanMode,
  projectLivePosition,
  type LiveProgressState,
} from '../lib/map-navigation/live-progress';
import {
  canTriggerLiveReplan,
  createLiveReplanState,
  recordLiveReplanAttempt,
  recordLiveReplanFailure,
  recordLiveReplanSuccess,
  setLiveReplanning,
  type LiveReplanState,
} from '../lib/map-navigation/live-replan';
import {
  readNavigationPreferences,
  writeNavigationPreferences,
} from '../lib/map-navigation/preferences';
import {
  buildNavigationIndex,
  getNavigationDistanceAtElapsed,
  getNavigationElapsedAtDistance,
  getNavigationEffectiveSpeedRate,
  getNavigationHeadingAtDistance,
  getNavigationPhysicalSpeedKmh,
  getNavigationPointAtDistance,
  getNavigationView,
  isNavigationOffRoadAtDistance,
  type NavigationIndex,
} from '../lib/map-navigation/progress';
import { localizeCantoneseSpeech } from '../lib/map-navigation/cantonese';
import { expandEnglishAbbreviationsForSpeech } from '../lib/map-navigation/speech';
import {
  buildMapNavigationSearchParams,
  buildMapRoutePlanPath,
  readMapNavigationRouteIntent,
  type MapNavigationRouteIntent,
} from '../lib/map-navigation/route-intent';
import {
  advanceNavigationVoice,
  buildLiveNavigationStartPrompt,
  buildNavigationCatchUpPrompt,
  buildNavigationStartPrompt,
  createNavigationVoiceState,
  isCantoneseNavigationVoice,
  isEnglishNavigationVoice,
  navigationVoiceSpeechLanguage,
  normalizeNavigationVoiceLanguage,
  selectNavigationVoice,
  type NavigationVoiceDensity,
  type NavigationVoiceGender,
  type NavigationVoiceLanguage,
  type NavigationVoiceMode,
  type NavigationVoicePrompt,
  type NavigationVoiceState,
} from '../lib/map-navigation/voice';
import { resolveLocalizedLabel } from '../lib/map-route-plan/helpers';
import type { MapNavigationPlanResult } from '../lib/map-route-plan/service';
import type { RouteNavigationAction, RouteNavigationLeg } from '../lib/map-route-plan/types';
import type { Map3DRoutePlanOverlay, Map3DViewController } from './map-3d-scene';
import {
  NavigationMoreModal,
  NavigationProgressRail,
  NavigationStepsModal,
  speedOptions,
} from './map-navigation-parts';
import { NavigationAskOverlay } from './navigation-ask-overlay';
import {
  navigationAskCues,
  resolveNavigationAskCueKind,
  type NavigationAskCueKind,
  type NavigationAskCueStatus,
} from '../lib/navigation-ask/cues';
import { navigationAskReminderFirstDelayMs } from '../lib/navigation-ask/press';
import {
  decideNavigationAskPromptDuringAnswer,
  splitNavigationAskAnswerSentences,
} from '../lib/navigation-ask/speech';
import {
  useNavigationAsk,
  type NavigationAskAnswerEvent,
} from '../lib/navigation-ask/use-navigation-ask';
import {
  resolveNavigationAskRuntime,
  type NavigationAskRuntime,
} from '../lib/navigation-ask/request';
import { synthesizeAssistantSpeech } from '../lib/client-assistant-tts';
import { getAssistantProvider, type AssistantProviderId } from '../lib/assistant/providers';
import {
  splitNavigationSpeechChunks,
  verbalizeNavigationSpeechNumbers,
  type NavigationSpeechNumberLanguage,
} from '../lib/navigation-ask/speech-text';
import type { NavigationAskSnapshot } from '../lib/navigation-ask/types';
import { Button, IconButton } from './ui/button';

const LazyMap3DView = dynamic(() => import('./map-3d-scene').then((module) => module.Map3DView), {
  ssr: false,
  loading: () => <div className="map-navigation-map-loading" aria-hidden="true" />,
});

const navigationBlue = '#1a73e8';
// 导航页允许比普通地图更大的手动缩放范围（相对 300 基准约 10.7x 放大 / 200x 缩小）。
const navigationCameraDistanceBounds = { min: 28, max: 60000 } as const;

/**
 * 为转弯箭头采集动作点前后的真实路线中心线，供 3D 场景生成多段箭柄；
 * 采样范围留足余量：动作点与实际路口可能相差一小段，场景会把箭头中心平移到
 * 箭头窗口内折角最大的位置，尾端与尖端也需要覆盖这段偏移。
 */
const turnArrowPathBefore = 30;
const turnArrowPathAfter = 44;
const turnArrowPathStep = 2;
function buildNavigationTurnArrowPath(
  index: NavigationIndex,
  actionDistance: number,
): Array<[number, number]> {
  const total = index.totalDistance;
  const action = Math.min(total, Math.max(0, actionDistance));
  const start = Math.max(0, action - turnArrowPathBefore);
  const end = Math.min(total, action + turnArrowPathAfter);
  const distances = new Set<number>([start, action, end]);
  for (let distance = start; distance < action; distance += turnArrowPathStep) {
    distances.add(distance);
  }
  for (let distance = action + turnArrowPathStep; distance < end; distance += turnArrowPathStep) {
    distances.add(distance);
  }
  return [...distances]
    .sort((a, b) => a - b)
    .map((distance) => {
      const point = getNavigationPointAtDistance(index, distance);
      return [point.x, point.z] as [number, number];
    });
}

const directionalActionKinds = new Set<RouteNavigationAction['kind']>([
  'straight',
  'slight_left',
  'left',
  'slight_right',
  'right',
]);

/**
 * 导航指令卡的主要文字：有明确转向/直行图标时，只显示道路名，动作交给图标表达；
 * 上下车、到达等非转向指令仍显示完整说明。
 */
function getNavigationActionDisplayLabel(action: RouteNavigationAction): string {
  if (directionalActionKinds.has(action.kind)) {
    return action.roadLabel?.trim() || action.label;
  }
  return action.label;
}

type MapMarker = MapMarkerSnapshot['markers'][number];
type NavigationSpeed = (typeof speedOptions)[number];
type NavigationPhase = 'prepare' | 'running' | 'paused' | 'arrived';
type NavigationSource = 'simulation' | 'live';
type LoadErrorCode =
  | 'invalidIntent'
  | 'unsupportedWebgl'
  | 'notFound'
  | 'notNavigable'
  | 'unavailable'
  | 'networkOffline'
  | 'loadFailed';

interface NavigationReadyData {
  categories: PoiCategory[];
  iconBaseUrl?: string;
  markers: MapMarker[];
  plan: MapNavigationPlanResult;
}

type LiveBlockedReason =
  | 'login_required'
  | 'binding_required'
  | 'offline'
  | 'stale'
  | 'no_record'
  | 'unavailable'
  | 'error';

type LiveAvailabilityState =
  | { status: 'checking' }
  | { status: 'ready'; live: LiveNavigationLocation; receivedAt: number }
  | {
      status: 'blocked';
      reason: LiveBlockedReason;
      live?: LiveNavigationLocation;
      receivedAt?: number;
      message?: string;
    };

interface LiveHudState {
  status: 'ready' | 'stale' | 'offline' | 'unavailable' | 'blocked' | 'error';
  ageMs: number;
  receivedAt: number;
  warnAfterMs: number;
  staleAfterMs: number;
  playerName?: string;
  presence?: 'online' | 'offline';
  offRoute: boolean;
  offRouteDistance: number;
  suspectedWrongWay: boolean;
}

interface LiveFixSnapshot {
  ageMs: number;
  observedAt?: string;
  receivedAt: number;
  x: number;
  z: number;
}

type LiveReplanStatus = 'idle' | 'replanning' | 'replanned' | 'failed';

function resolveLiveBlockedReason(live: LiveNavigationLocation): LiveBlockedReason {
  switch (live.status) {
    case 'offline':
      return 'offline';
    case 'stale':
      return 'stale';
    case 'no_record':
      return 'no_record';
    case 'unavailable':
      return 'unavailable';
    default:
      return 'error';
  }
}

type NavigationTranslate = (
  key: CommonMessageKey,
  values?: Record<string, string | number>,
) => string;

function formatLiveAge(ageMs: number, t: NavigationTranslate): string {
  const seconds = Math.max(0, Math.round(ageMs / 1000));
  if (seconds < 60) {
    return t('map.navigation.live.age.seconds', { seconds });
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return t('map.navigation.live.age.minutes', { minutes });
  }
  return t('map.navigation.live.age.hours', { hours: Math.floor(minutes / 60) });
}

function effectiveLiveAgeMs(
  live: Pick<LiveNavigationLocation, 'ageMs'> | undefined,
  receivedAt: number,
  nowMs: number,
): number {
  if (typeof live?.ageMs !== 'number' || !Number.isFinite(live.ageMs)) {
    return 0;
  }
  return Math.max(0, live.ageMs + Math.max(0, nowMs - receivedAt));
}

function liveAvailabilityFromResult(
  result: LiveLocationFetchResult,
  nowMs = Date.now(),
): LiveAvailabilityState {
  if (!result.ok) {
    return {
      status: 'blocked',
      reason:
        result.code === 'login_required'
          ? 'login_required'
          : result.code === 'binding_required'
            ? 'binding_required'
            : 'error',
      message: result.message,
    };
  }
  const live = result.live;
  const staleAfterMs =
    live.freshness?.staleAfterMs ?? LIVE_NAVIGATION_CONFIG.freshness.staleAfterMs;
  if (
    live.status === 'ready' &&
    typeof live.x === 'number' &&
    typeof live.z === 'number' &&
    effectiveLiveAgeMs(live, result.receivedAt, nowMs) <= staleAfterMs
  ) {
    return { status: 'ready', live, receivedAt: result.receivedAt };
  }
  const reason: LiveBlockedReason =
    live.status === 'ready' ? 'stale' : resolveLiveBlockedReason(live);
  return {
    status: 'blocked',
    reason,
    live,
    receivedAt: result.receivedAt,
    message: live.message,
  };
}

type NavigationLoadState =
  | { status: 'loading' }
  | { status: 'ready'; data: NavigationReadyData }
  | { status: 'error'; code: LoadErrorCode };

const errorMessageKeys: Record<LoadErrorCode, CommonMessageKey> = {
  invalidIntent: 'map.navigation.error.invalidIntent',
  unsupportedWebgl: 'map.navigation.error.unsupportedWebgl',
  notFound: 'map.navigation.error.notFound',
  notNavigable: 'map.navigation.error.notNavigable',
  unavailable: 'map.navigation.error.unavailable',
  networkOffline: 'map.navigation.error.networkOffline',
  loadFailed: 'map.navigation.error.loadFailed',
};

class MapNavigationLoadError extends Error {
  readonly code: LoadErrorCode;

  constructor(code: LoadErrorCode) {
    super(code);
    this.name = 'MapNavigationLoadError';
    this.code = code;
  }
}

interface WakeLockSentinelLike {
  addEventListener?: (type: string, listener: () => void) => void;
  release: () => Promise<void>;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

/**
 * 路线导航页：先解析路线意图并等服务端生成完整导航方案，
 * 再挂载全屏地图/模拟/语音运行时；不在 URL 里保存任何播放位置。
 */
export function MapNavigationStage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { locale, t } = useI18n();
  const intentKey = searchParams.toString();
  const intent = useMemo(
    () => readMapNavigationRouteIntent(new URLSearchParams(intentKey)),
    [intentKey],
  );
  const [webglReady, setWebglReady] = useState<boolean | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [loadState, setLoadState] = useState<NavigationLoadState>({ status: 'loading' });

  useEffect(() => {
    setWebglReady(supportsWebglRendering());
  }, []);

  useEffect(() => {
    if (webglReady === null) return;
    if (!intent) {
      setLoadState({ status: 'error', code: 'invalidIntent' });
      return;
    }
    if (!webglReady) {
      setLoadState({ status: 'error', code: 'unsupportedWebgl' });
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoadState({ status: 'loading' });

    const load = async () => {
      try {
        const data = await fetchNavigationData(intent, locale, controller.signal);
        if (cancelled || controller.signal.aborted) return;
        setLoadState({ status: 'ready', data });
      } catch (error) {
        if (cancelled || controller.signal.aborted) return;
        if (error instanceof MapNavigationLoadError) {
          setLoadState({ status: 'error', code: error.code });
          return;
        }
        setLoadState({
          status: 'error',
          code: isOffline() ? 'networkOffline' : 'loadFailed',
        });
      }
    };
    void load();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [intent, locale, reloadToken, webglReady]);

  const errorReturnPath = appPath(intent ? buildMapRoutePlanPath(intent) : '/map');

  if (loadState.status === 'loading') {
    return (
      <main className="map-navigation-stage map-navigation-stage-state">
        <div className="map-navigation-loading-panel" role="status" aria-live="polite">
          <span className="material-symbols-outlined" aria-hidden="true">
            route
          </span>
          <p>{t('map.navigation.loading')}</p>
        </div>
      </main>
    );
  }

  if (loadState.status === 'error') {
    const canRetry = loadState.code !== 'invalidIntent' && loadState.code !== 'unsupportedWebgl';
    return (
      <main className="map-navigation-stage map-navigation-stage-state">
        <section className="map-navigation-state-panel" role="alert">
          <span className="material-symbols-outlined map-navigation-state-icon" aria-hidden="true">
            {loadState.code === 'unsupportedWebgl' ? 'view_in_ar' : 'error_outline'}
          </span>
          <h1>{t('map.navigation.error.title')}</h1>
          <p>{t(errorMessageKeys[loadState.code])}</p>
          <div className="map-navigation-state-actions">
            {canRetry ? (
              <Button
                icon="refresh"
                onClick={() => {
                  setLoadState({ status: 'loading' });
                  setReloadToken((value) => value + 1);
                }}
              >
                {t('map.navigation.retry')}
              </Button>
            ) : null}
            <Button variant="secondary" icon="map" onClick={() => router.push(errorReturnPath)}>
              {t('map.navigation.backToMap')}
            </Button>
          </div>
        </section>
      </main>
    );
  }

  return <NavigationSimulationStage data={loadState.data} liveIntent={Boolean(intent?.live)} />;
}

function NavigationSimulationStage({
  data,
  liveIntent = false,
}: {
  data: NavigationReadyData;
  liveIntent?: boolean;
}) {
  const router = useRouter();
  const { t, locale } = useI18n();
  const initialPlan = data.plan;
  const [plan, setPlan] = useState<MapNavigationPlanResult>(initialPlan);
  const planRef = useRef(plan);
  planRef.current = plan;
  const index = useMemo(() => buildNavigationIndex(plan.navigation), [plan]);
  const totalDistance = index.totalDistance;
  const totalDurationSeconds = index.totalElapsedSeconds;
  // 与 /map 方案卡的整数分钟保持一致；开始播报和剩余时间都使用这一全程用时。
  const totalMinutes = Math.max(1, Math.round(plan.estimatedMinutes));

  const [phase, setPhase] = useState<NavigationPhase>('prepare');
  const phaseRef = useRef<NavigationPhase>('prepare');
  phaseRef.current = phase;
  const [source, setSource] = useState<NavigationSource>('simulation');
  const sourceRef = useRef<NavigationSource>('simulation');
  sourceRef.current = source;
  const [viewMode, setViewMode] = useState<NavigationViewMode>('2d-route');
  const viewModeRef = useRef<NavigationViewMode>('2d-route');
  viewModeRef.current = viewMode;
  const [satelliteEnabled, setSatelliteEnabled] = useState(false);
  const [selectedTileProviderId, setSelectedTileProviderId] = useState(() =>
    typeof window === 'undefined' ? '' : readSelectedMapTileProviderId(),
  );
  const [tileProviders, setTileProviders] = useState<TileProviderDescriptor[]>([]);
  const activeTileProvider =
    tileProviders.find((provider) => provider.id === selectedTileProviderId) ?? tileProviders[0];
  const satelliteActive = satelliteEnabled && Boolean(activeTileProvider);
  const [speed, setSpeed] = useState<NavigationSpeed>(1);
  const speedRef = useRef<NavigationSpeed>(1);
  speedRef.current = speed;
  const [displayElapsed, setDisplayElapsed] = useState(0);
  const [following, setFollowing] = useState(true);
  const followingRef = useRef(true);
  followingRef.current = following;
  const [controllerReady, setControllerReady] = useState(false);
  const controllerRef = useRef<Map3DViewController | null>(null);
  /** 导航相机朝向/俯仰：驱动右侧进度条下方的指北针。 */
  const [navigationOrientation, setNavigationOrientation] = useState({ heading: 0, pitch: 58 });

  const [stepsOpen, setStepsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const stepsOpenRef = useRef(false);
  stepsOpenRef.current = stepsOpen;
  const moreOpenRef = useRef(false);
  moreOpenRef.current = moreOpen;
  const [askReminderEnabled, setAskReminderEnabled] = useState(true);
  const askReminderEnabledRef = useRef(true);
  askReminderEnabledRef.current = askReminderEnabled;
  /** 大模型语音播报（实验性，默认关）：访客 Key 或已登录站点默认 Key 可用，失败回退系统语音。 */
  const [llmTtsEnabled, setLlmTtsEnabled] = useState(false);
  const llmTtsEnabledRef = useRef(false);
  llmTtsEnabledRef.current = llmTtsEnabled;
  const [llmTtsAvailable, setLlmTtsAvailable] = useState(false);
  const [llmTtsProviderId, setLlmTtsProviderId] = useState<AssistantProviderId | null>(null);
  const llmTtsRuntimeRef = useRef<NavigationAskRuntime | null>(null);
  const llmTtsFallbackNotifiedRef = useRef(false);
  const llmSpeechRef = useRef<{
    abort: AbortController;
    source: AudioBufferSourceNode | null;
    resolvePlayback: (() => void) | null;
  } | null>(null);
  /** 问一问录音期间冻结相机跟随，避免地图看起来仍在响应拖动。 */
  const askCameraFrozenRef = useRef(false);
  const askReminderBaselineRef = useRef(0);
  const askReminderShownRef = useRef(false);
  const navigationAskRef = useRef<ReturnType<typeof useNavigationAsk> | null>(null);
  const reminderSpeakRef = useRef<(() => boolean) | null>(null);
  const previousAskStatusRef = useRef<NavigationAskCueStatus>('idle');

  const [voiceMode, setVoiceMode] = useState<NavigationVoiceMode>('standard');
  const voiceModeRef = useRef<NavigationVoiceMode>('standard');
  voiceModeRef.current = voiceMode;
  const [voiceGender, setVoiceGender] = useState<NavigationVoiceGender>('auto');
  const [voiceLanguage, setVoiceLanguage] = useState<NavigationVoiceLanguage>('auto');
  const effectiveVoiceLanguage = normalizeNavigationVoiceLanguage(locale, voiceLanguage);
  const llmTtsLanguageSwitchable = llmTtsProviderId
    ? getAssistantProvider(llmTtsProviderId)?.ttsLanguageSwitch !== false
    : true;
  const llmTtsLanguageLocked = llmTtsEnabled && llmTtsAvailable && !llmTtsLanguageSwitchable;
  const voiceEnabled = voiceMode !== 'off';
  const voiceEnabledRef = useRef(true);
  voiceEnabledRef.current = voiceEnabled;
  const voiceDensity: NavigationVoiceDensity = voiceMode === 'off' ? 'standard' : voiceMode;
  const voiceDensityRef = useRef<NavigationVoiceDensity>('standard');
  voiceDensityRef.current = voiceDensity;
  const voiceGenderRef = useRef<NavigationVoiceGender>('auto');
  voiceGenderRef.current = voiceGender;
  const voiceLanguageRef = useRef<NavigationVoiceLanguage>('auto');
  voiceLanguageRef.current = effectiveVoiceLanguage;
  const [voiceSupported, setVoiceSupported] = useState(true);
  const speechSupportedRef = useRef(false);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const speakingRef = useRef(false);
  const currentUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const speechStartTimerRef = useRef<number | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  /** 无法立即播出的近播报：等当前语句结束后补播；期间有相近指令则合并成一条。 */
  const pendingSpeechRef = useRef<{
    actionElapsedSeconds?: number;
    createdAt: number;
    cue: boolean;
    text: string;
  } | null>(null);

  type NavigationSpeechOwner = 'nav' | 'answer' | 'near' | 'reminder';
  const speechOwnerRef = useRef<NavigationSpeechOwner | null>(null);
  const activeNavSpeechTextRef = useRef('');
  const answerSpeechRef = useRef<{ chunks: string[]; index: number } | null>(null);
  const deferredNavigationSpeechRef = useRef<{ text: string; cue: boolean } | null>(null);
  const hadDeferredNavigationSpeechRef = useRef(false);
  const answerNarrationActionsRef = useRef<{
    start: (text: string) => void;
    stop: (catchUp: boolean) => void;
    handlePrompt: (prompt: NavigationVoicePrompt, options: { near: boolean }) => void;
  }>({
    start: () => undefined,
    stop: () => undefined,
    handlePrompt: () => undefined,
  });

  const [compactViewport, setCompactViewport] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 720,
  );
  const preparePanelRef = useRef<HTMLElement | null>(null);
  const [preparePanelInsetBottom, setPreparePanelInsetBottom] = useState<number | null>(null);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);

  const [liveAvailability, setLiveAvailability] = useState<LiveAvailabilityState>({
    status: 'checking',
  });
  const liveAvailabilityRef = useRef<LiveAvailabilityState>(liveAvailability);
  liveAvailabilityRef.current = liveAvailability;
  const [liveHud, setLiveHud] = useState<LiveHudState | null>(null);
  const liveHudRef = useRef<LiveHudState | null>(null);
  liveHudRef.current = liveHud;
  const liveFixRef = useRef<{
    ageMs: number;
    observedAt?: string;
    receivedAt: number;
    x: number;
    z: number;
  } | null>(null);
  const liveDistanceRef = useRef(0);
  const liveHeadingRef = useRef(0);
  const liveEvalRef = useRef<LiveProgressState | undefined>(undefined);
  const liveReplanStateRef = useRef<LiveReplanState>(createLiveReplanState());
  const liveReplanningRef = useRef(false);
  const [liveReplanStatus, setLiveReplanStatus] = useState<LiveReplanStatus>('idle');
  const [autoReplan, setAutoReplan] = useState(true);
  const autoReplanRef = useRef(true);
  autoReplanRef.current = autoReplan;
  const [liveStartBusy, setLiveStartBusy] = useState(false);
  const [liveClock, setLiveClock] = useState(() => Date.now());
  const [liveRetryToken, setLiveRetryToken] = useState(0);
  const askVoiceMutedRef = useRef(false);
  const [askRouteEvent, setAskRouteEvent] = useState<'replanned' | undefined>(undefined);

  const elapsedRef = useRef(0);
  const anchorRef = useRef<{ elapsed: number; speed: number; wallMs: number } | null>(null);
  const totalDurationRef = useRef(totalDurationSeconds);
  totalDurationRef.current = totalDurationSeconds;
  const voiceStateRef = useRef<NavigationVoiceState | null>(null);
  const voiceSkipUntilRef = useRef(0);
  const arrivalAnnouncedRef = useRef(false);
  /** 最后一段无路段步行前已播报“本次导航结束”，到达时不再重复播报。 */
  const endingAnnouncedRef = useRef(false);
  const indexRef = useRef(index);
  indexRef.current = index;
  const tRef = useRef(t);
  tRef.current = t;
  const localeRef = useRef(locale);
  localeRef.current = locale;

  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const currentDistance = getNavigationDistanceAtElapsed(index, displayElapsed);
  const navigationView = getNavigationView(index, currentDistance);
  const remainingDistance = Math.max(0, totalDistance - currentDistance);
  const remainingElapsedSeconds = Math.max(
    0,
    totalDurationSeconds - getNavigationElapsedAtDistance(index, currentDistance),
  );
  const nextAction = navigationView.nextAction;
  const nextActionKey = nextAction ? `${nextAction.legIndex}:${nextAction.action.id}` : undefined;
  const activeMode = navigationView.leg.leg.mode;

  const compactSafeInset = useMemo(
    () =>
      compactViewport
        ? { left: 12, right: 12, top: 24, bottom: 350 }
        : { left: 16, right: 16, top: 24, bottom: 340 },
    [compactViewport],
  );
  // 运行态底部只有底栏/最近位置按钮，安全区下边距比准备态小得多，
  // 让场景中的普通路名也能在底部浮层上方插空显示。
  const activeSafeInset = useMemo(() => ({ ...compactSafeInset, bottom: 140 }), [compactSafeInset]);
  // 准备面板会随语言/端点长度变高；取实际面板上缘作为地图取景的下边距，
  // 确保整条路线始终落在面板上方。
  const navigationSafeInset = useMemo(() => {
    if (phase !== 'prepare') return activeSafeInset;
    if (preparePanelInsetBottom === null) return compactSafeInset;
    // 准备卡片是页面底部唯一浮层，直接用实测卡片上缘作为下边距，路线可以占满其上方空间。
    return { ...compactSafeInset, bottom: preparePanelInsetBottom };
  }, [activeSafeInset, compactSafeInset, phase, preparePanelInsetBottom]);

  const markerData = useMemo(
    () => prepareNavigationMarkers(data, plan, locale),
    [data, locale, plan],
  );
  const routeOverlay = useMemo<Map3DRoutePlanOverlay>(() => {
    const endpoints = markerData.forceLabelMarkerIds;
    return {
      color: navigationBlue,
      destination: { coordinates: plan.destination.coordinate, label: plan.destination.label },
      forceLabelMarkerIds: endpoints,
      origin: { coordinates: plan.origin.coordinate, label: plan.origin.label },
      roadLabels: buildNavigationRoadLabels(index),
      // 沿路段实线；不沿道路的接入/直连步行段用虚线标注。
      segments: plan.navigation.legs.flatMap((leg) =>
        buildNavigationLegRouteSegments(leg, navigationBlue),
      ),
      solidWalk: true,
      turnMarkers: index.actions.flatMap((entry) => {
        const kind = entry.action.kind;
        if (kind === 'straight' || kind === 'pickup' || kind === 'dropoff' || kind === 'arrive') {
          return [];
        }
        return [
          {
            coordinates: [entry.action.point.x, entry.action.point.z] as [number, number],
            heading: getNavigationHeadingAtDistance(
              index,
              Math.min(index.totalDistance, entry.globalDistance + 8),
            ),
            incomingHeading: getNavigationHeadingAtDistance(
              index,
              Math.max(0, entry.globalDistance - 8),
            ),
            kind,
            path: buildNavigationTurnArrowPath(index, entry.globalDistance),
          },
        ];
      }),
    };
  }, [index, markerData.forceLabelMarkerIds, plan]);

  /**
   * 退出导航回到 /map 时沿用最初载入的路线意图：实时重算后的起点是玩家当前位置，
   * 不应借返回链接写进 URL/历史（见设计文档 §3.4）。
   */
  const routeReturnPath = useMemo(
    () =>
      appPath(
        buildMapRoutePlanPath({
          destination: initialPlan.destination.coordinate,
          destinationId: initialPlan.destination.id,
          destinationLabel: initialPlan.destination.label,
          mode: initialPlan.mode,
          optionId: initialPlan.optionId,
          origin: initialPlan.origin.coordinate,
          originId: initialPlan.origin.id,
          originLabel: initialPlan.origin.label,
        }),
      ),
    [initialPlan],
  );

  /** 首次进入导航时由用户点击解锁 Web Audio，后续近播报提示音才不会被自动播放策略拦截。 */
  const getNavigationAudioContext = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    if (!audioContextRef.current) {
      const AudioCtor =
        window.AudioContext ??
        (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return null;
      try {
        audioContextRef.current = new AudioCtor();
      } catch {
        return null;
      }
    }
    return audioContextRef.current;
  }, []);

  const primeNavigationAudio = useCallback(() => {
    const context = getNavigationAudioContext();
    if (context && context.state === 'suspended') {
      void context.resume().catch(() => undefined);
    }
  }, [getNavigationAudioContext]);

  /**
   * 近播报开头的单个低音钟声：C5 为主音，叠少量泛音后快速衰减；
   * 总时长约 0.26 秒，尾音及时收住，不压住随后开始的语音。
   * 原双音提示音（E6 → G6）已另存为 assets/sounds/dsh-notification-chime.wav，
   * 可在 DSH 通知设置中作为自定义提示音使用。
   */
  const playNavigationCue = useCallback(() => {
    const context = getNavigationAudioContext();
    if (!context) return;
    const schedule = () => {
      try {
        const startAt = context.currentTime + 0.01;
        // 同一次敲击的三个分音：主音 + 两个快速衰减的泛音，形成低而短的钟声。
        for (const [frequency, duration, peak] of [
          [523.25, 0.24, 0.16],
          [1046.5, 0.12, 0.04],
          [1568, 0.075, 0.018],
        ] as const) {
          const oscillator = context.createOscillator();
          const gain = context.createGain();
          oscillator.type = 'sine';
          oscillator.frequency.value = frequency;
          gain.gain.setValueAtTime(0.0001, startAt);
          gain.gain.exponentialRampToValueAtTime(peak, startAt + 0.008);
          gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
          oscillator.connect(gain);
          gain.connect(context.destination);
          oscillator.start(startAt);
          oscillator.stop(startAt + duration + 0.015);
        }
      } catch {
        // 音频设备不可用时静默降级，不影响语音播报和模拟。
      }
    };
    if (context.state === 'suspended') {
      void context
        .resume()
        .then(schedule)
        .catch(() => undefined);
      return;
    }
    schedule();
  }, [getNavigationAudioContext]);

  /**
   * 问一问状态提示音：与导航近播报钟声（C5）区分开，全部为短音、低峰值。
   * 独立于导航语音播报开关；回答/提醒语音由独立 TTS 播放，提示音只作状态反馈。
   */
  const playAskCue = useCallback(
    (kind: NavigationAskCueKind) => {
      const context = getNavigationAudioContext();
      if (!context) return;
      const schedule = () => {
        try {
          const base = context.currentTime + 0.01;
          for (const tone of navigationAskCues[kind]) {
            const oscillator = context.createOscillator();
            const gain = context.createGain();
            oscillator.type = tone.type ?? 'sine';
            oscillator.frequency.value = tone.frequency;
            const startAt = base + tone.offsetMs / 1000;
            const endAt = startAt + tone.durationMs / 1000;
            gain.gain.setValueAtTime(0.0001, startAt);
            gain.gain.exponentialRampToValueAtTime(tone.peak, startAt + 0.008);
            gain.gain.exponentialRampToValueAtTime(0.0001, endAt);
            oscillator.connect(gain);
            gain.connect(context.destination);
            oscillator.start(startAt);
            oscillator.stop(endAt + 0.015);
          }
        } catch {
          // 音频设备不可用时静默降级，不影响录音/回答展示。
        }
      };
      if (context.state === 'suspended') {
        void context
          .resume()
          .then(schedule)
          .catch(() => undefined);
        return;
      }
      schedule();
    },
    [getNavigationAudioContext],
  );

  /**
   * 刷新大模型语音播报可用性：访客 Key 优先；否则仅登录用户可使用站点默认模型。
   * 匿名且没有访客 Key 时返回 null，开关保持不可用。
   */
  const refreshLlmTtsRuntime = useCallback(async (): Promise<NavigationAskRuntime | null> => {
    const runtime = await resolveNavigationAskRuntime().catch(() => null);
    llmTtsRuntimeRef.current = runtime;
    setLlmTtsAvailable(Boolean(runtime));
    setLlmTtsProviderId(runtime?.providerId ?? null);
    return runtime;
  }, []);

  const clearSpeechStartTimer = useCallback(() => {
    if (speechStartTimerRef.current !== null) {
      window.clearTimeout(speechStartTimerRef.current);
      speechStartTimerRef.current = null;
    }
  }, []);

  /**
   * 浏览器拿不到系统静音/音量状态，这里做当前能做到的输出可用性检查：
   * - enumerateDevices 明确没有 audiooutput 设备；
   * - AudioContext 无法从 suspended 恢复（自动播放/输出被拦截）。
   * 命中时提示用户检查静音与音量；正常有输出设备时不打扰。
   */
  const reportAudioOutputProblem = useCallback(() => {
    publishToastRequested({
      dedupeKey: 'navigation-check-volume',
      message: tRef.current('map.navigation.sound.checkVolume'),
      tone: 'warning',
    });
  }, []);

  const checkNavigationAudioOutput = useCallback(async () => {
    let missingOutputDevice = false;
    try {
      const devices = await navigator.mediaDevices?.enumerateDevices?.();
      if (
        devices &&
        devices.length > 0 &&
        !devices.some((device) => device.kind === 'audiooutput')
      ) {
        missingOutputDevice = true;
      }
    } catch {
      // 无权限或浏览器不提供设备列表时，不据此弹提示。
    }
    let blocked = false;
    try {
      const context = getNavigationAudioContext();
      if (context) {
        if (context.state !== 'running') {
          await context.resume().catch(() => undefined);
        }
        blocked = context.state !== 'running';
      }
    } catch {
      blocked = true;
    }
    if (missingOutputDevice || blocked) {
      reportAudioOutputProblem();
    }
  }, [getNavigationAudioContext, reportAudioOutputProblem]);

  type NavigationSpeechOptions = {
    owner: NavigationSpeechOwner;
    cue?: boolean;
    urgent?: boolean;
    ignoreAskMute?: boolean;
    ignoreVoiceMode?: boolean;
    onEnd?: () => void;
  };

  const canUseBrowserSpeech = useCallback(
    () =>
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof window.SpeechSynthesisUtterance !== 'undefined',
    [],
  );

  /** 停止当前浏览器/大模型播报，不改变待补播与回答续句状态。 */
  const stopActivePlayback = useCallback(() => {
    clearSpeechStartTimer();
    const activeLlm = llmSpeechRef.current;
    llmSpeechRef.current = null;
    if (activeLlm) {
      activeLlm.abort.abort();
      if (activeLlm.source) {
        try {
          activeLlm.source.onended = null;
          activeLlm.source.stop();
        } catch {
          // 音频源可能已经结束。
        }
      }
      activeLlm.resolvePlayback?.();
      activeLlm.resolvePlayback = null;
    }
    if (canUseBrowserSpeech()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // 某些内嵌浏览器会在没有语音队列时抛错，忽略即可。
      }
    }
    speakingRef.current = false;
    currentUtteranceRef.current = null;
    speechOwnerRef.current = null;
    activeNavSpeechTextRef.current = '';
  }, [canUseBrowserSpeech, clearSpeechStartTimer]);

  const cancelCurrentSpeech = useCallback(() => {
    pendingSpeechRef.current = null;
    stopActivePlayback();
  }, [stopActivePlayback]);

  /** 取消所有播报并中止回答/补播状态；关闭浮层、开始录音、切路线时使用。 */
  const cancelSpeech = useCallback(() => {
    cancelCurrentSpeech();
    answerSpeechRef.current = null;
    deferredNavigationSpeechRef.current = null;
    hadDeferredNavigationSpeechRef.current = false;
  }, [cancelCurrentSpeech]);

  /** 浏览器系统语音播放（默认路径）。 */
  const startBrowserSpeech = useCallback(
    (
      text: string,
      spokenText: string,
      options: NavigationSpeechOptions,
      languageSetting: NavigationVoiceLanguage,
    ): boolean => {
      if (!canUseBrowserSpeech()) return false;
      const synth = window.speechSynthesis;
      try {
        // 部分浏览器在页面加载后异步补齐语音列表；真正开口前再取一次，确保选到自然语音。
        const currentVoices = synth.getVoices();
        if (currentVoices.length > 0) voicesRef.current = currentVoices;
        const utterance = new SpeechSynthesisUtterance(spokenText);
        // Edge 默认本地 Huihui 音色较生硬：在线优先自然语音，离线时退回本地语音。
        const voice = selectNavigationVoice(voicesRef.current, localeRef.current, {
          offline: isOffline(),
          gender: voiceGenderRef.current,
          language: languageSetting,
        });
        if (voice) {
          utterance.voice = voice;
        }
        utterance.lang = navigationVoiceSpeechLanguage(localeRef.current, languageSetting);
        utterance.rate = 1;
        utterance.volume = 1;
        currentUtteranceRef.current = utterance;
        speakingRef.current = true;
        speechOwnerRef.current = options.owner;
        activeNavSpeechTextRef.current =
          options.owner === 'nav' || options.owner === 'near' ? text : '';
        const finishUtterance = () => {
          clearSpeechStartTimer();
          if (currentUtteranceRef.current !== utterance) {
            return;
          }
          currentUtteranceRef.current = null;
          speakingRef.current = false;
          speechOwnerRef.current = null;
          activeNavSpeechTextRef.current = '';
          try {
            options.onEnd?.();
          } catch {
            // 播报回调异常不应影响后续语音队列。
          }
        };
        // 提示音跟随语音真正开口的瞬间播放；既不被 TTS 启动延迟拉开，也不会在
        // 语音被取消/无法播出时单独响一声。
        utterance.onstart = () => {
          clearSpeechStartTimer();
          if (options.cue && currentUtteranceRef.current === utterance) {
            playNavigationCue();
          }
        };
        utterance.onend = finishUtterance;
        utterance.onerror = finishUtterance;
        // 语音引擎有音色却迟迟不开口时，多半是输出被设备静音/系统策略拦住，提示检查音量。
        if (voicesRef.current.length > 0) {
          speechStartTimerRef.current = window.setTimeout(() => {
            speechStartTimerRef.current = null;
            if (currentUtteranceRef.current === utterance && speakingRef.current) {
              reportAudioOutputProblem();
            }
          }, 2600);
        }
        synth.speak(utterance);
        return true;
      } catch {
        clearSpeechStartTimer();
        speakingRef.current = false;
        currentUtteranceRef.current = null;
        speechOwnerRef.current = null;
        activeNavSpeechTextRef.current = '';
        return false;
      }
    },
    [canUseBrowserSpeech, clearSpeechStartTimer, playNavigationCue, reportAudioOutputProblem],
  );

  /**
   * 大模型 TTS 播放（实验性开关）：按句/分句依次请求合成 wav，用已解锁的 Web Audio 播放；
   * 首段先合成先播，播放当前段时预取下一段，避免等整段长文本合成完才开口。
   * 失败或音频不可用时回退浏览器系统语音（只补播尚未播放的部分），保证回答/提醒尽量念出来。
   */
  const startLlmSpeech = useCallback(
    (
      text: string,
      spokenText: string,
      options: NavigationSpeechOptions,
      language: NavigationSpeechNumberLanguage,
      browserLanguageSetting: NavigationVoiceLanguage,
    ): boolean => {
      const runtime = llmTtsRuntimeRef.current;
      if (!runtime) return false;
      const chunks = splitNavigationSpeechChunks(spokenText, { language });
      if (chunks.length === 0) return false;
      const active: {
        abort: AbortController;
        source: AudioBufferSourceNode | null;
        resolvePlayback: (() => void) | null;
      } = {
        abort: new AbortController(),
        source: null,
        resolvePlayback: null,
      };
      llmSpeechRef.current = active;
      speakingRef.current = true;
      speechOwnerRef.current = options.owner;
      activeNavSpeechTextRef.current =
        options.owner === 'nav' || options.owner === 'near' ? text : '';
      const done = () => {
        if (llmSpeechRef.current !== active) return;
        llmSpeechRef.current = null;
        speakingRef.current = false;
        speechOwnerRef.current = null;
        activeNavSpeechTextRef.current = '';
        try {
          options.onEnd?.();
        } catch {
          // 播报回调异常不应影响后续语音队列。
        }
      };
      const fallbackToBrowser = (remainingSpoken: string, withCue: boolean) => {
        if (llmSpeechRef.current !== active) return;
        llmSpeechRef.current = null;
        speakingRef.current = false;
        speechOwnerRef.current = null;
        activeNavSpeechTextRef.current = '';
        if (!llmTtsFallbackNotifiedRef.current) {
          llmTtsFallbackNotifiedRef.current = true;
          publishToastRequested({
            dedupeKey: 'navigation-llm-tts-fallback',
            message: tRef.current('map.navigation.sound.llmTtsFallback'),
            tone: 'info',
          });
        }
        if (
          remainingSpoken.trim() &&
          canUseBrowserSpeech() &&
          startBrowserSpeech(
            text,
            remainingSpoken,
            { ...options, cue: withCue },
            browserLanguageSetting,
          )
        ) {
          return;
        }
        try {
          options.onEnd?.();
        } catch {
          // 回调异常不影响后续。
        }
      };
      void (async () => {
        let currentIndex = 0;
        try {
          const fetchChunk = (index: number) =>
            synthesizeAssistantSpeech({
              text: chunks[index]!,
              providerId: runtime.providerId,
              apiKey: runtime.apiKey,
              gender: voiceGenderRef.current,
              language,
              signal: active.abort.signal,
            });
          // 先发首段请求，再准备音频上下文，减少首段等待。
          let nextPromise: Promise<ArrayBuffer> = fetchChunk(0);
          nextPromise.catch(() => undefined);
          const context = getNavigationAudioContext();
          if (!context) throw new Error('audio context unavailable');
          if (context.state === 'suspended') {
            await context.resume().catch(() => undefined);
          }
          if (active.abort.signal.aborted || llmSpeechRef.current !== active) return;
          if (context.state !== 'running') throw new Error('audio context blocked');
          for (let index = 0; index < chunks.length; index += 1) {
            currentIndex = index;
            const audio = await nextPromise;
            if (active.abort.signal.aborted || llmSpeechRef.current !== active) return;
            if (index + 1 < chunks.length) {
              nextPromise = fetchChunk(index + 1);
              nextPromise.catch(() => undefined);
            }
            const buffer = await context.decodeAudioData(audio.slice(0));
            if (active.abort.signal.aborted || llmSpeechRef.current !== active) return;
            await new Promise<void>((resolve) => {
              const source = context.createBufferSource();
              source.buffer = buffer;
              source.connect(context.destination);
              active.source = source;
              let settled = false;
              const finishPlayback = () => {
                if (settled) return;
                settled = true;
                active.source = null;
                active.resolvePlayback = null;
                resolve();
              };
              active.resolvePlayback = finishPlayback;
              source.onended = finishPlayback;
              if (index === 0 && options.cue) {
                playNavigationCue();
              }
              source.start();
            });
            if (active.abort.signal.aborted || llmSpeechRef.current !== active) return;
          }
          done();
        } catch {
          if (active.abort.signal.aborted || llmSpeechRef.current !== active) return;
          const remaining = chunks.slice(currentIndex).join(language === 'en' ? ' ' : '');
          fallbackToBrowser(remaining, currentIndex === 0);
        }
      })();
      return true;
    },
    [canUseBrowserSpeech, getNavigationAudioContext, playNavigationCue, startBrowserSpeech],
  );

  /**
   * 统一的语音出口（导航/回答/近提醒/手势提醒共用同一套音色与语言选择）。
   * - `ignoreVoiceMode`：回答与提醒语音独立于导航播报开关；
   * - `ignoreAskMute`：回答/近提醒/提醒不受录音静音标志影响；
   * - `urgent`：强制打断当前播报（先清空当前 utterance/音频引用，旧 onend 不会误触发续播）；
   * - `onEnd`：当前句正常结束或出错后回调（回答续句、近提醒后续播回答、补播等）。
   */
  const startSpeech = useCallback(
    (text: string, options: NavigationSpeechOptions): boolean => {
      const llmAvailable = llmTtsEnabledRef.current && Boolean(llmTtsRuntimeRef.current);
      if (!canUseBrowserSpeech() && !llmAvailable) return false;
      if (!options.ignoreAskMute && askVoiceMutedRef.current) return false;
      if (!options.ignoreVoiceMode && !voiceEnabledRef.current) return false;
      if (!text.trim()) return false;
      if (speakingRef.current && !options.urgent) return false;
      clearSpeechStartTimer();
      if (options.urgent) {
        stopActivePlayback();
      }
      // 大模型 TTS 的服务商不支持切换语言时，保持默认并忽略已保存的语言选择；
      // 支持切换时按所选语言选择音色、做对应语言的口语化（如粤语/英文缩写展开）。
      const runtimeProvider = llmTtsRuntimeRef.current?.providerId;
      const languageSwitchable = runtimeProvider
        ? getAssistantProvider(runtimeProvider)?.ttsLanguageSwitch !== false
        : true;
      const languageSetting =
        llmAvailable && !languageSwitchable ? 'auto' : voiceLanguageRef.current;
      const english = isEnglishNavigationVoice(localeRef.current, languageSetting);
      const cantonese = isCantoneseNavigationVoice(localeRef.current, languageSetting);
      const ttsLanguage: NavigationSpeechNumberLanguage = english ? 'en' : cantonese ? 'yue' : 'zh';
      const localizedText = english
        ? expandEnglishAbbreviationsForSpeech(text)
        : cantonese
          ? localizeCantoneseSpeech(text)
          : text;
      // 交给 TTS 前把阿拉伯数字改成对应语言的读法，避免模型按字符/英文读数字。
      const spokenText = verbalizeNavigationSpeechNumbers(localizedText, ttsLanguage);
      if (llmAvailable) {
        return startLlmSpeech(text, spokenText, options, ttsLanguage, languageSetting);
      }
      return startBrowserSpeech(text, spokenText, options, languageSetting);
    },
    [
      canUseBrowserSpeech,
      clearSpeechStartTimer,
      startBrowserSpeech,
      startLlmSpeech,
      stopActivePlayback,
    ],
  );

  const speakText = useCallback(
    (text: string, options: { cue?: boolean; urgent?: boolean } = {}) => {
      // 回答（或近提醒打断前后）期间，普通导航播报不抢话；等回答结束后按最新情况补播一次。
      if (answerSpeechRef.current) {
        if (voiceEnabledRef.current) {
          deferredNavigationSpeechRef.current = { text, cue: Boolean(options.cue) };
          hadDeferredNavigationSpeechRef.current = true;
        }
        return;
      }
      startSpeech(text, { owner: 'nav', cue: options.cue, urgent: options.urgent });
    },
    [startSpeech],
  );

  const handleExit = useCallback(() => {
    cancelSpeech();
    router.push(routeReturnPath);
  }, [cancelSpeech, routeReturnPath, router]);

  /**
   * 实时导航重算：把当前位置作为新起点、原终点不变，按 remaining mode 重新取一条可导航方案。
   * auto=true 时计入冷却/5 分钟次数；手动/开始时不计次，但同样标注重算中并走失败退避。
   */
  const requestLiveReplan = useCallback(
    async (input: {
      auto: boolean;
      fix: LiveFixSnapshot;
      mode: 'walk' | 'taxi';
      planForReplan: MapNavigationPlanResult;
    }): Promise<{ index: NavigationIndex; plan: MapNavigationPlanResult } | null> => {
      const nowMs = Date.now();
      liveReplanStateRef.current = input.auto
        ? recordLiveReplanAttempt(liveReplanStateRef.current, nowMs)
        : setLiveReplanning(liveReplanStateRef.current, true);
      liveReplanningRef.current = true;
      setLiveReplanStatus('replanning');
      cancelSpeech();
      pendingSpeechRef.current = null;
      voiceStateRef.current = null;

      const controller = new AbortController();
      const timeout = window.setTimeout(
        () => controller.abort(),
        LIVE_NAVIGATION_CONFIG.replan.requestTimeoutMs,
      );
      let result: Awaited<ReturnType<typeof fetchNavigationReplan>>;
      try {
        result = await fetchNavigationReplan(
          {
            destination: {
              coordinate: input.planForReplan.destination.coordinate,
              label: input.planForReplan.destination.label,
              markerId: input.planForReplan.destination.id,
            },
            locale,
            mode: input.mode,
            optionId: input.planForReplan.optionId,
            origin: {
              coordinate: [input.fix.x, input.fix.z],
              label: t('map.navigation.live.originLabel'),
            },
          },
          { signal: controller.signal },
        );
      } catch {
        result = { ok: false, code: 'network' };
      } finally {
        window.clearTimeout(timeout);
      }

      liveReplanningRef.current = false;
      if (result.ok) {
        liveReplanStateRef.current = recordLiveReplanSuccess(
          liveReplanStateRef.current,
          Date.now(),
        );
        return {
          index: buildNavigationIndex(result.plan.navigation),
          plan: result.plan,
        };
      }
      liveReplanStateRef.current = recordLiveReplanFailure(liveReplanStateRef.current, Date.now());
      setLiveReplanStatus('failed');
      return null;
    },
    [cancelSpeech, locale, t],
  );

  const finishLiveArrival = useCallback(
    (arrivalIndex: NavigationIndex) => {
      if (phaseRef.current === 'arrived') return;
      cancelSpeech();
      phaseRef.current = 'arrived';
      setPhase('arrived');
      followingRef.current = true;
      setFollowing(true);
      voiceStateRef.current = null;
      pendingSpeechRef.current = null;
      liveDistanceRef.current = arrivalIndex.totalDistance;
      elapsedRef.current = arrivalIndex.totalElapsedSeconds;
      setDisplayElapsed(arrivalIndex.totalElapsedSeconds);
      setLiveReplanStatus('idle');
      setLiveHud((current) =>
        current
          ? { ...current, offRoute: false, offRouteDistance: 0, suspectedWrongWay: false }
          : current,
      );
    },
    [cancelSpeech],
  );

  /** 重算成功后原地换方案：不刷新页面，重建进度/相机/步骤/语音基线。 */
  const applyReplannedPlan = useCallback(
    (nextPlan: MapNavigationPlanResult, nextIndex: NavigationIndex, fix: LiveFixSnapshot) => {
      const nowMs = Date.now();
      const effectiveAge = Math.max(0, fix.ageMs + Math.max(0, nowMs - fix.receivedAt));
      const evalResult = evaluateLiveProgress(
        undefined,
        nextIndex,
        { ageMs: effectiveAge, observedAt: fix.observedAt, x: fix.x, z: fix.z },
        { mode: nextPlan.mode, nowMs },
      );
      planRef.current = nextPlan;
      setPlan(nextPlan);
      indexRef.current = nextIndex;
      liveEvalRef.current = evalResult.state;
      liveHeadingRef.current = evalResult.heading;
      liveDistanceRef.current = evalResult.distance;
      const elapsed = getNavigationElapsedAtDistance(nextIndex, evalResult.distance);
      elapsedRef.current = elapsed;
      setDisplayElapsed(elapsed);
      setLiveHud((current) =>
        current
          ? {
              ...current,
              ageMs: effectiveAge,
              offRoute: evalResult.offRoute,
              offRouteDistance: evalResult.offRouteDistance,
              receivedAt: nowMs,
              status: 'ready',
              suspectedWrongWay: evalResult.suspectedWrongWay,
            }
          : current,
      );
      setLiveReplanStatus('idle');
      setAskRouteEvent('replanned');
      pendingSpeechRef.current = null;
      voiceStateRef.current = evalResult.offRoute
        ? null
        : createNavigationVoiceState(
            nextIndex,
            evalResult.distance,
            elapsed,
            getLiveVoiceSpeedRate(nextIndex, evalResult.distance, evalResult.speedKmh),
          );
      voiceSkipUntilRef.current = performance.now() + 800;
      followingRef.current = true;
      setFollowing(true);
      publishToastRequested({
        dedupeKey: 'navigation-live-replanned',
        message: t('map.navigation.live.replanned'),
        tone: 'info',
      });
      if (evalResult.arrived) {
        finishLiveArrival(nextIndex);
      }
    },
    [finishLiveArrival, t],
  );

  /** 启动实时导航：位置驱动播放头，复用现有模拟导航的 HUD/相机/语音/步骤。 */
  const activateLiveNavigation = useCallback(
    (
      startPlan: MapNavigationPlanResult,
      startIndex: NavigationIndex,
      live: LiveNavigationLocation,
      receivedAt: number,
    ) => {
      if (typeof live.x !== 'number' || typeof live.z !== 'number') return;
      const nowMs = Date.now();
      const effectiveAge = effectiveLiveAgeMs(live, receivedAt, nowMs);
      const warnAfterMs =
        live.freshness?.warnAfterMs ?? LIVE_NAVIGATION_CONFIG.freshness.warnAfterMs;
      const staleAfterMs =
        live.freshness?.staleAfterMs ?? LIVE_NAVIGATION_CONFIG.freshness.staleAfterMs;
      cancelSpeech();
      primeNavigationAudio();

      planRef.current = startPlan;
      setPlan(startPlan);
      indexRef.current = startIndex;
      liveReplanStateRef.current = createLiveReplanState();
      liveReplanningRef.current = false;
      setLiveReplanStatus('idle');
      setAskRouteEvent(undefined);
      autoReplanRef.current = true;
      setAutoReplan(true);

      const evalResult = evaluateLiveProgress(
        undefined,
        startIndex,
        { ageMs: effectiveAge, observedAt: live.observedAt, x: live.x, z: live.z },
        { mode: startPlan.mode, nowMs, staleAfterMs, warnAfterMs },
      );
      const fix: LiveFixSnapshot = {
        ageMs: effectiveAge,
        observedAt: live.observedAt,
        receivedAt: nowMs,
        x: live.x,
        z: live.z,
      };
      liveFixRef.current = fix;
      liveEvalRef.current = evalResult.state;
      liveHeadingRef.current = evalResult.heading;
      liveDistanceRef.current = evalResult.distance;
      const elapsed = getNavigationElapsedAtDistance(startIndex, evalResult.distance);
      elapsedRef.current = elapsed;
      setDisplayElapsed(elapsed);
      setLiveHud({
        ageMs: effectiveAge,
        offRoute: evalResult.offRoute,
        offRouteDistance: evalResult.offRouteDistance,
        playerName: live.playerName,
        presence: live.presence,
        receivedAt: nowMs,
        staleAfterMs,
        status: 'ready',
        suspectedWrongWay: evalResult.suspectedWrongWay,
        warnAfterMs,
      });
      setLiveClock(nowMs);
      sourceRef.current = 'live';
      setSource('live');
      phaseRef.current = 'running';
      setPhase('running');
      setStepsOpen(false);
      setMoreOpen(false);
      followingRef.current = true;
      setFollowing(true);
      endingAnnouncedRef.current = false;
      arrivalAnnouncedRef.current = false;
      pendingSpeechRef.current = null;

      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        const freshVoices = window.speechSynthesis.getVoices();
        if (freshVoices.length > 0) voicesRef.current = freshVoices;
      }
      const llmSpeechActive = llmTtsEnabledRef.current && Boolean(llmTtsRuntimeRef.current);
      if (voiceEnabledRef.current && !speechSupportedRef.current && !llmSpeechActive) {
        publishToastRequested({
          dedupeKey: 'navigation-speech-unsupported',
          message: t('map.navigation.sound.unsupported'),
          tone: 'info',
        });
      } else if (voiceEnabledRef.current && !llmSpeechActive && voicesRef.current.length === 0) {
        publishToastRequested({
          dedupeKey: 'navigation-speech-no-voices',
          message: t('map.navigation.sound.noVoice'),
          tone: 'info',
        });
      }
      if (voiceEnabledRef.current) {
        void checkNavigationAudioOutput();
      }

      const voiceSpeedRate = getLiveVoiceSpeedRate(
        startIndex,
        evalResult.distance,
        evalResult.speedKmh,
      );
      voiceStateRef.current = createNavigationVoiceState(
        startIndex,
        evalResult.distance,
        elapsed,
        voiceSpeedRate,
      );
      voiceSkipUntilRef.current = performance.now() + 800;
      if (evalResult.arrived) {
        finishLiveArrival(startIndex);
        return;
      }
      const remainingMinutes = getLiveRemainingMinutes(
        startIndex,
        evalResult.distance,
        Math.max(1, Math.round(startPlan.estimatedMinutes)),
      );
      const startPrompt = buildLiveNavigationStartPrompt({
        density: voiceDensityRef.current,
        distance: evalResult.distance,
        elapsedSeconds: elapsed,
        index: startIndex,
        remainingDistance: Math.max(0, startIndex.totalDistance - evalResult.distance),
        remainingMinutes,
        speed: voiceSpeedRate,
        t,
      });
      speakText(startPrompt.text, { cue: startPrompt.cue === 'near', urgent: true });
    },
    [
      cancelSpeech,
      checkNavigationAudioOutput,
      finishLiveArrival,
      primeNavigationAudio,
      speakText,
      t,
    ],
  );

  const startLiveNavigation = useCallback(async () => {
    if (liveStartBusy || phaseRef.current !== 'prepare') return;
    setLiveStartBusy(true);
    try {
      const result = await fetchLiveNavigationLocation();
      if (!result.ok) {
        const reason: LiveBlockedReason =
          result.code === 'login_required'
            ? 'login_required'
            : result.code === 'binding_required'
              ? 'binding_required'
              : 'error';
        setLiveAvailability({ status: 'blocked', reason, message: result.message });
        publishToastRequested({
          dedupeKey: 'navigation-live-start-failed',
          message: t('map.navigation.live.startFailed'),
          tone: 'error',
        });
        return;
      }
      const live = result.live;
      const nowMs = Date.now();
      const effectiveAge = effectiveLiveAgeMs(live, result.receivedAt, nowMs);
      const staleAfterMs =
        live.freshness?.staleAfterMs ?? LIVE_NAVIGATION_CONFIG.freshness.staleAfterMs;
      if (
        live.status !== 'ready' ||
        typeof live.x !== 'number' ||
        typeof live.z !== 'number' ||
        effectiveAge > staleAfterMs
      ) {
        const reason: LiveBlockedReason =
          live.status === 'ready' ? 'stale' : resolveLiveBlockedReason(live);
        setLiveAvailability({
          status: 'blocked',
          reason,
          live,
          receivedAt: result.receivedAt,
          message: live.message,
        });
        publishToastRequested({
          dedupeKey: 'navigation-live-start-failed',
          message: t('map.navigation.live.startFailed'),
          tone: 'error',
        });
        return;
      }
      setLiveAvailability({ status: 'ready', live, receivedAt: result.receivedAt });
      cancelSpeech();
      primeNavigationAudio();

      const fix: LiveFixSnapshot = {
        ageMs: effectiveAge,
        observedAt: live.observedAt,
        receivedAt: result.receivedAt,
        x: live.x,
        z: live.z,
      };
      let planForStart = planRef.current;
      let indexForStart = indexRef.current;
      const projection = projectLivePosition(indexForStart, fix, { mode: planForStart.mode });
      const originDistance = Math.hypot(
        live.x - planForStart.origin.coordinate[0],
        live.z - planForStart.origin.coordinate[1],
      );
      // 起点落在路线走廊内且离计划起点不远时直接投影；否则先按当前位置重算再开始，
      // 避免刚起步就因偏航触发自动重算。
      const needsReplan = !projection || !projection.onRoute || originDistance > 30;
      if (needsReplan) {
        const replanned = await requestLiveReplan({
          auto: false,
          fix,
          mode: planForStart.mode,
          planForReplan: planForStart,
        });
        if (!replanned) {
          publishToastRequested({
            dedupeKey: 'navigation-live-replan-failed',
            message: t('map.navigation.live.startFailed'),
            tone: 'error',
          });
          return;
        }
        planForStart = replanned.plan;
        indexForStart = replanned.index;
      }
      activateLiveNavigation(planForStart, indexForStart, live, result.receivedAt);
    } finally {
      setLiveStartBusy(false);
    }
  }, [
    activateLiveNavigation,
    cancelSpeech,
    liveStartBusy,
    primeNavigationAudio,
    requestLiveReplan,
    t,
  ]);

  const readElapsedNow = useCallback(() => {
    if (phaseRef.current === 'running' && anchorRef.current) {
      const anchor = anchorRef.current;
      const value = anchor.elapsed + ((performance.now() - anchor.wallMs) / 1000) * anchor.speed;
      const clamped = Math.min(totalDurationRef.current, Math.max(0, value));
      elapsedRef.current = clamped;
      return clamped;
    }
    return elapsedRef.current;
  }, []);

  const startSimulation = useCallback(() => {
    cancelSpeech();
    primeNavigationAudio();
    sourceRef.current = 'simulation';
    setSource('simulation');
    setLiveHud(null);
    liveEvalRef.current = undefined;
    liveDistanceRef.current = 0;
    pendingSpeechRef.current = null;
    setLiveReplanStatus('idle');
    setAskRouteEvent(undefined);
    const now = performance.now();
    elapsedRef.current = 0;
    const startSpeed = getNavigationEffectiveSpeedRate(index, 0, speedRef.current);
    // 上车时物理车速为 0；时钟保留一个极小的推进量，避免起步瞬间完全停住。
    anchorRef.current = { elapsed: 0, speed: Math.max(0.05, startSpeed), wallMs: now };
    phaseRef.current = 'running';
    setDisplayElapsed(0);
    setPhase('running');
    setStepsOpen(false);
    setMoreOpen(false);
    followingRef.current = true;
    setFollowing(true);
    endingAnnouncedRef.current = false;
    voiceStateRef.current = createNavigationVoiceState(index, 0, 0, startSpeed);
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const freshVoices = window.speechSynthesis.getVoices();
      if (freshVoices.length > 0) voicesRef.current = freshVoices;
    }
    const llmSpeechActive = llmTtsEnabledRef.current && Boolean(llmTtsRuntimeRef.current);
    if (voiceEnabledRef.current && !speechSupportedRef.current && !llmSpeechActive) {
      publishToastRequested({
        dedupeKey: 'navigation-speech-unsupported',
        message: t('map.navigation.sound.unsupported'),
        tone: 'info',
      });
    } else if (voiceEnabledRef.current && !llmSpeechActive && voicesRef.current.length === 0) {
      publishToastRequested({
        dedupeKey: 'navigation-speech-no-voices',
        message: t('map.navigation.sound.noVoice'),
        tone: 'info',
      });
    }
    if (voiceEnabledRef.current) {
      // 语音播报开启时检查输出设备/音频上下文，避免设备静音时用户误以为播报失效。
      void checkNavigationAudioOutput();
    }
    // 首个动作若已在近/早提醒范围内，直接并进“开始导航”，避免基线跳过阈值后丢失。
    const startPrompt = buildNavigationStartPrompt({
      density: voiceDensityRef.current,
      distance: 0,
      elapsedSeconds: 0,
      index,
      speed: startSpeed,
      t,
      totalMinutes,
    });
    speakText(startPrompt.text, { cue: startPrompt.cue === 'near', urgent: true });
  }, [
    cancelSpeech,
    checkNavigationAudioOutput,
    index,
    primeNavigationAudio,
    speakText,
    t,
    totalMinutes,
  ]);

  // 准备态检查本人实时位置可用性（登录、绑定、在线、新鲜度）。
  useEffect(() => {
    if (phase !== 'prepare') return undefined;
    let cancelled = false;
    const controller = new AbortController();
    setLiveAvailability({ status: 'checking' });
    void fetchLiveNavigationLocation({ signal: controller.signal }).then((result) => {
      if (cancelled) return;
      setLiveAvailability(liveAvailabilityFromResult(result));
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [phase, liveRetryToken]);

  // 1s 时钟只用于“X 秒前”和实时新鲜度展示，不驱动任何逻辑判定。
  useEffect(() => {
    if (source !== 'live' && phase !== 'prepare') return undefined;
    setLiveClock(Date.now());
    const timer = window.setInterval(() => setLiveClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [source, phase]);

  // 实时导航轮询：可见时按 live-config.pollMs 拉本人位置；隐藏暂停、恢复可见/网络恢复立即刷新。
  useEffect(() => {
    if (source !== 'live' || (phase !== 'running' && phase !== 'paused')) return undefined;
    let disposed = false;
    let timer: number | null = null;
    let controller: AbortController | null = null;
    let failureCount = 0;
    let inFlight = false;

    const schedule = (delay: number) => {
      if (disposed) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(
        () => {
          timer = null;
          void poll();
        },
        Math.max(0, delay),
      );
    };

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const poll = async () => {
      if (disposed || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        schedule(LIVE_NAVIGATION_CONFIG.pollMs);
        return;
      }
      inFlight = true;
      const localController = new AbortController();
      controller = localController;
      let result: LiveLocationFetchResult;
      try {
        result = await fetchLiveNavigationLocation({ signal: localController.signal });
      } catch {
        result = { ok: false, code: 'network' };
      } finally {
        inFlight = false;
      }
      if (disposed) return;

      if (!result.ok) {
        failureCount += 1;
        if (result.code === 'login_required' || result.code === 'binding_required') {
          const reason: LiveBlockedReason =
            result.code === 'login_required' ? 'login_required' : 'binding_required';
          setLiveAvailability({ status: 'blocked', reason, message: result.message });
          setLiveHud((current) => (current ? { ...current, status: 'blocked' } : current));
        } else {
          setLiveHud((current) => (current ? { ...current, status: 'error' } : current));
        }
        if (speakingRef.current || pendingSpeechRef.current || voiceStateRef.current) {
          cancelSpeech();
          voiceStateRef.current = null;
          pendingSpeechRef.current = null;
        }
        const backoff = Math.min(
          LIVE_NAVIGATION_CONFIG.pollMs * 2 ** Math.min(failureCount, 2),
          12_000,
        );
        schedule(backoff);
        return;
      }

      failureCount = 0;
      const live = result.live;
      const nowMs = Date.now();
      const effectiveAge = effectiveLiveAgeMs(live, result.receivedAt, nowMs);
      const warnAfterMs =
        live.freshness?.warnAfterMs ?? LIVE_NAVIGATION_CONFIG.freshness.warnAfterMs;
      const staleAfterMs =
        live.freshness?.staleAfterMs ?? LIVE_NAVIGATION_CONFIG.freshness.staleAfterMs;
      const fresh =
        live.status === 'ready' &&
        typeof live.x === 'number' &&
        typeof live.z === 'number' &&
        effectiveAge <= staleAfterMs;

      if (!fresh) {
        const status: LiveHudState['status'] =
          live.status === 'offline'
            ? 'offline'
            : live.status === 'unavailable'
              ? 'unavailable'
              : 'stale';
        setLiveHud((current) => ({
          ageMs: effectiveAge,
          offRoute: current?.offRoute ?? false,
          offRouteDistance: current?.offRouteDistance ?? 0,
          playerName: live.playerName ?? current?.playerName,
          presence: live.presence ?? current?.presence,
          receivedAt: nowMs,
          staleAfterMs,
          status,
          suspectedWrongWay: false,
          warnAfterMs,
        }));
        if (speakingRef.current || pendingSpeechRef.current || voiceStateRef.current) {
          cancelSpeech();
          voiceStateRef.current = null;
          pendingSpeechRef.current = null;
        }
        schedule(LIVE_NAVIGATION_CONFIG.pollMs);
        return;
      }

      const x = live.x as number;
      const z = live.z as number;
      const currentIndex = indexRef.current;
      const currentPlan = planRef.current;
      liveFixRef.current = {
        ageMs: effectiveAge,
        observedAt: live.observedAt,
        receivedAt: result.receivedAt,
        x,
        z,
      };
      if (liveAvailabilityRef.current.status === 'blocked') {
        setLiveAvailability({ status: 'ready', live, receivedAt: result.receivedAt });
      }
      const previousHud = liveHudRef.current;
      const evalResult = evaluateLiveProgress(
        liveEvalRef.current,
        currentIndex,
        { ageMs: effectiveAge, observedAt: live.observedAt, x, z },
        { mode: currentPlan.mode, nowMs, staleAfterMs, warnAfterMs },
      );
      liveEvalRef.current = evalResult.state;
      liveHeadingRef.current = evalResult.heading;
      setLiveClock(nowMs);

      if (evalResult.arrived) {
        setLiveHud({
          ageMs: effectiveAge,
          offRoute: false,
          offRouteDistance: 0,
          playerName: live.playerName ?? previousHud?.playerName,
          presence: live.presence ?? previousHud?.presence,
          receivedAt: nowMs,
          staleAfterMs,
          status: 'ready',
          suspectedWrongWay: false,
          warnAfterMs,
        });
        finishLiveArrival(currentIndex);
        return;
      }

      liveDistanceRef.current = evalResult.distance;
      const elapsed = getNavigationElapsedAtDistance(currentIndex, evalResult.distance);
      elapsedRef.current = elapsed;
      setDisplayElapsed(elapsed);
      setLiveHud({
        ageMs: effectiveAge,
        offRoute: evalResult.offRoute,
        offRouteDistance: evalResult.offRouteDistance,
        playerName: live.playerName ?? previousHud?.playerName,
        presence: live.presence ?? previousHud?.presence,
        receivedAt: nowMs,
        staleAfterMs,
        status: 'ready',
        suspectedWrongWay: evalResult.suspectedWrongWay,
        warnAfterMs,
      });

      const speedRate = getLiveVoiceSpeedRate(
        currentIndex,
        evalResult.distance,
        evalResult.speedKmh,
      );
      const voiceWasInactive =
        !previousHud ||
        previousHud.status !== 'ready' ||
        previousHud.offRoute ||
        !voiceStateRef.current;
      if (evalResult.offRoute) {
        if (voiceStateRef.current || speakingRef.current || pendingSpeechRef.current) {
          cancelSpeech();
          pendingSpeechRef.current = null;
        }
        voiceStateRef.current = null;
      } else if (evalResult.jumped || evalResult.leftOffRoute || voiceWasInactive) {
        // 大跳（载具）/回到路线/从过期恢复：直接 seek 并重建基线，不补播中间动作。
        voiceStateRef.current = createNavigationVoiceState(
          currentIndex,
          evalResult.distance,
          elapsed,
          speedRate,
        );
        voiceSkipUntilRef.current = performance.now() + 800;
      }

      if (
        evalResult.offRoute &&
        !liveReplanningRef.current &&
        autoReplanRef.current &&
        phaseRef.current === 'running'
      ) {
        const gate = canTriggerLiveReplan(liveReplanStateRef.current, { nowMs: Date.now() });
        if (gate.allowed) {
          // 偏航时 state.distance 保留上次有效进度；按几何投影所在 leg 判断是否还在车程/已下车。
          const mode = pickLiveReplanMode(
            currentIndex,
            evalResult.projection?.distance ?? evalResult.distance,
            currentPlan.mode,
          );
          const fixForReplan: LiveFixSnapshot = {
            ageMs: effectiveAge,
            observedAt: live.observedAt,
            receivedAt: result.receivedAt,
            x,
            z,
          };
          void requestLiveReplan({
            auto: true,
            fix: fixForReplan,
            mode,
            planForReplan: currentPlan,
          }).then((replanned) => {
            if (sourceRef.current !== 'live' || phaseRef.current === 'arrived') return;
            if (!replanned) {
              publishToastRequested({
                dedupeKey: 'navigation-live-replan-failed',
                message: t('map.navigation.live.replanFailed'),
                tone: 'error',
              });
              return;
            }
            applyReplannedPlan(replanned.plan, replanned.index, fixForReplan);
          });
        }
      }
      schedule(LIVE_NAVIGATION_CONFIG.pollMs);
    };

    const handleVisibility = () => {
      if (disposed || document.visibilityState !== 'visible') return;
      clearTimer();
      void poll();
    };
    const handleOnline = () => {
      if (disposed) return;
      clearTimer();
      void poll();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);
    void poll();

    return () => {
      disposed = true;
      clearTimer();
      controller?.abort();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
    };
  }, [applyReplannedPlan, finishLiveArrival, phase, requestLiveReplan, source, t]);

  const pauseSimulation = useCallback(() => {
    if (phaseRef.current !== 'running') return;
    if (sourceRef.current === 'live') {
      phaseRef.current = 'paused';
      setPhase('paused');
      cancelSpeech();
      pendingSpeechRef.current = null;
      return;
    }
    const elapsed = readElapsedNow();
    elapsedRef.current = elapsed;
    anchorRef.current = null;
    phaseRef.current = 'paused';
    setDisplayElapsed(elapsed);
    setPhase('paused');
    cancelSpeech();
  }, [cancelSpeech, readElapsedNow]);

  const resumeSimulation = useCallback(() => {
    if (phaseRef.current !== 'paused') return;
    primeNavigationAudio();
    if (sourceRef.current === 'live') {
      const activeIndex = indexRef.current;
      const distance = liveDistanceRef.current;
      const elapsed = getNavigationElapsedAtDistance(activeIndex, distance);
      voiceStateRef.current = createNavigationVoiceState(
        activeIndex,
        distance,
        elapsed,
        getLiveVoiceSpeedRate(activeIndex, distance, liveEvalRef.current?.speedKmh),
      );
      voiceSkipUntilRef.current = performance.now() + 800;
      phaseRef.current = 'running';
      setPhase('running');
      return;
    }
    anchorRef.current = {
      elapsed: elapsedRef.current,
      speed: Math.max(
        0.05,
        getNavigationEffectiveSpeedRate(
          index,
          getNavigationDistanceAtElapsed(index, elapsedRef.current),
          speedRef.current,
        ),
      ),
      wallMs: performance.now(),
    };
    phaseRef.current = 'running';
    setPhase('running');
  }, [index, primeNavigationAudio]);

  const changeSpeed = useCallback(
    (nextSpeed: NavigationSpeed) => {
      if (sourceRef.current === 'live') return;
      const elapsed = readElapsedNow();
      elapsedRef.current = elapsed;
      speedRef.current = nextSpeed;
      if (phaseRef.current === 'running') {
        anchorRef.current = {
          elapsed,
          speed: Math.max(
            0.05,
            getNavigationEffectiveSpeedRate(
              index,
              getNavigationDistanceAtElapsed(index, elapsed),
              nextSpeed,
            ),
          ),
          wallMs: performance.now(),
        };
      }
      setSpeed(nextSpeed);
      setDisplayElapsed(elapsed);
    },
    [index, readElapsedNow],
  );

  const seekToDistance = useCallback(
    (distance: number) => {
      if (sourceRef.current === 'live') return;
      const clamped = Math.min(totalDistance, Math.max(0, distance));
      const elapsed = getNavigationElapsedAtDistance(index, clamped);
      elapsedRef.current = elapsed;
      anchorRef.current = null;
      cancelSpeech();
      endingAnnouncedRef.current = false;
      if (clamped >= totalDistance - 0.01) {
        elapsedRef.current = totalDurationSeconds;
        phaseRef.current = 'arrived';
        setDisplayElapsed(totalDurationSeconds);
        setPhase('arrived');
        followingRef.current = true;
        setFollowing(true);
        voiceStateRef.current = null;
        return;
      }
      phaseRef.current = 'paused';
      setDisplayElapsed(elapsed);
      setPhase('paused');
      voiceStateRef.current = createNavigationVoiceState(
        index,
        clamped,
        elapsed,
        getNavigationEffectiveSpeedRate(index, clamped, speedRef.current),
      );
    },
    [cancelSpeech, index, totalDistance, totalDurationSeconds],
  );

  const handleSeekStart = useCallback(() => {
    cancelSpeech();
  }, [cancelSpeech]);

  const handleUserCameraInteraction = useCallback(() => {
    if (phaseRef.current === 'prepare') return;
    followingRef.current = false;
    setFollowing(false);
  }, []);

  const handleRecenter = useCallback(() => {
    followingRef.current = true;
    setFollowing(true);
  }, []);

  // 播放/继续时自动回到导航位置：用户拖动或缩放地图后，点播放就不要停在原地。
  const handlePlayToggle = useCallback(() => {
    if (phaseRef.current === 'running') {
      pauseSimulation();
      return;
    }
    handleRecenter();
    resumeSimulation();
  }, [handleRecenter, pauseSimulation, resumeSimulation]);

  const handleViewModeChange = useCallback((nextMode: NavigationViewMode) => {
    setViewMode(nextMode);
    followingRef.current = true;
    setFollowing(true);
  }, []);

  const handleSatelliteChange = useCallback((enabled: boolean) => {
    setSatelliteEnabled(enabled);
  }, []);

  /** 点击指北针按 2D 沿路 → 2D 正北 → 3D 沿路循环切换视角，并轻提示当前视角。 */
  const handleCompassClick = useCallback(() => {
    const order: NavigationViewMode[] = ['2d-route', '2d-north', '3d-route'];
    const currentIndex = order.indexOf(viewModeRef.current);
    const nextMode = order[(currentIndex + 1) % order.length]!;
    viewModeRef.current = nextMode;
    setViewMode(nextMode);
    followingRef.current = true;
    setFollowing(true);
    const modeLabel =
      nextMode === '3d-route'
        ? t('map.navigation.view.3d')
        : nextMode === '2d-north'
          ? t('map.navigation.view.north')
          : t('map.navigation.view.route');
    publishToastRequested({
      dedupeKey: 'navigation-view-mode',
      durationMs: 1600,
      message: t('map.navigation.view.switched', { mode: modeLabel }),
      tone: 'info',
    });
  }, [t]);

  const handleOpenMore = useCallback(() => {
    setStepsOpen(false);
    setMoreOpen(true);
  }, []);

  const handleOpenSteps = useCallback(() => {
    setMoreOpen(false);
    setStepsOpen(true);
  }, []);

  const handleVoiceGenderChange = useCallback((nextGender: NavigationVoiceGender) => {
    setVoiceGender(nextGender);
  }, []);

  const handleVoiceLanguageChange = useCallback((nextLanguage: NavigationVoiceLanguage) => {
    setVoiceLanguage(nextLanguage);
  }, []);

  const handleVoiceModeChange = useCallback(
    (nextMode: NavigationVoiceMode) => {
      setVoiceMode(nextMode);
      if (nextMode === 'off') {
        cancelSpeech();
        return;
      }
      const llmSpeechActive = llmTtsEnabledRef.current && Boolean(llmTtsRuntimeRef.current);
      if (!voiceSupported && !llmSpeechActive) {
        publishToastRequested({
          dedupeKey: 'navigation-speech-unsupported',
          message: t('map.navigation.sound.unsupported'),
          tone: 'info',
        });
        return;
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        const freshVoices = window.speechSynthesis.getVoices();
        if (freshVoices.length > 0) voicesRef.current = freshVoices;
      }
      if (!llmSpeechActive && voicesRef.current.length === 0) {
        publishToastRequested({
          dedupeKey: 'navigation-speech-no-voices',
          message: t('map.navigation.sound.noVoice'),
          tone: 'info',
        });
      }
      // 从关闭切到开启时也做一次输出检查，静音/无输出设备时提示用户检查音量。
      void checkNavigationAudioOutput();
    },
    [cancelSpeech, checkNavigationAudioOutput, t, voiceSupported],
  );

  const handleLlmTtsChange = useCallback(
    (nextEnabled: boolean) => {
      if (!nextEnabled) {
        setLlmTtsEnabled(false);
        return;
      }
      void refreshLlmTtsRuntime().then((runtime) => {
        if (!runtime) {
          publishToastRequested({
            dedupeKey: 'navigation-llm-tts-unavailable',
            message: t('map.navigation.sound.llmTtsNeedsKey'),
            tone: 'info',
          });
          return;
        }
        setLlmTtsEnabled(true);
      });
    },
    [refreshLlmTtsRuntime, t],
  );

  useEffect(() => {
    if (!controllerReady || phase === 'prepare') return undefined;
    const timer = window.setInterval(() => {
      const controller = controllerRef.current;
      if (!controller) return;
      const next = controller.getOrientation();
      setNavigationOrientation((current) =>
        Math.abs(current.heading - next.heading) < 0.4 && Math.abs(current.pitch - next.pitch) < 0.4
          ? current
          : next,
      );
    }, 120);
    return () => window.clearInterval(timer);
  }, [controllerReady, phase]);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 720px)');
    const sync = () => setCompactViewport(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (phase !== 'prepare') {
      setPreparePanelInsetBottom(null);
      return;
    }
    const panel = preparePanelRef.current;
    if (!panel) return;
    const measure = () => {
      const rect = panel.getBoundingClientRect();
      const next = Math.max(0, window.innerHeight - rect.top + 16);
      setPreparePanelInsetBottom((current) =>
        current !== null && Math.abs(current - next) < 1 ? current : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [phase]);

  useEffect(() => {
    const notifyOffline = () => {
      publishToastRequested({
        dedupeKey: 'navigation-offline',
        message: t('map.navigation.offline'),
        tone: 'info',
      });
    };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      notifyOffline();
    }
    window.addEventListener('offline', notifyOffline);
    return () => window.removeEventListener('offline', notifyOffline);
  }, [t]);

  useEffect(() => {
    const preferences = readNavigationPreferences();
    setSatelliteEnabled(preferences.satelliteEnabled);
    setViewMode(preferences.viewMode);
    setVoiceMode(preferences.voiceMode);
    setVoiceGender(preferences.voiceGender);
    setVoiceLanguage(preferences.voiceLanguage);
    setAskReminderEnabled(preferences.askReminderEnabled);
    setLlmTtsEnabled(preferences.llmTtsEnabled);
    setPreferencesLoaded(true);
  }, []);

  useEffect(() => {
    void refreshLlmTtsRuntime();
  }, [refreshLlmTtsRuntime]);

  useEffect(() => {
    if (moreOpen) {
      void refreshLlmTtsRuntime();
    }
  }, [moreOpen, refreshLlmTtsRuntime]);

  useEffect(() => {
    if (!preferencesLoaded) return;
    writeNavigationPreferences({
      satelliteEnabled,
      viewMode,
      voiceGender,
      voiceLanguage,
      voiceMode,
      askReminderEnabled,
      llmTtsEnabled,
    });
  }, [
    preferencesLoaded,
    satelliteEnabled,
    viewMode,
    voiceGender,
    voiceLanguage,
    voiceMode,
    askReminderEnabled,
    llmTtsEnabled,
  ]);

  useEffect(() => {
    // 瓦片源只服务卫星底图，单独加载，不能拖慢路线导航首屏。
    const controller = new AbortController();
    let cancelled = false;
    fetch(appPath('/api/map/tile-providers'), {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: MapTileProvidersResponse | null) => {
        if (!cancelled && payload && Array.isArray(payload.items)) {
          setTileProviders(payload.items);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (tileProviders.length === 0) {
      if (selectedTileProviderId) {
        setSelectedTileProviderId('');
        writeSelectedMapTileProviderId('');
      }
      return;
    }
    if (!tileProviders.some((provider) => provider.id === selectedTileProviderId)) {
      const fallbackProviderId = tileProviders[0]!.id;
      setSelectedTileProviderId(fallbackProviderId);
      writeSelectedMapTileProviderId(fallbackProviderId);
    }
  }, [selectedTileProviderId, tileProviders]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const synth = window.speechSynthesis;
    if (!synth || typeof window.SpeechSynthesisUtterance === 'undefined') {
      speechSupportedRef.current = false;
      setVoiceSupported(false);
      return;
    }
    speechSupportedRef.current = true;
    setVoiceSupported(true);
    const syncVoices = () => {
      voicesRef.current = synth.getVoices();
    };
    syncVoices();
    if (typeof synth.addEventListener === 'function') {
      synth.addEventListener('voiceschanged', syncVoices);
    }
    return () => {
      if (typeof synth.removeEventListener === 'function') {
        synth.removeEventListener('voiceschanged', syncVoices);
      }
      cancelSpeech();
      const context = audioContextRef.current;
      audioContextRef.current = null;
      if (context && context.state !== 'closed') {
        void context.close().catch(() => undefined);
      }
    };
  }, [cancelSpeech]);

  useEffect(() => {
    if (!voiceEnabled) {
      const owner = speechOwnerRef.current;
      if (owner === 'nav') {
        cancelSpeech();
      } else if (!answerSpeechRef.current && owner !== 'near' && owner !== 'reminder') {
        pendingSpeechRef.current = null;
      }
    }
  }, [cancelSpeech, voiceEnabled]);

  useEffect(() => () => clearSpeechStartTimer(), [clearSpeechStartTimer]);

  useEffect(() => {
    if (phase !== 'arrived') {
      arrivalAnnouncedRef.current = false;
      return;
    }
    if (arrivalAnnouncedRef.current) return;
    arrivalAnnouncedRef.current = true;
    if (endingAnnouncedRef.current) return;
    speakText(tRef.current('map.navigation.voice.arrive'), { urgent: true });
  }, [phase, speakText]);

  useEffect(() => {
    if (!stepsOpen && !moreOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setStepsOpen(false);
      setMoreOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [moreOpen, stepsOpen]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (phaseRef.current === 'running' && indexRef.current) {
        if (sourceRef.current === 'live') {
          const distance = liveDistanceRef.current;
          const elapsed = getNavigationElapsedAtDistance(indexRef.current, distance);
          voiceStateRef.current = createNavigationVoiceState(
            indexRef.current,
            distance,
            elapsed,
            getLiveVoiceSpeedRate(indexRef.current, distance, liveEvalRef.current?.speedKmh),
          );
        } else {
          const elapsed = readElapsedNow();
          const distance = getNavigationDistanceAtElapsed(indexRef.current, elapsed);
          voiceStateRef.current = createNavigationVoiceState(
            indexRef.current,
            distance,
            elapsed,
            getNavigationEffectiveSpeedRate(indexRef.current, distance, speedRef.current),
          );
        }
        voiceSkipUntilRef.current = performance.now() + 800;
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [readElapsedNow]);

  useEffect(() => {
    let disposed = false;
    let lock: WakeLockSentinelLike | null = null;
    const release = () => {
      if (!lock) return;
      const current = lock;
      lock = null;
      void current.release().catch(() => undefined);
    };
    const acquire = async () => {
      if (disposed || phaseRef.current !== 'running') {
        release();
        return;
      }
      if (document.visibilityState !== 'visible' || lock) return;
      const wakeLock = (navigator as unknown as NavigatorWithWakeLock).wakeLock;
      if (!wakeLock) return;
      try {
        const sentinel = await wakeLock.request('screen');
        if (disposed || phaseRef.current !== 'running') {
          void sentinel.release().catch(() => undefined);
          return;
        }
        lock = sentinel;
        sentinel.addEventListener?.('release', () => {
          if (lock === sentinel) lock = null;
        });
      } catch {
        // 电量、权限或浏览器限制下拿不到亮屏锁不影响导航本身。
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void acquire();
      } else {
        release();
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      release();
    };
  }, [phase]);

  useEffect(() => {
    if (phase === 'prepare') return;
    let frameId = 0;
    let lastHudAt = 0;
    let lastVoiceAt = 0;

    const tick = () => {
      const now = performance.now();
      const liveMode = sourceRef.current === 'live';
      let elapsed: number;
      let distance: number;
      let effectiveRate: number;

      if (liveMode) {
        // 实时导航：进度由玩家位置驱动（位置驱动 seek），不再用路线时钟推进。
        distance = liveDistanceRef.current;
        elapsed = getNavigationElapsedAtDistance(index, distance);
        effectiveRate = getLiveVoiceSpeedRate(index, distance, liveEvalRef.current?.speedKmh);
      } else {
        elapsed = readElapsedNow();
        if (phaseRef.current === 'running' && elapsed >= totalDurationSeconds - 1e-4) {
          elapsedRef.current = totalDurationSeconds;
          anchorRef.current = null;
          phaseRef.current = 'arrived';
          setDisplayElapsed(totalDurationSeconds);
          setPhase('arrived');
          followingRef.current = true;
          setFollowing(true);
          elapsed = totalDurationSeconds;
        }
        distance = getNavigationDistanceAtElapsed(index, elapsed);
        // 按物理车速（起步加速、路口减速、90% 限速巡航）换算路线时钟，形成自然的加减速过程。
        effectiveRate = getNavigationEffectiveSpeedRate(index, distance, speedRef.current);
        if (phaseRef.current === 'running' && anchorRef.current) {
          anchorRef.current = {
            elapsed,
            speed: Math.max(0.05, effectiveRate),
            wallMs: now,
          };
        }
      }

      const point = getNavigationPointAtDistance(index, distance);
      const controller = controllerRef.current;
      if (controller) {
        const liveFix = liveMode ? liveFixRef.current : null;
        controller.setNavigationCursor({
          label: '',
          x: liveFix?.x ?? point.x,
          y: 8 + (point.y - (plan.navigation.referenceY ?? 64)),
          z: liveFix?.z ?? point.z,
          heading: liveMode
            ? liveHeadingRef.current
            : getNavigationHeadingAtDistance(index, distance),
        });
        if (followingRef.current && !askCameraFrozenRef.current) {
          const aspect = window.innerWidth / Math.max(1, window.innerHeight);
          if (liveMode && liveHudRef.current?.offRoute && liveFix) {
            // 偏航时相机跟随玩家真实位置，而不是继续盯着路线投影点。
            const baseCamera = getNavigationFollowCamera(
              index,
              distance,
              viewModeRef.current,
              aspect,
            );
            controller.setNavigationView({
              ...baseCamera,
              heading: liveHeadingRef.current || baseCamera.heading,
              x: liveFix.x,
              z: liveFix.z,
            });
          } else {
            controller.setNavigationView(
              phaseRef.current === 'arrived'
                ? getNavigationArrivalCamera(index, viewModeRef.current, aspect)
                : getNavigationFollowCamera(index, distance, viewModeRef.current, aspect),
            );
          }
        }
      }

      if (!liveMode && phaseRef.current === 'running' && now - lastHudAt >= 90) {
        lastHudAt = now;
        setDisplayElapsed(elapsed);
      }

      const canDeliverSpeech =
        voiceEnabledRef.current &&
        (speechSupportedRef.current ||
          (llmTtsEnabledRef.current && Boolean(llmTtsRuntimeRef.current)));
      const pendingBeforeTick = pendingSpeechRef.current;
      if (
        pendingBeforeTick &&
        ((pendingBeforeTick.actionElapsedSeconds !== undefined &&
          elapsed >= pendingBeforeTick.actionElapsedSeconds - 0.75) ||
          now - pendingBeforeTick.createdAt > 15000)
      ) {
        // 目标动作已到/已过或缓存过久，补播会变成过时指令，直接丢弃。
        pendingSpeechRef.current = null;
      }

      const liveVoiceAllowed =
        !liveMode ||
        (phaseRef.current === 'running' &&
          liveHudRef.current?.status === 'ready' &&
          !liveHudRef.current?.offRoute &&
          !liveReplanningRef.current);
      if (
        phaseRef.current === 'running' &&
        document.visibilityState === 'visible' &&
        !askVoiceMutedRef.current &&
        now >= voiceSkipUntilRef.current &&
        now - lastVoiceAt >= 100 &&
        liveVoiceAllowed
      ) {
        lastVoiceAt = now;
        const state = voiceStateRef.current;
        if (state) {
          const prompt = advanceNavigationVoice(state, {
            density: voiceDensityRef.current,
            distance,
            elapsedSeconds: elapsed,
            index,
            speed: Math.max(0.25, effectiveRate),
            t: tRef.current,
          });
          if (prompt) {
            const nextForSpeech = getNavigationView(index, distance).nextAction;
            const canSpeakNow = canDeliverSpeech && !speakingRef.current;
            const urgent = prompt.kind === 'transition';
            const isNear = prompt.cue === 'near';
            const queued = pendingSpeechRef.current;
            if (answerSpeechRef.current) {
              // 回答播报期间：普通导航播报延后到回答结束按最新情况补播一次；
              // 近提醒则打断回答，节目播完后从被打断那句的开头继续。
              answerNarrationActionsRef.current.handlePrompt(prompt, { near: isNear });
            } else if (queued) {
              // 当前正在播报，且已有一条近播报在等待：把新指令并入同一条，
              // 等语音空闲后一次播出，避免近提醒被吞掉或连续抢话。
              const combinedText = `${queued.text} ${prompt.text}`;
              const combinedCue = queued.cue || isNear;
              pendingSpeechRef.current = null;
              if (urgent || canSpeakNow) {
                speakText(combinedText, { cue: combinedCue, urgent });
              } else if (canDeliverSpeech) {
                pendingSpeechRef.current = {
                  actionElapsedSeconds: queued.actionElapsedSeconds,
                  createdAt: queued.createdAt,
                  cue: combinedCue,
                  text: combinedText,
                };
              }
            } else if (isNear) {
              if (canSpeakNow) {
                // 提示音由 speakText 在语音真正开始时同步触发，不再人为延迟。
                speakText(prompt.text, { cue: true, urgent: false });
              } else if (canDeliverSpeech) {
                pendingSpeechRef.current = {
                  actionElapsedSeconds: nextForSpeech?.globalElapsedSeconds,
                  createdAt: now,
                  cue: true,
                  text: prompt.text,
                };
              }
            } else {
              speakText(prompt.text, { cue: prompt.cue === 'near', urgent });
            }
            if (prompt.endNavigation && !liveMode) {
              // 模拟导航：终点前提前结束语音一响即结束。实时到达只看位置围栏，不能被语音提前结束。
              endingAnnouncedRef.current = true;
              voiceStateRef.current = null;
              elapsedRef.current = totalDurationSeconds;
              anchorRef.current = null;
              phaseRef.current = 'arrived';
              setDisplayElapsed(totalDurationSeconds);
              setPhase('arrived');
              followingRef.current = true;
              setFollowing(true);
            }
          }
        }
      }

      // 当前语句播完后，补播被缓存的近提醒（若期间没有可合并的新指令）。
      const remainingPending = pendingSpeechRef.current;
      if (
        remainingPending &&
        !answerSpeechRef.current &&
        phaseRef.current === 'running' &&
        document.visibilityState === 'visible' &&
        !askVoiceMutedRef.current &&
        canDeliverSpeech &&
        !speakingRef.current
      ) {
        pendingSpeechRef.current = null;
        speakText(remainingPending.text, {
          cue: remainingPending.cue,
          urgent: false,
        });
      }

      frameId = requestAnimationFrame(tick);
    };

    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [
    controllerReady,
    index,
    phase,
    plan.navigation.referenceY,
    readElapsedNow,
    speakText,
    viewMode,
  ]);

  const liveActionLabel = nextAction?.action.label ?? '';
  useEffect(() => {
    if (phase === 'arrived') {
      setLiveAnnouncement(
        t(source === 'live' ? 'map.navigation.arrivedLive' : 'map.navigation.arrived'),
      );
      return;
    }
    if (phase !== 'running') {
      setLiveAnnouncement('');
      return;
    }
    setLiveAnnouncement(liveActionLabel);
  }, [liveActionLabel, phase, source, t]);

  const formattedTotalDistance = t('map.route.distance.blocks', {
    count: Math.round(totalDistance),
  });
  // 剩余时间：模拟按演示行程比例；实时按剩余路线进度比例（与 HUD 现有口径一致）。
  const remainingMinutes =
    source === 'live'
      ? getLiveRemainingMinutes(index, currentDistance, totalMinutes)
      : Math.max(
          1,
          Math.ceil((remainingElapsedSeconds / Math.max(1, totalDurationSeconds)) * totalMinutes),
        );
  const modeIcon = activeMode === 'taxi' ? 'local_taxi' : 'directions_walk';
  const modeLabel = t(activeMode === 'taxi' ? 'map.route.mode.taxi' : 'map.route.mode.walk');

  const handleBackToPlan = useCallback(() => {
    setMoreOpen(false);
    handleExit();
  }, [handleExit]);

  const nextDistance = nextAction
    ? Math.max(0, Math.round(nextAction.globalDistance - currentDistance))
    : 0;
  const followingAction = navigationView.followingAction;
  // 「随后 XX 格」表示完成当前动作后，在下一路段上还要行驶的距离：
  // 即下一个动作到再下一个动作之间的距离，而不是从当前位置算起的总距离。
  const followingDistance =
    followingAction && nextAction
      ? Math.max(0, Math.round(followingAction.globalDistance - nextAction.globalDistance))
      : 0;
  const showActiveHud = phase === 'running' || phase === 'paused';
  // 底栏只服务运行/暂停态；准备态把退出与更多收进准备卡片，到达态使用到达面板。
  const showBottomBar = showActiveHud;
  const recenterVisible = phase !== 'prepare' && phase !== 'arrived' && !following;
  // 速度表显示物理车速：打车按限速 90% 巡航并随加减速变化；演示倍速只影响时间流逝。
  const estimatedSpeed = Math.round(getNavigationPhysicalSpeedKmh(index, currentDistance));
  // 当前道路 chip 只在虚线的“不沿路”轨迹段隐藏，回到道路后重新显示；实时偏航时同样隐藏。
  const onOffRoad =
    source === 'live'
      ? Boolean(liveHud?.offRoute)
      : isNavigationOffRoadAtDistance(index, currentDistance);
  const primaryActionLabel = nextAction ? getNavigationActionDisplayLabel(nextAction.action) : '';
  const followingActionLabel = followingAction
    ? getNavigationActionDisplayLabel(followingAction.action)
    : '';
  const liveNowMs = liveClock || Date.now();
  const liveEffectiveAgeMs = liveHud
    ? Math.max(0, liveHud.ageMs + Math.max(0, liveNowMs - liveHud.receivedAt))
    : 0;
  const liveChipWarning =
    Boolean(liveHud) &&
    liveHud?.status === 'ready' &&
    liveEffectiveAgeMs > (liveHud?.warnAfterMs ?? LIVE_NAVIGATION_CONFIG.freshness.warnAfterMs);
  const liveUnavailable =
    source === 'live' &&
    (!liveHud ||
      liveHud.status !== 'ready' ||
      liveEffectiveAgeMs > (liveHud.staleAfterMs ?? LIVE_NAVIGATION_CONFIG.freshness.staleAfterMs));
  const liveChipTone = liveUnavailable ? 'danger' : liveChipWarning ? 'warning' : 'normal';
  const showLivePausedBanner = source === 'live' && liveUnavailable;
  const showOffRouteBanner =
    source === 'live' && phase !== 'arrived' && Boolean(liveHud?.offRoute) && !liveUnavailable;
  const liveBlockedAvailability =
    liveAvailability.status === 'blocked' ? liveAvailability : undefined;
  const liveBlockedAgeMs = liveBlockedAvailability?.live
    ? effectiveLiveAgeMs(
        liveBlockedAvailability.live,
        liveBlockedAvailability.receivedAt ?? liveNowMs,
        liveNowMs,
      )
    : 0;
  const livePreparePrimary = Boolean(liveIntent && liveAvailability.status === 'ready');
  const livePrepareAge =
    liveAvailability.status === 'ready'
      ? effectiveLiveAgeMs(liveAvailability.live, liveAvailability.receivedAt, liveNowMs)
      : liveBlockedAgeMs;
  const livePrepareFreshness =
    liveAvailability.status === 'ready'
      ? getLiveLocationFreshnessLevel(
          livePrepareAge,
          liveAvailability.live.freshness ?? LIVE_NAVIGATION_CONFIG.freshness,
        )
      : 'stale';

  const prepareLiveBlockedText =
    liveAvailability.status !== 'blocked'
      ? ''
      : liveAvailability.reason === 'login_required'
        ? t('map.navigation.live.blocked.login')
        : liveAvailability.reason === 'binding_required'
          ? t('map.navigation.live.blocked.binding')
          : liveAvailability.reason === 'offline'
            ? t('map.navigation.live.offline')
            : liveAvailability.reason === 'stale'
              ? t('map.navigation.live.stale', {
                  age: formatLiveAge(liveBlockedAgeMs, t),
                })
              : liveAvailability.reason === 'no_record'
                ? t('map.navigation.live.noRecord')
                : liveAvailability.reason === 'unavailable'
                  ? t('map.navigation.live.unavailable')
                  : t('map.navigation.live.unknownError');
  const prepareNeedsLogin =
    liveAvailability.status === 'blocked' &&
    (liveAvailability.reason === 'login_required' ||
      liveAvailability.reason === 'binding_required');

  const livePausedBanner = (() => {
    if (!showLivePausedBanner) return null;
    if (liveBlockedAvailability) {
      const loginBlocked =
        liveBlockedAvailability.reason === 'login_required' ||
        liveBlockedAvailability.reason === 'binding_required';
      return {
        icon: loginBlocked ? 'login' : 'wifi_off',
        danger: liveBlockedAvailability.reason !== 'stale',
        text: loginBlocked
          ? t(
              liveBlockedAvailability.reason === 'login_required'
                ? 'map.navigation.live.blocked.login'
                : 'map.navigation.live.blocked.binding',
            )
          : `${t('map.navigation.live.unavailable')} · ${t('map.navigation.live.pausedHint')}`,
        showLogin: loginBlocked,
      };
    }
    if (liveHud?.status === 'offline') {
      return {
        icon: 'wifi_off',
        danger: true,
        text: `${t('map.navigation.live.offline')} · ${t('map.navigation.live.pausedHint')}`,
        showLogin: false,
      };
    }
    if (liveHud?.status === 'error' || liveHud?.status === 'unavailable') {
      return {
        icon: 'wifi_off',
        danger: true,
        text: `${t('map.navigation.live.unavailable')} · ${t('map.navigation.live.pausedHint')}`,
        showLogin: false,
      };
    }
    return {
      icon: 'schedule',
      danger: false,
      text: `${t('map.navigation.live.stale', {
        age: formatLiveAge(liveEffectiveAgeMs, t),
      })} · ${t('map.navigation.live.pausedHint')}`,
      showLogin: false,
    };
  })();

  const handleManualLiveReplan = useCallback(() => {
    const fix = liveFixRef.current;
    if (!fix || liveReplanningRef.current || phaseRef.current === 'arrived') return;
    const currentIndex = indexRef.current;
    const currentPlan = planRef.current;
    if (sourceRef.current !== 'live' || !currentPlan) return;
    const projection = projectLivePosition(currentIndex, fix, {
      mode: currentPlan.mode,
      previousDistance: liveDistanceRef.current,
    });
    const mode = pickLiveReplanMode(
      currentIndex,
      projection?.distance ?? liveDistanceRef.current,
      currentPlan.mode,
    );
    void requestLiveReplan({
      auto: false,
      fix,
      mode,
      planForReplan: currentPlan,
    }).then((replanned) => {
      if (sourceRef.current !== 'live' || phaseRef.current === 'arrived') return;
      if (!replanned) {
        publishToastRequested({
          dedupeKey: 'navigation-live-replan-failed',
          message: t('map.navigation.live.replanFailed'),
          tone: 'error',
        });
        return;
      }
      applyReplannedPlan(replanned.plan, replanned.index, fix);
    });
  }, [applyReplannedPlan, requestLiveReplan, t]);

  const navigationAskRoadLabels = useMemo(() => {
    const labels: string[] = [];
    const seen = new Set<string>();
    const add = (value: string | undefined) => {
      const label = value?.trim();
      if (!label || seen.has(label) || labels.length >= 6) return;
      seen.add(label);
      labels.push(label);
    };
    for (const leg of index.legs) add(leg.leg.initialRoadLabel);
    for (const entry of index.actions) add(entry.action.roadLabel);
    return labels;
  }, [index]);

  const navigationAskPassedSteps = index.actions.filter(
    (entry) => entry.globalDistance <= currentDistance + 0.01,
  ).length;
  const navigationAskStepIndex = Math.min(
    Math.max(0, navigationAskPassedSteps),
    Math.max(0, index.actions.length - 1),
  );
  const navigationAskLiveFix = source === 'live' ? liveFixRef.current : null;
  const navigationAskSimulatedPoint =
    source === 'simulation' ? getNavigationPointAtDistance(index, currentDistance) : null;
  const navigationAskSnapshot: NavigationAskSnapshot = {
    phase,
    simulated: source !== 'live',
    mode: plan.mode,
    optionId: plan.optionId,
    title: plan.title,
    summary: plan.summary,
    roadLabels: navigationAskRoadLabels,
    origin: { coordinate: plan.origin.coordinate, label: plan.origin.label },
    destination: { coordinate: plan.destination.coordinate, label: plan.destination.label },
    progress: {
      distance: currentDistance,
      totalDistance,
      remainingDistance,
      remainingMinutes,
      legIndex: navigationView.activeLegIndex,
      legCount: index.legs.length,
      stepIndex: navigationAskStepIndex,
      stepCount: index.actions.length,
    },
    ...(nextAction
      ? {
          nextAction: {
            label: nextAction.action.baseLabel ?? nextAction.action.label,
            roadLabel: nextAction.action.roadLabel,
            distance: nextDistance,
            ...(followingAction
              ? {
                  followingLabel: followingAction.action.baseLabel ?? followingAction.action.label,
                  followingDistance,
                }
              : {}),
          },
        }
      : {}),
    voiceMode,
    currentRoadLabel: navigationView.roadLabel,
    ...(source === 'live' && navigationAskLiveFix
      ? {
          position: {
            x: navigationAskLiveFix.x,
            z: navigationAskLiveFix.z,
            observedAt:
              navigationAskLiveFix.observedAt ??
              new Date(navigationAskLiveFix.receivedAt).toISOString(),
            ageSeconds: Math.max(0, Math.round(liveEffectiveAgeMs / 1000)),
            ...(liveHud?.presence ? { presence: liveHud.presence } : {}),
            stale: liveUnavailable,
            source: 'live' as const,
          },
        }
      : source === 'simulation' && navigationAskSimulatedPoint
        ? {
            position: {
              x: navigationAskSimulatedPoint.x,
              z: navigationAskSimulatedPoint.z,
              observedAt: new Date(liveNowMs).toISOString(),
              ageSeconds: 0,
              stale: false,
              source: 'simulated' as const,
            },
          }
        : {}),
    ...(source === 'live' && liveHud?.offRoute
      ? {
          offRoute: {
            distance: liveHud.offRouteDistance,
            suspectedWrongWay: liveHud.suspectedWrongWay,
          },
        }
      : {}),
    ...(askRouteEvent ? { routeEvent: askRouteEvent } : {}),
  };

  function buildCatchUpPromptNow(): NavigationVoicePrompt | undefined {
    const activeIndex = indexRef.current;
    if (!activeIndex) {
      return undefined;
    }
    const density = voiceDensityRef.current;
    if (sourceRef.current === 'live') {
      if (
        liveHudRef.current?.offRoute ||
        liveHudRef.current?.status !== 'ready' ||
        liveReplanningRef.current
      ) {
        return undefined;
      }
      const distance = liveDistanceRef.current;
      return buildNavigationCatchUpPrompt({
        density,
        distance,
        elapsedSeconds: getNavigationElapsedAtDistance(activeIndex, distance),
        index: activeIndex,
        speed: getLiveVoiceSpeedRate(activeIndex, distance, liveEvalRef.current?.speedKmh),
        t: tRef.current,
      });
    }
    const elapsed = readElapsedNow();
    const distance = getNavigationDistanceAtElapsed(activeIndex, elapsed);
    return buildNavigationCatchUpPrompt({
      density,
      distance,
      elapsedSeconds: elapsed,
      index: activeIndex,
      speed: getNavigationEffectiveSpeedRate(activeIndex, distance, speedRef.current),
      t: tRef.current,
    });
  }

  function speakCatchUpNavigationAfterAnswer() {
    if (!hadDeferredNavigationSpeechRef.current) {
      return;
    }
    hadDeferredNavigationSpeechRef.current = false;
    const deferred = deferredNavigationSpeechRef.current;
    deferredNavigationSpeechRef.current = null;
    if (!voiceEnabledRef.current || askVoiceMutedRef.current) {
      return;
    }
    // 以最新导航状态为准：优先按当前位置重新组织“下一动作”播报，取不到再回退到
    // 回答期间缓存的那条指令。
    const catchUp = buildCatchUpPromptNow();
    const text = catchUp?.text ?? deferred?.text;
    if (!text) {
      return;
    }
    startSpeech(text, {
      owner: 'nav',
      cue: catchUp ? catchUp.cue === 'near' : Boolean(deferred?.cue),
      urgent: true,
    });
  }

  function speakAnswerChunk(index: number) {
    const state = answerSpeechRef.current;
    if (!state) {
      return;
    }
    if (index >= state.chunks.length) {
      finishAnswerNarration();
      return;
    }
    state.index = index;
    const chunksRef = state.chunks;
    const started = startSpeech(state.chunks[index] ?? '', {
      owner: 'answer',
      ignoreAskMute: true,
      ignoreVoiceMode: true,
      urgent: true,
      onEnd: () => {
        const current = answerSpeechRef.current;
        if (!current || current.chunks !== chunksRef) {
          return;
        }
        speakAnswerChunk(current.index + 1);
      },
    });
    if (!started) {
      finishAnswerNarration();
    }
  }

  function finishAnswerNarration() {
    answerSpeechRef.current = null;
    speakCatchUpNavigationAfterAnswer();
  }

  function resumeAnswerAfterNear(resumeIndex: number, chunksRef: string[]) {
    const current = answerSpeechRef.current;
    if (!current || current.chunks !== chunksRef) {
      return;
    }
    speakAnswerChunk(Math.min(resumeIndex, current.chunks.length - 1));
  }

  function interruptAnswerForNear(nearText: string) {
    const state = answerSpeechRef.current;
    if (!state) {
      return;
    }
    const resumeIndex = state.index;
    const chunksRef = state.chunks;
    cancelCurrentSpeech();
    const started = startSpeech(nearText, {
      owner: 'near',
      cue: true,
      urgent: true,
      ignoreAskMute: true,
      ignoreVoiceMode: false,
      onEnd: () => resumeAnswerAfterNear(resumeIndex, chunksRef),
    });
    if (!started) {
      resumeAnswerAfterNear(resumeIndex, chunksRef);
    }
  }

  function startAnswerNarration(text: string) {
    if (!speechSupportedRef.current && !(llmTtsEnabledRef.current && llmTtsRuntimeRef.current)) {
      return;
    }
    // 回答开始时若正在播报导航/近提醒，先记下；回答结束后按最新导航状态补播一次。
    const currentOwner = speechOwnerRef.current;
    if (
      voiceEnabledRef.current &&
      (currentOwner === 'nav' || currentOwner === 'near') &&
      activeNavSpeechTextRef.current
    ) {
      deferredNavigationSpeechRef.current = {
        text: activeNavSpeechTextRef.current,
        cue: currentOwner === 'near',
      };
      hadDeferredNavigationSpeechRef.current = true;
    } else if (voiceEnabledRef.current && pendingSpeechRef.current) {
      deferredNavigationSpeechRef.current = {
        text: pendingSpeechRef.current.text,
        cue: pendingSpeechRef.current.cue,
      };
      hadDeferredNavigationSpeechRef.current = true;
    }
    cancelCurrentSpeech();
    const chunks = splitNavigationAskAnswerSentences(text);
    if (chunks.length === 0) {
      return;
    }
    answerSpeechRef.current = { chunks, index: 0 };
    speakAnswerChunk(0);
  }

  function stopAnswerNarration(catchUp: boolean) {
    if (!answerSpeechRef.current) {
      return;
    }
    cancelCurrentSpeech();
    answerSpeechRef.current = null;
    if (catchUp) {
      speakCatchUpNavigationAfterAnswer();
      return;
    }
    deferredNavigationSpeechRef.current = null;
    hadDeferredNavigationSpeechRef.current = false;
  }

  function handleAnswerPromptDuringAnswer(prompt: NavigationVoicePrompt, near: boolean) {
    const policy = decideNavigationAskPromptDuringAnswer({
      answerNarrationActive: Boolean(answerSpeechRef.current),
      near,
    });
    if (policy === 'speak') {
      return;
    }
    if (!voiceEnabledRef.current) {
      return;
    }
    if (policy === 'interrupt') {
      interruptAnswerForNear(prompt.text);
      return;
    }
    deferredNavigationSpeechRef.current = { text: prompt.text, cue: false };
    hadDeferredNavigationSpeechRef.current = true;
  }

  function speakReminder(): boolean {
    return startSpeech(tRef.current('navigationAsk.reminder.spoken'), {
      owner: 'reminder',
      ignoreAskMute: true,
      ignoreVoiceMode: true,
      urgent: false,
    });
  }

  answerNarrationActionsRef.current = {
    start: startAnswerNarration,
    stop: stopAnswerNarration,
    handlePrompt: (prompt, options) => handleAnswerPromptDuringAnswer(prompt, options.near),
  };
  reminderSpeakRef.current = speakReminder;

  const handleAskRecordingChange = useCallback(
    (recording: boolean) => {
      askVoiceMutedRef.current = recording;
      if (recording) {
        cancelSpeech();
        pendingSpeechRef.current = null;
        return;
      }
      if (phaseRef.current !== 'running') return;
      const activeIndex = indexRef.current;
      if (sourceRef.current === 'live') {
        if (
          liveHudRef.current?.offRoute ||
          liveHudRef.current?.status !== 'ready' ||
          liveReplanningRef.current
        ) {
          return;
        }
        const distance = liveDistanceRef.current;
        const elapsed = getNavigationElapsedAtDistance(activeIndex, distance);
        voiceStateRef.current = createNavigationVoiceState(
          activeIndex,
          distance,
          elapsed,
          getLiveVoiceSpeedRate(activeIndex, distance, liveEvalRef.current?.speedKmh),
        );
      } else {
        const elapsed = readElapsedNow();
        const distance = getNavigationDistanceAtElapsed(activeIndex, elapsed);
        voiceStateRef.current = createNavigationVoiceState(
          activeIndex,
          distance,
          elapsed,
          getNavigationEffectiveSpeedRate(activeIndex, distance, speedRef.current),
        );
      }
      voiceSkipUntilRef.current = performance.now() + 800;
    },
    [cancelSpeech, readElapsedNow],
  );

  const handleAskAnswer = useCallback((event: NavigationAskAnswerEvent) => {
    answerNarrationActionsRef.current.start(event.text);
  }, []);

  const navigationAsk = useNavigationAsk({
    snapshot: navigationAskSnapshot,
    onRecordingChange: handleAskRecordingChange,
    onInteractionStart: primeNavigationAudio,
    onAnswer: handleAskAnswer,
    interactionsDisabled: stepsOpen || moreOpen,
  });
  navigationAskRef.current = navigationAsk;
  // 录音期间不再自动跟随位置，避免地图看起来仍在响应拖动/自动移动；松手后恢复跟随。
  askCameraFrozenRef.current = navigationAsk.recording;

  useEffect(() => {
    if (!askRouteEvent) return undefined;
    // 重算成功后关闭旧回答/中止在途请求；12s 后清掉事件标记，避免一直作为“刚重算”上下文。
    navigationAsk.cancel();
    const timer = window.setTimeout(() => setAskRouteEvent(undefined), 12_000);
    return () => window.clearTimeout(timer);
    // 只在 routeEvent 变化时触发；navigationAsk 的 cancel 不是稳定引用，故意不放入依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askRouteEvent]);

  // 状态提示音：开始录音（进入聆听）、结束/转写、回答就绪、错误、手势提醒。
  useEffect(() => {
    const previous = previousAskStatusRef.current;
    previousAskStatusRef.current = navigationAsk.status;
    const cue = resolveNavigationAskCueKind(previous, navigationAsk.status);
    if (cue) {
      playAskCue(cue);
    }
  }, [navigationAsk.status, playAskCue]);

  // 回答被关闭 / 自动消失 / 被新一轮询问替换时，停止回答播报，并在合适时机按最新情况补播导航。
  useEffect(() => {
    if (!answerSpeechRef.current) {
      return;
    }
    if (navigationAsk.status === 'answer') {
      return;
    }
    const catchUp =
      navigationAsk.status === 'idle' ||
      navigationAsk.status === 'hint' ||
      navigationAsk.status === 'error';
    answerNarrationActionsRef.current.stop(catchUp);
  }, [navigationAsk.status, navigationAsk.overlayVisible]);

  // 手势提醒：
  // - 准备页/到达页不提示，只在运行/暂停态计时与触发；
  // - 从真正开始导航（running/paused）起约 20s 后提醒一次；
  // - 每次导航只提醒一次（本会话提醒过后不再重复）；用户操作过问一问也不再提醒；
  // - 「更多 → 问一问手势提醒」关闭、全局 enabled/allPages 关闭时取消。
  useEffect(() => {
    if (!preferencesLoaded) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      const ask = navigationAskRef.current;
      if (!ask || !ask.available || ask.used || !askReminderEnabledRef.current) {
        askReminderBaselineRef.current = 0;
        return;
      }
      if (askReminderShownRef.current) {
        return;
      }
      if (phaseRef.current !== 'running' && phaseRef.current !== 'paused') {
        // 准备页与到达页不计时、不提示；开始导航后重新计 20s。
        askReminderBaselineRef.current = 0;
        return;
      }
      if (askReminderBaselineRef.current === 0) {
        askReminderBaselineRef.current = Date.now();
        return;
      }
      if (ask.overlayVisible || stepsOpenRef.current || moreOpenRef.current) {
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      if (
        askVoiceMutedRef.current ||
        speakingRef.current ||
        pendingSpeechRef.current ||
        answerSpeechRef.current
      ) {
        return;
      }
      if (Date.now() - askReminderBaselineRef.current < navigationAskReminderFirstDelayMs) {
        return;
      }
      askReminderShownRef.current = true;
      ask.showReminder();
      reminderSpeakRef.current?.();
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [preferencesLoaded]);

  return (
    <main
      className="map-navigation-stage"
      data-phase={phase}
      data-source={source}
      data-view-mode={viewMode}
      data-mode={activeMode}
    >
      <h1 className="sr-only">{t('map.navigation.title')}</h1>
      <div className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement}
      </div>

      <div className="map-navigation-map">
        <LazyMap3DView
          areaColorByCategory={markerData.areaColorByCategory}
          browseMode={satelliteActive ? 'satellite' : 'road-network'}
          cameraDistanceBounds={navigationCameraDistanceBounds}
          courtyardAreaIds={markerData.courtyardAreaIds}
          currentLocation={null}
          externalControls
          flatView={phase === 'prepare' || viewMode !== '3d-route'}
          focusedMarkerId={null}
          initialCenterX={plan.origin.coordinate[0]}
          initialCenterZ={plan.origin.coordinate[1]}
          initialHeading={0}
          initialPitch={58}
          initialZoom={-0.7}
          markerIconBaseUrl={data.iconBaseUrl}
          markers={markerData.markers}
          onClose={() => undefined}
          onControllerReady={(controller) => {
            controllerRef.current = controller;
            setControllerReady(Boolean(controller));
          }}
          onSelectMarker={() => undefined}
          onUserCameraInteraction={handleUserCameraInteraction}
          routePlan={routeOverlay}
          routePlanLabelMode={phase === 'prepare' ? 'focus' : 'navigation'}
          routePlanVerticalSafeCenter
          safeInset={navigationSafeInset}
          showLinearFeatures
          showMarkers
          showPlayers={false}
          tileTemplate={satelliteActive ? (activeTileProvider?.tileTemplate ?? '') : ''}
          tileZoomRange={satelliteActive ? activeTileProvider?.zoomRange : undefined}
          viewControlsLocked={phase === 'prepare' || viewMode !== '3d-route'}
        />
      </div>

      {recenterVisible ? (
        <Button
          className="map-navigation-recenter"
          variant="secondary"
          icon="my_location"
          onClick={handleRecenter}
        >
          {t('map.navigation.recenter')}
        </Button>
      ) : null}

      {phase === 'prepare' ? (
        <section
          ref={preparePanelRef}
          className="map-navigation-prepare-panel"
          aria-labelledby="map-navigation-prepare-title"
        >
          <div className="map-navigation-prepare-heading">
            <span className="map-navigation-prepare-kicker">
              <span className="material-symbols-outlined" aria-hidden="true">
                {modeIcon}
              </span>
              {t('map.navigation.prepare.title')}
            </span>
            <h2 id="map-navigation-prepare-title">{plan.title}</h2>
          </div>
          <p className="map-navigation-prepare-endpoints">
            <span className="map-navigation-endpoint-dot is-origin" aria-hidden="true" />
            <span>{plan.origin.label}</span>
            <span className="material-symbols-outlined" aria-hidden="true">
              arrow_forward
            </span>
            <span className="map-navigation-endpoint-dot is-destination" aria-hidden="true" />
            <span>{plan.destination.label}</span>
          </p>
          <p className="map-navigation-prepare-total">
            {t('map.navigation.prepare.total', {
              distance: formattedTotalDistance,
              minutes: totalMinutes,
            })}
          </p>
          {liveAvailability.status === 'checking' ? (
            <p className="map-navigation-prepare-live">
              <span className="map-navigation-prepare-live-dot" aria-hidden="true" />
              {t('map.navigation.live.checking')}
            </p>
          ) : liveAvailability.status === 'ready' ? (
            <p
              className={`map-navigation-prepare-live${livePrepareFreshness === 'warn' ? ' is-warning' : ''}`}
            >
              <span className="map-navigation-prepare-live-dot" aria-hidden="true" />
              {t('map.navigation.live.ready', {
                name: liveAvailability.live.playerName ?? plan.origin.label,
                age: formatLiveAge(livePrepareAge, t),
              })}
            </p>
          ) : (
            <p className="map-navigation-prepare-live is-blocked">
              <span className="map-navigation-prepare-live-dot" aria-hidden="true" />
              <span>{prepareLiveBlockedText}</span>
              {prepareNeedsLogin ? (
                <a className="map-navigation-prepare-live-link" href={appPath('/account')}>
                  {t('map.navigation.live.loginAction')}
                </a>
              ) : (
                <button
                  type="button"
                  className="map-navigation-live-banner-action"
                  onClick={() => setLiveRetryToken((value) => value + 1)}
                >
                  {t('map.navigation.live.retry')}
                </button>
              )}
            </p>
          )}
          <p className="map-navigation-prepare-note">{t('map.navigation.prepare.note')}</p>
          <div className="map-navigation-prepare-actions">
            <IconButton
              className="map-navigation-prepare-icon-button"
              icon="arrow_back"
              label={t('map.navigation.exit')}
              onClick={handleExit}
            />
            <Button
              variant={livePreparePrimary ? 'secondary' : 'primary'}
              icon="play_arrow"
              onClick={startSimulation}
            >
              {t('map.navigation.startSimulation')}
            </Button>
            <Button
              variant={livePreparePrimary ? 'primary' : 'secondary'}
              icon="my_location"
              loading={liveStartBusy}
              disabled={liveAvailability.status !== 'ready' || liveStartBusy}
              onClick={() => void startLiveNavigation()}
            >
              {t('map.navigation.startLive')}
            </Button>
            <IconButton
              className="map-navigation-prepare-icon-button"
              icon="more_horiz"
              label={t('map.navigation.more')}
              onClick={handleOpenMore}
            />
          </div>
        </section>
      ) : null}

      {showActiveHud && nextAction ? (
        <div className="map-navigation-guidance">
          <button
            type="button"
            className="map-navigation-instruction"
            aria-label={`${t('map.navigation.tapForSteps')}: ${nextAction.action.label}`}
            title={t('map.navigation.tapForSteps')}
            onClick={handleOpenSteps}
          >
            <span
              className="map-navigation-instruction-icon material-symbols-outlined"
              aria-hidden="true"
            >
              {nextAction.action.icon}
            </span>
            <span className="map-navigation-instruction-copy">
              <span className="map-navigation-instruction-primary">
                <span className="map-navigation-instruction-distance">
                  {t('map.route.distance.blocks', { count: nextDistance })}
                </span>
                <span className="map-navigation-instruction-label">{primaryActionLabel}</span>
              </span>
              {followingAction ? (
                <span className="map-navigation-instruction-next">
                  <span>{t('map.navigation.nextMove.prefix')}</span>
                  <span className="map-navigation-instruction-next-distance">
                    {t('map.route.distance.blocks', { count: followingDistance })}
                  </span>
                  <span
                    className="material-symbols-outlined map-navigation-instruction-next-icon"
                    aria-hidden="true"
                  >
                    {followingAction.action.icon}
                  </span>
                  <span>{followingActionLabel}</span>
                </span>
              ) : null}
            </span>
            <span
              className="material-symbols-outlined map-navigation-instruction-more"
              aria-hidden="true"
            >
              format_list_bulleted
            </span>
          </button>
          {livePausedBanner ? (
            <div
              className={`map-navigation-live-banner${livePausedBanner.danger ? ' is-danger' : ''}`}
              role="status"
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                {livePausedBanner.icon}
              </span>
              <span className="map-navigation-live-banner-text">{livePausedBanner.text}</span>
              {livePausedBanner.showLogin ? (
                <div className="map-navigation-live-banner-actions">
                  <a
                    className="map-navigation-live-banner-action is-primary"
                    href={appPath('/account')}
                  >
                    {t('map.navigation.live.loginAction')}
                  </a>
                </div>
              ) : null}
            </div>
          ) : null}
          {showOffRouteBanner ? (
            <div className="map-navigation-live-banner" role="status">
              <span className="material-symbols-outlined" aria-hidden="true">
                alt_route
              </span>
              <span className="map-navigation-live-banner-text">
                {liveReplanStatus === 'replanning'
                  ? t('map.navigation.live.replanning')
                  : liveReplanStatus === 'failed'
                    ? t('map.navigation.live.replanFailed')
                    : t('map.navigation.live.offRoute', {
                        distance: Math.round(liveHud?.offRouteDistance ?? 0),
                      })}
              </span>
              <div className="map-navigation-live-banner-actions">
                <button
                  type="button"
                  className="map-navigation-live-banner-action is-primary"
                  disabled={liveReplanStatus === 'replanning'}
                  onClick={handleManualLiveReplan}
                >
                  {t('map.navigation.live.replan')}
                </button>
              </div>
            </div>
          ) : null}
          <div
            className="map-navigation-overview"
            role="group"
            aria-label={t('map.navigation.overview')}
          >
            {source === 'live' ? (
              <span
                className={`map-navigation-live-chip${
                  liveChipTone === 'danger'
                    ? ' is-danger'
                    : liveChipTone === 'warning'
                      ? ' is-warning'
                      : ''
                }`}
              >
                <span className="map-navigation-live-chip-dot" aria-hidden="true" />
                {t('map.navigation.live.badge')}
                {liveHud ? ` · ${formatLiveAge(liveEffectiveAgeMs, t)}` : ''}
              </span>
            ) : null}
            <span className="map-navigation-mode-chip">
              <span className="material-symbols-outlined" aria-hidden="true">
                {modeIcon}
              </span>
              {modeLabel}
            </span>
            <span className="map-navigation-remaining">
              <span>{t('map.navigation.remaining.label')}</span>
              <strong>
                {t('map.route.distance.blocks', { count: Math.round(remainingDistance) })}
              </strong>
              <span>{t('map.navigation.remainingTime', { minutes: remainingMinutes })}</span>
            </span>
          </div>
          {source === 'simulation' ? (
            <div
              className="map-navigation-speed-estimate"
              role="img"
              aria-label={t('map.navigation.speedEstimate', { speed: estimatedSpeed })}
            >
              <span className="map-navigation-speed-value">{estimatedSpeed}</span>
              <span className="map-navigation-speed-unit">km/h</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {showActiveHud ? (
        <NavigationProgressRail
          label={t('map.navigation.progress')}
          max={totalDistance}
          value={currentDistance}
          ticks={index.actions.map((entry) => entry.globalDistance)}
          readOnly={source === 'live'}
          onSeekStart={handleSeekStart}
          onChange={seekToDistance}
        />
      ) : null}

      {showActiveHud ? (
        <button
          type="button"
          className="map-navigation-compass-button"
          aria-label={t('map.navigation.view.switch')}
          title={t('map.navigation.view.switch')}
          onClick={handleCompassClick}
        >
          <span className="map-3d-compass-stage" aria-hidden="true">
            <span
              className="map-3d-compass-3d"
              style={
                {
                  '--map-3d-compass-rotation': `${navigationOrientation.heading}deg`,
                  '--map-3d-compass-tilt': `${90 - navigationOrientation.pitch}deg`,
                } as CSSProperties
              }
            >
              <span className="map-3d-compass-ring">
                <span className="map-3d-compass">
                  <span className="material-symbols-outlined">navigation</span>
                </span>
              </span>
            </span>
          </span>
        </button>
      ) : null}

      {phase === 'arrived' ? (
        <section
          className="map-navigation-arrival-panel"
          aria-labelledby="map-navigation-arrived-title"
        >
          <span
            className="material-symbols-outlined map-navigation-arrival-icon"
            aria-hidden="true"
          >
            flag
          </span>
          <div className="map-navigation-arrival-copy">
            <h2 id="map-navigation-arrived-title">
              {t(source === 'live' ? 'map.navigation.arrivedLive' : 'map.navigation.arrived')}
            </h2>
            <p>
              {t('map.navigation.arrivedDetail', {
                distance: formattedTotalDistance,
                minutes: totalMinutes,
              })}
            </p>
          </div>
          <div className="map-navigation-arrival-actions">
            {source === 'simulation' ? (
              <Button variant="primary" icon="replay" onClick={startSimulation}>
                {t('map.navigation.replay')}
              </Button>
            ) : null}
            <Button
              variant={source === 'simulation' ? 'secondary' : 'primary'}
              icon="map"
              onClick={handleExit}
            >
              {t('map.navigation.backToRoute')}
            </Button>
          </div>
        </section>
      ) : null}

      {showBottomBar ? (
        <section className="map-navigation-bottom-bar" aria-label={t('map.navigation.controls')}>
          <div className="map-navigation-bottom-group is-start">
            <IconButton icon="arrow_back" label={t('map.navigation.exit')} onClick={handleExit} />
          </div>
          {!onOffRoad && navigationView.roadLabel ? (
            <div
              className="map-navigation-road-chip"
              role="status"
              aria-label={`${t('map.navigation.currentRoad')}: ${navigationView.roadLabel}`}
            >
              <span className="map-navigation-road-chip-label">{navigationView.roadLabel}</span>
            </div>
          ) : null}
          <div className="map-navigation-bottom-group is-end">
            {showActiveHud ? (
              <IconButton
                className="map-navigation-play-toggle"
                icon={phase === 'running' ? 'pause' : 'play_arrow'}
                label={t(phase === 'running' ? 'map.navigation.pause' : 'map.navigation.play')}
                onClick={handlePlayToggle}
              />
            ) : null}
            <IconButton
              icon="more_horiz"
              label={t('map.navigation.more')}
              onClick={handleOpenMore}
            />
          </div>
        </section>
      ) : null}

      <NavigationAskOverlay ask={navigationAsk} />

      <NavigationStepsModal
        open={stepsOpen}
        index={index}
        currentActionKey={nextActionKey}
        onClose={() => setStepsOpen(false)}
      />
      <NavigationMoreModal
        open={moreOpen}
        askReminderAvailable={navigationAsk.available}
        askReminderEnabled={askReminderEnabled}
        onAskReminderChange={setAskReminderEnabled}
        llmTtsAvailable={llmTtsAvailable}
        llmTtsEnabled={llmTtsEnabled}
        onLlmTtsChange={handleLlmTtsChange}
        liveMode={source === 'live'}
        autoReplan={autoReplan}
        satelliteEnabled={satelliteEnabled}
        speed={speed}
        viewAppliesAfterStart={phase === 'prepare'}
        viewMode={viewMode}
        voiceGender={voiceGender}
        voiceLanguage={llmTtsLanguageLocked ? 'auto' : effectiveVoiceLanguage}
        voiceLanguageLocked={llmTtsLanguageLocked}
        voiceMode={voiceMode}
        onAutoReplanChange={setAutoReplan}
        onSatelliteChange={handleSatelliteChange}
        onVoiceLanguageChange={handleVoiceLanguageChange}
        onSpeedChange={changeSpeed}
        onViewModeChange={handleViewModeChange}
        onVoiceGenderChange={handleVoiceGenderChange}
        onVoiceModeChange={handleVoiceModeChange}
        onBackToPlan={handleBackToPlan}
        onClose={() => setMoreOpen(false)}
      />
    </main>
  );
}

async function fetchNavigationData(
  intent: MapNavigationRouteIntent,
  locale: LocaleCode,
  signal: AbortSignal,
): Promise<NavigationReadyData> {
  const params = buildMapNavigationSearchParams(intent);
  params.set('locale', locale);
  const [planResponse, markersResponse, categoriesResponse] = await Promise.all([
    fetch(appPath(`/api/map/navigation-plan?${params.toString()}`), {
      cache: 'no-store',
      signal,
      headers: { Accept: 'application/json' },
    }),
    fetch(appPath('/api/map/markers'), {
      signal,
      headers: { Accept: 'application/json' },
    }),
    fetch(appPath('/api/map/poi-categories'), {
      signal,
      headers: { Accept: 'application/json' },
    }).catch(() => null),
  ]);

  if (!planResponse.ok) {
    throw new MapNavigationLoadError(await readResponseErrorCode(planResponse));
  }
  if (!markersResponse.ok) {
    throw new MapNavigationLoadError('loadFailed');
  }

  const planPayload = (await planResponse.json()) as { plan?: MapNavigationPlanResult };
  const markersPayload = (await markersResponse.json()) as {
    iconBaseUrl?: string;
    snapshot?: MapMarkerSnapshot;
  };
  const plan = planPayload.plan;
  if (!plan || !Array.isArray(plan.navigation?.legs) || plan.navigation.legs.length === 0) {
    throw new MapNavigationLoadError('loadFailed');
  }
  if (!markersPayload.snapshot || !Array.isArray(markersPayload.snapshot.markers)) {
    throw new MapNavigationLoadError('loadFailed');
  }

  let categories: PoiCategory[] = [];
  if (categoriesResponse?.ok) {
    try {
      const payload = (await categoriesResponse.json()) as ApiListResponse<PoiCategory>;
      categories = Array.isArray(payload.items) ? payload.items : [];
    } catch {
      categories = [];
    }
  }

  return {
    categories,
    iconBaseUrl: markersPayload.iconBaseUrl,
    markers: markersPayload.snapshot.markers,
    plan,
  };
}

async function readResponseErrorCode(response: Response): Promise<LoadErrorCode> {
  let code: string | undefined;
  try {
    const payload = (await response.json()) as { errorCode?: string };
    code = payload.errorCode;
  } catch {
    code = undefined;
  }
  switch (code) {
    case 'invalid_route_intent':
      return 'invalidIntent';
    case 'not_found':
      return 'notFound';
    case 'not_navigable':
      return 'notNavigable';
    case 'unavailable':
      return 'unavailable';
    default:
      return 'loadFailed';
  }
}

function supportsWebglRendering(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      canvas.getContext('webgl2') ||
      canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl'),
    );
  } catch {
    return false;
  }
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function prepareNavigationMarkers(
  data: NavigationReadyData,
  plan: MapNavigationPlanResult,
  locale: LocaleCode,
): {
  areaColorByCategory: ReadonlyMap<string, string>;
  courtyardAreaIds: ReadonlySet<string>;
  forceLabelMarkerIds: string[];
  markers: MapMarker[];
} {
  const markers: MapMarker[] = data.markers
    .filter(
      (marker) =>
        marker.categoryId !== 'transit-line' &&
        marker.categoryId !== 'player' &&
        !marker.playerLocation &&
        marker.transitOperationStatus !== 'closed',
    )
    .map((marker) => ({
      ...marker,
      label: resolveLocalizedLabel(marker.label, marker.localizedLabels, locale),
    }));

  const forceLabelMarkerIds: string[] = [];
  const addEndpointMarker = (
    kind: 'origin' | 'destination',
    endpoint: { coordinate: [number, number]; label: string },
  ) => {
    const [x, z] = endpoint.coordinate;
    const existing = markers.find(
      (marker) =>
        marker.geometry.type === 'Point' &&
        Math.hypot(marker.geometry.coordinates[0] - x, marker.geometry.coordinates[1] - z) < 2,
    );
    if (existing) {
      forceLabelMarkerIds.push(existing.id);
      return;
    }
    const id = `navigation-endpoint-${kind}`;
    markers.push({
      categoryId: 'route-endpoint',
      geometry: { coordinates: [x, z], type: 'Point' },
      id,
      label: endpoint.label,
    });
    forceLabelMarkerIds.push(id);
  };
  addEndpointMarker('origin', plan.origin);
  addEndpointMarker('destination', plan.destination);

  const areaColorByCategory = new Map<string, string>();
  for (const category of data.categories) {
    if (category.color) {
      areaColorByCategory.set(category.id, category.color);
    }
  }

  return {
    areaColorByCategory,
    courtyardAreaIds: buildCourtyardAreaIndex(markers),
    forceLabelMarkerIds,
    markers,
  };
}

function buildNavigationRoadLabels(
  index: NavigationIndex,
): NonNullable<Map3DRoutePlanOverlay['roadLabels']> {
  const labels: NonNullable<Map3DRoutePlanOverlay['roadLabels']> = [];
  for (const leg of index.legs) {
    const actions = index.actions.filter((entry) => entry.legIndex === leg.legIndex);
    const pieces: Array<{ endDistance: number; label: string; startDistance: number }> = [];
    if (leg.leg.initialRoadLabel) {
      pieces.push({
        endDistance: actions[0]?.globalDistance ?? leg.endDistance,
        label: leg.leg.initialRoadLabel,
        startDistance: leg.startDistance,
      });
    }
    actions.forEach((entry, actionIndex) => {
      if (!entry.action.roadLabel) return;
      pieces.push({
        endDistance: actions[actionIndex + 1]?.globalDistance ?? leg.endDistance,
        label: entry.action.roadLabel,
        startDistance: entry.globalDistance,
      });
    });
    // 连续同路名先合并成一个路段，避免同一段路被动作拆成多个路名标签。
    const runs: Array<{ endDistance: number; label: string; startDistance: number }> = [];
    for (const piece of pieces) {
      if (piece.endDistance - piece.startDistance < 25) continue;
      const previous = runs[runs.length - 1];
      if (
        previous &&
        previous.label === piece.label &&
        Math.abs(previous.endDistance - piece.startDistance) <= 1
      ) {
        previous.endDistance = piece.endDistance;
      } else {
        runs.push({ ...piece });
      }
    }
    runs.forEach((run, runIndex) => {
      const sampleCount = Math.min(
        6,
        Math.max(2, Math.ceil((run.endDistance - run.startDistance) / 120)),
      );
      const coordinates: Array<[number, number]> = [];
      for (let sample = 0; sample < sampleCount; sample += 1) {
        const distance =
          run.startDistance + ((run.endDistance - run.startDistance) * sample) / (sampleCount - 1);
        const point = getNavigationPointAtDistance(index, distance);
        const previous = coordinates[coordinates.length - 1];
        if (!previous || Math.hypot(point.x - previous[0], point.z - previous[1]) > 1) {
          coordinates.push([point.x, point.z]);
        }
      }
      if (coordinates.length >= 2) {
        labels.push({
          coordinates,
          label: run.label,
          segmentId: `nav-road:${leg.legIndex}:${runIndex}`,
        });
      }
    });
  }
  return labels;
}

/** 把一段导航轨迹按“沿路/不沿路”拆成实线与虚线子段。 */
function buildNavigationLegRouteSegments(
  leg: RouteNavigationLeg,
  color: string,
): Array<{
  coordinates: Array<[number, number]>;
  color: string;
  kind: RouteNavigationLeg['mode'];
  dashed: boolean;
}> {
  const points = leg.points;
  if (points.length < 2) return [];
  const coordinates = points.map((point) => [point.x, point.z] as [number, number]);
  const ranges = [...(leg.offRoadRanges ?? [])]
    .map((range) => ({
      startDistance: Math.max(0, Math.min(leg.distance, range.startDistance)),
      endDistance: Math.max(0, Math.min(leg.distance, range.endDistance)),
    }))
    .filter((range) => range.endDistance - range.startDistance > 0.01)
    .sort((left, right) => left.startDistance - right.startDistance);
  if (ranges.length === 0) {
    return [{ color, coordinates, dashed: false, kind: leg.mode }];
  }
  const cumulative = [0];
  for (let index = 1; index < coordinates.length; index += 1) {
    const previous = coordinates[index - 1]!;
    const current = coordinates[index]!;
    cumulative.push(
      (cumulative[index - 1] ?? 0) + Math.hypot(current[0] - previous[0], current[1] - previous[1]),
    );
  }
  const total = cumulative[cumulative.length - 1] ?? 0;
  if (total <= 0) return [];
  const pointAt = (distance: number): [number, number] => {
    const clamped = Math.max(0, Math.min(total, distance));
    for (let index = 1; index < coordinates.length; index += 1) {
      const end = cumulative[index] ?? 0;
      if (clamped > end + 0.0001) continue;
      const start = cumulative[index - 1] ?? 0;
      const from = coordinates[index - 1]!;
      const to = coordinates[index]!;
      const ratio = end > start ? (clamped - start) / (end - start) : 0;
      return [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio];
    }
    return coordinates[coordinates.length - 1]!;
  };
  const slice = (startDistance: number, endDistance: number): Array<[number, number]> => {
    const start = pointAt(startDistance);
    const end = pointAt(endDistance);
    const middle = coordinates.filter((_, index) => {
      const distance = cumulative[index] ?? 0;
      return distance > startDistance + 0.05 && distance < endDistance - 0.05;
    });
    return [start, ...middle, end];
  };
  const segments: Array<{
    coordinates: Array<[number, number]>;
    color: string;
    kind: RouteNavigationLeg['mode'];
    dashed: boolean;
  }> = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.startDistance > cursor + 0.01) {
      segments.push({
        color,
        coordinates: slice(cursor, range.startDistance),
        dashed: false,
        kind: leg.mode,
      });
    }
    if (range.endDistance > range.startDistance + 0.01) {
      segments.push({
        color,
        coordinates: slice(range.startDistance, range.endDistance),
        dashed: true,
        kind: leg.mode,
      });
    }
    cursor = Math.max(cursor, range.endDistance);
  }
  if (cursor < total - 0.01) {
    segments.push({ color, coordinates: slice(cursor, total), dashed: false, kind: leg.mode });
  }
  return segments;
}
