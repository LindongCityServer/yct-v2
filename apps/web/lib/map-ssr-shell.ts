import {
  buildMapTilePreloadUrls,
  mapTileDefaultView,
  type MapTileView,
} from './map-tile-coordinates';
import {
  buildUnminedTileTemplate,
  normalizeUnminedTileImageFormat,
  resolveUnminedBaseUrl,
} from './map-tile-templates';
import { pickUnminedTileImageFormat, type UnminedMapMetadata } from './unmined-map-metadata';

export interface MapSsrTilePlanInput {
  configuredFormat: string | null | undefined;
  explicitStaticTemplate: string | null | undefined;
  metadata: UnminedMapMetadata | null;
  unminedMapBaseUrl: string | null | undefined;
  view?: MapTileView;
}

export interface MapSsrTilePlan {
  /** 瓦片源 origin，用于 preconnect / dns-prefetch；模板为同源相对路径时为 null。 */
  preconnectOrigin: string | null;
  /** 3×3 preload；只有瓦片格式已知时才生成，避免冷启动阶段制造 9 个 404。 */
  preloadUrls: string[];
  tileTemplate: string | null;
}

/**
 * 计算 `/map` 的 SSR 瓦片计划，全部为同步纯函数：
 *
 * - 模板只来自运行时配置与内存 peek，不读取任何接口；
 * - 格式来源优先级：显式模板 > `YCT_UNMINED_TILE_FORMAT` > 预热快照 > 默认 jpeg；
 * - 格式未知（进程刚启动且未配置格式）时只输出 preconnect，等预热完成后的下一次请求再出 9 张 preload。
 */
export function buildMapSsrTilePlan(input: MapSsrTilePlanInput): MapSsrTilePlan {
  const view = input.view ?? mapTileDefaultView;
  const explicitTemplate = input.explicitStaticTemplate?.trim() || null;
  const unminedBaseUrl = input.unminedMapBaseUrl?.trim() || null;
  const tileTemplate =
    explicitTemplate ??
    (unminedBaseUrl
      ? buildUnminedTileTemplate(
          unminedBaseUrl,
          pickUnminedTileImageFormat(input.configuredFormat, input.metadata),
        )
      : null);
  if (!tileTemplate) {
    return { preconnectOrigin: null, preloadUrls: [], tileTemplate: null };
  }

  const formatKnown = Boolean(
    explicitTemplate ||
    normalizeUnminedTileImageFormat(input.configuredFormat) ||
    input.metadata?.imageFormat,
  );
  return {
    preconnectOrigin: resolveTileOrigin(tileTemplate, unminedBaseUrl),
    preloadUrls: formatKnown ? buildMapTilePreloadUrls({ template: tileTemplate, view }) : [],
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
