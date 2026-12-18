import type { NextResponse } from 'next/server';

export function markResponseNoStore<TResponse extends NextResponse>(response: TResponse): TResponse {
  response.headers.set('Cache-Control', 'no-store, no-cache, max-age=0, must-revalidate');
  response.headers.set('Pragma', 'no-cache');
  response.headers.set('Expires', '0');
  return response;
}

/**
 * 公开只读接口的共享缓存：允许 CDN 与浏览器短暂复用，过期后由后台静默刷新。
 * 仅用于不含个人化数据的响应；代理层对这批路径不再强制 no-store。
 * `s-maxage` 与 `max-age` 取同一秒数：反代/CDN 命中时按共享缓存 TTL 生效，
 * 避免只写 `max-age` 时上游 CDN 退回默认策略。
 */
export function markResponsePubliclyCacheable<TResponse extends NextResponse>(
  response: TResponse,
  maxAgeSeconds: number,
): TResponse {
  response.headers.set(
    'Cache-Control',
    `public, max-age=${maxAgeSeconds}, s-maxage=${maxAgeSeconds}, stale-while-revalidate=${maxAgeSeconds * 10}`,
  );
  return response;
}
