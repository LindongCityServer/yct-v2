import { readPublicMapMarkerSnapshot } from './map-marker-public-snapshot-store';
import {
  readRefreshStatus,
  type PublicMapMarkerSnapshotRefreshStatus,
} from './map-marker-snapshot-refresh';

/** 地图快照超过该时长未刷新即视为过期，供监控告警。 */
export const mapMarkerSnapshotStaleAfterSeconds = 2 * 60 * 60;

export interface MapMarkerSnapshotHealth {
  status: 'ready' | 'stale' | 'missing';
  refreshedAt?: string;
  ageSeconds?: number;
  markerCount: number;
  lastRefresh?: PublicMapMarkerSnapshotRefreshStatus;
}

/** 快照新鲜度只读检查：不触发刷新，也不返回任何文件路径。 */
export async function readMapMarkerSnapshotHealth(
  now = Date.now(),
): Promise<MapMarkerSnapshotHealth> {
  const lastRefresh = await readRefreshStatus();
  const record = await readPublicMapMarkerSnapshot().catch(() => undefined);
  if (!record) {
    return {
      status: 'missing',
      refreshedAt: undefined,
      ageSeconds: undefined,
      markerCount: 0,
      lastRefresh,
    };
  }

  const refreshedAtMs = Date.parse(record.refreshedAt);
  const ageSeconds = Number.isFinite(refreshedAtMs)
    ? Math.max(0, Math.round((now - refreshedAtMs) / 1000))
    : undefined;
  return {
    status:
      ageSeconds === undefined || ageSeconds > mapMarkerSnapshotStaleAfterSeconds
        ? 'stale'
        : 'ready',
    refreshedAt: record.refreshedAt,
    ageSeconds,
    markerCount: record.snapshot.markers.length,
    lastRefresh,
  };
}
