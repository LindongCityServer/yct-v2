import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { LdpassClientSessionResponse, YctAccountSessionSnapshot } from '@yct/contracts';
import type { NextRequest } from 'next/server';
import { isAdminEmergencyRequest } from '../../apps/web/lib/admin-emergency-auth';
import {
  LdpassSessionRevalidationTimeoutError,
  decideSessionRevalidation,
  evaluateLdpassSessionRevalidation,
  isRevalidationFresh,
  ldpassSessionRevalidationTimeoutMs,
  ldpassSessionRevalidationTtlSeconds,
  withLdpassRevalidationTimeout,
} from '../../apps/web/lib/ldpass-session-revalidation';
import { revokeSessionsForLdpassUserWithAudit } from '../../apps/web/lib/session-admin';
import { revalidateSensitiveLdpassSession } from '../../apps/web/lib/user-auth';
import {
  createYctServerSession,
  markYctServerSessionRevalidated,
  readYctServerSession,
  readYctServerSessionRevalidatedAt,
  readYctSessionLdpassToken,
  rememberYctSessionLdpassToken,
  resetYctServerSessionRevalidationCache,
  resetYctSessionLdpassTokenCache,
  revokeYctServerSession,
  revokeYctServerSessionsForLdpassUser,
} from '../../apps/web/lib/yct-server-session-store';

const now = new Date('2026-12-16T12:00:00+08:00');

test('未配置临东通或本地管理员不触发回查', () => {
  assert.deepEqual(
    decideSessionRevalidation({
      ldpassConfigured: false,
      localAdmin: false,
      fromEmbeddedCookie: false,
      hasLdpassSessionCookie: false,
    }),
    { action: 'skip', reason: 'not_configured' },
  );
  assert.deepEqual(
    decideSessionRevalidation({
      ldpassConfigured: true,
      localAdmin: true,
      fromEmbeddedCookie: false,
      hasLdpassSessionCookie: false,
    }),
    { action: 'skip', reason: 'local_admin' },
  );
});

test('60 秒内复用复核结果，超过 TTL 重新回查', () => {
  const freshAt = new Date(now.getTime() - (ldpassSessionRevalidationTtlSeconds - 1) * 1000);
  assert.equal(isRevalidationFresh(freshAt.toISOString(), now), true);
  assert.deepEqual(
    decideSessionRevalidation({
      ldpassConfigured: true,
      localAdmin: false,
      fromEmbeddedCookie: false,
      hasLdpassSessionCookie: true,
      revalidatedAt: freshAt.toISOString(),
      now,
    }),
    { action: 'skip', reason: 'fresh' },
  );

  const staleAt = new Date(now.getTime() - ldpassSessionRevalidationTtlSeconds * 1000);
  assert.equal(isRevalidationFresh(staleAt.toISOString(), now), false);
  assert.deepEqual(
    decideSessionRevalidation({
      ldpassConfigured: true,
      localAdmin: false,
      fromEmbeddedCookie: false,
      hasLdpassSessionCookie: true,
      revalidatedAt: staleAt.toISOString(),
      now,
    }),
    { action: 'revalidate' },
  );
});

test('读不到 ldpass_session 时只要求重新登录，不吊销本地会话', () => {
  assert.deepEqual(
    decideSessionRevalidation({
      ldpassConfigured: true,
      localAdmin: false,
      fromEmbeddedCookie: false,
      hasLdpassSessionCookie: false,
    }),
    { action: 'require_reauth', reason: 'ldpass_cookie_missing', embedded: false },
  );
  // 嵌入通道不再静默放行：明确返回可恢复的重新登录提示。
  assert.deepEqual(
    decideSessionRevalidation({
      ldpassConfigured: true,
      localAdmin: false,
      fromEmbeddedCookie: true,
      hasLdpassSessionCookie: false,
    }),
    { action: 'require_reauth', reason: 'ldpass_cookie_missing', embedded: true },
  );
});

test('临东通会话失效或用户不一致时撤销本地会话', () => {
  assert.deepEqual(
    evaluateLdpassSessionRevalidation({ storedLdpassUserId: 'u1', authenticated: false }),
    { action: 'revoke', reason: 'ldpass_session_revoked' },
  );
  assert.deepEqual(
    evaluateLdpassSessionRevalidation({
      storedLdpassUserId: 'u1',
      authenticated: true,
      ldpassUserId: 'u2',
    }),
    { action: 'revoke', reason: 'ldpass_user_mismatch' },
  );
  assert.deepEqual(
    evaluateLdpassSessionRevalidation({
      storedLdpassUserId: 'u1',
      authenticated: true,
      ldpassUserId: 'u1',
    }),
    { action: 'refresh' },
  );
});

test('回查超时会 abort 底层信号，而不只是结束响应', async () => {
  assert.ok(ldpassSessionRevalidationTimeoutMs <= 3_000);
  let observedSignal: AbortSignal | undefined;
  await assert.rejects(
    withLdpassRevalidationTimeout((signal) => {
      observedSignal = signal;
      return new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
      });
    }, 10),
    (error: unknown) => error instanceof LdpassSessionRevalidationTimeoutError,
  );
  assert.equal(observedSignal?.aborted, true);
  assert.equal(
    await withLdpassRevalidationTimeout((signal) => {
      assert.equal(signal.aborted, false);
      return Promise.resolve('ok');
    }, 50),
    'ok',
  );
});

test('复核时间与会话令牌都只存内存，会话文件 0600 且不含令牌', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-session-'));
  const storePath = path.join(directory, 'sessions.json');
  process.env.YCT_SESSION_STORE_PATH = storePath;
  try {
    const first = await createYctServerSession({
      ldpassSession: buildLdpassSession('u1'),
      snapshot: buildSnapshot('u1'),
    });
    const second = await createYctServerSession({
      ldpassSession: buildLdpassSession('u1'),
      snapshot: buildSnapshot('u1'),
    });
    const other = await createYctServerSession({
      ldpassSession: buildLdpassSession('u2'),
      snapshot: buildSnapshot('u2'),
    });

    rememberYctSessionLdpassToken(first.id, 'ldpass-token-1', first.expiresAt);
    assert.equal(readYctSessionLdpassToken(first.id), 'ldpass-token-1');
    const beforeMark = await readFile(storePath, 'utf8');
    assert.equal(beforeMark.includes('ldpass-token-1'), false);
    assert.equal(beforeMark.includes('ldpassSessionToken'), false);
    assert.equal((await stat(storePath)).mode & 0o777, 0o600);

    const at = new Date();
    assert.equal(markYctServerSessionRevalidated(first.id, { at }), true);
    assert.equal(readYctServerSessionRevalidatedAt(first.id), at.toISOString());
    // 复核只写内存：会话文件内容保持不变，避免 5000 会话时全量重写。
    assert.equal(await readFile(storePath, 'utf8'), beforeMark);

    assert.equal(await revokeYctServerSession(second.id), true);
    assert.equal(await readYctServerSession(second.id), undefined);

    // 吊销后令牌与复核缓存立即失效。
    assert.equal(readYctSessionLdpassToken(first.id), 'ldpass-token-1');
    assert.equal(await revokeYctServerSessionsForLdpassUser('u1'), 1);
    assert.equal(readYctSessionLdpassToken(first.id), undefined);
    assert.equal(readYctServerSessionRevalidatedAt(first.id), undefined);
    assert.equal(await readYctServerSession(first.id), undefined);
    assert.ok(await readYctServerSession(other.id));

    // 吊销记录保留在仓储里，便于排查；读取侧过滤，不影响其他用户。
    const persisted = JSON.parse(await readFile(storePath, 'utf8')) as {
      sessions: Array<{ id: string; revokedAt?: string; revalidatedAt?: string }>;
    };
    assert.ok(persisted.sessions.find((item) => item.id === second.id)?.revokedAt);
    assert.equal(
      persisted.sessions.some((item) => item.revalidatedAt),
      false,
    );
  } finally {
    delete process.env.YCT_SESSION_STORE_PATH;
    resetYctServerSessionRevalidationCache();
    resetYctSessionLdpassTokenCache();
    await rm(directory, { recursive: true, force: true });
  }
});

test('早期明文令牌文件读入即剥离，下次写入彻底移除', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-session-legacy-token-'));
  const storePath = path.join(directory, 'sessions.json');
  process.env.YCT_SESSION_STORE_PATH = storePath;
  try {
    const expiresAt = new Date(now.getTime() + 86_400_000).toISOString();
    await writeFile(
      storePath,
      JSON.stringify({
        version: 1,
        sessions: [
          {
            id: 'legacy-session',
            createdAt: now.toISOString(),
            expiresAt,
            ldpassSessionToken: 'legacy-plaintext-token',
            ldpassSession: buildLdpassSession('u1'),
            snapshot: buildSnapshot('u1'),
          },
        ],
      }),
      'utf8',
    );

    const session = await readYctServerSession('legacy-session');
    assert.ok(session);
    assert.equal('ldpassSessionToken' in (session as object), false);

    await revokeYctServerSession('legacy-session');
    assert.equal((await readFile(storePath, 'utf8')).includes('legacy-plaintext-token'), false);
  } finally {
    delete process.env.YCT_SESSION_STORE_PATH;
    await rm(directory, { recursive: true, force: true });
  }
});

test('嵌入通道没有浏览器 Cookie 时用内存令牌完成复核', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-embed-revalidation-'));
  process.env.YCT_SESSION_STORE_PATH = path.join(directory, 'sessions.json');
  process.env.YCT_EVENT_OUTBOX_STORE_PATH = path.join(directory, 'events.json');
  const originalFetch = globalThis.fetch;
  try {
    const session = await createYctServerSession({
      ldpassSession: buildLdpassSession('u1'),
      snapshot: buildSnapshot('u1'),
    });
    rememberYctSessionLdpassToken(session.id, 'token-from-login', session.expiresAt);
    const request = createRequestWithoutCookies();
    let capturedCookieHeader: string | undefined;
    globalThis.fetch = (async (_input, init) => {
      capturedCookieHeader = new Headers(init?.headers).get('cookie') ?? undefined;
      return Response.json({
        authenticated: true,
        user: { id: 'u1', username: 'user-u1', status: 'Active' },
      });
    }) as typeof fetch;

    createLdpassEnv();
    assert.equal(await revalidateWith({ request, session, embedded: true }), null);
    assert.equal(capturedCookieHeader, 'ldpass_session=token-from-login');

    // ldpass 明确判失效时仍然吊销，并返回不可恢复的 session_revoked。
    globalThis.fetch = (async () => Response.json({ authenticated: false })) as typeof fetch;
    const revoked = await revalidateWith({ request, session, embedded: true });
    assert.equal(revoked?.status, 401);
    assert.equal(await readYctServerSession(session.id), undefined);
    assert.equal(readYctSessionLdpassToken(session.id), undefined);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.LDPASS_BASE_URL;
    delete process.env.LDPASS_CLIENT_ID;
    delete process.env.YCT_SESSION_STORE_PATH;
    delete process.env.YCT_EVENT_OUTBOX_STORE_PATH;
    resetYctServerSessionRevalidationCache();
    resetYctSessionLdpassTokenCache();
    await rm(directory, { recursive: true, force: true });
  }
});

test('回查授权矩阵：未认证/用户不一致/超时/网络失败', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-revalidation-matrix-'));
  process.env.YCT_SESSION_STORE_PATH = path.join(directory, 'sessions.json');
  process.env.YCT_EVENT_OUTBOX_STORE_PATH = path.join(directory, 'events.json');
  const originalFetch = globalThis.fetch;
  createLdpassEnv();
  try {
    // 未认证 → 401 并吊销。
    const unauth = await createYctServerSession({
      ldpassSession: buildLdpassSession('u1'),
      snapshot: buildSnapshot('u1'),
    });
    globalThis.fetch = (async () => Response.json({ authenticated: false })) as typeof fetch;
    const unauthResponse = await revalidateWith({
      request: createRequestWithCookie('ldpass_session=browser-token'),
      session: unauth,
      embedded: false,
    });
    assert.equal(unauthResponse?.status, 401);
    assert.equal((await unauthResponse?.json())?.error, 'session_revoked');

    // 用户不一致 → 401 并吊销。
    const mismatch = await createYctServerSession({
      ldpassSession: buildLdpassSession('u1'),
      snapshot: buildSnapshot('u1'),
    });
    globalThis.fetch = (async () =>
      Response.json({
        authenticated: true,
        user: { id: 'u2', username: 'user-u2', status: 'Active' },
      })) as typeof fetch;
    const mismatchResponse = await revalidateWith({
      request: createRequestWithCookie('ldpass_session=browser-token'),
      session: mismatch,
      embedded: false,
    });
    assert.equal(mismatchResponse?.status, 401);
    assert.equal((await mismatchResponse?.json())?.error, 'session_revoked');

    // 回查超时 → 503，且底层信号被 abort。
    const timeoutSession = await createYctServerSession({
      ldpassSession: buildLdpassSession('u1'),
      snapshot: buildSnapshot('u1'),
    });
    let aborted = false;
    globalThis.fetch = ((_input, init) => {
      const signal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(signal.reason as Error);
          },
          { once: true },
        );
      });
    }) as typeof fetch;
    const timeoutResponse = await revalidateWith({
      request: createRequestWithCookie('ldpass_session=browser-token'),
      session: timeoutSession,
      embedded: false,
      timeoutMs: 10,
    });
    assert.equal(timeoutResponse?.status, 503);
    assert.equal((await timeoutResponse?.json())?.error, 'session_revalidation_timeout');
    assert.equal(aborted, true);

    // 网络失败 → 503，不放行敏感写。
    const networkSession = await createYctServerSession({
      ldpassSession: buildLdpassSession('u1'),
      snapshot: buildSnapshot('u1'),
    });
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const networkResponse = await revalidateWith({
      request: createRequestWithCookie('ldpass_session=browser-token'),
      session: networkSession,
      embedded: false,
    });
    assert.equal(networkResponse?.status, 503);
    assert.equal((await networkResponse?.json())?.error, 'session_revalidation_unavailable');
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.LDPASS_BASE_URL;
    delete process.env.LDPASS_CLIENT_ID;
    delete process.env.YCT_SESSION_STORE_PATH;
    delete process.env.YCT_EVENT_OUTBOX_STORE_PATH;
    resetYctServerSessionRevalidationCache();
    await rm(directory, { recursive: true, force: true });
  }
});

test('复核缓存与令牌缓存有上限，超出后淘汰最旧条目', () => {
  resetYctServerSessionRevalidationCache();
  resetYctSessionLdpassTokenCache();
  for (let index = 0; index < 10_050; index += 1) {
    markYctServerSessionRevalidated(`cap-session-${index}`);
  }
  // 上限 10000：最早的条目应被淘汰，最新条目仍可读。
  assert.equal(readYctServerSessionRevalidatedAt('cap-session-0'), undefined);
  assert.ok(readYctServerSessionRevalidatedAt('cap-session-10049'));

  for (let index = 0; index < 10_050; index += 1) {
    rememberYctSessionLdpassToken(
      `cap-token-${index}`,
      `token-${index}`,
      new Date(Date.now() + 86_400_000).toISOString(),
    );
  }
  assert.equal(readYctSessionLdpassToken('cap-token-0'), undefined);
  assert.equal(readYctSessionLdpassToken('cap-token-10049'), 'token-10049');
  resetYctServerSessionRevalidationCache();
  resetYctSessionLdpassTokenCache();
});

test('批量吊销为每个会话写审计事件', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-session-audit-'));
  const eventPath = path.join(directory, 'events.json');
  process.env.YCT_SESSION_STORE_PATH = path.join(directory, 'sessions.json');
  process.env.YCT_EVENT_OUTBOX_STORE_PATH = eventPath;
  try {
    await createYctServerSession({
      ldpassSession: buildLdpassSession('audit-user'),
      snapshot: buildSnapshot('audit-user'),
    });
    await createYctServerSession({
      ldpassSession: buildLdpassSession('audit-user'),
      snapshot: buildSnapshot('audit-user'),
    });

    const revoked = await revokeSessionsForLdpassUserWithAudit({
      ldpassUserId: 'audit-user',
      actor: 'admin:test',
    });
    assert.equal(revoked, 2);

    const events = JSON.parse(await readFile(eventPath, 'utf8')) as {
      records: Array<{ event: { type: string; payload: { ldpassUserId?: string } } }>;
    };
    const endedEvents = events.records.filter((record) => record.event.type === 'YctSessionEnded');
    assert.equal(endedEvents.length, 2);
    assert.equal(
      endedEvents.every((record) => record.event.payload.ldpassUserId === 'audit-user'),
      true,
    );
  } finally {
    delete process.env.YCT_SESSION_STORE_PATH;
    delete process.env.YCT_EVENT_OUTBOX_STORE_PATH;
    resetYctServerSessionRevalidationCache();
    await rm(directory, { recursive: true, force: true });
  }
});

test('应急吊销令牌只接受显式配置且常量时间比较', () => {
  delete process.env.YCT_ADMIN_EMERGENCY_TOKEN;
  assert.equal(isAdminEmergencyRequest(createEmergencyRequest('anything')), false);

  process.env.YCT_ADMIN_EMERGENCY_TOKEN = 'emergency-secret';
  try {
    assert.equal(isAdminEmergencyRequest(createEmergencyRequest('emergency-secret')), true);
    assert.equal(isAdminEmergencyRequest(createEmergencyRequest('wrong-secret')), false);
    assert.equal(isAdminEmergencyRequest(createEmergencyRequest('')), false);
  } finally {
    delete process.env.YCT_ADMIN_EMERGENCY_TOKEN;
  }
});

function createLdpassEnv(): { baseUrl: string; clientId: string } {
  process.env.LDPASS_BASE_URL = 'https://ldpass.example.test';
  process.env.LDPASS_CLIENT_ID = 'yct-test';
  return { baseUrl: 'https://ldpass.example.test', clientId: 'yct-test' };
}

async function revalidateWith(input: {
  request: NextRequest;
  session: Awaited<ReturnType<typeof createYctServerSession>>;
  embedded: boolean;
  timeoutMs?: number;
}) {
  resetYctServerSessionRevalidationCache();
  return revalidateSensitiveLdpassSession({
    request: input.request,
    sessionId: input.session.id,
    serverSession: input.session,
    fromEmbeddedCookie: input.embedded,
    timeoutMs: input.timeoutMs,
  });
}

function createRequestWithoutCookies(): NextRequest {
  return {
    cookies: { get: () => undefined },
    headers: new Headers(),
  } as unknown as NextRequest;
}

function createRequestWithCookie(cookie: string): NextRequest {
  const [name, value] = cookie.split('=');
  return {
    cookies: {
      get: (key: string) => (key === name ? { name, value } : undefined),
    },
    headers: new Headers(),
  } as unknown as NextRequest;
}

function createEmergencyRequest(token: string): NextRequest {
  return {
    headers: new Headers(token ? { 'x-yct-admin-emergency-token': token } : undefined),
  } as unknown as NextRequest;
}

function buildLdpassSession(userId: string): LdpassClientSessionResponse {
  return {
    authenticated: true,
    user: {
      id: userId,
      username: `user-${userId}`,
      email: `${userId}@example.test`,
      role: 'user',
      status: 'Active',
      serverAccountVerified: true,
    },
  };
}

function buildSnapshot(userId: string): YctAccountSessionSnapshot {
  return {
    authenticated: true,
    linkedAt: now.toISOString(),
    user: {
      ldpassUserId: userId,
      username: `user-${userId}`,
      status: 'Active',
      serverAccountVerified: true,
    },
  };
}
