/** 临东通 QQ 绑定内部接口客户端。只负责事件里的 openid，不接触 QQ 号。 */
export class QqLinkError extends Error {
  constructor(message, code = 'link_failed', status = 0) {
    super(message);
    this.name = 'QqLinkError';
    this.code = code;
    this.status = status;
  }
}

export class QqLinkClient {
  constructor({ baseUrl, secret, fetchImpl = fetch, timeoutMs = 8_000, logger } = {}) {
    this.baseUrl = String(baseUrl ?? '').replace(/\/+$/, '');
    this.secret = String(secret ?? '');
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.logger = logger;
  }

  get enabled() {
    return Boolean(this.baseUrl && this.secret);
  }

  async createToken(openId, { auto = false, safe = false } = {}) {
    const payload = await this.request('/api/internal/qq-link/token', {
      method: 'POST',
      safe,
      body: { openId, scope: 'c2c', groupOpenId: null, ...(auto ? { autoConfirm: true } : {}) },
    });
    if (typeof payload?.url !== 'string' || !payload.url) {
      throw new QqLinkError('临东通没有返回可用的绑定链接。', 'invalid_response');
    }
    return { url: payload.url, expiresAt: payload.expiresAt };
  }

  async consumeCode(code, openId) {
    const payload = await this.request('/api/internal/qq-link/consume', {
      method: 'POST',
      body: { code, openId, scope: 'c2c', groupOpenId: null },
    });
    if (!payload?.link) {
      throw new QqLinkError('绑定码没有完成绑定。', 'invalid_response');
    }
    return payload.link;
  }

  async createGroupToken({ openId, groupOpenId, auto = false, safe = false }) {
    const payload = await this.request('/api/internal/qq-link/token', {
      method: 'POST',
      safe,
      body: { openId, scope: 'group', groupOpenId, ...(auto ? { autoConfirm: true } : {}) },
    });
    if (typeof payload?.url !== 'string' || !payload.url) {
      throw new QqLinkError('临东通没有返回可用的绑定链接。', 'invalid_response');
    }
    return { url: payload.url, expiresAt: payload.expiresAt };
  }

  async confirmGroup({ token, openId, groupOpenId, code }) {
    const payload = await this.request('/api/internal/qq-link/confirm-group', {
      method: 'POST',
      body: { token, openId, groupOpenId, code },
    });
    if (!payload?.link) {
      throw new QqLinkError('绑定确认没有返回结果。', 'invalid_response');
    }
    return payload.link;
  }

  async resolveGroup({ openId, groupOpenId }) {
    const query = new URLSearchParams({ openId, scope: 'group', groupOpenId });
    const payload = await this.request(`/api/internal/qq-link/resolve?${query.toString()}`, {
      method: 'GET',
    });
    return payload?.link ?? null;
  }

  async unlinkGroup({ openId, groupOpenId }) {
    await this.request('/api/internal/qq-link/unlink', {
      method: 'POST',
      body: { openId, scope: 'group', groupOpenId },
    });
    return true;
  }

  async resolve(openId) {
    const payload = await this.request(
      `/api/internal/qq-link/resolve?openId=${encodeURIComponent(openId)}&scope=c2c`,
      { method: 'GET' },
    );
    return payload?.link ?? null;
  }

  async unlink(openId) {
    await this.request('/api/internal/qq-link/unlink', {
      method: 'POST',
      body: { openId, scope: 'c2c', groupOpenId: null },
    });
    return true;
  }

  async prepareQuick(identity) {
    return this.request('/api/internal/qq-link/quick/prepare', {
      method: 'POST',
      body: identity,
      safe: true,
    });
  }

  async confirmQuick(identity) {
    return this.request('/api/internal/qq-link/quick/confirm', {
      method: 'POST',
      body: identity,
      safe: true,
    });
  }

  async request(path, { method, body, safe = false }) {
    if (!this.enabled) {
      throw new QqLinkError('QQ 绑定功能还没有配置完成。', 'not_configured');
    }
    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.secret}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      // 只记录接口路由，不记录 query（resolve 的 query 里有完整 openid）。
      this.logger?.warn(`临东通 QQ 绑定接口请求失败（${path.split('?')[0]}，网络异常）。`);
      throw new QqLinkError('临时无法连接临东通绑定服务，请稍后再试。', 'network_error');
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      if (safe) {
        throw new QqLinkError(
          '快速绑定服务响应无效。',
          'invalid_response',
          response.ok ? 0 : response.status,
        );
      }
      payload = null;
    }
    if (safe) {
      if (!response.ok || payload?.ok !== true) {
        throw new QqLinkError(
          '快速绑定请求失败。',
          'quick_link_failed',
          response.ok ? 0 : response.status,
        );
      }
      return payload;
    }
    if (!response.ok || payload?.ok === false) {
      const message =
        typeof payload?.message === 'string' && payload.message
          ? payload.message
          : '临东通暂时无法完成 QQ 绑定。';
      throw new QqLinkError(message, payload?.error ?? `http_${response.status}`, response.status);
    }
    return payload ?? {};
  }
}
