import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import {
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

test('首屏分级超时：底图最短、标记放宽、非关键路径独立降级', () => {
  assert.equal(mapFirstScreenTimeouts.tiles, 5_000);
  assert.equal(mapFirstScreenTimeouts.markers, 12_000);
  assert.equal(mapFirstScreenTimeouts.deferred, 8_000);
  assert.ok(mapFirstScreenTimeouts.tiles < mapFirstScreenTimeouts.markers);
  assert.ok(mapFirstScreenTimeouts.deferred < mapFirstScreenTimeouts.markers);
  // 总等待时间不再是最慢接口的 20s 累加：首屏关键路径上限取标记超时。
  assert.ok(Math.max(mapFirstScreenTimeouts.tiles, mapFirstScreenTimeouts.markers) <= 12_000);
});

test('标记 JSON 按 Accept-Encoding gzip，体积显著下降且可还原', async () => {
  const payload = buildMarkerPayload(1035);
  const identityBytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;

  const response = createCachedJsonResponse(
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

test('不支持 gzip 时返回明文，仍带缓存头', async () => {
  const payload = buildMarkerPayload(20);
  const response = createCachedJsonResponse(
    new Request('https://example.com/api/map/markers'),
    payload,
    { cacheControl: mapMarkerCacheControl },
  );

  assert.equal(response.headers.get('Content-Encoding'), null);
  assert.equal(response.headers.get('Vary'), 'Accept-Encoding');
  assert.deepEqual(await response.json(), payload);
});

test('小响应不压缩，失败响应 no-store', async () => {
  const small = createCachedJsonResponse(
    new Request('https://example.com/api/map/poi-categories', {
      headers: { 'accept-encoding': 'gzip' },
    }),
    { items: [] },
    { cacheControl: mapPoiCategoryCacheControl },
  );
  assert.equal(small.headers.get('Content-Encoding'), null);

  const failed = createCachedJsonResponse(
    new Request('https://example.com/api/map/markers', {
      headers: { 'accept-encoding': 'gzip' },
    }),
    { meta: { status: 'unavailable' } },
    { cacheControl: unavailableCacheControl, status: 502 },
  );
  assert.equal(failed.status, 502);
  assert.equal(failed.headers.get('Cache-Control'), 'no-store');
});

test('地图接口缓存策略允许 stale-while-revalidate', () => {
  for (const cacheControl of [mapMarkerCacheControl, mapPoiCategoryCacheControl]) {
    assert.match(cacheControl, /^public/u);
    assert.match(cacheControl, /stale-while-revalidate=\d+/u);
  }
  assert.match(mapMarkerCacheControl, /max-age=60/u);
  assert.match(mapPoiCategoryCacheControl, /max-age=300/u);
});
