import { NextResponse } from 'next/server';
import { isPublishedPublicPoiSubmissionImage } from '../../../../../lib/poi-submission-image-access';
import { readPoiSubmissionImageFile } from '../../../../../lib/poi-submission-image-store';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: Readonly<{ params: Promise<{ imageId: string }> }>,
) {
  const { imageId } = await params;
  const fileName = decodeSegment(imageId);

  try {
    const image = await readPoiSubmissionImageFile(fileName);
    if (!(await isPublishedPublicPoiSubmissionImage(fileName))) {
      return notFoundResponse();
    }

    return new NextResponse(toArrayBuffer(image.bytes), {
      headers: {
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Type': image.mimeType,
      },
    });
  } catch {
    return notFoundResponse();
  }
}

function notFoundResponse(): NextResponse {
  return NextResponse.json(
    {
      error: 'poi_submission_image_not_found',
      message: 'POI 投稿图片不存在。',
    },
    {
      status: 404,
      headers: {
        // 该路由按图片扩展名会被 proxy 的静态资源规则跳过全局 no-store，必须自行声明。
        'Cache-Control': 'no-store',
      },
    },
  );
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  return body;
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
