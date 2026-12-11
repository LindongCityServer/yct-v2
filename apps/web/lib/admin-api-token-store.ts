import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AdminApiTokenStatus, AdminApiTokenSummary, YctAdminRole } from '@yct/contracts';
import { readRuntimeConfig } from './runtime-config';

/**
 * 管理员自助生成的远程接口 Token。
 *
 * 安全约定：
 * - 明文只在创建响应里返回一次，仓储只保存 SHA-256 哈希；
 * - 列表/审计只给前缀，不给哈希；
 * - Token 继承所有者当前的管理员权限；Owner 被停用或删除后 Token 不再通过鉴权。
 */

export interface AdminApiTokenRecord extends AdminApiTokenSummary {
  tokenHash: string;
}

interface AdminApiTokenSnapshot {
  version: 1;
  tokens: AdminApiTokenRecord[];
}

const emptySnapshot: AdminApiTokenSnapshot = { version: 1, tokens: [] };
const tokenPrefix = 'yct_admin_';
const tokenPrefixLength = tokenPrefix.length + 8;
const usageTouchIntervalMs = 60 * 1000;
let writeQueue: Promise<unknown> = Promise.resolve();

/** 同一进程内的读改写串行化，避免撤销与 lastUsedAt 更新互相覆盖。 */
function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(task, task);
  writeQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export interface AdminApiTokenOwner {
  ldpassUserId: string;
  username: string;
  role: YctAdminRole;
  source: 'local' | 'ldpass';
}

export async function listAdminApiTokens(
  options: {
    ownerLdpassUserId?: string;
  } = {},
): Promise<AdminApiTokenRecord[]> {
  const snapshot = await readSnapshot();
  return snapshot.tokens
    .filter(
      (token) =>
        !options.ownerLdpassUserId || token.ownerLdpassUserId === options.ownerLdpassUserId,
    )
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export async function findAdminApiTokenById(id: string): Promise<AdminApiTokenRecord | undefined> {
  const snapshot = await readSnapshot();
  return snapshot.tokens.find((token) => token.id === id);
}

export async function createAdminApiToken(input: {
  name: string;
  owner: AdminApiTokenOwner;
  createdBy: string;
  expiresInDays?: number;
}): Promise<{ record: AdminApiTokenRecord; token: string }> {
  return runExclusive(async () => {
    const snapshot = await readSnapshot();
    const now = new Date().toISOString();
    const token = `${tokenPrefix}${randomBytes(32).toString('base64url')}`;
    const expiresAt =
      input.expiresInDays && input.expiresInDays > 0
        ? new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
        : undefined;
    const record: AdminApiTokenRecord = {
      id: `admin_token_${randomUUID()}`,
      name: normalizeTokenName(input.name),
      tokenPrefix: `${token.slice(0, tokenPrefixLength)}…`,
      tokenHash: hashAdminApiToken(token),
      ownerLdpassUserId: input.owner.ldpassUserId,
      ownerUsername: input.owner.username,
      ownerRole: input.owner.role,
      ownerSource: input.owner.source,
      createdAt: now,
      createdBy: input.createdBy,
      ...(expiresAt ? { expiresAt } : {}),
    };
    await writeSnapshot({ version: 1, tokens: [...snapshot.tokens, record] });
    return { record, token };
  });
}

export async function revokeAdminApiToken(input: {
  id: string;
  actorId: string;
}): Promise<AdminApiTokenRecord | undefined> {
  return runExclusive(async () => {
    const snapshot = await readSnapshot();
    const existing = snapshot.tokens.find((token) => token.id === input.id);
    if (!existing) {
      return undefined;
    }
    if (existing.revokedAt) {
      return existing;
    }
    const updated: AdminApiTokenRecord = {
      ...existing,
      revokedAt: new Date().toISOString(),
      revokedBy: input.actorId,
    };
    await writeSnapshot({
      version: 1,
      tokens: snapshot.tokens.map((token) => (token.id === updated.id ? updated : token)),
    });
    return updated;
  });
}

export async function resolveAdminApiToken(
  token: string,
): Promise<AdminApiTokenRecord | undefined> {
  if (!isPlausibleAdminApiToken(token)) {
    return undefined;
  }
  const tokenHash = hashAdminApiToken(token);
  const snapshot = await readSnapshot();
  const record = snapshot.tokens.find((item) => constantTimeEquals(item.tokenHash, tokenHash));
  if (!record || record.revokedAt) {
    return undefined;
  }
  if (record.expiresAt && Date.parse(record.expiresAt) <= Date.now()) {
    return undefined;
  }
  return record;
}

/** 最后使用时间最多每分钟写一次，避免每个请求都落盘。 */
export async function touchAdminApiToken(record: AdminApiTokenRecord): Promise<void> {
  const now = Date.now();
  if (record.lastUsedAt && now - Date.parse(record.lastUsedAt) < usageTouchIntervalMs) {
    return;
  }
  await runExclusive(async () => {
    const snapshot = await readSnapshot();
    const current = snapshot.tokens.find((token) => token.id === record.id);
    if (!current || current.revokedAt) {
      return;
    }
    const updatedAt = new Date(now).toISOString();
    await writeSnapshot({
      version: 1,
      tokens: snapshot.tokens.map((token) =>
        token.id === record.id ? { ...token, lastUsedAt: updatedAt } : token,
      ),
    });
  }).catch(() => undefined);
}

export function toAdminApiTokenSummary(record: AdminApiTokenRecord): AdminApiTokenSummary {
  const { tokenHash: _tokenHash, ...summary } = record;
  return summary;
}

export function getAdminApiTokenStatus(
  record: Pick<AdminApiTokenSummary, 'expiresAt' | 'revokedAt'>,
  now = Date.now(),
): AdminApiTokenStatus {
  if (record.revokedAt) {
    return 'revoked';
  }
  if (record.expiresAt && Date.parse(record.expiresAt) <= now) {
    return 'expired';
  }
  return 'active';
}

export function hashAdminApiToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function normalizeTokenName(value: string): string {
  return value
    .trim()
    .replace(/[\s\u3000]+/gu, ' ')
    .slice(0, 80);
}

function isPlausibleAdminApiToken(token: string): boolean {
  return token.startsWith(tokenPrefix) && token.length >= tokenPrefix.length + 24;
}

async function readSnapshot(): Promise<AdminApiTokenSnapshot> {
  try {
    const parsed = JSON.parse(
      await readFile(resolveStorePath(), 'utf8'),
    ) as Partial<AdminApiTokenSnapshot>;
    return {
      version: 1,
      tokens: Array.isArray(parsed.tokens)
        ? parsed.tokens.filter((token): token is AdminApiTokenRecord =>
            Boolean(token?.id && token?.tokenHash && token?.ownerLdpassUserId),
          )
        : [],
    };
  } catch {
    return emptySnapshot;
  }
}

async function writeSnapshot(snapshot: AdminApiTokenSnapshot): Promise<void> {
  const storePath = resolveStorePath();
  await mkdir(path.dirname(storePath), { recursive: true });
  await writeFile(
    storePath,
    `${JSON.stringify({ version: 1, tokens: snapshot.tokens }, null, 2)}\n`,
    'utf8',
  );
}

function resolveStorePath(): string {
  const configured = readRuntimeConfig().adminApiTokenStorePath;
  return path.isAbsolute(configured)
    ? configured
    : path.join(/*turbopackIgnore: true*/ process.cwd(), configured);
}

function constantTimeEquals(expected: string, actual: string): boolean {
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const actualBuffer = Buffer.from(actual, 'utf8');
  if (expectedBuffer.length !== actualBuffer.length) {
    return false;
  }
  return timingSafeEqual(expectedBuffer, actualBuffer);
}
