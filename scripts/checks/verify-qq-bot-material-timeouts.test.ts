/**
 * 独立、离线的 QQ 物料路由超时回归测试（Node 22.13+）。
 *
 * 运行：
 * node --experimental-test-module-mocks --import tsx --test scripts/checks/verify-qq-bot-material-timeouts.test.ts
 *
 * 在导入真实路由前 mock 所有应用依赖与 next/server，绝不加载配置、数据或分享存储。
 * 使用 node:test 的 Date/setTimeout 假时钟与可控 Promise，不实际等待 18 秒。
 * 并发 mock 模拟只剩一个可用槽，以验证响应结束后下一请求确实可获得槽位。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, mock, test, type TestContext } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { QqBotMaterialRenderOptions } from '../../apps/web/lib/qq-bot-material';

const renderTimeoutMs = 18_000;
const shareTimeoutMs = 1_000;
const initialTime = 1_900_000_000_000;
const origin = 'https://materials.example.invalid';
const material = {
  png: Buffer.from('89504e470d0a1a0a', 'hex'),
  widthPx: 1024,
  heightPx: 256,
  kind: 'road_sign',
  slug: 'road',
  code: 'LD-ABC1',
  seed: 'abc123',
  templateId: 'system_material_road_name_direction' as const,
  templateVersion: 1,
  templateTitle: '测试路牌',
  input: { roadName: '测试路' },
  canvas: { widthM: 2, heightM: 1, pxPerMeter: 512, alignToTile: false },
  source: { kind: 'server', name: '离线测试', licenseName: '', licenseUrl: '' },
  card: {
    kind: 'road_sign',
    title: '测试卡片',
    eyebrow: '城市物料盲盒',
    headline: '测试路',
    subline: '离线测试',
    meta: ['LD-ABC1'],
    footer: '测试',
  },
};
const savedShare = { link: { id: 'regression-share' } };
type Share = typeof savedShare;
type Render = (payload: unknown, options: QqBotMaterialRenderOptions) => Promise<typeof material>;
interface Diagnostic {
  event: string;
  requestId: string;
  stage?: string;
  stageMs?: Record<string, number>;
  attempt?: number;
  ms: number;
  ok?: boolean;
  shareCreated?: boolean;
  seed?: string;
  templateId?: string;
  errorCode?: string;
}
interface Harness {
  render: Render;
  share: () => Promise<Share>;
  activeSlots: number;
  acquisitions: number;
  releases: number;
  renderOptions: QqBotMaterialRenderOptions[];
  shareInputs: unknown[];
  diagnostics: Diagnostic[];
  unhandled: unknown[];
}
let harness: Harness;

// Only the error identity/status mapping used by this route is needed; the real
// qq-bot-material module (and its data/rendering dependencies) must stay unloaded.
class MockMaterialError extends Error {
  readonly status: number;
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'QqBotMaterialError';
    this.status = code === 'render_timeout' ? 504 : 500;
  }
}

const routeUrl = new URL(
  '../../apps/web/app/api/qq-bot/materials/render/route.ts',
  import.meta.url,
);
const libUrl = (name: string) => new URL(`../../apps/web/lib/${name}.ts`, import.meta.url).href;
const moduleMocks = [
  mock.module(createRequire(routeUrl).resolve('next/server'), {
    namedExports: { NextRequest: Request, NextResponse: Response },
  }),
  mock.module(libUrl('app-paths'), { namedExports: { appPath: (path: string) => path } }),
  mock.module(libUrl('request-site-url'), {
    namedExports: { resolvePublicSiteOrigin: () => origin },
  }),
  mock.module(libUrl('runtime-config'), {
    namedExports: { readRuntimeConfig: () => ({ siteUrl: origin }) },
  }),
  mock.module(libUrl('material-share-link-workflow'), {
    namedExports: {
      createMaterialShareLink: (input: unknown) => {
        harness.shareInputs.push(input);
        return harness.share();
      },
    },
  }),
  mock.module(libUrl('qq-bot-material'), {
    namedExports: {
      QQ_BOT_MATERIAL_RENDER_TIMEOUT_MS: renderTimeoutMs,
      QQ_BOT_MATERIAL_SIGNATURE_HEADER: 'x-yct-bot-signature',
      QqBotMaterialError: MockMaterialError,
      readQqBotMaterialSecret: () => 'offline-test-fixture',
      verifyQqBotMaterialSignature: () => ({ ok: true }),
      consumeQqBotMaterialRateLimit: () => ({ allowed: true }),
      tryAcquireQqBotMaterialRenderSlot: () => {
        if (harness.activeSlots !== 0) return undefined;
        harness.activeSlots += 1;
        harness.acquisitions += 1;
        return () => {
          harness.activeSlots -= 1;
          harness.releases += 1;
        };
      },
      renderQqBotMaterial: (payload: unknown, options: QqBotMaterialRenderOptions) => {
        harness.renderOptions.push(options);
        options.onProgress?.({
          stage: 'render',
          seed: material.seed,
          templateId: material.templateId,
          attempt: 1,
        });
        return harness.render(payload, options);
      },
    },
  }),
];
after(() => moduleMocks.forEach((entry) => entry.restore()));
const { POST } = await import('../../apps/web/app/api/qq-bot/materials/render/route');

function setup(t: TestContext): Harness {
  harness = {
    render: async () => material,
    share: async () => savedShare,
    activeSlots: 0,
    acquisitions: 0,
    releases: 0,
    renderOptions: [],
    shareInputs: [],
    diagnostics: [],
    unhandled: [],
  };
  const current = harness;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: initialTime });
  for (const level of ['log', 'warn', 'error'] as const) {
    t.mock.method(console, level, (...args: unknown[]) => {
      if (args[0] === '[qq-bot-material]' && typeof args[1] === 'string') {
        current.diagnostics.push(JSON.parse(args[1]) as Diagnostic);
      }
    });
  }
  t.mock.method(globalThis, 'fetch', () => {
    throw new Error('This regression test must not access the network');
  });
  const onUnhandled = (error: unknown) => current.unhandled.push(error);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  return current;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function startRequest() {
  // A small NextRequest-shaped value keeps body reads deterministic; no HTTP,
  // file, environment or production signing implementation is involved.
  const request = {
    headers: new Headers({ 'x-yct-bot-signature': 'offline-fixture-signature' }),
    signal: new AbortController().signal,
    text: async () => JSON.stringify({ kind: 'road_sign', dataSource: 'server' }),
  } as unknown as Parameters<typeof POST>[0];
  const result: { settled: boolean; response?: Response; error?: unknown } = { settled: false };
  void POST(request).then(
    (response) => Object.assign(result, { settled: true, response }),
    (error: unknown) => Object.assign(result, { settled: true, error }),
  );
  return result;
}

async function flushMicrotasks() {
  for (let turn = 0; turn < 24; turn += 1) await Promise.resolve();
}

async function advance(t: TestContext, ms: number) {
  t.mock.timers.tick(ms);
  await flushMicrotasks();
}

function responseOf(result: ReturnType<typeof startRequest>): Response {
  // Do not await an indefinitely pending POST: the old unbounded share await
  // should fail an assertion immediately, rather than hang the test runner.
  assert.equal(result.settled, true, 'POST must settle within the simulated deadline');
  assert.equal(result.error, undefined, 'POST must return a response rather than reject');
  assert.ok(result.response);
  return result.response;
}

function diagnosticFor(h: Harness, response: Response): Diagnostic {
  const requestId = response.headers.get('x-yct-material-request-id');
  assert.ok(requestId, 'a render response must expose its diagnostic request ID');
  const records = h.diagnostics.filter(
    (entry) => entry.event === 'material.bot_render' && entry.requestId === requestId,
  );
  assert.equal(records.length, 1, 'response and render diagnostic must correlate exactly once');
  return records[0]!;
}

async function assertImageResponse(response: Response, withShare: boolean) {
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.pngBase64, material.png.toString('base64'));
  assert.equal(body.widthPx, material.widthPx);
  assert.equal(body.heightPx, material.heightPx);
  assert.deepEqual(body.card, material.card);
  assert.deepEqual(body.input, material.input);
  if (withShare) {
    assert.equal(body.shareId, savedShare.link.id);
    assert.equal(body.shareUrl, `${origin}/m/${material.slug}/${savedShare.link.id}`);
  } else {
    assert.equal(Object.hasOwn(body, 'shareId'), false);
    assert.equal(Object.hasOwn(body, 'shareUrl'), false);
  }
  return body;
}

function assertReleased(h: Harness, count = 1) {
  assert.equal(h.activeSlots, 0, 'the render slot must be reusable after the response');
  assert.equal(h.acquisitions, count);
  assert.equal(h.releases, count, 'release must run exactly once per acquired slot');
}

async function assertNextRequestSucceeds(h: Harness) {
  h.render = async () => material;
  h.share = async () => savedShare;
  const next = startRequest();
  await flushMicrotasks();
  const response = responseOf(next);
  await assertImageResponse(response, true);
  assert.equal(diagnosticFor(h, response).ok, true);
  assertReleased(h, 2);
}

test('normal share completes inside 1000ms and preserves the share ID and URL', async (t) => {
  const h = setup(t);
  const share = deferred<Share>();
  h.share = () => share.promise;
  const pending = startRequest();
  await flushMicrotasks();
  assert.equal(h.activeSlots, 1);
  assert.equal(h.shareInputs.length, 1);
  await advance(t, 250);
  assert.equal(pending.settled, false);
  share.resolve(savedShare);
  await flushMicrotasks();
  const response = responseOf(pending);
  await assertImageResponse(response, true);
  const log = diagnosticFor(h, response);
  assert.equal(log.ok, true);
  assert.equal(log.shareCreated, true);
  assert.equal(log.stage, 'share');
  assert.equal(log.stageMs?.share, 250);
  assertReleased(h);
  // Successful completion must cancel the overall deadline, not abort later.
  await advance(t, renderTimeoutMs);
  assert.equal(h.renderOptions[0]!.signal!.aborted, false);
  assert.equal(h.diagnostics.length, 1);
});

test('a forever-pending share returns image-only 200 at 1000ms and frees the next request', async (t) => {
  const h = setup(t);
  h.share = () => new Promise<Share>(() => {});
  const pending = startRequest();
  await flushMicrotasks();
  await advance(t, shareTimeoutMs - 1);
  assert.equal(pending.settled, false, 'allow the share its full 1000ms budget');
  assert.equal(h.activeSlots, 1);
  await advance(t, 1);
  const response = responseOf(pending);
  await assertImageResponse(response, false);
  const log = diagnosticFor(h, response);
  assert.equal(log.ok, true);
  assert.equal(log.shareCreated, false);
  assert.equal(log.ms, shareTimeoutMs);
  assert.equal(log.stageMs?.share, shareTimeoutMs);
  assertReleased(h);
  await assertNextRequestSucceeds(h);
});

test('share wait also respects the remaining 500ms of the overall 18s budget', async (t) => {
  const h = setup(t);
  const render = deferred<typeof material>();
  h.render = () => render.promise;
  h.share = () => new Promise<Share>(() => {});
  const pending = startRequest();
  await flushMicrotasks();
  await advance(t, 17_500);
  assert.equal(h.shareInputs.length, 0);
  render.resolve(material);
  await flushMicrotasks();
  assert.equal(h.shareInputs.length, 1);
  await advance(t, 499);
  assert.equal(pending.settled, false);
  await advance(t, 1);
  const response = responseOf(pending);
  await assertImageResponse(response, false);
  const log = diagnosticFor(h, response);
  assert.equal(log.ok, true);
  assert.equal(log.ms, renderTimeoutMs);
  assert.equal(log.stageMs?.render, 17_500);
  assert.equal(log.stageMs?.share, 500);
  assertReleased(h);
  await assertNextRequestSucceeds(h);
});

test('a stalled core render returns diagnostic 504 at 18s, aborts and frees the next request', async (t) => {
  const h = setup(t);
  h.render = () => new Promise<typeof material>(() => {});
  const pending = startRequest();
  await flushMicrotasks();
  await advance(t, renderTimeoutMs - 1);
  assert.equal(pending.settled, false);
  assert.equal(h.renderOptions[0]!.signal!.aborted, false);
  await advance(t, 1);
  const response = responseOf(pending);
  assert.equal(response.status, 504);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, 'render_timeout');
  assert.equal(typeof body.message, 'string');
  assert.ok(body.message.length > 0);
  assert.equal(h.renderOptions[0]!.signal!.aborted, true);
  assert.equal(h.shareInputs.length, 0);
  const log = diagnosticFor(h, response);
  assert.equal(log.ok, false);
  assert.equal(log.errorCode, 'render_timeout');
  assert.equal(log.stage, 'render');
  assert.equal(log.ms, renderTimeoutMs);
  assert.equal(log.stageMs?.render, renderTimeoutMs);
  assert.equal(log.seed, material.seed);
  assert.equal(log.templateId, material.templateId);
  assert.equal(log.attempt, 1);
  assertReleased(h);
  await assertNextRequestSucceeds(h);
});

test('a share rejection arriving after its timeout is handled without a second response or release', async (t) => {
  const h = setup(t);
  const share = deferred<Share>();
  h.share = () => share.promise;
  const pending = startRequest();
  await flushMicrotasks();
  await advance(t, shareTimeoutMs);
  const response = responseOf(pending);
  await assertImageResponse(response, false);
  share.reject(new Error('deliberate late share rejection'));
  await nextTurn();
  assert.deepEqual(h.unhandled, []);
  assert.equal(responseOf(pending), response);
  assertReleased(h);
  assert.equal(h.diagnostics.filter((entry) => entry.event === 'material.bot_render').length, 1);
  await assertNextRequestSucceeds(h);
});

test('a core rejection arriving after 504 is handled and does not poison the next request', async (t) => {
  const h = setup(t);
  const render = deferred<typeof material>();
  h.render = () => render.promise;
  const pending = startRequest();
  await flushMicrotasks();
  await advance(t, renderTimeoutMs);
  const response = responseOf(pending);
  assert.equal(response.status, 504);
  render.reject(new Error('deliberate late core rejection'));
  await nextTurn();
  assert.deepEqual(h.unhandled, []);
  assert.equal(h.shareInputs.length, 0);
  assert.equal(responseOf(pending), response);
  assertReleased(h);
  await assertNextRequestSucceeds(h);
});

test('an immediate share storage failure still returns image-only 200 and releases the slot', async (t) => {
  const h = setup(t);
  h.share = async () => {
    throw new Error('deliberate offline share storage failure');
  };
  const pending = startRequest();
  await flushMicrotasks();
  const response = responseOf(pending);
  await assertImageResponse(response, false);
  assert.equal(diagnosticFor(h, response).shareCreated, false);
  assertReleased(h);
  await assertNextRequestSucceeds(h);
});
