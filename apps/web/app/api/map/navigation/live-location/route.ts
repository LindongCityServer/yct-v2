import { NextRequest, NextResponse } from 'next/server';
import { resolveVerifiedServerAccount } from '../../../../../lib/assistant/current-location';
import { markResponseNoStore } from '../../../../../lib/http-cache';
import {
  buildLiveLocation,
  type LiveLocationFreshness,
} from '../../../../../lib/map-navigation/live-location';
import { syncLivePlayerLocations } from '../../../../../lib/player-location-workflow';
import { readRuntimeConfig } from '../../../../../lib/runtime-config';
import { readYctServerSession } from '../../../../../lib/yct-server-session-store';
import {
  resolveYctSessionCookie,
  yctEmbedSessionCookieName,
  yctSessionCookieName,
} from '../../../../../lib/yct-session';

export const dynamic = 'force-dynamic';

type LiveLocationAccess =
  | { ok: true; serverAccountName: string }
  | {
      ok: false;
      status: 401 | 403;
      code: 'login_required' | 'binding_required';
      message: string;
    };

/**
 * 导航实时位置窄接口（仅本人一条）。
 *
 * - 只允许当前登录且已验证服务器账号的会话访问，不返回其他玩家或头像；
 * - 权限只认“已验证服务器账号”，不使用地图公开接口里的 isCurrentAccount；
 * - 位置同步走 BDSLM 短缓存路径，不等待外部 Bedrock 探测；响应一律 no-store。
 */
export async function GET(request: NextRequest) {
  const access = await resolveLiveLocationAccess(request);
  if (!access.ok) {
    return markResponseNoStore(
      NextResponse.json(
        { error: { code: access.code, message: access.message } },
        { status: access.status },
      ),
    );
  }

  const config = readRuntimeConfig();
  const freshness: LiveLocationFreshness = {
    warnAfterMs: config.liveNavigationStaleWarnMs,
    staleAfterMs: config.liveNavigationStaleMs,
  };

  try {
    const syncResult = await syncLivePlayerLocations();
    return markResponseNoStore(
      NextResponse.json({
        live: buildLiveLocation({
          playerName: access.serverAccountName,
          locations: syncResult.snapshot.locations,
          sourceStatus: syncResult.status,
          nowMs: Date.now(),
          freshness,
        }),
      }),
    );
  } catch {
    // 同步/存储意外失败也按 unavailable 返回：既不把旧位置标成 ready，也不泄露内部错误。
    return markResponseNoStore(
      NextResponse.json({
        live: buildLiveLocation({
          playerName: access.serverAccountName,
          locations: [],
          sourceStatus: 'unavailable',
          nowMs: Date.now(),
          freshness,
        }),
      }),
    );
  }
}

async function resolveLiveLocationAccess(request: NextRequest): Promise<LiveLocationAccess> {
  const serverAccountName = await resolveVerifiedServerAccount(request);
  if (serverAccountName) {
    return { ok: true, serverAccountName };
  }

  // resolveVerifiedServerAccount 对“未登录”和“已登录但未绑定/未验证”都返回 undefined；
  // 这里只再读一次登录态来区分 401 与 403，权限判定仍以已验证服务器账号为准。
  if (await hasAuthenticatedYctSession(request)) {
    return {
      ok: false,
      status: 403,
      code: 'binding_required',
      message: '当前账号还没有绑定并验证服务器账号，无法读取实时位置。',
    };
  }
  return {
    ok: false,
    status: 401,
    code: 'login_required',
    message: '查看实时位置需要先登录临东通账号。',
  };
}

async function hasAuthenticatedYctSession(request: NextRequest): Promise<boolean> {
  try {
    const { sessionId } = resolveYctSessionCookie({
      standardSessionId: request.cookies.get(yctSessionCookieName)?.value,
      embeddedSessionId: request.cookies.get(yctEmbedSessionCookieName)?.value,
    });
    const serverSession = await readYctServerSession(sessionId);
    const session = serverSession?.ldpassSession;
    return Boolean(session?.authenticated && session.user);
  } catch {
    return false;
  }
}
