/**
 * 针对构建产物的 `/map` SSR 集成检查（#152 / #169）。
 *
 * 为什么必须跑构建产物：standalone 会把 `instrumentation` 与页面拆成不同的模块实例，
 * 模块级缓存不共享，单元测试无法复现。本检查会：
 * 1. 构建 `@yct/web` 的 standalone 产物，并起一个「只有 webp 瓦片」的假 uNmINeD 静态站；
 * 2. 验证冷进程首个 `/map` 不被预热阻塞，预热完成后输出 9 张唯一 preload、SSR 期间零回源；
 * 3. 模拟元信息慢于旧 3 秒超时（3.5 秒），在 5s / 20s / 35s 请求 `/map` 与
 *    `/api/map/tile-providers`：必须始终是 webp preload / webp 模板，且 preload 与底图
 *    9 张瓦片全部 200，不出现 jpeg 404；
 * 4. 模拟预热彻底失败（properties 503）后再恢复：预热失败不得写入阻断按需探测的负缓存
 *    （按需请求必须重新回源），30 秒重试后 `/map` 的格式跟随新 properties 自动恢复。
 *
 * 运行：`pnpm map:ssr-shell:check`（包含本文件）
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { buildMapTilePreloadUrls } from '../../apps/web/lib/map-tile-coordinates.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const webRoot = resolve(repoRoot, 'apps/web');
const standaloneRoot = resolve(webRoot, '.next/standalone');

const webpBytes = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function log(message: string): void {
  process.stdout.write(`[map-ssr-standalone] ${message}\n`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function runWebBuild(): void {
  log('构建 @yct/web standalone 产物…');
  const result = spawnSync('pnpm', ['--filter', '@yct/web', 'build'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
  });
  if (result.status !== 0) {
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
    throw new Error(`@yct/web 构建失败（exit ${result.status}）：\n${output.slice(-6000)}`);
  }
  log('构建完成');
}

function findStandaloneServerEntry(): string {
  const candidates = [
    resolve(standaloneRoot, 'apps/web/server.js'),
    resolve(standaloneRoot, 'server.js'),
  ];
  const entry = candidates.find((candidate) => existsSync(candidate));
  if (!entry) {
    throw new Error(`找不到 standalone server.js，检查 ${standaloneRoot}`);
  }
  return entry;
}

/** standalone 不自带静态资源，按 Next 官方说明把 static/public 复制进去。 */
function prepareStandaloneAssets(): void {
  const appDir = resolve(standaloneRoot, 'apps/web');
  const staticSource = resolve(webRoot, '.next/static');
  const staticTarget = resolve(appDir, '.next/static');
  if (existsSync(staticSource)) {
    cpSync(staticSource, staticTarget, { recursive: true });
  }
  const publicSource = resolve(webRoot, 'public');
  const publicTarget = resolve(appDir, 'public');
  if (existsSync(publicSource)) {
    cpSync(publicSource, publicTarget, { recursive: true });
  }
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });
  return (server.address() as AddressInfo).port;
}

async function closeServer(server: Server | null): Promise<void> {
  if (!server) {
    return;
  }
  server.closeAllConnections();
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
}

async function getFreePort(): Promise<number> {
  const probe = createServer();
  const port = await listen(probe);
  await closeServer(probe);
  return port;
}

interface RunningApp {
  child: ChildProcess;
  baseUrl: string;
  startedAt: number;
}

function startStandalone(
  serverEntry: string,
  port: number,
  env: Record<string, string>,
): RunningApp {
  const startedAt = Date.now();
  const child = spawn(process.execPath, [serverEntry], {
    cwd: webRoot,
    env: {
      ...process.env,
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs: string[] = [];
  child.stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString()));
  child.once('exit', (code) => {
    if (code !== 0 && code !== null) {
      log(`standalone 退出码 ${code}：\n${logs.join('').slice(-4000)}`);
    }
  });
  return { child, baseUrl: `http://127.0.0.1:${port}`, startedAt };
}

interface MapHtmlProbe {
  html: string;
  ttfbMs: number;
}

async function fetchMapHtml(baseUrl: string): Promise<MapHtmlProbe> {
  const startedAt = performance.now();
  const response = await fetch(`${baseUrl}/map`, { redirect: 'manual' });
  const ttfbMs = performance.now() - startedAt;
  if (response.status !== 200) {
    throw new Error(`/map 返回 ${response.status}`);
  }
  return { html: await response.text(), ttfbMs };
}

async function waitForMapPage(baseUrl: string, timeoutMs = 60_000): Promise<MapHtmlProbe> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      return await fetchMapHtml(baseUrl);
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(`等待 ${baseUrl}/map 超时：${String(lastError)}`);
}

/** 等到 `app.startedAt + offsetMs`（含少量容差），用于在固定时点观察恢复。 */
async function waitUntilOffset(app: RunningApp, offsetMs: number): Promise<void> {
  const remaining = app.startedAt + offsetMs - Date.now();
  if (remaining > 0) {
    await sleep(remaining);
  }
}

interface PreloadSummary {
  tags: string[];
  hrefs: string[];
  uniqueHrefs: string[];
}

function parseImagePreloads(html: string): PreloadSummary {
  const tags = [...html.matchAll(/<link\b[^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => tag.includes('rel="preload"') && tag.includes('as="image"'));
  const hrefs = tags
    .map((tag) => /href="([^"]+)"/.exec(tag)?.[1])
    .filter((href): href is string => Boolean(href));
  return { tags, hrefs, uniqueHrefs: [...new Set(hrefs)] };
}

function readPreconnectOrigins(html: string): string[] {
  return [...html.matchAll(/<link\b[^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => tag.includes('rel="preconnect"'))
    .map((tag) => /href="([^"]+)"/.exec(tag)?.[1])
    .filter((href): href is string => Boolean(href));
}

async function fetchStatus(url: string): Promise<number> {
  const response = await fetch(url);
  await response.body?.cancel();
  return response.status;
}

interface TileProviderItem {
  id: string;
  sourceKind: string;
  tileTemplate: string;
}

interface TileProvidersPayload {
  items: TileProviderItem[];
}

async function fetchTileProviders(baseUrl: string): Promise<TileProvidersPayload> {
  const response = await fetch(`${baseUrl}/api/map/tile-providers`);
  assert.equal(response.status, 200, `/api/map/tile-providers 返回 ${response.status}`);
  return (await response.json()) as TileProvidersPayload;
}

/** 静态 Provider 的模板必须是 webp；回退成 jpeg 会让生产 9 张瓦片全 404。 */
function readStaticTileTemplate(payload: TileProvidersPayload): string {
  const staticProvider = payload.items.find((item) => item.sourceKind === 'safe-https-static');
  assert.ok(staticProvider, '必须返回 uNmINeD 静态 Provider');
  return staticProvider.tileTemplate;
}

/** 断言 SSR HTML 里有 9 张唯一 preload，全部指向期望扩展名，并且真实可加载（无 404）。 */
async function assertPreloadsLoadable(
  html: string,
  expectedSuffix: string,
  label: string,
): Promise<void> {
  const preloads = parseImagePreloads(html);
  assert.equal(
    preloads.tags.length,
    9,
    `${label}：preload 必须单一出口，期望 9 个 <link rel="preload" as="image">，实际 ${preloads.tags.length} 个`,
  );
  assert.equal(preloads.uniqueHrefs.length, 9, `${label}：9 张 preload 不允许重复 href`);
  for (const href of preloads.uniqueHrefs) {
    assert.ok(href.endsWith(expectedSuffix), `${label}：preload 扩展名应为 ${expectedSuffix}，实际 ${href}`);
    const status = await fetchStatus(href);
    assert.equal(status, 200, `${label}：preload 必须可加载，${href} 返回 ${status}`);
  }
}

interface FakeSiteState {
  /** properties 是否可用；关闭时模拟预热彻底失败。 */
  propertiesHealthy: boolean;
  /** properties 响应延迟，用来模拟「慢于旧 3 秒超时」的站点。 */
  propertiesDelayMs: number;
  /** 当前 properties 声明的图片格式，重试后可以变化，用来观察恢复。 */
  propertiesFormat: 'webp' | 'png';
  /** 站点真实存在的瓦片扩展名。 */
  tileFormats: Array<'webp' | 'png'>;
  /** 剩余多少次 properties 请求返回 503（用于「预热失败但站点随后恢复」）。 */
  propertiesFailuresRemaining: number;
}

interface FakeSite {
  baseUrl: string;
  propertiesRequests: number[];
  server: Server;
  tileRequests: Array<{ path: string; status: number }>;
  state: FakeSiteState;
}

async function startFakeSite(initial: Partial<FakeSiteState> = {}): Promise<FakeSite> {
  const state: FakeSiteState = {
    propertiesHealthy: true,
    propertiesDelayMs: 0,
    propertiesFormat: 'webp',
    propertiesFailuresRemaining: 0,
    tileFormats: ['webp'],
    ...initial,
  };
  const propertiesRequests: number[] = [];
  const tileRequests: Array<{ path: string; status: number }> = [];
  const server = createServer((request, response) => {
    const url = request.url ?? '';
    if (url.endsWith('/unmined.map.properties.js')) {
      propertiesRequests.push(Date.now());
      // 请求到达时就固定健康状态、格式与延迟，避免窗口内切换状态影响判定。
      const healthyAtRequest = state.propertiesHealthy;
      const formatAtRequest = state.propertiesFormat;
      const delayAtRequest = state.propertiesDelayMs;
      const failOnce = state.propertiesFailuresRemaining > 0;
      if (failOnce) {
        state.propertiesFailuresRemaining -= 1;
      }
      setTimeout(() => {
        if (!healthyAtRequest || failOnce) {
          response.writeHead(503);
          response.end('properties temporarily unavailable');
          return;
        }
        response.writeHead(200, { 'content-type': 'application/javascript' });
        response.end(
          ['minZoom: -9', 'maxZoom: 3', 'defaultZoom: 0', `imageFormat: "${formatAtRequest}"`].join(
            '\n',
          ),
        );
      }, delayAtRequest);
      return;
    }

    if (url.includes('/tiles/')) {
      const extension = url.split('.').pop() ?? '';
      const exists = state.tileFormats.includes(extension as 'webp' | 'png');
      const status = exists ? 200 : 404;
      tileRequests.push({ path: url, status });
      if (!exists) {
        response.writeHead(404);
        response.end('not found');
        return;
      }
      response.writeHead(200, {
        'content-type': extension === 'webp' ? 'image/webp' : 'image/png',
        'content-length': String(extension === 'webp' ? webpBytes.length : pngBytes.length),
      });
      response.end(extension === 'webp' ? webpBytes : pngBytes);
      return;
    }

    response.writeHead(404);
    response.end('not found');
  });
  const port = await listen(server);
  return {
    baseUrl: `http://127.0.0.1:${port}/`,
    propertiesRequests,
    server,
    state,
    tileRequests,
  };
}

/** 等待站点至少收到指定次数的 properties 请求（启动预热是异步的）。 */
async function waitForPropertiesRequest(
  site: FakeSite,
  atLeast: number,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (site.propertiesRequests.length < atLeast && Date.now() < deadline) {
    await sleep(100);
  }
  assert.ok(
    site.propertiesRequests.length >= atLeast,
    `等待 properties 请求超时：期望至少 ${atLeast} 次，实际 ${site.propertiesRequests.length} 次`,
  );
}

/**
 * 「9 个 jpeg 全 404」回归的判定：除了格式探测的候选瓦片外，
 * 任何 jpeg 瓦片请求都算底图回退错误。
 */
function unexpectedJpegTiles(fakeSite: FakeSite): string[] {
  return fakeSite.tileRequests
    .map((item) => item.path)
    .filter(
      (path) => path.endsWith('.jpeg') && !path.endsWith('/tiles/zoom.0/-1/-1/tile.-4.-4.jpeg'),
    );
}

/** properties 与探测失败产生的 404 只允许落在探测候选瓦片上，且每次探测至多 2 个。 */
function unexpectedTileFailures(fakeSite: FakeSite): string[] {
  return fakeSite.tileRequests
    .filter((item) => item.status !== 200)
    .map((item) => item.path)
    .filter((path) => !/\/tiles\/zoom\.0\/-1\/-1\/tile\.-4\.-4\.(png|jpeg)$/.test(path));
}

async function stopStandalone(app: RunningApp | null): Promise<void> {
  if (!app || app.child.exitCode !== null) {
    return;
  }
  await new Promise<void>((resolveExit) => {
    const forceKill = setTimeout(() => app.child.kill('SIGKILL'), 5000);
    forceKill.unref();
    app.child.once('exit', () => {
      clearTimeout(forceKill);
      resolveExit();
    });
    app.child.kill('SIGTERM');
  });
}

function startApp(serverEntry: string, site: FakeSite): Promise<RunningApp> {
  return getFreePort().then((port) =>
    startStandalone(serverEntry, port, {
      YCT_UNMINED_MAP_BASE_URL: site.baseUrl,
      YCT_UNMINED_TILE_FORMAT: '',
      YCT_TILE_SAFE_HTTPS_STATIC_TEMPLATE: '',
    }),
  );
}

test(
  'standalone /map：预热超时不污染按需路径，preload 与底图始终 webp 且无 404',
  { timeout: 900_000 },
  async () => {
    runWebBuild();
    prepareStandaloneAssets();
    const serverEntry = findStandaloneServerEntry();
    assert.ok(readFileSync(serverEntry, 'utf8').length > 0, 'standalone 入口必须存在且非空');

    const apps: Array<RunningApp | null> = [];
    const sites: FakeSite[] = [];
    try {
      // 场景 1：元信息立即返回，测同一构建下的冷启动 TTFB 基线。
      const controlSite = await startFakeSite();
      sites.push(controlSite);      const controlApp = await startApp(serverEntry, controlSite);
      apps.push(controlApp);
      const controlProbe = await waitForMapPage(controlApp.baseUrl);
      log(`冷进程首个 /map TTFB 基线 ${controlProbe.ttfbMs.toFixed(0)}ms（元信息立即返回）`);
      await stopStandalone(controlApp);

      // 场景 2：元信息延迟 2s，验证 register() 不被预热阻塞，且预热后输出 9 张唯一 preload。
      const delayedSite = await startFakeSite({ propertiesDelayMs: 2000 });
      sites.push(delayedSite);
      const delayedApp = await startApp(serverEntry, delayedSite);
      apps.push(delayedApp);
      const firstProbe = await waitForMapPage(delayedApp.baseUrl);
      const blockingOverheadMs = firstProbe.ttfbMs - controlProbe.ttfbMs;
      log(
        `冷进程首个 /map TTFB ${firstProbe.ttfbMs.toFixed(0)}ms（元信息延迟 2000ms，` +
          `相对基线 +${blockingOverheadMs.toFixed(0)}ms）`,
      );
      assert.ok(
        blockingOverheadMs < 1000,
        `首个 /map 不允许等待预热：相对基线多出 ${blockingOverheadMs.toFixed(0)}ms` +
          '（旧实现会固定多等约 1500ms）',
      );
      assert.ok(firstProbe.html.includes('map-stage-skeleton'), 'SSR HTML 必须包含地图骨架');
      assert.ok(
        delayedSite.propertiesRequests.length >= 1,
        '启动预热必须回源读取元信息（否则本检查无法验证缓存共享）',
      );

      await waitUntilOffset(delayedApp, 6000);
      const warmedProbe = await fetchMapHtml(delayedApp.baseUrl);
      await assertPreloadsLoadable(warmedProbe.html, '.webp', '预热完成后');
      assert.ok(
        readPreconnectOrigins(warmedProbe.html).includes(new URL(delayedSite.baseUrl).origin),
        'SSR 必须输出瓦片源 preconnect',
      );
      const requestsBeforeMapRender = delayedSite.propertiesRequests.length;
      await fetchMapHtml(delayedApp.baseUrl);
      assert.equal(
        delayedSite.propertiesRequests.length,
        requestsBeforeMapRender,
        '/map 的 SSR 渲染不允许再回源元信息',
      );
      await stopStandalone(delayedApp);

      // 场景 3：元信息慢于旧 3 秒超时（3.5s）。
      // 旧实现会在这里把失败写进 30 秒负缓存，回退 jpeg、9 张瓦片全 404；
      // 现在预热用自己的 10 秒预算，且失败不写负缓存。
      const slowSite = await startFakeSite({ propertiesDelayMs: 3500 });
      sites.push(slowSite);
      const slowApp = await startApp(serverEntry, slowSite);
      apps.push(slowApp);
      await waitForMapPage(slowApp.baseUrl);
      await waitForPropertiesRequest(slowSite, 1);

      let propertiesAfterWarm = 0;
      for (const offsetMs of [5000, 20_000, 35_000]) {
        await waitUntilOffset(slowApp, offsetMs);
        const probe = await fetchMapHtml(slowApp.baseUrl);
        const label = `预热超时场景 ${offsetMs / 1000}s`;
        await assertPreloadsLoadable(probe.html, '.webp', label);
        const payload = await fetchTileProviders(slowApp.baseUrl);
        const template = readStaticTileTemplate(payload);
        assert.ok(template.endsWith('.webp'), `${label}：Provider 模板必须是 webp，实际 ${template}`);
        assert.ok(
          !JSON.stringify(payload).includes('.jpeg'),
          `${label}：tile-providers 不允许出现 jpeg 模板`,
        );
        const basemapUrls = buildMapTilePreloadUrls({
          template,
          view: { centerX: -945, centerZ: -876, zoom: 0 },
        });
        for (const url of basemapUrls) {
          assert.equal(await fetchStatus(url), 200, `${label}：底图瓦片必须 200，实际 ${url}`);
        }
        assert.deepEqual(unexpectedJpegTiles(slowSite), [], `${label}：不允许请求 jpeg 底图`);
        if (propertiesAfterWarm === 0) {
          // 预热最多因为「慢于按需路径的 3 秒预算」多回源一次，此后应命中缓存。
          propertiesAfterWarm = slowSite.propertiesRequests.length;
          assert.ok(
            propertiesAfterWarm <= 2,
            `${label}：预热成功后不应反复回源，实际 ${propertiesAfterWarm} 次`,
          );
        } else {
          assert.equal(
            slowSite.propertiesRequests.length,
            propertiesAfterWarm,
            `${label}：元信息缓存应稳定，不允许每次请求都回源`,
          );
        }
        log(`${label}：9 张 webp preload + 9 张 webp 底图全部 200`);
      }
      assert.deepEqual(unexpectedTileFailures(slowSite), [], '预热超时场景不应产生额外瓦片 404');
      await stopStandalone(slowApp);

      // 场景 4：预热彻底失败（properties 503）后再恢复。
      // 预热失败不写负缓存：紧接着的按需请求必须重新回源，而不是等 30 秒。
      const flakySite = await startFakeSite({ propertiesFailuresRemaining: 1 });
      sites.push(flakySite);
      const flakyApp = await startApp(serverEntry, flakySite);
      apps.push(flakyApp);
      await waitForMapPage(flakyApp.baseUrl);
      await waitForPropertiesRequest(flakySite, 1);
      const warmFailures = flakySite.propertiesRequests.length;
      const onDemandPayload = await fetchTileProviders(flakyApp.baseUrl);
      assert.ok(
        flakySite.propertiesRequests.length > warmFailures,
        '预热失败后，按需读取必须立即回源，不能被 30 秒负缓存挡住',
      );
      assert.ok(
        readStaticTileTemplate(onDemandPayload).endsWith('.webp'),
        '按需读取必须拿到站点真实的 webp 格式',
      );
      await stopStandalone(flakyApp);

      // 场景 5：元信息长时间不可用 → 30 秒重试后格式跟随站点恢复。
      // 站点在这期间由 webp 重新导出成 png，用来观察 preload 真的换了格式（而不是一直吃扩展名提示）。
      const recoveringSite = await startFakeSite({
        propertiesHealthy: false,
        tileFormats: ['webp'],
      });
      sites.push(recoveringSite);
      const recoveringApp = await startApp(serverEntry, recoveringSite);
      apps.push(recoveringApp);
      await waitForMapPage(recoveringApp.baseUrl);
      await waitForPropertiesRequest(recoveringSite, 1);

      await waitUntilOffset(recoveringApp, 5000);
      const degraded = await fetchMapHtml(recoveringApp.baseUrl);
      await assertPreloadsLoadable(degraded.html, '.webp', '元信息不可达 5s');
      assert.deepEqual(unexpectedJpegTiles(recoveringSite), [], '元信息不可达时不允许请求 jpeg 底图');

      await waitUntilOffset(recoveringApp, 20_000);
      const stillDegraded = await fetchMapHtml(recoveringApp.baseUrl);
      await assertPreloadsLoadable(stillDegraded.html, '.webp', '元信息不可达 20s');

      recoveringSite.state.propertiesHealthy = true;
      recoveringSite.state.propertiesFormat = 'png';
      recoveringSite.state.tileFormats = ['webp', 'png'];

      await waitUntilOffset(recoveringApp, 35_000);
      const recovered = await fetchMapHtml(recoveringApp.baseUrl);
      await assertPreloadsLoadable(recovered.html, '.png', '30 秒重试恢复后');
      assert.ok(
        recoveringSite.propertiesRequests.length >= 2,
        '30 秒重试必须重新回源 properties',
      );
      assert.deepEqual(unexpectedJpegTiles(recoveringSite), [], '恢复过程中不允许请求 jpeg 底图');
      log('元信息恢复后：preload 从扩展名提示的 webp 切换到站点真实 png');
    } finally {
      for (const app of apps) {
        await stopStandalone(app);
      }
      for (const site of sites) {
        await closeServer(site.server);
      }
    }
  },
);
