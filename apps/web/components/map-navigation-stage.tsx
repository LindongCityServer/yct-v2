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

  return <NavigationSimulationStage data={loadState.data} />;
}

function NavigationSimulationStage({ data }: { data: NavigationReadyData }) {
  const router = useRouter();
  const { t, locale } = useI18n();
  const plan = data.plan;
  const index = useMemo(() => buildNavigationIndex(plan.navigation), [plan]);
  const totalDistance = index.totalDistance;
  const totalDurationSeconds = index.totalElapsedSeconds;
  // 与 /map 方案卡的整数分钟保持一致；开始播报和剩余时间都使用这一全程用时。
  const totalMinutes = Math.max(1, Math.round(plan.estimatedMinutes));

  const [phase, setPhase] = useState<NavigationPhase>('prepare');
  const phaseRef = useRef<NavigationPhase>('prepare');
  phaseRef.current = phase;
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

  const [voiceMode, setVoiceMode] = useState<NavigationVoiceMode>('standard');
  const [voiceGender, setVoiceGender] = useState<NavigationVoiceGender>('auto');
  const [voiceLanguage, setVoiceLanguage] = useState<NavigationVoiceLanguage>('auto');
  const effectiveVoiceLanguage = normalizeNavigationVoiceLanguage(locale, voiceLanguage);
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

  const [compactViewport, setCompactViewport] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 720,
  );
  const preparePanelRef = useRef<HTMLElement | null>(null);
  const [preparePanelInsetBottom, setPreparePanelInsetBottom] = useState<number | null>(null);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);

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

  const returnIntent = useMemo<MapNavigationRouteIntent>(
    () => ({
      destination: plan.destination.coordinate,
      destinationId: plan.destination.id,
      destinationLabel: plan.destination.label,
      mode: plan.mode,
      optionId: plan.optionId,
      origin: plan.origin.coordinate,
      originId: plan.origin.id,
      originLabel: plan.origin.label,
    }),
    [plan],
  );
  const routeReturnPath = appPath(buildMapRoutePlanPath(returnIntent));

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

  const cancelSpeech = useCallback(() => {
    pendingSpeechRef.current = null;
    clearSpeechStartTimer();
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      speakingRef.current = false;
      currentUtteranceRef.current = null;
      return;
    }
    try {
      window.speechSynthesis.cancel();
    } catch {
      // 某些内嵌浏览器会在没有语音队列时抛错，忽略即可。
    }
    speakingRef.current = false;
    currentUtteranceRef.current = null;
  }, [clearSpeechStartTimer]);

  const speakText = useCallback(
    (text: string, options: { cue?: boolean; urgent?: boolean } = {}) => {
      if (!voiceEnabledRef.current || !speechSupportedRef.current) return;
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      if (!text.trim()) return;
      if (speakingRef.current && !options.urgent) return;
      const synth = window.speechSynthesis;
      clearSpeechStartTimer();
      if (options.urgent) {
        try {
          synth.cancel();
        } catch {
          // 忽略取消失败；后面的 speak 仍会尝试。
        }
        speakingRef.current = false;
        currentUtteranceRef.current = null;
      }
      try {
        // 部分浏览器在页面加载后异步补齐语音列表；真正开口前再取一次，确保选到自然语音。
        const currentVoices = synth.getVoices();
        if (currentVoices.length > 0) voicesRef.current = currentVoices;
        // 仅改变语音文本：英语展开缩略词；粤语换成香港口语说法；展示文本保持原样。
        const spokenText = isEnglishNavigationVoice(localeRef.current, voiceLanguageRef.current)
          ? expandEnglishAbbreviationsForSpeech(text)
          : isCantoneseNavigationVoice(localeRef.current, voiceLanguageRef.current)
            ? localizeCantoneseSpeech(text)
            : text;
        const utterance = new SpeechSynthesisUtterance(spokenText);
        // Edge 默认本地 Huihui 音色较生硬：在线优先自然语音，离线时退回本地语音。
        const voice = selectNavigationVoice(voicesRef.current, localeRef.current, {
          offline: isOffline(),
          gender: voiceGenderRef.current,
          language: voiceLanguageRef.current,
        });
        if (voice) {
          utterance.voice = voice;
        }
        utterance.lang = navigationVoiceSpeechLanguage(localeRef.current, voiceLanguageRef.current);
        utterance.rate = 1;
        utterance.volume = 1;
        currentUtteranceRef.current = utterance;
        speakingRef.current = true;
        // 提示音跟随语音真正开口的瞬间播放；既不被 TTS 启动延迟拉开，也不会在
        // 语音被取消/无法播出时单独响一声。
        utterance.onstart = () => {
          clearSpeechStartTimer();
          if (options.cue && currentUtteranceRef.current === utterance) {
            playNavigationCue();
          }
        };
        utterance.onend = () => {
          clearSpeechStartTimer();
          if (currentUtteranceRef.current === utterance) {
            currentUtteranceRef.current = null;
            speakingRef.current = false;
          }
        };
        utterance.onerror = () => {
          clearSpeechStartTimer();
          if (currentUtteranceRef.current === utterance) {
            currentUtteranceRef.current = null;
            speakingRef.current = false;
          }
        };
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
      } catch {
        clearSpeechStartTimer();
        speakingRef.current = false;
        currentUtteranceRef.current = null;
      }
    },
    [clearSpeechStartTimer, playNavigationCue, reportAudioOutputProblem],
  );

  const handleExit = useCallback(() => {
    cancelSpeech();
    router.push(routeReturnPath);
  }, [cancelSpeech, routeReturnPath, router]);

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
    if (voiceEnabledRef.current && !speechSupportedRef.current) {
      publishToastRequested({
        dedupeKey: 'navigation-speech-unsupported',
        message: t('map.navigation.sound.unsupported'),
        tone: 'info',
      });
    } else if (voiceEnabledRef.current && voicesRef.current.length === 0) {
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

  const pauseSimulation = useCallback(() => {
    if (phaseRef.current !== 'running') return;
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
      if (!voiceSupported) {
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
      if (voicesRef.current.length === 0) {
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
    setPreferencesLoaded(true);
  }, []);

  useEffect(() => {
    if (!preferencesLoaded) return;
    writeNavigationPreferences({
      satelliteEnabled,
      viewMode,
      voiceGender,
      voiceLanguage,
      voiceMode,
    });
  }, [preferencesLoaded, satelliteEnabled, viewMode, voiceGender, voiceLanguage, voiceMode]);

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
      cancelSpeech();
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
        const elapsed = readElapsedNow();
        const distance = getNavigationDistanceAtElapsed(indexRef.current, elapsed);
        voiceStateRef.current = createNavigationVoiceState(
          indexRef.current,
          distance,
          elapsed,
          getNavigationEffectiveSpeedRate(indexRef.current, distance, speedRef.current),
        );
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
      let elapsed = readElapsedNow();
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

      const distance = getNavigationDistanceAtElapsed(index, elapsed);
      // 按物理车速（起步加速、路口减速、90% 限速巡航）换算路线时钟，形成自然的加减速过程。
      const effectiveRate = getNavigationEffectiveSpeedRate(index, distance, speedRef.current);
      if (phaseRef.current === 'running' && anchorRef.current) {
        anchorRef.current = {
          elapsed,
          speed: Math.max(0.05, effectiveRate),
          wallMs: now,
        };
      }
      const point = getNavigationPointAtDistance(index, distance);
      const controller = controllerRef.current;
      if (controller) {
        controller.setNavigationCursor({
          label: '',
          x: point.x,
          y: 8 + (point.y - (plan.navigation.referenceY ?? 64)),
          z: point.z,
          heading: getNavigationHeadingAtDistance(index, distance),
        });
        if (followingRef.current) {
          const aspect = window.innerWidth / Math.max(1, window.innerHeight);
          controller.setNavigationView(
            phaseRef.current === 'arrived'
              ? getNavigationArrivalCamera(index, viewModeRef.current, aspect)
              : getNavigationFollowCamera(index, distance, viewModeRef.current, aspect),
          );
        }
      }

      if (phaseRef.current === 'running' && now - lastHudAt >= 90) {
        lastHudAt = now;
        setDisplayElapsed(elapsed);
      }

      const canDeliverSpeech = voiceEnabledRef.current && speechSupportedRef.current;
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

      if (
        phaseRef.current === 'running' &&
        document.visibilityState === 'visible' &&
        now >= voiceSkipUntilRef.current &&
        now - lastVoiceAt >= 100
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
            if (queued) {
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
            if (prompt.endNavigation) {
              // 导航结束语音一响即结束导航：不再模拟最后一段无路段步行，到达态也不重复播报。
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
        phaseRef.current === 'running' &&
        document.visibilityState === 'visible' &&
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
      setLiveAnnouncement(t('map.navigation.arrived'));
      return;
    }
    if (phase !== 'running') {
      setLiveAnnouncement('');
      return;
    }
    setLiveAnnouncement(liveActionLabel);
  }, [liveActionLabel, phase, t]);

  const formattedTotalDistance = t('map.route.distance.blocks', {
    count: Math.round(totalDistance),
  });
  // 剩余时间按同一规划时长在演示行程中的比例换算。
  const remainingMinutes = Math.max(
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
  // 当前道路 chip 只在虚线的“不沿路”轨迹段隐藏，回到道路后重新显示。
  const onOffRoad = isNavigationOffRoadAtDistance(index, currentDistance);
  const primaryActionLabel = nextAction ? getNavigationActionDisplayLabel(nextAction.action) : '';
  const followingActionLabel = followingAction
    ? getNavigationActionDisplayLabel(followingAction.action)
    : '';

  return (
    <main
      className="map-navigation-stage"
      data-phase={phase}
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
          <p className="map-navigation-prepare-note">{t('map.navigation.prepare.note')}</p>
          <div className="map-navigation-prepare-actions">
            <IconButton
              className="map-navigation-prepare-icon-button"
              icon="arrow_back"
              label={t('map.navigation.exit')}
              onClick={handleExit}
            />
            <Button variant="primary" icon="navigation" onClick={startSimulation}>
              {t('map.navigation.start')}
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
          <div
            className="map-navigation-overview"
            role="group"
            aria-label={t('map.navigation.overview')}
          >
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
          <div
            className="map-navigation-speed-estimate"
            role="img"
            aria-label={t('map.navigation.speedEstimate', { speed: estimatedSpeed })}
          >
            <span className="map-navigation-speed-value">{estimatedSpeed}</span>
            <span className="map-navigation-speed-unit">km/h</span>
          </div>
        </div>
      ) : null}

      {showActiveHud ? (
        <NavigationProgressRail
          label={t('map.navigation.progress')}
          max={totalDistance}
          value={currentDistance}
          ticks={index.actions.map((entry) => entry.globalDistance)}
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
            <h2 id="map-navigation-arrived-title">{t('map.navigation.arrived')}</h2>
            <p>
              {t('map.navigation.arrivedDetail', {
                distance: formattedTotalDistance,
                minutes: totalMinutes,
              })}
            </p>
          </div>
          <div className="map-navigation-arrival-actions">
            <Button variant="primary" icon="replay" onClick={startSimulation}>
              {t('map.navigation.replay')}
            </Button>
            <Button variant="secondary" icon="map" onClick={handleExit}>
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

      <NavigationStepsModal
        open={stepsOpen}
        index={index}
        currentActionKey={nextActionKey}
        onClose={() => setStepsOpen(false)}
      />
      <NavigationMoreModal
        open={moreOpen}
        satelliteEnabled={satelliteEnabled}
        speed={speed}
        viewAppliesAfterStart={phase === 'prepare'}
        viewMode={viewMode}
        voiceGender={voiceGender}
        voiceLanguage={effectiveVoiceLanguage}
        voiceMode={voiceMode}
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
