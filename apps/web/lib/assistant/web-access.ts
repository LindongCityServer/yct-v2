import { readRuntimeConfig } from '../runtime-config';
import { readYctServerSession } from '../yct-server-session-store';
import {
  resolveYctSessionCookie,
  yctEmbedSessionCookieName,
  yctSessionCookieName,
} from '../yct-session';

export type WebAssistantAccess =
  | { ok: true; ldpassUserId: string; username: string }
  | { ok: false; reason: 'unauthorized' | 'cross_site_embed' };

/**
 * 网页版问一问的登录门禁。
 *
 * 站点默认模型、AI 推荐项与需要登录的工具仍只允许登录用户使用；匿名用户自带模型 Key（BYOK）时
 * 可以使用模型回答、语音识别与大模型语音合成（费用由访客承担），但拿不到账号位置/身份等数据。
 * 未登录访客仍可使用站内搜索、地图、班次和常见问题。
 *
 * 这里用普通 `Request` 解析 Cookie（不依赖 NextRequest），校验脚本可以直接构造
 * `new Request(url, { headers: { cookie } })`。嵌入模式（FluentOS / KJ OS）使用
 * `SameSite=None` 的独立 Cookie，需要额外确认请求确实来自本站页面，避免被跨站页面借用登录态。
 */
export async function readWebAssistantAccess(request: Request): Promise<WebAssistantAccess> {
  const cookies = parseCookieHeader(request.headers.get('cookie'));
  const resolved = resolveYctSessionCookie({
    standardSessionId: cookies.get(yctSessionCookieName),
    embeddedSessionId: cookies.get(yctEmbedSessionCookieName),
  });
  if (!resolved.sessionId) {
    return { ok: false, reason: 'unauthorized' };
  }
  if (resolved.fromEmbeddedCookie && !isTrustedEmbeddedRequest(request)) {
    return { ok: false, reason: 'cross_site_embed' };
  }

  let ldpassSession;
  try {
    ldpassSession = (await readYctServerSession(resolved.sessionId))?.ldpassSession;
  } catch {
    return { ok: false, reason: 'unauthorized' };
  }
  if (!ldpassSession?.authenticated || !ldpassSession.user) {
    return { ok: false, reason: 'unauthorized' };
  }
  return {
    ok: true,
    ldpassUserId: ldpassSession.user.id,
    username: ldpassSession.user.username,
  };
}

/** 解析 Cookie 请求头；不依赖框架的 `cookies` 对象，便于校验脚本直接构造 Request。 */
function parseCookieHeader(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) {
    return cookies;
  }
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    const rawValue = part.slice(separator + 1).trim();
    if (!name || !rawValue) {
      continue;
    }
    try {
      cookies.set(name, decodeURIComponent(rawValue));
    } catch {
      cookies.set(name, rawValue);
    }
  }
  return cookies;
}

/**
 * 嵌入 Cookie 是 `SameSite=None` 的，跨站页面也能让浏览器带上它；
 * 因此只有确认请求来自本站页面（同源 fetch / 本站 Origin）时才视为可信。
 */
function isTrustedEmbeddedRequest(request: Request): boolean {
  const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (fetchSite === 'same-origin') {
    return true;
  }
  const candidate = request.headers.get('origin') ?? request.headers.get('referer');
  if (!candidate || candidate === 'null') {
    return false;
  }
  try {
    const allowedOrigins = new Set<string>([new URL(request.url).origin]);
    try {
      allowedOrigins.add(new URL(readRuntimeConfig().siteUrl).origin);
    } catch {
      // 配置的站点地址不合法时只认同请求自身的 origin。
    }
    return allowedOrigins.has(new URL(candidate).origin);
  } catch {
    return false;
  }
}
