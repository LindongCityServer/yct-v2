import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LdpassClientSessionResponse, YctAccountSessionSnapshot } from '@yct/contracts';
import { readRuntimeConfig } from './runtime-config';
import { yctSessionMaxAgeSeconds } from './yct-session';

export interface StoredYctServerSession {
  id: string;
  createdAt: string;
  expiresAt: string;
  /** 最近一次敏感操作复核通过的时间；用短 TTL 复用，避免每次写都回查临东通。 */
  revalidatedAt?: string;
  /** 管理端主动吊销或复核发现临东通会话失效的时间；有值即视为不可用。 */
  revokedAt?: string;
  ldpassSession: LdpassClientSessionResponse;
  snapshot: YctAccountSessionSnapshot;
}

interface YctServerSessionStoreSnapshot {
  version: 1;
  sessions: StoredYctServerSession[];
}

const emptySnapshot: YctServerSessionStoreSnapshot = {
  version: 1,
  sessions: [],
};

let mutationQueue: Promise<void> = Promise.resolve();

export async function createYctServerSession(input: {
  ldpassSession: LdpassClientSessionResponse;
  snapshot: YctAccountSessionSnapshot;
}): Promise<StoredYctServerSession> {
  return mutateStore((store, now) => {
    const createdAt = now.toISOString();
    const session: StoredYctServerSession = {
      id: randomBytes(32).toString('base64url'),
      createdAt,
      expiresAt: new Date(now.getTime() + yctSessionMaxAgeSeconds * 1000).toISOString(),
      ldpassSession: input.ldpassSession,
      snapshot: input.snapshot,
    };
    return {
      result: session,
      snapshot: {
        version: 1,
        sessions: [...store.sessions.filter((item) => !isExpired(item, now)), session],
      },
    };
  });
}

export async function readYctServerSession(
  sessionId: string | undefined,
): Promise<StoredYctServerSession | undefined> {
  const normalizedSessionId = sessionId?.trim();
  if (!normalizedSessionId) {
    return undefined;
  }

  const now = new Date();
  const snapshot = await readStoreSnapshot();
  const session = snapshot.sessions.find((item) => item.id === normalizedSessionId);
  return session && !isExpired(session, now) && !isYctServerSessionRevoked(session)
    ? session
    : undefined;
}

export function isYctServerSessionRevoked(session: StoredYctServerSession): boolean {
  return Boolean(session.revokedAt);
}

/**
 * 标记一次敏感操作复核通过。
 *
 * 只更新最后一层内存队列中的快照；进程重启后 TTL 重新计算，
 * 下一个敏感操作会再回查一次临东通，失败成本可以接受。
 */
export async function markYctServerSessionRevalidated(
  sessionId: string | undefined,
  options: { at?: Date } = {},
): Promise<boolean> {
  const normalizedSessionId = sessionId?.trim();
  if (!normalizedSessionId) {
    return false;
  }

  return mutateStore((store, now) => {
    let matched = false;
    const sessions = store.sessions
      .filter((item) => !isExpired(item, now))
      .map((item) => {
        if (item.id !== normalizedSessionId || item.revokedAt) {
          return item;
        }
        matched = true;
        return { ...item, revalidatedAt: (options.at ?? now).toISOString() };
      });

    return {
      result: matched,
      snapshot: { version: 1, sessions },
    };
  });
}

/** 吊销单个会话；返回是否确实命中了一个可用会话。 */
export async function revokeYctServerSession(
  sessionId: string | undefined,
  options: { at?: Date } = {},
): Promise<boolean> {
  const normalizedSessionId = sessionId?.trim();
  if (!normalizedSessionId) {
    return false;
  }

  return mutateStore((store, now) => {
    let matched = false;
    const revokedAt = (options.at ?? now).toISOString();
    const sessions = store.sessions
      .filter((item) => !isExpired(item, now))
      .map((item) => {
        if (item.id !== normalizedSessionId || item.revokedAt) {
          return item;
        }
        matched = true;
        return { ...item, revokedAt };
      });

    return {
      result: matched,
      snapshot: { version: 1, sessions },
    };
  });
}

/** 吊销某个临东通用户的全部本地会话，返回命中数量。 */
export async function revokeYctServerSessionsForLdpassUser(
  ldpassUserId: string | undefined,
  options: { at?: Date } = {},
): Promise<number> {
  const normalizedUserId = ldpassUserId?.trim();
  if (!normalizedUserId) {
    return 0;
  }

  return mutateStore((store, now) => {
    let revokedCount = 0;
    const revokedAt = (options.at ?? now).toISOString();
    const sessions = store.sessions
      .filter((item) => !isExpired(item, now))
      .map((item) => {
        if (item.revokedAt || item.ldpassSession.user?.id !== normalizedUserId) {
          return item;
        }
        revokedCount += 1;
        return { ...item, revokedAt };
      });

    return {
      result: revokedCount,
      snapshot: { version: 1, sessions },
    };
  });
}

export async function deleteYctServerSession(sessionId: string | undefined): Promise<void> {
  const normalizedSessionId = sessionId?.trim();
  if (!normalizedSessionId) {
    return;
  }

  await mutateStore((store, now) => ({
    result: undefined,
    snapshot: {
      version: 1,
      sessions: store.sessions.filter(
        (item) => item.id !== normalizedSessionId && !isExpired(item, now),
      ),
    },
  }));
}

async function mutateStore<TResult>(
  mutation: (
    snapshot: YctServerSessionStoreSnapshot,
    now: Date,
  ) => { result: TResult; snapshot: YctServerSessionStoreSnapshot },
): Promise<TResult> {
  const operation = mutationQueue.then(async () => {
    const current = await readStoreSnapshot();
    const next = mutation(current, new Date());
    await writeStoreSnapshot(next.snapshot);
    return next.result;
  });
  mutationQueue = operation.then(
    () => undefined,
    () => undefined,
  );
  return operation;
}

async function readStoreSnapshot(): Promise<YctServerSessionStoreSnapshot> {
  try {
    const source = await readFile(resolveStorePath(), 'utf8');
    const parsed = JSON.parse(source) as Partial<YctServerSessionStoreSnapshot>;
    return {
      version: 1,
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
    };
  } catch {
    return emptySnapshot;
  }
}

async function writeStoreSnapshot(snapshot: YctServerSessionStoreSnapshot): Promise<void> {
  const storePath = resolveStorePath();
  await mkdir(path.dirname(storePath), { recursive: true });
  await writeFile(storePath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
}

function resolveStorePath(): string {
  const configuredPath = readRuntimeConfig().yctSessionStorePath;
  return path.isAbsolute(configuredPath)
    ? configuredPath
    : path.join(/*turbopackIgnore: true*/ process.cwd(), configuredPath);
}

function isExpired(session: StoredYctServerSession, now: Date): boolean {
  const expiresAt = Date.parse(session.expiresAt);
  return !Number.isFinite(expiresAt) || expiresAt <= now.getTime();
}
