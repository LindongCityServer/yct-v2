import { NextRequest, NextResponse } from 'next/server';
import { resolveMapSignageImageAccess } from '../../../../../lib/map-signage-image-access';
import { readMapSignageImageFile } from '../../../../../lib/map-signage-image-store';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: Readonly<{ params: Promise<{ imageId: string }> }>,
) {
  try {
    const { imageId } = await params;
    const asset = await resolveMapSignageImageAccess(request, imageId);
    if (!asset) return notFound();
    const image = await readMapSignageImageFile(asset);
    return new NextResponse(new Uint8Array(image.bytes), {
      headers: {
        'Content-Type': image.mimeType,
        // 内容固定但发布权限可撤销，浏览器及代理都不能绕过下一次鉴权。
        'Cache-Control': 'private, no-store',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return notFound();
  }
}

function notFound() {
  return NextResponse.json(
    { error: 'map_signage_image_not_found' },
    { status: 404, headers: { 'Cache-Control': 'no-store' } },
  );
}
