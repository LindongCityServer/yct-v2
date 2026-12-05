import type { MaterialTransitStationExit } from '@yct/contracts';
import { parseJsAssignmentLiteral } from './js-literal';
import {
  fetchOpenMapFile,
  getPreferredOpenMapBaseUrl,
  listOpenMapCities,
  loadOpenMapCityBundle,
  OPENMAP_LICENSE_NAME,
  OPENMAP_LICENSE_URL,
  type OpenMapCityBundle,
} from './openmap-city-source';
import { parseOpenMapCityStations, type OpenMapStationRecord } from './openmap-transit-network';
import {
  buildOpenMapCityStatusModel,
  parseOpenMapOpeningHistory,
  parseOpenMapOffStationPlatformIds,
} from './openmap-opening-schedule';
import { inferOpenMapLoopDirection, type OpenMapLoopDirection } from './openmap-loop-direction';
import {
  buildMetroStationTransferInfo,
  parseOpenMapVirtualTransfers,
  type MetroStationTransferInfo,
  type OpenMapVirtualTransferIndex,
} from './openmap-metro-transfer-policy';
import {
  groupMetroStations,
  isOpenMapRailwayLine,
  isOpenMapRailwayStation,
} from './openmap-metro-station-groups';
import {
  resolveOpenMapTimetableContext,
  selectOpenMapTimetableTimes,
  type OpenMapTimetableContext,
} from './openmap-timetable-context';

/**
 * CGo OpenMap 城市数据的「地铁查询」只读层（车站 / 线路 / 城市目录）。
 *
 * 为什么不能直接用 `openmap-transit-network.ts` 的投影：
 * 投影只读 `stationIds`，会把**只用交路描述的线路**（`stationIds-wayN` +
 * `wayNames` + `hasbranch`）整条丢掉——实测北京 1 号线（M1）、上海 5/10/11 号线
 * （SH5/SH10/SH11）在投影后的 `stationIds` 为空。本模块额外拉取原始
 * `city/<id>/data_lines.js`（仍走 `fetchOpenMapFile` 的 1 小时 Next data cache），
 * 自行解析交路站序，再与投影出的「当前状态」口径对齐：
 *
 * - 已关闭/拆除/仅沿革演示的车站与线路（`bundle.dataStatus.excluded*`）不进入查询索引，
 *   与物料投影口径一致；
 * - 未开通车站 / 未开通区段**保留但显式标注**（`opened: false`、`status: 'unopened'`），
 *   OpenMap 是规划/在建数据源，不能把未开通对象静默当成已开通回答；
 * - 装饰性线路（`isPointOnly`，如沈阳/北京的 `Rwy` 中国铁路散点）不进索引；
 * - 跨城示意线路（`foreign`，如上海图里的苏州 11 号线、苏州图里的上海 11 号线）
 *   不计入本城线路，仅在车站结果里以 `foreign: true` 标注展示。
 *
 * 数据缺口（写入 docs/OPENMAP_DATA_SOURCE.md）：
 * - OpenMap 没有时刻表/班次/首末班/票价字段，本模块**不输出也不推断**这些信息；
 * - OpenMap 没有直通/共线字段。少量已确认的直通/共线关系放在本文件的人工白名单
 *   {@link OPENMAP_METRO_THROUGH_SERVICE_NOTES}，来源可追溯，且只作为「降级提示」
 *   附在线路结果里，绝不改写线路数据；
 * - 只出现在交路里、投影快照里没有的线路（如北京 M1）其车站无法用
 *   `bundle.snapshot.nodes` 判定开通状态，回退到 `data_stations.js` 的 `type: "no"` +
 *   `dataStatus.heldStationIds`；若这些站又被 `data_opening.js` 补开，可能误标为未开通，
 *   需要城市项目补全 `data_stations.js` 或后续扩展投影层（见文档「已知缺口」）。
 */

/** 响应里统一使用的数据来源描述（机器人与问一问都要标注来源与许可）。 */
export interface MetroSourceInfo {
  name: string;
  url: string;
  site: string;
  /** `AGPL-3.0 / ODbL`。 */
  license: string;
  licenseUrl: string;
  /** 本次实际命中的 OpenMap 数据源根地址（官方站 / 镜像 / 管理员本地源）。 */
  sourceUrl: string;
  /** 城市数据拉取时间（ISO）；城市目录响应为响应生成时间。 */
  fetchedAt: string;
}

export const OPENMAP_METRO_QUERY_SOURCE_NAME = 'CGo OpenMap';
export const OPENMAP_METRO_QUERY_GITHUB_URL = 'https://github.com/CGo-Project/CGo-OpenMap';
export const OPENMAP_METRO_QUERY_SITE_URL = 'https://centralgo.site/dev/openmap/';

/** 所有成功响应都会带上的免责与数据边界说明。 */
export const METRO_QUERY_DISCLAIMER =
  '数据来源：CGo OpenMap（AGPL-3.0 / ODbL）。OpenMap 收录线网拓扑（线路、车站、出入口、运营单位），不含班次、票价与实时运营状态；首末班只在部分城市（大连、长春、呼和浩特、沈阳等）收录，哈尔滨等城市暂未收录（响应里的 timetableAvailable 会标明）。直通/共线运行关系以车内报站和当地官方信息为准。';

/** 城市没有逐站首末班数据时的稳定说明（不得用空对象或编造时刻替代）。 */
export const METRO_TIMETABLE_UNAVAILABLE_NOTE = '该城市暂未收录首末班数据。';

/** 城市提供了首末班文件但当前接口尚未适配该格式时的稳定说明。 */
export const METRO_TIMETABLE_UNSUPPORTED_NOTE = '该城市的首末班数据格式暂未适配，暂不展示。';

/** 非白名单线路统一附带的直通/共线降级文案（机器人与网页问一问都会再说一次，慎重复制）。 */
export const METRO_GENERIC_THROUGH_NOTE =
  '若列车为直通/共线运行，线路归属以车内报站和当地官方信息为准。';

/** 参数长度上限（站名/线路名/关键字；城市 id 也按此校验）。 */
export const METRO_QUERY_MAX_PARAM_LENGTH = 40;

/** 候选列表最多返回条数（歧义/模糊搜索）。 */
export const METRO_QUERY_MAX_CANDIDATES = 10;

/** 跨城索引默认并发加载城市数（8–10 之间；轻量站点/线路/沿革加载，默认 10）。 */
export const METRO_CROSS_CITY_CONCURRENCY = 10;

/** 跨城搜索单次请求的总 deadline（毫秒）；超时返回已完成部分并标 `partial:true`。 */
export const METRO_CROSS_CITY_DEADLINE_MS = 8000;

/** 单个城市加载超时（毫秒）：慢/坏城市快速跳过，不拖住整批。 */
export const METRO_CROSS_CITY_CITY_TIMEOUT_MS = 2500;

/** 首次搜索 partial 后，后台继续补齐剩余城市的 deadline（毫秒，不阻塞响应）。 */
export const METRO_CROSS_CITY_BACKGROUND_DEADLINE_MS = 30_000;

/** 跨城索引缓存时长（10 分钟）。 */
export const METRO_CROSS_CITY_CACHE_TTL_MS = 10 * 60 * 1000;

/** 城市加载失败后的负缓存：60 秒内不重复尝试，避免每次跨城搜索都等同一个失败城市。 */
const METRO_CROSS_CITY_FAILED_RETRY_MS = 60 * 1000;

/** 跨城搜索跳过的城市状态（offline 含 `beijing_plan` 规划线网；demo/updating 保留并标注）。 */
const METRO_CROSS_CITY_EXCLUDED_STATUSES = new Set([
  'offline',
  'beijing_plan',
  'planned',
  'planning',
]);

const METRO_DATASET_CACHE_TTL_MS = 60 * 60 * 1000;
const STATION_WAY_KEY_PATTERN = /^stationIds-way([1-9]\d*)$/u;

// ---------------------------------------------------------------------------
// 原始数据解析：交路（stationIds-wayN）
// ---------------------------------------------------------------------------

/** 原始 `data_lines.js` 里的一条交路。`key` 形如 `way1` / `main`。 */
export interface OpenMapMetroLineWaySource {
  key: string;
  /** `wayNames` 里的显示名；缺省时由首末站推导。 */
  name?: string;
  stationIds: string[];
}

/** 原始 `data_lines.js` 的一条线路（在 OpenMapLineRecord 之外保留交路与 foreign）。 */
export interface OpenMapMetroLineSource {
  id: string;
  name?: string;
  color?: string;
  company?: string;
  mode?: string;
  type?: string;
  isLoop: boolean;
  isPointOnly: boolean;
  /** 跨城示意线路的来源城市 id（如上海数据里的苏州 11 号线是 `suzhou`）。 */
  foreign?: string;
  /** 兼容旧字段：只有单站序的线路。 */
  stationIds: string[];
  /** 交路序列；只有 `stationIds` 时是一条 `main` 交路。 */
  ways: OpenMapMetroLineWaySource[];
}

/**
 * 解析 `city/<id>/data_lines.js`，保留 `stationIds-wayN` 多交路。
 *
 * 交路模型的官方约定（见 CGo OpenMap 上海线路文件头注释）：多交路（含支线）线路用
 * `stationIds-way1 … stationIds-way99` 描述每一条完整运营交路，`wayNames` 写显示名；
 * 单站序线路仍用 `stationIds`。`foreign` 字段标记跨城示意线路（不计入本城线路统计）。
 */
export function parseOpenMapMetroLineSource(source: string): OpenMapMetroLineSource[] {
  const literal = parseJsAssignmentLiteral(source, 'linesData');
  if (!Array.isArray(literal)) {
    throw new Error('无法解析 CGo OpenMap 线路数据（linesData）。');
  }
  const lines: OpenMapMetroLineSource[] = [];
  for (const item of literal) {
    const record = asRecord(item);
    if (!record) continue;
    const id = readString(record.id);
    if (!id) continue;
    const wayNames = asRecord(record.wayNames);
    const wayEntries: Array<{ key: string; numeric: number; stationIds: string[] }> = [];
    for (const [key, value] of Object.entries(record)) {
      const match = STATION_WAY_KEY_PATTERN.exec(key);
      if (!match || !Array.isArray(value)) continue;
      wayEntries.push({
        key: `way${match[1]}`,
        numeric: Number(match[1]),
        stationIds: readStringList(value),
      });
    }
    wayEntries.sort((left, right) => left.numeric - right.numeric);
    const ways: OpenMapMetroLineWaySource[] = wayEntries.map((entry) => {
      const name = readString(wayNames?.[entry.key]);
      return {
        key: entry.key,
        ...(name ? { name } : {}),
        stationIds: entry.stationIds,
      };
    });
    const stationIds = Array.isArray(record.stationIds) ? readStringList(record.stationIds) : [];
    if (!ways.length && stationIds.length) {
      ways.push({ key: 'main', stationIds });
    }
    const name = readString(record.name);
    const color = readString(record.color);
    const company = readString(record.company);
    const foreign = readString(record.foreign);
    lines.push({
      id,
      ...(name ? { name } : {}),
      ...(color ? { color } : {}),
      ...(company ? { company } : {}),
      ...(readString(record.mode) ? { mode: readString(record.mode) } : {}),
      ...(readString(record.type) ? { type: readString(record.type) } : {}),
      isLoop: record.isLoop === true,
      isPointOnly: record.isPointOnly === true,
      ...(foreign ? { foreign } : {}),
      stationIds,
      ways,
    });
  }
  return lines;
}

// ---------------------------------------------------------------------------
// 数据集（解析后的城市地铁索引）
// ---------------------------------------------------------------------------

export type MetroLineStatus = 'open' | 'partial' | 'unopened';

/** 查询索引里的一条线路（已过滤装饰线/已关闭线；foreign 线路单独存放）。 */
export interface MetroLineIndex {
  id: string;
  name: string;
  /** 线路名归一化键（数字线路为 `#1`，命名线路为去尾「线」后的名字）。 */
  nameKey: string;
  color?: string;
  company?: string;
  isLoop: boolean;
  loopDirection?: OpenMapLoopDirection;
  isForeign: boolean;
  /** foreign 线路的来源城市 id。 */
  foreignFrom?: string;
  status: MetroLineStatus;
  stationIds: string[];
  stationCount: number;
  unopenedStationCount: number;
  ways: Array<{ key: string; name: string; stationIds: string[] }>;
}

/** 车站/线路查询索引里的一条首末班方向记录（已归一化为接口字段）。 */
export interface MetroTimetableEntryRecord {
  lineId: string;
  lineName: string;
  /** 线路汇总时刻对应的发车站；不能从目的地或上/下行反推。 */
  originStationId?: string;
  originStation?: string;
  /** 数据源里的方向（`up`/`down`）；有些城市只给终点，不标方向。 */
  direction?: 'up' | 'down';
  destination: string;
  /** 数据源里的终点站 id（`line-first`/`line-last` 代号已解析成站名，不再保留代号）。 */
  destinationStationId?: string;
  /** 默认首班（优先工作日/全周最早）。 */
  first: string;
  /** 默认末班（优先夏季/全周最晚）。 */
  last: string;
  /** 首班分工作日/休息日（仅当源数据分开给出且不同时保留）。 */
  firstWorkday?: string;
  firstRestday?: string;
  /** 首班分夏季/冬季（沈阳 stacard；仅当夏/冬季不同时保留）。 */
  firstSummer?: string;
  firstWinter?: string;
  /** 末班分工作日/休息日（大连格式）。 */
  lastWorkday?: string;
  lastRestday?: string;
  /** 末班分夏季/冬季（长春/沈阳；仅当夏/冬季不同时保留）。 */
  lastSummer?: string;
  lastWinter?: string;
  /** 数据源标注的服务/车种标签（如“全程车”“夏季/冬季”），没有时省略。 */
  serviceLabel?: string;
}

/** 城市的首末班数据索引（`data_timetable.js` / `stacard/data.js` 解析结果）。 */
export interface MetroCityTimetableDataset {
  /** 是否解析到逐站首末班数据。 */
  available: boolean;
  /**
   * 数据格式标识（用于文档与排查）：
   * dalian / changchun / hohhot / shenyang（仅官网入口）/ shenyang-stacard（逐站夏/冬季）/
   * empty / unsupported。
   */
  format:
    'dalian' | 'changchun' | 'hohhot' | 'shenyang' | 'shenyang-stacard' | 'empty' | 'unsupported';
  /** 展示给用户的数据来源；无数据时省略。 */
  source?: string;
  /** 数据说明（来源时效、贯通区段合并、季节性末班等）。 */
  note?: string;
  /** 数据采集时间（源文件提供时）。 */
  retrievedAt?: string;
  /** `${stationId}|${lineId}` → 该站该线的首末班方向记录。 */
  entriesByStationLine: ReadonlyMap<string, readonly MetroTimetableEntryRecord[]>;
  /** 城市官网站点查询入口（沈阳/大连/长春/呼和浩特等按源文件生成）。 */
  officialQueryUrlByStationId: ReadonlyMap<string, string>;
  /** 贯通运行分组：贯通区段车站要同时展示两条线路的时刻（大连 13↔3 支线）。 */
  throughGroups: ReadonlyArray<{
    id: string;
    lineIds: readonly string[];
    stationIds: readonly string[];
  }>;
  /** 该城市没有首末班数据时的稳定说明。 */
  unavailableNote: string;
}

/** 查询索引里的车站。 */
export interface MetroStationEntry {
  id: string;
  cn?: string;
  en?: string;
  mn?: string;
  /** 用于展示与匹配的名字（中文名优先）。 */
  names: string[];
  /** 归一化名字（NFKC、去空白、小写），用于精确/前缀/包含匹配。 */
  normalizedNames: string[];
  opened: boolean;
  /** 经过本站的本城线路 id（顺序按 data_lines.js）。 */
  lineIds: string[];
  /** 经过本站的跨城示意线路 id。 */
  foreignLineIds: string[];
  /** 同一换乘站的原始站区，供合并出口/首末班；原始线路站序仍使用各自 ID。 */
  members?: MetroStationEntry[];
}

export interface MetroCityDataset {
  city: { id: string; name: string; status?: string; themeColor?: string };
  stations: MetroStationEntry[];
  stationById: ReadonlyMap<string, MetroStationEntry>;
  lines: MetroLineIndex[];
  foreignLines: MetroLineIndex[];
  lineById: ReadonlyMap<string, MetroLineIndex>;
  foreignLineById: ReadonlyMap<string, MetroLineIndex>;
  exitsByStationId: ReadonlyMap<string, readonly MaterialTransitStationExit[]>;
  /** 首末班数据索引（`data_timetable.js`；城市没有或未适配时 available=false）。 */
  timetable: MetroCityTimetableDataset;
  /** 按 CGo OpenMap 规则判定的本次查询日期；缓存不得跨北京时间午夜。 */
  timetableContext: OpenMapTimetableContext;
  /** 上游 `data_virtual_transfers.js` 的免费/付费站外换乘表；城市未收录时为空表。 */
  virtualTransfers: OpenMapVirtualTransferIndex;
  /** 原始站点名（含国铁徽标与已关闭站），用于按站名展示虚拟换乘对端站。 */
  stationNamesById: ReadonlyMap<string, string>;
  /** 原始数据里带铁路接驳图标的站点 id；未进地铁索引时按国铁对端展示。 */
  railwayStationIds: ReadonlySet<string>;
  /** 城市是否提供 `data_exits.js`（false = 该城市没有出入口数据，不是「没有出口」）。 */
  hasExitData: boolean;
  /** 是否检测到「只用交路描述、投影会丢」的线路（用于响应备注与文档）。 */
  hasWayOnlyLines: boolean;
  source: MetroSourceInfo;
  /** 数据降级说明（可选文件失败、城市状态非 active、交路补全等）。 */
  notes: string[];
}

export interface BuildMetroCityDatasetInput {
  city: { id: string; name: string; status?: string; themeColor?: string };
  stationsSource: string;
  linesSource: string;
  /** 可选：`city/<id>/data_timetable.js` 原始文本；缺省 = 该城市没有首末班数据。 */
  timetableSource?: string;
  /** 可选：`city/<id>/stacard/data.js` 原始文本（目前只有沈阳有，逐站夏/冬季首末班）。 */
  stacardSource?: string;
  /** 可选：`city/<id>/data_virtual_transfers.js` 原始文本（免费/付费站外换乘分类）。 */
  virtualTransfersSource?: string;
  /** 上游共享日期日历与城市季节配置（仅解析字面量，不执行脚本）。 */
  timetableRendererSource?: string;
  timetableServiceSource?: string;
  /** 日期类型与城市季节规则采用的查询时刻；缺省 `new Date()`，离线测试可注入。 */
  now?: Date;
  /** 同一城市的 bundle（提供当前状态排除口径、出入口资料、来源与拉取时间）。 */
  bundle: OpenMapCityBundle;
}

/**
 * 由原始文件文本 + 同城市 bundle 构建查询数据集（纯函数，不联网）。
 * 离线校验脚本直接调用本函数，`loadMetroCityDataset` 只负责拉取与缓存。
 */
export function buildMetroCityDataset(input: BuildMetroCityDatasetInput): MetroCityDataset {
  const rawStations = parseOpenMapCityStations(input.stationsSource);
  const rawStationById = new Map<string, OpenMapStationRecord>();
  for (const station of rawStations) {
    const id = station.id.trim();
    if (id) rawStationById.set(id, station);
  }
  const stationNamesById = new Map<string, string>();
  const railwayStationIds = new Set<string>();
  for (const [id, station] of rawStationById) {
    const name = station.cn?.trim() || station.en?.trim();
    if (name) stationNamesById.set(id, name);
    // rdot/rtsf 也用于真实地铁站的铁路接驳图标；只有未进入地铁索引时才按国铁对端展示。
    if (isOpenMapRailwayStation(station) || /^(?:rdot|rtsf)$/iu.test(station.type ?? '')) {
      railwayStationIds.add(id);
    }
  }
  const sourceLines = parseOpenMapMetroLineSource(input.linesSource);

  const dataStatus = input.bundle.dataStatus;
  const excludedStationIds = new Set(dataStatus.excludedStationIds);
  const excludedLineIds = new Set(dataStatus.excludedLineIds);
  const heldStationIds = new Set(dataStatus.heldStationIds);
  const openedNodeIds = new Set(input.bundle.snapshot.nodes.map((node) => node.id));
  const plannedNodeIds = new Set(
    (input.bundle.snapshot.unopenedTopology?.nodes ?? [])
      .filter((node) => node.operationStatus === 'planned')
      .map((node) => node.id),
  );

  /**
   * 车站当前状态口径（与物料投影对齐）：
   * 1. 已关闭/拆除/沿革演示 → excluded（不进入索引）；
   * 2. 出现在已开通快照里 → open（含开通时刻表补开的站）；
   * 3. 暂缓站/原始 `type: "no"`/未开通拓扑里的 planned 站 → unopened；
   * 4. 其余视为 open（交路里出现、但快照投影不覆盖的车站）。
   */
  const resolveStationState = (stationId: string): 'open' | 'unopened' | 'excluded' => {
    if (excludedStationIds.has(stationId)) return 'excluded';
    if (openedNodeIds.has(stationId)) return 'open';
    if (heldStationIds.has(stationId)) return 'unopened';
    if (rawStationById.get(stationId)?.type === 'no') return 'unopened';
    if (plannedNodeIds.has(stationId)) return 'unopened';
    return 'open';
  };

  const sanitizeStationIds = (stationIds: readonly string[]): string[] => {
    const result: string[] = [];
    const seen = new Set<string>();
    for (const raw of stationIds) {
      const id = raw.trim();
      if (!id || seen.has(id)) continue;
      if (!rawStationById.has(id)) continue;
      if (resolveStationState(id) === 'excluded') continue;
      seen.add(id);
      result.push(id);
    }
    return result;
  };

  const stationName = (stationId: string): string => {
    const station = rawStationById.get(stationId);
    return station?.cn?.trim() || station?.en?.trim() || stationId;
  };

  interface MetroLineDraft {
    source: OpenMapMetroLineSource;
    ways: Array<{ key: string; name: string; stationIds: string[] }>;
    stationIds: string[];
  }

  const buildLineDraft = (source: OpenMapMetroLineSource): MetroLineDraft | undefined => {
    const ways = source.ways.flatMap((way) => {
      const stationIds = sanitizeStationIds(way.stationIds);
      if (!stationIds.length) return [];
      const name =
        way.name?.trim() ||
        `${stationName(stationIds[0]!)}—${stationName(stationIds[stationIds.length - 1]!)}`;
      return [{ key: way.key, name, stationIds }];
    });
    if (!ways.length) return undefined;
    const stationIds: string[] = [];
    const seen = new Set<string>();
    for (const way of ways) {
      for (const id of way.stationIds) {
        if (seen.has(id)) continue;
        seen.add(id);
        stationIds.push(id);
      }
    }
    return { source, ways, stationIds };
  };

  const lineDrafts: MetroLineDraft[] = [];
  const foreignLineDrafts: MetroLineDraft[] = [];
  let hasWayOnlyLines = false;
  for (const source of sourceLines) {
    // 装饰线（国铁徽标散点）与已关闭/已拆除线路不进入查询索引。
    if (isOpenMapRailwayLine(source)) continue;
    if (excludedLineIds.has(source.id)) continue;
    if (!source.stationIds.length && source.ways.some((way) => way.key !== 'main')) {
      hasWayOnlyLines = true;
    }
    const draft = buildLineDraft(source);
    if (!draft) continue;
    if (source.foreign) foreignLineDrafts.push(draft);
    else lineDrafts.push(draft);
  }

  const stationEntries = new Map<string, MetroStationEntry>();
  const ensureStation = (stationId: string): MetroStationEntry | undefined => {
    const existing = stationEntries.get(stationId);
    if (existing) return existing;
    const raw = rawStationById.get(stationId);
    if (!raw || isOpenMapRailwayStation(raw)) return undefined;
    const names = uniqueStrings(
      [raw.cn, raw.en, raw.mn, ...(raw.aliases ?? [])].filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      ),
    );
    if (!names.length) return undefined;
    const entry: MetroStationEntry = {
      id: stationId,
      ...(raw.cn?.trim() ? { cn: raw.cn.trim() } : {}),
      ...(raw.en?.trim() ? { en: raw.en.trim() } : {}),
      ...(raw.mn?.trim() ? { mn: raw.mn.trim() } : {}),
      names,
      normalizedNames: uniqueStrings(names.map(normalizeMetroStationName)),
      opened: resolveStationState(stationId) === 'open',
      lineIds: [],
      foreignLineIds: [],
    };
    stationEntries.set(stationId, entry);
    return entry;
  };
  for (const draft of [...lineDrafts, ...foreignLineDrafts]) {
    const isForeign = Boolean(draft.source.foreign);
    for (const stationId of draft.stationIds) {
      const station = ensureStation(stationId);
      if (!station) continue;
      if (isForeign) {
        if (!station.foreignLineIds.includes(draft.source.id)) {
          station.foreignLineIds.push(draft.source.id);
        }
      } else if (!station.lineIds.includes(draft.source.id)) {
        station.lineIds.push(draft.source.id);
      }
    }
  }

  /**
   * 整段未开通兜底：`data_notopen.js` 仍生效（`dataStatus.unopenedLineIds`）且该线路在已开通
   * 快照里一个站都没有（物料投影也会把整条线路排除），视为整条线路尚未开通；只在交路里出现、
   * 无法用快照判断的原始 `type: "dot"` 车站同步降级为未开通（长春 5 号线这类“在建线路”）。
   */
  const strictlyUnopenedLineIds = new Set(
    lineDrafts
      .filter((draft) => dataStatus.unopenedLineIds.includes(draft.source.id))
      .filter((draft) => draft.stationIds.every((id) => !openedNodeIds.has(id)))
      .map((draft) => draft.source.id),
  );
  if (strictlyUnopenedLineIds.size > 0) {
    for (const station of stationEntries.values()) {
      if (!station.opened || openedNodeIds.has(station.id)) continue;
      if (!station.lineIds.length) continue;
      if (station.lineIds.every((lineId) => strictlyUnopenedLineIds.has(lineId))) {
        station.opened = false;
      }
    }
  }

  const toLineIndex = (draft: MetroLineDraft): MetroLineIndex => {
    const openedStationCount = draft.stationIds.filter(
      (id) => stationEntries.get(id)?.opened === true,
    ).length;
    const status: MetroLineStatus =
      openedStationCount === 0
        ? 'unopened'
        : openedStationCount < draft.stationIds.length
          ? 'partial'
          : 'open';
    const color = normalizeHexColor(draft.source.color);
    const company = draft.source.company?.trim();
    const name = draft.source.name?.trim() || draft.source.id;
    return {
      id: draft.source.id,
      name,
      nameKey: normalizeMetroLineName(name),
      ...(color ? { color } : {}),
      ...(company ? { company } : {}),
      isLoop: draft.source.isLoop,
      ...(draft.source.isLoop
        ? {
            loopDirection: inferOpenMapLoopDirection(
              (draft.source.ways[0]?.stationIds ?? []).map((id) => rawStationById.get(id)),
            ),
          }
        : {}),
      isForeign: Boolean(draft.source.foreign),
      ...(draft.source.foreign ? { foreignFrom: draft.source.foreign } : {}),
      status,
      stationIds: draft.stationIds,
      stationCount: draft.stationIds.length,
      unopenedStationCount: draft.stationIds.length - openedStationCount,
      ways: draft.ways,
    };
  };

  const lines: MetroLineIndex[] = lineDrafts.map(toLineIndex);
  const foreignLines: MetroLineIndex[] = foreignLineDrafts.map(toLineIndex);

  const exitsByStationId = new Map<string, MaterialTransitStationExit[]>();
  for (const profile of input.bundle.supplement?.stations ?? []) {
    exitsByStationId.set(profile.nodeId, [...(profile.exits ?? [])]);
  }

  const lineById = new Map(lines.map((line) => [line.id, line] as const));
  const foreignLineById = new Map(foreignLines.map((line) => [line.id, line] as const));

  const timetable = buildMetroCityTimetableDataset({
    ...(input.timetableSource ? { source: input.timetableSource } : {}),
    ...(input.stacardSource ? { stacardSource: input.stacardSource } : {}),
    ...(input.now ? { now: input.now } : {}),
    cityId: input.city.id,
    lines: lines.map((line) => ({ id: line.id, name: line.name, stationIds: line.stationIds })),
    stationOpened: (stationId) => resolveStationState(stationId) === 'open',
    stationName: (stationId) => {
      const station = rawStationById.get(stationId);
      return station?.cn?.trim() || station?.en?.trim();
    },
  });

  // 可选文件的解析/读取失败只作为内部降级信息，不把文件 URL、错误偏移等细节
  // 直接放进用户可见的 notes（机器人会把 notes 原样发到群里）。
  const virtualTransfers = parseOpenMapVirtualTransfers(input.virtualTransfersSource);
  const notes = dataStatus.degradedInputs.map(toUserFacingDataQualityNote);
  if (virtualTransfers.error) {
    notes.push('OpenMap 虚拟换乘配置无法解析，车站换乘方式暂不展示免费/付费分类。');
  }
  if (input.city.status && input.city.status !== 'active') {
    notes.push(
      `CGo OpenMap 注册表把该城市标记为「${input.city.status}」，线网数据可能不完整，仅供参考。`,
    );
  }
  if (hasWayOnlyLines) {
    notes.push(
      '部分线路使用交路（stationIds-wayN）描述，OpenMap 的快照投影不包含这些线路；本查询已按原始交路还原站序。',
    );
  }

  const stationGroups = groupMetroStations(
    [...stationEntries.values()].map((station) => ({
      id: station.id,
      name: primaryStationName(station),
      lineIds: station.lineIds,
    })),
    lines,
  );
  const groupedStations = stationGroups.map((group): MetroStationEntry => {
    const members = group.memberIds.map((id) => stationEntries.get(id)!);
    const first = members[0]!;
    if (members.length === 1) return first;
    const names = uniqueStrings([group.name, ...members.flatMap((member) => member.names)]);
    return {
      ...first,
      ...(first.cn ? { cn: group.name } : { en: group.name }),
      names,
      normalizedNames: uniqueStrings(names.map(normalizeMetroStationName)),
      opened: members.some((member) => member.opened),
      lineIds: uniqueStrings(members.flatMap((member) => member.lineIds)),
      foreignLineIds: uniqueStrings(members.flatMap((member) => member.foreignLineIds)),
      members,
    };
  });
  const groupedStationById = new Map<string, MetroStationEntry>();
  for (const station of groupedStations) {
    for (const member of station.members ?? [station]) groupedStationById.set(member.id, station);
  }

  return {
    city: {
      id: input.city.id,
      name: input.city.name,
      ...(input.city.status ? { status: input.city.status } : {}),
      ...(input.city.themeColor ? { themeColor: input.city.themeColor } : {}),
    },
    stations: groupedStations,
    stationById: groupedStationById,
    lines,
    foreignLines,
    lineById,
    foreignLineById,
    exitsByStationId,
    timetable,
    timetableContext: resolveOpenMapTimetableContext({
      cityId: input.city.id,
      now: input.now,
      rendererSource: input.timetableRendererSource,
      serviceSource: input.timetableServiceSource,
      timetableSource: input.timetableSource,
    }),
    hasExitData: input.bundle.dataFiles.exits,
    virtualTransfers,
    stationNamesById,
    railwayStationIds,
    hasWayOnlyLines,
    source: buildMetroSourceInfo({
      sourceUrl: input.bundle.sourceUrl,
      fetchedAt: input.bundle.fetchedAt,
    }),
    notes,
  };
}

// ---------------------------------------------------------------------------
// 首末班（city/<id>/data_timetable.js）：各城市格式解析
//
// CGo OpenMap 各省市首末班文件格式不统一，这里按文件内容特征分派：
// - 大连：`DALIAN_TIMETABLE_DATA` 纯字面量（按车站 × 线路 × 班次），
//   `DALIAN_TIMETABLE_THROUGH_GROUPS` 描述 13 号线与 3 号线支线的贯通区段；
// - 长春：`ccLine(...)` 辅助函数构建（不能 eval），用括号/引号感知的提取器还原，
//   行按 data_lines 站序排列、剔除历史演示站 0323；
// - 呼和浩特：`GLOBAL_SCHEDULE_DATA` 纯字面量（按线路 × 车站 × 终点方向）；
// - 沈阳：没有逐站首末班，只有官网站点查询入口（SYMTC_STATION_INFO_BASE + 编号规则）；
// - 哈尔滨及其他空文件：如实返回「暂未收录」，不推算、不编造。
// ---------------------------------------------------------------------------

export type MetroTimetableFormat = MetroCityTimetableDataset['format'];

/** 只按真实代码判断格式：注释里提到的字段名（如南京骨架文件注释里的 `directions`）不能误判。 */
function stripJsComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, ' ').replace(/(^|[^:])\/\/[^\n]*/gu, '$1 ');
}

/** 把内部降级说明转成稳定的用户可读提示，避免暴露 URL、键偏移等实现细节。 */
function toUserFacingDataQualityNote(value: unknown): string {
  const text = String(value ?? '');
  if (/data_opening_history|opening_history|沿革/iu.test(text)) {
    return '该城市的运营沿革数据读取失败，当前状态按基础开通信息展示，仅供参考。';
  }
  if (/data_exits|data_facilities|出入口|设施/iu.test(text)) {
    return '该城市的出入口/站内设施数据读取失败，本次不展示这部分资料。';
  }
  return '该城市的部分可选数据文件读取失败，相关内容按降级口径展示，仅供参考。';
}

/** 按文件内容特征识别首末班数据格式（纯函数）。 */
export function detectMetroTimetableFormat(source: string | undefined): MetroTimetableFormat {
  const text = stripJsComments(source?.trim() ?? '').trim();
  if (!text) return 'empty';
  if (/DALIAN_TIMETABLE_DATA\s*=/u.test(text)) return 'dalian';
  if (/ccLine\s*\(/u.test(text)) return 'changchun';
  // 沈阳车站卡片（stacard/data.js）：逐站夏/冬季首末班，必须先于 shenyang 的官网入口判断。
  if (/SHENYANG_STACARD_DATA\s*=/u.test(text)) return 'shenyang-stacard';
  // 沈阳用官网编号规则生成逐站查询入口，必须先于「空骨架」判断（它的 GLOBAL_SCHEDULE_DATA 初始也是 {}）。
  if (/SYMTC_STATION_INFO_BASE|SYMTC_OFFICIAL_STATION_ID_RULES/u.test(text)) return 'shenyang';
  // 空骨架必须在格式判断之前识别：南京/哈尔滨等城市只有占位文件，不能误判成呼和浩特。
  if (
    /(?:GLOBAL_SCHEDULE_DATA|HARBIN_TIMETABLE_DATA|NANJING_TIMETABLE_DATA)\s*=\s*\{\s*\}\s*;/u.test(
      text,
    )
  ) {
    return 'empty';
  }
  if (/GLOBAL_SCHEDULE_DATA\s*=/u.test(text) && /directions\s*:/u.test(text)) return 'hohhot';
  return 'unsupported';
}

interface TimetableBuildInput {
  source?: string;
  /** 沈阳车站卡片 `stacard/data.js` 原文（可选；有则合并进逐站首末班）。 */
  stacardSource?: string;
  /** 判定当前季节（北京时间 4–10 月夏季）；缺省 `new Date()`。 */
  now?: Date;
  cityId: string;
  lines: ReadonlyArray<{ id: string; name: string; stationIds: string[] }>;
  stationName: (stationId: string) => string | undefined;
  stationOpened?: (stationId: string) => boolean;
}

const DALIAN_WORKDAY_CODES: readonly number[] = [2, 3, 4, 5, 6];
const DALIAN_RESTDAY_CODES: readonly number[] = [1, 7];

function emptyTimetable(
  format: MetroTimetableFormat,
  unavailableNote: string,
  extra: { source?: string; note?: string } = {},
): MetroCityTimetableDataset {
  return {
    available: false,
    format,
    entriesByStationLine: new Map(),
    officialQueryUrlByStationId: new Map(),
    throughGroups: [],
    unavailableNote,
    ...(extra.source ? { source: extra.source } : {}),
    ...(extra.note ? { note: extra.note } : {}),
  };
}

/** 构建一个城市的首末班索引（纯函数；`source` 缺省 = 该城市没有首末班文件）。 */
export function buildMetroCityTimetableDataset(
  input: TimetableBuildInput,
): MetroCityTimetableDataset {
  const source = input.source;
  const format = detectMetroTimetableFormat(source);
  const text = source ?? '';
  // 沈阳车站卡片（stacard/data.js）优先合并：有逐站夏/冬季数据时，不再把沈阳当“无首末班”。
  const stacard = buildShenyangStacardTimetable(input.stacardSource, input);
  if (stacard) {
    const base =
      format === 'shenyang'
        ? buildShenyangTimetable(text, input)
        : emptyTimetable('shenyang-stacard', METRO_TIMETABLE_UNAVAILABLE_NOTE);
    return mergeShenyangStacardTimetable(base, stacard);
  }
  switch (format) {
    case 'dalian':
      return buildDalianTimetable(text, input);
    case 'changchun':
      return buildChangchunTimetable(text, input);
    case 'hohhot':
      return buildHohhotTimetable(text, input);
    case 'shenyang':
    case 'shenyang-stacard':
      return buildShenyangTimetable(text, input);
    case 'empty':
      return emptyTimetable('empty', METRO_TIMETABLE_UNAVAILABLE_NOTE);
    case 'unsupported':
      return emptyTimetable('unsupported', METRO_TIMETABLE_UNSUPPORTED_NOTE);
  }
}

function buildDalianTimetable(
  source: string,
  input: TimetableBuildInput,
): MetroCityTimetableDataset {
  const lineById = new Map(input.lines.map((line) => [line.id, line] as const));
  const data = asRecord(parseTimetableAssignment(source, 'DALIAN_TIMETABLE_DATA'));
  if (!data) {
    return emptyTimetable('dalian', '大连首末班数据解析失败，暂不展示。');
  }
  const sourceRecord = asRecord(parseTimetableAssignment(source, 'DALIAN_TIMETABLE_SOURCE'));
  const provider = readString(sourceRecord?.provider) ?? '大连公共交通建设投资集团';
  const retrievedAt = readString(sourceRecord?.retrievedAt);
  const throughGroups = normalizeTimetableThroughGroups(
    parseTimetableAssignment(source, 'DALIAN_TIMETABLE_THROUGH_GROUPS'),
  );
  const entriesByStationLine = new Map<string, MetroTimetableEntryRecord[]>();
  for (const [stationId, lineMapRaw] of Object.entries(data)) {
    const lineMap = asRecord(lineMapRaw);
    if (!lineMap) continue;
    for (const [lineId, infoRaw] of Object.entries(lineMap)) {
      const line = lineById.get(lineId);
      const info = asRecord(infoRaw);
      if (!line || !info) continue;
      const records = buildDalianLineStationRecords(info, line);
      if (records.length) {
        entriesByStationLine.set(`${stationId.trim()}|${lineId}`, records);
      }
    }
  }
  if (!entriesByStationLine.size) {
    return emptyTimetable('dalian', '大连首末班数据为空，暂不展示。');
  }
  // 官网站点查询入口：源文件里是 stationId → siteId 的纯字面量表。
  const detailBase = readString(parseTimetableAssignment(source, 'DALIAN_STATION_DETAIL_URL'));
  const siteIds = asRecord(parseTimetableAssignment(source, 'DALIAN_STATION_DETAIL_SITE_ID'));
  const officialQueryUrlByStationId = new Map<string, string>();
  if (detailBase && siteIds) {
    for (const [stationId, siteId] of Object.entries(siteIds)) {
      const value =
        typeof siteId === 'number' || typeof siteId === 'string' ? String(siteId).trim() : '';
      if (value) officialQueryUrlByStationId.set(stationId.trim(), `${detailBase}${value}`);
    }
  }
  return {
    available: true,
    format: 'dalian',
    source: `${provider}「站点查询」公开接口${retrievedAt ? `（采集 ${retrievedAt}）` : ''}`,
    ...(retrievedAt ? { retrievedAt } : {}),
    note: '大连地铁官网「站点查询」按工作日/休息日公布逐站首末班；13 号线与 3 号线支线在九里—开发区贯通运营，贯通区段车站同时展示两条线路的时刻（以车内报站为准）。',
    entriesByStationLine,
    officialQueryUrlByStationId,
    throughGroups,
    unavailableNote: 'OpenMap 未收录本站首末班数据。',
  };
}

/** 大连一个（车站 × 线路）的 schedules → 按方向+终点合并的工作日/休息日首末班。 */
function buildDalianLineStationRecords(
  info: Record<string, unknown>,
  line: { id: string; name: string },
): MetroTimetableEntryRecord[] {
  interface Accumulator {
    direction?: 'up' | 'down';
    destination: string;
    destinationStationId?: string;
    firstWorkday: string[];
    firstRestday: string[];
    lastWorkday: string[];
    lastRestday: string[];
    allFirst: string[];
    allLast: string[];
    trainTypes: Set<string>;
  }
  const accumulators = new Map<string, Accumulator>();
  const schedules = Array.isArray(info.schedules) ? info.schedules : [];
  for (const scheduleRaw of schedules) {
    const schedule = asRecord(scheduleRaw);
    if (!schedule) continue;
    const weekdays = Array.isArray(schedule.includeWeekdays)
      ? schedule.includeWeekdays.filter(
          (value): value is number => typeof value === 'number' && Number.isFinite(value),
        )
      : [];
    const isWorkday = weekdays.some((day) => DALIAN_WORKDAY_CODES.includes(day));
    const isRestday = weekdays.some((day) => DALIAN_RESTDAY_CODES.includes(day));
    const trainTypeName = readString(schedule.trainTypeName);
    const directions = Array.isArray(schedule.directions) ? schedule.directions : [];
    for (const directionRaw of directions) {
      const directionRecord = asRecord(directionRaw);
      if (!directionRecord) continue;
      const direction =
        directionRecord.direction === 'up' || directionRecord.direction === 'down'
          ? directionRecord.direction
          : undefined;
      const destination = readString(directionRecord.destinationName);
      if (!destination) continue;
      const key = `${direction ?? ''}|${destination}`;
      let accumulator = accumulators.get(key);
      if (!accumulator) {
        const destinationStationId = readString(directionRecord.destinationStationId);
        accumulator = {
          ...(direction ? { direction } : {}),
          destination,
          ...(destinationStationId ? { destinationStationId } : {}),
          firstWorkday: [],
          firstRestday: [],
          lastWorkday: [],
          lastRestday: [],
          allFirst: [],
          allLast: [],
          trainTypes: new Set<string>(),
        };
        accumulators.set(key, accumulator);
      }
      if (trainTypeName) accumulator.trainTypes.add(trainTypeName);
      const first = normalizeTimetableTime(directionRecord.first);
      const last = normalizeTimetableTime(directionRecord.last);
      if (first) {
        accumulator.allFirst.push(first);
        if (isWorkday) accumulator.firstWorkday.push(first);
        if (isRestday) accumulator.firstRestday.push(first);
      }
      if (last) {
        accumulator.allLast.push(last);
        if (isWorkday) accumulator.lastWorkday.push(last);
        if (isRestday) accumulator.lastRestday.push(last);
      }
    }
  }
  const records: MetroTimetableEntryRecord[] = [];
  for (const accumulator of accumulators.values()) {
    const firstWorkday = minTimetableTime(accumulator.firstWorkday);
    const firstRestday = minTimetableTime(accumulator.firstRestday);
    const lastWorkday = maxTimetableTime(accumulator.lastWorkday);
    const lastRestday = maxTimetableTime(accumulator.lastRestday);
    const first = firstWorkday ?? firstRestday ?? minTimetableTime(accumulator.allFirst) ?? '';
    const last = lastWorkday ?? lastRestday ?? maxTimetableTime(accumulator.allLast) ?? '';
    if (!first && !last) continue;
    const trainTypes = [...accumulator.trainTypes];
    const serviceLabel =
      trainTypes.length && !(trainTypes.length === 1 && trainTypes[0] === '全程车')
        ? trainTypes.join('、')
        : undefined;
    records.push({
      lineId: line.id,
      lineName: line.name,
      ...(accumulator.direction ? { direction: accumulator.direction } : {}),
      destination: accumulator.destination,
      ...(accumulator.destinationStationId
        ? { destinationStationId: accumulator.destinationStationId }
        : {}),
      first,
      last,
      ...(firstWorkday && firstRestday && firstWorkday !== firstRestday
        ? { firstWorkday, firstRestday }
        : {}),
      ...(lastWorkday && lastRestday && lastWorkday !== lastRestday
        ? { lastWorkday, lastRestday }
        : {}),
      ...(serviceLabel ? { serviceLabel } : {}),
    });
  }
  return records;
}

/** 长春 ccLine(...) 调用的提取结果（不执行代码）。 */
export interface ChangchunCcLineCall {
  lineId: string;
  /** 往 `firstDestination` 方向的行（按站序对齐）。 */
  firstDestination: string;
  firstRows: string[];
  lastDestination: string;
  lastRows: string[];
}

/**
 * 提取 `ccLine("CCM01", "line-last", ["5:50,22:35,22:05", ...], "line-first", [...])`。
 * 只做字符串/数组提取，不 eval；行里只有时间字面量，不嵌套数组。
 */
export function extractChangchunCcLineCalls(source: string): ChangchunCcLineCall[] {
  const calls: ChangchunCcLineCall[] = [];
  const pattern =
    /ccLine\(\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*\[([^\]]*)\]\s*,\s*"([^"]+)"\s*,\s*\[([^\]]*)\]\s*\)/gu;
  for (const match of source.matchAll(pattern)) {
    const lineId = match[1]?.trim();
    const firstDestination = match[2]?.trim();
    const lastDestination = match[4]?.trim();
    if (!lineId || !firstDestination || !lastDestination) continue;
    calls.push({
      lineId,
      firstDestination,
      firstRows: extractQuotedStrings(match[3] ?? ''),
      lastDestination,
      lastRows: extractQuotedStrings(match[5] ?? ''),
    });
  }
  return calls;
}

function extractQuotedStrings(block: string): string[] {
  return [...block.matchAll(/"([^"]*)"/gu)].map((match) => match[1] ?? '');
}

function parseChangchunTimetableRow(value: string):
  | {
      first: string;
      firstWorkday?: string;
      firstRestday?: string;
      last: string;
      lastSummer?: string;
      lastWinter?: string;
    }
  | undefined {
  const [firstRaw = '', summerRaw = '', winterRaw = ''] = value.split(',');
  const [workdayRaw = '', restdayRaw = ''] = firstRaw.split('/');
  const firstWorkday = normalizeTimetableTime(workdayRaw);
  const firstRestday = normalizeTimetableTime(restdayRaw);
  const lastSummer = normalizeTimetableTime(summerRaw);
  const lastWinter = normalizeTimetableTime(winterRaw);
  const first = firstWorkday ?? firstRestday;
  const last = lastSummer ?? lastWinter;
  if (!first && !last) return undefined;
  return {
    first: first ?? '',
    last: last ?? '',
    ...(firstWorkday && firstRestday && firstWorkday !== firstRestday
      ? { firstWorkday, firstRestday }
      : {}),
    ...(lastSummer && lastWinter && lastSummer !== lastWinter ? { lastSummer, lastWinter } : {}),
  };
}

function buildChangchunTimetable(
  source: string,
  input: TimetableBuildInput,
): MetroCityTimetableDataset {
  const lineById = new Map(input.lines.map((line) => [line.id, line] as const));
  const skippedStationIds = parseChangchunSkippedStationIds(source);
  const calls = extractChangchunCcLineCalls(source);
  if (!calls.length) {
    return emptyTimetable('changchun', '长春首末班数据解析失败，暂不展示。');
  }
  const entriesByStationLine = new Map<string, MetroTimetableEntryRecord[]>();
  const alignmentIssues: string[] = [];
  const resolveDestination = (code: string, stationIds: readonly string[]): string => {
    if (code === 'line-first') {
      const id = stationIds[0];
      return (id ? input.stationName(id) : undefined) ?? id ?? code;
    }
    if (code === 'line-last') {
      const id = stationIds[stationIds.length - 1];
      return (id ? input.stationName(id) : undefined) ?? id ?? code;
    }
    return code;
  };
  for (const call of calls) {
    const line = lineById.get(call.lineId);
    if (!line) continue;
    const allStationIds = line.stationIds.filter((id) => !skippedStationIds.has(id));
    // 未开通的末端延伸保留在线路图，但尚未占首末班行。仅在时刻行数恰好等于
    // 连续已开通区段长度时对齐；不截取任意前 N 站，以免中间缺行造成时刻错位。
    const operatingIds = allStationIds.filter((id) => input.stationOpened?.(id) !== false);
    const firstOperatingIndex = allStationIds.indexOf(operatingIds[0] ?? '');
    const contiguousOperating = operatingIds.every(
      (id, index) => allStationIds[firstOperatingIndex + index] === id,
    );
    const rowsMatchOperating =
      call.firstRows.length === operatingIds.length && call.lastRows.length === operatingIds.length;
    const stationIds = rowsMatchOperating && contiguousOperating ? operatingIds : allStationIds;
    if (!stationIds.length) continue;
    const firstDestination = resolveDestination(call.firstDestination, stationIds);
    const lastDestination = resolveDestination(call.lastDestination, stationIds);
    const directions: Array<{ rows: string[]; destination: string }> = [
      { rows: call.firstRows, destination: firstDestination },
      { rows: call.lastRows, destination: lastDestination },
    ];
    for (const direction of directions) {
      // 行数必须与站序一致（源文件按 data_lines 站序、剔除 skipped 后逐行录入）。
      // 不一致说明数据版本没对齐：宁可不展示，也不把时刻错位到别的站（避免编造）。
      if (direction.rows.length !== stationIds.length) {
        alignmentIssues.push(
          `${line.name} 往 ${direction.destination}：${direction.rows.length} 行 / ${stationIds.length} 站`,
        );
        continue;
      }
      for (let index = 0; index < direction.rows.length; index += 1) {
        const stationId = stationIds[index];
        const row = parseChangchunTimetableRow(direction.rows[index] ?? '');
        if (!stationId || !row) continue;
        const key = `${stationId}|${line.id}`;
        const records = entriesByStationLine.get(key) ?? [];
        records.push({
          lineId: line.id,
          lineName: line.name,
          destination: direction.destination,
          first: row.first,
          last: row.last,
          ...(row.firstWorkday ? { firstWorkday: row.firstWorkday } : {}),
          ...(row.firstRestday ? { firstRestday: row.firstRestday } : {}),
          ...(row.lastSummer ? { lastSummer: row.lastSummer } : {}),
          ...(row.lastWinter ? { lastWinter: row.lastWinter } : {}),
        });
        entriesByStationLine.set(key, records);
      }
    }
  }
  if (!entriesByStationLine.size) {
    return emptyTimetable('changchun', '长春首末班数据为空，暂不展示。');
  }
  const officialMapUrl = readString(parseTimetableAssignment(source, 'CHANGCHUN_OFFICIAL_MAP_URL'));
  const officialQueryUrlByStationId = new Map<string, string>();
  if (officialMapUrl) {
    for (const line of input.lines) {
      for (const stationId of line.stationIds) {
        if (!officialQueryUrlByStationId.has(stationId)) {
          officialQueryUrlByStationId.set(stationId, officialMapUrl);
        }
      }
    }
  }
  const noteParts = [
    '数据来自长春轨道交通集团发布的首末班车时间表；首班分工作日/休息日，末班分夏季/冬季；历史演示站（0323 辽宁路）不参与对齐。',
  ];
  if (alignmentIssues.length) {
    noteParts.push(
      `以下方向的首末班行数与 OpenMap 站序不一致（可能数据版本不同步），为避免时刻错位暂不展示：${alignmentIssues.join('；')}。`,
    );
  }
  return {
    available: true,
    format: 'changchun',
    source: '长春轨道交通集团首末班车时间表',
    note: noteParts.join(''),
    entriesByStationLine,
    officialQueryUrlByStationId,
    throughGroups: [],
    unavailableNote: 'OpenMap 未收录本站首末班数据。',
  };
}

function parseChangchunSkippedStationIds(source: string): Set<string> {
  const result = new Set<string>();
  const match = /CC_TIMETABLE_SKIPPED_STATIONS\s*=\s*new Set\(\[([^\]]*)\]\)/u.exec(source);
  if (!match) return result;
  for (const value of extractQuotedStrings(match[1] ?? '')) {
    const id = value.trim();
    if (id) result.add(id);
  }
  return result;
}

function buildHohhotTimetable(
  source: string,
  input: TimetableBuildInput,
): MetroCityTimetableDataset {
  const lineById = new Map(input.lines.map((line) => [line.id, line] as const));
  const data = asRecord(parseTimetableAssignment(source, 'GLOBAL_SCHEDULE_DATA'));
  if (!data) {
    return emptyTimetable('hohhot', '呼和浩特首末班数据解析失败，暂不展示。');
  }
  const entriesByStationLine = new Map<string, MetroTimetableEntryRecord[]>();
  const sources = new Set<string>();
  for (const [lineId, lineTableRaw] of Object.entries(data)) {
    const line = lineById.get(lineId);
    const lineTable = asRecord(lineTableRaw);
    if (!line || !lineTable) continue;
    for (const [stationId, entryRaw] of Object.entries(lineTable)) {
      const entry = asRecord(entryRaw);
      const directions = asRecord(entry?.directions);
      if (!entry || !directions) continue;
      const entrySource = readString(entry.source);
      if (entrySource) sources.add(entrySource);
      const records: MetroTimetableEntryRecord[] = [];
      for (const [destination, timesRaw] of Object.entries(directions)) {
        const times = asRecord(timesRaw);
        if (!times) continue;
        const destinationName = destination.trim();
        const first = normalizeTimetableTime(times.first);
        const last = normalizeTimetableTime(times.last);
        if (!destinationName || (!first && !last)) continue;
        records.push({
          lineId,
          lineName: line.name,
          destination: destinationName,
          first: first ?? '',
          last: last ?? '',
        });
      }
      if (records.length) entriesByStationLine.set(`${stationId.trim()}|${lineId}`, records);
    }
  }
  if (!entriesByStationLine.size) {
    return emptyTimetable('hohhot', '呼和浩特首末班数据为空，暂不展示。');
  }
  // 官网分站点查询入口：源文件末尾用 BASE + encodeURIComponent(cn) 现算，这里取 BASE 即可。
  const baseMatch = /"(https:\/\/hhhtmetro\.com\/site\/site_sel_index\?site_name=)"/u.exec(source);
  const officialQueryUrlByStationId = new Map<string, string>();
  if (baseMatch) {
    for (const lineTableRaw of Object.values(data)) {
      const lineTable = asRecord(lineTableRaw);
      if (!lineTable) continue;
      for (const [stationId, entryRaw] of Object.entries(lineTable)) {
        const entry = asRecord(entryRaw);
        const cn = readString(entry?.cn) ?? input.stationName(stationId.trim());
        if (cn && !officialQueryUrlByStationId.has(stationId.trim())) {
          officialQueryUrlByStationId.set(
            stationId.trim(),
            `${baseMatch[1]}${encodeURIComponent(cn)}`,
          );
        }
      }
    }
  }
  const sourceLabel = sources.size ? [...sources].join('；') : 'CGo OpenMap 首末班数据';
  return {
    available: true,
    format: 'hohhot',
    source: sourceLabel,
    note: `数据来自${sourceLabel}；源数据未提供服务的方向不写入（例如终点站“朝向本站”方向无班次）。`,
    entriesByStationLine,
    officialQueryUrlByStationId,
    throughGroups: [],
    unavailableNote: 'OpenMap 未收录本站首末班数据。',
  };
}

function buildShenyangTimetable(
  source: string,
  input: TimetableBuildInput,
): MetroCityTimetableDataset {
  const base = readString(parseTimetableAssignment(source, 'SYMTC_STATION_INFO_BASE'));
  const rules = asRecord(parseTimetableAssignment(source, 'SYMTC_OFFICIAL_STATION_ID_RULES'));
  const officialQueryUrlByStationId = new Map<string, string>();
  const lineById = new Map(input.lines.map((line) => [line.id, line] as const));
  if (base && rules) {
    for (const [lineId, rulesRaw] of Object.entries(rules)) {
      const line = lineById.get(lineId);
      if (!line || !Array.isArray(rulesRaw)) continue;
      for (const ruleRaw of rulesRaw) {
        const rule = asRecord(ruleRaw);
        if (!rule) continue;
        const fromIndex = readFiniteNumber(rule.fromIndex);
        const toIndex = readFiniteNumber(rule.toIndex);
        const officialStationId = readFiniteNumber(rule.officialStationId);
        const step = readFiniteNumber(rule.step);
        if (fromIndex === undefined || officialStationId === undefined || step === undefined) {
          continue;
        }
        line.stationIds.forEach((stationId, index) => {
          if (index < fromIndex) return;
          if (toIndex !== undefined && index > toIndex) return;
          if (officialQueryUrlByStationId.has(stationId)) return;
          const cn = input.stationName(stationId);
          if (!cn) return;
          const officialId = String(
            Math.round(officialStationId + (index - fromIndex) * step),
          ).padStart(4, '0');
          const params = new URLSearchParams({
            stationId: officialId,
            lineId: lineId.replace(/^SYM/u, ''),
            stationName: cn,
          });
          officialQueryUrlByStationId.set(stationId, `${base}?${params.toString()}`);
        });
      }
    }
  }
  return {
    ...emptyTimetable(
      'shenyang',
      '沈阳地铁暂未取到逐站首末班（车站卡片 stacard/data.js 缺失或读取失败），可打开车站的官网查询（officialQueryUrl）查看。',
      {
        ...(base ? { source: '沈阳地铁官网站点查询' } : {}),
        note: '沈阳地铁的逐站首末班来自车站卡片 stacard/data.js，本次未取到；OpenMap 只提供官网站点查询入口（有轨 HNT5 端点时刻暂未纳入首末班接口）。',
      },
    ),
    officialQueryUrlByStationId,
  };
}

// ---------------------------------------------------------------------------
// 沈阳车站卡片（city/shenyang/stacard/data.js）：逐站夏/冬季首末班
// ---------------------------------------------------------------------------

/** 与 CGo OpenMap 共享层一致：北京时间 4–10 月为夏季，其余月份为冬季。 */
export function resolveMetroTimetableSeason(now: Date = new Date()): 'summer' | 'winter' {
  // 中国无夏令时，直接用 UTC+8 换算月份即可（避免依赖运行环境的时区数据库）。
  const beijingMonth = new Date(now.getTime() + 8 * 60 * 60 * 1000).getUTCMonth() + 1;
  return beijingMonth >= 4 && beijingMonth <= 10 ? 'summer' : 'winter';
}

interface ShenyangStacardTimetable {
  entriesByStationLine: Map<string, MetroTimetableEntryRecord[]>;
  source: string;
  note: string;
  season: 'summer' | 'winter';
}

/**
 * 解析沈阳车站卡片数据（纯函数，不 eval）。
 *
 * 结构：`SHENYANG_STACARD_DATA[stationId][lineId] = { location, serviceHours: [
 *   { destination: 'line-first'|'line-last'|站点ID, summer: { first, last }, winter: { first, last } }
 * ] }`。
 * - destination 代号解析成线路首/末站名（显式站点 ID 解析成站名）；
 * - 夏/冬时刻不同时写 `firstSummer/firstWinter/lastSummer/lastWinter`，`first`/`last`
 *   按当前北京时间季节取值；夏季/冬季相同时只写 `first`/`last`。
 */
function buildShenyangStacardTimetable(
  source: string | undefined,
  input: TimetableBuildInput,
): ShenyangStacardTimetable | undefined {
  const text = source?.trim();
  if (!text) return undefined;
  const data = asRecord(parseTimetableAssignment(text, 'SHENYANG_STACARD_DATA'));
  if (!data) return undefined;
  const lineById = new Map(input.lines.map((line) => [line.id, line] as const));
  const season = resolveMetroTimetableSeason(input.now);
  const entriesByStationLine = new Map<string, MetroTimetableEntryRecord[]>();
  for (const [stationIdRaw, byLineRaw] of Object.entries(data)) {
    const stationId = stationIdRaw.trim();
    const byLine = asRecord(byLineRaw);
    if (!stationId || !byLine) continue;
    for (const [lineId, infoRaw] of Object.entries(byLine)) {
      const line = lineById.get(lineId);
      const info = asRecord(infoRaw);
      if (!line || !info) continue;
      const serviceHours = Array.isArray(info.serviceHours) ? info.serviceHours : [];
      const records: MetroTimetableEntryRecord[] = [];
      for (const entryRaw of serviceHours) {
        const entry = asRecord(entryRaw);
        const destinationCode = readString(entry?.destination);
        if (!entry || !destinationCode) continue;
        const destination = resolveShenyangStacardDestination(
          destinationCode,
          line,
          input.stationName,
        );
        const summer = normalizeStacardHours(entry.summer);
        const winter = normalizeStacardHours(entry.winter);
        if (!summer && !winter) continue;
        const firstSummer = summer?.first;
        const firstWinter = winter?.first;
        const lastSummer = summer?.last;
        const lastWinter = winter?.last;
        const splitFirst = Boolean(firstSummer && firstWinter && firstSummer !== firstWinter);
        const splitLast = Boolean(lastSummer && lastWinter && lastSummer !== lastWinter);
        const first =
          (season === 'summer' ? (firstSummer ?? firstWinter) : (firstWinter ?? firstSummer)) ?? '';
        const last =
          (season === 'summer' ? (lastSummer ?? lastWinter) : (lastWinter ?? lastSummer)) ?? '';
        records.push({
          lineId,
          lineName: line.name,
          destination,
          first,
          last,
          ...(splitFirst ? { firstSummer, firstWinter } : {}),
          ...(splitLast ? { lastSummer, lastWinter } : {}),
          ...(splitFirst || splitLast ? { serviceLabel: '夏季/冬季' } : {}),
        });
      }
      if (records.length) entriesByStationLine.set(`${stationId}|${lineId}`, records);
    }
  }
  if (!entriesByStationLine.size) return undefined;
  const seasonLabel = season === 'summer' ? '夏季' : '冬季';
  return {
    entriesByStationLine,
    season,
    source: '沈阳地铁官网车站卡片数据（CGo OpenMap Shenyang stacard，AGPL-3.0 / ODbL）',
    note: `沈阳车站卡片按夏季/冬季分别给出首末班；当前按北京时间季节口径（4–10 月夏季、其余月份冬季）展示${seasonLabel}时刻，响应同时保留 firstSummer/firstWinter/lastSummer/lastWinter 供切换查看；官网站点查询入口继续保留。`,
  };
}

function normalizeStacardHours(value: unknown): { first?: string; last?: string } | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const first = normalizeTimetableTime(record.first);
  const last = normalizeTimetableTime(record.last);
  if (!first && !last) return undefined;
  return { ...(first ? { first } : {}), ...(last ? { last } : {}) };
}

function resolveShenyangStacardDestination(
  code: string,
  line: { stationIds: readonly string[] },
  stationName: (stationId: string) => string | undefined,
): string {
  if (code === 'line-first') {
    const firstId = line.stationIds[0];
    return (firstId ? stationName(firstId) : undefined) ?? firstId ?? code;
  }
  if (code === 'line-last') {
    const lastId = line.stationIds[line.stationIds.length - 1];
    return (lastId ? stationName(lastId) : undefined) ?? lastId ?? code;
  }
  return stationName(code) ?? code;
}

function mergeShenyangStacardTimetable(
  base: MetroCityTimetableDataset,
  stacard: ShenyangStacardTimetable,
): MetroCityTimetableDataset {
  return {
    available: true,
    format: 'shenyang-stacard',
    source: stacard.source,
    note: stacard.note,
    entriesByStationLine: new Map([...base.entriesByStationLine, ...stacard.entriesByStationLine]),
    officialQueryUrlByStationId: base.officialQueryUrlByStationId,
    throughGroups: [],
    unavailableNote: 'OpenMap 未收录本站首末班数据。',
  };
}

function parseTimetableAssignment(source: string, variableName: string): unknown {
  try {
    return parseJsAssignmentLiteral(source, variableName);
  } catch {
    return undefined;
  }
}

function normalizeTimetableThroughGroups(
  value: unknown,
): Array<{ id: string; lineIds: string[]; stationIds: string[] }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const record = asRecord(item);
    const id = readString(record?.id);
    const lineIds = readStringArrayValue(record?.lineIds);
    const stationIds = readStringArrayValue(record?.stationIds);
    if (!id || !lineIds.length || !stationIds.length) return [];
    return [{ id, lineIds, stationIds }];
  });
}

function readStringArrayValue(value: unknown): string[] {
  return Array.isArray(value) ? readStringList(value) : [];
}

function readFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

const TIMETABLE_TIME_PATTERN = /^(\d{1,2}):(\d{2})$/u;

/** 首末班时间归一化为 `HH:MM`（源数据有 `5:50`、`06:51` 两种写法）。 */
export function normalizeTimetableTime(value: unknown): string | undefined {
  const text = readString(value);
  if (!text) return undefined;
  const match = TIMETABLE_TIME_PATTERN.exec(text.normalize('NFKC'));
  if (!match) return undefined;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return undefined;
  return `${String(hours).padStart(2, '0')}:${match[2]}`;
}

function minTimetableTime(values: readonly string[]): string | undefined {
  if (!values.length) return undefined;
  return [...values].sort()[0];
}

function maxTimetableTime(values: readonly string[]): string | undefined {
  if (!values.length) return undefined;
  return [...values].sort()[values.length - 1];
}

/** 找某站某线应展示的首末班记录（含大连 13↔3 支线贯通区段合并）。 */
function collectStationTimetableRecords(
  dataset: MetroCityDataset,
  station: MetroStationEntry,
): { entries: MetroTimetableEntryRecord[]; throughLineNames: string[] } {
  const entries: MetroTimetableEntryRecord[] = [];
  const seenLineIds = new Set<string>();
  const throughLineNames = new Set<string>();
  const selfName = primaryStationName(station);
  for (const line of stationLines(dataset, station)) {
    if (line.isForeign) continue;
    for (const lineId of expandTimetableThroughLineIds(
      dataset.timetable.throughGroups,
      station.id,
      line.id,
    )) {
      if (seenLineIds.has(lineId)) continue;
      const targetLine = dataset.lineById.get(lineId);
      const records = dataset.timetable.entriesByStationLine.get(`${station.id}|${lineId}`);
      if (!targetLine || !records?.length) continue;
      seenLineIds.add(lineId);
      if (lineId !== line.id) throughLineNames.add(targetLine.name);
      for (const record of records) {
        // 「往本站」不是可乘坐方向（终点站/行序对齐产物），不展示。
        if (record.destination === selfName) continue;
        entries.push({ ...record, lineId, lineName: targetLine.name });
      }
    }
  }
  return { entries, throughLineNames: [...throughLineNames] };
}

function expandTimetableThroughLineIds(
  groups: MetroCityTimetableDataset['throughGroups'],
  stationId: string,
  requestedLineId: string,
): string[] {
  const result = [requestedLineId];
  for (const group of groups) {
    if (!group.lineIds.includes(requestedLineId) || !group.stationIds.includes(stationId)) {
      continue;
    }
    for (const lineId of group.lineIds) {
      if (!result.includes(lineId)) result.push(lineId);
    }
  }
  return result;
}

function buildStationTimetableInfo(
  dataset: MetroCityDataset,
  station: MetroStationEntry,
): {
  available: boolean;
  note?: string;
  timetable?: MetroTimetableInfo;
  officialQueryUrl?: string;
} {
  if (station.members?.length) {
    const parts = station.members.map((member) => ({
      member,
      result: buildStationTimetableInfo(dataset, member),
    }));
    const timetables = parts.flatMap(({ result }) => (result.timetable ? [result.timetable] : []));
    const notes = uniqueStrings(
      parts.flatMap(({ member, result }) => {
        if (result.timetable?.note) return [result.timetable.note];
        if (!result.note) return [];
        const label = stationLines(dataset, member)
          .map((line) => line.name)
          .join('、');
        return [`${label || primaryStationName(member)}：${result.note}`];
      }),
    );
    const urls = uniqueStrings(parts.map(({ result }) => result.officialQueryUrl ?? ''));
    const directions = new Map(
      timetables.flatMap((timetable) =>
        timetable.directions.map((entry) => [JSON.stringify(entry), entry] as const),
      ),
    );
    return {
      available: timetables.length > 0,
      ...(urls.length === 1 ? { officialQueryUrl: urls[0] } : {}),
      ...(timetables.length
        ? {
            timetable: {
              ...timetables[0]!,
              source: uniqueStrings(timetables.map((timetable) => timetable.source)).join('；'),
              ...(notes.length ? { note: notes.join(' ') } : {}),
              directions: [...directions.values()],
            },
          }
        : { note: notes.join(' ') || dataset.timetable.unavailableNote }),
    };
  }
  const officialQueryUrl = dataset.timetable.officialQueryUrlByStationId.get(station.id);
  const { entries, throughLineNames } = collectStationTimetableRecords(dataset, station);
  if (!entries.length) {
    const note = !station.opened
      ? '该站在 OpenMap 中标记为未开通，暂无首末班数据。'
      : dataset.timetable.available
        ? 'OpenMap 未收录本站首末班数据。'
        : dataset.timetable.unavailableNote;
    return {
      available: false,
      note,
      ...(officialQueryUrl ? { officialQueryUrl } : {}),
    };
  }
  const noteParts: string[] = [];
  if (dataset.timetable.note) noteParts.push(dataset.timetable.note);
  if (throughLineNames.length) {
    noteParts.push(
      `本站位于贯通运营区段，同时展示${throughLineNames.join('、')}的时刻（贯通列车按实际报站为准）。`,
    );
  }
  if (!station.opened) noteParts.push('该站在 OpenMap 中标记为未开通，首末班仅供参考。');
  return {
    available: true,
    ...(officialQueryUrl ? { officialQueryUrl } : {}),
    timetable: {
      available: true,
      source: dataset.timetable.source ?? 'CGo OpenMap',
      ...(dataset.timetable.retrievedAt ? { retrievedAt: dataset.timetable.retrievedAt } : {}),
      ...(noteParts.length ? { note: noteParts.join(' ') } : {}),
      context: dataset.timetableContext,
      directions: entries.map((entry) =>
        selectOpenMapTimetableTimes(entry, dataset.timetableContext),
      ),
    },
  };
}

/** 一条线路的「端点站首末班」候选记录：优先终点站名匹配，其次方向/终点代号。 */
function pickLineEndpointTimetableRecord(
  records: readonly MetroTimetableEntryRecord[],
  input: { selfName: string; otherName: string; preferDirection: 'up' | 'down' },
): MetroTimetableEntryRecord | undefined {
  const candidates = records.filter((record) => record.destination !== input.selfName);
  if (!candidates.length) return undefined;
  const priority = (record: MetroTimetableEntryRecord): number => {
    if (record.destination === input.otherName) return 0;
    if (
      (input.preferDirection === 'up' && record.destinationStationId === 'line-last') ||
      (input.preferDirection === 'down' && record.destinationStationId === 'line-first')
    ) {
      return 1;
    }
    if (record.direction === input.preferDirection) return 2;
    if (!record.direction) return 3;
    return 4;
  };
  return [...candidates].sort((left, right) => priority(left) - priority(right))[0];
}

function buildLineTimetableInfo(
  dataset: MetroCityDataset,
  line: MetroLineIndex,
  stationIds: readonly string[],
  stationName: (stationId: string) => string,
): { available: boolean; note?: string; timetable?: MetroTimetableInfo } {
  const unavailable = (note: string) => ({ available: false as const, note });
  if (line.status === 'unopened') return unavailable('该线路尚未开通，暂无首末班数据。');
  if (line.isLoop) return unavailable('环线暂不生成线路首末班数据，请查车站首末班。');
  const firstId = stationIds[0];
  const lastId = stationIds[stationIds.length - 1];
  if (!firstId || !lastId || firstId === lastId) {
    return unavailable('线路站序不足，暂不生成首末班数据。');
  }
  const firstName = stationName(firstId);
  const lastName = stationName(lastId);
  const firstRecords = dataset.timetable.entriesByStationLine.get(`${firstId}|${line.id}`) ?? [];
  const lastRecords = dataset.timetable.entriesByStationLine.get(`${lastId}|${line.id}`) ?? [];
  const upRecord = pickLineEndpointTimetableRecord(firstRecords, {
    selfName: firstName,
    otherName: lastName,
    preferDirection: 'up',
  });
  const downRecord = pickLineEndpointTimetableRecord(lastRecords, {
    selfName: lastName,
    otherName: firstName,
    preferDirection: 'down',
  });
  if (!upRecord && !downRecord) {
    return unavailable(
      dataset.timetable.available
        ? 'OpenMap 未收录本线首末班数据。'
        : dataset.timetable.unavailableNote,
    );
  }
  const directions: MetroTimetableEntryRecord[] = [];
  const noteParts: string[] = [];
  if (upRecord) {
    directions.push({
      ...upRecord,
      direction: 'up',
      originStationId: firstId,
      originStation: firstName,
    });
    if (upRecord.destination !== lastName) {
      noteParts.push(
        `上行终点为「${upRecord.destination}」（非本线站序终点，具体运营交路以官方信息为准）。`,
      );
    }
  } else {
    noteParts.push(`未收录首站「${firstName}」发车的首末班。`);
  }
  if (downRecord) {
    directions.push({
      ...downRecord,
      direction: 'down',
      originStationId: lastId,
      originStation: lastName,
    });
    if (downRecord.destination !== firstName) {
      noteParts.push(
        `下行终点为「${downRecord.destination}」（非本线站序终点，具体运营交路以官方信息为准）。`,
      );
    }
  } else {
    noteParts.push(`未收录末站「${lastName}」发车的首末班。`);
  }
  noteParts.push('由线路两端站（首站/末站）的首末班生成；区间车、小交路未列入。');
  if (dataset.timetable.note) noteParts.push(dataset.timetable.note);
  return {
    available: true,
    timetable: {
      available: true,
      source: dataset.timetable.source ?? 'CGo OpenMap',
      ...(dataset.timetable.retrievedAt ? { retrievedAt: dataset.timetable.retrievedAt } : {}),
      note: noteParts.join(' '),
      context: dataset.timetableContext,
      directions: directions.map((entry) =>
        selectOpenMapTimetableTimes(entry, dataset.timetableContext),
      ),
    },
  };
}

// ---------------------------------------------------------------------------
// 数据集加载（服务端拉取 + 1 小时进程内缓存，与 bundle 缓存同口径）
// ---------------------------------------------------------------------------

interface MetroDatasetCacheEntry {
  expiresAt: number;
  value: MetroCityDataset;
}

const metroDatasetCache = new Map<string, MetroDatasetCacheEntry>();

/** 清空地铁查询数据集缓存（校验脚本 / 运维排查用）。 */
export function clearMetroQueryDatasetCache(): void {
  metroDatasetCache.clear();
}

export interface LoadMetroCityDatasetOptions {
  /** 覆盖数据源根地址（管理员本地联调）；不传走官方源/镜像。 */
  baseUrl?: string;
  /** 注入「当前时刻」以便离线核对开通口径；提供时跳过缓存。 */
  now?: Date;
}

/**
 * 加载一个城市的查询数据集。
 *
 * 复用 `loadOpenMapCityBundle`（1 小时缓存、可选文件降级、当前状态口径），另外用
 * `fetchOpenMapFile` 拉原始 `data_stations.js` / `data_lines.js`、可选首末班文件
 * `data_timetable.js` 与沈阳车站卡片 `stacard/data.js`（同样带 1 小时 Next data cache）；
 * 结果按「数据源根 + 城市 + 北京日期」缓存至多 1 小时并在午夜过期。
 * `options.now` 同时用于开通口径与首末班日期/季节判定。
 */
export async function loadMetroCityDataset(
  cityIdInput: string,
  options: LoadMetroCityDatasetOptions = {},
): Promise<MetroCityDataset> {
  const cityId = cityIdInput.trim().toLowerCase();
  if (!cityId) throw new Error('城市标识不能为空。');
  const queryNow = options.now ?? new Date();
  const dateKey = new Date(queryNow.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const cacheKey = `${options.baseUrl ?? 'official'}::${cityId}::${dateKey}`;
  if (!options.now) {
    const cached = metroDatasetCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    if (cached) metroDatasetCache.delete(cacheKey);
  }
  const sourceOptions = {
    ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    ...(options.now ? { now: options.now } : {}),
  };
  const fetchOptions = options.baseUrl ? { baseUrl: options.baseUrl } : {};
  const [
    bundle,
    stationsFile,
    linesFile,
    timetableFile,
    stacardFile,
    rendererFile,
    serviceFile,
    virtualTransfersFile,
  ] = await Promise.all([
    loadOpenMapCityBundle(cityId, sourceOptions),
    fetchOpenMapFile(`city/${cityId}/data_stations.js`, fetchOptions),
    fetchOpenMapFile(`city/${cityId}/data_lines.js`, fetchOptions),
    // 可选文件：城市没有首末班数据时 404 属正常（按「该城市未收录」处理），不报错。
    fetchOpenMapFile(`city/${cityId}/data_timetable.js`, fetchOptions),
    // 可选文件：沈阳等城市的车站卡片（逐站夏/冬季首末班）；其他城市 404 属正常。
    fetchOpenMapFile(`city/${cityId}/stacard/data.js`, fetchOptions),
    // 安全解析共享日历和城市季节阈值；网络缺失时使用已审阅的上游快照并标注来源。
    fetchOpenMapFile('core/shared/station/timetable-renderer.js', fetchOptions),
    ['shenyang', 'changchun'].includes(cityId)
      ? fetchOpenMapFile(`city/${cityId}/modules/${cityId}_service_info.js`, fetchOptions)
      : Promise.resolve({ file: null }),
    // 可选文件：免费/付费站外换乘分类；城市未收录时 404 属正常。
    fetchOpenMapFile(`city/${cityId}/data_virtual_transfers.js`, fetchOptions),
  ]);
  if (!stationsFile.file || !linesFile.file) {
    throw new Error(
      `无法读取 CGo OpenMap 城市「${cityId}」的原始站点/线路数据文件：${[
        ...stationsFile.errors,
        ...linesFile.errors,
      ].join('；')}`,
    );
  }
  const dataset = buildMetroCityDataset({
    city: {
      id: bundle.city.id,
      name: bundle.city.name,
      ...(bundle.city.status ? { status: bundle.city.status } : {}),
      ...(bundle.city.themeColor ? { themeColor: bundle.city.themeColor } : {}),
    },
    stationsSource: stationsFile.file.text,
    linesSource: linesFile.file.text,
    ...(timetableFile.file ? { timetableSource: timetableFile.file.text } : {}),
    ...(stacardFile.file ? { stacardSource: stacardFile.file.text } : {}),
    ...(rendererFile.file ? { timetableRendererSource: rendererFile.file.text } : {}),
    ...(serviceFile.file ? { timetableServiceSource: serviceFile.file.text } : {}),
    ...(virtualTransfersFile.file
      ? { virtualTransfersSource: virtualTransfersFile.file.text }
      : {}),
    // 上游规则对同一查询时刻进行日期/季节判定。
    now: queryNow,
    bundle,
  });
  if (!options.now) {
    metroDatasetCache.set(cacheKey, {
      expiresAt: Math.min(
        Date.now() + METRO_DATASET_CACHE_TTL_MS,
        Date.parse(`${dateKey}T00:00:00+08:00`) + 24 * 60 * 60 * 1000,
      ),
      value: dataset,
    });
  }
  return dataset;
}

// ---------------------------------------------------------------------------
// 直通运行 / 共线运行人工白名单
// ---------------------------------------------------------------------------

export type MetroThroughServiceKind = 'through-running' | 'shared-track' | 'cross-city-transfer';

/**
 * 一条人工维护的「OpenMap 没有标注的直通/共线/跨城对接」关系。
 *
 * 只作为**降级提示**附加在查询结果里，绝不改写线路/站序数据。来源为 2026-12 人工核对
 * 的公开运营信息（官方公告/运营方线网图，来源 URL 见 `sourceUrl`），如有变动以官方为准。
 */
export interface MetroThroughServiceNote {
  id: string;
  cityId: string;
  kind: MetroThroughServiceKind;
  /** 触发本提示的线路 id（本城数据里的 id，含跨城示意线路）。 */
  lineIds: readonly string[];
  /** 触发本提示的线路展示名（与 id 二选一匹配）。 */
  lineNames: readonly string[];
  /** 相关线路的展示名（写进提示文案）。 */
  relatedLines: readonly string[];
  /** 触发本提示的车站名（跨城换乘这类按车站提示）。 */
  stationNames?: readonly string[];
  /** 给用户看的提示正文（含日期事实与「以官方为准」）。 */
  note: string;
  /** 可读来源说明（写进响应，便于追溯）。 */
  source: string;
  sourceUrl: string;
  effectiveFrom?: string;
}

export const OPENMAP_METRO_THROUGH_SERVICE_NOTES: readonly MetroThroughServiceNote[] = [
  {
    id: 'beijing-m1-batong',
    cityId: 'beijing',
    kind: 'through-running',
    lineIds: ['M1', 'M1E'],
    lineNames: ['1号线', '八通线'],
    relatedLines: ['1号线', '八通线'],
    note: '北京地铁 1 号线与八通线自 2021-08-29 起贯通运营（部分列车直通，OpenMap 仍按两条线路分别建模）；若列车为直通运行，线路归属以车内报站和北京地铁官方信息为准。',
    source: '北京地铁 1 号线与八通线贯通运营（2021-08-29 起）',
    sourceUrl: 'https://zh.wikipedia.org/wiki/北京地铁1号线',
    effectiveFrom: '2021-08-29',
  },
  {
    id: 'beijing-m4-daxing',
    cityId: 'beijing',
    kind: 'through-running',
    lineIds: ['M4', 'M4S'],
    lineNames: ['4号线', '大兴线'],
    relatedLines: ['4号线', '大兴线'],
    note: '北京地铁 4 号线与大兴线自 2010-12-30 起贯通运营（部分列车直通，OpenMap 仍按两条线路分别建模）；若列车为直通运行，线路归属以车内报站和京港地铁官方信息为准。',
    source: '北京地铁 4 号线与大兴线贯通运营（2010-12-30 起）',
    sourceUrl: 'https://zh.wikipedia.org/wiki/北京地铁4号线',
    effectiveFrom: '2010-12-30',
  },
  {
    id: 'shanghai-line3-line4-shared-track',
    cityId: 'shanghai',
    kind: 'shared-track',
    lineIds: ['SH3', 'SH4'],
    lineNames: ['3号线', '4号线'],
    relatedLines: ['3号线', '4号线'],
    note: '上海地铁 3 号线与 4 号线在宝山路—宜山路区段共线运行（4 号线为环线，部分区段与 3 号线共用轨道，OpenMap 按两条线路分别建模）；乘坐时以站台导向、车内报站和上海地铁官方信息为准。',
    source: '上海地铁 3/4 号线共线运行区段（宝山路—宜山路）',
    sourceUrl: 'https://zh.wikipedia.org/wiki/上海地铁4号线',
  },
  {
    id: 'shanghai-suzhou-line11-transfer',
    cityId: 'shanghai',
    kind: 'cross-city-transfer',
    lineIds: ['SH11', 'SZ11'],
    lineNames: ['11号线', '苏州轨道交通11号线'],
    relatedLines: ['上海地铁11号线', '苏州轨道交通11号线'],
    stationNames: ['花桥'],
    note: '上海地铁 11 号线与苏州轨道交通 11 号线在花桥站经 3 条空中连廊换乘对接（换乘通道 2023-06-24 开通），不能在不下车的情况下直通运行；OpenMap 中的跨城线路（foreign）只作示意，不计入本城线路统计，实际换乘以两地运营方官方指引为准。',
    source:
      '上海地铁 11 号线与苏州轨道交通 11 号线花桥站换乘通道开通（2023-06-24，解放日报·上观新闻）',
    sourceUrl: 'https://www.jfdaily.com/sgh/detail?id=4020266',
    effectiveFrom: '2023-06-24',
  },
  {
    id: 'suzhou-shanghai-line11-transfer',
    cityId: 'suzhou',
    kind: 'cross-city-transfer',
    lineIds: ['L11', 'SH11'],
    lineNames: ['11号线', '上海地铁11号线'],
    relatedLines: ['苏州轨道交通11号线', '上海地铁11号线'],
    stationNames: ['花桥'],
    note: '苏州轨道交通 11 号线与上海地铁 11 号线在花桥站经 3 条空中连廊换乘对接（换乘通道 2023-06-24 开通），不能在不下车的情况下直通运行；OpenMap 中的跨城线路（foreign）只作示意，不计入本城线路统计，实际换乘以两地运营方官方指引为准。',
    source:
      '上海地铁 11 号线与苏州轨道交通 11 号线花桥站换乘通道开通（2023-06-24，解放日报·上观新闻）',
    sourceUrl: 'https://www.jfdaily.com/sgh/detail?id=4020266',
    effectiveFrom: '2023-06-24',
  },
  {
    id: 'dalian-line13-branch3-through-running',
    cityId: 'dalian',
    kind: 'through-running',
    lineIds: ['DLM13', 'DLM99'],
    lineNames: ['13号线', '3号线支线', '大连地铁13号线', '大连地铁3号线支线'],
    relatedLines: ['大连地铁13号线', '大连地铁3号线支线'],
    stationNames: ['九里', '开发区'],
    note: '大连地铁 13 号线一期开通后与地铁 3 号线支线贯通运营：运营交路为普兰店振兴街站—开发区站，接缝/贯通区段在九里—开发区；OpenMap 把 13 号线与 3 号线支线分别建模，贯通区段车站的首末班已合并展示，列车线路归属以车内报站和大连交通集团公告为准。',
    source:
      '大连交通集团：13 号线一期开通后与地铁 3 号线支线贯通运营（运营交路普兰店振兴街站—开发区站）',
    sourceUrl:
      'https://www.dltransgrp.com/subway/subwayShow.do?newsId=b23f128b60204e4f922094da1a3aad63',
  },
  {
    id: 'nanjing-s2-ningma-through-running',
    cityId: 'nanjing',
    kind: 'through-running',
    lineIds: ['line-14', 'line-15'],
    lineNames: ['S2线', '宁马线', '南京地铁S2线', '宁马城际'],
    relatedLines: ['南京地铁S2线', '宁马线'],
    stationNames: ['铜井', '慈湖高新区'],
    note: '南京地铁 S2 线与宁马线实为同一条宁马市域（郊）铁路的南京段与马鞍山段，接缝在铜井—慈湖高新区之间，列车跨省贯通运行；南京市政府 2026-06-08 官方口径为「同一条线路的跨省分段」，不是两条不同线路的直通，OpenMap 按两条线建模，列车归属以官方口径和车内报站为准。',
    source: '南京市政府市长信箱答问：S2 号线与宁马线马鞍山段是同一条线路的跨省分段（2026-06-08）',
    sourceUrl: 'http://www.nanjing.gov.cn/zzb/hdhy/hygq_72666/202606/t20260608_5853437.html',
  },
] as const;

/** 按城市/线路/车站查找直通/共线白名单提示（纯函数）。 */
export function findMetroThroughServiceNotes(input: {
  cityId: string;
  lineId?: string;
  lineName?: string;
  stationName?: string;
}): MetroThroughServiceNote[] {
  return OPENMAP_METRO_THROUGH_SERVICE_NOTES.filter((rule) => {
    if (rule.cityId !== input.cityId) return false;
    if (input.lineId && rule.lineIds.includes(input.lineId)) return true;
    if (input.lineName && rule.lineNames.includes(input.lineName)) return true;
    if (input.stationName && rule.stationNames?.includes(input.stationName)) return true;
    return false;
  });
}

/** 白名单提示 → 线路结果里的 `notes` 文案（带来源，便于追溯）。 */
function buildThroughServiceNoteText(rule: MetroThroughServiceNote): string {
  return `${rule.note}（来源：${rule.source}）`;
}

// ---------------------------------------------------------------------------
// 名称归一化与模糊匹配
// ---------------------------------------------------------------------------

/** 车站名归一化：NFKC、去空白、小写（英文名大小写/空格不敏感）。 */
export function normalizeMetroStationName(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, '').toLowerCase();
}

/**
 * 线路名归一化：
 * - `1号线` / `一号线` / `地铁1号线` / `1` → `#1`；
 * - `有轨5号线` → `有轨5`（命名线路去尾「线」，不冒充`5号线`）；
 * - `八通线` → `八通`；
 * - id（如 `M1`/`SH5`）由调用方另行做精确 id 匹配。
 */
export function normalizeMetroLineName(value: string): string {
  let text = value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, '');
  text = text.replace(/^(?:城市轨道交通|轨道交通|地铁|轻轨|轨道|metro|subway)/u, '');
  text = text.replace(/[（(][^）)]*[）)]/gu, '');
  const numeric = /^(\d+)号?线?$/u.exec(text);
  if (numeric) return `#${Number(numeric[1])}`;
  const chinese = /^([一二三四五六七八九十]+)号?线?$/u.exec(text);
  if (chinese) {
    const number = chineseNumberToArabic(chinese[1]!);
    if (number !== undefined) return `#${number}`;
  }
  return text.replace(/(?:号)?线$/u, '');
}

const CHINESE_DIGITS: Readonly<Record<string, number>> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** 中文数字 1–99 → 阿拉伯数字（线路名归一化用；超出范围返回 undefined）。 */
function chineseNumberToArabic(value: string): number | undefined {
  if (!/^[一二三四五六七八九十]+$/u.test(value)) return undefined;
  const tenIndex = value.indexOf('十');
  if (tenIndex === -1) {
    return value.length === 1 ? CHINESE_DIGITS[value] : undefined;
  }
  const tensPart = value.slice(0, tenIndex);
  const onesPart = value.slice(tenIndex + 1);
  const tens = tensPart ? CHINESE_DIGITS[tensPart] : 1;
  const ones = onesPart ? CHINESE_DIGITS[onesPart] : 0;
  if (tens === undefined || ones === undefined) return undefined;
  return tens * 10 + ones;
}

interface StationMatchResult {
  stage: 'exact' | 'prefix' | 'contains';
  entries: MetroStationEntry[];
}

/** 车站匹配：精确（含「XX站」去尾）→ 前缀 → 包含；每一级内部按名字长度排序。 */
function matchMetroStations(dataset: MetroCityDataset, query: string): StationMatchResult {
  // 候选续选使用实体 ID，避免同城同名站再次按名称查询仍然歧义。
  const byId = dataset.stationById.get(query.normalize('NFKC').trim());
  if (byId) return { stage: 'exact', entries: [byId] };
  const normalized = normalizeMetroStationName(query);
  const withoutSuffix = normalized.replace(/站$/u, '');
  const compare = (left: MetroStationEntry, right: MetroStationEntry): number =>
    primaryStationName(left).localeCompare(primaryStationName(right), 'zh-CN');
  const exact = dataset.stations.filter(
    (station) =>
      station.normalizedNames.includes(normalized) ||
      (withoutSuffix.length > 0 && station.normalizedNames.includes(withoutSuffix)),
  );
  if (exact.length) return { stage: 'exact', entries: exact.sort(compare) };
  const prefix = dataset.stations.filter((station) =>
    station.normalizedNames.some((name) => name.startsWith(normalized)),
  );
  if (prefix.length) return { stage: 'prefix', entries: prefix.sort(compare) };
  const contains = dataset.stations.filter((station) =>
    station.normalizedNames.some((name) => name.includes(normalized)),
  );
  return { stage: 'contains', entries: contains.sort(compare) };
}

interface LineMatchResult {
  stage: 'exact' | 'contains';
  lines: MetroLineIndex[];
}

/** 线路匹配：id 精确 → 归一化名精确 → 名称包含；foreign 线路不参与搜索。 */
function matchMetroLines(dataset: MetroCityDataset, query: string): LineMatchResult {
  const lowered = query.normalize('NFKC').trim().toLowerCase();
  const keys = uniqueStrings([
    normalizeMetroLineName(query),
    normalizeMetroLineName(stripCityNamePrefix(query, dataset.city.name)),
  ]);
  const byId = dataset.lines.filter((line) => line.id.toLowerCase() === lowered);
  if (byId.length) return { stage: 'exact', lines: byId };
  const byName = dataset.lines.filter((line) => keys.includes(line.nameKey));
  if (byName.length) return { stage: 'exact', lines: byName };
  const candidates = dataset.lines.filter((line) => {
    if (line.nameKey.startsWith('#')) return false;
    return keys.some(
      (key) => key.length >= 2 && !key.startsWith('#') && line.nameKey.includes(key),
    );
  });
  return { stage: 'contains', lines: candidates };
}

/** 去掉站名前缀的城市名（“上海地铁11号线” → “11号线”），用于线路名兜底归一化。 */
function stripCityNamePrefix(value: string, cityName: string): string {
  const trimmed = value.normalize('NFKC').trim();
  if (!cityName) return trimmed;
  const pattern = new RegExp(
    `^${escapeRegExp(cityName)}(?:市)?(?:城市轨道交通|轨道交通|地铁|轨道)?`,
    'u',
  );
  return trimmed.replace(pattern, '');
}

// ---------------------------------------------------------------------------
// 查询结果形状（/api/metro/query 的最终契约）
// ---------------------------------------------------------------------------

export interface MetroCitySummary {
  id: string;
  name: string;
  status?: string;
  stationCount?: number;
  themeColor?: string;
  available: boolean;
}

export interface MetroQueryRequest {
  city?: string;
  station?: string;
  line?: string;
  q?: string;
}

export type MetroQueryErrorCode =
  'invalid_request' | 'city_not_found' | 'city_unavailable' | 'not_found' | 'ambiguous';

export interface MetroCandidate {
  type: 'station' | 'line';
  id: string;
  name: string;
  /** 车站候选取所属线路名；线路候选为空。 */
  lines?: string[];
  color?: string;
  opened?: boolean;
}

/** 跨城搜索候选项里的线路（带颜色，便于机器人/前端直接展示）。 */
export interface MetroCrossCityCandidateLine {
  name: string;
  color?: string;
}

/**
 * 跨城搜索候选（`kind:'cross-city'`）：不带 city 时返回，同一名称在多个城市会出现多条。
 * 同一城市的同名车站合并为一条 candidate，`lines` 列出经过该站的全部线路。
 */
export interface MetroCrossCityCandidate {
  city: { id: string; name: string; status?: string };
  type: 'station' | 'line';
  id: string;
  name: string;
  /** 车站英文名（源数据有英文名时）。 */
  enName?: string;
  /** 车站所属线路（名称 + 颜色）；线路候选不返回本字段。 */
  lines?: MetroCrossCityCandidateLine[];
  /** 线路颜色（type=line 时）。 */
  color?: string;
  /** 是否已开通（车站/线路）。 */
  opened?: boolean;
  /** 匹配级别：完全匹配 > 前缀 > 包含。 */
  match: 'exact' | 'prefix' | 'contains';
}

export interface MetroCrossCityResponse {
  ok: true;
  kind: 'cross-city';
  query: string;
  candidates: MetroCrossCityCandidate[];
  /** 合并后的候选总数；显式指定 limit 时可能大于 candidates.length。 */
  total: number;
  /** 本次搜索实际扫描（已建索引）的城市数。 */
  scannedCityCount: number;
  /** 是否有城市因 8 秒 deadline 尚未加载完成（此时结果只是部分城市）。 */
  partial: boolean;
  /** partial 时未完成加载的城市数（含失败后负缓存的城市）。 */
  pendingCityCount?: number;
  source: MetroSourceInfo;
  disclaimer: string;
}

export interface MetroQueryErrorResponse {
  ok: false;
  error: MetroQueryErrorCode;
  message: string;
  /** 歧义/找不到时的候选（改名线路等场景）。 */
  candidates?: MetroCandidate[];
  /** 城市解析失败时给出可用城市，便于机器人提示用户补城市。 */
  cities?: MetroCitySummary[];
  source?: MetroSourceInfo;
}

export interface MetroStationLineInfo {
  id: string;
  name: string;
  color?: string;
  operator?: string;
  status: MetroLineStatus;
  opened: boolean;
  foreign?: boolean;
  foreignFrom?: string;
}

export interface MetroStationExitInfo {
  code: string;
  description?: string;
  landmarks?: string[];
  orientation?: string;
  status?: 'open' | 'closed' | 'reserved';
  accessible: boolean;
  facilities?: MaterialTransitStationExit['facilities'];
  /** 合并站区保留原出口资料；相同出口编号不能覆盖另一站区。 */
  areas?: Array<{
    stationId: string;
    stationName: string;
    lines: string[];
    exit: Omit<MetroStationExitInfo, 'areas'>;
  }>;
}

/** 首末班方向（车站与线路响应共用同一形状）。 */
export type MetroTimetableDirectionInfo = MetroTimetableEntryRecord;

/** 车站/线路响应里的首末班数据块；没有数据时不返回本对象，只给 `timetableNote`。 */
export interface MetroTimetableInfo {
  available: true;
  /** 数据来源（如「大连公共交通建设投资集团「站点查询」公开接口（采集 2026-09-28）」）。 */
  source: string;
  /** 数据说明（贯通区段合并、工作日/休息日、夏/冬季等）。 */
  note?: string;
  /** 数据采集时间（源文件提供时）。 */
  retrievedAt?: string;
  /** 已由上游规则选定 first/last；变体字段只供审计，不由调用方重新判定。 */
  context: OpenMapTimetableContext;
  directions: MetroTimetableDirectionInfo[];
}

export interface MetroStationInfo {
  id: string;
  name: string;
  aliases?: string[];
  stationAreas?: Array<{
    id: string;
    name: string;
    lineIds: string[];
    opened: boolean;
    officialQueryUrl?: string;
  }>;
  enName?: string;
  mn?: string;
  opened: boolean;
  status: 'open' | 'unopened';
  lines: MetroStationLineInfo[];
  isTransfer: boolean;
  /** 换乘线路名（仅换乘站非空；与 `lines` 同口径，含跨城示意线路）。 */
  transfer: string[];
  /** 可换乘线路总数（含上游虚拟换乘的对端线路）；单线站为 0。 */
  transferCount: number;
  /** 经公开规则核对的站外换乘与收费条件；未知站组不从同名推断免费。 */
  transferInfo?: MetroStationTransferInfo[];
  exits: MetroStationExitInfo[];
  /** 城市是否提供出入口数据（false = 没有数据，不等于没有出口）。 */
  exitsAvailable: boolean;
  accessible: boolean;
  /** 无障碍信息是否可判定（需要城市有出入口数据且本站有出口记录）。 */
  accessibilityKnown: boolean;
  operators: string[];
  /** 是否收录了本站首末班（false 时看 `timetableNote`，不返回空 timetable 对象）。 */
  timetableAvailable: boolean;
  /** 无首末班数据时的稳定说明（「该城市暂未收录首末班数据」等）。 */
  timetableNote?: string;
  timetable?: MetroTimetableInfo;
  /** 官网站点查询入口（源文件提供时；沈阳为按官网编号规则生成）。 */
  officialQueryUrl?: string;
  note?: string;
}

export interface MetroLineStationInfo {
  id: string;
  name: string;
  opened: boolean;
  transfer: boolean;
}

export interface MetroLineWayInfo {
  key: string;
  name: string;
  stations: MetroLineStationInfo[];
  firstStation: string;
  lastStation: string;
}

export interface MetroLineThroughServiceInfo {
  id: string;
  kind: MetroThroughServiceKind;
  relatedLines: string[];
  note: string;
  source: string;
  sourceUrl: string;
  effectiveFrom?: string;
}

export interface MetroLineInfo {
  id: string;
  name: string;
  color?: string;
  operator?: string;
  status: MetroLineStatus;
  /** 整线是否全部开通（`partial` / `unopened` 为 false）；细粒度看 `status`。 */
  opened: boolean;
  isLoop: boolean;
  /** 原始主交路在 OpenMap 图坐标（Y 向南）上的环行方向。 */
  loopDirection?: OpenMapLoopDirection;
  stationCount: number;
  unopenedStationCount: number;
  /** 首末站取主交路（第一条 way）的两端；多交路时各端见 `terminals`。 */
  firstStation: string;
  lastStation: string;
  /** 所有交路的端点站（去重；多交路时用来展示“花桥 / 嘉定北 / 迪士尼”这类信息）。 */
  terminals: string[];
  ways: MetroLineWayInfo[];
  /** 去重后的完整站序（按交路出现顺序合并）。 */
  stations: MetroLineStationInfo[];
  transferStations: string[];
  /** 未开通区段（按交路连续未开通站合并的展示文案，如 `花桥—龙溪路（way1，2 站）`）。 */
  unopenedSections: string[];
  /** 是否收录本线首末班（false 时看 `timetableNote`，不返回空 timetable 对象）。 */
  timetableAvailable: boolean;
  /** 无首末班数据时的稳定说明。 */
  timetableNote?: string;
  /** 由线路两端站首末班生成的方向数据（区间车/小交路未列入）。 */
  timetable?: MetroTimetableInfo;
  /** 未开通/直通/共线等提示。 */
  notes: string[];
  throughServices?: MetroLineThroughServiceInfo[];
}

export interface MetroCityOverviewLine {
  id: string;
  name: string;
  color?: string;
  operator?: string;
  status: MetroLineStatus;
  stationCount: number;
  unopenedStationCount: number;
}

export interface MetroCitiesResponse {
  ok: true;
  kind: 'cities';
  cities: MetroCitySummary[];
  count: number;
  source: MetroSourceInfo;
  disclaimer: string;
}

export interface MetroCityResponse {
  ok: true;
  kind: 'city';
  city: { id: string; name: string };
  lineCount: number;
  stationCount: number;
  openedStationCount: number;
  lines: MetroCityOverviewLine[];
  source: MetroSourceInfo;
  disclaimer: string;
  notes: string[];
}

export interface MetroStationResponse {
  ok: true;
  kind: 'station';
  city: { id: string; name: string };
  station: MetroStationInfo;
  source: MetroSourceInfo;
  disclaimer: string;
  notes: string[];
}

export interface MetroLineResponse {
  ok: true;
  kind: 'line';
  city: { id: string; name: string };
  line: MetroLineInfo;
  source: MetroSourceInfo;
  disclaimer: string;
  notes: string[];
}

export interface MetroSearchResponse {
  ok: true;
  kind: 'search';
  city: { id: string; name: string };
  query: string;
  candidates: MetroCandidate[];
  total: number;
  source: MetroSourceInfo;
  disclaimer: string;
  notes: string[];
}

export type MetroQuerySuccessResponse =
  | MetroCitiesResponse
  | MetroCityResponse
  | MetroStationResponse
  | MetroLineResponse
  | MetroSearchResponse
  | MetroCrossCityResponse;

export type MetroQueryResponse = MetroQuerySuccessResponse | MetroQueryErrorResponse;

/** 成功/失败响应 → HTTP 状态码（路由层用）。 */
export function metroQueryHttpStatus(response: MetroQueryResponse): number {
  if (response.ok) return 200;
  switch (response.error) {
    case 'invalid_request':
    case 'ambiguous':
      return 400;
    case 'city_not_found':
    case 'not_found':
      return 404;
    case 'city_unavailable':
      return 502;
  }
}

// ---------------------------------------------------------------------------
// 响应构造
// ---------------------------------------------------------------------------

export function buildMetroSourceInfo(
  input: {
    sourceUrl?: string;
    fetchedAt?: string;
  } = {},
): MetroSourceInfo {
  return {
    name: OPENMAP_METRO_QUERY_SOURCE_NAME,
    url: OPENMAP_METRO_QUERY_GITHUB_URL,
    site: OPENMAP_METRO_QUERY_SITE_URL,
    license: OPENMAP_LICENSE_NAME,
    licenseUrl: OPENMAP_LICENSE_URL,
    sourceUrl: input.sourceUrl ?? getPreferredOpenMapBaseUrl(),
    fetchedAt: input.fetchedAt ?? new Date().toISOString(),
  };
}

function primaryStationName(station: MetroStationEntry): string {
  return station.cn ?? station.en ?? station.mn ?? station.id;
}

function lineInfoForStation(line: MetroLineIndex): MetroStationLineInfo {
  return {
    id: line.id,
    name: line.name,
    ...(line.color ? { color: line.color } : {}),
    ...(line.company ? { operator: line.company } : {}),
    status: line.status,
    opened: line.status === 'open',
    ...(line.isForeign ? { foreign: true } : {}),
    ...(line.foreignFrom ? { foreignFrom: line.foreignFrom } : {}),
  };
}

/** 车站所属线路（本城在前、跨城示意线路在后）。 */
function stationLines(dataset: MetroCityDataset, station: MetroStationEntry): MetroLineIndex[] {
  return [
    ...station.lineIds.flatMap((id) => {
      const line = dataset.lineById.get(id);
      return line ? [line] : [];
    }),
    ...station.foreignLineIds.flatMap((id) => {
      const line = dataset.foreignLineById.get(id);
      return line ? [line] : [];
    }),
  ];
}

/** 车站当前可运营的线路（未开通整线不算换乘）。 */
function operatingStationLines(
  dataset: MetroCityDataset,
  station: MetroStationEntry,
): MetroLineIndex[] {
  return stationLines(dataset, station).filter((line) => {
    if (line.status === 'unopened') return false;
    return (
      (!station.members && station.opened) ||
      station.members?.some(
        (member) =>
          member.opened && [...member.lineIds, ...member.foreignLineIds].includes(line.id),
      )
    );
  });
}

function buildStationExitInfos(
  exits: readonly MaterialTransitStationExit[],
): MetroStationExitInfo[] {
  return exits.map((exit) => ({
    code: exit.code,
    ...(exit.description ? { description: exit.description } : {}),
    ...(exit.landmarks?.length ? { landmarks: exit.landmarks } : {}),
    ...(exit.facilities?.length ? { facilities: exit.facilities } : {}),
    ...(exit.orientation ? { orientation: exit.orientation } : {}),
    ...(exit.status ? { status: exit.status } : {}),
    accessible: exit.hasAccessibleElevator === true,
  }));
}

function buildGroupedStationExits(
  dataset: MetroCityDataset,
  station: MetroStationEntry,
): MetroStationExitInfo[] {
  if (!station.members?.length) {
    return buildStationExitInfos(dataset.exitsByStationId.get(station.id) ?? []);
  }
  const byCode = new Map<string, NonNullable<MetroStationExitInfo['areas']>>();
  for (const member of station.members) {
    const lines = stationLines(dataset, member).map((line) => line.name);
    for (const exit of buildStationExitInfos(dataset.exitsByStationId.get(member.id) ?? [])) {
      const key = exit.code.normalize('NFKC').trim().toUpperCase();
      const areas = byCode.get(key) ?? [];
      areas.push({ stationId: member.id, stationName: primaryStationName(member), lines, exit });
      byCode.set(key, areas);
    }
  }
  return [...byCode.values()].map((areas) => {
    const first = areas[0]!.exit;
    const orientations = uniqueStrings(areas.map(({ exit }) => exit.orientation ?? ''));
    const statuses = new Set(areas.map(({ exit }) => exit.status));
    const facilities = new Map(
      areas.flatMap(({ exit }) =>
        (exit.facilities ?? []).map((facility) => [JSON.stringify(facility), facility] as const),
      ),
    );
    return {
      code: first.code,
      description: areas
        .map(({ stationName, lines, exit }) => {
          const label = lines.length ? `${lines.join('、')}站区` : stationName;
          const details = exit.description || exit.landmarks?.join('、') || '未收录位置说明';
          const status =
            exit.status === 'closed'
              ? '（暂时关闭）'
              : exit.status === 'reserved'
                ? '（预留）'
                : '';
          return `${label}：${details}${status}`;
        })
        .join('；'),
      landmarks: uniqueStrings(areas.flatMap(({ exit }) => exit.landmarks ?? [])),
      accessible: areas.some(({ exit }) => exit.accessible),
      ...(orientations.length === 1 && areas.every(({ exit }) => exit.orientation)
        ? { orientation: orientations[0] }
        : {}),
      ...(statuses.size === 1 && first.status ? { status: first.status } : {}),
      ...(facilities.size ? { facilities: [...facilities.values()] } : {}),
      areas,
    };
  });
}

function buildStationInfo(dataset: MetroCityDataset, station: MetroStationEntry): MetroStationInfo {
  const members = station.members ?? [station];
  const lines = stationLines(dataset, station);
  const lineInfos = lines.map(lineInfoForStation);
  const operatingLines = operatingStationLines(dataset, station);
  const isTransfer = operatingLines.length >= 2;
  const exitInfos = buildGroupedStationExits(dataset, station);
  const exitsAvailable = members.some((member) => dataset.exitsByStationId.has(member.id));
  const operators = uniqueStrings(lines.map((line) => line.company ?? ''));
  const operatingLineNames = operatingLines
    .filter((line) => !line.isForeign)
    .map((line) => line.name);
  // 虚拟换乘表按原始站区 id 记录；对端站可能被过滤、属于国铁或没有线路名。
  const resolveCounterpart = (stationId: string) => {
    const counterpart = dataset.stationById.get(stationId);
    const counterpartLines = counterpart
      ? stationLines(dataset, counterpart)
          .filter((line) => !line.isForeign)
          .map((line) => line.name)
      : [];
    const name = dataset.stationNamesById.get(stationId);
    const railway = !counterpart && dataset.railwayStationIds.has(stationId);
    if (!name && !counterpartLines.length) return undefined;
    return {
      ...(name ? { name } : {}),
      lines: counterpartLines,
      ...(railway ? { railway: true } : {}),
    };
  };
  const transferInfo = buildMetroStationTransferInfo({
    cityId: dataset.city.id,
    stationNames: [primaryStationName(station), ...members.flatMap((member) => member.names)],
    stationIds: members.map((member) => member.id),
    operatingLineNames,
    merged: members.length > 1,
    virtualTransfers: dataset.virtualTransfers,
    resolveCounterpart,
  });
  const counterpartLineNames = uniqueStrings(
    members
      .flatMap((member) => [
        ...(dataset.virtualTransfers.free.get(member.id) ?? []),
        ...(dataset.virtualTransfers.paid.get(member.id) ?? []),
      ])
      .flatMap((id) => resolveCounterpart(id)?.lines ?? []),
  );
  const transferCount = station.opened
    ? Math.max(0, uniqueStrings([...operatingLineNames, ...counterpartLineNames]).length - 1)
    : 0;
  const noteParts: string[] = [];
  for (const info of transferInfo) {
    noteParts.push(`${info.lineNames.join(' ↔ ')}：${info.summary}。${info.conditions.join('')}`);
  }
  const throughServiceNotes = findMetroThroughServiceNotes({
    cityId: dataset.city.id,
    stationName: primaryStationName(station),
  });
  for (const rule of throughServiceNotes) {
    noteParts.push(buildThroughServiceNoteText(rule));
  }
  const hasCrossCityNote = throughServiceNotes.some((rule) => rule.kind === 'cross-city-transfer');
  if (station.foreignLineIds.length && !hasCrossCityNote) {
    noteParts.push(
      '该站还接驳跨城示意线路（OpenMap 中标记为 foreign），仅作示意、不计入本城线路统计。',
    );
  }
  if (!station.opened) {
    noteParts.push('OpenMap 把该站标记为未开通，实际以当地运营信息为准。');
  }
  if (station.members?.length) {
    noteParts.push('合并展示同名或线路别名站区；换乘安排以已核实规则及现场指引为准。');
    const missing = members.filter((member) => !dataset.exitsByStationId.has(member.id));
    if (exitsAvailable && missing.length) {
      const labels = uniqueStrings(
        missing.flatMap((member) => stationLines(dataset, member).map((line) => line.name)),
      );
      noteParts.push(`${labels.join('、')}站区未收录出入口资料。`);
    }
  }
  if (!exitsAvailable) {
    noteParts.push(
      dataset.hasExitData
        ? 'OpenMap 未收录本站出入口。'
        : '该城市没有出入口数据（OpenMap data_exits.js 缺失）。',
    );
  }
  const stationTimetable = buildStationTimetableInfo(dataset, station);
  return {
    id: station.id,
    name: primaryStationName(station),
    ...(station.members?.length
      ? {
          aliases: uniqueStrings(members.flatMap((member) => member.names)),
          stationAreas: members.map((member) => ({
            id: member.id,
            name: primaryStationName(member),
            lineIds: [...member.lineIds, ...member.foreignLineIds],
            opened: member.opened,
            ...(dataset.timetable.officialQueryUrlByStationId.has(member.id)
              ? {
                  officialQueryUrl: dataset.timetable.officialQueryUrlByStationId.get(member.id),
                }
              : {}),
          })),
        }
      : {}),
    ...(station.en ? { enName: station.en } : {}),
    ...(station.mn ? { mn: station.mn } : {}),
    opened: station.opened,
    status: station.opened ? 'open' : 'unopened',
    lines: lineInfos,
    isTransfer,
    transfer: isTransfer ? operatingLines.map((line) => line.name) : [],
    transferCount,
    ...(transferInfo.length ? { transferInfo } : {}),
    exits: exitInfos,
    exitsAvailable,
    accessible: exitInfos.some((exit) => exit.accessible),
    accessibilityKnown:
      dataset.hasExitData && members.every((member) => dataset.exitsByStationId.has(member.id)),
    operators,
    timetableAvailable: stationTimetable.available,
    ...(stationTimetable.available && stationTimetable.timetable
      ? { timetable: stationTimetable.timetable }
      : stationTimetable.note
        ? { timetableNote: stationTimetable.note }
        : {}),
    ...(stationTimetable.officialQueryUrl
      ? { officialQueryUrl: stationTimetable.officialQueryUrl }
      : {}),
    ...(noteParts.length ? { note: noteParts.join('\n') } : {}),
  };
}

function stationIsTransfer(dataset: MetroCityDataset, station: MetroStationEntry): boolean {
  return operatingStationLines(dataset, station).length >= 2;
}

function buildLineStationInfo(dataset: MetroCityDataset, stationId: string): MetroLineStationInfo {
  const station = dataset.stationById.get(stationId);
  const member = station?.members?.find((entry) => entry.id === stationId) ?? station;
  return {
    id: stationId,
    name: station ? primaryStationName(station) : stationId,
    opened: member?.opened ?? false,
    transfer: station ? stationIsTransfer(dataset, station) : false,
  };
}

function buildLineInfo(dataset: MetroCityDataset, line: MetroLineIndex): MetroLineInfo {
  const ways: MetroLineWayInfo[] = line.ways.map((way) => {
    const stations = way.stationIds.map((id) => buildLineStationInfo(dataset, id));
    return {
      key: way.key,
      name: way.name,
      stations,
      firstStation: stations[0]?.name ?? '',
      lastStation: stations[stations.length - 1]?.name ?? '',
    };
  });
  const seen = new Set<string>();
  const stations: MetroLineStationInfo[] = [];
  for (const way of ways) {
    for (const station of way.stations) {
      if (seen.has(station.id)) continue;
      seen.add(station.id);
      stations.push(station);
    }
  }
  const terminals = uniqueStrings(
    ways.flatMap((way) => [way.firstStation, way.lastStation]).filter(Boolean),
  );
  const unopenedSections: string[] = [];
  const showWayName = ways.length > 1;
  for (const way of ways) {
    let run: MetroLineStationInfo[] = [];
    const flushRun = (): void => {
      if (!run.length) return;
      const from = run[0]!.name;
      const to = run[run.length - 1]!.name;
      const span = from === to ? from : `${from}—${to}`;
      unopenedSections.push(`${showWayName ? `${way.name}：` : ''}${span}（${run.length} 站）`);
      run = [];
    };
    for (const station of way.stations) {
      if (station.opened) {
        flushRun();
        continue;
      }
      run.push(station);
    }
    flushRun();
  }
  const firstWay = ways[0];
  const throughServices = findMetroThroughServiceNotes({
    cityId: dataset.city.id,
    lineId: line.id,
    lineName: line.name,
  });
  const notes: string[] = [];
  for (const rule of throughServices) notes.push(buildThroughServiceNoteText(rule));
  if (line.status === 'unopened') {
    notes.push('OpenMap 把该线路标记为未开通，仅登记了规划/在建站序，不能按已运营线路回答。');
  } else if (line.unopenedStationCount > 0) {
    notes.push('该线路部分车站/区段尚未开通（站序里已标注 opened=false），以当地运营信息为准。');
  }
  if (!throughServices.length) {
    notes.push(METRO_GENERIC_THROUGH_NOTE);
  }
  // 规划延伸站不能充当当前运营首末班的发车站。
  const operatingStations = (firstWay?.stations ?? stations).filter((station) => station.opened);
  const endpointStationIds = [
    operatingStations[0]?.id,
    operatingStations[operatingStations.length - 1]?.id,
  ].filter((stationId): stationId is string => Boolean(stationId));
  const lineTimetable = buildLineTimetableInfo(dataset, line, endpointStationIds, (stationId) => {
    const station = dataset.stationById.get(stationId);
    return station ? primaryStationName(station) : stationId;
  });
  return {
    id: line.id,
    name: line.name,
    ...(line.color ? { color: line.color } : {}),
    ...(line.company ? { operator: line.company } : {}),
    status: line.status,
    opened: line.status === 'open',
    isLoop: line.isLoop,
    ...(line.isLoop ? { loopDirection: line.loopDirection ?? 'unknown' } : {}),
    stationCount: stations.length,
    unopenedStationCount: line.unopenedStationCount,
    firstStation: firstWay?.firstStation ?? stations[0]?.name ?? '',
    lastStation: firstWay?.lastStation ?? stations[stations.length - 1]?.name ?? '',
    terminals,
    ways,
    stations,
    transferStations: stations.filter((station) => station.transfer).map((station) => station.name),
    unopenedSections: uniqueStrings(unopenedSections),
    timetableAvailable: lineTimetable.available,
    ...(lineTimetable.available && lineTimetable.timetable
      ? { timetable: lineTimetable.timetable }
      : lineTimetable.note
        ? { timetableNote: lineTimetable.note }
        : {}),
    notes,
    ...(throughServices.length
      ? {
          throughServices: throughServices.map((rule) => ({
            id: rule.id,
            kind: rule.kind,
            relatedLines: [...rule.relatedLines],
            note: rule.note,
            source: rule.source,
            sourceUrl: rule.sourceUrl,
            ...(rule.effectiveFrom ? { effectiveFrom: rule.effectiveFrom } : {}),
          })),
        }
      : {}),
  };
}

function buildCandidateForStation(
  dataset: MetroCityDataset,
  station: MetroStationEntry,
): MetroCandidate {
  return {
    type: 'station',
    id: station.id,
    name: primaryStationName(station),
    lines: stationLines(dataset, station).map((line) => line.name),
    opened: station.opened,
  };
}

function buildCandidateForLine(line: MetroLineIndex): MetroCandidate {
  return {
    type: 'line',
    id: line.id,
    name: line.name,
    ...(line.color ? { color: line.color } : {}),
    opened: line.status !== 'unopened',
  };
}

function successEnvelope(dataset: MetroCityDataset): {
  source: MetroSourceInfo;
  disclaimer: string;
  notes: string[];
  city: { id: string; name: string };
} {
  return {
    city: { id: dataset.city.id, name: dataset.city.name },
    source: dataset.source,
    disclaimer: METRO_QUERY_DISCLAIMER,
    notes: [...dataset.notes],
  };
}

// ---------------------------------------------------------------------------
// 查询：车站 / 线路 / 城市概览 / 模糊搜索
// ---------------------------------------------------------------------------

/** 车站查询（精确/前缀/包含；多条精确匹配返回 `ambiguous`）。 */
export function queryMetroStation(
  dataset: MetroCityDataset,
  stationQuery: string,
): MetroStationResponse | MetroQueryErrorResponse {
  const query = stationQuery.trim();
  if (!query) {
    return {
      ok: false,
      error: 'invalid_request',
      message: '车站名不能为空。',
    };
  }
  const match = matchMetroStations(dataset, query);
  if (!match.entries.length) {
    return {
      ok: false,
      error: 'not_found',
      message: `${dataset.city.name}的 CGo OpenMap 数据里没有找到车站「${query}」。可以换完整站名（如“青年大街”），或先查线路站序。`,
      source: dataset.source,
    };
  }
  if (match.entries.length > 1) {
    return {
      ok: false,
      error: 'ambiguous',
      message: `「${query}」匹配到 ${match.entries.length} 个车站，请补更完整的站名或先用线路查询确认。`,
      candidates: match.entries
        .slice(0, METRO_QUERY_MAX_CANDIDATES)
        .map((station) => buildCandidateForStation(dataset, station)),
      source: dataset.source,
    };
  }
  const station = buildStationInfo(dataset, match.entries[0]!);
  return {
    ok: true,
    kind: 'station',
    ...successEnvelope(dataset),
    // 顶层 notes 汇总数据集说明与本站提示，机器人侧只读顶层 notes 也能展示跨城/未收录等提示。
    notes: [...dataset.notes, ...(station.note ? station.note.split('\n') : [])],
    station,
  };
}

/** 线路查询（支持 `1号线`/`一号线`/`地铁1号线`/`M1` 等归一化）。 */
export function queryMetroLine(
  dataset: MetroCityDataset,
  lineQuery: string,
): MetroLineResponse | MetroQueryErrorResponse {
  const query = lineQuery.trim();
  if (!query) {
    return {
      ok: false,
      error: 'invalid_request',
      message: '线路名不能为空。',
    };
  }
  const match = matchMetroLines(dataset, query);
  if (!match.lines.length) {
    const foreign = findForeignLineMatch(dataset, query);
    if (foreign) {
      return {
        ok: false,
        error: 'not_found',
        message: `「${query}」是 CGo OpenMap 里的跨城示意线路（foreign，来自 ${foreign.foreignFrom ?? '其他城市'}），不计入${dataset.city.name}本城线路统计，请改查本城线路或在车站结果里查看跨城接驳。`,
        source: dataset.source,
      };
    }
    const hints = findLineNameHints(dataset, query);
    return {
      ok: false,
      error: 'not_found',
      message: hints.length
        ? `${dataset.city.name}的 CGo OpenMap 数据里没有找到线路「${query}」。相近线路：${hints
            .map((line) => line.name)
            .join('、')}。`
        : `${dataset.city.name}的 CGo OpenMap 数据里没有找到线路「${query}」。可以试试“1号线”“地铁1号线”或线路 id（如 M1）。`,
      ...(hints.length ? { candidates: hints.map((line) => buildCandidateForLine(line)) } : {}),
      source: dataset.source,
    };
  }
  if (match.lines.length > 1) {
    return {
      ok: false,
      error: 'ambiguous',
      message: `「${query}」匹配到 ${match.lines.length} 条线路，请补城市内完整线路名或线路 id。`,
      candidates: match.lines
        .slice(0, METRO_QUERY_MAX_CANDIDATES)
        .map((line) => buildCandidateForLine(line)),
      source: dataset.source,
    };
  }
  const line = buildLineInfo(dataset, match.lines[0]!);
  return {
    ok: true,
    kind: 'line',
    ...successEnvelope(dataset),
    // 顶层 notes 汇总数据集说明与线路提示（直通白名单/未开通）；通用直通文案已在 line.notes 里，
    // 机器人侧还会自己补一句，这里不再重复放进顶层。
    notes: [...dataset.notes, ...line.notes.filter((note) => note !== METRO_GENERIC_THROUGH_NOTE)],
    line,
  };
}

/** 查询命中跨城示意线路（不在本城线路索引里）时给出专门提示。 */
function findForeignLineMatch(
  dataset: MetroCityDataset,
  query: string,
): MetroLineIndex | undefined {
  const lowered = query.normalize('NFKC').trim().toLowerCase();
  const keys = uniqueStrings([
    normalizeMetroLineName(query),
    normalizeMetroLineName(stripCityNamePrefix(query, dataset.city.name)),
  ]);
  return dataset.foreignLines.find(
    (line) => line.id.toLowerCase() === lowered || keys.includes(line.nameKey),
  );
}

/** 线路找不到时的「相近线路」提示（如查“5号线”命中“有轨5号线”）。 */
function findLineNameHints(dataset: MetroCityDataset, query: string): MetroLineIndex[] {
  const normalized = normalizeMetroLineName(query);
  const numeric = /^#(\d+)$/u.exec(normalized);
  const hints = dataset.lines.filter((line) => {
    if (line.status === 'unopened' && !numeric) return false;
    if (numeric) {
      return new RegExp(`(?:^|\\D)${numeric[1]}号线$`, 'u').test(line.name);
    }
    const key = normalizeMetroLineName(line.name);
    return !key.startsWith('#') && (key.includes(normalized) || normalized.includes(key));
  });
  return hints.slice(0, METRO_QUERY_MAX_CANDIDATES);
}

/** 城市概览：不带 station/line/q 时的 `city=<id|名称>` 结果。 */
export function buildMetroCityOverview(dataset: MetroCityDataset): MetroCityResponse {
  return {
    ok: true,
    kind: 'city',
    ...successEnvelope(dataset),
    lineCount: dataset.lines.length,
    stationCount: dataset.stations.length,
    openedStationCount: dataset.stations.filter((station) => station.opened).length,
    lines: dataset.lines.map((line) => ({
      id: line.id,
      name: line.name,
      ...(line.color ? { color: line.color } : {}),
      ...(line.company ? { operator: line.company } : {}),
      status: line.status,
      stationCount: line.stationCount,
      unopenedStationCount: line.unopenedStationCount,
    })),
  };
}

/** 模糊搜索：站名/线路名混合，返回候选（不替用户猜唯一答案）。 */
export function searchMetro(
  dataset: MetroCityDataset,
  rawQuery: string,
): MetroSearchResponse | MetroQueryErrorResponse {
  const query = rawQuery.trim();
  if (!query) {
    return { ok: false, error: 'invalid_request', message: '搜索关键字不能为空。' };
  }
  const stationMatch = matchMetroStations(dataset, query);
  const lineMatch = matchMetroLines(dataset, query);
  const stageRank = { exact: 0, prefix: 1, contains: 2 } as const;
  const scored: Array<{ candidate: MetroCandidate; score: number }> = [];
  for (const station of stationMatch.entries) {
    scored.push({
      candidate: buildCandidateForStation(dataset, station),
      // 未开通车站排在已开通之后；换乘站略优先（信息量更大）。
      score:
        stageRank[stationMatch.stage] * 10 +
        (station.opened ? 0 : 2) +
        (station.lineIds.length > 1 ? -1 : 0),
    });
  }
  for (const line of lineMatch.lines) {
    scored.push({
      candidate: buildCandidateForLine(line),
      score: stageRank[lineMatch.stage] * 10 + (line.status === 'unopened' ? 3 : 0),
    });
  }
  scored.sort((left, right) => {
    if (left.score !== right.score) return left.score - right.score;
    return left.candidate.name.localeCompare(right.candidate.name, 'zh-CN');
  });
  const candidates = scored.slice(0, METRO_QUERY_MAX_CANDIDATES).map((item) => item.candidate);
  return {
    ok: true,
    kind: 'search',
    ...successEnvelope(dataset),
    query,
    candidates,
    total: scored.length,
  };
}

// ---------------------------------------------------------------------------
// 跨城搜索（不带 city）：轻量索引 + 并发上限 + 总 deadline + 10 分钟缓存
//
// 性能设计：
// - 跨城索引只拉 `data_stations.js`、`data_lines.js` 与可选 `data_opening_history.js`
//   （fetch cache 1 小时），直接建轻量索引并排除历史关闭/拆除站与幽灵点；
//   **不再走 `loadMetroCityDataset`/`loadOpenMapCityBundle`**（那条链路会拉 exits/facilities/opening
//   等可选文件并构建站内资料/首末班，单城就要几百毫秒到数秒）。
// - 索引只保留跨城匹配需要的字段（城市 id/名称/状态、站名中英文、线路名/颜色/首末站、开通近似状态），
//   不缓存出入口/首末班等重数据（详情查询仍走 `loadMetroCityDataset` 的 1 小时缓存）。
// - 城市数据按需加载：并发上限 10、单城超时 2.5 秒快速跳过、总 deadline 8 秒；超时返回已完成部分
//   并标 `partial:true`，随后后台继续补齐（不阻塞响应）。
// - 索引结果按进程缓存 10 分钟（按数据源根隔离）；失败城市 60 秒内不重复尝试。
// - 离线/规划城市（status=offline，含 `beijing_plan`）跳过；demo/updating 保留并在候选里带 status。
// ---------------------------------------------------------------------------

interface MetroCrossCityStationIndexEntry {
  id: string;
  /** 已按共享归组规则处理，防止搜索阶段再次按名称错误合并同线独立站。 */
  groupKey?: string;
  name: string;
  enName?: string;
  normalizedNames: string[];
  lines: MetroCrossCityCandidateLine[];
  opened: boolean;
}

interface MetroCrossCityLineIndexEntry {
  id: string;
  name: string;
  nameKey: string;
  color?: string;
  /** 首末站（索引内部字段，用于排查/后续展示；跨城候选契约 §5.5 暂不输出）。 */
  firstStation?: string;
  lastStation?: string;
  opened: boolean;
}

/**
 * 一个城市的轻量跨城索引。只含站名/线路名/颜色/开通近似状态，
 * 不含出入口/首末班等重数据（详情查询仍走 `loadMetroCityDataset` 全量数据集）。
 */
export interface MetroCrossCityCityIndex {
  city: { id: string; name: string; status?: string };
  stations: MetroCrossCityStationIndexEntry[];
  lines: MetroCrossCityLineIndexEntry[];
}

interface MetroCrossCityIndexState {
  entries: Map<string, MetroCrossCityCityIndex>;
  /** 城市 id → 失败时间（负缓存，避免每个请求都等同一个不可用城市）。 */
  failedAt: Map<string, number>;
  /** 城市 id → 正在进行的加载（同一城市被并发请求时复用）。 */
  inFlight: Map<string, Promise<void>>;
  /** 首次 partial 后的后台补齐任务（不阻塞响应；同一索引只跑一个）。 */
  backgroundFill?: Promise<void>;
  expiresAt: number;
}

const metroCrossCityIndexCache = new Map<string, MetroCrossCityIndexState>();

/** 清空跨城搜索索引缓存（校验脚本 / 运维排查用）。 */
export function clearMetroCrossCityIndexCache(): void {
  metroCrossCityIndexCache.clear();
}

/** 城市是否纳入跨城搜索：跳过 offline/规划等非正常线网；demo/updating 保留并带 status。 */
export function isMetroCrossCitySearchableCity(city: MetroCitySummary): boolean {
  if (city.available === false) return false;
  const status = city.status?.trim().toLowerCase();
  if (status && METRO_CROSS_CITY_EXCLUDED_STATUSES.has(status)) return false;
  // `beijing_plan` 这类规划线网 id 即使状态未标 offline 也不参与。
  if (/_plan$/u.test(city.id)) return false;
  return true;
}

/**
 * 从站点、线路与可选沿革构建跨城轻量索引，不加载 bundle / 出入口 / 首末班。
 *
 * - 站名中英文/旧名、所属线路（含 `stationIds-wayN` 交路合并）、线路名/颜色/首末站；
 * - 沿革里的关闭/拆除线路、车站及幽灵站台点不进入索引；解析失败拒绝构建，避免旧站复活；
 * - `opened` 仍是近似值（源站型 `type !== "no"`），不应用 `data_opening` / `data_notopen`；
 * - 详情查询（带 city）仍走全量数据集，跨城候选只用于「城市/线路定位」。
 */
export function buildMetroCrossCityCityIndexFromSources(input: {
  city: MetroCitySummary;
  stationsSource: string;
  linesSource: string;
  openingHistorySource?: string;
  now?: Date;
}): MetroCrossCityCityIndex {
  const rawStations = parseOpenMapCityStations(input.stationsSource);
  const rawStationById = new Map<string, OpenMapStationRecord>();
  for (const station of rawStations) {
    const id = station.id.trim();
    if (id) rawStationById.set(id, station);
  }
  const stationName = (stationId: string | undefined): string | undefined => {
    if (!stationId) return undefined;
    const station = rawStationById.get(stationId);
    return station?.cn?.trim() || station?.en?.trim();
  };
  const sourceLines = parseOpenMapMetroLineSource(input.linesSource);
  const openingHistory = parseOpenMapOpeningHistory(input.openingHistorySource);
  if (openingHistory.error) throw new Error(openingHistory.error);
  // 幽灵站台表可以缺省，但已提供的非法表不能静默降级为空。
  const offStationPlatforms = parseJsAssignmentLiteral(
    input.openingHistorySource ?? '',
    'CGO_OFFSTATION_PLATFORMS',
  );
  if (offStationPlatforms !== undefined && !Array.isArray(offStationPlatforms)) {
    throw new Error('data_opening_history.js 的 CGO_OFFSTATION_PLATFORMS 不是数组。');
  }
  const status = buildOpenMapCityStatusModel({
    now: input.now ?? new Date(),
    stations: rawStations,
    lines: sourceLines.map((line) => ({
      ...line,
      // 沿革区段端点也能在仅交路线路里解析；查询本身仍保留原始各条交路。
      stationIds: uniqueStrings(line.ways.flatMap((way) => way.stationIds)),
    })),
    openingHistory: openingHistory.events,
    offStationPlatformIds: parseOpenMapOffStationPlatformIds(input.openingHistorySource),
  });
  const stationLinesById = new Map<string, MetroCrossCityCandidateLine[]>();
  const stationLineIdsById = new Map<string, string[]>();
  const lines: MetroCrossCityLineIndexEntry[] = [];
  for (const line of sourceLines) {
    // 装饰线（国铁散点）与跨城示意线路不进入本城索引（与全量数据集口径一致）。
    if (isOpenMapRailwayLine(line) || line.foreign || status.excludedLineIds.has(line.id)) continue;
    const lineId = line.id.trim();
    if (!lineId) continue;
    const stationIds: string[] = [];
    const seenStationIds = new Set<string>();
    for (const way of line.ways) {
      for (const rawId of way.stationIds) {
        const stationId = rawId.trim();
        if (
          !stationId ||
          seenStationIds.has(stationId) ||
          !rawStationById.has(stationId) ||
          status.excludedStationIds.has(stationId)
        ) {
          continue;
        }
        seenStationIds.add(stationId);
        stationIds.push(stationId);
      }
    }
    if (!stationIds.length) continue;
    const name = line.name?.trim() || lineId;
    const color = normalizeHexColor(line.color);
    const firstStation = stationName(stationIds[0]);
    const lastStation = stationName(stationIds[stationIds.length - 1]);
    lines.push({
      id: lineId,
      name,
      nameKey: normalizeMetroLineName(name),
      ...(color ? { color } : {}),
      ...(firstStation ? { firstStation } : {}),
      ...(lastStation ? { lastStation } : {}),
      opened: stationIds.some((stationId) => rawStationById.get(stationId)?.type !== 'no'),
    });
    const lineCandidate: MetroCrossCityCandidateLine = {
      name,
      ...(color ? { color } : {}),
    };
    for (const stationId of stationIds) {
      const stationLines = stationLinesById.get(stationId) ?? [];
      if (!stationLines.some((item) => item.name === name)) stationLines.push(lineCandidate);
      stationLinesById.set(stationId, stationLines);
      const ids = stationLineIdsById.get(stationId) ?? [];
      if (!ids.includes(lineId)) ids.push(lineId);
      stationLineIdsById.set(stationId, ids);
    }
  }
  const stations: MetroCrossCityStationIndexEntry[] = [];
  for (const station of rawStations) {
    const stationId = station.id.trim();
    if (!stationId || isOpenMapRailwayStation(station) || status.excludedStationIds.has(stationId))
      continue;
    const linesOfStation = stationLinesById.get(stationId);
    if (!linesOfStation?.length) continue;
    const name = stationName(stationId);
    if (!name) continue;
    const names = uniqueStrings([name, station.en?.trim() ?? '', ...(station.aliases ?? [])]);
    stations.push({
      id: stationId,
      name,
      ...(station.en?.trim() ? { enName: station.en.trim() } : {}),
      normalizedNames: uniqueStrings(names.map(normalizeMetroStationName)),
      lines: linesOfStation,
      opened: station.type !== 'no',
    });
  }
  const stationById = new Map(stations.map((station) => [station.id, station]));
  const groupedStations = groupMetroStations(
    stations.map((station) => ({
      id: station.id,
      name: station.name,
      lineIds: stationLineIdsById.get(station.id) ?? [],
    })),
    lines,
  ).map((group): MetroCrossCityStationIndexEntry => {
    const members = group.memberIds.map((id) => stationById.get(id)!);
    const first = members[0]!;
    const memberLines = new Map(
      members.flatMap((member) => member.lines.map((line) => [line.name, line] as const)),
    );
    return {
      ...first,
      groupKey: group.id,
      name: group.name,
      normalizedNames: uniqueStrings([
        normalizeMetroStationName(group.name),
        ...members.flatMap((member) => member.normalizedNames),
      ]),
      lines: [...memberLines.values()],
      opened: members.some((member) => member.opened),
    };
  });
  return {
    city: {
      id: input.city.id,
      name: input.city.name,
      ...(input.city.status ? { status: input.city.status } : {}),
    },
    stations: groupedStations,
    lines,
  };
}

/** 轻量 loader：只拉站点、线路与沿革（fetch cache 1 小时），不构建完整 bundle。 */
async function fetchMetroCrossCityCityIndex(
  city: MetroCitySummary,
  baseUrl?: string,
): Promise<MetroCrossCityCityIndex> {
  const fetchOptions = baseUrl ? { baseUrl } : {};
  const [stationsFile, linesFile, historyFile] = await Promise.all([
    fetchOpenMapFile(`city/${city.id}/data_stations.js`, fetchOptions),
    fetchOpenMapFile(`city/${city.id}/data_lines.js`, fetchOptions),
    fetchOpenMapFile(`city/${city.id}/data_opening_history.js`, fetchOptions),
  ]);
  if (!stationsFile.file || !linesFile.file) {
    throw new Error(`无法读取 CGo OpenMap 城市「${city.id}」的 data_stations/data_lines。`);
  }
  // 404 表示城市没有沿革；网络失败不能退回基础站型，否则历史老站会被误报为已开通。
  if (!historyFile.file && !historyFile.missing) {
    throw new Error(`无法读取 CGo OpenMap 城市「${city.id}」的 data_opening_history。`);
  }
  return buildMetroCrossCityCityIndexFromSources({
    city,
    stationsSource: stationsFile.file.text,
    linesSource: linesFile.file.text,
    openingHistorySource: historyFile.file?.text,
  });
}

function buildMetroCrossCityCityIndexFromDataset(
  dataset: MetroCityDataset,
): MetroCrossCityCityIndex {
  const stationIndexEntries: MetroCrossCityStationIndexEntry[] = dataset.stations.map((station) => {
    const lines: MetroCrossCityCandidateLine[] = [];
    const seenLineNames = new Set<string>();
    for (const lineId of station.lineIds) {
      const line = dataset.lineById.get(lineId);
      if (!line || seenLineNames.has(line.name)) continue;
      seenLineNames.add(line.name);
      lines.push({ name: line.name, ...(line.color ? { color: line.color } : {}) });
    }
    return {
      id: station.id,
      groupKey: station.id,
      name: primaryStationName(station),
      ...(station.en ? { enName: station.en } : {}),
      normalizedNames: station.normalizedNames,
      lines,
      opened: station.opened,
    };
  });
  return {
    city: {
      id: dataset.city.id,
      name: dataset.city.name,
      ...(dataset.city.status ? { status: dataset.city.status } : {}),
    },
    stations: stationIndexEntries,
    lines: dataset.lines.map((line) => {
      const firstStationId = line.stationIds[0];
      const lastStationId = line.stationIds[line.stationIds.length - 1];
      const firstStation = firstStationId ? dataset.stationById.get(firstStationId) : undefined;
      const lastStation = lastStationId ? dataset.stationById.get(lastStationId) : undefined;
      return {
        id: line.id,
        name: line.name,
        nameKey: line.nameKey,
        ...(line.color ? { color: line.color } : {}),
        ...(firstStation ? { firstStation: primaryStationName(firstStation) } : {}),
        ...(lastStation ? { lastStation: primaryStationName(lastStation) } : {}),
        opened: line.status !== 'unopened',
      };
    }),
  };
}

export interface BuildMetroCrossCityIndexOptions {
  cities: MetroCitySummary[];
  /** 轻量索引 loader（只拉站点/线路/沿革）；默认实现见 defaultMetroQueryDependencies。 */
  loadCityIndex: (city: MetroCitySummary) => Promise<MetroCrossCityCityIndex>;
  /** 并发加载城市数（默认 10）。 */
  concurrency?: number;
  /** 总 deadline（默认 8 秒），超时返回已完成部分。 */
  deadlineMs?: number;
  /** 单城加载超时（默认 2.5 秒），慢/坏城市快速跳过。 */
  cityTimeoutMs?: number;
  /** 首次 partial 后是否后台补齐剩余城市（默认 false；runMetroQuery 线上默认开启）。 */
  backgroundFill?: boolean;
  /** 索引缓存时长（默认 10 分钟）。 */
  cacheTtlMs?: number;
  /** 缓存键（默认 official；按数据源根隔离）。 */
  cacheKey?: string;
  /** 注入「当前时间」（离线测试用）。 */
  now?: () => number;
}

interface MetroCrossCityIndexStatus {
  state: MetroCrossCityIndexState;
  eligibleCityCount: number;
  pendingCityCount: number;
}

function getMetroCrossCityIndexState(
  cacheKey: string,
  cacheTtlMs: number,
  nowFn: () => number,
): MetroCrossCityIndexState {
  const existing = metroCrossCityIndexCache.get(cacheKey);
  if (existing && existing.expiresAt > nowFn()) return existing;
  const fresh: MetroCrossCityIndexState = {
    entries: new Map(),
    failedAt: new Map(),
    inFlight: new Map(),
    expiresAt: nowFn() + cacheTtlMs,
  };
  metroCrossCityIndexCache.set(cacheKey, fresh);
  return fresh;
}

/** 加载单个城市：用轻量 loader（只拉站点/线路/沿革），超时/失败都按「未完成」处理。 */
async function loadMetroCrossCityCity(
  city: MetroCitySummary,
  state: MetroCrossCityIndexState,
  options: BuildMetroCrossCityIndexOptions,
  remainingMs: number,
  nowFn: () => number,
): Promise<void> {
  const existing = state.inFlight.get(city.id);
  if (existing) {
    await existing;
    return;
  }
  const timeoutMs = Math.max(
    1,
    Math.min(remainingMs, options.cityTimeoutMs ?? METRO_CROSS_CITY_CITY_TIMEOUT_MS),
  );
  const task = (async (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<{ ok: false }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false }), timeoutMs);
    });
    try {
      const loaded = await Promise.race([
        options
          .loadCityIndex(city)
          .then((cityIndex) => ({ ok: true as const, cityIndex }))
          .catch(() => ({ ok: false as const })),
        timeout,
      ]);
      if (loaded.ok) {
        state.entries.set(city.id, loaded.cityIndex);
      } else {
        state.failedAt.set(city.id, nowFn());
      }
    } finally {
      if (timer) clearTimeout(timer);
      state.inFlight.delete(city.id);
    }
  })();
  state.inFlight.set(city.id, task);
  await task;
}

/** 用给定城市队列跑一轮并发加载（首次请求与后台补齐共用）。 */
async function runMetroCrossCityLoadQueue(
  state: MetroCrossCityIndexState,
  cities: MetroCitySummary[],
  options: BuildMetroCrossCityIndexOptions,
  deadline: number,
  nowFn: () => number,
  retryFailed = false,
): Promise<void> {
  const queue = cities.filter((city) => {
    if (state.entries.has(city.id)) return false;
    // 后台补齐时忽略本轮/此前的负缓存：第一次请求超时的城市要能被补上，避免长期 partial。
    if (retryFailed) return true;
    const failedAt = state.failedAt.get(city.id);
    return failedAt === undefined || nowFn() - failedAt >= METRO_CROSS_CITY_FAILED_RETRY_MS;
  });
  let cursor = 0;
  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? METRO_CROSS_CITY_CONCURRENCY, queue.length || 1),
  );
  const worker = async (): Promise<void> => {
    while (cursor < queue.length) {
      if (nowFn() >= deadline) return;
      const city = queue[cursor];
      cursor += 1;
      if (!city) return;
      const remaining = deadline - nowFn();
      if (remaining <= 0) return;
      await loadMetroCrossCityCity(city, state, options, remaining, nowFn);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

/**
 * 首次请求 partial 时在后台继续补齐剩余城市（不阻塞响应）。
 * 失败只保留在索引里（下次请求按负缓存跳过或过期重建），不会抛到业务链路。
 */
function scheduleMetroCrossCityBackgroundFill(
  state: MetroCrossCityIndexState,
  cities: MetroCitySummary[],
  options: BuildMetroCrossCityIndexOptions,
  nowFn: () => number,
): void {
  if (state.backgroundFill) return;
  const backgroundDeadline = nowFn() + METRO_CROSS_CITY_BACKGROUND_DEADLINE_MS;
  // 后台补齐用默认单城超时（不继承调用方为测试/压测注入的过小 cityTimeoutMs）。
  const backgroundOptions: BuildMetroCrossCityIndexOptions = {
    ...options,
    cityTimeoutMs: Math.max(options.cityTimeoutMs ?? 0, METRO_CROSS_CITY_CITY_TIMEOUT_MS),
  };
  state.backgroundFill = runMetroCrossCityLoadQueue(
    state,
    cities,
    backgroundOptions,
    backgroundDeadline,
    nowFn,
    true,
  )
    .catch(() => undefined)
    .finally(() => {
      state.backgroundFill = undefined;
    });
}

/** 等待当前索引的后台补齐任务完成（校验脚本用；没有任务时立即 resolve）。 */
export async function waitForMetroCrossCityBackgroundFill(cacheKey = 'official'): Promise<void> {
  const state = metroCrossCityIndexCache.get(cacheKey);
  if (!state?.backgroundFill) return;
  await state.backgroundFill;
}

async function ensureMetroCrossCityIndex(
  options: BuildMetroCrossCityIndexOptions,
): Promise<MetroCrossCityIndexStatus> {
  const nowFn = options.now ?? Date.now;
  const cacheKey = options.cacheKey ?? 'official';
  const state = getMetroCrossCityIndexState(
    cacheKey,
    options.cacheTtlMs ?? METRO_CROSS_CITY_CACHE_TTL_MS,
    nowFn,
  );
  const eligibleCities = options.cities.filter(isMetroCrossCitySearchableCity);
  const deadline = nowFn() + (options.deadlineMs ?? METRO_CROSS_CITY_DEADLINE_MS);
  await runMetroCrossCityLoadQueue(state, eligibleCities, options, deadline, nowFn);
  const pendingCityCount = eligibleCities.filter((city) => !state.entries.has(city.id)).length;
  if (pendingCityCount > 0 && options.backgroundFill) {
    scheduleMetroCrossCityBackgroundFill(state, eligibleCities, options, nowFn);
  }
  return { state, eligibleCityCount: eligibleCities.length, pendingCityCount };
}

type MetroCrossCityMatchStage = 'exact' | 'prefix' | 'contains';

const METRO_CROSS_CITY_MATCH_RANK: Record<MetroCrossCityMatchStage, number> = {
  exact: 0,
  prefix: 1,
  contains: 2,
};

function matchMetroCrossCityStationStage(
  station: MetroCrossCityStationIndexEntry,
  normalizedQuery: string,
  withoutSuffix: string,
): MetroCrossCityMatchStage | undefined {
  const names = station.normalizedNames;
  if (
    names.includes(normalizedQuery) ||
    (withoutSuffix.length > 0 && names.includes(withoutSuffix))
  ) {
    return 'exact';
  }
  if (names.some((name) => name.startsWith(normalizedQuery))) return 'prefix';
  if (names.some((name) => name.includes(normalizedQuery))) return 'contains';
  return undefined;
}

function matchMetroCrossCityLineStage(
  line: MetroCrossCityLineIndexEntry,
  rawLower: string,
  normalizedKey: string,
): MetroCrossCityMatchStage | undefined {
  if (line.id.toLowerCase() === rawLower || line.nameKey === normalizedKey) return 'exact';
  // 数字线路名（#1）只做精确匹配，避免「1号线」前缀命中「11号线」。
  if (normalizedKey.startsWith('#') || normalizedKey.length < 2) return undefined;
  if (line.nameKey.startsWith(normalizedKey)) return 'prefix';
  if (line.nameKey.includes(normalizedKey)) return 'contains';
  return undefined;
}

export interface SearchMetroAcrossCitiesInput {
  query: string;
  /** 城市目录（通常来自 listMetroCities / deps.listCities）。 */
  cities: MetroCitySummary[];
  /** 轻量索引 loader（生产路径：只拉站点/线路与可选沿革）。 */
  loadCityIndex?: (city: MetroCitySummary) => Promise<MetroCrossCityCityIndex>;
  /** 兼容旧注入/离线 fixture：无轻量 loader 时按全量 dataset 建索引（生产不走这里）。 */
  loadDataset?: (cityId: string) => Promise<MetroCityDataset>;
  /** `station=` 只查车站，`line=` 只查线路，`q=`（默认）两者都查。 */
  kind?: 'any' | 'station' | 'line';
  /** 最多返回候选数（上限 20）。 */
  limit?: number;
  concurrency?: number;
  deadlineMs?: number;
  cityTimeoutMs?: number;
  /** 首次 partial 后后台补齐（默认 false；runMetroQuery 默认开启）。 */
  backgroundFill?: boolean;
  cacheTtlMs?: number;
  cacheKey?: string;
  now?: () => number;
  source?: MetroSourceInfo;
}

/**
 * 跨城搜索：不带 city 时在 OpenMap 城市目录里按站名/线路名找候选。
 * 返回 `kind:'cross-city'`；同城同名车站合并，默认完整返回跨城候选；可显式传 limit。
 */
export async function searchMetroAcrossCities(
  input: SearchMetroAcrossCitiesInput,
): Promise<MetroCrossCityResponse> {
  const query = input.query.trim();
  const source = input.source ?? buildMetroSourceInfo();
  const emptyResponse = (): MetroCrossCityResponse => ({
    ok: true,
    kind: 'cross-city',
    query,
    candidates: [],
    total: 0,
    scannedCityCount: 0,
    partial: false,
    source,
    disclaimer: METRO_QUERY_DISCLAIMER,
  });
  if (!query) return emptyResponse();

  const datasetLoader = input.loadDataset;
  const loadCityIndex =
    input.loadCityIndex ??
    (datasetLoader
      ? async (city: MetroCitySummary) =>
          buildMetroCrossCityCityIndexFromDataset(await datasetLoader(city.id))
      : undefined);
  if (!loadCityIndex) {
    throw new Error('跨城搜索缺少 loadCityIndex / loadDataset 依赖。');
  }
  const { state, pendingCityCount } = await ensureMetroCrossCityIndex({
    cities: input.cities,
    loadCityIndex,
    ...(input.concurrency !== undefined ? { concurrency: input.concurrency } : {}),
    ...(input.deadlineMs !== undefined ? { deadlineMs: input.deadlineMs } : {}),
    ...(input.cityTimeoutMs !== undefined ? { cityTimeoutMs: input.cityTimeoutMs } : {}),
    ...(input.backgroundFill !== undefined ? { backgroundFill: input.backgroundFill } : {}),
    ...(input.cacheTtlMs !== undefined ? { cacheTtlMs: input.cacheTtlMs } : {}),
    ...(input.cacheKey !== undefined ? { cacheKey: input.cacheKey } : {}),
    ...(input.now ? { now: input.now } : {}),
  });

  const wantStations = input.kind !== 'line';
  const wantLines = input.kind !== 'station';
  const normalizedQuery = normalizeMetroStationName(query);
  const withoutSuffix = normalizedQuery.replace(/站$/u, '');
  const lineKey = normalizeMetroLineName(query);
  const rawLower = query.normalize('NFKC').trim().toLowerCase();
  const candidates: MetroCrossCityCandidate[] = [];

  for (const entry of state.entries.values()) {
    if (wantStations) {
      // 同城同名站合并：同一城市同名站只出一条 candidate，lines 并集。
      const merged = new Map<string, MetroCrossCityCandidate>();
      for (const station of entry.stations) {
        const stage = matchMetroCrossCityStationStage(station, normalizedQuery, withoutSuffix);
        if (!stage) continue;
        const groupKey =
          station.groupKey ?? station.normalizedNames[0] ?? normalizeMetroStationName(station.name);
        const existing = merged.get(groupKey);
        if (existing) {
          for (const line of station.lines) {
            if (!existing.lines?.some((item) => item.name === line.name)) {
              existing.lines = [...(existing.lines ?? []), line];
            }
          }
          existing.opened = existing.opened === true || station.opened;
          if (!existing.enName && station.enName) existing.enName = station.enName;
          if (METRO_CROSS_CITY_MATCH_RANK[stage] < METRO_CROSS_CITY_MATCH_RANK[existing.match]) {
            existing.match = stage;
          }
          continue;
        }
        merged.set(groupKey, {
          city: entry.city,
          type: 'station',
          id: station.id,
          name: station.name,
          ...(station.enName ? { enName: station.enName } : {}),
          lines: station.lines.map((line) => ({ ...line })),
          opened: station.opened,
          match: stage,
        });
      }
      candidates.push(...merged.values());
    }
    if (wantLines) {
      for (const line of entry.lines) {
        const stage = matchMetroCrossCityLineStage(line, rawLower, lineKey);
        if (!stage) continue;
        candidates.push({
          city: entry.city,
          type: 'line',
          id: line.id,
          name: line.name,
          ...(line.color ? { color: line.color } : {}),
          opened: line.opened,
          match: stage,
        });
      }
    }
  }

  const cityStatusRank = (status: string | undefined): number => {
    if (!status || status === 'active') return 0;
    if (status === 'updating') return 1;
    if (status === 'demo') return 2;
    return 3;
  };
  candidates.sort((left, right) => {
    return (
      METRO_CROSS_CITY_MATCH_RANK[left.match] - METRO_CROSS_CITY_MATCH_RANK[right.match] ||
      (left.type === 'station' ? 0 : 1) - (right.type === 'station' ? 0 : 1) ||
      Number(right.opened === true) - Number(left.opened === true) ||
      cityStatusRank(left.city.status) - cityStatusRank(right.city.status) ||
      left.city.name.localeCompare(right.city.name, 'zh-CN') ||
      left.name.localeCompare(right.name, 'zh-CN') ||
      left.id.localeCompare(right.id)
    );
  });

  const limit =
    input.limit === undefined || !Number.isFinite(input.limit)
      ? candidates.length
      : Math.max(1, Math.floor(input.limit));
  return {
    ok: true,
    kind: 'cross-city',
    query,
    candidates: candidates.slice(0, limit),
    total: candidates.length,
    scannedCityCount: state.entries.size,
    partial: pendingCityCount > 0,
    ...(pendingCityCount > 0 ? { pendingCityCount } : {}),
    source,
    disclaimer: METRO_QUERY_DISCLAIMER,
  };
}

// ---------------------------------------------------------------------------
// 参数校验 + 城市解析 + 统一入口
// ---------------------------------------------------------------------------

export interface ParsedMetroQueryParams {
  ok: true;
  params: MetroQueryRequest;
}

export interface ParseMetroQueryParamsError {
  ok: false;
  error: MetroQueryErrorResponse;
}

const METRO_QUERY_PARAM_NAMES = ['city', 'station', 'line', 'q'] as const;

/**
 * 校验 `/api/metro/query` 的查询串：长度上限、控制字符、`station/line/q` 互斥。
 * 空 `city` 视为未提供（便于机器人占位）；空 `station/line/q` 视为非法请求。
 * 不带 `city` 时保留 `station`/`line`/`q`（后续走跨城搜索）；四者都没有则是城市列表。
 */
export function parseMetroQuerySearchParams(
  searchParams: URLSearchParams,
): ParsedMetroQueryParams | ParseMetroQueryParamsError {
  const params: MetroQueryRequest = {};
  for (const name of METRO_QUERY_PARAM_NAMES) {
    const raw = searchParams.get(name);
    if (raw === null) continue;
    const value = raw.normalize('NFKC').trim();
    if (!value) {
      if (name === 'city') continue;
      return {
        ok: false,
        error: {
          ok: false,
          error: 'invalid_request',
          message: `参数 ${name} 不能为空。`,
        },
      };
    }
    if (value.length > METRO_QUERY_MAX_PARAM_LENGTH) {
      return {
        ok: false,
        error: {
          ok: false,
          error: 'invalid_request',
          message: `参数 ${name} 过长（最多 ${METRO_QUERY_MAX_PARAM_LENGTH} 个字符）。`,
        },
      };
    }
    if (/[\u0000-\u001f\u007f]/u.test(value) || /[<>]/u.test(value)) {
      return {
        ok: false,
        error: {
          ok: false,
          error: 'invalid_request',
          message: `参数 ${name} 包含非法字符。`,
        },
      };
    }
    params[name] = value;
  }
  const queryKeys = (['station', 'line', 'q'] as const).filter((name) => params[name]);
  if (queryKeys.length > 1) {
    return {
      ok: false,
      error: {
        ok: false,
        error: 'invalid_request',
        message: 'station、line、q 三个参数只能同时使用一个。',
      },
    };
  }
  return { ok: true, params };
}

export interface MetroQueryDependencies {
  listCities: () => Promise<MetroCitySummary[]>;
  loadDataset: (cityId: string) => Promise<MetroCityDataset>;
  /**
   * 跨城轻量索引 loader：只拉站点、线路与可选沿革文件。
   * 缺省时跨城搜索退回全量 dataset（仅兼容旧注入/测试；生产默认走轻量 loader）。
   */
  loadCityIndex?: (city: MetroCitySummary) => Promise<MetroCrossCityCityIndex>;
}

/** 跨城搜索（无 city 参数）的可调参数；默认值面向线上，离线测试可注入小 deadline / now。 */
export interface MetroCrossCityOptions {
  /** 显式限制返回候选数；默认返回全部候选。 */
  maxCandidates?: number;
  /** 并发加载城市数（默认 10，可调 8–10）。 */
  concurrency?: number;
  /** 单次搜索总 deadline 毫秒（默认 8000）；超时返回已完成部分并标 partial。 */
  deadlineMs?: number;
  /** 单城加载超时毫秒（默认 2500），慢/坏城市快速跳过。 */
  cityTimeoutMs?: number;
  /** 首次 partial 后是否后台补齐剩余城市（默认 true，不阻塞响应）。 */
  backgroundFill?: boolean;
  /** 索引缓存时长毫秒（默认 10 分钟）。 */
  cacheTtlMs?: number;
  /** 缓存键覆盖（默认 official / base:<root>；离线测试用于隔离不同 fixture 的索引）。 */
  cacheKey?: string;
  /** 注入「当前时间」（离线测试用于缓存过期 / deadline 判定）。 */
  now?: () => number;
}

export interface RunMetroQueryOptions {
  /** 覆盖数据源根地址（管理员本地联调）；不传走官方源/镜像。 */
  baseUrl?: string;
  /** 注入依赖（离线校验脚本用）。提供后忽略 `baseUrl`。 */
  deps?: MetroQueryDependencies;
  /** 无 city 的跨城搜索参数（并发/deadline/缓存；默认 10/8s/10min）。 */
  crossCity?: MetroCrossCityOptions;
}

/** 列出 OpenMap 城市目录（带 `available` 字段，保持与物料接口一致）。 */
export async function listMetroCities(
  options: {
    baseUrl?: string;
  } = {},
): Promise<MetroCitySummary[]> {
  const cities = await listOpenMapCities(
    options.baseUrl ? { baseUrl: options.baseUrl } : undefined,
  );
  return cities.map((city) => ({
    id: city.id,
    name: city.name,
    ...(city.status ? { status: city.status } : {}),
    ...(typeof city.stationCount === 'number' ? { stationCount: city.stationCount } : {}),
    ...(city.themeColor ? { themeColor: city.themeColor } : {}),
    available: city.available,
  }));
}

function defaultMetroQueryDependencies(options: RunMetroQueryOptions): MetroQueryDependencies {
  const baseUrl = options.baseUrl;
  return {
    listCities: () => listMetroCities(baseUrl ? { baseUrl } : {}),
    loadDataset: (cityId) => loadMetroCityDataset(cityId, baseUrl ? { baseUrl } : {}),
    // 跨城索引读取站点/线路/沿革；不要走 loadMetroCityDataset（它会拉 exits/facilities 等）。
    loadCityIndex: (city) => fetchMetroCrossCityCityIndex(city, baseUrl),
  };
}

/**
 * 统一入口：城市列表 / 城市概览 / 车站 / 线路 / 模糊搜索 / 跨城搜索。
 *
 * - 四个城市/查询参数都没有 → 返回可用城市列表；
 * - 只有 `city` → 城市概览（线路清单 + 站数）；
 * - 带 `city` 时：`station` / `line` / `q` 三选一 → 对应查询；
 * - **不带 `city` 但带 `station`/`line`/`q` → 跨城搜索**（`kind:'cross-city'`）：只拉
 *   站点/线路/沿革建轻量索引、并发 10、总 deadline 8 秒、10 分钟缓存；
 *   超时返回已完成部分并标 `partial:true`（后台继续补齐，不阻塞响应）；
 *   同一城市同名站合并、跨城同名返回全部候选，由机器人决定是否歧义。
 */
export async function runMetroQuery(
  request: MetroQueryRequest,
  options: RunMetroQueryOptions = {},
): Promise<MetroQueryResponse> {
  const deps = options.deps ?? defaultMetroQueryDependencies(options);
  const hasQuery = Boolean(request.station || request.line || request.q);

  if (!request.city && !hasQuery) {
    try {
      const cities = await deps.listCities();
      return {
        ok: true,
        kind: 'cities',
        cities,
        count: cities.length,
        source: buildMetroSourceInfo(),
        disclaimer: METRO_QUERY_DISCLAIMER,
      };
    } catch (error) {
      return {
        ok: false,
        error: 'city_unavailable',
        message: `CGo OpenMap 城市目录暂时不可用：${describeError(error)}`,
      };
    }
  }

  let cities: MetroCitySummary[];
  try {
    cities = await deps.listCities();
  } catch (error) {
    return {
      ok: false,
      error: 'city_unavailable',
      message: `CGo OpenMap 城市目录暂时不可用：${describeError(error)}`,
    };
  }

  // 不带 city 的查询 → 跨城搜索：唯一匹配由调用方直接选取，多城市同名时返回候选。
  if (!request.city) {
    const queryKind = request.station ? 'station' : request.line ? 'line' : 'any';
    const query = request.station ?? request.line ?? request.q ?? '';
    const crossCity = options.crossCity;
    return searchMetroAcrossCities({
      query,
      cities,
      ...(deps.loadCityIndex ? { loadCityIndex: deps.loadCityIndex } : {}),
      loadDataset: deps.loadDataset,
      kind: queryKind,
      ...(crossCity?.maxCandidates !== undefined ? { limit: crossCity.maxCandidates } : {}),
      ...(crossCity?.concurrency !== undefined ? { concurrency: crossCity.concurrency } : {}),
      ...(crossCity?.deadlineMs !== undefined ? { deadlineMs: crossCity.deadlineMs } : {}),
      ...(crossCity?.cityTimeoutMs !== undefined ? { cityTimeoutMs: crossCity.cityTimeoutMs } : {}),
      ...(crossCity?.cacheTtlMs !== undefined ? { cacheTtlMs: crossCity.cacheTtlMs } : {}),
      ...(crossCity?.now ? { now: crossCity.now } : {}),
      // 线上默认 partial 后后台补齐，避免「每次只多扫几个城市」长期不完整。
      backgroundFill: crossCity?.backgroundFill ?? true,
      cacheKey: crossCity?.cacheKey ?? (options.baseUrl ? `base:${options.baseUrl}` : 'official'),
      source: buildMetroSourceInfo(),
    });
  }

  const cityResolution = resolveMetroCityRequest(request.city, cities);
  if (!cityResolution.ok) return cityResolution.response;
  const city = cityResolution.city;

  let dataset: MetroCityDataset;
  try {
    dataset = await deps.loadDataset(city.id);
  } catch (error) {
    const message = describeError(error);
    return {
      ok: false,
      error: message.includes('没有城市') ? 'city_not_found' : 'city_unavailable',
      message: `无法加载 CGo OpenMap 城市「${city.name}」的地铁数据：${message}`,
      cities,
      source: buildMetroSourceInfo(),
    };
  }

  if (request.station) return queryMetroStation(dataset, request.station);
  if (request.line) return queryMetroLine(dataset, request.line);
  if (request.q) return searchMetro(dataset, request.q);
  return buildMetroCityOverview(dataset);
}

type CityResolution =
  { ok: true; city: MetroCitySummary } | { ok: false; response: MetroQueryErrorResponse };

function resolveMetroCityRequest(rawCity: string, cities: MetroCitySummary[]): CityResolution {
  const raw = rawCity.trim();
  const lowered = raw.toLowerCase();
  const normalized = normalizeMetroCityName(raw);
  const exact = cities.filter(
    (city) => city.id.toLowerCase() === lowered || normalizeMetroCityName(city.name) === normalized,
  );
  if (exact.length === 1) return { ok: true, city: exact[0]! };
  if (exact.length > 1) {
    return {
      ok: false,
      response: {
        ok: false,
        error: 'ambiguous',
        message: `城市「${raw}」匹配到多个 OpenMap 城市，请改用城市 id：${exact
          .map((city) => `${city.name}（${city.id}）`)
          .join('、')}。`,
        cities: exact,
        source: buildMetroSourceInfo(),
      },
    };
  }
  const fuzzy =
    normalized.length >= 2
      ? cities.filter((city) => {
          const name = normalizeMetroCityName(city.name);
          return name.includes(normalized) || normalized.includes(name);
        })
      : [];
  if (fuzzy.length === 1) return { ok: true, city: fuzzy[0]! };
  if (fuzzy.length > 1) {
    return {
      ok: false,
      response: {
        ok: false,
        error: 'ambiguous',
        message: `城市「${raw}」匹配到多个 OpenMap 城市，请改用城市 id：${fuzzy
          .map((city) => `${city.name}（${city.id}）`)
          .join('、')}。`,
        cities: fuzzy,
        source: buildMetroSourceInfo(),
      },
    };
  }
  return {
    ok: false,
    response: {
      ok: false,
      error: 'city_not_found',
      message: `CGo OpenMap 城市目录里没有「${raw}」。可用城市：${cities
        .slice(0, 12)
        .map((city) => `${city.name}（${city.id}）`)
        .join('、')}${cities.length > 12 ? ' 等' : ''}。`,
      cities,
      source: buildMetroSourceInfo(),
    },
  };
}

function normalizeMetroCityName(value: string): string {
  return value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, '')
    .replace(/(?:城市轨道交通|轨道交通|地铁|市)$/u, '');
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readStringList(value: readonly unknown[]): string[] {
  return value.flatMap((item) => {
    const text = readString(item);
    return text ? [text] : [];
  });
}

function normalizeHexColor(value: unknown): string | undefined {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/iu.test(value.trim())
    ? value.trim().toUpperCase()
    : undefined;
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
