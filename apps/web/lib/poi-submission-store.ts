import { randomUUID } from 'node:crypto';
import type {
  MapGeometry,
  MapMarkerSpatialMetadata,
  PoiFacilitySnapshot,
  PoiSubmission,
  PoiSubmissionStatus,
  PoiVisibility,
} from '@yct/contracts';
import { createTransitPoiStore, getCommittedPoiRevision } from './transit-poi-transaction';

interface PoiSubmissionStoreSnapshot {
  version: 1;
  submissions: PoiSubmission[];
}

const store = createTransitPoiStore<PoiSubmissionStoreSnapshot>('poi', (source) => {
  if (source === null) return { version: 1, submissions: [] };
  const parsed = JSON.parse(source) as PoiSubmissionStoreSnapshot;
  if (!Array.isArray(parsed.submissions)) throw new Error('POI 投稿仓储格式错误。');
  return { version: 1, submissions: parsed.submissions.map(normalizeStoredPoiSubmission) };
});

/** 进程内仓储写入版本号；发布态图片缓存用它做主动失效。 */
export function getPoiSubmissionStoreRevision(): number {
  return getCommittedPoiRevision();
}

export async function listPoiSubmissions(): Promise<PoiSubmission[]> {
  const snapshot = await store.read();
  return [...snapshot.submissions].sort(comparePoiSubmissions);
}

export async function listPublishedPublicPoiSubmissions(): Promise<PoiSubmission[]> {
  const snapshot = await store.read().catch((error) => {
    // 公开读取失败时不泄露图片；编辑和写入不得把损坏的仓储视作空快照。
    console.warn('[poi-submission-store] 读取投稿仓储失败，已按空快照处理。', error);
    return { submissions: [] };
  });
  const submissions = [...snapshot.submissions].sort(comparePoiSubmissions);
  return submissions.filter(
    (submission) => submission.status === 'published' && submission.visibility === 'public',
  );
}

export async function findLocalPoiSubmission(id: string): Promise<PoiSubmission | undefined> {
  const snapshot = await store.read();
  return snapshot.submissions.find((submission) => submission.id === id);
}

export async function createLocalPoiSubmission(input: {
  title: string;
  categoryId: string;
  iconFileName?: string;
  description?: string;
  href?: string;
  imageUrls?: string[];
  imageUrl?: string;
  geometry: MapGeometry;
  spatial?: MapMarkerSpatialMetadata;
  parentMarkerId?: string;
  floorLabel?: string;
  boundRegionMarkerIds?: string[];
  openingHours?: string;
  address?: string;
  addressRoadMarkerId?: string;
  facilities?: PoiFacilitySnapshot[];
  visibility: PoiVisibility;
  actorId: string;
}): Promise<PoiSubmission> {
  const submission: PoiSubmission = {
    id: `local_poi_${randomUUID()}`,
    profileId: 'default',
    title: input.title,
    categoryId: input.categoryId,
    iconFileName: input.iconFileName,
    description: input.description,
    href: input.href,
    imageUrls: normalizePoiImageUrls(input.imageUrls, input.imageUrl),
    imageUrl: normalizePoiImageUrls(input.imageUrls, input.imageUrl)?.[0],
    geometry: input.geometry,
    spatial: input.spatial,
    parentMarkerId: input.parentMarkerId,
    floorLabel: input.floorLabel,
    boundRegionMarkerIds: input.boundRegionMarkerIds,
    openingHours: input.openingHours,
    address: input.address,
    addressRoadMarkerId: input.addressRoadMarkerId,
    facilities: input.facilities,
    visibility: input.visibility,
    status: 'draft',
    submittedBy: input.actorId,
  };

  return store.update((snapshot) => ({
    next: { ...snapshot, submissions: [...snapshot.submissions, submission] },
    result: submission,
  }));
}

export async function updateLocalPoiSubmission(
  id: string,
  updater: (submission: PoiSubmission) => PoiSubmission,
): Promise<PoiSubmission | undefined> {
  return store.update((snapshot) => {
    const existing = snapshot.submissions.find((submission) => submission.id === id);
    if (!existing) return { result: undefined };
    const updated = updater(existing);
    const submissions = snapshot.submissions.map((submission) =>
      submission.id === id ? updated : submission,
    );
    return { next: { ...snapshot, submissions }, result: updated };
  });
}

export function withPoiSubmissionStatus(
  submission: PoiSubmission,
  status: PoiSubmissionStatus,
  patch: Partial<PoiSubmission> = {},
): PoiSubmission {
  return {
    ...submission,
    ...patch,
    status,
  };
}

function comparePoiSubmissions(left: PoiSubmission, right: PoiSubmission): number {
  const leftTime = left.submittedAt ?? left.reviewedAt ?? left.publishedAt ?? '';
  const rightTime = right.submittedAt ?? right.reviewedAt ?? right.publishedAt ?? '';
  return rightTime.localeCompare(leftTime) || left.title.localeCompare(right.title, 'zh-CN');
}

export function normalizePoiImageUrls(
  imageUrls: string[] | undefined,
  legacyImageUrl?: string,
): string[] | undefined {
  const normalized = Array.from(
    new Set(
      [...(imageUrls ?? []), ...(legacyImageUrl ? [legacyImageUrl] : [])]
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ).slice(0, 12);
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeStoredPoiSubmission(submission: PoiSubmission): PoiSubmission {
  const imageUrls = normalizePoiImageUrls(submission.imageUrls, submission.imageUrl);
  return {
    ...submission,
    imageUrls,
    imageUrl: imageUrls?.[0],
  };
}
