import { SecondaryShell } from '../../../components/app-shell';
import { AdminApiTokenPanel } from '../../../components/admin-api-token-panel';
import { AdminSectionNavigation } from '../../../components/admin-section-navigation';
import { getPageMetadata } from '../../../lib/site-metadata';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  return getPageMetadata('adminApiTokens');
}

export default function AdminApiTokensPage() {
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
