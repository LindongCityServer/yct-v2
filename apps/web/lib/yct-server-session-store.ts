import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LdpassClientSessionResponse, YctAccountSessionSnapshot } from '@yct/contracts';
import { ldpassSessionRevalidationTtlSeconds } from './ldpass-session-revalidation';
import { readRuntimeConfig } from './runtime-config';
import { yctSessionMaxAgeSeconds } from './yct-session';

export interface StoredYctServerSession {
  id: string;
  createdAt: string;
  expiresAt: string;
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

/** 复核缓存上限；超过后先清过期项，再淘汰最久未写入的会话。 */
const maxRevalidationCacheEntries = 10_000;
/** 嵌入通道服务端令牌缓存上限；令牌从不落盘，进程重启后自然清空。 */
const maxLdpassSessionTokenEntries = 10_000;

/**
 * 敏感操作复核结果的进程内 TTL 缓存。
 *
 * 复核每 60 秒最多发生一次；如果把时间戳写回会话 JSON，每次复核都会
 * 全量重写整个文件（5000 会话时 50 并发可到秒级），因此这里只记内存，
 * 不参与会话落盘。进程重启后最多多回查一次，不影响正确性。
 */
const revalidationCache = new Map<string, number>();

/**
 * 登录时抄存的临东通会话令牌，只存在进程内存。
 *
 * 跨站 iframe 不下发第三方 Cookie 时用它继续回查 ldpass。
 * 令牌不写会话 JSON、不进备份；吊销/过期/进程退出即不可用。
 */
const ldpassSessionTokenCache = new Map<string, { token: string; expiresAt: number }>();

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

/**
 * 记住登录时读到的临东通令牌（仅内存）。
 *
 * 只允许在顶层登录回调调用；令牌不会写入磁盘，也不会返回给客户端。
 */
export function rememberYctSessionLdpassToken(
  sessionId: string | undefined,
  token: string | undefined,
  expiresAt?: string,
): void {
  const normalizedSessionId = sessionId?.trim();
  const normalizedToken = token?.trim();
  if (!normalizedSessionId || !normalizedToken) {
    return;
  }

  const parsedExpiresAt = Date.parse(expiresAt ?? '');
  const expiresAtMs = Number.isFinite(parsedExpiresAt)
    ? parsedExpiresAt
    : Date.now() + yctSessionMaxAgeSeconds * 1000;

  if (ldpassSessionTokenCache.size >= maxLdpassSessionTokenEntries) {
    pruneExpiredLdpassSessionTokens();
    while (ldpassSessionTokenCache.size >= maxLdpassSessionTokenEntries) {
      const oldestKey = ldpassSessionTokenCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      ldpassSessionTokenCache.delete(oldestKey);
    }
  }

  ldpassSessionTokenCache.delete(normalizedSessionId);
  ldpassSessionTokenCache.set(normalizedSessionId, {
    token: normalizedToken,
    expiresAt: expiresAtMs,
  });
}

/** 读取抄存令牌；过期立即删除。 */
export function readYctSessionLdpassToken(sessionId: string | undefined): string | undefined {
  const normalizedSessionId = sessionId?.trim();
  if (!normalizedSessionId) {
    return undefined;
  }

  const entry = ldpassSessionTokenCache.get(normalizedSessionId);
  if (!entry) {
    return undefined;
  }

  if (entry.expiresAt <= Date.now()) {
    ldpassSessionTokenCache.delete(normalizedSessionId);
    return undefined;
  }

  return entry.token;
}

/** 吊销/登出时立即丢弃令牌。 */
export function forgetYctSessionLdpassToken(sessionId: string | undefined): void {
  const normalizedSessionId = sessionId?.trim();
  if (normalizedSessionId) {
    ldpassSessionTokenCache.delete(normalizedSessionId);
  }
}

/** 仅测试用：清空令牌缓存。 */
export function resetYctSessionLdpassTokenCache(): void {
  ldpassSessionTokenCache.clear();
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

  const at = (options.at ?? new Date()).getTime();
  if (revalidationCache.size >= maxRevalidationCacheEntries) {
    pruneRevalidationCache(at);
    while (revalidationCache.size >= maxRevalidationCacheEntries) {
      const oldestKey = revalidationCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      revalidationCache.delete(oldestKey);
    }
  }

  revalidationCache.delete(normalizedSessionId);
  revalidationCache.set(normalizedSessionId, at);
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
  if (!timestamp) {
    return undefined;
  }

  if (Date.now() - timestamp >= ldpassSessionRevalidationTtlSeconds * 1000) {
    revalidationCache.delete(normalizedSessionId);
    return undefined;
  }

  return new Date(timestamp).toISOString();
}

/** 仅测试用：清空复核 TTL 缓存。 */
export function resetYctServerSessionRevalidationCache(): void {
  revalidationCache.clear();
}

function pruneRevalidationCache(now: number): void {
  const ttlMs = ldpassSessionRevalidationTtlSeconds * 1000;
  for (const [sessionId, timestamp] of revalidationCache) {
    if (now - timestamp >= ttlMs) {
      revalidationCache.delete(sessionId);
    }
  }
}

function pruneExpiredLdpassSessionTokens(): void {
  const now = Date.now();
  for (const [sessionId, entry] of ldpassSessionTokenCache) {
    if (entry.expiresAt <= now) {
      ldpassSessionTokenCache.delete(sessionId);
    }
  }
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
        forgetYctSessionLdpassToken(item.id);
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
        forgetYctSessionLdpassToken(item.id);
        return { ...item, revokedAt };
      });

    return {
      result: revokedCount,
      snapshot: { version: 1, sessions },
    };
  });
}

/** 列出某个临东通用户当前仍可用的会话；供批量吊销前写审计事件。 */
export async function listYctServerSessionsForLdpassUser(
  ldpassUserId: string | undefined,
): Promise<StoredYctServerSession[]> {
  const normalizedUserId = ldpassUserId?.trim();
  if (!normalizedUserId) {
    return [];
  }

  const now = new Date();
  const snapshot = await readStoreSnapshot();
  return snapshot.sessions.filter(
    (item) =>
      !isExpired(item, now) &&
      !isYctServerSessionRevoked(item) &&
      item.ldpassSession.user?.id === normalizedUserId,
  );
}

export async function deleteYctServerSession(sessionId: string | undefined): Promise<void> {
  const normalizedSessionId = sessionId?.trim();
  if (!normalizedSessionId) {
    return;
  }

  forgetYctSessionLdpassToken(normalizedSessionId);
  revalidationCache.delete(normalizedSessionId);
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
      // 兼容早期写入过明文令牌的本地文件：读入即剥离，下一次写入彻底移除。
      sessions: Array.isArray(parsed.sessions)
        ? parsed.sessions.map(stripLegacyLdpassSessionToken)
        : [],
    };
  } catch {
    return emptySnapshot;
  }
}

function stripLegacyLdpassSessionToken(
  session: StoredYctServerSession & { ldpassSessionToken?: unknown },
): StoredYctServerSession {
  if (!('ldpassSessionToken' in session)) {
    return session;
  }

  const rest = { ...session };
  delete (rest as { ldpassSessionToken?: unknown }).ldpassSessionToken;
  return rest;
}

async function writeStoreSnapshot(snapshot: YctServerSessionStoreSnapshot): Promise<void> {
  const storePath = resolveStorePath();
  // 会话文件含用户名与临东通身份快照，目录 0700、文件 0600，避免同机其他用户读取。
  await mkdir(path.dirname(storePath), { recursive: true, mode: 0o700 });
  await writeFile(storePath, `${JSON.stringify(snapshot, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  await chmod(storePath, 0o600);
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
