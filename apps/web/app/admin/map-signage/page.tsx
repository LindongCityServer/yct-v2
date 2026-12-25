import { SecondaryShell } from '../../../components/app-shell';
import { AdminMapSignagePanel } from '../../../components/admin-map-signage-panel';
import { AdminSectionNavigation } from '../../../components/admin-section-navigation';
import { getPageMetadata } from '../../../lib/site-metadata';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  return getPageMetadata('adminMapSignage');
}

export default function AdminMapSignagePage() {
  return (
    <SecondaryShell
      title="地图方向标志"
      backHref="/admin"
      desktopBackHref="/account"
      desktopNavigation={
        <AdminSectionNavigation currentPath="/admin/map-signage" includeOverview />
      }
    >
      <AdminMapSignagePanel />
    </SecondaryShell>
  );
}
