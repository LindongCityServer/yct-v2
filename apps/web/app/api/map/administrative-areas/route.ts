import { NextResponse } from 'next/server';
import { createApiMeta } from '../../../../lib/api-meta';
import { readAdministrativeAreaStoreState } from '../../../../lib/administrative-area-store';

export const dynamic = 'force-dynamic';

export async function GET() {
  // 一次读取同时拿到健康状态和条目，避免两次读文件出现 health=ready 但列表为空。
  const { health, areas } = await readAdministrativeAreaStoreState();
  // 与 /api/health 使用同一份健康判定：数据损坏返回 503，而不是 200 + 空数组。
  if (health.status === 'invalid') {
    return NextResponse.json(
      {
        meta: createApiMeta('unavailable', health.message),
        dataStatus: health.status,
        items: [],
        fetchedAt: new Date().toISOString(),
      },
      { status: 503 },
    );
  }

  if (health.status === 'missing' || health.status === 'empty') {
    return NextResponse.json({
      meta: createApiMeta('not_configured', health.message),
      dataStatus: health.status,
      items: [],
      fetchedAt: new Date().toISOString(),
    });
  }

  const items = areas.filter((area) => area.status === 'published');
  return NextResponse.json({
    meta: createApiMeta('ready', `已发布 ${items.length} 个行政区划。`),
    dataStatus: health.status,
    items,
    fetchedAt: new Date().toISOString(),
  });
}
