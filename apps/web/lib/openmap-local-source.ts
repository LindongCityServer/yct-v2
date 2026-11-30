import { isLocalAdminUser } from './local-admin';
import { readYctServerSession } from './yct-server-session-store';
import {
  resolveYctSessionCookie,
  yctEmbedSessionCookieName,
  yctSessionCookieName,
} from './yct-session';

/**
 * CGo OpenMap「本地管理员 → localhost:3000」联调数据源判定。
 *
 * 本地管理员（`isLocalAdminUser`，只在 development 且本地管理员账号登录时成立）打开
 * 工作台「从官方源加载城市」时，希望读本机 OpenMap dev server 的数据而不是 centralgo.site，
 * 便于联调尚未发布的沈阳/大连/长春数据。
 *
 * 启用条件（两者同时满足，缺一不可）：
 * 1. 环境变量 `YCT_OPENMAP_LOCAL_BASE_URL` 已配置且是合法 http(s) 地址（未配置 = 不启用）；
 * 2. 当前请求的雨城通会话是本地管理员（只读会话，不写库、不创建 user link）。
 *
 * 这里只做「服务端读请求会话 + 判定 + 给 API 路由返回 baseUrl」，
 * 官方源/本地源的拉取与缓存隔离在 `openmap-city-source.ts`（缓存键按数据源根分开）。
 * 生产环境 `localAdminAuthEnabled` 恒为 false，因此即使误配 env 也不会启用本地源。
 * 任何异常（会话读取失败、env 非法等）都安全回退官方源，且不会把会话内容写进响应。
 */

export const OPENMAP_LOCAL_BASE_URL_ENV = 'YCT_OPENMAP_LOCAL_BASE_URL';

/** OpenMap 数据来源：普通用户/生产始终是 official，本地管理员联调时是 local-admin。 */
export type OpenMapDataSourceKind = 'official' | 'local-admin';

/** `resolveOpenMapLocalSource` 的判定结果（`baseUrl` 只在 local-admin 时存在）。 */
export interface OpenMapSourceResolution {
  baseUrl?: string;
  sourceKind: OpenMapDataSourceKind;
}

/** 判定本地管理员只需要用户 id / username，不携带其它会话字段。 */
export interface OpenMapLocalAdminSessionUser {
  id?: string;
  username?: string;
}

/** 官方源响应的原缓存头（与接入本地联调源之前保持一致）。 */
export const OPENMAP_OFFICIAL_CACHE_CONTROL = 'public, max-age=600, stale-while-revalidate=3600';

const OFFICIAL_SOURCE: OpenMapSourceResolution = { sourceKind: 'official' };

/**
 * 规范化 env 里的本地 OpenMap 数据源根地址：去首尾空白、去尾部斜杠；只接受 http(s)。
 * 空值 / 非法值返回 undefined（= 不启用本地源，安全回退官方源）。
 */
export function normalizeOpenMapLocalBaseUrl(value: string | undefined): string | undefined {
  const trimmed = value?.trim().replace(/\/+$/u, '');
  if (!trimmed) {
    return undefined;
  }
  if (!/^https?:\/\/[^\s]+$/u.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

/** 读取 env 配置的本地 OpenMap 数据源根地址（未配置 / 非法 → undefined）。 */
export function readOpenMapLocalBaseUrlValue(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  return normalizeOpenMapLocalBaseUrl(env[OPENMAP_LOCAL_BASE_URL_ENV]);
}

/** 当前会话用户是否本地管理员（纯函数，供离线校验脚本测试判定口径）。 */
export function isOpenMapLocalAdminSession(
  user: OpenMapLocalAdminSessionUser | undefined,
): boolean {
  return isLocalAdminUser(user);
}

/**
 * API 响应缓存头：本地联调源 `no-store`（不把本地数据缓存给普通用户），
 * 官方源保持原缓存头；两者都加 `Vary: Cookie`，避免 CDN/浏览器把某一身份的
 * 响应复用到另一种身份（缓存串味）。
 */
export function resolveOpenMapSourceResponseHeaders(
  sourceKind: OpenMapDataSourceKind,
): Record<string, string> {
  if (sourceKind === 'local-admin') {
    return {
      'Cache-Control': 'no-store, no-cache, max-age=0, must-revalidate',
      Pragma: 'no-cache',
      Vary: 'Cookie',
    };
  }
  return {
    'Cache-Control': OPENMAP_OFFICIAL_CACHE_CONTROL,
    Vary: 'Cookie',
  };
}

/** 接口失败响应统一 no-store（错误不缓存），同样按 Cookie 区分。 */
export function openMapSourceErrorHeaders(): Record<string, string> {
  return {
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
    Vary: 'Cookie',
  };
}

/**
 * 解析当前请求的 OpenMap 数据源：
 * 1. env 未配置 / 非法 → 官方源（**不读取会话**，普通用户路径零额外开销）；
 * 2. 无会话、会话读取失败、只读账号、非本地管理员 → 官方源；
 * 3. 本地管理员 → 返回 `baseUrl` 指向本地 OpenMap dev server。
 *
 * 只读会话：不写库、不创建 user link；异常一律安全回退官方源。
 */
export async function resolveOpenMapLocalSource(
  request: Request,
): Promise<OpenMapSourceResolution> {
  const baseUrl = readOpenMapLocalBaseUrlValue();
  if (!baseUrl) {
    return OFFICIAL_SOURCE;
  }
  try {
    const user = await readRequestSessionUser(request);
    if (!isOpenMapLocalAdminSession(user)) {
      return OFFICIAL_SOURCE;
    }
    return { baseUrl, sourceKind: 'local-admin' };
  } catch {
    return OFFICIAL_SOURCE;
  }
}

/** 只读当前请求的雨城通会话用户；只认已登录用户，不把只读账号当管理员。 */
async function readRequestSessionUser(
  request: Request,
): Promise<OpenMapLocalAdminSessionUser | undefined> {
  const { sessionId } = resolveYctSessionCookie({
    standardSessionId: readRequestCookie(request, yctSessionCookieName),
    embeddedSessionId: readRequestCookie(request, yctEmbedSessionCookieName),
  });
  if (!sessionId) {
    return undefined;
  }
  const serverSession = await readYctServerSession(sessionId);
  const session = serverSession?.ldpassSession;
  if (!session?.authenticated || !session.user) {
    return undefined;
  }
  return { id: session.user.id, username: session.user.username };
}

/**
 * 从 `Cookie` 请求头里取一枚 Cookie。
 *
 * 路由处理器拿到的 `NextRequest` 与离线校验脚本构造的普通 `Request` 都会带原始
 * `Cookie` 头，因此统一按标准头解析，不依赖 NextRequest 专有 API。
 */
function readRequestCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie');
  if (!header) {
    return undefined;
  }
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) {
      continue;
    }
    if (part.slice(0, separator).trim() !== name) {
      continue;
    }
    const value = part.slice(separator + 1).trim();
    if (value) {
      return value;
    }
  }
  return undefined;
}
