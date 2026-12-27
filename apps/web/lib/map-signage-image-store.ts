import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { MapDirectionSignAsset } from '@yct/contracts';
import {
  inspectMapSignageImage,
  InvalidSignageImageError,
  maxSignageImageBytes,
} from './map-signage-image-metadata';
import { readPoiSubmissionImageFile } from './poi-submission-image-store';
import { readMapSignageSnapshot } from './map-signage-store';
import { readRuntimeConfig } from './runtime-config';

export const signageImagePrefix = '/api/map/signage-images/';
export const signageImageFileNamePattern = /^[a-f0-9]{24}\.(?:png|jpg|webp)$/;

function resolveImageDir() {
  return path.resolve(/*turbopackIgnore: true*/ readRuntimeConfig().mapSignageImageDir);
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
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
  // 同内容重复上传会命中同一落盘名；只有本次新建时才允许在后续失败时清理。
  const created = !(await fileExists(destination));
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
    created,
  };
}

/** 写入资产失败后清理刚落盘、且没有被任何资产引用的图片，避免留下孤儿文件。 */
export async function discardMapSignageImageFile(imageUrl: string): Promise<void> {
  if (!imageUrl.startsWith(signageImagePrefix)) return;
  const fileName = imageUrl.slice(signageImagePrefix.length);
  if (!signageImageFileNamePattern.test(fileName)) return;
  const referenced = await readMapSignageSnapshot()
    .then((snapshot) => snapshot.assets.some((asset) => asset.imageUrl === imageUrl))
    .catch(() => false);
  if (referenced) return;
  await unlink(path.join(/*turbopackIgnore: true*/ resolveImageDir(), fileName)).catch(
    () => undefined,
  );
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
