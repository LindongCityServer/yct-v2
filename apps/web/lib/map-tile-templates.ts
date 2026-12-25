import { appPath } from './app-paths';
import type { TileProviderDescriptor, TileZoomRange } from '@yct/contracts';

export type MapTileProxySource = 'fresh-http' | 'safe-https-static' | 'unmined-static';

export interface MapTileTemplateSelection {
  freshTileTemplate: string | null;
  tileTemplate: string | null;
  /** 两层瓦片共同支持的缩放层级；两层不同源时取交集，交集为空则不做限制。 */
  tileZoomRange?: TileZoomRange | null;
}

export function selectMapTileTemplates(
  providers: TileProviderDescriptor[],
): MapTileTemplateSelection {
  const fallbackProvider =
    providers.find((provider) => provider.sourceKind === 'safe-https-static') ??
    providers.find((provider) => provider.id === 'lindong-unmined-static');
  const freshProvider = providers.find(
    (provider) =>
      provider.sourceKind === 'fresh-http' ||
      provider.sourceKind === 'proxied' ||
      provider.id === 'lindong-fresh-http',
  );

  return {
    freshTileTemplate: freshProvider?.tileTemplate ?? null,
    tileTemplate: fallbackProvider?.tileTemplate ?? null,
    tileZoomRange: intersectTileZoomRange(fallbackProvider, freshProvider),
  };
}

function intersectTileZoomRange(
  fallbackProvider: TileProviderDescriptor | undefined,
  freshProvider: TileProviderDescriptor | undefined,
): TileZoomRange | null {
  const fallbackRange = fallbackProvider?.zoomRange;
  const freshRange = freshProvider?.zoomRange;
  if (!fallbackRange || !freshRange) {
    return null;
  }

  const minZoom = Math.max(fallbackRange.minZoom, freshRange.minZoom);
  const maxZoom = Math.min(fallbackRange.maxZoom, freshRange.maxZoom);
  return minZoom <= maxZoom ? { maxZoom, minZoom } : null;
}

/** uNmINeD 实际会导出的瓦片格式；`unmined.map.properties.js` 的 `imageFormat` 只会有这三种。 */
export type UnminedTileImageFormat = 'jpeg' | 'png' | 'webp';

export const defaultUnminedTileImageFormat: UnminedTileImageFormat = 'jpeg';

/**
 * 规范化配置或 uNmINeD 属性里的图片格式。
 * `jpg` 视作 `jpeg`；其余无法识别的值返回 null，由调用方决定回退。
 */
export function normalizeUnminedTileImageFormat(
  value: string | null | undefined,
): UnminedTileImageFormat | null {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  const candidate = normalized === 'jpg' ? 'jpeg' : normalized;
  return isUnminedTileImageFormat(candidate) ? candidate : null;
}

function isUnminedTileImageFormat(value: string): value is UnminedTileImageFormat {
  return value === 'jpeg' || value === 'png' || value === 'webp';
}

/**
 * uNmINeD 静态瓦片模板。
 *
 * 格式必须跟随站点自己的 `imageFormat`：站点改成 webp 导出后，
 * 写死 `.jpeg` 会让整层瓦片 404，表现为地图全空。默认仍是 jpeg，
 * 让未配置、且读不到 properties 的环境保持既有行为。
 */
export function buildUnminedTileTemplate(baseUrl: string, imageFormat?: string | null): string {
  const normalizedBaseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const format = normalizeUnminedTileImageFormat(imageFormat) ?? defaultUnminedTileImageFormat;
  return `${normalizedBaseUrl}tiles/zoom.{z}/{xd}/{yd}/tile.{x}.{y}.${format}`;
}

/** 从 uNmINeD 模板反推静态站根地址，用于回读同一个站点的 properties。 */
export function resolveUnminedBaseUrl(tileTemplate: string): string | null {
  const index = tileTemplate.indexOf('tiles/');
  return index > 0 ? tileTemplate.slice(0, index) : null;
}

/** Follow an upstream uNmINeD imageFormat declaration when a configured template has an image suffix. */
export function withUnminedTileImageFormat(
  template: string,
  imageFormat: string | null | undefined,
): string {
  const format = normalizeUnminedTileImageFormat(imageFormat);
  if (!format) return template;
  return template.replace(/\.(?:jpe?g|png|webp)(?=([?#]|$))/i, `.${format}`);
}

export function buildMapTileProxyTemplate(source: MapTileProxySource): string {
  return appPath(`/api/map/tile-proxy?source=${source}&z={z}&x={x}&y={y}&xd={xd}&yd={yd}`);
}

export function fillMapTileTemplate(
  template: string,
  values: { z: string; x: string; y: string; xd: string; yd: string },
): string {
  return template
    .replaceAll('{z}', values.z)
    .replaceAll('{xd}', values.xd)
    .replaceAll('{yd}', values.yd)
    .replaceAll('{x}', values.x)
    .replaceAll('{y}', values.y);
}
