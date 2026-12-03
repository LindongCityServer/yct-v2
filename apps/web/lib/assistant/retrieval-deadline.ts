export class AssistantRetrievalTimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(`检索在 ${timeoutMs}ms 后超时`);
    this.name = 'AssistantRetrievalTimeoutError';
  }
}

/**
 * 给单个数据源一个 deadline，同时保留 Promise.allSettled 的结果形态。
 * 超时后不取消底层 I/O，也不等待它，避免慢源拖住首字；迟到的 rejection 已被处理。
 */
export function withDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<PromiseSettledResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = promise.then(
    (value): PromiseFulfilledResult<T> => ({ status: 'fulfilled', value }),
    (reason): PromiseRejectedResult => ({ status: 'rejected', reason }),
  );
  const timeout = new Promise<PromiseRejectedResult>((resolve) => {
    timer = setTimeout(
      () => {
        resolve({
          status: 'rejected',
          reason: new AssistantRetrievalTimeoutError(timeoutMs),
        });
      },
      Math.max(0, timeoutMs),
    );
  });

  return Promise.race([settled, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

export function isRetrievalTimeoutReason(reason: unknown): boolean {
  return reason instanceof AssistantRetrievalTimeoutError;
}
