import { UnminedCustomMarkerProvider } from '@yct/adapters';
import type { MapMarkerSnapshot } from '@yct/contracts';
import { createTimedCache } from './server-cache';
import { readRuntimeConfig } from './runtime-config';

/**
 * uNmINeD 静态标记快照的进程内共享缓存。
 *
 * `/api/map/markers` 与 `/api/map/poi-categories` 都需要同一份 `custom.markers.js`：
 * 以前两个模块各建一个缓存，冷启动时会并行回源两次，POI 分类因此要等 8s 以上。
 * 共用同一个 cache key 后，`createTimedCache` 会把并发请求合并成一次上游请求。
 */
const staticMarkerSnapshotCache = createTimedCache<MapMarkerSnapshot>(60 * 1000);

export function readStaticMapMarkerSnapshot(): Promise<MapMarkerSnapshot> {
  const config = readRuntimeConfig();
  const provider = new UnminedCustomMarkerProvider({
    id: 'unmined-custom-markers',
    name: 'uNmINeD 静态标记',
    baseUrl: config.unminedMapBaseUrl,
    fetchTimeoutMs: config.markerBdslmTimeoutMs,
  });

  return staticMarkerSnapshotCache.read(
    [provider.id, config.unminedMapBaseUrl, config.markerBdslmTimeoutMs].join('|'),
    () => provider.fetchMarkers('default'),
  );
}
