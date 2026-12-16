import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import {
  acceptsGzip,
  createCachedJsonResponse,
  mapMarkerCacheControl,
  mapPoiCategoryCacheControl,
  unavailableCacheControl,
} from '../../apps/web/lib/api-json-response.ts';
import { mapFirstScreenTimeouts } from '../../apps/web/lib/map-first-screen-policy.ts';

function buildMarkerPayload(count: number) {
  return {
    meta: { status: 'ready', message: '当前读取 map.shangxiaoguan.top 的静态地点标记快照。' },
    iconBaseUrl: 'https://map.shangxiaoguan.top/',
    snapshot: {
      fetchedAt: '2026-12-16T00:00:00.000Z',
      markers: Array.from({ length: count }, (_, index) => ({
        id: `marker-${index}`,
        label: `临东市示例地点 ${index}`,
        categoryId: index % 7 === 0 ? 'road' : 'map-marker',
        description:
          '临东市示例地点简介，用于模拟真实地图标记快照的 JSON 体积；包含地址、营业时间与出入口等字段。',
        geometry: { type: 'Point', coordinates: [-1079 + index, -1009 - index] },
        spatial: { defaultY: 64 },
        iconFileName: 'location.png',
      })),
    },
  };
}

test('首屏分级超时：底图 5s、标记 8s、非关键 6s，且均只影响自己', () => {
  assert.equal(mapFirstScreenTimeouts.tiles, 5_000);
  assert.equal(mapFirstScreenTimeouts.markers, 8_000);
  assert.equal(mapFirstScreenTimeouts.deferred, 6_000);
  assert.ok(mapFirstScreenTimeouts.tiles < mapFirstScreenTimeouts.markers);
  assert.ok(mapFirstScreenTimeouts.deferred < mapFirstScreenTimeouts.markers);
  // 关键路径上限是标记超时；即使触发一次重试，最坏 8s + 6s = 14s，仍低于旧的 20s。
  assert.ok(
    Math.max(mapFirstScreenTimeouts.tiles, mapFirstScreenTimeouts.markers) +
      mapFirstScreenTimeouts.deferred <=
      14_000,
  );
});

test('标记 JSON 按 Accept-Encoding 异步 gzip，体积显著下降且可还原', async () => {
  const payload = buildMarkerPayload(1035);
  const identityBytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;

  const response = await createCachedJsonResponse(
    new Request('https://example.com/api/map/markers', {
      headers: { 'accept-encoding': 'gzip, deflate, br' },
    }),
    payload,
    { cacheControl: mapMarkerCacheControl },
  );
  const compressed = new Uint8Array(await response.arrayBuffer());
  const restored = JSON.parse(gunzipSync(compressed).toString('utf8')) as unknown;

  assert.equal(response.headers.get('Content-Encoding'), 'gzip');
  assert.equal(response.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('Cache-Control'), mapMarkerCacheControl);
  assert.equal(response.headers.get('Vary'), 'Accept-Encoding');
  assert.deepEqual(restored, payload);
  assert.ok(
    compressed.byteLength < identityBytes * 0.25,
    `gzip 后应小于原始体积 25%，实际 ${compressed.byteLength}/${identityBytes}`,
  );

  console.log(
    `[perf] 1035 个标记：JSON ${(identityBytes / 1024).toFixed(1)}KB -> gzip ${(compressed.byteLength / 1024).toFixed(1)}KB (${((compressed.byteLength / identityBytes) * 100).toFixed(1)}%)`,
  );
});

test('Accept-Encoding 协商：q=0 明确拒绝时不压缩，通配符按质量值决定', async () => {
  const payload = buildMarkerPayload(20);
  const cases: Array<[string | null, boolean]> = [
    ['gzip, deflate, br', true],
    ['gzip;q=0', false],
    ['gzip;q=0, *;q=1', false],
    ['*;q=1', true],
    ['*;q=0', false],
    ['deflate', false],
    [null, false],
  ];
  for (const [header, expected] of cases) {
    const request = new Request('https://example.com/api/map/markers', {
      headers: header ? { 'accept-encoding': header } : {},
    });
    assert.equal(acceptsGzip(request), expected, `Accept-Encoding: ${header}`);

    const response = await createCachedJsonResponse(request, payload, {
      cacheControl: mapMarkerCacheControl,
    });
    assert.equal(
      response.headers.get('Content-Encoding') === 'gzip',
      expected,
      `响应压缩应与协商一致：${header}`,
    );
  }
});

test('不支持 gzip 时返回明文，仍带缓存头', async () => {
  const payload = buildMarkerPayload(20);
  const response = await createCachedJsonResponse(
    new Request('https://example.com/api/map/markers'),
    payload,
    { cacheControl: mapMarkerCacheControl },
  );

  assert.equal(response.headers.get('Content-Encoding'), null);
  assert.equal(response.headers.get('Vary'), 'Accept-Encoding');
  assert.deepEqual(await response.json(), payload);
});

test('小响应不压缩，失败响应 no-store', async () => {
  const small = await createCachedJsonResponse(
    new Request('https://example.com/api/map/poi-categories', {
      headers: { 'accept-encoding': 'gzip' },
    }),
    { items: [] },
    { cacheControl: mapPoiCategoryCacheControl },
  );
  assert.equal(small.headers.get('Content-Encoding'), null);

  const failed = await createCachedJsonResponse(
    new Request('https://example.com/api/map/markers', {
      headers: { 'accept-encoding': 'gzip' },
    }),
    { meta: { status: 'unavailable' } },
    { cacheControl: unavailableCacheControl, status: 502 },
  );
  assert.equal(failed.status, 502);
  assert.equal(failed.headers.get('Cache-Control'), 'no-store');
});

test('缓存策略保持运营发布 1 分钟内可见，不设置更长的 s-maxage', () => {
  for (const cacheControl of [mapMarkerCacheControl, mapPoiCategoryCacheControl]) {
    assert.match(cacheControl, /^public/u);
    assert.match(cacheControl, /max-age=60/u);
    assert.match(cacheControl, /stale-while-revalidate=\d+/u);
    assert.doesNotMatch(cacheControl, /s-maxage/u);
  }
});
