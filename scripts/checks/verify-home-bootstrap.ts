import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareHomeContent } from '../../apps/web/lib/home-bootstrap';

const meta = { generatedAt: '2026-12-30T08:00:00Z', sourceStatus: 'ready' as const };
const local = {
  meta,
  items: [
    {
      id: 'local',
      title: '公告',
      categoryId: '运营',
      status: 'published' as const,
      showInBanner: false,
      tags: [],
    },
  ],
};
const full = { meta, items: [...local.items, { ...local.items[0]!, id: 'legacy' }] };
const empty = { meta, items: [] };

test('快速上游保留完整首屏，无重复补充', async () => {
  const result = await prepareHomeContent(
    Promise.resolve(local),
    Promise.resolve(full),
    Promise.resolve(empty),
  );
  assert.equal(result.feed, full);
  assert.equal(result.reminders, empty);
  assert.equal(result.pendingFeed, undefined);
  assert.equal(result.pendingReminders, undefined);
});

test('旧站消息和客运提醒同时挂起不阻塞本地首屏，随后各自补齐', async () => {
  let resolveFeed!: (value: typeof full) => void;
  let resolveReminders!: (value: typeof empty) => void;
  const feed = new Promise<typeof full>((resolve) => {
    resolveFeed = resolve;
  });
  const reminders = new Promise<typeof empty>((resolve) => {
    resolveReminders = resolve;
  });
  const result = await prepareHomeContent(Promise.resolve(local), feed, reminders, 0);
  assert.equal(result.feed, local);
  assert.equal(result.reminders, undefined);
  resolveFeed(full);
  assert.equal(await result.pendingFeed, full);
  resolveReminders(empty);
  assert.equal(await result.pendingReminders, empty);
});

test('上游失败保留本地内容，不跨请求复用过期结果', async () => {
  const result = await prepareHomeContent(
    Promise.resolve(local),
    Promise.reject(new Error('离线')),
    Promise.reject(new Error('离线')),
  );
  assert.equal(result.feed, local);
  assert.equal(await result.pendingReminders, undefined);
  const next = await prepareHomeContent(
    Promise.resolve(empty),
    Promise.resolve(empty),
    Promise.resolve(empty),
  );
  assert.deepEqual(next.feed.items, []);
});

test('仅旧站部署在慢上游返回后仍有完整消息 HTML', async () => {
  const feed = new Promise<typeof full>((resolve) => setTimeout(() => resolve(full), 15));
  const result = await prepareHomeContent(Promise.resolve(empty), feed, Promise.resolve(empty), 0);
  assert.equal(result.feed, full);
  assert.equal(result.pendingFeed, undefined);
});
