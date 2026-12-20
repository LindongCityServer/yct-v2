import { cookies } from 'next/headers';
import { resolveYctAdminMembershipForLdpassUser } from './admin-identity';
import {
  resolveYctSessionCookie,
  yctEmbedSessionCookieName,
  yctSessionCookieName,
} from './yct-session';
import { readYctServerSessionState } from './yct-server-session-store';

/**
 * 后台布局的服务端鉴权状态：
 * - authenticated：已登录且是雨城通管理员；
 * - anonymous：没有有效会话；
 * - forbidden：已登录但不是管理员（不能只靠数据接口 403 兜底）；
 * - unavailable：会话存储损坏或读取失败，此时不能当成未登录。
 */
export type AdminAccessState = 'authenticated' | 'anonymous' | 'forbidden' | 'unavailable';

/**
 * 后台布局的服务端鉴权：先看会话，再校验管理员成员身份，
 * 未通过时不渲染后台内容，避免先出内容再异步跳转导致的界面闪现。
 */
export async function readAdminAccessState(): Promise<AdminAccessState> {
  try {
    const cookieStore = await cookies();
    const { sessionId } = resolveYctSessionCookie({
      standardSessionId: cookieStore.get(yctSessionCookieName)?.value,
      embeddedSessionId: cookieStore.get(yctEmbedSessionCookieName)?.value,
    });
    const lookup = await readYctServerSessionState(sessionId);

    if (lookup.status === 'corrupted' || lookup.status === 'unavailable') {
      return 'unavailable';
    }

    const session = lookup.status === 'ok' ? lookup.session.ldpassSession : undefined;
    if (!session?.authenticated || !session.user) {
      return 'anonymous';
    }

    const membership = await resolveYctAdminMembershipForLdpassUser(session.user);
    return membership ? 'authenticated' : 'forbidden';
  } catch {
    return 'unavailable';
  }
}

/**
 * 页面级守卫。
 * 布局与页面在 App Router 里是并行渲染的，只在布局里拦截仍会把页面树写进 RSC 载荷；
 * 后台页面自己再确认一次授权，未通过时返回 null，由布局渲染兜底页。
 */
export async function requireAdminPageAccess(): Promise<boolean> {
  return (await readAdminAccessState()) === 'authenticated';
}
