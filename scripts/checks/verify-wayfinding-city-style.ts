/**
 * 导视牌「本地样式还原」（沈阳以外城市，默认北京经典）离线校验。
 *
 * 覆盖交接文档 §6 第 1、2 条的核心口径：
 * 1. 城市样式上下文判定：示例线网/OpenMap 沈阳 → 不还原；服务器线网/导入工程 → 不还原；
 *    OpenMap 非沈阳城市（北京 / 上海 / 大连 / 长春 / 哈尔滨 / 呼和浩特）→ 默认北京经典；
 * 2. 北京经典结构还原：线路标 → 车头标组合框（线路色填充 + 编号 / 号线反白，
 *    亮色线路色自动深色字），单线路地铁图标同步染色；
 * 3. 沈阳标准（不还原）时示例完全不变；
 * 4. 变换后布局可序列化往返、可同构渲染 SVG（含线路色填充）；
 * 5. 导视牌以外的模板在沈阳以外数据源下显示「暂不支持还原当地样式」提示，
 *    导视牌本身不显示该提示（显示本地样式选择器）。
 *
 * 运行：`node_modules\.bin\tsx.CMD scripts/checks/verify-wayfinding-city-style.ts`
 */
import {
  applyMetroWayfindingLocalStyle,
  collectMetroWayfindingLocalStyleLineColors,
  METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID,
  METRO_WAYFINDING_DEFAULT_LOCAL_CITY_STYLE,
  METRO_WAYFINDING_SHENYANG_CITY_ID,
  resolveMetroWayfindingCityStyleContext,
  resolveMetroWayfindingLocalStyleUiState,
  type MetroWayfindingCityStyleContext,
} from '../../apps/web/lib/metro-wayfinding-city-style';
import {
  buildMetroWayfindingTemplateExamples,
  type MetroWayfindingExample,
  type MetroWayfindingExampleStation,
} from '../../apps/web/lib/metro-wayfinding-examples';
import {
  parseMetroWayfindingLayout,
  serializeMetroWayfindingLayout,
  METRO_WAYFINDING_TEMPLATE_ID,
  type MetroWayfindingCombinationElement,
  type MetroWayfindingElement,
  type MetroWayfindingLayout,
  type MetroWayfindingTextElement,
} from '../../apps/web/lib/metro-wayfinding';
import { renderMetroWayfindingSvg } from '../../apps/web/lib/metro-wayfinding-svg';
import {
  BUS_STOP_TERMINAL_TEMPLATE_ID,
  METRO_LINE_MAP_NEW_TEMPLATE_ID,
  METRO_PLATFORM_SIGN_TEMPLATE_ID,
  NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID,
  ROAD_NAME_DIRECTION_TEMPLATE_ID,
} from '../../apps/web/lib/material-template-ids';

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
function checkThrows(name: string, run: () => void) {
  try {
    run();
    check(name, false);
  } catch {
    check(name, true);
  }
}

const beijingStation: MetroWayfindingExampleStation = {
  name: '北京站',
  secondaryName: 'Beijing Railway Station',
  lines: [
    {
      id: 'BJ2',
      name: '2号线',
      secondaryName: 'Line 2',
      color: '#006098',
      terminalStations: [{ name: '积水潭' }, { name: '西直门' }],
    },
    {
      id: 'BJ10',
      name: '10号线',
      secondaryName: 'Line 10',
      color: '#F9E700',
      terminalStations: [{ name: '巴沟' }, { name: '宋家庄' }],
    },
  ],
  exits: [
    { code: 'A', description: '北京站前街 路北' },
    { code: 'B', description: '北京站东街' },
    { code: 'C', description: '北京站西街', hasAccessibleElevator: true },
  ],
};

const examples = buildMetroWayfindingTemplateExamples(beijingStation, 'BJ2');
// 选线路标最多的示例（双向 / 站外线路标识会同时带 2、10 号线两条 chip）。
const lineExample = [...examples].sort(
  (left, right) =>
    collectMetroWayfindingLocalStyleLineColors(right).length -
    collectMetroWayfindingLocalStyleLineColors(left).length,
)[0];
const lineColors = lineExample ? collectMetroWayfindingLocalStyleLineColors(lineExample) : [];

const markup = { viewBox: '0 0 100 100', content: '<rect width="100" height="100"/>' };
const assets = {
  getMaterialSymbolMarkup: () => markup,
  getMetroFacilityAssetMarkup: () => markup,
  getMetroArrowAssetMarkup: () => markup,
};

function allElements(layout: MetroWayfindingLayout): MetroWayfindingElement[] {
  return layout.rows.flat();
}
function textElementsWithLineSegments(layout: MetroWayfindingLayout): MetroWayfindingTextElement[] {
  return allElements(layout).filter(
    (element): element is MetroWayfindingTextElement =>
      element.type === 'text' &&
      element.rows.some(
        (row) => row.kind === 'main' && row.segments.some((segment) => segment.kind === 'line'),
      ),
  );
}
function combinationBadges(layout: MetroWayfindingLayout): MetroWayfindingCombinationElement[] {
  return allElements(layout).filter(
    (element): element is MetroWayfindingCombinationElement =>
      element.type === 'combination' && element.frameFillMode === 'color',
  );
}

// ---------------------------------------------------------------------------
// 1. 城市样式上下文判定
// ---------------------------------------------------------------------------
{
  const sample = resolveMetroWayfindingCityStyleContext({
    transitSource: 'rmp',
    transitSourceOrigin: 'sample',
  });
  check('示例线网（沈阳）→ 城市为沈阳', sample.city?.id === METRO_WAYFINDING_SHENYANG_CITY_ID);
  check('示例线网（沈阳）→ 不启用本地样式还原', sample.supportsLocalStyleRestore === false);
  check('示例线网默认样式 = 沈阳标准', sample.defaultStyle === 'shenyang-standard');

  const openMapShenyang = resolveMetroWayfindingCityStyleContext({
    transitSource: 'rmp',
    transitSourceOrigin: 'openmap',
    cityId: 'shenyang',
    cityName: '沈阳',
  });
  check('OpenMap 沈阳 → 不启用本地样式还原', openMapShenyang.supportsLocalStyleRestore === false);
  check('OpenMap 沈阳 → 认识为沈阳', openMapShenyang.isShenyang === true);

  const openMapBeijing = resolveMetroWayfindingCityStyleContext({
    transitSource: 'rmp',
    transitSourceOrigin: 'openmap',
    cityId: 'beijing',
    cityName: '北京',
  });
  check('OpenMap 北京 → 启用本地样式还原', openMapBeijing.supportsLocalStyleRestore === true);
  check('OpenMap 北京 → 不是沈阳', openMapBeijing.isShenyang === false);
  check(
    'OpenMap 北京 → 默认北京经典',
    openMapBeijing.defaultStyle === METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID,
  );
  check(
    '非沈阳城市默认样式常量 = 北京经典',
    METRO_WAYFINDING_DEFAULT_LOCAL_CITY_STYLE === METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID,
  );
  check(
    'OpenMap 北京 → 可选北京经典与沈阳标准',
    openMapBeijing.availableStyles.includes('beijing-classic') &&
      openMapBeijing.availableStyles.includes('shenyang-standard'),
  );
  check('OpenMap 北京 → 城市名透传', openMapBeijing.city?.name === '北京');

  for (const city of [
    { id: 'shanghai', name: '上海' },
    { id: 'dalian', name: '大连' },
    { id: 'changchun', name: '长春' },
    { id: 'harbin', name: '哈尔滨' },
    { id: 'hohhot', name: '呼和浩特' },
  ]) {
    const context = resolveMetroWayfindingCityStyleContext({
      transitSource: 'rmp',
      transitSourceOrigin: 'openmap',
      cityId: city.id,
      cityName: city.name,
    });
    check(
      `OpenMap ${city.name} → 默认北京经典`,
      context.supportsLocalStyleRestore && context.defaultStyle === 'beijing-classic',
    );
  }

  const server = resolveMetroWayfindingCityStyleContext({ transitSource: 'server' });
  check('服务器线网 → 没有城市、不还原', server.city === null && !server.supportsLocalStyleRestore);
  const imported = resolveMetroWayfindingCityStyleContext({
    transitSource: 'rmp',
    transitSourceOrigin: 'imported',
  });
  check(
    '用户导入工程 → 没有城市、不还原',
    imported.city === null && !imported.supportsLocalStyleRestore,
  );
  const missingCityId = resolveMetroWayfindingCityStyleContext({
    transitSource: 'rmp',
    transitSourceOrigin: 'openmap',
  });
  check('OpenMap 但缺城市 id → 不启用还原（避免误判）', !missingCityId.supportsLocalStyleRestore);
}

// ---------------------------------------------------------------------------
// 2. 北京经典结构还原（线路标 → 车头标组合框）
// ---------------------------------------------------------------------------
check('北京示例含线路标（沈阳标准行内 chip）', Boolean(lineExample) && lineColors.length >= 2);
if (lineExample) {
  const restored = applyMetroWayfindingLocalStyle(lineExample, 'beijing-classic');
  const layout = restored.project.layout;
  check('还原后不再有行内线路 chip 文本', textElementsWithLineSegments(layout).length === 0);
  const badges = combinationBadges(layout);
  check('还原后出现线路色填充的组合框（车头标）', badges.length >= lineColors.length);
  check(
    '车头标填充色 = 线路色',
    lineColors.every((color) => badges.some((badge) => badge.frameFillColor === color)),
  );
  const badgeNumbers = badges.flatMap((badge) =>
    badge.children
      .filter((child) => child.type === 'largeText')
      .map((child) => (child as Extract<MetroWayfindingElement, { type: 'largeText' }>).value),
  );
  check(
    '车头标内含线路编号大文字（2 / 10）',
    ['2', '10'].every((num) => badgeNumbers.includes(num)),
  );
  const badgeLabelTexts = badges.flatMap((badge) =>
    badge.children
      .filter((child) => child.type === 'text')
      .flatMap((child) =>
        (child as MetroWayfindingTextElement).rows.flatMap((row) =>
          row.kind === 'main' ? row.segments.map((segment) => segment.value) : [],
        ),
      ),
  );
  check('车头标内含「号线」文字', badgeLabelTexts.filter((text) => text === '号线').length >= 2);
  const darkBadge = badges.find((badge) => badge.frameFillColor === '#F9E700');
  check(
    '亮色线路标（黄色）自动深色字',
    Boolean(darkBadge) && darkBadge?.foregroundColor === '#111111',
  );
  const darkBlueBadge = badges.find((badge) => badge.frameFillColor === '#006098');
  check(
    '深色线路标（蓝色）用白字反白',
    Boolean(darkBlueBadge) && darkBlueBadge?.foregroundColor === '#FFFFFF',
  );
  check(
    '车头标默认 0.66 倍缩放（与带框大文本外框 85 同高）',
    badges.every((badge) => Math.abs(badge.scale - 0.66) < 1e-9),
  );
  check(
    '车头标默认开启前景色描边',
    badges.every((badge) => badge.frameStroke === true),
  );
  const subway = allElements(layout).find(
    (element) => element.type === 'facility' && element.iconId === 'subway',
  );
  check(
    '多线路示例不做单线路车头标染色（避免猜错颜色）',
    !subway || (subway.type === 'facility' && subway.frameFillMode !== 'color'),
  );
  check(
    '还原后摘要按新布局重算（含车头标 / 号线摘要）',
    restored.summary.rows.some((row) => row.content.includes('号线')) &&
      restored.summary.sizeLabel === lineExample.summary.sizeLabel,
  );

  // 序列化往返 + 同构 SVG 渲染
  const serialized = serializeMetroWayfindingLayout(layout);
  const roundTripped = parseMetroWayfindingLayout(serialized);
  check(
    '还原后布局可序列化往返（组合框数量一致）',
    combinationBadges(roundTripped).length === combinationBadges(layout).length,
  );
  const svg = renderMetroWayfindingSvg(
    serialized,
    Math.round(restored.project.canvas.widthM * restored.project.canvas.pxPerMeter),
    Math.round(restored.project.canvas.heightM * restored.project.canvas.pxPerMeter),
    assets,
  );
  check(
    '同构 SVG 渲染含线路色填充',
    lineColors.every((color) => svg.toLowerCase().includes(color.toLowerCase())),
  );
  check(
    '车头标 SVG 前景色描边按图标边框 3px 反算（3 / 0.66）',
    svg.includes('stroke-width="4.545"'),
  );
  check('同构 SVG 渲染非空', svg.includes('<g'));

  // 沈阳标准（不还原）时完全不变
  const unchanged = applyMetroWayfindingLocalStyle(lineExample, 'shenyang-standard');
  check('沈阳标准（不还原）时示例原样返回', unchanged === lineExample);
}

// 单线路示例：地铁图标同步做「车头标染色」。
{
  const singleLineStation: MetroWayfindingExampleStation = {
    name: '鼓楼大街',
    lines: [
      {
        id: 'BJ2',
        name: '2号线',
        secondaryName: 'Line 2',
        color: '#006098',
        terminalStations: [{ name: '积水潭' }, { name: '西直门' }],
      },
    ],
    exits: [{ code: 'A', description: '鼓楼西大街' }],
  };
  const singleExamples = buildMetroWayfindingTemplateExamples(singleLineStation, 'BJ2');
  const entryExample = singleExamples.find((example) => example.source.remark === '进站线路标识');
  check('单线路示例存在进站线路标识模板', Boolean(entryExample));
  if (entryExample) {
    const restored = applyMetroWayfindingLocalStyle(entryExample, 'beijing-classic');
    const restoredElements = allElements(restored.project.layout);
    const entryBadges = restoredElements.filter(
      (element): element is MetroWayfindingCombinationElement =>
        element.type === 'combination' && element.frameFillMode === 'color',
    );
    check(
      '单线路「乘车」模板补出车头标组合框（编号 + 号线）',
      entryBadges.length >= 1 &&
        entryBadges.some((badge) =>
          badge.children.some(
            (child) =>
              child.type === 'largeText' &&
              (child as Extract<MetroWayfindingElement, { type: 'largeText' }>).value === '2',
          ),
        ) &&
        entryBadges.some(
          (badge) => badge.frameFillColor === '#006098' && badge.foregroundColor === '#FFFFFF',
        ),
    );
    check(
      '单线路「乘车」文字仍保留在车头标之后',
      restoredElements.some(
        (element) =>
          element.type === 'text' &&
          element.rows.some(
            (row) =>
              row.kind === 'main' &&
              row.segments.some((segment) => segment.kind === 'text' && segment.value === '乘车'),
          ),
      ),
    );
    const subway = restoredElements.find(
      (element) => element.type === 'facility' && element.iconId === 'subway',
    );
    check(
      '单线路示例的地铁图标按线路色染色（车头标染色）',
      Boolean(subway) &&
        subway?.type === 'facility' &&
        subway.frameFillMode === 'color' &&
        subway.frameFillColor === '#006098',
    );
  }
}

// ---------------------------------------------------------------------------
// 3. 提示判定：导视牌以内 / 以外
// ---------------------------------------------------------------------------
{
  const beijingContext: MetroWayfindingCityStyleContext = resolveMetroWayfindingCityStyleContext({
    transitSource: 'rmp',
    transitSourceOrigin: 'openmap',
    cityId: 'beijing',
    cityName: '北京',
  });
  const wayfindingState = resolveMetroWayfindingLocalStyleUiState({
    context: beijingContext,
    templateId: METRO_WAYFINDING_TEMPLATE_ID,
  });
  check(
    '沈阳以外 + 导视牌 → 显示本地样式选择器、不显示不支持提示',
    wayfindingState.showLocalStyleControl && !wayfindingState.showNonWayfindingNotice,
  );
  for (const templateId of [
    METRO_LINE_MAP_NEW_TEMPLATE_ID,
    METRO_PLATFORM_SIGN_TEMPLATE_ID,
    BUS_STOP_TERMINAL_TEMPLATE_ID,
    ROAD_NAME_DIRECTION_TEMPLATE_ID,
    NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID,
  ]) {
    const noticeState = resolveMetroWayfindingLocalStyleUiState({
      context: beijingContext,
      templateId,
    });
    check(
      `沈阳以外 + 非导视牌模板（${templateId}）→ 显示不支持提示`,
      noticeState.showNonWayfindingNotice && !noticeState.showLocalStyleControl,
    );
  }
  const shenyangContext = resolveMetroWayfindingCityStyleContext({
    transitSource: 'rmp',
    transitSourceOrigin: 'sample',
  });
  const shenyangNotice = resolveMetroWayfindingLocalStyleUiState({
    context: shenyangContext,
    templateId: METRO_LINE_MAP_NEW_TEMPLATE_ID,
  });
  check('沈阳示例 + 非导视牌模板 → 不显示不支持提示', !shenyangNotice.showNonWayfindingNotice);
  const serverContext = resolveMetroWayfindingCityStyleContext({ transitSource: 'server' });
  const serverNotice = resolveMetroWayfindingLocalStyleUiState({
    context: serverContext,
    templateId: METRO_LINE_MAP_NEW_TEMPLATE_ID,
  });
  check('服务器线网 + 非导视牌模板 → 不显示不支持提示', !serverNotice.showNonWayfindingNotice);
}

// ---------------------------------------------------------------------------
// 4. 边界：空站数据不产生异常
// ---------------------------------------------------------------------------
check(
  '空站数据返回示例数组（不抛异常）',
  Array.isArray(buildMetroWayfindingTemplateExamples(undefined)),
);

console.log(`\n通过 ${passed} 项，失败 ${failed} 项。`);
process.exit(failed === 0 ? 0 : 1);
