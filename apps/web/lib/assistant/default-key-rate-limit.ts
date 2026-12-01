export type AssistantDefaultKeyScope = 'chat' | 'suggestions';

interface DefaultKeyLimit {
  windowMs: number;
  maximumRequests: number;
}

interface DefaultKeyBucket {
  count: number;
  resetAt: number;
}

const limits: Record<AssistantDefaultKeyScope, DefaultKeyLimit> = {
  // 站点默认 Key 承担聊天费用，按来源 IP 控制频率；公网部署仍应由反向代理再限流。
  chat: { windowMs: 60_000, maximumRequests: 8 },
  suggestions: { windowMs: 60_000, maximumRequests: 20 },
};

const maximumBuckets = 2000;
const buckets = new Map<string, DefaultKeyBucket>();

/** 进程内限流：访客自带 Key 时不调用，站点默认 Key 按作用域 + 来源 IP 计数。 */
export function consumeAssistantDefaultKeyRateLimit(
  scope: AssistantDefaultKeyScope,
  key: string,
): {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
} {
  const limit = limits[scope];
  const bucketKey = `${scope}:${key}`;
  const now = Date.now();
  if (buckets.size > maximumBuckets) {
    for (const [candidate, bucket] of buckets) {
      if (bucket.resetAt <= now) {
        buckets.delete(candidate);
      }
    }
  }

  const current = buckets.get(bucketKey);
  if (!current || current.resetAt <= now) {
    buckets.set(bucketKey, { count: 1, resetAt: now + limit.windowMs });
    return { allowed: true, remaining: limit.maximumRequests - 1, retryAfterSeconds: 0 };
  }

  if (current.count >= limit.maximumRequests) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }

  current.count += 1;
  return {
    allowed: true,
    remaining: limit.maximumRequests - current.count,
    retryAfterSeconds: 0,
  };
}

/** 校验脚本和单测可以直接重置窗口。 */
export function resetAssistantDefaultKeyRateLimits(): void {
  buckets.clear();
}
