import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requireYctAdmin } from '../../../../../lib/admin-auth';
import {
  findAdminApiTokenById,
  getAdminApiTokenStatus,
  revokeAdminApiToken,
  toAdminApiTokenSummary,
} from '../../../../../lib/admin-api-token-store';
import { publishDomainEvent } from '../../../../../lib/app-event-bus';

export const dynamic = 'force-dynamic';

export async function DELETE(
  request: NextRequest,
  { params }: Readonly<{ params: Promise<{ tokenId: string }> }>,
) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }
  const { tokenId } = await params;
  const record = await findAdminApiTokenById(decodeSegment(tokenId));
  if (!record) {
    return NextResponse.json(
      { error: 'admin_api_token_not_found', message: 'Token 不存在。' },
      { status: 404 },
    );
  }
  if (record.ownerLdpassUserId !== admin.ldpassUserId && admin.membership.role !== 'super_admin') {
    return NextResponse.json(
      {
        error: 'forbidden',
        message: '只能撤销自己生成的 Token；其他管理员的 Token 需要超级管理员操作。',
      },
      { status: 403 },
    );
  }
  const revoked = await revokeAdminApiToken({
    id: record.id,
    actorId: admin.ldpassUserId,
  });
  if (!revoked) {
    return NextResponse.json(
      { error: 'admin_api_token_not_found', message: 'Token 不存在。' },
      { status: 404 },
    );
  }
  await publishDomainEvent({
    eventId: `event_${randomUUID()}`,
    type: 'AdminApiTokenRevoked',
    occurredAt: revoked.revokedAt ?? new Date().toISOString(),
    actor: { type: 'admin', id: admin.ldpassUserId },
    payload: {
      tokenId: revoked.id,
      ownerLdpassUserId: revoked.ownerLdpassUserId,
      revokedBy: admin.ldpassUserId,
    },
  }).catch(() => undefined);
  return NextResponse.json({
    item: {
      ...toAdminApiTokenSummary(revoked),
      status: getAdminApiTokenStatus(revoked),
    },
  });
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
