import type { MetroArrowIconAssetName, MetroFacilityIconAssetName } from './metro-wayfinding';
import type { MetroWayfindingSvgAssets, MetroWayfindingSvgMarkup } from './metro-wayfinding-svg';
import type { MaterialGlyphAssets } from './material-glyph-assets';

let measureContext: CanvasRenderingContext2D | null | undefined;

const HARMONY_FONT_FAMILY = 'HarmonyOS Sans SC';
/** 物料工作台只用 HarmonyOS Bold（@font-face 里映射 700–900），度量口径与服务端 Bold 一致。 */
const HARMONY_MEASURE_WEIGHT = 700;
const HARMONY_FONT_SPEC = `${HARMONY_MEASURE_WEIGHT} 100px "${HARMONY_FONT_FAMILY}"`;

/** 首帧测量时对应 woff2 分片还没到位的字符，等分片加载后再让调用方重算一次。 */
const pendingCharacters = new Set<string>();
/** 源字体 cmap 里没有的字符：子集化无法解决，统一用回退字体度量并登记。 */
const unresolvedCharacters = new Set<string>();

export interface MaterialGlyphFallbackEntry {
  character: string;
  codepoint: string;
  reason: 'not-in-cmap';
}

const fallbackRegistry = new Map<string, MaterialGlyphFallbackEntry>();

/**
 * 查一次浏览器字体状态：`document.fonts.check` 只回答「该字重下这个字符能否用已加载的字体渲染」，
 * 不会触发下载，因此分片未命中时返回 false。没有 FontFaceSet 的环境按可用处理。
 */
function isHarmonyGlyphLoaded(character: string): boolean {
  if (typeof document === 'undefined' || !document.fonts) {
    return true;
  }
  return document.fonts.check(HARMONY_FONT_SPEC, character);
}

/** 取出首帧测量时尚未命中分片的字符（取出即清空，避免重复加载）。 */
export function takePendingHarmonyCharacters(): string[] {
  const characters = [...pendingCharacters];
  pendingCharacters.clear();
  return characters;
}

/**
 * 统一口径：对每个待测字符先 `await document.fonts.load('<weight> 100px "HarmonyOS Sans SC"', char)`，
 * 再让调用方在同一字重下重新测量。加载后仍不可用的字符说明源字体没有该字形（not-in-cmap），
 * 登记后继续用回退字体度量——不另立第二套服务端度量口径。
 */
export async function ensureMaterialGlyphFonts(
  characters: readonly string[],
): Promise<{ loaded: number; unresolved: string[] }> {
  if (typeof document === 'undefined' || !document.fonts || characters.length === 0) {
    return { loaded: 0, unresolved: [] };
  }
  const candidates = [...new Set(characters)].filter(
    (character) => !unresolvedCharacters.has(character),
  );
  if (candidates.length === 0) {
    return { loaded: 0, unresolved: [] };
  }
  try {
    await document.fonts.load(HARMONY_FONT_SPEC, candidates.join(''));
  } catch {
    return { loaded: 0, unresolved: [] };
  }
  const loaded = candidates.filter((character) => isHarmonyGlyphLoaded(character));
  const unresolved = candidates.filter((character) => !isHarmonyGlyphLoaded(character));
  for (const character of unresolved) {
    unresolvedCharacters.add(character);
    fallbackRegistry.set(character, {
      character,
      codepoint: `U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`,
      reason: 'not-in-cmap',
    });
  }
  return { loaded: loaded.length, unresolved };
}

/** 缺字登记表：源字体无此字形、按回退字体度量的字符（供排障与发布校验读取）。 */
export function getMaterialGlyphFallbackRegistry(): MaterialGlyphFallbackEntry[] {
  return [...fallbackRegistry.values()];
}

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureContext !== undefined) {
    return measureContext;
  }
  if (typeof document === 'undefined') {
    measureContext = null;
    return measureContext;
  }
  const canvas = document.createElement('canvas');
  measureContext = canvas.getContext('2d');
  return measureContext;
}

/**
 * 浏览器字形素材：
 * - 字体度量用 Canvas 读取 `HarmonyOS Sans SC`（`globals.css` 已声明 @font-face），
 *   与服务端 OpenType 的 advanceWidth 口径一致；
 * - 怀旧楼牌字体只在路牌模板使用，本工作台不涉及，直接按“不支持”返回；
 * - 导视牌图标素材只由导视牌画布自己渲染，这里不做兜底。
 */
export function createBrowserMaterialGlyphAssets(): MaterialGlyphAssets {
  return {
    getCharacterMetric(fontKey, character) {
      if (fontKey === 'chill-jinshu-song') {
        // 怀旧楼牌字体：浏览器用 @font-face 声明的同名系统字体度量，
        // 字形路径由 <text> 直接渲染（getCharacterPath 返回 undefined 时走回退文本）。
        const context = getMeasureContext();
        if (!context) {
          return { advance: 1, supported: true };
        }
        context.font = '100px "YctChillJinshuSong", "HarmonyOS Sans SC", serif';
        const width = context.measureText(character).width;
        return { advance: width > 0 ? width / 100 : 1, supported: true };
      }
      if (fontKey !== 'harmony-bold') {
        return { advance: 1, supported: false };
      }
      const context = getMeasureContext();
      if (!context) {
        return { advance: fallbackCharacterWidthFactor(character), supported: true };
      }
      if (!isHarmonyGlyphLoaded(character)) {
        // 分片还没命中：先用与服务端一致的近似系数，等 ensureMaterialGlyphFonts 加载完再重算。
        if (!unresolvedCharacters.has(character)) {
          pendingCharacters.add(character);
        }
        return { advance: fallbackCharacterWidthFactor(character), supported: true };
      }
      context.font = `${HARMONY_MEASURE_WEIGHT} 100px "${HARMONY_FONT_FAMILY}", Arial, sans-serif`;
      const width = context.measureText(character).width;
      return {
        advance: width > 0 ? width / 100 : fallbackCharacterWidthFactor(character),
        supported: true,
      };
    },
    getBaselineRatio() {
      return 0.88;
    },
    getCharacterPath() {
      return undefined;
    },
    getMaterialSymbolMarkup(symbol) {
      throw new Error(`浏览器预览暂不支持 Material Symbols 图标“${symbol}”。`);
    },
    getMetroFacilityAssetMarkup(assetName: MetroFacilityIconAssetName | 'frame') {
      throw new Error(`浏览器预览暂不支持地铁设施图标“${assetName}”。`);
    },
    getMetroArrowAssetMarkup(assetName: MetroArrowIconAssetName) {
      throw new Error(`浏览器预览暂不支持地铁箭头图标“${assetName}”。`);
    },
    getMetroWayfindingAssets(): MetroWayfindingSvgAssets {
      return {
        getMaterialSymbolMarkup: (_symbol: string): MetroWayfindingSvgMarkup => {
          throw new Error('导视牌画布使用独立渲染器。');
        },
        getMetroFacilityAssetMarkup: (): MetroWayfindingSvgMarkup => {
          throw new Error('导视牌画布使用独立渲染器。');
        },
        getMetroArrowAssetMarkup: (): MetroWayfindingSvgMarkup => {
          throw new Error('导视牌画布使用独立渲染器。');
        },
      };
    },
  };
}

/** Canvas 不可用（SSR）时的近似宽度系数，与服务端排版估算保持一致。 */
function fallbackCharacterWidthFactor(character: string): number {
  const codePoint = character.codePointAt(0) ?? 0;
  if (/\s/u.test(character)) {
    return 0.34;
  }
  if (
    (codePoint >= 0x2e80 && codePoint <= 0x9fff) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xff01 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6)
  ) {
    return 1;
  }
  if (/[,.;:!?，。；：！？、]/u.test(character)) {
    return 0.38;
  }
  if (/[A-Z0-9]/u.test(character)) {
    return 0.62;
  }
  return 0.56;
}
