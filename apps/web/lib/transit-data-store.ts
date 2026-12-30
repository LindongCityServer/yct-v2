import { randomUUID } from 'node:crypto';
import type { TransitDataRevision, TransitDataRevisionStatus } from '@yct/contracts';
import type { LegacyTransitSnapshot } from './legacy-transit';
import { createTransitPoiStore } from './transit-poi-transaction';

interface TransitDataStoreSnapshot {
  version: 1;
  revisions: TransitDataRevision[];
}

const datasetId = 'default-transit';

const store = createTransitPoiStore<TransitDataStoreSnapshot>('transit', (source) => {
  if (source === null) return { version: 1, revisions: [] };
  const parsed = JSON.parse(source) as TransitDataStoreSnapshot;
  if (!Array.isArray(parsed.revisions)) throw new Error('交通数据仓储格式错误。');
  return { version: 1, revisions: parsed.revisions };
});

export async function listTransitDataRevisions(): Promise<TransitDataRevision[]> {
  const snapshot = await store.read();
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

  return store.update((snapshot) => ({
    next: { ...snapshot, revisions: [revision, ...snapshot.revisions] },
    result: revision,
  }));
}

export async function updateTransitDataRevision(
  revisionId: string,
  updater: (revision: TransitDataRevision) => TransitDataRevision,
): Promise<TransitDataRevision | undefined> {
  return store.update((snapshot) => {
    const existing = snapshot.revisions.find((revision) => revision.revisionId === revisionId);
    if (!existing) return { result: undefined };
    const updated = updater(existing);
    return {
      next: {
        ...snapshot,
        revisions: snapshot.revisions.map((revision) =>
          revision.revisionId === revisionId ? updated : revision,
        ),
      },
      result: updated,
    };
  });
}

export async function publishTransitDataRevisionAtomically(
  revisionId: string,
  updater: (revision: TransitDataRevision) => TransitDataRevision,
): Promise<TransitDataRevision | undefined> {
  return store.update((snapshot) => {
    const existing = snapshot.revisions.find((revision) => revision.revisionId === revisionId);
    if (!existing) return { result: undefined };
    const updated = updater(existing);
    const supersededAt = updated.publishedAt ?? new Date().toISOString();
    const revisions = snapshot.revisions.map((revision) => {
      if (revision.revisionId === revisionId) {
        return updated;
      }

      if (revision.datasetId === updated.datasetId && revision.status === 'published') {
        return withTransitDataRevisionStatus(revision, 'superseded', { supersededAt });
      }

      return revision;
    });
    return { next: { ...snapshot, revisions }, result: updated };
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
