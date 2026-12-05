/**
 * CGo OpenMap 数据源 + 运营单位品牌（wordmark / logo）纯函数回归。
 *
 * 覆盖：
 * - JS 字面量解析（OpenMap 的 .js 城市数据不能直接 JSON.parse，且含 `7 / 5.4` 这类算式）；
 * - 官方城市目录 → 线网快照投影（跳过未开通站、线路名/颜色/站序、运营公司）；
 * - 未开通区段：已开通视图跳过暂缓开通站，完整拓扑保留全部车站并供物料使用；
 * - **城市数据当前状态口径（需求 2 的核心）**：开通时刻按当前时间应用（未到点不抢跑）、
 *   开通沿革终态（removed 永不复活 / suspended 无后续 open 视为关闭）、幽灵站台点；
 *   默认快照不得含未开通/已关闭/拆除/仅沿革演示对象，整线未开通线路不得进 lineNames，
 *   打开「计入未开通区段」只补未开通车站（planned）；
 * - **出入口/设施站内资料**：`data_exits.js` → `MaterialTransitStationExit`，设施
 *   「地面-站厅 X出入口」→ `hasAccessibleElevator`（站内段不得误判），多线共用口分组；
 * - **示例线网切到 OpenMap 沈阳**：名称/许可/sourceUrl/supplement/运营单位；
 * - **本地管理员 localhost:3000 联调（需求 2c）**：baseUrl 进入请求 URL、按数据源根隔离缓存、
 *   本地源 fetch 带 `cache: 'no-store'`、`resolveOpenMapLocalSource` 的启用/回退判定、
 *   响应头 no-store / Vary: Cookie（全部用注入 fetch + 临时 session store，**不联网**）；
 * - OpenMap 工程 JSON 解析与格式嗅探；
 * - 运营单位 wordmark 组装、logo 从 wordmark 裁剪、内置/兜底/服务器线网解析；
 * - SVG 白名单清洗；
 * - schema 对 openmap 快照（含 unopenedTopology / operationStatus）、operators 与出口设施的接受度。
 *
 * 不联网、不启动浏览器，可在 CI 直接跑。城市数据用 `fixtures/openmap-city-fixtures.ts`
 * 的精简真实数据；另有「真实数据可选核对」只在本地存在 `tmp/openmap-data/` 时运行。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MaterialTransitNetworkSnapshot } from '../../packages/contracts/src/domain';
import {
  materialInputRecordSchema,
  materialTransitNetworkProjectCreateSchema,
  materialTransitNetworkSnapshotSchema,
  materialTransitNetworkSupplementSchema,
} from '../../packages/schemas/src/materials';
import {
  buildOpenMapCityOperators,
  buildServerNetworkOperators,
  composeOperatorWordmarkSvg,
  createFallbackOperatorProfile,
  cropMetroWayfindingSvgMarkup,
  getShenyangSampleOperators,
  parseOperatorAssetMarkup,
  resolveOpenMapOperatorShortName,
  sanitizeOperatorSvgSource,
  toMetroWayfindingOperatorBrand,
} from '../../apps/web/lib/metro-operator-brand';
import { parseJsAssignmentLiteral } from '../../apps/web/lib/js-literal';
import {
  buildOpenMapSnapshotWithMeta,
  isOpenMapProjectSource,
  parseOpenMapCityLines,
  parseOpenMapCityRegistry,
  parseOpenMapCityStations,
  parseOpenMapProjectSource,
  sniffTransitNetworkProjectFormat,
} from '../../apps/web/lib/openmap-transit-network';
import {
  hasUnopenedTransitNetworkTopology,
  summarizeUnopenedTransitNetworkTopology,
  withUnopenedTransitNetworkTopology,
} from '../../apps/web/lib/material-transit-network-view';
import { listMaterialTransitNetworkLineStations } from '../../apps/web/lib/rmp-transit-network';
import {
  buildOpenMapCityBundleFromSources,
  clearOpenMapCitySourceCache,
  listOpenMapCities,
  loadOpenMapCityBundle,
  OPENMAP_LICENSE_URL,
  OPENMAP_OFFICIAL_BASE_URL,
} from '../../apps/web/lib/openmap-city-source';
import {
  isOpenMapLocalAdminSession,
  normalizeOpenMapLocalBaseUrl,
  OPENMAP_LOCAL_BASE_URL_ENV,
  readOpenMapLocalBaseUrlValue,
  resolveOpenMapLocalSource,
  resolveOpenMapSourceResponseHeaders,
} from '../../apps/web/lib/openmap-local-source';
import {
  buildOpenMapStationProfiles,
  deriveAccessibleElevatorExitCodes,
  parseOpenMapCityStationExits,
  parseOpenMapCityStationFacilities,
} from '../../apps/web/lib/openmap-station-profiles';
import {
  flattenOpenMapOpeningHistory,
  parseOpenMapOpeningHistory,
  parseOpenMapOpeningSchedule,
} from '../../apps/web/lib/openmap-opening-schedule';
import { createMaterialTransitNetworkSample } from '../../apps/web/lib/material-transit-network-sample';
import { openMapCityFixtures } from './fixtures/openmap-city-fixtures';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}`);
  }
}
function checkThrows(name: string, action: () => unknown) {
  try {
    action();
    check(name, false);
  } catch {
    check(name, true);
  }
}

// ---------------------------------------------------------------------------
// 1. JS 字面量解析
// ---------------------------------------------------------------------------
const literalSource = `
  // 城市注册表
  const CITY_REGISTRY = {
    "alpha": {
      id: "alpha",
      name: "甲城",
      stationCount: 12,
      scale: 7 / 5.4,
      maintainers: [{ name: "A", role: "城市主理人" }],
      svglogo: '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>',
      // 行内注释
    },
    beta: { id: "beta", name: "乙城", status: "offline" },
  };
`;
const registryLiteral = parseJsAssignmentLiteral(literalSource, 'CITY_REGISTRY') as Record<
  string,
  Record<string, unknown>
>;
check('JS 字面量：解析无引号键对象', registryLiteral?.beta?.name === '乙城');
check(
  'JS 字面量：支持 7 / 5.4 这类数字算式',
  Math.abs((registryLiteral?.alpha?.scale as number) - 7 / 5.4) < 1e-9,
);
check(
  'JS 字面量：单引号字符串里的双引号与斜杠不误判注释',
  typeof registryLiteral?.alpha?.svglogo === 'string' &&
    (registryLiteral.alpha.svglogo as string).includes('http://www.w3.org'),
);

// ---------------------------------------------------------------------------
// 2. 官方城市目录解析 + 快照投影
// ---------------------------------------------------------------------------
const stationsSource = `
  const stationsData = {
    S1: { type: 'dot', x: 0, y: 0, cn: '甲站', en: 'JIEA' },
    S2: { type: 'tsf', x: 100, y: 0, cn: '乙站', en: 'YIZHAN' },
    S3: { type: 'no', x: 200, y: 0, cn: '丙站' },
    S4: { type: 'dot', x: 300, y: 0, cn: '丁站' },
  };
`;
const linesSource = `
  const linesData = [
    { id: 'L1', name: '1号线', color: '#78BE20', company: '甲公司', stationIds: ['S1', 'S2', 'S3', 'S4'] },
    { id: 'Rwy', name: '中国铁路', color: '#098BD6', company: '铁路局', stationIds: ['S4', 'S1'] },
  ];
`;
const registryEntries = parseOpenMapCityRegistry(literalSource);
check('官方目录：解析城市注册表条目', registryEntries.length === 2);
check('官方目录：按中文名排序', registryEntries[0]?.name === '甲城');
check(
  '官方目录：解析 svglogo（CGoUI 未收录城市的 logo 兜底）',
  registryEntries.find((entry) => entry.id === 'alpha')?.svgLogo?.includes('http://www.w3.org') ===
    true && registryEntries.find((entry) => entry.id === 'beta')?.svgLogo === undefined,
);

const cityStations = parseOpenMapCityStations(stationsSource);
const cityLines = parseOpenMapCityLines(linesSource);
check('官方城市数据：车站数量', cityStations.length === 4);
check('官方城市数据：线路运营公司', cityLines[0]?.company === '甲公司');

const built = buildOpenMapSnapshotWithMeta({
  cityId: 'alpha',
  stations: cityStations,
  lines: cityLines,
});
check('快照投影：成功生成', Boolean(built));
check('快照投影：跳过未开通车站（3 站）', built?.snapshot.nodes.length === 3);
check('快照投影：跳过未开通站后线路跨站连接不断裂', built?.snapshot.edges.length === 3);
check('快照投影：线路键带城市前缀', built?.snapshot.lineNames?.[0]?.lineKey === 'alpha:L1');
check('快照投影：线路名保留', built?.snapshot.lineNames?.[0]?.name === '1号线');
check('快照投影：运营公司保留', built?.lineCompanies[0]?.company === '甲公司');
check('快照投影：format=openmap', built?.snapshot.format === 'openmap');
check(
  '快照投影：节点换乘线路归并',
  built?.snapshot.nodes.find((node) => node.id === 'S2')?.lineKeys.length === 1,
);
check(
  '快照投影：schema 接受 openmap 快照',
  materialTransitNetworkSnapshotSchema.safeParse(built?.snapshot).success,
);

// ---------------------------------------------------------------------------
// 2b. 未开通区段：已开通视图 vs 完整拓扑
// ---------------------------------------------------------------------------
function lineStationNames(snapshot: MaterialTransitNetworkSnapshot, lineKey: string): string[] {
  return listMaterialTransitNetworkLineStations(snapshot, lineKey).map((station) => station.name);
}
function edgePairs(snapshot: MaterialTransitNetworkSnapshot): string[] {
  return snapshot.edges.map((edge) => [edge.source, edge.target].sort().join('|'));
}

assert.ok(built, '城市 fixture 应能生成快照');
const openMapSnapshot = built.snapshot;
const unopenedTopology = openMapSnapshot.unopenedTopology;
assert.ok(unopenedTopology, '含暂缓开通站的城市应带完整拓扑');
check('未开通拓扑：有暂缓开通站时快照带 unopenedTopology', Boolean(unopenedTopology));
check('未开通拓扑：skippedStationCount 只统计暂缓开通站', built.skippedStationCount === 1);
check('未开通拓扑：build 结果暴露未开通车站数', built.unopenedStationCount === 1);
check(
  '已开通视图：不含暂缓开通站',
  openMapSnapshot.nodes.every((node) => node.id !== 'S3'),
);
check('完整拓扑：包含全部 4 个车站', unopenedTopology.nodes.length === 4);
check(
  '完整拓扑：暂缓开通站 operationStatus=planned',
  unopenedTopology.nodes.find((node) => node.id === 'S3')?.operationStatus === 'planned',
);
check(
  '完整拓扑：普通站不写 operationStatus（仍按 operating 解释）',
  unopenedTopology.nodes
    .filter((node) => node.id !== 'S3')
    .every((node) => node.operationStatus === undefined),
);
check('完整拓扑：按站序相邻连边共 4 条', unopenedTopology.edges.length === 4);
check(
  '已开通视图：跨过暂缓开通站直连（S2—S4）',
  edgePairs(openMapSnapshot).includes('S2|S4') && !edgePairs(openMapSnapshot).includes('S2|S3'),
);
check(
  '完整拓扑：相邻站之间都有边、不跨站直连（S2—S3—S4）',
  edgePairs(unopenedTopology).includes('S2|S3') &&
    edgePairs(unopenedTopology).includes('S3|S4') &&
    !edgePairs(unopenedTopology).includes('S2|S4'),
);
check(
  '完整拓扑：节点换乘线路与已开通视图口径一致',
  unopenedTopology.nodes.find((node) => node.id === 'S4')?.lineKeys.length === 2,
);

const mergedCitySnapshot = withUnopenedTransitNetworkTopology(openMapSnapshot);
check(
  'helper：hasUnopenedTransitNetworkTopology 识别完整拓扑',
  hasUnopenedTransitNetworkTopology(openMapSnapshot),
);
check(
  'helper：合并后节点/边换成完整拓扑',
  mergedCitySnapshot.nodes.length === 4 && mergedCitySnapshot.edges.length === 4,
);
check(
  'helper：合并保留 format/version/lineNames 等字段且不改入参',
  mergedCitySnapshot.format === 'openmap' &&
    mergedCitySnapshot.version === openMapSnapshot.version &&
    mergedCitySnapshot.lineNames === openMapSnapshot.lineNames &&
    openMapSnapshot.nodes.length === 3,
);
check(
  'helper：合并后线路站序包含未开通站',
  JSON.stringify(lineStationNames(mergedCitySnapshot, 'alpha:L1')) ===
    JSON.stringify(['甲站', '乙站', '丙站', '丁站']),
);
check(
  'helper：未合并时线路站序只有已开通站',
  JSON.stringify(lineStationNames(openMapSnapshot, 'alpha:L1')) ===
    JSON.stringify(['甲站', '乙站', '丁站']),
);
check(
  'helper：summarize 统计未开通车站数与线路数',
  JSON.stringify(summarizeUnopenedTransitNetworkTopology(openMapSnapshot)) ===
    JSON.stringify({ stations: 1, lines: 1 }),
);

// 站名真源在已开通视图：项目重命名接口只写 snapshot.nodes，完整拓扑里的旧站名要被覆盖。
const renamedOpenedSnapshot: MaterialTransitNetworkSnapshot = {
  ...openMapSnapshot,
  nodes: openMapSnapshot.nodes.map((node) =>
    node.id === 'S2' ? { ...node, names: ['乙站新名'] } : node,
  ),
};
const renamedMergedSnapshot = withUnopenedTransitNetworkTopology(renamedOpenedSnapshot);
const renamedMergedNodes = new Map(renamedMergedSnapshot.nodes.map((node) => [node.id, node]));
check(
  'helper：合并时用已开通视图站名覆盖完整拓扑同名站（未开通站名与 planned 状态不变）',
  JSON.stringify(renamedMergedNodes.get('S2')?.names) === JSON.stringify(['乙站新名']) &&
    JSON.stringify(renamedMergedNodes.get('S3')?.names) === JSON.stringify(['丙站']) &&
    renamedMergedNodes.get('S3')?.operationStatus === 'planned' &&
    JSON.stringify(openMapSnapshot.nodes.find((node) => node.id === 'S2')?.names) ===
      JSON.stringify(['乙站', 'YIZHAN']),
);
check(
  'helper：重命名后合并的线路站序使用新站名',
  JSON.stringify(lineStationNames(renamedMergedSnapshot, 'alpha:L1')) ===
    JSON.stringify(['甲站', '乙站新名', '丙站', '丁站']),
);
check(
  'helper：重命名后再次合并结果不变（幂等）',
  JSON.stringify(withUnopenedTransitNetworkTopology(renamedMergedSnapshot)) ===
    JSON.stringify(renamedMergedSnapshot),
);

// 没有暂缓开通站的城市：不产生 unopenedTopology，helper 原样返回。
const noUnopenedBuilt = buildOpenMapSnapshotWithMeta({
  cityId: 'alpha',
  stations: cityStations.filter((station) => station.type !== 'no'),
  lines: cityLines,
});
const noUnopenedSnapshot = noUnopenedBuilt?.snapshot;
check(
  '未开通拓扑：没有暂缓开通站时不写该字段',
  noUnopenedSnapshot !== undefined && noUnopenedSnapshot.unopenedTopology === undefined,
);
check(
  '未开通拓扑：没有暂缓开通站时 unopenedStationCount 为 0',
  noUnopenedBuilt?.unopenedStationCount === 0,
);
check(
  'helper：无完整拓扑时原样返回入参对象',
  Boolean(noUnopenedSnapshot) &&
    withUnopenedTransitNetworkTopology(noUnopenedSnapshot!) === noUnopenedSnapshot,
);
check(
  'helper：无完整拓扑时 has... 为 false、summarize 全为 0',
  !hasUnopenedTransitNetworkTopology(noUnopenedSnapshot) &&
    JSON.stringify(summarizeUnopenedTransitNetworkTopology(noUnopenedSnapshot!)) ===
      JSON.stringify({ stations: 0, lines: 0 }),
);
check(
  '未开通拓扑：没有可用已开通车站时仍返回 undefined（不单独产出完整拓扑）',
  buildOpenMapSnapshotWithMeta({
    cityId: 'underground-city',
    stations: [
      { id: 'U1', type: 'no', x: 0, y: 0, cn: '甲站' },
      { id: 'U2', type: 'no', x: 100, y: 0, cn: '乙站' },
    ],
    lines: [{ id: 'L1', name: '1号线', color: '#78BE20', stationIds: ['U1', 'U2'] }],
  }) === undefined,
);

// 换乘未开通站（如苏州 4/7 号线共用的莫阳）：lineKeys 有多个，线路数要按 lineKey 去重。
const sharedTransferBuilt = buildOpenMapSnapshotWithMeta({
  cityId: 'gamma',
  stations: [
    { id: 'A', type: 'dot', x: 0, y: 0, cn: '甲站' },
    { id: 'B', type: 'dot', x: 100, y: 0, cn: '乙站' },
    { id: 'X', type: 'no', x: 200, y: 0, cn: '丙站' },
    { id: 'M', type: 'no', x: 300, y: 0, cn: '莫阳' },
    { id: 'Y', type: 'no', x: 400, y: 0, cn: '阳澄湖' },
    { id: 'C', type: 'dot', x: 500, y: 0, cn: '丁站' },
    { id: 'D', type: 'dot', x: 600, y: 0, cn: '己站' },
  ],
  lines: [
    { id: 'L4', name: '4号线', color: '#78BE20', stationIds: ['A', 'B', 'X', 'M'] },
    { id: 'L7', name: '7号线', color: '#E4002B', stationIds: ['M', 'Y', 'C', 'D'] },
  ],
});
assert.ok(sharedTransferBuilt, '换乘未开通站 fixture 应能生成快照');
const sharedTransferSnapshot = sharedTransferBuilt.snapshot;
check(
  '换乘未开通站：完整拓扑包含全部 7 站、6 条相邻边',
  sharedTransferSnapshot.unopenedTopology?.nodes.length === 7 &&
    sharedTransferSnapshot.unopenedTopology?.edges.length === 6,
);
check(
  '换乘未开通站：summarize 线路数按 lineKey 去重',
  JSON.stringify(summarizeUnopenedTransitNetworkTopology(sharedTransferSnapshot)) ===
    JSON.stringify({ stations: 3, lines: 2 }),
);
const sharedTransferMerged = withUnopenedTransitNetworkTopology(sharedTransferSnapshot);
check(
  '换乘未开通站：合并后 4 号线站序完整',
  JSON.stringify(lineStationNames(sharedTransferMerged, 'gamma:L4')) ===
    JSON.stringify(['甲站', '乙站', '丙站', '莫阳']),
);
check(
  '换乘未开通站：合并后 7 号线站序完整',
  JSON.stringify(lineStationNames(sharedTransferMerged, 'gamma:L7')) ===
    JSON.stringify(['莫阳', '阳澄湖', '丁站', '己站']),
);
check(
  '换乘未开通站：已开通视图仍只有已开通区段',
  sharedTransferSnapshot.nodes.length === 4 && sharedTransferSnapshot.edges.length === 2,
);

// 整条线路都暂缓开通：已开通视图只有其它线路，完整拓扑才能渲染该线路。
const fullyUnopenedBuilt = buildOpenMapSnapshotWithMeta({
  cityId: 'delta',
  stations: [
    { id: 'P1', type: 'dot', x: 0, y: 0, cn: '甲站' },
    { id: 'P2', type: 'dot', x: 100, y: 0, cn: '乙站' },
    { id: 'U1', type: 'no', x: 200, y: 0, cn: '丙站' },
    { id: 'U2', type: 'no', x: 300, y: 0, cn: '丁站' },
  ],
  lines: [
    { id: 'L1', name: '1号线', color: '#78BE20', stationIds: ['P1', 'P2'] },
    { id: 'L2', name: '2号线', color: '#E4002B', stationIds: ['U1', 'U2'] },
  ],
});
assert.ok(fullyUnopenedBuilt, '整条未开通线路 fixture 应能生成快照');
const fullyUnopenedSnapshot = fullyUnopenedBuilt.snapshot;
check(
  '整条未开通线路：完整拓扑含 4 站 2 边',
  fullyUnopenedSnapshot.unopenedTopology?.nodes.length === 4 &&
    fullyUnopenedSnapshot.unopenedTopology?.edges.length === 2,
);
check(
  '整条未开通线路：schema 接受（lineNames 可引用只出现在完整拓扑的线路）',
  materialTransitNetworkSnapshotSchema.safeParse(fullyUnopenedSnapshot).success,
);
check(
  '整条未开通线路：合并后 2 号线站序可用',
  JSON.stringify(
    lineStationNames(withUnopenedTransitNetworkTopology(fullyUnopenedSnapshot), 'delta:L2'),
  ) === JSON.stringify(['丙站', '丁站']),
);

const operatorsFromCity = buildServerNetworkOperators([
  { lineKey: 'alpha:L1', operator: '临东地铁集团有限公司' },
  { lineKey: 'alpha:L2', operator: '未登记客运公司' },
]);
check(
  '运营单位：服务器线网解析已登记品牌',
  operatorsFromCity?.operators[0]?.id === 'lindong-metro',
);
check(
  '运营单位：服务器线网为未登记品牌生成字标',
  Boolean(operatorsFromCity?.operators[1]?.wordmark),
);
check(
  '运营单位：线路绑定保留',
  operatorsFromCity?.lineOperators?.length === 2 &&
    operatorsFromCity.lineOperators[1]?.operatorIds.length === 1,
);

// ---------------------------------------------------------------------------
// 3. OpenMap 工程 JSON
// ---------------------------------------------------------------------------
const projectSource = JSON.stringify({
  version: 1,
  canvas: { width: 1000, height: 1000 },
  nodes: {
    N1: { id: 'N1', x: 0, y: 0, cn: '甲站', en: 'A', type: 'dot' },
    N2: { id: 'N2', x: 100, y: 0, cn: '乙站', en: 'B', type: 'tsf' },
    N3: { id: 'N3', x: 200, y: 0, cn: '丙站', type: 'no' },
  },
  segments: [
    {
      id: 'seg1',
      lineId: 'L1',
      points: [
        { x: 0, y: 0, nid: 'N1' },
        { x: 100, y: 0, nid: 'N2' },
      ],
    },
  ],
  lines: [{ id: 'L1', name: '1号线', color: '#78BE20', stationIds: ['N1', 'N2', 'N3'] }],
});
check('格式嗅探：识别 OpenMap 工程', isOpenMapProjectSource(projectSource));
check('格式嗅探：返回 openmap', sniffTransitNetworkProjectFormat(projectSource) === 'openmap');
check(
  '格式嗅探：识别 RMP 工程',
  sniffTransitNetworkProjectFormat(
    JSON.stringify({ version: 77, graph: { nodes: [], edges: [] } }),
  ) === 'rmp',
);
const projectSnapshot = parseOpenMapProjectSource(projectSource);
check('工程 JSON：跳过未开通站', projectSnapshot.nodes.length === 2);
check('工程 JSON：线路名', projectSnapshot.lineNames?.[0]?.name === '1号线');
check('工程 JSON：format=openmap', projectSnapshot.format === 'openmap');
checkThrows('工程 JSON：版本过高拒绝', () =>
  parseOpenMapProjectSource(JSON.stringify({ version: 2, nodes: {}, lines: [] })),
);

// ---------------------------------------------------------------------------
// 4. 运营单位品牌（wordmark / logo）
// ---------------------------------------------------------------------------
const wordmark = composeOperatorWordmarkSvg({
  name: '临东地铁集团有限公司',
  nameEn: 'Lindong Metro Group Co., Ltd.',
  logoSvg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="currentColor"/></svg>',
});
check('wordmark：输出 SVG', wordmark.svg.startsWith('<svg') && wordmark.svg.endsWith('</svg>'));
check('wordmark：包含中文名', wordmark.svg.includes('临东地铁集团有限公司'));
check('wordmark：包含英文名', wordmark.svg.includes('LINDONG METRO GROUP'));
check('wordmark：返回 logo 裁剪框', Boolean(wordmark.logoBox && wordmark.logoBox.width > 0));
const croppedLogo = parseOperatorAssetMarkup({ cropFromWordmark: wordmark.logoBox }, wordmark.svg);
check('logo：从 wordmark 裁剪后 viewBox 正确', croppedLogo?.viewBox.startsWith('8 12 72 72'));
check('logo：裁剪不复制内容', Boolean(croppedLogo?.content.includes('临东地铁集团有限公司')));
check(
  'viewBox 裁剪：拒绝零宽',
  cropMetroWayfindingSvgMarkup(
    { viewBox: '0 0 10 10', content: '<path/>' },
    {
      x: 0,
      y: 0,
      width: 0,
      height: 10,
    },
  ) === undefined,
);

const builtinOperators = getShenyangSampleOperators();
check('示例线网：运营单位为沈阳地铁', builtinOperators.operators[0]?.id === 'shenyang-metro');
check('示例线网：中英文名齐全', Boolean(builtinOperators.operators[0]?.nameEn));
check('示例线网：线路绑定覆盖 6 条线', builtinOperators.lineOperators?.length === 6);
const parsedBrand = builtinOperators.operators[0]
  ? toMetroWayfindingOperatorBrand(builtinOperators.operators[0]!)
  : undefined;
check('品牌投影：wordmark 可解析', Boolean(parsedBrand?.wordmark?.viewBox));
check('品牌投影：logo 可解析', Boolean(parsedBrand?.logo?.viewBox));
// 沈阳地铁使用按官方版式描制的矢量字标：181×51 字标、0 0 51 51 的 logo 裁剪，
// 黑色文字收敛为 currentColor，品牌红/灰保留。
check(
  '沈阳地铁：字标为 181×51 矢量版',
  parsedBrand?.wordmark?.viewBox === '0 0 181 51' &&
    Boolean(parsedBrand.wordmark?.content.includes('currentColor')) &&
    Boolean(parsedBrand.wordmark?.content.includes('#CD0F1B')),
);
check('沈阳地铁：logo 从字标图形区裁剪（0 0 51 51）', parsedBrand?.logo?.viewBox === '0 0 51 51');

// OpenMap 运营单位名称：工商全称 → 导视牌简称（2026-11-30）。
check(
  'OpenMap 运营单位简称：工商全称 → 「城市 + 业务」',
  resolveOpenMapOperatorShortName('北京市地铁运营有限公司', '北京') === '北京地铁' &&
    resolveOpenMapOperatorShortName('苏州市轨道交通集团有限公司', '苏州') === '苏州轨道交通' &&
    resolveOpenMapOperatorShortName('呼和浩特市城市轨道交通建设管理有限责任公司', '呼和浩特') ===
      '呼和浩特轨道交通',
);
check(
  'OpenMap 运营单位简称：带运营方差异的地区名保留（北京京港地铁）',
  resolveOpenMapOperatorShortName('北京京港地铁有限公司', '北京') === '北京京港地铁',
);
const openmapOperators = buildOpenMapCityOperators({
  cityId: 'beijing',
  cityName: '北京',
  lines: [{ lineKey: 'beijing:BJ1', company: '北京市地铁运营有限公司' }],
});
check(
  'OpenMap 运营单位：name 保留全称、shortName 用简称',
  openmapOperators?.operators[0]?.name === '北京市地铁运营有限公司' &&
    openmapOperators?.operators[0]?.shortName === '北京地铁',
);
check(
  'OpenMap 运营单位 wordmark 按简称拼版（不再印工商全称）',
  Boolean(openmapOperators?.operators[0]?.wordmark?.svg?.includes('北京地铁')) &&
    !openmapOperators?.operators[0]?.wordmark?.svg?.includes('运营有限公司'),
);
check(
  'OpenMap 运营单位 wordmark 补上英文（默认取报站线网名）',
  Boolean(openmapOperators?.operators[0]?.wordmark?.svg?.includes('BEIJING SUBWAY')),
);
const fallbackLogoOperators = buildOpenMapCityOperators({
  cityId: 'alpha',
  cityName: '甲城',
  cityLogoSvg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1h2v2H1z" fill="currentColor"/></svg>',
  lines: [{ lineKey: 'alpha:L1', company: '甲公司' }],
});
check(
  'OpenMap 运营单位：CGoUI 缺图标时用 svglogo 兜底',
  Boolean(fallbackLogoOperators?.operators[0]?.wordmark?.svg?.includes('M1 1h2v2H1z')),
);
const noViewBoxLogoOperators = buildOpenMapCityOperators({
  cityId: 'alpha',
  cityName: '甲城',
  // 官方自定义 svglogo 可能没有 viewBox（如呼和浩特），约定按 100×100 画布。
  cityLogoSvg:
    '<svg xmlns="http://www.w3.org/2000/svg"><path d="M50 0h2v100h-2z" fill="currentColor"/></svg>',
  lines: [{ lineKey: 'alpha:L1', company: '甲公司' }],
});
check(
  'OpenMap 运营单位：无 viewBox 的 svglogo 按 100×100 兜底',
  Boolean(noViewBoxLogoOperators?.operators[0]?.wordmark?.svg?.includes('viewBox="0 0 100 100"')) &&
    Boolean(noViewBoxLogoOperators?.operators[0]?.wordmark?.svg?.includes('M50 0h2v100h-2z')),
);
const pathWinsOperators = buildOpenMapCityOperators({
  cityId: 'alpha',
  cityName: '甲城',
  cityLogoPath: '<path d="M2 2h3v3H2z"/>',
  cityLogoSvg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1h2v2H1z" fill="currentColor"/></svg>',
  lines: [{ lineKey: 'alpha:L1', company: '甲公司' }],
});
check(
  'OpenMap 运营单位：CGoUI 图标优先于 svglogo',
  Boolean(pathWinsOperators?.operators[0]?.wordmark?.svg?.includes('M2 2h3v3H2z')) &&
    !pathWinsOperators?.operators[0]?.wordmark?.svg?.includes('M1 1h2v2H1z'),
);

// 导视牌版式内联 wordmark 后单字段会超过 16KB：layout 字段放宽到 256KB，其余字段仍限 16KB。
check(
  'schema：layout 字段放宽到 256KB（容纳内联字标）',
  materialInputRecordSchema.safeParse({ layout: 'x'.repeat(20_000) }).success,
);
check(
  'schema：layout 字段仍受 256KB 上限约束',
  materialInputRecordSchema.safeParse({ layout: 'x'.repeat(262_145) }).success === false,
);
check(
  'schema：普通文本字段仍限 16KB',
  materialInputRecordSchema.safeParse({ notes: 'x'.repeat(20_000) }).success === false,
);

const fallbackProfile = createFallbackOperatorProfile('某某轨道交通有限公司');
check('兜底品牌：生成字标', Boolean(fallbackProfile.wordmark?.svg));
check('兜底品牌：稳定 id', fallbackProfile.id.startsWith('auto-'));

// ---------------------------------------------------------------------------
// 5. SVG 白名单清洗
// ---------------------------------------------------------------------------
const goodSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10H0z" fill="currentColor"/></svg>';
const sanitized = sanitizeOperatorSvgSource(goodSvg);
check('清洗：接受简单矢量', sanitized.ok && sanitized.svg.includes('<path'));
check(
  '清洗：拒绝 script',
  sanitizeOperatorSvgSource('<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>').ok === false,
);
check(
  '清洗：拒绝事件属性',
  sanitizeOperatorSvgSource('<svg viewBox="0 0 1 1"><path onclick="x()" d="M0 0"/></svg>').ok ===
    false,
);
check(
  '清洗：拒绝外链',
  sanitizeOperatorSvgSource(
    '<svg viewBox="0 0 1 1"><image href="https://example.com/a.png"/></svg>',
  ).ok === false,
);
check(
  '清洗：拒绝缺 viewBox',
  sanitizeOperatorSvgSource('<svg><path d="M0 0"/></svg>').ok === false,
);

// ---------------------------------------------------------------------------
// 6. schema：supplement.operators
// ---------------------------------------------------------------------------
const supplementResult = materialTransitNetworkSupplementSchema.safeParse({
  operators: {
    operators: [
      {
        id: 'shenyang-metro',
        name: '沈阳地铁集团有限公司',
        nameEn: 'Shenyang Metro Group Co., Ltd.',
        wordmark: { svg: goodSvg },
        logo: { cropFromWordmark: { x: 8, y: 12, width: 72, height: 72 } },
      },
    ],
    lineOperators: [{ lineKey: 'shenyang:sy1', operatorIds: ['shenyang-metro'] }],
  },
});
check('schema：接受运营单位资料组', supplementResult.success);
check(
  'schema：拒绝无 svg 且无裁剪框的徽标',
  materialTransitNetworkSupplementSchema.safeParse({
    operators: { operators: [{ id: 'op', name: 'X', wordmark: {} }] },
  }).success === false,
);

// ---------------------------------------------------------------------------
// 7. schema：unopenedTopology / operationStatus
// ---------------------------------------------------------------------------
const projectCreateResult = materialTransitNetworkProjectCreateSchema.safeParse({
  fileName: 'alpha.json',
  snapshot: openMapSnapshot,
});
check(
  'schema：项目创建接受带完整拓扑的快照并原样保留字段',
  projectCreateResult.success &&
    projectCreateResult.data.snapshot.unopenedTopology?.nodes.length === 4,
);
const legacySnapshotInput = {
  format: 'rmp' as const,
  version: 77,
  nodes: [
    {
      id: 'n1',
      kind: 'station' as const,
      names: ['甲站'],
      x: 0,
      y: 0,
      lineKeys: ['l1'],
      lineColors: ['#78BE20'],
    },
    {
      id: 'n2',
      kind: 'station' as const,
      names: ['乙站'],
      x: 100,
      y: 0,
      lineKeys: ['l1'],
      lineColors: ['#78BE20'],
    },
  ],
  edges: [
    {
      id: 'e1',
      source: 'n1',
      target: 'n2',
      lineKeys: ['l1'],
      colors: ['#78BE20'],
      pathKind: 'simple' as const,
    },
  ],
};
check(
  'schema：旧快照（无 unopenedTopology / 无 operationStatus）仍合法',
  materialTransitNetworkSnapshotSchema.safeParse(legacySnapshotInput).success,
);
check(
  'schema：接受节点 operationStatus（operating/planned/closed）',
  (['operating', 'planned', 'closed'] as const).every(
    (status) =>
      materialTransitNetworkSnapshotSchema.safeParse({
        ...openMapSnapshot,
        nodes: openMapSnapshot.nodes.map((node) => ({ ...node, operationStatus: status })),
      }).success,
  ),
);
check(
  'schema：拒绝非法 operationStatus',
  materialTransitNetworkSnapshotSchema.safeParse({
    ...legacySnapshotInput,
    nodes: legacySnapshotInput.nodes.map((node, index) =>
      index === 0 ? { ...node, operationStatus: 'paused' } : node,
    ),
  }).success === false,
);
const tooManyUnopenedNodes = Array.from({ length: 2_001 }, (_value, index) => ({
  id: `u${index}`,
  kind: 'station' as const,
  names: [`未开通站${index}`],
  x: index,
  y: 0,
  lineKeys: ['l1'],
  lineColors: ['#78BE20'],
  operationStatus: 'planned' as const,
}));
check(
  'schema：拒绝超过 2,000 个节点的完整拓扑',
  materialTransitNetworkSnapshotSchema.safeParse({
    ...openMapSnapshot,
    unopenedTopology: {
      nodes: tooManyUnopenedNodes,
      edges: [
        {
          id: 'e1',
          source: 'u0',
          target: 'u1',
          lineKeys: ['l1'],
          colors: ['#78BE20'],
          pathKind: 'simple' as const,
        },
      ],
    },
  }).success === false,
);
check(
  'schema：拒绝超过 4,000 条边的完整拓扑',
  materialTransitNetworkSnapshotSchema.safeParse({
    ...openMapSnapshot,
    unopenedTopology: {
      nodes: tooManyUnopenedNodes.slice(0, 2),
      edges: Array.from({ length: 4_001 }, (_value, index) => ({
        id: `e${index}`,
        source: 'u0',
        target: 'u1',
        lineKeys: ['l1'],
        colors: ['#78BE20'],
        pathKind: 'simple' as const,
      })),
    },
  }).success === false,
);
check(
  'schema：拒绝完整拓扑里引用不存在节点的连接',
  materialTransitNetworkSnapshotSchema.safeParse({
    ...openMapSnapshot,
    unopenedTopology: {
      nodes: unopenedTopology.nodes,
      edges: [
        ...unopenedTopology.edges,
        {
          id: 'om-bad',
          source: 'S1',
          target: 'NOT_A_STATION',
          lineKeys: ['alpha:L1'],
          colors: ['#78BE20'],
          pathKind: 'unknown' as const,
        },
      ],
    },
  }).success === false,
);

// ---------------------------------------------------------------------------
// 8. 城市数据当前状态口径：出入口 / 设施 / 开通时刻 / 沿革终态
// ---------------------------------------------------------------------------
const FIXTURE_NOW = new Date('2026-11-29T12:00:00+08:00');
const FIXTURE_SOURCE_URL = 'https://centralgo.site/dev/openmap';

function buildFixtureBundle(cityId: string) {
  const fixture = openMapCityFixtures[cityId]!;
  return buildOpenMapCityBundleFromSources({
    city: fixture.city,
    files: fixture.files,
    sourceUrl: FIXTURE_SOURCE_URL,
    now: FIXTURE_NOW,
    fetchedAt: '2026-11-29T04:00:00.000Z',
  });
}

function sortedIds(ids: readonly string[]): string[] {
  return [...ids].sort();
}

function lineKeysOf(snapshot: MaterialTransitNetworkSnapshot): string[] {
  return (snapshot.lineNames ?? []).map((line) => line.lineKey);
}

function plannedNodeIds(bundle: ReturnType<typeof buildFixtureBundle>): string[] {
  return (bundle.snapshot.unopenedTopology?.nodes ?? [])
    .filter((node) => node.operationStatus === 'planned')
    .map((node) => node.id);
}

// 8a. 沈阳 fixture：出入口/设施 → 站内资料 + Rwy/SYM06 取舍。
const shenyangBundle = buildFixtureBundle('shenyang');
const shenyangSnapshot = shenyangBundle.snapshot;
const shenyangProfiles = shenyangBundle.supplement?.stations ?? [];
check(
  '城市 bundle：可选数据文件标志完整（沈阳 exits/facilities/opening/notopen/history）',
  shenyangBundle.dataFiles.exits &&
    shenyangBundle.dataFiles.facilities &&
    shenyangBundle.dataFiles.openingSchedule &&
    shenyangBundle.dataFiles.notOpenLines &&
    shenyangBundle.dataFiles.openingHistory,
);
check(
  '城市 bundle：默认快照只含已开通车站（7 站）',
  JSON.stringify(sortedIds(shenyangSnapshot.nodes.map((node) => node.id))) ===
    JSON.stringify(sortedIds(['0101', '0102', '0103', '0104', '0105', 'T01', 'T02'])),
);
check(
  '城市 bundle：整线未开通线路不进 lineNames（SYM06）',
  !lineKeysOf(shenyangSnapshot).includes('shenyang:SYM06'),
);
check(
  '城市 bundle：装饰线路 Rwy 不进 lineNames / lineCompanies',
  !lineKeysOf(shenyangSnapshot).includes('shenyang:Rwy') &&
    !shenyangBundle.lineCompanies.some((item) => item.lineKey === 'shenyang:Rwy'),
);
check(
  '城市 bundle：部分开通的线路与有轨线路保留线路名（SYM01 / SYM03 / HNT5）',
  ['shenyang:SYM01', 'shenyang:SYM03', 'shenyang:HNT5'].every((lineKey) =>
    lineKeysOf(shenyangSnapshot).includes(lineKey),
  ),
);
check(
  '城市 bundle：默认快照不含未开通站与国铁散点',
  ['0601', '0602', 'R01', 'R02'].every(
    (id) => !shenyangSnapshot.nodes.some((node) => node.id === id),
  ),
);
check(
  '城市 bundle：完整拓扑补 2 个 planned 未开通站（SYM06）',
  JSON.stringify(sortedIds(plannedNodeIds(shenyangBundle))) === JSON.stringify(['0601', '0602']),
);
check(
  '城市 bundle：完整拓扑仍不含装饰线路散点（Rwy）',
  !(shenyangSnapshot.unopenedTopology?.nodes ?? []).some((node) => node.id.startsWith('R')),
);
check(
  '城市 bundle：unopenedStationCount / skippedStationCount = 2',
  shenyangBundle.unopenedStationCount === 2 && shenyangBundle.skippedStationCount === 2,
);
check(
  '解析：data_exits 按 _STATION_EXITS 后缀识别变量名',
  Object.keys(parseOpenMapCityStationExits(openMapCityFixtures.shenyang!.files.exits)).length === 3,
);
check(
  '解析：缺失可选文件返回空对象、不报错',
  Object.keys(parseOpenMapCityStationExits(undefined)).length === 0 &&
    Object.keys(parseOpenMapCityStationFacilities(undefined)).length === 0,
);
check(
  '解析：HOHHOT_STATION_LEVEL_MAP 不是设施文件（按无设施处理）',
  Object.keys(
    parseOpenMapCityStationFacilities(
      'const HOHHOT_STATION_LEVEL_MAP = { "M101": "https://example.test/a.png" };',
    ),
  ).length === 0,
);
check(
  '设施推导：只把「地面-站厅」段的出口算无障碍电梯',
  JSON.stringify([
    ...deriveAccessibleElevatorExitCodes({
      facilities: parseOpenMapCityStationFacilities(openMapCityFixtures.shenyang!.files.facilities)[
        '0101'
      ],
      exitCodes: ['A', 'B', 'C'],
    }),
  ]) === JSON.stringify(['A']),
);

const shisanProfile = shenyangProfiles.find((profile) => profile.nodeId === '0101');
const qingnianProfile = shenyangProfiles.find((profile) => profile.nodeId === '0102');
const qingnianJieProfile = shenyangProfiles.find((profile) => profile.nodeId === '0103');
check(
  '站内资料：出口 name→code、desc→description、order 保持原顺序',
  JSON.stringify(shisanProfile?.exits?.map((exit) => [exit.code, exit.order])) ===
    JSON.stringify([
      ['A', 0],
      ['B', 1],
      ['C', 2],
    ]),
);
check(
  '站内资料：closed→status:closed，无坐标口保留',
  shisanProfile?.exits?.find((exit) => exit.code === 'C')?.status === 'closed' &&
    shisanProfile?.exits?.find((exit) => exit.code === 'A')?.status === 'open' &&
    shisanProfile?.exits?.length === 3,
);
check(
  '站内资料：bearing→orientation（北→N、东南→SE）',
  shisanProfile?.exits?.find((exit) => exit.code === 'A')?.orientation === 'N' &&
    shisanProfile?.exits?.find((exit) => exit.code === 'B')?.orientation === 'SE',
);
check(
  '站内资料：方位占位描述改用 roads，人工描述保持原文',
  shisanProfile?.exits?.find((exit) => exit.code === 'A')?.description ===
    '元江街 路东，赤山路 路北' &&
    shisanProfile?.exits?.find((exit) => exit.code === 'B')?.description ===
      '中华路 路北/胜利北街 路东',
);
check(
  '站内资料：elevator「地面-站厅 X出入口」→ hasAccessibleElevator + facilities',
  shisanProfile?.exits?.find((exit) => exit.code === 'A')?.hasAccessibleElevator === true &&
    shisanProfile?.exits?.find((exit) => exit.code === 'A')?.facilities?.[0]?.symbolIcon ===
      'elevator' &&
    shisanProfile?.exits?.find((exit) => exit.code === 'B')?.hasAccessibleElevator === undefined,
);
check(
  '站内资料：「地面-过街通道-站厅 X出入口」同样推导无障碍电梯，其它口不误标',
  qingnianProfile?.exits?.find((exit) => exit.code === 'D')?.hasAccessibleElevator === true &&
    qingnianProfile?.exits?.find((exit) => exit.code === 'A')?.hasAccessibleElevator === undefined,
);
check(
  '站内资料：「站厅-站台 X出入口」站内段不推成出口无障碍电梯',
  qingnianJieProfile?.exits?.find((exit) => exit.code === 'A')?.hasAccessibleElevator === undefined,
);
check(
  '站内资料：多线共用口按 lineGroups 分到两条线，平铺 exits 去重',
  qingnianProfile?.lineGroups?.length === 2 &&
    JSON.stringify(qingnianProfile.lineGroups.map((group) => group.lineKey)) ===
      JSON.stringify(['shenyang:SYM01', 'shenyang:SYM02']) &&
    qingnianProfile.lineGroups.every((group) =>
      ['A', 'D'].every((code) => group.exits.some((exit) => exit.code === code)),
    ) &&
    qingnianProfile?.exits?.length === 2,
);
check(
  '站内资料：landmarks 保留，schema 接受新增可选字段',
  JSON.stringify(shisanProfile?.exits?.find((exit) => exit.code === 'C')?.landmarks) ===
    JSON.stringify(['兴华公园']) &&
    materialTransitNetworkSupplementSchema.safeParse(shenyangBundle.supplement).success,
);

// 8b. 长春 fixture：开通时刻（已过点/未到点）+ 沿革终态 + 幽灵点 + 部分未开通。
const changchunBundle = buildFixtureBundle('changchun');
const changchunSnapshot = changchunBundle.snapshot;
check(
  '开通时刻：已过点条目应用、未到点条目保持未开通（不抢跑）',
  JSON.stringify(changchunBundle.dataStatus.appliedOpeningScheduleIds) ===
    JSON.stringify(['CCM04-past']) &&
    JSON.stringify(changchunBundle.dataStatus.pendingOpeningScheduleIds) ===
      JSON.stringify(['CCM05-future']),
);
check(
  '开通时刻：已过点区段的 type:"no" 车站转正（0401）',
  changchunSnapshot.nodes.some((node) => node.id === '0401') &&
    changchunSnapshot.nodes.find((node) => node.id === '0401')?.operationStatus === undefined,
);
check(
  '开通时刻：未到点区段车站不进入已开通视图（0508），只在完整拓扑 planned',
  !changchunSnapshot.nodes.some((node) => node.id === '0508') &&
    plannedNodeIds(changchunBundle).includes('0508'),
);
check(
  '开通沿革：removed 是终态、不进任何视图（0323 辽宁路）',
  !changchunSnapshot.nodes.some((node) => node.id === '0323') &&
    !(changchunSnapshot.unopenedTopology?.nodes ?? []).some((node) => node.id === '0323'),
);
check(
  '开通沿革：suspended 且没有更晚 open 视为关闭（0324 芙蓉桥）',
  !changchunSnapshot.nodes.some((node) => node.id === '0324') &&
    !(changchunSnapshot.unopenedTopology?.nodes ?? []).some((node) => node.id === '0324'),
);
check(
  '开通沿革：suspended 后有更晚 open 的车站正常保留（0325 西安桥）',
  changchunSnapshot.nodes.some((node) => node.id === '0325'),
);
check(
  '开通沿革：CGO_OFFSTATION_PLATFORMS 幽灵站台点不进任何视图（0124A）',
  !changchunSnapshot.nodes.some((node) => node.id === '0124A') &&
    !(changchunSnapshot.unopenedTopology?.nodes ?? []).some((node) => node.id === '0124A'),
);
check(
  '排除口径：部分未开通线路保留已开通区段，整线未开通线路不进 lineNames',
  JSON.stringify(lineKeysOf(changchunSnapshot)) ===
    JSON.stringify(['changchun:CCM03', 'changchun:CCM04']),
);
check(
  '排除口径：data_notopen 生效条目与暂缓站状态可审计',
  JSON.stringify(changchunBundle.dataStatus.unopenedLineIds) === JSON.stringify(['CCM05']) &&
    changchunBundle.dataStatus.heldStationIds.length === 0,
);
const changchunMerged = withUnopenedTransitNetworkTopology(changchunSnapshot);
check(
  '合并 helper：打开「计入未开通区段」只补 planned 站，已关闭/演示站仍不出现',
  changchunMerged.nodes.some((node) => node.id === '0508') &&
    changchunMerged.nodes.find((node) => node.id === '0508')?.operationStatus === 'planned' &&
    ['0323', '0324', '0124A'].every((id) => !changchunMerged.nodes.some((node) => node.id === id)),
);
check(
  '开通时刻：holdStations 在区段开通时仍保持未开通（注入 2028 年基准）',
  (() => {
    const futureBundle = buildOpenMapCityBundleFromSources({
      city: openMapCityFixtures.changchun!.city,
      files: openMapCityFixtures.changchun!.files,
      sourceUrl: FIXTURE_SOURCE_URL,
      now: new Date('2028-11-29T12:00:00+08:00'),
      fetchedAt: '2026-11-29T04:00:00.000Z',
    });
    return (
      futureBundle.dataStatus.appliedOpeningScheduleIds.includes('CCM05-future') &&
      futureBundle.dataStatus.heldStationIds.includes('0508') &&
      plannedNodeIds(futureBundle).includes('0508') &&
      futureBundle.dataStatus.unopenedLineIds.length === 0
    );
  })(),
);
check(
  'dataStatus：排除对象可审计、无降级输入',
  JSON.stringify(sortedIds(changchunBundle.dataStatus.excludedStationIds)) ===
    JSON.stringify(sortedIds(['0323', '0324', '0124A'])) &&
    changchunBundle.dataStatus.degradedInputs.length === 0,
);

// 8c. 大连 fixture：出口缺 lines 字段的兜底 + 4 号线部分未开通。
const dalianBundle = buildFixtureBundle('dalian');
const dalianSnapshot = dalianBundle.snapshot;
const dalianProfile = (dalianBundle.supplement?.stations ?? []).find(
  (profile) => profile.nodeId === '0101',
);
check(
  '部分未开通线路：大连 4 号线保留已开通区段与线路名',
  JSON.stringify(sortedIds(dalianSnapshot.nodes.map((node) => node.id))) ===
    JSON.stringify(['0101', '0102']) &&
    lineKeysOf(dalianSnapshot).includes('dalian:DLM04') &&
    JSON.stringify(sortedIds(plannedNodeIds(dalianBundle))) === JSON.stringify(['0413', '0414']),
);
check(
  '数据缺口兜底：data_exits 缺 lines 字段时单线站全部归该线路组',
  dalianProfile?.lineGroups?.length === 1 &&
    dalianProfile.lineGroups[0]?.lineKey === 'dalian:DLM04' &&
    dalianProfile.exits?.length === 2,
);
check(
  '数据缺口兜底：无坐标口照常保留、设施位置段无出口编号时不猜无障碍电梯',
  dalianProfile?.exits?.every((exit) => exit.hasAccessibleElevator === undefined) === true &&
    (dalianBundle.supplement?.stations ?? []).some((profile) =>
      profile.exits?.some((exit) => exit.code === 'A' && exit.description === '大连北站南广场'),
    ),
);

// 8d. 哈尔滨 / 呼和浩特 fixture：缺文件不报错、纯字面量拼接可解析、执行表达式仍降级。
const harbinBundle = buildFixtureBundle('harbin');
check(
  '缺文件城市：哈尔滨没有 facilities/opening/notopen/history 也不报错',
  !harbinBundle.dataFiles.facilities &&
    !harbinBundle.dataFiles.openingSchedule &&
    !harbinBundle.dataFiles.notOpenLines &&
    !harbinBundle.dataFiles.openingHistory &&
    harbinBundle.snapshot.nodes.length === 4 &&
    lineKeysOf(harbinBundle.snapshot).includes('harbin:HBM01'),
);
check(
  '缺文件城市：哈尔滨出入口资料仍可生成（没有设施就不写无障碍电梯）',
  (harbinBundle.supplement?.stations ?? []).length === 1 &&
    (harbinBundle.supplement?.stations ?? []).every((profile) =>
      (profile.exits ?? []).every((exit) => exit.hasAccessibleElevator === undefined),
    ),
);
const hohhotBundle = buildFixtureBundle('hohhot');
const hohhotHistorySource = openMapCityFixtures.hohhot!.files.openingHistory!;
const hohhotHistoryLiteral = parseJsAssignmentLiteral(
  hohhotHistorySource,
  'CGO_OPENING_HISTORY',
) as Array<Record<string, unknown>>;
const hohhotHistory = parseOpenMapOpeningHistory(hohhotHistorySource);
check(
  '沿革字面量拼接：呼和浩特说明完整解析，更名沿革不改变当前两站与排除口径',
  hohhotHistoryLiteral[0]?.desc === '地铁集团 2023-10-25 公告，2023-11-01 生效' &&
    hohhotHistory.error === undefined &&
    hohhotHistory.events.length === 1 &&
    hohhotHistory.events[0]?.date === '2023-11-01' &&
    hohhotHistory.events[0]?.kind === 'rename' &&
    JSON.stringify(sortedIds(hohhotBundle.snapshot.nodes.map((node) => node.id))) ===
      JSON.stringify(['M101', 'M102']) &&
    hohhotBundle.dataStatus.excludedStationIds.length === 0 &&
    hohhotBundle.dataStatus.degradedInputs.length === 0,
);
const unsafeHistorySource = `const CGO_OPENING_HISTORY = [{
  date: "2023-11-01", kind: "rename", desc: "a" + (globalThis.__openmapUnsafeHistory = true)
}];`;
const unsafeHistoryGlobal = globalThis as typeof globalThis & { __openmapUnsafeHistory?: boolean };
delete unsafeHistoryGlobal.__openmapUnsafeHistory;
const unsafeHohhotHistory = parseOpenMapOpeningHistory(unsafeHistorySource);
const unsafeHohhotBundle = buildOpenMapCityBundleFromSources({
  city: openMapCityFixtures.hohhot!.city,
  files: { ...openMapCityFixtures.hohhot!.files, openingHistory: unsafeHistorySource },
  sourceUrl: FIXTURE_SOURCE_URL,
  now: FIXTURE_NOW,
  fetchedAt: '2026-11-29T04:00:00.000Z',
});
check(
  '沿革解析失败降级：真正执行表达式拒绝执行并记录降级，城市仍可加载',
  unsafeHistoryGlobal.__openmapUnsafeHistory === undefined &&
    unsafeHohhotHistory.events.length === 0 &&
    typeof unsafeHohhotHistory.error === 'string' &&
    unsafeHohhotBundle.dataStatus.degradedInputs.some((item) => item.includes('无法解析')) &&
    JSON.stringify(sortedIds(unsafeHohhotBundle.snapshot.nodes.map((node) => node.id))) ===
      JSON.stringify(['M101', 'M102']),
);
check(
  '五城 fixture 都能构建 bundle（不抛异常）',
  ['shenyang', 'dalian', 'changchun', 'harbin', 'hohhot'].every(
    (cityId) => buildFixtureBundle(cityId).snapshot.nodes.length > 0,
  ),
);
check(
  '开通沿革：parse → flatten 按日期排序',
  (() => {
    const parsed = parseOpenMapOpeningHistory(openMapCityFixtures.changchun!.files.openingHistory);
    const operations = flattenOpenMapOpeningHistory(parsed.events);
    return (
      parsed.error === undefined &&
      operations.length === 5 &&
      operations[0]?.date === '2018-01-01' &&
      operations.at(-1)?.date === '2021-12-31'
    );
  })(),
);
check(
  '开通时刻：空/缺失计划表返回空数组',
  parseOpenMapOpeningSchedule(undefined).length === 0 &&
    parseOpenMapOpeningSchedule('const CGO_OPENING_SCHEDULE = [];').length === 0,
);
check(
  '站内资料：直接构建 profile 时排除已关闭/演示车站',
  buildOpenMapStationProfiles({
    cityId: 'changchun',
    stations: [
      { id: '0125', type: 'tsf', x: 0, y: 0, cn: '长春站' },
      { id: '0323', type: 'dot', x: 100, y: 0, cn: '辽宁路' },
    ],
    lines: [
      {
        id: 'CCM03',
        name: '3号线',
        color: '#009943',
        stationIds: ['0125', '0323'],
      },
    ],
    exits: {
      '0125': [{ name: 'A', lines: ['3号线'], desc: '长春站南广场' }],
      '0323': [{ name: 'A', lines: ['3号线'], desc: '辽宁路' }],
    },
    excludedStationIds: new Set(['0323']),
  }).length === 1,
);

// ---------------------------------------------------------------------------
// 9. 示例线网 = CGo OpenMap 沈阳（RMP 画廊示例退役）
// ---------------------------------------------------------------------------
const shenyangSample = createMaterialTransitNetworkSample(shenyangBundle);
check(
  '示例线网：名称/文件名/许可/来源',
  shenyangSample.name === '沈阳示例线网' &&
    shenyangSample.fileName === 'shenyang.json' &&
    shenyangSample.licenseName === 'AGPL-3.0 / ODbL' &&
    shenyangSample.licenseUrl === OPENMAP_LICENSE_URL &&
    shenyangSample.sourceUrl === FIXTURE_SOURCE_URL,
);
check(
  '示例线网：快照就是 OpenMap 沈阳（无 RMP 站键 stn_，无 SYM06/Rwy）',
  shenyangSample.snapshot.nodes.every((node) => !node.id.startsWith('stn_')) &&
    !lineKeysOf(shenyangSample.snapshot).includes('shenyang:SYM06') &&
    !lineKeysOf(shenyangSample.snapshot).includes('shenyang:Rwy'),
);
check(
  '示例线网：supplement.stations 随示例下发（客户端导视牌直接消费）',
  (shenyangSample.supplement?.stations ?? []).length === 3 &&
    (shenyangSample.supplement?.stations ?? []).some((profile) =>
      profile.exits?.some((exit) => exit.hasAccessibleElevator),
    ) &&
    materialTransitNetworkSupplementSchema.safeParse(shenyangSample.supplement).success,
);
check(
  '示例线网：保留沈阳地铁内置品牌，并把线路绑定改指 OpenMap 线路键',
  shenyangSample.operators?.operators[0]?.id === 'shenyang-metro' &&
    ['shenyang:SYM01', 'shenyang:SYM02', 'shenyang:SYM03', 'shenyang:HNT5'].every((lineKey) =>
      (shenyangSample.operators?.lineOperators ?? []).some((item) => item.lineKey === lineKey),
    ),
);
check(
  '示例线网：有轨线路补上 OpenMap 城市源自带的运营单位',
  (shenyangSample.operators?.operators ?? []).some((operator) =>
    operator.name.includes('浑南现代有轨电车'),
  ) &&
    (shenyangSample.supplement?.operators?.operators ?? []).length ===
      (shenyangSample.operators?.operators ?? []).length,
);

// ---------------------------------------------------------------------------
// 10. 真实数据可选核对：仅当本地存在 tmp/openmap-data/ 时运行（CI 自动跳过）
// ---------------------------------------------------------------------------
const realDataDir = path.resolve(import.meta.dirname, '../../tmp/openmap-data');
if (!fs.existsSync(realDataDir)) {
  console.log('SKIP 真实数据可选核对：本地没有 tmp/openmap-data/（已 gitignore，CI 正常跳过）');
} else {
  const realCityName: Record<string, string> = {
    shenyang: '沈阳',
    dalian: '大连',
    changchun: '长春',
    harbin: '哈尔滨',
    hohhot: '呼和浩特',
  };
  const readRealCityFile = (cityId: string, fileName: string): string | undefined => {
    const filePath = path.join(realDataDir, `city__${cityId}__${fileName}`);
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : undefined;
  };
  const buildRealCityBundle = (cityId: string) =>
    buildOpenMapCityBundleFromSources({
      city: { id: cityId, name: realCityName[cityId] ?? cityId },
      files: {
        stations: readRealCityFile(cityId, 'data_stations.js')!,
        lines: readRealCityFile(cityId, 'data_lines.js')!,
        exits: readRealCityFile(cityId, 'data_exits.js'),
        facilities: readRealCityFile(cityId, 'data_facilities.js'),
        openingSchedule: readRealCityFile(cityId, 'data_opening.js'),
        notOpenLines: readRealCityFile(cityId, 'data_notopen.js'),
        openingHistory: readRealCityFile(cityId, 'data_opening_history.js'),
      },
      sourceUrl: 'https://centralgo.site/dev/openmap',
      now: FIXTURE_NOW,
      fetchedAt: '2026-11-29T04:00:00.000Z',
    });

  const realShenyangExits = parseOpenMapCityStationExits(
    readRealCityFile('shenyang', 'data_exits.js'),
  );
  const allRealShenyangExits = Object.values(realShenyangExits).flat();
  check(
    '真实数据：沈阳出入口 144 站 / 518 口',
    Object.keys(realShenyangExits).length === 144 && allRealShenyangExits.length === 518,
  );
  check(
    '真实数据：沈阳 closed 5 / 无坐标 11 / 多线共用口 4',
    allRealShenyangExits.filter((exit) => exit.closed).length === 5 &&
      allRealShenyangExits.filter((exit) => !exit.pos).length === 11 &&
      allRealShenyangExits.filter((exit) => (exit.lines ?? []).length > 1).length === 4,
  );

  const realShenyangBundle = buildRealCityBundle('shenyang');
  const realShenyangSnapshot = realShenyangBundle.snapshot;
  check(
    '真实数据：沈阳默认快照 173 站 / 7 条线路（SYM06 与 Rwy 排除）',
    realShenyangSnapshot.nodes.length === 173 &&
      lineKeysOf(realShenyangSnapshot).length === 7 &&
      !lineKeysOf(realShenyangSnapshot).includes('shenyang:SYM06') &&
      !lineKeysOf(realShenyangSnapshot).includes('shenyang:Rwy') &&
      lineKeysOf(realShenyangSnapshot).includes('shenyang:SYM09') &&
      lineKeysOf(realShenyangSnapshot).includes('shenyang:SYM10'),
  );
  check(
    '真实数据：沈阳完整拓扑补 48 个 planned 站，站内资料 144 站 / 518 口 / 5 个已关闭口',
    plannedNodeIds(realShenyangBundle).length === 48 &&
      realShenyangBundle.dataStatus.exitCount === 518 &&
      realShenyangBundle.dataStatus.accessibleExitCount === 141 &&
      (realShenyangBundle.supplement?.stations ?? []).length === 144 &&
      (realShenyangBundle.supplement?.stations ?? []).reduce(
        (sum, profile) =>
          sum + (profile.exits ?? []).filter((exit) => exit.status === 'closed').length,
        0,
      ) === 5,
  );
  const realShenyangSample = createMaterialTransitNetworkSample(realShenyangBundle);
  check(
    '真实数据：示例线网来自 OpenMap 沈阳，且带运营单位与站内资料',
    realShenyangSample.name === '沈阳示例线网' &&
      realShenyangSample.licenseName === 'AGPL-3.0 / ODbL' &&
      (realShenyangSample.supplement?.stations ?? []).length === 144 &&
      (realShenyangSample.operators?.lineOperators ?? []).length === 7,
  );

  const realChangchunBundle = buildRealCityBundle('changchun');
  check(
    '真实数据：长春 0323 辽宁路（沿革终态 removed）与幽灵点不进快照',
    !realChangchunBundle.snapshot.nodes.some((node) => node.id === '0323') &&
      !realChangchunBundle.snapshot.nodes.some((node) => node.id === '0124A') &&
      realChangchunBundle.dataStatus.excludedStationIds.includes('0323') &&
      realChangchunBundle.dataStatus.excludedStationIds.includes('0124A'),
  );
  check(
    '真实数据：长春已过点开通时刻应用、CCM09（整线未开通）不进 lineNames',
    realChangchunBundle.dataStatus.appliedOpeningScheduleIds.includes('CCM05-phase1') &&
      realChangchunBundle.dataStatus.pendingOpeningScheduleIds.length === 0 &&
      !lineKeysOf(realChangchunBundle.snapshot).includes('changchun:CCM09') &&
      lineKeysOf(realChangchunBundle.snapshot).includes('changchun:CCM01'),
  );
  const realDalianBundle = buildRealCityBundle('dalian');
  check(
    '真实数据：大连 4 号线部分未开通保留已开通区段（14 个 planned 站）',
    lineKeysOf(realDalianBundle.snapshot).includes('dalian:DLM04') &&
      plannedNodeIds(realDalianBundle).length === 14,
  );
  const realHarbinBundle = buildRealCityBundle('harbin');
  check(
    '真实数据：哈尔滨缺 facilities/opening 文件，仍正常出快照（73 站）',
    !realHarbinBundle.dataFiles.facilities &&
      !realHarbinBundle.dataFiles.openingSchedule &&
      realHarbinBundle.snapshot.nodes.length === 73,
  );
  const realHohhotBundle = buildRealCityBundle('hohhot');
  const realHohhotHistorySource = readRealCityFile('hohhot', 'data_opening_history.js')!;
  const realHohhotHistoryLiteral = parseJsAssignmentLiteral(
    realHohhotHistorySource,
    'CGO_OPENING_HISTORY',
  ) as Array<Record<string, unknown>>;
  const realHohhotHistory = parseOpenMapOpeningHistory(realHohhotHistorySource);
  const realHohhotWithoutHistory = buildOpenMapCityBundleFromSources({
    city: { id: 'hohhot', name: '呼和浩特' },
    files: {
      stations: readRealCityFile('hohhot', 'data_stations.js')!,
      lines: readRealCityFile('hohhot', 'data_lines.js')!,
      exits: readRealCityFile('hohhot', 'data_exits.js'),
      facilities: readRealCityFile('hohhot', 'data_facilities.js'),
    },
    sourceUrl: FIXTURE_SOURCE_URL,
    now: FIXTURE_NOW,
    fetchedAt: '2026-11-29T04:00:00.000Z',
  });
  check(
    '真实数据：呼和浩特4条沿革与拼接说明正确解析，现行43站及排除口径不变',
    realHohhotHistoryLiteral[3]?.desc ===
      '博物院迁址、白塔机场 11-25 24:00 关闭转场盛乐机场，两站随之更名；' +
        '站牌与站内线网图 11-17 已换新名，官方后台 11-20 仍返回旧名，' +
        '官方「自 X 日起」公告未发布，按招标上限与转场日记录' &&
      realHohhotHistory.error === undefined &&
      realHohhotHistory.events.length === 4 &&
      realHohhotHistory.events[0]?.kind === 'line-state' &&
      realHohhotHistory.events[3]?.kind === 'rename' &&
      realHohhotHistory.events[3]?.date === '2026-11-26' &&
      realHohhotBundle.snapshot.nodes.length === 43 &&
      realHohhotBundle.dataStatus.degradedInputs.length === 0 &&
      JSON.stringify(realHohhotBundle.dataStatus.excludedStationIds) ===
        JSON.stringify(realHohhotWithoutHistory.dataStatus.excludedStationIds) &&
      JSON.stringify(sortedIds(realHohhotBundle.snapshot.nodes.map((node) => node.id))) ===
        JSON.stringify(sortedIds(realHohhotWithoutHistory.snapshot.nodes.map((node) => node.id))),
  );
}

// ---------------------------------------------------------------------------
// 11. 本地管理员 → localhost:3000 联调（需求 2c：baseUrl / 缓存隔离 / 判定 / no-store）
// ---------------------------------------------------------------------------
// 不联网：注入 fetch 模拟本地 OpenMap dev server 与官方源；用临时 session store 模拟
// 本地管理员 / 普通用户 / 只读会话，完整走「请求 Cookie → 会话 → isLocalAdminUser → baseUrl」。
const LOCAL_TEST_BASE_URL = 'http://localhost:3000';

/** 记录 fetch 调用（url + init），并按 root 回放城市数据；未覆盖路径返回 404（= 可选文件缺失）。 */
function createOpenMapSourceFetchMock(roots: readonly string[]) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const pickFileText = (url: string): string | undefined => {
    const root = roots.find((item) => url.startsWith(`${item}/`));
    if (!root) return undefined;
    const relativePath = url.slice(root.length + 1);
    if (relativePath === 'city/data.js') {
      return 'const CITY_REGISTRY = { "alpha": { id: "alpha", name: "甲城", status: "active" } };';
    }
    if (relativePath === 'city/alpha/data_stations.js') return stationsSource;
    if (relativePath === 'city/alpha/data_lines.js') return linesSource;
    return undefined;
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    const text = pickFileText(url);
    return text === undefined
      ? new Response('', { status: 404 })
      : new Response(text, { status: 200 });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const realFetch = globalThis.fetch;
const sourceMock = createOpenMapSourceFetchMock([LOCAL_TEST_BASE_URL, OPENMAP_OFFICIAL_BASE_URL]);
globalThis.fetch = sourceMock.fetchImpl;
try {
  // 11a. baseUrl 进入请求 URL：带空格/尾部斜杠先归一化，且只请求该根（不回落官方站）。
  clearOpenMapCitySourceCache();
  sourceMock.calls.length = 0;
  const localBundle = await loadOpenMapCityBundle('alpha', {
    baseUrl: `  ${LOCAL_TEST_BASE_URL}/  `,
  });
  check(
    '本地源：baseUrl 带空格/尾部斜杠也能加载城市',
    localBundle.snapshot.nodes.length === 3 && localBundle.sourceUrl === LOCAL_TEST_BASE_URL,
  );
  check(
    '本地源：实际请求 ${baseUrl}/city/...（不回落官方站）',
    sourceMock.calls.some(
      (call) => call.url === `${LOCAL_TEST_BASE_URL}/city/alpha/data_stations.js`,
    ) && sourceMock.calls.every((call) => call.url.startsWith(`${LOCAL_TEST_BASE_URL}/`)),
  );
  check(
    '本地源：fetch init 带 cache:"no-store"（不写 Next data cache）',
    sourceMock.calls.length > 0 &&
      sourceMock.calls.every((call) => call.init?.cache === 'no-store'),
  );

  // 11b. 缓存隔离：同一城市两个不同 base 不互相命中。
  sourceMock.calls.length = 0;
  const officialBundle = await loadOpenMapCityBundle('alpha');
  check(
    '缓存隔离：本地缓存不命中官方调用（官方调用仍请求官方源）',
    officialBundle.sourceUrl === OPENMAP_OFFICIAL_BASE_URL &&
      sourceMock.calls.some(
        (call) => call.url === `${OPENMAP_OFFICIAL_BASE_URL}/city/alpha/data_stations.js`,
      ) &&
      sourceMock.calls.every((call) => !call.url.startsWith(LOCAL_TEST_BASE_URL)),
  );
  check(
    '官方源：fetch init 保持 next.revalidate=3600（无 cache:no-store）',
    sourceMock.calls.length > 0 &&
      sourceMock.calls.every(
        (call) =>
          call.init?.cache === undefined &&
          (call.init as { next?: { revalidate?: number } } | undefined)?.next?.revalidate ===
            60 * 60,
      ),
  );

  clearOpenMapCitySourceCache();
  sourceMock.calls.length = 0;
  await loadOpenMapCityBundle('alpha');
  await loadOpenMapCityBundle('alpha', { baseUrl: LOCAL_TEST_BASE_URL });
  check(
    '缓存隔离：官方缓存不命中本地源调用（本地请求仍打本地根）',
    sourceMock.calls.some(
      (call) => call.url === `${LOCAL_TEST_BASE_URL}/city/alpha/data_stations.js`,
    ),
  );

  // 11c. 城市目录也按 baseUrl 读取。
  clearOpenMapCitySourceCache();
  sourceMock.calls.length = 0;
  const localCityList = await listOpenMapCities({ baseUrl: LOCAL_TEST_BASE_URL });
  check(
    '本地源：城市目录从本地 baseUrl 读取并解析',
    localCityList.length === 1 &&
      localCityList[0]?.id === 'alpha' &&
      sourceMock.calls.length === 1 &&
      sourceMock.calls[0]?.url === `${LOCAL_TEST_BASE_URL}/city/data.js`,
  );

  // 11d. resolveOpenMapLocalSource 判定：临时 session store 走真实会话读取链路。
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yct-openmap-local-source-'));
  const sessionStorePath = path.join(tempDir, 'sessions.json');
  const nowIso = new Date().toISOString();
  const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const buildStoredSession = (id: string, ldpassSession: Record<string, unknown>) => ({
    id,
    createdAt: nowIso,
    expiresAt: futureIso,
    ldpassSession,
    snapshot: { authenticated: true, linkedAt: nowIso },
  });
  const normalUser = {
    id: 'normal-user',
    username: '普通用户',
    email: 'normal@example.test',
    role: 'user',
    status: 'Active',
    serverAccountVerified: false,
  };
  fs.writeFileSync(
    sessionStorePath,
    JSON.stringify({
      version: 1,
      sessions: [
        buildStoredSession('local-admin-session', {
          authenticated: true,
          user: {
            id: 'local-admin',
            username: '本地管理员',
            email: 'local-admin@example.test',
            role: 'user',
            status: 'Active',
            serverAccountVerified: false,
          },
        }),
        buildStoredSession('normal-user-session', { authenticated: true, user: normalUser }),
        buildStoredSession('readonly-session', {
          authenticated: false,
          readonlyUser: { id: 'local-admin', username: '本地管理员', status: 'readonly' },
        }),
      ],
    }),
    'utf8',
  );

  const envKeys = [
    'NODE_ENV',
    OPENMAP_LOCAL_BASE_URL_ENV,
    'YCT_LOCAL_ADMIN_AUTH_ENABLED',
    'YCT_LOCAL_ADMIN_USER_ID',
    'YCT_LOCAL_ADMIN_USERNAME',
    'YCT_SESSION_STORE_PATH',
  ] as const;
  const savedEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  const buildRequest = (sessionId?: string) =>
    new Request('http://localhost:3300/api/materials/openmap-cities', {
      ...(sessionId ? { headers: { cookie: `yct.account_snapshot=${sessionId}` } } : {}),
    });
  try {
    process.env.NODE_ENV = 'development';
    process.env.YCT_LOCAL_ADMIN_AUTH_ENABLED = 'true';
    process.env.YCT_LOCAL_ADMIN_USER_ID = 'local-admin';
    process.env.YCT_LOCAL_ADMIN_USERNAME = '本地管理员';
    process.env.YCT_SESSION_STORE_PATH = sessionStorePath;

    delete process.env[OPENMAP_LOCAL_BASE_URL_ENV];
    const withoutEnv = await resolveOpenMapLocalSource(buildRequest('local-admin-session'));
    check(
      '判定：无 env 时官方源（即使本地管理员会话）',
      withoutEnv.sourceKind === 'official' && withoutEnv.baseUrl === undefined,
    );

    process.env[OPENMAP_LOCAL_BASE_URL_ENV] = `  ${LOCAL_TEST_BASE_URL}/  `;
    const asAdmin = await resolveOpenMapLocalSource(buildRequest('local-admin-session'));
    check(
      '判定：env + 本地管理员会话 → local-admin + 归一化 baseUrl',
      asAdmin.sourceKind === 'local-admin' && asAdmin.baseUrl === LOCAL_TEST_BASE_URL,
    );
    check(
      '判定：结果只暴露 baseUrl/sourceKind，不写会话内容',
      JSON.stringify(Object.keys(asAdmin).sort()) === JSON.stringify(['baseUrl', 'sourceKind']),
    );

    const asNormalUser = await resolveOpenMapLocalSource(buildRequest('normal-user-session'));
    check(
      '判定：env + 普通用户会话 → official',
      asNormalUser.sourceKind === 'official' && asNormalUser.baseUrl === undefined,
    );

    const withoutCookie = await resolveOpenMapLocalSource(buildRequest());
    check(
      '判定：env + 无会话 → official',
      withoutCookie.sourceKind === 'official' && withoutCookie.baseUrl === undefined,
    );

    const asReadonly = await resolveOpenMapLocalSource(buildRequest('readonly-session'));
    check(
      '判定：env + 只读账号（未登录）→ official',
      asReadonly.sourceKind === 'official' && asReadonly.baseUrl === undefined,
    );

    process.env[OPENMAP_LOCAL_BASE_URL_ENV] = 'not-a-valid-url';
    const asInvalid = await resolveOpenMapLocalSource(buildRequest('local-admin-session'));
    check(
      '判定：env 非法地址 → official（安全回退）',
      asInvalid.sourceKind === 'official' && asInvalid.baseUrl === undefined,
    );

    check(
      '判定纯函数：本地管理员匹配，普通用户/空值不匹配',
      isOpenMapLocalAdminSession({ id: 'local-admin', username: '本地管理员' }) === true &&
        isOpenMapLocalAdminSession({ id: 'normal-user', username: '普通用户' }) === false &&
        isOpenMapLocalAdminSession(undefined) === false,
    );
  } finally {
    for (const [key, value] of savedEnv) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  // 11e. baseUrl 归一化与响应缓存头（纯函数）。
  check(
    '归一化：去尾部斜杠/空格、拒绝非 http(s)、空值视为未配置',
    normalizeOpenMapLocalBaseUrl(`  ${LOCAL_TEST_BASE_URL}/  `) === LOCAL_TEST_BASE_URL &&
      normalizeOpenMapLocalBaseUrl('http://localhost:3000/openmap///') ===
        'http://localhost:3000/openmap' &&
      normalizeOpenMapLocalBaseUrl('ftp://localhost:3000') === undefined &&
      normalizeOpenMapLocalBaseUrl('   ') === undefined,
  );
  check(
    'env 读取：未配置返回 undefined、带空格配置归一化',
    readOpenMapLocalBaseUrlValue({}) === undefined &&
      readOpenMapLocalBaseUrlValue({
        [OPENMAP_LOCAL_BASE_URL_ENV]: ` ${LOCAL_TEST_BASE_URL}/ `,
      }) === LOCAL_TEST_BASE_URL,
  );
  const localSourceHeaders = resolveOpenMapSourceResponseHeaders('local-admin');
  const officialSourceHeaders = resolveOpenMapSourceResponseHeaders('official');
  check(
    '响应头：本地联调源 no-store、官方源保持原缓存头，两者 Vary: Cookie',
    localSourceHeaders['Cache-Control']?.includes('no-store') === true &&
      officialSourceHeaders['Cache-Control'] ===
        'public, max-age=600, stale-while-revalidate=3600' &&
      localSourceHeaders.Vary === 'Cookie' &&
      officialSourceHeaders.Vary === 'Cookie',
  );
} finally {
  globalThis.fetch = realFetch;
  clearOpenMapCitySourceCache();
}

console.log(`\n共 ${passed + failed} 项断言：通过 ${passed}，失败 ${failed}`);
if (failed > 0) {
  process.exitCode = 1;
}
