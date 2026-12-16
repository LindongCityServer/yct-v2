/**
 * 敏感操作前的临东通会话复核策略。
 *
 * 会话 Cookie 有效期是 7 天，只在签发时写过一次身份；用户随后在临东通
 * 登出、被停用或令牌被撤销，本地会话不会自动失效。因此乘车码、物料导出、
 * POI 投稿这类敏感写操作必须在短 TTL 内回查一次临东通，
 * 普通读仍走本地缓存会话。
 *
 * 回查依赖浏览器把临东通父域 Cookie（`ldpass_session`）带到本站；
 * 读不到 Cookie 只代表「无法证明」，不代表「已被撤销」，
 * 因此返回可恢复的重新登录提示，绝不能在此时吊销本地会话。
 *
 * 这里只做纯决策与超时包装，I/O 留在 `user-auth`，
 * 便于在不启动 Next 运行时的情况下做回归测试。
 */

/** 敏感操作复核结果的最长复用时间。 */
export const ldpassSessionRevalidationTtlSeconds = 60;
/** 回查临东通的响应时限；ldpass 挂起时不能把敏感写请求一起拖住。 */
export const ldpassSessionRevalidationTimeoutMs = 3_000;

/** 请求里是否携带临东通会话 Cookie（`ldpass_session`）。 */
export const ldpassSessionCookieName = 'ldpass_session';

export type SessionRevalidationDecision =
  | {
      action: 'skip';
      reason: 'not_configured' | 'local_admin' | 'fresh';
    }
  | { action: 'revalidate' }
  | {
      action: 'require_reauth';
      reason: 'ldpass_cookie_missing';
      /** 嵌入通道读不到 `ldpass_session` 时，需要提示第三方 Cookie 策略。 */
      embedded: boolean;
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
    // 普通网页端 Cookie 消失通常意味着临东通登录态结束；
    // 嵌入通道还可能是第三方 Cookie 被浏览器拦截。
    // 两种情况都无法证明授权已撤销，只要求重新登录，不吊销本地会话。
    return {
      action: 'require_reauth',
      reason: 'ldpass_cookie_missing',
      embedded: input.fromEmbeddedCookie,
    };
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

export class LdpassSessionRevalidationTimeoutError extends Error {
  constructor() {
    super('临东通会话复核超时。');
    this.name = 'LdpassSessionRevalidationTimeoutError';
  }
}

/**
 * 给回查加响应时限，并把取消信号透传给底层 fetch。
 *
 * 超时后 abort 会真正取消底层请求，避免并发高峰后残留 ESTAB 连接；
 * 取消原因使用同一个超时错误，保证调用方拿到稳定的错误类型。
 */
export function withLdpassRevalidationTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number = ldpassSessionRevalidationTimeoutMs,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new LdpassSessionRevalidationTimeoutError();
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });

  return Promise.race([operation(controller.signal), timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}
