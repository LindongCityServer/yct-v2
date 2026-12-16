/**
 * #67 乘车 webhook 时间窗、重放去重与金额字段写入规则的回归校验。
 *
 * 运行：pnpm tsx --test scripts/checks/verify-ride-webhook-replay.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { RideCodeSession } from '@yct/contracts';
import {
  isLdpassWebhookTimestampFresh,
  ldpassWebhookReplayTtlMs,
  rememberLdpassWebhookEventId,
  resetLdpassWebhookReplayGuard,
} from '../../apps/web/lib/ldpass-webhook-guard';
import { planRideAuthorizationSync } from '../../apps/web/lib/ride-code-authorization-sync';

const baseSession: RideCodeSession = {
  id: 'session_1',
  ldpassUserId: 'user_1',
  playerName: 'Steve',
  status: 'authorized',
  maximumFareValue: '10.00',
  authorizationId: 'auth_1',
  selectedPassId: 'pass_1',
  authorizationExpiresAt: '2026-12-16T10:00:00.000Z',
  processedDeviceEventIds: [],
  createdAt: '2026-12-16T09:00:00.000Z',
  updatedAt: '2026-12-16T09:00:00.000Z',
};

test('时间戳必须落在 ±300 秒窗口内', () => {
  const now = Date.parse('2026-12-16T10:00:00.000Z');
  assert.equal(isLdpassWebhookTimestampFresh('2026-12-16T10:05:00.000Z', now), true);
  assert.equal(isLdpassWebhookTimestampFresh('2026-12-16T09:55:00.000Z', now), true);
  assert.equal(isLdpassWebhookTimestampFresh('2026-12-16T10:05:01.000Z', now), false);
  assert.equal(isLdpassWebhookTimestampFresh('2026-12-16T09:54:59.000Z', now), false);
  assert.equal(isLdpassWebhookTimestampFresh('not-a-time', now), false);
});

test('同一 eventId 在保留窗口内只接受一次，过期后可再次接受', () => {
  resetLdpassWebhookReplayGuard();
  const now = Date.parse('2026-12-16T10:00:00.000Z');
  assert.equal(rememberLdpassWebhookEventId('event_1', now), true);
  assert.equal(rememberLdpassWebhookEventId('event_1', now + 1_000), false);
  assert.equal(rememberLdpassWebhookEventId('event_2', now + 1_000), true);
  assert.equal(rememberLdpassWebhookEventId('event_1', now + ldpassWebhookReplayTtlMs + 1), true);
});

test('Authorized 阶段写入授权单号、票券与票价上限', () => {
  const plan = planRideAuthorizationSync(
    { ...baseSession, status: 'awaiting_authorization', authorizationId: undefined },
    {
      sessionId: baseSession.id,
      authorizationId: 'auth_2',
      passId: 'pass_2',
      status: 'Authorized',
      maximumFareValue: '12.50',
      authorizationExpiresAt: '2026-12-16T11:00:00.000Z',
      occurredAt: '2026-12-16T10:00:00.000Z',
    },
    0,
  );
  assert.equal(plan.applied, true);
  if (!plan.applied) return;
  assert.equal(plan.session.authorizationId, 'auth_2');
  assert.equal(plan.session.selectedPassId, 'pass_2');
  assert.equal(plan.session.maximumFareValue, '12.50');
  assert.equal(plan.session.status, 'authorized');
  // updatedAt 必须是服务器时间，而不是上游 occurredAt。
  assert.equal(plan.session.updatedAt, new Date(0).toISOString());
});

test('Captured 阶段沿用会话票价上限，不接受上游改大', () => {
  const plan = planRideAuthorizationSync(baseSession, {
    sessionId: baseSession.id,
    authorizationId: 'auth_1',
    passId: 'pass_1',
    status: 'Captured',
    maximumFareValue: '999.00',
    capturedValue: '6.00',
    authorizationExpiresAt: '2026-12-16T10:00:00.000Z',
    occurredAt: '2026-12-16T10:01:00.000Z',
  });
  assert.equal(plan.applied, true);
  if (!plan.applied) return;
  assert.equal(plan.session.status, 'captured');
  assert.equal(plan.session.maximumFareValue, '10.00');
  assert.equal(plan.session.fareValue, '6.00');
  assert.equal(plan.session.authorizationExpiresAt, baseSession.authorizationExpiresAt);
});

test('Captured 金额超过票价上限时整条事件丢弃', () => {
  const plan = planRideAuthorizationSync(baseSession, {
    sessionId: baseSession.id,
    authorizationId: 'auth_1',
    passId: 'pass_1',
    status: 'Captured',
    maximumFareValue: '10.00',
    capturedValue: '10.01',
    authorizationExpiresAt: '2026-12-16T10:00:00.000Z',
    occurredAt: '2026-12-16T10:01:00.000Z',
  });
  assert.deepEqual(plan, { applied: false, reason: 'invalid_captured_value' });
});

test('Captured 金额格式非法时整条事件丢弃', () => {
  for (const capturedValue of ['-1', 'abc', '1.1234567']) {
    const plan = planRideAuthorizationSync(baseSession, {
      sessionId: baseSession.id,
      authorizationId: 'auth_1',
      passId: 'pass_1',
      status: 'Captured',
      maximumFareValue: '10.00',
      capturedValue,
      authorizationExpiresAt: '2026-12-16T10:00:00.000Z',
      occurredAt: '2026-12-16T10:01:00.000Z',
    });
    assert.deepEqual(plan, { applied: false, reason: 'invalid_captured_value' });
  }
});

test('后续阶段携带不同授权单号时丢弃事件', () => {
  const plan = planRideAuthorizationSync(baseSession, {
    sessionId: baseSession.id,
    authorizationId: 'auth_other',
    passId: 'pass_1',
    status: 'Released',
    maximumFareValue: '10.00',
    authorizationExpiresAt: '2026-12-16T10:00:00.000Z',
    occurredAt: '2026-12-16T10:02:00.000Z',
  });
  assert.deepEqual(plan, { applied: false, reason: 'authorization_mismatch' });
});

test('Released 阶段不得改写票券与票价上限', () => {
  const plan = planRideAuthorizationSync(baseSession, {
    sessionId: baseSession.id,
    authorizationId: 'auth_1',
    passId: 'pass_other',
    status: 'Released',
    maximumFareValue: '50.00',
    authorizationExpiresAt: '2026-12-31T10:00:00.000Z',
    occurredAt: '2026-12-16T10:02:00.000Z',
  });
  assert.equal(plan.applied, true);
  if (!plan.applied) return;
  assert.equal(plan.session.selectedPassId, 'pass_1');
  assert.equal(plan.session.maximumFareValue, '10.00');
  assert.equal(plan.session.authorizationExpiresAt, baseSession.authorizationExpiresAt);
  assert.equal(plan.session.status, 'released');
});

test('Authorized 阶段票价上限非法时拒绝写入', () => {
  const plan = planRideAuthorizationSync(
    { ...baseSession, status: 'awaiting_authorization', authorizationId: undefined },
    {
      sessionId: baseSession.id,
      authorizationId: 'auth_2',
      passId: 'pass_2',
      status: 'Authorized',
      maximumFareValue: '0',
      authorizationExpiresAt: '2026-12-16T11:00:00.000Z',
      occurredAt: '2026-12-16T10:00:00.000Z',
    },
  );
  assert.deepEqual(plan, { applied: false, reason: 'invalid_maximum_fare' });
});
