import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LdpassClientSessionResponse, YctAccountSessionSnapshot } from '@yct/contracts';
import { readRuntimeConfig } from './runtime-config';
import { yctSessionMaxAgeSeconds } from './yct-session';

export interface StoredYctServerSession {
  id: string;
  createdAt: string;
  expiresAt: string;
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
  try {
    const lookup = await readYctServerSessionState(sessionId);
    return lookup.status === 'ok' ? lookup.session : undefined;
  } catch {
    // 读取失败（权限/IO）不能让 /account 这类页面直接 500：按无会话降级，
    // 需要区分“损坏/不可用”的后台守卫改用 readYctServerSessionState。
    return undefined;
  }
}

export type YctServerSessionLookup =
  | { status: 'ok'; session: StoredYctServerSession }
  | { status: 'missing' }
  | { status: 'corrupted' }
  | { status: 'unavailable' };

/**
 * 区分「没有会话」「会话存储损坏」「存储不可读」：
 * 后台守卫需要在前者展示登录引导，后两者展示“暂时无法校验”，
 * 不能把存储问题当成未登录把用户踢回登录页。
 */
export async function readYctServerSessionState(
  sessionId: string | undefined,
): Promise<YctServerSessionLookup> {
  const normalizedSessionId = sessionId?.trim();
  if (!normalizedSessionId) {
    return { status: 'missing' };
  }

  let store: YctServerSessionStoreSnapshot | 'missing' | 'corrupted';
  try {
    store = await readStoreSnapshotForLookup();
  } catch {
    return { status: 'unavailable' };
  }

  if (store === 'corrupted') {
    return { status: 'corrupted' };
  }
  if (store === 'missing') {
    return { status: 'missing' };
  }

  const now = new Date();
  const session = store.sessions.find((item) => item.id === normalizedSessionId);
  return session && !isExpired(session, now)
    ? { status: 'ok', session }
    : { status: 'missing' };
}

/**
 * 与 readStoreSnapshot 的差别：文件存在但内容非法时返回 corrupted，
 * 而不是静默当成空存储；文件不存在才是 missing。
 */
async function readStoreSnapshotForLookup(): Promise<
  YctServerSessionStoreSnapshot | 'missing' | 'corrupted'
> {
  let source: string;
  try {
    source = await readFile(resolveStorePath(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 'missing';
    }
    throw error;
  }

  try {
    const parsed = JSON.parse(source) as Partial<YctServerSessionStoreSnapshot>;
    if (!Array.isArray(parsed.sessions)) {
      return 'corrupted';
    }
    return { version: 1, sessions: parsed.sessions };
  } catch {
    return 'corrupted';
  }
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
  // 先写临时文件再 rename：进程中断时不会留下半截 JSON 把全会话读坏。
  // 文件含会话凭证，权限必须保持 0600（临时文件与最终文件都不能被同机其他用户读）。
  const tempPath = `${storePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(snapshot, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await rename(tempPath, storePath);
    await chmod(storePath, 0o600);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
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
