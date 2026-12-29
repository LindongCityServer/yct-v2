import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { parseIncomingCommand } from '../src/commands.mjs';
import { clearJourneyCaches, handleJourneyCommand } from '../src/railjourney.mjs';

const NOW = Date.parse('2026-12-01T02:00:00Z'); // 北京时间 2026-12-01 10:00
const GROUP_ID = 'group-journey-test';
const CONTEXT = {
  kind: 'group',
  groupId: GROUP_ID,
  userId: 'u1',
  userName: '测试员',
  role: 'member',
};

let statePath = '';

beforeEach(() => {
  statePath = join(mkdtempSync(join(tmpdir(), 'journey-')), 'state.json');
  clearJourneyCaches();
});

afterEach(() => {
  try {
    rmSync(join(statePath, '..'), { recursive: true, force: true });
  } catch {
    // ignore
  }
});

function response(body) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    async json() {
      return body;
    },
  };
}

function boardRows(rows) {
  return response({ data: rows });
}

function departure(trainCode, startTime, endStation, startStation = '北京南') {
  return {
    station_train_code: trainCode,
    start_time: startTime,
    arrive_time: '----',
    start_station_name: startStation,
    end_station_name: endStation,
    train_style: 'CR400BF',
    start_train_date: '20261201',
  };
}

function timetable(car, rows) {
  return {
    success: true,
    data: {
      car,
      timetable: rows.map(([station, stationTelecode, arrive, depart, stopTime = 0]) => ({
        station,
        stationTelecode,
        arrive,
        depart,
        day: 0,
        stopTime,
      })),
    },
  };
}

const G200_TIMETABLE = timetable('CR400BF', [
  ['北京南', 'VNP', '10:20', '10:20', 0],
  ['天津南', 'TIP', '10:55', '10:57', 2],
  ['济南西', 'JGK', '12:10', '12:10', 0],
]);
const G300_TIMETABLE = timetable('CR400BF', [
  ['北京南', 'VNP', '11:30', '11:30', 0],
  ['天津南', 'TIP', '12:00', '12:02', 2],
  ['南京南', 'NKH', '16:00', '16:00', 0],
]);
const G50_TIMETABLE = timetable('CR400BF', [
  ['济南西', 'JGK', '13:00', '13:00', 0],
  ['北京南', 'VNP', '14:30', '14:30', 0],
]);

function makeFetch(overrides = {}) {
  const calls = [];
  const fetchImpl = async (input, options = {}) => {
    const url = String(input);
    calls.push({ url, body: options.body ?? '' });
    if (typeof overrides === 'function') {
      const handled = overrides(url, options);
      if (handled) {
        return handled;
      }
    }
    if (url.includes('bigScreen/queryTrainByStation')) {
      const code = /train_station_code=([^&]+)/u.exec(String(options.body ?? ''))?.[1] ?? '';
      const stationName =
        code === 'VNP' ? '北京南' : code === 'TIP' ? '天津南' : code === 'JGK' ? '济南西' : '';
      if (stationName === '北京南') {
        return boardRows([
          departure('G100', '09:50', '上海虹桥'),
          departure('G200', '10:20', '济南西'),
          departure('G300', '12:00', '南京南'),
        ]);
      }
      if (stationName === '天津南') {
        return boardRows([departure('G300', '12:00', '南京南', '天津南')]);
      }
      if (stationName === '济南西') {
        return boardRows([
          departure('G50', '13:00', '北京南', '济南西'),
          departure('G60', '13:20', '上海虹桥', '济南西'),
        ]);
      }
      return boardRows([]);
    }
    if (url.includes('getTrainMain')) {
      if (url.includes('G200')) return response(G200_TIMETABLE);
      if (url.includes('G300')) return response(G300_TIMETABLE);
      if (url.includes('G50')) return response(G50_TIMETABLE);
      return response({ success: false, msg: 'not found' });
    }
    if (url.includes('api/query?keyword=')) {
      return response({ data: [] });
    }
    throw new Error(`未预期的请求：${url}`);
  };
  return { fetchImpl, calls };
}

function config() {
  return {
    weather: { city: '北京' },
    railway: { enabled: true },
    journey: { statePath },
  };
}

function run(
  command,
  {
    fetchImpl,
    now = NOW,
    baseCity = '北京',
    context = CONTEXT,
    random = () => 0,
    args = '',
    config: configOverride,
  } = {},
) {
  return handleJourneyCommand({
    text: command,
    args,
    command,
    config: configOverride ?? config(),
    context,
    fetchImpl,
    now,
    baseCity,
    random,
    logger: { warn() {} },
  });
}

function readState() {
  return JSON.parse(readFileSync(statePath, 'utf8'));
}

test('上车：选出 10 分钟后最早的一班，并写入状态', async () => {
  const { fetchImpl } = makeFetch();
  const result = await run('journeyStart', { fetchImpl });
  assert.equal(result.handled, true);
  assert.match(result.reply, /G200/);
  assert.match(result.reply, /北京南/);
  assert.equal(result.card?.type, 'notice');
  assert.ok(result.card.stops.length >= 3);
  assert.equal(result.card.stops[0].label, '北京南');
  assert.equal(result.card.stops[0].detail, '上车站');
  assert.equal(result.card.stops[1].label, '天津南');
  assert.match(result.card.stops[1].time, /10:55\/10:57/u);
  const state = readState();
  const journey = state.groups[GROUP_ID];
  assert.equal(journey.status, 'riding');
  assert.equal(journey.current.trainCode, 'G200');
  assert.equal(journey.legs.length, 0);
});

test('铁路漫游从中途站上车也按完整路线、始发日选取主题图标', async () => {
  const cfg = config();
  cfg.railway.trainMedia = false;
  cfg.railway.arknightsRuns = [{ code: 'Y9001', from: '2027-01-07', to: '2027-01-07' }];
  const { fetchImpl } = makeFetch((url, options) => {
    if (url.includes('bigScreen/queryTrainByStation')) {
      if (!String(options.body).includes('train_station_code=RTQ')) return boardRows([]);
      return boardRows([
        {
          ...departure('Y9001', '10:20', '深圳东', '广州白云'),
          train_style: '25T',
          start_train_date: '20270107',
        },
      ]);
    }
    if (url.includes('getTrainMain'))
      return response(
        timetable('25T', [
          ['广州白云', 'GBA', '09:20', '09:20'],
          ['东莞', 'RTQ', '10:18', '10:20'],
          ['深圳东', 'BJQ', '11:00', '11:00'],
        ]),
      );
  });
  const opts = {
    config: cfg,
    baseCity: '东莞',
    now: Date.parse('2027-01-07T10:00:00+08:00'),
    fetchImpl,
  };
  await run('journeyStart', opts);
  const result = await run('journeyStatus', { ...opts, now: opts.now + 30 * 60_000 });
  assert.equal(result.card?.liveryId, '25T-arknights', result.reply);
});

test('上车卡保留车站封面图，并标注求闻百科图片更新时间', async () => {
  const { fetchImpl: baseFetch } = makeFetch();
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  const imageResponse = {
    ok: true,
    status: 200,
    headers: {
      get: (name) => (String(name).toLowerCase() === 'content-type' ? 'image/jpeg' : null),
    },
    async arrayBuffer() {
      return jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength);
    },
  };
  const fetchImpl = async (input, options = {}) => {
    const url = String(input);
    if (url.includes('iiprop=')) {
      return response({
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
      });
    }
    if (url.includes('qiuwenbaike.cn/api.php')) {
      const title = new URL(url).searchParams.get('titles') || '北京南站';
      return response({
        query: {
          pages: [
            {
              title,
              extract: `${title}简介。`,
              pageimage: 'demo.jpg',
              thumbnail: { source: 'https://tu.zhongwen.wiki/demo.jpg' },
              fullurl: `https://www.qiuwenbaike.cn/wiki/${encodeURIComponent(title)}`,
              touched: '2026-05-30T00:00:00Z',
            },
          ],
        },
      });
    }
    if (url.includes('tu.zhongwen.wiki')) {
      return imageResponse;
    }
    return baseFetch(input, options);
  };
  const result = await run('journeyStart', {
    fetchImpl,
    config: {
      weather: { city: '北京' },
      railway: { enabled: true, stationMedia: true },
      journey: { statePath },
    },
  });
  assert.match(result.card.imageDataUri ?? '', /^data:image\/jpeg;base64,/u);
  assert.match(result.card.imageCredit ?? '', /N509FZ/u);
  assert.match(result.card.imageCredit ?? '', /上传\/版本 2025-12-22/u);
});

test('行程卡：显示车型百科封面（按车型匹配，不按车组号）', async () => {
  const { fetchImpl: baseFetch } = makeFetch();
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  const imageResponse = {
    ok: true,
    status: 200,
    headers: {
      get: (name) => (String(name).toLowerCase() === 'content-type' ? 'image/jpeg' : null),
    },
    async arrayBuffer() {
      return jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength);
    },
  };
  const config = {
    weather: { city: '北京' },
    railway: { enabled: true, stationMedia: true, trainMedia: true },
    journey: { statePath },
  };
  const fetchImpl = async (input, options = {}) => {
    const url = String(input);
    if (url.includes('qiuwenbaike.cn/api.php')) {
      if (url.includes('list=search')) {
        return response({ query: { search: [{ title: '复兴号CR400BF型电力动车组' }] } });
      }
      if (url.includes('iiprop=')) {
        return response({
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
        });
      }
      const title = new URL(url).searchParams.get('titles') || '复兴号CR400BF型电力动车组';
      return response({
        query: {
          pages: [
            {
              title,
              pageimage: 'demo.jpg',
              thumbnail: { source: 'https://tu.zhongwen.wiki/demo.jpg' },
              fullurl: `https://www.qiuwenbaike.cn/wiki/${encodeURIComponent(title)}`,
              touched: '2026-05-30T00:00:00Z',
            },
          ],
        },
      });
    }
    if (url.includes('tu.zhongwen.wiki')) {
      return imageResponse;
    }
    return baseFetch(input, options);
  };
  await run('journeyStart', { fetchImpl, config });
  const result = await run('journeyStatus', {
    fetchImpl,
    config,
    now: Date.parse('2026-12-01T03:10:00Z'),
  });
  assert.equal(result.card?.type, 'train');
  assert.match(result.card.imageDataUri ?? '', /^data:image\/jpeg;base64,/u);
  assert.match(result.card.imageCredit ?? '', /N509FZ/u);
  assert.match(result.card.imageCredit ?? '', /CC BY-SA 4\.0/u);
  assert.match(result.card.imageCaption ?? '', /复兴号CR400BF型电力动车组/u);
  assert.equal(result.card.liveryId, 'CR400BF');
});

test('漫游介绍：解释玩法、指令和计分公式', async () => {
  const result = await run('journeyGuide');
  assert.equal(result.handled, true);
  assert.match(result.reply, /铁路漫游/);
  assert.match(result.reply, /完赛 \+100/);
  assert.match(result.reply, /经过停靠站 ×2/);
  assert.equal(result.card?.type, 'action');
  assert.match(result.card.title, /铁路漫游使用说明/);
  assert.ok(result.card.rows.some((row) => row.label.includes('旅行榜')));
});

test('指令解析：漫游介绍（斜杠与自然语言）', () => {
  for (const text of ['/漫游介绍', '漫游介绍', '铁路漫游', '漫游帮助']) {
    const parsed = parseIncomingCommand(text);
    assert.equal(parsed?.command, 'journeyGuide', text);
  }
});

test('行程：显示下一站与终点，卡片是时间轴', async () => {
  const { fetchImpl } = makeFetch();
  await run('journeyStart', { fetchImpl });
  const result = await run('journeyStatus', { fetchImpl });
  assert.match(result.reply, /天津南/);
  assert.match(result.reply, /济南西/);
  assert.equal(result.card?.type, 'train');
  assert.ok(result.card.rows.length >= 2);
  assert.equal(result.card.historyTitle, '本段旅程');
});

test('换乘：在下一停靠站执行，记录两段行程', async () => {
  const { fetchImpl } = makeFetch();
  await run('journeyStart', { fetchImpl });
  await run('journeyTransfer', { fetchImpl });
  const result = await run('journeyStatus', {
    fetchImpl,
    now: Date.parse('2026-12-01T03:10:00Z'),
  });
  assert.match(result.reply, /G300/);
  assert.match(result.reply, /换乘/u);
  assert.equal(result.card?.type, 'notice');
  assert.match(result.card.title, /已换乘 G300/u);
  assert.ok(result.card.stops.length >= 2);
  const journey = readState().groups[GROUP_ID];
  assert.equal(journey.legs.length, 1);
  assert.equal(journey.legs[0].trainCode, 'G200');
  assert.equal(journey.legs[0].to.name, '天津南');
  assert.equal(journey.current.trainCode, 'G300');
});

test('返航：从济南西坐回北京南，在基地城市完赛并计分', async () => {
  const { fetchImpl } = makeFetch();
  await run('journeyStart', { fetchImpl });
  // 12:15 已经在济南西终点自动下车，进入等待。
  await run('journeyStatus', { fetchImpl, now: Date.parse('2026-12-01T04:15:00Z') });
  let journey = readState().groups[GROUP_ID];
  assert.equal(journey.status, 'waiting');
  // 在等待中先查一下返航 → 不适用，改用「上车」返回基地。
  const board = await run('journeyStart', {
    fetchImpl,
    now: Date.parse('2026-12-01T04:15:00Z'),
  });
  assert.match(board.reply, /G50|G60/);
  const result = await run('journeyStatus', {
    fetchImpl,
    now: Date.parse('2026-12-01T06:30:00Z'),
  });
  assert.match(result.reply, /完赛/);
  journey = readState().groups[GROUP_ID];
  assert.equal(journey.status, 'finished');
  assert.equal(journey.finishReason, 'base');
  assert.ok(journey.score >= 100);
  const board2 = await run('journeyBoard', { fetchImpl });
  assert.match(board2.reply, /铁路漫游榜/);
});

test('等待后再上车：可从同城其它站挑更早的随机班次，并标记同城换站', async () => {
  const base = makeFetch();
  await run('journeyStart', { fetchImpl: base.fetchImpl });
  // 12:15 已在济南西终点自动下车，进入等待。
  await run('journeyStatus', {
    fetchImpl: base.fetchImpl,
    now: Date.parse('2026-12-01T04:15:00Z'),
  });
  let journey = readState().groups[GROUP_ID];
  assert.equal(journey.status, 'waiting');
  assert.equal(journey.waiting.station.name, '济南西');

  const g70Timetable = timetable('CR400BF', [
    ['济南', 'JNK', '12:40', '12:40', 0],
    ['南京南', 'NKH', '17:00', '17:00', 0],
  ]);
  const calls = [];
  const fetchImpl = async (input, options = {}) => {
    const url = String(input);
    calls.push({ url, body: options.body ?? '' });
    if (url.includes('bigScreen/queryTrainByStation')) {
      const code = /train_station_code=([^&]+)/u.exec(String(options.body ?? ''))?.[1] ?? '';
      if (code === 'JGK') return boardRows([departure('G60', '13:20', '上海虹桥', '济南西')]);
      if (code === 'JNK') return boardRows([departure('G70', '12:40', '南京南', '济南')]);
      return boardRows([]);
    }
    if (url.includes('getTrainMain')) {
      if (url.includes('G70')) return response(g70Timetable);
      return response({ success: false, msg: 'not found' });
    }
    if (url.includes('api/query?keyword=')) return response({ data: [] });
    throw new Error(`未预期：${url}`);
  };
  const board = await run('journeyStart', {
    fetchImpl,
    now: Date.parse('2026-12-01T04:15:00Z'),
  });
  assert.match(board.reply, /G70/u);
  assert.match(board.reply, /同城换站/u);
  journey = readState().groups[GROUP_ID];
  assert.equal(journey.status, 'riding');
  assert.equal(journey.current.trainCode, 'G70');
  assert.equal(journey.current.boardStation.name, '济南');
  // 确实同时查了当前站和同城候选站，而不是只查当前站。
  const queriedCodes = new Set(
    calls
      .filter((call) => call.url.includes('bigScreen/queryTrainByStation'))
      .map((call) => /train_station_code=([^&]+)/u.exec(call.body)?.[1] ?? ''),
  );
  assert.ok(queriedCodes.has('JGK'));
  assert.ok(queriedCodes.has('JNK'));
});

test('换乘保持限定同站：只查当前站，不会去同城其它站找车', async () => {
  const base = makeFetch();
  const boardCodes = [];
  const fetchImpl = async (input, options = {}) => {
    const url = String(input);
    if (url.includes('bigScreen/queryTrainByStation')) {
      boardCodes.push(/train_station_code=([^&]+)/u.exec(String(options.body ?? ''))?.[1] ?? '');
    }
    return base.fetchImpl(input, options);
  };
  await run('journeyStart', { fetchImpl });
  // 11:10 下「换乘」，动作在下一个停靠站济南西（12:10 到）执行。
  await run('journeyTransfer', {
    fetchImpl,
    now: Date.parse('2026-12-01T03:10:00Z'),
  });
  boardCodes.length = 0;
  const result = await run('journeyStatus', {
    fetchImpl,
    now: Date.parse('2026-12-01T04:15:00Z'),
  });
  assert.match(result.reply, /G50/u);
  assert.ok(boardCodes.length > 0);
  // 只允许查当前站（济南西 JGK）；同城的济南 / 济南东等站不应出现。
  assert.deepEqual([...new Set(boardCodes)], ['JGK']);
  const journey = readState().groups[GROUP_ID];
  assert.equal(journey.current.trainCode, 'G50');
  assert.equal(journey.current.boardStation.name, '济南西');
});

test('下车：进入等待，24 小时后懒结算为超时', async () => {
  const { fetchImpl } = makeFetch();
  await run('journeyStart', { fetchImpl });
  await run('journeyAlight', { fetchImpl });
  await run('journeyStatus', { fetchImpl, now: Date.parse('2026-12-01T03:10:00Z') });
  let journey = readState().groups[GROUP_ID];
  assert.equal(journey.status, 'waiting');
  const result = await run('journeyStatus', {
    fetchImpl,
    now: Date.parse('2026-12-02T03:20:00Z'),
  });
  assert.match(result.reply, /超时|结束/);
  journey = readState().groups[GROUP_ID];
  assert.equal(journey.finishReason, 'timeout');
  assert.equal(readState().leaderboard[0].reason, 'timeout');
});

test('懒结算后直接上车：先结算上段，再立刻开始新旅程', async () => {
  const { fetchImpl } = makeFetch();
  await run('journeyStart', { fetchImpl });
  await run('journeyAlight', { fetchImpl });
  // 2026-12-02 11:00 已超过「下车后 24 小时」，此时发「上车」应先结算再开新旅程。
  const restarted = await run('journeyStart', {
    fetchImpl,
    now: Date.parse('2026-12-02T03:00:00Z'),
  });
  assert.match(restarted.reply, /上段旅程已结算/u);
  assert.match(restarted.reply, /超时|结束/u);
  assert.match(restarted.reply, /已开始新旅程/u);
  assert.equal(restarted.card?.type, 'notice');
  const state = readState();
  const journey = state.groups[GROUP_ID];
  assert.equal(journey.status, 'riding');
  assert.notEqual(journey.current.trainCode, 'G200');
  assert.equal(state.leaderboard.length, 1);
  assert.equal(state.leaderboard[0].reason, 'timeout');
});

test('重复车次：从等待站重新上车时坐到本段坐过的车次会结束', async () => {
  const fetchImpl = async (input, options = {}) => {
    const url = String(input);
    if (url.includes('bigScreen/queryTrainByStation')) {
      const code = /train_station_code=([^&]+)/u.exec(String(options.body ?? ''))?.[1] ?? '';
      if (code === 'VNP') {
        return boardRows([departure('G200', '10:20', '济南西')]);
      }
      if (code === 'TIP') {
        return boardRows([departure('G200', '12:30', '济南西', '天津南')]);
      }
      return boardRows([]);
    }
    if (url.includes('getTrainMain')) return response(G200_TIMETABLE);
    if (url.includes('api/query?keyword=')) return response({ data: [] });
    throw new Error(`未预期：${url}`);
  };
  await run('journeyStart', { fetchImpl });
  await run('journeyAlight', { fetchImpl });
  const result = await run('journeyStatus', {
    fetchImpl,
    now: Date.parse('2026-12-01T03:10:00Z'),
  });
  assert.match(result.reply, /等待/);
  const board = await run('journeyStart', {
    fetchImpl,
    now: Date.parse('2026-12-01T03:10:00Z'),
  });
  assert.match(board.reply, /G200|重复/);
  const journey = readState().groups[GROUP_ID];
  assert.equal(journey.status, 'finished');
  assert.equal(journey.finishReason, 'repeat');
});

test('旅行榜：同一个群只保留历史最好成绩', async () => {
  const { fetchImpl } = makeFetch();
  const owner = { ...CONTEXT, role: 'owner' };
  await run('journeyStart', { fetchImpl });
  await run('journeyEnd', { fetchImpl, context: owner });
  await run('journeyStart', { fetchImpl });
  await run('journeyEnd', { fetchImpl, context: owner });
  const state = readState();
  assert.equal(state.leaderboard.length, 1);
  assert.equal(state.leaderboard[0].groupId, GROUP_ID);
});

test('结束旅行：普通成员无权，群主可以结束', async () => {
  const { fetchImpl } = makeFetch();
  await run('journeyStart', { fetchImpl });
  const denied = await run('journeyEnd', { fetchImpl });
  assert.match(denied.reply, /群主|管理员/);
  const ended = await run('journeyEnd', {
    fetchImpl,
    context: { ...CONTEXT, role: 'owner' },
  });
  assert.match(ended.reply, /结束/);
  const journey = readState().groups[GROUP_ID];
  assert.equal(journey.finishReason, 'manual');
});

test('后下指令覆盖前一条：换乘后再返航，按返航执行', async () => {
  const { fetchImpl } = makeFetch();
  await run('journeyStart', { fetchImpl });
  // 11:10 已在天津南之后，此时再下指令，动作会落到下一站济南西。
  const later = Date.parse('2026-12-01T03:10:00Z');
  await run('journeyStatus', { fetchImpl, now: later });
  await run('journeyTransfer', { fetchImpl, now: later });
  await run('journeyReturn', { fetchImpl, now: later });
  const result = await run('journeyStatus', {
    fetchImpl,
    now: Date.parse('2026-12-01T05:20:00Z'),
  });
  // 12:10 到济南西，返航找到 13:00 的 G50；13:20 应在返航车上。
  assert.match(result.reply, /G50/);
  const journey = readState().groups[GROUP_ID];
  assert.equal(journey.current.trainCode, 'G50');
});

test('指令解析：斜杠与自然语言都能进入铁路旅行', () => {
  const cases = [
    ['/上车', 'journeyStart'],
    ['/行程', 'journeyStatus'],
    ['/下车', 'journeyAlight'],
    ['/换乘', 'journeyTransfer'],
    ['/返航', 'journeyReturn'],
    ['/旅行榜', 'journeyBoard'],
    ['/结束旅行', 'journeyEnd'],
    ['上车', 'journeyStart'],
    ['行程', 'journeyStatus'],
    ['旅行榜', 'journeyBoard'],
    ['留在车上', 'journeyStay'],
    ['继续乘坐', 'journeyStay'],
  ];
  for (const [text, command] of cases) {
    const parsed = parseIncomingCommand(text);
    assert.equal(parsed?.command, command, text);
  }
  const withStation = parseIncomingCommand('/下车 济南西');
  assert.equal(withStation?.command, 'journeyAlight');
  assert.equal(withStation?.args, '济南西');
  const naturalStation = parseIncomingCommand('换乘 天津南');
  assert.equal(naturalStation?.command, 'journeyTransfer');
  assert.equal(naturalStation?.args, '天津南');
  const staySlash = parseIncomingCommand('/留在车上');
  assert.equal(staySlash?.command, 'journeyStay');
});

test('终到本站的到达行不能被当成上车班次', async () => {
  const fetchImpl = async (input, options = {}) => {
    const url = String(input);
    if (url.includes('bigScreen/queryTrainByStation')) {
      const code = /train_station_code=([^&]+)/u.exec(String(options.body ?? ''))?.[1] ?? '';
      if (code === 'VNP') {
        return boardRows([
          { ...departure('G999', '11:00', '北京南'), arrive_time: '11:00' },
          departure('G200', '10:20', '济南西'),
        ]);
      }
      return boardRows([]);
    }
    if (url.includes('getTrainMain')) return response(G200_TIMETABLE);
    if (url.includes('api/query?keyword=')) return response({ data: [] });
    throw new Error(`未预期：${url}`);
  };
  const result = await run('journeyStart', { fetchImpl });
  assert.match(result.reply, /G200/);
  assert.doesNotMatch(result.reply, /G999/);
});

test('上车在最近可用班次后 30 分钟内随机（返航仍取最近）', async () => {
  const fetchImpl = async (input, options = {}) => {
    const url = String(input);
    if (url.includes('bigScreen/queryTrainByStation')) {
      const code = /train_station_code=([^&]+)/u.exec(String(options.body ?? ''))?.[1] ?? '';
      if (code === 'VNP') {
        return boardRows([
          departure('G200', '10:20', '济南西'),
          departure('G210', '10:40', '济南西'),
        ]);
      }
      return boardRows([]);
    }
    if (url.includes('getTrainMain')) return response(G200_TIMETABLE);
    if (url.includes('api/query?keyword=')) return response({ data: [] });
    throw new Error(`未预期：${url}`);
  };
  const first = await run('journeyStart', { fetchImpl, random: () => 0 });
  assert.match(first.reply, /G200/);
  clearJourneyCaches();
  statePath = join(mkdtempSync(join(tmpdir(), 'journey-random-')), 'state.json');
  const later = await run('journeyStart', { fetchImpl, random: () => 0.99 });
  assert.match(later.reply, /G210/);
});

test('RailGo 挂掉时回退 12306 时刻表继续推进', async () => {
  const fetchImpl = async (input, options = {}) => {
    const url = String(input);
    if (url.includes('bigScreen/queryTrainByStation')) {
      return boardRows([
        departure('G100', '09:50', '上海虹桥'),
        departure('G200', '10:20', '济南西'),
      ]);
    }
    if (url.includes('getTrainMain')) {
      return response({ success: false, msg: 'RailGo 暂无该车次' });
    }
    if (url.includes('travelServiceQrcodeTrainInfo')) {
      return response({
        status: true,
        data: {
          trainDetail: {
            stopTime: [
              {
                stationName: '北京南',
                stationTelecode: 'VNP',
                arriveTime: '1020',
                startTime: '1020',
                dayDifference: '0',
                stopover_time: '0',
              },
              {
                stationName: '天津南',
                stationTelecode: 'TIP',
                arriveTime: '1055',
                startTime: '1057',
                dayDifference: '0',
                stopover_time: '2',
              },
              {
                stationName: '济南西',
                stationTelecode: 'JGK',
                arriveTime: '1210',
                startTime: '1210',
                dayDifference: '0',
                stopover_time: '0',
              },
            ],
          },
        },
      });
    }
    throw new Error(`未预期：${url}`);
  };
  const start = await run('journeyStart', { fetchImpl });
  assert.match(start.reply, /G200/);
  const status = await run('journeyStatus', {
    fetchImpl,
    now: Date.parse('2026-12-01T02:30:00Z'),
  });
  assert.equal(status.card?.type, 'train');
  assert.match(status.reply, /天津南/);
  assert.match(status.reply, /济南西/);
});

test('时刻源都失败时状态卡显示当前车次并提示重试，不再误报结算', async () => {
  let failTimetable = false;
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('bigScreen/queryTrainByStation')) {
      return boardRows([departure('G200', '10:20', '济南西')]);
    }
    if (url.includes('getTrainMain')) {
      return failTimetable
        ? response({ success: false, msg: 'RailGo 暂无该车次' })
        : response(G200_TIMETABLE);
    }
    throw new Error(`未预期：${url}`);
  };
  await run('journeyStart', { fetchImpl });
  clearJourneyCaches();
  failTimetable = true;
  const status = await run('journeyStatus', {
    fetchImpl,
    now: Date.parse('2026-12-01T02:30:00Z'),
  });
  assert.equal(status.card?.type, 'action');
  assert.match(status.card?.title ?? '', /当前车次 G200/);
  assert.match(status.reply, /时刻暂时取不到|正在自动重试/);
  assert.doesNotMatch(status.reply, /已结算/);
});

test('留在车上：取消待定下车，继续乘坐', async () => {
  const { fetchImpl } = makeFetch();
  await run('journeyStart', { fetchImpl });
  await run('journeyAlight', { fetchImpl });
  const stay = await run('journeyStay', { fetchImpl });
  assert.match(stay.reply, /取消/);
  let journey = readState().groups[GROUP_ID];
  assert.equal(journey.pending, null);
  const status = await run('journeyStatus', {
    fetchImpl,
    now: Date.parse('2026-12-01T03:10:00Z'),
  });
  assert.equal(status.card?.type, 'train');
  journey = readState().groups[GROUP_ID];
  assert.equal(journey.status, 'riding');
});

test('指定下车站：在选中的站执行下车，而不是下一站', async () => {
  const { fetchImpl } = makeFetch();
  await run('journeyStart', { fetchImpl });
  const set = await run('journeyAlight', { fetchImpl, args: '济南西' });
  assert.match(set.reply, /济南西/);
  let journey = readState().groups[GROUP_ID];
  assert.equal(journey.pending.targetStation.name, '济南西');
  await run('journeyStatus', { fetchImpl, now: Date.parse('2026-12-01T03:10:00Z') });
  journey = readState().groups[GROUP_ID];
  assert.equal(journey.status, 'riding');
  assert.equal(journey.legs.length, 0);
  await run('journeyStatus', { fetchImpl, now: Date.parse('2026-12-01T04:20:00Z') });
  journey = readState().groups[GROUP_ID];
  assert.equal(journey.status, 'waiting');
  assert.equal(journey.waiting.station.name, '济南西');
});

test('指定下车站：不存在的站会列出前方可选站', async () => {
  const { fetchImpl } = makeFetch();
  await run('journeyStart', { fetchImpl });
  const result = await run('journeyAlight', { fetchImpl, args: '哈尔滨西' });
  assert.match(result.reply, /不在当前车次前方/);
  assert.match(result.reply, /可选：/);
  const journey = readState().groups[GROUP_ID];
  assert.equal(journey.pending, null);
});
