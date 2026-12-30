import type {
  ApiListResponse,
  OperationsContentDetail,
  OperationsEarlyEntry,
  OperationsFeedItem,
  OperationsFeedResponse,
  OperationsFeedTag,
} from '@yct/contracts';
import { cache } from 'react';
import { createApiMeta } from './api-meta';
import {
  isEarlyEntryPublishedContentRecord,
  isPublicPublishedContentRecord,
  listContentRecords,
  type StoredContentRecord,
} from './content-store';
import { readLegacyOperationDetail, readLegacyOperationsDetails } from './legacy-content';

const tagKeywords: Array<{ tag: OperationsFeedTag; keywords: string[] }> = [
  { tag: 'metro', keywords: ['地铁', '轨道交通', '线网'] },
  { tag: 'bus', keywords: ['公交', '巴士', '客运'] },
  { tag: 'tram', keywords: ['有轨', '电车', '松山湖'] },
  { tag: 'ferry', keywords: ['轮渡', '渡轮', '航线', '码头'] },
];

/** 公开详情入口：正常内容，或仅携带发布时间的安全倒计时入口。 */
export type OperationsPublicEntry =
  | { kind: 'published'; item: OperationsContentDetail }
  | { kind: 'countdown'; earlyEntry: OperationsEarlyEntry };

export async function readOperationsFeed(): Promise<OperationsFeedResponse> {
  const snapshot = await readOperationsSnapshot();
  // items 与 earlyEntries 必须来自同一份本地快照；否则恰逢发布时间边界时，
  // 两次独立读取可能让同一条记录短暂地同时出现在两处或两边都消失。
  return { ...toFeed(snapshot.details), earlyEntries: snapshot.earlyEntries };
}

export async function readLocalOperationsFeed(): Promise<OperationsFeedResponse> {
  const state = await readLocalOperationsState();
  return { ...toFeed(state.publishedDetails), earlyEntries: state.earlyEntries };
}

function toFeed(
  details: ApiListResponse<OperationsContentDetail>,
): ApiListResponse<OperationsFeedItem> {
  return {
    meta: details.meta,
    items: details.items.map(({ markdown: _markdown, sourceKind: _sourceKind, ...item }) => item),
  };
}

export async function readOperationEntry(id: string): Promise<{
  meta: ApiListResponse<OperationsContentDetail>['meta'];
  entry?: OperationsPublicEntry;
}> {
  const state = await readLocalOperationsState();
  const localItem = state.publishedDetails.items.find((item) => item.id === id);

  if (localItem) {
    return {
      meta: state.publishedDetails.meta,
      entry: { kind: 'published', item: localItem },
    };
  }

  const localRecord = state.records.find((record) => record.contentId === id);
  if (localRecord) {
    if (isEarlyEntryPublishedContentRecord(localRecord)) {
      return {
        meta: state.publishedDetails.meta,
        entry: { kind: 'countdown', earlyEntry: toEarlyEntry(localRecord) },
      };
    }

    // 已发布的未来内容即使没开提前入口，也必须挡住同 ID 的旧站内容；
    // 归档内容同理。草稿（含从旧站接管但尚未发布的草稿）仍回退到旧站版本。
    if (localRecord.revision.status === 'published' || localRecord.revision.status === 'archived') {
      return { meta: state.publishedDetails.meta };
    }
  }

  const legacy = await readLegacyOperationDetail(id);
  return {
    meta: legacy.meta,
    entry: legacy.item ? { kind: 'published', item: legacy.item } : undefined,
  };
}

export async function readOperationDetail(id: string): Promise<{
  meta: ApiListResponse<OperationsContentDetail>['meta'];
  item?: OperationsContentDetail;
}> {
  const { meta, entry } = await readOperationEntry(id);
  return {
    meta,
    item: entry?.kind === 'published' ? entry.item : undefined,
  };
}

// 首页消息流和强提醒共用同一次读取与解析；React cache 只在当前 RSC 请求内共享，
// 不跨请求缓存已发布、归档或定时状态。普通 API 调用仍走实时读取。
const readOperationsSnapshot = cache(
  async (): Promise<{
    details: ApiListResponse<OperationsContentDetail>;
    earlyEntries: OperationsEarlyEntry[];
  }> => {
    const [localState, legacyDetails] = await Promise.all([
      readLocalOperationsState(),
      readLegacyOperationsDetails(),
    ]);
    const localDetails = localState.publishedDetails;
    const localContentIds = getLegacyOverrideContentIds(localState.records, localDetails.items);
    const legacyItems = legacyDetails.items.filter((item) => !localContentIds.has(item.id));

    return {
      details: {
        meta: createApiMeta(
          localDetails.items.length > 0 || legacyItems.length > 0
            ? 'ready'
            : legacyDetails.meta.sourceStatus,
          legacyDetails.meta.message,
        ),
        items: [...localDetails.items, ...legacyItems].sort(comparePublishedAtDesc),
      },
      earlyEntries: localState.earlyEntries,
    };
  },
);

export const readOperationsDetails = cache(
  async (): Promise<ApiListResponse<OperationsContentDetail>> =>
    (await readOperationsSnapshot()).details,
);

function getLegacyOverrideContentIds(
  localRecords: ReadonlyArray<StoredContentRecord>,
  localItems: ReadonlyArray<{ id: string }>,
): Set<string> {
  return new Set([
    ...localItems.map((item) => item.id),
    ...localRecords
      .filter(
        (record) => record.revision.status === 'published' || record.revision.status === 'archived',
      )
      .map((record) => record.contentId),
  ]);
}

const readLocalOperationsState = cache(async () => {
  const records = await listContentRecords();
  const now = Date.now();

  return {
    records,
    publishedDetails: {
      meta: createApiMeta('ready'),
      items: records
        .filter((record) => isPublicPublishedContentRecord(record, now))
        .map(toLocalOperationDetail),
    } satisfies ApiListResponse<OperationsContentDetail>,
    earlyEntries: buildEarlyEntries(records, now),
  };
});

function toLocalOperationDetail(record: StoredContentRecord): OperationsContentDetail {
  const publishedAt = record.revision.publishedAt ?? record.updatedAt;
  const titleSegments = splitTitleSegments(record.revision.title);
  const title = titleSegments.join('');

  return {
    id: record.contentId,
    title,
    titleSegments: titleSegments.length > 1 ? titleSegments : undefined,
    categoryId: record.revision.categoryId,
    status: 'published',
    publishedAt,
    displayDate: publishedAt.slice(0, 10),
    expiresAt: record.metadata.expiresAt,
    displayExpireDate: record.metadata.expiresAt?.slice(0, 10),
    excerpt: record.metadata.excerpt ?? buildExcerpt(record.revision.markdown),
    showInBanner: record.metadata.showInBanner,
    bannerSortOrder: record.metadata.bannerSortOrder,
    customTags: record.metadata.customTags,
    iiiaRating: record.metadata.iiiaRating,
    tags: inferTags(
      [title, record.metadata.excerpt, record.revision.categoryId].filter(Boolean).join(' '),
    ),
    coverColor: record.metadata.coverColor,
    coverImageUrl: record.metadata.coverImageUrl,
    relatedPoiMarkerIds: record.metadata.relatedPoiMarkerIds,
    markdown: record.revision.markdown,
    sourceKind: 'local_content_store',
  };
}

function buildEarlyEntries(records: StoredContentRecord[], now: number): OperationsEarlyEntry[] {
  return records
    .filter((record) => isEarlyEntryPublishedContentRecord(record, now))
    .map(toEarlyEntry)
    .sort((left, right) => {
      const timeDiff = toTime(left.publishAt) - toTime(right.publishAt);
      return timeDiff !== 0 ? timeDiff : left.id.localeCompare(right.id);
    });
}

function toEarlyEntry(record: StoredContentRecord): OperationsEarlyEntry {
  return {
    id: record.contentId,
    publishAt: record.revision.publishedAt ?? record.updatedAt,
  };
}

function splitTitleSegments(title: string): string[] {
  const segments = title
    .split(/\|+/)
    .map((segment) => segment.trim())
    .filter(Boolean);

  return segments.length > 0 ? segments : [title.trim() || '未命名内容'];
}

function buildExcerpt(markdown: string): string | undefined {
  const firstParagraph = markdown
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/[#*_`>\-[\]()]/g, '').trim())
    .find(Boolean);

  if (!firstParagraph) {
    return undefined;
  }

  return firstParagraph.length > 120 ? `${firstParagraph.slice(0, 120)}...` : firstParagraph;
}

function inferTags(text: string): OperationsFeedTag[] {
  return tagKeywords
    .filter((entry) => entry.keywords.some((keyword) => text.includes(keyword)))
    .map((entry) => entry.tag);
}

function comparePublishedAtDesc(left: OperationsFeedItem, right: OperationsFeedItem): number {
  return toTime(right.publishedAt) - toTime(left.publishedAt);
}

function toTime(value: string | undefined): number {
  if (!value) {
    return 0;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 0 : date.getTime();
}
