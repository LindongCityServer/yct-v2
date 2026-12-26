import { SecondaryShell } from '../../../components/app-shell';
import { AdminOperationsPanel } from '../../../components/admin-operations-panel';
import { AdminSectionNavigation } from '../../../components/admin-section-navigation';
import { getPageMetadata } from '../../../lib/site-metadata';
import { requireAdminPageAccess } from '../../../lib/admin-access';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  return getPageMetadata('adminOperations');
}

export default async function AdminOperationsPage({
  searchParams,
}: Readonly<{ searchParams?: Promise<{ contentId?: string | string[] }> }>) {
  // 布局与页面并行渲染，页面自己也要确认授权，避免未授权时 RSC 仍下发页面树。
  if (!(await requireAdminPageAccess())) {
    return null;
  }

  const resolved = searchParams ? await searchParams : undefined;
  const contentId = Array.isArray(resolved?.contentId)
    ? resolved.contentId[0]
    : resolved?.contentId;
  return (
    <SecondaryShell
      title="内容后台"
      backHref="/admin"
      desktopBackHref="/account"
      desktopNavigation={<AdminSectionNavigation currentPath="/admin/operations" includeOverview />}
    >
      <AdminOperationsPanel initialContentId={contentId} />
    </SecondaryShell>
  );
}
