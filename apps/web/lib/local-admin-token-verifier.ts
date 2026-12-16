import type { YctAdminRole } from '@yct/contracts';
import { isLoopbackHostname } from './local-admin-request';

/**
 * 本地开发「管理员 Token 登录」的生产端校验。
 *
 * 目的：localhost 无法完成临东通回调时，用生产端已有的个人管理员 Token
 * （`yct_admin_...`）在本地换取创建者账号会话。这里只做只读 GET：
 * 1. `GET {base}/api/admin/api-tokens` —— 复用生产 `requireYctAdmin` 的 Token
 *    校验，返回 `viewer`（Owner 当前管理员身份）；过期/撤销/非管理员会得到
 *    401/403，全局引导 Token 会得到 `remote-admin-api`（无真实创建者，拒绝）。
 * 2. 若 Owner 是 super_admin，再读 `GET {base}/api/admin/memberships` 的
 *    `users` 绑定快照，优先取得其真实的已验证服务器账号名；否则回退到
 *    Token Owner 用户名。
 *
 * 约束：仅本地开发端点调用；Token 只放在 Authorization 头，不写日志/URL；
 * 默认只允许 https（本地回环地址允许 http 以便测试/mock）；不跟随重定向，
 * 避免 Token 被重定向到别的主机。认证失败与网络/配置失败分开返回，便于
 * 本地登录页给出“Token 无效”还是“无法连接生产端”的准确提示。
 */
export type RemoteAdminTokenVerifyReason = 'invalid' | 'forbidden' | 'not_personal' | 'unreachable';

export interface RemoteAdminTokenViewer {
  ldpassUserId: string;
  username: string;
  role: YctAdminRole;
  /** 生产 `GET /api/admin/api-tokens` 返回的 Token Owner 自己的绑定快照（新版本生产才有）。 */
  serverAccountName?: string;
  serverAccountVerified?: boolean;
}

export interface RemoteAdminTokenLinkSnapshot {
  usernameSnapshot: string;
  emailSnapshot?: string;
  serverAccountNameSnapshot?: string;
  serverAccountVerifiedSnapshot: boolean;
}

export type RemoteAdminTokenVerifyResult =
  | {
      ok: true;
      viewer: RemoteAdminTokenViewer;
      link?: RemoteAdminTokenLinkSnapshot;
    }
  | {
      ok: false;
      reason: RemoteAdminTokenVerifyReason;
    };

export async function verifyRemoteAdminToken(input: {
  token: string;
  baseUrl: string;
  timeoutMs: number;
}): Promise<RemoteAdminTokenVerifyResult> {
  const base = normalizeVerifyBaseUrl(input.baseUrl);
  if (!base) {
    return { ok: false, reason: 'unreachable' };
  }

  const tokenResponse = await fetchAdminJson(
    `${base}/api/admin/api-tokens`,
    input.token,
    input.timeoutMs,
  );
  if (tokenResponse.kind === 'network') {
    return { ok: false, reason: 'unreachable' };
  }
  if (tokenResponse.status === 401) {
    return { ok: false, reason: 'invalid' };
  }
  if (tokenResponse.status === 403) {
    return { ok: false, reason: 'forbidden' };
  }
  if (tokenResponse.status !== 200) {
    return { ok: false, reason: 'unreachable' };
  }
  // 兼容尚未返回 viewer 的旧生产构建：当前 Token 必然在该管理员自己的 Token 列表里，
  // 摘要中的 owner* 字段与该 Token 的创建者一致。
  const viewer = readViewer(tokenResponse.payload) ?? readViewerFromItems(tokenResponse.payload);
  if (!viewer) {
    return { ok: false, reason: 'unreachable' };
  }
  if (viewer.ldpassUserId === 'remote-admin-api' || viewer.username === '远程管理接口') {
    return { ok: false, reason: 'not_personal' };
  }

  let directoryLink: RemoteAdminTokenLinkSnapshot | undefined;
  if (viewer.role === 'super_admin') {
    const directoryResponse = await fetchAdminJson(
      `${base}/api/admin/memberships`,
      input.token,
      input.timeoutMs,
    );
    if (directoryResponse.kind !== 'network' && directoryResponse.status === 200) {
      directoryLink = readUserLink(directoryResponse.payload, viewer.ldpassUserId);
    }
  }

  // 新版本生产的 viewer 直接带 Token Owner 自己的绑定快照（任意管理员角色都可读）；
  // 旧生产没有这两个字段时，super_admin 仍可用成员目录里的完整 users 快照。
  let link: RemoteAdminTokenLinkSnapshot | undefined;
  if (viewer.serverAccountVerified === true && viewer.serverAccountName) {
    link = {
      usernameSnapshot: directoryLink?.usernameSnapshot ?? viewer.username,
      ...(directoryLink?.emailSnapshot ? { emailSnapshot: directoryLink.emailSnapshot } : {}),
      serverAccountNameSnapshot: viewer.serverAccountName,
      serverAccountVerifiedSnapshot: true,
    };
  } else if (directoryLink) {
    link = directoryLink;
  }

  return { ok: true, viewer, ...(link ? { link } : {}) };
}

type AdminJsonResponse =
  { kind: 'response'; status: number; payload: unknown } | { kind: 'network' };

async function fetchAdminJson(
  url: string,
  token: string,
  timeoutMs: number,
): Promise<AdminJsonResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, timeoutMs));
  try {
    const response = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'Cache-Control': 'no-store',
      },
      signal: controller.signal,
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    return { kind: 'response', status: response.status, payload };
  } catch {
    return { kind: 'network' };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeVerifyBaseUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw.trim());
    if (url.username || url.password || url.search || url.hash) {
      return undefined;
    }
    // 生产 Token 只应发往 HTTPS；回环地址允许 http 方便本地测试/mock。
    if (
      url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && isLoopbackHostname(url.hostname))
    ) {
      return undefined;
    }
    if (url.pathname !== '' && url.pathname !== '/') {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

function readViewer(payload: unknown): RemoteAdminTokenViewer | undefined {
  if (!isRecord(payload) || !isRecord(payload.viewer)) {
    return undefined;
  }
  const ldpassUserId = readText(payload.viewer.ldpassUserId);
  const username = readText(payload.viewer.username);
  const role = payload.viewer.role;
  if (!ldpassUserId || !username || (role !== 'admin' && role !== 'super_admin')) {
    return undefined;
  }
  const serverAccountName = readText(payload.viewer.serverAccountName);
  return {
    ldpassUserId,
    username,
    role,
    ...(serverAccountName ? { serverAccountName } : {}),
    ...(typeof payload.viewer.serverAccountVerified === 'boolean'
      ? { serverAccountVerified: payload.viewer.serverAccountVerified }
      : {}),
  };
}

function readViewerFromItems(payload: unknown): RemoteAdminTokenViewer | undefined {
  if (!isRecord(payload) || !Array.isArray(payload.items)) {
    return undefined;
  }
  for (const item of payload.items) {
    if (!isRecord(item)) continue;
    const ldpassUserId = readText(item.ownerLdpassUserId);
    const username = readText(item.ownerUsername);
    const role = item.ownerRole;
    if (ldpassUserId && username && (role === 'admin' || role === 'super_admin')) {
      return { ldpassUserId, username, role };
    }
  }
  return undefined;
}

function readUserLink(
  payload: unknown,
  ldpassUserId: string,
): RemoteAdminTokenLinkSnapshot | undefined {
  if (!isRecord(payload) || !Array.isArray(payload.users)) {
    return undefined;
  }
  const user = payload.users.find(
    (item) => isRecord(item) && readText(item.ldpassUserId) === ldpassUserId,
  );
  if (!isRecord(user)) {
    return undefined;
  }
  const usernameSnapshot = readText(user.usernameSnapshot);
  if (!usernameSnapshot) {
    return undefined;
  }
  const emailSnapshot = readText(user.emailSnapshot);
  const serverAccountNameSnapshot = readText(user.serverAccountNameSnapshot);
  return {
    usernameSnapshot,
    ...(emailSnapshot ? { emailSnapshot } : {}),
    ...(serverAccountNameSnapshot ? { serverAccountNameSnapshot } : {}),
    serverAccountVerifiedSnapshot: user.serverAccountVerifiedSnapshot === true,
  };
}

function readText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
