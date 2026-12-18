import { readLatestInternalTaskRun } from './internal-task-run-store';
import { readRuntimeConfig } from './runtime-config';

/** 内部任务健康：调度停摆或缺少令牌时，地图快照会静默停更。 */
export interface InternalTaskHealth {
  status: 'ready' | 'not_configured' | 'never_run' | 'stale';
  tokenConfigured: boolean;
  origin: string;
  lastRunAt?: string;
  lastRunStatus?: 'ok' | 'warning';
  ageSeconds?: number;
  maxAgeSeconds: number;
  message: string;
}

export async function readInternalTaskHealth(now = Date.now()): Promise<InternalTaskHealth> {
  const config = readRuntimeConfig();
  const maxAgeSeconds = config.internalTaskMaxAgeSeconds;
  const latest = await readLatestInternalTaskRun().catch(() => undefined);
  const lastRunAt = latest?.processedAt;
  const ageSeconds = lastRunAt ? calculateAgeSeconds(lastRunAt, now) : undefined;
  const base = {
    tokenConfigured: Boolean(config.internalTaskToken),
    origin: config.internalTaskOrigin,
    lastRunAt,
    lastRunStatus: latest?.status,
    ageSeconds,
    maxAgeSeconds,
  };

  if (!base.tokenConfigured) {
    return {
      ...base,
      status: 'not_configured',
      message:
        '未配置 YCT_INTERNAL_TASK_TOKEN：统一任务入口与地图标记快照刷新无法被计划任务自动触发。',
    };
  }

  if (!latest) {
    return {
      ...base,
      status: 'never_run',
      message: '尚无内部任务执行记录：请确认计划任务已按周期调用 /api/internal/tasks/run。',
    };
  }

  if (ageSeconds === undefined || ageSeconds > maxAgeSeconds) {
    return {
      ...base,
      status: 'stale',
      message: `最近一次内部任务执行于 ${latest.processedAt}，已超过 ${maxAgeSeconds} 秒未再次执行。`,
    };
  }

  return {
    ...base,
    status: 'ready',
    message: `内部任务最近一次执行于 ${latest.processedAt}。`,
  };
}

function calculateAgeSeconds(timestamp: string, now: number): number | undefined {
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? Math.max(0, Math.round((now - parsed) / 1000)) : undefined;
}
