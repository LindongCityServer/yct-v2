import { SecondaryShell } from '../../components/app-shell';
import { AdminAnalyticsOverview } from '../../components/admin-analytics-overview';
import { AdminHomeHeading, AdminHomeOverview } from '../../components/admin-home-overview';
import { AdminSectionNavigation } from '../../components/admin-section-navigation';
import { getPageMetadata } from '../../lib/site-metadata';
import { requireAdminPageAccess } from '../../lib/admin-access';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  return getPageMetadata('admin');
}

export default async function AdminHomePage() {
  // 布局与页面并行渲染，页面自己也要确认授权，避免未授权时 RSC 仍下发页面树。
  if (!(await requireAdminPageAccess())) {
    return null;
  }

  return (
    <SecondaryShell title="管理后台" titleKey="admin.home.title" backHref="/account">
      <section className="module-panel admin-home-panel" aria-labelledby="admin-home-title">
        <AdminHomeHeading />
        <AdminHomeOverview />
        <AdminAnalyticsOverview />
        <AdminSectionNavigation currentPath="/admin" />
      </section>
    </SecondaryShell>
  );
}
