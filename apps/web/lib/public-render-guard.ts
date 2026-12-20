/**
 * 公开渲染接口（QQ 卡片、物料预览、分享图）的统一资源闸门。
 *
 * 这三个接口都是匿名可打的 CPU 密集入口：一次 4096×4096 的 resvg 渲染就能占满单进程的
 * 一个核心，持续并发会连带拖慢地图、搜索、问一问等全部同源接口（issue #70）。
 *
 * 这里提供三道闸：
 * 1. 按来源 IP 的进程内限流（调用方按接口分别给窗口与配额）；
 * 2. 全局渲染并发上限，超出直接 429，避免 CPU 被无限排队占满；
 * 3. 像素预算：登录/签名通道额度更高，匿名通道额度更低，超限在渲染前拒绝。
 *
 * 与仓库其他进程内限流一致：单实例部署有效，多实例部署前需要换成共享计数器。
 */

export interface PublicRenderRateLimitOptions {
  windowMs: number;
  maximum: number;
}

export interface PublicRenderRateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

interface PublicRenderRateLimitBucket {
  count: number;
  resetAt: number;
}

/** 全局渲染并发上限：三个公开渲染接口共享，避免同源接口被一起拖慢。 */
export const publicRenderMaximumConcurrentRenders = 4;
/**
 * 单个来源同时可占用的渲染槽位。
 *
 * 只限制全局 4 槽会让一个来源（或一台被脚本控制的机器）占满全部槽位，
 * 把其他用户挡在门外；这里按来源再设一层上限。
 */
export const publicRenderMaximumConcurrentRendersPerSource = 2;
/**
 * 槽位最长持有时间。
 *
 * resvg 是同步渲染，正常都会在时限内结束；但底层渲染 Promise 卡死、或进程被挂起时，
 * 槽位不会被释放。超过租期视为泄漏回收，避免 4 个槽位被永久占满。
 */
export const publicRenderSlotLeaseTtlMs = 60_000;
/** 匿名通道的像素预算（约 2000×2000），足够常规导视预览。 */
export const publicRenderAnonymousMaxPixels = 4_000_000;
/** 已登录/已签名通道的像素预算（约 4096×4096）。 */
export const publicRenderVerifiedMaxPixels = 16_800_000;
/** 单次渲染的响应时限，超时返回 504，避免请求长时间挂起。 */
export const publicRenderTimeoutMs = 15_000;

const maximumRateLimitBuckets = 5_000;
const rateLimitBuckets = new Map<string, PublicRenderRateLimitBucket>();
interface PublicRenderSlot {
  sourceKey?: string;
  acquiredAt: number;
}
const renderSlots = new Set<PublicRenderSlot>();

/** 按「接口 + 来源 IP」的进程内限流；超出返回 allowed=false 与重试秒数。 */
export function consumePublicRenderRateLimit(
  scope: string,
  key: string,
  options: PublicRenderRateLimitOptions,
  nowMs: number = Date.now(),
): PublicRenderRateLimitResult {
  const bucketKey = `${scope}:${key}`;
  pruneRateLimitBuckets(nowMs);

  const current = rateLimitBuckets.get(bucketKey);
  if (!current || current.resetAt <= nowMs) {
    rateLimitBuckets.set(bucketKey, { count: 1, resetAt: nowMs + options.windowMs });
    return { allowed: true, remaining: options.maximum - 1, retryAfterSeconds: 0 };
  }

  if (current.count >= options.maximum) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - nowMs) / 1000)),
    };
  }

  current.count += 1;
  return { allowed: true, remaining: options.maximum - current.count, retryAfterSeconds: 0 };
}

/**
 * 占用一个渲染并发槽位；并发已满或该来源占用过多时返回 undefined。
 *
 * `sourceKey` 传来源 IP；同一来源最多同时占用 `publicRenderMaximumConcurrentRendersPerSource`
 * 个槽位。槽位超过租期会被视为泄漏回收。
 */
export function tryAcquirePublicRenderSlot(
  sourceKey?: string,
  nowMs: number = Date.now(),
): (() => void) | undefined {
  pruneExpiredRenderSlots(nowMs);
  const normalizedSourceKey = sourceKey?.trim() || undefined;
  if (
    normalizedSourceKey &&
    countRenderSlotsForSource(normalizedSourceKey) >= publicRenderMaximumConcurrentRendersPerSource
  ) {
    return undefined;
  }

  if (renderSlots.size >= publicRenderMaximumConcurrentRenders) {
    return undefined;
  }

  const slot: PublicRenderSlot = { sourceKey: normalizedSourceKey, acquiredAt: nowMs };
  renderSlots.add(slot);
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    renderSlots.delete(slot);
  };
}

export function getPublicRenderInFlightCount(nowMs: number = Date.now()): number {
  pruneExpiredRenderSlots(nowMs);
  return renderSlots.size;
}

/** 重置限流与并发计数（校验脚本用）。 */
export function resetPublicRenderGuards(): void {
  rateLimitBuckets.clear();
  renderSlots.clear();
}

/** 输出像素总量是否超出预算。 */
export function exceedsPixelBudget(widthPx: number, heightPx: number, budgetPx: number): boolean {
  if (!Number.isFinite(widthPx) || !Number.isFinite(heightPx)) {
    return true;
  }

  if (widthPx <= 0 || heightPx <= 0) {
    return true;
  }

  return widthPx * heightPx > budgetPx;
}

/**
 * 给渲染加响应时限。
 *
 * 超时只影响响应，不取消底层渲染：调用方应把释放并发槽挂到**底层 Promise** 上，
 * 而不是这个包装后的 Promise 上，否则超时后并发计数会被提前释放。
 */
export function withPublicRenderDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number = publicRenderTimeoutMs,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new PublicRenderTimeoutError());
    }, timeoutMs);
  });

  return Promise.race([promise, deadline]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

export class PublicRenderTimeoutError extends Error {
  constructor() {
    super('公开渲染超过响应时限。');
    this.name = 'PublicRenderTimeoutError';
  }
}

function pruneRateLimitBuckets(nowMs: number): void {
  if (rateLimitBuckets.size < maximumRateLimitBuckets) {
    return;
  }

  for (const [key, bucket] of rateLimitBuckets) {
    if (bucket.resetAt <= nowMs) {
      rateLimitBuckets.delete(key);
    }
  }
}

function countRenderSlotsForSource(sourceKey: string): number {
  let count = 0;
  for (const slot of renderSlots) {
    if (slot.sourceKey === sourceKey) {
      count += 1;
    }
  }
  return count;
}

function pruneExpiredRenderSlots(nowMs: number): void {
  for (const slot of renderSlots) {
    if (nowMs - slot.acquiredAt >= publicRenderSlotLeaseTtlMs) {
      renderSlots.delete(slot);
    }
  }
}
