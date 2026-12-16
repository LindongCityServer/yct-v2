import type { NextRequest } from 'next/server';

/**
 * 本地管理员开发登录共用的请求门禁（合成本地管理员 / 管理员 Token 登录）。
 *
 * 只在 development + `YCT_LOCAL_ADMIN_AUTH_ENABLED` 时启用；默认仅回环地址，
 * 可用 `YCT_LOCAL_ADMIN_ALLOWED_HOSTS` 放行局域网联调地址。生产环境
 * `localAdminAuthEnabled` 恒为 false，因此这些登录入口不会在生产生效。
 */
export interface LocalAdminAllowedHost {
  hostname: string;
  port: string;
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '0.0.0.0' ||
    normalized === '::1'
  );
}

/**
 * 局域网联调时的临时放行白名单，取值来自 `YCT_LOCAL_ADMIN_ALLOWED_HOSTS`，
 * 逗号分隔的 `host` 或 `host:port`（也接受完整 URL），例如 `192.168.1.53`。
 * 未配置时行为与之前一致：仅回环地址可登录。
 */
export function parseLocalAdminAllowedHosts(value: string | undefined): LocalAdminAllowedHost[] {
  const entries = (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  const parsed: LocalAdminAllowedHost[] = [];
  for (const entry of entries) {
    try {
      const url = new URL(entry.includes('://') ? entry : `http://${entry}`);
      parsed.push({ hostname: url.hostname.toLowerCase(), port: url.port });
    } catch {
      // 忽略无法解析的条目。
    }
  }
  return parsed;
}

export function isLocalAdminHostAllowed(
  hostname: string,
  allowedHosts: LocalAdminAllowedHost[],
): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (isLoopbackHostname(normalized)) {
    return true;
  }
  return allowedHosts.some((entry) => entry.hostname === normalized);
}

/**
 * 本地开发里浏览器可能用 localhost 打开页面、而服务端把自己解析成 127.0.0.1（或反向），
 * 直接比较完整 origin 会误判。这里只要求两端都是回环地址且端口一致。
 * 白名单里的主机同样需要端口一致，避免把别的端口的页面也算作合法来源。
 */
export function isLocalAdminOriginAllowed(
  origin: string,
  requestUrl: URL,
  allowedHosts: LocalAdminAllowedHost[],
): boolean {
  try {
    const parsed = new URL(origin);
    if (isLoopbackHostname(parsed.hostname) && parsed.port === requestUrl.port) {
      return true;
    }

    const hostname = parsed.hostname.toLowerCase();
    return allowedHosts.some(
      (entry) =>
        entry.hostname === hostname &&
        (entry.port === '' ? parsed.port === requestUrl.port : entry.port === parsed.port),
    );
  } catch {
    return false;
  }
}

export function resolveLocalAdminRedirectOrigin(
  request: NextRequest,
  origin: string | null,
): string {
  if (origin) {
    return origin;
  }

  const host = request.headers.get('host');
  if (host) {
    try {
      return new URL(`${request.nextUrl.protocol}//${host}`).origin;
    } catch {
      // 回退到 nextUrl.origin。
    }
  }

  return request.nextUrl.origin;
}
