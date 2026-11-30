/**
 * 物料模板库「计入未开通区段」开关的离线回归。
 *
 * 背景：CGo OpenMap 快照的 `nodes/edges` 始终是「已开通视图」，暂缓开通车站收在
 * `unopenedTopology` 里。物料工作台默认按已开通视图派生；用户打开「计入未开通区段」后，
 * `material-studio-panel` 用 `withUnopenedTransitNetworkTopology` 把派生视图换成完整拓扑，
 * 让未开通车站 / 区段进入站序、线路图与模板候选，同时把合并后的快照作为
 * `networkGeometry` 发给预览 / 导出 / 模板库解析接口。
 *
 * 本脚本固定三段契约：
 * 1. 合并 helper：完整拓扑替换 nodes/edges、保留其它字段、不修改入参、幂等；
 * 2. 物料派生：原始快照不含未开通站（默认口径），合并后站序 / 当前站序 / 终点站包含未开通站；
 * 3. 摘要与 i18n：开关文案在三语里都存在且可插值。
 * 4. OpenMap 城市数据口径（需求 2）：默认快照排除未开通 / 已关闭 / 拆除 / 仅沿革演示对象，
 *    整线未开通线路不进 lineNames；打开开关只补未开通车站（planned），已关闭/演示对象仍不计入。
 *
 * 全部离线，不联网、不启动浏览器。
 */
import type {
  MaterialTemplateField,
  MaterialTransitNetworkEdge,
  MaterialTransitNetworkNode,
  MaterialTransitNetworkSnapshot,
} from '../../packages/contracts/src/domain';
import { commonCatalogs } from '../../apps/web/lib/i18n-catalog';
import {
  hasUnopenedTransitNetworkTopology,
  summarizeUnopenedTransitNetworkTopology,
  withUnopenedTransitNetworkTopology,
} from '../../apps/web/lib/material-transit-network-view';
import { buildOpenMapCityStatusModel } from '../../apps/web/lib/openmap-opening-schedule';
import { buildOpenMapSnapshotWithMeta } from '../../apps/web/lib/openmap-transit-network';
import { resolveTransitLineMaterialInput } from '../../apps/web/lib/material-transit-source';
import { listMaterialTransitNetworkLineStations } from '../../apps/web/lib/rmp-transit-network';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}`, detail === undefined ? '' : JSON.stringify(detail));
  }
}

// ---------------------------------------------------------------------------
// 1. fixture：3 站已开通视图 + 5 站完整拓扑（D/E 暂缓开通）
// ---------------------------------------------------------------------------
const LINE_KEY = 'ln';
const LINE_COLOR = '#78BE20';

function stationNode(
  id: string,
  name: string,
  x: number,
  operationStatus?: MaterialTransitNetworkNode['operationStatus'],
): MaterialTransitNetworkNode {
  return {
    id,
    kind: 'station',
    names: [name],
    x,
    y: 0,
    lineKeys: [LINE_KEY],
    lineColors: [LINE_COLOR],
    ...(operationStatus ? { operationStatus } : {}),
  };
}

function lineEdge(id: string, source: string, target: string): MaterialTransitNetworkEdge {
  return {
    id,
    source,
    target,
    lineKeys: [LINE_KEY],
    colors: [LINE_COLOR],
    pathKind: 'simple',
  };
}

const openedStations = [
  stationNode('A', 'A站', 0),
  stationNode('B', 'B站', 100),
  stationNode('C', 'C站', 200),
];
const openedEdges = [lineEdge('e1', 'A', 'B'), lineEdge('e2', 'B', 'C')];

/** 默认口径：只含已开通区段。 */
const openedSnapshot: MaterialTransitNetworkSnapshot = {
  format: 'openmap',
  version: 1,
  nodes: openedStations,
  edges: openedEdges,
  lineNames: [{ lineKey: LINE_KEY, name: '1号线' }],
};

/** OpenMap 快照：已开通视图 + 含暂缓开通车站的完整拓扑。 */
const snapshot: MaterialTransitNetworkSnapshot = {
  ...openedSnapshot,
  unopenedTopology: {
    nodes: [
      ...openedStations,
      stationNode('D', 'D站', 300, 'planned'),
      stationNode('E', 'E站', 400, 'planned'),
    ],
    edges: [...openedEdges, lineEdge('e3', 'C', 'D'), lineEdge('e4', 'D', 'E')],
  },
};

const mergedSnapshot = withUnopenedTransitNetworkTopology(snapshot);
const mergedNodesById = new Map(mergedSnapshot.nodes.map((node) => [node.id, node] as const));

// ---------------------------------------------------------------------------
// 2. helper：完整拓扑合并 / 摘要
// ---------------------------------------------------------------------------
check('helper：识别含未开通拓扑的快照', hasUnopenedTransitNetworkTopology(snapshot));
check(
  'helper：已开通视图（无 unopenedTopology）不误判',
  !hasUnopenedTransitNetworkTopology(openedSnapshot),
);
check('helper：undefined 快照安全返回 false', !hasUnopenedTransitNetworkTopology(undefined));
check('helper：合并后节点数取完整拓扑（5 站）', mergedSnapshot.nodes.length === 5, {
  nodes: mergedSnapshot.nodes.length,
});
check('helper：合并后边数取完整拓扑（4 条相邻边）', mergedSnapshot.edges.length === 4, {
  edges: mergedSnapshot.edges.length,
});
check(
  'helper：未开通站 operationStatus=planned',
  mergedNodesById.get('D')?.operationStatus === 'planned' &&
    mergedNodesById.get('E')?.operationStatus === 'planned',
);
check(
  'helper：已开通站不写 operationStatus（仍按 operating 解释）',
  mergedNodesById.get('A')?.operationStatus === undefined &&
    mergedNodesById.get('C')?.operationStatus === undefined,
);
check(
  'helper：保留 format/version/lineNames 等字段',
  mergedSnapshot.format === 'openmap' &&
    mergedSnapshot.version === 1 &&
    mergedSnapshot.lineNames?.[0]?.name === '1号线',
);
check(
  'helper：不修改入参快照（nodes/edges 仍是已开通视图）',
  snapshot.nodes.length === 3 && snapshot.edges.length === 2,
);
check(
  'helper：二次合并幂等（节点数仍为 5）',
  withUnopenedTransitNetworkTopology(mergedSnapshot).nodes.length === 5,
);
check(
  'helper：二次合并站名与状态不变',
  JSON.stringify(withUnopenedTransitNetworkTopology(mergedSnapshot).nodes) ===
    JSON.stringify(mergedSnapshot.nodes),
);
check(
  'summarize：未开通车站 2 个、涉及线路 1 条',
  JSON.stringify(summarizeUnopenedTransitNetworkTopology(snapshot)) ===
    JSON.stringify({ stations: 2, lines: 1 }),
  summarizeUnopenedTransitNetworkTopology(snapshot),
);
check(
  'summarize：已开通视图（无完整拓扑）统计为 0',
  JSON.stringify(summarizeUnopenedTransitNetworkTopology(openedSnapshot)) ===
    JSON.stringify({ stations: 0, lines: 0 }),
);

// ---------------------------------------------------------------------------
// 3. 物料派生：原始快照默认口径 vs 合并后完整口径
// ---------------------------------------------------------------------------
const materialFields: MaterialTemplateField[] = [
  { key: 'routeStations', label: '站序', kind: 'text' },
  { key: 'currentStationIndex', label: '当前站序', kind: 'text' },
  { key: 'terminalName', label: '终点站', kind: 'text' },
  { key: 'nextStationName', label: '下一站', kind: 'text' },
];

async function resolveLineValues(
  geometry: MaterialTransitNetworkSnapshot,
  networkNodeId: string,
): Promise<Record<string, string>> {
  const result = await resolveTransitLineMaterialInput({
    lineId: LINE_KEY,
    networkLineKey: LINE_KEY,
    networkNodeId,
    networkGeometry: geometry,
    fields: materialFields,
  });
  return result.values;
}

const rawValues = await resolveLineValues(snapshot, 'C');
check(
  '派生：原始快照站序只含已开通站（不含 D/E）',
  rawValues.routeStations === 'A站\nB站\nC站',
  rawValues.routeStations,
);
check(
  '派生：原始快照站序不含未开通站名',
  !rawValues.routeStations.includes('D站') && !rawValues.routeStations.includes('E站'),
);
check('派生：原始快照当前站序（C = 2）', rawValues.currentStationIndex === '2');
check('派生：原始快照终点站为已开通末站 C 站', rawValues.terminalName === 'C站');

const mergedValues = await resolveLineValues(mergedSnapshot, 'D');
check(
  '派生：合并后站序 5 行（含未开通站）',
  mergedValues.routeStations === 'A站\nB站\nC站\nD站\nE站',
  mergedValues.routeStations,
);
check(
  '派生：合并后站序包含 D站 / E站',
  mergedValues.routeStations.includes('D站') && mergedValues.routeStations.includes('E站'),
);
check(
  '派生：合并后当前站序（D = 3）',
  mergedValues.currentStationIndex === '3',
  mergedValues.currentStationIndex,
);
check(
  '派生：合并后终点站按站序末站取 E站',
  mergedValues.terminalName === 'E站',
  mergedValues.terminalName,
);
check(
  '派生：合并后下一站为 E站',
  mergedValues.nextStationName === 'E站',
  mergedValues.nextStationName,
);
const mergedTerminalValues = await resolveLineValues(mergedSnapshot, 'E');
check(
  '派生：未开通末站 E 的当前站序为 4、终点站 E站',
  mergedTerminalValues.currentStationIndex === '4' && mergedTerminalValues.terminalName === 'E站',
  mergedTerminalValues,
);
check(
  '派生：合并后线路站序共 5 站',
  listMaterialTransitNetworkLineStations(mergedSnapshot, LINE_KEY).length === 5,
);
check(
  '派生：原始快照线路站序仍为 3 站',
  listMaterialTransitNetworkLineStations(snapshot, LINE_KEY).length === 3,
);

// ---------------------------------------------------------------------------
// 4. i18n：开关文案三语齐全且可插值
// ---------------------------------------------------------------------------
const unopenedMessageKeys = [
  'materialStudio.includeUnopenedSegments',
  'materialStudio.includeUnopenedSegmentsHint',
  'materialStudio.unopenedTopologySummary',
] as const;
const unopenedLocales = ['zh-CN', 'zh-Hant', 'en'] as const;
for (const locale of unopenedLocales) {
  const catalog = commonCatalogs[locale];
  for (const key of unopenedMessageKeys) {
    check(
      `i18n：${locale} 存在非空文案 ${key}`,
      typeof catalog[key] === 'string' && catalog[key].trim().length > 0,
      catalog[key],
    );
  }
  check(
    `i18n：${locale} 摘要文案带 {stations}/{lines} 占位符`,
    catalog['materialStudio.unopenedTopologySummary'].includes('{stations}') &&
      catalog['materialStudio.unopenedTopologySummary'].includes('{lines}'),
    catalog['materialStudio.unopenedTopologySummary'],
  );
}

// ---------------------------------------------------------------------------
// 5. OpenMap 城市数据口径：默认快照排除未开通 / 关闭 / 演示对象
// ---------------------------------------------------------------------------
// fixture：L1 已开通 A→B + 未开通 C（type "no"）；L2 整线未开通 D→E；
// R 沿革终态 removed；S 沿革终态 suspended；G 幽灵站台点；Rwy 装饰线路（国铁徽标散点）。
const cityStations = [
  { id: 'A', type: 'dot', x: 0, y: 0, cn: 'A站' },
  { id: 'B', type: 'dot', x: 100, y: 0, cn: 'B站' },
  { id: 'C', type: 'no', x: 200, y: 0, cn: 'C站' },
  { id: 'D', type: 'no', x: 0, y: 100, cn: 'D站' },
  { id: 'E', type: 'no', x: 100, y: 100, cn: 'E站' },
  { id: 'R', type: 'dot', x: 300, y: 0, cn: 'R站' },
  { id: 'S', type: 'dot', x: 400, y: 0, cn: 'S站' },
  { id: 'G', type: 'dot', x: 500, y: 0, cn: '幽灵站台' },
  { id: 'RW1', type: 'rdot', x: 0, y: 200, cn: '国铁站一' },
  { id: 'RW2', type: 'rdot', x: 100, y: 200, cn: '国铁站二' },
];
const cityLines = [
  {
    id: 'L1',
    name: '1号线',
    color: '#78BE20',
    company: '甲公司',
    stationIds: ['A', 'B', 'C'],
  },
  {
    id: 'L2',
    name: '2号线',
    color: '#E4002B',
    company: '甲公司',
    stationIds: ['D', 'E'],
  },
  {
    id: 'Rwy',
    name: '中国铁路',
    color: '#BDCBD2',
    company: '铁路局',
    stationIds: ['RW1', 'RW2'],
    isPointOnly: true,
  },
];
const cityStatus = buildOpenMapCityStatusModel({
  now: new Date('2026-11-29T12:00:00+08:00'),
  stations: cityStations,
  lines: cityLines,
  offStationPlatformIds: ['G'],
  openingHistory: [
    {
      date: '2020-01-01',
      kind: 'station-state',
      state: 'removed',
      stations: ['R'],
    },
    {
      date: '2020-01-01',
      kind: 'station-state',
      state: 'suspended',
      stations: ['S'],
    },
  ],
});
const cityBuilt = buildOpenMapSnapshotWithMeta({
  cityId: 'city',
  stations: cityStations,
  lines: cityLines,
  status: cityStatus,
});
if (!cityBuilt) throw new Error('城市数据 fixture 应能生成快照');
check('城市口径：fixture 能生成快照', true);
const citySnapshot = cityBuilt.snapshot;
const cityMerged = withUnopenedTransitNetworkTopology(citySnapshot);
const cityMergedIds = new Set(cityMerged.nodes.map((node) => node.id));
check(
  '城市口径：默认快照只含已开通区段（A/B），不含未开通/关闭/拆除/演示/装饰散点',
  JSON.stringify(sortedCityIds(citySnapshot.nodes.map((node) => node.id))) ===
    JSON.stringify(['A', 'B']),
  citySnapshot.nodes.map((node) => node.id),
);
check(
  '城市口径：整线未开通线路不进 lineNames（L2 / Rwy 均不出现）',
  JSON.stringify(citySnapshot.lineNames?.map((line) => line.lineKey)) ===
    JSON.stringify(['city:L1']),
  citySnapshot.lineNames,
);
check(
  '城市口径：完整拓扑只补未开通车站（C/D/E 为 planned）',
  JSON.stringify(
    sortedCityIds(citySnapshot.unopenedTopology?.nodes.map((node) => node.id) ?? []),
  ) === JSON.stringify(['A', 'B', 'C', 'D', 'E']) &&
    (citySnapshot.unopenedTopology?.nodes ?? [])
      .filter((node) => node.operationStatus === 'planned')
      .map((node) => node.id)
      .sort()
      .join(',') === 'C,D,E',
);
check(
  '城市口径：完整拓扑不含已关闭/拆除/演示对象与装饰线路散点',
  ['R', 'S', 'G', 'RW1', 'RW2'].every((id) => !cityMergedIds.has(id)),
);
check(
  '城市口径：打开开关后站序补未开通站、已关闭/演示站仍不出现',
  JSON.stringify(
    listMaterialTransitNetworkLineStations(cityMerged, 'city:L1').map((station) => station.name),
  ) === JSON.stringify(['A站', 'B站', 'C站']) &&
    !JSON.stringify(cityMerged.nodes.map((node) => node.id)).includes('"R"'),
);
check(
  '城市口径：未开通摘要只统计 planned（3 站 / 2 条线）',
  JSON.stringify(summarizeUnopenedTransitNetworkTopology(citySnapshot)) ===
    JSON.stringify({ stations: 3, lines: 2 }),
  summarizeUnopenedTransitNetworkTopology(citySnapshot),
);

function sortedCityIds(ids: readonly string[]): string[] {
  return [...ids].sort();
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------
check('回归用例数量不少于 12 条', passed + failed + 1 >= 12);
console.log(`\n共 ${passed + failed} 项断言：通过 ${passed}，失败 ${failed}`);
if (failed > 0) {
  process.exitCode = 1;
}
