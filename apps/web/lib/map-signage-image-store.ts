import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { MapDirectionSignAsset } from '@yct/contracts';
import {
  inspectMapSignageImage,
  InvalidSignageImageError,
  maxSignageImageBytes,
} from './map-signage-image-metadata';
import { readPoiSubmissionImageFile } from './poi-submission-image-store';
import { readRuntimeConfig } from './runtime-config';

export const signageImagePrefix = '/api/map/signage-images/';
export const signageImageFileNamePattern = /^[a-f0-9]{24}\.(?:png|jpg|webp)$/;

function resolveImageDir() {
  return path.resolve(/*turbopackIgnore: true*/ readRuntimeConfig().mapSignageImageDir);
}

export async function storeMapSignageImageFile(file: File) {
  if (!file.size || file.size > maxSignageImageBytes) throw new InvalidSignageImageError();
  const bytes = Buffer.from(await file.arrayBuffer());
  const image = await inspectMapSignageImage(bytes);
  if (file.type.toLowerCase() !== image.mimeType) throw new InvalidSignageImageError();

  const fileName = `${image.sha256.slice(0, 24)}.${image.extension}`;
  const directory = resolveImageDir();
  const destination = path.join(/*turbopackIgnore: true*/ directory, fileName);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(temporary, bytes, { flag: 'wx' });
    await rename(temporary, destination);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  return {
    imageUrl: `${signageImagePrefix}${fileName}`,
    pixelWidth: image.pixelWidth,
    pixelHeight: image.pixelHeight,
    sha256: image.sha256,
  };
}

/** 只接收本次请求获授权的快照资产，旧版 POI 目录不是按文件名开放的第二个图库。 */
export async function readMapSignageImageFile(asset: MapDirectionSignAsset) {
  const fileName = asset.imageUrl.slice(signageImagePrefix.length);
  if (
    !asset.imageUrl.startsWith(signageImagePrefix) ||
    !signageImageFileNamePattern.test(fileName) ||
    !fileName.startsWith(`${asset.sha256.slice(0, 24)}.`)
  ) {
    throw new InvalidSignageImageError();
  }
  let bytes: Buffer;
  try {
    bytes = await readFile(path.join(/*turbopackIgnore: true*/ resolveImageDir(), fileName));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    bytes = Buffer.from((await readPoiSubmissionImageFile(fileName)).bytes);
  }
  const image = await inspectMapSignageImage(bytes, asset.sha256);
  if (
    !fileName.endsWith(`.${image.extension}`) ||
    image.pixelWidth !== asset.pixelWidth ||
    image.pixelHeight !== asset.pixelHeight
  ) {
    throw new InvalidSignageImageError();
  }
  return { bytes, mimeType: image.mimeType };
}
