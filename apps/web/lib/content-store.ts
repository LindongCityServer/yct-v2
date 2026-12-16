import { mkdir, readFile, writeFile } from 'node:fs/promises';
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
    // 定时内容到点后直接进入公开列表，无需额外的后台发布任务。
    if (status !== 'published' && status !== 'scheduled') {
      return false;
    }

    const publishedAt =
      (status === 'scheduled' ? record.revision.scheduledAt : undefined) ??
      record.revision.publishedAt ??
      record.updatedAt;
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
  return runContentStoreMutation(async () => {
    const snapshot = await readSnapshot();
    const now = new Date().toISOString();
    const record = buildContentRecord(input, now);

    await writeSnapshot({
      ...snapshot,
      records: [...snapshot.records, record],
    });
    return record;
  });
}

export async function createMissingContentRecords(
  inputs: Array<CreateContentRecordInput & { contentId: string }>,
): Promise<CreateMissingContentRecordsResult> {
  return runContentStoreMutation(async () => {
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
  });
}

export async function updateContentRecord(
  contentId: string,
  updater: (record: StoredContentRecord) => StoredContentRecord,
): Promise<StoredContentRecord | undefined> {
  return runContentStoreMutation(async () => {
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
  });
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
  await writeFile(storePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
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

/** 同一进程内串行化读改写，跨进程的并发由写入前的 revision 比较兜底。 */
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
