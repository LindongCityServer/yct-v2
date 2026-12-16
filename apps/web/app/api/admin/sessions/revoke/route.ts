import { NextRequest, NextResponse } from 'next/server';
import { isAdminEmergencyRequest } from '../../../../../lib/admin-emergency-auth';
import { requireYctAdmin } from '../../../../../lib/admin-auth';
import { endYctSession } from '../../../../../lib/auth-workflow';
import { revokeSessionsForLdpassUserWithAudit } from '../../../../../lib/session-admin';
import {
  readYctServerSession,
  revokeYctServerSession,
} from '../../../../../lib/yct-server-session-store';

export const dynamic = 'force-dynamic';

/**
 * 管理端即时吊销本地会话。
 *
 * 会话 Cookie 有效期 7 天，敏感操作虽然有 60 秒复核兜底，
 * 但账号被盗/离职时仍需要让管理员立刻把所有会话打掉。
 * 传入 `ldpassUserId` 吊销该用户全部会话，传入 `sessionId` 只吊销单个会话。
 *
 * 应急路径：ldpass 不可达时 Cookie 管理员会被复核拦住，
 * 此时可用 `x-yct-admin-emergency-token`（YCT_ADMIN_EMERGENCY_TOKEN）
 * 直接调用本接口；该令牌只授权吊销，不授予其他后台能力。
 */
export async function POST(request: NextRequest) {
  const emergency = isAdminEmergencyRequest(request);
  let actorLdpassUserId: string | undefined;
  let isSuperAdmin = true;

  if (!emergency) {
    const admin = await requireYctAdmin(request);
    if (!admin.ok) {
      return admin.response;
    }
    actorLdpassUserId = admin.ldpassUserId;
    isSuperAdmin = admin.membership.role === 'super_admin';
  }

  const actor = emergency ? 'emergency_token' : `admin:${actorLdpassUserId}`;

  const body = (await request.json().catch(() => ({}))) as {
    ldpassUserId?: unknown;
    sessionId?: unknown;
  };
  const ldpassUserId = typeof body.ldpassUserId === 'string' ? body.ldpassUserId.trim() : '';
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';

  if (!ldpassUserId && !sessionId) {
    return NextResponse.json(
      {
        error: 'invalid_session_revocation',
        message: '请提供 ldpassUserId 或 sessionId。',
      },
      { status: 400 },
    );
  }

  if (sessionId) {
    const session = await readYctServerSession(sessionId);
    if (session && !isSuperAdmin && session.ldpassSession.user?.id !== actorLdpassUserId) {
      return NextResponse.json(
        {
          error: 'super_admin_required',
          message: '只有超级管理员可以吊销其他用户的会话。',
        },
        { status: 403 },
      );
    }

    if (session) {
      await endYctSession({ snapshot: session.snapshot, reason: 'system' });
    }
    const revoked = await revokeYctServerSession(sessionId);
    console.warn('管理端吊销本地会话：', {
      scope: 'session',
      sessionId,
      targetLdpassUserId: session?.ldpassSession.user?.id,
      actor,
      revoked,
    });
    return NextResponse.json({ scope: 'session', revoked });
  }

  if (!isSuperAdmin && ldpassUserId !== actorLdpassUserId) {
    return NextResponse.json(
      {
        error: 'super_admin_required',
        message: '只有超级管理员可以吊销其他用户的会话。',
      },
      { status: 403 },
    );
  }

  const revoked = await revokeSessionsForLdpassUserWithAudit({ ldpassUserId, actor });
  return NextResponse.json({ scope: 'user', revoked });
}
