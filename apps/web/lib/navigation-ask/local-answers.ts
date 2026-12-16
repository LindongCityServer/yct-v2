import {
  resolveNavigationAskTranslator,
  type NavigationAskSnapshot,
  type NavigationAskTranslate,
  type NavigationAskVoiceMode,
} from './types';

export type NavigationAskLocalKind =
  'remaining' | 'next' | 'position' | 'offRoute' | 'destination' | 'voiceMode' | 'mode';

export type NavigationAskLocalResult =
  { matched: true; kind: NavigationAskLocalKind; text: string } | { matched: false };

export type NavigationAskPositionStatus =
  'simulated' | 'fresh' | 'delayed' | 'stale' | 'offline' | 'missing';

type GapKey =
  | 'navigationAsk.local.gap.remaining'
  | 'navigationAsk.local.gap.next'
  | 'navigationAsk.local.gap.position'
  | 'navigationAsk.local.gap.wrongWay';

/**
 * 定位「问的是导航状态」还是「问别的地点/路线/周边/帮助/动作」。
 * 只做保守的规则匹配：命中风险问题或含其他地点/路线规划意图时返回 `null`，交给模型。
 */
export function classifyNavigationAskQuestion(question: string): NavigationAskLocalKind | null {
  const q = normalizeQuestion(question);
  if (!q) {
    return null;
  }
  if (isNonLocalQuestion(q)) {
    return null;
  }
  if (mentionsForeignPlace(q)) {
    return null;
  }
  if (matchesVoiceMode(q)) {
    return 'voiceMode';
  }
  if (matchesOffRoute(q)) {
    return 'offRoute';
  }
  if (matchesPosition(q)) {
    return 'position';
  }
  if (matchesDestination(q)) {
    return 'destination';
  }
  if (matchesNext(q)) {
    return 'next';
  }
  if (matchesRemaining(q)) {
    return 'remaining';
  }
  if (matchesMode(q)) {
    return 'mode';
  }
  return null;
}

/**
 * 纯函数：用当前快照 + 翻译函数生成单句本地状态回答。
 * 不发起任何网络请求；未命中时返回 `{ matched: false }`，由调用方交给模型。
 */
export function answerNavigationAskLocally(
  question: string,
  snapshot: NavigationAskSnapshot,
  options: { t?: NavigationAskTranslate } = {},
): NavigationAskLocalResult {
  const kind = classifyNavigationAskQuestion(question);
  if (!kind) {
    return { matched: false };
  }
  const t = resolveNavigationAskTranslator(options.t);
  const text = buildAnswer(kind, snapshot, t).trim();
  if (!text) {
    return { matched: false };
  }
  return { matched: true, kind, text };
}

/** 供测试/调试：当前快照的位置新鲜度状态（模拟/实时/过期/离线/缺失）。 */
export function resolveNavigationAskPositionStatus(
  snapshot: NavigationAskSnapshot,
): NavigationAskPositionStatus {
  if (snapshot.simulated === true) {
    return 'simulated';
  }
  const position = snapshot.position;
  if (!position) {
    return 'missing';
  }
  if (position.presence === 'offline') {
    return 'offline';
  }
  if (position.stale === true) {
    return 'stale';
  }
  const age = toFiniteNumber(position.ageSeconds, Number.NaN);
  if (Number.isFinite(age)) {
    if (age > navigationAskStaleAfterSeconds) {
      return 'stale';
    }
    if (age > navigationAskDelayedAfterSeconds) {
      return 'delayed';
    }
  }
  return 'fresh';
}

/** 与设计 §3.2 一致：≤15s 新鲜，15–30s 警告，>30s 过期；离线立即不可用。 */
export const navigationAskDelayedAfterSeconds = 15;
export const navigationAskStaleAfterSeconds = 30;

// ---------------------------------------------------------------------------
// 匹配规则（中文简体/繁体共用大部分写法；英文另行匹配）
// ---------------------------------------------------------------------------

/** 明确不属于本地状态问答的问法：周边、路线信息、帮助/设置、动作请求、现实查询等。 */
const NON_LOCAL_PATTERNS: RegExp[] = [
  /附近|周边|周圍|周围|有什么|哪(?:儿|兒|裡|里)有|哪裡有|哪里有|最近|天气|天氣|施工|公告|停运|停運|末班|首班|班次|公交|地铁|地鐵|换乘|換乘|经过哪些|經過哪些|途经|途經|沿路|沿途|为什么推荐|為什麼推薦|推荐|推薦|更短|更快|其他路线|其他路線|别的路线|別的路线|别的路線|换路线|換路線|换一条|換一條|改目的地|改终点|改終點|改路线|改路線|重新规划|重新規劃|路线规划|路線規劃|退出导航|退出導航|结束导航|結束導航|帮助|幫助|使用说明|使用說明|音量|大声|小声|声音大|声音小|听不清|怎么用|怎麼用|怎么设置|怎麼設定|怎么调|怎麼調/,
  /(?:怎么|怎麼|如何)(?:关|關|开|開|调|調|改|换|換|切|暂停|暫停|继续|繼續|退出|结束|結束|关闭|關閉|打开|打開|设置|設定)/,
  /(?:把|將|将|帮我|幫我|请|請|给我|給我).{0,10}(?:关掉|關掉|关闭|關閉|打开|打開|开启|開啟|调成|調成|改成|换成|換成|静音|靜音|取消|暂停|暫停|继续|繼續|退出|结束|結束)/,
  /(?:播报|播報|语音|語音|声音|聲音).{0,4}(?:关掉|關掉|关闭|關閉|打开|打開|开启|開啟|调成|調成|改成|换成|換成|静音|靜音)(?!了吗|了嗎|了沒|了没|吗|嗎)/,
  /(?:关掉|關掉|关闭|關閉|打开|打開|开启|開啟|调成|調成|改成|换成|換成|静音|靜音)(?:播报|播報|语音|語音|声音|聲音|导航|導航|目的地|路线|路線)/,
  /(?:退出|结束|結束|停止|暂停|暫停).{0,4}导航|导航.{0,4}(?:退出|结束|結束|停止|暂停|暫停)/,
  /(?:这条|這條|这条|哪条|哪條|什么|什麼|其他|别的|別的)路线(?:怎么|怎麼|如何|经过|經過|规划|規劃|推荐|推薦|好走)?|路线(?:怎么走|怎麼走|怎么去|怎麼去|怎么规划|怎麼規劃|推荐|推薦|经过|經過)/,
  /\b(?:nearby|near me|around here|what(?:'s| is) (?:near|around)|weather|construction|notices?|bus|metro|subway|transfer|replan|reroute|re-route|change (?:the )?destination|new destination|alternat(?:e|ive) route|other route|shorter|faster|why (?:this|is this) route|mute|unmute|volume|loud|quiet|exit navigation|end navigation|stop navigation|pause navigation|resume navigation|help|settings?|voice settings|audio settings|how to|how (?:do|can|should) i (?:use|set|change|pause|exit|stop|replan))\b/i,
  /(?:turn|switch|shut)\b[^?]{0,20}\b(?:off|on|down|up)\b/i,
];

const VOICE_MODE_PATTERN =
  /(?:播报|播報|语音|語音|声音|聲音|朗读|朗讀|广播|廣播).{0,4}(?:关|關|开|開|状态|狀態|模式|密度|设置|設定|是|吗|嗎|没|沒|呢)/;

const OFF_ROUTE_PATTERN =
  /(?:走反|走錯|走错|走偏|偏航|偏离|偏離|绕远|繞遠|开错|開錯|方向对|方向對|方向错|方向錯|往回走|往回开|往回開|倒着走|掉头|掉頭|走错路|走錯路|是不是走反|是不是走錯|是不是走错)/;

const POSITION_PATTERN =
  /(?:我在哪|到哪(?:儿|兒|里|裡|了|啦|呀)?|走到哪|现在在哪|現在在哪|目前在哪|到哪条路|到哪條路|在哪条路|在哪條路|到哪站|到哪一站|到哪一帶|到哪一带)/;

const DESTINATION_PATTERN =
  /(?:终点在哪|終點在哪|目的地在哪|终点在什么|終點在什麼|目的地在什么|目的地在什麼|终点是哪里|終點是哪裡|目的地是哪里|目的地是哪裡|终点站是哪|終點站是哪|我的终点|我的終點)/;

const NEXT_PATTERN =
  /(?:下一段|下个路口|下一個路口|下一个路口|下個路口|下一步|接下来|接下來|往哪(?:拐|走|转|轉|開|开)|怎么走|怎麼走|如何走|怎么拐|怎麼拐|下个动作|下一個動作|下一动作|下一動作|怎么转弯|怎麼轉彎|该往哪|該往哪)/;

const REMAINING_PATTERN =
  /(?:(?:还有|還有|还要|還要|还剩|還剩|剩下|剩余|剩餘)(?:多远|多遠|多久|多长|多長|多少(?!个?(?:路口|红绿灯|紅綠燈|弯|彎|转弯|轉彎))|几(?!个?(?:路口|红绿灯|紅綠燈|弯|彎|转弯|轉彎))|幾(?!個?(?:路口|红绿灯|紅綠燈|弯|彎|轉彎)))|(?:还要|還要|要|需要|得).{0,4}(?:多久|多远|多遠|多长|多長)|多久(?:才|才能|能|可以)?到|什么时候(?:能|可以)?到|什麼時候(?:能|可以)?到|几点到|幾點到|(?:离|離|距|距离|距離).{0,8}(?:多远|多遠|多久|还有多久|還有?多久|还有多远|還有?多遠)|有多远|有多遠|还远吗|還遠嗎|要多久)/;

const MODE_PATTERN =
  /(?:(?:实时|實時|即时|即時|模拟|模擬).{0,4}(?:还是|還是|导航吗|導航嗎|模式)|是不是(?:实时|實時|即时|即時|模拟|模擬)|是(?:实时|實時|即时|即時|模拟|模擬)|(?:现在|現在|当前|當前|这|這|是).{0,4}(?:什么|什麼|哪种|哪種|哪个|哪個)模式)/;

const VOICE_MODE_QUESTION =
  /\b(?:voice|audio|sound|narration|speech|tts)\b[^?]{0,28}\b(?:on|off|enabled|disabled|muted|mode|status|setting|settings|is|are|still)\b/i;

const OFF_ROUTE_QUESTION =
  /\b(?:wrong\s+way|wrong\s+direction|going\s+the\s+wrong|going\s+back(?:wards?)?|am\s+i\s+going\s+back|off\s+(?:the\s+)?route|off-route|am\s+i\s+lost|did\s+i\s+(?:go|turn)\s+wrong|have\s+i\s+gone\s+wrong|deviated|is\s+this\s+the\s+right\s+way|am\s+i\s+heading\s+the\s+right\s+way|going\s+the\s+right\s+way|right\s+direction)\b/i;

const POSITION_QUESTION =
  /\b(?:where\s+am\s+i|where\s+are\s+we|what(?:'s| is)\s+my\s+(?:location|position)|where\s+have\s+i\s+(?:got|gotten)\s+to|how\s+far\s+along\s+am\s+i|which\s+road\s+am\s+i\s+on|what\s+road\s+am\s+i\s+on|am\s+i\s+(?:there|close|near)\b)/i;

const DESTINATION_QUESTION =
  /\b(?:where\s+is\s+(?:the\s+)?(?:destination|end|finish|goal)|where(?:'s| is)\s+(?:the\s+)?(?:destination|end|finish|goal)|how\s+far\s+(?:is|to)\s+(?:the\s+)?destination)\b/i;

const NEXT_QUESTION =
  /\b(?:next\s+(?:turn|step|maneuver|move|instruction|road|section|thing)|what(?:'s| is)\s+next|where\s+(?:do|should)\s+i\s+turn|which\s+way(?:\s+(?:do|should)\s+i\s+(?:go|turn))?|what\s+(?:should|do)\s+i\s+do\s+next|do\s+i\s+(?:turn|go)\s+(?:left|right|straight)|turn\s+(?:left|right)\s+(?:here|now|next)|how\s+(?:do|should)\s+i\s+(?:get|go)\s+(?:there|to\s+(?:the\s+)?(?:destination|end)))\b/i;

const REMAINING_QUESTION =
  /\b(?:how\s+(?:far|long|much\s+(?:longer|further|farther|left))|how\s+much\s+(?:time|distance)(?:\s+is)?\s+(?:left|remaining|to\s+go)|how\s+many\s+(?:blocks|minutes?|meters?|metres?)\s+(?:left|remain|remaining|to\s+go)|remaining\s+(?:distance|time|blocks|minutes?)|distance\s+(?:left|remaining)|time\s+(?:left|remaining)|when\s+(?:will|do|should)\s+(?:i|we)\s+(?:arrive|get\s+there)|are\s+we\s+there\s+yet|how\s+long\s+(?:until|till|to)\b|eta)\b/i;

const MODE_QUESTION =
  /\b(?:live\s+or\s+(?:simulated|simulation)|is\s+(?:this|it)\s+(?:a\s+)?(?:live|simulated|simulation)|simulated\s+(?:mode|navigation)|real[\s-]?time\s+(?:mode|navigation)|am\s+i\s+(?:in\s+)?(?:live|simulated))\b/i;

function matchesVoiceMode(question: string): boolean {
  return VOICE_MODE_PATTERN.test(question) || VOICE_MODE_QUESTION.test(question);
}
function matchesOffRoute(question: string): boolean {
  return OFF_ROUTE_PATTERN.test(question) || OFF_ROUTE_QUESTION.test(question);
}
function matchesPosition(question: string): boolean {
  return POSITION_PATTERN.test(question) || POSITION_QUESTION.test(question);
}
function matchesDestination(question: string): boolean {
  return DESTINATION_PATTERN.test(question) || DESTINATION_QUESTION.test(question);
}
function matchesNext(question: string): boolean {
  return NEXT_PATTERN.test(question) || NEXT_QUESTION.test(question);
}
function matchesRemaining(question: string): boolean {
  return REMAINING_PATTERN.test(question) || REMAINING_QUESTION.test(question);
}
function matchesMode(question: string): boolean {
  return MODE_PATTERN.test(question) || MODE_QUESTION.test(question);
}

function isNonLocalQuestion(question: string): boolean {
  return NON_LOCAL_PATTERNS.some((pattern) => pattern.test(question));
}

// ---------------------------------------------------------------------------
// 「含其他地点/路线规划意图」守卫：保守地交给模型
// ---------------------------------------------------------------------------

/**
 * 允许出现在地点前的引导词/虚词。剥掉它们后仍有具体地名（如「临东站」「雨城大学」），
 * 就认为问的是别的地点/路线，不本地回答。
 */
const LEAD_TOKENS = [
  '导航到',
  '導航到',
  '带我去',
  '帶我去',
  '从当前位置',
  '從當前位置',
  '当前位置',
  '當前位置',
  '接下来',
  '接下來',
  '请问',
  '請問',
  '现在',
  '現在',
  '我们',
  '我們',
  '这里',
  '這裡',
  '这个',
  '這個',
  '那个',
  '那個',
  '就是',
  '应该',
  '應該',
  '需要',
  '继续',
  '繼續',
  '一直',
  '一下',
  '导航',
  '導航',
  '实时',
  '實時',
  '模拟',
  '模擬',
  '路线',
  '路線',
  '终点站',
  '終點站',
  '终点',
  '終點',
  '目的地',
  '附近',
  '前面',
  '前方',
  '后面',
  '後面',
  '刚才',
  '剛才',
  '当前',
  '當前',
  '距离',
  '距離',
  '什么地方',
  '什麼地方',
  '哪条路',
  '哪條路',
  '哪一站',
  '哪一带',
  '哪一帶',
  '哪里',
  '哪裡',
  '哪儿',
  '哪兒',
  '哪了',
  '那么',
  '那麼',
  '然后',
  '然後',
  '接着',
  '接著',
  '去往',
  '前往',
  '从',
  '從',
  '至',
  '离',
  '離',
  '距',
  '那',
  '这',
  '這',
  '该',
  '該',
  '要',
  '我',
  '下',
  '一',
  '个',
  '個',
  '段',
  '路口',
  '步',
  '站',
  '路',
  '的',
  '走',
  '是',
  '在',
  '有',
  '还',
  '還',
  '先',
  '再',
  '就',
  '问',
  '問',
  '请',
  '請',
  '呢',
  '吧',
  '啊',
  '了',
  '哪',
  '去',
  '到',
  '往',
  '条',
  '條',
  '拐弯',
  '转弯',
  '轉彎',
  '拐',
  '转',
  '轉',
  '旁',
  '上',
  '中',
  '里',
  '裡',
].sort((left, right) => right.length - left.length);

const QUESTION_SUFFIX =
  '还有多远|還有?多遠|还有多久|還有?多久|还要多久|還要多久|有多远|有多遠|有多久|要多久|多远|多遠|多久|怎么走|怎麼走|怎么去|怎麼去|怎么坐|怎麼坐|如何走|如何前往|往哪走|往哪拐|往哪转|往哪轉|的路线|的路線';

const CHINESE_FOREIGN_PLACE_PATTERNS: RegExp[] = [
  // 去/到/往/导航到 + 地点（后面跟距离/路线问法，或位于句尾）
  new RegExp(
    `(?:去|到|往|前往|去往|导航到|带我去)([^，。！？,.!?\\s]{1,18}?)(?=${QUESTION_SUFFIX}|$)`,
    'g',
  ),
  // 从 X 到/去/往 Y
  /(?:从|從)([^，。！？,.!?\s]{1,16}?)(?:到|去|往|至|前往)([^，。！？,.!?\s]{1,16}?)(?=[，。！？,.!?吗嗎]|还有|還有|多|怎|如何|$)/g,
  // X + 怎么走/有多远/要多久…（句首或标点后）
  /(?:^|[，。！？,.!?])\s*([^，。！？,.!?\s]{1,20}?)(?=怎么走|怎麼走|怎么去|怎麼去|如何走|如何前往|有多远|有多遠|有多久|要多久|往哪走|往哪拐|往哪转|往哪轉)/g,
  // X + 还有/多远/多久
  /(?:^|[，。！？,.!?])\s*([^，。！？,.!?\s]{1,20}?)(?=还有|還有|还要|還要|多远|多遠|多久)/g,
];

const ENGLISH_GENERIC_PLACE =
  /^(?:it|here|there|the\s+(?:destination|end|finish|goal|route|next\s+(?:turn|step|maneuver|action|road)|turn)|destination|end|finish|goal|route|next\s+(?:turn|step|maneuver|action|road)|we\s+arrive|i\s+arrive|we\s+get\s+there|i\s+get\s+there|get\s+there|arrive|go)$/i;

const ENGLISH_FOREIGN_PLACE_PATTERNS: RegExp[] = [
  /\bhow\s+far\s+(?:is|to|from|until|till)\s+([^?.,!]{1,48})/gi,
  /\bhow\s+long\s+(?:to|until|till)\s+([^?.,!]{1,48})/gi,
  /\b(?:distance|time)\s+(?:to|until|till)\s+([^?.,!]{1,48})/gi,
];

function mentionsForeignPlace(question: string): boolean {
  for (const pattern of CHINESE_FOREIGN_PLACE_PATTERNS) {
    for (const match of question.matchAll(pattern)) {
      const places = match
        .slice(1)
        .filter((item): item is string => typeof item === 'string' && item.length > 0);
      for (const place of places) {
        const rest = stripAllowedLead(place);
        if (rest) {
          return true;
        }
      }
    }
  }

  for (const pattern of ENGLISH_FOREIGN_PLACE_PATTERNS) {
    for (const match of question.matchAll(pattern)) {
      const raw = match[1]?.trim() ?? '';
      if (raw && !isGenericEnglishPlace(raw)) {
        return true;
      }
    }
  }

  return false;
}

function stripAllowedLead(value: string): string {
  let rest = value.trim();
  let changed = true;
  while (rest && changed) {
    changed = false;
    for (const token of LEAD_TOKENS) {
      if (rest.startsWith(token)) {
        rest = rest.slice(token.length).trim();
        changed = true;
        break;
      }
    }
  }
  return rest;
}

function isGenericEnglishPlace(raw: string): boolean {
  const phrase = raw
    .toLowerCase()
    .replace(/[?!.]+$/g, '')
    .replace(/\s+from\s+(?:here|my location|my position|the start|the origin)$/i, '')
    .replace(/\s+(?:away|left)$/i, '')
    .trim();
  return ENGLISH_GENERIC_PLACE.test(phrase);
}

// ---------------------------------------------------------------------------
// 本地答案生成
// ---------------------------------------------------------------------------

function buildAnswer(
  kind: NavigationAskLocalKind,
  snapshot: NavigationAskSnapshot,
  t: NavigationAskTranslate,
): string {
  switch (kind) {
    case 'remaining':
      return buildRemaining(snapshot, t);
    case 'next':
      return buildNext(snapshot, t);
    case 'position':
      return buildPosition(snapshot, t);
    case 'offRoute':
      return buildOffRoute(snapshot, t);
    case 'destination':
      return buildDestination(snapshot, t);
    case 'voiceMode':
      return buildVoiceMode(snapshot, t);
    case 'mode':
      return buildMode(snapshot, t);
    default:
      return '';
  }
}

function buildRemaining(snapshot: NavigationAskSnapshot, t: NavigationAskTranslate): string {
  const simulated = snapshot.simulated === true;
  if (snapshot.phase === 'arrived') {
    return t(simulated ? 'navigationAsk.local.arrivedSimulated' : 'navigationAsk.local.arrived');
  }
  if (snapshot.phase === 'prepare') {
    return t(
      simulated
        ? 'navigationAsk.local.remaining.prepareSimulated'
        : 'navigationAsk.local.remaining.prepare',
      {
        distance: blocks(snapshot.progress?.totalDistance),
        minutes: minutes(snapshot.progress?.remainingMinutes),
      },
    );
  }
  if (simulated) {
    return t('navigationAsk.local.remaining.simulated', {
      distance: blocks(snapshot.progress?.remainingDistance),
      minutes: minutes(snapshot.progress?.remainingMinutes),
    });
  }
  const gap = buildGapAnswer(snapshot, t, 'navigationAsk.local.gap.remaining');
  if (gap) {
    return gap;
  }
  return joinFreshness(
    t('navigationAsk.local.remaining.live', {
      distance: blocks(snapshot.progress?.remainingDistance),
      minutes: minutes(snapshot.progress?.remainingMinutes),
    }),
    snapshot,
    t,
  );
}

function buildNext(snapshot: NavigationAskSnapshot, t: NavigationAskTranslate): string {
  const simulated = snapshot.simulated === true;
  if (snapshot.phase === 'arrived') {
    return t(simulated ? 'navigationAsk.local.arrivedSimulated' : 'navigationAsk.local.arrived');
  }
  const nextLabel = snapshot.nextAction?.label?.trim() ?? '';
  const nextDistance = blocks(snapshot.nextAction?.distance);
  const followingLabel = snapshot.nextAction?.followingLabel?.trim() ?? '';
  const followingDistanceRaw = snapshot.nextAction?.followingDistance;
  const hasFollowing =
    Boolean(followingLabel) &&
    typeof followingDistanceRaw === 'number' &&
    Number.isFinite(followingDistanceRaw);
  const followingDistance = blocks(followingDistanceRaw);
  const offRouteDistance = toFiniteNumber(snapshot.offRoute?.distance, 0);
  const suspectedWrongWay = snapshot.offRoute?.suspectedWrongWay === true;

  if (snapshot.phase === 'prepare') {
    if (!nextLabel) {
      return t(
        simulated ? 'navigationAsk.local.next.noneSimulated' : 'navigationAsk.local.next.none',
      );
    }
    return t(
      simulated ? 'navigationAsk.local.next.prepareSimulated' : 'navigationAsk.local.next.prepare',
      { distance: nextDistance, label: nextLabel },
    );
  }

  if (simulated) {
    if (offRouteDistance > 0) {
      return t('navigationAsk.local.next.offRouteSimulated', {
        distance: blocks(offRouteDistance),
      });
    }
    if (!nextLabel) {
      return t('navigationAsk.local.next.noneSimulated');
    }
    return t(
      hasFollowing
        ? 'navigationAsk.local.next.simulatedFollowing'
        : 'navigationAsk.local.next.simulated',
      {
        distance: nextDistance,
        label: nextLabel,
        followingDistance,
        followingLabel,
      },
    );
  }

  // 过期/离线/无位置时不基于旧位置给转向建议。
  const gap = buildGapAnswer(snapshot, t, 'navigationAsk.local.gap.next');
  if (gap) {
    return gap;
  }

  if (offRouteDistance > 0) {
    return suspectedWrongWay
      ? t('navigationAsk.local.next.offRouteWrongWay', { distance: blocks(offRouteDistance) })
      : t('navigationAsk.local.next.offRoute', { distance: blocks(offRouteDistance) });
  }

  if (!nextLabel) {
    return t('navigationAsk.local.next.none');
  }
  const base = hasFollowing
    ? t('navigationAsk.local.next.liveFollowing', {
        distance: nextDistance,
        label: nextLabel,
        followingDistance,
        followingLabel,
      })
    : t('navigationAsk.local.next.live', { distance: nextDistance, label: nextLabel });
  return joinFreshness(base, snapshot, t);
}

function buildPosition(snapshot: NavigationAskSnapshot, t: NavigationAskTranslate): string {
  const simulated = snapshot.simulated === true;
  const origin = snapshot.origin?.label?.trim() || t('navigationAsk.local.unknownOrigin');
  const destination = snapshot.destination?.label?.trim() || t('navigationAsk.local.unknownPlace');
  if (snapshot.phase === 'prepare') {
    return t(
      simulated
        ? 'navigationAsk.local.position.prepareSimulated'
        : 'navigationAsk.local.position.prepare',
      { origin },
    );
  }
  if (snapshot.phase === 'arrived') {
    return t(
      simulated
        ? 'navigationAsk.local.position.arrivedSimulated'
        : 'navigationAsk.local.position.arrived',
      { destination },
    );
  }
  const distance = blocks(snapshot.progress?.remainingDistance);
  const mins = minutes(snapshot.progress?.remainingMinutes);
  if (simulated) {
    return t('navigationAsk.local.position.simulated', { distance, minutes: mins });
  }
  const gap = buildGapAnswer(snapshot, t, 'navigationAsk.local.gap.position');
  if (gap) {
    return gap;
  }
  const offRouteDistance = toFiniteNumber(snapshot.offRoute?.distance, 0);
  const road = snapshot.currentRoadLabel?.trim() ?? '';
  let base: string;
  if (offRouteDistance > 0) {
    base = t('navigationAsk.local.position.offRoute', {
      offRouteDistance: blocks(offRouteDistance),
      distance,
      minutes: mins,
    });
  } else if (road) {
    base = t('navigationAsk.local.position.road', { road, distance, minutes: mins });
  } else {
    base = t('navigationAsk.local.position.noRoad', { destination, distance, minutes: mins });
  }
  return joinFreshness(base, snapshot, t);
}

function buildDestination(snapshot: NavigationAskSnapshot, t: NavigationAskTranslate): string {
  const simulated = snapshot.simulated === true;
  const destination = snapshot.destination?.label?.trim() || t('navigationAsk.local.unknownPlace');
  const totalDistance = blocks(snapshot.progress?.totalDistance);
  const totalMinutes = minutes(snapshot.progress?.remainingMinutes);
  if (snapshot.phase === 'arrived') {
    return t(
      simulated
        ? 'navigationAsk.local.destination.arrivedSimulated'
        : 'navigationAsk.local.destination.arrived',
      { destination },
    );
  }
  if (snapshot.phase === 'prepare') {
    return t(
      simulated
        ? 'navigationAsk.local.destination.prepareSimulated'
        : 'navigationAsk.local.destination.prepare',
      { destination, distance: totalDistance, minutes: totalMinutes },
    );
  }
  const distance = blocks(snapshot.progress?.remainingDistance);
  if (simulated) {
    return t('navigationAsk.local.destination.simulated', { destination, distance });
  }
  // 终点名称不依赖位置，始终先告诉用户；位置过期/离线/缺失时再说明无法估算距离。
  const status = resolveNavigationAskPositionStatus(snapshot);
  if (status === 'stale') {
    const age = snapshot.position?.ageSeconds;
    if (typeof age === 'number' && Number.isFinite(age)) {
      return t('navigationAsk.local.destination.stale', {
        destination,
        seconds: Math.max(0, Math.round(age)),
      });
    }
    return t('navigationAsk.local.destination.staleNoAge', { destination });
  }
  if (status === 'offline') {
    return t('navigationAsk.local.destination.offline', { destination });
  }
  if (status === 'missing') {
    return t('navigationAsk.local.destination.noPosition', { destination });
  }
  const offRouteDistance = toFiniteNumber(snapshot.offRoute?.distance, 0);
  if (offRouteDistance > 0) {
    return joinFreshness(
      t('navigationAsk.local.destination.liveOffRoute', {
        destination,
        distance,
        offRouteDistance: blocks(offRouteDistance),
      }),
      snapshot,
      t,
    );
  }
  return joinFreshness(
    t('navigationAsk.local.destination.live', {
      destination,
      distance,
      minutes: minutes(snapshot.progress?.remainingMinutes),
    }),
    snapshot,
    t,
  );
}

function buildOffRoute(snapshot: NavigationAskSnapshot, t: NavigationAskTranslate): string {
  const simulated = snapshot.simulated === true;
  if (snapshot.phase === 'prepare') {
    return t(
      simulated
        ? 'navigationAsk.local.wrongWay.prepareSimulated'
        : 'navigationAsk.local.wrongWay.prepare',
    );
  }
  if (snapshot.phase === 'arrived') {
    return t(simulated ? 'navigationAsk.local.arrivedSimulated' : 'navigationAsk.local.arrived');
  }
  const offRouteDistance = toFiniteNumber(snapshot.offRoute?.distance, 0);
  const suspectedWrongWay = snapshot.offRoute?.suspectedWrongWay === true;
  if (simulated) {
    if (offRouteDistance > 0) {
      return t('navigationAsk.local.wrongWay.simulatedOffRoute', {
        distance: blocks(offRouteDistance),
      });
    }
    return t('navigationAsk.local.wrongWay.simulated');
  }
  const gap = buildGapAnswer(snapshot, t, 'navigationAsk.local.gap.wrongWay');
  if (gap) {
    return gap;
  }
  if (offRouteDistance > 0) {
    return suspectedWrongWay
      ? t('navigationAsk.local.wrongWay.offRouteSuspected', {
          distance: blocks(offRouteDistance),
        })
      : t('navigationAsk.local.wrongWay.offRoute', { distance: blocks(offRouteDistance) });
  }
  if (suspectedWrongWay) {
    return t('navigationAsk.local.wrongWay.suspected');
  }
  return t('navigationAsk.local.wrongWay.normal');
}

function buildVoiceMode(snapshot: NavigationAskSnapshot, t: NavigationAskTranslate): string {
  const voice = t(voiceLabelKey(snapshot.voiceMode));
  return snapshot.simulated === true
    ? t('navigationAsk.local.voiceMode.simulated', { voice })
    : t('navigationAsk.local.voiceMode', { voice });
}

function buildMode(snapshot: NavigationAskSnapshot, t: NavigationAskTranslate): string {
  const simulated = snapshot.simulated === true;
  const mode = t(snapshot.mode === 'taxi' ? 'navigationAsk.mode.taxi' : 'navigationAsk.mode.walk');
  if (snapshot.phase === 'prepare') {
    return t(
      simulated ? 'navigationAsk.local.mode.prepareSimulated' : 'navigationAsk.local.mode.prepare',
      { mode },
    );
  }
  return t(simulated ? 'navigationAsk.local.mode.simulated' : 'navigationAsk.local.mode.live', {
    mode,
  });
}

// ---------------------------------------------------------------------------
// 共用片段
// ---------------------------------------------------------------------------

/**
 * 实时模式下位置过期/离线/缺失时的保守回答（不估算、不给转向建议）。
 * 模拟模式不走这里（本地答案必须带「模拟」）。
 */
function buildGapAnswer(
  snapshot: NavigationAskSnapshot,
  t: NavigationAskTranslate,
  gapKey: GapKey,
): string | null {
  const status = resolveNavigationAskPositionStatus(snapshot);
  const action = t(gapKey);
  if (status === 'stale') {
    const age = snapshot.position?.ageSeconds;
    if (typeof age === 'number' && Number.isFinite(age)) {
      return t('navigationAsk.local.stale', {
        seconds: Math.max(0, Math.round(age)),
        action,
      });
    }
    return t('navigationAsk.local.staleNoAge', { action });
  }
  if (status === 'offline') {
    return t('navigationAsk.local.offline', { action });
  }
  if (status === 'missing') {
    return t('navigationAsk.local.noPosition', { action });
  }
  return null;
}

/** 拼上「位置更新于 X 秒前」；过期/离线/模拟不走这里。 */
function joinFreshness(
  base: string,
  snapshot: NavigationAskSnapshot,
  t: NavigationAskTranslate,
): string {
  const suffix = buildFreshnessSuffix(snapshot, t);
  const separator = t('navigationAsk.local.separator');
  const period = t('navigationAsk.local.period');
  if (!suffix) {
    return `${base}${period}`;
  }
  return `${base}${separator}${suffix}${period}`;
}

function buildFreshnessSuffix(snapshot: NavigationAskSnapshot, t: NavigationAskTranslate): string {
  const age = snapshot.position?.ageSeconds;
  if (typeof age !== 'number' || !Number.isFinite(age)) {
    return '';
  }
  const seconds = Math.max(0, Math.round(age));
  if (seconds <= 1) {
    return t('navigationAsk.local.freshness.recent');
  }
  if (seconds > navigationAskDelayedAfterSeconds) {
    return t('navigationAsk.local.freshness.delayed', { seconds });
  }
  return t('navigationAsk.local.freshness.updated', { seconds });
}

function voiceLabelKey(
  mode: NavigationAskVoiceMode,
): `navigationAsk.voice.${NavigationAskVoiceMode}` {
  switch (mode) {
    case 'off':
      return 'navigationAsk.voice.off';
    case 'concise':
      return 'navigationAsk.voice.concise';
    case 'detailed':
      return 'navigationAsk.voice.detailed';
    case 'standard':
    default:
      return 'navigationAsk.voice.standard';
  }
}

// ---------------------------------------------------------------------------
// 数值/文本小工具
// ---------------------------------------------------------------------------

function normalizeQuestion(question: string): string {
  return question
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function blocks(value: unknown): number {
  return Math.max(0, Math.round(toFiniteNumber(value, 0)));
}

function minutes(value: unknown): number {
  return Math.max(1, Math.round(toFiniteNumber(value, 0)));
}

function toFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
