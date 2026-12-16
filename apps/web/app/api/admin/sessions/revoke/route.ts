import { NextRequest, NextResponse } from 'next/server';
import { requireYctAdmin } from '../../../../../lib/admin-auth';
import { endYctSession } from '../../../../../lib/auth-workflow';
import {
  readYctServerSession,
  revokeYctServerSession,
  revokeYctServerSessionsForLdpassUser,
} from '../../../../../lib/yct-server-session-store';

export const dynamic = 'force-dynamic';

/**
 * 管理端即时吊销本地会话。
 *
 * 会话 Cookie 有效期 7 天，敏感操作虽然有 60 秒复核兜底，
 * 但账号被盗/离职时仍需要让管理员立刻把所有会话打掉。
 * 传入 `ldpassUserId` 吊销该用户全部会话，传入 `sessionId` 只吊销单个会话。
 */
export async function POST(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }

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

  const isSuperAdmin = admin.membership.role === 'super_admin';

  if (sessionId) {
    const session = await readYctServerSession(sessionId);
    if (session && !isSuperAdmin && session.ldpassSession.user?.id !== admin.ldpassUserId) {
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
      actorLdpassUserId: admin.ldpassUserId,
      revoked,
    });
    return NextResponse.json({ scope: 'session', revoked });
  }

  if (!isSuperAdmin && ldpassUserId !== admin.ldpassUserId) {
    return NextResponse.json(
      {
        error: 'super_admin_required',
        message: '只有超级管理员可以吊销其他用户的会话。',
      },
      { status: 403 },
    );
  }

  const revoked = await revokeYctServerSessionsForLdpassUser(ldpassUserId);
  console.warn('管理端批量吊销本地会话：', {
    scope: 'user',
    ldpassUserId,
    revoked,
    actorLdpassUserId: admin.ldpassUserId,
  });
  return NextResponse.json({ scope: 'user', revoked });
}
