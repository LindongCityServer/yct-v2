import { NextRequest, NextResponse } from 'next/server';
import { LdpassIdentityProvider } from '@yct/adapters';
import { ensureYctUserLinkForLdpassSession, endYctSession } from './auth-workflow';
import {
  LdpassSessionRevalidationTimeoutError,
  decideSessionRevalidation,
  evaluateLdpassSessionRevalidation,
  ldpassSessionCookieName,
  withLdpassRevalidationTimeout,
} from './ldpass-session-revalidation';
import { isLocalAdminUser, resolveServerAccountVerified } from './local-admin';
import { isSameOriginDocumentRequest } from './request-site-url';
import { readRuntimeConfig } from './runtime-config';
import {
  type StoredYctServerSession,
  markYctServerSessionRevalidated,
  readYctServerSession,
  readYctServerSessionRevalidatedAt,
  readYctSessionLdpassToken,
  revokeYctServerSession,
} from './yct-server-session-store';
import {
  resolveYctSessionCookie,
  yctEmbedSessionCookieName,
  yctSessionCookieName,
} from './yct-session';

export type WritableUserAuthResult =
  | {
      ok: true;
      userId: string;
      ldpassUserId: string;
      username: string;
      serverAccountVerified: boolean;
      serverAccountName?: string | null;
    }
  | {
      ok: false;
      response: NextResponse;
    };

export interface ActiveLdpassUserOptions {
  /**
   * 敏感操作（乘车码、物料导出、POI 投稿等）开启后，
   * 最多每 60 秒回查一次临东通，登出/停用/会话撤销会立即失效本地会话。
   */
  revalidate?: boolean;
}

export async function requireActiveLdpassUser(
  request: NextRequest,
  options: ActiveLdpassUserOptions = {},
): Promise<WritableUserAuthResult> {
  try {
    const { sessionId, fromEmbeddedCookie } = resolveYctSessionCookie({
      standardSessionId: request.cookies.get(yctSessionCookieName)?.value,
      embeddedSessionId: request.cookies.get(yctEmbedSessionCookieName)?.value,
    });

    if (fromEmbeddedCookie && !isSameOriginDocumentRequest(request, readRuntimeConfig().siteUrl)) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: 'cross_site_request_blocked',
            message: '嵌入会话只能由本站页面发起写操作。',
          },
          { status: 403 },
        ),
      };
    }

    const serverSession = await readYctServerSession(sessionId);
    const session = serverSession?.ldpassSession;

    if (!serverSession || !session?.authenticated || !session.user) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: 'unauthorized',
            message: '需要先使用临东通登录。',
          },
          { status: 401 },
        ),
      };
    }

    if (options.revalidate) {
      const rejected = await revalidateSensitiveLdpassSession({
        request,
        sessionId,
        serverSession,
        fromEmbeddedCookie,
      });
      if (rejected) {
        return { ok: false, response: rejected };
      }
    }

    const userLink = await ensureYctUserLinkForLdpassSession(session);

    return {
      ok: true,
      userId: userLink?.id ?? `yct_user_${session.user.id}`,
      ldpassUserId: session.user.id,
      username: session.user.username,
      // 本地管理员在开发环境中直接视为已验证服务器账号。
      serverAccountVerified: resolveServerAccountVerified(session.user),
      serverAccountName: session.user.serverAccountName,
    };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: 'ldpass_session_unavailable',
          message: '无法读取临东通会话。',
        },
        { status: 502 },
      ),
    };
  }
}

export async function requireVerifiedLdpassUser(
  request: NextRequest,
  options: ActiveLdpassUserOptions = {},
): Promise<WritableUserAuthResult> {
  const result = await requireActiveLdpassUser(request, options);
  if (!result.ok) {
    return result;
  }

  if (!result.serverAccountVerified) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: 'server_account_not_verified',
          message: '投稿公开 POI 需要先验证服务器账号。',
        },
        { status: 403 },
      ),
    };
  }

  return result;
}

/**
 * 敏感操作前的临东通复核，供用户侧与管理端鉴权共用。
 *
 * - 读不到 `ldpass_session`：只要求重新登录，**不吊销**本地会话（可恢复）；
 * - 临东通明确返回未认证 / 用户不一致：视为授权已撤销，吊销本地会话；
 * - 回查超时（≤3s）或网络失败：返回 503，不放行敏感写。
 */
export async function revalidateSensitiveLdpassSession(input: {
  request: NextRequest;
  sessionId?: string;
  serverSession: StoredYctServerSession;
  fromEmbeddedCookie: boolean;
  /** 仅测试注入；生产固定使用 3 秒上限。 */
  timeoutMs?: number;
}): Promise<NextResponse | null> {
  const config = readRuntimeConfig();
  const ldpassSession = input.serverSession.ldpassSession;
  const ldpassUser = ldpassSession.user;
  // 优先用浏览器带来的父域 Cookie；嵌入 iframe 里第三方 Cookie 被拦截时，
  // 回退到登录时抄存在进程内存的令牌（不落盘），避免敏感写永久 401。
  const requestCookie = input.request.cookies.get(ldpassSessionCookieName)?.value?.trim();
  const ldpassCookie = requestCookie ?? readYctSessionLdpassToken(input.sessionId);
  const decision = decideSessionRevalidation({
    ldpassConfigured: Boolean(config.ldpassBaseUrl && config.ldpassClientId),
    localAdmin: isLocalAdminUser(ldpassUser),
    fromEmbeddedCookie: input.fromEmbeddedCookie,
    hasLdpassSessionCookie: Boolean(ldpassCookie),
    // 复核时间戳只存在进程内存，不写会话 JSON（见 #76 复审 H1）。
    revalidatedAt: readYctServerSessionRevalidatedAt(input.sessionId),
  });

  if (decision.action === 'skip') {
    return null;
  }

  if (decision.action === 'require_reauth') {
    return revalidationRequiredResponse({ embedded: decision.embedded });
  }

  if (!ldpassUser || !config.ldpassBaseUrl || !config.ldpassClientId || !ldpassCookie) {
    return null;
  }

  const ldpassBaseUrl = config.ldpassBaseUrl;
  const ldpassClientId = config.ldpassClientId;

  try {
    const provider = new LdpassIdentityProvider({
      baseUrl: ldpassBaseUrl,
      clientId: ldpassClientId,
    });
    const remoteSession = await withLdpassRevalidationTimeout(
      (signal) =>
        provider.readClientSession({
          clientId: ldpassClientId,
          cookieHeader: `${ldpassSessionCookieName}=${ldpassCookie}`,
          // 超时 abort 一路传到 fetch，真正取消底层连接。
          signal,
        }),
      input.timeoutMs,
    );
    const outcome = evaluateLdpassSessionRevalidation({
      storedLdpassUserId: ldpassUser.id,
      authenticated: remoteSession.authenticated,
      ldpassUserId: remoteSession.user?.id,
    });

    if (outcome.action === 'revoke') {
      console.warn('临东通会话复核失败，吊销本地会话：', {
        sessionId: input.sessionId,
        reason: outcome.reason,
      });
      await endYctSession({ snapshot: input.serverSession.snapshot, reason: 'system' });
      await revokeYctServerSession(input.sessionId);
      return sessionRevokedResponse();
    }

    markYctServerSessionRevalidated(input.sessionId);
    return null;
  } catch (error) {
    if (error instanceof LdpassSessionRevalidationTimeoutError) {
      return NextResponse.json(
        {
          error: 'session_revalidation_timeout',
          message: '复核临东通登录状态超时，请稍后重试。',
        },
        { status: 503, headers: { 'Retry-After': '3' } },
      );
    }

    // 网络/配置失败不能凭 7 天前的快照放行敏感写；让调用方稍后重试。
    return NextResponse.json(
      {
        error: 'session_revalidation_unavailable',
        message: '暂时无法复核临东通登录状态，请稍后重试。',
      },
      { status: 503 },
    );
  }
}

function revalidationRequiredResponse(input: { embedded: boolean }): NextResponse {
  return NextResponse.json(
    {
      error: 'session_revalidation_required',
      message: input.embedded
        ? '无法读取临东通登录 Cookie（嵌入场景可能被第三方 Cookie 策略拦截），请重新登录或改用浏览器直接访问后再试。'
        : '尚未读取到临东通登录 Cookie，请重新登录后再试。',
      // 明确告知调用方这是可恢复错误：本地会话仍然保留，重新登录即可继续。
      recoverable: true,
    },
    { status: 401 },
  );
}

function sessionRevokedResponse(): NextResponse {
  return NextResponse.json(
    {
      error: 'session_revoked',
      message: '临东通登录状态已失效，请重新登录后再试。',
    },
    { status: 401 },
  );
}
