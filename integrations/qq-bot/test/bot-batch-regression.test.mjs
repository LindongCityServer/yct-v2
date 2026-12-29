import assert from 'node:assert/strict';
import test from 'node:test';
import { QQBot } from '../src/bot.mjs';
import { handleCommand } from '../src/commands.mjs';
import { GroupModuleStore } from '../src/group-modules.mjs';
import { clearMetroPendingChoice, handleMetroCommand } from '../src/metro.mjs';

function setup({ cards = false, segmentChars = 900, ack = false, command, assistant } = {}) {
  const sends = [];
  const commandCalls = [];
  const assistantCalls = [];
  const pending = [];
  const renderedCards = [];
  const moduleStore = new GroupModuleStore({});
  const capture = (kind, payload) => sends.push({ kind, ...payload });
  const config = {
    qq: { userQpm: 20, groupQpm: 30, groupAllowlist: new Set(), groupAliases: new Map() },
    reply: {
      ack,
      cards,
      segmentChars,
      style: 'chat',
      chatMaxChars: 600,
      condense: false,
      links: false,
      images: false,
      bilibili: false,
      appendSources: false,
      followups: false,
      imageHosts: new Set(),
      maxQuestionChars: 1000,
      answerTimeoutMs: 5000,
    },
    yct: { baseUrl: '', publicBaseUrl: '', locale: 'zh-CN' },
    link: { groupEnabled: false },
  };
  const bot = new QQBot({
    config,
    moduleStore,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    api: {
      sendGroupMessage: async (_openid, payload) => capture('text', payload),
      sendC2CMessage: async (_openid, payload) => capture('text', payload),
      sendC2CTyping: async (_openid, payload) => capture('typing', payload),
      uploadGroupImageData: async () => 'group-image',
      uploadC2CImageData: async () => 'c2c-image',
      sendGroupImage: async (_openid, payload) => capture('image', payload),
      sendC2CImage: async (_openid, payload) => capture('image', payload),
    },
    queue: {
      submit(_key, task) {
        pending.push(task());
        return true;
      },
    },
    command: async (options) => {
      commandCalls.push(options.text);
      if (command) return command(options);
      return handleCommand({
        ...options,
        fetchImpl: async () => {
          throw new Error('Unexpected network request');
        },
      });
    },
    cardRenderer: async (card) => {
      renderedCards.push(card);
      return Buffer.from('test-card');
    },
    assistant: async (options) => {
      assistantCalls.push(options);
      return assistant
        ? assistant(options)
        : { text: '问答结果。', references: [], followups: [], error: '' };
    },
  });
  const conversationKey = (kind) =>
    kind === 'group' ? 'group:batch-group:batch-user' : 'c2c:batch-user';
  const run = async (kind, content, role = 'member') => {
    const data =
      kind === 'group'
        ? {
            group_openid: 'batch-group',
            author: { member_openid: 'batch-user', member_role: role },
          }
        : { author: { user_openid: 'batch-user' } };
    await bot.handleEvent(kind === 'group' ? 'GROUP_AT_MESSAGE_CREATE' : 'C2C_MESSAGE_CREATE', {
      ...data,
      id: 'batch-message',
      content,
    });
    await Promise.all(pending);
  };
  return {
    bot,
    sends,
    commandCalls,
    assistantCalls,
    renderedCards,
    moduleStore,
    conversationKey,
    run,
  };
}

for (const kind of ['group', 'c2c']) {
  test(`${kind}：斜杠和纯自然多指令均按顺序执行并合并`, async () => {
    for (const content of ['/算 1+2\n/算 3+4', '计算 1+2；计算 3+4', '/算 1+2;计算 3+4']) {
      const state = setup();
      await state.run(kind, content);
      assert.equal(state.commandCalls.length, 2, content);
      assert.equal(state.assistantCalls.length, 0, content);
      assert.deepEqual(
        state.sends.map((item) => item.content),
        ['= 3\n\n= 7'],
        content,
      );
      assert.equal(state.sends[0].msg_seq, 1);
    }
  });

  test(`${kind}：首尾及中间的纯文字与重复指令按原位置出现在同一张图`, async () => {
    const state = setup({ cards: true });
    await state.run(kind, '/新对话；/算 1+2；/关于；/算 1+2；/新对话');
    assert.deepEqual(state.commandCalls, ['/算 1+2', '/关于', '/算 1+2']);
    assert.equal(state.renderedCards.length, 1);
    const [batch] = state.renderedCards;
    assert.equal(batch.type, 'batch');
    assert.deepEqual(
      batch.items.map((item) => item.card?.result ?? item.label),
      ['新对话', '3', '关于', '3', '新对话'],
    );
    assert.match(batch.items[2].reply, /雨城通/);
    assert.equal(state.sends.filter((item) => item.kind === 'image').length, 1);
    assert.equal(
      state.sends.find((item) => item.kind === 'text').content,
      batch.items.map((item) => item.reply).join('\n\n'),
    );
  });

  test(`${kind}：全是文字时不额外发图`, async () => {
    const state = setup({ cards: true });
    await state.run(kind, '/新对话；/关于');
    assert.deepEqual(state.renderedCards, []);
    assert.equal(state.sends.length, 1);
    assert.match(state.sends[0].content, /上下文已清空[\s\S]*雨城通/);
  });

  test(`${kind}：批量新对话清空当前会话，未知段不携带旧上下文`, async () => {
    for (const reset of ['/新对话', '/new', '新对话']) {
      const state = setup();
      state.bot.store.append(state.conversationKey(kind), 'user', '旧对话内容');
      state.bot.store.append('other-conversation', 'user', '其他人的对话');
      await state.run(kind, `${reset}\n/算 1+2\n普通问题`);
      assert.deepEqual(state.commandCalls, ['/算 1+2']);
      assert.equal(state.assistantCalls.length, 1);
      assert.deepEqual(state.assistantCalls[0].messages, [{ role: 'user', content: '普通问题' }]);
      assert.match(state.sends[0].content, /上下文已清空[\s\S]*= 3/);
      assert.equal(state.sends[1].content, '问答结果。');
      assert.deepEqual(
        state.sends.map((item) => item.msg_seq),
        [1, 2],
      );
      assert.equal(state.bot.store.get('other-conversation')[0].content, '其他人的对话');
    }
  });

  test(`${kind}：无斜杠批量的新对话同样生效`, async () => {
    const state = setup();
    state.bot.store.append(state.conversationKey(kind), 'user', '旧对话内容');
    await state.run(kind, '新对话\n计算 1+2');
    assert.deepEqual(state.bot.store.get(state.conversationKey(kind)), []);
    assert.deepEqual(state.commandCalls, ['计算 1+2']);
    assert.equal(state.assistantCalls.length, 0);
    assert.match(state.sends[0].content, /上下文已清空[\s\S]*= 3/);
  });

  test(`${kind}：自然指令与普通聊天混合且无斜杠时，保留整条问答`, async () => {
    const state = setup();
    await state.run(kind, '电码是什么\n这是什么意思');
    assert.equal(state.assistantCalls.length, 1);
    assert.equal(state.assistantCalls[0].messages.at(-1).content, '电码是什么 这是什么意思');
    assert.deepEqual(state.commandCalls, ['电码是什么 这是什么意思']);
  });

  test(`${kind}：超过五段时所有指令均不执行`, async () => {
    const state = setup();
    state.bot.store.append(state.conversationKey(kind), 'user', '旧对话内容');
    await state.run(kind, '/新对话；/算 1+2；/算 1+2；/算 1+2；/算 1+2；/算 1+2');
    assert.equal(state.commandCalls.length, 0);
    assert.equal(state.assistantCalls.length, 0);
    assert.equal(state.bot.store.get(state.conversationKey(kind))[0].content, '旧对话内容');
    assert.match(state.sends[0].content, /最多处理 5 条/);
  });
}

test('私聊批量的卡片接续文字序号，未知段继续问答且不重复执行', async () => {
  const state = setup({ cards: true });
  await state.run('c2c', '/算 1+2；/算 3+4；/未知 问题');
  assert.deepEqual(state.commandCalls, ['/算 1+2', '/算 3+4']);
  assert.equal(state.renderedCards.length, 1);
  assert.deepEqual(
    state.renderedCards[0].items.map((item) => item.card.result),
    ['3', '7'],
  );
  assert.deepEqual(
    state.sends.map((item) => item.kind),
    ['text', 'image', 'text'],
  );
  assert.deepEqual(
    state.sends.map((item) => item.msg_seq ?? item.msgSeq),
    [1, 2, 3],
  );
  assert.equal(state.sends[1].msgId, 'batch-message');
  assert.equal(state.assistantCalls[0].messages.at(-1).content, '/未知 问题');
});

test('私聊长批量保留问答回复预算，总数不超过四次', async () => {
  const state = setup({
    cards: true,
    ack: true,
    segmentChars: 100,
    command: async () => ({ handled: true, reply: '长'.repeat(800), card: { type: 'result' } }),
  });
  await state.run('c2c', '/算 1+2；/算 3+4；/未知 问题');
  assert.equal(state.commandCalls.length, 2);
  assert.equal(state.assistantCalls.length, 1);
  assert.equal(state.sends.length, 4);
  assert.deepEqual(
    state.sends.map((item) => item.msg_seq),
    [1, 2, 3, 4],
  );
  assert.match(state.sends[2].content, /已截断/);
  assert.equal(state.sends[3].content, '问答结果。');
  assert.equal(state.renderedCards.length, 0);
});

test('群聊批量将模块操作、禁用提示和后续正常卡片依次放入长图', async () => {
  const state = setup({ cards: true });
  await state.run('group', '/算 1+2；/模块 关 计算；/算 3+4；/骰子', 'admin');
  assert.deepEqual(state.commandCalls, ['/算 1+2', '/骰子']);
  const [first, toggle, disabled, last] = state.renderedCards[0].items;
  assert.equal(first.card.result, '3');
  assert.match(toggle.reply, /已关闭/);
  assert.match(disabled.reply, /未开启/);
  assert.equal(last.card.type, 'dice');
});

test('群聊批量重新读取模块策略，新对话常开且不绕过管理员权限', async () => {
  const state = setup();
  await state.run('group', '/模块 关 计算\n/新对话\n/算 1+2', 'admin');
  assert.equal(state.moduleStore.resolve('batch-group').commands.calc, false);
  assert.equal(state.commandCalls.length, 0);
  assert.match(state.sends[0].content, /已关闭[\s\S]*上下文已清空[\s\S]*未开启/);

  const member = setup();
  await member.run('group', '/模块 关 计算\n/算 1+2', 'member');
  assert.deepEqual(member.commandCalls, ['/算 1+2']);
  assert.match(member.sends[0].content, /群主|管理员/);
  assert.match(member.sends[0].content, /= 3/);
});

for (const kind of ['group', 'c2c']) {
  for (const batch of [false, true]) {
    test(`${kind}：${batch ? '批量内' : '独立消息'}数字100选择跨城候选，不当作新问题重查`, async () => {
      const context =
        kind === 'group'
          ? { kind, groupId: 'batch-group', userId: 'batch-user' }
          : { kind, userId: 'batch-user' };
      clearMetroPendingChoice(context);
      const requests = [];
      const config = { yct: { baseUrl: 'https://offline.invalid' } };
      const fetchImpl = async (url) => {
        const params = Object.fromEntries(new URL(url).searchParams);
        requests.push(params);
        const body = params.city
          ? {
              ok: true,
              kind: 'station',
              city: { id: params.city, name: '城市99' },
              station: { id: 'S99', name: '广场', lines: [], exits: [] },
            }
          : {
              ok: true,
              kind: 'cross-city',
              query: '广场',
              total: 100,
              candidates: Array.from({ length: 100 }, (_, i) => ({
                city: { id: `c${i}`, name: `城市${i}` },
                type: 'station',
                id: `S${i}`,
                name: '广场',
                match: 'exact',
                lines: [],
              })),
            };
        return { ok: true, status: 200, json: async () => body };
      };
      const state = setup({
        command: (options) => handleCommand({ ...options, config, fetchImpl }),
      });
      try {
        if (!batch)
          await handleMetroCommand({
            command: 'metrostation',
            args: '广场',
            context,
            config,
            fetchImpl,
          });
        await state.run(kind, batch ? '/地铁站 广场;100' : '100');
        assert.deepEqual(requests.at(-1), { city: 'c99', station: 'S99' });
        assert.equal(
          requests.some((params) => params.q === '100'),
          false,
        );
        assert.equal(state.assistantCalls.length, 0);
        assert.match(
          state.sends.map((send) => send.content ?? '').join('\n'),
          /已选择 城市99 · 广场/u,
        );
      } finally {
        clearMetroPendingChoice(context);
      }
    });
  }
}
