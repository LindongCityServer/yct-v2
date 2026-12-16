import { gzipSync } from 'node:zlib';

/**
 * 地图接口的 JSON 响应：显式缓存策略 + gzip 压缩。
 *
 * Next.js 默认不会压缩 Route Handler 的 JSON 响应，`/api/map/markers` 在真实数据下
 * 有 500KB 以上；这里按 `Accept-Encoding` 主动 gzip，并允许浏览器/CDN 短缓存。
 */

/** 标记快照：内容随运营数据缓慢变化，浏览器 1 分钟、CDN 5 分钟，过期先回旧值。 */
export const mapMarkerCacheControl = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';

/** POI 分类：变化更少，可以缓存更久。 */
export const mapPoiCategoryCacheControl =
  'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

/** 失败响应不缓存，避免源站恢复后仍返回错误。 */
export const unavailableCacheControl = 'no-store';

/** 小于该长度时压缩收益不足以抵消头部开销。 */
const compressionThresholdBytes = 1024;

export function createCachedJsonResponse(
  request: Pick<Request, 'headers'>,
  payload: unknown,
  options: { cacheControl: string; status?: number },
): Response {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': options.cacheControl,
    Vary: 'Accept-Encoding',
  });
  const status = options.status ?? 200;

  if (bytes.byteLength >= compressionThresholdBytes && acceptsGzip(request)) {
    headers.set('Content-Encoding', 'gzip');
    return new Response(gzipSync(bytes), { status, headers });
  }

  return new Response(bytes, { status, headers });
}

function acceptsGzip(request: Pick<Request, 'headers'>): boolean {
  return /\bgzip\b/iu.test(request.headers.get('accept-encoding') ?? '');
}
