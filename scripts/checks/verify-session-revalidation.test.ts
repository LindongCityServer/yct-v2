import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { LdpassClientSessionResponse, YctAccountSessionSnapshot } from '@yct/contracts';
import type { NextRequest } from 'next/server';
import { revalidateSensitiveLdpassSession } from '../../apps/web/lib/user-auth';
import {
  LdpassSessionRevalidationTimeoutError,
  decideSessionRevalidation,
  evaluateLdpassSessionRevalidation,
  isRevalidationFresh,
  ldpassSessionRevalidationTimeoutMs,
  ldpassSessionRevalidationTtlSeconds,
  withLdpassRevalidationTimeout,
} from '../../apps/web/lib/ldpass-session-revalidation';
import {
  createYctServerSession,
  markYctServerSessionRevalidated,
  readYctServerSession,
  readYctServerSessionRevalidatedAt,
  resetYctServerSessionRevalidationCache,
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
    evaluateLdpassSessionRevalidation({
      storedLdpassUserId: 'u1',
      authenticated: false,
    }),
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

test('回查临东通超时在 3 秒内失败，避免 ldpass 挂起拖住敏感请求', async () => {
  assert.ok(ldpassSessionRevalidationTimeoutMs <= 3_000);
  await assert.rejects(
    withLdpassRevalidationTimeout(new Promise<never>(() => undefined), 5),
    (error: unknown) => error instanceof LdpassSessionRevalidationTimeoutError,
  );
  assert.equal(await withLdpassRevalidationTimeout(Promise.resolve('ok'), 50), 'ok');
});

test('复核时间只存内存、不重写会话 JSON；会话令牌可供嵌入复核', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-session-'));
  const storePath = path.join(directory, 'sessions.json');
  process.env.YCT_SESSION_STORE_PATH = storePath;
  try {
    const first = await createYctServerSession({
      ldpassSession: buildLdpassSession('u1'),
      snapshot: buildSnapshot('u1'),
      ldpassSessionToken: 'ldpass-token-1',
    });
    const second = await createYctServerSession({
      ldpassSession: buildLdpassSession('u1'),
      snapshot: buildSnapshot('u1'),
    });
    const other = await createYctServerSession({
      ldpassSession: buildLdpassSession('u2'),
      snapshot: buildSnapshot('u2'),
    });

    assert.equal((await readYctServerSession(first.id))?.ldpassSessionToken, 'ldpass-token-1');
    const beforeMark = await readFile(storePath, 'utf8');

    assert.equal(
      markYctServerSessionRevalidated(first.id, {
        at: new Date('2026-12-16T04:00:00.000Z'),
      }),
      true,
    );
    assert.equal(readYctServerSessionRevalidatedAt(first.id), '2026-12-16T04:00:00.000Z');
    // 复核只写内存：会话文件内容保持不变，避免 5000 会话时全量重写。
    assert.equal(await readFile(storePath, 'utf8'), beforeMark);
    assert.equal((await readYctServerSession(first.id))?.revalidatedAt, undefined);

    assert.equal(await revokeYctServerSession(second.id), true);
    assert.equal(await readYctServerSession(second.id), undefined);
    assert.ok(await readYctServerSession(first.id));

    assert.equal(await revokeYctServerSessionsForLdpassUser('u1'), 1);
    assert.equal(await readYctServerSession(first.id), undefined);
    assert.ok(await readYctServerSession(other.id));
    assert.equal(readYctServerSessionRevalidatedAt(first.id), undefined);

    // 吊销记录保留在仓储里，便于排查；读取侧过滤，不影响其他用户。
    const persisted = JSON.parse(await readFile(storePath, 'utf8')) as {
      sessions: Array<{ id: string; revokedAt?: string; revalidatedAt?: string }>;
    };
    const revokedRecord = persisted.sessions.find((item) => item.id === second.id);
    assert.ok(revokedRecord?.revokedAt);
    assert.equal(
      persisted.sessions.some((item) => item.revalidatedAt),
      false,
    );
  } finally {
    delete process.env.YCT_SESSION_STORE_PATH;
    delete process.env.YCT_EVENT_OUTBOX_STORE_PATH;
    resetYctServerSessionRevalidationCache();
    await rm(directory, { recursive: true, force: true });
  }
});

test('旧格式会话（无 revokedAt / revalidatedAt）仍可读取', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-session-legacy-'));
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
            ldpassSession: buildLdpassSession('u1'),
            snapshot: buildSnapshot('u1'),
          },
        ],
      }),
      'utf8',
    );

    const session = await readYctServerSession('legacy-session');
    assert.ok(session);
    assert.equal(session?.revokedAt, undefined);
    assert.equal(session?.revalidatedAt, undefined);
  } finally {
    delete process.env.YCT_SESSION_STORE_PATH;
    await rm(directory, { recursive: true, force: true });
  }
});

test('嵌入通道没有浏览器 Cookie 时用服务端抄存令牌完成复核', async () => {
  process.env.LDPASS_BASE_URL = 'https://ldpass.example.test';
  process.env.LDPASS_CLIENT_ID = 'yct-test';
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-embed-revalidation-'));
  process.env.YCT_SESSION_STORE_PATH = path.join(directory, 'sessions.json');
  process.env.YCT_EVENT_OUTBOX_STORE_PATH = path.join(directory, 'events.json');
  const originalFetch = globalThis.fetch;
  try {
    const session = await createYctServerSession({
      ldpassSession: buildLdpassSession('u1'),
      snapshot: buildSnapshot('u1'),
      ldpassSessionToken: 'token-from-login',
    });
    // 等价环境：模拟跨站 iframe 请求，浏览器不带任何 ldpass_session Cookie。
    const request = createRequestWithoutCookies();
    let capturedCookieHeader: string | undefined;
    globalThis.fetch = (async (_input, init) => {
      capturedCookieHeader = new Headers(init?.headers).get('cookie') ?? undefined;
      return new Response(
        JSON.stringify({
          authenticated: true,
          user: { id: 'u1', username: 'user-u1', status: 'Active' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const rejected = await revalidateSensitiveLdpassSession({
      request,
      sessionId: session.id,
      serverSession: session,
      fromEmbeddedCookie: true,
    });
    assert.equal(rejected, null);
    assert.equal(capturedCookieHeader, 'ldpass_session=token-from-login');

    // ldpass 明确判失效时仍然吊销，并返回不可恢复的 session_revoked。
    resetYctServerSessionRevalidationCache();
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ authenticated: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    const revoked = await revalidateSensitiveLdpassSession({
      request,
      sessionId: session.id,
      serverSession: session,
      fromEmbeddedCookie: true,
    });
    assert.equal(revoked?.status, 401);
    assert.equal(await readYctServerSession(session.id), undefined);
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

function createRequestWithoutCookies(): NextRequest {
  return {
    cookies: { get: () => undefined },
    headers: new Headers(),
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
