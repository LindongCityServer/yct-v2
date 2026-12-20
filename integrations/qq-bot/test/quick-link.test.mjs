import assert from 'node:assert/strict';
import test from 'node:test';
import { QQBot } from '../src/bot.mjs';
import { QqLinkClient } from '../src/ldpass-link.mjs';
import { loadConfig } from '../src/config.mjs';
import { QuickLinkStore, quickLinkCommand, quickLinkIdentity } from '../src/quick-link.mjs';

const c2cType = 'C2C_MESSAGE_CREATE';
const groupType = 'GROUP_AT_MESSAGE_CREATE';
const privateValues = [
  'private-union-identity',
  'private-member-identity',
  'private-group-identity',
  'private-token-value',
  'private-secret-value',
  'private-username',
  'private@example.com',
];
let sequence = 0;
function event(content = '/快速绑定', { group = false, author = {}, ...overrides } = {}) {
  return {
    id: `quick-message-${++sequence}`,
    content,
    ...(group ? { group_openid: privateValues[2] } : {}),
    author: {
      [group ? 'member_openid' : 'user_openid']: privateValues[1],
      union_openid: privateValues[0],
      member_role: 'member',
      username: privateValues[5],
      ...author,
    },
    ...overrides,
  };
}
function setup({
  quickEnabled = true,
  connectAppId = 'connect-app',
  response,
  now,
  groupEnabled = true,
  trace = true,
} = {}) {
  const requests = [],
    sends = [],
    logs = [];
  const logger = Object.fromEntries(
    ['debug', 'info', 'warn', 'error'].map((level) => [
      level,
      (...args) => logs.push(args.map(String).join(' ')),
    ]),
  );
  const bot = new QQBot({
    config: {
      qq: { appId: 'robot-app', groupAllowlist: new Set(), userQpm: 100, groupQpm: 100, trace },
      link: {
        baseUrl: 'https://ldpass.example.test',
        secret: privateValues[4],
        quickEnabled,
        connectAppId,
        groupEnabled,
      },
      yct: { baseUrl: '' },
      reply: {
        playerEvents: false,
        ack: false,
        cards: false,
        images: false,
        segmentChars: 900,
        maxQuestionChars: 1000,
      },
    },
    logger,
    community: { recordMessage() {} },
    api: {
      async sendC2CMessage(openid, payload) {
        sends.push({ openid, ...payload });
      },
      async sendGroupMessage(openid, payload) {
        sends.push({ openid, ...payload });
      },
    },
    assistant: async () => {
      throw new Error('quick commands must not invoke assistant');
    },
  });
  if (now) bot.quickLink.store = new QuickLinkStore({ now });
  bot.linkClient.fetchImpl = async (url, options) => {
    const request = { url, options, body: JSON.parse(options.body || '{}') };
    requests.push(request);
    if (response) {
      const custom = await response(request);
      if (custom) return custom;
    }
    if (url.endsWith('/token'))
      return reply({
        ok: true,
        url: 'https://ldpass.example.test/link?token=legacy-web-token',
        expiresAt: '2099-01-01',
      });
    if (url.endsWith('/confirm-group'))
      return reply({ ok: true, link: { username: 'legacy-user' } });
    return reply({
      ok: true,
      matched: true,
      token: privateValues[3],
      expiresAt: '2099-01-01',
      username: privateValues[5],
      email: privateValues[6],
    });
  };
  return { bot, requests, sends, logs };
}
function reply(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}
async function prepareAndConfirm(s, options = {}) {
  const type = options.group ? groupType : c2cType;
  await s.bot.handleEvent(type, event('/快速绑定', options));
  await s.bot.handleEvent(type, event('/确认快速绑定', options));
}
function noPrivateText(text) {
  for (const value of privateValues) assert.ok(!text.includes(value), `must not expose ${value}`);
}

test('快速绑定开关默认关闭且只接受精确小写 true，互联 AppID 独立读取', () => {
  for (const value of [undefined, 'false', 'TRUE', '1', 'yes', 'on', 'true']) {
    const env = {
      QQ_BOT_APP_ID: 'robot',
      QQ_BOT_APP_SECRET: 'fake',
      YCT_ASSISTANT_KEY: 'fake',
      QQ_BOT_CONNECT_APP_ID: 'connect',
    };
    if (value !== undefined) env.QQ_BOT_QUICK_LINK_ENABLED = value;
    const { config } = loadConfig({ env, envPath: '' });
    assert.equal(config.link.quickEnabled, value === 'true');
    assert.equal(config.link.connectAppId, 'connect');
  }
});

test('关闭时两个新指令均不请求绑定接口，旧 /绑定 在开关两种状态下保持原样', async () => {
  for (const enabled of [false, true]) {
    const s = setup({ quickEnabled: enabled });
    if (!enabled) {
      await s.bot.handleEvent(c2cType, event('/快速绑定'));
      await s.bot.handleEvent(c2cType, event('/确认快速绑定'));
      assert.equal(s.requests.length, 0);
      assert.ok(s.sends.every((send) => send.content.includes('没有')));
    }
    await s.bot.handleEvent(c2cType, event('/绑定'));
    assert.equal(s.requests.length, 1);
    assert.ok(s.requests[0].url.endsWith('/token'));
    assert.match(s.sends.at(-1).content, /legacy-web-token/);
  }
});

test('只有完整精确斜杠指令可触发快速绑定，不信任参数、自然语言或批量内容', async () => {
  for (const text of [
    '快速绑定',
    '/快速绑定 token=evil',
    '/确认快速绑定 evil',
    '/快速绑定\n/确认快速绑定',
    '/快速绑定;/确认快速绑定',
    '//快速绑定',
    '/快速\u200b绑定',
  ]) {
    assert.equal(quickLinkCommand(c2cType, event(text)), '');
    assert.equal(quickLinkCommand(groupType, event(text)), '');
  }
  assert.equal(quickLinkCommand(groupType, event('<@!123> /快速绑定')), 'prepare');
  assert.equal(quickLinkCommand('GROUP_MESSAGE_CREATE', event()), '');
  assert.equal(quickLinkCommand(c2cType, event('<@123> /快速绑定')), '');
  const s = setup();
  await s.bot.handleEvent(groupType, event('/快速绑定\n/确认快速绑定', { group: true }));
  await s.bot.handleEvent('GROUP_MESSAGE_CREATE', event('/快速绑定', { group: true }));
  assert.equal(s.requests.length, 0);
});

test('严格使用官方 author 字段，不采用 id 或顶层 union_openid', () => {
  const data = {
    author: { id: 'fake', union_openid: '' },
    union_openid: 'fake',
    group_openid: 'group',
  };
  assert.equal(quickLinkIdentity(c2cType, data, 'app').openId, '');
  assert.equal(quickLinkIdentity(groupType, data, 'app').openId, '');
  assert.equal(quickLinkIdentity(c2cType, data, 'app').unionOpenId, '');
});

test('缺 union、互联 AppID 未配置或误用机器人 AppID 时回退网页绑定', async () => {
  for (const options of [
    { author: { union_openid: undefined } },
    { connectAppId: '' },
    { connectAppId: 'robot-app' },
  ]) {
    const s = setup(options);
    await s.bot.handleEvent(c2cType, event('/快速绑定', options));
    assert.equal(s.requests.length, 1);
    assert.ok(s.requests[0].url.endsWith('/token'));
    assert.equal(s.bot.quickLink.store.entries.size, 0);
  }
});

test('未匹配或缺少严格 ok true 时回退旧 /绑定', async () => {
  for (const payload of [
    { ok: true, matched: false },
    { matched: true },
    { ok: 'true', matched: true },
    { ok: true, matched: 'true' },
  ]) {
    const s = setup({
      response: (req) => (req.url.endsWith('/quick/prepare') ? reply(payload) : null),
    });
    await s.bot.handleEvent(c2cType, event());
    assert.equal(s.requests.length, 2);
    assert.ok(s.requests[1].url.endsWith('/token'));
    assert.equal(s.bot.quickLink.store.entries.size, 0);
  }
});

test('单聊 prepare 和 confirm 使用独立 AppID、事件身份与 Bearer，成功清理账号上下文缓存', async () => {
  const s = setup();
  s.bot.accountContextCache.set('previous', { context: undefined });
  await prepareAndConfirm(s);
  const body = {
    connectAppId: 'connect-app',
    unionOpenId: privateValues[0],
    openId: privateValues[1],
    scope: 'c2c',
  };
  assert.deepEqual(s.requests[0].body, body);
  assert.equal(s.requests[0].options.method, 'POST');
  assert.equal(s.requests[0].options.headers.Authorization, `Bearer ${privateValues[4]}`);
  assert.equal(s.requests[0].url, 'https://ldpass.example.test/api/internal/qq-link/quick/prepare');
  assert.deepEqual(s.requests[1].body, { ...body, token: privateValues[3] });
  assert.equal(s.requests[1].url, 'https://ldpass.example.test/api/internal/qq-link/quick/confirm');
  assert.equal(
    s.sends[0].content,
    '已检测到这个 QQ 已关联临东通账号。\n如需绑定当前 QQ 机器人，请回复：\n/确认快速绑定',
  );
  assert.equal(s.sends[1].content, 'QQ 机器人绑定成功。现在可以直接使用机器人指令了。');
  assert.equal(s.bot.accountContextCache.size, 0);
  assert.equal(s.bot.quickLink.store.entries.size, 0);
  noPrivateText(s.sends.map((send) => send.content).join('\n'));
  noPrivateText(s.logs.join('\n'));
});

test('群@ prepare 和 confirm 仅绑定本群 member_openid，回复不含账号资料', async () => {
  const s = setup();
  await prepareAndConfirm(s, { group: true, author: { user_openid: 'untrusted-c2c-id' } });
  assert.deepEqual(s.requests[0].body, {
    connectAppId: 'connect-app',
    unionOpenId: privateValues[0],
    openId: privateValues[1],
    scope: 'group',
    groupOpenId: privateValues[2],
  });
  assert.equal(
    s.sends[0].content,
    '已检测到这个 QQ 已关联临东通账号。\n如需将当前群身份绑定到临东通，请在本群再次 @我发送：\n/确认快速绑定',
  );
  assert.equal(s.sends[1].content, '当前 QQ 已成功绑定到临东通。\n本群身份也已完成绑定。');
  noPrivateText(s.sends.map((send) => send.content).join('\n'));
  noPrivateText(s.logs.join('\n'));
});

test('跨用户、群、成员、scope 不能消费其他身份的待确认', async () => {
  const cases = [
    { type: c2cType, initial: {}, confirm: { author: { user_openid: 'other-user' } } },
    {
      type: groupType,
      initial: { group: true },
      confirm: { group: true, group_openid: 'other-group' },
    },
    {
      type: groupType,
      initial: { group: true },
      confirm: { group: true, author: { member_openid: 'other-member' } },
    },
  ];
  for (const item of cases) {
    const s = setup();
    await s.bot.handleEvent(item.type, event('/快速绑定', item.initial));
    await s.bot.handleEvent(item.type, event('/确认快速绑定', item.confirm));
    assert.equal(s.requests.length, 1);
    assert.match(s.sends.at(-1).content, /重新发送/);
    await s.bot.handleEvent(item.type, event('/确认快速绑定', item.initial));
    assert.equal(s.requests.length, 2);
  }
  const s = setup();
  await s.bot.handleEvent(c2cType, event());
  await s.bot.handleEvent(groupType, event('/确认快速绑定', { group: true }));
  assert.equal(s.requests.length, 1);
});

test('确认时 union 或 AppID 变化会删除原 token，缺 union 删除后回退网页', async () => {
  for (const change of ['union', 'missing', 'app']) {
    const s = setup();
    await s.bot.handleEvent(c2cType, event());
    if (change === 'app') s.bot.config.link.connectAppId = 'another-connect';
    await s.bot.handleEvent(
      c2cType,
      event('/确认快速绑定', {
        author: {
          union_openid:
            change === 'missing' ? undefined : change === 'union' ? 'changed' : privateValues[0],
        },
      }),
    );
    assert.equal(s.bot.quickLink.store.entries.size, 0);
    assert.ok(s.requests.every((req) => !req.url.endsWith('/quick/confirm')));
    if (change === 'missing') assert.ok(s.requests.at(-1).url.endsWith('/token'));
    await s.bot.handleEvent(c2cType, event('/确认快速绑定'));
    assert.match(s.sends.at(-1).content, /重新发送/);
  }
});

test('待确认有效期取服务端和五分钟更早者，过期与重启均拒绝确认', async () => {
  let now = Date.now();
  const s = setup({ now: () => now });
  await s.bot.handleEvent(c2cType, event());
  assert.equal([...s.bot.quickLink.store.entries.values()][0].expiresAt, now + 300_000);
  now += 300_001;
  await s.bot.handleEvent(c2cType, event('/确认快速绑定'));
  assert.equal(s.requests.length, 1);
  assert.equal(s.bot.quickLink.store.entries.size, 0);
  const restarted = setup();
  await restarted.bot.handleEvent(c2cType, event('/确认快速绑定'));
  assert.equal(restarted.requests.length, 0);
  const early = setup({
    now: () => now,
    response: (req) =>
      req.url.endsWith('/prepare')
        ? reply({ ok: true, matched: true, token: 'early', expiresAt: now + 1000 })
        : null,
  });
  await early.bot.handleEvent(c2cType, event());
  assert.equal([...early.bot.quickLink.store.entries.values()][0].expiresAt, now + 1000);
  early.bot.quickLink.store.clear();
});

test('短期服务端过期会主动清理内存，定时器不会阻止进程退出', async () => {
  const store = new QuickLinkStore();
  const pending = store.begin({ scope: 'c2c', openId: 'user' });
  store.finish(pending, { token: 'token', expiresAt: Date.now() + 15 });
  assert.equal(pending.timer.hasRef(), false);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(store.entries.size, 0);
});

test('重复和并发确认只能发起一次 confirm 请求', async () => {
  let release;
  const barrier = new Promise((resolve) => {
    release = resolve;
  });
  const s = setup({
    response: async (req) => {
      if (req.url.endsWith('/quick/confirm')) await barrier;
    },
  });
  await s.bot.handleEvent(c2cType, event());
  const first = s.bot.handleEvent(c2cType, event('/确认快速绑定'));
  await s.bot.handleEvent(c2cType, event('/确认快速绑定'));
  release();
  await first;
  await s.bot.handleEvent(c2cType, event('/确认快速绑定'));
  assert.equal(s.requests.filter((req) => req.url.endsWith('/quick/confirm')).length, 1);
  assert.equal(s.bot.quickLink.store.entries.size, 0);
});

test('消息ID加 msg_seq 去重，无序号保持消息ID去重', async () => {
  const s = setup();
  const prepare = event('/快速绑定', { msg_seq: 1 });
  await s.bot.handleEvent(c2cType, prepare);
  await s.bot.handleEvent(c2cType, prepare);
  assert.equal(s.requests.length, 1);
  await s.bot.handleEvent(c2cType, { ...prepare, msg_seq: 2 });
  assert.equal(s.requests.length, 2);
  const confirm = event('/确认快速绑定');
  await s.bot.handleEvent(c2cType, confirm);
  await s.bot.handleEvent(c2cType, confirm);
  assert.equal(s.requests.length, 3);
});

test('prepare 的 503、其他5xx、网络、超时和JSON失败回退网页，群旧确认仍可使用', async () => {
  for (const failure of [503, 500, 502, 'network', 'timeout', 'json']) {
    const s = setup({
      response: (req) => {
        if (!req.url.includes('/quick/')) return;
        if (failure === 'network' || failure === 'timeout')
          throw new Error(privateValues.join(' '));
        if (failure === 'json')
          return {
            ok: true,
            status: 200,
            json: async () => {
              throw new Error(privateValues.join(' '));
            },
          };
        return reply(
          { ok: false, message: privateValues.join(' '), error: privateValues.join(' ') },
          failure,
        );
      },
    });
    await s.bot.handleEvent(groupType, event('/快速绑定', { group: true }));
    assert.ok(s.requests.at(-1).url.endsWith('/token'));
    assert.match(s.sends.at(-1).content, /回到本群/);
    assert.equal(s.bot.quickLink.store.entries.size, 0);
    noPrivateText(s.logs.join('\n'));
    noPrivateText(s.sends.map((send) => send.content).join('\n'));
    await s.bot.handleEvent(groupType, event('/确认 123456', { group: true }));
    assert.ok(s.requests.at(-1).url.endsWith('/confirm-group'));
  }
});

test('400/404/409要求重发、401固定摘要、403联系管理员、429稍后，confirm 全部消费 token', async () => {
  for (const stage of ['prepare', 'confirm']) {
    for (const status of [400, 404, 409, 401, 403, 429, 503]) {
      const s = setup({
        response: (req) =>
          req.url.endsWith(`/quick/${stage}`)
            ? reply(
                { ok: false, message: privateValues.join(' '), error: privateValues.join(' ') },
                status,
              )
            : null,
      });
      await s.bot.handleEvent(c2cType, event());
      if (stage === 'confirm') await s.bot.handleEvent(c2cType, event('/确认快速绑定'));
      assert.equal(s.bot.quickLink.store.entries.size, 0);
      const content = s.sends.at(-1).content;
      if ([400, 404, 409].includes(status)) assert.match(content, /重新发送/);
      if ([401, 403].includes(status)) assert.match(content, /联系管理员/);
      if (status === 429) assert.match(content, /稍后/);
      if (status === 503) assert.match(content, /legacy-web-token/);
      noPrivateText(content);
      noPrivateText(s.logs.join('\n'));
    }
  }
});

test('缺少严格 member_openid 不借用 author.id 发起群绑定，缺 union 回退旧群流程', async () => {
  const s = setup();
  await s.bot.handleEvent(
    groupType,
    event('/快速绑定', {
      group: true,
      author: { member_openid: undefined, id: 'fallback-id', user_openid: 'c2c-id' },
    }),
  );
  assert.equal(s.requests.length, 0);
  assert.match(s.sends.at(-1).content, /无法识别/);
  await s.bot.handleEvent(
    groupType,
    event('/快速绑定', { group: true, author: { union_openid: undefined } }),
  );
  assert.equal(s.requests.length, 1);
  assert.ok(s.requests[0].url.endsWith('/token'));
});

test('网页回退的服务端错误原文不会泄露到日志或消息', async () => {
  for (const group of [false, true]) {
    const s = setup({
      response: (req) =>
        req.url.endsWith('/quick/prepare')
          ? reply({ ok: true, matched: false })
          : reply(
              { ok: false, error: privateValues.join(' '), message: privateValues.join(' ') },
              500,
            ),
    });
    await s.bot.handleEvent(group ? groupType : c2cType, event('/快速绑定', { group }));
    noPrivateText(s.logs.join('\n'));
    noPrivateText(s.sends.map((send) => send.content).join('\n'));
  }
});

test('并发 prepare 较早请求迟到不会覆盖较新 token', async () => {
  let release;
  const delayed = new Promise((resolve) => {
    release = resolve;
  });
  let count = 0;
  const s = setup({
    response: async (req) => {
      if (!req.url.endsWith('/quick/prepare')) return;
      count += 1;
      if (count === 1) {
        await delayed;
        return reply({ ok: true, matched: true, token: 'old-token', expiresAt: '2099-01-01' });
      }
      return reply({ ok: true, matched: true, token: 'new-token', expiresAt: '2099-01-01' });
    },
  });
  const first = s.bot.handleEvent(c2cType, event());
  await s.bot.handleEvent(c2cType, event());
  release();
  await first;
  await s.bot.handleEvent(c2cType, event('/确认快速绑定'));
  assert.equal(s.requests.at(-1).body.token, 'new-token');
});

test('缺 token、expiresAt 无效或过期不缓存并回退网页', async () => {
  for (const details of [
    {},
    { token: 'token', expiresAt: 'invalid' },
    { token: 'token', expiresAt: '2000-01-01' },
  ]) {
    const s = setup({
      response: (req) =>
        req.url.endsWith('/prepare') ? reply({ ok: true, matched: true, ...details }) : null,
    });
    await s.bot.handleEvent(c2cType, event());
    assert.equal(s.bot.quickLink.store.entries.size, 0);
    assert.ok(s.requests.at(-1).url.endsWith('/token'));
  }
});

test('确认网络或JSON失败清除 token 并继续网页绑定', async () => {
  for (const failure of ['network', 'json']) {
    const s = setup({
      response: (req) => {
        if (!req.url.endsWith('/quick/confirm')) return;
        if (failure === 'network') throw new Error(privateValues.join(' '));
        return {
          ok: true,
          status: 200,
          json: async () => {
            throw new Error(privateValues.join(' '));
          },
        };
      },
    });
    await prepareAndConfirm(s);
    assert.ok(s.requests.at(-1).url.endsWith('/token'));
    assert.equal(s.bot.quickLink.store.entries.size, 0);
    noPrivateText(s.logs.join('\n'));
  }
});

test('AbortSignal 实际超时触发网页回退且不泄露异常内容', async () => {
  const s = setup();
  const fallbackFetch = s.bot.linkClient.fetchImpl;
  s.bot.linkClient.timeoutMs = 10;
  s.bot.linkClient.fetchImpl = async (url, options) => {
    if (!url.endsWith('/quick/prepare')) return fallbackFetch(url, options);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(reply({ ok: false })), 100);
      options.signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new Error(privateValues.join(' ')));
        },
        { once: true },
      );
    });
  };
  await s.bot.handleEvent(c2cType, event());
  assert.ok(s.requests.at(-1).url.endsWith('/token'));
  noPrivateText(s.logs.join('\n'));
});

test('发送失败只记固定摘要，成功确认不因发送失败恢复 token', async () => {
  const s = setup();
  s.bot.api.sendC2CMessage = async () => {
    throw new Error(privateValues.join(' '));
  };
  await prepareAndConfirm(s);
  assert.equal(s.bot.quickLink.store.entries.size, 0);
  noPrivateText(s.logs.join('\n'));
});

test('快速绑定沿用已有绑定模块权限，不绕过群开关', async () => {
  const s = setup();
  s.bot.canUseCommand = () => false;
  await s.bot.handleEvent(groupType, event('/快速绑定', { group: true }));
  assert.equal(s.requests.length, 0);
  assert.match(s.sends.at(-1).content, /未开启/);
});

test('内存容量有界，替换、消费和清空均释放旧定时器', () => {
  const store = new QuickLinkStore({ maxEntries: 1 });
  const identity = { scope: 'c2c', openId: 'one' };
  const first = store.begin(identity);
  store.finish(first, { token: 'one', expiresAt: '2099-01-01' });
  const firstTimer = first.timer;
  const replacement = store.begin(identity);
  assert.equal(firstTimer._destroyed, true);
  const second = store.begin({ scope: 'c2c', openId: 'two' });
  assert.equal(store.entries.size, 1);
  assert.equal(replacement.timer._destroyed, true);
  store.clear();
  assert.equal(second.timer._destroyed, true);
});

test('confirm 不接受缺失、false 或字符串 ok，JSON 失败也不报成功', async () => {
  for (const payload of [{}, { ok: false }, { ok: 'true' }]) {
    const s = setup({
      response: (req) => (req.url.endsWith('/quick/confirm') ? reply(payload) : null),
    });
    await prepareAndConfirm(s);
    assert.doesNotMatch(s.sends.at(-1).content, /绑定成功/);
    assert.equal(s.bot.quickLink.store.entries.size, 0);
  }
  const client = new QqLinkClient({
    baseUrl: 'https://fake.test',
    secret: 'fake',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('invalid');
      },
    }),
  });
  await assert.rejects(() => client.confirmQuick({}), { code: 'invalid_response' });
});
