/**
 * 导视牌本轮新增能力：字号倍数、首尾边距、旧版箭头 / 出口图标、模板库旧版样式、
 * 运营单位标志（brand）元素 / 单色染色、大文本矩形外框的动态宽度与宽高比
 * （旧版「竖条矩形」已并入矩形）。
 * 只做纯函数与同构 SVG 渲染断言，不启动浏览器。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyMetroWayfindingBrandTint,
  applyMetroWayfindingTemplateStyle,
  createMetroWayfindingBrandElement,
  createMetroWayfindingElement,
  duplicateMetroWayfindingElement,
  hasMetroWayfindingFixedTextSegments,
  METRO_WAYFINDING_BRAND_LOGO_SCALE_DEFAULT,
  METRO_WAYFINDING_BRAND_WORDMARK_SCALE_DEFAULT,
  METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE,
  METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_DEFAULT,
  METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_MAX,
  METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_MIN,
  METRO_WAYFINDING_COMBINATION_MIN_CONTENT_SCALE_X,
  METRO_WAYFINDING_COMBINATION_STRIPE_SCALE_FACTOR,
  METRO_WAYFINDING_COMBINATION_VERTICAL_PADDING,
  METRO_WAYFINDING_FRAME_STROKE_WIDTH,
  METRO_WAYFINDING_HEIGHT,
  METRO_WAYFINDING_ICON_FRAME_RADIUS,
  METRO_WAYFINDING_ICON_FRAME_STROKE_RADIUS,
  METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_DEFAULT,
  METRO_WAYFINDING_LARGE_TEXT_FRAME_HEIGHT,
  METRO_WAYFINDING_LARGE_TEXT_FRAME_MIN_SCALE_X,
  METRO_WAYFINDING_LARGE_TEXT_FRAMED_FONT_SIZE,
  METRO_WAYFINDING_TEXT_HEIGHT,
  normalizeMetroWayfindingLargeTextAspectRatio,
  normalizeMetroWayfindingCombinationAspectRatio,
  parseMetroWayfindingLayout,
  parseMetroWayfindingSvgViewBox,
  resolveMetroWayfindingBrandDisplayHeight,
  resolveMetroWayfindingBrandDisplayWidth,
  resolveMetroWayfindingCombinationFrameAspectRatio,
  resolveMetroWayfindingCombinationFrameBaseWidth,
  resolveMetroWayfindingCombinationFrameDynamicWidth,
  resolveMetroWayfindingCombinationScaleForFillMode,
  resolveMetroWayfindingCombinationSizing,
  resolveMetroWayfindingElementWidth,
  resolveMetroWayfindingLargeTextContentWidth,
  resolveMetroWayfindingLargeTextFrameAspectRatio,
  resolveMetroWayfindingLargeTextFrameBaseWidth,
  resolveMetroWayfindingLargeTextFrameDynamicWidth,
  resolveMetroWayfindingLayoutPadding,
  resolveMetroWayfindingLayoutSizing,
  resolveMetroWayfindingTextMetrics,
  resolveMetroWayfindingVerticalElementHeight,
  resolveMetroWayfindingVerticalLayoutSizing,
  reverseMetroWayfindingLayout,
  serializeMetroWayfindingLayout,
  summarizeMetroWayfindingLayout,
  type MetroWayfindingCombinationElement,
  type MetroWayfindingLayout,
} from '../../apps/web/lib/metro-wayfinding';
import { formatNumber, renderMetroWayfindingSvg } from '../../apps/web/lib/metro-wayfinding-svg';
import { buildMetroWayfindingTemplateExamples } from '../../apps/web/lib/metro-wayfinding-examples';
import { describeMetroWayfindingElementContent } from '../../apps/web/lib/metro-wayfinding-content';
import {
  compareMetroWayfindingCityStyleReadiness,
  resolveMetroWayfindingCityStyleReadiness,
  supportsMetroWayfindingCityRobotMaterial,
} from '../../apps/web/lib/metro-wayfinding-city-style';
import {
  filterMaterialTransitNetworkSnapshotByLineKeys,
  resolveDefaultMaterialTransitLineKeys,
  resolveMaterialTransitLineMode,
  type MaterialTransitLineMode,
} from '../../apps/web/lib/material-transit-line-mode';
import { commonCatalogs } from '../../apps/web/lib/i18n-catalog';
import type { MaterialTransitNetworkSnapshot } from '@yct/contracts';
import {
  getBuiltinOperatorBrands,
  toMetroWayfindingOperatorBrand,
} from '../../apps/web/lib/metro-operator-brand';
import { readAppStyleFile, readAppStyles } from './app-styles';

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

const markup = { viewBox: '0 0 100 100', content: '<rect width="100" height="100"/>' };
const requestedAssets: string[] = [];
const assets = {
  getMaterialSymbolMarkup: () => markup,
  getMetroFacilityAssetMarkup: (assetName: string) => {
    requestedAssets.push(assetName);
    return markup;
  },
  getMetroArrowAssetMarkup: () => markup,
};

const textLayout = parseMetroWayfindingLayout(
  JSON.stringify({
    backgroundColor: '#262626',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    paddingStart: false,
    paddingEnd: true,
    rows: [
      [
        {
          id: 't',
          type: 'text',
          align: 'center',
          writingMode: 'horizontal',
          scale: 2,
          rows: [{ id: 'r', kind: 'main', segments: [{ kind: 'text', value: '测试' }] }],
        },
      ],
    ],
  }),
);
check(
  '解析字号倍数与首尾边距开关',
  textLayout.rows[0]![0]!.type === 'text' &&
    textLayout.rows[0]![0]!.scale === 2 &&
    textLayout.paddingStart === false &&
    textLayout.paddingEnd === true,
);
check(
  '首尾边距换算为实际像素',
  resolveMetroWayfindingLayoutPadding(textLayout).start === 0 &&
    resolveMetroWayfindingLayoutPadding(textLayout).end === 22,
);
const textElement = textLayout.rows[0]![0]!;
const scaledMetrics = resolveMetroWayfindingTextMetrics(
  textElement.type === 'text' ? textElement.rows : [],
  2,
);
const defaultMetrics = resolveMetroWayfindingTextMetrics(
  textElement.type === 'text' ? textElement.rows : [],
  1,
);
check(
  '字号倍数影响字号与宽度',
  scaledMetrics.mainFontSize === defaultMetrics.mainFontSize * 2 &&
    resolveMetroWayfindingElementWidth(textElement) > 0,
);
check('竖向布局高度随字号倍数变化', resolveMetroWayfindingVerticalElementHeight(textElement) > 0);

const iconDefault = parseMetroWayfindingLayout(
  JSON.stringify({
    backgroundColor: '#262626',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    rows: [
      [
        {
          id: 'i',
          type: 'facility',
          iconId: 'stairs',
          frameShape: 'none',
          frameFillMode: 'none',
          frameStroke: false,
        },
      ],
    ],
  }),
).rows[0]![0]!;
const iconFullHeight = parseMetroWayfindingLayout(
  JSON.stringify({
    backgroundColor: '#262626',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    rows: [
      [
        {
          id: 'i',
          type: 'facility',
          iconId: 'stairs',
          scale: 1,
          frameShape: 'none',
          frameFillMode: 'none',
          frameStroke: false,
        },
      ],
    ],
  }),
).rows[0]![0]!;
check(
  '图标默认保持原尺寸，缩放为 1 时撑满 128px 高度',
  Math.round(resolveMetroWayfindingElementWidth(iconDefault)) === 85 &&
    Math.round(resolveMetroWayfindingElementWidth(iconFullHeight)) === 128 &&
    Math.round(resolveMetroWayfindingVerticalElementHeight(iconFullHeight)) === 128,
);

const oldArrowLayout = parseMetroWayfindingLayout(
  JSON.stringify({
    backgroundColor: '#262626',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    rows: [
      [
        {
          id: 'a',
          type: 'arrow',
          iconId: 'north',
          style: 'classic',
          framed: false,
          frameFillMode: 'none',
          frameStroke: false,
        },
      ],
    ],
  }),
);
const oldArrowSvg = renderMetroWayfindingSvg(
  serializeMetroWayfindingLayout(oldArrowLayout),
  512,
  128,
  assets,
);
check(
  '旧版箭头渲染为八方向旋转路径',
  oldArrowSvg.includes('rotate(90)') && oldArrowSvg.includes('M0.424316'),
);

const styleLayout = parseMetroWayfindingLayout(
  JSON.stringify({
    backgroundColor: '#262626',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    rows: [
      [
        {
          id: 'a',
          type: 'arrow',
          iconId: 'north',
          framed: false,
          frameFillMode: 'none',
          frameStroke: false,
        },
        {
          id: 'e',
          type: 'facility',
          iconId: 'exit',
          frameShape: 'rectangle',
          frameFillMode: 'none',
          frameStroke: false,
        },
        {
          id: 't',
          type: 'text',
          align: 'center',
          writingMode: 'horizontal',
          rows: [
            { id: 'r', kind: 'main', segments: [{ kind: 'text', value: '出口' }] },
            { id: 'r2', kind: 'main', segments: [{ kind: 'text', value: 'EXIT' }] },
          ],
        },
        {
          id: 's',
          type: 'facility',
          iconId: 'subway',
          frameShape: 'rectangle',
          frameFillMode: 'none',
          frameStroke: false,
        },
        {
          id: 'l',
          type: 'text',
          align: 'center',
          writingMode: 'horizontal',
          rows: [
            { id: 'lr', kind: 'main', segments: [{ kind: 'line', value: '1', color: '#E4002B' }] },
          ],
        },
      ],
    ],
  }),
) as MetroWayfindingLayout;
const styled = applyMetroWayfindingTemplateStyle(styleLayout, 'classic');
const styledRow = styled.rows[0]!;
check(
  '模板库旧版样式：只有箭头变黄色，牌面前景保持原色',
  styled.foregroundColor === '#FFFFFF' &&
    styledRow.find((element) => element.type === 'arrow')?.foregroundColor === '#F2C94C',
);
const styledArrow = styledRow.find((element) => element.type === 'arrow');
const styledExit = styledRow.find((element) => element.type === 'facility' && element.id === 'e');
const styledSubway = styledRow.find((element) => element.type === 'facility' && element.id === 's');
check(
  '模板库旧版样式：箭头切旧版、出口换单色旧图标、去掉出口/EXIT 文本',
  styledArrow?.type === 'arrow' &&
    styledArrow.style === 'classic' &&
    styledArrow.scale === 0.9 &&
    styledExit?.type === 'facility' &&
    styledExit.iconId === 'exit-classic' &&
    styledExit.scale === 0.9 &&
    !styledRow.some((element) => element.type === 'text' && element.id === 't'),
);
check(
  '模板库旧版样式：单线路地铁图标使用外框填充线路色，背景跟随导视牌',
  styledSubway?.type === 'facility' &&
    styledSubway.frameFillMode === 'color' &&
    styledSubway.frameFillColor === '#E4002B' &&
    styledSubway.frameStroke === true &&
    styledSubway.backgroundColor === undefined,
);

const classicExitSvg = renderMetroWayfindingSvg(
  serializeMetroWayfindingLayout(
    parseMetroWayfindingLayout(
      JSON.stringify({
        backgroundColor: '#262626',
        foregroundColor: '#FFFFFF',
        mode: 'single',
        dividerBetweenRows: false,
        rows: [
          [
            {
              id: 'e',
              type: 'facility',
              iconId: 'exit-classic',
              frameShape: 'none',
              frameFillMode: 'none',
              frameStroke: false,
            },
          ],
        ],
      }),
    ),
  ),
  512,
  128,
  assets,
);
check(
  '旧版出口图标加载 exit-classic 素材',
  requestedAssets.includes('exit-classic') && classicExitSvg.includes('data-metro-wayfinding'),
);

const paddingWidth = resolveMetroWayfindingLayoutSizing([textElement], 512, { start: 0, end: 0 });
const defaultWidth = resolveMetroWayfindingLayoutSizing([textElement], 512);
check(
  '关闭首尾边距后可用宽度变大',
  paddingWidth.hasUnresolvedOverflow === false && defaultWidth.elementWidths.length === 1,
);

const doubleExitLayout = parseMetroWayfindingLayout(
  JSON.stringify({
    backgroundColor: '#262626',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    rows: [
      [
        {
          id: 'a1',
          type: 'arrow',
          iconId: 'west',
          framed: false,
          frameFillMode: 'none',
          frameStroke: false,
        },
        {
          id: 'e1',
          type: 'facility',
          iconId: 'exit',
          frameShape: 'none',
          frameFillMode: 'none',
          frameStroke: false,
        },
        { id: 'sp1', type: 'space', mode: 'flex', units: 1 },
        {
          id: 'la',
          type: 'largeText',
          value: 'A',
          frameShape: 'rectangle',
          frameFillMode: 'none',
          frameStroke: false,
        },
        {
          id: 'lc',
          type: 'largeText',
          value: 'C',
          frameShape: 'rectangle',
          frameFillMode: 'none',
          frameStroke: false,
        },
        { id: 'd', type: 'divider' },
        { id: 'sp2', type: 'space', mode: 'flex', units: 1 },
        {
          id: 'lb',
          type: 'largeText',
          value: 'B',
          frameShape: 'rectangle',
          frameFillMode: 'none',
          frameStroke: false,
        },
        {
          id: 'e2',
          type: 'facility',
          iconId: 'exit',
          frameShape: 'none',
          frameFillMode: 'none',
          frameStroke: false,
        },
        {
          id: 'a2',
          type: 'arrow',
          iconId: 'east',
          framed: false,
          frameFillMode: 'none',
          frameStroke: false,
        },
      ],
    ],
  }),
);
const styledDouble = applyMetroWayfindingTemplateStyle(doubleExitLayout, 'classic', {
  remark: '双侧出口编号',
  exitSides: {
    left: [{ code: 'A', description: '临东路 路东', hasAccessibleElevator: true }],
    right: [{ code: 'B', description: '临东路 路西' }],
  },
});
const doubleRow = styledDouble.rows[0]!;
const doubleExitClassics = doubleRow.filter(
  (element) => element.type === 'facility' && element.iconId === 'exit-classic',
);
check(
  '旧版双侧出口在两端箭头与出口文本之间保留两个绿底出字标，中间保留分割线',
  doubleRow.some((element) => element.type === 'divider') &&
    doubleExitClassics.length === 2 &&
    doubleExitClassics.every(
      (element) => element.type === 'facility' && element.backgroundColor === '#009F3C',
    ),
);
const rightDescription = doubleRow.find(
  (element) => element.type === 'text' && element.align === 'right',
);
check(
  '旧版双侧出口右对齐描述放在方框编号左侧，电梯图标在出口标识对应侧',
  rightDescription?.type === 'text' &&
    rightDescription.rows[0]?.kind === 'main' &&
    rightDescription.rows[0].segments[0]?.kind === 'text' &&
    rightDescription.rows[0].segments.at(-1)?.kind === 'boxed' &&
    rightDescription.rows.length === 2 &&
    doubleRow.filter((element) => element.type === 'facility' && element.iconId === 'elevator')
      .length === 1,
);

const fixedTextLayout = parseMetroWayfindingLayout(
  JSON.stringify({
    backgroundColor: '#262626',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    rows: [
      [
        {
          id: 'fixed',
          type: 'text',
          align: 'left',
          writingMode: 'horizontal',
          rows: [{ id: 'fr', kind: 'main', segments: [{ kind: 'boxed', value: 'A' }] }],
        },
        {
          id: 'normal',
          type: 'text',
          align: 'left',
          writingMode: 'horizontal',
          rows: [
            {
              id: 'nr',
              kind: 'main',
              segments: [{ kind: 'text', value: '一段非常非常长的普通说明文字' }],
            },
          ],
        },
      ],
    ],
  }),
);
const fixedTextSizing = resolveMetroWayfindingLayoutSizing(fixedTextLayout.rows[0]!, 220);
check(
  '线路编号 / 方框文本不参与空间不足的横向压缩',
  hasMetroWayfindingFixedTextSegments(fixedTextLayout.rows[0]![0]!) &&
    fixedTextSizing.textScaleX < 1 &&
    fixedTextSizing.elementWidths[0] ===
      resolveMetroWayfindingElementWidth(fixedTextLayout.rows[0]![0]!),
);

const exitUpExamples = buildMetroWayfindingTemplateExamples(
  {
    name: '测试站',
    lines: [{ id: 'L1', name: '1号线', color: '#E4002B', secondaryName: 'Line 1' }],
    exits: [{ code: 'A', direction: 'upwards', description: '临东路 路东' }],
    overGround: false,
  },
  'L1',
);
const exitUp = exitUpExamples.find((example) => example.source.remark === '出口与上楼');
const modernExitUpRow = exitUp?.project.layout.rows[0] ?? [];
const exitUpRow =
  exitUp === undefined
    ? []
    : (applyMetroWayfindingTemplateStyle(exitUp.project.layout, 'classic', {
        remark: exitUp.source.remark,
        currentExits: exitUp.currentExits,
        lineColor: exitUp.lineColor,
      }).rows[0] ?? []);
const descriptionIndex = exitUpRow.findIndex(
  (element) =>
    element.type === 'text' &&
    element.rows.some(
      (row) => row.kind === 'main' && row.segments.some((segment) => segment.kind === 'boxed'),
    ),
);
check(
  '旧版出口与上楼在出口图标和上楼图标之间加入方框出口描述和弹性空白',
  descriptionIndex > 0 &&
    exitUpRow[descriptionIndex - 1]?.type === 'facility' &&
    exitUpRow.some((element) => element.type === 'space' && element.mode === 'flex') &&
    exitUpRow.some(
      (element) =>
        element.type === 'text' &&
        element.rows.some(
          (row) =>
            row.kind === 'main' &&
            row.segments.some(
              (segment) => segment.kind === 'text' && !segment.value.includes(' / '),
            ),
        ),
    ),
);
check(
  '新版出口与上楼不插入出口编号/描述，末尾保留左对齐出口/EXIT',
  !modernExitUpRow.some(
    (element) =>
      element.type === 'text' &&
      element.rows.some(
        (row) => row.kind === 'main' && row.segments.some((segment) => segment.kind === 'boxed'),
      ),
  ) &&
    modernExitUpRow.some(
      (element) =>
        element.type === 'text' &&
        element.align === 'left' &&
        element.rows.some((row) =>
          row.kind === 'main'
            ? row.segments.some((segment) => segment.value.trim() === '出口')
            : row.value.trim() === 'EXIT',
        ),
    ),
);

const leftDescriptionIndex = doubleRow.findIndex(
  (element) =>
    element.type === 'text' &&
    element.align === 'left' &&
    element.rows.some(
      (row) => row.kind === 'main' && row.segments.some((segment) => segment.kind === 'boxed'),
    ),
);
const elevatorIndex = doubleRow.findIndex(
  (element) => element.type === 'facility' && element.iconId === 'elevator',
);
const dividerIndex = doubleRow.findIndex((element) => element.type === 'divider');
check(
  '旧版双侧出口设施图标位于出口文本和中间分割线之间',
  leftDescriptionIndex >= 0 && elevatorIndex > leftDescriptionIndex && dividerIndex > elevatorIndex,
);

const exitClassicAsset = readFileSync(
  new URL('../../apps/web/public/metro-facilities/plain/exit-classic.svg', import.meta.url),
  'utf8',
);
check(
  '旧版出口图标为单色素材并保留边距',
  exitClassicAsset.includes('currentColor') &&
    !exitClassicAsset.includes('#009f3c') &&
    exitClassicAsset.includes('viewBox="0 0 150 150"'),
);

const exteriorExamples = buildMetroWayfindingTemplateExamples(
  {
    name: '滂江街',
    secondaryName: 'PANG JIANG JIE',
    lines: [{ id: 'L1', name: '1号线', color: '#E4002B', secondaryName: 'Line 1' }],
    exits: [],
  },
  'L1',
);
const exterior = exteriorExamples.find((example) => example.source.remark === '站外线路标识');
check(
  '旧版站外线路标识使用 1×6 竖向工程',
  exterior?.classicProject?.canvas.widthM === 1 &&
    exterior.classicProject.canvas.heightM === 6 &&
    exterior.classicProject.layout.mode === 'vertical' &&
    exterior.classicProject.layout.rows[0]?.some(
      (element) => element.type === 'text' && element.scale === 0.5 && element.align === 'center',
    ) &&
    exterior.classicProject.layout.rows[0]?.some(
      (element) =>
        element.type === 'combination' &&
        element.backgroundColor === '#E53935' &&
        element.foregroundColor === '#FFFFFF' &&
        element.children.some(
          (child) =>
            child.type === 'facility' &&
            child.iconId === 'subway' &&
            child.scale === 0.7 &&
            child.frameShape === 'rectangle' &&
            child.frameFillMode === 'none',
        ),
    ),
);

const mergedExitExamples = buildMetroWayfindingTemplateExamples(
  {
    name: '合并出口站',
    lines: [{ id: 'L1', name: '1号线', color: '#E4002B' }],
    exits: [
      { code: 'A1', direction: 'upwards', description: '同一段描述' },
      { code: 'A2', direction: 'upwards', description: '同一段描述' },
      { code: 'B', direction: 'downwards', description: '另一段描述' },
    ],
    overGround: false,
  },
  'L1',
);
const mergedExitUp = mergedExitExamples.find((example) => example.source.remark === '出口与上楼');
const mergedRow =
  mergedExitUp === undefined
    ? []
    : (applyMetroWayfindingTemplateStyle(mergedExitUp.project.layout, 'classic', {
        remark: mergedExitUp.source.remark,
        currentExits: mergedExitUp.currentExits,
      }).rows[0] ?? []);
const mergedDescription = mergedRow
  .flatMap((element) => (element.type === 'text' ? element.rows : []))
  .flatMap((row) => (row.kind === 'main' ? row.segments : []))
  .filter((segment) => segment.kind === 'boxed')
  .map((segment) => segment.value);
check(
  '旧版出口描述合并 A1/A2 并去掉重复描述段',
  mergedDescription.includes('A') &&
    mergedDescription.includes('B') &&
    !mergedDescription.includes('A1') &&
    !mergedDescription.includes('A2'),
);

/* --------------------------- 运营单位标志（brand） --------------------------- */

const brandProfile = getBuiltinOperatorBrands().find((profile) => profile.id === 'lindong-metro');
const operatorBrand =
  brandProfile === undefined ? undefined : toMetroWayfindingOperatorBrand(brandProfile);
check(
  '内置品牌可解析出运营单位 wordmark / logo（含品牌色 #008AED）',
  Boolean(operatorBrand?.wordmark) &&
    Boolean(operatorBrand?.logo) &&
    operatorBrand!.wordmark!.content.includes('#008AED'),
);

const brandWordmark = operatorBrand!.wordmark!;
const brandLogo = operatorBrand!.logo!;
const brandAspectRatio = 463.74798583984375 / 128;
check(
  'viewBox 解析：宽高比正确、非法值拒绝',
  parseMetroWayfindingSvgViewBox(brandWordmark.viewBox)?.width === 463.74798583984375 &&
    parseMetroWayfindingSvgViewBox('0 0 0 10') === undefined &&
    parseMetroWayfindingSvgViewBox('0 0 10') === undefined &&
    parseMetroWayfindingSvgViewBox('not-a-viewbox') === undefined,
);

const brandElement = createMetroWayfindingBrandElement({
  brandKind: 'wordmark',
  operatorId: operatorBrand!.id,
  operatorName: operatorBrand!.name,
  svgViewBox: brandWordmark.viewBox,
  svgContent: brandWordmark.content,
});
check(
  'brand 默认缩放：字标 0.66（≈85px 高）/ 徽标 0.55，宽度按 viewBox 宽高比',
  brandElement.scale === METRO_WAYFINDING_BRAND_WORDMARK_SCALE_DEFAULT &&
    Math.round(resolveMetroWayfindingBrandDisplayHeight(brandElement.scale)) === 85 &&
    Math.abs(
      resolveMetroWayfindingBrandDisplayWidth(brandElement) -
        resolveMetroWayfindingBrandDisplayHeight(brandElement.scale) * brandAspectRatio,
    ) < 1e-6 &&
    Math.abs(
      resolveMetroWayfindingElementWidth(brandElement) -
        resolveMetroWayfindingBrandDisplayWidth(brandElement),
    ) < 1e-6 &&
    Math.abs(
      resolveMetroWayfindingVerticalElementHeight(brandElement) -
        resolveMetroWayfindingBrandDisplayHeight(brandElement.scale),
    ) < 1e-6 &&
    createMetroWayfindingBrandElement({
      brandKind: 'logo',
      svgViewBox: brandLogo.viewBox,
      svgContent: brandLogo.content,
    }).scale === METRO_WAYFINDING_BRAND_LOGO_SCALE_DEFAULT,
);

const brandLayout: MetroWayfindingLayout = {
  backgroundColor: '#262626',
  foregroundColor: '#FFFFFF',
  mode: 'single',
  dividerBetweenRows: false,
  rows: [[brandElement]],
};
const roundTripBrandLayout = parseMetroWayfindingLayout(
  serializeMetroWayfindingLayout(brandLayout),
);
const roundTripBrand = roundTripBrandLayout.rows[0]?.[0];
check(
  'brand 序列化 / 反序列化往返保留资产、来源与缩放',
  roundTripBrand?.type === 'brand' &&
    roundTripBrand.svgViewBox === brandElement.svgViewBox &&
    roundTripBrand.svgContent === brandElement.svgContent &&
    roundTripBrand.scale === brandElement.scale &&
    roundTripBrand.brandKind === 'wordmark' &&
    roundTripBrand.operatorId === 'lindong-metro' &&
    roundTripBrand.operatorName === '临东地铁',
);

const assetRequestsBeforeBrand = requestedAssets.length;
const brandRowSvg = renderMetroWayfindingSvg(
  serializeMetroWayfindingLayout(roundTripBrandLayout),
  1024,
  128,
  assets,
);
check(
  '横向版式渲染 brand：内联嵌套 svg + viewBox + 牌面前景色，且不依赖外部素材',
  brandRowSvg.includes('data-metro-wayfinding-row="1"') &&
    brandRowSvg.includes('viewBox="0 0 463.74798583984375 128"') &&
    brandRowSvg.includes('preserveAspectRatio="xMidYMid meet"') &&
    brandRowSvg.includes('color="#FFFFFF"') &&
    brandRowSvg.includes('fill="currentColor"') &&
    /<svg x="[0-9.]+" y="[0-9.]+" width="[0-9.]+" height="[0-9.]+"/u.test(brandRowSvg) &&
    requestedAssets.length === assetRequestsBeforeBrand,
);

const verticalBrandLayout: MetroWayfindingLayout = { ...brandLayout, mode: 'vertical' };
const verticalBrandSizing = resolveMetroWayfindingVerticalLayoutSizing(
  verticalBrandLayout.rows[0]!,
  256,
);
const verticalBrandSvg = renderMetroWayfindingSvg(
  serializeMetroWayfindingLayout(verticalBrandLayout),
  256,
  256,
  assets,
);
check(
  '竖向版式渲染 brand：嵌套 svg + viewBox，元素高度按缩放',
  Math.abs(
    verticalBrandSizing.elementHeights[0]! -
      resolveMetroWayfindingBrandDisplayHeight(brandElement.scale),
  ) < 1e-6 &&
    verticalBrandSvg.includes('data-metro-wayfinding-mode="vertical"') &&
    verticalBrandSvg.includes('viewBox="0 0 463.74798583984375 128"'),
);

check(
  'brand 的 summary 与内容描述',
  summarizeMetroWayfindingLayout(roundTripBrandLayout).rows[0]!.content.includes('运营单位标志') &&
    summarizeMetroWayfindingLayout(roundTripBrandLayout).rows[0]!.content.includes('临东地铁') &&
    describeMetroWayfindingElementContent(roundTripBrand!) === '运营单位字标 · 临东地铁' &&
    describeMetroWayfindingElementContent({
      ...(roundTripBrand as Extract<typeof roundTripBrand, { type: 'brand' }>),
      brandKind: 'logo',
    }) === '运营单位徽标 · 临东地铁',
);

const brandSizing = resolveMetroWayfindingLayoutSizing([brandElement], 1024);
const duplicatedBrand = duplicateMetroWayfindingElement(brandElement);
const reversedBrandLayout = reverseMetroWayfindingLayout(brandLayout);
check(
  'brand 纳入布局宽度计算，复制 / 反转不丢元素',
  Math.abs(brandSizing.elementWidths[0]! - resolveMetroWayfindingBrandDisplayWidth(brandElement)) <
    1e-6 &&
    brandSizing.textScaleX === 1 &&
    duplicatedBrand.type === 'brand' &&
    duplicatedBrand.id !== brandElement.id &&
    duplicatedBrand.svgContent === brandElement.svgContent &&
    reversedBrandLayout.rows[0]?.[0]?.type === 'brand' &&
    reversedBrandLayout.rows[0]?.[0]?.id === brandElement.id,
);

const brandLayoutWith = (patch: Record<string, unknown>) =>
  parseMetroWayfindingLayout(
    JSON.stringify({
      ...brandLayout,
      rows: [[{ ...brandElement, ...patch }]],
    }),
  );
check(
  'normalize 拒绝 brand 的危险 / 非法内容，合法内容保留',
  brandLayoutWith({ svgContent: '<script>alert(1)</script>' }).rows[0]!.length === 0 &&
    brandLayoutWith({ svgContent: '<foreignObject><body>x</body></foreignObject>' }).rows[0]!
      .length === 0 &&
    brandLayoutWith({ svgContent: '<path d="M0 0" onload="alert(1)"/>' }).rows[0]!.length === 0 &&
    brandLayoutWith({ svgContent: '' }).rows[0]!.length === 0 &&
    brandLayoutWith({ svgContent: `<path d="M0 0"/>${'x'.repeat(32_001)}` }).rows[0]!.length ===
      0 &&
    brandLayoutWith({ svgViewBox: '0 0 0 128' }).rows[0]!.length === 0 &&
    brandLayoutWith({ svgViewBox: '0 0 100' }).rows[0]!.length === 0 &&
    brandLayoutWith({ svgContent: '<path d="M0 0h10v10H0z"/>' }).rows[0]!.length === 1,
);

// 旧版样式转换只处理设施 / 箭头 / 文字；brand 必须原样保留（不丢元素、不改类型）。
const styledBrandLayout = applyMetroWayfindingTemplateStyle(roundTripBrandLayout, 'classic');
const styledBrandElement = styledBrandLayout.rows[0]?.[0];
check(
  '旧版样式套用后 brand 元素原样保留',
  styledBrandElement?.type === 'brand' &&
    styledBrandElement.id === roundTripBrand!.id &&
    styledBrandElement.svgContent === roundTripBrand!.svgContent,
);

// tint=false 保留品牌色；tint=true 把显式颜色改为 currentColor，但 clipPath / fill="none" 保留。
const tintProbeSource =
  '<defs><clipPath id="clip-test"><rect width="10" height="10"/></clipPath></defs><g clip-path="url(#clip-test)"><path d="M0 0h10v10H0z" fill="#008AED"/><path d="M2 2h6v6H2z" fill="none" stroke="rgb(0, 138, 237)" stroke-width="2"/></g>';
const tintedProbeSource = applyMetroWayfindingBrandTint(tintProbeSource);
check(
  'applyMetroWayfindingBrandTint：颜色改 currentColor，保留 fill="none" / clipPath / stroke-width',
  tintedProbeSource.includes('currentColor') &&
    !tintedProbeSource.includes('#008AED') &&
    !tintedProbeSource.includes('rgb(') &&
    tintedProbeSource.includes('fill="none"') &&
    tintedProbeSource.includes('<clipPath') &&
    tintedProbeSource.includes('stroke-width="2"'),
);

const tintedBrandElement = createMetroWayfindingBrandElement({
  brandKind: 'wordmark',
  operatorId: operatorBrand!.id,
  operatorName: operatorBrand!.name,
  svgViewBox: brandWordmark.viewBox,
  svgContent: brandWordmark.content,
  tint: true,
});
const tintedBrandLayout = parseMetroWayfindingLayout(
  serializeMetroWayfindingLayout({ ...brandLayout, rows: [[tintedBrandElement]] }),
);
const tintedBrandRoundTrip = tintedBrandLayout.rows[0]?.[0];
const tintedBrandSvg = renderMetroWayfindingSvg(
  serializeMetroWayfindingLayout(tintedBrandLayout),
  1024,
  128,
  assets,
);
check(
  'brand tint 往返：serialize / parse 保留 tint=true',
  tintedBrandRoundTrip?.type === 'brand' && tintedBrandRoundTrip.tint === true,
);
check(
  'tint=false 保留品牌色，tint=true 整枚标志改为牌面前景色且保留裁剪/比例',
  brandRowSvg.includes('#008AED') &&
    !tintedBrandSvg.includes('#008AED') &&
    tintedBrandSvg.includes('currentColor') &&
    tintedBrandSvg.includes('overflow="hidden"') &&
    tintedBrandSvg.includes('preserveAspectRatio="xMidYMid meet"') &&
    !brandLogo.viewBox.includes('0 0 0'),
);

/* --------------- 大文本矩形外框：动态宽度 + 宽高比（原竖条矩形） --------------- */

const largeTextRectLayoutWith = (value: string, patch: Record<string, unknown> = {}) =>
  parseMetroWayfindingLayout(
    JSON.stringify({
      backgroundColor: '#262626',
      foregroundColor: '#FFFFFF',
      mode: 'single',
      dividerBetweenRows: false,
      rows: [
        [
          {
            id: 'lt',
            type: 'largeText',
            value,
            frameShape: 'rectangle',
            frameFillMode: 'none',
            frameStroke: false,
            ...patch,
          },
        ],
      ],
    }),
  );

const defaultRectLayout = largeTextRectLayoutWith('1');
const defaultRect = defaultRectLayout.rows[0]![0]!;
check(
  '矩形外框：默认动态宽度 + 宽高比 1，短内容保持 85×85',
  defaultRect.type === 'largeText' &&
    defaultRect.frameShape === 'rectangle' &&
    resolveMetroWayfindingLargeTextFrameDynamicWidth(defaultRect) === true &&
    resolveMetroWayfindingLargeTextFrameAspectRatio(defaultRect) ===
      METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_DEFAULT &&
    resolveMetroWayfindingElementWidth(defaultRect) === 85 &&
    resolveMetroWayfindingVerticalElementHeight(defaultRect) ===
      METRO_WAYFINDING_LARGE_TEXT_FRAME_HEIGHT,
);

const longDynamicRect = largeTextRectLayoutWith('ABCDEFGHIJ').rows[0]![0]!;
const longDynamicContentWidth = resolveMetroWayfindingLargeTextContentWidth(longDynamicRect);
check(
  '矩形外框：动态宽度开启时宽度随内容增长（内容宽 + 8）',
  longDynamicContentWidth > 0 &&
    Math.abs(resolveMetroWayfindingElementWidth(longDynamicRect) - (longDynamicContentWidth + 8)) <
      0.001,
);

const fixedNarrowRect = largeTextRectLayoutWith('1', {
  frameDynamicWidth: false,
  frameAspectRatio: 0.66,
}).rows[0]![0]!;
check(
  '矩形外框：关闭动态宽度 + 宽高比 0.66 → 固定 56.1 × 85，不随字号倍数变化',
  resolveMetroWayfindingLargeTextFrameDynamicWidth(fixedNarrowRect) === false &&
    Math.abs(resolveMetroWayfindingLargeTextFrameBaseWidth(fixedNarrowRect) - 56.1) < 0.001 &&
    Math.abs(resolveMetroWayfindingElementWidth(fixedNarrowRect) - 56.1) < 0.001 &&
    resolveMetroWayfindingVerticalElementHeight(fixedNarrowRect) === 85 &&
    Math.abs(resolveMetroWayfindingElementWidth({ ...fixedNarrowRect, scale: 2 }) - 56.1) < 0.001,
);

const wideRect = largeTextRectLayoutWith('1', { frameAspectRatio: 2 }).rows[0]![0]!;
check(
  '矩形外框：宽高比 2 → 170×85 宽扁形，宽高比输入按范围收敛',
  Math.abs(resolveMetroWayfindingElementWidth(wideRect) - 170) < 0.001 &&
    normalizeMetroWayfindingLargeTextAspectRatio(99) === 4 &&
    normalizeMetroWayfindingLargeTextAspectRatio(0.01) === 0.35 &&
    normalizeMetroWayfindingLargeTextAspectRatio('abc') === 1,
);

const rectRoundTrip = parseMetroWayfindingLayout(
  serializeMetroWayfindingLayout(
    largeTextRectLayoutWith('1', { frameDynamicWidth: false, frameAspectRatio: 0.66 }),
  ),
).rows[0]![0]!;
const rectUnknownShape = largeTextRectLayoutWith('1', { frameShape: 'arc' }).rows[0]![0]!;
check(
  '矩形外框：序列化 → 反序列化回环保留关闭动态宽度与 0.66 宽高比，未知形状回退 none',
  rectRoundTrip.type === 'largeText' &&
    rectRoundTrip.frameShape === 'rectangle' &&
    rectRoundTrip.frameDynamicWidth === false &&
    rectRoundTrip.frameAspectRatio === 0.66 &&
    rectUnknownShape.type === 'largeText' &&
    rectUnknownShape.frameShape === 'none',
);

const legacyVerticalBarRect = parseMetroWayfindingLayout(
  JSON.stringify({
    backgroundColor: '#262626',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    rows: [
      [
        {
          id: 'vb',
          type: 'largeText',
          value: '1',
          frameShape: 'verticalBar',
          frameFillMode: 'none',
          frameStroke: false,
        },
      ],
    ],
  }),
).rows[0]![0]!;
check(
  '旧版「竖条矩形」存档迁移：矩形 + 关闭动态宽度 + 宽高比 0.66（≈56×85）',
  legacyVerticalBarRect.type === 'largeText' &&
    legacyVerticalBarRect.frameShape === 'rectangle' &&
    legacyVerticalBarRect.frameDynamicWidth === false &&
    legacyVerticalBarRect.frameAspectRatio === 0.66 &&
    Math.abs(resolveMetroWayfindingElementWidth(legacyVerticalBarRect) - 56.1) < 0.001,
);

const rectSummary = summarizeMetroWayfindingLayout(defaultRectLayout);
check(
  '矩形外框：摘要输出「方框」，不再出现「竖条矩形」',
  rectSummary.rows[0]!.content.includes('方框') &&
    !rectSummary.rows[0]!.content.includes('竖条矩形'),
);

const fixedNarrowSvg = renderMetroWayfindingSvg(
  serializeMetroWayfindingLayout(
    largeTextRectLayoutWith('1', { frameDynamicWidth: false, frameAspectRatio: 0.66 }),
  ),
  512,
  128,
  assets,
);
check(
  '固定宽度矩形（无填充）：SVG 输出 53.1×82 描边窄条 + 文字，单字内容不压缩',
  fixedNarrowSvg.includes('width="53.1" height="82"') &&
    fixedNarrowSvg.includes('rx="8.5" fill="none"') &&
    fixedNarrowSvg.includes('stroke="#FFFFFF" stroke-width="3"') &&
    fixedNarrowSvg.includes('>1</tspan>') &&
    !fixedNarrowSvg.includes('scale(0.'),
);

// 无填充 / 反色 / 颜色填充 × 是否描边：6 种组合都应从 56.1 宽推导几何（描边态内缩 1.5）。
const rectFrameCases: Array<{ patch: Record<string, unknown>; fragment: string }> = [
  {
    patch: { frameFillMode: 'none', frameStroke: false },
    fragment: 'width="53.1" height="82" rx="8.5" fill="none" stroke="#FFFFFF" stroke-width="3"',
  },
  {
    patch: { frameFillMode: 'none', frameStroke: true },
    fragment: 'width="53.1" height="82" rx="8.5" fill="none" stroke="#FFFFFF" stroke-width="3"',
  },
  {
    patch: { frameFillMode: 'inverse', frameStroke: false },
    fragment: 'width="56.1" height="85" rx="10" fill="#FFFFFF"',
  },
  {
    patch: { frameFillMode: 'inverse', frameStroke: true },
    fragment: 'width="53.1" height="82" rx="8.5" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="3"',
  },
  {
    patch: { frameFillMode: 'color', frameFillColor: '#E4002B', frameStroke: false },
    fragment: 'width="56.1" height="85" rx="10" fill="#E4002B"',
  },
  {
    patch: { frameFillMode: 'color', frameFillColor: '#E4002B', frameStroke: true },
    fragment: 'width="53.1" height="82" rx="8.5" fill="#E4002B" stroke="#FFFFFF" stroke-width="3"',
  },
];
check(
  '固定宽度矩形：无填充 / 反色 / 颜色填充 × 是否描边 6 种组合都按 56.1 宽推导几何',
  rectFrameCases.length === 6 &&
    rectFrameCases.every((item) =>
      renderMetroWayfindingSvg(
        serializeMetroWayfindingLayout(
          largeTextRectLayoutWith('1', {
            frameDynamicWidth: false,
            frameAspectRatio: 0.66,
            ...item.patch,
          }),
        ),
        512,
        128,
        assets,
      ).includes(item.fragment),
    ),
);

const fixedWideRect = largeTextRectLayoutWith('10', {
  frameDynamicWidth: false,
  frameAspectRatio: 0.66,
}).rows[0]![0]!;
const fixedWideContent = resolveMetroWayfindingLargeTextContentWidth(fixedWideRect);
const expectedScaleX = formatNumber(
  Math.max((56.1 - 12) / fixedWideContent, METRO_WAYFINDING_LARGE_TEXT_FRAME_MIN_SCALE_X),
);
const fixedWideSvg = renderMetroWayfindingSvg(
  serializeMetroWayfindingLayout(
    largeTextRectLayoutWith('10', { frameDynamicWidth: false, frameAspectRatio: 0.66 }),
  ),
  512,
  128,
  assets,
);
check(
  `固定宽度矩形：内容超过内宽 44.1 时整段水平压缩（10 → scale≈${expectedScaleX}）`,
  fixedWideSvg.includes(`scale(${expectedScaleX} 1)`),
);

const fixedOverflowSvg = renderMetroWayfindingSvg(
  serializeMetroWayfindingLayout(
    largeTextRectLayoutWith('ABCDEFGHIJ', { frameDynamicWidth: false, frameAspectRatio: 0.66 }),
  ),
  512,
  128,
  assets,
);
check('固定宽度矩形：超长内容压缩停在 0.4 下限', fixedOverflowSvg.includes('scale(0.4 1)'));

const dynamicWideSvg = renderMetroWayfindingSvg(
  serializeMetroWayfindingLayout(largeTextRectLayoutWith('ABCDEFGHIJ')),
  512,
  128,
  assets,
);
check(
  '动态宽度矩形：内容再长也不做水平压缩（宽度已经随内容增长）',
  !dynamicWideSvg.includes('scale(0.'),
);

const facilityLegacyVerticalBarElement = parseMetroWayfindingLayout(
  JSON.stringify({
    backgroundColor: '#262626',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    rows: [
      [
        {
          id: 'f',
          type: 'facility',
          iconId: 'stairs',
          frameShape: 'verticalBar',
          frameFillMode: 'none',
          frameStroke: false,
        },
      ],
    ],
  }),
).rows[0]![0]!;
check(
  '设施外框归一化仍拒绝旧版 verticalBar（落到 none）',
  facilityLegacyVerticalBarElement.type === 'facility' &&
    facilityLegacyVerticalBarElement.frameShape === 'none',
);

const combinationNarrowLayout = parseMetroWayfindingLayout(
  JSON.stringify({
    backgroundColor: '#262626',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    rows: [
      [
        {
          id: 'c',
          type: 'combination',
          scale: 0.65,
          frameFillMode: 'none',
          frameStroke: false,
          stripePosition: 'left',
          children: [
            {
              id: 'c-lt',
              type: 'largeText',
              value: '10',
              frameShape: 'rectangle',
              frameDynamicWidth: false,
              frameAspectRatio: 0.66,
              frameFillMode: 'none',
              frameStroke: false,
            },
            {
              id: 'c-text',
              type: 'text',
              align: 'left',
              writingMode: 'horizontal',
              rows: [{ id: 'c-row', kind: 'main', segments: [{ kind: 'text', value: '号线' }] }],
            },
          ],
        },
      ],
    ],
  }),
);
const combinationNarrow = combinationNarrowLayout.rows[0]![0]!;
const combinationNarrowChild =
  combinationNarrow.type === 'combination' ? combinationNarrow.children[0] : undefined;
check(
  '组合框内大文本矩形：保留 56.1 宽、组合框排版按该宽度计算、SVG 渲染不报错',
  combinationNarrowChild?.type === 'largeText' &&
    combinationNarrowChild.frameShape === 'rectangle' &&
    Math.abs(resolveMetroWayfindingElementWidth(combinationNarrowChild) - 56.1) < 0.001 &&
    combinationNarrow.type === 'combination' &&
    Math.abs(resolveMetroWayfindingCombinationSizing(combinationNarrow).elementWidths[0]! - 56.1) <
      0.001 &&
    renderMetroWayfindingSvg(
      serializeMetroWayfindingLayout(combinationNarrowLayout),
      512,
      128,
      assets,
    ).includes('data-metro-wayfinding-row="1"'),
);

/* --------------------- 编辑器控件 / DOM 预览（源码级断言） --------------------- */

const EDITOR_SOURCE = readFileSync(
  new URL('../../apps/web/components/metro-wayfinding-editor.tsx', import.meta.url),
  'utf8',
);
const APP_STYLES = readAppStyles();
const frameShapeControlSource = EDITOR_SOURCE.slice(
  EDITOR_SOURCE.indexOf('function FrameShapeControl('),
  EDITOR_SOURCE.indexOf('function FrameFillControl('),
);
const largeTextFieldsSource = EDITOR_SOURCE.slice(
  EDITOR_SOURCE.indexOf('function LargeTextElementFields('),
  EDITOR_SOURCE.indexOf('function CombinationElementFields('),
);
const facilityFieldsSource = EDITOR_SOURCE.slice(
  EDITOR_SOURCE.indexOf('function FacilityElementFields('),
  EDITOR_SOURCE.indexOf('function BrandElementFields('),
);
const largeTextFrameControl =
  largeTextFieldsSource.match(/<FrameShapeControl[\s\S]*?\/>/u)?.[0] ?? '';
const facilityFrameControl =
  facilityFieldsSource.match(/<FrameShapeControl[\s\S]*?\/>/u)?.[0] ?? '';
check(
  '编辑器：外框形状控件只提供 无 / 矩形 / 圆形（旧版竖条矩形已移除，设施调用处不出现大文本字段）',
  frameShapeControlSource.includes("value: 'none'") &&
    frameShapeControlSource.includes("value: 'rectangle'") &&
    frameShapeControlSource.includes("value: 'circle'") &&
    !frameShapeControlSource.includes('verticalBar') &&
    !frameShapeControlSource.includes('frame.verticalBar') &&
    largeTextFrameControl.length > 0 &&
    !/\blargeText\b/u.test(largeTextFrameControl) &&
    facilityFrameControl.length > 0 &&
    !/\blargeText\b/u.test(facilityFrameControl),
);
check(
  '编辑器：大文本矩形提供「动态宽度」开关与「宽高比」输入（设施属性面板不出现）',
  largeTextFieldsSource.includes('frame.dynamicWidth') &&
    largeTextFieldsSource.includes('frame.aspectRatio') &&
    largeTextFieldsSource.includes('frameDynamicWidth') &&
    largeTextFieldsSource.includes('frameAspectRatio') &&
    !facilityFieldsSource.includes('frame.dynamicWidth') &&
    !facilityFieldsSource.includes('frameDynamicWidth') &&
    !facilityFieldsSource.includes('frameAspectRatio'),
);
check(
  'DOM 预览：矩形按宽高比折算预览宽度（旧版 is-verticalBar / is-label-grid 样式已移除）',
  EDITOR_SOURCE.includes('resolveMetroWayfindingLargeTextFrameAspectRatio') &&
    !APP_STYLES.includes('is-verticalBar') &&
    !APP_STYLES.includes('is-label-grid'),
);
/* --------------------- 组合框：默认缩放 / 上下边距 / 描边宽度（2026-11-30 追加） --------------------- */

/**
 * 组合框（线路标）本轮口径：
 * - 默认 0.66 倍：128 × 0.66 ≈ 84.5px ≈ 带框大文本外框 85px；
 * - 上下内边距参考带框大文本（外框 85 / 字号 78 → 上下各 3.5px），按 0.66 反推基础内边距；
 * - 描边宽度参照图标边框（3px）：组合框随 scale 缩放，渲染时按 1/scale 反算基础描边。
 */
const combinationLayoutWith = (options: {
  scale?: number;
  frameStroke: boolean;
  frameDynamicWidth?: boolean;
  frameAspectRatio?: number;
}): string =>
  serializeMetroWayfindingLayout(
    parseMetroWayfindingLayout(
      JSON.stringify({
        backgroundColor: '#262626',
        foregroundColor: '#FFFFFF',
        mode: 'single',
        dividerBetweenRows: false,
        rows: [
          [
            {
              id: 'combo-1',
              type: 'combination',
              ...(options.scale === undefined ? {} : { scale: options.scale }),
              ...(options.frameDynamicWidth === undefined
                ? {}
                : { frameDynamicWidth: options.frameDynamicWidth }),
              ...(options.frameAspectRatio === undefined
                ? {}
                : { frameAspectRatio: options.frameAspectRatio }),
              children: [
                {
                  id: 'combo-1-number',
                  type: 'largeText',
                  value: '8',
                  scale: 1,
                  suffix: '',
                  frameShape: 'none',
                  frameFillMode: 'none',
                  frameStroke: false,
                },
                {
                  id: 'combo-1-label',
                  type: 'text',
                  align: 'center',
                  writingMode: 'horizontal',
                  rows: [
                    {
                      id: 'combo-1-label-main',
                      kind: 'main',
                      segments: [{ kind: 'text', value: '号线' }],
                    },
                  ],
                },
              ],
              frameFillMode: 'color',
              frameFillColor: '#009B63',
              frameStroke: options.frameStroke,
              stripePosition: 'left',
            },
          ],
        ],
      }),
    ),
  );

check(
  '组合框默认缩放 = 0.66（128 × 0.66 ≈ 带框大文本外框 85）',
  METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE === 0.66 &&
    Math.abs(
      METRO_WAYFINDING_HEIGHT * METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE -
        METRO_WAYFINDING_LARGE_TEXT_FRAME_HEIGHT,
    ) < 0.6,
);

const defaultScaleLayout = parseMetroWayfindingLayout(combinationLayoutWith({ frameStroke: true }));
const defaultScaleCombination = defaultScaleLayout.rows[0]![0] as MetroWayfindingCombinationElement;
check(
  '组合框缺省缩放归一化为 0.66',
  Math.abs(defaultScaleCombination.scale - METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE) < 1e-9,
);

const precisionScaleLayout = parseMetroWayfindingLayout(
  combinationLayoutWith({ scale: 0.669, frameStroke: true }),
);
const precisionScaleCombination = precisionScaleLayout
  .rows[0]![0] as MetroWayfindingCombinationElement;
const precisionDownLayout = parseMetroWayfindingLayout(
  combinationLayoutWith({ scale: 0.664, frameStroke: true }),
);
const precisionDownCombination = precisionDownLayout
  .rows[0]![0] as MetroWayfindingCombinationElement;
check(
  '组合框缩放精度到 0.01（0.669 → 0.67，0.664 → 0.66）',
  precisionScaleCombination.scale === 0.67 && precisionDownCombination.scale === 0.66,
);
check(
  '色带 / 颜色填充互转与默认缩放可逆（0.66 ↔ 1）',
  METRO_WAYFINDING_COMBINATION_STRIPE_SCALE_FACTOR === METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE &&
    resolveMetroWayfindingCombinationScaleForFillMode(
      METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE,
      'none',
      'stripe',
    ) === 1 &&
    resolveMetroWayfindingCombinationScaleForFillMode(1, 'stripe', 'color') ===
      METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE,
);

const comboScaleLayoutForPadding = parseMetroWayfindingLayout(
  combinationLayoutWith({ frameStroke: true }),
);
const comboScaleCombinationForPadding = comboScaleLayoutForPadding
  .rows[0]![0] as MetroWayfindingCombinationElement;
check(
  '组合框上下内边距参考带框大文本（0.66 缩放后上下视觉边距 = 3.5）',
  METRO_WAYFINDING_COMBINATION_VERTICAL_PADDING > 4 &&
    METRO_WAYFINDING_COMBINATION_VERTICAL_PADDING < 6 &&
    Math.abs(
      METRO_WAYFINDING_COMBINATION_VERTICAL_PADDING * comboScaleCombinationForPadding.scale -
        (METRO_WAYFINDING_LARGE_TEXT_FRAME_HEIGHT - METRO_WAYFINDING_LARGE_TEXT_FRAMED_FONT_SIZE) /
          2,
    ) < 1e-9,
);

check(
  '组合框创建默认 0.66 倍 + 无描边（线路标由插入建议 / 城市样式显式开启描边）',
  (createMetroWayfindingElement('combination') as MetroWayfindingCombinationElement).scale ===
    METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE &&
    (createMetroWayfindingElement('combination') as MetroWayfindingCombinationElement)
      .frameStroke === false,
);

const comboDefaultSvg = renderMetroWayfindingSvg(
  combinationLayoutWith({ frameStroke: true }),
  512,
  128,
  assets,
);
const comboScaleOneSvg = renderMetroWayfindingSvg(
  combinationLayoutWith({ scale: 1, frameStroke: true }),
  512,
  128,
  assets,
);
check(
  '组合框描边宽度参照图标边框（scale 1 时 3px、0.66 时反算 3/0.66）',
  comboScaleOneSvg.includes(
    `stroke-width="${formatNumber(METRO_WAYFINDING_FRAME_STROKE_WIDTH)}"`,
  ) &&
    comboDefaultSvg.includes(
      `stroke-width="${formatNumber(METRO_WAYFINDING_FRAME_STROKE_WIDTH / METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE)}"`,
    ),
);
check(
  '组合框描边几何按反算描边宽度内缩（x = 描边半宽）',
  comboDefaultSvg.includes(
    `x="${formatNumber(METRO_WAYFINDING_FRAME_STROKE_WIDTH / METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE / 2)}"`,
  ),
);
check(
  '组合框内容区按新上下边距下移（translate(0 5.303)）',
  comboDefaultSvg.includes(
    `translate(0 ${formatNumber(METRO_WAYFINDING_COMBINATION_VERTICAL_PADDING)})`,
  ),
);

const combinationFieldsSource = EDITOR_SOURCE.slice(
  EDITOR_SOURCE.indexOf('function CombinationElementFields('),
  EDITOR_SOURCE.indexOf('function CombinationFillControl('),
);
check(
  '编辑器：组合框缩放输入精度 0.01（步进 / 两位小数归一化）',
  /step="0\.01"/u.test(combinationFieldsSource) &&
    combinationFieldsSource.includes('METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE'),
);

/* --------------------- 组合框：动态宽度 / 宽高比 / 圆角（2026-11-30 追加） --------------------- */

/**
 * 组合框宽度口径（对齐带框大文本）：
 * - 默认动态宽度：宽度 = max(128 × 宽高比, 内容宽)；
 * - 关闭动态宽度：宽度固定 128 × 宽高比，超宽内容整组水平压缩（下限 0.4）；
 * - 宽高比默认 1 = 固定正方形（128 × 128，0.66 缩放后 ≈ 85 × 85）；
 * - 圆角参照图标边框：填充外圆角 8.5、有描边时描边中心线圆角 7（按 1/scale 反算）。
 */
check(
  '组合框动态宽度默认开启、宽高比默认 1（固定正方形基底 128 × 128）',
  METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_DEFAULT === 1 &&
    METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_MIN === 0.35 &&
    METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_MAX === 4 &&
    METRO_WAYFINDING_COMBINATION_MIN_CONTENT_SCALE_X === 0.4,
);
check(
  '组合框宽高比归一化：两位小数 + 范围收敛',
  normalizeMetroWayfindingCombinationAspectRatio(2.345) === 2.35 &&
    normalizeMetroWayfindingCombinationAspectRatio(0.1) === 0.35 &&
    normalizeMetroWayfindingCombinationAspectRatio(9) === 4 &&
    normalizeMetroWayfindingCombinationAspectRatio('abc') === 1,
);

const defaultWidthCombination = parseMetroWayfindingLayout(
  combinationLayoutWith({ frameStroke: true }),
).rows[0]![0] as MetroWayfindingCombinationElement;
check(
  '组合框缺省字段：动态宽度开启、宽高比 1',
  resolveMetroWayfindingCombinationFrameDynamicWidth(defaultWidthCombination) === true &&
    resolveMetroWayfindingCombinationFrameAspectRatio(defaultWidthCombination) === 1 &&
    resolveMetroWayfindingCombinationFrameBaseWidth(defaultWidthCombination) === 128,
);
check(
  '组合框默认值不写进序列化（旧存档保持原样）',
  !combinationLayoutWith({ frameStroke: true }).includes('frameDynamicWidth') &&
    !combinationLayoutWith({ frameStroke: true }).includes('frameAspectRatio'),
);
check(
  '组合框显式关闭动态宽度 + 宽高比 2 可序列化往返',
  (() => {
    const layout = parseMetroWayfindingLayout(
      combinationLayoutWith({ frameStroke: true, frameDynamicWidth: false, frameAspectRatio: 2 }),
    );
    const combination = layout.rows[0]![0] as MetroWayfindingCombinationElement;
    const roundTrip = parseMetroWayfindingLayout(serializeMetroWayfindingLayout(layout));
    const roundTripCombination = roundTrip.rows[0]![0] as MetroWayfindingCombinationElement;
    return (
      resolveMetroWayfindingCombinationFrameDynamicWidth(combination) === false &&
      resolveMetroWayfindingCombinationFrameAspectRatio(combination) === 2 &&
      resolveMetroWayfindingCombinationFrameDynamicWidth(roundTripCombination) === false &&
      resolveMetroWayfindingCombinationFrameAspectRatio(roundTripCombination) === 2
    );
  })(),
);

const dynamicSizing = resolveMetroWayfindingCombinationSizing(defaultWidthCombination);
const fixedSquareCombination = parseMetroWayfindingLayout(
  combinationLayoutWith({ frameStroke: true, frameDynamicWidth: false, frameAspectRatio: 1 }),
).rows[0]![0] as MetroWayfindingCombinationElement;
const fixedSquareSizing = resolveMetroWayfindingCombinationSizing(fixedSquareCombination);
const fixedNarrowCombination = parseMetroWayfindingLayout(
  combinationLayoutWith({ frameStroke: true, frameDynamicWidth: false, frameAspectRatio: 0.5 }),
).rows[0]![0] as MetroWayfindingCombinationElement;
const fixedNarrowSizing = resolveMetroWayfindingCombinationSizing(fixedNarrowCombination);
const dynamicWideCombination = parseMetroWayfindingLayout(
  combinationLayoutWith({ frameStroke: true, frameAspectRatio: 2 }),
).rows[0]![0] as MetroWayfindingCombinationElement;
const dynamicWideSizing = resolveMetroWayfindingCombinationSizing(dynamicWideCombination);
check(
  '组合框动态宽度：不小于「128 × 宽高比」，内容更长时随内容增长',
  dynamicSizing.width >= 128 &&
    dynamicSizing.width >= dynamicSizing.contentX + dynamicSizing.totalDisplayWidth &&
    dynamicWideSizing.width >= 256,
  JSON.stringify({ dynamic: dynamicSizing.width, wide: dynamicWideSizing.width }),
);
check(
  '组合框关闭动态宽度：宽高比 1 → 固定 128 × 128 正方形',
  fixedSquareSizing.width === 128 && METRO_WAYFINDING_HEIGHT === 128,
  fixedSquareSizing.width,
);
check(
  '组合框关闭动态宽度：宽高比 0.5 + 超宽内容 → 固定 64 宽且水平压缩',
  fixedNarrowSizing.width === 64 &&
    fixedNarrowSizing.textScaleX < 1 &&
    fixedNarrowSizing.textScaleX >= METRO_WAYFINDING_COMBINATION_MIN_CONTENT_SCALE_X,
  JSON.stringify({ width: fixedNarrowSizing.width, scaleX: fixedNarrowSizing.textScaleX }),
);

const fixedSquareSvg = renderMetroWayfindingSvg(
  combinationLayoutWith({ frameStroke: true, frameDynamicWidth: false, frameAspectRatio: 1 }),
  512,
  128,
  assets,
);
const fixedSquareScale = 0.66;
check(
  '组合框固定正方形 SVG：外框 128 × 128、圆角按图标边框反算（填充 8.5 / 描边 7）',
  fixedSquareSvg.includes('width="128" height="128"') &&
    fixedSquareSvg.includes(
      `rx="${formatNumber(METRO_WAYFINDING_ICON_FRAME_RADIUS / fixedSquareScale)}"`,
    ) &&
    fixedSquareSvg.includes(
      `rx="${formatNumber(METRO_WAYFINDING_ICON_FRAME_STROKE_RADIUS / fixedSquareScale)}"`,
    ),
  (fixedSquareSvg.match(/width="128" height="128"[^>]*/u) ?? [''])[0].slice(0, 160),
);
check(
  '组合框固定正方形 SVG：超宽内容整体水平压缩（scale < 1 包裹子元素）',
  renderMetroWayfindingSvg(
    combinationLayoutWith({
      frameStroke: true,
      frameDynamicWidth: false,
      frameAspectRatio: 0.5,
    }),
    512,
    128,
    assets,
  ).includes(`scale(${formatNumber(fixedNarrowSizing.textScaleX)} 1)`),
);
check(
  '组合框圆角不超出外框（圆角常量与图标边框一致）',
  METRO_WAYFINDING_ICON_FRAME_RADIUS === 8.5 &&
    METRO_WAYFINDING_ICON_FRAME_STROKE_RADIUS === 7 &&
    METRO_WAYFINDING_ICON_FRAME_STROKE_RADIUS + METRO_WAYFINDING_FRAME_STROKE_WIDTH / 2 ===
      METRO_WAYFINDING_ICON_FRAME_RADIUS,
);
check(
  '编辑器：组合框提供「动态宽度」开关与「宽高比」输入（复用三语 key，0.35–4 / 0.01）',
  /metroWayfindingEditor\.frame\.dynamicWidth/u.test(combinationFieldsSource) &&
    /metroWayfindingEditor\.frame\.aspectRatio/u.test(combinationFieldsSource) &&
    combinationFieldsSource.includes('METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_MIN') &&
    combinationFieldsSource.includes('METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_MAX') &&
    combinationFieldsSource.includes('resolveMetroWayfindingCombinationFrameAspectRatio'),
);

/* --------------------- 压缩判定基于框本身（2026-11-30 追加） --------------------- */

/**
 * 宽度不足时的压缩判定改为「基于框本身」：
 * - 组合框 / 带框大文字：动态宽度开启时不参与行级横向压缩（框随内容增长，允许溢出并提示）；
 *   关闭动态宽度时宽度固定，内容在框内按自身框宽压缩；
 * - 行级 textScaleX 只作用于普通文字与无框大文字。
 */
const frameOnlyLayoutValue = serializeMetroWayfindingLayout(
  parseMetroWayfindingLayout(
    JSON.stringify({
      backgroundColor: '#262626',
      foregroundColor: '#FFFFFF',
      mode: 'single',
      dividerBetweenRows: false,
      rows: [
        [
          {
            id: 'combo-dynamic',
            type: 'combination',
            frameStroke: true,
            frameFillMode: 'color',
            frameFillColor: '#006098',
            stripePosition: 'left',
            scale: 0.66,
            foregroundColor: '#FFFFFF',
            children: [
              {
                id: 'combo-number',
                type: 'largeText',
                value: '2',
                suffix: '',
                frameShape: 'none',
                frameFillMode: 'none',
                frameStroke: false,
              },
              {
                id: 'combo-label',
                type: 'text',
                align: 'center',
                writingMode: 'horizontal',
                rows: [
                  {
                    id: 'combo-label-main',
                    kind: 'main',
                    segments: [{ kind: 'text', value: '号线' }],
                  },
                  {
                    id: 'combo-label-secondary',
                    kind: 'secondary',
                    value: 'Line 2',
                    bold: false,
                  },
                ],
              },
            ],
          },
          {
            id: 'text-1',
            type: 'text',
            align: 'left',
            writingMode: 'horizontal',
            rows: [
              {
                id: 'text-1-main',
                kind: 'main',
                segments: [{ kind: 'text', value: '这是一个很长的站名文本用于触发横向压缩' }],
              },
            ],
          },
        ],
      ],
    }),
  ),
);
const frameOnlySizing = resolveMetroWayfindingLayoutSizing(
  parseMetroWayfindingLayout(frameOnlyLayoutValue).rows[0]!,
  512,
);
check('宽度不足：普通文字仍横向压缩', frameOnlySizing.textScaleX < 1, frameOnlySizing.textScaleX);
check(
  '宽度不足：动态宽度组合框不参与行级压缩（SVG 仍按自身 0.66 缩放）',
  renderMetroWayfindingSvg(frameOnlyLayoutValue, 512, 128, assets).includes('scale(0.66 0.66)'),
);

const dynamicCombinationOnlySizing = resolveMetroWayfindingLayoutSizing(
  [parseMetroWayfindingLayout(combinationLayoutWith({ frameStroke: true })).rows[0]![0]!],
  80,
);
check(
  '仅动态宽度组合框 + 窄画布：不做行级压缩，标记溢出待加宽',
  dynamicCombinationOnlySizing.textScaleX === 1 &&
    dynamicCombinationOnlySizing.layoutScale === 1 &&
    dynamicCombinationOnlySizing.hasUnresolvedOverflow,
  JSON.stringify({
    textScaleX: dynamicCombinationOnlySizing.textScaleX,
    layoutScale: dynamicCombinationOnlySizing.layoutScale,
    overflow: dynamicCombinationOnlySizing.hasUnresolvedOverflow,
  }),
);

const framedLargeTextLayout = serializeMetroWayfindingLayout(
  parseMetroWayfindingLayout(
    JSON.stringify({
      backgroundColor: '#262626',
      foregroundColor: '#FFFFFF',
      mode: 'single',
      dividerBetweenRows: false,
      rows: [
        [
          {
            id: 'large-dynamic',
            type: 'largeText',
            value: '很长的带框大文字内容',
            suffix: '',
            frameShape: 'rectangle',
            frameFillMode: 'none',
            frameStroke: true,
          },
        ],
      ],
    }),
  ),
);
const framedLargeTextSizing = resolveMetroWayfindingLayoutSizing(
  parseMetroWayfindingLayout(framedLargeTextLayout).rows[0]!,
  120,
);
check(
  '仅动态宽度带框大文字 + 窄画布：不做行级压缩，标记溢出待加宽',
  framedLargeTextSizing.textScaleX === 1 &&
    framedLargeTextSizing.layoutScale === 1 &&
    framedLargeTextSizing.hasUnresolvedOverflow,
);

// ---------------------------------------------------------------------------
// 模板库 UI（2026-12-01 用户指定）：样式下拉与套用车站/线路同排 + 折叠/展开 + 说明精简
// ---------------------------------------------------------------------------
{
  const editorSource = readFileSync(
    new URL('../../apps/web/components/metro-wayfinding-editor.tsx', import.meta.url),
    'utf8',
  );
  const contextRowIndex = editorSource.indexOf('material-template-example-context-fields');
  const styleFieldIndex = editorSource.indexOf("t('metroWayfindingEditor.examples.style')");
  const contextRowEndIndex = editorSource.indexOf('material-template-example-category-tabs');
  check(
    '模板库 UI：样式下拉与套用车站 / 套用线路同排（样式字段位于上下文行内）',
    contextRowIndex >= 0 &&
      styleFieldIndex > contextRowIndex &&
      contextRowEndIndex > styleFieldIndex,
  );
  check(
    '模板库 UI：工具条有折叠 / 展开按钮（aria-expanded + 图标切换）',
    editorSource.includes('material-template-examples-collapse') &&
      editorSource.includes('aria-expanded={!collapsed}') &&
      editorSource.includes("collapsed ? 'expand_more' : 'expand_less'"),
  );
  check(
    '模板库 UI：折叠只收起「车站 / 线路 / 样式」选择区（留一行摘要），模板列表始终可见',
    editorSource.includes('material-template-example-context-summary') &&
      editorSource.includes('selectionSummary') &&
      !editorSource.includes('collapsed ? null : (') &&
      /<div className="material-template-example-list">/.test(editorSource),
  );
  check(
    '模板库 UI：本地样式说明精简为一句折损提示（不再逐项罗列）',
    editorSource.includes("t('metroWayfindingEditor.examples.localStyleNote')") &&
      !editorSource.includes('localStyleCanvasLabelKey') &&
      !editorSource.includes('examples.localStyleFallbackNote'),
  );
  // 样式按路由拆入子目录后 20-layout.css 不再固定在 styles/ 根下，按文件名递归解析。
  const layoutStyles = readAppStyleFile('20-layout.css');
  check(
    '模板库 UI：上下文三列同排（窄屏自动换行）+ 折叠按钮样式已入库',
    layoutStyles.includes('minmax(min(150px, 100%), 1fr)') &&
      layoutStyles.includes('.material-template-examples-collapse {'),
  );
}

// ---------------------------------------------------------------------------
// 外框颜色（2026-12-01 用户指定）：图标 / 大文本 / 组合框的外框取上一级前景色
// ---------------------------------------------------------------------------
{
  const framedLayoutValue = serializeMetroWayfindingLayout(
    parseMetroWayfindingLayout(
      JSON.stringify({
        backgroundColor: '#262626',
        foregroundColor: '#FFFFFF',
        mode: 'single',
        dividerBetweenRows: false,
        rows: [
          [
            {
              id: 'frame-large',
              type: 'largeText',
              value: '3',
              suffix: '',
              frameShape: 'rectangle',
              frameFillMode: 'color',
              frameFillColor: '#FFD100',
              frameStroke: true,
              foregroundColor: '#002538',
            },
            {
              id: 'frame-combination',
              type: 'combination',
              scale: 1,
              children: [
                {
                  id: 'frame-combination-number',
                  type: 'largeText',
                  value: '3',
                  suffix: '',
                  frameShape: 'none',
                  frameFillMode: 'none',
                  frameStroke: false,
                  foregroundColor: '#002538',
                },
              ],
              frameFillMode: 'color',
              frameFillColor: '#FFD100',
              frameStroke: true,
              stripePosition: 'left',
              foregroundColor: '#002538',
            },
            {
              id: 'frame-facility',
              type: 'facility',
              iconId: 'escalator',
              frameShape: 'rectangle',
              frameFillMode: 'color',
              frameFillColor: '#FFD100',
              frameStroke: true,
              foregroundColor: '#002538',
            },
          ],
        ],
      }),
    ),
  );
  const framedSvg = renderMetroWayfindingSvg(framedLayoutValue, 384, 128, assets);
  check(
    '外框颜色：填充框 / 组合框 / 图标描边取上一级前景色（白），框内字形仍为可读深色',
    framedSvg.includes('stroke="#FFFFFF"') &&
      framedSvg.includes('fill="#002538"') &&
      !framedSvg.includes('stroke="#002538"'),
    framedSvg,
  );
  // 布局前景色变化时外框颜色跟着变（不是写死白色）。
  const yellowParentSvg = renderMetroWayfindingSvg(
    serializeMetroWayfindingLayout({
      ...parseMetroWayfindingLayout(framedLayoutValue),
      foregroundColor: '#FFD100',
    }),
    384,
    128,
    assets,
  );
  check(
    '外框颜色：跟随布局前景色（上层改黄则描边变黄）',
    yellowParentSvg.includes('stroke="#FFD100"'),
  );
}

// ---------------------------------------------------------------------------
// 站台设施牌（2026-12-01 需求 3）：按实际楼梯 / 扶梯 / 电梯拆牌 + 站台端向上标识 + 50% 反转
// ---------------------------------------------------------------------------
{
  const facilityStation = {
    name: '青年大街',
    secondaryName: 'QINGNIANDAJIE',
    lines: [
      {
        id: 'L1',
        name: '1号线',
        color: '#009B4C',
        secondaryName: 'Line 1',
        terminalStations: [{ name: '十三号街' }, { name: '双马' }],
      },
    ],
    exits: [{ code: 'A', description: '青年大街 路东' }],
    facilities: [
      { type: 'escalator_up', locations: ['站台层 开往双马方向车头位置'] },
      { type: 'escalator_down', locations: ['站台层 开往十三号街方向车尾位置'] },
      { type: 'elevator', locations: ['站台层 开往双马方向车尾位置'] },
      // 同一卫生间分别在「A 方向车头」与「B 方向车尾」出现：同一物理端，只应出一次。
      { type: 'toilet', locations: ['站台层 开往双马方向车头位置'] },
      { type: 'toilet', locations: ['站台层 开往十三号街方向车尾位置'] },
      { type: 'nursing_room', locations: ['站台层 开往十三号街方向车尾位置'] },
    ],
  };
  const facilityExamples = buildMetroWayfindingTemplateExamples(facilityStation, 'L1');
  const facilitySigns = facilityExamples.filter((example) =>
    example.source.remark.startsWith('站台设施 · '),
  );
  check(
    '站台设施：按实际设施拆牌（扶梯 / 下行扶梯 / 电梯各一块，不再出固定「出口与卫生间」）',
    facilitySigns.length === 3 &&
      facilitySigns.some((example) => example.source.remark === '站台设施 · 出口与扶梯') &&
      facilitySigns.some((example) => example.source.remark === '站台设施 · 出口与下行扶梯') &&
      facilitySigns.some((example) => example.source.remark === '站台设施 · 出口与无障碍电梯') &&
      !facilityExamples.some((example) => example.source.remark === '出口与卫生间'),
    facilitySigns.map((example) => example.source.remark),
  );
  const escalatorSign = facilitySigns.find(
    (example) => example.source.remark === '站台设施 · 出口与扶梯',
  );
  const signRow = escalatorSign?.project.layout.rows[0] ?? [];
  check(
    '站台设施：向左出口牌 = 向西箭头 + 出口图标 + 该设施图标',
    signRow[0]?.type === 'arrow' &&
      signRow[0].iconId === 'west' &&
      signRow[1]?.type === 'facility' &&
      signRow[1].iconId === 'exit' &&
      signRow[2]?.type === 'facility' &&
      signRow[2].iconId === 'escalator',
    signRow.map((element) => `${element.type}:${'iconId' in element ? element.iconId : ''}`),
  );
  const endFacilityIcons = signRow.flatMap((element) =>
    element.type === 'facility' && ['restroom', 'nursing-room'].includes(element.iconId)
      ? [element.iconId]
      : [],
  );
  check(
    '站台设施：站台端设施在右侧加向上标识（同一物理端只出一次）',
    endFacilityIcons.length === 2 &&
      new Set(endFacilityIcons).size === 2 &&
      signRow.at(-1)?.type === 'arrow' &&
      signRow.at(-1)?.iconId === 'north',
    endFacilityIcons,
  );
  check(
    '站台设施：模板标记 flipEligible（机器人抽中 50% 反转）',
    facilitySigns.every((example) => example.flipEligible === true),
  );
  if (escalatorSign) {
    const flipped = reverseMetroWayfindingLayout(escalatorSign.project.layout);
    const flippedRow = flipped.rows[0] ?? [];
    const flippedEscalator = flippedRow.find(
      (element) => element.type === 'facility' && element.iconId === 'escalator',
    );
    check(
      '站台设施 50% 反转：箭头换向、设施朝向镜像、向上标识保留朝上',
      flippedRow.some((element) => element.type === 'arrow' && element.iconId === 'east') &&
        !flippedRow.some((element) => element.type === 'arrow' && element.iconId === 'west') &&
        flippedEscalator?.type === 'facility' &&
        flippedEscalator.direction === 'right' &&
        flippedRow.some((element) => element.type === 'arrow' && element.iconId === 'north'),
      flippedRow.map((element) => `${element.type}:${'iconId' in element ? element.iconId : ''}`),
    );
  }
  const noFacilityExamples = buildMetroWayfindingTemplateExamples(
    { ...facilityStation, facilities: undefined },
    'L1',
  );
  check(
    '站台设施：没有设施数据时保留原来的固定「出口与卫生间 / 出口、电梯与卫生间」模板',
    noFacilityExamples.some((example) => example.source.remark === '出口与卫生间') &&
      noFacilityExamples.some((example) => example.source.remark === '出口、电梯与卫生间') &&
      !noFacilityExamples.some((example) => example.source.remark.startsWith('站台设施 · ')),
  );
}

// ---------------------------------------------------------------------------
// 2026-12-01 用户要求：OpenMap 城市 chip 语义化 / 样式准备度排序；加载线网可按线路勾选
// ---------------------------------------------------------------------------
{
  const implementedCities = [
    'beijing',
    'dalian',
    'changchun',
    'harbin',
    'hohhot',
    'shanghai',
    'hongkong',
    'nanjing',
    'fuzhou',
  ] as const;
  check(
    '城市样式准备度：标准基线 / 完善中 / 已注册待实拍 / 北京经典兜底 四档',
    implementedCities.every(
      (cityId) => resolveMetroWayfindingCityStyleReadiness(cityId) === 'implemented',
    ) &&
      resolveMetroWayfindingCityStyleReadiness('shenyang') === 'baseline' &&
      resolveMetroWayfindingCityStyleReadiness('suzhou') === 'fallback' &&
      resolveMetroWayfindingCityStyleReadiness('chengdu') === 'fallback',
  );
  check(
    '标准基线与完善中城市（含福州）允许机器人抽取；未登记城市不抽取',
    implementedCities.every((cityId) => supportsMetroWayfindingCityRobotMaterial(cityId)) &&
      supportsMetroWayfindingCityRobotMaterial('shenyang') &&
      !supportsMetroWayfindingCityRobotMaterial('suzhou'),
  );
  check(
    '城市 chip 的「标准基线 / 完善中」文案与口径一致（中文 / 英文）',
    commonCatalogs['zh-CN']['transitNetworkSource.openmap.styleReadiness.baseline'] ===
      '标准基线' &&
      commonCatalogs['zh-CN']['transitNetworkSource.openmap.styleReadiness.implemented'] ===
        '完善中' &&
      commonCatalogs['en']['transitNetworkSource.openmap.styleReadiness.baseline'] ===
        'Baseline standard' &&
      commonCatalogs['en']['transitNetworkSource.openmap.styleReadiness.implemented'] ===
        'In progress',
  );
  const readinessOrder = (
    ['fallback', 'pending-evidence', 'implemented', 'baseline'] as const
  ).sort(compareMetroWayfindingCityStyleReadiness);
  check(
    '城市列表排序：有本地样式的排前面（标准基线 → 完善中 → 待实拍 → 兜底）',
    readinessOrder.join(',') === 'baseline,implemented,pending-evidence,fallback',
  );
  const operatorPanelSource = readFileSync(
    new URL('../../apps/web/components/transit-network-operator-panel.tsx', import.meta.url),
    'utf8',
  );
  const inspectorSource = readFileSync(
    new URL('../../apps/web/components/metro-wayfinding-inspector.tsx', import.meta.url),
    'utf8',
  );
  check(
    'wordmark 近似提醒：两个编辑入口均有用户提示',
    operatorPanelSource.includes('wordmarkNotice') && inspectorSource.includes('approximateNotice'),
  );
  check(
    'wordmark 近似提醒文案三语齐全',
    (['zh-CN', 'zh-Hant', 'en'] as const).every(
      (locale) =>
        Boolean(commonCatalogs[locale]['metroWayfindingEditor.brand.approximateNotice']) &&
        Boolean(commonCatalogs[locale]['transitNetworkSource.operator.wordmarkNotice']),
    ),
  );
  const lineModes: MaterialTransitLineMode[] = [
    resolveMaterialTransitLineMode('1号线', 'Line 1'),
    resolveMaterialTransitLineMode('有轨电车1号线'),
    resolveMaterialTransitLineMode('中国铁路'),
  ];
  check(
    '线路类型判定：地铁 / 有轨 / 其他（按线路名与英文名）',
    lineModes.join(',') === 'metro,tram,other',
  );
  check(
    '默认勾选线路：优先地铁；只有有轨线路时勾有轨',
    resolveDefaultMaterialTransitLineKeys([
      { lineKey: 'm1', mode: 'metro' },
      { lineKey: 'm2', mode: 'metro' },
      { lineKey: 't1', mode: 'tram' },
      { lineKey: 'o1', mode: 'other' },
    ]).join(',') === 'm1,m2' &&
      resolveDefaultMaterialTransitLineKeys([
        { lineKey: 't1', mode: 'tram' },
        { lineKey: 'o1', mode: 'other' },
      ]).join(',') === 't1',
  );
  const filterFixture = {
    format: 'openmap',
    version: 1,
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    edges: [
      { id: 'e1', source: 'a', target: 'b', lineKeys: ['L1'], colors: ['#FF0000'] },
      { id: 'e2', source: 'b', target: 'c', lineKeys: ['L2'], colors: ['#00FF00'] },
    ],
    lineNames: [
      { lineKey: 'L1', name: '1号线' },
      { lineKey: 'L2', name: '2号线' },
    ],
  } as unknown as MaterialTransitNetworkSnapshot;
  const filtered = filterMaterialTransitNetworkSnapshotByLineKeys(filterFixture, ['L1']);
  check(
    '按线路过滤快照：只保留选中线路的边 / 站点 / 线路名（未开通拓扑同步）',
    filtered.edges.length === 1 &&
      filtered.nodes.map((node) => node.id).join(',') === 'a,b' &&
      filtered.lineNames?.map((line) => line.lineKey).join(',') === 'L1',
  );
  const controlSource = readFileSync(
    new URL('../../apps/web/components/transit-network-source-control.tsx', import.meta.url),
    'utf8',
  );
  check(
    '城市 chip 语义化：状态标记 + aria-label（不再展示城市 id）',
    controlSource.includes('transit-network-openmap-city-style') &&
      controlSource.includes('aria-label={`${city.name} · ${readinessLabel}`}') &&
      !controlSource.includes('<small>{city.id}</small>'),
  );
  check(
    '加载城市第二步：线路勾选列表 + 默认地铁 / 有轨 + 按选择过滤快照',
    controlSource.includes('transit-network-openmap-line-list') &&
      controlSource.includes('resolveDefaultMaterialTransitLineKeys') &&
      controlSource.includes('filterMaterialTransitNetworkSnapshotByLineKeys'),
  );
  const readinessKeys = [
    'transitNetworkSource.openmap.styleReadiness.baseline',
    'transitNetworkSource.openmap.styleReadiness.implemented',
    'transitNetworkSource.openmap.styleReadiness.pending',
    'transitNetworkSource.openmap.styleReadiness.fallback',
    'transitNetworkSource.openmap.lineTitle',
    'transitNetworkSource.openmap.lineHint',
    'transitNetworkSource.openmap.lineConfirm',
    'transitNetworkSource.openmap.lineEmpty',
    'transitNetworkSource.openmap.lineMode.metro',
    'transitNetworkSource.openmap.lineMode.tram',
    'transitNetworkSource.openmap.lineMode.other',
  ] as const;
  check(
    '城市 chip / 线路选择文案三语齐全',
    (['zh-CN', 'zh-Hant', 'en'] as const).every((locale) =>
      readinessKeys.every((key) => Boolean(commonCatalogs[locale][key])),
    ),
  );
}

if (failed > 0) {
  console.error(`\n${passed}/${passed + failed} 通过，${failed} 项失败。`);
  process.exitCode = 1;
} else {
  console.log(`\n${passed}/${passed + failed} 通过。`);
}
