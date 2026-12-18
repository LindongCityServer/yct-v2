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
  const lastRefreshRaw = await readRefreshStatus();
  const lastRefresh = lastRefreshRaw
    ? { ...lastRefreshRaw, message: redactLocalPaths(lastRefreshRaw.message) }
    : undefined;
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

/** 健康接口是公开的：把错误里的部署绝对路径替换掉，只保留可诊断的错误语义。 */
function redactLocalPaths(message: string): string {
  return message
    .replace(/^(?:ENOENT|EACCES|EPERM|ENOTDIR|EISDIR):\s*/u, '')
    .replace(/[A-Za-z]:\\[^\s'"]+/gu, '[path]')
    .replace(/\/(?:[^\s'"/]+\/)+[^\s'"]+/gu, '[path]');
}
