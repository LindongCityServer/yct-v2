import { randomUUID } from 'node:crypto';
import type {
  MapGeometry,
  MapMarkerSpatialMetadata,
  PoiFacilitySnapshot,
  PoiSubmission,
  PoiSubmissionStatus,
  YctEvent,
  YctEventPayloadMap,
  YctEventType,
} from '@yct/contracts';
import { transitionPoiSubmissionStatus } from '@yct/domain';
import { publishDomainEvent } from './app-event-bus';
import { ensureAdminActivityNotificationListenersRegistered } from './admin-activity-notification-listeners';
import { ensureMaterialSymbolAssetListenersRegistered } from './material-symbol-asset-listeners';
import {
  createLocalPoiSubmission,
  findLocalPoiSubmission,
  listPoiSubmissions,
  updateLocalPoiSubmission,
  withPoiSubmissionStatus,
  normalizePoiImageUrls,
} from './poi-submission-store';
import { listPoiSubmissionImageReviews } from './poi-submission-image-review-store';
import { listPoiConflictDecisions } from './poi-conflict-decision-store';
import { ensureRoutingTopologyInvalidationListenersRegistered } from './routing-topology-invalidation-listeners';
import { ensureTransitCacheInvalidationListenersRegistered } from './transit-cache-invalidation-listeners';
import { validatePoiAccessPath } from './poi-access-path-validation';
import { upgradePoiGeometryAndSpatial } from './poi-geometry-format';

ensureAdminActivityNotificationListenersRegistered();
ensureRoutingTopologyInvalidationListenersRegistered();
ensureMaterialSymbolAssetListenersRegistered();
ensureTransitCacheInvalidationListenersRegistered();

export interface PoiSubmissionActionResult {
  ok: boolean;
  submission?: PoiSubmission;
  status?: number;
  error?: string;
  message?: string;
}

export async function listAdminPoiSubmissions(): Promise<PoiSubmission[]> {
  return listPoiSubmissions();
}

export async function submitPublicPoi(input: {
  title: string;
  categoryId: string;
  description?: string;
  href?: string;
  imageUrls?: string[];
  imageUrl?: string;
  geometry: MapGeometry;
  spatial?: MapMarkerSpatialMetadata;
  parentMarkerId?: string;
  floorLabel?: string;
  boundRegionMarkerIds?: string[];
  openingHours?: string;
  address?: string;
  addressRoadMarkerId?: string;
  accessPathMarkerId?: string;
  facilities?: PoiFacilitySnapshot[];
  actorId: string;
}): Promise<PoiSubmissionActionResult> {
  return createSubmittedPoi({ ...input, actorType: 'user' });
}

export async function createPoiSubmissionByAdmin(input: {
  title: string;
  categoryId: string;
  iconFileName?: string;
  description?: string;
  href?: string;
  imageUrls?: string[];
  imageUrl?: string;
  geometry: MapGeometry;
  spatial?: MapMarkerSpatialMetadata;
  parentMarkerId?: string;
  floorLabel?: string;
  boundRegionMarkerIds?: string[];
  openingHours?: string;
  address?: string;
  addressRoadMarkerId?: string;
  accessPathMarkerId?: string;
  facilities?: PoiFacilitySnapshot[];
  actorId: string;
  asDraft?: boolean;
}): Promise<PoiSubmissionActionResult> {
  return createSubmittedPoi({ ...input, actorType: 'admin' });
}

async function createSubmittedPoi(input: {
  title: string;
  categoryId: string;
  iconFileName?: string;
  description?: string;
  href?: string;
  imageUrls?: string[];
  imageUrl?: string;
  geometry: MapGeometry;
  spatial?: MapMarkerSpatialMetadata;
  parentMarkerId?: string;
  floorLabel?: string;
  boundRegionMarkerIds?: string[];
  openingHours?: string;
  address?: string;
  addressRoadMarkerId?: string;
  accessPathMarkerId?: string;
  facilities?: PoiFacilitySnapshot[];
  actorId: string;
  actorType: 'admin' | 'user';
  asDraft?: boolean;
}): Promise<PoiSubmissionActionResult> {
  const { geometry, spatial } = upgradePoiGeometryAndSpatial(input.geometry, input.spatial);
  const invalidPath = await validatePoiAccessPath({ ...input, geometry });
  if (invalidPath) return invalidPath;
  const draft = await createLocalPoiSubmission({
    title: input.title,
    categoryId: input.categoryId,
    iconFileName: input.iconFileName,
    description: input.description,
    href: input.href,
    imageUrls: normalizePoiImageUrls(input.imageUrls, input.imageUrl),
    imageUrl: normalizePoiImageUrls(input.imageUrls, input.imageUrl)?.[0],
    geometry,
    spatial,
    parentMarkerId: normalizeOptionalText(input.parentMarkerId),
    floorLabel: normalizeOptionalText(input.floorLabel),
    boundRegionMarkerIds: normalizeIdList(input.boundRegionMarkerIds),
    openingHours: normalizeOptionalText(input.openingHours),
    address: normalizeOptionalText(input.address),
    addressRoadMarkerId: normalizeOptionalText(input.addressRoadMarkerId),
    accessPathMarkerId: normalizeOptionalText(input.accessPathMarkerId),
    facilities: normalizePoiFacilities(input.facilities),
    visibility: input.asDraft ? 'private' : 'public_pending_review',
    actorId: input.actorId,
  });

  if (input.asDraft) {
    return { ok: true, submission: draft };
  }

  const transition = transitionPoiSubmissionStatus(draft.status, 'pending_review');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const submittedAt = new Date().toISOString();
  const submitted = await updateLocalPoiSubmission(draft.id, (current) =>
    withPoiSubmissionStatus(current, 'pending_review', {
      submittedBy: input.actorId,
      submittedAt,
    }),
  );

  if (submitted) {
    await emitEvent(
      'PoiSubmitted',
      {
        type: input.actorType,
        id: input.actorId,
      },
      {
        poiId: submitted.id,
        title: submitted.title,
        categoryId: submitted.categoryId,
        description: submitted.description,
        href: submitted.href,
        imageUrls: submitted.imageUrls,
        imageUrl: submitted.imageUrl,
        geometry: submitted.geometry,
        spatial: submitted.spatial,
        parentMarkerId: submitted.parentMarkerId,
        floorLabel: submitted.floorLabel,
        boundRegionMarkerIds: submitted.boundRegionMarkerIds,
        openingHours: submitted.openingHours,
        address: submitted.address,
        addressRoadMarkerId: submitted.addressRoadMarkerId,
        accessPathMarkerId: submitted.accessPathMarkerId,
        facilities: submitted.facilities,
      },
    );
  }

  return { ok: true, submission: submitted };
}

export async function reviewPoiSubmission(input: {
  poiId: string;
  actorId: string;
  decision: 'approved' | 'rejected';
  reason?: string;
}): Promise<PoiSubmissionActionResult> {
  const submission = await findLocalPoiSubmission(input.poiId);
  if (!submission) {
    return notFound();
  }

  const nextStatus = input.decision === 'approved' ? 'approved' : 'rejected';
  const transition = transitionPoiSubmissionStatus(submission.status, nextStatus);
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const reviewedAt = new Date().toISOString();
  const updated = await updateLocalPoiSubmission(input.poiId, (current) =>
    withPoiSubmissionStatus(current, nextStatus, {
      reviewedBy: input.actorId,
      reviewedAt,
      reviewReason: input.reason,
    }),
  );

  if (updated) {
    await emitEvent(
      'PoiReviewed',
      {
        type: 'admin',
        id: input.actorId,
      },
      {
        poiId: updated.id,
        decision: input.decision,
        reviewerId: input.actorId,
        reason: input.reason,
      },
    );
  }

  return { ok: true, submission: updated };
}

export async function updatePoiSubmissionByAdmin(input: {
  poiId: string;
  actorId: string;
  title: string;
  categoryId: string;
  iconFileName?: string;
  description?: string;
  href?: string;
  imageUrls?: string[];
  imageUrl?: string;
  geometry?: MapGeometry;
  spatial?: MapMarkerSpatialMetadata;
  parentMarkerId?: string;
  floorLabel?: string;
  boundRegionMarkerIds?: string[];
  openingHours?: string;
  address?: string;
  addressRoadMarkerId?: string;
  accessPathMarkerId?: string;
  facilities?: PoiFacilitySnapshot[];
}): Promise<PoiSubmissionActionResult> {
  const submission = await findLocalPoiSubmission(input.poiId);
  if (!submission) {
    return notFound();
  }

  if (
    submission.status !== 'draft' &&
    submission.status !== 'pending_review' &&
    submission.status !== 'approved' &&
    submission.status !== 'published'
  ) {
    return {
      ok: false,
      status: 409,
      error: 'invalid_poi_submission_state',
      message: '当前仅允许修正草稿、待审核、待发布或已发布的 POI 投稿。',
    };
  }

  const imageUrls =
    input.imageUrls === undefined && input.imageUrl === undefined
      ? normalizePoiImageUrls(submission.imageUrls, submission.imageUrl)
      : normalizePoiImageUrls(input.imageUrls, input.imageUrl);
  const upgraded = upgradePoiGeometryAndSpatial(
    input.geometry ?? submission.geometry,
    input.spatial ?? (input.geometry ? undefined : submission.spatial),
  );
  const patch = {
    title: input.title.trim(),
    categoryId: input.categoryId.trim(),
    iconFileName: normalizeOptionalText(input.iconFileName),
    description: normalizeOptionalText(input.description),
    href: normalizeOptionalText(input.href),
    imageUrls,
    imageUrl: imageUrls?.[0],
    geometry: upgraded.geometry,
    spatial: upgraded.spatial,
    parentMarkerId: normalizeOptionalText(input.parentMarkerId),
    floorLabel: normalizeOptionalText(input.floorLabel),
    boundRegionMarkerIds: normalizeIdList(input.boundRegionMarkerIds),
    openingHours: normalizeOptionalText(input.openingHours),
    address: normalizeOptionalText(input.address),
    addressRoadMarkerId: normalizeOptionalText(input.addressRoadMarkerId),
    accessPathMarkerId: normalizeOptionalText(input.accessPathMarkerId),
    facilities: normalizePoiFacilities(input.facilities),
  };

  const invalidPath = await validatePoiAccessPath({ ...patch, id: 'poi-' + submission.id });
  if (invalidPath) return invalidPath;
  const changedFields = getChangedPoiSubmissionFields(submission, patch);
  if (changedFields.length === 0) {
    return { ok: true, submission };
  }

  const updated = await updateLocalPoiSubmission(input.poiId, (current) => ({
    ...current,
    ...patch,
  }));

  if (updated) {
    await emitEvent(
      'PoiSubmissionUpdated',
      {
        type: 'admin',
        id: input.actorId,
      },
      {
        poiId: updated.id,
        updatedBy: input.actorId,
        updatedAt: new Date().toISOString(),
        changedFields,
      },
    );
  }

  return { ok: true, submission: updated };
}

export async function submitPoiSubmissionByAdmin(input: {
  poiId: string;
  actorId: string;
}): Promise<PoiSubmissionActionResult> {
  const submission = await findLocalPoiSubmission(input.poiId);
  if (!submission) {
    return notFound();
  }

  if (submission.status !== 'draft') {
    return {
      ok: false,
      status: 409,
      error: 'invalid_poi_submission_state',
      message: '只有草稿可以提交审核。',
    };
  }

  const transition = transitionPoiSubmissionStatus(submission.status, 'pending_review');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const submittedAt = new Date().toISOString();
  const updated = await updateLocalPoiSubmission(input.poiId, (current) =>
    withPoiSubmissionStatus(current, 'pending_review', {
      submittedBy: input.actorId,
      submittedAt,
      visibility: 'public_pending_review',
    }),
  );

  if (updated) {
    await emitEvent(
      'PoiSubmitted',
      {
        type: 'admin',
        id: input.actorId,
      },
      {
        poiId: updated.id,
        title: updated.title,
        categoryId: updated.categoryId,
        description: updated.description,
        href: updated.href,
        imageUrls: updated.imageUrls,
        imageUrl: updated.imageUrl,
        geometry: updated.geometry,
        spatial: updated.spatial,
        parentMarkerId: updated.parentMarkerId,
        floorLabel: updated.floorLabel,
        boundRegionMarkerIds: updated.boundRegionMarkerIds,
        openingHours: updated.openingHours,
        address: updated.address,
        addressRoadMarkerId: updated.addressRoadMarkerId,
        accessPathMarkerId: updated.accessPathMarkerId,
        facilities: updated.facilities,
      },
    );
  }

  return { ok: true, submission: updated };
}

export async function archivePoiSubmissionByAdmin(input: {
  poiId: string;
  actorId: string;
}): Promise<PoiSubmissionActionResult> {
  const submission = await findLocalPoiSubmission(input.poiId);
  if (!submission) {
    return notFound();
  }

  if (submission.status === 'archived') {
    return {
      ok: false,
      status: 409,
      error: 'invalid_poi_submission_state',
      message: '该 POI 已归档，不能重复删除。',
    };
  }

  const previousStatus = submission.status as Exclude<PoiSubmissionStatus, 'archived'>;
  const transition = transitionPoiSubmissionStatus(previousStatus, 'archived');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const archivedAt = new Date().toISOString();
  const updated = await updateLocalPoiSubmission(input.poiId, (current) =>
    withPoiSubmissionStatus(current, 'archived', {
      visibility: current.status === 'published' ? 'public_pending_review' : current.visibility,
    }),
  );

  if (updated) {
    await emitEvent(
      'PoiArchived',
      {
        type: 'admin',
        id: input.actorId,
      },
      {
        poiId: updated.id,
        previousStatus,
        archivedBy: input.actorId,
        archivedAt,
      },
    );
  }

  return { ok: true, submission: updated };
}

export async function publishPoiSubmission(input: {
  poiId: string;
  actorId: string;
}): Promise<PoiSubmissionActionResult> {
  const submission = await findLocalPoiSubmission(input.poiId);
  if (!submission) {
    return notFound();
  }

  const transition = transitionPoiSubmissionStatus(submission.status, 'published');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const imageUrls = normalizePoiImageUrls(submission.imageUrls, submission.imageUrl) ?? [];
  if (imageUrls.length > 0) {
    const imageReviews = await listPoiSubmissionImageReviews();
    if (
      imageUrls.some(
        (imageUrl) =>
          imageReviews.find(
            (review) => review.submissionId === submission.id && review.imageUrl === imageUrl,
          )?.decision === 'rejected',
      )
    ) {
      return invalidImageReview();
    }
  }

  const hasDuplicateDecision = (await listPoiConflictDecisions()).some(
    (decision) => decision.submissionId === submission.id && decision.decision === 'duplicate',
  );
  if (hasDuplicateDecision) {
    return invalidConflictDecision();
  }

  const invalidPath = await validatePoiAccessPath({ ...submission, id: 'poi-' + submission.id });
  if (invalidPath) return invalidPath;
  const publishedAt = new Date().toISOString();
  const updated = await updateLocalPoiSubmission(input.poiId, (current) =>
    withPoiSubmissionStatus(current, 'published', {
      visibility: 'public',
      publishedAt,
    }),
  );

  if (updated) {
    await emitEvent(
      'PoiPublished',
      {
        type: 'admin',
        id: input.actorId,
      },
      {
        poiId: updated.id,
        categoryId: updated.categoryId,
        description: updated.description,
        href: updated.href,
        imageUrls: updated.imageUrls,
        imageUrl: updated.imageUrl,
        geometry: updated.geometry,
        spatial: updated.spatial,
        parentMarkerId: updated.parentMarkerId,
        floorLabel: updated.floorLabel,
        boundRegionMarkerIds: updated.boundRegionMarkerIds,
        openingHours: updated.openingHours,
        address: updated.address,
        addressRoadMarkerId: updated.addressRoadMarkerId,
        accessPathMarkerId: updated.accessPathMarkerId,
        facilities: updated.facilities,
        publishedAt,
      },
    );
  }

  return { ok: true, submission: updated };
}

function notFound(): PoiSubmissionActionResult {
  return {
    ok: false,
    status: 404,
    error: 'poi_submission_not_found',
    message: 'POI 投稿不存在。',
  };
}

function invalidTransition(reason?: string): PoiSubmissionActionResult {
  return {
    ok: false,
    status: 409,
    error: 'invalid_poi_submission_state',
    message: reason ?? '当前 POI 投稿状态不允许执行该操作。',
  };
}

function invalidImageReview(): PoiSubmissionActionResult {
  return {
    ok: false,
    status: 409,
    error: 'poi_submission_image_rejected',
    message: '投稿中存在已被标记为不合格的图片，请先更换图片或重置图片审核状态后再发布。',
  };
}

function invalidConflictDecision(): PoiSubmissionActionResult {
  return {
    ok: false,
    status: 409,
    error: 'poi_submission_conflict_duplicate',
    message: '该 POI 仍有冲突提示被标记为待合并，请先完成合并、重置判断或改为忽略后再发布。',
  };
}

function normalizeOptionalText(value: string | undefined): string | undefined {
  const normalized = value?.trim() ?? '';
  return normalized || undefined;
}

function normalizeIdList(values: string[] | undefined): string[] | undefined {
  const normalized = Array.from(
    new Set(values?.map((value) => value.trim()).filter(Boolean) ?? []),
  );
  return normalized.length > 0 ? normalized : undefined;
}

function normalizePoiFacilities(
  facilities: PoiFacilitySnapshot[] | undefined,
): PoiFacilitySnapshot[] | undefined {
  const normalized =
    facilities
      ?.map((facility) => ({
        symbolIcon: facility.symbolIcon.trim(),
        description: facility.description.trim(),
      }))
      .filter((facility) => facility.symbolIcon && facility.description) ?? [];
  return normalized.length > 0 ? normalized : undefined;
}

function getChangedPoiSubmissionFields(
  submission: PoiSubmission,
  patch: Pick<
    PoiSubmission,
    | 'title'
    | 'categoryId'
    | 'iconFileName'
    | 'description'
    | 'href'
    | 'imageUrls'
    | 'imageUrl'
    | 'parentMarkerId'
    | 'floorLabel'
    | 'openingHours'
    | 'address'
    | 'addressRoadMarkerId'
    | 'accessPathMarkerId'
  > & {
    geometry: MapGeometry;
    spatial?: MapMarkerSpatialMetadata;
    boundRegionMarkerIds?: string[];
    facilities?: PoiFacilitySnapshot[];
  },
): Array<
  | 'title'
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
      'title',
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
  ).filter((field) => (submission[field] ?? '') !== (patch[field] ?? ''));
  const geometryChanged = JSON.stringify(submission.geometry) !== JSON.stringify(patch.geometry);
  const spatialChanged = JSON.stringify(submission.spatial) !== JSON.stringify(patch.spatial);
  const imageUrlsChanged =
    JSON.stringify(normalizePoiImageUrls(submission.imageUrls, submission.imageUrl) ?? []) !==
    JSON.stringify(patch.imageUrls ?? []);
  const regionBindingsChanged =
    JSON.stringify(submission.boundRegionMarkerIds ?? []) !==
    JSON.stringify(patch.boundRegionMarkerIds ?? []);
  const facilitiesChanged =
    JSON.stringify(submission.facilities ?? []) !== JSON.stringify(patch.facilities ?? []);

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
  actor: YctEvent<TType>['actor'],
  payload: YctEventPayloadMap[TType],
): Promise<void> {
  await publishDomainEvent({
    eventId: `event_${randomUUID()}`,
    type,
    occurredAt: new Date().toISOString(),
    actor,
    payload,
  });
}
