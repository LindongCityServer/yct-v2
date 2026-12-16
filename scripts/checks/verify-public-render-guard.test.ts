/**
 * #70 公开渲染接口的限流、并发闸与像素预算回归校验。
 *
 * 运行：pnpm public:render:check
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PublicRenderTimeoutError,
  consumePublicRenderRateLimit,
  exceedsPixelBudget,
  getPublicRenderInFlightCount,
  publicRenderAnonymousMaxPixels,
  publicRenderMaximumConcurrentRenders,
  publicRenderVerifiedMaxPixels,
  resetPublicRenderGuards,
  tryAcquirePublicRenderSlot,
  withPublicRenderDeadline,
} from '../../apps/web/lib/public-render-guard';

test('按来源 IP 限流：达到配额后拒绝并给出重试秒数', () => {
  resetPublicRenderGuards();
  const now = 1_000_000;
  const options = { windowMs: 60_000, maximum: 3 };
  assert.equal(consumePublicRenderRateLimit('preview', '203.0.113.9', options, now).allowed, true);
  assert.equal(consumePublicRenderRateLimit('preview', '203.0.113.9', options, now).allowed, true);
  assert.equal(consumePublicRenderRateLimit('preview', '203.0.113.9', options, now).allowed, true);
  const blocked = consumePublicRenderRateLimit('preview', '203.0.113.9', options, now);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 60);
});

test('限流按来源 IP 与接口分别计数', () => {
  resetPublicRenderGuards();
  const now = 2_000_000;
  const options = { windowMs: 60_000, maximum: 1 };
  assert.equal(consumePublicRenderRateLimit('preview', 'a', options, now).allowed, true);
  assert.equal(consumePublicRenderRateLimit('preview', 'b', options, now).allowed, true);
  assert.equal(consumePublicRenderRateLimit('share-card', 'a', options, now).allowed, true);
  assert.equal(consumePublicRenderRateLimit('preview', 'a', options, now).allowed, false);
});

test('窗口结束后恢复配额', () => {
  resetPublicRenderGuards();
  const options = { windowMs: 60_000, maximum: 1 };
  assert.equal(consumePublicRenderRateLimit('preview', 'a', options, 0).allowed, true);
  assert.equal(consumePublicRenderRateLimit('preview', 'a', options, 59_999).allowed, false);
  assert.equal(consumePublicRenderRateLimit('preview', 'a', options, 60_000).allowed, true);
});

test('全局渲染并发闸：满额后拒绝，释放后可再次占用', () => {
  resetPublicRenderGuards();
  const releases = [];
  for (let index = 0; index < publicRenderMaximumConcurrentRenders; index += 1) {
    const release = tryAcquirePublicRenderSlot();
    assert.ok(release, `第 ${index + 1} 个槽位应当可用`);
    releases.push(release);
  }
  assert.equal(tryAcquirePublicRenderSlot(), undefined);
  assert.equal(getPublicRenderInFlightCount(), publicRenderMaximumConcurrentRenders);

  const [first, ...rest] = releases;
  first?.();
  assert.equal(getPublicRenderInFlightCount(), publicRenderMaximumConcurrentRenders - 1);
  assert.ok(tryAcquirePublicRenderSlot());
  // 重复释放不会把计数减成负数。
  first?.();
  assert.equal(getPublicRenderInFlightCount(), publicRenderMaximumConcurrentRenders);
  for (const release of rest) {
    release?.();
  }
  resetPublicRenderGuards();
});

test('像素预算：匿名额度低于登录额度，非法尺寸直接判超限', () => {
  assert.ok(publicRenderAnonymousMaxPixels < publicRenderVerifiedMaxPixels);
  assert.equal(exceedsPixelBudget(1920, 1080, publicRenderAnonymousMaxPixels), false);
  assert.equal(exceedsPixelBudget(4096, 4096, publicRenderAnonymousMaxPixels), true);
  assert.equal(exceedsPixelBudget(4096, 4096, publicRenderVerifiedMaxPixels), false);
  assert.equal(exceedsPixelBudget(4100, 4100, publicRenderVerifiedMaxPixels), true);
  assert.equal(exceedsPixelBudget(0, 100, publicRenderVerifiedMaxPixels), true);
  assert.equal(exceedsPixelBudget(Number.NaN, 100, publicRenderVerifiedMaxPixels), true);
});

test('渲染超时返回可识别的错误类型', async () => {
  await assert.rejects(
    withPublicRenderDeadline(new Promise<never>(() => undefined), 5),
    (error: unknown) => error instanceof PublicRenderTimeoutError,
  );
  assert.equal(await withPublicRenderDeadline(Promise.resolve('ok'), 50), 'ok');
});
