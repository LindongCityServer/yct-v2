/**
 * 外部 HTTP 读取的统一超时与重试预算。
 *
 * 上游无响应时，裸 `fetch` 会一直挂着，把请求、连接和 Node 进程资源一起占住（issue #72）。
 * 这里把「单次超时 + 重试次数 + 总时限」收在一处：
 *
 * - 每次尝试都带 `AbortSignal.timeout`，单次最多等 `attemptTimeoutMs`；
 * - 重试只针对 5xx 与网络异常，4xx 直接失败，避免把上游故障放大；
 * - 总时限 `totalBudgetMs` 是硬预算，剩余时间不足时不再发起新的尝试；
 * - 退避按 `backoffBaseMs * 2^(n-1)` 递增，且不超过剩余预算。
 */

export interface FetchTextWithRetryOptions {
  /** 最多尝试次数（含首次）。 */
  attempts: number;
  /** 单次尝试的超时时间。 */
  attemptTimeoutMs: number;
  /** 整轮读取的总时限，超出立即失败。 */
  totalBudgetMs: number;
  /** 首次重试的退避时间，默认 160 ms。 */
  backoffBaseMs?: number;
  /** 便于校验脚本注入；默认使用全局 fetch。 */
  fetchImpl?: typeof fetch;
  /** 便于校验脚本注入；默认使用真实时钟。 */
  now?: () => number;
  /** 便于校验脚本注入；默认 `setTimeout` 等待。 */
  sleep?: (ms: number) => Promise<void>;
}

export type FetchTextResult =
  | { ok: true; text: string; attempts: number }
  | { ok: false; message: string; attempts: number; timedOut: boolean };

export async function fetchTextWithRetry(
  url: string,
  options: FetchTextWithRetryOptions,
): Promise<FetchTextResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const backoffBaseMs = options.backoffBaseMs ?? 160;
  const deadline = now() + options.totalBudgetMs;
  let lastMessage = '数据源暂不可用。';
  let timedOut = false;
  let attempts = 0;

  while (attempts < options.attempts) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) {
      timedOut = true;
      break;
    }

    attempts += 1;
    const attemptTimeoutMs = Math.max(1, Math.min(options.attemptTimeoutMs, remainingMs));
    try {
      const response = await fetchImpl(url, {
        cache: 'no-store',
        signal: AbortSignal.timeout(attemptTimeoutMs),
      });
      if (response.ok) {
        return { ok: true, text: await response.text(), attempts };
      }

      lastMessage = `数据源返回 ${response.status}。`;
      if (response.status < 500) {
        break;
      }
    } catch (error) {
      if (isTimeoutError(error)) {
        timedOut = true;
        lastMessage = `数据源在 ${attemptTimeoutMs} ms 内未响应。`;
      } else {
        lastMessage = error instanceof Error ? error.message : '数据源暂不可用。';
      }
    }

    if (attempts >= options.attempts) {
      break;
    }
    const backoffMs = backoffBaseMs * 2 ** (attempts - 1);
    const remainingAfterAttempt = deadline - now();
    if (remainingAfterAttempt <= backoffMs) {
      // 预算不足以再等一次退避，直接结束，避免超出总时限。
      timedOut = timedOut || remainingAfterAttempt <= 0;
      break;
    }
    await sleep(backoffMs);
  }

  return { ok: false, message: lastMessage, attempts, timedOut };
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
