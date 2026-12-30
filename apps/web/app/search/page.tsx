import { SecondaryShell } from '../../components/app-shell';
import { SearchPageClient } from '../../components/search-page-client';
import { readOperationsFeed } from '../../lib/operations-content';
import { readServiceEntryGroups } from '../../lib/service-entries';
import { getPageMetadata } from '../../lib/site-metadata';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  return getPageMetadata('search');
}

export default async function SearchPage({
  searchParams,
}: Readonly<{
  searchParams?: Promise<{ q?: string | string[] }>;
}>) {
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const [feed, serviceGroups] = await Promise.all([readOperationsFeed(), readServiceEntryGroups()]);
  const q = resolvedSearchParams?.q;
  const initialQuery = Array.isArray(q) ? (q[0] ?? '') : (q ?? '');

  return (
    <SecondaryShell title="搜索" titleKey="page.search">
      <SearchPageClient
        // 搜索只使用当前已公开内容；提前入口仅属于首页预告，不进入搜索 RSC payload。
        feed={{ meta: feed.meta, items: feed.items }}
        initialQuery={initialQuery}
        serviceGroups={serviceGroups.items}
      />
    </SecondaryShell>
  );
}
