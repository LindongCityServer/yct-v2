/**
 * #70 公开渲染接口的限流、并发闸与像素预算回归校验。
 *
 * 运行：pnpm public:render:check
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  PublicRenderTimeoutError,
  consumePublicRenderRateLimit,
  exceedsPixelBudget,
  getPublicRenderInFlightCount,
  publicRenderAnonymousMaxPixels,
  publicRenderMaximumConcurrentRenders,
  publicRenderMaximumConcurrentRendersPerSource,
  publicRenderSlotLeaseTtlMs,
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

test('单一来源不能占满全部并发槽，其他来源仍可渲染', () => {
  resetPublicRenderGuards();
  const now = 5_000_000;
  const releases = [];
  for (let index = 0; index < publicRenderMaximumConcurrentRendersPerSource; index += 1) {
    const release = tryAcquirePublicRenderSlot('203.0.113.9', now);
    assert.ok(release, `同一来源第 ${index + 1} 个槽位应当可用`);
    releases.push(release);
  }
  assert.equal(tryAcquirePublicRenderSlot('203.0.113.9', now), undefined);
  assert.ok(tryAcquirePublicRenderSlot('203.0.113.10', now));
  assert.ok(getPublicRenderInFlightCount(now) <= publicRenderMaximumConcurrentRenders);
  for (const release of releases) {
    release?.();
  }
  resetPublicRenderGuards();
});

test('槽位超过租期自动回收，卡死的渲染不会永久占满并发', () => {
  resetPublicRenderGuards();
  const now = 6_000_000;
  const staleRelease = tryAcquirePublicRenderSlot('a', now);
  assert.ok(staleRelease);
  tryAcquirePublicRenderSlot('b', now);
  tryAcquirePublicRenderSlot('c', now);
  tryAcquirePublicRenderSlot('d', now);
  assert.equal(tryAcquirePublicRenderSlot('e', now), undefined);

  const afterLease = now + publicRenderSlotLeaseTtlMs;
  assert.equal(getPublicRenderInFlightCount(afterLease), 0);
  const freshRelease = tryAcquirePublicRenderSlot('e', afterLease);
  assert.ok(freshRelease);
  assert.equal(getPublicRenderInFlightCount(afterLease), 1);
  // 旧槽位的延迟释放不应把新槽位一起减掉。
  staleRelease?.();
  assert.equal(getPublicRenderInFlightCount(afterLease), 1);
  freshRelease?.();
  resetPublicRenderGuards();
});

test('并发闸覆盖完整渲染链路，限流早于鉴权', async () => {
  const qqBotRoute = await readFile('apps/web/app/api/qq-bot/card/route.ts', 'utf8');
  const shareCardRoute = await readFile(
    'apps/web/app/api/materials/share-links/[shareId]/card/route.ts',
    'utf8',
  );
  const previewRoute = await readFile('apps/web/app/api/materials/previews/route.ts', 'utf8');

  // QQ 卡片：占位必须在远端图片/二维码与最终渲染之前。
  const qqSlotIndex = qqBotRoute.indexOf('tryAcquirePublicRenderSlot(ipAddress)');
  assert.ok(qqSlotIndex >= 0);
  assert.ok(qqSlotIndex < qqBotRoute.indexOf('enrichPoiCard(parsed)'));
  assert.ok(qqSlotIndex < qqBotRoute.indexOf('renderQqBotCardPng(card)'));
  assert.ok(qqBotRoute.includes('withPublicRenderDeadline(renderPromise)'));

  // 分享卡：二维码与最重的卡片合成也必须在闸门内。
  const shareSlotIndex = shareCardRoute.indexOf('tryAcquirePublicRenderSlot(ipAddress)');
  assert.ok(shareSlotIndex >= 0);
  assert.ok(shareSlotIndex < shareCardRoute.indexOf('QRCode.toDataURL'));
  assert.ok(shareSlotIndex < shareCardRoute.indexOf('renderQqBotCardPng({'));
  assert.ok(shareCardRoute.includes('withPublicRenderDeadline(renderPromise)'));

  // 预览：先限流再鉴权，避免匿名洪峰消耗会话仓储。
  const previewRateLimitIndex = previewRoute.indexOf(
    "consumePublicRenderRateLimit('materials-preview'",
  );
  assert.ok(previewRateLimitIndex >= 0);
  assert.ok(previewRateLimitIndex < previewRoute.indexOf('await requireActiveLdpassUser(request)'));
  assert.ok(previewRoute.includes('materials-preview-user'));
});
