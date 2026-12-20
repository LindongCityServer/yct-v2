import {
  type FileHandle,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ContentRevision, ContentRevisionStatus, ISODateTimeString } from '@yct/contracts';
import { readRuntimeConfig } from './runtime-config';

export interface StoredContentMetadata {
  excerpt?: string;
  showInBanner: boolean;
  bannerSortOrder?: number;
  customTags?: string[];
  coverColor?: string;
  coverImageUrl?: string;
  expiresAt?: ISODateTimeString;
  relatedPoiMarkerIds?: string[];
}

export interface StoredContentPublishSnapshot {
  snapshotId: string;
  revisionId: string;
  title: string;
  categoryId: string;
  markdown: string;
  assetIds: string[];
  metadata: StoredContentMetadata;
  publishedAt: ISODateTimeString;
  publishedBy: string;
}

export interface StoredContentRecord {
  contentId: string;
  revision: ContentRevision;
  metadata: StoredContentMetadata;
  publishHistory?: StoredContentPublishSnapshot[];
  createdAt: ISODateTimeString;
  updatedAt: ISODateTimeString;
}

interface ContentStoreSnapshot {
  /** 存储结构版本，用于读取迁移；不再固定写死。 */
  version: number;
  /** 写入代次，用于乐观锁比较；每次成功写入自增。 */
  revision: number;
  records: StoredContentRecord[];
}

export interface CreateContentRecordInput {
  contentId?: string;
  title: string;
  categoryId: string;
  markdown: string;
  assetIds: string[];
  metadata: StoredContentMetadata;
  actorId: string;
}

export interface CreateMissingContentRecordsResult {
  createdRecords: StoredContentRecord[];
  skippedContentIds: string[];
}

const CONTENT_STORE_VERSION = 1;
/** v0 表示早期快照没有 version 字段，结构与 v1 相同。 */
const LEGACY_CONTENT_STORE_VERSION = 0;
const CONTENT_STORE_LOCK_TIMEOUT_MS = 10_000;
const CONTENT_STORE_LOCK_STALE_MS = 5_000;
const CONTENT_STORE_LOCK_RETRY_MS = 25;

const emptySnapshot: ContentStoreSnapshot = {
  version: CONTENT_STORE_VERSION,
  revision: 0,
  records: [],
};

export async function listContentRecords(): Promise<StoredContentRecord[]> {
  return (await readSnapshot()).records;
}

export async function listPublishedContentRecords(): Promise<StoredContentRecord[]> {
  const records = await listContentRecords();
  const now = Date.now();
  return records.filter((record) => {
    const status = record.revision.status;
    if (status === 'scheduled') {
      // 定时内容缺少或非法 scheduledAt 时保持不可见，不能回落到 updatedAt 提前公开。
      const scheduledTime = record.revision.scheduledAt
        ? new Date(record.revision.scheduledAt).getTime()
        : Number.NaN;
      return Number.isFinite(scheduledTime) && scheduledTime <= now;
    }

    if (status !== 'published') {
      return false;
    }

    const publishedAt = record.revision.publishedAt ?? record.updatedAt;
    const publishedTime = new Date(publishedAt).getTime();
    return Number.isNaN(publishedTime) || publishedTime <= now;
  });
}

export async function findContentRecord(
  contentId: string,
): Promise<StoredContentRecord | undefined> {
  const records = await listContentRecords();
  return records.find((record) => record.contentId === contentId);
}

export async function createContentRecord(
  input: CreateContentRecordInput,
): Promise<StoredContentRecord> {
  return runContentStoreMutation(() =>
    withContentStoreFileLock(async () => {
      const snapshot = await readSnapshot();
      const now = new Date().toISOString();
      const record = buildContentRecord(input, now);

      await writeSnapshot({
        ...snapshot,
        records: [...snapshot.records, record],
      });
      return record;
    }),
  );
}

export async function createMissingContentRecords(
  inputs: Array<CreateContentRecordInput & { contentId: string }>,
): Promise<CreateMissingContentRecordsResult> {
  return runContentStoreMutation(() =>
    withContentStoreFileLock(async () => {
      const snapshot = await readSnapshot();
      const now = new Date().toISOString();
      const knownContentIds = new Set(snapshot.records.map((record) => record.contentId));
      const createdRecords: StoredContentRecord[] = [];
      const skippedContentIds: string[] = [];

      for (const input of inputs) {
        const contentId = input.contentId.trim();
        if (!contentId) {
          throw new Error('批量创建内容时 contentId 不能为空。');
        }

        if (knownContentIds.has(contentId)) {
          skippedContentIds.push(contentId);
          continue;
        }

        const record = buildContentRecord({ ...input, contentId }, now);
        createdRecords.push(record);
        knownContentIds.add(contentId);
      }

      if (createdRecords.length > 0) {
        await writeSnapshot({
          ...snapshot,
          records: [...snapshot.records, ...createdRecords],
        });
      }

      return {
        createdRecords,
        skippedContentIds,
      };
    }),
  );
}

export async function updateContentRecord(
  contentId: string,
  updater: (record: StoredContentRecord) => StoredContentRecord,
): Promise<StoredContentRecord | undefined> {
  return runContentStoreMutation(() =>
    withContentStoreFileLock(async () => {
      const snapshot = await readSnapshot();
      const existing = snapshot.records.find((record) => record.contentId === contentId);
      if (!existing) {
        return undefined;
      }

      const updated = updater(existing);
      await writeSnapshot({
        ...snapshot,
        records: snapshot.records.map((record) =>
          record.contentId === contentId ? updated : record,
        ),
      });
      return updated;
    }),
  );
}

export function withRevisionStatus(
  record: StoredContentRecord,
  status: ContentRevisionStatus,
  patch: Partial<ContentRevision> = {},
): StoredContentRecord {
  return {
    ...record,
    revision: {
      ...record.revision,
      ...patch,
      status,
    },
    updatedAt: new Date().toISOString(),
  };
}

async function readSnapshot(): Promise<ContentStoreSnapshot> {
  const storePath = resolveStorePath();

  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(storePath, 'utf8'));
  } catch {
    return { ...emptySnapshot };
  }

  return migrateSnapshot(parsed);
}

async function writeSnapshot(snapshot: ContentStoreSnapshot): Promise<void> {
  const storePath = resolveStorePath();
  const current = await readSnapshot();
  if (current.revision !== snapshot.revision) {
    throw new Error('内容存储已被其他写入者更新，请重试。');
  }

  await mkdir(path.dirname(storePath), { recursive: true });
  const next: ContentStoreSnapshot = {
    ...snapshot,
    version: CONTENT_STORE_VERSION,
    revision: snapshot.revision + 1,
  };
  // 先写同目录临时文件再 rename，避免读到写了一半的 JSON。
  const temporaryPath = `${storePath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  try {
    await rename(temporaryPath, storePath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

interface ContentStoreLock {
  lockPath: string;
  token: string;
}

/**
 * 跨进程互斥：用独占创建的 .lock 文件串行化整段读改写。
 * 超时或持有者崩溃（锁文件过期）时失败/清理，避免多个进程同时覆盖数据。
 */
async function withContentStoreFileLock<T>(task: () => Promise<T>): Promise<T> {
  const lock = await acquireContentStoreLock();
  try {
    return await task();
  } finally {
    await releaseContentStoreLock(lock);
  }
}

async function acquireContentStoreLock(): Promise<ContentStoreLock> {
  const storePath = resolveStorePath();
  const lockPath = `${storePath}.lock`;
  await mkdir(path.dirname(storePath), { recursive: true });

  const token = randomUUID();
  const deadline = Date.now() + CONTENT_STORE_LOCK_TIMEOUT_MS;

  while (true) {
    let handle: FileHandle | undefined;
    try {
      handle = await open(lockPath, 'wx');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }

    if (handle) {
      try {
        await handle.writeFile(
          `${JSON.stringify({
            token,
            pid: process.pid,
            createdAt: new Date().toISOString(),
          })}\n`,
          'utf8',
        );
      } catch (error) {
        await handle.close().catch(() => undefined);
        await unlink(lockPath).catch(() => undefined);
        throw error;
      }
      await handle.close();
      return { lockPath, token };
    }

    await removeStaleContentStoreLock(lockPath);
    if (Date.now() >= deadline) {
      throw new Error('内容存储正被其他进程写入，获取锁超时，请重试。');
    }
    await delay(CONTENT_STORE_LOCK_RETRY_MS + Math.floor(Math.random() * 10));
  }
}

async function removeStaleContentStoreLock(lockPath: string): Promise<void> {
  try {
    const info = await stat(lockPath);
    if (Date.now() - info.mtimeMs <= CONTENT_STORE_LOCK_STALE_MS) {
      return;
    }
    await unlink(lockPath);
  } catch {
    // 锁已释放或被其他进程清理，下一轮重试即可。
  }
}

async function releaseContentStoreLock(lock: ContentStoreLock): Promise<void> {
  try {
    const source = await readFile(lock.lockPath, 'utf8');
    const parsed = JSON.parse(source) as { token?: unknown };
    if (parsed.token !== lock.token) {
      return;
    }
  } catch {
    return;
  }

  await unlink(lock.lockPath).catch(() => undefined);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** 读取实际 version 并迁移到当前结构；未知或过新的版本直接报错，避免静默丢数据。 */
function migrateSnapshot(value: unknown): ContentStoreSnapshot {
  const snapshot = (value ?? {}) as Partial<ContentStoreSnapshot>;
  const version = normalizeStoreVersion(snapshot.version);
  if (version > CONTENT_STORE_VERSION) {
    throw new Error(
      `内容存储版本 ${version} 高于当前支持版本 ${CONTENT_STORE_VERSION}，请升级服务后再读取。`,
    );
  }

  // v0（无 version 字段）与 v1 结构一致，只需补齐版本号。
  return {
    version: CONTENT_STORE_VERSION,
    revision:
      typeof snapshot.revision === 'number' && Number.isInteger(snapshot.revision)
        ? Math.max(0, snapshot.revision)
        : 0,
    records: Array.isArray(snapshot.records) ? snapshot.records : [],
  };
}

function normalizeStoreVersion(value: unknown): number {
  if (value === undefined) {
    return LEGACY_CONTENT_STORE_VERSION;
  }

  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`内容存储 version 非法：${String(value)}`);
  }

  return value;
}

let mutationQueue: Promise<unknown> = Promise.resolve();

/** 同一进程内串行化以降低文件锁竞争；跨进程互斥由 .lock 文件保证。 */
function runContentStoreMutation<T>(task: () => Promise<T>): Promise<T> {
  const result = mutationQueue.then(task, task);
  mutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function resolveStorePath(): string {
  const config = readRuntimeConfig();
  return path.isAbsolute(config.contentStorePath)
    ? config.contentStorePath
    : path.join(/*turbopackIgnore: true*/ process.cwd(), config.contentStorePath);
}

function buildContentRecord(
  input: CreateContentRecordInput,
  now: ISODateTimeString,
): StoredContentRecord {
  const contentId = input.contentId?.trim() || `local_content_${randomUUID()}`;
  return {
    contentId,
    revision: {
      id: `local_revision_${randomUUID()}`,
      contentId,
      title: input.title,
      categoryId: input.categoryId,
      markdown: input.markdown,
      status: 'draft',
      assetIds: input.assetIds,
      submittedBy: input.actorId,
    },
    metadata: input.metadata,
    createdAt: now,
    updatedAt: now,
  };
}
