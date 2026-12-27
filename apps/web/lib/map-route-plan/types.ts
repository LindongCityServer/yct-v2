import type {
  LocalizedLabelMap,
  MapGeometry,
  MapMarkerSnapshot,
  MapNetworkDirection,
  MapRoadLaneMovement,
  MapRoadRole,
  MapTravelMode,
  TransitFareQuote,
  TransitLineRouteMode,
  TransitLineRouteNodeSnapshot,
  TransitLineSegmentPathSnapshot,
  TransitLineSpecialTripSnapshot,
  TransitLineStopLocationRef,
} from '@yct/contracts';
import type { CommonMessageKey } from '../client-i18n';
import type { TransitTripInstance } from '../transit-realtime';

/** 与 useI18n 的 t 结构一致，供服务端注入自己的翻译器。 */
export type Translate = (key: CommonMessageKey, values?: Record<string, string | number>) => string;

export interface TransitOverviewLine {
  id: string;
  mode: string;
  name: string;
  operationStatus?: 'operating' | 'planned' | 'closed';
  localizedName?: LocalizedLabelMap;
  color?: string;
  operator?: string;
  operatorUrl?: string;
  fare?: string;
  firstLastBus?: {
    first?: string;
    last?: string;
  };
  departureTimes?: string[];
  departureTimesByDirection?: {
    down?: string[];
    up?: string[];
  };
  /** 当日已解析的班次标签，键为首站发车时刻（HH:mm）。 */
  tripLabelsByDirection?: {
    down?: Record<string, string>;
    up?: Record<string, string>;
  };
  /** 线路规则中的特殊班次标注，键为首站发车时刻（HH:mm）。 */
  specialTripsByDirection?: {
    down?: Record<string, TransitLineSpecialTripSnapshot>;
    up?: Record<string, TransitLineSpecialTripSnapshot>;
  };
  /** 已发布班次实例（仅实时公交接口附加）。 */
  tripInstances?: TransitTripInstance[];
  routeMode?: TransitLineRouteMode;
  routeNodes?: TransitLineRouteNodeSnapshot[];
  segmentPaths?: TransitLineSegmentPathSnapshot[];
  stationCount?: number;
  maxCarCount?: number;
  stationNames: string[];
  displayStationNames?: string[];
  stationStops?: TransitLineStopForMap[];
  firstStationName?: string;
  lastStationName?: string;
  displayFirstStationName?: string;
  displayLastStationName?: string;
  sourcePath?: string;
}

export interface TransitLineStopForMap {
  stationSourceId?: string;
  stationName: string;
  operationStatus?: 'operating' | 'planned' | 'closed';
  displayStationName?: string;
  localizedStationName?: LocalizedLabelMap;
  stationMarkerIds?: string[];
  stopLocationRefs?: TransitLineStopLocationRef[];
  sequence: number;
  oneWay?: 'up' | 'down';
  status?: string;
  travelTime?: number;
}

export interface TransitModeProfileForMap {
  mode: string;
  label: string;
  color: string;
  icon: string;
  sortOrder: number;
  showPlannedSegments?: boolean;
}

export interface RoutePlanDraft {
  /** 空面板（尚未选择起终点）：保留面板结构但不触发寻路。 */
  awaitingEndpoints?: boolean;
  destinationId?: string;
  originId?: string;
  destinationAccessId?: string;
  originAccessId?: string;
  destinationAccessLabel?: string;
  originAccessLabel?: string;
  originLabel: string;
  destinationLabel: string;
  destination: [number, number];
  origin: [number, number];
  destinationRaw?: [number, number];
  originRaw?: [number, number];
}

export type RouteEndpointKind = 'origin' | 'destination';

export type RouteTransportMode =
  'walk' | 'taxi' | 'bus' | 'metro' | 'tram' | 'coach' | 'ferry' | 'railway';
export type TransitRouteTransportMode = Exclude<RouteTransportMode, 'walk' | 'taxi'>;
export type RoutePlanSortMode = 'time' | 'arrival' | 'walking' | 'transfers' | 'fare';

/** 路线规划使用的出行时刻口径：出发时刻或期望到达时刻。 */
export type RoutePlanTimeMode = 'departure' | 'arrival';

export interface RoutePlanTimeContext {
  mode: RoutePlanTimeMode;
  /** 出发模式为期望出发时刻，到达模式为期望到达时刻（服务日分钟）。 */
  minutes: number;
  /** 当前时刻（服务日分钟），用于过滤已错过的班次。 */
  nowMinutes: number;
}

export interface RouteTransportModeOption {
  mode: RouteTransportMode;
  icon: string;
  color: string;
}

export type EnabledRouteTransportModes = Record<RouteTransportMode, boolean>;

export interface RoutePlanOption {
  id: string;
  title: string;
  summary: string;
  icon: string;
  color: string;
  coordinates: Array<[number, number]>;
  traceSegments?: RoutePlanTraceSegment[];
  markerIds: string[];
  modes: RouteTransportMode[];
  serviceLabels?: string[];
  labelMarkerIds?: string[];
  estimatedDistance: number;
  estimatedMinutes: number;
  fare?: TransitFareQuote;
  transferCount: number;
  walkingDistance: number;
  steps: RoutePlanStep[];
  note: string;
  roadLabels?: RoutePlanRoadLabel[];
  suppressLabelMarkerIds?: string[];
  /** 时刻来源：scheduled 表示按真实班次推算，estimated 表示线路缺少时刻数据、按距离估算。 */
  scheduleStatus?: 'scheduled' | 'estimated';
  /** 从起点出发的可展示时刻（含步行接驳）。 */
  departureTime?: string;
  departureDayOffset?: number;
  /** 上车站的实际发车时刻。 */
  boardTime?: string;
  boardDayOffset?: number;
  /** 到达终点的可展示时刻（含步行接驳）。 */
  arrivalTime?: string;
  arrivalDayOffset?: number;
  /** 等待上车分钟数（仅出发模式）。 */
  waitMinutes?: number;
  /** 车上分钟数。 */
  rideMinutes?: number;
  /** 到达时刻的绝对分钟（服务日口径），供“按到达时间”排序使用。 */
  arrivalSortMinutes?: number;
  /** 可直接用于路线导航的结构化子段与动作点；仅步行/打车等路面方案提供。 */
  navigation?: RouteNavigationPlan;
  /** 方案总里程相对起终点直线距离的绕行比例，供统一评分惩罚过度绕行。 */
  detourRatio?: number;
}

export interface RoutePlanRoadLabel {
  color?: string;
  coordinates: Array<[number, number]>;
  id: string;
  label: string;
  roadId: string;
}

export interface RoutePlanStep {
  kind: 'place' | 'walk' | 'taxi' | 'transit' | 'transfer';
  color?: string;
  details?: RoutePlanStepDetail[];
  label: string;
  icon?: string;
  role?: 'origin' | 'destination' | 'boarding' | 'alighting' | 'transfer';
}

export interface RoutePlanStepDetail {
  icon: string;
  kind?: 'process' | 'place_origin' | 'place_pass' | 'place_destination';
  label: string;
  meta?: string;
  /** 沿途站点对应的地图 POI id：避免仅按名称匹配到同名但类别不符的站点（如公交站 vs 地铁站）。 */
  markerId?: string;
}

export interface RoutePlanTraceSegment {
  color: string;
  coordinates: Array<[number, number]>;
  kind: 'walk' | 'taxi' | 'transit' | 'transfer';
}

export type RouteNavigationLegMode = 'walk' | 'taxi';
export type RouteNavigationLegQuality = 'road' | 'access' | 'direct';
export type RouteNavigationActionKind =
  'straight' | 'slight_left' | 'left' | 'slight_right' | 'right' | 'pickup' | 'dropoff' | 'arrive';

export interface RouteNavigationPoint {
  x: number;
  z: number;
  y: number;
}

/** Advisory information only. Never used as a restriction or a live phase. */
export interface RouteNavigationGuidance {
  signalized?: boolean;
  destination?: string;
  lanes?: Array<{ movements: MapRoadLaneMovement[]; recommended: boolean }>;
}

export interface RouteNavigationAction {
  id: string;
  /** Last actual incoming road segment, not the target road or the merged display label. */
  approach?: {
    roadMarkerId: string;
    roadShapeId?: string;
    headingDegrees: number;
    groundY: number;
    length: number;
  };
  guidance?: RouteNavigationGuidance;
  /** A through junction hint on an unchanged road is not a new physical maneuver. */
  guidanceOnly?: boolean;
  kind: RouteNavigationActionKind;
  icon: string;
  label: string;
  /** 动作完成后所在或进入的道路名称。 */
  roadLabel?: string;
  /**
   * 路口位置前缀（如“在道路尽头，”“在第 2 个路口，”）。
   * 已包含在完整 label 中；导航指令卡仍只显示 roadLabel。
   */
  instructionPrefix?: string;
  /** 静态前缀类型；道路尽头优先于路口计数。 */
  instructionPrefixKind?: 'roadEnd' | 'intersection';
  /**
   * 当前道路各路口到动作点的剩余距离（升序，含动作点所在路口）。
   * 语音播报据此按当前位置计算“还需要几个路口”，静态步骤列表仍用完整路口数。
   */
  intersectionDistancesToAction?: number[];
  /** 不含位置前缀的完整动作文字，用于语音按当前位置动态拼前缀。 */
  baseLabel?: string;
  point: RouteNavigationPoint;
  distanceFromLegStart: number;
  durationFromLegStartSeconds: number;
}

/** Optional navigation-only decoration. Invoked after the path and times have been decided. */
export type NavigationLegEnricher = (
  leg: RouteNavigationLeg,
  segments: readonly RoadRouteInstructionSegment[],
  offset: number,
  t: Translate,
) => RouteNavigationLeg;

export interface RouteNavigationLeg {
  id: string;
  mode: RouteNavigationLegMode;
  quality: RouteNavigationLegQuality;
  label: string;
  startLabel: string;
  endLabel: string;
  points: RouteNavigationPoint[];
  distance: number;
  durationSeconds: number;
  initialRoadLabel?: string;
  actions: RouteNavigationAction[];
  /**
   * 终点前连续“无路段步行”片段（不含沿路行走）的统计。
   * 语音在进入这段尾段前即可播报“到达附近、导航结束”，并直接结束导航。
   */
  trailingOffRoadWalk?: {
    pieceCount: number;
    distance: number;
    startDistance: number;
    startElapsedSeconds: number;
    side?: 'left' | 'right';
  };
  /** 本段中不沿道路的轨迹区间（距离相对本段起点），用于导航轨迹虚线标注。 */
  offRoadRanges?: Array<{ startDistance: number; endDistance: number }>;
  /** 打车段的后台最高限速（km/h），模拟车速按该限速的 90% 巡航。 */
  speedLimitKmh?: number;
  /**
   * 行车途中改道/续算时的进入车速（km/h）；上车起步不填，按 0 处理。
   * 供后续中途改道功能从当前速度接续，避免每次重新起步。
   */
  initialSpeedKmh?: number;
  /** 打车段沿途普通路口的位置（相对本段起点的距离），用于轻微减速。 */
  junctionDistances?: number[];
  /** 打车段非转弯点弯道的位置（相对本段起点的距离），用于中等减速。 */
  bendDistances?: number[];
}

/**
 * 导航可独立消费的路线结构。
 * 几何保留道路节点高度；动作点携带距离与时长，供画面和语音共用。
 */
export interface RouteNavigationPlan {
  legs: RouteNavigationLeg[];
  distance: number;
  durationSeconds: number;
  /** 没有显式节点高度的道路继承的游戏默认高度；3D 渲染可据此换算相对高差。 */
  referenceY?: number;
}

export interface RoadRouteNode {
  id: string;
  coordinate: [number, number];
  y: number;
  roadId: string;
  roadLabel: string;
}

export interface RoadRouteEdge {
  coordinates: Array<[number, number]>;
  distance: number;
  kind: 'connection' | 'road';
  label: string;
  allowedModes: MapTravelMode[];
  roadId?: string;
  roadShapeId?: string;
  startY?: number;
  endY?: number;
  speedLimitKmh?: number;
  to: string;
}

export interface RoadRouteSegment {
  end: [number, number];
  endIsRoadTerminus: boolean;
  endNodeId: string;
  id: string;
  allowedModes: MapTravelMode[];
  direction: MapNetworkDirection;
  /** 原始道路 POI，供地址绑定、导航和展示使用。 */
  roadId: string;
  /** 图内独立子线，供路口投影和候选去重使用。 */
  shapeId: string;
  /** Only the persisted shapeMeta.id can be used for a facility binding. */
  roadShapeId?: string;
  roadLabel: string;
  roadRole: MapRoadRole;
  speedLimitKmh?: number;
  /** 开放双向单线保留旧步行接近/离开候选；复杂拓扑和车辆使用精确接入点。 */
  allowsWalkingAccess: boolean;
  start: [number, number];
  startY: number;
  startIsRoadTerminus: boolean;
  startNodeId: string;
  endY: number;
  verticalConnector: boolean;
}

export interface RoadRouteGraph {
  adjacency: Map<string, RoadRouteEdge[]>;
  defaultY: number;
  /** 构建图时使用的端点吸附容差（后台地图设置 roadTiming.junctionSnapTolerance）。 */
  junctionSnapTolerance: number;
  worldId: string;
  nodes: RoadRouteNode[];
  nodesById: Map<string, RoadRouteNode>;
  roadSegments: RoadRouteSegment[];
  verticalTolerance: number;
}

export interface RoadRoutePath {
  coordinates: Array<[number, number]>;
  distance: number;
  nodes: RoadRouteNode[];
  segments: RoadRouteInstructionSegment[];
}

export interface RoadRouteInstructionSegment {
  coordinates: Array<[number, number]>;
  kind: 'approach' | 'connection' | 'depart' | 'road';
  label: string;
  roadId?: string;
  roadShapeId?: string;
  /** Traversal-ordered elevations. Do not resolve an overpass by X/Z alone. */
  startY?: number;
  endY?: number;
  /** Full declared limit for route logic; narration and speed modelling apply their own factors. */
  speedLimitKmh?: number;
}

export interface RoadAccessCandidate {
  allowedModes: MapTravelMode[];
  /** 继承道路的开放双向单线步行接近/离开兼容行为。 */
  allowsWalkingAccess?: boolean;
  coordinate: [number, number];
  direction: MapNetworkDirection;
  distanceToPoint: number;
  endDistance: number;
  endNodeId: string;
  roadId: string;
  roadShapeId?: string;
  roadLabel: string;
  startDistance: number;
  startNodeId: string;
  y: number;
}

export interface RoutePlanningCache {
  accessCandidatesByPair: Map<string, RoadAccessCandidate[]>;
  pathByNodePair: Map<string, RoadRoutePath | undefined>;
  roadRouteByPair: Map<string, ResolvedRoadRoute | null>;
  traversalBarriers: RouteTraversalBarrier[];
}

export type RoadRouteStrategy =
  'shortest' | 'fewer-turns' | 'fewest-segments' | 'alternative-1' | 'alternative-2';

export interface ResolvedRoadRoute {
  coordinates: Array<[number, number]>;
  details: RoutePlanStepDetail[];
  distance: number;
  junctionCount: number;
  roadSegments: RoadRouteInstructionSegment[];
}

export interface RoadRouteAccessOptions {
  destinationAccessCandidates?: RoadAccessCandidate[];
  /** 已在原点处获得的来车方向：优先选择沿该方向继续前进的路线，避免在经停站原地掉头。 */
  incomingDirection?: [number, number];
  originAccessCandidates?: RoadAccessCandidate[];
}

export interface ResolvedWalkRoute {
  blockedByTraversalBarrier: boolean;
  coordinates: Array<[number, number]>;
  details: RoutePlanStepDetail[];
  distance: number;
  markerIds?: string[];
  roadSegments?: RoadRouteInstructionSegment[];
  usesRoadGraph: boolean;
}

export interface SecondaryPoiLink {
  childLabel: string;
  marker: PointMarker;
  parent: CenterableMarker;
}

export interface SecondaryPoiParentLink {
  childLabel: string;
  marker: PointMarker;
  parent: CenterableMarker;
}

export type LocalizedMapMarker = MapMarkerSnapshot['markers'][number] & {
  sourceLabel: string;
  /**
   * 当前界面语言下是否有可显示的字段。
   *
   * - zh-CN：源名称本身就是当前语言字段，恒为 true；
   * - zh-Hant / en：只有该语种译名存在时为 true。地图默认只给 true 的 POI 显示文字，
   *   其余 POI 只显示图标，避免整屏简体中文名称混在译文界面里。
   */
  hasCurrentLanguageLabel: boolean;
};

export type PointMarker = LocalizedMapMarker & {
  geometry: Extract<MapMarkerSnapshot['markers'][number]['geometry'], { type: 'Point' }>;
};

export type LinearMarkerGeometry = Extract<
  MapGeometry,
  { type: 'MultiPoint' | 'LineString' | 'MultiLineString' }
>;

export type EndpointGroupMarker = LocalizedMapMarker & {
  geometry: LinearMarkerGeometry;
};

export type RegionGeometry = Extract<
  MapGeometry,
  { type: 'Rectangle' | 'MultiRectangle' | 'Polygon' | 'MultiPolygon' }
>;

export interface RouteTraversalBarrier {
  blockedModes: MapTravelMode[];
  geometry: RegionGeometry;
  id: string;
}

export type CenterableMarker = LocalizedMapMarker;

export const routeTransportModeOptions: RouteTransportModeOption[] = [
  { mode: 'walk', icon: 'directions_walk', color: 'var(--yct-color-text-secondary)' },
  { mode: 'taxi', icon: 'local_taxi', color: '#FFD400' },
  { mode: 'bus', icon: 'directions_bus', color: 'var(--yct-color-tertiary)' },
  { mode: 'metro', icon: 'subway', color: 'var(--yct-color-secondary)' },
  { mode: 'tram', icon: 'tram', color: 'var(--yct-color-tram)' },
  { mode: 'coach', icon: 'airport_shuttle', color: 'var(--yct-color-coach)' },
  { mode: 'ferry', icon: 'directions_boat', color: 'var(--yct-color-ferry)' },
  { mode: 'railway', icon: 'train', color: 'var(--yct-color-railway)' },
];

export const routeWalkTraceColor = 'var(--yct-color-primary)';
export const routeTaxiTraceColor = '#FFD400';

export const markerRoadAccessProjectionRange = 50;

export const playerRouteRecalculationDistance = 128;
