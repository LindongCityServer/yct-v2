import { detectImageMimeType } from './image-signature';
import { normalizeTileContentType, type AllowedTileContentType } from './tile-proxy-policy';

const imageContentTypePattern = /^image\//i;
/** 需要按文件头兜底识别时，单张瓦片的缓冲上限；正常瓦片只有几十 KB。 */
const maxUnrecognizedTileBytes = 4 * 1024 * 1024;

export interface ResolvedTileImage {
  contentType: AllowedTileContentType;
  body: BodyInit;
}

/**
 * 取出可下发的瓦片内容与图片类型。
 *
 * 只接受 png/jpeg/webp：声明类型在允许列表内时直接透传原始流；
 * 否则（静态站没给 webp 配 MIME 时会返回 `application/octet-stream`）读取整张瓦片
 * 按文件头重新判定。`image/svg+xml` 等可执行内容一律判为无效，由调用方回退透明占位。
 */
export async function resolveTileImageResponse(
  upstreamResponse: Response,
): Promise<ResolvedTileImage | null> {
  const declaredContentType = upstreamResponse.headers.get('content-type');
  if (declaredContentType && imageContentTypePattern.test(declaredContentType)) {
    const allowedContentType = normalizeTileContentType(declaredContentType);
    if (allowedContentType) {
      return upstreamResponse.body
        ? { contentType: allowedContentType, body: upstreamResponse.body }
        : null;
    }
  }

  const bytes = new Uint8Array(await upstreamResponse.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > maxUnrecognizedTileBytes) {
    return null;
  }

  const detectedContentType = normalizeTileContentType(detectImageMimeType(bytes));
  return detectedContentType ? { contentType: detectedContentType, body: bytes } : null;
}
