import { readAdministrativeAreaStoreHealth } from './administrative-area-store';
import { readInternalTaskHealth } from './internal-task-health';
import { readMapMarkerSnapshotHealth } from './map-marker-snapshot-health';
import { readTransitDataStoreHealth } from './transit-data-store';

export interface ReadinessCheck {
  ok: boolean;
  status: string;
  message: string;
}

export interface ReadinessReport {
  ok: boolean;
  checkedAt: string;
  checks: {
    transitData: ReadinessCheck;
    administrativeAreas: ReadinessCheck;
    mapMarkerSnapshot: ReadinessCheck;
    internalTask: ReadinessCheck;
  };
}

/**
 * 发布门禁：/api/health 只表示进程存活，这里给出可判定的 ok:false。
 * 交通数据是地图与线路概览的权威来源，必须 ready；
 * 行政区划属于可选图层，损坏（invalid）才阻断，缺失/草稿不阻断；
 * 快照过期与内部任务停摆都会让地图长期显示旧数据，同样阻断。
 */
export async function collectReadinessReport(now = Date.now()): Promise<ReadinessReport> {
  const [transitData, administrativeAreas, mapMarkerSnapshot, internalTask] = await Promise.all([
    readTransitDataStoreHealth(),
    readAdministrativeAreaStoreHealth(),
    readMapMarkerSnapshotHealth(now),
    readInternalTaskHealth(now),
  ]);

  const checks: ReadinessReport['checks'] = {
    transitData: {
      ok: transitData.status === 'ready',
      status: transitData.status,
      message: transitData.message,
    },
    administrativeAreas: {
      ok: administrativeAreas.status !== 'invalid',
      status: administrativeAreas.status,
      message: administrativeAreas.message,
    },
    mapMarkerSnapshot: {
      ok: mapMarkerSnapshot.status === 'ready',
      status: mapMarkerSnapshot.status,
      message:
        mapMarkerSnapshot.lastRefresh?.status === 'failed'
          ? mapMarkerSnapshot.lastRefresh.message
          : `地图标记快照状态：${mapMarkerSnapshot.status}。`,
    },
    internalTask: {
      ok: internalTask.status === 'ready',
      status: internalTask.status,
      message: internalTask.message,
    },
  };

  return {
    ok: Object.values(checks).every((check) => check.ok),
    checkedAt: new Date(now).toISOString(),
    checks,
  };
}

/** 启动自检：令牌缺失、数据损坏或调度停摆时在服务端日志里给出可检索告警。 */
export async function runStartupReadinessSelfCheck(): Promise<void> {
  try {
    const report = await collectReadinessReport();
    if (report.ok) {
      console.log(
        '[startup-self-check] 就绪自检通过',
        JSON.stringify({ checkedAt: report.checkedAt }),
      );
      return;
    }

    const failed = Object.entries(report.checks)
      .filter(([, check]) => !check.ok)
      .map(([name, check]) => `${name}=${check.status}`);
    console.warn(
      '[startup-self-check] 就绪自检未通过',
      JSON.stringify({ checkedAt: report.checkedAt, failed }),
    );
  } catch (error) {
    console.error(
      '[startup-self-check] 自检异常',
      JSON.stringify({ message: error instanceof Error ? error.message : String(error) }),
    );
  }
}
