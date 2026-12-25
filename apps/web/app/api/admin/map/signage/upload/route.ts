import { NextRequest, NextResponse } from 'next/server';
import { mapSignageAssetUploadSchema } from '@yct/schemas';
import { requireYctAdmin } from '../../../../../../lib/admin-auth';
import { createDraftMapSignageAsset } from '../../../../../../lib/map-signage-workflow';
import { uploadPoiSubmissionImage } from '../../../../../../lib/poi-submission-image-workflow';
import { getStoredSignageImageDimensions } from '../../../../../../lib/map-signage-image-metadata';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) return admin.response;
  const form = await request.formData();
  const file = form.get('file');
  if (!(file instanceof File)) return NextResponse.json({ error: 'missing_file' }, { status: 400 });
  const metadata = mapSignageAssetUploadSchema.safeParse({
    title: form.get('title'),
    kind: form.get('kind'),
  });
  if (!metadata.success)
    return NextResponse.json(
      { error: 'invalid_signage_metadata', issues: metadata.error.issues },
      { status: 400 },
    );
  const mimeType = file.type.toLowerCase();
  if (
    !['image/png', 'image/jpeg', 'image/webp'].includes(mimeType) ||
    file.size <= 0 ||
    file.size > 8 * 1024 * 1024
  ) {
    return NextResponse.json(
      { error: 'invalid_signage_image', message: '标志图片只支持 8MB 以内 PNG、JPEG 或 WebP。' },
      { status: 400 },
    );
  }
  const upload = await uploadPoiSubmissionImage({
    actorId: admin.ldpassUserId,
    actorType: 'admin',
    fileName: file.name,
    mimeType,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
  if (!upload.ok || !upload.image)
    return NextResponse.json(upload, { status: upload.status ?? 400 });
  try {
    const image = await getStoredSignageImageDimensions(upload.image.fileName);
    const result = await createDraftMapSignageAsset({
      actorId: admin.ldpassUserId,
      title: metadata.data.title,
      kind: metadata.data.kind,
      imageUrl: `/api/map/signage-images/${upload.image.fileName}`,
      pixelWidth: image.pixelWidth,
      pixelHeight: image.pixelHeight,
      sha256: upload.image.sha256,
    });
    return NextResponse.json(
      { asset: result.asset, snapshotRevision: result.snapshot.revision, created: result.created },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    return NextResponse.json(
      {
        error: 'invalid_signage_image',
        message: error instanceof Error ? error.message : '无法读取标志图片尺寸',
      },
      { status: 400 },
    );
  }
}
