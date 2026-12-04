import assert from 'node:assert/strict';
import test from 'node:test';
import { handleCommand, parseIncomingCommand } from '../src/commands.mjs';
import { handleMetroCommand } from '../src/metro.mjs';
import { GroupModuleStore } from '../src/group-modules.mjs';
import { resolveTarget } from '../src/modules.mjs';
import { QQBot } from '../src/bot.mjs';
import { handleModuleCommand } from '../src/module-command.mjs';

const config = {
  yct: { baseUrl: 'http://metro.test' },
  railway: { stationMedia: false },
  metro: { media: false },
};
const response = (body) => ({ ok: true, status: 200, json: async () => body });
function fixture({ cities, lines, line, detail, failStage } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    calls.push(u);
    const stage = u.searchParams.has('station')
      ? 'station'
      : u.searchParams.has('line')
        ? 'line'
        : u.searchParams.has('city')
          ? 'city'
          : 'cities';
    if (stage === failStage) throw new Error('network down');
    if (stage === 'cities')
      return response({
        ok: true,
        kind: 'cities',
        cities: cities ?? [{ id: 'test', name: '测试市', available: true }],
      });
    if (stage === 'city')
      return response({
        ok: true,
        kind: 'city',
        lines: lines ?? [{ id: 'L1', name: '1号线', opened: true }],
      });
    if (stage === 'line')
      return response({
        ok: true,
        kind: 'line',
        line: line ?? { stations: [{ id: 'S1', name: '测试站', opened: true }] },
      });
    return response(
      detail ?? {
        ok: true,
        kind: 'station',
        city: { id: 'test', name: '测试市' },
        station: { id: 'S1', name: '测试站', opened: true, lines: [] },
      },
    );
  };
  return {
    calls,
    run: () => handleMetroCommand({ command: 'randometrostation', config, fetchImpl }),
  };
}

test('random metro aliases route consistently, without stealing material metro', async () => {
  for (const text of [
    '/随机地铁站',
    '/地铁随机站',
    '/抽地铁站',
    '/randometrostation',
    '随机地铁站',
    '抽一个地铁站',
    '<@123> ／随机地铁站',
  ]) {
    assert.equal(parseIncomingCommand(text)?.command, 'randometrostation', text);
    const result = await handleCommand({
      text,
      metro: async ({ command }) => ({ handled: true, reply: command }),
    });
    assert.equal(result.reply, 'randometrostation');
  }
  assert.equal(parseIncomingCommand('/地铁 随机').command, 'metro');
});

test('random metro obeys its module and individual switches', () => {
  const store = new GroupModuleStore({});
  assert.equal(resolveTarget('随机地铁站')?.commandId, 'randometrostation');
  store.setModule('g', 'metroQuery', false, { role: 'admin' });
  assert.equal(store.isCommandEnabled(store.resolve('g'), 'randometrostation'), false);
  store.setModule('g', 'metroQuery', true, { role: 'admin' });
  store.setCommand('g', 'randometrostation', false, { role: 'admin' });
  assert.equal(store.isCommandEnabled(store.resolve('g'), 'randometrostation'), false);
  assert.equal(store.isCommandEnabled(store.resolve('g'), 'metrostation'), true);
});

test('random metro returns a station card and skips unavailable cities', async () => {
  const f = fixture({
    cities: [
      { id: 'offline', status: 'offline' },
      { id: 'disabled', available: false },
      { id: 'test', name: '测试市' },
    ],
  });
  const result = await f.run();
  assert.match(result.reply, /^随机地铁站：测试市 · 测试站/);
  assert.equal(result.card.type, 'metro-station');
  assert.ok(
    f.calls
      .filter((u) => u.searchParams.has('city'))
      .every((u) => u.searchParams.get('city') === 'test'),
  );
});

test('random metro includes open branch-only stations even when main way is closed', async () => {
  const f = fixture({
    line: {
      ways: [
        { key: 'main', stations: [{ name: '关闭站', opened: false }] },
        { key: 'branch', stations: [{ id: 'S1', name: '测试站', opened: true }] },
      ],
    },
  });
  assert.equal((await f.run()).card?.type, 'metro-station');
});

test('random metro never reports ambiguous or unopened detail as a successful draw', async () => {
  for (const detail of [
    { ok: true, kind: 'search', candidates: [] },
    { ok: true, kind: 'station', station: { name: '测试站', opened: false } },
  ]) {
    const f = fixture({ detail });
    const result = await f.run();
    assert.doesNotMatch(result.reply, /^随机地铁站：/);
    assert.equal(result.card, undefined);
  }
});

test('random metro bounded failures: empty cities, empty lines, transport errors, no base URL', async () => {
  const empty = fixture({ cities: [] });
  assert.match((await empty.run()).reply, /拿不到可用城市/);
  assert.equal(empty.calls.length, 1);
  for (const options of [
    { lines: [] },
    { failStage: 'city' },
    { failStage: 'line' },
    { failStage: 'station' },
  ]) {
    const f = fixture(options);
    assert.match((await f.run()).reply, /暂时没抽到/);
    assert.ok(f.calls.length <= 19);
  }
  assert.match((await handleMetroCommand({ command: 'randometrostation' })).reply, /没有配置/);
});

test('random metro excludes bus/BRT/rubber tyre lines but retains trams', async () => {
  for (const line of [
    { id: 'YC-SRT1', name: 'SRT 1号线' },
    { id: 'BRT1', name: '1号线' },
    { name: '智轨1号线' },
    { name: '1号线', mode: 'bus' },
  ]) {
    const f = fixture({ lines: [line] });
    assert.match((await f.run()).reply, /暂时没抽到/);
    assert.equal(
      f.calls.some((u) => u.searchParams.has('line')),
      false,
    );
  }
  const tram = fixture({ lines: [{ id: 'HNT5', name: '有轨5号线', operator: '公交集团' }] });
  assert.equal((await tram.run()).card?.type, 'metro-station');
});

test('random metro module edit rejects ordinary members and accepts admins', () => {
  const store = new GroupModuleStore({});
  const context = { kind: 'group', groupId: 'g', userId: 'u', role: 'member' };
  const limiter = {
    user: { take: () => ({ allowed: true }) },
    group: { take: () => ({ allowed: true }) },
  };
  handleModuleCommand({ args: '关 随机地铁站', context, store, config: {}, limiter });
  assert.equal(store.isCommandEnabled(store.resolve('g'), 'randometrostation'), true);
  handleModuleCommand({
    args: '关 随机地铁站',
    context: { ...context, role: 'admin' },
    store,
    config: {},
    limiter,
  });
  assert.equal(store.isCommandEnabled(store.resolve('g'), 'randometrostation'), false);
});

test('QQ group ingress blocks random metro before command execution', async () => {
  const moduleStore = new GroupModuleStore({});
  moduleStore.setModule('g', 'metroQuery', false);
  const sends = [];
  let executed = 0;
  const bot = new QQBot({
    config: {
      qq: { userQpm: 100, groupQpm: 100, groupAllowlist: new Set() },
      reply: { ack: false, maxQuestionChars: 1000, segmentChars: 1000 },
      yct: {},
      events: {},
    },
    api: { sendGroupMessage: async (_id, payload) => sends.push(payload) },
    moduleStore,
    command: async () => {
      executed++;
      return { handled: true, reply: 'should not execute' };
    },
    logger: { info() {}, warn() {}, debug() {}, error() {} },
  });
  await bot.handleEvent('GROUP_AT_MESSAGE_CREATE', {
    id: 'random-disabled',
    group_openid: 'g',
    author: { member_openid: 'u', member_role: 'member' },
    content: '/随机地铁站',
  });
  assert.equal(executed, 0);
  assert.match(sends.at(-1)?.content ?? '', /未开启/);
});

test('command dispatch catches asynchronous metro failure', async () => {
  const result = await handleCommand({
    text: '/随机地铁站',
    metro: async () => {
      throw new Error('unavailable');
    },
  });
  assert.match(result.reply, /执行失败：unavailable/);
});
