import {
  createMetroWayfindingId,
  extractMetroWayfindingLineNumber,
  isMetroWayfindingExitOnlyTextElement,
  isMetroWayfindingMnTextRow,
  METRO_WAYFINDING_BACKGROUND,
  METRO_WAYFINDING_TEMPLATE_ID,
  sortMetroWayfindingTextRowsForLayout,
  summarizeMetroWayfindingLayout,
  withMetroWayfindingMnTextRow,
  type MetroWayfindingCombinationChild,
  type MetroWayfindingElement,
  type MetroWayfindingFacilityElement,
  type MetroWayfindingFrameShape,
  type MetroWayfindingLargeTextElement,
  type MetroWayfindingLayout,
  type MetroWayfindingMainSegment,
  type MetroWayfindingTextElement,
} from './metro-wayfinding';
import { resolveMetroWayfindingHohhotMnText } from './metro-wayfinding-hohhot-mn';
import {
  createMetroWayfindingBeijingClassicLineBadge,
  resolveMetroWayfindingReadableForeground,
  METRO_WAYFINDING_BEIJING_CLASSIC_STYLE,
  type MetroWayfindingBeijingClassicLineBadgeInput,
} from './metro-wayfinding-city-style-spec';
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
 * 2. `applyMetroWayfindingLocalStyle`：把模板库示例按「北京经典」做结构级还原。北京经典的
 *    颜色 / 车头标 / 出口牌等口径统一来自 `metro-wayfinding-city-style-spec.ts`（与 NaL
 *    导入共用一份规格），当前已还原：
 *    - 画布底色切 NaL 主题 A 深蓝 `#092F52`、前景白；大连 / 长春用沈阳默认深灰 `#262626`
 *      （各自再叠加本城差异，见 `MetroWayfindingCityStyleId`）；
 *    - 线路标 → 线路色「车头标」组合框（编号 + 「号线 / Line N」反白，亮色线路色自动深色字），
 *      而不是沈阳标准的行内线路色编号 chip；
 *    - **车头标替换地铁标**：模板里的 `subway` 图标换成 `train-head` 车头标块——单线路用线路色
 *      填充，多线路合并为一个「无填充带框」车头标；
 *    - 出口 → 直接沿用沈阳旧版样式的绿色出口字标（`exit-classic` + `#009F3C` 底），
 *      并删掉重复的「出口 / EXIT」文本；
 *    - 箭头 → 8 方向箭头（`style: 'classic'`）。
 *    站名牌底版、字距 / 字体、双色设施图标等差异项见四栏清单，尚未实现，不做臆造。
 *
 * 说明：样式变换只作用于模板库示例（预览 / 套用），不写回存档格式；用户套用后得到的是
 * 普通导视牌工程，可继续在编辑器里逐元素修改。
 */

/**
 * 城市样式 id：
 * - `shenyang-standard`：沈阳 / 辽宁标准（现有模板库默认样式，不做额外还原）；
 * - `beijing-classic`：北京经典样式（沈阳以外城市的默认「本地样式还原」近似方案）；
 * - `beijing-classic-shenyang-background`：北京经典版式 + **沈阳默认深灰底色**（历史变体，
 *   保留兼容；大连 / 长春已各自映射到 `dalian` / `changchun`）；
 * - `dalian`：大连（北京经典版式 + 深灰底 + **车头标不染线路色** + 出口用普通出口图标并保留
 *   「出口 / EXIT」文本）；
 * - `changchun`：长春（北京经典版式 + 深灰底 + **出口字标去底色、缩到 0.85**）；
 * - `harbin`：哈尔滨专属样式（拆框线路标 + 无框黄色出口体系）；
 * - `hohhot`：呼和浩特专属样式（哈尔滨口径 + 北京深蓝底、出口加框、线路方框 1:1、地铁图标不染线路色、
 *   线路编号字统一 1、蒙文行）；
 * - `shanghai`：上海（深青/墨蓝底 + 出口黄体系 + 线路色组合框，保留 subway 图标、15 方向箭头；
 *   官方色卡与出口牌完整版式待实拍复核）；
 * - `hongkong`：香港（繁体中文 + 英文双语、线名代替编号、绿色出口字标近似、保留 subway 图标与
 *   15 方向箭头；港铁宋等字体不可商用，只能近似并记录折损）；
 * - `nanjing`：南京（深色牌带近似、线路色方块 + 白数字的拆框线路标、保留已确认口径外的造型不动；
 *   出口牌代际冲突、官方线路色未核实）；
 * - `fuzhou`：福州（2026-12-02 起升级为「完善中」并纳入机器人随机物料；视觉仍按北京经典近似，
 *   公开依据不足的部分继续按近似口径，出口编号规则属数据层、官方线路色与牌面版式待实拍复核）。
 */
export type MetroWayfindingCityStyleId =
  | 'shenyang-standard'
  | 'beijing-classic'
  | 'beijing-classic-shenyang-background'
  | 'dalian'
  | 'changchun'
  | 'harbin'
  | 'hohhot'
  | 'shanghai'
  | 'hongkong'
  | 'nanjing'
  | 'fuzhou';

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
/**
 * 本地样式首轮暂按北京经典、但画布底色用沈阳默认底色的城市。
 * 2026-12-01 起大连 / 长春各自有专属样式 id（`dalian` / `changchun`），这里仅保留历史常量。
 */
export const METRO_WAYFINDING_SHENYANG_BACKGROUND_CITY_IDS = ['dalian', 'changchun'] as const;
/** 北京经典 + 沈阳默认底色变体的 id（历史值，保留兼容；城市已映射到 dalian / changchun）。 */
export const METRO_WAYFINDING_BEIJING_CLASSIC_SHENYANG_BACKGROUND_STYLE_ID: MetroWayfindingCityStyleId =
  'beijing-classic-shenyang-background';
const SHENYANG_BACKGROUND_CITY_ID_SET = new Set<string>(
  METRO_WAYFINDING_SHENYANG_BACKGROUND_CITY_IDS,
);
/** 大连专属本地样式 id（北京经典版式 + 车头标不染线路色 + 出口用普通出口图标并保留 出口/EXIT 文本）。 */
export const METRO_WAYFINDING_DALIAN_STYLE_ID: MetroWayfindingCityStyleId = 'dalian';
/** 长春专属本地样式 id（北京经典版式 + 出口字标去底色、缩到 0.85）。 */
export const METRO_WAYFINDING_CHANGCHUN_STYLE_ID: MetroWayfindingCityStyleId = 'changchun';
/** 长春出口字标的缩放（北京经典的 0.9 再缩到 0.85）。 */
export const METRO_WAYFINDING_CHANGCHUN_EXIT_SCALE = 0.85;
/** 哈尔滨市专属本地样式 id 常量。 */
export const METRO_WAYFINDING_HARBIN_STYLE_ID: MetroWayfindingCityStyleId = 'harbin';
/** 哈尔滨 OpenMap 城市 id。 */
const METRO_WAYFINDING_HARBIN_CITY_ID = 'harbin';
/**
 * 哈尔滨样式的高亮黄：出口图标、箭头与它们旁边的文本 / 大文本统一用这个色。
 * 观感口径来自用户指定（黄色出口），换色只改这一处。
 */
export const METRO_WAYFINDING_HARBIN_ACCENT_COLOR = '#FFD100';
/** 哈尔滨线路方框的宽高比（宽 / 高）：0.5 = 窄高竖框（42.5 × 85）。 */
export const METRO_WAYFINDING_HARBIN_LINE_BOX_ASPECT_RATIO = 0.5;
/** 呼和浩特专属本地样式 id 常量。 */
export const METRO_WAYFINDING_HOHHOT_STYLE_ID: MetroWayfindingCityStyleId = 'hohhot';
/** 呼和浩特 OpenMap 城市 id。 */
const METRO_WAYFINDING_HOHHOT_CITY_ID = 'hohhot';
/** 呼和浩特线路方框的宽高比：1 = 正方形（与哈尔滨的窄高框区分）。 */
export const METRO_WAYFINDING_HOHHOT_LINE_BOX_ASPECT_RATIO = 1;
/** 上海专属本地样式 id 常量。 */
export const METRO_WAYFINDING_SHANGHAI_STYLE_ID: MetroWayfindingCityStyleId = 'shanghai';
/** 上海 OpenMap 城市 id。 */
const METRO_WAYFINDING_SHANGHAI_CITY_ID = 'shanghai';
/**
 * 上海画布底色：2018 年上海火车站 1 号线站台实拍取样近似（深青 / 墨蓝）。
 *
 * **非官方色值**：上海地铁不公开线路色之外的画布色卡，官方线网图也不印 hex；
 * 该值只按 B 级实拍近似，待官方色卡 / 最新实拍复核后可能调整。
 */
export const METRO_WAYFINDING_SHANGHAI_BACKGROUND = '#04303F';
/**
 * 上海出口体系强调色：2018 实拍 + Wikimedia Commons「Shmetro Exit Sign」复刻矢量（`#F4CD20`）近似。
 *
 * 出口图标、「出口 / EXIT」文本、出口一侧的箭头与设施图标统一用该色；
 * 与官方 FAQ「出站方向白字」冲突（见 `docs/METRO_CITY_STYLE_SHANGHAI_PLAN.md`），待实拍核定。
 */
export const METRO_WAYFINDING_SHANGHAI_EXIT_ACCENT = '#F4CD20';
/**
 * 上海出口图标的缩放：实拍里出口图标比编号字略小、与普通设施图标同档；
 * 用户反馈「出口图标偏大」，先收到 0.8（待实拍复核）。
 */
export const METRO_WAYFINDING_SHANGHAI_EXIT_SCALE = 0.8;
/**
 * 上海线路标方框的宽高比（宽 / 高）：用户反馈接近哈尔滨的拆框线路标，但框更宽，
 * 取 0.7（哈尔滨是 0.5、正方形是 1）。
 */
export const METRO_WAYFINDING_SHANGHAI_LINE_BOX_ASPECT_RATIO = 0.7;
/** 香港专属本地样式 id 常量。 */
export const METRO_WAYFINDING_HONGKONG_STYLE_ID: MetroWayfindingCityStyleId = 'hongkong';
/** 香港 OpenMap 城市 id。 */
const METRO_WAYFINDING_HONGKONG_CITY_ID = 'hongkong';
/**
 * 香港画布底色：公开资料未确认（港铁站内牌面实际以深灰 / 黑底白字为主）。
 * 第一轮先用中性深灰 `#262626` 近似，等站台 / 站厅实拍再定；写进「未还原元素」。
 */
export const METRO_WAYFINDING_HONGKONG_BACKGROUND = '#262626';
/**
 * 港铁出口标志绿：Wikimedia Commons「MTR Exit Sign」取样 `#00944F`（B/C 级近似）。
 * 出口牌复用 `exit-classic` 绿色字标（自带 EXIT 字样）；正片的「出」字与灯箱版式未还原。
 */
export const METRO_WAYFINDING_HONGKONG_EXIT_GREEN = '#00944F';
/** 南京专属本地样式 id 常量。 */
export const METRO_WAYFINDING_NANJING_STYLE_ID: MetroWayfindingCityStyleId = 'nanjing';
/** 南京 OpenMap 城市 id。 */
const METRO_WAYFINDING_NANJING_CITY_ID = 'nanjing';
/**
 * 南京画布底色：用户指定改用北京经典深蓝 `#092F52`（与 2025 实拍近黑牌带不同，
 * 但用户判断深蓝更接近南京标识整体口径；官方色值未核实）。
 */
export const METRO_WAYFINDING_NANJING_BACKGROUND = '#092F52';
/**
 * 南京线路标方框的宽高比（宽 / 高）：用户指定 0.6（比正方形更窄，接近实拍方块比例）。
 */
export const METRO_WAYFINDING_NANJING_LINE_BOX_ASPECT_RATIO = 0.6;
/** 福州专属本地样式 id 常量。 */
export const METRO_WAYFINDING_FUZHOU_STYLE_ID: MetroWayfindingCityStyleId = 'fuzhou';
/** 福州 OpenMap 城市 id。 */
const METRO_WAYFINDING_FUZHOU_CITY_ID = 'fuzhou';

/**
 * 模板库「样式」下拉里**已实现**的本地样式，顺序即下拉里的排序
 * （本地样式 → 沈阳新版 → 沈阳旧版 → 北京经典 → 大连 → 长春 → 哈尔滨 → 呼和浩特 → 上海）。
 *
 * 新增城市样式时：在这里登记 → 补一个 `metroWayfindingEditor.examples.style*` 标签 → 接城市映射。
 */
export const METRO_WAYFINDING_LOCAL_STYLE_IDS: readonly MetroWayfindingCityStyleId[] = [
  METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID,
  METRO_WAYFINDING_DALIAN_STYLE_ID,
  METRO_WAYFINDING_CHANGCHUN_STYLE_ID,
  METRO_WAYFINDING_HARBIN_STYLE_ID,
  METRO_WAYFINDING_HOHHOT_STYLE_ID,
  METRO_WAYFINDING_SHANGHAI_STYLE_ID,
  METRO_WAYFINDING_HONGKONG_STYLE_ID,
  METRO_WAYFINDING_NANJING_STYLE_ID,
  METRO_WAYFINDING_FUZHOU_STYLE_ID,
];

/** 某个值是否是「已实现的本地样式 id」（用于模板库样式下拉的取值校验）。 */
export function isMetroWayfindingLocalStyleId(value: string): value is MetroWayfindingCityStyleId {
  return (METRO_WAYFINDING_LOCAL_STYLE_IDS as readonly string[]).includes(value);
}

/**
 * 「城市 id → 已实现本地样式」登记表。
 *
 * 口径（2026-12-01 用户要求）：
 * - 只有**已实现专属本地样式**的城市，或**已确认可以直接复用其他城市本地样式**的城市才登记；
 * - **机器人随机物料的 OpenMap 数据源只从登记表里的城市抽取**（见 `qq-bot-material.ts` 的
 *   `resolveOpenMapCityLocalStyle`），避免把「北京经典兜底」当成某城市当地正式样式；
 * - 网页模板库对任意 OpenMap 城市仍提供「本地样式还原」：登记城市用本城样式，
 *   未登记城市**以北京经典兜底**（见 `resolveMetroWayfindingCityStyleContext`）。
 *
 * 新增城市时：先在 `METRO_WAYFINDING_LOCAL_STYLE_IDS` 登记样式 id，再在这里登记城市映射；
 * `source: 'reuse'` 表示「已确认可直接复用该城市样式」，必须写清依据（用户确认 / 实拍对照）。
 */
export interface MetroWayfindingCityLocalStyleEntry {
  /** CGo OpenMap 城市 id（小写）。 */
  cityId: string;
  /** 城市中文名（错误提示与 UI 用；不依赖城市目录是否加载成功）。 */
  cityName: string;
  styleId: MetroWayfindingCityStyleId;
  /** `dedicated` = 本城专属样式；`reuse` = 已确认可直接复用其他城市样式。 */
  kind: 'dedicated' | 'reuse';
  /**
   * 机器人随机物料是否可抽该城市（缺省 `true`）。
   *
   * 2026-12-01 用户要求：机器人 OpenMap 随机物料只从「已有本地样式 / 已确认可直接复用」的城市抽取。
   * 2026-12-02 用户要求：福州升级为「完善中」并允许抽取；公开依据仍不足时可在 `note` 里说明，
   * 但不再单独用 `false` 排除城市（真正缺本地样式、没有登记条目的城市仍会被拦在抽取之外）。
   */
  robotMaterialEligible?: boolean;
  /** 依据说明：改动这一条前先读它。 */
  note: string;
}

const METRO_WAYFINDING_CITY_LOCAL_STYLES: readonly MetroWayfindingCityLocalStyleEntry[] = [
  {
    cityId: 'beijing',
    cityName: '北京',
    styleId: METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID,
    kind: 'dedicated',
    note: '北京经典 = 北京本地口径（NaL 经典系列实拍工程）。',
  },
  {
    cityId: 'dalian',
    cityName: '大连',
    styleId: METRO_WAYFINDING_DALIAN_STYLE_ID,
    kind: 'dedicated',
    note: '2026-12-01 用户指定的大连专属样式（北京经典版式 + 深灰底 + 车头标不染线路色）。',
  },
  {
    cityId: 'changchun',
    cityName: '长春',
    styleId: METRO_WAYFINDING_CHANGCHUN_STYLE_ID,
    kind: 'dedicated',
    note: '2026-12-01 用户指定的长春专属样式（出口字标去底色、缩放 0.85）。',
  },
  {
    cityId: 'harbin',
    cityName: '哈尔滨',
    styleId: METRO_WAYFINDING_HARBIN_STYLE_ID,
    kind: 'dedicated',
    note: '用户指定的哈尔滨专属样式（拆框线路标 + 无框黄色出口体系）。',
  },
  {
    cityId: 'hohhot',
    cityName: '呼和浩特',
    styleId: METRO_WAYFINDING_HOHHOT_STYLE_ID,
    kind: 'dedicated',
    note: '用户指定的呼和浩特专属样式（哈尔滨口径 + 蒙文行 + 深蓝底 + 出口加框）。',
  },
  {
    cityId: 'shanghai',
    cityName: '上海',
    styleId: METRO_WAYFINDING_SHANGHAI_STYLE_ID,
    kind: 'dedicated',
    note: '2026-12-01 首轮方案：B 级实拍 + 官方 FAQ（深青底 + 出口黄体系 + 线路色组合框）；官方色卡 / 出口牌完整版式待实拍复核。',
  },
  {
    cityId: 'hongkong',
    cityName: '香港',
    styleId: METRO_WAYFINDING_HONGKONG_STYLE_ID,
    kind: 'dedicated',
    note: '2026-12-01 首轮方案：繁体中文 + 英文、线名代替编号、绿色出口字标 `#00944F` 近似；画布底色与字体待实拍 / 官方资料复核。',
  },
  {
    cityId: 'nanjing',
    cityName: '南京',
    styleId: METRO_WAYFINDING_NANJING_STYLE_ID,
    kind: 'dedicated',
    note: '2026-12-01 首轮方案：B 级实拍（深色牌带 + 线路色方块数字 + 大写拼音站名）近似；官方线路色 / 出口牌代际口径未核实。',
  },
  {
    cityId: 'fuzhou',
    cityName: '福州',
    styleId: METRO_WAYFINDING_FUZHOU_STYLE_ID,
    kind: 'dedicated',
    note: '2026-12-01 首轮注册：公开依据不足（只有出口编号规则 / 线路命名，牌面版式与官方线路色未核实），视觉按北京经典近似；2026-12-02 用户要求升级为「完善中」并开放机器人随机物料（仍属近似还原，后续实拍后继续替换细节）。',
  },
];

const METRO_WAYFINDING_CITY_LOCAL_STYLE_BY_ID: ReadonlyMap<
  string,
  MetroWayfindingCityLocalStyleEntry
> = new Map(METRO_WAYFINDING_CITY_LOCAL_STYLES.map((entry) => [entry.cityId, entry]));

/** 已登记本地样式映射的城市条目（顺序即错误提示 / 文档里的城市顺序）。 */
export function listMetroWayfindingCityLocalStyles(): readonly MetroWayfindingCityLocalStyleEntry[] {
  return METRO_WAYFINDING_CITY_LOCAL_STYLES;
}

/**
 * 城市 id → 已实现（或已确认可复用）的本地样式 id。
 *
 * 沈阳返回 `null`（沈阳标准就是当地样式，走示例线网口径，不属于「本地样式还原」）；
 * 未登记城市也返回 `null` —— 调用方需要兜底时用
 * `METRO_WAYFINDING_DEFAULT_LOCAL_CITY_STYLE`（北京经典）。
 */
export function resolveMetroWayfindingCityLocalStyleId(
  cityId: string,
): MetroWayfindingCityStyleId | null {
  const id = String(cityId ?? '')
    .trim()
    .toLowerCase();
  if (!id || id === METRO_WAYFINDING_SHENYANG_CITY_ID) return null;
  return METRO_WAYFINDING_CITY_LOCAL_STYLE_BY_ID.get(id)?.styleId ?? null;
}

/** 该城市是否有可直接使用的本地样式（模板库 / 默认样式口径）。 */
export function supportsMetroWayfindingCityLocalStyle(cityId: string): boolean {
  return resolveMetroWayfindingCityLocalStyleId(cityId) !== null;
}

/**
 * 该城市是否可用于「机器人随机物料」的 OpenMap 抽取（2026-12-01 用户要求）。
 *
 * - 沈阳：走示例线网口径，返回 `true`；
 * - 其它城市：必须已登记本地样式，**且** `robotMaterialEligible !== false`
 *   （公开依据不足、视觉仍是北京经典兜底的城市暂不抽）。
 */
export function supportsMetroWayfindingCityRobotMaterial(cityId: string): boolean {
  const id = String(cityId ?? '')
    .trim()
    .toLowerCase();
  if (!id) return false;
  if (id === METRO_WAYFINDING_SHENYANG_CITY_ID) return true;
  return (
    METRO_WAYFINDING_CITY_LOCAL_STYLE_BY_ID.get(id)?.robotMaterialEligible !== false &&
    METRO_WAYFINDING_CITY_LOCAL_STYLE_BY_ID.has(id)
  );
}

/** 机器人可抽随机物料的城市中文名列表（错误提示 / 文档用）。 */
export function describeMetroWayfindingRobotMaterialCities(): string {
  return METRO_WAYFINDING_CITY_LOCAL_STYLES.filter((entry) => entry.robotMaterialEligible !== false)
    .map((entry) => entry.cityName)
    .join('、');
}

/** 已登记城市的「中文名/样式」摘要，用于提示文案（如机器人错误提示）。 */
export function describeMetroWayfindingLocalStyleCities(): string {
  return METRO_WAYFINDING_CITY_LOCAL_STYLES.map((entry) => entry.cityName).join('、');
}

/**
 * 城市本地样式的「准备程度」（2026-12-01 用户要求：城市 chip 要反映样式准备情况）。
 *
 * - `baseline`：标准基线（2026-12-02 用户要求新增，目前仅沈阳）：沈阳标准就是当地样式、
 *   也是其它城市近似还原的对照基线，模板库不需要额外还原，标记为「标准基线」；
 * - `implemented`：已有可用本地样式（含只缺个别板式的城市），界面上标记为「完善中」，
 *   **允许机器人随机物料抽取**；
 * - `pending-evidence`：样式已注册，但公开依据不足、暂不用于机器人（目前没有城市处于该档，保留扩展）；
 * - `fallback`：没有专属本地样式，模板库按北京经典兜底。
 */
export type MetroWayfindingCityStyleReadiness =
  'baseline' | 'implemented' | 'pending-evidence' | 'fallback';

export function resolveMetroWayfindingCityStyleReadiness(
  cityId: string,
): MetroWayfindingCityStyleReadiness {
  const normalized = String(cityId ?? '')
    .trim()
    .toLowerCase();
  // 沈阳：沈阳标准就是当地样式（走示例线网口径，不登记「本地样式还原」），
  // 也是所有本地样式近似还原的对照基线；城市列表里不能显示成「北京经典兜底」。
  if (normalized === METRO_WAYFINDING_SHENYANG_CITY_ID) return 'baseline';
  const entry = METRO_WAYFINDING_CITY_LOCAL_STYLE_BY_ID.get(normalized);
  if (!entry) return 'fallback';
  return entry.robotMaterialEligible === false ? 'pending-evidence' : 'implemented';
}

/** 准备程度排序：标准基线 → 完善中 → 待实拍 → 北京经典兜底。 */
export function compareMetroWayfindingCityStyleReadiness(
  left: MetroWayfindingCityStyleReadiness,
  right: MetroWayfindingCityStyleReadiness,
): number {
  const order: Record<MetroWayfindingCityStyleReadiness, number> = {
    baseline: 0,
    implemented: 1,
    'pending-evidence': 2,
    fallback: 3,
  };
  return order[left] - order[right];
}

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
  /** 默认样式：登记城市用本城本地样式，未登记城市按北京经典兜底；沈阳 / 无城市按沈阳标准。 */
  defaultStyle: MetroWayfindingCityStyleId;
  /**
   * 默认样式是否是「北京经典兜底」（城市没有已实现的专属本地样式）。
   * 沈阳 / 无城市 / 已登记城市均为 false。
   */
  usesFallbackDefaultStyle: boolean;
  /** 可选样式（仅 supportsLocalStyleRestore 时有意义）：默认样式与沈阳标准。 */
  availableStyles: readonly MetroWayfindingCityStyleId[];
}

/**
 * 数据源切换城市后，模板库「样式」下拉应默认选中的值。
 *
 * - 沈阳以外 OpenMap 城市 → `local`（解析为 `defaultStyle`；没有专属样式时北京经典兜底）；
 * - 沈阳示例线网 / 沈阳 OpenMap / 服务器线网 / 导入工程 → `modern`（沈阳新版，不做额外还原）。
 */
export function resolveMetroWayfindingDefaultStyleSelection(
  context: Pick<MetroWayfindingCityStyleContext, 'supportsLocalStyleRestore'>,
): 'local' | 'modern' {
  return context.supportsLocalStyleRestore ? 'local' : 'modern';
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
    usesFallbackDefaultStyle: false,
    availableStyles: ['shenyang-standard'],
  };
  const noCityContext: MetroWayfindingCityStyleContext = {
    city: null,
    isShenyang: false,
    supportsLocalStyleRestore: false,
    defaultStyle: 'shenyang-standard',
    usesFallbackDefaultStyle: false,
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
  const defaultLocalStyle: MetroWayfindingCityStyleId =
    resolveMetroWayfindingCityLocalStyleId(cityId) ??
    // 未登记的沈阳以外城市：网页模板库仍提供「本地样式还原」，用北京经典兜底。
    METRO_WAYFINDING_DEFAULT_LOCAL_CITY_STYLE;
  return {
    city: { id: cityId, name: cityName || cityId },
    isShenyang: false,
    supportsLocalStyleRestore: true,
    defaultStyle: defaultLocalStyle,
    usesFallbackDefaultStyle: !resolveMetroWayfindingCityLocalStyleId(cityId),
    availableStyles: [defaultLocalStyle, 'shenyang-standard'],
  };
}

/**
 * 本地样式对应的画布底色：北京经典用 NaL 主题 A 深蓝 `#092F52`；
 * 「北京经典 + 沈阳默认底色」变体与哈尔滨专属样式用沈阳默认深灰 `#262626`。
 */
export function resolveMetroWayfindingLocalStyleBackground(
  style: MetroWayfindingCityStyleId,
): string {
  return style === METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID ||
    style === METRO_WAYFINDING_HOHHOT_STYLE_ID
    ? METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.backgroundColor
    : style === METRO_WAYFINDING_SHANGHAI_STYLE_ID
      ? METRO_WAYFINDING_SHANGHAI_BACKGROUND
      : style === METRO_WAYFINDING_NANJING_STYLE_ID
        ? METRO_WAYFINDING_NANJING_BACKGROUND
        : style === METRO_WAYFINDING_FUZHOU_STYLE_ID
          ? // 福州：公开依据不足，画布沿用北京经典深蓝兜底（文档标未确认）。
            METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.backgroundColor
          : METRO_WAYFINDING_BACKGROUND;
}

/**
 * 入口类示例（「乘车」）补线路标：沈阳标准的单线路站入口模板只有「乘车 / To Subway」文字，
 * 北京经典的口径是「车头标（线路号 + 号线）+ 乘车」，这里用示例自带的当前线路名 / 色补一枚
 * 车头标，让本地样式还原在单线路站也成立。拿不到线路名 / 编号时返回 undefined（不臆造）。
 */
function createEntryLineBadge(
  element: MetroWayfindingTextElement,
  example: Pick<MetroWayfindingExample, 'lineName' | 'lineSecondaryName' | 'lineColor'>,
  style: MetroWayfindingCityStyleId,
): MetroWayfindingElement[] {
  const mainRow = element.rows.find((row) => row.kind === 'main');
  if (!mainRow || mainRow.kind !== 'main') return [];
  if (mainRow.segments.length !== 1) return [];
  const [segment] = mainRow.segments;
  if (segment.kind !== 'text' || segment.value.trim() !== '乘车') return [];
  if (style === METRO_WAYFINDING_HONGKONG_STYLE_ID) {
    // 香港：入口牌补的是「线名组合框」（线名 + 英文，线色填充 + 白描边）。
    const badge = createLineNameCombinationElement(example);
    return badge ? [badge] : [];
  }
  if (style === METRO_WAYFINDING_FUZHOU_STYLE_ID) {
    // 福州：单线路乘车导视牌省略线路标（用户指定）——单线站不需要再强调线路。
    return [];
  }
  const lineName = example.lineName?.trim() ?? '';
  const lineNumber = lineName ? extractMetroWayfindingLineNumber(lineName) : '';
  const isNumericLine = /^[0-9]+[0-9A-Za-z]*$/u.test(lineNumber);
  if (!lineNumber || !isNumericLine) {
    // 文字线路名（房山线 / 滨海快线等）：入口牌也补线名组合框，不臆造编号。
    const badge = createLineNameCombinationElement(example, 'center');
    return badge ? [badge] : [];
  }
  return createLocalStyleLineBadgeElements(style, {
    number: lineNumber,
    secondary: example.lineSecondaryName?.trim() || `Line ${lineNumber}`,
    color: example.lineColor ?? METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.foregroundColor,
    scale: resolveLocalStyleLineBadgeScale(style),
    align: 'center',
  });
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

/** 「号线」这类可以由车头标自身承载的文本：并入徽标后从行里移除，避免重复。 */
function isRedundantLineSuffix(value: string): boolean {
  const trimmed = value
    .replace(/[\s/／·、，,和及与]+/gu, '')
    .replace(/^线$/u, '号线')
    .trim();
  return trimmed === '' || trimmed === '号线' || trimmed === '线';
}

/**
 * 北京经典「车头标」块：用来**替换模板里的地铁标**（`subway` 设施图标）。
 *
 * - 单线路：线路色填充 + 列车图标（`cls@` 车头图形）+ 白描边；
 * - 多线路 / 线路色不确定：**无填充带框**（一个白框车头标，把所有线路合并成一个，
 *   不再为每条线路各放一个车头标）。
 */
function createBeijingClassicTrainHeadElement(
  color: string | undefined,
  frameShape: MetroWayfindingFrameShape = 'rectangle',
): Extract<MetroWayfindingElement, { type: 'facility' }> {
  const shape = frameShape === 'circle' ? 'circle' : 'rectangle';
  if (!color) {
    return {
      id: createMetroWayfindingId('beijing-classic-train-head'),
      type: 'facility',
      iconId: 'train-head',
      frameShape: shape,
      frameFillMode: 'none',
      frameStroke: false,
    };
  }
  return {
    id: createMetroWayfindingId('beijing-classic-train-head'),
    type: 'facility',
    iconId: 'train-head',
    frameShape: shape,
    frameFillMode: 'color',
    frameFillColor: color,
    frameStroke: true,
    foregroundColor: resolveMetroWayfindingReadableForeground(color),
  };
}

/**
 * 北京经典出口：**直接沿用沈阳旧版样式的绿色出口字标**（`exit-classic` 图标，
 * 绿色底 `#009F3C` + 白字，图标里自带 EXIT 字样），并把方向复位。
 *
 * 与沈阳旧版 `applyMetroWayfindingTemplateStyle(..., 'classic')` 的出口处理逐字段一致，
 * 保证「北京经典」与「沈阳旧版」在出口上不会出现两种观感。
 */
function createBeijingClassicExitElement(
  element: MetroWayfindingFacilityElement,
): MetroWayfindingFacilityElement {
  return {
    ...element,
    iconId: 'exit-classic',
    scale: 0.9,
    direction: undefined,
    frameShape: 'none',
    frameFillMode: 'none',
    frameFillColor: undefined,
    frameStroke: false,
    backgroundColor: METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.exitFillColor,
    foregroundColor: METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.foregroundColor,
  };
}

/**
 * 长春出口字标：沿用北京经典的绿色出口字标版式，但**去掉底色填充**（只留白色字形），
 * 缩放由 0.9 收到 0.85。
 */
function createChangchunExitElement(
  element: MetroWayfindingFacilityElement,
): MetroWayfindingFacilityElement {
  return {
    ...createBeijingClassicExitElement(element),
    scale: METRO_WAYFINDING_CHANGCHUN_EXIT_SCALE,
    backgroundColor: undefined,
  };
}

/**
 * 本地样式里线路编号大文本的缩放。
 *
 * 呼和浩特统一取 **1**：编号字与主文本同档，避免同一块牌上「进站牌 1 / 双向牌 0.66」混排；
 * 其余样式沿用北京经典徽标的 0.66。
 */
function resolveLocalStyleLineBadgeScale(style: MetroWayfindingCityStyleId): number {
  return style === METRO_WAYFINDING_HOHHOT_STYLE_ID
    ? 1
    : METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.lineBadgeScale.restore;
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
 * 哈尔滨线路标：把北京经典那枚「一个组合框装下编号 + 号线」拆成两个独立元素。
 *
 * - 方框大文本：宽高比 0.5（窄高竖框）、线路色填充、前景色描边、固定宽度（超宽内容水平压缩）；
 * - 紧随其后的普通文本：「号线 / Line N」，与方框并排。
 *
 * 数值口径与北京经典一致（编号大文本、`号线` + 次行英文），只是版式从「框内组合」变成「框 + 文字」。
 */
function createHarbinLineBadgeElements(
  input: MetroWayfindingBeijingClassicLineBadgeInput,
  aspectRatio: number = METRO_WAYFINDING_HARBIN_LINE_BOX_ASPECT_RATIO,
): MetroWayfindingElement[] {
  const box: MetroWayfindingLargeTextElement = {
    id: createMetroWayfindingId('harbin-line-box'),
    type: 'largeText',
    value: input.number.slice(0, 160),
    suffix: '',
    scale: input.scale,
    frameShape: 'rectangle',
    frameAspectRatio: aspectRatio,
    frameDynamicWidth: false,
    frameFillMode: 'color',
    frameFillColor: input.color,
    frameStroke: true,
    foregroundColor: resolveMetroWayfindingReadableForeground(input.color),
  };
  const label: MetroWayfindingTextElement = {
    id: createMetroWayfindingId('harbin-line-label'),
    type: 'text',
    align: input.align ?? 'left',
    writingMode: 'horizontal',
    rows: [
      {
        id: createMetroWayfindingId('harbin-line-label-main'),
        kind: 'main',
        segments: [{ kind: 'text', value: (input.suffix ?? '号线').slice(0, 160) }],
      },
      {
        id: createMetroWayfindingId('harbin-line-label-secondary'),
        kind: 'secondary',
        value: input.secondary.slice(0, 160),
        bold: false,
      },
    ],
  };
  return [box, label];
}

/**
 * 按样式输出线路标元素：北京经典 = 一枚组合框；哈尔滨 = 方框大文本 + 「号线」文本。
 */
function createLocalStyleLineBadgeElements(
  style: MetroWayfindingCityStyleId,
  input: MetroWayfindingBeijingClassicLineBadgeInput,
): MetroWayfindingElement[] {
  if (style === METRO_WAYFINDING_HARBIN_STYLE_ID) return createHarbinLineBadgeElements(input);
  if (style === METRO_WAYFINDING_HOHHOT_STYLE_ID) {
    // 呼和浩特的编号字要更大：方框大文本按 1 倍字号（78px）而不是徽标的 0.66。
    return createHarbinLineBadgeElements(
      { ...input, scale: 1 },
      METRO_WAYFINDING_HOHHOT_LINE_BOX_ASPECT_RATIO,
    );
  }
  if (style === METRO_WAYFINDING_SHANGHAI_STYLE_ID) {
    // 上海：用户反馈线路标更像哈尔滨的「方框 + 号线」拆框样式，但框宽一点（宽高比 0.7）。
    return createHarbinLineBadgeElements(input, METRO_WAYFINDING_SHANGHAI_LINE_BOX_ASPECT_RATIO);
  }
  if (style === METRO_WAYFINDING_NANJING_STYLE_ID) {
    // 南京：2025 实拍是「线路色方块 + 白数字」，用正方形拆框（宽高比 1）+「号线 / Line N」。
    return createHarbinLineBadgeElements(input, METRO_WAYFINDING_NANJING_LINE_BOX_ASPECT_RATIO);
  }
  return [createMetroWayfindingBeijingClassicLineBadge(input)];
}

/**
 * 哈尔滨出口：**无框的黄色出口图标**（图形本身染色，不加底、不加框），
 * 与绿色出口牌（`exit-classic`）是两套口径。
 */
function createHarbinExitElement(
  element: MetroWayfindingFacilityElement,
  framed = false,
): MetroWayfindingFacilityElement {
  return {
    ...element,
    iconId: 'exit',
    scale: 0.66,
    direction: undefined,
    frameShape: framed ? 'rectangle' : 'none',
    frameFillMode: 'none',
    frameFillColor: undefined,
    frameStroke: framed,
    backgroundColor: undefined,
    foregroundColor: METRO_WAYFINDING_HARBIN_ACCENT_COLOR,
  };
}

/**
 * 哈尔滨出口文本：中文「出口」，英文**首字母大写 `Exit`**（沈阳新版模板里是全大写 `EXIT`，
 * 哈尔滨当地物料用 `Exit`）。存在哪些行沿用模板（沈阳新版怎么排就怎么排），只改大小写。
 */
function normalizeHarbinExitLabel(element: MetroWayfindingTextElement): MetroWayfindingTextElement {
  const secondaryRow = element.rows.find((row) => row.kind === 'secondary');
  return {
    ...element,
    id: createMetroWayfindingId('harbin-exit-label'),
    rows: [
      {
        id: createMetroWayfindingId('harbin-exit-label-main'),
        kind: 'main',
        segments: [{ kind: 'text', value: '出口' }],
      },
      ...(secondaryRow && secondaryRow.kind === 'secondary'
        ? [
            {
              ...secondaryRow,
              id: createMetroWayfindingId('harbin-exit-label-secondary'),
              value: 'Exit',
            },
          ]
        : []),
    ],
  };
}

/** 哈尔滨 / 呼和浩特的线路方框：圆形大文本也收敛成「指定宽高比、前景色描边」的方框。 */
function toHarbinLineBox(
  element: MetroWayfindingLargeTextElement,
  aspectRatio: number = METRO_WAYFINDING_HARBIN_LINE_BOX_ASPECT_RATIO,
): MetroWayfindingLargeTextElement {
  return {
    ...element,
    id: createMetroWayfindingId('harbin-line-box'),
    frameShape: 'rectangle',
    frameAspectRatio: aspectRatio,
    frameDynamicWidth: false,
    frameStroke: true,
    foregroundColor:
      element.frameFillMode === 'color' && element.frameFillColor
        ? resolveMetroWayfindingReadableForeground(element.frameFillColor)
        : element.foregroundColor,
  };
}

/** 「换乘」标签：模板里是 `换乘 / Transfer to Line N`。 */ function isMetroWayfindingTransferLabel(
  element: MetroWayfindingTextElement,
): boolean {
  const mainRow = element.rows.find((row) => row.kind === 'main');
  if (!mainRow || mainRow.kind !== 'main') return false;
  return (
    mainRow.segments
      .map((segment) => segment.value)
      .join('')
      .trim() === '换乘'
  );
}

/** 哈尔滨换乘标签：中文「换乘」，英文只留 `Transfer to`（后面的线路号由线路标自己表达）。 */
function normalizeHarbinTransferLabel(
  element: MetroWayfindingTextElement,
): MetroWayfindingTextElement {
  const secondaryRow = element.rows.find((row) => row.kind === 'secondary');
  return {
    ...element,
    id: createMetroWayfindingId('harbin-transfer-label'),
    rows: [
      {
        id: createMetroWayfindingId('harbin-transfer-label-main'),
        kind: 'main',
        segments: [{ kind: 'text', value: '换乘' }],
      },
      ...(secondaryRow && secondaryRow.kind === 'secondary'
        ? [
            {
              ...secondaryRow,
              id: createMetroWayfindingId('harbin-transfer-label-secondary'),
              value: 'Transfer to',
            },
          ]
        : []),
    ],
  };
}

/**
 * 北京经典的换乘标签：中文「换乘」+ 英文 `Transfer`（不带 `to …`）。
 * 调用方负责把它排到线路组合框之后（「1 号线 / Line 1 换乘 / Transfer」）。
 */
function normalizeBeijingTransferLabel(
  element: MetroWayfindingTextElement,
): MetroWayfindingTextElement {
  const secondaryRow = element.rows.find((row) => row.kind === 'secondary');
  return {
    ...element,
    id: createMetroWayfindingId('beijing-classic-transfer-label'),
    rows: [
      {
        id: createMetroWayfindingId('beijing-classic-transfer-label-main'),
        kind: 'main',
        segments: [{ kind: 'text', value: '换乘' }],
      },
      ...(secondaryRow && secondaryRow.kind === 'secondary'
        ? [
            {
              ...secondaryRow,
              id: createMetroWayfindingId('beijing-classic-transfer-label-secondary'),
              value: 'Transfer',
            },
          ]
        : []),
    ],
  };
}

/** 能被「出口黄」染色的元素；带色底框的线路方框不参与，避免盖掉线路色。 */ function tintHarbinAccent(
  element: MetroWayfindingElement,
): MetroWayfindingElement {
  if (element.type === 'arrow') {
    return { ...element, foregroundColor: METRO_WAYFINDING_HARBIN_ACCENT_COLOR };
  }
  if (element.type === 'text') {
    return { ...element, foregroundColor: METRO_WAYFINDING_HARBIN_ACCENT_COLOR };
  }
  if (element.type === 'largeText' && element.frameFillMode !== 'color') {
    return { ...element, foregroundColor: METRO_WAYFINDING_HARBIN_ACCENT_COLOR };
  }
  return element;
}

/**
 * 哈尔滨行级规则：
 * 1. 有出口的那一侧，箭头 / 文本 / 大文本统一改黄色；
 * 2. **两侧颜色不同**时（一侧黄、一侧白）分割线已经没有区分作用，直接去掉。
 */
function applyHarbinRowAccent(
  row: MetroWayfindingElement[],
  options: { unframeExitNumbers?: boolean } = {},
): MetroWayfindingElement[] {
  const sides: MetroWayfindingElement[][] = [[]];
  for (const element of row) {
    if (element.type === 'divider') sides.push([]);
    else sides[sides.length - 1].push(element);
  }
  const accented = sides.map((side) =>
    side.some(
      (element) =>
        (element.type === 'facility' && element.iconId === 'exit') ||
        (element.type !== 'facility' &&
          'foregroundColor' in element &&
          element.foregroundColor === METRO_WAYFINDING_HARBIN_ACCENT_COLOR),
    ),
  );
  const sidesDiffer = accented.some(Boolean) && !accented.every(Boolean);
  const result: MetroWayfindingElement[] = [];
  let sideIndex = 0;
  for (const element of row) {
    if (element.type === 'divider') {
      if (!sidesDiffer) result.push(element);
      sideIndex += 1;
      continue;
    }
    if (!accented[sideIndex]) {
      result.push(element);
      continue;
    }
    // 呼和浩特：出口编号大文本不加框（只留黄色数字）。
    if (
      options.unframeExitNumbers &&
      element.type === 'largeText' &&
      element.frameFillMode !== 'color'
    ) {
      result.push({
        ...tintHarbinAccent(element),
        frameShape: 'none',
        frameStroke: false,
      } as MetroWayfindingElement);
      continue;
    }
    result.push(tintHarbinAccent(element));
  }
  return result;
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
  style: MetroWayfindingCityStyleId = METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID,
): MetroWayfindingElement[] {
  const mainRow = element.rows.find((row) => row.kind === 'main');
  if (!mainRow || mainRow.kind !== 'main') return [element];
  const segments = mainRow.segments;
  if (!segments.some((segment) => segment.kind === 'line')) return [element];

  const badges: MetroWayfindingElement[] = [];
  const textParts: string[] = [];
  /** 北京经典的「换乘」标签要排到线路标之后，先扣住不 push。 */
  let deferredTransferLabel: MetroWayfindingTextElement | null = null;
  const flushText = () => {
    const value = textParts.join('');
    textParts.length = 0;
    if (!value.trim() || isRedundantLineSuffix(value)) return;
    const textElement = createBeijingClassicTextElement(element, value);
    if (style === METRO_WAYFINDING_HARBIN_STYLE_ID || style === METRO_WAYFINDING_HOHHOT_STYLE_ID) {
      // 哈尔滨 / 呼和浩特：「换乘 1 号线」拆开后，前面那句只留「换乘 / Transfer to」，
      // 线路号与「号线 / Line N」由后面的线路标自己表达。
      badges.push(
        value.trim() === '换乘' ? normalizeHarbinTransferLabel(textElement) : textElement,
      );
      return;
    }
    if (value.trim() === '换乘') {
      // 北京经典：英文只留 `Transfer`，并且排到线路组合框之后。
      deferredTransferLabel = normalizeBeijingTransferLabel(textElement);
      return;
    }
    badges.push(textElement);
  };
  for (const segment of segments) {
    if (segment.kind === 'line') {
      flushText();
      const badgeSecondary = `Line ${segment.value}`;
      // 线路标块（编号 / 号线）。车头标不再按线路逐个添加——它统一替换模板里的地铁标，
      // 见 `applyMetroWayfindingLocalStyle` 的设施分支。
      badges.push(
        ...createLocalStyleLineBadgeElements(style, {
          number: segment.value,
          secondary: badgeSecondary,
          color: segment.color,
          scale: resolveLocalStyleLineBadgeScale(style),
          align: 'center',
        }),
      );
      if (deferredTransferLabel) {
        badges.push(deferredTransferLabel);
        deferredTransferLabel = null;
      }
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

/**
 * 按指定本地样式还原一个模板库示例。
 *
 * - `shenyang-standard`：原样返回（现有模板库即沈阳 / 辽宁标准）；
 * - `beijing-classic`：画布切 NaL 主题 A 深蓝底；线路标 → 车头标组合框
 *   （线路色填充 + 编号 / 号线反白）；**地铁标 → 车头标块**（单线路填线路色、同一侧多线路合并为
 *   一个无填充带框车头标）；出口 → 沈阳旧版绿色出口字标并删掉「出口 / EXIT」文字；
 *   箭头换成 8 方向箭头；其它元素保持不动。返回的 summary 会按新布局重算；
 * - `beijing-classic-shenyang-background`：版式规则同上，但画布底色用沈阳默认深灰底
 *   （大连 / 长春口径）；
 * - `harbin`：哈尔滨专属样式——沈阳默认深灰底；线路标拆成「线路色填充、前景色描边、
 *   宽高比 0.5 的方框大文本」+「号线 / Line N」文本；出口换成无框黄色出口图标，出口一侧的
 *   箭头 / 文本 / 大文本同步改黄，两侧颜色不同时去掉分割线。
 */
/**
 * 呼和浩特本地样式：给一个元素补蒙文行。
 *
 * - 只处理**顶层文本元素**：组合框（线路徽标）里的文字一旦多一行会把固定尺寸的框撑破，
 *   大文本是编号 / 字母（没有可翻译的中文），两者都跳过；
 * - 竖排（`writingMode: 'vertical'`）元素将整句蒙文连写成一列；
 * - 查不到译法（词表没有、专名也没匹配上）就**不插行** —— 宁可留白，也不给假蒙文。
 *
 * `lineNumber` 是同一行里推断出的线路编号：模板把「1 / 2」画成相邻的大文本徽标，
 * 而「号线」这一行的蒙文是「序数词尾 + ᠱᠤᠭᠤᠮ」（见 cgo-shenyang 线路徽标口径），
 * 不带上编号就只剩一个中心词。
 */
function withHohhotMnTextRow(
  element: MetroWayfindingElement,
  mnNames: ReadonlyMap<string, string>,
  lineNumber = '',
): MetroWayfindingElement {
  if (element.type !== 'text') return element;
  const existing = element.rows.find(isMetroWayfindingMnTextRow);
  // 已有蒙文只调整行序，不覆盖用户填写的译文。
  if (existing?.value.trim()) {
    return { ...element, rows: sortMetroWayfindingTextRowsForLayout(element.rows) };
  }
  const main = element.rows.find((row) => row.kind === 'main');
  let source = (
    main
      ? main.segments.map((segment) => segment.value).join('')
      : (element.rows.find((row) => row.kind === 'secondary')?.value ?? '')
  ).trim();
  if (!source) return element;
  // 「号线」这一行本身没有编号，用同行的大文本徽标补上，才能出「序数词尾 + 线路」。
  if (lineNumber && (source === '号线' || /^[0-9]{1,2}号线$/u.test(source))) {
    source = `${lineNumber}号线`;
  }
  const mnText = resolveMetroWayfindingHohhotMnText(source, mnNames);
  if (!mnText) return element;
  return withMetroWayfindingMnTextRow(element, mnText);
}

/**
 * 从同一行的相邻元素里推断线路编号（模板把编号画成独立大文本徽标）。
 *
 * 先看元素自己的线路 chip；没有再向左右各找 2 个位置，跳过空白 / 分割线，
 * 接受纯数字的大文本或组合框里的数字大文本。
 */
function resolveHohhotRowLineNumber(
  elements: readonly MetroWayfindingElement[],
  index: number,
): string {
  const own = elements[index];
  if (own?.type === 'text') {
    const main = own.rows.find((row) => row.kind === 'main');
    const chip = main?.segments.find((segment) => segment.kind === 'line');
    if (chip?.value.trim()) return chip.value.trim();
  }
  const isNumberValue = (value: string) => /^[0-9]{1,2}$/u.test(value.trim());
  for (const step of [-1, 1, -2, 2]) {
    const neighbor = elements[index + step];
    if (!neighbor) continue;
    if (neighbor.type === 'space' || neighbor.type === 'divider') continue;
    if (neighbor.type === 'largeText' && isNumberValue(neighbor.value)) {
      return neighbor.value.trim();
    }
    if (neighbor.type === 'combination') {
      const badge = neighbor.children.find(
        (child) => child.type === 'largeText' && isNumberValue(child.value),
      );
      if (badge && badge.type === 'largeText') return badge.value.trim();
    }
  }
  return '';
}

/**
 * 「开往 X」→「X 方向」（呼和浩特 / 大连的实拍口径）。
 *
 * 只改中文主行的文本段，英文次行仍保留 `To X`；没有「开往」前缀的元素原样返回。
 */
function renameTowardsLabels(row: MetroWayfindingElement[]): MetroWayfindingElement[] {
  return row.map((element): MetroWayfindingElement => {
    if (element.type !== 'text') return element;
    const main = element.rows.find((textRow) => textRow.kind === 'main');
    const label = main
      ? main.segments
          .map((segment) => segment.value)
          .join('')
          .trim()
      : '';
    if (!label || !/^开往/u.test(label)) return element;
    const rest = label.replace(/^开往\s*/u, '');
    if (!rest) return element;
    return {
      ...element,
      rows: element.rows.map((textRow) =>
        textRow.kind === 'main'
          ? {
              ...textRow,
              segments: textRow.segments.map((segment) =>
                segment.kind === 'text' ? { ...segment, value: `${rest}方向` } : segment,
              ),
            }
          : textRow,
      ),
    };
  });
}

/**
 * 呼和浩特实拍版式微调（**只作用于 hohhot 本地样式**，不动模板本身）：
 *
 * 1. **出口图标与相邻设施图标相连时略去出口图标** —— 实拍牌上「出口 + 电梯」这类组合
 *    只画设施图标，出口的含义由黄色前景承担（黄色已由 `applyHarbinRowAccent` 上到整侧，
 *    这里只删多余的那个出口图标）。
 * 2. **「开往 X」→「X 方向」** —— 见 {@link renameTowardsLabels}。
 * 3. **「乘车」的英文按实拍改为 To Metro，并挪到地铁标与线路编号之间**。
 */
function applyHohhotRowLayoutRules(row: MetroWayfindingElement[]): MetroWayfindingElement[] {
  // 1. 相连的「出口 + 设施」只留设施图标，并把出口的黄色前景过继给该设施图标。
  const absorbedAccent = new Set<MetroWayfindingElement>();
  const withoutPairedExit = row.filter((element, index) => {
    if (element.type !== 'facility' || element.iconId !== 'exit') return true;
    const neighbor = [row[index - 1], row[index + 1]].find(
      (candidate): candidate is Extract<MetroWayfindingElement, { type: 'facility' }> =>
        candidate?.type === 'facility' && candidate.iconId !== 'exit',
    );
    if (!neighbor) return true;
    absorbedAccent.add(neighbor);
    return false;
  });
  const tintedPairs = withoutPairedExit.map((element) =>
    absorbedAccent.has(element) && element.type === 'facility'
      ? { ...element, foregroundColor: METRO_WAYFINDING_HARBIN_ACCENT_COLOR }
      : element,
  );
  // 2 / 3. 文案改写（开往 → 方向交给共享规则，这里只处理「乘车 → To Metro」）。
  const relabeled = renameTowardsLabels(tintedPairs).map((element): MetroWayfindingElement => {
    if (element.type !== 'text') return element;
    const main = element.rows.find((textRow) => textRow.kind === 'main');
    const label = main
      ? main.segments
          .map((segment) => segment.value)
          .join('')
          .trim()
      : '';
    if (label !== '乘车') return element;
    return {
      ...element,
      rows: element.rows.map((textRow) =>
        textRow.kind === 'secondary' ? { ...textRow, value: 'To Metro' } : textRow,
      ),
    };
  });
  // 3. 「乘车」挪到地铁标之后（即地铁标与线路编号之间）。
  const rideIndex = relabeled.findIndex(
    (element) =>
      element.type === 'text' &&
      element.rows.some(
        (textRow) =>
          textRow.kind === 'main' &&
          textRow.segments.length === 1 &&
          textRow.segments[0]?.kind === 'text' &&
          textRow.segments[0].value.trim() === '乘车',
      ),
  );
  if (rideIndex <= 0) return relabeled;
  let subwayIndex = -1;
  for (let index = rideIndex - 1; index >= 0; index -= 1) {
    const element = relabeled[index]!;
    if (element.type === 'facility' && element.iconId === 'subway') {
      subwayIndex = index;
      break;
    }
  }
  if (subwayIndex < 0) return relabeled;
  const [rideLabel] = relabeled.splice(rideIndex, 1);
  relabeled.splice(subwayIndex + 1, 0, rideLabel!);
  return relabeled;
}

/**
 * 上海出口图标：普通出口图标（无框、不铺底），前景色为上海出口黄；
 * 与北京经典的绿色出口字标（`exit-classic`）区分，也保留模板里的「出口 / EXIT」文本（随后一起变黄）。
 */
function createShanghaiExitElement(
  element: MetroWayfindingFacilityElement,
): MetroWayfindingFacilityElement {
  return {
    ...element,
    iconId: 'exit',
    scale: METRO_WAYFINDING_SHANGHAI_EXIT_SCALE,
    frameShape: 'none',
    frameFillMode: 'none',
    frameFillColor: undefined,
    frameStroke: false,
    backgroundColor: undefined,
    foregroundColor: METRO_WAYFINDING_SHANGHAI_EXIT_ACCENT,
  };
}

/**
 * 上海出口侧强调色（B 级实拍口径）：
 *
 * 按分割线分侧，**含出口图标的那一侧**的箭头 / 文本 / 大文本 / 设施图标统一改出口黄；
 * 与哈尔滨不同，**保留分割线**（上海没有「两侧颜色不同时去掉分割线」的实拍依据）。
 * 线路色填充的组合框不参与染色，避免盖掉线路色。
 */
function applyShanghaiExitAccent(row: MetroWayfindingElement[]): MetroWayfindingElement[] {
  const sides: MetroWayfindingElement[][] = [[]];
  for (const element of row) {
    if (element.type === 'divider') sides.push([]);
    else sides[sides.length - 1]!.push(element);
  }
  const accented = sides.map((side) =>
    side.some((element) => element.type === 'facility' && element.iconId === 'exit'),
  );
  const result: MetroWayfindingElement[] = [];
  let sideIndex = 0;
  for (const element of row) {
    if (element.type === 'divider') {
      result.push(element);
      sideIndex += 1;
      continue;
    }
    if (!accented[sideIndex]) {
      result.push(element);
      continue;
    }
    if (
      element.type === 'arrow' ||
      element.type === 'text' ||
      element.type === 'facility' ||
      (element.type === 'largeText' && element.frameFillMode !== 'color')
    ) {
      result.push({ ...element, foregroundColor: METRO_WAYFINDING_SHANGHAI_EXIT_ACCENT });
      continue;
    }
    result.push(element);
  }
  return result;
}

/**
 * 港铁导向牌的繁体中文用字：只转换**模板自带文案**（不碰数据源站名 / 终到站名，
 * 它们来自 OpenMap 香港数据、本身已是繁体）。词表只收当前模板库里出现的简体标注；
 * 没收录的文案保持原样 —— 不做整段机器转换，避免把专名转错。
 */
const METRO_WAYFINDING_HONGKONG_TRADITIONAL_LABELS: ReadonlyArray<readonly [string, string]> = [
  ['乘车', '乘車'],
  ['自动售票', '自動售票'],
  ['空调候车室', '空調候車室'],
  ['无障碍电梯', '無障礙電梯'],
  ['卫生间', '衛生間'],
  ['母婴室', '母嬰室'],
  ['由此下楼', '由此下樓'],
  ['换乘', '換乘'],
  ['终点', '終點'],
  ['开往', '開往'],
];

/** 模板文案 → 港铁繁体用字（只动词表里的词）。 */
function toHongKongTraditionalLabel(value: string): string {
  let result = value;
  for (const [from, to] of METRO_WAYFINDING_HONGKONG_TRADITIONAL_LABELS) {
    result = result.split(from).join(to);
  }
  return result;
}

/** 文本元素 → 港铁繁体版（主行 / 次行都过一遍词表；英文不受影响）。 */
function convertHongKongTextElement(
  element: MetroWayfindingTextElement,
): MetroWayfindingTextElement {
  return {
    ...element,
    id: createMetroWayfindingId('hongkong-text'),
    // 香港：用户指定用仓库打包的扁平宋体（YctChillJinshuSong）近似港铁宋体站名 / 线名。
    fontFamily: 'chill-jinshu-song',
    // 扁平宋体笔画更宽，字号略收 8% 避免文字贴边 / 溢出。
    scale: (element.scale ?? 1) * 0.8,
    rows: element.rows.map((row) =>
      row.kind === 'main'
        ? {
            ...row,
            segments: row.segments.map((segment) =>
              segment.kind === 'text'
                ? { ...segment, value: toHongKongTraditionalLabel(segment.value) }
                : segment,
            ),
          }
        : { ...row, value: toHongKongTraditionalLabel(row.value) },
    ),
  };
}

/**
 * 港铁线路标：**线名文本 + 英文副行用组合框括起来**（用户指定），线色填充 + 白描边。
 *
 * 排版近似港铁「线路色块 + 线名」的表达；拿不到线名时返回 `null`，调用方保留原文（不臆造）。
 */
function createLineNameCombinationElement(
  example: Pick<MetroWayfindingExample, 'lineName' | 'lineSecondaryName' | 'lineColor'>,
  align: MetroWayfindingTextElement['align'] = 'left',
): MetroWayfindingElement | null {
  const name = example.lineName?.trim() ?? '';
  if (!name) return null;
  const secondary = example.lineSecondaryName?.trim() ?? '';
  const color = example.lineColor?.trim() ?? METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.foregroundColor;
  return {
    id: createMetroWayfindingId('line-name-combination'),
    type: 'combination',
    scale: METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.lineBadgeScale.restore,
    children: [
      {
        id: createMetroWayfindingId('line-name-combination-text'),
        type: 'text',
        align,
        writingMode: 'horizontal',
        // 线名组合框内的中文同样用扁平宋体近似港铁宋体（用户指定）；字号略收避免溢出。
        fontFamily: 'chill-jinshu-song',
        scale: 0.8,
        foregroundColor: resolveMetroWayfindingReadableForeground(color),
        rows: [
          {
            id: createMetroWayfindingId('line-name-combination-main'),
            kind: 'main',
            segments: [{ kind: 'text', value: name }],
          },
          ...(secondary
            ? [
                {
                  id: createMetroWayfindingId('line-name-combination-secondary'),
                  kind: 'secondary' as const,
                  value: secondary,
                  bold: false,
                },
              ]
            : []),
        ],
      },
    ],
    frameFillMode: 'color',
    frameFillColor: color,
    frameStroke: true,
    stripePosition: 'left',
    foregroundColor: METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.foregroundColor,
  };
}

/** 港铁出口字标：沿用北京经典绿色字标结构，换成港铁取样绿 `#00944F`（正片「出」字与灯箱版式未还原）。 */
function createHongKongExitElement(
  element: MetroWayfindingFacilityElement,
): MetroWayfindingFacilityElement {
  return {
    ...createBeijingClassicExitElement(element),
    backgroundColor: METRO_WAYFINDING_HONGKONG_EXIT_GREEN,
  };
}

export function applyMetroWayfindingLocalStyle(
  example: MetroWayfindingExample,
  style: MetroWayfindingCityStyleId,
): MetroWayfindingExample {
  if (style === 'shenyang-standard') return example;
  const isHarbin = style === METRO_WAYFINDING_HARBIN_STYLE_ID;
  const isHohhot = style === METRO_WAYFINDING_HOHHOT_STYLE_ID;
  const isDalian = style === METRO_WAYFINDING_DALIAN_STYLE_ID;
  const isChangchun = style === METRO_WAYFINDING_CHANGCHUN_STYLE_ID;
  const isShanghai = style === METRO_WAYFINDING_SHANGHAI_STYLE_ID;
  const isHongkong = style === METRO_WAYFINDING_HONGKONG_STYLE_ID;
  const isNanjing = style === METRO_WAYFINDING_NANJING_STYLE_ID;
  const isFuzhou = style === METRO_WAYFINDING_FUZHOU_STYLE_ID;
  /** 哈尔滨 / 呼和浩特共用「拆框线路标 + 黄色出口」这套口径。 */
  const isSplitBadgeStyle = isHarbin || isHohhot;
  const layout = example.project.layout;
  const singleLineColor = resolveSingleLineColor(layout, example.lineColor);
  /** 蒙文行专名表（只有带 `mn` 的城市数据才有条目）。 */
  const mnNames = new Map((example.mnNames ?? []).map((entry) => [entry.chinese, entry.mn]));
  const rows = layout.rows.map((row) => {
    /**
     * 每一侧最多一个车头标：用分割线切分左右两侧（如「双向线路标识」左右各一个地铁标），
     * 同一侧内多条线路的车头标才合并为一个无填充带框车头标。
     */
    let trainHeadPlaced = false;
    const converted = row.flatMap((element, elementIndex) => {
      if (element.type === 'text') {
        // 绿色出口字标自带 EXIT 字样，「出口 / EXIT」纯标注文本删掉，避免重复；
        // 哈尔滨 / 呼和浩特是无框黄色图标、没有自带字样，这段文本保留，只把英文改成「Exit」；
        // 大连按沈阳新版口径保留模板原文（出口 / EXIT）。
        if (isMetroWayfindingExitOnlyTextElement(element)) {
          if (isSplitBadgeStyle) return [normalizeHarbinExitLabel(element)];
          // 上海：普通出口图标不自带 EXIT，保留模板的「出口 / EXIT」文本（稍后随出口侧变黄）。
          // 香港：出口字标自带 EXIT 字样（近似），删掉重复文本。
          if (isHongkong) return [];
          return isDalian || isShanghai ? [element] : [];
        }
        if (isSplitBadgeStyle && isMetroWayfindingTransferLabel(element)) {
          return [normalizeHarbinTransferLabel(element)];
        }
        // 上海：实拍入口牌不写「乘车」文字，只保留线路标（用户反馈）；英文 To Subway 一并省略。
        if (isShanghai) {
          const main = element.rows.find((row) => row.kind === 'main');
          const label =
            main && main.kind === 'main'
              ? main.segments
                  .map((segment) => segment.value)
                  .join('')
                  .trim()
              : '';
          if (label === '乘车') {
            return createEntryLineBadge(element, example, style);
          }
        }
        // 北京 / 上海 / 福州 / 南京等：**文字线路名**（房山线、滨海快线等）的线路标
        // 统一装进组合框（线色填充 + 白描边，框内放线名 + 英文），避免被当成编号。
        if (hasMetroLineSegment(element)) {
          const lineName = example.lineName?.trim() ?? '';
          const lineNumber = lineName ? extractMetroWayfindingLineNumber(lineName) : '';
          const isNumericLine = /^[0-9]+[0-9A-Za-z]*$/u.test(lineNumber);
          if (lineName && !isNumericLine) {
            const lineLabel = createLineNameCombinationElement(example, element.align);
            if (lineLabel) return [lineLabel];
          }
        }
        if (isHongkong && hasMetroLineSegment(element)) {
          // 香港：编号线路标 → 线名组合框（荃灣綫 / Tsuen Wan Line，线色填充 + 白描边）。
          const lineLabel = createLineNameCombinationElement(example, element.align);
          if (lineLabel) return [lineLabel];
        }
        if (hasMetroLineSegment(element)) {
          return convertTextElementToBeijingClassic(element, style);
        }
        const entryBadge = createEntryLineBadge(element, example, style);
        if (entryBadge.length) {
          return [...entryBadge, isHongkong ? convertHongKongTextElement(element) : element];
        }
        // 香港：其余模板文案转繁体（只动词表内的标注）。
        return [isHongkong ? convertHongKongTextElement(element) : element];
      }
      if (element.type === 'facility') {
        if (element.iconId === 'exit') {
          if (isSplitBadgeStyle) return [createHarbinExitElement(element, isHohhot)];
          // 上海：普通出口图标（无框、不铺底）+ 出口黄前景，保留「出口 / EXIT」文本。
          if (isShanghai) return [createShanghaiExitElement(element)];
          // 香港：绿色出口字标近似（港铁取样绿 #00944F）。
          if (isHongkong) return [createHongKongExitElement(element)];
          // 大连：按沈阳新版口径保留普通出口图标（不换绿色字标），配「出口 / EXIT」文本。
          if (isDalian) return [element];
          // 长春：绿色字标去底色 + 缩到 0.85。
          if (isChangchun) return [createChangchunExitElement(element)];
          return [createBeijingClassicExitElement(element)];
        }
        if (element.iconId === 'subway') {
          // 车头标用来替换地铁标；同一侧多线路 / 颜色不确定时合并成一个无填充带框车头标。
          // 呼和浩特 / 上海：地铁图标保持原样（不换车头标、不染线路色底）。
          // 香港「双向线路标识」：开往方向的车头标位置改为**圆形大文本（站台编号）**（用户指定）；
          // 香港其它模板 / 南京：改用北京经典车头标（用户指定）。
          if (isHongkong && example.source.remark === '双向线路标识') {
            // 开往方向的车头标位置改成圆形大文本：站台编号来自数据源（港铁实时班次 API），
            // 没有数据时留空。分割线左侧 = left、右侧 = right。
            const dividerIndex = row.findIndex((item) => item.type === 'divider');
            const side: 'left' | 'right' =
              dividerIndex < 0 || elementIndex < dividerIndex ? 'left' : 'right';
            const platformNumber = example.platformNumbers?.[side]?.trim() ?? '';
            return [
              {
                id: createMetroWayfindingId('hongkong-platform-number'),
                type: 'largeText' as const,
                value: platformNumber,
                suffix: '',
                frameShape: 'circle' as const,
                frameFillMode: 'none' as const,
                frameStroke: true,
              },
            ];
          }
          if (isHohhot || isShanghai) return [element];
          if (isHarbin) {
            // 哈尔滨：地铁图标只在「这条线就是唯一线路」时铺线路色底；多线路 / 颜色不定时保持无填充。
            if (!singleLineColor) return [element];
            return [
              {
                ...element,
                frameFillMode: 'color' as const,
                frameFillColor: singleLineColor,
                frameStroke: true,
                foregroundColor: resolveMetroWayfindingReadableForeground(singleLineColor),
              },
            ];
          }
          if (trainHeadPlaced) return [];
          trainHeadPlaced = true;
          // 大连：车头标**不染线路色背景**（无填充带框），其余样式仍按线路色填充。
          return [
            createBeijingClassicTrainHeadElement(
              isDalian ? undefined : singleLineColor,
              element.frameShape,
            ),
          ];
        }
        return [element];
      }
      if (element.type === 'divider') {
        // 呼和浩特「双向线路标识」：两侧都是「开往 …」，中间那条分割线换成
        // 线路编号方框 + 「号线 / Line N」（稍后在两行之间补蒙文）。
        if (isHohhot && example.source.remark === '双向线路标识') {
          const lineNumber = example.lineName
            ? extractMetroWayfindingLineNumber(example.lineName)
            : '';
          if (lineNumber) {
            return createHarbinLineBadgeElements(
              {
                number: lineNumber,
                secondary: `Line ${lineNumber}`,
                color: example.lineColor ?? METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.foregroundColor,
                scale: resolveLocalStyleLineBadgeScale(style),
                align: 'center',
              },
              METRO_WAYFINDING_HOHHOT_LINE_BOX_ASPECT_RATIO,
            );
          }
        }
        // 分割线是「两侧」的边界：下一侧重新允许放一个车头标。
        trainHeadPlaced = false;
        return [element];
      }
      if (element.type === 'arrow') {
        // 北京经典 / 香港 / 福州 / 南京用 8 方向「正定」箭头；哈尔滨与大连 / 长春保留 15 方向箭头。
        return style === METRO_WAYFINDING_BEIJING_CLASSIC_STYLE_ID ||
          isHongkong ||
          isFuzhou ||
          isNanjing
          ? [{ ...element, style: 'classic' as const }]
          : [element];
      }
      if (element.type === 'largeText' && isShanghai && element.frameFillMode !== 'color') {
        // 上海：出口编号是不带框的（用户反馈）；模板里出口编号槽位默认带矩形外框，这里去掉。
        return [{ ...element, frameShape: 'none' as const, frameStroke: false }];
      }
      if (element.type === 'largeText' && isSplitBadgeStyle && element.frameShape === 'circle') {
        // 圆形大文本线路号在哈尔滨样式里同样是「窄高方框」。
        return [
          toHarbinLineBox(
            element,
            isHohhot
              ? METRO_WAYFINDING_HOHHOT_LINE_BOX_ASPECT_RATIO
              : METRO_WAYFINDING_HARBIN_LINE_BOX_ASPECT_RATIO,
          ),
        ];
      }
      if (element.type === 'combination') {
        return [
          {
            ...element,
            children: element.children.flatMap((child) => {
              if (child.type === 'text' && hasMetroLineSegment(child)) {
                return convertTextElementToBeijingClassic(child, style);
              }
              if (isHongkong && child.type === 'text') {
                return [convertHongKongTextElement(child)];
              }
              return [child];
            }) as MetroWayfindingCombinationChild[],
          },
        ];
      }
      return [element];
    });
    // 上海：出口侧（含出口图标的一侧）整侧改出口黄；入口 / 双向牌保持白。
    if (isShanghai) return applyShanghaiExitAccent(converted);
    const accented = isSplitBadgeStyle
      ? applyHarbinRowAccent(converted, { unframeExitNumbers: isHohhot })
      : converted;
    // 大连：实拍口径下「开往 X」同样写成「X 方向」（只改文案，其它版式仍是北京经典）。
    if (isDalian) return renameTowardsLabels(accented);
    // 呼和浩特：先按实拍做版式微调（略去多余出口图标 / 开往→方向 / 乘车→To Metro 并挪位），
    // 再给每个顶层文本元素在汉文主行后补一行蒙文。
    if (!isHohhot) return accented;
    const adjusted = applyHohhotRowLayoutRules(accented);
    return adjusted.map((element, index) =>
      withHohhotMnTextRow(element, mnNames, resolveHohhotRowLineNumber(adjusted, index)),
    );
  });
  const nextLayout: MetroWayfindingLayout = {
    ...layout,
    // 北京经典 = NaL vitool 主题 A 深蓝底；大连 / 长春变体与哈尔滨专属样式用沈阳默认深灰底。
    backgroundColor: resolveMetroWayfindingLocalStyleBackground(style),
    foregroundColor: METRO_WAYFINDING_BEIJING_CLASSIC_STYLE.foregroundColor,
    rows,
  };
  return {
    ...example,
    project: { ...example.project, layout: nextLayout },
    summary: summarizeMetroWayfindingLayout(nextLayout, example.project.canvas),
  };
}

/**
 * 本地样式里**区分进出站语义**的样式。
 *
 * 哈尔滨 / 呼和浩特的实拍口径：出站一侧用强调黄 `#FFD100`，进站一侧仍是白前景。
 * 这类样式需要给「出站语义」单独出一块牌（如无障碍电梯），见
 * {@link applyMetroWayfindingLocalStyleToExamples}。
 */
const METRO_WAYFINDING_EXIT_SEMANTICS_ACCENT_STYLES: ReadonlySet<MetroWayfindingCityStyleId> =
  new Set([METRO_WAYFINDING_HARBIN_STYLE_ID, METRO_WAYFINDING_HOHHOT_STYLE_ID]);

/** 该本地样式是否区分进出站语义（出站用强调色）。 */
export function doesMetroWayfindingLocalStyleDistinguishExitSemantics(
  style: MetroWayfindingCityStyleId,
): boolean {
  return METRO_WAYFINDING_EXIT_SEMANTICS_ACCENT_STYLES.has(style);
}

/** 「无障碍电梯（出站）」模板的 remark（模板库卡片标题 / 机器人摘要共用）。 */
export const METRO_WAYFINDING_EXIT_SEMANTICS_ACCESSIBLE_ELEVATOR_REMARK = '无障碍电梯（出站）';

/** 出站语义整牌改强调色：箭头 / 文本 / 设施图标（线路色填充框不参与，避免盖掉线路色）。 */
function tintExitSemanticsElements(
  elements: readonly MetroWayfindingElement[],
): MetroWayfindingElement[] {
  return elements.map((element) => {
    if (
      element.type === 'arrow' ||
      element.type === 'text' ||
      element.type === 'facility' ||
      (element.type === 'largeText' && element.frameFillMode !== 'color') ||
      element.type === 'combination'
    ) {
      return { ...element, foregroundColor: METRO_WAYFINDING_HARBIN_ACCENT_COLOR };
    }
    return element;
  });
}

/**
 * 从入口类「无障碍电梯」模板拆出一块**出站语义**的牌子：整牌改强调黄、归入 `exit` 类。
 *
 * 「拆」= 入口那块保留（进站语义），出站这块是新增的副本；仅在本地样式区分进出站语义时生成。
 */
function createExitSemanticsAccessibleElevatorExample(
  example: MetroWayfindingExample,
): MetroWayfindingExample {
  const layout = example.project.layout;
  const nextLayout: MetroWayfindingLayout = {
    ...layout,
    rows: layout.rows.map((row) => tintExitSemanticsElements(row)),
  };
  return {
    ...example,
    source: {
      ...example.source,
      id: `${example.source.id}-exit-semantics`,
      label: `${example.source.label}（出站）`,
      remark: METRO_WAYFINDING_EXIT_SEMANTICS_ACCESSIBLE_ELEVATOR_REMARK,
      category: 'exit',
    },
    project: { ...example.project, layout: nextLayout },
    summary: summarizeMetroWayfindingLayout(nextLayout, example.project.canvas),
  };
}

/**
 * 对**整个示例列表**套本地样式（列表级变换；单条版式变换见 {@link applyMetroWayfindingLocalStyle}）。
 *
 * 与单条变换的唯一区别：当地样式区分进出站语义时（哈尔滨 / 呼和浩特），从入口类
 * 「无障碍电梯」模板拆一块出站语义的牌子放到 `exit` 类。模板库与 QQ 机器人随机物料
 * 都必须走这个列表级入口，避免两边看到的出站牌不一致。
 */
export function applyMetroWayfindingLocalStyleToExamples(
  examples: readonly MetroWayfindingExample[],
  style: MetroWayfindingCityStyleId,
): MetroWayfindingExample[] {
  const styled = examples.map((example) => applyMetroWayfindingLocalStyle(example, style));
  if (!doesMetroWayfindingLocalStyleDistinguishExitSemantics(style)) return styled;
  const entryAccessibleElevator = styled.find(
    (example) => example.source.category === 'entry' && example.source.remark === '无障碍电梯',
  );
  if (!entryAccessibleElevator) return styled;
  return [...styled, createExitSemanticsAccessibleElevatorExample(entryAccessibleElevator)];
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
 * 本地样式下**不展示**的模板：这些版式要么属于沈阳旧版专有工程，要么当地样式里没有对应形态。
 *
 * - `站外线路标识`：沈阳旧版的站外专用工程（1×6 竖向）；
 * - `线路号与双侧出口` / `竖向线路与下楼` 属于 `transfer` 类，已被分类过滤，这里不再重复。
 */
const METRO_WAYFINDING_LOCAL_STYLE_HIDDEN_REMARKS = new Set(['站外线路标识']);

/**
 * 本地样式（北京经典）下**可用**的模板库示例。
 *
 * - **换乘相关模板整体去掉**：北京经典牌面口径里没有这些版式（换乘站仍可用普通进站 / 出站牌）；
 * - **站外线路标识 / 圆形大文本线路号的两个版式去掉**（见隐藏清单）。
 *
 * 沈阳标准（新版 / 旧版）仍按原有分类展示，不受此过滤影响。
 */
export function isMetroWayfindingExampleAvailableForLocalStyle(example: {
  source: MetroWayfindingExample['source'];
}): boolean {
  return (
    example.source.category !== 'transfer' &&
    !METRO_WAYFINDING_LOCAL_STYLE_HIDDEN_REMARKS.has(example.source.remark)
  );
}

/**
 * 物料工作台里与「本地样式还原」相关的 UI 判定（供组件与校验脚本共用）。
 *
 * - 当前模板是导视牌 → 样式选择器提供「本地样式」选项（仅 supportsLocalStyleRestore 时）；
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
