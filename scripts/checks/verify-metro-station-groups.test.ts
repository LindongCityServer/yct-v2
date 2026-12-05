import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOpenMapCityBundleFromSources } from '../../apps/web/lib/openmap-city-source';
import {
  buildMetroCityDataset,
  buildMetroCrossCityCityIndexFromSources,
  clearMetroCrossCityIndexCache,
  metroQueryHttpStatus,
  queryMetroLine,
  queryMetroStation,
  runMetroQuery,
  searchMetro,
} from '../../apps/web/lib/openmap-metro-query';
import { groupMetroStations } from '../../apps/web/lib/openmap-metro-station-groups';
import { buildMetroStationTransferInfo } from '../../apps/web/lib/openmap-metro-transfer-policy';
import { handleCommand } from '../../integrations/qq-bot/src/commands.mjs';
import { normalizeCard, buildQqBotCardSvg } from '../../apps/web/lib/qq-bot-card';
import {
  clearMetroPendingChoice,
  handleMetroCommand,
} from '../../integrations/qq-bot/src/metro.mjs';

// 精简记录依据福州公开站点/线路文件（2026-12-05）：M113 三叉街、BE09 三叉街(滨海快线)。
// https://centralgo.site/dev/openmap/city/fuzhou/data_stations.js
// https://centralgo.site/dev/openmap/city/fuzhou/data_lines.js
// 其余同名/铁路/出口/首末班为专门构造的离线反例，不代表福州实际运营资料。
const city = { id: 'fuzhou', name: '福州', status: 'active', available: true };
const stationsSource = `const stationsData = {
  M113: { type: 'dot', x: 837.3, y: 722.5, cn: '三叉街', en: 'Sanchajie' },
  BE09: { type: 'dot', x: 816, y: 722.5, cn: '三叉街(滨海快线)', en: 'Sanchajie (Binhai Express)' },
  A1: { type: 'dot', x: 0, y: 0, cn: '人民广场', en: 'Square One' },
  A2: { type: 'dot', x: 1, y: 0, cn: '人民广场', en: 'Square Two' },
  M104: { type: 'dot', x: 3, y: 0, cn: '福州火车站', en: 'Fuzhou Railway Station' },
  Q1: { type: 'dot', x: 4, y: 0, cn: '福州火车站', en: 'Fuzhou Railway Station' },
  X1: { type: 'dot', x: 5, y: 0, cn: '独立站' },
  X2: { type: 'dot', x: 6, y: 0, cn: '独立站' },
  Y1: { type: 'dot', x: 7, y: 0, cn: '三叉街(西)' },
  Z1: { type: 'dot', x: 8, y: 0, cn: '三叉街南站' },
  R1: { type: 'rdot', x: 9, y: 0, cn: '三叉街' },
  R2: { type: 'dot', x: 10, y: 0, cn: '福州火车站' },
  R3: { type: 'railway', x: 11, y: 0, cn: '人民广场' },
  U1: { type: 'no', x: 12, y: 0, cn: '人民广场' }
};`;
const linesSource = `const linesData = [
  { id: 'M1', name: '1号线', color: '#d7000f', stationIds: ['M104','A1','M113','X1','X2'] },
  { id: 'BE', name: '滨海快线', color: '#18958D', 'stationIds-way1': ['Q1','A2','BE09','Y1','Z1'] },
  { id: 'M3', name: '3号线', stationIds: ['R3','U1'] },
  { id: 'Rwy', name: '中国铁路', isPointOnly: true, stationIds: ['R1','R2'] },
  { id: 'CR', name: '中国铁路', stationIds: ['R1','R2'] }
];`;
const exits = `const FUZHOU_STATION_EXITS = {
  M113: [{ name: 'A', lines: ['1号线'], desc: '测试北口', bearing: '北' }],
  BE09: [{ name: 'A', lines: ['滨海快线'], desc: '测试南口', bearing: '南', closed: true },
         { name: 'B', lines: ['滨海快线'], desc: '测试东口' }]
};`;
// 依据 2026-12-05 采样的 city/fuzhou/data_virtual_transfers.js：福州无免费站外换乘，
// 三叉街两站按付费出站换乘登记（各自计费）。
const virtualTransfersSource = `const VIRTUAL_FREE_TRANSFER_MAP = {};
const VIRTUAL_FREE_CONNECT_LINES = [];
const VIRTUAL_TRANSFER_MAP = { M113: ['BE09'], BE09: ['M113'] };
const VIRTUAL_CONNECT_LINES = [{ from: 'M113', to: 'BE09' }];`;
const timetableSource = `const GLOBAL_SCHEDULE_DATA = {
  M1: { M113: { cn: '三叉街', source: '离线测试时刻表', directions: { '象峰': { first: '6:00', last: '22:00' } } } },
  BE: { BE09: { cn: '三叉街(滨海快线)', source: '离线测试时刻表', directions: { '长乐机场': { first: '6:10', last: '22:10' } } } }
};`;

function buildDataset({ withTimetable = true, withExits = true } = {}) {
  const bundle = buildOpenMapCityBundleFromSources({
    city,
    files: { stations: stationsSource, lines: linesSource, ...(withExits ? { exits } : {}) },
    sourceUrl: 'https://offline.invalid',
    now: new Date('2026-12-05T04:00:00Z'),
  });
  const snapshotBefore = JSON.stringify(bundle.snapshot);
  const dataset = buildMetroCityDataset({
    city,
    stationsSource,
    linesSource,
    bundle,
    virtualTransfersSource,
    ...(withTimetable ? { timetableSource } : {}),
    now: new Date('2026-12-05T04:00:00Z'),
  });
  return { dataset, bundle, snapshotBefore };
}

function stationInfo(query: string, options?: Parameters<typeof buildDataset>[0]) {
  const { dataset } = buildDataset(options);
  const result = queryMetroStation(dataset, query);
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error('station not found');
  return result.station;
}

test('三叉街基础名、线路括注、英文别名和两处ID均打开同一份完整详情', () => {
  for (const query of [
    '三叉街',
    '三叉街(滨海快线)',
    '三叉街（滨海快线）',
    'Sanchajie (Binhai Express)',
    'M113',
    'BE09',
  ]) {
    const station = stationInfo(query);
    assert.equal(station.name, '三叉街', query);
    assert.deepEqual(
      station.stationAreas?.map((area) => area.id),
      ['M113', 'BE09'],
    );
    assert.deepEqual(
      station.lines.map((line) => line.id),
      ['M1', 'BE'],
    );
    assert.equal(station.isTransfer, true);
    assert.deepEqual(station.transfer, ['1号线', '滨海快线']);
    assert.equal(station.timetableAvailable, true);
    assert.match(station.timetable?.note ?? '', /离线测试时刻表/u);
    assert.doesNotMatch(station.timetable?.note ?? '', /呼和浩特/u);
    assert.deepEqual(
      station.timetable?.directions.map((direction) => [direction.lineId, direction.first]),
      [
        ['M1', '06:00'],
        ['BE', '06:10'],
      ],
    );
  }
});

test('各站区同编号出口不互相覆盖，保留所属线路、状态与冲突方位', () => {
  const station = stationInfo('三叉街');
  assert.deepEqual(
    station.exits.map((exit) => exit.code),
    ['A', 'B'],
  );
  const exit = station.exits[0]!;
  assert.match(exit.description!, /1号线站区：测试北口/u);
  assert.match(exit.description!, /滨海快线站区：测试南口/u);
  assert.equal(exit.areas?.length, 2);
  assert.deepEqual(
    exit.areas?.map((area) => area.exit.status),
    ['open', 'closed'],
  );
  assert.equal(exit.orientation, undefined, '相冲突的北/南不应被压成一个方向');
  assert.equal(exit.status, undefined, '不同站区的停用状态不应互相覆盖');
});

test('同名地铁站合并，国铁散点/明确铁路类型不并入，含火车站的地铁名称仍保留', () => {
  const station = stationInfo('人民广场');
  assert.deepEqual(
    station.stationAreas?.map((area) => area.id),
    ['A1', 'A2', 'U1'],
  );
  assert.equal(station.opened, true);
  assert.equal(station.stationAreas?.find((area) => area.id === 'U1')?.opened, false);
  assert.deepEqual(
    station.transfer,
    ['1号线', '滨海快线'],
    '未开通站区即便所属线路已部分运营也不能报可换乘',
  );
  assert.equal(
    station.stationAreas?.some((area) => area.id === 'R3'),
    false,
  );
  const railwayName = stationInfo('福州火车站');
  assert.deepEqual(
    railwayName.stationAreas?.map((area) => area.id),
    ['M104', 'Q1'],
  );
  const { dataset } = buildDataset();
  for (const id of ['R1', 'R2', 'R3']) assert.equal(dataset.stationById.has(id), false, id);
  assert.equal(
    dataset.lines.some((line) => ['Rwy', 'CR'].includes(line.id)),
    false,
  );
});

test('原始站序与源拓扑保留；同一线路重名、不明括注、南站后缀不误合并', () => {
  const { dataset, bundle, snapshotBefore } = buildDataset();
  const line = queryMetroLine(dataset, 'BE');
  assert.equal(line.ok, true);
  if (!line.ok) throw new Error('line not found');
  assert.deepEqual(
    line.line.stations.map((station) => station.id),
    ['Q1', 'A2', 'BE09', 'Y1', 'Z1'],
  );
  assert.equal(line.line.stations.find((station) => station.id === 'BE09')?.name, '三叉街');
  assert.equal(line.line.stations.find((station) => station.id === 'BE09')?.transfer, true);
  assert.equal(JSON.stringify(bundle.snapshot), snapshotBefore, '构建查询数据不能修改原始物料拓扑');
  assert.equal(stationInfo('三叉街(西)').name, '三叉街(西)');
  assert.equal(stationInfo('三叉街南站').name, '三叉街南站');
  const duplicate = queryMetroStation(dataset, '独立站');
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.equal(duplicate.error, 'ambiguous');
  const unopenedLine = queryMetroLine(dataset, 'M3');
  assert.equal(unopenedLine.ok, true);
  if (unopenedLine.ok) {
    assert.equal(unopenedLine.line.stations.find((station) => station.id === 'U1')?.opened, false);
    assert.equal(
      unopenedLine.line.unopenedSections.some((section) => section.includes('人民广场')),
      true,
    );
  }
  const search = searchMetro(dataset, '三叉街(滨海快线)');
  assert.equal(search.ok && search.candidates.length, 1);
});

test('缺资料不编造，合并站区仍按成员保留缺失说明', () => {
  const station = stationInfo('三叉街', { withExits: false, withTimetable: false });
  assert.equal(station.exitsAvailable, false);
  assert.equal(station.accessibilityKnown, false);
  assert.deepEqual(station.exits, []);
  assert.equal(station.timetableAvailable, false);
  assert.equal(station.timetable, undefined);
  assert.match(station.timetableNote!, /暂未收录/u);
  assert.match(station.note!, /出站换乘/u);
});

test('线路括注必须可由所属线名验证，铁路记录不参与共享归组函数', () => {
  const grouped = groupMetroStations(
    [
      { id: 'a', name: '三叉街', lineIds: ['M1'] },
      { id: 'b', name: '三叉街（滨海快线）', lineIds: ['BE'] },
      { id: 'c', name: '三叉街（滨海快线）', lineIds: ['M3'] },
      { id: 'r', name: '三叉街', lineIds: ['Rwy'], railway: true },
    ],
    [
      { id: 'M1', name: '1号线' },
      { id: 'BE', name: '滨海快线' },
    ],
  );
  assert.deepEqual(grouped.find((group) => group.id === 'a')?.memberIds, ['a', 'b']);
  assert.deepEqual(grouped.find((group) => group.id === 'c')?.memberIds, ['c']);
  assert.deepEqual(grouped.find((group) => group.id === 'r')?.memberIds, ['r']);
});

test('上游虚拟换乘表区分免费/付费，未收录站保留站内或未知说明', () => {
  const sanchajieStation = stationInfo('三叉街');
  const sanchajie = sanchajieStation.transferInfo![0]!;
  assert.equal(sanchajie.kind, 'out-of-station');
  assert.equal(sanchajie.farePolicy, 'paid');
  assert.equal(sanchajie.summary, '付费出站换乘');
  assert.deepEqual(sanchajie.lineNames, ['1号线 / 滨海快线']);
  assert.equal(sanchajie.source, 'CGo OpenMap 虚拟换乘配置');
  assert.deepEqual(sanchajie.conditions, []);
  assert.equal(sanchajieStation.transferCount, 1);
  const fuzhouStation = stationInfo('福州火车站').transferInfo![0]!;
  assert.equal(fuzhouStation.kind, 'in-station');
  assert.equal(fuzhouStation.summary, '站内换乘');
  const unknown = stationInfo('人民广场').transferInfo![0]!;
  assert.equal(unknown.kind, 'unknown');
  assert.equal(unknown.farePolicy, 'unknown');
  assert.doesNotMatch(unknown.summary, /免费/u);
  const input = {
    cityId: 'shanghai',
    stationNames: ['上海火车站'],
    operatingLineNames: ['1号线', '3号线', '4号线'],
    merged: false,
  };
  const rule = buildMetroStationTransferInfo(input)[0]!;
  assert.equal(rule.farePolicy, 'conditional');
  assert.equal(rule.summary, '免费出站换乘');
  assert.match(rule.conditions.join(''), /30 分钟/u);
  assert.match(rule.conditions.join(''), /单程票/u);
  const freeCard = normalizeCard({
    type: 'metro-station',
    city: '上海',
    name: '上海火车站',
    lines: [],
    transferInfo: [rule],
  })!;
  const freeSvg = buildQqBotCardSvg(freeCard);
  assert.match(freeSvg, /免费出站换乘/u);
  assert.match(freeSvg, /30 分钟/u);
  assert.match(freeSvg, /单程票/u);
  assert.equal(buildMetroStationTransferInfo({ ...input, cityId: 'other' }).length, 0);
  assert.equal(
    buildMetroStationTransferInfo({ ...input, operatingLineNames: ['3号线', '4号线'] }).length,
    0,
  );
  const nanjing = buildMetroStationTransferInfo({
    ...input,
    stationNames: ['南京西路'],
    operatingLineNames: ['12号线', '13号线'],
  });
  assert.equal(nanjing[0]?.farePolicy, 'conditional');
  assert.deepEqual(nanjing[0]?.lineNames, ['12号线', '13号线']);
});

test('大连虚拟换乘按上游表区分西安路付费与华乐广场免费', async () => {
  // 精简自 2026-12-05 采样的 city/dalian/data_{stations,lines,virtual_transfers}.js：
  // 西安路 0113 只登记在付费表（对端 20202/20203 属于 202 路）；
  // 华乐广场 20117/20117-1 登记在免费表（201 路与 201 路区间同名站区）。
  const dalianCity = { id: 'dalian', name: '大连', status: 'active', available: true };
  const dalianStations = `const stationsData = {
    '0113': { type: 'tsf', x: 0, y: 0, cn: '西安路', en: "Xi'an Road" },
    D1: { type: 'dot', x: 1, y: 0, cn: '一二九街' },
    '20202': { type: 'dot', x: 2, y: 0, cn: '锦辉商城' },
    '20203': { type: 'dot', x: 3, y: 0, cn: '解放广场' },
    D2: { type: 'dot', x: 4, y: 0, cn: '星海广场' },
    '20117': { type: 'dot', x: 5, y: 0, cn: '华乐广场', en: 'Huale Square' },
    '20117-1': { type: 'dot', x: 6, y: 0, cn: '华乐广场', en: 'Huale Square' },
    D3: { type: 'dot', x: 7, y: 0, cn: '海昌欣城' },
    D4: { type: 'dot', x: 8, y: 0, cn: '海之韵公园' }
  };`;
  const dalianLines = `const linesData = [
    { id: 'DL1', name: '1号线', color: '#009944', stationIds: ['D1', '0113'] },
    { id: 'DL202', name: '202路', color: '#e35225', stationIds: ['20202', '20203', 'D2'] },
    { id: 'DL201', name: '201路', color: '#e35225', stationIds: ['20117', 'D3'] },
    { id: 'DL201-1', name: '201路区间', color: '#e35225', stationIds: ['20117-1', 'D4'] }
  ];`;
  const dalianVirtualTransfers = `const VIRTUAL_FREE_TRANSFER_MAP = {
    '20117': ['20117-1'],
    '20117-1': ['20117']
  };
  const VIRTUAL_FREE_CONNECT_LINES = [{ from: '20117', to: '20117-1' }];
  const VIRTUAL_TRANSFER_MAP = { '0113': ['20202', '20203'] };
  const VIRTUAL_CONNECT_LINES = [
    { from: '0113', to: '20202' },
    { from: '0113', to: '20203' }
  ];`;
  const bundle = buildOpenMapCityBundleFromSources({
    city: dalianCity,
    files: { stations: dalianStations, lines: dalianLines },
    sourceUrl: 'https://offline.invalid',
  });
  const dataset = buildMetroCityDataset({
    city: dalianCity,
    stationsSource: dalianStations,
    linesSource: dalianLines,
    bundle,
    virtualTransfersSource: dalianVirtualTransfers,
  });
  const xianlu = queryMetroStation(dataset, '西安路');
  assert.ok(xianlu.ok);
  if (!xianlu.ok) throw new Error('missing 西安路');
  const paid = xianlu.station.transferInfo![0]!;
  assert.equal(paid.kind, 'out-of-station');
  assert.equal(paid.farePolicy, 'paid');
  assert.equal(paid.summary, '付费出站换乘');
  assert.deepEqual(paid.lineNames, ['1号线', '202路']);
  assert.equal(xianlu.station.transferCount, 1);
  const huale = queryMetroStation(dataset, '华乐广场');
  assert.ok(huale.ok);
  if (!huale.ok) throw new Error('missing 华乐广场');
  assert.deepEqual(
    huale.station.stationAreas?.map((area) => area.id),
    ['20117', '20117-1'],
  );
  const free = huale.station.transferInfo![0]!;
  assert.equal(free.kind, 'out-of-station');
  assert.equal(free.farePolicy, 'free');
  assert.equal(free.summary, '免费出站换乘');
  assert.deepEqual(free.lineNames, ['201路 / 201路区间']);
  assert.equal(huale.station.transferCount, 1);
  const config = { yct: { baseUrl: 'https://offline.invalid' }, railway: { stationMedia: false } };
  const render = async (response: unknown, userId: string) => {
    const result = await handleMetroCommand({
      command: 'metrostation',
      args: '大连 车站',
      context: { kind: 'c2c', userId },
      config,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => response }),
    });
    return { result, svg: buildQqBotCardSvg(normalizeCard(result.card)!) };
  };
  const paidRender = await render(xianlu, 'dalian-paid-transfer');
  assert.match(paidRender.result.reply, /换乘方式：付费出站换乘/u);
  assert.match(paidRender.result.reply, /1号线 ↔ 202路/u);
  assert.match(paidRender.result.reply, /出站换乘站：锦辉商城（202路）、解放广场（202路）/u);
  assert.match(paidRender.svg, /付费出站换乘/u);
  assert.match(paidRender.svg, /可换乘 1 条/u);
  assert.match(paidRender.svg, /出站换乘站：锦辉商城（202路）、解放广场（202路）/u);
  assert.doesNotMatch(paidRender.svg, /免费出站换乘/u);
  const freeRender = await render(huale, 'dalian-free-transfer');
  assert.match(freeRender.result.reply, /换乘方式：免费出站换乘/u);
  assert.match(freeRender.svg, /免费出站换乘/u);
  assert.match(freeRender.svg, /可换乘 1 条/u);
  assert.doesNotMatch(freeRender.svg, /付费出站换乘/u);
});

test('不同名出站换乘列出具名对端站，国铁同名站保留且不误并', async () => {
  // 依据 2026-12-05 采样的 city/dalian/data_virtual_transfers.js「大连站」组：
  // 0301 大连站 ⇄ DLT 国铁大连站 ⇄ 20108 大连火车站 ⇄ 0207 友好广场。
  // 青泥洼桥（0208）只与 2/5 号线站内换乘，未登记虚拟换乘，不应被并入该链。
  const dalianCity = { id: 'dalian', name: '大连', status: 'active', available: true };
  const dalianStations = `const stationsData = {
    '0301': { type: 'tsf', x: 0, y: 0, cn: '大连站', en: 'Dalian Railway Station' },
    DLT: { type: 'rdot', x: 1, y: 0, cn: '大连站', en: 'Dalian Railway Station' },
    '20108': { type: 'dot', x: 2, y: 0, cn: '大连火车站' },
    '0207': { type: 'dot', x: 3, y: 0, cn: '友好广场' },
    '0208': { type: 'dot', x: 4, y: 0, cn: '青泥洼桥' },
    E3: { type: 'dot', x: 5, y: 0, cn: '东端三' },
    E5: { type: 'dot', x: 6, y: 0, cn: '东端五' },
    E2: { type: 'dot', x: 7, y: 0, cn: '东端二' },
    E1: { type: 'dot', x: 8, y: 0, cn: '东端一' }
  };`;
  const dalianLines = `const linesData = [
    { id: 'DL3', name: '3号线', color: '#009944', stationIds: ['0301', 'E3'] },
    { id: 'DL5', name: '5号线', color: '#7D4697', stationIds: ['0301', '0208', 'E5'] },
    { id: 'DL2', name: '2号线', color: '#0099cc', stationIds: ['0207', '0208', 'E2'] },
    { id: 'DL201', name: '201路', color: '#e35225', stationIds: ['20108', 'E1'] }
  ];`;
  const dalianVirtualTransfers = `const VIRTUAL_FREE_TRANSFER_MAP = {};
  const VIRTUAL_FREE_CONNECT_LINES = [];
  const VIRTUAL_TRANSFER_MAP = {
    '0301': ['0207', '20108', 'DLT'],
    '0207': ['0301', '20108', 'DLT'],
    '20108': ['0301', '0207', 'DLT'],
    DLT: ['0301', '0207', '20108']
  };
  const VIRTUAL_CONNECT_LINES = [];`;
  const bundle = buildOpenMapCityBundleFromSources({
    city: dalianCity,
    files: { stations: dalianStations, lines: dalianLines },
    sourceUrl: 'https://offline.invalid',
  });
  const dataset = buildMetroCityDataset({
    city: dalianCity,
    stationsSource: dalianStations,
    linesSource: dalianLines,
    bundle,
    virtualTransfersSource: dalianVirtualTransfers,
  });
  const dalianStation = queryMetroStation(dataset, '大连站');
  assert.ok(dalianStation.ok);
  if (!dalianStation.ok) throw new Error('missing 大连站');
  const info = dalianStation.station.transferInfo![0]!;
  assert.equal(info.summary, '付费出站换乘');
  assert.deepEqual(info.lineNames, ['3号线 / 5号线', '2号线 / 201路']);
  assert.deepEqual(
    info.counterparts?.map((item) => [item.name, item.lines, item.railway === true]),
    [
      ['友好广场', ['2号线'], false],
      ['大连火车站', ['201路'], false],
      ['大连站', [], true],
    ],
  );
  assert.equal(dalianStation.station.transferCount, 3);
  const qingniwa = queryMetroStation(dataset, '青泥洼桥');
  assert.ok(qingniwa.ok);
  if (!qingniwa.ok) throw new Error('missing 青泥洼桥');
  assert.equal(qingniwa.station.transferInfo, undefined);
  assert.equal(qingniwa.station.transferCount, 1);
  const config = { yct: { baseUrl: 'https://offline.invalid' }, railway: { stationMedia: false } };
  const render = async (response: unknown, userId: string) => {
    const result = await handleMetroCommand({
      command: 'metrostation',
      args: '大连 车站',
      context: { kind: 'c2c', userId },
      config,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => response }),
    });
    return { result, svg: buildQqBotCardSvg(normalizeCard(result.card)!) };
  };
  const dalianRender = await render(dalianStation, 'dalian-station-chain');
  assert.match(
    dalianRender.result.reply,
    /出站换乘站：友好广场（2号线）、大连火车站（201路）、国铁大连站/u,
  );
  assert.match(dalianRender.svg, /出站换乘站：友好广场（2号线）、大连火车站（201路）、国铁大连站/u);
  assert.match(dalianRender.svg, /可换乘 3 条/u);
  const qingniwaRender = await render(qingniwa, 'dalian-qingniwa');
  assert.doesNotMatch(qingniwaRender.result.reply, /出站换乘站/u);
  assert.doesNotMatch(qingniwaRender.svg, /出站换乘站/u);
});

test('未开通单节点不能因所属线部分运营而显示出站免费或可换乘', async () => {
  const city = { id: 'shanghai', name: '上海', status: 'active', available: true };
  const stationsSource = `const stationsData={ A:{type:'no',cn:'上海火车站',x:0,y:0}, B:{type:'dot',cn:'B站',x:1,y:0}, C:{type:'dot',cn:'C站',x:2,y:0} };`;
  const linesSource = `const linesData=[{id:'L1',name:'1号线',color:'#d7000f',stationIds:['B','C','A']},{id:'L3',name:'3号线',color:'#ffcc00',stationIds:['B','C','A']}];`;
  const bundle = buildOpenMapCityBundleFromSources({
    city,
    files: { stations: stationsSource, lines: linesSource },
    sourceUrl: 'https://offline.invalid',
  });
  const dataset = buildMetroCityDataset({ city, stationsSource, linesSource, bundle });
  const response = queryMetroStation(dataset, '上海火车站');
  assert.ok(response.ok);
  assert.equal(response.station.opened, false);
  assert.equal(response.station.isTransfer, false);
  assert.deepEqual(response.station.transfer, []);
  assert.equal(response.station.transferInfo, undefined);
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '上海 上海火车站',
    config: { yct: { baseUrl: 'https://offline.invalid' }, railway: { stationMedia: false } },
    context: { kind: 'c2c', userId: 'unopened-transfer' },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => response }),
  });
  assert.equal(result.card.transferCount, 0);
  const svg = buildQqBotCardSvg(normalizeCard(result.card)!);
  assert.match(svg, /可换乘 0 条/u);
  assert.doesNotMatch(svg, /符合条件免费/u);
});

test('rdot/rtsf 铁路接驳图标的真实地铁站仍入索引，独立国铁散点仍排除', () => {
  const city = { id: 'shanghai', name: '上海', status: 'active', available: true };
  const stationsSource = `const stationsData={ A:{type:'rdot',cn:'上海火车站',x:0,y:0}, B:{type:'rtsf',cn:'上海火车站',x:1,y:0}, R:{type:'rdot',cn:'上海火车站',x:2,y:0}, AE:{type:'dot',cn:'一号终点',x:3,y:0}, BE:{type:'dot',cn:'三号终点',x:4,y:0} };`;
  const linesSource = `const linesData=[{id:'SH1',name:'1号线',color:'#d7000f',stationIds:['A','AE']},{id:'SH3',name:'3号线',color:'#ffcc00',stationIds:['B','BE']},{id:'Rwy',name:'中国铁路',stationIds:['R']}];`;
  const bundle = buildOpenMapCityBundleFromSources({
    city,
    files: { stations: stationsSource, lines: linesSource },
    sourceUrl: 'https://offline.invalid',
  });
  const dataset = buildMetroCityDataset({ city, stationsSource, linesSource, bundle });
  const index = buildMetroCrossCityCityIndexFromSources({ city, stationsSource, linesSource });
  const station = queryMetroStation(dataset, '上海火车站');
  assert.ok(station.ok);
  assert.deepEqual(
    station.station.stationAreas!.map((area) => area.id),
    ['A', 'B'],
  );
  assert.equal(station.station.transferInfo![0]!.farePolicy, 'conditional');
  assert.equal(index.stations.filter((station) => station.name === '上海火车站').length, 1);
  assert.equal(dataset.stationById.has('R'), false);
});

test('合并站区超过六个首末班方向时，文字与图片完整保留末尾方向', async () => {
  const { dataset } = buildDataset();
  const response = queryMetroStation(dataset, '三叉街');
  assert.ok(response.ok);
  const directions = Array.from({ length: 7 }, (_, i) => ({
    lineId: i < 2 ? 'M1' : 'BE',
    lineName: i < 2 ? '1号线' : '滨海快线',
    destination: `验收方向${i + 1}`,
    first: '06:00',
    last: '23:08',
  }));
  response.station.timetable!.directions = directions;
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '福州 三叉街',
    config: { yct: { baseUrl: 'https://offline.invalid' }, railway: { stationMedia: false } },
    context: { kind: 'c2c', userId: 'merged-directions' },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => response }),
  });
  assert.equal(result.card.directions.length, 7);
  assert.match(result.reply, /验收方向7 首班06:00 末班23:08/u);
  const card = normalizeCard(result.card);
  assert.equal(card?.type, 'metro-station');
  assert.equal(card?.directions?.length, 7);
  assert.match(buildQqBotCardSvg(card!), /验收方向7/u);
});

test('跨城示意线路不改变本城站区归组，完整与轻量口径一致', () => {
  const withForeign = linesSource.replace(
    '];',
    ", { id: 'FOREIGN', name: '跨城示意线', foreign: 'elsewhere', stationIds: ['M113','BE09'] }];",
  );
  const bundle = buildOpenMapCityBundleFromSources({
    city,
    files: { stations: stationsSource, lines: withForeign },
    sourceUrl: 'https://offline.invalid',
  });
  const dataset = buildMetroCityDataset({ city, stationsSource, linesSource: withForeign, bundle });
  const index = buildMetroCrossCityCityIndexFromSources({
    city,
    stationsSource,
    linesSource: withForeign,
  });
  const station = queryMetroStation(dataset, '三叉街');
  assert.equal(station.ok, true);
  if (!station.ok) throw new Error('missing station');
  assert.deepEqual(
    station.station.stationAreas?.map((area) => area.id),
    ['M113', 'BE09'],
  );
  assert.equal(
    station.station.lines.some((line) => line.id === 'FOREIGN' && line.foreign),
    true,
  );
  assert.equal(index.stations.filter((entry) => entry.name === '三叉街').length, 1);
  assert.deepEqual(
    index.stations.find((entry) => entry.name === '三叉街')?.lines.map((line) => line.name),
    ['1号线', '滨海快线'],
  );
});

test('轻量跨城搜索与全量详情归组一致，机器人自动详情/城市内查询/候选续选均展示合并资料', async () => {
  clearMetroCrossCityIndexCache();
  const { dataset } = buildDataset();
  const index = buildMetroCrossCityCityIndexFromSources({ city, stationsSource, linesSource });
  const deps = {
    listCities: async () => [city],
    loadDataset: async () => dataset,
    loadCityIndex: async () => index,
  };
  const context = { kind: 'c2c', userId: 'group-station-regression' };
  const config = { yct: { baseUrl: 'https://offline.invalid' }, railway: { stationMedia: false } };
  const requests: Array<Record<string, string>> = [];
  const fetchImpl = async (url: string | URL) => {
    requests.push(Object.fromEntries(new URL(url).searchParams));
    const response = await runMetroQuery(Object.fromEntries(new URL(url).searchParams), {
      deps,
      crossCity: { cacheKey: 'station-group-regression', backgroundFill: false },
    });
    const status = metroQueryHttpStatus(response);
    return { ok: status === 200, status, json: async () => response };
  };
  try {
    for (const query of ['三叉街', '三叉街(滨海快线)', 'Sanchajie (Binhai Express)']) {
      const response = await runMetroQuery(
        { station: query },
        { deps, crossCity: { cacheKey: 'station-group-regression', backgroundFill: false } },
      );
      assert.equal(response.ok && response.kind, 'cross-city');
      if (!response.ok || response.kind !== 'cross-city') throw new Error('no cross-city response');
      const candidate = response.candidates.find((item) => item.name === '三叉街')!;
      assert.deepEqual(
        candidate.lines?.map((line) => line.name),
        ['1号线', '滨海快线'],
      );
      assert.equal(
        response.candidates.some((item) => ['R1', 'R2', 'R3'].includes(item.id)),
        false,
      );
    }
    const direct = await handleMetroCommand({
      command: 'metrostation',
      args: '福州 三叉街',
      context,
      config,
      fetchImpl,
    });
    assert.deepEqual(
      direct.card.lines.map((line: { name: string }) => line.name),
      ['1号线', '滨海快线'],
    );
    assert.match(direct.reply, /换乘方式：付费出站换乘/u);
    assert.match(direct.reply, /CGo OpenMap 虚拟换乘配置/u);
    const directCard = normalizeCard(direct.card)!;
    const svg = buildQqBotCardSvg(directCard);
    assert.match(svg, /付费出站换乘/u);
    assert.match(svg, /1号线 \/ 滨海快线/u);
    assert.doesNotMatch(svg, /免费出站换乘/u);
    assert.doesNotMatch(svg, /收费待核实/u);
    assert.deepEqual(
      direct.card.directions.map((direction: { lineName: string }) => direction.lineName),
      ['1号线', '滨海快线'],
    );
    const unique = await handleMetroCommand({
      command: 'metrostation',
      args: '三叉街(滨海快线)',
      context,
      config,
      fetchImpl,
    });
    assert.match(unique.reply, /跨城匹配：福州/u);
    assert.equal(unique.card.name, '三叉街');
    const conflict = await handleMetroCommand({
      command: 'metrostation',
      args: '人民广场',
      context,
      config,
      fetchImpl,
    });
    assert.equal(conflict.card.name, '人民广场', '同城多个地铁站区应直接显示合并详情');
    await handleMetroCommand({
      command: 'metrostation',
      args: '三叉街',
      context,
      config,
      fetchImpl,
    });
    const chosen = await handleMetroCommand({
      command: 'metroquery',
      args: '1',
      context,
      config,
      fetchImpl,
    });
    assert.match(chosen.reply, /已选择 福州 · 三叉街/u);
    assert.deepEqual(
      chosen.card.lines.map((line: { name: string }) => line.name),
      ['1号线', '滨海快线'],
    );
    const independent = await handleMetroCommand({
      command: 'metrostation',
      args: '独立站',
      context,
      config,
      fetchImpl,
    });
    assert.equal(independent.replyMode, 'metro-candidates');
    const cityOnly = await handleMetroCommand({
      command: 'metroquery',
      args: '福州',
      context,
      config,
      fetchImpl,
    });
    assert.match(cityOnly.reply, /有多个候选/u);
    const selected = await handleMetroCommand({
      command: 'metroquery',
      args: '2',
      context,
      config,
      fetchImpl,
    });
    assert.match(selected.reply, /已选择 福州 · 独立站/u);
    assert.deepEqual(requests.at(-1), { city: 'fuzhou', station: 'X2' });
    const exit = await handleCommand({
      text: '/地铁 出口 福州 三叉街 A',
      context,
      config,
      fetchImpl,
    });
    assert.match(exit.reply, /1号线站区：测试北口/u);
    assert.match(exit.reply, /滨海快线站区：测试南口/u);
  } finally {
    clearMetroPendingChoice(context);
    clearMetroCrossCityIndexCache();
  }
});
