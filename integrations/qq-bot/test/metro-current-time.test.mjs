import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMetroCommand } from '../src/metro.mjs';
import { buildQqBotCardSvg } from '../src/card-renderer.mjs';
const config = { yct: { baseUrl: 'http://test' }, railway: { stationMedia: false } };
async function query(directions) {
  return handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 测试站',
    config,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        kind: 'station',
        city: { name: '沈阳' },
        station: { name: '测试站', lines: [], exits: [], timetable: { directions } },
      }),
    }),
  });
}
test('查询时只选当前季节与工作休息日一套，图文一致', async (t) => {
  const direction = {
    destination: '终点',
    firstWorkday: '05:00',
    firstRestday: '06:00',
    lastSummer: '23:00',
    lastWinter: '22:00',
  };
  for (const [stamp, first, last] of [
    ['2026-12-04T12:00:00Z', '05:00', '22:00'],
    ['2026-07-05T12:00:00Z', '06:00', '23:00'],
    ['2026-07-06T12:00:00Z', '05:00', '23:00'],
    ['2026-12-06T12:00:00Z', '06:00', '22:00'],
    // UTC 周五晚间已是北京时间周六，同时跨入四月夏季边界。
    ['2028-03-31T17:00:00Z', '06:00', '23:00'],
  ]) {
    t.mock.method(Date, 'now', () => Date.parse(stamp));
    const result = await query([direction]);
    assert.deepEqual(result.card.directions, [{ destination: '终点', first, last }]);
    assert.match(result.reply, new RegExp(`首班${first} 末班${last}`));
    assert.doesNotMatch(result.reply, /夏季|冬季|工作日|休息日|来源|说明/);
    t.mock.restoreAll();
  }
});
test('仅方向名或非法时刻不算首末班，空出口图文都隐藏', async () => {
  const result = await query([{ destination: '终点', first: 'bad', last: '99:99' }]);
  assert.doesNotMatch(result.reply, /首末班|出入口|未收录|未标注/);
  const svg = buildQqBotCardSvg(result.card);
  assert.doesNotMatch(svg, />首末班<|>出入口</);
});
