import type { LocaleCode } from '@yct/contracts';
import type { RouteNavigationAction, RouteNavigationGuidance } from '../map-route-plan/types';
import { actionGuidance, guidedInstruction } from './guidance-presentation';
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

export interface NavigationJunctionSequence {
  actionKey: string;
  /** 已加入本轮的通过路口距离（到动作点），按行驶顺序：远 → 近；最多 2 个。 */
  pendingDistances: number[];
  /** 已播报的“通过第 N 个路口”数量。 */
  announcedPasses: number;
  /** 前缀是否已真正开始播报；未确认时不得播“通过第 N 个路口”。 */
  prefixConfirmed: boolean;
}

export interface NavigationVoiceState {
  actionKey?: string;
  lastRemainingSeconds?: number;
  /** Only remember an accepted guidance prompt. Suppressed early reminders may retry at near. */
  guidedActionKey?: string;
  legIndex: number;
  passedActionKeys: Set<string>;
  /** 已并入前一动作播报的后续动作 60 秒早提醒，避免同一动作在近播报时重复。 */
  mergedEarlyActionKeys: Set<string>;
  /**
   * 详细档路口计数状态：前缀（“在道路尽头/在第 X 个路口”）已播后，
   * 记录还需依次播报的通过路口距离（按行驶顺序，远→近）。
   */
  junctionSequence?: NavigationJunctionSequence;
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
  /** 详细档路口前缀；只有它真正开始播报后才确认本轮“通过第 N 个路口”。 */
  junctionPrefix?: boolean;
  /** 路口前缀/通过路口提示应优先播报，避免被早期提醒或普通播报压掉。 */
  priority?: boolean;
  guidedActionKey?: string;
}

/**
 * 由组件在路口前缀**真正开始播报**后调用。
 * 未确认前缀时，后续即使跨过路口也不会播“通过第 N 个路口”，避免没听到前缀却只听到通过提示。
 */
export function confirmNavigationVoicePrompt(
  state: NavigationVoiceState,
  prompt: NavigationVoicePrompt,
): void {
  if (prompt.guidedActionKey && prompt.guidedActionKey === state.actionKey)
    state.guidedActionKey = prompt.guidedActionKey;
  if (!prompt.junctionPrefix || !state.junctionSequence) return;
  state.junctionSequence.prefixConfirmed = true;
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

/** 当前应用语言下允许选择的语音语言；不匹配时退回跟随语言设定（英文界面回退见 getDefaultNavigationVoiceLanguage）。 */
export function normalizeNavigationVoiceLanguage(
  locale: LocaleCode,
  language: NavigationVoiceLanguage | undefined,
): NavigationVoiceLanguage {
  if (!language || language === 'auto') return 'auto';
  if (locale === 'en') {
    return language === 'zh-CN' || language === 'en-US' || language === 'en-GB' ? language : 'auto';
  }
  return language === 'zh-CN' || language === 'zh-TW' || language === 'yue-HK' ? language : 'auto';
}

/**
 * 「更多」里某个应用语言可展示的全部语音语言选项。
 * 英文界面明确区分“普通话 TTS（默认，拼音地名更准）”和英文音色，不再用“跟随”隐式强制普通话；
 * 中文界面保留中文变体（关闭大模型 TTS 时仍可用系统粤语音色）。
 */
export function getNavigationVoiceLanguageOptions(locale: LocaleCode): NavigationVoiceLanguage[] {
  if (locale === 'en') return ['zh-CN', 'en-US', 'en-GB'];
  if (locale === 'zh-Hant') return ['auto', 'zh-CN', 'yue-HK'];
  return ['auto', 'zh-TW', 'yue-HK'];
}

/**
 * 当前界面 + 可用选项下的默认语音语言。
 * 英文界面默认普通话（zh-CN），没有普通话选项时才按英语选项/首项回退；
 * 中文界面仍默认跟随。
 */
export function getDefaultNavigationVoiceLanguage(
  locale: LocaleCode,
  allowed?: readonly NavigationVoiceLanguage[],
): NavigationVoiceLanguage {
  const options =
    allowed && allowed.length > 0 ? allowed : getNavigationVoiceLanguageOptions(locale);
  if (locale === 'en') {
    for (const preferred of ['zh-CN', 'en-US', 'en-GB'] as const) {
      if (options.includes(preferred)) return preferred;
    }
    return options[0] ?? 'zh-CN';
  }
  return options.includes('auto') ? 'auto' : (options[0] ?? 'auto');
}

/**
 * 大模型 TTS 按语种切换（zh/yue/en），不能区分同语的地区变体
 * （zh-CN/zh-TW、en-US/en-GB）。开启大模型 TTS 后：
 * - 英文界面保留中文/英文两种语种选项（默认普通话），确保“普通话更准”可选；
 * - 中文界面保留「跟随」及服务商明确支持的粤语；当前 DeepSeek/MiMo 已不开放粤语，
 *   所以中文界面通常只剩「跟随」并由界面隐藏整组控件；
 * - 不再展示浏览器系统语音专用的同语地区变体，避免选了却无效。
 */
export function getAllowedNavigationVoiceLanguages(
  locale: LocaleCode,
  llmTtsLanguages?: readonly ('zh' | 'yue' | 'en')[],
): NavigationVoiceLanguage[] {
  const options = getNavigationVoiceLanguageOptions(locale);
  if (!llmTtsLanguages) return options;
  if (locale === 'en') {
    // 大模型 TTS 只按语种切换，英文界面收起 US/UK 地区变体，只保留一个 English 选项；
    // 普通话与英语都受支持时，用户可在两者间切换（默认普通话）。
    const allowed: NavigationVoiceLanguage[] = [];
    if (llmTtsLanguages.includes('zh')) allowed.push('zh-CN');
    if (llmTtsLanguages.includes('en')) allowed.push('en-US');
    return allowed;
  }
  return options.filter(
    (value) => value === 'auto' || (value === 'yue-HK' && llmTtsLanguages.includes('yue')),
  );
}

/**
 * 把偏好/已选语言解析成当前界面真正生效的语音语言。
 * - 选项仍可用时保留（如英文界面浏览器的 US/UK、中文界面的粤语）；
 * - 英文界面开启大模型 TTS 后 US/UK 地区变体收起，已选的 en-GB 自动落到 en-US（仍读英文）；
 * - 旧版英文 “跟随(auto)” 以及当前服务商不支持的选项，落到 getDefaultNavigationVoiceLanguage
 *   （英文默认普通话）。
 */
export function resolveEffectiveNavigationVoiceLanguage(
  locale: LocaleCode,
  language: NavigationVoiceLanguage | undefined,
  allowed: readonly NavigationVoiceLanguage[],
): NavigationVoiceLanguage {
  const normalized = normalizeNavigationVoiceLanguage(locale, language);
  if (allowed.includes(normalized)) return normalized;
  if (locale === 'en' && normalized === 'en-GB' && allowed.includes('en-US')) return 'en-US';
  return getDefaultNavigationVoiceLanguage(locale, allowed);
}

/** 大模型 TTS 中与当前界面选项对应的实验性语音语言（界面在这些选项后追加“实验”）。 */
export function getExperimentalNavigationVoiceLanguages(
  locale: LocaleCode,
  llmTtsExperimentalLanguages?: readonly ('zh' | 'yue' | 'en')[],
): NavigationVoiceLanguage[] {
  if (!llmTtsExperimentalLanguages?.includes('yue')) return [];
  return getNavigationVoiceLanguageOptions(locale).filter((value) => value === 'yue-HK');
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
  return selectNavigationVoiceForTarget(
    voices,
    resolveNavigationVoiceTarget(locale, options.language),
    options,
  );
}

/**
 * 英语播报里的拼音地名段（已换回汉字）使用：不经过界面语言的变体归一化，
 * 即使界面是英文也直接找普通话系统音色；找不到时返回 undefined（由调用方保持英文播报）。
 */
export function selectMandarinNavigationVoice<T extends NavigationVoiceCandidate>(
  voices: readonly T[],
  options: { offline?: boolean; gender?: NavigationVoiceGender } = {},
): T | undefined {
  // 只接受普通话/国语系音色，避免把粤语（zh-HK/yue）当普通话 TTS 使用。
  const mandarinVoices = voices.filter((voice) => {
    const lang = normalizeVoiceLanguage(voice.lang);
    return lang === 'zh' || /^zh-(?:cn|hans|sg|tw|hant)(?:-|$)/u.test(lang);
  });
  return selectNavigationVoiceForTarget(mandarinVoices, 'zh-CN', options);
}

function selectNavigationVoiceForTarget<T extends NavigationVoiceCandidate>(
  voices: readonly T[],
  target: NavigationVoiceTarget,
  options: { offline?: boolean; gender?: NavigationVoiceGender } = {},
): T | undefined {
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
    lastDistance: distance,
  };
}

/**
 * 详细档在首个被计数的非转弯路口前提前多少“真实秒”播报路口前缀。
 * 取 20s：比 15s 轮询周期略长，保证轮询相位不利时也至少有一次更新落在前缀窗口内。
 */
const JUNCTION_REMINDER_LEAD_SECONDS = 20;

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
   * 终点前连续两段及以上“无路段步行”（常见于穿过院落/楼栋出入口到达目的地）时，
   * 在进入最后纯步行段的瞬间播报到达附近并结束导航。实时与模拟一致：
   * POI 的几何中心常常只是区域中心，不适合继续导航到“真正终点”。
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
      return {
        key: `leg:${view.activeLegIndex}:arriveNearTail`,
        kind: 'transition',
        text: input.t(getArriveNearFinalKey(terminalWalk.side), { place: destinationLabel }),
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
    state.guidedActionKey = undefined;
    state.lastRemainingSeconds = remainingSeconds;
    state.mergedEarlyActionKeys.clear();
    state.junctionSequence = undefined;
    return undefined;
  }

  const previousRemaining = state.lastRemainingSeconds;
  state.lastRemainingSeconds = remainingSeconds;
  const guidance = voiceGuidance(next, view, input.density, state);
  const nearDue =
    previousRemaining !== undefined && previousRemaining > 10 + lag && remainingSeconds <= 10 + lag;
  const guidedNear = nearDue && Boolean(next.action.guidance) && input.density !== 'concise';

  /*
   * 详细档路口提示（“在道路尽头”与“在第 X 个路口”共用）：
   * - 还剩 1–2 个非转弯路口时开始计数（含转弯点共 2–3 个路口），所以“第 X 个路口”的
   *   X 不会超过 3，“通过第 N 个路口”最多到第 2 个；
   * - 首个被计数的路口前约 20 秒（覆盖 15s 轮询周期）播报一次前缀；详细档早期/预览提醒
   *   不提前重复道路尽头前缀，近提醒保留，避免大跳时完全漏掉前缀；
   * - 前缀播过后，按行驶顺序逐次报“通过第 N 个路口”；过最后一个路口报“通过第 N 个
   *   路口，前方路口请{动作}”。计数状态跨调用保存，15 秒轮询一次跨过多个路口时会在
   *   同一条播报里补齐（多个“通过第 N 个路口”分段）；但前缀之前已经经过的路口不进入
   *   本轮计数。
   * - 标准/简洁档不做这轮计数（道路尽头前缀仍按原行为保留）。
   */
  if (
    input.density === 'detailed' &&
    // 直行动作不使用“第 X 个路口”前缀，也不做通过路口计数；即使数据里残留了
    // 路口距离（如旧缓存/手工数据），也不在这里播报。
    next.action.kind !== 'straight' &&
    (next.action.instructionPrefixKind === 'intersection' ||
      next.action.instructionPrefixKind === 'roadEnd') &&
    next.action.intersectionDistancesToAction &&
    next.action.intersectionDistancesToAction.length >= 2
  ) {
    const junctionDistances = [...next.action.intersectionDistancesToAction].sort(
      (left, right) => left - right,
    );
    // 升序：离转弯点最近的在最前；非转弯路口要严格大于动作点本身。
    const nonTurnDistances = junctionDistances.filter((distanceToAction) => distanceToAction > 2.5);
    if (nonTurnDistances.length > 0) {
      const currentRemainingDistance = next.globalDistance - input.distance;
      const clause = next.action.baseLabel ?? next.action.label;
      const actionClause = guidance
        ? guidedInstruction(clause, next.action, guidance, input.t, {
            prefix: 'counted',
            near: guidedNear,
            short: false,
          })
        : clause;
      const existingSequence =
        state.junctionSequence?.actionKey === actionKey ? state.junctionSequence : undefined;

      if (existingSequence) {
        // 只有前缀已经真正开始播报（阶段确认）才报通过路口；前缀被回答/其他播报
        // 挤掉时宁可不报，避免用户只听到“通过第 N 个路口”却没听到第 X 个路口前缀。
        if (existingSequence.prefixConfirmed) {
          // 按行驶顺序（远 → 近）收集本次调用时已经跨过的通过路口。
          // 正常速度下每次只有一个；15s 轮询大跳跨过两个时合成一条播报，避免第二个在
          // 第一条还在播时被语音调度丢弃。
          const duePassNumbers: number[] = [];
          let nextPassIndex = existingSequence.announcedPasses;
          while (nextPassIndex < existingSequence.pendingDistances.length) {
            const nextDistance = existingSequence.pendingDistances[nextPassIndex]!;
            if (currentRemainingDistance >= nextDistance - 0.5) break;
            duePassNumbers.push(nextPassIndex + 1);
            nextPassIndex += 1;
          }
          if (duePassNumbers.length > 0) {
            existingSequence.announcedPasses = nextPassIndex;
            const lastPendingIndex = existingSequence.pendingDistances.length;
            const parts = duePassNumbers.map((passNumber) => {
              const isLast = passNumber === lastPendingIndex;
              if (!isLast) return input.t('map.navigation.voice.passFirst');
              return passNumber === 1
                ? input.t(
                    guidance?.signalized
                      ? 'map.navigation.guidance.signalAfterFirst'
                      : 'map.navigation.voice.passFirstTurnAhead',
                    { action: actionClause },
                  )
                : input.t(
                    guidance?.signalized
                      ? 'map.navigation.guidance.signalAfterSecond'
                      : 'map.navigation.voice.passSecondTurnAhead',
                    { action: actionClause },
                  );
            });
            const lastPassed = nextPassIndex === lastPendingIndex;
            // If a single fix crosses the final count and the near threshold, one cue must contain the turn.
            if (guidedNear && !lastPassed)
              parts.push(
                buildActionThresholdPrompt(
                  'near',
                  next,
                  view,
                  input.distance,
                  input.elapsedSeconds,
                  input.t,
                  true,
                  guidance,
                ).text,
              );
            const pass: NavigationVoicePrompt = {
              key: `${actionKey}:pass:${duePassNumbers.join('-')}`,
              kind: 'action',
              text: parts.join(' '),
              priority: true,
              ...(guidedNear ? { cue: 'near' as const } : {}),
              ...(guidance && (lastPassed || guidedNear) ? { guidedActionKey: actionKey } : {}),
            };
            return guidedNear ? mergeFollowingEarlyPrompt(state, input, next, 'near', pass) : pass;
          }
        }
      } else if (remainingSeconds > 10.5 && !guidedNear) {
        // 还没播前缀：只把仍在转弯点前方的非转弯路口纳入本轮，最多取最近 2 个。
        // distanceToAction 是“该路口到动作点”的距离：小于当前剩余距离才在前方。
        const aheadNonTurn = nonTurnDistances.filter(
          (distanceToAction) => distanceToAction <= currentRemainingDistance + 0.5,
        );
        if (aheadNonTurn.length >= 1 && aheadNonTurn.length <= 2) {
          // 行驶顺序：最远的先过；aheadNonTurn 升序，最后一个就是首个被计数的路口。
          const firstPassDistance = aheadNonTurn[aheadNonTurn.length - 1]!;
          const realSecondsToFirstPass =
            currentRemainingDistance > 0
              ? remainingSeconds *
                ((currentRemainingDistance - firstPassDistance) / currentRemainingDistance)
              : 0;
          if (realSecondsToFirstPass <= JUNCTION_REMINDER_LEAD_SECONDS) {
            state.junctionSequence = {
              actionKey,
              // 保留行驶顺序（远 → 近），供后续逐次补报。
              pendingDistances: [...aheadNonTurn].reverse(),
              announcedPasses: 0,
              prefixConfirmed: false,
            };
            return {
              key: `${actionKey}:prefix:${Math.round(firstPassDistance)}:${next.action.instructionPrefixKind}`,
              kind: 'action',
              text:
                next.action.instructionPrefixKind === 'roadEnd'
                  ? guidance?.signalized
                    ? input.t('map.navigation.guidance.endSignalTurn', { action: actionClause })
                    : input.t('map.navigation.voice.roadEndTurn', { action: actionClause })
                  : input.t(
                      guidance?.signalized
                        ? 'map.navigation.guidance.countedSignal'
                        : 'map.navigation.voice.junctionTurn',
                      {
                        action: actionClause,
                        count: aheadNonTurn.length + 1,
                      },
                    ),
              ...(guidance ? { guidedActionKey: actionKey } : {}),
              junctionPrefix: true,
              priority: true,
            };
          }
        }
      }
    }
  }

  // 普通阈值提醒仍要求剩余时间在减少；上面的路口计数已自行处理 15s 轮询一次跨多个路口
  // 后的补报，所以把单调性检查放在路口计数之后。
  if (previousRemaining === undefined || remainingSeconds >= previousRemaining) {
    return undefined;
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
    remainingSeconds <= 60 + lag ? guidance : undefined,
    Boolean(next.action.guidance && state.junctionSequence?.prefixConfirmed),
    threshold === 'near' && shortStraightThenTurn(input.index, next),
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
  state.junctionSequence = undefined;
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
  const shortPair = shortStraightThenTurn(input.index, current);
  if (shortPair && threshold !== 'near') return basePrompt;
  if (
    (!shortPair && input.density === 'concise') ||
    (threshold !== 'early' && threshold !== 'near')
  ) {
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

function getArriveNearFinalKey(
  side: 'left' | 'right' | undefined,
):
  | 'map.navigation.voice.arriveNearFinalLeft'
  | 'map.navigation.voice.arriveNearFinalRight'
  | 'map.navigation.voice.arriveNearFinal' {
  if (side === 'left') return 'map.navigation.voice.arriveNearFinalLeft';
  if (side === 'right') return 'map.navigation.voice.arriveNearFinalRight';
  return 'map.navigation.voice.arriveNearFinal';
}

/**
 * 判断目的地在当前行驶方向的左侧还是右侧（叉积约定 cross > 0 为右）。
 * 目的地几乎正对前进方向（例如 POI 中心正对道路、又没有大门位置）时返回 undefined，
 * 由文案省略“目的地在您X侧”；其余情况给出大致方向。
 */
function getDestinationSide(
  previousLeg: NavigationLegIndex | undefined,
  finalLeg: NavigationLegIndex,
): 'left' | 'right' | undefined {
  const tailSide = finalLeg.leg.trailingOffRoadWalk?.side;
  if (tailSide) return tailSide;
  const previousPoints = previousLeg?.leg.points ?? [];
  const currentPoints = finalLeg.leg.points ?? [];
  const destination = currentPoints.at(-1);
  const origin = previousPoints.at(-1) ?? currentPoints[0];
  if (!destination || !origin) return undefined;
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
  const travelDistance = Math.hypot(travelX, travelZ);
  if (travelDistance < 0.01) return undefined;
  const targetX = destination.x - origin.x;
  const targetZ = destination.z - origin.z;
  const targetDistance = Math.hypot(targetX, targetZ);
  const cross = travelX * targetZ - travelZ * targetX;
  const lateral = Math.abs(cross) / travelDistance;
  const lateralRatio = targetDistance > 0 ? lateral / targetDistance : 0;
  if (lateralRatio < 0.12) return undefined;
  return cross < 0 ? 'left' : 'right';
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
   * 就在进入这段纯步行段时播报到达附近并结束导航；实时/模拟一致。
   * 能判断大致方向时保留“目的地在您左/右侧”，目的地正对前方（无大门位置）时省略。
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
        text: input.t(getArriveNearFinalKey(side), { place: destinationLabel }),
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
  state?: NavigationVoiceState | null;
}): { cue?: 'near'; text: string; guidedActionKey?: string } | undefined {
  const { density, distance, elapsedSeconds, index, t } = input;
  const speed = Math.max(0.25, input.speed ?? 1);
  const view = getNavigationView(index, distance);
  const next = view.nextAction;
  if (!next) return undefined;
  const remainingSeconds = (next.globalElapsedSeconds - elapsedSeconds) / speed;
  const suppressIntersectionPrefix = density === 'detailed';
  const guidance = voiceGuidance(next, view, density, input.state);
  const short = shortStraightThenTurn(index, next);
  const immediate = (threshold: 'near' | 'early') =>
    buildActionThresholdPrompt(
      threshold,
      next,
      view,
      distance,
      elapsedSeconds,
      t,
      suppressIntersectionPrefix,
      guidance,
      Boolean(next.action.guidance && input.state?.junctionSequence?.prefixConfirmed),
      short && threshold === 'near',
    );
  if (remainingSeconds <= 10 + 0.5) {
    let { text } = immediate('near');
    const following = getFollowingAction(index, next);
    if (following && (density !== 'concise' || short)) {
      const gapSeconds = following.globalElapsedSeconds - next.globalElapsedSeconds;
      if (gapSeconds > 0 && gapSeconds <= 60) {
        const segmentDistance = getApproximateNavigationDistance(
          following.globalDistance - next.globalDistance,
        );
        text = `${stripTerminalPunctuation(text)}${t('map.navigation.voice.thenAction', {
          action: getNavigationActionInstructionLabel(following, distance, t, false),
          distance: segmentDistance,
        })}`;
      }
    }
    return { cue: 'near', text, ...(guidance ? { guidedActionKey: getActionKey(next) } : {}) };
  }
  if (density !== 'concise' && remainingSeconds <= 60 + 0.5) {
    return immediate('early');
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
  state?: NavigationVoiceState | null;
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
      ...(reminder.guidedActionKey ? { guidedActionKey: reminder.guidedActionKey } : {}),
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
    ...(reminder.guidedActionKey ? { guidedActionKey: reminder.guidedActionKey } : {}),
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

function voiceGuidance(
  next: NavigationActionIndex,
  view: ReturnType<typeof getNavigationView>,
  density: NavigationVoiceDensity,
  state?: NavigationVoiceState | null,
) {
  if (density === 'concise' || state?.guidedActionKey === getActionKey(next)) return undefined;
  return actionGuidance(next.action, view.leg.leg);
}

function shortStraightThenTurn(index: NavigationIndex, next: NavigationActionIndex) {
  if (next.action.kind !== 'straight' || !next.action.guidance) return false;
  const following = getFollowingAction(index, next);
  return Boolean(
    following &&
    following.legIndex === next.legIndex &&
    isTurnAction(following.action) &&
    following.action.kind !== 'straight' &&
    following.globalElapsedSeconds - next.globalElapsedSeconds > 0 &&
    following.globalElapsedSeconds - next.globalElapsedSeconds <= 25,
  );
}

function buildActionThresholdPrompt(
  threshold: 'near' | 'early' | 'preview' | 'continue',
  next: NavigationActionIndex,
  view: ReturnType<typeof getNavigationView>,
  currentDistance: number,
  currentElapsedSeconds: number,
  t: Translate,
  suppressIntersectionPrefix = false,
  guidance?: RouteNavigationGuidance,
  confirmedPrefix = false,
  short = false,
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
  const roadEnd = next.action.instructionPrefixKind === 'roadEnd';
  const suppressPrefix =
    confirmedPrefix ||
    (suppressIntersectionPrefix &&
      threshold !== 'near' &&
      hasDedicatedDetailedJunctionSequence(next.action));
  const combineEnd = roadEnd && !suppressPrefix && guidance?.signalized;
  const label =
    combineEnd || confirmedPrefix
      ? (next.action.baseLabel ?? next.action.label)
      : getNavigationActionInstructionLabel(next, currentDistance, t, suppressPrefix);
  const actionLabel = guidance
    ? guidedInstruction(label, next.action, guidance, t, {
        prefix: combineEnd ? 'roadEnd' : 'normal',
        near: threshold === 'near',
        short,
      })
    : label;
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
    ...(guidance ? { guidedActionKey: getActionKey(next) } : {}),
  };
}

/**
 * 语音里的动作文字：
 * - “在第 X 个路口”只在详细档的专用路口提示里播报一次，预览/早提醒/近提醒/合并提醒都不再重复；
 * - “在道路尽头”在标准/简洁档保留；详细档如果该动作还有可计数的路口（会由专用路口提示
 *   播“在道路尽头”并接管“通过第 N 个路口”），早期/近提醒先不重复前缀；
 * - 其余只播动作与路名。
 */
function getNavigationActionInstructionLabel(
  entry: NavigationActionIndex,
  _currentDistance: number,
  t: Translate,
  suppressDetailedPrefix = false,
): string {
  const action = entry.action;
  if (!action.baseLabel) return action.label;
  if (action.instructionPrefixKind === 'roadEnd') {
    if (suppressDetailedPrefix && hasDedicatedDetailedJunctionSequence(action)) {
      return action.baseLabel;
    }
    return `${t('map.navigation.action.prefix.roadEnd')}${action.baseLabel}`;
  }
  return action.baseLabel;
}

/** 详细档是否会对该动作播“在道路尽头 + 通过第 N 个路口 + 前方路口请…”的连续提示。 */
function hasDedicatedDetailedJunctionSequence(action: RouteNavigationAction): boolean {
  return (
    action.instructionPrefixKind === 'roadEnd' &&
    (action.intersectionDistancesToAction?.length ?? 0) >= 2
  );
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
