import { NextRequest, NextResponse } from 'next/server';
import { contentAssetBatchReviewSchema } from '@yct/schemas';
import { requireYctAdmin } from '../../../../../../lib/admin-auth';
import { reviewContentAsset } from '../../../../../../lib/content-asset-workflow';
import { formatValidationErrorMessage } from '../../../../../../lib/validation-error-message';

export async function POST(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) return admin.response;

  const parsed = contentAssetBatchReviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_content_asset_batch_review',
        message: formatValidationErrorMessage('素材批量审核参数不符合要求', parsed.error),
        issues: parsed.error.issues,
      },
      { status: 400 },
    );
  }

  const { assetIds, decision, reason } = parsed.data;
  const failed: Array<{ assetId: string; message: string }> = [];
  // 素材仓储按整份快照写入，不能并行执行单条审核。
  for (const assetId of assetIds) {
    try {
      const result = await reviewContentAsset({
        assetId,
        actorId: admin.ldpassUserId,
        decision,
        reason,
      });
      if (!result.ok) failed.push({ assetId, message: result.message ?? '素材审核失败。' });
    } catch {
      failed.push({ assetId, message: '审核结果未确认，请刷新后核对。' });
    }
  }
  return NextResponse.json({
    ok: true,
    decision,
    reviewedCount: assetIds.length - failed.length,
    failed,
  });
}
