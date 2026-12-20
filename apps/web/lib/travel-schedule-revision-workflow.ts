import { randomUUID } from 'node:crypto';
import type {
  TicketableServiceKind,
  TransitItemApprovalStatus,
  TravelTripInstance,
  TravelScheduleQueryResult,
  TravelScheduleRevision,
  TravelScheduleRevisionStatus,
  TravelScheduleValidationIssue,
  YctEventPayloadMap,
  YctEventType,
} from '@yct/contracts';
import {
  canPublishTravelScheduleRevision,
  canRestoreTravelScheduleRevision,
  transitionTravelScheduleRevisionStatus,
} from '@yct/domain';
import { publishDomainEvent } from './app-event-bus';
import { ensureAdminActivityNotificationListenersRegistered } from './admin-activity-notification-listeners';
import { clearTravelScheduleQueryCache, readTravelScheduleQuery } from './travel-schedules';
import {
  detectTravelScheduleConflicts,
  normalizeTravelTripStopTimes,
} from './travel-schedule-timing';
import {
  createTravelScheduleRevision,
  findTravelScheduleRevision,
  listTravelScheduleRevisions,
  publishTravelScheduleRevisionAtomically,
  updateTravelScheduleRevision,
  withTravelScheduleRevisionStatus,
} from './travel-schedule-revision-store';
import { deriveOperatingDays, deriveTravelTripKey } from './operating-calendar';

ensureAdminActivityNotificationListenersRegistered();

export interface TravelScheduleRevisionActionResult {
  ok: boolean;
  revision?: TravelScheduleRevision;
  status?: number;
  error?: string;
  message?: string;
}

export type TravelScheduleTripEditableField =
  | 'tripCode'
  | 'serviceKind'
  | 'serviceNature'
  | 'departureTime'
  | 'arrivalTime'
  | 'arrivalDayOffset'
  | 'lineName'
  | 'routeNote'
  | 'stationNames'
  | 'stopTimes'
  | 'timingSource'
  | 'originStationName'
  | 'destinationStationName'
  | 'fareText'
  | 'operator'
  | 'bookingUrl'
  | 'runtimeText'
  | 'gateText'
  | 'vehicleTypeText'
  | 'vehicleModelText'
  | 'operatingDays'
  | 'operatingCalendar'
  | 'availability'
  | 'sourcePath';

export type TravelScheduleTripUpdatePatch = Omit<
  Partial<Pick<TravelTripInstance, TravelScheduleTripEditableField>>,
  'operatingCalendar'
> & {
  /** null 表示显式关闭结构化运营日历，回退到旧 operatingDays 行为。 */
  operatingCalendar?: TravelTripInstance['operatingCalendar'] | null;
};

/** 新增班次的入参，供单条与批量保存共用。 */
export type TravelScheduleTripCreateInput = TravelScheduleTripUpdatePatch &
  Pick<TravelTripInstance, 'serviceKind' | 'departureTime' | 'lineName' | 'stationNames'> & {
    availability: TravelTripInstance['availability'];
  };

export async function listAdminTravelScheduleRevisions(): Promise<TravelScheduleRevision[]> {
  return listTravelScheduleRevisions();
}

export async function importCurrentTravelScheduleRevision(input: {
  actorId: string;
  sourceProviderId: string;
}): Promise<TravelScheduleRevisionActionResult> {
  const result = await readTravelScheduleQuery({ timeScope: 'all' }, { source: 'live' });
  if (!result.item) {
    return {
      ok: false,
      status: result.meta.sourceStatus === 'not_configured' ? 503 : 502,
      error: 'travel_schedule_unavailable',
      message: result.meta.message ?? '统一班次数据不可用。',
    };
  }

  const revision = await createTravelScheduleRevision({
    actorId: input.actorId,
    sourceProviderId: input.sourceProviderId,
    snapshot: result.item,
    validation: validateTravelScheduleSnapshot(result.item),
  });

  await emitEvent('TravelScheduleRevisionImported', input.actorId, {
    scheduleServiceId: revision.scheduleServiceId,
    revisionId: revision.revisionId,
    sourceProviderId: revision.sourceProviderId,
    sourceFiles: revision.sourceFiles,
    summary: countTravelScheduleItems(revision),
  });

  return { ok: true, revision };
}

export async function submitTravelScheduleRevision(input: {
  revisionId: string;
  actorId: string;
}): Promise<TravelScheduleRevisionActionResult> {
  const revision = await findTravelScheduleRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  if (revision.validation.errorCount > 0) {
    return invalidTransition('班次数据仍存在校验错误，不能提交审核。');
  }

  const transition = transitionTravelScheduleRevisionStatus(revision.status, 'pending_review');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const now = new Date().toISOString();
  const updated = await updateTravelScheduleRevision(input.revisionId, (current) =>
    withTravelScheduleRevisionStatus(current, 'pending_review', {
      submittedBy: input.actorId,
      submittedAt: now,
    }),
  );

  if (updated) {
    await emitEvent('TravelScheduleRevisionSubmitted', input.actorId, {
      scheduleServiceId: updated.scheduleServiceId,
      revisionId: updated.revisionId,
      sourceProviderId: updated.sourceProviderId,
      summary: countTravelScheduleItems(updated),
    });
  }

  return { ok: true, revision: updated };
}

export async function reviewTravelScheduleRevision(input: {
  revisionId: string;
  actorId: string;
  decision: 'approved' | 'rejected';
  reason?: string;
}): Promise<TravelScheduleRevisionActionResult> {
  const revision = await findTravelScheduleRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  const nextStatus = input.decision === 'approved' ? 'approved' : 'rejected';
  const transition = transitionTravelScheduleRevisionStatus(revision.status, nextStatus);
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const now = new Date().toISOString();
  const updated = await updateTravelScheduleRevision(input.revisionId, (current) =>
    withTravelScheduleRevisionStatus(current, nextStatus, {
      reviewedBy: input.actorId,
      reviewedAt: now,
      reviewReason: input.reason,
    }),
  );

  if (updated) {
    await emitEvent('TravelScheduleRevisionReviewed', input.actorId, {
      scheduleServiceId: updated.scheduleServiceId,
      revisionId: updated.revisionId,
      decision: input.decision,
      reviewerId: input.actorId,
      reason: input.reason,
      nextStatus,
    });
  }

  return { ok: true, revision: updated };
}

export async function publishTravelScheduleRevision(input: {
  revisionId: string;
  actorId: string;
}): Promise<TravelScheduleRevisionActionResult> {
  const revision = await findTravelScheduleRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  const publishCheck = canPublishTravelScheduleRevision({
    revisionStatus: revision.status,
    validationErrorCount: revision.validation.errorCount,
  });
  if (!publishCheck.ok) {
    return invalidTransition(publishCheck.reason);
  }

  const transition = transitionTravelScheduleRevisionStatus(revision.status, 'published');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const publishedAt = new Date().toISOString();
  const updated = await publishTravelScheduleRevisionAtomically(input.revisionId, (current) =>
    withTravelScheduleRevisionStatus(current, 'published', { publishedAt }),
  );

  if (updated) {
    const serviceKinds = getTravelScheduleServiceKinds(updated);
    clearTravelScheduleQueryCache();
    await emitEvent('TravelSchedulePublished', input.actorId, {
      scheduleServiceId: updated.scheduleServiceId,
      serviceKind: serviceKinds.length === 1 ? serviceKinds[0] : 'custom',
      serviceKinds,
      revisionId: updated.revisionId,
      publishedAt,
      tripInstanceCount: updated.trips.length,
    });
  }

  return { ok: true, revision: updated };
}

export async function restoreTravelScheduleRevision(input: {
  revisionId: string;
  actorId: string;
}): Promise<TravelScheduleRevisionActionResult> {
  const revision = await findTravelScheduleRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  const restoreCheck = canRestoreTravelScheduleRevision({
    revisionStatus: revision.status,
    validationErrorCount: revision.validation.errorCount,
  });
  if (!restoreCheck.ok) {
    return invalidTransition(restoreCheck.reason);
  }

  const publishedAt = new Date().toISOString();
  const updated = await publishTravelScheduleRevisionAtomically(input.revisionId, (current) =>
    withTravelScheduleRevisionStatus(current, 'published', { publishedAt }),
  );

  if (updated) {
    const serviceKinds = getTravelScheduleServiceKinds(updated);
    clearTravelScheduleQueryCache();
    await emitEvent('TravelSchedulePublished', input.actorId, {
      scheduleServiceId: updated.scheduleServiceId,
      serviceKind: serviceKinds.length === 1 ? serviceKinds[0] : 'custom',
      serviceKinds,
      revisionId: updated.revisionId,
      publishedAt,
      tripInstanceCount: updated.trips.length,
      restoredFromStatus: 'superseded',
    });
  }

  return { ok: true, revision: updated };
}

export async function archiveTravelScheduleRevision(input: {
  revisionId: string;
  actorId: string;
}): Promise<TravelScheduleRevisionActionResult> {
  const revision = await findTravelScheduleRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  if (revision.status === 'published') {
    return invalidTransition('当前发布中的班次数据版本不能直接归档，请先恢复或发布另一个版本。');
  }

  const transition = transitionTravelScheduleRevisionStatus(revision.status, 'archived');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const archivedAt = new Date().toISOString();
  const previousStatus = revision.status;
  const updated = await updateTravelScheduleRevision(input.revisionId, (current) =>
    withTravelScheduleRevisionStatus(current, 'archived'),
  );

  if (updated) {
    await emitEvent('TravelScheduleRevisionArchived', input.actorId, {
      scheduleServiceId: updated.scheduleServiceId,
      revisionId: updated.revisionId,
      archivedBy: input.actorId,
      archivedAt,
      previousStatus: previousStatus as Exclude<TravelScheduleRevisionStatus, 'archived'>,
    });
  }

  return { ok: true, revision: updated };
}

export async function updateTravelScheduleTrip(input: {
  revisionId: string;
  tripInstanceId: string;
  actorId: string;
  patch: TravelScheduleTripUpdatePatch;
}): Promise<TravelScheduleRevisionActionResult> {
  const revision = await findTravelScheduleRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  if (!canEditTravelScheduleRevisionTripStatus(revision.status)) {
    return invalidTransition('当前班次版本状态不允许人工修正。');
  }

  const trip = revision.trips.find((item) => item.tripInstanceId === input.tripInstanceId);
  if (!trip) {
    return {
      ok: false,
      status: 404,
      error: 'travel_schedule_trip_not_found',
      message: '班次不存在。',
    };
  }

  const nextTrip = normalizeTravelScheduleTripPatch(trip, input.patch, revision.services);
  const changedFields = getChangedTravelScheduleTripFields(trip, nextTrip);
  if (changedFields.length === 0) {
    return { ok: true, revision };
  }

  const now = new Date().toISOString();
  const nextTrips = revision.trips.map((item) =>
    item.tripInstanceId === input.tripInstanceId ? nextTrip : item,
  );
  const publishedValidationError = getPublishedTravelScheduleMutationError(revision, nextTrips);
  if (publishedValidationError) {
    return invalidTransition(publishedValidationError);
  }
  const updated = await updateTravelScheduleRevision(input.revisionId, (current) =>
    applyTravelScheduleTripMutation(current, nextTrips),
  );

  if (updated) {
    clearTravelScheduleQueryCache();
    await emitEvent('TravelScheduleTripEdited', input.actorId, {
      scheduleServiceId: updated.scheduleServiceId,
      revisionId: updated.revisionId,
      tripInstanceId: input.tripInstanceId,
      updatedBy: input.actorId,
      updatedAt: now,
      changedFields,
    });
    if (changedFields.includes('stopTimes') || changedFields.includes('timingSource')) {
      const updatedTrip = updated.trips.find(
        (item) => item.tripInstanceId === input.tripInstanceId,
      );
      await emitEvent('TravelScheduleTripTimingUpdated', input.actorId, {
        scheduleServiceId: updated.scheduleServiceId,
        revisionId: updated.revisionId,
        tripInstanceId: input.tripInstanceId,
        stopTimeCount: updatedTrip?.stopTimes?.length ?? 0,
        stoppingStationCount: updatedTrip?.stopTimes?.filter((item) => item.isStop).length ?? 0,
        timingSource: updatedTrip?.timingSource ?? 'manual',
        updatedBy: input.actorId,
        updatedAt: now,
      });
      await emitTravelScheduleConflictEvent(updated, input.actorId, now);
    }
  }

  return { ok: true, revision: updated };
}

export async function createTravelScheduleTrip(input: {
  revisionId: string;
  actorId: string;
  trip: TravelScheduleTripCreateInput;
}): Promise<TravelScheduleRevisionActionResult> {
  const revision = await findTravelScheduleRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  if (!canEditTravelScheduleRevisionTripStatus(revision.status)) {
    return invalidTransition('当前班次版本状态不允许新增班次。');
  }

  const createdAt = new Date().toISOString();
  const trip = adoptOperatingCalendarFromExistingTrips(
    buildCreatedTravelScheduleTrip(input.trip, revision.services),
    revision.trips,
  );
  const nextTrips = [...revision.trips, trip];
  const publishedValidationError = getPublishedTravelScheduleMutationError(revision, nextTrips);
  if (publishedValidationError) {
    return invalidTransition(publishedValidationError);
  }
  const updated = await updateTravelScheduleRevision(input.revisionId, (current) =>
    applyTravelScheduleTripMutation(current, nextTrips),
  );

  if (updated) {
    clearTravelScheduleQueryCache();
    await emitEvent('TravelScheduleTripCreated', input.actorId, {
      scheduleServiceId: updated.scheduleServiceId,
      revisionId: updated.revisionId,
      tripInstanceId: trip.tripInstanceId,
      serviceKind: trip.serviceKind,
      lineName: trip.lineName,
      createdBy: input.actorId,
      createdAt,
    });
  }

  return { ok: true, revision: updated };
}

/**
 * 批量保存班次：新增与修正合并为一次版本写入，避免工作台逐条 PATCH 造成长时间串行保存。
 */
export async function mutateTravelScheduleTrips(input: {
  revisionId: string;
  actorId: string;
  updates?: Array<{ tripInstanceId: string; patch: TravelScheduleTripUpdatePatch }>;
  creates?: TravelScheduleTripCreateInput[];
}): Promise<TravelScheduleRevisionActionResult> {
  const revision = await findTravelScheduleRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }
  if (!canEditTravelScheduleRevisionTripStatus(revision.status)) {
    return invalidTransition('当前班次版本状态不允许保存班次。');
  }

  const updates = input.updates ?? [];
  const creates = input.creates ?? [];
  if (updates.length === 0 && creates.length === 0) {
    return { ok: true, revision };
  }

  const nextTrips = [...revision.trips];
  const createdTripInstanceIds: string[] = [];
  const updatedTripInstanceIds: string[] = [];
  const changedFields = new Set<string>();
  let timingChanged = false;

  for (const update of updates) {
    const index = nextTrips.findIndex((trip) => trip.tripInstanceId === update.tripInstanceId);
    if (index < 0) {
      return {
        ok: false,
        status: 404,
        error: 'travel_schedule_trip_not_found',
        message: '班次不存在。',
      };
    }
    const current = nextTrips[index]!;
    const nextTrip = normalizeTravelScheduleTripPatch(current, update.patch, revision.services);
    const entryChangedFields = getChangedTravelScheduleTripFields(current, nextTrip);
    if (entryChangedFields.length === 0) {
      continue;
    }
    nextTrips[index] = nextTrip;
    updatedTripInstanceIds.push(update.tripInstanceId);
    entryChangedFields.forEach((field) => changedFields.add(field));
    if (entryChangedFields.includes('stopTimes') || entryChangedFields.includes('timingSource')) {
      timingChanged = true;
    }
  }

  for (const create of creates) {
    const trip = adoptOperatingCalendarFromExistingTrips(
      buildCreatedTravelScheduleTrip(create, revision.services),
      nextTrips,
    );
    nextTrips.push(trip);
    createdTripInstanceIds.push(trip.tripInstanceId);
  }

  if (updatedTripInstanceIds.length === 0 && createdTripInstanceIds.length === 0) {
    return { ok: true, revision };
  }

  const publishedValidationError = getPublishedTravelScheduleMutationError(revision, nextTrips);
  if (publishedValidationError) {
    return invalidTransition(publishedValidationError);
  }

  const updatedAt = new Date().toISOString();
  const updated = await updateTravelScheduleRevision(input.revisionId, (current) =>
    applyTravelScheduleTripMutation(current, nextTrips),
  );

  if (updated) {
    clearTravelScheduleQueryCache();
    await emitEvent('TravelScheduleTripsBatchMutated', input.actorId, {
      scheduleServiceId: updated.scheduleServiceId,
      revisionId: updated.revisionId,
      updatedBy: input.actorId,
      updatedAt,
      createdTripInstanceIds,
      updatedTripInstanceIds,
      changedFields: Array.from(changedFields),
    });
    if (timingChanged) {
      await emitTravelScheduleConflictEvent(updated, input.actorId, updatedAt);
    }
  }

  return { ok: true, revision: updated };
}

/**
 * 批量审批班次：整批一次写入；任一班次状态不允许该动作时整批拒绝，避免半成功。
 */
export async function updateTravelScheduleTripsApprovalStatus(input: {
  revisionId: string;
  tripInstanceIds: string[];
  actorId: string;
  action: 'submit' | 'approve' | 'reject' | 'publish' | 'archive';
  reason?: string;
}): Promise<TravelScheduleRevisionActionResult> {
  const revision = await findTravelScheduleRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  const targetIds = Array.from(new Set(input.tripInstanceIds));
  const previousStatuses: Record<string, string> = {};
  let nextStatus: string | undefined;
  for (const tripInstanceId of targetIds) {
    const trip = revision.trips.find((item) => item.tripInstanceId === tripInstanceId);
    if (!trip) {
      return {
        ok: false,
        status: 404,
        error: 'travel_schedule_trip_not_found',
        message: `班次 ${tripInstanceId} 不存在。`,
      };
    }
    const previousStatus = getTravelScheduleTripApprovalStatus(trip, revision.status);
    const status = getNextTravelScheduleItemApprovalStatus(previousStatus, input.action);
    if (!status) {
      return invalidTransition('当前班次状态不允许执行该审批动作。');
    }
    if (nextStatus && status !== nextStatus) {
      return invalidTransition('所选班次的审批结果不一致，请分批处理。');
    }
    nextStatus = status;
    previousStatuses[tripInstanceId] = previousStatus;
  }

  if (!nextStatus) {
    return invalidTransition('没有可处理的班次。');
  }

  const changedAt = new Date().toISOString();
  const nextTrips = revision.trips.map((trip) =>
    targetIds.includes(trip.tripInstanceId)
      ? withTravelScheduleItemApprovalFields(
          trip,
          nextStatus as TransitItemApprovalStatus,
          input.actorId,
          changedAt,
          input.reason,
        )
      : trip,
  );
  const updated = await updateTravelScheduleRevision(input.revisionId, (current) => ({
    ...current,
    trips: nextTrips,
  }));

  if (updated) {
    if (nextStatus === 'published' || nextStatus === 'archived') {
      clearTravelScheduleQueryCache();
    }
    await emitEvent('TravelScheduleTripsApprovalBatchChanged', input.actorId, {
      scheduleServiceId: updated.scheduleServiceId,
      revisionId: updated.revisionId,
      actorId: input.actorId,
      changedAt,
      action: input.action,
      tripInstanceIds: targetIds,
      previousStatuses: previousStatuses as Record<string, TransitItemApprovalStatus>,
      nextStatus: nextStatus as TransitItemApprovalStatus,
      reason: input.reason,
    });
  }

  return { ok: true, revision: updated };
}

export async function deleteTravelScheduleTrip(input: {
  revisionId: string;
  actorId: string;
  tripInstanceId: string;
}): Promise<TravelScheduleRevisionActionResult> {
  const revision = await findTravelScheduleRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  if (!canEditTravelScheduleRevisionTripStatus(revision.status)) {
    return invalidTransition('当前班次版本状态不允许删除班次。');
  }

  const trip = revision.trips.find((item) => item.tripInstanceId === input.tripInstanceId);
  if (!trip) {
    return {
      ok: false,
      status: 404,
      error: 'travel_schedule_trip_not_found',
      message: '班次不存在。',
    };
  }

  const deletedAt = new Date().toISOString();
  const tripStatus = getTravelScheduleTripApprovalStatus(trip, revision.status);
  const nextTrips =
    tripStatus === 'published'
      ? revision.trips.map((item) =>
          item.tripInstanceId === input.tripInstanceId
            ? withTravelScheduleItemApprovalFields(item, 'archived', input.actorId, deletedAt)
            : item,
        )
      : revision.trips.filter((item) => item.tripInstanceId !== input.tripInstanceId);
  const publishedValidationError = getPublishedTravelScheduleMutationError(revision, nextTrips);
  if (publishedValidationError) {
    return invalidTransition(publishedValidationError);
  }
  const updated = await updateTravelScheduleRevision(input.revisionId, (current) =>
    applyTravelScheduleTripMutation(current, nextTrips),
  );

  if (updated) {
    clearTravelScheduleQueryCache();
    await emitEvent('TravelScheduleTripDeleted', input.actorId, {
      scheduleServiceId: updated.scheduleServiceId,
      revisionId: updated.revisionId,
      tripInstanceId: trip.tripInstanceId,
      serviceKind: trip.serviceKind,
      lineName: trip.lineName,
      deletedBy: input.actorId,
      deletedAt,
    });
  }

  return { ok: true, revision: updated };
}

export async function updateTravelScheduleTripApprovalStatus(input: {
  revisionId: string;
  actorId: string;
  tripInstanceId: string;
  action: 'submit' | 'approve' | 'reject' | 'publish' | 'archive';
  reason?: string;
}): Promise<TravelScheduleRevisionActionResult> {
  const revision = await findTravelScheduleRevision(input.revisionId);
  if (!revision) {
    return notFound();
  }

  const trip = revision.trips.find((item) => item.tripInstanceId === input.tripInstanceId);
  if (!trip) {
    return {
      ok: false,
      status: 404,
      error: 'travel_schedule_trip_not_found',
      message: '班次数据版本中不存在该班次。',
    };
  }

  const previousStatus = getTravelScheduleTripApprovalStatus(trip, revision.status);
  const nextStatus = getNextTravelScheduleItemApprovalStatus(previousStatus, input.action);
  if (!nextStatus) {
    return invalidTransition('当前班次状态不允许执行该审批动作。');
  }

  const changedAt = new Date().toISOString();
  const nextTrips = revision.trips.map((item) =>
    item.tripInstanceId === input.tripInstanceId
      ? withTravelScheduleItemApprovalFields(
          item,
          nextStatus,
          input.actorId,
          changedAt,
          input.reason,
        )
      : item,
  );
  const updated = await updateTravelScheduleRevision(input.revisionId, (current) => ({
    ...current,
    trips: nextTrips,
  }));

  if (updated) {
    if (nextStatus === 'published' || nextStatus === 'archived') {
      clearTravelScheduleQueryCache();
    }
    await emitEvent('TravelScheduleTripApprovalChanged', input.actorId, {
      scheduleServiceId: updated.scheduleServiceId,
      revisionId: updated.revisionId,
      tripInstanceId: trip.tripInstanceId,
      lineName: trip.lineName,
      previousStatus,
      nextStatus,
      actorId: input.actorId,
      changedAt,
      reason: input.reason,
    });
  }

  return { ok: true, revision: updated };
}

function normalizeTravelScheduleTripPatch(
  trip: TravelTripInstance,
  patch: TravelScheduleTripUpdatePatch,
  services: TravelScheduleRevision['services'],
): TravelTripInstance {
  const nextStopTimes =
    patch.stopTimes === undefined ? trip.stopTimes : normalizeTravelTripStopTimes(patch.stopTimes);
  const nextStationNames = normalizeStringList(
    nextStopTimes?.map((stopTime) => stopTime.stationName) ??
      patch.stationNames ??
      trip.stationNames,
  );
  const nextStoppingTimes = nextStopTimes?.filter((stopTime) => stopTime.isStop) ?? [];
  const firstStoppingTime = nextStoppingTimes[0];
  const lastStoppingTime = nextStoppingTimes.at(-1);
  const nextServiceKind = patch.serviceKind ?? trip.serviceKind;
  const nextServiceSummary =
    services.find((service) => service.kind === nextServiceKind) ??
    services.find((service) => service.kind === trip.serviceKind) ??
    null;
  const nextOperatingCalendar =
    patch.operatingCalendar === undefined
      ? trip.operatingCalendar
      : patch.operatingCalendar === null
        ? undefined
        : { ...patch.operatingCalendar, updatedAt: new Date().toISOString() };
  const nextTrip: TravelTripInstance = {
    ...trip,
    tripCode: patch.tripCode === undefined ? trip.tripCode : optionalTrimmedString(patch.tripCode),
    serviceKind: nextServiceKind,
    serviceId: nextServiceSummary?.serviceId ?? trip.serviceId,
    serviceLabel: nextServiceSummary?.label ?? trip.serviceLabel,
    serviceNature:
      patch.serviceNature === undefined
        ? trip.serviceNature
        : optionalTrimmedString(patch.serviceNature),
    departureTime:
      patch.departureTime?.trim() ||
      (patch.stopTimes ? firstStoppingTime?.departureTime : undefined) ||
      trip.departureTime,
    arrivalTime:
      patch.arrivalTime === undefined
        ? patch.stopTimes
          ? (lastStoppingTime?.arrivalTime ?? lastStoppingTime?.departureTime ?? trip.arrivalTime)
          : trip.arrivalTime
        : optionalTrimmedString(patch.arrivalTime),
    arrivalDayOffset:
      patch.arrivalDayOffset ??
      (patch.stopTimes
        ? (lastStoppingTime?.arrivalDayOffset ?? lastStoppingTime?.departureDayOffset)
        : undefined) ??
      trip.arrivalDayOffset,
    lineName: patch.lineName?.trim() || trip.lineName,
    routeNote:
      patch.routeNote === undefined ? trip.routeNote : optionalTrimmedString(patch.routeNote),
    stationNames: nextStationNames,
    stopTimes: nextStopTimes,
    timingSource:
      patch.timingSource ?? (patch.stopTimes === undefined ? trip.timingSource : 'manual'),
    originStationName:
      patch.originStationName === undefined
        ? patch.stationNames || patch.stopTimes
          ? (firstStoppingTime?.stationName ?? nextStationNames[0])
          : trip.originStationName
        : optionalTrimmedString(patch.originStationName),
    destinationStationName:
      patch.destinationStationName === undefined
        ? patch.stationNames || patch.stopTimes
          ? (lastStoppingTime?.stationName ?? nextStationNames.at(-1))
          : trip.destinationStationName
        : optionalTrimmedString(patch.destinationStationName),
    fareText: patch.fareText === undefined ? trip.fareText : optionalTrimmedString(patch.fareText),
    operator: patch.operator === undefined ? trip.operator : optionalTrimmedString(patch.operator),
    bookingUrl:
      patch.bookingUrl === undefined ? trip.bookingUrl : optionalTrimmedString(patch.bookingUrl),
    runtimeText:
      patch.runtimeText === undefined ? trip.runtimeText : optionalTrimmedString(patch.runtimeText),
    gateText: patch.gateText === undefined ? trip.gateText : optionalTrimmedString(patch.gateText),
    vehicleTypeText:
      patch.vehicleTypeText === undefined
        ? trip.vehicleTypeText
        : optionalTrimmedString(patch.vehicleTypeText),
    vehicleModelText:
      patch.vehicleModelText === undefined
        ? trip.vehicleModelText
        : optionalTrimmedString(patch.vehicleModelText),
    operatingDays:
      patch.operatingDays === undefined
        ? trip.operatingDays
        : normalizeStringList(patch.operatingDays),
    operatingCalendar: nextOperatingCalendar,
    availability: patch.availability ?? trip.availability,
    sourcePath:
      patch.sourcePath === undefined ? trip.sourcePath : optionalTrimmedString(patch.sourcePath),
  };

  if (nextTrip.operatingDays?.length === 0) {
    nextTrip.operatingDays = undefined;
  }

  if (nextTrip.operatingCalendar) {
    // 旧字段改为派生只读：只按 patterns 展开，节假日/调休无法用星期码表达。
    nextTrip.operatingDays = deriveOperatingDays(nextTrip.operatingCalendar.patterns);
  }

  const tripKey = deriveTravelTripKey(nextTrip);
  nextTrip.tripKey = tripKey;
  nextTrip.tripKeyStatus = tripKey ? 'derived' : 'legacy_unkeyed';

  return nextTrip;
}

function getChangedTravelScheduleTripFields(
  previous: TravelTripInstance,
  next: TravelTripInstance,
): TravelScheduleTripEditableField[] {
  const fields: TravelScheduleTripEditableField[] = [
    'tripCode',
    'serviceKind',
    'serviceNature',
    'departureTime',
    'arrivalTime',
    'arrivalDayOffset',
    'lineName',
    'routeNote',
    'stationNames',
    'stopTimes',
    'timingSource',
    'originStationName',
    'destinationStationName',
    'fareText',
    'operator',
    'bookingUrl',
    'runtimeText',
    'gateText',
    'vehicleTypeText',
    'vehicleModelText',
    'operatingDays',
    'operatingCalendar',
    'availability',
    'sourcePath',
  ];

  return fields.filter((field) => {
    const previousValue = previous[field];
    const nextValue = next[field];
    if (Array.isArray(previousValue) || Array.isArray(nextValue)) {
      return JSON.stringify(previousValue ?? []) !== JSON.stringify(nextValue ?? []);
    }

    return (previousValue ?? '') !== (nextValue ?? '');
  });
}

function buildCreatedTravelScheduleTrip(
  patch: TravelScheduleTripCreateInput,
  services: TravelScheduleRevision['services'],
): TravelTripInstance {
  const stopTimes = normalizeTravelTripStopTimes(patch.stopTimes);
  const stationNames = normalizeStringList(
    stopTimes?.map((stopTime) => stopTime.stationName) ?? patch.stationNames,
  );
  const stoppingTimes = stopTimes?.filter((stopTime) => stopTime.isStop) ?? [];
  const firstStoppingTime = stoppingTimes[0];
  const lastStoppingTime = stoppingTimes.at(-1);
  const service =
    services.find((item) => item.kind === patch.serviceKind) ??
    services.find((item) => item.kind === 'custom') ??
    null;

  return {
    tripInstanceId: `manual_trip_${randomUUID()}`,
    approvalStatus: 'imported',
    tripCode: optionalTrimmedString(patch.tripCode),
    serviceId: service?.serviceId,
    serviceKind: patch.serviceKind,
    serviceLabel: service?.label ?? patch.serviceKind,
    serviceNature: optionalTrimmedString(patch.serviceNature),
    departureTime: firstStoppingTime?.departureTime ?? patch.departureTime.trim(),
    arrivalTime:
      lastStoppingTime?.arrivalTime ??
      lastStoppingTime?.departureTime ??
      optionalTrimmedString(patch.arrivalTime),
    arrivalDayOffset:
      lastStoppingTime?.arrivalDayOffset ??
      lastStoppingTime?.departureDayOffset ??
      patch.arrivalDayOffset,
    lineName: patch.lineName.trim(),
    routeNote: optionalTrimmedString(patch.routeNote),
    stationNames,
    stopTimes,
    timingSource: patch.timingSource ?? (stopTimes ? 'manual' : undefined),
    originStationName:
      optionalTrimmedString(patch.originStationName) ??
      firstStoppingTime?.stationName ??
      stationNames[0],
    destinationStationName:
      optionalTrimmedString(patch.destinationStationName) ??
      lastStoppingTime?.stationName ??
      stationNames.at(-1),
    fareText: optionalTrimmedString(patch.fareText),
    operator: optionalTrimmedString(patch.operator),
    bookingUrl: optionalTrimmedString(patch.bookingUrl),
    runtimeText: optionalTrimmedString(patch.runtimeText),
    gateText: optionalTrimmedString(patch.gateText),
    vehicleTypeText: optionalTrimmedString(patch.vehicleTypeText),
    vehicleModelText: optionalTrimmedString(patch.vehicleModelText),
    operatingDays: normalizeOptionalStringList(patch.operatingDays),
    operatingCalendar: patch.operatingCalendar
      ? { ...patch.operatingCalendar, updatedAt: new Date().toISOString() }
      : undefined,
    availability: patch.availability,
    sourcePath: optionalTrimmedString(patch.sourcePath),
  };
}

/**
 * 手动重建班次会生成新的 tripInstanceId，但 tripKey 稳定；
 * 若同一版本内已有同键班次，则沿用其运营日历，避免规则在重建后丢失。
 */
function adoptOperatingCalendarFromExistingTrips(
  trip: TravelTripInstance,
  existingTrips: readonly TravelTripInstance[],
): TravelTripInstance {
  const tripKey = deriveTravelTripKey(trip);
  const calendar =
    trip.operatingCalendar ??
    (tripKey
      ? existingTrips.find((item) => item.tripKey === tripKey && item.operatingCalendar)
          ?.operatingCalendar
      : undefined);

  return {
    ...trip,
    tripKey,
    tripKeyStatus: tripKey ? 'derived' : 'legacy_unkeyed',
    operatingCalendar: calendar,
    operatingDays: calendar ? deriveOperatingDays(calendar.patterns) : trip.operatingDays,
  };
}

function applyTravelScheduleTripMutation(
  revision: TravelScheduleRevision,
  trips: TravelTripInstance[],
): TravelScheduleRevision {
  const nextServices = rebuildTravelScheduleServiceSummaries(revision.services, trips);
  const snapshot = buildTravelScheduleSnapshotForValidation(revision, trips, nextServices);
  const validation = validateTravelScheduleSnapshot(snapshot);
  const nextStatus = getTravelScheduleRevisionEditableStatus(
    revision.status,
    validation.errorCount,
  );
  const shouldResetReviewTrail =
    revision.status === 'pending_review' || revision.status === 'approved';

  return {
    ...revision,
    trips,
    services: nextServices,
    stationOptions: buildTravelScheduleStationOptions(trips),
    validation,
    status: nextStatus,
    submittedAt: shouldResetReviewTrail ? undefined : revision.submittedAt,
    submittedBy: shouldResetReviewTrail ? undefined : revision.submittedBy,
    reviewedAt: shouldResetReviewTrail ? undefined : revision.reviewedAt,
    reviewedBy: shouldResetReviewTrail ? undefined : revision.reviewedBy,
    reviewReason: shouldResetReviewTrail ? undefined : revision.reviewReason,
  };
}

function canEditTravelScheduleRevisionTripStatus(status: TravelScheduleRevisionStatus): boolean {
  return (
    status === 'imported' ||
    status === 'validation_failed' ||
    status === 'pending_review' ||
    status === 'approved' ||
    status === 'published' ||
    status === 'rejected'
  );
}

function getTravelScheduleTripApprovalStatus(
  trip: TravelTripInstance,
  fallbackStatus: TravelScheduleRevisionStatus,
): TransitItemApprovalStatus {
  return trip.approvalStatus ?? normalizeTravelScheduleRevisionStatusForItem(fallbackStatus);
}

function normalizeTravelScheduleRevisionStatusForItem(
  status: TravelScheduleRevisionStatus,
): TransitItemApprovalStatus {
  if (status === 'validation_failed') {
    return 'imported';
  }
  if (status === 'superseded') {
    return 'published';
  }
  return status;
}

function getNextTravelScheduleItemApprovalStatus(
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

function withTravelScheduleItemApprovalFields<T extends object>(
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

function getPublishedTravelScheduleMutationError(
  revision: TravelScheduleRevision,
  nextTrips: TravelTripInstance[],
): string | null {
  if (revision.status !== 'published') {
    return null;
  }

  const candidate = applyTravelScheduleTripMutation(revision, nextTrips);
  if (candidate.validation.errorCount === 0) {
    return null;
  }

  return '当前发布中的班次版本不能保存会产生校验错误的改动。';
}

function getTravelScheduleRevisionEditableStatus(
  status: TravelScheduleRevisionStatus,
  errorCount: number,
): TravelScheduleRevisionStatus {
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

function normalizeOptionalStringList(values: string[] | undefined): string[] | undefined {
  const normalized = normalizeStringList(values);
  return normalized.length > 0 ? normalized : undefined;
}

function buildTravelScheduleSnapshotForValidation(
  revision: TravelScheduleRevision,
  trips: TravelTripInstance[],
  services = rebuildTravelScheduleServiceSummaries(revision.services, trips),
): TravelScheduleQueryResult {
  return {
    services,
    trips,
    serviceNotices: revision.serviceNotices,
    stationOptions: buildTravelScheduleStationOptions(trips),
    sourceFiles: revision.sourceFiles,
    notice: revision.notice,
  };
}

function rebuildTravelScheduleServiceSummaries(
  services: TravelScheduleRevision['services'],
  trips: TravelTripInstance[],
): TravelScheduleRevision['services'] {
  return services.map((service) => {
    const serviceTrips = trips.filter((trip) => trip.serviceKind === service.kind);
    const stations = new Set(serviceTrips.flatMap((trip) => trip.stationNames));
    return {
      ...service,
      tripCount: serviceTrips.length,
      stationCount: stations.size,
    };
  });
}

function buildTravelScheduleStationOptions(trips: TravelTripInstance[]): string[] {
  return Array.from(
    new Set(
      trips.flatMap((trip) =>
        trip.stopTimes?.length
          ? trip.stopTimes
              .filter((stopTime) => stopTime.isStop)
              .map((stopTime) => stopTime.stationName)
          : trip.stationNames,
      ),
    ),
  ).sort((left, right) => left.localeCompare(right, 'zh-Hans-CN'));
}

function optionalTrimmedString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function normalizeStringList(values: string[] | undefined): string[] {
  return Array.from(new Set((values ?? []).map((value) => value.trim()).filter(Boolean)));
}

function validateTravelScheduleSnapshot(
  snapshot: TravelScheduleQueryResult,
): TravelScheduleRevision['validation'] {
  const issues: TravelScheduleValidationIssue[] = [];
  const activeServices = snapshot.services.filter((service) => service.status === 'active');

  if (activeServices.length === 0) {
    issues.push(
      createTravelScheduleValidationIssue({
        count: 1,
        examples: snapshot.services
          .map((service) => `${service.label}：${service.status}`)
          .slice(0, 6),
        kind: 'no_active_service',
        message: '没有读取到已接入的可排班服务。',
        severity: 'error',
      }),
    );
  }

  if (snapshot.trips.length === 0) {
    issues.push(
      createTravelScheduleValidationIssue({
        count: 1,
        examples: snapshot.sourceFiles,
        kind: 'no_trips',
        message: '没有读取到任何真实班次。',
        severity: 'error',
      }),
    );
  }

  if (snapshot.sourceFiles.length === 0) {
    issues.push(
      createTravelScheduleValidationIssue({
        count: 1,
        examples: [],
        kind: 'source_unavailable',
        message: '班次快照没有记录来源文件，后续难以追踪数据来源。',
        severity: 'warning',
      }),
    );
  }

  const activeServicesWithoutTrips = activeServices.filter((service) => service.tripCount === 0);
  if (activeServicesWithoutTrips.length > 0) {
    issues.push(
      createTravelScheduleValidationIssue({
        count: activeServicesWithoutTrips.length,
        examples: activeServicesWithoutTrips.slice(0, 6).map((service) => service.label),
        kind: 'service_without_trips',
        message: `${activeServicesWithoutTrips.length} 个已接入服务当前没有班次。`,
        severity: 'warning',
      }),
    );
  }

  const tripsWithoutStations = snapshot.trips.filter((trip) => trip.stationNames.length < 2);
  if (tripsWithoutStations.length > 0) {
    issues.push(
      createTravelScheduleValidationIssue({
        count: tripsWithoutStations.length,
        examples: tripsWithoutStations
          .slice(0, 6)
          .map((trip) => trip.tripCode ?? trip.tripInstanceId),
        kind: 'trip_without_station',
        message: `${tripsWithoutStations.length} 个班次缺少完整起终点或经停站点。`,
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

function countTravelScheduleItems(revision: TravelScheduleRevision): {
  serviceCount: number;
  tripInstanceCount: number;
  stationOptionCount: number;
} {
  return {
    serviceCount: revision.services.length,
    stationOptionCount: revision.stationOptions.length,
    tripInstanceCount: revision.trips.length,
  };
}

function getTravelScheduleServiceKinds(revision: TravelScheduleRevision): TicketableServiceKind[] {
  return Array.from(new Set(revision.trips.map((trip) => trip.serviceKind))).sort();
}

function createTravelScheduleValidationIssue(
  input: TravelScheduleValidationIssue,
): TravelScheduleValidationIssue {
  return {
    ...input,
    examples: input.examples.filter(Boolean),
  };
}

function notFound(): TravelScheduleRevisionActionResult {
  return {
    ok: false,
    status: 404,
    error: 'travel_schedule_revision_not_found',
    message: '班次数据版本不存在。',
  };
}

function invalidTransition(reason?: string): TravelScheduleRevisionActionResult {
  return {
    ok: false,
    status: 409,
    error: 'invalid_travel_schedule_revision_state',
    message: reason ?? '当前班次数据版本状态不允许执行该操作。',
  };
}

async function emitTravelScheduleConflictEvent(
  revision: TravelScheduleRevision,
  actorId: string,
  detectedAt: string,
): Promise<void> {
  const conflicts = detectTravelScheduleConflicts(revision.trips);
  if (conflicts.length === 0) {
    return;
  }

  await emitEvent('TravelScheduleConflictDetected', actorId, {
    scheduleServiceId: revision.scheduleServiceId,
    revisionId: revision.revisionId,
    conflictCount: conflicts.length,
    conflictKinds: Array.from(new Set(conflicts.map((conflict) => conflict.kind))),
    affectedTripInstanceIds: Array.from(
      new Set(conflicts.flatMap((conflict) => conflict.tripInstanceIds)),
    ),
    detectedAt,
  });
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
