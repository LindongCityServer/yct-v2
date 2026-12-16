import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { LdpassClientSessionResponse, YctAccountSessionSnapshot } from '@yct/contracts';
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

test('会话仓储支持复核时间、单会话吊销与按用户批量吊销', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-session-'));
  process.env.YCT_SESSION_STORE_PATH = path.join(directory, 'sessions.json');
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

    assert.equal(
      await markYctServerSessionRevalidated(first.id, {
        at: new Date('2026-12-16T04:00:00.000Z'),
      }),
      true,
    );
    assert.equal((await readYctServerSession(first.id))?.revalidatedAt, '2026-12-16T04:00:00.000Z');

    assert.equal(await revokeYctServerSession(second.id), true);
    assert.equal(await readYctServerSession(second.id), undefined);
    assert.ok(await readYctServerSession(first.id));

    assert.equal(await revokeYctServerSessionsForLdpassUser('u1'), 1);
    assert.equal(await readYctServerSession(first.id), undefined);
    assert.ok(await readYctServerSession(other.id));

    // 吊销记录保留在仓储里，便于排查；读取侧过滤，不影响其他用户。
    const persisted = JSON.parse(await readFile(path.join(directory, 'sessions.json'), 'utf8')) as {
      sessions: Array<{ id: string; revokedAt?: string }>;
    };
    const revokedRecord = persisted.sessions.find((item) => item.id === second.id);
    assert.ok(revokedRecord?.revokedAt);
  } finally {
    delete process.env.YCT_SESSION_STORE_PATH;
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
