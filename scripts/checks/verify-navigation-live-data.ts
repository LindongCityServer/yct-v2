/**
 * 导航实时数据/后端校验：本人位置窄接口 + 重规划接口。
 *
 * 覆盖：
 * 1. live 状态/新鲜度/ageMs 纯逻辑（ready/stale/offline/no_record/unavailable、warn 窗口、缺失 observedAt）；
 * 2. replan 方案选择纯逻辑（沿用原 optionId、回退、不可导航）；
 * 3. 实时同步短缓存/single-flight、跳过外部 Bedrock 探测、失败保留最后位置、external_offline 确认窗；
 * 4. 两个接口的鉴权/状态码/响应字段（临时数据文件 + mock fetch，不访问网络与真实数据）。
 *
 * 运行：pnpm exec tsx --test scripts/checks/verify-navigation-live-data.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { MapMarkerSnapshot } from '@yct/contracts';
import { GET as liveLocationRoute } from '../../apps/web/app/api/map/navigation/live-location/route';
import { POST as replanRoute } from '../../apps/web/app/api/map/navigation/replan/route';
import {
  buildLiveLocation,
  getLiveLocationFreshnessLevel,
  type BuildLiveLocationInput,
  type LiveLocationFreshness,
  type LiveLocationRecordInput,
} from '../../apps/web/lib/map-navigation/live-location';
import {
  MapRoutePlanError,
  planMapNavigation,
  planMapNavigationReplan,
  selectMapNavigationReplanOption,
} from '../../apps/web/lib/map-route-plan/service';
import type { RouteNavigationLeg, RoutePlanOption } from '../../apps/web/lib/map-route-plan/types';
import { readPlayerLocationSnapshot } from '../../apps/web/lib/player-location-store';
import { syncLivePlayerLocations } from '../../apps/web/lib/player-location-workflow';
import { readRuntimeConfig } from '../../apps/web/lib/runtime-config';

const sessionCookieName = 'yct.account_snapshot';
const liveFreshness: LiveLocationFreshness = { warnAfterMs: 15_000, staleAfterMs: 30_000 };

// ─────────────────────────── 1. live 纯逻辑 ───────────────────────────

const fixedNowMs = Date.parse('2026-12-15T12:00:00.000Z');

function liveRecord(overrides: Partial<LiveLocationRecordInput> = {}): LiveLocationRecordInput {
  return {
    playerName: 'Alice',
    x: 100,
    z: 200,
    presence: 'online',
    observedAt: new Date(fixedNowMs - 4_000).toISOString(),
    lastSeenAt: new Date(fixedNowMs - 4_000).toISOString(),
    ...overrides,
  };
}

function liveAt(
  overrides: Partial<BuildLiveLocationInput> = {},
): ReturnType<typeof buildLiveLocation> {
  return buildLiveLocation({
    playerName: 'Alice',
    locations: [liveRecord()],
    sourceStatus: 'ready',
    nowMs: fixedNowMs,
    freshness: liveFreshness,
    ...overrides,
  });
}

test('live helper: ready uses server now - observedAt and only returns the current account', () => {
  const live = liveAt({
    playerName: 'alice',
    locations: [
      liveRecord({ playerName: 'Bob', x: 1, z: 2 }),
      liveRecord({ playerName: 'Alice', x: 100, z: 200 }),
      liveRecord({ playerName: 'Carol', x: 9, z: 9 }),
    ],
  });

  assert.equal(live.status, 'ready');
  assert.equal(live.playerName, 'Alice');
  assert.equal(live.x, 100);
  assert.equal(live.z, 200);
  assert.equal(live.presence, 'online');
  assert.equal(live.ageMs, 4_000);
  assert.equal(live.stale, false);
  assert.equal(live.sourceStatus, 'ready');
  assert.equal(live.checkedAt, new Date(fixedNowMs).toISOString());
  assert.deepEqual(live.freshness, liveFreshness);
  assert.equal(live.observedAt, new Date(fixedNowMs - 4_000).toISOString());
  assert.equal(live.lastSeenAt, new Date(fixedNowMs - 4_000).toISOString());
  assert.equal('message' in live, false);
  assert.equal(JSON.stringify(live).includes('Bob'), false);
  assert.equal(JSON.stringify(live).includes('Carol'), false);
});

test('live helper: age boundaries keep warn-window positions ready and only mark > staleAfterMs stale', () => {
  const ageAt = (ageMs: number) =>
    liveAt({
      locations: [liveRecord({ observedAt: new Date(fixedNowMs - ageMs).toISOString() })],
    });

  assert.equal(getLiveLocationFreshnessLevel(0, liveFreshness), 'fresh');
  assert.equal(getLiveLocationFreshnessLevel(15_000, liveFreshness), 'fresh');
  assert.equal(getLiveLocationFreshnessLevel(15_001, liveFreshness), 'warn');
  assert.equal(getLiveLocationFreshnessLevel(30_000, liveFreshness), 'warn');
  assert.equal(getLiveLocationFreshnessLevel(30_001, liveFreshness), 'stale');

  const atWarnStart = ageAt(15_001);
  assert.equal(atWarnStart.status, 'ready');
  assert.equal(atWarnStart.stale, false);
  assert.equal(atWarnStart.ageMs, 15_001);

  const atStaleBoundary = ageAt(30_000);
  assert.equal(atStaleBoundary.status, 'ready');
  assert.equal(atStaleBoundary.stale, false);
  assert.equal(atStaleBoundary.ageMs, 30_000);

  const justStale = ageAt(30_001);
  assert.equal(justStale.status, 'stale');
  assert.equal(justStale.stale, true);
  assert.equal(justStale.ageMs, 30_001);
  assert.match(justStale.message ?? '', /过期/);

  const veryStale = ageAt(120_000);
  assert.equal(veryStale.status, 'stale');
  assert.equal(veryStale.stale, true);
  assert.equal(veryStale.ageMs, 120_000);
});

test('live helper: offline keeps last known coordinate, no_record is explicit, and old data is never ready', () => {
  const offline = liveAt({
    locations: [
      liveRecord({
        presence: 'offline',
        observedAt: new Date(fixedNowMs - 2_000).toISOString(),
        lastSeenAt: new Date(fixedNowMs - 90_000).toISOString(),
      }),
    ],
  });
  assert.equal(offline.status, 'offline');
  assert.equal(offline.presence, 'offline');
  assert.equal(offline.x, 100);
  assert.equal(offline.z, 200);
  assert.equal(offline.lastSeenAt, new Date(fixedNowMs - 90_000).toISOString());
  assert.equal(offline.stale, false);
  assert.match(offline.message ?? '', /不在线/);

  const noRecord = liveAt({ playerName: 'alice', locations: [] });
  assert.equal(noRecord.status, 'no_record');
  assert.equal(noRecord.playerName, 'alice');
  assert.equal('x' in noRecord, false);
  assert.equal('z' in noRecord, false);
  assert.equal('ageMs' in noRecord, false);
  assert.equal('stale' in noRecord, false);
  assert.equal(noRecord.sourceStatus, 'ready');
  assert.match(noRecord.message ?? '', /位置记录/);

  const otherOnly = liveAt({ locations: [liveRecord({ playerName: 'Bob' })] });
  assert.equal(otherOnly.status, 'no_record');
  assert.equal('x' in otherOnly, false);
});

test('live helper: unavailable source wins and missing observedAt is never treated as fresh', () => {
  for (const sourceStatus of ['unavailable', 'not_configured'] as const) {
    const withRecord = liveAt({ sourceStatus });
    assert.equal(withRecord.status, 'unavailable');
    assert.equal(withRecord.sourceStatus, sourceStatus);
    assert.equal(withRecord.x, 100);
    assert.equal(withRecord.z, 200);
    assert.match(withRecord.message ?? '', /最后已知位置/);

    const withoutRecord = liveAt({ sourceStatus, locations: [] });
    assert.equal(withoutRecord.status, 'unavailable');
    assert.equal(withoutRecord.sourceStatus, sourceStatus);
    assert.equal('x' in withoutRecord, false);
    assert.match(withoutRecord.message ?? '', /无法/);
  }

  for (const observedAt of ['', 'not-a-date', '   ']) {
    const missingTime = liveAt({ locations: [liveRecord({ observedAt })] });
    assert.equal(missingTime.status, 'unavailable', JSON.stringify(observedAt));
    assert.equal(missingTime.stale, true);
    assert.equal('observedAt' in missingTime, false);
    assert.equal('ageMs' in missingTime, false);
    assert.equal(missingTime.x, 100);
    assert.match(missingTime.message ?? '', /时间戳/);
  }

  // 离线即使时间戳缺失也保持 offline，但不能给出可用的 ageMs。
  const offlineWithoutTime = liveAt({
    locations: [liveRecord({ presence: 'offline', observedAt: '' })],
  });
  assert.equal(offlineWithoutTime.status, 'offline');
  assert.equal(offlineWithoutTime.stale, true);
  assert.equal('ageMs' in offlineWithoutTime, false);
});

test('live helper: future observedAt is clamped to 0 and freshness comes from the supplied config', () => {
  const future = liveAt({
    locations: [liveRecord({ observedAt: new Date(fixedNowMs + 5_000).toISOString() })],
    freshness: { warnAfterMs: 1_000, staleAfterMs: 5_000 },
  });
  assert.equal(future.status, 'ready');
  assert.equal(future.ageMs, 0);
  assert.equal(future.stale, false);
  assert.deepEqual(future.freshness, { warnAfterMs: 1_000, staleAfterMs: 5_000 });

  const customStale = liveAt({
    locations: [liveRecord({ observedAt: new Date(fixedNowMs - 6_000).toISOString() })],
    freshness: { warnAfterMs: 1_000, staleAfterMs: 5_000 },
  });
  assert.equal(customStale.status, 'stale');
  assert.equal(customStale.stale, true);
  assert.equal(customStale.ageMs, 6_000);
});

// ─────────────────────────── 2. replan 纯选择 ───────────────────────────

function navigationLeg(input: {
  mode: 'walk' | 'taxi';
  quality?: 'road' | 'access' | 'direct';
}): RouteNavigationLeg {
  const quality = input.quality ?? 'road';
  return {
    id: `${input.mode}-${quality}`,
    mode: input.mode,
    quality,
    label: input.mode === 'taxi' ? '打车' : '步行',
    startLabel: '起点',
    endLabel: '终点',
    points: [
      { x: 0, y: 64, z: 0 },
      { x: 10, y: 64, z: 0 },
    ],
    distance: 10,
    durationSeconds: 10,
    actions: [],
  };
}

function routeOption(input: {
  id: string;
  modes: RoutePlanOption['modes'];
  legs?: RouteNavigationLeg[] | null;
}): RoutePlanOption {
  const legs = input.legs === null ? undefined : input.legs;
  return {
    id: input.id,
    title: input.id,
    summary: '',
    icon: 'directions_walk',
    color: '#000000',
    coordinates: [
      [0, 0],
      [10, 0],
    ],
    markerIds: [],
    modes: input.modes,
    estimatedDistance: 10,
    estimatedMinutes: 1,
    transferCount: 0,
    walkingDistance: 10,
    steps: [],
    note: '',
    ...(legs
      ? {
          navigation: {
            distance: 10,
            durationSeconds: 10,
            legs,
          },
        }
      : {}),
  };
}

function walkOption(id: string, legs?: RouteNavigationLeg[] | null): RoutePlanOption {
  return routeOption({
    id,
    modes: ['walk'],
    legs: legs === undefined ? [navigationLeg({ mode: 'walk', quality: 'road' })] : legs,
  });
}

function taxiOption(id: string, legs?: RouteNavigationLeg[] | null): RoutePlanOption {
  return routeOption({
    id,
    modes: ['taxi'],
    legs:
      legs === undefined
        ? [
            navigationLeg({ mode: 'walk', quality: 'access' }),
            navigationLeg({ mode: 'taxi', quality: 'road' }),
            navigationLeg({ mode: 'walk', quality: 'access' }),
          ]
        : legs,
  });
}

test('replan selection: preferred optionId is kept only when it is navigable in the requested mode', () => {
  const options = [
    walkOption('walk-first'),
    walkOption('walk-preferred'),
    walkOption('walk-third'),
  ];
  assert.equal(
    selectMapNavigationReplanOption(options, { mode: 'walk', optionId: 'walk-preferred' }).id,
    'walk-preferred',
  );
  // 前后空白也按原 ID 匹配。
  assert.equal(
    selectMapNavigationReplanOption(options, { mode: 'walk', optionId: '  walk-preferred  ' }).id,
    'walk-preferred',
  );

  // 原方案存在但已不可导航（含 direct 段）→ 回退到同 mode 第一条可导航方案。
  const withBrokenPreferred = [
    walkOption('walk-direct', [navigationLeg({ mode: 'walk', quality: 'direct' })]),
    walkOption('walk-road'),
    walkOption('walk-alt'),
  ];
  assert.equal(
    selectMapNavigationReplanOption(withBrokenPreferred, {
      mode: 'walk',
      optionId: 'walk-direct',
    }).id,
    'walk-road',
  );
});

test('replan selection: missing optionId falls back in engine order and skips non-navigable options', () => {
  const options = [
    walkOption('walk-access-only', [navigationLeg({ mode: 'walk', quality: 'access' })]),
    walkOption('walk-no-navigation', null),
    walkOption('walk-direct', [navigationLeg({ mode: 'walk', quality: 'direct' })]),
    walkOption('walk-road-a'),
    walkOption('walk-road-b'),
  ];

  assert.equal(selectMapNavigationReplanOption(options, { mode: 'walk' }).id, 'walk-road-a');
  assert.equal(
    selectMapNavigationReplanOption(options, { mode: 'walk', optionId: 'gone' }).id,
    'walk-road-a',
  );
  // 仅存在 access 段（没有 road 段）的方案不可导航；taxi 需要 taxi road 段。
  assert.equal(
    selectMapNavigationReplanOption(options, { mode: 'walk', optionId: 'walk-access-only' }).id,
    'walk-road-a',
  );
  assert.equal(
    selectMapNavigationReplanOption(options, { mode: 'walk', optionId: 'walk-no-navigation' }).id,
    'walk-road-a',
  );
  assert.equal(
    selectMapNavigationReplanOption(options, { mode: 'walk', optionId: 'walk-direct' }).id,
    'walk-road-a',
  );
});

test('replan selection: walk/taxi are separated and access+road taxi plans are navigable', () => {
  const options = [
    taxiOption('taxi-first'),
    walkOption('walk-first'),
    routeOption({
      id: 'taxi-wrong-road',
      modes: ['taxi'],
      legs: [navigationLeg({ mode: 'walk', quality: 'road' })],
    }),
    walkOption('walk-second', [
      navigationLeg({ mode: 'walk', quality: 'access' }),
      navigationLeg({ mode: 'walk', quality: 'road' }),
    ]),
  ];

  assert.equal(selectMapNavigationReplanOption(options, { mode: 'walk' }).id, 'walk-first');
  assert.equal(selectMapNavigationReplanOption(options, { mode: 'taxi' }).id, 'taxi-first');
  assert.equal(
    selectMapNavigationReplanOption(options, { mode: 'walk', optionId: 'taxi-first' }).id,
    'walk-first',
  );
  assert.equal(
    selectMapNavigationReplanOption(options, { mode: 'taxi', optionId: 'taxi-wrong-road' }).id,
    'taxi-first',
  );
  // 带 access 段的纯步行方案仍可导航。
  assert.equal(
    selectMapNavigationReplanOption(options, { mode: 'walk', optionId: 'walk-second' }).id,
    'walk-second',
  );
});

test('replan selection: no navigable option throws not_navigable', () => {
  const noNavigable = [
    walkOption('walk-direct', [navigationLeg({ mode: 'walk', quality: 'direct' })]),
    walkOption('walk-access', [navigationLeg({ mode: 'walk', quality: 'access' })]),
    walkOption('walk-missing-navigation', null),
  ];

  for (const options of [noNavigable, []]) {
    assert.throws(
      () => selectMapNavigationReplanOption(options, { mode: 'walk', optionId: 'walk-direct' }),
      (error: unknown) => {
        assert.ok(error instanceof MapRoutePlanError);
        assert.equal(error.kind, 'not_navigable');
        assert.deepEqual(error.candidates, []);
        assert.match(error.message, /逐向导航/);
        return true;
      },
    );
  }

  // taxi 没有 taxi road 段时同样不可导航。
  assert.throws(
    () =>
      selectMapNavigationReplanOption([walkOption('walk-road')], {
        mode: 'taxi',
        optionId: 'walk-road',
      }),
    (error: unknown) => error instanceof MapRoutePlanError && error.kind === 'not_navigable',
  );
});

// ─────────────────────────── 3. 工作流/缓存/离线语义 ───────────────────────────

function withEnv(overrides: Record<string, string | undefined>): () => void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitForFetchCalls(
  calls: readonly string[],
  expected: number,
  label: string,
): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (calls.length >= expected) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`等待 fetch 调用超时（${label}）：${calls.join(', ')}`);
}

test('live sync: short single-flight cache skips Bedrock, preserves last position and respects external-offline hold', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'yct-nav-live-workflow-'));
  const playerStorePath = path.join(temporary, 'players.json');
  const outboxPath = path.join(temporary, 'events.json');
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  let clock = originalNow();
  Date.now = () => clock;

  const restoreEnv = withEnv({
    YCT_PLAYER_LOCATION_STORE_PATH: playerStorePath,
    YCT_EVENT_OUTBOX_STORE_PATH: outboxPath,
    YCT_MARKER_BDSLM_BASE_URL: 'http://map.example:19136',
    YCT_MARKER_BDSLM_TIMEOUT_MS: '2000',
    YCT_BEDROCK_STATUS_ENABLED: 'true',
    YCT_BEDROCK_OFFLINE_HOLD_MS: '300000',
    YCT_NAV_LIVE_CACHE_MS: '2500',
    YCT_NAV_LIVE_STALE_WARN_MS: '15000',
    YCT_NAV_LIVE_STALE_MS: '30000',
  });

  let mode: 'online' | 'empty' | 'error' = 'online';
  let gate: ReturnType<typeof createDeferred> | undefined;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input : input.url,
    );
    calls.push(`${url.hostname}${url.pathname}`);
    if (url.hostname === 'map.example') {
      if (gate) {
        await gate.promise;
      }
      if (mode === 'error') {
        throw new Error('BDSLM unavailable');
      }
      if (mode === 'empty') {
        return Response.json([]);
      }
      return Response.json({
        playerMarkers: [
          { text: 'Alice', x: 100, z: 200, imageRotation: Math.PI / 2 },
          { text: 'Bob', x: -10, z: -20 },
        ],
      });
    }
    // 实时路径不应触发外部 MCBE 探测；保留一个慢响应让回归更明显。
    if (url.hostname === 'api.mcstatus.io' || url.hostname === 'api.mcsrvstat.us') {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return Response.json({
        online: true,
        retrieved_at: clock,
        expires_at: clock + 60_000,
      });
    }
    throw new Error(`unexpected fetch: ${url.href}`);
  }) as typeof fetch;

  try {
    const config = readRuntimeConfig();
    assert.equal(config.liveNavigationCacheMs, 2_500);
    assert.equal(config.liveNavigationStaleWarnMs, 15_000);
    assert.equal(config.liveNavigationStaleMs, 30_000);

    const first = await syncLivePlayerLocations();
    assert.equal(first.status, 'ready');
    assert.equal(first.onlineCount, 2);
    assert.deepEqual(calls, ['map.example/api/map/getPlayerMarkers']);
    assert.equal(first.snapshot.locations.length, 2);
    assert.equal(
      first.snapshot.locations.find((item) => item.playerName === 'Alice')?.heading,
      -90,
    );

    // 短缓存命中：2500ms 内不重复请求 BDSLM。
    const cached = await syncLivePlayerLocations();
    assert.equal(cached.status, 'ready');
    assert.equal(calls.length, 1);

    // 过期后并发请求共享同一个 single-flight，不额外请求。
    clock += 3_000;
    gate = createDeferred();
    const pending = [syncLivePlayerLocations(), syncLivePlayerLocations()];
    await waitForFetchCalls(calls, 2, 'single-flight');
    gate.resolve();
    const [flightA, flightB] = await Promise.all(pending);
    gate = undefined;
    assert.equal(calls.length, 2, 'concurrent live sync should share one BDSLM request');
    assert.equal(flightA.status, 'ready');
    assert.equal(flightB.status, 'ready');

    // 位置源失败：只标 sourceStatus=unavailable，玩家仍保留在线与最后位置。
    clock += 3_000;
    mode = 'error';
    const failed = await syncLivePlayerLocations();
    assert.equal(failed.status, 'unavailable');
    assert.equal(failed.snapshot.sourceStatus, 'unavailable');
    const aliceAfterFailure = failed.snapshot.locations.find(
      (location) => location.playerName === 'Alice',
    );
    assert.equal(aliceAfterFailure?.presence, 'online');
    assert.equal(aliceAfterFailure?.x, 100);
    assert.equal(aliceAfterFailure?.z, 200);
    const liveAfterFailure = buildLiveLocation({
      playerName: 'Alice',
      locations: failed.snapshot.locations,
      sourceStatus: failed.status,
      nowMs: Date.now(),
      freshness: liveFreshness,
    });
    assert.equal(liveAfterFailure.status, 'unavailable');
    assert.equal(liveAfterFailure.x, 100);
    assert.match(liveAfterFailure.message ?? '', /最后已知位置/);

    // BDSLM 返回空名单：缺席即离线，但保留最后已知坐标（供地图页与窄接口展示）。
    clock += 3_000;
    mode = 'empty';
    const offline = await syncLivePlayerLocations();
    assert.equal(offline.status, 'ready');
    assert.equal(offline.onlineCount, 0);
    const aliceOffline = offline.snapshot.locations.find(
      (location) => location.playerName === 'Alice',
    );
    assert.equal(aliceOffline?.presence, 'offline');
    assert.equal(aliceOffline?.x, 100);
    assert.equal(aliceOffline?.z, 200);
    const liveOffline = buildLiveLocation({
      playerName: 'Alice',
      locations: offline.snapshot.locations,
      sourceStatus: offline.status,
      nowMs: Date.now(),
      freshness: liveFreshness,
    });
    assert.equal(liveOffline.status, 'offline');
    assert.equal(liveOffline.x, 100);
    assert.equal(liveOffline.z, 200);
    assert.equal(liveOffline.presence, 'offline');

    // 地图/采集器已确认的 external_offline 确认窗：实时路径不探测 Bedrock，确认窗内不恢复在线。
    clock += 3_000;
    const holdAt = new Date(clock).toISOString();
    await writeFile(
      playerStorePath,
      JSON.stringify({
        version: 1,
        revision: 7,
        sourceId: 'bdslm-player-markers',
        lastAttemptAt: holdAt,
        sourceStatus: 'unavailable',
        unavailableReason: 'external_offline',
        externalOfflineConfirmedAt: holdAt,
        locations: [
          {
            playerKey: 'alice',
            playerName: 'Alice',
            x: 100,
            z: 200,
            presence: 'offline',
            firstSeenAt: holdAt,
            observedAt: holdAt,
            lastSeenAt: new Date(clock - 60_000).toISOString(),
            offlineSince: holdAt,
          },
        ],
      }),
      'utf8',
    );
    mode = 'online';
    const callsBeforeHold = calls.length;
    const held = await syncLivePlayerLocations();
    assert.equal(held.status, 'unavailable');
    assert.equal(calls.length, callsBeforeHold, 'hold must not trigger BDSLM or Bedrock requests');
    assert.equal(held.snapshot.unavailableReason, 'external_offline');

    // 确认窗过期后按 BDSLM 结果恢复在线。
    clock += 300_000 + 1_000;
    const recovered = await syncLivePlayerLocations();
    assert.equal(recovered.status, 'ready');
    assert.equal(recovered.onlineCount, 2);
    assert.equal(recovered.snapshot.unavailableReason, undefined);
    assert.equal(
      recovered.snapshot.locations.find((location) => location.playerName === 'Alice')?.presence,
      'online',
    );
    assert.ok(
      calls.every((call) => call.startsWith('map.example/')),
      `实时路径不应请求外部 Bedrock 探测：${calls.join(', ')}`,
    );
  } finally {
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
    restoreEnv();
    await rm(temporary, { recursive: true, force: true });
  }
});

test('runtime config: live navigation defaults and env overrides', () => {
  const restoreDefaults = withEnv({
    YCT_NAV_LIVE_CACHE_MS: undefined,
    YCT_NAV_LIVE_STALE_WARN_MS: undefined,
    YCT_NAV_LIVE_STALE_MS: undefined,
  });
  try {
    const defaults = readRuntimeConfig();
    assert.equal(defaults.liveNavigationCacheMs, 750);
    assert.equal(defaults.liveNavigationStaleWarnMs, 20_000);
    assert.equal(defaults.liveNavigationStaleMs, 30_000);
  } finally {
    restoreDefaults();
  }

  const restoreOverrides = withEnv({
    YCT_NAV_LIVE_CACHE_MS: '0',
    YCT_NAV_LIVE_STALE_WARN_MS: '2000',
    YCT_NAV_LIVE_STALE_MS: '5000',
  });
  try {
    const overridden = readRuntimeConfig();
    assert.equal(overridden.liveNavigationCacheMs, 0);
    assert.equal(overridden.liveNavigationStaleWarnMs, 2_000);
    assert.equal(overridden.liveNavigationStaleMs, 5_000);
  } finally {
    restoreOverrides();
  }

  // 非法值回落到默认值。
  const restoreInvalid = withEnv({
    YCT_NAV_LIVE_CACHE_MS: 'not-a-number',
    YCT_NAV_LIVE_STALE_WARN_MS: '-1',
    YCT_NAV_LIVE_STALE_MS: '99999999',
  });
  try {
    const invalid = readRuntimeConfig();
    assert.equal(invalid.liveNavigationCacheMs, 750);
    assert.equal(invalid.liveNavigationStaleWarnMs, 20_000);
    assert.equal(invalid.liveNavigationStaleMs, 30_000);
  } finally {
    restoreInvalid();
  }
});

// ─────────────────────────── 4. 接口：live-location 鉴权与响应 ───────────────────────────

/**
 * 脚本直接调用 route handler 时不需要额外依赖 next：构造与 NextRequest 同形的 Request
 * （cookies.get 读取 Cookie，其余交给标准 Request），避免 scripts/ 目录解析不到 next。
 */
function createCookieRequest(
  url: string,
  init: RequestInit & { cookie?: string } = {},
): Request & { cookies: { get(name: string): { value: string } | undefined } } {
  const { cookie, ...requestInit } = init;
  const headers = new Headers(requestInit.headers);
  if (cookie) {
    headers.set('cookie', cookie);
  }
  const request = new Request(url, { ...requestInit, headers });
  const cookies = new Map<string, string>();
  for (const part of (cookie ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name && value) {
      cookies.set(name, value);
    }
  }
  return Object.assign(request, {
    cookies: {
      get(name: string) {
        const value = cookies.get(name);
        return value === undefined ? undefined : { value };
      },
    },
  });
}

function liveRequest(sessionId?: string): Parameters<typeof liveLocationRoute>[0] {
  return createCookieRequest('http://localhost/api/map/navigation/live-location', {
    cookie: sessionId ? `${sessionCookieName}=${sessionId}` : undefined,
  }) as unknown as Parameters<typeof liveLocationRoute>[0];
}

function createSession(input: {
  id: string;
  verified: boolean;
  serverAccountName?: string;
  expiresAt?: string;
}) {
  const now = Date.now();
  return {
    id: input.id,
    createdAt: new Date(now).toISOString(),
    expiresAt: input.expiresAt ?? new Date(now + 60 * 60 * 1000).toISOString(),
    ldpassSession: {
      authenticated: true,
      user: {
        id: `ldpass-${input.id}`,
        username: '检查用户',
        email: 'check@example.invalid',
        role: 'member',
        status: 'Active',
        ...(input.serverAccountName ? { serverAccountName: input.serverAccountName } : {}),
        serverAccountVerified: input.verified,
      },
    },
    snapshot: {},
  };
}

test('GET live-location: 401/403/200 auth, own-only payload, no-store and offline transitions', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'yct-nav-live-route-'));
  const playerStorePath = path.join(temporary, 'players.json');
  const sessionStorePath = path.join(temporary, 'sessions.json');
  const outboxPath = path.join(temporary, 'events.json');
  const originalFetch = globalThis.fetch;

  await writeFile(
    sessionStorePath,
    JSON.stringify({
      version: 1,
      sessions: [
        createSession({
          id: 'verified-session',
          verified: true,
          serverAccountName: 'Alice',
        }),
        createSession({
          id: 'unverified-session',
          verified: false,
          serverAccountName: 'Alice',
        }),
        createSession({
          id: 'unbound-session',
          verified: false,
        }),
        createSession({
          id: 'expired-session',
          verified: true,
          serverAccountName: 'Alice',
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      ],
    }),
    'utf8',
  );

  const restoreEnv = withEnv({
    YCT_SESSION_STORE_PATH: sessionStorePath,
    YCT_PLAYER_LOCATION_STORE_PATH: playerStorePath,
    YCT_EVENT_OUTBOX_STORE_PATH: outboxPath,
    YCT_MARKER_BDSLM_BASE_URL: 'http://route-map.example:19136',
    YCT_MARKER_BDSLM_TIMEOUT_MS: '2000',
    YCT_BEDROCK_STATUS_ENABLED: 'true',
    YCT_NAV_LIVE_CACHE_MS: '0',
    YCT_NAV_LIVE_STALE_WARN_MS: '12000',
    YCT_NAV_LIVE_STALE_MS: '22000',
  });

  let mode: 'online' | 'only-bob' | 'error' = 'online';
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input : input.url,
    );
    calls.push(`${url.hostname}${url.pathname}`);
    if (url.hostname === 'route-map.example') {
      if (mode === 'error') {
        throw new Error('BDSLM unavailable');
      }
      if (mode === 'only-bob') {
        return Response.json([{ text: 'Bob', x: -10, z: -20 }]);
      }
      return Response.json({
        playerMarkers: [
          { text: 'Alice', x: 100, z: 200, imageRotation: Math.PI / 2 },
          { text: 'Bob', x: -10, z: -20 },
        ],
      });
    }
    throw new Error(`unexpected fetch in live route: ${url.href}`);
  }) as typeof fetch;

  try {
    // 1) 未登录 → 401，不触发任何位置同步请求。
    const anonymous = await liveLocationRoute(liveRequest());
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.headers.get('cache-control') ?? '', /no-store/);
    assert.deepEqual(await anonymous.json(), {
      error: {
        code: 'login_required',
        message: '查看实时位置需要先登录临东通账号。',
      },
    });
    assert.equal(calls.length, 0);

    // 2) 已登录但未验证服务器账号 / 未绑定 → 403，同样不请求位置源。
    for (const sessionId of ['unverified-session', 'unbound-session']) {
      const forbidden = await liveLocationRoute(liveRequest(sessionId));
      assert.equal(forbidden.status, 403, sessionId);
      assert.match(forbidden.headers.get('cache-control') ?? '', /no-store/);
      const payload = (await forbidden.json()) as {
        error?: { code?: string; message?: string };
      };
      assert.equal(payload.error?.code, 'binding_required');
      assert.match(payload.error?.message ?? '', /绑定/);
    }
    assert.equal(calls.length, 0);

    // 3) 过期会话按未登录处理。
    const expired = await liveLocationRoute(liveRequest('expired-session'));
    assert.equal(expired.status, 401);
    assert.equal(
      ((await expired.json()) as { error?: { code?: string } }).error?.code,
      'login_required',
    );
    assert.equal(calls.length, 0);

    // 4) 已验证本人 → 200 ready，只返回本人，不返回 Bob/头像；freshness 来自配置。
    const readyResponse = await liveLocationRoute(liveRequest('verified-session'));
    assert.equal(readyResponse.status, 200);
    assert.match(readyResponse.headers.get('cache-control') ?? '', /no-store/);
    const readyText = await readyResponse.text();
    assert.equal(readyText.includes('Bob'), false);
    assert.equal(readyText.includes('avatar'), false);
    const readyPayload = JSON.parse(readyText) as {
      live: Record<string, unknown>;
    };
    assert.equal(readyPayload.live.status, 'ready');
    assert.equal(readyPayload.live.playerName, 'Alice');
    assert.equal(readyPayload.live.x, 100);
    assert.equal(readyPayload.live.z, 200);
    assert.equal(readyPayload.live.presence, 'online');
    assert.equal(readyPayload.live.sourceStatus, 'ready');
    assert.equal(readyPayload.live.stale, false);
    assert.ok(typeof readyPayload.live.ageMs === 'number' && readyPayload.live.ageMs >= 0);
    assert.ok(Number.isFinite(Date.parse(String(readyPayload.live.checkedAt))));
    assert.deepEqual(readyPayload.live.freshness, {
      warnAfterMs: 12_000,
      staleAfterMs: 22_000,
    });
    assert.equal('message' in readyPayload.live, false);
    assert.deepEqual(calls, ['route-map.example/api/map/getPlayerMarkers']);

    // 5) BDSLM 失败 → 200 unavailable，保留最后已知位置，不把玩家标成离线。
    mode = 'error';
    const unavailableResponse = await liveLocationRoute(liveRequest('verified-session'));
    assert.equal(unavailableResponse.status, 200);
    const unavailablePayload = (await unavailableResponse.json()) as {
      live: Record<string, unknown>;
    };
    assert.equal(unavailablePayload.live.status, 'unavailable');
    assert.equal(unavailablePayload.live.sourceStatus, 'unavailable');
    assert.equal(unavailablePayload.live.x, 100);
    assert.equal(unavailablePayload.live.z, 200);
    assert.match(String(unavailablePayload.live.message), /最后已知位置/);
    const snapshotAfterFailure = await readPlayerLocationSnapshot();
    assert.equal(
      snapshotAfterFailure.locations.find((location) => location.playerName === 'Alice')?.presence,
      'online',
    );

    // 6) BDSLM 返回名单里没有 Alice → offline，带最后已知坐标。
    mode = 'only-bob';
    const offlineResponse = await liveLocationRoute(liveRequest('verified-session'));
    assert.equal(offlineResponse.status, 200);
    const offlinePayload = (await offlineResponse.json()) as {
      live: Record<string, unknown>;
    };
    assert.equal(offlinePayload.live.status, 'offline');
    assert.equal(offlinePayload.live.presence, 'offline');
    assert.equal(offlinePayload.live.x, 100);
    assert.equal(offlinePayload.live.z, 200);
    assert.equal(offlinePayload.live.sourceStatus, 'ready');
    assert.match(String(offlinePayload.live.message), /不在线/);
    assert.ok(
      calls.every((call) => call.startsWith('route-map.example/')),
      `live-location 不应请求外部 Bedrock：${calls.join(', ')}`,
    );
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
    await rm(temporary, { recursive: true, force: true });
  }
});

// ─────────────────────────── 5. 接口：replan 校验/回退/错误映射 ───────────────────────────

function roadFixtureMarkers(): MapMarkerSnapshot['markers'] {
  return [
    {
      id: 'road-main',
      label: '测试路',
      categoryId: 'road',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [100, 0],
        ],
      },
      spatial: {
        worldId: 'lindong-overworld',
        networkKind: 'road',
        direction: 'both',
        allowedModes: ['walk', 'taxi', 'bus', 'coach'],
      },
    },
    {
      id: 'poi-station',
      label: '临东站',
      categoryId: 'scenery',
      geometry: { type: 'Point', coordinates: [80, 0] },
    },
  ];
}

function noRoadFixtureMarkers(): MapMarkerSnapshot['markers'] {
  return [
    {
      id: 'poi-a',
      label: '起点POI',
      categoryId: 'scenery',
      geometry: { type: 'Point', coordinates: [10, 0] },
    },
    {
      id: 'poi-b',
      label: '终点POI',
      categoryId: 'scenery',
      geometry: { type: 'Point', coordinates: [80, 0] },
    },
  ];
}

async function writeMarkerSnapshot(
  snapshotPath: string,
  markers: MapMarkerSnapshot['markers'],
): Promise<void> {
  const fetchedAt = new Date().toISOString();
  await writeFile(
    snapshotPath,
    JSON.stringify({
      version: 1,
      refreshedAt: fetchedAt,
      iconBaseUrl: '',
      meta: { generatedAt: fetchedAt, sourceStatus: 'ready', message: 'ok' },
      snapshot: { fetchedAt, markers } satisfies MapMarkerSnapshot,
    }),
    'utf8',
  );
}

function replanRequest(body: unknown, rawBody?: string): Parameters<typeof replanRoute>[0] {
  return createCookieRequest('http://localhost/api/map/navigation/replan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: rawBody ?? JSON.stringify(body),
  }) as unknown as Parameters<typeof replanRoute>[0];
}

function replanBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    origin: { coordinate: [10, 0], label: '当前位置' },
    destination: { markerId: 'poi-station' },
    mode: 'walk',
    optionId: 'walk-direct',
    locale: 'zh-CN',
    ...overrides,
  };
}

test('POST replan: validation, option fallback, coordinate destination, strict old behavior and error mapping', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'yct-nav-replan-route-'));
  const snapshotPath = path.join(temporary, 'marker-snapshot.json');
  const spatialProfilePath = path.join(temporary, 'spatial-profile.json');
  await writeMarkerSnapshot(snapshotPath, roadFixtureMarkers());

  const restoreEnv = withEnv({
    YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH: snapshotPath,
    YCT_MAP_SPATIAL_PROFILE_STORE_PATH: spatialProfilePath,
  });

  try {
    // 1) 校验失败统一 400 { errorCode, message }，不泄露堆栈。
    const invalidJsonResponse = await replanRoute(replanRequest(undefined, '{'));
    assert.equal(invalidJsonResponse.status, 400);
    const invalidJsonPayload = (await invalidJsonResponse.json()) as {
      errorCode?: string;
      message?: string;
    };
    assert.equal(invalidJsonPayload.errorCode, 'invalid_replan_request');
    assert.ok(invalidJsonPayload.message);
    assert.equal(JSON.stringify(invalidJsonPayload).includes('stack'), false);

    const invalidBodies: Array<[string, unknown]> = [
      ['非对象', []],
      ['缺少 origin', { destination: { markerId: 'poi-station' }, mode: 'walk' }],
      [
        'origin 坐标非数字',
        {
          origin: { coordinate: ['10', 0] },
          destination: { markerId: 'poi-station' },
          mode: 'walk',
        },
      ],
      [
        'origin 坐标长度错误',
        { origin: { coordinate: [10] }, destination: { markerId: 'poi-station' }, mode: 'walk' },
      ],
      [
        'origin 坐标 null',
        {
          origin: { coordinate: [10, null] },
          destination: { markerId: 'poi-station' },
          mode: 'walk',
        },
      ],
      [
        'origin label 非字符串',
        {
          origin: { coordinate: [10, 0], label: 123 },
          destination: { markerId: 'poi-station' },
          mode: 'walk',
        },
      ],
      ['destination 为空', { origin: { coordinate: [10, 0] }, destination: {}, mode: 'walk' }],
      [
        'destination 空 markerId',
        { origin: { coordinate: [10, 0] }, destination: { markerId: '   ' }, mode: 'walk' },
      ],
      [
        'destination 坐标非法',
        {
          origin: { coordinate: [10, 0] },
          destination: { markerId: 'poi-station', coordinate: [1] },
          mode: 'walk',
        },
      ],
      [
        'mode 非法',
        { origin: { coordinate: [10, 0] }, destination: { markerId: 'poi-station' }, mode: 'bus' },
      ],
      [
        'optionId 非字符串',
        {
          origin: { coordinate: [10, 0] },
          destination: { markerId: 'poi-station' },
          mode: 'walk',
          optionId: 7,
        },
      ],
    ];
    for (const [label, body] of invalidBodies) {
      const response = await replanRoute(replanRequest(body));
      assert.equal(response.status, 400, label);
      const payload = (await response.json()) as { errorCode?: string; message?: string };
      assert.equal(payload.errorCode, 'invalid_replan_request', label);
      assert.ok(payload.message, label);
      assert.equal(JSON.stringify(payload).includes('stack'), false, label);
    }

    // 2) 原 optionId 不存在 → 同 mode 第一条可导航方案（引擎顺序）；markerId 优先于坐标。
    const fallbackResponse = await replanRoute(
      replanRequest(
        replanBody({
          destination: { markerId: 'poi-station', coordinate: [5, 5], label: '临东站' },
          optionId: 'option-that-no-longer-exists',
        }),
      ),
    );
    assert.equal(fallbackResponse.status, 200);
    assert.match(fallbackResponse.headers.get('cache-control') ?? '', /no-store/);
    const fallbackPayload = (await fallbackResponse.json()) as {
      plan: {
        optionId: string;
        mode: string;
        origin: { id?: string; label: string; coordinate: [number, number] };
        destination: { id?: string; label: string; coordinate: [number, number] };
        navigation: { legs: Array<{ mode: string; quality: string }> };
      };
    };
    assert.equal(fallbackPayload.plan.optionId, 'walk-direct');
    assert.equal(fallbackPayload.plan.mode, 'walk');
    assert.equal(fallbackPayload.plan.origin.id, undefined);
    assert.equal(fallbackPayload.plan.origin.label, '当前位置');
    assert.deepEqual(fallbackPayload.plan.origin.coordinate, [10, 0]);
    assert.equal(fallbackPayload.plan.destination.id, 'poi-station');
    assert.equal(fallbackPayload.plan.destination.label, '临东站');
    assert.deepEqual(fallbackPayload.plan.destination.coordinate, [80, 0]);
    assert.ok(fallbackPayload.plan.navigation.legs.length > 0);
    assert.ok(
      fallbackPayload.plan.navigation.legs.every((leg) => leg.quality !== 'direct'),
      'replan 方案不应包含直线估算段',
    );
    assert.ok(
      fallbackPayload.plan.navigation.legs.some(
        (leg) => leg.quality === 'road' && leg.mode === 'walk',
      ),
    );

    // 3) taxi 回退：原 taxi optionId 不存在时同样落到引擎排序第一条 taxi 可导航方案。
    const taxiResponse = await replanRoute(
      replanRequest(replanBody({ mode: 'taxi', optionId: 'taxi-direct' })),
    );
    assert.equal(taxiResponse.status, 200);
    const taxiPayload = (await taxiResponse.json()) as {
      plan: {
        optionId: string;
        mode: string;
        navigation: { legs: Array<{ mode: string; quality: string }> };
      };
    };
    assert.equal(taxiPayload.plan.mode, 'taxi');
    assert.equal(taxiPayload.plan.optionId, 'taxi-fewest-segments');
    assert.ok(
      taxiPayload.plan.navigation.legs.some((leg) => leg.quality === 'road' && leg.mode === 'taxi'),
    );

    // 4) 坐标型终点：没有 markerId 时用坐标构造临时终点（保留标签与坐标）。
    const coordinateDestinationResponse = await replanRoute(
      replanRequest(
        replanBody({
          destination: { coordinate: [60, 0], label: '地图取点' },
        }),
      ),
    );
    assert.equal(coordinateDestinationResponse.status, 200);
    const coordinateDestinationPayload = (await coordinateDestinationResponse.json()) as {
      plan: {
        destination: { id?: string; label: string; coordinate: [number, number] };
        navigation: { legs: Array<{ mode: string; quality: string }> };
      };
    };
    assert.equal(coordinateDestinationPayload.plan.destination.id, undefined);
    assert.equal(coordinateDestinationPayload.plan.destination.label, '地图取点');
    assert.deepEqual(coordinateDestinationPayload.plan.destination.coordinate, [60, 0]);
    assert.ok(
      coordinateDestinationPayload.plan.navigation.legs.some(
        (leg) => leg.quality === 'road' && leg.mode === 'walk',
      ),
    );

    // 5) 目的地 markerId 不存在 → 404 { errorCode: 'not_found' }。
    const missingDestination = await replanRoute(
      replanRequest(replanBody({ destination: { markerId: 'missing-poi' } })),
    );
    assert.equal(missingDestination.status, 404);
    const missingDestinationPayload = (await missingDestination.json()) as {
      errorCode?: string;
      message?: string;
    };
    assert.equal(missingDestinationPayload.errorCode, 'not_found');
    assert.ok(missingDestinationPayload.message);

    // 5b) 原 POI 标记失效但同时带了终点坐标 → 退回坐标终点，避免实时重规划因 POI 消失失败。
    const fallbackDestination = await replanRoute(
      replanRequest(
        replanBody({
          destination: { markerId: 'missing-poi', coordinate: [60, 0], label: '地图取点' },
        }),
      ),
    );
    assert.equal(fallbackDestination.status, 200);
    const fallbackDestinationPayload = (await fallbackDestination.json()) as {
      plan: {
        destination: { id?: string; label: string; coordinate: [number, number] };
      };
    };
    assert.equal(fallbackDestinationPayload.plan.destination.id, undefined);
    assert.equal(fallbackDestinationPayload.plan.destination.label, '地图取点');
    assert.deepEqual(fallbackDestinationPayload.plan.destination.coordinate, [60, 0]);

    // 6) 现有严格路径不变：planMapNavigation 对不存在的 optionId 仍抛 not_found；
    //    同一输入在 replan 里则回退成功。
    await assert.rejects(
      () =>
        planMapNavigation({
          origin: { coordinate: [10, 0], label: '当前位置' },
          destination: { markerId: 'poi-station' },
          mode: 'walk',
          optionId: 'option-that-no-longer-exists',
          locale: 'zh-CN',
        }),
      (error: unknown) => {
        assert.ok(error instanceof MapRoutePlanError);
        assert.equal(error.kind, 'not_found');
        assert.match(error.message, /已经不存在/);
        return true;
      },
    );
    const strictPlan = await planMapNavigation({
      origin: { coordinate: [10, 0], label: '当前位置' },
      destination: { markerId: 'poi-station' },
      mode: 'walk',
      optionId: 'walk-direct',
      locale: 'zh-CN',
    });
    assert.equal(strictPlan.optionId, 'walk-direct');
    const replanPlan = await planMapNavigationReplan({
      origin: { coordinate: [10, 0], label: '当前位置' },
      destination: { markerId: 'poi-station' },
      mode: 'walk',
      optionId: 'walk-direct',
      locale: 'zh-CN',
    });
    assert.equal(replanPlan.optionId, 'walk-direct');
    assert.equal(replanPlan.origin.label, '当前位置');
    assert.equal(replanPlan.destination.id, 'poi-station');
    assert.equal('id' in replanPlan.origin, false);

    // 7) 无路网/无任何可导航方案 → 422 { errorCode: 'not_navigable' }。
    await writeMarkerSnapshot(snapshotPath, noRoadFixtureMarkers());
    const notNavigableResponse = await replanRoute(
      replanRequest(
        replanBody({
          destination: { markerId: 'poi-b' },
          optionId: 'walk-direct',
        }),
      ),
    );
    assert.equal(notNavigableResponse.status, 422);
    const notNavigablePayload = (await notNavigableResponse.json()) as {
      errorCode?: string;
      message?: string;
    };
    assert.equal(notNavigablePayload.errorCode, 'not_navigable');
    assert.match(notNavigablePayload.message ?? '', /逐向导航/);
    assert.equal(JSON.stringify(notNavigablePayload).includes('stack'), false);

    // 8) 地图快照不可用 → 503 { errorCode: 'unavailable' }。
    process.env.YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH = path.join(
      temporary,
      'missing-snapshot.json',
    );
    const unavailableResponse = await replanRoute(replanRequest(replanBody()));
    assert.equal(unavailableResponse.status, 503);
    const unavailablePayload = (await unavailableResponse.json()) as {
      errorCode?: string;
      message?: string;
    };
    assert.equal(unavailablePayload.errorCode, 'unavailable');
    assert.match(unavailablePayload.message ?? '', /地图地点快照/);
    assert.equal(JSON.stringify(unavailablePayload).includes('stack'), false);
  } finally {
    restoreEnv();
    await rm(temporary, { recursive: true, force: true });
  }
});
