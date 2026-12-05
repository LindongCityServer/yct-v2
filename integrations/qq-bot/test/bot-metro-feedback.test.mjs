import assert from 'node:assert/strict';
import test from 'node:test';
import { QQBot } from '../src/bot.mjs';
import { handleCommand } from '../src/commands.mjs';
import { clearMetroPendingChoice } from '../src/metro.mjs';

function createConfig({ segmentChars = 900, ack = false } = {}) {
  return {
    qq: { userQpm: 6, groupQpm: 20, groupAllowlist: new Set(), groupAliases: new Map() },
    reply: {
      ack,
      style: 'chat',
      chatMaxChars: 600,
      condense: false,
      appendSources: false,
      links: false,
      images: false,
      cards: false,
      followups: false,
      segmentChars,
      maxQuestionChars: 1000,
      answerTimeoutMs: 5000,
    },
    yct: { baseUrl: 'http://metro-send.test', apiKey: 'sk-test', locale: 'zh-CN' },
    link: { groupEnabled: false },
    railway: { stationMedia: false },
  };
}

function makeCandidates(count = 25) {
  return Array.from({ length: count }, (_, index) => ({
    city: { id: `city${index}`, name: `完整候选城市${index}` },
    type: 'station',
    name: index === 0 ? '人民广场' : `人民广场候选车站${index}号`,
    lines: [{ name: '1号线' }, { name: '2号线' }, { name: '市域铁路机场线' }],
    opened: true,
    match: index === 0 ? 'exact' : index % 2 ? 'prefix' : 'contains',
  }));
}

function createSetup({ candidates = makeCandidates(), config = createConfig(), commandImpl } = {}) {
  const sends = [];
  const commandTexts = [];
  const metroResults = [];
  const fetchCalls = [];
  const assistantCalls = [];
  const queueTasks = [];
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const bot = new QQBot({
    config,
    logger,
    api: {
      sendGroupMessage: async (openid, payload) =>
        sends.push({ kind: 'group', openid, ...payload }),
      sendC2CMessage: async (openid, payload) => sends.push({ kind: 'c2c', openid, ...payload }),
      sendC2CTyping: async () => {},
    },
    queue: {
      submit(_key, task) {
        queueTasks.push(task());
        return true;
      },
    },
    command: async (options) => {
      commandTexts.push(options.text);
      if (commandImpl) return commandImpl(options);
      const result = await handleCommand({
        ...options,
        fetchImpl: async (url) => {
          fetchCalls.push(String(url));
          return {
            ok: true,
            status: 200,
            json: async () => ({
              kind: 'cross-city',
              query: '人民广场',
              candidates,
              total: candidates.length,
              partial: false,
            }),
          };
        },
      });
      if (result.replyMode === 'metro-candidates') metroResults.push(result);
      return result;
    },
    assistant: async (options) => {
      assistantCalls.push(options);
      return { text: '未知段已单独回答。', references: [], followups: [], error: '' };
    },
  });
  return {
    bot,
    sends,
    commandTexts,
    metroResults,
    fetchCalls,
    assistantCalls,
    settle: async () => Promise.all(queueTasks),
    context: { kind: 'group', groupId: 'metro-send-group', userId: 'metro-send-user' },
  };
}

function event(content, kind = 'group') {
  return kind === 'group'
    ? {
        id: 'metro-send-msg',
        group_openid: 'metro-send-group',
        author: { member_openid: 'metro-send-user' },
        content,
      }
    : { id: 'metro-send-msg', author: { user_openid: 'metro-send-user' }, content };
}

function withoutWhitespace(value) {
  return value.replace(/\s/gu, '');
}

function assertAllCandidatesSent(setup, candidates, budget) {
  const result = setup.metroResults[0];
  assert.ok(result.reply.length > 900, '真实25候选列表必须超过旧800截断和默认900分段');
  assert.ok(setup.sends.length >= 2);
  assert.ok(setup.sends.length <= budget);
  const text = setup.sends.map((item) => item.content).join('\n');
  for (const [index, candidate] of candidates.entries()) {
    assert.ok(
      text.includes(`${index + 1}. ${candidate.city.name} · ${candidate.name}`),
      `实际发送包含候选${index + 1}`,
    );
  }
  assert.match(text, /请补充城市查询/u);
  assert.doesNotMatch(text, /已截断|未能完整发送|回复「\/地铁 1」/u);
  assert.deepEqual(
    setup.sends.map((item) => item.msg_seq),
    setup.sends.map((_item, index) => index + 1),
  );
  assert.ok(setup.sends.every((item) => item.content.length <= 3500));
  assert.ok(setup.sends.every((item) => item.msg_id === 'metro-send-msg'));
  return text;
}

for (const kind of ['group', 'c2c']) {
  test(`${kind}实际事件：25跨城候选>800完整分段，尾候选与补城市提示均发送`, async () => {
    const candidates = makeCandidates();
    const setup = createSetup({ candidates });
    try {
      await setup.bot.handleEvent(
        kind === 'group' ? 'GROUP_AT_MESSAGE_CREATE' : 'C2C_MESSAGE_CREATE',
        event('/地铁 人民广场', kind),
      );
      await setup.settle();
      const sent = assertAllCandidatesSent(setup, candidates, kind === 'group' ? 5 : 4);
      assert.equal(withoutWhitespace(sent), withoutWhitespace(setup.metroResults[0].reply));
      assert.equal(setup.commandTexts.length, 1);
      assert.equal(setup.fetchCalls.length, 1);
      assert.equal(setup.assistantCalls.length, 0);
    } finally {
      clearMetroPendingChoice(
        kind === 'group' ? setup.context : { kind: 'c2c', userId: 'metro-send-user' },
      );
    }
  });
}

test('批量实际事件：跨城25候选尾部完整保留，普通指令不重复执行', async () => {
  const candidates = makeCandidates();
  const setup = createSetup({ candidates });
  try {
    await setup.bot.handleEvent('GROUP_AT_MESSAGE_CREATE', event('/地铁 人民广场\n/算 1+2'));
    const sent = assertAllCandidatesSent(setup, candidates, 5);
    assert.equal(
      withoutWhitespace(sent),
      withoutWhitespace(`${setup.metroResults[0].reply}\n\n= 3`),
    );
    assert.deepEqual(setup.commandTexts, ['/地铁 人民广场', '/算 1+2']);
    assert.equal(setup.fetchCalls.length, 1);
    assert.equal(setup.assistantCalls.length, 0);
  } finally {
    clearMetroPendingChoice(setup.context);
  }
});

test('批量含unknown：小分段配置自动扩容保全候选，预留兜底序号且不重跑', async () => {
  const candidates = makeCandidates();
  const setup = createSetup({ candidates, config: createConfig({ segmentChars: 100, ack: true }) });
  try {
    await setup.bot.handleEvent(
      'GROUP_AT_MESSAGE_CREATE',
      event('/地铁 人民广场\n/算 1+2\n/未知 解释这个候选'),
    );
    await setup.settle();
    const sent = assertAllCandidatesSent(setup, candidates, 5);
    assert.match(sent, /= 3/u);
    assert.match(sent, /未知段已单独回答/u);
    assert.deepEqual(setup.commandTexts, ['/地铁 人民广场', '/算 1+2']);
    assert.equal(setup.fetchCalls.length, 1);
    assert.equal(setup.assistantCalls.length, 1);
    assert.equal(setup.assistantCalls[0].messages.at(-1).content, '/未知 解释这个候选');
    const fallback = setup.sends.find((item) => item.content.includes('未知段已单独回答'));
    assert.ok(fallback.msg_seq > 1 && fallback.msg_seq <= 5);
  } finally {
    clearMetroPendingChoice(setup.context);
  }
});

test('跨城大列表自适应更大分段仍全部保留，私聊不超过4条', async () => {
  const candidates = makeCandidates(150);
  const setup = createSetup({ candidates, config: createConfig({ segmentChars: 100 }) });
  try {
    await setup.bot.handleEvent('C2C_MESSAGE_CREATE', event('/地铁 人民广场', 'c2c'));
    const sent = assertAllCandidatesSent(setup, candidates, 4);
    assert.equal(withoutWhitespace(sent), withoutWhitespace(setup.metroResults[0].reply));
    assert.ok(setup.sends.some((item) => item.content.length > 1500));
  } finally {
    clearMetroPendingChoice({ kind: 'c2c', userId: 'metro-send-user' });
  }
});

test('确实超过QQ单次容量：限制seq并诚实说明未完整发送，unknown仍得到兜底', async () => {
  const setup = createSetup({
    candidates: makeCandidates(500),
    config: createConfig({ segmentChars: 100, ack: true }),
  });
  try {
    await setup.bot.handleEvent('GROUP_AT_MESSAGE_CREATE', event('/地铁 人民广场\n/未知 解释'));
    await setup.settle();
    assert.equal(setup.sends.length, 5);
    assert.deepEqual(
      setup.sends.map((item) => item.msg_seq),
      [1, 2, 3, 4, 5],
    );
    assert.ok(setup.sends.every((item) => item.content.length <= 3500));
    assert.match(setup.sends[3].content, /候选列表超过QQ单次回复容量，未能完整发送；请补充城市/u);
    assert.match(setup.sends[4].content, /未知段已单独回答/u);
    assert.equal(setup.fetchCalls.length, 1);
    assert.equal(setup.commandTexts.length, 1);
    assert.equal(setup.assistantCalls.length, 1);
  } finally {
    clearMetroPendingChoice(setup.context);
  }
});

test('非候选普通本地指令保留旧800摘要裁剪，不全局扩大回复', async () => {
  const setup = createSetup({
    commandImpl: async () => ({ handled: true, reply: '常'.repeat(1000) }),
  });
  await setup.bot.handleEvent('GROUP_AT_MESSAGE_CREATE', event('/算 1+2'));
  assert.equal(setup.sends.length, 1);
  assert.equal(setup.sends[0].content.length, 800);
  assert.ok(setup.sends[0].content.endsWith('…'));
});
