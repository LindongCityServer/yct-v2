export const METRO_WAYFINDING_TEMPLATE_ID = 'system_material_metro_wayfinding';
export const METRO_WAYFINDING_BACKGROUND = '#262626';
export const METRO_WAYFINDING_FOREGROUND = '#FFFFFF';
export const METRO_WAYFINDING_WARNING_FOREGROUND = '#E53935';
export const METRO_WAYFINDING_GAP = 16;
export const METRO_WAYFINDING_PADDING = 22;
export const METRO_WAYFINDING_HEIGHT = 128;
export const METRO_WAYFINDING_TEXT_HEIGHT = 85;
export const METRO_WAYFINDING_SECONDARY_TEXT_MAX_HEIGHT = 28;
/**
 * 蒙文竖排行（`kind: 'mn'`）的列高：主文本行高的 1.5 倍。
 *
 * 口径直接沿用 CGo `city/hohhot/modules/hohhot_mongolian.js` 的「1.5 个汉字高」
 * （站名 11.5px → 蒙文列 17.25px）：它同时是列长的上限，超出时按 scaleY 上下压缩，
 * 不改字号、不断词。
 */
export const METRO_WAYFINDING_MN_COLUMN_HEIGHT_FACTOR = 1.5;
/**
 * 一列蒙文的墨迹宽度（竖排旋转后成为列宽）≈ 0.75 个字号；
 * 列间距 ≈ 0.54 个字号（原口径 0.9 的 60%，实测够用且不再把列拉散），
 * 故列距（pitch）= 1.29 个字号。
 *
 * 这两个比例来自已确认的视觉样张 `tmp/mn-sample.mjs` 与后续实拍对比，改口径要同时改样张。
 */
export const METRO_WAYFINDING_MN_COLUMN_INK_RATIO = 0.75;
export const METRO_WAYFINDING_MN_COLUMN_GAP_RATIO = 0.54;
/** 压缩比下限：再长的词也最多压到 0.25，避免糊成一条线（同 CGo fitVertical）。 */
export const METRO_WAYFINDING_MN_MIN_SCALE_Y = 0.25;
/**
 * 列长超出列高多少以内**不压缩**（相对比例）。
 *
 * 1.5 倍主行高的列高对 4 个字母以上的词天然不够，差一点点就压会把字白白压扁；
 * 8% ≈ 1–2px 的溢出，肉眼看不出来（行间还有 spacing），故留作容差。
 */
export const METRO_WAYFINDING_MN_COMPRESS_TOLERANCE = 0.08;
export const METRO_WAYFINDING_DIVIDER_WIDTH = 4;
export const METRO_WAYFINDING_LARGE_TEXT_FRAMED_FONT_SIZE = 78;
export const METRO_WAYFINDING_LARGE_TEXT_UNFRAMED_FONT_SIZE = 85;
export const METRO_WAYFINDING_LARGE_TEXT_SUFFIX_FONT_SIZE = 28;
/**
 * 大文本矩形外框的统一几何口径：
 * - 外框高度恒为文字高 {@link METRO_WAYFINDING_TEXT_HEIGHT}（85px、垂直居中）；
 * - 宽度 = 外框高 × 宽高比（默认 1 = 85×85），«动态宽度» 开启时再随文字内容增长。
 *
 * 宽度解析（布局占位）、SVG 渲染、DOM 预览三处共用这些常量，避免任何一处漂移。
 */
export const METRO_WAYFINDING_LARGE_TEXT_FRAME_HEIGHT = METRO_WAYFINDING_TEXT_HEIGHT;
/** 矩形外框默认宽高比（宽 / 高）：1 = 正方形。 */
export const METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_DEFAULT = 1;
/** 宽高比输入范围：0.35 ≈ 极窄竖条，4 ≈ 宽扁条。 */
export const METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_MIN = 0.35;
export const METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_MAX = 4;
/** 固定宽度时外框内文字可用宽度扣减（左右各 6px 内边距）。 */
export const METRO_WAYFINDING_LARGE_TEXT_FRAME_CONTENT_INSET = 12;
/** 固定宽度时水平压缩倍数下限：内容再长也最多压到该比例，避免文字糊成一条线。 */
export const METRO_WAYFINDING_LARGE_TEXT_FRAME_MIN_SCALE_X = 0.4;
/** 旧版「竖条矩形」存档迁移用的宽高比（56 宽 / 85 高）。 */
export const METRO_WAYFINDING_LARGE_TEXT_VERTICAL_BAR_LEGACY_ASPECT_RATIO = 56 / 85;
export const METRO_WAYFINDING_COMBINATION_MIN_SCALE = 0.25;
export const METRO_WAYFINDING_COMBINATION_MAX_SCALE = 1;
/**
 * 组合框 / 线路标的默认缩放：0.66。
 *
 * 128 × 0.66 ≈ 84.5px ≈ 带框大文本外框高 85px，因此线路标车头标与带框大文本并排时
 * 高度一致；缩放输入精度为 0.01（归一化按两位小数四舍五入）。
 */
export const METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE = 0.66;
/**
 * 组合框切入 / 切出「无填充+色带」模式时的缩放补偿系数。
 * 切入时缩放除以该系数，切出时乘以该系数还原。
 * 与默认缩放保持一致，保证「颜色填充 0.66 ↔ 色带 1」双向切换可逆。
 */
export const METRO_WAYFINDING_COMBINATION_STRIPE_SCALE_FACTOR =
  METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE;
/**
 * @deprecated 组合框宽度已改为「动态宽度 + 宽高比」（默认 128 × 1 = 正方形），
 * 不再使用固定的 85px 最小宽度；保留常量仅为兼容旧引用。
 */
export const METRO_WAYFINDING_COMBINATION_MIN_WIDTH = 85;
export const METRO_WAYFINDING_COMBINATION_PADDING = 8;
/**
 * 组合框上下内边距：直接参照「带框大文本」的上下边距。
 *
 * 带框大文本：外框高 {@link METRO_WAYFINDING_TEXT_HEIGHT}（85px）、正文字号
 * {@link METRO_WAYFINDING_LARGE_TEXT_FRAMED_FONT_SIZE}（78px），上下各留
 * (85 - 78) / 2 = 3.5px。
 * 组合框外框会按 {@link METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE}（0.66）缩放，
 * 因此基础内边距 = 3.5 / 0.66 ≈ 5.303px；缩放后在画布上的上下视觉边距正好也是 3.5px，
 * 与带框大文本外框的边距一致。
 */
export const METRO_WAYFINDING_COMBINATION_VERTICAL_PADDING =
  (METRO_WAYFINDING_LARGE_TEXT_FRAME_HEIGHT - METRO_WAYFINDING_LARGE_TEXT_FRAMED_FONT_SIZE) /
  2 /
  METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE;
export const METRO_WAYFINDING_COMBINATION_GAP = 8;
export const METRO_WAYFINDING_COMBINATION_STRIPE_WIDTH = 24;
export const METRO_WAYFINDING_COMBINATION_STRIPE_TOP = 20;
export const METRO_WAYFINDING_COMBINATION_FLEX_MIN_WIDTH = 16;
/** 组合框外框宽高比（宽 / 高）默认 1：128 × 128 固定正方形（0.66 缩放后 ≈ 85 × 85）。 */
export const METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_DEFAULT = 1;
/** 组合框宽高比输入范围：0.35 极窄竖条 / 4 宽扁条，与带框大文本一致。 */
export const METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_MIN = 0.35;
export const METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_MAX = 4;
/** 关闭动态宽度、内容超宽时的水平压缩下限，与带框大文本一致。 */
export const METRO_WAYFINDING_COMBINATION_MIN_CONTENT_SCALE_X = 0.4;
/**
 * 外框描边宽度（图标边框 / 带框大文本 / 组合框共用同一口径）。
 *
 * 组合框外框会随 `element.scale` 一起缩放，渲染时按 `1 / scale` 反算描边宽度，
 * 保证组合框描边在画布上的最终像素宽度与图标边框一致（都是 3px）。
 */
export const METRO_WAYFINDING_FRAME_STROKE_WIDTH = 3;
/**
 * 图标边框圆角（85 × 85 图标框）：填充 / 无描边时外圆角 8.5px，
 * 有描边时描边中心线圆角 7px（外圆角 = 7 + 3/2 = 8.5）。
 * 组合框圆角参照该值，按 1 / (scale × combinationScale) 反算基础圆角，保证画布上视觉圆角一致。
 */
export const METRO_WAYFINDING_ICON_FRAME_RADIUS = 8.5;
export const METRO_WAYFINDING_ICON_FRAME_STROKE_RADIUS = 7;
/**
 * 旧版 NaL / RIT 经典风格导入时的组合框缩放（0.65）。
 *
 * 这是 NaL 经典线路标素材的**视觉基准**：0.65 与本项目「默认缩放 0.66」只差 0.01，
 * 导入仍沿用 0.65，避免已验收的经典工程导入结果漂移；模板库 / 新建线路标走 0.66。
 */
export const METRO_WAYFINDING_IMPORT_CLASSIC_COMBINATION_SCALE = 0.65;
export const METRO_WAYFINDING_PROJECT_FORMAT = 'yct.metro-wayfinding.project';
export const METRO_WAYFINDING_PROJECT_SCHEMA_VERSION = 1;

export const metroWayfindingBackgroundPalette = [
  { value: '#262626', label: '深灰色' },
  { value: '#F2C94C', label: '黄色' },
  { value: '#FFFFFF', label: '白色' },
  { value: '#E5EDFF', label: '淡蓝色' },
  { value: '#4A4E54', label: '灰色' },
  { value: '#0A124D', label: '深蓝色' },
  { value: '#085E41', label: '深绿色' },
  { value: '#009F3C', label: '绿色（旧版出口）' },
] as const;

export const metroWayfindingForegroundPalette = [
  { value: '#FFFFFF', label: '白色' },
  { value: '#F2C94C', label: '黄色' },
  { value: '#111111', label: '黑色' },
  { value: '#0A124D', label: '深蓝色' },
  { value: '#8ED8FF', label: '浅蓝色' },
  { value: METRO_WAYFINDING_WARNING_FOREGROUND, label: '警告红' },
] as const;

export type MetroWayfindingColor = string;
export type MetroWayfindingIconGroup = 'facility' | 'arrow';
export type MetroWayfindingIconDirection = 'left' | 'right' | 'up' | 'down';
// 设施图标的“变种”：同一设施的不同形态（楼梯的上 / 下 / 双向）。
// 变种与方向是两个正交维度，由面板上的两个独立分段控件分别选择。
export type MetroWayfindingIconVariant = 'two-way' | 'up' | 'down';
// 从「原始素材」得到「另一侧朝向素材」的变换方式：
// - horizontal：水平镜像，素材本身朝右，朝左时左右翻转（默认，适用于绝大多数图标）。
// - vertical：垂直镜像，素材本身朝上，朝下时上下翻转。
// 个别图标的原始素材朝向与其他图标不一致（例如下楼图形相对上楼 / 双向整体上下颠倒），
// 此时需要用垂直镜像而非水平镜像才能得到语义正确的朝向。
export type MetroWayfindingIconMirrorAxis = 'horizontal' | 'vertical';
export type MetroFacilityIconAssetName =
  // 楼梯：3 个变种（双向 / 向上 / 向下）× 2 个方向（左 / 右）。
  // 后缀 -right 表示“朝右”的原始素材；无后缀者为朝左（水平翻转后的）素材。
  | 'stairs-two-way'
  | 'stairs-two-way-right'
  | 'stairs-up'
  | 'stairs-up-right'
  | 'stairs-down'
  | 'stairs-down-right'
  | 'escalator'
  | 'escalator-and-stairs'
  | 'accessible-elevator'
  | 'restroom'
  | 'mens-restroom'
  | 'womens-restroom'
  | 'family-restroom'
  | 'accessible-restroom'
  | 'nursing-room'
  | 'wheelchair'
  | 'wheelchair-lift'
  | 'accessible-ramp'
  | 'waiting-room'
  | 'exit'
  | 'exit-classic'
  | 'subway'
  | 'train-head'
  | 'passenger-service-center'
  | 'ticket-machine'
  | 'meeting-point';
export type MetroArrowIconAssetName =
  | 'south-west'
  | 'west'
  | 'north-west'
  | 'north'
  | 'north-east'
  | 'east'
  | 'south-east'
  | 'south'
  | 'turn-left-up'
  | 'turn-left-down'
  | 'turn-right-up'
  | 'turn-right-down'
  | 'u-turn-left'
  | 'u-turn-right'
  | 'no-entry';

export interface MetroWayfindingIconOption {
  id: string;
  label: string;
  symbol: string;
  group: MetroWayfindingIconGroup;
  assetName?: MetroFacilityIconAssetName;
  assetNameByDirection?: Partial<Record<MetroWayfindingIconDirection, MetroFacilityIconAssetName>>;
  // 该图标支持的“变种”集合（如楼梯的双向 / 向上 / 向下）。
  // 声明后，面板会额外渲染一个“图标变种”分段控件；
  // 通过 assetNameByVariantAndDirection 解析具体素材。
  variants?: readonly MetroWayfindingIconVariant[];
  defaultVariant?: MetroWayfindingIconVariant;
  // variant → direction → 素材名。仅当图标同时有变种与方向时使用。
  assetNameByVariantAndDirection?: Partial<
    Record<
      MetroWayfindingIconVariant,
      Partial<Record<MetroWayfindingIconDirection, MetroFacilityIconAssetName>>
    >
  >;
  // 指定「朝左素材 → 朝右素材」所用的镜像轴。默认水平镜像；
  // 原始素材朝向与常规不一致的图标（如楼梯的下楼变种）声明为 vertical。
  mirrorAxis?: MetroWayfindingIconMirrorAxis;
  // variant → 该变种单独使用的镜像轴，覆盖上面的全局设置。
  mirrorAxisByVariant?: Partial<Record<MetroWayfindingIconVariant, MetroWayfindingIconMirrorAxis>>;
  defaultForegroundColor?: string;
}

export const metroWayfindingIconOptions: MetroWayfindingIconOption[] = [
  // 楼梯：变种（双向 / 向上 / 向下）与方向（向左 / 向右）拆成两个独立分段控件。
  // 默认组合为「双向 + 向左」＝ stairs-two-way。
  // 素材约定：无后缀文件为「朝左」，-right 后缀文件为「朝右」；
  // 朝右素材是朝左素材的水平镜像，翻转已烘焙进 SVG 自身，渲染管线不再叠加变换。
  {
    id: 'stairs',
    label: '楼梯',
    symbol: 'stairs',
    group: 'facility',
    assetName: 'stairs-two-way',
    variants: ['two-way', 'up', 'down'],
    defaultVariant: 'two-way',
    assetNameByVariantAndDirection: {
      'two-way': { left: 'stairs-two-way', right: 'stairs-two-way-right' },
      up: { left: 'stairs-up', right: 'stairs-up-right' },
      down: { left: 'stairs-down', right: 'stairs-down-right' },
    },
  },
  {
    id: 'escalator',
    label: '扶梯',
    symbol: 'escalator',
    group: 'facility',
    assetName: 'escalator',
    // 扶梯素材自带“向右上行”朝向，朝左由渲染管线水平镜像。
    assetNameByDirection: { left: 'escalator', right: 'escalator' },
  },
  {
    id: 'elevator',
    label: '无障碍电梯',
    symbol: 'elevator',
    group: 'facility',
    assetName: 'accessible-elevator',
  },
  {
    id: 'restroom',
    label: '卫生间',
    symbol: 'wc',
    group: 'facility',
    assetName: 'restroom',
  },
  {
    id: 'mens-restroom',
    label: '男卫生间',
    symbol: 'man',
    group: 'facility',
    assetName: 'mens-restroom',
  },
  {
    id: 'womens-restroom',
    label: '女卫生间',
    symbol: 'woman',
    group: 'facility',
    assetName: 'womens-restroom',
  },
  {
    id: 'nursing-room',
    label: '母婴室',
    symbol: 'breastfeeding',
    group: 'facility',
    assetName: 'nursing-room',
  },
  {
    id: 'family-restroom',
    label: '家庭卫生间',
    symbol: 'family_restroom',
    group: 'facility',
    assetName: 'family-restroom',
  },
  {
    // 图形为“男 + 女 + 轮椅”，语义是供轮椅 / 无障碍需求人群使用的卫生间。
    // 历史版本曾误挂“第三卫生间”名称，并占用 third-restroom 资源名，现已更正。
    id: 'accessible-restroom',
    label: '无障碍卫生间',
    symbol: 'accessible_forward',
    group: 'facility',
    assetName: 'accessible-restroom',
  },
  {
    id: 'wheelchair-lift',
    label: '轮椅升降机',
    symbol: 'elevator',
    group: 'facility',
    assetName: 'wheelchair-lift',
    // 轮椅升降机素材自带朝向，朝另一侧由渲染管线水平镜像。
    assetNameByDirection: { left: 'wheelchair-lift', right: 'wheelchair-lift' },
  },
  {
    id: 'accessible-ramp',
    label: '无障碍坡道',
    symbol: 'ramp_right',
    group: 'facility',
    assetName: 'accessible-ramp',
  },
  { id: 'police', label: '警务室', symbol: 'local_police', group: 'facility' },
  {
    id: 'waiting',
    label: '候车室',
    symbol: 'airline_seat_recline_extra',
    group: 'facility',
    assetName: 'waiting-room',
  },
  { id: 'exit', label: '出口', symbol: 'logout', group: 'facility', assetName: 'exit' },
  {
    id: 'exit-classic',
    label: '出字标',
    symbol: 'logout',
    group: 'facility',
    assetName: 'exit-classic',
  },
  { id: 'subway', label: '地铁', symbol: 'subway', group: 'facility', assetName: 'subway' },
  // 列车车头标（北京经典）：NaL `cls@` 素材里的车头图形，各线通用、只换颜色；
  // 与线路标组合框并排使用（车头标块 + 编号 / 号线块）。
  {
    id: 'train-head',
    label: '列车（车头标）',
    symbol: 'train',
    group: 'facility',
    assetName: 'train-head',
  },
  { id: 'airplane', label: '飞机', symbol: 'flight', group: 'facility' },
  { id: 'boat', label: '轮船', symbol: 'directions_boat', group: 'facility' },
  { id: 'train', label: '火车', symbol: 'train', group: 'facility' },
  { id: 'taxi', label: '出租车', symbol: 'local_taxi', group: 'facility' },
  {
    id: 'service',
    label: '乘客服务中心',
    symbol: 'help',
    group: 'facility',
    assetName: 'passenger-service-center',
  },
  {
    id: 'ticket',
    label: '自动售票机',
    symbol: 'confirmation_number',
    group: 'facility',
    assetName: 'ticket-machine',
  },
  {
    id: 'meeting-point',
    label: '会合点',
    symbol: 'groups',
    group: 'facility',
    assetName: 'meeting-point',
  },
  {
    id: 'no-entry',
    label: '禁止进入',
    symbol: 'block',
    group: 'facility',
    defaultForegroundColor: METRO_WAYFINDING_WARNING_FOREGROUND,
  },
  {
    id: 'wheelchair',
    label: '轮椅',
    symbol: 'accessible',
    group: 'facility',
    assetName: 'wheelchair',
    // 轮椅侧影自带朝向，朝另一侧由渲染管线水平镜像。
    assetNameByDirection: { left: 'wheelchair', right: 'wheelchair' },
  },
  { id: 'south-west', label: '左下', symbol: 'south_west', group: 'arrow' },
  { id: 'west', label: '左', symbol: 'arrow_back', group: 'arrow' },
  { id: 'north-west', label: '左上', symbol: 'arrow_insert', group: 'arrow' },
  { id: 'north', label: '上', symbol: 'arrow_upward', group: 'arrow' },
  { id: 'north-east', label: '右上', symbol: 'arrow_outward', group: 'arrow' },
  { id: 'east', label: '右', symbol: 'arrow_forward', group: 'arrow' },
  { id: 'south-east', label: '右下', symbol: 'south_east', group: 'arrow' },
  { id: 'south', label: '下', symbol: 'arrow_downward', group: 'arrow' },
  { id: 'turn-left-up', label: '先左后上', symbol: 'arrow_top_right', group: 'arrow' },
  { id: 'turn-left-down', label: '先左后下', symbol: 'arrow_top_left', group: 'arrow' },
  { id: 'turn-right-up', label: '先右后上', symbol: 'arrow_top_left', group: 'arrow' },
  { id: 'turn-right-down', label: '先右后下', symbol: 'arrow_top_right', group: 'arrow' },
  { id: 'u-turn-left', label: '左掉头', symbol: 'u_turn_left', group: 'arrow' },
  { id: 'u-turn-right', label: '右掉头', symbol: 'u_turn_right', group: 'arrow' },
  // 方向选择器的中心格：禁止通行不是方向，但在 5×3 网格里承担「无方向」语义。
  { id: 'no-entry', label: '禁止通行', symbol: 'block', group: 'arrow' },
];

export const metroWayfindingFacilityOptions = metroWayfindingIconOptions.filter(
  (option) => option.group === 'facility',
);
export const metroWayfindingArrowOptions = metroWayfindingIconOptions.filter(
  (option) => option.group === 'arrow',
);

export type MetroWayfindingTextAlign = 'left' | 'center' | 'right';
export type MetroWayfindingTextWritingMode = 'horizontal' | 'vertical';
export type MetroWayfindingSpaceMode = 'fixed' | 'flex';
/** 箭头样式。值保持不变（旧工程兼容），展示名见「15 方向 / 8 方向」。 */
export type MetroWayfindingArrowStyle = 'modern' | 'classic';
export const METRO_WAYFINDING_TEXT_SCALE_MIN = 0.5;
export const METRO_WAYFINDING_TEXT_SCALE_MAX = 2;
export const METRO_WAYFINDING_TEXT_SCALE_DEFAULT = 1;
/** 图标原始绘制尺寸（设施 / 箭头素材的 85×85 单元）。 */
export const METRO_WAYFINDING_ICON_BASE_SIZE = 85;
/** 图标缩放上限 1 = 撑满 128px 高度；默认 0.66 约等于原始 85px。 */
export const METRO_WAYFINDING_ICON_SCALE_MIN = 0.25;
export const METRO_WAYFINDING_ICON_SCALE_MAX = 1;
export const METRO_WAYFINDING_ICON_SCALE_DEFAULT = 0.66;

export function normalizeMetroWayfindingIconScale(value: unknown): number {
  const scale = Number(value);
  if (!Number.isFinite(scale)) {
    return METRO_WAYFINDING_ICON_SCALE_DEFAULT;
  }
  return Math.max(
    METRO_WAYFINDING_ICON_SCALE_MIN,
    Math.min(METRO_WAYFINDING_ICON_SCALE_MAX, Math.round(scale * 100) / 100),
  );
}

/** 相对于原始 85px 图标的倍率；1 = 原始大小，1.506 = 128px 撑满高度。 */
export function resolveMetroWayfindingIconScaleFactor(value: unknown): number {
  return resolveMetroWayfindingIconDisplaySize(value) / METRO_WAYFINDING_ICON_BASE_SIZE;
}

export function resolveMetroWayfindingIconDisplaySize(value: unknown): number {
  const scale = normalizeMetroWayfindingIconScale(value);
  if (scale <= METRO_WAYFINDING_ICON_SCALE_DEFAULT) {
    return (METRO_WAYFINDING_ICON_BASE_SIZE * scale) / METRO_WAYFINDING_ICON_SCALE_DEFAULT;
  }
  // 默认值以上按 85→128 线性放大，保证最大值 1 精确撑满高度。
  const ratio =
    (scale - METRO_WAYFINDING_ICON_SCALE_DEFAULT) /
    (METRO_WAYFINDING_ICON_SCALE_MAX - METRO_WAYFINDING_ICON_SCALE_DEFAULT);
  return (
    METRO_WAYFINDING_ICON_BASE_SIZE +
    (METRO_WAYFINDING_HEIGHT - METRO_WAYFINDING_ICON_BASE_SIZE) * ratio
  );
}

/* ------------------------------------------------------------------ *
 * 运营单位标志（brand）：SVG 直接内嵌渲染，不依赖素材注入。
 * ------------------------------------------------------------------ */

/** 标志缩放：与图标同一语义（1 = 撑满 128px 高度），默认 0.5 约半高。 */
export const METRO_WAYFINDING_BRAND_SCALE_MIN = METRO_WAYFINDING_ICON_SCALE_MIN;
export const METRO_WAYFINDING_BRAND_SCALE_MAX = METRO_WAYFINDING_ICON_SCALE_MAX;
export const METRO_WAYFINDING_BRAND_SCALE_DEFAULT = 0.5;
/** 插入默认值：字标通常比图形徽标大一些，保证站名旁的字号可读。 */
export const METRO_WAYFINDING_BRAND_WORDMARK_SCALE_DEFAULT = 0.66;
export const METRO_WAYFINDING_BRAND_LOGO_SCALE_DEFAULT = 0.55;
/** 单个标志的 SVG 内容上限（20 KB）：标志源码会随版式一起序列化进工程档。 */
export const METRO_WAYFINDING_BRAND_SVG_MAX_LENGTH = 32_000;
/** 版式 JSON 级上限（内联多枚运营单位字标/徽标）：与物料输入记录的单字段上限一致。 */
export const METRO_WAYFINDING_LAYOUT_JSON_MAX_LENGTH = 262_144;

export interface MetroWayfindingSvgViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 解析 `viewBox`：必须恰好 4 个有限数，且宽高为正数。 */
export function parseMetroWayfindingSvgViewBox(
  value: unknown,
): MetroWayfindingSvgViewBox | undefined {
  if (typeof value !== 'string') return undefined;
  const parts = value.trim().split(/[\s,]+/u);
  if (parts.length !== 4) return undefined;
  const numbers = parts.map((part) => Number(part));
  if (numbers.some((number) => !Number.isFinite(number))) return undefined;
  const [x, y, width, height] = numbers as [number, number, number, number];
  if (width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

/** 把 `viewBox` 归一化成紧凑写法；不合法返回 undefined。 */
export function normalizeMetroWayfindingSvgViewBox(value: unknown): string | undefined {
  const viewBox = parseMetroWayfindingSvgViewBox(value);
  return viewBox ? `${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}` : undefined;
}

/**
 * 标志 SVG 内容清洗：拒绝脚本、foreignObject 与 on* 事件属性。
 * 品牌素材可能由用户粘贴，进入渲染链前必须过这一关（超长 / 空内容同样拒绝）。
 */
export function normalizeMetroWayfindingBrandSvgContent(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const content = value.trim();
  if (!content || content.length > METRO_WAYFINDING_BRAND_SVG_MAX_LENGTH) return undefined;
  if (/<\s*(?:script|foreignObject)\b/iu.test(content)) return undefined;
  if (/\son[a-z]+\s*=/iu.test(content)) return undefined;
  if (/(?:javascript|vbscript):/iu.test(content)) return undefined;
  return content;
}

export function normalizeMetroWayfindingBrandScale(value: unknown): number {
  const scale = Number(value);
  if (!Number.isFinite(scale)) return METRO_WAYFINDING_BRAND_SCALE_DEFAULT;
  return Math.max(
    METRO_WAYFINDING_BRAND_SCALE_MIN,
    Math.min(METRO_WAYFINDING_BRAND_SCALE_MAX, Math.round(scale * 100) / 100),
  );
}

/**
 * 这些值不是「显式颜色」，染色时原样保留：
 * - `none` / `transparent`：透明填充 / 描边是镂空与裁剪语义（clipPath 常用 fill="none"），
 *   染成实色会把镂空路径变成实心块；
 * - `currentColor`：本来就跟随牌面前景色，无需改写；
 * - `inherit`：交给上级继承。
 */
const metroWayfindingPreservedPaintValues = new Set([
  'none',
  'transparent',
  'currentcolor',
  'inherit',
]);

function tintMetroWayfindingPaintValue(value: string): string {
  const normalized = value.trim().toLowerCase();
  return !normalized || metroWayfindingPreservedPaintValues.has(normalized)
    ? value
    : 'currentColor';
}

/**
 * 品牌素材「单色染色」：把 SVG 内部所有显式颜色强制改为 `currentColor`。
 *
 * 只处理 `fill` / `stroke` / `stop-color` 及其内联 `style` 声明；`fill-opacity`、
 * `stroke-width`、`fill-rule` 等形状属性一律保留，`fill="none"` 等透明语义同样保留
 * （否则 clipPath / 镂空图形会被染成实心）。转换后的内容在嵌套 `<svg fill="currentColor">`
 * 下继承牌面前景色，因此同一份素材既能保留品牌色、也能单色化。
 */
export function applyMetroWayfindingBrandTint(svgContent: string): string {
  if (!svgContent) return svgContent;
  let tinted = svgContent.replace(
    /\b(fill|stroke|stop-color)\s*=\s*(["'])(.*?)\2/giu,
    (_match, attribute: string, quote: string, value: string) =>
      `${attribute}=${quote}${tintMetroWayfindingPaintValue(value)}${quote}`,
  );
  tinted = tinted.replace(
    /\bstyle\s*=\s*(["'])(.*?)\1/giu,
    (_match, quote: string, styleValue: string) =>
      `style=${quote}${styleValue.replace(
        /(^|;)(\s*)(fill|stroke|stop-color)\s*:\s*([^;]+)/giu,
        (_declaration, prefix: string, spacing: string, property: string, value: string) =>
          `${prefix}${spacing}${property}:${tintMetroWayfindingPaintValue(value)}`,
      )}${quote}`,
  );
  return tinted;
}

/** viewBox 宽高比（宽 / 高）；不合法时按 1:1 处理。 */
export function resolveMetroWayfindingBrandAspectRatio(viewBox: unknown): number {
  const parsed = parseMetroWayfindingSvgViewBox(viewBox);
  return parsed ? parsed.width / parsed.height : 1;
}

/** 标志显示高度：复用图标缩放语义（1 = 128px 满高），默认 0.5 约半高。 */
export function resolveMetroWayfindingBrandDisplayHeight(value: unknown): number {
  return resolveMetroWayfindingIconDisplaySize(normalizeMetroWayfindingBrandScale(value));
}

/** 标志显示宽度：高度由缩放决定，宽度按 viewBox 宽高比展开。 */
export function resolveMetroWayfindingBrandDisplayWidth(
  element: Pick<MetroWayfindingBrandElement, 'scale' | 'svgViewBox'>,
): number {
  return (
    resolveMetroWayfindingBrandDisplayHeight(element.scale) *
    resolveMetroWayfindingBrandAspectRatio(element.svgViewBox)
  );
}

export function resolveMetroFacilityIconAssetName(
  iconId: string,
  direction?: MetroWayfindingIconDirection,
  variant?: MetroWayfindingIconVariant,
): MetroFacilityIconAssetName | undefined {
  const option = metroWayfindingIconOptions.find((item) => item.id === iconId);
  const defaultDirection = resolveMetroWayfindingFacilityDefaultDirection(iconId) ?? 'up';
  const effectiveDirection = direction ?? defaultDirection;
  // 有变种的图标（楼梯）：按「变种 × 方向」取素材，找不到再退回方向表 / 默认素材。
  const byVariant = option?.assetNameByVariantAndDirection;
  if (byVariant) {
    const effectiveVariant = variant ?? option?.defaultVariant ?? option?.variants?.[0];
    const asset = effectiveVariant ? byVariant[effectiveVariant]?.[effectiveDirection] : undefined;
    if (asset) return asset;
  }
  return option?.assetNameByDirection?.[effectiveDirection] ?? option?.assetName;
}

export function resolveMetroArrowIconAssetName(
  iconId: string,
): MetroArrowIconAssetName | undefined {
  return metroWayfindingArrowOptions.some((option) => option.id === iconId)
    ? (iconId as MetroArrowIconAssetName)
    : undefined;
}

// 图标变种选项：仅对声明了 variants 的图标（如楼梯）返回非空数组。
export function resolveMetroFacilityVariantOptions(iconId: string): MetroWayfindingIconVariant[] {
  const option = metroWayfindingIconOptions.find((item) => item.id === iconId);
  return option?.variants ? [...option.variants] : [];
}

export function resolveMetroFacilityDefaultVariant(
  iconId: string,
): MetroWayfindingIconVariant | undefined {
  const option = metroWayfindingIconOptions.find((item) => item.id === iconId);
  if (!option?.variants?.length) return undefined;
  return option.defaultVariant ?? option.variants[0];
}

export function resolveMetroFacilityVariantLabel(variant: MetroWayfindingIconVariant): string {
  return variant === 'up' ? '向上' : variant === 'down' ? '向下' : '双向';
}

// 解析「朝左素材 → 朝右素材」所用镜像轴；未声明的图标默认水平镜像。
// 楼梯是例外：它的翻转已经烘焙进 -right 素材本身（见 public/metro-facilities），
// 因此渲染时不再叠加变换，也就不会走到这里。
export function resolveMetroFacilityMirrorAxis(
  iconId: string,
  variant?: MetroWayfindingIconVariant,
): MetroWayfindingIconMirrorAxis {
  const option = metroWayfindingIconOptions.find((item) => item.id === iconId);
  if (variant && option?.mirrorAxisByVariant?.[variant]) {
    return option.mirrorAxisByVariant[variant]!;
  }
  return option?.mirrorAxis ?? 'horizontal';
}

// 把镜像轴转成 SVG 变换串，供渲染管线与面板预览共用。
export function resolveMetroFacilityMirrorTransform(
  iconId: string,
  direction: MetroWayfindingIconDirection | undefined,
  variant?: MetroWayfindingIconVariant,
): string {
  const axis = resolveMetroFacilityMirrorAxis(iconId, variant);
  return axis === 'vertical' ? 'translate(0 85) scale(1 -1)' : 'translate(85 0) scale(-1 1)';
}

// 设施图标可选方向：默认四向全集；图标声明了方向表时只暴露显式声明过的方向，
// 有变种的图标（楼梯）取所有变种方向的并集，避免出现无对应图形的方向。
export function resolveMetroFacilityDirectionOptions(
  iconId: string,
): MetroWayfindingIconDirection[] {
  const option = metroWayfindingIconOptions.find((item) => item.id === iconId);
  if (!resolveMetroWayfindingFacilityDefaultDirection(iconId)) {
    return [];
  }
  const byVariant = option?.assetNameByVariantAndDirection;
  if (byVariant) {
    return (['left', 'up', 'right', 'down'] as const).filter((direction) =>
      Object.values(byVariant).some((map) => map?.[direction] !== undefined),
    );
  }
  const byDirection = option?.assetNameByDirection;
  if (byDirection) {
    return (['left', 'up', 'right', 'down'] as const).filter(
      (direction) => byDirection[direction] !== undefined,
    );
  }
  return iconId === 'exit' ? ['left', 'up', 'right', 'down'] : ['left', 'right'];
}

export function resolveMetroFacilityDirectionLabel(
  direction: MetroWayfindingIconDirection,
): string {
  return direction === 'left'
    ? '朝左'
    : direction === 'right'
      ? '朝右'
      : direction === 'up'
        ? '向上'
        : '向下';
}

// 旧项目文件兼容：上楼 / 下楼 / 双向楼梯三选项已合并为单一“楼梯”选项。
export function migrateLegacyMetroFacilityIconId(iconId: string): string {
  if (iconId === 'stairs-down') return 'stairs';
  if (iconId === 'stairs-two-way') return 'stairs';
  // 历史版本把「男+女+轮椅」的图形误命名为“第三卫生间”并占用 third-restroom 资源名，
  // 现更正为“无障碍卫生间”（accessible-restroom）。旧工程文件按图形语义迁移，避免换图。
  if (iconId === 'third-restroom') return 'accessible-restroom';
  return iconId;
}

export function isLegacyMetroFacilityStairIconId(iconId: string): boolean {
  return iconId === 'stairs-down' || iconId === 'stairs-two-way';
}

function migrateLegacyMetroFacilityIconDirection(
  rawDirection: unknown,
  resolvedIconId: string,
): MetroWayfindingIconDirection | undefined {
  const isExplicitDirection =
    rawDirection === 'left' ||
    rawDirection === 'right' ||
    rawDirection === 'up' ||
    rawDirection === 'down';
  const direction = isExplicitDirection ? rawDirection : undefined;
  // 仅对“楼梯”生效：旧版上/下楼曾用 direction 的 up / down 表达，
  // 现在 up / down 已移交“图标变种”，方向只允许左 / 右。
  if (resolvedIconId !== 'stairs') {
    return direction;
  }
  // 旧值里的 up / down 一律作废（变种由 migrateLegacyMetroFacilityIconVariant 接管），
  // 方向回落到左（水平翻转后的图形）。
  return direction === 'right' ? 'right' : 'left';
}

// 旧图标 ID → 新版楼梯变种。
function migrateLegacyMetroFacilityIconVariant(
  rawIconId: string,
  resolvedIconId: string,
  rawDirection: unknown,
): MetroWayfindingIconVariant | undefined {
  if (resolvedIconId !== 'stairs') return undefined;
  if (rawIconId === 'stairs-down') return 'down';
  if (rawIconId === 'stairs-up') return 'up';
  if (rawIconId === 'stairs-two-way') return 'two-way';
  // 旧版 stairs 用 direction: 'up' / 'down' 表示上/下楼，需转成变种。
  if (rawIconId === 'stairs') {
    if (rawDirection === 'up') return 'up';
    if (rawDirection === 'down') return 'down';
  }
  return undefined;
}

export interface MetroWayfindingTextSegment {
  kind: 'text';
  value: string;
}

export interface MetroWayfindingLineSegment {
  kind: 'line';
  value: string;
  color: MetroWayfindingColor;
}

export interface MetroWayfindingBoxedTextSegment {
  kind: 'boxed';
  value: string;
}

export type MetroWayfindingMainSegment =
  MetroWayfindingTextSegment | MetroWayfindingLineSegment | MetroWayfindingBoxedTextSegment;

export interface MetroWayfindingMainTextRow {
  id: string;
  kind: 'main';
  segments: MetroWayfindingMainSegment[];
}

export interface MetroWayfindingSecondaryTextRow {
  id: string;
  kind: 'secondary';
  value: string;
  bold: boolean;
}

/**
 * 传统蒙古文（胡都木文）竖排行，**只用在呼和浩特本地样式**。
 *
 * - 位置：始终排在最上（蒙文 / 中文 / 英文），归一化时会被提到行首；
 * - 字号：取**主文本字号**档（`mainFontSize`），比中文行更醒目；
 * - 版式：按词分列、列自左向右、列间距约 0.9 个字号；每列整体旋转 90°；
 * - 列高：主文本行高的 1.5 倍，超出按 scaleY 上下压缩，最多 3 轮收敛。
 *
 * 竖排（`writingMode: 'vertical'`）文本元素不单独占一列，蒙文会并进副文本行
 * （见 `applyMetroWayfindingLocalStyle`）。
 */
export interface MetroWayfindingMnTextRow {
  id: string;
  kind: 'mn';
  value: string;
}

export type MetroWayfindingTextRow =
  MetroWayfindingMainTextRow | MetroWayfindingSecondaryTextRow | MetroWayfindingMnTextRow;

export function isMetroWayfindingMainTextRow(
  row: MetroWayfindingTextRow,
): row is MetroWayfindingMainTextRow {
  return row.kind === 'main';
}

export function isMetroWayfindingSecondaryTextRow(
  row: MetroWayfindingTextRow,
): row is MetroWayfindingSecondaryTextRow {
  return row.kind === 'secondary';
}

export function isMetroWayfindingMnTextRow(
  row: MetroWayfindingTextRow,
): row is MetroWayfindingMnTextRow {
  return row.kind === 'mn';
}

export function hasMetroWayfindingTextRowContent(row: MetroWayfindingTextRow): boolean {
  return row.kind === 'main'
    ? row.segments.some((segment) => segment.kind !== 'text' || segment.value.trim().length > 0)
    : row.value.trim().length > 0;
}

/** 行的排版次序：蒙文钉在最上，其余保持各自相对顺序。 */
export function sortMetroWayfindingTextRowsForLayout(
  rows: readonly MetroWayfindingTextRow[],
): MetroWayfindingTextRow[] {
  const mn = rows.filter(isMetroWayfindingMnTextRow);
  return mn.length === rows.length || mn.length === 0
    ? [...rows]
    : [...mn, ...rows.filter((row) => row.kind !== 'mn')];
}

/** 行用的字号：蒙文取**主文本字号**（比中文更醒目，Hohhot 实际牌面同口径）。 */
export function resolveMetroWayfindingTextRowFontSize(
  row: MetroWayfindingTextRow,
  metrics: Pick<MetroWayfindingTextMetrics, 'mainFontSize' | 'secondaryFontSize'>,
): number {
  return row.kind === 'secondary' ? metrics.secondaryFontSize : metrics.mainFontSize;
}

/** 行占用的高度：蒙文行取 1.5 倍主文本行高（= 列高上限）。 */
export function resolveMetroWayfindingTextRowHeight(
  row: MetroWayfindingTextRow,
  metrics: Pick<
    MetroWayfindingTextMetrics,
    'mainFontSize' | 'secondaryFontSize' | 'mnColumnHeight'
  >,
): number {
  if (row.kind === 'main') return metrics.mainFontSize;
  if (row.kind === 'mn') return metrics.mnColumnHeight;
  return metrics.secondaryFontSize;
}

/**
 * 含线路编号 chip 或方框文本的普通文本不做横向压缩：
 * 这些是固定尺寸的信息点，压窄后会变成难以辨认的细条。
 */
export function hasMetroWayfindingFixedTextSegments(element: MetroWayfindingElement): boolean {
  return (
    element.type === 'text' &&
    element.rows.some(
      (row) =>
        row.kind === 'main' &&
        row.segments.some((segment) => segment.kind === 'line' || segment.kind === 'boxed'),
    )
  );
}

/**
 * 文本元素宽度拆成固定部分（线路 chip / 方框文本）和可压缩部分（普通文字）。
 * 横向空间不足时只压缩 flexible 部分，固定信息点保持原尺寸。
 */
export interface MetroWayfindingTextWidthParts {
  fixed: number;
  flexible: number;
  total: number;
}

export function resolveMetroWayfindingTextWidthParts(
  element: MetroWayfindingTextElement,
): MetroWayfindingTextWidthParts {
  const metrics = resolveMetroWayfindingTextMetrics(element.rows, element.scale);
  let fixed = 0;
  let flexible = 0;
  for (const row of element.rows) {
    if (isMetroWayfindingMnTextRow(row)) {
      // 蒙文竖排列宽不参与横向压缩：压窄会把整列字模压成细条，改由列高上限负责收敛。
      fixed = Math.max(fixed, measureMetroWayfindingMnRowWidth(row.value, metrics.mainFontSize));
      continue;
    }
    if (row.kind !== 'main') {
      flexible = Math.max(
        flexible,
        measureMetroWayfindingSecondaryText(row.value, metrics.secondaryFontSize, row.bold),
      );
      continue;
    }
    let rowFixed = 0;
    let rowFlexible = 0;
    row.segments.forEach((segment, index) => {
      if (index > 0) rowFlexible += metrics.mainFontSize * 0.12;
      if (segment.kind === 'line') {
        rowFixed += metrics.mainFontSize * 1.12;
      } else if (segment.kind === 'boxed') {
        rowFixed += Math.max(
          metrics.mainFontSize * 1.05,
          estimateMetroWayfindingTextWidth(segment.value, metrics.mainFontSize) +
            metrics.mainFontSize * 0.32,
        );
      } else {
        rowFlexible += estimateMetroWayfindingTextWidth(segment.value, metrics.mainFontSize);
      }
    });
    fixed = Math.max(fixed, rowFixed);
    flexible = Math.max(flexible, rowFlexible);
  }
  return { fixed, flexible, total: fixed + flexible };
}

export type MetroWayfindingFrameShape = 'none' | 'rectangle' | 'circle';
/**
 * 大文本外框形状。
 *
 * 历史上曾有第 4 种「竖条矩形」(`verticalBar`)，现已合并回矩形：用矩形 + 宽高比
 * （0.66 ≈ 原窄条）与「动态宽度」开关表达。旧存档里的 `verticalBar` 在归一化时
 * 自动迁移成矩形（宽高比 56/85、关闭动态宽度）。保留该别名是为了外部引用不中断。
 */
export type MetroWayfindingLargeTextFrameShape = MetroWayfindingFrameShape;
export type MetroWayfindingFrameFillMode = 'none' | 'inverse' | 'color';
export type MetroWayfindingCombinationFillMode = MetroWayfindingFrameFillMode | 'stripe';
export type MetroWayfindingCombinationStripePosition = 'left' | 'right' | 'bottom';

export interface MetroWayfindingFacilityElement {
  id: string;
  type: 'facility';
  iconId: string;
  /** 图标缩放，1 = 撑满 128px 高度；默认 85/128 = 原始大小。 */
  scale?: number;
  direction?: MetroWayfindingIconDirection;
  // 仅对有变种的图标（如楼梯：双向 / 向上 / 向下）有意义。
  variant?: MetroWayfindingIconVariant;
  frameShape: MetroWayfindingFrameShape;
  frameFillMode: MetroWayfindingFrameFillMode;
  frameFillColor?: MetroWayfindingColor;
  frameStroke: boolean;
  backgroundColor?: MetroWayfindingColor;
  foregroundColor?: MetroWayfindingColor;
}

export interface MetroWayfindingArrowElement {
  id: string;
  type: 'arrow';
  iconId: string;
  /** 图标缩放，1 = 撑满 128px 高度；默认 85/128 = 原始大小。 */
  scale?: number;
  /**
   * 箭头样式（序列化值保持 `modern` / `classic` 不变，旧工程照常打开）：
   * - `modern` = **15 方向**箭头（`public/metro-arrows/*.svg`，8 个方位 + 4 个转弯 + 2 个掉头 + 禁行）；
   * - `classic` = **8 方向**箭头（内置路径绘制）。
   * UI 上不再叫「新版 / 旧版」。
   */
  style?: MetroWayfindingArrowStyle;
  framed: boolean;
  frameFillMode: MetroWayfindingFrameFillMode;
  frameFillColor?: MetroWayfindingColor;
  frameStroke: boolean;
  backgroundColor?: MetroWayfindingColor;
  foregroundColor?: MetroWayfindingColor;
}

/**
 * 文字元素可选字体（2026-12-01 用户指定）：
 * - `chill-jinshu-song`：仓库打包的「扁平宋体」`YctChillJinshuSong`（怀旧楼栋地名模板同款），
 *   香港站名 / 线名用它与港铁宋体近似；其它城市不设置，保持 HarmonyOS Sans。
 */
export type MetroWayfindingTextFontFamily = 'chill-jinshu-song';

export interface MetroWayfindingTextElement {
  id: string;
  type: 'text';
  align: MetroWayfindingTextAlign;
  writingMode: MetroWayfindingTextWritingMode;
  /** 字号倍数，1 = 默认；会同时影响文字内容和占位宽高。 */
  scale?: number;
  rows: MetroWayfindingTextRow[];
  backgroundColor?: MetroWayfindingColor;
  foregroundColor?: MetroWayfindingColor;
  /** 可选字体；缺省 = HarmonyOS Sans（中文）/ Arial（拉丁）。 */
  fontFamily?: MetroWayfindingTextFontFamily;
}

export interface MetroWayfindingTextMetrics {
  mainFontSize: number;
  secondaryFontSize: number;
  spacing: number;
  contentHeight: number;
  /** 蒙文竖排一列的高度上限（主文本行高 × 1.5）；没有蒙文行时仅作参考值。 */
  mnColumnHeight: number;
}

/**
 * 大文本里**任意位置**的下角标（`oth@two` 这类角标素材、或用户手动插入）。
 * `at` 以 `value` 的**码点下标**计：0 = 正文开头，码点数 = 正文末尾。
 */
export interface MetroWayfindingLargeTextSuffix {
  at: number;
  value: string;
}

/** 大文本切成的片段序列：正文块与下角标交替，供渲染 / 宽度估算 / 编辑 UI 使用。 */
export interface MetroWayfindingLargeTextRun {
  kind: 'text' | 'suffix';
  value: string;
}

export interface MetroWayfindingLargeTextElement {
  id: string;
  type: 'largeText';
  value: string;
  /** 字号倍数，1 = 默认。 */
  scale?: number;
  /** 仅作**旧存档兜底**：恒等于「末尾」那一个下角标。新数据一律写 `suffixes`。 */
  suffix: string;
  /**
   * 任意位置的下角标列表，按 `at` 升序。
   * 读取**必须**走 `resolveMetroLargeTextSuffixes`——它会把 legacy `suffix`
   * 兜底成末尾一项，并做排序 / 越界收敛。直接读 `element.suffix` 会丢掉中间角标。
   */
  suffixes?: MetroWayfindingLargeTextSuffix[];
  /** 外框形状：无 / 矩形 / 圆形。旧版「竖条矩形」已并入矩形（见 frameAspectRatio）。 */
  frameShape: MetroWayfindingLargeTextFrameShape;
  /**
   * 矩形外框是否「动态宽度」：true（默认）时宽度随文字内容增长，短内容时保持
   * `frameAspectRatio × 外框高` 的基础宽度；false 时宽度固定为基础宽度，
   * 超宽内容由渲染层水平压缩。仅 `frameShape === 'rectangle'` 生效。
   */
  frameDynamicWidth?: boolean;
  /**
   * 矩形外框宽高比（宽 / 高），仅 rectangle 生效；缺省 1（85×85）。
   * 0.66 约等于旧版「竖条矩形」的 56×85。
   */
  frameAspectRatio?: number;
  frameFillMode: MetroWayfindingFrameFillMode;
  frameFillColor?: MetroWayfindingColor;
  frameStroke: boolean;
  backgroundColor?: MetroWayfindingColor;
  foregroundColor?: MetroWayfindingColor;
}

export interface MetroWayfindingSpaceElement {
  id: string;
  type: 'space';
  mode: MetroWayfindingSpaceMode;
  units: number;
  backgroundColor?: MetroWayfindingColor;
  foregroundColor?: MetroWayfindingColor;
}

export interface MetroWayfindingDividerElement {
  id: string;
  type: 'divider';
  backgroundColor?: MetroWayfindingColor;
  foregroundColor?: MetroWayfindingColor;
}

/** 运营单位标志类型：图形徽标（logo）或完整字标（wordmark）。 */
export type MetroWayfindingBrandKind = 'logo' | 'wordmark';

/**
 * 运营单位标志元素（logo / wordmark）。
 *
 * 与设施图标一样是「行内固定尺寸元素」，但素材不来自 public 资源，而是把
 * 运营单位资料里的 `viewBox + 内部片段` 直接固化在元素里、内嵌渲染：
 * - 牌面工程文件因而自包含，换设备 / 离线导出都不缺图；
 * - 内置品牌全部用 `currentColor`，渲染时注入牌面前景色，深浅底都可见。
 */
export interface MetroWayfindingBrandElement {
  id: string;
  type: 'brand';
  brandKind: MetroWayfindingBrandKind;
  /** 来源运营单位 id / 名称：用于图层树、摘要与属性面板展示（资产已固化）。 */
  operatorId?: string;
  operatorName?: string;
  svgViewBox: string;
  svgContent: string;
  /** 缩放，1 = 撑满 128px 高度；默认 0.5 约半高。 */
  scale?: number;
  /**
   * 单色染色：为 true 时渲染阶段把标志里所有显式颜色（品牌色）覆盖成牌面前景色，
   * 得到一枚单色标识；默认 false，保留素材自带的品牌色。
   */
  tint?: boolean;
  backgroundColor?: MetroWayfindingColor;
  foregroundColor?: MetroWayfindingColor;
}

export type MetroWayfindingCombinationChild =
  | MetroWayfindingFacilityElement
  | MetroWayfindingArrowElement
  | MetroWayfindingTextElement
  | MetroWayfindingLargeTextElement
  | MetroWayfindingSpaceElement;

/**
 * 组合框外框（`type: 'combination'`）也支持「动态宽度 / 宽高比」，口径对齐带框大文本：
 * - 外框高度恒为 {@link METRO_WAYFINDING_HEIGHT}（128px，随 scale 缩放）；
 * - 宽高比 = 外框宽 / 外框高，默认 1（128×128 固定正方形），范围 0.35–4；
 * - 动态宽度开启（默认）：宽度 = max(128 × 宽高比, 内容宽)，随内容增长；
 * - 关闭动态宽度：宽度固定为 128 × 宽高比，内容超宽时整组水平压缩（下限 0.4）。
 * 用于「组合线路标是固定正方形」的导视牌：关闭动态宽度 + 宽高比 1 即 85×85（0.66 缩放后）。
 */
export interface MetroWayfindingCombinationElement {
  id: string;
  type: 'combination';
  scale: number;
  children: MetroWayfindingCombinationChild[];
  /** 组合框外框是否「动态宽度」：缺省 true；false 时固定为「128 × 宽高比」。 */
  frameDynamicWidth?: boolean;
  /** 组合框外框宽高比（宽 / 高），仅关闭动态宽度或计算基础宽度时生效；缺省 1。 */
  frameAspectRatio?: number;
  frameFillMode: MetroWayfindingCombinationFillMode;
  frameFillColor?: MetroWayfindingColor;
  frameStroke: boolean;
  stripePosition: MetroWayfindingCombinationStripePosition;
  backgroundColor?: MetroWayfindingColor;
  foregroundColor?: MetroWayfindingColor;
}

export type MetroWayfindingElement =
  | MetroWayfindingFacilityElement
  | MetroWayfindingArrowElement
  | MetroWayfindingTextElement
  | MetroWayfindingLargeTextElement
  | MetroWayfindingSpaceElement
  | MetroWayfindingDividerElement
  | MetroWayfindingBrandElement
  | MetroWayfindingCombinationElement;

export type MetroWayfindingLayoutMode = 'single' | 'double' | 'vertical';

export interface MetroWayfindingLayout {
  backgroundColor: MetroWayfindingColor;
  foregroundColor: MetroWayfindingColor;
  mode: MetroWayfindingLayoutMode;
  dividerBetweenRows: boolean;
  /** 首边距（横向左侧 / 竖向顶部）开关，默认开。 */
  paddingStart?: boolean;
  /** 尾边距（横向右侧 / 竖向底部）开关，默认开。 */
  paddingEnd?: boolean;
  rows: MetroWayfindingElement[][];
}

export interface MetroWayfindingProjectCanvas {
  widthM: number;
  heightM: number;
  pxPerMeter: number;
  alignToTile: boolean;
  tileSizePx: number;
}

export interface MetroWayfindingProjectFile {
  format: typeof METRO_WAYFINDING_PROJECT_FORMAT;
  schemaVersion: typeof METRO_WAYFINDING_PROJECT_SCHEMA_VERSION;
  template: {
    id: string;
    version: number;
  };
  canvas: MetroWayfindingProjectCanvas;
  layout: MetroWayfindingLayout;
  exportedAt: string;
}

export interface MetroWayfindingRowContextDefaults {
  textAlign: MetroWayfindingTextAlign;
  facilityDirection?: MetroWayfindingIconDirection;
}

const metroWayfindingLeftBoundaryArrows = new Set([
  'west',
  'north-west',
  'south-west',
  'u-turn-left',
  'turn-left-up',
  'turn-left-down',
]);
const metroWayfindingRightBoundaryArrows = new Set([
  'east',
  'north-east',
  'south-east',
  'u-turn-right',
  'turn-right-up',
  'turn-right-down',
]);

export function resolveMetroWayfindingFacilityDefaultDirection(
  iconId: string,
): MetroWayfindingIconDirection | undefined {
  if (iconId === 'exit') return 'up';
  // 这些图标的素材有明确朝向，默认朝左（水平翻转后的图形）。
  if (['stairs', 'escalator', 'wheelchair-lift', 'wheelchair'].includes(iconId)) {
    return 'left';
  }
  return undefined;
}

export function resolveMetroWayfindingArrowBoundarySide(
  iconId: string,
): 'left' | 'right' | 'up' | undefined {
  if (metroWayfindingLeftBoundaryArrows.has(iconId)) return 'left';
  if (metroWayfindingRightBoundaryArrows.has(iconId)) return 'right';
  if (iconId === 'north') return 'up';
  return undefined;
}

export function resolveMetroWayfindingRowContextDefaults(
  row: readonly MetroWayfindingElement[],
  index: number,
): MetroWayfindingRowContextDefaults {
  return resolveMetroWayfindingContextDefaults(row, index - 1, index + 1);
}

export function resolveMetroWayfindingInsertionContextDefaults(
  row: readonly MetroWayfindingElement[],
  insertionIndex: number,
): MetroWayfindingRowContextDefaults {
  const normalizedIndex = Math.max(0, Math.min(row.length, insertionIndex));
  return resolveMetroWayfindingContextDefaults(row, normalizedIndex - 1, normalizedIndex);
}

function resolveMetroWayfindingContextDefaults(
  row: readonly MetroWayfindingElement[],
  previousStartIndex: number,
  nextStartIndex: number,
): MetroWayfindingRowContextDefaults {
  const previousFlexIndex = findPreviousFlexSpaceIndex(row, previousStartIndex);
  const nextFlexIndex = findNextFlexSpaceIndex(row, nextStartIndex);
  const previousArrow = findPreviousArrowBeforeFlex(row, previousStartIndex);
  const nextArrow = findNextArrowBeforeFlex(row, nextStartIndex);
  const previousArrowSide = previousArrow
    ? resolveMetroWayfindingArrowBoundarySide(previousArrow.iconId)
    : undefined;
  const nextArrowSide = nextArrow
    ? resolveMetroWayfindingArrowBoundarySide(nextArrow.iconId)
    : undefined;

  if (nextFlexIndex >= 0 && previousArrowSide === 'left') {
    return { textAlign: 'left', facilityDirection: 'left' };
  }
  if (nextFlexIndex >= 0 && previousArrowSide === 'up') {
    return { textAlign: 'left' };
  }
  if (previousFlexIndex >= 0 && nextArrowSide === 'right') {
    return { textAlign: 'right', facilityDirection: 'right' };
  }
  if (previousFlexIndex >= 0 && nextArrowSide === 'up') {
    return { textAlign: 'right' };
  }
  return { textAlign: 'center' };
}

export function applyMetroWayfindingRowContextDefaults(
  row: readonly MetroWayfindingElement[],
): MetroWayfindingElement[] {
  return row.map((element, index) => {
    const defaults = resolveMetroWayfindingRowContextDefaults(row, index);
    if (element.type === 'text') {
      return { ...element, align: defaults.textAlign };
    }
    if (element.type === 'facility') {
      const fallbackDirection = resolveMetroWayfindingFacilityDefaultDirection(element.iconId);
      if (!fallbackDirection) return element;
      return {
        ...element,
        direction: element.direction ?? defaults.facilityDirection ?? fallbackDirection,
      };
    }
    return element;
  });
}

function findPreviousFlexSpaceIndex(
  row: readonly MetroWayfindingElement[],
  startIndex: number,
): number {
  for (let cursor = Math.min(startIndex, row.length - 1); cursor >= 0; cursor -= 1) {
    const element = row[cursor];
    if (element?.type === 'space' && element.mode === 'flex') return cursor;
    if (element?.type === 'arrow') return -1;
  }
  return -1;
}

function findNextFlexSpaceIndex(
  row: readonly MetroWayfindingElement[],
  startIndex: number,
): number {
  for (let cursor = Math.max(startIndex, 0); cursor < row.length; cursor += 1) {
    const element = row[cursor];
    if (element?.type === 'space' && element.mode === 'flex') return cursor;
    if (element?.type === 'arrow') return -1;
  }
  return -1;
}

function findPreviousArrowBeforeFlex(
  row: readonly MetroWayfindingElement[],
  startIndex: number,
): MetroWayfindingArrowElement | undefined {
  for (let cursor = Math.min(startIndex, row.length - 1); cursor >= 0; cursor -= 1) {
    const element = row[cursor];
    if (element?.type === 'space' && element.mode === 'flex') return undefined;
    if (element?.type === 'arrow') return element;
  }
  return undefined;
}

function findNextArrowBeforeFlex(
  row: readonly MetroWayfindingElement[],
  startIndex: number,
): MetroWayfindingArrowElement | undefined {
  for (let cursor = Math.max(startIndex, 0); cursor < row.length; cursor += 1) {
    const element = row[cursor];
    if (element?.type === 'space' && element.mode === 'flex') return undefined;
    if (element?.type === 'arrow') return element;
  }
  return undefined;
}

export interface MetroWayfindingLayoutSummaryRow {
  label: string;
  content: string;
}

export interface MetroWayfindingLayoutSummary {
  modeLabel: string;
  sizeLabel: string;
  rows: MetroWayfindingLayoutSummaryRow[];
}

export interface MetroWayfindingLayoutSizing {
  elementWidths: number[];
  /** 每个文本元素的固定宽度（线路 chip / 方框文本）。 */
  textFixedWidths: number[];
  /** 每个文本元素的可压缩宽度（普通主/副文本）。 */
  textFlexibleWidths: number[];
  flexWidth: number;
  textScaleX: number;
  layoutScale: number;
  totalDisplayWidth: number;
  isWidthInsufficient: boolean;
  hasUnresolvedOverflow: boolean;
}

export interface MetroWayfindingVerticalLayoutSizing {
  elementHeights: number[];
  flexHeight: number;
  textScaleY: number;
  totalDisplayHeight: number;
  isHeightInsufficient: boolean;
}

export interface MetroWayfindingCombinationSizing {
  width: number;
  contentX: number;
  contentWidth: number;
  elementWidths: number[];
  flexWidth: number;
  textScaleX: number;
  layoutScale: number;
  totalDisplayWidth: number;
}

/** 模板库样式：默认新版 / 做过微调的旧版。 */
export type MetroWayfindingTemplateStyle = 'modern' | 'classic';

const classicArrowIconIdByModernIconId: Record<string, string> = {
  west: 'west',
  'north-west': 'north-west',
  north: 'north',
  'north-east': 'north-east',
  east: 'east',
  'south-east': 'south-east',
  south: 'south',
  'south-west': 'south-west',
  'turn-left-up': 'north-west',
  'turn-left-down': 'south-west',
  'turn-right-up': 'north-east',
  'turn-right-down': 'south-east',
  'u-turn-left': 'west',
  'u-turn-right': 'east',
  'no-entry': 'west',
};

function collectMetroLineColors(layout: MetroWayfindingLayout): Set<string> {
  const colors = new Set<string>();
  const visit = (element: MetroWayfindingElement) => {
    if (element.type === 'text') {
      for (const row of element.rows) {
        if (row.kind === 'main') {
          for (const segment of row.segments) {
            if (segment.kind === 'line') colors.add(segment.color);
          }
        }
      }
      return;
    }
    if (element.type === 'combination') {
      element.children.forEach(visit);
    }
  };
  layout.rows.forEach((row) => row.forEach(visit));
  return new Set(Array.from(colors).map((color) => color.toUpperCase()));
}

/**
 * 是否「只写出口 / EXIT」的纯标注文本（如模板里的「出口 / EXIT」小字）。
 *
 * 旧版微调与北京经典本地样式都会删掉这类文本：绿色出口字标本身就带 EXIT 字样，
 * 再排一行「出口 / EXIT」会重复。
 */
export function isMetroWayfindingExitOnlyTextElement(element: MetroWayfindingElement): boolean {
  if (element.type !== 'text') return false;
  // 蒙文行是同内容的译文，不参与「是否只写出口」的判定，否则本地样式会把标签留下。
  const values = element.rows
    .filter((row) => !isMetroWayfindingMnTextRow(row))
    .flatMap((row) =>
      row.kind === 'main' ? row.segments.map((segment) => segment.value) : [row.value],
    );
  return (
    values.some((value) => value.trim()) &&
    values.every((value) => !value.trim() || /^(?:出口|exit)$/iu.test(value.trim()))
  );
}

/**
 * 把模板库示例切换成旧版微调样式：
 * 箭头改 8 方向、出口改绿底旧图标并去掉出口/EXIT 文本、单线路地铁图标用线路色。
 */
export function applyMetroWayfindingTemplateStyle(
  layout: MetroWayfindingLayout,
  style: MetroWayfindingTemplateStyle,
  options: {
    remark?: string;
    lineColor?: string;
    exitSides?: {
      left: Array<{ code: string; description?: string; hasAccessibleElevator?: boolean }>;
      right: Array<{ code: string; description?: string; hasAccessibleElevator?: boolean }>;
    };
    currentExits?: Array<{
      code: string;
      description?: string;
      hasAccessibleElevator?: boolean;
    }>;
  } = {},
): MetroWayfindingLayout {
  if (style !== 'classic') {
    return layout;
  }
  const lineColors = collectMetroLineColors(layout);
  const singleLineColor =
    options.lineColor ?? (lineColors.size === 1 ? Array.from(lineColors)[0] : undefined);
  const mapElement = (element: MetroWayfindingElement): MetroWayfindingElement | undefined => {
    if (isMetroWayfindingExitOnlyTextElement(element)) {
      return undefined;
    }
    if (element.type === 'arrow') {
      return {
        ...element,
        style: 'classic',
        iconId: classicArrowIconIdByModernIconId[element.iconId] ?? 'south-west',
        scale: 0.9,
        // 旧版微调只把箭头改黄，文字和其他图标继续继承牌面前景色。
        foregroundColor: '#F2C94C',
      };
    }
    if (element.type === 'facility') {
      if (element.iconId === 'exit') {
        return {
          ...element,
          iconId: 'exit-classic',
          scale: 0.9,
          direction: undefined,
          frameShape: 'none',
          frameFillMode: 'none',
          frameStroke: false,
          backgroundColor: '#009F3C',
          foregroundColor: '#FFFFFF',
        };
      }
      if (element.iconId === 'subway' && singleLineColor) {
        return {
          ...element,
          // 背景继续跟随导视牌；线路色填到图标外框上。
          backgroundColor: undefined,
          frameShape: element.frameShape === 'none' ? 'rectangle' : element.frameShape,
          frameFillMode: 'color',
          frameFillColor: singleLineColor,
          frameStroke: true,
        };
      }
      return element;
    }
    if (element.type === 'combination') {
      const children = element.children
        .map((child) => mapElement(child))
        .filter((child): child is MetroWayfindingElement => Boolean(child));
      if (children.length === 0) {
        return undefined;
      }
      return { ...element, children: children as MetroWayfindingCombinationChild[] };
    }
    return element;
  };
  const styledRows = layout.rows.map((row) =>
    row.flatMap((element) => {
      const mapped = mapElement(element);
      return mapped ? [mapped] : [];
    }),
  );
  const normalizeClassicGroupCode = (code: string): string => {
    const match = /^([A-Za-z])(\d+)$/u.exec(code.trim());
    return match && match[1]!.toUpperCase() !== 'L' ? match[1]!.toUpperCase() : code.trim();
  };
  const mergedClassicExits = (() => {
    const byCode = new Map<string, { code: string; description?: string }>();
    for (const exit of options.currentExits ?? []) {
      const code = normalizeClassicGroupCode(exit.code);
      const current = byCode.get(code);
      const isBase = /^[A-Za-z]$/u.test(exit.code.trim());
      if (!current || (isBase && /^[A-Za-z]\d+$/u.test(current.code))) {
        byCode.set(code, { code, description: exit.description?.trim() });
      }
    }
    const seenDescriptions = new Set<string>();
    return Array.from(byCode.values()).map((exit) => {
      const description = exit.description?.trim() ?? '';
      if (!description || seenDescriptions.has(description)) {
        return { ...exit, description: '' };
      }
      seenDescriptions.add(description);
      return exit;
    });
  })();
  const makeClassicDescriptionGroups = (): MetroWayfindingTextElement[] => {
    const groups: MetroWayfindingTextElement[] = [];
    for (let start = 0; start < mergedClassicExits.length; start += 2) {
      const chunk = mergedClassicExits.slice(start, start + 2);
      const rows: MetroWayfindingTextRow[] = [0, 1].map((rowIndex) => ({
        id: `classic-description-${start}-${rowIndex}`,
        kind: 'main',
        segments:
          chunk[rowIndex] === undefined
            ? [{ kind: 'text', value: '' }]
            : [
                { kind: 'boxed', value: chunk[rowIndex]!.code },
                ...(chunk[rowIndex]!.description
                  ? [{ kind: 'text' as const, value: chunk[rowIndex]!.description }]
                  : []),
              ],
      }));
      groups.push({
        id: `classic-description-group-${start}`,
        type: 'text',
        align: 'left',
        writingMode: 'horizontal',
        rows,
      });
    }
    return groups;
  };
  if (options.remark === '双侧出口编号') {
    // 旧版双侧出口：两边保留绿底出字标（位于箭头和出口文本之间），中间保留分割线；
    // 连续大文本出口编号换成「双行方框编号 + 描述」，并按站厅侧补电梯图标。
    const classicElevator = (id: string): MetroWayfindingFacilityElement => ({
      id,
      type: 'facility',
      iconId: 'elevator',
      scale: METRO_WAYFINDING_ICON_SCALE_DEFAULT,
      frameShape: 'rectangle',
      frameFillMode: 'none',
      frameStroke: false,
    });
    const isExitSlot = (
      element: MetroWayfindingElement,
    ): element is MetroWayfindingLargeTextElement =>
      element.type === 'largeText' &&
      element.frameShape === 'rectangle' &&
      /^[A-Za-z]\d*$/u.test(element.value);
    const makeDescriptionGroup = (
      side: 'left' | 'right',
      codes: string[],
      id: string,
    ): MetroWayfindingTextElement => {
      const infos =
        side === 'left' ? (options.exitSides?.left ?? []) : (options.exitSides?.right ?? []);
      const infoByCode = new Map(infos.map((info) => [info.code, info]));
      const rows: MetroWayfindingTextRow[] = [[], []].map((_unused, rowIndex) => ({
        id: `${id}-row-${rowIndex}`,
        kind: 'main',
        segments: [],
      }));
      codes.forEach((code, index) => {
        const info = infoByCode.get(code);
        const description = info?.description?.trim() ?? '';
        const target = rows[index % 2] as MetroWayfindingMainTextRow;
        if (side === 'right' && description) {
          target.segments.push({ kind: 'text', value: description });
          target.segments.push({ kind: 'boxed', value: code });
        } else {
          target.segments.push({ kind: 'boxed', value: code });
          if (description) {
            target.segments.push({ kind: 'text', value: description });
          }
        }
      });
      return {
        id,
        type: 'text',
        align: side,
        writingMode: 'horizontal',
        // 每组固定两行；只有一侧一个出口时第二行也保留为空主文本行。
        rows: rows.map((row, index) => ({
          ...row,
          id: `${id}-row-${index}`,
          segments:
            (row as MetroWayfindingMainTextRow).segments.length > 0
              ? (row as MetroWayfindingMainTextRow).segments
              : [{ kind: 'text', value: '' }],
        })),
      };
    };
    return {
      ...layout,
      rows: styledRows.map((row) => {
        const output: MetroWayfindingElement[] = [];
        let sideIndex = 0;
        const leftElevator = options.exitSides?.left.some((exit) => exit.hasAccessibleElevator);
        const rightElevator = options.exitSides?.right.some((exit) => exit.hasAccessibleElevator);
        for (let index = 0; index < row.length; index += 1) {
          const element = row[index]!;
          if (element.type === 'facility' && element.iconId === 'exit-classic') {
            // 绿底出字标保持在箭头与出口文本之间；设施图标挪到出口文本与中间分割线之间。
            output.push(element);
            continue;
          }
          if (element.type === 'divider') {
            if (leftElevator) {
              output.push(classicElevator(`classic-left-elevator-${element.id}`));
            }
            output.push(element);
            if (rightElevator) {
              output.push(classicElevator(`classic-right-elevator-${element.id}`));
            }
            continue;
          }
          if (isExitSlot(element)) {
            const codes: string[] = [];
            while (index < row.length && isExitSlot(row[index]!)) {
              codes.push((row[index] as MetroWayfindingLargeTextElement).value);
              index += 1;
            }
            index -= 1;
            output.push(
              makeDescriptionGroup(
                sideIndex === 0 ? 'left' : 'right',
                codes,
                `classic-exit-group-${sideIndex}`,
              ),
            );
            sideIndex += 1;
            continue;
          }
          output.push(element);
        }
        return output;
      }),
    };
  }
  if (options.remark === '出口与上楼') {
    const groups = makeClassicDescriptionGroups();
    return {
      ...layout,
      rows: styledRows.map((row) => {
        const output: MetroWayfindingElement[] = [];
        let inserted = false;
        for (const element of row) {
          output.push(element);
          if (!inserted && element.type === 'facility' && element.iconId === 'exit-classic') {
            output.push(...groups);
            if (groups.length > 0) {
              output.push({
                id: 'classic-exit-description-space',
                type: 'space',
                mode: 'flex',
                units: 1,
              });
            }
            inserted = true;
          }
        }
        return output;
      }),
    };
  }
  return { ...layout, rows: styledRows };
}

export const emptyMetroWayfindingLayout: MetroWayfindingLayout = {
  backgroundColor: METRO_WAYFINDING_BACKGROUND,
  foregroundColor: METRO_WAYFINDING_FOREGROUND,
  mode: 'single',
  dividerBetweenRows: false,
  paddingStart: true,
  paddingEnd: true,
  rows: [[]],
};

/** 首/尾边距开关换算成实际像素；缺省都打开。 */
export function resolveMetroWayfindingLayoutPadding(
  layout?: Pick<MetroWayfindingLayout, 'paddingStart' | 'paddingEnd'>,
): { start: number; end: number } {
  return {
    start: layout?.paddingStart === false ? 0 : METRO_WAYFINDING_PADDING,
    end: layout?.paddingEnd === false ? 0 : METRO_WAYFINDING_PADDING,
  };
}

export function createMetroWayfindingId(prefix = 'metro'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createMetroWayfindingTextRow(
  kind: MetroWayfindingTextRow['kind'],
): MetroWayfindingTextRow {
  if (kind === 'main') {
    return {
      id: createMetroWayfindingId('text-main'),
      kind,
      segments: [{ kind: 'text', value: '' }],
    };
  }
  if (kind === 'mn') {
    return { id: createMetroWayfindingId('text-mn'), kind, value: '' };
  }
  return { id: createMetroWayfindingId('text-secondary'), kind, value: '', bold: false };
}

/**
 * 给文本元素写入蒙文行（钉在最上）。
 *
 * - `mnValue` 为空 → 不插行；元素里原有的蒙文行也会被去掉（幂等，可反复套样式）；
 * - 已有蒙文行 → 复用其 id 只改文案，避免每次重画换 id。
 */
export function withMetroWayfindingMnTextRow(
  element: MetroWayfindingTextElement,
  mnValue: string,
): MetroWayfindingTextElement {
  const value = mnValue.trim();
  const otherRows = element.rows.filter((row) => !isMetroWayfindingMnTextRow(row));
  if (!value) {
    return otherRows.length === element.rows.length ? element : { ...element, rows: otherRows };
  }
  const existing = element.rows.find(isMetroWayfindingMnTextRow);
  const row: MetroWayfindingMnTextRow = {
    id: existing?.id ?? createMetroWayfindingId('text-mn'),
    kind: 'mn',
    value,
  };
  return { ...element, rows: [row, ...otherRows] };
}

/**
 * 蒙文行在两种版式下的排法不同，渲染层按 `writingMode` 分支处理：
 * - 横排（`horizontal`）：按词分列、列自左向右、列高 = 主文本行高 × 1.5；
 * - 竖排（`vertical`）：整句连写成**一根竖列**（竖排元素里每行就是一列，
 *   「一词一列」放到 128px 宽的竖向牌面会把整块挤到不及一半），超出牌面高度按 scaleY 压缩。
 * 两者共用同一个 `kind: 'mn'` 行，不另建一套数据。
 */
export function duplicateMetroWayfindingElement(
  element: MetroWayfindingElement,
): MetroWayfindingElement {
  if (element.type === 'combination') {
    return {
      ...element,
      id: createMetroWayfindingId(element.type),
      children: element.children.map(
        (child) => duplicateMetroWayfindingElement(child) as MetroWayfindingCombinationChild,
      ),
    };
  }
  if (element.type !== 'text') {
    return { ...element, id: createMetroWayfindingId(element.type) };
  }
  return {
    ...element,
    id: createMetroWayfindingId(element.type),
    rows: element.rows.map((row) => {
      if (isMetroWayfindingMainTextRow(row)) {
        return {
          ...row,
          id: createMetroWayfindingId('text-main'),
          segments: row.segments.map((segment) => ({ ...segment })),
        };
      }
      if (isMetroWayfindingMnTextRow(row)) {
        return { ...row, id: createMetroWayfindingId('text-mn') };
      }
      return { ...row, id: createMetroWayfindingId('text-secondary') };
    }),
  };
}

export function resolveMetroWayfindingTextMetrics(
  rows: MetroWayfindingTextRow[],
  scale = METRO_WAYFINDING_TEXT_SCALE_DEFAULT,
): MetroWayfindingTextMetrics {
  const factor = normalizeMetroWayfindingTextScale(scale);
  const mainRowCount = rows.filter(isMetroWayfindingMainTextRow).length;
  const mnRowCount = rows.filter(isMetroWayfindingMnTextRow).length;
  const secondaryRowCount = rows.length - mainRowCount - mnRowCount;
  // 高度预算按「主行 1 + 副行 2/3 + 蒙文行 1.5」累加：蒙文行是竖排列，占高固定为主行 1.5 倍，
  // 不随字数变化，与 CGo hohhot 的固定 1.5 汉字高一致。
  const heightFactor =
    mainRowCount +
    (secondaryRowCount * 2) / 3 +
    mnRowCount * METRO_WAYFINDING_MN_COLUMN_HEIGHT_FACTOR +
    (Math.max(rows.length, 1) + 1) / 6;
  const mainFontSize = (METRO_WAYFINDING_TEXT_HEIGHT / Math.max(heightFactor, 1 / 3)) * factor;
  return {
    mainFontSize,
    secondaryFontSize: Math.min(
      METRO_WAYFINDING_SECONDARY_TEXT_MAX_HEIGHT * factor,
      (mainFontSize * 2) / 3,
    ),
    spacing: (mainFontSize / 6) * 1,
    contentHeight: METRO_WAYFINDING_TEXT_HEIGHT * factor,
    mnColumnHeight: mainFontSize * METRO_WAYFINDING_MN_COLUMN_HEIGHT_FACTOR,
  };
}

export function resolveMetroWayfindingLayoutSizing(
  elements: MetroWayfindingElement[],
  canvasWidth: number,
  padding: { start: number; end: number } = {
    start: METRO_WAYFINDING_PADDING,
    end: METRO_WAYFINDING_PADDING,
  },
): MetroWayfindingLayoutSizing {
  const safeCanvasWidth = Math.max(Number.isFinite(canvasWidth) ? canvasWidth : 0, 0);
  const innerWidth = Math.max(0, safeCanvasWidth - padding.start - padding.end);
  const naturalElementWidths = elements.map(resolveMetroWayfindingElementWidth);
  const textFixedWidths = elements.map(() => 0);
  const textFlexibleWidths = elements.map(() => 0);
  const gapWidth = Math.max(elements.length - 1, 0) * METRO_WAYFINDING_GAP;
  let textWidth = 0;
  let nonTextWidth = 0;
  let flexCount = 0;
  /** 行内是否有「按自身框决定尺寸」的元素（组合框 / 带框大文字）：它们不参与行级横向压缩。 */
  let hasFrameElement = false;
  const flexibleCombinationIndexes: number[] = [];

  elements.forEach((element, index) => {
    if (element.type === 'space' && element.mode === 'flex') {
      flexCount += 1;
    } else if (element.type === 'largeText' && element.frameShape !== 'none') {
      // 带方框/圆框的大文本按**框本身**决定尺寸：
      // - 动态宽度（矩形默认）：框宽随内容增长，不参与行级横向压缩；
      // - 固定宽度：框宽固定，内容超出时由渲染层按框内宽度压缩。
      // 两种情况都不该被「本行剩余宽度」统一压扁。
      hasFrameElement = true;
      nonTextWidth += naturalElementWidths[index] ?? 0;
    } else if (element.type === 'text') {
      const parts = resolveMetroWayfindingTextWidthParts(element);
      textFixedWidths[index] = parts.fixed;
      textFlexibleWidths[index] = parts.flexible;
      // 固定段（线路 chip / 方框文本）始终不压；普通主/副文本分配到压缩宽度。
      nonTextWidth += parts.fixed;
      textWidth += parts.flexible;
    } else if (element.type === 'combination') {
      // 组合框同理：是否横向压缩由组合框自身决定（动态宽度不压、固定宽度压框内内容），
      // 不再按行剩余宽度统一缩放整块框。
      hasFrameElement = true;
      nonTextWidth += naturalElementWidths[index] ?? 0;
      if (element.children.some((child) => child.type === 'space' && child.mode === 'flex')) {
        flexibleCombinationIndexes.push(index);
      }
    } else if (element.type === 'largeText') {
      // 无框大文本仍按普通文字处理（内容可随行宽压缩）。
      textWidth += naturalElementWidths[index] ?? 0;
    } else {
      nonTextWidth += naturalElementWidths[index] ?? 0;
    }
  });

  const naturalFixedWidth = textWidth + nonTextWidth + gapWidth;
  const isWidthInsufficient = textWidth > 0 && naturalFixedWidth > innerWidth;
  const textScaleX = isWidthInsufficient
    ? Math.max(0, Math.min(1, (innerWidth - nonTextWidth - gapWidth) / textWidth))
    : 1;
  const hasFixedText = textFixedWidths.some((width) => width > 0);
  const layoutScale =
    textWidth === 0 &&
    naturalFixedWidth > innerWidth &&
    naturalFixedWidth > 0 &&
    !hasFixedText &&
    !hasFrameElement
      ? innerWidth / naturalFixedWidth
      : 1;
  const displayedFixedWidth = (nonTextWidth + textWidth * textScaleX + gapWidth) * layoutScale;
  const remainingWidth = Math.max(0, innerWidth - displayedFixedWidth);
  const flexSlotCount = flexCount + flexibleCombinationIndexes.length;
  const flexWidth = flexSlotCount > 0 ? remainingWidth / flexSlotCount : 0;
  const elementWidths = [...naturalElementWidths];
  flexibleCombinationIndexes.forEach((index) => {
    const scale = Math.max(textScaleX * layoutScale, Number.EPSILON);
    elementWidths[index] = (elementWidths[index] ?? 0) + flexWidth / scale;
  });
  const totalDisplayWidth = displayedFixedWidth + flexWidth * flexSlotCount;

  return {
    elementWidths,
    textFixedWidths,
    textFlexibleWidths,
    flexWidth,
    textScaleX,
    layoutScale,
    totalDisplayWidth,
    isWidthInsufficient,
    hasUnresolvedOverflow: totalDisplayWidth > innerWidth + 0.001,
  };
}

export function resolveMetroWayfindingVerticalLayoutSizing(
  elements: MetroWayfindingElement[],
  canvasHeight: number,
  padding: { start: number; end: number } = {
    start: METRO_WAYFINDING_PADDING,
    end: METRO_WAYFINDING_PADDING,
  },
): MetroWayfindingVerticalLayoutSizing {
  const safeCanvasHeight = Math.max(Number.isFinite(canvasHeight) ? canvasHeight : 0, 0);
  const innerHeight = Math.max(0, safeCanvasHeight - padding.start - padding.end);
  const elementHeights = elements.map(resolveMetroWayfindingVerticalElementHeight);
  const gapHeight = Math.max(elements.length - 1, 0) * METRO_WAYFINDING_GAP;
  const verticalTextHeight = elements.reduce(
    (height, element, index) =>
      height +
      (element.type === 'text' && element.writingMode === 'vertical' ? elementHeights[index]! : 0),
    0,
  );
  const nonVerticalTextHeight = elements.reduce(
    (height, element, index) =>
      height +
      (element.type === 'space' && element.mode === 'flex'
        ? 0
        : element.type === 'text' && element.writingMode === 'vertical'
          ? 0
          : elementHeights[index]!),
    0,
  );
  const naturalFixedHeight = nonVerticalTextHeight + verticalTextHeight + gapHeight;
  const isHeightInsufficient = naturalFixedHeight > innerHeight + 0.001;
  const textScaleY =
    isHeightInsufficient && verticalTextHeight > 0
      ? Math.max(
          0,
          Math.min(1, (innerHeight - nonVerticalTextHeight - gapHeight) / verticalTextHeight),
        )
      : 1;
  const displayedFixedHeight = nonVerticalTextHeight + verticalTextHeight * textScaleY + gapHeight;
  const flexCount = elements.filter(
    (element) => element.type === 'space' && element.mode === 'flex',
  ).length;
  const flexHeight =
    flexCount > 0 ? Math.max(0, innerHeight - displayedFixedHeight) / flexCount : 0;
  const totalDisplayHeight = displayedFixedHeight + flexHeight * flexCount;
  return {
    elementHeights,
    flexHeight,
    textScaleY,
    totalDisplayHeight,
    isHeightInsufficient,
  };
}

export function resolveMetroWayfindingVerticalElementHeight(
  element: MetroWayfindingElement,
): number {
  if (element.type === 'space') {
    return element.mode === 'fixed' ? Math.max(1, element.units) * METRO_WAYFINDING_GAP : 0;
  }
  if (element.type === 'divider') {
    return METRO_WAYFINDING_DIVIDER_WIDTH;
  }
  if (element.type === 'largeText') {
    return METRO_WAYFINDING_TEXT_HEIGHT * normalizeMetroWayfindingTextScale(element.scale);
  }
  if (element.type === 'combination') {
    return METRO_WAYFINDING_HEIGHT * normalizeMetroWayfindingCombinationScale(element.scale);
  }
  if (element.type === 'facility' || element.type === 'arrow') {
    return resolveMetroWayfindingIconDisplaySize(element.scale);
  }
  if (element.type === 'brand') {
    return resolveMetroWayfindingBrandDisplayHeight(element.scale);
  }
  if (element.type !== 'text') {
    return 0;
  }
  const rows = element.rows.filter(hasMetroWayfindingTextRowContent);
  if (rows.length === 0) {
    return 0;
  }
  const metrics = resolveMetroWayfindingTextMetrics(rows, element.scale);
  if (element.writingMode !== 'vertical') {
    // 蒙文行钉在最上：高度按行的实际类型累加（蒙文行 = 1.5 倍主文本行高）。
    const layoutRows = sortMetroWayfindingTextRowsForLayout(rows);
    return layoutRows.reduce(
      (height, row, index) =>
        height +
        resolveMetroWayfindingTextRowHeight(row, metrics) +
        (index < layoutRows.length - 1 ? metrics.spacing : 0),
      0,
    );
  }
  const rowHeights = rows.map((row) =>
    isMetroWayfindingMnTextRow(row)
      ? // 竖排里蒙文是一根竖列：高度就是整句连写的长度（超出由渲染层 scaleY 压缩）。
        measureMetroWayfindingMnLineAdvance(row.value, metrics.mainFontSize)
      : row.kind === 'main'
        ? measureMetroWayfindingMainSegments(row.segments, metrics.mainFontSize)
        : measureMetroWayfindingSecondaryText(row.value, metrics.secondaryFontSize, row.bold),
  );
  return Math.max(0, ...rowHeights);
}

/**
 * 归一化大文本矩形外框的宽高比：非法值回落默认 1，并收敛到
 * [{@link METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_MIN},
 * {@link METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_MAX}]，保留两位小数。
 */
export function normalizeMetroWayfindingLargeTextAspectRatio(value: unknown): number {
  const ratio = Number(value);
  return Math.max(
    METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_MIN,
    Math.min(
      METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_MAX,
      Number.isFinite(ratio)
        ? Math.round(ratio * 100) / 100
        : METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_DEFAULT,
    ),
  );
}

/** 大文本矩形外框的宽高比；非矩形外框返回默认值（圆形/无外框不使用该字段）。 */ export function resolveMetroWayfindingLargeTextFrameAspectRatio(
  element: Pick<MetroWayfindingLargeTextElement, 'frameShape' | 'frameAspectRatio'>,
): number {
  if (element.frameShape !== 'rectangle') {
    return METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_DEFAULT;
  }
  return normalizeMetroWayfindingLargeTextAspectRatio(element.frameAspectRatio);
}

/** 矩形外框是否「动态宽度」：只有矩形可开，缺省视为开启。 */
export function resolveMetroWayfindingLargeTextFrameDynamicWidth(
  element: Pick<MetroWayfindingLargeTextElement, 'frameShape' | 'frameDynamicWidth'>,
): boolean {
  return element.frameShape === 'rectangle' && element.frameDynamicWidth !== false;
}

/** 矩形外框基础宽度（宽高比 × 外框高）；圆形为 85，无外框为 0。 */
export function resolveMetroWayfindingLargeTextFrameBaseWidth(
  element: Pick<MetroWayfindingLargeTextElement, 'frameShape' | 'frameAspectRatio'>,
): number {
  if (element.frameShape === 'circle') {
    return METRO_WAYFINDING_TEXT_HEIGHT;
  }
  if (element.frameShape !== 'rectangle') {
    return 0;
  }
  return (
    METRO_WAYFINDING_LARGE_TEXT_FRAME_HEIGHT *
    resolveMetroWayfindingLargeTextFrameAspectRatio(element)
  );
}

/** 组合框宽高比归一化：范围 0.35–4，两位小数；非法值回落到默认 1。 */
export function normalizeMetroWayfindingCombinationAspectRatio(value: unknown): number {
  const ratio = Number(value);
  return Math.max(
    METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_MIN,
    Math.min(
      METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_MAX,
      Number.isFinite(ratio)
        ? Math.round(ratio * 100) / 100
        : METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_DEFAULT,
    ),
  );
}

/** 组合框外框宽高比（宽 / 高），缺省 1。 */
export function resolveMetroWayfindingCombinationFrameAspectRatio(
  element: Pick<MetroWayfindingCombinationElement, 'frameAspectRatio'>,
): number {
  return normalizeMetroWayfindingCombinationAspectRatio(element.frameAspectRatio);
}

/** 组合框外框是否「动态宽度」：缺省视为开启。 */
export function resolveMetroWayfindingCombinationFrameDynamicWidth(
  element: Pick<MetroWayfindingCombinationElement, 'frameDynamicWidth'>,
): boolean {
  return element.frameDynamicWidth !== false;
}

/** 组合框外框基础宽度 = 行高 128 × 宽高比（默认 1 → 128，即固定正方形）。 */
export function resolveMetroWayfindingCombinationFrameBaseWidth(
  element: Pick<MetroWayfindingCombinationElement, 'frameAspectRatio'>,
): number {
  return METRO_WAYFINDING_HEIGHT * resolveMetroWayfindingCombinationFrameAspectRatio(element);
}

/**
 * 大文本内容宽度：正文 + 任意位置下角标，并在每个角标与紧邻正文之间留 3px
 * （末尾角标只挨一边 → 3px，夹在中间 → 两侧各 3px）。布局占位与 SVG 水平压缩共用。
 */
export function resolveMetroWayfindingLargeTextContentWidth(
  element: MetroWayfindingLargeTextElement,
): number {
  const metricScale = normalizeMetroWayfindingTextScale(element.scale);
  const mainFontSize =
    (element.frameShape !== 'none'
      ? METRO_WAYFINDING_LARGE_TEXT_FRAMED_FONT_SIZE
      : METRO_WAYFINDING_LARGE_TEXT_UNFRAMED_FONT_SIZE) * metricScale;
  const suffixFontSize = METRO_WAYFINDING_LARGE_TEXT_SUFFIX_FONT_SIZE * metricScale;
  const runs = splitMetroLargeTextRuns(element);
  let gap = 0;
  runs.forEach((run, index) => {
    if (run.kind !== 'suffix') return;
    const previous = runs[index - 1];
    const next = runs[index + 1];
    if (previous?.kind === 'text') gap += 3;
    if (next?.kind === 'text') gap += 3;
  });
  return (
    runs.reduce(
      (width, run) =>
        width +
        estimateMetroWayfindingLargeTextWidth(
          run.value,
          run.kind === 'suffix' ? suffixFontSize : mainFontSize,
        ),
      0,
    ) + gap
  );
}

export function resolveMetroWayfindingElementWidth(element: MetroWayfindingElement): number {
  if (element.type === 'facility' || element.type === 'arrow' || element.type === 'divider') {
    return element.type === 'divider'
      ? METRO_WAYFINDING_DIVIDER_WIDTH
      : resolveMetroWayfindingIconDisplaySize(element.scale);
  }
  if (element.type === 'brand') {
    return resolveMetroWayfindingBrandDisplayWidth(element);
  }
  if (element.type === 'largeText') {
    if (element.frameShape === 'circle') {
      return METRO_WAYFINDING_TEXT_HEIGHT;
    }
    // 矩形：基础宽度（宽高比 × 外框高）与内容宽度取大（动态宽度），或固定为基础宽度；
    // 具体口径在 resolveMetroWayfindingLargeTextWidth 里，和 SVG/DOM 预览共用。
    return resolveMetroWayfindingLargeTextWidth(element, 0);
  }
  if (element.type === 'combination') {
    return (
      resolveMetroWayfindingCombinationSizing(element).width *
      normalizeMetroWayfindingCombinationScale(element.scale)
    );
  }
  if (element.type === 'space') {
    return element.mode === 'fixed' ? Math.max(1, element.units) * METRO_WAYFINDING_GAP : 0;
  }
  const metrics = resolveMetroWayfindingTextMetrics(element.rows, element.scale);
  const rowWidths = element.rows.map((row) => {
    if (isMetroWayfindingMnTextRow(row)) {
      // 竖排里蒙文只占一列（列宽 = 字号）；横排按词分列、宽度是整块列宽。
      return element.writingMode === 'vertical'
        ? metrics.mainFontSize
        : measureMetroWayfindingMnRowWidth(row.value, metrics.mainFontSize);
    }
    return row.kind === 'main'
      ? measureMetroWayfindingMainSegments(row.segments, metrics.mainFontSize)
      : measureMetroWayfindingSecondaryText(row.value, metrics.secondaryFontSize, row.bold);
  });
  return Math.max(0, ...rowWidths);
}

export function resolveMetroWayfindingCombinationSizing(
  element: MetroWayfindingCombinationElement,
  targetWidth?: number,
): MetroWayfindingCombinationSizing {
  const contentX =
    METRO_WAYFINDING_COMBINATION_PADDING +
    (element.frameFillMode === 'stripe' && element.stripePosition === 'left'
      ? METRO_WAYFINDING_COMBINATION_STRIPE_WIDTH
      : 0);
  const rightInset =
    METRO_WAYFINDING_COMBINATION_PADDING +
    (element.frameFillMode === 'stripe' && element.stripePosition === 'right'
      ? METRO_WAYFINDING_COMBINATION_STRIPE_WIDTH
      : 0);
  const elementWidths = element.children.map((child) =>
    child.type === 'largeText' && child.frameShape === 'none'
      ? resolveMetroWayfindingLargeTextWidth(child, 0)
      : resolveMetroWayfindingElementWidth(child),
  );
  const gapWidth = Math.max(element.children.length - 1, 0) * METRO_WAYFINDING_COMBINATION_GAP;
  let fixedWidth = 0;
  let flexCount = 0;

  element.children.forEach((child, index) => {
    if (child.type === 'space' && child.mode === 'flex') {
      flexCount += 1;
    } else {
      fixedWidth += elementWidths[index] ?? 0;
    }
  });

  const naturalContentWidth =
    fixedWidth + gapWidth + flexCount * METRO_WAYFINDING_COMBINATION_FLEX_MIN_WIDTH;
  const naturalWidth = contentX + naturalContentWidth + rightInset;
  const baseWidth = resolveMetroWayfindingCombinationFrameBaseWidth(element);
  const requestedWidth = Number.isFinite(targetWidth) ? Number(targetWidth) : 0;
  const dynamicWidth = resolveMetroWayfindingCombinationFrameDynamicWidth(element);
  // 动态宽度：宽度随内容增长，且不小于「128 × 宽高比」的基础宽度（默认 1 = 128 正方形）；
  // 固定宽度：外框恒为「128 × 宽高比」，超出内容按 textScaleX 水平压缩。
  const width = dynamicWidth ? Math.max(baseWidth, naturalWidth, requestedWidth) : baseWidth;
  const contentWidth = Math.max(0, width - contentX - rightInset);
  const neededContentWidth =
    fixedWidth + gapWidth + flexCount * METRO_WAYFINDING_COMBINATION_FLEX_MIN_WIDTH;
  const textScaleX =
    !dynamicWidth && neededContentWidth > contentWidth && neededContentWidth > 0
      ? Math.max(
          METRO_WAYFINDING_COMBINATION_MIN_CONTENT_SCALE_X,
          contentWidth / neededContentWidth,
        )
      : 1;
  const flexWidth =
    flexCount > 0
      ? Math.max(
          METRO_WAYFINDING_COMBINATION_FLEX_MIN_WIDTH,
          Math.max(0, contentWidth / textScaleX - fixedWidth - gapWidth) / flexCount,
        )
      : 0;
  return {
    width,
    contentX,
    contentWidth,
    elementWidths,
    flexWidth,
    textScaleX,
    layoutScale: 1,
    totalDisplayWidth: fixedWidth + gapWidth + flexWidth * flexCount,
  };
}

type MetroWayfindingLargeTextLike = Pick<
  MetroWayfindingLargeTextElement,
  'value' | 'suffix' | 'suffixes'
>;

/**
 * 大文本的下角标列表——**唯一真源入口**。
 *
 * 新数据取 `suffixes`（支持任意位置）；旧存档只有 `suffix`，这里把它兜底成
 * 「末尾一项」，因此老工程文件读进来照样显示。顺带排序、把 `at` 收敛到
 * [0, 码点数]、丢弃空值——任何渲染 / 估算 / 编辑都只信这个结果，
 * **不要**各自去读 `element.suffix`（中间角标会整体丢失）。
 */
export function resolveMetroLargeTextSuffixes(
  element: MetroWayfindingLargeTextLike,
): MetroWayfindingLargeTextSuffix[] {
  const length = Array.from(element.value).length;
  const raw = element.suffixes?.length
    ? element.suffixes
    : element.suffix
      ? [{ at: length, value: element.suffix }]
      : [];
  return (
    raw
      // 只过滤「根本不是字符串」的脏项；**刻意保留空串**——编辑时刚插入、还没
      // 输入的角标必须是可见的 chip，否则用户一插入它就被吃掉。
      .filter((item) => typeof item?.value === 'string')
      .map((item) => ({
        at: Math.max(0, Math.min(length, Math.round(Number(item.at) || 0))),
        value: item.value.slice(0, 24),
      }))
      .sort((left, right) => left.at - right.at)
  );
}

/**
 * 把大文本切成「正文块 / 下角标」交替的片段序列。
 * 渲染（DOM 预览 + SVG 导出）与内联编辑 UI 共用，保证两者排布一致。
 */
export function splitMetroLargeTextRuns(
  element: MetroWayfindingLargeTextLike,
): MetroWayfindingLargeTextRun[] {
  const characters = Array.from(element.value);
  const runs: MetroWayfindingLargeTextRun[] = [];
  let cursor = 0;
  for (const suffix of resolveMetroLargeTextSuffixes(element)) {
    const text = characters.slice(cursor, suffix.at).join('');
    if (text) runs.push({ kind: 'text', value: text });
    runs.push({ kind: 'suffix', value: suffix.value });
    cursor = suffix.at;
  }
  const tail = characters.slice(cursor).join('');
  if (tail) runs.push({ kind: 'text', value: tail });
  return runs;
}

/** 大文本的字面内容（正文 + 所有下角标按顺序拼回），供摘要 / 搜索 / 校验用。 */
export function concatMetroLargeTextValue(element: MetroWayfindingLargeTextLike): string {
  return splitMetroLargeTextRuns(element)
    .map((run) => run.value)
    .join('');
}

/**
 * 在**正文末尾**追加一个下角标字符，返回要 patch 的字段。
 *
 * 末尾已有角标则拼在它后面（`oth@one` + `oth@two` → 「12」），否则新建一个。
 * 泛型 + 只依赖 `value/suffix/suffixes`，因此组合框里的 largeText child 也能用。
 */
export function appendMetroLargeTextSuffix<T extends MetroWayfindingLargeTextLike>(
  element: T,
  addition: string,
): Pick<MetroWayfindingLargeTextElement, 'suffix' | 'suffixes'> {
  const length = Array.from(element.value).length;
  const suffixes = resolveMetroLargeTextSuffixes(element);
  const last = suffixes.at(-1);
  const next =
    last && last.at === length
      ? [...suffixes.slice(0, -1), { at: length, value: `${last.value}${addition}`.slice(0, 24) }]
      : [...suffixes, { at: length, value: addition.slice(0, 24) }];
  return { suffixes: next, suffix: next.filter((item) => item.at === length).at(-1)?.value ?? '' };
}

function resolveMetroWayfindingLargeTextWidth(
  element: MetroWayfindingLargeTextElement,
  minimumWidth: number,
): number {
  const contentWidth = resolveMetroWayfindingLargeTextContentWidth(element);
  const contentWidthWithPadding = contentWidth > 0 ? contentWidth + 8 : 0;
  if (element.frameShape === 'circle') {
    return METRO_WAYFINDING_TEXT_HEIGHT;
  }
  if (element.frameShape === 'rectangle') {
    const baseWidth = resolveMetroWayfindingLargeTextFrameBaseWidth(element);
    return resolveMetroWayfindingLargeTextFrameDynamicWidth(element)
      ? Math.max(baseWidth, contentWidthWithPadding)
      : baseWidth;
  }
  return Math.max(minimumWidth, contentWidthWithPadding);
}

export function measureMetroWayfindingMainSegments(
  segments: MetroWayfindingMainSegment[],
  fontSize: number,
): number {
  const contentWidth = segments.reduce(
    (width, segment) =>
      width +
      (segment.kind === 'line'
        ? fontSize * 1.12
        : segment.kind === 'boxed'
          ? Math.max(
              fontSize * 1.05,
              estimateMetroWayfindingTextWidth(segment.value, fontSize) + fontSize * 0.32,
            )
          : estimateMetroWayfindingTextWidth(segment.value, fontSize)),
    0,
  );
  return contentWidth + Math.max(segments.length - 1, 0) * fontSize * 0.12;
}

export function estimateMetroWayfindingTextWidth(value: string, fontSize: number): number {
  return (
    Array.from(value).reduce(
      (width, character) =>
        width +
        (isBasicLatinCharacter(character)
          ? arialCharacterWidthFactor(character)
          : metroWayfindingCharacterWidthFactor(character)),
      0,
    ) * fontSize
  );
}

export function measureMetroWayfindingSecondaryText(
  value: string,
  fontSize: number,
  _bold: boolean,
): number {
  return estimateMetroWayfindingTextWidth(value, fontSize);
}

/** 蒙文按词分列：半角 / 全角空白都算词边界，空词丢弃。 */
export function splitMetroWayfindingMnWords(value: string): string[] {
  return value.split(/[\s\u3000]+/u).filter(Boolean);
}

/** 一列蒙文的墨迹宽度（旋转 90° 后成为列宽）。 */
export function resolveMetroWayfindingMnColumnInk(fontSize: number): number {
  return fontSize * METRO_WAYFINDING_MN_COLUMN_INK_RATIO;
}

/** 相邻两列的列距（pitch）=（墨迹宽 0.75 + 列间距 0.9）× 字号。 */
export function resolveMetroWayfindingMnColumnPitch(fontSize: number): number {
  return fontSize * (METRO_WAYFINDING_MN_COLUMN_INK_RATIO + METRO_WAYFINDING_MN_COLUMN_GAP_RATIO);
}

/** 整行蒙文占的宽度：n 列 → (n-1) 个列距 + 一列墨迹宽。 */
export function measureMetroWayfindingMnRowWidth(value: string, fontSize: number): number {
  const columns = splitMetroWayfindingMnWords(value).length;
  if (!columns) return 0;
  return (
    resolveMetroWayfindingMnColumnPitch(fontSize) * (columns - 1) +
    resolveMetroWayfindingMnColumnInk(fontSize)
  );
}

/**
 * 单个蒙文词的书写长度：旋转 90° 后就是这一列的自然长度。
 *
 * 系数按**真实渲染实测**标定（`tmp/render-mn-advance.ts` 出图 +
 * `tmp/measure-mn-rendered.py` 量墨迹）：harfbuzz 连写后每个蒙文字母的推进量
 * - Mongolian Baiti（Windows 首选字体）中位 **0.260 em**；
 * - Noto Sans Mongolian 中位 **0.473 em**（约 1.8 倍）。
 *
 * 这里取 **0.30**：以 Baiti 为主并留 ~15% 余量。原先按 0.52 估是**高估近 2 倍**，
 * 于是 4–5 个字母的常见词被误判溢出、白压一道 —— 用户实测反馈「压缩阈值还差些」即此。
 *
 * ⚠️ 非 Windows 回退到 Noto 时实际推进量接近 2 倍，本估算会偏短（列会被略微高估为「放得下」）；
 * 真要跨平台精确，得按当前可用字体给两套系数。
 */
export const METRO_WAYFINDING_MN_ADVANCE_PER_GLYPH = 0.3;

export function measureMetroWayfindingMnWordAdvance(value: string, fontSize: number): number {
  let advance = 0;
  for (const character of Array.from(value)) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (
      (codePoint >= 0x180b && codePoint <= 0x180e) ||
      codePoint === 0x200c ||
      codePoint === 0x200d
    ) {
      continue;
    }
    advance +=
      codePoint >= 0x1800 && codePoint <= 0x18af ? METRO_WAYFINDING_MN_ADVANCE_PER_GLYPH : 0.56;
  }
  return advance * fontSize;
}

/**
 * 竖排元素里蒙文只排**一列**时的书写长度（整句连写）。
 *
 * 传统蒙文的一「行」就是一根竖列，词与词之间用空白隔开；它的长度决定这一列有多长。
 * 词间空白按 0.34 字号估（与拉丁空白一致）。
 */
export function measureMetroWayfindingMnLineAdvance(value: string, fontSize: number): number {
  let advance = 0;
  for (const character of Array.from(value)) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (
      (codePoint >= 0x180b && codePoint <= 0x180e) ||
      codePoint === 0x200c ||
      codePoint === 0x200d
    ) {
      continue;
    }
    if (/\s/u.test(character)) {
      advance += 0.34;
      continue;
    }
    advance +=
      codePoint >= 0x1800 && codePoint <= 0x18af ? METRO_WAYFINDING_MN_ADVANCE_PER_GLYPH : 0.56;
  }
  return advance * fontSize;
}

/**
 * 蒙文列超出列高时的纵向压缩比（最多 3 轮收敛，口径同 CGo `fitVertical`）。
 *
 * 与参考实现同一套闭环：先按「列高上限 / 自然长度」压一次，再按实测回算一次比值，
 * 把首量偏大带来的误差收敛掉。**不改字号、不断词**；下限 0.25 避免糊成一条线。
 */
export function resolveMetroWayfindingMnColumnScaleY(
  value: string,
  fontSize: number,
  columnHeight: number,
): number {
  const natural = measureMetroWayfindingMnWordAdvance(value, fontSize);
  if (!(columnHeight > 0) || !(natural > columnHeight)) return 1;
  // 差一点点就压会把字白白压扁：容差内的溢出直接放过（行间还有 spacing 兜着）。
  if (natural <= columnHeight * (1 + METRO_WAYFINDING_MN_COMPRESS_TOLERANCE)) return 1;
  let ratio = Math.max(
    METRO_WAYFINDING_MN_MIN_SCALE_Y,
    Math.min(1, columnHeight / Math.max(natural, Number.EPSILON)),
  );
  for (let round = 0; round < 3; round += 1) {
    const measured = natural * ratio;
    if (Math.abs(measured - columnHeight) <= 0.5) return ratio;
    const next = Math.min(
      1,
      Math.max(METRO_WAYFINDING_MN_MIN_SCALE_Y, ratio * (columnHeight / measured)),
    );
    if (next >= 0.999) return 1;
    ratio = next;
  }
  return ratio;
}

export function estimateMetroWayfindingLargeTextWidth(value: string, fontSize: number): number {
  return estimateMetroWayfindingTextWidth(value, fontSize);
}

function isBasicLatinCharacter(character: string): boolean {
  const codePoint = character.codePointAt(0) ?? 0;
  return codePoint >= 0x20 && codePoint <= 0x7e;
}

function arialCharacterWidthFactor(character: string): number {
  if (character === ' ') return 0.278;
  if (/[0-9]/u.test(character)) return 0.556;
  if (/[MW]/u.test(character)) return character === 'W' ? 0.944 : 0.833;
  if (/[Iijl]/u.test(character)) return /[Iil]/u.test(character) ? 0.278 : 0.222;
  if (/[mw]/u.test(character)) return character === 'm' ? 0.833 : 0.722;
  if (/[frt]/u.test(character)) return character === 'f' ? 0.278 : 0.333;
  if (/[,.:;!'|]/u.test(character)) return 0.278;
  if (/[-+*/=()\[\]]/u.test(character)) return 0.584;
  if (/[A-Z]/u.test(character)) return 0.667;
  return 0.556;
}

function metroWayfindingCharacterWidthFactor(character: string): number {
  const codePoint = character.codePointAt(0) ?? 0;
  if (/\s/u.test(character)) return 0.34;
  if (
    (codePoint >= 0x2e80 && codePoint <= 0x9fff) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xff01 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6)
  ) {
    return 1;
  }
  if (/[,.;:!?，。；：！？、]/u.test(character)) return 0.38;
  if (/[A-Z0-9]/u.test(character)) return 0.62;
  return 0.56;
}

/**
 * 线路编号归一化：去掉「号线 / 路 / Line」等前后缀与空白，得到纯编号文本。
 * 例：「1号线」→「1」、「Line 1」→「1」、「1路」→「1」。
 */
export function normalizeMetroWayfindingLineNumber(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase('zh-CN')
    .replace(/\s+/gu, '')
    .replace(/^line/iu, '')
    .replace(/(号线|路|line)$/iu, '');
}

/**
 * 线路编号展示文本：仅去掉「号线」后缀，保留名称其余部分。
 * 例：「1号线」→「1」、「京港地铁1号线」→「京港地铁1」。
 *
 * @deprecated 提取线路编号请统一用 {@link extractMetroWayfindingLineNumber}。
 * 本函数只剥「号线」，`S1线` 会原样返回 `S1线`、`京港地铁1号线` 会返回 `京港地铁1`，
 * 与色板 / chip 期望的纯编号（`S1`、`1`）不一致。仅在本就期望「完整展示名」时使用。
 */
export function formatMetroWayfindingLineNumber(value: string): string {
  return value.replace(/号线$/u, '').trim();
}

/**
 * 从线路名中提取「线路编号」——连续的数字和/或字母组合；若不存在则退化为名称首字。
 * 例：「2号线」→「2」、「S1线」→「S1」、「环线」→「环」、「京港地铁1号线」→「1」。
 *
 * 这是全项目唯一的线路编号提取入口：chip 内、色板、以及各来源的线路选项都应走这里，
 * 避免各处各写一套正则导致同一线路在不同位置显示成不同编号。
 */
export function extractMetroWayfindingLineNumber(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  // 先把「号线 / 路 / Line」这类类型后缀摘掉，避免 "Line 1" 被当成字母数字串 "Line1"。
  const withoutSuffix = trimmed
    .replace(/^\s*line\s*/iu, '')
    .replace(/\s*(号线|路)\s*$/u, '')
    .trim();
  // 全角 alphanumeric 先归一化为半角（如「Ｓ１」→「S1」），否则大写字母匹配不上。
  const normalized = withoutSuffix.normalize('NFKC');
  // 优先取「字母 + 数字」的组合（S1、T2、A1），其次「数字 + 可选字母」（1、2、4A）。
  const matches = normalized.match(/[A-Za-z]+[0-9]+[0-9A-Za-z]*|[0-9]+[0-9A-Za-z]*/gu);
  if (matches?.length) return matches[0]!;
  const alphanumeric = normalized.match(/[0-9A-Za-z]+/gu);
  if (alphanumeric?.length) return alphanumeric[0]!;
  // 没有编号的线路（如「环线」「机场线」）：退化为名称首字。
  return Array.from(normalized)[0] ?? '';
}

/**
 * 归一化「线路编号」用于比较：大小写、全半角、空白都不应影响同一编号的判定。
 */
export function normalizeMetroWayfindingLineNumberKey(value: string): string {
  return extractMetroWayfindingLineNumber(value).toLocaleUpperCase('zh-CN');
}

/**
 * 线路名中「线路编号之后的部分」：把归一化编号从名称中剥离后剩下的文字。
 * 例：「1号线」→「号线」、「京港地铁1号线」→「号线」、「1路」→「路」。
 */
export function resolveMetroWayfindingLineNameSuffix(value: string): string {
  const lineNumber = normalizeMetroWayfindingLineNumber(value);
  if (!lineNumber) return '';
  const index = value.toLocaleLowerCase('zh-CN').indexOf(lineNumber);
  if (index < 0) return '';
  return value.slice(index + lineNumber.length).trim();
}

export interface MetroWayfindingLineTemplateInput {
  /** 线路编号展示文本，通常是线路名去掉「号线」后缀。 */
  lineNumber: string;
  /** 线路英文副标题，缺省时回落为「Line <编号>」。 */
  secondaryName?: string;
  /** 线路标识色，会同时用于组合框填充色与色带颜色。 */
  color: MetroWayfindingColor;
  /** 线路完整名称，用于推导主行「编号之后的部分」；缺省时按「号线」处理。 */
  lineName?: string;
}

/**
 * 构建「线路编号」组合框子元素：一个编号大文本 + 一个「号线 / Line <编号>」主副双行文本。
 * 编号大文本沿用无外框样式（外框由组合框自身的填充模式承担）；
 * 双行文本的主行用普通文本书写线路编号「之后」的部分（如「号线」）——编号本身已由大文本承担，
 * 因此主行不再使用带圈线路段落；副行回落为「Line <编号>」。
 */
export function buildMetroWayfindingLineNumberTemplateChildren(
  input: MetroWayfindingLineTemplateInput,
): MetroWayfindingCombinationChild[] {
  const lineNumber = input.lineNumber.trim();
  const secondaryName = input.secondaryName?.trim() || `Line ${lineNumber}`.trim();
  const mainValue = resolveMetroWayfindingLineNameSuffix(input.lineName ?? `${lineNumber}号线`);

  const largeText: MetroWayfindingLargeTextElement = {
    id: createMetroWayfindingId('largeText'),
    type: 'largeText',
    value: lineNumber,
    suffix: '',
    frameShape: 'none',
    frameFillMode: 'none',
    frameStroke: false,
  };

  const text: MetroWayfindingTextElement = {
    id: createMetroWayfindingId('text'),
    type: 'text',
    align: 'left',
    writingMode: 'horizontal',
    rows: [
      {
        id: createMetroWayfindingId('text-main'),
        kind: 'main',
        segments: [{ kind: 'text', value: mainValue }],
      },
      {
        id: createMetroWayfindingId('text-secondary'),
        kind: 'secondary',
        value: secondaryName,
        bold: false,
      },
    ],
  };

  return [largeText, text];
}

/**
 * 组合框填充模式切换时的缩放倍数换算。
 *
 * 「无填充+色带」模式需要在组合框内为色带预留宽度，因此图形需要先放大再整体缩小：
 * 切入时缩放除以色带补偿系数，切出时乘以该系数还原。换算结果会钳制在
 * METRO_WAYFINDING_COMBINATION_MIN_SCALE / METRO_WAYFINDING_COMBINATION_MAX_SCALE 之间，
 * 并且只在跨越模式边界时生效，避免同模式内重复点击导致缩放漂移。
 */
export function resolveMetroWayfindingCombinationScaleForFillMode(
  scale: number,
  previousMode: MetroWayfindingCombinationFillMode,
  nextMode: MetroWayfindingCombinationFillMode,
): number {
  const wasStripe = previousMode === 'stripe';
  const isStripe = nextMode === 'stripe';
  if (wasStripe === isStripe) return normalizeMetroWayfindingCombinationScale(scale);
  const nextScale = isStripe
    ? scale / METRO_WAYFINDING_COMBINATION_STRIPE_SCALE_FACTOR
    : scale * METRO_WAYFINDING_COMBINATION_STRIPE_SCALE_FACTOR;
  return normalizeMetroWayfindingCombinationScale(nextScale);
}

export function createMetroWayfindingElement(
  type: MetroWayfindingElement['type'],
  iconId = 'stairs',
): MetroWayfindingElement {
  const id = createMetroWayfindingId(type);
  if (type === 'facility') {
    const icon = metroWayfindingFacilityOptions.find((option) => option.id === iconId);
    return {
      id,
      type,
      iconId,
      scale: METRO_WAYFINDING_ICON_SCALE_DEFAULT,
      // 有变种的图标（楼梯）默认取默认变种 + 默认方向，即「双向 + 向左」组合。
      direction: resolveMetroWayfindingFacilityDefaultDirection(iconId),
      variant: resolveMetroFacilityDefaultVariant(iconId),
      frameShape: iconId === 'no-entry' || iconId === 'exit-classic' ? 'none' : 'rectangle',
      frameFillMode: 'none',
      frameStroke: false,
      backgroundColor: iconId === 'exit-classic' ? '#009F3C' : undefined,
      foregroundColor: iconId === 'exit-classic' ? '#FFFFFF' : icon?.defaultForegroundColor,
    };
  }
  if (type === 'arrow') {
    const arrowId = resolveMetroArrowIconAssetName(iconId) ?? 'south-west';
    return {
      id,
      type,
      iconId: arrowId,
      scale: METRO_WAYFINDING_ICON_SCALE_DEFAULT,
      style: 'modern',
      framed: false,
      frameFillMode: 'none',
      frameStroke: false,
    };
  }
  if (type === 'text') {
    return {
      id,
      type,
      align: 'center',
      writingMode: 'horizontal',
      scale: METRO_WAYFINDING_TEXT_SCALE_DEFAULT,
      rows: [createMetroWayfindingTextRow('main'), createMetroWayfindingTextRow('secondary')],
    };
  }
  if (type === 'largeText') {
    return {
      id,
      type,
      value: '',
      suffix: '',
      scale: METRO_WAYFINDING_TEXT_SCALE_DEFAULT,
      frameShape: 'rectangle',
      frameFillMode: 'none',
      frameStroke: false,
    };
  }
  if (type === 'brand') {
    // 标志必须携带运营单位资产，统一由 createMetroWayfindingBrandElement 创建。
    // 这里只提供可序列化的占位，避免「切换元素类型」这类泛型入口构造出无效数据。
    return {
      id,
      type,
      brandKind: 'wordmark',
      svgViewBox: '0 0 100 100',
      svgContent: '<rect width="100" height="100" fill="none"/>',
      scale: METRO_WAYFINDING_BRAND_SCALE_DEFAULT,
    };
  }
  if (type === 'combination') {
    return {
      id,
      type,
      scale: METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE,
      children: [],
      frameFillMode: 'none',
      frameStroke: false,
      stripePosition: 'left',
    };
  }
  if (type === 'space') {
    return { id, type, mode: 'fixed', units: 1 };
  }
  return { id, type };
}

export interface MetroWayfindingBrandElementInput {
  brandKind: MetroWayfindingBrandKind;
  /** 运营单位资料里解析出的 `viewBox`（如 `0 0 296 96`）。 */
  svgViewBox: string;
  /** 运营单位资料里解析出的 SVG 内部片段（单色，`currentColor` 上色）。 */
  svgContent: string;
  operatorId?: string;
  operatorName?: string;
  scale?: number;
  /** 单色染色；默认 false（保留品牌色）。 */
  tint?: boolean;
  backgroundColor?: MetroWayfindingColor;
  foregroundColor?: MetroWayfindingColor;
}

function normalizeOptionalSvgText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

/**
 * 由运营单位品牌资产构造「运营单位标志」元素。
 *
 * 输入来自 `MetroWayfindingOperatorBrand`（wordmark / logo 的 `{ viewBox, content }`），
 * 这里做最后一层防御：非法 viewBox 回落到 1:1、危险 / 超长内容清空；
 * 正常情况下调用方传入的都是已解析资产，不会触发回落。
 */
export function createMetroWayfindingBrandElement(
  input: MetroWayfindingBrandElementInput,
): MetroWayfindingBrandElement {
  const operatorId = normalizeOptionalSvgText(input.operatorId, 80);
  const operatorName = normalizeOptionalSvgText(input.operatorName, 80);
  const background = normalizeOptionalColor(input.backgroundColor);
  const foreground = normalizeOptionalColor(input.foregroundColor);
  return {
    id: createMetroWayfindingId('brand'),
    type: 'brand',
    brandKind: input.brandKind === 'logo' ? 'logo' : 'wordmark',
    ...(operatorId ? { operatorId } : {}),
    ...(operatorName ? { operatorName } : {}),
    svgViewBox: normalizeMetroWayfindingSvgViewBox(input.svgViewBox) ?? '0 0 100 100',
    svgContent: normalizeMetroWayfindingBrandSvgContent(input.svgContent) ?? '',
    scale: normalizeMetroWayfindingBrandScale(
      input.scale ??
        (input.brandKind === 'logo'
          ? METRO_WAYFINDING_BRAND_LOGO_SCALE_DEFAULT
          : METRO_WAYFINDING_BRAND_WORDMARK_SCALE_DEFAULT),
    ),
    ...(input.tint === true ? { tint: true } : {}),
    ...(background ? { backgroundColor: background } : {}),
    ...(foreground ? { foregroundColor: foreground } : {}),
  };
}

const metroWayfindingArrowReverseMap: Record<string, string> = {
  'south-west': 'south-east',
  west: 'east',
  'north-west': 'north-east',
  'north-east': 'north-west',
  east: 'west',
  'south-east': 'south-west',
  'turn-left-up': 'turn-right-up',
  'turn-right-up': 'turn-left-up',
  'turn-left-down': 'turn-right-down',
  'turn-right-down': 'turn-left-down',
  'u-turn-left': 'u-turn-right',
  'u-turn-right': 'u-turn-left',
};

function reverseMetroWayfindingElement(element: MetroWayfindingElement): MetroWayfindingElement {
  if (element.type === 'arrow') {
    return {
      ...element,
      iconId: metroWayfindingArrowReverseMap[element.iconId] ?? element.iconId,
    };
  }
  if (element.type === 'facility') {
    const fallbackDirection = resolveMetroWayfindingFacilityDefaultDirection(element.iconId);
    if (!fallbackDirection) return element;
    const effectiveDirection = element.direction ?? fallbackDirection;
    return {
      ...element,
      direction:
        effectiveDirection === 'left'
          ? 'right'
          : effectiveDirection === 'right'
            ? 'left'
            : effectiveDirection,
    };
  }
  if (element.type === 'text') {
    return {
      ...element,
      align:
        element.align === 'left' ? 'right' : element.align === 'right' ? 'left' : element.align,
    };
  }
  // 组合框是一个不可拆分的整体，内部元素不参与反排。
  return element;
}

export function reverseMetroWayfindingLayout(layout: MetroWayfindingLayout): MetroWayfindingLayout {
  if (layout.mode === 'vertical') return layout;
  return {
    ...layout,
    rows: layout.rows.map((row) => [...row].reverse().map(reverseMetroWayfindingElement)),
  };
}

export function parseMetroWayfindingLayout(value: string): MetroWayfindingLayout {
  try {
    const candidate = JSON.parse(value) as Partial<MetroWayfindingLayout> & {
      elements?: unknown;
      rows?: unknown;
    };
    const candidateRows = Array.isArray(candidate.rows)
      ? candidate.rows.slice(0, 2).map(normalizeMetroWayfindingElements)
      : [normalizeMetroWayfindingElements(candidate.elements)];
    const mode =
      candidate.mode === 'vertical'
        ? 'vertical'
        : candidate.mode === 'double' || (candidate.mode !== 'single' && candidateRows.length > 1)
          ? 'double'
          : 'single';
    const rows = candidateRows.length ? candidateRows : [[]];
    if (mode === 'double' && rows.length < 2) rows.push([]);
    return {
      backgroundColor: normalizeColor(candidate.backgroundColor, METRO_WAYFINDING_BACKGROUND),
      foregroundColor: normalizeColor(candidate.foregroundColor, METRO_WAYFINDING_FOREGROUND),
      mode,
      dividerBetweenRows: candidate.dividerBetweenRows === true,
      paddingStart: candidate.paddingStart !== false,
      paddingEnd: candidate.paddingEnd !== false,
      rows,
    };
  } catch {
    return emptyMetroWayfindingLayout;
  }
}

export function serializeMetroWayfindingLayout(layout: MetroWayfindingLayout): string {
  return JSON.stringify(layout);
}

/** 收集导视牌中需要审核的文本内容（普通文本与大文本）。 */
export function collectMetroWayfindingTexts(layout: MetroWayfindingLayout): string[] {
  const texts: string[] = [];
  for (const row of layout.rows) {
    for (const element of row) {
      if (element.type === 'text') {
        for (const textRow of element.rows) {
          if (textRow.kind === 'main') {
            for (const segment of textRow.segments) {
              if (segment.kind === 'text') {
                texts.push(segment.value);
              }
            }
          } else {
            texts.push(textRow.value);
          }
        }
      } else if (element.type === 'largeText') {
        texts.push(element.value);
      }
    }
  }
  return texts.map((text) => text.trim()).filter(Boolean);
}

/**
 * 文本签名：与元素顺序无关，忽略箭头 / 图标 / 空白 / 分割线等非文本元素。
 * 用于判断「套用或导入模板后只动图形、没有改任何文本」的免审核导出条件。
 */
export function buildMetroWayfindingTextSignature(layoutValue: string): string {
  return collectMetroWayfindingTexts(parseMetroWayfindingLayout(layoutValue)).sort().join('\u0001');
}

export function summarizeMetroWayfindingLayout(
  layout: MetroWayfindingLayout,
  canvas?: Pick<MetroWayfindingProjectCanvas, 'widthM' | 'heightM' | 'pxPerMeter'>,
): MetroWayfindingLayoutSummary {
  const modeLabel =
    layout.mode === 'vertical' ? '竖向' : layout.mode === 'double' ? '双行' : '单行';
  const widthM = canvas?.widthM ?? (layout.mode === 'vertical' ? 1 : 0);
  const heightM = canvas?.heightM ?? (layout.mode === 'double' ? 2 : 1);
  const pxPerMeter = canvas?.pxPerMeter ?? 128;
  const sizeLabel = canvas
    ? `${widthM} × ${heightM} 格（${Math.round(widthM * pxPerMeter)} × ${Math.round(heightM * pxPerMeter)} px）`
    : '尺寸待定';
  const visibleRows = layout.rows.slice(0, layout.mode === 'double' ? 2 : 1);
  const rows = visibleRows.length
    ? visibleRows.map((elements, index) => ({
        label: layout.mode === 'vertical' ? '竖向内容' : `${index + 1} 行`,
        content: elements.map(summarizeMetroWayfindingElement).join(' → ') || '空白',
      }))
    : [{ label: layout.mode === 'vertical' ? '竖向内容' : '1 行', content: '空白' }];
  return { modeLabel, sizeLabel, rows };
}

export function buildMetroWayfindingProjectFileName(input: {
  title: string;
  canvas: Pick<MetroWayfindingProjectCanvas, 'widthM' | 'heightM'>;
  layout: MetroWayfindingLayout;
}): string {
  const summary = summarizeMetroWayfindingLayout(input.layout, {
    ...input.canvas,
    pxPerMeter: 128,
  });
  const descriptors = input.layout.rows
    .slice(0, input.layout.mode === 'double' ? 2 : 1)
    .flatMap((elements) =>
      elements.flatMap((element) => {
        if (element.type === 'text') {
          return element.rows
            .flatMap((row) =>
              row.kind === 'main' ? row.segments.map((segment) => segment.value) : [row.value],
            )
            .filter((value) => value.trim());
        }
        if (element.type === 'largeText') return [concatMetroLargeTextValue(element)];
        if (element.type === 'combination') {
          return element.children.flatMap(extractMetroWayfindingElementDescriptors);
        }
        if (element.type === 'facility' || element.type === 'arrow') {
          return [
            metroWayfindingIconOptions.find((option) => option.id === element.iconId)?.label ?? '',
          ];
        }
        if (element.type === 'brand') {
          return [
            element.operatorName?.trim() ||
              (element.brandKind === 'logo' ? '运营单位徽标' : '运营单位字标'),
          ];
        }
        return [];
      }),
    )
    .map((value) => value.trim())
    .filter(Boolean)
    .filter((value, index, values) => values.indexOf(value) === index)
    .slice(0, 3);
  const safePart = (value: string, fallback: string) =>
    value
      .replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/^[_ .]+|[_ .]+$/g, '')
      .slice(0, 24) || fallback;
  const parts = [
    safePart(input.title, '地铁导视牌'),
    summary.modeLabel,
    `${input.canvas.widthM}x${input.canvas.heightM}格`,
    ...descriptors.map((value) => safePart(value, '元素')),
  ];
  return `${parts.join('_')}.yct-metro-wayfinding.json`;
}

/** 大文本外框的中文摘要（纯文本，不走 i18n）；none 不输出。 */
function formatMetroWayfindingLargeTextFrameLabel(
  frameShape: MetroWayfindingLargeTextFrameShape,
): string {
  if (frameShape === 'circle') return '，圆框';
  return frameShape === 'rectangle' ? '，方框' : '';
}

function summarizeMetroWayfindingElement(element: MetroWayfindingElement): string {
  if (element.type === 'facility') {
    const label = metroWayfindingIconOptions.find((option) => option.id === element.iconId)?.label;
    const frameLabel =
      element.frameShape === 'none' ? '' : `，${element.frameShape === 'circle' ? '圆框' : '方框'}`;
    return `图标：${label ?? '设施'}${frameLabel}`;
  }
  if (element.type === 'arrow') {
    return `箭头：${metroWayfindingArrowOptions.find((option) => option.id === element.iconId)?.label ?? '方向'}`;
  }
  if (element.type === 'text') {
    const alignmentLabel = { left: '左对齐', center: '居中', right: '右对齐' }[element.align];
    const writingModeLabel = element.writingMode === 'vertical' ? '竖排' : '横排';
    const value = element.rows
      // 摘要只用中文 / 英文两行；蒙文行是译文，拼进去会让摘要变成三行噪声。
      .filter((row) => !isMetroWayfindingMnTextRow(row))
      .map((row) =>
        row.kind === 'main'
          ? row.segments
              .map((segment) =>
                segment.kind === 'line' ? `[${segment.value || '线路'}]` : segment.value,
              )
              .join('')
          : row.value,
      )
      .map((value) => value.trim())
      .filter(Boolean)
      .join(' / ');
    return `文字（${writingModeLabel}·${alignmentLabel}）：${value || '空白'}`;
  }
  if (element.type === 'largeText') {
    return `大文字：${concatMetroLargeTextValue(element) || '空白'}${formatMetroWayfindingLargeTextFrameLabel(element.frameShape)}`;
  }
  if (element.type === 'combination') {
    const content = element.children.map(summarizeMetroWayfindingElement).join(' + ');
    const fillLabel =
      element.frameFillMode === 'stripe'
        ? `色带·${{ left: '左', right: '右', bottom: '下' }[element.stripePosition]}`
        : { none: '无填充', inverse: '反色', color: '颜色填充' }[element.frameFillMode];
    return `组合框（${formatMetroWayfindingScale(element.scale)}·${fillLabel}）：${content || '空白'}`;
  }
  if (element.type === 'brand') {
    const kindLabel = element.brandKind === 'logo' ? '徽标' : '字标';
    const name = element.operatorName?.trim();
    return `运营单位标志：${kindLabel}${name ? ` · ${name}` : ''}`;
  }
  if (element.type === 'space') {
    return element.mode === 'flex' ? '弹性空白' : `固定空白：${element.units} 格`;
  }
  return `分割线：${METRO_WAYFINDING_DIVIDER_WIDTH} px`;
}

function extractMetroWayfindingElementDescriptors(element: MetroWayfindingElement): string[] {
  if (element.type === 'text') {
    return element.rows
      .filter((row) => !isMetroWayfindingMnTextRow(row))
      .flatMap((row) =>
        row.kind === 'main' ? row.segments.map((segment) => segment.value) : [row.value],
      );
  }
  if (element.type === 'largeText') return [concatMetroLargeTextValue(element)];
  if (element.type === 'facility' || element.type === 'arrow') {
    return [metroWayfindingIconOptions.find((option) => option.id === element.iconId)?.label ?? ''];
  }
  if (element.type === 'brand') {
    return [
      element.operatorName?.trim() ||
        (element.brandKind === 'logo' ? '运营单位徽标' : '运营单位字标'),
    ];
  }
  if (element.type === 'combination') {
    return element.children.flatMap(extractMetroWayfindingElementDescriptors);
  }
  return [];
}

export function createMetroWayfindingProjectFile(input: {
  templateId: string;
  templateVersion: number;
  canvas: MetroWayfindingProjectCanvas;
  layout: MetroWayfindingLayout;
  exportedAt?: string;
}): MetroWayfindingProjectFile {
  return {
    format: METRO_WAYFINDING_PROJECT_FORMAT,
    schemaVersion: METRO_WAYFINDING_PROJECT_SCHEMA_VERSION,
    template: {
      id: input.templateId,
      version: input.templateVersion,
    },
    canvas: { ...input.canvas },
    layout: input.layout,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
  };
}

export function serializeMetroWayfindingProjectFile(project: MetroWayfindingProjectFile): string {
  return `${JSON.stringify(project, null, 2)}\n`;
}

export function normalizeColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
    ? value.toUpperCase()
    : fallback;
}

function normalizeMetroWayfindingElements(value: unknown): MetroWayfindingElement[] {
  return Array.isArray(value)
    ? (value.map(normalizeMetroWayfindingElement).filter(Boolean) as MetroWayfindingElement[])
    : [];
}

function normalizeMetroWayfindingElement(value: unknown): MetroWayfindingElement | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const candidate = value as {
    id?: unknown;
    type?: unknown;
    iconId?: unknown;
    scale?: unknown;
    style?: unknown;
    direction?: unknown;
    variant?: unknown;
    framed?: unknown;
    frameShape?: unknown;
    frameFillMode?: unknown;
    frameFillColor?: unknown;
    frameStroke?: unknown;
    backgroundColor?: unknown;
    foregroundColor?: unknown;
    brandKind?: unknown;
    operatorId?: unknown;
    operatorName?: unknown;
    svgViewBox?: unknown;
    svgContent?: unknown;
    tint?: unknown;
  };
  const id = typeof candidate.id === 'string' && candidate.id ? candidate.id.slice(0, 80) : null;
  if (!id) {
    return null;
  }
  const backgroundColor = normalizeOptionalColor(candidate.backgroundColor);
  const foregroundColor = normalizeOptionalColor(candidate.foregroundColor);
  if (candidate.type === 'icon' || candidate.type === 'facility' || candidate.type === 'arrow') {
    const candidateIconId =
      typeof candidate.iconId === 'string'
        ? migrateLegacyMetroFacilityIconId(candidate.iconId)
        : '';
    const candidateIcon = metroWayfindingIconOptions.find((item) => item.id === candidateIconId);
    const type =
      candidate.type === 'arrow' || (candidate.type === 'icon' && candidateIcon?.group === 'arrow')
        ? 'arrow'
        : 'facility';
    const options = type === 'arrow' ? metroWayfindingArrowOptions : metroWayfindingFacilityOptions;
    const fallbackIconId = type === 'arrow' ? 'south-west' : 'stairs';
    const iconId = options.some((item) => item.id === candidateIconId)
      ? candidateIconId
      : fallbackIconId;
    const icon = options.find((item) => item.id === iconId);
    if (type === 'arrow') {
      return {
        id,
        type,
        iconId,
        scale: normalizeMetroWayfindingIconScale(candidate.scale),
        style: normalizeMetroWayfindingArrowStyle(candidate.style),
        framed: candidate.framed === true,
        frameFillMode: normalizeMetroWayfindingFrameFillMode(candidate.frameFillMode),
        frameFillColor: normalizeOptionalColor(candidate.frameFillColor),
        frameStroke: candidate.frameStroke === true,
        backgroundColor,
        foregroundColor: foregroundColor ?? icon?.defaultForegroundColor,
      };
    }
    const direction = migrateLegacyMetroFacilityIconDirection(candidate.direction, iconId);
    const rawVariant = candidate.variant;
    const variant =
      rawVariant === 'two-way' || rawVariant === 'up' || rawVariant === 'down'
        ? rawVariant
        : migrateLegacyMetroFacilityIconVariant(
            typeof candidate.iconId === 'string' ? candidate.iconId : '',
            iconId,
            candidate.direction,
          );
    const variantOptions = resolveMetroFacilityVariantOptions(iconId);
    const normalizedVariant = variantOptions.length
      ? variant && variantOptions.includes(variant)
        ? variant
        : resolveMetroFacilityDefaultVariant(iconId)
      : undefined;
    return {
      id,
      type,
      iconId,
      scale: normalizeMetroWayfindingIconScale(candidate.scale),
      direction,
      variant: normalizedVariant,
      frameShape: normalizeMetroWayfindingFrameShape(candidate.frameShape, candidate.framed),
      frameFillMode: normalizeMetroWayfindingFrameFillMode(candidate.frameFillMode),
      frameFillColor: normalizeOptionalColor(candidate.frameFillColor),
      frameStroke: candidate.frameStroke === true,
      backgroundColor,
      foregroundColor: foregroundColor ?? icon?.defaultForegroundColor,
    };
  }
  if (candidate.type === 'text') {
    const textCandidate = candidate as Partial<MetroWayfindingTextElement> & {
      mode?: unknown;
      main?: unknown;
      secondary?: unknown;
      secondMain?: unknown;
      secondSecondary?: unknown;
    };
    const rows = Array.isArray(textCandidate.rows)
      ? normalizeTextRows(textCandidate.rows, id)
      : migrateLegacyTextRows(textCandidate, id);
    return {
      id,
      type: 'text',
      align:
        textCandidate.align === 'left' || textCandidate.align === 'right'
          ? textCandidate.align
          : 'center',
      writingMode: textCandidate.writingMode === 'vertical' ? 'vertical' : 'horizontal',
      scale: normalizeMetroWayfindingTextScale(textCandidate.scale),
      rows,
      backgroundColor,
      foregroundColor,
      ...(textCandidate.fontFamily === 'chill-jinshu-song'
        ? { fontFamily: 'chill-jinshu-song' as const }
        : {}),
    };
  }
  if (candidate.type === 'largeText') {
    const largeText = candidate as Partial<MetroWayfindingLargeTextElement>;
    const value = normalizeString(largeText.value, 160);
    // 旧版 `verticalBar`（56×85 固定窄条）已并入矩形：迁移成「矩形 + 关闭动态宽度 + 56/85 宽高比」。
    const legacyVerticalBar = (largeText as { frameShape?: unknown }).frameShape === 'verticalBar';
    const frameShape = normalizeMetroWayfindingLargeTextFrameShape(
      (largeText as { frameShape?: unknown }).frameShape,
      (largeText as { framed?: unknown }).framed,
    );
    const frameDynamicWidth = legacyVerticalBar
      ? false
      : (largeText as { frameDynamicWidth?: unknown }).frameDynamicWidth !== false;
    const frameAspectRatio = normalizeMetroWayfindingLargeTextAspectRatio(
      legacyVerticalBar
        ? METRO_WAYFINDING_LARGE_TEXT_VERTICAL_BAR_LEGACY_ASPECT_RATIO
        : (largeText as { frameAspectRatio?: unknown }).frameAspectRatio,
    );
    return {
      id,
      type: 'largeText',
      value,
      scale: normalizeMetroWayfindingTextScale(largeText.scale),
      // legacy：旧工程只有「末尾角标」，保留字段以便回退到老版本时不丢内容；
      // 真正的读取入口是 `suffixes` + `resolveMetroLargeTextSuffixes`。
      suffix: normalizeString(largeText.suffix, 24),
      suffixes: normalizeMetroLargeTextSuffixes(largeText.suffixes, Array.from(value).length),
      frameShape,
      // 默认值不写进存档：老工程序列化结果保持原样，只有显式关掉动态宽度 /
      // 改过宽高比时才落字段（旧 verticalBar 迁移会写两个字段）。
      // 字段与 frameShape 解耦保存：切到圆形再切回矩形时用户的宽高比配置不丢，
      // 实际生效仍只在矩形外框（见 resolveMetroWayfindingLargeTextFrame*）。
      ...(frameDynamicWidth === false ? { frameDynamicWidth: false as const } : {}),
      ...(frameAspectRatio !== METRO_WAYFINDING_LARGE_TEXT_FRAME_ASPECT_RATIO_DEFAULT
        ? { frameAspectRatio }
        : {}),
      frameFillMode: normalizeMetroWayfindingFrameFillMode(
        (largeText as { frameFillMode?: unknown }).frameFillMode,
      ),
      frameFillColor: normalizeOptionalColor(
        (largeText as { frameFillColor?: unknown }).frameFillColor,
      ),
      frameStroke: (largeText as { frameStroke?: unknown }).frameStroke === true,
      backgroundColor,
      foregroundColor,
    };
  }
  if (candidate.type === 'brand') {
    // 标志的资产直接固化在元素里：viewBox / svgContent 任一不合法都说明文件已损坏，
    // 与其把空壳元素塞进版式（用户会看到「能选中但什么都不显示」），不如整元素丢弃。
    const svgViewBox = normalizeMetroWayfindingSvgViewBox(candidate.svgViewBox);
    const svgContent = normalizeMetroWayfindingBrandSvgContent(candidate.svgContent);
    if (!svgViewBox || !svgContent) {
      return null;
    }
    const operatorId = normalizeOptionalSvgText(candidate.operatorId, 80);
    const operatorName = normalizeOptionalSvgText(candidate.operatorName, 80);
    return {
      id,
      type: 'brand',
      brandKind: candidate.brandKind === 'wordmark' ? 'wordmark' : 'logo',
      ...(operatorId ? { operatorId } : {}),
      ...(operatorName ? { operatorName } : {}),
      svgViewBox,
      svgContent,
      scale: normalizeMetroWayfindingBrandScale(candidate.scale),
      ...(candidate.tint === true ? { tint: true } : {}),
      backgroundColor,
      foregroundColor,
    };
  }
  if (candidate.type === 'combination') {
    const combination = candidate as Partial<MetroWayfindingCombinationElement>;
    const frameDynamicWidth = combination.frameDynamicWidth !== false;
    const frameAspectRatio = normalizeMetroWayfindingCombinationAspectRatio(
      combination.frameAspectRatio,
    );
    return {
      id,
      type: 'combination',
      scale: normalizeMetroWayfindingCombinationScale(combination.scale),
      children: normalizeMetroWayfindingCombinationChildren(combination.children),
      // 与带框大文本一致：默认值不写进存档，只有显式关掉动态宽度 / 改过宽高比时才落字段。
      ...(frameDynamicWidth === false ? { frameDynamicWidth: false as const } : {}),
      ...(frameAspectRatio !== METRO_WAYFINDING_COMBINATION_FRAME_ASPECT_RATIO_DEFAULT
        ? { frameAspectRatio }
        : {}),
      frameFillMode: normalizeMetroWayfindingCombinationFillMode(combination.frameFillMode),
      frameFillColor: normalizeOptionalColor(combination.frameFillColor),
      frameStroke: combination.frameStroke === true,
      stripePosition:
        combination.stripePosition === 'right' || combination.stripePosition === 'bottom'
          ? combination.stripePosition
          : 'left',
      backgroundColor,
      foregroundColor,
    };
  }
  if (candidate.type === 'space') {
    const space = candidate as Partial<MetroWayfindingSpaceElement>;
    return {
      id,
      type: 'space',
      mode: space.mode === 'flex' ? 'flex' : 'fixed',
      units: Math.max(1, Math.min(32, Math.round(Number(space.units) || 1))),
      backgroundColor,
      foregroundColor,
    };
  }
  if (candidate.type === 'divider') {
    return { id, type: 'divider', backgroundColor, foregroundColor };
  }
  return null;
}

/**
 * 设施 / 箭头外框归一化：只接受 none / rectangle / circle。
 * 大文本旧版的 `verticalBar` 在这里**必须**落到 none——设施图标没有竖条矩形。
 */
function normalizeMetroWayfindingFrameShape(
  frameShape: unknown,
  legacyFramed: unknown,
): MetroWayfindingFrameShape {
  return frameShape === 'rectangle' || frameShape === 'circle'
    ? frameShape
    : legacyFramed === true
      ? 'rectangle'
      : 'none';
}

/** 大文本外框归一化：旧版 `verticalBar` 迁移为矩形（宽高比 / 动态宽度在该元素分支里补齐）。 */
function normalizeMetroWayfindingLargeTextFrameShape(
  frameShape: unknown,
  legacyFramed: unknown,
): MetroWayfindingLargeTextFrameShape {
  return frameShape === 'verticalBar'
    ? 'rectangle'
    : normalizeMetroWayfindingFrameShape(frameShape, legacyFramed);
}

function normalizeMetroWayfindingFrameFillMode(value: unknown): MetroWayfindingFrameFillMode {
  return value === 'inverse' || value === 'color' ? value : 'none';
}

function normalizeMetroWayfindingCombinationFillMode(
  value: unknown,
): MetroWayfindingCombinationFillMode {
  return value === 'stripe' ? value : normalizeMetroWayfindingFrameFillMode(value);
}

function normalizeMetroWayfindingCombinationScale(value: unknown): number {
  const scale = Number(value);
  return Math.max(
    METRO_WAYFINDING_COMBINATION_MIN_SCALE,
    Math.min(
      METRO_WAYFINDING_COMBINATION_MAX_SCALE,
      Number.isFinite(scale)
        ? Math.round(scale * 100) / 100
        : METRO_WAYFINDING_COMBINATION_DEFAULT_SCALE,
    ),
  );
}

export function normalizeMetroWayfindingTextScale(value: unknown): number {
  const scale = Number(value);
  if (!Number.isFinite(scale)) {
    return METRO_WAYFINDING_TEXT_SCALE_DEFAULT;
  }
  return Math.max(
    METRO_WAYFINDING_TEXT_SCALE_MIN,
    Math.min(METRO_WAYFINDING_TEXT_SCALE_MAX, Math.round(scale * 100) / 100),
  );
}

export function normalizeMetroWayfindingArrowStyle(value: unknown): MetroWayfindingArrowStyle {
  return value === 'classic' ? 'classic' : 'modern';
}

function formatMetroWayfindingScale(value: number): string {
  return `${Math.round(normalizeMetroWayfindingCombinationScale(value) * 100) / 100} 倍`;
}

function normalizeMetroWayfindingCombinationChildren(
  value: unknown,
): MetroWayfindingCombinationChild[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 32)
    .filter((child) => {
      if (!child || typeof child !== 'object') return false;
      const type = (child as { type?: unknown }).type;
      return (
        type === 'icon' ||
        type === 'facility' ||
        type === 'text' ||
        type === 'arrow' ||
        type === 'largeText' ||
        type === 'space'
      );
    })
    .map(normalizeMetroWayfindingElement)
    .filter(
      (element): element is MetroWayfindingCombinationChild =>
        element?.type === 'facility' ||
        element?.type === 'arrow' ||
        element?.type === 'text' ||
        element?.type === 'largeText' ||
        element?.type === 'space',
    );
}

function normalizeMainSegments(value: unknown): MetroWayfindingMainSegment[] {
  if (!Array.isArray(value)) {
    return [{ kind: 'text', value: '' }];
  }
  const segments = value
    .map((segment): MetroWayfindingMainSegment | null => {
      if (!segment || typeof segment !== 'object') {
        return null;
      }
      const candidate = segment as Partial<MetroWayfindingMainSegment>;
      if (candidate.kind === 'line') {
        return {
          kind: 'line',
          value: normalizeString(candidate.value, 20),
          color: normalizeColor(candidate.color, METRO_WAYFINDING_FOREGROUND),
        };
      }
      if (candidate.kind === 'boxed') {
        return { kind: 'boxed', value: normalizeString(candidate.value, 160) };
      }
      return { kind: 'text', value: normalizeString(candidate.value, 160) };
    })
    .filter((segment): segment is MetroWayfindingMainSegment => Boolean(segment));
  return segments.length ? segments : [{ kind: 'text', value: '' }];
}

function normalizeTextRows(value: unknown[], elementId: string): MetroWayfindingTextRow[] {
  const usedIds = new Set<string>();
  const rows = value
    .slice(0, 32)
    .map((row, index): MetroWayfindingTextRow | null => {
      if (!row || typeof row !== 'object') {
        return null;
      }
      const candidate = row as Partial<MetroWayfindingTextRow>;
      const fallbackId = legacyTextRowId(elementId, `row-${index + 1}`);
      const candidateId =
        typeof candidate.id === 'string' && candidate.id ? candidate.id.slice(0, 80) : fallbackId;
      const id = usedIds.has(candidateId) ? fallbackId : candidateId;
      usedIds.add(id);
      if (candidate.kind === 'secondary') {
        return {
          id,
          kind: 'secondary',
          value: normalizeString(candidate.value, 160),
          bold: false,
        };
      }
      if (candidate.kind === 'mn') {
        return {
          id,
          kind: 'mn',
          value: normalizeString(candidate.value, 200),
        };
      }
      if (candidate.kind === 'main') {
        return {
          id,
          kind: 'main',
          segments: normalizeMainSegments(candidate.segments),
        };
      }
      // 未知 kind：丢弃该行而不是整块元素，保证新工程读到旧版本不认识的行也不崩。
      return null;
    })
    .filter((row): row is MetroWayfindingTextRow => Boolean(row));
  if (!rows.length) {
    return [
      {
        id: legacyTextRowId(elementId, 'main-1'),
        kind: 'main',
        segments: [{ kind: 'text', value: '' }],
      },
      {
        id: legacyTextRowId(elementId, 'secondary-1'),
        kind: 'secondary',
        value: '',
        bold: false,
      },
    ];
  }
  // 蒙文行一律钉在最上（蒙文 / 中文 / 英文），旧工程没有 mn 行时顺序原样不变。
  return sortMetroWayfindingTextRowsForLayout(rows);
}

function migrateLegacyTextRows(
  candidate: {
    mode?: unknown;
    main?: unknown;
    secondary?: unknown;
    secondMain?: unknown;
    secondSecondary?: unknown;
  },
  elementId: string,
): MetroWayfindingTextRow[] {
  const firstMain: MetroWayfindingMainTextRow = {
    id: legacyTextRowId(elementId, 'main-1'),
    kind: 'main',
    segments: normalizeMainSegments(candidate.main),
  };
  if (candidate.mode !== 'double') {
    return [
      firstMain,
      {
        id: legacyTextRowId(elementId, 'secondary-1'),
        kind: 'secondary',
        value: normalizeString(candidate.secondary, 160),
        bold: false,
      },
    ];
  }
  return [
    firstMain,
    {
      id: legacyTextRowId(elementId, 'secondary-1'),
      kind: 'secondary',
      value: normalizeString(candidate.secondSecondary, 160),
      bold: false,
    },
    {
      id: legacyTextRowId(elementId, 'main-2'),
      kind: 'main',
      segments: normalizeMainSegments(candidate.secondMain),
    },
    {
      id: legacyTextRowId(elementId, 'secondary-2'),
      kind: 'secondary',
      value: normalizeString(candidate.secondary, 160),
      bold: false,
    },
  ];
}

function legacyTextRowId(elementId: string, suffix: string): string {
  return `${elementId.slice(0, 56)}-${suffix}`;
}

function normalizeString(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.slice(0, maxLength) : '';
}

/**
 * 归一化大文本的下角标列表：`at` 收敛到 [0, 正文码点数] 并排序，空值丢弃。
 * 空数组是合法结果（没有下角标），不要退化成 undefined——否则
 * `resolveMetroLargeTextSuffixes` 会误以为要走 legacy `suffix` 兜底。
 */
function normalizeMetroLargeTextSuffixes(
  value: unknown,
  length: number,
): MetroWayfindingLargeTextSuffix[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const raw = item as Partial<MetroWayfindingLargeTextSuffix>;
      const at = Math.round(Number(raw?.at) || 0);
      return { at: Math.max(0, Math.min(length, at)), value: normalizeString(raw?.value, 24) };
    })
    .filter((item) => item.value.length > 0)
    .sort((left, right) => left.at - right.at);
}

function normalizeOptionalColor(value: unknown): string | undefined {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
    ? value.toUpperCase()
    : undefined;
}
