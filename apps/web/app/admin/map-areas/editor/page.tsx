import { AdminAdministrativeAreaWorkbench } from '../../../../components/admin-administrative-area-workbench';
import { getPageMetadata } from '../../../../lib/site-metadata';
import { requireAdminPageAccess } from '../../../../lib/admin-access';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  return getPageMetadata('adminMapAreas');
}

export default async function AdminMapAreasEditorRoute({
  searchParams,
}: Readonly<{
  searchParams?: Promise<{ areaId?: string | string[] }>;
}>) {
  // 布局与页面并行渲染，页面自己也要确认授权，避免未授权时 RSC 仍下发页面树。
  if (!(await requireAdminPageAccess())) {
    return null;
  }

  const resolved = searchParams ? await searchParams : undefined;
  const areaId = Array.isArray(resolved?.areaId) ? resolved.areaId[0] : resolved?.areaId;
  return <AdminAdministrativeAreaWorkbench areaId={areaId} />;
}
