import { createRequire } from 'node:module';
import { readPoiSubmissionImageFile } from './poi-submission-image-store';

const sharpRequire = createRequire(import.meta.url);
type MetadataPipeline = { metadata(): Promise<{ width?: number; height?: number }> };
type SharpFactory = (input: Buffer, options?: { limitInputPixels?: number }) => MetadataPipeline;
const sharp = sharpRequire('sharp') as SharpFactory;

export async function getStoredSignageImageDimensions(fileName: string): Promise<{
  bytes: Uint8Array;
  mimeType: string;
  pixelWidth: number;
  pixelHeight: number;
}> {
  const file = await readPoiSubmissionImageFile(fileName);
  const metadata = await sharp(Buffer.from(file.bytes), {
    limitInputPixels: 100_000_000,
  }).metadata();
  const pixelWidth = metadata.width ?? 0;
  const pixelHeight = metadata.height ?? 0;
  if (pixelWidth < 64 || pixelHeight < 32 || pixelWidth > 8192 || pixelHeight > 8192) {
    throw new Error('方向标志图片尺寸必须在宽 64–8192px、高 32–8192px 之间');
  }
  return { ...file, pixelWidth, pixelHeight };
}
