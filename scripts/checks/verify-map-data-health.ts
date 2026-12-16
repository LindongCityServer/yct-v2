import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { readAdministrativeAreaStoreHealth } from '../../apps/web/lib/administrative-area-store.ts';
import * as administrativeAreasRoute from '../../apps/web/app/api/map/administrative-areas/route.ts';
import { refreshPublicMapMarkerSnapshotFromApi } from '../../apps/web/lib/map-marker-snapshot-refresh.ts';
import { readRuntimeConfig } from '../../apps/web/lib/runtime-config.ts';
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
  assert.match(internalTask, /refreshPublicMapMarkerSnapshotFromApi\(\)/);
});

test('行政区划健康检查区分 missing/invalid/empty/ready', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-admin-area-'));
  const storePath = path.join(directory, 'administrative-area-store.json');
  await withEnv('YCT_ADMINISTRATIVE_AREA_STORE_PATH', storePath, async () => {
    const missing = await readAdministrativeAreaStoreHealth();
    assert.equal(missing.status, 'missing');
    assert.equal(missing.publishedCount, 0);

    await writeFile(storePath, '{broken', 'utf8');
    const invalid = await readAdministrativeAreaStoreHealth();
    assert.equal(invalid.status, 'invalid');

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
    assert.deepEqual(emptyBody.items, []);

    await writeFile(
      storePath,
      `${JSON.stringify({
        version: 1,
        areas: [{ id: 'area-1', code: '210100', status: 'published' }],
      })}\n`,
      'utf8',
    );
    const ready = await readAdministrativeAreaStoreHealth();
    assert.equal(ready.status, 'ready');
    assert.equal(ready.publishedCount, 1);
    const readyResponse = await administrativeAreasRoute.GET();
    const readyBody = (await readyResponse.json()) as {
      meta: { sourceStatus: string };
      items: unknown[];
    };
    assert.equal(readyBody.meta.sourceStatus, 'ready');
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
