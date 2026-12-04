import assert from 'node:assert/strict';
import test from 'node:test';
import { handleMetroCommand } from '../src/metro.mjs';
import { buildQqBotCardSvg, normalizeCard } from '../src/card-renderer.mjs';

test('多交路卡保留独立支线及接轨站，全站并集不遗漏或重复', async () => {
  const station = (name) => ({ name });
  const line = {
    name: '11号线',
    firstStation: '花桥',
    lastStation: '迪士尼',
    stationCount: 6,
    stations: ['花桥', '嘉定新城', '迪士尼', '嘉定北', '嘉定西', '白银路'].map(station),
    ways: [
      { name: '花桥—迪士尼', stations: ['花桥', '嘉定新城', '迪士尼'].map(station) },
      {
        name: '嘉定北—迪士尼',
        stations: ['嘉定北', '嘉定西', '白银路', '嘉定新城', '迪士尼'].map(station),
      },
    ],
  };
  const result = await handleMetroCommand({
    command: 'metroline',
    args: '上海 11号线',
    config: { yct: { baseUrl: 'http://test' }, railway: { stationMedia: false } },
    fetchImpl: async (url) => ({
      ok: true,
      json: async () =>
        String(url).includes('station=')
          ? { kind: 'station', station: { lines: [] } }
          : { kind: 'line', city: { name: '上海' }, line },
    }),
  });
  const card = normalizeCard(result.card);
  assert.deepEqual(card.branches, [
    { name: '嘉定北—迪士尼', junction: '嘉定新城', stations: ['嘉定北', '嘉定西', '白银路'] },
  ]);
  const names = [...card.stations.map((s) => s.name), ...card.branches.flatMap((b) => b.stations)];
  assert.equal(new Set(names).size, 6);
  assert.equal(names.length, 6);
  const svg = buildQqBotCardSvg(card);
  for (const name of names) assert.ok(svg.includes('>' + name + '</text>'));
  assert.match(svg, /主交路 3 站 · 全线 6 站/);
});

test('环线上下使用门形正交连接', () => {
  const svg = buildQqBotCardSvg({
    type: 'metro-line',
    city: '测试',
    name: '环线',
    isLoop: true,
    stations: ['A', 'B', 'C', 'D'].map((name) => ({ name })),
  });
  assert.match(svg, /data-loop-join="top" d="M [^"]+ V [^"]+ H [^"]+ V /);
  assert.match(svg, /data-loop-join="bottom" d="M [^"]+ V [^"]+ H [^"]+ V /);
  assert.doesNotMatch(svg, /data-loop-join="[^"]+" d="[^"]* C /);
});

test('车站无有效首末班隐藏整个区域，有一项时刻即显示', () => {
  for (const directions of [
    [],
    [{ destination: '终点', first: '', last: '' }],
    [{ destination: '终点', first: '06:00', last: '' }],
  ]) {
    const svg = buildQqBotCardSvg({
      type: 'metro-station',
      city: '测试',
      name: '测试站',
      lines: [],
      directions,
      timetableNote: '无数据占位',
    });
    assert.equal(svg.includes('>首末班</text>'), directions[0]?.first === '06:00');
    assert.ok(!svg.includes('无数据占位'));
  }
});
