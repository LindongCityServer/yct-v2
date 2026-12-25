import { NextRequest } from 'next/server';
import { requireYctAdmin } from './admin-auth';
import { isPublishedMapSignageImage } from './map-signage-store';

export async function resolveMapSignageImageAccess(
  request: NextRequest,
  fileName: string,
): Promise<'admin' | 'published_public' | 'denied'> {
  if ((await requireYctAdmin(request)).ok) return 'admin';
  return (await isPublishedMapSignageImage(fileName)) ? 'published_public' : 'denied';
}
