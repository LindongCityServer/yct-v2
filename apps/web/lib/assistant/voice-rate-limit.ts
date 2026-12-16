interface VoiceRateLimitBucket {
  count: number;
  resetAt: number;
}

export type AssistantVoiceRateLimitScope = 'asr' | 'tts';

interface VoiceRateLimitRule {
  windowMs: number;
  maximumRequests: number;
}

const windowMs = 60_000;
// 只在使用站点默认语音 Key 时限流；访客自带 Key 时费用由访客承担。
// ASR 单次调用次数少，保持每分钟 10 次；TTS 在导航页会按句合成，放宽到每分钟 30 次。
const limits: Record<AssistantVoiceRateLimitScope, VoiceRateLimitRule> = {
  asr: { windowMs, maximumRequests: 10 },
  tts: { windowMs, maximumRequests: 30 },
};
const maximumBuckets = 2000;
const buckets = new Map<string, VoiceRateLimitBucket>();

/**
 * 进程内限流：站点默认语音 Key，按作用域 + 来源 IP 计数。
 * - `asr`（默认）：语音识别，每分钟 10 次；
 * - `tts`：语音合成，每分钟 30 次。
 */
export function consumeAssistantVoiceRateLimit(
  key: string,
  scope: AssistantVoiceRateLimitScope = 'asr',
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
  return { allowed: true, remaining: limit.maximumRequests - current.count, retryAfterSeconds: 0 };
}

/** 校验脚本可以直接重置窗口。 */
export function resetAssistantVoiceRateLimit(): void {
  buckets.clear();
}
