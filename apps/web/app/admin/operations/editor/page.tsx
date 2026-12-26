import { AdminMarkdownEditorPage } from '../../../../components/admin-markdown-editor-page';
import { getPageMetadata } from '../../../../lib/site-metadata';
import { requireAdminPageAccess } from '../../../../lib/admin-access';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  return getPageMetadata('adminOperations');
}

export default async function AdminMarkdownEditorRoute({
  searchParams,
}: Readonly<{
  searchParams?: Promise<{ contentId?: string | string[] }>;
}>) {
  // 布局与页面并行渲染，页面自己也要确认授权，避免未授权时 RSC 仍下发页面树。
  if (!(await requireAdminPageAccess())) {
    return null;
  }

  const resolved = searchParams ? await searchParams : undefined;
  const contentId = Array.isArray(resolved?.contentId)
    ? resolved.contentId[0]
    : resolved?.contentId;
  return <AdminMarkdownEditorPage initialContentId={contentId} />;
}
