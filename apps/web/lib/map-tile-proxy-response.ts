const transparentTileSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"></svg>';

/**
 * 正常瓦片：允许短缓存，并在上游抖动时用 stale-while-revalidate 兜住。
 */
export function createTileProxySuccessHeaders(
  contentType: string,
  upstreamHeaders?: Headers,
): Headers {
  const headers = new Headers({
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
    'Content-Type': contentType,
  });

  const etag = upstreamHeaders?.get('etag');
  if (etag) {
    headers.set('ETag', etag);
  }

  const lastModified = upstreamHeaders?.get('last-modified');
  if (lastModified) {
    headers.set('Last-Modified', lastModified);
  }

  return headers;
}

/**
 * 上游明确没有这张瓦片（404/204）：透明占位可以短缓存，避免每次请求都回源，
 * 但不能沿用正常瓦片的 5 分钟缓存，否则新生成的瓦片会晚 5 分钟才可见。
 */
export function createTileProxyEmptyResponse(reason: string): Response {
  return new Response(transparentTileSvg, {
    status: 200,
    headers: createFailureHeaders('image/svg+xml; charset=utf-8', reason, {
      'Cache-Control': 'public, max-age=60',
    }),
  });
}

/**
 * 上游故障、超时或返回非图片内容：不能伪装成 200 正常瓦片并缓存 5 分钟，
 * 否则故障期间用户会持续看到空白地图。返回 503 + no-store，让客户端自行重试或展示占位。
 */
export function createTileProxyUnavailableResponse(reason: string): Response {
  return new Response(transparentTileSvg, {
    status: 503,
    headers: createFailureHeaders('image/svg+xml; charset=utf-8', reason, {
      'Cache-Control': 'no-store',
      'Retry-After': '30',
    }),
  });
}

function createFailureHeaders(
  contentType: string,
  reason: string,
  extra: Record<string, string>,
): Headers {
  return new Headers({
    'Content-Type': contentType,
    'X-YCT-Tile-Empty': reason,
    ...extra,
  });
}
