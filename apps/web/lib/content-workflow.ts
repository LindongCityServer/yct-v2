import { randomUUID } from 'node:crypto';
import type {
  ContentPublishMode,
  ContentRevisionStatus,
  YctEventPayloadMap,
  YctEventType,
} from '@yct/contracts';
import { canPublishContentRevision, transitionContentRevisionStatus } from '@yct/domain';
import { publishDomainEvent } from './app-event-bus';
import { listContentAssetRecords } from './content-asset-store';
import { buildContentAssetIndex, resolveContentAssetUsage } from './content-asset-usage';
import {
  createContentRecord,
  findContentRecord,
  listContentRecords,
  type StoredContentMetadata,
  type StoredContentRecord,
  updateContentRecord,
  withRevisionStatus,
} from './content-store';
import { readLegacyOperationsDetails } from './legacy-content';
import { ensureAdminActivityNotificationListenersRegistered } from './admin-activity-notification-listeners';
import { ensureContentPoiReadModelListenersRegistered } from './content-poi-read-model';
import { ensureOperationsReminderRefreshListenersRegistered } from './operations-reminder-refresh-listeners';

ensureAdminActivityNotificationListenersRegistered();
ensureOperationsReminderRefreshListenersRegistered();
ensureContentPoiReadModelListenersRegistered();

export interface ContentActionResult {
  ok: boolean;
  record?: StoredContentRecord;
  status?: number;
  error?: string;
  message?: string;
}

export type AdminContentRecord = StoredContentRecord & {
  sourceKind: 'legacy_content_data' | 'local_content_store';
};

export async function listAdminContentRecords(): Promise<AdminContentRecord[]> {
  const [localRecords, legacyDetails] = await Promise.all([
    listContentRecords(),
    readLegacyOperationsDetails(),
  ]);
  const localContentIds = new Set(localRecords.map((record) => record.contentId));
  const legacyRecords = legacyDetails.items
    .filter((item) => !localContentIds.has(item.id))
    .map((item) => toLegacyAdminContentRecord(item));

  return [
    ...localRecords.map((record) => ({ ...record, sourceKind: 'local_content_store' as const })),
    ...legacyRecords,
  ];
}

export async function adoptLegacyContent(input: {
  contentId: string;
  actorId: string;
}): Promise<ContentActionResult> {
  const existing = await findContentRecord(input.contentId);
  if (existing) {
    return { ok: true, record: existing };
  }

  const legacyDetails = await readLegacyOperationsDetails();
  const legacyItem = legacyDetails.items.find((item) => item.id === input.contentId);
  if (!legacyItem) {
    return {
      ok: false,
      status: 404,
      error: 'legacy_content_not_found',
      message: '未找到可接管的旧消息。',
    };
  }

  const record = await createContentRecord({
    contentId: legacyItem.id,
    title: legacyItem.title,
    categoryId: legacyItem.categoryId,
    markdown: legacyItem.markdown,
    assetIds: [],
    actorId: input.actorId,
    metadata: {
      excerpt: legacyItem.excerpt,
      showInBanner: legacyItem.showInBanner,
      bannerSortOrder: legacyItem.bannerSortOrder,
      iiiaRating: legacyItem.iiiaRating,
      coverColor: legacyItem.coverColor,
      coverImageUrl: legacyItem.coverImageUrl,
      expiresAt: legacyItem.expiresAt,
    },
  });

  await emitEvent('ContentLegacyAdopted', input.actorId, {
    contentId: record.contentId,
    revisionId: record.revision.id,
    legacySourceId: legacyItem.id,
    title: record.revision.title,
  });

  return { ok: true, record };
}

export async function createContentDraft(input: {
  title: string;
  categoryId: string;
  markdown: string;
  assetIds: string[];
  metadata: StoredContentMetadata;
  actorId: string;
}): Promise<ContentActionResult> {
  const { assetIds } = await resolveDraftAssets(input);
  const record = await createContentRecord({
    ...input,
    assetIds,
  });
  if (record.metadata.relatedPoiMarkerIds?.length) {
    await emitEvent('ContentPoiBindingsUpdated', input.actorId, {
      contentId: record.contentId,
      revisionId: record.revision.id,
      poiMarkerIds: record.metadata.relatedPoiMarkerIds,
      updatedBy: input.actorId,
    });
  }
  return { ok: true, record };
}

export async function updateContentDraft(input: {
  contentId: string;
  title: string;
  categoryId: string;
  markdown: string;
  assetIds: string[];
  scheduledAt?: string;
  metadata: StoredContentMetadata;
  actorId: string;
}): Promise<ContentActionResult> {
  const record = await findContentRecord(input.contentId);
  if (!record) {
    return notFound();
  }

  const editableStatuses = new Set<ContentRevisionStatus>([
    'draft',
    'pending_review',
    'approved',
    'rejected',
    'published',
  ]);
  if (!editableStatuses.has(record.revision.status)) {
    return invalidTransition('只有草稿、待审核、待发布、已发布或已驳回的内容可以继续编辑。');
  }

  const publishedScheduledAt =
    record.revision.status === 'published' ? record.revision.scheduledAt : undefined;
  if (publishedScheduledAt && !input.scheduledAt) {
    return invalidTransition('已发布的定时内容必须保留定时发布时间。');
  }

  const { assets, assetIds, blockers } = await resolveDraftAssets(input);
  const publishedContentChanged =
    record.revision.title !== input.title ||
    record.revision.categoryId !== input.categoryId ||
    record.revision.markdown !== input.markdown ||
    record.metadata.coverImageUrl !== input.metadata.coverImageUrl ||
    JSON.stringify(record.revision.assetIds) !== JSON.stringify(assetIds);
  const previousPoiMarkerIds = record.metadata.relatedPoiMarkerIds ?? [];
  const nextPoiMarkerIds = input.metadata.relatedPoiMarkerIds ?? [];
  const poiBindingsChanged =
    JSON.stringify(previousPoiMarkerIds) !== JSON.stringify(nextPoiMarkerIds);

  if (record.revision.status === 'published' && publishedContentChanged) {
    if (blockers.length) return assetReviewRequired('当前已发布内容不能直接保存', blockers);

    const publishCheck = canPublishContentRevision({
      revisionStatus: 'approved',
      assetStatuses: assets.map((asset) => asset.status),
      publishMode: record.revision.scheduledAt ? 'scheduled' : 'immediate',
      scheduledAt: record.revision.scheduledAt,
      hasMeaningfulMarkdown: hasMeaningfulContentBody(input.markdown),
    });
    if (!publishCheck.ok) {
      return invalidTransition(`当前已发布内容不能直接保存：${publishCheck.reason}`);
    }
  }

  const previousStatus = record.revision.status as
    'draft' | 'pending_review' | 'approved' | 'rejected' | 'published';
  const nextStatus =
    record.revision.status === 'published'
      ? 'published'
      : record.revision.status === 'draft'
        ? record.revision.status
        : transitionContentRevisionStatus('rejected', 'draft').status;
  const nextScheduledAt =
    nextStatus === 'published'
      ? publishedScheduledAt
        ? (input.scheduledAt ?? publishedScheduledAt)
        : record.revision.scheduledAt
      : undefined;
  const nextPublishedAt =
    nextStatus === 'published'
      ? publishedScheduledAt
        ? nextScheduledAt
        : record.revision.publishedAt
      : undefined;

  const updated = await updateContentRecord(input.contentId, (current) => ({
    ...current,
    revision: {
      ...current.revision,
      title: input.title,
      categoryId: input.categoryId,
      markdown: input.markdown,
      assetIds,
      status: nextStatus,
      submittedAt: nextStatus === 'draft' ? undefined : current.revision.submittedAt,
      reviewedAt: nextStatus === 'draft' ? undefined : current.revision.reviewedAt,
      reviewedBy: nextStatus === 'draft' ? undefined : current.revision.reviewedBy,
      reviewReason: nextStatus === 'draft' ? undefined : current.revision.reviewReason,
      publishedAt: nextPublishedAt,
      scheduledAt: nextScheduledAt,
    },
    metadata: mergeContentMetadata(
      current.metadata,
      input.metadata,
      record.revision.status === 'published',
    ),
    updatedAt: new Date().toISOString(),
  }));

  if (updated) {
    await emitEvent('ContentDraftUpdated', input.actorId, {
      contentId: updated.contentId,
      revisionId: updated.revision.id,
      title: updated.revision.title,
      categoryId: updated.revision.categoryId,
      previousStatus,
    });
    if (poiBindingsChanged) {
      await emitEvent('ContentPoiBindingsUpdated', input.actorId, {
        contentId: updated.contentId,
        revisionId: updated.revision.id,
        poiMarkerIds: updated.metadata.relatedPoiMarkerIds ?? [],
        updatedBy: input.actorId,
      });
    }
  }

  return { ok: true, record: updated };
}

export async function submitContentRevision(input: {
  contentId: string;
  actorId: string;
}): Promise<ContentActionResult> {
  const record = await findContentRecord(input.contentId);
  if (!record) {
    return notFound();
  }

  const transition = transitionContentRevisionStatus(record.revision.status, 'pending_review');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }
  if (!hasMeaningfulContentBody(record.revision.markdown)) {
    return invalidTransition('正文不能为空白内容，请至少补充可见正文后再提交审核。');
  }

  const now = new Date().toISOString();
  const updated = await updateContentRecord(input.contentId, (current) =>
    withRevisionStatus(current, 'pending_review', {
      submittedBy: input.actorId,
      submittedAt: now,
    }),
  );

  if (updated) {
    await emitEvent('ContentSubmitted', input.actorId, {
      contentId: updated.contentId,
      revisionId: updated.revision.id,
      title: updated.revision.title,
      categoryId: updated.revision.categoryId,
    });
  }

  return { ok: true, record: updated };
}

export async function reviewContentRevision(input: {
  contentId: string;
  actorId: string;
  decision: 'approved' | 'rejected';
  reason?: string;
}): Promise<ContentActionResult> {
  const record = await findContentRecord(input.contentId);
  if (!record) {
    return notFound();
  }

  const nextStatus: ContentRevisionStatus = input.decision === 'approved' ? 'approved' : 'rejected';
  const transition = transitionContentRevisionStatus(record.revision.status, nextStatus);
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const now = new Date().toISOString();
  const updated = await updateContentRecord(input.contentId, (current) =>
    withRevisionStatus(current, nextStatus, {
      reviewedBy: input.actorId,
      reviewedAt: now,
      reviewReason: input.reason,
    }),
  );

  if (updated) {
    await emitEvent('ContentReviewed', input.actorId, {
      contentId: updated.contentId,
      revisionId: updated.revision.id,
      decision: input.decision,
      reviewerId: input.actorId,
      reason: input.reason,
    });
  }

  return { ok: true, record: updated };
}

export async function publishContentRevision(input: {
  contentId: string;
  actorId: string;
  mode: ContentPublishMode;
  scheduledAt?: string;
  showEarlyEntry?: boolean;
}): Promise<ContentActionResult> {
  const record = await findContentRecord(input.contentId);
  if (!record) {
    return notFound();
  }

  if (!hasMeaningfulContentBody(record.revision.markdown)) {
    return invalidTransition('正文不能为空白内容，请先补充可见正文后再发布。');
  }

  const { assets, assetIds, blockers } = await resolveDraftAssets({
    ...record.revision,
    metadata: record.metadata,
  });
  if (blockers.length) return assetReviewRequired('无法发布', blockers);

  const publishCheck = canPublishContentRevision({
    revisionStatus: record.revision.status,
    assetStatuses: assets.map((asset) => asset.status),
    publishMode: input.mode,
    scheduledAt: input.scheduledAt,
    hasMeaningfulMarkdown: hasMeaningfulContentBody(record.revision.markdown),
  });

  if (!publishCheck.ok) {
    return invalidTransition(publishCheck.reason);
  }

  const now = new Date().toISOString();
  const publishedAt = input.mode === 'scheduled' ? (input.scheduledAt ?? now) : now;
  const updated = await updateContentRecord(input.contentId, (current) => {
    // 立即发布没有“发布前”阶段；旧客户端未传开关时，定时发布沿用草稿阶段的设置。
    const showEarlyEntry =
      input.mode === 'scheduled'
        ? (input.showEarlyEntry ?? current.metadata.showEarlyEntry === true)
        : false;
    const nextMetadata: StoredContentMetadata = {
      ...current.metadata,
      showEarlyEntry,
    };
    const nextRecord = withRevisionStatus(current, 'published', {
      assetIds,
      scheduledAt: input.mode === 'scheduled' ? input.scheduledAt : undefined,
      publishedAt,
    });

    return {
      ...nextRecord,
      metadata: nextMetadata,
      publishHistory: [
        ...(current.publishHistory ?? []),
        {
          snapshotId: `content_publish_snapshot_${randomUUID()}`,
          revisionId: current.revision.id,
          title: current.revision.title,
          categoryId: current.revision.categoryId,
          markdown: current.revision.markdown,
          assetIds,
          metadata: nextMetadata,
          publishedAt,
          publishedBy: input.actorId,
        },
      ].slice(-20),
    };
  });

  if (updated) {
    await emitEvent('ContentPublished', input.actorId, {
      contentId: updated.contentId,
      revisionId: updated.revision.id,
      publishedAt,
    });
  }

  return { ok: true, record: updated };
}

export async function archiveContentRevision(input: {
  contentId: string;
  actorId: string;
}): Promise<ContentActionResult> {
  let record = await findContentRecord(input.contentId);
  if (!record) {
    const adoption = await adoptLegacyContent(input);
    if (!adoption.ok || !adoption.record) {
      return adoption;
    }
    record = adoption.record;
  }

  const previousStatus = record.revision.status as Exclude<ContentRevisionStatus, 'archived'>;
  const transition = transitionContentRevisionStatus(previousStatus, 'archived');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const updated = await updateContentRecord(input.contentId, (current) =>
    withRevisionStatus(current, 'archived'),
  );

  if (updated) {
    await emitEvent('ContentArchived', input.actorId, {
      contentId: updated.contentId,
      revisionId: updated.revision.id,
      previousStatus,
    });
  }

  return { ok: true, record: updated };
}

export async function restoreContentRevision(input: {
  contentId: string;
  actorId: string;
}): Promise<ContentActionResult> {
  const record = await findContentRecord(input.contentId);
  if (!record) {
    return notFound();
  }
  if (record.revision.status !== 'archived') {
    return invalidTransition('只有已归档的内容可以恢复为草稿。');
  }

  const transition = transitionContentRevisionStatus(record.revision.status, 'draft');
  if (!transition.ok) {
    return invalidTransition(transition.reason);
  }

  const updated = await updateContentRecord(input.contentId, (current) =>
    withRevisionStatus(current, 'draft', {
      submittedBy: undefined,
      submittedAt: undefined,
      reviewedBy: undefined,
      reviewedAt: undefined,
      reviewReason: undefined,
      publishedAt: undefined,
      scheduledAt: undefined,
    }),
  );

  if (updated) {
    await emitEvent('ContentRestored', input.actorId, {
      contentId: updated.contentId,
      revisionId: updated.revision.id,
      title: updated.revision.title,
      categoryId: updated.revision.categoryId,
      previousStatus: 'archived',
    });
  }

  return { ok: true, record: updated };
}

function notFound(): ContentActionResult {
  return {
    ok: false,
    status: 404,
    error: 'content_not_found',
    message: '内容记录不存在。',
  };
}

function toLegacyAdminContentRecord(
  item: Awaited<ReturnType<typeof readLegacyOperationsDetails>>['items'][number],
): AdminContentRecord {
  const timestamp = item.publishedAt ?? '1970-01-01T00:00:00.000Z';
  return {
    contentId: item.id,
    revision: {
      id: `legacy_revision_${item.id}`,
      contentId: item.id,
      title: item.title,
      categoryId: item.categoryId,
      markdown: item.markdown,
      assetIds: [],
      status: 'published',
      publishedAt: item.publishedAt,
    },
    metadata: {
      excerpt: item.excerpt,
      showInBanner: item.showInBanner,
      bannerSortOrder: item.bannerSortOrder,
      customTags: item.customTags,
      iiiaRating: item.iiiaRating,
      coverColor: item.coverColor,
      coverImageUrl: item.coverImageUrl,
      expiresAt: item.expiresAt,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    sourceKind: 'legacy_content_data',
  };
}

function invalidTransition(reason?: string): ContentActionResult {
  return {
    ok: false,
    status: 409,
    error: 'invalid_content_state',
    message: reason ?? '当前内容状态不允许执行该操作。',
  };
}

async function resolveDraftAssets(input: {
  markdown: string;
  assetIds: string[];
  metadata: StoredContentMetadata;
}) {
  // 不包含图片、附件链接或旧站图片的纯文字消息无需读整个素材库。
  const records =
    input.metadata.coverImageUrl || /\]\(|原始图片：/.test(input.markdown)
      ? await listContentAssetRecords()
      : [];
  const usage = resolveContentAssetUsage(
    input.markdown,
    input.metadata.coverImageUrl,
    buildContentAssetIndex(records.map(({ asset }) => asset)),
  );
  // 文章保留备用关联。封面或源码里直接填入的素材地址也补齐关联，不要求先手工绑定。
  const assetIds = [...input.assetIds, ...usage.assets.map((asset) => asset.id)];
  return {
    ...usage,
    assetIds: Array.from(new Set(assetIds.map((id) => id.trim()).filter(Boolean))),
  };
}

function assetReviewRequired(action: string, blockers: string[]): ContentActionResult {
  return {
    ok: false,
    status: 409,
    error: 'content_asset_review_required',
    message: `${action}：${blockers.join('；')}。`,
  };
}

function hasMeaningfulContentBody(markdown: string): boolean {
  return markdown.trim().length > 0;
}

function mergeContentMetadata(
  current: StoredContentMetadata,
  patch: StoredContentMetadata,
  preserveExpiresAt = false,
): StoredContentMetadata {
  return {
    ...current,
    excerpt: patch.excerpt,
    showInBanner: patch.showInBanner,
    showEarlyEntry: Boolean(patch.showEarlyEntry),
    bannerSortOrder: patch.bannerSortOrder,
    customTags: patch.customTags,
    iiiaRating: patch.iiiaRating,
    coverColor: patch.coverColor,
    coverImageUrl: patch.coverImageUrl,
    expiresAt: preserveExpiresAt ? current.expiresAt : patch.expiresAt,
    relatedPoiMarkerIds: patch.relatedPoiMarkerIds,
  };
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
