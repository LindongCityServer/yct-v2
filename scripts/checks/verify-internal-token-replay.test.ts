import assert from 'node:assert/strict';
import test from 'node:test';
import { readInternalTaskNow } from '../../apps/web/lib/internal-task-auth';
import {
  checkInternalRequestReplay,
  internalRequestReplayWindowSeconds,
  resetReplayGuardForTests,
} from '../../apps/web/lib/request-replay-guard';

const now = new Date('2026-12-16T12:00:00+08:00');

test('缺少时间戳或 nonce 直接拒绝', () => {
  resetReplayGuardForTests();
  assert.deepEqual(
    checkInternalRequestReplay({ scope: 's', timestamp: undefined, nonce: 'n', now }),
    {
      ok: false,
      reason: 'missing_timestamp',
    },
  );
  assert.deepEqual(
    checkInternalRequestReplay({ scope: 's', timestamp: String(now.getTime()), nonce: ' ', now }),
    { ok: false, reason: 'missing_nonce' },
  );
  assert.deepEqual(
    checkInternalRequestReplay({
      scope: 's',
      timestamp: String(now.getTime()),
      nonce: 'x'.repeat(201),
      now,
    }),
    { ok: false, reason: 'invalid_nonce' },
  );
});

test('非法时间戳与超出 5 分钟窗口的请求被拒绝', () => {
  resetReplayGuardForTests();
  assert.deepEqual(
    checkInternalRequestReplay({ scope: 's', timestamp: 'not-a-time', nonce: 'n1', now }),
    { ok: false, reason: 'invalid_timestamp' },
  );

  const stale = String(now.getTime() - (internalRequestReplayWindowSeconds + 1) * 1000);
  assert.deepEqual(checkInternalRequestReplay({ scope: 's', timestamp: stale, nonce: 'n2', now }), {
    ok: false,
    reason: 'timestamp_out_of_window',
  });

  const future = String(now.getTime() + (internalRequestReplayWindowSeconds + 1) * 1000);
  assert.deepEqual(
    checkInternalRequestReplay({ scope: 's', timestamp: future, nonce: 'n3', now }),
    {
      ok: false,
      reason: 'timestamp_out_of_window',
    },
  );
});

test('同一 nonce 在窗口内只能使用一次，不同 scope 互不影响', () => {
  resetReplayGuardForTests();
  const timestamp = String(now.getTime());
  assert.deepEqual(
    checkInternalRequestReplay({ scope: 'internal-task', timestamp, nonce: 'n1', now }),
    {
      ok: true,
    },
  );
  assert.deepEqual(
    checkInternalRequestReplay({ scope: 'internal-task', timestamp, nonce: 'n1', now }),
    { ok: false, reason: 'nonce_replayed' },
  );
  assert.deepEqual(
    checkInternalRequestReplay({ scope: 'ride-gateway', timestamp, nonce: 'n1', now }),
    {
      ok: true,
    },
  );
});

test('兼容 Unix 秒、Unix 毫秒与 ISO 时间戳', () => {
  resetReplayGuardForTests();
  const seconds = String(Math.floor(now.getTime() / 1000));
  assert.deepEqual(
    checkInternalRequestReplay({ scope: 's', timestamp: seconds, nonce: 'sec', now }),
    {
      ok: true,
    },
  );
  assert.deepEqual(
    checkInternalRequestReplay({ scope: 's', timestamp: String(now.getTime()), nonce: 'ms', now }),
    { ok: true },
  );
  assert.deepEqual(
    checkInternalRequestReplay({
      scope: 's',
      timestamp: now.toISOString(),
      nonce: 'iso',
      now,
    }),
    { ok: true },
  );
});

test('内部任务的 now 只能回拨 60 秒且不能指向未来', () => {
  const serverNow = new Date('2026-12-16T04:00:00.000Z');
  assert.equal(
    readInternalTaskNow({ now: '2026-12-16T03:59:30.000Z' }, serverNow),
    '2026-12-16T03:59:30.000Z',
  );
  assert.equal(
    readInternalTaskNow({ now: '2026-12-16T03:00:00.000Z' }, serverNow),
    '2026-12-16T03:59:00.000Z',
  );
  assert.equal(
    readInternalTaskNow({ now: '2026-12-16T05:00:00.000Z' }, serverNow),
    '2026-12-16T04:00:00.000Z',
  );
  assert.equal(readInternalTaskNow({ now: 'bad-time' }, serverNow), undefined);
  assert.equal(readInternalTaskNow({}, serverNow), undefined);
});
