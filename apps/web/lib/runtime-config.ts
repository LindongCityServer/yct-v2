import type { PushNotificationType } from '@yct/contracts';
import path from 'node:path';
import { appPath } from './app-paths';

export interface RuntimeConfig {
  siteUrl: string;
  localAdminAuthEnabled: boolean;
  localAdminUserId: string;
  localAdminUsername: string;
  /** 本地管理员 Token 登录校验生产端个人 Token 的基地址（仅 development 使用）。 */
  localAdminTokenVerifyBaseUrl: string;
  /** 本地管理员 Token 登录校验生产端 Token 的超时（毫秒）。 */
  localAdminTokenVerifyTimeoutMs: number;
  ldpassBaseUrl?: string;
  ldpassClientId?: string;
  ldpassYctProviderApiKey?: string;
  ldpassRideCodeMaximumFareValue?: string;
  ldpassRideCodeVerificationMethod: 'server_account' | 'pin';
  ldpassRideCodeExpiresInSeconds: number;
  ldpassRideCodeAuthorizationExpiresInSeconds: number;
  ldpassRideWebhookSecret?: string;
  rideCodeSessionStorePath: string;
  rideGateConfigStorePath: string;
  rideGatewayToken?: string;
  yctSessionStorePath: string;
  yctUserLinkStorePath: string;
  adminStorePath: string;
  contentStorePath: string;
  operationsReminderRuleStorePath: string;
  operationsReminderSourceStateStorePath: string;
  contentAssetStorePath: string;
  contentAssetUploadDir: string;
  serviceEntryStorePath: string;
  materialTemplateStorePath: string;
  materialDraftStorePath: string;
  materialTransitNetworkProjectStorePath: string;
  materialExportAuditStorePath: string;
  materialShareLinkStorePath: string;
  transitDataStorePath: string;
  transitModeProfileStorePath: string;
  transitTripLabelPoolStorePath: string;
  travelScheduleRevisionStorePath: string;
  travelServiceProfileStorePath: string;
  /** 年度节假日快照目录，默认 .yct-data/holidays。 */
  holidayCalendarDir: string;
  ticketingCatalogStorePath: string;
  ticketOrderStorePath: string;
  poiSubmissionStorePath: string;
  poiSubmissionImageUploadDir: string;
  entityTranslationStorePath: string;
  poiSubmissionImageReviewStorePath: string;
  poiCategoryProfileStorePath: string;
  poiCategoryIconMetadataStorePath: string;
  poiConflictDecisionStorePath: string;
  legacyMapMarkerOverrideStorePath: string;
  poiIconUploadDir: string;
  materialSymbolAssetStorePath: string;
  materialSymbolAssetDir: string;
  offlinePackageStorePath: string;
  eventOutboxStorePath: string;
  analyticsEnabled: boolean;
  analyticsDbPath: string;
  analyticsMetricsFilePath: string;
  analyticsRetentionDays: number;
  localePreferenceStorePath: string;
  mapFavoriteStorePath: string;
  mapMarkerPublicSnapshotStorePath: string;
  mapShareLinkStorePath: string;
  mapSpatialProfileStorePath: string;
  mapSignageStorePath: string;
  mapSignageImageDir: string;
  administrativeAreaStorePath: string;
  playerLocationStorePath: string;
  /** 导航实时位置窄接口的短 single-flight 缓存（毫秒）；0 表示不缓存同步结果，仍合并并发请求。 */
  liveNavigationCacheMs: number;
  /** 实时位置超过该时长开始提示“可能不是最新”（仍算 ready），由前端按 freshness.warnAfterMs 展示。 */
  liveNavigationStaleWarnMs: number;
  /** 实时位置超过该时长视为过期（stale），不再用于实时导航。 */
  liveNavigationStaleMs: number;
  notificationPreferenceStorePath: string;
  pushSubscriptionStorePath: string;
  pushDeliveryStorePath: string;
  internalTaskRunStorePath: string;
  /** QQ 机器人管理后台动态提醒接口；与机器人端 QQ_BOT_ADMIN_ACTIVITY_TOKEN 共用同一个 token。 */
  qqBotAdminActivityUrl: string;
  qqBotAdminActivityToken?: string;
  adminActivityNotificationStorePath: string;
  webPushSubject?: string;
  webPushPublicKey?: string;
  webPushPrivateKey?: string;
  pushDefaultEnabledTypes: PushNotificationType[];
  pushDeliveryMinIntervalMs: number;
  internalTaskToken?: string;
  /** 远程管理 API 的 Bearer Token；为空时远程接口关闭。 */
  adminApiToken?: string;
  /** 管理员自助生成的远程接口 Token 仓储。 */
  adminApiTokenStorePath: string;
  tripReminderStorePath: string;
  tileFreshHttpTemplate?: string;
  tileSafeHttpsStaticTemplate?: string;
  tileHistoryVersions?: string;
  unminedMapBaseUrl: string;
  /** uNmINeD 瓦片格式覆盖（jpeg/png/webp）；为空时跟随站点 `imageFormat`。 */
  unminedTileFormat?: string;
  markerBdslmBaseUrl?: string;
  markerBdslmTimeoutMs: number;
  bedrockServerAddress: string;
  bedrockStatusTimeoutMs: number;
  bedrockStatusEnabled: boolean;
  bedrockOfflineHoldMs: number;
  bedrockProviders?: string;
  bedrockProviderRetries: number;
  bedrockProviderBackoffMs: number;
  bedrockProviderFailureThreshold: number;
  bedrockProviderCooldownMs: number;
  bedrockOfflineConfirmMs: number;
  legacyDataSource: 'auto' | 'local' | 'remote';
  legacyDataDir?: string;
  legacyDataRemoteBaseUrl: string;
  legacyDataFetchTimeoutMs: number;
  legacyPublicBaseUrl: string;
  flightDataUrl: string;
  legacyAssetPublicPrefix: string;
  legacyAssetDownloadReportPath: string;
  poiIconCandidates: Array<{
    categoryHint: string;
    fileName: string;
  }>;
}

function emptyToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function resolveRuntimePath(value: string | undefined, fallback: string): string;
function resolveRuntimePath(value: string | undefined): string | undefined;
function resolveRuntimePath(value: string | undefined, fallback?: string): string | undefined {
  const configuredPath = emptyToUndefined(value) ?? fallback;
  const runtimeRoot = emptyToUndefined(process.env.YCT_RUNTIME_ROOT);
  if (!configuredPath || !runtimeRoot || path.isAbsolute(configuredPath)) {
    return configuredPath;
  }
  return path.resolve(runtimeRoot, configuredPath);
}

export function readRuntimeConfig(): RuntimeConfig {
  return {
    siteUrl: emptyToUndefined(process.env.YCT_PUBLIC_SITE_URL) ?? 'http://localhost:3000',
    localAdminAuthEnabled:
      process.env.NODE_ENV === 'development' &&
      parseBoolean(process.env.YCT_LOCAL_ADMIN_AUTH_ENABLED, true),
    localAdminUserId: emptyToUndefined(process.env.YCT_LOCAL_ADMIN_USER_ID) ?? 'local-admin',
    localAdminUsername: emptyToUndefined(process.env.YCT_LOCAL_ADMIN_USERNAME) ?? '本地管理员',
    localAdminTokenVerifyBaseUrl:
      emptyToUndefined(process.env.YCT_LOCAL_ADMIN_TOKEN_VERIFY_BASE_URL) ??
      'https://yct.shangxiaoguan.top',
    localAdminTokenVerifyTimeoutMs: parseIntegerInRange(
      process.env.YCT_LOCAL_ADMIN_TOKEN_VERIFY_TIMEOUT_MS,
      8000,
      1000,
      30000,
    ),
    ldpassBaseUrl: emptyToUndefined(process.env.LDPASS_BASE_URL),
    ldpassClientId: emptyToUndefined(process.env.LDPASS_CLIENT_ID),
    ldpassYctProviderApiKey: emptyToUndefined(process.env.LDPASS_YCT_PROVIDER_API_KEY),
    ldpassRideCodeMaximumFareValue: parseOptionalPositiveDecimal(
      process.env.LDPASS_RIDE_CODE_MAXIMUM_FARE ?? process.env.LDPASS_RIDE_CODE_REQUESTED_VALUE,
    ),
    ldpassRideCodeVerificationMethod: parseRideCodeVerificationMethod(
      process.env.LDPASS_RIDE_CODE_VERIFICATION_METHOD,
    ),
    ldpassRideCodeExpiresInSeconds: parseIntegerInRange(
      process.env.LDPASS_RIDE_CODE_EXPIRES_IN_SECONDS,
      120,
      60,
      86_400,
    ),
    ldpassRideCodeAuthorizationExpiresInSeconds: parseIntegerInRange(
      process.env.LDPASS_RIDE_CODE_AUTHORIZATION_EXPIRES_IN_SECONDS,
      4 * 60 * 60,
      300,
      14_400,
    ),
    ldpassRideWebhookSecret: emptyToUndefined(process.env.LDPASS_RIDE_WEBHOOK_SECRET),
    rideCodeSessionStorePath: resolveRuntimePath(
      process.env.YCT_RIDE_CODE_SESSION_STORE_PATH,
      '.yct-data/ride-code-sessions.json',
    ),
    rideGateConfigStorePath: resolveRuntimePath(
      process.env.YCT_RIDE_GATE_CONFIG_STORE_PATH,
      '.yct-data/ride-gate-config.json',
    ),
    rideGatewayToken: emptyToUndefined(process.env.YCT_RIDE_GATEWAY_TOKEN),
    yctSessionStorePath: resolveRuntimePath(
      process.env.YCT_SESSION_STORE_PATH,
      '.yct-data/yct-account-sessions.json',
    ),
    yctUserLinkStorePath: resolveRuntimePath(
      process.env.YCT_USER_LINK_STORE_PATH,
      '.yct-data/yct-user-links.json',
    ),
    adminStorePath: resolveRuntimePath(
      process.env.YCT_ADMIN_STORE_PATH,
      '.yct-data/admin-memberships.json',
    ),
    adminApiTokenStorePath: resolveRuntimePath(
      process.env.YCT_ADMIN_API_TOKEN_STORE_PATH,
      '.yct-data/admin-api-tokens.json',
    ),
    contentStorePath: resolveRuntimePath(
      process.env.YCT_CONTENT_STORE_PATH,
      '.yct-data/content-store.json',
    ),
    operationsReminderRuleStorePath: resolveRuntimePath(
      process.env.YCT_OPERATIONS_REMINDER_RULE_STORE_PATH,
      '.yct-data/operations-reminder-rule-store.json',
    ),
    operationsReminderSourceStateStorePath: resolveRuntimePath(
      process.env.YCT_OPERATIONS_REMINDER_SOURCE_STATE_STORE_PATH,
      '.yct-data/operations-reminder-source-state.json',
    ),
    contentAssetStorePath: resolveRuntimePath(
      process.env.YCT_CONTENT_ASSET_STORE_PATH,
      '.yct-data/content-asset-store.json',
    ),
    contentAssetUploadDir: resolveRuntimePath(
      process.env.YCT_CONTENT_ASSET_UPLOAD_DIR,
      'apps/web/public/content-assets',
    ),
    serviceEntryStorePath: resolveRuntimePath(
      process.env.YCT_SERVICE_ENTRY_STORE_PATH,
      '.yct-data/service-entry-store.json',
    ),
    materialTemplateStorePath: resolveRuntimePath(
      process.env.YCT_MATERIAL_TEMPLATE_STORE_PATH,
      '.yct-data/material-template-store.json',
    ),
    materialDraftStorePath: resolveRuntimePath(
      process.env.YCT_MATERIAL_DRAFT_STORE_PATH,
      '.yct-data/material-draft-store.json',
    ),
    materialTransitNetworkProjectStorePath: resolveRuntimePath(
      process.env.YCT_MATERIAL_TRANSIT_NETWORK_PROJECT_STORE_PATH,
      '.yct-data/material-transit-network-project-store.json',
    ),
    materialExportAuditStorePath: resolveRuntimePath(
      process.env.YCT_MATERIAL_EXPORT_AUDIT_STORE_PATH,
      '.yct-data/material-export-audit-store.json',
    ),
    materialShareLinkStorePath: resolveRuntimePath(
      process.env.YCT_MATERIAL_SHARE_LINK_STORE_PATH,
      '.yct-data/material-share-links.json',
    ),
    transitDataStorePath: resolveRuntimePath(
      process.env.YCT_TRANSIT_DATA_STORE_PATH,
      '.yct-data/transit-data-store.json',
    ),
    transitModeProfileStorePath: resolveRuntimePath(
      process.env.YCT_TRANSIT_MODE_PROFILE_STORE_PATH,
      '.yct-data/transit-mode-profile-store.json',
    ),
    transitTripLabelPoolStorePath: resolveRuntimePath(
      process.env.YCT_TRANSIT_TRIP_LABEL_POOL_STORE_PATH,
      '.yct-data/transit-trip-label-pool-store.json',
    ),
    travelScheduleRevisionStorePath: resolveRuntimePath(
      process.env.YCT_TRAVEL_SCHEDULE_REVISION_STORE_PATH,
      '.yct-data/travel-schedule-revision-store.json',
    ),
    travelServiceProfileStorePath: resolveRuntimePath(
      process.env.YCT_TRAVEL_SERVICE_PROFILE_STORE_PATH,
      '.yct-data/travel-service-profile-store.json',
    ),
    holidayCalendarDir: resolveRuntimePath(
      process.env.YCT_HOLIDAY_CALENDAR_DIR,
      '.yct-data/holidays',
    ),
    ticketingCatalogStorePath: resolveRuntimePath(
      process.env.YCT_TICKETING_CATALOG_STORE_PATH,
      '.yct-data/ticketing-catalog-store.json',
    ),
    ticketOrderStorePath: resolveRuntimePath(
      process.env.YCT_TICKET_ORDER_STORE_PATH,
      '.yct-data/ticket-order-store.json',
    ),
    poiSubmissionStorePath: resolveRuntimePath(
      process.env.YCT_POI_SUBMISSION_STORE_PATH,
      '.yct-data/poi-submission-store.json',
    ),
    poiSubmissionImageUploadDir: resolveRuntimePath(
      process.env.YCT_POI_SUBMISSION_IMAGE_UPLOAD_DIR,
      '.yct-data/poi-submission-images',
    ),
    entityTranslationStorePath: resolveRuntimePath(
      process.env.YCT_ENTITY_TRANSLATION_STORE_PATH,
      '.yct-data/entity-translation-store.json',
    ),
    poiSubmissionImageReviewStorePath: resolveRuntimePath(
      process.env.YCT_POI_SUBMISSION_IMAGE_REVIEW_STORE_PATH,
      '.yct-data/poi-submission-image-review-store.json',
    ),
    poiCategoryProfileStorePath: resolveRuntimePath(
      process.env.YCT_POI_CATEGORY_PROFILE_STORE_PATH,
      '.yct-data/poi-category-profile-store.json',
    ),
    poiCategoryIconMetadataStorePath: resolveRuntimePath(
      process.env.YCT_POI_CATEGORY_ICON_METADATA_STORE_PATH,
      '.yct-data/poi-category-icon-metadata-store.json',
    ),
    poiConflictDecisionStorePath: resolveRuntimePath(
      process.env.YCT_POI_CONFLICT_DECISION_STORE_PATH,
      '.yct-data/poi-conflict-decision-store.json',
    ),
    legacyMapMarkerOverrideStorePath: resolveRuntimePath(
      process.env.YCT_LEGACY_MAP_MARKER_OVERRIDE_STORE_PATH,
      '.yct-data/legacy-map-marker-overrides.json',
    ),
    poiIconUploadDir: resolveRuntimePath(
      process.env.YCT_POI_ICON_UPLOAD_DIR,
      'runtime-assets/poi-icons',
    ),
    materialSymbolAssetStorePath: resolveRuntimePath(
      process.env.YCT_MATERIAL_SYMBOL_ASSET_STORE_PATH,
      '.yct-data/material-symbol-asset-store.json',
    ),
    materialSymbolAssetDir: resolveRuntimePath(
      process.env.YCT_MATERIAL_SYMBOL_ASSET_DIR,
      'runtime-assets/material-symbols',
    ),
    offlinePackageStorePath: resolveRuntimePath(
      process.env.YCT_OFFLINE_PACKAGE_STORE_PATH,
      '.yct-data/offline-package-store.json',
    ),
    eventOutboxStorePath: resolveRuntimePath(
      process.env.YCT_EVENT_OUTBOX_STORE_PATH,
      '.yct-data/event-outbox-store.json',
    ),
    analyticsEnabled: parseBoolean(process.env.YCT_ANALYTICS_ENABLED, true),
    analyticsDbPath: resolveRuntimePath(
      process.env.YCT_ANALYTICS_DB_PATH,
      '.yct-data/analytics/analytics.db',
    ),
    analyticsMetricsFilePath: resolveRuntimePath(
      process.env.YCT_ANALYTICS_METRICS_PATH,
      '.yct-data/analytics/metrics-daily.json',
    ),
    analyticsRetentionDays: parsePositiveInteger(process.env.YCT_ANALYTICS_RETENTION_DAYS, 90),
    localePreferenceStorePath: resolveRuntimePath(
      process.env.YCT_LOCALE_PREFERENCE_STORE_PATH,
      '.yct-data/locale-preference-store.json',
    ),
    mapFavoriteStorePath: resolveRuntimePath(
      process.env.YCT_MAP_FAVORITE_STORE_PATH,
      '.yct-data/map-favorite-store.json',
    ),
    mapMarkerPublicSnapshotStorePath: resolveRuntimePath(
      process.env.YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH,
      '.yct-data/map-marker-public-snapshot.json',
    ),
    mapShareLinkStorePath: resolveRuntimePath(
      process.env.YCT_MAP_SHARE_LINK_STORE_PATH,
      '.yct-data/map-share-links.json',
    ),
    mapSpatialProfileStorePath: resolveRuntimePath(
      process.env.YCT_MAP_SPATIAL_PROFILE_STORE_PATH,
      '.yct-data/map-spatial-profile-store.json',
    ),
    mapSignageStorePath: resolveRuntimePath(
      process.env.YCT_MAP_SIGNAGE_STORE_PATH,
      '.yct-data/map-signage-store.json',
    ),
    mapSignageImageDir: resolveRuntimePath(
      process.env.YCT_MAP_SIGNAGE_IMAGE_DIR,
      '.yct-data/map-signage-images',
    ),
    administrativeAreaStorePath: resolveRuntimePath(
      process.env.YCT_ADMINISTRATIVE_AREA_STORE_PATH,
      '.yct-data/administrative-area-store.json',
    ),
    playerLocationStorePath: resolveRuntimePath(
      process.env.YCT_PLAYER_LOCATION_STORE_PATH,
      '.yct-data/player-location-store.json',
    ),
    // 短缓存只给导航本人位置接口；地图/采集器仍使用 player-location-workflow 的 8s 缓存。
    // 0 表示不缓存同步结果（仍做 single-flight）；上限 10s，避免把实时位置缓存过久。
    liveNavigationCacheMs: parseIntegerInRange(process.env.YCT_NAV_LIVE_CACHE_MS, 2_500, 0, 10_000),
    // 建议 warn < stale；若配反则不会出现“警告但仍可用”的区间（ready 直到 stale 直接过期）。
    liveNavigationStaleWarnMs: parseIntegerInRange(
      process.env.YCT_NAV_LIVE_STALE_WARN_MS,
      20_000,
      1_000,
      300_000,
    ),
    liveNavigationStaleMs: parseIntegerInRange(
      process.env.YCT_NAV_LIVE_STALE_MS,
      30_000,
      1_000,
      600_000,
    ),
    notificationPreferenceStorePath: resolveRuntimePath(
      process.env.YCT_NOTIFICATION_PREFERENCE_STORE_PATH,
      '.yct-data/notification-preference-store.json',
    ),
    pushSubscriptionStorePath: resolveRuntimePath(
      process.env.YCT_PUSH_SUBSCRIPTION_STORE_PATH,
      '.yct-data/push-subscription-store.json',
    ),
    pushDeliveryStorePath: resolveRuntimePath(
      process.env.YCT_PUSH_DELIVERY_STORE_PATH,
      '.yct-data/push-delivery-store.json',
    ),
    internalTaskRunStorePath: resolveRuntimePath(
      process.env.YCT_INTERNAL_TASK_RUN_STORE_PATH,
      '.yct-data/internal-task-run-store.json',
    ),
    webPushSubject: emptyToUndefined(process.env.YCT_WEB_PUSH_SUBJECT),
    webPushPublicKey:
      emptyToUndefined(process.env.YCT_WEB_PUSH_PUBLIC_KEY) ??
      emptyToUndefined(process.env.NEXT_PUBLIC_YCT_WEB_PUSH_PUBLIC_KEY),
    webPushPrivateKey: emptyToUndefined(process.env.YCT_WEB_PUSH_PRIVATE_KEY),
    pushDefaultEnabledTypes: parsePushNotificationTypes(
      emptyToUndefined(process.env.YCT_PUSH_DEFAULT_ENABLED_TYPES) ??
        emptyToUndefined(process.env.NEXT_PUBLIC_YCT_PUSH_DEFAULT_ENABLED_TYPES),
    ),
    pushDeliveryMinIntervalMs: parseNonNegativeInteger(
      process.env.YCT_PUSH_DELIVERY_MIN_INTERVAL_MS,
      5 * 60 * 1000,
    ),
    internalTaskToken: emptyToUndefined(process.env.YCT_INTERNAL_TASK_TOKEN),
    qqBotAdminActivityUrl:
      emptyToUndefined(process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_URL) ??
      'http://127.0.0.1:8765/admin-activity',
    qqBotAdminActivityToken: emptyToUndefined(process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN),
    adminActivityNotificationStorePath: resolveRuntimePath(
      process.env.YCT_ADMIN_ACTIVITY_NOTIFICATION_STORE_PATH,
      '.yct-data/admin-activity-notifications.json',
    ),
    adminApiToken: emptyToUndefined(process.env.YCT_ADMIN_API_TOKEN),
    tripReminderStorePath: resolveRuntimePath(
      process.env.YCT_TRIP_REMINDER_STORE_PATH,
      '.yct-data/trip-reminder-store.json',
    ),
    tileFreshHttpTemplate:
      emptyToUndefined(process.env.YCT_TILE_FRESH_HTTP_TEMPLATE) ??
      'http://ld.cmsy.xyz:19136/tiles/zoom.{z}/{xd}/{yd}/tile.{x}.{y}.webp',
    tileSafeHttpsStaticTemplate: emptyToUndefined(process.env.YCT_TILE_SAFE_HTTPS_STATIC_TEMPLATE),
    tileHistoryVersions: emptyToUndefined(process.env.YCT_TILE_HISTORY_VERSIONS),
    unminedMapBaseUrl:
      emptyToUndefined(process.env.YCT_UNMINED_MAP_BASE_URL) ?? 'https://map.shangxiaoguan.top/',
    unminedTileFormat: emptyToUndefined(process.env.YCT_UNMINED_TILE_FORMAT),
    markerBdslmBaseUrl:
      emptyToUndefined(process.env.YCT_MARKER_BDSLM_BASE_URL) ?? 'http://ld.cmsy.xyz:19136',
    markerBdslmTimeoutMs: Number(process.env.YCT_MARKER_BDSLM_TIMEOUT_MS ?? 6000),
    bedrockServerAddress:
      emptyToUndefined(process.env.YCT_BEDROCK_SERVER_ADDRESS) ?? 'ld.cmsy.xyz:19132',
    bedrockStatusTimeoutMs: parseIntegerInRange(
      process.env.YCT_BEDROCK_STATUS_TIMEOUT_MS,
      2000,
      100,
      10_000,
    ),
    bedrockStatusEnabled: process.env.YCT_BEDROCK_STATUS_ENABLED?.trim().toLowerCase() !== 'false',
    bedrockOfflineHoldMs: parseIntegerInRange(
      process.env.YCT_BEDROCK_OFFLINE_HOLD_MS,
      300_000,
      0,
      300_000,
    ),
    bedrockProviders: emptyToUndefined(process.env.YCT_BEDROCK_PROVIDERS),
    bedrockProviderRetries: parseIntegerInRange(process.env.YCT_BEDROCK_PROVIDER_RETRIES, 0, 0, 5),
    bedrockProviderBackoffMs: parseIntegerInRange(
      process.env.YCT_BEDROCK_PROVIDER_BACKOFF_MS,
      250,
      0,
      5_000,
    ),
    bedrockProviderFailureThreshold: parseIntegerInRange(
      process.env.YCT_BEDROCK_PROVIDER_FAILURE_THRESHOLD,
      3,
      1,
      20,
    ),
    bedrockProviderCooldownMs: parseIntegerInRange(
      process.env.YCT_BEDROCK_PROVIDER_COOLDOWN_MS,
      60_000,
      0,
      3_600_000,
    ),
    // 默认 5 分钟确认窗：单次第三方离线结果不足以把地图仍在线的玩家判为离线。
    // 允许设为 0 恢复“明确离线立即生效”，由 providers 侧打印误判风险告警。
    bedrockOfflineConfirmMs: parseIntegerInRange(
      process.env.YCT_BEDROCK_OFFLINE_CONFIRM_MS,
      300_000,
      0,
      3_600_000,
    ),
    legacyDataSource: parseLegacyDataSource(process.env.YCT_LEGACY_DATA_SOURCE),
    legacyDataDir: resolveRuntimePath(process.env.YCT_LEGACY_DATA_DIR),
    legacyDataRemoteBaseUrl:
      emptyToUndefined(process.env.YCT_LEGACY_DATA_REMOTE_BASE_URL) ??
      'https://yct.shangxiaoguan.top/data',
    legacyDataFetchTimeoutMs: parsePositiveInteger(
      process.env.YCT_LEGACY_DATA_FETCH_TIMEOUT_MS,
      8000,
    ),
    legacyPublicBaseUrl:
      emptyToUndefined(process.env.YCT_LEGACY_PUBLIC_BASE_URL) ?? 'https://yct.shangxiaoguan.top',
    flightDataUrl:
      emptyToUndefined(process.env.YCT_FLIGHT_DATA_URL) ??
      'https://haojin.guanmu233.cn/data/flight_data.txt',
    legacyAssetPublicPrefix:
      emptyToUndefined(process.env.YCT_LEGACY_ASSET_PUBLIC_PREFIX) ?? appPath('/legacy-assets'),
    legacyAssetDownloadReportPath: resolveRuntimePath(
      process.env.YCT_LEGACY_ASSET_DOWNLOAD_REPORT_PATH,
      '.yct-data/legacy-assets-download-report.json',
    ),
    poiIconCandidates: parsePoiIconCandidates(process.env.YCT_POI_ICON_CANDIDATES),
  };
}

function parseLegacyDataSource(value: string | undefined): RuntimeConfig['legacyDataSource'] {
  const trimmed = value?.trim();
  return trimmed === 'local' || trimmed === 'remote' || trimmed === 'auto' ? trimmed : 'auto';
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return fallback;
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function parseNonNegativeInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

function parseIntegerInRange(
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
}

function parseOptionalPositiveDecimal(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && /^\d+(?:\.\d{1,6})?$/.test(trimmed) && Number(trimmed) > 0
    ? trimmed
    : undefined;
}

function parseRideCodeVerificationMethod(
  value: string | undefined,
): RuntimeConfig['ldpassRideCodeVerificationMethod'] {
  return value?.trim() === 'server_account' ? 'server_account' : 'pin';
}

function parsePushNotificationTypes(value: string | undefined): PushNotificationType[] {
  const allTypes: PushNotificationType[] = ['trip', 'operations', 'ticket', 'check_in'];
  const trimmed = emptyToUndefined(value);
  if (!trimmed) {
    return allTypes;
  }

  const validTypes = new Set<PushNotificationType>(allTypes);
  const parsed = Array.from(
    new Set(
      trimmed
        .split(',')
        .map((item) => item.trim())
        .filter((item): item is PushNotificationType =>
          validTypes.has(item as PushNotificationType),
        ),
    ),
  );

  return parsed.length > 0 ? parsed : allTypes;
}

function parsePoiIconCandidates(value: string | undefined): RuntimeConfig['poiIconCandidates'] {
  const trimmed = emptyToUndefined(value);
  if (!trimmed) {
    return [];
  }

  return trimmed
    .split(';')
    .map((group) => group.trim())
    .filter(Boolean)
    .flatMap((group) => {
      const [categoryHint, fileNamesText] = group.split(':', 2);
      const category = categoryHint?.trim();
      if (!category || !fileNamesText) {
        return [];
      }

      return fileNamesText
        .split(',')
        .map((fileName) => fileName.trim())
        .filter(Boolean)
        .map((fileName) => ({
          categoryHint: category,
          fileName,
        }));
    });
}
