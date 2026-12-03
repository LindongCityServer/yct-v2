import assert from 'node:assert/strict';
import {
  buildGroundedRetrievalQuery,
  normalizeMessages,
  normalizePreviousReferences,
} from '../../apps/web/lib/assistant/conversation';
import { detectScheduleIntent } from '../../apps/web/lib/assistant/schedule-intent';
import { parseServiceDate } from '../../apps/web/lib/assistant/service-date';
import {
  findEntityNamesInQuery,
  normalizeEntityText,
  normalizeLineName,
  toEntityPinyinKey,
} from '../../apps/web/lib/assistant/entity-normalize';
import { withDeadline } from '../../apps/web/lib/assistant/retrieval-deadline';
import { buildAssistantContextBlock } from '../../apps/web/lib/assistant/chat';
import {
  buildEmptyRetrievalGuidance,
  rankSearchMatches,
} from '../../apps/web/lib/assistant/retrieval';
import { buildLineTimetableReference } from '../../apps/web/lib/assistant/extra-retrieval';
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

console.log(`\n${passed} 项问一问质量检查通过。`);
