import { NextResponse } from 'next/server';
import type { PublicMapSignageSnapshot } from '@yct/contracts';
import { createApiMeta } from '../../../../lib/api-meta';
import { getPublishedMapSignageSnapshot } from '../../../../lib/map-signage-workflow';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const snapshot = await getPublishedMapSignageSnapshot();
    return NextResponse.json({
      meta: createApiMeta('ready'),
      snapshot,
    } satisfies { meta: ReturnType<typeof createApiMeta>; snapshot: PublicMapSignageSnapshot });
  } catch {
    return NextResponse.json(
      {
        meta: createApiMeta('unavailable', '方向标志数据暂不可用。'),
        snapshot: {
          revision: 0,
          assets: [],
          placements: [],
          junctions: [],
        } satisfies PublicMapSignageSnapshot,
      },
      { status: 503 },
    );
  }
}
