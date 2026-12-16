import type { LocaleCode } from '@yct/contracts';
import type { RouteNavigationAction } from '../map-route-plan/types';
import type { Translate } from '../map-route-plan/types';
import {
  getNavigationView,
  type NavigationActionIndex,
  type NavigationIndex,
  type NavigationLegIndex,
} from './progress';

export type NavigationVoiceDensity = 'concise' | 'standard' | 'detailed';
export type NavigationVoiceMode = 'off' | NavigationVoiceDensity;
/** 导航语音语言：跟随应用语言，或按当前应用语言选择对应变体。 */
export type NavigationVoiceLanguage = 'auto' | 'zh-CN' | 'zh-TW' | 'yue-HK' | 'en-US' | 'en-GB';
type NavigationVoiceTarget = 'zh-CN' | 'zh-TW' | 'yue-HK' | 'en' | 'en-US' | 'en-GB';
/** 大致的音色偏好；系统没有对应音色时会退回到当前最佳可用音色。 */
export type NavigationVoiceGender = 'auto' | 'female' | 'male';
export type NavigationVoicePromptKind = 'action' | 'continue' | 'transition' | 'arrive';

export interface NavigationVoiceCandidate {
  default?: boolean;
  lang: string;
  localService?: boolean;
  name: string;
}

export interface NavigationVoiceState {
  actionKey?: string;
  lastRemainingSeconds?: number;
  legIndex: number;
  passedActionKeys: Set<string>;
  /** 已并入前一动作播报的后续动作 60 秒早提醒，避免同一动作在近播报时重复。 */
  mergedEarlyActionKeys: Set<string>;
  /** 详细档路口提醒 / 通过路口事件的一次性标记。 */
  triggeredJunctionKeys: Set<string>;
  /** 上一次调度时的路线距离，用于判断是否穿过某个路口。 */
  lastDistance?: number;
  /** 已在终点前无路段步行尾段触发过提前结束，避免重复播报。 */
  terminalWalkKey?: string;
}

export interface NavigationVoicePrompt {
  key: string;
  kind: NavigationVoicePromptKind;
  text: string;
  /** 近播报（10 秒内）在语音开头先播放一次提示音。 */
  cue?: 'near';
  /** 已提前播报“到达附近、本次导航结束”，最后一段不再输出语音。 */
  endNavigation?: boolean;
}

const preferredVoiceKeywords: Record<NavigationVoiceTarget, readonly string[]> = {
  'zh-CN': [
    'xiaoxiao',
    'xiaoyi',
    'yunxi',
    'xiaohan',
    'yunjian',
    'xiaomeng',
    'yunyang',
    'xiaoshuang',
    'xiaoxuan',
    'yunxia',
    'xiaozhen',
    'xiaoyan',
  ],
  'zh-TW': ['hsiaochen', 'hsiaoyu', 'yunjhe', 'tracy', 'danny', 'hanhan', 'xiaoxiao', 'xiaoyi'],
  'yue-HK': ['hiugaai', 'hiumaan', 'wanlung', 'cantonese', 'sinji'],
  'en-US': [
    'aria',
    'jenny',
    'guy',
    'davis',
    'christopher',
    'eric',
    'michelle',
    'ana',
    'emma',
    'brian',
  ],
  'en-GB': ['sonia', 'libby', 'maisie', 'ryan', 'thomas', 'oliver', 'harry', 'charlotte', 'freya'],
  en: ['aria', 'jenny', 'guy', 'davis', 'christopher', 'eric', 'michelle', 'ana', 'emma', 'brian'],
};

const voiceLanguagePrefixes: Record<NavigationVoiceTarget, readonly string[]> = {
  'zh-CN': ['zh-cn', 'zh-hans', 'zh-sg', 'zh'],
  'zh-TW': ['zh-tw', 'zh-hant', 'zh'],
  'yue-HK': ['zh-hk', 'yue-hk', 'zh-yue', 'yue', 'zh-hant-hk'],
  'en-US': ['en-us', 'en'],
  'en-GB': ['en-gb', 'en'],
  en: ['en-us', 'en-gb', 'en'],
};

/** 当前应用语言下允许选择的语音语言；不匹配时退回跟随语言设定。 */
export function normalizeNavigationVoiceLanguage(
  locale: LocaleCode,
  language: NavigationVoiceLanguage | undefined,
): NavigationVoiceLanguage {
  if (!language || language === 'auto') return 'auto';
  if (locale === 'en') {
    return language === 'en-US' || language === 'en-GB' ? language : 'auto';
  }
  return language === 'zh-CN' || language === 'zh-TW' || language === 'yue-HK' ? language : 'auto';
}

export function resolveNavigationVoiceTarget(
  locale: LocaleCode,
  language: NavigationVoiceLanguage | undefined,
): NavigationVoiceTarget {
  const normalized = normalizeNavigationVoiceLanguage(locale, language);
  if (normalized !== 'auto') return normalized;
  if (locale === 'en') return 'en';
  if (locale === 'zh-Hant') return 'zh-TW';
  return 'zh-CN';
}

/** 写入 SpeechSynthesisUtterance.lang：跟随所选语音语言，而不是应用界面语言。 */
export function navigationVoiceSpeechLanguage(
  locale: LocaleCode,
  language: NavigationVoiceLanguage | undefined,
): string {
  switch (resolveNavigationVoiceTarget(locale, language)) {
    case 'yue-HK':
      return 'zh-HK';
    case 'zh-TW':
      return 'zh-TW';
    case 'en-GB':
      return 'en-GB';
    case 'en':
    case 'en-US':
      return 'en-US';
    default:
      return 'zh-CN';
  }
}

export function isEnglishNavigationVoice(
  locale: LocaleCode,
  language: NavigationVoiceLanguage | undefined,
): boolean {
  return resolveNavigationVoiceTarget(locale, language).startsWith('en');
}

export function isCantoneseNavigationVoice(
  locale: LocaleCode,
  language: NavigationVoiceLanguage | undefined,
): boolean {
  return resolveNavigationVoiceTarget(locale, language) === 'yue-HK';
}

// 仅用于「男声/女声」的粗略筛选，不追求声学性别识别；未列出的音色保持中性评分。
const femaleVoiceKeywords = [
  'xiaoxiao',
  'xiaoyi',
  'xiaohan',
  'xiaomeng',
  'xiaoshuang',
  'xiaoxuan',
  'xiaozhen',
  'xiaoyan',
  'xiaobei',
  'xiaoni',
  'huihui',
  'yaoyao',
  'hsiaochen',
  'hsiaoyu',
  'tracy',
  'hanhan',
  'hiugaai',
  'hiumaan',
  'maisie',
  'freya',
  'charlotte',
  'aria',
  'jenny',
  'michelle',
  'ana',
  'emma',
  'zira',
  'eva',
  'sonia',
  'libby',
  'natasha',
  'clara',
  'samantha',
  'karen',
  'moira',
  'tessa',
  'fiona',
  'veena',
] as const;

const maleVoiceKeywords = [
  'yunxi',
  'yunjian',
  'yunyang',
  'yunxia',
  'yunjhe',
  'danny',
  'wanlung',
  'oliver',
  'harry',
  'kangkang',
  'guy',
  'davis',
  'christopher',
  'eric',
  'brian',
  'andrew',
  'roger',
  'ryan',
  'thomas',
  'daniel',
  'alex',
  'rishi',
] as const;

/** 根据常见系统语音名称粗略判断音色；名称无法判断时返回 undefined。 */
export function inferNavigationVoiceGender(name: string): 'female' | 'male' | undefined {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return undefined;
  // 具体名字先判男声，避免 "yunxi" 等前缀与复合名发生歧义。
  if (maleVoiceKeywords.some((keyword) => normalized.includes(keyword))) return 'male';
  if (femaleVoiceKeywords.some((keyword) => normalized.includes(keyword))) return 'female';
  return undefined;
}

/**
 * 为导航播报挑一个更自然的系统语音。
 * Edge 上默认的本地 Huihui 音色较生硬；在线自然语音可用时优先 Xiaoxiao 等自然音色。
 * 离线时只从本地语音里挑，避免选到无法发声的在线音色。
 */
export function selectNavigationVoice<T extends NavigationVoiceCandidate>(
  voices: readonly T[],
  locale: LocaleCode,
  options: {
    offline?: boolean;
    gender?: NavigationVoiceGender;
    language?: NavigationVoiceLanguage;
  } = {},
): T | undefined {
  const target = resolveNavigationVoiceTarget(locale, options.language);
  const prefixes = voiceLanguagePrefixes[target];
  const matched = voices.filter((voice) => {
    const lang = normalizeVoiceLanguage(voice.lang);
    return prefixes.some((prefix) => lang === prefix || lang.startsWith(`${prefix}-`));
  });
  if (matched.length === 0) return undefined;
  const localMatched = matched.filter((voice) => voice.localService);
  const pool = options.offline && localMatched.length > 0 ? localMatched : matched;
  let best: T | undefined;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const voice of pool) {
    const score = scoreNavigationVoice(
      voice,
      target,
      Boolean(options.offline),
      options.gender ?? 'auto',
    );
    if (score > bestScore) {
      best = voice;
      bestScore = score;
    }
  }
  return best;
}

function scoreNavigationVoice(
  voice: NavigationVoiceCandidate,
  target: NavigationVoiceTarget,
  offline: boolean,
  gender: NavigationVoiceGender,
): number {
  const lang = normalizeVoiceLanguage(voice.lang);
  const name = voice.name.toLowerCase();
  const prefixes = voiceLanguagePrefixes[target];
  const languageRank = Math.max(
    0,
    prefixes.findIndex((prefix) => lang === prefix || lang.startsWith(`${prefix}-`)),
  );
  let score = 1000 - languageRank * 120;
  const preferredIndex = preferredVoiceKeywords[target].findIndex((keyword) =>
    name.includes(keyword),
  );
  if (preferredIndex >= 0) score += 420 - preferredIndex * 160;
  if (/natural|neural/.test(name)) score += 80;
  if (/online/.test(name)) score += 20;
  // 旧式本地音色（Huihui/Yaoyao/Kangkang）在可选自然音色面前明显降权。
  if (/huihui|yaoyao|kangkang/.test(name)) score -= 260;
  if (offline) score += voice.localService ? 260 : -80;
  else score += voice.localService ? 10 : 40;
  if (voice.default) score += 4;
  if (gender !== 'auto') {
    const inferred = inferNavigationVoiceGender(name);
    if (inferred === gender) score += 360;
    else if (inferred) score -= 260;
  }
  return score;
}

function normalizeVoiceLanguage(lang: string): string {
  return lang.trim().toLowerCase().replace('_', '-');
}

/**
 * 建立一次播放或跳转后的语音基线。
 * 已经位于当前位置前方的提醒不补播，只有后续新跨过的阈值才会发声。
 */
export function createNavigationVoiceState(
  index: NavigationIndex,
  distance: number,
  elapsedSeconds: number,
  speed = 1,
): NavigationVoiceState {
  const view = getNavigationView(index, distance);
  const next = view.nextAction;
  const safeSpeed = Math.max(0.25, speed || 1);
  return {
    actionKey: next ? getActionKey(next) : undefined,
    lastRemainingSeconds: next
      ? (next.globalElapsedSeconds - elapsedSeconds) / safeSpeed
      : undefined,
    legIndex: view.activeLegIndex,
    passedActionKeys: new Set(
      index.actions.filter((entry) => entry.globalDistance <= distance + 0.01).map(getActionKey),
    ),
    mergedEarlyActionKeys: new Set(),
    triggeredJunctionKeys: new Set(),
    lastDistance: distance,
  };
}

/** 详细档在非转弯路口前提前多少“真实秒”播报第几个路口转弯。 */
const JUNCTION_REMINDER_LEAD_SECONDS = 12;

/**
 * 推进一次语音调度。
 * 提醒阈值按“当前倍速下还需多少真实秒”计算；快速跳变时只播最紧迫的一档，不连续补播。
 */
export function advanceNavigationVoice(
  state: NavigationVoiceState,
  input: {
    density: NavigationVoiceDensity;
    distance: number;
    elapsedSeconds: number;
    index: NavigationIndex;
    speed?: number;
    t: Translate;
    voiceLagSeconds?: number;
  },
): NavigationVoicePrompt | undefined {
  const speed = Math.max(0.25, input.speed ?? 1);
  const view = getNavigationView(input.index, input.distance);
  const previousLeg = input.index.legs[state.legIndex];
  const legChanged = view.activeLegIndex !== state.legIndex;
  const passedNow = input.index.actions.filter(
    (entry) =>
      entry.globalDistance <= input.distance + 0.01 &&
      !state.passedActionKeys.has(getActionKey(entry)),
  );
  for (const entry of passedNow) {
    state.passedActionKeys.add(getActionKey(entry));
  }

  if (legChanged) {
    state.legIndex = view.activeLegIndex;
    resetActionState(state, view.nextAction, input.elapsedSeconds, speed, input.distance);
    return buildLegTransitionPrompt(previousLeg, view, { ...input, speed });
  }

  const previousDistance = state.lastDistance;
  state.lastDistance = input.distance;

  /*
   * 终点前连续两段及以上“无路段步行”（常见于穿过出入口到达目的地）时，
   * 在进入这段尾段的瞬间提前播报到达附近并结束导航。
   * 整段都是无路段步行的最后一段已在换段时处理，这里只处理尾段位于路段内部的场景。
   */
  const terminalWalk = view.leg.leg.trailingOffRoadWalk;
  const terminalWalkKey = terminalWalk
    ? `${view.activeLegIndex}:${Math.round(terminalWalk.startDistance)}`
    : undefined;
  if (
    terminalWalk &&
    terminalWalkKey &&
    terminalWalk.pieceCount >= 2 &&
    terminalWalk.startDistance > 0.01 &&
    view.activeLegIndex === input.index.legs.length - 1 &&
    state.terminalWalkKey !== terminalWalkKey &&
    input.distance >= view.leg.startDistance + terminalWalk.startDistance - 2
  ) {
    const destinationLabel = view.leg.leg.endLabel?.trim();
    if (destinationLabel) {
      state.terminalWalkKey = terminalWalkKey;
      const side = terminalWalk.side ?? 'right';
      return {
        key: `leg:${view.activeLegIndex}:arriveNearTail`,
        kind: 'transition',
        text: input.t(
          side === 'left'
            ? 'map.navigation.voice.arriveNearLeft'
            : 'map.navigation.voice.arriveNearRight',
          { place: destinationLabel },
        ),
        endNavigation: true,
      };
    }
  }

  const lag = Math.max(0, input.voiceLagSeconds ?? 0);
  const next = view.nextAction;

  if (passedNow.length === 1 && input.density === 'detailed' && next) {
    const passed = passedNow[0]!;
    const remainingSeconds = (next.globalElapsedSeconds - input.elapsedSeconds) / speed;
    if (
      isTurnAction(passed.action) &&
      remainingSeconds > 180 + lag &&
      passed.legIndex === view.activeLegIndex
    ) {
      return {
        key: `entry:${view.activeLegIndex}:${getActionKey(passed)}`,
        kind: 'continue',
        text: buildContinuePrompt(
          next.globalDistance - input.distance,
          view.roadLabel,
          view.leg.leg.mode,
          input.t,
        ),
      };
    }
  }

  if (!next) {
    state.actionKey = undefined;
    state.lastRemainingSeconds = undefined;
    return undefined;
  }

  const actionKey = getActionKey(next);
  // 当前倍速下距离动作还剩多少真实秒；所有提醒阈值都按这个口径计算。
  const remainingSeconds = (next.globalElapsedSeconds - input.elapsedSeconds) / speed;
  if (state.actionKey !== actionKey) {
    state.actionKey = actionKey;
    state.lastRemainingSeconds = remainingSeconds;
    state.mergedEarlyActionKeys.clear();
    state.triggeredJunctionKeys.clear();
    return undefined;
  }

  const previousRemaining = state.lastRemainingSeconds;
  state.lastRemainingSeconds = remainingSeconds;
  if (previousRemaining === undefined || remainingSeconds >= previousRemaining) {
    return undefined;
  }

  /*
   * 详细档路口提示：
   * - 只在“转弯点前倒数第二个非转弯路口”（仅一个时就是第一个）之前播报一次
   *   “在第 X 个路口转弯/直行，进入 XX 路”；
   * - 穿过该路口时播“通过第一个路口”；
   * - 穿过紧接着的路口时播“通过第二个路口，前方约 XX 格转弯/直行，进入 XX 路”；
   * - 更早经过的非转弯路口保持安静，不再每过一个路口都报“在第 X 个路口”。
   */
  if (
    input.density === 'detailed' &&
    next.action.instructionPrefixKind === 'intersection' &&
    next.action.intersectionDistancesToAction &&
    next.action.intersectionDistancesToAction.length >= 2
  ) {
    const junctionDistances = [...next.action.intersectionDistancesToAction].sort(
      (left, right) => left - right,
    );
    // 升序：离转弯点最近的在最前；非转弯路口要严格大于动作点本身。
    const nonTurnDistances = junctionDistances.filter((distanceToAction) => distanceToAction > 2.5);
    if (nonTurnDistances.length > 0) {
      const targetDistance =
        nonTurnDistances.length >= 2 ? nonTurnDistances[1]! : nonTurnDistances[0]!;
      const secondDistance = nonTurnDistances.length >= 2 ? nonTurnDistances[0]! : undefined;
      const currentRemainingDistance = next.globalDistance - input.distance;
      const previousRemainingDistance =
        previousDistance === undefined
          ? currentRemainingDistance
          : next.globalDistance - previousDistance;
      const actionClause = next.action.baseLabel ?? next.action.label;

      // 先判断穿过路口；离转弯点只剩近提醒窗口时让近提醒接管，避免提示音被普通播报压掉。
      if (remainingSeconds > 10.5 && previousRemainingDistance > currentRemainingDistance) {
        if (
          secondDistance !== undefined &&
          previousRemainingDistance >= secondDistance &&
          currentRemainingDistance < secondDistance
        ) {
          const passSecondKey = `${actionKey}:pass2:${Math.round(secondDistance)}`;
          if (!state.triggeredJunctionKeys.has(passSecondKey)) {
            state.triggeredJunctionKeys.add(passSecondKey);
            return {
              key: passSecondKey,
              kind: 'action',
              text: input.t('map.navigation.voice.passSecondTurn', {
                action: actionClause,
                distance: getApproximateNavigationDistance(currentRemainingDistance),
              }),
            };
          }
        }
        if (
          previousRemainingDistance >= targetDistance &&
          currentRemainingDistance < targetDistance
        ) {
          const passFirstKey = `${actionKey}:pass1:${Math.round(targetDistance)}`;
          if (!state.triggeredJunctionKeys.has(passFirstKey)) {
            state.triggeredJunctionKeys.add(passFirstKey);
            return {
              key: passFirstKey,
              kind: 'action',
              text: input.t('map.navigation.voice.passFirst'),
            };
          }
        }
      }

      if (currentRemainingDistance > targetDistance + 0.5 && remainingSeconds > 10.5) {
        const realSecondsToTarget =
          remainingSeconds *
          ((currentRemainingDistance - targetDistance) / currentRemainingDistance);
        const announceKey = `${actionKey}:announce:${Math.round(targetDistance)}`;
        const junctionsAhead = junctionDistances.filter(
          (distanceToAction) => distanceToAction <= currentRemainingDistance + 2.5,
        ).length;
        if (
          junctionsAhead >= 2 &&
          realSecondsToTarget <= JUNCTION_REMINDER_LEAD_SECONDS &&
          !state.triggeredJunctionKeys.has(announceKey)
        ) {
          state.triggeredJunctionKeys.add(announceKey);
          return {
            key: announceKey,
            kind: 'action',
            text: input.t('map.navigation.voice.junctionTurn', {
              action: actionClause,
              count: junctionsAhead,
            }),
          };
        }
      }
    }
  }

  const crossed = getCrossedThresholds(input.density, previousRemaining, remainingSeconds, lag);
  if (crossed.length === 0) {
    return undefined;
  }
  const urgency: Record<'continue' | 'preview' | 'early' | 'near', number> = {
    near: 0,
    early: 1,
    preview: 2,
    continue: 3,
  };
  const threshold = [...crossed].sort((left, right) => urgency[left] - urgency[right])[0]!;
  const basePrompt = buildActionThresholdPrompt(
    threshold,
    next,
    view,
    input.distance,
    input.elapsedSeconds,
    input.t,
    input.density === 'detailed',
  );
  return mergeFollowingEarlyPrompt(state, input, next, threshold, basePrompt);
}

export function getApproximateNavigationDistance(distance: number): number {
  if (!Number.isFinite(distance) || distance <= 0) {
    return 0;
  }
  if (distance < 100) {
    return Math.max(10, Math.round(distance / 10) * 10);
  }
  if (distance < 1000) {
    return Math.round(distance / 50) * 50;
  }
  return Math.round(distance / 100) * 100;
}

function resetActionState(
  state: NavigationVoiceState,
  next: NavigationActionIndex | undefined,
  elapsedSeconds: number,
  speed = 1,
  distance = state.lastDistance ?? 0,
) {
  const safeSpeed = Math.max(0.25, speed || 1);
  state.actionKey = next ? getActionKey(next) : undefined;
  state.lastRemainingSeconds = next
    ? (next.globalElapsedSeconds - elapsedSeconds) / safeSpeed
    : undefined;
  state.mergedEarlyActionKeys.clear();
  state.triggeredJunctionKeys.clear();
  state.lastDistance = distance;
}

/**
 * 后续动作的 60 秒早提醒若落在当前动作之前（即上一路段），把它并入当前动作的
 * 早提醒或近提醒：gap ≤ 25 秒时离当前动作的 60 秒早提醒更近，否则离 10 秒近提醒更近。
 * 这样既不会因为当前动作结束重置状态而吞掉后续行动的早提醒，也避免两条语音贴得很近。
 */
function mergeFollowingEarlyPrompt(
  state: NavigationVoiceState,
  input: {
    density: NavigationVoiceDensity;
    distance: number;
    elapsedSeconds: number;
    index: NavigationIndex;
    t: Translate;
  },
  current: NavigationActionIndex,
  threshold: 'near' | 'early' | 'preview' | 'continue',
  basePrompt: NavigationVoicePrompt,
): NavigationVoicePrompt {
  if (input.density === 'concise' || (threshold !== 'early' && threshold !== 'near')) {
    return basePrompt;
  }
  const following = getFollowingAction(input.index, current);
  if (!following) return basePrompt;
  const followingKey = getActionKey(following);
  if (state.mergedEarlyActionKeys.has(followingKey)) return basePrompt;
  const gapSeconds = following.globalElapsedSeconds - current.globalElapsedSeconds;
  const shouldMerge =
    threshold === 'early'
      ? gapSeconds > 0 && gapSeconds <= 25
      : gapSeconds > 0 && gapSeconds <= 60.5;
  if (!shouldMerge) return basePrompt;

  // “随后约 X 格”与指令卡口径一致：X 是当前动作到下一动作之间的路段长度，
  // 不是从当前位置到下一动作的剩余距离。
  const distance = getApproximateNavigationDistance(
    following.globalDistance - current.globalDistance,
  );
  const followup = input.t('map.navigation.voice.thenAction', {
    action: getNavigationActionInstructionLabel(
      following,
      input.distance,
      input.t,
      input.density === 'detailed',
    ),
    distance,
  });
  state.mergedEarlyActionKeys.add(followingKey);
  return {
    ...basePrompt,
    key: `${basePrompt.key}:then:${followingKey}`,
    // “随后……”只在合并了后续动作提醒时出现，并与前半句连成一句。
    text: `${stripTerminalPunctuation(basePrompt.text)}${followup}`,
  };
}

function stripTerminalPunctuation(text: string): string {
  return text.replace(/[。．.!！]+$/u, '');
}

function getFollowingAction(
  index: NavigationIndex,
  current: NavigationActionIndex,
): NavigationActionIndex | undefined {
  const currentKey = getActionKey(current);
  const position = index.actions.findIndex((entry) => getActionKey(entry) === currentKey);
  return position >= 0 ? index.actions[position + 1] : undefined;
}

function buildLegTransitionPrompt(
  previousLeg: NavigationLegIndex | undefined,
  view: ReturnType<typeof getNavigationView>,
  input: {
    density: NavigationVoiceDensity;
    distance: number;
    elapsedSeconds: number;
    index: NavigationIndex;
    speed?: number;
    t: Translate;
  },
): NavigationVoicePrompt | undefined {
  const previousMode = previousLeg?.leg.mode;
  if (!previousMode) {
    return undefined;
  }
  const currentMode = view.leg.leg.mode;
  /*
   * 下车后到目的地的最后一段若是“无路段步行”（access / direct，仅含到达动作），
   * 就不再逐步引导，直接在最后一段开始前播报导航结束提示；随后静默到到达。
   */
  const finalAccessWalk =
    previousMode === 'taxi' &&
    currentMode === 'walk' &&
    view.activeLegIndex === input.index.legs.length - 1 &&
    view.leg.leg.quality !== 'road';
  if (finalAccessWalk) {
    const destinationLabel = view.leg.leg.endLabel?.trim();
    if (destinationLabel) {
      const side = getDestinationSide(previousLeg, view.leg);
      return {
        key: `leg:${view.activeLegIndex}:arriveNear`,
        kind: 'transition',
        text: input.t(
          side === 'left'
            ? 'map.navigation.voice.arriveNearLeft'
            : 'map.navigation.voice.arriveNearRight',
          { place: destinationLabel },
        ),
        endNavigation: true,
      };
    }
  }

  let base: NavigationVoicePrompt | undefined;
  if (previousMode === 'walk' && currentMode === 'taxi') {
    base = {
      key: `leg:${view.activeLegIndex}:pickup`,
      kind: 'transition',
      text: input.t('map.navigation.voice.pickup'),
    };
  } else if (previousMode === 'taxi' && currentMode === 'walk') {
    base = {
      key: `leg:${view.activeLegIndex}:dropoff`,
      kind: 'transition',
      text: input.t('map.navigation.voice.dropoff'),
    };
  }
  if (!base) return undefined;
  // 上车/下车提示也允许把新路段起点已经越过的近/早提醒并进来，避免换段时吞掉提醒。
  return appendImmediateActionReminder(base, input);
}

/**
 * 判断目的地在行驶方向的左侧还是右侧：沿用转向分类的叉积约定（cross > 0 为右）。
 * 行驶方向取上一段道路末尾的切线；没有时退回最后一段的出发方向。
 */
function getDestinationSide(
  previousLeg: NavigationLegIndex | undefined,
  finalLeg: NavigationLegIndex,
): 'left' | 'right' {
  const previousPoints = previousLeg?.leg.points ?? [];
  const currentPoints = finalLeg.leg.points ?? [];
  const destination = currentPoints.at(-1);
  const origin = previousPoints.at(-1) ?? currentPoints[0];
  if (!destination || !origin) return 'right';
  let travelX = 0;
  let travelZ = 0;
  if (previousPoints.length >= 2) {
    const before = previousPoints[previousPoints.length - 2]!;
    const last = previousPoints[previousPoints.length - 1]!;
    travelX = last.x - before.x;
    travelZ = last.z - before.z;
  } else if (currentPoints.length >= 2) {
    travelX = currentPoints[1]!.x - currentPoints[0]!.x;
    travelZ = currentPoints[1]!.z - currentPoints[0]!.z;
  }
  const targetX = destination.x - origin.x;
  const targetZ = destination.z - origin.z;
  if (Math.hypot(travelX, travelZ) < 0.01) {
    return targetX < 0 ? 'left' : 'right';
  }
  const cross = travelX * targetZ - travelZ * targetX;
  return cross < 0 ? 'left' : 'right';
}

/**
 * 选出下一动作在当前位置已经越过的最强提醒（near > early > preview）：
 * - near 不再播报具体距离；
 * - 若 next 仍按较早节奏触发近提醒，同时把后续动作落在上一路段的 60 秒早提醒并进来；
 * - 早/晚阈值都未被越过时返回 undefined，留给后续正常调度。
 */
function buildImmediateActionReminder(input: {
  density: NavigationVoiceDensity;
  distance: number;
  elapsedSeconds: number;
  index: NavigationIndex;
  speed?: number;
  t: Translate;
}): { cue?: 'near'; text: string } | undefined {
  const { density, distance, elapsedSeconds, index, t } = input;
  const speed = Math.max(0.25, input.speed ?? 1);
  const view = getNavigationView(index, distance);
  const next = view.nextAction;
  if (!next) return undefined;
  const remainingSeconds = (next.globalElapsedSeconds - elapsedSeconds) / speed;
  const suppressIntersectionPrefix = density === 'detailed';
  if (remainingSeconds <= 10 + 0.5) {
    let text = t('map.navigation.voice.actionNear', {
      action: getNavigationActionInstructionLabel(next, distance, t, suppressIntersectionPrefix),
    });
    const following = getFollowingAction(index, next);
    if (following && density !== 'concise') {
      const gapSeconds = following.globalElapsedSeconds - next.globalElapsedSeconds;
      if (gapSeconds > 0 && gapSeconds <= 60) {
        const segmentDistance = getApproximateNavigationDistance(
          following.globalDistance - next.globalDistance,
        );
        text = `${stripTerminalPunctuation(text)}${t('map.navigation.voice.thenAction', {
          action: getNavigationActionInstructionLabel(
            following,
            distance,
            t,
            suppressIntersectionPrefix,
          ),
          distance: segmentDistance,
        })}`;
      }
    }
    return { cue: 'near', text };
  }
  if (density !== 'concise' && remainingSeconds <= 60 + 0.5) {
    const distanceText = getApproximateNavigationDistance(next.globalDistance - distance);
    return {
      text: t('map.navigation.voice.actionAhead', {
        action: getNavigationActionInstructionLabel(next, distance, t, suppressIntersectionPrefix),
        distance: distanceText,
      }),
    };
  }
  if (density === 'detailed' && remainingSeconds <= 180 + 0.5) {
    const distanceText = getApproximateNavigationDistance(next.globalDistance - distance);
    return {
      text: t('map.navigation.voice.actionPreview', {
        action: getNavigationActionInstructionLabel(next, distance, t, suppressIntersectionPrefix),
        distance: distanceText,
      }),
    };
  }
  return undefined;
}

/**
 * 回答结束后的“按最新情况补播一次”：
 * - 若下一动作已进入近/早/预览提醒范围，直接复用即时提醒（含 near 提示音标记）；
 * - 否则按当前密度报一次下一动作与距离（简洁档也补一句，避免回答期间完全漏掉转向）。
 * 没有下一动作（已在终点或尾段）时返回 undefined，由调用方决定是否回退到缓存播报。
 */
export function buildNavigationCatchUpPrompt(input: {
  density: NavigationVoiceDensity;
  distance: number;
  elapsedSeconds: number;
  index: NavigationIndex;
  speed?: number;
  t: Translate;
}): NavigationVoicePrompt | undefined {
  const reminder = buildImmediateActionReminder(input);
  if (reminder) {
    return {
      key: 'catch-up',
      kind: 'action',
      text: reminder.text,
      ...(reminder.cue ? { cue: reminder.cue } : {}),
    };
  }
  const view = getNavigationView(input.index, input.distance);
  const next = view.nextAction;
  if (!next) {
    return undefined;
  }
  const distanceText = getApproximateNavigationDistance(next.globalDistance - input.distance);
  return {
    key: 'catch-up',
    kind: 'action',
    text: input.t('map.navigation.voice.actionAhead', {
      action: getNavigationActionInstructionLabel(
        next,
        input.distance,
        input.t,
        input.density === 'detailed',
      ),
      distance: distanceText,
    }),
  };
}

/** 把当前位置已经越过的下一动作提醒并入“开始导航”或上车/下车等特殊指令。 */
function appendImmediateActionReminder(
  base: NavigationVoicePrompt,
  input: {
    density: NavigationVoiceDensity;
    distance: number;
    elapsedSeconds: number;
    index: NavigationIndex;
    speed?: number;
    t: Translate;
  },
): NavigationVoicePrompt {
  const reminder = buildImmediateActionReminder(input);
  if (!reminder) return base;
  return {
    ...base,
    text: `${base.text} ${reminder.text}`,
    ...(reminder.cue ? { cue: reminder.cue } : {}),
  };
}

/** 开始导航：若首个动作已在近/早提醒范围内，直接并入同一句，避免开始提示覆盖后丢失。 */
export function buildNavigationStartPrompt(input: {
  density: NavigationVoiceDensity;
  distance: number;
  elapsedSeconds: number;
  index: NavigationIndex;
  speed?: number;
  t: Translate;
  totalMinutes?: number;
}): NavigationVoicePrompt {
  const startText =
    input.totalMinutes !== undefined
      ? input.t('map.navigation.voice.startTrip', {
          distance: getApproximateNavigationDistance(input.index.totalDistance),
          minutes: Math.max(1, Math.round(input.totalMinutes)),
        })
      : input.t('map.navigation.voice.start');
  return appendImmediateActionReminder({ key: 'start', kind: 'action', text: startText }, input);
}

/**
 * 实时导航开始提示：位置可能已在路线中段，播报“剩余”而不是“全程”。
 * 首个动作已在提醒范围内时同样并入同一句，避免开始提示覆盖后丢失。
 */
export function buildLiveNavigationStartPrompt(input: {
  density: NavigationVoiceDensity;
  distance: number;
  elapsedSeconds: number;
  index: NavigationIndex;
  speed?: number;
  t: Translate;
  remainingDistance: number;
  remainingMinutes: number;
}): NavigationVoicePrompt {
  const startText = input.t('map.navigation.voice.startLiveTrip', {
    distance: getApproximateNavigationDistance(input.remainingDistance),
    minutes: Math.max(1, Math.round(input.remainingMinutes)),
  });
  return appendImmediateActionReminder({ key: 'start', kind: 'action', text: startText }, input);
}

function buildActionThresholdPrompt(
  threshold: 'near' | 'early' | 'preview' | 'continue',
  next: NavigationActionIndex,
  view: ReturnType<typeof getNavigationView>,
  currentDistance: number,
  currentElapsedSeconds: number,
  t: Translate,
  suppressIntersectionPrefix = false,
): NavigationVoicePrompt {
  const remainingSeconds = next.globalElapsedSeconds - currentElapsedSeconds;
  if (threshold === 'continue') {
    return buildContinuePromptForAction(
      next,
      currentDistance,
      view.leg.leg.mode,
      view.roadLabel,
      t,
    );
  }
  const distance = getApproximateNavigationDistance(next.globalDistance - currentDistance);
  const actionLabel = getNavigationActionInstructionLabel(
    next,
    currentDistance,
    t,
    suppressIntersectionPrefix,
  );
  // 近提醒不再播报具体距离；早提醒/预览继续带距离。
  const text =
    threshold === 'near'
      ? t('map.navigation.voice.actionNear', { action: actionLabel })
      : threshold === 'preview'
        ? t('map.navigation.voice.actionPreview', { action: actionLabel, distance })
        : t('map.navigation.voice.actionAhead', { action: actionLabel, distance });
  return {
    key: `${threshold}:${getActionKey(next)}:${Math.floor(remainingSeconds)}`,
    kind: 'action',
    text,
    ...(threshold === 'near' ? { cue: 'near' as const } : {}),
  };
}

/**
 * 语音里的动作文字：
 * - “在第 X 个路口”只在详细档的专用路口提示里播报一次，预览/早提醒/近提醒/合并提醒都不再重复；
 * - “在道路尽头”仍作为道路真正结束时的前缀保留；
 * - 其余只播动作与路名。
 */
function getNavigationActionInstructionLabel(
  entry: NavigationActionIndex,
  _currentDistance: number,
  t: Translate,
  _suppressIntersectionPrefix = false,
): string {
  const action = entry.action;
  if (!action.baseLabel) return action.label;
  if (action.instructionPrefixKind === 'roadEnd') {
    return `${t('map.navigation.action.prefix.roadEnd')}${action.baseLabel}`;
  }
  return action.baseLabel;
}

function buildContinuePrompt(
  remainingDistance: number,
  roadLabel: string | undefined,
  mode: 'walk' | 'taxi',
  t: Translate,
): string {
  const verb = t(
    mode === 'taxi' ? 'map.navigation.voice.verb.taxi' : 'map.navigation.voice.verb.walk',
  );
  const distance = getApproximateNavigationDistance(remainingDistance);
  return roadLabel
    ? t('map.navigation.voice.continue', { distance, road: roadLabel, verb })
    : t('map.navigation.voice.continueNoRoad', { distance, verb });
}

function buildContinuePromptForAction(
  next: NavigationActionIndex,
  currentDistance: number,
  mode: 'walk' | 'taxi',
  roadLabel: string | undefined,
  t: Translate,
): NavigationVoicePrompt {
  return {
    key: `continue:${getActionKey(next)}`,
    kind: 'continue',
    text: buildContinuePrompt(next.globalDistance - currentDistance, roadLabel, mode, t),
  };
}

function getCrossedThresholds(
  density: NavigationVoiceDensity,
  previousRemaining: number,
  currentRemaining: number,
  lagSeconds: number,
): Array<'near' | 'early' | 'preview' | 'continue'> {
  const thresholds: Array<{
    baseSeconds: number;
    kind: 'near' | 'early' | 'preview' | 'continue';
  }> = [{ baseSeconds: 10, kind: 'near' }];
  if (density === 'standard') {
    thresholds.push({ baseSeconds: 60, kind: 'early' });
  }
  if (density === 'detailed') {
    // 详细档缩短近播报以外的时间间隔：90/60/30 秒逐级提醒，更早还有 3 分钟预告。
    thresholds.push(
      { baseSeconds: 30, kind: 'early' },
      { baseSeconds: 60, kind: 'early' },
      { baseSeconds: 90, kind: 'early' },
      { baseSeconds: 180, kind: 'preview' },
    );
    for (let baseSeconds = 480; baseSeconds <= previousRemaining; baseSeconds += 300) {
      thresholds.push({ baseSeconds, kind: 'continue' });
    }
  }
  return thresholds
    .filter(
      (threshold) =>
        previousRemaining > threshold.baseSeconds + lagSeconds &&
        currentRemaining <= threshold.baseSeconds + lagSeconds,
    )
    .map((threshold) => threshold.kind);
}

function getActionKey(entry: NavigationActionIndex): string {
  return `${entry.legIndex}:${entry.action.id}`;
}

function isTurnAction(action: RouteNavigationAction): boolean {
  return (
    action.kind === 'straight' ||
    action.kind === 'slight_left' ||
    action.kind === 'left' ||
    action.kind === 'slight_right' ||
    action.kind === 'right'
  );
}
