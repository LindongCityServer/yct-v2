/**
 * 校验 `/map` 的 SSR 壳层（#152）。
 *
 * 验收口径：
 * 1. SSR 只允许同步 peek 元信息，出网请求数必须为 0；`readUnminedMapMetadata` 只出现在
 *    启动预热/接口路径，不能出现在 page.tsx。
 * 2. 首屏 HTML 输出地图骨架，而不是只有一段「加载中」文字。
 * 3. 输出地图源 preconnect 与 3×3 瓦片 preload（固定 9 张）。
 *
 * 运行：`pnpm map:ssr-shell:check`
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { mock } from 'node:test';
import {
  buildMapTilePreloadUrls,
  buildMapTileUrl,
  getMapTileIndex,
  getMapTileZoom,
  readMapTileViewFromSearchParams,
} from '../../apps/web/lib/map-tile-coordinates.ts';
import { buildMapSsrTilePlan } from '../../apps/web/lib/map-ssr-shell.ts';
import {
  peekUnminedMapMetadata,
  readUnminedMapMetadata,
  warmUnminedMapMetadata,
} from '../../apps/web/lib/unmined-map-metadata.ts';

const template = 'https://map.example.test/tiles/zoom.{z}/{xd}/{yd}/tile.{x}.{y}.webp';
const metadataModulePath = resolve(
  import.meta.dirname,
  '../../apps/web/lib/unmined-map-metadata.ts',
);

function readSource(relativePath: string): string {
  return readFileSync(resolve(import.meta.dirname, '../../', relativePath), 'utf8');
}

async function flushAsyncWork(): Promise<void> {
  await new Promise((resolveFlush) => setImmediate(resolveFlush));
  await new Promise((resolveFlush) => setImmediate(resolveFlush));
}

test('SSR 使用的 peek 是同步内存读，不触发任何 fetch', () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (() => {
    fetchCalls += 1;
    throw new Error('SSR 不应出网');
  }) as typeof fetch;

  try {
    const cold = peekUnminedMapMetadata('https://map.cold.test/');
    assert.deepEqual(cold, { ageMs: null, stale: true, value: null });
    peekUnminedMapMetadata('https://map.cold.test/');
    peekUnminedMapMetadata('not-a-url');
    assert.equal(fetchCalls, 0, 'peek 不允许调用 fetch');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('启动预热在后台回源，之后 peek 能读到元信息', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response('minZoom: -7\nmaxZoom: 3\nimageFormat: "webp"', { status: 200 });
  }) as typeof fetch;

  try {
    const baseUrl = 'https://map.warm.test/';
    assert.equal(peekUnminedMapMetadata(baseUrl).value, null);
    await warmUnminedMapMetadata(baseUrl);

    assert.equal(fetchCalls, 1, '预热应只回源一次');
    const warmed = peekUnminedMapMetadata(baseUrl);
    assert.equal(warmed.stale, false);
    assert.equal(warmed.value?.imageFormat, 'webp');
    assert.equal(warmed.value?.minZoom, -7);
    assert.equal(warmed.value?.maxZoom, 3);
    assert.ok(warmed.ageMs !== null && warmed.ageMs >= 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('元信息缓存跨模块实例共享：instrumentation 预热后页面实例可读到', async () => {
  const moduleUrl = pathToFileURL(metadataModulePath).href;
  const instrumentationInstance = await import(`${moduleUrl}?module-instance=instrumentation`);
  const pageInstance = await import(`${moduleUrl}?module-instance=page`);
  assert.notEqual(
    instrumentationInstance,
    pageInstance,
    '需要两个不同的模块实例，才能复现构建产物里的缓存隔离',
  );

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('minZoom: -7\nmaxZoom: 3\nimageFormat: "webp"', {
      status: 200,
    })) as typeof fetch;

  try {
    const baseUrl = 'https://map.shared-instance.test/';
    await instrumentationInstance.warmUnminedMapMetadata(baseUrl);

    const peeked = pageInstance.peekUnminedMapMetadata(baseUrl);
    assert.equal(peeked.value?.imageFormat, 'webp', '另一个模块实例必须读到同一份 globalThis 缓存');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('预热失败后 30 秒重试，恢复后 peek 能读到元信息', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  let shouldFail = true;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    if (shouldFail) {
      throw new Error('network down');
    }
    return new Response('imageFormat: "webp"', { status: 200 });
  }) as typeof fetch;

  try {
    const baseUrl = 'https://map.retry.test/';
    await warmUnminedMapMetadata(baseUrl);
    assert.equal(fetchCalls, 1, '首次预热失败只回源一次');
    assert.equal(peekUnminedMapMetadata(baseUrl).value, null, '失败时保持未知格式');

    shouldFail = false;
    mock.timers.tick(30_000);
    await flushAsyncWork();

    assert.equal(fetchCalls, 2, '30 秒后必须自动重试');
    assert.equal(
      peekUnminedMapMetadata(baseUrl).value?.imageFormat,
      'webp',
      '重试成功后 peek 应拿到格式',
    );
  } finally {
    globalThis.fetch = originalFetch;
    mock.timers.reset();
  }
});

test('预热失败不写负缓存：按需读取仍会立即回源', async () => {
  const originalFetch = globalThis.fetch;
  let propertiesCalls = 0;
  let warmShouldFail = true;
  const webpBytes = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
  globalThis.fetch = (async (input) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url.endsWith('/unmined.map.properties.js')) {
      propertiesCalls += 1;
      if (warmShouldFail) {
        throw new Error('startup timeout');
      }
      return new Response('imageFormat: "webp"', { status: 200 });
    }
    // #158 的格式契约会在元信息读不到时探测真实瓦片头；这里让 webp 候选直接命中。
    return new Response(webpBytes, { status: 200, headers: { 'Content-Type': 'image/webp' } });
  }) as typeof fetch;

  try {
    const baseUrl = 'https://map.warm-timeout.test/';
    await warmUnminedMapMetadata(baseUrl);
    assert.equal(propertiesCalls, 1, '首次预热只回源一次 properties');
    assert.equal(peekUnminedMapMetadata(baseUrl).value, null, '预热失败时保持未知格式');

    warmShouldFail = false;
    const onDemand = await readUnminedMapMetadata(baseUrl);
    assert.equal(propertiesCalls, 2, '预热失败不允许写入会挡住按需探测的负缓存');
    assert.equal(onDemand?.imageFormat, 'webp');
    assert.equal(
      peekUnminedMapMetadata(baseUrl).value?.imageFormat,
      'webp',
      '按需读取成功后应刷新同一份缓存',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('page.tsx 只用 peek，不在 SSR 路径读取会出网的元信息', () => {
  const pageSource = readSource('apps/web/app/map/page.tsx');
  assert.ok(pageSource.includes('peekUnminedMapMetadata'), 'page.tsx 应使用同步 peek');
  assert.ok(
    !pageSource.includes('readUnminedMapMetadata'),
    'page.tsx 不允许引用会出网的 readUnminedMapMetadata',
  );
  assert.ok(pageSource.includes('buildMapSsrTilePlan'), 'page.tsx 应只通过纯函数生成瓦片计划');
  assert.ok(
    pageSource.includes('preload(') && pageSource.includes('rel="preconnect"'),
    'preload 走 react-dom 单一出口，preconnect 保留手写 <link> 便于 SSR HTML 断言',
  );
  assert.ok(
    !pageSource.includes('rel="preload"'),
    'page.tsx 不允许手写 rel="preload"；React 会自动提升并去重',
  );
  assert.ok(
    !pageSource.includes('fetchPriority'),
    'preload 不允许传 fetchPriority=high，否则 React 会改写进 HTTP Link 头，HTML 只剩 8 张',
  );
  assert.ok(
    !pageSource.includes('crossOrigin="anonymous"'),
    '瓦片 preconnect 不应带 crossOrigin，需与 no-cors 图片请求的凭据模式一致',
  );

  const instrumentationSource = readSource('apps/web/instrumentation.ts');
  assert.ok(
    instrumentationSource.includes('warmUnminedMapMetadata'),
    'instrumentation.ts 应在启动阶段预热元信息',
  );
  assert.ok(
    !instrumentationSource.includes('Promise.race') &&
      !instrumentationSource.includes('await warmUnminedMapMetadata'),
    'register() 不允许等待预热，否则冷进程首个 /map 会被拖慢',
  );
});

test('默认视图与深链都输出固定 3×3 瓦片 preload', () => {
  const defaultView = readMapTileViewFromSearchParams({ get: () => null });
  assert.deepEqual(defaultView, { centerX: -945, centerZ: -876, zoom: 0 });

  const baseUrl = 'https://map.example.test/';
  const coldPlan = buildMapSsrTilePlan({
    configuredFormat: null,
    explicitStaticTemplate: null,
    metadata: null,
    unminedMapBaseUrl: baseUrl,
    view: defaultView,
  });
  assert.equal(coldPlan.preconnectOrigin, 'https://map.example.test', '冷启动也要先 preconnect');
  assert.equal(coldPlan.preloadUrls.length, 0, '格式未知时允许降级为 0 张 preload，避免 9 个 404');

  const warmPlan = buildMapSsrTilePlan({
    configuredFormat: null,
    explicitStaticTemplate: null,
    metadata: { imageFormat: 'webp', maxZoom: 3, minZoom: -7 },
    unminedMapBaseUrl: baseUrl,
    view: defaultView,
  });
  assert.equal(warmPlan.preloadUrls.length, 9, '格式已知时固定输出 9 张');
  assert.equal(new Set(warmPlan.preloadUrls).size, 9, '9 张 preload 不允许重复');
  const centerX = getMapTileIndex(-945, 0);
  const centerZ = getMapTileIndex(-876, 0);
  assert.ok(
    warmPlan.preloadUrls.includes(
      buildMapTileUrl(
        'https://map.example.test/tiles/zoom.{z}/{xd}/{yd}/tile.{x}.{y}.webp',
        0,
        centerX,
        centerZ,
      ),
    ),
    '默认视图中心瓦片必须在 preload 中',
  );

  const configuredPlan = buildMapSsrTilePlan({
    configuredFormat: 'png',
    explicitStaticTemplate: null,
    metadata: null,
    unminedMapBaseUrl: baseUrl,
    view: defaultView,
  });
  assert.equal(configuredPlan.preloadUrls.length, 9, '显式配置格式时无需等预热');

  const deepLink = readMapTileViewFromSearchParams({
    get: (name) => (name === 'x' ? '670' : name === 'z' ? '-530' : name === 'zoom' ? '1.4' : null),
  });
  // 客户端从不应用 `?zoom=`：单点取景固定 zoom=0，SSR 也不能按 1.4 预加载成错层视图。
  assert.deepEqual(deepLink, { centerX: 670, centerZ: -530, zoom: 0 });
  const deepLinkUrls = buildMapTilePreloadUrls({ template, view: deepLink });
  assert.equal(deepLinkUrls.length, 9);
  assert.equal(getMapTileZoom(9), 3, '层级应夹到地图最大层级');

  const historyLink = readMapTileViewFromSearchParams({
    get: (name) =>
      name === 'hx' ? '120' : name === 'hz' ? '-340' : name === 'hzoom' ? '-2' : null,
  });
  assert.deepEqual(historyLink, { centerX: 120, centerZ: -340, zoom: 0 });

  // 深链到历史图层时，客户端渲染的是版本代理瓦片并按版本覆盖范围收敛视图，
  // 预加载当前静态站瓦片只会全部作废，因此只保留 preconnect。
  const historyPlan = buildMapSsrTilePlan({
    configuredFormat: null,
    explicitStaticTemplate: null,
    fallbackTileTemplate: template,
    metadata: { imageFormat: 'webp', maxZoom: 3, minZoom: -7 },
    preload: false,
    unminedMapBaseUrl: baseUrl,
    view: historyLink,
  });
  assert.equal(historyPlan.preloadUrls.length, 0, '历史图层深链不允许预加载当前图层瓦片');
  assert.equal(historyPlan.preconnectOrigin, 'https://map.example.test');

  // 预热超时/未完成时，格式回退不能是写死的 jpeg：跟随较新瓦片源的扩展名。
  const hintedPlan = buildMapSsrTilePlan({
    configuredFormat: null,
    explicitStaticTemplate: null,
    fallbackTileTemplate: 'http://ld.example.test:19136/tiles/zoom.{z}/{xd}/{yd}/tile.{x}.{y}.webp',
    metadata: null,
    unminedMapBaseUrl: baseUrl,
    view: defaultView,
  });
  assert.equal(hintedPlan.preloadUrls.length, 9, '有扩展名提示时，预热未完成也要输出 9 张 preload');
  assert.ok(
    hintedPlan.preloadUrls.every((url) => url.endsWith('.webp')),
    '回退格式必须跟随提示的 webp，不能硬编码 jpeg',
  );
  assert.ok(
    hintedPlan.preloadUrls.every((url) => url.startsWith(baseUrl)),
    'preload 必须指向静态站自己，而不是提示来源的较新瓦片源',
  );
});

test('首屏骨架包含 3×3 占位与可读文案，而不是只有一段加载文字', () => {
  const skeletonSource = readSource('apps/web/components/map-stage-skeleton.tsx');
  assert.ok(skeletonSource.includes('map-stage-skeleton'), '骨架必须带独立 class 供 SSR 断言');
  assert.ok(skeletonSource.includes('Array.from({ length: 9 }'), '骨架应渲染 9 个瓦片占位');
  assert.ok(skeletonSource.includes('map-skeleton-tiles'), '骨架应包含 3×3 网格容器');
  assert.ok(skeletonSource.includes('className="map-skeleton-tile"'), '骨架应包含瓦片占位');
  assert.ok(skeletonSource.includes('map-skeleton-toolbar'), '骨架应包含顶部工具栏占位');
  assert.ok(skeletonSource.includes('map-skeleton-hud'), '骨架应包含底部 HUD 占位');
  assert.ok(skeletonSource.includes('aria-busy="true"'), '骨架应标记为忙碌状态');

  const loaderSource = readSource('apps/web/components/map-stage-loader.tsx');
  assert.ok(loaderSource.includes('MapStageSkeleton'), '动态加载 fallback 必须使用骨架');
  assert.ok(loaderSource.includes('role="status"'), '骨架应保留可读的状态文案');
  assert.ok(loaderSource.includes('map-loading-panel'), '状态文案沿用既有面板样式类');

  const cssSource = readSource('apps/web/app/styles/10-base.css');
  assert.ok(cssSource.includes('.map-stage-skeleton'), '骨架样式必须落盘');
  assert.ok(
    cssSource.includes('prefers-reduced-motion: reduce'),
    '骨架动效必须在 reduced-motion 下关闭',
  );
});
