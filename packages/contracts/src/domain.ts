export type ISODateTimeString = string;
export type YctProfileId = string;

export type AccentTone = 'teal' | 'red' | 'gray';
export type ColorSchemePreference = 'light' | 'dark' | 'system';
export type AccentPreferenceMode = 'follow_ldpass' | 'custom';
export type LocaleCode = 'zh-CN' | 'zh-Hant' | 'en';
export type LocalePreference = LocaleCode | 'system';
export type LocalizedLabelMap = Partial<Record<Exclude<LocaleCode, 'zh-CN'>, string>>;
export type TranslatableEntityKind = 'map_marker' | 'transit_line' | 'transit_station';

export interface EntityTranslationRecord {
  entityKind: TranslatableEntityKind;
  entityId: string;
  sourceText: string;
  localizedLabels: LocalizedLabelMap;
  roadSignPinyin?: string;
  materialLineNumber?: string;
  updatedBy: string;
  updatedAt: ISODateTimeString;
}

export type TransportMode =
  'metro' | 'tram' | 'bus' | 'coach' | 'ferry' | 'railway' | 'walk' | 'custom';
export type FareTransportMode = TransportMode | 'taxi';

export type TransitFareQuoteStatus = 'exact' | 'estimated' | 'partial' | 'unavailable';

export type TransitFareRule =
  | 'bus_default_flat'
  | 'bus_configured'
  | 'rail_distance'
  | 'coach_configured'
  | 'ferry_flat'
  | 'taxi_metered'
  | 'configured'
  | 'unconfigured';

export interface TransitFareBreakdownItem {
  modes: FareTransportMode[];
  lineIds: string[];
  lineNames: string[];
  rule: TransitFareRule;
  status: Exclude<TransitFareQuoteStatus, 'partial'>;
  amount?: number;
  distanceKilometers?: number;
  sourceText?: string;
}

export interface TransitFareQuote {
  currency: 'CNY';
  status: TransitFareQuoteStatus;
  totalAmount?: number;
  knownSubtotal: number;
  breakdown: TransitFareBreakdownItem[];
}

export type ContentStatus =
  'draft' | 'pending_review' | 'approved' | 'scheduled' | 'published' | 'rejected' | 'archived';

export type ContentRevisionStatus =
  'draft' | 'pending_review' | 'approved' | 'rejected' | 'published' | 'archived';

export type ContentAssetStatus = 'pending_review' | 'approved' | 'rejected' | 'archived';
export type ContentAssetKind = 'image' | 'attachment';
export type ContentPublishMode = 'immediate' | 'scheduled';
export type OperationsStrongReminderSourceKind = 'manual' | 'content' | 'service_notice';
export type OperationsStrongReminderTone =
  | 'primary'
  | 'metro'
  | 'bus'
  | 'coach'
  | 'tram'
  | 'ferry'
  | 'flight'
  | 'railway'
  | 'custom'
  | 'warning'
  | 'danger';

export interface ContentSummary {
  id: string;
  title: string;
  categoryId: string;
  status: ContentStatus;
  publishedAt?: ISODateTimeString;
  coverImageUrl?: string;
  excerpt?: string;
}

export interface ContentRevision {
  id: string;
  contentId: string;
  title: string;
  categoryId: string;
  markdown: string;
  status: ContentRevisionStatus;
  assetIds: string[];
  submittedBy?: string;
  submittedAt?: ISODateTimeString;
  reviewedBy?: string;
  reviewedAt?: ISODateTimeString;
  reviewReason?: string;
  scheduledAt?: ISODateTimeString;
  publishedAt?: ISODateTimeString;
}

export interface ContentAsset {
  id: string;
  contentId?: string;
  revisionId?: string;
  kind: ContentAssetKind;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  sourceUrl?: string;
  status: ContentAssetStatus;
  uploadedBy: string;
  uploadedAt: ISODateTimeString;
  reviewedBy?: string;
  reviewedAt?: ISODateTimeString;
  reviewReason?: string;
}

export interface OperationsStrongReminderRule {
  id: string;
  sourceKind: OperationsStrongReminderSourceKind;
  enabled: boolean;
  sortOrder: number;
  tone?: OperationsStrongReminderTone;
  label?: string;
  title?: string;
  summary?: string;
  href?: string;
  contentId?: string;
  startsAt?: ISODateTimeString;
  endsAt?: ISODateTimeString;
  createdAt?: ISODateTimeString;
  updatedAt?: ISODateTimeString;
  updatedBy?: string;
}

export type ReviewDecision = 'approved' | 'rejected';

/**
 * 多形状区域的布尔角色：
 * - `add`：正向图形，参与合并；
 * - `subtract`：负向图形，从正向图形中减去。
 * 未填写时按 `add` 处理，兼容历史数据。
 */
export type MapShapeRole = 'add' | 'subtract';

/**
 * 区域 POI 的显式渲染类型：院落保持平面与语义色，楼栋参与 2.5D/3D 挤出。
 * 缺省时按类目、子区域数量和 spatial.volume 启发式判断。
 */
export type MapAreaKind = 'courtyard' | 'building';

/**
 * 线性子形状的道路角色。它是同一个 POI 内部线子形状的分类，
 * 不涉及 POI 分类、图标或语义色；缺省按主路处理。
 */
export type MapRoadRole = 'main' | 'auxiliary' | 'ramp';

/**
 * 线性子形状的属性。LineString 用一个对象（对应第 0 个子形状），
 * MultiLineString 用与 coordinates 一一对应的数组。
 */
export interface MapLineShapeMeta {
  /** 稳定子线 ID，供长期关系绑定使用；旧数据缺省时读取端不得依赖数组下标跨编辑保存。 */
  id?: string;
  /** 未填写时沿用 POI 级 spatial.direction（旧数据兼容）。 */
  direction?: MapNetworkDirection;
  /** true 表示隐式补上“末点 → 首点”的闭合段；不重复保存首点。 */
  isLoop?: boolean;
  /** 未填写时按 main（主路）处理。 */
  roadRole?: MapRoadRole;
  /** 可选法定限速值（km/h），仅用于道路管理和出租车估时，不决定道路连通。 */
  speedLimitKmh?: number;
}

export type MapGeometry =
  | { type: 'Point'; coordinates: [number, number] }
  | { type: 'MultiPoint'; coordinates: Array<[number, number]> }
  | { type: 'LineString'; coordinates: Array<[number, number]>; shapeMeta?: MapLineShapeMeta }
  | {
      type: 'MultiLineString';
      coordinates: Array<Array<[number, number]>>;
      shapeMeta?: MapLineShapeMeta[];
    }
  | { type: 'Rectangle'; bounds: RectangleBounds }
  | { type: 'MultiRectangle'; rectangles: RectangleBounds[]; shapeRoles?: MapShapeRole[] }
  | { type: 'Polygon'; coordinates: Array<Array<[number, number]>> }
  | {
      type: 'MultiPolygon';
      coordinates: Array<Array<Array<[number, number]>>>;
      shapeRoles?: MapShapeRole[];
    };

export interface WorldPosition {
  worldId: string;
  x: number;
  z: number;
  y?: number;
}

export type MapNetworkDirection = 'both' | 'forward' | 'reverse';
export type MapNetworkKind = 'road' | 'pedestrian';
export type MapVerticalConnectorKind = 'ramp' | 'stairs' | 'escalator' | 'elevator';
export type MapTravelMode = 'walk' | 'taxi' | 'bus' | 'coach';
export type MapTraversalBarrierKind = 'blocked_area';

export interface MapTraversalBarrier {
  kind: MapTraversalBarrierKind;
  /** 未指定时阻断所有非显式路网/交通线路的直接穿越。 */
  blockedModes?: MapTravelMode[];
}

export interface MapStyleBinding {
  fillColor?: string;
  fillOpacity?: number;
  strokeColor?: string;
  strokeOpacity?: number;
  lineColorTransitLineIds?: string[];
}

export interface MapDynamicSymbol {
  kind: 'metro_exit' | 'road_ref' | 'highway_ref';
  ref: string;
  variant?: string;
  backgroundColor?: string;
  textColor?: string;
}

export type MapVolumeGeometry =
  | {
      type: 'ExtrudedRectangle';
      bounds: RectangleBounds;
      minY: number;
      maxY: number;
    }
  | {
      type: 'MultiExtrudedRectangle';
      volumes: Array<{ bounds: RectangleBounds; minY: number; maxY: number }>;
    }
  | {
      type: 'ExtrudedPolygon';
      coordinates: Array<Array<[number, number]>>;
      minY: number;
      maxY: number;
    }
  | {
      type: 'MultiExtrudedPolygon';
      volumes: Array<{
        coordinates: Array<Array<[number, number]>>;
        minY: number;
        maxY: number;
      }>;
    };

export interface MapMarkerSpatialMetadata {
  worldId?: string;
  defaultY?: number;
  /** 与二维几何展开后的坐标顺序一致；空值继承 defaultY 或地图默认 Y。 */
  coordinateY?: Array<number | null>;
  networkKind?: MapNetworkKind;
  direction?: MapNetworkDirection;
  allowedModes?: MapTravelMode[];
  verticalConnectorKind?: MapVerticalConnectorKind;
  accessible?: boolean;
  traversalBarrier?: MapTraversalBarrier;
  style?: MapStyleBinding;
  /** 显式区域类型；覆盖“场地类目 / 嵌套子区域 / volume”启发式。 */
  areaKind?: MapAreaKind;
  volume?: MapVolumeGeometry;
  dynamicSymbol?: MapDynamicSymbol;
  /** 为 true 时地图只渲染居中的名称标签，不绘制图标或标记符号。 */
  hideMarkerIcon?: boolean;
  parentPlaceId?: string;
  stationId?: string;
  ref?: string;
}

export type AdministrativeAreaLevel =
  'country' | 'province' | 'prefecture' | 'county' | 'township' | 'custom';

export type AdministrativeAreaStatus = 'draft' | 'published' | 'archived';

export const ADMINISTRATIVE_AREA_DEFAULT_MAX_ZOOM = 0;

export interface AdministrativeArea {
  id: string;
  code: string;
  name: string;
  level: AdministrativeAreaLevel;
  parentAreaId?: string;
  /** 仅允许 Rectangle、MultiRectangle、Polygon 或 MultiPolygon。 */
  boundary: MapGeometry;
  /** 绑定后标签跟随该 POI 的代表位置；未绑定时自动放在区域内靠近几何中心的位置。 */
  labelPositionPoiId?: string;
  /** @deprecated 兼容旧行政区划固定标签坐标，新数据应使用自动位置或 labelPositionPoiId。 */
  labelPosition?: [number, number];
  style?: MapStyleBinding;
  minZoom?: number;
  maxZoom?: number;
  status: AdministrativeAreaStatus;
  createdAt: ISODateTimeString;
  createdBy: string;
  updatedAt: ISODateTimeString;
  updatedBy: string;
  publishedAt?: ISODateTimeString;
  archivedAt?: ISODateTimeString;
}

export interface RectangleBounds {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export type TaxiLongDistanceSurchargeScope = 'excess_distance' | 'whole_metered_fare';

export interface TaxiFareProfile {
  baseFareCents: number;
  baseDistanceMeters: number;
  incrementDistanceMeters: number;
  incrementFareCents: number;
  longDistanceThresholdMeters: number;
  longDistanceSurchargePermille: number;
  longDistanceSurchargeScope: TaxiLongDistanceSurchargeScope;
}

export interface RailDistanceFareBand {
  maximumDistanceMeters: number;
  fareCents: number;
}

export interface TransitFareProfile {
  busDefaultFareCents: number;
  ferryDefaultFareCents: number;
  railDistanceBands: RailDistanceFareBand[];
}

export interface RoadTimingProfile {
  defaultBusSpeedKmh: number;
  junctionSnapTolerance: number;
  taxiJunctionDelaySeconds: number;
  busJunctionDelaySeconds: number;
}

export type MapDirectionSignKind =
  'place_direction' | 'exit_direction' | 'road_guide' | 'bus_stop' | 'traffic_signal';
export type MapSignageModuleId = 'LDSign' | 'LDSignal';
export interface MapSignageModuleProvenance {
  moduleId: MapSignageModuleId;
  moduleVersion: string;
  sourceRecordId: string;
  repositoryUrl: string;
  licenseName: string;
  licenseUrl: string;
  attribution: string;
  rightsConfirmed: true;
}

/** Only visible text from a known layout. Missing fields do not imply a traffic restriction. */
export interface MapGuideSemantics {
  straight?: string;
  left?: string;
  right?: string;
  crossRoads?: string[];
  deadEnds?: Array<'straight' | 'left' | 'right'>;
  restrictedRoad?: string;
  roadName?: string;
  backRoadName?: string;
}

/** Normalized static facility identity. Never a live signal phase or a routing constraint. */
export type MapSignageModuleSource = MapSignageModuleProvenance &
  (
    | {
        moduleId: 'LDSign';
        type: 'guide';
        templateId: string;
        depth: number;
        semantics?: MapGuideSemantics;
      }
    | {
        moduleId: 'LDSign';
        type: 'bus';
        station: string;
        intercity: boolean;
        services: Array<{ routeKey: string; stopIndex: number; origin: boolean }>;
      }
    | { moduleId: 'LDSignal'; type: 'signal'; blockId: string; channel?: string; pole?: number }
  );
export type MapSignageRecordStatus = 'draft' | 'published' | 'archived';
export type MapSignageMountKind = 'wall' | 'pole' | 'cantilever' | 'gantry' | 'unknown';
export type MapRoadLaneMovement =
  'left' | 'straight' | 'right' | 'uturn' | 'merge_left' | 'merge_right';

export interface MapDirectionSignAsset {
  id: string;
  title: string;
  kind: MapDirectionSignKind;
  imageUrl: string;
  pixelWidth: number;
  pixelHeight: number;
  sha256: string;
  status: MapSignageRecordStatus;
  createdAt: ISODateTimeString;
  createdBy: string;
  updatedAt: ISODateTimeString;
  updatedBy: string;
}

export interface MapDirectionSignPlacement {
  id: string;
  title: string;
  assetId: string;
  /** Optional independently composed rear face; never mirror the front. */
  backAssetId?: string;
  source?: MapSignageModuleSource;
  worldId: string;
  x: number;
  z: number;
  /** Minecraft absolute Y for the plate center. */
  y: number;
  /** Local ground Y used to convert Minecraft altitude into map-scene elevation. */
  groundY: number;
  /** Bearing of the plate's outward normal, clockwise from north (-Z). */
  yawDegrees: number;
  widthBlocks: number;
  heightBlocks: number;
  mountKind: MapSignageMountKind;
  markerId?: string;
  junctionId?: string;
  approachId?: string;
  status: MapSignageRecordStatus;
  createdAt: ISODateTimeString;
  createdBy: string;
  updatedAt: ISODateTimeString;
  updatedBy: string;
}

export interface MapRoadLaneDefinition {
  id: string;
  /** Movement options painted on one lane, ordered from the driver's left to right. */
  movements: MapRoadLaneMovement[];
  destinationLabels?: string[];
}

export interface MapJunctionApproach {
  id: string;
  roadMarkerId: string;
  roadShapeId?: string;
  /** Heading of incoming traffic toward the junction, in degrees clockwise from north. */
  headingDegrees: number;
  /** An unsurveyed approach can bind facilities without inventing a default travel lane. */
  lanesPending?: boolean;
  lanes: MapRoadLaneDefinition[];
}

export interface MapRoadJunction {
  id: string;
  title: string;
  worldId: string;
  x: number;
  z: number;
  /** Absolute road surface Y. Uncalibrated legacy junctions are display-only. */
  groundY?: number;
  approaches: MapJunctionApproach[];
  status: MapSignageRecordStatus;
  createdAt: ISODateTimeString;
  createdBy: string;
  updatedAt: ISODateTimeString;
  updatedBy: string;
}

export interface MapSignageSnapshot {
  revision: number;
  updatedAt?: ISODateTimeString;
  updatedBy?: string;
  assets: MapDirectionSignAsset[];
  placements: MapDirectionSignPlacement[];
  junctions: MapRoadJunction[];
}

/** Public map rendering must not expose administrator account identifiers. */
export interface PublicMapSignageSnapshot {
  revision: number;
  updatedAt?: ISODateTimeString;
  assets: Omit<MapDirectionSignAsset, 'createdBy' | 'updatedBy'>[];
  placements: Omit<MapDirectionSignPlacement, 'createdBy' | 'updatedBy'>[];
  junctions: Omit<MapRoadJunction, 'createdBy' | 'updatedBy'>[];
}

export interface MapSpatialProfile {
  mapId: string;
  worldId: string;
  worldName: string;
  defaultY: number;
  verticalTolerance: number;
  defaultDrivingSpeedKmh: number;
  roadTiming: RoadTimingProfile;
  taxiFare: TaxiFareProfile;
  transitFare: TransitFareProfile;
  updatedAt?: ISODateTimeString;
  updatedBy?: string;
}

export type TileProviderSourceKind = 'fresh-http' | 'safe-https-static' | 'proxied' | 'custom';

export interface TileFreshness {
  updatedAt?: ISODateTimeString;
  note?: string;
}

export interface TileZoomRange {
  maxZoom: number;
  minZoom: number;
}

export interface TileProviderDescriptor {
  id: string;
  name: string;
  sourceKind: TileProviderSourceKind;
  tileTemplate: string;
  attribution?: string | null;
  freshness?: TileFreshness;
  zoomRange?: TileZoomRange;
}

/** 历史快照在世界坐标中的覆盖矩形（Minecraft X/Z）。 */
export interface MapTileCoverage {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export type MapHistoryVersionStatus = 'active' | 'archived';

/**
 * 历史瓦片版本元数据。`worldDataDate` 为世界数据日期（YYYY-MM-DD），
 * 未知时必须为 null，禁止用文件上传日期代替。
 */
export interface MapHistoryVersionDescriptor {
  id: string;
  name: string;
  worldDataDate: string | null;
  dateNote?: string;
  coverage: MapTileCoverage;
  zoomRange: TileZoomRange;
  status: MapHistoryVersionStatus;
}

export interface PoiIconMapping {
  categoryId: string;
  iconFileNames: string[];
  defaultIconFileName: string;
  /** 按图标文件名配置的语义色；缺省回退到分类 color。 */
  iconColors?: Record<string, string>;
}

export interface PoiCategory {
  id: string;
  name: string;
  iconMapping: PoiIconMapping;
  acceptsPublicSubmissions: boolean;
  sortOrder: number;
  /** 分类语义色（#RRGGBB），用于地图区域标记的填充与描边；缺省沿用内置分类色。 */
  color?: string;
}

export type PoiVisibility = 'private' | 'public_pending_review' | 'public';
export type PoiSubmissionStatus =
  'draft' | 'pending_review' | 'approved' | 'rejected' | 'published' | 'archived';

export interface PoiFacilitySnapshot {
  symbolIcon: string;
  description: string;
}

export interface PoiSubmission {
  id: string;
  profileId: YctProfileId;
  title: string;
  categoryId: string;
  iconFileName?: string;
  description?: string;
  href?: string;
  imageUrls?: string[];
  /** @deprecated 兼容旧消费者，值始终等于 imageUrls 的第一项。 */
  imageUrl?: string;
  geometry: MapGeometry;
  spatial?: MapMarkerSpatialMetadata;
  parentMarkerId?: string;
  floorLabel?: string;
  boundRegionMarkerIds?: string[];
  openingHours?: string;
  address?: string;
  addressRoadMarkerId?: string;
  /** 地铁出入口可选绑定的接驳路径（独立线性 POI）。 */
  accessPathMarkerId?: string;
  facilities?: PoiFacilitySnapshot[];
  visibility: PoiVisibility;
  status: PoiSubmissionStatus;
  submittedBy: string;
  submittedAt?: ISODateTimeString;
  reviewedBy?: string;
  reviewedAt?: ISODateTimeString;
  reviewReason?: string;
  publishedAt?: ISODateTimeString;
}

export interface TransitLine {
  id: string;
  profileId: YctProfileId;
  mode: TransportMode;
  name: string;
  shortName?: string;
  color?: string;
  stationIds: string[];
  status: 'draft' | 'active' | 'suspended' | 'archived';
}

export interface TransitStation {
  id: string;
  profileId: YctProfileId;
  name: string;
  aliases: string[];
  geometry: Extract<MapGeometry, { type: 'Point' }>;
  servedLineIds: string[];
}

export type TransitDataRevisionStatus =
  | 'imported'
  | 'validation_failed'
  | 'pending_review'
  | 'approved'
  | 'rejected'
  | 'published'
  | 'superseded'
  | 'archived';

export type TransitItemApprovalStatus =
  'imported' | 'pending_review' | 'approved' | 'rejected' | 'published' | 'archived';

export type TransitLineStopLocationScope = 'both' | 'up' | 'down';

export interface TransitLineStopLocationRef {
  scope: TransitLineStopLocationScope;
  markerId: string;
  label: string;
  categoryId?: string;
}

export interface TransitLineStopSnapshot {
  stationSourceId: string;
  sequence: number;
  oneWay?: 'up' | 'down';
  /** 各方向是否停站；旧数据缺省时按两个方向均停站处理。 */
  stopDirections?: {
    down: boolean;
    up: boolean;
  };
  /** 当前线路在该站按方向使用的具体地图停靠位置。 */
  stopLocationRefs?: TransitLineStopLocationRef[];
  status?: string;
  travelTime?: number;
  platformSide?: string;
  fareZone?: string;
  labelOffset?: {
    x?: number;
    y?: number;
  };
  trainPosition?: number;
}

export type TransitLineSegmentPathMode = 'straight' | 'road';
export type TransitOperationStatus = 'operating' | 'planned' | 'closed';

export interface TransitLineSegmentWaypointSnapshot {
  x: number;
  z: number;
  direction?: 'both' | 'up' | 'down';
  boundPoiMarkerId?: string;
  boundPoiLabel?: string;
}

export interface TransitLineSegmentPathSnapshot {
  fromStationSourceId: string;
  toStationSourceId: string;
  mode: TransitLineSegmentPathMode;
  operationStatus?: TransitOperationStatus;
  travelMinutes?: number;
  waypoints: TransitLineSegmentWaypointSnapshot[];
  note?: string;
}

export type TransitLineRouteMode = 'straight' | 'road';

export type TransitLineRouteNodeSnapshot =
  | {
      kind: 'station';
      stationSourceId: string;
      direction: 'both' | 'up' | 'down';
    }
  | {
      kind: 'waypoint';
      x: number;
      z: number;
      direction: 'both' | 'up' | 'down';
      boundPoiMarkerId?: string;
      boundPoiLabel?: string;
    };

export interface TransitDepartureScheduleRule {
  sourceText: string;
  startTime: string;
  intervalMinutes?: number;
  additionalDepartures?: number;
}

export interface TransitLineSnapshot {
  sourceId: string;
  mode: Exclude<TransportMode, 'walk'>;
  name: string;
  /** 运营状态与审批/发布状态正交；未设置的旧数据按 operating 解释。 */
  operationStatus?: TransitOperationStatus;
  approvalStatus?: TransitItemApprovalStatus;
  submittedBy?: string;
  submittedAt?: ISODateTimeString;
  reviewedBy?: string;
  reviewedAt?: ISODateTimeString;
  reviewReason?: string;
  publishedAt?: ISODateTimeString;
  archivedAt?: ISODateTimeString;
  color?: string;
  /** 地铁/有轨线路可用的最大编组车厢数。 */
  maxCarCount?: number;
  routeMode?: TransitLineRouteMode;
  routeNodes?: TransitLineRouteNodeSnapshot[];
  stationSourceIds: string[];
  stops: TransitLineStopSnapshot[];
  segmentPaths?: TransitLineSegmentPathSnapshot[];
  operator?: string;
  /** Optional website or public information page for this line’s operator. */
  operatorUrl?: string;
  fare?: string;
  firstLastBus?: {
    first?: string;
    last?: string;
  };
  departureTimes?: string[];
  departureRules?: TransitDepartureScheduleRule[];
  /** 分别表示按线路站序、按反向站序从首站发车的时刻。 */
  departureTimesByDirection?: {
    down?: string[];
    up?: string[];
  };
  departureRulesByDirection?: {
    down?: TransitDepartureScheduleRule[];
    up?: TransitDepartureScheduleRule[];
  };
  /** 班次标签：每方向引用的标签池与抽取方式；多个池合并后统一抽取。 */
  tripLabelConfigByDirection?: {
    down?: TransitTripLabelSelection;
    up?: TransitTripLabelSelection;
  };
  /** 手动指定的班次标签，键为首站发车时刻（HH:mm），手动值优先且不参与自动抽取。 */
  tripLabelsByDirection?: {
    down?: Record<string, string>;
    up?: Record<string, string>;
  };
  /**
   * 线路发车规则中的特殊班次标注，键为首站发车时刻（HH:mm）。
   * 用于没有班次实例时仍能在地图时刻表上体现快线/夜线性质、备注与短交路经停站。
   */
  specialTripsByDirection?: {
    down?: Record<string, TransitLineSpecialTripSnapshot>;
    up?: Record<string, TransitLineSpecialTripSnapshot>;
  };
  operatingDateRule?: string;
  bookingUrl?: string;
  sourcePath?: string;
}

export interface TransitLineSpecialTripSnapshot {
  /** 班次性质，例如“快线”“夜线”。 */
  serviceNature?: string;
  /** 班次备注，例如“原夜经济班次并入”。 */
  routeNote?: string;
  /** 短交路经停站名（按本方向站序）；缺省表示按整条线路站序停靠。 */
  stationNames?: string[];
}

export interface TransitStationPoiBindingSnapshot {
  markerId: string;
  label: string;
  categoryId?: string;
}

export interface TransitStationSnapshot {
  sourceId: string;
  name: string;
  aliases: string[];
  /** 未开通或关闭的站点可供物料使用，但不得进入公众路线规划。 */
  operationStatus?: TransitOperationStatus;
  diagramX?: number;
  diagramY?: number;
  x?: number;
  y?: number;
  z?: number;
  boundPoiRefs?: TransitStationPoiBindingSnapshot[];
  boundPoiMarkerId?: string;
  boundPoiLabel?: string;
  sourcePath?: string;
}

export interface TransitStationLayerSnapshot {
  floor: string;
  type: string;
  /** 旧数据数组中的稳定层级顺序，0 表示最先声明的楼层。 */
  order?: number;
}

export interface TransitStationFacilitySnapshot {
  type: string;
  /** 沿站台方向的位置，允许精确到四分之一车厢。 */
  location?: number;
  floor?: string;
  endFloor?: string;
  direction?: string;
  oneWay?: string;
  orientation?: string;
}

export interface TransitStationTransferSnapshot {
  line: string;
  floor?: string;
  direction?: string;
  location?: number;
  transferDirection?: 'upwards' | 'downwards';
}

export interface TransitStationExitSnapshot {
  code: string;
  description?: string;
  floor?: string;
  direction?: 'upwards' | 'downwards';
  orientation?: string;
  /** 地点系统中的出口位置参考；不参与文本格式的主字段。 */
  placeMarkerId?: string;
  /** 用于生成出口介绍的附近道路标记，最多保留两条。 */
  roadMarkerIds?: string[];
  /** 出口 POI 上的设施（无障碍电梯/升降机等），读取时按 placeMarkerId/站名+编号关联。 */
  facilities?: PoiFacilitySnapshot[];
  /** 该出口 POI 是否带无障碍电梯/升降机；由 facilities 推导。 */
  hasAccessibleElevator?: boolean;
}

export interface TransitStationDetailSnapshot {
  sourceId: string;
  lineName: string;
  stationName: string;
  overGround?: boolean;
  layers: TransitStationLayerSnapshot[];
  facilities: TransitStationFacilitySnapshot[];
  facilitiesUpwards?: TransitStationFacilitySnapshot[];
  transfers: TransitStationTransferSnapshot[];
  exits: TransitStationExitSnapshot[];
  surroundingStationNames: string[];
  swapExitLayers?: [string, string];
  flipTemplateForUpwards?: boolean;
  /** 站台开门方向，来自线路停靠点 platformSide。 */
  platformSide?: 'left' | 'right' | 'both' | 'none';
  sourcePath?: string;
}

export interface TransitModeSnapshotSummary {
  mode: Exclude<TransportMode, 'walk'>;
  label: string;
  lineCount: number;
  stationCount: number;
}

export type TransitNetworkHealthSuggestionKind =
  | 'connect_components'
  | 'improve_transfer'
  | 'improve_cross_connection'
  | 'reduce_corridor_overlap'
  | 'improve_service_hours'
  | 'improve_station_spacing'
  | 'serve_demand_hotspots'
  | 'improve_place_coverage'
  | 'improve_road_coverage'
  | 'data_quality';

export type TransitNetworkHealthSuggestionPriority = 'info' | 'attention';

export type TransitNetworkHealthSuggestionDimension =
  'topology' | 'operations' | 'scale' | 'places' | 'demand' | 'data_quality';

export type TransitNetworkHealthPlaceCategory =
  'residence' | 'employment' | 'education' | 'medical' | 'daily_life' | 'leisure' | 'transport';

export interface TransitNetworkHealthOperatorRanks {
  stationCount: number;
  lineCount: number;
  averageConnectivity: number;
  connectivityWeight: number;
  averageLinesPerSegment: number;
  scheduleCoverageRate: number;
  averageServiceSpanMinutes: number;
}

export interface TransitNetworkHealthOperatorStats {
  operator: string;
  modes: Array<Exclude<TransportMode, 'walk'>>;
  lineCount: number;
  stationCount: number;
  topologySegmentCount: number;
  sharedSegmentCount: number;
  averageConnectivity: number;
  connectivityWeight: number;
  averageLinesPerSegment: number;
  transferStationCount: number;
  componentCount: number;
  scheduledLineCount: number;
  scheduleCoverageRate: number;
  averageServiceSpanMinutes: number;
  earlyStartLineCount: number;
  lateEndLineCount: number;
  ranks: TransitNetworkHealthOperatorRanks;
}

export interface TransitNetworkHealthOperatingStats {
  scheduledLineCount: number;
  scheduleCoverageRate: number;
  averageServiceSpanMinutes: number;
  shortestServiceSpanMinutes: number;
  longestServiceSpanMinutes: number;
  earlyStartLineCount: number;
  lateEndLineCount: number;
}

export interface TransitNetworkHealthSpatialStats {
  locatedStationCount: number;
  stationLocationCoverageRate: number;
  locatedSegmentCount: number;
  approximateRouteLength: number;
  averageStationSpacing: number;
  networkSpanArea: number;
  roadCount: number;
  roadNodeCount: number;
  coveredRoadNodeCount: number;
  roadNodeCoverageRate: number;
  catchmentRadius: number;
}

export interface TransitNetworkHealthPlaceCategoryStats {
  category: TransitNetworkHealthPlaceCategory;
  label: string;
  placeCount: number;
  coveredPlaceCount: number;
  coverageRate: number;
  nearbyPlacesPerStation: number;
}

export interface TransitNetworkHealthDemandHotspot {
  stationName: string;
  mode: Exclude<TransportMode, 'walk'>;
  nearbyPlaceCount: number;
  demandProxyScore: number;
  leadingCategories: string[];
}

export interface TransitNetworkHealthPotentialDemandHotspot {
  placeName: string;
  nearbyPlaceCount: number;
  demandProxyScore: number;
  leadingCategories: string[];
  servedByNetwork: boolean;
}

export interface TransitNetworkHealthPlanningStats {
  sourcePlaceCount: number;
  analyzedPlaceCount: number;
  coveredPlaceCount: number;
  placeCoverageRate: number;
  totalDemandProxyScore: number;
  attainedDemandProxyScore: number;
  demandAttainmentRate: number;
  averageDemandProxyScore: number;
  placeCategories: TransitNetworkHealthPlaceCategoryStats[];
  demandHotspots: TransitNetworkHealthDemandHotspot[];
  potentialDemandHotspots: TransitNetworkHealthPotentialDemandHotspot[];
}

export type TransitNetworkHealthSuggestionTargetKind =
  'operator' | 'line' | 'station' | 'segment' | 'place' | 'category' | 'road';

export interface TransitNetworkHealthSuggestionTarget {
  kind: TransitNetworkHealthSuggestionTargetKind;
  label: string;
  detail?: string;
}

export interface TransitNetworkHealthSuggestion {
  id: string;
  kind: TransitNetworkHealthSuggestionKind;
  dimension: TransitNetworkHealthSuggestionDimension;
  priority: TransitNetworkHealthSuggestionPriority;
  operators?: string[];
  title: string;
  detail: string;
  evidence: string;
  targetLabel?: string;
  targets?: TransitNetworkHealthSuggestionTarget[];
  targetCount?: number;
}

export interface TransitNetworkHealthScopeStats {
  lineCount: number;
  topologyLineCount: number;
  stationCount: number;
  topologySegmentCount: number;
  sharedSegmentCount: number;
  transferStationCount: number;
  stationIdentityFallbackCount: number;
  incompleteLineCount: number;
  operating: TransitNetworkHealthOperatingStats;
  spatial: TransitNetworkHealthSpatialStats;
  planning: TransitNetworkHealthPlanningStats;
  operators: TransitNetworkHealthOperatorStats[];
  suggestions: TransitNetworkHealthSuggestion[];
}

export interface TransitNetworkHealthModeStats extends TransitNetworkHealthScopeStats {
  mode: Exclude<TransportMode, 'walk'>;
  label: string;
  color: string;
  icon: string;
}

export interface TransitNetworkHealthAnalysisSource {
  id: 'topology' | 'operations' | 'places' | 'roads';
  label: string;
  detail: string;
  status: 'ready' | 'partial' | 'unavailable';
}

export interface TransitNetworkHealthReport extends TransitNetworkHealthScopeStats {
  analyzedAt: ISODateTimeString;
  sourceMessage?: string;
  planningSourceMessage?: string;
  analysisSources: TransitNetworkHealthAnalysisSource[];
  modes: TransitNetworkHealthModeStats[];
}

export interface TransitModeProfile {
  mode: Exclude<TransportMode, 'walk'>;
  label: string;
  color: string;
  icon: string;
  sortOrder: number;
  enabled: boolean;
  showPlannedSegments: boolean;
  updatedAt?: ISODateTimeString;
  updatedBy?: string;
}

export type TransitTripLabelMode = 'sequential' | 'random';

export interface TransitTripLabelSelection {
  /** 参与抽取的标签池；多个池合并后统一抽取。 */
  poolIds: string[];
  mode: TransitTripLabelMode;
}

/** 车队/机队标签池，可被任意多条线路、多个方向复用。 */
export interface TransitTripLabelPool {
  id: string;
  name: string;
  labels: string[];
  /** 最近一次批量添加所用的规则摘要，仅供后台列表回显。 */
  ruleText?: string;
  /** 最大连续班次数；不填表示不限制。 */
  maxConsecutiveTrips?: number;
  /**
   * 最大连续值乘时长（分钟）：累计各段运行时间与终点短等待，
   * 不包含达到上限后的强制休息。默认 240。
   */
  maxContinuousWorkMinutes?: number;
  /** 达到连续班次或连续值乘上限后的强制休息时长（分钟）。默认 120。 */
  mandatoryRestMinutes?: number;
  createdAt?: ISODateTimeString;
  createdBy?: string;
  updatedAt?: ISODateTimeString;
  updatedBy?: string;
}

export interface TransitDataValidationResult {
  checkedAt: ISODateTimeString;
  errorCount: number;
  warningCount: number;
  errors: string[];
  issues?: TransitDataValidationIssue[];
  warnings: string[];
}

export interface TransitDataValidationIssue {
  count: number;
  examples: string[];
  kind:
    | 'broken_line'
    | 'duplicate_station_name'
    | 'missing_world_coordinate'
    | 'one_way_station'
    | 'orphan_station';
  message: string;
  severity: 'error' | 'warning';
}

export interface TransitDataRevision {
  revisionId: string;
  datasetId: string;
  profileId: YctProfileId;
  status: TransitDataRevisionStatus;
  sourceProviderId: string;
  sourcePath: string;
  sourceFiles: string[];
  summary: TransitModeSnapshotSummary[];
  lines: TransitLineSnapshot[];
  stations: TransitStationSnapshot[];
  stationDetails?: TransitStationDetailSnapshot[];
  validation: TransitDataValidationResult;
  importedBy: string;
  importedAt: ISODateTimeString;
  submittedBy?: string;
  submittedAt?: ISODateTimeString;
  reviewedBy?: string;
  reviewedAt?: ISODateTimeString;
  reviewReason?: string;
  publishedAt?: ISODateTimeString;
  supersededAt?: ISODateTimeString;
}

export interface TransitServiceNotice {
  id: string;
  mode: Exclude<TransportMode, 'walk'>;
  title: string;
  periodText: string;
  reason: string;
  startsAt?: ISODateTimeString;
  endsAt?: ISODateTimeString;
  sourcePath?: string;
}

export interface TransitScreenStation {
  stationId: string;
  name: string;
  sourcePath?: string;
}

export interface TransitScreenTrip {
  sourceId: string;
  tripId: string;
  departureTime: string;
  lineName: string;
  stationNames: string[];
  fare?: string;
  operator?: string;
  bookingUrl?: string;
  runtimeText?: string;
  sourcePath?: string;
}

export interface TransitScreenGate {
  sourceId: string;
  stationId: string;
  lineName: string;
  gate: string;
  sourcePath?: string;
}

export interface TransitScreenRuntimeSegment {
  sourceId: string;
  lineName: string;
  fromStationName: string;
  toStationName: string;
  durationMinutes: number;
  fareReduction?: string;
  sourcePath?: string;
}

export interface TransitScreenSnapshot {
  stations: TransitScreenStation[];
  trips: TransitScreenTrip[];
  gates: TransitScreenGate[];
  runtimeSegments: TransitScreenRuntimeSegment[];
  notice?: string;
  sourceFiles: string[];
}

export type TicketableServiceKind = 'coach' | 'ferry' | 'flight' | 'railway' | 'custom';
export type TravelScheduleServiceStatus = 'active' | 'not_connected' | 'planned';
export type TravelTripAvailability =
  'query_only' | 'booking_reference' | 'ticketing_unavailable' | 'not_connected';

export interface TravelScheduleServiceProfile {
  kind: TicketableServiceKind;
  label: string;
  color: string;
  icon: string;
  sortOrder: number;
  enabled: boolean;
  updatedAt?: ISODateTimeString;
  updatedBy?: string;
}

export interface TravelScheduleServiceSummary {
  serviceId: string;
  kind: TicketableServiceKind;
  label: string;
  color: string;
  icon: string;
  sortOrder: number;
  status: TravelScheduleServiceStatus;
  tripCount: number;
  stationCount: number;
  message?: string;
}

export interface TravelTripStopTime {
  stationName: string;
  isStop: boolean;
  arrivalTime?: string;
  departureTime?: string;
  arrivalDayOffset?: number;
  departureDayOffset?: number;
  dwellMinutes?: number;
}

/** 班次运营日历的默认日类型。 */
export type TravelOperatingPattern = 'WORKDAY' | 'WEEKEND' | 'HOLIDAY' | 'MAKEUP_WORKDAY';

/** 自定义缓冲日的运营方式：停运，或按法定节假日规则判定。 */
export type TravelOperatingBufferMode = 'closed' | 'holiday';

export interface TravelOperatingBufferDay {
  /** 起始日期（含），Asia/Shanghai 本地日期。 */
  from: string;
  /** 结束日期（含），缺省即单日。 */
  to?: string;
  mode: TravelOperatingBufferMode;
  /** 仅作备注的锚点说明，判定只读取 from/to。 */
  anchor?: string;
}

export type TravelOperatingOverrideMode = 'open' | 'closed';

export interface TravelOperatingOverride {
  /** 单日指定；与 from/to 二选一。 */
  date?: string;
  /** 区间起始（含）。 */
  from?: string;
  /** 区间结束（含）。 */
  to?: string;
  mode: TravelOperatingOverrideMode;
}

/**
 * 班次级结构化运营日历。
 * patterns 表示“默认按哪些日类型运营”，bufferDays / overrides 为人工声明的日期。
 */
export interface TravelOperatingCalendar {
  version: 1;
  patterns: TravelOperatingPattern[];
  bufferDays?: TravelOperatingBufferDay[];
  overrides?: TravelOperatingOverride[];
  updatedAt?: ISODateTimeString;
}

/** tripKey 补算状态：derived 为已成功派生，legacy_unkeyed 表示缺少足够字段无法派生。 */
export type TravelTripKeyStatus = 'derived' | 'legacy_unkeyed';

export type HolidayCalendarDayKind = 'holiday' | 'makeup_workday';

export interface HolidayCalendarDay {
  /** Asia/Shanghai 本地日期，YYYY-MM-DD。 */
  date: string;
  name: string;
  kind: HolidayCalendarDayKind;
}

export type HolidayCalendarSource = 'holiday-cn' | 'timor.tech' | 'seed';

/** 按年落盘的节假日快照；判定只读取本结构。 */
export interface HolidayCalendarYearSnapshot {
  version: 1;
  year: number;
  source: HolidayCalendarSource;
  sourceUrl?: string;
  fetchedAt: ISODateTimeString;
  /** 国务院公告链接，用于对账。 */
  papers?: string[];
  days: HolidayCalendarDay[];
}

export type HolidayCalendarYearStatus = 'ready' | 'missing';

export interface HolidayCalendarYearState {
  year: number;
  status: HolidayCalendarYearStatus;
  source?: HolidayCalendarSource;
  fetchedAt?: ISODateTimeString;
  message?: string;
}

export interface TravelTripInstance {
  tripInstanceId: string;
  approvalStatus?: TransitItemApprovalStatus;
  submittedBy?: string;
  submittedAt?: ISODateTimeString;
  reviewedBy?: string;
  reviewedAt?: ISODateTimeString;
  reviewReason?: string;
  publishedAt?: ISODateTimeString;
  archivedAt?: ISODateTimeString;
  tripCode?: string;
  serviceId?: string;
  serviceKind: TicketableServiceKind;
  serviceLabel: string;
  /** 班次性质的自定义文本，例如“快速”“特快”“直达”，留空表示普通班次。 */
  serviceNature?: string;
  departureTime: string;
  arrivalTime?: string;
  arrivalDayOffset?: number;
  lineName: string;
  routeNote?: string;
  stationNames: string[];
  stopTimes?: TravelTripStopTime[];
  timingSource?: 'manual' | 'road_segment';
  originStationName?: string;
  destinationStationName?: string;
  fareText?: string;
  operator?: string;
  bookingUrl?: string;
  runtimeText?: string;
  gateText?: string;
  vehicleTypeText?: string;
  vehicleModelText?: string;
  /** 旧版星期码；存在 operatingCalendar 时仅作派生只读展示。 */
  operatingDays?: string[];
  /** 跨 revision 稳定的班次业务键，用于让运营日历跟随班次而非随机 tripInstanceId。 */
  tripKey?: string;
  tripKeyStatus?: TravelTripKeyStatus;
  /** 班次级结构化运营日历；缺省时沿用旧版 operatingDays 行为。 */
  operatingCalendar?: TravelOperatingCalendar;
  availability: TravelTripAvailability;
  ticketing?: TravelTicketingAvailability;
  sourcePath?: string;
}

export type TravelScheduleHistoryReason = 'saved' | 'reminder';

export interface TravelScheduleHistoryItem {
  id: string;
  tripInstanceId: string;
  tripCode?: string;
  serviceKind: TicketableServiceKind;
  serviceLabel: string;
  lineName: string;
  departureTime: string;
  arrivalTime?: string;
  arrivalDayOffset?: number;
  stationNames: string[];
  originStationName?: string;
  destinationStationName?: string;
  fareText?: string;
  operator?: string;
  gateText?: string;
  vehicleTypeText?: string;
  vehicleModelText?: string;
  operatingDays?: string[];
  lastReason: TravelScheduleHistoryReason;
  recordedAt: ISODateTimeString;
  updatedAt: ISODateTimeString;
  reminderCreatedAt?: ISODateTimeString;
}

export type TravelScheduleTimeScope = 'all' | 'upcoming' | 'past';

export interface TravelScheduleQuery {
  serviceKind?: TicketableServiceKind | 'all';
  query?: string;
  stationName?: string;
  originStationName?: string;
  destinationStationName?: string;
  serviceDate?: string;
  timeScope?: TravelScheduleTimeScope;
}

export interface TravelScheduleQueryResult {
  services: TravelScheduleServiceSummary[];
  trips: TravelTripInstance[];
  serviceNotices?: TransitServiceNotice[];
  stationOptions: string[];
  /** 地图路由适配器提供的同城异站换乘候选。 */
  transferOptions?: TravelJourneyTransferOption[];
  sourceFiles: string[];
  serviceDate?: string;
  notice?: string;
  /** 服务端按需读取的年度节假日快照，供前端复用同一判定函数。 */
  holidayCalendars?: HolidayCalendarYearSnapshot[];
  /** 缺失或不可用的年度日历状态，前端据此提示“未知”。 */
  holidayCalendarStates?: HolidayCalendarYearState[];
}

export type TravelJourneyTicketingStatus = 'order_available' | 'partially_available' | 'query_only';

export interface TravelJourneyTransferOption {
  fromStationName: string;
  toStationName: string;
  mode: MapTravelMode;
  modeLabel: string;
  routeDistanceBlocks?: number;
  bufferMinutes: number;
  totalMinutes: number;
}

export interface TravelJourneyTransfer {
  fromStationName: string;
  toStationName: string;
  mode: MapTravelMode;
  modeLabel: string;
  routeDistanceBlocks?: number;
  bufferMinutes: number;
  transferMinutes: number;
}

export interface TravelJourneyLeg {
  tripInstanceId: string;
  tripCode?: string;
  serviceKind: TicketableServiceKind;
  serviceLabel: string;
  /** 班次性质，例如“快速”“特快”“直达”。 */
  serviceNature?: string;
  lineName: string;
  /** 班次备注，例如线路或经停说明。 */
  routeNote?: string;
  fromStationName: string;
  toStationName: string;
  departureTime: string;
  arrivalTime?: string;
  departureDayOffset: number;
  arrivalDayOffset?: number;
  stationCount: number;
  ticketingStatus: TravelTicketingAvailabilityStatus;
}

export interface TravelJourneyOption {
  journeyId: string;
  serviceDate: string;
  originStationName: string;
  destinationStationName: string;
  departureTime: string;
  arrivalTime?: string;
  departureDayOffset: number;
  arrivalDayOffset?: number;
  durationMinutes?: number;
  transferCount: number;
  ticketingStatus: TravelJourneyTicketingStatus;
  legs: TravelJourneyLeg[];
  transfers: TravelJourneyTransfer[];
}

export interface TravelJourneyPlanResult {
  serviceDate: string;
  originStationName: string;
  destinationStationName: string;
  journeys: TravelJourneyOption[];
  searchedTripCount: number;
}

export type TravelScheduleConflictKind =
  'time_order' | 'station_headway' | 'trip_overtake' | 'missing_time';

export interface TravelScheduleConflict {
  conflictId: string;
  kind: TravelScheduleConflictKind;
  severity: 'error' | 'warning';
  message: string;
  stationName?: string;
  tripInstanceIds: string[];
}

export type TravelScheduleRevisionStatus =
  | 'imported'
  | 'validation_failed'
  | 'pending_review'
  | 'approved'
  | 'rejected'
  | 'published'
  | 'superseded'
  | 'archived';

export interface TravelScheduleValidationIssue {
  count: number;
  examples: string[];
  kind:
    | 'no_active_service'
    | 'no_trips'
    | 'service_without_trips'
    | 'source_unavailable'
    | 'trip_without_station';
  message: string;
  severity: 'error' | 'warning';
}

export interface TravelScheduleValidationResult {
  checkedAt: ISODateTimeString;
  errorCount: number;
  warningCount: number;
  errors: string[];
  issues?: TravelScheduleValidationIssue[];
  warnings: string[];
}

export interface TravelScheduleRevision {
  revisionId: string;
  scheduleServiceId: string;
  profileId: YctProfileId;
  status: TravelScheduleRevisionStatus;
  sourceProviderId: string;
  sourceFiles: string[];
  services: TravelScheduleServiceSummary[];
  trips: TravelTripInstance[];
  serviceNotices?: TransitServiceNotice[];
  stationOptions: string[];
  notice?: string;
  validation: TravelScheduleValidationResult;
  importedBy: string;
  importedAt: ISODateTimeString;
  submittedBy?: string;
  submittedAt?: ISODateTimeString;
  reviewedBy?: string;
  reviewedAt?: ISODateTimeString;
  reviewReason?: string;
  publishedAt?: ISODateTimeString;
  supersededAt?: ISODateTimeString;
}

export type TravelFareCurrency = 'CNY' | 'SERVER_CREDIT' | 'CUSTOM';
export type TravelFareProductStatus = 'draft' | 'active' | 'suspended' | 'archived';
export type TicketInventoryPoolStatus = 'draft' | 'active' | 'suspended' | 'archived';
export type TicketInventoryHoldStatus = 'held' | 'confirmed' | 'expired' | 'cancelled' | 'released';
export type TicketOrderStatus =
  | 'draft'
  | 'pending_issue'
  | 'issued'
  | 'checked_in'
  | 'completed'
  | 'cancelled'
  | 'refund_requested'
  | 'refunded'
  | 'expired'
  | 'manual_review';
export type TicketStatus =
  | 'pending_issue'
  | 'issued'
  | 'redemption_linked'
  | 'checked_in'
  | 'cancelled'
  | 'refunded'
  | 'expired'
  | 'manual_review';
export type TicketRefundStatus =
  'requested' | 'approved' | 'rejected' | 'processing' | 'completed' | 'failed' | 'cancelled';
export type TicketOrderCancellationReason =
  'user_cancelled' | 'inventory_expired' | 'issue_failed' | 'admin_cancelled' | 'system';
export type TravelTicketingAvailabilityStatus =
  | 'order_available'
  | 'legacy_reference_only'
  | 'fare_not_configured'
  | 'inventory_not_configured'
  | 'sold_out'
  | 'service_not_connected'
  | 'trip_not_found'
  | 'ticketing_unavailable';

export interface TravelFareProduct {
  fareProductId: string;
  serviceKind: TicketableServiceKind;
  serviceId?: string;
  tripInstanceId?: string;
  name: string;
  priceAmount: number;
  currency: TravelFareCurrency;
  status: TravelFareProductStatus;
  rules: Record<string, unknown>;
  createdAt: ISODateTimeString;
  updatedAt: ISODateTimeString;
  sourcePath?: string;
}

export interface TicketInventoryPool {
  inventoryPoolId: string;
  serviceKind: TicketableServiceKind;
  tripInstanceId: string;
  fareProductId: string;
  totalCapacity?: number;
  availableCapacity?: number;
  status: TicketInventoryPoolStatus;
  updatedAt: ISODateTimeString;
}

export interface TravelFareProductSummary {
  fareProductId: string;
  name: string;
  priceAmount: number;
  currency: TravelFareCurrency;
}

export interface TicketInventoryPoolSummary {
  inventoryPoolId: string;
  fareProductId: string;
  totalCapacity?: number;
  availableCapacity?: number;
}

export interface TravelTicketingAvailability {
  tripInstanceId: string;
  serviceKind?: TicketableServiceKind;
  status: TravelTicketingAvailabilityStatus;
  orderSupported: boolean;
  requiresLogin: boolean;
  message: string;
  fareProducts: TravelFareProductSummary[];
  inventoryPools: TicketInventoryPoolSummary[];
  availableCapacity?: number;
  bookingUrl?: string;
  checkedAt: ISODateTimeString;
}

export interface TicketInventoryHold {
  inventoryHoldId: string;
  inventoryPoolId: string;
  tripInstanceId: string;
  fareProductId: string;
  userId: string;
  ldpassUserId: string;
  quantity: number;
  status: TicketInventoryHoldStatus;
  heldAt: ISODateTimeString;
  expiresAt: ISODateTimeString;
  confirmedAt?: ISODateTimeString;
  releasedAt?: ISODateTimeString;
  orderId?: string;
}

export interface TicketOrder {
  orderId: string;
  userId: string;
  ldpassUserId: string;
  serviceKind: TicketableServiceKind;
  tripInstanceId: string;
  fareProductId: string;
  inventoryHoldId?: string;
  passengerCount: number;
  status: TicketOrderStatus;
  createdAt: ISODateTimeString;
  updatedAt: ISODateTimeString;
  issuedAt?: ISODateTimeString;
  checkedInAt?: ISODateTimeString;
  completedAt?: ISODateTimeString;
  cancelledAt?: ISODateTimeString;
  cancellationReason?: TicketOrderCancellationReason;
  refundRequestedAt?: ISODateTimeString;
  refundedAt?: ISODateTimeString;
  legacyOrderId?: string;
  journeyOrderId?: string;
  journeyLegIndex?: number;
}

export interface TicketRecord {
  ticketId: string;
  orderId: string;
  userId: string;
  ldpassUserId: string;
  status: TicketStatus;
  ldpassPassId?: string;
  actionLinkId?: string;
  redemptionRequestId?: string;
  issuedAt?: ISODateTimeString;
  checkedInAt?: ISODateTimeString;
  cancelledAt?: ISODateTimeString;
  refundedAt?: ISODateTimeString;
  updatedAt: ISODateTimeString;
}

export interface TicketOrderDraftResult {
  order: TicketOrder;
  inventoryHold: TicketInventoryHold;
  fareProduct: TravelFareProductSummary;
  ticketing: TravelTicketingAvailability;
}

export interface TicketOrderListItem {
  order: TicketOrder;
  inventoryHold?: TicketInventoryHold;
}

export interface TicketRefundRequest {
  refundRequestId: string;
  orderId: string;
  ticketId: string;
  userId: string;
  status: TicketRefundStatus;
  reason?: string;
  amount?: number;
  requestedAt: ISODateTimeString;
  reviewedAt?: ISODateTimeString;
  completedAt?: ISODateTimeString;
  failedAt?: ISODateTimeString;
  updatedAt: ISODateTimeString;
}

export type ServiceEntryStatus =
  'draft' | 'pending_review' | 'approved' | 'rejected' | 'published' | 'archived';
export type ServiceEntryCategory = 'operations' | 'server_sites' | 'toolbox' | 'other';
export type ServiceEntryOpenMode = 'same_tab' | 'new_tab';

export type MaterialTemplateStatus = 'draft' | 'published' | 'archived';
export type MaterialTemplateFamily =
  'road_sign' | 'address_sign' | 'bus_stop' | 'metro_line' | 'custom';
export type MaterialTemplateFieldKind = 'text' | 'number' | 'select' | 'color';
export type MaterialDraftStatus = 'draft' | 'pending_review' | 'approved' | 'rejected';
export type MaterialSourceKind =
  'manual' | 'transit_line' | 'transit_station' | 'map_location' | 'road_coordinate';

export type MaterialTransitNetworkPathKind =
  'simple' | 'diagonal' | 'perpendicular' | 'rotate-perpendicular' | 'unknown';

/** 运营单位徽标素材的取景框（使用 wordmark 自身 viewBox 坐标）。 */
export interface MaterialTransitSvgCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 运营单位的受限 SVG 徽标。
 *
 * `wordmark` 是完整字标（图形 + 运营单位中英文名），`logo` 是单独的图形徽标。
 * 允许只提供 wordmark，再用 `cropFromWordmark` 裁出 logo —— 这正是
 * “logo 允许从 wordmark 裁剪”的落点，避免为同一个运营单位维护两份几何。
 */
export interface MaterialTransitSvgAsset {
  /** 完整 `<svg>` 源文本；渲染时按 viewBox 内联，不发起额外请求。 */
  svg?: string;
  /** 从同组 wordmark 裁剪 logo 的取景框；`svg` 缺省时生效。 */
  cropFromWordmark?: MaterialTransitSvgCrop;
}

/** 一个运营单位的资料：中英文名 + 可选的 wordmark / logo。 */
export interface MaterialTransitOperatorProfile {
  /** 稳定标识，如 `shenyang-metro`。 */
  id: string;
  /** 中文名 */
  name: string;
  /** 英文名 */
  nameEn?: string;
  shortName?: string;
  url?: string;
  wordmark?: MaterialTransitSvgAsset;
  logo?: MaterialTransitSvgAsset;
}

/** 线路 → 运营单位绑定；显式绑定优先于运营单位自身声明的默认线路。 */
export interface MaterialTransitLineOperator {
  lineKey: string;
  operatorIds: string[];
}

/** 一条线网（服务器 / 示例 / 自定义）的运营单位资料组。 */
export interface MaterialTransitNetworkOperators {
  operators: MaterialTransitOperatorProfile[];
  lineOperators?: MaterialTransitLineOperator[];
}

export interface MaterialTransitNetworkNode {
  id: string;
  kind: 'station' | 'junction';
  names: string[];
  /**
   * 传统蒙古文（胡都木文）站名：只有 OpenMap 里带 `mn` 的城市（呼和浩特等）才有。
   * 导视牌本地样式用它插蒙文竖排行，其它模板忽略。
   */
  mn?: string;
  x: number;
  y: number;
  lineKeys: string[];
  lineColors: string[];
  /**
   * 运营状态，语义同 `TransitStationSnapshot.operationStatus`：未设置按 operating 解释。
   * 目前仅 OpenMap 来源的 `unopenedTopology` 会给暂缓开通车站写入 planned。
   */
  operationStatus?: TransitOperationStatus;
}

export interface MaterialTransitNetworkEdge {
  id: string;
  source: string;
  target: string;
  lineKeys: string[];
  colors: string[];
  pathKind: MaterialTransitNetworkPathKind;
  startFrom?: 'from' | 'to';
  offsetFrom?: number;
  offsetTo?: number;
  roundCornerFactor?: number;
}

export interface MaterialTransitNetworkLineName {
  lineKey: string;
  name: string;
  secondaryName?: string;
}

/**
 * 物料渲染使用的只读线网几何快照。导入时会丢弃 RMP 图片和站点视觉属性，
 * 只保留坐标、拓扑、换乘线路标识与颜色。
 *
 * `format` 表示几何来源：RMP 工程 / CGo OpenMap 城市工程。快照不承载运营单位
 * 资料，运营单位在示例线网模块或自定义线网的 `supplement.operators` 中维护。
 *
 * `nodes/edges` 始终是「已开通视图」：暂缓开通（未开通）车站不进入，默认消费者
 * 只看到已开通区段。OpenMap 来源额外提供 `unopenedTopology`，需要为未开通线路/
 * 车站制作物料时，用 `withUnopenedTransitNetworkTopology` 把它替换成 nodes/edges。
 */
export interface MaterialTransitNetworkSnapshot {
  format: 'rmp' | 'openmap';
  version: number;
  nodes: MaterialTransitNetworkNode[];
  edges: MaterialTransitNetworkEdge[];
  lineNames?: MaterialTransitNetworkLineName[];
  /** OpenMap 专用：含暂缓开通车站的完整拓扑；nodes/edges 仍是「已开通视图」，默认消费者不受影响。 */
  unopenedTopology?: {
    nodes: MaterialTransitNetworkNode[];
    edges: MaterialTransitNetworkEdge[];
  };
}

export type MaterialTransitStationOrientation = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

/**
 * 站内设施（CGo OpenMap `data_facilities.js` 归一化后的最小口径）。
 *
 * `type` 保留数据源原始类型（如 `elevator` / `escalator_up` / `toilet`），
 * `locations` 是位置段原文数组（如「站台层 开往双马方向车头位置」），
 * 供模板库判定「站台层 / 站台端」等语义；不做图标映射，渲染侧按 `type` 自行归一化。
 */
export interface MaterialTransitStationFacility {
  type: string;
  locations?: string[];
}

export interface MaterialTransitStationExit {
  code: string;
  name?: string;
  floor?: string;
  /** 站厅侧（上行侧 / 下行侧），供双侧出口模板分左右；**不是**扶梯运行方向。 */
  direction?: 'upwards' | 'downwards';
  orientation?: MaterialTransitStationOrientation;
  status?: 'open' | 'closed' | 'reserved';
  lineKeys?: string[];
  order?: number;
  description?: string;
  landmarks?: string[];
  /**
   * 该出口是否带无障碍电梯/升降机。与 `TransitStationExitSnapshot.hasAccessibleElevator`
   * 同名同义：OpenMap 城市数据里由 `data_facilities.js` 的「地面-站厅 X出入口」段推导。
   */
  hasAccessibleElevator?: boolean;
  /**
   * 出口设施（无障碍电梯等）。与 `TransitStationExitSnapshot.facilities` 同名同义，
   * 只填站内资料明确挂在出入口上的设施，不猜测方向。
   */
  facilities?: PoiFacilitySnapshot[];
}

export interface MaterialTransitStationStructure {
  position?: 'underground' | 'elevated' | 'ground' | 'mixed';
  platformType?: 'island' | 'side' | 'stacked' | 'twin-island' | 'side-stacked' | 'other';
  platformCount?: number;
  overGround?: boolean;
  platformSide?: 'left' | 'right' | 'both' | 'none';
  layers?: Array<{
    name: string;
    usage: 'concourse' | 'platform' | 'entrance' | 'transfer' | 'equipment' | 'other';
    order?: number;
    note?: string;
  }>;
  platforms?: Array<{
    lineKeys?: string[];
    floor?: string;
    type?: 'island' | 'side' | 'stacked' | 'twin-island' | 'side-stacked' | 'other';
    note?: string;
  }>;
  note?: string;
}

export interface MaterialTransitStationLineGroup {
  lineKey: string;
  lineName?: string;
  exits: MaterialTransitStationExit[];
}

export interface MaterialTransitStationProfile {
  nodeId: string;
  structure?: MaterialTransitStationStructure;
  exits?: MaterialTransitStationExit[];
  /** 按线路分组的出口；示例线网/换乘站使用，平铺 exits 仍作为兜底。 */
  lineGroups?: MaterialTransitStationLineGroup[];
  /**
   * 站内设施（类型 + 位置段原文）。来自 OpenMap `data_facilities.js`；没有该文件的
   * 城市（如哈尔滨 / 呼和浩特）不填。模板库「站台设施」类模板据此按实际设施拆牌。
   */
  facilities?: MaterialTransitStationFacility[];
  note?: string;
}

export interface MaterialTransitNetworkSupplement {
  stations?: MaterialTransitStationProfile[];
  /** 运营单位资料（中英文名 + wordmark/logo）；自定义线网可编辑。 */
  operators?: MaterialTransitNetworkOperators;
}

export interface MaterialTransitNetworkProject {
  id: string;
  ownerId: string;
  fileName: string;
  snapshot: MaterialTransitNetworkSnapshot;
  supplement?: MaterialTransitNetworkSupplement;
  createdAt: ISODateTimeString;
  updatedAt: ISODateTimeString;
}

export interface MaterialTextFitConfig {
  maxWidth: number;
  fontSize: number;
  defaultScaleX?: number;
  maxLetterSpacing?: number;
  additionalFields?: Array<{
    fieldKey: string;
    fontSize: number;
  }>;
}

export interface MaterialGlyphConfig {
  renderer:
    | 'nostalgic_digits'
    | 'nostalgic_address_number'
    | 'chill_jinshu_vertical'
    | 'transit_station_list'
    | 'transit_horizontal_station_list'
    | 'transit_route_map'
    | 'metro_wayfinding'
    | 'metro_line_map_modern'
    | 'metro_line_map_classic'
    | 'metro_line_map_vertical_modern'
    | 'metro_line_map_vertical_classic'
    | 'metro_line_map_vertical_transition'
    | 'metro_station_name_modern'
    | 'metro_station_name_classic'
    | 'metro_direction_modern'
    | 'metro_direction_classic'
    | 'metro_terminus_modern'
    | 'metro_terminus_classic'
    | 'metro_platform_sign';
  layoutWidth: number;
  layoutHeight: number;
  fontSize?: number;
  /** 未触发自动缩放时的默认纵向压缩（例如站点列表固定压到 0.9）。 */
  defaultScaleY?: number;
  maxLetterSpacing?: number;
  suffixFieldKey?: string;
  currentIndexFieldKey?: string;
  colorFieldKey?: string;
}

export interface MaterialTemplateField {
  key: string;
  label: string;
  kind: MaterialTemplateFieldKind;
  required?: boolean;
  defaultValue?: string;
  userEditable?: boolean;
  serverOverride?: boolean;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  options?: Array<{
    value: string;
    label: string;
  }>;
  selectVariableValues?: Record<string, Record<string, string>>;
  textFit?: MaterialTextFitConfig;
  glyph?: MaterialGlyphConfig;
}

export interface MaterialTypographyRule {
  minDesignSpeedKph: number;
  maxDesignSpeedKph: number;
  primaryTextHeightMm: number;
  secondaryTextHeightMm?: number;
  captionTextHeightMm?: number;
}

export interface MaterialTypographyProfile {
  designSpeedFieldKey: string;
  rules: MaterialTypographyRule[];
}

export interface MaterialCanvasConfig {
  widthM: number;
  heightM: number;
  pxPerMeter: number;
  alignToTile: boolean;
  tileSizePx: number;
}

export interface MaterialTemplateVersion {
  version: number;
  status: MaterialTemplateStatus;
  title: string;
  description?: string;
  family: MaterialTemplateFamily;
  source: string;
  fields: MaterialTemplateField[];
  typographyProfile?: MaterialTypographyProfile;
  defaultCanvas: MaterialCanvasConfig;
  createdBy: string;
  createdAt: ISODateTimeString;
  publishedBy?: string;
  publishedAt?: ISODateTimeString;
  archivedAt?: ISODateTimeString;
}

export interface MaterialTemplateRecord {
  id: string;
  versions: MaterialTemplateVersion[];
}

export interface MaterialDraft {
  id: string;
  /** 客户端本地草稿的稳定幂等键。 */
  clientDraftId?: string;
  templateId: string;
  templateVersion: number;
  input: Record<string, string>;
  canvas: MaterialCanvasConfig;
  status: MaterialDraftStatus;
  createdBy: string;
  createdAt: ISODateTimeString;
  updatedAt: ISODateTimeString;
  submittedAt?: ISODateTimeString;
  reviewedBy?: string;
  reviewedAt?: ISODateTimeString;
  reviewReason?: string;
}

export interface MaterialExportAuditRecord {
  id: string;
  /** preview = 预览出图，export = 无水印下载；历史记录按 export 处理。 */
  kind?: 'preview' | 'export';
  actorId: string;
  actorName?: string;
  ipAddress?: string;
  ipLocation?: string;
  templateId: string;
  templateVersion: number;
  /** 模板 / 版式名称，便于后台直接辨认。 */
  templateTitle?: string;
  /** 内容摘要，例如站名、开往方向、下一站等。 */
  contentSummary?: string;
  /** 该次输出是否带预览水印。 */
  watermark?: boolean;
  sourceKind: MaterialSourceKind;
  sourceRef?: string;
  draftId?: string;
  inputHash: string;
  canvas: MaterialCanvasConfig;
  outputWidthPx: number;
  outputHeightPx: number;
  outputSha256: string;
  requestedAt: ISODateTimeString;
}

export type MaterialShareLinkKind =
  'road_sign' | 'address_sign' | 'bus_stop' | 'metro_line' | 'custom';
export type MaterialShareLinkStatus = 'active' | 'revoked';
/** 有效状态：后台「分享记录」列表里展示的派生状态（status + 30 天有效期）。 */
export type MaterialShareLinkEffectiveStatus = 'active' | 'expired' | 'revoked';
export type MaterialShareLinkDataSource = 'server' | 'sample' | 'project' | 'openmap';
export type MaterialShareLinkOrigin = 'bot' | 'workbench';

/**
 * 物料分享短链记录。
 *
 * 二维码里只放 `id`，路径带 `slug`（模板短名）；即使记录被清理，也能按 slug
 * 落回同一个模板族。完整记录保留 values / canvas，30 天后压缩成
 * `MaterialShareLinkStub`（清空 values / canvas），再保留 1 年后清理。
 */
export interface MaterialShareLink {
  id: string;
  slug: string;
  createdAt: ISODateTimeString;
  kind: MaterialShareLinkKind;
  code: string;
  seed: string;
  templateId: string;
  templateVersion: number;
  templateTitle: string;
  values: Record<string, string>;
  canvas: MaterialCanvasConfig;
  /** 只用于展示与追溯，不参与复现。 */
  sourceKind?: MaterialSourceKind;
  sourceRef?: string;
  status: MaterialShareLinkStatus;
  dataSource: MaterialShareLinkDataSource;
  origin: MaterialShareLinkOrigin;
  /** 工作台分享记录创建者；机器人分享为空。 */
  createdBy?: string;
  shareImageWatermark: boolean;
  networkName?: string;
  licenseName?: string;
  licenseUrl?: string;
  openCount: number;
  lastOpenedAt?: ISODateTimeString;
  revokedAt?: ISODateTimeString;
  revokedBy?: string;
}

/** 过期压缩后的占位记录：只剩展示与模板兜底所需字段，values / canvas 已清空。 */
export interface MaterialShareLinkStub extends Omit<
  MaterialShareLink,
  'values' | 'canvas' | 'sourceKind' | 'sourceRef' | 'seed' | 'lastOpenedAt'
> {
  stub: true;
}

export type MaterialShareLinkRecord = MaterialShareLink | MaterialShareLinkStub;

export interface ServiceEntry {
  id: string;
  title: string;
  description?: string;
  categoryId: ServiceEntryCategory;
  icon: string;
  href: string;
  openMode: ServiceEntryOpenMode;
  status: ServiceEntryStatus;
  sortOrder: number;
  submittedBy?: string;
  submittedAt?: ISODateTimeString;
  reviewedBy?: string;
  reviewedAt?: ISODateTimeString;
  reviewReason?: string;
  publishedAt?: ISODateTimeString;
}

export type LegacyImportKind =
  'content' | 'transit_lines' | 'transit_stations' | 'transit_schedules' | 'poi';
export type LegacyImportStatus = 'created' | 'validated' | 'failed' | 'submitted' | 'published';

export interface LegacyImportBatch {
  id: string;
  profileId: YctProfileId;
  kind: LegacyImportKind;
  sourcePath: string;
  sourceProviderId: string;
  status: LegacyImportStatus;
  itemCount: number;
  errorCount: number;
  createdAt: ISODateTimeString;
  validatedAt?: ISODateTimeString;
}

export type TripReminderSource = 'manual' | 'route_plan' | 'schedule' | 'ticket' | 'legacy_order';
export type TripReminderStatus =
  | 'scheduled'
  | 'notification_queued'
  | 'notified'
  | 'sent'
  | 'ongoing'
  | 'completed'
  | 'cancelled'
  | 'expired';

export interface TripReminderRouteSnapshot {
  departure?: string;
  arrival?: string;
  lineName?: string;
  transportMode?: Exclude<TransportMode, 'walk'> | 'walk' | 'flight';
  detail?: string;
}

export interface TripReminder {
  id: string;
  userId?: string;
  localDeviceId?: string;
  title: string;
  source: TripReminderSource;
  remindAt: ISODateTimeString;
  status: TripReminderStatus;
  route?: TripReminderRouteSnapshot;
  legacyOrderId?: string;
  createdAt?: ISODateTimeString;
  updatedAt?: ISODateTimeString;
  completedAt?: ISODateTimeString;
  syncedAt?: ISODateTimeString;
}

export interface UserBadgeSourceCount {
  source: 'notifications' | 'orders' | 'admin_reviews' | 'account_status';
  count: number;
}

export interface MergedUserBadge {
  total: number;
  hasAccountStatusWarning: boolean;
  sources: UserBadgeSourceCount[];
}

export interface OfflineRectanglePackage {
  id: string;
  userId: string;
  name: string;
  bounds: RectangleBounds;
  sizeBytes?: number;
  updatedAt?: ISODateTimeString;
}

export type PushNotificationType = 'trip' | 'operations' | 'ticket' | 'check_in';

export interface PushQuietHours {
  enabled: boolean;
  startTime: string;
  endTime: string;
  timezone: string;
}

export interface UserPushPreference {
  userId: string;
  ldpassUserId: string;
  enabled: boolean;
  enabledTypes: PushNotificationType[];
  quietHours: PushQuietHours;
  updatedAt: ISODateTimeString;
}

export interface UserLocalePreference {
  userId: string;
  ldpassUserId: string;
  locale: LocalePreference;
  resolvedLocale: LocaleCode;
  updatedAt: ISODateTimeString;
}

export interface UserMapFavorites {
  userId: string;
  ldpassUserId: string;
  markerIds: string[];
  updatedAt: ISODateTimeString;
}

export interface TicketJourneyDraftResult {
  journeyOrderId: string;
  journeyId: string;
  serviceDate?: string;
  orders: TicketOrderDraftResult[];
  expiresAt: ISODateTimeString;
}

export type CompactMapRouteShareState = [
  origin: string,
  destination: string,
  originLabel: string,
  destinationLabel: string,
  originId: string,
  destinationId: string,
  modes: string,
  selectedOptionId: string,
];

export type MapShareLinkTarget =
  | {
      kind: 'marker';
      markerId: string;
    }
  | {
      kind: 'route';
      state: CompactMapRouteShareState;
    };

export interface MapShareLink {
  id: string;
  target: MapShareLinkTarget;
  createdAt: ISODateTimeString;
}

export type PushDeviceSubscriptionStatus = 'active' | 'revoked';

export interface PushDeviceSubscription {
  subscriptionId: string;
  userId: string;
  ldpassUserId: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  userAgent?: string;
  status: PushDeviceSubscriptionStatus;
  createdAt: ISODateTimeString;
  updatedAt: ISODateTimeString;
  lastSeenAt: ISODateTimeString;
  revokedAt?: ISODateTimeString;
}

export type PushDeliveryStatus =
  'queued' | 'deferred' | 'sent' | 'failed' | 'skipped' | 'cancelled';
export type PushDeliverySourceType = 'trip_reminder' | 'operations' | 'ticket' | 'check_in';

export interface PushDeliveryPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export interface PushDelivery {
  deliveryId: string;
  sourceKey: string;
  sourceType: PushDeliverySourceType;
  sourceId: string;
  userId: string;
  subscriptionId?: string;
  notificationType: PushNotificationType;
  status: PushDeliveryStatus;
  payload: PushDeliveryPayload;
  dueAt: ISODateTimeString;
  attempts: number;
  createdAt: ISODateTimeString;
  updatedAt: ISODateTimeString;
  sentAt?: ISODateTimeString;
  failedAt?: ISODateTimeString;
  deferredUntil?: ISODateTimeString;
  skippedAt?: ISODateTimeString;
  cancelledAt?: ISODateTimeString;
  lastErrorCode?: string;
  lastErrorMessage?: string;
}

export interface SettingsBootstrap {
  brand: {
    name: '雨城通';
    englishName: 'Yuchengtong';
    abbreviation: 'YCT';
    iconUrl: string;
    wordmarkUrl: string;
  };
  integrations: {
    ldpassConfigured: boolean;
    tileProvidersConfigured: boolean;
  };
  pwa: {
    installCopy: string;
    offlinePackageMode: 'custom_rectangle';
  };
}
