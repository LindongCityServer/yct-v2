import { parseJsAssignmentLiteral } from './js-literal';

/** 不同名出站换乘的对端站；同名站区已由归组覆盖，国铁同名站仍保留并标注。 */
export interface MetroTransferCounterpart {
  name: string;
  lines: string[];
  railway?: boolean;
}

/** 站卡只展示「免费/付费出站换乘」，不从同名归组推断是否收费。 */
export interface MetroStationTransferInfo {
  kind: 'out-of-station' | 'in-station' | 'unknown';
  farePolicy: 'free' | 'paid' | 'conditional' | 'unknown';
  lineNames: string[];
  /** 需步行到站外才能换乘的具名车站（大连站 ⇄ 国铁大连站 / 大连火车站 / 友好广场）。 */
  counterparts?: MetroTransferCounterpart[];
  summary: string;
  conditions: string[];
  source?: string;
  sourceUrl?: string;
  publishedAt?: string;
  checkedAt?: string;
}

/**
 * 解析 `city/<id>/data_virtual_transfers.js`。
 *
 * 上游用两张表区分站外换乘是否免费（见大连/福州文件头与 docs/NOT_OPEN_AND_QUASI_TRANSFER.md）：
 * - `VIRTUAL_FREE_TRANSFER_MAP`：免费站外换乘；
 * - `VIRTUAL_TRANSFER_MAP`：付费站外换乘（含国铁接驳）。
 * `*_CONNECT_LINES` 是同一关系的连线数组，作为补充边读取。
 * 解析失败不抛异常，返回 `error` 供数据集降级说明。
 */
export interface OpenMapVirtualTransferIndex {
  free: ReadonlyMap<string, readonly string[]>;
  paid: ReadonlyMap<string, readonly string[]>;
  error?: string;
}

type VirtualTransferEdges = Map<string, Set<string>>;

function addEdge(edges: VirtualTransferEdges, from: unknown, to: unknown): void {
  if (typeof from !== 'string' || typeof to !== 'string') return;
  const source = from.trim();
  const target = to.trim();
  if (!source || !target || source === target) return;
  const targets = edges.get(source) ?? new Set<string>();
  targets.add(target);
  edges.set(source, targets);
}

function readEdgeMap(literal: unknown, edges: VirtualTransferEdges): void {
  if (!literal || typeof literal !== 'object' || Array.isArray(literal)) return;
  for (const [from, value] of Object.entries(literal)) {
    if (!Array.isArray(value)) continue;
    for (const to of value) addEdge(edges, from, to);
  }
}

function readEdgeList(literal: unknown, edges: VirtualTransferEdges): void {
  if (!Array.isArray(literal)) return;
  for (const item of literal) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    addEdge(edges, record.from, record.to);
  }
}

function freezeEdges(edges: VirtualTransferEdges): ReadonlyMap<string, readonly string[]> {
  const result = new Map<string, readonly string[]>();
  for (const [from, targets] of edges) result.set(from, [...targets].sort());
  return result;
}

export function parseOpenMapVirtualTransfers(
  source: string | undefined,
): OpenMapVirtualTransferIndex {
  const free: VirtualTransferEdges = new Map();
  const paid: VirtualTransferEdges = new Map();
  if (!source?.trim()) return { free: freezeEdges(free), paid: freezeEdges(paid) };
  try {
    for (const [mapName, listName, edges] of [
      ['VIRTUAL_FREE_TRANSFER_MAP', 'VIRTUAL_FREE_CONNECT_LINES', free],
      ['VIRTUAL_TRANSFER_MAP', 'VIRTUAL_CONNECT_LINES', paid],
    ] as const) {
      readEdgeMap(parseJsAssignmentLiteral(source, mapName), edges);
      readEdgeList(parseJsAssignmentLiteral(source, listName), edges);
    }
  } catch (error) {
    return {
      free: freezeEdges(free),
      paid: freezeEdges(paid),
      error: error instanceof Error ? error.message : '虚拟换乘配置无法解析',
    };
  }
  return { free: freezeEdges(free), paid: freezeEdges(paid) };
}

interface CuratedTransferRule {
  cityId: string;
  stationNames: string[];
  /** 至少两个不同站区的线路组命中才适用。组内线路之间不据此标为出站换乘。 */
  lineGroups: string[][];
  info: Omit<MetroStationTransferInfo, 'lineNames'>;
}

const shanghaiSource = {
  source: '上海市交通委员会「出站换乘」常见问答',
  sourceUrl: 'https://jtw.sh.gov.cn/zsk/20210707/e9b74f0f9aff4e70819586a5f0cefe11.html',
  publishedAt: '2021-07-07',
  checkedAt: '2026-12-05',
};

/**
 * 上游虚拟换乘表未覆盖、但已有官方依据的站点。只做兜底：
 * 上游 `data_virtual_transfers.js` 有记录时一律以上游免费/付费分类为准。
 */
const curatedRules: readonly CuratedTransferRule[] = [
  {
    cityId: 'fuzhou',
    stationNames: ['福州火车站'],
    lineGroups: [['1号线'], ['滨海快线']],
    info: {
      kind: 'in-station',
      farePolicy: 'free',
      summary: '站内换乘',
      conditions: [],
      source: '福州地铁换乘出行指南（福州新闻网转载）',
      sourceUrl: 'https://m.fznews.com.cn/fzxw/20250917/8kX107SvAs.shtml',
      publishedAt: '2025-09-17',
      checkedAt: '2026-12-05',
    },
  },
  {
    cityId: 'shanghai',
    stationNames: ['上海火车站'],
    lineGroups: [['1号线'], ['3号线', '4号线']],
    info: {
      kind: 'out-of-station',
      farePolicy: 'conditional',
      summary: '免费出站换乘',
      conditions: ['限同一卡码 30 分钟内换线；单程票或超时需重新购票。'],
      ...shanghaiSource,
    },
  },
  {
    cityId: 'shanghai',
    stationNames: ['长清路'],
    lineGroups: [['7号线'], ['13号线']],
    info: {
      kind: 'out-of-station',
      farePolicy: 'conditional',
      summary: '免费出站换乘',
      conditions: ['限同一卡码 30 分钟内换线；单程票或超时需重新购票。'],
      ...shanghaiSource,
    },
  },
  {
    cityId: 'shanghai',
    stationNames: ['南京西路'],
    lineGroups: [['2号线'], ['12号线'], ['13号线']],
    info: {
      kind: 'out-of-station',
      farePolicy: 'conditional',
      summary: '免费出站换乘',
      conditions: ['限同一卡码 30 分钟内换线；单程票或超时需重新购票。'],
      ...shanghaiSource,
    },
  },
];

function normalize(value: string): string {
  return value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
}

function unique(values: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const text = value.trim();
    const key = normalize(text);
    if (!text || seen.has(key)) continue;
    seen.add(key);
    result.push(text);
  }
  return result;
}

export interface MetroStationTransferInput {
  cityId: string;
  stationNames: readonly string[];
  /** 展示站区包含的原始站点 id；上游虚拟换乘表按 id 记录。 */
  stationIds?: readonly string[];
  operatingLineNames: readonly string[];
  merged: boolean;
  virtualTransfers?: OpenMapVirtualTransferIndex;
  /** 解析虚拟换乘对端站：名称、所属线路与是否国铁；无法解析时返回 undefined。 */
  resolveCounterpart?: (
    stationId: string,
  ) => { name?: string; lines: readonly string[]; railway?: boolean } | undefined;
}

function buildVirtualTransferInfo(
  input: MetroStationTransferInput,
  counterpartIds: readonly string[],
): Omit<MetroStationTransferInfo, 'farePolicy' | 'summary'> {
  const ownLines = unique(input.operatingLineNames);
  const ownNames = new Set(input.stationNames.map(normalize));
  const resolved = counterpartIds.flatMap((id) => {
    const counterpart = input.resolveCounterpart?.(id);
    return counterpart ? [counterpart] : [];
  });
  const counterpartLines = unique(resolved.flatMap((counterpart) => counterpart.lines)).filter(
    (name) => !ownLines.some((own) => normalize(own) === normalize(name)),
  );
  const counterparts: MetroTransferCounterpart[] = [];
  const seen = new Set<string>();
  for (const counterpart of resolved) {
    const name = counterpart.name?.trim();
    if (!name) continue;
    // 同名站区已经合并展示，不重复列出；同名的国铁站台仍是独立车站，保留并标注。
    if (!counterpart.railway && ownNames.has(normalize(name))) continue;
    const lines = unique(counterpart.lines);
    const key = `${counterpart.railway ? 'railway:' : ''}${normalize(name)}|${lines
      .map(normalize)
      .join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    counterparts.push({ name, lines, ...(counterpart.railway ? { railway: true } : {}) });
  }
  // 每组内部以「/」连接，组间由卡片用「与」连接：西安路 = 2号线 / 1号线 与 202路。
  const lineNames = [ownLines.join(' / '), counterpartLines.join(' / ')].filter(Boolean);
  return {
    kind: 'out-of-station',
    lineNames,
    ...(counterparts.length ? { counterparts } : {}),
    conditions: [],
    source: 'CGo OpenMap 虚拟换乘配置',
  };
}

/** 按城市、站名与运营线路匹配兜底规则，禁止把其他同名站或未开通线路套入。 */
function matchCuratedRules(input: MetroStationTransferInput): MetroStationTransferInfo[] {
  const stationNames = new Set(input.stationNames.map(normalize));
  const lineNames = new Map(input.operatingLineNames.map((name) => [normalize(name), name]));
  const matches: MetroStationTransferInfo[] = [];
  for (const rule of curatedRules) {
    if (normalize(rule.cityId) !== normalize(input.cityId)) continue;
    if (!rule.stationNames.some((name) => stationNames.has(normalize(name)))) continue;
    const groups = rule.lineGroups
      .map((group) => group.flatMap((name) => lineNames.get(normalize(name)) ?? []))
      .filter((group) => group.length > 0);
    if (groups.length < 2) continue;
    matches.push({
      ...rule.info,
      conditions: [...rule.info.conditions],
      lineNames: groups.map((group) => group.join(' / ')),
    });
  }
  return matches;
}

/**
 * 站区换乘方式。优先级：
 * 1. 上游 `data_virtual_transfers.js` 的免费/付费表（按站区原始 id 命中）；
 * 2. 有官方依据的兜底规则（上游未收录时）；
 * 3. 同名合并但无任何依据时明确「换乘方式待核实」，不猜免费。
 */
export function buildMetroStationTransferInfo(
  input: MetroStationTransferInput,
): MetroStationTransferInfo[] {
  const virtualTransfers = input.virtualTransfers;
  const stationIds = input.stationIds ?? [];
  if (stationIds.some((id) => virtualTransfers?.free.has(id))) {
    const counterpartIds = stationIds.flatMap((id) => virtualTransfers?.free.get(id) ?? []);
    return [
      {
        ...buildVirtualTransferInfo(input, counterpartIds),
        farePolicy: 'free',
        summary: '免费出站换乘',
      },
    ];
  }
  if (stationIds.some((id) => virtualTransfers?.paid.has(id))) {
    const counterpartIds = stationIds.flatMap((id) => virtualTransfers?.paid.get(id) ?? []);
    return [
      {
        ...buildVirtualTransferInfo(input, counterpartIds),
        farePolicy: 'paid',
        summary: '付费出站换乘',
      },
    ];
  }
  const curated = matchCuratedRules(input);
  if (curated.length || !input.merged) return curated;
  return [
    {
      kind: 'unknown',
      farePolicy: 'unknown',
      lineNames: [...input.operatingLineNames],
      summary: '换乘方式待核实',
      conditions: ['以运营方公告及现场指引为准。'],
    },
  ];
}
