/**
 * 内部请求（内部任务令牌 / 乘车设备网关）的重放防护。
 *
 * 只校验令牌无法阻止被截获的请求反复重放，因此要求调用方额外携带
 * 时间戳与一次性 nonce：
 * - 时间戳必须落在服务端时间的窗口内（默认 5 分钟）；
 * - 同一 scope 下的 nonce 在窗口期内只接受一次。
 *
 * nonce 去重表放在进程内存里：本仓当前是单实例部署（JSON 仓储同样只支持单实例），
 * 多实例负载均衡前需要把去重表换成共享存储。
 */

export const internalRequestReplayWindowSeconds = 5 * 60;

const maximumRememberedNonceCount = 5000;
const maximumNonceLength = 200;

/** key = `${scope}:${nonce}`，value = 可清理的时间戳（毫秒）。 */
const rememberedNonces = new Map<string, number>();

export type ReplayGuardFailureReason =
  | 'missing_timestamp'
  | 'invalid_timestamp'
  | 'timestamp_out_of_window'
  | 'missing_nonce'
  | 'invalid_nonce'
  | 'nonce_replayed';

export type ReplayGuardResult = { ok: true } | { ok: false; reason: ReplayGuardFailureReason };

export function checkInternalRequestReplay(input: {
  scope: string;
  timestamp: string | undefined;
  nonce: string | undefined;
  now?: Date;
  windowSeconds?: number;
}): ReplayGuardResult {
  const rawTimestamp = input.timestamp?.trim();
  if (!rawTimestamp) {
    return { ok: false, reason: 'missing_timestamp' };
  }

  const rawNonce = input.nonce?.trim();
  if (!rawNonce) {
    return { ok: false, reason: 'missing_nonce' };
  }
  if (rawNonce.length > maximumNonceLength) {
    return { ok: false, reason: 'invalid_nonce' };
  }

  const timestamp = parseReplayTimestamp(rawTimestamp);
  if (timestamp === undefined) {
    return { ok: false, reason: 'invalid_timestamp' };
  }

  const now = (input.now ?? new Date()).getTime();
  const windowMs = (input.windowSeconds ?? internalRequestReplayWindowSeconds) * 1000;
  if (Math.abs(now - timestamp) > windowMs) {
    return { ok: false, reason: 'timestamp_out_of_window' };
  }

  const key = `${input.scope}\u0000${rawNonce}`;
  pruneExpiredNonces(now);
  if (rememberedNonces.has(key)) {
    return { ok: false, reason: 'nonce_replayed' };
  }

  rememberedNonces.set(key, now + windowMs);
  evictOverflowNonces();
  return { ok: true };
}

/** 仅测试用：清空进程内 nonce 去重表。 */
export function resetReplayGuardForTests(): void {
  rememberedNonces.clear();
}

/** 兼容 Unix 秒、Unix 毫秒与 ISO 时间三种写法。 */
function parseReplayTimestamp(value: string): number | undefined {
  if (/^\d+$/.test(value)) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      return undefined;
    }
    // 小于 1e12 视为秒级时间戳（1e12 ms ≈ 2001-09）。
    return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
  }

  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function pruneExpiredNonces(now: number): void {
  for (const [key, expiresAt] of rememberedNonces) {
    if (expiresAt <= now) {
      rememberedNonces.delete(key);
    }
  }
}

function evictOverflowNonces(): void {
  // Map 保持插入顺序，超限时从最早写入的 nonce 开始淘汰。
  while (rememberedNonces.size > maximumRememberedNonceCount) {
    const oldestKey = rememberedNonces.keys().next().value;
    if (oldestKey === undefined) {
      return;
    }
    rememberedNonces.delete(oldestKey);
  }
}
