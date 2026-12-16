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
  /** 管理端主动吊销或复核发现临东通会话失效的时间；有值即视为不可用。 */
  revokedAt?: string;
  /**
   * 登录时从父域 `ldpass_session` Cookie 抄下来的临东通会话令牌。
   *
   * 跨站 iframe 中浏览器不会下发第三方 Cookie，服务端凭它继续回查临东通，
   * 避免嵌入通道的敏感写永久 401。文件只落在服务器 `.yct-data`，不返回给客户端。
   */
  ldpassSessionToken?: string;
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

/**
 * 敏感操作复核结果的进程内 TTL 缓存。
 *
 * 复核每 60 秒最多发生一次；如果把时间戳写回会话 JSON，每次复核都会
 * 全量重写整个文件（5000 会话时 50 并发可到秒级），因此这里只记内存，
 * 不参与会话落盘。进程重启后最多多回查一次，不影响正确性。
 */
const revalidationCache = new Map<string, number>();

export async function createYctServerSession(input: {
  ldpassSession: LdpassClientSessionResponse;
  snapshot: YctAccountSessionSnapshot;
  ldpassSessionToken?: string;
}): Promise<StoredYctServerSession> {
  return mutateStore((store, now) => {
    const createdAt = now.toISOString();
    const session: StoredYctServerSession = {
      id: randomBytes(32).toString('base64url'),
      createdAt,
      expiresAt: new Date(now.getTime() + yctSessionMaxAgeSeconds * 1000).toISOString(),
      ...(input.ldpassSessionToken?.trim()
        ? { ldpassSessionToken: input.ldpassSessionToken.trim() }
        : {}),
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
 * 记录一次复核通过（仅内存）。
 *
 * 不再写会话 JSON：避免每次敏感写都全量重写仓储文件。
 */
export function markYctServerSessionRevalidated(
  sessionId: string | undefined,
  options: { at?: Date } = {},
): boolean {
  const normalizedSessionId = sessionId?.trim();
  if (!normalizedSessionId) {
    return false;
  }

  revalidationCache.set(normalizedSessionId, (options.at ?? new Date()).getTime());
  return true;
}

/** 返回上次复核时间；超过 TTL 或从未复核时返回 undefined。 */
export function readYctServerSessionRevalidatedAt(
  sessionId: string | undefined,
): string | undefined {
  const normalizedSessionId = sessionId?.trim();
  if (!normalizedSessionId) {
    return undefined;
  }

  const timestamp = revalidationCache.get(normalizedSessionId);
  return timestamp ? new Date(timestamp).toISOString() : undefined;
}

/** 仅测试用：清空复核 TTL 缓存。 */
export function resetYctServerSessionRevalidationCache(): void {
  revalidationCache.clear();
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
        revalidationCache.delete(item.id);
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
        revalidationCache.delete(item.id);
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
