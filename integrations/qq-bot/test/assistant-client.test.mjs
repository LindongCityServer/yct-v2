import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import {
  askAssistant,
  createQqBotRequestSignature,
  createSseParser,
  stripAssistantToolSyntax,
} from '../src/assistant-client.mjs';

test('SSE 解析器能处理分块、多行 data 和空行分隔', () => {
  const events = [];
  const parser = createSseParser((event, data) => events.push({ event, data }));
  parser.push('event: meta\ndata: {"references":');
  parser.push('[{"id":1}]}\n\nevent: delta\ndata: {"text":"你');
  parser.push('好"}\n\n');
  parser.push('data: 最后一段');
  parser.flush();

  assert.equal(events.length, 3);
  assert.equal(events[0].event, 'meta');
  assert.deepEqual(events[0].data, { references: [{ id: 1 }] });
  assert.deepEqual(events[1].data, { text: '你好' });
  assert.equal(events[2].event, 'message');
  assert.equal(events[2].data, '最后一段');
});

test('askAssistant 消费完整 SSE 流并返回最终文本', async () => {
  let captured = null;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      captured = { headers: request.headers, body: JSON.parse(body), rawBody: body };
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      response.write('event: meta\ndata: {"references":[{"id":1,"title":"中华路站"}]}\n\n');
      response.write('event: delta\ndata: {"text":"15 路"}\n\n');
      response.write('event: delta\ndata: {"text":" 经过中华路。"}\n\n');
      response.write('event: followups\ndata: {"items":["末班几点"]}\n\n');
      response.write('event: done\ndata: {"ok":true}\n\n');
      response.end();
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();

  try {
    const result = await askAssistant({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: 'sk-test',
      providerId: 'deepseek',
      model: 'deepseek-v4-flash',
      locale: 'zh-CN',
      channel: 'qq-group',
      messages: [{ role: 'user', content: '中华路有哪些公交站' }],
      accountContext: { ldpassUserId: 'ldpass-user-1', openId: 'qq-openid-1' },
      accountContextSecret: 'context-secret',
      botSecret: 'bot-shared-secret',
    });

    assert.equal(result.error, '');
    assert.equal(result.text, '15 路 经过中华路。');
    assert.deepEqual(result.references, [{ id: 1, title: '中华路站' }]);
    assert.deepEqual(result.followups, ['末班几点']);
    assert.equal(captured.headers['x-yct-provider-key'], 'sk-test');
    assert.ok(captured.headers['x-yct-qq-account-context']);
    const signatureHeader = captured.headers['x-yct-bot-signature'];
    assert.ok(signatureHeader, '机器人请求应携带问一问 HMAC 签名');
    const [timestampText, nonceText, signatureText] = String(signatureHeader).split('.');
    const expectedSignature = createHmac('sha256', 'bot-shared-secret')
      .update(
        `${timestampText}.${nonceText}.${createHash('sha256').update(captured.rawBody, 'utf8').digest('hex')}`,
        'utf8',
      )
      .digest('hex');
    assert.match(nonceText, /^[0-9a-f]{16,64}$/u);
    assert.equal(signatureText, expectedSignature);
    assert.equal(captured.body.channel, 'qq-group');
    assert.deepEqual(captured.body.messages, [{ role: 'user', content: '中华路有哪些公交站' }]);
  } finally {
    server.close();
  }
});

test('askAssistant 传能力位并读取范围拦截原因', async () => {
  let captured = null;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      captured = JSON.parse(body);
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      response.write(
        'event: meta\ndata: {"references":[],"routing":{"intent":"precheck","confidence":"high","reasonCode":"group_scope.transit_disabled"}}\n\n',
      );
      response.write('event: delta\ndata: {"text":"本群未开启「公交与线路」问答。"}\n\n');
      response.write('event: done\ndata: {"ok":true}\n\n');
      response.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();

  try {
    const result = await askAssistant({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: 'sk-test',
      providerId: 'deepseek',
      model: 'deepseek-v4-flash',
      locale: 'zh-CN',
      channel: 'qq-group',
      capabilities: { server: true, transit: false, operations: true, map: true, general: true },
      messages: [{ role: 'user', content: '170路首班几点' }],
    });

    assert.equal(captured.capabilities.transit, false);
    assert.equal(result.reasonCode, 'group_scope.transit_disabled');
    assert.equal(result.text, '本群未开启「公交与线路」问答。');
  } finally {
    server.close();
  }
});

test('流式片段回调能拿到累积文本和重置信号', async () => {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      response.write('event: delta\ndata: {"text":"15 路"}\n\n');
      response.write('event: delta\ndata: {"text":" 经过中华路。"}\n\n');
      response.write('event: reset\ndata: {}\n\n');
      response.write('event: delta\ndata: {"text":"21 路 经过中华路。"}\n\n');
      response.write('event: done\ndata: {"ok":true}\n\n');
      response.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();

  const seen = [];
  try {
    const result = await askAssistant({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: 'sk-test',
      providerId: 'deepseek',
      model: 'deepseek-v4-flash',
      locale: 'zh-CN',
      messages: [{ role: 'user', content: '中华路有哪些公交站' }],
      onDelta: (payload) => seen.push(payload),
    });

    assert.equal(result.text, '21 路 经过中华路。');
    assert.deepEqual(seen, [
      { text: '15 路' },
      { text: '15 路 经过中华路。' },
      { text: '', reset: true },
      { text: '21 路 经过中华路。' },
    ]);
  } finally {
    server.close();
  }
});

test('接口返回错误时抛出可直接展示的 AssistantError', async () => {
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(401, { 'Content-Type': 'application/json' });
    response.end(
      JSON.stringify({ error: { code: 'missing_key', message: '请先配置你的模型 API Key。' } }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();

  try {
    await assert.rejects(
      askAssistant({
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        providerId: 'deepseek',
        model: 'deepseek-v4-flash',
        locale: 'zh-CN',
        messages: [{ role: 'user', content: '你好' }],
      }),
      (error) => {
        assert.equal(error.name, 'AssistantError');
        assert.equal(error.status, 401);
        assert.equal(error.message, '请先配置你的模型 API Key。');
        return true;
      },
    );
  } finally {
    server.close();
  }
});

test('stripAssistantToolSyntax 清掉全角/半角 DSML 工具调用残片', () => {
  const leaked = [
    '<||DSML||calls>',
    '<||DSML||invoke name="plan_route">',
    '',
    '</||DSML||invoke>',
    '</||DSML||calls>',
  ].join('\n');
  const fullwidth = [
    '<｜｜DSML｜｜ calls>',
    '<｜｜DSML｜｜ invoke name="query_places">',
    '',
    '</｜｜DSML｜｜ invoke>',
    '</｜｜DSML｜｜ calls>',
  ].join('\n');

  assert.equal(stripAssistantToolSyntax(leaked), '');
  assert.equal(stripAssistantToolSyntax(fullwidth), '');
  assert.equal(
    stripAssistantToolSyntax(`青年大街换乘 1 号线。\n${fullwidth}\n\n首班 05:30。`),
    '青年大街换乘 1 号线。\n\n首班 05:30。',
  );
  assert.equal(stripAssistantToolSyntax('15 路经过中华路。'), '15 路经过中华路。');
});

test('网页端未清洗时机器人兜底不把工具调用标记发给用户', async () => {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      response.write('event: delta\ndata: {"text":"<｜｜DSML｜｜ calls>"}\n\n');
      response.write(
        'event: delta\ndata: {"text":"\\n<｜｜DSML｜｜ invoke name=\\"query_places\\">\\n"}\n\n',
      );
      response.write('event: delta\ndata: {"text":"\\n</｜｜DSML｜｜ invoke>\\n"}\n\n');
      response.write('event: done\ndata: {"ok":true}\n\n');
      response.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const seen = [];
  try {
    const result = await askAssistant({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: 'sk-test',
      providerId: 'deepseek',
      model: 'deepseek-v4-flash',
      locale: 'zh-CN',
      messages: [{ role: 'user', content: '查一下青年大街' }],
      onDelta: (payload) => seen.push(payload.text),
    });

    assert.equal(result.text, '');
    assert.match(result.error, /没有返回可读内容/);
    for (const text of seen) {
      assert.equal(text.includes('DSML'), false, `流式片段不应含 DSML：${text}`);
    }
  } finally {
    server.close();
  }
});

test('createQqBotRequestSignature 与网页端签名格式一致', () => {
  assert.equal(createQqBotRequestSignature({ secret: '', body: '{}' }), '');
  assert.equal(createQqBotRequestSignature({ secret: '  ', body: '{}' }), '');
  assert.equal(createQqBotRequestSignature({ secret: 's' }), '');

  const header = createQqBotRequestSignature({
    secret: 'shared-secret',
    body: '{"a":1}',
    timestampSeconds: 1_700_000_000,
    nonce: '0123456789abcdef0123456789abcdef',
  });
  const [timestampText, nonceText, signatureText] = header.split('.');
  assert.equal(timestampText, '1700000000');
  assert.equal(nonceText, '0123456789abcdef0123456789abcdef');
  assert.equal(
    signatureText,
    createHmac('sha256', 'shared-secret')
      .update(
        `1700000000.0123456789abcdef0123456789abcdef.${createHash('sha256').update('{"a":1}', 'utf8').digest('hex')}`,
      )
      .digest('hex'),
  );

  // 不传 nonce 时每次请求都应不同，服务端才能据此拒绝重放。
  const first = createQqBotRequestSignature({ secret: 'shared-secret', body: '{"a":1}' });
  const second = createQqBotRequestSignature({ secret: 'shared-secret', body: '{"a":1}' });
  assert.notEqual(first.split('.')[1], second.split('.')[1]);
});
