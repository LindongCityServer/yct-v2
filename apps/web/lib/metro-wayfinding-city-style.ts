import {
  createMetroWayfindingId,
  extractMetroWayfindingLineNumber,
  METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE,
  METRO_WAYFINDING_FOREGROUND,
  METRO_WAYFINDING_TEMPLATE_ID,
  summarizeMetroWayfindingLayout,
  type MetroWayfindingColor,
  type MetroWayfindingCombinationChild,
  type MetroWayfindingCombinationElement,
  type MetroWayfindingElement,
  type MetroWayfindingLayout,
  type MetroWayfindingMainSegment,
  type MetroWayfindingTextElement,
} from './metro-wayfinding';
import type { MetroWayfindingExample } from './metro-wayfinding-examples';
import type { MetroWayfindingTransitSourceOrigin } from './client-metro-wayfinding-events';

/**
 * 导视牌「本地样式还原」（沈阳以外城市）。
 *
 * 背景（交接文档 §6 第 1 条）：模板库示例一直按沈阳 / 辽宁标准（DB21/T 2573-2023）生成，
 * 沈阳以外的数据源（北京、上海、大连、长春、哈尔滨、呼和浩特等）没有专属版式资料。
 * 本模块提供两件事：
 * 1. `resolveMetroWayfindingCityStyleContext`：由当前数据来源 / 城市判定是否适用「本地样式还原」，
 *    以及默认样式。**非沈阳城市默认按北京经典样式还原**（目前唯一完成逐项对照的经典样式，
 *    见 `docs/METRO_WAYFINDING_CITY_TEMPLATES.md` 的四栏差异清单）。
 * 2. `applyMetroWayfindingLocalStyle`：把模板库示例按「北京经典」做结构级还原。当前已确证的
 *    可还原元素是**线路标**：以「车头标」组合框容纳（整块线路色填充 + 编号 / 号线白字反白），
 *    而不是沈阳标准的行内线路色编号 chip；单线路地铁图标同步用线路色填充（车头标染色）。
 *    站名牌底版、字距、双色设施图标等差异项见四栏清单，尚未实现，不做臆造。
 *
 * 说明：样式变换只作用于模板库示例（预览 / 套用），不写回存档格式；用户套用后得到的是
 * 普通导视牌工程，可继续在编辑器里逐元素修改。
 */

/**
 * 城市样式 id：
 * - `shenyang-standard`：沈阳 / 辽宁标准（现有模板库默认样式，不做额外还原）；
 * - `beijing-classic`：北京经典样式（沈阳以外城市的默认「本地样式还原」近似方案）。
 */
export type MetroWayfindingCityStyleId = 'shenyang-standard' | 'beijing-classic';

/** 沈阳在 CGo OpenMap 城市目录里的 id（示例线网固定是沈阳）。 */
export const METRO_WAYFINDING_SHENYANG_CITY_ID = 'shenyang';
/** 示例线网对应的城市中文名（与 OpenMap 城市目录里的「沈阳」一致）。 */
export const METRO_WAYFINDING_SHENYANG_CITY_NAME = '沈阳';
/** 沈阳以外城市「本地样式还原」的默认样式：北京经典。 */
export const METRO_WAYFINDING_DEFAULT_LOCAL_CITY_STYLE: MetroWayfindingCityStyleId =
  'beijing-classic';
/** 北京经典样式 id 常量（供校验脚本 / 组件复用，避免散落字符串）。 */
export const METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID: MetroWayfindingCityStyleId =
  'beijing-classic';

export interface MetroWayfindingCityIdentity {
  id: string;
  name: string;
}

export interface MetroWayfindingCityStyleContext {
  /** 当前线网对应的城市；示例线网恒为沈阳，官方城市取城市目录，导入工程 / 服务器线网为 null。 */
  city: MetroWayfindingCityIdentity | null;
  /** 当前数据源是否就是沈阳（示例线网或 OpenMap 沈阳）：本地样式即现有沈阳标准，无需额外还原。 */
  isShenyang: boolean;
  /**
   * 是否适用「本地样式还原」：
   * 仅「沈阳以外的 CGo OpenMap 官方城市」为 true；沈阳、服务器线网、用户导入工程均为 false。
   */
  supportsLocalStyleRestore: boolean;
  /** 默认样式：非沈阳城市按北京经典，其余按沈阳标准。 */
  defaultStyle: MetroWayfindingCityStyleId;
  /** 可选样式（仅 supportsLocalStyleRestore 时有意义）：北京经典（默认）与沈阳标准。 */
  availableStyles: readonly MetroWayfindingCityStyleId[];
}

/**
 * 由物料工作台的数据来源状态解析城市样式上下文。
 *
 * 口径（与交接文档 §6 一致）：
 * - `sample`（沈阳示例线网）→ 沈阳，不适用还原（现有模板库本身就是沈阳 / 辽宁标准）；
 * - `openmap` 城市 id = `shenyang` → 沈阳，不适用；
 * - `openmap` 其他城市 → 适用，默认北京经典；
 * - `imported` 用户工程 / `none` / 服务器线网 → 没有城市概念，不适用。
 */
export function resolveMetroWayfindingCityStyleContext(input: {
  transitSource?: 'server' | 'rmp';
  transitSourceOrigin?: MetroWayfindingTransitSourceOrigin;
  cityId?: string;
  cityName?: string;
}): MetroWayfindingCityStyleContext {
  const origin = input.transitSourceOrigin ?? 'none';
  const cityId = (input.cityId ?? '').trim().toLowerCase();
  const cityName = (input.cityName ?? '').trim();

  const shenyangContext: MetroWayfindingCityStyleContext = {
    city: { id: METRO_WAYFINDING_SHENYANG_CITY_ID, name: METRO_WAYFINDING_SHENYANG_CITY_NAME },
    isShenyang: true,
    supportsLocalStyleRestore: false,
    defaultStyle: 'shenyang-standard',
    availableStyles: ['shenyang-standard'],
  };
  const noCityContext: MetroWayfindingCityStyleContext = {
    city: null,
    isShenyang: false,
    supportsLocalStyleRestore: false,
    defaultStyle: 'shenyang-standard',
    availableStyles: ['shenyang-standard'],
  };

  if (input.transitSource === 'server') {
    return noCityContext;
  }
  if (origin === 'sample') {
    return shenyangContext;
  }
  if (origin !== 'openmap') {
    return noCityContext;
  }
  if (!cityId) {
    // 官方城市但拿不到 id（理论上加载成功必有 id）：无法判定是否沈阳，不启用还原，
    // 避免把沈阳数据误标成「非沈阳」。
    return noCityContext;
  }
  if (cityId === METRO_WAYFINDING_SHENYANG_CITY_ID) {
    return shenyangContext;
  }
  return {
    city: { id: cityId, name: cityName || cityId },
    isShenyang: false,
    supportsLocalStyleRestore: true,
    defaultStyle: METRO_WAYFINDING_DEFAULT_LOCAL_CITY_STYLE,
    availableStyles: ['beijing-classic', 'shenyang-standard'],
  };
}

/**
 * 入口类示例（「乘车」）补线路标：沈阳标准的单线路站入口模板只有「乘车 / To Subway」文字，
 * 北京经典的口径是「车头标（线路号 + 号线）+ 乘车」，这里用示例自带的当前线路名 / 色补一枚
 * 车头标，让本地样式还原在单线路站也成立。拿不到线路名 / 编号时返回 undefined（不臆造）。
 */
function createEntryLineBadge(
  element: MetroWayfindingTextElement,
  example: Pick<MetroWayfindingExample, 'lineName' | 'lineSecondaryName' | 'lineColor'>,
): MetroWayfindingCombinationElement | undefined {
  const mainRow = element.rows.find((row) => row.kind === 'main');
  if (!mainRow || mainRow.kind !== 'main') return undefined;
  if (mainRow.segments.length !== 1) return undefined;
  const [segment] = mainRow.segments;
  if (segment.kind !== 'text' || segment.value.trim() !== '乘车') return undefined;
  const lineName = example.lineName?.trim() ?? '';
  const lineNumber = lineName ? extractMetroWayfindingLineNumber(lineName) : '';
  if (!lineNumber) return undefined;
  return createBeijingClassicLineBadge(
    lineNumber,
    example.lineColor ?? METRO_WAYFINDING_FOREGROUND,
    example.lineSecondaryName?.trim() || `Line ${lineNumber}`,
  );
}

/** 判断元素是否含线路编号 chip（`kind: 'line'` 文本段）。 */ function hasMetroLineSegment(
  element: MetroWayfindingElement,
): boolean {
  return (
    element.type === 'text' &&
    element.rows.some(
      (row) => row.kind === 'main' && row.segments.some((segment) => segment.kind === 'line'),
    )
  );
}

/** 北京经典「车头标」里编号 / 号线文字的可读前景色：亮色车头标用深色字。 */
function resolveReadableForeground(color: MetroWayfindingColor | undefined): string {
  if (!color) return METRO_WAYFINDING_FOREGROUND;
  const hex = color.trim().replace(/^#/u, '');
  if (!/^[0-9a-f]{6}$/iu.test(hex)) return METRO_WAYFINDING_FOREGROUND;
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);
  const luminance = (red * 299 + green * 587 + blue * 114) / 1000;
  return luminance >= 168 ? '#111111' : METRO_WAYFINDING_FOREGROUND;
}

/** 「号线」这类可以由车头标自身承载的文本：并入徽标后从行里移除，避免重复。 */
function isRedundantLineSuffix(value: string): boolean {
  const trimmed = value
    .replace(/[\s/／·、，,和及与]+/gu, '')
    .replace(/^线$/u, '号线')
    .trim();
  return trimmed === '' || trimmed === '号线' || trimmed === '线';
}

function createBeijingClassicLineBadge(
  number: string,
  color: MetroWayfindingColor,
  secondary: string,
): MetroWayfindingCombinationElement {
  const foregroundColor = resolveReadableForeground(color);
  const badgeChildren: MetroWayfindingCombinationChild[] = [
    {
      id: createMetroWayfindingId('beijing-badge-number'),
      type: 'largeText',
      value: number,
      scale: 1,
      suffix: '',
      frameShape: 'none',
      frameFillMode: 'none',
      frameStroke: false,
      foregroundColor,
    },
    {
      id: createMetroWayfindingId('beijing-badge-label'),
      type: 'text',
      align: 'center',
      writingMode: 'horizontal',
      rows: [
        {
          id: createMetroWayfindingId('beijing-badge-label-main'),
          kind: 'main',
          segments: [{ kind: 'text', value: '号线' }],
        },
        {
          id: createMetroWayfindingId('beijing-badge-label-secondary'),
          kind: 'secondary',
          value: secondary,
          bold: false,
        },
      ],
      foregroundColor,
    },
  ];
  return {
    id: createMetroWayfindingId('beijing-badge'),
    type: 'combination',
    // 默认 0.66 倍：128 × 0.66 ≈ 85px，与带框大文本外框同高。
    scale: METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE,
    children: badgeChildren,
    // 车头标染色：整块线路色填充，编号 / 号线反白（亮色线路色自动用深色字）；
    // 默认开启前景色描边（与插入建议「颜色填充」口径一致，描边宽度按图标边框反算）。
    frameFillMode: 'color',
    frameFillColor: color,
    frameStroke: true,
    stripePosition: 'left',
    foregroundColor,
  };
}

function createBeijingClassicTextElement(
  element: MetroWayfindingTextElement,
  value: string,
): MetroWayfindingTextElement {
  return {
    ...element,
    id: createMetroWayfindingId('beijing-classic-text'),
    rows: [
      {
        id: createMetroWayfindingId('beijing-classic-text-main'),
        kind: 'main',
        segments: [{ kind: 'text', value }],
      },
      ...element.rows
        .filter((row) => row.kind === 'secondary')
        .map((row) => ({
          ...row,
          id: createMetroWayfindingId('beijing-classic-text-secondary'),
        })),
    ],
  };
}

/**
 * 把单个文本元素里的线路编号 chip 换成一枚或多枚「车头标」组合框。
 *
 * 例：沈阳标准 `[线路色 2][线路色 10] 号线` + 次行 `Line 2 / Line 10`
 * → 北京经典 `[2 号线 车头标(2号线色)] [10 号线 车头标(10号线色)]`（两个徽标各自承载「号线」）。
 * 不含线路 chip 的文本原样保留；同元素里的普通文字（如「开往」「乘车」）原样留在徽标前后。
 */
function convertTextElementToBeijingClassic(
  element: MetroWayfindingTextElement,
): MetroWayfindingElement[] {
  const mainRow = element.rows.find((row) => row.kind === 'main');
  if (!mainRow || mainRow.kind !== 'main') return [element];
  const secondaryRow = element.rows.find((row) => row.kind === 'secondary');
  const secondary = secondaryRow?.kind === 'secondary' ? secondaryRow.value.trim() : '';
  const segments = mainRow.segments;
  if (!segments.some((segment) => segment.kind === 'line')) return [element];

  const lineCount = segments.filter((segment) => segment.kind === 'line').length;
  const badges: MetroWayfindingElement[] = [];
  const textParts: string[] = [];
  const flushText = () => {
    const value = textParts.join('');
    textParts.length = 0;
    if (!value.trim() || isRedundantLineSuffix(value)) return;
    badges.push(createBeijingClassicTextElement(element, value));
  };
  for (const segment of segments) {
    if (segment.kind === 'line') {
      flushText();
      const badgeSecondary =
        lineCount === 1 ? secondary || `Line ${segment.value}` : `Line ${segment.value}`;
      badges.push(createBeijingClassicLineBadge(segment.value, segment.color, badgeSecondary));
      continue;
    }
    if (segment.kind === 'text') {
      textParts.push(segment.value);
      continue;
    }
    // 方框文本（出口编号等）与线路标无关：先冲掉文字，再原样保留方框大文本。
    flushText();
    badges.push({
      id: createMetroWayfindingId('beijing-classic-boxed'),
      type: 'largeText',
      value: segment.value,
      scale: 1,
      suffix: '',
      frameShape: 'rectangle',
      frameFillMode: 'none',
      frameStroke: false,
    });
  }
  flushText();
  return badges.length ? badges : [element];
}

/**
 * 示例的线路色：
 * 1. 布局里恰好只有一个线路标颜色 → 用它；
 * 2. 没有线路标（单线路站的「乘车」等模板）→ 回退示例自带的当前线路色
 *    （`example.lineColor`，模板库按当前选中线路生成）——北京经典的车头标染色需要它。
 * 只要有多个线路色就不猜，避免给换乘站染错颜色。
 */
function resolveSingleLineColor(
  layout: MetroWayfindingLayout,
  exampleLineColor?: string,
): string | undefined {
  const colors = new Set<string>();
  const collect = (element: MetroWayfindingElement) => {
    if (element.type === 'text') {
      for (const row of element.rows) {
        if (row.kind !== 'main') continue;
        for (const segment of row.segments) {
          if (segment.kind === 'line') colors.add(segment.color.toUpperCase());
        }
      }
    }
    if (element.type === 'combination') element.children.forEach(collect);
  };
  for (const row of layout.rows) row.forEach(collect);
  if (colors.size > 1) return undefined;
  if (colors.size === 1) return Array.from(colors)[0];
  return exampleLineColor?.trim().toUpperCase() || undefined;
}

function tintSubwayFacility(
  element: Extract<MetroWayfindingElement, { type: 'facility' }>,
  lineColor: string,
): MetroWayfindingElement {
  if (element.iconId !== 'subway') return element;
  return {
    ...element,
    frameShape: element.frameShape === 'none' ? 'rectangle' : element.frameShape,
    frameFillMode: 'color',
    frameFillColor: lineColor,
    frameStroke: true,
    foregroundColor: resolveReadableForeground(lineColor),
  };
}

/**
 * 按指定本地样式还原一个模板库示例。
 *
 * - `shenyang-standard`：原样返回（现有模板库即沈阳 / 辽宁标准）；
 * - `beijing-classic`：线路标 → 车头标组合框（线路色填充 + 编号 / 号线反白），
 *   单线路地铁图标同步染色；其它元素保持不动。返回的 summary 会按新布局重算。
 */
export function applyMetroWayfindingLocalStyle(
  example: MetroWayfindingExample,
  style: MetroWayfindingCityStyleId,
): MetroWayfindingExample {
  if (style !== 'beijing-classic') return example;
  const layout = example.project.layout;
  const singleLineColor = resolveSingleLineColor(layout, example.lineColor);
  const rows = layout.rows.map((row) =>
    row.flatMap((element) => {
      if (element.type === 'text' && hasMetroLineSegment(element)) {
        return convertTextElementToBeijingClassic(element);
      }
      if (element.type === 'text') {
        const entryBadge = createEntryLineBadge(element, example);
        return entryBadge ? [entryBadge, element] : [element];
      }
      if (element.type === 'facility' && singleLineColor) {
        return [tintSubwayFacility(element, singleLineColor)];
      }
      if (element.type === 'combination') {
        return [
          {
            ...element,
            children: element.children.flatMap((child) =>
              child.type !== 'text' || !hasMetroLineSegment(child)
                ? [child]
                : convertTextElementToBeijingClassic(child),
            ) as MetroWayfindingCombinationChild[],
          },
        ];
      }
      return [element];
    }),
  );
  const nextLayout: MetroWayfindingLayout = { ...layout, rows };
  return {
    ...example,
    project: { ...example.project, layout: nextLayout },
    summary: summarizeMetroWayfindingLayout(nextLayout, example.project.canvas),
  };
}

/** 供校验脚本 / 组件复用的线路标段提取：返回某示例里所有线路编号 chip 的颜色。 */
export function collectMetroWayfindingLocalStyleLineColors(
  example: MetroWayfindingExample,
): string[] {
  const colors: string[] = [];
  const collectSegments = (segments: readonly MetroWayfindingMainSegment[]) => {
    for (const segment of segments) {
      if (segment.kind === 'line' && !colors.includes(segment.color.toUpperCase())) {
        colors.push(segment.color.toUpperCase());
      }
    }
  };
  const collect = (element: MetroWayfindingElement) => {
    if (element.type === 'text') {
      for (const row of element.rows) {
        if (row.kind === 'main') collectSegments(row.segments);
      }
    }
    if (element.type === 'combination') element.children.forEach(collect);
  };
  for (const row of example.project.layout.rows) row.forEach(collect);
  return colors;
}

/**
 * 物料工作台里与「本地样式还原」相关的 UI 判定（供组件与校验脚本共用）。
 *
 * - 当前模板是导视牌 → 显示本地样式选择器（仅 supportsLocalStyleRestore 时）；
 * - 其它模板 → 沈阳以外 OpenMap 城市时显示「暂不支持还原当地样式」提示。
 */
export function resolveMetroWayfindingLocalStyleUiState(input: {
  context: MetroWayfindingCityStyleContext;
  templateId: string;
}): {
  showLocalStyleControl: boolean;
  showNonWayfindingNotice: boolean;
} {
  if (input.templateId === METRO_WAYFINDING_TEMPLATE_ID) {
    return {
      showLocalStyleControl: input.context.supportsLocalStyleRestore,
      showNonWayfindingNotice: false,
    };
  }
  return {
    showLocalStyleControl: false,
    showNonWayfindingNotice: input.context.supportsLocalStyleRestore,
  };
}
