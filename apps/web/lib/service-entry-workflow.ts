import { randomUUID } from 'node:crypto';
import type {
  ServiceEntry,
  ServiceEntryStatus,
  YctEventPayloadMap,
  YctEventType,
} from '@yct/contracts';
import { publishDomainEvent } from './app-event-bus';
import {
  createLocalServiceEntry,
  deleteLocalServiceEntry,
  findLocalServiceEntry,
  listServiceEntries,
  updateLocalServiceEntry,
  withServiceEntryStatus,
} from './service-entry-store';
import { ensureMaterialSymbolAssetListenersRegistered } from './material-symbol-asset-listeners';

ensureMaterialSymbolAssetListenersRegistered();

const serviceEntryTransitions: Record<ServiceEntryStatus, ServiceEntryStatus[]> = {
  draft: ['pending_review', 'archived'],
  pending_review: ['approved', 'rejected', 'archived'],
  approved: ['published', 'archived'],
  rejected: ['draft', 'archived'],
  published: ['archived'],
  archived: [],
};

const serviceEntryStatuses = new Set<string>(Object.keys(serviceEntryTransitions));

/** 存储数据可能被手工改坏；状态机读取前先校验，避免索引 undefined 抛 TypeError。 */
function isServiceEntryStatus(value: unknown): value is ServiceEntryStatus {
  return typeof value === 'string' && serviceEntryStatuses.has(value);
}

export interface ServiceEntryActionResult {
  ok: boolean;
  entry?: ServiceEntry;
  status?: number;
  error?: string;
  message?: string;
}

export async function listAdminServiceEntries(): Promise<ServiceEntry[]> {
  return listServiceEntries();
}

export async function createServiceEntryDraft(input: {
  title: string;
  description?: string;
  categoryId: ServiceEntry['categoryId'];
  icon: string;
  href: string;
  openMode: ServiceEntry['openMode'];
  sortOrder: number;
  actorId: string;
}): Promise<ServiceEntryActionResult> {
  const entry = await createLocalServiceEntry(input);
  return { ok: true, entry };
}

export async function updateServiceEntry(input: {
  serviceEntryId: string;
  title: string;
  description?: string;
  categoryId: ServiceEntry['categoryId'];
  icon: string;
  href: string;
  openMode: ServiceEntry['openMode'];
  sortOrder: number;
  actorId: string;
}): Promise<ServiceEntryActionResult> {
  const entry = await findLocalServiceEntry(input.serviceEntryId);
  if (!entry) {
    return notFound();
  }

  const patch = {
    title: input.title.trim(),
    description: normalizeOptionalText(input.description),
    categoryId: input.categoryId,
    icon: input.icon.trim(),
    href: input.href.trim(),
    openMode: input.openMode,
    sortOrder: input.sortOrder,
  };
  const changedFields = getChangedServiceEntryFields(entry, patch);
  if (changedFields.length === 0) {
    return { ok: true, entry };
  }

  const updated = await updateLocalServiceEntry(input.serviceEntryId, (current) => {
    const shouldReturnRejectedEntryToDraft = current.status === 'rejected';
    return {
      ...current,
      ...patch,
      status: shouldReturnRejectedEntryToDraft ? 'draft' : current.status,
      reviewedBy: shouldReturnRejectedEntryToDraft ? undefined : current.reviewedBy,
      reviewedAt: shouldReturnRejectedEntryToDraft ? undefined : current.reviewedAt,
      reviewReason: shouldReturnRejectedEntryToDraft ? undefined : current.reviewReason,
    };
  });

  if (updated) {
    await emitEvent('ServiceEntryUpdated', input.actorId, {
      serviceEntryId: updated.id,
      updatedBy: input.actorId,
      updatedAt: new Date().toISOString(),
      icon: updated.icon,
      changedFields,
    });
  }

  return { ok: true, entry: updated };
}

export async function submitServiceEntry(input: {
  serviceEntryId: string;
  actorId: string;
}): Promise<ServiceEntryActionResult> {
  const entry = await findLocalServiceEntry(input.serviceEntryId);
  if (!entry) {
    return notFound();
  }

  const transition = transitionServiceEntryStatus(entry.status, 'pending_review');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const now = new Date().toISOString();
  const updated = await updateLocalServiceEntry(input.serviceEntryId, (current) =>
    withServiceEntryStatus(current, 'pending_review', {
      submittedBy: input.actorId,
      submittedAt: now,
    }),
  );

  if (updated) {
    await emitEvent('ServiceEntrySubmitted', input.actorId, {
      serviceEntryId: updated.id,
      title: updated.title,
      categoryId: updated.categoryId,
      href: updated.href,
      icon: updated.icon,
    });
  }

  return { ok: true, entry: updated };
}

export async function reviewServiceEntry(input: {
  serviceEntryId: string;
  actorId: string;
  decision: 'approved' | 'rejected';
  reason?: string;
}): Promise<ServiceEntryActionResult> {
  const entry = await findLocalServiceEntry(input.serviceEntryId);
  if (!entry) {
    return notFound();
  }

  const nextStatus = input.decision === 'approved' ? 'approved' : 'rejected';
  const transition = transitionServiceEntryStatus(entry.status, nextStatus);
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const now = new Date().toISOString();
  const updated = await updateLocalServiceEntry(input.serviceEntryId, (current) =>
    withServiceEntryStatus(current, nextStatus, {
      reviewedBy: input.actorId,
      reviewedAt: now,
      reviewReason: input.reason,
    }),
  );

  if (updated) {
    await emitEvent('ServiceEntryReviewed', input.actorId, {
      serviceEntryId: updated.id,
      decision: input.decision,
      reviewerId: input.actorId,
      reason: input.reason,
    });
  }

  return { ok: true, entry: updated };
}

export async function publishServiceEntry(input: {
  serviceEntryId: string;
  actorId: string;
}): Promise<ServiceEntryActionResult> {
  const entry = await findLocalServiceEntry(input.serviceEntryId);
  if (!entry) {
    return notFound();
  }

  const transition = transitionServiceEntryStatus(entry.status, 'published');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const publishedAt = new Date().toISOString();
  const updated = await updateLocalServiceEntry(input.serviceEntryId, (current) =>
    withServiceEntryStatus(current, 'published', {
      publishedAt,
    }),
  );

  if (updated) {
    await emitEvent('ServiceEntryPublished', input.actorId, {
      serviceEntryId: updated.id,
      categoryId: updated.categoryId,
      href: updated.href,
      publishedAt,
    });
  }

  return { ok: true, entry: updated };
}

export async function archiveServiceEntry(input: {
  serviceEntryId: string;
  actorId: string;
}): Promise<ServiceEntryActionResult> {
  const entry = await findLocalServiceEntry(input.serviceEntryId);
  if (!entry) {
    return notFound();
  }

  if (!isServiceEntryStatus(entry.status)) {
    return invalidTransition(`服务入口状态数据不合法：${String(entry.status)}`);
  }
  if (entry.status === 'archived') {
    return invalidTransition('服务入口已归档，不能重复归档。');
  }

  const previousStatus = entry.status as Exclude<ServiceEntryStatus, 'archived'>;
  const transition = transitionServiceEntryStatus(previousStatus, 'archived');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const archivedAt = new Date().toISOString();
  const updated = await updateLocalServiceEntry(input.serviceEntryId, (current) =>
    withServiceEntryStatus(current, 'archived'),
  );

  if (updated) {
    await emitEvent('ServiceEntryArchived', input.actorId, {
      serviceEntryId: updated.id,
      previousStatus,
      archivedBy: input.actorId,
      archivedAt,
    });
  }

  return { ok: true, entry: updated };
}

export async function deleteServiceEntry(input: {
  serviceEntryId: string;
  actorId: string;
}): Promise<ServiceEntryActionResult> {
  const entry = await findLocalServiceEntry(input.serviceEntryId);
  if (!entry) {
    return notFound();
  }

  const deleted = await deleteLocalServiceEntry(input.serviceEntryId);
  if (deleted) {
    await emitEvent('ServiceEntryDeleted', input.actorId, {
      serviceEntryId: deleted.id,
      previousStatus: deleted.status,
      deletedBy: input.actorId,
      deletedAt: new Date().toISOString(),
    });
  }

  return { ok: true, entry: deleted };
}

function transitionServiceEntryStatus(current: ServiceEntryStatus, next: ServiceEntryStatus) {
  if (!isServiceEntryStatus(current) || !isServiceEntryStatus(next)) {
    return {
      ok: false,
      reason: `服务入口状态数据不合法：${String(current)} → ${String(next)}`,
    };
  }

  if (current === next) {
    return { ok: true };
  }

  if (!serviceEntryTransitions[current].includes(next)) {
    return {
      ok: false,
      reason: `服务入口不能从 ${current} 转换到 ${next}`,
    };
  }

  return { ok: true };
}

function notFound(): ServiceEntryActionResult {
  return {
    ok: false,
    status: 404,
    error: 'service_entry_not_found',
    message: '服务入口不存在。',
  };
}

function invalidTransition(reason?: string): ServiceEntryActionResult {
  return {
    ok: false,
    status: 409,
    error: 'invalid_service_entry_state',
    message: reason ?? '当前服务入口状态不允许执行该操作。',
  };
}

function getChangedServiceEntryFields(
  entry: ServiceEntry,
  patch: Pick<
    ServiceEntry,
    'title' | 'description' | 'categoryId' | 'icon' | 'href' | 'openMode' | 'sortOrder'
  >,
): Array<'title' | 'description' | 'categoryId' | 'icon' | 'href' | 'openMode' | 'sortOrder'> {
  return (
    ['title', 'description', 'categoryId', 'icon', 'href', 'openMode', 'sortOrder'] as const
  ).filter((field) => (entry[field] ?? '') !== (patch[field] ?? ''));
}

function normalizeOptionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? '';
  return trimmed || undefined;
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
