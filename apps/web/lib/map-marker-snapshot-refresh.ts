import type { ApiMeta, MapMarkerSnapshot } from '@yct/contracts';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { appPath } from './app-paths';
import { writePublicMapMarkerSnapshot } from './map-marker-public-snapshot-store';
import { readRuntimeConfig } from './runtime-config';

/** 生产实测地图源单次约 46s；留 2.5 倍余量，且该任务已异步，不再阻塞关键任务。 */
export const publicMapMarkerSnapshotRefreshTimeoutMs = 120_000;

export interface PublicMapMarkerSnapshotRefreshResult {
  status: 'refreshed' | 'skipped' | 'failed';
  checkedAt: string;
  markerCount: number;
  url: string;
  message: string;
}

interface MarkerSnapshotResponseBody {
  meta?: ApiMeta;
  snapshot?: MapMarkerSnapshot;
  iconBaseUrl?: string;
}

export interface PublicMapMarkerSnapshotRefreshStatus {
  status: 'success' | 'failed';
  checkedAt: string;
  completedAt: string;
  durationMs: number;
  markerCount: number;
  message: string;
}

export interface PublicMapMarkerSnapshotRefreshTrigger {
  status: 'scheduled' | 'skipped';
  checkedAt: string;
  message: string;
  timeoutMs: number;
  lastRefresh?: PublicMapMarkerSnapshotRefreshStatus;
}

let refreshInFlight = false;

/**
 * 只调度、不等待刷新完成。
 *
 * 地图源可能耗时数十秒，不能让内部任务 runner 的关键任务（事件、通知、票务）
 * 跟着阻塞；结果写入单独的状态文件，由 /api/health 与任务 summary 暴露失败。
 */
export async function triggerPublicMapMarkerSnapshotRefresh(
  timeoutMs = publicMapMarkerSnapshotRefreshTimeoutMs,
): Promise<PublicMapMarkerSnapshotRefreshTrigger> {
  const checkedAt = new Date().toISOString();
  if (refreshInFlight) {
    return {
      status: 'skipped',
      checkedAt,
      message: '地图标记快照刷新仍在进行中。',
      timeoutMs,
      lastRefresh: await readRefreshStatus(),
    };
  }

  refreshInFlight = true;
  const lastRefresh = await readRefreshStatus();
  const startedAt = Date.now();
  void refreshPublicMapMarkerSnapshotFromApi({ timeoutMs })
    .then((result) => {
      console.log('[map-marker-snapshot]', JSON.stringify(result));
      return writeRefreshStatus({
        status: result.status === 'refreshed' ? 'success' : 'failed',
        checkedAt,
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        markerCount: result.markerCount,
        message: result.message,
      });
    })
    .catch(async (error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[map-marker-snapshot]', JSON.stringify({ message }));
      await writeRefreshStatus({
        status: 'failed',
        checkedAt,
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        markerCount: 0,
        message,
      });
    })
    .finally(() => {
      refreshInFlight = false;
    });

  return {
    status: 'scheduled',
    checkedAt,
    message: '已调度后台刷新地图标记快照。',
    timeoutMs,
    lastRefresh,
  };
}

export async function readRefreshStatus(): Promise<
  PublicMapMarkerSnapshotRefreshStatus | undefined
> {
  try {
    const source = await readFile(resolveRefreshStatusPath(), 'utf8');
    const parsed = JSON.parse(source) as Partial<PublicMapMarkerSnapshotRefreshStatus>;
    if (
      (parsed.status === 'success' || parsed.status === 'failed') &&
      typeof parsed.checkedAt === 'string' &&
      typeof parsed.completedAt === 'string' &&
      typeof parsed.message === 'string' &&
      typeof parsed.durationMs === 'number' &&
      typeof parsed.markerCount === 'number'
    ) {
      return parsed as PublicMapMarkerSnapshotRefreshStatus;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function writeRefreshStatus(status: PublicMapMarkerSnapshotRefreshStatus): Promise<void> {
  try {
    const storePath = resolveRefreshStatusPath();
    await mkdir(path.dirname(storePath), { recursive: true });
    const temporaryPath = `${storePath}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(status)}\n`, 'utf8');
    await rename(temporaryPath, storePath);
  } catch (error) {
    console.error(
      '[map-marker-snapshot] 写入刷新状态失败',
      JSON.stringify({ message: error instanceof Error ? error.message : String(error) }),
    );
  }
}

function resolveRefreshStatusPath(): string {
  const configured = readRuntimeConfig().mapMarkerPublicSnapshotStorePath;
  const snapshotPath = path.isAbsolute(configured)
    ? configured
    : path.join(/* turbopackIgnore: true */ process.cwd(), configured);
  return path.join(path.dirname(snapshotPath), 'map-marker-snapshot-refresh-status.json');
}

/**
 * 通过公开 GET 接口生成一份最新快照并持久化。
 *
 * 公开 `/api/map/markers` 本身保持只读；快照刷新由内部定时任务调用这里完成，
 * 避免读接口在并发请求下反复写文件。
 */
export async function refreshPublicMapMarkerSnapshotFromApi(
  deps: {
    fetchImpl?: typeof fetch;
    writeImpl?: (input: {
      meta: ApiMeta;
      snapshot: MapMarkerSnapshot;
      iconBaseUrl: string;
    }) => Promise<unknown>;
    url?: string;
    timeoutMs?: number;
  } = {},
): Promise<PublicMapMarkerSnapshotRefreshResult> {
  const checkedAt = new Date().toISOString();
  let url = deps.url ?? '';

  try {
    const config = readRuntimeConfig();
    // 内部任务走本机 Origin，不依赖公网域名；默认端口与生产 3300 一致，可用 PORT 覆盖。
    url = deps.url ?? new URL(appPath('/api/map/markers'), config.internalTaskOrigin).toString();
    const response = await (deps.fetchImpl ?? fetch)(url, {
      cache: 'no-store',
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(deps.timeoutMs ?? publicMapMarkerSnapshotRefreshTimeoutMs),
    });
    if (!response.ok) {
      return {
        status: 'failed',
        checkedAt,
        markerCount: 0,
        url,
        message: `地图标记接口返回 ${response.status}，保留上一份快照。`,
      };
    }

    const body = (await response.json()) as MarkerSnapshotResponseBody;
    if (!isValidSnapshotBody(body)) {
      return {
        status: 'failed',
        checkedAt,
        markerCount: 0,
        url,
        message: '地图标记接口返回结构不完整，保留上一份快照。',
      };
    }

    await (deps.writeImpl ?? writePublicMapMarkerSnapshot)({
      meta: body.meta,
      snapshot: body.snapshot,
      iconBaseUrl: body.iconBaseUrl,
    });
    return {
      status: 'refreshed',
      checkedAt,
      markerCount: body.snapshot.markers.length,
      url,
      message: `已刷新地图标记快照，共 ${body.snapshot.markers.length} 个标记。`,
    };
  } catch (error) {
    return {
      status: 'failed',
      checkedAt,
      markerCount: 0,
      url,
      message: `地图标记快照刷新失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function isValidSnapshotBody(
  body: MarkerSnapshotResponseBody,
): body is Required<MarkerSnapshotResponseBody> {
  return Boolean(
    body &&
    body.meta &&
    typeof body.meta.sourceStatus === 'string' &&
    body.snapshot &&
    typeof body.snapshot.fetchedAt === 'string' &&
    Array.isArray(body.snapshot.markers) &&
    typeof body.iconBaseUrl === 'string',
  );
}
