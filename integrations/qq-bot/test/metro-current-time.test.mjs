import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMetroCommand } from '../src/metro.mjs';
import { buildQqBotCardSvg } from '../src/card-renderer.mjs';
const config = { yct: { baseUrl: 'http://test' }, railway: { stationMedia: false } };
async function query(directions, context, kind = 'station') {
  return handleMetroCommand({
    command: kind === 'line' ? 'metroline' : 'metrostation',
    args: kind === 'line' ? '长春 5号线' : '沈阳 测试站',
    config,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        kind,
        city: { name: '沈阳' },
        [kind]: {
          name: kind === 'line' ? '5号线' : '测试站',
          lines: [],
          exits: [],
          timetable: { directions, ...(context ? { context } : {}) },
        },
      }),
    }),
  });
}

test('API已判定首末班：夏/冬、工作/休息日context不受机器人Date影响，图文一致', async (t) => {
  const variants = {
    destination: '终点',
    firstWorkday: '05:00',
    firstRestday: '06:00',
    lastSummer: '23:00',
    lastWinter: '22:00',
  };
  for (const [date, dayType, season, dayTypeSource, first, last] of [
    ['2026-12-04', 'workday', 'winter', 'weekday', '05:00', '22:00'],
    ['2026-07-05', 'restday', 'summer', 'weekday', '06:00', '23:00'],
    ['2026-07-06', 'workday', 'summer', 'weekday', '05:00', '23:00'],
    ['2026-12-06', 'restday', 'winter', 'weekday', '06:00', '22:00'],
    // 调休周六按API国历判定工作日，不允许bot按星期覆写。
    ['2027-02-06', 'workday', 'winter', 'national-calendar', '05:00', '22:00'],
    // 城市calendar优先；长春四月仍为冬季，不能套bot原4–10月夏季规则。
    ['2027-04-05', 'restday', 'winter', 'city-calendar', '06:00', '22:00'],
  ]) {
    const context = { date, dayType, season, dayTypeSource, source: 'CGo OpenMap' };
    const direction = { ...variants, first, last };
    for (const stamp of ['2026-12-04T12:00:00Z', '2026-07-05T12:00:00Z']) {
      t.mock.method(Date, 'now', () => Date.parse(stamp));
      try {
        const result = await query([direction], context);
        assert.deepEqual(result.card.directions, [{ destination: '终点', first, last }]);
        assert.match(result.reply, new RegExp(`首班${first} 末班${last}`));
        assert.doesNotMatch(result.reply, /夏季|冬季|工作日|休息日|来源|说明/);
        const svg = buildQqBotCardSvg(result.card);
        assert.ok(svg.includes(first), `${date}卡片首班`);
        assert.ok(svg.includes(last), `${date}卡片末班`);
      } finally {
        t.mock.restoreAll();
      }
    }
  }
});

test('旧API无context：first/last直读，保留的variants不能覆写已选值', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-04T12:00:00Z'));
  const result = await query([
    {
      destination: '终点',
      first: '06:15',
      last: '22:45',
      firstWorkday: '05:00',
      firstRestday: '06:00',
      firstWinter: '05:30',
      lastSummer: '23:00',
      lastWinter: '22:00',
    },
  ]);
  assert.deepEqual(result.card.directions, [
    { destination: '终点', first: '06:15', last: '22:45' },
  ]);
  assert.match(result.reply, /首班06:15 末班22:45/u);
});

test('API仅有variants时不自行推断；部分已选字段只展示该字段', async () => {
  const result = await query([
    {
      destination: '未选择',
      firstWorkday: '05:00',
      firstRestday: '06:00',
      lastSummer: '23:00',
      lastWinter: '22:00',
    },
    { destination: '只选首班', first: '06:15', lastSummer: '23:00', lastWinter: '22:00' },
  ]);
  assert.deepEqual(result.card.directions, [{ destination: '只选首班', first: '06:15' }]);
  assert.match(result.reply, /往只选首班 首班06:15/u);
  assert.doesNotMatch(result.reply, /未选择|末班22:00|末班23:00/u);
});

test('线路卡同样只消费API已选择首末班，不重算月份或工作日', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-07-06T12:00:00Z'));
  const result = await query(
    [
      {
        destination: '终点',
        first: '06:15',
        last: '22:45',
        firstWorkday: '05:00',
        lastSummer: '23:00',
      },
    ],
    { date: '2026-04-06', dayType: 'restday', season: 'winter', source: 'CGo OpenMap' },
    'line',
  );
  assert.deepEqual(result.card.directions, [
    { destination: '终点', first: '06:15', last: '22:45' },
  ]);
  assert.doesNotMatch(result.reply, /首末班|首班|末班/u);
});

test('仅方向名或非法时刻不算首末班，空出口图文都隐藏', async () => {
  const result = await query([{ destination: '终点', first: 'bad', last: '99:99' }]);
  assert.doesNotMatch(result.reply, /首末班|出入口|未收录|未标注/);
  const svg = buildQqBotCardSvg(result.card);
  assert.doesNotMatch(svg, />首末班<|>出入口</);
});
