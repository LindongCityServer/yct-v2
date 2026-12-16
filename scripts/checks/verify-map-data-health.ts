import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { readAdministrativeAreaStoreHealth } from '../../apps/web/lib/administrative-area-store.ts';
import * as administrativeAreasRoute from '../../apps/web/app/api/map/administrative-areas/route.ts';
import {
  publicMapMarkerSnapshotRefreshTimeoutMs,
  refreshPublicMapMarkerSnapshotFromApi,
  triggerPublicMapMarkerSnapshotRefresh,
} from '../../apps/web/lib/map-marker-snapshot-refresh.ts';
import { readRuntimeConfig } from '../../apps/web/lib/runtime-config.ts';
import {
  mapMarkerSnapshotStaleAfterSeconds,
  readMapMarkerSnapshotHealth,
} from '../../apps/web/lib/map-marker-snapshot-health.ts';
import { isMapTileProxySurface, proxy } from '../../apps/web/proxy.ts';
import * as markersRoute from '../../apps/web/app/api/map/markers/route.ts';
import * as tileProxyRoute from '../../apps/web/app/api/map/tile-proxy/route.ts';
import * as transitOverviewRoute from '../../apps/web/app/api/v1/public/transit/overview/route.ts';
import * as networkHealthRoute from '../../apps/web/app/api/transit/network-health/route.ts';
import { clearTransitOverviewCache } from '../../apps/web/lib/transit-data.ts';
import { readTransitDataStoreHealth } from '../../apps/web/lib/transit-data-store.ts';
import {
  createTileProxyEmptyResponse,
  createTileProxySuccessHeaders,
  createTileProxyUnavailableResponse,
} from '../../apps/web/lib/map-tile-proxy-response.ts';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const validMarkerBody = {
  meta: { generatedAt: '2026-12-15T00:00:00.000Z', sourceStatus: 'ready' },
  snapshot: {
    fetchedAt: '2026-12-15T00:00:00.000Z',
    markers: [
      { id: 'marker-1', label: '临东站', geometry: { type: 'Point', coordinates: [0, 0] } },
    ],
  },
  iconBaseUrl: 'https://map.example.com/icons',
};

function withEnv(key: string, value: string | undefined, run: () => Promise<void>) {
  const previous = process.env[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
  return run().finally(() => {
    if (previous === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previous;
    }
  });
}

test('快照刷新成功时写入接口返回值', async () => {
  let written: unknown;
  const result = await refreshPublicMapMarkerSnapshotFromApi({
    url: 'https://yct.example/api/map/markers',
    fetchImpl: (async () =>
      new Response(JSON.stringify(validMarkerBody), { status: 200 })) as unknown as typeof fetch,
    writeImpl: async (input) => {
      written = input;
    },
  });
  assert.equal(result.status, 'refreshed');
  assert.equal(result.markerCount, 1);
  assert.deepEqual(written, validMarkerBody);
});

test('快照刷新在上游失败或结构异常时不覆盖旧快照', async () => {
  let writeCount = 0;
  const writeImpl = async () => {
    writeCount += 1;
  };

  const upstreamFailure = await refreshPublicMapMarkerSnapshotFromApi({
    url: 'https://yct.example/api/map/markers',
    fetchImpl: (async () => new Response('', { status: 502 })) as unknown as typeof fetch,
    writeImpl,
  });
  assert.equal(upstreamFailure.status, 'failed');

  const invalidBody = await refreshPublicMapMarkerSnapshotFromApi({
    url: 'https://yct.example/api/map/markers',
    fetchImpl: (async () =>
      new Response(JSON.stringify({ snapshot: { markers: [] } }), {
        status: 200,
      })) as unknown as typeof fetch,
    writeImpl,
  });
  assert.equal(invalidBody.status, 'failed');

  const networkFailure = await refreshPublicMapMarkerSnapshotFromApi({
    url: 'https://yct.example/api/map/markers',
    fetchImpl: (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as typeof fetch,
    writeImpl,
  });
  assert.equal(networkFailure.status, 'failed');
  assert.equal(writeCount, 0);
});

test('快照刷新只调度不阻塞关键任务，并有并发去重', async () => {
  const previousFetch = globalThis.fetch;
  let resolveFetch!: (value: Response) => void;
  globalThis.fetch = (() =>
    new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    })) as typeof fetch;

  const startedAt = Date.now();
  try {
    const first = await triggerPublicMapMarkerSnapshotRefresh(50);
    assert.equal(first.status, 'scheduled');
    assert.ok(Date.now() - startedAt < 100, '调度应立即返回');

    const second = await triggerPublicMapMarkerSnapshotRefresh(50);
    assert.equal(second.status, 'skipped');
  } finally {
    resolveFetch(new Response('', { status: 500 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    globalThis.fetch = previousFetch;
  }
});

test('快照刷新失败写入状态并在 health 可见，默认超时 120s', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-marker-refresh-status-'));
  const storePath = path.join(directory, 'map-marker-public-snapshot.json');
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('', { status: 502 })) as typeof fetch;

  await withEnv('YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH', storePath, async () => {
    try {
      const trigger = await triggerPublicMapMarkerSnapshotRefresh(50);
      assert.equal(trigger.timeoutMs, 50);
      assert.equal(trigger.lastRefresh, undefined);

      const deadline = Date.now() + 2_000;
      let health = await readMapMarkerSnapshotHealth();
      while (health.lastRefresh?.status !== 'failed' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        health = await readMapMarkerSnapshotHealth();
      }
      assert.equal(health.lastRefresh?.status, 'failed');
      assert.match(health.lastRefresh?.message ?? '', /502/);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  assert.equal(publicMapMarkerSnapshotRefreshTimeoutMs, 120_000);
});

test('GET /api/map/markers 不再直接写快照，刷新由内部任务负责', async () => {
  const markerRoute = await readFile(
    path.join(repositoryRoot, 'apps/web/app/api/map/markers/route.ts'),
    'utf8',
  );
  assert.doesNotMatch(markerRoute, /writePublicMapMarkerSnapshot/);

  const internalTask = await readFile(
    path.join(repositoryRoot, 'apps/web/lib/internal-task-runner.ts'),
    'utf8',
  );
  assert.match(internalTask, /triggerPublicMapMarkerSnapshotRefresh\(\)/);
  assert.doesNotMatch(internalTask, /await\s+refreshPublicMapMarkerSnapshotFromApi\(\)/);
});

test('行政区划健康检查区分 missing/invalid/empty/ready', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-admin-area-'));
  const storePath = path.join(directory, 'administrative-area-store.json');
  await withEnv('YCT_ADMINISTRATIVE_AREA_STORE_PATH', storePath, async () => {
    const missing = await readAdministrativeAreaStoreHealth();
    assert.equal(missing.status, 'missing');
    const missingResponse = await administrativeAreasRoute.GET();
    const missingBody = (await missingResponse.json()) as { dataStatus: string };
    assert.equal(missingBody.dataStatus, 'missing');
    assert.equal(missing.publishedCount, 0);

    await writeFile(storePath, '{broken', 'utf8');
    const invalid = await readAdministrativeAreaStoreHealth();
    assert.equal(invalid.status, 'invalid');
    const invalidResponse = await administrativeAreasRoute.GET();
    assert.equal(invalidResponse.status, 503);
    const invalidBody = (await invalidResponse.json()) as {
      meta: { sourceStatus: string };
      items: unknown[];
    };
    assert.equal(invalidBody.meta.sourceStatus, 'unavailable');
    assert.deepEqual(invalidBody.items, []);

    await writeFile(
      storePath,
      `${JSON.stringify({ version: 1, areas: [{ id: 'area-1', status: 'published' }, null] })}\n`,
      'utf8',
    );
    const malformed = await readAdministrativeAreaStoreHealth();
    assert.equal(malformed.status, 'invalid');
    assert.equal(JSON.stringify(malformed).includes(directory), false);

    await writeFile(storePath, `${JSON.stringify({ version: 1, areas: [] })}\n`, 'utf8');
    const empty = await readAdministrativeAreaStoreHealth();
    assert.equal(empty.status, 'empty');
    const emptyResponse = await administrativeAreasRoute.GET();
    assert.equal(emptyResponse.status, 200);
    const emptyBody = (await emptyResponse.json()) as {
      meta: { sourceStatus: string; message?: string };
      items: unknown[];
    };
    assert.equal(emptyBody.meta.sourceStatus, 'not_configured');
    assert.equal(emptyBody.dataStatus, 'empty');
    assert.deepEqual(emptyBody.items, []);

    await writeFile(
      storePath,
      `${JSON.stringify({
        version: 1,
        areas: [
          {
            id: 'area-incomplete',
            code: '210100',
            name: '临东市',
            level: 'prefecture',
            status: 'published',
          },
        ],
      })}\n`,
      'utf8',
    );
    const incomplete = await readAdministrativeAreaStoreHealth();
    assert.equal(incomplete.status, 'invalid');

    await writeFile(
      storePath,
      `${JSON.stringify({
        version: 1,
        areas: [
          {
            id: 'area-1',
            code: '210100',
            name: '临东市',
            level: 'prefecture',
            status: 'published',
            boundary: { type: 'Rectangle', bounds: { minX: 0, minZ: 0, maxX: 1, maxZ: 1 } },
          },
        ],
      })}\n`,
      'utf8',
    );
    const ready = await readAdministrativeAreaStoreHealth();
    assert.equal(ready.status, 'ready');
    assert.equal(ready.publishedCount, 1);
    const readyResponse = await administrativeAreasRoute.GET();
    const readyBody = (await readyResponse.json()) as {
      meta: { sourceStatus: string };
      dataStatus: string;
      items: unknown[];
    };
    assert.equal(readyBody.meta.sourceStatus, 'ready');
    assert.equal(readyBody.dataStatus, 'ready');
    assert.equal(readyBody.items.length, 1);
  });
});

test('内部任务默认走 127.0.0.1:3300，不依赖公网 siteUrl', () => {
  const previousOrigin = process.env.YCT_INTERNAL_TASK_ORIGIN;
  const previousPort = process.env.PORT;
  const previousSite = process.env.YCT_PUBLIC_SITE_URL;
  try {
    delete process.env.YCT_INTERNAL_TASK_ORIGIN;
    delete process.env.PORT;
    process.env.YCT_PUBLIC_SITE_URL = 'https://yct.example';
    assert.equal(readRuntimeConfig().internalTaskOrigin, 'http://127.0.0.1:3300');

    process.env.PORT = '3310';
    assert.equal(readRuntimeConfig().internalTaskOrigin, 'http://127.0.0.1:3310');

    process.env.YCT_INTERNAL_TASK_ORIGIN = 'http://127.0.0.1:3399';
    assert.equal(readRuntimeConfig().internalTaskOrigin, 'http://127.0.0.1:3399');
  } finally {
    for (const [key, value] of [
      ['YCT_INTERNAL_TASK_ORIGIN', previousOrigin],
      ['PORT', previousPort],
      ['YCT_PUBLIC_SITE_URL', previousSite],
    ] as const) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
});

test('内部任务 Origin 非法时刷新返回 failed，不向任务 runner 抛异常', async () => {
  const previousOrigin = process.env.YCT_INTERNAL_TASK_ORIGIN;
  process.env.YCT_INTERNAL_TASK_ORIGIN = 'not-a-valid-origin';
  try {
    const result = await refreshPublicMapMarkerSnapshotFromApi({});
    assert.equal(result.status, 'failed');
    assert.equal(result.markerCount, 0);
    assert.match(result.message, /刷新失败/);
  } finally {
    if (previousOrigin === undefined) {
      delete process.env.YCT_INTERNAL_TASK_ORIGIN;
    } else {
      process.env.YCT_INTERNAL_TASK_ORIGIN = previousOrigin;
    }
  }
});

test('瓦片代理全路径豁免全局 no-store，普通 API 仍保持 no-store', () => {
  assert.equal(
    isMapTileProxySurface({
      nextUrl: new URL('https://yct.example/api/map/tile-proxy?source=unmined&z=1&x=2&y=3'),
    } as never),
    true,
  );
  assert.equal(
    isMapTileProxySurface({ nextUrl: new URL('https://yct.example/api/map/tile-proxy') } as never),
    true,
  );
  assert.equal(
    isMapTileProxySurface({ nextUrl: new URL('https://yct.example/api/map/markers') } as never),
    false,
  );

  const tileResponse = proxy({
    nextUrl: new URL('https://yct.example/api/map/tile-proxy?z=1'),
  } as never);
  assert.equal(tileResponse.headers.get('cache-control'), null);
  const apiResponse = proxy({
    nextUrl: new URL('https://yct.example/api/map/markers'),
  } as never);
  assert.match(apiResponse.headers.get('cache-control') ?? '', /no-store/);
});

test('地图快照新鲜度区分 missing/stale/ready 且不泄露路径', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-marker-snapshot-'));
  const storePath = path.join(directory, 'map-marker-public-snapshot.json');
  await withEnv('YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH', storePath, async () => {
    const missing = await readMapMarkerSnapshotHealth();
    assert.equal(missing.status, 'missing');

    const now = Date.parse('2026-12-16T12:00:00.000Z');
    await writeFile(
      storePath,
      `${JSON.stringify({
        version: 1,
        refreshedAt: new Date(now - (mapMarkerSnapshotStaleAfterSeconds + 60) * 1000).toISOString(),
        meta: { generatedAt: '2026-12-16T08:00:00.000Z', sourceStatus: 'ready' },
        snapshot: {
          fetchedAt: '2026-12-16T08:00:00.000Z',
          markers: [{ id: 'marker-1' }],
        },
        iconBaseUrl: 'https://map.example.com/icons',
      })}\n`,
      'utf8',
    );
    const stale = await readMapMarkerSnapshotHealth(now);
    assert.equal(stale.status, 'stale');
    assert.equal(stale.markerCount, 1);
    assert.equal(JSON.stringify(stale).includes(directory), false);

    await writeFile(
      storePath,
      `${JSON.stringify({
        version: 1,
        refreshedAt: new Date(now - 60 * 1000).toISOString(),
        meta: { generatedAt: '2026-12-16T08:00:00.000Z', sourceStatus: 'ready' },
        snapshot: {
          fetchedAt: '2026-12-16T08:00:00.000Z',
          markers: [{ id: 'marker-1' }],
        },
        iconBaseUrl: 'https://map.example.com/icons',
      })}\n`,
      'utf8',
    );
    const ready = await readMapMarkerSnapshotHealth(now);
    assert.equal(ready.status, 'ready');
    assert.equal(ready.ageSeconds, 60);

    await writeFile(
      path.join(directory, 'map-marker-snapshot-refresh-status.json'),
      `${JSON.stringify({
        status: 'failed',
        checkedAt: new Date(now).toISOString(),
        completedAt: new Date(now).toISOString(),
        durationMs: 1000,
        markerCount: 0,
        message: "ENOENT: no such file or directory, open '/srv/yct/.yct-data/map.json'",
      })}\n`,
      'utf8',
    );
    const failedRefresh = await readMapMarkerSnapshotHealth(now);
    assert.equal(failedRefresh.lastRefresh?.status, 'failed');
    assert.equal(JSON.stringify(failedRefresh).includes('/srv/yct'), false);
    assert.match(failedRefresh.lastRefresh?.message ?? '', /\[path\]/);
  });
});

test('交通存储损坏时 markers/overview 降级而不是 500', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-corrupt-transit-routes-'));
  const storePath = path.join(directory, 'transit-store.json');
  await writeFile(storePath, '{broken', 'utf8');

  const previousStore = process.env.YCT_TRANSIT_DATA_STORE_PATH;
  const previousFetch = globalThis.fetch;
  process.env.YCT_TRANSIT_DATA_STORE_PATH = storePath;
  globalThis.fetch = (async () =>
    new Response(
      `var UnminedCustomMarkers = { markers: [{ x: 1, z: 2, text: '降级标记' }] };`,
      { status: 200, headers: { 'content-type': 'text/javascript' } },
    )) as typeof fetch;
  clearTransitOverviewCache();

  try {
    const markersResponse = await markersRoute.GET();
    assert.notEqual(markersResponse.status, 500);
    assert.equal(markersResponse.status, 200);
    const markersBody = (await markersResponse.json()) as {
      meta: { sourceStatus: string };
      snapshot: { markers: unknown[] };
    };
    assert.equal(markersBody.meta.sourceStatus, 'ready');
    assert.ok(markersBody.snapshot.markers.length > 0);

    const overviewResponse = await transitOverviewRoute.GET(
      new Request('https://yct.example/api/v1/public/transit/overview'),
    );
    assert.notEqual(overviewResponse.status, 500);
    assert.equal(overviewResponse.status, 200);
    const overviewBody = (await overviewResponse.json()) as { data?: { lines?: unknown[] } };
    assert.ok(Array.isArray(overviewBody.data?.lines));

    // 结构合法但条目非法（未知 status、缺 lines/stations）同样不能 500。
    await writeFile(
      storePath,
      `${JSON.stringify({
        version: 1,
        revisions: [
          {
            revisionId: 'r1',
            datasetId: 'd1',
            status: 'bogus',
            createdAt: '2026-12-16T00:00:00.000Z',
          },
        ],
      })}\n`,
      'utf8',
    );
    clearTransitOverviewCache();
    assert.equal((await readTransitDataStoreHealth()).status, 'invalid');

    const structuralMarkers = await markersRoute.GET();
    assert.equal(structuralMarkers.status, 200);
    const structuralOverview = await transitOverviewRoute.GET(
      new Request('https://yct.example/api/v1/public/transit/overview'),
    );
    assert.equal(structuralOverview.status, 200);
    const networkHealth = await networkHealthRoute.GET();
    assert.notEqual(networkHealth.status, 500);
    assert.equal(networkHealth.status, 200);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousStore === undefined) {
      delete process.env.YCT_TRANSIT_DATA_STORE_PATH;
    } else {
      process.env.YCT_TRANSIT_DATA_STORE_PATH = previousStore;
    }
    clearTransitOverviewCache();
  }
});

test('三种损坏数据源的健康响应都不泄露部署路径', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-health-redaction-'));
  const transitPath = path.join(directory, 'transit.json');
  const areasPath = path.join(directory, 'areas.json');
  const snapshotPath = path.join(directory, 'markers.json');
  await writeFile(transitPath, '{broken', 'utf8');
  await writeFile(areasPath, '{broken', 'utf8');
  await writeFile(snapshotPath, '{broken', 'utf8');
  await writeFile(
    path.join(directory, 'map-marker-snapshot-refresh-status.json'),
    `${JSON.stringify({
      status: 'failed',
      checkedAt: '2026-12-16T00:00:00.000Z',
      completedAt: '2026-12-16T00:00:01.000Z',
      durationMs: 1,
      markerCount: 0,
      message: "ENOENT: open '/srv/yct/.yct-data/map.json'",
    })}\n`,
    'utf8',
  );

  await withEnv('YCT_TRANSIT_DATA_STORE_PATH', transitPath, async () => {
    await withEnv('YCT_ADMINISTRATIVE_AREA_STORE_PATH', areasPath, async () => {
      await withEnv('YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH', snapshotPath, async () => {
        const transitData = await readTransitDataStoreHealth();
        const administrativeAreas = await readAdministrativeAreaStoreHealth();
        const mapMarkerSnapshot = await readMapMarkerSnapshotHealth();
        assert.equal(transitData.status, 'invalid');
        assert.equal(administrativeAreas.status, 'invalid');
        assert.equal(mapMarkerSnapshot.status, 'missing');

        const payload = JSON.stringify({ transitData, administrativeAreas, mapMarkerSnapshot });
        for (const token of ['/tmp/', '.yct-data', 'storePath', 'ENOENT']) {
          assert.equal(payload.includes(token), false, `健康响应不应包含 ${token}`);
        }
      });
    });
  });
});

test('瓦片代理 400/404 分支显式 no-store', async () => {
  const missingParams = await tileProxyRoute.GET({
    nextUrl: new URL('https://yct.example/api/map/tile-proxy'),
  } as never);
  assert.equal(missingParams.status, 400);
  assert.equal(missingParams.headers.get('cache-control'), 'no-store');

  await withEnv('YCT_TILE_SAFE_HTTPS_STATIC_TEMPLATE', undefined, async () => {
    const notConfigured = await tileProxyRoute.GET({
      nextUrl: new URL(
        'https://yct.example/api/map/tile-proxy?source=safe-https-static&z=0&x=0&y=0',
      ),
    } as never);
    assert.equal(notConfigured.status, 404);
    assert.equal(notConfigured.headers.get('cache-control'), 'no-store');
  });
});

test('瓦片成功响应保持 5 分钟缓存', () => {
  const headers = createTileProxySuccessHeaders(
    'image/png',
    new Headers({ etag: '"v1"', 'last-modified': 'Mon, 15 Dec 2026 00:00:00 GMT' }),
  );
  assert.equal(headers.get('cache-control'), 'public, max-age=300, stale-while-revalidate=3600');
  assert.equal(headers.get('content-type'), 'image/png');
  assert.equal(headers.get('etag'), '"v1"');
});

test('缺图占位短缓存，上游故障 503 且 no-store', async () => {
  const empty = createTileProxyEmptyResponse('not-found');
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('cache-control'), 'public, max-age=60');
  assert.equal(empty.headers.get('x-yct-tile-empty'), 'not-found');
  assert.match(empty.headers.get('content-type') ?? '', /^image\/svg\+xml/);

  const unavailable = createTileProxyUnavailableResponse('upstream-unavailable');
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('cache-control'), 'no-store');
  assert.equal(unavailable.headers.get('retry-after'), '30');
  assert.equal(unavailable.headers.get('x-yct-tile-empty'), 'upstream-unavailable');
  assert.match(await unavailable.text(), /^<svg/);
});
