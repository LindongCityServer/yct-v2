import { SecondaryShell } from '../../../components/app-shell';
import { AdminMaterialsPanel } from '../../../components/admin-materials-panel';
import { AdminSectionNavigation } from '../../../components/admin-section-navigation';
import { getPageMetadata } from '../../../lib/site-metadata';
import { requireAdminPageAccess } from '../../../lib/admin-access';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  return getPageMetadata('adminMaterials');
}

export default async function AdminMaterialsPage() {
  // 布局与页面并行渲染，页面自己也要确认授权，避免未授权时 RSC 仍下发页面树。
  if (!(await requireAdminPageAccess())) {
    return null;
  }

  return (
    <SecondaryShell
      title="物料后台"
      backHref="/admin"
      desktopBackHref="/account"
      desktopNavigation={<AdminSectionNavigation currentPath="/admin/materials" includeOverview />}
    >
      <AdminMaterialsPanel />
    </SecondaryShell>
  );
}
