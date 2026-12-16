import { SecondaryShell } from '../../../components/app-shell';
import { AdminApiTokenPanel } from '../../../components/admin-api-token-panel';
import { AdminSectionNavigation } from '../../../components/admin-section-navigation';
import { getPageMetadata } from '../../../lib/site-metadata';
import { requireAdminPageAccess } from '../../../lib/admin-access';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  return getPageMetadata('adminApiTokens');
}

export default async function AdminApiTokensPage() {
  // 布局与页面并行渲染，页面自己也要确认授权，避免未授权时 RSC 仍下发页面树。
  if (!(await requireAdminPageAccess())) {
    return null;
  }

  return (
    <SecondaryShell
      title="远程接口 Token"
      backHref="/admin"
      desktopBackHref="/account"
      desktopNavigation={<AdminSectionNavigation currentPath="/admin/api-tokens" includeOverview />}
    >
      <AdminApiTokenPanel />
    </SecondaryShell>
  );
}
