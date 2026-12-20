import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { test } from 'node:test';
import {
  createQqBotReplayGuard,
  createQqBotSignature,
  verifyQqBotSignature,
} from '../../apps/web/lib/qq-bot-signature.ts';

const secret = 'signature-check-secret';
const body = JSON.stringify({
  channel: 'qq-group',
  messages: [{ role: 'user', content: '末班车' }],
});
const nowSeconds = 1_900_000_000;
const nonce = '0123456789abcdef0123456789abcdef';

const sha256Hex = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

test('签名格式为 <unix秒>.<nonce>.<hex>，且每次生成新 nonce', () => {
  const signature = createQqBotSignature({ secret, body, timestampSeconds: nowSeconds, nonce });
  const [timestampText, nonceText, signatureText] = signature.split('.');

  assert.equal(timestampText, String(nowSeconds));
  assert.equal(nonceText, nonce);
  assert.match(signature, /^\d+\.[0-9a-f]{16,64}\.[0-9a-f]{64}$/u);
  assert.equal(
    signatureText,
    createHmac('sha256', secret)
      .update(`${nowSeconds}.${nonce}.${sha256Hex(body)}`, 'utf8')
      .digest('hex'),
  );

  const first = createQqBotSignature({ secret, body, timestampSeconds: nowSeconds });
  const second = createQqBotSignature({ secret, body, timestampSeconds: nowSeconds });
  assert.notEqual(first.split('.')[1], second.split('.')[1], 'nonce 必须每次不同');
});

test('旧的两段签名与非法 nonce 都按 malformed 拒绝', () => {
  for (const signature of [
    `${nowSeconds}.${sha256Hex(body)}`,
    `${nowSeconds}.ABC.${sha256Hex(body)}`,
    `${nowSeconds}.deadbeef.${sha256Hex(body)}`,
    `${nowSeconds}.${nonce}`,
  ]) {
    assert.deepEqual(
      verifyQqBotSignature({ secret, signature, body, nowMs: nowSeconds * 1000 }),
      { ok: false, reason: 'malformed' },
      `签名 ${signature} 应判为 malformed`,
    );
  }
});

test('时间窗、篡改与错误 secret 仍被拒绝', () => {
  const signature = createQqBotSignature({ secret, body, timestampSeconds: nowSeconds, nonce });

  assert.deepEqual(
    verifyQqBotSignature({ secret, signature, body, nowMs: (nowSeconds + 61) * 1000 }),
    { ok: false, reason: 'expired' },
  );
  assert.deepEqual(
    verifyQqBotSignature({ secret, signature, body: `${body} `, nowMs: nowSeconds * 1000 }),
    { ok: false, reason: 'invalid' },
  );
  assert.deepEqual(
    verifyQqBotSignature({ secret: `${secret}-x`, signature, body, nowMs: nowSeconds * 1000 }),
    { ok: false, reason: 'invalid' },
  );
});

test('重放防护：同一时间戳 + nonce 在时间窗内只成功一次', () => {
  const guard = createQqBotReplayGuard();
  const signature = createQqBotSignature({ secret, body, timestampSeconds: nowSeconds, nonce });
  const verify = () =>
    verifyQqBotSignature({
      secret,
      signature,
      body,
      nowMs: nowSeconds * 1000,
      replayGuard: guard,
    });

  assert.deepEqual(verify(), { ok: true, timestampSeconds: nowSeconds, nonce });
  assert.deepEqual(verify(), { ok: false, reason: 'replayed' });

  // 不传重放缓存时保持纯函数语义，便于离线校验签名格式。
  assert.equal(
    verifyQqBotSignature({ secret, signature, body, nowMs: nowSeconds * 1000 }).ok,
    true,
  );

  // 新的 nonce 不受影响。
  const freshNonce = 'fedcba9876543210fedcba9876543210';
  const fresh = createQqBotSignature({
    secret,
    body,
    timestampSeconds: nowSeconds,
    nonce: freshNonce,
  });
  assert.equal(
    verifyQqBotSignature({
      secret,
      signature: fresh,
      body,
      nowMs: nowSeconds * 1000,
      replayGuard: guard,
    }).ok,
    true,
  );
});

test('重放缓存限制条目数并清理过期项', () => {
  const guard = createQqBotReplayGuard({ maxEntries: 3 });
  for (let index = 0; index < 10; index += 1) {
    const candidate = index.toString(16).padStart(32, '0');
    assert.equal(guard.consume(nowSeconds, candidate, nowSeconds * 1000), true);
  }

  const latest = 'a'.repeat(32);
  assert.equal(guard.consume(nowSeconds, latest, nowSeconds * 1000), true);
  assert.equal(guard.consume(nowSeconds, latest, nowSeconds * 1000), false);

  // 超出时间窗后条目过期，同一 nonce 可以再次登记（此时签名本身也已过期）。
  assert.equal(guard.consume(nowSeconds, latest, (nowSeconds + 120) * 1000), true);
});

test('物料渲染路由对重放签名返回 403 invalid_signature', async () => {
  const previousSecret = process.env.YCT_QQ_MATERIAL_SECRET;
  process.env.YCT_QQ_MATERIAL_SECRET = secret;
  try {
    const { POST } = await import('../../apps/web/app/api/qq-bot/materials/render/route.ts');
    // 用坏 JSON 让请求在验签后立即 400，避免真的触发出图与分享写入。
    const badBody = '{not json';
    const signature = createQqBotSignature({ secret, body: badBody });
    const requestUrl = 'http://localhost/api/qq-bot/materials/render';
    const call = async () => {
      const request = new Request(requestUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-yct-bot-signature': signature },
        body: badBody,
      });
      Object.defineProperty(request, 'nextUrl', { value: new URL(requestUrl) });
      const response = await POST(request as never);
      return { status: response.status, json: (await response.json()) as { error?: string } };
    };

    assert.equal((await call()).status, 400);
    const replay = await call();
    assert.equal(replay.status, 403);
    assert.equal(replay.json.error, 'invalid_signature');
  } finally {
    if (previousSecret === undefined) {
      delete process.env.YCT_QQ_MATERIAL_SECRET;
    } else {
      process.env.YCT_QQ_MATERIAL_SECRET = previousSecret;
    }
  }
});
