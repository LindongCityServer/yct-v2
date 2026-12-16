/**
 * 敏感操作前的临东通会话复核策略。
 *
 * 会话 Cookie 有效期是 7 天，只在签发时写过一次身份；用户随后在临东通
 * 登出、被停用或令牌被撤销，本地会话不会自动失效。因此乘车码、物料导出、
 * POI 投稿这类敏感写操作必须在短 TTL 内回查一次临东通，
 * 普通读仍走本地缓存会话。
 *
 * 这里只做纯决策，I/O（读取会话仓储、调用临东通）留在 `user-auth`，
 * 便于在不启动 Next 运行时的情况下做回归测试。
 */

/** 敏感操作复核结果的最长复用时间。 */
export const ldpassSessionRevalidationTtlSeconds = 60;

/** 请求里是否携带临东通会话 Cookie（`ldpass_session`）。 */
export const ldpassSessionCookieName = 'ldpass_session';

export type SessionRevalidationDecision =
  | {
      action: 'skip';
      reason: 'not_configured' | 'local_admin' | 'fresh' | 'embedded_without_ldpass_cookie';
    }
  | { action: 'revalidate' }
  | {
      action: 'revoke';
      reason: 'ldpass_cookie_missing';
    };

export function decideSessionRevalidation(input: {
  ldpassConfigured: boolean;
  localAdmin: boolean;
  fromEmbeddedCookie: boolean;
  hasLdpassSessionCookie: boolean;
  revalidatedAt?: string;
  now?: Date;
}): SessionRevalidationDecision {
  // 本地开发可能完全没有接临东通；此时没有可回查的对象。
  if (!input.ldpassConfigured) {
    return { action: 'skip', reason: 'not_configured' };
  }

  // 本地管理员由开发配置直接签发，临东通侧不存在对应会话。
  if (input.localAdmin) {
    return { action: 'skip', reason: 'local_admin' };
  }

  if (isRevalidationFresh(input.revalidatedAt, input.now)) {
    return { action: 'skip', reason: 'fresh' };
  }

  if (!input.hasLdpassSessionCookie) {
    if (input.fromEmbeddedCookie) {
      // 跨站 iframe 里 `ldpass_session` 是第三方 Cookie，浏览器可能直接拦截；
      // 缺 Cookie 不构成撤销证据，等下一次带上 Cookie 时再复核。
      return { action: 'skip', reason: 'embedded_without_ldpass_cookie' };
    }
    // 普通网页端的临东通 Cookie 已经消失，说明登录态本身已结束。
    return { action: 'revoke', reason: 'ldpass_cookie_missing' };
  }

  return { action: 'revalidate' };
}

export type LdpassSessionRevalidationResult =
  | { action: 'refresh' }
  | {
      action: 'revoke';
      reason: 'ldpass_session_revoked' | 'ldpass_user_mismatch';
    };

export function evaluateLdpassSessionRevalidation(input: {
  storedLdpassUserId: string;
  authenticated: boolean;
  ldpassUserId?: string;
}): LdpassSessionRevalidationResult {
  if (!input.authenticated) {
    return { action: 'revoke', reason: 'ldpass_session_revoked' };
  }

  if (input.ldpassUserId !== input.storedLdpassUserId) {
    return { action: 'revoke', reason: 'ldpass_user_mismatch' };
  }

  return { action: 'refresh' };
}

export function isRevalidationFresh(revalidatedAt: string | undefined, now = new Date()): boolean {
  const timestamp = Date.parse(revalidatedAt ?? '');
  if (!Number.isFinite(timestamp)) {
    return false;
  }

  return now.getTime() - timestamp < ldpassSessionRevalidationTtlSeconds * 1000;
}
