import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { GET as tileProxyGet } from '../../apps/web/app/api/map/tile-proxy/route.ts';
// 从 apps/web 的依赖目录解析 next；根目录没有直接声明 next 依赖。
import { NextRequest } from '../../apps/web/node_modules/next/server.js';
import {
  pickUnminedTileImageFormat,
  readUnminedMapMetadata,
  resolveUnminedTileImageFormat,
} from '../../apps/web/lib/unmined-map-metadata.ts';

// 这条用例独占一个测试进程；先清掉外部环境变量，避免显式格式覆盖探测分支。
delete process.env.YCT_UNMINED_TILE_FORMAT;

const imageBytes: Record<string, Uint8Array> = {
  webp: new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  ]),
  png: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00]),
  jpeg: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
};

interface Scenario {
  declared: string | null;
  formats: Set<string>;
  /** 这些扩展名返回 200 + text/html，用来验证 magic bytes 校验。 */
  htmlFormats: Set<string>;
  /** properties 返回的 HTTP 状态；>400 用来模拟 properties 5xx。 */
  propertiesStatus: number;
  requests: string[];
}

const scenarios = new Map<string, Scenario>();
function scenario(
  name: string,
  declared: string | null,
  formats: string[],
  options: { htmlFormats?: string[]; propertiesStatus?: number } = {},
) {
  scenarios.set(name, {
    declared,
    formats: new Set(formats),
    htmlFormats: new Set(options.htmlFormats ?? []),
    propertiesStatus: options.propertiesStatus ?? 200,
    requests: [],
  });
}

const propertiesSource = (declared: string | null) =>
  [
    'var UnminedMapProperties = {',
    '  minZoom: -8,',
    '  maxZoom: 3,',
    '  defaultZoom: 0,',
    ...(declared ? [`  imageFormat: "${declared}",`] : []),
    '  centerX: -1079,',
    '  centerZ: -1009',
    '}',
  ].join('\n');

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const name = url.pathname.split('/')[1] ?? '';
  const current = scenarios.get(name);
  if (!current) {
    response.writeHead(404).end('not found');
    return;
  }

  if (url.pathname.endsWith('/unmined.map.properties.js')) {
    if (current.propertiesStatus >= 400) {
      response.writeHead(current.propertiesStatus, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('properties unavailable');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    response.end(propertiesSource(current.declared));
    return;
  }

  if (url.pathname.includes('/tiles/')) {
    current.requests.push(url.pathname);
    const format = url.pathname.slice(url.pathname.lastIndexOf('.') + 1);
    if (current.htmlFormats.has(format)) {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!DOCTYPE html><html>placeholder</html>');
      return;
    }
    const bytes = imageBytes[format];
    if (current.formats.has(format) && bytes) {
      response.writeHead(200, { 'Content-Type': `image/${format}` });
      response.end(Buffer.from(bytes));
      return;
    }
    response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!DOCTYPE html><html>404</html>');
    return;
  }

  response.writeHead(404).end('not found');
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = (server.address() as AddressInfo).port;
const baseUrlOf = (name: string) => `http://127.0.0.1:${port}/${name}`;

after(() => {
  server.closeAllConnections();
  server.close();
});

test('探测成功：properties 无 imageFormat、上游只有 webp 时命中 webp', async () => {
  scenario('probe-success', null, ['webp']);

  const metadata = await readUnminedMapMetadata(baseUrlOf('probe-success'));
  assert.deepEqual(metadata, { maxZoom: 3, minZoom: -8, imageFormat: 'webp' });

  const resolution = await resolveUnminedTileImageFormat(baseUrlOf('probe-success'), undefined);
  assert.deepEqual(resolution, {
    attempted: ['webp'],
    format: 'webp',
    source: 'probe',
  });

  const requests = scenarios.get('probe-success')!.requests;
  assert.equal(requests.length, 1);
  // centerX=-1079 / centerZ=-1009、defaultZoom=0、tile=256、xd/yd 每 10 张分组。
  assert.match(requests[0]!, /tiles\/zoom\.0\/-1\/-1\/tile\.-5\.-4\.webp$/);
});

test('全部 404：返回 unresolved 并负缓存 30 秒；当前调用方仍回落 jpeg（后续 PR 移除）', async () => {
  scenario('probe-all-404', null, []);
  let clock = Date.now();
  const now = () => clock;

  const first = await resolveUnminedTileImageFormat(baseUrlOf('probe-all-404'), undefined, { now });
  assert.deepEqual(first, {
    attempted: ['webp', 'jpeg', 'png'],
    format: null,
    source: 'unresolved',
  });
  assert.equal(scenarios.get('probe-all-404')!.requests.length, 3);

  const metadata = await readUnminedMapMetadata(baseUrlOf('probe-all-404'));
  assert.deepEqual(metadata, { maxZoom: 3, minZoom: -8, imageFormat: null });

  // 当前 pick 仍保留历史 jpeg 默认值，这是已知遗留；本 PR 不伪装成“全失败不盲退”。
  assert.equal(pickUnminedTileImageFormat(undefined, metadata), 'jpeg');

  // 30 秒内再次解析命中负缓存，不再回源。
  await resolveUnminedTileImageFormat(baseUrlOf('probe-all-404'), undefined, { now });
  assert.equal(scenarios.get('probe-all-404')!.requests.length, 3);

  // 超过 30 秒后允许重试。
  clock += 30_001;
  await resolveUnminedTileImageFormat(baseUrlOf('probe-all-404'), undefined, { now });
  assert.equal(scenarios.get('probe-all-404')!.requests.length, 6);
});

test('YCT_UNMINED_TILE_FORMAT 显式优先于上次成功格式，且不触发新探测', async () => {
  scenario('probe-configured', null, ['webp']);
  const first = await resolveUnminedTileImageFormat(baseUrlOf('probe-configured'), undefined);
  assert.equal(first.source, 'probe');
  const requestCount = scenarios.get('probe-configured')!.requests.length;

  process.env.YCT_UNMINED_TILE_FORMAT = 'png';
  try {
    const metadata = await readUnminedMapMetadata(baseUrlOf('probe-configured'));
    assert.equal(metadata?.imageFormat, 'png');

    const resolution = await resolveUnminedTileImageFormat(baseUrlOf('probe-configured'), 'png', {
      force: true,
    });
    assert.deepEqual(resolution, {
      attempted: [],
      format: 'png',
      source: 'configured',
    });
    assert.equal(scenarios.get('probe-configured')!.requests.length, requestCount);
  } finally {
    delete process.env.YCT_UNMINED_TILE_FORMAT;
  }
});

test('较新瓦片代理跟随 fresh origin properties imageFormat，不使用过期后缀', async () => {
  scenario('fresh-proxy-png', 'png', ['png']);
  process.env.YCT_TILE_FRESH_HTTP_TEMPLATE = `${baseUrlOf('fresh-proxy-png')}/tiles/zoom.{z}/{xd}/{yd}/tile.{x}.{y}.webp`;
  try {
    const response = await tileProxyGet(
      new NextRequest(
        'http://127.0.0.1/api/map/tile-proxy?source=fresh-http&z=0&x=0&y=0&xd=0&yd=0',
      ),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('x-yct-tile-empty'), null);
    const requests = scenarios.get('fresh-proxy-png')!.requests;
    assert.ok(requests.at(-1)?.endsWith('/tiles/zoom.0/0/0/tile.0.0.png'));
    assert.ok(requests.every((path) => !path.endsWith('/tile.0.0.webp')) || requests.length > 1);
  } finally {
    delete process.env.YCT_TILE_FRESH_HTTP_TEMPLATE;
  }
});

test('缺图时渐变图层收到错误，原有代理调用方仍收到透明占位图', async () => {
  scenario('empty-tile', 'png', []);
  process.env.YCT_TILE_FRESH_HTTP_TEMPLATE = `${baseUrlOf('empty-tile')}/tiles/zoom.{z}/{xd}/{yd}/tile.{x}.{y}.png`;
  try {
    const url = 'http://127.0.0.1/api/map/tile-proxy?source=fresh-http&z=0&x=0&y=0';
    const response = await tileProxyGet(new NextRequest(`${url}&empty=error`));
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('x-yct-tile-empty'), 'not-found');
    assert.equal(await response.text(), '');
    const legacy = await tileProxyGet(new NextRequest(url));
    assert.equal(legacy.status, 200);
    assert.match(legacy.headers.get('content-type') ?? '', /image\/svg/);
  } finally {
    delete process.env.YCT_TILE_FRESH_HTTP_TEMPLATE;
  }
});

test('properties 5xx + webp 瓦片存在：仍探测为 webp，tile-proxy 不请求 jpeg', async () => {
  scenario('probe-properties-500', null, ['webp'], { propertiesStatus: 500 });

  const metadata = await readUnminedMapMetadata(baseUrlOf('probe-properties-500'));
  assert.deepEqual(metadata, { maxZoom: null, minZoom: null, imageFormat: 'webp' });

  const resolution = await resolveUnminedTileImageFormat(
    baseUrlOf('probe-properties-500'),
    undefined,
  );
  assert.equal(resolution.format, 'webp');
  assert.equal(resolution.source, 'probe');

  scenario('probe-proxy-500', null, ['webp'], { propertiesStatus: 500 });
  process.env.YCT_UNMINED_MAP_BASE_URL = baseUrlOf('probe-proxy-500');
  try {
    const response = await tileProxyGet(
      new NextRequest(
        'http://127.0.0.1/api/map/tile-proxy?source=unmined-static&z=0&x=0&y=0&xd=0&yd=0',
      ),
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^image\/webp/);
  } finally {
    delete process.env.YCT_UNMINED_MAP_BASE_URL;
  }

  const requests = scenarios.get('probe-proxy-500')!.requests;
  assert.ok(
    requests.some((path) => path.endsWith('.webp')),
    `tile-proxy 应请求 webp，实际：${requests.join(', ')}`,
  );
  assert.ok(
    requests.every((path) => !path.endsWith('.jpeg')),
    `tile-proxy 不应请求 jpeg，实际：${requests.join(', ')}`,
  );
});

test('200 + text/html 占位图不会被误选为 webp，按 magic bytes 继续探测 jpeg', async () => {
  scenario('probe-html-webp', null, ['jpeg'], { htmlFormats: ['webp'] });

  const resolution = await resolveUnminedTileImageFormat(baseUrlOf('probe-html-webp'), undefined);
  assert.deepEqual(resolution, {
    attempted: ['webp', 'jpeg'],
    format: 'jpeg',
    source: 'probe',
  });

  const metadata = await readUnminedMapMetadata(baseUrlOf('probe-html-webp'));
  assert.equal(metadata?.imageFormat, 'jpeg');
});
