/** 快速绑定仅从官方消息事件取身份，聊天参数不参与身份或 token 构造。 */
export function quickLinkCommand(type, data) {
  if (!['C2C_MESSAGE_CREATE', 'GROUP_AT_MESSAGE_CREATE'].includes(type)) return '';
  const raw = typeof data?.content === 'string' ? data.content : '';
  const text = (type === 'GROUP_AT_MESSAGE_CREATE' ? raw.replace(/<@[!&]?\w+>/gu, '') : raw).trim();
  if (text === '/快速绑定') return 'prepare';
  if (text === '/确认快速绑定') return 'confirm';
  return '';
}

function eventString(value) {
  return typeof value === 'string' && value.trim() === value ? value : '';
}

export function quickLinkIdentity(type, data, connectAppId) {
  const scope = type === 'C2C_MESSAGE_CREATE' ? 'c2c' : 'group';
  return {
    connectAppId,
    unionOpenId: eventString(data?.author?.union_openid),
    openId: eventString(scope === 'c2c' ? data?.author?.user_openid : data?.author?.member_openid),
    scope,
    ...(scope === 'group' ? { groupOpenId: eventString(data?.group_openid) } : {}),
  };
}

function identityKey(identity) {
  return JSON.stringify([identity.scope, identity.groupOpenId ?? '', identity.openId]);
}

function sameIdentity(left, right) {
  return ['connectAppId', 'unionOpenId', 'openId', 'scope', 'groupOpenId'].every(
    (field) => left[field] === right[field],
  );
}

/** token 和身份只存内存。确认在任何异步调用前原子取出并删除，重启即失效。 */
export class QuickLinkStore {
  constructor({ now = Date.now, maxEntries = 10_000 } = {}) {
    this.now = now;
    this.maxEntries = maxEntries;
    this.entries = new Map();
  }

  remove(key) {
    clearTimeout(this.entries.get(key)?.timer);
    this.entries.delete(key);
  }

  schedule(key, entry) {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(
      () => {
        if (this.entries.get(key) === entry) this.remove(key);
      },
      Math.max(0, entry.expiresAt - this.now()),
    );
    entry.timer.unref?.();
  }

  begin(identity) {
    const now = this.now();
    for (const [key, value] of this.entries) {
      if (value.expiresAt <= now) this.remove(key);
    }
    const key = identityKey(identity);
    this.remove(key);
    if (this.entries.size >= this.maxEntries) this.remove(this.entries.keys().next().value);
    const entry = { identity: { ...identity }, expiresAt: now + 300_000 };
    this.entries.set(key, entry);
    this.schedule(key, entry);
    return entry;
  }

  finish(entry, { token, expiresAt }) {
    const key = identityKey(entry.identity);
    if (this.entries.get(key) !== entry) return false;
    const expiry = typeof expiresAt === 'number' ? expiresAt : Date.parse(expiresAt);
    if (typeof token !== 'string' || !token.trim() || !Number.isFinite(expiry)) {
      this.remove(key);
      return false;
    }
    entry.expiresAt = Math.min(entry.expiresAt, expiry);
    if (entry.expiresAt <= this.now()) {
      this.remove(key);
      return false;
    }
    entry.token = token;
    this.schedule(key, entry);
    return true;
  }

  take(identity) {
    const key = identityKey(identity);
    const entry = this.entries.get(key);
    this.remove(key);
    if (!entry?.token || entry.expiresAt <= this.now() || !sameIdentity(entry.identity, identity)) {
      return null;
    }
    return entry;
  }

  delete(identity) {
    this.remove(identityKey(identity));
  }

  clear() {
    for (const key of this.entries.keys()) this.remove(key);
  }
}

const RESTART = '快速绑定确认已失效或身份发生变化，请重新发送 /快速绑定。';
const FALLBACK = { fallback: true };

/** 所有错误摘要由固定状态分类生成，不回显服务端 message、error 或异常对象。 */
function errorResult(error, logger) {
  const status = Number(error?.status) || 0;
  if (status === 401) {
    logger?.warn('快速绑定请求失败（HTTP 401，鉴权配置异常）。');
    return { reply: '快速绑定服务鉴权异常，请联系管理员。' };
  }
  if (status === 403) return { reply: '快速绑定暂不可用，请联系管理员。' };
  if (status === 429) return { reply: '快速绑定请求较多，请稍后再试。' };
  if ([400, 404, 409].includes(status)) return { reply: RESTART };
  logger?.warn('快速绑定服务不可用，沿用网页绑定流程。');
  return FALLBACK;
}

export class QuickLinkFlow {
  constructor({ config, client, logger, store = new QuickLinkStore() }) {
    this.config = config;
    this.client = client;
    this.logger = logger;
    this.store = store;
  }

  async handle(command, type, data) {
    const link = this.config.link;
    const identity = quickLinkIdentity(type, data, link?.connectAppId ?? '');
    if (link?.quickEnabled !== true) {
      this.store.delete(identity);
      return FALLBACK;
    }
    if (command === 'confirm') {
      // 即使字段缺失，也消费本次 scope + 群 + 用户的待确认状态。
      const pending = this.store.take(identity);
      if (!this.validIdentity(identity)) return FALLBACK;
      if (!pending) return { reply: RESTART };
      try {
        await this.client.confirmQuick({ ...identity, token: pending.token });
        return {
          reply:
            identity.scope === 'group'
              ? '当前 QQ 已成功绑定到临东通。\n本群身份也已完成绑定。'
              : 'QQ 机器人绑定成功。现在可以直接使用机器人指令了。',
          linked: true,
        };
      } catch (error) {
        return errorResult(error, this.logger);
      }
    }

    this.store.delete(identity);
    if (!this.validIdentity(identity)) return FALLBACK;
    const pending = this.store.begin(identity);
    try {
      const prepared = await this.client.prepareQuick(identity);
      if (prepared.matched !== true || !this.store.finish(pending, prepared)) return FALLBACK;
      return {
        reply: [
          '已检测到这个 QQ 已关联临东通账号。',
          identity.scope === 'group'
            ? '如需将当前群身份绑定到临东通，请在本群再次 @我发送：'
            : '如需绑定当前 QQ 机器人，请回复：',
          '/确认快速绑定',
        ].join('\n'),
      };
    } catch (error) {
      return errorResult(error, this.logger);
    } finally {
      // 请求被后续 prepare 替换时，不得删除后续请求的状态。
      if (!pending.token && this.store.entries.get(identityKey(identity)) === pending) {
        this.store.delete(identity);
      }
    }
  }

  validIdentity(identity) {
    return Boolean(
      this.client.enabled &&
      identity.connectAppId &&
      identity.connectAppId !== this.config.qq?.appId &&
      identity.unionOpenId &&
      identity.openId &&
      (identity.scope !== 'group' ||
        (identity.groupOpenId && this.config.link?.groupEnabled !== false)),
    );
  }
}
