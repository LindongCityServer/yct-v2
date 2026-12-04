import assert from 'node:assert/strict';
import test from 'node:test';
import { handleCommand, parseIncomingCommand } from '../src/commands.mjs';
import { handleMetroCommand } from '../src/metro.mjs';

const config = { yct: { baseUrl: 'http://127.0.0.1:3300' } };
const source = {
  name: 'CGo OpenMap',
  url: 'https://github.com/CGo-Project/CGo-OpenMap',
  site: 'https://centralgo.site/dev/openmap/',
  license: 'AGPL-3.0 / ODbL',
  licenseUrl: 'https://github.com/CGo-Project/CGo-OpenMap/blob/main/LICENSE',
  sourceUrl: 'https://centralgo.site/dev/openmap',
  fetchedAt: '2026-12-04T00:00:00.000Z',
};

function jsonResponse(body, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

function metroFetch(routes) {
  const calls = [];
  const impl = async (url) => {
    const text = String(url);
    calls.push(text);
    for (const route of routes) {
      if (route.match(text)) {
        const value = typeof route.response === 'function' ? route.response(text) : route.response;
        if (value instanceof Error) {
          throw value;
        }
        return value;
      }
    }
    throw new Error(`unexpected fetch: ${text}`);
  };
  impl.calls = calls;
  return impl;
}

function citiesPayload(list) {
  return { ok: true, kind: 'cities', cities: list, source };
}

const citiesOne = citiesPayload([
  { id: 'shenyang', name: '沈阳', status: 'active', stationCount: 224, available: true },
]);
const citiesMany = citiesPayload([
  { id: 'shenyang', name: '沈阳', status: 'active', stationCount: 224, available: true },
  { id: 'beijing', name: '北京', status: 'demo', stationCount: 510, available: true },
  { id: 'beijing_plan', name: '北京规划', status: 'offline', stationCount: 643, available: true },
]);

function stationPayload(overrides = {}) {
  return {
    ok: true,
    kind: 'station',
    city: { id: 'shenyang', name: '沈阳' },
    source,
    notes: [],
    station: {
      id: '0117',
      name: '青年大街',
      enName: 'QINGNIANDAJIE',
      opened: true,
      status: 'open',
      lines: [
        {
          id: 'SYM01',
          name: '1号线',
          color: '#CF3517',
          operator: '沈阳地铁集团有限公司运营一分公司',
          status: 'open',
          opened: true,
        },
        {
          id: 'SYM02',
          name: '2号线',
          color: '#EE782D',
          operator: '沈阳地铁集团有限公司运营一分公司',
          status: 'open',
          opened: true,
        },
      ],
      isTransfer: true,
      transfer: ['1号线', '2号线'],
      exits: [
        {
          code: 'A',
          description: '青年大街路东/大西路路北',
          landmarks: ['大西路', '沈阳百联购物中心及比优特超市'],
          orientation: 'NE',
          status: 'open',
          accessible: true,
        },
        { code: 'B', description: '青年大街路西/十一纬路路北', landmarks: ['十一纬路'] },
      ],
      exitsAvailable: true,
      accessible: true,
      accessibilityKnown: true,
      operators: ['沈阳地铁集团有限公司运营一分公司'],
      ...overrides,
    },
  };
}

function linePayload(overrides = {}) {
  return {
    ok: true,
    kind: 'line',
    city: { id: 'shenyang', name: '沈阳' },
    source,
    notes: [],
    line: {
      id: 'SYM01',
      name: '1号线',
      color: '#CF3517',
      operator: '沈阳地铁集团有限公司运营一分公司',
      status: 'open',
      opened: true,
      isLoop: false,
      stationCount: 5,
      unopenedStationCount: 0,
      firstStation: '十三号街',
      lastStation: '黎明广场',
      ways: [
        {
          key: 'main',
          name: '十三号街—黎明广场',
          stations: [
            { id: '0101', name: '十三号街', opened: true, transfer: false },
            { id: '0102', name: '重工街', opened: true, transfer: false },
            { id: '0117', name: '青年大街', opened: true, transfer: true },
            { id: '0119', name: '中街', opened: true, transfer: true },
            { id: '0122', name: '黎明广场', opened: true, transfer: false },
          ],
        },
      ],
      ...overrides,
    },
  };
}

test('/地铁查询 站：车站结果给出线路、换乘、出入口、运营单位和来源', async () => {
  const fetchImpl = metroFetch([
    {
      match: (url) => url.includes('/api/metro/query?'),
      response: jsonResponse(stationPayload()),
    },
  ]);
  const result = await handleMetroCommand({
    command: 'metroquery',
    args: '站 沈阳 青年大街',
    config,
    fetchImpl,
  });
  assert.equal(result.handled, true);
  const reply = result.reply;
  assert.match(reply, /「青年大街」地铁站（沈阳）/);
  assert.match(reply, /所属线路：1号线、2号线/);
  assert.match(reply, /换乘线路：1号线、2号线/);
  assert.match(reply, /运营单位：沈阳地铁集团有限公司运营一分公司/);
  assert.match(
    reply,
    /出入口：A（青年大街路东\/大西路路北；地标：大西路）、B（青年大街路西\/十一纬路路北；地标：十一纬路）/,
  );
  assert.match(reply, /无障碍：有无障碍设施/);
  assert.match(reply, /来源：CGo OpenMap（AGPL-3\.0 \/ ODbL）/);
  assert.match(fetchImpl.calls[0], /station=/);
});

test('/地铁查询 线路：线路结果给出首末站、站序、换乘站和直通提示', async () => {
  const fetchImpl = metroFetch([
    { match: (url) => url.includes('line='), response: jsonResponse(linePayload()) },
  ]);
  const result = await handleMetroCommand({
    command: 'metroquery',
    args: '线路 沈阳 1号线',
    config,
    fetchImpl,
  });
  const reply = result.reply;
  assert.match(reply, /「1号线」地铁线（沈阳）/);
  assert.match(reply, /首末站：十三号街 — 黎明广场/);
  assert.match(reply, /站序（共 5 站）：十三号街 → 重工街 → 青年大街 → 中街 → 黎明广场/);
  assert.match(reply, /换乘站：青年大街、中街/);
  assert.match(reply, /运营单位：沈阳地铁集团有限公司运营一分公司/);
  assert.match(reply, /直通运行，线路归属以车内报站或官方信息为准/);
  assert.match(reply, /来源：CGo OpenMap（AGPL-3\.0 \/ ODbL）/);
});

test('自然形式「地铁站」「地铁线路」和 /地铁查询 都能解析到地铁查询', () => {
  assert.equal(parseIncomingCommand('/地铁查询 站 沈阳 青年大街')?.command, 'metroquery');
  assert.equal(parseIncomingCommand('/地铁站 沈阳 青年大街')?.command, 'metrostation');
  assert.equal(parseIncomingCommand('/地铁线路 沈阳 1号线')?.command, 'metroline');
  assert.equal(parseIncomingCommand('地铁站 沈阳 青年大街')?.command, 'metrostation');
  assert.equal(parseIncomingCommand('地铁线路 沈阳 1号线')?.command, 'metroline');
  assert.equal(parseIncomingCommand('地铁查询 线路 沈阳 1号线')?.command, 'metroquery');
  // 现有 /地铁 物料指令和「地铁盲盒」不能被地铁查询抢走。
  assert.equal(parseIncomingCommand('/地铁')?.command, 'metro');
  assert.equal(parseIncomingCommand('地铁')?.command, 'metro');
  assert.equal(parseIncomingCommand('地铁盲盒')?.command, 'metro');
  // 带问法时交回问一问，不强行接管。
  assert.equal(parseIncomingCommand('地铁查询怎么用'), null);
});

test('自然形式地铁查询通过 handleCommand 分发', async () => {
  const fetchImpl = metroFetch([
    { match: (url) => url.includes('station='), response: jsonResponse(stationPayload()) },
  ]);
  const result = await handleCommand({
    text: '地铁站 沈阳 青年大街',
    config,
    logger: { warn() {} },
    fetchImpl,
  });
  assert.equal(result.handled, true);
  assert.match(result.reply, /所属线路：1号线、2号线/);
});

test('城市省略且只有一个可用城市时自动使用', async () => {
  const fetchImpl = metroFetch([
    { match: (url) => /\/api\/metro\/query$/u.test(url), response: jsonResponse(citiesOne) },
    { match: (url) => url.includes('station='), response: jsonResponse(stationPayload()) },
  ]);
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '青年大街',
    config,
    fetchImpl,
  });
  assert.match(result.reply, /所属线路：1号线/);
  assert.equal(fetchImpl.calls.length, 2);
  assert.match(decodeURIComponent(fetchImpl.calls[1]), /city=shenyang/);
  assert.match(decodeURIComponent(fetchImpl.calls[1]), /station=青年大街/);
});

test('城市省略且多个城市时提示补城市，不继续查询（offline 城市不计入）', async () => {
  const fetchImpl = metroFetch([
    { match: (url) => /\/api\/metro\/query$/u.test(url), response: jsonResponse(citiesMany) },
  ]);
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '青年大街',
    config,
    fetchImpl,
  });
  assert.match(result.reply, /需要先指定城市/);
  assert.match(result.reply, /可用城市：沈阳、北京/);
  assert.doesNotMatch(result.reply, /北京规划/);
  assert.equal(fetchImpl.calls.length, 1);
});

test('模糊查询唯一候选时自动补详情，多个候选时列出候选', async () => {
  const singleFetch = metroFetch([
    {
      match: (url) => url.includes('q='),
      response: jsonResponse({
        ok: true,
        kind: 'search',
        city: { id: 'shenyang', name: '沈阳' },
        query: '青年大街',
        candidates: [
          {
            type: 'station',
            id: '0117',
            name: '青年大街',
            lines: ['1号线', '2号线'],
            opened: true,
          },
        ],
        total: 1,
        source,
      }),
    },
    {
      match: (url) => url.includes('station='),
      response: jsonResponse(stationPayload()),
    },
  ]);
  const single = await handleMetroCommand({
    command: 'metroquery',
    args: '沈阳 青年大街',
    config,
    fetchImpl: singleFetch,
  });
  assert.match(single.reply, /「青年大街」地铁站（沈阳）/);
  assert.equal(singleFetch.calls.length, 2);

  const multiFetch = metroFetch([
    {
      match: (url) => url.includes('q='),
      response: jsonResponse({
        ok: true,
        kind: 'search',
        city: { id: 'shenyang', name: '沈阳' },
        query: '沈阳站',
        candidates: [
          { type: 'station', name: '沈阳站', lines: ['1号线'], opened: true },
          { type: 'station', name: '沈阳北站', lines: ['2号线'], opened: true },
        ],
        total: 2,
        source,
      }),
    },
  ]);
  const multi = await handleMetroCommand({
    command: 'metroquery',
    args: '沈阳 沈阳站',
    config,
    fetchImpl: multiFetch,
  });
  assert.match(multi.reply, /匹配到多个结果/);
  assert.match(multi.reply, /候选：沈阳站（车站（途经1号线））、沈阳北站（车站（途经2号线））/);
  assert.equal(multiFetch.calls.length, 1);
});

test('常见错误话术：城市不存在、未收录、数据源不可用、网络异常', async () => {
  const cityNotFound = await handleMetroCommand({
    command: 'metrostation',
    args: '火星 基地站',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          {
            ok: false,
            error: 'city_not_found',
            cities: [
              { id: 'shenyang', name: '沈阳', status: 'active', available: true },
              { id: 'beijing', name: '北京', status: 'demo', available: true },
            ],
          },
          { status: 404 },
        ),
      },
    ]),
  });
  assert.match(cityNotFound.reply, /没有找到城市「火星」/);
  assert.match(cityNotFound.reply, /可用城市：沈阳、北京/);

  const notFound = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 不存在站',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse({ ok: false, error: 'not_found' }, { status: 404 }),
      },
    ]),
  });
  assert.match(notFound.reply, /没有找到「不存在站」这个地铁站/);

  const lineNotFound = await handleMetroCommand({
    command: 'metroline',
    args: '沈阳 9号线',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse({ ok: false, error: 'not_found' }, { status: 404 }),
      },
    ]),
  });
  assert.match(lineNotFound.reply, /没有找到「9号线」这条地铁线路/);

  const unavailable = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse({ ok: false, error: 'city_unavailable' }, { status: 502 }),
      },
    ]),
  });
  assert.match(unavailable.reply, /地铁数据暂时不可用/);

  const broken = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config,
    fetchImpl: metroFetch([{ match: () => true, response: () => new Error('socket hang up') }]),
  });
  assert.match(broken.reply, /暂时连不上网页服务/);
  assert.equal(broken.reply.includes('127.0.0.1'), false);
});

test('/地铁查询 没带参数时只返回用法，不发请求', async () => {
  let called = 0;
  const result = await handleMetroCommand({
    command: 'metroquery',
    args: '',
    config,
    fetchImpl: async () => {
      called += 1;
      throw new Error('should not fetch');
    },
  });
  assert.equal(called, 0);
  assert.match(result.reply, /地铁查询用法/);
  assert.match(result.reply, /地铁查询 站 沈阳 青年大街/);
});

test('站名/线路名模糊查询使用 q 参数并渲染返回类型', async () => {
  const fetchImpl = metroFetch([
    {
      match: (url) => url.includes('q='),
      response: jsonResponse({
        ok: true,
        kind: 'search',
        city: { id: 'shenyang', name: '沈阳' },
        candidates: [{ type: 'line', name: '1号线', lines: ['1号线'], opened: true }],
        total: 1,
        source,
      }),
    },
    { match: (url) => url.includes('line='), response: jsonResponse(linePayload()) },
  ]);
  const result = await handleMetroCommand({
    command: 'metroquery',
    args: '沈阳 1号线',
    config,
    fetchImpl,
  });
  assert.match(fetchImpl.calls[0], /q=/);
  assert.match(result.reply, /「1号线」地铁线/);
});

test('出入口过多时截断并注明总数，无障碍未知不写成“没有”', async () => {
  const exits = Array.from({ length: 10 }, (_, index) => ({
    code: String.fromCharCode(65 + index),
    description: `出口${index + 1}`,
  }));
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          stationPayload({ exits, accessible: false, accessibilityKnown: false }),
        ),
      },
    ]),
  });
  assert.match(result.reply, /等 10 个出入口/);
  assert.doesNotMatch(result.reply, /无障碍/);
});

test('线路站数过多时省略中间站并注明', async () => {
  const stations = Array.from({ length: 50 }, (_, index) => ({
    name: `站${index + 1}`,
    transfer: false,
  }));
  const payload = linePayload({
    stationCount: 50,
    firstStation: '站1',
    lastStation: '站50',
    ways: [{ key: 'main', name: '站1—站50', stations }],
  });
  const result = await handleMetroCommand({
    command: 'metroline',
    args: '沈阳 1号线',
    config,
    fetchImpl: metroFetch([{ match: () => true, response: jsonResponse(payload) }]),
  });
  assert.match(result.reply, /首末站：站1 — 站50/);
  assert.match(result.reply, /站序（共 50 站）/);
  assert.match(result.reply, /中间省略 10 站/);
  assert.match(result.reply, /站序（共 50 站）：站1 → 站2/);
  assert.match(result.reply, /站49 → 站50/);
});

test('未开通车站和数据质量备注会体现在回复里', async () => {
  const payload = linePayload({
    unopenedStationCount: 1,
    ways: [
      {
        key: 'main',
        name: '主线',
        stations: [
          { name: '十三号街', opened: true, transfer: false },
          { name: '施工中', opened: false, transfer: false },
          { name: '黎明广场', opened: true, transfer: false },
        ],
      },
    ],
  });
  payload.notes = ['CGo OpenMap 注册表把该城市标记为「demo」，线网数据可能不完整，仅供参考。'];
  const result = await handleMetroCommand({
    command: 'metroline',
    args: '沈阳 1号线',
    config,
    fetchImpl: metroFetch([{ match: () => true, response: jsonResponse(payload) }]),
  });
  assert.match(result.reply, /未开通车站：施工中（共 1 站）/);
  assert.match(result.reply, /备注：CGo OpenMap 注册表把该城市标记为「demo」/);
});

test('没有 source 字段时也保证来源与许可标注', async () => {
  const payload = stationPayload();
  delete payload.source;
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config,
    fetchImpl: metroFetch([{ match: () => true, response: jsonResponse(payload) }]),
  });
  assert.match(result.reply, /来源：CGo OpenMap（AGPL-3\.0 \/ ODbL）/);
});

test('网页服务地址为空时给出配置提示', async () => {
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config: {},
    fetchImpl: async () => {
      throw new Error('should not fetch');
    },
  });
  assert.match(result.reply, /还没有配置网页服务地址/);
});
