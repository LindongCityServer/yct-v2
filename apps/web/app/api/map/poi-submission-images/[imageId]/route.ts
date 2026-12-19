import { NextRequest, NextResponse } from 'next/server';
import { resolvePoiSubmissionImageAccess } from '../../../../../lib/poi-submission-image-access';
import { readPoiSubmissionImageFile } from '../../../../../lib/poi-submission-image-store';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: Readonly<{ params: Promise<{ imageId: string }> }>,
) {
  const { imageId } = await params;
  const fileName = decodeSegment(imageId);

  try {
    // 先判权再读文件：未发布/非公开图片不再产生无谓的磁盘 IO。
    const access = await resolvePoiSubmissionImageAccess(request, fileName);
    if (access === 'denied') {
      return notFoundResponse();
    }

    const image = await readPoiSubmissionImageFile(fileName);
    return new NextResponse(toArrayBuffer(image.bytes), {
      headers: {
        // 管理员预览属于私有响应，禁止任何中间缓存留存。
        'Cache-Control':
          access === 'admin' ? 'private, no-store' : 'public, max-age=31536000, immutable',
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
