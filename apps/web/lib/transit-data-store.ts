import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TransitDataRevision, TransitDataRevisionStatus } from '@yct/contracts';
import type { LegacyTransitSnapshot } from './legacy-transit';
import { readRuntimeConfig } from './runtime-config';

interface TransitDataStoreSnapshot {
  version: 1;
  revisions: TransitDataRevision[];
}

const datasetId = 'default-transit';

const transitRevisionStatuses: TransitDataRevisionStatus[] = [
  'imported',
  'validation_failed',
  'pending_review',
  'approved',
  'rejected',
  'published',
  'superseded',
  'archived',
];

export interface TransitDataStoreHealth {
  status: 'missing' | 'ready' | 'invalid';
  revisionCount: number;
  message: string;
}

export async function readTransitDataStoreHealth(): Promise<TransitDataStoreHealth> {
  const storePath = resolveStorePath();
  try {
    await readFile(storePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing', revisionCount: 0, message: '交通数据存储文件不存在。' };
    }
    return { status: 'invalid', revisionCount: 0, message: '交通数据存储文件读取失败。' };
  }

  try {
    const snapshot = await readSnapshot();
    return {
      status: 'ready',
      revisionCount: snapshot.revisions.length,
      message: `交通数据存储包含 ${snapshot.revisions.length} 个版本。`,
    };
  } catch {
    // 不把内部路径/解析错误透出到公开健康接口。
    return { status: 'invalid', revisionCount: 0, message: '交通数据存储结构异常。' };
  }
}

const emptySnapshot: TransitDataStoreSnapshot = {
  version: 1,
  revisions: [],
};

export async function listTransitDataRevisions(): Promise<TransitDataRevision[]> {
  const snapshot = await readSnapshot();
  return [...snapshot.revisions].sort((left, right) =>
    right.importedAt.localeCompare(left.importedAt),
  );
}

export async function findTransitDataRevision(
  revisionId: string,
): Promise<TransitDataRevision | undefined> {
  const revisions = await listTransitDataRevisions();
  return revisions.find((revision) => revision.revisionId === revisionId);
}

export async function findPublishedTransitDataRevision(): Promise<TransitDataRevision | undefined> {
  const revisions = await listTransitDataRevisions();
  return revisions.find((revision) => revision.status === 'published');
}

export async function createTransitDataRevision(input: {
  snapshot: LegacyTransitSnapshot;
  actorId: string;
  validation: TransitDataRevision['validation'];
}): Promise<TransitDataRevision> {
  return withStoreLock(async () => {
  const storeSnapshot = await readSnapshot();
  const now = new Date().toISOString();
  const revision: TransitDataRevision = {
    revisionId: `transit_revision_${randomUUID()}`,
    datasetId,
    profileId: 'default',
    status: input.validation.errorCount > 0 ? 'validation_failed' : 'imported',
    sourceProviderId: input.snapshot.sourceProviderId,
    sourcePath: input.snapshot.sourcePath,
    sourceFiles: input.snapshot.sourceFiles,
    summary: input.snapshot.summary,
    lines: input.snapshot.lines,
    stations: input.snapshot.stations,
    stationDetails: input.snapshot.stationDetails,
    validation: input.validation,
    importedBy: input.actorId,
    importedAt: now,
  };

  await writeSnapshot({
    ...storeSnapshot,
    revisions: [revision, ...storeSnapshot.revisions],
  });
  return revision;
  });
}

export async function updateTransitDataRevision(
  revisionId: string,
  updater: (revision: TransitDataRevision) => TransitDataRevision,
  options: { expectedStatus?: TransitDataRevisionStatus } = {},
): Promise<TransitDataRevision | undefined> {
  // 锁覆盖整个读-改-写；expectedStatus 在锁内校验，才能真互斥。
  return withStoreLock(async () => {
    const snapshot = await readSnapshot();
    const existing = snapshot.revisions.find((revision) => revision.revisionId === revisionId);
    if (!existing) {
      return undefined;
    }
    // 归档等状态迁移必须带期望状态，避免读-改-写之间状态已变化时重复写入。
    if (options.expectedStatus && existing.status !== options.expectedStatus) {
      return undefined;
    }

    const updated = updater(existing);
    await writeSnapshot({
      ...snapshot,
      revisions: snapshot.revisions.map((revision) =>
        revision.revisionId === revisionId ? updated : revision,
      ),
    });
    return updated;
  });
}

export async function publishTransitDataRevisionAtomically(
  revisionId: string,
  updater: (revision: TransitDataRevision) => TransitDataRevision,
  options: { expectedStatus?: TransitDataRevisionStatus } = {},
): Promise<TransitDataRevision | undefined> {
  return withStoreLock(async () => {
  const snapshot = await readSnapshot();
  const existing = snapshot.revisions.find((revision) => revision.revisionId === revisionId);
  if (!existing) {
    return undefined;
  }
  // 读-改-写之间状态可能已被归档；调用方传入期望状态后，避免把已归档版本直接写成发布态。
  if (options.expectedStatus && existing.status !== options.expectedStatus) {
    return undefined;
  }

  const updated = updater(existing);
  const supersededAt = updated.publishedAt ?? new Date().toISOString();
  await writeSnapshot({
    ...snapshot,
    revisions: snapshot.revisions.map((revision) => {
      if (revision.revisionId === revisionId) {
        return updated;
      }

      if (revision.datasetId === updated.datasetId && revision.status === 'published') {
        return withTransitDataRevisionStatus(revision, 'superseded', { supersededAt });
      }

      return revision;
    }),
  });
  return updated;
  });
}

export function withTransitDataRevisionStatus(
  revision: TransitDataRevision,
  status: TransitDataRevisionStatus,
  patch: Partial<TransitDataRevision> = {},
): TransitDataRevision {
  return {
    ...revision,
    ...patch,
    status,
  };
}

async function readSnapshot(): Promise<TransitDataStoreSnapshot> {
  const storePath = resolveStorePath();

  let source: string;
  try {
    source = await readFile(storePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptySnapshot;
    }
    throw new Error('交通数据存储读取失败，已拒绝写入以保护现有数据。');
  }

  let parsed: Partial<TransitDataStoreSnapshot>;
  try {
    parsed = JSON.parse(source) as Partial<TransitDataStoreSnapshot>;
  } catch {
    throw new Error('交通数据存储不是合法 JSON，已拒绝写入以保护现有数据。');
  }
  if (!Array.isArray(parsed.revisions)) {
    throw new Error('交通数据存储结构异常，已拒绝写入以保护现有数据。');
  }
  if (!parsed.revisions.every(isValidTransitRevisionRecord)) {
    throw new Error('交通数据存储存在非法版本条目，已拒绝写入以保护现有数据。');
  }
  return { version: 1, revisions: parsed.revisions };
}

function isValidTransitRevisionRecord(value: unknown): value is TransitDataRevision {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const revision = value as Partial<TransitDataRevision>;
  return Boolean(
    typeof revision.revisionId === 'string' &&
    revision.revisionId.length > 0 &&
    typeof revision.datasetId === 'string' &&
    transitRevisionStatuses.includes(revision.status as TransitDataRevisionStatus) &&
    Array.isArray(revision.lines) &&
    Array.isArray(revision.stations),
  );
}

async function writeSnapshot(snapshot: TransitDataStoreSnapshot): Promise<void> {
  const storePath = resolveStorePath();
  await mkdir(path.dirname(storePath), { recursive: true });
  const temporaryPath = `${storePath}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  // 原子替换：读请求永远看到完整 JSON，不会读到写了一半的文件。
  await rename(temporaryPath, storePath);
}

let lockQueue: Promise<void> = Promise.resolve();
const storeLockTimeoutMs = 5_000;
const storeLockStaleMs = 30_000;

async function withStoreLock<T>(run: () => Promise<T>): Promise<T> {
  const previous = lockQueue;
  let releaseQueue!: () => void;
  lockQueue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });
  await previous;
  try {
    const releaseFileLock = await acquireFileLock();
    try {
      return await run();
    } finally {
      await releaseFileLock();
    }
  } finally {
    releaseQueue();
  }
}

async function acquireFileLock(): Promise<() => Promise<void>> {
  const storePath = resolveStorePath();
  const lockPath = `${storePath}.lock`;
  await mkdir(path.dirname(storePath), { recursive: true });
  const deadline = Date.now() + storeLockTimeoutMs;

  for (;;) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.writeFile(
        JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
        'utf8',
      );
      return async () => {
        await handle.close().catch(() => {});
        await unlink(lockPath).catch(() => {});
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > storeLockStaleMs) {
          await unlink(lockPath).catch(() => {});
          continue;
        }
      } catch {
        // 锁文件刚被释放，立即重试。
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error('交通数据存储繁忙，请稍后重试。');
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

function resolveStorePath(): string {
  const config = readRuntimeConfig();
  return path.isAbsolute(config.transitDataStorePath)
    ? config.transitDataStorePath
    : path.join(/*turbopackIgnore: true*/ process.cwd(), config.transitDataStorePath);
}
