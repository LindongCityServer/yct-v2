import { AdminPoiIntroEditorPage } from '../../../../components/admin-poi-intro-editor-page';
import { getPageMetadata } from '../../../../lib/site-metadata';
import { requireAdminPageAccess } from '../../../../lib/admin-access';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  return getPageMetadata('adminMapPoi');
}

export default async function AdminMapPoiIntroEditorRoute({
  searchParams,
}: Readonly<{
  searchParams?: Promise<{
    markerId?: string | string[];
  }>;
}>) {
  // 布局与页面并行渲染，页面自己也要确认授权，避免未授权时 RSC 仍下发页面树。
  if (!(await requireAdminPageAccess())) {
    return null;
  }

  const resolved = searchParams ? await searchParams : undefined;
  const markerId = Array.isArray(resolved?.markerId) ? resolved.markerId[0] : resolved?.markerId;
  return <AdminPoiIntroEditorPage initialMarkerId={markerId} />;
}
