import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  AdminActivityNotifier,
  AdminActivityStore,
  ADMIN_ACTIVITY_CATEGORIES,
  formatAdminActivity,
  normalizeAdminActivity,
} from '../src/admin-activity.mjs';
import { OpsReminderStore } from '../src/ops-reminder.mjs';

function createLogger() {
  const lines = [];
  return {
    lines,
    info: (...args) => lines.push(['info', ...args].join(' ')),
    warn: (...args) => lines.push(['warn', ...args].join(' ')),
    debug() {},
    error: (...args) => lines.push(['error', ...args].join(' ')),
  };
}

function createRecipientStore(users = ['user-1', 'user-2']) {
  return {
    list: () => users,
  };
}

function createApi({ failFor = new Set(), code = 40034105 } = {}) {
  const sends = [];
  return {
    sends,
    async sendC2CMessage(userOpenId, payload) {
      if (failFor.has(userOpenId)) {
        const error = new Error('主动消息发送失败，无权限');
        error.code = code;
        throw error;
      }
      sends.push({ userOpenId, payload });
    },
  };
}

test('后台动态校验 eventId、category 和 title', () => {
  assert.throws(() => normalizeAdminActivity({}), /eventId/);
  assert.throws(
    () => normalizeAdminActivity({ eventId: 'e1', category: 'unknown', title: '标题' }),
    /category/,
  );
  assert.throws(
    () => normalizeAdminActivity({ eventId: 'e1', category: 'poi', title: '' }),
    /title/,
  );
  const event = normalizeAdminActivity({
    eventId: 'e1',
    category: 'POI',
    title: 'x'.repeat(200),
    detail: 'y'.repeat(300),
    actorType: 'user',
    occurredAt: '2026-12-19T12:00:00Z',
  });
  assert.equal(event.category, 'poi');
  assert.ok(event.title.length <= 120);
  assert.ok(event.detail.length <= 200);
  assert.equal(event.actorType, 'user');
});

test('支持临东通管理后台动态类别与 provider 来源', () => {
  for (const [category, label] of Object.entries({
    user: '用户',
    provider: '发卡方',
    template: '卡面模板',
    ticket: '票券',
    dispute: '争议',
    storage: '存储',
  })) {
    assert.equal(ADMIN_ACTIVITY_CATEGORIES[category], label);
  }
  const event = normalizeAdminActivity({
    eventId: 'ldpass-e1',
    category: 'provider',
    title: '新发卡方入驻申请',
    actorType: 'provider',
  });
  const text = formatAdminActivity(event, { now: new Date('2026-12-19T12:00:00Z') });
  assert.match(text, /【管理后台·新动态】发卡方/);
  assert.match(text, /来源：发卡方/);
});

test('后台动态文案带分类、标题、说明、来源和时间', () => {
  const event = normalizeAdminActivity({
    eventId: 'e1',
    category: 'poi',
    title: '新公园',
    detail: '分类：park',
    actorType: 'user',
    occurredAt: '2026-12-19T12:00:00Z',
  });
  const text = formatAdminActivity(event, { now: new Date('2026-12-19T12:05:00Z') });
  assert.match(text, /【管理后台·新动态】POI 投稿/);
  assert.match(text, /新公园/);
  assert.match(text, /说明：分类：park/);
  assert.match(text, /来源：用户/);
  assert.match(text, /12-19 20:00/);
  assert.match(text, /请登录管理后台查看/);
  assert.equal(Object.keys(ADMIN_ACTIVITY_CATEGORIES).includes('poi'), true);
});

test('后台动态按私聊好友发送，同一 eventId 不重复发', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yct-admin-activity-'));
  try {
    const store = new AdminActivityStore({ path: join(dir, 'admin-activity.json') });
    const pendingStore = new OpsReminderStore({ path: join(dir, 'ops-reminders.json') });
    const api = createApi();
    const notifier = new AdminActivityNotifier({
      store,
      pendingStore,
      recipientStore: createRecipientStore(),
      api,
      logger: createLogger(),
      now: () => new Date('2026-12-19T12:00:00Z'),
    });

    const payload = { eventId: 'e1', category: 'content', title: '新公告' };
    const first = await notifier.handle(payload);
    assert.equal(first.sent, 2);
    assert.equal(api.sends.length, 2);
    assert.match(api.sends[0].payload.content, /【管理后台·新动态】内容/);

    const duplicate = await notifier.handle(payload);
    assert.equal(duplicate.duplicate, true);
    assert.equal(api.sends.length, 2);

    const reloaded = new AdminActivityStore({ path: join(dir, 'admin-activity.json') });
    assert.equal(reloaded.hasNotified('e1'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('后台动态发送失败写入运维 pending，/运维 可补发', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yct-admin-activity-'));
  try {
    const store = new AdminActivityStore({ path: join(dir, 'admin-activity.json') });
    const pendingStore = new OpsReminderStore({ path: join(dir, 'ops-reminders.json') });
    const api = createApi({ failFor: new Set(['user-1']) });
    const notifier = new AdminActivityNotifier({
      store,
      pendingStore,
      recipientStore: createRecipientStore(['user-1', 'user-2']),
      api,
      logger: createLogger(),
    });

    const result = await notifier.handle({
      eventId: 'e2',
      category: 'transit',
      title: '2 条线路提交审核',
    });
    assert.equal(result.sent, 1);
    assert.equal(result.pending, 1);
    assert.deepEqual(result.failureCodes, [40034105]);
    assert.match(result.hint, /40034105/);
    const pending = pendingStore.listPending('user-1');
    assert.equal(pending.length, 1);
    assert.match(pending[0].content, /2 条线路提交审核/);
    assert.equal(pendingStore.listPending('user-2').length, 0);

    pendingStore.removePending(pending.map((item) => item.id));
    assert.equal(pendingStore.listPending('user-1').length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('并发重放只调用一次 QQ，全部被拒后只保留一份补发记录', async () => {
  const pendingStore = new OpsReminderStore();
  let calls = 0;
  const notifier = new AdminActivityNotifier({
    store: new AdminActivityStore(),
    pendingStore,
    recipientStore: createRecipientStore(['user-1']),
    api: {
      async sendC2CMessage() {
        calls++;
        throw new Error('拒绝主动消息');
      },
    },
  });
  const event = { eventId: 'repeat', category: 'poi', title: '测试\n地点' };
  const results = await Promise.all([notifier.handle(event), notifier.handle(event)]);
  assert.equal(results[0].pending, 1);
  assert.equal(results[1].duplicate, true);
  const pending = pendingStore.listPending('user-1');
  assert.equal(pending.length, 1);
  assert.match(pending[0].content, /测试 地点/);
  pendingStore.removePending([pending[0].id]);
  assert.equal((await notifier.handle(event)).duplicate, true);
  assert.equal(calls, 1);
});

test('没有私聊好友时后台动态不发，也不记成已通知', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yct-admin-activity-'));
  try {
    const store = new AdminActivityStore({ path: join(dir, 'admin-activity.json') });
    const notifier = new AdminActivityNotifier({
      store,
      pendingStore: new OpsReminderStore({ path: join(dir, 'ops-reminders.json') }),
      recipientStore: createRecipientStore([]),
      api: createApi(),
      logger: createLogger(),
    });
    const result = await notifier.handle({ eventId: 'e3', category: 'service', title: '新入口' });
    assert.equal(result.sent, 0);
    assert.equal(result.reason, 'no_recipients');
    assert.equal(store.hasNotified('e3'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
