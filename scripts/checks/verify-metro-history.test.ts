import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOpenMapCityBundleFromSources,
  clearOpenMapCitySourceCache,
} from '../../apps/web/lib/openmap-city-source';
import {
  buildMetroCityDataset,
  buildMetroCrossCityCityIndexFromSources,
  clearMetroCrossCityIndexCache,
  queryMetroStation,
  runMetroQuery,
  searchMetroAcrossCities,
} from '../../apps/web/lib/openmap-metro-query';
import { parseOpenMapCityStations } from '../../apps/web/lib/openmap-transit-network';

// 依据 2026-12-05 采样的 city/changchun/data_{stations,lines,opening_history}.js。
// 保留真实 ID、现旧名与「except removed 后区段恢复」语义；坐标、站序和事件区段精简。
// https://centralgo.site/dev/openmap/city/changchun/data_opening_history.js
const city = { id: 'changchun', name: '长春', status: 'active', available: true };
const now = new Date('2026-12-05T12:00:00+08:00');
const stationsSource = `const stationsData = {
  '0125': { type: 'tsf', x: 0, y: 0, cn: '长春站' },
  '0323': { type: 'dot', x: 1, y: 0, cn: '辽宁路', en: 'Liaoning Lu' },
  '0325': { type: 'dot', x: 2, y: 0, cn: '芙蓉桥' },
  '0330': { type: 'dot', x: 3, y: 0, cn: '湖西桥' },
  '0343B': { type: 'dot', x: 4, y: 0, cn: '临河街', en: 'Linhe Jie' },
  '0343A': { type: 'dot', x: 4, y: 1, cn: '卫星路', en: 'Weixing Lu' },
  '0343': { type: 'tsf', x: 4, y: 2, cn: '职业技术大学', en: 'Zhiye Jishu Daxue',
    aliases: ['职业学院', '临河街', '卫星路'] }
};`;
const linesSource = `const linesData = [
  { id: 'CCM03', name: '3号线', color: '#009943', stationIds: ['0125','0323','0325','0330','0343'] },
  { id: 'CCM04', name: '4号线', color: '#7D4697', stationIds: ['0343'] }
];`;
const openingHistorySource = `const CGO_OPENING_HISTORY = [
  { date: '2006-12-26', kind: 'line-state', lineId: 'CCM03', from: '0125', to: '0343' },
  { date: '2021-03-08', ops: [
    { kind: 'line-state', lineId: 'CCM03', state: 'suspended', from: '0125', to: '0330',
      except: [{ sid: '0323', state: 'removed' }] }
  ] },
  { date: '2021-12-31', kind: 'line-state', lineId: 'CCM03',
    segments: [{ from: '0125', to: '0330' }] }
];
const CGO_OFFSTATION_PLATFORMS = [
  { id: '0343B', of: '0343', line: 'CCM03' },
  { id: '0343A', of: '0343', line: 'CCM04' }
];`;

function buildIndexes(options: { stations?: string; lines?: string } = {}) {
  const stations = options.stations ?? stationsSource;
  const lines = options.lines ?? linesSource;
  const bundle = buildOpenMapCityBundleFromSources({
    city,
    files: { stations, lines, openingHistory: openingHistorySource },
    sourceUrl: 'https://offline.invalid',
    now,
  });
  const full = buildMetroCityDataset({
    city,
    stationsSource: stations,
    linesSource: lines,
    bundle,
    now,
  });
  const light = buildMetroCrossCityCityIndexFromSources({
    city,
    stationsSource: stations,
    linesSource: lines,
    openingHistorySource,
    now,
  });
  return { bundle, full, light };
}

test('共享站点解析保留有效别名，过滤空项和非字符串并去重', () => {
  const source = stationsSource.replace(
    "['职业学院', '临河街', '卫星路']",
    "['职业学院', ' 临河街 ', '卫星路', '', ' ', null, 123, '临河街']",
  );
  const station = parseOpenMapCityStations(source).find((item) => item.id === '0343');
  assert.deepEqual(station?.aliases, ['职业学院', '临河街', '卫星路']);
});

test('辽宁路的 except removed 不被后续区段 open 复活，两索引排除但芙蓉桥恢复', () => {
  const { bundle, full, light } = buildIndexes();
  assert.ok(bundle.dataStatus.excludedStationIds.includes('0323'));
  assert.equal(full.stationById.has('0323'), false);
  assert.equal(full.lineById.get('CCM03')?.stationIds.includes('0323'), false);
  assert.equal(
    light.stations.some((station) => station.id === '0323'),
    false,
  );
  const missing = queryMetroStation(full, '辽宁路');
  assert.ok(!missing.ok && missing.error === 'not_found');
  assert.equal(full.stationById.get('0325')?.opened, true);
  assert.equal(light.stations.find((station) => station.id === '0325')?.opened, true);
  assert.ok(light.lines.some((line) => line.id === 'CCM03'));
});

test('轻量沿革过滤使用注入日期，不提前移除未来才拆除的辽宁路', () => {
  const light = buildMetroCrossCityCityIndexFromSources({
    city,
    stationsSource,
    linesSource,
    openingHistorySource,
    now: new Date('2020-12-05T12:00:00+08:00'),
  });
  assert.equal(light.stations.find((station) => station.id === '0323')?.opened, true);
});

test('幽灵站台不入任一索引，即使反例把幽灵 ID 误放进线路站序', () => {
  const contaminatedLines = linesSource.replace(
    "stationIds: ['0343']",
    "stationIds: ['0343A','0343B','0343']",
  );
  for (const lines of [linesSource, contaminatedLines]) {
    const { full, light } = buildIndexes({ lines });
    for (const id of ['0343A', '0343B']) {
      assert.equal(full.stationById.has(id), false, id);
      assert.equal(
        light.stations.some((station) => station.id === id),
        false,
        id,
      );
      assert.equal(
        full.lines.some((line) => line.stationIds.includes(id)),
        false,
        id,
      );
    }
    assert.equal(full.stationById.get('0343')?.opened, true);
  }
});

test('职业技术大学的三个旧名单城与跨城均精确指向现站并保留3、4号线', async () => {
  const { full, light } = buildIndexes();
  clearMetroCrossCityIndexCache();
  for (const query of ['职业技术大学', '职业学院', '临河街', '卫星路']) {
    const detail = queryMetroStation(full, query);
    assert.ok(detail.ok, query);
    if (!detail.ok) continue;
    assert.equal(detail.station.id, '0343');
    assert.equal(detail.station.name, '职业技术大学');
    assert.deepEqual(
      detail.station.lines.map((line) => line.id),
      ['CCM03', 'CCM04'],
    );
    const cross = await searchMetroAcrossCities({
      query,
      cities: [city],
      kind: 'station',
      loadCityIndex: async () => light,
      cacheKey: 'history-aliases',
      backgroundFill: false,
    });
    assert.equal(cross.total, 1, query);
    assert.equal(cross.candidates[0]?.id, '0343');
    assert.equal(cross.candidates[0]?.name, '职业技术大学');
    assert.equal(cross.candidates[0]?.enName, 'Zhiye Jishu Daxue');
    assert.equal(cross.candidates[0]?.match, 'exact');
    assert.deepEqual(
      cross.candidates[0]?.lines?.map((line) => line.name),
      ['3号线', '4号线'],
    );
  }
});

test('没有英文名时不把第一个旧名当作 enName', () => {
  const { light } = buildIndexes({
    stations: stationsSource.replace("en: 'Zhiye Jishu Daxue',", ''),
  });
  const current = light.stations.find((station) => station.id === '0343');
  assert.equal(current?.name, '职业技术大学');
  assert.equal(current?.enName, undefined);
  assert.ok(current?.normalizedNames.includes('职业学院'));
});

test('关闭线路不进入轻量索引，区段站序支持仅 stationIds-wayN 的线路', () => {
  const light = buildMetroCrossCityCityIndexFromSources({
    city,
    stationsSource,
    linesSource: `const linesData = [
      { id: 'CCM03', name: '3号线', color: '#009943', 'stationIds-way1': ['0125','0323','0325','0330','0343'] },
      { id: 'CCM04', name: '4号线', color: '#7D4697', stationIds: ['0343'] }
    ];`,
    openingHistorySource: openingHistorySource.replace(
      'const CGO_OPENING_HISTORY = [',
      "const CGO_OPENING_HISTORY = [{ date: '2026-01-01', kind: 'line-state', lineId: 'CCM04', state: 'removed' },",
    ),
    now,
  });
  assert.deepEqual(
    light.lines.map((line) => line.id),
    ['CCM03'],
  );
  assert.equal(
    light.stations.some((station) => station.id === '0323'),
    false,
  );
  assert.deepEqual(
    light.stations.find((station) => station.id === '0343')?.lines.map((line) => line.name),
    ['3号线'],
  );
});

test('非法沿革和非法幽灵表均拒绝构建，不静默恢复老站', () => {
  for (const history of [
    'const CGO_OPENING_HISTORY = invalid;',
    'const CGO_OPENING_HISTORY = {};',
    'const CGO_OPENING_HISTORY = []; const CGO_OFFSTATION_PLATFORMS = invalid;',
    'const CGO_OPENING_HISTORY = []; const CGO_OFFSTATION_PLATFORMS = {};',
  ]) {
    assert.throws(() =>
      buildMetroCrossCityCityIndexFromSources({
        city,
        stationsSource,
        linesSource,
        openingHistorySource: history,
        now,
      }),
    );
  }
});

test('真实 loader 读取沿革；404 正常缺省，网络与格式错误返回 partial 且无假候选', async (t) => {
  for (const mode of ['valid', '404', '503', 'network', 'malformed', 'bad-platforms'] as const) {
    await t.test(mode, async (t) => {
      clearMetroCrossCityIndexCache();
      clearOpenMapCitySourceCache();
      const requested: string[] = [];
      t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
        const path = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        ).pathname;
        requested.push(path);
        if (path === '/city/data.js') {
          return new Response(`const CITY_REGISTRY = { changchun: ${JSON.stringify(city)} };`);
        }
        if (path.endsWith('/data_stations.js')) return new Response(stationsSource);
        if (path.endsWith('/data_lines.js')) return new Response(linesSource);
        if (path.endsWith('/data_opening_history.js')) {
          if (mode === '404' || mode === '503') return new Response('', { status: Number(mode) });
          if (mode === 'network') throw new TypeError('offline history failure');
          if (mode === 'malformed') return new Response('const CGO_OPENING_HISTORY = invalid;');
          if (mode === 'bad-platforms')
            return new Response(
              'const CGO_OPENING_HISTORY = []; const CGO_OFFSTATION_PLATFORMS = {};',
            );
          return new Response(openingHistorySource);
        }
        assert.fail(`Unexpected fetch: ${path}`);
      });
      const result = await runMetroQuery(
        { station: '辽宁路' },
        {
          baseUrl: `https://history-${mode}.invalid`,
          crossCity: { cacheKey: `history-loader-${mode}`, backgroundFill: false },
        },
      );
      assert.ok(result.ok && result.kind === 'cross-city');
      if (!result.ok || result.kind !== 'cross-city') return;
      assert.equal(result.total, mode === '404' ? 1 : 0);
      assert.equal(result.partial, !['valid', '404'].includes(mode));
      assert.equal(result.scannedCityCount, ['valid', '404'].includes(mode) ? 1 : 0);
      assert.deepEqual(requested.sort(), [
        '/city/changchun/data_lines.js',
        '/city/changchun/data_opening_history.js',
        '/city/changchun/data_stations.js',
        '/city/data.js',
      ]);
    });
  }
});
