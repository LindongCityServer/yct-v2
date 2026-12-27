import type { NextRequest } from 'next/server';
import { requireYctAdmin } from './admin-auth';
import { signageImageFileNamePattern, signageImagePrefix } from './map-signage-image-store';
import { readCachedMapSignageSnapshot } from './map-signage-store';

export async function resolveMapSignageImageAccess(request: NextRequest, fileName: string) {
  if (!signageImageFileNamePattern.test(fileName)) return undefined;
  const imageUrl = `${signageImagePrefix}${fileName}`;
  // 公开图片路由是全站最热的读取路径之一；快照解析结果走进程内缓存，写入时立即失效。
  const snapshot = await readCachedMapSignageSnapshot();
  // 同一图片可供多种牌面使用；任一匹配资产已发布即可公开，否则只允许管理员预览。
  const matching = snapshot.assets.filter((asset) => asset.imageUrl === imageUrl);
  const published = matching.find((asset) => asset.status === 'published');
  if (published) return published;
  if (matching.length && (await requireYctAdmin(request)).ok) return matching[0];
  return undefined;
}
