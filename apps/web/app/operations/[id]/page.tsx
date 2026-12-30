import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { SecondaryShell } from '../../../components/app-shell';
import { AdminEditLink } from '../../../components/admin-edit-link';
import { MarkdownBlocks, extractMarkdownHeadings } from '../../../components/markdown-blocks';
import { OperationTableOfContents } from '../../../components/operation-table-of-contents';
import { OperationRelatedPois } from '../../../components/operation-related-pois';
import {
  LegacyBodyFallback,
  OperationSourceNote,
  OperationTagList,
} from '../../../components/operation-detail-localized';
import { TitleWithBreaks } from '../../../components/title-with-breaks';
import { IiaRatingTag } from '../../../components/iia-rating-badge';
import { appPath } from '../../../lib/app-paths';
import { readOperationEntry } from '../../../lib/operations-content';
import { publicSiteUrl } from '../../../lib/public-api';
import {
  createPageMetadata,
  getSiteName,
  normalizeMetadataDescription,
  pageMetadata,
  resolveRequestLocale,
  serializeJsonLd,
} from '../../../lib/site-metadata';
import { OperationReleaseGate } from '../../../components/operations-release-countdown';

export const dynamic = 'force-dynamic';

type OperationDetailPageProps = Readonly<{
  params: Promise<{ id: string }>;
}>;

const readOperationPageEntry = cache(readOperationEntry);

export async function generateMetadata({ params }: OperationDetailPageProps): Promise<Metadata> {
  const { id } = await params;
  const locale = await resolveRequestLocale();
  const { entry } = await readOperationPageEntry(decodeSegment(id));

  if (!entry) {
    return createPageMetadata({
      title: pageMetadata.operations.title[locale],
      description: pageMetadata.operations.description[locale],
      locale,
      noIndex: true,
    });
  }

  if (entry.kind === 'countdown') {
    return createPageMetadata({
      title: pageMetadata.operationsEarlyEntry.title[locale],
      description: pageMetadata.operationsEarlyEntry.description[locale],
      locale,
      noIndex: true,
    });
  }

  const item = entry.item;
  return {
    ...createPageMetadata({
      title: item.title,
      description: normalizeMetadataDescription(
        item.excerpt,
        pageMetadata.operations.description[locale],
      ),
      locale,
    }),
    alternates: {
      canonical: appPath(`/operations/${encodeURIComponent(item.id)}`),
    },
  };
}

export default async function OperationDetailPage({ params }: OperationDetailPageProps) {
  const { id } = await params;
  const decodedId = decodeSegment(id);
  const locale = await resolveRequestLocale();
  const { entry, meta } = await readOperationPageEntry(decodedId);

  if (!entry) {
    notFound();
  }

  if (entry.kind === 'countdown') {
    // 倒计时分支只向客户端传入口 id 与发布时间，不渲染标题、摘要、封面、正文或 JSON-LD。
    return (
      <SecondaryShell title="运营信息" titleKey="page.operations">
        <OperationReleaseGate entry={entry.earlyEntry} serverNow={meta.generatedAt} />
      </SecondaryShell>
    );
  }

  const item = entry.item;
  const headings = item.markdown.trim() ? extractMarkdownHeadings(item.markdown) : [];

  return (
    <SecondaryShell
      title="运营信息"
      titleKey="page.operations"
      secondaryActions={
        <>
          <AdminEditLink
            href={`/admin/operations?contentId=${encodeURIComponent(item.id)}`}
            labelKey="admin.editOperation"
            registerInMobileRail
          />
          <OperationTableOfContents headings={headings} />
        </>
      }
    >
      <article className="operation-detail">
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: serializeJsonLd({
              '@context': 'https://schema.org',
              '@type': 'Article',
              headline: item.title,
              description: normalizeMetadataDescription(
                item.excerpt,
                pageMetadata.operations.description[locale],
              ),
              datePublished: item.publishedAt,
              dateModified: item.publishedAt,
              mainEntityOfPage: publicSiteUrl(`/operations/${encodeURIComponent(item.id)}`),
              isPartOf: {
                '@type': 'WebSite',
                name: getSiteName(locale),
                url: publicSiteUrl('/'),
              },
            }),
          }}
        />
        <header className="operation-detail-header">
          <div className="feed-item-meta">
            <span>{item.categoryId}</span>
            {item.displayDate ? <span>{item.displayDate}</span> : null}
            {item.iiiaRating ? <IiaRatingTag rating={item.iiiaRating} /> : null}
          </div>
          <h1>
            <TitleWithBreaks title={item.title} segments={item.titleSegments} />
          </h1>
          {item.excerpt ? <p>{item.excerpt}</p> : null}
          {item.customTags?.length ? <OperationTagList tags={item.customTags} /> : null}
        </header>

        {item.coverColor || item.coverImageUrl || item.legacyImagePath ? (
          <div
            className="operation-detail-cover"
            style={{
              backgroundColor: item.coverColor || undefined,
              backgroundImage: item.coverImageUrl
                ? `url("${appPath(item.coverImageUrl)}")`
                : undefined,
            }}
          >
            {item.coverImageUrl ? null : (
              <span className="material-symbols-outlined" aria-hidden="true">
                {item.coverColor ? 'article' : 'image'}
              </span>
            )}
            {item.legacyImagePath && !item.coverColor && !item.coverImageUrl ? (
              <span>{item.legacyImagePath}</span>
            ) : null}
          </div>
        ) : null}

        {item.markdown.trim() ? (
          <MarkdownBlocks markdown={item.markdown} />
        ) : (
          <LegacyBodyFallback legacyLink={item.legacyLink} />
        )}

        <OperationRelatedPois markerIds={item.relatedPoiMarkerIds} />

        <OperationSourceNote
          legacyImageSourceUrl={item.legacyImageSourceUrl}
          legacyLink={item.legacyLink}
        />
      </article>
    </SecondaryShell>
  );
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
