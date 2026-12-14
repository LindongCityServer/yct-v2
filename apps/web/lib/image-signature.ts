/**
 * 按文件头识别栅格图片类型。
 *
 * 静态瓦片站（尤其是 nginx / IIS 自建）经常没有配置 `.webp` 的 MIME，
 * 会把瓦片以 `application/octet-stream` 返回；瓦片代理如果只看 Content-Type
 * 就会把整层 webp 瓦片判成无效图片。这里只在声明类型不是 `image/*` 时兜底使用。
 */
export type RasterImageMimeType =
  'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif';

/** 足够覆盖 PNG、JPEG、GIF、RIFF/WEBP 和 ISOBMFF(ftyp) 的文件头长度。 */
const signatureBytes = 24;

export function detectImageMimeType(bytes: Uint8Array): RasterImageMimeType | undefined {
  if (matchesBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }

  if (matchesBytes(bytes, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg';
  }

  const header = readAscii(bytes, 0, signatureBytes);
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) {
    return 'image/gif';
  }

  // RIFF....WEBP
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') {
    return 'image/webp';
  }

  // ....ftyp<brand>：avif / avis
  if (readAscii(bytes, 4, 8) === 'ftyp' && readAscii(bytes, 8, signatureBytes).includes('avif')) {
    return 'image/avif';
  }

  return undefined;
}

function matchesBytes(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.byteLength < signature.length) {
    return false;
  }

  return signature.every((value, index) => bytes[index] === value);
}

function readAscii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.slice(start, Math.min(end, bytes.byteLength)));
}
