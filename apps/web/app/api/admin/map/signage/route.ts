import { NextRequest, NextResponse } from 'next/server';
import { mapSignageUpdateSchema } from '@yct/schemas';
import { requireYctAdmin } from '../../../../../lib/admin-auth';
import { getMapSignageSnapshot, updateMapSignage } from '../../../../../lib/map-signage-workflow';
import { formatValidationErrorMessage } from '../../../../../lib/validation-error-message';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) return admin.response;
  return NextResponse.json({ snapshot: await getMapSignageSnapshot() });
}

export async function PUT(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) return admin.response;
  const parsed = mapSignageUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_map_signage_update',
        message: formatValidationErrorMessage('方向标志数据不符合要求', parsed.error),
        issues: parsed.error.issues,
      },
      { status: 400 },
    );
  }
  const result = await updateMapSignage({ actorId: admin.ldpassUserId, update: parsed.data });
  if (!result.ok) {
    return NextResponse.json(
      {
        error:
          result.reason === 'revision_conflict'
            ? 'map_signage_revision_conflict'
            : 'invalid_map_signage_reference',
        message:
          result.reason === 'revision_conflict'
            ? '方向标志数据已被其他管理员更新，请刷新后重试。'
            : (result.message ?? '标志资产、摆放或路口关联无效。'),
        snapshot: result.snapshot,
      },
      { status: result.reason === 'revision_conflict' ? 409 : 400 },
    );
  }
  return NextResponse.json({ snapshot: result.snapshot });
}
