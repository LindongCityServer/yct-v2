import type { MaterialTransitSvgCrop } from '@yct/contracts';
import { cgoCityLogoPaths } from './cgo-city-logo-paths';
import { cgoCityOperatorWordmarkSeeds } from './cgo-city-operator-wordmarks';
import { lindongMetroWordmarkSvg } from './lindong-metro-wordmark';
import { shenyangMetroWordmarkSvg } from './shenyang-metro-wordmark';

/**
 * 服务器线网 / 示例线网内置的运营单位品牌种子。
 *
 * 种子只存“原料”，成品字标由 `metro-operator-brand.ts` 生成：
 * - 有 `wordmarkSvg`（运营方提供的完整字标）时直接用，logo 按 `wordmarkLogoBox` 裁剪；
 * - 否则用 `logoSvg` + 中英文名按统一版式拼出 wordmark，再从 wordmark 的图形区裁 logo。
 * 同一运营单位因此只维护一份图形，wordmark 与 logo 不会各自漂移。
 *
 * 图形策略：尽量全部单色、使用 `currentColor`。导视牌在深色/浅色底上由渲染层
 * 注入牌面前景色，运营单位徽标能像设施图标一样跟随牌面；工作台也支持“单色染色”
 * 把带品牌色的字标整体染成前景色。
 */
export interface MetroOperatorBrandSeed {
  id: string;
  /** 中文名（资料展示用，通常是公司全称） */
  name: string;
  /** 英文名（资料展示用） */
  nameEn?: string;
  shortName?: string;
  url?: string;
  /** 字标上显示的中文品牌名（缺省用 name；公司全称太长时用简称） */
  wordmarkName?: string;
  /** 字标上显示的英文品牌名（缺省用 nameEn） */
  wordmarkNameEn?: string;
  /** 完整 `<svg>` 源（使用 currentColor），作为 wordmark 左侧图形。 */
  logoSvg?: string;
  /** 图形固定品牌色（例如沈阳地铁红 #E60012）；缺省 currentColor。 */
  logoFill?: string;
  /** 运营方提供的完整字标 SVG；提供后不再用 logoSvg + 文字自动拼版。 */
  wordmarkSvg?: string;
  /** `wordmarkSvg` 中图形区的裁剪框（用于生成 logo）。 */
  wordmarkLogoBox?: MaterialTransitSvgCrop;
  /** 旧名 / 全称等别名，用于匹配服务器线网 `operator` 文本。 */
  aliases?: readonly string[];
  /** 所属城市 id（仅文档 / 检索用；CGo OpenMap 城市运营单位的近似字标会填）。 */
  cityId?: string;
  /** 资产来源与近似说明（仅文档用，不进入渲染）。 */
  sourceNote?: string;
}

/** 临东地铁自绘图形：圆角方框 + 白色 M 形隧道（临东地铁公共交通有限公司A区等未提供字标的单位复用）。 */
export const lindongMetroLogoSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="2" y="2" width="44" height="44" rx="11" fill="none" stroke="currentColor" stroke-width="3"/><path d="M12 34V16l12 11 12-11v18" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** 把 CGoUI 24×24 城市图标包成可在 wordmark 中复用的单色 `<svg>`。 */
export function buildCgoCityLogoSvg(cityId: string): string | undefined {
  const content = cgoCityLogoPaths[cityId];
  if (!content) return undefined;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="currentColor">${content}</g></svg>`;
}

/**
 * 服务器线网（临东市）与示例线网（沈阳）里出现的运营单位。
 * 未登记的名称会在解析时按同一套版式生成“文字字标”兜底，不会丢数据。
 */
const serverOperatorBrandSeeds: readonly MetroOperatorBrandSeed[] = [
  {
    // 运营方提供：字标含图形 + “临东地铁 / Lindong Metro”，明暗两版只在文字 fill 上不同。
    // 源文件存档于 assets/brand/临东地铁wordmark-亮.svg、-暗.svg；入库素材把文字收敛为 currentColor。
    id: 'lindong-metro',
    name: '临东地铁',
    nameEn: 'Lindong Metro',
    shortName: '临东地铁',
    url: 'https://yct.shangxiaoguan.top/',
    wordmarkSvg: lindongMetroWordmarkSvg,
    wordmarkLogoBox: { x: 16, y: 16, width: 96, height: 96 },
    aliases: ['临东地铁集团有限公司'],
  },
  {
    id: 'lindong-metro-transit-a',
    name: '临东地铁公共交通有限公司A区',
    nameEn: 'Lindong Metro Public Transport Co., Ltd. (Zone A)',
    shortName: '临东地铁公交',
    logoSvg: lindongMetroLogoSvg,
  },
  {
    id: 'shenyang-metro',
    name: '沈阳地铁集团有限公司',
    nameEn: 'Shenyang Metro Group Co., Ltd.',
    shortName: '沈阳地铁',
    url: 'https://www.symtc.com/',
    // 用户按沈阳地铁官网 wordmark 描制的矢量字标（红色圆形 S + 沈阳地铁 + SHENYANG METRO），
    // 源文件存档 assets/brand/沈阳地铁wordmark.svg；黑色文字已收敛为 currentColor。
    wordmarkSvg: shenyangMetroWordmarkSvg,
    wordmarkLogoBox: { x: 0, y: 0, width: 51, height: 51 },
  },
];

/**
 * 内置品牌目录。
 *
 * - `serverOperatorBrandSeeds`：临东市 / 沈阳服务器的真实运营方资产（官方 wordmark 或统一版式文字字标）；
 * - `cgoCityOperatorWordmarkSeeds`：CGo OpenMap 城市运营单位的**近似** wordmark（用户按公开资料描制），
 *   放在独立文件方便将来上游提供官方资产时整批迁移或删除。
 *
 * OpenMap 生成运营单位时用公司全称走 `findBuiltinOperatorBrand()`，两批种子共用同一套匹配口径。
 */
export const metroOperatorBrandSeeds: readonly MetroOperatorBrandSeed[] = [
  ...serverOperatorBrandSeeds,
  ...cgoCityOperatorWordmarkSeeds,
];

/** 示例线网（沈阳）的线路 → 运营单位绑定。 */
export const shenyangSampleOperatorLineKeys = [
  'shenyang:sy1',
  'shenyang:sy2',
  'shenyang:sy3',
  'shenyang:sy4',
  'shenyang:sy9',
  'shenyang:sy10',
] as const;
