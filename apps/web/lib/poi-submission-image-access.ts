import type { NextRequest } from 'next/server';
import { requireYctAdmin } from './admin-auth';
import {
  getPoiSubmissionStoreRevision,
  listPublishedPublicPoiSubmissions,
} from './poi-submission-store';
import { createTimedCache } from './server-cache';
import { isPublishedMapSignageImage } from './map-signage-store';

const imagePublicPathSegment = '/api/map/poi-submission-images/';
const storedImageFileNamePattern = /^[a-f0-9]{24}\.(?:png|jpg|gif|webp|avif)$/;
const publishedImageFileNameCacheKey = 'published-public-poi-submission-image-file-names';

/**
 * 发布态图片集合的进程内 TTL（兜底）。
 * 失效方式：
 * 1. 同进程经仓储写入（发布/驳回/转私有/归档等）会递增 storeRevision，下一次读取立即重建；
 * 2. 跨进程写入或外部直接改文件时，最迟 5 秒自动过期；
 * 3. 同进程也可调用 clearPublishedPublicPoiSubmissionImageCache() 立即失效。
 */
export const publishedPoiSubmissionImageCacheTtlMs = 5_000;

const publishedImageFileNameCache = createTimedCache<ReadonlySet<string>>(
  publishedPoiSubmissionImageCacheTtlMs,
);

export type PoiSubmissionImageAccess = 'published_public' | 'admin' | 'denied';

export interface PoiSubmissionImageReference {
  /** 路径是否落在投稿图片目录下（即使文件名非法也算，避免被当成普通图片放行）。 */
  isSubmissionImage: boolean;
  fileName?: string;
}

/** 解析投稿图片引用；兼容站内相对路径与已拼接站点域名的绝对 URL。 */
export function parsePoiSubmissionImageReference(value: string): PoiSubmissionImageReference {
  const pathname = resolvePathname(value);
  if (!pathname) {
    return { isSubmissionImage: false };
  }

  const segmentIndex = pathname.lastIndexOf(imagePublicPathSegment);
  if (segmentIndex < 0) {
    return { isSubmissionImage: false };
  }

  const rawFileName = pathname.slice(segmentIndex + imagePublicPathSegment.length);
  if (!rawFileName || rawFileName.includes('/')) {
    return { isSubmissionImage: true };
  }

  return { isSubmissionImage: true, fileName: normalizeStoredImageFileName(rawFileName) };
}

/**
 * 解析读取权限：
 * - 管理员（复用 requireYctAdmin：会话或管理 Token）可读任意投稿图片；
 * - 其他请求只允许读取至少被一条「已发布且公开」投稿引用的图片。
 */
export async function resolvePoiSubmissionImageAccess(
  request: NextRequest,
  fileName: string,
): Promise<PoiSubmissionImageAccess> {
  if ((await requireYctAdmin(request)).ok) {
    return 'admin';
  }

  const [poiImage, signageImage] = await Promise.all([
    isPublishedPublicPoiSubmissionImage(fileName),
    isPublishedMapSignageImage(fileName),
  ]);
  return poiImage || signageImage ? 'published_public' : 'denied';
}

/**
 * 判断图片是否仍被至少一条「已发布且公开」的投稿引用。
 * 仓储读取失败时返回 false（fail closed），调用方必须按不可公开、不可缓存处理。
 */
export async function isPublishedPublicPoiSubmissionImage(fileName: string): Promise<boolean> {
  try {
    const fileNames = await readPublishedPublicPoiSubmissionImageFileNames();
    return fileNames.has(fileName);
  } catch {
    return false;
  }
}

/** 发布态图片文件名集合；命中 5 秒进程内缓存，避免每次请求全量解析仓储。 */
export async function readPublishedPublicPoiSubmissionImageFileNames(): Promise<
  ReadonlySet<string>
> {
  const cacheKey = `${publishedImageFileNameCacheKey}:${getPoiSubmissionStoreRevision()}`;
  return publishedImageFileNameCache.read(cacheKey, async () => {
    const submissions = await listPublishedPublicPoiSubmissions();
    const fileNames = new Set<string>();
    for (const submission of submissions) {
      for (const imageUrl of submission.imageUrls ?? []) {
        const fileName = parsePoiSubmissionImageReference(imageUrl).fileName;
        if (fileName) {
          fileNames.add(fileName);
        }
      }
    }
    return fileNames;
  });
}

export function clearPublishedPublicPoiSubmissionImageCache(): void {
  publishedImageFileNameCache.clear();
}

function resolvePathname(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  try {
    return new URL(trimmed, 'https://yct.local').pathname;
  } catch {
    return undefined;
  }
}

function normalizeStoredImageFileName(rawFileName: string): string | undefined {
  let fileName = rawFileName;
  try {
    fileName = decodeURIComponent(rawFileName);
  } catch {
    return undefined;
  }

  return storedImageFileNamePattern.test(fileName) ? fileName : undefined;
}
