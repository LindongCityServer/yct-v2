import type {
  MaterialTransitNetworkEdge,
  MaterialTransitNetworkNode,
  MaterialTransitNetworkPathKind,
  MaterialTransitNetworkSnapshot,
} from '@yct/contracts';
import type { OpenMapCityStatusModel } from './openmap-opening-schedule';
import { parseJsAssignmentLiteral, parseJsLiteral } from './js-literal';

/**
 * CGo OpenMap 城市数据的解析与「RMP 风格快照」投影。
 *
 * 两种来源共用同一套投影：
 * 1. **工程 JSON**（OpenMap Editor「导出工程 JSON」，`version/canvas/nodes/segments/lines`）；
 * 2. **官方城市目录**（`city/<id>/data_stations.js` + `data_lines.js`，仓库/官网直接可读）。
 *
 * 投影目标仍是 `MaterialTransitNetworkSnapshot`（format: 'openmap'），
 * 这样物料工作台、线路图、导视牌所有消费方无需为 OpenMap 单独写一套渲染。
 *
 * v1 的取舍（导入摘要里要如实告诉用户）：
 * - 只保留站点坐标、站名、线路名/颜色、站序与拓扑；
 * - 折点、圆角、并行偏移、水域、图例、题字不进入快照；
 * - `type: "no"`（暂缓开通）的车站不进入 `nodes/edges`（已开通视图），
 *   但仍会收集进 `unopenedTopology` 的完整拓扑，供为未开通线路/车站制作物料；
 * - 折点退化为直线（`pathKind: 'unknown'`），线路图仍可用，但与原图形态有差异。
 */
export const OPENMAP_TRANSIT_NETWORK_CURRENT_VERSION = 1;
export const OPENMAP_TRANSIT_NETWORK_MAX_FILE_SIZE = 5 * 1024 * 1024;
const OPENMAP_MAX_NODES = 2_000;
const OPENMAP_MAX_EDGES = 4_000;

interface OpenMapProjectFile {
  version?: unknown;
  nodes?: unknown;
  segments?: unknown;
  lines?: unknown;
}

export interface OpenMapStationRecord {
  /** 源数据里的车站键，如 OpenMap 的 `M101` / 城市数据的 `0101`。 */
  id: string;
  type?: string;
  x: number;
  y: number;
  cn?: string;
  en?: string;
  /** 传统蒙古文站名（呼和浩特等城市才有；胡都木文，竖排）。 */
  mn?: string;
  /** 数据源提供的旧名/别名；用于查询匹配，展示仍以现行站名为准。 */
  aliases?: string[];
}

export interface OpenMapLineRecord {
  id: string;
  name?: string;
  color?: string;
  company?: string;
  stationIds: string[];
  isLoop?: boolean;
  hasBranch?: boolean;
  /**
   * 装饰性线路标记：`isPointOnly: true` 的线路（如沈阳/大连的 `Rwy` 中国铁路）
   * 只是国铁徽标散点，没有区间拓扑意义，城市快照投影时整条跳过。
   */
  isPointOnly?: boolean;
}

interface OpenMapSegmentRecord {
  id?: string;
  lineId: string;
  points: Array<{ x: number; y: number; nid?: string }>;
}

export interface OpenMapCityRegistryEntry {
  id: string;
  name: string;
  status?: string;
  timezone?: string;
  lang?: string;
  themeColor?: string;
  themeColorDark?: string;
  stationCount?: number;
  officialMapUrl?: string;
  folder?: string;
  /**
   * 城市自定义图标 SVG（`svglogo`）。CGo OpenMap 约定：优先使用 CGoUI 内置官方图标并设
   * `svglogo: null`，CGoUI 未收录时才填自定义 SVG；因此这里只在非空字符串时提供，
   * 作为 CGoUI 图标缺失时的运营单位 logo 兜底。
   */
  svgLogo?: string;
  maintainers?: Array<{ name?: string; role?: string; github?: string }>;
}

/** 判断一段 JSON 是否是 OpenMap 工程文件（用于上传时嗅探格式）。 */
export function isOpenMapProjectSource(source: string): boolean {
  try {
    const parsed = JSON.parse(source) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const candidate = parsed as OpenMapProjectFile;
    return (
      Array.isArray(candidate.lines) &&
      Boolean(candidate.nodes) &&
      typeof candidate.nodes === 'object' &&
      !Array.isArray(candidate.nodes) &&
      !('graph' in candidate)
    );
  } catch {
    return false;
  }
}

/** 上传文件格式嗅探：RMP（graph 结构）/ OpenMap 工程（nodes + lines）。 */
export function sniffTransitNetworkProjectFormat(source: string): 'rmp' | 'openmap' | undefined {
  try {
    const parsed = JSON.parse(source) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    if ('graph' in (parsed as Record<string, unknown>)) return 'rmp';
    if (isOpenMapProjectSource(source)) return 'openmap';
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * 解析 OpenMap Editor 导出的工程 JSON。
 * 与 RMP 一样走客户端解析，失败时给出「哪一类字段不对」的可读提示。
 */
export function parseOpenMapProjectSource(source: string): MaterialTransitNetworkSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Error('所选文件不是有效的 JSON。');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('OpenMap 工程必须是 JSON 对象。');
  }
  const project = parsed as OpenMapProjectFile;
  const version = readFinitePositiveInteger(project.version);
  if (version === undefined) {
    throw new Error('文件缺少有效的 OpenMap 工程版本。');
  }
  if (version > OPENMAP_TRANSIT_NETWORK_CURRENT_VERSION) {
    throw new Error(
      `该工程使用 OpenMap v${version}，当前仅支持至 v${OPENMAP_TRANSIT_NETWORK_CURRENT_VERSION}。`,
    );
  }
  const nodes = project.nodes;
  if (!nodes || typeof nodes !== 'object' || Array.isArray(nodes)) {
    throw new Error('文件缺少 OpenMap 工程的车站数据（nodes）。');
  }
  if (!Array.isArray(project.lines)) {
    throw new Error('文件缺少 OpenMap 工程的线路数据（lines）。');
  }
  const stations = parseProjectStations(nodes as Record<string, unknown>);
  const lines = parseProjectLines(project.lines);
  const segments = Array.isArray(project.segments) ? parseProjectSegments(project.segments) : [];
  const snapshot = buildOpenMapSnapshot({ stations, lines, segments });
  if (!snapshot) {
    throw new Error('OpenMap 工程里没有可用于物料的「车站 + 线路」拓扑。');
  }
  return snapshot;
}

/** 解析 `city/data.js` 里的城市注册表。 */
export function parseOpenMapCityRegistry(source: string): OpenMapCityRegistryEntry[] {
  const literal = parseJsAssignmentLiteral(source, 'CITY_REGISTRY');
  if (!literal || typeof literal !== 'object' || Array.isArray(literal)) {
    throw new Error('无法解析 CGo OpenMap 城市注册表。');
  }
  const entries: OpenMapCityRegistryEntry[] = [];
  for (const [key, value] of Object.entries(literal)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    const id = typeof record.id === 'string' && record.id ? record.id : key;
    const name = typeof record.name === 'string' && record.name ? record.name : id;
    entries.push({
      id,
      name,
      status: typeof record.status === 'string' ? record.status : undefined,
      timezone: typeof record.timezone === 'string' ? record.timezone : undefined,
      lang: typeof record.lang === 'string' ? record.lang : undefined,
      themeColor: typeof record.themeColor === 'string' ? record.themeColor : undefined,
      themeColorDark: typeof record.themeColorDark === 'string' ? record.themeColorDark : undefined,
      stationCount:
        typeof record.stationCount === 'number' && Number.isFinite(record.stationCount)
          ? record.stationCount
          : undefined,
      officialMapUrl: typeof record.officialMapUrl === 'string' ? record.officialMapUrl : undefined,
      folder: typeof record.folder === 'string' ? record.folder : undefined,
      svgLogo:
        typeof record.svglogo === 'string' && record.svglogo.trim()
          ? record.svglogo.trim()
          : undefined,
      maintainers: Array.isArray(record.maintainers)
        ? record.maintainers.flatMap((maintainer) =>
            maintainer && typeof maintainer === 'object' && !Array.isArray(maintainer)
              ? [
                  {
                    name:
                      typeof (maintainer as Record<string, unknown>).name === 'string'
                        ? ((maintainer as Record<string, unknown>).name as string)
                        : undefined,
                    role:
                      typeof (maintainer as Record<string, unknown>).role === 'string'
                        ? ((maintainer as Record<string, unknown>).role as string)
                        : undefined,
                    github:
                      typeof (maintainer as Record<string, unknown>).github === 'string'
                        ? ((maintainer as Record<string, unknown>).github as string)
                        : undefined,
                  },
                ]
              : [],
          )
        : undefined,
    });
  }
  return entries.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
}

/** 解析 `city/<id>/data_stations.js`。 */
export function parseOpenMapCityStations(source: string): OpenMapStationRecord[] {
  const literal = parseJsAssignmentLiteral(source, 'stationsData');
  if (!literal || typeof literal !== 'object' || Array.isArray(literal)) {
    throw new Error('无法解析该城市的 OpenMap 车站数据（stationsData）。');
  }
  return parseProjectStations(literal as Record<string, unknown>);
}

/** 解析 `city/<id>/data_lines.js`。 */
export function parseOpenMapCityLines(source: string): OpenMapLineRecord[] {
  const literal = parseJsAssignmentLiteral(source, 'linesData');
  if (!Array.isArray(literal)) {
    throw new Error('无法解析该城市的 OpenMap 线路数据（linesData）。');
  }
  return parseProjectLines(literal);
}

/**
 * 用官方城市目录（stations + lines）构建快照。
 * 返回 `undefined` 表示数据不足以生成线网（例如只有一条没有站序的线路）。
 */
export function buildOpenMapSnapshot(input: {
  stations: OpenMapStationRecord[];
  lines: OpenMapLineRecord[];
  segments?: OpenMapSegmentRecord[];
}): MaterialTransitNetworkSnapshot | undefined {
  return buildOpenMapSnapshotInternal(input)?.snapshot;
}

export interface OpenMapSnapshotBuildResult {
  snapshot: MaterialTransitNetworkSnapshot;
  /** 线路键 → 运营单位（`data_lines.js` 的 company；工程 JSON 没有该字段）。 */
  lineCompanies: Array<{ lineKey: string; company?: string }>;
  /** 线路键 → 展示名（工程 JSON 的 line.name）。 */
  lineNames: Array<{ lineKey: string; name: string }>;
  /** 因为暂缓开通/缺站名被跳过的车站数，供导入摘要展示。 */
  skippedStationCount: number;
  /**
   * `snapshot.unopenedTopology` 里 operationStatus='planned' 的车站数（暂缓开通站），
   * 供导入摘要提示「含 N 个未开通车站」；没有完整拓扑时为 0。
   */
  unopenedStationCount: number;
}

/** 构建快照并返回导入摘要用的附加信息。 */
export function buildOpenMapSnapshotWithMeta(input: {
  cityId?: string;
  stations: OpenMapStationRecord[];
  lines: OpenMapLineRecord[];
  segments?: OpenMapSegmentRecord[];
  /**
   * OpenMap 城市数据口径的「当前状态」模型（开通时刻已应用、沿革终态已标注）。
   * 提供时走城市投影：默认快照排除未开通/已关闭/拆除/仅沿革演示对象，
   * 完整拓扑只补充未开通车站；不提供时保持工程 JSON 的旧投影行为。
   */
  status?: OpenMapCityStatusModel;
}): OpenMapSnapshotBuildResult | undefined {
  const status = input.status;
  if (status) return buildOpenMapCitySnapshotInternal({ ...input, status });
  return buildOpenMapSnapshotInternal(input);
}

interface OpenMapSnapshotProjection {
  nodes: MaterialTransitNetworkNode[];
  edges: MaterialTransitNetworkEdge[];
  lineCompanies: Array<{ lineKey: string; company?: string }>;
  lineNames: Array<{ lineKey: string; name: string }>;
  /** 「已开通视图」口径：因暂缓开通/缺站名被跳过的车站数。 */
  skippedStationCount: number;
  /** 本次投影里 operationStatus='planned' 的车站数。 */
  plannedStationCount: number;
}

/**
 * 把车站/线路投影成 RMP 风格拓扑。
 *
 * - `includeUnopenedStations: false`：只保留已开通车站；沿线路**跳过**暂缓开通站，
 *   直接连接前后可用站，避免线路被空站截断（沿用 v1 行为）。
 * - `includeUnopenedStations: true`：完整拓扑；暂缓开通站以 operationStatus='planned'
 *   保留，按线路完整站序**相邻**连边（不再跨站直连）。
 *
 * 两种视图共用同一套 id 截断、去重与 MAX_NODES/MAX_EDGES 上限规则。
 */
function buildOpenMapSnapshotProjection(input: {
  cityId?: string;
  stations: OpenMapStationRecord[];
  lines: OpenMapLineRecord[];
  segments?: OpenMapSegmentRecord[];
  includeUnopenedStations: boolean;
}): OpenMapSnapshotProjection | undefined {
  const nodeById = new Map<string, MaterialTransitNetworkNode>();
  let skippedStationCount = 0;
  let plannedStationCount = 0;
  for (const station of input.stations) {
    const id = station.id.trim();
    if (!id) continue;
    const isUnopened = station.type === 'no';
    if (isUnopened) {
      skippedStationCount += 1;
      if (!input.includeUnopenedStations) continue;
    }
    const names = uniqueStrings(
      [station.cn, station.en].filter(
        (name): name is string => typeof name === 'string' && name.trim().length > 0,
      ),
    ).slice(0, 8);
    if (!names.length) continue;
    if (isUnopened) plannedStationCount += 1;
    nodeById.set(id, {
      id: id.slice(0, 120),
      kind: 'station',
      names,
      ...(station.mn ? { mn: station.mn } : {}),
      x: station.x,
      y: station.y,
      lineKeys: [],
      lineColors: [],
      ...(isUnopened ? { operationStatus: 'planned' as const } : {}),
    });
  }
  if (!nodeById.size) return undefined;

  const edges: MaterialTransitNetworkEdge[] = [];
  const edgeKeys = new Set<string>();
  const lineCompanies: Array<{ lineKey: string; company?: string }> = [];
  const lineNames: Array<{ lineKey: string; name: string }> = [];
  const appendEdge = (input: {
    idPrefix: string;
    lineKey: string;
    color: string;
    source: string;
    target: string;
    index: number;
    pathKind?: MaterialTransitNetworkPathKind;
  }): void => {
    if (input.source === input.target) return;
    if (!nodeById.has(input.source) || !nodeById.has(input.target)) return;
    const pairKey = `${input.lineKey}|${[input.source, input.target].sort().join('|')}`;
    if (edgeKeys.has(pairKey)) return;
    if (edges.length >= OPENMAP_MAX_EDGES) return;
    edgeKeys.add(pairKey);
    edges.push({
      id: `${input.idPrefix}-e${input.index}`.slice(0, 120),
      source: input.source.slice(0, 120),
      target: input.target.slice(0, 120),
      lineKeys: [input.lineKey.slice(0, 120)],
      colors: [input.color],
      pathKind: input.pathKind ?? 'unknown',
    });
  };

  for (const line of input.lines) {
    const lineId = line.id.trim();
    if (!lineId) continue;
    const color = normalizeHexColor(line.color);
    if (!color) continue;
    const lineKey = input.cityId ? `${input.cityId}:${lineId}` : `openmap:${lineId}`;
    const stationIds = uniqueOrderedStrings(line.stationIds);
    if (stationIds.length < 2) continue;
    if (!lineNames.some((item) => item.lineKey === lineKey)) {
      lineNames.push({ lineKey, name: (line.name ?? lineId).trim() || lineId });
    }
    lineCompanies.push({
      lineKey,
      ...(line.company ? { company: line.company } : {}),
    });
    // 已开通视图下跳过暂缓开通/缺名车站后直接连到下一个可用车站；
    // 完整拓扑下所有车站都在 nodeById 里，于是自然按站序相邻连边。
    let previousNodeId: string | undefined;
    let index = 0;
    for (const stationId of stationIds) {
      if (!nodeById.has(stationId)) continue;
      if (previousNodeId) {
        appendEdge({
          idPrefix: `om-${lineId}`,
          lineKey,
          color,
          source: previousNodeId,
          target: stationId,
          index: index++,
        });
      }
      previousNodeId = stationId;
    }
  }

  // 工程 JSON 的 segments 可能包含站序之外的折点/分支端点：把两端都是车站的段补进拓扑。
  for (const segment of input.segments ?? []) {
    const line = input.lines.find((candidate) => candidate.id === segment.lineId);
    if (!line) continue;
    const color = normalizeHexColor(line.color);
    if (!color) continue;
    const lineId = line.id.trim();
    const lineKey = input.cityId ? `${input.cityId}:${lineId}` : `openmap:${lineId}`;
    const endpoints = [segment.points[0], segment.points.at(-1)];
    const sourceId = endpoints[0]?.nid?.trim();
    const targetId = endpoints[1]?.nid?.trim();
    if (!sourceId || !targetId) continue;
    appendEdge({
      idPrefix: `om-${lineId}-s`,
      lineKey,
      color,
      source: sourceId,
      target: targetId,
      index: edges.length,
      pathKind: segment.points.length > 2 ? 'perpendicular' : 'unknown',
    });
  }

  if (!edges.length) return undefined;
  if (nodeById.size > OPENMAP_MAX_NODES) {
    throw new Error(`OpenMap 线网过大：最多支持 ${OPENMAP_MAX_NODES} 个车站。`);
  }
  for (const edge of edges) {
    for (const nodeId of [edge.source, edge.target]) {
      const node = nodeById.get(nodeId);
      if (!node) continue;
      if (!node.lineKeys.includes(edge.lineKeys[0]!)) node.lineKeys.push(edge.lineKeys[0]!);
      if (!node.lineColors.includes(edge.colors[0]!)) node.lineColors.push(edge.colors[0]!);
    }
  }
  return {
    nodes: [...nodeById.values()],
    edges,
    lineCompanies,
    lineNames,
    skippedStationCount,
    plannedStationCount,
  };
}

function buildOpenMapSnapshotInternal(input: {
  cityId?: string;
  stations: OpenMapStationRecord[];
  lines: OpenMapLineRecord[];
  segments?: OpenMapSegmentRecord[];
}): OpenMapSnapshotBuildResult | undefined {
  const opened = buildOpenMapSnapshotProjection({ ...input, includeUnopenedStations: false });
  if (!opened) return undefined;
  // 只有确实存在暂缓开通车站时才额外构建完整拓扑：普通城市保持旧快照形状，不增加体积。
  let unopenedTopology: MaterialTransitNetworkSnapshot['unopenedTopology'];
  let unopenedStationCount = 0;
  if (opened.skippedStationCount > 0) {
    const complete = buildOpenMapSnapshotProjection({ ...input, includeUnopenedStations: true });
    // 完整拓扑必须真的含带站名的暂缓开通车站且有边，否则不写字段（schema 要求数组非空）。
    if (complete?.edges.length && complete.plannedStationCount > 0) {
      unopenedTopology = { nodes: complete.nodes, edges: complete.edges };
      unopenedStationCount = complete.plannedStationCount;
    }
  }
  return {
    snapshot: {
      format: 'openmap',
      version: OPENMAP_TRANSIT_NETWORK_CURRENT_VERSION,
      nodes: opened.nodes,
      edges: opened.edges,
      lineNames: opened.lineNames,
      ...(unopenedTopology ? { unopenedTopology } : {}),
    },
    lineCompanies: opened.lineCompanies,
    lineNames: opened.lineNames,
    skippedStationCount: opened.skippedStationCount,
    unopenedStationCount,
  };
}

// ---------------------------------------------------------------------------
// 城市数据口径投影（带「当前状态」排除规则）
//
// 与工程 JSON 投影的区别（这就是本轮用户需求 2 的排除口径）：
// - 只保留参与「有效线路站序」的车站：不在任何线路站序里的车站（幽灵站台点、国铁徽标
//   散点）不会成为孤立节点；
// - 装饰性线路（`isPointOnly: true`，如 Rwy 中国铁路）整条不进入快照；
// - 已关闭/拆除/仅动态沿革演示的对象（`status.excludedStationIds/excludedLineIds`）
//   在**默认快照与完整拓扑里都不出现**；
// - 已开通视图（默认）不含 any 未开通车站（`type: "no"`、holdStations、未到点区段），
//   并且**整线未开通的线路不会出现在 `lineNames`/`lineCompanies`**（部分未开通的线路
//   保留已开通区段与线路名）；
// - 打开「计入未开通区段」时，`unopenedTopology` 只把未开通车站/区段补成
//   `operationStatus: 'planned'`；已关闭/拆除/沿革演示对象仍不计入。
// ---------------------------------------------------------------------------

interface CityLineProjection {
  lineId: string;
  lineKey: string;
  color: string;
  lineName?: string;
  company?: string;
  /** 合并站改指、去掉不存在/已排除车站后的站序。 */
  stationIds: string[];
  /** 站序里的已开通车站（`type` 不是 `no`）。 */
  openedStationIds: string[];
  /** 站序里的未开通车站（`type === "no"`）。 */
  plannedStationIds: string[];
}

interface CityProjectionResult {
  nodes: MaterialTransitNetworkNode[];
  edges: MaterialTransitNetworkEdge[];
  lineCompanies: Array<{ lineKey: string; company?: string }>;
  lineNames: Array<{ lineKey: string; name: string }>;
  skippedStationCount: number;
  plannedStationCount: number;
}

function cityStationNames(station: OpenMapStationRecord | undefined): string[] {
  if (!station) return [];
  return uniqueStrings(
    [station.cn, station.en].filter(
      (name): name is string => typeof name === 'string' && name.trim().length > 0,
    ),
  ).slice(0, 8);
}

function buildCityLineProjections(input: {
  stations: OpenMapStationRecord[];
  lines: OpenMapLineRecord[];
  cityId?: string;
  status: OpenMapCityStatusModel;
}): CityLineProjection[] {
  const stationById = new Map<string, OpenMapStationRecord>();
  for (const station of input.stations) {
    const id = station.id.trim();
    if (id) stationById.set(id, station);
  }
  const aliases = input.status.stationIdAliases;
  const excludedStationIds = input.status.excludedStationIds;
  const stationTypeOf = (id: string): string | undefined =>
    input.status.stationTypeById.get(id) ?? stationById.get(id)?.type;
  const projections: CityLineProjection[] = [];
  for (const line of input.lines) {
    const lineId = line.id.trim();
    if (!lineId) continue;
    // 装饰性线路（国铁徽标等）与已关闭/拆除线路整条不参与投影。
    if (line.isPointOnly || input.status.excludedLineIds.has(lineId)) continue;
    const color = normalizeHexColor(line.color);
    if (!color) continue;
    const stationIds: string[] = [];
    const seen = new Set<string>();
    for (const rawStationId of line.stationIds) {
      const raw = typeof rawStationId === 'string' ? rawStationId.trim() : '';
      if (!raw) continue;
      const id = aliases.get(raw) ?? raw;
      if (!stationById.has(id) || excludedStationIds.has(id) || seen.has(id)) continue;
      seen.add(id);
      stationIds.push(id);
    }
    if (stationIds.length < 2) continue;
    if (!stationIds.some((id) => cityStationNames(stationById.get(id)).length)) continue;
    const openedStationIds = stationIds.filter((id) => stationTypeOf(id) !== 'no');
    const plannedStationIds = stationIds.filter((id) => stationTypeOf(id) === 'no');
    projections.push({
      lineId,
      lineKey: input.cityId ? `${input.cityId}:${lineId}` : `openmap:${lineId}`,
      color,
      ...(line.name?.trim() ? { lineName: line.name.trim() } : {}),
      ...(line.company?.trim() ? { company: line.company.trim() } : {}),
      stationIds,
      openedStationIds,
      plannedStationIds,
    });
  }
  return projections;
}

function projectCityTopology(
  input: {
    cityId?: string;
    stations: OpenMapStationRecord[];
    lines: OpenMapLineRecord[];
    status: OpenMapCityStatusModel;
  },
  includeUnopenedStations: boolean,
): CityProjectionResult | undefined {
  const stationById = new Map<string, OpenMapStationRecord>();
  for (const station of input.stations) {
    const id = station.id.trim();
    if (id) stationById.set(id, station);
  }
  const lines = buildCityLineProjections(input);
  const skippedStationIds = new Set<string>();
  for (const line of lines) {
    for (const id of line.plannedStationIds) skippedStationIds.add(id);
  }

  // 参与本次投影的线路：默认口径要求至少有 2 个已开通车站（否则没有区段）；
  // 完整拓扑用整条线路（已开通 + 未开通）来补未开通区段。
  const includedLines = lines.filter((line) =>
    includeUnopenedStations ? line.stationIds.length >= 2 : line.openedStationIds.length >= 2,
  );
  const usableStationIds = new Set<string>();
  const plannedStationIds = new Set<string>();
  for (const line of includedLines) {
    // 默认口径只让已开通车站参与连边（跨过未开通站直连）；完整拓扑用整条站序。
    const candidateStationIds = includeUnopenedStations ? line.stationIds : line.openedStationIds;
    for (const id of candidateStationIds) {
      if (!cityStationNames(stationById.get(id)).length) continue;
      usableStationIds.add(id);
      if (includeUnopenedStations && line.plannedStationIds.includes(id)) {
        plannedStationIds.add(id);
      }
    }
  }

  const edges: MaterialTransitNetworkEdge[] = [];
  const edgeKeys = new Set<string>();
  const lineCompanies: Array<{ lineKey: string; company?: string }> = [];
  const lineNames: Array<{ lineKey: string; name: string }> = [];
  for (const line of includedLines) {
    let previousStationId: string | undefined;
    let index = 0;
    let edgeCount = 0;
    for (const stationId of line.stationIds) {
      if (!usableStationIds.has(stationId)) continue;
      if (previousStationId !== undefined) {
        const pairKey = `${line.lineKey}|${[previousStationId, stationId].sort().join('|')}`;
        if (!edgeKeys.has(pairKey) && edges.length < OPENMAP_MAX_EDGES) {
          edgeKeys.add(pairKey);
          edges.push({
            id: `om-${line.lineId}-e${index}`.slice(0, 120),
            source: previousStationId.slice(0, 120),
            target: stationId.slice(0, 120),
            lineKeys: [line.lineKey.slice(0, 120)],
            colors: [line.color],
            pathKind: 'unknown',
          });
          index += 1;
          edgeCount += 1;
        }
      }
      previousStationId = stationId;
    }
    // 只有真正贡献了区段的线路才写线路名/运营单位；整线未开通或只剩单站的线路
    // 不进入 lineNames/lineCompanies（用户需求：整线未开通线路不得出现在线网里）。
    if (!edgeCount) continue;
    if (!lineNames.some((item) => item.lineKey === line.lineKey)) {
      lineNames.push({ lineKey: line.lineKey, name: line.lineName ?? line.lineId });
    }
    lineCompanies.push({
      lineKey: line.lineKey,
      ...(line.company ? { company: line.company } : {}),
    });
  }

  if (!edges.length) return undefined;
  // 只保留被连接使用的车站：没有参与任何区段的车站（例如整条未开通线路被排除后
  // 留下的散点）不会生成孤立节点。
  const usedStationIds = new Set<string>();
  for (const edge of edges) {
    usedStationIds.add(edge.source);
    usedStationIds.add(edge.target);
  }
  const nodeById = new Map<string, MaterialTransitNetworkNode>();
  for (const stationId of usedStationIds) {
    const station = stationById.get(stationId);
    const names = cityStationNames(station);
    if (!names.length) continue;
    nodeById.set(stationId, {
      id: stationId.slice(0, 120),
      kind: 'station',
      names,
      ...(station?.mn ? { mn: station.mn } : {}),
      x: station?.x ?? 0,
      y: station?.y ?? 0,
      lineKeys: [],
      lineColors: [],
      ...(includeUnopenedStations && plannedStationIds.has(stationId)
        ? { operationStatus: 'planned' as const }
        : {}),
    });
  }
  if (nodeById.size > OPENMAP_MAX_NODES) {
    throw new Error(`OpenMap 线网过大：最多支持 ${OPENMAP_MAX_NODES} 个车站。`);
  }
  for (const edge of edges) {
    for (const nodeId of [edge.source, edge.target]) {
      const node = nodeById.get(nodeId);
      if (!node) continue;
      if (!node.lineKeys.includes(edge.lineKeys[0]!)) node.lineKeys.push(edge.lineKeys[0]!);
      if (!node.lineColors.includes(edge.colors[0]!)) node.lineColors.push(edge.colors[0]!);
    }
  }
  return {
    nodes: [...nodeById.values()],
    edges,
    lineCompanies,
    lineNames,
    skippedStationCount: skippedStationIds.size,
    plannedStationCount: [...nodeById.values()].filter((node) => node.operationStatus === 'planned')
      .length,
  };
}

function buildOpenMapCitySnapshotInternal(input: {
  cityId?: string;
  stations: OpenMapStationRecord[];
  lines: OpenMapLineRecord[];
  segments?: OpenMapSegmentRecord[];
  status: OpenMapCityStatusModel;
}): OpenMapSnapshotBuildResult | undefined {
  const opened = projectCityTopology(input, false);
  if (!opened) return undefined;
  let unopenedTopology: MaterialTransitNetworkSnapshot['unopenedTopology'];
  let unopenedStationCount = 0;
  if (opened.skippedStationCount > 0) {
    const complete = projectCityTopology(input, true);
    if (complete?.edges.length && complete.plannedStationCount > 0) {
      unopenedTopology = { nodes: complete.nodes, edges: complete.edges };
      unopenedStationCount = complete.plannedStationCount;
    }
  }
  return {
    snapshot: {
      format: 'openmap',
      version: OPENMAP_TRANSIT_NETWORK_CURRENT_VERSION,
      nodes: opened.nodes,
      edges: opened.edges,
      lineNames: opened.lineNames,
      ...(unopenedTopology ? { unopenedTopology } : {}),
    },
    lineCompanies: opened.lineCompanies,
    lineNames: opened.lineNames,
    skippedStationCount: opened.skippedStationCount,
    unopenedStationCount,
  };
}

function parseProjectStations(nodes: Record<string, unknown>): OpenMapStationRecord[] {
  const stations: OpenMapStationRecord[] = [];
  for (const [key, value] of Object.entries(nodes)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    const x = readFiniteNumber(record.x);
    const y = readFiniteNumber(record.y);
    if (x === undefined || y === undefined) continue;
    const aliases = Array.isArray(record.aliases)
      ? uniqueStrings(record.aliases.filter((value): value is string => typeof value === 'string'))
      : [];
    stations.push({
      id: typeof record.id === 'string' && record.id ? record.id : key,
      type: typeof record.type === 'string' ? record.type : undefined,
      x,
      y,
      cn: typeof record.cn === 'string' ? record.cn : undefined,
      en: typeof record.en === 'string' ? record.en : undefined,
      mn: typeof record.mn === 'string' && record.mn.trim() ? record.mn : undefined,
      ...(aliases.length ? { aliases } : {}),
    });
  }
  return stations;
}

function parseProjectLines(value: unknown[]): OpenMapLineRecord[] {
  const lines: OpenMapLineRecord[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    if (!id) continue;
    const stationIds = Array.isArray(record.stationIds)
      ? record.stationIds.filter((stationId): stationId is string => typeof stationId === 'string')
      : [];
    lines.push({
      id,
      name: typeof record.name === 'string' ? record.name : undefined,
      color: typeof record.color === 'string' ? record.color : undefined,
      company: typeof record.company === 'string' ? record.company : undefined,
      stationIds,
      isLoop: record.isLoop === true,
      hasBranch: record.hasbranch === true || record.hasBranch === true,
      isPointOnly: record.isPointOnly === true,
    });
  }
  return lines;
}

function parseProjectSegments(value: unknown[]): OpenMapSegmentRecord[] {
  const segments: OpenMapSegmentRecord[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const lineId = typeof record.lineId === 'string' ? record.lineId.trim() : '';
    if (!lineId || !Array.isArray(record.points)) continue;
    const points = record.points.flatMap((point) => {
      if (!point || typeof point !== 'object' || Array.isArray(point)) return [];
      const recordPoint = point as Record<string, unknown>;
      const x = readFiniteNumber(recordPoint.x);
      const y = readFiniteNumber(recordPoint.y);
      if (x === undefined || y === undefined) return [];
      return [
        {
          x,
          y,
          nid: typeof recordPoint.nid === 'string' ? recordPoint.nid : undefined,
        },
      ];
    });
    if (points.length < 2) continue;
    segments.push({ lineId, points });
  }
  return segments;
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readFinitePositiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (!Number.isInteger(value) || value <= 0) return undefined;
  return value;
}

function normalizeHexColor(value: unknown): string | undefined {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/iu.test(value)
    ? value.toUpperCase()
    : undefined;
}

function uniqueStrings(values: string[]): string[] {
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

function uniqueOrderedStrings(values: string[]): string[] {
  return uniqueStrings(values);
}

/** 解析普通 JSON 数组/对象时不需要 JS 字面量解析器；这里保留给测试脚本直接调用。 */
export function parseOpenMapCityDataJson(source: string): unknown {
  return parseJsLiteral(source);
}
