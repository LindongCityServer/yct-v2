import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  MapDirectionSignAsset,
  MapDirectionSignPlacement,
  MapRoadJunction,
  MapSignageSnapshot,
  PublicMapSignageSnapshot,
} from '@yct/contracts';
import type { MapSignageUpdateInput } from '@yct/schemas';
import { mapSignageSnapshotSchema, moduleAssetKind } from '@yct/schemas';
import { isDeepStrictEqual } from 'node:util';
import { readRuntimeConfig } from './runtime-config';
import { createTimedCache } from './server-cache';
import { readPublicMapMarkerSnapshot } from './map-marker-public-snapshot-store';
import { readMapSpatialProfile } from './map-spatial-profile-store';
import {
  changedPublishedRoadBindings,
  validateMapSignageRoadBindings,
} from './map-signage-bindings';

export type MapSignageWriteResult =
  | { ok: true; snapshot: MapSignageSnapshot }
  | {
      ok: false;
      reason: 'revision_conflict' | 'invalid_reference' | 'duplicate_id' | 'invalid_road_binding';
      message?: string;
      snapshot: MapSignageSnapshot;
    };

export const emptyMapSignageSnapshot: MapSignageSnapshot = {
  revision: 0,
  assets: [],
  placements: [],
  junctions: [],
};

let inMemoryRevision = 0;

export function getMapSignageRevision(): number {
  return inMemoryRevision;
}

export async function readMapSignageSnapshot(): Promise<MapSignageSnapshot> {
  try {
    return mapSignageSnapshotSchema.parse(JSON.parse(await readFile(resolveStorePath(), 'utf8')));
  } catch (error) {
    // A corrupt or temporarily unreadable store must not be overwritten as revision zero.
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    return { ...emptyMapSignageSnapshot };
  }
}

/**
 * 图片等只读热路径的进程内 TTL（兜底）。
 * 每次请求全量读文件 + `JSON.parse` + Zod 校验代价约为命中缓存的 10 倍，因此单独缓存。
 * 失效方式：1. 同进程经仓储写入会立即清空；2. 跨进程写入最迟 5 秒自动过期。
 * 写路径必须继续使用 `readMapSignageSnapshot()`，不能读缓存做修订号比较。
 */
export const mapSignageSnapshotCacheTtlMs = 5_000;

const cachedSnapshot = createTimedCache<MapSignageSnapshot>(mapSignageSnapshotCacheTtlMs);

export async function readCachedMapSignageSnapshot(): Promise<MapSignageSnapshot> {
  return cachedSnapshot.read(`${resolveStorePath()}:${inMemoryRevision}`, readMapSignageSnapshot);
}

export function clearMapSignageSnapshotCache(): void {
  cachedSnapshot.clear();
}

// Serialize uploads and compare-and-swap saves within this server process.
let writes = Promise.resolve();
function withSignageWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = writes.then(operation);
  writes = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function resolveMapSignageWriteResult(input: {
  current: MapSignageSnapshot;
  actorId: string;
  update: MapSignageUpdateInput;
  now?: string;
}): MapSignageWriteResult {
  const current = input.current;
  if (current.revision !== input.update.baseRevision) {
    return { ok: false, reason: 'revision_conflict', snapshot: current };
  }
  const now = input.now ?? new Date().toISOString();
  const existingAssets = new Map(current.assets.map((asset) => [asset.id, asset]));
  const updatedAssets = new Map<string, MapDirectionSignAsset>();
  for (const item of input.update.assets) {
    if (updatedAssets.has(item.id)) return { ok: false, reason: 'duplicate_id', snapshot: current };
    const previous = existingAssets.get(item.id);
    // Only the upload workflow can register bytes. A manifest must not publish a POI file by hash.
    if (
      !previous ||
      previous.kind !== item.kind ||
      previous.sha256 !== item.sha256 ||
      previous.imageUrl !== item.imageUrl ||
      previous.pixelWidth !== item.pixelWidth ||
      previous.pixelHeight !== item.pixelHeight
    )
      return { ok: false, reason: 'invalid_reference', snapshot: current };
    const status = item.status ?? previous.status;
    updatedAssets.set(
      item.id,
      previous.title === item.title && status === previous.status
        ? previous
        : { ...previous, title: item.title, status, updatedAt: now, updatedBy: input.actorId },
    );
  }
  const assets = [...updatedAssets.values()];
  const existingJunctions = new Map(current.junctions.map((j) => [j.id, j]));

  const junctions: MapRoadJunction[] = input.update.junctions.map((item) => {
    const previous = item.id ? existingJunctions.get(item.id) : undefined;
    const id = item.id ?? createRecordId('junction');
    return {
      ...item,
      id,
      status: item.status ?? previous?.status ?? 'draft',
      approaches: item.approaches.map((approach) => ({
        ...approach,
        id: approach.id || createRecordId('approach'),
      })),
      createdAt: previous?.createdAt ?? now,
      createdBy: previous?.createdBy ?? input.actorId,
      updatedAt: now,
      updatedBy: input.actorId,
    };
  });
  const junctionIds = uniqueIds(junctions.map((junction) => junction.id));
  if (!junctionIds) return { ok: false, reason: 'duplicate_id', snapshot: current };
  for (const junction of junctions) {
    if (!uniqueIds(junction.approaches.map((approach) => approach.id))) {
      return { ok: false, reason: 'duplicate_id', snapshot: current };
    }
  }

  const existingPlacements = new Map(current.placements.map((p) => [p.id, p]));
  const placements: MapDirectionSignPlacement[] = input.update.placements.map((item) => {
    const previous = item.id ? existingPlacements.get(item.id) : undefined;
    const id = item.id ?? createRecordId('sign_place');
    return {
      ...item,
      id,
      status: item.status ?? previous?.status ?? 'draft',
      createdAt: previous?.createdAt ?? now,
      createdBy: previous?.createdBy ?? input.actorId,
      updatedAt: now,
      updatedBy: input.actorId,
    };
  });
  const byJunction = new Map(junctions.map((j) => [j.id, j]));
  const sources = new Set<string>();
  const invalid = { ok: false, reason: 'invalid_reference', snapshot: current } as const;
  if (!uniqueIds(placements.map((p) => p.id)))
    return { ok: false, reason: 'duplicate_id', snapshot: current };
  for (const placement of placements) {
    const { assetId, backAssetId, junctionId, approachId, source } = placement;
    const front = updatedAssets.get(assetId);
    if (!front || (backAssetId && updatedAssets.get(backAssetId)?.kind !== front.kind))
      return invalid;
    const junction = junctionId ? byJunction.get(junctionId) : undefined;
    if (
      (junctionId && junction?.worldId !== placement.worldId) ||
      (approachId && !junction?.approaches.some((a) => a.id === approachId))
    )
      return invalid;
    const previous = existingPlacements.get(placement.id);
    if (previous && !isDeepStrictEqual(previous.source, source)) return invalid;
    if (!source) {
      if (placement.id.startsWith('module:')) return invalid;
      continue;
    }
    const key = `${source.moduleId}:${source.sourceRecordId}`;
    if (sources.has(key)) return { ok: false, reason: 'duplicate_id', snapshot: current };
    sources.add(key);
    // Imported faces require a separate save before publication and cannot silently change provenance.
    if (
      placement.id !== `module:${key}` ||
      front.kind !== moduleAssetKind(source) ||
      (!previous && placement.status !== 'draft') ||
      (previous &&
        (previous.assetId !== assetId ||
          previous.backAssetId !== backAssetId ||
          previous.worldId !== placement.worldId))
    )
      return invalid;
  }

  const next: MapSignageSnapshot = {
    revision: current.revision + 1,
    updatedAt: now,
    updatedBy: input.actorId,
    assets,
    placements,
    junctions,
  };
  return { ok: true, snapshot: next };
}

export async function replaceMapSignageSnapshot(input: {
  actorId: string;
  update: MapSignageUpdateInput;
}): Promise<MapSignageWriteResult> {
  return withSignageWrite(async () => {
    const current = await readMapSignageSnapshot();
    const result = resolveMapSignageWriteResult({ ...input, current });
    if (!result.ok) return result;
    // Validate the effective statuses after applying PUT defaults. Never let an old, invalid
    // binding prevent unrelated uploads, withdrawals or repairs to another junction.
    const changed = changedPublishedRoadBindings(current, result.snapshot);
    if (changed.length) {
      const [publicMap, profile] = await Promise.all([
        readPublicMapMarkerSnapshot(),
        readMapSpatialProfile(),
      ]);
      const message = publicMap
        ? validateMapSignageRoadBindings(changed, publicMap.snapshot.markers, profile.worldId)
        : '地图道路快照暂不可用，无法核对进口道路。请保留草稿，待地图刷新后重试。';
      if (message) return { ok: false, reason: 'invalid_road_binding', message, snapshot: current };
    }
    await writeSnapshot(result.snapshot);
    return result;
  });
}

export async function addDraftMapSignageAsset(input: {
  actorId: string;
  title: string;
  kind: MapDirectionSignAsset['kind'];
  imageUrl: string;
  pixelWidth: number;
  pixelHeight: number;
  sha256: string;
}): Promise<{ asset: MapDirectionSignAsset; snapshot: MapSignageSnapshot; created: boolean }> {
  return withSignageWrite(async () => {
    const current = await readMapSignageSnapshot();
    const existing = current.assets.find(
      (asset) => asset.sha256 === input.sha256 && asset.kind === input.kind,
    );
    if (existing) return { asset: existing, snapshot: current, created: false };
    const now = new Date().toISOString();
    const asset: MapDirectionSignAsset = {
      id: createRecordId('sign_asset'),
      title: input.title.trim(),
      kind: input.kind,
      imageUrl: input.imageUrl,
      pixelWidth: input.pixelWidth,
      pixelHeight: input.pixelHeight,
      sha256: input.sha256,
      status: 'draft',
      createdAt: now,
      createdBy: input.actorId,
      updatedAt: now,
      updatedBy: input.actorId,
    };
    const next: MapSignageSnapshot = {
      ...current,
      revision: current.revision + 1,
      updatedAt: now,
      updatedBy: input.actorId,
      assets: [...current.assets, asset],
    };
    await writeSnapshot(next);
    return { asset, snapshot: next, created: true };
  });
}

function publicRecord<T extends { createdBy: string; updatedBy: string }>({
  createdBy: _creator,
  updatedBy: _editor,
  ...record
}: T) {
  return record;
}

export function filterPublishedMapSignageSnapshot(
  snapshot: MapSignageSnapshot,
): PublicMapSignageSnapshot {
  const assets = snapshot.assets.filter((asset) => asset.status === 'published');
  const assetIds = new Set(assets.map((asset) => asset.id));
  const junctions = snapshot.junctions.filter((j) => j.status === 'published');
  const junctionIds = new Set(junctions.map((j) => j.id));
  return {
    revision: snapshot.revision,
    updatedAt: snapshot.updatedAt,
    assets: assets.map(publicRecord),
    placements: snapshot.placements
      .filter(
        (p) =>
          p.status === 'published' &&
          assetIds.has(p.assetId) &&
          (!p.backAssetId || assetIds.has(p.backAssetId)) &&
          (!p.junctionId || junctionIds.has(p.junctionId)),
      )
      .map(publicRecord),
    junctions: junctions.map(publicRecord),
  };
}

export async function getPublishedMapSignageSnapshot(): Promise<PublicMapSignageSnapshot> {
  return filterPublishedMapSignageSnapshot(await readMapSignageSnapshot());
}

function createRecordId(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}

function uniqueIds(ids: string[]): Set<string> | undefined {
  const result = new Set(ids);
  return result.size === ids.length ? result : undefined;
}

async function writeSnapshot(snapshot: MapSignageSnapshot): Promise<void> {
  mapSignageSnapshotSchema.parse(snapshot);
  const filePath = resolveStorePath();
  const temporaryPath = `${filePath}.${createHash('sha256').update(`${Date.now()}-${randomUUID()}`).digest('hex').slice(0, 16)}.tmp`;
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(temporaryPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, filePath);
  inMemoryRevision = snapshot.revision;
  clearMapSignageSnapshotCache();
}

function resolveStorePath(): string {
  const configured = readRuntimeConfig().mapSignageStorePath;
  return path.isAbsolute(configured) ? configured : path.join(process.cwd(), configured);
}
