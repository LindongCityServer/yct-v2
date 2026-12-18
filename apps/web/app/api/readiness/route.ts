import { NextResponse } from 'next/server';
import { collectReadinessReport } from '../../../lib/readiness';

export const dynamic = 'force-dynamic';

/**
 * 发布门禁端点：数据损坏、快照过期或内部任务停摆时返回 503 + ok:false。
 * /api/health 保持进程存活语义（恒 200），两者职责分开，避免把 liveness 当 readiness。
 */
export async function GET() {
  const report = await collectReadinessReport();
  return NextResponse.json(report, {
    status: report.ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}
