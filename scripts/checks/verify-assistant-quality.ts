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
import { isBarePlaceCategoryQuery } from '../../apps/web/lib/assistant/place-synonyms';
import { buildAssistantContextBlock } from '../../apps/web/lib/assistant/chat';
import { getTransitLineMatchScore } from '../../apps/web/lib/assistant/tools/transit';
import {
  buildEmptyRetrievalGuidance,
  rankSearchMatches,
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
  assert.equal(
    rankSearchMatches(markers, '尚瑞便利店', (marker) => [marker.label], 6).length,
    0,
  );

  // 工具实现必须显式传参，不依赖 rankSearchMatches 的默认值。
  const toolSources = [
    readFileSync(
      new URL('../../apps/web/lib/assistant/tools/places.ts', import.meta.url),
      'utf8',
    ),
    readFileSync(new URL('../../apps/web/lib/assistant/tools/site.ts', import.meta.url), 'utf8'),
    readFileSync(
      new URL('../../apps/web/lib/assistant/tools/transit.ts', import.meta.url),
      'utf8',
    ),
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
