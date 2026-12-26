import { SecondaryShell } from '../../../components/app-shell';
import { AdminPoiPanel } from '../../../components/admin-poi-panel';
import { AdminSectionNavigation } from '../../../components/admin-section-navigation';
import { getPageMetadata } from '../../../lib/site-metadata';
import { requireAdminPageAccess } from '../../../lib/admin-access';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  return getPageMetadata('adminMapPoi');
}

export default async function AdminMapPoiPage({
  searchParams,
}: Readonly<{ searchParams?: Promise<{ markerId?: string | string[] }> }>) {
  // 布局与页面并行渲染，页面自己也要确认授权，避免未授权时 RSC 仍下发页面树。
  if (!(await requireAdminPageAccess())) {
    return null;
  }

  const resolved = searchParams ? await searchParams : undefined;
  const markerId = Array.isArray(resolved?.markerId) ? resolved.markerId[0] : resolved?.markerId;
  return (
    <SecondaryShell
      title="POI 后台"
      backHref="/admin"
      desktopBackHref="/account"
      desktopNavigation={<AdminSectionNavigation currentPath="/admin/map-poi" includeOverview />}
    >
      <AdminPoiPanel initialMarkerId={markerId} />
    </SecondaryShell>
  );
}
