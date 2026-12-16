/**
 * #76 H1 压测：复核时间戳落盘 vs 进程内 TTL。
 *
 * 旧实现每次复核都读改写整个会话 JSON；新实现只写内存 Map。
 * 运行：pnpm exec tsx scripts/checks/bench-session-revalidation.ts 5000
 */
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  markYctServerSessionRevalidated,
  resetYctServerSessionRevalidationCache,
} from '../../apps/web/lib/yct-server-session-store';

const sessionCount = Number(process.argv[2] ?? 5000);
const concurrency = 50;

const directory = await mkdtemp(path.join(tmpdir(), 'yct-session-bench-'));
const storePath = path.join(directory, 'sessions.json');
process.env.YCT_SESSION_STORE_PATH = storePath;

try {
  const now = Date.now();
  const sessions = Array.from({ length: sessionCount }, (_, index) => ({
    id: `session-${index}`,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 86_400_000).toISOString(),
    ldpassSession: {
      authenticated: true,
      user: { id: `user-${index}`, username: `user-${index}`, status: 'Active' },
    },
    snapshot: { authenticated: true, user: { ldpassUserId: `user-${index}` } },
  }));
  await writeFile(storePath, JSON.stringify({ version: 1, sessions }), 'utf8');

  const beforeMs = await measurePersistedMark(sessions.map((session) => session.id));
  resetYctServerSessionRevalidationCache();
  const afterMs = await measureMemoryMark(sessions.map((session) => session.id));

  console.log(
    JSON.stringify(
      {
        sessions: sessionCount,
        concurrency,
        before_ms: Math.round(beforeMs),
        after_ms: Number(afterMs.toFixed(2)),
        file_bytes: (await readFile(storePath, 'utf8')).length,
      },
      null,
      2,
    ),
  );
} finally {
  delete process.env.YCT_SESSION_STORE_PATH;
  resetYctServerSessionRevalidationCache();
  await rm(directory, { recursive: true, force: true });
}

/** 旧行为：每次复核都把 revalidatedAt 写回整个 JSON（带进程内队列）。 */
async function measurePersistedMark(sessionIds: string[]): Promise<number> {
  let queue: Promise<void> = Promise.resolve();
  const startedAt = performance.now();
  await Promise.all(
    sessionIds.slice(0, 50).map((sessionId) => {
      const operation = queue.then(() => persistRevalidation(sessionId));
      queue = operation.catch(() => undefined);
      return operation;
    }),
  );
  return performance.now() - startedAt;
}

async function persistRevalidation(sessionId: string): Promise<void> {
  const source = await readFile(storePath, 'utf8');
  const parsed = JSON.parse(source) as {
    sessions: Array<Record<string, unknown> & { id: string }>;
  };
  parsed.sessions = parsed.sessions.map((session) =>
    session.id === sessionId ? { ...session, revalidatedAt: new Date().toISOString() } : session,
  );
  const temporaryPath = `${storePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(parsed), 'utf8');
  await rename(temporaryPath, storePath);
}

function measureMemoryMark(sessionIds: string[]): Promise<number> {
  const startedAt = performance.now();
  for (const sessionId of sessionIds.slice(0, 50)) {
    markYctServerSessionRevalidated(sessionId);
  }
  return Promise.resolve(performance.now() - startedAt);
}
