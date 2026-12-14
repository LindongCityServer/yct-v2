import { detectImageMimeType } from './image-signature';

const imageContentTypePattern = /^image\//i;
/** 需要按文件头兜底识别时，单张瓦片的缓冲上限；正常瓦片只有几十 KB。 */
const maxUnrecognizedTileBytes = 4 * 1024 * 1024;

export interface ResolvedTileImage {
  contentType: string;
  body: BodyInit;
}

/**
 * 取出可下发的瓦片内容与图片类型。
 *
 * Content-Type 已经是 `image/*` 时直接透传原始流；否则（静态站没给 webp 配 MIME 时很常见，
 * 会返回 `application/octet-stream`）读取整张瓦片按文件头重新判定，
 * 避免把合法的 webp/png 瓦片当成无效内容丢掉。
 */
export async function resolveTileImageResponse(
  upstreamResponse: Response,
): Promise<ResolvedTileImage | null> {
  const declaredContentType = upstreamResponse.headers.get('content-type');
  if (declaredContentType && imageContentTypePattern.test(declaredContentType)) {
    return upstreamResponse.body
      ? { contentType: declaredContentType, body: upstreamResponse.body }
      : null;
  }

  const bytes = new Uint8Array(await upstreamResponse.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > maxUnrecognizedTileBytes) {
    return null;
  }

  const detectedContentType = detectImageMimeType(bytes);
  return detectedContentType ? { contentType: detectedContentType, body: bytes } : null;
}
