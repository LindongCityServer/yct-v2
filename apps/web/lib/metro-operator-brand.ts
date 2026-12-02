import type {
  MaterialTransitNetworkOperators,
  MaterialTransitOperatorProfile,
  MaterialTransitSvgAsset,
  MaterialTransitSvgCrop,
} from '@yct/contracts';
import {
  metroOperatorBrandSeeds,
  shenyangSampleOperatorLineKeys,
  type MetroOperatorBrandSeed,
} from './data/metro-operator-brands';
import { findMetroAnnouncementNetwork } from './data/metro-announcement-networks';
import { findOpenMapOperatorDisplayNameOverride } from './data/openmap-operator-display-names';
import { escapeXml, parseSvgMarkup, type MetroWayfindingSvgMarkup } from './metro-wayfinding-svg';

/**
 * 运营单位品牌（wordmark / logo）解析与组装。
 *
 * 设计要点：
 * - **一份几何**：内置品牌只维护一张 `logoSvg`（单色矢量图形），wordmark 由
 *   “图形 + 中文名 + 英文名”按统一版式在运行时拼出；logo 则用
 *   `cropFromWordmark` 从 wordmark 的图形区裁剪 —— 正是产品要求的
 *   “logo 允许从 wordmark 裁剪”，同一运营单位不需要维护两份图形。
 * - **单色**：内置图形统一 `currentColor`，导视牌渲染时注入牌面前景色，
 *   深色/浅色底都不会出现看不见的徽标。
 * - **可回退**：官方数据里出现未登记运营单位时，按同一版式生成纯文字字标，
 *   保证“有名字就有字标”，不会因为缺资产让模板空着。
 */

/** wordmark 画布高度（与 logo 区、字号共同决定版式）。 */
export const METRO_OPERATOR_WORDMARK_HEIGHT = 96;
export const METRO_OPERATOR_WORDMARK_LOGO_SIZE = 72;
export const METRO_OPERATOR_WORDMARK_LOGO_X = 8;
export const METRO_OPERATOR_WORDMARK_LOGO_Y = 12;
const METRO_OPERATOR_WORDMARK_TEXT_GAP = 16;
const METRO_OPERATOR_WORDMARK_RIGHT_PADDING = 14;
const METRO_OPERATOR_WORDMARK_NAME_SIZE = 36;
const METRO_OPERATOR_WORDMARK_NAME_EN_SIZE = 15;

/** 供导视牌编辑器使用的已解析品牌（不含原始 SVG 字符串）。 */
export interface MetroWayfindingOperatorBrand {
  id: string;
  name: string;
  nameEn?: string;
  shortName?: string;
  wordmark?: MetroWayfindingSvgMarkup;
  logo?: MetroWayfindingSvgMarkup;
}

function estimateOperatorTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const character of text) {
    if (character === ' ') {
      width += fontSize * 0.32;
    } else if (/[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/u.test(character)) {
      width += fontSize;
    } else if (/[A-Z]/u.test(character)) {
      width += fontSize * 0.66;
    } else if (/[a-z]/u.test(character)) {
      width += fontSize * 0.56;
    } else {
      width += fontSize * 0.5;
    }
  }
  return width;
}

/**
 * 按统一版式把单色图形与中英文名拼成 wordmark。
 *
 * 版式：96 高；图形固定 72×72 放在左侧（8,12）；文字从图形右侧 16 起，
 * 中文 36px、英文 15px；宽度按文字实际估计，避免右侧留一大片空白。
 */
export function composeOperatorWordmarkSvg(input: {
  name: string;
  nameEn?: string;
  logoSvg?: string;
  /** 图形固定品牌色（如沈阳地铁红）；缺省 currentColor，跟随牌面前景色。 */
  logoFill?: string;
}): { svg: string; logoBox?: MaterialTransitSvgCrop } {
  const name = input.name.trim();
  const nameEn = input.nameEn?.trim();
  const logoMarkup = input.logoSvg ? parseSvgMarkup(input.logoSvg) : undefined;
  const hasLogo = Boolean(logoMarkup);
  const logoFill = input.logoFill?.trim() || 'currentColor';
  const textStartX = hasLogo
    ? METRO_OPERATOR_WORDMARK_LOGO_X +
      METRO_OPERATOR_WORDMARK_LOGO_SIZE +
      METRO_OPERATOR_WORDMARK_TEXT_GAP
    : 12;
  const nameWidth = name ? estimateOperatorTextWidth(name, METRO_OPERATOR_WORDMARK_NAME_SIZE) : 0;
  const nameEnWidth = nameEn
    ? estimateOperatorTextWidth(nameEn.toUpperCase(), METRO_OPERATOR_WORDMARK_NAME_EN_SIZE)
    : 0;
  const textWidth = Math.max(nameWidth, nameEnWidth);
  const width = Math.max(
    Math.round(textStartX + textWidth + METRO_OPERATOR_WORDMARK_RIGHT_PADDING),
    hasLogo ? 220 : 120,
  );
  const nameBaseline = nameEn ? 50 : 60;
  const nameEnBaseline = 76;
  const logoPart = hasLogo
    ? `<svg x="${METRO_OPERATOR_WORDMARK_LOGO_X}" y="${METRO_OPERATOR_WORDMARK_LOGO_Y}" width="${METRO_OPERATOR_WORDMARK_LOGO_SIZE}" height="${METRO_OPERATOR_WORDMARK_LOGO_SIZE}" viewBox="${logoMarkup!.viewBox}" fill="${logoFill}" aria-hidden="true">${logoMarkup!.content}</svg>`
    : '';
  const namePart = name
    ? `<text x="${textStartX}" y="${nameBaseline}" font-family="'HarmonyOS Sans SC', Arial, sans-serif" font-size="${METRO_OPERATOR_WORDMARK_NAME_SIZE}" font-weight="700" fill="currentColor">${escapeXml(name)}</text>`
    : '';
  const nameEnPart = nameEn
    ? `<text x="${textStartX + 1}" y="${nameEnBaseline}" font-family="'HarmonyOS Sans SC', Arial, sans-serif" font-size="${METRO_OPERATOR_WORDMARK_NAME_EN_SIZE}" font-weight="600" letter-spacing="1.2" fill="currentColor" fill-opacity="0.82">${escapeXml(nameEn.toUpperCase())}</text>`
    : '';
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${METRO_OPERATOR_WORDMARK_HEIGHT}">${logoPart}${namePart}${nameEnPart}</svg>`,
    logoBox: hasLogo
      ? {
          x: METRO_OPERATOR_WORDMARK_LOGO_X,
          y: METRO_OPERATOR_WORDMARK_LOGO_Y,
          width: METRO_OPERATOR_WORDMARK_LOGO_SIZE,
          height: METRO_OPERATOR_WORDMARK_LOGO_SIZE,
        }
      : undefined,
  };
}

/** 由内置种子生成完整运营单位资料（wordmark + 从 wordmark 裁剪的 logo）。 */
export function createOperatorProfileFromSeed(
  seed: MetroOperatorBrandSeed,
): MaterialTransitOperatorProfile {
  // 运营方提供了完整字标时直接用；否则按统一版式用图形 + 中英文名拼版。
  const wordmark = seed.wordmarkSvg
    ? { svg: seed.wordmarkSvg, logoBox: seed.wordmarkLogoBox }
    : composeOperatorWordmarkSvg({
        name: seed.wordmarkName ?? seed.name,
        nameEn: seed.wordmarkNameEn ?? seed.nameEn,
        logoSvg: seed.logoSvg,
        logoFill: seed.logoFill,
      });
  return {
    id: seed.id,
    name: seed.name,
    ...(seed.nameEn ? { nameEn: seed.nameEn } : {}),
    ...(seed.shortName ? { shortName: seed.shortName } : {}),
    ...(seed.url ? { url: seed.url } : {}),
    wordmark: { svg: wordmark.svg },
    ...(wordmark.logoBox
      ? { logo: { cropFromWordmark: wordmark.logoBox } satisfies MaterialTransitSvgAsset }
      : {}),
  };
}

const operatorBrandSeedById = new Map(metroOperatorBrandSeeds.map((seed) => [seed.id, seed]));

/** 内置品牌目录（进程内缓存，避免每次渲染都重拼 SVG）。 */
let operatorBrandCatalogCache: MaterialTransitOperatorProfile[] | undefined;

export function getBuiltinOperatorBrands(): MaterialTransitOperatorProfile[] {
  operatorBrandCatalogCache ??= metroOperatorBrandSeeds.map(createOperatorProfileFromSeed);
  return operatorBrandCatalogCache;
}

/** 归一化运营单位名称：去空白、全角括号转半角、忽略常见分隔符差异。 */
function normalizeOperatorName(value: string): string {
  return value
    .replace(/[\uFF08]/gu, '(')
    .replace(/[\uFF09]/gu, ')')
    .replace(/\s+/gu, '')
    .trim();
}

const operatorBrandByName = new Map<string, MaterialTransitOperatorProfile>();
for (const seed of metroOperatorBrandSeeds) {
  const profile = getBuiltinOperatorBrands().find((brand) => brand.id === seed.id);
  if (!profile) continue;
  operatorBrandByName.set(normalizeOperatorName(seed.name), profile);
  for (const alias of seed.aliases ?? []) {
    operatorBrandByName.set(normalizeOperatorName(alias), profile);
  }
}

/** 按名称从内置品牌目录取运营单位；未登记返回 undefined。 */
export function findBuiltinOperatorBrand(name: string): MaterialTransitOperatorProfile | undefined {
  const normalized = normalizeOperatorName(name);
  if (!normalized) return undefined;
  return operatorBrandByName.get(normalized);
}

function hashOperatorName(name: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < name.length; index += 1) {
    hash ^= name.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** 未登记运营单位的兜底资料：按统一版式生成纯文字字标。 */
export function createFallbackOperatorProfile(name: string): MaterialTransitOperatorProfile {
  const trimmed = name.trim();
  const wordmark = composeOperatorWordmarkSvg({ name: trimmed });
  return {
    id: `auto-${hashOperatorName(trimmed)}`,
    name: trimmed,
    wordmark: { svg: wordmark.svg },
  };
}

/**
 * 把服务器线网的「线路 → 运营方文本」整理成运营单位资料组。
 *
 * 服务器线网里运营方只是一个中文字段，这里负责：
 * - 一个字段里可能有多个运营单位（`、` / `/` / `,` 分隔），逐个拆开；
 * - 已登记品牌补全英文名与徽标，未登记生成文字字标；
 * - 线路键保留绑定关系，供导视牌按当前线路取运营单位。
 */
export function buildServerNetworkOperators(
  lines: ReadonlyArray<{ lineKey: string; operator?: string }>,
): MaterialTransitNetworkOperators | undefined {
  const operators: MaterialTransitOperatorProfile[] = [];
  const operatorById = new Map<string, MaterialTransitOperatorProfile>();
  const lineOperators: Array<{ lineKey: string; operatorIds: string[] }> = [];
  for (const line of lines) {
    const names = (line.operator ?? '')
      .split(/[、,，/]|&|\band\b/iu)
      .map((name) => name.trim())
      .filter(Boolean);
    if (!names.length) continue;
    const operatorIds: string[] = [];
    for (const name of names) {
      const profile = findBuiltinOperatorBrand(name) ?? createFallbackOperatorProfile(name);
      if (!operatorById.has(profile.id)) {
        operatorById.set(profile.id, profile);
        operators.push(profile);
      }
      if (!operatorIds.includes(profile.id)) operatorIds.push(profile.id);
    }
    if (operatorIds.length) {
      lineOperators.push({ lineKey: line.lineKey, operatorIds });
    }
  }
  if (!operators.length) return undefined;
  return {
    operators,
    ...(lineOperators.length ? { lineOperators } : {}),
  };
}

/** 沈阳示例线网的运营单位资料组。 */
export function getShenyangSampleOperators(): MaterialTransitNetworkOperators {
  const shenyangMetro = getBuiltinOperatorBrands().find((brand) => brand.id === 'shenyang-metro');
  if (!shenyangMetro) {
    return { operators: [] };
  }
  return {
    operators: [shenyangMetro],
    lineOperators: shenyangSampleOperatorLineKeys.map((lineKey) => ({
      lineKey,
      operatorIds: [shenyangMetro.id],
    })),
  };
}

/**
 * OpenMap `data_lines.js` 里的运营单位是**工商全称**（如「北京市地铁运营有限公司」「苏州市轨道交通集团有限公司」），
 * 直接拼成 wordmark 会又长又难认。导视牌上一般用简称（「北京地铁」「苏州轨道交通」），
 * 这里按「地区 + 业务类型」推导简称；拿不到结构时再退回去掉法务后缀的名称。
 *
 * 规则（按顺序）：
 * 1. 去括号注释与空白；
 * 2. 匹配「地区 +（城市）+ 地铁 / 轨道交通 / 有轨电车 / 公交 / 巴士 / 轮渡」：
 *    - 地区恰好等于当前城市名 → `${城市}${业务}`（北京市…有限公司 → 北京地铁）；
 *    - 地区还带其它字（如「北京京港」「上海申通」）→ 保留 `${地区}${业务}`，不吞掉运营方差异；
 * 3. 无业务词 → 去掉「有限公司 / 集团 / 运营分公司」等法务后缀，长度可接受时直接使用；
 * 4. 仍过长 → `${城市}地铁 / ${城市}轨道交通` 兜底。
 */
export function resolveOpenMapOperatorShortName(companyName: string, cityName?: string): string {
  const city = cityName?.trim() ?? '';
  const cleaned = companyName
    .replace(/（[^）]*）/gu, '')
    .replace(/\([^)]*\)/gu, '')
    .replace(/\s+/gu, '')
    .trim();
  if (!cleaned) return city ? `${city}地铁` : '';
  const modeMatch = /^(.*?)(?:城市)?(地铁|轨道交通|有轨电车|公交|巴士|轮渡)/u.exec(cleaned);
  if (modeMatch) {
    const region = modeMatch[1]!.replace(REGION_SUFFIX, '').trim();
    const mode = modeMatch[2]!;
    if (region && region === city) return `${city}${mode}`;
    if (region.length >= 2 && region.length <= 8) return `${region}${mode}`;
    if (city) return `${city}${mode}`;
  }
  let stripped = cleaned;
  for (const pattern of OPERATOR_LEGAL_SUFFIXES) stripped = stripped.replace(pattern, '');
  stripped = stripped.replace(REGION_SUFFIX, '').trim();
  if (stripped && stripped.length <= 10) return stripped;
  if (city) return /地铁/u.test(cleaned) ? `${city}地铁` : `${city}轨道交通`;
  return stripped || cleaned;
}

const REGION_SUFFIX = /(?:省|市|自治区|特别行政区)$/u;

const OPERATOR_LEGAL_SUFFIXES: readonly RegExp[] = [
  /(?:股份)?有限公司$/u,
  /有限责任公司$/u,
  /集团公司$/u,
  /集团$/u,
  /运营分公司$/u,
  /运营公司$/u,
  /分公司$/u,
  /公司$/u,
  /运营$/u,
];

/**
 * OpenMap 运营单位的 wordmark 显示名：
 * 1. 公司级覆盖（京港地铁、磁浮、中国铁路各局等特殊运营方）；
 * 2. 默认使用报站线网名（中文 + 英文，例如「上海轨道交通」→「上海地铁 / Shanghai Metro」）；
 * 3. 未登记城市才退回短名推导。
 */
function resolveOpenMapOperatorDisplayName(input: {
  cityId: string;
  cityName: string;
  company: string;
}): { nameZh: string; nameEn?: string } {
  const override = findOpenMapOperatorDisplayNameOverride(input.cityId, input.company);
  if (override) {
    return {
      nameZh: override.nameZh,
      ...(override.nameEn ? { nameEn: override.nameEn } : {}),
    };
  }
  const network = findMetroAnnouncementNetwork(input.cityId);
  if (network) {
    return { nameZh: network.networkNameZh, nameEn: network.networkNameEn };
  }
  const shortName = resolveOpenMapOperatorShortName(input.company, input.cityName);
  return { nameZh: shortName || input.company };
}

/**
 * 规范化 CGo OpenMap 注册表 `svglogo`：
 * - 必须是一段完整 `<svg>`；
 * - 官方自定义图标可能**没有 viewBox**（如呼和浩特），约定按 100×100 画布绘制，
 *   这里补 `viewBox="0 0 100 100"`（有 width/height 时用它们）；
 * - 已有 viewBox 的原样返回。
 */
function normalizeOpenMapCityLogoSvg(svg: string): string | undefined {
  const trimmed = svg.trim();
  if (!/^<svg[\s>]/iu.test(trimmed)) return undefined;
  if (/\bviewBox\s*=/iu.test(trimmed)) return trimmed;
  const sizeOf = (attribute: 'width' | 'height'): string | undefined => {
    const match = new RegExp(`\\b${attribute}\\s*=\\s*["']([^"']+)["']`, 'iu').exec(trimmed);
    const numeric = match?.[1]?.match(/^[\d.]+/u)?.[0];
    return numeric && Number(numeric) > 0 ? numeric : undefined;
  };
  const width = sizeOf('width');
  const height = sizeOf('height');
  const viewBox = width && height ? `0 0 ${width} ${height}` : '0 0 100 100';
  return trimmed.replace(/<svg\b/iu, `<svg viewBox="${viewBox}"`);
}

/**
 * CGo OpenMap 城市工程的运营单位资料组。
 *
 * OpenMap 城市目录里 `data_lines.js` 的 `company` 是运营单位中文名
 * （如「苏州市轨道交通集团」），线路徽标 `svg` 是线路标而不是公司标；
 * 公司徽标优先用 CGoUI 内置城市矢量图标，CGoUI 未收录时用 CGo OpenMap 注册表的
 * `svglogo` 兜底（官方约定：有 CGoUI 图标时 `svglogo` 为 null），两者都没有才生成纯文字字标。
 *
 * 名称口径：`name` 保留 OpenMap 原始全称（数据保真），`shortName` 用
 * {@link resolveOpenMapOperatorShortName} 推导的导视牌简称，**wordmark 按简称拼版**
 * （否则牌面上会印出「北京市地铁运营有限公司」这种工商全称）。
 * 2026-12-02 起：中文 / 英文显示名默认取报站线网名，特殊运营方走公司级覆盖。
 */
export function buildOpenMapCityOperators(input: {
  cityId: string;
  cityName: string;
  /** CGoUI 24×24 城市图标 path 内容；缺省时回落到 `cityLogoSvg` / 纯文字字标。 */
  cityLogoPath?: string;
  /** CGo OpenMap 注册表 `svglogo`（完整 `<svg>`），CGoUI 未收录时的 logo 兜底。 */
  cityLogoSvg?: string;
  lines: ReadonlyArray<{ lineKey: string; company?: string }>;
}): MaterialTransitNetworkOperators | undefined {
  const logoPath = input.cityLogoPath?.trim();
  const openMapLogoSvg = input.cityLogoSvg
    ? normalizeOpenMapCityLogoSvg(input.cityLogoSvg)
    : undefined;
  const logoSvg = logoPath
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="currentColor">${logoPath}</g></svg>`
    : openMapLogoSvg;
  const operators: MaterialTransitOperatorProfile[] = [];
  const profileByCompany = new Map<string, MaterialTransitOperatorProfile>();
  const lineOperators: Array<{ lineKey: string; operatorIds: string[] }> = [];
  for (const line of input.lines) {
    const companyName = line.company?.trim();
    const companies = companyName
      ? companyName
          .split(/[、,，/]/u)
          .map((name) => name.trim())
          .filter(Boolean)
      : [input.cityName ? `${input.cityName}轨道交通` : `CGo OpenMap ${input.cityId}`];
    const operatorIds: string[] = [];
    for (const name of companies) {
      const key = normalizeOperatorName(name);
      let profile = profileByCompany.get(key);
      if (!profile) {
        const builtin = findBuiltinOperatorBrand(name);
        if (builtin) {
          profile = builtin;
        } else {
          const display = resolveOpenMapOperatorDisplayName({
            cityId: input.cityId,
            cityName: input.cityName,
            company: name,
          });
          const shortName = display.nameZh;
          const wordmark = composeOperatorWordmarkSvg({
            name: shortName || name,
            ...(display.nameEn ? { nameEn: display.nameEn } : {}),
            logoSvg,
          });
          profile = {
            id: `openmap-${input.cityId}-${hashOperatorName(name)}`,
            name,
            ...(shortName && shortName !== name ? { shortName } : {}),
            ...(display.nameEn ? { nameEn: display.nameEn } : {}),
            wordmark: { svg: wordmark.svg },
            ...(wordmark.logoBox ? { logo: { cropFromWordmark: wordmark.logoBox } } : {}),
          };
        }
        profileByCompany.set(key, profile);
        operators.push(profile);
      }
      if (!operatorIds.includes(profile.id)) operatorIds.push(profile.id);
    }
    if (operatorIds.length) lineOperators.push({ lineKey: line.lineKey, operatorIds });
  }
  if (!operators.length) return undefined;
  return {
    operators,
    ...(lineOperators.length ? { lineOperators } : {}),
  };
}

/** 按线路键取运营单位：显式绑定优先；单运营单位线网直接回落。 */
export function resolveOperatorsForLine(
  set: MaterialTransitNetworkOperators | undefined,
  lineKey: string | undefined,
): MaterialTransitOperatorProfile[] {
  if (!set?.operators.length) return [];
  if (lineKey) {
    const binding = set.lineOperators?.find((item) => item.lineKey === lineKey);
    if (binding) {
      const resolved = binding.operatorIds
        .map((id) => set.operators.find((operator) => operator.id === id))
        .filter((operator): operator is MaterialTransitOperatorProfile => Boolean(operator));
      if (resolved.length) return resolved;
    }
  }
  return set.operators.length === 1 ? set.operators : [];
}

/** 运营单位资料 → 导视牌编辑器可用的已解析品牌。 */
export function toMetroWayfindingOperatorBrand(
  profile: MaterialTransitOperatorProfile,
): MetroWayfindingOperatorBrand | undefined {
  const wordmark = profile.wordmark?.svg ? parseSvgMarkup(profile.wordmark.svg) : undefined;
  const logo = parseOperatorAssetMarkup(profile.logo, profile.wordmark?.svg);
  if (!wordmark && !logo) return undefined;
  return {
    id: profile.id,
    name: profile.name,
    ...(profile.nameEn ? { nameEn: profile.nameEn } : {}),
    ...(profile.shortName ? { shortName: profile.shortName } : {}),
    ...(wordmark ? { wordmark } : {}),
    ...(logo ? { logo } : {}),
  };
}

/**
 * 解析单个徽标素材：`svg` 优先；否则用 `cropFromWordmark` 从同组 wordmark 裁剪。
 * 裁剪通过改写 viewBox 实现，不复制、不重写 SVG 内容。
 */
export function parseOperatorAssetMarkup(
  asset: MaterialTransitSvgAsset | undefined,
  wordmarkSvg: string | undefined,
): MetroWayfindingSvgMarkup | undefined {
  if (!asset) return undefined;
  if (asset.svg) {
    const markup = parseSvgMarkup(asset.svg);
    if (!markup) return undefined;
    if (!asset.cropFromWordmark) return markup;
    return cropMetroWayfindingSvgMarkup(markup, asset.cropFromWordmark);
  }
  if (!asset.cropFromWordmark || !wordmarkSvg) return undefined;
  const wordmark = parseSvgMarkup(wordmarkSvg);
  if (!wordmark) return undefined;
  return cropMetroWayfindingSvgMarkup(wordmark, asset.cropFromWordmark);
}

/** 用裁剪框改写 SVG 的 viewBox，实现“从 wordmark 裁剪 logo”。 */
export function cropMetroWayfindingSvgMarkup(
  markup: MetroWayfindingSvgMarkup,
  crop: MaterialTransitSvgCrop,
): MetroWayfindingSvgMarkup | undefined {
  if (crop.width <= 0 || crop.height <= 0) return undefined;
  return {
    viewBox: `${crop.x} ${crop.y} ${crop.width} ${crop.height}`,
    content: markup.content,
  };
}

/**
 * 受限 SVG 白名单清洗（面向自定义线网用户粘贴的字标）。
 *
 * 采用“拒绝而不是修补”：出现白名单外的标签、事件属性、外部引用或脚本
 * 直接判为无效并给出可读原因，避免带病资产进入渲染链。
 */
const allowedOperatorSvgTags = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'title',
  'desc',
  'text',
  'tspan',
]);

export const METRO_OPERATOR_SVG_MAX_LENGTH = 60_000;

export function sanitizeOperatorSvgSource(
  source: string,
): { ok: true; svg: string } | { ok: false; message: string } {
  const trimmed = source.trim();
  if (!trimmed) {
    return { ok: false, message: '请粘贴 SVG 源码。' };
  }
  if (trimmed.length > METRO_OPERATOR_SVG_MAX_LENGTH) {
    return { ok: false, message: 'SVG 过大（上限 60 KB）。' };
  }
  if (!/^<svg[\s>]/iu.test(trimmed)) {
    return { ok: false, message: 'SVG 必须以 <svg> 开头。' };
  }
  if (!/\bviewBox\s*=\s*"([^"]+)"/u.test(trimmed)) {
    return { ok: false, message: 'SVG 必须带 viewBox（例如 viewBox="0 0 320 96"）。' };
  }
  if (/<!DOCTYPE|<!ENTITY|<\?xml/iu.test(trimmed)) {
    return { ok: false, message: 'SVG 不能包含 DOCTYPE、ENTITY 或 XML 声明。' };
  }
  const tagPattern = /<\s*\/?\s*([A-Za-z][A-Za-z0-9:_-]*)/gu;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagPattern.exec(trimmed))) {
    const tag = tagMatch[1]!.toLowerCase();
    if (!allowedOperatorSvgTags.has(tag)) {
      return { ok: false, message: `不支持 <${tag}> 标签（仅接受纯矢量图形与文字）。` };
    }
  }
  if (/\son[a-z]+\s*=/iu.test(trimmed)) {
    return { ok: false, message: 'SVG 不能包含事件属性（on*）。' };
  }
  if (/(?:xlink:)?href\s*=\s*"(?!#)[^"]*"/iu.test(trimmed)) {
    return { ok: false, message: 'SVG 不能引用外部资源（href 只允许 # 片段）。' };
  }
  if (/(?:javascript|data|https?):/iu.test(trimmed.replace(/xmlns\s*=\s*"[^"]*"/gu, ''))) {
    return { ok: false, message: 'SVG 不能包含外部链接或脚本协议。' };
  }
  const cleaned = trimmed.replace(/<!--[\s\S]*?-->/gu, '').trim();
  return { ok: true, svg: cleaned };
}

/** 构造一个完全自定义的运营单位资料（wordmark 为粘贴的 SVG，logo 从其裁剪）。 */
export function createCustomOperatorProfile(input: {
  id: string;
  name: string;
  nameEn?: string;
  shortName?: string;
  url?: string;
  wordmarkSvg: string;
  logoCrop?: MaterialTransitSvgCrop;
}): MaterialTransitOperatorProfile {
  return {
    id: input.id,
    name: input.name,
    ...(input.nameEn ? { nameEn: input.nameEn } : {}),
    ...(input.shortName ? { shortName: input.shortName } : {}),
    ...(input.url ? { url: input.url } : {}),
    wordmark: { svg: input.wordmarkSvg },
    ...(input.logoCrop ? { logo: { cropFromWordmark: input.logoCrop } } : {}),
  };
}

export function getOperatorBrandSeedById(id: string): MetroOperatorBrandSeed | undefined {
  return operatorBrandSeedById.get(id);
}
