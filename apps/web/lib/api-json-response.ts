import { gzip } from 'node:zlib';
import { promisify } from 'node:util';

/**
 * 地图接口的 JSON 响应：显式缓存策略 + gzip 压缩。
 *
 * Next.js 默认不会压缩 Route Handler 的 JSON 响应，`/api/map/markers` 在真实数据下
 * 有 500KB 以上；这里按 `Accept-Encoding` 主动异步 gzip，并允许浏览器/CDN 短缓存。
 */

/**
 * 标记快照：浏览器 1 分钟，过期后先返回旧值再后台刷新。
 *
 * 不设置 `s-maxage`：共享缓存沿用 `max-age`，因此运营发布最迟 1 分钟可见。
 * 如果后续要进一步提高 CDN 命中率（例如 `s-maxage=300`），需要产品确认
 * “发布延迟最多 5 分钟”是否可以接受。
 */
export const mapMarkerCacheControl = 'public, max-age=60, stale-while-revalidate=300';

/** POI 分类：同样保持 1 分钟可见，避免分类/颜色调整长时间滞后。 */
export const mapPoiCategoryCacheControl = 'public, max-age=60, stale-while-revalidate=300';

/** 失败响应不缓存，避免源站恢复后仍返回错误。 */
export const unavailableCacheControl = 'no-store';

/** 小于该长度时压缩收益不足以抵消头部开销。 */
const compressionThresholdBytes = 1024;

const gzipAsync = promisify(gzip);

export async function createCachedJsonResponse(
  request: Pick<Request, 'headers'>,
  payload: unknown,
  options: { cacheControl: string; status?: number },
): Promise<Response> {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': options.cacheControl,
    Vary: 'Accept-Encoding',
  });
  const status = options.status ?? 200;

  if (bytes.byteLength >= compressionThresholdBytes && acceptsGzip(request)) {
    // 异步压缩，避免 500KB 级 JSON 在事件循环里同步阻塞其他地图请求。
    const compressed = await gzipAsync(bytes);
    headers.set('Content-Encoding', 'gzip');
    return new Response(compressed, { status, headers });
  }

  return new Response(bytes, { status, headers });
}

/**
 * 按 RFC 9110 解析 `Accept-Encoding`：
 * - `gzip;q=0` 表示明确拒绝 gzip，即使同时存在 `*` 也不能压缩；
 * - 只写 `*` 时按通配符质量值决定；
 * - 未提供 `Accept-Encoding` 时保持身份编码。
 */
export function acceptsGzip(request: Pick<Request, 'headers'>): boolean {
  const header = request.headers.get('accept-encoding')?.trim().toLowerCase();
  if (!header) {
    return false;
  }

  let wildcardQuality: number | undefined;
  for (const entry of header.split(',')) {
    const [codingPart, ...parameters] = entry.split(';');
    const coding = codingPart?.trim();
    if (!coding) {
      continue;
    }
    const quality = readQuality(parameters);
    if (coding === 'gzip' || coding === 'x-gzip') {
      return quality > 0;
    }
    if (coding === '*') {
      wildcardQuality = quality;
    }
  }

  return (wildcardQuality ?? 0) > 0;
}

function readQuality(parameters: string[]): number {
  for (const parameter of parameters) {
    const [rawName, rawValue] = parameter.split('=');
    if (rawName?.trim() !== 'q') {
      continue;
    }
    const value = Number(rawValue);
    return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;
  }
  return 1;
}
