import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssistantVoiceError } from '../../apps/web/lib/client-assistant-voice';
import { createTranslator } from '../../apps/web/lib/i18n-catalog';
import {
  answerNavigationAskLocally,
  classifyNavigationAskQuestion,
  resolveNavigationAskPositionStatus,
} from '../../apps/web/lib/navigation-ask/local-answers';
import {
  buildNavigationAskChatRequest,
  buildNavigationAskFailure,
  buildNavigationAskFailureActions,
  consumeNavigationAskStream,
  createNavigationAskSseParser,
  extractNavigationAskCompletedSentence,
  extractNavigationAskSentence,
  mapNavigationAskChatException,
  mapNavigationAskChatHttpError,
  mapNavigationAskStreamError,
  mapNavigationAskVoiceError,
  navigationAskAnswerMaxChars,
  navigationAskEnglishAnswerMaxChars,
  navigationAskFailureMessageKey,
  parseNavigationAskSseBlock,
  resolveNavigationAskAnswerMaxChars,
  resolveNavigationAskVoiceConfig,
  selectNavigationAskRuntime,
  type NavigationAskFailureCode,
} from '../../apps/web/lib/navigation-ask/request';
import {
  decideNavigationAskRelease,
  isNavigationAskRecordingTooShort,
  navigationAskAnswerAutoDismissMs,
  navigationAskErrorAutoDismissMs,
  navigationAskHoldDurationMs,
  navigationAskLongPressMoveTolerancePx,
  navigationAskReminderDurationMs,
  navigationAskReminderFirstDelayMs,
} from '../../apps/web/lib/navigation-ask/press';
import {
  navigationAskCues,
  resolveNavigationAskCueKind,
} from '../../apps/web/lib/navigation-ask/cues';
import {
  isNavigationAskGesturePending,
  navigationAskGestureStartEventName,
  setNavigationAskGesturePending,
} from '../../apps/web/lib/navigation-ask/gesture';
import {
  canStartNavigationAskSpeech,
  decideNavigationAskPromptDuringAnswer,
  estimateNavigationAskSpeechSeconds,
  splitNavigationAskAnswerSentences,
} from '../../apps/web/lib/navigation-ask/speech';
import {
  splitNavigationSpeechChunks,
  verbalizeNavigationSpeechNumbers,
} from '../../apps/web/lib/navigation-ask/speech-text';
import {
  defaultAssistantMaxTokens,
  defaultAssistantStreamTimeoutMs,
  isGlmForcedThinkingModel,
  navigationFastAnswerMaxTokens,
  navigationFastAnswerTimeoutMs,
  navigationFastGlmFallbackModel,
  resolveAssistantAnswerBudget,
  resolveFastNavigationModel,
} from '../../apps/web/lib/assistant/fast-answer';
import {
  buildNavigationAskContextKey,
  buildNavigationAskPageContext,
  buildNavigationAskSearchParam,
  type NavigationAskPosition,
  type NavigationAskSnapshot,
} from '../../apps/web/lib/navigation-ask/types';

const tZh = createTranslator('zh-CN');
const tHant = createTranslator('zh-Hant');
const tEn = createTranslator('en');

function livePosition(overrides: Partial<NavigationAskPosition> = {}): NavigationAskPosition {
  return {
    x: 100,
    z: 200,
    observedAt: '2026-12-15T15:00:00.000Z',
    ageSeconds: 3,
    presence: 'online',
    stale: false,
    source: 'live',
    ...overrides,
  };
}

function liveSnapshot(overrides: Partial<NavigationAskSnapshot> = {}): NavigationAskSnapshot {
  return {
    phase: 'running',
    simulated: false,
    mode: 'walk',
    optionId: 'option-1',
    title: '步行 · 从当前位置到临东站',
    summary: '全程约 1.2 公里 · 约 18 分钟',
    roadLabels: ['中山路', '临东路'],
    origin: { label: '当前位置', coordinate: [10, 20] },
    destination: { label: '临东站', coordinate: [100, 200] },
    progress: {
      distance: 880,
      totalDistance: 1200,
      remainingDistance: 320,
      remainingMinutes: 5,
      legIndex: 0,
      legCount: 1,
      stepIndex: 2,
      stepCount: 8,
    },
    nextAction: {
      label: '左转进入中山路',
      roadLabel: '中山路',
      distance: 30,
      followingLabel: '到达临东站',
      followingDistance: 80,
    },
    voiceMode: 'standard',
    currentRoadLabel: '中山路',
    position: livePosition(),
    ...overrides,
  };
}

function simulatedSnapshot(overrides: Partial<NavigationAskSnapshot> = {}): NavigationAskSnapshot {
  return liveSnapshot({
    simulated: true,
    position: livePosition({ source: 'simulated' }),
    ...overrides,
  });
}

function answer(question: string, snapshot: NavigationAskSnapshot, t = tZh) {
  const result = answerNavigationAskLocally(question, snapshot, { t });
  assert.equal(result.matched, true, `期望本地命中：${question}`);
  if (!result.matched) {
    throw new Error('unreachable');
  }
  return result;
}

// ---------------------------------------------------------------------------
// 1. 规则匹配
// ---------------------------------------------------------------------------

test('本地状态问答：中文/繁体/英文状态问句命中', () => {
  const cases: Array<[string, string]> = [
    ['还有多远', 'remaining'],
    ['还有多久能到', 'remaining'],
    ['还要多久', 'remaining'],
    ['还要走多久', 'remaining'],
    ['离终点还有多远', 'remaining'],
    ['到终点还有多远', 'remaining'],
    ['还有几分钟', 'remaining'],
    ['要多久', 'remaining'],
    ['多久能到', 'remaining'],
    ['多久才能到', 'remaining'],
    ['还有多长时间', 'remaining'],
    ['需要多长时间', 'remaining'],
    ['什么时候能到', 'remaining'],
    ['下一段怎么走', 'next'],
    ['下个路口往哪拐', 'next'],
    ['下个路口还有多远', 'next'],
    ['下一步', 'next'],
    ['前面路口怎么走', 'next'],
    ['我该怎么走', 'next'],
    ['现在往哪走', 'next'],
    ['前面还有多远', 'remaining'],
    ['我在哪', 'position'],
    ['到哪了', 'position'],
    ['我走到哪了', 'position'],
    ['现在到哪了', 'position'],
    ['我在哪条路上', 'position'],
    ['我是不是走反了', 'offRoute'],
    ['我走错路了吗', 'offRoute'],
    ['偏航了吗', 'offRoute'],
    ['终点在哪', 'destination'],
    ['目的地在哪', 'destination'],
    ['播报关了吗', 'voiceMode'],
    ['播报开了吗', 'voiceMode'],
    ['现在是实时还是模拟', 'mode'],
    ['这是模拟吗', 'mode'],
    ['到终点要多久', 'remaining'],
    ['去终点怎么走', 'next'],
    // 繁体
    ['還有多遠', 'remaining'],
    ['下一段怎麼走', 'next'],
    ['我是不是走反了', 'offRoute'],
    ['終點在哪', 'destination'],
    ['播報關了嗎', 'voiceMode'],
    ['現在是即時還是模擬', 'mode'],
    // 英文
    ['how far is it', 'remaining'],
    ['how many blocks left', 'remaining'],
    ['how much time is left', 'remaining'],
    ['how long until we arrive', 'remaining'],
    ['how long until I arrive', 'remaining'],
    ['how much farther', 'remaining'],
    ['when will I arrive', 'remaining'],
    ['are we there yet', 'remaining'],
    ['which way do I turn', 'next'],
    ['where do I turn', 'next'],
    ['next turn', 'next'],
    ["what's next", 'next'],
    ['what should I do next', 'next'],
    ['how do I get there', 'next'],
    ['how far is the next turn', 'next'],
    ['where am I', 'position'],
    ['how far along am I', 'position'],
    ["what's my location", 'position'],
    ['am I going the wrong way', 'offRoute'],
    ['am I lost', 'offRoute'],
    ['did I go wrong', 'offRoute'],
    ['is this the right way', 'offRoute'],
    ['where is the destination', 'destination'],
    ["where's the destination", 'destination'],
    ['is voice on', 'voiceMode'],
    ['is voice turned off', 'voiceMode'],
    ['is this live', 'mode'],
    ['is it simulated', 'mode'],
    ['live or simulated', 'mode'],
  ];

  for (const [question, expected] of cases) {
    assert.equal(classifyNavigationAskQuestion(question), expected, `分类不符：${question}`);
  }
});

test('本地状态问答：含其他地点/路线/周边/帮助/动作意图不本地处理', () => {
  const nonLocal = [
    '从这去临东站怎么走',
    '去临东站怎么走',
    '到临东站还有多远',
    '到临东站还有多久',
    '临东站怎么走',
    '雨城大学怎么走',
    '雨城大学还有多远',
    '到临东站有多远',
    '去临东站要多久',
    '还有多远到临东站',
    '到地铁站怎么走',
    '到最近的地铁站还有多远',
    '附近有什么',
    '终点附近有什么',
    '我附近有什么',
    '这条路线经过哪些路',
    '这条路线怎么走',
    '为什么推荐这条路线',
    '有没有更短的路线',
    '把播报关掉',
    '关闭播报',
    '帮我关掉播报',
    '播报怎么关',
    '怎么暂停导航',
    '退出导航',
    '帮我重新规划',
    '改目的地到临东站',
    '今天天气怎么样',
    '怎么用导航',
    '还有几个路口',
    '还有多少个路口',
    '从這去臨東站怎麼走',
    '附近有什麼',
    '把播報關掉',
    // 英文
    'how far is it to 临东站',
    'how far is 临东站',
    'how do I get to 临东站',
    'how do I use this',
    'what is nearby',
    'turn off voice',
    'turn the voice off',
    'show me the weather',
    'how do I replan',
    'is there a bus nearby',
    'show me the route to 临东站',
  ];

  for (const question of nonLocal) {
    assert.equal(classifyNavigationAskQuestion(question), null, `不应本地处理：${question}`);
    assert.deepEqual(
      answerNavigationAskLocally(question, liveSnapshot(), { t: tZh }),
      { matched: false },
      `未命中应返回 matched:false：${question}`,
    );
  }
  assert.deepEqual(answerNavigationAskLocally('', liveSnapshot(), { t: tZh }), { matched: false });
  assert.deepEqual(answerNavigationAskLocally('随便聊聊', liveSnapshot(), { t: tZh }), {
    matched: false,
  });
});

// ---------------------------------------------------------------------------
// 2. 实时回答
// ---------------------------------------------------------------------------

test('本地状态问答：实时/新鲜位置单句答案与长度', () => {
  const snapshot = liveSnapshot();

  assert.equal(answer('还有多远', snapshot).text, '还有约 320 格、约 5 分钟；位置更新于 3 秒前。');
  assert.equal(
    answer('下一段怎么走', snapshot).text,
    '前方约 30 格左转进入中山路；随后约 80 格到达临东站；位置更新于 3 秒前。',
  );
  assert.equal(
    answer('我在哪', snapshot).text,
    '在中山路上，距终点约 320 格、约 5 分钟；位置更新于 3 秒前。',
  );
  assert.equal(
    answer('终点在哪', snapshot).text,
    '终点是临东站，沿路线还有约 320 格、约 5 分钟；位置更新于 3 秒前。',
  );
  assert.equal(answer('我是不是走反了', snapshot).text, '没有，按当前位置仍在沿路线前进。');
  assert.equal(answer('播报关了吗', snapshot).text, '导航播报当前为标准。');
  assert.equal(
    answer('现在是实时还是模拟', snapshot).text,
    '当前为实时导航（步行），进度跟随你的最新位置。',
  );

  // 中文单句答案（含分号两小句）应控制在约 60–80 字内，不触发截断。
  for (const question of ['还有多远', '下一段怎么走', '我在哪', '终点在哪']) {
    const text = answer(question, snapshot).text;
    assert.ok(text.length <= navigationAskAnswerMaxChars, `${question} 超长：${text.length}`);
    assert.ok(!text.includes('模拟'), `实时答案不应出现「模拟」：${text}`);
    assert.equal(extractNavigationAskSentence(text), text, '本地答案不应被截断');
  }

  // 没有当前道路名时回退到「正在前往 XX 的路上」。
  const noRoad = liveSnapshot({ currentRoadLabel: undefined });
  assert.equal(
    answer('我在哪', noRoad).text,
    '正在前往临东站的路上，距终点约 320 格、约 5 分钟；位置更新于 3 秒前。',
  );
  // 没有下一段跟随动作时只给当前动作。
  const noFollowing = liveSnapshot({
    nextAction: { label: '左转进入中山路', distance: 30 },
  });
  assert.equal(
    answer('下一段怎么走', noFollowing).text,
    '前方约 30 格左转进入中山路；位置更新于 3 秒前。',
  );
  // 没有下一动作时给出保守提示。
  const noNext = liveSnapshot({ nextAction: undefined });
  assert.equal(
    answer('下一段怎么走', noNext).text,
    '当前没有下一段转向提示；可能已接近终点，可点开步骤查看。',
  );
});

test('本地状态问答：模拟答案必须带「模拟」字样（三语）', () => {
  const snapshot = simulatedSnapshot({ position: undefined });
  const questions = [
    '还有多远',
    '下一段怎么走',
    '我在哪',
    '我是不是走反了',
    '终点在哪',
    '播报关了吗',
    '现在是实时还是模拟',
  ];

  for (const question of questions) {
    const zh = answer(question, snapshot, tZh).text;
    const hant = answer(question, snapshot, tHant).text;
    const en = answer(question, snapshot, tEn).text;
    assert.ok(zh.includes('模拟'), `zh 模拟答案缺少「模拟」：${question} → ${zh}`);
    assert.ok(hant.includes('模擬'), `zh-Hant 模拟答案缺少「模擬」：${question} → ${hant}`);
    assert.ok(/simulat/i.test(en), `en 模拟答案缺少 simulated：${question} → ${en}`);
  }

  assert.equal(answer('还有多远', snapshot).text, '模拟进度：距终点约 320 格、约 5 分钟。');
  assert.equal(
    answer('下一段怎么走', snapshot).text,
    '模拟进度：前方约 30 格左转进入中山路；随后约 80 格到达临东站。',
  );
  assert.equal(
    answer('我在哪', snapshot).text,
    '模拟导航中，当前位置为模拟进度；距终点约 320 格、约 5 分钟。',
  );
  assert.equal(answer('终点在哪', snapshot).text, '终点是临东站；模拟进度距终点约 320 格。');
  assert.equal(
    answer('我是不是走反了', snapshot).text,
    '模拟导航中进度仍在沿路线前进，看起来没有走反。',
  );
  assert.equal(answer('播报关了吗', snapshot).text, '模拟导航中，导航播报当前为标准。');
  assert.equal(
    answer('现在是实时还是模拟', snapshot).text,
    '当前为模拟导航（步行），按估算用时演示，不跟随实时位置。',
  );
});

test('本地状态问答：过期/离线/无位置不估算，延迟给出警告', () => {
  // 过期（>30s / stale 标记）
  const stale = liveSnapshot({ position: livePosition({ ageSeconds: 45, stale: true }) });
  assert.equal(resolveNavigationAskPositionStatus(stale), 'stale');
  const staleRemaining = answer('还有多远', stale).text;
  assert.equal(
    staleRemaining,
    '卫星定位信号弱（最后更新约 45 秒前），暂时无法估算剩余距离和时间。',
  );
  assert.equal(
    answer('下一段怎么走', stale).text,
    '卫星定位信号弱（最后更新约 45 秒前），暂时无法提示下一段。',
  );
  assert.equal(
    answer('我在哪', stale).text,
    '卫星定位信号弱（最后更新约 45 秒前），暂时无法确定当前位置。',
  );
  assert.equal(
    answer('终点在哪', stale).text,
    '终点是临东站；卫星定位信号弱（最后更新约 45 秒前），暂时无法估算距离。',
  );
  assert.equal(
    answer('我是不是走反了', stale).text,
    '卫星定位信号弱（最后更新约 45 秒前），暂时无法判断是否走反。',
  );
  for (const question of ['还有多远', '下一段怎么走', '我在哪', '终点在哪', '我是不是走反了']) {
    const text = answer(question, stale).text;
    assert.ok(!text.includes('320'), `过期回答不应估算距离：${question} → ${text}`);
    assert.ok(text.includes('卫星定位信号弱'), `过期回答应说明信号弱：${question} → ${text}`);
  }

  // stale 标记优先于较小的 ageSeconds（位置可能是旧数据被标脏）。
  const flaggedStale = liveSnapshot({ position: livePosition({ ageSeconds: 10, stale: true }) });
  assert.equal(resolveNavigationAskPositionStatus(flaggedStale), 'stale');
  assert.ok(answer('还有多远', flaggedStale).text.includes('最后更新约 10 秒前'));

  // 离线
  const offline = liveSnapshot({ position: livePosition({ presence: 'offline', ageSeconds: 5 }) });
  assert.equal(resolveNavigationAskPositionStatus(offline), 'offline');
  assert.equal(answer('还有多远', offline).text, '位置当前离线，暂时无法估算剩余距离和时间。');
  assert.equal(answer('下一段怎么走', offline).text, '位置当前离线，暂时无法提示下一段。');
  assert.ok(!answer('还有多远', offline).text.includes('320'));

  // live 但没有 position
  const missing = liveSnapshot({ position: undefined });
  assert.equal(resolveNavigationAskPositionStatus(missing), 'missing');
  assert.equal(
    answer('还有多远', missing).text,
    '还没有收到最新位置，暂时无法估算剩余距离和时间。',
  );
  assert.equal(answer('我在哪', missing).text, '还没有收到最新位置，暂时无法确定当前位置。');
  assert.equal(
    answer('终点在哪', missing).text,
    '终点是临东站；还没有收到最新位置，暂时无法估算距离。',
  );
  assert.ok(!answer('终点在哪', missing).text.includes('320'));

  // 15–30s：仍估算，但带延迟警告
  const delayed = liveSnapshot({ position: livePosition({ ageSeconds: 20, stale: false }) });
  assert.equal(resolveNavigationAskPositionStatus(delayed), 'delayed');
  assert.equal(
    answer('还有多远', delayed).text,
    '还有约 320 格、约 5 分钟；位置更新于 20 秒前，可能略有延迟。',
  );
  assert.ok(answer('下一段怎么走', delayed).text.includes('位置更新于 20 秒前，可能略有延迟。'));
  assert.ok(answer('我在哪', delayed).text.includes('位置更新于 20 秒前，可能略有延迟。'));

  // 0–1s：刚刚更新
  const justNow = liveSnapshot({ position: livePosition({ ageSeconds: 0, stale: false }) });
  assert.equal(resolveNavigationAskPositionStatus(justNow), 'fresh');
  assert.equal(answer('还有多远', justNow).text, '还有约 320 格、约 5 分钟；位置刚刚更新。');

  // 没有 ageSeconds：不拼新鲜度后缀
  const noAge = liveSnapshot({
    position: livePosition({ ageSeconds: undefined as unknown as number }),
  });
  assert.equal(answer('还有多远', noAge).text, '还有约 320 格、约 5 分钟。');
});

test('本地状态问答：偏航与疑似走反', () => {
  const offRoute = liveSnapshot({ offRoute: { distance: 22 } });
  assert.equal(
    answer('下一段怎么走', offRoute).text,
    '已偏离路线约 22 格，建议重新规划或回到路线。',
  );
  assert.equal(
    answer('我是不是走反了', offRoute).text,
    '目前不在路线上（已偏离约 22 格），无法判断是否走反；建议回到路线或重新规划。',
  );
  assert.equal(
    answer('我在哪', offRoute).text,
    '已偏离路线约 22 格，距终点约 320 格、约 5 分钟；位置更新于 3 秒前。',
  );
  assert.equal(
    answer('终点在哪', offRoute).text,
    '终点是临东站，沿路线还有约 320 格；当前已偏离路线约 22 格；位置更新于 3 秒前。',
  );

  const offRouteWrongWay = liveSnapshot({
    offRoute: { distance: 22, suspectedWrongWay: true },
  });
  assert.equal(
    answer('下一段怎么走', offRouteWrongWay).text,
    '看起来在往回走，且已偏离路线约 22 格；建议重新规划或回到路线。',
  );
  assert.equal(
    answer('我是不是走反了', offRouteWrongWay).text,
    '看起来在往回走，且已偏离路线约 22 格；请确认方向或重新规划。',
  );

  // 仍在路线上，但位移证据疑似走反：不宣称精确朝向，下一段仍正常提示。
  const suspectedOnRoute = liveSnapshot({ offRoute: { distance: 0, suspectedWrongWay: true } });
  assert.equal(
    answer('我是不是走反了', suspectedOnRoute).text,
    '看起来在往回走，请确认方向并回到路线。',
  );
  assert.equal(
    answer('下一段怎么走', suspectedOnRoute).text,
    '前方约 30 格左转进入中山路；随后约 80 格到达临东站；位置更新于 3 秒前。',
  );

  // 偏航时若位置过期：先说明过期，不给偏离/转向判断。
  const staleOffRoute = liveSnapshot({
    position: livePosition({ ageSeconds: 60, stale: true }),
    offRoute: { distance: 22, suspectedWrongWay: true },
  });
  assert.ok(answer('下一段怎么走', staleOffRoute).text.includes('卫星定位信号弱'));
  assert.ok(!answer('下一段怎么走', staleOffRoute).text.includes('22 格'));
});

test('本地状态问答：准备/到达/播报模式与到达态', () => {
  // prepare（实时 / 模拟）
  const prepareLive = liveSnapshot({
    phase: 'prepare',
    position: undefined,
    progress: {
      distance: 0,
      totalDistance: 1200,
      remainingDistance: 1200,
      remainingMinutes: 18,
      legIndex: 0,
      legCount: 1,
      stepIndex: 0,
      stepCount: 8,
    },
  });
  assert.equal(
    answer('还有多远', prepareLive).text,
    '导航尚未开始；这条路线全程约 1200 格、约 18 分钟。',
  );
  assert.equal(answer('我在哪', prepareLive).text, '导航尚未开始，当前在准备页；起点是当前位置。');
  assert.equal(
    answer('终点在哪', prepareLive).text,
    '终点是临东站；这条路线全程约 1200 格、约 18 分钟。',
  );
  assert.equal(
    answer('下一段怎么走', prepareLive).text,
    '导航尚未开始；开始后先是约 30 格左转进入中山路。',
  );
  assert.equal(
    answer('我是不是走反了', prepareLive).text,
    '导航尚未开始，无法判断是否走反；开始后我会按位置提示。',
  );
  assert.equal(
    answer('现在是实时还是模拟', prepareLive).text,
    '准备页尚未开始导航；将使用实时导航（步行）。',
  );

  const prepareSimulated = simulatedSnapshot({
    phase: 'prepare',
    position: undefined,
    progress: {
      distance: 0,
      totalDistance: 1200,
      remainingDistance: 1200,
      remainingMinutes: 18,
      legIndex: 0,
      legCount: 1,
      stepIndex: 0,
      stepCount: 8,
    },
  });
  assert.equal(
    answer('还有多远', prepareSimulated).text,
    '导航尚未开始；模拟路线全程约 1200 格、约 18 分钟。',
  );
  assert.equal(
    answer('我在哪', prepareSimulated).text,
    '模拟导航尚未开始，当前在准备页；起点是当前位置。',
  );
  assert.equal(
    answer('下一段怎么走', prepareSimulated).text,
    '导航尚未开始；模拟路线开始后先是约 30 格左转进入中山路。',
  );
  assert.equal(
    answer('我是不是走反了', prepareSimulated).text,
    '模拟导航尚未开始，无法判断是否走反。',
  );
  assert.equal(
    answer('现在是实时还是模拟', prepareSimulated).text,
    '准备页尚未开始导航；将使用模拟导航（步行）。',
  );

  // arrived（实时 / 模拟）
  const arrivedLive = liveSnapshot({ phase: 'arrived', position: undefined });
  assert.equal(answer('还有多远', arrivedLive).text, '已到达终点，本次导航已结束。');
  assert.equal(answer('下一段怎么走', arrivedLive).text, '已到达终点，本次导航已结束。');
  assert.equal(answer('我在哪', arrivedLive).text, '已到达终点：临东站。');
  assert.equal(answer('终点在哪', arrivedLive).text, '终点是临东站，已到达。');
  assert.equal(answer('我是不是走反了', arrivedLive).text, '已到达终点，本次导航已结束。');

  const arrivedSimulated = simulatedSnapshot({ phase: 'arrived', position: undefined });
  assert.equal(answer('还有多远', arrivedSimulated).text, '模拟导航已到达终点，本次导航已结束。');
  assert.equal(answer('我在哪', arrivedSimulated).text, '模拟导航已到达终点：临东站。');
  assert.equal(answer('终点在哪', arrivedSimulated).text, '终点是临东站，模拟导航已到达。');

  // 播报模式
  for (const [voiceMode, expected] of [
    ['off', '导航播报当前为关闭。'],
    ['concise', '导航播报当前为简洁。'],
    ['standard', '导航播报当前为标准。'],
    ['detailed', '导航播报当前为详细。'],
  ] as const) {
    assert.equal(answer('播报关了吗', liveSnapshot({ voiceMode })).text, expected);
  }
  assert.equal(
    answer('播报关了吗', simulatedSnapshot({ voiceMode: 'concise' })).text,
    '模拟导航中，导航播报当前为简洁。',
  );

  // 打车模式
  assert.equal(
    answer('现在是实时还是模拟', liveSnapshot({ mode: 'taxi' })).text,
    '当前为实时导航（打车），进度跟随你的最新位置。',
  );
});

test('本地状态问答：繁体/英文单句与 120 字符上限', () => {
  assert.equal(
    answer('還有多少', simulatedSnapshot({ position: undefined }), tHant).text,
    '模擬進度：距終點約 320 格、約 5 分鐘。',
  );
  assert.equal(
    answer('還有多遠', liveSnapshot(), tHant).text,
    '還有約 320 格、約 5 分鐘；位置更新於 3 秒前。',
  );
  assert.equal(
    answer('我在哪', liveSnapshot(), tHant).text,
    '在中山路上，距終點約 320 格、約 5 分鐘；位置更新於 3 秒前。',
  );

  assert.equal(
    answer('how far is it', liveSnapshot(), tEn).text,
    'About 320 blocks and 5 min left; position updated 3 s ago.',
  );
  assert.equal(
    answer('how far is it', simulatedSnapshot({ position: undefined }), tEn).text,
    'Simulated progress: about 320 blocks and 5 min to the destination.',
  );
  assert.equal(
    answer('am I going the wrong way', liveSnapshot(), tEn).text,
    'No, you are still moving along the route.',
  );
  assert.equal(
    answer(
      'how far is it',
      liveSnapshot({ position: livePosition({ ageSeconds: 45, stale: true }) }),
      tEn,
    ).text,
    'GPS signal is weak (last updated about 45s ago); cannot estimate distance/time.',
  );
  assert.equal(
    answer('where am I', liveSnapshot({ currentRoadLabel: undefined }), tEn).text,
    'Heading to 临东站, about 320 blocks and 5 min to go; position updated 3 s ago.',
  );

  assert.equal(resolveNavigationAskAnswerMaxChars('zh-CN'), navigationAskAnswerMaxChars);
  assert.equal(resolveNavigationAskAnswerMaxChars('zh-Hant'), navigationAskAnswerMaxChars);
  assert.equal(resolveNavigationAskAnswerMaxChars('en'), navigationAskEnglishAnswerMaxChars);
  assert.equal(navigationAskAnswerMaxChars, 80);
  assert.equal(navigationAskEnglishAnswerMaxChars, 120);

  // 英文长答按 120 截断，中文按 80。
  const longEn =
    'You are about 22 blocks off route, so I cannot judge whether you are going the wrong way; please check your direction, return to the route, or replan from the current position.';
  const cutEn = extractNavigationAskSentence(longEn, navigationAskEnglishAnswerMaxChars);
  assert.ok(cutEn.length <= 120, `英文截断超长：${cutEn.length}`);
  assert.ok(cutEn.endsWith('…'));
});

// ---------------------------------------------------------------------------
// 3. snapshot → page.navigation
// ---------------------------------------------------------------------------

test('snapshot → page：对齐 §4.2、0 基下标、search 不含坐标', () => {
  const snapshot = liveSnapshot({
    position: livePosition({
      x: 9876.5,
      z: 4321.5,
      ageSeconds: 7,
      observedAt: '2026-12-15T15:00:07.000Z',
    }),
    offRoute: { distance: 18, suspectedWrongWay: false },
    routeEvent: 'replanned',
  });
  const page = buildNavigationAskPageContext(snapshot, { t: tZh });

  assert.equal(page.pathname, '/map/navigate');
  assert.equal(page.title, '路线导航');
  assert.equal(page.highlights.length, 1);
  assert.equal(page.highlights[0]?.kind, 'route');
  assert.equal(page.highlights[0]?.title, '步行 从当前位置到临东站');
  assert.equal(
    page.highlights[0]?.detail,
    '当前第 3/8 步；下一段：左转进入中山路；剩余 320 格/约 5 分钟',
  );

  // search 只放安全参数：不带 o/d 路线坐标，更不带实时坐标。
  assert.equal(page.search, '?tm=walk&op=option-1&live=1');
  for (const forbidden of ['o=', 'd=', 'x=', 'z=', '9876', '4321', '10,20', '100,200']) {
    assert.ok(!page.search.includes(forbidden), `search 不应包含 ${forbidden}：${page.search}`);
  }
  for (const forbidden of ['9876', '4321']) {
    assert.ok(
      !JSON.stringify(page.highlights).includes(forbidden),
      `highlights 不应包含实时坐标 ${forbidden}`,
    );
    assert.ok(!page.title.includes(forbidden), `title 不应包含实时坐标 ${forbidden}`);
  }

  // navigation 与 §4.2 对齐；index 为 0 基。
  const navigation = page.navigation;
  assert.equal(navigation.phase, 'running');
  assert.equal(navigation.simulated, false);
  assert.equal(navigation.mode, 'walk');
  assert.equal(navigation.optionId, 'option-1');
  assert.equal(navigation.title, '步行 · 从当前位置到临东站');
  assert.equal(navigation.summary, '全程约 1.2 公里 · 约 18 分钟');
  assert.deepEqual(navigation.roadLabels, ['中山路', '临东路']);
  assert.deepEqual(navigation.origin, { label: '当前位置', coordinate: [10, 20] });
  assert.deepEqual(navigation.destination, { label: '临东站', coordinate: [100, 200] });
  assert.deepEqual(navigation.progress, {
    distance: 880,
    totalDistance: 1200,
    remainingDistance: 320,
    remainingMinutes: 5,
    legIndex: 0,
    legCount: 1,
    stepIndex: 2,
    stepCount: 8,
  });
  assert.deepEqual(navigation.nextAction, {
    label: '左转进入中山路',
    roadLabel: '中山路',
    distance: 30,
    followingLabel: '到达临东站',
    followingDistance: 80,
  });
  assert.equal(navigation.voiceMode, 'standard');
  assert.equal(navigation.currentRoadLabel, '中山路');
  assert.deepEqual(navigation.position, {
    x: 9876.5,
    z: 4321.5,
    observedAt: '2026-12-15T15:00:07.000Z',
    ageSeconds: 7,
    presence: 'online',
    stale: false,
    source: 'live',
  });
  assert.deepEqual(navigation.offRoute, { distance: 18, suspectedWrongWay: false });
  assert.equal(navigation.routeEvent, 'replanned');
});

test('snapshot → page：模拟/准备/到达/无下一段/highlights 文案', () => {
  const simulated = simulatedSnapshot({ position: livePosition({ x: 55, z: 66, source: 'live' }) });
  const simulatedPage = buildNavigationAskPageContext(simulated, { t: tZh });
  assert.equal(simulatedPage.navigation.simulated, true);
  assert.equal(simulatedPage.navigation.position?.source, 'simulated');
  assert.equal(simulatedPage.search, '?tm=walk&op=option-1');
  assert.equal(simulatedPage.highlights[0]?.title, '模拟·步行 从当前位置到临东站');
  assert.equal(
    simulatedPage.highlights[0]?.detail,
    '当前第 3/8 步；下一段：左转进入中山路；剩余 320 格/约 5 分钟',
  );

  const prepare = liveSnapshot({
    phase: 'prepare',
    position: undefined,
    progress: {
      distance: 0,
      totalDistance: 1200,
      remainingDistance: 1200,
      remainingMinutes: 18,
      legIndex: 0,
      legCount: 1,
      stepIndex: 0,
      stepCount: 8,
    },
  });
  const preparePage = buildNavigationAskPageContext(prepare, { t: tZh });
  assert.equal(preparePage.navigation.phase, 'prepare');
  assert.equal(preparePage.highlights[0]?.detail, '尚未开始；全程约 1200 格/约 18 分钟');
  assert.equal('position' in preparePage.navigation, false);

  const arrived = liveSnapshot({ phase: 'arrived', position: undefined });
  assert.equal(
    buildNavigationAskPageContext(arrived, { t: tZh }).highlights[0]?.detail,
    '已到达终点；全程约 1200 格',
  );

  const noNext = liveSnapshot({ nextAction: undefined });
  assert.equal(
    buildNavigationAskPageContext(noNext, { t: tZh }).highlights[0]?.detail,
    '当前第 3/8 步；剩余 320 格/约 5 分钟',
  );

  // 英文：标题/详情按传入 translator 输出，不混入中文模板。
  const enPage = buildNavigationAskPageContext(liveSnapshot(), { t: tEn });
  assert.equal(enPage.highlights[0]?.title, 'walk from 当前位置 to 临东站');
  assert.equal(
    enPage.highlights[0]?.detail,
    'Step 3/8; next: 左转进入中山路; 320 blocks / about 5 min left',
  );
});

test('snapshot → page：清洗/截断/白名单与 0 基 clamp', () => {
  const dirty = liveSnapshot({
    roadLabels: ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'],
    optionId: 'x'.repeat(300),
    title: 't'.repeat(400),
    summary: 's'.repeat(900),
    routeEvent: 'weird' as unknown as NavigationAskSnapshot['routeEvent'],
    nextAction: {
      label: '  ',
      roadLabel: '中山路',
      distance: -12,
      followingLabel: '',
      followingDistance: Number.NaN,
    },
    progress: {
      distance: -5,
      totalDistance: 100,
      remainingDistance: -1,
      remainingMinutes: -3,
      legIndex: 9,
      legCount: 2,
      stepIndex: -4,
      stepCount: 5,
    },
    origin: { label: '  ', coordinate: [Number.NaN, 2] as unknown as [number, number] },
    destination: {
      label: '终'.repeat(200),
      coordinate: [1, Number.POSITIVE_INFINITY] as unknown as [number, number],
    },
    offRoute: { distance: -3, suspectedWrongWay: true },
    currentRoadLabel: '  ',
    phase: 'weird' as unknown as NavigationAskSnapshot['phase'],
    voiceMode: 'weird' as unknown as NavigationAskSnapshot['voiceMode'],
  });
  dirty.roadLabels = ['一', '二', '三', '四', '五', '六', '七', '八'].map((label, index) =>
    index === 0 ? label.repeat(80) : label,
  );

  const page = buildNavigationAskPageContext(dirty, { t: tZh });
  const nav = page.navigation;

  assert.equal(nav.roadLabels?.length, 6);
  assert.ok(nav.roadLabels?.every((label) => label.length <= 60));
  assert.equal(nav.optionId?.length, 120);
  assert.equal(nav.title?.length, 200);
  assert.equal(nav.summary?.length, 600);
  assert.equal('routeEvent' in nav, false);
  assert.equal(nav.nextAction?.label, '中山路', '空 label 回退到 roadLabel');
  assert.equal(nav.nextAction?.distance, 0);
  assert.equal(nav.nextAction?.followingLabel, undefined);
  assert.equal(nav.nextAction?.followingDistance, undefined);
  assert.equal(nav.progress.distance, 0);
  assert.equal(nav.progress.remainingDistance, 0);
  assert.equal(nav.progress.remainingMinutes, 0);
  assert.equal(nav.progress.legIndex, 1, '0 基下标 clamp 到 legCount-1');
  assert.equal(nav.progress.stepIndex, 0, '负数 index clamp 到 0');
  assert.deepEqual(nav.origin, { label: '起点', coordinate: [0, 0] });
  assert.deepEqual(nav.destination, { label: '终'.repeat(120), coordinate: [0, 0] });
  assert.deepEqual(nav.offRoute, { distance: 0, suspectedWrongWay: true });
  assert.equal('currentRoadLabel' in nav, false);
  assert.equal(nav.phase, 'prepare');
  assert.equal(nav.voiceMode, 'standard');
  assert.equal(nav.simulated, false);
  assert.equal(nav.position?.source, 'live');
  assert.equal(nav.progress.stepCount, 5);

  // 位置 x/z 非有限时整个 position 被丢弃。
  const noPosition = liveSnapshot({
    position: livePosition({ x: Number.NaN, z: 1 }),
  });
  assert.equal(
    'position' in buildNavigationAskPageContext(noPosition, { t: tZh }).navigation,
    false,
  );

  // 没有 label 的相邻场地回退；模拟页面标题仍带「模拟」。
  const simulatedUnknown = simulatedSnapshot({
    origin: { label: '', coordinate: [1, 2] },
    destination: { label: '', coordinate: [3, 4] },
    position: undefined,
  });
  const unknownPage = buildNavigationAskPageContext(simulatedUnknown, { t: tZh });
  assert.equal(unknownPage.highlights[0]?.title, '模拟·步行 从起点到终点');
});

test('上下文 key：只对结构性变化敏感（位置/剩余/下一动作变化不触发关闭）', () => {
  const base = liveSnapshot();
  const key = buildNavigationAskContextKey(base);

  // 位置逐秒更新、剩余距离/下一动作变化：key 不变，避免回答被频繁关闭。
  const moving = liveSnapshot({
    position: livePosition({ x: 150, z: 260, ageSeconds: 1 }),
    currentRoadLabel: '临东路',
    progress: { ...base.progress, distance: 900, remainingDistance: 300, remainingMinutes: 4 },
    nextAction: { label: '到达临东站', distance: 20 },
    offRoute: { distance: 3 },
  });
  assert.equal(buildNavigationAskContextKey(moving), key);

  // 阶段/模式/方案/总里程/起终点变化：key 变化，旧回答与在途请求应作废。
  assert.notEqual(buildNavigationAskContextKey(liveSnapshot({ phase: 'paused' })), key);
  assert.notEqual(buildNavigationAskContextKey(liveSnapshot({ mode: 'taxi' })), key);
  assert.notEqual(buildNavigationAskContextKey(liveSnapshot({ optionId: 'option-2' })), key);
  assert.notEqual(
    buildNavigationAskContextKey(
      liveSnapshot({ progress: { ...base.progress, totalDistance: 1500 } }),
    ),
    key,
  );
  assert.notEqual(
    buildNavigationAskContextKey(
      liveSnapshot({ origin: { label: '临东站', coordinate: [42, 42] } }),
    ),
    key,
  );
  // routeEvent 是瞬时事件：set/clear 都不应单独触发关闭，否则事件清空时会提前收掉刚弹出的回答。
  assert.equal(
    buildNavigationAskContextKey(liveSnapshot({ routeEvent: 'replanned' })),
    key,
    'routeEvent 不应单独改变上下文 key（重算关闭靠 optionId/总里程/起点变化）',
  );
  assert.notEqual(
    buildNavigationAskContextKey(
      liveSnapshot({ destination: { label: '雨城大学', coordinate: [9, 9] } }),
    ),
    key,
  );
  assert.notEqual(buildNavigationAskContextKey(simulatedSnapshot()), key);
});

test('safe search 参数：只含 tm/op/live', () => {
  assert.equal(
    buildNavigationAskSearchParam({ mode: 'walk', optionId: 'opt-1', simulated: true }),
    '?tm=walk&op=opt-1',
  );
  assert.equal(
    buildNavigationAskSearchParam({ mode: 'taxi', optionId: 'a b&c', simulated: false }),
    '?tm=taxi&op=a+b%26c&live=1',
  );
  assert.equal(
    buildNavigationAskSearchParam({ mode: 'walk', optionId: '   ', simulated: false }),
    '?tm=walk&live=1',
  );
});

// ---------------------------------------------------------------------------
// 4. 回答截断
// ---------------------------------------------------------------------------

test('回答截断：只显示第一句，保留分号两小句，过滤卡片/引用/追问/Markdown', () => {
  assert.equal(extractNavigationAskSentence('还有约 320 格。后面这句不要。'), '还有约 320 格。');
  assert.equal(
    extractNavigationAskSentence('About 30 blocks left. Then turn left.'),
    'About 30 blocks left.',
  );
  assert.equal(extractNavigationAskSentence('About 1.2 km left. Turn soon.'), 'About 1.2 km left.');
  assert.equal(
    extractNavigationAskSentence('还有约 320 格、约 5 分钟；位置更新于 3 秒前。'),
    '还有约 320 格、约 5 分钟；位置更新于 3 秒前。',
  );
  assert.equal(
    extractNavigationAskSentence('**结论**：还有约 320 格[1]。'),
    '结论：还有约 320 格。',
  );
  assert.equal(
    extractNavigationAskSentence(
      '还有约 320 格[1][2]。\n```ui\n{"type":"place_list","refs":[1]}\n```\n[[followups]]["还有多久","下一段"]]',
    ),
    '还有约 320 格。',
  );
  assert.equal(
    extractNavigationAskSentence('- 前方约 30 格左转进入中山路。\n- 随后到达临东站。'),
    '前方约 30 格左转进入中山路。',
  );
  // 标题行整行丢弃，只保留正文第一句。
  assert.equal(extractNavigationAskSentence('### 结论\n还有约 320 格。'), '还有约 320 格。');
  assert.equal(
    extractNavigationAskSentence('见 [临东站](/map?marker=x) 说明。'),
    '见 临东站 说明。',
  );
  assert.equal(extractNavigationAskSentence(''), '');
  assert.equal(extractNavigationAskSentence('   \n  '), '');
  assert.equal(extractNavigationAskSentence('```ui\n{"type":"place_list","refs":[1]}\n```'), '');
  assert.equal(extractNavigationAskSentence('[[followups]]["a"]'), '');
});

test('回答截断：超长时按分句标点/长度截断，总长不超过上限', () => {
  // 构造 >80 字、在 60 字附近有分号的中文回答。
  const head =
    '前方约 30 格左转进入中山路，随后沿临东路直行约 80 格经过两个路口，再继续前行约 40 格';
  const longZh = `${head}；到达临东站后请从东侧出口离开并留意站内指引，这段补充说明用于测试截断。`;
  assert.ok(longZh.length > 80, `测试语料应超过 80 字，实际 ${longZh.length}`);
  const cutZh = extractNavigationAskSentence(longZh);
  assert.ok(cutZh.length <= 80, `中文截断超长：${cutZh.length}`);
  assert.ok(cutZh.endsWith('…'));
  assert.ok(!cutZh.includes('补充说明'), '不应保留第一句之后的全文');
  assert.ok(cutZh.startsWith('前方约 30 格'));

  // 没有分句标点时按长度硬截断，结果仍不超过上限。
  const noPause = `这是一段没有分句标点的很长回答${'用于测试长度截断'.repeat(12)}。`;
  const cutHard = extractNavigationAskSentence(noPause);
  assert.equal(cutHard.length, 80);
  assert.ok(cutHard.endsWith('…'));

  // 第一句本身超长：只取第一句再截断（第一句 >80 字，第二句必须整句丢弃）。
  const twoSentences = `${'前方约 30 格左转进入中山路'.repeat(7)}。第二句不应出现。`;
  assert.ok(twoSentences.length > 100);
  const cutFirst = extractNavigationAskSentence(twoSentences);
  assert.ok(cutFirst.length <= 80, `第一句截断超长：${cutFirst.length}`);
  assert.ok(cutFirst.endsWith('…'));
  assert.ok(!cutFirst.includes('第二句'));

  // 保持分号两小句的完整（本地答案 35 字左右不应被截）。
  const localLike = '前方约 30 格左转进入中山路；随后约 80 格到达临东站；位置更新于 3 秒前。';
  assert.equal(extractNavigationAskSentence(localLike), localLike);
});

// ---------------------------------------------------------------------------
// 5. SSE 解析与消费
// ---------------------------------------------------------------------------

test('SSE：单块解析与增量切分（含 CRLF / 多行 data / flush）', () => {
  assert.deepEqual(parseNavigationAskSseBlock('event: delta\ndata: {"text":"你好"}'), {
    event: 'delta',
    data: { text: '你好' },
  });
  assert.equal(parseNavigationAskSseBlock('event: delta'), null);
  assert.equal(parseNavigationAskSseBlock('event: delta\ndata: {bad json'), null);
  assert.deepEqual(parseNavigationAskSseBlock('event: delta\ndata: {"text":\ndata: "hi"}'), {
    event: 'delta',
    data: { text: 'hi' },
  });

  const parser = createNavigationAskSseParser();
  assert.deepEqual(parser.push('event: delta\ndata: {"text":"你'), []);
  assert.deepEqual(parser.push('好"}\n\nevent: reset\ndata: {}\n\n'), [
    { event: 'delta', data: { text: '你好' } },
    { event: 'reset', data: {} },
  ]);
  assert.deepEqual(parser.push('event: delta\r\ndata: {"text":"ok"}\r\n\r\n'), [
    { event: 'delta', data: { text: 'ok' } },
  ]);
  // 流末尾没有空行时由 flush 兜底。
  assert.deepEqual(parser.push('event: delta\ndata: {"text":"tail"}'), []);
  assert.deepEqual(parser.flush(), [{ event: 'delta', data: { text: 'tail' } }]);
  assert.deepEqual(parser.flush(), []);
});

async function fakeSseResponse(parts: string[]): Promise<Response> {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) {
        controller.enqueue(encoder.encode(part));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

test('SSE：只累积 delta，忽略 references/cards/followups；reset 清空；error 终止', async () => {
  // 正常：只取 delta；meta/references/cards/followups/done 被忽略。
  const response = await fakeSseResponse([
    'event: meta\ndata: {"references":[{"id":1,"title":"x"}]}\n\n',
    'event: delta\ndata: {"text":"还有约 320 格"}\n\n',
    'event: references\ndata: {"references":[{"id":1,"title":"x"}]}\n\n',
    'event: cards\ndata: {"cards":[{"type":"place_list"}]}\n\n',
    'event: delta\ndata: {"text":"、约 5 分钟。"}\n\n',
    'event: followups\ndata: {"items":["还有多远"]}\n\n',
    'event: done\ndata: {"ok":true}\n\n',
  ]);
  const deltas: string[] = [];
  const metas: Array<{ earlyAnswer: boolean }> = [];
  const result = await consumeNavigationAskStream(response, {
    onDelta: (delta) => deltas.push(delta),
    onMeta: (meta) => metas.push(meta),
  });
  assert.equal(result.error, undefined);
  assert.equal(result.text, '还有约 320 格、约 5 分钟。');
  assert.deepEqual(deltas, ['还有约 320 格', '、约 5 分钟。']);
  assert.deepEqual(metas, [{ earlyAnswer: false }], 'meta 缺少 earlyAnswer 时默认不允许提前播报');

  // reset：丢弃工具调用前的半句。
  const resetResponse = await fakeSseResponse([
    'event: delta\ndata: {"text":"半句"}\n\n',
    'event: reset\ndata: {}\n\n',
    'event: delta\ndata: {"text":"完整回答。"}\n\n',
    'event: done\ndata: {"ok":true}\n\n',
  ]);
  assert.equal((await consumeNavigationAskStream(resetResponse)).text, '完整回答。');

  // error：立即停止并返回错误码，不采用已累积文本。
  const errorResponse = await fakeSseResponse([
    'event: delta\ndata: {"text":"部分"}\n\n',
    'event: error\ndata: {"code":"rate_limit","message":"busy"}\n\n',
    'event: delta\ndata: {"text":"不应出现"}\n\n',
  ]);
  const errored = await consumeNavigationAskStream(errorResponse);
  assert.equal(errored.text, '');
  assert.deepEqual(errored.error, { code: 'rate_limit', message: 'busy' });

  // 流式响应没有 body 时抛错（由调用方映射为 failed）。
  await assert.rejects(() => consumeNavigationAskStream(new Response(null)), /没有返回可读/);
});

test('SSE meta earlyAnswer：仅明确 true 才允许首句提前播报（工具/重试路径不提前）', async () => {
  const response = await fakeSseResponse([
    'event: meta\ndata: {"earlyAnswer":true,"model":"deepseek-v4-flash"}\n\n',
    'event: delta\ndata: {"text":"前方左转。"}\n\n',
    'event: done\ndata: {"ok":true}\n\n',
  ]);
  const metas: Array<{ earlyAnswer: boolean }> = [];
  await consumeNavigationAskStream(response, { onMeta: (meta) => metas.push(meta) });
  assert.deepEqual(metas, [{ earlyAnswer: true }]);

  const nonBoolean = await fakeSseResponse([
    'event: meta\ndata: {"earlyAnswer":"true"}\n\n',
    'event: meta\ndata: {"earlyAnswer":false}\n\n',
    'event: meta\ndata: {"earlyAnswer":1}\n\n',
  ]);
  const strictMetas: Array<{ earlyAnswer: boolean }> = [];
  await consumeNavigationAskStream(nonBoolean, { onMeta: (meta) => strictMetas.push(meta) });
  assert.deepEqual(
    strictMetas,
    [{ earlyAnswer: false }, { earlyAnswer: false }, { earlyAnswer: false }],
    '只有布尔 true 才放行提前播报',
  );
});

// ---------------------------------------------------------------------------
// 6. 请求体
// ---------------------------------------------------------------------------

test('请求体：单轮、无历史/引用/channel，page 带 navigation', () => {
  const page = buildNavigationAskPageContext(liveSnapshot(), { t: tZh });
  const visitorRuntime = {
    providerId: 'deepseek' as const,
    model: 'deepseek-v4-flash',
    apiKey: 'sk-visitor',
    source: 'visitor' as const,
  };
  const request = buildNavigationAskChatRequest({
    runtime: visitorRuntime,
    locale: 'zh-CN',
    question: '  下一段怎么走  ',
    page,
  });

  assert.ok(request.url.endsWith('/api/assistant/chat'));
  assert.equal(request.headers['Content-Type'], 'application/json');
  assert.equal(request.headers.Accept, 'text/event-stream');
  assert.equal(request.headers['x-yct-provider-key'], 'sk-visitor');
  assert.deepEqual(request.body, {
    providerId: 'deepseek',
    model: 'deepseek-v4-flash',
    locale: 'zh-CN',
    messages: [{ role: 'user', content: '下一段怎么走' }],
    page,
  });
  const serialized = JSON.stringify(request.body);
  assert.equal(request.body.messages.length, 1);
  assert.equal('channel' in request.body, false);
  assert.equal('previousReferences' in request.body, false);
  assert.equal('history' in request.body, false);
  assert.ok(!serialized.includes('sk-visitor'), 'Key 只能放请求头，不能进请求体');
  assert.equal(request.body.page.navigation.progress.stepIndex, 2);

  // 站点默认 Key：不带访客 Key 头，也不带 apiKey。
  const siteRuntime = {
    providerId: 'glm' as const,
    model: 'glm-4-flash',
    source: 'site' as const,
  };
  const siteRequest = buildNavigationAskChatRequest({
    runtime: siteRuntime,
    locale: 'en',
    question: 'how far is it',
    page,
  });
  assert.equal('x-yct-provider-key' in siteRequest.headers, false);
  assert.equal(siteRequest.body.providerId, 'glm');
  assert.equal(siteRequest.body.model, 'glm-4-flash');
  assert.equal(siteRequest.body.locale, 'en');
  assert.equal(siteRequest.body.messages[0]?.content, 'how far is it');

  // 超长问题裁剪到 500 字。
  const longRequest = buildNavigationAskChatRequest({
    runtime: visitorRuntime,
    locale: 'zh-CN',
    question: '问'.repeat(800),
    page,
  });
  assert.equal(longRequest.body.messages[0]?.content.length, 500);
});

test('运行时选择：访客 Key 优先；站点默认仅登录可用；匿名无 Key 返回 null', () => {
  const visitorConfig = {
    providerId: 'deepseek' as const,
    model: 'deepseek-v4-flash',
    apiKey: 'sk-visitor',
  };
  assert.deepEqual(selectNavigationAskRuntime(visitorConfig, null), {
    providerId: 'deepseek',
    model: 'deepseek-v4-flash',
    apiKey: 'sk-visitor',
    source: 'visitor',
  });
  assert.deepEqual(
    selectNavigationAskRuntime(visitorConfig, {
      providerId: 'glm',
      model: 'glm-4-flash',
      signedIn: true,
    }),
    {
      providerId: 'deepseek',
      model: 'deepseek-v4-flash',
      apiKey: 'sk-visitor',
      source: 'visitor',
    },
  );
  assert.deepEqual(
    selectNavigationAskRuntime(null, {
      providerId: 'glm',
      model: 'glm-4-flash',
      signedIn: true,
    }),
    {
      providerId: 'glm',
      model: 'glm-4-flash',
      source: 'site',
    },
  );
  // 匿名用户即使站点配置了默认模型，也不能回退站点 Key。
  assert.equal(
    selectNavigationAskRuntime(null, {
      providerId: 'glm',
      model: 'glm-4-flash',
      signedIn: false,
    }),
    null,
  );
  assert.equal(selectNavigationAskRuntime(null, null), null);

  // 语音转写/合成：访客配置跟随所选服务商；未配置时交给服务端按登录态回退站点默认 Key。
  assert.deepEqual(resolveNavigationAskVoiceConfig(visitorConfig), {
    providerId: 'deepseek',
    apiKey: 'sk-visitor',
  });
  assert.deepEqual(
    resolveNavigationAskVoiceConfig({ providerId: 'glm', model: 'glm-4-flash', apiKey: 'sk-glm' }),
    { providerId: 'glm', apiKey: 'sk-glm' },
  );
  assert.equal(resolveNavigationAskVoiceConfig(null), undefined);
});

// ---------------------------------------------------------------------------
// 7. 错误映射与兜底链接
// ---------------------------------------------------------------------------

test('错误映射：语音/HTTP/SSE/网络异常 → 本地错误码', () => {
  const voiceCases: Array<
    [ConstructorParameters<typeof AssistantVoiceError>[0], NavigationAskFailureCode]
  > = [
    ['unsupported', 'unsupported'],
    ['insecure_context', 'insecure'],
    ['permission_denied', 'permission_denied'],
    ['device_unavailable', 'device_unavailable'],
    ['capture_failed', 'capture_failed'],
    ['voice_key_missing', 'key_missing'],
    ['invalid_key', 'invalid_key'],
    ['login_required', 'login_required'],
    ['empty_transcript', 'empty'],
    ['invalid_audio', 'invalid_audio'],
    ['rate_limited', 'rate_limited'],
    ['audio_too_large', 'too_long'],
    ['timeout', 'timeout'],
    ['network_error', 'network'],
    ['provider_error', 'failed'],
  ];
  for (const [code, expected] of voiceCases) {
    assert.equal(
      mapNavigationAskVoiceError(new AssistantVoiceError(code, 'x')),
      expected,
      `语音错误 ${code}`,
    );
  }
  assert.equal(mapNavigationAskVoiceError(new Error('Failed to fetch')), 'network');
  assert.equal(mapNavigationAskVoiceError(new Error('request timeout')), 'timeout');
  assert.equal(mapNavigationAskVoiceError(new Error('未知')), 'failed');

  assert.equal(mapNavigationAskChatHttpError(401, 'missing_key'), 'model_key_missing');
  assert.equal(mapNavigationAskChatHttpError(401, 'login_required'), 'login_required');
  assert.equal(mapNavigationAskChatHttpError(403, 'login_required'), 'login_required');
  assert.equal(mapNavigationAskChatHttpError(429, 'rate_limited'), 'rate_limited');
  assert.equal(mapNavigationAskChatHttpError(401, 'invalid_key'), 'invalid_key');
  assert.equal(mapNavigationAskChatHttpError(401, undefined), 'login_required');
  assert.equal(mapNavigationAskChatHttpError(403, undefined), 'login_required');
  assert.equal(mapNavigationAskChatHttpError(429, undefined), 'rate_limited');
  assert.equal(mapNavigationAskChatHttpError(504, undefined), 'timeout');
  assert.equal(mapNavigationAskChatHttpError(500, 'server'), 'failed');
  assert.equal(mapNavigationAskChatHttpError(400, 'invalid_request'), 'failed');

  assert.equal(mapNavigationAskStreamError('auth'), 'invalid_key');
  assert.equal(mapNavigationAskStreamError('rate_limit'), 'rate_limited');
  assert.equal(mapNavigationAskStreamError('timeout'), 'timeout');
  assert.equal(mapNavigationAskStreamError('server'), 'failed');
  assert.equal(mapNavigationAskStreamError(undefined), 'failed');

  assert.equal(mapNavigationAskChatException(new TypeError('Failed to fetch')), 'network');
  const abortLike = new Error('The operation was aborted');
  assert.equal(mapNavigationAskChatException(abortLike), 'failed');
  const timeoutLike = new Error('slow');
  timeoutLike.name = 'TimeoutError';
  assert.equal(mapNavigationAskChatException(timeoutLike), 'timeout');
  assert.equal(mapNavigationAskChatException(new Error('问一问超时')), 'timeout');
});

test('错误兜底：一行原因 + 去设置/去登录/打开完整问一问（/ask?q=）', () => {
  const keyFailure = buildNavigationAskFailure('key_missing', '还有多远', tZh);
  assert.equal(
    keyFailure.message,
    '语音识别需要配置自己的模型 Key（DeepSeek / GLM / MiMo），或登录后使用站点默认语音 Key。',
  );
  assert.deepEqual(
    keyFailure.actions.map((action) => action.kind),
    ['openSettings', 'openAsk'],
  );
  assert.equal(keyFailure.actions[0]?.href, '/account');
  assert.equal(keyFailure.actions[0]?.label, '去设置');
  assert.equal(keyFailure.actions[1]?.href, `/ask?q=${encodeURIComponent('还有多远')}`);
  assert.equal(keyFailure.actions[1]?.label, '打开完整问一问');
  assert.equal(keyFailure.actions[1]?.onClick, undefined);

  const modelKey = buildNavigationAskFailure('model_key_missing', '', tZh);
  assert.deepEqual(
    modelKey.actions.map((action) => action.kind),
    ['openSettings', 'openAsk'],
  );
  assert.equal(modelKey.actions[1]?.href, '/ask', '没有问题时落到 /ask');

  const invalidKey = buildNavigationAskFailure('invalid_key', '下一段怎么走', tZh);
  assert.deepEqual(
    invalidKey.actions.map((action) => action.kind),
    ['openSettings', 'openAsk'],
  );

  const login = buildNavigationAskFailure('login_required', '下一段怎么走', tZh);
  assert.equal(
    login.message,
    '使用站点默认语音需要先用临东通登录；也可以在问一问里配置自己的模型 Key。',
  );
  assert.deepEqual(
    login.actions.map((action) => action.kind),
    ['login', 'openAsk'],
  );
  assert.equal(login.actions[0]?.href, '/api/auth/ldpass/start');
  assert.equal(login.actions[0]?.label, '去登录');

  // 其他错误：至少给「打开完整问一问」兜底。
  for (const code of [
    'unsupported',
    'insecure',
    'permission_denied',
    'device_unavailable',
    'capture_failed',
    'rate_limited',
    'too_short',
    'empty',
    'too_long',
    'invalid_audio',
    'network',
    'timeout',
    'answer_empty',
    'failed',
  ] as NavigationAskFailureCode[]) {
    const failure = buildNavigationAskFailure(code, '', tZh);
    assert.ok(failure.message.length > 0, `${code} 缺少文案`);
    assert.equal(failure.actions[0]?.kind, 'openAsk', `${code} 缺少打开完整问一问`);
    assert.equal(failure.actions[0]?.href, '/ask');
    assert.equal(
      navigationAskFailureMessageKey(code),
      `navigationAsk.error.${failureKeySuffix(code)}`,
    );
  }

  // 提供 onOpenFullAsk 时：openAsk 走回调（含问题），链接仍保留作无 JS/新标签兜底。
  const seen: string[] = [];
  const actions = buildNavigationAskFailureActions(
    'rate_limited',
    '  还有多远  ',
    tEn,
    (question) => seen.push(question),
  );
  const openAsk = actions[0];
  assert.equal(openAsk?.kind, 'openAsk');
  assert.equal(openAsk?.label, 'Open full Ask');
  assert.equal(openAsk?.href, `/ask?q=${encodeURIComponent('还有多远')}`);
  openAsk?.onClick?.();
  assert.deepEqual(seen, ['还有多远']);
});

function failureKeySuffix(code: NavigationAskFailureCode): string {
  switch (code) {
    case 'unsupported':
      return 'unsupported';
    case 'insecure':
      return 'insecure';
    case 'permission_denied':
      return 'denied';
    case 'device_unavailable':
      return 'deviceUnavailable';
    case 'capture_failed':
      return 'micFailed';
    case 'key_missing':
      return 'keyMissing';
    case 'model_key_missing':
      return 'noModelKey';
    case 'invalid_key':
      return 'invalidKey';
    case 'login_required':
      return 'loginRequired';
    case 'rate_limited':
      return 'busy';
    case 'too_short':
      return 'tooShort';
    case 'empty':
      return 'empty';
    case 'too_long':
      return 'tooLong';
    case 'invalid_audio':
      return 'failed';
    case 'network':
      return 'network';
    case 'timeout':
      return 'timeout';
    case 'answer_empty':
      return 'emptyAnswer';
    case 'failed':
    default:
      return 'failed';
  }
}

// ---------------------------------------------------------------------------
// 8. 长按/短按纯逻辑与常量
// ---------------------------------------------------------------------------

test('长按/短按纯逻辑：600ms 阈值、短按忽略、300ms 最短、12s 自动消失', () => {
  assert.equal(navigationAskHoldDurationMs, 600);
  assert.equal(navigationAskAnswerAutoDismissMs, 12_000);
  assert.equal(navigationAskErrorAutoDismissMs, 12_000);

  // 未到 600ms 松手（短按/点击）：忽略，不录音、不请求、不弹提示，保持地图点击行为。
  assert.equal(decideNavigationAskRelease({ longPressStarted: false }), 'ignore');
  // 已过 600ms 松手：结束录音并转写。
  assert.equal(decideNavigationAskRelease({ longPressStarted: true }), 'finish');
  // pointercancel / Esc / 失焦：取消。
  assert.equal(decideNavigationAskRelease({ longPressStarted: true, cancelled: true }), 'cancel');
  assert.equal(decideNavigationAskRelease({ longPressStarted: false, cancelled: true }), 'cancel');

  // 与全局面板一致：不足 300ms 视为太短。
  assert.equal(isNavigationAskRecordingTooShort(0), true);
  assert.equal(isNavigationAskRecordingTooShort(299), true);
  assert.equal(isNavigationAskRecordingTooShort(300), false);
  assert.equal(isNavigationAskRecordingTooShort(650), false);
  assert.equal(isNavigationAskRecordingTooShort(Number.NaN), true);
});

test('任意位置长按/手势提醒常量：移动阈值、首次延迟、每次导航仅一次', () => {
  assert.equal(navigationAskLongPressMoveTolerancePx, 12);
  assert.equal(navigationAskReminderFirstDelayMs, 20_000);
  assert.equal(navigationAskReminderDurationMs, 9_000);
});

test('问一问状态提示音：开始/结束/回答/错误/提醒的音型与状态映射', () => {
  const start = navigationAskCues.start;
  const stop = navigationAskCues.stop;
  assert.ok(start.length >= 2 && stop.length >= 2);
  assert.ok(start[0]!.frequency < start[1]!.frequency, '开始录音应为上行两音');
  assert.ok(stop[0]!.frequency > stop[1]!.frequency, '结束录音应为下行两音');
  assert.ok(navigationAskCues.answer[0]!.frequency >= 1000, '回答就绪使用高音钟声');
  assert.ok(navigationAskCues.error[0]!.frequency < 500, '错误使用低音');
  for (const [kind, tones] of Object.entries(navigationAskCues)) {
    assert.ok(tones.length > 0, `${kind} 应有音符`);
    for (const tone of tones) {
      assert.ok(tone.frequency > 0);
      assert.ok(tone.offsetMs >= 0);
      assert.ok(tone.durationMs > 0 && tone.durationMs <= 1_000);
      assert.ok(tone.peak > 0 && tone.peak < 0.3);
    }
  }

  // 真正进入聆听才响开始音；请求麦克风阶段不响。
  assert.equal(resolveNavigationAskCueKind('idle', 'requesting'), null);
  assert.equal(resolveNavigationAskCueKind('requesting', 'listening'), 'start');
  assert.equal(resolveNavigationAskCueKind('listening', 'transcribing'), 'stop');
  assert.equal(resolveNavigationAskCueKind('transcribing', 'thinking'), null);
  assert.equal(resolveNavigationAskCueKind('thinking', 'answer'), 'answer');
  assert.equal(resolveNavigationAskCueKind('listening', 'error'), 'error');
  assert.equal(resolveNavigationAskCueKind('idle', 'hint'), 'reminder');
  assert.equal(resolveNavigationAskCueKind('answer', 'idle'), null);
  assert.equal(resolveNavigationAskCueKind('answer', 'answer'), null);
  assert.equal(resolveNavigationAskCueKind(null, 'listening'), null);
});

test('长按候选/录音与地图协作：pending 标记、开始录音事件名', () => {
  assert.equal(isNavigationAskGesturePending(), false);
  setNavigationAskGesturePending(true);
  assert.equal(isNavigationAskGesturePending(), true);
  setNavigationAskGesturePending(false);
  assert.equal(isNavigationAskGesturePending(), false);
  // 地图监听该事件以结束残留拖拽/释放指针捕获，避免松手后虚空拖动。
  assert.equal(navigationAskGestureStartEventName, 'yct:navigation-ask-gesture-start');
});

test('回答播报策略：普通播报让路补播、近提醒打断回答、无回答时正常播报', () => {
  assert.equal(
    decideNavigationAskPromptDuringAnswer({ answerNarrationActive: false, near: true }),
    'speak',
  );
  assert.equal(
    decideNavigationAskPromptDuringAnswer({ answerNarrationActive: false, near: false }),
    'speak',
  );
  assert.equal(
    decideNavigationAskPromptDuringAnswer({ answerNarrationActive: true, near: true }),
    'interrupt',
  );
  assert.equal(
    decideNavigationAskPromptDuringAnswer({ answerNarrationActive: true, near: false }),
    'defer',
  );
});

test('回答分句：单句一块；多句按句末标点切分，近提醒后可从句首续播', () => {
  assert.deepEqual(splitNavigationAskAnswerSentences(''), []);
  assert.deepEqual(splitNavigationAskAnswerSentences('   '), []);
  assert.deepEqual(splitNavigationAskAnswerSentences('还有约 320 格、约 5 分钟。'), [
    '还有约 320 格、约 5 分钟。',
  ]);
  assert.deepEqual(
    splitNavigationAskAnswerSentences('前方左转进入中山路。随后直行约 80 格到达临东站。'),
    ['前方左转进入中山路。', '随后直行约 80 格到达临东站。'],
  );
  assert.deepEqual(
    splitNavigationAskAnswerSentences(
      'Turn left onto Main Road. Then walk 80 blocks to Lindong Station.',
    ),
    ['Turn left onto Main Road.', 'Then walk 80 blocks to Lindong Station.'],
  );
  assert.deepEqual(splitNavigationAskAnswerSentences('全程约 1.5 公里，请直行。'), [
    '全程约 1.5 公里，请直行。',
  ]);
  assert.deepEqual(splitNavigationAskAnswerSentences('他说：“前面右转！”然后直行到终点。'), [
    '他说：“前面右转！”',
    '然后直行到终点。',
  ]);
});

// ---------------------------------------------------------------------------
// 9. 全状态 × 全问题矩阵：本地答案不超单句上限、不被截断（三语）
// ---------------------------------------------------------------------------

test('本地状态问答：全部状态/问题矩阵的回答都不超上限且不被截断（三语）', () => {
  const base = liveSnapshot();
  const prepareProgress = {
    distance: 0,
    totalDistance: 1200,
    remainingDistance: 1200,
    remainingMinutes: 18,
    legIndex: 0,
    legCount: 1,
    stepIndex: 0,
    stepCount: 8,
  };
  const matrix: Array<[string, NavigationAskSnapshot]> = [
    ['live-fresh', base],
    ['live-delayed', liveSnapshot({ position: livePosition({ ageSeconds: 20 }) })],
    ['live-stale', liveSnapshot({ position: livePosition({ ageSeconds: 45, stale: true }) })],
    ['live-offline', liveSnapshot({ position: livePosition({ presence: 'offline' }) })],
    ['live-missing', liveSnapshot({ position: undefined })],
    ['off-route', liveSnapshot({ offRoute: { distance: 22 } })],
    ['off-route-suspected', liveSnapshot({ offRoute: { distance: 22, suspectedWrongWay: true } })],
    ['suspected-on-route', liveSnapshot({ offRoute: { distance: 0, suspectedWrongWay: true } })],
    ['simulated', simulatedSnapshot({ position: undefined })],
    [
      'prepare-live',
      liveSnapshot({ phase: 'prepare', position: undefined, progress: prepareProgress }),
    ],
    [
      'prepare-simulated',
      simulatedSnapshot({ phase: 'prepare', position: undefined, progress: prepareProgress }),
    ],
    ['arrived-live', liveSnapshot({ phase: 'arrived', position: undefined })],
    ['arrived-simulated', simulatedSnapshot({ phase: 'arrived', position: undefined })],
    ['no-road', liveSnapshot({ currentRoadLabel: undefined })],
    ['no-next', liveSnapshot({ nextAction: undefined })],
    ['taxi', liveSnapshot({ mode: 'taxi' })],
    ['voice-off', liveSnapshot({ voiceMode: 'off' })],
    [
      'no-age',
      liveSnapshot({ position: livePosition({ ageSeconds: undefined as unknown as number }) }),
    ],
  ];
  const questions = [
    '还有多远',
    '下一段怎么走',
    '我在哪',
    '我是不是走反了',
    '终点在哪',
    '播报关了吗',
    '现在是实时还是模拟',
  ];

  for (const locale of ['zh-CN', 'zh-Hant', 'en'] as const) {
    const t = createTranslator(locale);
    const cap = resolveNavigationAskAnswerMaxChars(locale);
    for (const [name, snapshot] of matrix) {
      for (const question of questions) {
        const result = answerNavigationAskLocally(question, snapshot, { t });
        assert.equal(result.matched, true, `${locale}/${name}/${question} 应本地命中`);
        if (!result.matched) {
          continue;
        }
        assert.ok(result.text.length > 0, `${locale}/${name}/${question} 空答案`);
        assert.ok(
          result.text.length <= cap,
          `${locale}/${name}/${question} 超长 ${result.text.length}/${cap}: ${result.text}`,
        );
        assert.equal(
          extractNavigationAskSentence(result.text, cap),
          result.text,
          `${locale}/${name}/${question} 本地答案不应被截断：${result.text}`,
        );
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 10. 录音期间播报抑制的回调契约（纯逻辑：notify 成对）
// ---------------------------------------------------------------------------

test('录音通知契约：true/false 成对且可重复调用不重复通知', () => {
  let notified = false;
  const calls: boolean[] = [];
  const notify = (next: boolean) => {
    if (notified === next) {
      return;
    }
    notified = next;
    calls.push(next);
  };
  // 正常录音：开始 true → 结束 false。
  notify(true);
  notify(true);
  notify(false);
  notify(false);
  // 取消/失败：开始 true → 失败 false。
  notify(true);
  notify(false);
  assert.deepEqual(calls, [true, false, true, false]);
});

// ---------------------------------------------------------------------------
// 11. 导航语音延迟优化：快答预算、第一句提前完成、数字口语化、TTS 分句
// ---------------------------------------------------------------------------

test('流式第一句提前完成：仅在句末标点出现后返回，不返回半句或小数', () => {
  assert.equal(extractNavigationAskCompletedSentence('前方左转。', 80), '前方左转。');
  assert.equal(extractNavigationAskCompletedSentence('前方左转，', 80), null);
  assert.equal(extractNavigationAskCompletedSentence('距离 3.5 公里。', 80), '距离 3.5 公里。');
  assert.equal(
    extractNavigationAskCompletedSentence('前方左转。后面还有很长的解释和更多内容。', 80),
    '前方左转。',
  );
  assert.equal(
    extractNavigationAskCompletedSentence('**前方左转**，随后直行[1]。还有后续。', 80),
    '前方左转，随后直行。',
  );
  assert.equal(
    extractNavigationAskCompletedSentence('Turn left. Then continue straight.', 120),
    'Turn left.',
  );
  assert.equal(extractNavigationAskCompletedSentence('Thinking without end', 80), null);
  const longSentence = `${'前面'.repeat(30)}。`;
  const early = extractNavigationAskCompletedSentence(longSentence, 60);
  assert.ok(early && early.endsWith('…'), '超长完整句按上限截断且带省略号');
});

test('语音数字口语化：中文/粤语汉字读法、英文数词、时间/百分比/小数/量词两', () => {
  assert.equal(
    verbalizeNavigationSpeechNumbers(
      '开始导航。全程约 4100 格，约 8 分钟。 前方约 40 格，到达上车点。',
      'zh',
    ),
    '开始导航。全程约四千一百格，约八分钟。前方约四十格，到达上车点。',
  );
  assert.equal(
    verbalizeNavigationSpeechNumbers('再走 2 分钟，约 3.5 公里，完成 50%。', 'zh'),
    '再走两分钟，约三点五公里，完成百分之五十。',
  );
  assert.equal(
    verbalizeNavigationSpeechNumbers('22:05 出发，2 路车，3 号线。', 'zh'),
    '二十二点零五分出发，二路车，三号线。',
  );
  assert.equal(
    verbalizeNavigationSpeechNumbers('8:00 出发，K881 路。', 'zh'),
    '八点整出发，K八百八十一路。',
  );
  // 序数不能读成“第两”：第 2 个路口 = 第二个路口，但量词前的基数 2 仍是“两个”。
  assert.equal(verbalizeNavigationSpeechNumbers('在第 2 个路口左转。', 'zh'), '在第二个路口左转。');
  assert.equal(verbalizeNavigationSpeechNumbers('第 2 个路口右转。', 'yue'), '第二个路口右转。');
  assert.equal(verbalizeNavigationSpeechNumbers('再走 2 个路口。', 'zh'), '再走两个路口。');
  assert.equal(
    verbalizeNavigationSpeechNumbers('第 2 次提醒，约 2 分钟。', 'zh'),
    '第二次提醒，约两分钟。',
  );
  assert.equal(verbalizeNavigationSpeechNumbers('约 40 格。', 'yue'), '约四十格。');
  assert.equal(
    verbalizeNavigationSpeechNumbers('In about 4100 blocks, walk 2 minutes.', 'en'),
    'In about four thousand one hundred blocks, walk two minutes.',
  );
  assert.equal(
    verbalizeNavigationSpeechNumbers('Turn at 22:05, 3.5 km, 50%.', 'en'),
    'Turn at twenty-two oh five, three point five km, fifty percent.',
  );
  assert.equal(
    verbalizeNavigationSpeechNumbers('Route K881 and 02 stops.', 'en'),
    'Route K eight hundred eighty-one and zero two stops.',
  );
  // 英文序数：1st/2nd/3rd/4th/21st 等不能变成 one-st / two-nd / three-rd。
  assert.equal(
    verbalizeNavigationSpeechNumbers(
      'Turn at the 1st exit, then the 2nd and 3rd intersections.',
      'en',
    ),
    'Turn at the first exit, then the second and third intersections.',
  );
  assert.equal(
    verbalizeNavigationSpeechNumbers('4th St, 11th Ave, 12th Rd, 21st St, 22nd St, 23rd St.', 'en'),
    'fourth St, eleventh Ave, twelfth Rd, twenty-first St, twenty-second St, twenty-third St.',
  );
  assert.equal(
    verbalizeNavigationSpeechNumbers('The 100th stop and 101st block, 2ND floor.', 'en'),
    'The one hundredth stop and one hundred first block, second floor.',
  );
  assert.equal(
    verbalizeNavigationSpeechNumbers('Take the 2nd St. and 42nd St.', 'en'),
    'Take the second St. and forty-second St.',
  );
});

test('TTS 分句：起播句、提醒与长句按句/分句切开，片段不超过上限', () => {
  assert.deepEqual(
    splitNavigationSpeechChunks(
      '开始导航。全程约四千一百格，约八分钟。前方约四十格，到达上车点。',
      { language: 'zh' },
    ),
    ['开始导航。', '全程约四千一百格，约八分钟。', '前方约四十格，到达上车点。'],
  );
  assert.deepEqual(
    splitNavigationSpeechChunks('长按屏幕任意位置，可以问一问；电脑上双击并按住 Shift 也可以。', {
      language: 'zh',
    }),
    ['长按屏幕任意位置，可以问一问；', '电脑上双击并按住 Shift 也可以。'],
  );
  const longZh = '前方路口左转，随后沿主路直行约四百米，在下一个路口右转，最后到达终点。';
  const zhChunks = splitNavigationSpeechChunks(longZh, { language: 'zh' });
  assert.ok(zhChunks.length >= 2);
  assert.ok(zhChunks.every((chunk) => chunk.length <= 24));
  assert.equal(zhChunks.join(''), longZh);
  const english =
    'Start navigation. The route is about four thousand one hundred blocks, then turn left at the next intersection.';
  const enChunks = splitNavigationSpeechChunks(english, { language: 'en' });
  assert.ok(enChunks.length >= 2);
  assert.ok(enChunks.every((chunk) => chunk.length <= 64));
  assert.ok(enChunks[0]!.endsWith('.'));
  assert.ok(enChunks.includes('Start navigation.'));
  const startEnChunks = splitNavigationSpeechChunks(
    'Starting navigation. Total trip: about four thousand one hundred blocks, about eight minutes.',
    { language: 'en' },
  );
  assert.ok(
    startEnChunks.some((chunk) => chunk.includes('Total trip: about')),
    '英文分句合并后保留冒号后的空格',
  );
  assert.ok(startEnChunks.every((chunk) => !chunk.includes(':about')));
  assert.deepEqual(splitNavigationSpeechChunks('   '), []);
});

test('导航快答预算：DeepSeek/MiMo/普通 GLM 关闭思考；GLM 强制思考模型不传 disabled', () => {
  assert.equal(isGlmForcedThinkingModel('glm-5.3'), true);
  assert.equal(isGlmForcedThinkingModel('glm-5.3-flash'), true);
  assert.equal(isGlmForcedThinkingModel('glm-5.4'), true);
  assert.equal(isGlmForcedThinkingModel('glm-4-flash'), false);

  const deepseek = resolveAssistantAnswerBudget({
    providerId: 'deepseek',
    model: 'deepseek-v4-flash',
    fastNavigation: true,
  });
  assert.equal(deepseek.thinking?.type, 'disabled');
  assert.equal(deepseek.maxTokens, navigationFastAnswerMaxTokens);
  assert.equal(deepseek.timeoutMs, navigationFastAnswerTimeoutMs);

  const glm = resolveAssistantAnswerBudget({
    providerId: 'glm',
    model: 'glm-4-flash',
    fastNavigation: true,
  });
  assert.equal(glm.thinking?.type, 'disabled');

  const forcedGlm = resolveAssistantAnswerBudget({
    providerId: 'glm',
    model: 'glm-5.3',
    fastNavigation: true,
  });
  assert.equal(forcedGlm.thinking, undefined);
  assert.equal(forcedGlm.maxTokens, navigationFastAnswerMaxTokens);

  const mimo = resolveAssistantAnswerBudget({
    providerId: 'mimo',
    model: 'mimo-v2.6-pro',
    fastNavigation: true,
  });
  assert.equal(mimo.thinking?.type, 'disabled');

  const normal = resolveAssistantAnswerBudget({
    providerId: 'deepseek',
    model: 'deepseek-v4-flash',
  });
  assert.equal(normal.thinking, undefined);
  assert.equal(normal.maxTokens, defaultAssistantMaxTokens);
  assert.equal(normal.timeoutMs, defaultAssistantStreamTimeoutMs);

  // 导航快答遇到强制思考的 GLM 模型：改用可关闭思考的快速模型；普通页面保持原模型。
  assert.equal(
    resolveFastNavigationModel({
      providerId: 'glm',
      model: 'glm-5.3',
      fastNavigation: true,
    }),
    navigationFastGlmFallbackModel,
  );
  assert.equal(
    resolveFastNavigationModel({
      providerId: 'glm',
      model: 'glm-5.4',
      fastNavigation: true,
    }),
    navigationFastGlmFallbackModel,
  );
  assert.equal(
    resolveFastNavigationModel({
      providerId: 'glm',
      model: 'glm-4-flash',
      fastNavigation: true,
    }),
    'glm-4-flash',
  );
  assert.equal(
    resolveFastNavigationModel({
      providerId: 'glm',
      model: 'glm-5.3',
      fastNavigation: false,
    }),
    'glm-5.3',
  );
  assert.equal(
    resolveFastNavigationModel({
      providerId: 'deepseek',
      model: 'deepseek-v4-pro',
      fastNavigation: true,
    }),
    'deepseek-v4-pro',
  );
});

test('问一问回答/手势提醒只在有足够导航空余时间时开始', () => {
  const answerSeconds = estimateNavigationAskSpeechSeconds(
    '前方约三百格后右转进入测试路，当前路况畅通。',
    'zh',
  );
  assert.ok(answerSeconds >= 4, '中文回答时长应随字数增加');
  assert.ok(
    estimateNavigationAskSpeechSeconds(
      'Turn right in 300 blocks and continue on Test Road.',
      'en',
    ) >= 3,
  );
  // 导航语音关闭：没有导航播报可冲突，立即播。
  assert.equal(
    canStartNavigationAskSpeech({
      voiceEnabled: false,
      navigationSpeechBusy: true,
      secondsUntilNextAction: 2,
      estimatedSpeechSeconds: 10,
    }),
    true,
  );
  // 当前有导航/提醒语音：先等。
  assert.equal(
    canStartNavigationAskSpeech({
      voiceEnabled: true,
      navigationSpeechBusy: true,
      secondsUntilNextAction: Infinity,
      estimatedSpeechSeconds: 5,
    }),
    false,
  );
  // 距下一动作 20 秒、朗读约 5 秒：回答默认余量 3 秒，5+10+3=18 ≤ 20，能读完再接近提醒。
  assert.equal(
    canStartNavigationAskSpeech({
      voiceEnabled: true,
      navigationSpeechBusy: false,
      secondsUntilNextAction: 20,
      estimatedSpeechSeconds: 5,
      marginSeconds: 3,
    }),
    true,
  );
  assert.equal(
    canStartNavigationAskSpeech({
      voiceEnabled: true,
      navigationSpeechBusy: false,
      secondsUntilNextAction: 15,
      estimatedSpeechSeconds: 5,
      marginSeconds: 3,
    }),
    false,
  );
  // 手势提醒额外避开路口前缀窗口（默认余量 12 秒）：20 秒不够，30 秒才够。
  assert.equal(
    canStartNavigationAskSpeech({
      voiceEnabled: true,
      navigationSpeechBusy: false,
      secondsUntilNextAction: 20,
      estimatedSpeechSeconds: 5,
      marginSeconds: 12,
    }),
    false,
  );
  assert.equal(
    canStartNavigationAskSpeech({
      voiceEnabled: true,
      navigationSpeechBusy: false,
      secondsUntilNextAction: 30,
      estimatedSpeechSeconds: 5,
      marginSeconds: 12,
    }),
    true,
  );
});
