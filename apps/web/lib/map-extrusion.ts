/**
 * 俯视 2.5D 体块：默认高度、屏幕挤出与墙面着色。
 *
 * 地图底图仍是平面瓦片，这里只把区域 POI 的地面轮廓沿固定方向抬高，再补上侧墙与
 * 投影，形成「从东南上方俯视」的建筑体块感。所有计算都是纯函数，便于离线校验，
 * 以后若换成真正的 3D 相机，也只需要替换这一层投影。
 *
 * 约定：屏幕坐标 Y 轴向下，顶面相对底面向左上方偏移，因此相机位于东南上方；
 * 由此只有朝向东南（下、右）的边会露出侧墙。
 */

export interface ExtrusionPoint {
  left: number;
  top: number;
}

export interface ExtrusionShift {
  left: number;
  top: number;
}

export interface ExtrusionRingInput {
  /** 已经投影到屏幕的地面轮廓。 */
  points: readonly ExtrusionPoint[];
  /** 顶面相对地面抬高的像素；<= 0 表示不挤出。 */
  heightPx: number;
  /** 内环或负向图形：墙面朝向洞内，可见边与法线方向相反。 */
  inverted?: boolean;
  /**
   * 逐顶点顶面位置（中心透视）。不传时退回固定方向的斜二测位移，
   * 两者共用同一套墙面生成与可见性判断。
   */
  topPoints?: readonly ExtrusionPoint[];
}

export interface ExtrusionWallPath {
  d: string;
  /** 0–3，数字越大墙面越亮，渲染时映射到不同深浅。 */
  tone: number;
  /** 墙面四个顶点的平均屏幕深度（left + top），用于跨体块的面级排序。 */
  depth: number;
}

export interface ExtrusionPalette {
  roof: string;
  roofStroke: string;
  /** 按 tone 从暗到亮排列的墙面颜色。 */
  walls: readonly [string, string, string, string];
}

/** 相机方位：顶面相对底面向左上方偏移，等价于从东南上方俯视。 */
export const EXTRUSION_TOP_SHIFT_X = -0.45;
/** 顶面相对底面的竖直位移系数；负数表示向上。 */
export const EXTRUSION_TOP_SHIFT_Y = -0.8;

/**
 * 单点透视强度：越远离画面中心，顶面因「离相机更近」被放大得越多，
 * 让竖直棱线向中心外收敛。0.75 保留俯视立体感，又不会把边缘楼体拉得过高。
 */
export const EXTRUSION_PERSPECTIVE_STRENGTH = 0.75;
/** 透视深度常数（像素）：高度越大，倍率增长但不会无限放大。 */
export const EXTRUSION_PERSPECTIVE_DEPTH_PX = 300;
/** 透视缩放上限，避免贴边的高楼被拉成喇叭口。 */
export const EXTRUSION_PERSPECTIVE_MAX_RATIO = 0.3;

/** 每方块高度在屏幕上额外放大的比例，让楼体在俯视图里更容易读出来。 */
export const EXTRUSION_VERTICAL_EXAGGERATION = 0.95;
/**
 * 缩放对高度的影响用对数压缩：放大 2 倍只增高约 45%，放大 4 倍约 90%；
 * 缩小到一半时高度约 55%，缩到四分之一时压到接近下限。缩小越明显，体块越矮。
 */
const EXTRUSION_HEIGHT_ZOOM_LOG_FACTOR = 0.45;
const EXTRUSION_HEIGHT_MIN_ZOOM_FACTOR = 0.18;
/** 缩得很小时仍保留一点抬升，否则 2.5D 会完全消失。 */
export const EXTRUSION_MIN_HEIGHT_PX = 4;
/** 放到很大时限制抬升，避免一栋楼占满整个视口。 */
export const EXTRUSION_MAX_HEIGHT_PX = 480;
/** 顶面默认不透明度；保留半透明，让底图道路和标签仍然可读。 */
export const EXTRUSION_ROOF_OPACITY = 0.6;
/** 侧面不透明度；比顶面略实，体块边缘更清楚。 */
export const EXTRUSION_WALL_OPACITY = 0.84;
/** 3D 体块顶面的统一浅灰色。 */
export const BUILDING_ROOF_COLOR = '#e2e8ee';

/**
 * 各类目的峰值楼体高度（方块，1 方块约 1 米）。只对「楼栋」生效；院落、道路、
 * 场地类目一律为 0，保持平面。峰值出现在写字楼截面积附近，其他面积由双峰曲线回落。
 */
const CATEGORY_PEAK_HEIGHT_M: Readonly<Record<string, number>> = {
  // 写字楼/商业体量可以到 200m 量级。
  commerce: 200,
  // 设施类包含大厦，也包含消防站等；峰值低于纯写字楼。
  facility: 140,
  medical: 120,
  residence: 100,
  // 公共服务、展馆、体育、教育、产业通常不是单栋超高层。
  'public-service': 60,
  museum: 60,
  sports: 30,
  education: 30,
  industry: 25,
  dining: 20,
  scenery: 0,
  park: 0,
  parking: 0,
  road: 0,
  'pedestrian-path': 0,
  'metro-station': 0,
  'metro-entrance': 0,
  'ordinary-entrance': 0,
  'bus-stop': 0,
  'tram-station': 0,
  'railway-station': 0,
  'coach-station': 0,
  'ferry-port': 0,
  airport: 0,
};

const DEFAULT_PEAK_HEIGHT_M = 120;

/** 房间大小体块的基础高度：5 米左右。 */
const BASE_BUILDING_HEIGHT_M = 5;
/** 细小物体（旗杆、烟囱、天线）的额外尖峰高度；叠加基础高度后约 20 米。 */
const THIN_OBJECT_EXTRA_HEIGHT_M = 15;
/** 细小物体尖峰的面积尺度（方块²）。 */
const THIN_OBJECT_AREA_M2 = 2.5;
/** 写字楼类截面积的峰值位置（方块²，约 45×45）。 */
const OFFICE_PEAK_AREA_M2 = 2000;
/** 高度—面积曲线在自然对数面积上的宽度，越大峰越宽。 */
const OFFICE_PEAK_LOG_WIDTH = 0.8;
const MIN_BUILDING_HEIGHT_M = 3;
const MAX_BUILDING_HEIGHT_M = 220;

const WALL_DARKEN_BY_TONE = [0.5, 0.4, 0.3, 0.2] as const;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function roundHundredth(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatPoint(point: ExtrusionPoint): string {
  return `${roundHundredth(point.left)} ${roundHundredth(point.top)}`;
}

function signedArea(points: readonly ExtrusionPoint[]): number {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    if (!current || !next) continue;
    area += current.left * next.top - next.left * current.top;
  }
  return area;
}

/** 鼠标/触摸依旧落在平面轮廓上，所以这里只输出视觉位移。 */
export function getExtrusionShift(heightPx: number): ExtrusionShift {
  const safeHeight = Number.isFinite(heightPx) && heightPx > 0 ? heightPx : 0;
  return {
    left: safeHeight * EXTRUSION_TOP_SHIFT_X,
    top: safeHeight * EXTRUSION_TOP_SHIFT_Y,
  };
}

/** 高度带来的透视放大率：0 表示画面中心，越大表示离中心越远/越高。 */
export function getExtrusionPerspectiveRatio(heightPx: number, strengthScale = 1): number {
  if (!Number.isFinite(heightPx) || heightPx <= 0) return 0;
  const safeScale = Number.isFinite(strengthScale) ? clamp(strengthScale, 0, 2) : 1;
  const ratio =
    (EXTRUSION_PERSPECTIVE_STRENGTH * safeScale * heightPx) /
    (heightPx + EXTRUSION_PERSPECTIVE_DEPTH_PX);
  return clamp(ratio, 0, EXTRUSION_PERSPECTIVE_MAX_RATIO);
}

/**
 * 中心透视下的顶面位置：所有楼体统一向上抬起，再按「离画面中心多远」向外放大，
 * 让左侧楼体露出东墙、右侧楼体露出西墙，竖棱线向灭点收敛。
 * strengthScale 随地图缩放变化：缩得越小透视越轻，放大后透视更强。
 */
export function projectExtrusionTop(
  point: ExtrusionPoint,
  heightPx: number,
  origin: ExtrusionPoint,
  strengthScale = 1,
): ExtrusionPoint {
  const shift = getExtrusionShift(heightPx);
  const ratio = getExtrusionPerspectiveRatio(heightPx, strengthScale);
  return {
    left: point.left + shift.left + (point.left - origin.left) * ratio,
    top: point.top + shift.top + (point.top - origin.top) * ratio,
  };
}

/** 占地面积（方块²）用环的世界坐标包围盒估算；负向环不改变形状本身的占地。 */
export function getRingFootprintArea(coordinates: readonly (readonly [number, number])[]): number {
  return getRingFootprintMetrics(coordinates).area;
}

export interface RingFootprintMetrics {
  area: number;
  width: number;
  depth: number;
  /** 长边 / 短边，>= 1；用于判断形状是否过于细长。 */
  aspect: number;
}

/**
 * 同时给出面积与长宽比。默认高度既要看占地大小，也要避免把一条长条状区域
 * 当成小体量塔楼拔高。
 */
export function getRingFootprintMetrics(
  coordinates: readonly (readonly [number, number])[],
): RingFootprintMetrics {
  if (coordinates.length < 3) {
    return { area: 0, width: 0, depth: 0, aspect: 1 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const coordinate of coordinates) {
    const [x, z] = coordinate;
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minZ)) {
    return { area: 0, width: 0, depth: 0, aspect: 1 };
  }
  const width = Math.max(0, maxX - minX);
  const depth = Math.max(0, maxZ - minZ);
  const longSide = Math.max(width, depth);
  const shortSide = Math.min(width, depth);
  return {
    area: width * depth,
    width,
    depth,
    aspect: shortSide > 0 ? Math.max(1, longSide / shortSide) : 1,
  };
}

export interface DefaultBuildingHeightOptions {
  /** 显式 `areaKind: 'building'`：即使类目峰值是 0，也按通用楼栋曲线估算。 */
  forceBuilding?: boolean;
}

/**
 * 没有显式体块时，按「占地规模 + 类目峰值」估一个默认高度。
 *
 * 高度—面积关系看成一窄一宽两个正态分布叠加：
 *   - 细小物体（旗杆、烟囱、天线，占地只有几平方米）有一个约 20 米的尖峰；
 *   - 房间大小的体块回落到 5 米左右；
 *   - 面积继续增大时，主峰以写字楼截面积（约 2000 方块²）为中心升高到类目峰值
 *     （办公类约 200 米）；
 *   - 面积再大则回落到 5～6 米，避免商场、厂房、校园被拔成巨型地块。
 * 细长形状按长宽比折减，不参与细小物体尖峰，也不会因面积接近写字楼而被拔高。
 * 返回 0 表示该形状保持平面（道路、停车场、院落等）。显式 `forceBuilding`
 * 会把场地类目的 0 峰值替换为通用楼栋峰值。
 */
export function getDefaultBuildingHeightBlocks(
  categoryId: string | null | undefined,
  footprintAreaBlocks: number,
  aspectRatio = 1,
  options: DefaultBuildingHeightOptions = {},
): number {
  const categoryPeak = categoryId
    ? (CATEGORY_PEAK_HEIGHT_M[categoryId] ?? DEFAULT_PEAK_HEIGHT_M)
    : DEFAULT_PEAK_HEIGHT_M;
  if (categoryPeak <= 0 && !options.forceBuilding) return 0;
  const peak = categoryPeak > 0 ? categoryPeak : DEFAULT_PEAK_HEIGHT_M;
  const area =
    Number.isFinite(footprintAreaBlocks) && footprintAreaBlocks > 0 ? footprintAreaBlocks : 0;
  const aspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const logRatio = Math.log(Math.max(area, 0.5) / OFFICE_PEAK_AREA_M2) / OFFICE_PEAK_LOG_WIDTH;
  const officeFactor = Math.exp(-0.5 * logRatio * logRatio);
  // 长宽比越大，主峰折减越明显；长条墙不会因为「面积刚好接近写字楼」而被拔高。
  const slendernessFactor = 1 / (1 + 0.8 * Math.max(0, aspect - 2));
  const thinFactor =
    Math.exp(-0.5 * ((aspect - 1) / 1.2) ** 2) * Math.exp(-0.5 * (area / THIN_OBJECT_AREA_M2) ** 2);
  const mainHeight =
    BASE_BUILDING_HEIGHT_M + (peak - BASE_BUILDING_HEIGHT_M) * officeFactor * slendernessFactor;
  const height = mainHeight + THIN_OBJECT_EXTRA_HEIGHT_M * thinFactor;
  return clamp(Math.round(height * 10) / 10, MIN_BUILDING_HEIGHT_M, MAX_BUILDING_HEIGHT_M);
}

/** 方块高度换算成屏幕抬升像素；随缩放线性变化，并保留最小可见高度。 */
export function resolveExtrusionHeightPx(heightBlocks: number, mapScale: number): number {
  if (!Number.isFinite(heightBlocks) || heightBlocks <= 0) return 0;
  const scale = Number.isFinite(mapScale) && mapScale > 0 ? mapScale : 1;
  const zoomFactor = Math.max(
    EXTRUSION_HEIGHT_MIN_ZOOM_FACTOR,
    1 + Math.log2(scale) * EXTRUSION_HEIGHT_ZOOM_LOG_FACTOR,
  );
  return clamp(
    heightBlocks * zoomFactor * EXTRUSION_VERTICAL_EXAGGERATION,
    EXTRUSION_MIN_HEIGHT_PX,
    EXTRUSION_MAX_HEIGHT_PX,
  );
}

/**
 * 只生成朝向相机的墙面，并按明暗合成 4 条路径（同一色调合并，减少 DOM 节点）。
 * 返回的 tone 为 0（最暗）到 3（最亮），由渲染层映射成具体颜色。
 */
export function buildExtrusionWalls(rings: readonly ExtrusionRingInput[]): ExtrusionWallPath[] {
  const walls: ExtrusionWallPath[] = [];
  for (const ring of rings) {
    if (!(ring.heightPx > 0) || ring.points.length < 3) continue;
    const shift = getExtrusionShift(ring.heightPx);
    const tops =
      ring.topPoints && ring.topPoints.length === ring.points.length
        ? ring.topPoints
        : ring.points.map((point) => ({
            left: point.left + shift.left,
            top: point.top + shift.top,
          }));
    const vertices = ring.points.map((point, index) => ({
      base: point,
      top: tops[index] ?? point,
    }));
    const oriented = signedArea(ring.points) < 0 ? [...vertices].reverse() : vertices;
    const inverted = Boolean(ring.inverted);
    for (let index = 0; index < oriented.length; index += 1) {
      const from = oriented[index];
      const to = oriented[(index + 1) % oriented.length];
      if (!from || !to) continue;
      const edgeX = to.base.left - from.base.left;
      const edgeY = to.base.top - from.base.top;
      if (Math.abs(edgeX) < 0.01 && Math.abs(edgeY) < 0.01) continue;
      // 中心透视下每条边的顶面位移不同，用边中点的位移判断朝向；内环取相反方向。
      const shiftX = (to.top.left - to.base.left + from.top.left - from.base.left) / 2;
      const shiftY = (to.top.top - to.base.top + from.top.top - from.base.top) / 2;
      const cross = edgeX * shiftY - edgeY * shiftX;
      if (inverted ? cross >= 0 : cross <= 0) continue;
      const normalX = inverted ? -edgeY : edgeY;
      const normalY = inverted ? edgeX : -edgeX;
      const length = Math.hypot(normalX, normalY) || 1;
      // 东侧略亮、南侧略暗，让相邻墙面能区分开。
      const brightness = 0.6 + 0.2 * (normalX / length) - 0.04 * (normalY / length);
      const tone = clamp(Math.round((brightness - 0.5) / 0.1), 0, 3);
      const quad = [
        `M ${formatPoint(from.base)}`,
        `L ${formatPoint(to.base)}`,
        `L ${formatPoint(to.top)}`,
        `L ${formatPoint(from.top)}`,
        'Z',
      ].join(' ');
      const depth =
        (from.base.left +
          from.base.top +
          to.base.left +
          to.base.top +
          from.top.left +
          from.top.top +
          to.top.left +
          to.top.top) /
        4;
      walls.push({ d: quad, tone, depth });
    }
  }
  return walls.sort((left, right) => left.tone - right.tone);
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseHexColor(color: string | undefined): RgbColor | undefined {
  if (!color) return undefined;
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color.trim());
  if (!match) return undefined;
  const value = match[1] ?? '';
  const alpha = match[2] ? Number.parseInt(match[2], 16) / 255 : 1;
  return {
    r: Number.parseInt(value.slice(0, 2), 16),
    g: Number.parseInt(value.slice(2, 4), 16),
    b: Number.parseInt(value.slice(4, 6), 16),
    a: Number.isFinite(alpha) ? alpha : 1,
  };
}

function mixRgb(from: RgbColor, to: RgbColor, ratio: number): RgbColor {
  const amount = clamp(ratio, 0, 1);
  return {
    r: Math.round(from.r + (to.r - from.r) * amount),
    g: Math.round(from.g + (to.g - from.g) * amount),
    b: Math.round(from.b + (to.b - from.b) * amount),
    a: from.a,
  };
}

function toHex(color: RgbColor): string {
  const channel = (value: number) => clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0');
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

/**
 * 由区域填充色推导体块配色：顶面提亮，墙面按明暗分级压暗。
 * 楼栋默认填充是白色，但纯白顶面会和白色道路、浅色底图糊在一起，因此近白色
 * 会压成浅灰蓝屋顶；带语义色的楼栋仍保留同色系。
 */
export function getExtrusionPalette(baseColor: string | undefined): ExtrusionPalette {
  const base = parseHexColor(baseColor) ?? { r: 255, g: 255, b: 255, a: 1 };
  const white = { r: 255, g: 255, b: 255, a: 1 };
  const shadow = { r: 11, g: 18, b: 32, a: 1 };
  const luminance = (0.2126 * base.r + 0.7152 * base.g + 0.0722 * base.b) / 255;
  const roof =
    luminance > 0.86
      ? (parseHexColor(BUILDING_ROOF_COLOR) ?? { r: 226, g: 232, b: 238, a: 1 })
      : mixRgb(base, white, 0.16);
  return {
    roof: toHex(roof),
    roofStroke: toHex(mixRgb(base, shadow, 0.3)),
    walls: WALL_DARKEN_BY_TONE.map((amount) => toHex(mixRgb(roof, shadow, amount))) as unknown as [
      string,
      string,
      string,
      string,
    ],
  };
}

/** 顶面保留半透明；显式填了更低透明度时仍限制在可读区间，避免完全看穿体块。 */
export function getExtrusionRoofOpacity(styleFillOpacity: number | undefined): number {
  if (styleFillOpacity === undefined || !Number.isFinite(styleFillOpacity)) {
    return EXTRUSION_ROOF_OPACITY;
  }
  return clamp(styleFillOpacity, 0.42, 0.82);
}
