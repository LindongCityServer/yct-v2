/**
 * 导视牌「本地样式还原」（沈阳以外城市，默认北京经典）离线校验。
 *
 * 覆盖交接文档 §6 第 1、2 条的核心口径：
 * 1. 城市样式上下文判定：示例线网/OpenMap 沈阳 → 不还原；服务器线网/导入工程 → 不还原；
 *    OpenMap 非沈阳城市（北京 / 上海 / 大连 / 长春 / 哈尔滨 / 呼和浩特）→ 默认北京经典；
 * 2. 北京经典结构还原：画布切 NaL 主题 A 深蓝底 #092F52；线路标 → 车头标组合框
 *    （线路色填充 + 编号 / 号线反白，亮色线路色自动深色字），单线路地铁图标同步染色；
 *    出口设施图标换北京经典绿底 #009F3C + 白字（口径统一来自
 *    `apps/web/lib/metro-wayfinding-city-style-spec.ts`，与 NaL 导入共用一份规格）；
 * 3. 沈阳标准（不还原）时示例完全不变；
 * 4. 变换后布局可序列化往返、可同构渲染 SVG（含线路色填充）；
 * 5. 导视牌以外的模板在沈阳以外数据源下显示「暂不支持还原当地样式」提示，
 *    导视牌本身不显示该提示（显示本地样式选择器）。
 *
 * 运行：`node_modules\.bin\tsx.CMD scripts/checks/verify-wayfinding-city-style.ts`
 */
import { readFileSync } from 'node:fs';
import {
  applyMetroWayfindingLocalStyle,
  applyMetroWayfindingLocalStyleToExamples,
  collectMetroWayfindingLocalStyleLineColors,
  doesMetroWayfindingLocalStyleDistinguishExitSemantics,
  isMetroWayfindingExampleAvailableForLocalStyle,
  isMetroWayfindingLocalStyleId,
  listMetroWayfindingCityLocalStyles,
  resolveMetroWayfindingCityLocalStyleId,
  resolveMetroWayfindingCityStyleReadiness,
  resolveMetroWayfindingDefaultStyleSelection,
  resolveMetroWayfindingLocalStyleBackground,
  supportsMetroWayfindingCityLocalStyle,
  METRO_WAYFINDING_BEIJING_CLASSIC_SHENYANG_BACKGROUND_STYLE_ID,
  METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID,
  METRO_WAYFINDING_CHANGCHUN_EXIT_SCALE,
  METRO_WAYFINDING_CHANGCHUN_STYLE_ID,
  METRO_WAYFINDING_DALIAN_STYLE_ID,
  METRO_WAYFINDING_EXIT_SEMANTICS_ACCESSIBLE_ELEVATOR_REMARK,
  METRO_WAYFINDING_LOCAL_STYLE_IDS,
  METRO_WAYFINDING_DEFAULT_LOCAL_CITY_STYLE,
  METRO_WAYFINDING_HARBIN_ACCENT_COLOR,
  METRO_WAYFINDING_HARBIN_LINE_BOX_ASPECT_RATIO,
  METRO_WAYFINDING_HARBIN_STYLE_ID,
  METRO_WAYFINDING_HOHHOT_LINE_BOX_ASPECT_RATIO,
  METRO_WAYFINDING_HOHHOT_STYLE_ID,
  METRO_WAYFINDING_HONGKONG_BACKGROUND,
  METRO_WAYFINDING_HONGKONG_EXIT_GREEN,
  METRO_WAYFINDING_HONGKONG_STYLE_ID,
  METRO_WAYFINDING_NANJING_BACKGROUND,
  METRO_WAYFINDING_NANJING_LINE_BOX_ASPECT_RATIO,
  METRO_WAYFINDING_NANJING_STYLE_ID,
  METRO_WAYFINDING_FUZHOU_STYLE_ID,
  describeMetroWayfindingRobotMaterialCities,
  supportsMetroWayfindingCityRobotMaterial,
  METRO_WAYFINDING_SHANGHAI_BACKGROUND,
  METRO_WAYFINDING_SHANGHAI_EXIT_ACCENT,
  METRO_WAYFINDING_SHANGHAI_EXIT_SCALE,
  METRO_WAYFINDING_SHANGHAI_LINE_BOX_ASPECT_RATIO,
  METRO_WAYFINDING_SHANGHAI_STYLE_ID,
  METRO_WAYFINDING_SHENYANG_CITY_ID,
  resolveMetroWayfindingCityStyleContext,
  resolveMetroWayfindingLocalStyleUiState,
  type MetroWayfindingCityStyleContext,
} from '../../apps/web/lib/metro-wayfinding-city-style';
import { METRO_WAYFINDING_BEIJING_CLASSIC_STYLE } from '../../apps/web/lib/metro-wayfinding-city-style-spec';
import {
  buildMetroWayfindingTemplateExamples,
  type MetroWayfindingExample,
  type MetroWayfindingExampleStation,
} from '../../apps/web/lib/metro-wayfinding-examples';
import {
  collectMetroWayfindingTexts,
  createMetroWayfindingTextRow,
  isMetroWayfindingExitOnlyTextElement,
  measureMetroWayfindingMnWordAdvance,
  parseMetroWayfindingLayout,
  resolveMetroWayfindingMnColumnScaleY,
  resolveMetroWayfindingTextMetrics,
  resolveMetroWayfindingTextRowFontSize,
  resolveMetroWayfindingTextRowHeight,
  resolveMetroWayfindingVerticalElementHeight,
  serializeMetroWayfindingLayout,
  METRO_WAYFINDING_SECONDARY_TEXT_MAX_HEIGHT,
  METRO_WAYFINDING_TEMPLATE_ID,
  type MetroWayfindingCombinationElement,
  type MetroWayfindingElement,
  type MetroWayfindingLayout,
  type MetroWayfindingMnTextRow,
  type MetroWayfindingTextElement,
  type MetroWayfindingTextRow,
} from '../../apps/web/lib/metro-wayfinding';
import {
  METRO_WAYFINDING_HOHHOT_MN_GLOSSARY,
  resolveMetroWayfindingHohhotMnLineText,
  resolveMetroWayfindingHohhotMnText,
} from '../../apps/web/lib/metro-wayfinding-hohhot-mn';
import { renderMetroWayfindingSvg } from '../../apps/web/lib/metro-wayfinding-svg';
import { parseMtrSchedulePlatformNumbers } from '../../apps/web/lib/mtr-platform-numbers';
import { commonCatalogs } from '../../apps/web/lib/i18n-catalog';
import {
  BUS_STOP_TERMINAL_TEMPLATE_ID,
  METRO_LINE_MAP_NEW_TEMPLATE_ID,
  METRO_PLATFORM_SIGN_TEMPLATE_ID,
  NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID,
  ROAD_NAME_DIRECTION_TEMPLATE_ID,
} from '../../apps/web/lib/material-template-ids';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}`);
    if (detail !== undefined) {
      console.log('   detail:', JSON.stringify(detail));
    }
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

  // 尚未实现专属样式的城市：仍以北京经典兜底（上海已实现专属样式，见下方）。
  for (const city of [{ id: 'suzhou', name: '苏州' }]) {
    const context = resolveMetroWayfindingCityStyleContext({
      transitSource: 'rmp',
      transitSourceOrigin: 'openmap',
      cityId: city.id,
      cityName: city.name,
    });
    check(
      `OpenMap ${city.name} → 默认北京经典兜底`,
      context.supportsLocalStyleRestore &&
        context.defaultStyle === METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID &&
        context.usesFallbackDefaultStyle,
    );
  }

  // 上海：专属本地样式（深青底 + 出口黄体系，保留 subway 图标 / 15 方向箭头）。
  {
    const context = resolveMetroWayfindingCityStyleContext({
      transitSource: 'rmp',
      transitSourceOrigin: 'openmap',
      cityId: 'shanghai',
      cityName: '上海',
    });
    check(
      'OpenMap 上海 → 专属本地样式 shanghai（不再算北京经典兜底）',
      context.supportsLocalStyleRestore &&
        context.defaultStyle === METRO_WAYFINDING_SHANGHAI_STYLE_ID &&
        context.usesFallbackDefaultStyle === false,
      { style: context.defaultStyle, fallback: context.usesFallbackDefaultStyle },
    );
    check(
      '上海画布底色 = 深青近似 #04303F，出口强调色 = #F4CD20',
      resolveMetroWayfindingLocalStyleBackground(METRO_WAYFINDING_SHANGHAI_STYLE_ID) ===
        METRO_WAYFINDING_SHANGHAI_BACKGROUND &&
        METRO_WAYFINDING_SHANGHAI_BACKGROUND === '#04303F' &&
        METRO_WAYFINDING_SHANGHAI_EXIT_ACCENT === '#F4CD20',
    );
  }

  // 大连 / 长春：北京经典版式 + 沈阳默认深灰底，各自再叠加本城差异（专属样式 id）。
  for (const city of [
    { id: 'dalian', name: '大连', style: METRO_WAYFINDING_DALIAN_STYLE_ID },
    { id: 'changchun', name: '长春', style: METRO_WAYFINDING_CHANGCHUN_STYLE_ID },
  ]) {
    const context = resolveMetroWayfindingCityStyleContext({
      transitSource: 'rmp',
      transitSourceOrigin: 'openmap',
      cityId: city.id,
      cityName: city.name,
    });
    check(
      `OpenMap ${city.name} → 专属本地样式 ${city.style}`,
      context.supportsLocalStyleRestore && context.defaultStyle === city.style,
    );
    check(
      `${city.name}：画布底色 = 沈阳默认 #262626`,
      resolveMetroWayfindingLocalStyleBackground(city.style) === '#262626',
    );
  }

  // 哈尔滨：专属本地样式（不再沿用北京经典）。
  {
    const context = resolveMetroWayfindingCityStyleContext({
      transitSource: 'rmp',
      transitSourceOrigin: 'openmap',
      cityId: 'harbin',
      cityName: '哈尔滨',
    });
    check(
      'OpenMap 哈尔滨 → 专属本地样式 harbin',
      context.supportsLocalStyleRestore &&
        context.defaultStyle === METRO_WAYFINDING_HARBIN_STYLE_ID,
      context.defaultStyle,
    );
    check(
      '哈尔滨样式可选：harbin + 沈阳标准',
      context.availableStyles.includes(METRO_WAYFINDING_HARBIN_STYLE_ID) &&
        context.availableStyles.includes('shenyang-standard'),
      context.availableStyles,
    );
  }

  // 呼和浩特：专属本地样式（哈尔滨口径 + 北京深蓝底）。
  {
    const context = resolveMetroWayfindingCityStyleContext({
      transitSource: 'rmp',
      transitSourceOrigin: 'openmap',
      cityId: 'hohhot',
      cityName: '呼和浩特',
    });
    check(
      'OpenMap 呼和浩特 → 专属本地样式 hohhot',
      context.supportsLocalStyleRestore &&
        context.defaultStyle === METRO_WAYFINDING_HOHHOT_STYLE_ID,
      context.defaultStyle,
    );
    check(
      '呼和浩特样式可选：hohhot + 沈阳标准',
      context.availableStyles.includes(METRO_WAYFINDING_HOHHOT_STYLE_ID) &&
        context.availableStyles.includes('shenyang-standard'),
      context.availableStyles,
    );
  }

  check(
    '底色口径：北京经典 = #092F52，大连 / 长春变体与哈尔滨样式 = 沈阳默认 #262626',
    resolveMetroWayfindingLocalStyleBackground(METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID) ===
      '#092F52' &&
      resolveMetroWayfindingLocalStyleBackground(
        METRO_WAYFINDING_BEIJING_CLASSIC_SHENYANG_BACKGROUND_STYLE_ID,
      ) === '#262626' &&
      resolveMetroWayfindingLocalStyleBackground(METRO_WAYFINDING_HARBIN_STYLE_ID) === '#262626',
  );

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

  // 2026-12-01 需求 1：数据源切换城市时默认选中当地样式；没有专属样式时北京经典兜底。
  {
    const suzhou = resolveMetroWayfindingCityStyleContext({
      transitSource: 'rmp',
      transitSourceOrigin: 'openmap',
      cityId: 'suzhou',
      cityName: '苏州',
    });
    check(
      '需求1：苏州没有专属本地样式 → 北京经典兜底，且标记为兜底',
      suzhou.defaultStyle === METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID &&
        suzhou.usesFallbackDefaultStyle === true,
      { style: suzhou.defaultStyle, fallback: suzhou.usesFallbackDefaultStyle },
    );
    const dalian = resolveMetroWayfindingCityStyleContext({
      transitSource: 'rmp',
      transitSourceOrigin: 'openmap',
      cityId: 'dalian',
      cityName: '大连',
    });
    check(
      '需求1：大连默认选中当地样式、不算兜底',
      dalian.defaultStyle === METRO_WAYFINDING_DALIAN_STYLE_ID &&
        dalian.usesFallbackDefaultStyle === false,
    );
    check(
      '需求1：城市切换后的默认选中值 = 本地样式（沈阳以外）/ 沈阳新版（沈阳、服务器、导入工程）',
      resolveMetroWayfindingDefaultStyleSelection(suzhou) === 'local' &&
        resolveMetroWayfindingDefaultStyleSelection(dalian) === 'local' &&
        resolveMetroWayfindingDefaultStyleSelection(sample) === 'modern' &&
        resolveMetroWayfindingDefaultStyleSelection(openMapShenyang) === 'modern' &&
        resolveMetroWayfindingDefaultStyleSelection(server) === 'modern' &&
        resolveMetroWayfindingDefaultStyleSelection(imported) === 'modern',
    );
    // 机器人 OpenMap 随机物料白名单：只有登记了本地样式的城市才满足。
    check(
      '需求2：城市 → 本地样式登记表齐全（北京 / 大连 / 长春 / 哈尔滨 / 呼和浩特 / 上海 / 香港 / 南京 / 福州）',
      listMetroWayfindingCityLocalStyles().length === 9 &&
        resolveMetroWayfindingCityLocalStyleId('beijing') ===
          METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID &&
        resolveMetroWayfindingCityLocalStyleId('dalian') === METRO_WAYFINDING_DALIAN_STYLE_ID &&
        resolveMetroWayfindingCityLocalStyleId('changchun') ===
          METRO_WAYFINDING_CHANGCHUN_STYLE_ID &&
        resolveMetroWayfindingCityLocalStyleId('harbin') === METRO_WAYFINDING_HARBIN_STYLE_ID &&
        resolveMetroWayfindingCityLocalStyleId('hohhot') === METRO_WAYFINDING_HOHHOT_STYLE_ID &&
        resolveMetroWayfindingCityLocalStyleId('shanghai') === METRO_WAYFINDING_SHANGHAI_STYLE_ID &&
        resolveMetroWayfindingCityLocalStyleId('hongkong') === METRO_WAYFINDING_HONGKONG_STYLE_ID &&
        resolveMetroWayfindingCityLocalStyleId('nanjing') === METRO_WAYFINDING_NANJING_STYLE_ID &&
        resolveMetroWayfindingCityLocalStyleId('fuzhou') === METRO_WAYFINDING_FUZHOU_STYLE_ID,
      listMetroWayfindingCityLocalStyles(),
    );
    check(
      '需求2：未登记城市（苏州 / 成都）不满足机器人抽取条件；福州已升级为「完善中」并参与抽取；沈阳为标准基线',
      resolveMetroWayfindingCityLocalStyleId('suzhou') === null &&
        resolveMetroWayfindingCityLocalStyleId('chengdu') === null &&
        resolveMetroWayfindingCityLocalStyleId('shenyang') === null &&
        !supportsMetroWayfindingCityLocalStyle('suzhou') &&
        supportsMetroWayfindingCityLocalStyle('dalian') &&
        supportsMetroWayfindingCityLocalStyle('shanghai') &&
        supportsMetroWayfindingCityLocalStyle('hongkong') &&
        supportsMetroWayfindingCityLocalStyle('nanjing') &&
        // 福州：2026-12-02 用户要求升级为「完善中」，机器人随机物料开始抽取。
        supportsMetroWayfindingCityLocalStyle('fuzhou') &&
        supportsMetroWayfindingCityRobotMaterial('fuzhou') &&
        supportsMetroWayfindingCityRobotMaterial('nanjing') &&
        describeMetroWayfindingRobotMaterialCities().includes('福州') &&
        // 准备度：沈阳新增「标准基线」一级，其余已登记城市为「完善中」，未登记城市兜底。
        resolveMetroWayfindingCityStyleReadiness('shenyang') === 'baseline' &&
        resolveMetroWayfindingCityStyleReadiness('fuzhou') === 'implemented' &&
        resolveMetroWayfindingCityStyleReadiness('suzhou') === 'fallback',
    );
  }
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
    '亮色线路标（黄色）：外框白描边 + 框内深色字 #002538',
    Boolean(darkBadge) &&
      darkBadge?.foregroundColor === METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.foregroundColor &&
      darkBadge?.children.some(
        (child) =>
          child.type === 'text' &&
          child.foregroundColor === METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.darkForegroundColor,
      ),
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
  const multiLineSubways = allElements(layout).filter(
    (element) => element.type === 'facility' && element.iconId === 'subway',
  );
  const multiLineTrainHeads = allElements(layout).filter(
    (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
      element.type === 'facility' && element.iconId === 'train-head',
  );
  check(
    '多线路：地铁标被替换，且车头标合并为一个无填充带框车头标',
    multiLineSubways.length === 0 &&
      multiLineTrainHeads.length === 1 &&
      multiLineTrainHeads.every(
        (element) => element.frameFillMode === 'none' && element.frameShape === 'rectangle',
      ),
    multiLineTrainHeads.map((element) => `${element.frameFillMode}/${element.frameShape}`),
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
    const singleTrainHead = restoredElements.find(
      (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
        element.type === 'facility' && element.iconId === 'train-head',
    );
    check(
      '单线路示例：地铁标替换为线路色车头标块',
      !subway &&
        singleTrainHead?.frameFillMode === 'color' &&
        singleTrainHead?.frameFillColor === '#006098',
      singleTrainHead,
    );
  }
}

// ---------------------------------------------------------------------------
// 2b. 北京经典画布与出口牌还原（深蓝底 / 出口绿底，口径来自共享样式规格）
// ---------------------------------------------------------------------------
{
  const restoredExamples = examples.map((example) =>
    applyMetroWayfindingLocalStyle(example, 'beijing-classic'),
  );
  check(
    '还原后画布底色 = 北京经典 NaL 主题 A 深蓝 #092F52',
    restoredExamples.every(
      (example) =>
        example.project.layout.backgroundColor ===
        METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.backgroundColor,
    ),
  );
  check(
    '还原后画布前景色 = 白色',
    restoredExamples.every(
      (example) =>
        example.project.layout.foregroundColor ===
        METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.foregroundColor,
    ),
  );

  const restoredExit = restoredExamples
    .flatMap((example) => allElements(example.project.layout))
    .find(
      (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
        element.type === 'facility' && element.iconId === 'exit-classic',
    );
  check('出站模板含绿色出口字标（exit-classic）', Boolean(restoredExit));
  check(
    '出口沿用沈阳旧版绿色出口字标（绿底 #009F3C + 白字 + 无外框）',
    Boolean(restoredExit) &&
      restoredExit?.frameShape === 'none' &&
      restoredExit?.backgroundColor === METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.exitFillColor &&
      restoredExit?.foregroundColor === METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.foregroundColor,
  );
  check(
    '不再保留「出口 / EXIT」纯标注文本（绿字标自带 EXIT）',
    restoredExamples.every((example) =>
      allElements(example.project.layout).every(
        (element) => !isMetroWayfindingExitOnlyTextElement(element),
      ),
    ),
  );

  const restoredOtherFacility = restoredExamples
    .flatMap((example) => allElements(example.project.layout))
    .find(
      (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
        element.type === 'facility' &&
        element.iconId !== 'exit-classic' &&
        element.iconId !== 'train-head',
    );
  check(
    '非出口设施图标不被误染绿底',
    !restoredOtherFacility ||
      restoredOtherFacility.frameFillMode !== 'color' ||
      restoredOtherFacility.frameFillColor !== METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.exitFillColor,
  );

  const restoredArrows = restoredExamples
    .flatMap((example) => allElements(example.project.layout))
    .filter(
      (element): element is Extract<MetroWayfindingElement, { type: 'arrow' }> =>
        element.type === 'arrow',
    );
  check(
    '北京经典箭头换旧版八方向（style: classic）',
    restoredArrows.length > 0 && restoredArrows.every((element) => element.style === 'classic'),
    restoredArrows.map((element) => element.style),
  );

  const yellowBadge = restoredExamples
    .flatMap((example) => allElements(example.project.layout))
    .find(
      (element): element is MetroWayfindingCombinationElement =>
        element.type === 'combination' && element.frameFillColor === '#F9E700',
    );
  const yellowBadgeLabel = yellowBadge?.children.find((child) => child.type === 'text');
  check(
    '车头标子元素仍带可读前景色（亮色线路标 → 深色字 #002538）',
    Boolean(yellowBadgeLabel) &&
      yellowBadgeLabel?.type === 'text' &&
      yellowBadgeLabel.foregroundColor ===
        METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.darkForegroundColor,
  );

  // 多条线路：一个无填充带框车头标（替换地铁标）+ 每条线路一个线路标组合框。
  if (lineExample) {
    const restoredLineElements = allElements(
      applyMetroWayfindingLocalStyle(lineExample, 'beijing-classic').project.layout,
    );
    const lineBadgeCount = restoredLineElements.filter(
      (element) =>
        element.type === 'combination' &&
        element.frameFillMode === 'color' &&
        element.frameFillColor !== METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.exitFillColor,
    ).length;
    const trainHeads = restoredLineElements.filter(
      (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
        element.type === 'facility' && element.iconId === 'train-head',
    );
    check(
      '多线路：车头标合并为一个且无填充带框，线路标仍按线路逐个输出',
      trainHeads.length === 1 &&
        trainHeads[0]?.frameFillMode === 'none' &&
        lineBadgeCount >= lineColors.length,
      JSON.stringify({ trainHeads: trainHeads.length, lineBadgeCount }),
    );
    check(
      '多线路：不再残留地铁标（subway）',
      restoredLineElements.every(
        (element) => element.type !== 'facility' || element.iconId !== 'subway',
      ),
    );
  }

  // 双向线路标识：左右两侧各一个地铁标，改成「每一侧各一个车头标」，不触发多线路合并。
  const bothDirectionsExample = examples.find(
    (example) => example.source.remark === '双向线路标识',
  );
  check('存在双向线路标识模板（用于两侧车头标断言）', Boolean(bothDirectionsExample));
  if (bothDirectionsExample) {
    const bothDirectionsElements = allElements(
      applyMetroWayfindingLocalStyle(bothDirectionsExample, 'beijing-classic').project.layout,
    );
    const bothDirectionsHeads = bothDirectionsElements.filter(
      (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
        element.type === 'facility' && element.iconId === 'train-head',
    );
    check(
      '双向线路标识：分割线两侧各保留一个车头标（不被多线路合并规则吞掉）',
      bothDirectionsHeads.length === 2 &&
        bothDirectionsElements.every(
          (element) => element.type !== 'facility' || element.iconId !== 'subway',
        ),
      bothDirectionsHeads.length,
    );
  }

  // 北京经典换乘口径：组合框次行恒定 `Line N`；「换乘 / Transfer」排到组合框之后。
  {
    const transferExample = examples.find((example) => example.source.remark === '换乘线路');
    check('存在换乘线路模板（北京口径断言用）', Boolean(transferExample));
    if (transferExample) {
      const transferElements = allElements(
        applyMetroWayfindingLocalStyle(transferExample, 'beijing-classic').project.layout,
      );
      const badgeIndex = transferElements.findIndex(
        (element) => element.type === 'combination' && element.frameFillMode === 'color',
      );
      const labelIndex = transferElements.findIndex(
        (element) =>
          element.type === 'text' &&
          element.rows.some(
            (row) =>
              row.kind === 'main' && row.segments.some((segment) => segment.value === '换乘'),
          ),
      );
      const label = transferElements[labelIndex];
      const labelSecondary =
        label?.type === 'text' ? label.rows.find((row) => row.kind === 'secondary') : undefined;
      check(
        '北京经典：换乘标签英文是 `Transfer`（不带 to …）',
        labelSecondary?.kind === 'secondary' && labelSecondary.value === 'Transfer',
        labelSecondary,
      );
      check('北京经典：换乘标签排在线路组合框之后', badgeIndex >= 0 && labelIndex > badgeIndex, {
        badgeIndex,
        labelIndex,
      });
      const badge = transferElements[badgeIndex];
      const badgeLabel =
        badge?.type === 'combination'
          ? badge.children.find((child) => child.type === 'text')
          : undefined;
      const badgeSecondary =
        badgeLabel?.type === 'text'
          ? badgeLabel.rows.find((row) => row.kind === 'secondary')
          : undefined;
      check(
        '北京经典：组合框次行是 `Line N`（不是 Transfer to …）',
        badgeSecondary?.kind === 'secondary' && /^Line \S+$/u.test(badgeSecondary.value),
        badgeSecondary,
      );
    }
  }

  // 大连 / 长春变体：北京经典版式（组合框 / 车头标），但底色换沈阳默认深灰、箭头保留新版。
  if (lineExample) {
    const variantExample = applyMetroWayfindingLocalStyle(
      lineExample,
      METRO_WAYFINDING_BEIJING_CLASSIC_SHENYANG_BACKGROUND_STYLE_ID,
    );
    const variantElements = allElements(variantExample.project.layout);
    check(
      '城市变体：底色 = 沈阳默认 #262626，组合框照旧、箭头保留新版',
      variantExample.project.layout.backgroundColor === '#262626' &&
        variantExample.project.layout.foregroundColor === '#FFFFFF' &&
        variantElements.some(
          (element) => element.type === 'combination' && element.frameFillMode === 'color',
        ) &&
        variantElements
          .filter(
            (element): element is Extract<MetroWayfindingElement, { type: 'arrow' }> =>
              element.type === 'arrow',
          )
          .every((element) => element.style !== 'classic'),
    );
  }

  // 大连 / 长春 / 呼和浩特各自的版式微调（实拍口径）。
  {
    const exitExample = examples.find((example) => example.source.remark === '出口方向');
    const badgeExample =
      examples.find((example) => example.source.remark === '双向线路标识') ?? lineExample;

    // 长春：出口字标去底色 + 缩到 0.85。
    const changchunExit = exitExample
      ? allElements(
          applyMetroWayfindingLocalStyle(exitExample, METRO_WAYFINDING_CHANGCHUN_STYLE_ID).project
            .layout,
        ).find(
          (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
            element.type === 'facility' && element.iconId === 'exit-classic',
        )
      : undefined;
    check(
      '长春：出口字标去掉背景填充、缩到 0.85',
      Boolean(changchunExit) &&
        changchunExit?.backgroundColor === undefined &&
        Math.abs((changchunExit?.scale ?? 0) - METRO_WAYFINDING_CHANGCHUN_EXIT_SCALE) < 0.001,
      changchunExit,
    );

    // 大连：车头标不染线路色。
    const dalianElements = badgeExample
      ? allElements(
          applyMetroWayfindingLocalStyle(badgeExample, METRO_WAYFINDING_DALIAN_STYLE_ID).project
            .layout,
        )
      : [];
    const dalianTrainHeads = dalianElements.filter(
      (element) => element.type === 'facility' && element.iconId === 'train-head',
    );
    check(
      '大连：车头标不染线路色背景（无填充带框）',
      dalianTrainHeads.length > 0 &&
        dalianTrainHeads.every(
          (element) => element.type === 'facility' && element.frameFillMode === 'none',
        ),
      dalianTrainHeads.map((element) =>
        element.type === 'facility' ? element.frameFillMode : element.type,
      ),
    );

    // 大连：出口改普通出口图标 + 保留「出口 / EXIT」文本。
    const dalianExitElements = exitExample
      ? allElements(
          applyMetroWayfindingLocalStyle(exitExample, METRO_WAYFINDING_DALIAN_STYLE_ID).project
            .layout,
        )
      : [];
    check(
      '大连：出口用普通出口图标、不加绿色字标、保留 出口/EXIT 文本',
      dalianExitElements.some(
        (element) => element.type === 'facility' && element.iconId === 'exit',
      ) &&
        !dalianExitElements.some(
          (element) => element.type === 'facility' && element.iconId === 'exit-classic',
        ) &&
        dalianExitElements.some(
          (element) =>
            element.type === 'text' &&
            element.rows.some(
              (row) =>
                row.kind === 'main' &&
                row.segments.some((segment) => segment.value.trim() === '出口'),
            ),
        ),
      dalianExitElements.map((element) =>
        element.type === 'facility' ? `facility:${element.iconId}` : element.type,
      ),
    );

    // 大连：「开往 X」→「X 方向」；出口按沈阳新版口径（普通出口图标 + 模板自带的 出口/EXIT 文本）。
    const dalianBothWays = examples.find((example) => example.source.remark === '双向线路标识');
    const dalianBothWaysTexts = dalianBothWays
      ? allElements(
          applyMetroWayfindingLocalStyle(dalianBothWays, METRO_WAYFINDING_DALIAN_STYLE_ID).project
            .layout,
        )
          .flatMap((element) => (element.type === 'text' ? [element] : []))
          .flatMap((element) =>
            element.rows
              .filter((row) => row.kind === 'main')
              .map((row) =>
                row.kind === 'main' ? row.segments.map((segment) => segment.value).join('') : '',
              ),
          )
          .map((value) => value.trim())
          .filter(Boolean)
      : [];
    check(
      '大连：「开往 X」改成「X 方向」',
      dalianBothWaysTexts.some((text) => text.endsWith('方向')) &&
        dalianBothWaysTexts.every((text) => !text.startsWith('开往')),
      dalianBothWaysTexts,
    );
    // 沈阳新版模板里「出口方向」自带 出口/EXIT 文本；大连照抄该口径，同时不该新造文本。
    const dalianExitTexts = dalianExitElements
      .flatMap((element) => (element.type === 'text' ? [element] : []))
      .filter((element) =>
        element.rows.some(
          (row) =>
            row.kind === 'main' && row.segments.some((segment) => segment.value.trim() === '出口'),
        ),
      )
      .map((element) => {
        const secondary = element.rows.find(
          (row): row is Extract<MetroWayfindingTextRow, { kind: 'secondary' }> =>
            row.kind === 'secondary',
        );
        return secondary?.value.trim();
      });
    check(
      '大连：出口/EXIT 文本与沈阳新版同口径（沿用模板原文，不新造）',
      dalianExitTexts.length === 1 && dalianExitTexts[0] === 'EXIT',
      dalianExitTexts,
    );

    const hohhotNumberScales = examples.flatMap((example) =>
      allElements(
        applyMetroWayfindingLocalStyle(example, METRO_WAYFINDING_HOHHOT_STYLE_ID).project.layout,
      ).flatMap((element) =>
        element.type === 'largeText' &&
        /^[0-9]{1,2}$/u.test(element.value.trim()) &&
        element.frameFillMode === 'color'
          ? [element.scale ?? 1]
          : [],
      ),
    );
    check(
      '呼和浩特：线路编号字统一 scale = 1',
      hohhotNumberScales.length >= 2 &&
        hohhotNumberScales.every((scale) => Math.abs(scale - 1) < 1e-6),
      hohhotNumberScales,
    );
  }

  // 哈尔滨专属样式：拆框线路标 + 无框黄色出口 + 出口侧染色 + 分割线取舍。
  if (lineExample) {
    const harbin = applyMetroWayfindingLocalStyle(lineExample, METRO_WAYFINDING_HARBIN_STYLE_ID);
    const harbinLayout = harbin.project.layout;
    const harbinElements = allElements(harbinLayout);
    check('哈尔滨：底色 = 沈阳默认 #262626', harbinLayout.backgroundColor === '#262626');
    check(
      '哈尔滨：线路标不再是线路色填充的组合框（已拆成方框 + 文本）',
      harbinElements.every(
        (element) => element.type !== 'combination' || element.frameFillMode !== 'color',
      ),
    );
    const harbinBoxes = harbinElements.filter(
      (element): element is Extract<MetroWayfindingElement, { type: 'largeText' }> =>
        element.type === 'largeText' && element.frameFillMode === 'color',
    );
    check(
      '哈尔滨：线路标是线路色填充的方框大文本',
      harbinBoxes.length >= lineColors.length &&
        lineColors.every((color) => harbinBoxes.some((box) => box.frameFillColor === color)),
      harbinBoxes.map((box) => box.frameFillColor),
    );
    check(
      '哈尔滨：方框宽高比 0.5、关闭动态宽度、前景色描边',
      harbinBoxes.length > 0 &&
        harbinBoxes.every(
          (box) =>
            box.frameAspectRatio === METRO_WAYFINDING_HARBIN_LINE_BOX_ASPECT_RATIO &&
            box.frameDynamicWidth === false &&
            box.frameStroke === true,
        ),
    );
    check(
      '哈尔滨：方框内含线路编号大文本（2 / 10）',
      harbinBoxes.some((box) => box.value === '2') && harbinBoxes.some((box) => box.value === '10'),
      harbinBoxes.map((box) => box.value),
    );
    const harbinLineLabels = harbinElements.filter(
      (element): element is MetroWayfindingTextElement =>
        element.type === 'text' &&
        element.rows.some(
          (row) =>
            row.kind === 'main' &&
            row.segments.some((segment) => segment.kind === 'text' && segment.value === '号线'),
        ),
    );
    check(
      '哈尔滨：方框旁是独立的「号线」文本元素',
      harbinLineLabels.length >= 2,
      harbinLineLabels.length,
    );

    const harbinExit = examples
      .flatMap((example) =>
        allElements(
          applyMetroWayfindingLocalStyle(example, METRO_WAYFINDING_HARBIN_STYLE_ID).project.layout,
        ),
      )
      .find(
        (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
          element.type === 'facility' && element.iconId === 'exit',
      );
    check(
      '哈尔滨：出口是无框黄色出口图标',
      Boolean(harbinExit) &&
        harbinExit?.frameShape === 'none' &&
        harbinExit?.frameFillMode === 'none' &&
        harbinExit?.foregroundColor === METRO_WAYFINDING_HARBIN_ACCENT_COLOR,
      harbinExit,
    );
    check(
      '哈尔滨：不再出现绿色出口字标（exit-classic）',
      harbinElements.every(
        (element) => element.type !== 'facility' || element.iconId !== 'exit-classic',
      ),
    );

    // 箭头：哈尔滨与大连 / 长春保留新版箭头，只有北京经典才换旧版八方向。
    const harbinArrows = harbinElements.filter(
      (element): element is Extract<MetroWayfindingElement, { type: 'arrow' }> =>
        element.type === 'arrow',
    );
    check(
      '哈尔滨：箭头保留新版（不改 classic）',
      harbinArrows.length > 0 && harbinArrows.every((element) => element.style !== 'classic'),
      harbinArrows.map((element) => element.style),
    );
    for (const cityId of ['dalian', 'changchun']) {
      const context = resolveMetroWayfindingCityStyleContext({
        transitSource: 'rmp',
        transitSourceOrigin: 'openmap',
        cityId,
      });
      const variantElements = allElements(
        applyMetroWayfindingLocalStyle(lineExample, context.defaultStyle).project.layout,
      );
      const variantArrows = variantElements.filter(
        (element): element is Extract<MetroWayfindingElement, { type: 'arrow' }> =>
          element.type === 'arrow',
      );
      check(
        `${cityId}：箭头保留新版（不改 classic）`,
        variantArrows.length > 0 && variantArrows.every((element) => element.style !== 'classic'),
        variantArrows.map((element) => element.style),
      );
    }

    // 出口图标缩放 0.85。
    check(
      '哈尔滨：出口图标缩放 0.66',
      Boolean(harbinExit) && Math.abs((harbinExit?.scale ?? 1) - 0.66) < 1e-9,
      harbinExit?.scale,
    );

    // 圆形大文本线路号 → 0.5 窄高方框。
    const circleExample = examples.find((example) =>
      example.project.layout.rows.some((row) =>
        row.some((element) => element.type === 'largeText' && element.frameShape === 'circle'),
      ),
    );
    check('存在使用圆形大文本线路号的模板', Boolean(circleExample));
    if (circleExample) {
      const circleOut = allElements(
        applyMetroWayfindingLocalStyle(circleExample, METRO_WAYFINDING_HARBIN_STYLE_ID).project
          .layout,
      );
      check(
        '哈尔滨：圆形大文本线路号改成 0.5 窄高方框',
        circleOut.every(
          (element) => element.type !== 'largeText' || element.frameShape !== 'circle',
        ) &&
          circleOut.some(
            (element) =>
              element.type === 'largeText' &&
              element.frameShape === 'rectangle' &&
              element.frameAspectRatio === METRO_WAYFINDING_HARBIN_LINE_BOX_ASPECT_RATIO,
          ),
      );
    }

    // 换乘：文本「换乘 / Transfer to」+ 0.5 线路方框 + 「号线 / Line 1」。
    const transferExample = examples.find((example) => example.source.remark === '换乘线路');
    check('存在换乘线路模板', Boolean(transferExample));
    if (transferExample) {
      const transferOut = allElements(
        applyMetroWayfindingLocalStyle(transferExample, METRO_WAYFINDING_HARBIN_STYLE_ID).project
          .layout,
      );
      const transferText = transferOut.find(
        (element): element is MetroWayfindingTextElement =>
          element.type === 'text' &&
          element.rows.some(
            (row) =>
              row.kind === 'main' && row.segments.some((segment) => segment.value === '换乘'),
          ),
      );
      const transferSecondary = transferText?.rows.find((row) => row.kind === 'secondary');
      check(
        '哈尔滨：换乘文本是「换乘 / Transfer to」（不带线路号）',
        Boolean(transferText) &&
          transferSecondary?.kind === 'secondary' &&
          transferSecondary.value === 'Transfer to',
        transferSecondary,
      );
      check(
        '哈尔滨：换乘后面是 0.5 窄高线路方框 + 「号线 / Line N」',
        transferOut.some(
          (element) =>
            element.type === 'largeText' &&
            element.frameShape === 'rectangle' &&
            element.frameAspectRatio === METRO_WAYFINDING_HARBIN_LINE_BOX_ASPECT_RATIO &&
            /^[0-9A-Za-z]+$/u.test(element.value),
        ) &&
          transferOut.some(
            (element) =>
              element.type === 'text' &&
              element.rows.some((row) => row.kind === 'secondary' && /^Line \S+$/u.test(row.value)),
          ),
      );
    }

    // 地铁图标：哈尔滨单线路铺线路色底，多线路保持无填充。
    {
      const singleLineStation: MetroWayfindingExampleStation = {
        name: '哈尔滨站',
        lines: [
          {
            id: 'HRB1',
            name: '1号线',
            secondaryName: 'Line 1',
            color: '#00693E',
            terminalStations: [{ name: '新疆大街' }, { name: '哈尔滨东站' }],
          },
        ],
        exits: [{ code: '1', description: '南广场' }],
      };
      const singleExamples = buildMetroWayfindingTemplateExamples(singleLineStation, 'HRB1');
      const entryExample = singleExamples.find(
        (example) => example.source.remark === '进站线路标识',
      );
      const singleSubway = entryExample
        ? allElements(
            applyMetroWayfindingLocalStyle(entryExample, METRO_WAYFINDING_HARBIN_STYLE_ID).project
              .layout,
          ).find(
            (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
              element.type === 'facility' && element.iconId === 'subway',
          )
        : undefined;
      check(
        '哈尔滨：单线路的地铁图标铺线路色底',
        Boolean(singleSubway) &&
          singleSubway?.frameFillMode === 'color' &&
          singleSubway?.frameFillColor === '#00693E',
        singleSubway,
      );
      check(
        '哈尔滨：多线路（或颜色不定）的地铁图标保持无填充',
        harbinElements
          .filter(
            (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
              element.type === 'facility' && element.iconId === 'subway',
          )
          .every((element) => element.frameFillMode !== 'color'),
      );
    }

    // 出口文本：中文「出口」，英文首字母大写 Exit（模板原文是全大写 EXIT）。
    const exitLabelTexts = examples
      .flatMap((example) =>
        allElements(
          applyMetroWayfindingLocalStyle(example, METRO_WAYFINDING_HARBIN_STYLE_ID).project.layout,
        ),
      )
      .filter(
        (element): element is MetroWayfindingTextElement =>
          element.type === 'text' && isMetroWayfindingExitOnlyTextElement(element),
      );
    check(
      '哈尔滨：出口文本是「出口 / Exit」（首字母大写）',
      exitLabelTexts.length > 0 &&
        exitLabelTexts.every((element) => {
          const main = element.rows.find((row) => row.kind === 'main');
          const secondary = element.rows.find((row) => row.kind === 'secondary');
          const mainText = main?.kind === 'main' ? main.segments.map((s) => s.value).join('') : '';
          return (
            mainText === '出口' && secondary?.kind === 'secondary' && secondary.value === 'Exit'
          );
        }),
      exitLabelTexts.map((element) => element.rows.map((row) => ('value' in row ? row.value : ''))),
    );
    check(
      '沈阳标准模板仍是全大写 EXIT（哈尔滨不改动原模板口径）',
      examples
        .flatMap((example) => allElements(example.project.layout))
        .filter(
          (element): element is MetroWayfindingTextElement =>
            element.type === 'text' && isMetroWayfindingExitOnlyTextElement(element),
        )
        .some((element) =>
          element.rows.some((row) => row.kind === 'secondary' && row.value === 'EXIT'),
        ),
    );

    // 出口一侧的文本 / 箭头改黄；两侧颜色不同时分割线去掉。
    const exitExample = examples.find((example) =>
      allElements(example.project.layout).some(
        (element) => element.type === 'facility' && element.iconId === 'exit',
      ),
    );
    if (exitExample) {
      const plain = allElements(
        applyMetroWayfindingLocalStyle(exitExample, 'beijing-classic').project.layout,
      );
      const tinted = allElements(
        applyMetroWayfindingLocalStyle(exitExample, METRO_WAYFINDING_HARBIN_STYLE_ID).project
          .layout,
      );
      check(
        '哈尔滨：出口相关文本 / 大文本 / 箭头改为黄色',
        tinted.some(
          (element) =>
            (element.type === 'text' || element.type === 'arrow') &&
            element.foregroundColor === METRO_WAYFINDING_HARBIN_ACCENT_COLOR,
        ),
        tinted
          .filter((element) => element.type === 'text' || element.type === 'arrow')
          .map((element) => `${element.type}:${element.foregroundColor}`),
      );
      check(
        '北京经典同模板不使用黄色染色（口径不串）',
        plain.every(
          (element) =>
            element.type !== 'text' ||
            element.foregroundColor !== METRO_WAYFINDING_HARBIN_ACCENT_COLOR,
        ),
      );
    }

    // 合成一行：左白右黄 → 分割线应被去掉。
    {
      const base = lineExample;
      const row = base.project.layout.rows[0] ?? [];
      const syntheticRow: MetroWayfindingElement[] = [
        ...row,
        { id: 'synthetic-divider', type: 'divider' },
        {
          id: 'synthetic-exit',
          type: 'facility',
          iconId: 'exit',
          frameShape: 'none',
          frameFillMode: 'none',
          frameStroke: false,
        },
        {
          id: 'synthetic-label',
          type: 'text',
          align: 'left',
          writingMode: 'horizontal',
          rows: [
            {
              id: 'synthetic-label-main',
              kind: 'main',
              segments: [{ kind: 'text', value: '1' }],
            },
          ],
        },
      ];
      const synthetic: MetroWayfindingExample = {
        ...base,
        project: {
          ...base.project,
          layout: { ...base.project.layout, rows: [syntheticRow] },
        },
      };
      const syntheticOut = applyMetroWayfindingLocalStyle(
        synthetic,
        METRO_WAYFINDING_HARBIN_STYLE_ID,
      );
      const outRow = syntheticOut.project.layout.rows[0] ?? [];
      check(
        '哈尔滨：两侧颜色不同时去掉分割线',
        outRow.every((element) => element.type !== 'divider'),
        outRow.map((element) => element.type),
      );
      check(
        '哈尔滨：出口一侧的文本被染黄',
        outRow.some(
          (element) =>
            element.type === 'text' &&
            element.foregroundColor === METRO_WAYFINDING_HARBIN_ACCENT_COLOR,
        ),
      );
    }
  }

  // 呼和浩特专属样式：哈尔滨口径 + 北京深蓝底、出口加框、线路方框 1:1、地铁图标不染线路色。
  if (lineExample) {
    const hohhot = applyMetroWayfindingLocalStyle(lineExample, METRO_WAYFINDING_HOHHOT_STYLE_ID);
    const hohhotLayout = hohhot.project.layout;
    const hohhotElements = allElements(hohhotLayout);
    check('呼和浩特：底色 = 北京经典深蓝 #092F52', hohhotLayout.backgroundColor === '#092F52');
    const hohhotBoxes = hohhotElements.filter(
      (element): element is Extract<MetroWayfindingElement, { type: 'largeText' }> =>
        element.type === 'largeText' && element.frameFillMode === 'color',
    );
    check(
      '呼和浩特：线路方框宽高比 1（正方形）',
      hohhotBoxes.length >= lineColors.length &&
        hohhotBoxes.every(
          (box) => box.frameAspectRatio === METRO_WAYFINDING_HOHHOT_LINE_BOX_ASPECT_RATIO,
        ),
      hohhotBoxes.map((box) => box.frameAspectRatio),
    );
    check(
      '呼和浩特：地铁标保留、不换车头标',
      hohhotElements.some(
        (element) => element.type === 'facility' && element.iconId === 'subway',
      ) &&
        hohhotElements.every(
          (element) => element.type !== 'facility' || element.iconId !== 'train-head',
        ),
    );
    check(
      '呼和浩特：地铁标不染线路色底',
      hohhotElements
        .filter(
          (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
            element.type === 'facility' && element.iconId === 'subway',
        )
        .every((element) => element.frameFillMode !== 'color'),
    );

    const hohhotExit = examples
      .flatMap((example) =>
        allElements(
          applyMetroWayfindingLocalStyle(example, METRO_WAYFINDING_HOHHOT_STYLE_ID).project.layout,
        ),
      )
      .find(
        (element): element is Extract<MetroWayfindingElement, { type: 'facility' }> =>
          element.type === 'facility' && element.iconId === 'exit',
      );
    check(
      '呼和浩特：出口图标加框 + 黄色',
      Boolean(hohhotExit) &&
        hohhotExit?.frameShape === 'rectangle' &&
        hohhotExit?.frameStroke === true &&
        hohhotExit?.foregroundColor === METRO_WAYFINDING_HARBIN_ACCENT_COLOR,
      hohhotExit,
    );

    const exitRowExample = examples.find((example) =>
      allElements(example.project.layout).some(
        (element) => element.type === 'facility' && element.iconId === 'exit',
      ),
    );
    if (exitRowExample) {
      const exitRowElements = allElements(
        applyMetroWayfindingLocalStyle(exitRowExample, METRO_WAYFINDING_HOHHOT_STYLE_ID).project
          .layout,
      );
      check(
        '呼和浩特：出口编号大文本不加框（且仍为黄色）',
        exitRowElements.some(
          (element) =>
            element.type === 'largeText' &&
            element.frameFillMode !== 'color' &&
            element.frameShape === 'none' &&
            element.foregroundColor === METRO_WAYFINDING_HARBIN_ACCENT_COLOR,
        ),
        exitRowElements
          .filter((element) => element.type === 'largeText')
          .map((element) => `${element.type}:${element.frameShape}`),
      );
    }

    // 双向线路标识：中间分割线换成「线路编号方框 + 号线 / Line N」。
    const bothWays = examples.find((example) => example.source.remark === '双向线路标识');
    check('存在双向线路标识模板（呼和浩特断言用）', Boolean(bothWays));
    if (bothWays) {
      const bothElements = allElements(
        applyMetroWayfindingLocalStyle(bothWays, METRO_WAYFINDING_HOHHOT_STYLE_ID).project.layout,
      );
      check(
        '呼和浩特：双向线路标识的分割线换成编号方框',
        bothElements.every((element) => element.type !== 'divider') &&
          bothElements.some(
            (element) => element.type === 'largeText' && element.frameFillMode === 'color',
          ),
        bothElements.map((element) => element.type),
      );
    }
  }

  // -------------------------------------------------------------------------
  // 呼和浩特蒙文行（kind: 'mn'）
  // -------------------------------------------------------------------------
  const mnStation: MetroWayfindingExampleStation = {
    name: '呼和浩特站',
    secondaryName: 'Hohhot Railway Station',
    mn: 'ᠬᠥᠬᠡᠬᠣᠲᠠ ᠶᠢᠨ ᠭᠠᠯᠲᠤ ᠲᠡᠷᠭᠡᠨ ᠤ ᠥᠷᠲᠡᠭᠡ',
    lines: [
      {
        id: 'HH1',
        name: '1号线',
        secondaryName: 'Line 1',
        color: '#BC3738',
        terminalStations: [
          { name: '伊利健康谷', mn: 'ᠢᠯᠢ ᠡᠷᠡᠭᠦᠯ ᠮᠡᠨᠳᠦ ᠶᠢᠨ ᠵᠢᠯᠠᠭ᠎ᠠ' },
          { name: '白塔', mn: 'ᠴᠠᠭᠠᠨ ᠰᠤᠪᠤᠷᠭ᠎ᠠ' },
        ],
      },
      {
        id: 'HH2',
        name: '2号线',
        secondaryName: 'Line 2',
        color: '#0367A5',
        terminalStations: [{ name: '塔利东路', mn: 'ᠲᠠᠪᠤᠨ ᠲᠣᠯᠣᠭᠠᠢ ᠡᠮᠦᠨ᠎ᠡ ᠵᠠᠮ' }],
      },
    ],
    exits: [{ code: 'A', description: '车站前街 北' }],
  };
  const mnExamples = buildMetroWayfindingTemplateExamples(mnStation, 'HH1');
  const mnBothWays = mnExamples.find((example) => example.source.remark === '双向线路标识');
  const mnStationLabel = mnExamples.find((example) => example.source.remark === '站外线路标识');
  const collectMnRows = (layout: MetroWayfindingLayout) =>
    allElements(layout).flatMap((element) =>
      element.type === 'text'
        ? element.rows.filter((row) => row.kind === 'mn')
        : element.type === 'combination'
          ? element.children.flatMap((child) =>
              child.type === 'text' ? child.rows.filter((row) => row.kind === 'mn') : [],
            )
          : [],
    );
  const hohhotBothWaysLayout = mnBothWays
    ? applyMetroWayfindingLocalStyle(mnBothWays, METRO_WAYFINDING_HOHHOT_STYLE_ID).project.layout
    : undefined;
  const mnRowsInHohhot = hohhotBothWaysLayout ? collectMnRows(hohhotBothWaysLayout) : [];
  check(
    '呼和浩特 + 带 mn 的站：双向线路标识补出蒙文行',
    mnRowsInHohhot.length >= 2 &&
      mnRowsInHohhot.every((row) => row.kind === 'mn' && row.value.trim().length > 0),
    mnRowsInHohhot.map((row) => row.value),
  );
  const mnTextElements = hohhotBothWaysLayout
    ? allElements(hohhotBothWaysLayout).filter(
        (element): element is MetroWayfindingTextElement =>
          element.type === 'text' && element.rows.some((row) => row.kind === 'mn'),
      )
    : [];
  check(
    '蒙文行排在汉文主行之后、英文副行之前',
    mnTextElements.length > 0 &&
      mnTextElements.every(
        ({ rows }) => rows.map((row) => row.kind).join('/') === 'main/mn/secondary',
      ),
    mnTextElements.map((element) => element.rows.map((row) => row.kind)),
  );
  check(
    '蒙文行文案用专名数据（开往白塔 → 白塔的 mn + 方向词）',
    mnRowsInHohhot.some((row) => row.value.includes('ᠴᠠᠭᠠᠨ ᠰᠤᠪᠤᠷᠭ᠎ᠠ')),
    mnRowsInHohhot.map((row) => row.value),
  );
  const mnBeijingLayout = mnBothWays
    ? applyMetroWayfindingLocalStyle(mnBothWays, METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID).project
        .layout
    : undefined;
  const mnHarbinLayout = mnBothWays
    ? applyMetroWayfindingLocalStyle(mnBothWays, METRO_WAYFINDING_HARBIN_STYLE_ID).project.layout
    : undefined;
  check(
    '蒙文行只在呼和浩特出现（北京经典 / 哈尔滨 / 沈阳标准都没有）',
    Boolean(mnBeijingLayout) &&
      Boolean(mnHarbinLayout) &&
      collectMnRows(mnBeijingLayout!).length === 0 &&
      collectMnRows(mnHarbinLayout!).length === 0 &&
      collectMnRows(mnBothWays!.project.layout).length === 0,
  );
  // 无 mn 的站（北京站）：站名 / 终点名这类**专名**文本插不出蒙文行；
  // 词表里的固定标识语（出口 / 号线 …）与站名无关，照常插行。
  const beijingBothWays = buildMetroWayfindingTemplateExamples(beijingStation, 'BJ2').find(
    (example) => example.source.remark === '双向线路标识',
  );
  const beijingHohhotElements = beijingBothWays
    ? allElements(
        applyMetroWayfindingLocalStyle(beijingBothWays, METRO_WAYFINDING_HOHHOT_STYLE_ID).project
          .layout,
      ).filter((element): element is MetroWayfindingTextElement => element.type === 'text')
    : [];
  const beijingTowardsTexts = beijingHohhotElements.filter((element) =>
    element.rows.some(
      (row) =>
        row.kind === 'main' &&
        row.segments.some((segment) => segment.value.trim().endsWith('方向')),
    ),
  );
  check(
    '无 mn 的站：专名（X 方向）不插蒙文行，固定标识语照插',
    beijingTowardsTexts.length > 0 &&
      beijingTowardsTexts.every((element) => !element.rows.some((row) => row.kind === 'mn')) &&
      beijingHohhotElements.some(
        (element) =>
          element.rows.some((row) => row.kind === 'mn') &&
          element.rows.some(
            (row) =>
              row.kind === 'main' &&
              row.segments.some((segment) => segment.value.trim() === '号线'),
          ),
      ),
    beijingTowardsTexts.map((element) => element.rows.map((row) => row.kind)),
  );
  // 竖排（站外线路标识 1×6）：蒙文仍是独立一行，排在汉文之后，由渲染层连写成一列。
  const verticalMnLayout = mnStationLabel
    ? applyMetroWayfindingLocalStyle(mnStationLabel, METRO_WAYFINDING_HOHHOT_STYLE_ID).project
        .layout
    : undefined;
  const verticalMnElements = verticalMnLayout
    ? allElements(verticalMnLayout).filter(
        (element): element is MetroWayfindingTextElement =>
          element.type === 'text' &&
          element.writingMode === 'vertical' &&
          element.rows.some((row) => row.kind === 'mn'),
      )
    : [];
  check(
    '竖排元素的蒙文行排在汉文主行之后（不并进副文本行）',
    verticalMnElements.length > 0 &&
      verticalMnElements.every((element) => {
        const mainIndex = element.rows.findIndex((row) => row.kind === 'main');
        const mnIndex = element.rows.findIndex((row) => row.kind === 'mn');
        return mainIndex >= 0 && mnIndex === mainIndex + 1;
      }),
    verticalMnElements.map((element) => element.rows.map((row) => row.kind)),
  );
  // 蒙文词表：每条都要能翻出蒙文；翻不出来的文案返回空串（调用方据此不插行）。
  const glossaryMisses = Object.keys(METRO_WAYFINDING_HOHHOT_MN_GLOSSARY).filter(
    (term) => !resolveMetroWayfindingHohhotMnText(term, new Map()).trim(),
  );
  check('蒙文词表每条词条都能翻出蒙文', glossaryMisses.length === 0, glossaryMisses);
  check(
    '翻不出来的文案返回空串（不插假蒙文）',
    resolveMetroWayfindingHohhotMnText('这套文案没有蒙文译法', new Map()) === '',
  );
  // 度量：蒙文行使用主文本字号，列高上限与副文本行高一致。
  const mnRow: MetroWayfindingMnTextRow = { id: 'mn-check-row', kind: 'mn', value: '' };
  const createdMnRow = createMetroWayfindingTextRow('mn');
  check('新建蒙文行：kind = mn、初始为空', createdMnRow.kind === 'mn' && createdMnRow.value === '');
  const mainRow = createMetroWayfindingTextRow('main');
  const secondaryRow = createMetroWayfindingTextRow('secondary');
  const mnMetrics = resolveMetroWayfindingTextMetrics([mainRow, mnRow, secondaryRow]);
  check(
    '蒙文沿用主文本字号，与副文本共用行高和高度预算',
    resolveMetroWayfindingTextRowFontSize(mnRow, mnMetrics) === mnMetrics.mainFontSize &&
      resolveMetroWayfindingTextRowHeight(mnRow, mnMetrics) ===
        resolveMetroWayfindingTextRowHeight(secondaryRow, mnMetrics) &&
      mnMetrics.mainFontSize ===
        resolveMetroWayfindingTextMetrics([mainRow, secondaryRow, secondaryRow]).mainFontSize,
  );
  check(
    '只有蒙文行时也遵守副文本绝对高度上限并随元素缩放',
    [0.5, 1, 1.5].every((scale) => {
      const metrics = resolveMetroWayfindingTextMetrics([mnRow], scale);
      return (
        metrics.mnColumnHeight === metrics.secondaryFontSize &&
        metrics.mnColumnHeight === METRO_WAYFINDING_SECONDARY_TEXT_MAX_HEIGHT * scale
      );
    }),
  );
  const heightWithoutMn = resolveMetroWayfindingVerticalElementHeight({
    id: 'mn-h-0',
    type: 'text',
    align: 'center',
    writingMode: 'horizontal',
    rows: [createMetroWayfindingTextRow('main')],
  });
  const heightWithMn = resolveMetroWayfindingVerticalElementHeight({
    id: 'mn-h-1',
    type: 'text',
    align: 'center',
    writingMode: 'horizontal',
    rows: [createMetroWayfindingTextRow('main'), { ...mnRow, value: 'ᠵᠦᠭ ᠤᠨ' }],
  } as never);
  check('元素高度把蒙文行算进去', heightWithMn > heightWithoutMn + 1, {
    heightWithoutMn,
    heightWithMn,
  });
  // 渲染：横排按词分列，每列旋转 90°。
  const mnSvg = hohhotBothWaysLayout
    ? renderMetroWayfindingSvg(
        serializeMetroWayfindingLayout(hohhotBothWaysLayout),
        Math.round(mnBothWays!.project.canvas.widthM * 128),
        128,
        assets,
      )
    : '';
  check(
    '渲染：横排蒙文按词分列（每列 rotate(90)）',
    (mnSvg.match(/data-metro-mn-column=/gu)?.length ?? 0) >= 2 &&
      mnSvg.includes('rotate(90)') &&
      mnSvg.includes('Mongolian Baiti'),
  );
  // 超长词：按 scaleY 压缩，字号不变、词不断开。
  const longMnWord = `ᠠ${'ᠪ'.repeat(15)}`;
  const longMnLayout: MetroWayfindingLayout = {
    backgroundColor: '#092F52',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    rows: [
      [
        {
          id: 'mn-long-text',
          type: 'text',
          align: 'left',
          writingMode: 'horizontal',
          rows: [
            createMetroWayfindingTextRow('main'),
            { ...mnRow, id: 'mn-long-row', value: longMnWord },
          ],
        },
      ],
    ],
  };
  const longMnSvg = renderMetroWayfindingSvg(
    serializeMetroWayfindingLayout(longMnLayout),
    512,
    128,
    assets,
  );
  const longMnScales = Array.from(
    longMnSvg.matchAll(/scale\(1 ([0-9.]+)\) rotate\(90\)/gu),
    (match) => Number(match[1]),
  );
  const longMnFontSizes = Array.from(
    longMnSvg.matchAll(/Noto Sans Mongolian', sans-serif" font-size="([0-9.]+)"/gu),
    (match) => Number(match[1]),
  );
  const longMnMetrics = resolveMetroWayfindingTextMetrics([
    createMetroWayfindingTextRow('main'),
    { ...mnRow, id: 'mn-long-row', value: longMnWord },
  ]);
  check(
    '渲染：超长蒙文词按 scaleY 压缩（不改字号、不断词）',
    longMnScales.length === 1 &&
      Math.abs(
        longMnScales[0]! -
          longMnMetrics.secondaryFontSize /
            measureMetroWayfindingMnWordAdvance(longMnWord, longMnMetrics.mainFontSize),
      ) < 0.001 &&
      longMnSvg.includes('lengthAdjust="spacingAndGlyphs"') &&
      longMnSvg.includes(longMnWord) &&
      longMnFontSizes.length === 1 &&
      Math.abs(longMnFontSizes[0]! - longMnMetrics.mainFontSize) < 0.02,
    { scaleY: longMnScales, fontSize: longMnFontSizes, expected: longMnMetrics.mainFontSize },
  );
  check(
    '短词不拉长，超出副文本行高的蒙文词压至上限（含极长词）',
    ['ᠤ', 'ᠶᠢᠨ', 'ᠴᠠᠭᠠᠨ', 'ᠰᠤᠪᠤᠷᠭ᠎ᠠ', 'ᠠ'.repeat(20)].every((word) => {
      const { mainFontSize, mnColumnHeight, secondaryFontSize } = mnMetrics;
      const natural = measureMetroWayfindingMnWordAdvance(word, mainFontSize);
      const scale = resolveMetroWayfindingMnColumnScaleY(word, mainFontSize, mnColumnHeight);
      return Math.abs(natural * scale - Math.min(natural, secondaryFontSize)) < 0.001;
    }),
  );
  // 竖排渲染单独取一个只有竖排站名文本元素的画布，避免同版式里其它横排元素干扰计数。
  const verticalOnlyLayout: MetroWayfindingLayout | undefined =
    verticalMnElements.length > 0
      ? {
          backgroundColor: '#092F52',
          foregroundColor: '#FFFFFF',
          mode: 'vertical',
          dividerBetweenRows: false,
          rows: [[{ ...verticalMnElements[0]!, id: 'mn-vertical-only' }]],
        }
      : undefined;
  const verticalMnSvg = verticalOnlyLayout
    ? renderMetroWayfindingSvg(
        serializeMetroWayfindingLayout(verticalOnlyLayout),
        128,
        1024,
        assets,
      )
    : '';
  const verticalMnValues = verticalMnElements.map(
    (element) => element.rows.find((row) => row.kind === 'mn')!.value,
  );
  check(
    '渲染：竖排元素里蒙文连写成一根竖列（每行只一列、整句连写）',
    verticalMnValues.length > 0 &&
      (verticalMnSvg.match(/data-metro-mn-column=/gu)?.length ?? 0) === 1 &&
      verticalMnValues.every((value) => verticalMnSvg.includes(value)),
    verticalMnValues,
  );
  // 归一化 / 序列化：旧工程没有 mn 行照常打开；未知 kind 只丢那一行。
  check(
    '旧工程（无 mn 行）序列化往返后行数不变',
    (() => {
      const rowsBefore = allElements(mnBothWays!.project.layout).flatMap((element) =>
        element.type === 'text' ? element.rows.length : 0,
      );
      const rowsAfter = allElements(
        parseMetroWayfindingLayout(serializeMetroWayfindingLayout(mnBothWays!.project.layout)),
      ).flatMap((element) => (element.type === 'text' ? element.rows.length : 0));
      return (
        rowsBefore.length === rowsAfter.length &&
        rowsBefore.every((count, index) => count === rowsAfter[index])
      );
    })(),
  );
  check(
    '新工程读到未知行 kind：只丢那一行，元素还在',
    (() => {
      const parsed = parseMetroWayfindingLayout(
        JSON.stringify({
          backgroundColor: '#092F52',
          foregroundColor: '#FFFFFF',
          mode: 'single',
          dividerBetweenRows: false,
          rows: [
            [
              {
                id: 'mn-unknown',
                type: 'text',
                align: 'left',
                writingMode: 'horizontal',
                rows: [
                  { id: 'r-mn', kind: 'mn', value: 'ᠵᠦᠭ' },
                  { id: 'r-main', kind: 'main', segments: [{ kind: 'text', value: '出口' }] },
                  { id: 'r-future', kind: 'future-kind', value: 'x' },
                ],
              },
            ],
          ],
        }),
      );
      const element = allElements(parsed)[0];
      return (
        element?.type === 'text' &&
        element.rows.length === 2 &&
        element.rows[0]?.kind === 'main' &&
        element.rows[0].id === 'r-main' &&
        element.rows[1]?.kind === 'mn' &&
        element.rows[1].value === 'ᠵᠦᠭ'
      );
    })(),
  );
  check(
    '蒙文行计入待审核文本清单',
    collectMetroWayfindingTexts(hohhotBothWaysLayout!).some((text) => text.includes('ᠵᠦᠭ')),
  );
  // 线路名称：序数词词尾 + 线路正字（口径照 CGo hohhot 线路徽标，1/2 号线取实拍写法）。
  const lineMnValues = hohhotBothWaysLayout
    ? allElements(hohhotBothWaysLayout)
        .flatMap((element) => (element.type === 'text' ? [element] : []))
        .filter((element) =>
          element.rows.some(
            (row) =>
              row.kind === 'main' &&
              row.segments.some((segment) => segment.value.trim() === '号线'),
          ),
        )
        .flatMap((element) => element.rows.filter((row) => row.kind === 'mn'))
        .map((row) => row.value)
    : [];
  check(
    '线路蒙文 = 序数词词尾 + ᠱᠤᠭᠤᠮ（1号线）',
    lineMnValues.includes('ᠳ᠋ᠦᠭᠡᠷ ᠱᠤᠭᠤᠮ'),
    lineMnValues,
  );
  check(
    '线路蒙文按元音和谐换词尾（2号线 → ᠳ᠋ᠤᠭᠠᠷ）',
    resolveMetroWayfindingHohhotMnLineText('2') === 'ᠳ᠋ᠤᠭᠠᠷ ᠱᠤᠭᠤᠮ' &&
      resolveMetroWayfindingHohhotMnLineText('4') === 'ᠳᠦᠭᠡᠷ ᠱᠤᠭᠤᠮ' &&
      resolveMetroWayfindingHohhotMnLineText('环') === 'ᠱᠤᠭᠤᠮ',
  );

  // 实拍版式微调（只作用于 hohhot）。
  const hohhotMainTexts = (layout: MetroWayfindingLayout): string[] =>
    allElements(layout)
      .flatMap((element) => (element.type === 'text' ? [element] : []))
      .flatMap((element) =>
        element.rows
          .filter((row) => row.kind === 'main')
          .map((row) =>
            row.kind === 'main' ? row.segments.map((segment) => segment.value).join('') : '',
          ),
      )
      .map((value) => value.trim())
      .filter(Boolean);
  const hohhotBothWaysMainTexts = hohhotBothWaysLayout ? hohhotMainTexts(hohhotBothWaysLayout) : [];
  check(
    '呼和浩特：「开往 X」改成「X 方向」',
    hohhotBothWaysMainTexts.some((text) => text === '伊利健康谷方向') &&
      hohhotBothWaysMainTexts.every((text) => !text.startsWith('开往')),
    hohhotBothWaysMainTexts,
  );
  check(
    '非呼和浩特样式仍保留「开往 X」（规则不外溢）',
    hohhotMainTexts(
      applyMetroWayfindingLocalStyle(mnBothWays!, METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID).project
        .layout,
    ).some((text) => text.startsWith('开往')),
  );
  // 「乘车」：英文 To Metro、位置在地铁标与线路编号之间。
  const singleHohhotStation: MetroWayfindingExampleStation = {
    name: '呼和浩特站',
    mn: 'ᠬᠥᠬᠡᠬᠣᠲᠠ ᠶᠢᠨ ᠭᠠᠯᠲᠤ ᠲᠡᠷᠭᠡᠨ ᠤ ᠥᠷᠲᠡᠭᠡ',
    lines: [
      {
        id: 'HH2',
        name: '2号线',
        secondaryName: 'Line 2',
        color: '#0367A5',
        terminalStations: [{ name: '塔利东路', mn: 'ᠲᠠᠪᠤᠨ ᠲᠣᠯᠣᠭᠠᠢ' }],
      },
    ],
    exits: [{ code: 'A', description: '车站前街' }],
  };
  const hohhotEntryExample = buildMetroWayfindingTemplateExamples(singleHohhotStation, 'HH2').find(
    (example) => example.source.remark === '进站线路标识',
  );
  const hohhotEntryElements = hohhotEntryExample
    ? allElements(
        applyMetroWayfindingLocalStyle(hohhotEntryExample, METRO_WAYFINDING_HOHHOT_STYLE_ID).project
          .layout,
      )
    : [];
  const hohhotEntryLabels = hohhotEntryElements.map((element) =>
    element.type === 'facility'
      ? `facility:${element.iconId}`
      : element.type === 'largeText'
        ? `largeText:${element.value}`
        : element.type === 'text'
          ? `text:${element.rows
              .filter((row) => row.kind === 'main')
              .map((row) =>
                row.kind === 'main' ? row.segments.map((segment) => segment.value).join('') : '',
              )
              .join('')}`
          : element.type,
  );
  const rideLabelIndex = hohhotEntryLabels.indexOf('text:乘车');
  const subwayLabelIndex = hohhotEntryLabels.indexOf('facility:subway');
  const entryBadgeIndex = hohhotEntryLabels.indexOf('largeText:2');
  check(
    '呼和浩特：乘车的英文 = To Metro，且排在地铁标与线路编号之间',
    subwayLabelIndex >= 0 &&
      rideLabelIndex > subwayLabelIndex &&
      entryBadgeIndex > rideLabelIndex &&
      hohhotEntryElements.some(
        (element) =>
          element.type === 'text' &&
          element.rows.some((row) => row.kind === 'secondary' && row.value === 'To Metro'),
      ),
    hohhotEntryLabels,
  );
  // 出口图标与相邻设施图标相连 → 略去出口图标，设施图标继承黄色。
  const pairedExitExample = mnExamples.find(
    (example) => example.source.remark === '出口、电梯与卫生间',
  );
  const pairedExitElements = pairedExitExample
    ? allElements(
        applyMetroWayfindingLocalStyle(pairedExitExample, METRO_WAYFINDING_HOHHOT_STYLE_ID).project
          .layout,
      )
    : [];
  check(
    '呼和浩特：出口图标与设施图标相连时略去出口图标，黄色过继给设施图标',
    pairedExitElements.length > 0 &&
      !pairedExitElements.some(
        (element) => element.type === 'facility' && element.iconId === 'exit',
      ) &&
      pairedExitElements.some(
        (element) =>
          element.type === 'facility' &&
          element.iconId === 'elevator' &&
          element.foregroundColor === METRO_WAYFINDING_HARBIN_ACCENT_COLOR,
      ),
    pairedExitElements.map((element) =>
      element.type === 'facility'
        ? `${element.iconId}:${element.foregroundColor ?? '-'}`
        : element.type,
    ),
  );

  // 北京经典示例集：去掉换乘相关模板与「站外线路标识」。
  const filteredExamples = examples.filter(isMetroWayfindingExampleAvailableForLocalStyle);
  check(
    '本地样式示例集：去掉换乘相关模板与「站外线路标识」',
    filteredExamples.every((example) => example.source.category !== 'transfer') &&
      filteredExamples.every(
        (example) =>
          !['站外线路标识', '线路号与双侧出口', '竖向线路与下楼'].includes(example.source.remark),
      ) &&
      examples.some((example) => example.source.category === 'transfer') &&
      examples.some((example) => example.source.remark === '站外线路标识') &&
      examples.some((example) => example.source.remark === '线路号与双侧出口') &&
      examples.some((example) => example.source.remark === '竖向线路与下楼'),
    filteredExamples.map((example) => example.source.remark),
  );
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 上海首轮样式（2026-12-01）：深青底 + 出口黄体系 + 线路色组合框 + 保留 subway / 15 方向箭头
// ---------------------------------------------------------------------------
{
  const shanghaiExitExample = examples.find((example) => example.source.remark === '出口方向');
  const shanghaiEntryExample = examples.find((example) => example.source.remark === '进站线路标识');
  const shanghaiBothWaysExample = examples.find(
    (example) => example.source.remark === '双向线路标识',
  );
  check(
    '上海：画布底色 = 深青近似 #04303F',
    Boolean(shanghaiExitExample) &&
      applyMetroWayfindingLocalStyle(shanghaiExitExample!, METRO_WAYFINDING_SHANGHAI_STYLE_ID)
        .project.layout.backgroundColor === METRO_WAYFINDING_SHANGHAI_BACKGROUND,
  );
  if (shanghaiExitExample) {
    const layout = applyMetroWayfindingLocalStyle(
      shanghaiExitExample,
      METRO_WAYFINDING_SHANGHAI_STYLE_ID,
    ).project.layout;
    const elements = allElements(layout);
    const exitFacility = elements.find(
      (element) => element.type === 'facility' && element.iconId === 'exit',
    );
    check(
      '上海：出口用普通出口图标（不是北京经典绿色字标 exit-classic）',
      Boolean(exitFacility) &&
        exitFacility!.type === 'facility' &&
        exitFacility!.frameShape === 'none' &&
        !elements.some(
          (element) => element.type === 'facility' && element.iconId === 'exit-classic',
        ),
    );
    check(
      '上海：出口图标 / 出口文字 / 出口侧箭头统一出口黄 #F4CD20',
      Boolean(exitFacility) &&
        exitFacility!.type === 'facility' &&
        exitFacility!.foregroundColor === METRO_WAYFINDING_SHANGHAI_EXIT_ACCENT &&
        elements.some(
          (element) =>
            isMetroWayfindingExitOnlyTextElement(element) &&
            element.type === 'text' &&
            element.foregroundColor === METRO_WAYFINDING_SHANGHAI_EXIT_ACCENT,
        ) &&
        elements.some(
          (element) =>
            element.type === 'arrow' &&
            element.foregroundColor === METRO_WAYFINDING_SHANGHAI_EXIT_ACCENT,
        ),
    );
    check(
      '上海：箭头保留 15 方向（不切北京经典 8 方向）',
      elements
        .filter((element) => element.type === 'arrow')
        .every((element) => element.type === 'arrow' && element.style !== 'classic'),
    );
    check(
      '上海：出口图标缩放收到 0.8（用户反馈原 0.9 偏大）',
      exitFacility?.type === 'facility' &&
        exitFacility.scale === METRO_WAYFINDING_SHANGHAI_EXIT_SCALE &&
        METRO_WAYFINDING_SHANGHAI_EXIT_SCALE === 0.8,
    );
    check(
      '上海：出口编号大文本不带框（用户反馈）',
      elements
        .filter((element) => element.type === 'largeText')
        .every((element) => element.type === 'largeText' && element.frameShape === 'none'),
      elements
        .filter((element) => element.type === 'largeText')
        .map((element) => (element.type === 'largeText' ? element.frameShape : '')),
    );
  }
  if (shanghaiEntryExample && shanghaiBothWaysExample) {
    const entryLayout = applyMetroWayfindingLocalStyle(
      shanghaiEntryExample,
      METRO_WAYFINDING_SHANGHAI_STYLE_ID,
    ).project.layout;
    const entryElements = allElements(entryLayout);
    check(
      '上海：入口牌保留白前景（不套出口黄）',
      entryElements
        .filter((element) => 'foregroundColor' in element && element.foregroundColor)
        .every((element) => element.foregroundColor !== METRO_WAYFINDING_SHANGHAI_EXIT_ACCENT),
    );
    check(
      '上海：地铁图标保留 subway（不换北京经典车头标 train-head）',
      entryElements.some((element) => element.type === 'facility' && element.iconId === 'subway') &&
        !entryElements.some(
          (element) => element.type === 'facility' && element.iconId === 'train-head',
        ),
    );
    const bothLayout = applyMetroWayfindingLocalStyle(
      shanghaiBothWaysExample,
      METRO_WAYFINDING_SHANGHAI_STYLE_ID,
    ).project.layout;
    const bothElements = allElements(bothLayout);
    check(
      '上海：双向牌不套出口黄、subway 保留、无车头标',
      bothElements
        .filter((element) => 'foregroundColor' in element && element.foregroundColor)
        .every((element) => element.foregroundColor !== METRO_WAYFINDING_SHANGHAI_EXIT_ACCENT) &&
        bothElements.some(
          (element) => element.type === 'facility' && element.iconId === 'subway',
        ) &&
        !bothElements.some(
          (element) => element.type === 'facility' && element.iconId === 'train-head',
        ),
    );
  }
  // 单线路站：入口模板带「乘车」，用来验证上海拆框线路标 + 不写乘车。
  {
    const singleLineStation: MetroWayfindingExampleStation = {
      name: '上海火车站',
      lines: [
        {
          id: 'SH1',
          name: '1号线',
          secondaryName: 'Line 1',
          color: '#E3002B',
          terminalStations: [{ name: '富锦路' }, { name: '莘庄' }],
        },
      ],
      exits: [{ code: '1', description: '南广场 路东' }],
    };
    const singleLineExamples = buildMetroWayfindingTemplateExamples(singleLineStation, 'SH1');
    const singleEntry = singleLineExamples.find(
      (example) => example.source.remark === '进站线路标识',
    );
    const singleEntryLayout =
      singleEntry &&
      applyMetroWayfindingLocalStyle(singleEntry, METRO_WAYFINDING_SHANGHAI_STYLE_ID).project
        .layout;
    check(
      '上海：线路标改成哈尔滨式拆框（方框宽高比 0.7 + 号线文字，不再用组合框）',
      Boolean(singleEntryLayout) &&
        allElements(singleEntryLayout!).filter(
          (element) => element.type === 'combination' && element.frameFillMode === 'color',
        ).length === 0 &&
        allElements(singleEntryLayout!).filter(
          (element) =>
            element.type === 'largeText' &&
            element.frameFillMode === 'color' &&
            element.frameAspectRatio === 0.7 &&
            element.frameDynamicWidth === false &&
            element.frameStroke === true,
        ).length > 0 &&
        collectMetroWayfindingTexts(singleEntryLayout!).some((text) => text.includes('号线')) &&
        METRO_WAYFINDING_SHANGHAI_LINE_BOX_ASPECT_RATIO === 0.7,
    );
    check(
      '上海：入口牌不写「乘车」文字（用户反馈）',
      Boolean(singleEntryLayout) &&
        !collectMetroWayfindingTexts(singleEntryLayout!).some((text) => {
          const compact = text.replace(/\s+/gu, '');
          return compact === '乘车' || compact === 'ToSubway';
        }),
      singleEntryLayout ? collectMetroWayfindingTexts(singleEntryLayout) : [],
    );
  }
}

// ---------------------------------------------------------------------------
// 香港首轮样式（2026-12-01）：繁体 + 英文、线名代替编号、绿色出口字标近似
// ---------------------------------------------------------------------------
{
  const hongkongStation: MetroWayfindingExampleStation = {
    name: '金鐘',
    secondaryName: 'Admiralty',
    nodeId: 'ADM',
    lines: [
      {
        id: 'TWL',
        name: '荃灣綫',
        secondaryName: 'Tsuen Wan Line',
        color: '#E60012',
        terminalStations: [
          { id: 'CEN', name: '中環', secondaryName: 'Central' },
          { id: 'TSW', name: '荃灣', secondaryName: 'Tsuen Wan' },
        ],
      },
    ],
    // 站台编号来自港铁实时班次 API（终点站代码 → 站台号）。
    platformByTerminalId: { CEN: '2', TSW: '1' },
    exits: [{ code: 'A', description: '金鐘道 路北' }],
  };
  const hongkongExamples = buildMetroWayfindingTemplateExamples(hongkongStation, 'TWL');
  const entry = hongkongExamples.find((example) => example.source.remark === '进站线路标识');
  const exit = hongkongExamples.find((example) => example.source.remark === '出口方向');
  const bothWays = hongkongExamples.find((example) => example.source.remark === '双向线路标识');
  const styledEntry = entry
    ? applyMetroWayfindingLocalStyle(entry, METRO_WAYFINDING_HONGKONG_STYLE_ID)
    : undefined;
  const styledExit = exit
    ? applyMetroWayfindingLocalStyle(exit, METRO_WAYFINDING_HONGKONG_STYLE_ID)
    : undefined;
  check(
    '香港：画布底色先按中性深灰 #262626（公开资料未确认，等实拍）',
    Boolean(styledExit) &&
      styledExit!.project.layout.backgroundColor === METRO_WAYFINDING_HONGKONG_BACKGROUND &&
      METRO_WAYFINDING_HONGKONG_BACKGROUND === '#262626',
  );
  if (styledEntry) {
    const elements = allElements(styledEntry.project.layout);
    const lineCombination = elements.find(
      (element) => element.type === 'combination' && element.frameFillMode === 'color',
    );
    check(
      '香港：线名文本用组合框括起来（荃灣綫 / Tsuen Wan Line，线色填充 + 白描边）',
      Boolean(lineCombination) &&
        lineCombination!.type === 'combination' &&
        lineCombination!.frameFillColor === '#E60012' &&
        lineCombination!.frameStroke === true &&
        lineCombination!.children.some(
          (child) =>
            child.type === 'text' &&
            child.fontFamily === 'chill-jinshu-song' &&
            child.rows.some(
              (row) =>
                row.kind === 'main' &&
                row.segments.some((segment) => segment.value.includes('荃灣綫')),
            ),
        ) &&
        !textElementsWithLineSegments(styledEntry.project.layout).length,
    );
    check(
      '香港：站名 / 线名文字用仓库打包的扁平宋体近似港铁宋体（用户指定）',
      elements
        .filter((element) => element.type === 'text')
        .every((element) => element.type === 'text' && element.fontFamily === 'chill-jinshu-song'),
    );
    check(
      '香港：模板文案转繁体（乘车 → 乘車）',
      elements.some(
        (element) =>
          element.type === 'text' &&
          element.rows.some(
            (row) =>
              row.kind === 'main' && row.segments.some((segment) => segment.value === '乘車'),
          ),
      ) && !collectMetroWayfindingTexts(styledEntry.project.layout).includes('乘车'),
    );
    check(
      '香港：地铁标改为车头标（用户指定）',
      elements.some((element) => element.type === 'facility' && element.iconId === 'train-head') &&
        !elements.some((element) => element.type === 'facility' && element.iconId === 'subway'),
    );
    check(
      '香港：用「正定」8 方向箭头（用户指定）',
      elements
        .filter((element) => element.type === 'arrow')
        .every((element) => element.type === 'arrow' && element.style === 'classic'),
    );
  }
  if (styledExit) {
    const elements = allElements(styledExit.project.layout);
    const exitPlate = elements.find(
      (element) => element.type === 'facility' && element.iconId === 'exit-classic',
    );
    check(
      '香港：出口用绿色字标近似（#00944F / 自带 EXIT，正片「出」字与灯箱版式未还原）',
      Boolean(exitPlate) &&
        exitPlate!.type === 'facility' &&
        exitPlate!.backgroundColor === METRO_WAYFINDING_HONGKONG_EXIT_GREEN &&
        !elements.some((element) => isMetroWayfindingExitOnlyTextElement(element)),
    );
  }
  if (bothWays) {
    const styledBothWays = applyMetroWayfindingLocalStyle(
      bothWays,
      METRO_WAYFINDING_HONGKONG_STYLE_ID,
    );
    check(
      '香港：双向牌开往侧改圆形大文本，写数据源给出的站台编号（中環侧 2 / 荃灣侧 1）',
      (() => {
        const elements = allElements(styledBothWays.project.layout);
        const circles = elements.filter(
          (element) => element.type === 'largeText' && element.frameShape === 'circle',
        );
        return (
          circles.length === 2 &&
          circles[0]?.type === 'largeText' &&
          circles[0].value === '2' &&
          circles[1]?.type === 'largeText' &&
          circles[1].value === '1' &&
          !elements.some((element) => element.type === 'facility' && element.iconId === 'subway') &&
          !elements.some(
            (element) => element.type === 'facility' && element.iconId === 'train-head',
          ) &&
          collectMetroWayfindingTexts(styledBothWays.project.layout).some((text) =>
            text.includes('開往'),
          )
        );
      })(),
    );
  }
}

// ---------------------------------------------------------------------------
// 南京首轮样式（2026-12-01）：B 级实拍近似（深色牌带 + 线路色方块数字）
// ---------------------------------------------------------------------------
check(
  '香港：站台编号解析（港铁实时班次 API：终点站代码 → 站台号）',
  JSON.stringify(
    parseMtrSchedulePlatformNumbers(
      {
        data: {
          'TWL-CEN': {
            UP: [{ dest: 'TSW', plat: '1', time: '2026-12-01 12:30:00' }],
            DOWN: [{ dest: 'CEN', plat: '2', time: '2026-12-01 12:31:00' }],
          },
        },
      },
      'TWL',
      'CEN',
    ),
  ) === JSON.stringify({ TSW: '1', CEN: '2' }),
);
{
  const nanjingContext = resolveMetroWayfindingCityStyleContext({
    transitSource: 'rmp',
    transitSourceOrigin: 'openmap',
    cityId: 'nanjing',
    cityName: '南京',
  });
  check(
    '南京：城市 → 专属本地样式 nanjing（默认选中）',
    nanjingContext.supportsLocalStyleRestore &&
      nanjingContext.defaultStyle === METRO_WAYFINDING_NANJING_STYLE_ID &&
      nanjingContext.usesFallbackDefaultStyle === false,
  );
  const nanjingStation: MetroWayfindingExampleStation = {
    name: '泰冯路',
    secondaryName: 'TAIFENG LU',
    lines: [
      {
        id: 'NJ3',
        name: '3号线',
        secondaryName: 'Line 3',
        color: '#009D41',
        terminalStations: [{ name: '林场' }, { name: '秣周东路' }],
      },
    ],
    exits: [{ code: '8', description: '泰冯路 路东' }],
  };
  const nanjingExamples = buildMetroWayfindingTemplateExamples(nanjingStation, 'NJ3');
  const entry = nanjingExamples.find((example) => example.source.remark === '进站线路标识');
  const exit = nanjingExamples.find((example) => example.source.remark === '出口方向');
  const styledEntry = entry
    ? applyMetroWayfindingLocalStyle(entry, METRO_WAYFINDING_NANJING_STYLE_ID)
    : undefined;
  const styledExit = exit
    ? applyMetroWayfindingLocalStyle(exit, METRO_WAYFINDING_NANJING_STYLE_ID)
    : undefined;
  check(
    '南京：画布底色 = 北京经典深蓝 #092F52（用户指定）',
    Boolean(styledExit) &&
      styledExit!.project.layout.backgroundColor === METRO_WAYFINDING_NANJING_BACKGROUND &&
      METRO_WAYFINDING_NANJING_BACKGROUND === '#092F52',
  );
  if (styledEntry) {
    const elements = allElements(styledEntry.project.layout);
    const lineBoxes = elements.filter(
      (element) =>
        element.type === 'largeText' &&
        element.frameFillMode === 'color' &&
        element.frameAspectRatio === METRO_WAYFINDING_NANJING_LINE_BOX_ASPECT_RATIO &&
        element.frameDynamicWidth === false &&
        element.frameStroke === true,
    );
    check(
      '南京：线路编号大文本宽高比 0.6（用户指定）+ 号线文字',
      lineBoxes.length > 0 &&
        METRO_WAYFINDING_NANJING_LINE_BOX_ASPECT_RATIO === 0.6 &&
        !elements.some(
          (element) => element.type === 'combination' && element.frameFillMode === 'color',
        ) &&
        elements.some(
          (element) =>
            element.type === 'text' &&
            element.rows.some(
              (row) =>
                row.kind === 'main' &&
                row.segments.some((segment) => segment.value.includes('号线')),
            ),
        ),
      lineBoxes.length,
    );
    check(
      '南京：地铁标改为车头标 + 「正定」8 方向箭头（用户指定）',
      elements.some((element) => element.type === 'facility' && element.iconId === 'train-head') &&
        !elements.some((element) => element.type === 'facility' && element.iconId === 'subway') &&
        elements
          .filter((element) => element.type === 'arrow')
          .every((element) => element.type === 'arrow' && element.style === 'classic'),
    );
  }
  if (styledExit) {
    const elements = allElements(styledExit.project.layout);
    check(
      '南京：出口牌代际冲突未核实，先保留北京经典绿色出口字标（不臆造深色牌带）',
      elements.some((element) => element.type === 'facility' && element.iconId === 'exit-classic'),
    );
  }
}

// ---------------------------------------------------------------------------
// 福州本地样式（2026-12-01 首轮注册，2026-12-02 升级为「完善中」）：整体更像北京样式 + 无编号线路用线名
// ---------------------------------------------------------------------------
{
  const fuzhouContext = resolveMetroWayfindingCityStyleContext({
    transitSource: 'rmp',
    transitSourceOrigin: 'openmap',
    cityId: 'fuzhou',
    cityName: '福州',
  });
  check(
    '福州：城市 → 专属样式 fuzhou，已升级为「完善中」并纳入机器人随机物料',
    fuzhouContext.supportsLocalStyleRestore &&
      fuzhouContext.defaultStyle === METRO_WAYFINDING_FUZHOU_STYLE_ID &&
      fuzhouContext.usesFallbackDefaultStyle === false &&
      supportsMetroWayfindingCityRobotMaterial('fuzhou') &&
      resolveMetroWayfindingCityStyleReadiness('fuzhou') === 'implemented',
  );
  const fuzhouStation: MetroWayfindingExampleStation = {
    name: '南门兜',
    lines: [
      {
        id: 'FZ1',
        name: '1号线',
        secondaryName: 'Line 1',
        color: '#D7000F',
        terminalStations: [{ name: '象峰' }, { name: '三江口' }],
      },
    ],
    exits: [{ code: 'A', description: '古田路 路北' }],
  };
  const fuzhouExamples = buildMetroWayfindingTemplateExamples(fuzhouStation, 'FZ1');
  const fuzhouEntry = fuzhouExamples.find((example) => example.source.remark === '进站线路标识');
  const styledFuzhouEntry = fuzhouEntry
    ? applyMetroWayfindingLocalStyle(fuzhouEntry, METRO_WAYFINDING_FUZHOU_STYLE_ID)
    : undefined;
  check(
    '福州：画布沿用北京经典深蓝 #092F52（整体更像北京样式）',
    Boolean(styledFuzhouEntry) && styledFuzhouEntry!.project.layout.backgroundColor === '#092F52',
  );
  if (styledFuzhouEntry) {
    const elements = allElements(styledFuzhouEntry.project.layout);
    check(
      '福州：编号线路按北京样式（车头标 + 正定箭头），单线路乘车牌省略线路标',
      elements.some((element) => element.type === 'facility' && element.iconId === 'train-head') &&
        elements
          .filter((element) => element.type === 'arrow')
          .every((element) => element.type === 'arrow' && element.style === 'classic') &&
        combinationBadges(styledFuzhouEntry!.project.layout).length === 0,
    );
  }
  const fuzhouNamedStation: MetroWayfindingExampleStation = {
    name: '福州火车站',
    lines: [
      {
        id: 'FZF1',
        name: '滨海快线',
        secondaryName: 'Binhai Express',
        color: '#18958D',
        terminalStations: [{ name: '福州火车站' }, { name: '长乐机场' }],
      },
    ],
    exits: [{ code: 'A', description: '站前路 路南' }],
  };
  const namedExamples = buildMetroWayfindingTemplateExamples(fuzhouNamedStation, 'FZF1');
  const namedEntry = namedExamples.find((example) => example.source.remark === '进站线路标识');
  const styledNamedEntry = namedEntry
    ? applyMetroWayfindingLocalStyle(namedEntry, METRO_WAYFINDING_FUZHOU_STYLE_ID)
    : undefined;
  check(
    '福州：滨海快线不把「滨」当编号；单线路乘车牌省略线路标（用户指定）',
    Boolean(styledNamedEntry) &&
      combinationBadges(styledNamedEntry!.project.layout).length === 0 &&
      collectMetroWayfindingTexts(styledNamedEntry!.project.layout).includes('乘车'),
  );
  // 北京：文字线路名（房山线等）的线路标同样装进组合框，不按编号处理。
  const beijingTextualStation: MetroWayfindingExampleStation = {
    name: '苏庄',
    lines: [
      {
        id: 'FS',
        name: '房山线',
        secondaryName: 'Fangshan Line',
        color: '#D86018',
        terminalStations: [
          { id: 'YCD', name: '阎村东' },
          { id: 'DGTN', name: '东管头南' },
        ],
      },
    ],
    exits: [{ code: 'A', description: '长虹西路 路北' }],
  };
  const beijingTextualExamples = buildMetroWayfindingTemplateExamples(beijingTextualStation, 'FS');
  const beijingTextualEntry = beijingTextualExamples.find(
    (example) => example.source.remark === '进站线路标识',
  );
  const styledBeijingTextualEntry = beijingTextualEntry
    ? applyMetroWayfindingLocalStyle(beijingTextualEntry, METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID)
    : undefined;
  check(
    '北京：文字线路名线路标装进组合框（房山线 / Fangshan Line），不出现「滨号线」式臆造编号',
    Boolean(styledBeijingTextualEntry) &&
      combinationBadges(styledBeijingTextualEntry!.project.layout).some(
        (badge) =>
          badge.frameFillColor === '#D86018' &&
          badge.children.some(
            (child) =>
              child.type === 'text' &&
              child.rows.some(
                (row) =>
                  row.kind === 'main' &&
                  row.segments.some((segment) => segment.value.includes('房山线')),
              ),
          ),
      ) &&
      !collectMetroWayfindingTexts(styledBeijingTextualEntry!.project.layout).some((text) =>
        text.includes('号线'),
      ),
  );
}

// 需求 4（2026-12-01）：区分进出站语义的样式，在出站类拆一块「无障碍电梯（出站）」牌
// ---------------------------------------------------------------------------
{
  const base = buildMetroWayfindingTemplateExamples(beijingStation, 'BJ2');
  const entryAccessibleElevator = base.find(
    (example) => example.source.category === 'entry' && example.source.remark === '无障碍电梯',
  );
  check('需求4：基准模板库含入口类「无障碍电梯」', Boolean(entryAccessibleElevator));
  check(
    '需求4：样式区分进出站语义的判定 = 哈尔滨 / 呼和浩特',
    doesMetroWayfindingLocalStyleDistinguishExitSemantics(METRO_WAYFINDING_HARBIN_STYLE_ID) &&
      doesMetroWayfindingLocalStyleDistinguishExitSemantics(METRO_WAYFINDING_HOHHOT_STYLE_ID) &&
      !doesMetroWayfindingLocalStyleDistinguishExitSemantics(
        METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID,
      ) &&
      !doesMetroWayfindingLocalStyleDistinguishExitSemantics(METRO_WAYFINDING_DALIAN_STYLE_ID),
  );
  for (const style of [METRO_WAYFINDING_HARBIN_STYLE_ID, METRO_WAYFINDING_HOHHOT_STYLE_ID]) {
    const styled = applyMetroWayfindingLocalStyleToExamples(base, style);
    const exitElevator = styled.find(
      (example) =>
        example.source.category === 'exit' &&
        example.source.remark === METRO_WAYFINDING_EXIT_SEMANTICS_ACCESSIBLE_ELEVATOR_REMARK,
    );
    check(`需求4：${style} 拆出「无障碍电梯（出站）」且归入出站类`, Boolean(exitElevator));
    check(
      `需求4：${style} 入口类「无障碍电梯」仍保留（拆而不是搬）`,
      styled.some(
        (example) => example.source.category === 'entry' && example.source.remark === '无障碍电梯',
      ),
    );
    if (exitElevator) {
      const elements = allElements(exitElevator.project.layout);
      const colored = elements.filter(
        (element) =>
          element.type === 'arrow' || element.type === 'facility' || element.type === 'text',
      );
      check(
        `需求4：${style} 出站语义整牌用强调黄 ${METRO_WAYFINDING_HARBIN_ACCENT_COLOR}`,
        colored.length > 0 &&
          colored.every(
            (element) =>
              'foregroundColor' in element &&
              element.foregroundColor === METRO_WAYFINDING_HARBIN_ACCENT_COLOR,
          ),
        colored.map((element) => ('foregroundColor' in element ? element.foregroundColor : '')),
      );
      check(
        `需求4：${style} 出站牌可序列化往返`,
        serializeMetroWayfindingLayout(exitElevator.project.layout).length > 0,
      );
    }
  }
  for (const style of [
    METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID,
    METRO_WAYFINDING_DALIAN_STYLE_ID,
  ]) {
    const styled = applyMetroWayfindingLocalStyleToExamples(base, style);
    check(
      `需求4：${style} 不区分进出站语义 → 不拆出站牌`,
      !styled.some(
        (example) =>
          example.source.remark === METRO_WAYFINDING_EXIT_SEMANTICS_ACCESSIBLE_ELEVATOR_REMARK,
      ) && styled.length === base.length,
    );
  }
}

// 需求 1 / 需求 4 的 UI 接线：模板库必须在城市切换时重置样式选择，并走列表级本地样式变换。
{
  const editorSource = readFileSync(
    new URL('../../apps/web/components/metro-wayfinding-editor.tsx', import.meta.url),
    'utf8',
  );
  check(
    '需求1：模板库样式选择器随城市切换重置为「本地样式」',
    editorSource.includes('resolveMetroWayfindingDefaultStyleSelection') &&
      editorSource.includes('cityStyleKey'),
  );
  check(
    '需求4：模板库走列表级本地样式变换（出站语义牌能被分类过滤统计到）',
    editorSource.includes('applyMetroWayfindingLocalStyleToExamples') &&
      editorSource.includes('styledAvailableExamples'),
  );
  const botMaterialSource = readFileSync(
    new URL('../../apps/web/lib/qq-bot-material.ts', import.meta.url),
    'utf8',
  );
  check(
    '需求4：机器人随机物料同样走列表级本地样式变换',
    botMaterialSource.includes('applyMetroWayfindingLocalStyleToExamples('),
  );
}

// 本地样式是近似还原：模板库说明与选中 / 套用时的提示都必须三语齐全、明确写「折损」。
{
  const locales = ['zh-CN', 'zh-Hant', 'en'] as const;
  const lossWords: Record<(typeof locales)[number], string> = {
    'zh-CN': '折损',
    'zh-Hant': '折損',
    en: 'fidelity',
  };
  const fallbackWords: Record<(typeof locales)[number], string> = {
    'zh-CN': '北京',
    'zh-Hant': '北京',
    en: 'Beijing',
  };
  for (const locale of locales) {
    const catalog = commonCatalogs[locale];
    const hint = catalog['metroWayfindingEditor.examples.localStyleLossHint'];
    const note = catalog['metroWayfindingEditor.examples.localStyleNote'];
    const fallbackNote = catalog['metroWayfindingEditor.examples.localStyleFallbackNote'];
    check(
      `i18n：${locale} 本地样式折损提示存在且写明折损`,
      typeof hint === 'string' && hint.includes(lossWords[locale]),
      hint,
    );
    check(
      `i18n：${locale} 模板库本地样式说明写明折损`,
      typeof note === 'string' && note.includes(lossWords[locale]),
      note,
    );
    check(
      `i18n：${locale} 北京经典兜底说明存在`,
      typeof fallbackNote === 'string' && fallbackNote.includes(fallbackWords[locale]),
      fallbackNote,
    );
  }
}

// 箭头样式的展示名：不再用「新版 / 旧版」，改为「非正定 / 正定」（2026-12-01 用户指定）。
{
  const arrowLocales = ['zh-CN', 'zh-Hant', 'en'] as const;
  const legacyWords = ['新版', '旧版', '新版', '舊版', 'New', 'Old'];
  const modernLabels = arrowLocales.map(
    (locale) => commonCatalogs[locale]['metroWayfindingEditor.arrowStyle.modern'],
  );
  const classicLabels = arrowLocales.map(
    (locale) => commonCatalogs[locale]['metroWayfindingEditor.arrowStyle.classic'],
  );
  check(
    '箭头样式展示名不再用「新版 / 旧版」（三语）',
    modernLabels.every((label) => !legacyWords.some((word) => label.includes(word))) &&
      classicLabels.every((label) => !legacyWords.some((word) => label.includes(word))),
    { modernLabels, classicLabels },
  );
  check(
    '箭头样式展示名 = 非正定 / 正定（三语）',
    modernLabels[0] === '非正定' &&
      modernLabels[1] === '非正定' &&
      modernLabels[2] === 'Non-standard' &&
      classicLabels[0] === '正定' &&
      classicLabels[1] === '正定' &&
      classicLabels[2] === 'Standard',
    { modernLabels, classicLabels },
  );
}

// 模板库「样式」下拉：已实现的本地样式都在列，顺序固定（本地样式 → 沈阳新版 → 沈阳旧版 → 其他）。
{
  const ids = METRO_WAYFINDING_LOCAL_STYLE_IDS;
  check(
    '样式下拉：已实现的本地样式齐全、顺序固定（北京经典 → 大连 → 长春 → 哈尔滨 → 呼和浩特）',
    ids[0] === METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID &&
      ids[1] === METRO_WAYFINDING_DALIAN_STYLE_ID &&
      ids[2] === METRO_WAYFINDING_CHANGCHUN_STYLE_ID &&
      ids[3] === METRO_WAYFINDING_HARBIN_STYLE_ID &&
      ids[4] === METRO_WAYFINDING_HOHHOT_STYLE_ID &&
      ids[5] === METRO_WAYFINDING_SHANGHAI_STYLE_ID &&
      ids[6] === METRO_WAYFINDING_HONGKONG_STYLE_ID &&
      ids[7] === METRO_WAYFINDING_NANJING_STYLE_ID &&
      ids[8] === METRO_WAYFINDING_FUZHOU_STYLE_ID &&
      new Set(ids).size === ids.length,
    ids,
  );
  check(
    '样式下拉：本地样式 id 判定不误收沈阳标准 / 历史变体',
    ids.every((id) => isMetroWayfindingLocalStyleId(id)) &&
      !isMetroWayfindingLocalStyleId('shenyang-standard') &&
      !isMetroWayfindingLocalStyleId('modern') &&
      !isMetroWayfindingLocalStyleId('beijing-classic-shenyang-background'),
  );
  const styleLabelKeys = [
    'metroWayfindingEditor.examples.styleLocalWithCity',
    'metroWayfindingEditor.examples.styleBeijingClassic',
    'metroWayfindingEditor.examples.styleDalian',
    'metroWayfindingEditor.examples.styleChangchun',
    'metroWayfindingEditor.examples.styleHarbin',
    'metroWayfindingEditor.examples.styleHohhot',
    'metroWayfindingEditor.examples.styleShanghai',
    'metroWayfindingEditor.examples.styleHongkong',
    'metroWayfindingEditor.examples.styleNanjing',
    'metroWayfindingEditor.examples.styleFuzhou',
  ] as const;
  const styleLabelLocales = ['zh-CN', 'zh-Hant', 'en'] as const;
  const missingStyleLabels = styleLabelKeys.filter((key) =>
    styleLabelLocales.some((locale) => !commonCatalogs[locale][key]?.trim()),
  );
  check('样式下拉：每项都有三语标签', missingStyleLabels.length === 0, missingStyleLabels);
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
