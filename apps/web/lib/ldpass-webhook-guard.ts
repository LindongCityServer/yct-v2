/**
 * 临东通乘车 Webhook 的时间窗与重放防护。
 *
 * - 时间窗：签名时间戳必须落在服务器时间 ±300 秒内，超出直接拒绝。
 * - 事件去重：同一 `eventId` 在时间窗两倍时长内只接受一次，截获的合法请求无法重复生效。
 *
 * 去重表保存在进程内存，与仓库内现有进程内限流处于同一水平：
 * 单实例部署足够；多实例部署前必须替换为共享存储（Redis / 数据库），
 * 否则重放请求打到另一个实例时不会被识别。
 */

/** 签名时间戳允许的最大偏差。 */
export const ldpassWebhookTimestampWindowMs = 300_000;
/** eventId 去重记录的保留时长：覆盖整个时间窗后仍留出重放观察期。 */
export const ldpassWebhookReplayTtlMs = 2 * ldpassWebhookTimestampWindowMs;
/** 去重表容量上限，防止异常流量把进程内存打满。 */
const maximumTrackedEventIds = 5_000;

const seenEventIds = new Map<string, number>();

/** 校验时间戳是否落在服务器时间 ±300 秒内。 */
export function isLdpassWebhookTimestampFresh(
  timestamp: string,
  nowMs: number = Date.now(),
): boolean {
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) {
    return false;
  }

  return Math.abs(nowMs - parsed) <= ldpassWebhookTimestampWindowMs;
}

/**
 * 记录一个 webhook 事件 ID。
 *
 * 首次出现返回 `true`；保留窗口内重复出现返回 `false`（应作为重复请求忽略）。
 */
export function rememberLdpassWebhookEventId(eventId: string, nowMs: number = Date.now()): boolean {
  const normalized = eventId.trim();
  if (!normalized) {
    return false;
  }

  pruneReplayGuard(nowMs);
  const expiresAt = seenEventIds.get(normalized);
  if (expiresAt !== undefined && expiresAt > nowMs) {
    return false;
  }

  seenEventIds.set(normalized, nowMs + ldpassWebhookReplayTtlMs);
  return true;
}

/** 重置去重表（校验脚本用）。 */
export function resetLdpassWebhookReplayGuard(): void {
  seenEventIds.clear();
}

function pruneReplayGuard(nowMs: number): void {
  for (const [eventId, expiresAt] of seenEventIds) {
    if (expiresAt > nowMs) {
      break;
    }
    seenEventIds.delete(eventId);
  }

  // Map 按插入顺序迭代，超限时从最旧的事件开始丢弃。
  while (seenEventIds.size >= maximumTrackedEventIds) {
    const oldest = seenEventIds.keys().next();
    if (oldest.done) {
      break;
    }
    seenEventIds.delete(oldest.value);
  }
}
