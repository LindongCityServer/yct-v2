import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import type { YctAdminMembership, YctUserLink } from '@yct/contracts';
import { resolveYctAdminMembershipForLdpassUser } from './admin-identity';
import { listAdminMemberships } from './admin-membership-store';
import {
  resolveAdminApiToken,
  touchAdminApiToken,
  type AdminApiTokenRecord,
} from './admin-api-token-store';
import { ensureYctUserLinkForLdpassSession } from './auth-workflow';
import { revalidateSensitiveLdpassSession } from './user-auth';
import { isSameOriginDocumentRequest } from './request-site-url';
import { readRuntimeConfig } from './runtime-config';
import { createTimedKeyedCache } from './server-cache';
import { readYctServerSession } from './yct-server-session-store';
import {
  resolveYctSessionCookie,
  yctEmbedSessionCookieName,
  yctSessionCookieName,
} from './yct-session';

const adminUserLinkCache = createTimedKeyedCache<YctUserLink | undefined>(60_000, 128);

export type AdminAuthResult =
  | {
      ok: true;
      ldpassUserId: string;
      username: string;
      membership: YctAdminMembership;
      authMethod: 'session' | 'api_token';
    }
  | {
      ok: false;
      response: NextResponse;
    };

const adminApiTokenHeader = 'x-yct-admin-api-token';
const minimumAdminApiTokenLength = 16;

export async function requireYctAdmin(request: NextRequest): Promise<AdminAuthResult> {
  const apiTokenResult = await requireAdminApiToken(request);
  if (apiTokenResult) {
    return apiTokenResult;
  }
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
            message: '嵌入会话只能由本站页面发起后台操作。',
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

    // 管理端同样回查临东通：账号被停用/登出后，吊销会话等后台操作不能继续返回 200。
    const rejected = await revalidateSensitiveLdpassSession({
      request,
      sessionId,
      serverSession,
      fromEmbeddedCookie,
    });
    if (rejected) {
      return { ok: false, response: rejected };
    }

    const membership = await resolveYctAdminMembershipForLdpassUser(session.user);
    if (!membership) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: 'forbidden',
            message: '当前临东通账号不是雨城通管理员。',
          },
          { status: 403 },
        ),
      };
    }

    const userLinkCacheKey = [
      session.user.id,
      session.user.username,
      session.user.email ?? '',
      session.user.serverAccountVerified ? '1' : '0',
    ].join('|');
    await adminUserLinkCache.read(userLinkCacheKey, () =>
      ensureYctUserLinkForLdpassSession(session),
    );

    return {
      ok: true,
      ldpassUserId: session.user.id,
      username: session.user.username,
      membership,
      authMethod: 'session',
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

/**
 * 读取并校验远程管理 Token。
 *
 * 支持两种 Token：
 * 1. 环境变量 `YCT_ADMIN_API_TOKEN` 的全局 Token（引导/运维用，等价超级管理员）；
 * 2. 管理员在后台自助生成、保存在 `.yct-data/admin-api-tokens.json` 的个人 Token。
 *
 * - 未携带 Token 时返回 null，继续走正常会话校验；
 * - 一旦请求显式携带 Token 但校验失败，直接 401，避免“Token 错但仍然用 Cookie 成功”的歧义；
 * - 个人 Token 继承 Owner 当前权限；Owner 被停用后不再通过鉴权。
 */
async function requireAdminApiToken(request: NextRequest): Promise<AdminAuthResult | null> {
  const provided = readProvidedAdminApiToken(request);
  if (!provided) {
    return null;
  }
  const config = readRuntimeConfig();
  const configured = config.adminApiToken?.trim();
  if (
    configured &&
    configured.length >= minimumAdminApiTokenLength &&
    constantTimeEquals(configured, provided)
  ) {
    return buildGlobalApiTokenAuthResult();
  }

  const record = await resolveAdminApiToken(provided);
  if (!record) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: 'invalid_admin_api_token',
          message: '远程管理 Token 无效、已过期或已撤销。',
        },
        { status: 401 },
      ),
    };
  }
  const membership = await resolveMembershipForApiToken(record);
  if (!membership) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: 'api_token_owner_forbidden',
          message: '该 Token 的所有者已不是有效管理员。',
        },
        { status: 403 },
      ),
    };
  }
  await touchAdminApiToken(record);
  return {
    ok: true,
    ldpassUserId: record.ownerLdpassUserId,
    username: record.ownerUsername,
    membership,
    authMethod: 'api_token',
  };
}

function buildGlobalApiTokenAuthResult(): AdminAuthResult {
  const now = new Date().toISOString();
  return {
    ok: true,
    ldpassUserId: 'remote-admin-api',
    username: '远程管理接口',
    membership: {
      id: 'remote-admin-api',
      yctUserId: 'remote-admin-api',
      ldpassUserId: 'remote-admin-api',
      role: 'super_admin',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    },
    authMethod: 'api_token',
  };
}

async function resolveMembershipForApiToken(
  record: AdminApiTokenRecord,
): Promise<YctAdminMembership | undefined> {
  const localMembership = (await listAdminMemberships()).find(
    (membership) => membership.ldpassUserId === record.ownerLdpassUserId,
  );
  if (localMembership) {
    return localMembership.status === 'active' ? localMembership : undefined;
  }
  if (record.ownerSource === 'ldpass') {
    // ldpass 继承管理员没有本地成员文件；Token 创建时已确认其角色。角色被撤销后
    // 需要管理员手动撤销 Token，这里保留其在创建时的角色快照。
    const now = new Date().toISOString();
    return {
      id: `ldpass_admin_${record.ownerLdpassUserId}`,
      yctUserId: `yct_user_${record.ownerLdpassUserId}`,
      ldpassUserId: record.ownerLdpassUserId,
      role: record.ownerRole,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
  }
  return undefined;
}

function readProvidedAdminApiToken(request: NextRequest): string | undefined {
  const headerToken = request.headers.get(adminApiTokenHeader)?.trim();
  if (headerToken) {
    return headerToken;
  }
  const authorization = request.headers.get('authorization')?.trim();
  if (!authorization) {
    return undefined;
  }
  const match = /^Bearer\s+(.+)$/iu.exec(authorization);
  return match?.[1]?.trim() || undefined;
}

function constantTimeEquals(expected: string, actual: string): boolean {
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const actualBuffer = Buffer.from(actual, 'utf8');
  if (expectedBuffer.length !== actualBuffer.length) {
    return false;
  }
  return timingSafeEqual(expectedBuffer, actualBuffer);
}
