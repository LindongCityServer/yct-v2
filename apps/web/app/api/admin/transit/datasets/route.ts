import { NextRequest, NextResponse } from 'next/server';
import { transitDataImportSchema } from '@yct/schemas';
import { requireYctAdmin } from '../../../../../lib/admin-auth';
import { readLegacyTransitSnapshot } from '../../../../../lib/legacy-transit';
import { findTransitDataRevision } from '../../../../../lib/transit-data-store';
import {
  importLegacyTransitDataRevision,
  listAdminTransitDataRevisions,
} from '../../../../../lib/transit-data-workflow';
import { formatValidationErrorMessage } from '../../../../../lib/validation-error-message';

export async function GET(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }

  // 几何工作台需要站点及同版本各线的共站信息，但不需要其余版本或旧站回源。
  const revisionId = request.nextUrl.searchParams.get('editorRevisionId');
  if (revisionId !== null) {
    const revision = await findTransitDataRevision(revisionId);
    return revision
      ? NextResponse.json({ revision })
      : NextResponse.json({ message: '找不到需要编辑的交通数据版本。' }, { status: 404 });
  }
  if (request.nextUrl.searchParams.get('editorLegacyDetails') === '1') {
    const legacy = await readLegacyTransitSnapshot();
    if (legacy.meta.sourceStatus === 'unavailable') {
      return NextResponse.json({ message: '旧站设施暂不可用。' }, { status: 503 });
    }
    return NextResponse.json({ items: legacy.snapshot?.stationDetails ?? [] });
  }

  const revisions = await listAdminTransitDataRevisions();
  return NextResponse.json({
    items: revisions,
  });
}

export async function POST(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }

  const body = await request.json().catch(() => ({}));
  const parsed = transitDataImportSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_transit_import',
        message: formatValidationErrorMessage('交通数据导入参数不符合要求', parsed.error),
        issues: parsed.error.issues,
      },
      { status: 400 },
    );
  }

  const result = await importLegacyTransitDataRevision({
    actorId: admin.ldpassUserId,
    sourceProviderId: parsed.data.sourceProviderId,
  });
  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.error,
        message: result.message,
      },
      { status: result.status ?? 500 },
    );
  }

  return NextResponse.json(result.revision, { status: 201 });
}
