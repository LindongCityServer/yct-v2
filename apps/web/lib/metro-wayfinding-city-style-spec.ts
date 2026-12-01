import {
  createMetroWayfindingId,
  METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE,
  METRO_WAYFINDING_FOREGROUND,
  METRO_WAYFINDING_IMPORT_CLASSIC_COMBINATION_SCALE,
  type MetroWayfindingColor,
  type MetroWayfindingCombinationChild,
  type MetroWayfindingCombinationElement,
  type MetroWayfindingFacilityElement,
  type MetroWayfindingTextAlign,
} from './metro-wayfinding';

/**
 * 城市样式规格：北京经典（共享口径）。
 *
 * ## 为什么要抽这一层
 *
 * 「北京经典样式」在两条链路上都要用：
 * 1. **NaL 导入**（`metro-wayfinding-import.ts`）：把 NaL vitool 导出的北京经典工程
 *    解析成元素模型，`保留原样式` 模式下按北京经典形态落元素；
 * 2. **模板库「本地样式还原」**（`metro-wayfinding-city-style.ts`）：模板示例本身是
 *    沈阳 / 辽宁标准（DB21/T 2573-2023），沈阳以外城市默认再按北京经典做结构级近似还原。
 *
 * 此前两条链路各写一份常量与构造器（可读前景色两份实现、车头标构造两份），
 * 口径容易漂移。本模块只沉淀「北京经典长什么样」这一份规格：
 * 导入侧正着用（解析 → 北京形态），模板侧反着用（沈阳标准 → 北京形态）。
 *
 * ## 口径来源（勿凭观感改）
 *
 * - 底色 `#092F52`：NaL vitool 主题 A（原 `metro-wayfinding-import.ts` 的 `NAL_BACKGROUND`）；
 * - 出口牌绿 `#009F3C`：`way@01/02/28/29` 素材 SVG 的绿底 `<rect>` 实际 `fill`；
 * - 车头标 / 线路标：经典系列 `clss@` / `cls@` → 线路色**填充组合框 + 白描边**，
 *   编号大文字 + 「号线 / Line N」；框内字形按线路底亮暗取白或深色 `#002538`
 *   （CGo ViTool 5.0 导出实证：`--mode-cls` = 白描边，`--mode-clsdark` = `#002538`）；
 * - 缩放：导入沿用 0.65（NaL 经典线路标素材的视觉基准），模板库还原用 0.66
 *   （128 × 0.66 ≈ 带框大文本外框 85px）。
 */
export const METRO_WAYFINDING_BEIJING_CLASSIC_STYLE = {
  id: 'beijing-classic',
  /** NaL vitool 主题 A 深蓝底。 */
  backgroundColor: '#092F52',
  foregroundColor: METRO_WAYFINDING_FOREGROUND,
  /** 亮色填充上的深色字（CGo ViTool 主题 A 的 `--mode-clsdark`，不是纯黑）。 */
  darkForegroundColor: '#002538',
  /** 出口牌绿底（`way@` 出口素材 SVG 实际 fill）。 */
  exitFillColor: '#009F3C',
  /** 可读前景色的亮度阈值：≥ 168 用深色字，否则用白色。 */
  readableForegroundLuminance: 168,
  /** 车头标缩放口径：两条链路各自的视觉基准。 */
  lineBadgeScale: {
    /** 模板库「本地样式还原」：128 × 0.66 ≈ 带框大文本外框 85px。 */
    restore: METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE,
    /** NaL 导入：保持已导入工程观感不漂移。 */
    import: METRO_WAYFINDING_IMPORT_CLASSIC_COMBINATION_SCALE,
  },
} as const;

/**
 * 填充色上的可读前景色：亮色（亮度 ≥ 168）用深色 `#002538`，其余用白色。
 *
 * 与导入 / 模板还原两条链路原实现逐位一致（`red*299 + green*587 + blue*114`）。
 */
export function resolveMetroWayfindingReadableForeground(color?: MetroWayfindingColor): string {
  const { foregroundColor, darkForegroundColor, readableForegroundLuminance } =
    METRO_WAYFINDING_BEIJING_CLASSIC_STYLE;
  if (!color) return foregroundColor;
  const hex = color.trim().replace(/^#/u, '');
  if (!/^[0-9a-f]{6}$/iu.test(hex)) return foregroundColor;
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);
  const luminance = (red * 299 + green * 587 + blue * 114) / 1000;
  return luminance >= readableForegroundLuminance ? darkForegroundColor : foregroundColor;
}

export interface MetroWayfindingBeijingClassicLineBadgeInput {
  /** 线路编号（大文字），如 `2`、`10`、`S1`。 */
  number: string;
  /** 「号线」这类编号后缀；默认 `号线`。非数字线路名走另一套「命名线路」形态，不用这里。 */
  suffix?: string;
  /** 编号后缀的次行（英文），如 `Line 2`。 */
  secondary: string;
  /** 车头标填充用的线路色。 */
  color: MetroWayfindingColor;
  /** 组合框缩放：导入 0.65 / 模板还原 0.66（见 {@link METRO_WAYFINDING_BEIJING_CLASSIC_STYLE}）。 */
  scale: number;
  /** 编号后缀文本的对齐；导入保持 `left`，模板库沿用居中。 */
  align?: MetroWayfindingTextAlign;
  /** 显式内容前景色；缺省按填充色自动取可读色。 */
  foregroundColor?: MetroWayfindingColor;
}

/**
 * 北京经典「车头标」：线路色填充组合框 + 白描边，编号大文字 + 「号线 / Line N」。
 *
 * 两条链路共用：NaL 导入（经典系列 `clss@` / `cls@`）与模板库本地样式还原。
 *
 * 颜色口径来自 CGo ViTool 5.0 导出实证：素材外框恒用 `--mode-cls`（白），
 * 框内字形按线路底亮暗取 `--mode-clslight`（白）或 `--mode-clsdark`（`#002538`），
 * 因此**组合框前景色（描边）固定白、子元素各自带可读色**。
 */
export function createMetroWayfindingBeijingClassicLineBadge(
  input: MetroWayfindingBeijingClassicLineBadgeInput,
): MetroWayfindingCombinationElement {
  const contentForegroundColor =
    input.foregroundColor ?? resolveMetroWayfindingReadableForeground(input.color);
  const frameForegroundColor = METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.foregroundColor;
  const children: MetroWayfindingCombinationChild[] = [
    {
      id: createMetroWayfindingId('city-style-badge-number'),
      type: 'largeText',
      value: input.number.slice(0, 160),
      suffix: '',
      frameShape: 'none',
      frameFillMode: 'none',
      frameStroke: false,
      foregroundColor: contentForegroundColor,
    },
    {
      id: createMetroWayfindingId('city-style-badge-label'),
      type: 'text',
      align: input.align ?? 'left',
      writingMode: 'horizontal',
      rows: [
        {
          id: createMetroWayfindingId('city-style-badge-label-main'),
          kind: 'main',
          segments: [{ kind: 'text', value: (input.suffix ?? '号线').slice(0, 160) }],
        },
        {
          id: createMetroWayfindingId('city-style-badge-label-secondary'),
          kind: 'secondary',
          value: input.secondary.slice(0, 160),
          bold: false,
        },
      ],
      foregroundColor: contentForegroundColor,
    },
  ];
  return {
    id: createMetroWayfindingId('city-style-badge'),
    type: 'combination',
    scale: input.scale,
    children,
    frameFillMode: 'color',
    frameFillColor: input.color,
    frameStroke: true,
    stripePosition: 'left',
    foregroundColor: frameForegroundColor,
  };
}

/**
 * 北京经典出口牌：设施图标（出口奔跑小人）加矩形绿底、白字。
 *
 * 口径来自 NaL `way@01/02/28/29` 素材：绿色底 `<rect>` + 白色出口图形。
 * 只对 `exit` 图标生效；其它设施保持原样。
 */
export function applyMetroWayfindingBeijingClassicExitFacility(
  element: MetroWayfindingFacilityElement,
): MetroWayfindingFacilityElement {
  if (element.iconId !== 'exit') return element;
  const { exitFillColor, foregroundColor } = METRO_WAYFINDING_BEIJING_CLASSIC_STYLE;
  return {
    ...element,
    frameShape: 'rectangle',
    frameFillMode: 'color',
    frameFillColor: exitFillColor,
    frameStroke: false,
    foregroundColor,
  };
}
