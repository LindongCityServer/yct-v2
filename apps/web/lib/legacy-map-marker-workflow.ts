import { randomUUID } from 'node:crypto';
import type { MapGeometry, YctEventPayloadMap, YctEventType } from '@yct/contracts';
import { publishDomainEvent } from './app-event-bus';
import {
  archiveLegacyMapMarkerOverride,
  upsertLegacyMapMarkerOverride,
  type LegacyMapMarkerPatch,
} from './legacy-map-marker-override-store';
import { ensureRoutingTopologyInvalidationListenersRegistered } from './routing-topology-invalidation-listeners';
import { ensureMaterialSymbolAssetListenersRegistered } from './material-symbol-asset-listeners';
import { getLegacyPoiEditableGeometry, upgradePoiGeometryAndSpatial } from './poi-geometry-format';

ensureRoutingTopologyInvalidationListenersRegistered();
ensureMaterialSymbolAssetListenersRegistered();

export interface LegacyMapMarkerActionResult {
  ok: boolean;
  markerId?: string;
  status?: number;
  error?: string;
  message?: string;
}

export async function updateLegacyMapMarkerByAdmin(input: {
  markerId: string;
  actorId: string;
  patch: LegacyMapMarkerPatch;
  previous?: Partial<LegacyMapMarkerPatch>;
}): Promise<LegacyMapMarkerActionResult> {
  const markerId = normalizeMarkerId(input.markerId);
  if (!markerId) {
    return invalidMarkerId();
  }

  // PATCH 请求通常只携带变更字段。保存旧标记时，即使本次没有 geometry，
  // 也要用路由传入的 previous 快照恢复原几何/空间属性，再统一升级到 Multi*，
  // 否则仅改名称或简介会继续保留旧单形状，随后重新打开编辑器还会丢失来源属性。
  const sourceGeometry = input.patch.geometry ?? input.previous?.geometry;
  const sourceSpatial = input.patch.spatial ?? input.previous?.spatial;
  const geometryForUpgrade = sourceGeometry
    ? getLegacyPoiEditableGeometry(markerId, sourceGeometry)
    : undefined;
  const upgraded = geometryForUpgrade
    ? upgradePoiGeometryAndSpatial(geometryForUpgrade, sourceSpatial)
    : { geometry: undefined, spatial: sourceSpatial };
  const normalizedPatch = {
    ...input.patch,
    label: input.patch.label.trim(),
    ...(upgraded.geometry ? { geometry: upgraded.geometry } : {}),
    ...(sourceSpatial !== undefined ? { spatial: upgraded.spatial } : {}),
  };
  if (!normalizedPatch.label) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_legacy_map_marker_update',
      message: '旧有标记点名称不能为空。',
    };
  }

  const changedFields = getChangedLegacyMapMarkerFields(input.previous, normalizedPatch);
  await upsertLegacyMapMarkerOverride({
    markerId,
    patch: normalizedPatch,
    actorId: input.actorId,
  });

  await emitEvent('LegacyMapMarkerUpdated', input.actorId, {
    markerId,
    updatedBy: input.actorId,
    updatedAt: new Date().toISOString(),
    facilities: normalizedPatch.facilities,
    changedFields,
  });

  return { ok: true, markerId };
}

export async function archiveLegacyMapMarkerByAdmin(input: {
  markerId: string;
  actorId: string;
}): Promise<LegacyMapMarkerActionResult> {
  const markerId = normalizeMarkerId(input.markerId);
  if (!markerId) {
    return invalidMarkerId();
  }

  await archiveLegacyMapMarkerOverride({
    markerId,
    actorId: input.actorId,
  });

  await emitEvent('LegacyMapMarkerArchived', input.actorId, {
    markerId,
    archivedBy: input.actorId,
    archivedAt: new Date().toISOString(),
  });

  return { ok: true, markerId };
}

function normalizeMarkerId(markerId: string): string {
  return markerId.trim();
}

function invalidMarkerId(): LegacyMapMarkerActionResult {
  return {
    ok: false,
    status: 400,
    error: 'invalid_legacy_map_marker_id',
    message: '旧有标记点 ID 不能为空。',
  };
}

function getChangedLegacyMapMarkerFields(
  previous: Partial<LegacyMapMarkerPatch> | undefined,
  patch: LegacyMapMarkerPatch,
): Array<
  | 'label'
  | 'categoryId'
  | 'iconFileName'
  | 'description'
  | 'href'
  | 'imageUrls'
  | 'imageUrl'
  | 'geometry'
  | 'spatial'
  | 'parentMarkerId'
  | 'floorLabel'
  | 'boundRegionMarkerIds'
  | 'openingHours'
  | 'address'
  | 'addressRoadMarkerId'
  | 'accessPathMarkerId'
  | 'facilities'
> {
  const textFields = (
    [
      'label',
      'categoryId',
      'iconFileName',
      'description',
      'href',
      'parentMarkerId',
      'floorLabel',
      'openingHours',
      'address',
      'addressRoadMarkerId',
      'accessPathMarkerId',
    ] as const
  ).filter((field) => (previous?.[field] ?? '') !== (patch[field] ?? ''));
  const previousGeometry = previous?.geometry as MapGeometry | undefined;
  const imageUrlsChanged =
    JSON.stringify(previous?.imageUrls ?? (previous?.imageUrl ? [previous.imageUrl] : [])) !==
    JSON.stringify(patch.imageUrls ?? (patch.imageUrl ? [patch.imageUrl] : []));
  const geometryChanged =
    patch.geometry !== undefined &&
    JSON.stringify(previousGeometry) !== JSON.stringify(patch.geometry);
  const spatialChanged = JSON.stringify(previous?.spatial) !== JSON.stringify(patch.spatial);

  const regionBindingsChanged =
    JSON.stringify(previous?.boundRegionMarkerIds ?? []) !==
    JSON.stringify(patch.boundRegionMarkerIds ?? []);
  const facilitiesChanged =
    JSON.stringify(previous?.facilities ?? []) !== JSON.stringify(patch.facilities ?? []);
  return [
    ...textFields,
    ...(imageUrlsChanged ? (['imageUrls', 'imageUrl'] as const) : []),
    ...(geometryChanged ? (['geometry'] as const) : []),
    ...(spatialChanged ? (['spatial'] as const) : []),
    ...(regionBindingsChanged ? (['boundRegionMarkerIds'] as const) : []),
    ...(facilitiesChanged ? (['facilities'] as const) : []),
  ];
}

async function emitEvent<TType extends YctEventType>(
  type: TType,
  actorId: string,
  payload: YctEventPayloadMap[TType],
): Promise<void> {
  await publishDomainEvent({
    eventId: `event_${randomUUID()}`,
    type,
    occurredAt: new Date().toISOString(),
    actor: {
      type: 'admin',
      id: actorId,
    },
    payload,
  });
}
