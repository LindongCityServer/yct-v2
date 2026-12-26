import {
  buildMapTilePreloadUrls,
  mapTileDefaultView,
  type MapTileView,
} from './map-tile-coordinates';
import {
  buildUnminedTileTemplate,
  defaultUnminedTileImageFormat,
  normalizeUnminedTileImageFormat,
  readTileTemplateImageFormat,
  resolveUnminedBaseUrl,
} from './map-tile-templates';
import type { UnminedMapMetadata } from './unmined-map-metadata';

export interface MapSsrTilePlanInput {
  configuredFormat: string | null | undefined;
  explicitStaticTemplate: string | null | undefined;
  /**
   * 元信息尚未预热时的格式回退提示：较新瓦片源的模板。
   * 只取扩展名，用来避免把生产静态站的 webp 回退成 jpeg。
   */
  fallbackTileTemplate?: string | null;
  metadata: UnminedMapMetadata | null;
  /** 深链到历史图层（`?hv=`）时为 false：历史瓦片是另一套模板，不能预加载当前图层。 */
  preload?: boolean;
  unminedMapBaseUrl: string | null | undefined;
  view?: MapTileView;
}

export interface MapSsrTilePlan {
  /** 瓦片源 origin，用于 preconnect / dns-prefetch；模板为同源相对路径时为 null。 */
  preconnectOrigin: string | null;
  /** 3×3 preload；只有瓦片格式可信时才生成，避免冷启动阶段制造 9 个 404。 */
  preloadUrls: string[];
  tileTemplate: string | null;
}

/**
 * 计算 `/map` 的 SSR 瓦片计划，全部为同步纯函数：
 *
 * - 模板只来自运行时配置与内存 peek，不读取任何接口；
 * - 格式来源优先级：显式模板 > `YCT_UNMINED_TILE_FORMAT` > 预热快照 >
 *   同站点族较新瓦片源的扩展名 > 默认 jpeg；
 * - 预热失败不代表瓦片不可用：只要格式有可信来源（配置或扩展名提示）就照常输出 9 张，
 *   否则只输出 preconnect，等预热完成后下一次请求再出 preload。
 */
export function buildMapSsrTilePlan(input: MapSsrTilePlanInput): MapSsrTilePlan {
  const view = input.view ?? mapTileDefaultView;
  const explicitTemplate = input.explicitStaticTemplate?.trim() || null;
  const unminedBaseUrl = input.unminedMapBaseUrl?.trim() || null;
  const hintedFormat = readTileTemplateImageFormat(input.fallbackTileTemplate);
  const unminedFormat =
    normalizeUnminedTileImageFormat(input.configuredFormat) ??
    input.metadata?.imageFormat ??
    hintedFormat ??
    defaultUnminedTileImageFormat;
  const tileTemplate =
    explicitTemplate ??
    (unminedBaseUrl
      ? buildUnminedTileTemplate(unminedBaseUrl, unminedFormat)
      : null);
  if (!tileTemplate) {
    return { preconnectOrigin: null, preloadUrls: [], tileTemplate: null };
  }

  const formatKnown = Boolean(
    explicitTemplate ||
    normalizeUnminedTileImageFormat(input.configuredFormat) ||
    input.metadata?.imageFormat ||
    hintedFormat,
  );
  const preloadEnabled = input.preload ?? true;
  return {
    preconnectOrigin: resolveTileOrigin(tileTemplate, unminedBaseUrl),
    preloadUrls:
      formatKnown && preloadEnabled
        ? buildMapTilePreloadUrls({ template: tileTemplate, view })
        : [],
    tileTemplate,
  };
}

function resolveTileOrigin(tileTemplate: string, unminedBaseUrl: string | null): string | null {
  const baseUrl = resolveUnminedBaseUrl(tileTemplate) ?? unminedBaseUrl;
  if (!baseUrl) {
    return null;
  }

  try {
    return new URL(baseUrl).origin;
  } catch {
    return null;
  }
}
