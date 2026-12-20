import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBedrockStatusChecker } from '../../apps/web/lib/bedrock-server-status.ts';
import { resolveBedrockStatusProviderConfig } from '../../apps/web/lib/bedrock-status-providers.ts';
import {
  mergePlayerLocationObservation,
  readPlayerLocationSnapshot,
} from '../../apps/web/lib/player-location-store.ts';
import { syncPlayerLocations } from '../../apps/web/lib/player-location-workflow.ts';
import { readOperationsServerStatus } from '../../apps/web/lib/operations-server-status.ts';
import { getAppEventBus } from '../../apps/web/lib/app-event-bus.ts';

import { isLdBuildBot } from '../../apps/web/lib/player-identity.ts';

test('临东营造假人只按原始账号前缀识别，不区分大小写', () => {
  for (const name of ['ldbuild', 'ldbuild01', ' LDBuild_2 ', 'LDBUILD-worker']) {
    assert.equal(isLdBuildBot(name), true, name);
  }
  for (const name of [undefined, '', 'Steve', 'xldbuild', 'ld_build', 'ldbuild'.slice(0, -1)]) {
    assert.equal(isLdBuildBot(name), false, name);
  }
});

const response = (online, now = Date.now(), expires = now + 60_000) =>
  Response.json({ online, retrieved_at: now, expires_at: expires });

test('MCBE checker validates freshness, coalesces calls and separates probe errors from offline', async () => {
  let time = Date.now();
  let calls = 0;
  let mode = 'online';
  // 本用例验证缓存与探测语义，确认窗为 0 便于直接观察 offline 判定。
  const config = resolveBedrockStatusProviderConfig({ YCT_BEDROCK_OFFLINE_CONFIRM_MS: '0' });
  const check = createBedrockStatusChecker(
    async (url, options) => {
      calls++;
      assert.equal(url.origin, 'https://api.mcstatus.io');
      assert.equal(decodeURIComponent(url.pathname), '/v2/status/bedrock/example.com:19132');
      assert.equal(options.cache, 'no-store');
      if (mode === 'rate-limit') return new Response('Too many requests', { status: 429 });
      if (mode === 'malformed') return Response.json({ online: 'false' });
      if (mode === 'stale') return response(false, time - 180_000, time - 120_000);
      if (mode === 'future') return response(false, time + 60_000, time + 120_000);
      if (mode === 'invalid-json') return new Response('{');
      if (mode === 'network-error') throw new Error('Network unavailable');
      return response(mode === 'online', time, time + 5_000);
    },
    () => time,
    config,
  );
  const first = await Promise.all(
    Array.from({ length: 10 }, () => check('example.com:19132', 1000)),
  );
  assert.equal(calls, 1);
  assert.ok(first.every((item) => item.availability === 'online'));
  mode = 'offline';
  time += 6_000; // Provider expires_at expires before the local 30-second cache.
  const expired = await Promise.all(
    Array.from({ length: 10 }, () => check('example.com:19132', 1000)),
  );
  assert.ok(expired.every((item) => item.availability === 'offline'));
  assert.equal(calls, 2);
  for (mode of ['rate-limit', 'malformed', 'stale', 'future', 'invalid-json', 'network-error']) {
    time += 31_000;
    assert.equal((await check('example.com:19132', 1000)).availability, 'unknown', mode);
  }
  const previousCalls = calls;
  assert.equal((await check('https://invalid.example', 1000)).availability, 'unknown');
  assert.equal((await check('example.com:99999', 1000)).availability, 'unknown');
  assert.equal(calls, previousCalls);
  const timeoutCheck = createBedrockStatusChecker(
    (_url, { signal }) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('timeout'))),
      ),
  );
  assert.equal((await timeoutCheck('example.com:19132', 100)).availability, 'unknown');
});

test('provider config keeps the default source and validates ordered entries', () => {
  const fallback = resolveBedrockStatusProviderConfig({});
  assert.deepEqual(
    fallback.providers.map((provider) => provider.id),
    ['mcstatus'],
  );
  assert.equal(fallback.retries, 0);
  assert.equal(fallback.failureThreshold, 3);
  assert.equal(fallback.cooldownMs, 60_000);
  // 默认 5 分钟确认窗：单次明确离线不会立即把玩家判为离线。
  assert.equal(fallback.offlineConfirmMs, 300_000);
  assert.equal(
    resolveBedrockStatusProviderConfig({ YCT_BEDROCK_OFFLINE_CONFIRM_MS: '0' }).offlineConfirmMs,
    0,
  );
  assert.equal(
    resolveBedrockStatusProviderConfig({ YCT_BEDROCK_OFFLINE_CONFIRM_MS: '99999999' })
      .offlineConfirmMs,
    300_000,
  );

  const configured = resolveBedrockStatusProviderConfig({
    YCT_BEDROCK_PROVIDERS:
      'mcstatus#1500,mcsrvstat#2500,custom@https://status.example/query/{address}#800',
    YCT_BEDROCK_PROVIDER_RETRIES: '2',
    YCT_BEDROCK_PROVIDER_BACKOFF_MS: '100',
  });
  assert.deepEqual(
    configured.providers.map((provider) => [provider.id, provider.timeoutMs]),
    [
      ['mcstatus', 1500],
      ['mcsrvstat', 2500],
      ['custom', 800],
    ],
  );
  assert.equal(configured.retries, 2);
  assert.equal(configured.backoffMs, 100);

  const invalid = resolveBedrockStatusProviderConfig({
    YCT_BEDROCK_PROVIDERS: 'unknown-source,broken@https://example.com/no-placeholder',
  });
  assert.deepEqual(
    invalid.providers.map((provider) => provider.id),
    ['mcstatus'],
  );
  assert.equal(invalid.retries, 0);
});

test('provider chain falls back after failures and returns unknown only when every source fails', async () => {
  const attempts = [];
  const fallbackConfig = resolveBedrockStatusProviderConfig({
    YCT_BEDROCK_PROVIDERS: 'mcstatus#400,mcsrvstat#400',
  });
  const fallbackCheck = createBedrockStatusChecker(
    async (url) => {
      attempts.push(url.hostname);
      if (url.hostname === 'api.mcstatus.io') return new Response('Unavailable', { status: 503 });
      return Response.json({ online: true });
    },
    Date.now,
    fallbackConfig,
  );
  const fallback = await fallbackCheck('example.com:19132', 2000);
  assert.equal(fallback.availability, 'online');
  assert.equal(fallback.providerId, 'mcsrvstat');
  assert.deepEqual(attempts, ['api.mcstatus.io', 'api.mcsrvstat.us']);

  const failedAttempts = [];
  const failedCheck = createBedrockStatusChecker(
    async (url) => {
      failedAttempts.push(url.hostname);
      return url.hostname === 'api.mcstatus.io'
        ? new Response('Too many requests', { status: 429 })
        : Response.json({ online: 'false' });
    },
    Date.now,
    fallbackConfig,
  );
  const failed = await failedCheck('example.com:19132', 2000);
  assert.equal(failed.availability, 'unknown');
  assert.equal(failed.providerId, undefined);
  assert.deepEqual(failedAttempts, ['api.mcstatus.io', 'api.mcsrvstat.us']);
  assert.ok(failed.validUntil > Date.now());
});

test('provider timeout, invalid response and retry budget never turn probe errors into offline', async () => {
  const timeoutCheck = createBedrockStatusChecker(
    (_url, { signal }) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('timeout'))),
      ),
    Date.now,
    resolveBedrockStatusProviderConfig({ YCT_BEDROCK_PROVIDERS: 'mcstatus' }),
  );
  assert.equal((await timeoutCheck('example.com:19132', 100)).availability, 'unknown');

  const malformedCheck = createBedrockStatusChecker(
    async () => Response.json({ online: 'false' }),
    Date.now,
    resolveBedrockStatusProviderConfig({ YCT_BEDROCK_PROVIDERS: 'mcsrvstat' }),
  );
  assert.equal((await malformedCheck('example.com:19132', 1000)).availability, 'unknown');

  let calls = 0;
  const retryCheck = createBedrockStatusChecker(
    async () => {
      calls += 1;
      return calls === 1
        ? new Response('Unavailable', { status: 503 })
        : Response.json({
            online: false,
            retrieved_at: Date.now(),
            expires_at: Date.now() + 60_000,
          });
    },
    Date.now,
    resolveBedrockStatusProviderConfig({
      YCT_BEDROCK_PROVIDERS: 'mcstatus',
      YCT_BEDROCK_PROVIDER_RETRIES: '1',
      YCT_BEDROCK_PROVIDER_BACKOFF_MS: '10',
      // 本用例验证重试预算，不叠加确认窗。
      YCT_BEDROCK_OFFLINE_CONFIRM_MS: '0',
    }),
  );
  const retried = await retryCheck('example.com:19132', 2000);
  assert.equal(calls, 2);
  assert.equal(retried.availability, 'offline');
});

test('conflict resolution uses observation freshness instead of source order', async () => {
  const time = 1_793_679_000_000;
  // 带来源时间戳的离线证据优先于 mcsrvstat 无时间戳的在线结果。
  const immediate = resolveBedrockStatusProviderConfig({
    YCT_BEDROCK_PROVIDERS: 'mcstatus,mcsrvstat',
    YCT_BEDROCK_OFFLINE_CONFIRM_MS: '0',
  });
  const freshOffline = createBedrockStatusChecker(
    async (url) =>
      url.hostname === 'api.mcstatus.io'
        ? Response.json({
            online: false,
            retrieved_at: time - 5_000,
            expires_at: time + 60_000,
          })
        : Response.json({ online: true }),
    () => time,
    immediate,
  );
  const offline = await freshOffline('example.com:19132', 2000);
  assert.equal(offline.availability, 'offline');
  assert.equal(offline.providerId, 'mcstatus');
  assert.equal(offline.degraded, true);
  assert.equal(offline.degradedReason, 'conflict');
  assert.deepEqual(offline.providerResults, [
    { id: 'mcstatus', outcome: 'offline' },
    { id: 'mcsrvstat', outcome: 'online' },
  ]);

  // 双方都无时间戳时保守保留在线，不凭上游缓存判离线。
  const untimestamped = resolveBedrockStatusProviderConfig({
    YCT_BEDROCK_PROVIDERS: 'mcsrvstat,custom@https://status.example/query/{address}',
    YCT_BEDROCK_OFFLINE_CONFIRM_MS: '0',
  });
  const untimedCheck = createBedrockStatusChecker(
    async (url) =>
      url.hostname === 'api.mcsrvstat.us'
        ? Response.json({ online: true })
        : Response.json({ online: false }),
    () => time,
    untimestamped,
  );
  const untimed = await untimedCheck('example.com:19132', 2000);
  assert.equal(untimed.availability, 'online');
  assert.equal(untimed.providerId, 'mcsrvstat');
  assert.equal(untimed.degradedReason, 'conflict');

  // 双方都有时间戳时取更新时间较新的一侧。
  const bothTimestamped = resolveBedrockStatusProviderConfig({
    YCT_BEDROCK_PROVIDERS: 'mcstatus,custom@https://status.example/query/{address}',
    YCT_BEDROCK_OFFLINE_CONFIRM_MS: '0',
  });
  const newerOffline = createBedrockStatusChecker(
    async (url) =>
      url.hostname === 'api.mcstatus.io'
        ? Response.json({
            online: true,
            retrieved_at: time - 30_000,
            expires_at: time + 60_000,
          })
        : Response.json({
            online: false,
            retrieved_at: time - 1_000,
            expires_at: time + 60_000,
          }),
    () => time,
    bothTimestamped,
  );
  const newer = await newerOffline('example.com:19132', 2000);
  assert.equal(newer.availability, 'offline');
  assert.equal(newer.providerId, 'custom');
  assert.equal(newer.degradedReason, 'conflict');
});

test('default confirm window keeps offline unknown until the window elapses', async () => {
  let time = 1_793_679_000_000;
  const config = resolveBedrockStatusProviderConfig({ YCT_BEDROCK_PROVIDERS: 'mcstatus' });
  assert.equal(config.offlineConfirmMs, 300_000);
  const check = createBedrockStatusChecker(
    async () => Response.json({ online: false, retrieved_at: time, expires_at: time + 60_000 }),
    () => time,
    config,
  );
  const first = await check('example.com:19132', 2000);
  assert.equal(first.availability, 'unknown');
  time += 299_000;
  assert.equal((await check('example.com:19132', 2000)).availability, 'unknown');
  // 越过确认窗，同时越过上一条 unknown 的 8 秒本地缓存。
  time += 8_000;
  const confirmed = await check('example.com:19132', 2000);
  assert.equal(confirmed.availability, 'offline');
});

test('unanimous offline, all failures and partial failures never guess', async () => {
  const time = 1_793_679_000_000;
  const config = resolveBedrockStatusProviderConfig({
    YCT_BEDROCK_PROVIDERS: 'mcstatus,mcsrvstat',
    YCT_BEDROCK_OFFLINE_CONFIRM_MS: '0',
  });
  const make = (handler) => createBedrockStatusChecker(handler, () => time, config);

  const offlineCheck = make(async (url) =>
    url.hostname === 'api.mcstatus.io'
      ? Response.json({ online: false, retrieved_at: time, expires_at: time + 60_000 })
      : Response.json({ online: false }),
  );
  const offline = await offlineCheck('example.com:19132', 2000);
  assert.equal(offline.availability, 'offline');
  assert.equal(offline.providerId, 'mcstatus');
  assert.equal(offline.degraded, undefined);

  const failedCheck = make(async () => new Response('Unavailable', { status: 503 }));
  const failed = await failedCheck('example.com:19132', 2000);
  assert.equal(failed.availability, 'unknown');
  assert.equal(failed.degradedReason, 'all-failed');
  assert.deepEqual(
    failed.providerResults.map((item) => item.outcome),
    ['failed', 'failed'],
  );

  const partialCheck = make(async (url) =>
    url.hostname === 'api.mcstatus.io'
      ? new Response('Unavailable', { status: 503 })
      : Response.json({ online: false }),
  );
  const partial = await partialCheck('example.com:19132', 2000);
  assert.equal(partial.availability, 'unknown');
  assert.equal(partial.degradedReason, 'insufficient');
  assert.deepEqual(
    partial.providerResults.map((item) => item.outcome),
    ['failed', 'offline'],
  );
});

test('a hanging source does not block an online result from another source', async () => {
  const config = resolveBedrockStatusProviderConfig({
    YCT_BEDROCK_PROVIDERS: 'mcstatus#100,mcsrvstat#100',
  });
  const startedAt = Date.now();
  const check = createBedrockStatusChecker(
    async (url, { signal }) => {
      if (url.hostname === 'api.mcstatus.io') {
        return new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('timeout'))),
        );
      }
      return Response.json({ online: true });
    },
    Date.now,
    config,
  );
  const result = await check('example.com:19132', 100);
  assert.equal(result.availability, 'online');
  assert.equal(result.providerId, 'mcsrvstat');
  assert.deepEqual(
    result.providerResults.map((item) => item.outcome),
    ['failed', 'online'],
  );
  assert.ok(Date.now() - startedAt < 500);
});

test('consecutive failures open a circuit, skip the source, then recover after cooldown', async () => {
  let time = 1_793_679_000_000;
  let mcstatusCalls = 0;
  let mcstatusOnline = false;
  const config = resolveBedrockStatusProviderConfig({
    YCT_BEDROCK_PROVIDERS: 'mcstatus,mcsrvstat',
    YCT_BEDROCK_PROVIDER_FAILURE_THRESHOLD: '2',
    YCT_BEDROCK_PROVIDER_COOLDOWN_MS: '60000',
  });
  const check = createBedrockStatusChecker(
    async (url) => {
      if (url.hostname === 'api.mcstatus.io') {
        mcstatusCalls += 1;
        if (mcstatusOnline) {
          return Response.json({ online: true, retrieved_at: time, expires_at: time + 60_000 });
        }
        return new Response('Unavailable', { status: 503 });
      }
      return Response.json({ online: true });
    },
    () => time,
    config,
  );

  const first = await check('example.com:19132', 2000);
  assert.equal(first.availability, 'online');
  assert.equal(first.providerId, 'mcsrvstat');

  time += 16_000;
  const second = await check('example.com:19132', 2000);
  assert.deepEqual(
    second.providerResults.map((item) => item.outcome),
    ['failed', 'online'],
  );
  assert.equal(mcstatusCalls, 2);

  time += 16_000;
  const skipped = await check('example.com:19132', 2000);
  assert.deepEqual(
    skipped.providerResults.map((item) => item.outcome),
    ['skipped', 'online'],
  );
  assert.equal(mcstatusCalls, 2);
  assert.equal(skipped.availability, 'online');

  time += 61_000;
  mcstatusOnline = true;
  const recovered = await check('example.com:19132', 2000);
  assert.equal(mcstatusCalls, 3);
  assert.deepEqual(
    recovered.providerResults.map((item) => item.outcome),
    ['online', 'online'],
  );
  assert.equal(recovered.degraded, undefined);
});

test('offline can require a sustained confirmation window across all sources', async () => {
  let time = 1_793_679_000_000;
  const config = resolveBedrockStatusProviderConfig({
    YCT_BEDROCK_PROVIDERS: 'mcstatus,mcsrvstat',
    YCT_BEDROCK_OFFLINE_CONFIRM_MS: '60000',
  });
  const check = createBedrockStatusChecker(
    async (url) =>
      url.hostname === 'api.mcstatus.io'
        ? Response.json({ online: false, retrieved_at: time, expires_at: time + 60_000 })
        : Response.json({ online: false }),
    () => time,
    config,
  );
  const first = await check('example.com:19132', 2000);
  assert.equal(first.availability, 'unknown');
  assert.equal(first.degradedReason, 'insufficient');

  time += 31_000;
  const second = await check('example.com:19132', 2000);
  assert.equal(second.availability, 'unknown');
  assert.equal(second.degradedReason, 'insufficient');

  time += 31_000;
  const confirmed = await check('example.com:19132', 2000);
  assert.equal(confirmed.availability, 'offline');
  assert.equal(confirmed.degraded, undefined);
});

test('map-first workflow persists all-offline transitions, emits once and restores with online evidence or bounded fallback', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'yct-server-status-'));
  const oldEnv = { ...process.env };
  const oldFetch = globalThis.fetch;
  const oldNow = Date.now;
  let clock = oldNow();
  Date.now = () => clock;
  process.env.YCT_RUNTIME_ROOT = temporary;
  process.env.YCT_PLAYER_LOCATION_STORE_PATH = path.join(temporary, 'players.json');
  process.env.YCT_EVENT_OUTBOX_STORE_PATH = path.join(temporary, 'events.json');
  process.env.YCT_MARKER_BDSLM_BASE_URL = 'http://map.example:19136';
  process.env.YCT_BEDROCK_SERVER_ADDRESS = 'example.com:19132';
  process.env.YCT_BEDROCK_STATUS_ENABLED = 'true';
  process.env.YCT_BEDROCK_OFFLINE_HOLD_MS = '300000';
  // 工作流用例验证离线切换本身；确认窗的独立用例见上方 checker 测试。
  process.env.YCT_BEDROCK_OFFLINE_CONFIRM_MS = '0';
  // 该用例验证工作流语义，不验证熔断；把阈值调高，避免 31s 步进被 60s 冷却干扰。
  process.env.YCT_BEDROCK_PROVIDER_FAILURE_THRESHOLD = '20';
  let mapAvailable = true;
  let external = 'online';
  const requests = [];
  const events = [];
  const unsubscribe = [
    'PlayerLocationPresenceChanged',
    'ServerStatusObserved',
    'PlayerLocationsObserved',
  ].map((type) =>
    getAppEventBus().subscribe(type, (event) => {
      events.push(event);
    }),
  );
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    requests.push(url.hostname);
    if (url.hostname === 'map.example') {
      if (!mapAvailable) throw new Error('Map unavailable');
      return Response.json([
        { text: 'Alice', x: 100, z: 200 },
        { text: 'Bob', x: -10, z: -20 },
      ]);
    }
    assert.ok(['api.mcstatus.io', 'api.mcsrvstat.us'].includes(url.hostname));
    return external === 'error'
      ? new Response('Unavailable', { status: 503 })
      : response(external === 'online');
  };
  const advance = () => {
    clock += 31_000;
    requests.length = 0;
    events.length = 0;
  };
  try {
    await t.test(
      'map success remains online after third-party online; concurrent readers share probes',
      async () => {
        const results = await Promise.all(Array.from({ length: 10 }, () => syncPlayerLocations()));
        assert.ok(results.every((item) => item.status === 'ready' && item.onlineCount === 2));
        assert.deepEqual(requests, ['map.example', 'api.mcstatus.io']);
        const status = await readOperationsServerStatus();
        assert.equal(status.item.availability, 'online');
        assert.equal(status.item.onlinePlayerCount, 2);
        assert.deepEqual(
          status.item.onlinePlayers.map(({ name, x, z }) => ({ name, x, z })),
          [
            { name: 'Alice', x: 100, z: 200 },
            { name: 'Bob', x: -10, z: -20 },
          ],
        );
        assert.ok(status.item.onlinePlayers.every((player) => player.lastSeenAt));
      },
    );
    const before = await readPlayerLocationSnapshot();
    let offlineSince;
    await t.test(
      'external offline wins over a working map and marks every stored player offline',
      async () => {
        advance();
        external = 'offline';
        const result = await syncPlayerLocations();
        assert.equal(result.status, 'unavailable');
        assert.equal(result.onlineCount, 0);
        assert.match(result.message, /外网离线，不可访问/);
        assert.ok(result.snapshot.locations.every((player) => player.presence === 'offline'));
        assert.equal(result.snapshot.lastSuccessfulSyncAt, before.lastSuccessfulSyncAt);
        assert.deepEqual(
          result.snapshot.locations.map(({ x, z, lastSeenAt }) => ({ x, z, lastSeenAt })),
          before.locations.map(({ x, z, lastSeenAt }) => ({ x, z, lastSeenAt })),
        );
        assert.equal(
          events.filter((event) => event.type === 'PlayerLocationPresenceChanged').length,
          2,
        );
        const status = await readOperationsServerStatus();
        assert.equal(status.item.availability, 'offline');
        assert.equal(status.item.onlinePlayerCount, 0);
        assert.deepEqual(status.item.onlinePlayers, []);
        offlineSince = result.snapshot.locations.map((player) => player.offlineSince);
      },
    );
    await t.test(
      'repeated offline preserves offlineSince and does not emit duplicate transitions',
      async () => {
        advance();
        const result = await syncPlayerLocations();
        assert.equal(result.changed, false);
        assert.deepEqual(
          result.snapshot.locations.map((player) => player.offlineSince),
          offlineSince,
        );
        assert.deepEqual(events, []);
      },
    );
    await t.test('detector failure does not resurrect externally offline players', async () => {
      advance();
      external = 'error';
      const result = await syncPlayerLocations();
      assert.equal(result.status, 'unavailable');
      assert.ok(result.snapshot.locations.every((player) => player.presence === 'offline'));
      assert.match(result.message, /等待在线确认/);
    });
    await t.test(
      'all configured sources failing keeps the bounded offline hold instead of guessing',
      async () => {
        process.env.YCT_BEDROCK_PROVIDERS = 'mcstatus,mcsrvstat';
        advance();
        external = 'error';
        const result = await syncPlayerLocations();
        assert.equal(result.status, 'unavailable');
        assert.deepEqual(requests, ['map.example', 'api.mcstatus.io', 'api.mcsrvstat.us']);
        assert.ok(result.snapshot.locations.every((player) => player.presence === 'offline'));
        assert.equal(result.snapshot.unavailableReason, 'external_offline');
        assert.match(result.message, /等待在线确认/);
        delete process.env.YCT_BEDROCK_PROVIDERS;
      },
    );
    await t.test(
      'an intervening map outage preserves unresolved external offline state',
      async () => {
        advance();
        mapAvailable = false;
        await syncPlayerLocations();
        advance();
        mapAvailable = true;
        const result = await syncPlayerLocations();
        assert.equal(result.status, 'unavailable');
        assert.equal(result.snapshot.unavailableReason, 'external_offline');
        assert.ok(result.snapshot.locations.every((player) => player.presence === 'offline'));
      },
    );
    await t.test(
      'positive external evidence restores actual map players and emits recovery',
      async () => {
        advance();
        external = 'online';
        const result = await syncPlayerLocations();
        assert.equal(result.status, 'ready');
        assert.equal(result.snapshot.unavailableReason, undefined);
        assert.ok(
          result.snapshot.locations.every(
            (player) => player.presence === 'online' && !player.offlineSince,
          ),
        );
        assert.equal(
          events.filter((event) => event.type === 'PlayerLocationPresenceChanged').length,
          2,
        );
        assert.ok(
          events.some(
            (event) =>
              event.type === 'ServerStatusObserved' && event.payload.availability === 'online',
          ),
        );
      },
    );
    await t.test('map failure reports unknown and keeps every player presence', async () => {
      advance();
      mapAvailable = false;
      const beforeFailure = await readPlayerLocationSnapshot();
      const result = await syncPlayerLocations();
      assert.equal(result.status, 'unavailable');
      assert.deepEqual(requests, ['map.example']);
      assert.equal(result.snapshot.unavailableReason, 'map_unavailable');
      assert.equal(
        result.onlineCount,
        beforeFailure.locations.filter((player) => player.presence === 'online').length,
      );
      assert.deepEqual(
        result.snapshot.locations.map(({ playerKey, presence, offlineSince }) => ({
          playerKey,
          presence,
          offlineSince,
        })),
        beforeFailure.locations.map(({ playerKey, presence, offlineSince }) => ({
          playerKey,
          presence,
          offlineSince,
        })),
      );
      assert.deepEqual(
        events.filter((event) => event.type === 'PlayerLocationPresenceChanged'),
        [],
      );
      const persisted = JSON.parse(
        await readFile(process.env.YCT_PLAYER_LOCATION_STORE_PATH, 'utf8'),
      );
      assert.equal(persisted.unavailableReason, 'map_unavailable');
      assert.ok(persisted.locations.every((player) => player.presence === 'online'));
      const status = await readOperationsServerStatus();
      assert.equal(status.item.availability, 'unknown');
      assert.equal(status.item.onlinePlayerCount, undefined);
      assert.equal(status.item.onlinePlayers, undefined);
    });
    await t.test(
      'a detector error alone does not override recovered map availability',
      async () => {
        advance();
        mapAvailable = true;
        external = 'error';
        const result = await syncPlayerLocations();
        assert.equal(result.status, 'ready');
        assert.equal(result.onlineCount, 2);
        assert.match(result.message, /尚未完成外网确认/);
      },
    );
    await t.test('a legacy online snapshot keeps its presence when the map fails', async () => {
      advance();
      mapAvailable = false;
      await mergePlayerLocationObservation({
        observedAt: '2026-10-01T00:00:00Z',
        latencyMs: 1,
        locations: [{ playerName: 'Legacy', x: 3, z: 4 }],
      });
      const beforeFailure = await readPlayerLocationSnapshot();
      const result = await syncPlayerLocations();
      assert.equal(result.status, 'unavailable');
      assert.equal(
        result.snapshot.locations.find((player) => player.playerKey === 'legacy')?.presence,
        'online',
      );
      assert.deepEqual(
        result.snapshot.locations.map(({ playerKey, presence }) => ({ playerKey, presence })),
        beforeFailure.locations.map(({ playerKey, presence }) => ({ playerKey, presence })),
      );
      assert.deepEqual(events, []);
    });
    await t.test('unknown probes do not renew the bounded offline hold', async () => {
      advance();
      mapAvailable = true;
      external = 'offline';
      const offline = await syncPlayerLocations();
      const confirmedAt = offline.snapshot.externalOfflineConfirmedAt;
      assert.ok(confirmedAt);
      advance();
      external = 'error';
      const held = await syncPlayerLocations();
      assert.equal(held.status, 'unavailable');
      assert.equal(held.snapshot.externalOfflineConfirmedAt, confirmedAt);
      clock += 300_000;
      const recovered = await syncPlayerLocations();
      assert.equal(recovered.status, 'ready');
      assert.equal(recovered.onlineCount, 2);
      assert.equal(recovered.snapshot.externalOfflineConfirmedAt, undefined);
      assert.match(recovered.message, /确认已过期/);
    });
    await t.test(
      'fresh offline confirmation renews the hold using provider observation time',
      async () => {
        advance();
        external = 'offline';
        const first = await syncPlayerLocations();
        advance();
        const renewed = await syncPlayerLocations();
        assert.notEqual(
          renewed.snapshot.externalOfflineConfirmedAt,
          first.snapshot.externalOfflineConfirmedAt,
        );
        assert.equal(renewed.changed, false);
        assert.equal(
          renewed.snapshot.locations[0].offlineSince,
          first.snapshot.locations[0].offlineSince,
        );
      },
    );
    await t.test(
      'disabling external verdict bypasses the detector and clears the hold',
      async () => {
        process.env.YCT_BEDROCK_STATUS_ENABLED = 'false';
        advance();
        const result = await syncPlayerLocations();
        assert.equal(result.status, 'ready');
        assert.deepEqual(requests, ['map.example']);
        assert.equal(result.snapshot.externalOfflineConfirmedAt, undefined);
        assert.match(result.message, /判定已关闭/);
        advance();
        mapAvailable = false;
        assert.equal((await syncPlayerLocations()).status, 'unavailable');
      },
    );
    await t.test(
      'legacy empty-player offline snapshots acquire a fixed expiry anchor',
      async () => {
        process.env.YCT_BEDROCK_STATUS_ENABLED = 'true';
        mapAvailable = true;
        external = 'error';
        const anchor = new Date(clock - 100_000).toISOString();
        await writeFile(
          process.env.YCT_PLAYER_LOCATION_STORE_PATH,
          JSON.stringify({
            version: 1,
            sourceId: 'bdslm-player-markers',
            locations: [],
            sourceStatus: 'unavailable',
            unavailableReason: 'external_offline',
            lastAttemptAt: anchor,
          }),
        );
        advance();
        const held = await syncPlayerLocations();
        assert.equal(held.status, 'unavailable');
        assert.equal(held.snapshot.externalOfflineConfirmedAt, anchor);
        clock += 200_000;
        assert.equal((await syncPlayerLocations()).status, 'ready');
      },
    );
  } finally {
    unsubscribe.forEach((stop) => stop());
    globalThis.fetch = oldFetch;
    Date.now = oldNow;
    for (const key of Object.keys(process.env)) if (!(key in oldEnv)) delete process.env[key];
    Object.assign(process.env, oldEnv);
    await rm(temporary, { recursive: true, force: true });
  }
});

test('concurrent writes from separate processes never lose updates', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'yct-player-store-'));
  const oldEnv = { ...process.env };
  process.env.YCT_RUNTIME_ROOT = temporary;
  process.env.YCT_PLAYER_LOCATION_STORE_PATH = path.join(temporary, 'players.json');
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const storeUrl = new URL('../../apps/web/lib/player-location-store.ts', import.meta.url).href;
  const tsxCli = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const childScriptPath = path.join(temporary, 'writer.mjs');
  await writeFile(
    childScriptPath,
    [
      `import { mergePlayerLocationObservation } from ${JSON.stringify(storeUrl)};`,
      'const [name, count] = process.argv.slice(2);',
      'for (let index = 0; index < Number(count); index += 1) {',
      '  await mergePlayerLocationObservation({',
      '    observedAt: new Date().toISOString(),',
      '    latencyMs: 1,',
      '    locations: [{ playerName: name, x: index, z: index }],',
      '  });',
      '}',
    ].join('\n'),
    'utf8',
  );
  const run = (name) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [tsxCli, childScriptPath, name, '20'], {
        env: { ...process.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk;
      });
      child.stderr.on('data', (chunk) => {
        output += chunk;
      });
      child.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`${name} exited ${code}: ${output}`));
      });
    });
  try {
    await Promise.all([run('ConcurrentA'), run('ConcurrentB')]);
    const snapshot = await readPlayerLocationSnapshot();
    assert.deepEqual(snapshot.locations.map((player) => player.playerKey).sort(), [
      'concurrenta',
      'concurrentb',
    ]);
    // 两个进程各写 20 次：若读改写在跨进程层面不加锁，revision 会因覆盖写而少于 40。
    assert.equal(snapshot.revision, 40);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in oldEnv)) delete process.env[key];
    Object.assign(process.env, oldEnv);
    await rm(temporary, { recursive: true, force: true });
  }
});
