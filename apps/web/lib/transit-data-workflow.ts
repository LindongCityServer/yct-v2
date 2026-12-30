import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { UnminedCustomMarkerProvider } from '@yct/adapters';
import type { TransitLineDraftInput, TransitStationDetailUpdateInput } from '@yct/schemas';
import { optionalHttpUrlSchema, transitLineDraftSchema } from '@yct/schemas';
import type {
  MapMarkerSnapshot,
  TransitDataRevision,
  TransitDataRevisionStatus,
  TransitItemApprovalStatus,
  TransitDataValidationIssue,
  TransitModeSnapshotSummary,
  TransitStationDetailSnapshot,
  YctEventPayloadMap,
  YctEventType,
} from '@yct/contracts';
import {
  canPublishTransitDataRevision,
  canRestoreTransitDataRevision,
  transitionTransitDataRevisionStatus,
} from '@yct/domain';
import { publishDomainEvent } from './app-event-bus';
import { deferTransitPoiEvent, runTransitPoiTransaction } from './transit-poi-transaction';
import {
  checkLinePois,
  createLinkedStationPoi,
  moveLinkedDraft,
  resolveStationBindings,
} from './transit-linked-pois';
import { ensureAdminActivityNotificationListenersRegistered } from './admin-activity-notification-listeners';
import { readLegacyTransitSnapshot, type LegacyTransitSnapshot } from './legacy-transit';
import {
  getTransitPoiMarkerModes,
  getTransitStationServiceModes,
  isTransitPoiMarkerCompatibleWithStation,
} from './transit-station-mode';
import { ensureTransitCacheInvalidationListenersRegistered } from './transit-cache-invalidation-listeners';
import { ensureRoutingTopologyInvalidationListenersRegistered } from './routing-topology-invalidation-listeners';
import {
  createTransitDataRevision,
  findTransitDataRevision,
  listTransitDataRevisions,
  publishTransitDataRevisionAtomically,
  updateTransitDataRevision,
  withTransitDataRevisionStatus,
} from './transit-data-store';
import { readRuntimeConfig } from './runtime-config';
import {
  getTransitStationNameMatchKeys,
  mergeTransitStationDetails,
} from './transit-station-detail-match';

ensureAdminActivityNotificationListenersRegistered();
ensureTransitCacheInvalidationListenersRegistered();
ensureRoutingTopologyInvalidationListenersRegistered();

export interface TransitDataActionResult {
  ok: boolean;
  revision?: TransitDataRevision;
  status?: number;
  error?: string;
  message?: string;
}

export type TransitLineEditableField =
  | 'mode'
  | 'name'
  | 'operationStatus'
  | 'color'
  | 'maxCarCount'
  | 'routeMode'
  | 'routeNodes'
  | 'stationSourceIds'
  | 'stops'
  | 'segmentPaths'
  | 'operator'
  | 'operatorUrl'
  | 'fare'
  | 'firstLastBus'
  | 'departureTimes'
  | 'departureRules'
  | 'departureTimesByDirection'
  | 'departureRulesByDirection'
  | 'directionLabels'
  | 'tripLabelConfigByDirection'
  | 'tripLabelsByDirection'
  | 'specialTripsByDirection'
  | 'operatingDateRule'
  | 'bookingUrl';

export async function listAdminTransitDataRevisions(): Promise<TransitDataRevision[]> {
  const [revisions, legacy] = await Promise.all([
    listTransitDataRevisions(),
    readLegacyTransitSnapshot(),
  ]);
  const legacyDetails = legacy.snapshot?.stationDetails;
  if (!legacyDetails?.length) {
    return revisions;
  }

  return revisions.map((revision) => ({
    ...revision,
    stationDetails: mergeTransitStationDetails(revision.stationDetails, legacyDetails),
  }));
}

export async function importLegacyTransitDataRevision(input: {
  actorId: string;
  sourceProviderId: string;
}): Promise<TransitDataActionResult> {
  const result = await readLegacyTransitSnapshot();
  if (!result.snapshot) {
    return {
      ok: false,
      status: result.meta.sourceStatus === 'not_configured' ? 503 : 502,
      error: 'legacy_transit_unavailable',
      message: result.meta.message ?? '旧线路数据不可用。',
    };
  }

  const snapshot = await bindTransitSnapshotStationsToExistingMarkers({
    ...result.snapshot,
    sourceProviderId: input.sourceProviderId,
  });
  const revision = await createTransitDataRevision({
    snapshot,
    actorId: input.actorId,
    validation: validateTransitSnapshot(snapshot),
  });

  await emitEvent('TransitDataRevisionImported', input.actorId, {
    datasetId: revision.datasetId,
    revisionId: revision.revisionId,
    sourceProviderId: revision.sourceProviderId,
    sourceFiles: revision.sourceFiles,
    summary: revision.summary,
  });

  return { ok: true, revision };
}

async function bindTransitSnapshotStationsToExistingMarkers(
  snapshot: LegacyTransitSnapshot,
): Promise<LegacyTransitSnapshot> {
  const markers = await readExistingTransitBindingMarkers();
  if (markers.length === 0) {
    return snapshot;
  }

  const markerIndex = buildTransitBindingMarkerIndex(markers);
  const modesByStationId = new Map<string, Set<TransitDataRevision['lines'][number]['mode']>>();
  for (const line of snapshot.lines) {
    for (const stationSourceId of line.stationSourceIds) {
      const modes = modesByStationId.get(stationSourceId) ?? new Set();
      modes.add(line.mode);
      modesByStationId.set(stationSourceId, modes);
    }
  }

  return {
    ...snapshot,
    stations: snapshot.stations.map((station) => {
      const marker = findBestTransitBindingMarker(
        [station.name, ...station.aliases],
        Array.from(modesByStationId.get(station.sourceId) ?? []),
        markerIndex,
      );
      if (!marker || marker.geometry.type !== 'Point') {
        return station;
      }

      return {
        ...station,
        x: marker.geometry.coordinates[0],
        z: marker.geometry.coordinates[1],
        boundPoiRefs: [
          {
            markerId: marker.id,
            label: marker.label,
            categoryId: marker.categoryId,
          },
        ],
        boundPoiMarkerId: marker.id,
        boundPoiLabel: marker.label,
      };
    }),
  };
}

async function readExistingTransitBindingMarkers(): Promise<MapMarkerSnapshot['markers']> {
  const config = readRuntimeConfig();
  if (!config.unminedMapBaseUrl) {
    return [];
  }

  try {
    const provider = new UnminedCustomMarkerProvider({
      id: 'unmined-custom-markers',
      name: 'uNmINeD 静态标记',
      baseUrl: config.unminedMapBaseUrl,
      fetchTimeoutMs: config.markerBdslmTimeoutMs,
    });
    const snapshot = await provider.fetchMarkers('default');
    return snapshot.markers;
  } catch {
    return [];
  }
}

function buildTransitBindingMarkerIndex(
  markers: MapMarkerSnapshot['markers'],
): Map<string, MapMarkerSnapshot['markers']> {
  const index = new Map<string, MapMarkerSnapshot['markers']>();
  for (const marker of markers) {
    if (marker.geometry.type !== 'Point') {
      continue;
    }

    const key = normalizeTransitBindingLabel(marker.label);
    if (!key) {
      continue;
    }

    const group = index.get(key) ?? [];
    group.push(marker);
    index.set(key, group);
  }

  return index;
}

function findBestTransitBindingMarker(
  stationNames: string[],
  modes: Array<TransitDataRevision['lines'][number]['mode']>,
  markerIndex: Map<string, MapMarkerSnapshot['markers']>,
): MapMarkerSnapshot['markers'][number] | null {
  const candidates = stationNames.flatMap(
    (stationName) => markerIndex.get(normalizeTransitBindingLabel(stationName)) ?? [],
  );
  if (candidates.length === 0) {
    return null;
  }

  return (
    candidates
      .map((marker) => ({
        marker,
        score: getTransitBindingMarkerScore(marker, modes),
      }))
      .filter((candidate) => candidate.score > 0)
      .sort(
        (left, right) =>
          right.score - left.score || left.marker.id.localeCompare(right.marker.id, 'zh-CN'),
      )[0]?.marker ?? null
  );
}

function getTransitBindingMarkerScore(
  marker: MapMarkerSnapshot['markers'][number],
  modes: Array<TransitDataRevision['lines'][number]['mode']>,
): number {
  if (!isTransitPoiMarkerCompatibleWithStation(marker, modes)) {
    return 0;
  }

  const categoryId = marker.categoryId?.toLowerCase() ?? '';
  const iconBaseName = getTransitBindingMarkerIconBaseName(marker.iconFileName);
  const source = `${categoryId} ${iconBaseName}`;
  const modeSet = new Set(modes);

  if (modeSet.has('metro') && source.includes('metro')) {
    return 100;
  }
  if (modeSet.has('tram') && (source.includes('tram') || source.includes('rail'))) {
    return 96;
  }
  if (modeSet.has('bus') && (source.includes('bus') || source.includes('stop'))) {
    return 92;
  }
  if (modeSet.has('coach') && (source.includes('coach') || source.includes('bus'))) {
    return 90;
  }
  if (modeSet.has('railway') && (source.includes('railway') || source.includes('station'))) {
    return 90;
  }
  if (source.includes('station') || source.includes('stop')) {
    return 60;
  }
  if (categoryId === 'road' || iconBaseName === 'road' || iconBaseName === 'roadpoint') {
    return 0;
  }

  return 20;
}

function normalizeTransitBindingLabel(value: string): string {
  return value
    .replace(/[\s\u3000]+/g, '')
    .replace(/[|｜]+/g, '')
    .trim()
    .toLocaleLowerCase('zh-CN');
}

function getTransitBindingMarkerIconBaseName(fileName: string | undefined): string {
  return (
    fileName
      ?.trim()
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.[^.]+$/, '')
      .toLowerCase() ?? ''
  );
}

function getTransitStationPoiRefs(
  station: TransitDataRevision['stations'][number],
): NonNullable<TransitDataRevision['stations'][number]['boundPoiRefs']> {
  return normalizeTransitStationPoiRefs(
    station.boundPoiRefs,
    station.boundPoiMarkerId,
    station.boundPoiLabel,
  );
}

function normalizeTransitStationPoiRefs(
  refs: TransitDataRevision['stations'][number]['boundPoiRefs'] | undefined,
  fallbackMarkerId?: string,
  fallbackLabel?: string,
): NonNullable<TransitDataRevision['stations'][number]['boundPoiRefs']> {
  const normalized: NonNullable<TransitDataRevision['stations'][number]['boundPoiRefs']> = [];
  const seen = new Set<string>();

  for (const ref of refs ?? []) {
    const markerId = ref.markerId.trim();
    const label = ref.label.trim();
    if (!markerId || !label || seen.has(markerId)) {
      continue;
    }

    normalized.push({
      markerId,
      label,
      categoryId: ref.categoryId?.trim() || undefined,
    });
    seen.add(markerId);
  }

  const markerId = fallbackMarkerId?.trim();
  const label = fallbackLabel?.trim();
  if (markerId && label && !seen.has(markerId)) {
    normalized.push({ markerId, label });
  }

  return normalized;
}

export async function submitTransitDataRevision(input: {
  revisionId: string;
  actorId: string;
}): Promise<TransitDataActionResult> {
  const revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  if (revision.validation.errorCount > 0) {
    return invalidTransition('交通数据仍存在校验错误，不能提交审核。');
  }

  const transition = transitionTransitDataRevisionStatus(revision.status, 'pending_review');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const now = new Date().toISOString();
  const updated = await updateTransitDataRevision(input.revisionId, (current) =>
    withTransitDataRevisionStatus(current, 'pending_review', {
      submittedBy: input.actorId,
      submittedAt: now,
    }),
  );

  if (updated) {
    const counts = countTransitItems(updated.summary);
    await emitEvent('TransitDataRevisionSubmitted', input.actorId, {
      datasetId: updated.datasetId,
      revisionId: updated.revisionId,
      dataKind: 'transit_dataset',
      sourceProviderId: updated.sourceProviderId,
      summary: counts,
    });
  }

  return { ok: true, revision: updated };
}

export async function reviewTransitDataRevision(input: {
  revisionId: string;
  actorId: string;
  decision: 'approved' | 'rejected';
  reason?: string;
}): Promise<TransitDataActionResult> {
  const revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  const nextStatus = input.decision === 'approved' ? 'approved' : 'rejected';
  const transition = transitionTransitDataRevisionStatus(revision.status, nextStatus);
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const now = new Date().toISOString();
  const updated = await updateTransitDataRevision(input.revisionId, (current) =>
    withTransitDataRevisionStatus(current, nextStatus, {
      reviewedBy: input.actorId,
      reviewedAt: now,
      reviewReason: input.reason,
    }),
  );

  if (updated) {
    await emitEvent('TransitDataRevisionReviewed', input.actorId, {
      datasetId: updated.datasetId,
      revisionId: updated.revisionId,
      decision: input.decision,
      reviewerId: input.actorId,
      reason: input.reason,
    });
  }

  return { ok: true, revision: updated };
}

export async function publishTransitDataRevision(input: {
  revisionId: string;
  actorId: string;
}): Promise<TransitDataActionResult> {
  const revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  const publishCheck = canPublishTransitDataRevision({
    revisionStatus: revision.status,
    validationErrorCount: revision.validation.errorCount,
  });
  if (!publishCheck.ok) {
    return invalidTransition(publishCheck.reason);
  }

  const transition = transitionTransitDataRevisionStatus(revision.status, 'published');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const publishedAt = new Date().toISOString();
  const updated = await publishTransitDataRevisionAtomically(input.revisionId, (current) =>
    withTransitDataRevisionStatus(current, 'published', {
      publishedAt,
    }),
  );

  if (updated) {
    await emitEvent('TransitDataRevisionPublished', input.actorId, {
      datasetId: updated.datasetId,
      revisionId: updated.revisionId,
      publishedAt,
    });
  }

  return { ok: true, revision: updated };
}

export async function restoreTransitDataRevision(input: {
  revisionId: string;
  actorId: string;
}): Promise<TransitDataActionResult> {
  const revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  const restoreCheck = canRestoreTransitDataRevision({
    revisionStatus: revision.status,
    validationErrorCount: revision.validation.errorCount,
  });
  if (!restoreCheck.ok) {
    return invalidTransition(restoreCheck.reason);
  }

  const publishedAt = new Date().toISOString();
  const updated = await publishTransitDataRevisionAtomically(input.revisionId, (current) =>
    withTransitDataRevisionStatus(current, 'published', { publishedAt }),
  );

  if (updated) {
    await emitEvent('TransitDataRevisionPublished', input.actorId, {
      datasetId: updated.datasetId,
      revisionId: updated.revisionId,
      publishedAt,
      restoredFromStatus: 'superseded',
    });
  }

  return { ok: true, revision: updated };
}

export async function archiveTransitDataRevision(input: {
  revisionId: string;
  actorId: string;
}): Promise<TransitDataActionResult> {
  const revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  if (revision.status === 'published') {
    return invalidTransition('当前发布中的交通数据版本不能直接归档，请先恢复或发布另一个版本。');
  }

  const transition = transitionTransitDataRevisionStatus(revision.status, 'archived');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const archivedAt = new Date().toISOString();
  const previousStatus = revision.status;
  const updated = await updateTransitDataRevision(input.revisionId, (current) =>
    withTransitDataRevisionStatus(current, 'archived'),
  );

  if (updated) {
    await emitEvent('TransitDataRevisionArchived', input.actorId, {
      datasetId: updated.datasetId,
      revisionId: updated.revisionId,
      archivedBy: input.actorId,
      archivedAt,
      previousStatus: previousStatus as Exclude<TransitDataRevisionStatus, 'archived'>,
    });
  }

  return { ok: true, revision: updated };
}

export function updateTransitStationCoordinate(
  input: Parameters<typeof updateStationInTransaction>[0],
) {
  return runTransitPoiTransaction(() => updateStationInTransaction(input));
}

async function updateStationInTransaction(input: {
  revisionId: string;
  stationSourceId: string;
  actorId: string;
  x: number;
  y?: number;
  z: number;
  operationStatus: TransitDataRevision['stations'][number]['operationStatus'];
  boundPoiRefs?: TransitDataRevision['stations'][number]['boundPoiRefs'];
  boundPoiMarkerId?: string;
  boundPoiLabel?: string;
}): Promise<TransitDataActionResult> {
  const revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  if (!canEditTransitRevisionStationCoordinate(revision.status)) {
    return invalidTransition(
      '当前交通数据版本状态不允许修正站点坐标，请在已导入、校验失败、待审核或已驳回状态下操作。',
    );
  }

  const station = revision.stations.find((item) => item.sourceId === input.stationSourceId);
  if (!station) {
    return {
      ok: false,
      status: 404,
      error: 'transit_station_not_found',
      message: '交通数据版本中不存在该站点。',
    };
  }

  const nextBoundPoiRefs = normalizeTransitStationPoiRefs(
    input.boundPoiRefs,
    input.boundPoiMarkerId,
    input.boundPoiLabel,
  );
  const stationModes = getTransitStationServiceModes(revision, station.sourceId);
  const bindingError = await resolveStationBindings(nextBoundPoiRefs, stationModes);
  if (bindingError) return invalidTransition(bindingError);
  const incompatibleBoundPoi = nextBoundPoiRefs.find((ref) => {
    const marker = { categoryId: ref.categoryId };
    return (
      getTransitPoiMarkerModes(marker).length > 0 &&
      !isTransitPoiMarkerCompatibleWithStation(marker, stationModes)
    );
  });
  if (incompatibleBoundPoi) {
    return {
      ok: false,
      status: 422,
      error: 'transit_station_poi_mode_mismatch',
      message: `站点当前服务的交通方式与 POI「${incompatibleBoundPoi.label}」的分类不匹配。`,
    };
  }
  const primaryBoundPoiRef = nextBoundPoiRefs[0];
  const nextBoundPoiMarkerId = primaryBoundPoiRef?.markerId;
  const nextBoundPoiLabel = primaryBoundPoiRef?.label;
  const previousBoundPoiRefs = getTransitStationPoiRefs(station);

  if (
    station.x === input.x &&
    station.y === input.y &&
    station.z === input.z &&
    (station.operationStatus ?? 'operating') === input.operationStatus &&
    JSON.stringify(previousBoundPoiRefs) === JSON.stringify(nextBoundPoiRefs)
  ) {
    return { ok: true, revision };
  }

  const previousCoordinate = { x: station.x, y: station.y, z: station.z };
  const previousBoundPoi = {
    markerId: station.boundPoiMarkerId,
    label: station.boundPoiLabel,
  };
  const nextStations = revision.stations.map((item) =>
    item.sourceId === input.stationSourceId
      ? {
          ...item,
          x: input.x,
          y: input.y,
          z: input.z,
          operationStatus: input.operationStatus,
          boundPoiRefs: nextBoundPoiRefs.length > 0 ? nextBoundPoiRefs : undefined,
          boundPoiMarkerId: nextBoundPoiMarkerId,
          boundPoiLabel: nextBoundPoiLabel,
        }
      : item,
  );
  const movedStation = nextStations.find((item) => item.sourceId === station.sourceId);
  if (movedStation && station.createdPoiId) {
    const error = await moveLinkedDraft(station, movedStation, input.actorId);
    if (error) return invalidTransition(error);
  }
  const validation = validateTransitSnapshot({
    summary: revision.summary,
    lines: revision.lines,
    stations: nextStations,
  });
  const nextStatus = getTransitRevisionEditableStatus(revision.status, validation.errorCount);
  const updatedAt = new Date().toISOString();
  const shouldResetReviewTrail =
    revision.status === 'pending_review' || revision.status === 'approved';
  const updated = await updateTransitDataRevision(input.revisionId, (current) => ({
    ...current,
    stations: nextStations,
    status: nextStatus,
    validation,
    submittedAt: shouldResetReviewTrail ? undefined : current.submittedAt,
    submittedBy: shouldResetReviewTrail ? undefined : current.submittedBy,
    reviewedAt: shouldResetReviewTrail ? undefined : current.reviewedAt,
    reviewedBy: shouldResetReviewTrail ? undefined : current.reviewedBy,
    reviewReason: shouldResetReviewTrail ? undefined : current.reviewReason,
  }));

  if (updated) {
    await emitEvent('TransitDataRevisionStationUpdated', input.actorId, {
      datasetId: updated.datasetId,
      revisionId: updated.revisionId,
      stationSourceId: station.sourceId,
      stationName: station.name,
      updatedBy: input.actorId,
      updatedAt,
      previousCoordinate,
      previousOperationStatus: station.operationStatus ?? 'operating',
      previousBoundPoi,
      previousBoundPoiRefs,
      nextCoordinate: {
        x: input.x,
        y: input.y,
        z: input.z,
      },
      nextOperationStatus: input.operationStatus ?? 'operating',
      nextBoundPoi: nextBoundPoiMarkerId
        ? {
            markerId: nextBoundPoiMarkerId,
            label: nextBoundPoiLabel,
          }
        : undefined,
      nextBoundPoiRefs,
    });
    const previousOperationStatus = station.operationStatus ?? 'operating';
    if (previousOperationStatus !== input.operationStatus) {
      await emitEvent('TransitOperationStatusChanged', input.actorId, {
        entityType: 'station',
        entityId: station.sourceId,
        entityName: station.name,
        revisionId: updated.revisionId,
        previousStatus: previousOperationStatus,
        nextStatus: input.operationStatus ?? 'operating',
        changedBy: input.actorId,
        changedAt: updatedAt,
      });
    }
  }

  return { ok: true, revision: updated };
}

export async function updateTransitStationDetail(input: {
  revisionId: string;
  detailSourceId: string;
  actorId: string;
  patch: TransitStationDetailUpdateInput;
}): Promise<TransitDataActionResult> {
  const revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }
  if (!canEditTransitRevisionLine(revision.status)) {
    return invalidTransition('当前交通数据版本状态不允许编辑站内设施信息。');
  }

  const legacy = await readLegacyTransitSnapshot();
  const details = mergeTransitStationDetails(
    revision.stationDetails,
    legacy.snapshot?.stationDetails,
  );
  const detail = details.find((item) => item.sourceId === input.detailSourceId);
  const line = input.patch.lineSourceId
    ? revision.lines.find((item) => item.sourceId === input.patch.lineSourceId)
    : detail
      ? revision.lines.find((item) => item.name === detail.lineName)
      : undefined;
  const station = input.patch.stationSourceId
    ? revision.stations.find((item) => item.sourceId === input.patch.stationSourceId)
    : detail
      ? findTransitRevisionStation(revision.stations, detail.stationName)
      : undefined;

  if (!detail && (!line || !station || !line.stationSourceIds.includes(station.sourceId))) {
    return {
      ok: false,
      status: 404,
      error: 'transit_station_detail_not_found',
      message: '未找到对应线路站点的站内设施信息，也无法创建新的站内设施信息。',
    };
  }

  const nextDetail: TransitStationDetailSnapshot = {
    sourceId: detail?.sourceId ?? input.detailSourceId,
    lineName: detail?.lineName ?? line!.name,
    stationName: detail?.stationName ?? station!.name,
    sourcePath: detail?.sourcePath,
    overGround: input.patch.overGround,
    platformSide: input.patch.platformSide,
    layers: input.patch.layers.map((layer, order) => ({ ...layer, order })),
    facilities: input.patch.facilities,
    facilitiesUpwards: input.patch.facilitiesUpwards,
    transfers: input.patch.transfers,
    exits: input.patch.exits.map((exit) => ({
      ...exit,
      floor: exit.floor ?? resolveTransitStationExitDefaultFloor(input.patch.layers),
    })),
    surroundingStationNames: input.patch.surroundingStationNames,
    swapExitLayers: input.patch.swapExitLayers,
    flipTemplateForUpwards: input.patch.flipTemplateForUpwards,
  };
  const changedFields = detail
    ? getChangedTransitStationDetailFields(detail, nextDetail)
    : getAllTransitStationDetailFields();
  if (changedFields.length === 0) {
    return { ok: true, revision };
  }

  const nextDetails = detail
    ? details.map((item) => (item.sourceId === detail.sourceId ? nextDetail : item))
    : [...details, nextDetail];
  const targetLineSourceId = line?.sourceId;
  const nextLines = revision.lines.map((currentLine) => {
    if (currentLine.sourceId !== targetLineSourceId || input.patch.platformSide === undefined) {
      return currentLine;
    }
    const targetStation = input.patch.stationSourceId
      ? revision.stations.find((candidate) => candidate.sourceId === input.patch.stationSourceId)
      : findTransitRevisionStation(revision.stations, nextDetail.stationName);
    if (!targetStation || !currentLine.stationSourceIds.includes(targetStation.sourceId)) {
      return currentLine;
    }
    return {
      ...currentLine,
      stops: currentLine.stops.map((stop) =>
        stop.stationSourceId === targetStation.sourceId
          ? { ...stop, platformSide: input.patch.platformSide }
          : stop,
      ),
    };
  });
  const validation = validateTransitSnapshot({
    summary: revision.summary,
    lines: nextLines,
    stations: revision.stations,
  });
  const updatedAt = new Date().toISOString();
  const shouldResetReviewTrail =
    revision.status === 'pending_review' || revision.status === 'approved';
  const updated = await updateTransitDataRevision(input.revisionId, (current) => ({
    ...current,
    lines: nextLines,
    stationDetails: nextDetails,
    status: getTransitRevisionEditableStatus(revision.status, validation.errorCount),
    validation,
    submittedAt: shouldResetReviewTrail ? undefined : current.submittedAt,
    submittedBy: shouldResetReviewTrail ? undefined : current.submittedBy,
    reviewedAt: shouldResetReviewTrail ? undefined : current.reviewedAt,
    reviewedBy: shouldResetReviewTrail ? undefined : current.reviewedBy,
    reviewReason: shouldResetReviewTrail ? undefined : current.reviewReason,
  }));

  if (updated) {
    await emitEvent('TransitDataRevisionStationDetailUpdated', input.actorId, {
      datasetId: updated.datasetId,
      revisionId: updated.revisionId,
      detailSourceId: nextDetail.sourceId,
      lineName: nextDetail.lineName,
      stationName: nextDetail.stationName,
      updatedBy: input.actorId,
      updatedAt,
      changedFields,
    });
  }
  return { ok: true, revision: updated };
}

function resolveTransitStationExitDefaultFloor(
  layers: TransitStationDetailSnapshot['layers'],
): string | undefined {
  return (
    layers.find((layer) => layer.type === 'concourse')?.floor ??
    layers.find((layer) => layer.type === 'platform')?.floor ??
    layers[0]?.floor
  );
}

export function saveTransitLine(input: Parameters<typeof saveLineInTransaction>[0]) {
  return runTransitPoiTransaction(() => saveLineInTransaction(input));
}

async function saveLineInTransaction(input: {
  revisionId: string;
  actorId: string;
  lineSourceId?: string;
  patch: {
    clientMutationId?: string;
    stationUpdates?: TransitLineDraftInput['stationUpdates'];
    mode: TransitDataRevision['lines'][number]['mode'];
    name: string;
    operationStatus: TransitDataRevision['lines'][number]['operationStatus'];
    color?: string;
    maxCarCount?: number;
    routeMode?: TransitDataRevision['lines'][number]['routeMode'];
    routeNodes?: TransitDataRevision['lines'][number]['routeNodes'];
    stationSourceIds: string[];
    oneWayStops?: Array<{
      stationSourceId: string;
      oneWay?: 'up' | 'down' | null;
    }>;
    stopDirections?: Array<{
      stationSourceId: string;
      down: boolean;
      up: boolean;
    }>;
    stopLocationRefs?: Array<{
      stationSourceId: string;
      refs: NonNullable<TransitDataRevision['lines'][number]['stops'][number]['stopLocationRefs']>;
    }>;
    segmentPaths?: TransitDataRevision['lines'][number]['segmentPaths'];
    operator?: string;
    operatorUrl?: string;
    directionLabels?: TransitDataRevision['lines'][number]['directionLabels'];
    fare?: string;
    firstBus?: string;
    lastBus?: string;
    departureTimes?: string[];
    departureRules?: TransitDataRevision['lines'][number]['departureRules'];
    departureTimesByDirection?: TransitDataRevision['lines'][number]['departureTimesByDirection'];
    departureRulesByDirection?: TransitDataRevision['lines'][number]['departureRulesByDirection'];
    tripLabelConfigByDirection?: TransitDataRevision['lines'][number]['tripLabelConfigByDirection'];
    tripLabelsByDirection?: TransitDataRevision['lines'][number]['tripLabelsByDirection'];
    specialTripsByDirection?: TransitDataRevision['lines'][number]['specialTripsByDirection'];
    operatingDateRule?: string;
    bookingUrl?: string;
    stationDrafts?: Array<{
      clientId: string;
      createPoi?: boolean;
      name: string;
      x: number;
      z: number;
      operationStatus?: 'operating' | 'planned' | 'closed';
      boundPoiMarkerId?: string;
      boundPoiLabel?: string;
      boundPoiCategoryId?: string;
      boundPoiRefs?: TransitDataRevision['stations'][number]['boundPoiRefs'];
    }>;
  };
}): Promise<TransitDataActionResult> {
  if (!optionalHttpUrlSchema.safeParse(input.patch.operatorUrl).success) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_transit_operator_url',
      message: '公司外链：请填写有效的 http/https 完整网址，或留空。',
    };
  }
  const directionLabels = transitLineDraftSchema.shape.directionLabels.safeParse(
    input.patch.directionLabels,
  );
  if (!directionLabels.success) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_transit_direction_labels',
      message: '方向标签：每个方向请填写不超过 40 个字符的文本，或留空。',
    };
  }
  let revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  if (!canEditTransitRevisionLine(revision.status)) {
    return invalidTransition('当前交通数据版本状态不允许编辑线路。');
  }

  const mutationId = input.patch.clientMutationId;
  if (mutationId) {
    const saved = revision.lines.find((item) => item.lastClientMutationId === mutationId);
    if (saved) {
      if (input.lineSourceId && saved.sourceId !== input.lineSourceId) {
        return invalidTransition('保存请求与目标线路不匹配。');
      }
      return { ok: true, revision };
    }
  }
  const stationDrafts = input.patch.stationDrafts ?? [];
  const draftClientIds = stationDrafts.map((draft) => draft.clientId.trim());
  if (new Set(draftClientIds).size !== draftClientIds.length) {
    return invalidTransition('可视化编辑器提交了重复的站点草稿 ID。');
  }
  const stationRefs = new Set(input.patch.stationSourceIds.map((id) => id.trim()));
  if (draftClientIds.some((id) => !stationRefs.has(`draft:${id}`))) {
    return invalidTransition('线路包含未使用的站点草稿，请检查站序。');
  }
  // 地图拖动的既有站也一起提交；后续线路校验失败时，不能先写入共享坐标。
  const edits = new Map<string, NonNullable<TransitLineDraftInput['stationUpdates']>[number]>();
  for (const edit of input.patch.stationUpdates ?? []) {
    const previous = edits.get(edit.stationSourceId);
    if (previous && !isDeepStrictEqual(previous, edit))
      return invalidTransition('同一车站的多次停靠修改不一致。');
    edits.set(edit.stationSourceId, edit);
  }
  for (const [id, edit] of edits) {
    const station = revision.stations.find((item) => item.sourceId === id);
    if (!station || !stationRefs.has(id)) return invalidTransition('不能修改站序以外的车站。');
    const result = await updateStationInTransaction({
      revisionId: input.revisionId,
      actorId: input.actorId,
      ...edit,
      y: station.y,
      operationStatus: edit.operationStatus ?? station.operationStatus ?? 'operating',
      boundPoiRefs: edit.boundPoiRefs ?? getTransitStationPoiRefs(station),
    });
    if (!result.ok || !result.revision) return result;
    revision = result.revision;
  }
  const stationSourceIdByDraftRef = new Map<string, string>();
  const createdStations: TransitDataRevision['stations'] = stationDrafts.map((draft) => {
    const sourceId = `visual-station-${randomUUID()}`;
    stationSourceIdByDraftRef.set(`draft:${draft.clientId.trim()}`, sourceId);
    const boundPoiRefs = normalizeTransitStationPoiRefs(
      draft.boundPoiRefs,
      draft.boundPoiMarkerId?.trim() || undefined,
      draft.boundPoiLabel?.trim() || undefined,
    );
    const primaryBoundPoiRef = boundPoiRefs[0];
    if (
      primaryBoundPoiRef &&
      !primaryBoundPoiRef.categoryId &&
      draft.boundPoiMarkerId === primaryBoundPoiRef.markerId
    ) {
      primaryBoundPoiRef.categoryId = draft.boundPoiCategoryId;
    }
    return {
      sourceId,
      name: draft.name.trim(),
      aliases: [],
      operationStatus: draft.operationStatus ?? input.patch.operationStatus,
      x: draft.x,
      z: draft.z,
      boundPoiMarkerId: primaryBoundPoiRef?.markerId,
      boundPoiLabel: primaryBoundPoiRef?.label,
      boundPoiRefs: boundPoiRefs.length > 0 ? boundPoiRefs : undefined,
    };
  });
  const resolveStationSourceId = (sourceId: string) =>
    stationSourceIdByDraftRef.get(sourceId.trim()) ?? sourceId.trim();
  const resolvedPatch = {
    ...input.patch,
    directionLabels: directionLabels.data,
    stationSourceIds: input.patch.stationSourceIds.map(resolveStationSourceId),
    routeNodes: input.patch.routeNodes?.map((node) =>
      node.kind === 'station'
        ? { ...node, stationSourceId: resolveStationSourceId(node.stationSourceId) }
        : node,
    ),
    oneWayStops: input.patch.oneWayStops?.map((stop) => ({
      ...stop,
      stationSourceId: resolveStationSourceId(stop.stationSourceId),
    })),
    stopDirections: input.patch.stopDirections?.map((stop) => ({
      ...stop,
      stationSourceId: resolveStationSourceId(stop.stationSourceId),
    })),
    stopLocationRefs: input.patch.stopLocationRefs?.map((item) => ({
      ...item,
      refs: item.refs.map((ref) => ({ ...ref })),
      stationSourceId: resolveStationSourceId(item.stationSourceId),
    })),
    segmentPaths: input.patch.segmentPaths?.map((path) => ({
      ...path,
      fromStationSourceId: resolveStationSourceId(path.fromStationSourceId),
      toStationSourceId: resolveStationSourceId(path.toStationSourceId),
    })),
  };
  const nextStations = [...revision.stations, ...createdStations];
  const nextStationSourceIds = resolvedPatch.stationSourceIds
    .map((stationSourceId) => stationSourceId.trim())
    .filter(Boolean);
  if (nextStationSourceIds.length < 2) {
    return invalidTransition('线路至少需要 2 个站点。');
  }

  const stationById = new Map(nextStations.map((station) => [station.sourceId, station]));
  const missingStationIds = nextStationSourceIds.filter(
    (stationSourceId) => !stationById.has(stationSourceId),
  );
  if (missingStationIds.length > 0) {
    return invalidTransition(`线路引用了不存在的站点：${missingStationIds.slice(0, 6).join('、')}`);
  }
  const invalidStopLocationStationIds = (resolvedPatch.stopLocationRefs ?? [])
    .map((item) => item.stationSourceId)
    .filter((stationSourceId) => !nextStationSourceIds.includes(stationSourceId));
  if (invalidStopLocationStationIds.length > 0) {
    return invalidTransition(
      `停靠位置引用了不在线路中的站点：${invalidStopLocationStationIds.slice(0, 6).join('、')}`,
    );
  }
  const newBindings = [
    ...createdStations.flatMap((station) => station.boundPoiRefs ?? []),
    ...(resolvedPatch.stopLocationRefs ?? []).flatMap((item) => item.refs),
  ];
  const bindingError = await resolveStationBindings(newBindings, [input.patch.mode]);
  if (bindingError) return invalidTransition(bindingError);
  const incompatibleStopLocation = newBindings.find((ref) => {
    const markerModes = getTransitPoiMarkerModes({ categoryId: ref.categoryId });
    return markerModes.length > 0 && !markerModes.includes(input.patch.mode);
  });
  if (incompatibleStopLocation) {
    return {
      ok: false,
      status: 422,
      error: 'transit_line_stop_location_mode_mismatch',
      message: `线路交通方式与停靠位置「${incompatibleStopLocation.label}」的分类不匹配。`,
    };
  }

  const line = input.lineSourceId
    ? revision.lines.find((item) => item.sourceId === input.lineSourceId)
    : undefined;
  if (input.lineSourceId && !line) {
    return {
      ok: false,
      status: 404,
      error: 'transit_line_not_found',
      message: '交通数据版本中不存在该线路。',
    };
  }

  const nextLine = buildTransitLineSnapshot(line, resolvedPatch, nextStationSourceIds);
  nextLine.lastClientMutationId = mutationId ?? line?.lastClientMutationId;
  const changedFields = line ? getChangedTransitLineFields(line, nextLine) : [];
  if (line && changedFields.length === 0) {
    return { ok: true, revision };
  }

  const nextLines = line
    ? revision.lines.map((item) => (item.sourceId === line.sourceId ? nextLine : item))
    : [...revision.lines, nextLine];
  const publishedValidationError = getPublishedTransitRevisionMutationError(
    revision,
    nextLines,
    nextStations,
  );
  if (publishedValidationError) {
    return invalidTransition(publishedValidationError);
  }

  const selectedStops = new Set(
    resolvedPatch.stopLocationRefs
      ?.filter((stop) => stop.refs.length)
      .map((stop) => stop.stationSourceId),
  );
  for (const [index, station] of createdStations.entries()) {
    const draft = stationDrafts[index]!;
    if (station.boundPoiRefs?.length) {
      station.boundPoiLabel = station.boundPoiRefs[0]!.label;
      continue;
    }
    if (draft.boundPoiMarkerId)
      return invalidTransition(`站点「${station.name}」的地点绑定不完整。`);
    if (draft.createPoi === false || selectedStops.has(station.sourceId)) continue;
    const error = await createLinkedStationPoi(station, nextLine, input.actorId);
    if (error) return invalidTransition(error);
  }

  const updatedAt = new Date().toISOString();
  const updated = await updateTransitDataRevision(input.revisionId, (current) =>
    applyTransitLineMutation(current, nextLines, nextStations),
  );

  if (updated) {
    for (const station of createdStations) {
      await emitEvent('TransitDataRevisionStationCreated', input.actorId, {
        datasetId: updated.datasetId,
        revisionId: updated.revisionId,
        stationSourceId: station.sourceId,
        stationName: station.name,
        x: station.x as number,
        z: station.z as number,
        boundPoiMarkerId: station.boundPoiMarkerId,
        createdBy: input.actorId,
        createdAt: updatedAt,
      });
    }
    if (line) {
      await emitEvent('TransitDataRevisionLineUpdated', input.actorId, {
        datasetId: updated.datasetId,
        revisionId: updated.revisionId,
        lineSourceId: line.sourceId,
        lineName: nextLine.name,
        updatedBy: input.actorId,
        updatedAt,
        changedFields,
        stationCountBefore: line.stationSourceIds.length,
        stationCountAfter: nextLine.stationSourceIds.length,
      });
      const previousOperationStatus = line.operationStatus ?? 'operating';
      const nextOperationStatus = nextLine.operationStatus ?? 'operating';
      if (previousOperationStatus !== nextOperationStatus) {
        await emitEvent('TransitOperationStatusChanged', input.actorId, {
          entityType: 'line',
          entityId: line.sourceId,
          entityName: nextLine.name,
          revisionId: updated.revisionId,
          previousStatus: previousOperationStatus,
          nextStatus: nextOperationStatus,
          changedBy: input.actorId,
          changedAt: updatedAt,
        });
      }
    } else {
      await emitEvent('TransitDataRevisionLineCreated', input.actorId, {
        datasetId: updated.datasetId,
        revisionId: updated.revisionId,
        lineSourceId: nextLine.sourceId,
        lineName: nextLine.name,
        mode: nextLine.mode,
        stationCount: nextLine.stationSourceIds.length,
        createdBy: input.actorId,
        createdAt: updatedAt,
      });
    }
  }

  return { ok: true, revision: updated };
}

export function deleteTransitLine(input: Parameters<typeof deleteLineInTransaction>[0]) {
  return runTransitPoiTransaction(() => deleteLineInTransaction(input));
}

async function deleteLineInTransaction(input: {
  revisionId: string;
  actorId: string;
  lineSourceId: string;
}): Promise<TransitDataActionResult> {
  const revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  if (!canEditTransitRevisionLine(revision.status)) {
    return invalidTransition('当前交通数据版本状态不允许删除线路。');
  }

  const line = revision.lines.find((item) => item.sourceId === input.lineSourceId);
  if (!line) {
    return {
      ok: false,
      status: 404,
      error: 'transit_line_not_found',
      message: '交通数据版本中不存在该线路。',
    };
  }

  const deletedAt = new Date().toISOString();
  const lineStatus = getTransitLineApprovalStatus(line, revision.status);
  const nextLines =
    lineStatus === 'published'
      ? revision.lines.map((item) =>
          item.sourceId === input.lineSourceId
            ? withTransitItemApprovalFields(item, 'archived', input.actorId, deletedAt)
            : item,
        )
      : revision.lines.filter((item) => item.sourceId !== input.lineSourceId);
  const publishedValidationError = getPublishedTransitRevisionMutationError(revision, nextLines);
  if (publishedValidationError) {
    return invalidTransition(publishedValidationError);
  }
  const updated = await updateTransitDataRevision(input.revisionId, (current) =>
    applyTransitLineMutation(current, nextLines),
  );

  if (updated) {
    await emitEvent('TransitDataRevisionLineDeleted', input.actorId, {
      datasetId: updated.datasetId,
      revisionId: updated.revisionId,
      lineSourceId: line.sourceId,
      lineName: line.name,
      deletedBy: input.actorId,
      deletedAt,
      stationCount: line.stationSourceIds.length,
    });
  }

  return { ok: true, revision: updated };
}

type LineApprovalInput = {
  revisionId: string;
  actorId: string;
  lineSourceId: string;
  reason?: string;
} & (
  | { action: 'submit' | 'approve' | 'reject' | 'publish' | 'archive' }
  | { action: 'approve_publish'; expectedPoiIds: string[] }
);

export function updateTransitLineApprovalStatus(input: LineApprovalInput) {
  return runTransitPoiTransaction(() => approveLineInTransaction(input));
}

async function approveLineInTransaction(
  input: LineApprovalInput,
): Promise<TransitDataActionResult> {
  const revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  const line = revision.lines.find((item) => item.sourceId === input.lineSourceId);
  if (!line) {
    return {
      ok: false,
      status: 404,
      error: 'transit_line_not_found',
      message: '交通数据版本中不存在该线路。',
    };
  }

  const previousStatus = getTransitLineApprovalStatus(line, revision.status);
  if (input.action === 'approve_publish') {
    if (
      previousStatus === 'archived' ||
      previousStatus === 'rejected' ||
      revision.status === 'archived' ||
      revision.status === 'superseded'
    ) {
      return invalidTransition('请先修正已驳回的线路并重新提交，或切换到可用版本。');
    }
    const error = await checkLinePois(
      revision,
      line,
      input.actorId,
      input.action,
      input.expectedPoiIds,
    );
    if (error) return invalidTransition(error);
    // 逐步执行既有状态机，保留单独的审核人、审核时间和事件。重试时跳过已完成步骤。
    const steps = ['submit', 'approve', 'publish'] as const;
    const start = { imported: 0, pending_review: 1, approved: 2, published: 3 }[previousStatus];
    let result: TransitDataActionResult = { ok: true, revision };
    for (const action of steps.slice(start)) {
      result = await approveLineInTransaction({ ...input, action });
      if (!result.ok) break;
    }
    return result;
  }
  const nextStatus = getNextTransitItemApprovalStatus(previousStatus, input.action);
  if (!nextStatus) {
    return invalidTransition('当前线路状态不允许执行该审批动作。');
  }
  if (input.action === 'submit' || input.action === 'publish') {
    const error = await checkLinePois(revision, line, input.actorId, input.action);
    if (error) return invalidTransition(error);
  }

  const changedAt = new Date().toISOString();
  const nextLines = revision.lines.map((item) =>
    item.sourceId === input.lineSourceId
      ? withTransitItemApprovalFields(item, nextStatus, input.actorId, changedAt, input.reason)
      : item,
  );
  const updated = await updateTransitDataRevision(input.revisionId, (current) => ({
    ...current,
    lines: nextLines,
  }));

  if (updated) {
    await emitEvent('TransitLineApprovalChanged', input.actorId, {
      datasetId: updated.datasetId,
      revisionId: updated.revisionId,
      lineSourceId: line.sourceId,
      lineName: line.name,
      previousStatus,
      nextStatus,
      actorId: input.actorId,
      changedAt,
      reason: input.reason,
    });
  }

  return { ok: true, revision: updated };
}

/**
 * 批量审批线路：整批一次写入；任一条线路状态不允许该动作时整批拒绝，避免半成功。
 */
export function updateTransitLineApprovalStatuses(
  input: Parameters<typeof approveLinesInTransaction>[0],
) {
  return runTransitPoiTransaction(() => approveLinesInTransaction(input));
}

async function approveLinesInTransaction(input: {
  revisionId: string;
  actorId: string;
  lineSourceIds: string[];
  action: 'submit' | 'approve' | 'reject' | 'publish' | 'archive';
  reason?: string;
}): Promise<TransitDataActionResult> {
  const revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  const targetIds = Array.from(new Set(input.lineSourceIds));
  const previousStatuses: Record<string, string> = {};
  let nextStatus: string | undefined;
  for (const lineSourceId of targetIds) {
    const line = revision.lines.find((item) => item.sourceId === lineSourceId);
    if (!line) {
      return {
        ok: false,
        status: 404,
        error: 'transit_line_not_found',
        message: `交通数据版本中不存在线路 ${lineSourceId}。`,
      };
    }
    const previousStatus = getTransitLineApprovalStatus(line, revision.status);
    const status = getNextTransitItemApprovalStatus(previousStatus, input.action);
    if (!status) {
      return invalidTransition('当前线路状态不允许执行该审批动作。');
    }
    if (nextStatus && status !== nextStatus) {
      return invalidTransition('所选线路的审批结果不一致，请分批处理。');
    }
    if (input.action === 'submit' || input.action === 'publish') {
      const error = await checkLinePois(revision, line, input.actorId, input.action);
      if (error) return invalidTransition(error);
    }
    nextStatus = status;
    previousStatuses[lineSourceId] = previousStatus;
  }

  if (!nextStatus) {
    return invalidTransition('没有可处理的线路。');
  }

  const changedAt = new Date().toISOString();
  const nextLines = revision.lines.map((line) =>
    targetIds.includes(line.sourceId)
      ? withTransitItemApprovalFields(
          line,
          nextStatus as TransitItemApprovalStatus,
          input.actorId,
          changedAt,
          input.reason,
        )
      : line,
  );
  const updated = await updateTransitDataRevision(input.revisionId, (current) => ({
    ...current,
    lines: nextLines,
  }));

  if (updated) {
    await emitEvent('TransitLinesApprovalBatchChanged', input.actorId, {
      datasetId: updated.datasetId,
      revisionId: updated.revisionId,
      lineSourceIds: targetIds,
      previousStatuses: previousStatuses as Record<string, TransitItemApprovalStatus>,
      nextStatus: nextStatus as TransitItemApprovalStatus,
      action: input.action,
      actorId: input.actorId,
      changedAt,
      reason: input.reason,
    });
  }

  return { ok: true, revision: updated };
}

export async function updateTransitLineStationOrder(input: {
  revisionId: string;
  lineSourceId: string;
  actorId: string;
  stationSourceIds: string[];
}): Promise<TransitDataActionResult> {
  const revision = await findTransitDataRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  const line = revision.lines.find((item) => item.sourceId === input.lineSourceId);
  if (!line) {
    return {
      ok: false,
      status: 404,
      error: 'transit_line_not_found',
      message: '交通数据版本中不存在该线路。',
    };
  }

  return saveTransitLine({
    revisionId: input.revisionId,
    actorId: input.actorId,
    lineSourceId: input.lineSourceId,
    patch: {
      mode: line.mode,
      name: line.name,
      operationStatus: line.operationStatus ?? 'operating',
      color: line.color,
      maxCarCount: line.maxCarCount,
      routeMode: line.routeMode,
      // 只改站序：不要把旧位置的节点和限向作为新站序的显式编辑重新提交。
      stationSourceIds: input.stationSourceIds,
      segmentPaths: line.segmentPaths,
      operator: line.operator,
      operatorUrl: line.operatorUrl,
      fare: line.fare,
      firstBus: line.firstLastBus?.first,
      lastBus: line.firstLastBus?.last,
      departureTimes: line.departureTimes,
      departureRules: line.departureRules,
      departureTimesByDirection: line.departureTimesByDirection,
      departureRulesByDirection: line.departureRulesByDirection,
      tripLabelConfigByDirection: line.tripLabelConfigByDirection,
      tripLabelsByDirection: line.tripLabelsByDirection,
      operatingDateRule: line.operatingDateRule,
      bookingUrl: line.bookingUrl,
    },
  });
}

function groupStationVisits<T extends { stationSourceId: string }>(items: T[] = []) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(item.stationSourceId);
    if (group) group.push(item);
    else groups.set(item.stationSourceId, [item]);
  }
  return groups;
}

function buildTransitLineSnapshot(
  previous: TransitDataRevision['lines'][number] | undefined,
  patch: {
    mode: TransitDataRevision['lines'][number]['mode'];
    name: string;
    operationStatus: TransitDataRevision['lines'][number]['operationStatus'];
    color?: string;
    maxCarCount?: number;
    routeMode?: TransitDataRevision['lines'][number]['routeMode'];
    routeNodes?: TransitDataRevision['lines'][number]['routeNodes'];
    stationSourceIds: string[];
    oneWayStops?: Array<{
      stationSourceId: string;
      oneWay?: 'up' | 'down' | null;
    }>;
    stopDirections?: Array<{
      stationSourceId: string;
      down: boolean;
      up: boolean;
    }>;
    stopLocationRefs?: Array<{
      stationSourceId: string;
      refs: NonNullable<TransitDataRevision['lines'][number]['stops'][number]['stopLocationRefs']>;
    }>;
    segmentPaths?: TransitDataRevision['lines'][number]['segmentPaths'];
    operator?: string;
    operatorUrl?: string;
    directionLabels?: TransitDataRevision['lines'][number]['directionLabels'];
    fare?: string;
    firstBus?: string;
    lastBus?: string;
    departureTimes?: string[];
    departureRules?: TransitDataRevision['lines'][number]['departureRules'];
    departureTimesByDirection?: TransitDataRevision['lines'][number]['departureTimesByDirection'];
    departureRulesByDirection?: TransitDataRevision['lines'][number]['departureRulesByDirection'];
    tripLabelConfigByDirection?: TransitDataRevision['lines'][number]['tripLabelConfigByDirection'];
    tripLabelsByDirection?: TransitDataRevision['lines'][number]['tripLabelsByDirection'];
    specialTripsByDirection?: TransitDataRevision['lines'][number]['specialTripsByDirection'];
    operatingDateRule?: string;
    bookingUrl?: string;
  },
  stationSourceIds: string[],
): TransitDataRevision['lines'][number] {
  const previousVisits = groupStationVisits(previous?.stops);
  const oneWayVisits = groupStationVisits(patch.oneWayStops);
  const directionVisits = groupStationVisits(patch.stopDirections);
  const locationVisits = groupStationVisits(patch.stopLocationRefs);
  const stationNodes = patch.routeNodes?.filter((node) => node.kind === 'station');
  const hasCompleteNodes =
    stationNodes?.length === stationSourceIds.length &&
    stationNodes.every((node, index) => node.stationSourceId === stationSourceIds[index]);
  const counts = new Map<string, number>();
  for (const id of stationSourceIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  // 旧班次工作台只列出有限向或停靠位置的站。若稀疏清单未变，沿用逐次停靠配置。
  const keepVisitLocations = new Set<string>();
  for (const [id, count] of counts) {
    const prior = previousVisits.get(id);
    if (count < 2 || prior?.length !== count) continue;
    const restrictions = oneWayVisits.get(id);
    if (restrictions && restrictions.length < count) {
      const saved = prior.flatMap((stop) => (stop.oneWay ? [stop.oneWay] : []));
      const submitted = restrictions.map((item) => item.oneWay);
      if (isDeepStrictEqual(submitted, saved)) oneWayVisits.delete(id);
    }
    const locations = locationVisits.get(id);
    if (locations && locations.length < count) {
      const saved = prior.flatMap((stop) =>
        stop.stopLocationRefs?.length ? [stop.stopLocationRefs] : [],
      );
      const submitted = locations.map((item) => item.refs);
      if (isDeepStrictEqual(submitted, saved)) keepVisitLocations.add(id);
    }
  }
  const visited = new Map<string, number>();
  const stops = stationSourceIds.map((stationSourceId, index) => {
    // 调序后仍按同站第几次经过配对，不能按全线下标或同站最后一条记录覆盖。
    const visit = visited.get(stationSourceId) ?? 0;
    visited.set(stationSourceId, visit + 1);
    const count = counts.get(stationSourceId) ?? 1;
    const stop = previousVisits.get(stationSourceId)?.[visit];
    const node = hasCompleteNodes ? stationNodes[index] : undefined;
    const restrictions = oneWayVisits.get(stationSourceId);
    const restriction = restrictions?.[visit] ?? restrictions?.[0];
    let oneWay = stop?.oneWay;
    if (node && (count > 1 || !restriction)) {
      // 完整节点能区分同站不同次停靠；普通站保留旧客户端显式 oneWayStops 的优先级。
      oneWay = node.direction === 'both' ? undefined : node.direction;
    } else if (restriction) {
      oneWay = restriction.oneWay ?? undefined;
    }
    const directions = directionVisits.get(stationSourceId);
    const flags = directions?.[visit] ?? directions?.[0];
    const locations = locationVisits.get(stationSourceId);
    const refs = locations?.[visit] ?? locations?.[0];
    return {
      ...stop,
      stationSourceId,
      sequence: index + 1,
      oneWay,
      stopDirections: flags
        ? { down: flags.down !== false, up: flags.up !== false }
        : (stop?.stopDirections ?? { down: true, up: true }),
      stopLocationRefs:
        patch.stopLocationRefs === undefined || keepVisitLocations.has(stationSourceId)
          ? stop?.stopLocationRefs
          : refs && normalizeTransitLineStopLocationRefs(refs.refs),
    };
  });
  const departureTimes = Array.from(
    new Set((patch.departureTimes ?? []).map((item) => item.trim()).filter(Boolean)),
  );
  const departureTimesByDirection = normalizeDepartureTimesByDirection(
    patch.departureTimesByDirection ?? previous?.departureTimesByDirection,
  );
  const routeMode =
    patch.routeMode ?? previous?.routeMode ?? defaultTransitLineRouteMode(patch.mode);
  const canReusePath =
    previous &&
    isDeepStrictEqual(previous.stationSourceIds, stationSourceIds) &&
    (patch.segmentPaths === undefined ||
      isDeepStrictEqual(patch.segmentPaths, previous.segmentPaths));
  const segmentPaths = canReusePath
    ? (previous.segmentPaths ?? [])
    : normalizeTransitLineSegmentPaths(
        patch.segmentPaths ?? previous?.segmentPaths,
        stationSourceIds,
      );
  // 仅修改文案或班次时不重建历史路径，避免丢失未反映在站序里的节点。
  const keepNodes = canReusePath && !patch.routeNodes && !patch.oneWayStops;
  const routeNodes = keepNodes
    ? previous.routeNodes
    : normalizeTransitLineRouteNodes(
        patch.routeNodes ?? (canReusePath ? previous.routeNodes : undefined),
        stops,
        segmentPaths,
      );
  const departureRules = (patch.departureRules ?? [])
    .map((rule) => ({
      sourceText: rule.sourceText.trim(),
      startTime: rule.startTime.trim(),
      intervalMinutes: rule.intervalMinutes,
      additionalDepartures: rule.additionalDepartures,
    }))
    .filter((rule) => Boolean(rule.sourceText && rule.startTime));
  const departureRulesByDirection = normalizeDepartureRulesByDirection(
    patch.departureRulesByDirection ?? previous?.departureRulesByDirection,
  );
  const tripLabelConfigByDirection = normalizeTripLabelConfigByDirection(
    patch.tripLabelConfigByDirection ?? previous?.tripLabelConfigByDirection,
  );
  const tripLabelsByDirection = normalizeTripLabelsByDirection(
    patch.tripLabelsByDirection ?? previous?.tripLabelsByDirection,
  );
  const specialTripsByDirection = normalizeSpecialTripsByDirection(
    patch.specialTripsByDirection ?? previous?.specialTripsByDirection,
  );
  // 旧客户端和站序编辑可省略标签；只清除显式提交空字符串的方向。
  const directionLabels = { ...previous?.directionLabels };
  for (const direction of ['down', 'up'] as const) {
    const label = patch.directionLabels?.[direction];
    if (label === undefined) continue;
    if (label) directionLabels[direction] = label;
    else delete directionLabels[direction];
  }

  return {
    sourceId: previous?.sourceId ?? `manual_line_${randomUUID()}`,
    approvalStatus: previous?.approvalStatus ?? 'imported',
    submittedBy: previous?.submittedBy,
    submittedAt: previous?.submittedAt,
    reviewedBy: previous?.reviewedBy,
    reviewedAt: previous?.reviewedAt,
    reviewReason: previous?.reviewReason,
    publishedAt: previous?.publishedAt,
    archivedAt: previous?.archivedAt,
    mode: patch.mode,
    name: patch.name.trim(),
    circularDirection: previous?.circularDirection,
    directionLabels: directionLabels.down || directionLabels.up ? directionLabels : undefined,
    operationStatus: patch.operationStatus ?? 'operating',
    color: patch.color?.trim() || undefined,
    maxCarCount:
      patch.maxCarCount !== undefined && Number.isInteger(patch.maxCarCount)
        ? Math.max(1, Math.min(64, patch.maxCarCount))
        : previous?.maxCarCount,
    routeMode,
    routeNodes,
    stationSourceIds,
    stops: keepNodes && !patch.stopDirections && !patch.stopLocationRefs ? previous.stops : stops,
    segmentPaths: segmentPaths.length > 0 ? segmentPaths : undefined,
    operator: patch.operator?.trim() || undefined,
    operatorUrl:
      patch.operatorUrl === undefined
        ? previous?.operatorUrl
        : patch.operatorUrl.trim() || undefined,
    fare: patch.fare?.trim() || undefined,
    firstLastBus:
      patch.firstBus?.trim() || patch.lastBus?.trim()
        ? {
            first: patch.firstBus?.trim() || undefined,
            last: patch.lastBus?.trim() || undefined,
          }
        : undefined,
    departureTimes: departureTimes.length > 0 ? departureTimes : undefined,
    departureRules: departureRules.length > 0 ? departureRules : undefined,
    departureTimesByDirection:
      departureTimesByDirection.down || departureTimesByDirection.up
        ? departureTimesByDirection
        : undefined,
    departureRulesByDirection:
      departureRulesByDirection.down || departureRulesByDirection.up
        ? departureRulesByDirection
        : undefined,
    tripLabelConfigByDirection:
      tripLabelConfigByDirection.down || tripLabelConfigByDirection.up
        ? tripLabelConfigByDirection
        : undefined,
    tripLabelsByDirection:
      tripLabelsByDirection.down || tripLabelsByDirection.up ? tripLabelsByDirection : undefined,
    specialTripsByDirection:
      specialTripsByDirection.down || specialTripsByDirection.up
        ? specialTripsByDirection
        : undefined,
    operatingDateRule: patch.operatingDateRule?.trim() || undefined,
    bookingUrl: patch.bookingUrl?.trim() || undefined,
    sourcePath: previous?.sourcePath,
  };
}

function normalizeTransitLineStopLocationRefs(
  refs: NonNullable<TransitDataRevision['lines'][number]['stops'][number]['stopLocationRefs']>,
): NonNullable<TransitDataRevision['lines'][number]['stops'][number]['stopLocationRefs']> {
  const seen = new Set<string>();
  return refs.flatMap((ref) => {
    const markerId = ref.markerId.trim();
    const label = ref.label.trim();
    const key = `${ref.scope}\u0000${markerId}`;
    if (!markerId || !label || seen.has(key)) {
      return [];
    }

    seen.add(key);
    return [
      {
        scope: ref.scope,
        markerId,
        label,
        categoryId: ref.categoryId?.trim() || undefined,
      },
    ];
  });
}

function normalizeDepartureTimesByDirection(
  value: TransitDataRevision['lines'][number]['departureTimesByDirection'] | undefined,
): NonNullable<TransitDataRevision['lines'][number]['departureTimesByDirection']> {
  const normalize = (items: string[] | undefined) => {
    const values = Array.from(new Set((items ?? []).map((item) => item.trim()).filter(Boolean)));
    return values.length > 0 ? values : undefined;
  };
  return {
    down: normalize(value?.down),
    up: normalize(value?.up),
  };
}

function normalizeDepartureRulesByDirection(
  value: TransitDataRevision['lines'][number]['departureRulesByDirection'] | undefined,
): NonNullable<TransitDataRevision['lines'][number]['departureRulesByDirection']> {
  const normalize = (items: TransitDataRevision['lines'][number]['departureRules'] | undefined) => {
    const rules = (items ?? [])
      .map((rule) => ({
        sourceText: rule.sourceText.trim(),
        startTime: rule.startTime.trim(),
        intervalMinutes: rule.intervalMinutes,
        additionalDepartures: rule.additionalDepartures,
      }))
      .filter((rule) => Boolean(rule.sourceText && rule.startTime));
    return rules.length > 0 ? rules : undefined;
  };
  return {
    down: normalize(value?.down),
    up: normalize(value?.up),
  };
}

/**
 * 班次标签配置：只有选中了标签池的方向才保留记录；池标识去重后按顺序保存。
 */
function normalizeTripLabelConfigByDirection(
  value: TransitDataRevision['lines'][number]['tripLabelConfigByDirection'],
): NonNullable<TransitDataRevision['lines'][number]['tripLabelConfigByDirection']> {
  const normalize = (
    selection: NonNullable<
      TransitDataRevision['lines'][number]['tripLabelConfigByDirection']
    >['down'],
  ) => {
    if (!selection) {
      return undefined;
    }
    const poolIds = Array.from(
      new Set((selection.poolIds ?? []).map((poolId) => poolId.trim()).filter(Boolean)),
    ).slice(0, 16);
    if (poolIds.length === 0) {
      return undefined;
    }
    return {
      poolIds,
      mode: selection.mode === 'random' ? ('random' as const) : ('sequential' as const),
    };
  };

  return { down: normalize(value?.down), up: normalize(value?.up) };
}

/**
 * 手动班次标签：以 HH:mm 发车时刻为键，手动值优先且不参与自动抽取。
 */
function normalizeTripLabelsByDirection(
  value: TransitDataRevision['lines'][number]['tripLabelsByDirection'],
): NonNullable<TransitDataRevision['lines'][number]['tripLabelsByDirection']> {
  const normalize = (labels: Record<string, string> | undefined) => {
    if (!labels) {
      return undefined;
    }
    const entries = Object.entries(labels)
      .map(([time, label]) => [time.trim(), label.trim()] as const)
      .filter(([time, label]) => /^\d{1,2}:\d{2}$/u.test(time) && Boolean(label))
      .slice(0, 500);
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  };

  return { down: normalize(value?.down), up: normalize(value?.up) };
}

/**
 * 线路规则中的特殊班次标注：以 HH:mm 发车时刻为键，
 * 保留班次性质、备注与短交路经停站；空项直接丢弃。
 */
function normalizeSpecialTripsByDirection(
  value: TransitDataRevision['lines'][number]['specialTripsByDirection'],
): NonNullable<TransitDataRevision['lines'][number]['specialTripsByDirection']> {
  const normalize = (
    trips: NonNullable<TransitDataRevision['lines'][number]['specialTripsByDirection']>['down'],
  ) => {
    if (!trips) {
      return undefined;
    }
    const entries = Object.entries(trips)
      .filter(([time]) => /^\d{1,2}:\d{2}$/u.test(time.trim()))
      .map(([time, trip]) => {
        const serviceNature = trip.serviceNature?.trim() || undefined;
        const routeNote = trip.routeNote?.trim() || undefined;
        const stationNames = Array.from(
          new Set((trip.stationNames ?? []).map((name) => name.trim()).filter(Boolean)),
        );
        const special = {
          ...(serviceNature ? { serviceNature } : {}),
          ...(routeNote ? { routeNote } : {}),
          ...(stationNames.length >= 2 ? { stationNames } : {}),
        };
        return [time.trim(), special] as const;
      })
      .filter(([, trip]) => Object.keys(trip).length > 0)
      .slice(0, 500);
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  };

  return { down: normalize(value?.down), up: normalize(value?.up) };
}

function getChangedTransitLineFields(
  previous: TransitDataRevision['lines'][number],
  next: TransitDataRevision['lines'][number],
): TransitLineEditableField[] {
  const fields: TransitLineEditableField[] = [
    'mode',
    'name',
    'operationStatus',
    'color',
    'maxCarCount',
    'routeMode',
    'routeNodes',
    'stationSourceIds',
    'stops',
    'segmentPaths',
    'operator',
    'operatorUrl',
    'fare',
    'firstLastBus',
    'departureTimes',
    'departureRules',
    'departureTimesByDirection',
    'departureRulesByDirection',
    'directionLabels',
    'tripLabelConfigByDirection',
    'tripLabelsByDirection',
    'specialTripsByDirection',
    'operatingDateRule',
    'bookingUrl',
  ];

  return fields.filter((field) => {
    const previousValue = previous[field];
    const nextValue = next[field];
    return JSON.stringify(previousValue ?? null) !== JSON.stringify(nextValue ?? null);
  });
}

function findTransitRevisionStation(
  stations: TransitDataRevision['stations'],
  stationName: string,
): TransitDataRevision['stations'][number] | undefined {
  const matchKeys = new Set(getTransitStationNameMatchKeys(stationName));
  return stations.find((station) =>
    getTransitStationNameMatchKeys(station.name).some((key) => matchKeys.has(key)),
  );
}

function getAllTransitStationDetailFields(): ReturnType<
  typeof getChangedTransitStationDetailFields
> {
  return [
    'platformSide',
    'overGround',
    'layers',
    'facilities',
    'facilitiesUpwards',
    'transfers',
    'exits',
    'surroundingStationNames',
    'swapExitLayers',
    'flipTemplateForUpwards',
  ];
}

function getChangedTransitStationDetailFields(
  previous: NonNullable<TransitDataRevision['stationDetails']>[number],
  next: NonNullable<TransitDataRevision['stationDetails']>[number],
): Array<
  | 'platformSide'
  | 'overGround'
  | 'layers'
  | 'facilities'
  | 'facilitiesUpwards'
  | 'transfers'
  | 'exits'
  | 'surroundingStationNames'
  | 'swapExitLayers'
  | 'flipTemplateForUpwards'
> {
  const fields = [
    'platformSide',
    'overGround',
    'layers',
    'facilities',
    'facilitiesUpwards',
    'transfers',
    'exits',
    'surroundingStationNames',
    'swapExitLayers',
    'flipTemplateForUpwards',
  ] as const;
  return fields.filter(
    (field) => JSON.stringify(previous[field] ?? null) !== JSON.stringify(next[field] ?? null),
  );
}

function normalizeTransitLineSegmentPaths(
  segmentPaths: TransitDataRevision['lines'][number]['segmentPaths'] | undefined,
  stationSourceIds: string[],
): NonNullable<TransitDataRevision['lines'][number]['segmentPaths']> {
  if (!segmentPaths?.length) {
    return [];
  }

  const adjacentSegmentKeys = new Set(
    stationSourceIds
      .slice(0, -1)
      .map((stationSourceId, index) =>
        getTransitLineSegmentKey(stationSourceId, stationSourceIds[index + 1] ?? ''),
      ),
  );
  const normalized: NonNullable<TransitDataRevision['lines'][number]['segmentPaths']> = [];
  const seen = new Set<string>();

  for (const path of segmentPaths) {
    const fromStationSourceId = path.fromStationSourceId.trim();
    const toStationSourceId = path.toStationSourceId.trim();
    const key = getTransitLineSegmentKey(fromStationSourceId, toStationSourceId);
    if (!adjacentSegmentKeys.has(key) || seen.has(key)) {
      continue;
    }

    const waypoints = path.waypoints
      .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.z))
      .map((point) => ({
        x: point.x,
        z: point.z,
        direction: point.direction,
        boundPoiMarkerId: point.boundPoiMarkerId?.trim() || undefined,
        boundPoiLabel: point.boundPoiLabel?.trim() || undefined,
      }));
    const operationStatus = path.operationStatus ?? 'operating';
    const travelMinutes =
      typeof path.travelMinutes === 'number' && Number.isFinite(path.travelMinutes)
        ? path.travelMinutes
        : undefined;
    if (
      path.mode === 'road' &&
      waypoints.length === 0 &&
      operationStatus === 'operating' &&
      travelMinutes === undefined
    ) {
      continue;
    }

    normalized.push({
      fromStationSourceId,
      toStationSourceId,
      mode: path.mode,
      operationStatus,
      travelMinutes,
      waypoints,
      note: path.note?.trim() || undefined,
    });
    seen.add(key);
  }

  return normalized;
}

function defaultTransitLineRouteMode(
  mode: TransitDataRevision['lines'][number]['mode'],
): NonNullable<TransitDataRevision['lines'][number]['routeMode']> {
  return mode === 'bus' || mode === 'coach' ? 'road' : 'straight';
}

function normalizeTransitLineRouteNodes(
  routeNodes: TransitDataRevision['lines'][number]['routeNodes'] | undefined,
  stops: TransitDataRevision['lines'][number]['stops'],
  segmentPaths: NonNullable<TransitDataRevision['lines'][number]['segmentPaths']>,
): NonNullable<TransitDataRevision['lines'][number]['routeNodes']> {
  const stationSourceIds = stops.map((stop) => stop.stationSourceId);
  if (routeNodes?.length) {
    const normalized = routeNodes
      .map((node) =>
        node.kind === 'station'
          ? {
              kind: 'station' as const,
              stationSourceId: node.stationSourceId.trim(),
              direction: node.direction ?? 'both',
            }
          : {
              kind: 'waypoint' as const,
              x: node.x,
              z: node.z,
              direction: node.direction ?? 'both',
              boundPoiMarkerId: node.boundPoiMarkerId?.trim() || undefined,
              boundPoiLabel: node.boundPoiLabel?.trim() || undefined,
            },
      )
      .filter((node) =>
        node.kind === 'station'
          ? stationSourceIds.includes(node.stationSourceId)
          : Number.isFinite(node.x) && Number.isFinite(node.z),
      );
    const normalizedStationIds = normalized
      .filter((node) => node.kind === 'station')
      .map((node) => node.stationSourceId);
    if (isDeepStrictEqual(normalizedStationIds, stationSourceIds)) {
      let index = 0;
      for (const node of normalized) {
        if (node.kind === 'station') node.direction = stops[index++].oneWay ?? 'both';
      }
      return normalized;
    }
  }

  const pathBySegment = new Map(
    segmentPaths.map((path) => [
      getTransitLineSegmentKey(path.fromStationSourceId, path.toStationSourceId),
      path,
    ]),
  );
  return stationSourceIds.flatMap((stationSourceId, index) => {
    const nextStationSourceId = stationSourceIds[index + 1];
    const stationNode = {
      kind: 'station' as const,
      stationSourceId,
      direction: stops[index].oneWay ?? ('both' as const),
    };
    if (!nextStationSourceId) {
      return [stationNode];
    }
    const path = pathBySegment.get(getTransitLineSegmentKey(stationSourceId, nextStationSourceId));
    return [
      stationNode,
      ...(path?.waypoints ?? []).map((point) => ({
        kind: 'waypoint' as const,
        x: point.x,
        z: point.z,
        direction: point.direction ?? 'both',
        boundPoiMarkerId: point.boundPoiMarkerId,
        boundPoiLabel: point.boundPoiLabel,
      })),
    ];
  });
}

function getTransitLineSegmentKey(fromStationSourceId: string, toStationSourceId: string): string {
  return `${fromStationSourceId}\u0000${toStationSourceId}`;
}

function applyTransitLineMutation(
  revision: TransitDataRevision,
  lines: TransitDataRevision['lines'],
  stations: TransitDataRevision['stations'] = revision.stations,
): TransitDataRevision {
  const summary = buildTransitModeSummary(revision.summary, lines, stations);
  const validation = validateTransitSnapshot({
    summary,
    lines,
    stations,
  });
  const nextStatus = getTransitRevisionEditableStatus(revision.status, validation.errorCount);
  const shouldResetReviewTrail =
    revision.status === 'pending_review' || revision.status === 'approved';

  return {
    ...revision,
    lines,
    stations,
    summary,
    validation,
    status: nextStatus,
    submittedAt: shouldResetReviewTrail ? undefined : revision.submittedAt,
    submittedBy: shouldResetReviewTrail ? undefined : revision.submittedBy,
    reviewedAt: shouldResetReviewTrail ? undefined : revision.reviewedAt,
    reviewedBy: shouldResetReviewTrail ? undefined : revision.reviewedBy,
    reviewReason: shouldResetReviewTrail ? undefined : revision.reviewReason,
  };
}

function buildTransitModeSummary(
  previousSummary: TransitModeSnapshotSummary[],
  lines: TransitDataRevision['lines'],
  stations: TransitDataRevision['stations'],
): TransitModeSnapshotSummary[] {
  const labelByMode = new Map(previousSummary.map((item) => [item.mode, item.label]));
  const stationById = new Map(stations.map((station) => [station.sourceId, station]));
  const modes = Array.from(new Set(lines.map((line) => line.mode)));

  return modes.map((mode) => {
    const modeLines = lines.filter((line) => line.mode === mode);
    const stationIds = new Set(
      modeLines.flatMap((line) =>
        line.stationSourceIds.filter((stationSourceId) => stationById.has(stationSourceId)),
      ),
    );
    return {
      mode,
      label: labelByMode.get(mode) ?? defaultTransitModeLabel(mode),
      lineCount: modeLines.length,
      stationCount: stationIds.size,
    };
  });
}

function getTransitRevisionEditableStatus(
  status: TransitDataRevisionStatus,
  errorCount: number,
): TransitDataRevisionStatus {
  if (
    status === 'imported' ||
    status === 'validation_failed' ||
    status === 'pending_review' ||
    status === 'approved'
  ) {
    return errorCount > 0 ? 'validation_failed' : 'imported';
  }

  return status;
}

function getTransitLineApprovalStatus(
  line: TransitDataRevision['lines'][number],
  fallbackStatus: TransitDataRevisionStatus,
): TransitItemApprovalStatus {
  return line.approvalStatus ?? normalizeTransitRevisionStatusForItem(fallbackStatus);
}

function normalizeTransitRevisionStatusForItem(
  status: TransitDataRevisionStatus,
): TransitItemApprovalStatus {
  if (status === 'validation_failed') {
    return 'imported';
  }
  if (status === 'superseded') {
    return 'published';
  }
  return status;
}

function getNextTransitItemApprovalStatus(
  current: TransitItemApprovalStatus,
  action: 'submit' | 'approve' | 'reject' | 'publish' | 'archive',
): TransitItemApprovalStatus | null {
  if (action === 'archive') {
    return current === 'archived' || current === 'published' ? null : 'archived';
  }
  if (action === 'submit') {
    return current === 'imported' || current === 'rejected' ? 'pending_review' : null;
  }
  if (action === 'approve') {
    return current === 'pending_review' ? 'approved' : null;
  }
  if (action === 'reject') {
    return current === 'pending_review' ? 'rejected' : null;
  }
  return current === 'approved' ? 'published' : null;
}

function withTransitItemApprovalFields<T extends object>(
  item: T,
  status: TransitItemApprovalStatus,
  actorId: string,
  changedAt: string,
  reason?: string,
): T & {
  approvalStatus: TransitItemApprovalStatus;
  submittedBy?: string;
  submittedAt?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewReason?: string;
  publishedAt?: string;
  archivedAt?: string;
} {
  return {
    ...item,
    approvalStatus: status,
    submittedBy:
      status === 'pending_review' ? actorId : (item as { submittedBy?: string }).submittedBy,
    submittedAt:
      status === 'pending_review' ? changedAt : (item as { submittedAt?: string }).submittedAt,
    reviewedBy:
      status === 'approved' || status === 'rejected'
        ? actorId
        : (item as { reviewedBy?: string }).reviewedBy,
    reviewedAt:
      status === 'approved' || status === 'rejected'
        ? changedAt
        : (item as { reviewedAt?: string }).reviewedAt,
    reviewReason: status === 'rejected' ? reason : (item as { reviewReason?: string }).reviewReason,
    publishedAt:
      status === 'published' ? changedAt : (item as { publishedAt?: string }).publishedAt,
    archivedAt: status === 'archived' ? changedAt : (item as { archivedAt?: string }).archivedAt,
  };
}

function defaultTransitModeLabel(mode: TransitDataRevision['lines'][number]['mode']): string {
  const labels: Record<TransitDataRevision['lines'][number]['mode'], string> = {
    metro: '地铁',
    tram: '有轨电车',
    bus: '公交',
    coach: '客运',
    ferry: '轮渡',
    railway: '铁路',
    custom: '自定义',
  };

  return labels[mode] ?? mode;
}

function validateTransitSnapshot(snapshot: {
  summary: TransitModeSnapshotSummary[];
  lines: TransitDataRevision['lines'];
  stations: TransitDataRevision['stations'];
}): TransitDataRevision['validation'] {
  const issues: TransitDataValidationIssue[] = [];

  if (snapshot.lines.length === 0) {
    issues.push(
      createTransitValidationIssue({
        count: 1,
        examples: [],
        kind: 'broken_line',
        message: '没有读取到任何线路。',
        severity: 'error',
      }),
    );
  }

  if (snapshot.stations.length === 0) {
    issues.push(
      createTransitValidationIssue({
        count: 1,
        examples: [],
        kind: 'orphan_station',
        message: '没有读取到任何站点。',
        severity: 'error',
      }),
    );
  }

  const stationById = new Map(snapshot.stations.map((station) => [station.sourceId, station]));
  const brokenLines = snapshot.lines
    .map((line) => ({
      line,
      missingStations: line.stationSourceIds.filter(
        (stationSourceId) => !stationById.has(stationSourceId),
      ),
    }))
    .filter((item) => item.missingStations.length > 0 || item.line.stationSourceIds.length < 2);
  if (brokenLines.length > 0) {
    issues.push(
      createTransitValidationIssue({
        count: brokenLines.length,
        examples: brokenLines
          .slice(0, 6)
          .map(({ line, missingStations }) =>
            missingStations.length > 0
              ? `${line.name} 缺少站点 ${missingStations.slice(0, 2).join('、')}`
              : `${line.name} 站点数量不足`,
          ),
        kind: 'broken_line',
        message: `有 ${brokenLines.length} 条线路存在断点或缺少站点引用。`,
        severity: 'error',
      }),
    );
  }

  const missingWorldCoordinateStations = snapshot.stations.filter(
    (station) => station.x === undefined || station.z === undefined,
  );
  if (missingWorldCoordinateStations.length > 0) {
    issues.push(
      createTransitValidationIssue({
        count: missingWorldCoordinateStations.length,
        examples: missingWorldCoordinateStations.slice(0, 6).map((station) => station.name),
        kind: 'missing_world_coordinate',
        message: `${missingWorldCoordinateStations.length} 个站点缺少 Minecraft 世界坐标，地图级路线规划前需要补齐。`,
        severity: 'warning',
      }),
    );
  }

  const duplicateStationGroups = findDuplicateValueGroups(
    snapshot.stations.map((station) => ({
      key: normalizeTransitStationName(station.name),
      label: station.name,
    })),
  );
  if (duplicateStationGroups.length > 0) {
    issues.push(
      createTransitValidationIssue({
        count: duplicateStationGroups.length,
        examples: duplicateStationGroups
          .slice(0, 6)
          .map((group) => `${group.label}（${group.count} 个）`),
        kind: 'duplicate_station_name',
        message: `${duplicateStationGroups.length} 组站点名称重复，需要人工确认是否为同站多标、上下行拆分或误导入。`,
        severity: 'warning',
      }),
    );
  }

  const referencedStationIds = new Set(snapshot.lines.flatMap((line) => line.stationSourceIds));
  const orphanStations = snapshot.stations.filter(
    (station) => !referencedStationIds.has(station.sourceId),
  );
  if (orphanStations.length > 0) {
    issues.push(
      createTransitValidationIssue({
        count: orphanStations.length,
        examples: orphanStations.slice(0, 6).map((station) => station.name),
        kind: 'orphan_station',
        message: `${orphanStations.length} 个站点没有被任何线路引用，发布前需要确认是否漏导线路或存在废弃站点。`,
        severity: 'warning',
      }),
    );
  }

  const oneWayStations = getOneWayStationExamples(snapshot.lines, stationById);
  if (oneWayStations.length > 0) {
    issues.push(
      createTransitValidationIssue({
        count: oneWayStations.length,
        examples: oneWayStations.slice(0, 6),
        kind: 'one_way_station',
        message: `${oneWayStations.length} 个站点在线路中以单向停靠形式出现，地图与路线规划需要注意方向差异。`,
        severity: 'warning',
      }),
    );
  }

  const errors = issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message);
  const warnings = issues
    .filter((issue) => issue.severity === 'warning')
    .map((issue) => issue.message);

  return {
    checkedAt: new Date().toISOString(),
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    issues,
    warnings,
  };
}

function canEditTransitRevisionStationCoordinate(status: TransitDataRevisionStatus): boolean {
  return (
    status === 'imported' ||
    status === 'validation_failed' ||
    status === 'pending_review' ||
    status === 'approved' ||
    status === 'rejected'
  );
}

function canEditTransitRevisionLine(status: TransitDataRevisionStatus): boolean {
  return canEditTransitRevisionStationCoordinate(status) || status === 'published';
}

function getPublishedTransitRevisionMutationError(
  revision: TransitDataRevision,
  nextLines: TransitDataRevision['lines'],
  nextStations: TransitDataRevision['stations'] = revision.stations,
): string | null {
  if (revision.status !== 'published') {
    return null;
  }

  const candidate = applyTransitLineMutation(revision, nextLines, nextStations);
  if (candidate.validation.errorCount === 0) {
    return null;
  }

  return '当前发布中的交通数据版本不能保存会产生校验错误的线路改动。';
}

function countTransitItems(summary: TransitModeSnapshotSummary[]): {
  lineCount: number;
  stationCount: number;
} {
  return summary.reduce(
    (total, item) => ({
      lineCount: total.lineCount + item.lineCount,
      stationCount: total.stationCount + item.stationCount,
    }),
    { lineCount: 0, stationCount: 0 },
  );
}

function createTransitValidationIssue(
  input: TransitDataValidationIssue,
): TransitDataValidationIssue {
  return {
    ...input,
    examples: input.examples.filter(Boolean),
  };
}

function findDuplicateValueGroups(values: Array<{ key: string; label: string }>): Array<{
  count: number;
  label: string;
}> {
  const counts = new Map<string, { count: number; label: string }>();
  for (const value of values) {
    if (!value.key) {
      continue;
    }
    const current = counts.get(value.key) ?? { count: 0, label: value.label };
    current.count += 1;
    counts.set(value.key, current);
  }

  return Array.from(counts.values())
    .filter((item) => item.count > 1)
    .sort(
      (left, right) => right.count - left.count || left.label.localeCompare(right.label, 'zh-CN'),
    );
}

function normalizeTransitStationName(value: string): string {
  return value.replace(/\s+/g, '').trim().toLocaleLowerCase('zh-CN');
}

function getOneWayStationExamples(
  lines: TransitDataRevision['lines'],
  stationById: Map<string, TransitDataRevision['stations'][number]>,
): string[] {
  const examples = new Set<string>();
  for (const line of lines) {
    for (const stop of line.stops) {
      if (!stop.oneWay) {
        continue;
      }

      const station = stationById.get(stop.stationSourceId);
      examples.add(
        `${station?.name ?? stop.stationSourceId} · ${line.name} · ${
          stop.oneWay === 'down' ? '顺向单向' : '反向单向'
        }`,
      );
      if (examples.size >= 12) {
        return Array.from(examples);
      }
    }
  }

  return Array.from(examples);
}

function notFound(): TransitDataActionResult {
  return {
    ok: false,
    status: 404,
    error: 'transit_revision_not_found',
    message: '交通数据版本不存在。',
  };
}

function invalidTransition(reason?: string): TransitDataActionResult {
  return {
    ok: false,
    status: 409,
    error: 'invalid_transit_revision_state',
    message: reason ?? '当前交通数据版本状态不允许执行该操作。',
  };
}

async function emitEvent<TType extends YctEventType>(
  type: TType,
  actorId: string,
  payload: YctEventPayloadMap[TType],
): Promise<void> {
  await deferTransitPoiEvent(() =>
    publishDomainEvent({
      eventId: `event_${randomUUID()}`,
      type,
      occurredAt: new Date().toISOString(),
      actor: {
        type: 'admin',
        id: actorId,
      },
      payload,
    }),
  );
}
