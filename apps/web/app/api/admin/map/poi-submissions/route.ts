import { NextRequest, NextResponse } from 'next/server';
import type { PoiSubmission } from '@yct/contracts';
import { poiSubmissionAdminCreateSchema } from '@yct/schemas';
import { requireYctAdmin } from '../../../../../lib/admin-auth';
import { findPoiCategory, readPoiCategories } from '../../../../../lib/poi-categories';
import {
  readPoiSubmissionImageMetadataByPublicPath,
  type StoredPoiSubmissionImageMetadata,
} from '../../../../../lib/poi-submission-image-store';
import {
  createPoiSubmissionByAdmin,
  listAdminPoiSubmissions,
} from '../../../../../lib/poi-submission-workflow';
import { listYctUserLinks } from '../../../../../lib/yct-user-link-store';
import { formatValidationErrorMessage } from '../../../../../lib/validation-error-message';

type AdminPoiSubmissionResponse = PoiSubmission & {
  imageMetadataByUrl?: Record<string, StoredPoiSubmissionImageMetadata>;
};

export async function GET(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }

  const [submissions, users] = await Promise.all([listAdminPoiSubmissions(), listYctUserLinks()]);
  const items = await Promise.all(submissions.map(withImageMetadata));
  return NextResponse.json({
    items,
    actors: users.map((user) => ({
      ldpassUserId: user.ldpassUserId,
      displayName: user.usernameSnapshot || user.serverAccountNameSnapshot || user.ldpassUserId,
    })),
  });
}

export async function POST(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }

  const parsed = poiSubmissionAdminCreateSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_poi_submission_create',
        message: formatValidationErrorMessage('新增 POI 内容不符合要求', parsed.error),
        issues: parsed.error.issues,
      },
      { status: 400 },
    );
  }

  const categories = await readPoiCategories().catch(() => []);
  if (!findPoiCategory(categories, parsed.data.categoryId)) {
    return NextResponse.json(
      { error: 'unknown_poi_category', message: '请选择存在的 POI 分类。' },
      { status: 400 },
    );
  }

  const result = await createPoiSubmissionByAdmin({
    actorId: admin.ldpassUserId,
    asDraft: parsed.data.asDraft,
    title: parsed.data.title,
    categoryId: parsed.data.categoryId,
    iconFileName: parsed.data.iconFileName || undefined,
    description: parsed.data.description,
    href: parsed.data.href || undefined,
    imageUrls: parsed.data.imageUrls,
    imageUrl: parsed.data.imageUrl || undefined,
    geometry: parsed.data.geometry,
    spatial: parsed.data.spatial,
    parentMarkerId: parsed.data.parentMarkerId || undefined,
    floorLabel: parsed.data.floorLabel || undefined,
    boundRegionMarkerIds: parsed.data.boundRegionMarkerIds,
    openingHours: parsed.data.openingHours || undefined,
    address: parsed.data.address || undefined,
    addressRoadMarkerId: parsed.data.addressRoadMarkerId || undefined,
    accessPathMarkerId: parsed.data.accessPathMarkerId || undefined,
    facilities: parsed.data.facilities,
  });
  if (!result.ok) {
    return NextResponse.json(result, { status: result.status ?? 400 });
  }

  return NextResponse.json(result.submission, { status: 201 });
}

async function withImageMetadata(submission: PoiSubmission): Promise<AdminPoiSubmissionResponse> {
  const imageUrls = submission.imageUrls ?? (submission.imageUrl ? [submission.imageUrl] : []);
  if (imageUrls.length === 0) {
    return submission;
  }

  try {
    const metadataEntries = await Promise.all(
      imageUrls.map(
        async (imageUrl) =>
          [imageUrl, await readPoiSubmissionImageMetadataByPublicPath(imageUrl)] as const,
      ),
    );
    const imageMetadataByUrl = Object.fromEntries(
      metadataEntries.filter((entry): entry is [string, StoredPoiSubmissionImageMetadata] =>
        Boolean(entry[1]),
      ),
    );
    return Object.keys(imageMetadataByUrl).length > 0
      ? { ...submission, imageMetadataByUrl }
      : submission;
  } catch {
    return submission;
  }
}
