import type { LdpassClientSessionResponse } from '@yct/contracts';
import { NextRequest, NextResponse } from 'next/server';
import { appPath } from '../../../../lib/app-paths';
import { resolveAdminApiToken, touchAdminApiToken } from '../../../../lib/admin-api-token-store';
import { resolveAdminApiTokenMembership } from '../../../../lib/admin-auth';
import { startYctSessionFromLdpass } from '../../../../lib/auth-workflow';
import { markResponseNoStore } from '../../../../lib/http-cache';
import { resolveLocalAdminTokenIdentity } from '../../../../lib/local-admin-token-identity';
import { verifyRemoteAdminToken } from '../../../../lib/local-admin-token-verifier';
import {
  isLocalAdminHostAllowed,
  isLocalAdminOriginAllowed,
  parseLocalAdminAllowedHosts,
  resolveLocalAdminRedirectOrigin,
} from '../../../../lib/local-admin-request';
import { readRuntimeConfig } from '../../../../lib/runtime-config';
import { findYctUserLinkByLdpassUserId } from '../../../../lib/yct-user-link-store';
import { createYctServerSession } from '../../../../lib/yct-server-session-store';
import { sessionCookieOptions, yctSessionCookieName } from '../../../../lib/yct-session';

/**
 * 本地开发「管理员 Token 登录」：用个人管理员 API Token 换取创建者账号的浏览器会话。
 *
 * 仅 development + `YCT_LOCAL_ADMIN_AUTH_ENABLED` + 回环/白名单地址可用；
 * 生产环境 `localAdminAuthEnabled` 恒为 false。只接受本地个人管理员 Token
 * （`yct_admin_...`，由 admin-api-token-store 保存哈希），不接受全局
 * `YCT_ADMIN_API_TOKEN`（它没有可归属的创建者账号）。
 *
 * 这是本机联调通道，不发生产：管理员 Token 原本只代表后台 API 权限，
 * 换成浏览器会话后会额外具备该账号的用户侧能力（实时位置、票务等），
 * 因此门禁、Origin 校验、Owner 有效管理员检查与 Token 过期/撤销校验都不可省略。
 * Token 只从 POST 表单/JSON 读取，不写入 URL、日志或响应；错误只回固定文案。
 */
export async function POST(request: NextRequest) {
  const config = readRuntimeConfig();
  const allowedHosts = parseLocalAdminAllowedHosts(process.env.YCT_LOCAL_ADMIN_ALLOWED_HOSTS);
  if (
    !config.localAdminAuthEnabled ||
    !isLocalAdminHostAllowed(request.nextUrl.hostname, allowedHosts)
  ) {
    return markResponseNoStore(
      NextResponse.json(
        {
          error: 'local_admin_auth_disabled',
          message: '本地管理员 Token 登录仅在显式启用的本机开发环境可用。',
        },
        { status: 404 },
      ),
    );
  }

  const origin = request.headers.get('origin');
  if (origin && !isLocalAdminOriginAllowed(origin, request.nextUrl, allowedHosts)) {
    return markResponseNoStore(
      NextResponse.json(
        { error: 'invalid_origin', message: '本地管理员 Token 登录请求来源无效。' },
        { status: 403 },
      ),
    );
  }

  const submission = await readTokenSubmission(request);
  const isForm = submission.mode === 'form';
  const redirectAuth = (status: string) =>
    markResponseNoStore(
      NextResponse.redirect(
        withAuthStatus(
          new URL(appPath('/account'), resolveLocalAdminRedirectOrigin(request, origin)),
          status,
        ),
        303,
      ),
    );
  const fail = (authStatus: string, status: number, error: string, message: string) =>
    isForm
      ? redirectAuth(authStatus)
      : markResponseNoStore(NextResponse.json({ error, message }, { status }));

  if (submission.invalidJson) {
    return fail('local_token_missing', 400, 'invalid_json', '请求体不是合法 JSON。');
  }
  if (!submission.token) {
    return fail('local_token_missing', 400, 'admin_token_required', '请输入管理员 Token。');
  }

  type IdentityInput = Parameters<typeof resolveLocalAdminTokenIdentity>[0];
  let owner: IdentityInput['owner'];
  let membership: IdentityInput['membership'];
  let link: IdentityInput['link'];

  const localRecord = await resolveAdminApiToken(submission.token);
  if (localRecord) {
    // 本机生成/仓储里的个人 Token：沿用本地成员与绑定快照校验。
    const localMembership = await resolveAdminApiTokenMembership(localRecord);
    if (!localMembership) {
      return fail(
        'local_token_forbidden',
        403,
        'api_token_owner_forbidden',
        '该 Token 的所有者当前不是有效管理员。',
      );
    }
    await touchAdminApiToken(localRecord);
    owner = {
      ownerLdpassUserId: localRecord.ownerLdpassUserId,
      ownerUsername: localRecord.ownerUsername,
      ownerSource: localRecord.ownerSource,
    };
    membership = { role: localMembership.role };
    link = await findYctUserLinkByLdpassUserId(localRecord.ownerLdpassUserId).catch(
      () => undefined,
    );
  } else {
    // 生产端个人 Token：本机没有哈希记录，向本地开发服务器配置的生产地址做只读校验。
    const verified = await verifyRemoteAdminToken({
      token: submission.token,
      baseUrl: config.localAdminTokenVerifyBaseUrl,
      timeoutMs: config.localAdminTokenVerifyTimeoutMs,
    });
    if (!verified.ok) {
      if (verified.reason === 'invalid') {
        return fail(
          'local_token_invalid',
          401,
          'invalid_admin_api_token',
          '管理员 Token 无效、已过期或已撤销。',
        );
      }
      if (verified.reason === 'forbidden') {
        return fail(
          'local_token_forbidden',
          403,
          'api_token_owner_forbidden',
          '该 Token 的所有者当前不是有效管理员。',
        );
      }
      if (verified.reason === 'not_personal') {
        return fail(
          'local_token_not_personal',
          400,
          'admin_token_not_personal',
          '全局引导 Token 没有创建者账号，请使用个人管理员 Token。',
        );
      }
      return fail(
        'local_token_verify_failed',
        503,
        'admin_token_verify_unavailable',
        '无法连接生产环境验证管理员 Token，请检查网络或验证地址配置。',
      );
    }
    owner = {
      ownerLdpassUserId: verified.viewer.ldpassUserId,
      ownerUsername: verified.viewer.username,
      ownerSource: 'ldpass',
    };
    membership = { role: verified.viewer.role };
    const localLink = await findYctUserLinkByLdpassUserId(verified.viewer.ldpassUserId).catch(
      () => undefined,
    );
    link = verified.link ?? localLink;
  }

  const identity = resolveLocalAdminTokenIdentity({
    owner,
    membership,
    link,
    fallbackServerAccountName: config.localAdminUsername,
  });
  const session: LdpassClientSessionResponse = {
    authenticated: true,
    clientApplication: {
      clientId: 'yuchengtong-local-admin-token',
      name: 'Yuchengtong Local Admin Token',
    },
    user: {
      id: identity.ldpassUserId,
      username: identity.username,
      email: identity.email,
      role: identity.sessionRole,
      status: 'Active',
      serverAccountName: identity.serverAccountName,
      serverAccountVerified: true,
    },
  };

  let snapshot: Awaited<ReturnType<typeof startYctSessionFromLdpass>>['snapshot'];
  try {
    ({ snapshot } = await startYctSessionFromLdpass({ session }));
  } catch {
    snapshot = undefined;
  }
  if (!snapshot) {
    return fail(
      'session_unavailable',
      500,
      'local_session_unavailable',
      '无法建立本地管理员 Token 会话。',
    );
  }

  const serverSession = await createYctServerSession({ ldpassSession: session, snapshot });
  // 表单提交保持 303 跳回账号页；弹窗内的 JSON 请求直接返回已登录用户并写入会话 Cookie，
  // 由前端刷新账号页，避免把整页 HTML 当作登录结果。
  const response = isForm
    ? NextResponse.redirect(
        withAuthStatus(
          new URL(appPath('/account'), resolveLocalAdminRedirectOrigin(request, origin)),
          'login_success',
        ),
        303,
      )
    : NextResponse.json(
        {
          ok: true,
          authStatus: 'login_success',
          user: {
            id: identity.ldpassUserId,
            username: identity.username,
            serverAccountName: identity.serverAccountName,
            serverAccountVerified: true,
          },
        },
        { status: 200 },
      );
  response.cookies.set(yctSessionCookieName, serverSession.id, sessionCookieOptions(false));
  return markResponseNoStore(response);
}

interface TokenSubmission {
  mode: 'form' | 'json';
  token?: string;
  invalidJson?: boolean;
}

async function readTokenSubmission(request: NextRequest): Promise<TokenSubmission> {
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('application/json')) {
    try {
      const body = (await request.json()) as { token?: unknown };
      return {
        mode: 'json',
        token: typeof body?.token === 'string' ? body.token.trim() : undefined,
      };
    } catch {
      return { mode: 'json', token: undefined, invalidJson: true };
    }
  }

  try {
    const formData = await request.formData();
    const raw = formData.get('token');
    return { mode: 'form', token: typeof raw === 'string' ? raw.trim() : undefined };
  } catch {
    return { mode: 'form', token: undefined };
  }
}

function withAuthStatus(url: URL, status: string): URL {
  url.searchParams.set('auth', status);
  return url;
}
