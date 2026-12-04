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
  '数据来源：CGo OpenMap（AGPL-3.0 / ODbL）。OpenMap 只收录线网拓扑（线路、车站、出入口、运营单位），不含时刻表、班次、首末班时间、票价与实时运营状态；直通/共线运行关系不在 OpenMap 字段中，以车内报站和当地官方信息为准。';

/** 非白名单线路统一附带的直通/共线降级文案（机器人与网页问一问都会再说一次，慎重复制）。 */
export const METRO_GENERIC_THROUGH_NOTE =
  '若列车为直通/共线运行，线路归属以车内报站和当地官方信息为准。';

/** 参数长度上限（站名/线路名/关键字；城市 id 也按此校验）。 */
export const METRO_QUERY_MAX_PARAM_LENGTH = 40;

/** 候选列表最多返回条数（歧义/模糊搜索）。 */
export const METRO_QUERY_MAX_CANDIDATES = 10;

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
  isForeign: boolean;
  /** foreign 线路的来源城市 id。 */
  foreignFrom?: string;
  status: MetroLineStatus;
  stationIds: string[];
  stationCount: number;
  unopenedStationCount: number;
  ways: Array<{ key: string; name: string; stationIds: string[] }>;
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
    if (source.isPointOnly) continue;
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
    if (!raw) return undefined;
    const names = uniqueStrings(
      [raw.cn, raw.en, raw.mn].filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      ),
    ).slice(0, 8);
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

  const notes = [...dataStatus.degradedInputs];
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

  return {
    city: {
      id: input.city.id,
      name: input.city.name,
      ...(input.city.status ? { status: input.city.status } : {}),
      ...(input.city.themeColor ? { themeColor: input.city.themeColor } : {}),
    },
    stations: [...stationEntries.values()],
    stationById: stationEntries,
    lines,
    foreignLines,
    lineById,
    foreignLineById,
    exitsByStationId,
    hasExitData: input.bundle.dataFiles.exits,
    hasWayOnlyLines,
    source: buildMetroSourceInfo({
      sourceUrl: input.bundle.sourceUrl,
      fetchedAt: input.bundle.fetchedAt,
    }),
    notes,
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
 * `fetchOpenMapFile` 拉原始 `data_stations.js` / `data_lines.js`（同样带 1 小时
 * Next data cache）；结果再按「数据源根 + 城市」进程内缓存 1 小时。
 */
export async function loadMetroCityDataset(
  cityIdInput: string,
  options: LoadMetroCityDatasetOptions = {},
): Promise<MetroCityDataset> {
  const cityId = cityIdInput.trim().toLowerCase();
  if (!cityId) throw new Error('城市标识不能为空。');
  const cacheKey = `${options.baseUrl ?? 'official'}::${cityId}`;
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
  const [bundle, stationsFile, linesFile] = await Promise.all([
    loadOpenMapCityBundle(cityId, sourceOptions),
    fetchOpenMapFile(`city/${cityId}/data_stations.js`, fetchOptions),
    fetchOpenMapFile(`city/${cityId}/data_lines.js`, fetchOptions),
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
    bundle,
  });
  if (!options.now) {
    metroDatasetCache.set(cacheKey, {
      expiresAt: Date.now() + METRO_DATASET_CACHE_TTL_MS,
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
    note: '上海地铁 11 号线与苏州轨道交通 11 号线在花桥站双向换乘对接，不是同一条线路直通运行；OpenMap 中的跨城线路（foreign）只作示意，不计入本城线路统计，实际换乘以两地运营方公告为准。',
    source: '沪苏两地地铁 11 号线花桥站换乘对接',
    sourceUrl: 'https://zh.wikipedia.org/wiki/苏州轨道交通11号线',
  },
  {
    id: 'suzhou-shanghai-line11-transfer',
    cityId: 'suzhou',
    kind: 'cross-city-transfer',
    lineIds: ['L11', 'SH11'],
    lineNames: ['11号线', '上海地铁11号线'],
    relatedLines: ['苏州轨道交通11号线', '上海地铁11号线'],
    stationNames: ['花桥'],
    note: '苏州轨道交通 11 号线与上海地铁 11 号线在花桥站双向换乘对接，不是同一条线路直通运行；OpenMap 中的跨城线路（foreign）只作示意，不计入本城线路统计，实际换乘以两地运营方公告为准。',
    source: '沪苏两地地铁 11 号线花桥站换乘对接',
    sourceUrl: 'https://zh.wikipedia.org/wiki/苏州轨道交通11号线',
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
}

export interface MetroStationInfo {
  id: string;
  name: string;
  enName?: string;
  mn?: string;
  opened: boolean;
  status: 'open' | 'unopened';
  lines: MetroStationLineInfo[];
  isTransfer: boolean;
  /** 换乘线路名（仅换乘站非空；与 `lines` 同口径，含跨城示意线路）。 */
  transfer: string[];
  exits: MetroStationExitInfo[];
  /** 城市是否提供出入口数据（false = 没有数据，不等于没有出口）。 */
  exitsAvailable: boolean;
  accessible: boolean;
  /** 无障碍信息是否可判定（需要城市有出入口数据且本站有出口记录）。 */
  accessibilityKnown: boolean;
  operators: string[];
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
  | MetroSearchResponse;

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
  return stationLines(dataset, station).filter((line) => line.status !== 'unopened');
}

function buildStationExitInfos(
  exits: readonly MaterialTransitStationExit[],
): MetroStationExitInfo[] {
  return exits.map((exit) => ({
    code: exit.code,
    ...(exit.description ? { description: exit.description } : {}),
    ...(exit.landmarks?.length ? { landmarks: exit.landmarks } : {}),
    ...(exit.orientation ? { orientation: exit.orientation } : {}),
    ...(exit.status ? { status: exit.status } : {}),
    accessible: exit.hasAccessibleElevator === true,
  }));
}

function buildStationInfo(dataset: MetroCityDataset, station: MetroStationEntry): MetroStationInfo {
  const lines = stationLines(dataset, station);
  const lineInfos = lines.map(lineInfoForStation);
  const operatingLines = lines.filter((line) => line.status !== 'unopened');
  const isTransfer = operatingLines.length >= 2;
  const exits = dataset.exitsByStationId.get(station.id) ?? [];
  const exitInfos = buildStationExitInfos(exits);
  const operators = uniqueStrings(lines.map((line) => line.company ?? ''));
  const noteParts: string[] = [];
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
  if (!dataset.exitsByStationId.has(station.id)) {
    noteParts.push(
      dataset.hasExitData
        ? 'OpenMap 未收录本站出入口。'
        : '该城市没有出入口数据（OpenMap data_exits.js 缺失）。',
    );
  }
  return {
    id: station.id,
    name: primaryStationName(station),
    ...(station.en ? { enName: station.en } : {}),
    ...(station.mn ? { mn: station.mn } : {}),
    opened: station.opened,
    status: station.opened ? 'open' : 'unopened',
    lines: lineInfos,
    isTransfer,
    transfer: isTransfer ? operatingLines.map((line) => line.name) : [],
    exits: exitInfos,
    exitsAvailable: dataset.exitsByStationId.has(station.id),
    accessible: exitInfos.some((exit) => exit.accessible),
    accessibilityKnown: dataset.hasExitData && dataset.exitsByStationId.has(station.id),
    operators,
    ...(noteParts.length ? { note: noteParts.join('\n') } : {}),
  };
}

function stationIsTransfer(dataset: MetroCityDataset, station: MetroStationEntry): boolean {
  return operatingStationLines(dataset, station).length >= 2;
}

function buildLineStationInfo(dataset: MetroCityDataset, stationId: string): MetroLineStationInfo {
  const station = dataset.stationById.get(stationId);
  return {
    id: stationId,
    name: station ? primaryStationName(station) : stationId,
    opened: station?.opened ?? false,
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
  return {
    id: line.id,
    name: line.name,
    ...(line.color ? { color: line.color } : {}),
    ...(line.company ? { operator: line.company } : {}),
    status: line.status,
    opened: line.status === 'open',
    isLoop: line.isLoop,
    stationCount: stations.length,
    unopenedStationCount: line.unopenedStationCount,
    firstStation: firstWay?.firstStation ?? stations[0]?.name ?? '',
    lastStation: firstWay?.lastStation ?? stations[stations.length - 1]?.name ?? '',
    terminals,
    ways,
    stations,
    transferStations: stations.filter((station) => station.transfer).map((station) => station.name),
    unopenedSections: uniqueStrings(unopenedSections),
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
}

export interface RunMetroQueryOptions {
  /** 覆盖数据源根地址（管理员本地联调）；不传走官方源/镜像。 */
  baseUrl?: string;
  /** 注入依赖（离线校验脚本用）。提供后忽略 `baseUrl`。 */
  deps?: MetroQueryDependencies;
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
  };
}

/**
 * 统一入口：城市列表 / 城市概览 / 车站 / 线路 / 模糊搜索。
 *
 * - 四个城市/查询参数都没有 → 返回可用城市列表；
 * - 只有 `city` → 城市概览（线路清单 + 站数）；
 * - `station` / `line` / `q` 三选一 → 对应查询；
 * - 未传 city 但目录里只有一个城市 → 自动使用；多个城市要求补 `city`。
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

function resolveMetroCityRequest(
  rawCity: string | undefined,
  cities: MetroCitySummary[],
): CityResolution {
  if (!rawCity) {
    if (cities.length === 1) return { ok: true, city: cities[0]! };
    const examples = cities.slice(0, 8).map((city) => `${city.name}（${city.id}）`);
    return {
      ok: false,
      response: {
        ok: false,
        error: 'invalid_request',
        message: `请用 city 参数指定城市，例如 city=shenyang（沈阳）。可用城市：${examples.join('、')}${cities.length > 8 ? ' 等' : ''}。`,
        cities,
        source: buildMetroSourceInfo(),
      },
    };
  }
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
