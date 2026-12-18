import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createStaleWhileRevalidateCache } from '../../apps/web/lib/server-cache';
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
