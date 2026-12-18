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
    isNonEmptyString(revision.revisionId) &&
    typeof revision.datasetId === 'string' &&
    typeof revision.importedAt === 'string' &&
    transitRevisionStatuses.includes(revision.status as TransitDataRevisionStatus) &&
    Array.isArray(revision.lines) &&
    revision.lines.every(isTransitLineRecord) &&
    Array.isArray(revision.stations) &&
    revision.stations.every(isTransitStationRecord) &&
    (revision.stationDetails === undefined ||
      (Array.isArray(revision.stationDetails) &&
        revision.stationDetails.every(isTransitStationDetailRecord))) &&
    (revision.summary === undefined ||
      (Array.isArray(revision.summary) && revision.summary.every(isTransitModeSummaryRecord))),
  );
}

const transitLineModes = ['metro', 'tram', 'bus', 'coach', 'ferry', 'railway', 'custom'] as const;
const transitOperationStatuses = ['operating', 'planned', 'closed'] as const;
const transitApprovalStatuses = [
  'imported',
  'pending_review',
  'approved',
  'rejected',
  'published',
  'archived',
] as const;

/**
 * 交通数据是嵌套结构，只校验顶层 revisions 会让坏 line/station 进入读模型，
 * 在 marker 聚合和 overview 构建时抛 TypeError 变成 500。
 * 这里逐字段校验消费侧真正会解引用的字段，未知结构直接判为 invalid。
 */
function isTransitLineRecord(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const line = value as Partial<TransitDataRevision['lines'][number]>;
  if (!isNonEmptyString(line.sourceId) || typeof line.name !== 'string') {
    return false;
  }
  if (!(transitLineModes as readonly string[]).includes(String(line.mode))) {
    return false;
  }
  if (!isStringArray(line.stationSourceIds)) {
    return false;
  }
  if (!Array.isArray(line.stops) || !line.stops.every(isTransitStopRecord)) {
    return false;
  }
  if (
    line.operationStatus !== undefined &&
    !(transitOperationStatuses as readonly string[]).includes(String(line.operationStatus))
  ) {
    return false;
  }
  if (
    line.approvalStatus !== undefined &&
    !(transitApprovalStatuses as readonly string[]).includes(String(line.approvalStatus))
  ) {
    return false;
  }
  if (
    line.routeNodes !== undefined &&
    (!Array.isArray(line.routeNodes) || !line.routeNodes.every(isTransitRouteNodeRecord))
  ) {
    return false;
  }
  if (
    line.segmentPaths !== undefined &&
    (!Array.isArray(line.segmentPaths) || !line.segmentPaths.every(isTransitSegmentPathRecord))
  ) {
    return false;
  }

  return true;
}

function isTransitStopRecord(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const stop = value as Partial<TransitDataRevision['lines'][number]['stops'][number]>;
  return typeof stop.stationSourceId === 'string';
}

function isTransitRouteNodeRecord(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const node = value as { kind?: unknown; stationSourceId?: unknown; x?: unknown; z?: unknown };
  if (node.kind === 'station') {
    return typeof node.stationSourceId === 'string';
  }
  if (node.kind === 'waypoint') {
    return isFiniteNumber(node.x) && isFiniteNumber(node.z);
  }
  return false;
}

function isTransitSegmentPathRecord(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const segment = value as Partial<
    NonNullable<TransitDataRevision['lines'][number]['segmentPaths']>[number]
  >;
  return Boolean(
    typeof segment.fromStationSourceId === 'string' &&
    typeof segment.toStationSourceId === 'string' &&
    Array.isArray(segment.waypoints) &&
    segment.waypoints.every(
      (waypoint) => waypoint && isFiniteNumber(waypoint.x) && isFiniteNumber(waypoint.z),
    ),
  );
}

function isTransitStationRecord(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const station = value as Partial<TransitDataRevision['stations'][number]>;
  if (!isNonEmptyString(station.sourceId) || typeof station.name !== 'string') {
    return false;
  }
  if (station.aliases !== undefined && !isStringArray(station.aliases)) {
    return false;
  }
  if (
    station.operationStatus !== undefined &&
    !(transitOperationStatuses as readonly string[]).includes(String(station.operationStatus))
  ) {
    return false;
  }
  for (const coordinate of [station.x, station.y, station.z]) {
    if (coordinate !== undefined && !isFiniteNumber(coordinate)) {
      return false;
    }
  }
  if (station.boundPoiMarkerId !== undefined && typeof station.boundPoiMarkerId !== 'string') {
    return false;
  }
  if (
    station.boundPoiRefs !== undefined &&
    (!Array.isArray(station.boundPoiRefs) ||
      !station.boundPoiRefs.every((ref) => ref && typeof ref.markerId === 'string'))
  ) {
    return false;
  }

  return true;
}

function isTransitStationDetailRecord(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const detail = value as Partial<NonNullable<TransitDataRevision['stationDetails']>[number]>;
  if (typeof detail.sourceId !== 'string' || typeof detail.stationName !== 'string') {
    return false;
  }
  for (const key of [
    'layers',
    'facilities',
    'transfers',
    'exits',
    'surroundingStationNames',
  ] as const) {
    if (detail[key] !== undefined && !Array.isArray(detail[key])) {
      return false;
    }
  }
  return true;
}

function isTransitModeSummaryRecord(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const summary = value as Partial<TransitDataRevision['summary'][number]>;
  return Boolean(
    (transitLineModes as readonly string[]).includes(String(summary.mode)) &&
    typeof summary.label === 'string' &&
    isFiniteNumber(summary.lineCount) &&
    isFiniteNumber(summary.stationCount),
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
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
