/**
 * 管理后台动态 QQ 私聊提醒的离线校验：
 * - 只把“新增待审核项”事件转换成提醒；
 * - 本地队列去重、发送成功移除、失败保留重试。
 *
 * 运行：pnpm admin:activity:check
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { YctEvent, YctEventPayloadMap, YctEventType } from '../../packages/contracts/src';
import { buildAdminActivityNotification } from '../../apps/web/lib/admin-activity-notification-listeners';
import {
  createPoiSubmissionByAdmin,
  submitPoiSubmissionByAdmin,
  submitPublicPoi,
} from '../../apps/web/lib/poi-submission-workflow';
import {
  AdminActivityNotifier,
  AdminActivityStore,
} from '../../integrations/qq-bot/src/admin-activity.mjs';
import {
  OpsRecipientStore,
  OpsReminderStore,
} from '../../integrations/qq-bot/src/ops-reminder.mjs';
import { startEventBridge } from '../../integrations/qq-bot/src/event-bridge.mjs';
import {
  enqueueAdminActivityNotification,
  flushAdminActivityNotifications,
  listAdminActivityNotifications,
} from '../../apps/web/lib/admin-activity-notification';

function makeEvent<TType extends YctEventType>(
  type: TType,
  payload: YctEventPayloadMap[TType],
): YctEvent {
  return {
    eventId: `event_test_${type}`,
    type,
    occurredAt: '2026-12-19T12:00:00.000Z',
    profileId: 'default',
    actor: { type: 'user', id: 'user-1' },
    payload,
  } as YctEvent;
}

test('新进入待审核队列的事件会生成提醒，审核/发布事件不生成', () => {
  const content = buildAdminActivityNotification(
    makeEvent('ContentSubmitted', {
      contentId: 'c1',
      revisionId: 'r1',
      title: '车站公告',
      categoryId: 'operations',
    }),
  );
  assert.equal(content?.category, 'content');
  assert.equal(content?.title, '车站公告');
  assert.equal(content?.actorType, 'user');

  const asset = buildAdminActivityNotification(
    makeEvent('ContentAssetUploaded', {
      assetId: 'a1',
      fileName: 'cover.png',
      url: '/content-assets/cover.png',
      mimeType: 'image/png',
      sizeBytes: 100,
      sha256: 'abc',
    }),
  );
  assert.equal(asset?.category, 'content_asset');
  assert.equal(asset?.title, 'cover.png');

  const poi = buildAdminActivityNotification(
    makeEvent('PoiSubmitted', {
      poiId: 'p1',
      title: '新公园',
      categoryId: 'park',
      geometry: { type: 'Point', coordinates: [1, 2] },
    }),
  );
  assert.equal(poi?.category, 'poi');
  assert.equal(poi?.title, '新公园');

  const material = buildAdminActivityNotification(
    makeEvent('MaterialDraftSubmitted', {
      draftId: 'd1',
      templateId: 't1',
      templateVersion: 2,
      submittedBy: 'user-1',
      submittedAt: '2026-12-19T12:00:00.000Z',
    }),
  );
  assert.equal(material?.category, 'material');

  const transitSubmitted = buildAdminActivityNotification(
    makeEvent('TransitDataRevisionSubmitted', {
      datasetId: 'ds1',
      revisionId: 'rev1',
      dataKind: 'transit_dataset',
      sourceProviderId: 'manual',
      summary: { lineCount: 3, stationCount: 12 },
    }),
  );
  assert.match(transitSubmitted?.title ?? '', /3 条线路、12 个站点/);

  const transitLine = buildAdminActivityNotification(
    makeEvent('TransitLineApprovalChanged', {
      datasetId: 'ds1',
      revisionId: 'rev1',
      lineSourceId: 'line-1',
      lineName: '1 路',
      previousStatus: 'imported',
      nextStatus: 'pending_review',
      actorId: 'admin-1',
      changedAt: '2026-12-19T12:00:00.000Z',
    }),
  );
  assert.match(transitLine?.title ?? '', /1 路/);

  const approved = buildAdminActivityNotification(
    makeEvent('TransitLineApprovalChanged', {
      datasetId: 'ds1',
      revisionId: 'rev1',
      lineSourceId: 'line-1',
      lineName: '1 路',
      previousStatus: 'pending_review',
      nextStatus: 'approved',
      actorId: 'admin-1',
      changedAt: '2026-12-19T12:00:00.000Z',
    }),
  );
  assert.equal(approved, null);

  const batch = buildAdminActivityNotification(
    makeEvent('TravelScheduleTripsApprovalBatchChanged', {
      scheduleServiceId: 'svc1',
      revisionId: 'rev1',
      actorId: 'admin-1',
      changedAt: '2026-12-19T12:00:00.000Z',
      action: 'submit',
      tripInstanceIds: ['trip-1', 'trip-2'],
      previousStatuses: { 'trip-1': 'imported', 'trip-2': 'imported' },
      nextStatus: 'pending_review',
    }),
  );
  assert.match(batch?.title ?? '', /2 个班次/);
});

test('真实 POI 工作流经本地事件桥私聊：跳过草稿、无接收人重试、重放去重', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const dir = mkdtempSync(join(tmpdir(), 'yct-activity-bridge-'));
  const recipientStore = new OpsRecipientStore();
  const messages: string[] = [];
  const notifier = new AdminActivityNotifier({
    store: new AdminActivityStore(),
    pendingStore: new OpsReminderStore(),
    recipientStore,
    api: {
      async sendC2CMessage(user: string, message: { content: string }) {
        assert.equal(user, 'test-admin');
        messages.push(message.content);
      },
    },
  });
  const events: Array<{ eventId: string }> = [];
  const bridge = await startEventBridge({
    port: 0,
    adminActivityToken: 'local-test-only-token',
    onAdminActivityEvent: (event: { eventId: string }) => {
      events.push(event);
      return notifier.handle(event);
    },
  });
  const config = {
    YCT_QQ_BOT_ADMIN_ACTIVITY_URL: `http://127.0.0.1:${bridge.port}/admin-activity`,
    YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN: 'local-test-only-token',
    YCT_ADMIN_ACTIVITY_NOTIFICATION_STORE_PATH: join(dir, 'queue.json'),
    YCT_POI_SUBMISSION_STORE_PATH: join(dir, 'poi.json'),
    YCT_EVENT_OUTBOX_STORE_PATH: join(dir, 'events.json'),
  };
  const oldEnv = { ...process.env };
  Object.assign(process.env, config);
  try {
    const input = {
      title: '测试公园',
      categoryId: 'park',
      actorId: 'private-id',
      description: 'private-body',
      geometry: { type: 'Point' as const, coordinates: [12, 34] as [number, number] },
    };
    const draft = await createPoiSubmissionByAdmin({ ...input, asDraft: true });
    assert.ok(draft.submission);
    assert.equal((await listAdminActivityNotifications()).length, 0);
    assert.equal((await submitPublicPoi(input)).ok, true);
    await flushAdminActivityNotifications();
    assert.equal((await listAdminActivityNotifications())[0]?.lastError, 'no_recipients');
    recipientStore.remember('test-admin');
    t.mock.timers.tick(60_000);
    await flushAdminActivityNotifications();
    assert.equal(messages.length, 1);
    assert.match(messages[0], /来源：用户/);
    assert.doesNotMatch(JSON.stringify(events), /private-id|private-body|coordinates/);
    assert.equal((await notifier.handle(events[0])).duplicate, true);
    assert.equal(
      (await submitPoiSubmissionByAdmin({ poiId: draft.submission.id, actorId: 'admin' })).ok,
      true,
    );
    await flushAdminActivityNotifications();
    assert.equal(messages.length, 2);
    assert.match(messages[1], /来源：管理员/);
    assert.equal((await listAdminActivityNotifications()).length, 0);
  } finally {
    await bridge.close();
    for (const key of Object.keys(config)) {
      if (oldEnv[key] === undefined) delete process.env[key];
      else process.env[key] = oldEnv[key];
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('提醒队列按 eventId 去重，发送成功后移除', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yct-admin-activity-web-'));
  const requests: Array<{ authorization: string; body: string }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({
        authorization: request.headers.authorization ?? '',
        body: Buffer.concat(chunks).toString('utf8'),
      });
      response.writeHead(202, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ok: true, sent: 1 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_URL = `http://127.0.0.1:${address.port}/admin-activity`;
  process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN = 'activity-token-123456';
  process.env.YCT_ADMIN_ACTIVITY_NOTIFICATION_STORE_PATH = join(dir, 'queue.json');
  try {
    const payload = {
      eventId: 'event_queue_1',
      category: 'poi' as const,
      title: '新公园',
      actorType: 'user' as const,
      occurredAt: '2026-12-19T12:00:00.000Z',
    };
    const [first, second] = await Promise.all([
      enqueueAdminActivityNotification(payload),
      enqueueAdminActivityNotification(payload),
    ]);
    assert.equal(first.added, true);
    assert.equal(second.added, false);
    assert.equal((await listAdminActivityNotifications()).length, 1);

    const result = await flushAdminActivityNotifications();
    assert.deepEqual(result, { processed: 1, sent: 1, failed: 0 });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].authorization, 'Bearer activity-token-123456');
    assert.equal(JSON.parse(requests[0].body).eventId, 'event_queue_1');
    assert.equal((await listAdminActivityNotifications()).length, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_URL;
    delete process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN;
    delete process.env.YCT_ADMIN_ACTIVITY_NOTIFICATION_STORE_PATH;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('机器人暂时失败时保留队列，退避后可重试成功', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const dir = mkdtempSync(join(tmpdir(), 'yct-admin-activity-web-'));
  let status = 500;
  const server = createServer((_request, response) => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ok: status < 400, sent: 1 }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_URL = `http://127.0.0.1:${address.port}/admin-activity`;
  process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN = 'activity-token-123456';
  process.env.YCT_ADMIN_ACTIVITY_NOTIFICATION_STORE_PATH = join(dir, 'queue.json');
  try {
    await enqueueAdminActivityNotification({
      eventId: 'event_queue_retry',
      category: 'content',
      title: '新公告',
      occurredAt: '2026-12-19T12:00:00.000Z',
    });
    const failed = await flushAdminActivityNotifications();
    assert.deepEqual(failed, { processed: 1, sent: 0, failed: 1 });
    const queued = await listAdminActivityNotifications();
    assert.equal(queued.length, 1);
    assert.equal(queued[0].attempts, 1);

    status = 202;
    assert.equal((await flushAdminActivityNotifications()).processed, 0);
    t.mock.timers.tick(60_000);
    const retried = await flushAdminActivityNotifications();
    assert.deepEqual(retried, { processed: 1, sent: 1, failed: 0 });
    assert.equal((await listAdminActivityNotifications()).length, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_URL;
    delete process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN;
    delete process.env.YCT_ADMIN_ACTIVITY_NOTIFICATION_STORE_PATH;
    rmSync(dir, { recursive: true, force: true });
  }
});
