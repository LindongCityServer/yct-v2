import { NextResponse } from 'next/server';
import type { AdministrativeArea } from '@yct/contracts';
import { createApiMeta } from '../../../../lib/api-meta';
import {
  listPublishedAdministrativeAreas,
  readAdministrativeAreaStoreHealth,
} from '../../../../lib/administrative-area-store';

export const dynamic = 'force-dynamic';

export async function GET() {
  const health = await readAdministrativeAreaStoreHealth();
  // 与 /api/health 使用同一份健康判定：数据损坏返回 503，而不是 200 + 空数组。
  if (health.status === 'invalid') {
    return NextResponse.json(
      {
        meta: createApiMeta('unavailable', health.message),
        items: [],
        fetchedAt: new Date().toISOString(),
      },
      { status: 503 },
    );
  }

  if (health.status === 'missing' || health.status === 'empty') {
    return NextResponse.json({
      meta: createApiMeta('not_configured', health.message),
      items: [],
      fetchedAt: new Date().toISOString(),
    });
  }

  let items: AdministrativeArea[];
  try {
    items = await listPublishedAdministrativeAreas();
  } catch {
    return NextResponse.json(
      {
        meta: createApiMeta('unavailable', '行政区划数据读取失败。'),
        items: [],
        fetchedAt: new Date().toISOString(),
      },
      { status: 503 },
    );
  }

  return NextResponse.json({
    meta: createApiMeta('ready', `已发布 ${items.length} 个行政区划。`),
    items,
    fetchedAt: new Date().toISOString(),
  });
}
