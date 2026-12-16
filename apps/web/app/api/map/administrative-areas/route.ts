import { NextResponse } from 'next/server';
import { createApiMeta } from '../../../../lib/api-meta';
import { listPublishedAdministrativeAreas } from '../../../../lib/administrative-area-store';

export const dynamic = 'force-dynamic';

export async function GET() {
  const items = await listPublishedAdministrativeAreas();
  return NextResponse.json({
    meta: createApiMeta(
      items.length > 0 ? 'ready' : 'not_configured',
      items.length > 0
        ? `已发布 ${items.length} 个行政区划。`
        : '行政区划数据为空：请在后台行政区划管理中创建并发布数据。',
    ),
    items,
    fetchedAt: new Date().toISOString(),
  });
}
