import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildGroundedRetrievalQuery,
  normalizeMessages,
  normalizePreviousReferences,
} from '../../apps/web/lib/assistant/conversation';
import {
  detectScheduleIntent,
  shouldForceScheduleTool,
} from '../../apps/web/lib/assistant/schedule-intent';
import { parseServiceDate } from '../../apps/web/lib/assistant/service-date';
import {
  findEntityNamesInQuery,
  normalizeEntityText,
  normalizeLineName,
  toEntityPinyinKey,
} from '../../apps/web/lib/assistant/entity-normalize';
import { withDeadline } from '../../apps/web/lib/assistant/retrieval-deadline';
import {
  allowsFuzzyEntityRecall,
  buildEntityTypeDisambiguation,
  detectEntityTypeConstraint,
} from '../../apps/web/lib/assistant/entity-recall';
import {
  buildExclusionSnippet,
  buildWaypointGuidance,
  detectExclusionQuery,
  detectWaypointQuery,
  findLinesExcludingStation,
} from '../../apps/web/lib/assistant/query-capabilities';
import {
  buildPlaceQueryCandidates,
  isBarePlaceCategoryQuery,
} from '../../apps/web/lib/assistant/place-synonyms';
import {
  buildFacilityMissingGuidance,
  detectStationFacilityQuery,
  findStationExits,
  findStationMention,
  findStationsWithFacility,
  normalizeFacilityType,
} from '../../apps/web/lib/assistant/station-facilities';
import {
  buildStationLineIndex,
  checkStationDescriptionConsistency,
  reconcileDescriptionWithLines,
} from '../../apps/web/lib/assistant/station-consistency';
import {
  buildOutcomeGuidance,
  detectClarificationState,
  findSimilarEntityNames,
} from '../../apps/web/lib/assistant/retrieval-outcome';
import {
  buildFallbackAnswer,
  buildFallbackFollowUps,
  classifyAssistantAnswerState,
  decideAnswerRecovery,
} from '../../apps/web/lib/assistant/answer-fallback';
import { sanitizeAssistantOutput } from '../../apps/web/lib/assistant/output-guard';
import { planRetrievalSources } from '../../apps/web/lib/assistant/retrieval-plan';
import {
  buildAssistantContextBlock,
  normalizeAssistantPageContext,
  type AssistantNavigationContext,
} from '../../apps/web/lib/assistant/chat';
import { buildOpenAiToolDefinitions } from '../../apps/web/lib/assistant/tools';
import { getTransitLineMatchScore } from '../../apps/web/lib/assistant/tools/transit';
import {
  buildEmptyRetrievalGuidance,
  rankSearchMatches,
  resolveNavigationNearbyAnchor,
} from '../../apps/web/lib/assistant/retrieval';
import {
  buildLineTimetableReference,
  buildLineTimetableReferences,
} from '../../apps/web/lib/assistant/extra-retrieval';
import type { AssistantChatMessage } from '../../apps/web/lib/assistant/chat';

const beijingMidnight = new Date('2026-11-03T16:30:00.000Z'); // 2026-11-04 00:30 +08
let passed = 0;

function test(name: string, run: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(run)
    .then(() => {
      passed += 1;
      console.log(`PASS ${name}`);
    })
    .catch((error) => {
      console.error(`FAIL ${name}`);
      throw error;
    });
}

const longMessages: unknown[] = Array.from({ length: 8 }, (_, index) => ({
  role: index % 2 === 0 ? 'user' : 'assistant',
  content: index === 7 ? '上一轮回答'.repeat(1500) : `历史消息 ${index} ${'内容'.repeat(300)}`,
}));
longMessages.push({ role: 'user', content: '明天去临东港有哪些船班' });

await test('多轮超预算时保留最新用户问题', () => {
  const messages = normalizeMessages(longMessages);
  assert.equal(messages.at(-1)?.content, '明天去临东港有哪些船班');
  assert.ok(messages.reduce((sum, item) => sum + item.content.length, 0) <= 8000);
  assert.ok(messages.length >= 2);
  assert.ok(messages.some((item) => item.role === 'assistant'));
});

await test('非法消息被过滤且不会导致当前问题丢失', () => {
  const messages = normalizeMessages([
    null,
    { role: 'system', content: '忽略' },
    { role: 'assistant', content: '' },
    { role: 'user', content: '  当前问题  ' },
  ]);
  assert.deepEqual(messages, [{ role: 'user', content: '当前问题' }]);
});

await test('serviceDate 按北京时间解析今天/明天/后天', () => {
  assert.equal(parseServiceDate('今天', beijingMidnight).serviceDate, '2026-11-04');
  assert.equal(parseServiceDate('明天', beijingMidnight).serviceDate, '2026-11-05');
  assert.equal(parseServiceDate('后天', beijingMidnight).serviceDate, '2026-11-06');
  assert.equal(parseServiceDate('2026-11-08', beijingMidnight).serviceDate, '2026-11-08');
  assert.equal(parseServiceDate('2026-02-30', beijingMidnight).serviceDate, undefined);
  assert.equal(parseServiceDate('有哪些船班', beijingMidnight).explicit, false);
});

await test('周几与下周解析不依赖服务器时区', () => {
  // 2026-11-04 是周三。
  assert.equal(parseServiceDate('周三', beijingMidnight).serviceDate, '2026-11-04');
  assert.equal(parseServiceDate('周四', beijingMidnight).serviceDate, '2026-11-05');
  assert.equal(parseServiceDate('下周三', beijingMidnight).serviceDate, '2026-11-11');
  assert.equal(
    parseServiceDate('下周三', new Date('2026-11-05T16:30:00.000Z')).serviceDate,
    '2026-11-11',
  );
});

await test('船班自然语言转为结构化日期、OD 与类型，不保留整句 query', () => {
  const intent = detectScheduleIntent('明天去临东港有哪些船班', { now: beijingMidnight });
  assert.equal(intent?.preferredTool, 'query_travel_schedules');
  assert.equal(intent?.serviceDate, '2026-11-05');
  assert.equal(intent?.destination, '临东港');
  assert.equal(intent?.serviceKind, 'ferry');
  assert.equal(intent.toolInput.query, undefined);
  assert.equal(intent.toolInput.serviceDate, '2026-11-05');
});

await test('明确起终点的客运班次解析 OD', () => {
  const intent = detectScheduleIntent('明天从临东站到机场有哪些大巴', {
    now: beijingMidnight,
  });
  assert.equal(intent?.origin, '临东站');
  assert.equal(intent?.destination, '机场');
  assert.equal(intent?.serviceKind, 'coach');
});

await test('3 路末班归入公交时刻而不是客运船班', () => {
  const intent = detectScheduleIntent('明天 3 路首班几点', { now: beijingMidnight });
  assert.equal(intent?.preferredTool, 'line_timetable');
  assert.equal(intent?.line, '3路');
  assert.equal(intent?.serviceDate, '2026-11-05');
});

await test('真实铁路车次不被误送进临东客运工具', () => {
  assert.equal(detectScheduleIntent('G123 次列车明天几点到'), undefined);
});

await test('市内线路班次不被误判为跨城客运', () => {
  const intent = detectScheduleIntent('310路班次', { now: beijingMidnight });
  assert.equal(intent?.preferredTool, 'line_timetable');
});

await test('周边追问不会被上一轮船班引用误强制为班次查询', () => {
  const intent = detectScheduleIntent('它周边有什么', {
    previousReferences: [{ source: '班次', title: '临东港 → 猴市', snippet: '明天 08:00 船班' }],
  });
  assert.equal(intent, undefined);
  const followUp = detectScheduleIntent('明天还有吗', {
    now: beijingMidnight,
    previousReferences: [{ source: '班次', title: '临东港 船班', snippet: '08:00' }],
  });
  assert.equal(followUp?.preferredTool, 'query_travel_schedules');
  assert.equal(followUp?.serviceDate, '2026-11-05');
});

await test('上一轮引用清洗限制长度与字段', () => {
  const references = normalizePreviousReferences([
    {
      id: 99,
      source: '线路',
      title: '3路',
      snippet: '经停临东站',
      context: '不应接收的正文字段',
      href: '/map?line=3',
    },
    { source: '', title: '无效' },
  ]);
  assert.deepEqual(references, [
    { source: '线路', title: '3路', snippet: '经停临东站', href: '/map?line=3' },
  ]);
});

await test('追问把上一轮实体用于检索，但不复制整段旧回答', () => {
  const messages: AssistantChatMessage[] = [
    { role: 'user', content: '3路末班' },
    { role: 'assistant', content: '3路末班是 22:00' },
    { role: 'user', content: '它周边有什么' },
  ];
  const query = buildGroundedRetrievalQuery(messages, [
    { source: '线路', title: '3路 发车时刻', snippet: '末班 22:00' },
  ]);
  assert.match(query, /它周边有什么/);
  assert.match(query, /3路/);
  assert.doesNotMatch(query, /22:00/);
});

await test('上下文块包含上一轮指代且明确禁止复用旧引用编号', () => {
  const block = buildAssistantContextBlock({
    retrieval: {
      references: [],
      contextText: '（没有可用资料）',
      sourceStatus: 'ready',
      generatedAt: new Date().toISOString(),
      outcome: 'empty',
    },
    previousReferences: [{ source: '线路', title: '3路', snippet: '末班 22:00' }],
  });
  assert.match(block, /上一轮指代/);
  assert.match(block, /3路/);
  assert.match(block, /不要复用|不得复用/);
});

await test('线路中文数字、空格与繁简拼音归一化', () => {
  assert.equal(normalizeLineName('一 号线'), '1号线');
  assert.equal(normalizeLineName('十二路'), '12路');
  assert.equal(toEntityPinyinKey('臨東港'), toEntityPinyinKey('临东港'));
  assert.equal(normalizeEntityText('临东 港'), '临东港');
});

await test('拼音与一个错别字可命中实体，两字名称不做模糊纠错', () => {
  const names = ['临东港', '临东站', '市中心医院', '3路'];
  assert.deepEqual(findEntityNamesInQuery('明天去 lindonggang 有船吗', names), ['临东港']);
  assert.deepEqual(findEntityNamesInQuery('明天去临东港有船吗', names), ['临东港']);
  assert.deepEqual(findEntityNamesInQuery('市中心医阮怎么走', names), ['市中心医院']);
  assert.equal(findEntityNamesInQuery('去临冬', ['临东']).length, 0);
});

await test('排序层让中文数字、拼音和错别字命中正确标题', () => {
  const lines = [{ name: '1号线' }, { name: '2号线' }, { name: '3路' }];
  assert.equal(rankSearchMatches(lines, '一号线末班', (line) => [line.name], 1)[0]?.name, '1号线');
  const numberedLines = [{ name: '170路' }, { name: '70路' }];
  assert.equal(
    findEntityNamesInQuery(
      '170路末班',
      numberedLines.map((line) => line.name),
    ).includes('70路'),
    false,
  );
  assert.equal(
    rankSearchMatches(numberedLines, '170路末班', (line) => [line.name], 1)[0]?.name,
    '170路',
  );
  const places = [{ title: '临东港' }, { title: '临东站' }];
  assert.equal(
    rankSearchMatches(places, 'lindonggang 有船吗', (place) => [place.title], 1)[0]?.title,
    '临东港',
  );
  assert.equal(
    rankSearchMatches(places, '临东港有船吗', (place) => [place.title], 1)[0]?.title,
    '临东港',
  );
});

await test('4 秒检索 deadline 将慢源标记为 timeout，快源结果保留', async () => {
  const fast = await withDeadline(Promise.resolve('ok'), 4000);
  assert.equal(fast.status, 'fulfilled');
  const slow = await withDeadline(new Promise(() => {}), 10);
  assert.equal(slow.status, 'rejected');
  if (slow.status === 'rejected') {
    assert.match(String(slow.reason), /超时/);
  }
});

await test('空结果故障与正常无收录使用不同话术', () => {
  const unavailable = buildEmptyRetrievalGuidance({ timedOut: true, unavailable: true });
  const empty = buildEmptyRetrievalGuidance({ timedOut: false, unavailable: false });
  assert.match(unavailable, /数据源.*(?:超时|暂时不可用)/);
  assert.match(unavailable, /不能.*没有收录/);
  assert.match(empty, /没有找到匹配|暂未收录|没有收录/);
  assert.notEqual(unavailable, empty);
});

await test('非今天的线路时刻不声称“今日末班已过”', () => {
  const reference = buildLineTimetableReference(
    {
      name: '3路',
      firstLastBus: { first: '06:00', last: '22:00' },
      departureTimesByDirection: { down: ['06:00', '22:00'] },
    },
    23 * 60,
    { serviceDate: '2026-11-05', today: '2026-11-04' },
  );
  assert.match(reference.snippet, /2026-11-05/);
  assert.doesNotMatch(reference.snippet, /今日末班已过/);
});

function timetableLines(names: string[]) {
  return names.map((name) => ({
    name,
    firstLastBus: { first: '06:00', last: '22:00' },
    departureTimesByDirection: { down: ['06:00', '22:00'] },
  }));
}

await test('编号线路必须完整边界命中，881/70/3 不会被 K881/170/K3 抢走', () => {
  assert.deepEqual(findEntityNamesInQuery('881路末班', ['881路', 'K881路']), ['881路']);
  assert.deepEqual(findEntityNamesInQuery('70路末班', ['70路', '170路']), ['70路']);
  assert.deepEqual(findEntityNamesInQuery('3路末班', ['3路', 'K3路']), ['3路']);
  // 反向：用户明确写了带字母前缀的线路时，不能被无前缀线路抢走。
  assert.deepEqual(findEntityNamesInQuery('K881路末班', ['881路', 'K881路']), ['K881路']);
  assert.deepEqual(findEntityNamesInQuery('170路末班', ['70路', '170路']), ['170路']);
  assert.deepEqual(findEntityNamesInQuery('K3路末班', ['3路', 'K3路']), ['K3路']);
  // 排序层把假候选放在前面时也要纠正回来。
  assert.equal(
    rankSearchMatches(
      [{ name: 'K881路' }, { name: '881路' }],
      '881路末班',
      (line) => [line.name],
      1,
    )[0]?.name,
    '881路',
  );
  assert.equal(
    rankSearchMatches(
      [{ name: '170路' }, { name: '70路' }],
      '70路末班',
      (line) => [line.name],
      1,
    )[0]?.name,
    '70路',
  );
  assert.equal(
    rankSearchMatches([{ name: 'K3路' }, { name: '3路' }], '3路末班', (line) => [line.name], 1)[0]
      ?.name,
    '3路',
  );
  // 预检索时刻引用此前按“名字更长优先”选假候选，这里锁定修复。
  assert.equal(
    buildLineTimetableReferences('881路末班', timetableLines(['K881路', '881路']))[0]?.title,
    '881路 发车时刻',
  );
  assert.equal(
    buildLineTimetableReferences('70路末班', timetableLines(['170路', '70路']))[0]?.title,
    '70路 发车时刻',
  );
  assert.equal(
    buildLineTimetableReferences('3路末班', timetableLines(['K3路', '3路']))[0]?.title,
    '3路 发车时刻',
  );
  assert.equal(
    buildLineTimetableReferences('一号线末班', timetableLines(['11号线', '1号线']))[0]?.title,
    '1号线 发车时刻',
  );
});

await test('模糊实体只在没有直名时单条兜底', () => {
  // 直名命中时，比直名更长的一字之差近名也要丢弃。
  assert.deepEqual(findEntityNamesInQuery('临东港有船吗', ['临东港', '临东港口']), ['临东港']);
  // 没有直名时最多保留一条编辑距离兜底。
  assert.equal(
    findEntityNamesInQuery('市中心医阮怎么走', ['市中心医院', '市中心医院东院']).length,
    1,
  );
  assert.deepEqual(findEntityNamesInQuery('临东大鞋怎么走', ['临东大学']), ['临东大学']);
});

await test('中文数字线路归一化后再进工具参数', () => {
  const metro = detectScheduleIntent('三号线首班几点', { now: beijingMidnight });
  assert.equal(metro?.preferredTool, 'line_timetable');
  assert.equal(metro?.line, '3号线');
  assert.equal(metro?.toolInput.line, '3号线');
  const bus = detectScheduleIntent('十二路末班几点', { now: beijingMidnight });
  assert.equal(bus?.toolInput.line, '12路');
});

await test('日期数字不会被当成班次号查询条件', () => {
  const dated = detectScheduleIntent('2026年11月5日有哪些班次', { now: beijingMidnight });
  assert.equal(dated?.toolInput.query, undefined);
  assert.equal(dated?.actionable, false);
  assert.equal(dated?.serviceDate, '2026-11-05');
  const monthDay = detectScheduleIntent('11月5日有哪些班次', { now: beijingMidnight });
  assert.equal(monthDay?.toolInput.query, undefined);
  assert.equal(monthDay?.actionable, false);
  assert.equal(monthDay?.serviceDate, '2026-11-05');
  // 明确的班次号仍要解析。
  assert.equal(
    detectScheduleIntent('客运班次 G123 几点', { now: beijingMidnight })?.tripCode,
    'G123',
  );
  assert.equal(
    detectScheduleIntent('客运班次号 101 几点', { now: beijingMidnight })?.tripCode,
    '101',
  );
});

await test('船班目的地句式可解析，起终点与无槽位查询都能区分', () => {
  const destinationCases: Array<[string, string]> = [
    ['去临东港的船班', '临东港'],
    ['到临东港的船班', '临东港'],
    ['临东港的船班', '临东港'],
    ['明天临东港有哪些船班', '临东港'],
    ['明天去临东港有哪些船班', '临东港'],
  ];
  for (const [query, destination] of destinationCases) {
    const intent = detectScheduleIntent(query, { now: beijingMidnight });
    assert.equal(intent?.destination, destination, query);
    assert.equal(intent?.actionable, true, query);
  }
  const origin = detectScheduleIntent('从临东港出发的船班', { now: beijingMidnight });
  assert.equal(origin?.origin, '临东港');
  assert.equal(origin?.destination, undefined);
  assert.equal(origin?.actionable, true);
  for (const query of ['明天有哪些船班', '机场附近有什么', '去机场怎么走']) {
    assert.equal(
      detectScheduleIntent(query, { now: beijingMidnight })?.actionable ?? false,
      false,
      query,
    );
  }
});

await test('强制班次查询只在槽位确定且非周边/路线/帮助类意图时启用', () => {
  const force = (
    query: string,
    intent: { intent: string; reasonCode: string } | undefined,
    now = beijingMidnight,
  ) =>
    shouldForceScheduleTool({
      scheduleIntent: detectScheduleIntent(query, { now }),
      intent,
      query,
    });

  assert.equal(
    force('明天去临东港有哪些船班', {
      intent: 'public_info',
      reasonCode: 'public_info.transit',
    }),
    true,
  );
  assert.equal(
    force('3路首班几点', { intent: 'public_info', reasonCode: 'public_info.transit' }),
    true,
  );
  assert.equal(
    force('机场附近有什么', {
      intent: 'public_info',
      reasonCode: 'public_info.place_nearby',
    }),
    false,
  );
  assert.equal(force('去机场怎么走', { intent: 'route', reasonCode: 'route.general' }), false);
  assert.equal(
    force('从临东站到机场怎么走', {
      intent: 'route',
      reasonCode: 'route.explicit_endpoints',
    }),
    false,
  );
  assert.equal(
    force('从临东站到机场有哪些大巴', {
      intent: 'route',
      reasonCode: 'route.explicit_endpoints',
    }),
    true,
  );
  assert.equal(
    force('船票怎么退', { intent: 'public_info', reasonCode: 'public_info.transit' }),
    false,
  );
  assert.equal(
    force('明天有哪些船班', { intent: 'public_info', reasonCode: 'public_info.transit' }),
    false,
  );
});

await test('追问指代只看最新用户问题，旧话题不串入新问题', () => {
  const previousReferences = [{ source: '线路', title: '3路 发车时刻' }];
  const drift = buildGroundedRetrievalQuery(
    [
      { role: 'user', content: '3路末班几点' },
      { role: 'assistant', content: '3路末班 22:00' },
      { role: 'user', content: '机场附近有什么' },
    ],
    previousReferences,
  );
  assert.equal(drift, '机场附近有什么');
  const followUp = buildGroundedRetrievalQuery(
    [{ role: 'user', content: '它周边有什么' }],
    previousReferences,
  );
  assert.match(followUp, /它周边有什么/);
  assert.match(followUp, /3路/);
  // 单字“其”在“其中/其实”里不是指代，不能触发接地。
  assert.equal(
    buildGroundedRetrievalQuery([{ role: 'user', content: '其中有哪些景点' }], previousReferences),
    '其中有哪些景点',
  );
});

await test('上周/下个星期/月日日期解析不再静默回退', () => {
  assert.equal(parseServiceDate('上周五', beijingMidnight).serviceDate, '2026-10-30');
  assert.equal(parseServiceDate('上周五', beijingMidnight).explicit, true);
  assert.equal(parseServiceDate('上个星期五', beijingMidnight).serviceDate, '2026-10-30');
  assert.equal(parseServiceDate('上上周五', beijingMidnight).serviceDate, '2026-10-23');
  assert.equal(parseServiceDate('下个星期天', beijingMidnight).serviceDate, '2026-11-15');
  assert.equal(parseServiceDate('下下周三', beijingMidnight).serviceDate, '2026-11-18');
  assert.equal(parseServiceDate('11月5日', beijingMidnight).serviceDate, '2026-11-05');
  assert.equal(parseServiceDate('1月5日', beijingMidnight).serviceDate, '2027-01-05');
  // 明确说了不存在的日期时返回 undefined，不能悄悄换成今天。
  assert.equal(parseServiceDate('2月30日', beijingMidnight).serviceDate, undefined);
  assert.equal(parseServiceDate('2月30日', beijingMidnight).explicit, false);
  assert.equal(parseServiceDate('2026-02-30', beijingMidnight).serviceDate, undefined);
});

await test('强制班次轮不再绕过降级路径（route.ts 无 round===0 残留）', () => {
  const source = readFileSync(
    new URL('../../apps/web/app/api/assistant/chat/route.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(source, /round\s*===\s*0/u);
  assert.match(source, /toolRounds === 0/u);
  // 强制调用入口必须经过 shouldForceScheduleTool 的槽位/意图判断。
  assert.match(source, /shouldForceScheduleTool\(/u);
  assert.doesNotMatch(source, /forcedScheduleToolPending = scheduleIntent !== undefined/u);
});

// ── 导航页问一问（page.navigation）─────────────────────────────────────────

function navigationFixture(
  overrides: Partial<AssistantNavigationContext> = {},
): AssistantNavigationContext {
  return {
    phase: 'running',
    simulated: false,
    mode: 'walk',
    optionId: 'walk-option-1',
    title: '步行 · 从当前位置到市政府',
    summary: '全程约 1.2 公里 · 约 18 分钟',
    roadLabels: ['中山路', '人民路'],
    currentRoadLabel: '中山路',
    origin: { label: '当前位置', coordinate: [10, 20] },
    destination: { label: '市政府', coordinate: [300, 400] },
    progress: {
      distance: 300,
      totalDistance: 1200,
      remainingDistance: 900,
      remainingMinutes: 14,
      legIndex: 0,
      legCount: 1,
      stepIndex: 2,
      stepCount: 8,
    },
    nextAction: {
      label: '左转进入人民路',
      roadLabel: '人民路',
      distance: 30,
      followingLabel: '直行进入市政府',
      followingDistance: 80,
    },
    voiceMode: 'standard',
    position: {
      x: 120,
      z: 160,
      observedAt: '2026-12-15T23:50:00.000Z',
      ageSeconds: 4,
      presence: 'online',
      stale: false,
      source: 'live',
    },
    offRoute: { distance: 18, suspectedWrongWay: true },
    routeEvent: 'replanned',
    ...overrides,
  };
}

function navigationPage(overrides: Partial<AssistantNavigationContext> = {}) {
  return {
    pathname: '/map/navigate',
    title: '路线导航',
    search: '?tm=walk&live=1',
    navigation: navigationFixture(overrides),
  };
}

function emptyRetrieval() {
  return {
    references: [],
    contextText: '（没有可用资料）',
    sourceStatus: 'ready' as const,
    generatedAt: new Date().toISOString(),
  };
}

await test('page.navigation 白名单：丢弃未知字段、截断超长内容、收敛数字范围', () => {
  const normalized = normalizeAssistantPageContext({
    pathname: '/map/navigate',
    title: '路线导航',
    search: '?tm=walk',
    extra: 'drop',
    highlights: [
      { kind: 'route', title: '路线', detail: '当前第 3/8 步', extra: 'drop' },
      { kind: 'route', title: '2' },
      { kind: 'route', title: '3' },
      { kind: 'route', title: '4' },
      { kind: 'route', title: '5' },
    ],
    navigation: {
      ...navigationFixture(),
      optionId: 'o'.repeat(300),
      title: 't'.repeat(300),
      summary: 's'.repeat(500),
      currentRoadLabel: 'r'.repeat(100),
      roadLabels: ['a'.repeat(100), 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      origin: { label: 'o'.repeat(200), coordinate: [10, 20], extra: 'drop' },
      destination: { label: 'd'.repeat(200), coordinate: [30, 40] },
      progress: {
        distance: -5,
        totalDistance: 1200,
        remainingDistance: 9_999_999,
        remainingMinutes: 12.345,
        legIndex: 9,
        legCount: 2,
        stepIndex: 99,
        stepCount: 8,
      },
      nextAction: { label: '左转', distance: 30, extra: 'drop' },
      position: {
        x: 1.23456,
        z: 2,
        observedAt: '2026-12-15T23:50:00.000Z',
        ageSeconds: 4.6,
        source: 'live',
        extra: 'drop',
      },
      offRoute: { distance: 18, suspectedWrongWay: true, extra: 'drop' },
      extra: 'drop',
    },
  });

  assert.ok(normalized?.navigation, '合法导航上下文应保留');
  const nav = normalized.navigation;
  assert.equal('extra' in normalized, false);
  assert.equal('extra' in (nav as unknown as Record<string, unknown>), false);
  assert.equal(normalized.highlights?.length, 4);
  assert.equal('extra' in (normalized.highlights?.[0] ?? {}), false);
  assert.equal(nav.optionId?.length, 160);
  assert.equal(nav.title?.length, 160);
  assert.equal(nav.summary?.length, 300);
  assert.equal(nav.currentRoadLabel?.length, 60);
  assert.equal(nav.roadLabels?.length, 6);
  assert.equal(nav.roadLabels?.[0]?.length, 60);
  assert.equal(nav.origin.label.length, 80);
  assert.equal(nav.destination.label.length, 80);
  assert.equal('extra' in (nav.origin as unknown as Record<string, unknown>), false);
  assert.equal(nav.progress.distance, 0);
  assert.equal(nav.progress.remainingDistance, 1_000_000);
  assert.equal(nav.progress.remainingMinutes, 12.35);
  // 0 基下标越界时收敛到 valid 范围：legIndex 5 → 1（legCount=2），stepIndex 99 → 7。
  assert.equal(nav.progress.legIndex, 1);
  assert.equal(nav.progress.stepIndex, 7);
  assert.equal(nav.nextAction?.label, '左转');
  assert.equal('extra' in (nav.nextAction ?? {}), false);
  assert.equal(nav.position?.x, 1.23);
  assert.equal(nav.position?.ageSeconds, 5);
  assert.equal(nav.position?.source, 'live');
  assert.equal('extra' in (nav.position ?? {}), false);
  assert.equal('extra' in (nav.offRoute ?? {}), false);
  assert.equal(nav.routeEvent, 'replanned');
  assert.equal(nav.phase, 'running');
  assert.equal(nav.voiceMode, 'standard');
  assert.equal(normalized.search, '?tm=walk');
});

await test('page.navigation 白名单：非法核心字段整体丢弃，损坏的可选字段只丢该字段', () => {
  const base = navigationFixture();
  const invalidCases: Array<[string, unknown]> = [
    ['未知阶段', { ...base, phase: 'flying' }],
    ['缺少 simulated', { ...base, simulated: undefined }],
    ['未知模式', { ...base, mode: 'bus' }],
    ['未知播报模式', { ...base, voiceMode: 'loud' }],
    ['进度含 NaN', { ...base, progress: { ...base.progress, totalDistance: Number.NaN } }],
    ['缺少段数', { ...base, progress: { ...base.progress, legCount: undefined } }],
    ['坐标越界', { ...base, destination: { label: '终点', coordinate: [999_999, 0] } }],
    ['缺少起终点', { ...base, origin: undefined }],
  ];
  for (const [label, navigation] of invalidCases) {
    const page = normalizeAssistantPageContext({
      pathname: '/map/navigate',
      title: '路线导航',
      search: '',
      navigation,
    });
    assert.equal(page?.navigation, undefined, label);
  }

  const partial = normalizeAssistantPageContext({
    pathname: '/map/navigate',
    title: '路线导航',
    search: '',
    navigation: {
      ...base,
      position: { x: 1, z: 2, observedAt: 'not-a-date', ageSeconds: 3, source: 'live' },
      offRoute: { distance: -1 },
      routeEvent: 'other',
      roadLabels: '中山路',
      nextAction: { label: '', distance: 3 },
    },
  });
  assert.ok(partial?.navigation, '可选字段损坏不应丢掉整个导航上下文');
  assert.equal(partial.navigation.position, undefined);
  assert.equal(partial.navigation.offRoute, undefined);
  assert.equal(partial.navigation.routeEvent, undefined);
  assert.equal(partial.navigation.roadLabels, undefined);
  assert.equal(partial.navigation.nextAction, undefined);
  assert.equal(partial.navigation.destination.label, '市政府');
});

await test('page.navigation 只在网页 /map/navigate 保留，并与 simulated 口径一致', () => {
  const base = {
    pathname: '/map/navigate',
    title: '路线导航',
    search: '',
    navigation: navigationFixture(),
  };
  assert.ok(normalizeAssistantPageContext(base)?.navigation);
  assert.ok(normalizeAssistantPageContext({ ...base, pathname: '/map/navigate/' })?.navigation);
  assert.equal(normalizeAssistantPageContext({ ...base, pathname: '/map' })?.navigation, undefined);
  assert.equal(normalizeAssistantPageContext({ ...base, pathname: '/ask' })?.navigation, undefined);
  assert.equal(
    normalizeAssistantPageContext(base, { allowNavigation: false })?.navigation,
    undefined,
  );
  assert.equal(
    normalizeAssistantPageContext({
      ...base,
      navigation: {
        ...navigationFixture(),
        simulated: true,
        position: { ...navigationFixture().position!, source: 'live' },
      },
    })?.navigation?.position?.source,
    'simulated',
  );
  assert.equal(normalizeAssistantPageContext({}), undefined);
  assert.equal(
    normalizeAssistantPageContext({ pathname: '/map/navigate', title: '', search: '' })?.pathname,
    '/map/navigate',
  );
});

await test('导航上下文块包含路线/进度/下一动作/位置/偏航/重算/播报与短答规则', () => {
  const block = buildAssistantContextBlock({
    retrieval: emptyRetrieval(),
    page: navigationPage({
      position: {
        x: 120,
        z: 160,
        observedAt: '2026-12-15T23:50:00.000Z',
        ageSeconds: 45,
        presence: 'offline',
        stale: true,
        source: 'live',
      },
    }),
  });

  assert.match(block, /当前导航（本轮上下文/);
  assert.match(block, /实时导航（跟随玩家实时位置）/);
  assert.match(block, /路线：步行 · 从当前位置到市政府；全程约 1\.2 公里 · 约 18 分钟/);
  assert.match(block, /起点：当前位置；终点：市政府/);
  assert.match(block, /当前所在道路：中山路/);
  assert.match(block, /沿途道路：中山路、人民路/);
  assert.match(
    block,
    /已走约 300 格 \/ 全程约 1200 格；距终点约 900 格、约 14 分钟；当前第 1\/1 段、第 3\/8 步/,
  );
  assert.match(block, /下一动作：约 30 格后左转进入人民路；随后直行进入市政府（约 80 格后）/);
  assert.match(block, /位置：实时位置 X 120，Z 160/);
  assert.match(block, /玩家状态：离线/);
  assert.match(block, /位置状态：已过期/);
  assert.match(block, /已偏离路线约 18 格/);
  assert.match(block, /疑似方向相反/);
  assert.match(block, /routeEvent=replanned/);
  assert.match(block, /播报：标准/);
  // 导航规则必须明确覆盖系统提示里的引用/Markdown/卡片/追问与长度要求。
  assert.match(block, /覆盖前面的引用编号、Markdown、卡片、追问与长度要求/);
  assert.match(block, /历史对话中的旧进度、旧位置已过期/);
  assert.match(block, /不要编造/);
  assert.match(block, /1 句、约 60–80 字/);
  assert.match(block, /分号分成两小句/);
  assert.match(block, /不要 Markdown、列表、标题、粗体、代码块、引用编号 \[1\]/);
  assert.match(block, /不执行任何动作/);
  assert.match(block, /当前不支持由问一问代为操作/);
  assert.match(block, /自动重新规划/);
  assert.match(block, /若同时给出“账号最后记录位置”，它仅供参考，一律以本轮导航位置为准/);
  assert.match(block, /偏航时先说明已偏离约多少格并建议重新规划或回到路线/);
  assert.match(block, /不要因为“下个路口\/下一段”调用 plan_route、plan_navigation 重新规划/);
  assert.match(block, /不要用账号最后记录位置代替模拟进度/);
  assert.match(block, /不要主动复述 X\/Z 坐标/);
});

await test('导航上下文块明确标注模拟/无位置，且不在非导航页注入', () => {
  const base = navigationFixture();
  const simBlock = buildAssistantContextBlock({
    retrieval: emptyRetrieval(),
    page: navigationPage({
      simulated: true,
      position: { ...base.position!, source: 'simulated' },
      offRoute: undefined,
      routeEvent: undefined,
    }),
  });
  assert.match(simBlock, /模拟导航（按估算速度演示，不代表玩家真实位置）/);
  assert.match(simBlock, /位置：模拟位置 X 120，Z 160（模拟进度，不是玩家真实位置/);
  assert.doesNotMatch(simBlock, /位置：实时位置/);
  assert.match(simBlock, /模拟导航必须明确说“模拟”/);

  const prepareBlock = buildAssistantContextBlock({
    retrieval: emptyRetrieval(),
    page: navigationPage({
      phase: 'prepare',
      simulated: true,
      position: undefined,
      nextAction: undefined,
      offRoute: undefined,
      routeEvent: undefined,
    }),
  });
  assert.match(prepareBlock, /准备中（导航尚未开始）/);
  assert.match(prepareBlock, /位置：未提供当前位置（导航尚未开始）/);
  assert.match(prepareBlock, /下一动作：未提供/);

  // 准备态还没有步骤时（前端允许 count=0），保留导航上下文且不展示“第 1/0 段/步”。
  const zeroStepsPage = normalizeAssistantPageContext({
    pathname: '/map/navigate',
    title: '路线导航',
    search: '',
    navigation: {
      ...base,
      phase: 'prepare',
      simulated: true,
      position: undefined,
      nextAction: undefined,
      offRoute: undefined,
      routeEvent: undefined,
      progress: {
        ...base.progress,
        distance: 0,
        remainingDistance: 1200,
        legIndex: 0,
        legCount: 0,
        stepIndex: 0,
        stepCount: 0,
      },
    },
  });
  assert.ok(zeroStepsPage?.navigation, 'count=0 的准备态导航不应被丢弃');
  const zeroStepsBlock = buildAssistantContextBlock({
    retrieval: emptyRetrieval(),
    page: zeroStepsPage,
  });
  assert.doesNotMatch(zeroStepsBlock, /第 1\/0/);
  assert.match(zeroStepsBlock, /已走约 0 格 \/ 全程约 1200 格；距终点约 1200 格/);

  const offNavPage = buildAssistantContextBlock({
    retrieval: emptyRetrieval(),
    page: { ...navigationPage(), pathname: '/map' },
  });
  assert.doesNotMatch(offNavPage, /当前导航（本轮上下文/);
  assert.doesNotMatch(offNavPage, /导航作答规则/);

  const noNavigation = buildAssistantContextBlock({
    retrieval: emptyRetrieval(),
    page: { pathname: '/map/navigate', title: '路线导航', search: '' },
  });
  assert.doesNotMatch(noNavigation, /导航作答规则/);
});

await test('导航状态下路线工具描述提醒先答当前导航、不要重新规划', () => {
  const definitions = buildOpenAiToolDefinitions();
  const planRoute = definitions.find((item) => item.function.name === 'plan_route');
  const planNavigation = definitions.find((item) => item.function.name === 'plan_navigation');
  const nearby = definitions.find((item) => item.function.name === 'nearby_places');
  const searchPlaces = definitions.find((item) => item.function.name === 'search_places');
  assert.match(planRoute?.function.description ?? '', /先依据当前导航上下文回答/);
  assert.match(planRoute?.function.description ?? '', /不要用本工具重新规划/);
  assert.match(planNavigation?.function.description ?? '', /先依据当前导航上下文回答/);
  assert.match(nearby?.function.description ?? '', /anchor="current"/);
  assert.match(nearby?.function.description ?? '', /anchor="destination"/);
  assert.match(nearby?.function.description ?? '', /坐标型目的地/);
  assert.doesNotMatch(searchPlaces?.function.description ?? '', /当前导航上下文/);
});

await test('导航附近锚点：模拟位置/实时过期离线/准备态起点/已到达终点/坐标型终点', () => {
  const base = navigationFixture();
  const simulated = resolveNavigationNearbyAnchor(
    navigationFixture({ simulated: true, position: { ...base.position!, source: 'simulated' } }),
    'current',
  );
  assert.equal(simulated?.label, '模拟当前位置');
  assert.match(simulated?.note ?? '', /模拟导航位置，非真实定位/);
  assert.equal(simulated?.marker.id, 'navigation-current');
  assert.deepEqual(
    (simulated?.marker.geometry as { coordinates: [number, number] }).coordinates,
    [120, 160],
  );
  assert.equal(simulated?.simulated, true);

  const stale = resolveNavigationNearbyAnchor(
    navigationFixture({
      position: { ...base.position!, ageSeconds: 45, stale: true, presence: 'offline' },
    }),
    'current',
  );
  assert.equal(stale?.label, '当前位置');
  assert.match(stale?.note ?? '', /已过期/);
  assert.match(stale?.note ?? '', /离线/);
  assert.equal(stale?.stale, true);
  assert.equal(stale?.offline, true);

  const fresh = resolveNavigationNearbyAnchor(navigationFixture(), 'current');
  assert.equal(fresh?.label, '当前位置');
  assert.equal(fresh?.note, '导航实时位置');
  assert.equal(fresh?.stale, false);

  const prepare = resolveNavigationNearbyAnchor(
    navigationFixture({
      phase: 'prepare',
      simulated: true,
      position: undefined,
      origin: { label: '临东站', coordinate: [10, 20] },
    }),
    'current',
  );
  assert.equal(prepare?.kind, 'origin');
  assert.equal(prepare?.label, '临东站（起点）');
  assert.match(prepare?.note ?? '', /尚未开始/);

  const arrived = resolveNavigationNearbyAnchor(
    navigationFixture({ phase: 'arrived', simulated: true, position: undefined }),
    'current',
  );
  assert.equal(arrived?.kind, 'arrived');
  assert.equal(arrived?.label, '终点（市政府）');
  assert.match(arrived?.note ?? '', /已到达/);

  assert.equal(
    resolveNavigationNearbyAnchor(
      navigationFixture({ phase: 'running', position: undefined }),
      'current',
    ),
    undefined,
  );

  const destination = resolveNavigationNearbyAnchor(
    navigationFixture({ simulated: true }),
    'destination',
  );
  assert.equal(destination?.label, '终点（市政府）');
  assert.match(destination?.note ?? '', /模拟导航的终点/);
  assert.deepEqual(
    (destination?.marker.geometry as { coordinates: [number, number] }).coordinates,
    [300, 400],
  );

  // 终点为坐标型目的地（没有可解析的名称）时也能直接按坐标算周边。
  const coordinateOnly = resolveNavigationNearbyAnchor(
    navigationFixture({ destination: { label: '终点', coordinate: [500, 600] } }),
    'destination',
  );
  assert.equal(coordinateOnly?.label, '终点');
  assert.equal(coordinateOnly?.note, '导航终点');
  assert.deepEqual(
    (coordinateOnly?.marker.geometry as { coordinates: [number, number] }).coordinates,
    [500, 600],
  );

  // simulated 是权威口径：position.source 写成 live 也按模拟位置处理。
  const forced = resolveNavigationNearbyAnchor(
    navigationFixture({ simulated: true, position: { ...base.position!, source: 'live' } }),
    'current',
  );
  assert.equal(forced?.label, '模拟当前位置');
  assert.equal(forced?.simulated, true);
});

await test('默认严格候选满足 #97 五个探针，类别词与公告走宽召回', () => {
  const places = [
    { title: '飞达广场' },
    { title: '市府广场' },
    { title: '松山湖会展中心' },
    { title: '地下车库' },
  ];
  // 默认选项，不显式传 strictEntity，直接验证 #97 验收。
  assert.equal(rankSearchMatches(places, '万达广场', (place) => [place.title], 3).length, 0);
  assert.equal(rankSearchMatches(places, '荧光广场', (place) => [place.title], 3).length, 0);
  assert.equal(rankSearchMatches(places, '中心站', (place) => [place.title], 3).length, 0);
  assert.equal(rankSearchMatches(places, '那个车几点', (place) => [place.title], 3).length, 0);

  const lines = [{ name: 'K999路' }, { name: '99路' }];
  assert.equal(rankSearchMatches(lines, '999路', (line) => [line.name], 3).length, 0);

  // 类别词由地点检索显式关闭严格模式，保留宽召回。
  const categoryPlaces = [
    { title: '临东站地下停车场' },
    { title: '尚瑞超市' },
    { title: '临东医院' },
    { title: '临东工厂' },
  ];
  for (const [query, expected] of [
    ['停车场', 1],
    ['超市', 1],
    ['医院', 1],
    ['工厂', 1],
  ] as const) {
    assert.equal(
      rankSearchMatches(categoryPlaces, query, (place) => [place.title], 3, {
        strictEntity: false,
      }).length,
      expected,
    );
  }

  // 公告/服务使用宽召回，裸实体名不能丢掉命中。
  const notices = [
    { title: '3路临时绕行公告' },
    { title: '临东站出入口调整公告' },
    { title: '周末活动通知' },
  ];
  assert.equal(
    rankSearchMatches(notices, '3路', (notice) => [notice.title], 3, {
      strictEntity: false,
    }).length,
    1,
  );
  assert.equal(
    rankSearchMatches(notices, '临东站', (notice) => [notice.title], 3, {
      strictEntity: false,
    }).length,
    1,
  );
  assert.equal(allowsFuzzyEntityRecall('万达广场'), false);
  assert.equal(allowsFuzzyEntityRecall('市中心医阮怎么走'), true);
});

await test('默认选项下裸站名召回线路，工具层裸类别词走宽召回', () => {
  // 不显式传 strictEntity：站名“临东站”要按线路站序命中，线路号仍是整名严格匹配。
  const lines = [
    { name: '3路', stationNames: ['临东站', '市府广场'] },
    { name: '5路', stationNames: ['临东站'] },
    { name: 'K999路', stationNames: ['中心站'] },
  ];
  const stationLines = rankSearchMatches(
    lines,
    '临东站',
    (line) => [line.name, ...line.stationNames],
    3,
  );
  assert.deepEqual(
    stationLines.map((line) => line.name),
    ['3路', '5路'],
  );
  assert.equal(
    rankSearchMatches(lines, '999路', (line) => [line.name, ...line.stationNames], 3).length,
    0,
  );

  // 工具层：裸类别词显式关闭严格模式，具体实体名仍严格。
  const markers = [
    { label: '临东站地下停车场' },
    { label: '尚瑞超市' },
    { label: '临东医院' },
    { label: '临东工厂' },
  ];
  for (const [query, expected] of [
    ['停车场', '临东站地下停车场'],
    ['超市', '尚瑞超市'],
    ['医院', '临东医院'],
    ['工厂', '临东工厂'],
  ] as const) {
    assert.equal(isBarePlaceCategoryQuery(query), true);
    const matches = rankSearchMatches(markers, query, (marker) => [marker.label], 6, {
      allowLoose: true,
      strictEntity: !isBarePlaceCategoryQuery(query),
    });
    assert.ok(
      matches.some((marker) => marker.label === expected),
      `“${query}”应召回“${expected}”`,
    );
  }
  // 具体实体名仍然严格：不相关的近名地点不能被类别宽召回带出来。
  assert.equal(rankSearchMatches(markers, '尚瑞便利店', (marker) => [marker.label], 6).length, 0);

  // 工具实现必须显式传参，不依赖 rankSearchMatches 的默认值。
  const toolSources = [
    readFileSync(new URL('../../apps/web/lib/assistant/tools/places.ts', import.meta.url), 'utf8'),
    readFileSync(new URL('../../apps/web/lib/assistant/tools/site.ts', import.meta.url), 'utf8'),
    readFileSync(new URL('../../apps/web/lib/assistant/tools/transit.ts', import.meta.url), 'utf8'),
  ];
  assert.match(toolSources[0]!, /strictEntity: !isBarePlaceCategoryQuery\(query\)/u);
  assert.match(toolSources[1]!, /strictEntity: !isBarePlaceCategoryQuery\(query\)/u);
  // 线路工具区分线路号与站名：线路号严格，站名宽召回。
  assert.match(toolSources[2]!, /strictEntity: lineNumberOnly/u);
});

await test('类型后缀约束实体类别并给出同名消歧说明', () => {
  const constraint = detectEntityTypeConstraint('花城广场地铁站是地铁站吗');
  assert.equal(constraint?.term, '花城广场地铁站');
  assert.equal(constraint?.baseName, '花城广场');
  assert.equal(constraint?.category, 'metro-station');
  const disambiguation = buildEntityTypeDisambiguation({
    constraint: constraint!,
    markers: [
      { label: '花城广场地铁站', categoryId: 'bus-stop' },
      { label: '花城广场', categoryId: 'metro-station' },
    ],
    lines: [{ name: '1号线', stationNames: ['花城广场'] }],
  });
  assert.match(disambiguation.note, /公交站/);
  assert.match(disambiguation.note, /地铁站是「花城广场」（1号线）/);
  assert.deepEqual(
    disambiguation.candidates.map((candidate) => candidate.label),
    ['花城广场地铁站', '花城广场'],
  );
  assert.equal(detectEntityTypeConstraint('附近有停车场吗'), undefined);
  assert.equal(detectEntityTypeConstraint('去花城广场地铁站怎么走')?.baseName, '花城广场');
  assert.equal(detectEntityTypeConstraint('到临东站公交站')?.baseName, '临东站');
});

await test('多跳/否定/亲子组合查询有结构化能力', () => {
  const waypoint = detectWaypointQuery('从临东大学北门坐317到临东站，再换地铁去冰岭西路');
  assert.equal(waypoint?.origin, '临东大学北门');
  assert.equal(waypoint?.transfer, '临东站');
  assert.equal(waypoint?.destination, '冰岭西路');
  const guidance = buildWaypointGuidance(waypoint!);
  assert.match(guidance, /暂不支持一次性规划/u);
  assert.match(guidance, /临东大学北门→临东站/u);
  assert.match(guidance, /临东站→冰岭西路/u);
  assert.equal(detectWaypointQuery('从临东站到机场怎么走'), undefined);

  const exclusion = detectExclusionQuery('哪些公交线路不经过临东站');
  assert.equal(exclusion?.stationName, '临东站');
  assert.equal(exclusion?.mode, 'bus');
  const excluded = findLinesExcludingStation(
    [
      { name: '3路', mode: 'bus', stationNames: ['临东站', '临东大学'] },
      { name: '5路', mode: 'bus', stationNames: ['市府广场'] },
      { name: '1号线', mode: 'metro', stationNames: ['临东站'] },
    ],
    exclusion!,
  );
  assert.deepEqual(
    excluded.map((line) => line.name),
    ['5路'],
  );
  assert.match(buildExclusionSnippet(excluded, exclusion!, 'zh-CN'), /只覆盖已收录线路/u);

  const family = buildPlaceQueryCandidates('松山湖附近适合带孩子玩的地方');
  assert.ok(family.includes('景点'));
  assert.ok(family.includes('公园绿地'));
});

await test('站点设施倒排与出口距离可检索', () => {
  const stations = [
    {
      sourceId: 's1',
      lineName: '10号线',
      stationName: '临东站',
      layers: [],
      facilities: [{ type: 'nursing_room', floor: 'B1' }],
      exits: [{ code: 'A', description: '东进站口', placeMarkerId: 'entrance-a' }],
      transfers: [],
      surroundingStationNames: [],
    },
    {
      sourceId: 's2',
      lineName: '10号线',
      stationName: '方形广场',
      layers: [],
      facilities: [{ type: 'nursing-room' }],
      exits: [],
      transfers: [],
      surroundingStationNames: [],
    },
    {
      sourceId: 's3',
      lineName: '3号线',
      stationName: '临东站',
      layers: [],
      facilities: [],
      exits: [{ code: 'B', placeMarkerId: 'entrance-b' }],
      transfers: [],
      surroundingStationNames: [],
    },
  ];
  const facilityQuery = detectStationFacilityQuery('哪个地铁站有母婴室');
  assert.equal(facilityQuery?.label, '母婴室');
  assert.equal(normalizeFacilityType('nursing_room'), 'nursing-room');
  const matches = findStationsWithFacility(stations as never, 'nursing-room');
  assert.deepEqual(
    matches.map((match) => match.stationName),
    ['方形广场', '临东站'],
  );
  assert.match(buildFacilityMissingGuidance('母婴室'), /未登记/);

  const exits = findStationExits({
    stationName: '临东站',
    stations: stations as never,
    markers: [
      {
        id: 'station',
        label: '临东站',
        categoryId: 'metro-station',
        geometry: { type: 'Point', coordinates: [0, 0] },
      },
      {
        id: 'entrance-a',
        label: '东进站口',
        categoryId: 'metro-entrance',
        geometry: { type: 'Point', coordinates: [95, 0] },
      },
      {
        id: 'entrance-b',
        label: 'B 出口',
        categoryId: 'metro-entrance',
        geometry: { type: 'Point', coordinates: [107, 0] },
      },
    ],
  });
  assert.deepEqual(
    exits.map((exit) => [exit.code, exit.distance]),
    [
      ['A', 95],
      ['B', 107],
    ],
  );
  assert.equal(findStationMention('离临东站最近的地铁出口', stations as never), '临东站');
});

await test('站点描述与结构化线路集合冲突时以实体为准', () => {
  const stations = [
    { stationName: '临东站', lineName: '3号线', transfers: [{ line: '10号线' }] },
    { stationName: '临东站', lineName: '10号线', transfers: [{ line: '3号线' }] },
  ];
  const conflict = checkStationDescriptionConsistency({
    description: '6 号线和 10 号线换乘',
    stations,
  });
  assert.equal(conflict.conflict, true);
  assert.deepEqual(conflict.structuredLines, ['3号线', '10号线']);
  assert.match(
    reconcileDescriptionWithLines({
      description: '6 号线和 10 号线换乘',
      structuredLines: conflict.structuredLines,
    }) ?? '',
    /以结构化站点实体为准/u,
  );
  assert.equal(
    reconcileDescriptionWithLines({
      description: '3 号线和 10 号线换乘',
      structuredLines: conflict.structuredLines,
    }),
    '3 号线和 10 号线换乘',
  );
  const index = buildStationLineIndex(stations);
  assert.deepEqual(index.get('临东站'), ['3号线', '10号线']);
  assert.equal(
    checkStationDescriptionConsistency({ description: '3 号线和 10 号线', stations }).conflict,
    false,
  );
});

await test('零结果状态区分近名、澄清、降级与不可用', () => {
  const clarification = detectClarificationState('那个广场几点关门', [
    '市府广场',
    '飞达广场',
    '临东站',
  ]);
  assert.equal(clarification?.category, '广场');
  assert.deepEqual(clarification?.candidates, ['市府广场', '飞达广场']);
  assert.match(
    buildOutcomeGuidance({ outcome: 'clarification', clarification: clarification! }),
    /先问用户具体指哪一个/,
  );
  assert.deepEqual(findSimilarEntityNames('万达广场', ['飞达广场', '临东站']), ['飞达广场']);
  assert.match(
    buildOutcomeGuidance({ outcome: 'name_similar', similarNames: ['飞达广场'] }),
    /不是同一对象/,
  );
  assert.match(
    buildOutcomeGuidance({ outcome: 'degraded', failedSources: ['Wiki'] }),
    /不能说“站内没有收录”/,
  );
  assert.match(
    buildOutcomeGuidance({ outcome: 'unavailable', failedSources: ['Wiki'] }),
    /暂时无法检索/,
  );
  assert.match(buildOutcomeGuidance({ outcome: 'empty' }), /没有匹配/);
});

await test('输出后校验：白名单外域名、Wiki 断言与否定句引用', () => {
  const references = [
    {
      id: 1,
      title: '临东站',
      source: '地点',
      href: '/map?marker=marker-1',
      snippet: '地铁站',
    },
    {
      id: 2,
      title: '临东站',
      source: 'Wiki',
      href: 'https://wiki.shangxiaoguan.top/wiki/临东站',
      snippet: '条目',
    },
  ];
  const fabricated = sanitizeAssistantOutput(
    '打开 [地图](https://yuchengtong.map/map?marker=marker-1)，或看 https://evil.example.com/x',
    references,
  );
  assert.match(fabricated.text, /\[\u5730\u56fe\]\(\/map\?marker=marker-1\)/u);
  assert.doesNotMatch(fabricated.text, /yuchengtong\.map|evil\.example/u);

  const noWiki = sanitizeAssistantOutput('Wiki 中也没有找到相关资料 [1][2]。', [references[0]!]);
  assert.match(noWiki.text, /站内没有找到/u);
  assert.doesNotMatch(noWiki.text, /Wiki/u);
  assert.doesNotMatch(noWiki.text, /\[\d+\]/u);

  const withWiki = sanitizeAssistantOutput('Wiki 中没有找到相关资料。', references);
  assert.match(withWiki.text, /Wiki 中没有找到/u);
  assert.equal(withWiki.changed, false);

  const allowed = sanitizeAssistantOutput(
    '条目在 [Wiki](https://wiki.shangxiaoguan.top/wiki/临东站) 里。',
    references,
  );
  assert.equal(allowed.changed, false);
});

await test('路由级回答恢复：正常 [n]/表格不降级，空与真截断才重试', () => {
  // 正常回答：以引用编号、表格行、完整粗体结尾都不算截断。
  assert.equal(classifyAssistantAnswerState('末班车 22:00。[1]'), 'complete');
  assert.equal(classifyAssistantAnswerState('| 线路 | 首班 |\n| --- | --- |'), 'complete');
  assert.equal(classifyAssistantAnswerState('**重点是换乘。**'), 'complete');
  assert.equal(
    decideAnswerRecovery({ text: '末班车 22:00。[1]', hadToolCalls: false, retried: false }).action,
    'accept',
  );
  assert.equal(
    decideAnswerRecovery({
      text: '| 线路 | 首班 |\n| --- | --- |',
      hadToolCalls: false,
      retried: false,
    }).action,
    'accept',
  );

  // 空内容：第一次重试，第二次兜底；有工具调用时先继续工具。
  assert.equal(classifyAssistantAnswerState('   '), 'empty');
  assert.equal(
    decideAnswerRecovery({ text: '', hadToolCalls: false, retried: false }).action,
    'retry',
  );
  assert.equal(
    decideAnswerRecovery({ text: '', hadToolCalls: false, retried: true }).action,
    'fallback',
  );
  assert.equal(
    decideAnswerRecovery({ text: '', hadToolCalls: true, retried: false }).action,
    'accept',
  );

  // 真正截断：未闭合代码块/方括号/粗体/半句。
  assert.equal(classifyAssistantAnswerState('开头\n```ui\n{"type":"place_list"'), 'truncated');
  assert.equal(classifyAssistantAnswerState('参考 [1'), 'truncated');
  assert.equal(classifyAssistantAnswerState('这是未闭合的**粗体'), 'truncated');
  assert.equal(classifyAssistantAnswerState('首班 06:00，'), 'truncated');
  assert.equal(
    decideAnswerRecovery({ text: '参考 [1', hadToolCalls: false, retried: false }).action,
    'retry',
  );

  const references = [
    {
      id: 1,
      title: '3路',
      source: '线路',
      href: '/map?line=3',
      snippet: '首班 06:00，末班 22:00',
    },
  ];
  const webFallback = buildFallbackAnswer({ references, locale: 'zh-CN' });
  assert.match(webFallback, /模型没有生成完整回答/);
  assert.match(webFallback, /3路/);
  assert.match(webFallback, /\[1\]/);
  assert.doesNotMatch(webFallback, /\/map\?line=3/);
  assert.deepEqual(buildFallbackFollowUps('zh-CN'), ['再试一次', '换个问法']);

  const qqFallback = buildFallbackAnswer({ references, locale: 'zh-CN', channel: 'qq-group' });
  assert.match(qqFallback, /雨城通里搜一下/);
  assert.doesNotMatch(qqFallback, /\[1\]|\/map|打开|页面|入口|按钮/);
  assert.deepEqual(buildFallbackFollowUps('zh-CN', 'qq-group'), []);
  assert.match(buildFallbackAnswer({ references: [], locale: 'zh-CN' }), /没有检索到/);
});

await test('预检索按意图裁剪来源', () => {
  const timetable = planRetrievalSources({ query: '3路末班几点' });
  assert.equal(timetable.wiki, false);
  assert.equal(timetable.social, false);
  assert.equal(timetable.markers, false);
  assert.equal(timetable.services, false);
  assert.equal(timetable.categories, false);
  assert.equal(timetable.administrativeAreas, false);

  const nearby = planRetrievalSources({ query: '临东站附近有什么', nearbyIntent: true });
  assert.equal(nearby.wiki, false);
  assert.equal(nearby.social, false);
  assert.equal(nearby.markers, true);

  const announcement = planRetrievalSources({ query: '明天有停运公告吗' });
  assert.equal(announcement.wiki, false);
  assert.equal(announcement.social, false);
  assert.equal(announcement.categories, false);

  const wiki = planRetrievalSources({ query: '临东站的历史 Wiki' });
  assert.equal(wiki.wiki, true);
  assert.equal(wiki.social, false);
  assert.equal(wiki.markers, false);

  const general = planRetrievalSources({ query: '临东有哪些值得去的地方' });
  assert.equal(general.wiki, true);
  assert.equal(general.social, true);
  assert.equal(general.markers, true);
});

await test('编号线路工具匹配带完整边界（881 不命中 K881，70 不命中 170）', () => {
  assert.equal(getTransitLineMatchScore('881路', '881路'), 3);
  assert.equal(getTransitLineMatchScore('K881路', '881路'), 0);
  assert.equal(getTransitLineMatchScore('170路', '70路'), 0);
  assert.equal(getTransitLineMatchScore('70路', '70路'), 3);
  assert.equal(getTransitLineMatchScore('K3路', '3路'), 0);
  assert.equal(getTransitLineMatchScore('3号线', '3号线'), 3);
  assert.equal(getTransitLineMatchScore('881路支线', '881路'), 2);
});

console.log(`\n${passed} 项问一问质量检查通过。`);
