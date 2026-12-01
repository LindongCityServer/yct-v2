/**
 * 横版公交站牌（线路详情）排版与走向图回归。
 *
 * 背景：
 * - 站名原来放不进行高就拆成多栏（同一个站名在两个纵栏里各排一半），两栏之间只留 1px，
 *   既难读又占横向位置。现在改为「一列一站、长站名整列纵向压扁字高」，不再换列。
 * - 走向图的取路范围原来按线路包围盒外扩 12%，但版位按短边铺满后长边方向的可视范围
 *   往往更大，留白处的道路整片缺失。现在渲染层与数据层共用 `transit-route-map-view`
 *   的视野几何，数据层只取版位可见范围内的道路并按到线路的距离限量。
 *
 * 运行：`pnpm exec tsx scripts/checks/verify-bus-horizontal-detail.ts`
 */
import assert from 'node:assert/strict';
import { renderMaterialTemplateToSvg } from '../../apps/web/lib/material-renderer';
import { resolveTransitHorizontalStationRegions } from '../../apps/web/lib/material-glyphs';
import { BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID } from '../../apps/web/lib/material-template-ids';
import { resolveQqBotMaterialTemplate } from '../../apps/web/lib/qq-bot-material';
import {
  collectTransitRouteMapContextRoads,
  resolveTransitRouteMapContextBounds,
  resolveTransitRouteMapView,
  TRANSIT_ROUTE_MAP_CONTENT_MARGIN,
  TRANSIT_ROUTE_MAP_MAXIMUM_CONTEXT_ROADS,
} from '../../apps/web/lib/transit-route-map-view';

const template = resolveQqBotMaterialTemplate(BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID);
const stationField = template.fields.find((field) => field.key === 'routeStations');
if (!stationField?.glyph) {
  throw new Error('横版线路详情模板缺少站序 glyph 配置。');
}
const stationGlyph = stationField.glyph;
const mapField = template.fields.find((field) => field.key === 'routeMapData');
if (mapField?.glyph?.renderer !== 'transit_route_map') {
  throw new Error('横版线路详情模板缺少走向图 glyph 配置。');
}
const mapGlyph = mapField.glyph;

let passed = 0;
function check(name: string, run: () => void): void {
  run();
  passed += 1;
  console.log(`✅ ${name}`);
}

function baseValues(overrides: Record<string, string>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of template.fields) {
    values[field.key] = field.defaultValue ?? '';
  }
  return {
    routeNumber: '171',
    routeSuffix: '路',
    travelDirection: 'last',
    routeOrigin: '正阳街临东路',
    routeTerminal: '花城广场',
    routeServiceTime: '04:30-23:00',
    ...values,
    ...overrides,
  };
}

function renderStationList(stations: string[], currentStationIndex = 0): string {
  const svg = renderMaterialTemplateToSvg({
    template,
    values: baseValues({
      routeStations: stations.join('\n'),
      currentStationIndex: String(currentStationIndex),
      routeMapData: '',
    }),
    canvas: { ...template.defaultCanvas, pxPerMeter: 128, alignToTile: false },
    validation: { allowMissingServerDerivedValues: true },
  }).svg;
  const start = svg.indexOf('translate(3 33)');
  const end = svg.indexOf('translate(184 0)');
  return start >= 0 && end > start ? svg.slice(start, end) : '';
}

interface ParsedStationText {
  x: number;
  y: number;
  fontSize: number;
  character: string;
}

function parseStationTexts(markup: string): ParsedStationText[] {
  const texts: ParsedStationText[] = [];
  const pattern =
    /<text x="([-\d.]+)" y="([-\d.]+)" fill="[^"]*" font-family="'HarmonyOS Sans SC', sans-serif" font-size="([\d.]+)" font-weight="700" text-anchor="middle">([^<]*)<\/text>/gu;
  for (const match of markup.matchAll(pattern)) {
    texts.push({
      x: Number(match[1]),
      y: Number(match[2]),
      fontSize: Number(match[3]),
      character: match[4] ?? '',
    });
  }
  return texts;
}

/** 一行站名按 x 归并：没有换列时，每个 x 只应出现「一个站名的字数」个字符。 */
function groupRowTexts(texts: ParsedStationText[], row: number): Map<number, ParsedStationText[]> {
  const groups = new Map<number, ParsedStationText[]>();
  for (const text of texts) {
    const key = Math.round((text.y - row * 34.5) * 1000);
    const rowBucket = key < 20000 ? 0 : 1;
    if (rowBucket !== row) {
      continue;
    }
    const bucket = groups.get(text.x) ?? [];
    bucket.push(text);
    groups.set(text.x, bucket);
  }
  return groups;
}

// 171 路实际站名长度分布：3~8 字混排；8 字站名在两行版式里必须靠压扁字高放进行内。
const longNameStations = [
  '正阳街临东路',
  '金银桥南',
  '宣庆区政府',
  '临医二院',
  '职业技术学院北门',
  '南运河北路精卫街',
  '工农大桥西',
  '阅江街穗城路',
  '体育中心',
  '坂田客运港',
  '大剧院',
  '花城路精卫街',
  '精卫街桥',
  '精卫街普济路',
  '普济路精卫街',
  '一高中北',
  '市第一高中',
  '兰家车辆段',
  '花城广场地铁站',
  '花城广场',
];

check('20 站长站名排成两行，字号不因长站名缩小', () => {
  const regions = resolveTransitHorizontalStationRegions(longNameStations.join('\n'), stationGlyph);
  assert.equal(regions.length, longNameStations.length, '每站一个热区');
  const rowYs = [...new Set(regions.map((region) => region.y))];
  assert.deepEqual(rowYs, [0, 34.5], '应排成两行');
  const markup = renderStationList(longNameStations);
  const fontSize = Number(/font-size="([\d.]+)"/u.exec(markup)?.[1]);
  assert.equal(fontSize, 6, '两行版式应保持模板首选字号 6');
});

check('长站名不换列：一站一纵栏，栏宽一致', () => {
  const regions = resolveTransitHorizontalStationRegions(longNameStations.join('\n'), stationGlyph);
  const widths = new Set(regions.map((region) => Math.round(region.width * 100) / 100));
  assert.equal(widths.size, 1, `站名栏宽应一致，实际 ${[...widths].join(' / ')}`);
  const perRow = regions.filter((region) => region.y === 0);
  for (let index = 1; index < perRow.length; index += 1) {
    assert.ok(perRow[index]!.x > perRow[index - 1]!.x, '同一行热区应按站序从左到右排列且不重叠');
  }
  const markup = renderStationList(longNameStations);
  const texts = parseStationTexts(markup);
  const expectedCharacters = longNameStations.reduce(
    (sum, station) => sum + Array.from(station).length,
    0,
  );
  assert.equal(texts.length, expectedCharacters, '每个字都应单独渲染一次');
  const positions = new Set(texts.map((text) => text.x));
  assert.equal(
    positions.size,
    longNameStations.length / 2,
    '两行共用同一组纵栏位置，长站名不能拆到第二栏',
  );
});

check('超长站名整列压扁字高（下限 0.45）而不是换列', () => {
  const markup = renderStationList(longNameStations);
  const scales = Array.from(markup.matchAll(/scale\(1 ([\d.]+)\)/gu)).map((match) =>
    Number(match[1]),
  );
  assert.ok(scales.length >= 3, '8 字站名应出现纵向压扁');
  for (const scale of scales) {
    assert.ok(scale >= 0.45 - 1e-6 && scale < 1, `压缩比例 ${scale} 应在 0.45~1 之间`);
  }
});

check('9 字站名靠压扁而不是整体缩小字号，两行仍保持首选字号 6', () => {
  const stations = Array.from({ length: 20 }, (_, index) =>
    // 放在第二行：第二行顶部要避让箭头、可用高度更小，0.55 的旧下限会逼整行缩字号。
    index === 15 ? '凌雪大街冰雪大马路' : `测试站${String(index + 1).padStart(2, '0')}`,
  );
  const regions = resolveTransitHorizontalStationRegions(stations.join('\n'), stationGlyph);
  assert.equal(new Set(regions.map((region) => region.y)).size, 2, '20 站应排成两行');
  const markup = renderStationList(stations);
  assert.equal(Number(/font-size="([\d.]+)"/u.exec(markup)?.[1]), 6, '字号不应被长站名拖小');
  const scales = Array.from(markup.matchAll(/scale\(1 ([\d.]+)\)/gu)).map((match) =>
    Number(match[1]),
  );
  // 9 字站名在 6 号字下需要压到 0.55 以下；0.55 的旧下限会逼整行缩字号。
  assert.ok(
    scales.some((scale) => scale < 0.55 && scale >= 0.45 - 1e-6),
    `9 字站名应压到 0.45~0.55 之间，实际 ${scales.join(', ')}`,
  );
});

check('第一行站名在中间线路前留白，压缩范围与第二行对称', () => {
  const markup = renderStationList(longNameStations);
  const groups = Array.from(
    markup.matchAll(
      /<g transform="translate\(0 ([\d.]+)\) scale\(1 ([\d.]+)\) translate\(0 -[\d.]+\)">/gu,
    ),
  ).map((match) => ({ anchor: Number(match[1]), scale: Number(match[2]) }));
  // 第一行以行顶（0）为锚点：可用高度 = 31.5 - 3（中间线路留白）= 28.5；
  // 8 字站名自然高度 48，应压到 28.5/48，而不是原来的 31.5/48。
  const firstRowEightChar = groups.filter(
    (group) => group.anchor === 0 && Math.abs(group.scale - 28.5 / 48) < 0.002,
  );
  assert.equal(firstRowEightChar.length, 2, '两个 8 字站名都应按第一行的留白高度压缩');
  // 第二行不受影响：可用高度 29.5，7 字站名压到 29.5/42。
  assert.ok(
    groups.some((group) => group.anchor === 36.5 && Math.abs(group.scale - 29.5 / 42) < 0.002),
    '第二行仍按 29.5 可用高度压缩',
  );
});

check('少站名时用单行排版，不做纵向压缩', () => {
  const few = longNameStations.slice(0, 6);
  const regions = resolveTransitHorizontalStationRegions(few.join('\n'), stationGlyph);
  assert.equal(new Set(regions.map((region) => region.y)).size, 1, '6 站应排成单行');
  const markup = renderStationList(few);
  assert.equal(Number(/font-size="([\d.]+)"/u.exec(markup)?.[1]), 6);
  assert.ok(!/scale\(1 0\./u.test(markup), '单行且行高足够时不应压缩');
});

check('站多时行高不够继续压扁，字高不低于下限且字号不整体缩小', () => {
  const manyStations = Array.from(
    { length: 40 },
    (_, index) => `测试站${String(index + 1).padStart(2, '0')}口`,
  );
  const markup = renderStationList(manyStations);
  const texts = parseStationTexts(markup);
  assert.equal(
    texts.length,
    manyStations.reduce((sum, station) => sum + Array.from(station).length, 0),
  );
  const regions = resolveTransitHorizontalStationRegions(manyStations.join('\n'), stationGlyph);
  assert.equal(regions.length, manyStations.length);
  for (const region of regions) {
    assert.ok(region.y + region.height <= stationGlyph.layoutHeight + 1e-6, '热区应在版位内');
    assert.ok(region.x + region.width <= stationGlyph.layoutWidth + 1e-6, '热区应在版位内');
  }
  const scales = Array.from(markup.matchAll(/scale\(1 ([\d.]+)\)/gu)).map((match) =>
    Number(match[1]),
  );
  assert.ok(scales.length > 0, '40 站时 5 字站名也会触发压缩');
  for (const scale of scales) {
    assert.ok(scale >= 0.45 - 1e-6, `压缩比例 ${scale} 不应低于 0.45`);
  }
});

check('走向图视野：线路等比铺满版位并留出周边路网', () => {
  const view = resolveTransitRouteMapView(
    { minX: -890, maxX: 1092, minZ: -3397, maxZ: -1255 },
    mapGlyph.layoutWidth,
    mapGlyph.layoutHeight,
  );
  const innerWidth = mapGlyph.layoutWidth - 8;
  const innerHeight = mapGlyph.layoutHeight - 8;
  const contentWidth = (1092 + 890) * view.scale;
  const contentHeight = (3397 - 1255) * view.scale;
  const fitWidth = innerWidth * (1 - TRANSIT_ROUTE_MAP_CONTENT_MARGIN * 2);
  const fitHeight = innerHeight * (1 - TRANSIT_ROUTE_MAP_CONTENT_MARGIN * 2);
  // 等比：两条边的缩放一致；内容至少有一条边顶到预留边距，另一条边留出周边路网。
  assert.ok(Math.abs(contentWidth - fitWidth) < 0.01 || Math.abs(contentHeight - fitHeight) < 0.01);
  assert.ok(contentWidth <= fitWidth + 0.01, '内容宽度不能超出预留边距');
  assert.ok(contentHeight <= fitHeight + 0.01, '内容高度不能超出预留边距');
  const visibleWidth = view.visibleBounds.maxX - view.visibleBounds.minX;
  const visibleHeight = view.visibleBounds.maxZ - view.visibleBounds.minZ;
  assert.ok(
    Math.abs(visibleWidth / visibleHeight - innerWidth / innerHeight) < 0.01,
    '可视范围应与版位保持同一长宽比（等比投影）',
  );
  // 被压缩的长边方向确实露出了线路包围盒以外的范围。
  assert.ok(
    visibleHeight > 3397 - 1255 + 1 || visibleWidth > 1092 + 890 + 1,
    '可视范围应比线路包围盒更大，才能带出周边道路',
  );
  const contextBounds = resolveTransitRouteMapContextBounds(
    { minX: -890, maxX: 1092, minZ: -3397, maxZ: -1255 },
    mapGlyph.layoutWidth,
    mapGlyph.layoutHeight,
  );
  assert.ok(
    contextBounds.minX < view.visibleBounds.minX,
    '取路范围应略大于可视范围，避免贴边道路被截掉',
  );
});

check('周边道路只取可视范围、去重并按离线路远近限量', () => {
  const route: Array<[number, number]> = [
    [0, 0],
    [500, 0],
    [1000, 0],
  ];
  const layout = { width: mapGlyph.layoutWidth, height: mapGlyph.layoutHeight };
  const contextBounds = resolveTransitRouteMapContextBounds(
    { minX: 0, maxX: 1000, minZ: 0, maxZ: 0 },
    layout.width,
    layout.height,
  );
  // 可视范围纵向拉得很长：0 附近是线路，±400 仍在可视范围，±10000 已经在地图外。
  assert.ok(contextBounds.maxZ > 400 && contextBounds.minZ < -400);
  const roads: Array<[number, number, number, number]> = [
    [0, 100, 0, 300],
    [400, 200, 400, 400],
    [0, 10000, 0, 10200],
    [0, 100, 0, 300],
  ];
  const collected = collectTransitRouteMapContextRoads({
    segments: roads,
    route,
    layout,
    maximumCount: 10,
  });
  assert.equal(collected.length, 2, '重复路段应去重，地图外的路段应丢弃');
  assert.deepEqual(collected[0], [0, 100, 0, 300], '越靠近线路的路段排序越靠前');
  // 超过上限时只保留离线路最近的若干段。
  const manyRoads: Array<[number, number, number, number]> = Array.from(
    { length: TRANSIT_ROUTE_MAP_MAXIMUM_CONTEXT_ROADS + 50 },
    (_, index) => [0, 100 + index * 2, 100, 100 + index * 2],
  );
  const limited = collectTransitRouteMapContextRoads({
    segments: manyRoads,
    route,
    layout,
    maximumCount: TRANSIT_ROUTE_MAP_MAXIMUM_CONTEXT_ROADS,
  });
  assert.equal(limited.length, TRANSIT_ROUTE_MAP_MAXIMUM_CONTEXT_ROADS);
  assert.deepEqual(limited[0], [0, 100, 100, 100]);
});

check('走向图渲染：可见范围内的道路都会画出来，超出旧上限 160 段也不丢', () => {
  const roads: Array<[number, number, number, number]> = Array.from({ length: 200 }, (_, index) => [
    -400 + index * 10,
    -400,
    -400 + index * 10,
    400,
  ]);
  const payload = {
    route: [
      [-500, 0],
      [500, 0],
    ] as Array<[number, number]>,
    roads,
    stations: [
      [-500, 0, 0],
      [500, 0, 1],
    ] as Array<[number, number, number]>,
    currentStationIndex: 0,
  };
  const svg = renderMaterialTemplateToSvg({
    template,
    values: baseValues({
      routeStations: '甲站\n乙站',
      currentStationIndex: '0',
      routeMapData: JSON.stringify(payload),
    }),
    canvas: { ...template.defaultCanvas, pxPerMeter: 128, alignToTile: false },
    validation: { allowMissingServerDerivedValues: true },
  }).svg;
  const roadPathCount = (svg.match(/stroke="#D4D4D4"/gu) ?? []).length;
  assert.equal(roadPathCount, roads.length, '渲染层不应把道路数量截断在旧上限 160');
  // 线路两端应落在可视范围预留边距内。
  assert.match(svg, /M[\d.]+ [\d.]+L/u);
});

console.log(`\n${passed} 项检查通过。`);
