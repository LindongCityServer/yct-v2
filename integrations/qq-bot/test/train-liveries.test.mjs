import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { buildQqBotCardSvg, normalizeCard } from '../src/card-renderer.mjs';
import { resolveTrainCoverTarget, resolveTrainLiveryForCard } from '../src/railway.mjs';

const icon = (carType, unit = '', trainCode = '') =>
  resolveTrainLiveryForCard({ carType, unit, trainCode }).liveryId;

// 每张图各取一个真实输入；不依赖本机预先运行资源同步脚本。
const examples = {
  CR450AF: 'CR450AF',
  CR450BF: 'CR450BF',
  CR400AF: 'CR400AF-A',
  CR400BF: 'CR400BF-A',
  'CR400AF-Z': 'CR400AF-AZ',
  'CR400BF-Z': 'CR400BF-BZ',
  'CR400BF-C-5162': 'CR400BFC5162',
  'CR400BF-Z-0524': 'CR400BFZ0524',
  CR300AF: 'CR300AF-H',
  CR300BF: 'CR300BF',
  CRH380: 'CRH380CL',
  'CRH380A-MTR': 'CRH380A-0253',
  CRH1: 'CRH1A-A',
  CRH2A: 'CRH2A',
  CRH6: 'CJ6',
  CJ1: 'CRH3A-0302',
  CR220J: 'CR220J1',
  CR200J: 'CR200J1-B',
  CR200JS: 'CR200JS-G',
  'CR200J-C': 'CR200J3-C',
  'CR200J3-B': 'CR200J-4004',
  'LCR200J3-B': 'LCR200J3-B-0401',
  '25T': '25TDC600V',
  '25T-arknights': '25T-arknights',
  '25K': '25KDC600V',
  '25G': '25GAC380V',
  '25B': '25B',
};

test('每张车型 SVG 都能从车次及车组卡的规范化入口渲染，保留 88px 标题布局', () => {
  const root = new URL('../../../apps/web/public/card-templates/train-liveries/', import.meta.url);
  assert.deepEqual(
    readdirSync(root)
      .filter((n) => n.endsWith('.svg'))
      .sort(),
    Object.keys(examples)
      .map((id) => `${id}.svg`)
      .sort(),
  );
  for (const [id, carType] of Object.entries(examples)) {
    const tile = resolveTrainLiveryForCard({ carType });
    assert.equal(tile.liveryId, id, carType);
    for (const input of [
      { type: 'train', title: 'G1', ...tile, rows: [] },
      { type: 'action', title: '车组', icon: 'restart_alt', iconTile: tile, rows: [] },
    ]) {
      const svg = buildQqBotCardSvg(normalizeCard(input));
      const bytes =
        /<image x="40" y="40" width="88" height="88" href="data:image\/svg\+xml;base64,([^"]+)"/u.exec(
          svg,
        )?.[1];
      assert.ok(bytes, id);
      assert.equal(
        Buffer.from(bytes, 'base64').toString().trim(),
        readFileSync(new URL(`${id}.svg`, root), 'utf8').trim(),
        id,
      );
      assert.doesNotMatch(svg, /livery-tile-clip/u);
    }
  }
});

test('明日方舟专列只认明确标识或已配置的 25T 全程、车次和始发日', () => {
  const stops = [{ station: '广州白云' }, { station: '深圳东' }];
  const run = { code: 'Y9001', from: '2027-01-07', to: '2027-01-09' };
  const resolve = (overrides = {}) =>
    resolveTrainLiveryForCard({
      carType: '25TDC600V',
      trainCode: run.code,
      date: run.from,
      stops,
      arknightsRuns: [run],
      ...overrides,
    }).liveryId;
  assert.equal(icon('25T-明日方舟'), '25T-arknights');
  assert.equal(resolve(), '25T-arknights');
  assert.equal(resolve({ date: run.to, stops: [...stops].reverse() }), '25T-arknights');
  for (const overrides of [
    { date: '2027-01-06' },
    { date: '2027-01-10' },
    { date: '2028-01-07' },
    { date: undefined },
    { trainCode: 'Y9002' },
    { stops: [{ station: '长沙' }, ...stops] },
    { stops: undefined },
    { arknightsRuns: [] },
    { arknightsRuns: undefined },
  ])
    assert.equal(resolve(overrides), '25T');
  assert.equal(resolve({ carType: '25G' }), '25G');
  assert.equal(
    resolve({ carType: '', trainCode: 'Z1', arknightsRuns: [{ ...run, code: 'Z1' }] }),
    '25T',
  );
  assert.equal(resolve({ unit: 'CRH380A-0251' }), 'CRH380A-MTR');
});

test('车型共享与十个字头的回退互不覆盖，X 与 G 分别使用 CR450AF 和 CR400AF', () => {
  assert.equal(icon('CRH2B', '', 'X1'), 'CR450AF');
  assert.equal(icon('CR450BF', '', 'X1'), 'CR450BF');
  for (const [prefix, id] of Object.entries({
    X: 'CR450AF',
    G: 'CR400AF',
    T: 'CRH1',
    K: 'CRH1',
    C: 'CRH2A',
    S: 'CRH6',
    D: 'CR200J',
    Z: '25T',
    N: '25K',
    V: '25G',
  })) {
    assert.equal(icon('', '', `${prefix}1`), id, prefix);
    assert.equal(icon('未知', '', `${prefix.toLowerCase()}123`), id, prefix);
  }
  for (const [id, models] of Object.entries({
    CRH1: ['CRH1B', 'CRH2E_642', 'CRH2G', 'CRH3A', 'CRH3C', 'CRH5E'],
    CRH2A: ['CRH2C', 'CRH5A', 'CRH5G'],
    CRH6: ['CRH6A-A', 'CRH6F', 'CJ6'],
    '25B': ['18', '19T', '22', '22B'],
    'CR200J-C': ['CR200J-D', 'CR200J2-D'],
  }))
    for (const model of models) assert.equal(icon(model, '', 'G1'), id, model);
  for (const model of ['CRH2B', 'CRH2J', 'CRH3X', 'CRH5J', 'CJ2', 'CJ3', 'CJ5E']) {
    assert.equal(icon(model, '', 'C1'), 'CRH2A', model);
    assert.equal(icon(model, '', 'S1'), 'CRH6', model);
    assert.equal(icon(model), undefined, model);
  }
  assert.equal(icon('CRH3A', 'CRH3A0502', 'G1'), 'CJ1');
  assert.equal(icon('CRH3A', 'CRH3A-0503', 'G1'), 'CRH1');
  assert.equal(icon('', 'CR400BF-A-5057', 'G1'), 'CR400BF');
  assert.equal(icon('', '', 'Y1'), undefined);
});

test('复兴号智能动车按完整智能子型选图，S/X/编组/卧铺不漏判', () => {
  for (const suffix of ['C', 'Z', 'AZ', 'BZ', 'S', 'AS', 'BS', 'AE', 'X', 'AX', 'EX']) {
    for (const model of [`CR400AF-${suffix}`, `CR400AF${suffix}`]) {
      const tile = resolveTrainLiveryForCard({ carType: model });
      assert.equal(tile.liveryId, 'CR400AF-Z', model);
      assert.equal(tile.color, '#d21f2e', model);
      assert.equal(tile.glyph, '#d4af37', model);
    }
  }
  for (const suffix of ['Z', 'AZ', 'BZ', 'GZ', 'S', 'AS', 'BS', 'GS', 'X', 'AX', 'GX', 'BX']) {
    for (const model of [`CR400BF-${suffix}`, `CR400BF${suffix}`]) {
      const tile = resolveTrainLiveryForCard({ carType: model });
      assert.equal(tile.liveryId, 'CR400BF-Z', model);
      assert.equal(tile.color, '#b01c2e', model);
      assert.equal(tile.glyph, '#d4af37', model);
    }
  }
  // 交路车组号可补全车型族的基础系列，或带 12306 的 _720 附加后缀。
  for (const unit of ['CR400BF-GX-5464', 'CR400BFGX5464']) {
    assert.equal(icon('CR400BF', unit, 'G1'), 'CR400BF-Z', unit);
  }
  assert.equal(icon('CR400BF-S_720'), 'CR400BF-Z');
  assert.equal(icon('CR400AF', 'CR400AF-S-2341', 'G1'), 'CR400AF-Z');
});

test('普通复兴号、金凤凰 BF-C 和检测车不被智能型规则误伤，特殊涂装优先', () => {
  for (const model of ['CR400AF', 'CR400AF-A', 'CR400AF-B', 'CR400AF-G'])
    assert.equal(icon(model), 'CR400AF', model);
  for (const model of [
    'CR400BF',
    'CR400BF-A',
    'CR400BF-B',
    'CR400BF-G',
    'CR400BF-C',
    'CR400BF-J',
    'CR400BF-J-0001',
    'CR400BF-J-0003',
  ])
    assert.equal(icon(model), 'CR400BF', model);
  assert.equal(icon('CR400BF-C', 'CR400BF-C-5162', 'G2456'), 'CR400BF-C-5162');
  assert.equal(icon('CR400BF-GZ', 'CR400BF-Z-0524', 'G1'), 'CR400BF-Z-0524');
  assert.equal(icon('CR400AF', 'CR400AWrong-X', 'G1'), 'CR400AF');
});

test('动感号只匹配 CRH380A 的 0251 至 0259，紧凑写法与封面共用车号边界', () => {
  for (let n = 250; n <= 260; n++) {
    for (const sep of ['-', '']) {
      const unit = `CRH380A${sep}0${n}`;
      const special = n > 250 && n < 260;
      assert.equal(icon('CRH380A', unit, 'G1'), special ? 'CRH380A-MTR' : 'CRH380', unit);
      assert.equal(resolveTrainCoverTarget('CRH380A', unit).kind, special ? 'page' : 'emu');
    }
  }
  for (const id of ['CRH380B-0251', 'CRH380A-02510', 'CRH380A-251'])
    assert.equal(icon('CRH380A', id), 'CRH380');
});

test('CR200J 以明确子型为准，短号区分跨国版、澜沧号、国内普通与改进型', () => {
  for (const id of ['CR200J-4004', 'CR200J4005', 'CR200J3-B-4004', 'CR200J3B4005'])
    assert.equal(icon('CR200J3-B', id), 'CR200J3-B');
  for (const id of ['LCR200J3-B-0401', 'LCR200J3B0405', 'LCR200J-0403'])
    assert.equal(icon('CR200J3-B', id), 'LCR200J3-B');
  assert.equal(icon('CR200J3-B', '', 'D87'), 'CR200J3-B');
  assert.equal(icon('CR200J3-B', 'CR200J-1049', 'D87'), 'CR200J');
  assert.equal(icon('CR200J3-B', 'CR200J3-B-1051'), 'CR200J');
  assert.equal(resolveTrainCoverTarget('CR200J3-B', 'CR200J-1049').kind, 'emu');
  assert.equal(icon('CR200J', 'CR200J-1087'), 'CR200J-C');
  assert.equal(icon('CR200J', 'CR200J-1093'), 'CR200J');
  assert.equal(icon('CR200J', 'CR200J-2901'), 'CR200JS');
  for (const n of ['7001', '8001']) {
    assert.equal(icon('CR200J', `CR200J-${n}`), 'CR200J');
    assert.equal(icon('CR200J2-A', `CR200J-${n}`), 'CR200J');
    assert.equal(icon('CR200J2-C', `CR200J-${n}`), 'CR200J-C');
    assert.equal(icon('CR200J', `CR200J2-C-${n}`), 'CR200J-C');
  }
  assert.equal(icon('CR200J', '2085'), 'CR200J');
});

test('单独的四位数字不是整组车号，也不按开头两位推断客车车型', () => {
  for (const number of ['1803', '1901', '2202', '2901', '4004', '7002']) {
    assert.equal(icon('', number), undefined, number);
    assert.equal(icon(number, '', 'S1'), 'CRH6', number);
    assert.equal(icon('CR200J', number), 'CR200J', number);
  }
  assert.equal(icon('19K', '', 'Z1'), '25T');
});

test('明确的交路车组不被未知车型、基础系列或 12306 车型附加信息遮挡', () => {
  assert.equal(icon('未知', 'CR200J-4004', 'D87'), 'CR200J3-B');
  assert.equal(icon('未知', 'CR200J-0501', 'D1'), 'CR200J-C');
  assert.equal(icon('CR400BF', 'CR400BF-GZ-0111', 'G1'), 'CR400BF-Z');
  assert.equal(icon('CR400AF', 'CR400AFAZ1234', 'G1'), 'CR400AF-Z');
  assert.equal(icon('CR200J3-B_720', '', 'D88'), 'CR200J3-B');
  assert.equal(icon('CR200J3-B_720', 'CR200J-1049', 'D88'), 'CR200J');
  assert.equal(icon('LCR200J3-B_720', '', 'D88'), 'LCR200J3-B');
  assert.equal(icon('CR200J3-B', '', 'D89'), 'CR200J');
  assert.equal(icon('CR200J', '', 'D87'), 'CR200J');
});

test('CR200J 只在已核实的交路短号范围内识别改进型和 CR200JS', () => {
  const short = (n) => `CR200J-${String(n).padStart(4, '0')}`;
  for (const [lo, hi] of [
    [501, 504],
    [1087, 1092],
    [1111, 1144],
    [2085, 2127],
    [2801, 2838],
    [5019, 5079],
    [6022, 6075],
    [7002, 7002],
    [8002, 8002],
    [2901, 2903],
  ]) {
    for (const n of [lo, hi]) {
      assert.equal(icon('CR200J', short(n)), lo === 2901 ? 'CR200JS' : 'CR200J-C', short(n));
      assert.equal(icon('CR200J3-B', short(n)), 'CR200J', short(n));
    }
    for (const n of [lo - 1, hi + 1]) assert.equal(icon('CR200J', short(n)), 'CR200J', short(n));
  }
});

test('非本地车型标识和旧卡片都退回绘制色板', () => {
  for (const liveryId of [undefined, 'unknown', '../station-placeholder']) {
    const train = { type: 'train', title: '车次', liveryId, rows: [] };
    assert.equal(normalizeCard(train).liveryId, undefined);
    assert.match(buildQqBotCardSvg(train), /livery-tile-clip/u);
  }
});
