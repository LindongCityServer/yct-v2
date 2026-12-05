import assert from 'node:assert/strict';
import test from 'node:test';
import { clearMetroPendingChoice, handleMetroCommand } from '../src/metro.mjs';
import { buildQqBotCardSvg } from '../src/card-renderer.mjs';

const config = { yct: { baseUrl: 'http://metro-feedback.test' }, railway: { stationMedia: false } };
const jsonResponse = (body) => ({ ok: true, status: 200, json: async () => body });

async function queryThroughLine({
  city,
  name,
  stations,
  relatedName,
  relatedStations,
  relatedColor,
}) {
  const calls = [];
  const result = await handleMetroCommand({
    command: 'metroline',
    args: `${city} ${name}`,
    config,
    fetchImpl: async (url) => {
      const params = new URL(url).searchParams;
      calls.push(Object.fromEntries(params));
      if (params.has('station')) {
        const stationName = params.get('station');
        return jsonResponse({
          kind: 'station',
          station: {
            name: stationName,
            transfer: stationName === '开发区' ? ['3号线', relatedName] : [name, relatedName],
          },
        });
      }
      if (!params.has('line')) {
        return jsonResponse({ kind: 'city', lines: [{ name, color: '#FDD000' }] });
      }
      const related = params.get('line') === relatedName;
      const stationNames = related ? relatedStations : stations;
      return jsonResponse({
        kind: 'line',
        city: { id: city, name: city },
        line: {
          name: related ? relatedName : name,
          color: related ? relatedColor : '#FDD000',
          firstStation: stationNames[0],
          lastStation: stationNames.at(-1),
          stationCount: stationNames.length,
          stations: stationNames.map((stationName) => ({ name: stationName })),
          ...(!related
            ? { throughServices: [{ kind: 'through-running', relatedLines: [relatedName] }] }
            : {}),
        },
      });
    },
  });
  return { ...result, calls };
}

const dalianMain = [
  '九里',
  '十三里',
  '二十里堡',
  '三十里堡',
  '石河黄旗',
  '普湾体育场',
  '石河北海',
  '长店堡',
  '大医三院',
  '海湾高中',
  '普兰店开发区',
  '普兰店振兴街',
];
const dalianExtension = ['十九局', '和平路', '东山路', '鸿玮澜山', '通世泰', '开发区'];

test('大连13号线：head贯通站序反向前置于九里且不重复，不修改已验收卡片coverage', async () => {
  const result = await queryThroughLine({
    city: '大连',
    name: '13号线',
    stations: dalianMain,
    relatedName: '3号线支线',
    relatedStations: ['九里', ...dalianExtension],
    relatedColor: '#E4007F',
  });
  const stationOrder = result.reply.split('\n').find((line) => line.startsWith('站序'));
  assert.equal(
    stationOrder,
    `站序（共 12 站）：（贯通·3号线支线：开发区→通世泰→鸿玮澜山→东山路→和平路→十九局→）${dalianMain.join(' → ')}`,
  );
  assert.equal((stationOrder.match(/贯通·3号线支线/gu) ?? []).length, 1);
  for (const stationName of [...dalianMain, ...dalianExtension]) {
    // “开发区”也出现在“普兰店开发区”中，比较分词后的站名而不是子串。
    const names = stationOrder
      .replace(/^.*?：/u, '')
      .split(/[→：（）]/u)
      .map((name) => name.trim());
    assert.equal(names.filter((name) => name === stationName).length, 1, stationName);
  }
  assert.deepEqual(
    result.card.stations.map((station) => station.name),
    dalianMain,
  );
  assert.deepEqual(result.card.coverage, [
    {
      lineName: '3号线支线',
      color: '#E4007F',
      stations: ['九里'],
      extensionStations: dalianExtension,
      junction: '九里',
      terminal: '开发区',
      side: 'head',
      note: '九里（13号线↔3号线支线）；3号线支线 延伸 九里—开发区',
      extensionTransfers: [{ name: '开发区', transfer: [{ name: '3号线' }] }],
    },
  ]);
  const svg = buildQqBotCardSvg(result.card);
  for (const name of [...dalianMain, ...dalianExtension]) assert.ok(svg.includes(name), name);
});

test('南京S2：tail贯通延伸仍在慈湖高新区之后，相关线路卡片字段不变', async () => {
  const stations = [
    '西善桥',
    '雨花经济开发区',
    '板桥',
    '板桥南',
    '江宁镇',
    '江宁滨江开发区',
    '牧龙',
    '铜井',
    '慈湖高新区',
  ];
  const extension = [
    '湖北路·二中',
    '湖南路·安工大',
    '雨山东路',
    '阳湖',
    '马鞍山经开区',
    '姑孰',
    '太白',
  ];
  const result = await queryThroughLine({
    city: '南京',
    name: 'S2线',
    stations,
    relatedName: '宁马线',
    relatedStations: ['铜井', '慈湖高新区', ...extension],
    relatedColor: '#A03A4A',
  });
  const stationOrder = result.reply.split('\n').find((line) => line.startsWith('站序'));
  assert.equal(
    stationOrder,
    `站序（共 9 站）：${stations.join(' → ')}（→贯通·宁马线：${extension.join('→')}）`,
  );
  assert.equal(result.card.coverage[0].side, 'tail');
  assert.equal(result.card.coverage[0].junction, '慈湖高新区');
  assert.deepEqual(result.card.coverage[0].extensionStations, extension);
  assert.deepEqual(
    result.card.stations.map((station) => station.name),
    stations,
  );
});

function candidate(index, overrides = {}) {
  return {
    city: { id: `city${index % 3}`, name: `城市${index % 3}` },
    type: 'station',
    name: index === 0 ? '人民广场' : `人民广场${index}`,
    lines: [{ name: `${index + 1}号线`, color: '#CF3517' }],
    opened: true,
    match: index === 0 ? 'exact' : index % 2 ? 'prefix' : 'contains',
    ...overrides,
  };
}

async function queryCrossCity(candidates, overrides = {}, { context, detail } = {}) {
  const calls = [];
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '人民广场',
    config,
    context,
    fetchImpl: async (url) => {
      const params = new URL(url).searchParams;
      calls.push(Object.fromEntries(params));
      return jsonResponse(
        params.has('city')
          ? detail
          : {
              kind: 'cross-city',
              candidates,
              total: candidates.length,
              partial: false,
              ...overrides,
            },
      );
    },
  });
  return { ...result, calls };
}

test('跨城返回25条：exact/prefix/contains全部展示，不再slice10/20或按exact过滤', async () => {
  const candidates = Array.from({ length: 25 }, (_, index) => candidate(index));
  candidates[24] = candidate(24, {
    city: { id: 'city0', name: '城市0', status: 'demo' },
    opened: false,
  });
  const context = { kind: 'group', groupId: 'feedback-complete-list' };
  try {
    const result = await queryCrossCity(candidates, {}, { context });
    assert.equal(result.calls.length, 1, '有近似候选时不能把唯一exact当成唯一结果而补详情');
    assert.match(result.reply, /在 3 个城市匹配到地铁站（25 个候选）/u);
    const rows = result.reply.split('\n').filter((line) => /^\d+\. /u.test(line));
    assert.equal(rows.length, 25);
    candidates.forEach((item, index) => {
      assert.ok(
        rows[index].startsWith(`${index + 1}. ${item.city.name}`),
        `候选${index + 1}城市和顺序`,
      );
      assert.ok(rows[index].includes(item.name), `候选${index + 1}站名`);
      assert.ok(rows[index].includes(item.lines[0].name), `候选${index + 1}线路`);
    });
    assert.match(rows[24], /城市0（demo）.*未开通/u);
    assert.match(result.reply, /请补充城市查询/u);
    assert.doesNotMatch(
      result.reply,
      /未列出|还有 \d+ 个候选|部分城市|回复「\/地铁 \d+」|编号选择/u,
    );
  } finally {
    clearMetroPendingChoice(context);
  }
});

test('跨城partial：返回的近似/完全匹配都展示，只有API complete才能去掉partial说明', async () => {
  const candidates = [candidate(0), candidate(1), candidate(2)];
  const partial = await queryCrossCity(candidates, { partial: true, pendingCityCount: 2 });
  assert.match(partial.reply, /部分城市尚未加载完，先列出已找到的结果/u);
  assert.equal(partial.reply.split('\n').filter((line) => /^\d+\. /u.test(line)).length, 3);
  const complete = await queryCrossCity(candidates, { partial: false, pendingCityCount: 0 });
  assert.doesNotMatch(complete.reply, /部分城市尚未加载完/u);
});

test('跨城旧API截断：诚实区分total与已返回候选，不把单条响应当成唯一匹配', async () => {
  const result = await queryCrossCity([candidate(0)], { total: 29, partial: true });
  assert.equal(result.calls.length, 1);
  assert.match(result.reply, /1\. 城市0 · 人民广场/u);
  assert.match(result.reply, /接口共匹配 29 个候选，本次仅返回 1 个/u);
  assert.match(result.reply, /其余候选尚未返回/u);
  assert.match(result.reply, /部分城市尚未加载完/u);
});

test('跨城单候选partial详情：不能丢掉API尚未完成提示', async () => {
  const result = await queryCrossCity(
    [candidate(0)],
    { partial: true },
    {
      detail: { kind: 'station', city: { name: '城市0' }, station: { name: '人民广场' } },
    },
  );
  assert.equal(result.card.type, 'metro-station');
  assert.match(result.reply, /^跨城匹配：城市0（部分城市尚未加载完/u);
});

test('跨城站/线路混合候选保留类型和状态，用法不再提示编号续选', async () => {
  const result = await queryCrossCity([
    candidate(0),
    candidate(1, { type: 'line', name: '人民广场线', opened: false }),
  ]);
  assert.match(result.reply, /地铁站或线路（2 个候选）/u);
  assert.match(result.reply, /2\. 城市1 · 人民广场线（未开通）/u);
  const usage = await handleMetroCommand({ command: 'metroquery', config });
  assert.match(usage.reply, /出现多个候选时请补充城市查询/u);
  assert.doesNotMatch(usage.reply, /编号|回复.*\d/u);
});
