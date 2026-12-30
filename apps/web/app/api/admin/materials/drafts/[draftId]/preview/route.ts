import { NextRequest, NextResponse } from 'next/server';
import { requireYctAdmin } from '../../../../../../../lib/admin-auth';
import { prepareAdminMaterialDraftPreview } from '../../../../../../../lib/material-workflow';

interface RouteContext {
  params: Promise<{
    draftId: string;
  }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }
  const { draftId } = await context.params;
  const result = await prepareAdminMaterialDraftPreview({ draftId });
  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.error ?? 'material_preview_failed',
        message: result.message ?? '物料预览生成失败。',
      },
      { status: result.status ?? 400 },
    );
  }
  if (!result.png || !result.widthPx || !result.heightPx) {
    return NextResponse.json(
      { error: 'material_preview_unavailable', message: '物料预览结果不可用。' },
      { status: 500 },
    );
  }
  return new NextResponse(new Uint8Array(result.png), {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'no-store',
      'X-Yct-Material-Preview-Width': String(result.widthPx),
      'X-Yct-Material-Preview-Height': String(result.heightPx),
    },
  });
}
