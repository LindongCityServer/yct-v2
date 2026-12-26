import { AdminTransitTripWorkbench } from '../../../../../../../components/admin-transit-trip-workbench';
import { getPageMetadata } from '../../../../../../../lib/site-metadata';
import { requireAdminPageAccess } from '../../../../../../../lib/admin-access';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  return getPageMetadata('adminTransitLineEditor');
}

export default async function AdminTransitTripWorkbenchPage({
  params,
}: Readonly<{
  params: Promise<{ lineSourceId: string; revisionId: string }>;
}>) {
  // 布局与页面并行渲染，页面自己也要确认授权，避免未授权时 RSC 仍下发页面树。
  if (!(await requireAdminPageAccess())) {
    return null;
  }

  const { lineSourceId, revisionId } = await params;
  return <AdminTransitTripWorkbench lineSourceId={lineSourceId} revisionId={revisionId} />;
}
