import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createTimedKeyedCache } from './server-cache';

export const maxSignageImageBytes = 8 * 1024 * 1024;
const maxDimension = 8192;

export class InvalidSignageImageError extends Error {
  constructor(message = '请上传 8MB 以内、内容与类型一致的 PNG、JPEG 或 WebP 图片。') {
    super(message);
  }
}

// 让 Node 加载 sharp 原生模块，避免开发环境打包器改写模块路径。
const sharpRequire = createRequire(import.meta.url);
type SharpFactory = (
  input: Buffer,
  options: { limitInputPixels: number; failOn: 'warning' },
) => {
  metadata(): Promise<{ format?: string; width?: number; height?: number; pages?: number }>;
  resize(
    width: number,
    height: number,
    options: { fit: 'fill' },
  ): {
    raw(): { toBuffer(): Promise<Buffer> };
  };
};
const sharpModule = sharpRequire('sharp') as SharpFactory | { default: SharpFactory };
const sharp = typeof sharpModule === 'function' ? sharpModule : sharpModule.default;

function identifyImage(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return { format: 'png', mimeType: 'image/png', extension: 'png' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { format: 'jpeg', mimeType: 'image/jpeg', extension: 'jpg' };
  }
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    return { format: 'webp', mimeType: 'image/webp', extension: 'webp' };
  }
  throw new InvalidSignageImageError();
}

async function decodeImage(bytes: Buffer) {
  const type = identifyImage(bytes);
  try {
    const pipeline = sharp(bytes, { limitInputPixels: maxDimension ** 2, failOn: 'warning' });
    const { format, width = 0, height = 0, pages = 1 } = await pipeline.metadata();
    if (format !== type.format || pages !== 1) throw new InvalidSignageImageError();
    if (width < 64 || height < 32 || width > maxDimension || height > maxDimension) {
      throw new InvalidSignageImageError('方向标志图片尺寸必须在宽 64–8192px、高 32–8192px 之间。');
    }
    // metadata 仅读头部；完整缩放到单像素触发解码，避免分配原尺寸的 RGBA 输出。
    await pipeline.resize(1, 1, { fit: 'fill' }).raw().toBuffer();
    return { ...type, pixelWidth: width, pixelHeight: height };
  } catch (error) {
    if (error instanceof InvalidSignageImageError) throw error;
    throw new InvalidSignageImageError('无法解码标志图片，请检查文件是否完整。');
  }
}

// 只复用相同内容的解码结果；文件摘要与资产发布权限仍在每次读取时校验。
const decoded = createTimedKeyedCache<Awaited<ReturnType<typeof decodeImage>>>(60 * 60 * 1000, 256);

export async function inspectMapSignageImage(bytes: Buffer, expectedSha256?: string) {
  if (!bytes.length || bytes.length > maxSignageImageBytes) throw new InvalidSignageImageError();
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (expectedSha256 !== undefined && expectedSha256 !== sha256)
    throw new InvalidSignageImageError();
  const metadata = await decoded.read(sha256, () => decodeImage(bytes));
  return { ...metadata, sha256 };
}
