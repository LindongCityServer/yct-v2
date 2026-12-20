import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { formatReminderTime, normalizeReminderTime, sendPrivateReminder } from './ops-reminder.mjs';

/**
 * 管理后台动态提醒：内容、素材、服务入口、交通数据、班次、POI、物料等
 * 新进入待审核/待处理队列时，私聊发给给机器人发过消息的好友。
 *
 * 入口是事件桥的 POST /admin-activity，由雨城通的领域事件监听器调用；
 * 临东通也可以通过 relay 调用同一接口（user/provider/template/ticket/dispute/storage
 * 等类别在临东通后台使用）。发送失败时和运维提醒共用同一份 pending，私聊机器人发送
 * /运维 可补发。
 */

export const ADMIN_ACTIVITY_CATEGORIES = {
  content: '内容',
  content_asset: '内容素材',
  service: '服务入口',
  transit: '交通数据',
  schedule: '班次数据',
  poi: 'POI 投稿',
  material: '物料',
  // 临东通管理后台动态。
  user: '用户',
  provider: '发卡方',
  template: '卡面模板',
  ticket: '票券',
  dispute: '争议',
  storage: '存储',
};

const ACTOR_LABELS = {
  user: '用户',
  provider: '发卡方',
  admin: '管理员',
  system: '系统',
  adapter: '适配器',
  anonymous: '匿名',
};

const MAX_UPDATES = 500;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export class AdminActivityError extends Error {
  constructor(message, { code = 'invalid_admin_activity' } = {}) {
    super(message);
    this.name = 'AdminActivityError';
    this.code = code;
  }
}

/** 校验并归一化 /admin-activity 请求体；错误信息可以直接返回给调用方。 */
export function normalizeAdminActivity(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AdminActivityError('请求体必须是 JSON 对象。');
  }

  const eventId = String(input.eventId ?? '').trim();
  if (!/^[A-Za-z0-9._:-]{1,120}$/.test(eventId)) {
    throw new AdminActivityError(
      'eventId 必填，1-120 位，只能包含字母、数字和 . _ : -；同一条动态重复推送时要用同一个 id。',
    );
  }

  const category = String(input.category ?? '')
    .trim()
    .toLowerCase();
  if (!Object.hasOwn(ADMIN_ACTIVITY_CATEGORIES, category)) {
    throw new AdminActivityError(
      `category 只能是 ${Object.keys(ADMIN_ACTIVITY_CATEGORIES).join('、')}。`,
    );
  }

  const title = optionalText(input.title, 120);
  if (!title) {
    throw new AdminActivityError('title 必填，最多 120 字。');
  }

  const actorType = String(input.actorType ?? '')
    .trim()
    .toLowerCase();

  return {
    eventId,
    category,
    title,
    detail: optionalText(input.detail, 200),
    actorType: Object.hasOwn(ACTOR_LABELS, actorType) ? actorType : '',
    occurredAt: optionalIso(input.occurredAt),
  };
}

/** 生成后台动态的 QQ 私聊纯文本；没有的字段整行省略。 */
export function formatAdminActivity(event, { now = new Date() } = {}) {
  const category = ADMIN_ACTIVITY_CATEGORIES[event.category] ?? event.category;
  const actor = ACTOR_LABELS[event.actorType] ?? '';
  return [
    `【管理后台·新动态】${category}`,
    event.title,
    event.detail ? `说明：${event.detail}` : '',
    actor ? `来源：${actor}` : '',
    `时间：${formatTime(event.occurredAt || now)}`,
    '请登录管理后台查看。',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 后台动态的幂等状态；默认放在 state/admin-activity.json，机器人更新时保留。 */
export class AdminActivityStore {
  constructor({ path = '', logger, now = () => new Date() } = {}) {
    this.path = path;
    this.logger = logger;
    this.now = now;
    this.data = { version: 1, events: {} };
    this.load();
  }

  load() {
    if (!this.path) {
      return this.data;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8'));
      if (
        parsed &&
        typeof parsed === 'object' &&
        parsed.events &&
        typeof parsed.events === 'object'
      ) {
        this.data = { version: 1, events: parsed.events };
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        this.logger?.warn(`读取后台动态提醒状态失败，先按空状态处理：${error.message}`);
      }
    }
    return this.data;
  }

  hasNotified(eventId) {
    return Boolean(this.data.events[eventId]);
  }

  record(event, { sent = 0, at = this.now() } = {}) {
    const nowIso = at.toISOString();
    this.data.events[event.eventId] = {
      eventId: event.eventId,
      category: event.category,
      title: event.title,
      sent: Math.max(Number(this.data.events[event.eventId]?.sent) || 0, sent),
      notifiedAt: nowIso,
    };
    this.prune(at);
    this.persist();
    return this.data.events[event.eventId];
  }

  prune(now = this.now()) {
    const cutoff = now.getTime() - RETENTION_MS;
    const kept = Object.values(this.data.events)
      .filter((entry) => {
        const timestamp = Date.parse(entry?.notifiedAt ?? '');
        return !Number.isFinite(timestamp) || timestamp >= cutoff;
      })
      .sort((left, right) =>
        String(right.notifiedAt ?? '').localeCompare(String(left.notifiedAt ?? '')),
      )
      .slice(0, MAX_UPDATES);
    this.data.events = Object.fromEntries(kept.map((entry) => [entry.eventId, entry]));
  }

  persist() {
    if (!this.path) {
      return;
    }
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const temporary = `${this.path}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
      renameSync(temporary, this.path);
    } catch (error) {
      this.logger?.warn(`保存后台动态提醒状态失败：${error.message}`);
    }
  }
}

export class AdminActivityNotifier {
  constructor({ store, pendingStore, recipientStore, api, logger, now = () => new Date() } = {}) {
    this.store = store;
    this.pendingStore = pendingStore;
    this.recipientStore = recipientStore;
    this.api = api;
    this.logger = logger;
    this.now = now;
    this.inFlight = new Map();
  }

  /** 事件桥超时重试时，原请求可能仍在逐个私聊接收人。 */
  async handle(payload) {
    const event = normalizeAdminActivity(payload);
    const existing = this.inFlight.get(event.eventId);
    if (existing) await existing;
    if (this.store.hasNotified(event.eventId)) {
      return {
        duplicate: true,
        eventId: event.eventId,
        category: event.category,
        sent: 0,
      };
    }

    const recipients = this.recipientStore?.list?.() ?? [];
    if (recipients.length === 0) {
      return {
        duplicate: false,
        eventId: event.eventId,
        category: event.category,
        sent: 0,
        failed: 0,
        pending: 0,
        reason: 'no_recipients',
      };
    }

    const delivery = sendPrivateReminder({
      api: this.api,
      logger: this.logger,
      pendingStore: this.pendingStore,
      recipients,
      content: formatAdminActivity(event, { now: this.now() }),
      updateId: event.eventId,
      phase: 'activity',
      label: `后台动态提醒（${event.category}）`,
    });
    this.inFlight.set(event.eventId, delivery);
    try {
      const result = await delivery;
      // 全部被 QQ 拒绝时也已进入 pending，后续只通过 /运维 补发。
      this.store.record(event, { sent: result.sent, at: this.now() });
      return { duplicate: false, eventId: event.eventId, category: event.category, ...result };
    } finally {
      this.inFlight.delete(event.eventId);
    }
  }
}

function optionalText(value, maxLength) {
  // 标题和说明来自用户输入，压平成单行，避免在私聊文案里伪造额外字段行。
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) {
    return '';
  }
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

const optionalIso = normalizeReminderTime;
const formatTime = formatReminderTime;
