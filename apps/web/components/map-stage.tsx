'use client';

import { TransitOperatorName } from './transit-operator-name';

import type {
  ApiListResponse,
  ApiMeta,
  AdministrativeArea,
  CompactMapRouteShareState,
  LocaleCode,
  MapGeometry,
  MapHistoryVersionDescriptor,
  MapMarkerSnapshot,
  MapNetworkDirection,
  MapShapeRole,
  MapSpatialProfile,
  MapTileCoverage,
  MapTileProvidersResponse,
  MapTravelMode,
  LocalizedLabelMap,
  OperationsFeedItem,
  PoiCategory,
  PoiFacilitySnapshot,
  TileProviderDescriptor,
  TransitFareQuote,
  TransitLineRouteMode,
  TransitLineRouteNodeSnapshot,
  TransitLineSegmentPathSnapshot,
  TransitLineStopLocationRef,
  TransitStationDetailSnapshot,
  TransitStationTransferSnapshot,
} from '@yct/contracts';
import { ADMINISTRATIVE_AREA_DEFAULT_MAX_ZOOM } from '@yct/contracts';
import { quoteTaxiFare, quoteTransitRouteFare } from '@yct/domain';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import type { CSSProperties, FormEvent, PointerEvent as ReactPointerEvent } from 'react';
import { startTransition, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getFontEmbedCSS, toBlob } from 'html-to-image';
import LZString from 'lz-string';
import QRCode from 'qrcode';
import { appPath } from '../lib/app-paths';
import { isLdBuildBot } from '../lib/player-identity';
import { SmartQaGlyph } from './smart-qa-icon';
import { MOBILE_NAV_MEDIA_QUERY, SINGLE_COLUMN_MEDIA_QUERY } from '../lib/breakpoints';
import { buildMapShareDescription, buildShareImagePreviewSrc } from '../lib/map-share-card';
import {
  buildMapHistoryShareUrl,
  buildMapHistoryTileCacheKey,
  buildMapHistoryTileProxyTemplate,
  clampViewToHistoryVersion,
  clearMapHistoryParams,
  isHistoryTileInCoverage,
  pickAdjacentHistoryVersion,
  readMapHistoryParams,
  setMapHistoryParams,
  sortActiveHistoryVersions,
  type MapHistoryNotice,
} from '../lib/map-history';
import { buildProgressiveImageOptimizerSrc } from '../lib/progressive-image-source';
import { buildExploreCandidates, pickExploreCandidate } from '../lib/random-explore';
import {
  publishAdminDataChanged,
  subscribeAdminDataChanged,
} from '../lib/client-admin-data-events';
import { publishAssistantPageContext } from '../lib/client-assistant-page-context';
import { publishLoginRequiredForResponse } from '../lib/client-auth-events';
import { publishGlobalSearchRequested } from '../lib/client-global-search-events';
import { publishToastRequested } from '../lib/client-toast-events';
import { readMapFavoriteMarkerIds, writeMapFavoriteMarkerIds } from '../lib/client-map-favorites';
import {
  publishMapNearbySearchScopeChanged,
  publishMapRoutePanelVisibilityChanged,
  publishMapShortcutContextChanged,
  publishMapSidebarOverlayChanged,
  publishMapTileProviderSelected,
  subscribeMapNearbySearchScopeChanged,
  subscribeMapNavigationLayoutChanged,
  subscribeMapRouteShortcutRequested,
  subscribeMapTileProviderSelected,
  subscribeMapViewShortcutRequested,
  subscribeMapZoomRequested,
  type MapNearbySearchScope,
} from '../lib/client-map-ui-events';
import {
  readSelectedMapTileProviderId,
  writeSelectedMapTileProviderId,
} from '../lib/client-map-settings';
import { useI18n, type CommonMessageKey } from '../lib/client-i18n';
import { formatFareTextWithoutCurrencyUnit } from '../lib/fare-display';
import {
  findCoordinateChainProjection,
  getCoordinateChainDistance,
  getCoordinateDistance,
  squaredDistance,
  type CoordinateChainProjection,
  type MapCoordinate,
} from '../lib/map-spatial';
import { validateMeasureArea, type MapMeasureMode } from '../lib/map-measure';
import { resolveMapOverlayTopBoundary } from '../lib/map-overlay-bounds';
import { formatTransitLineShortLabel } from '../lib/transit-line-label';
import {
  BUILDING_AREA_FILL_COLOR,
  BUILDING_AREA_FILL_OPACITY,
  buildCourtyardAreaIndex,
} from '../lib/map-area-poi-kind';
import {
  buildExtrusionWalls,
  EXTRUSION_WALL_OPACITY,
  getDefaultBuildingHeightBlocks,
  getExtrusionPalette,
  getExtrusionRoofOpacity,
  getRingFootprintMetrics,
  projectExtrusionTop,
  resolveExtrusionHeightPx,
} from '../lib/map-extrusion';
import {
  resolvePoiBuildingColor,
  createPoiSemanticColorOverrides,
  resolvePoiLinearStrokeColor,
  resolvePoiSemanticColor,
} from '../lib/map-poi-semantic-colors';
import { getFocusedPoiAccessPaths } from '../lib/poi-access-path';
import {
  getPoiLineShapeClosedCoordinates,
  getPoiLineShapes,
  isPoiLineGeometry,
} from '../lib/map-poi-geometry-shapes';
import {
  getRepresentativePointMarkers,
  expandPointFamilyMarkers,
  getPointMarkerSourceId,
  isPointFamilyMarker,
} from '../lib/map-point-markers';
import { MapMeasureLayer } from './map-measure-layer';
import { MapMeasurePanel } from './map-measure-panel';
import type { MetroFacilityIconAssetName } from '../lib/metro-wayfinding';
import {
  collectMapRoadConnectionProjections,
  getMapRoadMarkerKind as getRoadMarkerKind,
  orderMapRoadCoordinates as orderRoadTracePoints,
  shouldUseVerticalMapRoadLabel,
} from '../lib/map-road-geometry';
import {
  getMarkerPriorityForBrowseMode,
  resolvePoiIconFileName,
  isNumberedEntranceMarker,
  isTransparentRoadIcon,
  resolveMarkerDynamicSymbol,
  shouldShowMarkerLabelForBrowseMode,
  type MapBrowseMode,
} from '../lib/map-marker-presentation';
import {
  isTransitLineDirectionIncluded,
  type TransitLineTravelDirection,
} from '../lib/transit-line-direction';
import {
  buildTransitRealtimeSnapshot,
  buildTransitSchedules,
  buildTransitStationBoard,
  formatTransitClockMinutes,
  getBeijingClockMinutes,
  type TransitRealtimeSnapshot,
  type TransitRealtimeVehicle,
  type TransitStationBoardEntry,
} from '../lib/transit-realtime';
import { resolveDirectionalDepartureTimes } from '../lib/transit-departure-editor';
import { createTripReminder } from '../lib/client-trip-reminders';
import { requestConfirmation } from '../lib/client-dialog-events';
import { resolveLegacySegmentMinutes } from '../lib/transit-segment-minutes';
import { getTransitStopLocationMarkerIdsForDirection } from '../lib/transit-stop-location';
import {
  buildMapMarkerSearchText,
  filterMapMarkers,
  getMapMarkerSearchMatchPriority,
} from '../lib/map-marker-search';
import { getTransitStationNameMatchKeys as getStationNameMatchKeys } from '../lib/transit-station-detail-match';
import { isTransitPoiMarkerCompatibleWithStation } from '../lib/transit-station-mode';
import {
  buildMapPlaceRelationIndex,
  dedupeEquivalentMapPlaceMarkers,
  getEquivalentMapPlaceMarkerIds,
  resolveCanonicalMapPlaceMarker,
  type MapPlaceRelationIndex,
} from '../lib/map-place-relations';
import { PoiFacilityEditor } from './poi-facility-editor';
import { AdminEditLink } from './admin-edit-link';
import { BrandSymbol, BrandWordmark } from './brand-logo';
import { MaterialSymbol } from './material-symbol';
import { MapLayerToggle } from './map-layer-toggle';
import { ProgressiveImage } from './progressive-image';
import { DualRangeInput } from './range-input';
import { SegmentedControl } from './segmented-control';
import { useMobileActionRail, type MobileActionRailItem } from './mobile-action-rail';
import { RouteModeToggleList } from './route-mode-toggle-list';
import {
  buildMarkerRoadAccessIndex,
  buildSecondaryPoiIndex,
  buildSecondaryPoiParentIndex,
  buildRoadRouteGraph,
  buildRoutePlanCalculationKey,
  buildRoutePlanOptions,
  buildTransitSegmentRoute,
  buildTransitStationMarkerIndex,
  clampNumber,
  clockToServiceDayMinutes,
  dedupeConsecutiveCoordinates,
  dedupeValues,
  estimateRouteMinutes,
  estimateVehicleRouteMinutes,
  findRoadAccessCandidates,
  findTransitStationMarker,
  formatRoutePlanDistance,
  formatRoutePlanFare,
  formatRoutePlanMinutes,
  getConfiguredTransitSegment,
  getRouteOptionBadges,
  getRouteOptionLimit,
  getRouteStepMarkerText,
  getRouteTransportModeLabel,
  getTransitSpeedFactor,
  getTurnInstructionText,
  isPlayerLocationMarkerId,
  isRouteAccessSecondaryPoi,
  matchesTransitMarkerMode,
  normalizeServiceDayMinutes,
  selectRoutePlanOptions,
  shouldUseRoadGraphForTransitMode,
  updateRoutePlanDraftPlayerEndpoints,
} from '../lib/map-route-plan';
import {
  routeTransportModeOptions,
  type CenterableMarker,
  type EnabledRouteTransportModes,
  type EndpointGroupMarker,
  type LinearMarkerGeometry,
  type LocalizedMapMarker,
  type PointMarker,
  type RegionGeometry,
  type RoadAccessCandidate,
  type RoadRouteGraph,
  type RouteEndpointKind,
  type RoutePlanDraft,
  type RoutePlanOption,
  type RoutePlanRoadLabel,
  type RoutePlanSortMode,
  type RoutePlanStep,
  type RoutePlanStepDetail,
  type RoutePlanTimeContext,
  type RoutePlanTimeMode,
  type RoutePlanTraceSegment,
  type RouteTransportMode,
  type RouteTransportModeOption,
  type RouteTraversalBarrier,
  type SecondaryPoiLink,
  type SecondaryPoiParentLink,
  type TransitLineStopForMap,
  type TransitModeProfileForMap,
  type TransitOverviewLine,
  type TransitRouteStop,
  type TransitSegmentRouteResolution,
} from '../lib/map-route-plan';
import { getNavigationModeForRouteOption } from '../lib/map-navigation/eligibility';
import { buildMapNavigationPath } from '../lib/map-navigation/route-intent';
import { Modal } from './ui/modal';
import type {
  Map3DFocusedTransitLineInfo,
  Map3DViewController,
  Map3DRoutePlanOverlay,
} from './map-3d-scene';
import type { PublicMapSignageSnapshot } from '@yct/contracts';
import { Button, ButtonLink, IconButton } from './ui/button';
import { EmptyState } from './ui/status';
import { SearchField } from './ui/field';
import { MapHudChip, MapPresenceChip, RouteOptionBadge, TransferLineChip } from './ui/chip';

interface MarkerResponse {
  meta: ApiMeta;
  snapshot: MapMarkerSnapshot;
  iconBaseUrl?: string;
}

interface MapSignageResponse {
  meta?: ApiMeta;
  snapshot?: PublicMapSignageSnapshot;
}

interface PlayerLocationResponse {
  meta: ApiMeta;
  snapshot: MapMarkerSnapshot;
  currentAccount?: {
    serverAccountName: string;
    hasRecordedLocation: boolean;
  };
}

interface MapView {
  centerX: number;
  centerZ: number;
  zoom: number;
}

interface ViewportSize {
  width: number;
  height: number;
}

interface MapVisibleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  centerX: number;
  centerZ: number;
}

interface ActivePointer {
  x: number;
  y: number;
}

interface GesturePoint extends ActivePointer {
  id: number;
}

interface PinchState {
  pointerIds: [number, number];
  startDistance: number;
  startZoom: number;
  anchorWorld: {
    x: number;
    z: number;
  };
}

interface TapState {
  pointerId: number;
  startX: number;
  startY: number;
  markerId?: string;
}

interface VisibleTile {
  id: string;
  url: string;
  left: number;
  top: number;
  displaySize: number;
}

interface TileLayer {
  zoom: number;
  tiles: VisibleTile[];
}

interface UnminedMapPropertiesSnapshot {
  minZoom: number;
  maxZoom: number;
  defaultZoom: number;
  imageFormat: string;
  minRegionX: number;
  minRegionZ: number;
  maxRegionX: number;
  maxRegionZ: number;
  centerX: number;
  centerZ: number;
}

interface UnminedRegionGroupSnapshot {
  x: number;
  z: number;
  m: number[];
}

interface UnminedRegionResponse {
  meta: ApiMeta;
  properties: UnminedMapPropertiesSnapshot | null;
  regions: UnminedRegionGroupSnapshot[];
}

interface UnminedRegionIndex {
  properties: UnminedMapPropertiesSnapshot;
  groups: Map<string, UnminedRegionGroupSnapshot>;
}

interface ProjectedMarker {
  id: string;
  /** 原始 POI id；多个点展开时用于共享选中/悬停/点击语义。 */
  sourceMarkerId: string;
  label: string;
  categoryId?: string;
  iconFileName?: string;
  x: number;
  z: number;
  left: number;
  top: number;
  iconUrl?: string;
  dynamicSymbol?: NonNullable<MapMarkerSnapshot['markers'][number]['spatial']>['dynamicSymbol'];
  symbolIcon?: string;
  showLabel: boolean;
  /** POI 显式选择「不使用图标」时为 true：不绘制图标与符号，名称标签居中。 */
  hideIcon: boolean;
  priority: number;
  roadKind?: RoadMarkerKind;
  playerPresence?: 'online' | 'offline';
  playerRotationRadians?: number;
  isPlayer?: boolean;
  isLdBuild?: boolean;
  isCurrentAccount?: boolean;
  transitOperationStatus?: 'operating' | 'planned' | 'closed';
}

interface ProjectedLinearPoi {
  id: string;
  label: string;
  left: number;
  top: number;
  endpointCount: number;
  accentColor?: string;
  iconUrl?: string;
  dynamicSymbol?: NonNullable<MapMarkerSnapshot['markers'][number]['spatial']>['dynamicSymbol'];
  roadKind?: RoadMarkerKind;
  showCenter: boolean;
  showTextLabel: boolean;
  isVerticalLabel: boolean;
  /** POI 显式选择「不使用图标」时为 true：名称标签居中。 */
  hideIcon: boolean;
  symbolIcon?: string;
  endpoints: Array<{
    id: string;
    left: number;
    top: number;
  }>;
}

/** 俯视 2.5D 体块：顶面配色、可见侧墙与地面投影。 */
interface ProjectedShapeExtrusion {
  /** 地面轮廓在观察方向上的深度（left+top 最大处），用于从远到近排序。 */
  depth: number;
  roofColor: string;
  roofOpacity: number;
  roofStrokeColor: string;
  /** 高亮（聚焦）时全部面使用的分类语义色。 */
  highlightColor?: string;
  /** 每个正向子图形单独一个顶面，多矩形/多重多边形才能和各自墙面正确排序。 */
  topFaces?: Array<{ d: string; depth: number }>;
  walls: Array<{ d: string; color: string; depth: number }>;
}

interface ProjectedShapePoi {
  accentColor?: string;
  centerLeft: number;
  centerTop: number;
  /** 聚焦某个 POI 时，其它体块保留为淡淡的上下文。 */
  dimmed: boolean;
  id: string;
  isArea: boolean;
  isRegionMarker: boolean;
  labelMode: 'label' | 'representative';
  label: string;
  path: string;
  /** 地面（未抬起）轮廓；高亮时沿它画虚线。 */
  basePath?: string;
  /** 地面上的减去图形，和 basePath 一起组成高亮虚线。 */
  baseHolePaths: string[];
  /** 减去图形路径；渲染时通过遮罩从区域填充中挖掉。 */
  holePaths: string[];
  /** 俯视 2.5D 体块；未开启或平面区域时为空。 */
  extrusion?: ProjectedShapeExtrusion;
  /** 顶面各正向子图形的屏幕点环，用于判断标签是否被更近的体块挡住。 */
  topRings?: Array<Array<{ left: number; top: number }>>;
  fillColor?: string;
  fillOpacity?: number;
  priority: number;
  showLabel: boolean;
  strokeColor?: string;
  strokeOpacity?: number;
}

interface ProjectedGuideMarker {
  id: string;
  label: string;
  left: number;
  top: number;
  kind: 'default-anchor' | 'route-origin' | 'route-destination' | 'shared-coordinate';
}

interface ProjectedRoadTrace {
  id: string;
  label: string;
  labels?: ProjectedRouteRoadLabel[];
  path: string;
  routeRoadSegments?: ProjectedRouteRoadSegment[];
  segments?: ProjectedRouteTraceSegment[];
  transitSegments?: ProjectedTransitTraceSegment[];
  viewBox: string;
  accentColor?: string;
  pointCount: number;
  pathLength: number;
  bounds: TraceBounds;
  left: number;
  top: number;
  width: number;
  height: number;
  roadKind?: RoadMarkerKind;
  isSelected: boolean;
  isMuted?: boolean;
}

interface ProjectedRouteTraceSegment {
  color: string;
  path: string;
}

interface ProjectedNearbyRangeTrace {
  endLeft: number;
  endTop: number;
  height: number;
  left: number;
  path: string;
  startLeft: number;
  startTop: number;
  top: number;
  viewBox: string;
  width: number;
}

interface ProjectedTransitTraceSegment {
  operationStatus: 'operating' | 'planned';
  path: string;
}

interface ProjectedRouteRoadSegment extends ProjectedRouteTraceSegment {
  id: string;
  label: string;
}

interface ProjectedRouteRoadLabel {
  color?: string;
  id: string;
  isVerticalLabel: boolean;
  label: string;
  left: number;
  top: number;
}

interface TraceBounds {
  minLeft: number;
  maxLeft: number;
  minTop: number;
  maxTop: number;
}

interface TransitOverviewResponse {
  lines: TransitOverviewLine[];
  modeProfiles?: TransitModeProfileForMap[];
  stationDetails?: TransitStationDetailSnapshot[];
}

interface TransitStationDetailsResponse {
  items: TransitStationDetailSnapshot[];
}

interface MapSpatialProfileResponse {
  profile?: MapSpatialProfile;
}

interface AdministrativeAreaResponse {
  items?: AdministrativeArea[];
}

interface ProjectedAdministrativeArea {
  area: AdministrativeArea;
  centerLeft: number;
  centerTop: number;
  fillColor?: string;
  /** 白色外轮廓路径，减去图形通过遮罩挖空。 */
  path: string;
  holePaths: string[];
  showLabel: boolean;
  strokeColor?: string;
}

interface TransitLineConnection {
  id: string;
  mode: string;
  modeLabel: string;
  name: string;
  color?: string;
  sortOrder: number;
}

interface TransitStationConnectionIndex {
  /** 按站名聚合的线路，作为没有明确停靠 POI 时的默认回退。 */
  byName: Map<string, TransitLineConnection[]>;
  /** 线路实际使用的 POI（显式停靠点或按交通方式解析出的默认点位）。 */
  byMarkerId: Map<string, TransitLineConnection[]>;
}

interface RoadRoutingSnapshot {
  graph?: RoadRouteGraph;
  markerRoadAccessIndex: Map<string, RoadAccessCandidate[]>;
}

type RoadRoutingStatus = 'loading' | 'ready';

type MapShareMode = 'link' | 'text' | 'image';
type MapShareCopyKind = 'link' | 'text' | 'coordinate' | 'teleport';

type MapShareTarget =
  | {
      kind: 'marker';
      marker: CenterableMarker;
    }
  | {
      draft: RoutePlanDraft;
      enabledModes: EnabledRouteTransportModes;
      kind: 'route';
      option?: RoutePlanOption;
    };

interface MapSharePayload {
  color: string;
  coordinateText?: string;
  /** POI 简介的纯文本摘要；路线分享不使用。 */
  description?: string;
  eyebrow: string;
  icon: string;
  /** POI 原始图标地址；有值时标题区优先展示图片图标而不是符号图标。 */
  iconUrl?: string;
  /** POI 首图原始地址；渲染时再转成站内优化地址，不可优化则不展示。 */
  imageUrl?: string;
  meta: string[];
  steps: MapShareStep[];
  text: string;
  title: string;
  teleportCommand?: string;
  url: string;
}

interface MapShareStep {
  color?: string;
  details?: RoutePlanStepDetail[];
  icon?: string;
  kind: RoutePlanStep['kind'];
  label: string;
  role?: RoutePlanStep['role'];
}

interface SecondaryPoiGroup {
  id: string;
  label: string;
  items: SecondaryPoiLink[];
}

interface NearbySearchCenter {
  markerId: string;
  label: string;
  coordinates: [number, number];
  /** 线性 POI 周边搜索时保存有序折线，用于计算沿线里程。 */
  chain?: Array<[number, number]>;
  kind: 'point' | 'linear';
  length?: number;
}

interface SharedRoutePlanState {
  draft: RoutePlanDraft;
  enabledModes: EnabledRouteTransportModes;
  key: string;
  selectedOptionId?: string;
}

type CompactRoutePlanShareState = CompactMapRouteShareState;

interface SharedCoordinateFocusState {
  coordinate: [number, number];
  key: string;
  label?: string;
}

interface ScaleBarInfo {
  distance: number;
  pixelWidth: number;
  label: string;
}

type LoadStatus = 'loading' | 'ready' | 'unavailable';
type RoadMarkerKind = 'road' | 'highway';
type RoutePlanStatus = 'idle' | 'loading' | 'ready';

const mapBrowseModes: Array<{ value: MapBrowseMode; labelKey: CommonMessageKey; icon: string }> = [
  { value: 'satellite', labelKey: 'map.layer.mode.satellite', icon: 'satellite_alt' },
  { value: 'road-network', labelKey: 'map.layer.mode.roadNetwork', icon: 'conversion_path' },
  { value: 'traffic', labelKey: 'map.layer.mode.traffic', icon: 'commute' },
];

/** 区域 POI 的半透明填充色：按分类语义取色，未命中的分类沿用原强调色。 */
const defaultRouteTransportModes: EnabledRouteTransportModes = {
  walk: true,
  taxi: false,
  bus: true,
  metro: true,
  tram: true,
  coach: false,
  ferry: false,
  railway: false,
};

const favoriteMarkerCategoryId = 'favorites';
type Translate = ReturnType<typeof useI18n>['t'];

const mapShareModes: MapShareMode[] = ['image'];

const mapShareCopyKinds: MapShareCopyKind[] = ['link', 'text', 'coordinate', 'teleport'];

const mapShareModeIcons: Record<MapShareMode, string> = {
  image: 'download',
  link: 'link',
  text: 'article',
};

const mapShareModeLabelKeys: Record<MapShareMode, CommonMessageKey> = {
  image: 'map.share.image',
  link: 'map.share.link',
  text: 'map.share.text',
};

const mapShareCopyLabelKeys: Record<MapShareCopyKind, CommonMessageKey> = {
  coordinate: 'map.share.coordinate',
  link: 'map.share.link',
  teleport: 'map.share.teleport',
  text: 'map.share.text',
};

const mapShareCopySuccessKeys: Record<MapShareCopyKind, CommonMessageKey> = {
  coordinate: 'map.share.coordinateCopied',
  link: 'map.share.linkCopied',
  teleport: 'map.share.teleportCopied',
  text: 'map.share.textCopied',
};

const markerCategoryFallbackNames: Record<string, string> = {
  airport: '机场',
  'bus-stop': '公交站',
  'coach-station': '客运站',
  commerce: '商业',
  dining: '餐饮',
  education: '教育',
  facility: '设施',
  'ferry-port': '轮渡码头',
  industry: '产业设施',
  'map-marker': '地图标记',
  medical: '医疗',
  'metro-entrance': '地铁出入口',
  'metro-station': '地铁站',
  museum: '展馆',
  park: '公园绿地',
  parking: '停车',
  player: '玩家',
  'public-service': '公共服务',
  railway: '铁路',
  'railway-station': '铁路车站',
  residence: '居住区',
  road: '道路',
  scenery: '景点',
  sports: '体育',
  'tram-station': '有轨电车站',
  'transit-line': '线路',
  water: '水域',
};

const markerCategoryMessageKeys: Record<string, CommonMessageKey> = {
  airport: 'map.categoryName.airport',
  'bus-stop': 'map.categoryName.busStop',
  'coach-station': 'map.categoryName.coachStation',
  commerce: 'map.categoryName.commerce',
  dining: 'map.categoryName.dining',
  education: 'map.categoryName.education',
  facility: 'map.categoryName.facility',
  'ferry-port': 'map.categoryName.ferryPort',
  industry: 'map.categoryName.industry',
  'map-marker': 'map.categoryName.mapMarker',
  medical: 'map.categoryName.medical',
  'metro-entrance': 'map.categoryName.metroEntrance',
  'metro-station': 'map.categoryName.metroStation',
  museum: 'map.categoryName.museum',
  park: 'map.categoryName.park',
  parking: 'map.categoryName.parking',
  player: 'map.categoryName.player',
  'public-service': 'map.categoryName.publicService',
  railway: 'map.categoryName.railway',
  'railway-station': 'map.categoryName.railwayStation',
  residence: 'map.categoryName.residence',
  road: 'map.categoryName.road',
  scenery: 'map.categoryName.scenery',
  sports: 'map.categoryName.sports',
  'tram-station': 'map.categoryName.tramStation',
  'transit-line': 'map.categoryName.transitLine',
  water: 'map.categoryName.water',
};

const routeWalkTraceColor = 'var(--yct-color-primary)';
const routePlanRecalculateDelayMs = 260;
/** 线性 POI 沿线搜索时，标记到线路中心线的最大垂距（地图格）。 */
const nearbyLinearCorridorDistance = 300;
const nearbyLinearResultLimit = 80;

const tileProviderNameKeys: Partial<Record<TileProviderDescriptor['id'], CommonMessageKey>> = {
  'lindong-fresh-http': 'map.source.provider.lindongFreshHttp',
  'lindong-safe-https-static': 'map.source.provider.lindongSafeHttpsStatic',
  'lindong-unmined-static': 'map.source.provider.lindongUnminedStatic',
};

const tileProviderNoteKeys: Partial<Record<TileProviderDescriptor['id'], CommonMessageKey>> = {
  'lindong-fresh-http': 'map.source.providerNote.lindongFreshHttp',
  'lindong-safe-https-static': 'map.source.providerNote.lindongSafeHttpsStatic',
  'lindong-unmined-static': 'map.source.providerNote.lindongUnminedStatic',
};

function getLocalizedTileProviderName(provider: TileProviderDescriptor, t: Translate): string {
  const messageKey = tileProviderNameKeys[provider.id];
  return messageKey ? t(messageKey) : provider.name;
}

function getLocalizedTileProviderNote(
  provider: TileProviderDescriptor,
  t: Translate,
): string | undefined {
  const messageKey = tileProviderNoteKeys[provider.id];
  if (messageKey) {
    return t(messageKey);
  }
  return provider.freshness?.note;
}

function getTransitModeDisplayLabel(mode: string, fallback: string, t: Translate): string {
  return isRouteTransportMode(mode) ? getRouteTransportModeLabel(mode, t) : fallback;
}

function isRouteTransportMode(mode: string): mode is RouteTransportMode {
  return routeTransportModeOptions.some((option) => option.mode === mode);
}

const tileSize = 256;
const LazyMap3DView = dynamic(() => import('./map-3d-scene').then((module) => module.Map3DView), {
  ssr: false,
});
/** 是否具备 WebGL 渲染能力：支持时地图默认直接使用 3D 视图。 */
function supportsWebglRendering(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      canvas.getContext('webgl2') ??
      canvas.getContext('webgl') ??
      canvas.getContext('experimental-webgl'),
    );
  } catch {
    return false;
  }
}
const representativePoiPriorityBoost = 24;
/** 当前语言下已有名称字段的 POI 优先获得标签，未翻译 POI 默认只显示图标。 */
const localizedPoiLabelPriorityBoost = 18;
/** 地图图层偏好（底图模式、各图层开关、2.5D）跨访问记忆的本地存储键。 */
const MAP_LAYER_PREFERENCES_KEY = 'yct-map-layer-preferences-v1';
const mapDefaults = {
  minZoom: -7,
  maxZoom: 3,
  defaultZoom: 0,
  centerX: -945,
  centerZ: -876,
};
/** 在线路详情中选中站点时，地图至少放大到该层级。 */
const transitStationFocusZoom = 3;
// 规划路线取景：留出标记点文字标签的屏幕空间，并使用精确缩放让路线正好填满安全框。
const routePlanFitPadding = 64;
// 标记点标签位于图标右侧，按 96px 的保守宽度换算成世界坐标参与取景。
const routePlanLabelOverhang = 96;
// 路书折叠后等动画与尺寸观察器稳定，再执行重新取景。
const routeCollapsedFitDelay = 360;
// 地图可视范围变化（拖拽/缩放/取景/尺寸变化）停止后，再执行标记碰撞计算。
const mapViewSettleDelayMs = 160;
// 与 --yct-motion-duration-state 保持一致：淡出动画播完后移除节点。
const mapOverlayFadeDurationMs = 160;

/**
 * 为地图覆盖物提供淡出能力：被筛掉的项再保留一个动效时长，等 CSS 淡出动画播完再从 DOM 移除；
 * 重新出现的项立即回到列表。动态效果关闭时动效时长为 0，视觉上等同瞬时切换。
 */
function useFadeOutOverlayItems<T extends { id: string }>(
  items: T[],
  enabled: boolean,
): Array<{ item: T; leaving: boolean }> {
  const [leavingItems, setLeavingItems] = useState<T[]>([]);
  const previousItemsRef = useRef<T[]>(items);

  useEffect(() => {
    const previousItems = previousItemsRef.current;
    previousItemsRef.current = items;

    if (!enabled) {
      setLeavingItems((current) => (current.length > 0 ? [] : current));
      return;
    }

    const currentIds = new Set(items.map((item) => item.id));
    const removedItems = previousItems.filter((item) => !currentIds.has(item.id));
    setLeavingItems((current) => {
      const next = new Map(
        current.filter((item) => !currentIds.has(item.id)).map((item) => [item.id, item]),
      );
      for (const item of removedItems) {
        if (!next.has(item.id)) {
          next.set(item.id, item);
        }
      }

      const nextItems = [...next.values()];
      if (
        nextItems.length === current.length &&
        nextItems.every((item, index) => item === current[index])
      ) {
        return current;
      }
      return nextItems;
    });
  }, [enabled, items]);

  useEffect(() => {
    if (leavingItems.length === 0) {
      return undefined;
    }
    const timer = window.setTimeout(() => setLeavingItems([]), mapOverlayFadeDurationMs);
    return () => window.clearTimeout(timer);
  }, [leavingItems]);

  const currentIds = new Set(items.map((item) => item.id));
  return [
    ...items.map((item) => ({ item, leaving: false })),
    ...leavingItems
      .filter((item) => !currentIds.has(item.id))
      .map((item) => ({ item, leaving: true })),
  ];
}

type PoiDetailTab = 'summary' | 'facilities' | 'operations';

export function MapStage() {
  const { locale, t } = useI18n();
  const mobileActionRail = useMobileActionRail();
  const searchParams = useSearchParams();
  const router = useRouter();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const poiReturnFocusRef = useRef<HTMLElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const activePointersRef = useRef<Map<number, ActivePointer>>(new Map());
  const pinchRef = useRef<PinchState | null>(null);
  const tapRef = useRef<TapState | null>(null);
  const suppressedMarkerClickRef = useRef<string | null>(null);
  const [layerPanelOpen, setLayerPanelOpen] = useState(false);
  /** 图层面板图层模式选择：选中项内容超框时隐藏非选中项文字，只保留图标。 */
  const [browseModeLabelsCompact, setBrowseModeLabelsCompact] = useState(false);
  const browseModeControlWrapRef = useRef<HTMLDivElement | null>(null);
  const [markerQuery, setMarkerQuery] = useState('');
  const [tileResponse, setTileResponse] = useState<MapTileProvidersResponse | null>(null);
  /** 至少有一个可查看的历史版本时，把「历史」作为第四种地图模式显示。 */
  const hasHistoryMode = (tileResponse?.history ?? []).some(
    (version) => version.status === 'active',
  );
  const [selectedTileProviderId, setSelectedTileProviderId] = useState('');
  // 历史瓦片：版本只存在内存与 URL 中，不写入 localStorage。
  const [historyVersionId, setHistoryVersionId] = useState<string | null>(null);
  const [historyNotice, setHistoryNotice] = useState<MapHistoryNotice | null>(null);
  const [historyShareStatus, setHistoryShareStatus] = useState('');
  const [historyTileStatuses, setHistoryTileStatuses] = useState<
    Record<string, 'loaded' | 'missing'>
  >({});
  const historyMissingToastKeyRef = useRef('');
  const [historyOverlaysFromCurrentData, setHistoryOverlaysFromCurrentData] = useState(false);
  const historyInitializedRef = useRef(false);
  const historyLayerPreferenceRef = useRef<{
    browseMode: MapBrowseMode;
    markersVisible: boolean;
    playersVisible: boolean;
    linearFeaturesVisible: boolean;
  } | null>(null);
  const [markerResponse, setMarkerResponse] = useState<MarkerResponse | null>(null);
  const [signageResponse, setSignageResponse] = useState<MapSignageResponse | null>(null);
  const [playerLocationResponse, setPlayerLocationResponse] =
    useState<PlayerLocationResponse | null>(null);
  const [transitOverview, setTransitOverview] = useState<TransitOverviewResponse | null>(null);
  const [mapSpatialProfile, setMapSpatialProfile] = useState<MapSpatialProfile | null>(null);
  const [administrativeAreas, setAdministrativeAreas] = useState<AdministrativeArea[]>([]);
  const [transitStationDetails, setTransitStationDetails] = useState<
    TransitStationDetailSnapshot[]
  >([]);
  const [categoryResponse, setCategoryResponse] = useState<ApiListResponse<PoiCategory> | null>(
    null,
  );
  const [regionResponse, setRegionResponse] = useState<UnminedRegionResponse | null>(null);
  const [loadStatus, setLoadStatus] = useState<LoadStatus>('loading');
  const [transitLoadStatus, setTransitLoadStatus] = useState<LoadStatus>('loading');
  const [exploreReload, setExploreReload] = useState(0);
  const [mapCompletedReload, setMapCompletedReload] = useState(-1);
  const [transitCompletedReload, setTransitCompletedReload] = useState(-1);
  const luckyRequest = searchParams.get('lucky');
  // 「手气不错」从点击到落点完成（含地图/线路数据加载）期间的等待态，用于图标加载动画。
  const [explorePending, setExplorePending] = useState(false);
  const handledLuckyRef = useRef<string | null>(null);
  const luckyRequiredReloadRef = useRef(0);
  const lastLuckyMarkerRef = useRef<string | undefined>(undefined);
  const [viewportSize, setViewportSize] = useState<ViewportSize>({ width: 0, height: 0 });
  const [mapVisibleRect, setMapVisibleRect] = useState<MapVisibleRect>({
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
  });
  const [mapNavigationExpanded, setMapNavigationExpanded] = useState(true);
  const [mapView, setMapView] = useState<MapView>({
    centerX: mapDefaults.centerX,
    centerZ: mapDefaults.centerZ,
    zoom: mapDefaults.defaultZoom,
  });
  const mapViewRef = useRef<MapView>(mapView);
  // 可视范围变化过程中沿用上一次的筛选结果并继续做碰撞检测，停稳后才基于全量标记重算。
  const [mapViewSettled, setMapViewSettled] = useState(true);
  const lastOverlayVisibilityRef = useRef<MapOverlayVisibilitySnapshot | null>(null);
  // 视图变化期间被碰撞检测隐藏的标记：隐藏后保持到本次变化结束，避免缩放时反复闪现。
  const mapViewCollisionHiddenIdsRef = useRef<Set<string>>(new Set());
  const hasMeasuredViewportRef = useRef(false);
  const viewportSizeRef = useRef<ViewportSize>(viewportSize);
  const mapVisibleLayoutRef = useRef<{
    rect: MapVisibleRect;
    size: ViewportSize;
  } | null>(null);
  const mapVisibleRectRef = useRef<MapVisibleRect>(mapVisibleRect);
  const appliedDefaultCurrentAccountLocationIdRef = useRef<string | null>(null);
  const routeFitStateRef = useRef<{ rectKey: string; routeKey: string } | null>(null);
  const routeManuallyZoomedRef = useRef(false);
  const [poiTitle, setPoiTitle] = useState('');
  const [poiCategoryId, setPoiCategoryId] = useState('');
  const [poiDescription, setPoiDescription] = useState('');
  const [poiHref, setPoiHref] = useState('');
  const [poiImageUrl, setPoiImageUrl] = useState('');
  const [poiImageFiles, setPoiImageFiles] = useState<File[]>([]);
  const [poiImageFileInputKey, setPoiImageFileInputKey] = useState(0);
  const [poiX, setPoiX] = useState('');
  const [poiZ, setPoiZ] = useState('');
  const [poiOpeningHours, setPoiOpeningHours] = useState('');
  const [poiAddress, setPoiAddress] = useState('');
  const [poiFloorLabel, setPoiFloorLabel] = useState('');
  const [poiAddressRoadMarkerId, setPoiAddressRoadMarkerId] = useState('');
  const [poiFacilities, setPoiFacilities] = useState<PoiFacilitySnapshot[]>([]);
  const [poiSubmitStatus, setPoiSubmitStatus] = useState('');
  const [poiSubmitBusy, setPoiSubmitBusy] = useState(false);
  const [poiSubmitDialogOpen, setPoiSubmitDialogOpen] = useState(false);
  // 提交按钮位于 form 之外（弹窗直接子级操作栏，保证吸底几何正确），用 form 属性关联。
  const poiSubmitFormId = useId();
  const [focusedMarkerId, setFocusedMarkerId] = useState<string | null>(null);
  // 悬停态同时驱动标签与 2.5D 体块，悬停任一者都高亮同一 POI。
  const [hoveredMarkerId, setHoveredMarkerId] = useState<string | null>(null);
  const [selectedAdministrativeAreaId, setSelectedAdministrativeAreaId] = useState<string | null>(
    null,
  );
  const [transitLineDirectionSelection, setTransitLineDirectionSelection] = useState<{
    direction: TransitLineTravelDirection;
    lineId: string;
  } | null>(null);
  const [poiDetailTab, setPoiDetailTab] = useState<PoiDetailTab>('summary');
  const [focusedPoiOperations, setFocusedPoiOperations] = useState<OperationsFeedItem[]>([]);
  const [focusedPoiOperationsLoading, setFocusedPoiOperationsLoading] = useState(false);
  const [secondaryPoiCategoryFilter, setSecondaryPoiCategoryFilter] = useState('all');
  const [secondaryPoiFloorFilter, setSecondaryPoiFloorFilter] = useState('all');
  const [secondaryPoiKeyword, setSecondaryPoiKeyword] = useState('');
  const [secondaryPoiCategoryExpanded, setSecondaryPoiCategoryExpanded] = useState(false);
  const [secondaryPoiFloorExpanded, setSecondaryPoiFloorExpanded] = useState(false);
  const [markerListCategoryId, setMarkerListCategoryId] = useState('all');
  const [markerCategoryExpanded, setMarkerCategoryExpanded] = useState(false);
  const [browseMode, setBrowseMode] = useState<MapBrowseMode>('satellite');
  // 图层模式控件的选中项若图标+文字超框，则隐藏非选中项文字只保留图标。
  useEffect(() => {
    if (!layerPanelOpen) {
      setBrowseModeLabelsCompact(false);
      return undefined;
    }
    const wrapper = browseModeControlWrapRef.current;
    if (!wrapper) return undefined;
    const measure = () => {
      const active = wrapper.querySelector<HTMLButtonElement>(
        '.map-browse-mode-control button.is-active',
      );
      setBrowseModeLabelsCompact(Boolean(active && active.scrollWidth > active.clientWidth + 1));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [browseMode, layerPanelOpen]);
  /**
   * HUD 坐标提示按指针类型取词：触屏没有光标，改用「手指移动屏幕」，桌面保留「移动光标」。
   */
  const [coarsePointer, setCoarsePointer] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(pointer: coarse)');
    const sync = () => setCoarsePointer(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  const [markersVisible, setMarkersVisible] = useState(true);
  const [playersVisible, setPlayersVisible] = useState(true);
  const [linearFeaturesVisible, setLinearFeaturesVisible] = useState(true);
  // 3D 地图视角：由右侧操作条的 3D 按钮切换，偏好会跨访问记忆；支持 3D 的设备默认开启。
  const [map3dEnabled, setMap3dEnabled] = useState(false);
  /** 3D 视图暴露的相机控制器；工具栏缩放/复位与 WASD 平移在 3D 模式下转交给它。 */
  const map3dControllerRef = useRef<Map3DViewController | null>(null);
  // 2.5D 视图已移除：2D 主视图保持平面模式，体块挤出参数固定为关闭。
  const extrusionProgress = 0;
  const extrusionLayerVisible = false;
  // 图层模式与选项跨访问记忆：首次挂载读取，之后变化时写回本地。
  const layerPreferencesSaveReadyRef = useRef(false);
  useEffect(() => {
    let stored: unknown = null;
    try {
      const raw = window.localStorage.getItem(MAP_LAYER_PREFERENCES_KEY);
      stored = raw ? JSON.parse(raw) : null;
    } catch {
      stored = null;
    }
    if (stored && typeof stored === 'object') {
      const value = stored as Record<string, unknown>;
      const mode = value.browseMode;
      if (mode === 'satellite' || mode === 'road-network' || mode === 'traffic') {
        setBrowseMode(mode);
      }
      if (typeof value.markersVisible === 'boolean') setMarkersVisible(value.markersVisible);
      if (typeof value.playersVisible === 'boolean') setPlayersVisible(value.playersVisible);
      if (typeof value.linearFeaturesVisible === 'boolean') {
        setLinearFeaturesVisible(value.linearFeaturesVisible);
      }
      if (typeof value.map3dEnabled === 'boolean') {
        setMap3dEnabled(value.map3dEnabled);
      } else if (supportsWebglRendering()) {
        // 支持 3D 的设备默认用 3D 视图加载地图（2.5D 视图已移除）。
        setMap3dEnabled(true);
      }
    } else if (supportsWebglRendering()) {
      setMap3dEnabled(true);
    }
  }, []);
  useEffect(() => {
    // 第一次保存与挂载读取同批执行时先跳过，等读取结果造成下一次渲染再写。
    if (!layerPreferencesSaveReadyRef.current) {
      layerPreferencesSaveReadyRef.current = true;
      return;
    }
    // 历史地图模式会临时关闭图层，不要把这种临时状态写进偏好。
    if (historyVersionId) {
      return;
    }
    try {
      window.localStorage.setItem(
        MAP_LAYER_PREFERENCES_KEY,
        JSON.stringify({
          browseMode,
          markersVisible,
          playersVisible,
          linearFeaturesVisible,
          map3dEnabled,
        }),
      );
    } catch {
      // 隐私模式或存储配额不足时静默降级为本次会话内生效。
    }
  }, [
    browseMode,
    historyVersionId,
    linearFeaturesVisible,
    markersVisible,
    map3dEnabled,
    playersVisible,
  ]);
  const [markerListExpanded, setMarkerListExpanded] = useState(true);
  const [cursorWorld, setCursorWorld] = useState<{ x: number; z: number } | null>(null);
  const [routePlanDraft, setRoutePlanDraft] = useState<RoutePlanDraft | null>(null);
  const [routePlanCollapsed, setRoutePlanCollapsed] = useState(false);
  const [routeTransportModes, setRouteTransportModes] = useState<EnabledRouteTransportModes>(
    defaultRouteTransportModes,
  );
  const [routePlanSortMode, setRoutePlanSortMode] = useState<RoutePlanSortMode>('time');
  const [routePlanTimeMode, setRoutePlanTimeMode] = useState<RoutePlanTimeMode>('departure');
  /** 空字符串表示自动：出发模式取当前时刻，到达模式取一小时后。 */
  const [routePlanTimeValue, setRoutePlanTimeValue] = useState('');
  const [routePlanRequirementDialogOpen, setRoutePlanRequirementDialogOpen] = useState(false);
  useEffect(() => {
    // 首次进入：出发时间默认填当前时刻。
    setRoutePlanTimeValue((current) =>
      current ? current : getDefaultRoutePlanTimeValue('departure'),
    );
  }, []);
  const [routePlanOptions, setRoutePlanOptions] = useState<RoutePlanOption[]>([]);
  const [routePlanOptionsKey, setRoutePlanOptionsKey] = useState<string | null>(null);
  const [routePlanStatus, setRoutePlanStatus] = useState<RoutePlanStatus>('idle');
  const [selectedRouteOptionId, setSelectedRouteOptionId] = useState<string | null>(null);
  const [editingRouteEndpoint, setEditingRouteEndpoint] = useState<RouteEndpointKind | null>(null);
  const [routeEndpointQuery, setRouteEndpointQuery] = useState('');
  const [shareTarget, setShareTarget] = useState<MapShareTarget | null>(null);
  const [roadRoutingStatus, setRoadRoutingStatus] = useState<RoadRoutingStatus>('ready');
  const [roadRoutingSnapshot, setRoadRoutingSnapshot] = useState<RoadRoutingSnapshot>(() => ({
    markerRoadAccessIndex: new Map(),
  }));
  const [poiCoordinatePickMode, setPoiCoordinatePickMode] = useState(false);
  const measureButtonRef = useRef<HTMLButtonElement | null>(null);
  const [measureMode, setMeasureMode] = useState<MapMeasureMode | null>(null);
  const [measurePoints, setMeasurePoints] = useState<MapCoordinate[]>([]);
  const [measureLocked, setMeasureLocked] = useState(false);
  const [measureNotice, setMeasureNotice] = useState('');
  const [nearbySearchCenter, setNearbySearchCenter] = useState<NearbySearchCenter | null>(null);
  const [nearbySearchScope, setNearbySearchScope] = useState<MapNearbySearchScope>('outside');
  const [nearbyLinearRange, setNearbyLinearRange] = useState<[number, number]>([0, 0]);
  const [poiDetailCollapsed, setPoiDetailCollapsed] = useState(false);
  const [lineInfoDialogOpen, setLineInfoDialogOpen] = useState(false);
  const [favoriteMarkerIds, setFavoriteMarkerIds] = useState<Set<string>>(() => new Set());
  const [poiActionStatus, setPoiActionStatus] = useState('');
  const [appliedSharedMarkerFocusKey, setAppliedSharedMarkerFocusKey] = useState<string | null>(
    null,
  );
  const [appliedSharedRoutePlanKey, setAppliedSharedRoutePlanKey] = useState<string | null>(null);
  const [appliedSharedCoordinateFocusKey, setAppliedSharedCoordinateFocusKey] = useState<
    string | null
  >(null);

  useEffect(() => {
    setLineInfoDialogOpen(false);
  }, [focusedMarkerId]);
  useEffect(() => {
    mapViewRef.current = mapView;
  }, [mapView]);

  // 地图可视范围变化期间沿用上一次停稳时的筛选结果（不新增标记），并在这批标记内继续做碰撞检测；
  // 变化停止（拖拽松手、缩放结束、尺寸稳定）后再基于全量标记重新决定最终显示。
  useEffect(() => {
    if (viewportSize.width <= 0 || viewportSize.height <= 0) {
      return undefined;
    }
    if (!hasMeasuredViewportRef.current) {
      hasMeasuredViewportRef.current = true;
      return undefined;
    }

    setMapViewSettled(false);
    const timer = window.setTimeout(() => {
      // 视图停稳后重新全量计算，本次变化期间累积的隐藏记录作废。
      mapViewCollisionHiddenIdsRef.current.clear();
      setMapViewSettled(true);
    }, mapViewSettleDelayMs);
    return () => window.clearTimeout(timer);
  }, [mapView, viewportSize]);

  // 移动端默认收起结果列表：展开态会切换为覆盖全屏的浮层布局，首屏保持地图与底部导航可见。
  useEffect(() => {
    if (window.matchMedia(MOBILE_NAV_MEDIA_QUERY).matches) {
      setMarkerListExpanded(false);
    }
  }, []);

  useEffect(() => {
    publishMapRoutePanelVisibilityChanged({ visible: Boolean(routePlanDraft) });
  }, [routePlanDraft]);

  useEffect(
    () => () => {
      publishMapRoutePanelVisibilityChanged({ visible: false });
      publishMapShortcutContextChanged({
        canPlanFocusedMarker: false,
        canSwapRouteEndpoints: false,
        canFocusSearch: false,
        canToggleFavorite: false,
        canSearchNearby: false,
        canSwitchHistory: false,
      });
    },
    [],
  );

  useEffect(() => {
    viewportSizeRef.current = viewportSize;
  }, [viewportSize]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return undefined;
    }

    const handleNativeWheel = (event: globalThis.WheelEvent) => {
      // 测量面板自身可滚动时，滚轮只滚动面板，不缩放地图。
      if (event.target instanceof Element && event.target.closest('.map-measure-panel')) {
        return;
      }
      event.preventDefault();
      const currentView = mapViewRef.current;
      const currentSize = viewportSizeRef.current;
      const zoomDelta = clamp(-event.deltaY / 320, -0.5, 0.5);
      const nextZoom = clampZoom(currentView.zoom + zoomDelta);
      if (nextZoom === currentView.zoom) {
        return;
      }

      const rect = viewport.getBoundingClientRect();
      const safeRect = normalizeMapVisibleRect(mapVisibleRectRef.current, currentSize);
      const pointerX = clamp(event.clientX - rect.left, safeRect.left, safeRect.right);
      const pointerY = clamp(event.clientY - rect.top, safeRect.top, safeRect.bottom);
      routeManuallyZoomedRef.current = true;
      setMapView(
        zoomMapViewAroundScreenPoint(currentView, nextZoom, currentSize, pointerX, pointerY),
      );
    };

    viewport.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => {
      viewport.removeEventListener('wheel', handleNativeWheel);
    };
  }, []);

  useEffect(
    () => subscribeMapNavigationLayoutChanged(({ expanded }) => setMapNavigationExpanded(expanded)),
    [],
  );

  useEffect(
    () =>
      subscribeMapNearbySearchScopeChanged(({ scope }) => {
        setNearbySearchScope(scope);
      }),
    [],
  );

  useEffect(() => {
    setFavoriteMarkerIds(new Set(readMapFavoriteMarkerIds()));
  }, []);

  useEffect(() => {
    const storedTileProviderId = readSelectedMapTileProviderId();
    if (storedTileProviderId) {
      setSelectedTileProviderId(storedTileProviderId);
    }
  }, []);

  useEffect(() => {
    setPoiDetailTab('summary');
    setPoiActionStatus('');
    setSecondaryPoiCategoryFilter('all');
    setSecondaryPoiFloorFilter('all');
    setSecondaryPoiKeyword('');
    setSecondaryPoiCategoryExpanded(false);
    setSecondaryPoiFloorExpanded(false);
  }, [focusedMarkerId]);

  useEffect(() => {
    if (!focusedMarkerId) {
      setFocusedPoiOperations([]);
      setFocusedPoiOperationsLoading(false);
      return;
    }

    let cancelled = false;
    setFocusedPoiOperations([]);
    setFocusedPoiOperationsLoading(true);
    void fetch(appPath(`/api/operations/poi-messages/${encodeURIComponent(focusedMarkerId)}`), {
      cache: 'no-store',
    })
      .then((response) => response.json() as Promise<ApiListResponse<OperationsFeedItem>>)
      .then((data) => {
        if (!cancelled) {
          setFocusedPoiOperations(data.items ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFocusedPoiOperations([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setFocusedPoiOperationsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [focusedMarkerId]);

  useEffect(() => {
    if (!poiActionStatus) {
      return;
    }

    const timer = window.setTimeout(() => setPoiActionStatus(''), 3200);
    return () => window.clearTimeout(timer);
  }, [poiActionStatus]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    // 地图标记首次请求需要构建道路图与线路投影，冷启动可能超过 12s，这里放宽到 60s。
    const timeout = window.setTimeout(() => controller.abort(), 60000);

    async function loadMapData() {
      setLoadStatus('loading');

      try {
        const [tileResult, markerResult, categoryResult, spatialProfileResult, areaResult] =
          await Promise.all([
            fetch(appPath('/api/map/tile-providers'), {
              cache: 'no-store',
              signal: controller.signal,
            }),
            fetch(appPath('/api/map/markers'), { cache: 'no-store', signal: controller.signal }),
            fetch(appPath('/api/map/poi-categories'), {
              cache: 'no-store',
              signal: controller.signal,
            }),
            fetch(appPath('/api/map/spatial-profile'), {
              cache: 'no-store',
              signal: controller.signal,
            }).catch(() => null),
            fetch(appPath('/api/map/administrative-areas'), {
              cache: 'no-store',
              signal: controller.signal,
            }).catch(() => null),
          ]);

        const tileData = (await tileResult.json()) as ApiListResponse<TileProviderDescriptor>;
        const markerData = (await markerResult.json()) as MarkerResponse;
        const categoryData = (await categoryResult.json()) as ApiListResponse<PoiCategory>;
        const spatialProfileData = spatialProfileResult
          ? ((await spatialProfileResult.json().catch(() => ({}))) as MapSpatialProfileResponse)
          : {};
        const areaData = areaResult
          ? ((await areaResult.json().catch(() => ({}))) as AdministrativeAreaResponse)
          : {};

        if (!cancelled) {
          setTileResponse(tileData);
          setMarkerResponse(
            markerResult.ok && Array.isArray(markerData.snapshot?.markers) ? markerData : null,
          );
          setCategoryResponse(categoryData);
          setMapSpatialProfile(spatialProfileData.profile ?? null);
          setAdministrativeAreas(areaData.items ?? []);
          setLoadStatus(
            tileResult.ok &&
              markerResult.ok &&
              categoryResult.ok &&
              Array.isArray(tileData.items) &&
              Array.isArray(markerData.snapshot?.markers) &&
              Array.isArray(categoryData.items)
              ? 'ready'
              : 'unavailable',
          );
        }
      } catch {
        if (!cancelled) {
          setLoadStatus('unavailable');
        }
      }
    }

    void loadMapData().finally(() => {
      window.clearTimeout(timeout);
      if (!cancelled) setMapCompletedReload(exploreReload);
    });

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [exploreReload]);

  useEffect(
    () =>
      subscribeMapTileProviderSelected(({ providerId }) => {
        if (!tileResponse?.items.some((provider) => provider.id === providerId)) {
          return;
        }
        setSelectedTileProviderId(providerId);
        writeSelectedMapTileProviderId(providerId);
      }),
    [tileResponse],
  );

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    let fetching = false;
    const controller = new AbortController();

    async function loadPlayerLocations() {
      if (cancelled || fetching || document.hidden) return;
      if (timer !== undefined) window.clearTimeout(timer);
      fetching = true;
      let nextPollMs = 10_000;
      try {
        const response = await fetch(appPath('/api/map/player-locations?live=1'), {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Player location request failed');
        const data = (await response.json()) as PlayerLocationResponse;
        if (!cancelled && data.snapshot) {
          setPlayerLocationResponse(data);
          // 新版 BDSLM 提供独立朝向。即使坐标没变也继续取样，以显示原地转身。
          if (
            data.meta.sourceStatus === 'ready' &&
            data.snapshot.markers.some(
              (marker) =>
                marker.playerLocation?.presence === 'online' &&
                Number.isFinite(marker.playerLocation.rotationRadians),
            )
          )
            nextPollMs = 1_000;
        }
      } catch {
        // 保留最后坐标，方向不继续作为实时观测显示。
        if (!cancelled)
          setPlayerLocationResponse((previous) =>
            previous
              ? {
                  ...previous,
                  snapshot: {
                    ...previous.snapshot,
                    markers: previous.snapshot.markers.map((marker) =>
                      marker.playerLocation
                        ? {
                            ...marker,
                            playerLocation: {
                              ...marker.playerLocation,
                              heading: undefined,
                              rotationRadians: undefined,
                            },
                          }
                        : marker,
                    ),
                  },
                }
              : previous,
          );
      } finally {
        fetching = false;
        if (!cancelled && !document.hidden) {
          timer = window.setTimeout(loadPlayerLocations, nextPollMs);
        }
      }
    }
    const resume = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      if (!document.hidden) void loadPlayerLocations();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    void loadPlayerLocations();
    return () => {
      cancelled = true;
      controller.abort();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    // 含未开通线路的地图总览首次构建也会更慢，放宽超时避免直接显示“加载失败”。
    const timeout = window.setTimeout(() => controller.abort(), 60000);

    async function loadTransitOverview() {
      setTransitLoadStatus('loading');
      try {
        const [overviewResponse, stationDetailsResponse] = await Promise.all([
          // 地图可见范围包含未开通线路（灰色虚线），不含已关闭线路。
          fetch(appPath('/api/transit/overview?includePlanned=1'), {
            cache: 'no-store',
            signal: controller.signal,
          }),
          fetch(appPath('/api/transit/station-details'), {
            cache: 'no-store',
            signal: controller.signal,
          }),
        ]);
        const [overviewData, stationDetailsData] = await Promise.all([
          overviewResponse.json() as Promise<TransitOverviewResponse>,
          stationDetailsResponse.json() as Promise<TransitStationDetailsResponse>,
        ]);
        if (!cancelled) {
          const usable = overviewResponse.ok && Array.isArray(overviewData.lines);
          setTransitOverview(usable ? overviewData : null);
          setTransitLoadStatus(usable ? 'ready' : 'unavailable');
        }
        if (!cancelled && stationDetailsResponse.ok) {
          setTransitStationDetails(stationDetailsData.items ?? []);
        }
      } catch {
        if (!cancelled) {
          setTransitOverview(null);
          setTransitLoadStatus('unavailable');
          setTransitStationDetails([]);
        }
      }
    }

    void loadTransitOverview().finally(() => {
      window.clearTimeout(timeout);
      if (!cancelled) setTransitCompletedReload(exploreReload);
    });

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [exploreReload]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) {
        return;
      }

      setViewportSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });

    resizeObserver.observe(viewport);
    return () => resizeObserver.disconnect();
  }, []);

  const sidebarBlocksMapViewport = Boolean(routePlanDraft || focusedMarkerId || markerListExpanded);
  useEffect(() => {
    const viewport = viewportRef.current;
    const sidebar = sidebarRef.current;
    if (!viewport || !sidebar) {
      return undefined;
    }

    const updateMapVisibleRect = () => {
      const viewportBounds = viewport.getBoundingClientRect();
      const sidebarBounds = sidebar.getBoundingClientRect();
      const insetValue = Number.parseFloat(
        window.getComputedStyle(viewport).getPropertyValue('--yct-map-control-inset'),
      );
      const inset = Number.isFinite(insetValue) ? insetValue : 16;
      const isMobile = window.matchMedia(SINGLE_COLUMN_MEDIA_QUERY).matches;
      const nextRect = normalizeMapVisibleRect(
        {
          left: isMobile
            ? inset
            : sidebarBlocksMapViewport
              ? sidebarBounds.right - viewportBounds.left + inset
              : Math.max(inset, sidebarBounds.left - viewportBounds.left),
          top: inset,
          right: viewportBounds.width - inset,
          bottom: isMobile
            ? sidebarBounds.top - viewportBounds.top - inset
            : viewportBounds.height - inset,
        },
        { width: viewportBounds.width, height: viewportBounds.height },
      );
      setMapVisibleRect((current) =>
        mapVisibleRectsEqual(current, nextRect) ? current : nextRect,
      );
    };

    const resizeObserver = new ResizeObserver(updateMapVisibleRect);
    resizeObserver.observe(viewport);
    resizeObserver.observe(sidebar);
    window.addEventListener('resize', updateMapVisibleRect);
    const animationFrame = window.requestAnimationFrame(updateMapVisibleRect);
    return () => {
      window.cancelAnimationFrame(animationFrame);
      window.removeEventListener('resize', updateMapVisibleRect);
      resizeObserver.disconnect();
    };
  }, [mapNavigationExpanded, poiDetailCollapsed, routePlanCollapsed, sidebarBlocksMapViewport]);

  const effectiveMapVisibleRect = useMemo(
    () => normalizeMapVisibleRect(mapVisibleRect, viewportSize),
    [mapVisibleRect, viewportSize],
  );

  // 测量准星取“可用地图区域”中心：手机底部面板、侧栏展开后仍与实际取点一致。
  const measureCrosshairScreen = useMemo(() => {
    const rect = effectiveMapVisibleRect;
    return { left: (rect.left + rect.right) / 2, top: (rect.top + rect.bottom) / 2 };
  }, [effectiveMapVisibleRect]);
  const measureCrosshairWorld = useMemo<MapCoordinate>(() => {
    const center = screenToWorld(
      measureCrosshairScreen.left,
      measureCrosshairScreen.top,
      mapView,
      viewportSize,
    );
    return [center.x, center.z];
  }, [measureCrosshairScreen, mapView, viewportSize]);
  const measureAreaValidation = useMemo(() => validateMeasureArea(measurePoints), [measurePoints]);

  const startMeasure = () => {
    // 测量与坐标拾取、路线端点编辑互斥，避免同一次点击被两套逻辑争抢。
    setEditingRouteEndpoint(null);
    setRouteEndpointQuery('');
    setPoiCoordinatePickMode(false);
    setMeasureMode('distance');
    setMeasurePoints([]);
    setMeasureLocked(false);
    setMeasureNotice('');
  };

  const exitMeasure = () => {
    setMeasureMode(null);
    setMeasurePoints([]);
    setMeasureLocked(false);
    setMeasureNotice('');
    window.requestAnimationFrame(() => measureButtonRef.current?.focus({ preventScroll: true }));
  };

  const addMeasurePoint = () => {
    if (!measureMode || measureLocked) {
      return;
    }
    const coordinate: MapCoordinate = measureCrosshairWorld;
    const last = measurePoints.at(-1);
    // 0.01 格以内视为同一位置，避免产生零长度分段或重复顶点。
    if (last && getCoordinateDistance(last, coordinate) < 0.01) {
      setMeasureNotice(t('map.measure.invalid.duplicate'));
      return;
    }
    setMeasureNotice('');
    setMeasurePoints([...measurePoints, coordinate]);
  };

  const changeMeasureMode = (mode: MapMeasureMode) => {
    if (mode === measureMode) {
      return;
    }
    setMeasureMode(mode);
    setMeasurePoints([]);
    setMeasureLocked(false);
    setMeasureNotice(t('map.measure.switchedMode'));
  };

  const undoMeasurePoint = () => {
    if (measureLocked) {
      return;
    }
    setMeasureNotice('');
    setMeasurePoints((current) => current.slice(0, -1));
  };

  const clearMeasure = () => {
    setMeasureNotice('');
    setMeasurePoints([]);
    setMeasureLocked(false);
  };

  const finishMeasureArea = () => {
    if (measureLocked) {
      return;
    }
    if (!measureAreaValidation.valid) {
      const reason = measureAreaValidation.reason;
      setMeasureNotice(
        reason === 'selfIntersecting'
          ? t('map.measure.invalid.selfIntersecting')
          : reason === 'duplicatePoint'
            ? t('map.measure.invalid.duplicate')
            : reason === 'collinear'
              ? t('map.measure.invalid.collinear')
              : t('map.measure.points.areaNeed'),
      );
      return;
    }
    setMeasureNotice('');
    setMeasureLocked(true);
  };

  useEffect(() => {
    if (viewportSize.width <= 0 || viewportSize.height <= 0) {
      return;
    }

    const previousLayout = mapVisibleLayoutRef.current;
    const previousRect = previousLayout?.rect ?? {
      left: 0,
      top: 0,
      right: viewportSize.width,
      bottom: viewportSize.height,
    };
    const previousSize = previousLayout?.size ?? viewportSize;
    if (
      previousLayout &&
      mapVisibleRectsEqual(previousRect, effectiveMapVisibleRect) &&
      previousSize.width === viewportSize.width &&
      previousSize.height === viewportSize.height
    ) {
      return;
    }

    setMapView((current) => {
      const scale = getScale(current.zoom);
      const previousCenterX = (previousRect.left + previousRect.right) / 2;
      const previousCenterY = (previousRect.top + previousRect.bottom) / 2;
      const visibleWorldX = current.centerX + (previousCenterX - previousSize.width / 2) / scale;
      const visibleWorldZ = current.centerZ + (previousCenterY - previousSize.height / 2) / scale;
      const nextCenterX = (effectiveMapVisibleRect.left + effectiveMapVisibleRect.right) / 2;
      const nextCenterY = (effectiveMapVisibleRect.top + effectiveMapVisibleRect.bottom) / 2;
      return {
        ...current,
        centerX: visibleWorldX - (nextCenterX - viewportSize.width / 2) / scale,
        centerZ: visibleWorldZ - (nextCenterY - viewportSize.height / 2) / scale,
      };
    });
    mapVisibleLayoutRef.current = { rect: effectiveMapVisibleRect, size: viewportSize };
  }, [effectiveMapVisibleRect, viewportSize]);

  const tileProviders = useMemo(() => tileResponse?.items ?? [], [tileResponse]);
  useEffect(() => {
    if (tileProviders.length === 0) {
      if (selectedTileProviderId) {
        setSelectedTileProviderId('');
        writeSelectedMapTileProviderId('');
      }
      return;
    }

    if (!tileProviders.some((provider) => provider.id === selectedTileProviderId)) {
      const fallbackProviderId = tileProviders[0].id;
      setSelectedTileProviderId(fallbackProviderId);
      writeSelectedMapTileProviderId(fallbackProviderId);
    }
  }, [selectedTileProviderId, tileProviders]);

  const activeTileProvider =
    tileProviders.find((provider) => provider.id === selectedTileProviderId) ?? tileProviders[0];
  const historyVersions = useMemo<MapHistoryVersionDescriptor[]>(
    () => tileResponse?.history ?? [],
    [tileResponse],
  );
  const activeHistoryVersion =
    historyVersions.find(
      (version) => version.id === historyVersionId && version.status === 'active',
    ) ?? null;
  const sortedHistoryVersions = useMemo(
    () => sortActiveHistoryVersions(historyVersions),
    [historyVersions],
  );
  const navigableHistoryVersions = useMemo(
    () => sortedHistoryVersions.filter((version) => version.worldDataDate !== null),
    [sortedHistoryVersions],
  );
  const previousHistoryVersion = activeHistoryVersion
    ? pickAdjacentHistoryVersion(historyVersions, activeHistoryVersion.id, -1)
    : null;
  const nextHistoryVersion = activeHistoryVersion
    ? pickAdjacentHistoryVersion(historyVersions, activeHistoryVersion.id, 1)
    : null;
  const historyPosition = activeHistoryVersion
    ? navigableHistoryVersions.findIndex((version) => version.id === activeHistoryVersion.id)
    : -1;
  const mapModeOptions: Array<{
    value: MapBrowseMode | 'history';
    labelKey: CommonMessageKey;
    icon: string;
  }> = [
    ...mapBrowseModes,
    ...(hasHistoryMode
      ? [
          {
            value: 'history' as const,
            labelKey: 'map.layer.mode.history' as const,
            icon: 'history',
          },
        ]
      : []),
  ];
  /** 地图模式控件显示的值：历史版本激活时选中第四个「历史」标签。 */
  const activeMapMode: MapBrowseMode | 'history' = activeHistoryVersion ? 'history' : browseMode;
  /** 历史模式未叠加当前数据时只允许 2D 平视，避免 3D 视角与历史底图语义混淆。 */
  const historyLocks2D = activeHistoryVersion !== null && !historyOverlaysFromCurrentData;
  const compactMapModeLabels = mapModeOptions.length > 3 || browseModeLabelsCompact;
  const currentTileTemplate = activeTileProvider?.tileTemplate;
  // 历史模式只使用该版本自己的代理模板；没有版本数据时不会退回当前瓦片。
  const tileTemplate = activeHistoryVersion
    ? buildMapHistoryTileProxyTemplate(activeHistoryVersion.id)
    : currentTileTemplate;
  const tileBaseUrl = currentTileTemplate ? getTileBaseUrl(currentTileTemplate) : '';
  const markerIconBaseUrl = markerResponse?.iconBaseUrl ?? tileBaseUrl;
  const tilesVisible = browseMode === 'satellite' || activeHistoryVersion !== null;
  const activeTileZoom = getTileZoom(mapView.zoom);
  const regionIndex = useMemo(() => buildUnminedRegionIndex(regionResponse), [regionResponse]);

  const applyMapHistoryUrl = useCallback((versionId: string | null, view: MapView) => {
    const url = new URL(window.location.href);
    if (versionId) {
      setMapHistoryParams(url.searchParams, versionId, view);
    } else {
      clearMapHistoryParams(url.searchParams);
    }
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
  }, []);

  const returnToCurrentMap = useCallback(() => {
    setHistoryVersionId(null);
    setHistoryNotice(null);
    setHistoryShareStatus('');
    setHistoryOverlaysFromCurrentData(false);
    setHistoryTileStatuses({});
    const preferences = historyLayerPreferenceRef.current;
    if (preferences) {
      setBrowseMode(preferences.browseMode);
      setMarkersVisible(preferences.markersVisible);
      setPlayersVisible(preferences.playersVisible);
      setLinearFeaturesVisible(preferences.linearFeaturesVisible);
      historyLayerPreferenceRef.current = null;
    }
    applyMapHistoryUrl(null, mapViewRef.current);
  }, [applyMapHistoryUrl]);

  const handleHistoryTileStatus = useCallback((tileId: string, status: 'loaded' | 'missing') => {
    setHistoryTileStatuses((current) =>
      current[tileId] === status ? current : { ...current, [tileId]: status },
    );
  }, []);

  const selectHistoryVersion = useCallback(
    (versionId: string | null) => {
      if (!versionId) {
        returnToCurrentMap();
        return;
      }

      const version = historyVersions.find(
        (item) => item.id === versionId && item.status === 'active',
      );
      if (!version) {
        return;
      }

      if (historyLayerPreferenceRef.current === null) {
        historyLayerPreferenceRef.current = {
          browseMode,
          markersVisible,
          playersVisible,
          linearFeaturesVisible,
        };
      }

      const clamped = clampViewToHistoryVersion(mapViewRef.current, version, {
        minZoom: mapDefaults.minZoom,
        maxZoom: mapDefaults.maxZoom,
      });
      setHistoryVersionId(version.id);
      setHistoryNotice(clamped.clamped ? 'view-clamped' : null);
      setHistoryShareStatus('');
      setHistoryOverlaysFromCurrentData(false);
      setBrowseMode('satellite');
      setMarkersVisible(false);
      setPlayersVisible(false);
      setLinearFeaturesVisible(false);
      setMapView(clamped.view);
      setHistoryTileStatuses({});
      applyMapHistoryUrl(version.id, clamped.view);
    },
    [
      applyMapHistoryUrl,
      browseMode,
      historyVersions,
      linearFeaturesVisible,
      markersVisible,
      playersVisible,
      returnToCurrentMap,
    ],
  );

  /** 从历史模式切到某个当前地图模式：恢复进入历史前的图层偏好，再应用目标模式。 */
  const leaveHistoryToMode = useCallback(
    (mode: MapBrowseMode) => {
      setHistoryVersionId(null);
      setHistoryNotice(null);
      setHistoryShareStatus('');
      setHistoryOverlaysFromCurrentData(false);
      setHistoryTileStatuses({});
      const preferences = historyLayerPreferenceRef.current;
      if (preferences) {
        setMarkersVisible(preferences.markersVisible);
        setPlayersVisible(preferences.playersVisible);
        setLinearFeaturesVisible(preferences.linearFeaturesVisible);
        historyLayerPreferenceRef.current = null;
      }
      setBrowseMode(mode);
      applyMapHistoryUrl(null, mapViewRef.current);
    },
    [applyMapHistoryUrl],
  );

  const selectMapMode = useCallback(
    (mode: MapBrowseMode | 'history') => {
      if (mode === 'history') {
        if (activeHistoryVersion) return;
        // 默认进入最近一期有日期的历史版本；没有已知日期时退回排序后的第一期。
        const fallback = navigableHistoryVersions.at(-1) ?? sortedHistoryVersions[0];
        if (fallback) selectHistoryVersion(fallback.id);
        return;
      }
      if (activeHistoryVersion) {
        leaveHistoryToMode(mode);
        return;
      }
      setBrowseMode(mode);
    },
    [
      activeHistoryVersion,
      leaveHistoryToMode,
      navigableHistoryVersions,
      selectHistoryVersion,
      sortedHistoryVersions,
    ],
  );

  const shareHistoryView = useCallback(async () => {
    if (!activeHistoryVersion) {
      return;
    }
    const url = buildMapHistoryShareUrl(
      activeHistoryVersion.id,
      mapViewRef.current,
      window.location.origin,
    );
    try {
      await navigator.clipboard.writeText(url);
      setHistoryShareStatus(t('map.history.shareCopied'));
    } catch {
      setHistoryShareStatus(t('map.history.shareFailed'));
    }
  }, [activeHistoryVersion, t]);

  // 分享链接只在首次拿到版本清单后解析一次，避免视图变化时重复套用。
  useEffect(() => {
    if (historyInitializedRef.current || tileResponse === null) {
      return;
    }

    historyInitializedRef.current = true;
    const state = readMapHistoryParams(
      searchParams,
      historyVersions,
      {
        centerX: mapDefaults.centerX,
        centerZ: mapDefaults.centerZ,
        zoom: mapDefaults.defaultZoom,
      },
      { minZoom: mapDefaults.minZoom, maxZoom: mapDefaults.maxZoom },
    );

    if (state.version) {
      historyLayerPreferenceRef.current = {
        browseMode,
        markersVisible,
        playersVisible,
        linearFeaturesVisible,
      };
      setHistoryVersionId(state.version.id);
      setBrowseMode('satellite');
      setMarkersVisible(false);
      setPlayersVisible(false);
      setLinearFeaturesVisible(false);
      setMapView(state.view);
    }
    setHistoryNotice(state.notice);

    if (!state.version && searchParams.get('hv') !== null) {
      // 非法或已下架的版本参数不留在地址栏，避免刷新时反复提示。
      applyMapHistoryUrl(null, mapViewRef.current);
    }
  }, [
    applyMapHistoryUrl,
    browseMode,
    historyVersions,
    linearFeaturesVisible,
    markersVisible,
    playersVisible,
    searchParams,
    tileResponse,
  ]);

  // 历史视图的平移/缩放稳定后同步到地址栏，刷新或复制链接都能复现同一视图。
  useEffect(() => {
    if (!activeHistoryVersion || !mapViewSettled) {
      return;
    }
    applyMapHistoryUrl(activeHistoryVersion.id, mapView);
  }, [activeHistoryVersion, applyMapHistoryUrl, mapView, mapViewSettled]);

  // Alt+← / Alt+→：避开既有方向键平移与 Esc 详情链路。
  useEffect(() => {
    if (!activeHistoryVersion) {
      return;
    }

    const handleHistoryKeyDown = (event: KeyboardEvent) => {
      if (
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.repeat ||
        (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
      ) {
        return;
      }

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }

      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      const adjacent = pickAdjacentHistoryVersion(
        historyVersions,
        activeHistoryVersion.id,
        direction,
      );
      if (!adjacent) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      selectHistoryVersion(adjacent.id);
    };

    window.addEventListener('keydown', handleHistoryKeyDown, true);
    return () => window.removeEventListener('keydown', handleHistoryKeyDown, true);
  }, [activeHistoryVersion, historyVersions, selectHistoryVersion]);

  useEffect(() => {
    setHistoryTileStatuses({});
  }, [activeHistoryVersion?.id, activeTileZoom]);
  const categoryIcons = useMemo(
    () =>
      new Map(
        (categoryResponse?.items ?? []).map((category) => [
          category.id,
          category.iconMapping.defaultIconFileName,
        ]),
      ),
    [categoryResponse],
  );
  const localizedStaticRoutingMarkerSnapshot = useMemo<LocalizedMapMarker[]>(
    () =>
      (markerResponse?.snapshot.markers ?? [])
        .filter((marker) => marker.categoryId !== 'player')
        .map((marker) => ({
          ...marker,
          iconFileName: resolveMarkerDynamicSymbol(marker)
            ? marker.iconFileName
            : resolvePoiIconFileName(
                marker.iconFileName,
                categoryIcons.get(marker.categoryId ?? ''),
              ),
          label: resolveLocalizedLabel(marker.label, marker.localizedLabels, locale),
          sourceLabel: marker.label,
          hasCurrentLanguageLabel:
            locale === 'zh-CN' || Boolean(marker.localizedLabels?.[locale]?.trim()),
        })),
    [categoryIcons, locale, markerResponse],
  );
  const localizedStaticMarkerSnapshot = useMemo(
    () =>
      localizedStaticRoutingMarkerSnapshot.filter(
        (marker) => marker.transitOperationStatus !== 'closed',
      ),
    [localizedStaticRoutingMarkerSnapshot],
  );
  const localizedPlayerMarkerSnapshot = useMemo(
    () =>
      (playerLocationResponse?.snapshot.markers ?? []).map((marker) => ({
        ...marker,
        label: resolveLocalizedLabel(marker.label, marker.localizedLabels, locale),
        sourceLabel: marker.label,
        hasCurrentLanguageLabel: true,
      })),
    [locale, playerLocationResponse],
  );
  const markerSnapshot = useMemo(
    () => [...localizedStaticMarkerSnapshot, ...localizedPlayerMarkerSnapshot],
    [localizedPlayerMarkerSnapshot, localizedStaticMarkerSnapshot],
  );
  const categoryById = useMemo(
    () =>
      new Map(
        (categoryResponse?.items ?? []).map((category) => [
          category.id,
          getMarkerCategoryDisplayName(category.id, t, category.name),
        ]),
      ),
    [categoryResponse, t],
  );
  const localizedTransitOverview = useMemo(
    () => localizeTransitOverview(transitOverview, locale),
    [locale, transitOverview],
  );
  const pointFamilyMarkers = useMemo(
    () =>
      markerSnapshot.filter(
        (marker) => isPointFamilyMarker(marker) && shouldRenderAsPointPoi(marker),
      ),
    [markerSnapshot],
  );
  const pointMarkers = useMemo(
    () => getRepresentativePointMarkers(pointFamilyMarkers),
    [pointFamilyMarkers],
  );
  const staticPointMarkers = useMemo(
    () =>
      getRepresentativePointMarkers(localizedStaticMarkerSnapshot).filter(shouldRenderAsPointPoi),
    [localizedStaticMarkerSnapshot],
  );
  const staticRoutingPointMarkers = useMemo(
    () =>
      getRepresentativePointMarkers(localizedStaticRoutingMarkerSnapshot).filter(
        shouldRenderAsPointPoi,
      ),
    [localizedStaticRoutingMarkerSnapshot],
  );
  const staticEndpointGroupMarkers = useMemo(
    () => localizedStaticMarkerSnapshot.filter(isEndpointGroupMarker),
    [localizedStaticMarkerSnapshot],
  );
  const staticShapeMarkers = useMemo(
    () => localizedStaticMarkerSnapshot.filter(isShapeMarker),
    [localizedStaticMarkerSnapshot],
  );
  const routeTraversalBarriers = useMemo(
    () =>
      localizedStaticRoutingMarkerSnapshot.flatMap((marker): RouteTraversalBarrier[] => {
        const explicitBarrier = marker.spatial?.traversalBarrier;
        const waterCategory = marker.categoryId?.trim().toLowerCase() === 'water';
        if (
          !isRegionMarker(marker) ||
          (!waterCategory && explicitBarrier?.kind !== 'blocked_area')
        ) {
          return [];
        }
        return [
          {
            blockedModes: explicitBarrier?.blockedModes?.length
              ? explicitBarrier.blockedModes
              : ['walk', 'taxi', 'bus', 'coach'],
            geometry: marker.geometry,
            id: marker.id,
          },
        ];
      }),
    [localizedStaticRoutingMarkerSnapshot],
  );
  const endpointGroupMarkers = useMemo(
    () => markerSnapshot.filter(isEndpointGroupMarker),
    [markerSnapshot],
  );
  const shapeMarkers = staticShapeMarkers;
  const transitLineMarkers = useMemo(
    () => markerSnapshot.filter(isTransitLineMarker),
    [markerSnapshot],
  );
  const sharedMarkerFocusKey = useMemo(() => readMapSharedFocusKey(searchParams), [searchParams]);
  const sharedRoutePlan = useMemo(() => readMapSharedRoutePlan(searchParams), [searchParams]);
  const sharedCoordinateFocus = useMemo(
    () => readMapSharedCoordinateFocus(searchParams),
    [searchParams],
  );
  const centerableMarkers = useMemo(
    () => markerSnapshot.filter(isCenterableMarker),
    [markerSnapshot],
  );
  const mapPlaceRelationIndex = useMemo(
    () => buildMapPlaceRelationIndex(localizedStaticMarkerSnapshot.filter(isCenterableMarker)),
    [localizedStaticMarkerSnapshot],
  );
  const canonicalCenterableMarkers = useMemo(
    () => dedupeEquivalentMapPlaceMarkers(centerableMarkers, mapPlaceRelationIndex),
    [centerableMarkers, mapPlaceRelationIndex],
  );
  const currentAccountLocationMarker = useMemo(
    () => pointMarkers.find((marker) => marker.playerLocation?.isCurrentAccount),
    [pointMarkers],
  );
  const preferredCurrentLocation = useMemo<[number, number]>(
    () =>
      currentAccountLocationMarker?.geometry.coordinates ?? [
        mapDefaults.centerX,
        mapDefaults.centerZ,
      ],
    [currentAccountLocationMarker],
  );
  const currentLocationLabel = useMemo(
    () =>
      currentAccountLocationMarker
        ? t('map.location.currentAccount', {
            name:
              currentAccountLocationMarker.playerLocation?.serverAccountName ??
              currentAccountLocationMarker.label,
          })
        : t('map.route.defaultView'),
    [currentAccountLocationMarker, t],
  );
  /** 3D 视图里的「白边蓝点」当前位置标记（与 2D `.map-guide-marker-dot` 保持一致）。 */
  const map3dCurrentLocation = useMemo(
    () => ({
      x: preferredCurrentLocation[0],
      z: preferredCurrentLocation[1],
      label: currentLocationLabel,
    }),
    [currentLocationLabel, preferredCurrentLocation],
  );
  useEffect(() => {
    if (
      !currentAccountLocationMarker ||
      appliedDefaultCurrentAccountLocationIdRef.current === currentAccountLocationMarker.id ||
      viewportSize.width <= 0 ||
      viewportSize.height <= 0
    ) {
      return;
    }

    appliedDefaultCurrentAccountLocationIdRef.current = currentAccountLocationMarker.id;
    if (
      focusedMarkerId ||
      routePlanDraft ||
      sharedCoordinateFocus ||
      sharedMarkerFocusKey ||
      luckyRequest ||
      sharedRoutePlan
    ) {
      return;
    }

    setMapView((current) =>
      fitCoordinatesToMapView(
        [preferredCurrentLocation],
        { ...current, zoom: mapDefaults.defaultZoom },
        viewportSize,
        0,
        effectiveMapVisibleRect,
      ),
    );
  }, [
    currentAccountLocationMarker,
    effectiveMapVisibleRect,
    focusedMarkerId,
    preferredCurrentLocation,
    routePlanDraft,
    sharedCoordinateFocus,
    sharedMarkerFocusKey,
    sharedRoutePlan,
    viewportSize,
  ]);
  const routeEndpointCandidates = useMemo(() => {
    if (!editingRouteEndpoint) {
      return [];
    }

    const query = routeEndpointQuery.trim();
    const source = query
      ? filterMarkers(canonicalCenterableMarkers, query)
      : [...canonicalCenterableMarkers].sort(
          (left, right) =>
            getMarkerDistanceToCoordinates(left, [mapView.centerX, mapView.centerZ]) -
            getMarkerDistanceToCoordinates(right, [mapView.centerX, mapView.centerZ]),
        );

    return source;
  }, [
    canonicalCenterableMarkers,
    editingRouteEndpoint,
    mapView.centerX,
    mapView.centerZ,
    routeEndpointQuery,
  ]);
  const filteredPointFamilyMarkers = useMemo(
    () => filterMarkers(pointFamilyMarkers, markerQuery),
    [markerQuery, pointFamilyMarkers],
  );
  const filteredEndpointGroupMarkers = useMemo(
    () => filterMarkers(endpointGroupMarkers, markerQuery),
    [endpointGroupMarkers, markerQuery],
  );
  const filteredTransitLineMarkers = useMemo(
    () => filterMarkers(transitLineMarkers, markerQuery),
    [markerQuery, transitLineMarkers],
  );
  const filteredShapeMarkers = useMemo(
    () => filterMarkers(shapeMarkers, markerQuery),
    [markerQuery, shapeMarkers],
  );
  const focusedMarker = useMemo(
    () => markerSnapshot.find((marker) => marker.id === focusedMarkerId),
    [focusedMarkerId, markerSnapshot],
  );
  // 移动端以浮层方式展开侧栏面板：按实际渲染优先级判断（路书 > POI 详情 > 结果列表），
  // 避免路书折叠时仍被残留的 POI 选中态误判为展开。
  const sidebarPanelExpanded = routePlanDraft
    ? !routePlanCollapsed
    : focusedMarker && isCenterableMarker(focusedMarker)
      ? !poiDetailCollapsed
      : markerListExpanded;
  useEffect(() => {
    publishMapSidebarOverlayChanged({ visible: sidebarPanelExpanded });
  }, [sidebarPanelExpanded]);
  useEffect(
    () => () => {
      publishMapSidebarOverlayChanged({ visible: false });
    },
    [],
  );
  const focusedMarkerIsPlayer = Boolean(focusedMarker?.playerLocation);
  const focusedTransitLineMarker = useMemo(
    () => transitLineMarkers.find((marker) => marker.id === focusedMarkerId),
    [focusedMarkerId, transitLineMarkers],
  );
  const transitLineLookup = useMemo(
    () => buildTransitLineLookup(localizedTransitOverview),
    [localizedTransitOverview],
  );
  const stationConnectionIndex = useMemo(
    () => buildStationConnectionIndex(localizedTransitOverview, t, pointMarkers),
    [localizedTransitOverview, pointMarkers, t],
  );
  const focusedTransitLine = focusedTransitLineMarker
    ? findTransitLineByMarker(focusedTransitLineMarker, transitLineLookup)
    : undefined;
  const focusedTransitLineDirection =
    focusedTransitLine && transitLineDirectionSelection?.lineId === focusedTransitLine.id
      ? transitLineDirectionSelection.direction
      : 'forward';
  /**
   * 3D 线路聚焦的停站清单：直接取线路详情的 stationStops（含明确停靠 POI 绑定），
   * 让 3D 沿途车站与详情面板的站序一致，而不是按 24 格距离猜附近站点。
   */
  const map3dFocusedTransitLineInfo = useMemo<Map3DFocusedTransitLineInfo | null>(() => {
    if (!focusedTransitLine) return null;
    const stationMarkerIds = new Set<string>();
    for (const stop of focusedTransitLine.stationStops ?? []) {
      for (const ref of stop.stopLocationRefs ?? []) stationMarkerIds.add(ref.markerId);
      for (const markerId of stop.stationMarkerIds ?? []) stationMarkerIds.add(markerId);
    }
    const stationNames = [
      ...(focusedTransitLine.stationStops ?? []).map((stop) => stop.stationName),
      ...focusedTransitLine.stationNames,
    ].filter(Boolean);
    return {
      mode: focusedTransitLine.mode,
      stationNames,
      stationMarkerIds: [...stationMarkerIds],
    };
  }, [focusedTransitLine]);
  /** 未开通/已关闭线路不开放导航入口：优先用标记上的线路级状态，详情加载前也能拦住。 */
  const focusedLineNotNavigable =
    focusedMarker?.transitOperationStatus === 'planned' ||
    focusedMarker?.transitOperationStatus === 'closed' ||
    focusedTransitLine?.operationStatus === 'planned' ||
    focusedTransitLine?.operationStatus === 'closed';
  const metroTransitLineMarkers = useMemo(
    () =>
      transitLineMarkers.filter(
        (marker) => findTransitLineByMarker(marker, transitLineLookup)?.mode === 'metro',
      ),
    [transitLineLookup, transitLineMarkers],
  );
  const focusedPointMarker = useMemo(
    () => pointFamilyMarkers.find((marker) => marker.id === focusedMarkerId),
    [focusedMarkerId, pointFamilyMarkers],
  );

  // 把地图当前查看的线路/地点交给问一问，回答“这条线/这里”时才能用上真实上下文。
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const highlights: Parameters<typeof publishAssistantPageContext>[0]['highlights'] = [];
    if (focusedTransitLine) {
      highlights.push({
        kind: 'line',
        title: focusedTransitLine.name,
        detail: [
          focusedTransitLine.firstStationName && focusedTransitLine.lastStationName
            ? `${focusedTransitLine.firstStationName} → ${focusedTransitLine.lastStationName}`
            : undefined,
          (focusedTransitLine.stationCount ?? 0) > 0
            ? `共 ${focusedTransitLine.stationCount} 站`
            : undefined,
        ]
          .filter(Boolean)
          .join(' · '),
        href: `/map?line=${encodeURIComponent(focusedTransitLine.id)}`,
      });
    } else if (focusedMarker && isCenterableMarker(focusedMarker)) {
      const label =
        locale === 'zh-CN'
          ? focusedMarker.label
          : (focusedMarker.localizedLabels?.[locale] ?? focusedMarker.label);
      highlights.push({
        kind: 'marker',
        title: label,
        detail: [focusedMarker.categoryId, focusedMarker.address].filter(Boolean).join(' · '),
        href: `/map?marker=${encodeURIComponent(focusedMarker.id)}`,
      });
    }

    const trimmedMarkerQuery = markerQuery.trim();
    if (trimmedMarkerQuery) {
      highlights.push({ kind: 'search', title: trimmedMarkerQuery });
    }

    publishAssistantPageContext({ pathname: window.location.pathname, highlights });
  }, [focusedMarker, focusedTransitLine, locale, markerQuery]);

  const centerableMarkerById = useMemo(
    () => new Map(centerableMarkers.map((marker) => [marker.id, marker])),
    [centerableMarkers],
  );
  const nearbySearchRegion = useMemo(() => {
    if (!nearbySearchCenter) {
      return undefined;
    }
    const marker = centerableMarkerById.get(nearbySearchCenter.markerId);
    return marker && isRegionMarker(marker) ? marker : undefined;
  }, [centerableMarkerById, nearbySearchCenter]);
  const focusedBoundRegions = useMemo(
    () =>
      focusedMarker?.boundRegionMarkerIds?.flatMap((id) => {
        const marker = centerableMarkerById.get(id);
        return marker ? [marker] : [];
      }) ?? [],
    [centerableMarkerById, focusedMarker],
  );
  const secondaryPoiIndex = useMemo(
    () =>
      buildSecondaryPoiIndex(
        staticPointMarkers,
        [...staticPointMarkers, ...staticShapeMarkers],
        mapPlaceRelationIndex,
      ),
    [mapPlaceRelationIndex, staticPointMarkers, staticShapeMarkers],
  );
  const secondaryPoiParentIndex = useMemo(
    () =>
      buildSecondaryPoiParentIndex(
        staticPointMarkers,
        [...staticPointMarkers, ...staticShapeMarkers],
        mapPlaceRelationIndex,
      ),
    [mapPlaceRelationIndex, staticPointMarkers, staticShapeMarkers],
  );
  const representativePoiIds = useMemo(
    () => new Set(secondaryPoiIndex.keys()),
    [secondaryPoiIndex],
  );
  const focusedSecondaryPois =
    focusedMarker && isCenterableMarker(focusedMarker)
      ? (secondaryPoiIndex.get(focusedMarker.id) ?? [])
      : [];
  const focusedParentPoi = focusedPointMarker
    ? secondaryPoiParentIndex.get(focusedPointMarker.id)
    : undefined;
  const focusedSecondaryPoiCategoryOptions = useMemo(
    () =>
      Array.from(
        new Set(
          focusedSecondaryPois
            .map((link) => link.marker.categoryId)
            .filter((categoryId): categoryId is string => Boolean(categoryId)),
        ),
      ).sort((left, right) =>
        (categoryById.get(left) ?? left).localeCompare(categoryById.get(right) ?? right, 'zh-CN'),
      ),
    [categoryById, focusedSecondaryPois],
  );
  const focusedSecondaryPoiFloorOptions = useMemo(
    () =>
      Array.from(
        new Set(
          focusedSecondaryPois
            .map((link) => link.marker.floorLabel)
            .filter((floorLabel): floorLabel is string => Boolean(floorLabel)),
        ),
      ).sort((left, right) => left.localeCompare(right, 'zh-CN', { numeric: true })),
    [focusedSecondaryPois],
  );
  const filteredFocusedSecondaryPois = useMemo(() => {
    const keyword = normalizeMarkerSearchText(secondaryPoiKeyword);
    return focusedSecondaryPois.filter(
      (link) =>
        (secondaryPoiCategoryFilter === 'all' ||
          link.marker.categoryId === secondaryPoiCategoryFilter) &&
        (secondaryPoiFloorFilter === 'all' || link.marker.floorLabel === secondaryPoiFloorFilter) &&
        (!keyword ||
          normalizeMarkerSearchText(
            [
              link.childLabel,
              buildMapMarkerSearchText(link.marker),
              link.marker.categoryId ? categoryById.get(link.marker.categoryId) : '',
            ].join(' '),
          ).includes(keyword)),
    );
  }, [
    categoryById,
    focusedSecondaryPois,
    secondaryPoiCategoryFilter,
    secondaryPoiFloorFilter,
    secondaryPoiKeyword,
  ]);
  const focusedSecondaryPoiGroups = useMemo(
    () => groupSecondaryPois(filteredFocusedSecondaryPois, categoryById, t),
    [categoryById, filteredFocusedSecondaryPois, t],
  );
  const focusedTransitStationMarkers = useMemo(
    () =>
      focusedTransitLine
        ? findTransitLineStationMarkers(pointMarkers, focusedTransitLine, stationConnectionIndex)
        : [],
    [focusedTransitLine, pointMarkers, stationConnectionIndex],
  );
  const pointOverlaySource = useMemo(() => {
    if (editingRouteEndpoint) {
      return routeEndpointQuery.trim()
        ? filterMarkers(pointFamilyMarkers, routeEndpointQuery)
        : pointFamilyMarkers;
    }
    if (!focusedMarker) {
      return filteredPointFamilyMarkers;
    }
    if (focusedPointMarker) {
      return dedupeMarkersById([
        focusedPointMarker,
        ...focusedSecondaryPois.map((link) => link.marker),
      ]);
    }
    if (focusedSecondaryPois.length > 0) {
      return dedupeMarkersById(focusedSecondaryPois.map((link) => link.marker));
    }
    return focusedTransitStationMarkers;
  }, [
    editingRouteEndpoint,
    filteredPointFamilyMarkers,
    focusedMarker,
    focusedPointMarker,
    focusedSecondaryPois,
    focusedTransitStationMarkers,
    pointFamilyMarkers,
    routeEndpointQuery,
  ]);
  const markerListCategoryOptions = useMemo(() => {
    const availableCategoryIds = new Set(
      [...pointFamilyMarkers, ...endpointGroupMarkers, ...shapeMarkers, ...transitLineMarkers]
        .map((marker) => marker.categoryId)
        .filter((categoryId): categoryId is string => Boolean(categoryId)),
    );
    const configuredCategories =
      categoryResponse?.items
        .filter((category) => availableCategoryIds.has(category.id))
        .map((category) => ({
          ...category,
          name: getMarkerCategoryDisplayName(category.id, t, category.name),
        }))
        .sort(
          (left, right) =>
            left.sortOrder - right.sortOrder || left.name.localeCompare(right.name, 'zh-CN'),
        ) ?? [];
    const configuredCategoryIds = new Set(configuredCategories.map((category) => category.id));
    const inferredCategories = Array.from(availableCategoryIds)
      .filter((categoryId) => !configuredCategoryIds.has(categoryId))
      .map((categoryId) => ({
        id: categoryId,
        name: getMarkerCategoryDisplayName(categoryId, t),
      }))
      .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
    const playerCategory = [...configuredCategories, ...inferredCategories].find(
      (category) => category.id === 'player',
    );
    const otherConfiguredCategories = configuredCategories.filter(
      (category) => category.id !== 'player',
    );
    const otherInferredCategories = inferredCategories.filter(
      (category) => category.id !== 'player',
    );

    return [
      { id: 'all', name: t('map.category.all') },
      ...(playerCategory ? [playerCategory] : []),
      { id: favoriteMarkerCategoryId, name: t('map.category.favorites') },
      ...otherConfiguredCategories,
      ...otherInferredCategories,
    ];
  }, [
    categoryResponse,
    endpointGroupMarkers,
    pointFamilyMarkers,
    shapeMarkers,
    t,
    transitLineMarkers,
  ]);
  const playerMarkerCounts = useMemo(
    () =>
      pointMarkers.reduce(
        (counts, marker) => {
          if (!marker.playerLocation) {
            return counts;
          }

          counts.total += 1;
          if (marker.playerLocation.presence === 'online') {
            counts.online += 1;
          }
          return counts;
        },
        { online: 0, total: 0 },
      ),
    [pointMarkers],
  );
  const nearbyLinearProjectionIndex = useMemo(() => {
    const index = new Map<string, CoordinateChainProjection>();
    if (nearbySearchCenter?.kind !== 'linear' || !nearbySearchCenter.chain) {
      return index;
    }

    for (const marker of [...shapeMarkers, ...pointFamilyMarkers]) {
      if (marker.id === nearbySearchCenter.markerId) {
        continue;
      }
      const center = getMarkerCenter(marker);
      if (!center) {
        continue;
      }
      const projection = findCoordinateChainProjection(center, nearbySearchCenter.chain);
      if (projection) {
        index.set(marker.id, projection);
      }
    }

    return index;
  }, [nearbySearchCenter, pointFamilyMarkers, shapeMarkers]);
  const nearbyLinearRangeTrace = useMemo<ProjectedNearbyRangeTrace | undefined>(() => {
    const chain = nearbySearchCenter?.chain;
    if (
      nearbySearchCenter?.kind !== 'linear' ||
      !chain ||
      chain.length < 2 ||
      viewportSize.width <= 0 ||
      viewportSize.height <= 0
    ) {
      return undefined;
    }

    const rangeStart = Math.min(nearbyLinearRange[0], nearbyLinearRange[1]);
    const rangeEnd = Math.max(nearbyLinearRange[0], nearbyLinearRange[1]);
    if (rangeEnd - rangeStart < 0.01) {
      return undefined;
    }

    const coordinates = sliceCoordinateChainByMileage(chain, rangeStart, rangeEnd);
    if (coordinates.length < 2) {
      return undefined;
    }
    const projection = buildTraceProjection(coordinates, mapView, viewportSize);
    if (!projection) {
      return undefined;
    }

    const scale = getScale(mapView.zoom);
    const projectPoint = ([x, z]: [number, number]) => ({
      left: viewportSize.width / 2 + (x - mapView.centerX) * scale - projection.left,
      top: viewportSize.height / 2 + (z - mapView.centerZ) * scale - projection.top,
    });
    const startPoint = projectPoint(coordinates[0]!);
    const endPoint = projectPoint(coordinates[coordinates.length - 1]!);

    return {
      ...projection,
      startLeft: startPoint.left,
      startTop: startPoint.top,
      endLeft: endPoint.left,
      endTop: endPoint.top,
    };
  }, [mapView, nearbyLinearRange, nearbySearchCenter, viewportSize]);
  const sidebarMarkers = useMemo(() => {
    const queryMode = Boolean(markerQuery.trim());
    const nearbyMode = !queryMode && nearbySearchCenter;
    const nearbyLinearMode = Boolean(nearbyMode && nearbySearchCenter?.kind === 'linear');
    const source = queryMode
      ? [
          ...filteredTransitLineMarkers,
          ...filteredEndpointGroupMarkers,
          ...filteredShapeMarkers,
          ...filteredPointFamilyMarkers,
        ]
      : nearbyMode
        ? (nearbyLinearMode
            ? [...shapeMarkers, ...pointFamilyMarkers]
            : [...endpointGroupMarkers, ...shapeMarkers, ...pointFamilyMarkers]
          ).filter((marker) => marker.id !== nearbySearchCenter.markerId)
        : [...endpointGroupMarkers, ...shapeMarkers, ...pointFamilyMarkers];
    const dedupedSource = dedupeEquivalentMapPlaceMarkers(source, mapPlaceRelationIndex);
    const categoryFiltered =
      markerListCategoryId === 'all'
        ? dedupedSource
        : markerListCategoryId === favoriteMarkerCategoryId
          ? dedupedSource.filter((marker) => favoriteMarkerIds.has(marker.id))
          : dedupedSource.filter((marker) => marker.categoryId === markerListCategoryId);
    const nearbyScopeFiltered =
      nearbyMode && nearbySearchRegion
        ? categoryFiltered.filter(
            (marker) =>
              isMarkerInsideRegion(marker, nearbySearchRegion.geometry) ===
              (nearbySearchScope === 'inside'),
          )
        : categoryFiltered;
    // 玩家栏先排在线玩家，再排离线玩家；其他分类保持原有排序。
    const presenceRank = (marker: CenterableMarker) => {
      if (markerListCategoryId !== 'player') {
        return 0;
      }
      if (marker.playerLocation?.presence === 'online') {
        return 0;
      }
      return marker.playerLocation?.presence === 'offline' ? 1 : 2;
    };

    if (queryMode) {
      return nearbyScopeFiltered
        .map((marker) => ({
          marker,
          matchPriority: getMapMarkerSearchMatchPriority(marker, markerQuery),
          distance: getMarkerDistanceToMapCenter(marker, mapView),
        }))
        .sort(
          (left, right) =>
            left.matchPriority - right.matchPriority ||
            presenceRank(left.marker) - presenceRank(right.marker) ||
            left.distance - right.distance,
        )
        .map(({ marker }) => marker)
        .slice(0, 12);
    }

    if (nearbyMode) {
      if (nearbyLinearMode && nearbySearchCenter.chain) {
        const rangeStart = Math.min(nearbyLinearRange[0], nearbyLinearRange[1]);
        const rangeEnd = Math.max(nearbyLinearRange[0], nearbyLinearRange[1]);
        return nearbyScopeFiltered
          .map((marker) => ({
            marker,
            projection: nearbyLinearProjectionIndex.get(marker.id),
          }))
          .filter(
            (entry): entry is { marker: CenterableMarker; projection: CoordinateChainProjection } =>
              Boolean(
                entry.projection &&
                entry.projection.distance <= nearbyLinearCorridorDistance &&
                entry.projection.mileage >= rangeStart &&
                entry.projection.mileage <= rangeEnd,
              ),
          )
          .sort(
            (left, right) =>
              presenceRank(left.marker) - presenceRank(right.marker) ||
              left.projection.mileage - right.projection.mileage,
          )
          .map(({ marker }) => marker)
          .slice(0, nearbyLinearResultLimit);
      }

      return nearbyScopeFiltered
        .map((marker) => ({
          marker,
          distance: getMarkerDistanceToCoordinates(marker, nearbySearchCenter.coordinates),
        }))
        .sort(
          (left, right) =>
            presenceRank(left.marker) - presenceRank(right.marker) ||
            left.distance - right.distance,
        )
        .map(({ marker }) => marker)
        .slice(0, 12);
    }

    return nearbyScopeFiltered
      .map((marker) => ({
        marker,
        distance: getMarkerDistanceToMapCenter(marker, mapView),
      }))
      .sort(
        (left, right) =>
          presenceRank(left.marker) - presenceRank(right.marker) || left.distance - right.distance,
      )
      .map(({ marker }) => marker)
      .slice(0, 8);
  }, [
    endpointGroupMarkers,
    filteredEndpointGroupMarkers,
    filteredPointFamilyMarkers,
    filteredShapeMarkers,
    filteredTransitLineMarkers,
    favoriteMarkerIds,
    mapView,
    markerListCategoryId,
    markerQuery,
    mapPlaceRelationIndex,
    nearbyLinearProjectionIndex,
    nearbyLinearRange,
    nearbySearchCenter,
    nearbySearchRegion,
    nearbySearchScope,
    pointFamilyMarkers,
    shapeMarkers,
  ]);

  useEffect(() => {
    const categoryStillAvailable = markerListCategoryOptions.some(
      (category) => category.id === markerListCategoryId,
    );
    if (!categoryStillAvailable) {
      setMarkerListCategoryId('all');
    }
  }, [markerListCategoryId, markerListCategoryOptions]);

  useEffect(() => {
    if (searchParams.get('category') !== 'player') {
      return;
    }

    if (!markerListCategoryOptions.some((category) => category.id === 'player')) {
      return;
    }

    setMarkerListCategoryId('player');
    setMarkerListExpanded(true);
    setPlayersVisible(true);
  }, [markerListCategoryOptions, searchParams]);

  const routePlanNowAnchor = routePlanDraft?.originId ?? routePlanDraft?.originLabel ?? '';
  const routePlanTimeContext = useMemo<RoutePlanTimeContext>(() => {
    const nowMinutes = normalizeServiceDayMinutes(getBeijingClockMinutes());
    const requested = clockToServiceDayMinutes(routePlanTimeValue || undefined);
    return routePlanTimeMode === 'arrival'
      ? { mode: 'arrival', minutes: requested ?? nowMinutes + 60, nowMinutes }
      : { mode: 'departure', minutes: requested ?? nowMinutes, nowMinutes };
    // 起点变化时刷新“现在”，避免长时间停留后仍按旧时刻规划。
  }, [routePlanNowAnchor, routePlanTimeMode, routePlanTimeValue]);
  const routePlanAwaitingEndpoints = Boolean(routePlanDraft?.awaitingEndpoints);
  const routePlanCalculationKey =
    routePlanDraft && !routePlanAwaitingEndpoints
      ? buildRoutePlanCalculationKey(routePlanDraft, routeTransportModes, routePlanTimeContext)
      : null;
  const routePlanHasTwoLinearEndpoints =
    Boolean(routePlanDraft?.originId && routePlanDraft?.destinationId) &&
    isLinearDetailMarkerId(routePlanDraft?.originId, centerableMarkerById) &&
    isLinearDetailMarkerId(routePlanDraft?.destinationId, centerableMarkerById);
  // 把地图快捷键的“可用条件”同步给快捷键面板：面板只在真正可用时列 F/N、Shift+Enter 等。
  useEffect(() => {
    const canUseFocusedMarker = Boolean(
      !routePlanDraft && focusedMarker && isCenterableMarker(focusedMarker),
    );
    // 收藏 / 附近搜索还会被分享、投稿弹窗和图层面板挡住。
    const markerActionsAvailable =
      canUseFocusedMarker && !shareTarget && !poiSubmitDialogOpen && !layerPanelOpen;
    publishMapShortcutContextChanged({
      canPlanFocusedMarker: canUseFocusedMarker,
      canSwapRouteEndpoints: Boolean(routePlanDraft) && !routePlanHasTwoLinearEndpoints,
      canFocusSearch: !routePlanDraft && !focusedMarker,
      canToggleFavorite: markerActionsAvailable,
      canSearchNearby: markerActionsAvailable,
      canSwitchHistory: Boolean(
        activeHistoryVersion && (previousHistoryVersion || nextHistoryVersion),
      ),
    });
  }, [
    activeHistoryVersion,
    focusedMarker,
    layerPanelOpen,
    nextHistoryVersion,
    poiSubmitDialogOpen,
    previousHistoryVersion,
    routePlanDraft,
    routePlanHasTwoLinearEndpoints,
    shareTarget,
  ]);
  const currentRoutePlanOptions = useMemo(
    () =>
      routePlanCalculationKey && routePlanOptionsKey === routePlanCalculationKey
        ? selectRoutePlanOptions(
            routePlanOptions,
            routeTransportModes,
            getRouteOptionLimit(routeTransportModes),
            routePlanSortMode,
          )
        : [],
    [
      routePlanCalculationKey,
      routePlanOptions,
      routePlanOptionsKey,
      routePlanSortMode,
      routeTransportModes,
    ],
  );

  useEffect(() => {
    mapVisibleRectRef.current = effectiveMapVisibleRect;
  }, [effectiveMapVisibleRect]);
  const currentRoutePlanStatus: RoutePlanStatus = routePlanAwaitingEndpoints
    ? 'idle'
    : routePlanDraft && routePlanOptionsKey !== routePlanCalculationKey
      ? 'loading'
      : routePlanStatus;
  const selectedRouteOption =
    currentRoutePlanOptions.find((option) => option.id === selectedRouteOptionId) ??
    currentRoutePlanOptions[0];
  const routeResultActive = Boolean(routePlanDraft && selectedRouteOption && !editingRouteEndpoint);
  const routeOverlayVisibility = useMemo(
    () => buildRouteOverlayVisibility(selectedRouteOption, routePlanDraft, routeResultActive),
    [routePlanDraft, routeResultActive, selectedRouteOption],
  );
  const routeResultMarkerIds = routeOverlayVisibility?.markerIds;
  const pointProjectionSource = useMemo(() => {
    const nonPlayerSource = pointOverlaySource.filter((marker) => !marker.playerLocation);
    const baseSource =
      focusedMarker && !focusedMarkerIsPlayer
        ? nonPlayerSource
        : markersVisible
          ? nonPlayerSource
          : [];
    const playerSource = pointMarkers.filter((marker) => marker.playerLocation);
    const visiblePlayerSource = playersVisible ? playerSource : [];
    if (!routeResultMarkerIds) {
      return dedupeMarkersById([...baseSource, ...visiblePlayerSource]);
    }

    const routeMarkers = pointFamilyMarkers.filter(
      (marker) => routeResultMarkerIds.has(marker.id) && (playersVisible || !marker.playerLocation),
    );
    return dedupeMarkersById([...baseSource, ...visiblePlayerSource, ...routeMarkers]);
  }, [
    focusedMarker,
    focusedMarkerIsPlayer,
    markersVisible,
    playersVisible,
    pointFamilyMarkers,
    pointMarkers,
    pointOverlaySource,
    routeResultMarkerIds,
  ]);
  const pointRenderProjectionSource = useMemo(
    () => expandPointFamilyMarkers(pointProjectionSource),
    [pointProjectionSource],
  );
  const rawProjectedMarkers = useMemo(() => {
    const projected = projectPointMarkers(
      pointRenderProjectionSource,
      mapView,
      viewportSize,
      markerIconBaseUrl,
      focusedMarkerId,
      browseMode,
      representativePoiIds,
      {
        forceLabelMarkerIds: routeOverlayVisibility?.forceLabelMarkerIds,
        suppressLabelMarkerIds: routeOverlayVisibility?.suppressLabelMarkerIds,
      },
    );
    if (routeResultMarkerIds) {
      return projected;
    }

    const playerMarkers = projected.filter((marker) => marker.isPlayer);
    const nonPlayerMarkers = projected
      .filter((marker) => !marker.isPlayer)
      .sort(
        (left, right) =>
          Number(right.showLabel) - Number(left.showLabel) || right.priority - left.priority,
      )
      .slice(0, 220);
    return [...nonPlayerMarkers, ...playerMarkers];
  }, [
    browseMode,
    focusedMarkerId,
    markerQuery,
    markersVisible,
    pointProjectionSource,
    pointRenderProjectionSource,
    representativePoiIds,
    mapView,
    markerIconBaseUrl,
    routeResultMarkerIds,
    routeOverlayVisibility,
    viewportSize,
  ]);
  const linearOverlaySource = useMemo(() => {
    const effectiveFocusedMarker = editingRouteEndpoint ? undefined : focusedMarker;
    if (!linearFeaturesVisible && !effectiveFocusedMarker) {
      return [];
    }

    const activeQuery = editingRouteEndpoint ? routeEndpointQuery : markerQuery;
    const queryMatched = activeQuery.trim()
      ? [
          ...filterMarkers(endpointGroupMarkers, activeQuery),
          ...filterMarkers(transitLineMarkers, activeQuery),
        ]
      : [];
    const focusedLinearMarker =
      !editingRouteEndpoint && focusedMarkerId
        ? [...endpointGroupMarkers, ...transitLineMarkers].find(
            (marker) => marker.id === focusedMarkerId,
          )
        : undefined;
    const roadLabelSource =
      effectiveFocusedMarker || browseMode === 'traffic'
        ? []
        : endpointGroupMarkers.filter(
            (marker) =>
              Boolean(getRoadMarkerKind(marker)) &&
              linearMarkerIntersectsViewport(marker, mapView, viewportSize),
          );
    const combined = focusedLinearMarker
      ? [focusedLinearMarker]
      : [...queryMatched, ...roadLabelSource];

    return dedupeMarkersById(combined).filter((marker) => marker.geometry.coordinates.length > 0);
  }, [
    browseMode,
    editingRouteEndpoint,
    endpointGroupMarkers,
    focusedMarker,
    focusedMarkerId,
    linearFeaturesVisible,
    mapView,
    markerQuery,
    routeEndpointQuery,
    transitLineMarkers,
    viewportSize,
  ]);
  const rawProjectedLinearPois = useMemo(
    () =>
      projectLinearPoiMarkers(linearOverlaySource, mapView, viewportSize, {
        focusedMarkerId,
        hideRoadEndpoints: true,
        iconBaseUrl: markerIconBaseUrl,
      }),
    [focusedMarkerId, linearOverlaySource, mapView, markerIconBaseUrl, viewportSize],
  );
  const shapePerspectiveActive = extrusionLayerVisible;
  // 2.5D 视图已移除：体块统一由 3D 视图渲染。
  // 支持 WebGL 的设备：2D 视图也由 3D 渲染器绘制（俯仰 90°、体块拍平）；不支持时退回 2D DOM 图层。
  const [webglRenderAvailable, setWebglRenderAvailable] = useState(false);
  useEffect(() => {
    setWebglRenderAvailable(supportsWebglRendering());
  }, []);
  // 真 3D 透视视图：右侧操作条 3D 按钮在 3D 透视与平视 2D 之间切换。
  const [map3dSuppressed, setMap3dSuppressed] = useState(false);
  const map3dParam = searchParams.get('map3d');
  const map3dRequested = map3dEnabled || map3dParam === '1';
  const map3dActive = map3dRequested && !map3dSuppressed && !historyLocks2D;
  /** 3D 取景安全区：扣除侧栏/浮层占据的屏幕空间。 */
  const map3dSafeInset = useMemo(
    () => ({
      left: Math.max(0, effectiveMapVisibleRect.left),
      right: Math.max(0, viewportSize.width - effectiveMapVisibleRect.right),
      top: Math.max(0, effectiveMapVisibleRect.top),
      bottom: Math.max(0, viewportSize.height - effectiveMapVisibleRect.bottom),
    }),
    [effectiveMapVisibleRect, viewportSize],
  );
  /** 3D 渲染器常驻挂载（平视 2D 也由它渲染），因此不再做挂载/退场切换。 */
  const map3dMounted = webglRenderAvailable;
  // 设施快照独立加载，不让可选图层阻塞底图或 POI，也不在 2D / 历史模式预取。
  useEffect(() => {
    if (!map3dMounted || !map3dActive || !mapSpatialProfile?.worldId) {
      setSignageResponse(null);
      return;
    }
    let pending: AbortController | undefined;
    const refresh = () => {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      setSignageResponse(null);
      void fetch(appPath('/api/map/signage'), { cache: 'no-store', signal: controller.signal })
        .then(async (response) =>
          response.ok ? ((await response.json()) as MapSignageResponse) : null,
        )
        .then((data) => {
          if (
            !controller.signal.aborted &&
            Array.isArray(data?.snapshot?.placements) &&
            Array.isArray(data?.snapshot?.assets)
          )
            setSignageResponse(data);
        })
        .catch(() => undefined);
    };
    const unsubscribe = subscribeAdminDataChanged('map-signage', refresh);
    refresh();
    return () => {
      unsubscribe();
      pending?.abort();
    };
  }, [map3dMounted, map3dActive, mapSpatialProfile?.worldId, exploreReload]);
  // 测量工具暂只支持俯视 2D（3D 渲染器的平视模式）；切到 3D 透视时自动退出测量。
  useEffect(() => {
    if (map3dActive && measureMode) {
      setMeasureMode(null);
      setMeasurePoints([]);
      setMeasureLocked(false);
      setMeasureNotice('');
    }
  }, [map3dActive, measureMode]);
  // 历史模式未勾选当前数据叠加层时强制退出 3D（按钮同时禁用，避免反复切换）。
  useEffect(() => {
    if (!historyLocks2D) return;
    setMap3dEnabled(false);
    setMap3dSuppressed(true);
  }, [historyLocks2D]);
  const map3dLeaving = false;
  // 3D 视角控制浮窗：与测量面板一致的面板材质 + 可拖动位置。
  const [map3dControlsPosition, setMap3dControlsPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const map3dControlsRef = useRef<HTMLDivElement | null>(null);
  /** 3D 相机朝向/俯仰：驱动控制条里的指北针图标。 */
  const [map3dOrientation, setMap3dOrientation] = useState({ heading: 0, pitch: 62 });
  /** 视角控制条收起态：隐藏旋转/俯仰四个按钮，只保留指北针复位与展开按钮。 */
  const [map3dControlsCollapsed, setMap3dControlsCollapsed] = useState(false);
  const lastControlsInteractionRef = useRef(0);
  const previousOrientationRef = useRef({ heading: 0, pitch: 62 });
  useEffect(() => {
    const previous = previousOrientationRef.current;
    previousOrientationRef.current = map3dOrientation;
    const changed =
      Math.abs(previous.heading - map3dOrientation.heading) > 0.4 ||
      Math.abs(previous.pitch - map3dOrientation.pitch) > 0.4;
    if (!changed) return;
    // 通过手势/快捷键调整视角时自动收起；控制条按钮自身操作不收起。
    if (Date.now() - lastControlsInteractionRef.current < 900) return;
    setMap3dControlsCollapsed(true);
  }, [map3dOrientation]);
  useEffect(() => {
    if (!map3dActive || !map3dMounted) return undefined;
    const timer = window.setInterval(() => {
      const controller = map3dControllerRef.current;
      if (!controller) return;
      const next = controller.getOrientation();
      setMap3dOrientation((current) =>
        Math.abs(current.heading - next.heading) < 0.4 && Math.abs(current.pitch - next.pitch) < 0.4
          ? current
          : next,
      );
    }, 120);
    return () => window.clearInterval(timer);
  }, [map3dActive, map3dMounted]);
  const map3dControlsDragRef = useRef<{
    offsetX: number;
    offsetY: number;
    originX: number;
    originY: number;
    pointerId: number;
  } | null>(null);
  /** 把控制条位置收进当前舞台可见范围（含顶栏遮挡限制）。 */
  const clampMap3dControlsPosition = useCallback((position: { left: number; top: number }) => {
    const bar = map3dControlsRef.current;
    const parent = bar?.offsetParent;
    if (!bar || !(parent instanceof HTMLElement)) return position;
    const maxLeft = Math.max(8, parent.clientWidth - bar.offsetWidth - 8);
    // 顶栏固定覆盖在视口顶部：控制条不能拖到标题栏下面，否则会被压住且拖不回来。
    const minTop = resolveMapOverlayTopBoundary(parent, 8);
    const maxTop = Math.max(minTop, parent.clientHeight - bar.offsetHeight - 8);
    return {
      left: Math.min(Math.max(position.left, 8), maxLeft),
      top: Math.min(Math.max(position.top, minTop), maxTop),
    };
  }, []);
  const handleMap3dControlsDragStart = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const bar = map3dControlsRef.current;
    const parent = bar?.offsetParent;
    if (!bar || !(parent instanceof HTMLElement)) return;
    const barRect = bar.getBoundingClientRect();
    map3dControlsDragRef.current = {
      offsetX: event.clientX - barRect.left,
      offsetY: event.clientY - barRect.top,
      originX: event.clientX,
      originY: event.clientY,
      pointerId: event.pointerId,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  }, []);
  const handleMap3dControlsDragMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const drag = map3dControlsDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (
        Math.abs(event.clientX - drag.originX) < 3 &&
        Math.abs(event.clientY - drag.originY) < 3
      ) {
        return;
      }
      const bar = map3dControlsRef.current;
      const parent = bar?.offsetParent;
      if (!bar || !(parent instanceof HTMLElement)) return;
      const parentRect = parent.getBoundingClientRect();
      const left = event.clientX - parentRect.left - drag.offsetX;
      const top = event.clientY - parentRect.top - drag.offsetY;
      setMap3dControlsPosition(clampMap3dControlsPosition({ left, top }));
      event.preventDefault();
      event.stopPropagation();
    },
    [clampMap3dControlsPosition],
  );
  const handleMap3dControlsDragEnd = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const drag = map3dControlsDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    map3dControlsDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);
  // 视口缩窄、面板展开/收起或顶栏高度变化时，把已拖走的控制条重新收回可见范围。
  useEffect(() => {
    if (!map3dActive || !map3dMounted) return undefined;
    const bar = map3dControlsRef.current;
    const parent = bar?.offsetParent;
    if (!bar || !(parent instanceof HTMLElement)) return undefined;
    const clamp = () => {
      setMap3dControlsPosition((current) =>
        current ? clampMap3dControlsPosition(current) : current,
      );
    };
    const observer = new ResizeObserver(clamp);
    observer.observe(parent);
    observer.observe(bar);
    window.addEventListener('resize', clamp);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', clamp);
    };
  }, [clampMap3dControlsPosition, map3dActive, map3dMounted]);
  const toggleMap3d = useCallback(() => {
    if (map3dActive) {
      setMap3dEnabled(false);
      setMap3dSuppressed(true);
      return;
    }
    setMap3dSuppressed(false);
    setMap3dEnabled(true);
  }, [map3dActive]);
  // 平视 2D ↔ 3D 互相通过俯仰角手势/键盘切换：降低俯仰进 3D，最大俯仰再增大切回 2D。
  useEffect(() => {
    const handleEnter3D = () => {
      // 历史模式未叠加当前数据时，俯仰手势/快捷键也不能把地图拉进 3D。
      if (historyLocks2D) return;
      setMap3dSuppressed(false);
      setMap3dEnabled(true);
    };
    const handleExit3D = () => {
      setMap3dEnabled(false);
      setMap3dSuppressed(true);
    };
    window.addEventListener('yct:map3d-enter-3d', handleEnter3D);
    window.addEventListener('yct:map3d-exit-3d', handleExit3D);
    return () => {
      window.removeEventListener('yct:map3d-enter-3d', handleEnter3D);
      window.removeEventListener('yct:map3d-exit-3d', handleExit3D);
    };
  }, [historyLocks2D]);
  const shapeOverlaySource = useMemo(() => {
    // 规划路线时也保留 2.5D 体块作为城市上下文，不再整片隐藏。
    const focusedShape = focusedMarkerId
      ? shapeMarkers.find((marker) => marker.id === focusedMarkerId)
      : undefined;
    if (focusedShape) {
      // 2.5D 聚焦时保留其他体块作为淡淡的上下文，不再整片消失；平面模式仍只保留当前区域。
      // 体块独立于「标记点」开关：标记点隐藏时仍按 2.5D 开关显示体块。
      return shapePerspectiveActive ? shapeMarkers : [focusedShape];
    }
    if (focusedMarkerId) {
      // 聚焦点状/线路 POI 时同样保留体块作背景，只做淡化，避免地图突然变空。
      return shapePerspectiveActive ? shapeMarkers : [];
    }
    if (!markersVisible && !shapePerspectiveActive) {
      return [];
    }
    return markerQuery.trim() ? filteredShapeMarkers : shapeMarkers;
  }, [
    filteredShapeMarkers,
    focusedMarkerId,
    markerQuery,
    markersVisible,
    shapeMarkers,
    shapePerspectiveActive,
  ]);
  // 后台可分别为分类和单个图标配置语义色；运行时表同时保存两者。
  const areaColorByCategory = useMemo(
    () => createPoiSemanticColorOverrides(categoryResponse?.items ?? []),
    [categoryResponse],
  );
  // 院落/楼栋判定与语言无关：类目 id + 几何包含关系 + 是否已带 volume。
  const courtyardAreaIds = useMemo(() => buildCourtyardAreaIndex(shapeMarkers), [shapeMarkers]);
  const rawProjectedShapePois = useMemo(
    () =>
      projectShapePoiMarkers(
        shapeOverlaySource,
        mapView,
        viewportSize,
        shapePerspectiveActive,
        new Map(
          (localizedTransitOverview?.lines ?? []).flatMap((line) =>
            line.color ? [[line.id, line.color] as const] : [],
          ),
        ),
        // 区域填充由独立图层统一绘制；主图层只在卫星视图聚焦区域时保留填充。
        browseMode === 'satellite' && focusedMarkerId ? 0.18 : 0,
        areaColorByCategory,
        courtyardAreaIds,
        focusedMarkerId,
        extrusionProgress,
      ),
    [
      areaColorByCategory,
      browseMode,
      courtyardAreaIds,
      extrusionProgress,
      focusedMarkerId,
      localizedTransitOverview?.lines,
      mapView,
      shapeOverlaySource,
      shapePerspectiveActive,
      viewportSize,
    ],
  );
  // 2.5D 体块按「从远到近」绘制：后画的近处楼体才能正确遮住远处楼体。
  const renderedShapePois = useMemo(() => {
    if (!rawProjectedShapePois.some((shape) => shape.extrusion)) {
      return rawProjectedShapePois;
    }
    return [...rawProjectedShapePois].sort(
      (left, right) => (left.extrusion?.depth ?? 0) - (right.extrusion?.depth ?? 0),
    );
  }, [rawProjectedShapePois]);
  // 标签遮挡：标签锚点落在更近的体块顶面内时隐藏，避免“楼后的站名”浮在楼顶。
  const isLabelOccluded = useMemo(() => {
    const occluders = rawProjectedShapePois.flatMap((shape) =>
      shape.extrusion && shape.topRings?.length
        ? [
            {
              id: shape.id,
              depth: shape.extrusion.depth,
              rings: shape.topRings,
            },
          ]
        : [],
    );
    return (left: number, top: number, ownId?: string): boolean => {
      const labelDepth = left + top;
      return occluders.some(
        (occluder) =>
          occluder.id !== ownId &&
          occluder.depth > labelDepth &&
          occluder.rings.some((ring) => pointInRing({ left, top }, ring)),
      );
    };
  }, [rawProjectedShapePois]);
  const projectedAdministrativeAreas = useMemo(
    () =>
      projectAdministrativeAreas(
        administrativeAreas,
        markerSnapshot,
        new Map(
          (localizedTransitOverview?.lines ?? []).flatMap((line) =>
            line.color ? [[line.id, line.color] as const] : [],
          ),
        ),
        mapView,
        viewportSize,
      ),
    [administrativeAreas, localizedTransitOverview?.lines, mapView, markerSnapshot, viewportSize],
  );
  // 区域填充按地铁线条的方式处理：作为独立的几何图层常驻，不随标记、标签、
  // 搜索或聚焦而消失；受「线条与标签」开关控制，聚焦或路线结果展示时保留。
  const rawAreaFillShapePois = useMemo(() => {
    if (browseMode !== 'road-network' && browseMode !== 'traffic') {
      return [];
    }
    const keepForContext = Boolean(focusedMarker) || routeResultActive;
    if (!linearFeaturesVisible && !keepForContext) {
      return [];
    }
    return projectShapePoiMarkers(
      shapeMarkers,
      mapView,
      viewportSize,
      false,
      new Map(
        (localizedTransitOverview?.lines ?? []).flatMap((line) =>
          line.color ? [[line.id, line.color] as const] : [],
        ),
      ),
      0.18,
      areaColorByCategory,
      courtyardAreaIds,
    ).filter((shape) => shape.isArea);
  }, [
    areaColorByCategory,
    browseMode,
    focusedMarker,
    linearFeaturesVisible,
    localizedTransitOverview?.lines,
    mapView,
    routeResultActive,
    shapeMarkers,
    viewportSize,
  ]);
  const {
    markers: projectedMarkers,
    linearPois: projectedLinearPois,
    shapePois: projectedShapePois,
  } = useMemo(() => {
    if (mapViewSettled) {
      return applyMapOverlayCollisionVisibility(
        rawProjectedMarkers,
        rawProjectedLinearPois,
        rawProjectedShapePois,
        viewportSize,
        focusedMarkerId,
        Boolean(markerQuery.trim()),
        mapView.zoom >= mapDefaults.maxZoom,
      );
    }

    // 视图变化中：先沿用上一次停稳时的筛选结果（不新增标记），
    // 再在这批标记内继续做碰撞检测；一旦出现重叠就隐藏，并保持到本次变化结束。
    const previousVisibility = applyMapOverlayPreviousVisibility(
      rawProjectedMarkers,
      rawProjectedLinearPois,
      rawProjectedShapePois,
      viewportSize,
      lastOverlayVisibilityRef.current,
    );
    const hiddenIds = mapViewCollisionHiddenIdsRef.current;
    const visibleMarkers = previousVisibility.markers.filter((marker) => !hiddenIds.has(marker.id));
    const collisionResult = applyMapOverlayCollisionVisibility(
      visibleMarkers,
      previousVisibility.linearPois,
      previousVisibility.shapePois,
      viewportSize,
      focusedMarkerId,
      Boolean(markerQuery.trim()),
      mapView.zoom >= mapDefaults.maxZoom,
    );
    const acceptedIds = new Set(collisionResult.markers.map((marker) => marker.id));
    for (const marker of visibleMarkers) {
      if (!acceptedIds.has(marker.id)) {
        hiddenIds.add(marker.id);
      }
    }
    return collisionResult;
  }, [
    focusedMarkerId,
    markerQuery,
    mapView.zoom,
    mapViewSettled,
    rawProjectedLinearPois,
    rawProjectedMarkers,
    rawProjectedShapePois,
    viewportSize,
  ]);
  // 记录停稳状态下的筛选结果，供下一次可视范围变化期间沿用。
  useEffect(() => {
    if (!mapViewSettled) {
      return;
    }

    lastOverlayVisibilityRef.current = {
      markers: new Map(projectedMarkers.map((marker) => [marker.id, marker.showLabel])),
      linearPois: new Map(
        projectedLinearPois.map((marker) => [
          marker.id,
          { showCenter: marker.showCenter, showTextLabel: marker.showTextLabel },
        ]),
      ),
      shapePois: new Set(projectedShapePois.map((shape) => shape.id)),
    };
  }, [mapViewSettled, projectedLinearPois, projectedMarkers, projectedShapePois]);
  const roadNetworkSource = useMemo(
    () => staticEndpointGroupMarkers.filter(isRoutableNetworkMarker),
    [staticEndpointGroupMarkers],
  );
  const roadTraceSource = useMemo(
    () => roadNetworkSource.filter((marker) => getRoadMarkerKind(marker)),
    [roadNetworkSource],
  );
  const poiAddressRoadOptions = useMemo(() => {
    const matched = findPoiAddressRoadMarkers(poiAddress, roadTraceSource);
    const matchedIds = new Set(matched.map((marker) => marker.id));
    return [
      ...matched,
      ...roadTraceSource
        .filter((marker) => !matchedIds.has(marker.id))
        .sort((left, right) => left.label.localeCompare(right.label, 'zh-CN')),
    ];
  }, [poiAddress, roadTraceSource]);
  useEffect(() => {
    let cancelled = false;

    if (loadStatus !== 'ready') {
      setRoadRoutingStatus('ready');
      setRoadRoutingSnapshot({ markerRoadAccessIndex: new Map() });
      return undefined;
    }

    setRoadRoutingStatus('loading');

    const timer = window.setTimeout(() => {
      const graph = buildRoadRouteGraph(
        roadNetworkSource,
        mapSpatialProfile?.roadTiming.junctionSnapTolerance ?? 30,
        mapSpatialProfile?.defaultY ?? 64,
        mapSpatialProfile?.verticalTolerance ?? 0,
        mapSpatialProfile?.worldId ?? 'lindong-overworld',
      );
      // 区域/楼栋等面状 POI 也要参与道路接入索引，否则 /map 的方案预览会把它们
      // 退回直线估算；点状 POI 与入口子 POI 的既有优先级不变。
      const markerRoadAccessIndex = graph
        ? buildMarkerRoadAccessIndex([...staticPointMarkers, ...staticShapeMarkers], graph)
        : new Map<string, RoadAccessCandidate[]>();

      if (cancelled) {
        return;
      }

      startTransition(() => {
        if (cancelled) {
          return;
        }

        setRoadRoutingSnapshot({ graph, markerRoadAccessIndex });
        setRoadRoutingStatus('ready');
      });
    }, 16);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    loadStatus,
    mapSpatialProfile?.defaultY,
    mapSpatialProfile?.roadTiming.junctionSnapTolerance,
    mapSpatialProfile?.verticalTolerance,
    roadNetworkSource,
    staticPointMarkers,
    staticShapeMarkers,
  ]);
  const roadRoutingGraph = roadRoutingSnapshot.graph;
  const markerRoadAccessIndex = roadRoutingSnapshot.markerRoadAccessIndex;
  const focusedDirectionalTransitLineRoute = useMemo(
    () =>
      focusedTransitLineMarker && focusedTransitLine
        ? buildDirectionalTransitLineRoute(
            focusedTransitLineMarker,
            focusedTransitLine,
            focusedTransitLineDirection,
            pointMarkers,
            roadRoutingGraph,
            mapSpatialProfile?.roadTiming,
            markerRoadAccessIndex,
          )
        : undefined,
    [
      focusedTransitLine,
      focusedTransitLineDirection,
      focusedTransitLineMarker,
      mapSpatialProfile?.roadTiming,
      markerRoadAccessIndex,
      pointMarkers,
      roadRoutingGraph,
    ],
  );
  const focusedDirectionalTransitLineMarker =
    focusedTransitLineMarker && focusedTransitLine
      ? (focusedDirectionalTransitLineRoute?.marker ?? focusedTransitLineMarker)
      : undefined;
  const routeMarkerRoadAccessIndex = useMemo(() => {
    if (!routePlanDraft || !roadRoutingGraph) {
      return markerRoadAccessIndex;
    }

    const nextIndex = new Map(markerRoadAccessIndex);
    const originCoordinate = routePlanDraft.originRaw ?? routePlanDraft.origin;
    const destinationCoordinate = routePlanDraft.destinationRaw ?? routePlanDraft.destination;
    if (isPlayerLocationMarkerId(routePlanDraft.originId)) {
      nextIndex.set(
        routePlanDraft.originId,
        findRoadAccessCandidates(originCoordinate, destinationCoordinate, roadRoutingGraph),
      );
    }
    if (isPlayerLocationMarkerId(routePlanDraft.destinationId)) {
      nextIndex.set(
        routePlanDraft.destinationId,
        findRoadAccessCandidates(destinationCoordinate, originCoordinate, roadRoutingGraph),
      );
    }
    return nextIndex;
  }, [markerRoadAccessIndex, roadRoutingGraph, routePlanDraft]);
  const selectedRoadTraceSource = useMemo(() => {
    const selectedRoadTrace = focusedMarkerId
      ? roadTraceSource.find((marker) => marker.id === focusedMarkerId)
      : undefined;
    return selectedRoadTrace ? [selectedRoadTrace] : [];
  }, [focusedMarkerId, roadTraceSource]);
  const browseModeRoadTraceSource = useMemo(() => {
    const shouldForceRoadReference = browseMode === 'road-network' || browseMode === 'traffic';
    const shouldKeepContextReference = Boolean(focusedMarker) || routeResultActive;
    if (!linearFeaturesVisible && !shouldForceRoadReference && !shouldKeepContextReference) {
      return [];
    }

    const baseSource = roadTraceSource;

    return dedupeMarkersById([...selectedRoadTraceSource, ...baseSource]);
  }, [
    browseMode,
    focusedMarker,
    linearFeaturesVisible,
    roadTraceSource,
    routeResultActive,
    selectedRoadTraceSource,
  ]);
  const focusedAccessPaths = useMemo(
    () =>
      getFocusedPoiAccessPaths(markerSnapshot, focusedMarkerId).filter(
        (marker): marker is EndpointGroupMarker => isPoiLineGeometry(marker.geometry),
      ),
    [markerSnapshot, focusedMarkerId],
  );
  const projectedRoadTraces = useMemo(() => {
    const traces = projectRoadTraceMarkers(
      browseModeRoadTraceSource,
      mapView,
      viewportSize,
      focusedMarkerId,
      {
        isMuted: browseMode === 'traffic' || browseMode === 'satellite',
        semanticColorOverrides: areaColorByCategory,
        suppressLargeOverlap: false,
      },
    );
    const visible = browseMode === 'satellite' ? traces.slice(0, 160) : traces;
    if (!focusedAccessPaths.length) return visible;
    const paths = projectRoadTraceMarkers(focusedAccessPaths, mapView, viewportSize, null, {
      isMuted: false,
      semanticColorOverrides: areaColorByCategory,
      suppressLargeOverlap: false,
    });
    const ids = new Set(paths.map((path) => path.id));
    return [
      ...visible.filter((trace) => !ids.has(trace.id)),
      ...paths.map((path) => ({ ...path, isSelected: true })),
    ];
  }, [
    focusedAccessPaths,
    areaColorByCategory,
    browseMode,
    browseModeRoadTraceSource,
    focusedMarkerId,
    mapView,
    viewportSize,
  ]);
  const projectedTransitTraces = useMemo(() => {
    const shouldKeepContextReference = Boolean(focusedMarker) || routeResultActive;
    if (!linearFeaturesVisible && !focusedTransitLineMarker && !shouldKeepContextReference) {
      return [];
    }

    const traceSource = focusedDirectionalTransitLineMarker
      ? [focusedDirectionalTransitLineMarker]
      : metroTransitLineMarkers;

    return projectTransitLineTraces(traceSource, mapView, viewportSize, focusedMarkerId).slice(
      0,
      48,
    );
  }, [
    focusedMarkerId,
    focusedMarker,
    focusedDirectionalTransitLineMarker,
    focusedTransitLineMarker,
    linearFeaturesVisible,
    mapView,
    metroTransitLineMarkers,
    routeResultActive,
    viewportSize,
  ]);
  const publicPoiCategories = useMemo(
    () => categoryResponse?.items.filter((category) => category.acceptsPublicSubmissions) ?? [],
    [categoryResponse],
  );
  const activeTileProviderName = activeTileProvider
    ? getLocalizedTileProviderName(activeTileProvider, t)
    : undefined;
  const activeTileProviderNote = activeTileProvider
    ? getLocalizedTileProviderNote(activeTileProvider, t)
    : undefined;
  const tileSourceText = activeTileProvider
    ? [
        t('map.source.tileProvider', { name: activeTileProviderName ?? activeTileProvider.name }),
        activeTileProviderNote,
      ]
        .filter(Boolean)
        .join('。')
    : undefined;
  const dataSourceText =
    [markerResponse?.meta.message, playerLocationResponse?.meta.message, tileSourceText]
      .filter(Boolean)
      .join('\n') || t('map.source.tooltipLoading');
  const updateSelectedTileProviderId = (providerId: string) => {
    publishMapTileProviderSelected({ providerId });
  };
  const routePlanRequest = useMemo(
    () =>
      routePlanDraft && !routePlanDraft.awaitingEndpoints
        ? {
            draft: routePlanDraft,
            enabledModes: routeTransportModes,
            markerRoadAccessIndex: routeMarkerRoadAccessIndex,
            defaultDrivingSpeedKmh: mapSpatialProfile?.defaultDrivingSpeedKmh ?? 60,
            roadTiming: mapSpatialProfile?.roadTiming,
            taxiFare: mapSpatialProfile?.taxiFare,
            transitFare: mapSpatialProfile?.transitFare,
            pointMarkers: staticRoutingPointMarkers,
            traversalBarriers: routeTraversalBarriers,
            secondaryPoiIndex,
            secondaryPoiParentIndex,
            transitLines: localizedTransitOverview?.lines ?? [],
            modeProfiles: localizedTransitOverview?.modeProfiles ?? [],
            time: routePlanTimeContext,
          }
        : null,
    [
      routeMarkerRoadAccessIndex,
      mapSpatialProfile?.defaultDrivingSpeedKmh,
      mapSpatialProfile?.roadTiming,
      mapSpatialProfile?.taxiFare,
      mapSpatialProfile?.transitFare,
      staticRoutingPointMarkers,
      routeTraversalBarriers,
      routePlanDraft,
      routeTransportModes,
      routePlanTimeContext,
      secondaryPoiIndex,
      secondaryPoiParentIndex,
      localizedTransitOverview,
    ],
  );
  useEffect(() => {
    if (!routePlanDraft || routePlanDraft.awaitingEndpoints) {
      return;
    }

    const nextDraft = updateRoutePlanDraftPlayerEndpoints(routePlanDraft, pointMarkers);
    if (nextDraft === routePlanDraft) {
      return;
    }

    setRoutePlanDraft(nextDraft);
    setSelectedRouteOptionId(null);
  }, [pointMarkers, routePlanDraft]);
  useEffect(() => {
    if (!routePlanDraft || !routePlanRequest) {
      setRoutePlanOptions([]);
      setRoutePlanOptionsKey(null);
      setRoutePlanStatus('idle');
      return;
    }

    if (routePlanHasTwoLinearEndpoints) {
      // 起点和终点均为线性 POI 时不生成任何规划结果。
      setRoutePlanOptions([]);
      setRoutePlanOptionsKey(routePlanCalculationKey);
      setRoutePlanStatus('ready');
      return;
    }

    let cancelled = false;
    setRoutePlanStatus('loading');
    setRoutePlanOptions([]);
    setRoutePlanOptionsKey(null);

    if (roadRoutingStatus === 'loading') {
      return () => {
        cancelled = true;
      };
    }

    const timer = window.setTimeout(() => {
      const nextOptions = buildRoutePlanOptions({
        ...routePlanRequest,
        roadGraph: roadRoutingGraph,
        t,
      });
      if (cancelled) {
        return;
      }

      startTransition(() => {
        if (cancelled) {
          return;
        }
        setRoutePlanOptions(nextOptions);
        setRoutePlanOptionsKey(routePlanCalculationKey);
        setRoutePlanStatus('ready');
      });
    }, routePlanRecalculateDelayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    roadRoutingGraph,
    roadRoutingStatus,
    routePlanCalculationKey,
    routePlanDraft,
    routePlanHasTwoLinearEndpoints,
    routePlanRequest,
    t,
  ]);
  const selectedRouteTrace = useMemo(
    () =>
      routeResultActive && selectedRouteOption
        ? projectRoutePlanTrace(selectedRouteOption, mapView, viewportSize)
        : undefined,
    [mapView, routeResultActive, selectedRouteOption, viewportSize],
  );
  const projectedRouteEndpointMarkers = useMemo(
    () =>
      routePlanDraft && selectedRouteOption && routeResultActive
        ? projectRouteEndpointMarkers(
            selectedRouteOption,
            routePlanDraft,
            pointMarkers,
            mapView,
            viewportSize,
          )
        : [],
    [mapView, pointMarkers, routePlanDraft, routeResultActive, selectedRouteOption, viewportSize],
  );
  const visibleProjectedMarkers = useMemo(() => {
    const baseMarkers = routeResultMarkerIds
      ? rawProjectedMarkers.filter((marker) => routeResultMarkerIds.has(marker.sourceMarkerId))
      : projectedMarkers;
    return [...baseMarkers, ...projectedRouteEndpointMarkers];
  }, [projectedMarkers, projectedRouteEndpointMarkers, rawProjectedMarkers, routeResultMarkerIds]);
  const visibleSelectedRouteTrace = useMemo(
    () => applyRouteRoadLabelCollisionVisibility(selectedRouteTrace, visibleProjectedMarkers),
    [selectedRouteTrace, visibleProjectedMarkers],
  );
  // 3D 视图的路线规划覆盖层：只传世界坐标与样式，投影交给 3D 相机。
  const map3dRoutePlan = useMemo<Map3DRoutePlanOverlay | null>(() => {
    if (!map3dMounted || !routeResultActive || !selectedRouteOption || !routePlanDraft) {
      return null;
    }
    const segments = (selectedRouteOption.traceSegments ?? [])
      .filter((segment) => segment.coordinates.length >= 2)
      .map((segment) => ({
        coordinates: segment.coordinates,
        color: segment.color,
        kind: segment.kind,
      }));
    if (segments.length === 0 && selectedRouteOption.coordinates.length >= 2) {
      segments.push({
        coordinates: selectedRouteOption.coordinates,
        color: selectedRouteOption.color,
        kind: 'walk',
      });
    }
    // 沿途各站以路线规划结果本身列出的经过站为准（transit/transfer 步骤的详情列表）。
    const transitStopLabels = new Set<string>();
    const directStopMarkerIds: string[] = [];
    for (const step of selectedRouteOption.steps) {
      if (step.kind !== 'transit' && step.kind !== 'transfer') continue;
      for (const detail of step.details ?? []) {
        const label = detail.label?.trim();
        if (label) transitStopLabels.add(label);
        const markerId = detail.markerId?.trim();
        if (markerId) directStopMarkerIds.push(markerId);
      }
    }
    // 类别兜底：按本方案使用的出行方式限定可匹配的站点分类，
    // 避免「公交路线沿途同名站」被错误匹配到地铁站等其它类别 POI。
    const routeStopCategoryIdsByMode: Record<string, readonly string[]> = {
      bus: ['bus-stop', 'coach-station'],
      metro: ['metro-station', 'metro-entrance'],
      tram: ['tram-station'],
      railway: ['railway-station'],
      coach: ['coach-station', 'bus-stop'],
      ferry: ['ferry-port'],
    };
    const allowedStopCategories = new Set<string>();
    for (const mode of selectedRouteOption.modes) {
      for (const categoryId of routeStopCategoryIdsByMode[mode] ?? []) {
        allowedStopCategories.add(categoryId);
      }
    }
    const knownMarkerIds = new Set(markerSnapshot.map((marker) => marker.id));
    const directStopIds = [...new Set(directStopMarkerIds)].filter((id) => knownMarkerIds.has(id));
    const directStopLabelSet = new Set<string>();
    for (const step of selectedRouteOption.steps) {
      if (step.kind !== 'transit' && step.kind !== 'transfer') continue;
      for (const detail of step.details ?? []) {
        if (detail.markerId?.trim() && detail.label?.trim()) {
          directStopLabelSet.add(detail.label.trim());
        }
      }
    }
    const stopMarkerIds =
      transitStopLabels.size > 0
        ? [
            ...directStopIds,
            ...markerSnapshot
              .filter(
                (marker) =>
                  !directStopIds.includes(marker.id) &&
                  transitStopLabels.has(formatMarkerDisplayName(marker.label)) &&
                  !directStopLabelSet.has(formatMarkerDisplayName(marker.label)) &&
                  (allowedStopCategories.size === 0 ||
                    allowedStopCategories.has(marker.categoryId ?? '')),
              )
              .map((marker) => marker.id),
          ]
        : [];
    return {
      segments,
      origin: {
        coordinates: routePlanDraft.originRaw ?? routePlanDraft.origin,
        label: routePlanDraft.originLabel,
      },
      destination: {
        coordinates: routePlanDraft.destinationRaw ?? routePlanDraft.destination,
        label: routePlanDraft.destinationLabel,
      },
      roadLabels: selectedRouteOption.roadLabels?.map((label) => ({
        coordinates: label.coordinates,
        label: label.label,
        color: label.color,
        segmentId: label.id,
      })),
      markerIds: selectedRouteOption.markerIds,
      stopMarkerIds,
      // 起终点 + 各段上下车站点：3D 视图强制保留这些 POI 的文字标签。
      forceLabelMarkerIds: routeOverlayVisibility
        ? [...routeOverlayVisibility.forceLabelMarkerIds]
        : [
            ...(routePlanDraft.originId ? [routePlanDraft.originId] : []),
            ...(routePlanDraft.destinationId ? [routePlanDraft.destinationId] : []),
            ...(selectedRouteOption.labelMarkerIds ?? []),
          ],
      color: selectedRouteOption.color,
    };
  }, [
    map3dMounted,
    markerSnapshot,
    routeOverlayVisibility,
    routePlanDraft,
    routeResultActive,
    selectedRouteOption,
  ]);
  // 开发调试：暴露 3D 路线规划覆盖层数据，便于核对沿途站点匹配。
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') return;
    (window as unknown as { __yctMap3dRoutePlan?: unknown }).__yctMap3dRoutePlan = map3dRoutePlan;
    (window as unknown as { __yctRouteOption?: unknown }).__yctRouteOption = selectedRouteOption;
  }, [map3dRoutePlan, selectedRouteOption]);
  const visibleProjectedLinearPois = routeResultActive ? [] : projectedLinearPois;
  // 视图停稳后碰撞筛选会新增/移除标记，这里用淡入淡出代替瞬时切换；
  // 标记点在视图变化期间也要淡出（按世界坐标跟随移动），线性/形状覆盖物只在停稳后淡出。
  const fadeMarkers = useFadeOutOverlayItems(visibleProjectedMarkers, true);
  const fadeLinearPois = useFadeOutOverlayItems(visibleProjectedLinearPois, mapViewSettled);
  const fadeShapePois = useFadeOutOverlayItems(projectedShapePois, mapViewSettled);
  // 淡出中的标记没有新的投影结果，用世界坐标按当前视图换算屏幕位置，避免停在旧位置。
  const mapProjectionScale = getScale(mapView.zoom);
  const renderedFadeMarkers = fadeMarkers.map(({ item, leaving }) =>
    leaving
      ? {
          leaving,
          item: {
            ...item,
            left: viewportSize.width / 2 + (item.x - mapView.centerX) * mapProjectionScale,
            top: viewportSize.height / 2 + (item.z - mapView.centerZ) * mapProjectionScale,
          },
        }
      : { leaving, item },
  );
  const visibleProjectedRoadTraces = projectedRoadTraces;
  const visibleProjectedTransitTraces = projectedTransitTraces;
  const focusedMarkerCenter =
    focusedMarker && isCenterableMarker(focusedMarker) ? getMarkerCenter(focusedMarker) : undefined;
  const focusedMarkerCategoryName = focusedMarker?.categoryId
    ? (categoryById.get(focusedMarker.categoryId) ??
      getMarkerCategoryDisplayName(focusedMarker.categoryId, t))
    : undefined;
  const focusedMarkerConnections =
    focusedMarker && isTransitStationPoi(focusedMarker)
      ? findStationConnections(focusedMarker, stationConnectionIndex)
      : [];
  const focusedTransitStationDetails = useMemo(() => {
    if (!focusedMarker || !isMetroStationPoi(focusedMarker)) {
      return [];
    }

    const markerKeys = new Set(getMarkerStationNameMatchKeys(focusedMarker));
    const details =
      transitStationDetails.length > 0
        ? transitStationDetails
        : (transitOverview?.stationDetails ?? []);
    return details
      .filter((detail) =>
        getStationNameMatchKeys(detail.stationName).some((key) => markerKeys.has(key)),
      )
      .sort((left, right) => left.lineName.localeCompare(right.lineName, 'zh-CN'));
  }, [focusedMarker, transitOverview, transitStationDetails]);
  const scaleBarInfo = useMemo(
    () => buildScaleBarInfo(mapView, viewportSize, t),
    [mapView, t, viewportSize],
  );
  const visibleTiles = useMemo<TileLayer | null>(
    () =>
      tilesVisible && tileTemplate
        ? {
            zoom: activeTileZoom,
            tiles: buildVisibleTiles(
              mapView,
              viewportSize,
              tileTemplate,
              activeHistoryVersion ? undefined : regionIndex,
              {
                tileZoom: activeTileZoom,
                versionId: activeHistoryVersion?.id,
                coverage: activeHistoryVersion?.coverage,
              },
            ),
          }
        : null,
    [
      activeHistoryVersion,
      activeTileZoom,
      mapView,
      regionIndex,
      tileTemplate,
      tilesVisible,
      viewportSize,
    ],
  );
  const historyTileSummary = useMemo(() => {
    if (!activeHistoryVersion || !visibleTiles) {
      return null;
    }
    let loaded = 0;
    let missing = 0;
    for (const tile of visibleTiles.tiles) {
      const status = historyTileStatuses[tile.id];
      if (status === 'loaded') {
        loaded += 1;
      } else if (status === 'missing') {
        missing += 1;
      }
    }
    return {
      total: visibleTiles.tiles.length,
      loaded,
      missing,
      pending: visibleTiles.tiles.length - loaded - missing,
    };
  }, [activeHistoryVersion, historyTileStatuses, visibleTiles]);
  useEffect(() => {
    if (!activeHistoryVersion || !historyTileSummary || historyTileSummary.missing <= 0) {
      historyMissingToastKeyRef.current = '';
      return undefined;
    }
    const key = `${activeHistoryVersion.id}:${activeTileZoom}`;
    if (historyMissingToastKeyRef.current === key) {
      return undefined;
    }
    // 瓦片会一张张回包，等缺失数量稳定后再提示一次，避免连续弹出。
    const timer = window.setTimeout(() => {
      historyMissingToastKeyRef.current = key;
      publishToastRequested({
        message: t('map.history.tileMissing', { count: historyTileSummary.missing }),
        tone: 'warning',
        durationMs: 6000,
        dedupeKey: `map-history-tile-missing:${key}`,
      });
    }, 650);
    return () => window.clearTimeout(timer);
  }, [activeHistoryVersion, activeTileZoom, historyTileSummary, t]);
  useEffect(() => {
    if (!poiCategoryId && publicPoiCategories.length > 0) {
      setPoiCategoryId(publicPoiCategories[0].id);
    }
  }, [poiCategoryId, publicPoiCategories]);

  useEffect(() => {
    if (!routePlanDraft) {
      setSelectedRouteOptionId(null);
      return;
    }

    if (
      currentRoutePlanOptions.length > 0 &&
      !currentRoutePlanOptions.some((option) => option.id === selectedRouteOptionId)
    ) {
      setSelectedRouteOptionId(currentRoutePlanOptions[0].id);
    }
  }, [currentRoutePlanOptions, routePlanDraft, selectedRouteOptionId]);

  useEffect(() => {
    if (!routeResultActive || !routePlanDraft || !selectedRouteOption) {
      routeFitStateRef.current = null;
      routeManuallyZoomedRef.current = false;
      return;
    }

    const routeKey = [
      selectedRouteOption.id,
      ...routePlanDraft.origin,
      ...routePlanDraft.destination,
      ...selectedRouteOption.markerIds,
      selectedRouteOption.coordinates.length,
      ...(selectedRouteOption.coordinates[0] ?? []),
      ...(selectedRouteOption.coordinates.at(-1) ?? []),
    ].join(':');
    const rectKey = [
      effectiveMapVisibleRect.left,
      effectiveMapVisibleRect.top,
      effectiveMapVisibleRect.right,
      effectiveMapVisibleRect.bottom,
    ].join(':');
    const previousFitState = routeFitStateRef.current;
    const routeChanged = previousFitState?.routeKey !== routeKey;
    const rectChanged = previousFitState?.rectKey !== rectKey;
    if (!routeChanged && !rectChanged) {
      return;
    }
    routeFitStateRef.current = { rectKey, routeKey };

    const markerIds = new Set(selectedRouteOption.markerIds);
    const semanticCoordinates = pointMarkers
      .filter((marker) => markerIds.has(marker.id))
      .map((marker) => getMarkerCenter(marker))
      .filter((coordinate): coordinate is [number, number] => Boolean(coordinate));

    // 路线本身发生变化（首次规划完成、切换方案）时，采用与折叠态一致的精确取景。
    if (routeChanged) {
      routeManuallyZoomedRef.current = false;
      setMapView((current) =>
        fitRoutePlanToMapView(
          selectedRouteOption,
          semanticCoordinates,
          current,
          viewportSize,
          effectiveMapVisibleRect,
        ),
      );
      return;
    }

    if (!rectChanged || routeManuallyZoomedRef.current) {
      return;
    }

    // 安全框尺寸变化（窗口缩放、面板动画）同样使用新的精确取景，避免仍按旧的固定留白与整数缩放。
    setMapView((current) =>
      fitRoutePlanToMapView(
        selectedRouteOption,
        semanticCoordinates,
        current,
        viewportSize,
        effectiveMapVisibleRect,
      ),
    );
  }, [
    effectiveMapVisibleRect,
    pointMarkers,
    routePlanDraft,
    routeResultActive,
    selectedRouteOption,
    viewportSize,
  ]);

  // 路书折叠后重新取景：等折叠动画结束、安全框尺寸稳定，再把路线与标记点标签收进可视区。
  useEffect(() => {
    if (!routePlanCollapsed || !routeResultActive || !routePlanDraft || !selectedRouteOption) {
      return undefined;
    }

    const timer = window.setTimeout(() => {
      const markerIds = new Set(selectedRouteOption.markerIds);
      const semanticCoordinates = pointMarkers
        .filter((marker) => markerIds.has(marker.id))
        .map((marker) => getMarkerCenter(marker))
        .filter((coordinate): coordinate is [number, number] => Boolean(coordinate));
      routeManuallyZoomedRef.current = false;
      setMapView((current) =>
        fitRoutePlanToMapView(
          selectedRouteOption,
          semanticCoordinates,
          current,
          viewportSizeRef.current,
          mapVisibleRectRef.current,
        ),
      );
    }, routeCollapsedFitDelay);

    return () => window.clearTimeout(timer);
  }, [pointMarkers, routePlanCollapsed, routePlanDraft, routeResultActive, selectedRouteOption]);

  useEffect(() => {
    if (!activeTileProvider || !tileTemplate?.includes('tiles/zoom.{z}')) {
      setRegionResponse(null);
      return;
    }

    let cancelled = false;

    async function loadUnminedRegions() {
      try {
        const response = await fetch(appPath('/api/map/unmined-regions'), {
          cache: 'force-cache',
        });
        const data = (await response.json()) as UnminedRegionResponse;
        if (!cancelled) {
          setRegionResponse(response.ok ? data : null);
        }
      } catch {
        if (!cancelled) {
          setRegionResponse(null);
        }
      }
    }

    void loadUnminedRegions();

    return () => {
      cancelled = true;
    };
  }, [activeTileProvider, tileTemplate]);

  const zoomBy = useCallback(
    (delta: number) => {
      // 3D 渲染器（含平视 2D 模式）接管工具栏/快捷键缩放。
      if (map3dMounted && map3dControllerRef.current) {
        map3dControllerRef.current.zoomBy(delta);
        return;
      }
      routeManuallyZoomedRef.current = true;
      setMapView((current) => {
        const currentSize = viewportSizeRef.current;
        const safeRect = normalizeMapVisibleRect(mapVisibleRectRef.current, currentSize);
        return zoomMapViewAroundScreenPoint(
          current,
          clampZoom(current.zoom + delta),
          currentSize,
          (safeRect.left + safeRect.right) / 2,
          (safeRect.top + safeRect.bottom) / 2,
        );
      });
    },
    [map3dMounted],
  );

  useEffect(() => subscribeMapZoomRequested(({ delta }) => zoomBy(delta)), [zoomBy]);

  const triggerRandomExplore = useCallback(() => {
    const token =
      globalThis.crypto?.randomUUID?.() ??
      `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    setExplorePending(true);
    router.push(appPath(`/map?lucky=${token}`), { scroll: false });
  }, [router]);

  const panByScreenDelta = useCallback(
    (deltaX: number, deltaY: number) => {
      if (map3dMounted && map3dControllerRef.current) {
        map3dControllerRef.current.panByScreenDelta(deltaX, deltaY);
        return;
      }
      routeManuallyZoomedRef.current = true;
      setMapView((current) => {
        const scale = getScale(current.zoom);
        return {
          ...current,
          centerX: current.centerX - deltaX / scale,
          centerZ: current.centerZ - deltaY / scale,
        };
      });
    },
    [map3dMounted],
  );

  // 平移函数随渲染变化；键盘循环只注册一次，用 ref 取最新实现。
  const panByScreenDeltaRef = useRef(panByScreenDelta);
  panByScreenDeltaRef.current = panByScreenDelta;

  // WASD 与方向键平移地图；输入框、可编辑区域和带修饰键的组合键不拦截。
  // 与 3D 视角键一致：按住时按时间连续累计，支持多个方向键同时按下，
  // 既不会出现系统按键重复造成的顿挫，也不需要每帧重新判断按键语义。
  useEffect(() => {
    /** 平移速度（像素/秒）；约 0.1 秒的轻点仍接近旧版一次 64px 步进。 */
    const panSpeed = 640;
    const pressedKeys = new Set<string>();
    let frameId = 0;
    let lastTimestamp = 0;

    const isPanKey = (key: string) =>
      key === 'w' ||
      key === 'a' ||
      key === 's' ||
      key === 'd' ||
      key === 'arrowup' ||
      key === 'arrowdown' ||
      key === 'arrowleft' ||
      key === 'arrowright';

    const applyHeldKeys = (deltaSeconds: number) => {
      let deltaX = 0;
      let deltaY = 0;
      if (pressedKeys.has('w') || pressedKeys.has('arrowup')) deltaY += panSpeed;
      if (pressedKeys.has('s') || pressedKeys.has('arrowdown')) deltaY -= panSpeed;
      if (pressedKeys.has('a') || pressedKeys.has('arrowleft')) deltaX += panSpeed;
      if (pressedKeys.has('d') || pressedKeys.has('arrowright')) deltaX -= panSpeed;
      if (deltaX !== 0 || deltaY !== 0) {
        panByScreenDeltaRef.current(deltaX * deltaSeconds, deltaY * deltaSeconds);
      }
    };

    const tick = (timestamp: number) => {
      frameId = 0;
      if (pressedKeys.size === 0) {
        lastTimestamp = 0;
        return;
      }
      const deltaSeconds = lastTimestamp
        ? Math.min(0.1, Math.max(0, (timestamp - lastTimestamp) / 1000))
        : 0;
      lastTimestamp = timestamp;
      applyHeldKeys(deltaSeconds);
      frameId = window.requestAnimationFrame(tick);
    };

    const ensureLoop = () => {
      if (frameId !== 0) return;
      lastTimestamp = 0;
      frameId = window.requestAnimationFrame(tick);
    };

    const clearPressedKeys = () => {
      pressedKeys.clear();
      if (frameId !== 0) {
        window.cancelAnimationFrame(frameId);
        frameId = 0;
      }
      lastTimestamp = 0;
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      if (event.isComposing) return;
      if (event.target instanceof HTMLElement) {
        if (
          event.target.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)
        ) {
          return;
        }
      }
      const key = event.key.toLowerCase();
      if (!isPanKey(key)) return;
      event.preventDefault();
      if (event.repeat) return;
      pressedKeys.add(key);
      ensureLoop();
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (!pressedKeys.delete(key)) return;
      if (pressedKeys.size === 0) {
        if (frameId !== 0) {
          window.cancelAnimationFrame(frameId);
          frameId = 0;
        }
        lastTimestamp = 0;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) clearPressedKeys();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', clearPressedKeys);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      clearPressedKeys();
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', clearPressedKeys);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const resetView = useCallback(() => {
    if (map3dMounted && map3dControllerRef.current) {
      // 「回到当前位置」：3D 渲染下跳到当前账号玩家位置（或默认位置），与重置俯仰角区分。
      map3dControllerRef.current.focusLocation(
        preferredCurrentLocation[0],
        preferredCurrentLocation[1],
      );
      return;
    }
    setMapView((current) =>
      fitCoordinatesToMapView(
        [preferredCurrentLocation],
        { ...current, zoom: mapDefaults.defaultZoom },
        viewportSize,
        0,
        effectiveMapVisibleRect,
      ),
    );
  }, [effectiveMapVisibleRect, map3dMounted, preferredCurrentLocation, viewportSize]);

  /** 2D 平视模式下 3D 相机把中心/缩放同步回 mapView，保证 2D 覆盖层与点击拾取对齐。 */
  const handleMap3dViewChange = useCallback((view: { x: number; z: number; zoom: number }) => {
    setMapView((current) => {
      const zoom = clampZoom(view.zoom);
      if (
        Math.abs(current.centerX - view.x) < 0.6 &&
        Math.abs(current.centerZ - view.z) < 0.6 &&
        Math.abs(current.zoom - zoom) < 0.004
      ) {
        return current;
      }
      return { ...current, centerX: view.x, centerZ: view.z, zoom };
    });
  }, []);

  // 移动端侧边操作栏开启后，地图右侧竖排工具条整体移入侧栏。
  const mobileActionRailItems = useMemo<MobileActionRailItem[]>(
    () =>
      mobileActionRail?.enabled
        ? [
            {
              id: 'rail-map-zoom-out',
              group: 'page',
              order: 10,
              priority: 70,
              label: t('map.toolbar.zoomOut'),
              icon: 'remove',
              onClick: () => zoomBy(-0.5),
            },
            {
              id: 'rail-map-zoom-in',
              group: 'page',
              order: 20,
              priority: 71,
              label: t('map.toolbar.zoomIn'),
              icon: 'add',
              onClick: () => zoomBy(0.5),
            },
            {
              id: 'rail-map-reset',
              group: 'page',
              order: 30,
              priority: 72,
              label: t('map.toolbar.reset'),
              icon: 'my_location',
              onClick: resetView,
            },
            ...(webglRenderAvailable
              ? [
                  {
                    id: 'rail-map-3d',
                    group: 'page' as const,
                    order: 32,
                    priority: 73,
                    label: t('map.toolbar.toggle3d'),
                    icon: 'view_in_ar',
                    active: map3dActive,
                    onClick: toggleMap3d,
                  },
                ]
              : []),
            {
              id: 'rail-map-measure',
              group: 'page',
              order: 35,
              priority: 75,
              label: t('map.measure.entry'),
              icon: 'straighten',
              active: measureMode !== null,
              onClick: () => {
                if (measureMode) {
                  exitMeasure();
                } else {
                  startMeasure();
                }
              },
            },
            {
              id: 'rail-map-layers',
              group: 'page',
              order: 40,
              priority: 80,
              label: t('map.layer.open'),
              icon: 'layers',
              active: layerPanelOpen,
              onClick: () => setLayerPanelOpen((current) => !current),
            },
          ]
        : [],
    [
      layerPanelOpen,
      map3dActive,
      measureMode,
      mobileActionRail?.enabled,
      resetView,
      t,
      toggleMap3d,
      webglRenderAvailable,
      zoomBy,
    ],
  );

  useEffect(() => {
    if (!mobileActionRail) {
      return;
    }
    mobileActionRail.registerItems('map-stage', mobileActionRailItems);
  }, [mobileActionRail, mobileActionRailItems]);

  const closePoiDetails = useCallback(() => {
    setFocusedMarkerId(null);
    const origin = poiReturnFocusRef.current;
    const target = origin?.isConnected && origin !== document.body ? origin : viewportRef.current;
    target?.focus({ preventScroll: true });
    poiReturnFocusRef.current = null;
  }, []);

  // POI 详情打开期间在 document 捕获阶段兜底处理 Esc。全局快捷键桥监听在 window 冒泡阶段，
  // 更早的 preventDefault / stopPropagation 或输入法组合态（isComposing）会让它提前返回，
  // 表现为详情按 Esc 关不掉。这里只在本面板是最上层时关闭，上层弹层仍按既有顺序先消费 Esc。
  useEffect(() => {
    if (!focusedMarkerId) {
      return undefined;
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && event.key !== 'Esc' && event.keyCode !== 27) {
        return;
      }
      if (event.defaultPrevented) {
        return;
      }
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      // 全局搜索、快捷键面板和原生 dialog 自带 Esc 处理，避免一次按键同时关掉两层。
      if (document.querySelector('.global-search-panel, .shortcut-dialog, dialog[open]')) {
        return;
      }
      // 与 shortcutCommand 的关闭顺序保持一致：这些弹层在上，先让它们消费 Esc。
      if (
        shareTarget ||
        poiCoordinatePickMode ||
        poiSubmitDialogOpen ||
        layerPanelOpen ||
        lineInfoDialogOpen ||
        routePlanDraft
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      closePoiDetails();
    };

    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [
    closePoiDetails,
    focusedMarkerId,
    layerPanelOpen,
    lineInfoDialogOpen,
    poiCoordinatePickMode,
    poiSubmitDialogOpen,
    routePlanDraft,
    shareTarget,
  ]);

  // 快捷键处理函数随渲染更新，订阅只建立一次，避免弹层状态变化时反复解绑/重绑。
  const shortcutCommandRef = useRef<
    (
      command:
        | 'focus_search'
        | 'reset_view'
        | 'toggle_layers'
        | 'toggle_favorite'
        | 'search_nearby'
        | 'random_explore'
        | 'dismiss',
    ) => void
  >(() => undefined);
  shortcutCommandRef.current = (command) => {
    if (command === 'focus_search') {
      setMarkerListExpanded(true);
      searchInputRef.current?.focus();
      return;
    }

    if (command === 'random_explore') {
      triggerRandomExplore();
      return;
    }

    if (command === 'reset_view') {
      resetView();
      return;
    }

    if (command === 'toggle_layers') {
      setLayerPanelOpen((current) => !current);
      return;
    }

    if (command === 'toggle_favorite') {
      if (
        !shareTarget &&
        !poiSubmitDialogOpen &&
        !layerPanelOpen &&
        focusedMarker &&
        isCenterableMarker(focusedMarker)
      ) {
        toggleFavoriteMarker(focusedMarker);
      }
      return;
    }

    if (command === 'search_nearby') {
      if (
        !shareTarget &&
        !poiSubmitDialogOpen &&
        !layerPanelOpen &&
        focusedMarker &&
        isCenterableMarker(focusedMarker)
      ) {
        startNearbySearch(focusedMarker);
      }
      return;
    }

    // 按视觉层级从高到低逐层关闭，保证一次 Esc 只收起最上面的一层。
    if (shareTarget) {
      setShareTarget(null);
      return;
    }
    if (measureMode) {
      exitMeasure();
      return;
    }
    if (poiCoordinatePickMode) {
      setPoiCoordinatePickMode(false);
      return;
    }
    if (poiSubmitDialogOpen) {
      setPoiSubmitDialogOpen(false);
      return;
    }
    if (layerPanelOpen) {
      setLayerPanelOpen(false);
      return;
    }
    if (routePlanDraft) {
      setRoutePlanDraft(null);
      setEditingRouteEndpoint(null);
      setRouteEndpointQuery('');
      return;
    }
    if (lineInfoDialogOpen) {
      setLineInfoDialogOpen(false);
      return;
    }
    if (focusedMarkerId) {
      closePoiDetails();
      return;
    }
    if (selectedAdministrativeAreaId) {
      setSelectedAdministrativeAreaId(null);
      return;
    }
    if (nearbySearchCenter) {
      setNearbySearchCenter(null);
    }
  };

  useEffect(
    () => subscribeMapViewShortcutRequested(({ command }) => shortcutCommandRef.current(command)),
    [],
  );

  const focusMapMarker = useCallback(
    (marker: CenterableMarker) => {
      const origin = document.activeElement;
      if (origin instanceof HTMLElement && !origin.closest('.map-poi-detail-panel')) {
        poiReturnFocusRef.current = origin;
      }
      setMapView((current) =>
        fitAreaMarkerToMapView(marker, current, viewportSize, effectiveMapVisibleRect, {
          courtyardAreaIds,
          perspectiveEnabled: false,
        }),
      );
      setFocusedMarkerId(marker.id);
      setSelectedAdministrativeAreaId(null);
      setPoiDetailTab('summary');
      setPoiDetailCollapsed(false);
      setNearbySearchCenter(null);
    },
    [courtyardAreaIds, effectiveMapVisibleRect, viewportSize],
  );

  // A query token survives the map chunk loading and also works from other pages.
  useEffect(() => {
    if (!luckyRequest) return;
    luckyRequiredReloadRef.current = exploreReload;
    if (loadStatus === 'unavailable' || transitLoadStatus === 'unavailable') {
      luckyRequiredReloadRef.current = exploreReload + 1;
      setExploreReload(exploreReload + 1);
    }
    const timer = window.setTimeout(() => {
      if (handledLuckyRef.current !== luckyRequest) {
        handledLuckyRef.current = luckyRequest;
        setExplorePending(false);
        publishToastRequested({ message: t('map.explore.failed'), tone: 'warning' });
      }
    }, 15000);
    return () => window.clearTimeout(timer);
    // The request token is the trigger; data updates must not start another request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [luckyRequest]);

  const luckyCandidates = useMemo(
    () => buildExploreCandidates(canonicalCenterableMarkers, localizedTransitOverview?.lines ?? []),
    [canonicalCenterableMarkers, localizedTransitOverview],
  );

  useEffect(() => {
    if (
      !luckyRequest ||
      handledLuckyRef.current === luckyRequest ||
      mapCompletedReload < luckyRequiredReloadRef.current ||
      transitCompletedReload < luckyRequiredReloadRef.current ||
      viewportSize.width <= 0 ||
      viewportSize.height <= 0
    )
      return;
    handledLuckyRef.current = luckyRequest;
    if (loadStatus !== 'ready' || transitLoadStatus !== 'ready') {
      setExplorePending(false);
      publishToastRequested({ message: t('map.explore.failed'), tone: 'warning' });
      return;
    }

    // 随机结果统一由服务端接口产出，保证与分享图、其他端使用同一套筛选规则；
    // 接口不可用时回退本地候选，避免「手气不错」整体不可用。
    void (async () => {
      let target: CenterableMarker | undefined;
      try {
        const params = new URLSearchParams();
        if (lastLuckyMarkerRef.current) {
          params.set('exclude', lastLuckyMarkerRef.current);
        }
        const query = params.toString();
        const response = await fetch(appPath(`/api/map/random-poi${query ? `?${query}` : ''}`));
        if (response.ok) {
          const payload = (await response.json()) as { poi?: { id?: string } };
          target = luckyCandidates.find((item) => item.id === payload.poi?.id);
        }
      } catch {
        // 网络失败由下面的本地候选兜底。
      }
      setExplorePending(false);
      target ??= pickExploreCandidate(luckyCandidates, lastLuckyMarkerRef.current);
      if (!target) {
        publishToastRequested({ message: t('map.explore.empty'), tone: 'info' });
        return;
      }
      lastLuckyMarkerRef.current = target.id;
      setRoutePlanDraft(null);
      setEditingRouteEndpoint(null);
      setMarkerQuery('');
      setMarkersVisible(true);
      setLinearFeaturesVisible(true);
      setLayerPanelOpen(false);
      focusMapMarker(target);
      publishToastRequested({
        message: t('map.explore.found', { name: target.label }),
        tone: 'success',
        durationMs: 1500,
        dedupeKey: 'map-lucky-result',
      });
    })();
  }, [
    luckyRequest,
    mapCompletedReload,
    transitCompletedReload,
    loadStatus,
    transitLoadStatus,
    luckyCandidates,
    focusMapMarker,
    viewportSize.width,
    viewportSize.height,
    t,
  ]);

  useEffect(() => {
    if (!sharedMarkerFocusKey) {
      if (appliedSharedMarkerFocusKey) {
        setAppliedSharedMarkerFocusKey(null);
      }
      return;
    }

    if (
      appliedSharedMarkerFocusKey === sharedMarkerFocusKey ||
      markerSnapshot.length === 0 ||
      viewportSize.width <= 0 ||
      viewportSize.height <= 0
    ) {
      return;
    }

    const marker = findMapMarkerBySharedFocusKey(markerSnapshot, sharedMarkerFocusKey);
    if (marker && isCenterableMarker(marker)) {
      focusMapMarker(marker);
      setAppliedSharedMarkerFocusKey(sharedMarkerFocusKey);
    }
  }, [
    appliedSharedMarkerFocusKey,
    focusMapMarker,
    markerSnapshot,
    sharedMarkerFocusKey,
    viewportSize.height,
    viewportSize.width,
  ]);

  useEffect(() => {
    if (!sharedRoutePlan) {
      if (appliedSharedRoutePlanKey) {
        setAppliedSharedRoutePlanKey(null);
      }
      return;
    }

    if (
      appliedSharedRoutePlanKey === sharedRoutePlan.key ||
      viewportSize.width <= 0 ||
      viewportSize.height <= 0
    ) {
      return;
    }

    const sharedDraftOriginMarker = sharedRoutePlan.draft.originId
      ? centerableMarkerById.get(sharedRoutePlan.draft.originId)
      : undefined;
    const sharedDraftDestinationMarker = sharedRoutePlan.draft.destinationId
      ? centerableMarkerById.get(sharedRoutePlan.draft.destinationId)
      : undefined;
    if (
      sharedDraftOriginMarker &&
      sharedDraftDestinationMarker &&
      isLinearDetailMarker(sharedDraftOriginMarker) &&
      isLinearDetailMarker(sharedDraftDestinationMarker)
    ) {
      publishToastRequested({
        dedupeKey: 'map-route-linear-endpoint',
        message: t('map.route.linearEndpointBlocked'),
        tone: 'error',
      });
      setAppliedSharedRoutePlanKey(sharedRoutePlan.key);
      return;
    }

    setRoutePlanDraft(sharedRoutePlan.draft);
    setRouteTransportModes(sharedRoutePlan.enabledModes);
    setSelectedRouteOptionId(sharedRoutePlan.selectedOptionId ?? null);
    setRoutePlanCollapsed(false);
    setEditingRouteEndpoint(null);
    setRouteEndpointQuery('');
    setNearbySearchCenter(null);
    setFocusedMarkerId(null);
    setMapView((current) =>
      fitRouteDraftToMapView(sharedRoutePlan.draft, current, viewportSize, effectiveMapVisibleRect),
    );
    setAppliedSharedRoutePlanKey(sharedRoutePlan.key);
  }, [
    appliedSharedRoutePlanKey,
    centerableMarkerById,
    effectiveMapVisibleRect,
    sharedRoutePlan,
    t,
    viewportSize,
  ]);

  useEffect(() => {
    if (!sharedCoordinateFocus) {
      if (appliedSharedCoordinateFocusKey) {
        setAppliedSharedCoordinateFocusKey(null);
      }
      return;
    }

    if (
      appliedSharedCoordinateFocusKey === sharedCoordinateFocus.key ||
      viewportSize.width <= 0 ||
      viewportSize.height <= 0
    ) {
      return;
    }

    setFocusedMarkerId(null);
    setRoutePlanDraft(null);
    setEditingRouteEndpoint(null);
    setRouteEndpointQuery('');
    setNearbySearchCenter(null);
    setMapView((current) =>
      fitCoordinatesToMapView(
        [sharedCoordinateFocus.coordinate],
        { ...current, zoom: Math.max(current.zoom, mapDefaults.defaultZoom) },
        viewportSize,
        0,
        effectiveMapVisibleRect,
      ),
    );
    setAppliedSharedCoordinateFocusKey(sharedCoordinateFocus.key);
  }, [
    appliedSharedCoordinateFocusKey,
    effectiveMapVisibleRect,
    sharedCoordinateFocus,
    viewportSize,
  ]);

  const toggleFavoriteMarker = (marker: CenterableMarker) => {
    const label = formatMarkerDisplayName(marker.label);
    const next = new Set(favoriteMarkerIds);

    if (next.has(marker.id)) {
      next.delete(marker.id);
      setPoiActionStatus(t('map.poi.unfavoriteStatus', { name: label }));
    } else {
      next.add(marker.id);
      setPoiActionStatus(t('map.poi.favoriteStatus', { name: label }));
    }

    setFavoriteMarkerIds(next);
    writeMapFavoriteMarkerIds([...next]);
  };

  const shareMarker = (marker: CenterableMarker) => {
    setShareTarget({ kind: 'marker', marker });
  };

  const shareRoutePlan = () => {
    if (!routePlanDraft) {
      return;
    }

    setShareTarget({
      draft: routePlanDraft,
      enabledModes: routeTransportModes,
      kind: 'route',
      option: selectedRouteOption,
    });
  };

  const focusTransitLineById = (lineId: string) => {
    const lineMarker = transitLineMarkers.find(
      (marker) => marker.id === `transit-line-${lineId}` || marker.id === lineId,
    );
    if (!lineMarker) {
      return;
    }

    focusMapMarker(lineMarker);
  };

  const focusTransitStationStop = (line: TransitOverviewLine, stationName: string) => {
    const stationMarker = findTransitStationMarkerForLine(
      pointMarkers,
      stationName,
      line,
      stationConnectionIndex,
    );
    if (stationMarker) {
      focusMapMarker(stationMarker);
    }
  };

  const focusTransitStationView = (line: TransitOverviewLine, stationName: string) => {
    const stationMarker = findTransitStationMarkerForLine(
      pointMarkers,
      stationName,
      line,
      stationConnectionIndex,
    );
    const center = stationMarker ? getMarkerCenter(stationMarker) : undefined;
    if (!center) {
      return;
    }

    setMapView((current) => {
      const targetZoom = clampZoom(Math.max(current.zoom, transitStationFocusZoom));
      const scale = getScale(targetZoom);
      const visibleRect = normalizeMapVisibleRect(effectiveMapVisibleRect, viewportSize);
      const visibleCenterX = (visibleRect.left + visibleRect.right) / 2;
      const visibleCenterY = (visibleRect.top + visibleRect.bottom) / 2;
      return {
        ...current,
        zoom: targetZoom,
        centerX: center[0] - (visibleCenterX - viewportSize.width / 2) / scale,
        centerZ: center[1] - (visibleCenterY - viewportSize.height / 2) / scale,
      };
    });
  };

  const startDragGesture = (pointerId: number, clientX: number, clientY: number, view: MapView) => {
    dragRef.current = {
      pointerId,
      startX: clientX,
      startY: clientY,
      centerX: view.centerX,
      centerZ: view.centerZ,
    };
  };

  const startPinchGesture = (target: HTMLDivElement) => {
    const points = getPinchPoints(activePointersRef.current);
    if (!points) {
      return;
    }

    const rect = target.getBoundingClientRect();
    const midpoint = getMidpoint(points.left, points.right);
    const screenX = midpoint.x - rect.left;
    const screenY = midpoint.y - rect.top;
    const currentView = mapViewRef.current;
    pinchRef.current = {
      pointerIds: [points.left.id, points.right.id],
      startDistance: Math.max(1, getPointerDistance(points.left, points.right)),
      startZoom: currentView.zoom,
      anchorWorld: screenToWorld(screenX, screenY, currentView, viewportSize),
    };
  };

  const updatePinchGesture = (target: HTMLDivElement) => {
    const pinch = pinchRef.current;
    if (!pinch) {
      return;
    }

    const left = activePointersRef.current.get(pinch.pointerIds[0]);
    const right = activePointersRef.current.get(pinch.pointerIds[1]);
    if (!left || !right) {
      return;
    }

    const rect = target.getBoundingClientRect();
    const midpoint = getMidpoint(left, right);
    const distance = Math.max(1, getPointerDistance(left, right));
    const nextZoom = clampZoom(pinch.startZoom + Math.log2(distance / pinch.startDistance));
    const nextScale = getScale(nextZoom);
    const screenX = midpoint.x - rect.left;
    const screenY = midpoint.y - rect.top;
    routeManuallyZoomedRef.current = true;
    setMapView({
      zoom: nextZoom,
      centerX: pinch.anchorWorld.x - (screenX - viewportSize.width / 2) / nextScale,
      centerZ: pinch.anchorWorld.z - (screenY - viewportSize.height / 2) / nextScale,
    });
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }

    updateCursorWorld(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const markerId =
      editingRouteEndpoint || poiCoordinatePickMode
        ? undefined
        : getPointerTargetMapMarkerId(event.target);
    tapRef.current =
      !measureMode && (editingRouteEndpoint || poiCoordinatePickMode || markerId)
        ? {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            markerId,
          }
        : null;

    if (activePointersRef.current.size >= 2) {
      dragRef.current = null;
      tapRef.current = null;
      startPinchGesture(event.currentTarget);
      return;
    }

    startDragGesture(event.pointerId, event.clientX, event.clientY, mapViewRef.current);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    updateCursorWorld(event);
    if (activePointersRef.current.has(event.pointerId)) {
      activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (
      tapRef.current?.pointerId === event.pointerId &&
      getPointerDistance(
        { x: tapRef.current.startX, y: tapRef.current.startY },
        { x: event.clientX, y: event.clientY },
      ) > 8
    ) {
      // 从标记/标签上开始拖动时按地图平移处理，并抑制松手后的点击选中。
      if (tapRef.current.markerId) {
        const draggedMarkerId = tapRef.current.markerId;
        suppressedMarkerClickRef.current = draggedMarkerId;
        window.setTimeout(() => {
          if (suppressedMarkerClickRef.current === draggedMarkerId) {
            suppressedMarkerClickRef.current = null;
          }
        }, 300);
      }
      tapRef.current = null;
    }

    if (pinchRef.current && activePointersRef.current.size >= 2) {
      tapRef.current = null;
      updatePinchGesture(event.currentTarget);
      return;
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    const scale = getScale(mapView.zoom);
    setMapView((current) => ({
      ...current,
      centerX: drag.centerX - (event.clientX - drag.startX) / scale,
      centerZ: drag.centerZ - (event.clientY - drag.startY) / scale,
    }));
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const wasPinching = pinchRef.current?.pointerIds.includes(event.pointerId) ?? false;
    const tap = tapRef.current;
    if (tap?.pointerId === event.pointerId) {
      tapRef.current = null;
      if (!wasPinching && tap.markerId) {
        const marker = centerableMarkers.find((item) => item.id === tap.markerId);
        if (marker) {
          suppressedMarkerClickRef.current = marker.id;
          window.setTimeout(() => {
            if (suppressedMarkerClickRef.current === marker.id) {
              suppressedMarkerClickRef.current = null;
            }
          }, 300);
          handleMapMarkerActivate(marker);
        }
      } else if (!wasPinching && (editingRouteEndpoint || poiCoordinatePickMode)) {
        const rect = event.currentTarget.getBoundingClientRect();
        const coordinates = toCoordinatePair(
          screenToWorld(
            event.clientX - rect.left,
            event.clientY - rect.top,
            mapViewRef.current,
            viewportSize,
          ),
        );
        if (editingRouteEndpoint) {
          applyRouteEndpointCoordinate(editingRouteEndpoint, coordinates);
        } else {
          applyPoiCoordinateFromMap(coordinates);
        }
      }
    }

    activePointersRef.current.delete(event.pointerId);
    if (wasPinching) {
      pinchRef.current = null;
      const remaining = Array.from(activePointersRef.current.entries())[0];
      if (remaining) {
        startDragGesture(remaining[0], remaining[1].x, remaining[1].y, mapViewRef.current);
      }
    }

    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
    }
  };

  const handlePointerLeave = () => {
    if (!dragRef.current) {
      setCursorWorld(null);
    }
  };

  const updateCursorWorld = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setCursorWorld(
      screenToWorld(event.clientX - rect.left, event.clientY - rect.top, mapView, viewportSize),
    );
  };

  const beginPoiCoordinatePick = () => {
    // 坐标拾取与测量互斥，避免拾取点击被测量模式吞掉。
    if (measureMode) {
      exitMeasure();
    }
    setPoiCoordinatePickMode(true);
    setPoiSubmitDialogOpen(false);
    setPoiSubmitStatus(t('map.poiSubmit.pickPrompt'));
  };

  const applyPoiCoordinateFromMap = (coordinates: [number, number]) => {
    setPoiX(String(Math.round(coordinates[0])));
    setPoiZ(String(Math.round(coordinates[1])));
    setPoiCoordinatePickMode(false);
    setPoiSubmitDialogOpen(true);
    setPoiSubmitStatus(t('map.poiSubmit.pickDone', { point: formatPoint(coordinates) }));
  };

  const updatePoiAddress = (address: string) => {
    setPoiAddress(address);
    const matched = findPoiAddressRoadMarkers(address, roadTraceSource);
    setPoiAddressRoadMarkerId((current) => {
      if (matched.length === 1) {
        return matched[0]?.id ?? '';
      }
      return matched.some((marker) => marker.id === current) ? current : '';
    });
  };

  const submitPoi = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPoiSubmitStatus('');
    const x = Number(poiX);
    const z = Number(poiZ);

    if (!poiTitle.trim() || !poiCategoryId || !Number.isFinite(x) || !Number.isFinite(z)) {
      setPoiSubmitStatus(t('map.poiSubmit.invalid'));
      return;
    }
    if (poiFacilities.some((facility) => !facility.description.trim())) {
      setPoiSubmitStatus(t('map.poiSubmit.invalidFacility'));
      return;
    }

    setPoiSubmitBusy(true);
    try {
      const externalImageUrl = poiImageUrl.trim();
      if (poiImageFiles.length + (externalImageUrl ? 1 : 0) > 12) {
        setPoiSubmitStatus(t('map.poiSubmit.tooManyImages'));
        return;
      }
      const uploadedImageUrls: string[] = [];
      for (const imageFile of poiImageFiles) {
        const imageBody = new FormData();
        imageBody.append('file', imageFile);
        const imageResponse = await fetch(appPath('/api/map/poi-submission-images/upload'), {
          method: 'POST',
          body: imageBody,
        });
        const imageData = (await imageResponse.json()) as {
          imageUrl?: string;
          message?: string;
        };
        if (publishLoginRequiredForResponse(imageResponse)) {
          return;
        }
        if (!imageResponse.ok || !imageData.imageUrl) {
          setPoiSubmitStatus(imageData.message ?? t('map.poiSubmit.imageUploadFailed'));
          return;
        }
        uploadedImageUrls.push(imageData.imageUrl);
      }
      const imageUrls = [externalImageUrl, ...uploadedImageUrls].filter(Boolean);

      const response = await fetch(appPath('/api/map/poi-submissions'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: poiTitle,
          categoryId: poiCategoryId,
          description: poiDescription.trim() || undefined,
          href: poiHref.trim() || undefined,
          imageUrls: imageUrls.length > 0 ? imageUrls : undefined,
          imageUrl: imageUrls[0],
          visibility: 'public_pending_review',
          geometry: {
            type: 'Point',
            coordinates: [x, z],
          },
          openingHours: poiOpeningHours.trim() || undefined,
          address: poiAddress.trim() || undefined,
          floorLabel: poiFloorLabel.trim() || undefined,
          addressRoadMarkerId: poiAddressRoadMarkerId || undefined,
          facilities: poiFacilities.length > 0 ? poiFacilities : undefined,
        }),
      });
      const data = (await response.json()) as { message?: string };
      if (publishLoginRequiredForResponse(response)) {
        return;
      }
      if (!response.ok) {
        setPoiSubmitStatus(data.message ?? t('map.poiSubmit.submitFailed'));
        return;
      }

      setPoiTitle('');
      setPoiDescription('');
      setPoiHref('');
      setPoiImageUrl('');
      setPoiImageFiles([]);
      setPoiImageFileInputKey((current) => current + 1);
      setPoiX('');
      setPoiZ('');
      setPoiOpeningHours('');
      setPoiAddress('');
      setPoiFloorLabel('');
      setPoiAddressRoadMarkerId('');
      setPoiFacilities([]);
      setPoiSubmitStatus(t('map.poiSubmit.success'));
      setPoiSubmitDialogOpen(false);
      publishAdminDataChanged({
        resource: 'poi',
        reason: 'submission_created',
        occurredAt: new Date().toISOString(),
      });
    } finally {
      setPoiSubmitBusy(false);
    }
  };

  interface ResolvedLinearRouteEndpoint {
    coordinate: [number, number];
    label: string;
  }

  const isLinearRouteEndpointId = (markerId: string | undefined): boolean => {
    const marker = markerId ? centerableMarkerById.get(markerId) : undefined;
    return marker ? isLinearDetailMarker(marker) : false;
  };

  const resolveLinearRouteEndpoint = (
    marker: CenterableMarker,
    endpoint: RouteEndpointKind,
    reference: [number, number],
  ): ResolvedLinearRouteEndpoint | undefined => {
    if (isTransitLineMarker(marker)) {
      const line = findTransitLineByMarker(marker, transitLineLookup);
      if (line) {
        const mode = isRouteTransportMode(line.mode) ? line.mode : 'walk';
        const stationMarkerIndex = buildTransitStationMarkerIndex(pointMarkers);
        const stops = (
          line.stationStops && line.stationStops.length > 0
            ? line.stationStops
            : line.stationNames.map((stationName, sequence) => ({
                stationName,
                displayStationName: line.displayStationNames?.[sequence],
                operationStatus: 'operating' as const,
                sequence,
              }))
        )
          .map((stop) => {
            const stationMarker = findTransitStationMarker(
              stop,
              stationMarkerIndex,
              pointMarkers,
              mode,
            );
            const center = stationMarker ? getMarkerCenter(stationMarker) : undefined;
            return center
              ? {
                  center,
                  name: stop.displayStationName ?? stop.stationName,
                }
              : undefined;
          })
          .filter((stop): stop is { center: [number, number]; name: string } => Boolean(stop));
        if (stops.length > 0) {
          const candidates =
            endpoint === 'origin' && stops.length > 1
              ? [stops[0]!, stops[stops.length - 1]!]
              : stops;
          const nearest = candidates.reduce((best, stop) =>
            getCoordinateDistance(stop.center, reference) <
            getCoordinateDistance(best.center, reference)
              ? stop
              : best,
          );
          return {
            coordinate: nearest.center,
            label: `${formatMarkerDisplayName(marker.label)}（${formatMarkerDisplayName(nearest.name)}）`,
          };
        }
      }
    }

    if (isRoadEndpointGroupMarker(marker)) {
      const chain = getLinearMarkerChain(marker);
      const coordinate =
        endpoint === 'origin'
          ? findNearestChainEndpoint(reference, chain)
          : findCoordinateChainProjection(reference, chain)?.coordinate;
      if (coordinate) {
        return { coordinate, label: formatMarkerDisplayName(marker.label) };
      }
    }

    return undefined;
  };

  const normalizeLinearRoutePlanDraft = (draft: RoutePlanDraft): RoutePlanDraft => {
    const originMarker = draft.originId ? centerableMarkerById.get(draft.originId) : undefined;
    const destinationMarker = draft.destinationId
      ? centerableMarkerById.get(draft.destinationId)
      : undefined;
    const originIsLinear = Boolean(originMarker && isLinearDetailMarker(originMarker));
    const destinationIsLinear = Boolean(
      destinationMarker && isLinearDetailMarker(destinationMarker),
    );

    // 起点和终点不能同时为线性 POI；入口处已拦截，这里只做防御。
    if (!originIsLinear && !destinationIsLinear) {
      return draft;
    }
    if (originIsLinear && destinationIsLinear) {
      return draft;
    }

    let next = draft;
    if (destinationIsLinear && destinationMarker) {
      const resolved = resolveLinearRouteEndpoint(
        destinationMarker,
        'destination',
        draft.originRaw ?? draft.origin,
      );
      if (resolved) {
        next = {
          ...next,
          destination: resolved.coordinate,
          destinationLabel: resolved.label,
          destinationAccessId: undefined,
          destinationAccessLabel: undefined,
          destinationRaw: undefined,
        };
      }
    }

    if (originIsLinear && originMarker) {
      const resolved = resolveLinearRouteEndpoint(
        originMarker,
        'origin',
        next.destinationRaw ?? next.destination,
      );
      if (resolved) {
        next = {
          ...next,
          origin: resolved.coordinate,
          originLabel: resolved.label,
          originAccessId: undefined,
          originAccessLabel: undefined,
          originRaw: undefined,
        };
      }
    }

    return next;
  };

  const createRoutePlanDraft = (marker: CenterableMarker) => {
    // 未开通/已关闭的线路不开放导航：线路标记上的状态可直接拦截，键盘快捷键也绕不过去。
    if (marker.transitOperationStatus === 'planned' || marker.transitOperationStatus === 'closed') {
      return;
    }
    if (isTransitLineMarker(marker)) {
      const line = findTransitLineByMarker(marker, transitLineLookup);
      if (line && (line.operationStatus === 'planned' || line.operationStatus === 'closed')) {
        return;
      }
    }
    const origin = preferredCurrentLocation;
    const resolvedDestination = isLinearDetailMarker(marker)
      ? resolveLinearRouteEndpoint(marker, 'destination', origin)
      : undefined;
    const destination = resolvedDestination?.coordinate ?? getMarkerCenter(marker);
    if (!destination) {
      return;
    }

    setRoutePlanDraft({
      destinationId: marker.id,
      originId: currentAccountLocationMarker?.id,
      originLabel: currentAccountLocationMarker
        ? t('map.location.currentAccount', {
            name:
              currentAccountLocationMarker.playerLocation?.serverAccountName ??
              currentAccountLocationMarker.label,
          })
        : t('map.route.currentLocation'),
      destinationLabel: resolvedDestination?.label ?? formatMarkerDisplayName(marker.label),
      destination,
      origin,
    });
    setRoutePlanCollapsed(false);
    setSelectedRouteOptionId(null);
    setEditingRouteEndpoint(null);
    setRouteEndpointQuery('');
  };

  /** 搜索栏的「路线规划」按钮：打开空白起终点面板；已有草稿则直接展开。 */
  const openRoutePlanPanelFromSearch = () => {
    if (!routePlanDraft) {
      const center: [number, number] = [mapView.centerX, mapView.centerZ];
      setRoutePlanDraft({
        origin: center,
        destination: center,
        originLabel: '',
        destinationLabel: '',
        awaitingEndpoints: true,
      });
    }
    setRoutePlanCollapsed(false);
    setSelectedRouteOptionId(null);
    setEditingRouteEndpoint(null);
    setRouteEndpointQuery('');
  };

  const updateRoutePlanOriginToMapCenter = () => {
    setRoutePlanDraft((current) => {
      if (!current) return current;
      const normalized = normalizeLinearRoutePlanDraft({
        ...current,
        originId: undefined,
        origin: [mapView.centerX, mapView.centerZ],
        originLabel: formatPoint([mapView.centerX, mapView.centerZ]),
      });
      return {
        ...normalized,
        awaitingEndpoints: !(normalized.originLabel && normalized.destinationLabel),
      };
    });
    setEditingRouteEndpoint(null);
    setRouteEndpointQuery('');
    setSelectedRouteOptionId(null);
  };

  const swapRoutePlanEndpoints = () => {
    if (
      isLinearRouteEndpointId(routePlanDraft?.originId) &&
      isLinearRouteEndpointId(routePlanDraft?.destinationId)
    ) {
      publishToastRequested({
        dedupeKey: 'map-route-linear-endpoint',
        message: t('map.route.linearEndpointBlocked'),
        tone: 'error',
      });
      return;
    }

    setRoutePlanDraft((current) =>
      current
        ? normalizeLinearRoutePlanDraft({
            ...current,
            destinationId: current.originId,
            originId: current.destinationId,
            origin: current.destination,
            originLabel: current.destinationLabel,
            destination: current.origin,
            destinationLabel: current.originLabel,
            destinationAccessId: current.originAccessId,
            originAccessId: current.destinationAccessId,
            destinationAccessLabel: current.originAccessLabel,
            originAccessLabel: current.destinationAccessLabel,
            destinationRaw: current.originRaw,
            originRaw: current.destinationRaw,
          })
        : current,
    );
    setSelectedRouteOptionId(null);
    setEditingRouteEndpoint(null);
    setRouteEndpointQuery('');
  };

  useEffect(
    () =>
      subscribeMapRouteShortcutRequested(({ command }) => {
        if (command === 'swap_endpoints' && routePlanDraft) {
          swapRoutePlanEndpoints();
          return;
        }

        if (
          command === 'plan_focused_marker' &&
          !routePlanDraft &&
          focusedMarker &&
          isCenterableMarker(focusedMarker)
        ) {
          createRoutePlanDraft(focusedMarker);
        }
      }),
    [focusedMarker, routePlanDraft],
  );

  const beginRouteEndpointEdit = (endpoint: RouteEndpointKind) => {
    // 端点编辑依赖地图点击，与测量模式互斥。
    if (measureMode) {
      exitMeasure();
    }
    setEditingRouteEndpoint(endpoint);
    setRouteEndpointQuery('');
    setRoutePlanCollapsed(false);
  };

  const applyRouteEndpointMarker = (endpoint: RouteEndpointKind, marker: CenterableMarker) => {
    const center = getMarkerCenter(marker);
    if (!center) {
      return;
    }

    const otherIsLinear =
      endpoint === 'origin'
        ? isLinearRouteEndpointId(routePlanDraft?.destinationId)
        : isLinearRouteEndpointId(routePlanDraft?.originId);
    if (isLinearDetailMarker(marker) && otherIsLinear) {
      publishToastRequested({
        dedupeKey: 'map-route-linear-endpoint',
        message: t('map.route.linearEndpointBlocked'),
        tone: 'error',
      });
      return;
    }

    const label = formatMarkerDisplayName(marker.label);
    setRoutePlanDraft((current) => {
      if (!current) {
        return current;
      }

      const next =
        endpoint === 'origin'
          ? {
              ...current,
              originId: marker.id,
              origin: center,
              originLabel: label,
              originAccessId: undefined,
              originAccessLabel: undefined,
              originRaw: undefined,
            }
          : {
              ...current,
              destinationId: marker.id,
              destination: center,
              destinationLabel: label,
              destinationAccessId: undefined,
              destinationAccessLabel: undefined,
              destinationRaw: undefined,
            };
      const normalized = normalizeLinearRoutePlanDraft(next);
      return {
        ...normalized,
        awaitingEndpoints: !(normalized.originLabel && normalized.destinationLabel),
      };
    });
    setFocusedMarkerId(marker.id);
    setPoiDetailCollapsed(true);
    setEditingRouteEndpoint(null);
    setRouteEndpointQuery('');
    setSelectedRouteOptionId(null);
  };

  const applyRouteEndpointCoordinate = (
    endpoint: RouteEndpointKind,
    coordinates: [number, number],
  ) => {
    const label = formatPoint(coordinates);
    setRoutePlanDraft((current) => {
      if (!current) {
        return current;
      }

      const next =
        endpoint === 'origin'
          ? {
              ...current,
              originId: undefined,
              origin: coordinates,
              originLabel: label,
              originAccessId: undefined,
              originAccessLabel: undefined,
              originRaw: undefined,
            }
          : {
              ...current,
              destinationId: undefined,
              destination: coordinates,
              destinationLabel: label,
              destinationAccessId: undefined,
              destinationAccessLabel: undefined,
              destinationRaw: undefined,
            };
      const normalized = normalizeLinearRoutePlanDraft(next);
      return {
        ...normalized,
        awaitingEndpoints: !(normalized.originLabel && normalized.destinationLabel),
      };
    });
    setEditingRouteEndpoint(null);
    setRouteEndpointQuery('');
    setSelectedRouteOptionId(null);
  };

  const handleMapMarkerActivate = (marker: CenterableMarker) => {
    // 测量模式下 POI 与路线端点点击一律让位给准星取点，退出后自动恢复。
    if (measureMode) {
      return;
    }
    if (editingRouteEndpoint) {
      applyRouteEndpointMarker(editingRouteEndpoint, marker);
      return;
    }

    focusMapMarker(marker);
  };

  const handleMapMarkerPointerDown = () => {
    // 标记和标签上的按下继续冒泡给地图视口：拖动由视口统一平移，
    // 轻点仍由视口的 tap 检测或按钮点击进入详情。
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (tapRef.current?.pointerId === event.pointerId) {
      tapRef.current = null;
    }
    handlePointerUp(event);
  };

  const handleMapMarkerClick = (marker: CenterableMarker) => {
    if (suppressedMarkerClickRef.current === marker.id) {
      suppressedMarkerClickRef.current = null;
      return;
    }
    handleMapMarkerActivate(marker);
  };

  const handleMarkerHoverStart = (markerId: string | null | undefined) => {
    if (markerId) {
      setHoveredMarkerId(markerId);
    }
  };

  const handleMarkerHoverEnd = (markerId: string | null | undefined) => {
    setHoveredMarkerId((current) => (current === markerId ? null : current));
  };

  const updateMarkerQuery = (value: string) => {
    setMarkerQuery(value);
    if (value.trim()) {
      setNearbySearchCenter(null);
    }
  };

  const startNearbySearch = (marker: CenterableMarker) => {
    const center = getMarkerCenter(marker);
    if (!center) {
      return;
    }

    const isLinear = isLinearDetailMarker(marker);
    const chain = isLinear
      ? isTransitLineMarker(marker) && focusedDirectionalTransitLineRoute?.marker.id === marker.id
        ? focusedDirectionalTransitLineRoute.marker.geometry.coordinates
        : getLinearMarkerChain(marker)
      : undefined;
    const length = chain && chain.length > 1 ? getCoordinateChainDistance(chain) : 0;

    setNearbySearchCenter({
      markerId: marker.id,
      label: formatMarkerDisplayName(marker.label),
      coordinates: center,
      chain,
      kind: isLinear ? 'linear' : 'point',
      length,
    });
    setNearbyLinearRange([0, length]);
    publishMapNearbySearchScopeChanged({ markerId: marker.id, scope: 'outside' });
    setMarkerQuery('');
    setFocusedMarkerId(null);
    setRoutePlanDraft(null);
    setEditingRouteEndpoint(null);
    setRouteEndpointQuery('');
    setMarkerListExpanded(true);
  };

  const projectedGuideMarkers = useMemo(() => {
    const markers: ProjectedGuideMarker[] = [];
    const defaultAnchor = projectCoordinateMarker(
      'default-anchor',
      currentAccountLocationMarker
        ? t('map.location.currentAccount', {
            name:
              currentAccountLocationMarker.playerLocation?.serverAccountName ??
              currentAccountLocationMarker.label,
          })
        : t('map.route.defaultView'),
      preferredCurrentLocation,
      mapView,
      viewportSize,
      32,
    );
    if (sharedCoordinateFocus) {
      const sharedMarker = projectCoordinateMarker(
        'shared-coordinate',
        sharedCoordinateFocus.label ?? formatPoint(sharedCoordinateFocus.coordinate),
        sharedCoordinateFocus.coordinate,
        mapView,
        viewportSize,
        40,
      );
      if (sharedMarker) {
        markers.push(sharedMarker);
      }
    }
    if (defaultAnchor) {
      markers.push(defaultAnchor);
    }

    return markers;
  }, [
    currentAccountLocationMarker,
    mapView,
    preferredCurrentLocation,
    sharedCoordinateFocus,
    t,
    viewportSize,
  ]);
  const hasMapOverlay =
    projectedGuideMarkers.length > 0 ||
    Boolean(visibleSelectedRouteTrace) ||
    visibleProjectedMarkers.length > 0 ||
    visibleProjectedLinearPois.length > 0 ||
    rawProjectedShapePois.length > 0 ||
    projectedAdministrativeAreas.length > 0 ||
    visibleProjectedRoadTraces.length > 0 ||
    visibleProjectedTransitTraces.length > 0;

  return (
    <section
      className={[
        'map-stage',
        `is-mode-${browseMode}`,
        focusedMarker || routeResultActive ? 'has-context-overlay' : '',
        map3dMounted ? 'is-map3d-active' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-labelledby="map-title"
    >
      <h1 id="map-title" className="sr-only">
        {t('map.title')}
      </h1>

      <aside
        className="map-control-stack map-sidebar-stack"
        aria-label={t('map.title')}
        ref={sidebarRef}
      >
        {routePlanDraft ? (
          <RoutePlanDraftCard
            draft={routePlanDraft}
            t={t}
            blockedByLinearEndpoints={routePlanHasTwoLinearEndpoints}
            collapsed={routePlanCollapsed}
            editingEndpoint={editingRouteEndpoint}
            enabledModes={routeTransportModes}
            endpointCandidates={routeEndpointCandidates}
            endpointQuery={routeEndpointQuery}
            mapCenterCoordinates={[mapView.centerX, mapView.centerZ]}
            secondaryPoiIndex={secondaryPoiIndex}
            navigationAvailable={webglRenderAvailable}
            liveOrigin={Boolean(
              currentAccountLocationMarker &&
              routePlanDraft.originId === currentAccountLocationMarker.id,
            )}
            options={currentRoutePlanOptions}
            sortMode={routePlanSortMode}
            status={currentRoutePlanStatus}
            selectedOptionId={selectedRouteOption?.id}
            timeMode={routePlanTimeMode}
            timeValue={routePlanTimeValue}
            onEditRequirements={() => setRoutePlanRequirementDialogOpen(true)}
            iconBaseUrl={markerIconBaseUrl}
            onBeginEndpointEdit={beginRouteEndpointEdit}
            onClear={() => {
              setRoutePlanDraft(null);
              setEditingRouteEndpoint(null);
              setRouteEndpointQuery('');
            }}
            onEndpointQueryChange={setRouteEndpointQuery}
            onSelectOption={setSelectedRouteOptionId}
            onSortModeChange={setRoutePlanSortMode}
            onSelectEndpointCandidate={applyRouteEndpointMarker}
            onShare={() => void shareRoutePlan()}
            onSwapEndpoints={swapRoutePlanEndpoints}
            onToggleCollapsed={() => setRoutePlanCollapsed((current) => !current)}
            onUseMapCenter={updateRoutePlanOriginToMapCenter}
          />
        ) : null}
        {!routePlanDraft && !focusedMarker ? (
          <div className="map-panel-section">
            <SearchField
              className="map-search-box"
              ref={searchInputRef}
              type="search"
              aria-label={t('map.search.aria')}
              value={markerQuery}
              onChange={(event) => updateMarkerQuery(event.currentTarget.value)}
              placeholder={t('map.search.placeholder')}
              clearLabel={t('map.search.clear')}
              onClear={() => updateMarkerQuery('')}
              trailing={
                markerQuery ? null : (
                  <>
                    <button
                      className="search-route-button"
                      type="button"
                      aria-label={t('map.route.aria')}
                      title={t('map.route.aria')}
                      onClick={openRoutePlanPanelFromSearch}
                    >
                      <span className="material-symbols-outlined" aria-hidden="true">
                        directions
                      </span>
                    </button>
                    <button
                      className={
                        explorePending ? 'search-random-button is-loading' : 'search-random-button'
                      }
                      type="button"
                      aria-label={t('map.explore.action')}
                      title={t('map.explore.action')}
                      aria-busy={explorePending || undefined}
                      disabled={explorePending}
                      onClick={triggerRandomExplore}
                    >
                      <span className="material-symbols-outlined" aria-hidden="true">
                        casino
                      </span>
                    </button>
                  </>
                )
              }
            />
            {routePlanDraft || (focusedMarker && isCenterableMarker(focusedMarker)) ? null : (
              <div
                className={markerListExpanded ? 'map-marker-list' : 'map-marker-list is-collapsed'}
              >
                <div className="map-marker-list-header">
                  <button
                    className="map-marker-list-toggle"
                    type="button"
                    aria-expanded={markerListExpanded}
                    onClick={() => setMarkerListExpanded((current) => !current)}
                  >
                    <span className="material-symbols-outlined" aria-hidden="true">
                      {markerListExpanded ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
                    </span>
                    <span>
                      {markerListCategoryId === 'player'
                        ? t('map.categoryName.player')
                        : markerQuery.trim()
                          ? t('map.markerList.results')
                          : nearbySearchCenter
                            ? t(
                                nearbySearchCenter.kind === 'linear'
                                  ? 'map.markerList.nearbyLinear'
                                  : 'map.markerList.nearby',
                                { name: nearbySearchCenter.label },
                              )
                            : t('map.markerList.default')}
                    </span>
                    <span className="muted">
                      {markerListCategoryId === 'player'
                        ? t('map.markerList.playerCount', playerMarkerCounts)
                        : t('map.markerList.count', { count: sidebarMarkers.length })}
                    </span>
                  </button>
                  {markerListExpanded ? (
                    <>
                      {nearbySearchCenter ? (
                        <div className="map-nearby-search-note">
                          <span className="material-symbols-outlined" aria-hidden="true">
                            travel_explore
                          </span>
                          <span>
                            {t(
                              nearbySearchCenter.kind === 'linear'
                                ? 'map.nearby.noteLinear'
                                : 'map.nearby.note',
                              { name: nearbySearchCenter.label },
                            )}
                          </span>
                          <button
                            className="map-nearby-search-exit"
                            type="button"
                            onClick={() => setNearbySearchCenter(null)}
                          >
                            {t('map.nearby.exit')}
                          </button>
                          {nearbySearchCenter.kind === 'linear' &&
                          (nearbySearchCenter.length ?? 0) > 0 ? (
                            <div className="map-nearby-linear-range">
                              <div className="map-nearby-linear-range-head">
                                <span>{t('map.nearby.rangeLabel')}</span>
                                <strong>
                                  {t('map.nearby.rangeValue', {
                                    from: formatRoutePlanDistance(nearbyLinearRange[0], t),
                                    to: formatRoutePlanDistance(nearbyLinearRange[1], t),
                                  })}
                                </strong>
                              </div>
                              <DualRangeInput
                                aria-label={t('map.nearby.rangeAria')}
                                min={0}
                                max={Math.ceil(nearbySearchCenter.length ?? 0)}
                                step={1}
                                value={nearbyLinearRange}
                                onChange={(value) =>
                                  setNearbyLinearRange([
                                    Math.min(value[0], value[1]),
                                    Math.max(value[0], value[1]),
                                  ])
                                }
                              />
                            </div>
                          ) : null}
                          {nearbySearchRegion ? (
                            <div
                              className="map-nearby-scope-switch"
                              aria-label={t('map.nearby.scopeAria')}
                            >
                              {(['outside', 'inside'] as const).map((scope) => (
                                <button
                                  className={nearbySearchScope === scope ? 'is-active' : ''}
                                  type="button"
                                  aria-pressed={nearbySearchScope === scope}
                                  key={scope}
                                  onClick={() =>
                                    publishMapNearbySearchScopeChanged({
                                      markerId: nearbySearchCenter.markerId,
                                      scope,
                                    })
                                  }
                                >
                                  <span className="material-interaction-label">
                                    {t(
                                      scope === 'outside'
                                        ? 'map.nearby.scopeOutside'
                                        : 'map.nearby.scopeInside',
                                    )}
                                  </span>
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      <div
                        className={
                          markerCategoryExpanded
                            ? 'map-category-filter is-expanded'
                            : 'map-category-filter'
                        }
                      >
                        <div
                          className="map-category-strip"
                          aria-label={t('map.categoryFilter.aria')}
                        >
                          {markerListCategoryOptions.map((category) => (
                            <button
                              className={
                                markerListCategoryId === category.id
                                  ? 'map-category-pill is-active'
                                  : 'map-category-pill'
                              }
                              type="button"
                              key={category.id}
                              onClick={() => setMarkerListCategoryId(category.id)}
                            >
                              <span className="material-interaction-label">{category.name}</span>
                            </button>
                          ))}
                        </div>
                        {markerListCategoryOptions.length > 4 ? (
                          <button
                            className="map-category-toggle"
                            type="button"
                            aria-expanded={markerCategoryExpanded}
                            aria-label={
                              markerCategoryExpanded
                                ? t('map.categoryFilter.collapse')
                                : t('map.categoryFilter.expand')
                            }
                            onClick={() => setMarkerCategoryExpanded((current) => !current)}
                          >
                            <span className="material-symbols-outlined" aria-hidden="true">
                              {markerCategoryExpanded ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
                            </span>
                          </button>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </div>
                {markerListExpanded ? (
                  <div className="map-marker-list-items">
                    {sidebarMarkers.length > 0 ? (
                      sidebarMarkers.map((marker) => {
                        const center = getMarkerCenter(marker);
                        const linearProjection =
                          nearbySearchCenter?.kind === 'linear'
                            ? nearbyLinearProjectionIndex.get(marker.id)
                            : undefined;
                        const distanceDetail = linearProjection
                          ? t('map.nearby.mileage', {
                              distance: formatRoutePlanDistance(linearProjection.mileage, t),
                            })
                          : formatMarkerListDistanceDetail(marker, {
                              coordinates: nearbySearchCenter?.coordinates ?? [
                                mapView.centerX,
                                mapView.centerZ,
                              ],
                              t,
                              secondaryPoiIndex,
                            });
                        const playerPresence = marker.playerLocation?.presence;
                        const isBot = isLdBuildBot(marker.playerLocation?.serverAccountName);
                        const content = (
                          <>
                            <MarkerListIcon marker={marker} iconBaseUrl={markerIconBaseUrl} />
                            <span>
                              {formatMarkerDisplayName(marker.label)}
                              {isBot ? ' · ' + t('map.player.ldbuild') : null}
                            </span>
                            <span className="map-marker-list-detail">
                              {playerPresence ? (
                                <MapPresenceChip
                                  status={playerPresence}
                                  icon={playerPresence === 'online' ? 'wifi' : 'wifi_off'}
                                >
                                  {t(
                                    playerPresence === 'online'
                                      ? 'map.player.status.online'
                                      : 'map.player.status.offline',
                                  )}
                                </MapPresenceChip>
                              ) : null}
                              <span className="muted">{distanceDetail}</span>
                            </span>
                          </>
                        );

                        return (
                          <button
                            className={[
                              'map-marker-list-item',
                              marker.id === focusedMarkerId ? 'is-active' : '',
                              playerPresence ? 'is-player' : '',
                              playerPresence === 'offline' ? 'is-offline' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            type="button"
                            key={marker.id}
                            disabled={!center}
                            onPointerEnter={() => handleMarkerHoverStart(marker.id)}
                            onPointerLeave={() => handleMarkerHoverEnd(marker.id)}
                            onClick={() => handleMapMarkerActivate(marker)}
                          >
                            {content}
                          </button>
                        );
                      })
                    ) : (
                      <div className="map-marker-list-empty">
                        <p>
                          {getMapMarkerListEmptyText({
                            loadStatus,
                            markerListCategoryId,
                            nearbySearchCenter,
                            t,
                          })}
                        </p>
                        {markerQuery.trim() ? (
                          <button
                            type="button"
                            onClick={() =>
                              publishGlobalSearchRequested({ query: markerQuery.trim() })
                            }
                          >
                            {t('globalSearch.searchAll', { query: markerQuery.trim() })}
                          </button>
                        ) : null}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            )}
          </div>
        ) : null}
        {!routePlanDraft && focusedMarker && isCenterableMarker(focusedMarker) ? (
          <aside
            className={
              poiDetailCollapsed ? 'map-poi-detail-panel is-collapsed' : 'map-poi-detail-panel'
            }
            aria-labelledby="map-poi-detail-title"
          >
            <div className="map-poi-detail-header">
              <MarkerListIcon marker={focusedMarker} iconBaseUrl={markerIconBaseUrl} />
              <div>
                <h2 id="map-poi-detail-title">{formatMarkerDisplayName(focusedMarker.label)}</h2>
                {focusedMarker.playerLocation ? (
                  <span
                    className={`map-player-presence is-${focusedMarker.playerLocation.presence}`}
                  >
                    <span className="material-symbols-outlined" aria-hidden="true">
                      {focusedMarker.playerLocation.presence === 'online' ? 'wifi' : 'wifi_off'}
                    </span>
                    {t(
                      focusedMarker.playerLocation.presence === 'online'
                        ? 'map.player.status.online'
                        : 'map.player.status.offline',
                    )}
                  </span>
                ) : (
                  <span>
                    {focusedMarkerCategoryName ??
                      focusedMarker.categoryId ??
                      t('map.poi.objectFallback')}
                  </span>
                )}
              </div>
              {!focusedMarker.playerLocation ? (
                <AdminEditLink
                  compact
                  href={
                    focusedTransitLine
                      ? `/admin/transit?section=lines&lineId=${encodeURIComponent(focusedTransitLine.id)}`
                      : `/admin/map-poi?markerId=${encodeURIComponent(focusedMarker.id)}`
                  }
                  label={focusedTransitLine ? t('admin.editLine') : t('admin.editPoi')}
                />
              ) : null}
              {focusedTransitLine ? (
                <IconButton
                  className="map-line-info-button"
                  icon="info"
                  label={t('map.lineInfo.openAria', { name: focusedTransitLine.name })}
                  onClick={() => setLineInfoDialogOpen(true)}
                />
              ) : null}
              <IconButton
                icon={poiDetailCollapsed ? 'keyboard_arrow_down' : 'keyboard_arrow_up'}
                label={poiDetailCollapsed ? t('map.poi.expand') : t('map.poi.collapse')}
                aria-expanded={!poiDetailCollapsed}
                onClick={() => setPoiDetailCollapsed((current) => !current)}
              />
              <IconButton
                icon="close"
                label={t('map.poi.close')}
                aria-keyshortcuts="Escape"
                onClick={closePoiDetails}
              />
            </div>
            {!poiDetailCollapsed ? (
              <>
                {!isLinearDetailMarker(focusedMarker) && !focusedMarkerIsPlayer ? (
                  <div className="map-poi-detail-tabs" aria-label={t('map.poi.tabsAria')}>
                    {[
                      ['summary', t('map.poi.summary')],
                      ['facilities', t('map.poi.facilities')],
                      ['operations', t('map.poi.operations')],
                    ].map(([tab, label]) => (
                      <button
                        className={poiDetailTab === tab ? 'is-active' : ''}
                        type="button"
                        aria-pressed={poiDetailTab === tab}
                        key={tab}
                        onClick={() => setPoiDetailTab(tab as PoiDetailTab)}
                      >
                        <span className="material-interaction-label">{label}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
                <div className="map-poi-detail-body">
                  {focusedTransitLine ? (
                    <TransitLineMapDetail
                      direction={focusedTransitLineDirection}
                      line={focusedTransitLine}
                      lineColor={focusedMarker.accentColor}
                      modeProfiles={transitOverview?.modeProfiles ?? []}
                      referenceCoordinate={preferredCurrentLocation}
                      segmentMinutes={focusedDirectionalTransitLineRoute?.segmentMinutes}
                      stops={focusedDirectionalTransitLineRoute?.stops}
                      onDirectionChange={(direction) =>
                        setTransitLineDirectionSelection({
                          direction,
                          lineId: focusedTransitLine.id,
                        })
                      }
                      onFocusStation={(stationName) =>
                        focusTransitStationStop(focusedTransitLine, stationName)
                      }
                      onSelectStation={(stationName) =>
                        focusTransitStationView(focusedTransitLine, stationName)
                      }
                      t={t}
                    />
                  ) : isRoadEndpointGroupMarker(focusedMarker) ? (
                    <RoadMapDetail marker={focusedMarker} t={t} />
                  ) : poiDetailTab === 'summary' ? (
                    <>
                      {focusedMarker.playerLocation ? (
                        <div className="map-player-detail-summary">
                          <div className="map-player-detail-summary-row">
                            <span>
                              {t(
                                isLdBuildBot(focusedMarker.playerLocation.serverAccountName)
                                  ? 'map.player.ldbuild'
                                  : 'map.player.serverAccount',
                              )}
                            </span>
                            <strong>{focusedMarker.playerLocation.serverAccountName}</strong>
                          </div>
                          <p>
                            {t(
                              focusedMarker.playerLocation.presence === 'online'
                                ? 'map.player.observed'
                                : 'map.player.lastSeen',
                              {
                                time: formatPlayerLocationTimestamp(
                                  focusedMarker.playerLocation.presence === 'online'
                                    ? focusedMarker.playerLocation.observedAt
                                    : focusedMarker.playerLocation.lastSeenAt,
                                  locale,
                                ),
                              },
                            )}
                          </p>
                        </div>
                      ) : null}
                      {getMapMarkerImageUrls(focusedMarker).length > 0 ? (
                        <MapPoiImageGallery
                          imageUrls={getMapMarkerImageUrls(focusedMarker)}
                          imageAlt={t('map.poi.imageAlt', {
                            name: formatMarkerDisplayName(focusedMarker.label),
                          })}
                          previousLabel={t('map.poi.imagePrevious')}
                          nextLabel={t('map.poi.imageNext')}
                          counterLabel={(current, total) =>
                            t('map.poi.imageCounter', { current, total })
                          }
                        />
                      ) : null}
                      {focusedMarker.description ? <p>{focusedMarker.description}</p> : null}
                      <dl>
                        {focusedMarkerCenter ? (
                          <div>
                            <dt>{t('map.poi.coordinate')}</dt>
                            <dd>{formatPoint(focusedMarkerCenter)}</dd>
                          </div>
                        ) : null}
                        {focusedMarker.address ? (
                          <div>
                            <dt>{t('map.poi.address')}</dt>
                            <dd>{focusedMarker.address}</dd>
                          </div>
                        ) : null}
                        {focusedMarker.floorLabel ? (
                          <div>
                            <dt>{t('map.poi.floor')}</dt>
                            <dd>{focusedMarker.floorLabel}</dd>
                          </div>
                        ) : null}
                        {focusedMarker.openingHours ? (
                          <div>
                            <dt>{t('map.poi.openingHours')}</dt>
                            <dd>{focusedMarker.openingHours}</dd>
                          </div>
                        ) : null}
                        <div>
                          <dt>{t('map.poi.type')}</dt>
                          <dd>{formatGeometryDetail(focusedMarker, t)}</dd>
                        </div>
                        {focusedParentPoi ? (
                          <div>
                            <dt>{t('map.poi.parent')}</dt>
                            <dd>
                              <button
                                className="map-poi-parent-link"
                                type="button"
                                onClick={() => focusMapMarker(focusedParentPoi.parent)}
                              >
                                {formatMarkerDisplayName(focusedParentPoi.parent.label)}
                              </button>
                            </dd>
                          </div>
                        ) : null}
                        {focusedBoundRegions.length > 0 ? (
                          <div>
                            <dt>{t('map.poi.boundRegions')}</dt>
                            <dd>
                              <span className="map-transfer-line-list">
                                {focusedBoundRegions.map((region) => (
                                  <TransferLineChip
                                    region
                                    key={region.id}
                                    onClick={() => focusMapMarker(region)}
                                  >
                                    {formatMarkerDisplayName(region.label)}
                                  </TransferLineChip>
                                ))}
                              </span>
                            </dd>
                          </div>
                        ) : null}
                        {isTransitStationPoi(focusedMarker) ? (
                          <div>
                            <dt>{t('map.poi.connections')}</dt>
                            <dd>
                              {focusedMarkerConnections.length > 0 ? (
                                <span className="map-transfer-line-list">
                                  {focusedMarkerConnections.map((connection) => (
                                    <TransferLineChip
                                      color={connection.color}
                                      key={connection.id}
                                      onClick={() => focusTransitLineById(connection.id)}
                                      title={`${connection.modeLabel} · ${connection.name}`}
                                    >
                                      {connection.name}
                                    </TransferLineChip>
                                  ))}
                                </span>
                              ) : (
                                t('map.poi.noConnections')
                              )}
                            </dd>
                          </div>
                        ) : null}
                      </dl>
                      {focusedMarker.href ? (
                        <ButtonLink
                          variant="secondary"
                          href={focusedMarker.href}
                          icon="open_in_new"
                        >
                          {t('map.poi.openDetail')}
                        </ButtonLink>
                      ) : null}
                    </>
                  ) : null}
                  {!isLinearDetailMarker(focusedMarker) &&
                  !focusedMarkerIsPlayer &&
                  poiDetailTab === 'facilities' ? (
                    <>
                      {focusedTransitStationDetails.length > 0 ? (
                        <TransitStationInfrastructureDetail
                          details={focusedTransitStationDetails}
                          lines={transitOverview?.lines ?? []}
                          key={focusedMarker.id}
                          t={t}
                        />
                      ) : null}
                      {focusedMarker.facilities?.length ? (
                        <div className="map-poi-facility-list">
                          {focusedMarker.facilities.map((facility, index) => (
                            <div
                              className="map-poi-facility-item"
                              key={`${facility.symbolIcon}-${index}`}
                            >
                              <MaterialSymbol name={facility.symbolIcon} aria-hidden="true" />
                              <span>{facility.description}</span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                      {focusedSecondaryPois.length > 0 ? (
                        <div
                          className="map-poi-related-list"
                          aria-label={t('map.poi.relatedPlaces')}
                        >
                          <div className="map-poi-related-filters">
                            <label className="map-poi-related-keyword">
                              <span>{t('map.poi.filterKeyword')}</span>
                              <input
                                type="search"
                                value={secondaryPoiKeyword}
                                onChange={(event) =>
                                  setSecondaryPoiKeyword(event.currentTarget.value)
                                }
                                placeholder={t('map.poi.filterKeywordPlaceholder')}
                              />
                            </label>
                            <div className="map-poi-related-filter-section">
                              <span>{t('map.poi.filterCategory')}</span>
                              <div
                                className={
                                  secondaryPoiCategoryExpanded
                                    ? 'map-category-filter is-expanded'
                                    : 'map-category-filter'
                                }
                              >
                                <div
                                  className="map-category-strip"
                                  aria-label={t('map.poi.filterCategory')}
                                >
                                  {['all', ...focusedSecondaryPoiCategoryOptions].map(
                                    (categoryId) => (
                                      <button
                                        className={
                                          secondaryPoiCategoryFilter === categoryId
                                            ? 'map-category-pill is-active'
                                            : 'map-category-pill'
                                        }
                                        type="button"
                                        key={categoryId}
                                        onClick={() => setSecondaryPoiCategoryFilter(categoryId)}
                                      >
                                        <span className="material-interaction-label">
                                          {categoryId === 'all'
                                            ? t('map.poi.filterAll')
                                            : (categoryById.get(categoryId) ??
                                              getMarkerCategoryDisplayName(categoryId, t))}
                                        </span>
                                      </button>
                                    ),
                                  )}
                                </div>
                                {focusedSecondaryPoiCategoryOptions.length > 3 ? (
                                  <button
                                    className="map-category-toggle"
                                    type="button"
                                    aria-expanded={secondaryPoiCategoryExpanded}
                                    aria-label={
                                      secondaryPoiCategoryExpanded
                                        ? t('map.categoryFilter.collapse')
                                        : t('map.categoryFilter.expand')
                                    }
                                    onClick={() =>
                                      setSecondaryPoiCategoryExpanded((current) => !current)
                                    }
                                  >
                                    <span className="material-symbols-outlined" aria-hidden="true">
                                      {secondaryPoiCategoryExpanded
                                        ? 'keyboard_arrow_up'
                                        : 'keyboard_arrow_down'}
                                    </span>
                                  </button>
                                ) : null}
                              </div>
                            </div>
                            {focusedSecondaryPoiFloorOptions.length > 0 ? (
                              <div className="map-poi-related-filter-section">
                                <span>{t('map.poi.filterFloor')}</span>
                                <div
                                  className={
                                    secondaryPoiFloorExpanded
                                      ? 'map-category-filter is-expanded'
                                      : 'map-category-filter'
                                  }
                                >
                                  <div
                                    className="map-category-strip"
                                    aria-label={t('map.poi.filterFloor')}
                                  >
                                    {['all', ...focusedSecondaryPoiFloorOptions].map(
                                      (floorLabel) => (
                                        <button
                                          className={
                                            secondaryPoiFloorFilter === floorLabel
                                              ? 'map-category-pill is-active'
                                              : 'map-category-pill'
                                          }
                                          type="button"
                                          key={floorLabel}
                                          onClick={() => setSecondaryPoiFloorFilter(floorLabel)}
                                        >
                                          <span className="material-interaction-label">
                                            {floorLabel === 'all'
                                              ? t('map.poi.filterAll')
                                              : floorLabel}
                                          </span>
                                        </button>
                                      ),
                                    )}
                                  </div>
                                  {focusedSecondaryPoiFloorOptions.length > 3 ? (
                                    <button
                                      className="map-category-toggle"
                                      type="button"
                                      aria-expanded={secondaryPoiFloorExpanded}
                                      aria-label={
                                        secondaryPoiFloorExpanded
                                          ? t('map.categoryFilter.collapse')
                                          : t('map.categoryFilter.expand')
                                      }
                                      onClick={() =>
                                        setSecondaryPoiFloorExpanded((current) => !current)
                                      }
                                    >
                                      <span
                                        className="material-symbols-outlined"
                                        aria-hidden="true"
                                      >
                                        {secondaryPoiFloorExpanded
                                          ? 'keyboard_arrow_up'
                                          : 'keyboard_arrow_down'}
                                      </span>
                                    </button>
                                  ) : null}
                                </div>
                              </div>
                            ) : null}
                          </div>
                          {focusedSecondaryPoiGroups.map((group) => (
                            <section className="map-poi-related-group" key={group.id}>
                              <h4>
                                <span>
                                  {formatSecondaryPoiGroupLabel(group.id, group.label, t)}
                                </span>
                                <small>{t('map.poi.count', { count: group.items.length })}</small>
                              </h4>
                              <div className="map-poi-related-group-items">
                                {group.items.map((item) => (
                                  <button
                                    className="map-poi-related-item"
                                    type="button"
                                    key={item.marker.id}
                                    onClick={() => focusMapMarker(item.marker)}
                                  >
                                    <MarkerListIcon
                                      marker={item.marker}
                                      iconBaseUrl={markerIconBaseUrl}
                                    />
                                    <span>
                                      <strong>{item.childLabel}</strong>
                                      <small>
                                        {item.marker.categoryId
                                          ? (categoryById.get(item.marker.categoryId) ??
                                            getMarkerCategoryDisplayName(item.marker.categoryId, t))
                                          : t('map.poi.relatedPlaceFallback')}
                                        {item.marker.floorLabel
                                          ? ` · ${item.marker.floorLabel}`
                                          : ''}
                                      </small>
                                    </span>
                                  </button>
                                ))}
                              </div>
                            </section>
                          ))}
                        </div>
                      ) : focusedParentPoi ? (
                        <div className="map-poi-related-list" aria-label={t('map.poi.parent')}>
                          <section className="map-poi-related-group">
                            <h4>
                              <span>{t('map.poi.parent')}</span>
                              <small>{t('map.poi.count', { count: 1 })}</small>
                            </h4>
                            <div className="map-poi-related-group-items">
                              <button
                                className="map-poi-related-item"
                                type="button"
                                onClick={() => focusMapMarker(focusedParentPoi.parent)}
                              >
                                <MarkerListIcon
                                  marker={focusedParentPoi.parent}
                                  iconBaseUrl={markerIconBaseUrl}
                                />
                                <span>
                                  <strong>
                                    {formatMarkerDisplayName(focusedParentPoi.parent.label)}
                                  </strong>
                                  <small>
                                    {focusedParentPoi.parent.categoryId
                                      ? (categoryById.get(focusedParentPoi.parent.categoryId) ??
                                        getMarkerCategoryDisplayName(
                                          focusedParentPoi.parent.categoryId,
                                          t,
                                        ))
                                      : t('map.poi.parentFallback')}
                                  </small>
                                </span>
                              </button>
                            </div>
                          </section>
                        </div>
                      ) : focusedMarker.facilities?.length ? null : (
                        <p>{t('map.poi.noFacilities')}</p>
                      )}
                    </>
                  ) : null}
                  {!isLinearDetailMarker(focusedMarker) &&
                  !focusedMarkerIsPlayer &&
                  poiDetailTab === 'operations' ? (
                    <PoiOperationsMessageList
                      items={focusedPoiOperations}
                      loading={focusedPoiOperationsLoading}
                      t={t}
                    />
                  ) : null}
                </div>
                {/* 操作底栏固定在滚动区外：线性要素（公交线路/道路端点组）常显，其余仅摘要标签页显示 */}
                {isLinearDetailMarker(focusedMarker) || poiDetailTab === 'summary' ? (
                  <PoiActionBar
                    disablePlanRoute={focusedLineNotNavigable}
                    isFavorite={favoriteMarkerIds.has(focusedMarker.id)}
                    marker={focusedMarker}
                    onPlanRoute={() => createRoutePlanDraft(focusedMarker)}
                    onSearchNearby={() => startNearbySearch(focusedMarker)}
                    onShare={() => void shareMarker(focusedMarker)}
                    onToggleFavorite={() => toggleFavoriteMarker(focusedMarker)}
                    status={poiActionStatus}
                    t={t}
                  />
                ) : null}
              </>
            ) : null}
          </aside>
        ) : null}
      </aside>

      <div
        className="map-viewport"
        ref={viewportRef}
        tabIndex={-1}
        aria-live="polite"
        onPointerDown={map3dMounted ? undefined : handlePointerDown}
        onPointerMove={map3dMounted ? undefined : handlePointerMove}
        onPointerCancel={map3dMounted ? undefined : handlePointerCancel}
        onPointerUp={map3dMounted ? undefined : handlePointerUp}
        onPointerLeave={map3dMounted ? undefined : handlePointerLeave}
      >
        {visibleTiles ? (
          <div className="unmined-tile-stack" aria-hidden="true">
            <TileLayerView
              layer={visibleTiles}
              className="unmined-tile-layer"
              key={`tile-${visibleTiles.zoom}-${activeHistoryVersion?.id ?? 'current'}`}
              historyVersionId={activeHistoryVersion?.id}
              onTileStatus={handleHistoryTileStatus}
            />
          </div>
        ) : null}

        {poiCoordinatePickMode ? (
          <div className="map-coordinate-pick-hint" role="status">
            <span className="material-symbols-outlined" aria-hidden="true">
              add_location_alt
            </span>
            <span>{t('map.poiSubmit.pickHint')}</span>
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => {
                setPoiCoordinatePickMode(false);
                setPoiSubmitDialogOpen(true);
                setPoiSubmitStatus('');
              }}
            >
              {t('map.poiSubmit.pickCancel')}
            </button>
          </div>
        ) : null}

        <div className="map-hud" aria-label={t('map.hud.aria')}>
          <div className="map-scale-control">
            <span
              className="map-scale-track"
              style={{ '--map-scale-width': `${scaleBarInfo.pixelWidth}px` } as CSSProperties}
              aria-hidden="true"
            />
            <span>{scaleBarInfo.label}</span>
          </div>
          <div className="map-hud-chips">
            <MapHudChip
              variant="source"
              title={dataSourceText}
              icon={
                loadStatus === 'loading'
                  ? 'progress_activity'
                  : loadStatus === 'ready'
                    ? 'map'
                    : 'warning'
              }
            >
              {loadStatus === 'loading'
                ? t('map.source.loading')
                : loadStatus === 'ready'
                  ? t('map.source.objectCount', {
                      count:
                        pointFamilyMarkers.length +
                        endpointGroupMarkers.length +
                        shapeMarkers.length +
                        transitLineMarkers.length,
                    })
                  : t('map.source.unavailable')}
            </MapHudChip>
            {activeHistoryVersion && historyTileSummary && historyTileSummary.pending > 0 ? (
              <MapHudChip
                variant="source"
                role="status"
                icon="hourglass_top"
                title={t('map.history.tileLoading', { name: activeHistoryVersion.name })}
              >
                {t('map.history.tileLoading', { name: activeHistoryVersion.name })}
              </MapHudChip>
            ) : null}
            {historyNotice ? (
              <MapHudChip
                variant="source"
                role="status"
                icon="info"
                title={getMapHistoryNoticeText(historyNotice, activeHistoryVersion, t)}
              >
                {getMapHistoryNoticeText(historyNotice, activeHistoryVersion, t)}
              </MapHudChip>
            ) : null}
            {loadStatus === 'ready' && roadRoutingStatus === 'loading' ? (
              <MapHudChip
                variant="source"
                role="status"
                icon="route"
                title={t('map.routingStatus.projecting')}
              >
                {t('map.routingStatus.projecting')}
              </MapHudChip>
            ) : null}
            <MapHudChip variant="coordinate" icon={nearbySearchCenter ? 'gps_fixed' : 'near_me'}>
              {nearbySearchCenter
                ? `X ${formatMapCoordinate(nearbySearchCenter.coordinates[0])} / Z ${formatMapCoordinate(nearbySearchCenter.coordinates[1])}`
                : cursorWorld
                  ? `X ${formatMapCoordinate(cursorWorld.x)} / Z ${formatMapCoordinate(cursorWorld.z)}`
                  : t(coarsePointer ? 'map.hud.cursorTouch' : 'map.hud.cursor')}
            </MapHudChip>
          </div>
        </div>

        {map3dMounted ? (
          <LazyMap3DView
            areaColorByCategory={areaColorByCategory}
            browseMode={browseMode}
            courtyardAreaIds={courtyardAreaIds}
            currentLocation={
              activeHistoryVersion && !historyOverlaysFromCurrentData ? null : map3dCurrentLocation
            }
            externalControls
            viewControlsLocked={historyLocks2D}
            flatView={!map3dActive}
            focusedMarkerId={focusedMarkerId}
            focusedTransitLineInfo={map3dFocusedTransitLineInfo}
            hoveredMarkerId={hoveredMarkerId}
            // 3D 渲染器接管指针事件后由它回报光标处地面坐标，HUD 的「查看坐标」chip 才能继续工作。
            onCursorWorldChange={setCursorWorld}
            initialCenterX={mapView.centerX}
            initialCenterZ={mapView.centerZ}
            initialHeading={
              searchParams.get('map3dheading') ? Number(searchParams.get('map3dheading')) : 0
            }
            initialPitch={
              searchParams.get('map3dpitch') ? Number(searchParams.get('map3dpitch')) : 62
            }
            initialZoom={mapView.zoom}
            leaving={map3dLeaving}
            markerIconBaseUrl={markerIconBaseUrl}
            // 历史地图只渲染所选版本的瓦片；当前 POI/玩家/体块都要隐藏，
            // 除非用户显式勾选「叠加当前数据」。否则 3D 平视层会盖住历史瓦片，
            // 看起来像历史地图没有加载。
            markers={activeHistoryVersion && !historyOverlaysFromCurrentData ? [] : markerSnapshot}
            signage={
              activeHistoryVersion && !historyOverlaysFromCurrentData
                ? null
                : (signageResponse?.snapshot ?? null)
            }
            signageWorldId={mapSpatialProfile?.worldId}
            onClose={() => {
              setMap3dEnabled(false);
              setMap3dSuppressed(true);
            }}
            onControllerReady={(controller) => {
              map3dControllerRef.current = controller;
            }}
            onSelectMarker={(marker) => {
              const localized = markerSnapshot.find((item) => item.id === marker.id);
              // 与 2D 标记共用一个入口：路线端点输入聚焦时点击 POI 直接填入端点。
              if (localized) handleMapMarkerActivate(localized);
            }}
            onViewChange={handleMap3dViewChange}
            routePlan={
              activeHistoryVersion && !historyOverlaysFromCurrentData ? null : map3dRoutePlan
            }
            safeInset={map3dSafeInset}
            showLinearFeatures={linearFeaturesVisible}
            showMarkers={markersVisible}
            showPlayers={playersVisible}
            // 3D 渲染器在 2D 平视模式也负责铺地面，必须跟随历史版本模板，
            // 否则画布会用当前瓦片覆盖下面的历史瓦片层。
            tileTemplate={tileTemplate ?? ''}
            tileZoomRange={
              activeHistoryVersion?.zoomRange ?? activeTileProvider?.zoomRange ?? undefined
            }
          />
        ) : null}
        {hasMapOverlay || Boolean(visibleTiles?.tiles.length) ? (
          <div className="map-marker-layer" aria-label={t('map.overlay.aria')}>
            {projectedAdministrativeAreas.length > 0 ? (
              <div className="map-administrative-area-layer">
                <svg
                  viewBox={`0 0 ${Math.max(1, viewportSize.width)} ${Math.max(1, viewportSize.height)}`}
                  aria-hidden="true"
                >
                  {projectedAdministrativeAreas
                    .filter((area) => area.area.id === selectedAdministrativeAreaId)
                    .map((area) => {
                      const maskId = getAdministrativeAreaHoleMaskId(area.area.id);
                      return (
                        <g key={area.area.id}>
                          <ShapeHoleMask
                            height={viewportSize.height}
                            holePaths={area.holePaths}
                            id={maskId}
                            path={area.path}
                            width={viewportSize.width}
                          />
                          <path
                            className="is-selected"
                            d={area.path}
                            mask={area.holePaths.length > 0 ? `url(#${maskId})` : undefined}
                            style={
                              {
                                '--administrative-area-fill': area.fillColor,
                                '--administrative-area-fill-opacity':
                                  area.area.style?.fillOpacity ?? 0.14,
                                '--administrative-area-stroke': area.strokeColor,
                                '--administrative-area-stroke-opacity':
                                  area.area.style?.strokeOpacity ?? 0.72,
                              } as CSSProperties
                            }
                          />
                        </g>
                      );
                    })}
                </svg>
                {projectedAdministrativeAreas
                  .filter((area) => area.showLabel)
                  .map((area) => (
                    <button
                      className={`map-administrative-area-label${
                        area.area.id === selectedAdministrativeAreaId ? ' is-selected' : ''
                      }`}
                      key={`${area.area.id}-label`}
                      type="button"
                      aria-pressed={area.area.id === selectedAdministrativeAreaId}
                      style={
                        {
                          '--administrative-area-left': `${area.centerLeft}px`,
                          '--administrative-area-top': `${area.centerTop}px`,
                        } as CSSProperties
                      }
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={() => {
                        setFocusedMarkerId(null);
                        setSelectedAdministrativeAreaId((current) =>
                          current === area.area.id ? null : area.area.id,
                        );
                      }}
                    >
                      {area.area.name}
                    </button>
                  ))}
              </div>
            ) : null}
            {rawAreaFillShapePois.length > 0 ? (
              <div className="map-shape-poi-layer map-shape-poi-fill-layer">
                <svg
                  viewBox={`0 0 ${Math.max(1, viewportSize.width)} ${Math.max(1, viewportSize.height)}`}
                  aria-hidden="true"
                >
                  {rawAreaFillShapePois.map((shape, index) => {
                    const maskId = getShapeHoleMaskId('fill', shape, index);
                    return (
                      <g key={`${shape.id}-area-fill`}>
                        <ShapeHoleMask
                          height={viewportSize.height}
                          holePaths={shape.holePaths}
                          id={maskId}
                          path={shape.path}
                          width={viewportSize.width}
                        />
                        <path
                          className={[
                            'map-shape-poi-path',
                            'is-area',
                            shape.id === hoveredMarkerId ? 'is-hovered' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          d={shape.path}
                          mask={shape.holePaths.length > 0 ? `url(#${maskId})` : undefined}
                          style={
                            {
                              '--shape-poi-fill-color': shape.fillColor ?? shape.accentColor,
                              '--shape-poi-fill-opacity': shape.fillOpacity ?? 0.18,
                            } as CSSProperties
                          }
                        />
                      </g>
                    );
                  })}
                </svg>
              </div>
            ) : null}
            {visibleProjectedRoadTraces.length ? (
              <div className="map-road-trace-layer" aria-hidden="true">
                {visibleProjectedRoadTraces.map((trace) => (
                  <TraceLayerView
                    trace={trace}
                    kind="road"
                    key={trace.id}
                    title={t('map.overlay.roadTraceTitle', {
                      count: trace.pointCount,
                      name: trace.label,
                    })}
                  />
                ))}
              </div>
            ) : null}
            {visibleProjectedTransitTraces.length ? (
              <div className="map-transit-trace-layer" aria-hidden="true">
                {visibleProjectedTransitTraces.map((trace) => (
                  <TraceLayerView
                    trace={trace}
                    kind="transit"
                    key={trace.id}
                    title={t('map.overlay.transitTraceTitle', {
                      count: trace.pointCount,
                      name: trace.label,
                    })}
                  />
                ))}
              </div>
            ) : null}
            {nearbyLinearRangeTrace ? (
              <div className="map-nearby-range-trace-layer" aria-hidden="true">
                <svg
                  className="map-trace-block map-nearby-range-trace"
                  viewBox={nearbyLinearRangeTrace.viewBox}
                  preserveAspectRatio="none"
                  style={
                    {
                      '--trace-left': `${nearbyLinearRangeTrace.left}px`,
                      '--trace-top': `${nearbyLinearRangeTrace.top}px`,
                      '--trace-width': `${nearbyLinearRangeTrace.width}px`,
                      '--trace-height': `${nearbyLinearRangeTrace.height}px`,
                    } as CSSProperties
                  }
                >
                  <path className="map-nearby-range-trace-halo" d={nearbyLinearRangeTrace.path} />
                  <path className="map-nearby-range-trace-core" d={nearbyLinearRangeTrace.path} />
                  <circle
                    className="map-nearby-range-trace-endpoint"
                    cx={nearbyLinearRangeTrace.startLeft}
                    cy={nearbyLinearRangeTrace.startTop}
                    r={5}
                  />
                  <circle
                    className="map-nearby-range-trace-endpoint"
                    cx={nearbyLinearRangeTrace.endLeft}
                    cy={nearbyLinearRangeTrace.endTop}
                    r={5}
                  />
                </svg>
                <span
                  className="map-nearby-range-label is-start"
                  style={{
                    left: `${nearbyLinearRangeTrace.left + nearbyLinearRangeTrace.startLeft}px`,
                    top: `${nearbyLinearRangeTrace.top + nearbyLinearRangeTrace.startTop}px`,
                  }}
                >
                  {formatRoutePlanDistance(Math.min(nearbyLinearRange[0], nearbyLinearRange[1]), t)}
                </span>
                <span
                  className="map-nearby-range-label is-end"
                  style={{
                    left: `${nearbyLinearRangeTrace.left + nearbyLinearRangeTrace.endLeft}px`,
                    top: `${nearbyLinearRangeTrace.top + nearbyLinearRangeTrace.endTop}px`,
                  }}
                >
                  {formatRoutePlanDistance(Math.max(nearbyLinearRange[0], nearbyLinearRange[1]), t)}
                </span>
              </div>
            ) : null}
            {visibleSelectedRouteTrace ? (
              <div className="map-route-trace-layer" aria-hidden="true">
                <TraceLayerView
                  trace={visibleSelectedRouteTrace}
                  kind="route"
                  title={t('map.route.traceTitle', {
                    title: selectedRouteOption?.title ?? t('map.route.optionFallback'),
                  })}
                />
                {visibleSelectedRouteTrace.labels?.map((label) => (
                  <span
                    className={
                      label.isVerticalLabel
                        ? 'map-route-road-label is-vertical'
                        : 'map-route-road-label'
                    }
                    key={label.id}
                    style={
                      {
                        '--label-left': `${label.left}px`,
                        '--label-top': `${label.top}px`,
                        '--route-road-label-color': label.color ?? routeWalkTraceColor,
                      } as CSSProperties
                    }
                  >
                    {label.label}
                  </span>
                ))}
              </div>
            ) : null}
            {rawProjectedShapePois.length > 0 ? (
              <>
                <div
                  className={[
                    poiCoordinatePickMode
                      ? 'map-shape-poi-layer is-coordinate-pick-through'
                      : 'map-shape-poi-layer',
                    map3dMounted ? 'is-webgl-backdrop' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <svg
                    viewBox={`0 0 ${Math.max(1, viewportSize.width)} ${Math.max(1, viewportSize.height)}`}
                    aria-hidden="true"
                  >
                    {renderedShapePois
                      .filter((shape) => !shape.extrusion)
                      .map((shape, index) => {
                        const source = shapeOverlaySource.find((marker) => marker.id === shape.id);
                        const maskId = getShapeHoleMaskId('shape', shape, index);
                        const selectionColor =
                          shape.extrusion?.highlightColor ?? shape.strokeColor ?? shape.accentColor;
                        // 卫星图以瓦片为主，区域填充不应抢走点击；只有路网/交通模式允许点体块。
                        const areaInteractive = !shape.isArea || browseMode !== 'satellite';
                        return (
                          <g
                            className={shape.dimmed ? 'map-extrusion-dimmed' : undefined}
                            key={`${shape.id}-shape`}
                          >
                            <ShapeHoleMask
                              height={viewportSize.height}
                              holePaths={shape.holePaths}
                              id={maskId}
                              path={shape.path}
                              width={viewportSize.width}
                            />
                            {shape.id === focusedMarkerId && shape.basePath ? (
                              <>
                                <path
                                  className="map-extrusion-selected-outline"
                                  d={shape.basePath}
                                  style={
                                    {
                                      '--shape-poi-selected-color': selectionColor,
                                    } as CSSProperties
                                  }
                                />
                                {shape.baseHolePaths.map((hole, holeIndex) => (
                                  <path
                                    className="map-extrusion-selected-outline"
                                    d={hole}
                                    key={`${shape.id}-base-hole-${holeIndex}`}
                                    style={
                                      {
                                        '--shape-poi-selected-color': selectionColor,
                                      } as CSSProperties
                                    }
                                  />
                                ))}
                              </>
                            ) : null}
                            <path
                              className={[
                                'map-shape-poi-path',
                                shape.isArea ? 'is-area' : 'is-line',
                                shape.isRegionMarker ? 'is-region-marker' : '',
                                shape.id === focusedMarkerId ? 'is-selected' : '',
                                shape.id === hoveredMarkerId ? 'is-hovered' : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                              d={shape.path}
                              mask={
                                shape.isArea && shape.holePaths.length > 0
                                  ? `url(#${maskId})`
                                  : undefined
                              }
                              data-map-marker-id={areaInteractive ? source?.id : undefined}
                              onPointerDown={handleMapMarkerPointerDown}
                              onPointerEnter={() => handleMarkerHoverStart(source?.id)}
                              onPointerLeave={() => handleMarkerHoverEnd(source?.id)}
                              onClick={() => {
                                if (areaInteractive && source) {
                                  handleMapMarkerClick(source);
                                }
                              }}
                              style={
                                {
                                  '--shape-poi-color': shape.accentColor,
                                  '--shape-poi-stroke-color':
                                    shape.strokeColor ?? shape.accentColor,
                                  '--shape-poi-stroke-opacity': shape.strokeOpacity ?? 1,
                                  '--shape-poi-fill-color': shape.fillColor ?? shape.accentColor,
                                  '--shape-poi-fill-opacity': shape.fillOpacity ?? 0,
                                  pointerEvents:
                                    !areaInteractive || poiCoordinatePickMode ? 'none' : undefined,
                                } as CSSProperties
                              }
                            >
                              <title>{shape.label}</title>
                            </path>
                          </g>
                        );
                      })}
                    {renderedShapePois
                      .filter((shape) => shape.extrusion)
                      .map((shape, index) => {
                        const source = shapeOverlaySource.find((marker) => marker.id === shape.id);
                        const maskId = getShapeHoleMaskId('shape', shape, index);
                        const extrusion = shape.extrusion;
                        if (!extrusion) return null;
                        const selectionColor =
                          extrusion.highlightColor ?? shape.strokeColor ?? shape.accentColor;
                        const areaInteractive = !shape.isArea || browseMode !== 'satellite';
                        return (
                          <g
                            className={shape.dimmed ? 'map-extrusion-dimmed' : undefined}
                            key={`${shape.id}-extrusion`}
                          >
                            <ShapeHoleMask
                              height={viewportSize.height}
                              holePaths={shape.holePaths}
                              id={maskId}
                              path={shape.path}
                              width={viewportSize.width}
                            />
                            {extrusion.walls.map((wall, wallIndex) => (
                              <path
                                className={[
                                  'map-shape-poi-wall',
                                  shape.id === hoveredMarkerId ? 'is-hovered' : '',
                                ]
                                  .filter(Boolean)
                                  .join(' ')}
                                d={wall.d}
                                data-map-marker-id={areaInteractive ? source?.id : undefined}
                                key={`${shape.id}-extrusion-wall-${wallIndex}`}
                                onPointerDown={handleMapMarkerPointerDown}
                                onPointerEnter={() => handleMarkerHoverStart(shape.id)}
                                onPointerLeave={() => handleMarkerHoverEnd(shape.id)}
                                onClick={() => {
                                  if (areaInteractive && source) {
                                    handleMapMarkerClick(source);
                                  }
                                }}
                                style={
                                  {
                                    '--shape-poi-wall-color': wall.color,
                                    '--shape-poi-wall-opacity': EXTRUSION_WALL_OPACITY,
                                    pointerEvents: poiCoordinatePickMode ? 'none' : undefined,
                                  } as CSSProperties
                                }
                              />
                            ))}
                            {shape.id === focusedMarkerId && shape.basePath ? (
                              <>
                                <path
                                  className="map-extrusion-selected-outline"
                                  d={shape.basePath}
                                  style={
                                    {
                                      '--shape-poi-selected-color': selectionColor,
                                    } as CSSProperties
                                  }
                                />
                                {shape.baseHolePaths.map((hole, holeIndex) => (
                                  <path
                                    className="map-extrusion-selected-outline"
                                    d={hole}
                                    key={`${shape.id}-base-hole-${holeIndex}`}
                                    style={
                                      {
                                        '--shape-poi-selected-color': selectionColor,
                                      } as CSSProperties
                                    }
                                  />
                                ))}
                              </>
                            ) : null}
                            <path
                              className={[
                                'map-shape-poi-path',
                                'is-area',
                                'is-extrusion-top',
                                shape.id === focusedMarkerId ? 'is-selected' : '',
                                shape.id === hoveredMarkerId ? 'is-hovered' : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                              d={shape.path}
                              mask={shape.holePaths.length > 0 ? `url(#${maskId})` : undefined}
                              data-map-marker-id={areaInteractive ? source?.id : undefined}
                              onPointerDown={handleMapMarkerPointerDown}
                              onPointerEnter={() => handleMarkerHoverStart(shape.id)}
                              onPointerLeave={() => handleMarkerHoverEnd(shape.id)}
                              onClick={() => {
                                if (areaInteractive && source) {
                                  handleMapMarkerClick(source);
                                }
                              }}
                              style={
                                {
                                  '--shape-poi-fill-color': extrusion.roofColor,
                                  '--shape-poi-fill-opacity': extrusion.roofOpacity,
                                  '--shape-poi-stroke-color': extrusion.roofStrokeColor,
                                  '--shape-poi-stroke-opacity': 0.75,
                                  pointerEvents:
                                    !areaInteractive || poiCoordinatePickMode ? 'none' : undefined,
                                } as CSSProperties
                              }
                            >
                              <title>{shape.label}</title>
                            </path>
                          </g>
                        );
                      })}
                  </svg>
                  {fadeShapePois.map(({ item: shape, leaving }) => {
                    const source = shapeOverlaySource.find((marker) => marker.id === shape.id);
                    // 体块独立于标记点：标记点隐藏时只保留体块，不显示区域文字标签。
                    const showCenterLabel = markersVisible || shape.id === focusedMarkerId;
                    // 标签锚点被更近的体块顶面挡住时不再绘制，避免楼后 POI 浮在楼顶。
                    const labelOccluded = isLabelOccluded(
                      shape.centerLeft,
                      shape.centerTop,
                      shape.id,
                    );
                    return source && showCenterLabel && !labelOccluded ? (
                      <button
                        className={[
                          'map-shape-poi-center',
                          `is-${shape.labelMode}`,
                          shape.isArea ? 'is-area-poi' : '',
                          shape.dimmed ? 'map-extrusion-dimmed-label' : '',
                          shape.id === focusedMarkerId ? 'is-selected' : '',
                          shape.id === hoveredMarkerId ? 'is-hovered' : '',
                          leaving ? 'is-overlay-leaving' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        type="button"
                        data-map-marker-id={source.id}
                        key={`${shape.id}-center`}
                        onPointerDown={handleMapMarkerPointerDown}
                        onPointerEnter={() => handleMarkerHoverStart(source.id)}
                        onPointerLeave={() => handleMarkerHoverEnd(source.id)}
                        onClick={() => {
                          handleMapMarkerClick(source);
                        }}
                        style={
                          {
                            '--shape-poi-left': `${shape.centerLeft}px`,
                            '--shape-poi-top': `${shape.centerTop}px`,
                            '--shape-poi-color': shape.isArea
                              ? (shape.fillColor ?? shape.strokeColor ?? shape.accentColor)
                              : shape.accentColor,
                            '--map-poi-label-color': resolvePoiSemanticColor(
                              source.categoryId,
                              areaColorByCategory,
                              source.iconFileName,
                            ),
                            '--map-poi-label-stroke-color':
                              'var(--map-poi-label-stroke-solid, var(--yct-color-surface-panel))',
                          } as CSSProperties
                        }
                      >
                        {shape.labelMode === 'representative' ? (
                          <MarkerListIcon marker={source} iconBaseUrl={markerIconBaseUrl} />
                        ) : null}
                        {shape.showLabel ? (
                          <span className="map-marker-label">{shape.label}</span>
                        ) : null}
                      </button>
                    ) : null;
                  })}
                </div>
              </>
            ) : null}
            {projectedGuideMarkers.map((marker) => (
              <div
                className={`map-guide-marker is-${marker.kind}`}
                key={marker.id}
                style={
                  {
                    '--marker-left': `${marker.left}px`,
                    '--marker-top': `${marker.top}px`,
                  } as CSSProperties
                }
                title={marker.label}
                aria-hidden="true"
              >
                {marker.kind === 'default-anchor' ? (
                  <span className="map-guide-marker-dot" />
                ) : (
                  <span className="map-guide-marker-pin">
                    <span className="material-symbols-outlined map-guide-marker-icon">
                      {marker.kind === 'route-destination' ? 'flag' : 'location_on'}
                    </span>
                  </span>
                )}
                {marker.kind === 'default-anchor' ? null : (
                  <span className="map-guide-marker-badge">{marker.label}</span>
                )}
              </div>
            ))}
            {fadeLinearPois.map(({ item: marker, leaving }) => {
              const sourceMarker = linearOverlaySource.find((item) => item.id === marker.id);
              const focusLinearMarker = () => {
                if (sourceMarker) {
                  handleMapMarkerClick(sourceMarker);
                }
              };

              return (
                <div
                  className={leaving ? 'map-linear-poi is-overlay-leaving' : 'map-linear-poi'}
                  key={marker.id}
                >
                  {marker.endpoints.map((endpoint) => (
                    <button
                      className="map-linear-poi-endpoint"
                      type="button"
                      aria-label={t('map.overlay.viewMarker', { name: marker.label })}
                      data-map-marker-id={sourceMarker?.id}
                      key={endpoint.id}
                      onPointerDown={handleMapMarkerPointerDown}
                      onClick={focusLinearMarker}
                      style={
                        {
                          '--linear-poi-left': `${endpoint.left}px`,
                          '--linear-poi-top': `${endpoint.top}px`,
                          '--linear-poi-color': marker.accentColor,
                        } as CSSProperties
                      }
                    />
                  ))}
                  {marker.showCenter ? (
                    <button
                      className={[
                        'map-linear-poi-center',
                        marker.showTextLabel ? 'has-label' : '',
                        marker.roadKind &&
                        marker.showTextLabel &&
                        !marker.iconUrl &&
                        !marker.dynamicSymbol
                          ? 'is-road-label'
                          : '',
                        marker.isVerticalLabel ? 'is-vertical' : '',
                        marker.hideIcon ? 'is-icon-hidden' : '',
                        marker.iconUrl || marker.dynamicSymbol || marker.symbolIcon
                          ? 'has-icon'
                          : '',
                        marker.id === focusedMarkerId ? 'is-selected' : '',
                        marker.id === hoveredMarkerId ? 'is-hovered' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      type="button"
                      data-map-marker-id={sourceMarker?.id}
                      onPointerDown={handleMapMarkerPointerDown}
                      onPointerEnter={() => handleMarkerHoverStart(sourceMarker?.id)}
                      onPointerLeave={() => handleMarkerHoverEnd(sourceMarker?.id)}
                      onClick={focusLinearMarker}
                      style={
                        {
                          '--linear-poi-left': `${marker.left}px`,
                          '--linear-poi-top': `${marker.top}px`,
                          '--linear-poi-color': marker.accentColor,
                          '--map-poi-label-color': resolvePoiSemanticColor(
                            sourceMarker?.categoryId,
                            areaColorByCategory,
                            sourceMarker?.iconFileName,
                          ),
                          '--map-poi-label-stroke-color':
                            'var(--map-poi-label-stroke-solid, var(--yct-color-surface-panel))',
                        } as CSSProperties
                      }
                      title={t('map.overlay.linearPoiTitle', {
                        count: marker.endpointCount,
                        name: marker.label,
                      })}
                    >
                      {marker.dynamicSymbol ? (
                        <DynamicMapMarkerSymbol symbol={marker.dynamicSymbol} />
                      ) : marker.iconUrl ? (
                        <img src={marker.iconUrl} alt="" draggable={false} />
                      ) : marker.symbolIcon ? (
                        <MaterialSymbol
                          className="map-linear-poi-symbol"
                          name={marker.symbolIcon}
                          aria-hidden="true"
                        />
                      ) : null}
                      {marker.showTextLabel ? (
                        <span className="map-marker-label">{marker.label}</span>
                      ) : null}
                    </button>
                  ) : null}
                </div>
              );
            })}
            {renderedFadeMarkers.map(({ item: marker, leaving }) => {
              const labelOccluded = isLabelOccluded(marker.left, marker.top);
              return (
                <button
                  className={[
                    'map-marker-dot',
                    !marker.isPlayer &&
                    (marker.showLabel || marker.sourceMarkerId === focusedMarkerId)
                      ? 'has-label'
                      : '',
                    !marker.iconUrl && !marker.hideIcon && !marker.isLdBuild
                      ? 'has-fallback-icon'
                      : '',
                    marker.hideIcon ? 'is-icon-hidden' : '',
                    marker.sourceMarkerId === focusedMarkerId ? 'is-selected' : '',
                    marker.roadKind ? `is-${marker.roadKind}` : '',
                    marker.playerPresence === 'offline' ? 'is-offline' : '',
                    marker.isPlayer ? 'is-player' : '',
                    marker.isCurrentAccount ? 'is-current-account' : '',
                    marker.transitOperationStatus === 'planned' ? 'is-transit-planned' : '',
                    marker.sourceMarkerId === hoveredMarkerId ? 'is-hovered' : '',
                    leaving ? 'is-overlay-leaving' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  type="button"
                  aria-label={t('map.overlay.viewMarker', { name: marker.label })}
                  data-map-marker-id={marker.sourceMarkerId}
                  key={marker.id}
                  onPointerDown={handleMapMarkerPointerDown}
                  onPointerEnter={() => handleMarkerHoverStart(marker.sourceMarkerId)}
                  onPointerLeave={() => handleMarkerHoverEnd(marker.sourceMarkerId)}
                  onClick={() => {
                    const source = centerableMarkerById.get(marker.sourceMarkerId);
                    if (source) {
                      handleMapMarkerClick(source);
                    }
                  }}
                  style={
                    {
                      '--marker-left': `${marker.left}px`,
                      '--marker-top': `${marker.top}px`,
                      '--map-marker-accent-color': resolvePoiSemanticColor(
                        marker.categoryId,
                        areaColorByCategory,
                        marker.iconFileName,
                      ),
                      // 标签文字统一取分类语义色；道路也走 road 的语义色，不再保留白字特例。
                      '--map-poi-label-color': resolvePoiSemanticColor(
                        marker.categoryId,
                        areaColorByCategory,
                        marker.iconFileName,
                      ),
                      '--map-poi-label-stroke-color':
                        'var(--map-poi-label-stroke-solid, var(--yct-color-surface-panel))',
                    } as CSSProperties
                  }
                  title={t('map.overlay.markerTitle', {
                    name: marker.label,
                    x: marker.x,
                    z: marker.z,
                  })}
                >
                  {marker.isPlayer && Number.isFinite(marker.playerRotationRadians) ? (
                    <span
                      className="map-player-direction"
                      aria-hidden="true"
                      style={{ transform: `rotate(${marker.playerRotationRadians}rad)` }}
                    />
                  ) : null}
                  {marker.transitOperationStatus === 'planned' ? (
                    <span className="map-transit-planned-station" aria-hidden="true" />
                  ) : marker.dynamicSymbol ? (
                    <DynamicMapMarkerSymbol symbol={marker.dynamicSymbol} />
                  ) : marker.isLdBuild ? (
                    <SmartQaGlyph className="ldbuild-avatar" filled size={32} />
                  ) : marker.iconUrl ? (
                    <img src={marker.iconUrl} alt="" draggable={false} />
                  ) : null}
                  <MaterialSymbol name={marker.symbolIcon ?? 'location_on'} aria-hidden="true" />
                  {!labelOccluded &&
                  !marker.isPlayer &&
                  (marker.showLabel || marker.sourceMarkerId === focusedMarkerId) ? (
                    <span className="map-marker-label">{marker.label}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : (
          <EmptyState icon="map" className="map-empty">
            <p>{loadStatus === 'loading' ? t('map.empty.loading') : t('map.empty.unavailable')}</p>
          </EmptyState>
        )}
      </div>

      {measureMode ? (
        <>
          <MapMeasureLayer
            mode={measureMode}
            points={measurePoints}
            previewPoint={measureLocked ? null : measureCrosshairWorld}
            locked={measureLocked}
            crosshair={measureLocked ? null : measureCrosshairScreen}
            project={(coordinate) => {
              const scale = getScale(mapView.zoom);
              return {
                left: viewportSize.width / 2 + (coordinate[0] - mapView.centerX) * scale,
                top: viewportSize.height / 2 + (coordinate[1] - mapView.centerZ) * scale,
              };
            }}
            viewportWidth={viewportSize.width}
            viewportHeight={viewportSize.height}
          />
          <MapMeasurePanel
            mode={measureMode}
            points={measurePoints}
            locked={measureLocked}
            validation={measureAreaValidation}
            notice={measureNotice}
            t={t}
            onAddPoint={addMeasurePoint}
            onChangeMode={changeMeasureMode}
            onClear={clearMeasure}
            onExit={exitMeasure}
            onFinish={finishMeasureArea}
            onRestart={clearMeasure}
            onUndo={undoMeasurePoint}
          />
        </>
      ) : null}

      <div className="map-toolbar">
        <IconButton
          variant="icon"
          icon="add"
          label={t('map.toolbar.zoomIn')}
          onClick={() => zoomBy(0.5)}
        />
        <IconButton
          variant="icon"
          icon="remove"
          label={t('map.toolbar.zoomOut')}
          onClick={() => zoomBy(-0.5)}
        />
        <IconButton
          variant="icon"
          icon="my_location"
          label={t('map.toolbar.reset')}
          onClick={resetView}
        />
        {webglRenderAvailable ? (
          <IconButton
            variant="icon"
            className={map3dActive ? 'is-active' : undefined}
            icon="view_in_ar"
            label={t('map.toolbar.toggle3d')}
            title={historyLocks2D ? t('map.history.3dNeedsOverlay') : t('map.layer.map3dHint')}
            aria-pressed={map3dActive}
            disabled={historyLocks2D}
            onClick={toggleMap3d}
          />
        ) : null}
        <button
          ref={measureButtonRef}
          className={measureMode ? 'icon-button is-active' : 'icon-button'}
          type="button"
          aria-label={t('map.measure.entry')}
          aria-pressed={measureMode !== null}
          disabled={map3dActive}
          title={map3dActive ? t('map.measure.unsupported3d') : undefined}
          onClick={() => {
            if (measureMode) {
              exitMeasure();
            } else {
              startMeasure();
            }
          }}
        >
          <span className="material-symbols-outlined">straighten</span>
        </button>
        <IconButton
          variant="icon"
          className={layerPanelOpen ? 'is-active' : undefined}
          icon="layers"
          label={t('map.layer.open')}
          aria-expanded={layerPanelOpen}
          aria-controls="map-layer-panel"
          onClick={() => setLayerPanelOpen((current) => !current)}
        />
      </div>

      {map3dActive && map3dMounted ? (
        <div
          ref={map3dControlsRef}
          className={
            map3dControlsPosition ? 'map-3d-control-bar is-positioned' : 'map-3d-control-bar'
          }
          role="group"
          aria-label={t('map.3d.title')}
          onPointerDown={(event) => event.stopPropagation()}
          style={
            map3dControlsPosition
              ? {
                  left: `${map3dControlsPosition.left}px`,
                  top: `${map3dControlsPosition.top}px`,
                  bottom: 'auto',
                  transform: 'none',
                }
              : undefined
          }
        >
          <span
            className="map-3d-control-bar-handle"
            role="button"
            tabIndex={0}
            aria-label={t('map.measure.dragHint')}
            title={t('map.measure.dragHint')}
            onPointerDown={handleMap3dControlsDragStart}
            onPointerMove={handleMap3dControlsDragMove}
            onPointerUp={handleMap3dControlsDragEnd}
            onPointerCancel={handleMap3dControlsDragEnd}
          >
            <span className="material-symbols-outlined is-grip" aria-hidden="true">
              open_with
            </span>
          </span>
          <span className="map-3d-control-bar-divider" aria-hidden="true" />
          {!map3dControlsCollapsed ? (
            <>
              <button
                type="button"
                aria-label={t('map.3d.rotateLeft')}
                title={t('map.3d.rotateLeft')}
                onClick={() => {
                  lastControlsInteractionRef.current = Date.now();
                  // 与 Q 键的调换保持一致：左转按钮使用与 Q 相同的旋转方向。
                  map3dControllerRef.current?.rotateBy(15);
                }}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  turn_left
                </span>
              </button>
              <button
                type="button"
                aria-label={t('map.3d.pitchDown')}
                title={t('map.3d.pitchDown')}
                onClick={() => {
                  lastControlsInteractionRef.current = Date.now();
                  map3dControllerRef.current?.pitchBy(-8);
                }}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  keyboard_arrow_down
                </span>
              </button>
            </>
          ) : null}
          <button
            type="button"
            aria-label={t('map.3d.reset')}
            title={t('map.3d.reset')}
            onClick={() => {
              lastControlsInteractionRef.current = Date.now();
              map3dControllerRef.current?.resetView();
            }}
          >
            <span className="map-3d-compass-stage" aria-hidden="true">
              <span
                className="map-3d-compass-3d"
                style={
                  {
                    '--map-3d-compass-rotation': `${map3dOrientation.heading}deg`,
                    '--map-3d-compass-tilt': `${90 - map3dOrientation.pitch}deg`,
                  } as CSSProperties
                }
              >
                <span className="map-3d-compass-ring">
                  <span className="map-3d-compass">
                    <span className="material-symbols-outlined">navigation</span>
                  </span>
                </span>
              </span>
            </span>
          </button>
          {!map3dControlsCollapsed ? (
            <>
              <button
                type="button"
                aria-label={t('map.3d.pitchUp')}
                title={t('map.3d.pitchUp')}
                onClick={() => {
                  lastControlsInteractionRef.current = Date.now();
                  map3dControllerRef.current?.pitchBy(8);
                }}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  keyboard_arrow_up
                </span>
              </button>
              <button
                type="button"
                aria-label={t('map.3d.rotateRight')}
                title={t('map.3d.rotateRight')}
                onClick={() => {
                  lastControlsInteractionRef.current = Date.now();
                  map3dControllerRef.current?.rotateBy(-15);
                }}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  turn_right
                </span>
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="map-3d-control-bar-toggle"
            aria-label={t(
              map3dControlsCollapsed ? 'map.3d.expandControls' : 'map.3d.collapseControls',
            )}
            title={t(map3dControlsCollapsed ? 'map.3d.expandControls' : 'map.3d.collapseControls')}
            aria-expanded={!map3dControlsCollapsed}
            onClick={() => {
              lastControlsInteractionRef.current = Date.now();
              setMap3dControlsCollapsed((current) => !current);
            }}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              {map3dControlsCollapsed ? 'unfold_more' : 'unfold_less'}
            </span>
          </button>
        </div>
      ) : null}

      {layerPanelOpen ? (
        <aside className="map-layer-panel" id="map-layer-panel" aria-label={t('map.layer.aria')}>
          <div
            ref={browseModeControlWrapRef}
            className={
              compactMapModeLabels
                ? 'map-browse-mode-control-wrap is-label-compact'
                : 'map-browse-mode-control-wrap'
            }
            data-mode-count={mapModeOptions.length}
          >
            <SegmentedControl
              className="map-browse-mode-control"
              role="tablist"
              ariaLabel={t('map.layer.modeAria')}
              value={activeMapMode}
              onChange={selectMapMode}
              options={mapModeOptions.map((mode) => ({
                value: mode.value,
                // 紧凑模式会隐藏非选中项文字，这里保留可访问名称与悬停提示。
                ariaLabel: t(mode.labelKey),
                title: t(mode.labelKey),
                label: (
                  <>
                    <span className="material-symbols-outlined" aria-hidden="true">
                      {mode.icon}
                    </span>
                    <span>{t(mode.labelKey)}</span>
                  </>
                ),
              }))}
            />
          </div>
          {activeMapMode === 'satellite' && tileProviders.length > 1 ? (
            <label className="map-tile-provider-select">
              <span className="material-symbols-outlined" aria-hidden="true">
                map
              </span>
              <span>
                <strong>{t('map.layer.tileProvider')}</strong>
                <select
                  value={activeTileProvider?.id ?? ''}
                  onChange={(event) => updateSelectedTileProviderId(event.currentTarget.value)}
                  aria-label={t('map.layer.tileProviderAria')}
                >
                  {tileProviders.map((provider) => (
                    <option value={provider.id} key={provider.id}>
                      {getLocalizedTileProviderName(provider, t)}
                    </option>
                  ))}
                </select>
              </span>
            </label>
          ) : null}
          {activeMapMode === 'history' ? (
            <section className="map-history-panel" aria-label={t('map.history.title')}>
              {sortedHistoryVersions.length === 0 ? (
                <p className="map-history-note">{t('map.history.empty')}</p>
              ) : (
                <>
                  <label className="map-tile-provider-select map-history-version-field">
                    <span className="material-symbols-outlined" aria-hidden="true">
                      history
                    </span>
                    <span>
                      <strong>{t('map.history.versionLabel')}</strong>
                      <select
                        className="map-history-select"
                        value={historyVersionId ?? ''}
                        aria-label={t('map.history.selectAria')}
                        onChange={(event) =>
                          selectHistoryVersion(event.currentTarget.value || null)
                        }
                      >
                        <option value="">{t('map.history.optionCurrent')}</option>
                        {sortedHistoryVersions.map((version) => (
                          <option value={version.id} key={version.id}>
                            {formatHistoryVersionOption(version, t)}
                          </option>
                        ))}
                      </select>
                    </span>
                  </label>

                  <div className="map-history-switch">
                    <Button
                      variant="secondary"
                      disabled={!previousHistoryVersion}
                      aria-keyshortcuts="Alt+ArrowLeft"
                      onClick={() =>
                        previousHistoryVersion && selectHistoryVersion(previousHistoryVersion.id)
                      }
                    >
                      {t('map.history.previous')}
                    </Button>
                    <span className="map-history-position">
                      {activeHistoryVersion
                        ? historyPosition >= 0
                          ? t('map.history.position', {
                              index: historyPosition + 1,
                              total: navigableHistoryVersions.length,
                            })
                          : t('map.history.unknownPosition')
                        : t('map.history.currentCaption')}
                    </span>
                    <Button
                      variant="secondary"
                      disabled={!nextHistoryVersion}
                      aria-keyshortcuts="Alt+ArrowRight"
                      onClick={() =>
                        nextHistoryVersion && selectHistoryVersion(nextHistoryVersion.id)
                      }
                    >
                      {t('map.history.next')}
                    </Button>
                  </div>

                  {activeHistoryVersion ? (
                    <>
                      <p className="map-history-note">
                        {formatHistoryVersionMeta(activeHistoryVersion, t)}
                      </p>
                      <label className="map-history-current-data">
                        <input
                          type="checkbox"
                          checked={historyOverlaysFromCurrentData}
                          onChange={(event) => {
                            const checked = event.currentTarget.checked;
                            setHistoryOverlaysFromCurrentData(checked);
                            setMarkersVisible(checked);
                            setPlayersVisible(checked);
                            setLinearFeaturesVisible(checked);
                          }}
                        />
                        <span>{t('map.history.showCurrentData')}</span>
                      </label>
                      {historyOverlaysFromCurrentData ? (
                        <p className="map-history-warning">{t('map.history.currentDataBadge')}</p>
                      ) : null}
                      <div className="map-history-actions">
                        <Button
                          variant="secondary"
                          icon="share"
                          onClick={() => void shareHistoryView()}
                        >
                          {t('map.history.share')}
                        </Button>
                      </div>
                      {historyShareStatus ? (
                        <p className="map-history-note" role="status">
                          {historyShareStatus}
                        </p>
                      ) : null}
                    </>
                  ) : null}
                </>
              )}

              {historyNotice ? (
                <p className="map-history-warning" role="status">
                  {getMapHistoryNoticeText(historyNotice, activeHistoryVersion, t)}
                </p>
              ) : null}
            </section>
          ) : null}
          <p className="map-layer-note">
            {activeMapMode === 'history'
              ? t('map.layer.noteHistory')
              : activeMapMode === 'satellite'
                ? t('map.layer.noteSatellite', {
                    name:
                      activeTileProviderName ??
                      activeTileProvider?.name ??
                      t('map.source.tileFallback'),
                  })
                : activeMapMode === 'road-network'
                  ? t('map.layer.noteRoadNetwork')
                  : t('map.layer.noteTraffic')}
          </p>
          {activeMapMode !== 'history' || historyOverlaysFromCurrentData ? (
            <div className="map-layer-option-list">
              <MapLayerToggle
                icon="location_on"
                title={t('map.layer.markers')}
                detail={
                  markersVisible ? t('map.layer.markersVisible') : t('map.layer.markersHidden')
                }
                checked={markersVisible}
                onChange={setMarkersVisible}
              />
              <MapLayerToggle
                icon="person_pin_circle"
                title={t('map.layer.players')}
                detail={
                  playersVisible ? t('map.layer.playersVisible') : t('map.layer.playersHidden')
                }
                checked={playersVisible}
                onChange={setPlayersVisible}
              />
              <MapLayerToggle
                icon="route"
                title={t('map.layer.linearFeatures')}
                detail={
                  linearFeaturesVisible
                    ? t('map.layer.linearFeaturesVisible')
                    : t('map.layer.linearFeaturesHidden')
                }
                checked={linearFeaturesVisible}
                onChange={setLinearFeaturesVisible}
              />
            </div>
          ) : null}
          {activeMapMode !== 'history' ? (
            <>
              <Button
                variant="primary"
                icon="add_location_alt"
                disabled={publicPoiCategories.length === 0}
                onClick={() => setPoiSubmitDialogOpen(true)}
              >
                {t('map.layer.submitPoi')}
              </Button>
              {poiSubmitStatus ? <p className="map-source-note">{poiSubmitStatus}</p> : null}
            </>
          ) : null}
        </aside>
      ) : null}
      {lineInfoDialogOpen && focusedTransitLine ? (
        <Modal
          labelledBy="map-line-info-title"
          className="map-line-info-modal"
          onBackdropClick={() => setLineInfoDialogOpen(false)}
        >
          <div className="section-heading">
            <h2 id="map-line-info-title">
              {t('map.lineInfo.title', { name: focusedTransitLine.name })}
            </h2>
            <IconButton
              icon="close"
              label={t('map.poi.close')}
              onClick={() => setLineInfoDialogOpen(false)}
            />
          </div>
          <dl className="line-attribute-list">
            <div>
              <dt>{t('lineDetail.firstLast')}</dt>
              <dd>{formatTransitLineTime(focusedTransitLine, t)}</dd>
            </div>
            <div>
              <dt>{t('lineDetail.operator')}</dt>
              <dd>
                <TransitOperatorName
                  name={focusedTransitLine.operator}
                  url={focusedTransitLine.operatorUrl}
                  fallback={t('lineDetail.toBeAdded')}
                />
              </dd>
            </div>
            <div>
              <dt>{t('map.lineDetail.fare')}</dt>
              <dd>
                {formatFareTextWithoutCurrencyUnit(focusedTransitLine.fare) ??
                  t('lineDetail.toBeAdded')}
              </dd>
            </div>
            <div>
              <dt>{t('map.lineDetail.stations')}</dt>
              <dd>
                {focusedTransitLine.displayFirstStationName &&
                focusedTransitLine.displayLastStationName
                  ? `${focusedTransitLine.displayFirstStationName} → ${focusedTransitLine.displayLastStationName}`
                  : focusedTransitLine.firstStationName && focusedTransitLine.lastStationName
                    ? `${focusedTransitLine.firstStationName} → ${focusedTransitLine.lastStationName}`
                    : t('lineDetail.extra.stations', {
                        count:
                          focusedTransitLine.stationStops?.length ??
                          focusedTransitLine.stationNames.length,
                      })}
              </dd>
            </div>
          </dl>
        </Modal>
      ) : null}
      {poiSubmitDialogOpen ? (
        <Modal
          labelledBy="map-poi-submit-title"
          className="map-poi-submit-modal"
          onBackdropClick={() => setPoiSubmitDialogOpen(false)}
        >
          <div className="section-heading">
            <h2 id="map-poi-submit-title">{t('map.poiSubmit.title')}</h2>
            <IconButton
              icon="close"
              label={t('map.poiSubmit.close')}
              onClick={() => setPoiSubmitDialogOpen(false)}
            />
          </div>
          <form className="map-poi-submit-form" id={poiSubmitFormId} onSubmit={submitPoi}>
            <label>
              <span>{t('map.poiSubmit.name')}</span>
              <input
                autoFocus
                value={poiTitle}
                onChange={(event) => setPoiTitle(event.currentTarget.value)}
                placeholder={t('map.poiSubmit.namePlaceholder')}
                aria-label={t('map.poiSubmit.name')}
              />
            </label>
            <label>
              <span>{t('map.poiSubmit.category')}</span>
              <select
                value={poiCategoryId}
                onChange={(event) => setPoiCategoryId(event.currentTarget.value)}
                aria-label={t('map.poiSubmit.category')}
              >
                {publicPoiCategories.map((category) => (
                  <option value={category.id} key={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('map.poiSubmit.description')}</span>
              <textarea
                value={poiDescription}
                onChange={(event) => setPoiDescription(event.currentTarget.value)}
                placeholder={t('map.poiSubmit.descriptionPlaceholder')}
                aria-label={t('map.poiSubmit.description')}
                maxLength={1000}
              />
            </label>
            <label>
              <span>{t('map.poiSubmit.openingHours')}</span>
              <input
                value={poiOpeningHours}
                onChange={(event) => setPoiOpeningHours(event.currentTarget.value)}
                placeholder={t('map.poiSubmit.openingHoursPlaceholder')}
                aria-label={t('map.poiSubmit.openingHours')}
                maxLength={500}
              />
            </label>
            <label>
              <span>{t('map.poiSubmit.address')}</span>
              <input
                value={poiAddress}
                onChange={(event) => updatePoiAddress(event.currentTarget.value)}
                placeholder={t('map.poiSubmit.addressPlaceholder')}
                aria-label={t('map.poiSubmit.address')}
                maxLength={300}
              />
            </label>
            <label>
              <span>{t('map.poiSubmit.floor')}</span>
              <input
                value={poiFloorLabel}
                onChange={(event) => setPoiFloorLabel(event.currentTarget.value)}
                placeholder={t('map.poiSubmit.floorPlaceholder')}
                aria-label={t('map.poiSubmit.floor')}
                maxLength={40}
              />
            </label>
            <label>
              <span>{t('map.poiSubmit.addressRoad')}</span>
              <select
                value={poiAddressRoadMarkerId}
                disabled={!poiAddress.trim()}
                onChange={(event) => setPoiAddressRoadMarkerId(event.currentTarget.value)}
                aria-label={t('map.poiSubmit.addressRoad')}
              >
                <option value="">{t('map.poiSubmit.noAddressRoad')}</option>
                {poiAddressRoadOptions.map((marker) => (
                  <option value={marker.id} key={marker.id}>
                    {marker.label}
                  </option>
                ))}
              </select>
            </label>
            <PoiFacilityEditor facilities={poiFacilities} onChange={setPoiFacilities} />
            <label>
              <span>{t('map.poiSubmit.href')}</span>
              <input
                type="url"
                value={poiHref}
                onChange={(event) => setPoiHref(event.currentTarget.value)}
                placeholder={t('map.poiSubmit.hrefPlaceholder')}
                aria-label={t('map.poiSubmit.href')}
              />
            </label>
            <label>
              <span>{t('map.poiSubmit.imageFile')}</span>
              <input
                key={poiImageFileInputKey}
                type="file"
                multiple
                accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
                onChange={(event) =>
                  setPoiImageFiles(Array.from(event.currentTarget.files ?? []).slice(0, 12))
                }
                aria-label={t('map.poiSubmit.imageFile')}
              />
              {poiImageFiles.length > 0 ? (
                <small>{t('map.poiSubmit.imageFileCount', { count: poiImageFiles.length })}</small>
              ) : null}
            </label>
            <label>
              <span>{t('map.poiSubmit.imageUrl')}</span>
              <input
                type="url"
                value={poiImageUrl}
                onChange={(event) => setPoiImageUrl(event.currentTarget.value)}
                placeholder={t('map.poiSubmit.imageUrlPlaceholder')}
                aria-label={t('map.poiSubmit.imageUrl')}
              />
            </label>
            <div className="map-poi-coordinate-row">
              <label>
                <span>{t('map.poiSubmit.x')}</span>
                <input
                  type="number"
                  value={poiX}
                  onChange={(event) => setPoiX(event.currentTarget.value)}
                  placeholder="X"
                  aria-label={t('map.poiSubmit.x')}
                />
              </label>
              <label>
                <span>{t('map.poiSubmit.z')}</span>
                <input
                  type="number"
                  value={poiZ}
                  onChange={(event) => setPoiZ(event.currentTarget.value)}
                  placeholder="Z"
                  aria-label={t('map.poiSubmit.z')}
                />
              </label>
              <Button variant="secondary" icon="add_location_alt" onClick={beginPoiCoordinatePick}>
                {t('map.poiSubmit.pickOnMap')}
              </Button>
            </div>
          </form>
          {poiSubmitStatus ? <p className="map-source-note">{poiSubmitStatus}</p> : null}
          <div className="admin-content-actions">
            <Button
              type="submit"
              form={poiSubmitFormId}
              loading={poiSubmitBusy}
              icon="upload"
              disabled={poiSubmitBusy || publicPoiCategories.length === 0}
            >
              {poiSubmitBusy ? t('map.poiSubmit.submitting') : t('map.poiSubmit.submit')}
            </Button>
          </div>
        </Modal>
      ) : null}
      {routePlanRequirementDialogOpen && routePlanDraft ? (
        <RouteRequirementDialog
          enabledModes={routeTransportModes}
          timeMode={routePlanTimeMode}
          timeValue={routePlanTimeValue}
          t={t}
          onCancel={() => setRoutePlanRequirementDialogOpen(false)}
          onConfirm={({ enabledModes, timeMode, timeValue }) => {
            setRouteTransportModes(enabledModes);
            setRoutePlanTimeMode(timeMode);
            setRoutePlanTimeValue(timeValue);
            setRoutePlanRequirementDialogOpen(false);
          }}
        />
      ) : null}
      {shareTarget ? (
        <MapShareDialog
          iconBaseUrl={markerIconBaseUrl}
          locale={locale}
          target={shareTarget}
          t={t}
          onClose={() => setShareTarget(null)}
        />
      ) : null}
      <MapStageLegal />
    </section>
  );
}

function MapShareDialog({
  iconBaseUrl,
  locale,
  target,
  t,
  onClose,
}: Readonly<{
  iconBaseUrl: string;
  locale: LocaleCode;
  target: MapShareTarget;
  t: Translate;
  onClose: () => void;
}>) {
  const previewRef = useRef<HTMLElement | null>(null);
  const [busyMode, setBusyMode] = useState<MapShareMode | null>(null);
  const [copyKind, setCopyKind] = useState<MapShareCopyKind>('link');
  const [busyCopy, setBusyCopy] = useState<MapShareCopyKind | null>(null);
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState('');
  const [shortShareUrl, setShortShareUrl] = useState<string | null>(null);
  const [shortShareLinkLoading, setShortShareLinkLoading] = useState(true);
  const payload = useMemo(
    () => buildMapSharePayload(target, t, shortShareUrl ?? undefined, iconBaseUrl),
    [iconBaseUrl, shortShareUrl, t, target],
  );
  // 分享图只使用站内优化地址：既避免原图拉伸，也保证导出画布不被跨域图片污染。
  // 无法优化的外链直接不展示，卡片退回无图布局。
  const shareImageSrc = useMemo(
    () =>
      payload.imageUrl
        ? buildShareImagePreviewSrc(appPath(payload.imageUrl), {
            origin: typeof window === 'undefined' ? undefined : window.location.origin,
          })
        : undefined,
    [payload.imageUrl],
  );
  const [shareImageFailed, setShareImageFailed] = useState(false);
  const [shareIconFailed, setShareIconFailed] = useState(false);

  useEffect(() => {
    setShareImageFailed(false);
  }, [shareImageSrc]);

  useEffect(() => {
    setShareIconFailed(false);
  }, [payload.iconUrl]);
  const copyOptions = useMemo(
    () => mapShareCopyKinds.filter((kind) => Boolean(getMapShareCopyValue(payload, kind))),
    [payload],
  );
  const selectedCopyKind = copyOptions.includes(copyKind) ? copyKind : copyOptions[0];
  const useWordmarkLogo = locale !== 'en';

  useEffect(() => {
    let cancelled = false;
    setShortShareLinkLoading(true);
    setShortShareUrl(null);
    void createMapShortShareLink(target)
      .then((url) => {
        if (!cancelled) {
          setShortShareUrl(url);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) {
          setShortShareLinkLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [target]);

  useEffect(() => {
    let cancelled = false;
    setQrCodeDataUrl('');
    void QRCode.toDataURL(payload.url, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 104,
      color: {
        dark: '#263c3a',
        light: '#ffffff',
      },
    })
      .then((dataUrl) => {
        if (!cancelled) {
          setQrCodeDataUrl(dataUrl);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrCodeDataUrl('');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [payload.url]);

  useEffect(() => {
    if (selectedCopyKind && selectedCopyKind !== copyKind) {
      setCopyKind(selectedCopyKind);
    }
  }, [copyKind, selectedCopyKind]);

  const performShare = async (mode: MapShareMode) => {
    setBusyMode(mode);

    try {
      const status = await runMapShareAction({
        mode,
        payload,
        previewElement: previewRef.current,
        t,
      });
      publishToastRequested({
        dedupeKey: 'map-share-action',
        message: status,
        tone: 'success',
      });
      onClose();
    } catch {
      publishToastRequested({
        dedupeKey: 'map-share-action',
        message: t('map.share.unavailable'),
        tone: 'error',
      });
    } finally {
      setBusyMode(null);
    }
  };

  const performCopy = async () => {
    if (!selectedCopyKind) {
      return;
    }
    const value = getMapShareCopyValue(payload, selectedCopyKind);
    if (!value) {
      return;
    }

    const successMessage = t(mapShareCopySuccessKeys[selectedCopyKind]);
    const kind = selectedCopyKind;
    setBusyCopy(kind);
    try {
      await copyTextToClipboard(value);
      publishToastRequested({
        dedupeKey: 'map-share-action',
        message: successMessage,
        tone: 'success',
      });
    } catch {
      publishToastRequested({
        dedupeKey: 'map-share-action',
        message: t('map.share.unavailable'),
        tone: 'error',
      });
    } finally {
      setBusyCopy(null);
    }
  };

  return (
    <Modal
      labelledBy="map-share-title"
      backdropClassName="map-share-backdrop"
      className="map-share-dialog"
      onBackdropClick={() => onClose}
    >
      <div className="section-heading">
        <h2 id="map-share-title">{t('map.share.title')}</h2>
        <IconButton icon="close" label={t('map.share.close')} onClick={onClose} />
      </div>
      <article
        className="map-share-preview"
        ref={previewRef}
        style={{ '--map-share-color': payload.color } as CSSProperties}
      >
        {shareImageSrc && !shareImageFailed ? (
          <figure className="map-share-preview-media">
            <img
              alt=""
              decoding="async"
              loading="eager"
              onError={() => setShareImageFailed(true)}
              src={shareImageSrc}
            />
          </figure>
        ) : null}
        <div className="map-share-preview-heading">
          {payload.iconUrl && !shareIconFailed ? (
            <span className="map-share-preview-icon is-image">
              <img
                alt=""
                decoding="async"
                draggable={false}
                loading="eager"
                onError={() => setShareIconFailed(true)}
                src={payload.iconUrl}
              />
            </span>
          ) : (
            <span className="material-symbols-outlined map-share-preview-icon" aria-hidden="true">
              {payload.icon}
            </span>
          )}
          <span>
            <strong>{payload.title}</strong>
            <small>{payload.eyebrow}</small>
          </span>
        </div>
        {payload.meta.length > 0 ? (
          <div className="map-share-preview-meta">
            {payload.meta.map((item, index) => (
              <span key={`${item}-${index}`}>{item}</span>
            ))}
          </div>
        ) : null}
        {payload.description ? (
          <p className="map-share-preview-description">{payload.description}</p>
        ) : null}
        {payload.steps.length > 0 ? (
          <ol className="map-route-step-timeline map-share-preview-steps">
            {payload.steps.map((step, index) => {
              const markerIcon = getRouteShareStepMarkerIcon(step);

              return (
                <li
                  className={`is-${step.kind}${step.role ? ` is-${step.role}` : ''}`}
                  key={`${step.kind}-${step.label}-${index}`}
                  style={{ '--route-step-color': step.color ?? payload.color } as CSSProperties}
                >
                  <span className="map-route-step-marker" aria-hidden="true">
                    {markerIcon ? (
                      <span className="material-symbols-outlined">{markerIcon}</span>
                    ) : (
                      getRouteStepMarkerText(step, t)
                    )}
                  </span>
                  <span className="map-route-step-content">
                    <span className="map-route-step-main">
                      <span className="map-route-step-label">{step.label}</span>
                    </span>
                    {step.kind === 'walk' && step.details?.length ? (
                      <ul className="map-route-step-detail-list">
                        {step.details.map((detail, detailIndex) => (
                          <li key={`${step.kind}-${step.label}-detail-${detailIndex}`}>
                            <span
                              className="material-symbols-outlined map-share-detail-symbol"
                              aria-hidden="true"
                            >
                              {detail.icon}
                            </span>
                            <span
                              className={
                                detail.kind
                                  ? `map-route-step-detail-label is-${detail.kind}`
                                  : 'map-route-step-detail-label'
                              }
                            >
                              {formatShareRouteDetailLabel(detail, t)}
                            </span>
                            {detail.meta ? <small>{detail.meta}</small> : null}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ol>
        ) : null}
        <footer className="map-share-preview-footer">
          <div className="map-share-preview-footer-copy">
            <span>{t('map.share.footerPrefix')}</span>
            {useWordmarkLogo ? (
              <BrandWordmark />
            ) : (
              <span className="map-share-preview-footer-brand">
                <BrandSymbol />
                <strong>Yuchengtong</strong>
              </span>
            )}
            <small>{t('map.share.footerDisclaimer')}</small>
          </div>
          {qrCodeDataUrl ? (
            <img className="map-share-preview-qr" src={qrCodeDataUrl} alt={t('map.share.qrCode')} />
          ) : (
            <span className="map-share-preview-qr-placeholder" aria-hidden="true" />
          )}
        </footer>
        <p className="map-share-preview-url">{payload.url}</p>
      </article>
      <div className="map-share-actions" aria-label={t('map.share.actions')}>
        {copyOptions.length > 0 ? (
          <div className="map-share-copy-control">
            <label className="map-share-copy-select">
              <span className="material-symbols-outlined" aria-hidden="true">
                content_copy
              </span>
              <span>
                <strong>{t('map.share.copyKind')}</strong>
                <select
                  value={selectedCopyKind ?? ''}
                  onChange={(event) => setCopyKind(event.currentTarget.value as MapShareCopyKind)}
                  disabled={busyMode !== null || busyCopy !== null}
                  aria-label={t('map.share.copyKind')}
                >
                  {copyOptions.map((kind) => (
                    <option value={kind} key={kind}>
                      {t(mapShareCopyLabelKeys[kind])}
                    </option>
                  ))}
                </select>
              </span>
            </label>
            <Button
              variant="secondary"
              icon="content_copy"
              loading={busyCopy !== null || (selectedCopyKind === 'link' && shortShareLinkLoading)}
              disabled={
                busyMode !== null ||
                busyCopy !== null ||
                !selectedCopyKind ||
                (selectedCopyKind === 'link' && shortShareLinkLoading)
              }
              onClick={() => void performCopy()}
            >
              {busyCopy !== null || (selectedCopyKind === 'link' && shortShareLinkLoading)
                ? t('map.share.processing')
                : t('map.share.copy')}
            </Button>
          </div>
        ) : null}
        {mapShareModes.map((mode) => (
          <Button
            variant={mode === 'image' ? 'primary' : 'secondary'}
            key={mode}
            icon={mapShareModeIcons[mode]}
            loading={busyMode === mode || (mode === 'link' && shortShareLinkLoading)}
            disabled={
              busyMode !== null ||
              busyCopy !== null ||
              (mode === 'image' && !qrCodeDataUrl) ||
              (mode === 'link' && shortShareLinkLoading)
            }
            onClick={() => void performShare(mode)}
          >
            {busyMode === mode || (mode === 'link' && shortShareLinkLoading)
              ? t('map.share.processing')
              : t(mapShareModeLabelKeys[mode])}
          </Button>
        ))}
      </div>
    </Modal>
  );
}

type TransitLineMarker = EndpointGroupMarker & {
  categoryId: 'transit-line';
  geometry: Extract<MapGeometry, { type: 'MultiPoint' }>;
};

type ShapeMarker = LocalizedMapMarker & {
  geometry: Exclude<MapGeometry, { type: 'Point' } | { type: 'MultiPoint' }>;
};

type SidebarMarker = CenterableMarker;

function isCenterableMarker(
  marker: MapMarkerSnapshot['markers'][number],
): marker is CenterableMarker {
  return getMapGeometryCoordinates(marker.geometry).length > 0;
}

function MapStageLegal() {
  const { t } = useI18n();

  return (
    <footer className="map-legal" aria-label={t('siteLegal.aria')}>
      <p>{t('siteLegal.disclaimer')}</p>
      <p>
        <a href="https://beian.miit.gov.cn/" target="_blank" rel="noreferrer">
          {t('siteLegal.icp')}
        </a>
        <a
          href="https://beian.mps.gov.cn/#/query/webSearch?code=21100502000117"
          target="_blank"
          rel="noreferrer"
        >
          {t('siteLegal.police')}
        </a>
      </p>
    </footer>
  );
}

function formatHistoryVersionOption(version: MapHistoryVersionDescriptor, t: Translate): string {
  return version.worldDataDate
    ? t('map.history.optionWithDate', { name: version.name, date: version.worldDataDate })
    : t('map.history.optionUnknownDate', { name: version.name });
}

function formatHistoryVersionMeta(version: MapHistoryVersionDescriptor, t: Translate): string {
  return t('map.history.versionMeta', {
    date: version.worldDataDate ?? t('map.history.dateUnknown'),
    note: version.dateNote ? ` ${version.dateNote}` : '',
    minZoom: version.zoomRange.minZoom,
    maxZoom: version.zoomRange.maxZoom,
    minX: version.coverage.minX,
    maxX: version.coverage.maxX,
    minZ: version.coverage.minZ,
    maxZ: version.coverage.maxZ,
  });
}

function getMapHistoryNoticeText(
  notice: MapHistoryNotice,
  version: MapHistoryVersionDescriptor | null,
  t: Translate,
): string {
  if (notice === 'unknown-version') {
    return t('map.history.notice.unknownVersion');
  }
  if (notice === 'archived-version') {
    return t('map.history.notice.archivedVersion');
  }
  if (notice === 'invalid-view') {
    return t('map.history.notice.invalidView');
  }
  return t('map.history.notice.viewClamped', {
    minZoom: version?.zoomRange.minZoom ?? '',
    maxZoom: version?.zoomRange.maxZoom ?? '',
  });
}

function TileLayerView({
  layer,
  className,
  historyVersionId,
  onTileStatus,
}: Readonly<{
  layer: TileLayer;
  className: string;
  historyVersionId?: string | null;
  onTileStatus?: (tileId: string, status: 'loaded' | 'missing') => void;
}>) {
  return (
    <div className={className}>
      {layer.tiles.map((tile) => {
        const style = {
          '--tile-left': `${tile.left}px`,
          '--tile-top': `${tile.top}px`,
          '--tile-display-size': `${tile.displaySize}px`,
        } as CSSProperties;

        if (historyVersionId) {
          return (
            <HistoryTileView
              key={tile.id}
              tile={tile}
              style={style}
              versionId={historyVersionId}
              onStatus={onTileStatus}
            />
          );
        }

        return (
          <img
            className="unmined-tile"
            src={tile.url}
            alt=""
            draggable={false}
            key={tile.id}
            style={style}
          />
        );
      })}
    </div>
  );
}

/**
 * 历史瓦片单独渲染：请求失败时显示缺图占位并上报，绝不换用当前瓦片。
 */
function HistoryTileView({
  tile,
  style,
  versionId,
  onStatus,
}: Readonly<{
  tile: VisibleTile;
  style: CSSProperties;
  versionId: string;
  onStatus?: (tileId: string, status: 'loaded' | 'missing') => void;
}>) {
  const [status, setStatus] = useState<'pending' | 'loaded' | 'missing'>('pending');

  if (status === 'missing') {
    return (
      <span
        className="unmined-tile is-history-missing"
        style={style}
        data-history-version={versionId}
        data-history-tile-state="missing"
        aria-hidden="true"
      />
    );
  }

  return (
    <img
      className="unmined-tile"
      src={tile.url}
      alt=""
      draggable={false}
      style={style}
      data-history-version={versionId}
      data-history-tile-state={status}
      onLoad={() => {
        setStatus('loaded');
        onStatus?.(tile.id, 'loaded');
      }}
      onError={() => {
        setStatus('missing');
        onStatus?.(tile.id, 'missing');
      }}
    />
  );
}

function TraceLayerView({
  trace,
  kind,
  title,
}: Readonly<{ trace: ProjectedRoadTrace; kind: 'road' | 'transit' | 'route'; title: string }>) {
  const pathClassName =
    kind === 'road'
      ? [
          'map-road-trace',
          trace.roadKind === 'highway' ? 'is-highway' : '',
          trace.isSelected ? 'is-selected' : '',
          trace.isMuted ? 'is-muted' : '',
        ]
          .filter(Boolean)
          .join(' ')
      : kind === 'route'
        ? 'map-route-trace is-selected'
        : ['map-transit-trace', trace.isSelected ? 'is-selected' : ''].filter(Boolean).join(' ');

  return (
    <svg
      className="map-trace-block"
      viewBox={trace.viewBox}
      preserveAspectRatio="none"
      style={
        {
          '--trace-left': `${trace.left}px`,
          '--trace-top': `${trace.top}px`,
          '--trace-width': `${trace.width}px`,
          '--trace-height': `${trace.height}px`,
          '--road-trace-color': trace.accentColor,
          '--transit-trace-color': trace.accentColor,
          '--route-trace-color': trace.accentColor,
        } as CSSProperties
      }
    >
      {kind === 'transit' && trace.transitSegments?.length ? (
        trace.transitSegments.map((segment, index) => (
          <path
            className={`${pathClassName}${
              segment.operationStatus === 'planned' ? ' is-planned' : ''
            }`}
            d={segment.path}
            key={`${trace.id}-transit-segment-${index}`}
            style={{
              stroke: segment.operationStatus === 'planned' ? '#7A8380' : trace.accentColor,
            }}
          >
            <title>{title}</title>
          </path>
        ))
      ) : kind === 'route' && trace.segments?.length ? (
        trace.segments.map((segment, index) => (
          <path
            className={pathClassName}
            d={segment.path}
            key={`${trace.id}-segment-${index}`}
            style={{ stroke: segment.color }}
          >
            <title>{title}</title>
          </path>
        ))
      ) : (
        <path className={pathClassName} d={trace.path} style={{ stroke: trace.accentColor }}>
          <title>{title}</title>
        </path>
      )}
      {kind === 'route'
        ? trace.routeRoadSegments?.map((segment) => (
            <path
              className="map-route-road-segment"
              d={segment.path}
              key={segment.id}
              style={{ stroke: segment.color }}
            >
              <title>{segment.label}</title>
            </path>
          ))
        : null}
    </svg>
  );
}

function TransitLineMapDetail({
  direction,
  line,
  lineColor,
  modeProfiles,
  onDirectionChange,
  onFocusStation,
  onSelectStation,
  referenceCoordinate,
  segmentMinutes,
  stops,
  t,
}: Readonly<{
  direction: TransitLineTravelDirection;
  line: TransitOverviewLine;
  lineColor?: string;
  modeProfiles: TransitModeProfileForMap[];
  onDirectionChange: (direction: TransitLineTravelDirection) => void;
  onFocusStation: (stationName: string) => void;
  onSelectStation: (stationName: string) => void;
  referenceCoordinate: [number, number];
  segmentMinutes?: number[];
  stops?: TransitRouteStop[];
  t: Translate;
}>) {
  const stationStops = getDirectionalLineStops(line, direction);
  const [now, setNow] = useState(() => new Date());
  const [selectedStationName, setSelectedStationName] = useState<string | undefined>();
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30 * 1000);
    return () => window.clearInterval(timer);
  }, []);
  const realtimeDepartureTimes = getDirectionalDepartureTimes(line, direction);
  const tripLabels = getDirectionalTripLabels(line, direction);
  const realtimeStops = stops ?? [];
  const realtimeStopNames = useMemo(
    () => realtimeStops.map((stop) => stop.stop.displayStationName ?? stop.stop.stationName),
    [realtimeStops],
  );
  /** 班次实例里的站名是原始中文名，匹配站序时必须使用未本地化的站名。 */
  const realtimeRawStopNames = useMemo(
    () => realtimeStops.map((stop) => stop.stop.stationName),
    [realtimeStops],
  );
  const realtimeStopIndexByName = useMemo(() => {
    const index = new Map<string, number>();
    realtimeStops.forEach((stop, stopIndex) => index.set(stop.stop.stationName, stopIndex));
    return index;
  }, [realtimeStops]);
  const nowMinutes = getBeijingClockMinutes(now);
  // 优先使用已发布班次实例（实际停站与停站时长），缺失时回退到线路发车时刻。
  const realtimeSchedules = useMemo(
    () =>
      buildTransitSchedules({
        departureTimes: realtimeDepartureTimes,
        trips: line.tripInstances,
        stopNames: realtimeRawStopNames,
        segmentMinutes: segmentMinutes ?? [],
        specialTrips: line.specialTripsByDirection?.[direction === 'forward' ? 'down' : 'up'],
      }),
    [
      realtimeDepartureTimes,
      line.tripInstances,
      line.specialTripsByDirection,
      direction,
      realtimeRawStopNames,
      segmentMinutes,
    ],
  );
  const realtimeSnapshot = useMemo(
    () =>
      buildTransitRealtimeSnapshot({
        schedules: realtimeSchedules,
        stopNames: realtimeStopNames,
        segmentMinutes: segmentMinutes ?? [],
        nowMinutes,
      }),
    [nowMinutes, realtimeSchedules, realtimeStopNames, segmentMinutes],
  );
  const vehiclesAtStation = useMemo(() => {
    const groups = new Map<number, TransitRealtimeVehicle[]>();
    for (const vehicle of realtimeSnapshot.vehicles) {
      if (vehicle.status !== 'at_station' || vehicle.stationIndex === undefined) {
        continue;
      }
      const group = groups.get(vehicle.stationIndex) ?? [];
      group.push(vehicle);
      groups.set(vehicle.stationIndex, group);
    }
    return groups;
  }, [realtimeSnapshot.vehicles]);
  const vehiclesInSegment = useMemo(() => {
    const groups = new Map<number, TransitRealtimeVehicle[]>();
    for (const vehicle of realtimeSnapshot.vehicles) {
      if (vehicle.status !== 'in_segment' || vehicle.segmentIndex === undefined) {
        continue;
      }
      const group = groups.get(vehicle.segmentIndex) ?? [];
      group.push(vehicle);
      groups.set(vehicle.segmentIndex, group);
    }
    return groups;
  }, [realtimeSnapshot.vehicles]);
  const selectedStationIndex = selectedStationName
    ? realtimeStopIndexByName.get(selectedStationName)
    : undefined;
  const selectedStationLabel = selectedStationName
    ? (stationStops.find((stop) => stop.stationName === selectedStationName)?.displayStationName ??
      selectedStationName)
    : undefined;
  const defaultSelectedStationName = useMemo(() => {
    if (realtimeStops.length === 0) {
      return undefined;
    }
    let nearest = realtimeStops[0]!;
    for (const stop of realtimeStops) {
      if (
        getCoordinateDistance(stop.center, referenceCoordinate) <
        getCoordinateDistance(nearest.center, referenceCoordinate)
      ) {
        nearest = stop;
      }
    }
    return nearest.stop.stationName;
  }, [referenceCoordinate, realtimeStops]);
  const defaultSelectionKey = `${line.id}:${direction}`;
  const appliedDefaultSelectionKeyRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!defaultSelectedStationName) {
      return;
    }
    if (appliedDefaultSelectionKeyRef.current === defaultSelectionKey) {
      return;
    }
    appliedDefaultSelectionKeyRef.current = defaultSelectionKey;
    setSelectedStationName(defaultSelectedStationName);
    onSelectStation(defaultSelectedStationName);
  }, [defaultSelectedStationName, defaultSelectionKey, onSelectStation]);
  const stationBoard = useMemo(
    () =>
      selectedStationIndex === undefined
        ? []
        : buildTransitStationBoard({
            schedules: realtimeSchedules,
            stationIndex: selectedStationIndex,
            nowMinutes,
          }),
    [nowMinutes, realtimeSchedules, selectedStationIndex],
  );
  const stationDayBoard = useMemo(
    () =>
      selectedStationIndex === undefined
        ? []
        : buildTransitStationBoard({
            schedules: realtimeSchedules,
            stationIndex: selectedStationIndex,
            nowMinutes,
            includePassed: true,
          }),
    [nowMinutes, realtimeSchedules, selectedStationIndex],
  );
  const vehicleIcon = getTransitLineModeIcon(line, modeProfiles);
  const detailColor = lineColor ?? line.color ?? 'var(--yct-color-primary)';
  const forwardDirectionName =
    line.displayLastStationName ??
    line.lastStationName ??
    line.displayStationNames?.at(-1) ??
    line.stationNames.at(-1) ??
    t('lineDetail.lastStation');
  const reverseDirectionName =
    line.displayFirstStationName ??
    line.firstStationName ??
    line.displayStationNames?.[0] ??
    line.stationNames[0] ??
    t('lineDetail.firstStation');

  return (
    <div
      className="map-linear-detail"
      style={
        {
          '--map-line-detail-color': detailColor,
        } as CSSProperties
      }
    >
      <div className="map-line-detail-summary">
        <SegmentedControl
          className="map-line-direction-switch"
          role="tablist"
          ariaLabel={t('lineDetail.directionAria')}
          value={direction}
          onChange={onDirectionChange}
          options={(
            [
              { value: 'forward', name: forwardDirectionName },
              { value: 'reverse', name: reverseDirectionName },
            ] as const
          ).map((option) => ({
            value: option.value,
            label: (
              <span className="material-interaction-label">
                {t('lineDetail.directionTo', { station: formatMarkerDisplayName(option.name) })}
              </span>
            ),
          }))}
        />
        {line.operationStatus === 'planned' ? (
          <p className="map-line-planned-notice" role="status">
            {t('lineDetail.plannedNotice')}
          </p>
        ) : (
          <TransitLineRealtimeSection
            accentColor={detailColor}
            dayBoard={stationDayBoard}
            now={now}
            selectedStationIndex={selectedStationIndex}
            selectedStationLabel={selectedStationLabel}
            snapshot={realtimeSnapshot}
            stationBoard={stationBoard}
            t={t}
            tripCount={realtimeSchedules.length}
            tripLabels={tripLabels}
            vehicleIcon={vehicleIcon}
          />
        )}
      </div>
      {stationStops.length > 0 ? (
        <ol className="map-line-station-list">
          {stationStops.map((stop, index) => {
            const realtimeIndex = realtimeStopIndexByName.get(stop.stationName);
            const atStationVehicles =
              realtimeIndex !== undefined ? vehiclesAtStation.get(realtimeIndex) : undefined;
            const segmentVehicles =
              realtimeIndex !== undefined ? vehiclesInSegment.get(realtimeIndex) : undefined;
            const isSelected = selectedStationName === stop.stationName;
            const segmentProgress =
              segmentVehicles && segmentVehicles.length > 0
                ? segmentVehicles.reduce((total, vehicle) => total + vehicle.progress, 0) /
                  segmentVehicles.length
                : undefined;

            return (
              <li
                className={isSelected ? 'is-selected' : ''}
                key={`${stop.stationName}-${stop.sequence}-${index}`}
              >
                <span className="map-line-station-node" aria-hidden="true" />
                {atStationVehicles?.length ? (
                  <TransitLineVehicleBadge
                    t={t}
                    vehicles={atStationVehicles}
                    vehicleIcon={vehicleIcon}
                  />
                ) : null}
                {segmentVehicles?.length && segmentProgress !== undefined ? (
                  <TransitLineVehicleBadge
                    segmentProgress={segmentProgress}
                    t={t}
                    vehicles={segmentVehicles}
                    vehicleIcon={vehicleIcon}
                  />
                ) : null}
                <span className="map-line-station-copy">
                  <span className="map-line-station-main">
                    <button
                      className="map-line-station-button"
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => {
                        setSelectedStationName(stop.stationName);
                        onSelectStation(stop.stationName);
                      }}
                    >
                      {formatMarkerDisplayName(stop.displayStationName ?? stop.stationName)}
                      {stop.oneWay ? (
                        <small>{formatTransitStopOneWayLabel(stop.oneWay, t)}</small>
                      ) : null}
                    </button>
                    {isSelected ? (
                      <button
                        className="map-line-station-poi-button"
                        type="button"
                        aria-label={t('map.lineStation.showPoi')}
                        title={t('map.lineStation.showPoi')}
                        onClick={() => onFocusStation(stop.stationName)}
                      >
                        <span className="material-symbols-outlined" aria-hidden="true">
                          location_on
                        </span>
                      </button>
                    ) : null}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        <p>{t('lineDetail.stationListEmpty')}</p>
      )}
    </div>
  );
}

function TransitLineVehicleBadge({
  segmentProgress,
  t,
  vehicles,
  vehicleIcon,
}: Readonly<{
  segmentProgress?: number;
  t: Translate;
  vehicles: TransitRealtimeVehicle[];
  vehicleIcon: string;
}>) {
  const label = vehicles
    .map((vehicle) =>
      [
        vehicle.serviceNature,
        t('map.lineRealtime.vehicleBadge', {
          count: vehicle.ordinal,
          time: vehicle.departureTime,
        }),
      ]
        .filter(Boolean)
        .join(' · '),
    )
    .join('；');

  return (
    <span
      className={
        segmentProgress === undefined
          ? 'map-line-vehicle-badge is-station'
          : 'map-line-vehicle-badge is-segment'
      }
      role="img"
      aria-label={label}
      title={label}
      style={
        segmentProgress === undefined
          ? undefined
          : {
              top: `calc(14px + (100% - 14px) * ${Math.max(0, Math.min(1, segmentProgress))})`,
            }
      }
    >
      <span className="material-symbols-outlined" aria-hidden="true">
        {vehicleIcon}
      </span>
      {vehicles.length > 1 ? <small>{vehicles.length}</small> : null}
    </span>
  );
}

/** 末班驶离后，下一班仍需等待超过该分钟数时隐藏班次列表并提示末班车已过。 */
const lastTripNoticeWaitMinutes = 60;

function TransitLineRealtimeSection({
  accentColor,
  dayBoard,
  now,
  selectedStationIndex,
  selectedStationLabel,
  snapshot,
  stationBoard,
  t,
  tripCount,
  tripLabels,
  vehicleIcon,
}: Readonly<{
  accentColor: string;
  dayBoard: TransitStationBoardEntry[];
  now: Date;
  selectedStationIndex?: number;
  selectedStationLabel?: string;
  snapshot: TransitRealtimeSnapshot;
  stationBoard: TransitStationBoardEntry[];
  t: Translate;
  tripCount: number;
  tripLabels: Record<string, string>;
  vehicleIcon: string;
}>) {
  const [detailEntry, setDetailEntry] = useState<TransitStationBoardEntry | null>(null);
  const [allTripsOpen, setAllTripsOpen] = useState(false);
  const vehicles = snapshot.vehicles;
  const nowMinutes = getBeijingClockMinutes(now);
  const serviceDayNowMinutes = nowMinutes < 3 * 60 ? nowMinutes + 24 * 60 : nowMinutes;
  const clock = formatTransitClockMinutes(nowMinutes);
  const visibleBoard = stationBoard.slice(0, 3);
  const dayBoardByOrdinal = useMemo(
    () => [...dayBoard].sort((left, right) => left.ordinal - right.ordinal),
    [dayBoard],
  );
  const lastTripEntry = dayBoard.reduce<TransitStationBoardEntry | undefined>(
    (latest, entry) => (latest === undefined || entry.ordinal > latest.ordinal ? entry : latest),
    undefined,
  );
  const lastTripPassed =
    lastTripEntry !== undefined && serviceDayNowMinutes >= lastTripEntry.departureMinutes;
  const nextArrival = stationBoard[0];
  // 末班已驶离后，若下一班（通常是次日首班）还需等待 1 小时以上，列表参考价值有限。
  const shouldShowLastTripNotice =
    lastTripPassed &&
    nextArrival !== undefined &&
    nextArrival.arrivalMinutes - nowMinutes > lastTripNoticeWaitMinutes;
  const activeAtSelectedStationCount =
    selectedStationIndex === undefined
      ? vehicles.length
      : vehicles.filter((vehicle) => {
          const departure = vehicle.stationDepartureMinutes?.[selectedStationIndex];
          return departure !== undefined && nowMinutes < departure;
        }).length;
  const activeVehicle = detailEntry
    ? vehicles.find(
        (vehicle) =>
          vehicle.ordinal === detailEntry.ordinal &&
          vehicle.departureTime === detailEntry.departureTime,
      )
    : undefined;

  return (
    <section className="map-line-realtime" aria-labelledby="map-line-realtime-title">
      <div className="map-line-realtime-head">
        <h3 id="map-line-realtime-title">
          <span className="material-symbols-outlined" aria-hidden="true">
            {vehicleIcon}
          </span>
          {t('map.lineRealtime.title')}
          {selectedStationIndex !== undefined ? (
            <span
              className="map-line-realtime-count"
              title={t('map.lineRealtime.countBadgeAria', {
                active: activeAtSelectedStationCount,
                total: stationBoard.length,
              })}
            >
              {t('map.lineRealtime.countBadge', {
                active: activeAtSelectedStationCount,
                total: stationBoard.length,
              })}
            </span>
          ) : null}
        </h3>
        <span className="map-line-realtime-meta">
          {t('map.lineRealtime.updatedAt', { time: clock })}
        </span>
      </div>
      {tripCount === 0 ? (
        <p className="map-line-realtime-empty">{t('map.lineRealtime.emptySchedule')}</p>
      ) : selectedStationLabel === undefined ? (
        <p className="map-line-realtime-empty">{t('map.lineRealtime.selectStationHint')}</p>
      ) : selectedStationIndex === undefined ? (
        <p className="map-line-realtime-empty">{t('map.lineRealtime.stationNoData')}</p>
      ) : shouldShowLastTripNotice && nextArrival !== undefined ? (
        <p className="map-line-realtime-empty">
          {t(
            nextArrival.arrivalMinutes >= 24 * 60
              ? 'map.lineRealtime.lastTripPassedNextDay'
              : 'map.lineRealtime.lastTripPassed',
            { time: formatTransitClockMinutes(nextArrival.arrivalMinutes) },
          )}
        </p>
      ) : visibleBoard.length === 0 ? (
        <p className="map-line-realtime-empty">{t('map.lineRealtime.noMoreTrips')}</p>
      ) : (
        <>
          <ol className="map-line-realtime-list is-board">
            {visibleBoard.map((entry) => (
              <li key={entry.id}>
                <button
                  className="map-line-realtime-board-item"
                  type="button"
                  onClick={() => setDetailEntry(entry)}
                >
                  <strong className={`is-${entry.status}`}>
                    {getStationBoardStatusText(entry, t)}
                  </strong>
                  <small>
                    {[entry.serviceNature, getStationBoardTimeText(entry, t)]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </button>
              </li>
            ))}
          </ol>
          <div className="map-line-realtime-actions">
            <button
              className="map-line-realtime-all-trips"
              type="button"
              onClick={() => setAllTripsOpen(true)}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                list
              </span>
              {t('map.lineRealtime.allTrips')}
            </button>
          </div>
        </>
      )}
      {allTripsOpen && typeof document !== 'undefined'
        ? createPortal(
            <Modal
              labelledBy="map-line-day-board-title"
              className="map-line-day-board-modal"
              panelStyle={{ '--map-line-detail-color': accentColor } as CSSProperties}
              onBackdropClick={() => setAllTripsOpen(false)}
            >
              <div className="section-heading">
                <h2 id="map-line-day-board-title">{t('map.lineRealtime.allTrips')}</h2>
                <IconButton
                  icon="close"
                  label={t('map.poi.close')}
                  onClick={() => setAllTripsOpen(false)}
                />
              </div>
              <p className="map-line-realtime-summary">{selectedStationLabel}</p>
              <ol className="map-line-realtime-list map-line-day-board-list">
                {dayBoardByOrdinal.map((entry) => (
                  <li key={entry.id}>
                    <button
                      className="map-line-day-board-item"
                      type="button"
                      onClick={() => {
                        setAllTripsOpen(false);
                        setDetailEntry(entry);
                      }}
                    >
                      <span className="map-line-day-board-trip">
                        {[
                          tripLabels[entry.departureTime],
                          entry.serviceNature,
                          t('map.lineRealtime.tripTitlePosition', {
                            current: entry.ordinal,
                            total: tripCount,
                          }),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      <strong className={`is-${entry.status}`}>
                        {getStationBoardStatusText(entry, t)}
                      </strong>
                      <small>{getStationBoardTimeText(entry, t)}</small>
                    </button>
                  </li>
                ))}
              </ol>
            </Modal>,
            document.body,
          )
        : null}
      {detailEntry && typeof document !== 'undefined'
        ? createPortal(
            <Modal
              labelledBy="map-line-trip-title"
              className="map-line-trip-modal"
              onBackdropClick={() => setDetailEntry(null)}
            >
              <div className="section-heading">
                <h2 id="map-line-trip-title">
                  {detailEntry
                    ? [
                        tripLabels[detailEntry.departureTime],
                        detailEntry.serviceNature,
                        t('map.lineRealtime.tripTitlePosition', {
                          current: detailEntry.ordinal,
                          total: tripCount,
                        }),
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : null}
                </h2>
                <IconButton
                  icon="close"
                  label={t('map.poi.close')}
                  onClick={() => setDetailEntry(null)}
                />
              </div>
              <dl className="line-attribute-list">
                <div>
                  <dt>{t('map.lineRealtime.detailDeparture')}</dt>
                  <dd>{detailEntry.departureTime}</dd>
                </div>
                <div>
                  <dt>{t('map.lineRealtime.detailPosition')}</dt>
                  <dd>
                    {activeVehicle
                      ? activeVehicle.status === 'at_station'
                        ? t('map.lineRealtime.atStation', {
                            station: activeVehicle.stationName ?? '',
                          })
                        : t('map.lineRealtime.inSegment', {
                            from: activeVehicle.fromStationName ?? '',
                            to: activeVehicle.toStationName ?? '',
                          })
                      : detailEntry.status === 'passed'
                        ? t('map.lineRealtime.stationPassed')
                        : t('map.lineRealtime.detailWaiting')}
                  </dd>
                </div>
                <div>
                  <dt>{t('map.lineRealtime.detailSelectedStation')}</dt>
                  <dd>{selectedStationLabel ?? ''}</dd>
                </div>
                <div>
                  <dt>{t('map.lineRealtime.detailArrival')}</dt>
                  <dd>{formatTransitClockMinutes(detailEntry.arrivalMinutes)}</dd>
                </div>
                <div>
                  <dt>{t('map.lineRealtime.detailDepartureAtStation')}</dt>
                  <dd>{formatTransitClockMinutes(detailEntry.departureMinutes)}</dd>
                </div>
                <div>
                  <dt>{t('map.lineRealtime.detailStatus')}</dt>
                  <dd>{getStationBoardStatusText(detailEntry, t)}</dd>
                </div>
                {detailEntry.routeNote ? (
                  <div>
                    <dt>{t('map.lineRealtime.detailNote')}</dt>
                    <dd>{detailEntry.routeNote}</dd>
                  </div>
                ) : null}
                {detailEntry.servedStopCount < detailEntry.totalStopCount ? (
                  <div>
                    <dt>{t('map.lineRealtime.detailStops')}</dt>
                    <dd>
                      {t('map.lineRealtime.detailStopsValue', {
                        served: detailEntry.servedStopCount,
                        total: detailEntry.totalStopCount,
                      })}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </Modal>,
            document.body,
          )
        : null}
    </section>
  );
}

function getStationBoardStatusText(entry: TransitStationBoardEntry, t: Translate): string {
  switch (entry.status) {
    case 'waiting':
      return t('map.lineRealtime.boardWaiting');
    case 'arriving':
      return t('map.lineRealtime.boardMinutes', { minutes: entry.minutesToStation ?? 1 });
    case 'arriving_now':
      return t('map.lineRealtime.boardArriving');
    case 'leaving':
      return t('map.lineRealtime.boardLeaving');
    case 'passed':
      return t('map.lineRealtime.stationPassed');
    default:
      return t('map.lineRealtime.boardWaiting');
  }
}

function getStationBoardTimeText(entry: TransitStationBoardEntry, t: Translate): string {
  return entry.status === 'leaving'
    ? t('map.lineRealtime.boardDepartureAt', {
        time: formatTransitClockMinutes(entry.departureMinutes),
      })
    : t('map.lineRealtime.boardArrivalAt', {
        time: formatTransitClockMinutes(entry.arrivalMinutes),
      });
}

function getDirectionalDepartureTimes(
  line: TransitOverviewLine,
  direction: TransitLineTravelDirection,
): string[] {
  const { down, up } = resolveDirectionalDepartureTimes(line);
  return direction === 'forward' ? down : up;
}

/** 实时公交模块与车辆位置图标沿用线路交通方式图标。 */
function getTransitLineModeIcon(
  line: TransitOverviewLine,
  modeProfiles: readonly TransitModeProfileForMap[],
): string {
  const profileIcon = modeProfiles.find((profile) => profile.mode === line.mode)?.icon;
  if (profileIcon) {
    return profileIcon;
  }
  return (
    routeTransportModeOptions.find((option) => option.mode === line.mode)?.icon ?? 'directions_bus'
  );
}

/** 服务端已按当天抽取好的班次标签，键为首站发车时刻。 */
function getDirectionalTripLabels(
  line: TransitOverviewLine,
  direction: TransitLineTravelDirection,
): Record<string, string> {
  return direction === 'forward'
    ? (line.tripLabelsByDirection?.down ?? {})
    : (line.tripLabelsByDirection?.up ?? {});
}

function RoadMapDetail({ marker, t }: Readonly<{ marker: EndpointGroupMarker; t: Translate }>) {
  const imageUrls = getMapMarkerImageUrls(marker);
  const center = getMarkerCenter(marker);

  return (
    <div className="map-linear-detail">
      {imageUrls.length > 0 ? (
        <MapPoiImageGallery
          imageUrls={imageUrls}
          imageAlt={t('map.poi.imageAlt', { name: formatMarkerDisplayName(marker.label) })}
          previousLabel={t('map.poi.imagePrevious')}
          nextLabel={t('map.poi.imageNext')}
          counterLabel={(current, total) => t('map.poi.imageCounter', { current, total })}
        />
      ) : null}
      <p>{marker.description || t('map.roadDetail.description')}</p>
      <dl>
        <div>
          <dt>{t('map.roadDetail.endpointCount')}</dt>
          <dd>
            {t('map.roadDetail.endpointCountValue', {
              count: getMapGeometryCoordinates(marker.geometry).length,
            })}
          </dd>
        </div>
        <div>
          <dt>{t('map.roadDetail.traceStatus')}</dt>
          <dd>{t('map.roadDetail.traceHighlighted')}</dd>
        </div>
        {center ? (
          <div>
            <dt>{t('map.poi.coordinate')}</dt>
            <dd>{formatPoint(center)}</dd>
          </div>
        ) : null}
        {marker.address ? (
          <div>
            <dt>{t('map.poi.address')}</dt>
            <dd>{marker.address}</dd>
          </div>
        ) : null}
        {marker.floorLabel ? (
          <div>
            <dt>{t('map.poi.floor')}</dt>
            <dd>{marker.floorLabel}</dd>
          </div>
        ) : null}
        {marker.openingHours ? (
          <div>
            <dt>{t('map.poi.openingHours')}</dt>
            <dd>{marker.openingHours}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t('map.poi.type')}</dt>
          <dd>{formatGeometryDetail(marker, t)}</dd>
        </div>
      </dl>
      {marker.href ? (
        <ButtonLink variant="secondary" href={marker.href} icon="open_in_new">
          {t('map.poi.openDetail')}
        </ButtonLink>
      ) : null}
    </div>
  );
}

function RoutePlanDraftCard({
  draft,
  t,
  blockedByLinearEndpoints,
  collapsed,
  editingEndpoint,
  enabledModes,
  endpointCandidates,
  endpointQuery,
  mapCenterCoordinates,
  secondaryPoiIndex,
  navigationAvailable,
  liveOrigin = false,
  options,
  sortMode,
  status,
  selectedOptionId,
  timeMode,
  timeValue,
  onEditRequirements,
  iconBaseUrl,
  onBeginEndpointEdit,
  onClear,
  onEndpointQueryChange,
  onSelectOption,
  onSortModeChange,
  onSelectEndpointCandidate,
  onShare,
  onSwapEndpoints,
  onToggleCollapsed,
  onUseMapCenter,
}: Readonly<{
  draft: RoutePlanDraft;
  t: Translate;
  blockedByLinearEndpoints: boolean;
  collapsed: boolean;
  editingEndpoint: RouteEndpointKind | null;
  enabledModes: EnabledRouteTransportModes;
  endpointCandidates: CenterableMarker[];
  endpointQuery: string;
  mapCenterCoordinates: [number, number];
  secondaryPoiIndex: ReadonlyMap<string, SecondaryPoiLink[]>;
  navigationAvailable: boolean;
  /** 当前草稿起点是否就是当前登录玩家的位置；用于给导航链接加 live=1。 */
  liveOrigin?: boolean;
  options: RoutePlanOption[];
  sortMode: RoutePlanSortMode;
  status: RoutePlanStatus;
  selectedOptionId?: string;
  timeMode: RoutePlanTimeMode;
  timeValue: string;
  onEditRequirements: () => void;
  iconBaseUrl: string;
  onBeginEndpointEdit: (endpoint: RouteEndpointKind) => void;
  onClear: () => void;
  onEndpointQueryChange: (value: string) => void;
  onSelectOption: (optionId: string) => void;
  onSortModeChange: (mode: RoutePlanSortMode) => void;
  onSelectEndpointCandidate: (endpoint: RouteEndpointKind, marker: CenterableMarker) => void;
  onShare: () => void;
  onSwapEndpoints: () => void;
  onToggleCollapsed: () => void;
  onUseMapCenter: () => void;
}>) {
  const selectedOption = options.find((option) => option.id === selectedOptionId) ?? options[0];
  const selectedOptionBadges = selectedOption
    ? getRouteOptionBadges(selectedOption, options, t)
    : [];
  const selectedNavigationMode = selectedOption
    ? getNavigationModeForRouteOption(selectedOption)
    : null;
  const navigationHref =
    navigationAvailable && selectedOption && selectedNavigationMode
      ? appPath(
          buildMapNavigationPath({
            destination: draft.destination,
            destinationId: isPlayerLocationMarkerId(draft.destinationId)
              ? undefined
              : draft.destinationId,
            destinationLabel: draft.destinationLabel,
            ...(liveOrigin ? { live: true } : {}),
            mode: selectedNavigationMode,
            optionId: selectedOption.id,
            origin: draft.origin,
            originId: isPlayerLocationMarkerId(draft.originId) ? undefined : draft.originId,
            originLabel: draft.originLabel,
          }),
        )
      : null;
  const hasEnabledModes = routeTransportModeOptions.some((mode) => enabledModes[mode.mode]);
  const allModesEnabled = routeTransportModeOptions.every((mode) => enabledModes[mode.mode]);
  const enabledModeLabels = routeTransportModeOptions
    .filter((mode) => enabledModes[mode.mode])
    .map((mode) => getRouteTransportModeLabel(mode.mode, t));
  const requirementModeLabel = allModesEnabled
    ? t('map.route.mode.all')
    : enabledModeLabels.join('、') || t('map.route.requirements.none');
  const requirementTimeLabel =
    timeMode === 'arrival'
      ? timeValue
        ? t('map.route.requirements.arriveBy', { time: timeValue })
        : t('map.route.requirements.arriveWithin')
      : timeValue
        ? t('map.route.requirements.departAt', { time: timeValue })
        : t('map.route.requirements.departNow');
  const isPlanning = status === 'loading' && !editingEndpoint;
  const cardClassName = [
    'map-route-plan-card',
    collapsed ? 'is-collapsed' : '',
    isPlanning ? 'is-loading' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const [expandedStepIds, setExpandedStepIds] = useState<Set<string>>(() => new Set());
  const [reminderMessage, setReminderMessage] = useState('');
  const selectedOptionCardRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setExpandedStepIds(new Set());
    setReminderMessage('');
  }, [selectedOption?.id]);

  useEffect(() => {
    if (collapsed) {
      return;
    }
    const element = selectedOptionCardRef.current;
    if (!element) {
      return;
    }
    // 展开后布局才稳定，延迟一帧再滚动到当前方案，避免按折叠态高度计算位置。
    const timer = window.setTimeout(() => {
      element.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [collapsed, selectedOption?.id]);

  const createOptionReminder = async () => {
    if (
      !selectedOption ||
      selectedOption.scheduleStatus !== 'scheduled' ||
      !selectedOption.boardTime
    ) {
      setReminderMessage(t('map.route.reminder.unavailable'));
      return;
    }
    const remindAt = buildRouteOptionReminderAt(selectedOption);
    const lineName = selectedOption.serviceLabels?.[0] ?? selectedOption.title;
    const remindTimeText = formatRouteOptionClock(remindAt);
    // 写入本地提醒前先让用户确认班次与提醒时刻，避免误触。
    const confirmed = await requestConfirmation(
      t('map.route.reminder.confirm', {
        line: lineName,
        time: selectedOption.boardTime,
        remind: remindTimeText,
      }),
      { presentation: 'in-app' },
    );
    if (!confirmed) {
      return;
    }
    const transportMode = selectedOption.modes[0] === 'taxi' ? undefined : selectedOption.modes[0];
    createTripReminder({
      title: t('map.route.reminder.title', {
        line: lineName,
        from: draft.originLabel,
        to: draft.destinationLabel,
      }),
      departure: draft.originLabel,
      arrival: draft.destinationLabel,
      lineName: selectedOption.serviceLabels?.[0],
      transportMode,
      detail: t('map.route.reminder.detail', {
        time: selectedOption.boardTime,
        remind: remindTimeText,
      }),
      remindAt: toLocalDatetimeValue(remindAt),
      source: 'route_plan',
    });
    setReminderMessage(t('map.route.reminder.created', { time: remindTimeText }));
  };

  const toggleRouteStepDetails = (stepId: string) => {
    setExpandedStepIds((current) => {
      const next = new Set(current);
      if (next.has(stepId)) {
        next.delete(stepId);
      } else {
        next.add(stepId);
      }
      return next;
    });
  };

  return (
    <section className={cardClassName} aria-label={t('map.route.aria')} aria-busy={isPlanning}>
      <div className="map-route-plan-top">
        <div className="map-route-endpoint-list">
          <div className="map-route-endpoint-row">
            <span
              className="material-symbols-outlined map-route-endpoint-icon is-origin"
              aria-hidden="true"
            >
              location_on
            </span>
            {editingEndpoint === 'origin' ? (
              <input
                autoFocus
                value={endpointQuery}
                onChange={(event) => onEndpointQueryChange(event.currentTarget.value)}
                placeholder={draft.originLabel || t('map.route.input.origin')}
                aria-label={t('map.route.input.origin')}
              />
            ) : (
              <button
                className="map-route-endpoint-value"
                type="button"
                onClick={() => onBeginEndpointEdit('origin')}
              >
                {draft.originLabel || t('map.route.input.origin')}
              </button>
            )}
            <button type="button" onClick={() => onBeginEndpointEdit('origin')}>
              {t('map.route.edit')}
            </button>
          </div>
          <div className="map-route-endpoint-row">
            <span
              className="material-symbols-outlined map-route-endpoint-icon is-destination"
              aria-hidden="true"
            >
              flag
            </span>
            {editingEndpoint === 'destination' ? (
              <input
                autoFocus
                value={endpointQuery}
                onChange={(event) => onEndpointQueryChange(event.currentTarget.value)}
                placeholder={draft.destinationLabel || t('map.route.input.destination')}
                aria-label={t('map.route.input.destination')}
              />
            ) : (
              <button
                className="map-route-endpoint-value"
                type="button"
                onClick={() => onBeginEndpointEdit('destination')}
              >
                {draft.destinationLabel || t('map.route.input.destination')}
              </button>
            )}
            <button type="button" onClick={() => onBeginEndpointEdit('destination')}>
              {t('map.route.edit')}
            </button>
          </div>
        </div>
        <div className="map-route-plan-header-actions">
          <button
            type="button"
            aria-label={collapsed ? t('map.route.expand') : t('map.route.collapse')}
            aria-expanded={!collapsed}
            onClick={onToggleCollapsed}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              {collapsed ? 'keyboard_arrow_down' : 'keyboard_arrow_up'}
            </span>
          </button>
          <button type="button" aria-label={t('map.route.close')} onClick={onClear}>
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
          <button type="button" aria-label={t('map.route.swap')} onClick={onSwapEndpoints}>
            <span className="material-symbols-outlined" aria-hidden="true">
              swap_vert
            </span>
          </button>
          <button type="button" aria-label={t('map.route.share')} onClick={onShare}>
            <span className="material-symbols-outlined" aria-hidden="true">
              share
            </span>
          </button>
        </div>
      </div>
      {collapsed && selectedOption ? (
        <div
          className="map-route-plan-peek"
          style={{ '--route-option-color': selectedOption.color } as CSSProperties}
        >
          <div className="map-route-option-summary">
            <span className="material-symbols-outlined map-route-option-icon" aria-hidden="true">
              schedule
            </span>
            <strong>{formatRoutePlanMinutes(selectedOption.estimatedMinutes, t)}</strong>
            <span className="map-route-option-distance">
              <span className="material-symbols-outlined" aria-hidden="true">
                directions_walk
              </span>
              {formatRoutePlanDistance(selectedOption.walkingDistance, t)}
            </span>
          </div>
          {selectedOption.fare ||
          selectedOptionBadges.length > 0 ||
          (selectedOption.scheduleStatus === 'scheduled' && selectedOption.arrivalTime) ? (
            <div className="map-route-option-meta">
              {selectedOption.scheduleStatus === 'scheduled' && selectedOption.arrivalTime ? (
                <span className="map-route-option-schedule">
                  <span>
                    <span className="material-symbols-outlined" aria-hidden="true">
                      flag
                    </span>
                    {t('map.route.arrivalAt', { time: selectedOption.arrivalTime })}
                  </span>
                </span>
              ) : null}
              {selectedOption.fare ? (
                <span className="map-route-option-fare">
                  <span className="material-symbols-outlined" aria-hidden="true">
                    payments
                  </span>
                  {formatRoutePlanFare(selectedOption.fare, t)}
                </span>
              ) : null}
              {selectedOptionBadges.length > 0 ? (
                <span className="map-route-option-badges" aria-label={t('map.route.featuresAria')}>
                  {selectedOptionBadges.map((badge) => (
                    <RouteOptionBadge key={badge}>{badge}</RouteOptionBadge>
                  ))}
                </span>
              ) : null}
            </div>
          ) : null}
          <p className="map-route-option-copy">
            <span
              className="material-symbols-outlined map-route-option-type-icon"
              aria-hidden="true"
            >
              {selectedOption.icon}
            </span>
            <span>
              {selectedOption.title} · {selectedOption.summary}
            </span>
          </p>
        </div>
      ) : null}
      {!collapsed ? (
        <>
          {isPlanning ? (
            <div className="map-route-plan-loading" role="status">
              <span className="material-symbols-outlined" aria-hidden="true">
                progress_activity
              </span>
              <span>{t('map.route.loadingTitle')}</span>
              <small>{t('map.route.loadingDetail')}</small>
            </div>
          ) : null}
          {editingEndpoint ? (
            <div
              className="map-route-endpoint-candidates"
              aria-label={t('map.route.endpointCandidatesAria')}
            >
              <div className="map-route-endpoint-candidate-heading">
                <span>
                  {editingEndpoint === 'origin'
                    ? t('map.route.selectOrigin')
                    : t('map.route.selectDestination')}
                </span>
                {editingEndpoint === 'origin' ? (
                  <button type="button" onClick={onUseMapCenter}>
                    {t('map.route.useMapCenter')}
                  </button>
                ) : null}
              </div>
              <div className="map-route-endpoint-candidate-list">
                {endpointCandidates.length > 0 ? (
                  endpointCandidates.map((marker) => (
                    <button
                      className="map-route-endpoint-candidate"
                      type="button"
                      key={marker.id}
                      onClick={() => onSelectEndpointCandidate(editingEndpoint, marker)}
                    >
                      <MarkerListIcon marker={marker} iconBaseUrl={iconBaseUrl} />
                      <span>{formatMarkerDisplayName(marker.label)}</span>
                      <small>
                        {formatMarkerListDistanceDetail(marker, {
                          coordinates: mapCenterCoordinates,
                          secondaryPoiIndex,
                          t,
                        })}
                      </small>
                    </button>
                  ))
                ) : (
                  <p className="map-route-plan-note">{t('map.route.noEndpointCandidates')}</p>
                )}
              </div>
            </div>
          ) : null}
          {!editingEndpoint ? (
            <>
              <div className="map-route-preference-toolbar">
                <button
                  type="button"
                  className="map-route-requirement-bar"
                  aria-label={t('map.route.requirements.edit')}
                  title={t('map.route.requirements.edit')}
                  onClick={onEditRequirements}
                >
                  <span className="material-symbols-outlined" aria-hidden="true">
                    tune
                  </span>
                  <span className="map-route-requirement-text">{requirementModeLabel}</span>
                  <span className="map-route-requirement-divider" aria-hidden="true">
                    ·
                  </span>
                  <span className="map-route-requirement-text is-time">{requirementTimeLabel}</span>
                  <span
                    className="material-symbols-outlined map-route-requirement-edit"
                    aria-hidden="true"
                  >
                    edit
                  </span>
                </button>
                <RoutePlanSortControl mode={sortMode} onChange={onSortModeChange} t={t} />
              </div>
              <div className="map-route-option-list" aria-label={t('map.route.optionsAria')}>
                {blockedByLinearEndpoints ? (
                  <p className="map-route-plan-note">{t('map.route.linearEndpointBlocked')}</p>
                ) : status === 'loading' ? (
                  <p className="map-route-plan-note">{t('map.route.planning')}</p>
                ) : options.length > 0 ? (
                  options.map((option) => {
                    const isSelected = option.id === selectedOption?.id;
                    const optionBadges = getRouteOptionBadges(option, options, t);
                    return (
                      <article
                        className={
                          isSelected ? 'map-route-option-card is-selected' : 'map-route-option-card'
                        }
                        key={option.id}
                        ref={isSelected ? selectedOptionCardRef : undefined}
                        style={{ '--route-option-color': option.color } as CSSProperties}
                        role="button"
                        tabIndex={0}
                        aria-expanded={isSelected}
                        aria-label={`${formatRoutePlanMinutes(option.estimatedMinutes, t)} · ${formatRoutePlanDistance(option.walkingDistance, t)} · ${option.title}`}
                        onClick={(event) => {
                          // 步骤详情等内部交互控件自行处理点击，不触发整卡选路
                          const interactiveAncestor =
                            event.target instanceof Element
                              ? event.target.closest('button, a, input, [role="button"]')
                              : null;
                          if (interactiveAncestor && interactiveAncestor !== event.currentTarget) {
                            return;
                          }
                          onSelectOption(option.id);
                        }}
                        onKeyDown={(event) => {
                          if (event.target !== event.currentTarget) {
                            return;
                          }
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            onSelectOption(option.id);
                          }
                        }}
                      >
                        <div className="map-route-option-summary">
                          <span
                            className="material-symbols-outlined map-route-option-icon"
                            aria-hidden="true"
                          >
                            schedule
                          </span>
                          <strong>{formatRoutePlanMinutes(option.estimatedMinutes, t)}</strong>
                          <span className="map-route-option-distance">
                            <span className="material-symbols-outlined" aria-hidden="true">
                              directions_walk
                            </span>
                            {formatRoutePlanDistance(option.walkingDistance, t)}
                          </span>
                          <span
                            className="material-symbols-outlined map-route-option-expand"
                            aria-hidden="true"
                          >
                            {isSelected ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
                          </span>
                        </div>
                        {option.fare || optionBadges.length > 0 ? (
                          <div className="map-route-option-meta">
                            {option.fare ? (
                              <span className="map-route-option-fare">
                                <span className="material-symbols-outlined" aria-hidden="true">
                                  payments
                                </span>
                                {formatRoutePlanFare(option.fare, t)}
                              </span>
                            ) : null}
                            {optionBadges.length > 0 ? (
                              <span
                                className="map-route-option-badges"
                                aria-label={t('map.route.featuresAria')}
                              >
                                {optionBadges.map((badge) => (
                                  <RouteOptionBadge key={badge}>{badge}</RouteOptionBadge>
                                ))}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                        <p className="map-route-option-copy">
                          <span
                            className="material-symbols-outlined map-route-option-type-icon"
                            aria-hidden="true"
                          >
                            {option.icon}
                          </span>
                          <span>
                            {option.title} · {option.summary}
                          </span>
                        </p>
                        {option.scheduleStatus === 'scheduled' && option.boardTime ? (
                          <div className="map-route-option-schedule">
                            <span>
                              <span className="material-symbols-outlined" aria-hidden="true">
                                schedule
                              </span>
                              {t('map.route.rideBoardAt', { time: option.boardTime })}
                            </span>
                            {option.waitMinutes ? (
                              <span>
                                {t('map.route.waitMinutes', { count: option.waitMinutes })}
                              </span>
                            ) : null}
                            {option.arrivalTime ? (
                              <span>
                                <span className="material-symbols-outlined" aria-hidden="true">
                                  flag
                                </span>
                                {t('map.route.arrivalAt', { time: option.arrivalTime })}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                        {isSelected ? (
                          <ol
                            className="map-route-step-timeline"
                            aria-label={t('map.route.stepsAria')}
                          >
                            {option.steps.map((step, stepIndex) => {
                              const stepId = `${option.id}-${stepIndex}`;
                              const stepClassName = [
                                `is-${step.kind}`,
                                step.role ? `is-${step.role}` : '',
                              ]
                                .filter(Boolean)
                                .join(' ');
                              const canExpand =
                                (step.kind === 'walk' ||
                                  step.kind === 'taxi' ||
                                  step.kind === 'transit' ||
                                  step.kind === 'transfer') &&
                                Boolean(step.details?.length);
                              const isExpanded = expandedStepIds.has(stepId);
                              return (
                                <li
                                  className={stepClassName}
                                  key={stepId}
                                  style={
                                    {
                                      '--route-step-color': step.color ?? option.color,
                                    } as CSSProperties
                                  }
                                >
                                  <span className="map-route-step-marker" aria-hidden="true">
                                    {step.icon ? (
                                      <span className="material-symbols-outlined">{step.icon}</span>
                                    ) : (
                                      getRouteStepMarkerText(step, t)
                                    )}
                                  </span>
                                  <span className="map-route-step-content">
                                    <span className="map-route-step-main">
                                      <span className="map-route-step-label">{step.label}</span>
                                      {canExpand ? (
                                        <button
                                          className="map-route-step-expand"
                                          type="button"
                                          aria-expanded={isExpanded}
                                          aria-label={
                                            isExpanded
                                              ? t('map.route.stepDetails.collapse')
                                              : t('map.route.stepDetails.expand')
                                          }
                                          onClick={() => toggleRouteStepDetails(stepId)}
                                        >
                                          <span
                                            className="material-symbols-outlined"
                                            aria-hidden="true"
                                          >
                                            {isExpanded
                                              ? 'keyboard_arrow_up'
                                              : 'keyboard_arrow_down'}
                                          </span>
                                        </button>
                                      ) : null}
                                    </span>
                                    {canExpand && isExpanded ? (
                                      <ul className="map-route-step-detail-list">
                                        {step.details?.map((detail, detailIndex) => (
                                          <li key={`${stepId}-detail-${detailIndex}`}>
                                            <span
                                              className="material-symbols-outlined"
                                              aria-hidden="true"
                                            >
                                              {detail.icon}
                                            </span>
                                            <span
                                              className={
                                                detail.kind
                                                  ? `map-route-step-detail-label is-${detail.kind}`
                                                  : 'map-route-step-detail-label'
                                              }
                                            >
                                              {detail.label}
                                            </span>
                                            {detail.meta ? <small>{detail.meta}</small> : null}
                                          </li>
                                        ))}
                                      </ul>
                                    ) : null}
                                  </span>
                                </li>
                              );
                            })}
                          </ol>
                        ) : null}
                        {isSelected ? (
                          <div className="map-route-reminder">
                            <div className="map-route-reminder-actions">
                              <button
                                type="button"
                                className="map-route-reminder-button"
                                onClick={() => void createOptionReminder()}
                              >
                                <span className="material-symbols-outlined" aria-hidden="true">
                                  notifications_active
                                </span>
                                {t('map.route.reminder.create')}
                              </button>
                              {navigationHref ? (
                                <a className="map-route-navigation-link" href={navigationHref}>
                                  <span className="material-symbols-outlined" aria-hidden="true">
                                    navigation
                                  </span>
                                  {t('map.navigation.start')}
                                </a>
                              ) : null}
                            </div>
                            {reminderMessage ? (
                              <p className="map-route-reminder-note">{reminderMessage}</p>
                            ) : null}
                          </div>
                        ) : null}
                      </article>
                    );
                  })
                ) : (
                  <p className="map-route-plan-note">
                    {hasEnabledModes ? t('map.route.noOptions') : t('map.route.noModes')}
                  </p>
                )}
              </div>
              {status === 'loading' ? (
                <p className="map-route-plan-note">{t('map.route.loadingNote')}</p>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** 出行需求弹窗：集中确认交通方式与时间要求，确认后才应用到路线规划。 */
function RouteRequirementDialog({
  enabledModes,
  timeMode,
  timeValue,
  onCancel,
  onConfirm,
  t,
}: Readonly<{
  enabledModes: EnabledRouteTransportModes;
  timeMode: RoutePlanTimeMode;
  timeValue: string;
  onCancel: () => void;
  onConfirm: (input: {
    enabledModes: EnabledRouteTransportModes;
    timeMode: RoutePlanTimeMode;
    timeValue: string;
  }) => void;
  t: Translate;
}>) {
  const [draftModes, setDraftModes] = useState<EnabledRouteTransportModes>(enabledModes);
  const [draftTimeMode, setDraftTimeMode] = useState<RoutePlanTimeMode>(timeMode);
  const [draftTimeValue, setDraftTimeValue] = useState(timeValue);
  const allModesEnabled = routeTransportModeOptions.every((mode) => draftModes[mode.mode]);
  const draftModeLabels = routeTransportModeOptions
    .filter((mode) => draftModes[mode.mode])
    .map((mode) => getRouteTransportModeLabel(mode.mode, t));
  const modeSummary = allModesEnabled
    ? t('map.route.mode.all')
    : draftModeLabels.join('、') || t('map.route.requirements.none');

  return (
    <Modal
      labelledBy="map-route-requirement-title"
      className="map-route-requirement-modal"
      onBackdropClick={onCancel}
    >
      <div className="section-heading">
        <h2 id="map-route-requirement-title">{t('map.route.requirements.title')}</h2>
        <IconButton icon="close" label={t('map.route.requirements.close')} onClick={onCancel} />
      </div>
      <section className="map-route-requirement-section">
        <h3>{t('map.route.requirements.modes')}</h3>
        <RouteModeToggleList
          options={routeTransportModeOptions.map((mode) => ({
            mode: mode.mode,
            icon: mode.icon,
            color: mode.color,
            label: getRouteTransportModeLabel(mode.mode, t),
            taxi: mode.mode === 'taxi',
          }))}
          enabledModes={draftModes}
          allModesEnabled={allModesEnabled}
          onToggle={(mode) =>
            setDraftModes((current) => ({
              ...current,
              [mode]: !current[mode as RouteTransportMode],
            }))
          }
          onSetAll={(enabled) =>
            setDraftModes(
              Object.fromEntries(
                routeTransportModeOptions.map((mode) => [mode.mode, enabled]),
              ) as EnabledRouteTransportModes,
            )
          }
          labels={{
            groupAria: t('map.route.modeAria'),
            all: t('map.route.mode.all'),
            more: (count) => t('map.route.mode.more', { count }),
            collapse: t('map.route.mode.collapse'),
          }}
        />
        <p className="map-route-requirement-hint">{modeSummary}</p>
      </section>
      <section className="map-route-requirement-section">
        <h3>{t('map.route.requirements.time')}</h3>
        <div className="map-route-time-bar">
          <SegmentedControl
            className="map-route-time-mode"
            ariaLabel={t('map.route.time.aria')}
            value={draftTimeMode}
            onChange={(mode) => {
              setDraftTimeMode(mode);
              // 切换口径时按该口径的默认值回填：出发=现在，到达=一小时后。
              setDraftTimeValue(getDefaultRoutePlanTimeValue(mode));
            }}
            options={[
              { value: 'departure', label: t('map.route.time.departMode') },
              { value: 'arrival', label: t('map.route.time.arriveMode') },
            ]}
          />
          <input
            type="time"
            value={draftTimeValue}
            aria-label={t('map.route.time.aria')}
            onChange={(event) => setDraftTimeValue(event.currentTarget.value)}
          />
          {draftTimeMode === 'departure' ? (
            <button
              type="button"
              className="map-route-time-now"
              onClick={() => setDraftTimeValue(getDefaultRoutePlanTimeValue('departure'))}
            >
              {t('map.route.time.now')}
            </button>
          ) : null}
        </div>
      </section>
      <div className="admin-content-actions">
        <Button variant="secondary" onClick={onCancel}>
          {t('map.route.requirements.cancel')}
        </Button>
        <Button
          variant="primary"
          onClick={() =>
            onConfirm({
              enabledModes: draftModes,
              timeMode: draftTimeMode,
              timeValue: draftTimeValue,
            })
          }
        >
          {t('map.route.requirements.confirm')}
        </Button>
      </div>
    </Modal>
  );
}

/** 城市公交提醒提前量：提前 15 分钟提醒，最少留 1 分钟。 */
const routeReminderLeadMinutes = 15;

/** 由上车站发车时刻倒推提醒时间；跨凌晨时自动落到下一个自然日。 */
function buildRouteOptionReminderAt(option: RoutePlanOption): Date {
  const match = option.boardTime?.trim().match(/^(\d{1,2}):(\d{2})$/);
  const target = new Date();
  if (match) {
    target.setHours(Number(match[1]), Number(match[2]), 0, 0);
  }
  if (target.getTime() <= Date.now()) {
    target.setDate(target.getDate() + 1);
  }
  const reminder = new Date(target.getTime() - routeReminderLeadMinutes * 60 * 1000);
  const minimum = new Date(Date.now() + 60 * 1000);
  return reminder.getTime() > minimum.getTime() ? reminder : minimum;
}

function formatRouteOptionClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** <input type="datetime-local"> 需要的本地时间字符串。 */
function toLocalDatetimeValue(date: Date): string {
  const offsetDate = new Date(date.getTime() - date.getTimezoneOffset() * 60 * 1000);
  return offsetDate.toISOString().slice(0, 16);
}

/** 服务日分钟还原为 HH:mm，供时间输入框使用。 */
function formatRoutePlanTimeValue(minutes: number): string {
  const minutesInDay = ((minutes % (24 * 60)) + 24 * 60) % (24 * 60);
  return `${String(Math.floor(minutesInDay / 60)).padStart(2, '0')}:${String(minutesInDay % 60).padStart(2, '0')}`;
}

/** 出发时间默认当前时刻，到达时间默认一小时后。 */
function getDefaultRoutePlanTimeValue(mode: RoutePlanTimeMode): string {
  const nowMinutes = normalizeServiceDayMinutes(getBeijingClockMinutes());
  return formatRoutePlanTimeValue(mode === 'arrival' ? nowMinutes + 60 : nowMinutes);
}

function RoutePlanSortControl({
  mode,
  onChange,
  t,
}: Readonly<{
  mode: RoutePlanSortMode;
  onChange: (mode: RoutePlanSortMode) => void;
  t: Translate;
}>) {
  const options: Array<{
    icon: string;
    labelKey: CommonMessageKey;
    value: RoutePlanSortMode;
  }> = [
    { value: 'time', icon: 'schedule', labelKey: 'map.route.sort.time' },
    { value: 'arrival', icon: 'alarm', labelKey: 'map.route.sort.arrival' },
    { value: 'walking', icon: 'directions_walk', labelKey: 'map.route.sort.walking' },
    { value: 'transfers', icon: 'swap_horiz', labelKey: 'map.route.sort.transfers' },
    { value: 'fare', icon: 'payments', labelKey: 'map.route.sort.fare' },
  ];

  return (
    <div className="map-route-sort-control" aria-label={t('map.route.sortAria')}>
      {options.map((option) => {
        const label = t(option.labelKey);
        return (
          <button
            className={mode === option.value ? 'is-active' : ''}
            type="button"
            key={option.value}
            aria-label={label}
            title={label}
            aria-pressed={mode === option.value}
            onClick={() => onChange(option.value)}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              {option.icon}
            </span>
            {mode === option.value ? <span className="map-route-sort-label">{label}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function buildMapSharePayload(
  target: MapShareTarget,
  t: Translate,
  shortShareUrl?: string,
  iconBaseUrl?: string,
): MapSharePayload {
  if (target.kind === 'marker') {
    const label = formatMarkerDisplayName(target.marker.label);
    const coordinate = getCenterableMarkerPrimaryCoordinate(target.marker);
    const url = shortShareUrl ?? buildMapMarkerShareUrl(target.marker);
    const category = target.marker.categoryId
      ? getMarkerCategoryDisplayName(target.marker.categoryId, t)
      : formatMarkerDetail(target.marker, t);
    const description = buildMapShareDescription(target.marker.description);
    const imageUrl = getMapMarkerImageUrls(target.marker)[0];
    // 分享图标题区沿用地图上的原始 POI 图标；透明道路图标没有可读图形，回退符号图标。
    const iconUrl =
      target.marker.iconFileName && !isTransparentRoadIcon(target.marker.iconFileName)
        ? toMarkerIconUrl(target.marker.iconFileName, iconBaseUrl ?? '')
        : undefined;
    const coordinateDisplayText = coordinate ? formatShareCoordinate(coordinate) : '';
    const teleportCommand = coordinate
      ? target.marker.playerLocation?.serverAccountName
        ? `/tp ${target.marker.playerLocation.serverAccountName}`
        : `/tp ${roundCoordinateForParam(coordinate[0])} ~ ${roundCoordinateForParam(coordinate[1])}`
      : undefined;

    return {
      color: 'var(--yct-color-primary)',
      coordinateText: coordinateDisplayText || undefined,
      description,
      // 分享图副标题按「分类 · 坐标」合并成一行，避免与标题区、胶囊重复展示同一信息。
      eyebrow: [category, coordinateDisplayText].filter(Boolean).join(' · '),
      icon: target.marker.symbolIcon ?? 'location_on',
      iconUrl,
      imageUrl,
      meta: [],
      steps: [],
      text: [
        t('map.poi.shareText', { name: label }),
        formatMarkerDetail(target.marker, t),
        t('map.share.footerText'),
        t('map.share.footerDisclaimer'),
      ]
        .filter(Boolean)
        .join('\n'),
      title: t('map.poi.shareTitle', { name: label }),
      teleportCommand,
      url,
    };
  }

  const routeTitle = `${target.draft.originLabel} → ${target.draft.destinationLabel}`;
  const url =
    shortShareUrl ?? buildRoutePlanShareUrl(target.draft, target.enabledModes, target.option?.id);
  const optionSummary = target.option
    ? [
        target.option.title,
        target.option.summary,
        `${formatRoutePlanMinutes(target.option.estimatedMinutes, t)} · ${formatRoutePlanDistance(
          target.option.walkingDistance,
          t,
        )}${target.option.fare ? ` · ${formatRoutePlanFare(target.option.fare, t)}` : ''}`,
      ]
    : [];
  const steps =
    target.option?.steps.map((step) => ({
      color: step.color,
      details: step.details,
      icon: step.icon,
      kind: step.kind,
      label: step.label,
      role: step.role,
    })) ?? [];
  const text = [
    t('map.route.shareText', { route: routeTitle }),
    ...optionSummary,
    target.option ? formatRouteShareStepTextList(target.option) : '',
    t('map.share.footerText'),
    t('map.share.footerDisclaimer'),
  ]
    .filter(Boolean)
    .join('\n');

  return {
    color: target.option?.color ?? 'var(--yct-color-primary)',
    coordinateText: formatShareCoordinate(target.draft.destination),
    eyebrow: t('map.route.share'),
    icon: target.option?.icon ?? 'route',
    meta: optionSummary,
    steps,
    text,
    title: routeTitle,
    url,
  };
}

async function createMapShortShareLink(target: MapShareTarget): Promise<string> {
  const body =
    target.kind === 'marker'
      ? { kind: 'marker' as const, markerId: target.marker.id }
      : {
          kind: 'route' as const,
          state: buildCompactRoutePlanShareState(
            target.draft,
            target.enabledModes,
            target.option?.id,
          ),
        };
  const response = await fetch(appPath('/api/map/share-links'), {
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  if (!response.ok) {
    throw new Error(`Map share link creation failed: ${response.status}`);
  }
  const payload = (await response.json()) as { url?: string };
  if (!payload.url) {
    throw new Error('Map share link response is missing url');
  }
  return new URL(payload.url, window.location.origin).toString();
}

function getMapShareCopyValue(
  payload: MapSharePayload,
  kind: MapShareCopyKind,
): string | undefined {
  if (kind === 'link') {
    return payload.url;
  }

  if (kind === 'text') {
    return payload.text;
  }

  if (kind === 'coordinate') {
    return payload.coordinateText;
  }

  return payload.teleportCommand;
}

function formatRouteShareStepTextList(option: RoutePlanOption): string {
  return option.steps
    .map((step) => `${getRouteShareStepTextSymbol(step)} ${step.label}`)
    .join('\n');
}

function getRouteShareStepTextSymbol(step: RoutePlanStep): string {
  if (step.role === 'origin') {
    return '●';
  }

  if (step.role === 'destination') {
    return '●';
  }

  if (step.kind === 'place') {
    return '○';
  }

  return '↓';
}

function getRouteShareStepMarkerIcon(step: MapShareStep): string | undefined {
  if (step.kind !== 'place') {
    return undefined;
  }

  if (step.role === 'origin') {
    return 'location_on';
  }

  if (step.role === 'destination') {
    return 'flag';
  }

  if (step.role === 'transfer') {
    return 'radio_button_unchecked';
  }

  if (step.role === 'alighting') {
    return 'exit_to_app';
  }

  return step.icon ?? (step.role === 'boarding' ? 'directions_bus' : undefined);
}

function formatShareRouteDetailLabel(detail: RoutePlanStepDetail, t: Translate): string {
  const turnInstruction = getTurnInstructionText(detail.icon, t);
  if (!turnInstruction) {
    return detail.label;
  }

  const departLabel = t('map.route.road.depart');
  if (detail.label === departLabel) {
    return `${turnInstruction} ${departLabel}`;
  }

  const connectionPrefix = t('map.route.road.connection', { road: '' }).trim();
  const approachPrefix = t('map.route.road.approach', { road: '' }).trim();
  if (
    (connectionPrefix && detail.label.startsWith(connectionPrefix)) ||
    (approachPrefix && detail.label.startsWith(approachPrefix))
  ) {
    return `${turnInstruction} ${detail.label}`;
  }

  return `${turnInstruction} ${t('map.route.road.enter', { road: detail.label })}`;
}

async function runMapShareAction({
  mode,
  payload,
  previewElement,
  t,
}: Readonly<{
  mode: MapShareMode;
  payload: MapSharePayload;
  previewElement: HTMLElement | null;
  t: Translate;
}>): Promise<string> {
  if (mode === 'link') {
    await copyTextOrUseSystemShare(payload.url, {
      text: payload.text,
      title: payload.title,
      url: payload.url,
    });
    return t('map.share.linkCopied');
  }

  if (mode === 'text') {
    await copyTextOrUseSystemShare(payload.text, {
      text: payload.text,
      title: payload.title,
      url: payload.url,
    });
    return t('map.share.textCopied');
  }

  if (!previewElement) {
    throw new Error('Share preview is not mounted');
  }

  const imageBlob = await createMapShareImageBlob(previewElement);
  downloadBlob(imageBlob, 'yuchengtong-share.png');
  return t('map.share.imageDownloaded');
}

async function copyTextOrUseSystemShare(value: string, shareData: ShareData): Promise<void> {
  try {
    await copyTextToClipboard(value);
    return;
  } catch {
    if (navigator.share) {
      await navigator.share(shareData);
      return;
    }
  }

  throw new Error(`Sharing is unavailable for ${value.length} characters`);
}

async function createMapShareImageBlob(previewElement: HTMLElement): Promise<Blob> {
  await document.fonts?.ready;
  // 分享图与二维码都是异步加载；等它们落定再截图，避免导出空白块。
  await waitForSharePreviewImages(previewElement);
  // 加载失败的图片直接剔除，保证导出的是干净的无图卡片；配图连同容器一起隐藏，避免留下空白色条。
  const hiddenElements: HTMLElement[] = [];
  for (const image of previewElement.querySelectorAll('img')) {
    if (image.complete && image.naturalWidth === 0) {
      const media = image.closest('.map-share-preview-media');
      const target = media instanceof HTMLElement ? media : image;
      target.style.display = 'none';
      hiddenElements.push(target);
    }
  }

  const fontEmbedCSS = await getFontEmbedCSS(previewElement, {
    preferredFontFormat: 'woff2',
  });
  try {
    const blob = await toBlob(previewElement, {
      cacheBust: true,
      fontEmbedCSS,
      pixelRatio: Math.min(window.devicePixelRatio || 2, 3),
      preferredFontFormat: 'woff2',
    });

    if (!blob) {
      throw new Error('Failed to create share image');
    }

    return blob;
  } finally {
    for (const element of hiddenElements) {
      element.style.display = '';
    }
  }
}

/** 等待预览区图片加载完成或失败，最多 2.5 秒，避免慢网下无限等待。 */
async function waitForSharePreviewImages(previewElement: HTMLElement): Promise<void> {
  const images = Array.from(previewElement.querySelectorAll('img'));
  await Promise.all(
    images.map(
      (image) =>
        new Promise<void>((resolve) => {
          if (image.complete) {
            resolve();
            return;
          }

          let timer: number | undefined;
          const finish = () => {
            if (timer !== undefined) {
              window.clearTimeout(timer);
            }
            image.removeEventListener('load', finish);
            image.removeEventListener('error', finish);
            resolve();
          };
          image.addEventListener('load', finish);
          image.addEventListener('error', finish);
          timer = window.setTimeout(finish, 2500);
        }),
    ),
  );
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noreferrer';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getCenterableMarkerPrimaryCoordinate(marker: CenterableMarker): [number, number] | null {
  return getMarkerCenter(marker) ?? null;
}

function buildMapMarkerShareUrl(marker: CenterableMarker): string {
  const url = new URL(appPath('/map'), window.location.origin);
  const compactParams = new URLSearchParams({ ms: encodeBase64UrlText(marker.id) });
  const readableParams = new URLSearchParams({ m: marker.id });
  url.search =
    compactParams.toString().length < readableParams.toString().length
      ? compactParams.toString()
      : readableParams.toString();
  return url.toString();
}

function buildRoutePlanShareUrl(
  draft: RoutePlanDraft,
  enabledModes: EnabledRouteTransportModes,
  selectedOptionId?: string,
): string {
  const url = new URL(appPath('/map'), window.location.origin);
  const compactState = buildCompactRoutePlanShareState(draft, enabledModes, selectedOptionId);
  setCompactRoutePlanShareSearchParam(url, compactState);
  return url.toString();
}

function readMapSharedFocusKey(searchParams: Pick<URLSearchParams, 'get'>): string | null {
  const compactMarkerKey = decodeBase64UrlText(searchParams.get('ms'));
  if (compactMarkerKey) {
    return compactMarkerKey;
  }

  const markerKey = normalizeMapSharedFocusValue(
    searchParams.get('m') ?? searchParams.get('marker'),
  );
  if (markerKey) {
    return markerKey;
  }

  const lineKey = normalizeMapSharedFocusValue(
    searchParams.get('l') ?? searchParams.get('line') ?? searchParams.get('lineId'),
  );
  return lineKey ? ensureTransitLineFocusKey(lineKey) : null;
}

function readMapSharedCoordinateFocus(
  searchParams: Pick<URLSearchParams, 'get' | 'toString'>,
): SharedCoordinateFocusState | null {
  const compactCoordinate = parseCoordinateParam(
    searchParams.get('c') ?? searchParams.get('coordinate'),
  );
  const xValue = searchParams.get('x');
  const zValue = searchParams.get('z');
  const x = xValue === null ? Number.NaN : Number(xValue);
  const z = zValue === null ? Number.NaN : Number(zValue);
  const coordinate =
    compactCoordinate ??
    (Number.isFinite(x) && Number.isFinite(z) ? ([x, z] as [number, number]) : null);
  if (!coordinate) {
    return null;
  }
  const label =
    normalizeMapSharedFocusValue(searchParams.get('label') ?? searchParams.get('name')) ??
    undefined;

  return {
    coordinate,
    key: searchParams.toString(),
    label,
  };
}

function readMapSharedRoutePlan(
  searchParams: Pick<URLSearchParams, 'get' | 'toString'>,
): SharedRoutePlanState | null {
  const compressedRoutePlan = readCompressedRoutePlanShareState(
    searchParams.get('rsc'),
    searchParams,
  );
  if (compressedRoutePlan) {
    return compressedRoutePlan;
  }

  const compactRoutePlan = readBase64RoutePlanShareState(searchParams.get('rs'), searchParams);
  if (compactRoutePlan) {
    return compactRoutePlan;
  }

  if ((searchParams.get('r') ?? searchParams.get('route')) !== '1') {
    return null;
  }

  const origin = parseCoordinateParam(searchParams.get('o') ?? searchParams.get('origin'));
  const destination = parseCoordinateParam(
    searchParams.get('d') ?? searchParams.get('destination'),
  );
  if (!origin || !destination) {
    return null;
  }

  const draft: RoutePlanDraft = {
    destination,
    destinationId:
      normalizeMapSharedFocusValue(searchParams.get('di') ?? searchParams.get('destinationId')) ??
      undefined,
    destinationLabel:
      normalizeMapSharedFocusValue(
        searchParams.get('dl') ?? searchParams.get('destinationLabel'),
      ) ?? formatPoint(destination),
    origin,
    originId:
      normalizeMapSharedFocusValue(searchParams.get('oi') ?? searchParams.get('originId')) ??
      undefined,
    originLabel:
      normalizeMapSharedFocusValue(searchParams.get('ol') ?? searchParams.get('originLabel')) ??
      formatPoint(origin),
  };

  return {
    draft,
    enabledModes: parseRouteTransportModes(searchParams.get('tm') ?? searchParams.get('modes')),
    key: searchParams.toString(),
    selectedOptionId:
      normalizeMapSharedFocusValue(searchParams.get('op') ?? searchParams.get('option')) ??
      undefined,
  };
}

function buildCompactRoutePlanShareState(
  draft: RoutePlanDraft,
  enabledModes: EnabledRouteTransportModes,
  selectedOptionId?: string,
): CompactRoutePlanShareState {
  const modes = routeTransportModeOptions
    .filter((mode) => enabledModes[mode.mode])
    .map((mode) => mode.mode);

  return [
    formatCompactCoordinateParam(draft.origin),
    formatCompactCoordinateParam(draft.destination),
    draft.originLabel !== formatPoint(draft.origin) ? draft.originLabel : '',
    draft.destinationLabel !== formatPoint(draft.destination) ? draft.destinationLabel : '',
    draft.originId ?? '',
    draft.destinationId ?? '',
    formatRouteTransportModeMask(modes),
    selectedOptionId ?? '',
  ];
}

function setCompactRoutePlanShareSearchParam(url: URL, state: CompactRoutePlanShareState) {
  const json = JSON.stringify(state);
  const compressed = LZString.compressToEncodedURIComponent(json);
  const base64 = encodeBase64UrlText(json);
  if (`rsc=${compressed}`.length < `rs=${base64}`.length) {
    url.searchParams.set('rsc', compressed);
  } else {
    url.searchParams.set('rs', base64);
  }
}

function readCompressedRoutePlanShareState(
  value: string | null,
  searchParams: Pick<URLSearchParams, 'toString'>,
): SharedRoutePlanState | null {
  if (!value) {
    return null;
  }

  try {
    return readRoutePlanShareStateJson(
      LZString.decompressFromEncodedURIComponent(value),
      searchParams,
    );
  } catch {
    return null;
  }
}

function readBase64RoutePlanShareState(
  value: string | null,
  searchParams: Pick<URLSearchParams, 'toString'>,
): SharedRoutePlanState | null {
  const decoded = decodeBase64UrlText(value);
  if (!decoded) {
    return null;
  }

  return readRoutePlanShareStateJson(decoded, searchParams);
}

function readRoutePlanShareStateJson(
  value: string | null,
  searchParams: Pick<URLSearchParams, 'toString'>,
): SharedRoutePlanState | null {
  if (!value) {
    return null;
  }

  try {
    const state = JSON.parse(value) as unknown;
    if (!Array.isArray(state)) {
      return null;
    }

    const [
      originValue,
      destinationValue,
      originLabelValue,
      destinationLabelValue,
      originIdValue,
      destinationIdValue,
      modesValue,
      selectedOptionIdValue,
    ] = state;
    if (typeof originValue !== 'string' || typeof destinationValue !== 'string') {
      return null;
    }

    const origin = parseCoordinateParam(originValue);
    const destination = parseCoordinateParam(destinationValue);
    if (!origin || !destination) {
      return null;
    }

    return {
      draft: {
        destination,
        destinationId:
          typeof destinationIdValue === 'string'
            ? (normalizeMapSharedFocusValue(destinationIdValue) ?? undefined)
            : undefined,
        destinationLabel:
          typeof destinationLabelValue === 'string' && destinationLabelValue.trim()
            ? destinationLabelValue
            : formatPoint(destination),
        origin,
        originId:
          typeof originIdValue === 'string'
            ? (normalizeMapSharedFocusValue(originIdValue) ?? undefined)
            : undefined,
        originLabel:
          typeof originLabelValue === 'string' && originLabelValue.trim()
            ? originLabelValue
            : formatPoint(origin),
      },
      enabledModes:
        typeof modesValue === 'string'
          ? parseRouteTransportModes(modesValue.replaceAll('.', ','))
          : { ...defaultRouteTransportModes },
      key: searchParams.toString(),
      selectedOptionId:
        typeof selectedOptionIdValue === 'string'
          ? (normalizeMapSharedFocusValue(selectedOptionIdValue) ?? undefined)
          : undefined,
    };
  } catch {
    return null;
  }
}

function encodeBase64UrlText(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decodeBase64UrlText(value: string | null): string | null {
  if (!value) {
    return null;
  }

  try {
    const normalized = value.replaceAll('-', '+').replaceAll('_', '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function formatCoordinateParam([x, z]: [number, number]): string {
  return `${roundCoordinateForParam(x)},${roundCoordinateForParam(z)}`;
}

function formatCompactCoordinateParam([x, z]: [number, number]): string {
  return `~${Math.round(x * 100).toString(36)}.${Math.round(z * 100).toString(36)}`;
}

function roundCoordinateForParam(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function parseCoordinateParam(value: string | null): [number, number] | null {
  if (value?.startsWith('~')) {
    const [xValue, zValue] = value.slice(1).split('.');
    const x = xValue ? Number.parseInt(xValue, 36) / 100 : Number.NaN;
    const z = zValue ? Number.parseInt(zValue, 36) / 100 : Number.NaN;
    return Number.isFinite(x) && Number.isFinite(z) ? [x, z] : null;
  }
  const parts = value?.split(',').map((part) => Number(part.trim()));
  if (!parts || parts.length !== 2) {
    return null;
  }
  const [x, z] = parts;
  return Number.isFinite(x) && Number.isFinite(z) ? [x, z] : null;
}

function parseRouteTransportModes(value: string | null): EnabledRouteTransportModes {
  const enabledModes = { ...defaultRouteTransportModes };
  if (!value?.trim()) {
    return enabledModes;
  }

  const selectedModes = value.startsWith('~')
    ? new Set(
        routeTransportModeOptions.flatMap((mode, index) =>
          (Number.parseInt(value.slice(1), 36) & (1 << index)) !== 0 ? [mode.mode] : [],
        ),
      )
    : new Set(value.split(',').map((mode) => mode.trim()));
  for (const mode of routeTransportModeOptions) {
    enabledModes[mode.mode] = selectedModes.has(mode.mode);
  }
  return enabledModes;
}

function formatRouteTransportModeMask(modes: RouteTransportMode[]): string {
  const selected = new Set(modes);
  const mask = routeTransportModeOptions.reduce(
    (value, mode, index) => value | (selected.has(mode.mode) ? 1 << index : 0),
    0,
  );
  return `~${mask.toString(36)}`;
}

function normalizeMapSharedFocusValue(value: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function ensureTransitLineFocusKey(value: string): string {
  return value.startsWith('transit-line-') ? value : `transit-line-${value}`;
}

function findMapMarkerBySharedFocusKey(
  markers: MapMarkerSnapshot['markers'],
  focusKey: string,
): MapMarkerSnapshot['markers'][number] | undefined {
  const exactMarker = markers.find((marker) => marker.id === focusKey);
  if (exactMarker) {
    return exactMarker;
  }

  const transitLineId = focusKey.replace(/^transit-line-/, '');
  return markers.find(
    (marker) =>
      isTransitLineMarker(marker) && marker.id.replace(/^transit-line-/, '') === transitLineId,
  );
}

async function copyTextToClipboard(value: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  throw new Error(`Clipboard API is unavailable for ${value.length} characters`);
}

function getMarkerCategoryFallbackName(categoryId: string): string {
  return markerCategoryFallbackNames[categoryId] ?? categoryId;
}

function getMarkerCategoryDisplayName(
  categoryId: string,
  t: Translate,
  fallbackName?: string,
): string {
  const messageKey = markerCategoryMessageKeys[categoryId];
  return messageKey ? t(messageKey) : (fallbackName ?? getMarkerCategoryFallbackName(categoryId));
}

function getMapMarkerListEmptyText(input: {
  loadStatus: LoadStatus;
  markerListCategoryId: string;
  nearbySearchCenter: NearbySearchCenter | null;
  t: Translate;
}): string {
  if (input.loadStatus === 'loading') {
    return input.t('map.empty.loading');
  }

  if (input.nearbySearchCenter) {
    return input.t('map.empty.nearby');
  }

  if (input.markerListCategoryId === favoriteMarkerCategoryId) {
    return input.t('map.empty.favorites');
  }

  return input.t('map.empty.noMatch');
}

function PoiActionBar({
  disablePlanRoute = false,
  isFavorite,
  marker,
  onPlanRoute,
  onSearchNearby,
  onShare,
  onToggleFavorite,
  status,
  t,
}: Readonly<{
  /** 未开通/已关闭线路保留按钮位置，但禁用导航。 */
  disablePlanRoute?: boolean;
  isFavorite: boolean;
  marker: CenterableMarker;
  onPlanRoute: () => void;
  onSearchNearby: () => void;
  onShare: () => void;
  onToggleFavorite: () => void;
  status: string;
  t: Translate;
}>) {
  return (
    <>
      <div className="map-poi-action-bar" aria-label={t('map.poi.actions')}>
        <Button
          variant="primary"
          icon="directions"
          disabled={disablePlanRoute}
          onClick={onPlanRoute}
        >
          {t('map.poi.route')}
        </Button>
        <IconButton
          icon="travel_explore"
          label={t(
            isLinearDetailMarker(marker) ? 'map.poi.nearbyAlongAria' : 'map.poi.nearbyAria',
            { name: marker.label },
          )}
          onClick={onSearchNearby}
        />
        <IconButton
          className={isFavorite ? 'is-active' : undefined}
          icon="bookmark"
          aria-pressed={isFavorite}
          label={t(isFavorite ? 'map.poi.unfavoriteAria' : 'map.poi.favoriteAria', {
            name: marker.label,
          })}
          onClick={onToggleFavorite}
        />
        <IconButton
          icon="share"
          label={t('map.poi.shareAria', { name: marker.label })}
          onClick={onShare}
        />
      </div>
      {status ? <p className="map-poi-action-status">{status}</p> : null}
    </>
  );
}

interface DirectionalTransitLineRoute {
  marker: TransitLineMarker;
  route: TransitSegmentRouteResolution;
  segmentMinutes: number[];
  stops: TransitRouteStop[];
}

function buildDirectionalTransitLineRoute(
  marker: TransitLineMarker,
  line: TransitOverviewLine,
  direction: TransitLineTravelDirection,
  pointMarkers: PointMarker[],
  roadGraph?: RoadRouteGraph,
  roadTiming?: MapSpatialProfile['roadTiming'],
  markerRoadAccessIndex?: ReadonlyMap<string, RoadAccessCandidate[]>,
): DirectionalTransitLineRoute | undefined {
  const mode = isRouteTransportMode(line.mode) ? line.mode : undefined;
  const fallbackMarkerById = new Map(
    pointMarkers.map((pointMarker) => [pointMarker.id, pointMarker]),
  );
  const stationMarkerIndex = buildTransitStationMarkerIndex(pointMarkers);
  const stops = getDirectionalLineStops(line, direction)
    .map((stop): Omit<TransitRouteStop, 'index'> | undefined => {
      const stationMarker = mode
        ? findTransitStationMarker(stop, stationMarkerIndex, pointMarkers, mode)
        : (stop.stationMarkerIds ?? []).flatMap((markerId) => {
            const pointMarker = fallbackMarkerById.get(markerId);
            return pointMarker ? [pointMarker] : [];
          })[0];
      const center = stationMarker ? getMarkerCenter(stationMarker) : undefined;
      return stationMarker && center ? { center, marker: stationMarker, stop } : undefined;
    })
    .filter((stop): stop is Omit<TransitRouteStop, 'index'> => Boolean(stop))
    .map((stop, index): TransitRouteStop => ({ ...stop, index }));
  if (stops.length < 2) {
    return undefined;
  }

  const route = buildTransitSegmentRoute(
    stops,
    mode ?? 'walk',
    line,
    direction,
    roadGraph,
    markerRoadAccessIndex,
    undefined,
    { fallbackUnresolvedSegments: true },
  );
  const hasResolvedRoute = route.resolved && route.coordinates.length >= 2;
  const realtimeRoute = hasResolvedRoute
    ? route
    : buildStraightTransitRealtimeRoute(stops, line, direction);

  return {
    marker: hasResolvedRoute
      ? {
          ...marker,
          geometry: {
            type: 'MultiPoint',
            coordinates: route.coordinates,
          },
        }
      : marker,
    route: realtimeRoute,
    segmentMinutes: resolveTransitRealtimeSegmentMinutes(
      stops,
      realtimeRoute,
      mode ?? 'walk',
      roadTiming,
    ),
    stops,
  };
}

function buildStraightTransitRealtimeRoute(
  stops: TransitRouteStop[],
  line: TransitOverviewLine,
  direction: TransitLineTravelDirection,
): TransitSegmentRouteResolution {
  const measurements = stops.slice(1).map((current, index) => {
    const previous = stops[index]!;
    return {
      distance: getCoordinateDistance(previous.center, current.center),
      junctionCount: 0,
      travelMinutes: getConfiguredTransitSegment(line, previous, current, direction)?.travelMinutes,
    };
  });
  return {
    coordinates: stops.map((stop) => stop.center),
    distance: measurements.reduce((total, measurement) => total + measurement.distance, 0),
    measurements,
    resolved: true,
    usesRoadGraph: false,
  };
}

function resolveTransitRealtimeSegmentMinutes(
  stops: TransitRouteStop[],
  route: TransitSegmentRouteResolution,
  mode: RouteTransportMode,
  roadTiming?: MapSpatialProfile['roadTiming'],
): number[] {
  const defaultBusSpeedKmh = roadTiming?.defaultBusSpeedKmh ?? 30;
  const busJunctionDelaySeconds = roadTiming?.busJunctionDelaySeconds ?? 12;
  const segmentCount = Math.max(0, stops.length - 1);
  // 旧数据 travelTime 与工作台、班次标签共用同一套解析：值挂在出发站上，即区间用时。
  const legacyMinutes = resolveLegacySegmentMinutes(
    stops.map((stop) => stop.stop.travelTime),
  ).segmentMinutes;

  return Array.from({ length: segmentCount }, (_, index) => {
    const measurement = route.measurements[index];
    if (
      measurement?.travelMinutes !== undefined &&
      Number.isFinite(measurement.travelMinutes) &&
      measurement.travelMinutes > 0
    ) {
      return Math.max(1, measurement.travelMinutes);
    }

    const legacyMinute = legacyMinutes[index];
    if (legacyMinute !== undefined) {
      return Math.max(1, legacyMinute);
    }

    if (!measurement) {
      return 1;
    }

    const minutes = shouldUseRoadGraphForTransitMode(mode)
      ? estimateVehicleRouteMinutes(
          measurement.distance,
          defaultBusSpeedKmh,
          measurement.junctionCount,
          busJunctionDelaySeconds,
        )
      : estimateRouteMinutes(measurement.distance, getTransitSpeedFactor(mode));
    return Math.max(1, Math.round(minutes));
  });
}

function getDirectionalLineStops(
  line: TransitOverviewLine,
  direction: TransitLineTravelDirection,
): TransitLineStopForMap[] {
  const sourceStops: TransitLineStopForMap[] =
    line.stationStops && line.stationStops.length > 0
      ? line.stationStops
      : line.stationNames.map((stationName, sequence) => ({
          stationName,
          operationStatus: 'operating' as const,
          displayStationName: line.displayStationNames?.[sequence],
          sequence,
        }));

  const filteredStops = sourceStops
    .filter((stop) => isTransitLineStopVisibleInDirection(stop, direction))
    .map((stop) => {
      const configuredLocationMarkerIds = new Set(
        (stop.stopLocationRefs ?? []).map((ref) => ref.markerId),
      );
      return {
        ...stop,
        stationMarkerIds: [
          ...getTransitStopLocationMarkerIdsForDirection(stop.stopLocationRefs, direction),
          ...(stop.stationMarkerIds ?? []).filter(
            (markerId) => !configuredLocationMarkerIds.has(markerId),
          ),
        ].filter((markerId, index, markerIds) => markerIds.indexOf(markerId) === index),
      };
    });

  const sortedStops = [...filteredStops].sort((left, right) => left.sequence - right.sequence);
  return direction === 'forward' ? sortedStops : sortedStops.reverse();
}

function isTransitLineStopVisibleInDirection(
  stop: TransitLineStopForMap,
  direction: TransitLineTravelDirection,
): boolean {
  return isTransitLineDirectionIncluded(stop.oneWay, direction);
}

function formatTransitStopOneWayLabel(
  oneWay: TransitLineStopForMap['oneWay'],
  t: Translate,
): string {
  // 旧 YCT 数据中 down 表示数据记载方向，up 表示反向。
  return oneWay === 'down' ? t('lineDetail.oneWay.forward') : t('lineDetail.oneWay.reverse');
}

function shouldRenderAsPointPoi(marker: CenterableMarker): boolean {
  // 道路类点位默认由道路标签层展示；显式选择「不使用图标」时仍要渲染其居中名称标签。
  return marker.categoryId !== 'road' || Boolean(marker.spatial?.hideMarkerIcon);
}

function isEndpointGroupMarker(
  marker: MapMarkerSnapshot['markers'][number],
): marker is EndpointGroupMarker {
  return (
    'sourceLabel' in marker &&
    marker.categoryId !== 'transit-line' &&
    ((marker.geometry.type === 'MultiPoint' && !isPointFamilyMarker(marker)) ||
      isRoutableLineGeometryMarker(marker))
  );
}

function isShapeMarker(marker: MapMarkerSnapshot['markers'][number]): marker is ShapeMarker {
  return (
    'sourceLabel' in marker &&
    marker.geometry.type !== 'Point' &&
    marker.geometry.type !== 'MultiPoint' &&
    !isEndpointGroupMarker(marker)
  );
}

function isRegionMarker(
  marker: CenterableMarker,
): marker is CenterableMarker & { geometry: RegionGeometry } {
  return (
    marker.geometry.type === 'Rectangle' ||
    marker.geometry.type === 'MultiRectangle' ||
    marker.geometry.type === 'Polygon' ||
    marker.geometry.type === 'MultiPolygon'
  );
}

function isTransitLineMarker(
  marker: MapMarkerSnapshot['markers'][number],
): marker is TransitLineMarker {
  return (
    'sourceLabel' in marker &&
    marker.geometry.type === 'MultiPoint' &&
    marker.categoryId === 'transit-line'
  );
}

function isRoadEndpointGroupMarker(
  marker: MapMarkerSnapshot['markers'][number],
): marker is EndpointGroupMarker {
  return (
    (marker.geometry.type === 'MultiPoint' ||
      marker.geometry.type === 'LineString' ||
      marker.geometry.type === 'MultiLineString') &&
    getRoadMarkerKind(marker) !== undefined
  );
}

function isRoutableNetworkMarker(marker: EndpointGroupMarker): boolean {
  return getRoadMarkerKind(marker) !== undefined || Boolean(marker.spatial?.networkKind);
}

function isRoutableLineGeometryMarker(marker: MapMarkerSnapshot['markers'][number]): boolean {
  return (
    (marker.geometry.type === 'LineString' || marker.geometry.type === 'MultiLineString') &&
    (getRoadMarkerKind(marker) !== undefined || Boolean(marker.spatial?.networkKind))
  );
}

function isLinearDetailMarker(marker: MapMarkerSnapshot['markers'][number]): boolean {
  return isTransitLineMarker(marker) || isRoadEndpointGroupMarker(marker);
}

function isLinearDetailMarkerId(
  markerId: string | undefined,
  markerIndex: ReadonlyMap<string, CenterableMarker>,
): boolean {
  const marker = markerId ? markerIndex.get(markerId) : undefined;
  return marker ? isLinearDetailMarker(marker) : false;
}

function isTransitStationPoi(marker: MapMarkerSnapshot['markers'][number]): boolean {
  return Boolean(
    marker.categoryId &&
    [
      'airport',
      'bus-stop',
      'coach-station',
      'ferry-port',
      'metro-station',
      'railway-station',
      'tram-station',
    ].includes(marker.categoryId),
  );
}

function isMetroStationPoi(
  marker: Pick<MapMarkerSnapshot['markers'][number], 'categoryId'>,
): boolean {
  return marker.categoryId === 'metro-station';
}

function TransitStationInfrastructureDetail({
  details,
  lines,
  t,
}: Readonly<{
  details: TransitStationDetailSnapshot[];
  lines: TransitOverviewLine[];
  t: Translate;
}>) {
  const stationDetailTabs = [...details]
    .sort((left, right) => left.lineName.localeCompare(right.lineName, 'zh-CN', { numeric: true }))
    .flatMap((detail) => {
      const line = lines.find((candidate) => candidate.name === detail.lineName);
      const hasDirectionSpecificLayout = hasDirectionSpecificStationLayout(detail);
      const directions = hasDirectionSpecificLayout
        ? (['downwards', 'upwards'] as const)
        : (['downwards'] as const);
      return directions.map((direction) => ({
        detail,
        direction,
        key: `${detail.sourceId}:${direction}`,
        label: formatStationDetailTabLabel(
          detail.lineName,
          direction,
          line,
          hasDirectionSpecificLayout,
          t,
        ),
      }));
    });
  const [activeTabKey, setActiveTabKey] = useState(stationDetailTabs[0]?.key ?? '');
  const activeTab =
    stationDetailTabs.find((tab) => tab.key === activeTabKey) ?? stationDetailTabs[0];
  if (!activeTab) {
    return null;
  }

  const activeDetail = activeTab.detail;
  const activeDirection = activeTab.direction;
  const activeLine = lines.find((line) => line.name === activeDetail.lineName);
  const hasUpwardsFacilityLayout = hasDifferentUpwardsFacilityLayout(activeDetail);
  const selectedFacilities =
    activeDirection === 'upwards' && hasUpwardsFacilityLayout
      ? (activeDetail.facilitiesUpwards ?? activeDetail.facilities)
      : activeDetail.facilities;
  const shouldFlipTemplate =
    activeDirection === 'upwards' && Boolean(activeDetail.flipTemplateForUpwards);
  return (
    <section
      className="map-metro-station-infrastructure"
      aria-label={t('map.metroInfrastructure.title')}
      style={
        {
          '--map-metro-station-line-color': activeLine?.color ?? 'var(--yct-color-primary)',
        } as CSSProperties
      }
    >
      <div className="map-metro-station-infrastructure-heading">
        <span className="material-symbols-outlined" aria-hidden="true">
          account_tree
        </span>
        <strong>{t('map.metroInfrastructure.title')}</strong>
        <span className="map-metro-station-detail-tabs">
          <span
            className="map-metro-station-line-tabs"
            role="tablist"
            aria-label={t('map.metroInfrastructure.tabsAria')}
          >
            {stationDetailTabs.map((tab) => (
              <button
                className={tab.key === activeTab.key ? 'is-active' : ''}
                type="button"
                role="tab"
                aria-selected={tab.key === activeTab.key}
                key={tab.key}
                onClick={() => setActiveTabKey(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </span>
        </span>
      </div>
      <article
        className={`map-metro-station-detail${shouldFlipTemplate ? ' is-template-flipped' : ''}`}
      >
        <div className="map-metro-station-detail-title">
          <strong>{activeDetail.lineName}</strong>
          <span>
            {activeDetail.overGround ? t('stationDetail.ground') : t('stationDetail.underground')}
          </span>
        </div>
        {activeDetail.layers.map((layer) => (
          <StationInfrastructureFloor
            activeLine={activeLine}
            detail={activeDetail}
            direction={activeDirection}
            facilities={selectedFacilities}
            isTemplateFlipped={shouldFlipTemplate}
            layer={layer}
            lines={lines}
            t={t}
            onSelectTransfer={(lineName, direction) => {
              const targetDetail = details.find((detail) => detail.lineName === lineName);
              if (!targetDetail) {
                return;
              }
              const targetDirection =
                direction && hasDirectionSpecificStationLayout(targetDetail)
                  ? direction
                  : 'downwards';
              setActiveTabKey(`${targetDetail.sourceId}:${targetDirection}`);
            }}
            canSelectTransfer={(lineName) => details.some((detail) => detail.lineName === lineName)}
            key={`${activeDetail.sourceId}-${layer.floor}-${layer.order ?? 0}`}
          />
        ))}
      </article>
    </section>
  );
}

function StationInfrastructureFloor({
  activeLine,
  detail,
  direction,
  facilities: detailFacilities,
  isTemplateFlipped,
  layer,
  lines,
  t,
  onSelectTransfer,
  canSelectTransfer,
}: Readonly<{
  activeLine: TransitOverviewLine | undefined;
  detail: TransitStationDetailSnapshot;
  direction: 'downwards' | 'upwards';
  facilities: TransitStationDetailSnapshot['facilities'];
  isTemplateFlipped: boolean;
  layer: TransitStationDetailSnapshot['layers'][number];
  lines: TransitOverviewLine[];
  t: Translate;
  onSelectTransfer: (
    lineName: string,
    direction: TransitStationTransferSnapshot['transferDirection'],
  ) => void;
  canSelectTransfer: (lineName: string) => boolean;
}>) {
  const exits = detail.exits.filter(
    (exit) => resolveStationExitFloor(detail, exit.floor, direction) === layer.floor,
  );
  const transfers = detail.transfers.filter((transfer) => transfer.floor === layer.floor);
  const isPlatform = layer.type === 'platform';
  const facilities = isPlatform
    ? detailFacilities.filter((facility) => !facility.floor || facility.floor === layer.floor)
    : detailFacilities.filter((facility) => facility.floor === layer.floor);
  const positionScale = resolveStationDetailPositionScale(activeLine, detailFacilities, transfers);

  return (
    <section className={`map-metro-station-floor${isPlatform ? ' is-platform' : ''}`}>
      <div className="map-metro-station-floor-heading">
        <strong>{layer.floor}</strong>
        <span>{formatStationLayerType(layer.type, t)}</span>
        {isPlatform ? (
          <small>
            {t('map.metroInfrastructure.platformDoors', {
              side: formatStationPlatformSide(detail.platformSide, t),
            })}
          </small>
        ) : null}
      </div>
      {isPlatform ? (
        <StationPlatformSchematic
          activeLine={activeLine}
          currentFloor={layer.floor}
          detail={detail}
          facilities={facilities}
          isTemplateFlipped={isTemplateFlipped}
          t={t}
        />
      ) : null}
      {exits.length > 0 ? (
        <StationExitSchematic exits={exits} isTemplateFlipped={isTemplateFlipped} t={t} />
      ) : null}
      {transfers.length > 0 ? (
        <div className="map-metro-station-transfer-track">
          {transfers.map((transfer, index) => {
            const canSelect = canSelectTransfer(transfer.line);
            const title = `${transfer.line}${
              transfer.transferDirection
                ? ` · ${formatStationTransferDirection(transfer.transferDirection, t)}`
                : transfer.direction
                  ? ` · ${formatStationFacilityDirection(transfer.direction, t)}`
                  : ''
            }`;
            return (
              <button
                className="map-metro-station-transfer-marker"
                type="button"
                disabled={!canSelect}
                key={`${transfer.line}-${index}`}
                style={
                  {
                    '--station-detail-position': `${resolveStationDetailPosition(
                      transfer.location,
                      positionScale,
                    )}%`,
                    '--station-detail-offset': `${(index - (transfers.length - 1) / 2) * 5}px`,
                    '--station-transfer-line-color':
                      lines.find((line) => line.name === transfer.line)?.color ??
                      'var(--yct-color-primary)',
                  } as CSSProperties
                }
                title={title}
                aria-label={
                  canSelect ? t('map.metroInfrastructure.transferAction', { title }) : title
                }
                onClick={() => onSelectTransfer(transfer.line, transfer.transferDirection)}
              >
                {formatStationTransferMarker(transfer.line)}
              </button>
            );
          })}
        </div>
      ) : null}
      {!isPlatform && exits.length === 0 && transfers.length === 0 ? (
        <span className="map-metro-station-floor-empty">
          {t('map.metroInfrastructure.floorEmpty')}
        </span>
      ) : null}
    </section>
  );
}

function StationExitSchematic({
  exits,
  isTemplateFlipped,
  t,
}: Readonly<{
  exits: TransitStationDetailSnapshot['exits'];
  isTemplateFlipped: boolean;
  t: Translate;
}>) {
  const upwardExits = exits.filter((exit) => exit.direction !== 'downwards');
  const downwardExits = exits.filter((exit) => exit.direction === 'downwards');
  const leftExits = isTemplateFlipped ? downwardExits : upwardExits;
  const rightExits = isTemplateFlipped ? upwardExits : downwardExits;
  return (
    <details className="map-metro-station-exit-track">
      <summary className="map-metro-station-exit-summary">
        <span className="is-left">{formatStationExitGroup(leftExits, '←', t)}</span>
        <span className="is-right">{formatStationExitGroup(rightExits, '→', t)}</span>
      </summary>
      <div className="map-metro-station-exit-details">
        <StationExitGroupDetails exits={leftExits} arrow="←" />
        <StationExitGroupDetails exits={rightExits} arrow="→" isRight />
      </div>
    </details>
  );
}

function StationExitGroupDetails({
  exits,
  arrow,
  isRight = false,
}: Readonly<{
  exits: TransitStationDetailSnapshot['exits'];
  arrow: '←' | '→';
  isRight?: boolean;
}>) {
  return (
    <div className={`map-metro-station-exit-group${isRight ? ' is-right' : ' is-left'}`}>
      <span className="map-metro-station-exit-direction" aria-hidden="true">
        {arrow}
      </span>
      <div className="map-metro-station-exit-list">
        {exits.map((exit, index) => {
          const description = formatStationExitDescription(exit);
          return (
            <div className="map-metro-station-exit-row" key={`${exit.code}-${index}`}>
              {isRight ? (
                <>
                  <span className="map-metro-station-exit-description">{description}</span>
                  <strong className="map-metro-station-exit-code">
                    {formatStationExitCode(exit.code)}
                  </strong>
                </>
              ) : (
                <>
                  <strong className="map-metro-station-exit-code">
                    {formatStationExitCode(exit.code)}
                  </strong>
                  <span className="map-metro-station-exit-description">{description}</span>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StationPlatformSchematic({
  activeLine,
  currentFloor,
  detail,
  facilities,
  isTemplateFlipped,
  t,
}: Readonly<{
  activeLine: TransitOverviewLine | undefined;
  currentFloor: string;
  detail: TransitStationDetailSnapshot;
  facilities: TransitStationDetailSnapshot['facilities'];
  isTemplateFlipped: boolean;
  t: Translate;
}>) {
  const carriageCount = resolveStationDetailPositionScale(activeLine, facilities);
  const { lowerFacilities, upperFacilities } = splitStationPlatformFacilities(
    facilities,
    detail,
    currentFloor,
  );
  const firstStation = activeLine?.firstStationName ?? t('map.metroInfrastructure.upwardsTerminus');
  const lastStation = activeLine?.lastStationName ?? t('map.metroInfrastructure.downwardsTerminus');
  const leftDirectionStation = isTemplateFlipped ? lastStation : firstStation;
  const rightDirectionStation = isTemplateFlipped ? firstStation : lastStation;
  return (
    <div className="map-metro-station-platform-schematic">
      <div className="map-metro-station-platform-direction">
        <span>{t('map.metroInfrastructure.towardsLeft', { station: leftDirectionStation })}</span>
        <span>{t('map.metroInfrastructure.towardsRight', { station: rightDirectionStation })}</span>
      </div>
      {upperFacilities.length > 0 ? (
        <StationFacilityTrack
          carriageCount={carriageCount}
          currentFloor={currentFloor}
          detail={detail}
          facilities={upperFacilities}
          isTemplateFlipped={isTemplateFlipped}
          t={t}
        />
      ) : null}
      <div
        className={`map-metro-station-carriages${isTemplateFlipped ? ' is-template-flipped' : ''}`}
        style={{ '--station-carriage-count': carriageCount } as CSSProperties}
      >
        {Array.from({ length: carriageCount }, (_, index) => (
          <span key={index}>{index + 1}</span>
        ))}
      </div>
      {lowerFacilities.length > 0 ? (
        <StationFacilityTrack
          carriageCount={carriageCount}
          className="is-below-carriages"
          currentFloor={currentFloor}
          detail={detail}
          facilities={lowerFacilities}
          isTemplateFlipped={isTemplateFlipped}
          t={t}
        />
      ) : null}
    </div>
  );
}

function StationFacilityTrack({
  carriageCount,
  className = '',
  currentFloor,
  detail,
  facilities,
  isTemplateFlipped,
  t,
}: Readonly<{
  carriageCount: number;
  className?: string;
  currentFloor: string;
  detail: TransitStationDetailSnapshot;
  facilities: TransitStationDetailSnapshot['facilities'];
  isTemplateFlipped: boolean;
  t: Translate;
}>) {
  return (
    <div className={`map-metro-station-facility-track ${className}`.trim()}>
      {facilities.map((facility, index) => {
        const verticalDirection = resolveStationFacilityVerticalDirection(
          facility,
          detail,
          currentFloor,
        );
        return (
          <span
            className="map-metro-station-facility-icon"
            key={`${facility.type}-${facility.location ?? 'unpositioned'}-${index}`}
            style={
              {
                '--station-detail-position': `${resolveStationDetailPosition(
                  facility.location,
                  carriageCount,
                )}%`,
              } as CSSProperties
            }
            title={`${formatStationFacilityType(facility.type, t)}${
              facility.endFloor
                ? ` · ${t('stationDetail.facilities.toFloor', { floor: facility.endFloor })}`
                : ''
            }${
              facility.direction
                ? ` · ${formatStationFacilityDirection(facility.direction, t)}`
                : ''
            }${facility.oneWay ? ` · ${formatStationFacilityOneWay(facility.oneWay, t)}` : ''}${
              facility.orientation
                ? ` · ${t('map.metroInfrastructure.facing', { orientation: facility.orientation })}`
                : ''
            }`}
          >
            <span
              className={
                shouldFlipStationFacility(facility, detail, currentFloor) !== isTemplateFlipped
                  ? 'map-metro-station-facility-symbols is-flipped'
                  : 'map-metro-station-facility-symbols'
              }
              aria-hidden="true"
            >
              {getStationFacilityIcons(facility.type, verticalDirection).map((icon) =>
                icon.assetName ? (
                  <i
                    className="map-metro-station-facility-asset"
                    key={icon.key}
                    style={
                      {
                        '--map-metro-station-facility-asset': `url("${appPath(
                          `/metro-facilities/plain/${icon.assetName}.svg`,
                        )}")`,
                      } as CSSProperties
                    }
                  />
                ) : (
                  <i className="material-symbols-outlined" key={icon.key}>
                    {icon.symbol}
                  </i>
                ),
              )}
            </span>
          </span>
        );
      })}
    </div>
  );
}

function splitStationPlatformFacilities(
  facilities: TransitStationDetailSnapshot['facilities'],
  detail: TransitStationDetailSnapshot,
  currentFloor: string,
): {
  lowerFacilities: TransitStationDetailSnapshot['facilities'];
  upperFacilities: TransitStationDetailSnapshot['facilities'];
} {
  const upperFacilities: TransitStationDetailSnapshot['facilities'] = [];
  const lowerFacilities: TransitStationDetailSnapshot['facilities'] = [];
  const sameFloorFacilities: TransitStationDetailSnapshot['facilities'] = [];

  for (const facility of facilities) {
    const verticalDirection = resolveStationFacilityVerticalDirection(
      facility,
      detail,
      currentFloor,
    );
    if (verticalDirection === 'upwards') {
      upperFacilities.push(facility);
    } else if (verticalDirection === 'downwards') {
      lowerFacilities.push(facility);
    } else {
      sameFloorFacilities.push(facility);
    }
  }

  if (upperFacilities.length > 0) {
    upperFacilities.push(...sameFloorFacilities);
  } else {
    lowerFacilities.push(...sameFloorFacilities);
  }

  return { lowerFacilities, upperFacilities };
}

function resolveStationFacilityVerticalDirection(
  facility: TransitStationDetailSnapshot['facilities'][number],
  detail: TransitStationDetailSnapshot,
  currentFloor: string,
): 'upwards' | 'downwards' | 'same_floor' {
  const currentLayerIndex = detail.layers.findIndex((layer) => layer.floor === currentFloor);
  const endLayerIndex = detail.layers.findIndex((layer) => layer.floor === facility.endFloor);
  if (currentLayerIndex >= 0 && endLayerIndex >= 0 && endLayerIndex !== currentLayerIndex) {
    return endLayerIndex < currentLayerIndex ? 'upwards' : 'downwards';
  }
  if (facility.direction === 'up' || facility.direction === 'upwards') {
    return 'upwards';
  }
  if (facility.direction === 'down' || facility.direction === 'downwards') {
    return 'downwards';
  }
  return 'same_floor';
}

function formatStationPlatformSide(
  value: TransitStationDetailSnapshot['platformSide'],
  t: Translate,
): string {
  if (value === 'left') return t('map.metroInfrastructure.platformSide.left');
  if (value === 'right') return t('map.metroInfrastructure.platformSide.right');
  if (value === 'both') return t('map.metroInfrastructure.platformSide.both');
  return t('map.metroInfrastructure.platformSide.unknown');
}

function formatStationLayerType(value: string, t: Translate): string {
  const labels: Record<string, CommonMessageKey> = {
    concourse: 'map.metroInfrastructure.layer.concourse',
    platform: 'map.metroInfrastructure.layer.platform',
    transfer: 'map.metroInfrastructure.layer.transfer',
    entrance: 'map.metroInfrastructure.layer.entrance',
    passageway: 'map.metroInfrastructure.layer.passageway',
  };
  return labels[value] ? t(labels[value]) : value;
}

function formatStationFacilityType(value: string, t: Translate): string {
  const labels: Partial<Record<StationFacilityKind, CommonMessageKey>> = {
    toilet: 'map.metroInfrastructure.facility.toilet',
    mens_restroom: 'map.metroInfrastructure.facility.mensRestroom',
    womens_restroom: 'map.metroInfrastructure.facility.womensRestroom',
    family_restroom: 'map.metroInfrastructure.facility.familyRestroom',
    accessible_restroom: 'map.metroInfrastructure.facility.accessibleRestroom',
    third_restroom: 'map.metroInfrastructure.facility.thirdRestroom',
    elevator: 'map.metroInfrastructure.facility.elevator',
    escalator_and_stairs: 'map.metroInfrastructure.facility.escalatorAndStairs',
    stairs: 'map.metroInfrastructure.facility.stairs',
    stairs_two_way: 'map.metroInfrastructure.facility.stairsTwoWay',
    escalator: 'map.metroInfrastructure.facility.escalator',
    platform_door: 'map.metroInfrastructure.facility.platformDoor',
    nursing_room: 'map.metroInfrastructure.facility.nursingRoom',
    police: 'map.metroInfrastructure.facility.police',
    waiting_room: 'map.metroInfrastructure.facility.waitingRoom',
    wheelchair_lift: 'map.metroInfrastructure.facility.wheelchairLift',
    wheelchair: 'map.metroInfrastructure.facility.wheelchair',
    subway: 'map.metroInfrastructure.facility.subway',
    passenger_service_center: 'map.metroInfrastructure.facility.passengerServiceCenter',
    ticket_machine: 'map.metroInfrastructure.facility.ticketMachine',
    meeting_point: 'map.metroInfrastructure.facility.meetingPoint',
    exit: 'map.metroInfrastructure.facility.exit',
  };
  const label = labels[resolveStationFacilityKind(value)];
  return label ? t(label) : value;
}

type StationFacilityKind =
  | 'toilet'
  | 'mens_restroom'
  | 'womens_restroom'
  | 'family_restroom'
  | 'accessible_restroom'
  | 'third_restroom'
  | 'elevator'
  | 'escalator_and_stairs'
  | 'stairs'
  | 'stairs_two_way'
  | 'escalator'
  | 'platform_door'
  | 'nursing_room'
  | 'police'
  | 'waiting_room'
  | 'wheelchair_lift'
  | 'wheelchair'
  | 'subway'
  | 'passenger_service_center'
  | 'ticket_machine'
  | 'meeting_point'
  | 'exit'
  | 'unknown';

interface StationFacilityIcon {
  key: string;
  assetName?: MetroFacilityIconAssetName;
  symbol?: string;
}

function resolveStationFacilityKind(value: string): StationFacilityKind {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/gu, '_');
  if (normalized.includes('escalator_and_stairs')) return 'escalator_and_stairs';
  if (/(?:mens|male|men)_?(?:restroom|toilet)/u.test(normalized)) return 'mens_restroom';
  if (/(?:womens|female|women)_?(?:restroom|toilet)/u.test(normalized)) {
    return 'womens_restroom';
  }
  if (/family_?(?:restroom|toilet)/u.test(normalized)) return 'family_restroom';
  // “无障碍卫生间（男+女+轮椅）”与“家庭卫生间（男+女+小孩）”是两个不同设施，
  // 必须在通用 restroom 兜底之前判定。
  if (/accessible_?(?:restroom|toilet)/u.test(normalized)) return 'accessible_restroom';
  if (/third_?(?:restroom|toilet)/u.test(normalized)) return 'third_restroom';
  if (normalized.includes('wheelchair_lift')) return 'wheelchair_lift';
  if (normalized.includes('nursing_room')) return 'nursing_room';
  if (normalized.includes('waiting_room')) return 'waiting_room';
  if (normalized.includes('passenger_service') || normalized.includes('service_center')) {
    return 'passenger_service_center';
  }
  if (normalized.includes('ticket_machine') || normalized.includes('ticketing')) {
    return 'ticket_machine';
  }
  if (normalized.includes('meeting_point') || normalized.includes('rendezvous')) {
    return 'meeting_point';
  }
  if (normalized.includes('platform_door')) return 'platform_door';
  if (
    /(?:two_way|bidirectional|both_directions?)_?(?:stairs?)|stairs_?(?:two_way|bidirectional)/u.test(
      normalized,
    )
  ) {
    return 'stairs_two_way';
  }
  if (normalized.includes('toilet') || normalized.includes('restroom')) return 'toilet';
  if (normalized.includes('elevator')) return 'elevator';
  if (normalized.includes('stairs')) return 'stairs';
  if (normalized.includes('escalator')) return 'escalator';
  if (normalized.includes('wheelchair') || normalized.includes('accessible')) return 'wheelchair';
  if (normalized.includes('police')) return 'police';
  if (normalized.includes('subway') || normalized.includes('metro')) return 'subway';
  if (normalized.includes('exit')) return 'exit';
  return 'unknown';
}

function getStationFacilityIcons(
  value: string,
  verticalDirection: 'upwards' | 'downwards' | 'same_floor',
): StationFacilityIcon[] {
  const kind = resolveStationFacilityKind(value);
  const stairsAssetName = verticalDirection === 'downwards' ? 'stairs-down' : 'stairs-up';
  if (kind === 'escalator_and_stairs') {
    return [{ key: 'escalator-and-stairs', assetName: 'escalator-and-stairs' }];
  }
  const assets: Partial<Record<StationFacilityKind, MetroFacilityIconAssetName>> = {
    toilet: 'restroom',
    mens_restroom: 'mens-restroom',
    womens_restroom: 'womens-restroom',
    family_restroom: 'family-restroom',
    accessible_restroom: 'accessible-restroom',
    // 本站点设施类型里的 third_restroom 沿用外部项目语义，落到本项目的“家庭卫生间”图标。
    third_restroom: 'family-restroom',
    elevator: 'accessible-elevator',
    stairs: stairsAssetName,
    stairs_two_way: 'stairs-two-way',
    escalator: 'escalator',
    nursing_room: 'nursing-room',
    waiting_room: 'waiting-room',
    wheelchair_lift: 'wheelchair-lift',
    wheelchair: 'wheelchair',
    subway: 'subway',
    passenger_service_center: 'passenger-service-center',
    ticket_machine: 'ticket-machine',
    meeting_point: 'meeting-point',
    exit: 'exit',
  };
  const assetName = assets[kind];
  if (assetName) return [{ key: assetName, assetName }];
  const symbols: Partial<Record<StationFacilityKind, string>> = {
    platform_door: 'door_open',
    police: 'local_police',
    wheelchair: 'accessible',
    unknown: 'location_on',
  };
  const symbol = symbols[kind] ?? 'location_on';
  return [{ key: symbol, symbol }];
}

function hasDifferentUpwardsFacilityLayout(detail: TransitStationDetailSnapshot): boolean {
  return (
    detail.facilitiesUpwards !== undefined &&
    JSON.stringify(detail.facilitiesUpwards) !== JSON.stringify(detail.facilities)
  );
}

function hasDirectionSpecificStationLayout(detail: TransitStationDetailSnapshot): boolean {
  return (
    hasDifferentUpwardsFacilityLayout(detail) ||
    Boolean(detail.swapExitLayers) ||
    Boolean(detail.flipTemplateForUpwards)
  );
}

function formatStationDetailTabLabel(
  lineName: string,
  direction: 'downwards' | 'upwards',
  line: TransitOverviewLine | undefined,
  includeDirection: boolean,
  t: Translate,
): string {
  if (!includeDirection) {
    return lineName;
  }
  const terminal =
    direction === 'upwards'
      ? (line?.firstStationName ?? t('map.metroInfrastructure.upwardsTerminus'))
      : (line?.lastStationName ?? t('map.metroInfrastructure.downwardsTerminus'));
  return t('map.metroInfrastructure.lineTowards', { lineName, terminal });
}

function resolveStationExitFloor(
  detail: TransitStationDetailSnapshot,
  floor: string | undefined,
  direction: 'downwards' | 'upwards',
): string | undefined {
  if (direction !== 'upwards' || !floor || !detail.swapExitLayers) {
    return floor;
  }
  const [firstFloor, secondFloor] = detail.swapExitLayers;
  if (floor === firstFloor) return secondFloor;
  if (floor === secondFloor) return firstFloor;
  return floor;
}

function shouldFlipStationFacility(
  facility: TransitStationDetailSnapshot['facilities'][number],
  detail: TransitStationDetailSnapshot,
  currentFloor: string,
): boolean {
  if (!facility.type.includes('stairs') && !facility.type.includes('escalator')) {
    return false;
  }

  let shouldFlip = facility.direction === 'upwards';
  const currentLayerIndex = detail.layers.findIndex((layer) => layer.floor === currentFloor);
  const endLayerIndex = detail.layers.findIndex((layer) => layer.floor === facility.endFloor);
  if (currentLayerIndex >= 0 && endLayerIndex > currentLayerIndex) {
    shouldFlip = !shouldFlip;
  }
  return shouldFlip;
}

function formatStationTransferMarker(lineName: string): string {
  return lineName.match(/\d+/)?.[0] ?? 'M';
}

function formatStationExitGroup(
  exits: TransitStationDetailSnapshot['exits'],
  arrow: '←' | '→',
  t: Translate,
): string {
  if (exits.length === 0) {
    return '';
  }
  const codes = exits.map((exit) => exit.code).join('/');
  return t(
    arrow === '←'
      ? 'map.metroInfrastructure.exitGroup.left'
      : 'map.metroInfrastructure.exitGroup.right',
    { arrow, codes },
  );
}

function formatStationExitCode(code: string): string {
  const normalized = code.trim();
  return normalized.endsWith('出口') ? normalized : `${normalized}出口`;
}

function formatStationExitDescription(exit: TransitStationDetailSnapshot['exits'][number]): string {
  return [exit.description, exit.orientation].filter(Boolean).join(' · ');
}

function resolveStationDetailPosition(
  location: number | undefined,
  maxPosition: number | undefined,
): number {
  if (location === undefined || !maxPosition || maxPosition <= 0) {
    return 50;
  }
  return Math.max(0, Math.min(100, (location / maxPosition) * 100));
}

function resolveStationDetailPositionScale(
  activeLine: TransitOverviewLine | undefined,
  ...locationGroups: Array<Array<{ location?: number }>>
): number {
  const largestLocation = Math.max(
    0,
    ...locationGroups.flatMap((group) =>
      group.map((item) => (Number.isFinite(item.location) ? Math.ceil(item.location ?? 0) : 0)),
    ),
  );
  return Math.max(6, activeLine?.maxCarCount ?? 0, largestLocation);
}

function formatStationFacilityDirection(value: string, t: Translate): string {
  const labels: Record<string, CommonMessageKey> = {
    up: 'map.metroInfrastructure.direction.up',
    down: 'map.metroInfrastructure.direction.down',
    upwards: 'map.metroInfrastructure.direction.up',
    downwards: 'map.metroInfrastructure.direction.down',
    here: 'map.metroInfrastructure.direction.here',
  };
  return labels[value] ? t(labels[value]) : value;
}

function formatStationTransferDirection(value: 'upwards' | 'downwards', t: Translate): string {
  return t(
    value === 'upwards'
      ? 'map.metroInfrastructure.transferDirection.upwards'
      : 'map.metroInfrastructure.transferDirection.downwards',
  );
}

function formatStationFacilityOneWay(value: string, t: Translate): string {
  const labels: Record<string, CommonMessageKey> = {
    up: 'map.metroInfrastructure.oneWay.up',
    down: 'map.metroInfrastructure.oneWay.down',
    none: 'map.metroInfrastructure.oneWay.both',
  };
  return labels[value] ? t(labels[value]) : value;
}

function groupSecondaryPois(
  links: SecondaryPoiLink[],
  categoryById: ReadonlyMap<string, string>,
  t: Translate,
): SecondaryPoiGroup[] {
  const groups = new Map<string, SecondaryPoiGroup>();

  for (const link of links) {
    const categoryId = link.marker.categoryId?.trim() || 'uncategorized';
    const group = {
      id: `category:${categoryId}`,
      label:
        categoryId === 'uncategorized'
          ? t('map.poi.relatedPlaceFallback')
          : (categoryById.get(categoryId) ?? getMarkerCategoryDisplayName(categoryId, t)),
    };
    const current = groups.get(group.id) ?? { ...group, items: [] };
    current.items.push(link);
    groups.set(group.id, current);
  }

  return [...groups.values()].sort((left, right) => left.label.localeCompare(right.label, 'zh-CN'));
}

function formatSecondaryPoiGroupLabel(groupId: string, fallback: string, t: Translate): string {
  if (groupId.startsWith('category:')) {
    return fallback;
  }
  const labelKeyByGroupId: Record<string, CommonMessageKey> = {
    access: 'map.poi.group.access',
    building: 'map.poi.group.building',
    facility: 'map.poi.group.facility',
    nearby: 'map.poi.group.nearby',
    scenery: 'map.poi.group.scenery',
    transport: 'map.poi.group.transport',
  };
  const labelKey = labelKeyByGroupId[groupId];
  return labelKey ? t(labelKey) : fallback;
}

function MarkerListIcon({
  marker,
  iconBaseUrl,
}: Readonly<{
  marker: SidebarMarker;
  iconBaseUrl: string;
}>) {
  if (isLdBuildBot(marker.playerLocation?.serverAccountName)) {
    return (
      <SmartQaGlyph
        className={`map-player-list-avatar ldbuild-avatar${marker.playerLocation?.presence === 'offline' ? ' is-offline' : ''}`}
        size={22}
        filled
      />
    );
  }
  if (marker.playerLocation?.avatarUrl) {
    return (
      <ProgressiveImage
        className={
          marker.playerLocation.presence === 'offline'
            ? 'map-player-list-avatar is-offline'
            : 'map-player-list-avatar'
        }
        src={marker.playerLocation.avatarUrl}
        alt=""
        draggable={false}
        showStatus={false}
      />
    );
  }

  const dynamicSymbol = resolveMarkerDynamicSymbol(marker);
  if (dynamicSymbol) {
    return <DynamicMapMarkerSymbol symbol={dynamicSymbol} />;
  }

  if (marker.iconFileName && !isTransparentRoadIcon(marker.iconFileName)) {
    return <img src={toMarkerIconUrl(marker.iconFileName, iconBaseUrl)} alt="" draggable={false} />;
  }

  return (
    <MaterialSymbol
      className="map-marker-list-symbol"
      name={marker.symbolIcon ?? 'location_on'}
      style={{ color: marker.accentColor }}
      aria-hidden="true"
    />
  );
}

function DynamicMapMarkerSymbol({
  symbol,
}: Readonly<{
  symbol: NonNullable<
    NonNullable<MapMarkerSnapshot['markers'][number]['spatial']>['dynamicSymbol']
  >;
}>) {
  return (
    <span
      className={[
        'map-dynamic-symbol',
        `is-${symbol.kind.replace('_', '-')}`,
        symbol.kind === 'highway_ref' && symbol.ref.trim().toUpperCase().startsWith('G')
          ? 'is-g-highway-ref'
          : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        {
          '--map-dynamic-symbol-background': symbol.backgroundColor,
          '--map-dynamic-symbol-color': symbol.textColor,
        } as CSSProperties
      }
      aria-hidden="true"
    >
      {symbol.kind === 'highway_ref' ? <span className="map-dynamic-symbol-highway-bar" /> : null}
      <span className="map-dynamic-symbol-text">{symbol.ref}</span>
    </span>
  );
}

function MapPoiImageGallery({
  counterLabel,
  imageAlt,
  imageUrls,
  nextLabel,
  previousLabel,
}: Readonly<{
  counterLabel: (current: number, total: number) => string;
  imageAlt: string;
  imageUrls: string[];
  nextLabel: string;
  previousLabel: string;
}>) {
  const [activeIndex, setActiveIndex] = useState(0);
  const swipeStartXRef = useRef<number | null>(null);
  const hasMultipleImages = imageUrls.length > 1;
  const imageKey = imageUrls.join('\u0000');

  useEffect(() => {
    setActiveIndex(0);
  }, [imageKey]);

  // 只在空闲时预取相邻下一张的展示宽度优化图：限 1 张，不下载整组原图。
  useEffect(() => {
    if (!hasMultipleImages) {
      return undefined;
    }
    const urls = imageKey ? imageKey.split('\u0000') : [];
    const nextImageUrl = urls[(activeIndex + 1) % urls.length];
    if (!nextImageUrl) {
      return undefined;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) {
        return;
      }
      const optimizedSrc = buildProgressiveImageOptimizerSrc(nextImageUrl, 1024);
      if (!optimizedSrc) {
        return;
      }
      const preloader = new Image();
      preloader.decoding = 'async';
      preloader.src = optimizedSrc;
    }, 900);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeIndex, hasMultipleImages, imageKey]);

  const showPrevious = () =>
    setActiveIndex((current) => (current - 1 + imageUrls.length) % imageUrls.length);
  const showNext = () => setActiveIndex((current) => (current + 1) % imageUrls.length);
  const finishSwipe = (clientX: number) => {
    const startX = swipeStartXRef.current;
    swipeStartXRef.current = null;
    if (startX === null || Math.abs(clientX - startX) < 36) {
      return;
    }
    if (clientX < startX) {
      showNext();
    } else {
      showPrevious();
    }
  };

  return (
    <div
      className={
        hasMultipleImages ? 'map-poi-detail-gallery is-multiple' : 'map-poi-detail-gallery'
      }
      onPointerDown={(event) => {
        if (hasMultipleImages) {
          swipeStartXRef.current = event.clientX;
        }
      }}
      onPointerUp={(event) => finishSwipe(event.clientX)}
      onPointerCancel={() => {
        swipeStartXRef.current = null;
      }}
    >
      <ProgressiveImage
        className="map-poi-detail-image"
        src={appPath(imageUrls[activeIndex] ?? imageUrls[0])}
        maxDisplayWidth={1024}
        alt={imageAlt}
        loading="lazy"
        draggable={false}
      />
      {hasMultipleImages ? (
        <>
          <button
            className="map-poi-detail-gallery-button is-previous"
            type="button"
            aria-label={previousLabel}
            onClick={showPrevious}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              chevron_left
            </span>
          </button>
          <button
            className="map-poi-detail-gallery-button is-next"
            type="button"
            aria-label={nextLabel}
            onClick={showNext}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              chevron_right
            </span>
          </button>
          <span className="map-poi-detail-gallery-counter">
            {counterLabel(activeIndex + 1, imageUrls.length)}
          </span>
        </>
      ) : null}
    </div>
  );
}

function getMapMarkerImageUrls(marker: MapMarkerSnapshot['markers'][number]): string[] {
  return Array.from(
    new Set([...(marker.imageUrls ?? []), ...(marker.imageUrl ? [marker.imageUrl] : [])]),
  ).filter(Boolean);
}

function filterMarkers<T extends MapMarkerSnapshot['markers'][number]>(
  markers: T[],
  query: string,
): T[] {
  return filterMapMarkers(markers, query);
}

function findPoiAddressRoadMarkers(
  address: string,
  markers: EndpointGroupMarker[],
): EndpointGroupMarker[] {
  const normalizedAddress = normalizeMarkerSearchText(address);
  if (!normalizedAddress) {
    return [];
  }

  return markers
    .filter((marker) => {
      const normalizedLabel = normalizeMarkerSearchText(marker.label);
      return normalizedLabel.length >= 2 && normalizedAddress.includes(normalizedLabel);
    })
    .sort(
      (left, right) =>
        normalizeMarkerSearchText(right.label).length -
          normalizeMarkerSearchText(left.label).length || left.label.localeCompare(right.label),
    );
}

function buildStationConnectionIndex(
  overview: TransitOverviewResponse | null,
  t: Translate,
  pointMarkers: PointMarker[],
): TransitStationConnectionIndex {
  const index: TransitStationConnectionIndex = {
    byName: new Map(),
    byMarkerId: new Map(),
  };
  if (!overview) {
    return index;
  }

  const profileByMode = new Map(
    (overview.modeProfiles ?? []).map((profile) => [profile.mode, profile]),
  );
  const stationMarkerIndex = buildTransitStationMarkerIndex(pointMarkers);

  for (const line of overview.lines ?? []) {
    const profile = profileByMode.get(line.mode);
    const connection: TransitLineConnection = {
      id: line.id,
      mode: line.mode,
      modeLabel: getTransitModeDisplayLabel(line.mode, profile?.label ?? line.mode, t),
      name: line.name,
      color: line.color ?? profile?.color,
      sortOrder: profile?.sortOrder ?? 999,
    };
    const lineMode = isRouteTransportMode(line.mode) ? line.mode : undefined;

    for (const stationName of line.stationNames ?? []) {
      for (const key of getStationNameMatchKeys(stationName)) {
        addStationConnection(index.byName, key, connection);
      }
    }

    for (const stop of line.stationStops ?? []) {
      const refs = stop.stopLocationRefs ?? [];
      if (refs.length > 0) {
        for (const ref of refs) {
          addStationConnection(index.byMarkerId, ref.markerId, connection);
        }
        continue;
      }

      if (!lineMode) {
        continue;
      }
      const marker = findTransitStationMarker(
        { stationName: stop.stationName, stationMarkerIds: stop.stationMarkerIds },
        stationMarkerIndex,
        pointMarkers,
        lineMode,
      );
      if (marker) {
        addStationConnection(index.byMarkerId, marker.id, connection);
      }
    }
  }

  for (const [key, connections] of index.byName) {
    index.byName.set(key, connections.sort(compareTransitConnections));
  }
  for (const [markerId, connections] of index.byMarkerId) {
    index.byMarkerId.set(markerId, connections.sort(compareTransitConnections));
  }
  return index;
}

function addStationConnection(
  index: Map<string, TransitLineConnection[]>,
  key: string,
  connection: TransitLineConnection,
) {
  const existing = index.get(key) ?? [];
  if (!existing.some((item) => item.id === connection.id)) {
    existing.push(connection);
    index.set(key, existing);
  }
}

function localizeTransitOverview(
  overview: TransitOverviewResponse | null,
  locale: LocaleCode,
): TransitOverviewResponse | null {
  if (!overview || locale === 'zh-CN') {
    return overview;
  }
  return {
    ...overview,
    lines: overview.lines.map((line) => {
      const stationNameMap = new Map(
        (line.stationStops ?? []).map((stop) => [
          stop.stationName,
          resolveLocalizedLabel(stop.stationName, stop.localizedStationName, locale),
        ]),
      );
      return {
        ...line,
        name: resolveLocalizedLabel(line.name, line.localizedName, locale),
        stationNames: line.stationNames,
        displayStationNames: line.stationNames.map((name) => stationNameMap.get(name) ?? name),
        stationStops: line.stationStops?.map((stop) => ({
          ...stop,
          displayStationName: resolveLocalizedLabel(
            stop.stationName,
            stop.localizedStationName,
            locale,
          ),
        })),
        firstStationName: line.firstStationName ? line.firstStationName : undefined,
        lastStationName: line.lastStationName ? line.lastStationName : undefined,
        displayFirstStationName: line.firstStationName
          ? (stationNameMap.get(line.firstStationName) ?? line.firstStationName)
          : undefined,
        displayLastStationName: line.lastStationName
          ? (stationNameMap.get(line.lastStationName) ?? line.lastStationName)
          : undefined,
      };
    }),
  };
}

function resolveLocalizedLabel(
  sourceText: string,
  localizedLabels: LocalizedLabelMap | undefined,
  locale: LocaleCode,
): string {
  const normalizedSourceText = normalizeLegacyMapSourceText(sourceText);
  return locale === 'zh-CN'
    ? normalizedSourceText
    : localizedLabels?.[locale]?.trim() || normalizedSourceText;
}

function findStationConnections(
  marker: MapMarkerSnapshot['markers'][number],
  index: TransitStationConnectionIndex,
): TransitLineConnection[] {
  const directConnections = index.byMarkerId.get(marker.id);
  if (directConnections && directConnections.length > 0) {
    return directConnections;
  }

  // 没有线路明确指定该 POI 时，回退到车站名下的全部线路，
  // 等同于这些线路默认使用车站第一个可用 POI。
  const collected: TransitLineConnection[] = [];
  const seen = new Set<string>();

  for (const key of getMarkerStationNameMatchKeys(marker)) {
    for (const connection of index.byName.get(key) ?? []) {
      if (seen.has(connection.id)) {
        continue;
      }
      seen.add(connection.id);
      collected.push(connection);
    }
  }

  return collected.sort(compareTransitConnections);
}

function buildTransitLineLookup(
  overview: TransitOverviewResponse | null,
): ReadonlyMap<string, TransitOverviewLine> {
  const lookup = new Map<string, TransitOverviewLine>();

  for (const line of overview?.lines ?? []) {
    lookup.set(line.id, line);
    lookup.set(line.name, line);
  }

  return lookup;
}

function findTransitStationMarkerForLine(
  markers: PointMarker[],
  stationName: string,
  line: TransitOverviewLine,
  connectionIndex: TransitStationConnectionIndex,
): PointMarker | undefined {
  const stopMarkerIds = dedupeValues(
    (line.stationStops ?? [])
      .filter((stop) =>
        getStationNameMatchKeys(stop.stationName).some((key) =>
          getStationNameMatchKeys(stationName).includes(key),
        ),
      )
      .flatMap((stop) => stop.stationMarkerIds ?? []),
  );
  const lineMode = isRouteTransportMode(line.mode) ? line.mode : 'walk';
  const markerById = new Map(markers.map((marker) => [marker.id, marker] as const));
  const exactBoundMarker = stopMarkerIds
    .map((markerId) => markerById.get(markerId))
    .find((marker): marker is PointMarker =>
      Boolean(marker && matchesTransitMarkerMode(marker, lineMode)),
    );
  if (exactBoundMarker) {
    return exactBoundMarker;
  }

  const stationKeys = new Set(getStationNameMatchKeys(stationName));
  const candidates = markers.filter(
    (marker) =>
      isTransitStationPoi(marker) &&
      matchesTransitMarkerMode(marker, lineMode) &&
      getMarkerStationNameMatchKeys(marker).some((key) => stationKeys.has(key)),
  );

  return (
    candidates.find((marker) =>
      findStationConnections(marker, connectionIndex).some(
        (connection) => connection.id === line.id,
      ),
    ) ?? candidates[0]
  );
}

function findTransitLineStationMarkers(
  markers: PointMarker[],
  line: TransitOverviewLine,
  connectionIndex: TransitStationConnectionIndex,
): PointMarker[] {
  const explicitMarkerIds = new Set(
    (line.stationStops ?? []).flatMap((stop) =>
      (stop.stopLocationRefs ?? []).map((ref) => ref.markerId),
    ),
  );
  const explicitMarkerIdsByStationKey = new Map<string, Set<string>>();
  for (const stop of line.stationStops ?? []) {
    const refs = stop.stopLocationRefs ?? [];
    if (refs.length === 0) {
      continue;
    }
    for (const key of getStationNameMatchKeys(stop.stationName)) {
      const markerIds = explicitMarkerIdsByStationKey.get(key) ?? new Set<string>();
      for (const ref of refs) {
        markerIds.add(ref.markerId);
      }
      explicitMarkerIdsByStationKey.set(key, markerIds);
    }
  }
  const stationKeys = new Set(line.stationNames.flatMap(getStationNameMatchKeys));
  const lineMode = isRouteTransportMode(line.mode) ? line.mode : 'walk';
  return dedupeMarkersById(
    markers.filter((marker) => {
      if (!matchesTransitMarkerMode(marker, lineMode)) {
        return false;
      }
      if (explicitMarkerIds.has(marker.id)) {
        return true;
      }
      if (!isTransitStationPoi(marker)) {
        return false;
      }
      const markerStationKeys = getMarkerStationNameMatchKeys(marker);
      if (!markerStationKeys.some((key) => stationKeys.has(key))) {
        return false;
      }
      // 该线路在这个站已经明确指定了停靠 POI 时，不再高亮同站其他 POI。
      const explicitIdsAtStation = new Set<string>();
      for (const key of markerStationKeys) {
        for (const markerId of explicitMarkerIdsByStationKey.get(key) ?? []) {
          explicitIdsAtStation.add(markerId);
        }
      }
      if (explicitIdsAtStation.size > 0) {
        return explicitIdsAtStation.has(marker.id);
      }
      return findStationConnections(marker, connectionIndex).some(
        (connection) => connection.id === line.id,
      );
    }),
  );
}

function findTransitLineByMarker(
  marker: TransitLineMarker,
  lookup: ReadonlyMap<string, TransitOverviewLine>,
): TransitOverviewLine | undefined {
  const markerLineId = marker.id.replace(/^transit-line-/, '');
  return lookup.get(markerLineId) ?? lookup.get(marker.sourceLabel) ?? lookup.get(marker.label);
}

function compareTransitConnections(
  left: TransitLineConnection,
  right: TransitLineConnection,
): number {
  return (
    left.sortOrder - right.sortOrder ||
    left.modeLabel.localeCompare(right.modeLabel, 'zh-CN') ||
    left.name.localeCompare(right.name, 'zh-CN')
  );
}

function getMarkerStationNameMatchKeys(marker: { label: string; sourceLabel?: string }): string[] {
  return dedupeValues([
    ...getStationNameMatchKeys(marker.sourceLabel ?? marker.label),
    ...getStationNameMatchKeys(marker.label),
  ]);
}

function buildVisibleTiles(
  view: MapView,
  size: ViewportSize,
  tileTemplate: string,
  regionIndex: UnminedRegionIndex | undefined,
  options?: { tileZoom?: number; versionId?: string; coverage?: MapTileCoverage },
): VisibleTile[] {
  if (size.width <= 0 || size.height <= 0) {
    return [];
  }

  const viewScale = getScale(view.zoom);
  const tileZoom = options?.tileZoom ?? getTileZoom(view.zoom);
  const tileScale = getScale(tileZoom);
  const tileDisplaySize = tileSize * (viewScale / tileScale);
  const worldMinX = view.centerX - size.width / (2 * viewScale);
  const worldMaxX = view.centerX + size.width / (2 * viewScale);
  const worldMinZ = view.centerZ - size.height / (2 * viewScale);
  const worldMaxZ = view.centerZ + size.height / (2 * viewScale);
  const minTileX = Math.floor((worldMinX * tileScale) / tileSize) - 1;
  const maxTileX = Math.floor((worldMaxX * tileScale) / tileSize) + 1;
  const minTileZ = Math.floor((worldMinZ * tileScale) / tileSize) - 1;
  const maxTileZ = Math.floor((worldMaxZ * tileScale) / tileSize) + 1;
  const tiles: VisibleTile[] = [];

  for (let tileX = minTileX; tileX <= maxTileX; tileX += 1) {
    for (let tileZ = minTileZ; tileZ <= maxTileZ; tileZ += 1) {
      if (regionIndex && !hasUnminedTile(tileX, tileZ, tileZoom, regionIndex)) {
        continue;
      }
      if (options?.coverage && !isHistoryTileInCoverage(tileX, tileZ, tileZoom, options.coverage)) {
        continue;
      }

      tiles.push({
        id: options?.versionId
          ? buildMapHistoryTileCacheKey(options.versionId, tileZoom, tileX, tileZ)
          : `${tileZoom}:${tileX}:${tileZ}`,
        url: buildTileUrl(tileTemplate, tileZoom, tileX, tileZ),
        left:
          size.width / 2 + (tileX * tileSize * viewScale) / tileScale - view.centerX * viewScale,
        top:
          size.height / 2 + (tileZ * tileSize * viewScale) / tileScale - view.centerZ * viewScale,
        displaySize: tileDisplaySize,
      });
    }
  }

  return tiles;
}

function buildUnminedRegionIndex(
  response: UnminedRegionResponse | null,
): UnminedRegionIndex | undefined {
  if (!response?.properties || response.regions.length === 0) {
    return undefined;
  }

  return {
    properties: response.properties,
    groups: new Map(response.regions.map((region) => [getRegionKey(region.x, region.z), region])),
  };
}

function hasUnminedTile(
  tileX: number,
  tileZ: number,
  unminedZoomLevel: number,
  regionIndex: UnminedRegionIndex,
): boolean {
  const { properties } = regionIndex;
  const zoomFactor = Math.pow(2, unminedZoomLevel);
  const worldMinX = properties.minRegionX * 512;
  const worldMinZ = properties.minRegionZ * 512;
  const worldWidth = (properties.maxRegionX + 1 - properties.minRegionX) * 512;
  const worldHeight = (properties.maxRegionZ + 1 - properties.minRegionZ) * 512;
  const minTileX = Math.floor((worldMinX * zoomFactor) / tileSize);
  const minTileZ = Math.floor((worldMinZ * zoomFactor) / tileSize);
  const maxTileX = Math.ceil(((worldMinX + worldWidth) * zoomFactor) / tileSize) - 1;
  const maxTileZ = Math.ceil(((worldMinZ + worldHeight) * zoomFactor) / tileSize) - 1;

  if (tileX < minTileX || tileZ < minTileZ || tileX > maxTileX || tileZ > maxTileZ) {
    return false;
  }

  const tileBlockSize = tileSize / zoomFactor;
  const tileBlockPoint = {
    x: tileX * tileBlockSize,
    z: tileZ * tileBlockSize,
  };
  const tileRegionPoint = {
    x: Math.floor(tileBlockPoint.x / 512),
    z: Math.floor(tileBlockPoint.z / 512),
  };
  const tileRegionSize = Math.ceil(tileBlockSize / 512);

  for (let x = tileRegionPoint.x; x < tileRegionPoint.x + tileRegionSize; x += 1) {
    for (let z = tileRegionPoint.z; z < tileRegionPoint.z + tileRegionSize; z += 1) {
      if (hasRegion(regionIndex, x, z)) {
        return true;
      }
    }
  }

  return false;
}

function hasRegion(regionIndex: UnminedRegionIndex, x: number, z: number): boolean {
  const group = {
    x: Math.floor(x / 32),
    z: Math.floor(z / 32),
  };
  const regionMap = regionIndex.groups.get(getRegionKey(group.x, group.z));
  if (!regionMap) {
    return false;
  }

  const relX = x - group.x * 32;
  const relZ = z - group.z * 32;
  const index = relZ * 32 + relX;
  const value = regionMap.m[Math.floor(index / 32)] ?? 0;
  const bit = index % 32;
  return (value & (1 << bit)) !== 0;
}

function getRegionKey(x: number, z: number): string {
  return `${x}:${z}`;
}

function buildTileUrl(template: string, zoom: number, tileX: number, tileZ: number): string {
  return template
    .replaceAll('{z}', String(zoom))
    .replaceAll('{xd}', String(Math.floor(tileX / 10)))
    .replaceAll('{yd}', String(Math.floor(tileZ / 10)))
    .replaceAll('{x}', String(tileX))
    .replaceAll('{y}', String(tileZ));
}

function projectPointMarkers(
  markers: PointMarker[],
  view: MapView,
  size: ViewportSize,
  iconBaseUrl: string,
  focusedMarkerId: string | null,
  browseMode: MapBrowseMode,
  representativePoiIds: ReadonlySet<string>,
  options?: {
    forceLabelMarkerIds?: ReadonlySet<string>;
    suppressLabelMarkerIds?: ReadonlySet<string>;
  },
): ProjectedMarker[] {
  if (size.width <= 0 || size.height <= 0) {
    return [];
  }

  const scale = getScale(view.zoom);
  const projected = markers
    .flatMap((marker) => {
      if (marker.transitOperationStatus === 'closed') {
        return [];
      }
      const [x, z] = marker.geometry.coordinates;
      const sourceMarkerId = getPointMarkerSourceId(marker);
      const forceLabel = Boolean(options?.forceLabelMarkerIds?.has(sourceMarkerId));
      const suppressLabel = Boolean(options?.suppressLabelMarkerIds?.has(sourceMarkerId));
      const hideIcon = Boolean(marker.spatial?.hideMarkerIcon);
      const hasCurrentLanguageLabel = marker.hasCurrentLanguageLabel !== false;
      const priority =
        getMarkerPriorityForBrowseMode(marker, browseMode) +
        (representativePoiIds.has(sourceMarkerId) ? representativePoiPriorityBoost : 0) +
        (hasCurrentLanguageLabel ? localizedPoiLabelPriorityBoost : 0) +
        (forceLabel ? 1000 : 0);
      return [
        {
          id: marker.id,
          sourceMarkerId,
          label: formatMarkerDisplayName(marker.label),
          categoryId: marker.categoryId,
          iconFileName: marker.iconFileName,
          x,
          z,
          left: size.width / 2 + (x - view.centerX) * scale,
          top: size.height / 2 + (z - view.centerZ) * scale,
          iconUrl: hideIcon
            ? undefined
            : (marker.playerLocation?.avatarUrl ??
              (marker.iconFileName && !isTransparentRoadIcon(marker.iconFileName)
                ? toMarkerIconUrl(marker.iconFileName, iconBaseUrl)
                : undefined)),
          dynamicSymbol: hideIcon ? undefined : resolveMarkerDynamicSymbol(marker),
          symbolIcon: hideIcon ? undefined : marker.symbolIcon,
          showLabel: hideIcon
            ? true
            : marker.playerLocation
              ? false
              : isNumberedEntranceMarker(marker)
                ? false
                : forceLabel
                  ? true
                  : suppressLabel
                    ? false
                    : sourceMarkerId === focusedMarkerId ||
                      (hasCurrentLanguageLabel &&
                        shouldShowMarkerLabelForBrowseMode(marker, browseMode, priority)),
          hideIcon,
          priority,
          roadKind: getRoadMarkerKind(marker),
          isLdBuild: !hideIcon && isLdBuildBot(marker.playerLocation?.serverAccountName),
          playerPresence: marker.playerLocation?.presence,
          playerRotationRadians:
            marker.playerLocation?.presence === 'online' &&
            Number.isFinite(marker.playerLocation.rotationRadians) &&
            Date.now() - Date.parse(marker.playerLocation.observedAt) <= 30_000
              ? marker.playerLocation.rotationRadians
              : undefined,
          isPlayer: marker.categoryId === 'player' && Boolean(marker.playerLocation),
          isCurrentAccount: marker.playerLocation?.isCurrentAccount,
          transitOperationStatus:
            marker.transitOperationStatus === 'planned' ? ('planned' as const) : undefined,
        },
      ];
    })
    .filter(
      (marker) =>
        marker.left >= -80 &&
        marker.left <= size.width + 80 &&
        marker.top >= -80 &&
        marker.top <= size.height + 80,
    );

  return projected;
}

function projectCoordinateMarker(
  id: ProjectedGuideMarker['kind'],
  label: string,
  coordinates: [number, number],
  view: MapView,
  size: ViewportSize,
  padding: number,
): ProjectedGuideMarker | null {
  if (size.width <= 0 || size.height <= 0) {
    return null;
  }

  const scale = getScale(view.zoom);
  const left = size.width / 2 + (coordinates[0] - view.centerX) * scale;
  const top = size.height / 2 + (coordinates[1] - view.centerZ) * scale;
  if (
    left < -padding ||
    left > size.width + padding ||
    top < -padding ||
    top > size.height + padding
  ) {
    return null;
  }

  return {
    id,
    label,
    kind: id,
    left,
    top,
  };
}

function projectRoadTraceMarkers(
  markers: EndpointGroupMarker[],
  view: MapView,
  size: ViewportSize,
  focusedMarkerId: string | null,
  options: {
    isMuted: boolean;
    semanticColorOverrides?: ReadonlyMap<string, string>;
    suppressLargeOverlap: boolean;
  },
): ProjectedRoadTrace[] {
  if (size.width <= 0 || size.height <= 0) {
    return [];
  }

  const scale = getScale(view.zoom);
  const projected: ProjectedRoadTrace[] = [];

  for (const marker of markers) {
    const traceSets = getRoadTraceCoordinateSets(marker);
    if (traceSets.length === 0) {
      continue;
    }

    const roadKind = getRoadMarkerKind(marker);
    const isSelected = marker.id === focusedMarkerId;
    const accentColor = resolvePoiLinearStrokeColor(marker, options.semanticColorOverrides);

    traceSets.forEach((traceSet, shapeIndex) => {
      if (traceSet.coordinates.length < 2) {
        return;
      }
      const renderCoordinates = getPoiLineShapeClosedCoordinates(traceSet.coordinates, {
        isLoop: traceSet.isLoop,
      });
      const orderedPoints = renderCoordinates.map(([x, z]) => ({
        left: size.width / 2 + (x - view.centerX) * scale,
        top: size.height / 2 + (z - view.centerZ) * scale,
      }));
      const traceProjection = buildTraceProjection(renderCoordinates, view, size);
      const bounds = getTraceBounds(orderedPoints);
      if (
        !traceProjection ||
        orderedPoints.length < 2 ||
        !traceBoundsIntersectsViewport(bounds, size)
      ) {
        return;
      }

      projected.push({
        id: traceSets.length > 1 ? `${marker.id}::${shapeIndex}` : marker.id,
        label: formatMarkerDisplayName(marker.label),
        path: traceProjection.path,
        viewBox: traceProjection.viewBox,
        accentColor,
        pointCount: traceSet.coordinates.length,
        pathLength: getProjectedPathLength(orderedPoints),
        bounds,
        left: traceProjection.left,
        top: traceProjection.top,
        width: traceProjection.width,
        height: traceProjection.height,
        roadKind,
        isSelected,
        isMuted: options.isMuted,
      });
    });
  }

  return options.suppressLargeOverlap ? suppressOverlappedRoadTraces(projected) : projected;
}

function projectTransitLineTraces(
  markers: TransitLineMarker[],
  view: MapView,
  size: ViewportSize,
  focusedMarkerId?: string | null,
): ProjectedRoadTrace[] {
  if (size.width <= 0 || size.height <= 0) {
    return [];
  }

  const scale = getScale(view.zoom);
  return markers.flatMap((marker) => {
    if (marker.geometry.coordinates.length < 2) {
      return [];
    }

    const points = marker.geometry.coordinates.map(([x, z]) => ({
      left: size.width / 2 + (x - view.centerX) * scale,
      top: size.height / 2 + (z - view.centerZ) * scale,
    }));
    const traceProjection = buildTraceProjection(marker.geometry.coordinates, view, size);
    const bounds = getTraceBounds(points);

    if (!traceProjection || !traceBoundsIntersectsViewport(bounds, size)) {
      return [];
    }
    const transitSegments = marker.transitLineSegments
      ?.map((segment): ProjectedTransitTraceSegment | undefined => {
        if (segment.coordinates.length < 2) {
          return undefined;
        }
        return {
          operationStatus: segment.operationStatus,
          path: buildTracePath(
            segment.coordinates,
            view,
            size,
            traceProjection.left,
            traceProjection.top,
          ),
        };
      })
      .filter((segment): segment is ProjectedTransitTraceSegment => Boolean(segment));

    return [
      {
        id: `${marker.id}-trace`,
        label: formatMarkerDisplayName(marker.label),
        path: traceProjection.path,
        viewBox: traceProjection.viewBox,
        accentColor: marker.accentColor,
        pointCount: marker.geometry.coordinates.length,
        pathLength: getProjectedPathLength(points),
        bounds,
        left: traceProjection.left,
        top: traceProjection.top,
        width: traceProjection.width,
        height: traceProjection.height,
        isSelected: marker.id === focusedMarkerId,
        transitSegments,
      },
    ];
  });
}

function projectRoutePlanTrace(
  option: RoutePlanOption,
  view: MapView,
  size: ViewportSize,
): ProjectedRoadTrace | undefined {
  if (size.width <= 0 || size.height <= 0 || option.coordinates.length < 2) {
    return undefined;
  }

  const scale = getScale(view.zoom);
  const points = option.coordinates.map(([x, z]) => ({
    left: size.width / 2 + (x - view.centerX) * scale,
    top: size.height / 2 + (z - view.centerZ) * scale,
  }));
  const traceProjection = buildTraceProjection(option.coordinates, view, size);
  const bounds = getTraceBounds(points);

  if (!traceProjection || !traceBoundsIntersectsViewport(bounds, size)) {
    return undefined;
  }
  const segments = option.traceSegments
    ?.map((segment): ProjectedRouteTraceSegment | undefined => {
      if (segment.coordinates.length < 2) {
        return undefined;
      }

      return {
        color: segment.color,
        path: buildTracePath(
          segment.coordinates,
          view,
          size,
          traceProjection.left,
          traceProjection.top,
        ),
      };
    })
    .filter((segment): segment is ProjectedRouteTraceSegment => Boolean(segment));
  const routeRoadSegments = option.roadLabels
    ?.map((segment): ProjectedRouteRoadSegment | undefined => {
      if (segment.coordinates.length < 2) {
        return undefined;
      }

      return {
        color: segment.color ?? routeWalkTraceColor,
        id: segment.id,
        label: segment.label,
        path: buildTracePath(
          segment.coordinates,
          view,
          size,
          traceProjection.left,
          traceProjection.top,
        ),
      };
    })
    .filter((segment): segment is ProjectedRouteRoadSegment => Boolean(segment));
  const labels = projectRouteRoadLabels(option.roadLabels, view, size);

  return {
    id: `route-option-${option.id}`,
    label: option.title,
    labels: labels.length > 0 ? labels : undefined,
    path: traceProjection.path,
    routeRoadSegments:
      routeRoadSegments && routeRoadSegments.length > 0 ? routeRoadSegments : undefined,
    segments: segments && segments.length > 0 ? segments : undefined,
    viewBox: traceProjection.viewBox,
    accentColor: option.color,
    pointCount: option.coordinates.length,
    pathLength: getProjectedPathLength(points),
    bounds,
    left: traceProjection.left,
    top: traceProjection.top,
    width: traceProjection.width,
    height: traceProjection.height,
    isSelected: true,
  };
}

function buildRouteOverlayVisibility(
  option: RoutePlanOption | undefined,
  draft: RoutePlanDraft | null,
  active: boolean,
):
  | {
      forceLabelMarkerIds: ReadonlySet<string>;
      markerIds: ReadonlySet<string>;
      suppressLabelMarkerIds: ReadonlySet<string>;
    }
  | undefined {
  if (!active || !option) {
    return undefined;
  }

  return {
    forceLabelMarkerIds: new Set(
      dedupeValues(
        [draft?.originId, draft?.destinationId, ...(option.labelMarkerIds ?? [])].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    ),
    markerIds: new Set(option.markerIds),
    suppressLabelMarkerIds: new Set(option.suppressLabelMarkerIds ?? []),
  };
}

function projectRouteEndpointMarkers(
  option: RoutePlanOption,
  draft: RoutePlanDraft,
  pointMarkers: PointMarker[],
  view: MapView,
  size: ViewportSize,
): ProjectedMarker[] {
  if (size.width <= 0 || size.height <= 0) {
    return [];
  }

  const pointMarkerIds = new Set(pointMarkers.map((marker) => marker.id));
  const forcedRouteMarkers = pointMarkers.filter((marker) =>
    option.labelMarkerIds?.includes(marker.id),
  );
  const scale = getScale(view.zoom);
  return [
    {
      coordinate: draft.originRaw ?? draft.origin,
      id: draft.originId,
      kind: 'origin' as const,
      label: draft.originLabel,
    },
    {
      coordinate: draft.destinationRaw ?? draft.destination,
      id: draft.destinationId,
      kind: 'destination' as const,
      label: draft.destinationLabel,
    },
  ].flatMap((endpoint): ProjectedMarker[] => {
    if (endpoint.id && pointMarkerIds.has(endpoint.id)) {
      return [];
    }
    if (
      forcedRouteMarkers.some(
        (marker) => getCoordinateDistance(marker.geometry.coordinates, endpoint.coordinate) <= 1,
      )
    ) {
      return [];
    }

    const [x, z] = endpoint.coordinate;
    const left = size.width / 2 + (x - view.centerX) * scale;
    const top = size.height / 2 + (z - view.centerZ) * scale;
    if (left < -80 || left > size.width + 80 || top < -80 || top > size.height + 80) {
      return [];
    }

    return [
      {
        id: `route-result-${endpoint.kind}`,
        sourceMarkerId: `route-result-${endpoint.kind}`,
        label: endpoint.label,
        x,
        z,
        left,
        top,
        symbolIcon: endpoint.kind === 'destination' ? 'flag' : 'location_on',
        showLabel: true,
        hideIcon: false,
        priority: Number.MAX_SAFE_INTEGER,
      },
    ];
  });
}

function projectRouteRoadLabels(
  labels: RoutePlanRoadLabel[] | undefined,
  view: MapView,
  size: ViewportSize,
): ProjectedRouteRoadLabel[] {
  if (!labels?.length || size.width <= 0 || size.height <= 0) {
    return [];
  }

  const scale = getScale(view.zoom);
  return labels.flatMap((label) => {
    const visibleSegments = getVisibleProjectedRouteLabelSegments(
      label.coordinates.map(([x, z]) => ({
        left: size.width / 2 + (x - view.centerX) * scale,
        top: size.height / 2 + (z - view.centerZ) * scale,
      })),
      size,
    );
    const visibleLength = visibleSegments.reduce((total, segment) => total + segment.length, 0);
    if (visibleLength <= 0) {
      return [];
    }
    const position = getProjectedRouteLabelPointAtDistance(visibleSegments, visibleLength / 2);
    if (!position) {
      return [];
    }
    const worldAnchor = screenToWorld(position.left, position.top, view, size);

    return [
      {
        color: label.color,
        id: label.id,
        isVerticalLabel: shouldUseVerticalMapRoadLabel(label.coordinates, [
          worldAnchor.x,
          worldAnchor.z,
        ]),
        label: label.label,
        left: position.left,
        top: position.top,
      },
    ];
  });
}

function applyRouteRoadLabelCollisionVisibility(
  trace: ProjectedRoadTrace | undefined,
  markers: ProjectedMarker[],
): ProjectedRoadTrace | undefined {
  if (!trace?.labels?.length) {
    return trace;
  }

  const acceptedBoxes = markers.map((marker) =>
    getMarkerCollisionBox(createMarkerCollisionItem(marker)),
  );
  const labels = trace.labels.filter((label) => {
    const box = getRouteRoadLabelCollisionBox(label);
    if (acceptedBoxes.some((accepted) => boxesOverlap(accepted, box))) {
      return false;
    }
    acceptedBoxes.push(box);
    return true;
  });

  return { ...trace, labels: labels.length > 0 ? labels : undefined };
}

function getRouteRoadLabelCollisionBox(label: ProjectedRouteRoadLabel): MarkerCollisionBox {
  const labelLength = normalizeMarkerDisplayText(label.label).length;
  const width = label.isVerticalLabel ? 24 : Math.max(42, labelLength * 12);
  const height = label.isVerticalLabel ? Math.max(36, labelLength * 13) : 24;
  return {
    left: label.left - width / 2,
    right: label.left + width / 2,
    top: label.top - height / 2,
    bottom: label.top + height / 2,
  };
}

function getVisibleProjectedRouteLabelSegments(
  points: Array<{ left: number; top: number }>,
  size: ViewportSize,
): Array<{
  start: { left: number; top: number };
  end: { left: number; top: number };
  length: number;
}> {
  const segments: Array<{
    start: { left: number; top: number };
    end: { left: number; top: number };
    length: number;
  }> = [];

  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (!start || !end) {
      continue;
    }

    const clipped = clipProjectedSegmentToViewport(start, end, size, 12);
    if (!clipped) {
      continue;
    }

    const length = Math.hypot(
      clipped.end.left - clipped.start.left,
      clipped.end.top - clipped.start.top,
    );
    if (length <= 0) {
      continue;
    }
    segments.push({ ...clipped, length });
  }

  return segments;
}

function clipProjectedSegmentToViewport(
  start: { left: number; top: number },
  end: { left: number; top: number },
  size: ViewportSize,
  padding: number,
): { start: { left: number; top: number }; end: { left: number; top: number } } | undefined {
  const minLeft = padding;
  const maxLeft = Math.max(minLeft, size.width - padding);
  const minTop = padding;
  const maxTop = Math.max(minTop, size.height - padding);
  const deltaLeft = end.left - start.left;
  const deltaTop = end.top - start.top;
  let startRatio = 0;
  let endRatio = 1;

  const clip = (denominator: number, numerator: number): boolean => {
    if (denominator === 0) {
      return numerator >= 0;
    }
    const ratio = numerator / denominator;
    if (denominator < 0) {
      if (ratio > endRatio) {
        return false;
      }
      if (ratio > startRatio) {
        startRatio = ratio;
      }
      return true;
    }
    if (ratio < startRatio) {
      return false;
    }
    if (ratio < endRatio) {
      endRatio = ratio;
    }
    return true;
  };

  if (
    !clip(-deltaLeft, start.left - minLeft) ||
    !clip(deltaLeft, maxLeft - start.left) ||
    !clip(-deltaTop, start.top - minTop) ||
    !clip(deltaTop, maxTop - start.top)
  ) {
    return undefined;
  }

  return {
    start: {
      left: start.left + startRatio * deltaLeft,
      top: start.top + startRatio * deltaTop,
    },
    end: {
      left: start.left + endRatio * deltaLeft,
      top: start.top + endRatio * deltaTop,
    },
  };
}

function getProjectedRouteLabelPointAtDistance(
  segments: Array<{
    start: { left: number; top: number };
    end: { left: number; top: number };
    length: number;
  }>,
  targetDistance: number,
): { left: number; top: number } | undefined {
  let travelled = 0;
  for (const segment of segments) {
    if (travelled + segment.length >= targetDistance) {
      const ratio = clampNumber((targetDistance - travelled) / segment.length, 0, 1);
      return {
        left: segment.start.left + (segment.end.left - segment.start.left) * ratio,
        top: segment.start.top + (segment.end.top - segment.start.top) * ratio,
      };
    }
    travelled += segment.length;
  }

  const fallback = segments.at(-1);
  return fallback?.end;
}

function buildTraceProjection(
  coordinates: Array<[number, number]>,
  view: MapView,
  size: ViewportSize,
): Pick<ProjectedRoadTrace, 'path' | 'viewBox' | 'left' | 'top' | 'width' | 'height'> | undefined {
  if (coordinates.length < 2) {
    return undefined;
  }

  const scale = getScale(view.zoom);
  const points = coordinates.map(([x, z]) => ({
    left: size.width / 2 + (x - view.centerX) * scale,
    top: size.height / 2 + (z - view.centerZ) * scale,
  }));
  const bounds = getTraceBounds(points);
  const padding = 28;
  const left = bounds.minLeft - padding;
  const top = bounds.minTop - padding;
  const width = Math.max(1, bounds.maxLeft - bounds.minLeft + padding * 2);
  const height = Math.max(1, bounds.maxTop - bounds.minTop + padding * 2);

  return {
    path: buildTracePath(coordinates, view, size, left, top),
    viewBox: `0 0 ${roundSvg(width)} ${roundSvg(height)}`,
    left,
    top,
    width,
    height,
  };
}

function buildTracePath(
  coordinates: Array<[number, number]>,
  view: MapView,
  size: ViewportSize,
  left: number,
  top: number,
): string {
  const scale = getScale(view.zoom);
  return coordinates
    .map(([x, z], index) => {
      const pointLeft = size.width / 2 + (x - view.centerX) * scale;
      const pointTop = size.height / 2 + (z - view.centerZ) * scale;
      return `${index === 0 ? 'M' : 'L'} ${roundSvg(pointLeft - left)} ${roundSvg(pointTop - top)}`;
    })
    .join(' ');
}

function traceBoundsIntersectsViewport(bounds: TraceBounds, size: ViewportSize): boolean {
  const padding = 160;

  return !(
    bounds.maxLeft < -padding ||
    bounds.minLeft > size.width + padding ||
    bounds.maxTop < -padding ||
    bounds.minTop > size.height + padding
  );
}

function roundSvg(value: number): number {
  return Math.round(value * 10) / 10;
}

function normalizeMarkerSearchText(value: string): string {
  return normalizeMarkerDisplayText(value)
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase();
}

function formatMarkerDisplayName(value: string): string {
  return normalizeMarkerDisplayText(value) || value.trim();
}

function normalizeMarkerDisplayText(value: string): string {
  return value
    .replace(/[|｜]+/g, '')
    .replace(/[\s\u3000]+/g, ' ')
    .trim();
}

function normalizeLegacyMapSourceText(value: string): string {
  return value.replace(/[\s\u3000|｜]+/g, '').trim() || value.trim();
}

function normalizeMapVisibleRect(rect: MapVisibleRect, size: ViewportSize): MapVisibleRect {
  if (size.width <= 0 || size.height <= 0) {
    return { left: 0, top: 0, right: 0, bottom: 0 };
  }

  if (
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top) ||
    !Number.isFinite(rect.right) ||
    !Number.isFinite(rect.bottom) ||
    rect.right <= rect.left ||
    rect.bottom <= rect.top
  ) {
    return { left: 0, top: 0, right: size.width, bottom: size.height };
  }

  const left = clamp(rect.left, 0, Math.max(0, size.width - 1));
  const top = clamp(rect.top, 0, Math.max(0, size.height - 1));
  return {
    left,
    top,
    right: clamp(rect.right, left + 1, size.width),
    bottom: clamp(rect.bottom, top + 1, size.height),
  };
}

function mapVisibleRectsEqual(left: MapVisibleRect, right: MapVisibleRect): boolean {
  return (
    Math.abs(left.left - right.left) < 0.5 &&
    Math.abs(left.top - right.top) < 0.5 &&
    Math.abs(left.right - right.right) < 0.5 &&
    Math.abs(left.bottom - right.bottom) < 0.5
  );
}

interface MapOverlayVisibilitySnapshot {
  /** 上一次停稳时可见的标记点及其标签显示状态。 */
  markers: Map<string, boolean>;
  /** 上一次停稳时各线性 POI 的中心与文字标签显示状态。 */
  linearPois: Map<string, { showCenter: boolean; showTextLabel: boolean }>;
  /** 上一次停稳时可见的形状 POI。 */
  shapePois: Set<string>;
}

/**
 * 地图可视范围变化过程中使用的轻量筛选：沿用上一次停稳时的显示结果，
 * 只裁掉已经移出可视范围的覆盖物、不新增标记；结果再交给
 * applyMapOverlayCollisionVisibility 做碰撞裁剪。等视图停稳后再基于全量标记重新决定显示。
 */
function applyMapOverlayPreviousVisibility(
  markers: ProjectedMarker[],
  linearPois: ProjectedLinearPoi[],
  shapePois: ProjectedShapePoi[],
  size: ViewportSize,
  snapshot: MapOverlayVisibilitySnapshot | null,
): {
  markers: ProjectedMarker[];
  linearPois: ProjectedLinearPoi[];
  shapePois: ProjectedShapePoi[];
} {
  const isInsideViewport = (left: number, top: number) =>
    left >= 0 && left <= size.width && top >= 0 && top <= size.height;

  if (!snapshot) {
    return {
      markers: markers.filter((marker) => isInsideViewport(marker.left, marker.top)),
      linearPois: linearPois.filter(
        (marker) =>
          isInsideViewport(marker.left, marker.top) ||
          marker.endpoints.some((endpoint) => isInsideViewport(endpoint.left, endpoint.top)),
      ),
      shapePois: shapePois.filter(
        (shape) =>
          (shape.showLabel || shape.labelMode === 'representative') &&
          isInsideViewport(shape.centerLeft, shape.centerTop),
      ),
    };
  }

  return {
    markers: markers.flatMap((marker) => {
      const showLabel = snapshot.markers.get(marker.id);
      if (showLabel === undefined || !isInsideViewport(marker.left, marker.top)) {
        return [];
      }
      return [{ ...marker, showLabel }];
    }),
    linearPois: linearPois.flatMap((marker) => {
      const state = snapshot.linearPois.get(marker.id);
      if (!state) {
        return [];
      }
      if (
        !isInsideViewport(marker.left, marker.top) &&
        !marker.endpoints.some((endpoint) => isInsideViewport(endpoint.left, endpoint.top))
      ) {
        return [];
      }
      return [{ ...marker, ...state }];
    }),
    shapePois: shapePois.filter(
      (shape) =>
        snapshot.shapePois.has(shape.id) && isInsideViewport(shape.centerLeft, shape.centerTop),
    ),
  };
}

function applyMapOverlayCollisionVisibility(
  markers: ProjectedMarker[],
  linearPois: ProjectedLinearPoi[],
  shapePois: ProjectedShapePoi[],
  size: ViewportSize,
  focusedMarkerId: string | null,
  hideCollidingLabelsOnly: boolean,
  ignoreCollisions: boolean,
): {
  markers: ProjectedMarker[];
  linearPois: ProjectedLinearPoi[];
  shapePois: ProjectedShapePoi[];
} {
  const acceptedBoxes: MarkerCollisionBox[] = [];
  const markerState = new Map(markers.map((marker) => [marker.id, { ...marker }]));
  const linearState = new Map(linearPois.map((marker) => [marker.id, { ...marker }]));
  const shapeState = new Map(shapePois.map((shape) => [shape.id, { ...shape }]));
  const focused = (id: string) => (markerState.get(id)?.sourceMarkerId ?? id) === focusedMarkerId;
  const orderedMarkers = [
    ...markers.map((marker) => createMarkerCollisionItem(marker)),
    ...linearPois.flatMap((marker) => createLinearPoiCollisionItem(marker)),
    ...shapePois.map((shape) => createShapePoiCollisionItem(shape)),
  ].sort((left, right) => {
    if (focused(left.id) !== focused(right.id)) return focused(left.id) ? -1 : 1;

    return right.priority - left.priority;
  });

  for (const marker of orderedMarkers) {
    const markerVisibleRect = { left: 0, top: 0, right: size.width, bottom: size.height };
    if (
      marker.left < markerVisibleRect.left ||
      marker.left > markerVisibleRect.right ||
      marker.top < markerVisibleRect.top + 18 ||
      marker.top > markerVisibleRect.bottom - 18
    ) {
      hideCollisionItem(marker, markerState, linearState, shapeState);
      continue;
    }

    const box = getMarkerCollisionBox(marker);
    if (
      box.left < markerVisibleRect.left ||
      box.right > markerVisibleRect.right ||
      box.top < markerVisibleRect.top ||
      box.bottom > markerVisibleRect.bottom
    ) {
      hideCollisionItem(marker, markerState, linearState, shapeState);
      continue;
    }

    if (marker.ignoreCollision) {
      continue;
    }

    if (ignoreCollisions) {
      acceptedBoxes.push(box);
      continue;
    }

    if (acceptedBoxes.some((acceptedBox) => boxesOverlap(box, acceptedBox))) {
      if (hideCollidingLabelsOnly) {
        if (!focused(marker.id)) {
          hideCollisionItemLabel(marker, markerState, linearState, shapeState);
        }
      } else if (!focused(marker.id)) {
        hideCollisionItem(marker, markerState, linearState, shapeState);
      }
      continue;
    }

    acceptedBoxes.push(box);
  }

  return {
    markers: markers.flatMap((marker) => {
      const updated = markerState.get(marker.id);
      return updated ? [updated] : [];
    }),
    linearPois: linearPois.flatMap((marker) => {
      const updated = linearState.get(marker.id);
      return updated ? [updated] : [];
    }),
    shapePois: shapePois.flatMap((shape) => {
      const updated = shapeState.get(shape.id);
      return updated?.showLabel || updated?.labelMode === 'representative' ? [updated] : [];
    }),
  };
}

interface MarkerCollisionBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface OverlayCollisionItem {
  kind: 'marker' | 'linear' | 'shape';
  id: string;
  label: string;
  left: number;
  top: number;
  priority: number;
  showLabel: boolean;
  hasIcon: boolean;
  isVerticalLabel: boolean;
  centerIcon: boolean;
  centerLabel: boolean;
  ignoreCollision?: boolean;
}

function createMarkerCollisionItem(marker: ProjectedMarker): OverlayCollisionItem {
  return {
    kind: 'marker',
    id: marker.id,
    label: marker.label,
    left: marker.left,
    top: marker.top,
    priority: marker.priority,
    showLabel: marker.showLabel,
    hasIcon: Boolean(marker.iconUrl || marker.dynamicSymbol || marker.symbolIcon),
    isVerticalLabel: false,
    centerIcon: false,
    centerLabel: marker.hideIcon,
    ignoreCollision: marker.isPlayer,
  };
}

function createLinearPoiCollisionItem(marker: ProjectedLinearPoi): OverlayCollisionItem[] {
  if (
    !marker.showCenter ||
    (!marker.showTextLabel && !marker.iconUrl && !marker.dynamicSymbol && !marker.symbolIcon)
  ) {
    return [];
  }

  return [
    {
      kind: 'linear',
      id: marker.id,
      label: marker.label,
      left: marker.left,
      top: marker.top,
      priority: getLinearPoiPriority(marker),
      showLabel: marker.showTextLabel,
      hasIcon: Boolean(marker.iconUrl || marker.dynamicSymbol || marker.symbolIcon),
      isVerticalLabel: marker.isVerticalLabel,
      centerIcon: false,
      centerLabel: marker.hideIcon,
    },
  ];
}

function createShapePoiCollisionItem(shape: ProjectedShapePoi): OverlayCollisionItem {
  return {
    kind: 'shape',
    id: shape.id,
    label: shape.label,
    left: shape.centerLeft,
    top: shape.centerTop,
    priority: shape.priority,
    showLabel: shape.showLabel,
    hasIcon: shape.labelMode === 'representative',
    isVerticalLabel: false,
    centerIcon: shape.labelMode === 'representative',
    centerLabel: shape.labelMode === 'label',
  };
}

function hideCollisionItem(
  item: OverlayCollisionItem,
  markerState: Map<string, ProjectedMarker>,
  linearState: Map<string, ProjectedLinearPoi>,
  shapeState: Map<string, ProjectedShapePoi>,
) {
  if (item.kind === 'marker') {
    markerState.delete(item.id);
    return;
  }

  if (item.kind === 'shape') {
    shapeState.delete(item.id);
    return;
  }

  const linear = linearState.get(item.id);
  if (linear) {
    linearState.set(item.id, { ...linear, showCenter: false });
  }
}

function hideCollisionItemLabel(
  item: OverlayCollisionItem,
  markerState: Map<string, ProjectedMarker>,
  linearState: Map<string, ProjectedLinearPoi>,
  shapeState: Map<string, ProjectedShapePoi>,
) {
  if (item.kind === 'marker') {
    const marker = markerState.get(item.id);
    if (marker) {
      markerState.set(item.id, { ...marker, showLabel: false });
    }
    return;
  }

  if (item.kind === 'shape') {
    const shape = shapeState.get(item.id);
    if (!shape) {
      return;
    }
    shapeState.set(item.id, {
      ...shape,
      showLabel: shape.labelMode === 'representative',
    });
    return;
  }

  const linear = linearState.get(item.id);
  if (!linear) {
    return;
  }

  if (linear.iconUrl || linear.dynamicSymbol || linear.symbolIcon) {
    linearState.set(item.id, { ...linear, showTextLabel: false });
    return;
  }

  linearState.set(item.id, { ...linear, showCenter: false, showTextLabel: false });
}

function getMarkerCollisionBox(marker: OverlayCollisionItem): MarkerCollisionBox {
  const labelLength = normalizeMarkerDisplayText(marker.label).length;
  const labelWidth = Math.max(42, labelLength * 12);
  const labelHeight = Math.max(36, labelLength * 13);
  const iconWidth = marker.hasIcon ? 24 : 0;
  const totalWidth = marker.showLabel
    ? marker.isVerticalLabel
      ? Math.max(iconWidth, 20)
      : iconWidth + (iconWidth ? 4 : 0) + labelWidth
    : Math.max(iconWidth, 20);
  const totalHeight = marker.showLabel && marker.isVerticalLabel ? labelHeight : 32;

  const left = marker.centerLabel
    ? marker.left - totalWidth / 2
    : marker.centerIcon
      ? marker.left - iconWidth / 2
      : marker.left - 12;
  return {
    left,
    right: left + totalWidth,
    top: marker.top - totalHeight / 2,
    bottom: marker.top + totalHeight / 2,
  };
}

function getLinearPoiPriority(marker: ProjectedLinearPoi): number {
  if (marker.roadKind === 'highway') {
    return 32;
  }

  if (marker.roadKind === 'road') {
    return 22;
  }

  if (marker.iconUrl || marker.symbolIcon) {
    return 18;
  }

  return 10;
}

function boxesOverlap(left: MarkerCollisionBox, right: MarkerCollisionBox): boolean {
  const gap = 4;
  return !(
    left.right + gap <= right.left ||
    right.right + gap <= left.left ||
    left.bottom + gap <= right.top ||
    right.bottom + gap <= left.top
  );
}

function projectShapePoiMarkers(
  markers: ShapeMarker[],
  view: MapView,
  size: ViewportSize,
  perspectiveEnabled = false,
  transitLineColorById: ReadonlyMap<string, string> = new Map(),
  defaultAreaFillOpacity = 0,
  areaColorByCategory: ReadonlyMap<string, string> = new Map(),
  courtyardAreaIds: ReadonlySet<string> = new Set(),
  focusedMarkerId: string | null = null,
  extrusionProgress = 1,
): ProjectedShapePoi[] {
  if (size.width <= 0 || size.height <= 0) {
    return [];
  }
  const scale = getScale(view.zoom);
  // 透视灭点在画面下方（相机略向前下方看），所有楼体都从灭点向外上方生长，
  // 靠近画面底部时也不会因为径向位移反向而看起来“翻面”。
  const perspectiveOrigin = { left: size.width / 2, top: size.height * 1.18 };
  // 缩得越小透视越轻（避免一张图里大量边缘体块被放大），放大后透视更强。
  const perspectiveStrengthScale = Math.min(1.25, Math.max(0.45, getScale(view.zoom)));
  return markers.flatMap((marker) => {
    const coordinateSets = getShapeGeometryCoordinateSets(marker.geometry);
    const isArea = isRegionMarker(marker);
    // 区域 POI 按显式 areaKind 或语言无关的结构启发式区分院落/楼栋；院落保留语义色，楼栋用半透明白色。
    const isCourtyard = isArea && courtyardAreaIds.has(marker.id);
    // 没有显式体块时，楼栋按「类目基准 × 占地规模」估一个默认高度；院落与场地保持平面。
    const hasExplicitVolume = Boolean(marker.spatial?.volume);
    const forceBuilding = marker.spatial?.areaKind === 'building';
    const explicitHeightBlocks = (set: ShapeGeometryCoordinateSet) =>
      getShapePerspectiveHeight(marker, set.shapeIndex);
    const defaultHeightBlocks = (set: ShapeGeometryCoordinateSet) => {
      if (isCourtyard || hasExplicitVolume) {
        return 0;
      }
      // 同一类目下按「占地越小越高」估算；长宽比参与修正，避免细长条被拔高。
      const footprint = getRingFootprintMetrics(set.coordinates);
      return getDefaultBuildingHeightBlocks(marker.categoryId, footprint.area, footprint.aspect, {
        forceBuilding,
      });
    };
    const positiveHeightBlocks = Math.max(
      0,
      ...coordinateSets
        .filter((set) => set.closed && set.role === 'add' && set.ringIndex === 0)
        .map((set) => explicitHeightBlocks(set) || defaultHeightBlocks(set)),
    );
    // 负向图形与内环本身没有独立高度，跟随它所切穿的楼体高度。
    const heightBlocksForSet = (set: ShapeGeometryCoordinateSet) => {
      if (isCourtyard) return 0;
      const explicit = explicitHeightBlocks(set);
      if (explicit > 0) return explicit;
      if (set.role === 'subtract') return positiveHeightBlocks;
      return defaultHeightBlocks(set);
    };
    const canUsePerspective =
      perspectiveEnabled &&
      (marker.spatial?.areaKind === 'building' || marker.categoryId !== 'metro-station') &&
      isArea &&
      coordinateSets.some((set) => set.closed && heightBlocksForSet(set) > 0);
    const heightPxByShape = new Map<number, number>();
    const projectedSets = coordinateSets
      .map((set) => {
        const isNegative = set.role === 'subtract' || set.ringIndex > 0;
        const heightPx = canUsePerspective
          ? resolveExtrusionHeightPx(heightBlocksForSet(set), scale) * extrusionProgress
          : 0;
        heightPxByShape.set(
          set.shapeIndex,
          Math.max(heightPxByShape.get(set.shapeIndex) ?? 0, heightPx),
        );
        const points = set.coordinates.map(([x, z]) => ({
          left: size.width / 2 + (x - view.centerX) * scale,
          top: size.height / 2 + (z - view.centerZ) * scale,
        }));
        const topPoints = canUsePerspective
          ? points.map((point) =>
              projectExtrusionTop(point, heightPx, perspectiveOrigin, perspectiveStrengthScale),
            )
          : points;
        return {
          ...set,
          isNegative,
          heightPx,
          points,
          topPoints,
        };
      })
      .filter((set) => set.points.length >= (set.closed ? 3 : 2));
    const allPoints = projectedSets.flatMap((set) => set.points);
    const center = getMarkerCenter(marker);
    if (!center || allPoints.length === 0) {
      return [];
    }
    const bounds = getTraceBounds(allPoints);
    if (!traceBoundsIntersectsViewport(bounds, size)) {
      return [];
    }
    // 正向图形合并为同一填充路径；负向图形与内环走遮罩减去。每个形状用自己的拉伸
    // 高度，多矩形/多重多边形才能做出高低错落的体块。
    const positiveOuterSets = projectedSets.filter(
      (set) => set.role === 'add' && set.ringIndex === 0,
    );
    const fillSets = positiveOuterSets.length > 0 ? positiveOuterSets : projectedSets.slice(0, 1);
    const buildPath = () =>
      fillSets
        .map((set) => {
          const ring = set.closed ? orientProjectedRing(set.topPoints) : set.topPoints;
          const [first, ...rest] = ring;
          if (!first) {
            return '';
          }
          return [
            `M ${first.left} ${first.top}`,
            ...rest.map((point) => `L ${point.left} ${point.top}`),
            set.closed ? 'Z' : '',
          ]
            .filter(Boolean)
            .join(' ');
        })
        .join(' ');
    const geometryCenter = {
      left: size.width / 2 + (center[0] - view.centerX) * scale,
      top: size.height / 2 + (center[1] - view.centerZ) * scale,
    };
    const label = formatMarkerDisplayName(marker.label);
    const boundTransitLineColor = marker.spatial?.style?.lineColorTransitLineIds
      ?.map((lineId) => transitLineColorById.get(lineId))
      .find((color): color is string => Boolean(color));
    const resolvedFillColor =
      marker.spatial?.style?.fillColor ??
      boundTransitLineColor ??
      (isArea
        ? resolvePoiBuildingColor(
            marker,
            areaColorByCategory,
            BUILDING_AREA_FILL_COLOR,
            isCourtyard,
          )
        : undefined);
    const maxHeightPx = Math.max(0, ...projectedSets.map((set) => set.heightPx));
    const path = buildPath();
    const basePath = canUsePerspective
      ? fillSets
          .map((set) => {
            const ring = set.closed ? orientProjectedRing(set.points) : set.points;
            return buildClosedPathFromPoints(ring);
          })
          .filter(Boolean)
          .join(' ')
      : undefined;
    const baseHolePaths = canUsePerspective
      ? getShapeGeometryNegativeRings(marker.geometry)
          .map((ring) =>
            ring.coordinates
              .map(([x, z]) => ({
                left: size.width / 2 + (x - view.centerX) * scale,
                top: size.height / 2 + (z - view.centerZ) * scale,
              }))
              .filter((point) => Number.isFinite(point.left) && Number.isFinite(point.top)),
          )
          .filter((points) => points.length >= 3)
          .map(buildClosedPathFromPoints)
      : [];
    const holePaths = getShapeGeometryNegativeRings(marker.geometry)
      .map((ring) => {
        const heightPx = heightPxByShape.get(ring.shapeIndex) ?? 0;
        return ring.coordinates
          .map(([x, z]) => {
            const point = {
              left: size.width / 2 + (x - view.centerX) * scale,
              top: size.height / 2 + (z - view.centerZ) * scale,
            };
            return canUsePerspective
              ? projectExtrusionTop(point, heightPx, perspectiveOrigin, perspectiveStrengthScale)
              : point;
          })
          .filter((point) => Number.isFinite(point.left) && Number.isFinite(point.top));
      })
      .filter((points) => points.length >= 3)
      .map(buildClosedPathFromPoints);
    const labelAnchor = isArea
      ? findAreaLabelAnchor(projectedSets, geometryCenter, label)
      : undefined;
    const labelMode = labelAnchor || marker.spatial?.hideMarkerIcon ? 'label' : 'representative';
    const wallSources = projectedSets
      .filter((set) => set.closed)
      .map((set) => ({
        points: set.points,
        topPoints: set.topPoints,
        heightPx: set.heightPx,
        inverted: set.isNegative,
      }));
    const wallPaths = canUsePerspective ? buildExtrusionWalls(wallSources) : [];
    const isSelected = Boolean(focusedMarkerId) && marker.id === focusedMarkerId;
    const highlightColor = isSelected
      ? (marker.spatial?.style?.fillColor ??
        boundTransitLineColor ??
        resolvePoiSemanticColor(marker.categoryId, areaColorByCategory, marker.iconFileName))
      : undefined;
    const extrusion =
      wallPaths.length > 0
        ? (() => {
            const palette = getExtrusionPalette(highlightColor ?? resolvedFillColor);
            return {
              // 排序只看地面轮廓：默认视角固定为上方略偏南，南边的体块一定更近，
              // 用顶面或墙面高度参与排序会让高楼的顶面“变远”，反而被北边楼盖住。
              depth: Math.max(
                0,
                ...fillSets.map((set) =>
                  Math.max(...set.points.map((point) => point.left + point.top)),
                ),
              ),
              roofColor: palette.roof,
              roofOpacity: isSelected
                ? 0.86
                : getExtrusionRoofOpacity(marker.spatial?.style?.fillOpacity),
              roofStrokeColor: palette.roofStroke,
              highlightColor,
              topFaces: fillSets.map((set) => {
                const ring = set.closed ? orientProjectedRing(set.topPoints) : set.topPoints;
                return {
                  d: buildClosedPathFromPoints(ring),
                  depth:
                    (set.topPoints ?? set.points).reduce(
                      (sum, point) => sum + point.left + point.top,
                      0,
                    ) / Math.max(1, (set.topPoints ?? set.points).length),
                };
              }),
              walls: wallPaths.map((wall) => ({
                d: wall.d,
                color: palette.walls[wall.tone] ?? palette.walls[0],
                depth: wall.depth,
              })),
            } satisfies ProjectedShapeExtrusion;
          })()
        : undefined;
    const projectedCenter = canUsePerspective
      ? projectExtrusionTop(
          geometryCenter,
          maxHeightPx,
          perspectiveOrigin,
          perspectiveStrengthScale,
        )
      : geometryCenter;
    const centerShift = {
      left: projectedCenter.left - geometryCenter.left,
      top: projectedCenter.top - geometryCenter.top,
    };
    return [
      {
        id: marker.id,
        label,
        path,
        basePath,
        baseHolePaths,
        holePaths,
        dimmed: Boolean(focusedMarkerId) && marker.id !== focusedMarkerId,
        isArea,
        isRegionMarker: isRegionMarker(marker),
        accentColor: isArea
          ? marker.accentColor
          : resolvePoiLinearStrokeColor(marker, areaColorByCategory),
        extrusion,
        topRings: canUsePerspective ? fillSets.map((set) => set.topPoints) : undefined,
        fillColor: resolvedFillColor,
        fillOpacity:
          marker.spatial?.style?.fillOpacity ??
          (isArea
            ? isCourtyard
              ? defaultAreaFillOpacity
              : defaultAreaFillOpacity > 0
                ? BUILDING_AREA_FILL_OPACITY
                : 0
            : undefined),
        // 区域描边与填充同源：默认都取分类色，避免出现“蓝色填充 + 青色描边”的混搭。
        strokeColor:
          marker.spatial?.style?.strokeColor ??
          (isArea
            ? (marker.spatial?.style?.fillColor ??
              boundTransitLineColor ??
              resolvePoiSemanticColor(marker.categoryId, areaColorByCategory, marker.iconFileName))
            : resolvePoiLinearStrokeColor(marker, areaColorByCategory)),
        strokeOpacity: marker.spatial?.style?.strokeOpacity,
        centerLeft: (labelAnchor ?? geometryCenter).left + centerShift.left,
        centerTop: (labelAnchor ?? geometryCenter).top + centerShift.top,
        labelMode,
        priority: isArea && labelMode === 'label' ? 500 : 18,
        showLabel: true,
      },
    ];
  });
}

function projectAdministrativeAreas(
  areas: readonly AdministrativeArea[],
  markers: readonly CenterableMarker[],
  transitLineColorById: ReadonlyMap<string, string>,
  view: MapView,
  size: ViewportSize,
): ProjectedAdministrativeArea[] {
  if (size.width <= 0 || size.height <= 0) return [];
  const scale = getScale(view.zoom);
  return areas.flatMap((area) => {
    if (area.minZoom !== undefined && view.zoom < area.minZoom) {
      return [];
    }
    const sets = getAdministrativeAreaCoordinateSets(area.boundary);
    const projectRing = (ring: Array<[number, number]>) =>
      ring.map(([x, z]) => ({
        left: size.width / 2 + (x - view.centerX) * scale,
        top: size.height / 2 + (z - view.centerZ) * scale,
      }));
    const buildRingPath = (points: Array<{ left: number; top: number }>): string => {
      const first = points[0];
      if (!first) return '';
      return [
        `M ${first.left} ${first.top}`,
        ...points.slice(1).map((point) => `L ${point.left} ${point.top}`),
        'Z',
      ].join(' ');
    };
    const polygonGroups = getAdministrativeAreaPolygonGroups(area.boundary).map((group) =>
      group.map(projectRing),
    );
    const path = polygonGroups
      .map((group) => buildRingPath(group[0] ?? []))
      .filter(Boolean)
      .join(' ');
    const holePaths = polygonGroups
      .flatMap((group) => group.slice(1).map(buildRingPath))
      .filter(Boolean);
    const projectedSets = sets.map((set) => ({ closed: true, points: projectRing(set) }));
    const points = projectedSets.flatMap((set) => set.points);
    if (points.length === 0 || !traceBoundsIntersectsViewport(getTraceBounds(points), size)) {
      return [];
    }
    const geometryCenterCoordinate = getAdministrativeAreaGeometryCenter(sets);
    const geometryCenter = {
      left: size.width / 2 + (geometryCenterCoordinate[0] - view.centerX) * scale,
      top: size.height / 2 + (geometryCenterCoordinate[1] - view.centerZ) * scale,
    };
    const boundPoi = area.labelPositionPoiId
      ? markers.find((marker) => marker.id === area.labelPositionPoiId)
      : undefined;
    const boundPoiPosition = boundPoi ? getMarkerCenter(boundPoi) : undefined;
    const legacyPosition = area.labelPositionPoiId ? undefined : area.labelPosition;
    const fixedPosition = boundPoiPosition ?? legacyPosition;
    const automaticAnchor =
      findAreaLabelAnchor(projectedSets, geometryCenter, area.name) ?? geometryCenter;
    const labelAnchor = fixedPosition
      ? {
          left: size.width / 2 + (fixedPosition[0] - view.centerX) * scale,
          top: size.height / 2 + (fixedPosition[1] - view.centerZ) * scale,
        }
      : automaticAnchor;
    const boundLineColor = area.style?.lineColorTransitLineIds
      ?.map((lineId) => transitLineColorById.get(lineId))
      .find((color): color is string => Boolean(color));
    return [
      {
        area,
        centerLeft: labelAnchor.left,
        centerTop: labelAnchor.top,
        fillColor: area.style?.fillColor ?? boundLineColor,
        path,
        holePaths,
        showLabel: view.zoom <= (area.maxZoom ?? ADMINISTRATIVE_AREA_DEFAULT_MAX_ZOOM),
        strokeColor: area.style?.strokeColor ?? boundLineColor,
      },
    ];
  });
}

function getAdministrativeAreaCoordinateSets(
  geometry: MapGeometry,
): Array<Array<[number, number]>> {
  return getAdministrativeAreaPolygonGroups(geometry).flat();
}

/** 每个多边形按「外边界 + 减去图形」分组，遮罩挖洞需要保留环之间的归属。 */
function getAdministrativeAreaPolygonGroups(
  geometry: MapGeometry,
): Array<Array<Array<[number, number]>>> {
  if (geometry.type === 'Rectangle') {
    return [[rectangleBoundsToMapCoordinates(geometry.bounds)]];
  }
  if (geometry.type === 'MultiRectangle') {
    return geometry.rectangles.map((bounds) => [rectangleBoundsToMapCoordinates(bounds)]);
  }
  if (geometry.type === 'Polygon') {
    return [geometry.coordinates];
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates;
  }
  return [];
}

function getAdministrativeAreaGeometryCenter(
  sets: Array<Array<[number, number]>>,
): [number, number] {
  const coordinates = sets.flat();
  if (coordinates.length === 0) return [0, 0];
  const bounds = getCoordinateBounds(coordinates);
  return [(bounds.minX + bounds.maxX) / 2, (bounds.minZ + bounds.maxZ) / 2];
}

interface ProjectedShapeCoordinateSet {
  closed: boolean;
  points: Array<{ left: number; top: number }>;
}

function findAreaLabelAnchor(
  projectedSets: ProjectedShapeCoordinateSet[],
  geometryCenter: { left: number; top: number },
  label: string,
): { left: number; top: number } | undefined {
  const closedSets = projectedSets.filter((set) => set.closed && set.points.length >= 3);
  if (closedSets.length === 0) {
    return undefined;
  }

  const dimensions = getAreaLabelDimensions(label);
  const bounds = getTraceBounds(closedSets.flatMap((set) => set.points));
  const candidates = [geometryCenter];
  const gridSize = 15;
  for (let row = 0; row <= gridSize; row += 1) {
    for (let column = 0; column <= gridSize; column += 1) {
      candidates.push({
        left: bounds.minLeft + ((bounds.maxLeft - bounds.minLeft) * column) / gridSize,
        top: bounds.minTop + ((bounds.maxTop - bounds.minTop) * row) / gridSize,
      });
    }
  }

  return candidates
    .filter((candidate) => isLabelBoxInsideArea(candidate, dimensions, closedSets))
    .sort(
      (left, right) =>
        squaredScreenDistance(left, geometryCenter) - squaredScreenDistance(right, geometryCenter),
    )[0];
}

function getAreaLabelDimensions(label: string): { width: number; height: number } {
  return {
    width: Math.max(42, normalizeMarkerDisplayText(label).length * 12 + 4),
    height: 24,
  };
}

function isLabelBoxInsideArea(
  center: { left: number; top: number },
  dimensions: { width: number; height: number },
  sets: ProjectedShapeCoordinateSet[],
): boolean {
  const halfWidth = dimensions.width / 2;
  const halfHeight = dimensions.height / 2;
  const corners = [
    { left: center.left - halfWidth, top: center.top - halfHeight },
    { left: center.left + halfWidth, top: center.top - halfHeight },
    { left: center.left + halfWidth, top: center.top + halfHeight },
    { left: center.left - halfWidth, top: center.top + halfHeight },
  ];
  return corners.every((point) => isPointInsideProjectedArea(point, sets));
}

function isPointInsideProjectedArea(
  point: { left: number; top: number },
  sets: ProjectedShapeCoordinateSet[],
): boolean {
  let inside = false;
  for (const set of sets) {
    if (isPointInsideProjectedPolygon(point, set.points)) {
      inside = !inside;
    }
  }
  return inside;
}

function isPointInsideProjectedPolygon(
  point: { left: number; top: number },
  polygon: Array<{ left: number; top: number }>,
): boolean {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previous];
    if (!currentPoint || !previousPoint) {
      continue;
    }
    const intersects =
      currentPoint.top > point.top !== previousPoint.top > point.top &&
      point.left <
        ((previousPoint.left - currentPoint.left) * (point.top - currentPoint.top)) /
          (previousPoint.top - currentPoint.top) +
          currentPoint.left;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

function squaredScreenDistance(
  left: { left: number; top: number },
  right: { left: number; top: number },
): number {
  const deltaLeft = left.left - right.left;
  const deltaTop = left.top - right.top;
  return deltaLeft * deltaLeft + deltaTop * deltaTop;
}

/**
 * SVG 的 nonzero 填充要求多个正向子路径绕向一致，否则重叠区域会互相抵消。
 * 屏幕坐标 Y 轴向下，这里只要求统一绕向，不关心顺时针/逆时针的语义。
 */
function orientProjectedRing(
  points: Array<{ left: number; top: number }>,
): Array<{ left: number; top: number }> {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    if (!current || !next) {
      continue;
    }
    area += current.left * next.top - next.left * current.top;
  }
  return area < 0 ? [...points].reverse() : points;
}

function buildClosedPathFromPoints(points: Array<{ left: number; top: number }>): string {
  const [first, ...rest] = points;
  if (!first) {
    return '';
  }
  return [
    `M ${first.left} ${first.top}`,
    ...rest.map((point) => `L ${point.left} ${point.top}`),
    'Z',
  ].join(' ');
}

function getShapeHoleMaskId(layer: string, shape: ProjectedShapePoi, index: number): string {
  return `map-shape-hole-${layer}-${index}-${shape.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

/** 射线法判断点是否在投影后的顶面多边形内；用于标签被更近体块遮挡时隐藏。 */
function pointInRing(
  point: { left: number; top: number },
  ring: ReadonlyArray<{ left: number; top: number }>,
): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const current = ring[index];
    const before = ring[previous];
    if (!current || !before) continue;
    const intersects =
      current.top > point.top !== before.top > point.top &&
      point.left <
        ((before.left - current.left) * (point.top - current.top)) / (before.top - current.top) +
          current.left;
    if (intersects) inside = !inside;
  }
  return inside;
}

function getAdministrativeAreaHoleMaskId(areaId: string): string {
  return `map-administrative-area-hole-${areaId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

/** 用白色外轮廓 + 黑色减去图形生成遮罩，等价于「外边界减去减去图形」。 */
function ShapeHoleMask({
  height,
  holePaths,
  id,
  path,
  width,
}: Readonly<{
  height: number;
  holePaths: string[];
  id: string;
  path: string;
  width: number;
}>) {
  if (holePaths.length === 0) {
    return null;
  }
  return (
    <defs>
      <mask id={id} maskUnits="userSpaceOnUse" x={0} y={0} width={width} height={height}>
        <path d={path} fill="#fff" />
        {holePaths.map((hole, index) => (
          <path d={hole} fill="#000" key={`hole-${index}`} />
        ))}
      </mask>
    </defs>
  );
}

interface ShapeGeometryCoordinateSet {
  closed: boolean;
  coordinates: Array<[number, number]>;
  /** 该环属于第几个形状（矩形 / 多边形）。 */
  shapeIndex: number;
  /** 形状内第几个环；0 是外边界，>0 是该形状的减去环。 */
  ringIndex: number;
  /** 正向图形参与合并，负向图形从结果中减去。 */
  role: MapShapeRole;
}

function getShapeGeometryCoordinateSets(
  geometry: ShapeMarker['geometry'],
): ShapeGeometryCoordinateSet[] {
  if (isPoiLineGeometry(geometry)) {
    return getPoiLineShapes(geometry).map((shape) => ({
      closed: shape.isLoop,
      coordinates: getPoiLineShapeClosedCoordinates(shape.coordinates, shape.meta),
      shapeIndex: shape.index,
      ringIndex: 0,
      role: 'add' as const,
    }));
  }
  if (geometry.type === 'Rectangle') {
    return [
      {
        closed: true,
        coordinates: rectangleBoundsToMapCoordinates(geometry.bounds),
        shapeIndex: 0,
        ringIndex: 0,
        role: 'add',
      },
    ];
  }
  if (geometry.type === 'MultiRectangle') {
    return geometry.rectangles.map((bounds, shapeIndex) => ({
      closed: true,
      coordinates: rectangleBoundsToMapCoordinates(bounds),
      shapeIndex,
      ringIndex: 0,
      role: geometry.shapeRoles?.[shapeIndex] ?? 'add',
    }));
  }
  if (geometry.type === 'Polygon') {
    return geometry.coordinates.map((coordinates, ringIndex) => ({
      closed: true,
      coordinates,
      shapeIndex: 0,
      ringIndex,
      role: ringIndex === 0 ? 'add' : 'subtract',
    }));
  }
  return geometry.coordinates.flatMap((polygon, shapeIndex) =>
    polygon.map((coordinates, ringIndex) => ({
      closed: true,
      coordinates,
      shapeIndex,
      ringIndex,
      role:
        geometry.shapeRoles?.[shapeIndex] === 'subtract'
          ? 'subtract'
          : ringIndex === 0
            ? 'add'
            : 'subtract',
    })),
  );
}

/**
 * 负向图形与内环。负向多边形的所有环都参与减去；正向多边形的第 0 环是外边界，
 * 其余环是该多边形自己的洞。
 */
function getShapeGeometryNegativeRings(
  geometry: ShapeMarker['geometry'],
): Array<{ coordinates: Array<[number, number]>; shapeIndex: number }> {
  return getShapeGeometryCoordinateSets(geometry)
    .filter((set) => set.closed && (set.role === 'subtract' || set.ringIndex > 0))
    .map((set) => ({ coordinates: set.coordinates, shapeIndex: set.shapeIndex }));
}

/** 多形状立体 POI 的每个形状可以有独立的 minY/maxY；返回该形状的拉伸高度。 */
function getShapePerspectiveHeight(marker: ShapeMarker, shapeIndex: number): number {
  const volume = marker.spatial?.volume;
  if (!volume) {
    return 0;
  }
  if (volume.type === 'ExtrudedRectangle' || volume.type === 'ExtrudedPolygon') {
    return Math.max(0, volume.maxY - volume.minY);
  }
  const shapeVolume = volume.volumes[shapeIndex] ?? volume.volumes[0];
  return shapeVolume ? Math.max(0, shapeVolume.maxY - shapeVolume.minY) : 0;
}

/** 线状标记只要有一段落在当前视口（含少量余量）就参与道路标签渲染。 */
function linearMarkerIntersectsViewport(
  marker: EndpointGroupMarker,
  view: MapView,
  size: ViewportSize,
): boolean {
  if (size.width <= 0 || size.height <= 0) {
    return false;
  }
  const coordinates = getMapGeometryCoordinates(marker.geometry);
  if (coordinates.length === 0) {
    return false;
  }

  const scale = getScale(view.zoom);
  return traceBoundsIntersectsViewport(
    getTraceBounds(
      coordinates.map(([x, z]) => ({
        left: size.width / 2 + (x - view.centerX) * scale,
        top: size.height / 2 + (z - view.centerZ) * scale,
      })),
    ),
    size,
  );
}

function projectLinearPoiMarkers(
  markers: Array<EndpointGroupMarker | TransitLineMarker>,
  view: MapView,
  size: ViewportSize,
  options: { focusedMarkerId: string | null; hideRoadEndpoints: boolean; iconBaseUrl: string },
): ProjectedLinearPoi[] {
  if (size.width <= 0 || size.height <= 0) {
    return [];
  }

  const scale = getScale(view.zoom);
  const projected: ProjectedLinearPoi[] = [];

  for (const marker of markers) {
    const labelAnchor = getLinearMarkerLabelAnchor(marker, view, size);
    if (!labelAnchor) {
      continue;
    }

    const hideEndpoints =
      options.hideRoadEndpoints &&
      isRoadEndpointGroupMarker(marker) &&
      marker.id !== options.focusedMarkerId;
    const endpoints = hideEndpoints
      ? []
      : getMapGeometryCoordinates(marker.geometry)
          .map(([x, z], index) => ({
            id: `${marker.id}-${index}`,
            left: size.width / 2 + (x - view.centerX) * scale,
            top: size.height / 2 + (z - view.centerZ) * scale,
          }))
          .filter(
            (endpoint) =>
              endpoint.left >= -80 &&
              endpoint.left <= size.width + 80 &&
              endpoint.top >= -80 &&
              endpoint.top <= size.height + 80,
          );

    const [centerX, centerZ] = labelAnchor;
    const roadKind = getRoadMarkerKind(marker);
    const label = isTransitLineMarker(marker)
      ? formatTransitLineShortLabel(formatMarkerDisplayName(marker.label))
      : formatMarkerDisplayName(marker.label);
    const hideMarkerIcon = Boolean(marker.spatial?.hideMarkerIcon);
    const dynamicSymbol = hideMarkerIcon ? undefined : resolveMarkerDynamicSymbol(marker);
    const roadIconUrl =
      !hideMarkerIcon &&
      !dynamicSymbol &&
      roadKind &&
      marker.iconFileName &&
      !isTransparentRoadIcon(marker.iconFileName)
        ? toMarkerIconUrl(marker.iconFileName, options.iconBaseUrl)
        : undefined;
    const symbolIcon = roadKind || hideMarkerIcon ? undefined : marker.symbolIcon;
    const showTextLabel = Boolean(label) && !roadIconUrl;
    const projectedMarker: ProjectedLinearPoi = {
      id: marker.id,
      label,
      left: size.width / 2 + (centerX - view.centerX) * scale,
      top: size.height / 2 + (centerZ - view.centerZ) * scale,
      endpointCount: getMapGeometryCoordinates(marker.geometry).length,
      accentColor: marker.accentColor,
      iconUrl: roadIconUrl,
      dynamicSymbol,
      roadKind,
      showCenter: Boolean(label || roadIconUrl || dynamicSymbol || symbolIcon),
      showTextLabel: Boolean(label) && !dynamicSymbol && !roadIconUrl,
      isVerticalLabel:
        Boolean(roadKind) && showTextLabel
          ? shouldUseVerticalMapRoadLabel(getMapGeometryCoordinates(marker.geometry), labelAnchor)
          : false,
      hideIcon: hideMarkerIcon,
      symbolIcon,
      endpoints,
    };

    if (
      projectedMarker.endpoints.length > 0 ||
      (projectedMarker.left >= -100 &&
        projectedMarker.left <= size.width + 100 &&
        projectedMarker.top >= -100 &&
        projectedMarker.top <= size.height + 100)
    ) {
      projected.push(projectedMarker);
    }
  }

  return projected;
}

function screenToWorld(
  x: number,
  y: number,
  view: MapView,
  size: ViewportSize,
): { x: number; z: number } {
  const scale = getScale(view.zoom);
  return {
    x: view.centerX + (x - size.width / 2) / scale,
    z: view.centerZ + (y - size.height / 2) / scale,
  };
}

function toCoordinatePair(point: { x: number; z: number }): [number, number] {
  return [point.x, point.z];
}

function buildScaleBarInfo(view: MapView, size: ViewportSize, t: Translate): ScaleBarInfo {
  const scale = getScale(view.zoom);
  const targetPixels = clamp(size.width * 0.18, 72, 140);
  const rawDistance = targetPixels / scale;
  const distance = chooseNiceScaleDistance(rawDistance);

  return {
    distance,
    pixelWidth: Math.max(36, distance * scale),
    label: formatScaleDistance(distance, t),
  };
}

function chooseNiceScaleDistance(rawDistance: number): number {
  if (!Number.isFinite(rawDistance) || rawDistance <= 0) {
    return 1;
  }

  const exponent = Math.floor(Math.log10(rawDistance));
  const candidates = [exponent - 1, exponent, exponent + 1].flatMap((power) => {
    const unit = 10 ** power;
    return [1, 2, 5, 10].map((base) => base * unit);
  });

  return candidates.reduce((best, candidate) =>
    Math.abs(candidate - rawDistance) < Math.abs(best - rawDistance) ? candidate : best,
  );
}

function formatScaleDistance(distance: number, t: Translate): string {
  if (distance >= 1000) {
    return t('map.hud.scale.kilometers', { value: formatCompactNumber(distance / 1000) });
  }

  return t('map.hud.scale.blocks', { value: formatCompactNumber(distance) });
}

function formatTransitLineTime(line: TransitOverviewLine, t: Translate): string {
  const first = line.firstLastBus?.first;
  const last = line.firstLastBus?.last;
  if (first || last) {
    return `${first ?? t('lineDetail.toBeAdded')}-${last ?? t('lineDetail.toBeAdded')}`;
  }

  return line.departureTimes?.length
    ? t('lineDetail.extra.departures', { count: line.departureTimes.length })
    : t('lineDetail.toBeAdded');
}

function fitMarkerToMapView(
  marker: CenterableMarker,
  current: MapView,
  size: ViewportSize,
  visibleRect: MapVisibleRect,
): MapView {
  const center = getMarkerCenter(marker);
  if (!center) {
    return current;
  }
  const coordinates = getMapGeometryCoordinates(marker.geometry);
  return fitCoordinatesToMapView(
    coordinates.length > 0 ? coordinates : [center],
    current,
    size,
    coordinates.length > 1 ? 120 : 0,
    visibleRect,
  );
}

/**
 * 2.5D 聚焦区域时，把视角中心从地面轮廓抬到体块高度的一半，
 * 让整个体块（含顶面）落在可视范围中心，而不是只有底面居中。
 */
function fitAreaMarkerToMapView(
  marker: CenterableMarker,
  current: MapView,
  size: ViewportSize,
  visibleRect: MapVisibleRect,
  options: { courtyardAreaIds: ReadonlySet<string>; perspectiveEnabled: boolean },
): MapView {
  const fitted = fitMarkerToMapView(marker, current, size, visibleRect);
  if (!options.perspectiveEnabled || options.courtyardAreaIds.has(marker.id)) {
    return fitted;
  }
  const geometry = marker.geometry;
  if (
    geometry.type !== 'Rectangle' &&
    geometry.type !== 'MultiRectangle' &&
    geometry.type !== 'Polygon' &&
    geometry.type !== 'MultiPolygon'
  ) {
    return fitted;
  }
  const shapeMarker = marker as ShapeMarker;
  const hasVolume = Boolean(marker.spatial?.volume);
  let maxHeightBlocks = 0;
  for (const set of getShapeGeometryCoordinateSets(geometry)) {
    if (!set.closed || set.role !== 'add' || set.ringIndex !== 0) continue;
    const explicit = getShapePerspectiveHeight(shapeMarker, set.shapeIndex);
    if (explicit > 0) {
      maxHeightBlocks = Math.max(maxHeightBlocks, explicit);
      continue;
    }
    if (hasVolume) continue;
    const footprint = getRingFootprintMetrics(set.coordinates);
    maxHeightBlocks = Math.max(
      maxHeightBlocks,
      getDefaultBuildingHeightBlocks(marker.categoryId, footprint.area, footprint.aspect, {
        forceBuilding: marker.spatial?.areaKind === 'building',
      }),
    );
  }
  const heightPx = resolveExtrusionHeightPx(maxHeightBlocks, getScale(fitted.zoom));
  if (heightPx <= 0) {
    return fitted;
  }
  return {
    ...fitted,
    centerZ: fitted.centerZ - (heightPx * 0.82 * 0.5) / getScale(fitted.zoom),
  };
}

function fitRouteDraftToMapView(
  draft: RoutePlanDraft,
  current: MapView,
  size: ViewportSize,
  visibleRect: MapVisibleRect,
): MapView {
  return fitCoordinatesToMapView(
    [draft.origin, draft.destination],
    current,
    size,
    120,
    visibleRect,
  );
}

// 规划路线取景：先按路线与 POI 中心点算出精确缩放，再把标签的屏幕宽度换算成
// 世界坐标追加到标记点右侧，保证文字标签也落在安全框内。
function fitRoutePlanToMapView(
  option: RoutePlanOption,
  semanticCoordinates: Array<[number, number]>,
  current: MapView,
  size: ViewportSize,
  visibleRect: MapVisibleRect,
): MapView {
  const coordinates = [...option.coordinates, ...semanticCoordinates];
  const baseFit = fitCoordinatesToMapView(
    coordinates,
    current,
    size,
    routePlanFitPadding,
    visibleRect,
    undefined,
    true,
  );
  const labelOverhang = routePlanLabelOverhang / getScale(baseFit.zoom);
  return fitCoordinatesToMapView(
    [
      ...coordinates,
      ...semanticCoordinates.map(([x, z]) => [x + labelOverhang, z] as [number, number]),
    ],
    current,
    size,
    routePlanFitPadding,
    visibleRect,
    undefined,
    true,
  );
}

function fitCoordinatesToMapView(
  coordinates: Array<[number, number]>,
  current: MapView,
  size: ViewportSize,
  padding: number,
  visibleRect: MapVisibleRect,
  maximumZoom?: number,
  exactZoom = false,
): MapView {
  if (coordinates.length === 0) {
    return current;
  }

  const bounds = getCoordinateBounds(coordinates);
  const effectiveRect = normalizeMapVisibleRect(visibleRect, size);
  const visibleSize = {
    width: effectiveRect.right - effectiveRect.left,
    height: effectiveRect.bottom - effectiveRect.top,
  };
  const fittedZoom = getZoomToFitCoordinates(
    coordinates,
    visibleSize,
    padding,
    current.zoom,
    exactZoom,
  );
  const zoom = maximumZoom === undefined ? fittedZoom : Math.min(fittedZoom, maximumZoom);
  const scale = getScale(zoom);
  const worldCenterX = (bounds.minX + bounds.maxX) / 2;
  const worldCenterZ = (bounds.minZ + bounds.maxZ) / 2;
  const visibleCenterX = (effectiveRect.left + effectiveRect.right) / 2;
  const visibleCenterY = (effectiveRect.top + effectiveRect.bottom) / 2;
  return {
    ...current,
    centerX: worldCenterX - (visibleCenterX - size.width / 2) / scale,
    centerZ: worldCenterZ - (visibleCenterY - size.height / 2) / scale,
    zoom,
  };
}

function zoomMapViewAroundScreenPoint(
  current: MapView,
  nextZoom: number,
  size: ViewportSize,
  screenX: number,
  screenY: number,
): MapView {
  if (size.width <= 0 || size.height <= 0 || nextZoom === current.zoom) {
    return current;
  }
  const anchor = screenToWorld(screenX, screenY, current, size);
  const nextScale = getScale(nextZoom);
  return {
    ...current,
    zoom: nextZoom,
    centerX: anchor.x - (screenX - size.width / 2) / nextScale,
    centerZ: anchor.z - (screenY - size.height / 2) / nextScale,
  };
}

function getZoomToFitCoordinates(
  coordinates: Array<[number, number]>,
  size: ViewportSize,
  padding: number,
  fallbackZoom: number,
  exactZoom = false,
): number {
  if (coordinates.length < 2 || size.width <= padding * 2 || size.height <= padding * 2) {
    return Math.max(fallbackZoom, 0);
  }

  const bounds = getCoordinateBounds(coordinates);
  const width = Math.max(1, bounds.maxX - bounds.minX);
  const height = Math.max(1, bounds.maxZ - bounds.minZ);
  const scale = Math.min((size.width - padding * 2) / width, (size.height - padding * 2) / height);
  const rawZoom = Math.log2(Math.max(scale, 2 ** mapDefaults.minZoom));
  // 普通取景向下取整到 2 的幂；折叠后的精确取景保留小数，避免留白过多导致画面偏小。
  return exactZoom ? clampZoom(Math.round(rawZoom * 100) / 100) : clampZoom(Math.floor(rawZoom));
}

function getCoordinateBounds(coordinates: Array<[number, number]>): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
} {
  return coordinates.reduce(
    (bounds, [x, z]) => ({
      minX: Math.min(bounds.minX, x),
      maxX: Math.max(bounds.maxX, x),
      minZ: Math.min(bounds.minZ, z),
      maxZ: Math.max(bounds.maxZ, z),
    }),
    {
      minX: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      minZ: Number.POSITIVE_INFINITY,
      maxZ: Number.NEGATIVE_INFINITY,
    },
  );
}

function getTraceBounds(points: Array<{ left: number; top: number }>): TraceBounds {
  return points.reduce(
    (current, point) => ({
      minLeft: Math.min(current.minLeft, point.left),
      maxLeft: Math.max(current.maxLeft, point.left),
      minTop: Math.min(current.minTop, point.top),
      maxTop: Math.max(current.maxTop, point.top),
    }),
    {
      minLeft: Number.POSITIVE_INFINITY,
      maxLeft: Number.NEGATIVE_INFINITY,
      minTop: Number.POSITIVE_INFINITY,
      maxTop: Number.NEGATIVE_INFINITY,
    },
  );
}

function getProjectedPathLength(points: Array<{ left: number; top: number }>): number {
  return points.reduce((total, point, index) => {
    const previous = points[index - 1];
    if (!previous) {
      return total;
    }

    return total + Math.hypot(point.left - previous.left, point.top - previous.top);
  }, 0);
}

function suppressOverlappedRoadTraces(traces: ProjectedRoadTrace[]): ProjectedRoadTrace[] {
  const hiddenIds = new Set<string>();

  for (let leftIndex = 0; leftIndex < traces.length; leftIndex += 1) {
    const left = traces[leftIndex];
    if (!left || left.roadKind === 'highway' || hiddenIds.has(left.id)) {
      continue;
    }

    for (let rightIndex = leftIndex + 1; rightIndex < traces.length; rightIndex += 1) {
      const right = traces[rightIndex];
      if (!right || right.roadKind === 'highway' || hiddenIds.has(right.id)) {
        continue;
      }

      if (!traceBoundsHaveLargeOverlap(left.bounds, right.bounds)) {
        continue;
      }

      hiddenIds.add(left.pathLength <= right.pathLength ? left.id : right.id);
    }
  }

  return traces.filter((trace) => !hiddenIds.has(trace.id));
}

function traceBoundsHaveLargeOverlap(left: TraceBounds, right: TraceBounds): boolean {
  const overlapWidth =
    Math.min(left.maxLeft, right.maxLeft) - Math.max(left.minLeft, right.minLeft);
  const overlapHeight = Math.min(left.maxTop, right.maxTop) - Math.max(left.minTop, right.minTop);
  if (overlapWidth <= 0 || overlapHeight <= 0) {
    return false;
  }

  const overlapArea = overlapWidth * overlapHeight;
  const leftArea = Math.max(1, (left.maxLeft - left.minLeft) * (left.maxTop - left.minTop));
  const rightArea = Math.max(1, (right.maxLeft - right.minLeft) * (right.maxTop - right.minTop));
  return overlapArea / Math.min(leftArea, rightArea) >= 0.58;
}

function formatCompactNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatMapCoordinate(value: number): string {
  return Math.round(value).toLocaleString('zh-CN');
}

function formatPlayerLocationTimestamp(value: string, locale: LocaleCode): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return value;
  }

  const intlLocale = locale === 'en' ? 'en-US' : locale === 'zh-Hant' ? 'zh-TW' : 'zh-CN';
  return new Intl.DateTimeFormat(intlLocale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function getScale(zoom: number): number {
  return 2 ** zoom;
}

function getPointerTargetMapMarkerId(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) {
    return undefined;
  }
  return target.closest<HTMLElement>('[data-map-marker-id]')?.dataset.mapMarkerId;
}

function getPinchPoints(
  pointers: Map<number, ActivePointer>,
): { left: GesturePoint; right: GesturePoint } | null {
  const points = Array.from(pointers.entries())
    .slice(0, 2)
    .map(([id, point]) => ({ id, ...point }));
  if (points.length < 2) {
    return null;
  }

  return {
    left: points[0],
    right: points[1],
  };
}

function getPointerDistance(left: ActivePointer, right: ActivePointer): number {
  return Math.hypot(right.x - left.x, right.y - left.y);
}

function getMidpoint(left: ActivePointer, right: ActivePointer): ActivePointer {
  return {
    x: (left.x + right.x) / 2,
    y: (left.y + right.y) / 2,
  };
}

function clampZoom(zoom: number): number {
  return Math.max(mapDefaults.minZoom, Math.min(mapDefaults.maxZoom, zoom));
}

function getTileZoom(zoom: number): number {
  return Math.max(mapDefaults.minZoom, Math.min(mapDefaults.maxZoom, Math.round(zoom)));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function getTileBaseUrl(tileTemplate: string): string {
  const index = tileTemplate.indexOf('tiles/');
  if (index >= 0) {
    return tileTemplate.slice(0, index);
  }

  return '';
}

function toMarkerIconUrl(fileName: string, baseUrl: string): string {
  if (/^https?:\/\//i.test(fileName)) {
    return fileName;
  }

  if (fileName.startsWith('/')) {
    return appPath(fileName);
  }

  if (!baseUrl) {
    return fileName;
  }

  return new URL(fileName.replace(/^\/+/, ''), baseUrl).toString();
}

function formatPoint([x, z]: [number, number]): string {
  return `${Math.round(x)}, ${Math.round(z)}`;
}

function formatShareCoordinate([x, z]: [number, number]): string {
  return `${roundCoordinateForParam(x)}, ${roundCoordinateForParam(z)}`;
}

function getMarkerCenter(marker: CenterableMarker): [number, number] | undefined {
  if (marker.geometry.type === 'Point') {
    return marker.geometry.coordinates;
  }

  const coordinates = getMapGeometryCoordinates(marker.geometry);
  if (coordinates.length === 0) {
    return undefined;
  }
  const bounds = getCoordinateBounds(coordinates);
  return [(bounds.minX + bounds.maxX) / 2, (bounds.minZ + bounds.maxZ) / 2];
}

/**
 * 道路走向：只有真正乱序的坐标才需要按最近邻重排。
 * 新建的线性道路（LineString）按录入顺序保存；旧道路分类散点也会在接口侧预先排序，
 * 这两类数据再排一次会被重新选起点、把走向打乱甚至反向，因此只在重排后明显更短时才采用。
 */
function getRoadTraceCoordinates(marker: { geometry: MapGeometry }): Array<[number, number]> {
  if (isPoiLineGeometry(marker.geometry)) {
    return (
      getPoiLineShapes(marker.geometry)
        .map((shape) => getPoiLineShapeClosedCoordinates(shape.coordinates, shape.meta))
        .sort((a, b) => getCoordinateChainDistance(b) - getCoordinateChainDistance(a))[0] ?? []
    );
  }
  const coordinates = getMapGeometryCoordinates(marker.geometry);
  if (coordinates.length < 3) {
    return coordinates;
  }
  const ordered = orderRoadTracePoints(coordinates);
  const orderedDistance = getCoordinateChainDistance(ordered);
  return orderedDistance < getCoordinateChainDistance(coordinates) * 0.98 ? ordered : coordinates;
}

/** 道路渲染用的子形状：新建线性几何逐条输出；旧 MultiPoint 道路点组仍按一条线处理。 */
function getRoadTraceCoordinateSets(
  marker: EndpointGroupMarker,
): Array<{ coordinates: Array<[number, number]>; isLoop: boolean }> {
  if (marker.geometry.type === 'MultiPoint') {
    const coordinates = getRoadTraceCoordinates(marker);
    const first = coordinates[0];
    const last = coordinates[coordinates.length - 1];
    return [
      {
        coordinates,
        isLoop: Boolean(first && last && first[0] === last[0] && first[1] === last[1]),
      },
    ];
  }
  if (isPoiLineGeometry(marker.geometry)) {
    return getPoiLineShapes(marker.geometry, marker.spatial).map((shape) => ({
      coordinates: shape.coordinates,
      isLoop: shape.isLoop,
    }));
  }
  return [];
}

/**
 * 线性 POI 使用有序折线：道路端点组按道路走向排序，线路直接使用站点顺序。
 */
function getLinearMarkerChain(marker: CenterableMarker): Array<[number, number]> {
  if (marker.geometry.type === 'MultiLineString') {
    return getRoadTraceCoordinates(marker);
  }
  const coordinates = getMapGeometryCoordinates(marker.geometry);
  if (coordinates.length < 2) {
    return coordinates;
  }

  return isRoadEndpointGroupMarker(marker) ? getRoadTraceCoordinates(marker) : coordinates;
}

function findNearestChainEndpoint(
  point: [number, number],
  chain: Array<[number, number]>,
): [number, number] | undefined {
  if (chain.length === 0) {
    return undefined;
  }
  const start = chain[0]!;
  const end = chain[chain.length - 1]!;
  return getCoordinateDistance(point, start) <= getCoordinateDistance(point, end) ? start : end;
}

function sliceCoordinateChainByMileage(
  chain: Array<[number, number]>,
  startMileage: number,
  endMileage: number,
): Array<[number, number]> {
  if (chain.length < 2) {
    return [];
  }

  const total = getCoordinateChainDistance(chain);
  const start = Math.max(0, Math.min(startMileage, total));
  const end = Math.max(0, Math.min(endMileage, total));
  if (end - start < 0.01) {
    return [];
  }

  const result: Array<[number, number]> = [];
  let traveled = 0;
  for (let index = 1; index < chain.length; index += 1) {
    const from = chain[index - 1]!;
    const to = chain[index]!;
    const segmentLength = getCoordinateDistance(from, to);
    const segmentStart = traveled;
    const segmentEnd = traveled + segmentLength;
    traveled = segmentEnd;

    if (segmentEnd < start) {
      continue;
    }
    if (segmentStart > end) {
      break;
    }

    if (result.length === 0) {
      const ratio = segmentLength === 0 ? 0 : Math.max(0, (start - segmentStart) / segmentLength);
      result.push([from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio]);
    }

    if (segmentEnd <= end) {
      result.push(to);
    } else {
      const ratio = segmentLength === 0 ? 0 : (end - segmentStart) / segmentLength;
      result.push([from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio]);
      break;
    }
  }

  return dedupeConsecutiveCoordinates(result);
}

function getMapGeometryCoordinates(geometry: MapGeometry): Array<[number, number]> {
  if (geometry.type === 'Point') {
    return [geometry.coordinates];
  }
  if (geometry.type === 'MultiPoint' || geometry.type === 'LineString') {
    return geometry.coordinates;
  }
  if (geometry.type === 'MultiLineString') {
    return geometry.coordinates.flat();
  }
  if (geometry.type === 'Rectangle') {
    return rectangleBoundsToMapCoordinates(geometry.bounds);
  }
  if (geometry.type === 'MultiRectangle') {
    return geometry.rectangles.flatMap(rectangleBoundsToMapCoordinates);
  }
  if (geometry.type === 'Polygon') {
    return geometry.coordinates.flat();
  }
  return geometry.coordinates.flat(2);
}

function isMarkerInsideRegion(marker: CenterableMarker, region: RegionGeometry): boolean {
  const center = getMarkerCenter(marker);
  return center ? isCoordinateInsideRegion(center, region) : false;
}

function isCoordinateInsideRegion(coordinate: [number, number], region: RegionGeometry): boolean {
  if (region.type === 'Rectangle') {
    return isCoordinateInsideRectangle(coordinate, region.bounds);
  }
  if (region.type === 'MultiRectangle') {
    return region.rectangles.some((bounds) => isCoordinateInsideRectangle(coordinate, bounds));
  }
  if (region.type === 'Polygon') {
    return isCoordinateInsidePolygon(coordinate, region.coordinates);
  }
  return region.coordinates.some((polygon) => isCoordinateInsidePolygon(coordinate, polygon));
}

function isCoordinateInsideRectangle(
  [x, z]: [number, number],
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number },
): boolean {
  return x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ;
}

function isCoordinateInsidePolygon(
  coordinate: [number, number],
  rings: Array<Array<[number, number]>>,
): boolean {
  let inside = false;
  for (const ring of rings) {
    if (isCoordinateOnRingBoundary(coordinate, ring)) {
      return true;
    }
    if (isCoordinateInsideRing(coordinate, ring)) {
      inside = !inside;
    }
  }
  return inside;
}

function isCoordinateOnRingBoundary(
  coordinate: [number, number],
  ring: Array<[number, number]>,
): boolean {
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const start = ring[previous];
    const end = ring[index];
    if (start && end && isCoordinateOnSegment(coordinate, start, end)) {
      return true;
    }
  }
  return false;
}

function isCoordinateOnSegment(
  [x, z]: [number, number],
  [startX, startZ]: [number, number],
  [endX, endZ]: [number, number],
): boolean {
  const cross = (x - startX) * (endZ - startZ) - (z - startZ) * (endX - startX);
  if (Math.abs(cross) > 1e-9) {
    return false;
  }
  return (
    x >= Math.min(startX, endX) &&
    x <= Math.max(startX, endX) &&
    z >= Math.min(startZ, endZ) &&
    z <= Math.max(startZ, endZ)
  );
}

function isCoordinateInsideRing([x, z]: [number, number], ring: Array<[number, number]>): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const currentPoint = ring[index];
    const previousPoint = ring[previous];
    if (!currentPoint || !previousPoint) {
      continue;
    }
    const intersects =
      currentPoint[1] > z !== previousPoint[1] > z &&
      x <
        ((previousPoint[0] - currentPoint[0]) * (z - currentPoint[1])) /
          (previousPoint[1] - currentPoint[1]) +
          currentPoint[0];
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

function rectangleBoundsToMapCoordinates(bounds: {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}): Array<[number, number]> {
  return [
    [bounds.minX, bounds.minZ],
    [bounds.maxX, bounds.minZ],
    [bounds.maxX, bounds.maxZ],
    [bounds.minX, bounds.maxZ],
    [bounds.minX, bounds.minZ],
  ];
}

function getLinearMarkerLabelAnchor(
  marker: EndpointGroupMarker | TransitLineMarker,
  view: MapView,
  size: ViewportSize,
): [number, number] | undefined {
  const coordinates = getMapGeometryCoordinates(marker.geometry);
  if (coordinates.length === 0) {
    return undefined;
  }

  if (coordinates.length === 1) {
    return coordinates[0];
  }

  if (marker.geometry.type === 'MultiLineString') {
    const visible = getPoiLineShapes(marker.geometry)
      .map((shape) =>
        getVisiblePolylineCoordinates(
          getPoiLineShapeClosedCoordinates(shape.coordinates, shape.meta),
          view,
          size,
        ),
      )
      .sort((a, b) => getCoordinateChainDistance(b) - getCoordinateChainDistance(a))[0];
    if (visible?.length) return getPolylineMidpoint(visible);
  }
  const orderedCoordinates = isTransitLineMarker(marker)
    ? marker.geometry.coordinates
    : getRoadTraceCoordinates(marker);

  return (
    getPolylineMidpoint(getVisiblePolylineCoordinates(orderedCoordinates, view, size)) ??
    getPolylineMidpoint(orderedCoordinates)
  );
}

interface WorldBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function getVisiblePolylineCoordinates(
  coordinates: Array<[number, number]>,
  view: MapView,
  size: ViewportSize,
): Array<[number, number]> {
  if (coordinates.length < 2) {
    return coordinates;
  }

  const bounds = getViewportWorldBounds(view, size, 96);
  const visibleCoordinates: Array<[number, number]> = [];
  for (let index = 1; index < coordinates.length; index += 1) {
    const from = coordinates[index - 1];
    const to = coordinates[index];
    const clipped = clipSegmentToWorldBounds(from, to, bounds);
    if (!clipped) {
      continue;
    }

    appendCoordinate(visibleCoordinates, clipped[0]);
    appendCoordinate(visibleCoordinates, clipped[1]);
  }

  return visibleCoordinates;
}

function getViewportWorldBounds(
  view: MapView,
  size: ViewportSize,
  paddingPixels: number,
): WorldBounds {
  const scale = getScale(view.zoom);
  const padding = paddingPixels / scale;
  const halfWidth = size.width / 2 / scale;
  const halfHeight = size.height / 2 / scale;
  return {
    minX: view.centerX - halfWidth - padding,
    maxX: view.centerX + halfWidth + padding,
    minZ: view.centerZ - halfHeight - padding,
    maxZ: view.centerZ + halfHeight + padding,
  };
}

function clipSegmentToWorldBounds(
  from: [number, number],
  to: [number, number],
  bounds: WorldBounds,
): [[number, number], [number, number]] | null {
  const deltaX = to[0] - from[0];
  const deltaZ = to[1] - from[1];
  let startRatio = 0;
  let endRatio = 1;

  const edges: Array<[number, number]> = [
    [-deltaX, from[0] - bounds.minX],
    [deltaX, bounds.maxX - from[0]],
    [-deltaZ, from[1] - bounds.minZ],
    [deltaZ, bounds.maxZ - from[1]],
  ];

  for (const [edgeDelta, edgeDistance] of edges) {
    if (edgeDelta === 0) {
      if (edgeDistance < 0) {
        return null;
      }
      continue;
    }

    const ratio = edgeDistance / edgeDelta;
    if (edgeDelta < 0) {
      startRatio = Math.max(startRatio, ratio);
    } else {
      endRatio = Math.min(endRatio, ratio);
    }

    if (startRatio > endRatio) {
      return null;
    }
  }

  return [interpolateCoordinate(from, to, startRatio), interpolateCoordinate(from, to, endRatio)];
}

function interpolateCoordinate(
  from: [number, number],
  to: [number, number],
  ratio: number,
): [number, number] {
  return [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio];
}

function appendCoordinate(target: Array<[number, number]>, coordinate: [number, number]) {
  const previous = target.at(-1);
  if (previous && squaredDistance(previous, coordinate) < 0.000001) {
    return;
  }

  target.push(coordinate);
}

function getPolylineMidpoint(coordinates: Array<[number, number]>): [number, number] | undefined {
  if (coordinates.length === 0) {
    return undefined;
  }

  if (coordinates.length === 1) {
    return coordinates[0];
  }

  const segments = coordinates.slice(1).map((coordinate, index) => {
    const previous = coordinates[index] ?? coordinate;
    return {
      from: previous,
      to: coordinate,
      length: Math.sqrt(squaredDistance(previous, coordinate)),
    };
  });
  const totalLength = segments.reduce((total, segment) => total + segment.length, 0);

  if (totalLength <= 0) {
    return coordinates[0];
  }

  let remaining = totalLength / 2;
  for (const segment of segments) {
    if (remaining <= segment.length) {
      const ratio = segment.length === 0 ? 0 : remaining / segment.length;
      return [
        segment.from[0] + (segment.to[0] - segment.from[0]) * ratio,
        segment.from[1] + (segment.to[1] - segment.from[1]) * ratio,
      ];
    }

    remaining -= segment.length;
  }

  return coordinates.at(-1);
}

function getMarkerDistanceToMapCenter(marker: CenterableMarker, view: MapView): number {
  return getMarkerDistanceToCoordinates(marker, [view.centerX, view.centerZ]);
}

function getMarkerDistanceToCoordinates(
  marker: CenterableMarker,
  coordinates: [number, number],
): number {
  const center = getMarkerCenter(marker);
  if (!center) {
    return Number.POSITIVE_INFINITY;
  }

  return squaredDistance(center, coordinates);
}

function PoiOperationsMessageList({
  items,
  loading,
  t,
}: Readonly<{
  items: OperationsFeedItem[];
  loading: boolean;
  t: Translate;
}>) {
  if (loading) {
    return <p className="muted map-poi-operations-status">{t('map.poi.operationsLoading')}</p>;
  }

  if (items.length === 0) {
    return <p className="muted map-poi-operations-status">{t('map.poi.operationsEmpty')}</p>;
  }

  return (
    <div className="map-poi-operations-list" aria-label={t('map.poi.operations')}>
      {items.map((item) => (
        <a href={appPath(`/operations/${encodeURIComponent(item.id)}`)} key={item.id}>
          <span className="material-symbols-outlined" aria-hidden="true">
            campaign
          </span>
          <span>
            <small>{[item.categoryId, item.displayDate].filter(Boolean).join(' · ')}</small>
            <strong>{item.title}</strong>
            {item.excerpt ? <span>{item.excerpt}</span> : null}
          </span>
          <span className="material-symbols-outlined" aria-hidden="true">
            chevron_right
          </span>
        </a>
      ))}
    </div>
  );
}

function formatGeometryDetail(marker: CenterableMarker, t: Translate): string {
  if (isPointFamilyMarker(marker)) {
    return t('map.geometry.pointMarker');
  }

  if (marker.categoryId === 'transit-line' && marker.geometry.type === 'MultiPoint') {
    return t('map.geometry.transitLineObject', {
      count: marker.geometry.coordinates.length,
    });
  }

  if (marker.geometry.type === 'LineString') {
    return t('map.geometry.lineString', { count: marker.geometry.coordinates.length });
  }

  if (marker.geometry.type === 'MultiLineString') {
    return t('map.geometry.linearObject', {
      count: getMapGeometryCoordinates(marker.geometry).length,
    });
  }

  if (
    marker.geometry.type === 'Rectangle' ||
    marker.geometry.type === 'MultiRectangle' ||
    marker.geometry.type === 'Polygon' ||
    marker.geometry.type === 'MultiPolygon'
  ) {
    return t('map.geometry.region', {
      count: getMapGeometryCoordinates(marker.geometry).length,
    });
  }

  return t('map.geometry.linearObject', {
    count: marker.geometry.coordinates.length,
  });
}

function formatMarkerDetail(marker: SidebarMarker, t: Translate): string {
  if (marker.description) {
    return marker.description;
  }

  if (marker.geometry.type === 'Point') {
    return formatPoint(marker.geometry.coordinates);
  }

  if (marker.categoryId === 'transit-line' && marker.geometry.type === 'MultiPoint') {
    return marker.geometry.coordinates.length > 0
      ? t('map.geometry.transitLineDetail', {
          count: marker.geometry.coordinates.length,
        })
      : t('map.geometry.transitLinePending');
  }

  if (marker.geometry.type !== 'MultiPoint' || isPointFamilyMarker(marker)) {
    return formatGeometryDetail(marker, t);
  }

  return t('map.geometry.roadEndpointCount', {
    count: marker.geometry.coordinates.length,
  });
}

function formatMarkerListDistanceDetail(
  marker: SidebarMarker,
  reference: {
    coordinates: [number, number];
    secondaryPoiIndex: ReadonlyMap<string, SecondaryPoiLink[]>;
    t: Translate;
  },
): string {
  const center = getMarkerCenter(marker);
  if (!center) {
    return formatGeometryDetail(marker, reference.t);
  }

  if (
    isPoiLineGeometry(marker.geometry) ||
    (marker.geometry.type === 'MultiPoint' && !isPointFamilyMarker(marker))
  ) {
    const length =
      marker.geometry.type === 'MultiPoint'
        ? getCoordinateChainDistance(getRoadTraceCoordinates(marker))
        : getPoiLineShapes(marker.geometry).reduce(
            (sum, shape) =>
              sum +
              getCoordinateChainDistance(
                getPoiLineShapeClosedCoordinates(shape.coordinates, shape.meta),
              ),
            0,
          );
    return reference.t('map.markerList.fullLength', {
      distance: formatRoutePlanDistance(length, reference.t),
    });
  }

  if (marker.geometry.type !== 'Point') {
    const nearestAccessDistance = (reference.secondaryPoiIndex.get(marker.id) ?? [])
      .filter(isRouteAccessSecondaryPoi)
      .flatMap((link) => {
        const accessCenter = getMarkerCenter(link.marker);
        return accessCenter ? [getCoordinateDistance(accessCenter, reference.coordinates)] : [];
      })
      .sort((left, right) => left - right)[0];
    return formatRoutePlanDistance(
      nearestAccessDistance ?? getCoordinateDistance(center, reference.coordinates),
      reference.t,
    );
  }

  return formatRoutePlanDistance(getCoordinateDistance(center, reference.coordinates), reference.t);
}

function dedupeMarkersById<T extends { id: string }>(markers: T[]): T[] {
  const seen = new Set<string>();
  const deduped: T[] = [];

  for (const marker of markers) {
    if (seen.has(marker.id)) {
      continue;
    }

    seen.add(marker.id);
    deduped.push(marker);
  }

  return deduped;
}
