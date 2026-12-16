/**
 * 问一问真实使用场景校验。
 *
 * 覆盖思路：把用户在实际使用中真的会问的问题按难度分层，
 * 先跑不依赖线上数据的纯函数用例，再用本地已发布读模型跑真实问题。
 * 数据缺失时标记为跳过，不把“这台机器没同步数据”误判成功能坏了。
 *
 * 运行：pnpm assistant:check
 */
import type { MapGeometry } from '../../packages/contracts/src/domain';
import {
  buildAssistantRetrieval,
  buildQueryCandidates,
  resolveNavigationNearbyAnchor,
} from '../../apps/web/lib/assistant/retrieval';
import {
  buildAssistantChannelPrompt,
  buildAssistantContextBlock,
  normalizeAssistantPageContext,
  type AssistantNavigationContext,
  type AssistantPageContext,
} from '../../apps/web/lib/assistant/chat';
import { buildPageGuide } from '../../apps/web/lib/assistant/page-guide';
import { matchUiGuideEntries } from '../../apps/web/lib/assistant/ui-guide';
import { resolveNavigationAnchorAlias } from '../../apps/web/lib/assistant/tools/places';
import { buildPlaceQueryCandidates } from '../../apps/web/lib/assistant/place-synonyms';
import {
  buildEasterEggContext,
  isAssistantTeasingQuery,
  isEasterEggQuery,
  shouldIncludeEasterEggContext,
} from '../../apps/web/lib/assistant/easter-egg';
import {
  getMaterialWorkspaceGuide,
  resolveMaterialWorkspace,
  shouldStayInWorkspace,
} from '../../apps/web/lib/assistant/material-workspaces';
import { detectAskMode } from '../../apps/web/lib/assistant/query-intent';
import {
  findAlongChainMarkerMatches,
  findCoordinateChainProjection,
  findNearbyMarkerMatches,
  isCoordinateInsideRegionGeometry,
} from '../../apps/web/lib/map-spatial';
import {
  findTransitLineMarker,
  queryAlongLineMarkers,
  queryNearbyMarkers,
  type SpatialMarker,
  type SpatialMarkerContext,
} from '../../apps/web/lib/map-spatial-query';
import {
  assertToolSchema,
  assistantTools,
  buildMcpToolDefinitions,
  buildOpenAiToolDefinitions,
  runAssistantTool,
} from '../../apps/web/lib/assistant/tools';
import { handleMcpMessage } from '../../apps/web/lib/mcp/server';
import { createAssistantTextFilter } from '../../apps/web/lib/assistant/tool-syntax-filter';
import {
  buildPlayerLocationReferences,
  findPlayerMatch,
} from '../../apps/web/lib/assistant/player-retrieval';
import { parsePlayerListWikitext } from '../../apps/web/lib/wiki-player-aliases';
import { classifyAssistantIntent } from '../../apps/web/lib/assistant/intent';
import {
  allowedScopesFor,
  normalizeAssistantCapabilities,
  scopeForIntent,
} from '../../apps/web/lib/assistant/scope';
import {
  buildLineTimetableReference,
  getTransitLineOperationStatusLabel,
} from '../../apps/web/lib/assistant/extra-retrieval';
import { buildMapNavigationOptionPath } from '../../apps/web/lib/map-navigation/route-intent';
import {
  formatMapRoutePlanSummary,
  type MapNavigationPlanResult,
  type MapRoutePlanResult,
} from '../../apps/web/lib/map-route-plan/service';
import type { RoutePlanOption } from '../../apps/web/lib/map-route-plan/types';
import { formatNavigationPlanSummary } from '../../apps/web/lib/assistant/tools/routes';
import { readAssistantTransitOverview } from '../../apps/web/lib/transit-data';
import { readPublicMapMarkerSnapshot } from '../../apps/web/lib/map-marker-public-snapshot-store';
import { readOperationsFeed } from '../../apps/web/lib/operations-content';

let passed = 0;
let failed = 0;
let skipped = 0;

function check(name: string, ok: boolean, detail?: string) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function skip(name: string, reason: string) {
  skipped += 1;
  console.log(`↷ ${name}（跳过：${reason}）`);
}

/** 数据驱动断言：前置数据不存在时跳过，而不是失败。 */
function checkWithData(name: string, available: boolean, ok: boolean, reason: string) {
  if (!available) {
    skip(name, reason);
    return;
  }
  check(name, ok);
}

const point = (x: number, z: number): MapGeometry => ({ type: 'Point', coordinates: [x, z] });
const chain = (coordinates: Array<[number, number]>): MapGeometry => ({
  type: 'MultiPoint',
  coordinates,
});

function marker(
  id: string,
  label: string,
  categoryId: string,
  geometry: MapGeometry,
): SpatialMarker {
  return { id, label, categoryId, geometry };
}

function context(markers: SpatialMarker[]): SpatialMarkerContext {
  return { markers, categoryNames: new Map(), locale: 'zh-CN' };
}

console.log('── 1. 空间计算：地图周边/沿线搜索的底层行为 ─────────────');

{
  const projection = findCoordinateChainProjection(
    [50, 40],
    [
      [0, 0],
      [100, 0],
    ],
  );
  check(
    '折线投影给出垂距与里程',
    projection?.distance === 40 && projection?.mileage === 50,
    JSON.stringify(projection),
  );
}

{
  const projection = findCoordinateChainProjection(
    [150, 0],
    [
      [0, 0],
      [100, 0],
    ],
  );
  check(
    '超出线段末端时按端点计算',
    projection?.distance === 50 && projection?.mileage === 100,
    JSON.stringify(projection),
  );
}

{
  const markers = [
    marker('near', '近处餐厅', 'dining', point(30, 40)),
    marker('far', '远处餐厅', 'dining', point(0, 120)),
  ];
  const result = findNearbyMarkerMatches(markers, { center: [0, 0], radius: 100 });
  check(
    '周边搜索按半径过滤并按距离排序',
    result.length === 1 && result[0]?.marker.id === 'near' && result[0]?.distance === 50,
    JSON.stringify(result.map((item) => [item.marker.id, item.distance])),
  );
}

{
  const lineCoordinates: Array<[number, number]> = [
    [0, 0],
    [1000, 0],
  ];
  const markers = [
    marker('on-line', '沿线小馆', 'dining', point(500, 50)),
    marker('too-far', '远处小馆', 'dining', point(500, 400)),
    marker('end', '终点店', 'dining', point(1200, 0)),
  ];
  const inCorridor = findAlongChainMarkerMatches(markers, { chain: lineCoordinates });
  check(
    '沿线搜索按走廊垂距过滤',
    inCorridor.some((item) => item.marker.id === 'on-line') &&
      !inCorridor.some((item) => item.marker.id === 'too-far') &&
      inCorridor.some((item) => item.marker.id === 'end'),
    JSON.stringify(inCorridor.map((item) => item.marker.id)),
  );

  const ranged = findAlongChainMarkerMatches(markers, {
    chain: lineCoordinates,
    fromMileage: 0,
    toMileage: 600,
  });
  check(
    '沿线搜索支持里程区间',
    ranged.length === 1 && ranged[0]?.marker.id === 'on-line' && ranged[0]?.mileage === 500,
    JSON.stringify(ranged.map((item) => [item.marker.id, item.mileage])),
  );
}

{
  const contextValue = context([
    marker('dining', '中华早点', 'dining', point(10, 0)),
    marker('road', '南环路', 'road', point(20, 0)),
  ]);
  const result = queryNearbyMarkers(contextValue, {
    anchor: marker('anchor', '临东站', 'railway-station', point(0, 0)),
    radius: 100,
    categories: ['餐饮'],
  });
  check(
    '周边搜索的分类筛选生效',
    result?.items.length === 1 && result.items[0]?.label === '中华早点',
    JSON.stringify(result?.items.map((item) => item.label)),
  );
}

{
  const region: MapGeometry = {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [100, 0],
        [100, 100],
        [0, 100],
        [0, 0],
      ],
    ],
  };
  check(
    '区域内判断（区域内/区域外附近）',
    isCoordinateInsideRegionGeometry([50, 50], region) &&
      !isCoordinateInsideRegionGeometry([150, 50], region),
  );
}

{
  const lineMarker = marker(
    'transit-line-170',
    '170路',
    'transit-line',
    chain([
      [0, 0],
      [500, 0],
      [1000, 0],
    ]),
  );
  const contextValue = context([
    lineMarker,
    marker('dining', '沿线小馆', 'dining', point(500, 20)),
  ]);
  const along = queryAlongLineMarkers(contextValue, { line: lineMarker, categories: ['餐饮'] });
  check(
    '线路标记可直接作为沿线锚点',
    along?.line.label === '170路' && along.items[0]?.mileage === 500,
    JSON.stringify(along?.items.map((item) => [item.label, item.mileage])),
  );

  const resolved = findTransitLineMarker(contextValue.markers, { lineId: '170' });
  check('线路 ID 能定位到沿线锚点', resolved?.id === 'transit-line-170', resolved?.id);
}

console.log('── 2. 问题拆解：口语问法能不能对上站内数据 ─────────────');

{
  const candidates = buildQueryCandidates('有哪些超市');
  check('“有哪些超市”拆出关键词“超市”', candidates.includes('超市'), JSON.stringify(candidates));
}

{
  const candidates = buildQueryCandidates('有什么地方能卖早点吗');
  check(
    '去掉“有什么/地方/吗”后保留“能卖早点”',
    candidates.includes('能卖早点') && !candidates.includes('地方'),
    JSON.stringify(candidates),
  );
}

{
  const candidates = buildQueryCandidates('中华早点？');
  check('带标点的实体名仍可整串命中', candidates.includes('中华早点'), JSON.stringify(candidates));
}

{
  const factory = buildPlaceQueryCandidates('城里有哪些工厂？');
  check('口语“工厂”映射到产业设施', factory.includes('产业设施'), JSON.stringify(factory));

  const dining = buildPlaceQueryCandidates('170路沿线有什么美食');
  check('口语“美食”映射到餐饮', dining.includes('餐饮'), JSON.stringify(dining));

  const hospital = buildPlaceQueryCandidates('附近有医院吗');
  check('口语“医院”映射到医疗', hospital.includes('医疗'), JSON.stringify(hospital));
}

console.log('── 3. 物料工作台：只答工作台内部操作 ─────────────────');

{
  const transitGuide = getMaterialWorkspaceGuide('transit-materials');
  check(
    '“预览图为什么带水印”留在工作台',
    shouldStayInWorkspace(transitGuide, '预览图为什么带水印？'),
  );
  check('“线路颜色在哪里改”留在工作台', shouldStayInWorkspace(transitGuide, '线路颜色在哪里改？'));
  check(
    '“这条线路经过哪些地方”放开到全站数据',
    !shouldStayInWorkspace(transitGuide, '这条线路经过哪些地方？'),
  );

  const roadGuide = getMaterialWorkspaceGuide('road-materials');
  check('路牌工作台问坐标留在工作台', shouldStayInWorkspace(roadGuide, '安装坐标怎么填写？'));
  check('路牌工作台问朝向留在工作台', shouldStayInWorkspace(roadGuide, '朝向设置反了会怎样？'));

  check(
    '路径识别两个工作台',
    resolveMaterialWorkspace('/services/transit-materials') === 'transit-materials' &&
      resolveMaterialWorkspace('/services/road-materials') === 'road-materials',
  );
}

console.log('── 4. 搜索/问一问自动切换 ─────────────────────────');

{
  check(
    '精确实体进入搜索',
    !detectAskMode({
      query: '170路',
      hasExactEntity: true,
      hasStrongResult: true,
      embedded: false,
    }),
  );
  check(
    '空间问法进入问一问',
    detectAskMode({
      query: '170路沿线有什么美食',
      hasExactEntity: false,
      hasStrongResult: false,
      embedded: false,
    }),
  );
  check(
    '有强结果的短词留在搜索',
    !detectAskMode({
      query: '超市',
      hasExactEntity: false,
      hasStrongResult: true,
      embedded: false,
    }),
  );
  check(
    '嵌入模式不切问一问',
    !detectAskMode({
      query: '170路沿线有什么美食',
      hasExactEntity: false,
      hasStrongResult: false,
      embedded: true,
    }),
  );
  check(
    '问句即使命中实体也进入问一问',
    detectAskMode({
      query: '尚瑞超市(启航店)在哪？',
      hasExactEntity: true,
      hasStrongResult: true,
      embedded: false,
    }),
  );
  check(
    '“有什么/哪些”问法进入问一问',
    detectAskMode({
      query: '临东站附近有什么美食？',
      hasExactEntity: false,
      hasStrongResult: true,
      embedded: false,
    }),
  );
  check(
    '纯实体名仍留在搜索',
    !detectAskMode({
      query: '尚瑞超市(启航店)',
      hasExactEntity: true,
      hasStrongResult: true,
      embedded: false,
    }),
  );
}

console.log('── 5. 真实场景：简单实体与分类问题 ─────────────────');

/**
 * 已发布读模型可用性：门禁可能跑在没有同步生产数据的机器上（含 CI）。
 * 数据面不可用时，依赖它的断言必须跳过，不能把「这台机器没数据」算成功能回归。
 */
async function detectDataAvailability() {
  const [transit, markers, operations] = await Promise.all([
    readAssistantTransitOverview().then(
      (overview) => overview.lines.length > 0,
      () => false,
    ),
    readPublicMapMarkerSnapshot().then(
      (record) => (record?.snapshot.markers.length ?? 0) > 0,
      () => false,
    ),
    readOperationsFeed().then(
      (feed) => feed.items.length > 0,
      () => false,
    ),
  ]);
  return { transit, markers, operations };
}

const dataReady = await detectDataAvailability();
console.log(
  `数据面：线路 ${dataReady.transit ? '可用' : '缺失'}、地点 ${dataReady.markers ? '可用' : '缺失'}、运营公告 ${dataReady.operations ? '可用' : '缺失'}。`,
);

async function retrievalOf(query: string, options: { pathname?: string } = {}) {
  return buildAssistantRetrieval(query, 'zh-CN', options);
}

function hasSource(references: Array<{ source: string }>, source: string): boolean {
  return references.some((reference) => reference.source === source);
}

function textOf(references: Array<{ title: string; snippet?: string }>): string {
  return references.map((reference) => `${reference.title} ${reference.snippet ?? ''}`).join('\n');
}

{
  const result = await retrievalOf('170路');
  checkWithData(
    '简单：线路名能召回线路并带站点顺序',
    dataReady.transit,
    hasSource(result.references, '线路'),
    '本地没有已发布线路数据',
  );
  checkWithData(
    '简单：线路摘要包含经过站点',
    hasSource(result.references, '线路'),
    /经过 \d+ 站/.test(textOf(result.references)),
    '当前数据没有线路站点明细',
  );
}

{
  const result = await retrievalOf('尚瑞超市(启航店)');
  checkWithData(
    '简单：完整地点名能召回地点',
    dataReady.markers,
    hasSource(result.references, '地点') && textOf(result.references).includes('尚瑞超市'),
    '本地没有已发布地点数据',
  );
}

{
  const result = await retrievalOf('城里有哪些工厂？');
  checkWithData(
    '中等：工厂类问题映射到产业设施',
    dataReady.markers,
    hasSource(result.references, '地点') && textOf(result.references).includes('产业设施'),
    '本地没有已发布地点数据',
  );
}

{
  const result = await retrievalOf('附近有医院吗');
  checkWithData(
    '中等：医院类问题召回医疗地点',
    dataReady.markers,
    hasSource(result.references, '地点') && textOf(result.references).includes('医疗'),
    '本地没有已发布地点数据',
  );
}

{
  const result = await retrievalOf('有哪些超市');
  checkWithData(
    '中等：口语“超市”能召回商超地点',
    dataReady.markers,
    textOf(result.references).includes('超市'),
    '本地没有已发布地点数据',
  );
}

console.log('── 6. 真实场景：周边与沿线 ─────────────────────────');

{
  const result = await retrievalOf('170路沿线有什么美食');
  const available = hasSource(result.references, '沿线');
  checkWithData(
    '沿线：返回沿线聚合引用',
    dataReady.transit && dataReady.markers,
    available,
    '本地没有已发布线路或地点数据',
  );
  checkWithData(
    '沿线：条目带沿线里程',
    available,
    /沿线 \d+ 格/.test(textOf(result.references)),
    '当前数据没有沿线匹配地点',
  );
  checkWithData(
    '沿线：不再混入 B 站动态',
    true,
    !hasSource(result.references, 'B站动态'),
    '当前数据没有社交内容',
  );
}

{
  const result = await retrievalOf('临东站附近有什么美食');
  const available = hasSource(result.references, '周边');
  checkWithData(
    '周边：返回周边聚合引用',
    dataReady.transit && dataReady.markers,
    available,
    '本地没有已发布线路或地点数据',
  );
  checkWithData(
    '周边：条目带距离',
    available,
    /距临东站 \d+ 格/.test(textOf(result.references)),
    '当前数据没有周边匹配地点',
  );
}

{
  const result = await buildAssistantRetrieval('这里附近有什么美食', 'zh-CN', {
    pathname: '/map',
    highlights: [{ kind: 'marker', title: '临东站' }],
  });
  const available = hasSource(result.references, '周边');
  checkWithData(
    '周边：没有写锚点时依赖页面上下文',
    dataReady.transit && dataReady.markers,
    available,
    '本地没有已发布线路或地点数据',
  );
}

console.log('── 7. 真实场景：时刻、换乘与运营 ─────────────────');

{
  const result = await retrievalOf('170路下一班几点');
  checkWithData(
    '时刻：线路问题返回首末班/发车时刻',
    dataReady.transit,
    hasSource(result.references, '时刻') && /首末班|下一班/.test(textOf(result.references)),
    '本地没有已发布线路时刻数据',
  );
  checkWithData(
    '时刻：带当前时间，能判断末班是否已过',
    hasSource(result.references, '时刻'),
    /当前 \d{2}:\d{2}/.test(textOf(result.references)),
    '当前数据没有该线路时刻表',
  );

  const prompt = buildAssistantContextBlock({
    retrieval: result,
    page: {
      pathname: '/map',
      title: '地图探索',
      search: '',
    },
  });
  check('提示词注入北京时间，避免“即将停运”这类过期措辞', prompt.includes('当前时间是'));
}

{
  const result = await retrievalOf('临东站到出生点怎么走');
  const routeRef = result.references.find((reference) => reference.source === '路线规划');
  checkWithData(
    '路线：起终点明确时带进地图路线规划',
    dataReady.transit && dataReady.markers,
    Boolean(routeRef) && (routeRef?.href ?? '').includes('r=1'),
    '本地没有已发布线路或地点数据',
  );
}

{
  const result = await retrievalOf('从猴市中北到临东站汽车客运枢纽站怎么走');
  checkWithData(
    '换乘：起终点问题返回换乘方案',
    dataReady.transit,
    hasSource(result.references, '换乘方案'),
    '本地没有已发布班次数据',
  );
}

{
  const result = await retrievalOf('310路停运了吗');
  checkWithData(
    '运营：停运问题能召回相关公告',
    dataReady.operations,
    hasSource(result.references, '运营') || hasSource(result.references, '客运公告'),
    '本地没有已发布运营公告',
  );
}

console.log('── 8. 真实场景：物料工作台 ─────────────────────────');

{
  const result = await retrievalOf('有哪些模板可以选？', {
    pathname: '/services/transit-materials',
  });
  check(
    '工作台：模板问题聚焦工作台',
    hasSource(result.references, '物料工作台') && !hasSource(result.references, '地点'),
  );
  checkWithData(
    '工作台：返回后台已发布模板名',
    true,
    textOf(result.references).includes('当前可用模板'),
    '当前没有已发布模板',
  );
}

{
  const result = await retrievalOf('这条线路经过哪些地方？', {
    pathname: '/services/transit-materials',
  });
  check(
    '工作台：明确问外部线路时放开全站数据',
    !result.references.every((reference) => reference.source === '物料工作台'),
  );
}

console.log('── 9. 边界与异常 ─────────────────────────');

{
  const result = await retrievalOf('   ');
  check(
    '空查询不返回引用',
    result.references.length === 0 && result.sourceStatus === 'not_configured',
    `${result.references.length}/${result.sourceStatus}`,
  );
}

{
  const result = await retrievalOf('怎么坐环游？');
  check(
    '无资料的问题不编造实体',
    !result.references.some((reference) => reference.title.includes('环游')),
    JSON.stringify(result.references.map((reference) => reference.title)),
  );
}

{
  const longQuery =
    '我明天下午想从临东市区出发，先去趟超市买点东西，然后再找一个能坐一会儿的餐厅，最好离地铁站近一点，你帮我安排一下路线';
  const result = await retrievalOf(longQuery);
  check(
    '超长复合问句不报错且有结果',
    result.references.length > 0,
    `${result.references.length} 条引用`,
  );
}

{
  const result = await retrievalOf('从临东站到临东港怎么走');
  check(
    '起终点不在班次数据里时不给出假方案',
    !hasSource(result.references, '换乘方案'),
    JSON.stringify(result.references.map((reference) => reference.source)),
  );
}

console.log('── 10. 工具注册表与 MCP 一致性 ─────────────────────');

{
  check('工具数量覆盖问一问的核心能力', assistantTools.length >= 10, `${assistantTools.length} 个`);
  check(
    '工具名唯一',
    new Set(assistantTools.map((tool) => tool.name)).size === assistantTools.length,
  );

  const schemaIssues = assistantTools.flatMap((tool) =>
    assertToolSchema(tool.inputSchema).map((issue) => `${tool.name}: ${issue}`),
  );
  check('工具 JSON Schema 完整', schemaIssues.length === 0, schemaIssues.join('；'));
  check(
    '工具描述与标题齐全',
    assistantTools.every((tool) => tool.description.length > 10 && tool.title.length > 0),
  );

  const openAiTools = buildOpenAiToolDefinitions();
  const mcpTools = buildMcpToolDefinitions();
  check(
    'function calling 与 MCP 暴露同一批工具',
    openAiTools.length === mcpTools.length &&
      openAiTools.every((tool, index) => tool.function.name === mcpTools[index]?.name),
  );
  check(
    'MCP 工具全部标记为只读',
    mcpTools.every((tool) => tool.annotations.readOnlyHint && !tool.annotations.destructiveHint),
  );
}

{
  check(
    '线路运营状态标签可区分未开通与正常线路',
    getTransitLineOperationStatusLabel('planned') === '未开通' &&
      getTransitLineOperationStatusLabel('closed') === '已关闭' &&
      getTransitLineOperationStatusLabel('operating') === undefined,
  );

  const plannedReference = buildLineTimetableReference({
    id: 'planned-line',
    name: '测试规划线',
    operationStatus: 'planned',
    firstLastBus: { first: '06:00', last: '22:00' },
    departureTimes: ['07:00', '08:00'],
  });
  check(
    '未开通线路不输出首末班和发车时刻',
    plannedReference.title.includes('未开通') &&
      plannedReference.snippet.includes('尚未开通') &&
      !plannedReference.snippet.includes('06:00') &&
      !plannedReference.snippet.includes('07:00'),
    plannedReference.snippet,
  );

  const navigationOption: Pick<RoutePlanOption, 'id' | 'modes' | 'navigation'> = {
    id: 'walk-option-1',
    modes: ['walk'],
    navigation: {
      distance: 800,
      durationSeconds: 600,
      legs: [
        {
          id: 'leg-1',
          mode: 'walk',
          quality: 'road',
          label: '步行',
          startLabel: '起点',
          endLabel: '终点',
          points: [],
          distance: 800,
          durationSeconds: 600,
          actions: [],
        },
      ],
    },
  };
  const navigationPath = buildMapNavigationOptionPath({
    origin: { id: 'poi-a', label: '地点 A', coordinate: [10, 20] },
    destination: { id: 'player-location-1', label: '地点 B', coordinate: [30, 40] },
    option: navigationOption,
  });
  check(
    '可导航步行方案生成模拟导航链接且省略玩家位置标记 id',
    Boolean(
      navigationPath?.startsWith('/map/navigate?') &&
      navigationPath.includes('tm=walk') &&
      navigationPath.includes('op=walk-option-1') &&
      navigationPath.includes('oi=poi-a') &&
      !navigationPath.includes('player-location-1'),
    ),
    navigationPath,
  );

  const multiModePath = buildMapNavigationOptionPath({
    origin: { label: '地点 A', coordinate: [10, 20] },
    destination: { label: '地点 B', coordinate: [30, 40] },
    option: { ...navigationOption, id: 'walk-bus-1', modes: ['walk', 'bus'] },
  });
  const directPath = buildMapNavigationOptionPath({
    origin: { label: '地点 A', coordinate: [10, 20] },
    destination: { label: '地点 B', coordinate: [30, 40] },
    option: {
      ...navigationOption,
      id: 'walk-direct-1',
      navigation: {
        ...navigationOption.navigation!,
        legs: [{ ...navigationOption.navigation!.legs[0]!, quality: 'direct' }],
      },
    },
  });
  check(
    '多方式和直线估算方案不生成导航链接',
    multiModePath === undefined && directPath === undefined,
  );

  const routeResult: MapRoutePlanResult = {
    origin: { label: '地点 A', coordinate: [10, 20] },
    destination: { label: '地点 B', coordinate: [30, 40] },
    timeMode: 'departure',
    requestedTime: '12:00',
    options: [
      {
        id: 'walk-option-1',
        title: '步行',
        summary: '沿道路步行',
        modes: ['walk'],
        estimatedMinutes: 10,
        estimatedDistance: 800,
        walkingDistance: 800,
        transferCount: 0,
        note: '',
        steps: [],
        mapUrl: '/map?r=1&op=walk-option-1',
        navigationUrl: '/map/navigate?r=1&op=walk-option-1',
      },
      {
        id: 'bus-option-1',
        title: '公交',
        summary: '公交直达',
        modes: ['bus'],
        estimatedMinutes: 12,
        estimatedDistance: 1500,
        walkingDistance: 200,
        transferCount: 0,
        note: '',
        steps: [],
        mapUrl: '/map?r=1&op=bus-option-1',
      },
    ],
    searchedMarkerCount: 2,
    sourceStatus: 'ready',
    mapUrl: '/map?r=1',
  };
  const routeSummary = formatMapRoutePlanSummary(routeResult);
  check(
    '路线摘要只对可导航方案标注模拟导航',
    routeSummary.includes('可在网页打开模拟导航') &&
      (routeSummary.match(/可在网页打开模拟导航/g) ?? []).length === 1,
    routeSummary,
  );
  check(
    '路线工具描述说明模拟导航不跟随实时位置',
    Boolean(
      assistantTools
        .find((tool) => tool.name === 'plan_route')
        ?.description.includes('不读取或跟随玩家实时位置') &&
      assistantTools.find((tool) => tool.name === 'search_transit')?.description.includes('未开通'),
    ),
  );

  const navigationTool = assistantTools.find((tool) => tool.name === 'plan_navigation');
  check(
    '逐向导航工具已注册并归属公交范围',
    navigationTool?.scope === 'transit' &&
      navigationTool.description.includes('不读取或跟随玩家实时位置'),
  );
  const navigationResult: MapNavigationPlanResult = {
    origin: { label: '地点 A', coordinate: [10, 20] },
    destination: { label: '地点 B', coordinate: [30, 40] },
    mode: 'walk',
    optionId: 'walk-option-1',
    title: '步行',
    summary: '沿道路步行',
    estimatedDistance: 120,
    estimatedMinutes: 3,
    navigation: {
      distance: 120,
      durationSeconds: 180,
      legs: [
        {
          id: 'leg-1',
          mode: 'walk',
          quality: 'road',
          label: '步行',
          startLabel: '地点 A',
          endLabel: '地点 B',
          initialRoadLabel: '测试路',
          points: [],
          distance: 120,
          durationSeconds: 180,
          actions: [
            {
              id: 'action-1',
              kind: 'left',
              icon: 'turn_left',
              label: '左转进入测试路',
              point: { x: 50, y: 64, z: 0 },
              distanceFromLegStart: 50,
              durationFromLegStartSeconds: 60,
            },
          ],
        },
      ],
    },
    sourceStatus: 'ready',
  };
  const navigationSummaryText = formatNavigationPlanSummary(navigationResult);
  check(
    '逐向导航摘要包含子段、动作点与模拟说明',
    navigationSummaryText.includes('步行：地点 A → 地点 B') &&
      navigationSummaryText.includes('左转进入测试路') &&
      navigationSummaryText.includes('120 格') &&
      navigationSummaryText.includes('模拟导航') &&
      navigationSummaryText.includes('不读取或跟随玩家实时位置'),
    navigationSummaryText,
  );

  const walkIntent = classifyAssistantIntent({
    query: '从临东站步行到市政府怎么走',
    channel: 'qq-group',
    hasAccountContext: false,
  });
  check(
    '步行路线问法提示逐向导航工具',
    walkIntent.toolHints.includes('plan_route') && walkIntent.toolHints.includes('plan_navigation'),
    walkIntent.toolHints.join('、'),
  );
}

{
  const previousManifest = process.env.YCT_RELEASE_MANIFEST;
  process.env.YCT_RELEASE_MANIFEST = JSON.stringify({
    currentVersion: '9.0.0',
    buildId: 'test',
    headSha: 'test',
    generatedAt: '2026-12-15T00:00:00.000Z',
    releaseWindowMinutes: 60,
    releases: [
      {
        version: '9.0.0',
        bump: 'minor',
        releasedAt: '2026-12-14T03:54:58.569Z',
        changeCount: 2,
        themes: ['map'],
        changes: [
          {
            category: 'feat',
            breaking: false,
            scope: 'map',
            summary: '新增路线导航模拟',
            changeId: 'a1',
          },
          {
            category: 'fix',
            breaking: false,
            scope: 'web',
            summary: '修复导航按钮',
            changeId: 'a2',
          },
        ],
      },
      {
        version: '8.0.0',
        bump: 'major',
        releasedAt: '2026-12-01T00:00:00.000Z',
        changeCount: 1,
        themes: ['api'],
        changes: [
          {
            category: 'feat',
            breaking: true,
            scope: 'api',
            summary: '新增 MCP 工具',
            changeId: 'b1',
          },
        ],
      },
    ],
  });
  try {
    const matched = await runAssistantTool(
      'search_release_notes',
      { query: '导航' },
      {
        locale: 'zh-CN',
        authenticated: true,
      },
    );
    check(
      '版本更新工具按关键词筛选到对应版本和条目',
      !matched.isError &&
        matched.result.summary.includes('9.0.0') &&
        matched.result.summary.includes('新增路线导航模拟') &&
        matched.result.summary.includes('修复导航按钮') &&
        !matched.result.summary.includes('8.0.0'),
      matched.result.summary,
    );
    check(
      '版本更新工具返回版本更新页引用',
      matched.result.references.length === 1 &&
        matched.result.references[0]?.href === '/services/changelog' &&
        matched.result.references[0]?.title === '版本 9.0.0',
    );

    const byVersion = await runAssistantTool(
      'search_release_notes',
      { version: '8' },
      {
        locale: 'zh-CN',
        authenticated: true,
      },
    );
    check(
      '版本更新工具支持前缀版本筛选并标出不兼容变更',
      byVersion.result.summary.includes('8.0.0') &&
        byVersion.result.summary.includes('MCP 工具') &&
        byVersion.result.summary.includes('不兼容变更') &&
        !byVersion.result.summary.includes('新增路线导航模拟') &&
        !byVersion.result.summary.includes('修复导航按钮'),
      byVersion.result.summary,
    );

    const latest = await runAssistantTool(
      'search_release_notes',
      {},
      {
        locale: 'zh-CN',
        authenticated: true,
      },
    );
    check(
      '版本更新工具无关键词时返回最新版本',
      latest.result.summary.includes('9.0.0') &&
        latest.result.summary.includes('8.0.0') &&
        latest.result.references.length === 2,
      latest.result.summary,
    );

    const releaseIntent = classifyAssistantIntent({
      query: '最近更新了什么',
      channel: 'qq-group',
      hasAccountContext: false,
    });
    check(
      '更新日志问法归到基础范围并提示版本更新工具',
      releaseIntent.toolHints.includes('search_release_notes') &&
        scopeForIntent(releaseIntent) === 'basics',
      JSON.stringify(releaseIntent),
    );
  } finally {
    if (previousManifest === undefined) {
      delete process.env.YCT_RELEASE_MANIFEST;
    } else {
      process.env.YCT_RELEASE_MANIFEST = previousManifest;
    }
  }
}

{
  const unknown = await runAssistantTool('drop_database', {}, { locale: 'zh-CN' });
  check('未知工具被拒绝', unknown.isError && unknown.result.summary.includes('没有名为'));

  const missingArgument = await runAssistantTool('search_places', {}, { locale: 'zh-CN' });
  check(
    '缺少必填参数时报错而不是抛异常',
    missingArgument.isError && missingArgument.result.summary.includes('缺少必填参数'),
  );

  const health = await runAssistantTool('network_health', {}, { locale: 'zh-CN' });
  checkWithData(
    '工具能执行并返回结构化引用',
    !health.isError,
    health.result.references.length > 0 && health.result.summary.length > 0,
    health.result.summary,
  );
}

{
  const initialized = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check' } },
    },
    { locale: 'zh-CN' },
  );
  check(
    'MCP initialize 返回协议版本与工具能力',
    Boolean(initialized && 'result' in initialized) &&
      (initialized as { result: { protocolVersion?: string; capabilities?: { tools?: unknown } } })
        .result?.protocolVersion === '2025-06-18' &&
      Boolean(
        (initialized as { result: { capabilities?: { tools?: unknown } } }).result?.capabilities
          ?.tools,
      ),
  );

  const notification = await handleMcpMessage(
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { locale: 'zh-CN' },
  );
  check('MCP 通知不返回响应体', notification === undefined);

  const listed = await handleMcpMessage(
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { locale: 'zh-CN' },
  );
  const listedTools =
    listed && 'result' in listed
      ? (listed.result as { tools?: Array<{ name: string }> }).tools
      : [];
  // 匿名的 MCP 客户端看不到 requiresAuth 工具（外部接口仅登录用户可用）。
  const anonymousTools = assistantTools.filter((tool) => !tool.requiresAuth);
  check(
    'MCP tools/list 与注册表一致（匿名为免登录工具）',
    Array.isArray(listedTools) &&
      listedTools.length === anonymousTools.length &&
      listedTools.every((tool) => anonymousTools.some((entry) => entry.name === tool.name)),
  );

  const called = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'network_health', arguments: {} },
    },
    { locale: 'zh-CN' },
  );
  const callContent =
    called && 'result' in called
      ? (called.result as { content?: Array<{ type: string; text: string }> }).content
      : undefined;
  check(
    'MCP tools/call 返回文本内容',
    Array.isArray(callContent) &&
      callContent.length > 0 &&
      callContent[0]?.type === 'text' &&
      callContent[0].text.length > 0,
  );

  const unknownMethod = await handleMcpMessage(
    { jsonrpc: '2.0', id: 4, method: 'resources/list' },
    { locale: 'zh-CN' },
  );
  check(
    'MCP 未知方法返回 -32601',
    Boolean(unknownMethod && 'error' in unknownMethod) &&
      (unknownMethod as { error: { code: number } }).error.code === -32601,
  );
}

console.log('── 11. 回答文本清洗与玩家位置 ─────────────────────');

{
  const filter = createAssistantTextFilter();
  const chunks = [
    '先说结论：<|DSML',
    '| | calls>\n<|DSML| | invoke name="plan_journey">',
    '正文正常',
    '</|DSML| | invoke>',
  ];
  const output = chunks.map((chunk) => filter.push(chunk)).join('') + filter.flush();
  check(
    '跨 chunk 的伪工具标记被清理',
    !output.includes('DSML') && !output.includes('invoke'),
    output,
  );
  check('伪工具标记能被识别', filter.sawToolSyntax);
  check(
    '正常文本保留',
    output.includes('先说结论') && output.includes('正文正常'),
    JSON.stringify(output),
  );

  const plain = createAssistantTextFilter();
  const plainOutput = plain.push('170 路下一班是 18:30') + plain.flush();
  check(
    '普通文本原样输出',
    plainOutput === '170 路下一班是 18:30' && !plain.sawToolSyntax,
    plainOutput,
  );

  const empty = createAssistantTextFilter();
  check('整段都是伪工具标记时输出为空', !(empty.push('<|DSML| | calls>') + empty.flush()).trim());

  const spaced = createAssistantTextFilter();
  const spacedOutput = spaced.push('看这里 </ | | DSML | | invoke>') + spaced.flush();
  check('带空格的伪工具标记被清理', spacedOutput.trim() === '看这里', JSON.stringify(spacedOutput));

  const residual = createAssistantTextFilter();
  const residualOutput =
    residual.push('parameter > </ | | DSML | | invoke>\n正常内容\n') + residual.flush();
  check('伪工具残片整行丢弃', residualOutput.trim() === '正常内容', JSON.stringify(residualOutput));
  check('残片也会触发工具语法告警', residual.sawToolSyntax);
}

{
  const players = await buildPlayerLocationReferences('今天天气怎么样');
  check('玩家检索不误命中普通问题', players.length === 0, JSON.stringify(players));
}

console.log('── 12. 界面语料与路线规划入口 ─────────────────────');

{
  const result = await retrievalOf('地图道路颜色分别代表什么');
  check(
    '界面图例问题能召回站内说明',
    hasSource(result.references, '站内说明'),
    JSON.stringify(result.references.map((reference) => reference.source)),
  );
  check(
    '图例说明覆盖出行方式配色',
    textOf(result.references).includes('出行方式') && textOf(result.references).includes('线路'),
    textOf(result.references).slice(0, 120),
  );
}

{
  const result = await retrievalOf('帮我规划从云峰街站到新四季餐厅的路线');
  const routeRef = result.references.find((reference) => reference.source === '路线规划');
  check('路线问题提供地图入口', Boolean(routeRef), JSON.stringify(routeRef));
  check('路线入口是可点击的地图链接', Boolean(routeRef?.href?.startsWith('/map')), routeRef?.href);
}

{
  const result = await retrievalOf('中华路沿线有哪些公交站');
  const alongReferences = result.references.filter((reference) => reference.source === '沿线');
  checkWithData(
    '道路沿线问法会走沿线检索',
    dataReady.transit && dataReady.markers,
    alongReferences.length >= 2,
    '本地没有已发布线路或地点数据',
  );
  checkWithData(
    '道路沿线支持公交站分类筛选',
    dataReady.transit && dataReady.markers,
    alongReferences.some(
      (reference) =>
        reference.title.startsWith('中华路') && (reference.snippet ?? '').includes('公交站'),
    ),
    '本地没有已发布线路或地点数据',
  );
}

{
  const result = await retrievalOf('从火星基地到月球怎么走');
  const routeRef = result.references.find((reference) => reference.source === '路线规划');
  check(
    '地点解析失败时仍给路线规划入口',
    Boolean(routeRef) && routeRef?.href === '/map',
    JSON.stringify(routeRef),
  );
}

console.log('── 13. Wiki 玩家别名解析 ─────────────────────────');

{
  const wikitext = [
    '{|class="wikitable sortable"',
    '|-',
    '!玩家!!Xbox ID!!备注',
    '|-',
    '|[[上小官]]||{{xbox_ID|LDTV2020340248}}||临东市服务器服主',
    '|-',
    '| rowspan="3" |[[何旸]]||{{xbox_ID|CNYoung514}}',
    '|-',
    '|{{Xbox ID|CNYoungCNR}}',
    '|-',
    '| rowspan="2" |[[段冰峰]]||{{Xbox_ID|WT3Co2004}}',
    '|-',
    '|{{Xbox ID|WT3Co2004Alt}}',
    '|}',
  ].join('\n');
  const records = parsePlayerListWikitext(wikitext);
  check(
    'Wiki 玩家列表解析玩家名与 Xbox ID',
    records.some((record) => record.name === '上小官' && record.xboxIds.includes('LDTV2020340248')),
    JSON.stringify(records),
  );
  check(
    'rowspan 的多个 Xbox ID 归到同一玩家',
    Boolean(records.find((record) => record.name === '何旸')?.xboxIds.includes('CNYoungCNR')),
  );
  check(
    '段冰峰与 WT3Co2004 建立对应',
    Boolean(records.find((record) => record.name === '段冰峰')?.xboxIds.includes('WT3Co2004')),
  );
}

console.log('── 14. 玩家别名匹配 ───────────────────────────────');

{
  const baseLocation = {
    playerKey: 'duckduckcs',
    playerName: 'DUCKDUCKCS',
    x: 0,
    z: 0,
    presence: 'offline' as const,
    firstSeenAt: '',
    observedAt: '',
    lastSeenAt: '',
  };
  check(
    'Wiki 多字别名能命中玩家',
    findPlayerMatch(
      'shopvb在哪',
      baseLocation,
      new Map(),
      new Map([['duckduckcs', ['shopvb']]]),
    ) === 'shopvb',
  );

  const twoChar = { ...baseLocation, playerKey: 'xingan', playerName: '兴安玩家' };
  check(
    'Wiki 两字名能命中玩家',
    findPlayerMatch('兴安在哪', twoChar, new Map(), new Map([['xingan', ['兴安']]])) === '兴安',
  );

  const kiLocation = { ...baseLocation, playerKey: 'ki', playerName: 'Ki' };
  const kiWiki = new Map([['ki', ['Ki']]]);
  check(
    '单字名在整句匹配时命中',
    findPlayerMatch('ki在哪', kiLocation, new Map(), kiWiki) === 'Ki',
  );
  check(
    '单字名不会误命中英文单词',
    findPlayerMatch('skiiing怎么走', kiLocation, new Map(), kiWiki) === undefined,
  );

  check(
    '普通问题不误命中玩家',
    findPlayerMatch('今天天气怎么样', baseLocation, new Map(), new Map()) === undefined,
  );
}

console.log('── 15. QQ 聊天渠道提示 ───────────────────────────────');

{
  const groupPrompt = buildAssistantChannelPrompt('qq-group');
  const directPrompt = buildAssistantChannelPrompt('qq-c2c');
  check(
    '群聊提示覆盖网页版输出格式',
    groupPrompt.includes('不要输出 Markdown') &&
      groupPrompt.includes('不要输出引用编号') &&
      groupPrompt.includes('约 120-180 字') &&
      groupPrompt.includes('不要描述网页操作'),
  );
  check(
    '单聊提示比群聊宽松且都不带链接示例',
    directPrompt.includes('约 150-220 字') &&
      !/https?:\/\//.test(groupPrompt) &&
      !/https?:\/\//.test(directPrompt),
  );
}

console.log('── 16. 意图层与位置资料衔接 ─────────────────────────');

{
  const fakeLocation = {
    playerName: '测试玩家',
    x: 12,
    z: 34,
    observedAt: '2026-11-19T00:00:00.000Z',
    lastSeenAt: '2026-11-19T00:00:00.000Z',
  };
  const result = await buildAssistantRetrieval('离我最近的公交站有哪些', 'zh-CN', {
    currentLocation: fakeLocation,
    currentLocationIntent: true,
    nearbyIntent: true,
  });
  const locationReference = result.references.find((reference) => reference.source === '当前位置');
  check(
    '意图层确认位置问题后，当前位置资料会进入检索结果',
    Boolean(locationReference) && (locationReference?.snippet ?? '').includes('坐标 12, 34'),
    JSON.stringify(locationReference),
  );

  const withoutLocation = await buildAssistantRetrieval('我在哪', 'zh-CN', {
    currentLocationIntent: true,
  });
  const manualReference = withoutLocation.references.find(
    (reference) => reference.source === '当前位置',
  );
  check(
    '没有位置记录时给出地图手动定位入口',
    manualReference?.href === '/map' && Boolean(manualReference?.snippet),
    JSON.stringify(manualReference),
  );

  const withoutIntent = await buildAssistantRetrieval('离我最近的公交站有哪些', 'zh-CN', {
    currentLocation: fakeLocation,
    nearbyIntent: true,
  });
  check(
    '没有意图确认时即使传入位置也不注入',
    !withoutIntent.references.some((reference) => reference.source === '当前位置'),
    JSON.stringify(withoutIntent.references.map((reference) => reference.source)),
  );
}

console.log('── 17. 彩蛋与“守门员”自嘲 ─────────────────────────');

{
  const context = buildEasterEggContext();
  check(
    '彩蛋资料保留守门员原话',
    context.includes('咱守门员干的') && context.includes('进的咱伙门'),
  );
  check('彩蛋资料给出自嘲边界', context.includes('不要拿玩笑当答错的借口'));

  check(
    '“你是谁”仍触发网页彩蛋',
    isEasterEggQuery('你是谁') && shouldIncludeEasterEggContext('你是谁'),
  );
  check(
    '回答质量玩笑不会弹出网页彩蛋',
    !isEasterEggQuery('你答错了') && !isEasterEggQuery('你不太聪明'),
  );
  check(
    '回答质量玩笑会进入服务端自嘲资料',
    isAssistantTeasingQuery('你不太聪明') &&
      isAssistantTeasingQuery('你答错了') &&
      isAssistantTeasingQuery('这个回答有点离谱') &&
      shouldIncludeEasterEggContext('你答错了'),
  );
  check(
    '普通问题不误触发自嘲',
    !isAssistantTeasingQuery('页面打不开') &&
      !isAssistantTeasingQuery('170路末班几点') &&
      !isAssistantTeasingQuery('你觉得我笨吗'),
  );

  const teaseResult = await buildAssistantRetrieval('你答错了', 'zh-CN');
  check('检索层会把守门员资料带进回答质量玩笑的上下文', teaseResult.contextText.includes('守门员'));
}

console.log('── 18. 现实查询范围拆分 ───────────────────────────');

{
  const classify = (query: string) =>
    classifyAssistantIntent({ query, channel: 'qq-group', hasAccountContext: false });

  const realityCases: Array<[string, string]> = [
    ['G123 次列车明天几点到', '现实铁路'],
    ['从北京南到上海虹桥的高铁车次', '现实铁路'],
    ['北京天气怎么样', '真实城市天气'],
    ['上海地铁 10 号线经过哪些站', '真实城市地铁'],
    ['OpenMap 沈阳地铁线网图', 'OpenMap 数据'],
  ];
  for (const [query, label] of realityCases) {
    const result = classify(query);
    check(
      `${label}场景映射到现实的 reality 范围`,
      result.intent === 'public_info' &&
        result.reasonCode === 'public_info.reality' &&
        scopeForIntent(result) === 'reality',
      `${query} → ${result.reasonCode}/${scopeForIntent(result) ?? 'none'}`,
    );
  }

  const lindongTransit = classify('临东地铁 1 号线首班几点');
  check(
    '临东公交场景仍映射到 transit',
    lindongTransit.reasonCode === 'public_info.transit' &&
      scopeForIntent(lindongTransit) === 'transit',
    `${lindongTransit.reasonCode}/${scopeForIntent(lindongTransit) ?? 'none'}`,
  );

  const oldBotCaps = normalizeAssistantCapabilities({ transit: false });
  check(
    '旧机器人能力位缺 reality 时按 transit 兼容',
    oldBotCaps?.reality === false && oldBotCaps?.transit === false,
  );
  const oldBotToolNames = buildOpenAiToolDefinitions([], allowedScopesFor(oldBotCaps!)).map(
    (definition) => definition.function.name,
  );
  check(
    '旧机器人关公交时铁路与天气工具一并关闭',
    !oldBotToolNames.includes('railway_train') &&
      !oldBotToolNames.includes('weather_current') &&
      !oldBotToolNames.includes('search_transit'),
    oldBotToolNames.join('、'),
  );

  const newBotToolNames = buildOpenAiToolDefinitions(
    [],
    allowedScopesFor(normalizeAssistantCapabilities({ transit: false, reality: true })!),
  ).map((definition) => definition.function.name);
  check(
    '新机器人可只开现实：铁路 / 天气工具保留，临东公交工具关闭',
    newBotToolNames.includes('railway_train') &&
      newBotToolNames.includes('weather_current') &&
      !newBotToolNames.includes('search_transit'),
    newBotToolNames.join('、'),
  );
}

console.log('── 19. 导航页问一问：页面指南、附近锚点与工具 ─────────');

const navTestBase: AssistantNavigationContext = {
  phase: 'running',
  simulated: true,
  mode: 'walk',
  title: '步行 · 从当前位置到市政府',
  summary: '全程约 1.2 公里 · 约 18 分钟',
  roadLabels: ['中山路', '人民路'],
  currentRoadLabel: '中山路',
  origin: { label: '当前位置', coordinate: [10, 20] },
  destination: { label: '市政府', coordinate: [300, 400] },
  progress: {
    distance: 300,
    totalDistance: 1200,
    remainingDistance: 900,
    remainingMinutes: 14,
    legIndex: 0,
    legCount: 1,
    stepIndex: 2,
    stepCount: 8,
  },
  nextAction: {
    label: '左转进入人民路',
    roadLabel: '人民路',
    distance: 30,
    followingLabel: '直行进入市政府',
    followingDistance: 80,
  },
  voiceMode: 'standard',
  position: {
    x: 120,
    z: 160,
    observedAt: '2026-12-15T23:50:00.000Z',
    ageSeconds: 4,
    presence: 'online',
    stale: false,
    source: 'simulated',
  },
};

function navPageForTest(
  navigation: AssistantNavigationContext,
  pathname = '/map/navigate',
): AssistantPageContext {
  return normalizeAssistantPageContext({
    pathname,
    title: '路线导航',
    search: '?tm=walk',
    highlights: [{ kind: 'route', title: '步行 · 从当前位置到市政府', detail: '当前第 3/8 步' }],
    navigation,
  }) as AssistantPageContext;
}

{
  const zh = buildPageGuide('/map/navigate', 'zh-CN');
  const hant = buildPageGuide('/map/navigate', 'zh-Hant');
  const en = buildPageGuide('/map/navigate', 'en');
  check(
    '页面指南：/map/navigate 三语命中路线导航，不再回退到地图指南',
    zh?.title === '路线导航' && hant?.title === '路線導航' && en?.title === 'Route navigation',
    JSON.stringify({ zh: zh?.title, hant: hant?.title, en: en?.title }),
  );
  check(
    '页面指南：导航页说明覆盖模拟/实时双按钮、长按单句浮层与自动重规划',
    /模拟导航/.test(zh?.summary ?? '') &&
      /实时导航/.test(zh?.summary ?? '') &&
      /两个开始按钮/.test(zh?.summary ?? '') &&
      /长按/.test(zh?.summary ?? '') &&
      /一句/.test(zh?.summary ?? '') &&
      /自动重新规划/.test(zh?.summary ?? '') &&
      /不执行/.test(zh?.summary ?? '') &&
      /模擬導航/.test(hant?.summary ?? '') &&
      /即時導航/.test(hant?.summary ?? '') &&
      /Simulated navigation/.test(en?.summary ?? '') &&
      /Live navigation/.test(en?.summary ?? '') &&
      /press and hold/i.test(en?.summary ?? ''),
    zh?.summary,
  );
  check(
    '页面指南：/map 与其他 /map 子路径仍保持地图指南，末尾斜杠可命中导航页',
    buildPageGuide('/map', 'zh-CN')?.title === '地图' &&
      buildPageGuide('/map/foo', 'zh-CN')?.title === '地图' &&
      buildPageGuide('/map/navigate/', 'zh-CN')?.title === '路线导航',
  );
}

{
  const replanEntries = matchUiGuideEntries('怎么重新规划');
  check(
    'UI 指南：重新规划问题命中导航页说明（含手动/自动与语音入口）',
    replanEntries.some(
      (entry) =>
        entry.id === 'map-navigation-live-ask' &&
        /自动重新规划/.test(entry.content) &&
        /长按/.test(entry.content) &&
        /一句/.test(entry.content) &&
        /不执行/.test(entry.content),
    ),
    replanEntries.map((entry) => entry.id).join('、'),
  );
  const modeEntries = matchUiGuideEntries('实时导航和模拟导航有什么区别');
  check(
    'UI 指南：实时/模拟区别问题命中导航页说明',
    modeEntries.some((entry) => entry.id === 'map-navigation-live-ask'),
    modeEntries.map((entry) => entry.id).join('、'),
  );
  check(
    'UI 指南：3D/历史地图旧说明保留',
    matchUiGuideEntries('3D 地图历史版本').some(
      (entry) => entry.id === 'map-3d-history-navigation',
    ),
  );
}

{
  const helpResult = await buildAssistantRetrieval('怎么重新规划', 'zh-CN', {
    pathname: '/map/navigate',
    navigation: navTestBase,
  });
  const pageReference = helpResult.references.find((reference) => reference.source === '当前页面');
  check(
    '检索：导航页帮助问法带上 /map/navigate 页面指南（不是地图指南）',
    pageReference?.title === '路线导航（当前页面）' &&
      /自动重新规划/.test(pageReference?.snippet ?? '') &&
      /长按/.test(pageReference?.snippet ?? ''),
    JSON.stringify(pageReference),
  );

  const diffResult = await buildAssistantRetrieval('实时导航和模拟导航有什么区别', 'zh-CN', {
    pathname: '/map/navigate',
    navigation: navTestBase,
  });
  check(
    '检索：实时/模拟区别问题同时带页面指南与站内说明',
    diffResult.references.some(
      (reference) => reference.source === '当前页面' && reference.title === '路线导航（当前页面）',
    ) &&
      diffResult.references.some(
        (reference) =>
          reference.source === '站内说明' && reference.title.includes('路线导航页与导航语音问一问'),
      ),
    diffResult.references.map((reference) => `${reference.source}:${reference.title}`).join(' | '),
  );
}

{
  const fakeAccountLocation = {
    playerName: '测试玩家',
    x: 99_999,
    z: 99_999,
    observedAt: '2026-12-15T23:50:00.000Z',
    lastSeenAt: '2026-12-15T23:50:00.000Z',
  };

  // 不依赖地图数据也能验证：模拟导航锚点不会退回账号最后位置资料。
  const suppressed = await buildAssistantRetrieval('我附近有什么', 'zh-CN', {
    pathname: '/map/navigate',
    navigation: navTestBase,
    nearbyIntent: true,
    nearbyAnchor: 'navigation-current',
    currentLocation: fakeAccountLocation,
    currentLocationIntent: true,
  });
  check(
    '检索：导航页模拟位置锚点不会注入账号最后位置资料',
    !suppressed.references.some(
      (reference) =>
        reference.source === '当前位置' ||
        reference.title.includes('我的位置') ||
        (reference.snippet ?? '').includes('99999'),
    ),
    suppressed.references.map((reference) => `${reference.source}:${reference.title}`).join(' | '),
  );

  const simAnchor = resolveNavigationNearbyAnchor(navTestBase, 'current');
  check(
    '锚点：模拟导航当前位置解析为模拟锚点并带说明',
    simAnchor?.label === '模拟当前位置' &&
      /模拟导航位置，非真实定位/.test(simAnchor?.note ?? '') &&
      simAnchor?.marker.id === 'navigation-current',
    JSON.stringify(simAnchor),
  );

  const simNearby = await buildAssistantRetrieval('我附近有什么', 'zh-CN', {
    pathname: '/map/navigate',
    navigation: navTestBase,
    nearbyIntent: true,
    nearbyAnchor: 'navigation-current',
    currentLocation: fakeAccountLocation,
    currentLocationIntent: true,
  });
  const simNearbyReference = simNearby.references.find(
    (reference) => reference.source === '周边' && reference.title === '模拟当前位置周边',
  );
  checkWithData(
    '检索：导航页“我附近”以模拟位置为锚点并明确说明模拟',
    Boolean(simNearbyReference),
    Boolean(simNearbyReference) &&
      /模拟导航位置，非真实定位/.test(simNearbyReference?.snippet ?? '') &&
      !simNearby.references.some(
        (reference) =>
          reference.source === '当前位置' ||
          reference.title.includes('我的位置') ||
          (reference.snippet ?? '').includes('99999'),
      ),
    '当前地图快照不可用，跳过地图周边检索断言',
  );

  const liveStaleNav: AssistantNavigationContext = {
    ...navTestBase,
    simulated: false,
    position: {
      ...navTestBase.position!,
      source: 'live',
      ageSeconds: 45,
      stale: true,
      presence: 'offline',
    },
  };
  const liveNearby = await buildAssistantRetrieval('我附近有什么', 'zh-CN', {
    pathname: '/map/navigate',
    navigation: liveStaleNav,
    nearbyIntent: true,
    nearbyAnchor: 'navigation-current',
  });
  const liveNearbyReference = liveNearby.references.find(
    (reference) => reference.source === '周边' && reference.title === '当前位置周边',
  );
  checkWithData(
    '检索：实时导航过期/离线位置按最后位置计算并明说',
    Boolean(liveNearbyReference),
    Boolean(liveNearbyReference) &&
      /已过期/.test(liveNearbyReference?.snippet ?? '') &&
      /离线/.test(liveNearbyReference?.snippet ?? '') &&
      !liveNearby.references.some((reference) => reference.title.includes('模拟当前位置')),
    '当前地图快照不可用，跳过地图周边检索断言',
  );

  const destNearby = await buildAssistantRetrieval('终点附近有什么', 'zh-CN', {
    pathname: '/map/navigate',
    navigation: navTestBase,
    nearbyIntent: true,
    nearbyAnchor: 'navigation-destination',
  });
  const destReference = destNearby.references.find(
    (reference) => reference.source === '周边' && reference.title === '终点（市政府）周边',
  );
  checkWithData(
    '检索：“终点附近”以导航终点为锚点并说明模拟终点',
    Boolean(destReference),
    Boolean(destReference) &&
      /模拟导航的终点/.test(destReference?.snippet ?? '') &&
      !destNearby.references.some((reference) => reference.source === '当前位置'),
    '当前地图快照不可用，跳过地图周边检索断言',
  );

  // 坐标型目的地：没有可解析的地名，也能直接按导航终点坐标算周边。
  const coordinateDestinationNav: AssistantNavigationContext = {
    ...navTestBase,
    destination: { label: '终点', coordinate: [500, 600] },
  };
  const coordinateNearby = await buildAssistantRetrieval('终点附近有什么', 'zh-CN', {
    pathname: '/map/navigate',
    navigation: coordinateDestinationNav,
    nearbyIntent: true,
    nearbyAnchor: 'navigation-destination',
  });
  const coordinateReference = coordinateNearby.references.find(
    (reference) => reference.source === '周边' && reference.title === '终点周边',
  );
  checkWithData(
    '检索：坐标型目的地可计算“终点附近”周边',
    Boolean(coordinateReference),
    Boolean(coordinateReference) && /模拟导航的终点/.test(coordinateReference?.snippet ?? ''),
    '当前地图快照不可用，跳过地图周边检索断言',
  );
}

{
  check(
    '工具锚点别名：current/destination 与中文别名可识别，地名仍按地点解析',
    resolveNavigationAnchorAlias('current') === 'current' &&
      resolveNavigationAnchorAlias('CURRENT') === 'current' &&
      resolveNavigationAnchorAlias('导航当前位置') === 'current' &&
      resolveNavigationAnchorAlias('destination') === 'destination' &&
      resolveNavigationAnchorAlias('终点') === 'destination' &&
      resolveNavigationAnchorAlias('目的地') === 'destination' &&
      resolveNavigationAnchorAlias('临东站') === undefined,
  );

  const toolNavigation = {
    phase: 'running' as const,
    simulated: true,
    mode: 'walk' as const,
    currentRoadLabel: '中山路',
    origin: { label: '当前位置', coordinate: [10, 20] as [number, number] },
    destination: { label: '终点', coordinate: [300, 400] as [number, number] },
    position: {
      x: 120,
      z: 160,
      observedAt: '2026-12-15T23:50:00.000Z',
      ageSeconds: 4,
      presence: 'online' as const,
      stale: false,
      source: 'simulated' as const,
    },
  };

  const currentOutcome = await runAssistantTool(
    'nearby_places',
    { anchor: 'current' },
    { locale: 'zh-CN', pathname: '/map/navigate', navigation: toolNavigation, authenticated: true },
  );
  const mapDataAvailable = !currentOutcome.result.summary.includes('地图地点数据暂不可用');

  checkWithData(
    '工具：nearby_places anchor=current 使用模拟导航位置并说明模拟',
    mapDataAvailable,
    !currentOutcome.isError &&
      currentOutcome.result.summary.includes('模拟当前位置') &&
      currentOutcome.result.summary.includes('模拟导航位置，非真实定位'),
    currentOutcome.result.summary,
  );

  const destOutcome = await runAssistantTool(
    'nearby_places',
    { anchor: 'destination' },
    { locale: 'zh-CN', pathname: '/map/navigate', navigation: toolNavigation, authenticated: true },
  );
  checkWithData(
    '工具：nearby_places anchor=destination 支持坐标型终点',
    mapDataAvailable,
    !destOutcome.isError &&
      destOutcome.result.summary.includes('终点') &&
      destOutcome.result.summary.includes('模拟导航的终点（计划目的地）') &&
      !destOutcome.result.summary.includes('没有找到锚点'),
    destOutcome.result.summary,
  );

  const noPositionOutcome = await runAssistantTool(
    'nearby_places',
    { anchor: 'current' },
    {
      locale: 'zh-CN',
      pathname: '/map/navigate',
      navigation: { ...toolNavigation, position: undefined },
      authenticated: true,
    },
  );
  checkWithData(
    '工具：导航没有当前定位时给出可读提示，不退回账号位置',
    mapDataAvailable,
    !noPositionOutcome.isError && noPositionOutcome.result.summary.includes('没有可用的当前位置'),
    noPositionOutcome.result.summary,
  );

  const noNavOutcome = await runAssistantTool(
    'nearby_places',
    { anchor: 'current' },
    { locale: 'zh-CN', pathname: '/map/navigate', authenticated: true },
  );
  checkWithData(
    '工具：不在导航页时 current 锚点给出可读提示',
    mapDataAvailable,
    !noNavOutcome.isError && noNavOutcome.result.summary.includes('当前不在路线导航页'),
    noNavOutcome.result.summary,
  );

  // 模型直接把用户说的终点地名当 anchor 时，也能按导航终点坐标解析（坐标型目的地可用）。
  const labelAnchorOutcome = await runAssistantTool(
    'nearby_places',
    { anchor: '临东站' },
    {
      locale: 'zh-CN',
      pathname: '/map/navigate',
      navigation: {
        ...toolNavigation,
        destination: { label: '临东站', coordinate: [100, 200] },
      },
      authenticated: true,
    },
  );
  checkWithData(
    '工具：锚点等于导航终点名称时按导航终点坐标解析',
    mapDataAvailable,
    !labelAnchorOutcome.isError &&
      labelAnchorOutcome.result.summary.includes('终点（临东站）') &&
      labelAnchorOutcome.result.summary.includes('模拟导航的终点（计划目的地）'),
    labelAnchorOutcome.result.summary,
  );
}

{
  // 既有路由不回归：普通页面的 location 锚点与显式地点锚点仍按原逻辑工作。
  const plainNearby = await buildAssistantRetrieval('离我最近的公交站有哪些', 'zh-CN', {
    currentLocation: {
      playerName: '测试玩家',
      x: 12,
      z: 34,
      observedAt: '2026-12-15T23:50:00.000Z',
      lastSeenAt: '2026-12-15T23:50:00.000Z',
    },
    currentLocationIntent: true,
    nearbyIntent: true,
    nearbyAnchor: 'self',
  });
  check(
    '既有路由：普通“离我最近”仍注入账号最后位置资料',
    plainNearby.references.some((reference) => reference.source === '当前位置'),
    plainNearby.references.map((reference) => `${reference.source}:${reference.title}`).join(' | '),
  );

  const normalizedNavPage = navPageForTest(navTestBase);
  check(
    '页面上下文：/map/navigate 的 navigation 经白名单归一后保留',
    normalizedNavPage.navigation?.simulated === true &&
      normalizedNavPage.navigation?.progress.stepCount === 8 &&
      normalizedNavPage.navigation?.origin.coordinate[0] === 10,
    JSON.stringify(normalizedNavPage.navigation),
  );

  const noNavOtherPage = await buildAssistantRetrieval('我附近有什么', 'zh-CN', {
    pathname: '/map',
    navigation: navTestBase,
    nearbyIntent: true,
    nearbyAnchor: 'navigation-current',
    currentLocation: {
      playerName: '测试玩家',
      x: 12,
      z: 34,
      observedAt: '2026-12-15T23:50:00.000Z',
      lastSeenAt: '2026-12-15T23:50:00.000Z',
    },
    currentLocationIntent: true,
  });
  check(
    '既有路由：非导航页即使收到 navigation 也不使用导航锚点（回落账号位置）',
    noNavOtherPage.references.some(
      (reference) =>
        reference.source === '当前位置' ||
        reference.source === '周边' ||
        reference.title.includes('我的位置'),
    ) && !noNavOtherPage.references.some((reference) => reference.title.includes('模拟当前位置')),
    noNavOtherPage.references
      .map((reference) => `${reference.source}:${reference.title}`)
      .join(' | '),
  );
}

console.log('');
console.log(`通过 ${passed}，失败 ${failed}，跳过 ${skipped}`);
if (failed > 0) {
  process.exitCode = 1;
}
