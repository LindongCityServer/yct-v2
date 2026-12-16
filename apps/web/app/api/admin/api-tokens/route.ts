import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import type {
  AdminApiTokenCreateResponse,
  AdminApiTokenListResponse,
  AdminApiTokenListItem,
  YctAdminRole,
} from '@yct/contracts';
import { adminApiTokenCreateSchema } from '@yct/schemas';
import { requireYctAdmin } from '../../../../lib/admin-auth';
import {
  createAdminApiToken,
  getAdminApiTokenStatus,
  listAdminApiTokens,
  normalizeTokenName,
  toAdminApiTokenSummary,
} from '../../../../lib/admin-api-token-store';
import { findActiveAdminByLdpassUserId } from '../../../../lib/admin-membership-store';
import { readAdminMembershipDirectory } from '../../../../lib/admin-membership-workflow';
import { publishDomainEvent } from '../../../../lib/app-event-bus';
import { findYctUserLinkByLdpassUserId } from '../../../../lib/yct-user-link-store';
import { formatValidationErrorMessage } from '../../../../lib/validation-error-message';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }
  const url = new URL(request.url);
  const canManageOthers = admin.membership.role === 'super_admin';
  const requestedScope = url.searchParams.get('scope');
  const requestedOwner = url.searchParams.get('owner')?.trim();
  const wantsAll = requestedScope === 'all';

  if (!canManageOthers) {
    if (wantsAll || (requestedOwner && requestedOwner !== admin.ldpassUserId)) {
      return NextResponse.json(
        {
          error: 'super_admin_required',
          message: '只有超级管理员可以查看其他管理员的 Token。',
        },
        { status: 403 },
      );
    }
  }

  const ownerLdpassUserId = wantsAll ? undefined : requestedOwner || admin.ldpassUserId;
  const [records, viewerLink] = await Promise.all([
    listAdminApiTokens({ ownerLdpassUserId }),
    findYctUserLinkByLdpassUserId(admin.ldpassUserId).catch(() => undefined),
  ]);
  const items: AdminApiTokenListItem[] = records.map((record) => ({
    ...toAdminApiTokenSummary(record),
    status: getAdminApiTokenStatus(record),
  }));
  const viewerServerAccountName = viewerLink?.serverAccountNameSnapshot?.trim();
  const response: AdminApiTokenListResponse = {
    items,
    viewer: {
      ldpassUserId: admin.ldpassUserId,
      username: admin.username,
      role: admin.membership.role,
      ...(viewerServerAccountName ? { serverAccountName: viewerServerAccountName } : {}),
      ...(viewerLink ? { serverAccountVerified: viewerLink.serverAccountVerifiedSnapshot } : {}),
    },
    canManageOthers,
    scope: wantsAll ? 'all' : 'self',
  };
  return NextResponse.json(response);
}

export async function POST(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }
  const parsed = adminApiTokenCreateSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_admin_api_token_create',
        message: formatValidationErrorMessage('Token 创建参数不符合要求', parsed.error),
        issues: parsed.error.issues,
      },
      { status: 400 },
    );
  }

  const requestedOwner = parsed.data.ownerLdpassUserId;
  const creatingForSelf = !requestedOwner || requestedOwner === admin.ldpassUserId;
  if (creatingForSelf && admin.ldpassUserId === 'remote-admin-api') {
    return NextResponse.json(
      {
        error: 'admin_owner_required',
        message:
          '全局引导 Token 不是真实管理员，请指定 ownerLdpassUserId 为实际管理员创建个人 Token。',
      },
      { status: 400 },
    );
  }
  if (!creatingForSelf && admin.membership.role !== 'super_admin') {
    return NextResponse.json(
      {
        error: 'super_admin_required',
        message: '只有超级管理员可以替其他管理员创建 Token。',
      },
      { status: 403 },
    );
  }

  const ownerResult = creatingForSelf
    ? ({
        ok: true,
        owner: {
          ldpassUserId: admin.ldpassUserId,
          username: admin.username,
          role: admin.membership.role,
          source: (admin.membership.id.startsWith('ldpass_admin_') ? 'ldpass' : 'local') as
            'ldpass' | 'local',
        },
      } as const)
    : await resolveTargetOwner(requestedOwner);
  if (!ownerResult.ok) {
    return NextResponse.json(
      { error: ownerResult.error, message: ownerResult.message },
      { status: ownerResult.status },
    );
  }

  const { record, token } = await createAdminApiToken({
    name: normalizeTokenName(parsed.data.name),
    owner: ownerResult.owner,
    createdBy: admin.ldpassUserId,
    expiresInDays: parsed.data.expiresInDays ?? 0,
  });
  await publishDomainEvent({
    eventId: `event_${randomUUID()}`,
    type: 'AdminApiTokenCreated',
    occurredAt: record.createdAt,
    actor: { type: 'admin', id: admin.ldpassUserId },
    payload: {
      tokenId: record.id,
      name: record.name,
      ownerLdpassUserId: record.ownerLdpassUserId,
      ownerUsername: record.ownerUsername,
      createdBy: record.createdBy,
      ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
    },
  }).catch(() => undefined);

  const response: AdminApiTokenCreateResponse = {
    item: {
      ...toAdminApiTokenSummary(record),
    },
    token,
  };
  return NextResponse.json(response, { status: 201 });
}

async function resolveTargetOwner(ldpassUserId: string): Promise<
  | {
      ok: true;
      owner: {
        ldpassUserId: string;
        username: string;
        role: YctAdminRole;
        source: 'local' | 'ldpass';
      };
    }
  | { ok: false; status: number; error: string; message: string }
> {
  const directory = await readAdminMembershipDirectory();
  const user = directory.users.find((item) => item.ldpassUserId === ldpassUserId);
  const membership = await findActiveAdminByLdpassUserId(ldpassUserId);
  if (membership?.status === 'active') {
    return {
      ok: true,
      owner: {
        ldpassUserId,
        username: user?.usernameSnapshot ?? ldpassUserId,
        role: membership.role,
        source: membership.id.startsWith('ldpass_admin_') ? 'ldpass' : 'local',
      },
    };
  }
  if (!user) {
    return {
      ok: false,
      status: 404,
      error: 'admin_owner_not_found',
      message: '目标管理员不存在或尚未登录过雨城通。',
    };
  }
  return {
    ok: false,
    status: 409,
    error: 'admin_owner_not_active',
    message: '目标管理员当前不是有效管理员，请先授予权限。',
  };
}
