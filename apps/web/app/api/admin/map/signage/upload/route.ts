import { NextRequest, NextResponse } from 'next/server';
import { mapSignageAssetUploadSchema } from '@yct/schemas';
import { requireYctAdmin } from '../../../../../../lib/admin-auth';
import { InvalidSignageImageError } from '../../../../../../lib/map-signage-image-metadata';
import {
  discardMapSignageImageFile,
  storeMapSignageImageFile,
} from '../../../../../../lib/map-signage-image-store';
import { createDraftMapSignageAsset } from '../../../../../../lib/map-signage-workflow';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) return admin.response;
  const form = await request.formData().catch(() => undefined);
  if (!form) return NextResponse.json({ error: 'invalid_form_data' }, { status: 400 });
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
  let stored: Awaited<ReturnType<typeof storeMapSignageImageFile>> | undefined;
  try {
    stored = await storeMapSignageImageFile(file);
    const result = await createDraftMapSignageAsset({
      actorId: admin.ldpassUserId,
      title: metadata.data.title,
      kind: metadata.data.kind,
      imageUrl: stored.imageUrl,
      pixelWidth: stored.pixelWidth,
      pixelHeight: stored.pixelHeight,
      sha256: stored.sha256,
    });
    return NextResponse.json(
      { asset: result.asset, snapshotRevision: result.snapshot.revision, created: result.created },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    // 资产没写成功时清掉本次刚落盘的图片，避免仓储与图片目录各留一半。
    if (stored?.created) await discardMapSignageImageFile(stored.imageUrl);
    if (error instanceof InvalidSignageImageError) {
      return NextResponse.json(
        { error: 'invalid_signage_image', message: error.message },
        { status: 400 },
      );
    }
    console.error('[map-signage-upload] failed to store signage asset', error);
    return NextResponse.json(
      { error: 'signage_upload_failed', message: '无法保存标志图片，请稍后重试。' },
      { status: 500 },
    );
  }
}
