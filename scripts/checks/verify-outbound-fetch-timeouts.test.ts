/**
 * #72 外部 HTTP 调用的超时与重试预算回归校验。
 *
 * 运行：pnpm outbound:http:check
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { LdpassIdentityProvider } from '../../packages/adapters/src/ldpass-provider';
import { fetchTextWithRetry } from '../../apps/web/lib/outbound-fetch';

function hangingFetch(onSignal?: (signal: AbortSignal | null | undefined) => void): typeof fetch {
  return (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      onSignal?.(signal);
      signal?.addEventListener('abort', () => {
        const error = new Error('The operation was aborted due to timeout');
        error.name = 'TimeoutError';
        reject(error);
      });
    });
}

/**
 * `AbortSignal.timeout` 的定时器是 unref 的：测试里没有其他活动句柄时事件循环会先结束，
 * 导致挂起的 Promise 永远不会被中断。这里用一个真实定时器让事件循环保持存活。
 */
async function withKeepAlive<T>(run: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => undefined, 10);
  try {
    return await run();
  } finally {
    clearInterval(timer);
  }
}

test('首次成功直接返回，不重试', async () => {
  let calls = 0;
  const result = await fetchTextWithRetry('https://example.test/flights', {
    attempts: 3,
    attemptTimeoutMs: 1_000,
    totalBudgetMs: 5_000,
    fetchImpl: (async () => {
      calls += 1;
      return new Response('ok');
    }) as typeof fetch,
  });
  assert.equal(result.ok, true);
  assert.equal(calls, 1);
  if (result.ok) {
    assert.equal(result.text, 'ok');
    assert.equal(result.attempts, 1);
  }
});

test('5xx 按指数退避重试，恢复后返回内容', async () => {
  let calls = 0;
  const backoffs: number[] = [];
  const result = await fetchTextWithRetry('https://example.test/flights', {
    attempts: 3,
    attemptTimeoutMs: 1_000,
    totalBudgetMs: 5_000,
    backoffBaseMs: 10,
    sleep: async (ms) => {
      backoffs.push(ms);
    },
    fetchImpl: (async () => {
      calls += 1;
      return calls < 3 ? new Response('boom', { status: 503 }) : new Response('ok');
    }) as typeof fetch,
  });
  assert.equal(result.ok, true);
  assert.equal(calls, 3);
  assert.deepEqual(backoffs, [10, 20]);
});

test('4xx 不重试，避免放大上游错误', async () => {
  let calls = 0;
  const result = await fetchTextWithRetry('https://example.test/flights', {
    attempts: 3,
    attemptTimeoutMs: 1_000,
    totalBudgetMs: 5_000,
    fetchImpl: (async () => {
      calls += 1;
      return new Response('missing', { status: 404 });
    }) as typeof fetch,
  });
  assert.equal(result.ok, false);
  assert.equal(calls, 1);
  if (!result.ok) {
    assert.equal(result.attempts, 1);
    assert.match(result.message, /404/);
  }
});

test('上游无响应时按单次超时中断，并在总预算内结束', async () => {
  const startedAt = Date.now();
  const result = await withKeepAlive(() =>
    fetchTextWithRetry('https://example.test/flights', {
      attempts: 3,
      attemptTimeoutMs: 20,
      totalBudgetMs: 120,
      backoffBaseMs: 1,
      sleep: async () => undefined,
      fetchImpl: hangingFetch(),
    }),
  );
  const elapsedMs = Date.now() - startedAt;
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.timedOut, true);
    assert.match(result.message, /未响应|超时/);
  }
  assert.ok(elapsedMs < 1_000, `总耗时 ${elapsedMs} ms 应远小于预算上限`);
});

test('总预算耗尽后不再发起新尝试', async () => {
  let calls = 0;
  const result = await fetchTextWithRetry('https://example.test/flights', {
    attempts: 5,
    attemptTimeoutMs: 5_000,
    totalBudgetMs: 0,
    fetchImpl: (async () => {
      calls += 1;
      return new Response('ok');
    }) as typeof fetch,
  });
  assert.equal(result.ok, false);
  assert.equal(calls, 0);
});

test('临东通会话读取带 AbortSignal 超时', async () => {
  const originalFetch = globalThis.fetch;
  let observedSignal: AbortSignal | null | undefined;
  globalThis.fetch = hangingFetch((signal) => {
    observedSignal = signal;
  });
  try {
    const provider = new LdpassIdentityProvider({
      baseUrl: 'https://ldpass.test',
      clientId: 'yuchengtong',
      fetchTimeoutMs: 20,
    });
    await assert.rejects(
      withKeepAlive(() => provider.readClientSession({ clientId: 'yuchengtong' })),
      (error: unknown) => error instanceof Error && error.name === 'TimeoutError',
    );
    assert.ok(observedSignal instanceof AbortSignal);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
