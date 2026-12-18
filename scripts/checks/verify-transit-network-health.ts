import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { mock, test } from 'node:test';
import { createStaleWhileRevalidateCache } from '../../apps/web/lib/server-cache';
import {
  buildTransitNetworkHealthReport,
  buildTransitNetworkHealthReportAsync,
  clearTransitNetworkHealthReportCache,
  readTransitNetworkHealthReport,
  TransitNetworkHealthPlanningUnavailableError,
} from '../../apps/web/lib/transit-network-health';
import { clearTransitNetworkPlanningDataCache } from '../../apps/web/lib/transit-network-planning-data';
import {
  collectNearbyCoordinateIndices,
  createSpatialCoordinateGrid,
  hasNearbyCoordinate,
} from '../../apps/web/lib/transit-spatial-grid';

function coordinateDistance(left: [number, number], right: [number, number]): number {
  return Math.hypot(left[0] - right[0], left[1] - right[1]);
}

test('SWR cold reads share one in-flight loader', async () => {
  const cache = createStaleWhileRevalidateCache<number>(1000, 1000);
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await delay(30);
    return calls;
  };

  const values = await Promise.all(Array.from({ length: 25 }, () => cache.read('key', loader)));

  assert.equal(calls, 1);
  assert.deepEqual(new Set(values), new Set([1]));
});

test('SWR fresh reads reuse cached value', async () => {
  const cache = createStaleWhileRevalidateCache<number>(1000, 1000);
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return calls;
  };

  assert.equal(await cache.read('key', loader), 1);
  assert.equal(await cache.read('key', loader), 1);
  assert.equal(calls, 1);
});

test('SWR stale reads return old value and refresh once in background', async () => {
  const cache = createStaleWhileRevalidateCache<number>(30, 500);
  let calls = 0;
  const loader = async () => {
    calls += 1;
    const value = calls;
    await delay(40);
    return value;
  };

  assert.equal(await cache.read('key', loader), 1);
  await delay(50);

  const started = performance.now();
  const staleValues = await Promise.all(
    Array.from({ length: 10 }, () => cache.read('key', loader)),
  );
  const elapsed = performance.now() - started;

  assert.deepEqual(new Set(staleValues), new Set([1]));
  assert.ok(elapsed < 40, `stale read should not await refresh, took ${elapsed}ms`);
  await delay(60);
  assert.equal(calls, 2);
  assert.equal(await cache.read('key', loader), 2);
  assert.equal(calls, 2);
});

test('SWR clear during load discards the old result and starts a fresh load', async () => {
  const cache = createStaleWhileRevalidateCache<number>(1000, 1000);
  let calls = 0;
  const first = cache.read('key', async () => {
    calls += 1;
    await delay(30);
    return 1;
  });

  cache.clear();

  const second = cache.read('key', async () => {
    calls += 1;
    return 2;
  });

  assert.equal(await first, 1);
  assert.equal(await second, 2);
  assert.equal(calls, 2);
  assert.equal(
    await cache.read('key', async () => {
      calls += 1;
      return 3;
    }),
    2,
  );
  assert.equal(calls, 2);
});

test('SWR failure after clear is returned and retried on next read', async () => {
  const cache = createStaleWhileRevalidateCache<number>(1000, 1000);
  let calls = 0;

  cache.clear();

  await assert.rejects(
    cache.read('key', async () => {
      calls += 1;
      throw new Error('boom');
    }),
    /boom/,
  );

  assert.equal(
    await cache.read('key', async () => {
      calls += 1;
      return 7;
    }),
    7,
  );
  assert.equal(calls, 2);
});

test('spatial grid matches brute-force distance filtering', () => {
  let seed = 42;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const coordinates: Array<[number, number]> = [];
  for (let index = 0; index < 800; index += 1) {
    coordinates.push([
      Math.round((random() * 12000 - 6000) * 100) / 100,
      Math.round((random() * 12000 - 6000) * 100) / 100,
    ]);
  }
  coordinates.push([0, 0], [600, 0], [-600, 0], [0, 600], [0, -600], [599.9999, 0]);

  const grid = createSpatialCoordinateGrid(coordinates, 600);
  const queries: Array<[number, number]> = [
    [0, 0],
    [600, 0],
    [-600, 0],
    [0.0001, 0.0001],
    [-0.0001, -0.0001],
    [599.9999, 0],
    [12000, -12000],
    [-12000, 12000],
  ];
  for (let index = 0; index < 200; index += 1) {
    queries.push([random() * 12000 - 6000, random() * 12000 - 6000]);
  }

  for (const query of queries) {
    const expected = coordinates
      .map((coordinate, index) => ({ coordinate, index }))
      .filter(({ coordinate }) => coordinateDistance(query, coordinate) <= 600)
      .map(({ index }) => index);
    assert.deepEqual(collectNearbyCoordinateIndices(grid, query, 600), expected);
    assert.equal(hasNearbyCoordinate(grid, query, 600), expected.length > 0);
  }
});

test('planning source failure is negatively cached and cleared explicitly', async () => {
  process.env.YCT_UNMINED_MAP_BASE_URL = 'http://127.0.0.1:1/';
  process.env.YCT_MARKER_BDSLM_TIMEOUT_MS = '400';
  process.env.YCT_POI_SUBMISSION_STORE_PATH = '/tmp/yct-network-health-test-poi-store.json';

  const { clearTransitNetworkPlanningDataCache, readTransitNetworkPlanningData } =
    await import('../../apps/web/lib/transit-network-planning-data');

  clearTransitNetworkPlanningDataCache();
  const firstStarted = performance.now();
  const first = await readTransitNetworkPlanningData();
  const firstDuration = performance.now() - firstStarted;
  assert.equal(first.staticSourceAvailable, false);

  const secondStarted = performance.now();
  const second = await readTransitNetworkPlanningData();
  const secondDuration = performance.now() - secondStarted;
  assert.equal(second.staticSourceAvailable, false);
  assert.equal(second.sourceMessage, first.sourceMessage);
  assert.ok(
    secondDuration < Math.max(firstDuration / 2, 100),
    `negative cache should answer quickly, first=${firstDuration}ms second=${secondDuration}ms`,
  );

  clearTransitNetworkPlanningDataCache();
  const thirdStarted = performance.now();
  const third = await readTransitNetworkPlanningData();
  const thirdDuration = performance.now() - thirdStarted;
  assert.equal(third.staticSourceAvailable, false);
  assert.ok(
    thirdDuration >= secondDuration,
    `cleared failure cache should hit the source again, second=${secondDuration}ms third=${thirdDuration}ms`,
  );
});

function healthFixture() {
  const points = [
    { id: 'bus-a', label: '公交甲', categoryId: 'bus-stop', coordinates: [0, 0] },
    { id: 'bus-b', label: '公交乙', categoryId: 'bus-stop', coordinates: [1000, 0] },
    { id: 'bus-c', label: '公交丙', categoryId: 'bus-stop', coordinates: [2000, 0] },
    { id: 'metro-a', label: '地铁甲', categoryId: 'metro-station', coordinates: [0, 1000] },
    { id: 'metro-b', label: '地铁乙', categoryId: 'metro-station', coordinates: [1000, 1000] },
    { id: 'metro-c', label: '地铁丙', categoryId: 'metro-station', coordinates: [2000, 1000] },
    { id: 'place-home', label: '居住区', categoryId: 'residence', coordinates: [100, 100] },
    { id: 'place-shop', label: '商场', categoryId: 'commerce', coordinates: [-200, 150] },
    { id: 'place-school', label: '学校', categoryId: 'education', coordinates: [4000, 4000] },
    { id: 'road-near', label: '测试路', categoryId: 'road', coordinates: [150, 150] },
    { id: 'road-far', label: '远端路', categoryId: 'road', coordinates: [9000, 9000] },
    { id: 'unknown', label: '未知分类', categoryId: 'unknown', coordinates: [0, 0] },
  ];
  const makeLine = (id: string, mode: string, operator: string, names: string[]) => ({
    id,
    mode,
    name: id,
    operationStatus: 'operating',
    operator,
    stationCount: names.length,
    stopMetadataCount: names.length,
    stationNames: names,
    stationStops: names.map((stationName, sequence) => ({
      stationSourceId: `${mode}-${stationName}`,
      stationName,
      sequence,
      operationStatus: 'operating',
    })),
    firstLastBus: { first: '06:00', last: '22:30' },
    firstStationName: names[0],
    lastStationName: names.at(-1),
  });
  return {
    overview: {
      meta: { status: 'ready', message: 'fixture' },
      summary: [
        { mode: 'bus', label: '公交', lineCount: 1, stationCount: 3 },
        { mode: 'metro', label: '地铁', lineCount: 1, stationCount: 3 },
      ],
      lines: [
        makeLine('bus-1', 'bus', '公交公司', ['公交甲', '公交乙', '公交丙']),
        makeLine('metro-1', 'metro', '地铁公司', ['地铁甲', '地铁乙', '地铁丙']),
      ],
      modeProfiles: [
        { mode: 'bus', label: '公交', color: '#1', icon: 'bus', sortOrder: 1 },
        { mode: 'metro', label: '地铁', color: '#2', icon: 'subway', sortOrder: 0 },
      ],
    },
    planning: { points, sourceMessage: 'fixture', staticSourceAvailable: true },
  };
}

function stripAnalyzedAt(report: unknown): unknown {
  const copy = JSON.parse(JSON.stringify(report)) as Record<string, unknown>;
  delete copy.analyzedAt;
  return copy;
}

function writePublishedPoiStore(storePath: string): void {
  writeFileSync(
    storePath,
    JSON.stringify({
      version: 1,
      submissions: [
        {
          id: 'poi-test-1',
          profileId: 'default',
          title: '测试地点',
          categoryId: 'residence',
          geometry: { type: 'Point', coordinates: [0, 0] },
          visibility: 'public',
          status: 'published',
        },
      ],
    }),
  );
}

test('async report build yields between scopes and matches sync output', async () => {
  const fixture = healthFixture();
  const syncReport = buildTransitNetworkHealthReport(
    fixture.overview as never,
    fixture.planning as never,
  );

  let yielded = false;
  const sentinel = setImmediate(() => {
    yielded = true;
  });
  const asyncReport = await buildTransitNetworkHealthReportAsync(
    fixture.overview as never,
    fixture.planning as never,
  );
  clearImmediate(sentinel);

  assert.equal(yielded, true, 'async build should yield to the event loop');
  assert.deepEqual(stripAnalyzedAt(asyncReport), stripAnalyzedAt(syncReport));
});

test('POI workflow registers report cache invalidation', async () => {
  mkdirSync('/tmp/yct-network-health-test-legacy', { recursive: true });
  const poiStore = '/tmp/yct-network-health-test-success-poi.json';
  writePublishedPoiStore(poiStore);
  process.env.YCT_LEGACY_DATA_SOURCE = 'local';
  process.env.YCT_LEGACY_DATA_DIR = '/tmp/yct-network-health-test-legacy';
  process.env.YCT_UNMINED_MAP_BASE_URL = 'http://127.0.0.1:1/';
  process.env.YCT_MARKER_BDSLM_TIMEOUT_MS = '200';
  process.env.YCT_POI_SUBMISSION_STORE_PATH = poiStore;
  process.env.YCT_EVENT_OUTBOX_STORE_PATH = '/tmp/yct-network-health-test-event-outbox.json';

  await import('../../apps/web/lib/poi-submission-workflow');
  const { getAppEventBus } = await import('../../apps/web/lib/app-event-bus');

  clearTransitNetworkHealthReportCache();
  clearTransitNetworkPlanningDataCache();
  const first = await readTransitNetworkHealthReport();
  const second = await readTransitNetworkHealthReport();
  assert.equal(second.analyzedAt, first.analyzedAt);

  await delay(5);
  await getAppEventBus().emit({
    eventId: 'test-poi-published',
    type: 'PoiPublished',
    occurredAt: new Date().toISOString(),
    profileId: 'default',
    actor: { type: 'admin', id: 'test' },
    payload: { poiId: 'poi-test' },
  } as never);

  const third = await readTransitNetworkHealthReport();
  assert.notEqual(
    third.analyzedAt,
    first.analyzedAt,
    'PoiPublished should clear the report cache before TTL expiry',
  );
});

function configureFailingPlanningSource(storePath: string): void {
  mkdirSync('/tmp/yct-network-health-test-legacy', { recursive: true });
  process.env.YCT_LEGACY_DATA_SOURCE = 'local';
  process.env.YCT_LEGACY_DATA_DIR = '/tmp/yct-network-health-test-legacy';
  process.env.YCT_UNMINED_MAP_BASE_URL = 'http://127.0.0.1:1/';
  process.env.YCT_MARKER_BDSLM_TIMEOUT_MS = '200';
  process.env.YCT_POI_SUBMISSION_STORE_PATH = storePath;
}

test('planning failure without stale report returns retryable error instead of empty cache', async () => {
  configureFailingPlanningSource('/tmp/yct-network-health-test-missing-poi.json');
  clearTransitNetworkHealthReportCache();
  clearTransitNetworkPlanningDataCache();

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(readTransitNetworkHealthReport(), (error: unknown) => {
      assert.ok(error instanceof TransitNetworkHealthPlanningUnavailableError);
      assert.equal(error.code, 'transit_network_health_planning_unavailable');
      assert.equal(error.retryable, true);
      return true;
    });
  }
});

test('planning failure with stale report keeps serving the old report', async () => {
  const poiStore = '/tmp/yct-network-health-test-stale-poi.json';
  writePublishedPoiStore(poiStore);
  configureFailingPlanningSource(poiStore);
  clearTransitNetworkHealthReportCache();
  clearTransitNetworkPlanningDataCache();

  const first = await readTransitNetworkHealthReport();
  assert.equal(first.analyzedAt.length > 0, true);

  configureFailingPlanningSource('/tmp/yct-network-health-test-missing-poi.json');
  clearTransitNetworkPlanningDataCache();

  const realNow = Date.now();
  mock.timers.enable({ apis: ['Date'], now: realNow });
  mock.timers.setTime(realNow + 6 * 60 * 1000);
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const stale = await readTransitNetworkHealthReport();
    assert.equal(stale.analyzedAt, first.analyzedAt);

    await delay(200);
    const stillStale = await readTransitNetworkHealthReport();
    assert.equal(
      stillStale.analyzedAt,
      first.analyzedAt,
      'failed refresh must keep serving the old report inside the stale window',
    );
    await delay(100);
  } finally {
    console.warn = originalWarn;
    mock.timers.reset();
  }
});

test('network-health route returns retryable 503 when planning source is unavailable', async () => {
  configureFailingPlanningSource('/tmp/yct-network-health-test-missing-poi.json');
  clearTransitNetworkHealthReportCache();
  clearTransitNetworkPlanningDataCache();

  const { GET } = await import('../../apps/web/app/api/transit/network-health/route');
  const response = await GET();

  assert.equal(response.status, 503);
  assert.equal(response.headers.get('retry-after'), '60');
  assert.deepEqual(await response.json(), {
    error: 'transit_network_health_planning_unavailable',
    message: '规划地点源暂不可用：外部静态地图不可用，本地已发布地点 0 个',
    retryable: true,
  });
});
