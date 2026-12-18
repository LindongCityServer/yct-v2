import { NextRequest, NextResponse } from 'next/server';
import { readImagePlaceholder } from '../../../lib/image-placeholder';
import {
  parsePoiSubmissionImageReference,
  resolvePoiSubmissionImageAccess,
} from '../../../lib/poi-submission-image-access';

const defaultWidth = 32;
const publicCacheControl = 'public, max-age=300, must-revalidate';
const privateCacheControl = 'private, no-store';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const url = searchParams.get('url') ?? '';
  const width = Number(searchParams.get('w') ?? defaultWidth);

  const reference = parsePoiSubmissionImageReference(url);
  if (!reference.isSubmissionImage) {
    return servePlaceholder(url, width, publicCacheControl);
  }

  // 投稿图片的低清占位同样受发布态约束，不能绕过原图的可见性判定。
  if (!reference.fileName) {
    return notFoundResponse();
  }

  try {
    const access = await resolvePoiSubmissionImageAccess(request, reference.fileName);
    if (access === 'denied') {
      return notFoundResponse();
    }

    return await servePlaceholder(
      url,
      width,
      access === 'admin' ? privateCacheControl : publicCacheControl,
    );
  } catch {
    return notFoundResponse();
  }
}

async function servePlaceholder(
  url: string,
  width: number,
  cacheControl: string,
): Promise<NextResponse> {
  const placeholder = await readImagePlaceholder({ url, width });
  if (!placeholder) {
    return notFoundResponse();
  }

  return new NextResponse(toArrayBuffer(placeholder.bytes), {
    headers: {
      // 占位 URL 不带版本号，源图替换后同一 URL 需要能刷新。
      'Cache-Control': cacheControl,
      'Content-Type': placeholder.contentType,
    },
  });
}

function notFoundResponse(): NextResponse {
  return new NextResponse(null, {
    status: 404,
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  return body;
}
