import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requireYctAdmin } from '../../../../../lib/admin-auth';
import { listPoiSubmissions } from '../../../../../lib/poi-submission-store';
import { isVisualRoadMarker } from '../../../../../lib/transit-line-visual-routing';
import { getTransitPoiMarkerModes } from '../../../../../lib/transit-station-mode';

export const dynamic = 'force-dynamic';

/** 独立于公开地图，只投影站点绑定所需字段；不读取远程底图、图片或投稿人资料。 */
export async function GET(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) return admin.response;

  const submissions = await listPoiSubmissions();
  const items = submissions.flatMap((poi) => {
    if (
      poi.status === 'archived' ||
      poi.status === 'rejected' ||
      getTransitPoiMarkerModes(poi).length === 0 ||
      isVisualRoadMarker({ ...poi, label: poi.title })
    ) {
      return [];
    }
    return [
      {
        id: `poi-${poi.id}`,
        label: poi.title,
        categoryId: poi.categoryId,
        iconFileName: poi.iconFileName,
        geometry: poi.geometry,
        parentMarkerId: poi.parentMarkerId,
        boundRegionMarkerIds: poi.boundRegionMarkerIds,
        status: poi.status,
      },
    ];
  });

  // 以实际数据为准，其他进程审核/发布或重启后也不依赖进程内版本号。
  const body = JSON.stringify({ items });
  const etag = `"${createHash('sha256').update(body).digest('base64url')}"`;
  const headers = { 'Cache-Control': 'private, no-store', ETag: etag };
  if (request.headers.get('if-none-match') === etag) {
    return new NextResponse(null, { status: 304, headers });
  }
  return new NextResponse(body, { headers: { ...headers, 'Content-Type': 'application/json' } });
}
