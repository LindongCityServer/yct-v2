/**
 * QQ 机器人随机物料出图核心。
 *
 * 方案见 docs/QQ_BOT_MATERIALS_PLAN.md 第 3.2 / 4.3 / 4.4 / 4.6 / 4.7 / 4.8 节：
 * - 候选池：22 个系统模板 × 当前数据可满足的条件；随机只抽真实对象，不做词库拼字；
 * - 确定性：`sha256(seed + kind)` 派生 xorshift128，同一 seed 抽到同一对象、同一牌面；
 * - server 数据源复用工作台的「套用数据」resolver；
 * - sample 数据源只用 `loadDefaultMaterialTransitNetworkSample()`（进程内缓存 1 小时），
 *   且只允许 metro_line / custom（其它族由上层返回 400 source_scope_limited）；
 *   示例线网现在是 **CGo OpenMap 沈阳**：站内资料（出入口/无障碍电梯）随 `supplement.stations`
 *   下发，卡片按 AGPL-3.0 / ODbL 标注；旧 RMP 键的静态沈阳资料只作历史兼容兜底；
 * - openmap 数据源从 CGo OpenMap 官方城市项目按城市加载（cities 1..12 个），
 *   过滤中国铁路 / 有轨电车等非地铁线路，候选 objectKey 带城市前缀避免跨城市同名站合并；
 *   同样只允许 metro_line / custom，卡片必须标注 AGPL-3.0 / ODbL 许可；
 *   站内资料（出入口 / 无障碍电梯）随 `supplement.stations` 进入导视牌候选；
 *   其中**沈阳以外城市**只开放「已有本地样式还原能力」的模板（当前＝导视牌），
 *   并按该城市的本地样式渲染（当前唯一规格是北京经典近似）；沈阳（含混选）保持全部地铁模板
 *   与沈阳标准样式，并保留旧版 / 过渡样式历史区段；sample（沈阳示例）与 server 行为不变；
 * - 画布按模板 defaultCanvas 与目标长边算 pxPerMeter，路牌再裁掉上半部空白。
 *
 * 鉴权与限流辅助也放在这里，供 `POST /api/qq-bot/materials/render` 使用：
 * - HMAC 签名格式：请求头 `x-yct-bot-signature: <unix秒>.<nonce>.<hex签名>`，
 *   签名 = HMAC-SHA256(secret, `<unix秒>.<nonce>.<sha256(原始请求体) hex>`)，时间窗 ±60 秒，
 *   传入 replayGuard 时同一 `<时间戳>.<nonce>` 只接受一次；
 * - 进程内限流：全局 60 次/分钟、渲染并发 2。
 */
import { createHash, randomInt } from 'node:crypto';
import {
  QQ_BOT_SIGNATURE_HEADER,
  QQ_BOT_SIGNATURE_TIME_WINDOW_SECONDS,
  createQqBotSignature,
  readQqBotSharedSecret,
  verifyQqBotSignature,
  type QqBotReplayGuard,
  type QqBotSignatureFailure,
} from './qq-bot-signature';
import sharp from 'sharp';
import type {
  MaterialCanvasConfig,
  MaterialTemplateVersion,
  MaterialTransitNetworkSnapshot,
  MaterialTransitStationProfile,
  TransitStationDetailSnapshot,
} from '@yct/contracts';
import { parseMaterialAddress } from './material-address';
import {
  dedupeMaterialTransitLineNumbers,
  parseMaterialTransitLineDisplay,
} from './material-line-display';
import {
  OPENMAP_LICENSE_NAME,
  OPENMAP_LICENSE_URL,
  loadOpenMapCityBundle,
  type OpenMapCityBundle,
} from './openmap-city-source';
import { MATERIAL_CANVAS_MIN_PX_PER_METER } from './material-canvas-policy';
import {
  listMaterialAddressPoiLocations,
  listMaterialLocations,
  resolveMaterialLocationInput,
  resolveRoadCoordinateMaterialInput,
  type MaterialLocationOption,
} from './material-location-source';
import { renderMaterialTemplateToPng } from './material-renderer';
import {
  BUS_STOP_DETAIL_TEMPLATE_ID,
  BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID,
  BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID,
  BUS_STOP_OVERVIEW_TEMPLATE_ID,
  BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID,
  BUS_STOP_TERMINAL_TEMPLATE_ID,
  BUILDING_ADDRESS_TEMPLATE_ID,
  METRO_DIRECTION_NEW_TEMPLATE_ID,
  METRO_DIRECTION_OLD_TEMPLATE_ID,
  METRO_LINE_MAP_NEW_TEMPLATE_ID,
  METRO_LINE_MAP_OLD_TEMPLATE_ID,
  METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID,
  METRO_LINE_MAP_VERTICAL_OLD_TEMPLATE_ID,
  METRO_LINE_MAP_VERTICAL_TRANSITION_TEMPLATE_ID,
  METRO_TERMINUS_NEW_TEMPLATE_ID,
  METRO_TERMINUS_OLD_TEMPLATE_ID,
  METRO_PLATFORM_SIGN_TEMPLATE_ID,
  METRO_STATION_NAME_NEW_TEMPLATE_ID,
  METRO_STATION_NAME_OLD_TEMPLATE_ID,
  NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID,
  ROAD_NAME_DIRECTION_TEMPLATE_ID,
} from './material-template-ids';
import {
  listMaterialTransitLines,
  listMaterialTransitStations,
  resolveTransitLineMaterialInput,
  resolveTransitStationMaterialInput,
  type MaterialTransitDirection,
  type MaterialTransitLineOption,
  type MaterialTransitStationLineOption,
  type MaterialTransitStationOption,
  type MaterialTransitStationSourceContext,
  type MaterialTransitTerminalRole,
} from './material-transit-source';
import {
  loadDefaultMaterialTransitNetworkSample,
  type MaterialTransitNetworkSample,
} from './material-transit-network-sample';
import {
  buildMetroWayfindingTemplateExamples,
  resolveMetroWayfindingExampleStyle,
  type MetroWayfindingExample,
  type MetroWayfindingExampleExit,
  type MetroWayfindingExampleFacility,
  type MetroWayfindingExampleLine,
  type MetroWayfindingExampleLineExits,
  type MetroWayfindingExampleStation,
} from './metro-wayfinding-examples';
import { fetchMtrPlatformNumbers } from './mtr-platform-numbers';
import {
  applyMetroWayfindingLocalStyleToExamples,
  describeMetroWayfindingRobotMaterialCities,
  isMetroWayfindingExampleAvailableForLocalStyle,
  resolveMetroWayfindingCityLocalStyleId,
  supportsMetroWayfindingCityRobotMaterial,
  type MetroWayfindingCityStyleId,
} from './metro-wayfinding-city-style';
import {
  METRO_WAYFINDING_TEMPLATE_ID,
  reverseMetroWayfindingLayout,
  serializeMetroWayfindingLayout,
  summarizeMetroWayfindingLayout,
  type MetroWayfindingTemplateStyle,
} from './metro-wayfinding';
import { readMaterialTransitOverview } from './transit-data';
import { readTransitStationDetails } from './transit-station-details';
import {
  getShenyangSampleStationProfile,
  getShenyangSampleStationProfileByNodeId,
  isShenyangSampleGroundStation,
} from './shenyang-sample-station-exits';
import {
  listMaterialTransitNetworkLines,
  listMaterialTransitNetworkLineStations,
} from './rmp-transit-network';
import { createTimedCache, createTimedKeyedCache } from './server-cache';
import { systemMaterialTemplateRecords } from './system-material-templates';

// ---------------------------------------------------------------------------
// 公共类型
// ---------------------------------------------------------------------------

export const qqBotMaterialKinds = [
  'road_sign',
  'address_sign',
  'bus_stop',
  'metro_line',
  'custom',
  'random',
] as const;

/** 指令族：random 表示全族随机；其余与模板 family 一一对应。 */
export type QqBotMaterialKind = (typeof qqBotMaterialKinds)[number];

/** 抽中模板后实际的族（不含 random）。 */
export type QqBotMaterialResolvedKind = Exclude<QqBotMaterialKind, 'random'>;

/**
 * 22 个系统模板的稳定 id 列表，同时也是候选池的全集。
 * 顺序固定：候选池按这个顺序构造，保证同一 seed 的结果可复现。
 */
export const qqBotMaterialTemplateIds = [
  ROAD_NAME_DIRECTION_TEMPLATE_ID,
  BUILDING_ADDRESS_TEMPLATE_ID,
  NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID,
  BUS_STOP_TERMINAL_TEMPLATE_ID,
  BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID,
  BUS_STOP_OVERVIEW_TEMPLATE_ID,
  BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID,
  BUS_STOP_DETAIL_TEMPLATE_ID,
  BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID,
  METRO_LINE_MAP_NEW_TEMPLATE_ID,
  METRO_LINE_MAP_OLD_TEMPLATE_ID,
  METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID,
  METRO_LINE_MAP_VERTICAL_OLD_TEMPLATE_ID,
  METRO_LINE_MAP_VERTICAL_TRANSITION_TEMPLATE_ID,
  METRO_TERMINUS_NEW_TEMPLATE_ID,
  METRO_TERMINUS_OLD_TEMPLATE_ID,
  METRO_STATION_NAME_NEW_TEMPLATE_ID,
  METRO_STATION_NAME_OLD_TEMPLATE_ID,
  METRO_DIRECTION_NEW_TEMPLATE_ID,
  METRO_DIRECTION_OLD_TEMPLATE_ID,
  METRO_PLATFORM_SIGN_TEMPLATE_ID,
  METRO_WAYFINDING_TEMPLATE_ID,
] as const;

export type QqBotMaterialTemplateId = (typeof qqBotMaterialTemplateIds)[number];

/**
 * 第一层模板入口：与工作台「模板与版式」的 templateGroups 保持一致，仅用于展示分组；
 * /盲盒 实际抽样按「真实对象 → 版式 → 样式」分层。地铁模板与导视牌共用同一个
 * 「地铁站」对象，所以抽到地铁站时先以 50% 决定是否抽导视牌，再在选中的组内决定
 * 模板；/地铁 的模板集合同样包含导视牌（见 orderQqBotMaterialCandidates）。
 */
export const qqBotMaterialTemplateEntries = [
  {
    id: 'road_sign',
    templateIds: [ROAD_NAME_DIRECTION_TEMPLATE_ID],
  },
  {
    id: 'address_sign',
    templateIds: [BUILDING_ADDRESS_TEMPLATE_ID, NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID],
  },
  {
    id: 'bus_stop',
    templateIds: [
      BUS_STOP_TERMINAL_TEMPLATE_ID,
      BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID,
      BUS_STOP_OVERVIEW_TEMPLATE_ID,
      BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID,
      BUS_STOP_DETAIL_TEMPLATE_ID,
    ],
  },
  {
    id: 'bus_stop_horizontal_detail',
    templateIds: [BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID],
  },
  {
    id: 'metro_line_map_vertical',
    templateIds: [
      METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID,
      METRO_LINE_MAP_VERTICAL_OLD_TEMPLATE_ID,
      METRO_LINE_MAP_VERTICAL_TRANSITION_TEMPLATE_ID,
    ],
  },
  {
    id: 'metro_line_map',
    templateIds: [
      METRO_LINE_MAP_NEW_TEMPLATE_ID,
      METRO_LINE_MAP_OLD_TEMPLATE_ID,
      METRO_TERMINUS_NEW_TEMPLATE_ID,
      METRO_TERMINUS_OLD_TEMPLATE_ID,
      METRO_STATION_NAME_NEW_TEMPLATE_ID,
      METRO_STATION_NAME_OLD_TEMPLATE_ID,
      METRO_DIRECTION_NEW_TEMPLATE_ID,
      METRO_DIRECTION_OLD_TEMPLATE_ID,
    ],
  },
  {
    id: 'metro_platform_sign',
    templateIds: [METRO_PLATFORM_SIGN_TEMPLATE_ID],
  },
  {
    id: 'metro_wayfinding',
    templateIds: [METRO_WAYFINDING_TEMPLATE_ID],
  },
] as const satisfies ReadonlyArray<{
  id: string;
  templateIds: readonly QqBotMaterialTemplateId[];
}>;

/**
 * 数据源：
 * - server：服务器真实公开数据（临东市线网）；
 * - sample：CGo OpenMap 沈阳示例线网（只开放地铁物料，卡片标注 AGPL-3.0 / ODbL）；
 * - openmap：CGo OpenMap 官方城市项目（1..12 个城市，只开放地铁物料）。
 */
export type QqBotMaterialDataSource = 'server' | 'sample' | 'openmap';

export type QqBotMaterialErrorCode =
  | 'invalid_request'
  | 'no_candidate'
  | 'source_unavailable'
  | 'sample_unavailable'
  | 'openmap_unavailable'
  /** OpenMap 城市没有已实现（或已确认可复用）的本地样式，随机物料不再抽该城市。 */
  | 'openmap_city_unsupported'
  | 'source_scope_limited'
  | 'render_timeout'
  | 'render_failed';

const qqBotMaterialErrorStatus: Record<QqBotMaterialErrorCode, number> = {
  invalid_request: 400,
  no_candidate: 404,
  source_unavailable: 503,
  sample_unavailable: 503,
  openmap_unavailable: 503,
  openmap_city_unsupported: 400,
  source_scope_limited: 400,
  render_timeout: 504,
  render_failed: 500,
};

/** 可识别的物料错误：路由据此返回 400/404/500/503。 */
export class QqBotMaterialError extends Error {
  readonly code: QqBotMaterialErrorCode;
  readonly status: number;

  constructor(code: QqBotMaterialErrorCode, message: string) {
    super(message);
    this.name = 'QqBotMaterialError';
    this.code = code;
    this.status = qqBotMaterialErrorStatus[code];
  }
}

/** 渲染请求（POST /api/qq-bot/materials/render 的 JSON 体）。 */
export interface QqBotMaterialRenderRequest {
  kind?: string;
  templateId?: string;
  dataSource?: string;
  seed?: string;
  /**
   * 仅 `dataSource: 'openmap'` 使用：CGo OpenMap 城市 id 列表（1..12 个，去重后）。
   * 每个 id 必须匹配 `^[a-z0-9][a-z0-9_-]{0,40}$`；其它数据源会忽略该字段。
   */
  cities?: string[];
  /** 预留：群共享 RMP 项目 id（P1 不实现，传了按 invalid_request 拒绝）。 */
  projectId?: string;
  /** 群/会话哈希，只用于限流；当前实现只有全局限流，故只做格式校验。 */
  session?: string;
}

/** 物料来源：server 不带许可；sample / openmap 必须带对应数据源的许可信息。 */
export interface QqBotMaterialSourceDescriptor {
  kind: 'server' | 'sample' | 'openmap';
  name: string;
  licenseName: string;
  licenseUrl: string;
}

/** 机器人 `signage` 卡片数据（PNG 由本模块给出，卡片版式由机器人侧拼）。 */
export interface QqBotMaterialCard {
  kind: QqBotMaterialResolvedKind;
  title: string;
  eyebrow: string;
  headline: string;
  subline: string;
  meta: string[];
  footer: string;
  /** 可选主题色，供机器人卡片渲染器使用。 */
  color?: string;
}

export interface QqBotMaterialRenderResult {
  png: Buffer;
  widthPx: number;
  heightPx: number;
  templateId: QqBotMaterialTemplateId;
  templateVersion: number;
  templateTitle: string;
  kind: QqBotMaterialResolvedKind;
  /** 二维码落地页路径用的模板短名，固定映射，不随画布变化。 */
  slug: string;
  /** 编号：类型前缀 + seed 前 4 位（LD / BL / BS / MS / ML / MW）。 */
  code: string;
  seed: string;
  card: QqBotMaterialCard;
  source: QqBotMaterialSourceDescriptor;
  /**
   * 出图用的完整画布与字段值：分享记录（方案 4.5 / 4.6）需要「模板 + 字段值 + 画布」
   * 才能在扫码后还原到工作台，这里一并给出，避免机器人再解析一遍数据。
   */
  canvas: MaterialCanvasConfig;
  input: Record<string, string>;
}

// ---------------------------------------------------------------------------
// 固定映射
// ---------------------------------------------------------------------------

/** 模板 → 抽中后的族。 */
const qqBotMaterialKindByTemplateId: Record<QqBotMaterialTemplateId, QqBotMaterialResolvedKind> = {
  [ROAD_NAME_DIRECTION_TEMPLATE_ID]: 'road_sign',
  [BUILDING_ADDRESS_TEMPLATE_ID]: 'address_sign',
  [NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID]: 'address_sign',
  [BUS_STOP_TERMINAL_TEMPLATE_ID]: 'bus_stop',
  [BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID]: 'bus_stop',
  [BUS_STOP_OVERVIEW_TEMPLATE_ID]: 'bus_stop',
  [BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID]: 'bus_stop',
  [BUS_STOP_DETAIL_TEMPLATE_ID]: 'bus_stop',
  [BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID]: 'bus_stop',
  [METRO_LINE_MAP_NEW_TEMPLATE_ID]: 'metro_line',
  [METRO_LINE_MAP_OLD_TEMPLATE_ID]: 'metro_line',
  [METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID]: 'metro_line',
  [METRO_LINE_MAP_VERTICAL_OLD_TEMPLATE_ID]: 'metro_line',
  [METRO_LINE_MAP_VERTICAL_TRANSITION_TEMPLATE_ID]: 'metro_line',
  [METRO_TERMINUS_NEW_TEMPLATE_ID]: 'metro_line',
  [METRO_TERMINUS_OLD_TEMPLATE_ID]: 'metro_line',
  [METRO_STATION_NAME_NEW_TEMPLATE_ID]: 'metro_line',
  [METRO_STATION_NAME_OLD_TEMPLATE_ID]: 'metro_line',
  [METRO_DIRECTION_NEW_TEMPLATE_ID]: 'metro_line',
  [METRO_DIRECTION_OLD_TEMPLATE_ID]: 'metro_line',
  [METRO_PLATFORM_SIGN_TEMPLATE_ID]: 'metro_line',
  [METRO_WAYFINDING_TEMPLATE_ID]: 'custom',
};

/**
 * 模板 → 二维码落地页短名（固定映射，供 `/m/<slug>/<shareId>` 复用）。
 * 说明：公交「横版线路详情」是整条线路的目录式站序，因此短名用 bus-stop-directory。
 */
const qqBotMaterialSlugByTemplateId: Record<QqBotMaterialTemplateId, string> = {
  [ROAD_NAME_DIRECTION_TEMPLATE_ID]: 'road',
  [BUILDING_ADDRESS_TEMPLATE_ID]: 'building',
  [NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID]: 'building-nostalgic',
  [BUS_STOP_TERMINAL_TEMPLATE_ID]: 'bus-stop-terminal',
  [BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID]: 'bus-stop-terminal-realistic',
  [BUS_STOP_OVERVIEW_TEMPLATE_ID]: 'bus-stop-overview',
  [BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID]: 'bus-stop-overview-realistic',
  [BUS_STOP_DETAIL_TEMPLATE_ID]: 'bus-stop-detail',
  [BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID]: 'bus-stop-directory',
  [METRO_LINE_MAP_NEW_TEMPLATE_ID]: 'metro-line-map',
  [METRO_LINE_MAP_OLD_TEMPLATE_ID]: 'metro-line-map-old',
  [METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID]: 'metro-line-map-vertical',
  [METRO_LINE_MAP_VERTICAL_OLD_TEMPLATE_ID]: 'metro-line-map-vertical-old',
  [METRO_LINE_MAP_VERTICAL_TRANSITION_TEMPLATE_ID]: 'metro-line-map-vertical-transition',
  [METRO_TERMINUS_NEW_TEMPLATE_ID]: 'metro-terminus',
  [METRO_TERMINUS_OLD_TEMPLATE_ID]: 'metro-terminus-old',
  [METRO_STATION_NAME_NEW_TEMPLATE_ID]: 'metro-station-name',
  [METRO_STATION_NAME_OLD_TEMPLATE_ID]: 'metro-station-name-old',
  [METRO_DIRECTION_NEW_TEMPLATE_ID]: 'metro-direction',
  [METRO_DIRECTION_OLD_TEMPLATE_ID]: 'metro-direction-old',
  [METRO_PLATFORM_SIGN_TEMPLATE_ID]: 'metro-platform',
  [METRO_WAYFINDING_TEMPLATE_ID]: 'metro-wayfinding',
};

/** 编号前缀：LD 路牌 / BL 楼牌 / BS 站牌 / MS 地铁站名类 / ML 线路图 / MW 导视牌。 */
const qqBotMaterialCodePrefixByTemplateId: Record<QqBotMaterialTemplateId, string> = {
  [ROAD_NAME_DIRECTION_TEMPLATE_ID]: 'LD',
  [BUILDING_ADDRESS_TEMPLATE_ID]: 'BL',
  [NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID]: 'BL',
  [BUS_STOP_TERMINAL_TEMPLATE_ID]: 'BS',
  [BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID]: 'BS',
  [BUS_STOP_OVERVIEW_TEMPLATE_ID]: 'BS',
  [BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID]: 'BS',
  [BUS_STOP_DETAIL_TEMPLATE_ID]: 'BS',
  [BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID]: 'BS',
  [METRO_LINE_MAP_NEW_TEMPLATE_ID]: 'ML',
  [METRO_LINE_MAP_OLD_TEMPLATE_ID]: 'ML',
  [METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID]: 'ML',
  [METRO_LINE_MAP_VERTICAL_OLD_TEMPLATE_ID]: 'ML',
  [METRO_LINE_MAP_VERTICAL_TRANSITION_TEMPLATE_ID]: 'ML',
  [METRO_TERMINUS_NEW_TEMPLATE_ID]: 'ML',
  [METRO_TERMINUS_OLD_TEMPLATE_ID]: 'ML',
  [METRO_STATION_NAME_NEW_TEMPLATE_ID]: 'MS',
  [METRO_STATION_NAME_OLD_TEMPLATE_ID]: 'MS',
  [METRO_DIRECTION_NEW_TEMPLATE_ID]: 'MS',
  [METRO_DIRECTION_OLD_TEMPLATE_ID]: 'MS',
  [METRO_PLATFORM_SIGN_TEMPLATE_ID]: 'MS',
  [METRO_WAYFINDING_TEMPLATE_ID]: 'MW',
};

const qqBotMaterialTitleByKind: Record<QqBotMaterialResolvedKind, string> = {
  road_sign: '随机路牌',
  address_sign: '随机楼牌',
  bus_stop: '随机站牌',
  metro_line: '随机地铁',
  custom: '随机导视牌',
};

const qqBotMaterialColorByKind: Record<QqBotMaterialResolvedKind, string> = {
  road_sign: '#004796',
  address_sign: '#0054C2',
  bus_stop: '#108433',
  metro_line: '#0A124D',
  custom: '#262626',
};

/** 物料卡主题色的最终兜底：与站内项目强调色一致。 */
const QQ_BOT_MATERIAL_PROJECT_ACCENT = '#168F78';

/**
 * 模板自带的固定主色：楼牌、公交站牌等模板没有颜色字段，
 * 但牌面本身有稳定的底色，抽中时卡面主题色优先跟随牌面。
 */
const qqBotMaterialOwnColorByTemplateId: Partial<Record<QqBotMaterialTemplateId, string>> = {
  [BUILDING_ADDRESS_TEMPLATE_ID]: '#0054C2',
  [NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID]: '#000099',
  [BUS_STOP_TERMINAL_TEMPLATE_ID]: '#108433',
  [BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID]: '#E28336',
  [BUS_STOP_OVERVIEW_TEMPLATE_ID]: '#073764',
  [BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID]: '#E28336',
  [BUS_STOP_DETAIL_TEMPLATE_ID]: '#1D2F78',
  [BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID]: '#E28336',
};

export const QQ_BOT_MATERIAL_FOOTER = '雨城通 · 随机生成，非正式物料';

const qqBotServerSource: QqBotMaterialSourceDescriptor = {
  kind: 'server',
  name: '临东市线网',
  licenseName: '',
  licenseUrl: '',
};

/** openmap 数据源级兜底描述：单个候选项会带上实际抽中城市的描述。 */
const qqBotOpenMapSource: QqBotMaterialSourceDescriptor = {
  kind: 'openmap',
  name: 'CGo OpenMap 官方城市数据',
  licenseName: OPENMAP_LICENSE_NAME,
  licenseUrl: OPENMAP_LICENSE_URL,
};

/** 画布目标长边：非方形 1024 px；1:1 方牌 640 px。 */
const qqBotMaterialTargetLongSidePx = 1024;
const qqBotMaterialSquareTargetLongSidePx = 640;

/** 随机抽样时最多重试的候选数：数据边缘情况（无门牌号 / 字形拒绝）时换一个再试。 */
const qqBotMaterialMaximumAttempts = 4;

/** 门牌候选最多逐条解析多少个地点（解析本身只做字符串处理，上限防极端数据拖慢）。 */
const qqBotMaterialMaximumAddressCandidates = 500;

/**
 * 物料链路整体软超时（网页端）。
 *
 * 必须**小于**机器人侧 `QQ_BOT_MATERIAL_TIMEOUT_MS`（默认 20 s），这样服务端可以
 * 先返回可读的 504 `render_timeout`，而不是让机器人统一显示「物料生成超时了」。
 * 覆盖范围：数据源加载 + 候选池装配 + 出图 + 分享短链落盘。
 */
export const QQ_BOT_MATERIAL_RENDER_TIMEOUT_MS = 18_000;

/** 单个 OpenMap 城市加载的软截止时间：超时只算该城市失败，其它城市照常出图。 */
const qqBotMaterialOpenMapCityLoadTimeoutMs = 14_000;

/** 示例线网（CGo 沈阳）冷加载的软截止时间。 */
const qqBotMaterialSampleLoadTimeoutMs = 15_000;

/** 候选池缓存：成功池 10 分钟；降级池 60 秒后重试，避免掩盖恢复。 */
const qqBotMaterialCandidatePoolCacheTtlMs = 10 * 60 * 1000;
const qqBotMaterialCandidatePoolDegradedTtlMs = 60 * 1000;
const qqBotMaterialCandidatePoolCacheMaximum = 8;

/** OpenMap 城市加载失败后的短负缓存：避免每次 /盲盒 都重新等网络超时。 */
const qqBotMaterialOpenMapCityFailureTtlMs = 45_000;

// ---------------------------------------------------------------------------
// 模板注册与固定映射读取
// ---------------------------------------------------------------------------

const qqBotMaterialTemplateById = new Map<string, MaterialTemplateVersion>();
for (const record of systemMaterialTemplateRecords) {
  const version = record.versions.find((item) => item.status === 'published') ?? record.versions[0];
  if (version) {
    qqBotMaterialTemplateById.set(record.id, version);
  }
}

function isQqBotMaterialTemplateId(value: string): value is QqBotMaterialTemplateId {
  return (qqBotMaterialTemplateIds as readonly string[]).includes(value);
}

/** 读取系统模板已发布版本；未知模板 id 返回 undefined。 */
export function findQqBotMaterialTemplate(templateId: string): MaterialTemplateVersion | undefined {
  return qqBotMaterialTemplateById.get(templateId);
}

/** 读取系统模板已发布版本；未知或未注册直接抛 invalid_request。 */
export function resolveQqBotMaterialTemplate(templateId: string): MaterialTemplateVersion {
  const template = findQqBotMaterialTemplate(templateId);
  if (!template) {
    throw new QqBotMaterialError('invalid_request', `未知的物料模板：${templateId}。`);
  }
  return template;
}

/** 模板所属的指令族。 */
export function resolveQqBotMaterialKind(
  templateId: QqBotMaterialTemplateId,
): QqBotMaterialResolvedKind {
  return qqBotMaterialKindByTemplateId[templateId];
}

/**
 * 模板是否属于某个指令族。
 *
 * `/地铁`（metro_line）同时包含导视牌（custom）：机器人菜单与文档一直把
 * 导视牌算在 `/地铁` 里，随机池也按同一个「地铁站」对象抽样。
 */
export function isQqBotMaterialTemplateInKind(
  templateId: QqBotMaterialTemplateId,
  kind: QqBotMaterialKind,
): boolean {
  if (kind === 'random') {
    return true;
  }
  const templateKind = resolveQqBotMaterialKind(templateId);
  if (kind === 'metro_line') {
    return templateKind === 'metro_line' || templateKind === 'custom';
  }
  return templateKind === kind;
}

/** 指令族实际会抽取的模板集合（random 返回全集）。 */
export function resolveQqBotMaterialTemplateIds(
  kind: QqBotMaterialKind,
): QqBotMaterialTemplateId[] {
  return qqBotMaterialTemplateIds.filter((templateId) =>
    isQqBotMaterialTemplateInKind(templateId, kind),
  );
}

// ---------------------------------------------------------------------------
// OpenMap 沈阳以外数据源：只开放已有本地样式能力的模板
// ---------------------------------------------------------------------------

/**
 * 沈阳的 OpenMap 官方城市 id。
 *
 * 只有 `shenyang` 与「沈阳示例（sample）」等价：沈阳标准样式就是当地样式，
 * 全部地铁模板可用；沈阳以外城市只开放本地样式模板（当前＝导视牌）。
 * 机器人侧同名常量见 `integrations/qq-bot/src/material-sources.mjs` 的
 * `MATERIAL_SHENYANG_CITY_ID`，两边口径必须一致。
 */
export const QQ_BOT_MATERIAL_SHENYANG_CITY_ID = 'shenyang';

export interface QqBotMaterialOpenMapScope {
  /** true：城市列表里没有沈阳，只有「本地样式」模板可用（当前＝导视牌）。 */
  restrictedToWayfinding: boolean;
  /** 列表里是否含沈阳：含沈阳时全部地铁模板可用（按城市分别生效）。 */
  includesShenyang: boolean;
}

/**
 * 已有「本地样式还原」能力的模板：沈阳以外的城市只开放这些模板。
 *
 * 口径（2026-11-30 合并数据源后）：非沈阳城市只出「能按当地样式渲染」的物料，
 * 当前唯一实现是导视牌的「本地样式」（北京经典近似，见 metro-wayfinding-city-style.ts；
 * 大连 / 长春 / 哈尔滨用沈阳默认底色的变体）。以后线路图 / 站牌等模板补齐本地样式
 * （或确认沈阳标准可直接当本地样式）时，把模板 id 加进这个集合即可，
 * 请求校验与候选池会自动放开，不需要再改判定逻辑。
 */
export const qqBotMaterialLocalStyleTemplateIds: ReadonlySet<QqBotMaterialTemplateId> = new Set([
  METRO_WAYFINDING_TEMPLATE_ID,
]);

/**
 * 该城市是否有这个模板的本地样式口径。
 *
 * 沈阳：沈阳标准就是当地样式，全部模板可用；其它城市：只有本地样式能力集合里的模板可用。
 */
export function citySupportsLocalStyleTemplate(
  cityId: string,
  templateId: QqBotMaterialTemplateId,
): boolean {
  if (
    String(cityId ?? '')
      .trim()
      .toLowerCase() === QQ_BOT_MATERIAL_SHENYANG_CITY_ID
  ) {
    return true;
  }
  return qqBotMaterialLocalStyleTemplateIds.has(templateId);
}

/**
 * 非沈阳城市的本地样式 id（渲染时套用）。
 *
 * 口径（2026-12-01 用户要求）：机器人随机物料的 OpenMap 数据源**只从已有本地样式、
 * 或已确认可直接复用其他城市样式的城市抽取**。城市 → 样式登记表在
 * `metro-wayfinding-city-style.ts` 的 `METRO_WAYFINDING_CITY_LOCAL_STYLES`；
 * 未登记城市返回 `null`（由候选池过滤成 `openmap_city_unsupported`，不再拿北京经典冒充当地样式）。
 * 沈阳返回 `null`，表示沿用沈阳标准（沈阳走示例线网口径，不受这条限制）。
 */
export function resolveOpenMapCityLocalStyle(cityId: string): MetroWayfindingCityStyleId | null {
  return resolveMetroWayfindingCityLocalStyleId(cityId);
}

/** 机器人提示文案里列出的「可抽物料城市」：已登记且允许机器人抽取的本地样式城市中文名。 */
export function describeQqBotMaterialLocalStyleCities(): string {
  return describeMetroWayfindingRobotMaterialCities();
}

/**
 * 城市 id 是否满足机器人随机物料的 OpenMap 抽取条件：
 * - 沈阳：示例线网口径（数据源切换时已统一存成 sample），这里视为满足；
 * - 其它城市：必须已登记本地样式（2026-12-02 起福州也纳入，公开依据不足的部分按近似还原处理）。
 */
export function isQqBotMaterialOpenMapCitySupported(cityId: string): boolean {
  return supportsMetroWayfindingCityRobotMaterial(cityId);
}

/**
 * 判定「只有本地样式模板可用」的 OpenMap 数据源。
 *
 * 口径：
 * - 只对 `dataSource === 'openmap'` 生效；不传 dataSource 时按 openmap 口径判断，
 *   方便离线单测。sample / server 永不触发。
 * - 城市列表里**没有沈阳**时才为 true（多城混选含沈阳 → false，沈阳仍出全部模板，
 *   非沈阳城市在候选池里按 `citySupportsLocalStyleTemplate` 单独收敛）。
 * - `cities` 为空不触发：openmap 空城市在请求校验阶段已经报 invalid_request。
 */
export function resolveQqBotMaterialOpenMapScope(
  input: {
    dataSource?: string;
    cities?: readonly string[];
  } = {},
): QqBotMaterialOpenMapScope {
  if (input.dataSource !== undefined && input.dataSource !== 'openmap') {
    return { restrictedToWayfinding: false, includesShenyang: false };
  }
  const cities = Array.isArray(input.cities) ? input.cities : [];
  const includesShenyang = cities.some(
    (cityId) => String(cityId).trim().toLowerCase() === QQ_BOT_MATERIAL_SHENYANG_CITY_ID,
  );
  return {
    restrictedToWayfinding: cities.length > 0 && !includesShenyang,
    includesShenyang,
  };
}

/**
 * 地铁族模板：sample / openmap 一律只开放这些族。
 * openmap 不含沈阳时，会再按 `qqBotMaterialLocalStyleTemplateIds` 收敛到本地样式模板。
 */
const qqBotMaterialTransitScopeKinds: ReadonlySet<QqBotMaterialResolvedKind> = new Set([
  'metro_line',
  'custom',
]);

const qqBotMaterialSampleScopeLimitedMessage =
  '示例线网只支持地铁线路图与地铁导视牌，其它物料请切回服务器数据源。';

const qqBotMaterialOpenMapScopeLimitedMessage =
  'CGo OpenMap 官方城市数据只支持地铁线路图与地铁导视牌，其它物料请切回服务器数据源。';

/**
 * 沈阳以外 OpenMap 的明确提示：只支持本地样式模板（当前＝导视牌），其它模板尚未覆盖。
 * 机器人侧对应用户提示文案 `OPENMAP_WAYFINDING_ONLY_TEXT`。
 */
const qqBotMaterialOpenMapWayfindingOnlyMessage =
  'CGo OpenMap 官方城市数据：沈阳以外城市只出导视牌并套本地样式（线路图 / 站牌 / 路牌等的本地样式还原尚未覆盖），其它物料请切回服务器数据源或选择沈阳。';

/**
 * 推导一次请求最终生效的 kind 与模板集合（纯函数，normalize 与离线校验共用）。
 *
 * OpenMap 的取舍（2026-11-30 合并「开放地图」到 `/数据源` 后）：
 * - 城市列表含沈阳：全部地铁模板可用；不含沈阳：只开放本地样式模板（当前＝导视牌）；
 * - 多城混选不再整单限制：沈阳城市出全部模板，非沈阳城市在候选池里逐个收敛；
 * - `/盲盒`（random）保持 random，由候选池按城市决定每个城市能出哪些模板；
 * - `/地铁`（metro_line）在「只有非沈阳城市」时映射为 custom（导视牌族），
 *   保证 `/地铁` 仍能出本地样式导视牌；
 * - 路牌 / 楼牌 / 站牌等其它 kind，以及显式指定不可用模板的请求，直接
 *   `source_scope_limited`（沿用机器人提示文案口径）。
 *
 * sample / server 不触发上述限制，仅保留原有的「只开放地铁族」过滤，行为不变。
 */
export function resolveQqBotMaterialRequestTemplateScope(input: {
  kind: QqBotMaterialKind;
  dataSource: QqBotMaterialDataSource;
  cities?: readonly string[];
  /** 请求显式指定的模板（调用方已校验它是已知模板 id）。 */
  templateId?: QqBotMaterialTemplateId;
}): { kind: QqBotMaterialKind; templateIds: QqBotMaterialTemplateId[] } {
  if (input.templateId && !isQqBotMaterialTemplateInKind(input.templateId, input.kind)) {
    throw new QqBotMaterialError(
      'invalid_request',
      `模板 ${input.templateId} 不属于 ${input.kind} 族，请检查 kind 与 templateId 的对应关系。`,
    );
  }
  const templateIds = input.templateId
    ? [input.templateId]
    : resolveQqBotMaterialTemplateIds(input.kind);

  if (input.dataSource !== 'sample' && input.dataSource !== 'openmap') {
    return { kind: input.kind, templateIds };
  }
  const scopeLimitedMessage =
    input.dataSource === 'sample'
      ? qqBotMaterialSampleScopeLimitedMessage
      : qqBotMaterialOpenMapScopeLimitedMessage;
  // openmap 的提示口径：不含沈阳时连「地铁线路图」也不支持，统一用本地样式文案。
  const openMapScope =
    input.dataSource === 'openmap'
      ? resolveQqBotMaterialOpenMapScope({
          dataSource: input.dataSource,
          cities: input.cities,
        })
      : null;
  const openMapScopeLimitedMessage = openMapScope?.includesShenyang
    ? qqBotMaterialOpenMapScopeLimitedMessage
    : qqBotMaterialOpenMapWayfindingOnlyMessage;
  if (input.kind !== 'random' && input.kind !== 'metro_line' && input.kind !== 'custom') {
    throw new QqBotMaterialError(
      'source_scope_limited',
      input.dataSource === 'openmap' ? openMapScopeLimitedMessage : scopeLimitedMessage,
    );
  }
  const transitTemplates = templateIds.filter((templateId) =>
    qqBotMaterialTransitScopeKinds.has(resolveQqBotMaterialKind(templateId)),
  );
  if (!transitTemplates.length) {
    throw new QqBotMaterialError('source_scope_limited', scopeLimitedMessage);
  }
  if (input.dataSource === 'sample') {
    return { kind: input.kind, templateIds: transitTemplates };
  }

  // openmap：含沈阳 → 全部地铁模板；不含沈阳 → 只留本地样式模板。
  const includesShenyang = openMapScope?.includesShenyang === true;
  const allowedTemplates = transitTemplates.filter(
    (templateId) => includesShenyang || qqBotMaterialLocalStyleTemplateIds.has(templateId),
  );
  if (!allowedTemplates.length) {
    throw new QqBotMaterialError('source_scope_limited', qqBotMaterialOpenMapWayfindingOnlyMessage);
  }
  if (openMapScope?.restrictedToWayfinding && input.kind === 'metro_line') {
    return { kind: 'custom', templateIds: allowedTemplates };
  }
  return { kind: input.kind, templateIds: allowedTemplates };
}

/** 模板的二维码短名（固定映射）。 */
export function resolveQqBotMaterialSlug(templateId: QqBotMaterialTemplateId): string {
  return qqBotMaterialSlugByTemplateId[templateId];
}

/** 模板的编号前缀（LD / BL / BS / MS / ML / MW）。 */
export function resolveQqBotMaterialCodePrefix(templateId: QqBotMaterialTemplateId): string {
  return qqBotMaterialCodePrefixByTemplateId[templateId];
}

/**
 * 按 seed 归一化：纯十六进制原样小写；其它合法字符取 sha256 前 32 位。
 * 不传 seed 时生成 6 位十六进制。
 */
export function normalizeQqBotMaterialSeed(seed?: string): string {
  if (seed === undefined) {
    return randomInt(0, 0x1000000).toString(16).padStart(6, '0');
  }
  const trimmed = seed.trim();
  if (!/^[0-9A-Za-z_-]{1,64}$/u.test(trimmed)) {
    throw new QqBotMaterialError(
      'invalid_request',
      'seed 只允许 1-64 位字母、数字、下划线或短横线。',
    );
  }
  if (/^[0-9a-fA-F]{1,64}$/u.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return createHash('sha256').update(trimmed, 'utf8').digest('hex').slice(0, 32);
}

/** 编号 = 类型前缀 + seed 前 4 位（大写）。 */
export function buildQqBotMaterialCode(templateId: QqBotMaterialTemplateId, seed: string): string {
  const suffix = seed.slice(0, 4).toUpperCase().padEnd(4, '0');
  return `${resolveQqBotMaterialCodePrefix(templateId)}-${suffix}`;
}

// ---------------------------------------------------------------------------
// seed → 确定性随机（sha256 + xorshift128）
// ---------------------------------------------------------------------------

/** 物料随机数发生器：同一 seed + 族得到同一条序列。 */
export interface QqBotMaterialRandom {
  nextUint32(): number;
  /** 返回 [0, maxExclusive) 的整数；maxExclusive 必须为正整数。 */
  nextInt(maxExclusive: number): number;
}

/**
 * 用 `sha256(seed + kind)` 的 4 个 32 位字初始化 xorshift128。
 * 用拒绝采样消除取模偏差，保证候选抽样均匀。
 */
export function createQqBotMaterialRandom(seed: string, kind: string): QqBotMaterialRandom {
  const digest = createHash('sha256').update(`${seed}${kind}`, 'utf8').digest();
  let stateX = digest.readUInt32LE(0);
  let stateY = digest.readUInt32LE(4);
  let stateZ = digest.readUInt32LE(8);
  let stateW = digest.readUInt32LE(12);
  if ((stateX | stateY | stateZ | stateW) === 0) {
    stateX = 0x9e3779b9;
  }

  const nextUint32 = (): number => {
    const t = (stateX ^ (stateX << 11)) >>> 0;
    stateX = stateY;
    stateY = stateZ;
    stateZ = stateW;
    stateW = (stateW ^ (stateW >>> 19) ^ t ^ (t >>> 8)) >>> 0;
    return stateW;
  };

  return {
    nextUint32,
    nextInt(maxExclusive: number): number {
      if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
        throw new Error('随机抽样范围必须是正整数。');
      }
      const range = 0x1_0000_0000;
      const limit = range - (range % maxExclusive);
      let value = nextUint32();
      while (value >= limit) {
        value = nextUint32();
      }
      return value % maxExclusive;
    },
  };
}

function pickSeeded<T>(rng: QqBotMaterialRandom, values: readonly T[]): T {
  if (!values.length) {
    throw new MaterialCandidateRejectedError('没有可用的候选数据。');
  }
  return values[rng.nextInt(values.length)]!;
}

// ---------------------------------------------------------------------------
// 画布、渲染与后处理
// ---------------------------------------------------------------------------

/**
 * 按模板 defaultCanvas（或导视牌示例工程画布）计算聊天图用画布：
 * - 目标长边 1024 px；1:1 方牌给 640 px（bus-stop 方块 / 站台牌）；
 * - 6:1 线路图约 170 px/m（长边 1020），1:2.5 竖版约 409 px/m，2:1 给 512 px/m；
 * - 关闭瓦片对齐，避免 128 px 取整后长边超出目标。
 */
export function resolveQqBotMaterialCanvas(
  template: MaterialTemplateVersion,
  baseCanvas: MaterialCanvasConfig = template.defaultCanvas,
): MaterialCanvasConfig {
  const longSideM = Math.max(baseCanvas.widthM, baseCanvas.heightM, 1e-6);
  const shortSideM = Math.min(baseCanvas.widthM, baseCanvas.heightM);
  // 1:1 方牌（1m×1m 公交方块、4m×4m 站台牌）单独给 640 长边，避免 4m 方牌被拉到 4096。
  const square = Math.abs(longSideM - shortSideM) / longSideM < 0.01;
  const targetLongSidePx = square
    ? qqBotMaterialSquareTargetLongSidePx
    : qqBotMaterialTargetLongSidePx;
  const pxPerMeter = Math.max(
    MATERIAL_CANVAS_MIN_PX_PER_METER,
    Math.floor(targetLongSidePx / longSideM),
  );
  return { ...baseCanvas, pxPerMeter, alignToTile: false };
}

/**
 * 牌面后处理：
 * 路牌模板 2m×1m 中牌面位于下半部，聊天图裁掉上半部空白后再交给机器人，
 * 避免出现「上半张白纸」；其它模板原样返回。
 */
export async function postProcessQqBotMaterialPng(input: {
  templateId: QqBotMaterialTemplateId;
  png: Buffer;
  widthPx: number;
  heightPx: number;
}): Promise<{ png: Buffer; widthPx: number; heightPx: number }> {
  if (input.templateId !== ROAD_NAME_DIRECTION_TEMPLATE_ID) {
    return { png: input.png, widthPx: input.widthPx, heightPx: input.heightPx };
  }
  const cropTop = Math.floor(input.heightPx / 2);
  const heightPx = input.heightPx - cropTop;
  if (cropTop <= 0 || heightPx <= 0) {
    return { png: input.png, widthPx: input.widthPx, heightPx: input.heightPx };
  }
  const png = await sharp(input.png)
    .extract({ left: 0, top: cropTop, width: input.widthPx, height: heightPx })
    .png()
    .toBuffer();
  return { png, widthPx: input.widthPx, heightPx };
}

// ---------------------------------------------------------------------------
// 卡片文案
// ---------------------------------------------------------------------------

interface MaterialCardSummary {
  headline: string;
  subline: string;
  /** 模板相关的附加 meta 行（编号 / 数据来源 / 模板名由公共层拼）。 */
  meta?: string[];
  color?: string;
}

interface PreparedMaterial {
  values: Record<string, string>;
  /** 导视牌示例自带画布；其它模板用 defaultCanvas。 */
  canvasBase?: MaterialCanvasConfig;
  summary: MaterialCardSummary;
  /** 多城市数据源（openmap）用：该候选实际指向的城市来源描述。 */
  source?: QqBotMaterialSourceDescriptor;
}

function describeQqBotMaterialSourceLabel(
  kind: QqBotMaterialResolvedKind,
  source: QqBotMaterialSourceDescriptor,
): string {
  if (source.kind === 'sample') {
    // 方案 4.6：示例线网的卡面必须同时展示名称、许可与来源站。
    // 示例线网已切到 CGo OpenMap 沈阳（AGPL-3.0 / ODbL），来源站不再是 railmapgen.org。
    return `${source.name} · ${source.licenseName} · centralgo.site`;
  }
  if (source.kind === 'openmap') {
    // openmap 与示例线网同口径：卡片必须展示城市名称、许可与官方来源站。
    return `${source.name} · ${source.licenseName} · centralgo.site`;
  }
  switch (kind) {
    case 'road_sign':
      return '临东市地图道路标记';
    case 'address_sign':
      return '临东市地图地点与已发布 POI 地址';
    case 'bus_stop':
      return '临东市已发布公交线路与站点';
    default:
      return '临东市已发布地铁线路';
  }
}

const qqBotMaterialDateFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: 'numeric',
  day: 'numeric',
});

function formatQqBotMaterialMonthDay(date: Date): string {
  const parts = Object.fromEntries(
    qqBotMaterialDateFormatter
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  return `${parts.month ?? '1'}月${parts.day ?? '1'}日`;
}

function normalizeMaterialHexColor(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^#[0-9a-fA-F]{6}$/u.test(text) ? text.toLowerCase() : undefined;
}

/**
 * 卡面主题色优先级：
 * 1. 线路色（地铁 / 公交线路素材）；
 * 2. 物料自己的颜色或背景色（路牌 signColor、导视牌 backgroundColor、模板固定底色）；
 * 3. 项目强调色兜底。
 */
export function resolveQqBotMaterialThemeColor(input: {
  templateId: QqBotMaterialTemplateId;
  values?: Record<string, string>;
  lineColor?: string;
  backgroundColor?: string;
}): string {
  const fromValues = input.values
    ? [input.values.accentColor, input.values.signColor, input.values.backgroundColor]
    : [];
  const candidates = [input.lineColor, ...fromValues, input.backgroundColor];
  for (const candidate of candidates) {
    const color = normalizeMaterialHexColor(candidate);
    if (color) {
      return color;
    }
  }
  return (
    qqBotMaterialOwnColorByTemplateId[input.templateId] ?? QQ_BOT_MATERIAL_PROJECT_ACCENT
  ).toLowerCase();
}

function buildQqBotMaterialCard(input: {
  template: MaterialTemplateVersion;
  kind: QqBotMaterialResolvedKind;
  code: string;
  source: QqBotMaterialSourceDescriptor;
  summary: MaterialCardSummary;
}): QqBotMaterialCard {
  const meta = [
    `编号 ${input.code} · 数据来自${describeQqBotMaterialSourceLabel(input.kind, input.source)}`,
    ...(input.summary.meta ?? []),
    `模板：${input.template.title}（v${input.template.version}）`,
  ].slice(0, 4);
  return {
    kind: input.kind,
    title: qqBotMaterialTitleByKind[input.kind],
    eyebrow: `城市物料盲盒 · ${formatQqBotMaterialMonthDay(new Date())}`,
    headline: input.summary.headline,
    subline: input.summary.subline,
    meta,
    footer: QQ_BOT_MATERIAL_FOOTER,
    color: normalizeMaterialHexColor(input.summary.color) ?? QQ_BOT_MATERIAL_PROJECT_ACCENT,
  };
}

function resolveTemplateFieldOptionLabel(
  template: MaterialTemplateVersion,
  fieldKey: string,
  value: string,
): string {
  const field = template.fields.find((item) => item.key === fieldKey);
  return field?.options?.find((option) => option.value === value)?.label ?? value;
}

const qqBotTransitDirectionLabel: Record<MaterialTransitDirection, string> = {
  east: '东',
  west: '西',
  north: '北',
  south: '南',
};

function formatBusStopDirectionLabel(direction: MaterialTransitDirection): string {
  return `${qqBotTransitDirectionLabel[direction]}向`;
}

// ---------------------------------------------------------------------------
// 候选池内部结构
// ---------------------------------------------------------------------------

interface MaterialCandidate {
  templateId: QqBotMaterialTemplateId;
  template: MaterialTemplateVersion;
  /**
   * 第一层抽样对象：道路、带门牌号的地点、公交站方向、地铁线路或导视牌站点。
   * 同一条数据对象只出现一次，保证「先抽对象」时不会被模板候选数量加权。
   */
  objectKey: string;
  /** 第二层版式：同一对象可套用的不同版式（如公交始发终到 / 线路概览 / 线路详情）。 */
  layoutKey: string;
  /** 第三层样式：同一版式的新旧、方块 / 拟真、默认 / 怀旧等变体。 */
  styleKey: string;
  /** multi-city 数据源（openmap）用：该候选实际指向的城市来源描述。 */
  source?: QqBotMaterialSourceDescriptor;
  prepare(rng: QqBotMaterialRandom): Promise<PreparedMaterial>;
}

/** 版式 → 样式：一个版式下的新旧 / 拟真等变体再等概率抽取。 */
const qqBotMaterialLayoutStyleByTemplateId: Record<
  QqBotMaterialTemplateId,
  { layoutKey: string; styleKey: string }
> = {
  [ROAD_NAME_DIRECTION_TEMPLATE_ID]: { layoutKey: 'road-name', styleKey: 'default' },
  [BUILDING_ADDRESS_TEMPLATE_ID]: { layoutKey: 'building-address', styleKey: 'default' },
  [NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID]: {
    layoutKey: 'building-address',
    styleKey: 'nostalgic',
  },
  [BUS_STOP_TERMINAL_TEMPLATE_ID]: { layoutKey: 'bus-terminal', styleKey: 'block' },
  [BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID]: { layoutKey: 'bus-terminal', styleKey: 'realistic' },
  [BUS_STOP_OVERVIEW_TEMPLATE_ID]: { layoutKey: 'bus-overview', styleKey: 'block' },
  [BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID]: { layoutKey: 'bus-overview', styleKey: 'realistic' },
  [BUS_STOP_DETAIL_TEMPLATE_ID]: { layoutKey: 'bus-detail', styleKey: 'vertical' },
  [BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID]: {
    layoutKey: 'bus-detail-horizontal',
    styleKey: 'horizontal',
  },
  [METRO_LINE_MAP_NEW_TEMPLATE_ID]: { layoutKey: 'metro-line-map', styleKey: 'new' },
  [METRO_LINE_MAP_OLD_TEMPLATE_ID]: { layoutKey: 'metro-line-map', styleKey: 'classic' },
  [METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID]: {
    layoutKey: 'metro-line-map-vertical',
    styleKey: 'new',
  },
  [METRO_LINE_MAP_VERTICAL_OLD_TEMPLATE_ID]: {
    layoutKey: 'metro-line-map-vertical',
    styleKey: 'classic',
  },
  [METRO_LINE_MAP_VERTICAL_TRANSITION_TEMPLATE_ID]: {
    layoutKey: 'metro-line-map-vertical',
    styleKey: 'transition',
  },
  [METRO_TERMINUS_NEW_TEMPLATE_ID]: { layoutKey: 'metro-terminus', styleKey: 'new' },
  [METRO_TERMINUS_OLD_TEMPLATE_ID]: { layoutKey: 'metro-terminus', styleKey: 'classic' },
  [METRO_STATION_NAME_NEW_TEMPLATE_ID]: { layoutKey: 'metro-station-name', styleKey: 'new' },
  [METRO_STATION_NAME_OLD_TEMPLATE_ID]: { layoutKey: 'metro-station-name', styleKey: 'classic' },
  [METRO_DIRECTION_NEW_TEMPLATE_ID]: { layoutKey: 'metro-direction', styleKey: 'new' },
  [METRO_DIRECTION_OLD_TEMPLATE_ID]: { layoutKey: 'metro-direction', styleKey: 'classic' },
  [METRO_PLATFORM_SIGN_TEMPLATE_ID]: { layoutKey: 'metro-platform', styleKey: 'single' },
  // 导视牌在候选池里按新版 / 旧版各建一个候选，这里的 styleKey 只是默认展示值。
  [METRO_WAYFINDING_TEMPLATE_ID]: {
    layoutKey: 'metro-wayfinding',
    styleKey: 'wayfinding-modern',
  },
};

/** 导视牌样式层：新版 / 旧版各占一半，与工作台模板库的切换口径一致。 */
const qqBotMaterialWayfindingStyles = [
  { styleKey: 'wayfinding-modern', style: 'modern' },
  { styleKey: 'wayfinding-classic', style: 'classic' },
] as const satisfies ReadonlyArray<{ styleKey: string; style: MetroWayfindingTemplateStyle }>;

export function resolveQqBotMaterialSamplingKeys(templateId: QqBotMaterialTemplateId): {
  layoutKey: string;
  styleKey: string;
} {
  return qqBotMaterialLayoutStyleByTemplateId[templateId];
}

/** 候选项在数据层面被排除（例如没有门牌号 / 导视牌示例为空）：换一个候选重试。 */
class MaterialCandidateRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MaterialCandidateRejectedError';
  }
}

interface QqBotMaterialCandidatePool {
  candidates: MaterialCandidate[];
  /** 数据源级失败信息：都为空说明数据本身可用，只是不满足模板条件。 */
  loadErrors: string[];
  /** 每个模板因数据条件无法进入候选池的原因（用于 404 文案）。 */
  unavailableReasons: string[];
  source: QqBotMaterialSourceDescriptor;
}

/** 服务器数据上下文：按需加载，避免 /路牌 也去拉整张线网。 */
interface ServerMaterialDataSet {
  locations?: MaterialLocationOption[];
  locationsError?: string;
  addressEntries?: AddressMaterialEntry[];
  addressError?: string;
  transitLines?: MaterialTransitLineOption[];
  transitLinesError?: string;
  transitStations?: MaterialTransitStationOption[];
  /** 与 transitStations 同批加载，prepare 不再重新拉地图、构造站表或换用实时线网。 */
  transitStationContext?: MaterialTransitStationSourceContext;
  transitStationsError?: string;
  stationDetails?: TransitStationDetailSnapshot[];
  stationDetailsError?: string;
}

interface AddressMaterialEntry {
  locationId: string;
  buildingNumber: string;
  buildingSuffix: string;
}

interface BusStopDirectionGroup {
  station: MaterialTransitStationOption;
  direction: MaterialTransitDirection;
  /** 已按线路 id 去重（同一条线路可能同时有上下行两条站序记录）。 */
  lines: MaterialTransitStationLineOption[];
}

interface TransitMaterialLine {
  lineKey: string;
  label: string;
  secondaryLabel?: string;
  color: string;
  stations: Array<{ id: string; name: string }>;
}

/** 构造导视牌示例时 lines 需要可增量 push；对外的示例类型是 readonly。 */
interface MutableWayfindingStation {
  name: string;
  /** OpenMap 节点 id：香港按站拉取实时站台编号用。 */
  nodeId?: string;
  secondaryName?: string;
  lines: MetroWayfindingExampleLine[];
  exits?: MetroWayfindingExampleExit[];
  lineExits?: MetroWayfindingExampleLineExits[];
  overGround?: boolean;
  /** 站内设施（OpenMap data_facilities.js）：站台设施类模板按实际设施拆牌。 */
  facilities?: MetroWayfindingExampleFacility[];
}

/** 地铁站对象上的线路上下文：server 用 stationSourceId，sample / openmap 用 nodeId。 */
interface MetroStationLineLink {
  /** server 是线路 id，sample / openmap 是 lineKey。 */
  id: string;
  name: string;
  color?: string;
  stationSourceId?: string;
  nodeId?: string;
  /** 该站之后是否还有站（方向 / 站台版式需要「下一站」）。 */
  hasNextStation: boolean;
  /** 线路总站数，用于卡片摘要。 */
  stationCount: number;
}

/**
 * 第一层地铁对象：一个地铁站（按站名合并，换乘站只算一个对象）。
 *
 * 地铁模板和导视牌必须共用 `metro:<站名>` 这个 objectKey，`/盲盒` 的
 * 「同一地铁站先 50% 决定是否抽导视牌」才会生效；两边各建一个对象的话，
 * orderQqBotMaterialCandidates 里的 50% 分支永远不会触发。
 *
 * openmap 多城市候选把城市前缀放进 objectKey（`metro:<城市id>:<站名>`），
 * 保证不同城市的同名站不会被合并，50% 逻辑仍按城市独立生效。
 */
interface MetroStationObject {
  name: string;
  lines: MetroStationLineLink[];
}

interface TransitMaterialDataSet {
  /** sample 是沈阳示例快照；openmap 是单个城市项目的快照。 */
  snapshot: MaterialTransitNetworkSnapshot;
  lines: TransitMaterialLine[];
  wayfindingStations: MetroWayfindingExampleStation[];
  /** 站点 → 允许套用旧版 / 过渡样式的线路键；openmap 传空 Map（不提供旧版样式）。 */
  legacyStyleLineKeysByStation: Map<string, Set<string>>;
}

/** openmap 城市里明显不是地铁的线路：中国铁路 / 有轨电车 / 磁浮 / 索道等。 */
const qqBotMaterialOpenMapNonMetroLinePattern =
  /中国铁路|国铁|有轨|电车|铁路|磁浮|磁悬|索道|轮渡|缆车/u;

const qqBotTransitDirections: readonly MaterialTransitDirection[] = [
  'east',
  'west',
  'north',
  'south',
];

// ---------------------------------------------------------------------------
// 服务器数据加载
// ---------------------------------------------------------------------------

async function loadServerMaterialDataSet(needs: {
  locations: boolean;
  address: boolean;
  transitLines: boolean;
  transitStations: boolean;
  stationDetails: boolean;
}): Promise<ServerMaterialDataSet> {
  const data: ServerMaterialDataSet = {};
  const tasks: Array<Promise<void>> = [];
  if (needs.locations || needs.address) {
    tasks.push(
      listMaterialLocations().then(
        (value) => {
          data.locations = value;
        },
        (error: unknown) => {
          data.locationsError = describeError(error);
        },
      ),
    );
  }
  if (needs.transitLines) {
    tasks.push(
      listMaterialTransitLines().then(
        (value) => {
          data.transitLines = value;
        },
        (error: unknown) => {
          data.transitLinesError = describeError(error);
        },
      ),
    );
  }
  if (needs.transitStations) {
    tasks.push(
      readMaterialTransitOverview()
        .then(async (overview) => {
          const stations = await listMaterialTransitStations({ overview });
          data.transitStations = stations;
          data.transitStationContext = { stations, overview };
        })
        .catch((error: unknown) => {
          data.transitStationsError = describeError(error);
        }),
    );
  }
  if (needs.stationDetails) {
    tasks.push(
      readTransitStationDetails().then(
        (value) => {
          data.stationDetails = value.items;
        },
        (error: unknown) => {
          data.stationDetailsError = describeError(error);
        },
      ),
    );
  }
  await Promise.all(tasks);

  if (needs.address) {
    try {
      data.addressEntries = await listAddressMaterialEntries();
    } catch (error) {
      data.addressError = describeError(error);
    }
  }
  return data;
}

interface CachedServerMaterialDataSet {
  value?: ServerMaterialDataSet;
  expiresAt: number;
  promise?: Promise<ServerMaterialDataSet>;
}

const qqBotServerMaterialDataSetCacheTtlMs = 15 * 60 * 1000;
const qqBotServerMaterialDataSetStaleRetryMs = 60 * 1000;
const qqBotServerMaterialDataSetCache = new Map<string, CachedServerMaterialDataSet>();

function refreshServerMaterialDataSet(input: {
  cacheKey: string;
  needs: {
    locations: boolean;
    address: boolean;
    transitLines: boolean;
    transitStations: boolean;
    stationDetails: boolean;
  };
  staleValue?: ServerMaterialDataSet;
}): Promise<ServerMaterialDataSet> {
  const { cacheKey, needs, staleValue } = input;
  const promise = loadServerMaterialDataSet(needs)
    .then((value) => {
      if (canCacheServerMaterialDataSet(value, needs)) {
        qqBotServerMaterialDataSetCache.set(cacheKey, {
          value,
          expiresAt: Date.now() + qqBotServerMaterialDataSetCacheTtlMs,
        });
      } else if (!staleValue) {
        qqBotServerMaterialDataSetCache.delete(cacheKey);
      } else {
        // 刷新拿到降级结果时不要覆盖旧的可用数据，过一分钟再试。
        qqBotServerMaterialDataSetCache.set(cacheKey, {
          value: staleValue,
          expiresAt: Date.now() + qqBotServerMaterialDataSetStaleRetryMs,
        });
      }
      return value;
    })
    .catch((error: unknown) => {
      if (staleValue) {
        // 后台刷新失败时继续用旧数据，避免把下一次请求也拖进冷启动。
        qqBotServerMaterialDataSetCache.set(cacheKey, {
          value: staleValue,
          expiresAt: Date.now() + qqBotServerMaterialDataSetStaleRetryMs,
        });
        console.warn('[qq-bot-material] 数据池后台刷新失败，继续使用旧缓存。', error);
        return staleValue;
      }
      qqBotServerMaterialDataSetCache.delete(cacheKey);
      throw error;
    });
  qqBotServerMaterialDataSetCache.set(cacheKey, {
    value: staleValue,
    expiresAt: staleValue ? Date.now() + qqBotServerMaterialDataSetStaleRetryMs : 0,
    promise,
  });
  return promise;
}

/**
 * /盲盒 会同时要道路、楼牌、公交和地铁数据，冷读要拉地图标记、读线网库，
 * 实测一次要几秒；机器人出图不需要秒级新鲜度，成功加载后复用 15 分钟。
 * 过期时先返回旧数据、后台刷新，避免空闲后第一次请求又撞上完整冷启动；
 * 同一个 cacheKey 的并发请求只跑一次加载，防止缓存击穿。
 */
async function loadServerMaterialDataSetCached(needs: {
  locations: boolean;
  address: boolean;
  transitLines: boolean;
  transitStations: boolean;
  stationDetails: boolean;
}): Promise<ServerMaterialDataSet> {
  const cacheKey = [
    needs.locations ? 'L' : '',
    needs.address ? 'A' : '',
    needs.transitLines ? 'T' : '',
    needs.transitStations ? 'S' : '',
    needs.stationDetails ? 'D' : '',
  ].join('');
  const now = Date.now();
  const cached = qqBotServerMaterialDataSetCache.get(cacheKey);
  if (cached?.value && cached.expiresAt > now) {
    return cached.value;
  }
  if (cached?.promise) {
    return cached.value ?? cached.promise;
  }
  if (cached?.value) {
    void refreshServerMaterialDataSet({
      cacheKey,
      needs,
      staleValue: cached.value,
    });
    return cached.value;
  }
  return refreshServerMaterialDataSet({ cacheKey, needs });
}

function canCacheServerMaterialDataSet(
  data: ServerMaterialDataSet,
  needs: { locations: boolean },
): boolean {
  if (
    data.locationsError ||
    data.addressError ||
    data.transitLinesError ||
    data.transitStationsError
  ) {
    return false;
  }
  if (
    needs.locations &&
    !data.locations?.some((location) => location.categoryId === 'road' && location.coordinate)
  ) {
    return false;
  }
  return true;
}

/**
 * 楼牌候选：只保留能用 resolveMaterialLocationInput 解析出门牌号的地点。
 * 方案 4.4 要求排除没有门牌号的候选；门牌号在数据来源模式下由地址解析派生，
 * 因此这里直接按同一 resolver 的结果过滤，避免抽中后渲染失败。
 */
async function listAddressMaterialEntries(): Promise<AddressMaterialEntry[]> {
  const locations = await listMaterialAddressPoiLocations();
  const template = qqBotMaterialTemplateById.get(BUILDING_ADDRESS_TEMPLATE_ID);
  if (!template) {
    return [];
  }
  const entries: AddressMaterialEntry[] = [];
  for (const location of locations.slice(0, qqBotMaterialMaximumAddressCandidates)) {
    try {
      const resolved = await resolveMaterialLocationInput({
        locationId: location.id,
        fields: template.fields,
      });
      const buildingNumber = (resolved.values.buildingNumber ?? '').trim();
      if (!buildingNumber) {
        continue;
      }
      entries.push({
        locationId: location.id,
        buildingNumber,
        buildingSuffix: (resolved.values.buildingSuffix ?? '').trim(),
      });
    } catch {
      // 单个地点解析失败不影响其它候选。
    }
  }
  return entries;
}

/** 怀旧楼牌的门牌字形只接受阿拉伯数字、连接符与甲乙丙丁；其它候选直接排除。 */
function isNostalgicBuildingNumberSupported(
  buildingNumber: string,
  buildingSuffix: string,
): boolean {
  if (!/^\d+$/u.test(buildingNumber)) {
    return false;
  }
  const suffix = buildingSuffix.replace(/[－—–]/gu, '-');
  return Array.from(suffix).every(
    (character) => /^\d$/u.test(character) || character === '-' || '甲乙丙丁'.includes(character),
  );
}

// ---------------------------------------------------------------------------
// 服务器候选池
// ---------------------------------------------------------------------------

function createServerCandidates(
  templateId: QqBotMaterialTemplateId,
  template: MaterialTemplateVersion,
  data: ServerMaterialDataSet,
): { candidates: MaterialCandidate[]; reason?: string } {
  const kind = resolveQqBotMaterialKind(templateId);
  switch (kind) {
    case 'road_sign':
      return createServerRoadSignCandidates(templateId, template, data);
    case 'address_sign':
      return createServerAddressCandidates(templateId, template, data);
    case 'bus_stop':
      return createServerBusStopCandidates(templateId, template, data);
    case 'metro_line':
      return createServerMetroCandidates(templateId, template, data);
    case 'custom':
      return createServerWayfindingCandidates(templateId, template, data);
  }
}

function createServerRoadSignCandidates(
  templateId: QqBotMaterialTemplateId,
  template: MaterialTemplateVersion,
  data: ServerMaterialDataSet,
): { candidates: MaterialCandidate[]; reason?: string } {
  if (data.locationsError) {
    return { candidates: [], reason: `地图道路数据不可用：${data.locationsError}` };
  }
  const roads = (data.locations ?? []).filter(
    (location) => location.categoryId === 'road' && location.coordinate,
  );
  if (!roads.length) {
    return { candidates: [], reason: '服务器地图数据里没有带几何的道路标记' };
  }
  const candidates = roads.map((road) => ({
    templateId,
    template,
    objectKey: `road:${road.id}`,
    ...resolveQqBotMaterialSamplingKeys(templateId),
    async prepare(rng: QqBotMaterialRandom): Promise<PreparedMaterial> {
      const coordinate = road.coordinate!;
      const resolved = await resolveRoadCoordinateMaterialInput({
        coordinate,
        fields: template.fields,
      });
      const values = resolved.values;
      return {
        values,
        summary: {
          headline: values.roadName ?? road.label,
          subline: [
            resolveTemplateFieldOptionLabel(template, 'directionMode', values.directionMode ?? ''),
            resolveTemplateFieldOptionLabel(template, 'signColor', values.signColor ?? ''),
            resolveTemplateFieldOptionLabel(template, 'arrowMode', values.arrowMode ?? ''),
          ]
            .filter(Boolean)
            .join(' · '),
          meta: [`道路 ${values.roadName ?? road.label}`],
          color: resolveQqBotMaterialThemeColor({ templateId, values }),
        },
      };
    },
  }));
  return { candidates };
}

function createServerAddressCandidates(
  templateId: QqBotMaterialTemplateId,
  template: MaterialTemplateVersion,
  data: ServerMaterialDataSet,
): { candidates: MaterialCandidate[]; reason?: string } {
  const entries = data.addressEntries ?? [];
  const filtered =
    templateId === NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID
      ? entries.filter((entry) =>
          isNostalgicBuildingNumberSupported(entry.buildingNumber, entry.buildingSuffix),
        )
      : entries;
  if (!filtered.length) {
    return {
      candidates: [],
      reason: data.addressError
        ? `地图地点地址数据不可用：${data.addressError}`
        : '服务器数据里没有可解析出门牌号的地址',
    };
  }
  const nostalgic = templateId === NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID;
  const candidates = filtered.map((entry) => ({
    templateId,
    template,
    objectKey: `address:${entry.locationId}`,
    ...resolveQqBotMaterialSamplingKeys(templateId),
    async prepare(): Promise<PreparedMaterial> {
      const resolved = await resolveMaterialLocationInput({
        locationId: entry.locationId,
        fields: template.fields,
      });
      const values = resolved.values;
      if (!(values.buildingNumber ?? '').trim()) {
        throw new MaterialCandidateRejectedError('该地点解析不出门牌号。');
      }
      const buildingNumber = values.buildingNumber ?? entry.buildingNumber;
      const buildingSuffix = values.buildingSuffix ?? entry.buildingSuffix;
      return {
        values,
        summary: {
          headline: [values.roadName, `${buildingNumber}${buildingSuffix}`]
            .filter(Boolean)
            .join(' '),
          subline: nostalgic
            ? `怀旧楼牌 · 门牌 ${buildingNumber}${buildingSuffix}`
            : `邮政编码 ${values.postalCode ?? ''} · 门牌 ${buildingNumber}${buildingSuffix}`,
          meta: [`门牌 ${buildingNumber}${buildingSuffix}`],
          color: resolveQqBotMaterialThemeColor({ templateId, values }),
        },
      };
    },
  }));
  return { candidates };
}

function buildBusStopDirectionGroups(
  stations: readonly MaterialTransitStationOption[],
): BusStopDirectionGroup[] {
  const groups: BusStopDirectionGroup[] = [];
  for (const station of stations) {
    for (const direction of qqBotTransitDirections) {
      const seenLineIds = new Set<string>();
      const lines = station.lines.filter((line) => {
        if (line.direction !== direction || seenLineIds.has(line.id)) {
          return false;
        }
        seenLineIds.add(line.id);
        return true;
      });
      if (lines.length) {
        groups.push({ station, direction, lines });
      }
    }
  }
  return groups;
}

function createServerBusStopCandidates(
  templateId: QqBotMaterialTemplateId,
  template: MaterialTemplateVersion,
  data: ServerMaterialDataSet,
): { candidates: MaterialCandidate[]; reason?: string } {
  if (data.transitStationsError) {
    return { candidates: [], reason: `公交线路与站点数据不可用：${data.transitStationsError}` };
  }
  const stations = data.transitStations ?? [];
  if (!stations.length) {
    return { candidates: [], reason: '没有已发布的公交线路与站点' };
  }
  const sourceContext = data.transitStationContext;
  const groups = buildBusStopDirectionGroups(stations);
  const terminalGroups = groups.filter((group) =>
    group.lines.some((line) => line.isOriginAtStation || line.isTerminalAtStation),
  );
  const isTerminalTemplate =
    templateId === BUS_STOP_TERMINAL_TEMPLATE_ID ||
    templateId === BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID;
  const isOverviewTemplate =
    templateId === BUS_STOP_OVERVIEW_TEMPLATE_ID ||
    templateId === BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID;
  if (isTerminalTemplate) {
    if (!terminalGroups.length) {
      return { candidates: [], reason: '没有带始发 / 终到线路的公交站' };
    }
    const candidates = terminalGroups.map((group) => ({
      templateId,
      template,
      objectKey: `bus:${group.station.markerId}:${group.direction}`,
      ...resolveQqBotMaterialSamplingKeys(templateId),
      async prepare(rng: QqBotMaterialRandom): Promise<PreparedMaterial> {
        const eligible = group.lines.filter(
          (line) => line.isOriginAtStation || line.isTerminalAtStation,
        );
        const line = pickSeeded(rng, eligible);
        const terminalRole: MaterialTransitTerminalRole = line.isOriginAtStation
          ? 'origin'
          : 'terminal';
        const resolved = await resolveTransitStationMaterialInput(
          {
            stationMarkerId: group.station.markerId,
            direction: group.direction,
            lineIds: [line.id],
            terminalRole,
            fields: template.fields,
          },
          sourceContext,
        );
        return {
          values: resolved.values,
          summary: {
            headline: group.station.stationName,
            subline: `${line.name} · ${resolved.values.terminalRole ?? '始发站'}`,
            meta: [
              `线路 ${line.name} · ${formatBusStopDirectionLabel(group.direction)}`,
              resolved.values.routeNumber ? `线路编号 ${resolved.values.routeNumber}` : '',
            ].filter(Boolean),
            color: resolveQqBotMaterialThemeColor({ templateId, values: resolved.values }),
          },
        };
      },
    }));
    return { candidates };
  }
  if (isOverviewTemplate) {
    // 概览牌一个槽位只呈现一个线路编号：同一条线路的上下行记录、区间 / 支线等
    // 显示编号相同的线路只保留第一条，否则牌面会出现「152 / 152 / 环 / 环」这类重复编号。
    const overviewGroups = groups
      .map((group) => ({
        ...group,
        lines: dedupeMaterialTransitLineNumbers(
          group.lines,
          (line) => parseMaterialTransitLineDisplay(line.name).number,
        ),
      }))
      .filter((group) => group.lines.length >= 2 && group.lines.length <= 6);
    if (!overviewGroups.length) {
      return { candidates: [], reason: '没有同向停靠 2-6 条线路的公交站' };
    }
    const candidates = overviewGroups.map((group) => ({
      templateId,
      template,
      objectKey: `bus:${group.station.markerId}:${group.direction}`,
      ...resolveQqBotMaterialSamplingKeys(templateId),
      async prepare(): Promise<PreparedMaterial> {
        const selectedLines = group.lines.slice(0, 6);
        const resolved = await resolveTransitStationMaterialInput(
          {
            stationMarkerId: group.station.markerId,
            direction: group.direction,
            lineIds: selectedLines.map((line) => line.id),
            fields: template.fields,
          },
          sourceContext,
        );
        const routeNumbers = selectedLines
          .map((_line, index) => resolved.values[`route${index + 1}Number`] ?? '')
          .filter(Boolean);
        return {
          values: resolved.values,
          summary: {
            headline: group.station.stationName,
            // 以实际写入牌面的编号数为准：服务端解析还会按人工覆盖后的显示编号再合并一次同号线路。
            subline: `同向停靠 ${routeNumbers.length} 条线路${routeNumbers.length ? ` · ${routeNumbers.join(' / ')}` : ''}`,
            meta: [`线路 ${routeNumbers.join(' / ')}`],
            color: resolveQqBotMaterialThemeColor({ templateId, values: resolved.values }),
          },
        };
      },
    }));
    return { candidates };
  }
  // 线路详情（竖版 / 横版）：单线路版式，同向任取一条线路。
  if (!groups.length) {
    return { candidates: [], reason: '没有方向可判定的公交站线路' };
  }
  const candidates = groups.map((group) => ({
    templateId,
    template,
    objectKey: `bus:${group.station.markerId}:${group.direction}`,
    ...resolveQqBotMaterialSamplingKeys(templateId),
    async prepare(rng: QqBotMaterialRandom): Promise<PreparedMaterial> {
      const line = pickSeeded(rng, group.lines);
      const resolved = await resolveTransitStationMaterialInput(
        {
          stationMarkerId: group.station.markerId,
          direction: group.direction,
          lineIds: [line.id],
          fields: template.fields,
        },
        sourceContext,
      );
      return {
        values: resolved.values,
        summary: {
          headline: group.station.stationName,
          subline: [line.name, resolved.values.routeOrigin, resolved.values.routeTerminal]
            .filter(Boolean)
            .join(' · '),
          meta: [
            `线路 ${line.name} · ${formatBusStopDirectionLabel(group.direction)}`,
            resolved.values.nextStation ? `下一站 ${resolved.values.nextStation}` : '',
          ].filter(Boolean),
          color: resolveQqBotMaterialThemeColor({ templateId, values: resolved.values }),
        },
      };
    },
  }));
  return { candidates };
}

/** 服务器地铁站对象：同名站合并，每条线路保留该站的 stationSourceId 与终点判断。 */
function buildServerMetroStationObjects(
  metroLines: readonly MaterialTransitLineOption[],
): MetroStationObject[] {
  const stationByName = new Map<string, MetroStationObject>();
  for (const line of metroLines) {
    line.stations.forEach((station, stationIndex) => {
      const name = station.stationName.trim();
      if (!name) {
        return;
      }
      const current = stationByName.get(name) ?? { name, lines: [] };
      if (!current.lines.some((link) => link.id === line.id)) {
        current.lines.push({
          id: line.id,
          name: line.name,
          color: line.color,
          stationSourceId: station.stationSourceId,
          hasNextStation: stationIndex < line.stations.length - 1,
          stationCount: line.stationCount,
        });
      }
      stationByName.set(name, current);
    });
  }
  return Array.from(stationByName.values());
}

function createServerMetroCandidates(
  templateId: QqBotMaterialTemplateId,
  template: MaterialTemplateVersion,
  data: ServerMaterialDataSet,
): { candidates: MaterialCandidate[]; reason?: string } {
  if (data.transitLinesError) {
    return { candidates: [], reason: `地铁线路数据不可用：${data.transitLinesError}` };
  }
  const metroLines = (data.transitLines ?? []).filter(
    (line) => line.mode === 'metro' && line.stations.length >= 2,
  );
  if (!metroLines.length) {
    return { candidates: [], reason: '没有站点数 ≥2 的已发布地铁线路' };
  }
  const needsNextStation = templateUsesNextStation(template);
  const candidates: MaterialCandidate[] = [];
  for (const station of buildServerMetroStationObjects(metroLines)) {
    // 站名 / 方向 / 站台版式需要「下一站」：该站是线路终点时这个版式不出现。
    const eligibleLines = station.lines.filter(
      (line) => line.stationSourceId && (!needsNextStation || line.hasNextStation),
    );
    if (!eligibleLines.length) {
      continue;
    }
    candidates.push({
      templateId,
      template,
      // 与导视牌共用同一个地铁站对象键，50% 分支见 orderQqBotMaterialCandidates。
      objectKey: `metro:${station.name}`,
      ...resolveQqBotMaterialSamplingKeys(templateId),
      async prepare(rng: QqBotMaterialRandom): Promise<PreparedMaterial> {
        const line = pickSeeded(rng, eligibleLines);
        if (!line.stationSourceId) {
          throw new MaterialCandidateRejectedError('站点缺少 stationSourceId。');
        }
        const resolved = await resolveTransitLineMaterialInput({
          lineId: line.id,
          stationSourceId: line.stationSourceId,
          fields: template.fields,
        });
        const values = resolved.values;
        return {
          values,
          summary: buildMetroCardSummary({
            templateId,
            template,
            line,
            stationName: station.name,
            values,
          }),
        };
      },
    });
  }
  return { candidates };
}

/** 方向牌 / 站台牌需要下一站站名，选站时避开线路终点。 */
function templateUsesNextStation(template: MaterialTemplateVersion): boolean {
  return template.fields.some((field) => field.key === 'nextStationName');
}

function buildMetroCardSummary(input: {
  templateId: QqBotMaterialTemplateId;
  template: MaterialTemplateVersion;
  line: Pick<MaterialTransitLineOption, 'name' | 'stationCount'>;
  stationName: string;
  values: Record<string, string>;
}): MaterialCardSummary {
  const { templateId, template, line, stationName, values } = input;
  const color = resolveQqBotMaterialThemeColor({ templateId, values });
  const lineName = line.name || values.lineLabel || '地铁';
  const vertical =
    templateId === METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID ||
    templateId === METRO_LINE_MAP_VERTICAL_OLD_TEMPLATE_ID ||
    templateId === METRO_LINE_MAP_VERTICAL_TRANSITION_TEMPLATE_ID;
  switch (templateId) {
    case METRO_LINE_MAP_NEW_TEMPLATE_ID:
    case METRO_LINE_MAP_OLD_TEMPLATE_ID:
    case METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID:
    case METRO_LINE_MAP_VERTICAL_OLD_TEMPLATE_ID:
    case METRO_LINE_MAP_VERTICAL_TRANSITION_TEMPLATE_ID:
      return {
        headline: lineName,
        subline: `${line.stationCount} 站 · ${vertical ? '竖版' : '横版'}线路图 · 当前站 ${stationName}`,
        meta: [`线路图 · 当前站 ${stationName}`, `${line.stationCount} 站`],
        color,
      };
    case METRO_TERMINUS_NEW_TEMPLATE_ID:
    case METRO_TERMINUS_OLD_TEMPLATE_ID:
      return {
        headline: '终点站',
        subline: [values.terminalName, lineName].filter(Boolean).join(' · '),
        meta: ['终点站标志', lineName],
        color,
      };
    case METRO_STATION_NAME_NEW_TEMPLATE_ID:
    case METRO_STATION_NAME_OLD_TEMPLATE_ID:
      return {
        headline: values.stationName || stationName,
        subline: `${lineName} · 站名灯箱`,
        meta: [
          `线路 ${lineName}`,
          values.stationNamePinyin ? `拼音 ${values.stationNamePinyin}` : '',
        ].filter(Boolean),
        color,
      };
    case METRO_DIRECTION_NEW_TEMPLATE_ID:
    case METRO_DIRECTION_OLD_TEMPLATE_ID:
      return {
        headline: values.terminalName ? `开往 ${values.terminalName}` : `开往 ${lineName} 末站`,
        subline: [values.nextStationName ? `下一站 ${values.nextStationName}` : '', lineName]
          .filter(Boolean)
          .join(' · '),
        meta: [
          `线路 ${lineName}`,
          values.travelDirection === 'first' ? '开往首站方向' : '开往末站方向',
        ],
        color,
      };
    default:
      return {
        headline: values.stationName || stationName,
        subline: [
          `${lineName} 站台`,
          values.nextStationName
            ? values.nextStationName === '终点站'
              ? '本站为终点站'
              : `下一站 ${values.nextStationName}`
            : '',
        ]
          .filter(Boolean)
          .join(' · '),
        meta: [
          `线路 ${lineName}`,
          values.stationNamePinyin ? `拼音 ${values.stationNamePinyin}` : '',
        ].filter(Boolean),
        color,
      };
  }
}

/** 服务器地铁站名合并（与物料面板的导视牌示例候选同口径）。 */
function buildServerWayfindingStations(
  metroLines: readonly MaterialTransitLineOption[],
  stationDetails: readonly TransitStationDetailSnapshot[] = [],
): MetroWayfindingExampleStation[] {
  const stationByName = new Map<string, MutableWayfindingStation>();
  for (const line of metroLines) {
    const terminalStations = [line.stations[0], line.stations.at(-1)].flatMap((station) =>
      station ? [{ name: station.stationName }] : [],
    );
    for (const station of line.stations) {
      const name = station.stationName.trim();
      if (!name) {
        continue;
      }
      const current = stationByName.get(name) ?? { name, lines: [] };
      if (!current.lines.some((item) => item.id === line.id)) {
        current.lines.push({
          id: line.id,
          name: line.name,
          color: line.color ?? qqBotMaterialColorByKind.metro_line,
          terminalStations,
        });
      }
      stationByName.set(name, current);
    }
  }
  const detailsByName = new Map<string, TransitStationDetailSnapshot[]>();
  for (const detail of stationDetails) {
    const name = detail.stationName.trim();
    const list = detailsByName.get(name) ?? [];
    list.push(detail);
    detailsByName.set(name, list);
  }
  return Array.from(stationByName.values()).map((station) => {
    const details = detailsByName.get(station.name) ?? [];
    const lineExits: MetroWayfindingExampleLineExits[] = station.lines.flatMap((line) => {
      const detail = details.find((item) => item.lineName.trim() === line.name.trim());
      if (!detail?.exits.length) return [];
      const exits: MetroWayfindingExampleExit[] = detail.exits.map((exit) => ({
        code: exit.code,
        direction: exit.direction,
        description: exit.description,
        hasAccessibleElevator: exit.hasAccessibleElevator,
      }));
      return [
        {
          lineId: line.id,
          lineName: line.name,
          hasElevator: exits.some((exit) => exit.hasAccessibleElevator),
          exits,
        },
      ];
    });
    return {
      ...station,
      overGround: details.some((detail) => detail.overGround),
      lineExits,
    };
  });
}

/** 旧版模板库不提供换乘类示例，随机旧版同样不抽，保持与工作台一致。 */
function pickMetroWayfindingExamples(
  station: MetroWayfindingExampleStation,
  lineId: string,
  style: MetroWayfindingTemplateStyle,
): MetroWayfindingExample[] {
  const examples = buildMetroWayfindingTemplateExamples(station, lineId);
  if (style !== 'classic') {
    return examples;
  }
  return examples.filter((example) => example.source.category !== 'transfer');
}

/**
 * 把一张站台设施牌水平反转（供机器人 50% 分支与校验脚本共用）。
 *
 * `flip=false` 时原样返回；只对 `flipEligible` 模板生效，避免把普通牌面误反转。
 */
export function applyQqBotMaterialWayfindingFlip(
  example: MetroWayfindingExample,
  flip: boolean,
): MetroWayfindingExample {
  if (!flip || !example.flipEligible) return example;
  const layout = reverseMetroWayfindingLayout(example.project.layout);
  return {
    ...example,
    project: { ...example.project, layout },
    summary: summarizeMetroWayfindingLayout(layout, example.project.canvas),
  };
}

/**
 * 站台设施牌 50% 反转（2026-12-01 用户需求）。
 *
 * 站台设施类模板（`flipEligible`）在真实车站可能朝左 / 朝右安装，机器人抽中这张牌时
 * 用同一条随机流掷一次 50%：命中则把整块牌水平反转（箭头换向、设施朝向镜像、文字对齐换边，
 * 复用编辑器的 `reverseMetroWayfindingLayout`）。同 seed 结果可复现。
 */
function applyWayfindingExampleFlip(
  example: MetroWayfindingExample,
  rng: QqBotMaterialRandom,
): MetroWayfindingExample {
  if (!example.flipEligible) return example;
  return applyQqBotMaterialWayfindingFlip(example, rng.nextInt(2) === 1);
}

function createServerWayfindingCandidates(
  templateId: QqBotMaterialTemplateId,
  template: MaterialTemplateVersion,
  data: ServerMaterialDataSet,
): { candidates: MaterialCandidate[]; reason?: string } {
  if (data.transitLinesError) {
    return { candidates: [], reason: `地铁线路数据不可用：${data.transitLinesError}` };
  }
  const metroLines = (data.transitLines ?? []).filter(
    (line) => line.mode === 'metro' && line.stations.length >= 2,
  );
  const stations = buildServerWayfindingStations(metroLines, data.stationDetails ?? []);
  if (!stations.length) {
    return { candidates: [], reason: '没有可用于导视牌示例的地铁站点' };
  }
  const { layoutKey } = resolveQqBotMaterialSamplingKeys(templateId);
  const candidates: MaterialCandidate[] = [];
  for (const station of stations) {
    for (const { styleKey, style } of qqBotMaterialWayfindingStyles) {
      candidates.push({
        templateId,
        template,
        // 与地铁模板共用同一个地铁站对象键，50% 分支见 orderQqBotMaterialCandidates。
        objectKey: `metro:${station.name}`,
        layoutKey,
        styleKey,
        async prepare(rng: QqBotMaterialRandom): Promise<PreparedMaterial> {
          const line = pickSeeded(rng, station.lines);
          const examples = pickMetroWayfindingExamples(station, line.id, style);
          if (!examples.length) {
            throw new MaterialCandidateRejectedError('导视牌模板库没有可用示例。');
          }
          const example = pickSeeded(rng, examples);
          return buildWayfindingPreparedMaterial({
            station,
            lineName: line.name,
            lineColor: line.color,
            example: applyWayfindingExampleFlip(
              resolveMetroWayfindingExampleStyle(example, style),
              rng,
            ),
            template,
          });
        },
      });
    }
  }
  return { candidates };
}

function buildWayfindingPreparedMaterial(input: {
  station: MetroWayfindingExampleStation;
  lineName: string;
  lineColor?: string;
  example: MetroWayfindingExample;
  template: MaterialTemplateVersion;
  /** 非沈阳城市：本地样式 id；沈阳 / 示例线网不传。 */
  localStyle?: MetroWayfindingCityStyleId | null;
}): PreparedMaterial {
  const { station, lineName, example, template, localStyle } = input;
  return {
    values: { layout: serializeMetroWayfindingLayout(example.project.layout) },
    canvasBase: example.project.canvas,
    summary: {
      headline: station.name,
      subline: [localStyle ? '本地样式' : '', example.source.remark, lineName, template.title]
        .filter(Boolean)
        .join(' · '),
      meta: [
        `版式 ${formatCanvasRatio(example.project.canvas)}`,
        example.source.category === 'transfer'
          ? '换乘'
          : example.source.category === 'entry'
            ? '进站'
            : '出站',
      ],
      color: resolveQqBotMaterialThemeColor({
        templateId: METRO_WAYFINDING_TEMPLATE_ID,
        lineColor: input.lineColor,
        backgroundColor: example.project.layout.backgroundColor,
      }),
    },
  };
}

function formatCanvasRatio(canvas: MaterialCanvasConfig): string {
  return `${Math.round(canvas.widthM * 100) / 100}m × ${Math.round(canvas.heightM * 100) / 100}m`;
}

// ---------------------------------------------------------------------------
// 示例线网（sample）数据与候选池
// ---------------------------------------------------------------------------

const qqBotMaterialSampleCache = createTimedCache<MaterialTransitNetworkSample>(60 * 60 * 1000);

/** 清空示例线网缓存（校验脚本 / 排查用）。 */
export function clearQqBotMaterialSampleCache(): void {
  qqBotMaterialSampleCache.clear();
  clearQqBotMaterialCandidatePoolCache();
}

async function loadQqBotMaterialSample(
  signal?: AbortSignal,
): Promise<MaterialTransitNetworkSample> {
  try {
    const promise = qqBotMaterialSampleCache.read('default', () =>
      loadDefaultMaterialTransitNetworkSample({
        signal: AbortSignal.timeout(qqBotMaterialSampleLoadTimeoutMs),
      }),
    );
    return await raceMaterialWait(promise, signal);
  } catch (error) {
    // 只有「当前请求被中止」才映射成 504；CGo 自己的 15 秒超时仍按示例线网不可用处理，
    // 这样群里会提示可以 /数据源 服务器，而不是让用户以为是服务端出图慢。
    if (signal?.aborted) {
      throw createMaterialTimeoutError();
    }
    throw new QqBotMaterialError(
      'sample_unavailable',
      `示例线网暂时不可用：${describeError(error)}`,
    );
  }
}

function assertSampleLicense(sample: MaterialTransitNetworkSample): void {
  // 方案 4.6：缺许可信息的示例线网物料不生成。
  if (!sample.licenseName.trim() || !sample.licenseUrl.trim()) {
    throw new QqBotMaterialError(
      'sample_unavailable',
      '示例线网缺少许可信息，暂不生成示例线网物料。',
    );
  }
}

/**
 * 沈阳示例线网里旧版（2010 风）/ 过渡（2019-2024）样式只在这些历史区段生效：
 * - 1 号线：十三号街 — 黎明广场
 * - 2 号线：全运路 — 航空航天大学（示例站序是南→北，允许反向区间）
 * 按站名解析区段，避免站序调整后写死下标。
 *
 * 示例线网已切到 CGo OpenMap 沈阳，线路键是 `shenyang:SYM01` / `shenyang:SYM02`；
 * `shenyang:sy1` / `shenyang:sy2` 是旧 RMP 示例/历史项目的线路键，保留兼容不删除。
 * 两套键按同一站名解析，快照里没有对应线路时自然跳过。
 */
const shenyangSampleLegacyStyleSegments = [
  { lineKey: 'shenyang:SYM01', from: '十三号街', to: '黎明广场' },
  { lineKey: 'shenyang:SYM02', from: '全运路', to: '航空航天大学' },
  // 旧 RMP 键：历史项目 / 离线静态资料兼容。
  { lineKey: 'shenyang:sy1', from: '十三号街', to: '黎明广场' },
  { lineKey: 'shenyang:sy2', from: '全运路', to: '航空航天大学' },
] as const;

/** 解析示例线网中允许旧版 / 过渡样式的「站点 → 线路键」，供候选过滤与回归检查。 */
export function resolveShenyangSampleLegacyStyleLineKeys(
  lines: ReadonlyArray<{
    lineKey: string;
    stations: ReadonlyArray<{ name: string }>;
  }>,
): Map<string, Set<string>> {
  const lineKeysByStation = new Map<string, Set<string>>();
  for (const segment of shenyangSampleLegacyStyleSegments) {
    const line = lines.find((item) => item.lineKey === segment.lineKey);
    if (!line) {
      continue;
    }
    const fromIndex = line.stations.findIndex((station) => station.name.trim() === segment.from);
    const toIndex = line.stations.findIndex((station) => station.name.trim() === segment.to);
    if (fromIndex < 0 || toIndex < 0) {
      continue;
    }
    const start = Math.min(fromIndex, toIndex);
    const end = Math.max(fromIndex, toIndex);
    for (let index = start; index <= end; index += 1) {
      const stationName = line.stations[index]?.name.trim();
      if (!stationName) {
        continue;
      }
      const lineKeys = lineKeysByStation.get(stationName) ?? new Set<string>();
      lineKeys.add(line.lineKey);
      lineKeysByStation.set(stationName, lineKeys);
    }
  }
  return lineKeysByStation;
}

interface TransitMaterialStationProfile {
  overGround?: boolean;
  lineExits?: MetroWayfindingExampleLineExits[];
  /** 站内设施（OpenMap data_facilities.js）：站台设施类模板按实际设施拆牌。 */
  facilities?: MetroWayfindingExampleFacility[];
}

/**
 * 把线网快照转成物料候选池内部数据（sample / openmap 共用）。
 *
 * - `includeLine`：按线路名过滤（openmap 用它排除中国铁路 / 有轨电车等非地铁线路）；
 * - `stationProfile`：可选的站内资料（沈阳示例线网的出口 / 地面站），没有就留空；
 * - `legacyStyleLineKeysByStation`：旧版 / 过渡样式允许的「站点 → 线路键」，
 *   由调用方按数据源计算；openmap 传空 Map（城市官方数据不提供历史样式信息）。
 */
function buildTransitMaterialDataSet(input: {
  snapshot: MaterialTransitNetworkSnapshot;
  includeLine?: (line: { lineKey: string; label: string; secondaryLabel?: string }) => boolean;
  stationProfile?: (station: {
    id: string;
    name: string;
  }) => TransitMaterialStationProfile | undefined;
  legacyStyleLineKeysByStation?: Map<string, Set<string>>;
}): TransitMaterialDataSet {
  const options = listMaterialTransitNetworkLines(input.snapshot);
  const lines: TransitMaterialLine[] = [];
  for (const option of options) {
    if (input.includeLine && !input.includeLine(option)) {
      continue;
    }
    const stations = listMaterialTransitNetworkLineStations(input.snapshot, option.lineKey);
    if (stations.length < 2) {
      continue;
    }
    lines.push({
      lineKey: option.lineKey,
      label: option.label,
      secondaryLabel: option.secondaryLabel,
      color: option.color,
      stations,
    });
  }
  const nodeById = new Map(input.snapshot.nodes.map((node) => [node.id, node] as const));
  const stationByName = new Map<string, MutableWayfindingStation>();
  for (const line of lines) {
    const terminalStations = [line.stations[0], line.stations.at(-1)].flatMap((station) =>
      station
        ? [
            {
              id: station.id,
              name: station.name,
              secondaryName: nodeById.get(station.id)?.names[1],
            },
          ]
        : [],
    );
    for (const station of line.stations) {
      const name = station.name.trim();
      if (!name) {
        continue;
      }
      const current = stationByName.get(name) ?? {
        name,
        nodeId: station.id,
        secondaryName: nodeById.get(station.id)?.names[1],
        lines: [],
      };
      if (!current.lines.some((item) => item.id === line.lineKey)) {
        current.lines.push({
          id: line.lineKey,
          name: line.label,
          secondaryName: line.secondaryLabel,
          color: line.color,
          terminalStations,
        });
      }
      stationByName.set(name, current);
      const profile = input.stationProfile?.({ id: station.id, name });
      if (profile) {
        current.overGround = profile.overGround;
        current.lineExits = profile.lineExits;
        if (profile.facilities?.length) current.facilities = profile.facilities;
      }
    }
  }
  return {
    snapshot: input.snapshot,
    lines,
    wayfindingStations: Array.from(stationByName.values()),
    legacyStyleLineKeysByStation: input.legacyStyleLineKeysByStation ?? new Map(),
  };
}

/** OpenMap supplement 的站内资料 profile → 物料数据集站内资料。 */
function toSampleStationMaterialProfile(
  profile: MaterialTransitStationProfile,
): TransitMaterialStationProfile {
  const lineExits = profile.lineGroups?.map((group) => {
    const exits = group.exits.map((exit) => ({
      code: exit.code,
      direction: exit.direction,
      orientation: exit.orientation,
      status: exit.status,
      order: exit.order,
      description: exit.description,
      hasAccessibleElevator: exit.hasAccessibleElevator,
    }));
    return {
      lineId: group.lineKey,
      lineName: group.lineName ?? group.lineKey,
      hasElevator: exits.some((exit) => exit.hasAccessibleElevator),
      exits,
    };
  });
  return {
    overGround: Boolean(profile.structure?.overGround || profile.structure?.position === 'ground'),
    lineExits,
    ...(profile.facilities?.length
      ? {
          facilities: profile.facilities.map((facility) => ({
            type: facility.type,
            ...(facility.locations?.length ? { locations: facility.locations } : {}),
          })),
        }
      : {}),
  };
}

/**
 * 旧 RMP 沈阳示例的静态出口资料兜底（线路键 `shenyang:sy*`、节点 ID 是 RMP nodeId）。
 * 新示例线网已切到 OpenMap 沈阳（`shenyang:SYM*` + supplement.stations），走不到这里。
 */
function toLegacyShenyangSampleStationProfile(station: {
  id: string;
  name: string;
}): TransitMaterialStationProfile | undefined {
  const profile =
    getShenyangSampleStationProfileByNodeId(station.id) ??
    getShenyangSampleStationProfile(station.name);
  if (!profile) return undefined;
  return {
    overGround: isShenyangSampleGroundStation(station.name),
    lineExits: profile.lineGroups.map((group) => ({
      lineId: group.lineKey,
      lineName: group.lineName,
      hasElevator: group.exits.some((exit) => exit.hasAccessibleElevator),
      exits: group.exits.map((exit) => ({
        code: exit.code,
        direction: exit.direction,
        description: exit.description,
        hasAccessibleElevator: exit.hasAccessibleElevator,
      })),
    })),
  };
}

/**
 * 沈阳示例线网：带历史区段（旧版样式）与站内出口资料。
 *
 * 示例线网现在是 **CGo OpenMap 沈阳**：站内资料优先取 `sample.supplement.stations`
 * （nodeId 键，出口/无障碍电梯/地面站由服务端解析），线路键与快照对齐（`shenyang:SYM01`）。
 * 只有快照仍是旧 RMP 键（`shenyang:sy*`）的历史示例/项目才回退静态沈阳 JSON。
 * 示例线网只保留地铁线路：OpenMap 城市数据里还有中国铁路 / 有轨电车，不应进地铁物料候选池。
 */
function buildSampleMaterialDataSet(sample: MaterialTransitNetworkSample): TransitMaterialDataSet {
  const usesLegacyRmpShenyangKeys = Boolean(
    sample.snapshot.lineNames?.some((line) => line.lineKey.startsWith('shenyang:sy')),
  );
  const supplementProfiles = new Map(
    (sample.supplement?.stations ?? []).map((profile) => [profile.nodeId, profile] as const),
  );
  const data = buildTransitMaterialDataSet({
    snapshot: sample.snapshot,
    includeLine: (line) =>
      !qqBotMaterialOpenMapNonMetroLinePattern.test(line.label) &&
      !qqBotMaterialOpenMapNonMetroLinePattern.test(line.secondaryLabel ?? ''),
    stationProfile(station) {
      const dynamicProfile = supplementProfiles.get(station.id);
      if (dynamicProfile) return toSampleStationMaterialProfile(dynamicProfile);
      if (!usesLegacyRmpShenyangKeys) return undefined;
      return toLegacyShenyangSampleStationProfile(station);
    },
  });
  data.legacyStyleLineKeysByStation = resolveShenyangSampleLegacyStyleLineKeys(data.lines);
  return data;
}

/**
 * CGo OpenMap 城市：只保留地铁线路，并接入城市自己的站内资料。
 *
 * - `supplement.stations`（出入口 / 无障碍电梯 / 地面站）随城市 bundle 下发，
 *   与示例线网同一套转换口径，只要城市有 `data_exits.js` / `data_facilities.js` 就生效；
 * - 旧版 / 过渡样式是沈阳自己的历史区段语义：只有 `shenyang` 才计算历史区段，
 *   其它城市传空 Map（城市官方数据没有「历史样式」信息，不臆造）。
 */
function buildOpenMapMaterialDataSet(
  bundle: Pick<OpenMapCityBundle, 'snapshot' | 'supplement'>,
  cityId: string,
): TransitMaterialDataSet {
  const supplementProfiles = new Map(
    (bundle.supplement?.stations ?? []).map((profile) => [profile.nodeId, profile] as const),
  );
  const data = buildTransitMaterialDataSet({
    snapshot: bundle.snapshot,
    includeLine: (line) =>
      !qqBotMaterialOpenMapNonMetroLinePattern.test(line.label) &&
      !qqBotMaterialOpenMapNonMetroLinePattern.test(line.secondaryLabel ?? ''),
    stationProfile(station) {
      const profile = supplementProfiles.get(station.id);
      return profile ? toSampleStationMaterialProfile(profile) : undefined;
    },
  });
  data.legacyStyleLineKeysByStation =
    String(cityId).trim().toLowerCase() === QQ_BOT_MATERIAL_SHENYANG_CITY_ID
      ? resolveShenyangSampleLegacyStyleLineKeys(data.lines)
      : new Map();
  return data;
}

/** 线网地铁站对象：同名站合并，每条线路保留节点 id 与终点判断。 */
function buildTransitMetroStationObjects(
  lines: readonly TransitMaterialLine[],
): MetroStationObject[] {
  const stationByName = new Map<string, MetroStationObject>();
  for (const line of lines) {
    line.stations.forEach((station, stationIndex) => {
      const name = station.name.trim();
      if (!name) {
        return;
      }
      const current = stationByName.get(name) ?? { name, lines: [] };
      if (!current.lines.some((link) => link.id === line.lineKey)) {
        current.lines.push({
          id: line.lineKey,
          name: line.label,
          color: line.color,
          nodeId: station.id,
          hasNextStation: stationIndex < line.stations.length - 1,
          stationCount: line.stations.length,
        });
      }
      stationByName.set(name, current);
    });
  }
  return Array.from(stationByName.values());
}

/** 旧版 / 过渡样式模板：sample 只允许历史区段的车站与线路抽中（openmap 为空 Map → 不出现）。 */
function isLegacyStyleTemplate(templateId: QqBotMaterialTemplateId): boolean {
  const { styleKey } = resolveQqBotMaterialSamplingKeys(templateId);
  return styleKey === 'classic' || styleKey === 'transition';
}

/** 多城市（openmap）合并候选时的取样参数。 */
interface TransitNetworkCandidateOptions {
  /** 城市前缀，例如 `suzhou:`；加在 `metro:` 之后，保证同城 50% 逻辑独立生效。 */
  objectKeyPrefix?: string;
  /** 该城市数据源的来源描述（openmap 用）。 */
  source?: QqBotMaterialSourceDescriptor;
  /**
   * 该城市的本地样式 id（非沈阳城市才传）：导视牌按本地样式渲染，不再出沈阳新版 / 旧版两套。
   * `null` / 省略 = 沈阳标准（含沈阳与 sample）。
   */
  localStyle?: MetroWayfindingCityStyleId | null;
  /** OpenMap 城市 id（香港用它按站拉取实时站台编号）。 */
  cityId?: string;
}

function transitNetworkObjectKey(
  options: TransitNetworkCandidateOptions,
  stationName: string,
): string {
  return `metro:${options.objectKeyPrefix ?? ''}${stationName}`;
}

function buildTransitMetroCandidates(
  templateId: QqBotMaterialTemplateId,
  template: MaterialTemplateVersion,
  data: TransitMaterialDataSet,
  options: TransitNetworkCandidateOptions = {},
): MaterialCandidate[] {
  const needsNextStation = templateUsesNextStation(template);
  const legacyLineKeysByStation = isLegacyStyleTemplate(templateId)
    ? data.legacyStyleLineKeysByStation
    : undefined;
  const candidates: MaterialCandidate[] = [];
  for (const station of buildTransitMetroStationObjects(data.lines)) {
    const allowedLineKeys = legacyLineKeysByStation?.get(station.name);
    // 旧版 / 过渡样式只覆盖特定历史区段，其它站不进入候选池。
    if (legacyLineKeysByStation && !allowedLineKeys) {
      continue;
    }
    const eligibleLines = station.lines.filter(
      (line) =>
        line.nodeId &&
        (!needsNextStation || line.hasNextStation) &&
        (!allowedLineKeys || allowedLineKeys.has(line.id)),
    );
    if (!eligibleLines.length) {
      continue;
    }
    candidates.push({
      templateId,
      template,
      // 与导视牌共用同一个地铁站对象键，50% 分支见 orderQqBotMaterialCandidates。
      objectKey: transitNetworkObjectKey(options, station.name),
      ...resolveQqBotMaterialSamplingKeys(templateId),
      ...(options.source ? { source: options.source } : {}),
      async prepare(rng: QqBotMaterialRandom): Promise<PreparedMaterial> {
        const line = pickSeeded(rng, eligibleLines);
        if (!line.nodeId) {
          throw new MaterialCandidateRejectedError('线网站点缺少节点 id。');
        }
        const resolved = await resolveTransitLineMaterialInput({
          lineId: '',
          networkLineKey: line.id,
          networkNodeId: line.nodeId,
          fields: template.fields,
          networkGeometry: data.snapshot,
        });
        return {
          values: resolved.values,
          summary: buildMetroCardSummary({
            templateId,
            template,
            line,
            stationName: station.name,
            values: resolved.values,
          }),
        };
      },
    });
  }
  return candidates;
}

function buildTransitWayfindingCandidates(
  templateId: QqBotMaterialTemplateId,
  template: MaterialTemplateVersion,
  data: TransitMaterialDataSet,
  options: TransitNetworkCandidateOptions = {},
): MaterialCandidate[] {
  const { layoutKey } = resolveQqBotMaterialSamplingKeys(templateId);
  const localStyle = options.localStyle ?? null;
  const candidates: MaterialCandidate[] = [];
  for (const station of data.wayfindingStations) {
    if (localStyle) {
      // 非沈阳城市：只出一份「本地样式」候选，按当地样式渲染（不再分沈阳新版 / 旧版）。
      const localStyleId: MetroWayfindingCityStyleId = localStyle;
      candidates.push({
        templateId,
        template,
        // 与地铁模板共用同一个地铁站对象键，50% 分支见 orderQqBotMaterialCandidates。
        objectKey: transitNetworkObjectKey(options, station.name),
        layoutKey,
        styleKey: 'wayfinding-local',
        ...(options.source ? { source: options.source } : {}),
        async prepare(rng: QqBotMaterialRandom): Promise<PreparedMaterial> {
          const line = pickSeeded(rng, station.lines);
          // 香港：双向牌圆形站台编号来自港铁实时班次 API（OpenMap 静态数据没有该字段）。
          let stationForExamples = station;
          if (options.cityId === 'hongkong' && station.nodeId) {
            const lineCode = line.id.split(':').at(-1) ?? '';
            const stationCode = station.nodeId.split(':').at(-1) ?? '';
            if (lineCode && stationCode) {
              const platformByTerminalId = await fetchMtrPlatformNumbers({
                lineCode,
                stationCode,
              });
              if (Object.keys(platformByTerminalId).length) {
                stationForExamples = { ...station, platformByTerminalId };
              }
            }
          }
          const examples = applyMetroWayfindingLocalStyleToExamples(
            buildMetroWayfindingTemplateExamples(stationForExamples, line.id).filter(
              isMetroWayfindingExampleAvailableForLocalStyle,
            ),
            localStyleId,
          );
          if (!examples.length) {
            throw new MaterialCandidateRejectedError('导视牌模板库没有可用的本地样式示例。');
          }
          const example = pickSeeded(rng, examples);
          return buildWayfindingPreparedMaterial({
            station,
            lineName: line.name,
            lineColor: line.color,
            example: applyWayfindingExampleFlip(example, rng),
            template,
            localStyle: localStyleId,
          });
        },
      });
      continue;
    }
    for (const { styleKey, style } of qqBotMaterialWayfindingStyles) {
      // 旧版导视牌只在历史区段车站出现；非沈阳 OpenMap 城市没有历史样式资料，不会产生旧版候选。
      const allowedLineKeys =
        style === 'classic' ? data.legacyStyleLineKeysByStation.get(station.name) : undefined;
      if (style === 'classic' && !allowedLineKeys) {
        continue;
      }
      candidates.push({
        templateId,
        template,
        // 与地铁模板共用同一个地铁站对象键，50% 分支见 orderQqBotMaterialCandidates。
        objectKey: transitNetworkObjectKey(options, station.name),
        layoutKey,
        styleKey,
        ...(options.source ? { source: options.source } : {}),
        async prepare(rng: QqBotMaterialRandom): Promise<PreparedMaterial> {
          const lineCandidates = allowedLineKeys
            ? station.lines.filter((line) => allowedLineKeys.has(line.id))
            : station.lines;
          const line = pickSeeded(rng, lineCandidates);
          const examples = pickMetroWayfindingExamples(station, line.id, style);
          if (!examples.length) {
            throw new MaterialCandidateRejectedError('导视牌模板库没有可用示例。');
          }
          const example = pickSeeded(rng, examples);
          return buildWayfindingPreparedMaterial({
            station,
            lineName: line.name,
            lineColor: line.color,
            example: applyWayfindingExampleFlip(
              resolveMetroWayfindingExampleStyle(example, style),
              rng,
            ),
            template,
          });
        },
      });
    }
  }
  return candidates;
}

/** sample / openmap 共用的候选构造：只支持 metro_line 与 custom。 */
function createTransitNetworkCandidates(
  templateId: QqBotMaterialTemplateId,
  template: MaterialTemplateVersion,
  data: TransitMaterialDataSet,
  options: TransitNetworkCandidateOptions = {},
): { candidates: MaterialCandidate[]; reason?: string } {
  const kind = resolveQqBotMaterialKind(templateId);
  if (kind === 'custom') {
    if (!data.wayfindingStations.length) {
      return { candidates: [], reason: '线网数据里没有可用于导视牌示例的站点' };
    }
    return {
      candidates: buildTransitWayfindingCandidates(templateId, template, data, options),
    };
  }
  if (kind !== 'metro_line') {
    // normalize 阶段已按 source_scope_limited 拦截，这里只做兜底。
    return { candidates: [], reason: '该数据源只支持地铁线路图 / 导视牌' };
  }
  if (!data.lines.length) {
    return { candidates: [], reason: '线网数据里没有站点数 ≥2 的地铁线路' };
  }
  return { candidates: buildTransitMetroCandidates(templateId, template, data, options) };
}

// ---------------------------------------------------------------------------
// CGo OpenMap 官方城市数据 → 候选池
// ---------------------------------------------------------------------------

interface OpenMapMaterialCityData {
  cityId: string;
  cityName: string;
  data: TransitMaterialDataSet;
  /** 非沈阳城市的本地样式 id；沈阳为 null（沿用沈阳标准）。 */
  localStyle: MetroWayfindingCityStyleId | null;
  source: QqBotMaterialSourceDescriptor;
}

/**
 * 城市快照 → 内部数据集。
 * root 的 loadOpenMapCityBundle 已带 1 小时 bundle 缓存；这里再缓存「排好站序的内部数据集」，
 * 避免机器人每次出图都把 40 城的站点/站序重算一遍。
 */
const qqBotMaterialOpenMapCityCache = createTimedKeyedCache<OpenMapMaterialCityData>(
  60 * 60 * 1000,
  40,
);

/**
 * OpenMap 城市加载失败后的短负缓存。
 * 冷加载一个城市要拉 7 个 CGo 文件，上游不可达时单次就会等十几秒；没有负缓存时
 * 每次 /盲盒 都会重新等一遍。45 秒内直接失败，让请求快速走「部分城市失败」的降级分支。
 */
const qqBotMaterialOpenMapCityFailureCache = new Map<string, number>();

/** 清空 OpenMap 城市候选池缓存（校验脚本 / 排查用）。 */
export function clearQqBotMaterialOpenMapCache(): void {
  qqBotMaterialOpenMapCityCache.clear();
  qqBotMaterialOpenMapCityFailureCache.clear();
  clearQqBotMaterialCandidatePoolCache();
}

async function loadOpenMapMaterialCity(cityId: string): Promise<OpenMapMaterialCityData> {
  const now = Date.now();
  const retryAt = qqBotMaterialOpenMapCityFailureCache.get(cityId);
  if (retryAt !== undefined && retryAt > now) {
    throw new Error(
      `CGo OpenMap 城市 ${cityId} 最近一次加载失败，${Math.max(
        1,
        Math.ceil((retryAt - now) / 1000),
      )} 秒内不重试。`,
    );
  }
  try {
    const value = await qqBotMaterialOpenMapCityCache.read(cityId, async () => {
      // 单个城市有自己的软截止时间：一个城市超时只让它失败，其它城市/其它模板照常出图。
      const timeoutSignal = AbortSignal.timeout(qqBotMaterialOpenMapCityLoadTimeoutMs);
      const bundle = await loadOpenMapCityBundle(cityId, { signal: timeoutSignal });
      return {
        cityId,
        cityName: bundle.city.name,
        data: buildOpenMapMaterialDataSet(bundle, cityId),
        localStyle: resolveOpenMapCityLocalStyle(cityId),
        source: {
          kind: 'openmap',
          name: `CGo OpenMap · ${bundle.city.name}`,
          licenseName: bundle.licenseName || OPENMAP_LICENSE_NAME,
          licenseUrl: bundle.licenseUrl || OPENMAP_LICENSE_URL,
        },
      };
    });
    qqBotMaterialOpenMapCityFailureCache.delete(cityId);
    return value;
  } catch (error) {
    qqBotMaterialOpenMapCityFailureCache.set(
      cityId,
      Date.now() + qqBotMaterialOpenMapCityFailureTtlMs,
    );
    throw error;
  }
}

/**
 * 多城市候选池：每个城市单独构造候选，objectKey 加 `${cityId}:` 前缀。
 * 同一城市内「地铁站 → 50% 先抽导视牌」逻辑保持；不同城市的同名站不会被合并。
 */
async function buildOpenMapMaterialCandidatePool(
  input: {
    templateIds: readonly QqBotMaterialTemplateId[];
    cities: readonly string[];
  },
  signal?: AbortSignal,
): Promise<QqBotMaterialCandidatePool> {
  throwIfMaterialAborted(signal);
  // 2026-12-01 用户要求：OpenMap 随机物料只从「已有本地样式（或已确认可直接复用其他城市样式）」的
  // 城市抽取。未登记城市直接不加载数据（省一次网络请求），并在全部不支持时给出可操作提示。
  const supportedCityIds: string[] = [];
  const unsupportedCityIds: string[] = [];
  for (const cityId of input.cities) {
    if (isQqBotMaterialOpenMapCitySupported(cityId)) supportedCityIds.push(cityId);
    else unsupportedCityIds.push(cityId);
  }
  if (!supportedCityIds.length) {
    throw new QqBotMaterialError(
      'openmap_city_unsupported',
      `CGo OpenMap 随机物料只支持已有本地样式（或已确认可直接复用其他城市样式）的城市：${describeQqBotMaterialLocalStyleCities()}；沈阳可与它们混选，仅选沈阳时等价于「示例线网」。你选择的城市（${unsupportedCityIds.join('、')}）暂无本地样式，请群主或管理员用「/数据源」改选支持的城市。`,
    );
  }
  if (unsupportedCityIds.length) {
    console.warn(
      '[qq-bot-material]',
      JSON.stringify({
        event: 'material.openmap_city_unsupported',
        cities: unsupportedCityIds,
        supported: supportedCityIds,
      }),
    );
  }
  const settled = await Promise.allSettled(
    supportedCityIds.map((cityId) =>
      // 请求超时/断开时不再等剩余城市；底层城市加载有自己的 14s 截止时间，不会永久悬挂。
      raceMaterialWait(loadOpenMapMaterialCity(cityId), signal),
    ),
  );
  throwIfMaterialAborted(signal);
  const loaded: OpenMapMaterialCityData[] = [];
  const loadErrors: string[] = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      loaded.push(result.value);
      return;
    }
    loadErrors.push(`${supportedCityIds[index] ?? '未知城市'}：${describeError(result.reason)}`);
  });
  if (!loaded.length) {
    throw new QqBotMaterialError(
      'openmap_unavailable',
      `CGo OpenMap 官方城市数据暂时不可用：${loadErrors[0] ?? '没有可加载的城市'}。`,
    );
  }
  if (loadErrors.length) {
    // 多城市时允许部分城市失败：抽中其余城市仍可出图，但日志要能定位失败城市。
    console.warn(
      '[qq-bot-material]',
      JSON.stringify({
        event: 'material.openmap_partial',
        cities: input.cities,
        failed: loadErrors,
      }),
    );
  }
  const candidates: MaterialCandidate[] = [];
  const unavailableReasons: string[] = [];
  for (const templateId of input.templateIds) {
    throwIfMaterialAborted(signal);
    const template = resolveQqBotMaterialTemplate(templateId);
    let templateCandidateCount = 0;
    let lastReason: string | undefined;
    for (const city of loaded) {
      // 按城市分别处理：沈阳出全部模板；非沈阳城市只出本地样式模板（当前＝导视牌）。
      if (!citySupportsLocalStyleTemplate(city.cityId, templateId)) {
        continue;
      }
      const result = createTransitNetworkCandidates(templateId, template, city.data, {
        objectKeyPrefix: `${city.cityId}:`,
        source: city.source,
        localStyle: city.localStyle,
        cityId: city.cityId,
      });
      templateCandidateCount += result.candidates.length;
      candidates.push(...result.candidates);
      lastReason = result.reason ?? lastReason;
    }
    if (!templateCandidateCount) {
      unavailableReasons.push(`${template.title}：${lastReason ?? '没有可用数据'}`);
    }
  }
  const singleCity = loaded.length === 1 ? loaded[0] : undefined;
  return {
    candidates,
    loadErrors,
    unavailableReasons,
    source: singleCity
      ? singleCity.source
      : {
          ...qqBotOpenMapSource,
          name: `${qqBotOpenMapSource.name}（${loaded.length} 城）`,
        },
  };
}

// ---------------------------------------------------------------------------
// 候选池装配
// ---------------------------------------------------------------------------

interface QqBotMaterialCandidatePoolCacheEntry {
  value?: QqBotMaterialCandidatePool;
  expiresAt: number;
  promise?: Promise<QqBotMaterialCandidatePool>;
}

/**
 * 候选池缓存。
 *
 * 数据池（15 分钟 SWR / 1 小时）缓存的是「原始数据」，但每次 /盲盒 仍会为 22 个模板
 * 重新装配候选对象；生产弱机上这一步要几秒，并且会和出图抢 CPU。候选池本身只由
 * （数据源 + 城市列表 + 模板集合）决定，因此按同样的键缓存 10 分钟即可。
 */
const qqBotMaterialCandidatePoolCache = new Map<string, QqBotMaterialCandidatePoolCacheEntry>();

/** 清空候选池缓存（校验脚本 / 排查用）。 */
export function clearQqBotMaterialCandidatePoolCache(): void {
  qqBotMaterialCandidatePoolCache.clear();
}

function qqBotMaterialCandidatePoolCacheKey(input: {
  templateIds: readonly QqBotMaterialTemplateId[];
  dataSource: QqBotMaterialDataSource;
  cities?: readonly string[];
}): string {
  return [input.dataSource, (input.cities ?? []).join(','), input.templateIds.join('|')].join('::');
}

function trimQqBotMaterialCandidatePoolCache(): void {
  while (qqBotMaterialCandidatePoolCache.size > qqBotMaterialCandidatePoolCacheMaximum) {
    const oldestKey = qqBotMaterialCandidatePoolCache.keys().next().value as string | undefined;
    if (oldestKey === undefined) return;
    qqBotMaterialCandidatePoolCache.delete(oldestKey);
  }
}

function refreshQqBotMaterialCandidatePool(
  input: {
    templateIds: readonly QqBotMaterialTemplateId[];
    dataSource: QqBotMaterialDataSource;
    cities?: readonly string[];
  },
  cacheKey: string,
  staleValue?: QqBotMaterialCandidatePool,
): Promise<QqBotMaterialCandidatePool> {
  const promise = buildQqBotMaterialCandidatePoolUncached(input)
    .then((value) => {
      // 降级池（部分 OpenMap 城市失败）只缓存 60 秒，避免恢复后仍长时间缺城市。
      const ttlMs = value.loadErrors.length
        ? qqBotMaterialCandidatePoolDegradedTtlMs
        : qqBotMaterialCandidatePoolCacheTtlMs;
      qqBotMaterialCandidatePoolCache.set(cacheKey, {
        value,
        expiresAt: Date.now() + ttlMs,
      });
      trimQqBotMaterialCandidatePoolCache();
      return value;
    })
    .catch((error: unknown) => {
      if (staleValue) {
        // 后台刷新失败时继续用过期候选池，避免把下一次请求也拖进冷启动。
        qqBotMaterialCandidatePoolCache.set(cacheKey, {
          value: staleValue,
          expiresAt: Date.now() + qqBotMaterialCandidatePoolDegradedTtlMs,
        });
        console.warn('[qq-bot-material] 候选池刷新失败，继续使用旧缓存。', error);
        return staleValue;
      }
      qqBotMaterialCandidatePoolCache.delete(cacheKey);
      throw error;
    });
  qqBotMaterialCandidatePoolCache.set(cacheKey, {
    value: staleValue,
    expiresAt: staleValue ? Date.now() + qqBotMaterialCandidatePoolDegradedTtlMs : 0,
    promise,
  });
  return promise;
}

/**
 * 候选池入口：带缓存 + stale-while-revalidate + single-flight。
 *
 * `signal` 只影响「当前请求还等不等」：超时/机器人断开只结束等待，后台继续装配并
 * 写入缓存，不会让已经付过的冷启动白费，也不会中止其它群共用的加载。
 */
async function buildQqBotMaterialCandidatePool(
  input: {
    templateIds: readonly QqBotMaterialTemplateId[];
    dataSource: QqBotMaterialDataSource;
    /** 仅 openmap 使用：已归一化的 1..12 个城市 id。 */
    cities?: readonly string[];
  },
  signal?: AbortSignal,
): Promise<QqBotMaterialCandidatePool> {
  throwIfMaterialAborted(signal);
  const cacheKey = qqBotMaterialCandidatePoolCacheKey(input);
  const now = Date.now();
  const cached = qqBotMaterialCandidatePoolCache.get(cacheKey);
  if (cached?.value && cached.expiresAt > now) {
    return cached.value;
  }
  if (cached?.promise) {
    return raceMaterialWait(cached.value ? Promise.resolve(cached.value) : cached.promise, signal);
  }
  if (cached?.value) {
    // 过期：先返回旧值，后台刷新；下一次请求拿新值。
    void refreshQqBotMaterialCandidatePool(input, cacheKey, cached.value);
    return cached.value;
  }
  return raceMaterialWait(refreshQqBotMaterialCandidatePool(input, cacheKey), signal);
}

async function buildQqBotMaterialCandidatePoolUncached(input: {
  templateIds: readonly QqBotMaterialTemplateId[];
  dataSource: QqBotMaterialDataSource;
  /** 仅 openmap 使用：已归一化的 1..12 个城市 id。 */
  cities?: readonly string[];
}): Promise<QqBotMaterialCandidatePool> {
  if (input.dataSource === 'openmap') {
    return buildOpenMapMaterialCandidatePool({
      templateIds: input.templateIds,
      cities: input.cities ?? [],
    });
  }
  if (input.dataSource === 'sample') {
    const sample = await loadQqBotMaterialSample();
    assertSampleLicense(sample);
    const data = buildSampleMaterialDataSet(sample);
    const candidates: MaterialCandidate[] = [];
    const unavailableReasons: string[] = [];
    for (const templateId of input.templateIds) {
      const template = resolveQqBotMaterialTemplate(templateId);
      const result = createTransitNetworkCandidates(templateId, template, data);
      if (result.candidates.length) {
        candidates.push(...result.candidates);
      } else {
        unavailableReasons.push(`${template.title}：${result.reason ?? '没有可用数据'}`);
      }
    }
    return {
      candidates,
      loadErrors: [],
      unavailableReasons,
      source: {
        kind: 'sample',
        name: sample.name,
        licenseName: sample.licenseName,
        licenseUrl: sample.licenseUrl,
      },
    };
  }

  const kinds = new Set(
    input.templateIds.map((templateId) => resolveQqBotMaterialKind(templateId)),
  );
  const data = await loadServerMaterialDataSetCached({
    locations: kinds.has('road_sign'),
    address: kinds.has('address_sign'),
    transitLines: kinds.has('metro_line') || kinds.has('custom'),
    transitStations: kinds.has('bus_stop'),
    stationDetails: kinds.has('custom'),
  });
  const candidates: MaterialCandidate[] = [];
  const unavailableReasons: string[] = [];
  for (const templateId of input.templateIds) {
    const template = resolveQqBotMaterialTemplate(templateId);
    const result = createServerCandidates(templateId, template, data);
    if (result.candidates.length) {
      candidates.push(...result.candidates);
    } else {
      unavailableReasons.push(`${template.title}：${result.reason ?? '没有可用数据'}`);
    }
  }
  return {
    candidates,
    loadErrors: [
      data.locationsError,
      data.addressError,
      data.transitLinesError,
      data.transitStationsError,
    ].filter((message): message is string => Boolean(message)),
    unavailableReasons,
    source: qqBotServerSource,
  };
}

// ---------------------------------------------------------------------------
// 请求校验
// ---------------------------------------------------------------------------

interface NormalizedQqBotMaterialRequest {
  kind: QqBotMaterialKind;
  dataSource: QqBotMaterialDataSource;
  templateIds: QqBotMaterialTemplateId[];
  seed?: string;
  /** 仅 openmap：已校验、去重后的 1..12 个城市 id。 */
  cities?: string[];
}

/** openmap 一次最多合并多少个城市（与机器人 `/数据源 开放地图` 上限一致）。 */
const qqBotMaterialMaximumOpenMapCities = 12;

/** 城市 id 口径：与 apps/web/lib/openmap-city-source.ts 的 isOpenMapCityId 保持一致。 */
const qqBotMaterialOpenMapCityIdPattern = /^[a-z0-9][a-z0-9_-]{0,40}$/u;

/**
 * 校验 openmap 的 cities：
 * - 必填，且去重后 1..12 个；
 * - 每个 id 匹配 `^[a-z0-9][a-z0-9_-]{0,40}$`（统一转小写后校验）；
 * - 顺序保留用户/机器人传入的顺序（多城市抽样时决定候选池顺序，seed 可复现）。
 */
function normalizeQqBotMaterialOpenMapCities(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new QqBotMaterialError(
      'invalid_request',
      'dataSource=openmap 时必须提供 1-12 个城市（cities），例如 ["suzhou"]。',
    );
  }
  if (value.length > qqBotMaterialMaximumOpenMapCities * 2) {
    throw new QqBotMaterialError(
      'invalid_request',
      `一次最多选择 ${qqBotMaterialMaximumOpenMapCities} 个城市（当前 ${value.length} 个）。`,
    );
  }
  const cities: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new QqBotMaterialError('invalid_request', 'cities 里的每一项都必须是城市 id 字符串。');
    }
    const cityId = item.trim().toLowerCase();
    if (!qqBotMaterialOpenMapCityIdPattern.test(cityId)) {
      throw new QqBotMaterialError(
        'invalid_request',
        `城市标识「${item.trim() || item}」不合法：只能是小写字母、数字、- 或 _，且不超过 41 个字符。`,
      );
    }
    if (seen.has(cityId)) {
      continue;
    }
    seen.add(cityId);
    cities.push(cityId);
  }
  if (cities.length > qqBotMaterialMaximumOpenMapCities) {
    throw new QqBotMaterialError(
      'invalid_request',
      `一次最多选择 ${qqBotMaterialMaximumOpenMapCities} 个城市（去重后 ${cities.length} 个）。`,
    );
  }
  return cities;
}

function normalizeQqBotMaterialRequest(
  request: QqBotMaterialRenderRequest,
): NormalizedQqBotMaterialRequest {
  if (!request || typeof request !== 'object') {
    throw new QqBotMaterialError('invalid_request', '请求体必须是 JSON 对象。');
  }
  const rawKind = request.kind ?? 'random';
  if (!qqBotMaterialKinds.includes(rawKind as QqBotMaterialKind)) {
    throw new QqBotMaterialError(
      'invalid_request',
      `kind 必须是 ${qqBotMaterialKinds.join(' / ')} 之一。`,
    );
  }
  const kind = rawKind as QqBotMaterialKind;
  const rawDataSource = request.dataSource ?? 'server';
  if (rawDataSource !== 'server' && rawDataSource !== 'sample' && rawDataSource !== 'openmap') {
    throw new QqBotMaterialError(
      'invalid_request',
      'dataSource 必须是 server / sample / openmap 之一。',
    );
  }
  const dataSource = rawDataSource;
  if (typeof request.templateId !== 'undefined' && typeof request.templateId !== 'string') {
    throw new QqBotMaterialError('invalid_request', 'templateId 必须是字符串。');
  }
  if (typeof request.seed !== 'undefined' && typeof request.seed !== 'string') {
    throw new QqBotMaterialError('invalid_request', 'seed 必须是字符串。');
  }
  if (typeof request.projectId !== 'undefined') {
    // P1 只预留字段：project / projectId 分支留待后续任务实现。
    throw new QqBotMaterialError('invalid_request', 'project 数据源尚未实现，暂不支持 projectId。');
  }
  if (typeof request.session !== 'undefined' && typeof request.session !== 'string') {
    throw new QqBotMaterialError('invalid_request', 'session 必须是字符串。');
  }

  let templateId: QqBotMaterialTemplateId | undefined;
  if (request.templateId !== undefined) {
    const trimmed = request.templateId.trim();
    if (!isQqBotMaterialTemplateId(trimmed)) {
      throw new QqBotMaterialError('invalid_request', `未知的物料模板：${trimmed}。`);
    }
    templateId = trimmed;
  }

  const cities =
    dataSource === 'openmap' ? normalizeQqBotMaterialOpenMapCities(request.cities) : undefined;

  // OpenMap 城市按「是否含沈阳」收敛模板集合：不含沈阳时只留本地样式模板（当前＝导视牌）；
  // 混选含沈阳时全部地铁模板保留，候选池再按城市逐个收敛（沈阳全模板、其它城市本地样式）。
  // sample（沈阳示例）/ server 不触发，行为保持不变。机器人侧只是提前提示与少绕路，
  // 这里的模板集合收敛才是所有调用方（含未来雨城通随机物料入口）的权威约束。
  const scope = resolveQqBotMaterialRequestTemplateScope({
    kind,
    dataSource,
    ...(cities ? { cities } : {}),
    ...(templateId ? { templateId } : {}),
  });

  const seed = request.seed === undefined ? undefined : normalizeQqBotMaterialSeed(request.seed);

  return {
    kind: scope.kind,
    dataSource,
    templateIds: scope.templateIds,
    seed,
    ...(cities ? { cities } : {}),
  };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

/**
 * 盲盒抽样顺序分三层：
 * 1. 先按真实数据对象等概率（道路 / 带门牌号地点 / 公交站方向 / 地铁站）；
 * 2. 同一对象内先分导视牌与其他版式：地铁站同时有导视牌和普通地铁模板时，
 *    导视牌先占 50%，其余版式再均分剩下的 50%；
 * 3. 同一版式内按样式等概率（新版 / 旧版、方块 / 拟真、默认 / 怀旧）。
 *
 * 这样候选多的模板不会因为「候选数量」占掉额外概率；指定族指令（/站牌、/地铁 等）
 * 只是在对象集合里按 kind 过滤，规则不变。
 */
export interface QqBotMaterialSamplingCandidate {
  objectKey: string;
  layoutKey: string;
  styleKey: string;
}

export function orderQqBotMaterialCandidates<T extends QqBotMaterialSamplingCandidate>(
  candidates: readonly T[],
  rng: QqBotMaterialRandom,
): T[] {
  const objectOrder: string[] = [];
  const byObject = new Map<string, T[]>();
  for (const candidate of candidates) {
    const list = byObject.get(candidate.objectKey);
    if (list) {
      list.push(candidate);
    } else {
      objectOrder.push(candidate.objectKey);
      byObject.set(candidate.objectKey, [candidate]);
    }
  }

  const ordered: T[] = [];
  for (const objectKey of shuffleWithRandom(objectOrder, rng)) {
    const objectCandidates = byObject.get(objectKey) ?? [];
    const layoutOrder: string[] = [];
    const byLayout = new Map<string, T[]>();
    for (const candidate of objectCandidates) {
      const list = byLayout.get(candidate.layoutKey);
      if (list) {
        list.push(candidate);
      } else {
        layoutOrder.push(candidate.layoutKey);
        byLayout.set(candidate.layoutKey, [candidate]);
      }
    }
    const wayfindingLayouts = layoutOrder.filter((key) => key === 'metro-wayfinding');
    const otherLayouts = layoutOrder.filter((key) => key !== 'metro-wayfinding');
    // 地铁站同时有导视牌和普通地铁模板时，先 50% 决定要不要抽导视牌；否则导视牌
    // 只是众多版式中的一个，概率会明显低于一半。前提是两类候选共用
    // `metro:<站名>` 这个 objectKey（见 createServerMetroCandidates / 导视牌候选）。
    const orderedLayoutKeys =
      wayfindingLayouts.length > 0 && otherLayouts.length > 0
        ? rng.nextInt(2) === 0
          ? [...shuffleWithRandom(wayfindingLayouts, rng), ...shuffleWithRandom(otherLayouts, rng)]
          : [...shuffleWithRandom(otherLayouts, rng), ...shuffleWithRandom(wayfindingLayouts, rng)]
        : shuffleWithRandom(layoutOrder, rng);
    for (const layoutKey of orderedLayoutKeys) {
      const layoutCandidates = byLayout.get(layoutKey) ?? [];
      const styleOrder: string[] = [];
      const byStyle = new Map<string, T[]>();
      for (const candidate of layoutCandidates) {
        const list = byStyle.get(candidate.styleKey);
        if (list) {
          list.push(candidate);
        } else {
          styleOrder.push(candidate.styleKey);
          byStyle.set(candidate.styleKey, [candidate]);
        }
      }
      for (const styleKey of shuffleWithRandom(styleOrder, rng)) {
        ordered.push(...shuffleWithRandom(byStyle.get(styleKey) ?? [], rng));
      }
    }
  }
  return ordered;
}

function shuffleWithRandom<T>(values: readonly T[], rng: QqBotMaterialRandom): T[] {
  const list = [...values];
  for (let index = list.length - 1; index > 0; index -= 1) {
    const swapIndex = rng.nextInt(index + 1);
    [list[index], list[swapIndex]] = [list[swapIndex]!, list[index]!];
  }
  return list;
}

export interface QqBotMaterialRenderProgress {
  stage: 'data' | 'select' | 'prepare' | 'render' | 'postprocess';
  seed: string;
  templateId?: QqBotMaterialTemplateId;
  attempt?: number;
}

export interface QqBotMaterialRenderOptions {
  /** 服务端/机器人断开时中止渲染；超时映射成 render_timeout。 */
  signal?: AbortSignal;
  /** 仅记录阶段与模板，不包含 QQ 身份或字段原文；失败时也能定位等待位置。 */
  onProgress?: (progress: QqBotMaterialRenderProgress) => void;
}

/** `pnpm qqbot:material:preview` 用的抽样预览结果（不渲染图片）。 */
export interface QqBotMaterialSamplingPreview {
  kind: QqBotMaterialKind;
  dataSource: QqBotMaterialDataSource;
  rounds: number;
  source: QqBotMaterialSourceDescriptor;
  /** 候选池规模：用于判断对象级等概率是否会被人力/数据量倾斜。 */
  pool: {
    objectCount: number;
    candidateCount: number;
    objectTypeCounts: Record<string, number>;
    objectCandidateCounts: Record<string, number>;
    templateObjectCounts: Record<string, number>;
    templateCandidateCounts: Record<string, number>;
    layoutObjectCounts: Record<string, number>;
    layoutCandidateCounts: Record<string, number>;
    styleObjectCounts: Record<string, number>;
    styleCandidateCounts: Record<string, number>;
    layoutCountByObject: Record<string, number>;
  };
  objectTypeCounts: Record<string, number>;
  objectCounts: Record<string, number>;
  templateCounts: Record<string, number>;
  layoutCounts: Record<string, number>;
  styleCounts: Record<string, number>;
  samples: Array<{
    seed: string;
    objectKey: string;
    templateId: QqBotMaterialTemplateId;
    kind: QqBotMaterialResolvedKind;
    layoutKey: string;
    styleKey: string;
  }>;
}

/**
 * 预览当前抽取方案：只装配候选池并模拟第一轮抽样，不渲染 PNG。
 * 用于快速观察对象 / 版式 / 样式分布；真实出图仍以 renderQqBotMaterial 为准。
 */
export async function previewQqBotMaterialSampling(
  input: {
    kind?: string;
    dataSource?: string;
    /** 仅 openmap 使用：城市 id 列表（1..12 个）。 */
    cities?: string[];
    rounds?: number;
    seedPrefix?: string;
  } = {},
): Promise<QqBotMaterialSamplingPreview> {
  const normalized = normalizeQqBotMaterialRequest({
    kind: input.kind ?? 'random',
    dataSource: input.dataSource ?? 'server',
    ...(input.cities ? { cities: input.cities } : {}),
  });
  // 预览/校验需要观察当前真实装配结果，跳过候选池缓存，避免看到上一次的旧池。
  const pool = await buildQqBotMaterialCandidatePoolUncached({
    templateIds: normalized.templateIds,
    dataSource: normalized.dataSource,
    cities: normalized.cities,
  });
  if (pool.candidates.length === 0) {
    throw new QqBotMaterialError(
      'no_candidate',
      `暂时抽不到可用的物料：${pool.unavailableReasons[0] ?? '没有满足模板条件的数据'}。`,
    );
  }

  const rounds = Math.max(1, Math.min(1000, Math.round(Number(input.rounds ?? 100)) || 100));
  const seedPrefix = String(input.seedPrefix ?? 'preview').trim() || 'preview';
  const poolObjectKeys = new Set<string>();
  const poolObjectTypeCounts: Record<string, number> = {};
  const poolObjectCandidateCounts: Record<string, number> = {};
  const templateObjectSets = new Map<string, Set<string>>();
  const layoutObjectSets = new Map<string, Set<string>>();
  const styleObjectSets = new Map<string, Set<string>>();
  const objectLayoutSets = new Map<string, Set<string>>();
  const templateCandidateCounts: Record<string, number> = {};
  const layoutCandidateCounts: Record<string, number> = {};
  const styleCandidateCounts: Record<string, number> = {};
  const addObjectToSet = (map: Map<string, Set<string>>, key: string, objectKey: string) => {
    const set = map.get(key) ?? new Set<string>();
    set.add(objectKey);
    map.set(key, set);
  };
  for (const candidate of pool.candidates) {
    const objectType = candidate.objectKey.split(':', 1)[0] || candidate.objectKey;
    poolObjectCandidateCounts[objectType] = (poolObjectCandidateCounts[objectType] ?? 0) + 1;
    if (!poolObjectKeys.has(candidate.objectKey)) {
      poolObjectKeys.add(candidate.objectKey);
      poolObjectTypeCounts[objectType] = (poolObjectTypeCounts[objectType] ?? 0) + 1;
    }
    addObjectToSet(templateObjectSets, candidate.templateId, candidate.objectKey);
    addObjectToSet(layoutObjectSets, candidate.layoutKey, candidate.objectKey);
    addObjectToSet(styleObjectSets, candidate.styleKey, candidate.objectKey);
    addObjectToSet(objectLayoutSets, candidate.objectKey, candidate.layoutKey);
    templateCandidateCounts[candidate.templateId] =
      (templateCandidateCounts[candidate.templateId] ?? 0) + 1;
    layoutCandidateCounts[candidate.layoutKey] =
      (layoutCandidateCounts[candidate.layoutKey] ?? 0) + 1;
    styleCandidateCounts[candidate.styleKey] = (styleCandidateCounts[candidate.styleKey] ?? 0) + 1;
  }
  const setCounts = (map: Map<string, Set<string>>): Record<string, number> =>
    Object.fromEntries([...map.entries()].map(([key, set]) => [key, set.size]));
  const layoutCountByObject: Record<string, number> = {};
  for (const layouts of objectLayoutSets.values()) {
    const key = String(layouts.size);
    layoutCountByObject[key] = (layoutCountByObject[key] ?? 0) + 1;
  }
  const objectTypeCounts: Record<string, number> = {};
  const objectCounts: Record<string, number> = {};
  const templateCounts: Record<string, number> = {};
  const layoutCounts: Record<string, number> = {};
  const styleCounts: Record<string, number> = {};
  const samples: QqBotMaterialSamplingPreview['samples'] = [];

  for (let index = 0; index < rounds; index += 1) {
    const seed = `${seedPrefix}-${index}`;
    const rng = createQqBotMaterialRandom(seed, normalized.kind);
    const candidate = orderQqBotMaterialCandidates(pool.candidates, rng)[0]!;
    const objectType = candidate.objectKey.split(':', 1)[0] || candidate.objectKey;
    objectTypeCounts[objectType] = (objectTypeCounts[objectType] ?? 0) + 1;
    objectCounts[candidate.objectKey] = (objectCounts[candidate.objectKey] ?? 0) + 1;
    templateCounts[candidate.templateId] = (templateCounts[candidate.templateId] ?? 0) + 1;
    layoutCounts[candidate.layoutKey] = (layoutCounts[candidate.layoutKey] ?? 0) + 1;
    styleCounts[candidate.styleKey] = (styleCounts[candidate.styleKey] ?? 0) + 1;
    if (samples.length < 10) {
      samples.push({
        seed,
        objectKey: candidate.objectKey,
        templateId: candidate.templateId,
        kind: resolveQqBotMaterialKind(candidate.templateId),
        layoutKey: candidate.layoutKey,
        styleKey: candidate.styleKey,
      });
    }
  }

  return {
    kind: normalized.kind,
    dataSource: normalized.dataSource,
    rounds,
    source: pool.source,
    pool: {
      objectCount: poolObjectKeys.size,
      candidateCount: pool.candidates.length,
      objectTypeCounts: poolObjectTypeCounts,
      objectCandidateCounts: poolObjectCandidateCounts,
      templateObjectCounts: setCounts(templateObjectSets),
      templateCandidateCounts,
      layoutObjectCounts: setCounts(layoutObjectSets),
      layoutCandidateCounts,
      styleObjectCounts: setCounts(styleObjectSets),
      styleCandidateCounts,
      layoutCountByObject,
    },
    objectTypeCounts,
    objectCounts,
    templateCounts,
    layoutCounts,
    styleCounts,
    samples,
  };
}

/**
 * 生产环境预热物料候选池：避免网页/机器人重启后的第一个 /盲盒 撞上
 * 地图 + 地址 + 线网 + CGo OpenMap + 字体的完整冷启动。
 *
 * 由 `/api/health` 在部署冒烟检查首次打点时后台触发（见 qq-bot-material-warmup.ts），
 * 不放进 instrumentation.ts：2026-11-25 的 eb76ae5 已确认在 instrumentation 里
 * 导入物料链路会被 Next dev 的 Edge/browser instrumentation 再编译一次并报原生模块错误。
 */
export async function warmQqBotMaterialData(): Promise<void> {
  for (const dataSource of ['server', 'sample'] as const) {
    const startedAt = Date.now();
    try {
      // 预热键必须与真实 /盲盒 归一化后的模板集合一致；sample 只含地铁模板。
      const { templateIds } = resolveQqBotMaterialRequestTemplateScope({
        kind: 'random',
        dataSource,
      });
      const pool = await buildQqBotMaterialCandidatePool({ templateIds, dataSource });
      console.info(
        '[qq-bot-material]',
        JSON.stringify({
          event: 'material.warm',
          dataSource,
          candidates: pool.candidates.length,
          ms: Date.now() - startedAt,
        }),
      );
    } catch (error) {
      console.warn('[qq-bot-material] 物料预热失败，等待首次请求时再加载。', dataSource, error);
    }
  }
  // 常用 OpenMap 城市一并预热：走物料侧的城市数据集缓存，首次 /盲盒 不用再解析站点/站序。
  // 失败静默：预热不是启动必要条件，首次请求仍会按需加载并写负缓存。
  const openMapStartedAt = Date.now();
  try {
    const settled = await Promise.allSettled(
      ['shenyang', 'beijing'].map((cityId) => loadOpenMapMaterialCity(cityId)),
    );
    console.info(
      '[qq-bot-material]',
      JSON.stringify({
        event: 'material.warm_openmap',
        failed: settled.filter((item) => item.status === 'rejected').length,
        ms: Date.now() - openMapStartedAt,
      }),
    );
  } catch (error) {
    console.warn('[qq-bot-material] OpenMap 动态城市预热失败，等待首次请求时再加载。', error);
  }
}

/** 中止信号已触发时抛出可识别错误，避免路由把 AbortError 当成普通 500。 */
function throwIfMaterialAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new QqBotMaterialError('render_timeout', '物料生成超时，请稍后重试。');
  }
}

/**
 * 抽取并渲染一张随机物料。
 *
 * 失败时抛 `QqBotMaterialError`（可识别错误码；sample / openmap 拉取失败分别抛
 * sample_unavailable / openmap_unavailable），其余异常说明渲染链路本身出错，
 * 由路由按 500 render_failed 处理。
 */
export async function renderQqBotMaterial(
  request: QqBotMaterialRenderRequest,
  options: QqBotMaterialRenderOptions = {},
): Promise<QqBotMaterialRenderResult> {
  const signal = options.signal;
  throwIfMaterialAborted(signal);
  const normalized = normalizeQqBotMaterialRequest(request);
  const seed = normalized.seed ?? normalizeQqBotMaterialSeed();
  const rng = createQqBotMaterialRandom(seed, normalized.kind);
  options.onProgress?.({ stage: 'data', seed });
  const poolStartedAt = Date.now();
  const pool = await buildQqBotMaterialCandidatePool(
    {
      templateIds: normalized.templateIds,
      dataSource: normalized.dataSource,
      cities: normalized.cities,
    },
    signal,
  );
  throwIfMaterialAborted(signal);
  const dataLoadMs = Date.now() - poolStartedAt;
  if (dataLoadMs >= 3_000) {
    // 数据源冷读是出图超时的主要来源，留给运维日志一个明确的拆分点。
    console.warn(
      '[qq-bot-material]',
      JSON.stringify({
        event: 'material.data_slow',
        dataSource: normalized.dataSource,
        kind: normalized.kind,
        ...(normalized.cities ? { cities: normalized.cities } : {}),
        ms: dataLoadMs,
      }),
    );
  }
  if (!pool.candidates.length) {
    if (pool.loadErrors.length) {
      throw new QqBotMaterialError(
        normalized.dataSource === 'openmap' ? 'openmap_unavailable' : 'source_unavailable',
        `物料数据源暂时不可用：${pool.loadErrors[0]}`,
      );
    }
    throw new QqBotMaterialError(
      'no_candidate',
      `暂时抽不到可用的物料：${pool.unavailableReasons[0] ?? '没有满足模板条件的数据'}。`,
    );
  }

  // 先按真实对象、版式、样式分层打乱，避免候选多的模板在 /盲盒 里占掉额外概率。
  options.onProgress?.({ stage: 'select', seed });
  const orderedCandidates = orderQqBotMaterialCandidates(pool.candidates, rng);
  let lastRejection: unknown;
  let renderError: unknown;
  const maximumAttempts = Math.min(qqBotMaterialMaximumAttempts, orderedCandidates.length);
  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    throwIfMaterialAborted(signal);
    const candidate = orderedCandidates[attempt]!;
    const progress = { seed, templateId: candidate.templateId, attempt: attempt + 1 };
    options.onProgress?.({ ...progress, stage: 'prepare' });
    let prepared: PreparedMaterial;
    try {
      // prepare 里可能含同步网络请求（例如港铁站台号）；请求超时/断开时不再等它，
      // 但 prepare 本身不会被中止（结果可能被其它候选复用，风险低）。
      prepared = await raceMaterialWait(candidate.prepare(rng), signal);
    } catch (error) {
      if (error instanceof QqBotMaterialError && error.code === 'render_timeout') {
        throw error;
      }
      if (isSourceUnavailableError(error)) {
        throw new QqBotMaterialError('source_unavailable', describeError(error));
      }
      lastRejection = error;
      continue;
    }
    throwIfMaterialAborted(signal);
    try {
      const canvas = resolveQqBotMaterialCanvas(candidate.template, prepared.canvasBase);
      options.onProgress?.({ ...progress, stage: 'render' });
      const renderStartedAt = Date.now();
      const rendered = await renderMaterialTemplateToPng({
        template: candidate.template,
        values: prepared.values,
        canvas,
        // 数据来源口径：用户填不了的派生字段允许为空（与工作台导出口径一致）。
        validation: { allowMissingServerDerivedValues: true },
        signal,
      });
      const renderMs = Date.now() - renderStartedAt;
      if (renderMs >= 3_000) {
        console.warn(
          '[qq-bot-material]',
          JSON.stringify({
            event: 'material.render_slow',
            templateId: candidate.templateId,
            kind: resolveQqBotMaterialKind(candidate.templateId),
            ms: renderMs,
          }),
        );
      }
      throwIfMaterialAborted(signal);
      options.onProgress?.({ ...progress, stage: 'postprocess' });
      const final = await postProcessQqBotMaterialPng({
        templateId: candidate.templateId,
        png: rendered.png,
        widthPx: rendered.widthPx,
        heightPx: rendered.heightPx,
      });
      const kind = resolveQqBotMaterialKind(candidate.templateId);
      const code = buildQqBotMaterialCode(candidate.templateId, seed);
      // openmap 多城市：来源取「实际抽中站点所属城市」的候选来源；
      // server / sample 没有候选项级来源，继续用数据源级描述。
      const source = candidate.source ?? prepared.source ?? pool.source;
      return {
        png: final.png,
        widthPx: final.widthPx,
        heightPx: final.heightPx,
        templateId: candidate.templateId,
        templateVersion: candidate.template.version,
        templateTitle: candidate.template.title,
        kind,
        slug: resolveQqBotMaterialSlug(candidate.templateId),
        code,
        seed,
        card: buildQqBotMaterialCard({
          template: candidate.template,
          kind,
          code,
          source,
          summary: prepared.summary,
        }),
        source,
        canvas,
        input: prepared.values,
      };
    } catch (error) {
      if (signal?.aborted || isMaterialAbortError(error)) {
        throw new QqBotMaterialError('render_timeout', '物料生成超时，请稍后重试。');
      }
      renderError = error;
    }
  }

  throwIfMaterialAborted(signal);
  if (renderError) {
    throw new QqBotMaterialError('render_failed', `物料渲染失败：${describeError(renderError)}`);
  }
  throw new QqBotMaterialError(
    'no_candidate',
    `暂时抽不到可用的物料：${describeError(lastRejection) || '没有满足模板条件的数据'}。`,
  );
}

// ---------------------------------------------------------------------------
// HMAC 验签（机器人 → 网页端）
// ---------------------------------------------------------------------------

/** 机器人物料接口的签名请求头（与问一问机器人签名共用同一套 HMAC）。 */
export const QQ_BOT_MATERIAL_SIGNATURE_HEADER = QQ_BOT_SIGNATURE_HEADER;
/** 签名时间窗：±60 秒。 */
export const QQ_BOT_MATERIAL_SIGNATURE_TIME_WINDOW_SECONDS = QQ_BOT_SIGNATURE_TIME_WINDOW_SECONDS;

/** 读取机器人共享签名 secret；未配置返回 undefined（路由按 403 处理）。 */
export function readQqBotMaterialSecret(): string | undefined {
  return readQqBotSharedSecret();
}

/**
 * 生成 `x-yct-bot-signature` 头：`<unix秒>.<nonce>.<hex(HMAC-SHA256(secret, "<unix秒>.<nonce>.<sha256(body)>"))>`。
 * 机器人侧与校验脚本共用这一份实现，避免格式漂移。
 */
export function createQqBotMaterialSignature(input: {
  secret: string;
  body: string;
  timestampSeconds?: number;
  nonce?: string;
}): string {
  return createQqBotSignature(input);
}

export type QqBotMaterialSignatureFailure = QqBotSignatureFailure;

/** 校验签名头：格式、时间窗（±60 秒）、HMAC 常量时间比较，可选 nonce 重放去重。 */
export function verifyQqBotMaterialSignature(input: {
  secret: string;
  signature: string | null | undefined;
  body: string;
  nowMs?: number;
  replayGuard?: QqBotReplayGuard;
}): { ok: true; timestampSeconds: number } | { ok: false; reason: QqBotMaterialSignatureFailure } {
  return verifyQqBotSignature(input);
}

// ---------------------------------------------------------------------------
// 进程内限流：全局 60 次/分钟、并发 2
// ---------------------------------------------------------------------------

const qqBotMaterialRateLimitWindowMs = 60_000;
const qqBotMaterialRateLimitMaximum = 60;
const qqBotMaterialMaximumConcurrentRenders = 2;

let qqBotMaterialRateLimitWindowStart = 0;
let qqBotMaterialRateLimitCount = 0;
let qqBotMaterialInFlightRenders = 0;

/**
 * 全局滑动窗口限流：60 次/分钟。
 * 单机进程内计数够用；多实例部署前需要换成共享计数器（与方案 4.9 一致）。
 */
export function consumeQqBotMaterialRateLimit(nowMs: number = Date.now()): {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
} {
  if (
    qqBotMaterialRateLimitWindowStart === 0 ||
    nowMs - qqBotMaterialRateLimitWindowStart >= qqBotMaterialRateLimitWindowMs
  ) {
    qqBotMaterialRateLimitWindowStart = nowMs;
    qqBotMaterialRateLimitCount = 0;
  }
  if (qqBotMaterialRateLimitCount >= qqBotMaterialRateLimitMaximum) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil(
          (qqBotMaterialRateLimitWindowStart + qqBotMaterialRateLimitWindowMs - nowMs) / 1000,
        ),
      ),
    };
  }
  qqBotMaterialRateLimitCount += 1;
  return {
    allowed: true,
    remaining: qqBotMaterialRateLimitMaximum - qqBotMaterialRateLimitCount,
    retryAfterSeconds: 0,
  };
}

/** 清空限流窗口（校验脚本用）。 */
export function resetQqBotMaterialRateLimit(): void {
  qqBotMaterialRateLimitWindowStart = 0;
  qqBotMaterialRateLimitCount = 0;
}

/** 占用一个渲染并发槽位；并发已满返回 undefined。 */
export function tryAcquireQqBotMaterialRenderSlot(): (() => void) | undefined {
  if (qqBotMaterialInFlightRenders >= qqBotMaterialMaximumConcurrentRenders) {
    return undefined;
  }
  qqBotMaterialInFlightRenders += 1;
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    qqBotMaterialInFlightRenders = Math.max(0, qqBotMaterialInFlightRenders - 1);
  };
}

/** 重置并发计数（校验脚本用）。 */
export function resetQqBotMaterialRenderSlots(): void {
  qqBotMaterialInFlightRenders = 0;
}

// ---------------------------------------------------------------------------
// 错误辅助
// ---------------------------------------------------------------------------

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  return typeof error === 'string' ? error : '未知错误';
}

function isMaterialAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

/** 统一的「物料渲染超时」错误：路由映射成 504，机器人侧按 render_timeout 提示。 */
function createMaterialTimeoutError(message = '物料生成超时，请稍后重试。'): QqBotMaterialError {
  return new QqBotMaterialError('render_timeout', message);
}

/**
 * 等待一个可能被多个请求共享的缓存/加载 Promise，但允许当前请求用自己的 signal
 * 提前放弃等待。
 *
 * 关键：超时/机器人断开只结束「当前请求的等待」，底层共享加载继续跑并写缓存，
 * 不会因为没有群在等就丢掉已经付出的冷启动；也不会把中止传染给其它群。
 */
function raceMaterialWait<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.reject(createMaterialTimeoutError());
  }
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(createMaterialTimeoutError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

/**
 * 判断异常是否属于「数据源不可用」（网络 / 超时 / 上游 5xx），
 * 用于把地图或线网拉取失败映射成 503，而不是 404。
 */
function isSourceUnavailableError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (error instanceof QqBotMaterialError) {
    return error.status === 503;
  }
  const message = `${error.name} ${error.message}`;
  return /fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up|aborted|HTTP 5\d\d|网络|超时/iu.test(
    message,
  );
}
