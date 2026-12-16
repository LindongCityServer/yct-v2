import { NextResponse } from 'next/server';
import type { AdministrativeArea } from '@yct/contracts';
import { createApiMeta } from '../../../../lib/api-meta';
import { listPublishedAdministrativeAreas } from '../../../../lib/administrative-area-store';

export const dynamic = 'force-dynamic';

export async function GET() {
  let items: AdministrativeArea[] = [];
  let message = '行政区划数据为空：请在后台行政区划管理中创建并发布数据。';
  let sourceStatus: 'ready' | 'unavailable' | 'not_configured' = 'not_configured';
  try {
    items = await listPublishedAdministrativeAreas();
    if (items.length > 0) {
      sourceStatus = 'ready';
      message = `已发布 ${items.length} 个行政区划。`;
    }
  } catch {
    sourceStatus = 'unavailable';
    message = '行政区划数据读取失败，请检查数据文件。';
  }

  return NextResponse.json({
    meta: createApiMeta(sourceStatus, message),
    items,
    fetchedAt: new Date().toISOString(),
  });
}
