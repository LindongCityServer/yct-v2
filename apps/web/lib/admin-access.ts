import { cookies } from 'next/headers';
import {
  resolveYctSessionCookie,
  yctEmbedSessionCookieName,
  yctSessionCookieName,
} from './yct-session';
import { readYctServerSession } from './yct-server-session-store';

export type AdminAccessState = 'authenticated' | 'anonymous';

/**
 * 后台布局的服务端鉴权：直接读会话 Cookie，未登录时不渲染后台内容，
 * 避免先出内容再异步跳转导致的界面闪现。
 */
export async function readAdminAccessState(): Promise<AdminAccessState> {
  try {
    const cookieStore = await cookies();
    const { sessionId } = resolveYctSessionCookie({
      standardSessionId: cookieStore.get(yctSessionCookieName)?.value,
      embeddedSessionId: cookieStore.get(yctEmbedSessionCookieName)?.value,
    });
    const serverSession = await readYctServerSession(sessionId);
    const session = serverSession?.ldpassSession;
    return session?.authenticated && session.user ? 'authenticated' : 'anonymous';
  } catch {
    return 'anonymous';
  }
}
