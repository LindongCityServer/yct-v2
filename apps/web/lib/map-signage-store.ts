import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  MapDirectionSignAsset,
  MapDirectionSignPlacement,
  MapRoadJunction,
  MapSignageSnapshot,
} from '@yct/contracts';
import type { MapSignageUpdateInput } from '@yct/schemas';
import { mapSignageSnapshotSchema } from '@yct/schemas';
import { readRuntimeConfig } from './runtime-config';

export type MapSignageWriteResult =
  | { ok: true; snapshot: MapSignageSnapshot }
  | {
      ok: false;
      reason: 'revision_conflict' | 'invalid_reference' | 'duplicate_id';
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
    const parsed = mapSignageSnapshotSchema.safeParse(
      JSON.parse(await readFile(resolveStorePath(), 'utf8')),
    );
    return parsed.success ? parsed.data : { ...emptyMapSignageSnapshot };
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      console.warn('[map-signage-store] failed to read signage data', error);
    }
    return { ...emptyMapSignageSnapshot };
  }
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
  const assets: MapDirectionSignAsset[] = input.update.assets.map((item) => {
    const previous = item.id ? existingAssets.get(item.id) : undefined;
    const id = item.id ?? createRecordId('sign_asset');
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
  const assetIds = uniqueIds(assets.map((asset) => asset.id));
  if (!assetIds) return { ok: false, reason: 'duplicate_id', snapshot: current };

  const junctions: MapRoadJunction[] = input.update.junctions.map((item) => {
    const previous = item.id
      ? current.junctions.find((junction) => junction.id === item.id)
      : undefined;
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

  const placements: MapDirectionSignPlacement[] = input.update.placements.map((item) => {
    const previous = item.id
      ? current.placements.find((placement) => placement.id === item.id)
      : undefined;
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
  const invalidApproachReference = placements.some((placement) => {
    if (!placement.approachId) return false;
    const junction = junctions.find((item) => item.id === placement.junctionId);
    return !junction?.approaches.some((approach) => approach.id === placement.approachId);
  });
  if (
    !uniqueIds(placements.map((placement) => placement.id)) ||
    placements.some((placement) => !assetIds.has(placement.assetId)) ||
    placements.some(
      (placement) => placement.junctionId && !junctionIds.has(placement.junctionId),
    ) ||
    invalidApproachReference
  ) {
    return { ok: false, reason: 'invalid_reference', snapshot: current };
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
  const current = await readMapSignageSnapshot();
  const result = resolveMapSignageWriteResult({ ...input, current });
  if (result.ok) await writeSnapshot(result.snapshot);
  return result;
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
}

export async function isPublishedMapSignageImage(fileName: string): Promise<boolean> {
  const snapshot = await readMapSignageSnapshot();
  return snapshot.assets.some(
    (asset) => asset.status === 'published' && asset.imageUrl.endsWith(`/${fileName}`),
  );
}

export function filterPublishedMapSignageSnapshot(
  snapshot: MapSignageSnapshot,
): MapSignageSnapshot {
  const assets = snapshot.assets.filter((asset) => asset.status === 'published');
  const assetIds = new Set(assets.map((asset) => asset.id));
  return {
    ...snapshot,
    assets,
    placements: snapshot.placements.filter(
      (placement) => placement.status === 'published' && assetIds.has(placement.assetId),
    ),
    junctions: snapshot.junctions.filter((junction) => junction.status === 'published'),
  };
}

export async function getPublishedMapSignageSnapshot(): Promise<MapSignageSnapshot> {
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
  const filePath = resolveStorePath();
  const temporaryPath = `${filePath}.${createHash('sha256').update(`${Date.now()}-${randomUUID()}`).digest('hex').slice(0, 16)}.tmp`;
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(temporaryPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, filePath);
  inMemoryRevision = snapshot.revision;
}

function resolveStorePath(): string {
  const configured = readRuntimeConfig().mapSignageStorePath;
  return path.isAbsolute(configured) ? configured : path.join(process.cwd(), configured);
}
