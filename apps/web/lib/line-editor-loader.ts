import type {
  MapMarkerSnapshot,
  MapSpatialProfile,
  TileProviderDescriptor,
  TransitDataRevision,
  TransitStationDetailSnapshot,
} from '@yct/contracts';
import { appPath } from './app-paths';
import { selectMapTileTemplates } from './map-tile-templates';

const datasets = '/api/admin/transit/datasets';

/** 超时包括 JSON 读取；切换线路或离开工作台时同步取消在途请求。 */
async function read<T>(path: string, signal: AbortSignal, timeoutMs = 15_000): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, timeoutMs);
  try {
    const response = await fetch(appPath(path), { cache: 'no-store', signal: controller.signal });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new Error(error?.message || `请求失败（${response.status}）。`);
    }
    return await response.json();
  } catch (error) {
    if (controller.signal.aborted && !signal.aborted) throw new Error('读取超时，请重试。');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

export async function loadLineRevision(revisionId: string, signal: AbortSignal) {
  const { revision } = await read<{ revision?: TransitDataRevision }>(
    `${datasets}?editorRevisionId=${encodeURIComponent(revisionId)}`,
    signal,
  );
  if (!revision || revision.revisionId !== revisionId) throw new Error('交通数据版本读取失败。');
  return revision;
}

export async function loadLineMarkers(signal: AbortSignal) {
  const data = await read<{
    snapshot?: MapMarkerSnapshot;
    iconBaseUrl?: string;
    partial?: boolean;
  }>('/api/map/markers?view=editor', signal);
  // 降级快照缺少外部道路和可绑定站点，不能据此解除绑定或计算沿路走向。
  if (data.partial || !Array.isArray(data.snapshot?.markers)) throw new Error('地图标记不完整。');
  return { markers: data.snapshot.markers, iconBaseUrl: data.iconBaseUrl ?? '' };
}

export async function loadLineProfile(signal: AbortSignal) {
  const { profile } = await read<{ profile?: MapSpatialProfile }>(
    '/api/map/spatial-profile',
    signal,
  );
  if (
    !profile?.worldId ||
    !Number.isFinite(profile.defaultY) ||
    !Number.isFinite(profile.verticalTolerance) ||
    !Number.isFinite(profile.roadTiming?.junctionSnapTolerance)
  ) {
    throw new Error('空间配置不完整。');
  }
  return profile;
}

export async function loadLineTiles(signal: AbortSignal) {
  const { items } = await read<{ items?: TileProviderDescriptor[] }>(
    '/api/map/tile-providers',
    signal,
  );
  const templates = selectMapTileTemplates(items ?? []);
  if (!templates.tileTemplate && !templates.freshTileTemplate) throw new Error('暂无可用底图。');
  return templates;
}

export async function loadLegacyStationDetails(signal: AbortSignal) {
  const { items } = await read<{ items: TransitStationDetailSnapshot[] }>(
    `${datasets}?editorLegacyDetails=1`,
    signal,
    20_000,
  );
  if (!Array.isArray(items)) throw new Error('旧站设施读取失败。');
  return items;
}
