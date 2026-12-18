import type { PoiSubmission } from '@yct/contracts';
import { listPublishedPublicPoiSubmissions } from './poi-submission-store';

const imagePublicPathSegment = '/api/map/poi-submission-images/';

export type PublishedPublicPoiSubmissionLister = () => Promise<PoiSubmission[]>;

/**
 * 判断图片是否仍被至少一条「已发布且公开」的投稿引用。
 * 仓储读取失败时返回 false（fail closed），调用方必须按不可公开、不可缓存处理。
 */
export async function isPublishedPublicPoiSubmissionImage(
  fileName: string,
  listPublishedPublic: PublishedPublicPoiSubmissionLister = listPublishedPublicPoiSubmissions,
): Promise<boolean> {
  try {
    const submissions = await listPublishedPublic();
    return submissions.some((submission) =>
      (submission.imageUrls ?? []).some((imageUrl) => extractImageFileName(imageUrl) === fileName),
    );
  } catch {
    return false;
  }
}

function extractImageFileName(imageUrl: string): string | undefined {
  const trimmed = imageUrl.trim();
  if (!trimmed) {
    return undefined;
  }

  let pathname: string;
  try {
    // 兼容站内相对路径与已拼接站点域名的绝对 URL。
    pathname = new URL(trimmed, 'https://yct.local').pathname;
  } catch {
    return undefined;
  }

  const segmentIndex = pathname.lastIndexOf(imagePublicPathSegment);
  if (segmentIndex < 0) {
    return undefined;
  }

  const fileName = pathname.slice(segmentIndex + imagePublicPathSegment.length);
  if (!fileName || fileName.includes('/')) {
    return undefined;
  }

  try {
    return decodeURIComponent(fileName);
  } catch {
    return fileName;
  }
}
