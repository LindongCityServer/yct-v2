import { randomUUID } from 'node:crypto';
import type { MapDirectionSignAsset, MapSignageSnapshot } from '@yct/contracts';
import type { MapSignageUpdateInput } from '@yct/schemas';
import { publishDomainEvent } from './app-event-bus';
import {
  addDraftMapSignageAsset,
  filterPublishedMapSignageSnapshot,
  readMapSignageSnapshot,
  replaceMapSignageSnapshot,
} from './map-signage-store';

export async function getMapSignageSnapshot(): Promise<MapSignageSnapshot> {
  return readMapSignageSnapshot();
}

export async function getPublishedMapSignageSnapshot(): Promise<MapSignageSnapshot> {
  return filterPublishedMapSignageSnapshot(await readMapSignageSnapshot());
}

export async function updateMapSignage(input: { actorId: string; update: MapSignageUpdateInput }) {
  const result = await replaceMapSignageSnapshot(input);
  if (!result.ok) return result;
  await publishDomainEvent({
    eventId: `event_${randomUUID()}`,
    type: 'MapSignageUpdated',
    occurredAt: result.snapshot.updatedAt!,
    actor: { type: 'admin', id: input.actorId },
    payload: {
      revision: result.snapshot.revision,
      assetCount: result.snapshot.assets.length,
      placementCount: result.snapshot.placements.length,
      junctionCount: result.snapshot.junctions.length,
      updatedBy: input.actorId,
      updatedAt: result.snapshot.updatedAt!,
    },
  });
  return result;
}

export async function createDraftMapSignageAsset(input: {
  actorId: string;
  title: string;
  kind: MapDirectionSignAsset['kind'];
  imageUrl: string;
  pixelWidth: number;
  pixelHeight: number;
  sha256: string;
}) {
  const result = await addDraftMapSignageAsset(input);
  if (result.created) {
    await publishDomainEvent({
      eventId: `event_${randomUUID()}`,
      type: 'MapSignageAssetCreated',
      occurredAt: result.asset.createdAt,
      actor: { type: 'admin', id: input.actorId },
      payload: {
        assetId: result.asset.id,
        kind: result.asset.kind,
        imageUrl: result.asset.imageUrl,
      },
    });
  }
  return result;
}
