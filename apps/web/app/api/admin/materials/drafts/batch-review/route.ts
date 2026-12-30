import { NextRequest, NextResponse } from 'next/server';
import { materialBatchReviewSchema } from '@yct/schemas';
import { requireYctAdmin } from '../../../../../../lib/admin-auth';
import { reviewManualMaterialDrafts } from '../../../../../../lib/material-workflow';
import { formatValidationErrorMessage } from '../../../../../../lib/validation-error-message';

export async function POST(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        error: 'invalid_material_batch_review',
        message: '批量审核参数不符合要求：请求体不是有效的 JSON。',
        issues: [],
      },
      { status: 400 },
    );
  }
  const parsed = materialBatchReviewSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_material_batch_review',
        message: formatValidationErrorMessage('批量审核参数不符合要求', parsed.error, {
          fieldLabels: {
            draftIds: '草稿列表',
            decision: '审核结果',
            reason: '审核原因',
          },
        }),
        issues: parsed.error.issues,
      },
      { status: 400 },
    );
  }
  const result = await reviewManualMaterialDrafts({
    draftIds: parsed.data.draftIds,
    decision: parsed.data.decision,
    reason: parsed.data.reason,
    actorId: admin.ldpassUserId,
  });
  return NextResponse.json({
    ok: true,
    decision: result.decision,
    reviewed: result.reviewed,
    reviewedCount: result.reviewed.length,
    failed: result.failed,
  });
}
