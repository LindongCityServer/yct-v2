import { NextRequest, NextResponse } from 'next/server';
import { resolveMapSignageImageAccess } from '../../../../../lib/map-signage-image-access';
import { readPoiSubmissionImageFile } from '../../../../../lib/poi-submission-image-store';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: Readonly<{ params: Promise<{ imageId: string }> }>,
) {
  const fileName = decodeURIComponent((await params).imageId);
  const access = await resolveMapSignageImageAccess(request, fileName);
  if (access === 'denied') return notFound();
  try {
    const image = await readPoiSubmissionImageFile(fileName);
    return new NextResponse(toArrayBuffer(image.bytes), {
      headers: {
        'Content-Type': image.mimeType,
        'Cache-Control':
          access === 'admin' ? 'private, no-store' : 'public, max-age=31536000, immutable',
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
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  return body;
}
