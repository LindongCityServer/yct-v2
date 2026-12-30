import type {
  ContentAsset,
  ContentSummary,
  ISODateTimeString,
  MapHistoryVersionDescriptor,
  OperationsStrongReminderSourceKind,
  OperationsStrongReminderTone,
  ServiceEntry,
  TileProviderDescriptor,
} from './domain';
import type { IiiaRating } from './iiia';

export type DataSourceStatus = 'ready' | 'not_configured' | 'unavailable';

export interface ApiMeta {
  generatedAt: ISODateTimeString;
  sourceStatus: DataSourceStatus;
  message?: string;
}

export interface ApiListResponse<TItem> {
  meta: ApiMeta;
  items: TItem[];
}

/** `/api/map/tile-providers` 的响应：当前瓦片源 + 服务端登记的历史版本元数据。 */
export interface MapTileProvidersResponse extends ApiListResponse<TileProviderDescriptor> {
  history?: MapHistoryVersionDescriptor[];
}

export interface ApiItemResponse<TItem> {
  meta: ApiMeta;
  item?: TItem;
}

export type OperationsFeedTag = 'metro' | 'bus' | 'tram' | 'ferry';

export interface OperationsFeedItem extends ContentSummary {
  titleSegments?: string[];
  displayDate?: string;
  expiresAt?: string;
  displayExpireDate?: string;
  showInBanner: boolean;
  bannerSortOrder?: number;
  customTags?: string[];
  /** 可选的运营内容自评 AI 参与指数；留空表示不标注。 */
  iiiaRating?: IiiaRating;
  tags: OperationsFeedTag[];
  coverColor?: string;
  coverImageUrl?: string;
  legacyImagePath?: string;
  migratedImagePath?: string;
  legacyImageSourceUrl?: string;
  legacyLink?: string;
  legacySourcePath?: string;
  relatedPoiMarkerIds?: string[];
}

export interface OperationsContentDetail extends OperationsFeedItem {
  markdown: string;
  sourceKind: 'legacy_content_data' | 'local_content_store';
}

/**
 * 已开启“提前显示入口”的定时内容在发布前暴露的安全入口。
 * 只包含定位与发布时间，绝不能携带标题、摘要、封面、正文或分类等未公开内容。
 */
export interface OperationsEarlyEntry {
  id: string;
  publishAt: ISODateTimeString;
}

export interface OperationsFeedResponse extends ApiListResponse<OperationsFeedItem> {
  /** 尚未到发布时间的提前入口；普通信息流 items 仍只包含当前已公开内容。 */
  earlyEntries: OperationsEarlyEntry[];
}

export type LegacyWordPressContentResolutionStatus = 'published' | 'not_published' | 'unavailable';

export interface LegacyWordPressContentResolutionResponse {
  postId: string;
  contentId: string;
  status: LegacyWordPressContentResolutionStatus;
}

export interface OperationsStrongReminderItem {
  id: string;
  ruleId: string;
  sourceKind: OperationsStrongReminderSourceKind;
  tone: OperationsStrongReminderTone;
  label?: string;
  title: string;
  summary?: string;
  href?: string;
  contentId?: string;
  startsAt?: ISODateTimeString;
  endsAt?: ISODateTimeString;
  displayStartDate?: string;
  displayEndDate?: string;
}

export interface OperationsServerStatusPlayer {
  name: string;
  x: number;
  z: number;
  lastSeenAt: ISODateTimeString;
}

export interface OperationsServerStatus {
  availability: 'online' | 'offline' | 'unknown';
  checkedAt: ISODateTimeString;
  latencyMs?: number;
  onlinePlayerCount?: number;
  /**
   * 在线玩家名单，仅在线时返回；外网离线返回空数组，状态未知时不返回，
   * 避免把可能过期的玩家名单当作实时数据。
   */
  onlinePlayers?: OperationsServerStatusPlayer[];
}

export interface ServiceEntryGroup {
  categoryId: ServiceEntry['categoryId'];
  title: string;
  items: ServiceEntry[];
}

export type LegacyAssetReferenceKind = 'content_cover' | 'legacy_page' | 'html_asset' | 'html_link';
export type LegacyAssetOriginKind = 'legacy_origin' | 'external';
export type LegacyAssetManifestIssueKind =
  | 'external_reference'
  | 'not_downloadable'
  | 'missing_migrated_path'
  | 'missing_local_file'
  | 'duplicate_reference'
  | 'duplicate_resource';
export type LegacyAssetManifestIssueSeverity = 'info' | 'warning' | 'error';

export interface LegacyAssetManifestEntry {
  id: string;
  kind: LegacyAssetReferenceKind;
  contentId: string;
  contentTitle: string;
  originalValue: string;
  sourceUrl: string;
  sourceOrigin: string;
  originKind: LegacyAssetOriginKind;
  migratedPath?: string;
  sourcePageUrl?: string;
  downloadable: boolean;
}

export interface LegacyAssetManifestIssue {
  id: string;
  kind: LegacyAssetManifestIssueKind;
  severity: LegacyAssetManifestIssueSeverity;
  message: string;
  entryId?: string;
  duplicateOfEntryId?: string;
  relatedEntryIds?: string[];
  contentId?: string;
  contentTitle?: string;
  sourceUrl?: string;
  migratedPath?: string;
  sourcePageUrl?: string;
  occurrenceCount?: number;
}

export interface LegacyAssetDuplicateResource {
  id: string;
  sourceUrl: string;
  migratedPath: string;
  entryIds: string[];
  contentIds: string[];
  contentTitles: string[];
  occurrenceCount: number;
}

export interface LegacyAssetManifest {
  summary: {
    contentCount: number;
    pageCount: number;
    rawReferenceCount: number;
    referenceCount: number;
    downloadableCount: number;
    sameOriginCount: number;
    externalCount: number;
    notDownloadableCount: number;
    missingMigratedPathCount: number;
    missingLocalFileCount: number;
    duplicateReferenceCount: number;
    duplicateResourceCount: number;
    issueCount: number;
    byKind: Record<LegacyAssetReferenceKind, number>;
  };
  entries: LegacyAssetManifestEntry[];
  issues: LegacyAssetManifestIssue[];
  duplicateResources: LegacyAssetDuplicateResource[];
  sourceFiles: string[];
}

export interface LegacyContentAssetReference {
  entryId: string;
  referenceKind: LegacyAssetReferenceKind;
  contentId: string;
  contentTitle: string;
  sourcePageUrl?: string;
}

export interface LegacyContentAssetInventoryItem {
  asset: ContentAsset;
  migratedPath: string;
  sha256?: string;
  references: LegacyContentAssetReference[];
  duplicateGroupId?: string;
}

export interface LegacyContentAssetDuplicateGroup {
  id: string;
  sha256: string;
  assetIds: string[];
  migratedPaths: string[];
  sourceUrls: string[];
  referenceCount: number;
}

export interface LegacyContentAssetInventory {
  summary: {
    assetCount: number;
    referenceCount: number;
    pendingReviewCount: number;
    approvedCount: number;
    rejectedCount: number;
    missingHashCount: number;
    reusedAssetCount: number;
    deduplicatedReferenceCount: number;
    duplicateGroupCount: number;
    duplicateAssetCount: number;
    totalSizeBytes: number;
  };
  items: LegacyContentAssetInventoryItem[];
  duplicateGroups: LegacyContentAssetDuplicateGroup[];
}

export interface LegacyHtmlContentMigrationItem {
  contentId: string;
  contentTitle: string;
  categoryId: string;
  sourceUrl: string;
  sourcePath: string;
  markdown: string;
  markdownLength: number;
  imageCount: number;
  linkCount: number;
  warnings: string[];
}

export interface LegacyHtmlContentMigrationPreview {
  summary: {
    pageCount: number;
    convertedCount: number;
    warningCount: number;
  };
  items: LegacyHtmlContentMigrationItem[];
}

export type LegacyContentMigrationBodyKind = 'operations_summary' | 'html_page';

export type LegacyContentMigrationItemStatus = 'ready' | 'created' | 'skipped_existing';

export interface LegacyContentMigrationItem {
  contentId: string;
  title: string;
  categoryId: string;
  bodyKind: LegacyContentMigrationBodyKind;
  markdownLength: number;
  assetCount: number;
  warnings: string[];
  status: LegacyContentMigrationItemStatus;
}

export interface LegacyContentMigrationResult {
  mode: 'preview' | 'apply';
  batchId?: string;
  summary: {
    candidateCount: number;
    htmlPageCount: number;
    summaryFallbackCount: number;
    createdCount: number;
    skippedExistingCount: number;
    warningCount: number;
  };
  items: LegacyContentMigrationItem[];
}
