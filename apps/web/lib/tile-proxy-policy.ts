/**
 * 瓦片代理的缓存、内容类型与坐标边界策略。
 *
 * 抽成纯函数便于 `scripts/checks/verify-map-tile-formats.ts` 直接覆盖，
 * 避免策略只存在于 Route Handler 里、没法在无 Next 运行时的情况下回归。
 */

/** 允许下发的瓦片图片类型；`image/svg+xml` 之类一律回退透明占位。 */
export const allowedTileContentTypes = ['image/png', 'image/jpeg', 'image/webp'] as const;

export type AllowedTileContentType = (typeof allowedTileContentTypes)[number];

/** 正常瓦片：浏览器 5 分钟，CDN/边缘 1 小时，过期后先回旧瓦片再后台刷新。 */
export const tileCacheControl = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

/** 缺图占位与错误体不缓存，避免源站恢复后仍显示空白瓦片。 */
export const emptyTileCacheControl = 'no-store';

/**
 * uNmINeD 瓦片坐标不是 Web Mercator 的 `0..2^z-1`：
 * 世界坐标与 world zoom 都允许负数（当前静态站 zoom 范围为 -8..3）。
 * 因此这里不按 slippy 规则拒绝负数，只限制量级，防止构造超大/超深请求放大回源。
 */
export const maxTileZoomMagnitude = 19;
export const maxTileCoordinateMagnitude = 10_000_000;

/** 1×1 透明 PNG：缺图时返回它，避免同源下发 SVG。 */
export const transparentTilePng = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
);

export function normalizeTileContentType(
  value: string | null | undefined,
): AllowedTileContentType | null {
  const mime = value?.split(';', 1)[0]?.trim().toLowerCase();
  return allowedTileContentTypes.find((allowed) => allowed === mime) ?? null;
}

export function isTileZoomWithinBounds(value: string): boolean {
  const zoom = Number(value);
  return Number.isSafeInteger(zoom) && Math.abs(zoom) <= maxTileZoomMagnitude;
}

export function isTileCoordinateWithinBounds(value: string): boolean {
  const coordinate = Number(value);
  return Number.isSafeInteger(coordinate) && Math.abs(coordinate) <= maxTileCoordinateMagnitude;
}

export function createTileResponseHeaders(input: {
  contentType: string;
  cacheControl?: string;
  etag?: string | null;
  lastModified?: string | null;
  emptyReason?: string;
}): Headers {
  const headers = new Headers({
    'Cache-Control': input.cacheControl ?? tileCacheControl,
    'Content-Type': input.contentType,
    // 同源下发上游内容时必须禁止浏览器嗅探，避免把非图片字节当脚本执行。
    'X-Content-Type-Options': 'nosniff',
  });

  if (input.etag) {
    headers.set('ETag', input.etag);
  }

  if (input.lastModified) {
    headers.set('Last-Modified', input.lastModified);
  }

  if (input.emptyReason) {
    headers.set('X-YCT-Tile-Empty', input.emptyReason);
  }

  return headers;
}
