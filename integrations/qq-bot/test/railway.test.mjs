import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { commandHelpText, handleCommand, parseIncomingCommand } from '../src/commands.mjs';
import {
  clearRailwayCache,
  filterQiuwenPhotos,
  handleRailwayCommand,
  loadQiuwenSubjectMedia,
  formatQiuwenDate,
  formatQiuwenImageDate,
  normalizeQiuwenCaptureDate,
  parseQiuwenCaptureMetadata,
  normalizeCoachTypeKey,
  resolveTrainCoverTarget,
  selectQiuwenPhoto,
  selectQiuwenPhotoPool,
} from '../src/railway.mjs';

beforeEach(() => {
  clearRailwayCache();
});

const noopLogger = { warn() {}, info() {} };

function response(body, { status = 200, headers = {} } = {}) {
  const isBinary = Buffer.isBuffer(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return headers[String(name).toLowerCase()] ?? null;
      },
    },
    async json() {
      return body;
    },
    async text() {
      return isBinary ? body.toString('utf8') : JSON.stringify(body);
    },
    async arrayBuffer() {
      const buffer = isBinary ? body : Buffer.from(JSON.stringify(body));
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    },
  };
}

const railgoMain = {
  success: true,
  msg: 'Succeeded.',
  data: {
    numberKind: 'G',
    runner: '上海客运段',
    carOwner: '上海动车段',
    car: 'CR400BF-A',
    timetable: [
      {
        trainCode: 'G1',
        day: 0,
        arrive: '06:30',
        depart: '06:30',
        stopTime: 0,
        station: '北京南',
        stationTelecode: 'VNP',
        runTime: 0,
      },
      {
        trainCode: 'G1',
        day: 0,
        arrive: '07:18',
        depart: '07:20',
        stopTime: 2,
        station: '沧州西',
        stationTelecode: 'CBP',
        runTime: 48,
      },
      {
        trainCode: 'G1',
        day: 0,
        arrive: '07:45',
        depart: '07:47',
        stopTime: 2,
        station: '德州东',
        stationTelecode: 'DIP',
        runTime: 75,
      },
      {
        trainCode: 'G1',
        day: 0,
        arrive: '08:34',
        depart: '08:36',
        stopTime: 2,
        station: '曲阜东',
        stationTelecode: 'QAK',
        runTime: 124,
      },
      {
        trainCode: 'G1',
        day: 0,
        arrive: '10:13',
        depart: '10:15',
        stopTime: 2,
        station: '南京南',
        stationTelecode: 'NKH',
        runTime: 223,
      },
      {
        trainCode: 'G1',
        day: 0,
        arrive: '10:59',
        depart: '11:01',
        stopTime: 2,
        station: '苏州北',
        stationTelecode: 'OHH',
        runTime: 269,
      },
      {
        trainCode: 'G1',
        day: 0,
        arrive: '11:24',
        depart: '11:24',
        stopTime: 0,
        station: '上海虹桥',
        stationTelecode: 'AOH',
        runTime: 294,
      },
    ],
  },
};

const railgoDelay = {
  success: true,
  msg: 'Succeeded.',
  data: [
    {
      stationName: '北京南',
      stationTelecode: 'VNP',
      planArriveTime: '06:30',
      planDepartTime: '06:30',
      delayStatus: '早点',
      delayStatusCode: 'EARLY',
      delayTime: 1,
    },
    {
      stationName: '上海虹桥',
      stationTelecode: 'AOH',
      planArriveTime: '11:24',
      planDepartTime: '11:24',
      delayStatus: '正点',
      delayStatusCode: 'ON_TIME',
      delayTime: 0,
    },
  ],
};

const railgoEmuByTrain = {
  data: [
    { coupling: false, runDate: '2026-11-30', trainCode: ['CR400BF-A-5057'], trainNum: 'G1' },
    { coupling: false, runDate: '2026-11-29', trainCode: ['CR400BF-A-5066'], trainNum: 'G1' },
  ],
};

const railgoEmuByUnit = {
  data: [
    {
      coupling: false,
      runDate: '2026-11-30',
      trainCode: ['CR400BF-A-5057'],
      trainNum: 'G1956/G1957',
    },
    { coupling: false, runDate: '2026-11-30', trainCode: ['CR400BF-A-5057'], trainNum: 'G1' },
  ],
};

const railgoCarQuery = {
  count: 1,
  data: [{ bureau: '上海局集团', depot: '上海动车所', id: 'CR400BF-A-5057', model: 'CR400BF-A' }],
  success: true,
};

const rail12306Train = {
  noLogin: 'Y',
  status: true,
  data: {
    arriveTime: '1124',
    startTime: '0630',
    trainDetail: {
      stationTrainCodeAll: 'G1',
      stopTime: [
        {
          stationName: '北京南',
          stationTelecode: 'VNP',
          arriveTime: '0630',
          startTime: '0630',
          dayDifference: '0',
          train_style: 'CR400BF-A',
          jiaolu_corporation_code: '上海客运段',
          wicket: '16检票口,17检票口',
          waitingRoom: '京沪候车区',
          runningTime: '0',
          stopover_time: '0',
        },
        {
          stationName: '上海虹桥',
          stationTelecode: 'AOH',
          arriveTime: '1124',
          startTime: '1124',
          dayDifference: '0',
          train_style: 'CR400BF-A',
          jiaolu_corporation_code: '上海客运段',
          wicket: '',
          waitingRoom: '',
          runningTime: '294',
          stopover_time: '0',
        },
      ],
    },
  },
};

function makeFetch(routes) {
  const calls = [];
  const fetchImpl = async (input, options = {}) => {
    const url = String(input);
    calls.push({ url, options });
    for (const [match, handler] of routes) {
      if (url.includes(match)) {
        return typeof handler === 'function' ? handler(url, options) : response(handler);
      }
    }
    throw new Error(`未预期的请求：${url}`);
  };
  return { fetchImpl, calls };
}

async function runRailway(
  text,
  { context, config, fetchImpl, now = () => Date.parse('2026-11-30T05:30:00Z'), random } = {},
) {
  const parsed = parseIncomingCommand(text);
  assert.ok(parsed && !parsed.unknown, `未解析出指令：${text}`);
  return handleRailwayCommand({
    text,
    args: parsed.args,
    command: parsed.command,
    config: config ?? { railway: { enabled: true } },
    context: context ?? { kind: 'group', groupId: 'g-test', userId: 'u-test', userName: '测试' },
    fetchImpl,
    logger: noopLogger,
    now,
    random,
  });
}

// —— 指令解析与接线 ——

test('铁路指令别名解析', () => {
  const cases = [
    ['/铁路介绍', 'railwayguide', ''],
    ['铁路', 'railwayguide', ''],
    ['/车站 北京南', 'station', '北京南'],
    ['/随机车站', 'randomstation', ''],
    ['/随机车站 沈阳', 'randomstation', '沈阳'],
    ['随机车站', 'randomstation', ''],
    ['/电报码 VNP', 'telecode', 'VNP'],
    ['/同城 北京', 'citystations', '北京'],
    ['/车次号 G1', 'trainprefix', 'G1'],
    ['/字头 V', 'trainprefix', 'V'],
    ['/车次 G1', 'train', 'G1'],
    ['/列车 G1 明天', 'train', 'G1 明天'],
    ['/交路 G1', 'train', 'G1'],
    ['/车底 G1', 'train', 'G1'],
    ['/车组 CR400BF-A-5057', 'emu', 'CR400BF-A-5057'],
    ['/大屏 上海虹桥', 'bigscreen', '上海虹桥'],
    ['大屏 北京南 到达', 'bigscreen', '北京南 到达'],
  ];
  for (const [text, command, args] of cases) {
    const parsed = parseIncomingCommand(text);
    assert.equal(parsed.command, command, text);
    assert.equal(parsed.args, args, text);
  }

  // 不打斜线也能触发：关键词 + 参数
  const naturalCases = [
    ['车次 G1', 'train', 'G1'],
    ['查车次 G1 明天', 'train', 'G1 明天'],
    ['车站 北京南', 'station', '北京南'],
    ['电报码 VNP', 'telecode', 'VNP'],
    ['同城 北京 2', 'citystations', '北京 2'],
    ['字头 V', 'trainprefix', 'V'],
    ['车组 CR400BF-A-5057', 'emu', 'CR400BF-A-5057'],
  ];
  for (const [text, command, args] of naturalCases) {
    const parsed = parseIncomingCommand(text);
    assert.equal(parsed?.command, command, text);
    assert.equal(parsed?.args, args, text);
  }
  // 普通疑问句不能误吞
  assert.equal(parseIncomingCommand('北京南站附近有什么'), null);
  assert.equal(parseIncomingCommand('车站怎么走'), null);
});

test('handleCommand 把铁路指令委派给 railway 处理器', async () => {
  const calls = [];
  const result = await handleCommand({
    text: '/车站 北京南',
    config: { railway: { enabled: true } },
    logger: noopLogger,
    context: { kind: 'group', groupId: 'g1', userId: 'u1' },
    railway: async (payload) => {
      calls.push(payload);
      return { handled: true, reply: '桩结果' };
    },
  });
  assert.equal(result.reply, '桩结果');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'station');
  assert.equal(calls[0].args, '北京南');
});

test('帮助文本包含铁路入口', () => {
  assert.match(commandHelpText(), /铁路/);
});

// —— P0：离线车站档案 ——

test('铁路介绍：一次说清入口、数据来源和快照版本', async () => {
  const result = await runRailway('/铁路介绍');
  assert.match(result.reply, /铁路查询/);
  assert.match(result.reply, /车站档案/);
  assert.match(result.reply, /大屏/);
  assert.match(result.reply, /同城/);
  assert.equal(result.card?.type, 'action');
  assert.match(result.card.title, /铁路查询使用说明/);
  assert.ok(result.card.rows.length >= 4);
});

test('车站档案：名称、电报码与路局', async () => {
  const result = await runRailway('/车站 北京南');
  assert.equal(result.handled, true);
  assert.match(result.reply, /北京南/);
  assert.match(result.reply, /VNP/);
  assert.match(result.reply, /北京局/);
  assert.equal(result.card?.type, 'station');
  assert.equal(result.card.telecode, 'VNP');
  assert.match(result.card.pinyin ?? '', /beijingnan/);
  assert.match(result.card.bureau ?? '', /北京局/);
  assert.equal(result.card.footer.includes('/大屏 北京南'), true);
  assert.match(result.reply, /数据快照：\d{4}-\d{2}-\d{2}/u);
});

test('车站卡片：配图与简介来自求闻百科', async () => {
  const page = {
    query: {
      pages: [
        {
          title: '北京南站',
          missing: false,
          extract:
            '北京南站位于北京市丰台区与东城区交界处，南二环外，是北京铁路枢纽主要客运站之一，京沪高速铁路和京津城际铁路的始发站。',
          pageimage: 'Southern facade of Beijing South Railway Station.jpg',
          thumbnail: {
            source: 'https://tu.zhongwen.wiki/images/qiuwenbaike/zh/thumb/demo.jpg/640px-demo.jpg',
          },
          fullurl: 'https://www.qiuwenbaike.cn/wiki/%E5%8C%97%E4%BA%AC%E5%8D%97%E7%AB%99',
          touched: '2026-05-30T10:06:48Z',
        },
      ],
    },
  };
  const imageInfo = {
    query: {
      pages: [
        {
          imageinfo: [
            {
              timestamp: '2025-12-22T08:00:00Z',
              extmetadata: {
                Artist: { value: 'N509FZ' },
                LicenseShortName: { value: 'CC BY-SA 4.0' },
              },
            },
          ],
        },
      ],
    },
  };
  const jpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  ]);
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('iiprop=')) return response(imageInfo);
    if (url.includes('qiuwenbaike.cn/api.php')) return response(page);
    if (url.includes('tu.zhongwen.wiki'))
      return response(jpeg, { headers: { 'content-type': 'image/jpeg' } });
    throw new Error(`未预期的请求：${url}`);
  };
  const result = await runRailway('/车站 北京南', {
    fetchImpl,
    config: { railway: { enabled: true, stationMedia: true } },
  });
  assert.equal(result.handled, true);
  assert.equal(result.card?.type, 'station');
  assert.ok(result.card.imageDataUri?.startsWith('data:image/jpeg;base64,'));
  assert.match(result.card.intro ?? '', /北京南站位于/);
  assert.match(result.card.mediaCredit ?? '', /N509FZ/);
  assert.match(result.card.mediaCredit ?? '', /CC BY-SA 4\.0/);
  assert.match(result.card.mediaUpdated ?? '', /百科页更新 2026-05-30/u);
  assert.match(result.card.mediaUpdated ?? '', /上传\/版本 2025-12-22/u);
  assert.match(result.reply, /求闻百科/);
  assert.match(result.reply, /百科页更新 2026-05-30/u);
});

test('车站卡片：选段更新时间按连续未变的版本计算（渲染校验到更早版本）', async () => {
  const intro = '北京南站位于北京市丰台区与东城区交界处，是北京铁路枢纽主要客运站之一。';
  const page = {
    query: {
      pages: [
        {
          title: '北京南站',
          pageid: 1,
          missing: false,
          lastrevid: 300,
          revisions: [{ revid: 300, timestamp: '2026-07-21T08:25:43Z' }],
          extract: intro,
          pageimage: 'Beijing South Railway Station.jpg',
          thumbnail: { source: 'https://tu.zhongwen.wiki/main.jpg' },
          fullurl: 'https://www.qiuwenbaike.cn/wiki/%E5%8C%97%E4%BA%AC%E5%8D%97%E7%AB%99',
          touched: '2026-11-23T13:09:56Z',
        },
      ],
    },
  };
  const history = {
    query: {
      pages: [
        {
          title: '北京南站',
          revisions: [
            {
              revid: 300,
              timestamp: '2026-07-21T08:25:43Z',
              slots: { main: { content: intro } },
            },
            {
              revid: 200,
              timestamp: '2023-09-16T08:06:00Z',
              slots: { main: { content: intro } },
            },
            {
              revid: 100,
              timestamp: '2022-06-19T00:00:00Z',
              slots: { main: { content: '北京南站，旧简介。' } },
            },
          ],
        },
      ],
    },
  };
  const imageInfo = {
    query: {
      pages: [
        {
          imageinfo: [
            {
              timestamp: '2025-12-22T08:00:00Z',
              extmetadata: {
                Artist: { value: 'N509FZ' },
                LicenseShortName: { value: 'CC BY-SA 4.0' },
              },
            },
          ],
        },
      ],
    },
  };
  const jpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  ]);
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('generator=images')) return response({ query: { pages: [] } });
    if (url.includes('action=parse')) {
      return response({ parse: { revid: 100, text: `<p>${intro}</p>` } });
    }
    if (url.includes('rvsection=0')) return response(history);
    if (url.includes('iiprop=')) return response(imageInfo);
    if (url.includes('qiuwenbaike.cn/api.php')) return response(page);
    if (url.includes('tu.zhongwen.wiki')) {
      return response(jpeg, { headers: { 'content-type': 'image/jpeg' } });
    }
    throw new Error(`未预期的请求：${url}`);
  };
  const result = await runRailway('/车站 北京南', {
    fetchImpl,
    config: { railway: { enabled: true, stationMedia: true } },
  });
  assert.equal(result.card?.type, 'station');
  // 首段源文本在 2023-09-16 的版本仍相同；2022-06-19 版本渲染后与当前选段逐字相同，
  // 因此选段自 2022-06-19 起未变，而不是页面 touched 的 2026-11-23。
  assert.match(result.card.mediaUpdated ?? '', /选段自 2022-06-19 起未变/u);
  assert.match(result.card.mediaUpdated ?? '', /上传\/版本 2025-12-22/u);
  assert.match(result.reply, /选段自 2022-06-19 起未变/u);
  assert.match(result.card.mediaCredit ?? '', /N509FZ/u);
});

test('车站卡片：多图随机选图（过滤图标、按日期稳定选图）', async () => {
  const intro = '北京南站位于北京市丰台区。';
  const page = {
    query: {
      pages: [
        {
          title: '北京南站',
          pageid: 1,
          missing: false,
          lastrevid: 10,
          revisions: [{ revid: 10, timestamp: '2026-07-21T08:25:43Z' }],
          extract: intro,
          pageimage: 'Beijing South Railway Station.jpg',
          thumbnail: { source: 'https://tu.zhongwen.wiki/main.jpg' },
          fullurl: 'https://www.qiuwenbaike.cn/wiki/%E5%8C%97%E4%BA%AC%E5%8D%97%E7%AB%99',
          touched: '2026-11-23T13:09:56Z',
        },
      ],
    },
  };
  const photos = {
    query: {
      pages: [
        {
          title: 'File:Beijing South Station.jpg',
          imageinfo: [
            {
              thumburl: 'https://tu.zhongwen.wiki/photo-station.jpg',
              width: 1600,
              height: 1067,
              size: 300000,
              mime: 'image/jpeg',
              descriptionurl: 'https://www.qiuwenbaike.cn/wiki/File:Beijing_South_Station.jpg',
            },
          ],
          categories: [{ title: 'Category:Beijing South Railway Station' }],
        },
        {
          title: 'File:Beijing South Concourse.jpg',
          imageinfo: [
            {
              thumburl: 'https://tu.zhongwen.wiki/photo-concourse.jpg',
              width: 1200,
              height: 800,
              size: 200000,
              mime: 'image/jpeg',
              descriptionurl: 'https://www.qiuwenbaike.cn/wiki/File:Beijing_South_Concourse.jpg',
            },
          ],
          categories: [{ title: 'Category:Railway station concourses' }],
        },
        {
          title: 'File:Flag of China.svg',
          imageinfo: [
            {
              thumburl: 'https://tu.zhongwen.wiki/flag.png',
              width: 1200,
              height: 800,
              mime: 'image/png',
            },
          ],
          categories: [{ title: 'Category:Flags' }],
        },
        {
          title: 'File:Station icon small.jpg',
          imageinfo: [
            {
              thumburl: 'https://tu.zhongwen.wiki/icon.jpg',
              width: 20,
              height: 20,
              mime: 'image/jpeg',
            },
          ],
          categories: [{ title: 'Category:Icons' }],
        },
      ],
    },
  };
  const jpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  ]);
  const calls = [];
  const fetchImpl = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('generator=images')) return response(photos);
    if (url.includes('rvsection=0')) return response({ query: { pages: [{ revisions: [] }] } });
    if (url.includes('iiprop=')) {
      const title = new URL(url).searchParams.get('titles') ?? '';
      return response({
        query: {
          pages: [
            {
              imageinfo: [
                {
                  timestamp: '2025-12-22T08:00:00Z',
                  extmetadata: {
                    Artist: { value: title.includes('Station') ? 'Alice' : 'Bob' },
                    LicenseShortName: { value: 'CC BY-SA 4.0' },
                  },
                },
              ],
            },
          ],
        },
      });
    }
    if (url.includes('qiuwenbaike.cn/api.php')) return response(page);
    if (url.includes('tu.zhongwen.wiki')) {
      return response(jpeg, { headers: { 'content-type': 'image/jpeg' } });
    }
    throw new Error(`未预期的请求：${url}`);
  };
  const result = await runRailway('/车站 北京南', {
    fetchImpl,
    config: { railway: { enabled: true, stationMedia: true } },
  });
  assert.equal(result.card?.type, 'station');
  assert.ok(result.card.imageDataUri?.startsWith('data:image/jpeg;base64,'));
  // 只可能在两张真实车站照片里选；svg 国旗与小图标已被过滤。
  assert.match(result.card.mediaCredit ?? '', /图 (Alice|Bob)（CC BY-SA 4\.0）/u);
  assert.ok(calls.some((url) => url.includes('generator=images')));
  assert.ok(result.reply.includes('图片页：'));

  // 同一天再次查询会轮换到下一张（默认每天最多 3 张，池里只有 2 张时两张轮换）。
  const second = await runRailway('/车站 北京南', {
    fetchImpl,
    config: { railway: { enabled: true, stationMedia: true } },
  });
  assert.equal(second.card?.type, 'station');
  assert.ok(second.card.imageDataUri?.startsWith('data:image/jpeg;base64,'));
  assert.notEqual(second.card.mediaCredit, result.card.mediaCredit);
});

test('求闻照片过滤：排除 svg/国旗/小图/地图，保留车站照片', () => {
  const filtered = filterQiuwenPhotos([
    {
      fileName: 'Beijing South Station.jpg',
      thumbUrl: 'https://tu.zhongwen.wiki/a.jpg',
      descriptionUrl: '',
      width: 1200,
      height: 800,
      size: 200000,
      mime: 'image/jpeg',
      categories: ['铁路车站'],
    },
    {
      fileName: 'Flag of China.svg',
      thumbUrl: 'https://tu.zhongwen.wiki/flag.png',
      descriptionUrl: '',
      width: 1200,
      height: 800,
      size: 2000,
      mime: 'image/png',
      categories: ['旗帜'],
    },
    {
      fileName: 'Line map.png',
      thumbUrl: 'https://tu.zhongwen.wiki/map.png',
      descriptionUrl: '',
      width: 1200,
      height: 800,
      size: 90000,
      mime: 'image/png',
      categories: ['地图'],
    },
    {
      fileName: 'Tiny.jpg',
      thumbUrl: 'https://tu.zhongwen.wiki/tiny.jpg',
      descriptionUrl: '',
      width: 100,
      height: 100,
      size: 1000,
      mime: 'image/jpeg',
      categories: [],
    },
  ]);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].fileName, 'Beijing South Station.jpg');
  assert.equal(selectQiuwenPhoto(filtered, 'same-seed'), selectQiuwenPhoto(filtered, 'same-seed'));
});

test('求闻照片每日轮换池：同一天稳定取多张且不重复', () => {
  const photos = ['A', 'B', 'C', 'D'].map((name) => ({
    fileName: `${name}.jpg`,
    thumbUrl: `https://tu.zhongwen.wiki/${name}.jpg`,
    descriptionUrl: '',
    width: 1200,
    height: 800,
    size: 200000,
    mime: 'image/jpeg',
    categories: ['铁路车站'],
    stationName: '北京南',
  }));
  const first = selectQiuwenPhotoPool(photos, '北京南|2026-12-03', 3);
  const again = selectQiuwenPhotoPool(photos, '北京南|2026-12-03', 3);
  assert.equal(first.length, 3);
  assert.equal(new Set(first.map((photo) => photo.fileName)).size, 3);
  assert.deepEqual(
    first.map((photo) => photo.fileName),
    again.map((photo) => photo.fileName),
  );
  // 跨天 seed 会重新洗牌（同一天固定，不同天通常不同；只断言都能取满且不重复）。
  const nextDay = selectQiuwenPhotoPool(photos, '北京南|2026-12-04', 3);
  assert.equal(nextDay.length, 3);
  assert.equal(new Set(nextDay.map((photo) => photo.fileName)).size, 3);
  // 请求张数超过池子大小时按池子大小返回。
  assert.equal(selectQiuwenPhotoPool(photos, 'x', 10).length, photos.length);
});

test('车站卡片：求闻百科不可用时静默降级', async () => {
  const fetchImpl = async () => {
    throw new Error('network down');
  };
  const result = await runRailway('/车站 北京南', {
    fetchImpl,
    config: { railway: { enabled: true, stationMedia: true } },
  });
  assert.equal(result.handled, true);
  assert.equal(result.card?.type, 'station');
  assert.equal(result.card.imageDataUri, '');
  assert.equal(result.card.intro, '');
  assert.match(result.reply, /北京南/);
});

test('求闻百科：精确条目缺失时跳过消歧义页，搜索到真正的车站条目', async () => {
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    if (url.searchParams.get('list') === 'search') {
      return response({
        query: {
          search: [{ title: '大成站（辽宁省）' }, { title: '沈山铁路' }, { title: '大成' }],
        },
      });
    }
    const title = url.searchParams.get('titles');
    if (title === '大成站') {
      return response({ query: { pages: [{ title: '大成站', missing: true }] } });
    }
    if (title === '大成') {
      return response({
        query: {
          pages: [
            {
              title: '大成',
              pageprops: { disambiguation: '' },
              categories: [{ title: 'Category:全部消歧义页面' }],
              extract: '大成作为年号的名称……',
            },
          ],
        },
      });
    }
    if (title === '大成站（辽宁省）') {
      return response({
        query: {
          pages: [
            {
              title: '大成站（辽宁省）',
              extract:
                '大成站位于辽宁省沈阳市铁西区，是沈山铁路北道、沈于线上的车站，由沈阳局集团沈阳车务段管辖。',
              fullurl:
                'https://www.qiuwenbaike.cn/wiki/%E5%A4%A7%E6%88%90%E7%AB%99%EF%BC%88%E8%BE%BD%E5%AE%81%E7%9C%81%EF%BC%89',
              categories: [{ title: 'Category:沈阳市铁路车站' }],
            },
          ],
        },
      });
    }
    throw new Error(`未预期的请求：${url}`);
  };
  const result = await runRailway('/车站 大成', {
    fetchImpl,
    config: { railway: { enabled: true, stationMedia: true } },
  });
  assert.match(result.card.intro ?? '', /沈山铁路/u);
  assert.doesNotMatch(result.card.intro ?? '', /年号/u);
  assert.match(result.card.mediaSourceUrl ?? '', /%E5%A4%A7%E6%88%90%E7%AB%99%EF%BC%88/u);
});

test('车站档案：电报码反查与拼音匹配', async () => {
  const byCode = await runRailway('/电报码 VNP');
  assert.match(byCode.reply, /北京南/);

  const byName = await runRailway('/电报码 北京南');
  assert.match(byName.reply, /VNP/);

  const byPinyin = await runRailway('/车站 beijingnan');
  assert.match(byPinyin.reply, /北京南/);
});

test('车站档案：未命中给出用法提示', async () => {
  const result = await runRailway('/车站 不存在的车站');
  assert.equal(result.handled, true);
  assert.match(result.reply, /没找到|没有找到/);
});

test('同城车站：一次列出全部，文字单行，卡片是 chip 网格', async () => {
  const result = await runRailway('/同城 北京');
  assert.match(result.reply, /北京 同城车站（65）：/);
  assert.match(result.reply, /北京站、北京北站/);
  assert.doesNotMatch(result.reply, /\n/u);
  assert.doesNotMatch(result.reply, /第 1\/|下一页/u);
  assert.equal(result.card?.type, 'station-list');
  assert.equal(result.card.count, 65);
  assert.equal(result.card.stations.length, 65);
  assert.ok(result.card.stations.every((station) => station.name.endsWith('站')));
  assert.equal(result.card.stations.find((station) => station.name === '北京南站')?.code, 'VNP');

  const ignoredPage = await runRailway('/同城 北京 2');
  assert.equal(ignoredPage.handled, true);
  assert.match(ignoredPage.reply, /北京 同城车站（65）：/);
  assert.doesNotMatch(ignoredPage.reply, /第 2\/|下一页/u);
});

test('同城车站：可带城市封面，失败时静默降级', async () => {
  const page = {
    query: {
      pages: [
        {
          title: '北京市',
          missing: false,
          pageimage: 'Skyline of Beijing.jpg',
          thumbnail: {
            source:
              'https://tu.zhongwen.wiki/images/qiuwenbaike/zh/thumb/beijing.jpg/640px-beijing.jpg',
          },
          fullurl: 'https://www.qiuwenbaike.cn/wiki/%E5%8C%97%E4%BA%AC%E5%B8%82',
          categories: [],
        },
      ],
    },
  };
  const imageInfo = {
    query: {
      pages: [
        {
          imageinfo: [
            {
              extmetadata: {
                Artist: { value: 'N509FZ' },
                LicenseShortName: { value: 'CC BY-SA 4.0' },
              },
            },
          ],
        },
      ],
    },
  };
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('iiprop=')) return response(imageInfo);
    if (url.includes('qiuwenbaike.cn/api.php')) return response(page);
    if (url.includes('tu.zhongwen.wiki')) return response(jpeg);
    throw new Error(`未预期的请求：${url}`);
  };
  const result = await runRailway('/同城 北京', {
    fetchImpl,
    config: { railway: { enabled: true, stationMedia: true } },
  });
  assert.equal(result.card?.type, 'station-list');
  assert.match(result.card.imageDataUri ?? '', /^data:image\/jpeg;base64,/u);
  assert.match(result.card.imageCredit ?? '', /N509FZ/);
});

test('车站卡：新站缺失 TMIS 时显示暂无，路局按城市多数票补全', async () => {
  const result = await runRailway('/车站 北京通州');
  assert.equal(result.card?.type, 'station');
  assert.equal(result.card.bureau, '北京局');
  assert.equal(result.card.tmis, '');
  assert.match(result.reply, /TMIS 暂无/);
  assert.match(result.reply, /数据快照：\d{4}-\d{2}-\d{2}/u);
  assert.match(result.card.footer, /\/大屏 北京通州/);
});

test('车次字头解读', async () => {
  const single = await runRailway('/字头 V');
  assert.match(single.reply, /V/);
  assert.match(single.reply, /快速/);

  const trainLike = await runRailway('/车次号 G1');
  assert.match(trainLike.reply, /高速/);
  assert.match(trainLike.reply, /\/车次 G1/);

  const list = await runRailway('/字头');
  assert.equal(list.handled, true);
  assert.ok(list.reply.length > 20);
});

// —— P1：车次（RailGo 主源） ——

test('车次详情走 RailGo 并合并正晚点', async () => {
  const { fetchImpl, calls } = makeFetch([
    ['getTrainMain', railgoMain],
    ['getTrainDelayAll', railgoDelay],
  ]);
  const result = await runRailway('/车次 G1', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.handled, true);
  assert.match(result.reply, /北京南/);
  assert.match(result.reply, /上海虹桥/);
  assert.match(result.reply, /CR400BF/);
  assert.match(result.reply, /上海客运段/);
  assert.equal(result.card?.type, 'train');
  assert.ok(result.card.rows.length <= 10);
  assert.match(result.card.footer, /RailGo/);
  // 右侧字段是时刻，早晚点用颜色标记：北京南当天早点 1 分。
  assert.equal(result.card.rows[0].time, '06:30');
  assert.equal(result.card.rows[0].delay, '早 1 分');
  assert.equal(result.card.rows[0].tone, 'early');
  // CR400BF（金凤凰）按车型涂装：白车身 + 金色裙边，图标用 directions_railway_2。
  assert.equal(result.card.color, '#ac710a');
  assert.equal(result.card.tile, '#f4f4f4');
  assert.equal(result.card.band, '#ac710a');
  assert.equal(result.card.glyph, '#000000');
  assert.equal(result.card.icon, 'directions_railway_2');
  assert.ok(calls.some((call) => call.url.includes('getTrainMain')));
});

test('车次详情：RailGo 失败时回退 12306', async () => {
  const { fetchImpl } = makeFetch([
    ['getTrainMain', () => Promise.reject(new Error('boom'))],
    ['travelServiceQrcodeTrainInfo', rail12306Train],
  ]);
  const result = await runRailway('/车次 G1', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'auto' } },
  });
  assert.equal(result.handled, true);
  assert.match(result.reply, /北京南/);
  assert.match(result.reply, /上海虹桥/);
  assert.match(result.card.footer, /12306/);
});

test('车次详情：指定日期走 12306', async () => {
  const { fetchImpl, calls } = makeFetch([['travelServiceQrcodeTrainInfo', rail12306Train]]);
  const result = await runRailway('/车次 G1 2026-12-05', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'auto' } },
  });
  assert.equal(result.handled, true);
  assert.match(result.reply, /2026-12-05/);
  assert.match(result.card.footer, /12306/);
  assert.ok(calls[0].url.includes('travelServiceQrcodeTrainInfo'));
});

test('车次详情：非法车次号给用法提示', async () => {
  const result = await runRailway('/车次 北京南');
  assert.equal(result.handled, true);
  assert.match(result.reply, /\/车次/);
});

test('车次详情：直通/成对车次同时展示两个车次号', async () => {
  const stops = [
    {
      trainCode: 'V546',
      day: 0,
      arrive: '06:01',
      depart: '06:01',
      station: '成都龙泉驿',
      stationTelecode: 'CJW',
    },
    {
      trainCode: 'V546',
      day: 1,
      arrive: '07:35',
      depart: '07:58',
      station: '成都西',
      stationTelecode: 'CMW',
    },
  ];
  for (let index = 0; index < 11; index += 1) {
    stops.push({
      trainCode: 'V546',
      day: 1,
      arrive: `1${index}:00`,
      depart: `1${index}:02`,
      station: `中间站${index + 1}`,
      stationTelecode: 'MID',
    });
  }
  stops.push({
    trainCode: 'V547',
    day: 2,
    arrive: '17:26',
    depart: '17:26',
    station: '佳木斯',
    stationTelecode: 'JMB',
  });
  const paired = { success: true, data: { numberKind: 'V', timetable: stops } };
  const { fetchImpl } = makeFetch([
    ['getTrainMain', paired],
    ['getTrainDelayAll', { success: true, data: [] }],
  ]);
  const result = await runRailway('/车次 V547', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.handled, true);
  assert.match(result.reply, /V546\/V547/);
  assert.match(result.reply, /直通/);
  assert.match(result.reply, /\/车次 V547 2/);
  assert.equal(result.card?.title, 'V546/V547 成都龙泉驿 → 佳木斯');
  assert.equal(result.card?.type, 'train');
  // 车型缺失时按 V 字头兜底为 25G 红皮；普速车头用 directions_subway。
  assert.equal(result.card.color, '#ec6941');
  assert.equal(result.card.tile, '#f4f4f4');
  assert.equal(result.card.band, '#ec6941');
  assert.equal(result.card.glyph, '#bf1f06');
  assert.equal(result.card.icon, 'directions_subway');
});

test('车次卡使用全程始终点与开行日期匹配主题专列，保留普通 25T 的时刻表配色', async () => {
  const { fetchImpl } = makeFetch([
    [
      'getTrainMain',
      {
        success: true,
        data: {
          car: '25TDC600V',
          numberKind: 'Y',
          timetable: [
            { station: '广州白云', trainCode: 'Y9001', depart: '08:00', day: 0 },
            { station: '深圳东', trainCode: 'Y9001', arrive: '10:00', day: 0 },
          ],
        },
      },
    ],
    ['getTrainDelayAll', { success: true, data: [] }],
    ['emu.railgo', { data: [] }],
  ]);
  const day = '2027-01-07';
  const result = await runRailway('/车次 Y9001', {
    fetchImpl,
    now: Date.parse(`${day}T08:00:00+08:00`),
    config: {
      railway: {
        provider: 'railgo',
        trainMedia: false,
        arknightsRuns: [{ code: 'Y9001', from: day, to: day }],
      },
    },
  });
  assert.equal(result.card?.liveryId, '25T-arknights');
  assert.equal(result.card.band, '#db050f');
});

test('车次卡片涂装色板按车型系列优先、字头兜底', async () => {
  const cases = [
    {
      car: 'CR450AF',
      code: 'G1',
      tile: '#cd0f1b',
      band: '#ff6118',
      glyph: '#ffffff',
      icon: 'directions_railway_2',
      tint: '#ff6118',
    },
    {
      car: 'CR450BF',
      code: 'G2',
      tile: '#cd0f1b',
      band: '#000000',
      glyph: '#ffffff',
      icon: 'directions_railway_2',
      tint: '#cd0f1b',
    },
    {
      car: 'CR400AF-B',
      code: 'G7',
      tile: '#dbdee1',
      band: '#cd0f1b',
      glyph: '#000000',
      icon: 'directions_railway_2',
      tint: '#cd0f1b',
    },
    {
      car: 'CR400BF-A',
      code: 'G3',
      tile: '#f4f4f4',
      band: '#ac710a',
      glyph: '#000000',
      icon: 'directions_railway_2',
      tint: '#ac710a',
    },
    {
      car: 'CR400AF-Z',
      code: 'G342',
      tile: '#d6d9dc',
      band: '#d21f2e',
      glyph: '#d4af37',
      icon: 'directions_railway_2',
      tint: '#d21f2e',
    },
    {
      car: 'CR400BF-BZ',
      code: 'G1966',
      tile: '#d9dde0',
      band: '#b01c2e',
      glyph: '#d4af37',
      icon: 'directions_railway_2',
      tint: '#b01c2e',
    },
    {
      car: 'CR400AF-S',
      code: 'G7',
      tile: '#d6d9dc',
      band: '#d21f2e',
      glyph: '#d4af37',
      icon: 'directions_railway_2',
      tint: '#d21f2e',
    },
    {
      car: 'CR400BF-GX',
      code: 'G7',
      tile: '#d9dde0',
      band: '#b01c2e',
      glyph: '#d4af37',
      icon: 'directions_railway_2',
      tint: '#b01c2e',
    },
    {
      car: 'CR400BF-C',
      code: 'G2456',
      tile: '#f4f4f4',
      band: '#ac710a',
      glyph: '#000000',
      icon: 'directions_railway_2',
      tint: '#ac710a',
    },
    {
      car: 'CR300AF',
      code: 'G4',
      tile: '#d0e4fb',
      band: '#cd0f1b',
      glyph: '#000000',
      icon: 'directions_railway_2',
      tint: '#cd0f1b',
    },
    {
      car: 'CR300BF',
      code: 'G5',
      tile: '#d0e4fb',
      band: '#ac710a',
      glyph: '#000000',
      icon: 'directions_railway_2',
      tint: '#ac710a',
    },
    {
      car: 'CRH380A',
      code: 'G100',
      tile: '#dbe0e1',
      band: '#013e97',
      glyph: '#000000',
      icon: 'directions_railway_2',
      tint: '#013e97',
    },
    {
      car: 'CRH2A',
      code: 'D2',
      tile: '#f4f4f4',
      band: '#013e97',
      glyph: '#000000',
      icon: 'directions_railway',
      tint: '#013e97',
    },
    {
      car: 'CRH3A',
      code: 'C1',
      tile: '#f4f4f4',
      band: '#3db7f0',
      glyph: '#0530a8',
      icon: 'directions_railway',
      tint: '#3db7f0',
    },
    {
      car: 'CJ6',
      code: 'S1',
      tile: '#f4f4f4',
      band: '#3db7f0',
      glyph: '#0530a8',
      icon: 'directions_railway',
      tint: '#3db7f0',
    },
    {
      car: 'CR220J',
      code: 'D3',
      tile: '#f4f4f4',
      band: '#000000',
      glyph: '#32c5c7',
      icon: 'directions_railway',
      tint: '#f4f4f4',
    },
    {
      car: 'CR200J3',
      code: 'D1',
      tile: '#12a719',
      band: '#000000',
      glyph: '#f5d000',
      icon: 'directions_railway',
      tint: '#12a719',
    },
    {
      car: 'LCR200J3-B',
      code: 'D87',
      tile: '#f4f4f4',
      band: '#ce1126',
      glyph: '#002868',
      icon: 'directions_railway',
      tint: '#ce1126',
    },
    {
      // CR200J 的 -C/-D 改进型：绿底红裙白车标
      car: 'CR200J3-C',
      code: 'D5',
      tile: '#08803e',
      band: '#cd0f1b',
      glyph: '#ffffff',
      icon: 'directions_railway',
      tint: '#cd0f1b',
    },
    {
      car: 'CR200J2-D',
      code: 'D6',
      tile: '#08803e',
      band: '#cd0f1b',
      glyph: '#ffffff',
      icon: 'directions_railway',
      tint: '#cd0f1b',
    },
    {
      car: '25T',
      code: 'Z4',
      tile: '#f4f4f4',
      band: '#db050f',
      glyph: '#092f67',
      icon: 'directions_subway',
      tint: '#db050f',
    },
    {
      car: '25KDC600V',
      code: 'N101',
      tile: '#195cc1',
      band: '#db050f',
      glyph: '#ffffff',
      icon: 'directions_subway',
      tint: '#db050f',
    },
    {
      car: '25GAC380V',
      code: 'V339',
      tile: '#f4f4f4',
      band: '#ec6941',
      glyph: '#bf1f06',
      icon: 'directions_subway',
      tint: '#ec6941',
    },
    {
      car: '25B',
      code: 'V601',
      tile: '#035e2c',
      band: '#91949b',
      glyph: '#f5d000',
      icon: 'directions_subway',
      tint: '#91949b',
    },
    // 车型缺失：按字头兜底
    {
      car: '',
      code: 'X1',
      tile: '#cd0f1b',
      band: '#ff6118',
      glyph: '#ffffff',
      icon: 'directions_railway_2',
      tint: '#ff6118',
    },
    {
      car: '',
      code: 'T1',
      tile: '#dbe0e1',
      band: '#013e97',
      glyph: '#000000',
      icon: 'directions_railway_2',
      tint: '#013e97',
    },
    {
      car: '',
      code: 'K1',
      tile: '#f4f4f4',
      band: '#013e97',
      glyph: '#000000',
      icon: 'directions_railway',
      tint: '#013e97',
    },
    {
      car: '',
      code: 'N1',
      tile: '#195cc1',
      band: '#db050f',
      glyph: '#ffffff',
      icon: 'directions_subway',
      tint: '#db050f',
    },
  ];
  for (const item of cases) {
    // 每轮清缓存：同一车次号配不同车型时避免命中上一轮的缓存。
    clearRailwayCache();
    const payload = {
      success: true,
      data: {
        numberKind: item.code.slice(0, 1),
        car: item.car,
        timetable: [
          {
            trainCode: item.code,
            day: 0,
            arrive: '06:00',
            depart: '06:00',
            stopTime: 0,
            station: '北京南',
            stationTelecode: 'VNP',
            runTime: 0,
          },
          {
            trainCode: item.code,
            day: 0,
            arrive: '07:00',
            depart: '07:00',
            stopTime: 0,
            station: '上海虹桥',
            stationTelecode: 'AOH',
            runTime: 60,
          },
        ],
      },
    };
    const { fetchImpl } = makeFetch([
      ['getTrainMain', payload],
      ['getTrainDelayAll', { success: true, data: [] }],
    ]);
    const result = await runRailway(`/车次 ${item.code}`, {
      fetchImpl,
      config: { railway: { enabled: true, provider: 'railgo' } },
    });
    const label = item.car || item.code;
    assert.equal(result.card?.type, 'train', label);
    assert.equal(result.card?.tile, item.tile, label);
    assert.equal(result.card?.band, item.band, label);
    assert.equal(result.card?.glyph, item.glyph, label);
    assert.equal(result.card?.icon, item.icon, label);
    assert.equal(result.card?.color, item.tint, label);
    if (item.car === 'LCR200J3-B') assert.equal(result.card.liveryId, 'LCR200J3-B');
  }
});

test('车组卡片：只有配属、暂无担当时仍按完整车组号选图', async () => {
  const id = 'CR200J3-B-4005';
  const { fetchImpl } = makeFetch([
    ['api/query?keyword=', { data: [] }],
    ['api/car/query', { data: [{ id, model: 'CR200J3-B' }] }],
  ]);
  const result = await runRailway(`/车组 ${id}`, {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.match(result.reply, /近期暂无担当记录/u);
  assert.equal(result.card?.iconTile?.liveryId, 'CR200J3-B');
});

test('车组卡片：没有专图时取最近一次担当的车次字头', async () => {
  const id = 'CRH2B-2461';
  const { fetchImpl } = makeFetch([
    [
      'api/query?keyword=',
      {
        data: [
          { runDate: '2026-11-29', trainCode: [id], trainNum: 'C1' },
          { runDate: '2026-11-30', trainCode: [id], trainNum: 'S1' },
        ],
      },
    ],
    ['api/car/query', { data: [{ id, model: 'CRH2B' }] }],
  ]);
  const result = await runRailway(`/车组 ${id}`, {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.card?.iconTile?.liveryId, 'CRH6');
});

test('车组卡片：冬奥 5162 使用瑞雪迎春涂装', async () => {
  const emuRows = {
    data: [
      {
        coupling: false,
        runDate: '2026-11-30',
        trainCode: ['CR400BF-C-5162'],
        trainNum: 'G2456',
      },
    ],
  };
  const carQuery = {
    count: 1,
    data: [
      {
        bureau: '北京局集团',
        depot: '北京北动车所',
        id: 'CR400BF-C-5162',
        model: 'CR400BF-C',
      },
    ],
    success: true,
  };
  const { fetchImpl } = makeFetch([
    ['api/query?keyword=CR400BF-C-5162', emuRows],
    ['api/car/query', carQuery],
  ]);
  const result = await runRailway('/车组 CR400BF-C-5162', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.handled, true);
  // 同型 5144/5145 仍是金凤凰，5162 用冬奥「瑞雪迎春」冰蓝色带。
  assert.equal(result.card?.color, '#4fa8d8');
  assert.deepEqual(result.card?.iconTile, {
    liveryId: 'CR400BF-C-5162',
    tile: '#f4f4f4',
    band: '#4fa8d8',
    glyph: '#1f6fa8',
    icon: 'directions_railway',
  });
});

test('车组卡片：亚运 0524 使用虹韵紫涂装', async () => {
  const emuRows = {
    data: [
      {
        coupling: false,
        runDate: '2026-11-30',
        trainCode: ['CR400BF-Z-0524'],
        trainNum: 'G7715',
      },
    ],
  };
  const carQuery = {
    count: 1,
    data: [{ bureau: '上海局集团', depot: '杭州动车所', id: 'CR400BF-Z-0524', model: 'CR400BF-Z' }],
    success: true,
  };
  const { fetchImpl } = makeFetch([
    ['api/query?keyword=CR400BF-Z-0524', emuRows],
    ['api/car/query', carQuery],
  ]);
  const result = await runRailway('/车组 CR400BF-Z-0524', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.handled, true);
  assert.equal(result.card?.color, '#5e3a8c');
  assert.deepEqual(result.card?.iconTile, {
    liveryId: 'CR400BF-Z-0524',
    tile: '#7b4fa8',
    band: '#5e3a8c',
    glyph: '#ffffff',
    icon: 'directions_railway_2',
  });
});

test('车组卡片：动感号 0251 使用银色红橙涂装', async () => {
  const emuRows = {
    data: [
      {
        coupling: false,
        runDate: '2026-11-30',
        trainCode: ['CRH380A-0251'],
        trainNum: 'G5827',
      },
    ],
  };
  const carQuery = {
    count: 1,
    data: [{ bureau: '港铁', depot: '石岗列车停放处', id: 'CRH380A-0251', model: 'CRH380A' }],
    success: true,
  };
  const { fetchImpl } = makeFetch([
    ['api/query?keyword=CRH380A-0251', emuRows],
    ['api/car/query', carQuery],
  ]);
  const result = await runRailway('/车组 CRH380A-0251', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.handled, true);
  assert.equal(result.card?.color, '#e4572e');
  assert.deepEqual(result.card?.iconTile, {
    liveryId: 'CRH380A-MTR',
    tile: '#d9dde0',
    band: '#e4572e',
    glyph: '#000000',
    icon: 'directions_railway_2',
  });
});

test('车组卡片标题图标使用车型 SVG 并保留回退色板', async () => {
  const emuRows = {
    data: [
      {
        coupling: false,
        runDate: '2026-11-30',
        trainCode: ['CR400BF-A-5057'],
        trainNum: 'G1',
      },
    ],
  };
  const carQuery = {
    count: 1,
    data: [
      { bureau: '上海局集团', depot: '上海南动车所', id: 'CR400BF-A-5057', model: 'CR400BF-A' },
    ],
    success: true,
  };
  const { fetchImpl } = makeFetch([
    ['api/query?keyword=CR400BF-A-5057', emuRows],
    ['api/car/query', carQuery],
  ]);
  const result = await runRailway('/车组 CR400BF-A-5057', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.card?.type, 'action');
  // CR400BF-A 与普通 CR400BF 共用金凤凰图标。
  assert.deepEqual(result.card?.iconTile, {
    liveryId: 'CR400BF',
    tile: '#f4f4f4',
    band: '#ac710a',
    glyph: '#000000',
    icon: 'directions_railway_2',
  });
});

test('车次详情：上游全部失败时降级文案', async () => {
  const { fetchImpl } = makeFetch([
    ['getTrainMain', () => Promise.reject(new Error('boom'))],
    ['travelServiceQrcodeTrainInfo', () => Promise.reject(new Error('boom'))],
  ]);
  const result = await runRailway('/车次 G1', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'auto' } },
  });
  assert.equal(result.handled, true);
  assert.match(result.reply, /取不到|暂无|稍后/);
});

// —— P1：交路与车组 ——

test('车次卡合并交路：显示最新车底，并按车组匹配颜色', async () => {
  // 12 条交路记录：文字只列前 3 条，卡片展示最近 10 次。
  const emuRows = {
    data: Array.from({ length: 12 }, (_, index) => ({
      coupling: index === 0,
      runDate: `2026-11-${String(30 - index).padStart(2, '0')}`,
      trainCode: [index === 0 ? 'CR400BF-A-5057' : `CR400BF-A-${5080 + index}`],
      trainNum: 'G1',
    })),
  };
  const { fetchImpl } = makeFetch([
    ['getTrainMain', railgoMain],
    ['getTrainDelayAll', railgoDelay],
    ['emu.railgo', emuRows],
  ]);
  const result = await runRailway('/车次 G1', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.handled, true);
  // 交路并入车次：文字与卡片 meta 都带最新车底
  assert.match(result.reply, /车底 CR400BF-A-5057/);
  assert.match(result.reply, /近期车底/);
  assert.match(result.reply, /卡片含最近 10 次/);
  assert.ok(result.card.meta.includes('车底 CR400BF-A-5057'));
  // 卡片放完整经停表，不再分页到 10 条
  assert.equal(result.card.rows.length, railgoMain.data.timetable.length);
  // 到 / 开拆成两列：始发站只有发时、终到站只有到时
  assert.equal(result.card.rows[0].arrive, undefined);
  assert.equal(result.card.rows[0].depart, railgoMain.data.timetable[0].depart);
  const lastRow = result.card.rows[result.card.rows.length - 1];
  assert.equal(lastRow.depart, undefined);
  assert.equal(lastRow.arrive, railgoMain.data.timetable.at(-1).arrive);
  // 卡片底部展示最近 10 次车底
  assert.equal(result.card.recentUnits.length, 10);
  assert.equal(result.card.recentUnits[0].unit, 'CR400BF-A-5057');
  assert.equal(result.card.recentUnits[0].coupling, true);
  // 车底不是特殊涂装时，仍按车型 金凤凰 配色
  assert.equal(result.card.color, '#ac710a');
});

test('车次卡：倒数第二站到发相同时，终到时刻放进发时列', async () => {
  const payload = {
    success: true,
    data: {
      numberKind: 'G',
      car: 'CR400BF',
      runner: '测试客运段',
      carOwner: '测试动车段',
      timetable: [
        {
          trainCode: 'G9',
          day: 0,
          arrive: '06:00',
          depart: '06:00',
          stopTime: 0,
          station: '甲站',
          stationTelecode: 'AAA',
          runTime: 0,
        },
        {
          trainCode: 'G9',
          day: 0,
          arrive: '07:00',
          depart: '07:00',
          stopTime: 0,
          station: '乙站',
          stationTelecode: 'BBB',
          runTime: 60,
        },
        {
          trainCode: 'G9',
          day: 0,
          arrive: '08:00',
          depart: '08:00',
          stopTime: 0,
          station: '丙站',
          stationTelecode: 'CCC',
          runTime: 120,
        },
      ],
    },
  };
  const { fetchImpl } = makeFetch([
    ['getTrainMain', payload],
    ['getTrainDelayAll', { success: true, data: [] }],
    ['emu.railgo', { data: [] }],
  ]);
  const result = await runRailway('/车次 G9', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.handled, true);
  const rows = result.card.rows;
  assert.equal(rows.length, 3);
  // 乙站到开相同：只保留发时；丙站作为终到原本只有到时，应挪到发时列
  assert.equal(rows[1].arrive, undefined);
  assert.equal(rows[1].depart, '07:00');
  assert.equal(rows[2].arrive, undefined);
  assert.equal(rows[2].depart, '08:00');
});

test('车次卡：50 站也完整保留（上限 120 站）', async () => {
  const timetable = Array.from({ length: 50 }, (_, index) => ({
    trainCode: 'V1',
    day: 0,
    arrive: '06:00',
    depart: '06:00',
    stopTime: index === 0 || index === 49 ? 0 : 2,
    station: `测试站${index + 1}`,
    stationTelecode: 'TST',
    runTime: index * 10,
  }));
  const payload = {
    success: true,
    data: { numberKind: 'V', car: '25G', runner: '测试客运段', carOwner: '测试车辆段', timetable },
  };
  const { fetchImpl } = makeFetch([
    ['getTrainMain', payload],
    ['getTrainDelayAll', { success: true, data: [] }],
    ['emu.railgo', { data: [] }],
  ]);
  const result = await runRailway('/车次 V1', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.handled, true);
  assert.equal(result.card.rows.length, 50);
  assert.equal(result.card.recentUnits.length, 0);
});

test('车次卡：最新车组是冬奥 5162 时用特殊涂装', async () => {
  const chunyun = {
    success: true,
    data: {
      numberKind: 'G',
      car: 'CR400BF-C',
      runner: '北京客运段',
      carOwner: '北京动车段',
      timetable: [
        {
          trainCode: 'G2456',
          day: 0,
          arrive: '15:15',
          depart: '15:15',
          stopTime: 0,
          station: '西安北',
          stationTelecode: 'EAY',
          runTime: 0,
        },
        {
          trainCode: 'G2456',
          day: 0,
          arrive: '22:00',
          depart: '22:00',
          stopTime: 0,
          station: '北京北',
          stationTelecode: 'VAP',
          runTime: 405,
        },
      ],
    },
  };
  const emu = {
    data: [
      { coupling: false, runDate: '2026-11-30', trainCode: ['CR400BF-C-5162'], trainNum: 'G2456' },
    ],
  };
  const { fetchImpl } = makeFetch([
    ['getTrainMain', chunyun],
    ['getTrainDelayAll', { success: true, data: [] }],
    ['emu.railgo', emu],
  ]);
  const result = await runRailway('/车次 G2456', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.handled, true);
  assert.ok(result.card.meta.includes('车底 CR400BF-C-5162'));
  // 5162 是冬奥「瑞雪迎春」，色带应为冰蓝而不是金凤凰
  assert.equal(result.card.liveryId, 'CR400BF-C-5162');
  assert.equal(result.card.color, '#4fa8d8');
  assert.equal(result.card.tile, '#f4f4f4');
});

test('车次卡：RailGo 交路失败时回退 rail.re 拿车底', async () => {
  const railre = [{ date: '2026-11-29 11:24', emu_no: 'CR400BFA5066', train_no: 'G1' }];
  const { fetchImpl } = makeFetch([
    ['getTrainMain', railgoMain],
    ['getTrainDelayAll', railgoDelay],
    ['emu.railgo', () => Promise.reject(new Error('boom'))],
    ['api.rail.re/train/G1', railre],
  ]);
  const result = await runRailway('/车次 G1', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'auto' } },
  });
  assert.equal(result.handled, true);
  assert.match(result.reply, /车底 CR400BFA5066/);
});

test('车组：配属与近期担当', async () => {
  const { fetchImpl } = makeFetch([
    ['api/query?keyword=CR400BF-A-5057', railgoEmuByUnit],
    ['api/car/query', railgoCarQuery],
  ]);
  const result = await runRailway('/车组 CR400BF-A-5057', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.equal(result.handled, true);
  assert.match(result.reply, /CR400BF-A-5057/);
  assert.match(result.reply, /上海局集团|上海动车所/);
  assert.match(result.reply, /G1/);
});

// —— 开关、限流与熔断 ——

test('总开关关闭时直接提示', async () => {
  const result = await runRailway('/车站 北京南', { config: { railway: { enabled: false } } });
  assert.equal(result.handled, true);
  assert.match(result.reply, /铁路功能/);
});

test('铁路查询按群限流', async () => {
  const { fetchImpl } = makeFetch([
    ['getTrainMain', railgoMain],
    ['getTrainDelayAll', railgoDelay],
  ]);
  const config = { railway: { enabled: true, provider: 'railgo', ratePerGroupPerMin: 1 } };
  const now = () => Date.parse('2026-11-30T05:30:00Z');
  const first = await runRailway('/车次 G1', { fetchImpl, config, now });
  assert.match(first.reply, /北京南/);
  const second = await runRailway('/车次 G1', { fetchImpl, config, now });
  assert.match(second.reply, /频繁|稍后/);
});

test('离线车站指令不受限流影响', async () => {
  const config = { railway: { enabled: true, ratePerGroupPerMin: 1 } };
  const first = await runRailway('/车站 北京南', { config });
  const second = await runRailway('/电报码 VNP', { config });
  assert.match(first.reply, /VNP/);
  assert.match(second.reply, /VNP/);
});

// —— 车站大屏 ——

const BOARD_STATION = {
  code: 'AOH',
  name: '上海虹桥',
};

function makeBoardFetch() {
  const rows = [
    {
      station_train_code: 'G712',
      start_time: '16:03',
      arrive_time: '16:03',
      start_station_name: '伊春西',
      end_station_name: '上海虹桥',
      train_style: 'CR400BF',
      platform_no: '6A',
    },
    {
      station_train_code: 'G123',
      start_time: '14:00',
      arrive_time: '13:58',
      start_station_name: '北京南',
      end_station_name: '上海虹桥',
      train_style: 'CR400AF',
    },
    {
      station_train_code: 'G456',
      start_time: '15:00',
      arrive_time: '----',
      start_station_name: '上海虹桥',
      end_station_name: '杭州东',
      train_style: 'CR400BF-BZ',
    },
    {
      station_train_code: 'D789',
      start_time: '13:00',
      arrive_time: '12:58',
      start_station_name: '南京南',
      end_station_name: '南京南',
      train_style: 'CRH2A',
    },
  ];
  return makeFetch([
    ['bigScreen/queryTrainByStation', () => response({ status: true, data: rows })],
    ['api.rail.re', () => response([])],
  ]);
}

test('车站大屏：出发列表排除终到本站的到达行', async () => {
  const { fetchImpl } = makeBoardFetch();
  const result = await runRailway('/大屏 上海虹桥', {
    fetchImpl,
    config: { railway: { enabled: true } },
  });
  assert.equal(result.handled, true);
  assert.match(result.reply, /上海虹桥 出发大屏/);
  assert.match(result.reply, /G456/);
  assert.doesNotMatch(result.reply, /G712/);
  assert.equal(result.card?.type, 'station-board');
  assert.ok(result.card.entries.length >= 1);
  assert.match(result.reply, /查车站档案：\/车站 上海虹桥/);
  assert.match(result.reply, /查车次时刻：\/车次/);
  assert.match(result.card.footer, /\/车站/);
});

test('车站大屏：到达方向包含终到车次', async () => {
  const { fetchImpl } = makeBoardFetch();
  const result = await runRailway('/大屏 上海虹桥 到达', {
    fetchImpl,
    config: { railway: { enabled: true } },
  });
  assert.match(result.reply, /到达大屏/);
  assert.match(result.reply, /G712/);
  assert.match(result.reply, /始发 伊春西/);
});

test('车站大屏：全部方向合并到发，并提示可只看单向', async () => {
  const { fetchImpl } = makeBoardFetch();
  const result = await runRailway('/大屏 上海虹桥 全部', {
    fetchImpl,
    config: { railway: { enabled: true } },
  });
  assert.match(result.reply, /上海虹桥 到发大屏/);
  assert.match(result.reply, /15:00 G456 终到 杭州东/u);
  assert.match(result.reply, /13:58 G123 始发 北京南/u);
  assert.doesNotMatch(result.reply, /\[发\]|\[到\]/u);
  assert.match(result.reply, /可加「出发」或「到达」只看单向/u);
  assert.equal(result.card?.type, 'station-board');
  assert.equal(result.card.direction, 'all');
  assert.deepEqual(result.card.entries.map((entry) => entry.kind).sort(), [
    'arrival',
    'arrival',
    'departure',
  ]);
});

test('车站大屏：今天没有后续车次时自动看明天', async () => {
  const today = [
    {
      station_train_code: 'D1',
      start_time: '08:00',
      arrive_time: '----',
      start_station_name: '上海虹桥',
      end_station_name: '南京南',
    },
  ];
  const tomorrow = [
    {
      station_train_code: 'G999',
      start_time: '09:00',
      arrive_time: '----',
      start_station_name: '上海虹桥',
      end_station_name: '北京南',
      train_style: 'CR400BF',
    },
  ];
  const fetchImpl = async (input, options = {}) => {
    const url = String(input);
    if (url.includes('bigScreen/queryTrainByStation')) {
      const body = String(options.body ?? '');
      return response({
        status: true,
        data: body.includes('20261201') ? tomorrow : today,
      });
    }
    throw new Error(`未预期：${url}`);
  };
  const result = await runRailway('/大屏 上海虹桥', {
    fetchImpl,
    config: { railway: { enabled: true } },
  });
  assert.match(result.reply, /明天/);
  assert.match(result.reply, /G999/);
});

test('车站大屏：状态由实际时刻推算，经停站来自时刻表', async () => {
  const board = [
    {
      station_train_code: 'G456',
      start_time: '15:55',
      arrive_time: '15:53',
      update_start_time: '1605',
      update_arrive_time: '1553',
      start_station_name: '南京南',
      end_station_name: '宁波',
    },
    {
      station_train_code: 'G7311',
      start_time: '17:02',
      arrive_time: '17:00',
      update_start_time: '1702',
      update_arrive_time: '1700',
      start_station_name: '南京南',
      end_station_name: '杭州东',
    },
    {
      station_train_code: 'G122',
      start_time: '16:20',
      arrive_time: '----',
      update_start_time: '0618',
      start_station_name: '上海虹桥',
      end_station_name: '北京南',
    },
  ];
  const stops = {
    G456: ['南京南', '镇江南', '常州北', '无锡东', '苏州北', '上海虹桥', '杭州东', '宁波'],
    G7311: ['南京南', '镇江南', '常州北', '无锡东', '苏州北', '上海虹桥', '嘉兴南', '杭州东'],
    G122: ['上海虹桥', '苏州北', '无锡东', '常州北', '南京南', '济南西', '北京南'],
  };
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('bigScreen/queryTrainByStation')) {
      return response({ status: true, data: board });
    }
    if (url.includes('getTrainMain')) {
      const code = /trainNum=([^&]+)/u.exec(url)?.[1] ?? '';
      return response({
        success: true,
        data: {
          car: 'CR400BF',
          timetable: (stops[code] ?? []).map((station, index) => ({
            station,
            stationTelecode: '',
            arrive: `${String(8 + index).padStart(2, '0')}:00`,
            depart: `${String(8 + index).padStart(2, '0')}:05`,
            day: 0,
            stopTime: 2,
          })),
        },
      });
    }
    throw new Error(`未预期：${url}`);
  };
  const result = await runRailway('/大屏 上海虹桥', { fetchImpl });
  const entries = result.card.entries;
  const byCode = Object.fromEntries(entries.map((entry) => [entry.code, entry]));
  assert.equal(byCode.G456.status, '晚点10分');
  assert.equal(byCode.G456.statusTone, 'late');
  assert.equal(byCode.G7311.status, '正点');
  assert.equal(byCode.G7311.statusTone, 'ontime');
  assert.equal(byCode.G122.status, '—');
  // 出发行的经停摘要从本站（上海虹桥）之后算起，不再把已经过站的镇江南等列进来。
  assert.match(byCode.G456.stops, /杭州东/);
  assert.doesNotMatch(byCode.G456.stops, /镇江南/);
  assert.equal(byCode.G456.startStation, '南京南');
  assert.equal(byCode.G456.endStation, '宁波');
});

// —— 随机车站 & 卡片互推 ——

test('随机车站：可指定城市，卡片提示查大屏', async () => {
  const result = await runRailway('/随机车站 沈阳', { random: () => 0 });
  assert.equal(result.handled, true);
  assert.equal(result.card?.type, 'station');
  assert.equal(result.card.city, '沈阳');
  assert.match(result.reply, /随机车站：/);
  assert.match(result.reply, /\/大屏 /);
  assert.match(result.card.footer, /\/大屏 /);
});

test('车站卡提示查大屏，车次卡提示查车站', async () => {
  const station = await runRailway('/车站 北京南');
  assert.match(station.reply, /查实时到发大屏：\/大屏 北京南/);
  assert.match(station.card.footer, /\/大屏 北京南/);

  const { fetchImpl } = makeFetch([
    ['getTrainMain', railgoMain],
    ['getTrainDelayAll', railgoDelay],
  ]);
  const train = await runRailway('/车次 G1', {
    fetchImpl,
    config: { railway: { enabled: true, provider: 'railgo' } },
  });
  assert.match(train.reply, /查车站档案：\/车站 北京南/);
  assert.match(train.card.footer, /\/车站 北京南/);
});

test('车型封面目标：CJ1 车组覆盖、澜沧号/动感号页面与普速客车', () => {
  const cj1 = resolveTrainCoverTarget('CRH3A', 'CRH3A-0302');
  assert.equal(cj1.kind, 'page');
  assert.equal(cj1.pageTitle, '和谐号CJ1型电力动车组');
  assert.equal(cj1.unitNumber, '0302');
  assert.equal(resolveTrainCoverTarget('CRH3A', 'CRH3A-0502').pageTitle, '和谐号CJ1型电力动车组');

  const lc = resolveTrainCoverTarget('LCR200J3-B', '');
  assert.equal(lc.pageTitle, '磨万铁路澜沧号电力动车组');
  assert.equal(
    resolveTrainCoverTarget('CR200J', 'LCR200J3-B-0001').pageTitle,
    '磨万铁路澜沧号电力动车组',
  );
  const vibrant = resolveTrainCoverTarget('CRH380A', 'CRH380A-0253');
  assert.equal(vibrant.pageTitle, '港鐵動感號高速電動列車');
  assert.equal(vibrant.unitNumber, '0253');

  const cr400 = resolveTrainCoverTarget('CR400BF-C', 'CR400BF-C-5162');
  assert.equal(cr400.kind, 'emu');
  assert.equal(cr400.modelKey, 'CR400BF');
  assert.equal(cr400.unitNumber, '5162');

  for (const [carType, key] of [
    ['25T', '25T'],
    ['25K', '25K'],
    ['25G型', '25G'],
    ['25B', '25B'],
    ['22B', '22B'],
    ['22', '22'],
    ['19T', '19T'],
    ['18', '18'],
  ]) {
    const coach = resolveTrainCoverTarget(carType, '');
    assert.equal(coach?.kind, 'coach', `${carType} 应识别为客车型号`);
    assert.equal(coach?.coachKey, key, `${carType} 归一化车型`);
  }
  assert.equal(normalizeCoachTypeKey('25G型'), '25G');
  assert.equal(resolveTrainCoverTarget('', ''), null);
  assert.equal(resolveTrainCoverTarget('CR400BF', 'CR400BF-5033').kind, 'emu');
});

test('图片拍摄元数据优先、缺失时准确回退上传日期并保持纯日期时区', () => {
  assert.equal(normalizeQiuwenCaptureDate('2024:01:02 23:30:00'), '2024-01-02');
  assert.equal(normalizeQiuwenCaptureDate('2024-01-02T23:30:00-08:00'), '2024-01-02');
  assert.equal(formatQiuwenDate('2024-01-02'), '2024-01-02');
  assert.equal(
    formatQiuwenImageDate({
      imageCaptureDate: '2024-01-02',
      imageUpdatedAt: '2025-03-04T00:00:00Z',
    }).text,
    '拍摄/创建 2024-01-02',
  );
  assert.equal(
    formatQiuwenImageDate({ imageUpdatedAt: '2025-03-04T00:00:00Z' }).text,
    '上传/版本 2025-03-04',
  );
  assert.equal(
    parseQiuwenCaptureMetadata({
      extmetadata: { DateTimeOriginal: { value: '2020:06:07 08:09:10' } },
    }).captureDate,
    '2020-06-07',
  );
});

test('loadQiuwenSubjectMedia：地铁车站消歧义条目取图，开关关闭返回 null', async () => {
  const image = Buffer.from('89504e470d0a1a0a', 'hex');
  const fetchImpl = async (url) => {
    const text = String(url);
    const parsed = new URL(text);
    if (text.includes('/tu.test/')) {
      return response(image, { headers: { 'content-type': 'image/png' } });
    }
    if (parsed.searchParams.get('list') === 'search') {
      return response({ query: { search: [] } });
    }
    if (parsed.searchParams.get('generator') === 'images') {
      const title = parsed.searchParams.get('titles');
      if (title === '九里站（大连市）') {
        return response({
          query: {
            pages: [
              {
                title: 'File:Jiuli.jpg',
                imageinfo: [
                  {
                    url: 'https://tu.test/Jiuli.jpg',
                    thumburl: 'https://tu.test/thumb/Jiuli.jpg',
                    descriptionurl: 'https://www.qiuwenbaike.cn/wiki/File:Jiuli.jpg',
                    width: 800,
                    height: 600,
                    mime: 'image/jpeg',
                    size: 1000,
                  },
                ],
                categories: [],
              },
            ],
          },
        });
      }
      return response({ query: { pages: [] } });
    }
    if (parsed.searchParams.get('prop') === 'imageinfo') {
      return response({
        query: {
          pages: [
            {
              imageinfo: [
                {
                  extmetadata: {
                    Artist: { value: '测试作者' },
                    LicenseShortName: { value: 'CC BY-SA 4.0' },
                  },
                  timestamp: '2026-12-01T00:00:00Z',
                },
              ],
            },
          ],
        },
      });
    }
    const titles = (parsed.searchParams.get('titles') ?? '').split('|');
    return response({
      query: {
        pages: titles.map((title) =>
          title === '九里站（大连市）'
            ? {
                title,
                extract: '九里站是位于大连市的地铁车站。',
                fullurl: 'https://www.qiuwenbaike.cn/wiki/Jiuli',
                touched: '2026-12-01T00:00:00Z',
                categories: [],
              }
            : { title, missing: true },
        ),
      },
    });
  };

  const media = await loadQiuwenSubjectMedia({
    config: {
      railway: { stationMedia: true, qiuwenBase: 'https://qiuwenbaike.cn', timeoutMs: 2000 },
    },
    fetchImpl,
    subjectKind: 'station',
    name: '九里',
    city: '大连',
  });
  assert.match(media?.imageDataUri ?? '', /^data:image\/png;base64,/u);
  assert.match(media?.credit ?? '', /测试作者/u);
  assert.equal(media?.sourceUrl, 'https://www.qiuwenbaike.cn/wiki/Jiuli');

  const disabled = await loadQiuwenSubjectMedia({
    config: {},
    fetchImpl,
    subjectKind: 'station',
    name: '九里',
  });
  assert.equal(disabled, null);
});
