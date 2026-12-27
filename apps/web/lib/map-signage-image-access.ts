import type { NextRequest } from 'next/server';
import { requireYctAdmin } from './admin-auth';
import { signageImageFileNamePattern, signageImagePrefix } from './map-signage-image-store';
import { readMapSignageSnapshot } from './map-signage-store';

export async function resolveMapSignageImageAccess(request: NextRequest, fileName: string) {
  if (!signageImageFileNamePattern.test(fileName)) return undefined;
  const imageUrl = `${signageImagePrefix}${fileName}`;
  const snapshot = await readMapSignageSnapshot();
  // 同一图片可供多种牌面使用；任一匹配资产已发布即可公开，否则只允许管理员预览。
  const matching = snapshot.assets.filter((asset) => asset.imageUrl === imageUrl);
  const published = matching.find((asset) => asset.status === 'published');
  if (published) return published;
  if (matching.length && (await requireYctAdmin(request)).ok) return matching[0];
  return undefined;
}
