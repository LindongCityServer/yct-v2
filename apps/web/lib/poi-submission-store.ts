import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  MapGeometry,
  MapMarkerSpatialMetadata,
  PoiFacilitySnapshot,
  PoiSubmission,
  PoiSubmissionStatus,
  PoiVisibility,
} from '@yct/contracts';
import { readRuntimeConfig } from './runtime-config';

interface PoiSubmissionStoreSnapshot {
  version: 1;
  submissions: PoiSubmission[];
}

const emptySnapshot: PoiSubmissionStoreSnapshot = {
  version: 1,
  submissions: [],
};

let storeRevision = 0;

/** 进程内仓储写入版本号；发布态图片缓存用它做主动失效。 */
export function getPoiSubmissionStoreRevision(): number {
  return storeRevision;
}

export async function listPoiSubmissions(): Promise<PoiSubmission[]> {
  const snapshot = await readSnapshot();
  return [...snapshot.submissions].sort(comparePoiSubmissions);
}

export async function listPublishedPublicPoiSubmissions(): Promise<PoiSubmission[]> {
  const submissions = await listPoiSubmissions();
  return submissions.filter(
    (submission) => submission.status === 'published' && submission.visibility === 'public',
  );
}

export async function findLocalPoiSubmission(id: string): Promise<PoiSubmission | undefined> {
  const snapshot = await readSnapshot();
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
  accessPathMarkerId?: string;
  facilities?: PoiFacilitySnapshot[];
  visibility: PoiVisibility;
  actorId: string;
}): Promise<PoiSubmission> {
  const snapshot = await readSnapshot();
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
    accessPathMarkerId: input.accessPathMarkerId,
    facilities: input.facilities,
    visibility: input.visibility,
    status: 'draft',
    submittedBy: input.actorId,
  };

  await writeSnapshot({
    ...snapshot,
    submissions: [...snapshot.submissions, submission],
  });

  return submission;
}

export async function updateLocalPoiSubmission(
  id: string,
  updater: (submission: PoiSubmission) => PoiSubmission,
): Promise<PoiSubmission | undefined> {
  const snapshot = await readSnapshot();
  const existing = snapshot.submissions.find((submission) => submission.id === id);
  if (!existing) {
    return undefined;
  }

  const updated = updater(existing);
  await writeSnapshot({
    ...snapshot,
    submissions: snapshot.submissions.map((submission) =>
      submission.id === id ? updated : submission,
    ),
  });

  return updated;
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

async function readSnapshot(): Promise<PoiSubmissionStoreSnapshot> {
  const storePath = resolveStorePath();

  try {
    const source = await readFile(storePath, 'utf8');
    const parsed = JSON.parse(source) as PoiSubmissionStoreSnapshot;
    return {
      version: 1,
      submissions: Array.isArray(parsed.submissions)
        ? parsed.submissions.map(normalizeStoredPoiSubmission)
        : [],
    };
  } catch (error) {
    if (!isMissingFileError(error)) {
      // 仓储损坏或不可读时仍按空快照降级，但必须留下日志，避免图片路由全站静默 404。
      console.warn('[poi-submission-store] 读取投稿仓储失败，已按空快照处理。', storePath, error);
    }
    return emptySnapshot;
  }
}

function isMissingFileError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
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

async function writeSnapshot(snapshot: PoiSubmissionStoreSnapshot): Promise<void> {
  const storePath = resolveStorePath();
  await mkdir(path.dirname(storePath), { recursive: true });
  await writeFile(storePath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  storeRevision += 1;
}

function resolveStorePath(): string {
  const config = readRuntimeConfig();
  return path.isAbsolute(config.poiSubmissionStorePath)
    ? config.poiSubmissionStorePath
    : path.join(/*turbopackIgnore: true*/ process.cwd(), config.poiSubmissionStorePath);
}
