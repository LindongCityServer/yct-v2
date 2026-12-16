/**
 * 本地管理员「管理员 Token 登录」离线校验。
 *
 * 覆盖：
 * - 纯身份归一（绑定快照 > Token 所有者用户名 > 本地管理员用户名；本地成员会话角色不继承管理员）；
 * - 开发/回环门禁、Origin 校验、个人 Token 过期/撤销/全局 Token 拒绝；
 * - 表单错误跳转、成功会话与 Cookie、用户绑定快照写入、live-location 使用的已验证服务器账号解析；
 * - 本地成员被停用后，Token 会话不会靠旧角色继续继承管理员。
 *
 * 运行：pnpm admin:local-token:check
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { GET as adminApiTokensListRoute } from '../../apps/web/app/api/admin/api-tokens/route';
import { POST as localAdminTokenRoute } from '../../apps/web/app/api/auth/local-admin-token/route';
import {
  createAdminApiToken,
  listAdminApiTokens,
  revokeAdminApiToken,
} from '../../apps/web/lib/admin-api-token-store';
import { resolveYctAdminMembershipForLdpassUser } from '../../apps/web/lib/admin-identity';
import { setAdminMembership } from '../../apps/web/lib/admin-membership-store';
import { resolveVerifiedServerAccount } from '../../apps/web/lib/assistant/current-location';
import { resolveLocalAdminTokenIdentity } from '../../apps/web/lib/local-admin-token-identity';
import { verifyRemoteAdminToken } from '../../apps/web/lib/local-admin-token-verifier';
import {
  listYctUserLinks,
  upsertYctUserLinkFromLdpassUser,
} from '../../apps/web/lib/yct-user-link-store';
import { readYctServerSession } from '../../apps/web/lib/yct-server-session-store';
import { yctSessionCookieName } from '../../apps/web/lib/yct-session';

const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'yct-local-admin-token-'));
process.env.NODE_ENV = 'development';
process.env.YCT_LOCAL_ADMIN_AUTH_ENABLED = 'true';
process.env.YCT_LOCAL_ADMIN_USER_ID = 'local-admin';
process.env.YCT_LOCAL_ADMIN_USERNAME = '本地管理员';
delete process.env.YCT_LOCAL_ADMIN_ALLOWED_HOSTS;
delete process.env.YCT_ADMIN_API_TOKEN;
process.env.YCT_ADMIN_API_TOKEN_STORE_PATH = path.join(temporaryDirectory, 'admin-api-tokens.json');
process.env.YCT_ADMIN_STORE_PATH = path.join(temporaryDirectory, 'admin-memberships.json');
process.env.YCT_USER_LINK_STORE_PATH = path.join(temporaryDirectory, 'yct-user-links.json');
process.env.YCT_SESSION_STORE_PATH = path.join(temporaryDirectory, 'yct-account-sessions.json');

const prodSuperToken = 'yct_admin_prod_super_0123456789abcdefghijklmnop';
const prodAdminToken = 'yct_admin_prod_admin_0123456789abcdefghijklmnop';
const prodGlobalToken = 'yct_admin_prod_global_0123456789abcdefghijklmnop';
const prodForbiddenToken = 'yct_admin_prod_forbidden_0123456789abcdefghijkl';
const prodErrorToken = 'yct_admin_prod_error_0123456789abcdefghijklmnop';
const prodLegacyToken = 'yct_admin_prod_legacy_0123456789abcdefghijklmnop';
const prodBoundAdminToken = 'yct_admin_prod_bound_0123456789abcdefghijklmnop';

/**
 * 模拟生产端管理接口（仅本机回环）：
 * - GET /api/admin/api-tokens：按个人 Token 返回 viewer（或 401/403/500）；
 * - GET /api/admin/memberships：super_admin 返回含绑定快照的 users，普通管理员 403。
 */
const remoteVerifyServer = createServer((request, response) => {
  const send = (status: number, payload: unknown) => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(payload));
  };
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const authorization = request.headers.authorization ?? '';
  const match = /^Bearer\s+(.+)$/iu.exec(authorization);
  const token = match?.[1]?.trim();
  if (!token) {
    send(401, { error: 'unauthorized', message: '需要先使用临东通登录。' });
    return;
  }

  if (url.pathname === '/api/admin/api-tokens') {
    if (token === prodSuperToken) {
      send(200, {
        items: [],
        viewer: { ldpassUserId: 'ProdSuper', username: 'ProdSuper', role: 'super_admin' },
        canManageOthers: true,
        scope: 'self',
      });
      return;
    }
    if (token === prodAdminToken) {
      send(200, {
        items: [],
        viewer: { ldpassUserId: 'ProdAdmin', username: 'ProdAdminName', role: 'admin' },
        canManageOthers: false,
        scope: 'self',
      });
      return;
    }
    if (token === prodBoundAdminToken) {
      send(200, {
        items: [],
        viewer: {
          ldpassUserId: 'ProdBoundAdmin',
          username: 'ProdBoundAdminName',
          role: 'admin',
          serverAccountName: 'FisheyeArtist59',
          serverAccountVerified: true,
        },
        canManageOthers: false,
        scope: 'self',
      });
      return;
    }
    if (token === prodLegacyToken) {
      // 模拟尚未返回 viewer 的旧生产构建：只能从自己的 Token 摘要中读取 Owner。
      send(200, {
        items: [
          {
            id: 'admin_token_legacy',
            name: 'legacy',
            ownerLdpassUserId: 'ProdLegacy',
            ownerUsername: 'ProdLegacyName',
            ownerRole: 'admin',
            ownerSource: 'ldpass',
          },
        ],
        canManageOthers: false,
        scope: 'self',
      });
      return;
    }
    if (token === prodGlobalToken) {
      send(200, {
        items: [],
        viewer: { ldpassUserId: 'remote-admin-api', username: '远程管理接口', role: 'super_admin' },
        canManageOthers: true,
        scope: 'self',
      });
      return;
    }
    if (token === prodForbiddenToken) {
      send(403, {
        error: 'api_token_owner_forbidden',
        message: '该 Token 的所有者已不是有效管理员。',
      });
      return;
    }
    if (token === prodErrorToken) {
      send(500, { error: 'internal_error', message: '生产端暂时不可用。' });
      return;
    }
    send(401, {
      error: 'invalid_admin_api_token',
      message: '远程管理 Token 无效、已过期或已撤销。',
    });
    return;
  }

  if (url.pathname === '/api/admin/memberships') {
    if (token === prodSuperToken) {
      send(200, {
        memberships: [],
        users: [
          {
            id: 'yct_user_ProdSuper',
            ldpassUserId: 'ProdSuper',
            usernameSnapshot: 'ProdSuper',
            emailSnapshot: 'prod-super@example.invalid',
            serverAccountNameSnapshot: 'ProdGameName',
            serverAccountVerifiedSnapshot: true,
          },
        ],
      });
      return;
    }
    if (token === prodAdminToken) {
      send(403, { error: 'super_admin_required', message: '只有超级管理员可以管理管理员成员。' });
      return;
    }
    send(401, {
      error: 'invalid_admin_api_token',
      message: '远程管理 Token 无效、已过期或已撤销。',
    });
    return;
  }

  send(404, { error: 'not_found', message: 'not found' });
});
await new Promise<void>((resolve) => remoteVerifyServer.listen(0, '127.0.0.1', resolve));
const remoteVerifyPort = (remoteVerifyServer.address() as AddressInfo).port;
process.env.YCT_LOCAL_ADMIN_TOKEN_VERIFY_BASE_URL = `http://127.0.0.1:${remoteVerifyPort}`;
process.env.YCT_LOCAL_ADMIN_TOKEN_VERIFY_TIMEOUT_MS = '3000';

const routeUrl = 'http://localhost/api/auth/local-admin-token';

type RouteRequest = Parameters<typeof localAdminTokenRoute>[0];

function createFormRequest(
  fields: Record<string, string>,
  options: { origin?: string; url?: string; host?: string } = {},
): RouteRequest {
  const url = options.url ?? routeUrl;
  const headers = new Headers({ 'content-type': 'application/x-www-form-urlencoded' });
  if (options.origin) {
    headers.set('origin', options.origin);
  }
  const request = new Request(url, {
    method: 'POST',
    headers,
    body: new URLSearchParams(fields).toString(),
  });
  return Object.assign(request, { nextUrl: new URL(url) }) as unknown as RouteRequest;
}

function createJsonRequest(body: unknown, options: { origin?: string } = {}): RouteRequest {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (options.origin) {
    headers.set('origin', options.origin);
  }
  const request = new Request(routeUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return Object.assign(request, { nextUrl: new URL(routeUrl) }) as unknown as RouteRequest;
}

function createBearerRequest(
  url: string,
  token: string,
): Parameters<typeof adminApiTokensListRoute>[0] {
  const request = new Request(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  return Object.assign(request, {
    nextUrl: new URL(url),
    cookies: { get: () => undefined },
  }) as unknown as Parameters<typeof adminApiTokensListRoute>[0];
}

function createCookieRequest(url: string, cookie: string): RouteRequest {
  const headers = new Headers({ cookie });
  const request = new Request(url, { headers });
  const cookies = new Map<string, string>();
  for (const part of cookie.split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name && value) cookies.set(name, value);
  }
  return Object.assign(request, {
    nextUrl: new URL(url),
    cookies: {
      get(name: string) {
        const value = cookies.get(name);
        return value === undefined ? undefined : { value };
      },
    },
  }) as unknown as RouteRequest;
}

function authStatusOf(response: Response): string | null {
  const location = response.headers.get('location');
  if (!location) return null;
  return new URL(location).searchParams.get('auth');
}

function sessionCookieOf(response: Response): string | undefined {
  const setCookie = response.headers.get('set-cookie') ?? '';
  const match = new RegExp(`${yctSessionCookieName}=([^;]+)`, 'u').exec(setCookie);
  return match?.[1];
}

let localToken = '';
let forbiddenToken = '';
let revokedToken = '';
let ldpassToken = '';
let linkedToken = '';
let memberSessionUser: Parameters<typeof resolveYctAdminMembershipForLdpassUser>[0] | undefined;

test('身份归一：绑定快照优先，其次 Token 所有者用户名，最后本地管理员用户名', () => {
  const owner = {
    ownerLdpassUserId: 'FisheyeArtist59',
    ownerUsername: 'FisheyeArtist59',
    ownerSource: 'local' as const,
  };
  const membership = { role: 'super_admin' as const };

  const fromLink = resolveLocalAdminTokenIdentity({
    owner,
    membership,
    link: {
      usernameSnapshot: 'FisheyeArtist59',
      emailSnapshot: 'fisheye@example.invalid',
      serverAccountNameSnapshot: 'FisheyeArtist59',
      serverAccountVerifiedSnapshot: true,
    },
    fallbackServerAccountName: '本地管理员',
  });
  assert.equal(fromLink.serverAccountName, 'FisheyeArtist59');
  assert.equal(fromLink.serverAccountSource, 'link');
  assert.equal(fromLink.sessionRole, 'member');
  assert.equal(fromLink.adminRole, 'super_admin');
  assert.equal(fromLink.email, 'fisheye@example.invalid');

  const unverifiedLink = resolveLocalAdminTokenIdentity({
    owner,
    membership,
    link: {
      usernameSnapshot: 'FisheyeArtist59',
      emailSnapshot: 'fisheye@example.invalid',
      serverAccountNameSnapshot: 'StaleBinding',
      serverAccountVerifiedSnapshot: false,
    },
    fallbackServerAccountName: '本地管理员',
  });
  assert.equal(unverifiedLink.serverAccountName, 'FisheyeArtist59');
  assert.equal(unverifiedLink.serverAccountSource, 'owner');
  assert.equal(unverifiedLink.serverAccountVerified, true);

  const noOwnerName = resolveLocalAdminTokenIdentity({
    owner: { ...owner, ownerUsername: '' },
    membership,
    fallbackServerAccountName: '本地管理员',
  });
  assert.equal(noOwnerName.serverAccountName, '本地管理员');
  assert.equal(noOwnerName.serverAccountSource, 'fallback');
  assert.equal(noOwnerName.username, 'FisheyeArtist59');
  assert.equal(noOwnerName.email, 'FisheyeArtist59@local.invalid');

  const inherited = resolveLocalAdminTokenIdentity({
    owner: {
      ownerLdpassUserId: 'LD_Admin',
      ownerUsername: 'LD_Admin',
      ownerSource: 'ldpass',
    },
    membership: { role: 'admin' },
    fallbackServerAccountName: '本地管理员',
  });
  assert.equal(inherited.sessionRole, 'admin');
  assert.equal(inherited.adminRole, 'admin');
  assert.equal(inherited.serverAccountSource, 'owner');
});

test('准备本地 Token 数据（成员 + 个人 Token）', async () => {
  await setAdminMembership({
    ldpassUserId: 'FisheyeArtist59',
    yctUserId: 'yct_user_FisheyeArtist59',
    role: 'super_admin',
    status: 'active',
  });
  const created = await createAdminApiToken({
    name: '本地实时导航联调',
    owner: {
      ldpassUserId: 'FisheyeArtist59',
      username: 'FisheyeArtist59',
      role: 'super_admin',
      source: 'local',
    },
    createdBy: 'local-admin',
  });
  localToken = created.token;

  const forbidden = await createAdminApiToken({
    name: '非管理员所有者',
    owner: {
      ldpassUserId: 'not-an-admin',
      username: 'not-an-admin',
      role: 'admin',
      source: 'local',
    },
    createdBy: 'local-admin',
  });
  forbiddenToken = forbidden.token;

  const revoked = await createAdminApiToken({
    name: '已撤销',
    owner: {
      ldpassUserId: 'FisheyeArtist59',
      username: 'FisheyeArtist59',
      role: 'super_admin',
      source: 'local',
    },
    createdBy: 'local-admin',
  });
  revokedToken = revoked.token;
  await revokeAdminApiToken({ id: revoked.record.id, actorId: 'local-admin' });

  const inherited = await createAdminApiToken({
    name: 'ldpass 继承管理员',
    owner: {
      ldpassUserId: 'LD_Admin',
      username: 'LD_Admin',
      role: 'admin',
      source: 'ldpass',
    },
    createdBy: 'local-admin',
  });
  ldpassToken = inherited.token;

  const linked = await createAdminApiToken({
    name: '已有真实绑定快照',
    owner: {
      ldpassUserId: 'LinkedAdmin',
      username: 'LinkedAdmin',
      role: 'super_admin',
      source: 'local',
    },
    createdBy: 'local-admin',
  });
  linkedToken = linked.token;
  await setAdminMembership({
    ldpassUserId: 'LinkedAdmin',
    yctUserId: 'yct_user_LinkedAdmin',
    role: 'super_admin',
    status: 'active',
  });
  await upsertYctUserLinkFromLdpassUser({
    id: 'LinkedAdmin',
    username: 'LinkedAdmin',
    email: 'linked@example.invalid',
    role: 'member',
    status: 'Active',
    serverAccountName: 'LinkedGameName',
    serverAccountVerified: true,
  });

  assert.ok(localToken.startsWith('yct_admin_'));
  assert.ok(forbiddenToken.startsWith('yct_admin_'));
});

test('门禁：生产/非白名单 Host 不可用，非法 Origin 被拒', async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const response = await localAdminTokenRoute(createFormRequest({ token: localToken }));
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error, 'local_admin_auth_disabled');
    assert.equal(sessionCookieOf(response), undefined);
  } finally {
    process.env.NODE_ENV = previousNodeEnv;
  }

  const badHost = await localAdminTokenRoute(
    createFormRequest(
      { token: localToken },
      { url: 'http://evil.example/api/auth/local-admin-token' },
    ),
  );
  assert.equal(badHost.status, 404);
  assert.equal((await badHost.json()).error, 'local_admin_auth_disabled');

  const badOrigin = await localAdminTokenRoute(
    createFormRequest({ token: localToken }, { origin: 'http://evil.example' }),
  );
  assert.equal(badOrigin.status, 403);
  assert.equal((await badOrigin.json()).error, 'invalid_origin');
});

test('表单错误：缺失/无效/撤销/全局 Token/非管理员所有者均跳回账号页且不建立会话', async () => {
  const missing = await localAdminTokenRoute(createFormRequest({}, { origin: 'http://localhost' }));
  assert.equal(missing.status, 303);
  assert.equal(authStatusOf(missing), 'local_token_missing');
  assert.equal(sessionCookieOf(missing), undefined);

  const invalid = await localAdminTokenRoute(
    createFormRequest(
      { token: 'yct_admin_abcdefghijklmnopqrstuvwxyz0123456789' },
      { origin: 'http://localhost' },
    ),
  );
  assert.equal(invalid.status, 303);
  assert.equal(authStatusOf(invalid), 'local_token_invalid');
  assert.equal(sessionCookieOf(invalid), undefined);

  const revoked = await localAdminTokenRoute(
    createFormRequest({ token: revokedToken }, { origin: 'http://localhost' }),
  );
  assert.equal(revoked.status, 303);
  assert.equal(authStatusOf(revoked), 'local_token_invalid');

  process.env.YCT_ADMIN_API_TOKEN = 'yct_global_bootstrap_token_0123456789';
  try {
    const global = await localAdminTokenRoute(
      createFormRequest({ token: process.env.YCT_ADMIN_API_TOKEN }, { origin: 'http://localhost' }),
    );
    assert.equal(global.status, 303);
    assert.equal(authStatusOf(global), 'local_token_invalid');
  } finally {
    delete process.env.YCT_ADMIN_API_TOKEN;
  }

  const forbidden = await localAdminTokenRoute(
    createFormRequest({ token: forbiddenToken }, { origin: 'http://localhost' }),
  );
  assert.equal(forbidden.status, 303);
  assert.equal(authStatusOf(forbidden), 'local_token_forbidden');
  assert.equal(sessionCookieOf(forbidden), undefined);

  const jsonInvalid = await localAdminTokenRoute(
    createJsonRequest({ token: 'yct_admin_bad_000000000000000000000000' }),
  );
  assert.equal(jsonInvalid.status, 401);
  assert.equal((await jsonInvalid.json()).error, 'invalid_admin_api_token');

  const jsonMissing = await localAdminTokenRoute(createJsonRequest({}));
  assert.equal(jsonMissing.status, 400);
  assert.equal((await jsonMissing.json()).error, 'admin_token_required');

  const malformed = await localAdminTokenRoute(
    Object.assign(
      new Request(routeUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{bad json',
      }),
      { nextUrl: new URL(routeUrl) },
    ) as unknown as RouteRequest,
  );
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error, 'invalid_json');
});

test('成功：以 Token 创建者身份建立会话，生成 YctUserLink，并可作为已验证服务器账号解析', async () => {
  const response = await localAdminTokenRoute(
    createFormRequest({ token: localToken }, { origin: 'http://localhost' }),
  );
  assert.equal(response.status, 303);
  assert.equal(authStatusOf(response), 'login_success');
  assert.ok(new URL(response.headers.get('location') ?? '').pathname === '/account');
  const sessionId = sessionCookieOf(response);
  assert.ok(sessionId, '应写入会话 Cookie');
  assert.equal((await response.text()).includes(localToken), false, '响应体不应回显 Token');

  const session = await readYctServerSession(sessionId);
  assert.ok(session);
  assert.equal(session.ldpassSession.user?.id, 'FisheyeArtist59');
  assert.equal(session.ldpassSession.user?.username, 'FisheyeArtist59');
  assert.equal(session.ldpassSession.user?.role, 'member');
  assert.equal(session.ldpassSession.user?.serverAccountName, 'FisheyeArtist59');
  assert.equal(session.ldpassSession.user?.serverAccountVerified, true);
  assert.equal(session.snapshot.user?.serverAccountName, 'FisheyeArtist59');
  assert.equal(session.snapshot.user?.serverAccountVerified, true);
  memberSessionUser = session.ldpassSession.user;

  const links = await listYctUserLinks();
  const link = links.find((item) => item.ldpassUserId === 'FisheyeArtist59');
  assert.ok(link, '应写入本地用户绑定快照');
  assert.equal(link.serverAccountNameSnapshot, 'FisheyeArtist59');
  assert.equal(link.serverAccountVerifiedSnapshot, true);

  const verified = await resolveVerifiedServerAccount(
    createCookieRequest(
      'http://localhost/api/map/navigation/live-location',
      `${yctSessionCookieName}=${sessionId}`,
    ),
  );
  assert.equal(verified, 'FisheyeArtist59', '实时导航应能解析到该玩家的已验证服务器账号');

  const tokens = await listAdminApiTokens({ ownerLdpassUserId: 'FisheyeArtist59' });
  const used = tokens.find((item) => item.tokenPrefix.startsWith(localToken.slice(0, 17)));
  assert.ok(used?.lastUsedAt, 'Token 登录应更新 lastUsedAt（不记录明文）');
  assert.equal(JSON.stringify(tokens).includes(localToken), false, 'Token 仓储列表不应含明文');
});

test('JSON 弹窗登录：成功返回已登录用户并写入会话 Cookie（无需整页表单跳转）', async () => {
  const response = await localAdminTokenRoute(
    createJsonRequest({ token: localToken }, { origin: 'http://localhost' }),
  );
  assert.equal(response.status, 200);
  const payload = (await response.json()) as {
    ok?: boolean;
    authStatus?: string;
    user?: {
      id?: string;
      username?: string;
      serverAccountName?: string;
      serverAccountVerified?: boolean;
    };
  };
  assert.equal(payload.ok, true);
  assert.equal(payload.authStatus, 'login_success');
  assert.equal(payload.user?.id, 'FisheyeArtist59');
  assert.equal(payload.user?.username, 'FisheyeArtist59');
  assert.equal(payload.user?.serverAccountName, 'FisheyeArtist59');
  assert.equal(payload.user?.serverAccountVerified, true);
  assert.equal(JSON.stringify(payload).includes(localToken), false, 'JSON 响应不应回显 Token');
  const sessionId = sessionCookieOf(response);
  assert.ok(sessionId, 'JSON 登录也应写入会话 Cookie');
  const session = await readYctServerSession(sessionId);
  assert.ok(session);
  assert.equal(session.ldpassSession.authenticated, true);
  assert.equal(session.ldpassSession.user?.username, 'FisheyeArtist59');
});

test('绑定快照优先：已有已验证服务器账号时不被 Token 所有者用户名覆盖', async () => {
  const response = await localAdminTokenRoute(
    createFormRequest({ token: linkedToken }, { origin: 'http://localhost' }),
  );
  assert.equal(response.status, 303);
  assert.equal(authStatusOf(response), 'login_success');
  const sessionId = sessionCookieOf(response);
  const session = await readYctServerSession(sessionId);
  assert.ok(session);
  assert.equal(session.ldpassSession.user?.id, 'LinkedAdmin');
  assert.equal(session.ldpassSession.user?.serverAccountName, 'LinkedGameName');
  assert.equal(session.ldpassSession.user?.email, 'linked@example.invalid');
});

test('ldpass 继承管理员：Token 会话保留继承角色并可通过后台身份解析', async () => {
  const response = await localAdminTokenRoute(
    createFormRequest({ token: ldpassToken }, { origin: 'http://localhost' }),
  );
  assert.equal(response.status, 303);
  assert.equal(authStatusOf(response), 'login_success');
  const sessionId = sessionCookieOf(response);
  const session = await readYctServerSession(sessionId);
  assert.ok(session);
  assert.equal(session.ldpassSession.user?.role, 'admin');
  const membership = session.ldpassSession.user
    ? await resolveYctAdminMembershipForLdpassUser(session.ldpassSession.user)
    : undefined;
  assert.equal(membership?.role, 'admin');
});

test('生产 Token：super_admin 经生产只读校验登录，并读取生产绑定快照', async () => {
  const response = await localAdminTokenRoute(
    createFormRequest({ token: prodSuperToken }, { origin: 'http://localhost' }),
  );
  assert.equal(response.status, 303);
  assert.equal(authStatusOf(response), 'login_success');
  assert.equal((await response.text()).includes(prodSuperToken), false);
  const sessionId = sessionCookieOf(response);
  assert.ok(sessionId);
  const session = await readYctServerSession(sessionId);
  assert.ok(session);
  assert.equal(session.ldpassSession.user?.id, 'ProdSuper');
  assert.equal(session.ldpassSession.user?.username, 'ProdSuper');
  assert.equal(session.ldpassSession.user?.role, 'super_admin');
  assert.equal(session.ldpassSession.user?.email, 'prod-super@example.invalid');
  assert.equal(session.ldpassSession.user?.serverAccountName, 'ProdGameName');
  assert.equal(session.ldpassSession.user?.serverAccountVerified, true);

  const verified = await resolveVerifiedServerAccount(
    createCookieRequest(
      'http://localhost/api/map/navigation/live-location',
      `${yctSessionCookieName}=${sessionId}`,
    ),
  );
  assert.equal(verified, 'ProdGameName');
  const membership = await resolveYctAdminMembershipForLdpassUser(session.ldpassSession.user!);
  assert.equal(membership?.role, 'super_admin');
  const links = await listYctUserLinks();
  const link = links.find((item) => item.ldpassUserId === 'ProdSuper');
  assert.equal(link?.serverAccountNameSnapshot, 'ProdGameName');
  assert.equal(link?.serverAccountVerifiedSnapshot, true);
});

test('生产 Token：普通管理员无成员目录权限时回退 Token 所有者用户名', async () => {
  const response = await localAdminTokenRoute(
    createFormRequest({ token: prodAdminToken }, { origin: 'http://localhost' }),
  );
  assert.equal(response.status, 303);
  assert.equal(authStatusOf(response), 'login_success');
  const session = await readYctServerSession(sessionCookieOf(response));
  assert.ok(session);
  assert.equal(session.ldpassSession.user?.id, 'ProdAdmin');
  assert.equal(session.ldpassSession.user?.username, 'ProdAdminName');
  assert.equal(session.ldpassSession.user?.role, 'admin');
  assert.equal(session.ldpassSession.user?.serverAccountName, 'ProdAdminName');
  assert.equal(session.ldpassSession.user?.serverAccountVerified, true);
  const membership = await resolveYctAdminMembershipForLdpassUser(session.ldpassSession.user!);
  assert.equal(membership?.role, 'admin');
});

test('生产 Token：普通管理员可由 viewer 绑定字段取得真实服务器账号', async () => {
  const response = await localAdminTokenRoute(
    createFormRequest({ token: prodBoundAdminToken }, { origin: 'http://localhost' }),
  );
  assert.equal(response.status, 303);
  assert.equal(authStatusOf(response), 'login_success');
  const session = await readYctServerSession(sessionCookieOf(response));
  assert.ok(session);
  assert.equal(session.ldpassSession.user?.id, 'ProdBoundAdmin');
  assert.equal(session.ldpassSession.user?.username, 'ProdBoundAdminName');
  assert.equal(session.ldpassSession.user?.role, 'admin');
  assert.equal(session.ldpassSession.user?.serverAccountName, 'FisheyeArtist59');
  assert.equal(session.ldpassSession.user?.serverAccountVerified, true);
  const membership = await resolveYctAdminMembershipForLdpassUser(session.ldpassSession.user!);
  assert.equal(membership?.role, 'admin');
});

test('生产旧构建：缺少 viewer 时从 Token 摘要回退 Owner 身份', async () => {
  const response = await localAdminTokenRoute(
    createFormRequest({ token: prodLegacyToken }, { origin: 'http://localhost' }),
  );
  assert.equal(response.status, 303);
  assert.equal(authStatusOf(response), 'login_success');
  const session = await readYctServerSession(sessionCookieOf(response));
  assert.ok(session);
  assert.equal(session.ldpassSession.user?.id, 'ProdLegacy');
  assert.equal(session.ldpassSession.user?.username, 'ProdLegacyName');
  assert.equal(session.ldpassSession.user?.role, 'admin');
  assert.equal(session.ldpassSession.user?.serverAccountName, 'ProdLegacyName');
});

test('生产 Token 错误分层：全局 Token、非管理员、生产 5xx、网络/配置失败', async () => {
  const globalResponse = await localAdminTokenRoute(
    createFormRequest({ token: prodGlobalToken }, { origin: 'http://localhost' }),
  );
  assert.equal(globalResponse.status, 303);
  assert.equal(authStatusOf(globalResponse), 'local_token_not_personal');
  assert.equal(sessionCookieOf(globalResponse), undefined);

  const forbiddenResponse = await localAdminTokenRoute(
    createFormRequest({ token: prodForbiddenToken }, { origin: 'http://localhost' }),
  );
  assert.equal(forbiddenResponse.status, 303);
  assert.equal(authStatusOf(forbiddenResponse), 'local_token_forbidden');

  const errorResponse = await localAdminTokenRoute(
    createFormRequest({ token: prodErrorToken }, { origin: 'http://localhost' }),
  );
  assert.equal(errorResponse.status, 303);
  assert.equal(authStatusOf(errorResponse), 'local_token_verify_failed');

  const jsonError = await localAdminTokenRoute(createJsonRequest({ token: prodErrorToken }));
  assert.equal(jsonError.status, 503);
  assert.equal((await jsonError.json()).error, 'admin_token_verify_unavailable');

  const previousBaseUrl = process.env.YCT_LOCAL_ADMIN_TOKEN_VERIFY_BASE_URL;
  process.env.YCT_LOCAL_ADMIN_TOKEN_VERIFY_BASE_URL = 'http://127.0.0.1:1';
  try {
    const unreachableResponse = await localAdminTokenRoute(
      createFormRequest(
        { token: 'yct_admin_unknown_0123456789abcdefghijklmnop' },
        { origin: 'http://localhost' },
      ),
    );
    assert.equal(unreachableResponse.status, 303);
    assert.equal(authStatusOf(unreachableResponse), 'local_token_verify_failed');
  } finally {
    process.env.YCT_LOCAL_ADMIN_TOKEN_VERIFY_BASE_URL = previousBaseUrl;
  }

  const insecureBase = await verifyRemoteAdminToken({
    token: 'yct_admin_any_0123456789abcdefghijklmnop',
    baseUrl: 'http://example.com',
    timeoutMs: 1000,
  });
  assert.equal(insecureBase.ok, false);
  assert.equal(insecureBase.ok === false ? insecureBase.reason : '', 'unreachable');
});

test('生产管理接口：GET /api/admin/api-tokens 的 viewer 返回 Token Owner 自己的绑定快照', async () => {
  await setAdminMembership({
    ldpassUserId: 'local-admin',
    yctUserId: 'yct_user_local-admin',
    role: 'super_admin',
    status: 'active',
  });
  await upsertYctUserLinkFromLdpassUser({
    id: 'local-admin',
    username: '本地管理员',
    email: 'local-admin@local.invalid',
    role: 'super_admin',
    status: 'Active',
    serverAccountName: 'LocalGameName',
    serverAccountVerified: true,
  });
  const created = await createAdminApiToken({
    name: 'viewer-binding-test',
    owner: {
      ldpassUserId: 'local-admin',
      username: '本地管理员',
      role: 'super_admin',
      source: 'local',
    },
    createdBy: 'local-admin',
  });
  const response = await adminApiTokensListRoute(
    createBearerRequest('http://localhost/api/admin/api-tokens', created.token),
  );
  assert.equal(response.status, 200);
  const payload = (await response.json()) as {
    viewer: {
      ldpassUserId: string;
      serverAccountName?: string;
      serverAccountVerified?: boolean;
    };
  };
  assert.equal(payload.viewer.ldpassUserId, 'local-admin');
  assert.equal(payload.viewer.serverAccountName, 'LocalGameName');
  assert.equal(payload.viewer.serverAccountVerified, true);
  assert.equal(JSON.stringify(payload).includes(created.token), false);
});

test('本地成员停用后：Token 会话不会靠会话角色继续继承管理员', async () => {
  await setAdminMembership({
    ldpassUserId: 'FisheyeArtist59',
    yctUserId: 'yct_user_FisheyeArtist59',
    role: 'super_admin',
    status: 'suspended',
  });
  const response = await localAdminTokenRoute(
    createFormRequest({ token: localToken }, { origin: 'http://localhost' }),
  );
  assert.equal(response.status, 303);
  assert.equal(authStatusOf(response), 'local_token_forbidden');
  assert.equal(sessionCookieOf(response), undefined);

  // 已建立的旧会话：本地成员被停用后，role=member 不会命中 ldpass 继承管理员。
  assert.ok(memberSessionUser, '成功用例应已保存会话用户');
  assert.equal(await resolveYctAdminMembershipForLdpassUser(memberSessionUser), undefined);
});

after(async () => {
  await new Promise<void>((resolve) => remoteVerifyServer.close(() => resolve()));
  await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined);
});

console.log('本地管理员 Token 登录校验完成（如上方 test 全部通过）。');
