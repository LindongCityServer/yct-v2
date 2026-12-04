import assert from 'node:assert/strict';
import test from 'node:test';
import { handleCommand, parseIncomingCommand } from '../src/commands.mjs';
import { handleMetroCommand, routeMetroQueryArgs } from '../src/metro.mjs';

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
  assert.match(result.reply, /\/地铁 站 沈阳 青年大街/);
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

function stationWithTimetable(stationOverrides = {}) {
  return stationPayload(stationOverrides);
}

test('车站首末班：逐方向输出线路、终点、首末班与来源', async () => {
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          stationWithTimetable({
            timetableAvailable: true,
            timetable: {
              available: true,
              source: '呼和浩特地铁官网「列车时刻表」',
              directions: [
                {
                  lineId: 'M1',
                  lineName: '1号线',
                  destination: '白塔',
                  first: '06:00',
                  last: '22:09',
                },
                {
                  lineId: 'M1',
                  lineName: '1号线',
                  destination: '伊利健康谷',
                  first: '06:37',
                  last: '22:40',
                },
              ],
            },
          }),
        ),
      },
    ]),
  });
  assert.match(
    result.reply,
    /首末班：1号线 往白塔 首班06:00 末班22:09；1号线 往伊利健康谷 首班06:37 末班22:40/,
  );
  assert.match(result.reply, /首末班来源：呼和浩特地铁官网「列车时刻表」/);
  assert.doesNotMatch(result.reply, /暂未收录首末班/);
});

test('车站首末班：保留工作日/休息日与夏季/冬季标签', async () => {
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '大连 九里',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          stationWithTimetable({
            timetableAvailable: true,
            timetable: {
              available: true,
              source: '大连公共交通建设投资集团「站点查询」公开接口（采集 2026-09-28）',
              note: '大连地铁官网「站点查询」按工作日/休息日公布逐站首末班。',
              directions: [
                {
                  lineId: 'DLM99',
                  lineName: '3号线支线',
                  destination: '开发区',
                  first: '05:55',
                  firstWorkday: '05:55',
                  firstRestday: '06:05',
                  last: '22:00',
                  lastWorkday: '22:00',
                  lastRestday: '22:10',
                },
                {
                  lineId: 'DLM13',
                  lineName: '13号线',
                  destination: '普兰店振兴街',
                  first: '06:46',
                  last: '20:11',
                  lastSummer: '20:30',
                  lastWinter: '20:11',
                },
              ],
            },
          }),
        ),
      },
    ]),
  });
  assert.match(result.reply, /首班 工作日05:55 \/ 休息日06:05/);
  assert.match(result.reply, /末班 工作日22:00 \/ 休息日22:10/);
  assert.match(result.reply, /末班 夏季20:30 \/ 冬季20:11/);
  assert.match(result.reply, /首末班来源：大连公共交通建设投资集团/);
  assert.match(result.reply, /首末班说明：大连地铁官网/);
});

test('车站首末班：最多 6 条方向，超出提示其余方向略', async () => {
  const directions = Array.from({ length: 7 }, (_, index) => ({
    lineId: 'L1',
    lineName: '1号线',
    destination: `方向${index + 1}`,
    first: '06:00',
    last: '22:00',
  }));
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          stationWithTimetable({
            timetableAvailable: true,
            timetable: { available: true, source: '测试来源', directions },
          }),
        ),
      },
    ]),
  });
  assert.match(result.reply, /其余方向略/);
  assert.match(result.reply, /往方向6/);
  assert.doesNotMatch(result.reply, /往方向7/);
});

test('车站无首末班：展示 timetableNote 与官网查询入口，不泄露内部字段名', async () => {
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          stationWithTimetable({
            timetableAvailable: false,
            timetableNote:
              '沈阳地铁暂未收录逐站首末班数据，可打开车站的官网查询（officialQueryUrl）查看。',
            officialQueryUrl:
              'https://www.symtc.com/wwmhm/stationInfo2?stationId=0153&lineId=01&stationName=青年大街',
          }),
        ),
      },
    ]),
  });
  assert.match(result.reply, /首末班：沈阳地铁暂未收录逐站首末班数据/);
  assert.match(result.reply, /官网查询：https:\/\/www\.symtc\.com\//);
  assert.doesNotMatch(result.reply, /officialQueryUrl/);
});

test('车站无 timetableNote 时输出稳定说明，不编造时刻', async () => {
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(stationWithTimetable({ timetableAvailable: false })),
      },
    ]),
  });
  assert.match(result.reply, /首末班：该城市暂未收录首末班数据，以车站现场\/官网为准/);
});

test('线路首末班：上行/下行端点、夏冬季标签、来源与说明', async () => {
  const result = await handleMetroCommand({
    command: 'metroline',
    args: '长春 5号线',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          linePayload({
            name: '5号线',
            timetableAvailable: true,
            timetable: {
              available: true,
              source: '长春轨道交通集团首末班车时间表',
              note: '由线路两端站（首站/末站）的首末班生成；区间车、小交路未列入。',
              directions: [
                {
                  lineId: 'CCM05',
                  lineName: '5号线',
                  direction: 'up',
                  destination: '卓越大街',
                  first: '05:35',
                  last: '22:35',
                  lastSummer: '22:35',
                  lastWinter: '22:05',
                },
                {
                  lineId: 'CCM05',
                  lineName: '5号线',
                  direction: 'down',
                  destination: '东大桥',
                  first: '05:15',
                  last: '22:35',
                  lastSummer: '22:35',
                  lastWinter: '22:05',
                },
              ],
            },
          }),
        ),
      },
    ]),
  });
  assert.match(
    result.reply,
    /首末班：上行 往卓越大街 首班05:35 末班 夏季22:35 \/ 冬季22:05；下行 往东大桥 首班05:15 末班 夏季22:35 \/ 冬季22:05/,
  );
  assert.match(result.reply, /首末班来源：长春轨道交通集团首末班车时间表/);
  assert.match(result.reply, /首末班说明：由线路两端站/);
});

test('线路无首末班时输出 timetableNote', async () => {
  const result = await handleMetroCommand({
    command: 'metroline',
    args: '上海 11号线',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          linePayload({
            name: '11号线',
            timetableAvailable: false,
            timetableNote: '该城市暂未收录首末班数据。',
          }),
        ),
      },
    ]),
  });
  assert.match(result.reply, /首末班：该城市暂未收录首末班数据。/);
});

test('直通提示按 kind 映射：贯通运行、共线运行、换乘对接', async () => {
  const throughNote =
    '大连地铁 13 号线一期开通后与地铁 3 号线支线贯通运营：运营交路为普兰店振兴街站—开发区站，接缝/贯通区段在九里—开发区；OpenMap 把 13 号线与 3 号线支线分别建模，贯通区段车站的首末班已合并展示，列车线路归属以车内报站和大连交通集团公告为准。';
  const running = await handleMetroCommand({
    command: 'metroline',
    args: '大连 13号线',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse({
          ...linePayload({
            name: '13号线',
            timetableAvailable: false,
            timetableNote: '该城市暂未收录首末班数据。',
          }),
          notes: [
            `${throughNote}（来源：大连交通集团：13 号线一期开通后与地铁 3 号线支线贯通运营）`,
            'CGo OpenMap 注册表把该城市标记为「demo」，线网数据可能不完整，仅供参考。',
          ],
          line: {
            ...linePayload({ name: '13号线' }).line,
            timetableAvailable: false,
            timetableNote: '该城市暂未收录首末班数据。',
            throughServices: [
              {
                id: 'dalian-line13-branch3-through-running',
                kind: 'through-running',
                relatedLines: ['大连地铁13号线', '大连地铁3号线支线'],
                note: throughNote,
                source: '大连交通集团：13 号线一期开通后与地铁 3 号线支线贯通运营',
                sourceUrl: 'https://www.dltransgrp.com/',
              },
            ],
          },
        }),
      },
    ]),
  });
  assert.match(running.reply, /直通\/共线：/);
  assert.match(running.reply, /贯通运行：大连地铁13号线、大连地铁3号线支线/);
  assert.match(running.reply, /接缝\/贯通区段在九里—开发区/);
  assert.match(running.reply, /；来源：大连交通集团/);
  assert.doesNotMatch(running.reply, /若列车为直通运行/);
  // 顶层 notes 里与直通块重复的整段不再重复展示，数据质量备注仍保留。
  assert.equal((running.reply.match(/接缝\/贯通区段在九里—开发区/g) ?? []).length, 1);
  assert.match(running.reply, /备注：CGo OpenMap 注册表把该城市标记为「demo」/);

  const transfer = await handleMetroCommand({
    command: 'metroline',
    args: '上海 11号线',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          linePayload({
            name: '11号线',
            timetableAvailable: false,
            timetableNote: '该城市暂未收录首末班数据。',
            throughServices: [
              {
                id: 'shanghai-suzhou-line11-transfer',
                kind: 'cross-city-transfer',
                relatedLines: ['上海地铁11号线', '苏州轨道交通11号线'],
                note: '上海地铁 11 号线与苏州轨道交通 11 号线在花桥站经 3 条空中连廊换乘对接（换乘通道 2023-06-24 开通），不能在不下车的情况下直通运行。',
                source: '上海地铁 11 号线与苏州轨道交通 11 号线花桥站换乘通道开通（2023-06-24）',
                effectiveFrom: '2023-06-24',
              },
            ],
          }),
        ),
      },
    ]),
  });
  assert.match(
    transfer.reply,
    /换乘对接（不是直通）：上海地铁11号线、苏州轨道交通11号线（2023-06-24 起）/,
  );
  assert.match(transfer.reply, /不能在不下车的情况下直通运行/);
  assert.doesNotMatch(transfer.reply, /若列车为直通运行/);

  const shared = await handleMetroCommand({
    command: 'metroline',
    args: '上海 3号线',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          linePayload({
            name: '3号线',
            timetableAvailable: false,
            timetableNote: '该城市暂未收录首末班数据。',
            throughServices: [
              {
                id: 'shanghai-line3-line4-shared-track',
                kind: 'shared-track',
                relatedLines: ['3号线', '4号线'],
                note: '上海地铁 3 号线与 4 号线在宝山路—宜山路区段共线运行。',
                source: '上海地铁 3/4 号线共线运行区段（宝山路—宜山路）',
              },
            ],
          }),
        ),
      },
    ]),
  });
  assert.match(shared.reply, /共线运行：3号线、4号线/);
});

test('无直通白名单时保留通用直通提示', async () => {
  const result = await handleMetroCommand({
    command: 'metroline',
    args: '沈阳 1号线',
    config,
    fetchImpl: metroFetch([{ match: () => true, response: jsonResponse(linePayload()) }]),
  });
  assert.match(result.reply, /若列车为直通运行，线路归属以车内报站或官方信息为准/);
});

test('顶层备注最多展示两条，内部解析报错收成数据质量说明', async () => {
  const result = await handleMetroCommand({
    command: 'metroline',
    args: '呼和浩特 1号线',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse({
          ...linePayload({
            name: '1号线',
            timetableAvailable: false,
            timetableNote: '该城市暂未收录首末班数据。',
          }),
          notes: [
            'CGo OpenMap 注册表把该城市标记为「demo」，线网数据可能不完整，仅供参考。',
            'data_opening_history.js 的 CGO_OPENING_HISTORY 无法解析：对象成员之后出现意外字符（键偏移 3064）（偏移 3124）',
            '第三条备注不应该展示',
          ],
        }),
      },
    ]),
  });
  assert.equal((result.reply.match(/备注：/g) ?? []).length, 2);
  assert.match(result.reply, /数据源有部分字段解析失败/);
  assert.doesNotMatch(result.reply, /无法解析/);
  assert.doesNotMatch(result.reply, /第三条备注/);
});

test('/地铁 带参数分流：站/线路/查询、自动识别，物料参数保持原样', () => {
  assert.deepEqual(routeMetroQueryArgs('站 沈阳 青年大街'), {
    command: 'metrostation',
    args: '沈阳 青年大街',
    label: '/地铁 站',
  });
  assert.deepEqual(routeMetroQueryArgs('车站 沈阳 青年大街'), {
    command: 'metrostation',
    args: '沈阳 青年大街',
    label: '/地铁 站',
  });
  assert.deepEqual(routeMetroQueryArgs('线路 沈阳 1号线'), {
    command: 'metroline',
    args: '沈阳 1号线',
    label: '/地铁 线路',
  });
  assert.deepEqual(routeMetroQueryArgs('线 沈阳 1号线'), {
    command: 'metroline',
    args: '沈阳 1号线',
    label: '/地铁 线路',
  });
  assert.deepEqual(routeMetroQueryArgs('查询 站 沈阳 青年大街'), {
    command: 'metroquery',
    args: '站 沈阳 青年大街',
    label: '/地铁 查询',
  });
  // 自动识别：线路写法按线路查，其余按车站查。
  assert.equal(routeMetroQueryArgs('沈阳 1号线')?.command, 'metroline');
  assert.equal(routeMetroQueryArgs('S2线')?.command, 'metroline');
  assert.equal(routeMetroQueryArgs('M1')?.command, 'metroline');
  assert.equal(routeMetroQueryArgs('沈阳 青年大街')?.command, 'metrostation');
  assert.equal(routeMetroQueryArgs('人民路')?.command, 'metrostation');
  // 物料/随机等参数保持原物料行为；空参数返回 null（仍走 /地铁 随机物料）。
  assert.equal(routeMetroQueryArgs('物料'), null);
  assert.equal(routeMetroQueryArgs('盲盒'), null);
  assert.equal(routeMetroQueryArgs('随机'), null);
  assert.equal(routeMetroQueryArgs(''), null);
});

test('城市省略时优先使用本群 /数据源 的唯一 OpenMap 城市', async () => {
  const fetchImpl = metroFetch([
    {
      match: (url) => url.includes('station='),
      response: jsonResponse(stationPayload()),
    },
  ]);
  const materialSourceStore = {
    getSourceConfig: () => ({ source: 'openmap', cities: ['shenyang'] }),
  };
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '青年大街',
    config,
    fetchImpl,
    context: { kind: 'group', groupId: 'group-1', userId: 'user-1' },
    materialSourceStore,
  });
  assert.match(result.reply, /所属线路：1号线/);
  // 直接带 city=shenyang，不再先请求城市目录。
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(decodeURIComponent(fetchImpl.calls[0]), /city=shenyang/);
});

test('本群 /数据源 启用多个城市或非 OpenMap 时回退原有城市逻辑', async () => {
  for (const sourceConfig of [
    { source: 'openmap', cities: ['shenyang', 'beijing'] },
    { source: 'server', cities: [] },
    { source: 'sample', cities: [] },
  ]) {
    const fetchImpl = metroFetch([
      { match: (url) => /\/api\/metro\/query$/u.test(url), response: jsonResponse(citiesOne) },
      { match: (url) => url.includes('station='), response: jsonResponse(stationPayload()) },
    ]);
    const result = await handleMetroCommand({
      command: 'metrostation',
      args: '青年大街',
      config,
      fetchImpl,
      context: { kind: 'group', groupId: 'group-1', userId: 'user-1' },
      materialSourceStore: { getSourceConfig: () => sourceConfig },
    });
    assert.match(result.reply, /所属线路：1号线/);
    assert.equal(fetchImpl.calls.length, 2);
    assert.match(fetchImpl.calls[0], /\/api\/metro\/query$/);
  }
});

test('/地铁 用法文案推荐短写法', async () => {
  const result = await handleMetroCommand({
    command: 'metroquery',
    args: '',
    config,
    fetchImpl: async () => {
      throw new Error('should not fetch');
    },
  });
  assert.match(result.reply, /\/地铁 站 沈阳 青年大街/);
  assert.match(result.reply, /\/地铁 线路 沈阳 1号线/);
  assert.match(result.reply, /\/地铁 沈阳 青年大街/);
  assert.match(result.reply, /数据源/);
});

test('车站查询带 metro-station 卡：线路色/档案字段/首末班与来源', async () => {
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          stationPayload({
            transfer: ['1号线', '2号线', '3号线'],
            timetableAvailable: true,
            timetable: {
              available: true,
              source: '沈阳地铁官网（采集 2026-12-04）',
              directions: [
                {
                  lineId: 'SYM01',
                  lineName: '1号线',
                  destination: '双马',
                  first: '06:00',
                  last: '22:30',
                  lastSummer: '23:00',
                  lastWinter: '22:20',
                },
                {
                  lineId: 'SYM02',
                  lineName: '2号线',
                  destination: '十三号街',
                  first: '06:10',
                  last: '22:20',
                  firstWorkday: '06:10',
                  firstRestday: '06:20',
                },
              ],
            },
          }),
        ),
      },
    ]),
  });
  const card = result.card;
  assert.equal(card?.type, 'metro-station');
  assert.equal(card.name, '青年大街');
  assert.equal(card.city, '沈阳');
  assert.equal(card.color, '#CF3517');
  assert.equal(card.status, '已开通');
  assert.deepEqual(
    card.lines.map((line) => line.name),
    ['1号线', '2号线'],
  );
  assert.equal(card.lines[0].color, '#CF3517');
  assert.deepEqual(card.transfer, ['3号线']);
  assert.equal(card.exits.count, 2);
  assert.deepEqual(card.exits.codes, ['A', 'B']);
  assert.equal(card.dataSource, 'CGo OpenMap');
  assert.match(card.updatedAt, /^采集 \d{4}-\d{2}-\d{2}$/u);
  assert.equal(card.timetableAvailable, true);
  assert.equal(card.timetableSource, '沈阳地铁官网（采集 2026-12-04）');
  assert.equal(card.directions.length, 2);
  // 首末班季节/工作日字段要原样透传给卡片，渲染器负责标签化。
  assert.equal(card.directions[0].lastSummer, '23:00');
  assert.equal(card.directions[0].lastWinter, '22:20');
  assert.equal(card.directions[1].firstWorkday, '06:10');
  assert.equal(card.directions[1].firstRestday, '06:20');
  assert.equal(card.footer, 'CGo OpenMap · AGPL-3.0 / ODbL');
  assert.equal(JSON.parse(JSON.stringify(card)).type, 'metro-station');
  assert.match(result.reply, /首末班：1号线 往双马/);
});

test('无首末班城市车站也有 metro-station 卡，并带 timetableNote', async () => {
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse(
          stationPayload({
            timetableAvailable: false,
            timetableNote: '沈阳地铁暂未收录逐站首末班数据。',
          }),
        ),
      },
    ]),
  });
  assert.equal(result.card?.type, 'metro-station');
  assert.equal(result.card.timetableAvailable, false);
  assert.deepEqual(result.card.directions, []);
  assert.equal(result.card.timetableNote, '沈阳地铁暂未收录逐站首末班数据。');
});

test('线路查询带 metro-line 卡：首末站/站序/换乘标记/首末班/直通提示', async () => {
  const result = await handleMetroCommand({
    command: 'metroline',
    args: '沈阳 1号线',
    config,
    fetchImpl: metroFetch([
      {
        match: () => true,
        response: jsonResponse({
          ...linePayload({
            operator: '沈阳地铁集团有限公司运营一分公司',
            timetableAvailable: true,
            timetable: {
              available: true,
              source: '沈阳地铁官网（采集 2026-12-04）',
              directions: [
                {
                  lineName: '1号线',
                  direction: 'up',
                  destination: '黎明广场',
                  first: '06:00',
                  last: '22:30',
                  lastSummer: '23:00',
                  lastWinter: '22:20',
                },
                {
                  lineName: '1号线',
                  direction: 'down',
                  destination: '十三号街',
                  first: '06:10',
                  last: '22:20',
                },
              ],
            },
            throughServices: [
              {
                id: 'beijing-m1-batong',
                kind: 'through-running',
                relatedLines: ['1号线', '八通线'],
                note: '1 号线与八通线贯通运营。',
                source: '测试来源',
              },
            ],
          }),
        }),
      },
    ]),
  });
  const card = result.card;
  assert.equal(card?.type, 'metro-line');
  assert.equal(card.name, '1号线');
  assert.equal(card.city, '沈阳');
  assert.equal(card.color, '#CF3517');
  assert.equal(card.eyebrow, '沈阳 · 地铁线路');
  assert.equal(card.status, '已开通');
  assert.equal(card.firstStation, '十三号街');
  assert.equal(card.lastStation, '黎明广场');
  assert.equal(card.stationCount, 5);
  assert.equal(card.operator, '沈阳地铁集团有限公司运营一分公司');
  assert.equal(card.stations.length, 5);
  assert.equal(card.stations.find((station) => station.name === '青年大街')?.isTransfer, true);
  assert.equal(card.stations.filter((station) => station.opened === false).length, 0);
  assert.equal(card.directions.length, 2);
  assert.equal(card.directions[0].lastSummer, '23:00');
  assert.equal(card.timetableSource, '沈阳地铁官网（采集 2026-12-04）');
  assert.match(card.notes[0], /直通\/共线：贯通运行/);
  assert.equal(card.footer, 'CGo OpenMap · AGPL-3.0 / ODbL');
  assert.match(result.reply, /直通\/共线/);
});

test('线路卡片标记未开通站和多个交路', async () => {
  const payload = linePayload({
    status: 'partial',
    opened: false,
    unopenedStationCount: 1,
    ways: [
      {
        key: 'main',
        name: '主线',
        stations: [
          { name: '十三号街', opened: true, transfer: false },
          { name: '施工中', opened: false, transfer: false },
          { name: '青年大街', opened: true, transfer: true },
        ],
      },
    ],
  });
  const result = await handleMetroCommand({
    command: 'metroline',
    args: '沈阳 1号线',
    config,
    fetchImpl: metroFetch([{ match: () => true, response: jsonResponse(payload) }]),
  });
  assert.equal(result.card?.type, 'metro-line');
  assert.equal(result.card?.status, '部分区段未开通');
  const unopened = result.card.stations.find((station) => station.name === '施工中');
  assert.equal(unopened?.opened, false);
  const transfer = result.card.stations.find((station) => station.name === '青年大街');
  assert.equal(transfer?.isTransfer, true);
});
