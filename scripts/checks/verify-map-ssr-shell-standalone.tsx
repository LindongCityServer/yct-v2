/**
 * 针对构建产物的 `/map` SSR 集成检查（#152 / #169）。
 *
 * 为什么必须跑构建产物：standalone 会把 `instrumentation` 与页面拆成不同的模块实例，
 * 模块级缓存不共享，单元测试无法复现。本检查会：
 * 1. 构建 `@yct/web` 的 standalone 产物；
 * 2. 故意让元信息站点延迟 2s，验证冷进程首个 `/map` 不被预热阻塞，且预热完成后输出
 *    9 张唯一 preload（单一出口，无重复 `<link>`）、SSR 期间零回源；
 * 3. 显式配置 `YCT_UNMINED_TILE_FORMAT=webp` 时，断言 preload 标签数与唯一 href 数一致；
 * 4. 元信息先返回 503，再恢复，验证 30 秒重试后 `/map` 自动恢复 9 张 preload。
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

const repoRoot = resolve(import.meta.dirname, '../..');
const webRoot = resolve(repoRoot, 'apps/web');
const standaloneRoot = resolve(webRoot, '.next/standalone');
const metadataProperties = 'minZoom: -7\nmaxZoom: 3\nimageFormat: "webp"';

function log(message: string): void {
  process.stdout.write(`[map-ssr-standalone] ${message}\n`);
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
}

function startStandalone(
  serverEntry: string,
  port: number,
  env: Record<string, string>,
): RunningApp {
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
  return { child, baseUrl: `http://127.0.0.1:${port}` };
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
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`等待 ${baseUrl}/map 超时：${String(lastError)}`);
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

async function waitForPreloadCount(
  baseUrl: string,
  expected: number,
  timeoutMs: number,
): Promise<{ probe: MapHtmlProbe; elapsedMs: number }> {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let lastProbe: MapHtmlProbe | null = null;
  while (Date.now() < deadline) {
    lastProbe = await fetchMapHtml(baseUrl);
    if (parseImagePreloads(lastProbe.html).uniqueHrefs.length === expected) {
      return { probe: lastProbe, elapsedMs: Date.now() - startedAt };
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
  }
  const actual = lastProbe ? parseImagePreloads(lastProbe.html).uniqueHrefs.length : -1;
  throw new Error(`等待 ${expected} 张 preload 超时，实际 ${actual} 张`);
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

test(
  'standalone /map：冷启动不被预热阻塞、preload 单一出口、30 秒重试恢复',
  { timeout: 600_000 },
  async () => {
    runWebBuild();
    prepareStandaloneAssets();
    const serverEntry = findStandaloneServerEntry();
    assert.ok(readFileSync(serverEntry, 'utf8').length > 0, 'standalone 入口必须存在且非空');

    let metadataHealthy = false;
    let metadataDelayMs = 0;
    const metadataRequests: string[] = [];
    const metadataServer = createServer((request, response) => {
      metadataRequests.push(request.url ?? '');
      // 请求到达时就固定健康状态与延迟，避免窗口内切换状态影响判定。
      const healthyAtRequest = metadataHealthy;
      const delayAtRequest = metadataDelayMs;
      setTimeout(() => {
        if (!healthyAtRequest) {
          response.writeHead(503);
          response.end('metadata temporarily unavailable');
          return;
        }
        response.writeHead(200, { 'content-type': 'application/javascript' });
        response.end(metadataProperties);
      }, delayAtRequest);
    });
    const metadataPort = await listen(metadataServer);
    const metadataBaseUrl = `http://127.0.0.1:${metadataPort}/`;
    metadataHealthy = true;

    let controlApp: RunningApp | null = null;
    let app: RunningApp | null = null;
    let explicitApp: RunningApp | null = null;
    let recoveringApp: RunningApp | null = null;
    try {
      // 场景 1a：元信息立即返回，测同一构建下的冷启动 TTFB 基线。
      metadataDelayMs = 0;
      controlApp = startStandalone(serverEntry, await getFreePort(), {
        YCT_UNMINED_MAP_BASE_URL: metadataBaseUrl,
        YCT_UNMINED_TILE_FORMAT: '',
        YCT_TILE_SAFE_HTTPS_STATIC_TEMPLATE: '',
      });
      const controlProbe = await waitForMapPage(controlApp.baseUrl);
      log(`冷进程首个 /map TTFB 基线 ${controlProbe.ttfbMs.toFixed(0)}ms（元信息立即返回）`);
      await stopStandalone(controlApp);
      controlApp = null;

      // 场景 1b：元信息延迟 2s，验证 register() 不被预热阻塞，且预热后输出 9 张唯一 preload。
      metadataDelayMs = 2000;
      app = startStandalone(serverEntry, await getFreePort(), {
        YCT_UNMINED_MAP_BASE_URL: metadataBaseUrl,
        YCT_UNMINED_TILE_FORMAT: '',
        YCT_TILE_SAFE_HTTPS_STATIC_TEMPLATE: '',
      });
      const firstProbe = await waitForMapPage(app.baseUrl);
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
        metadataRequests.some((url) => url.endsWith('unmined.map.properties.js')),
        '启动预热必须回源读取元信息（否则本检查无法验证缓存共享）',
      );

      // 元信息延迟 2s 会撞上 3s 超时（启动期事件循环繁忙），首次预热可能失败；
      // 这里同时验证 30 秒重试能把 9 张 preload 补回来。
      const warmed = await waitForPreloadCount(app.baseUrl, 9, 45_000);
      const warmPreloads = parseImagePreloads(warmed.probe.html);
      assert.equal(
        warmPreloads.tags.length,
        9,
        `preload 必须单一出口：期望 9 个 <link rel="preload" as="image">，实际 ${warmPreloads.tags.length} 个`,
      );
      assert.equal(warmPreloads.uniqueHrefs.length, 9, '9 张 preload 不允许重复 href');
      assert.ok(
        warmPreloads.hrefs.every((url) => url.endsWith('.webp')),
        'preload 扩展名必须跟随预热得到的 webp 格式',
      );
      assert.ok(
        readPreconnectOrigins(warmed.probe.html).includes(`http://127.0.0.1:${metadataPort}`),
        'SSR 必须输出瓦片源 preconnect',
      );

      const requestsBeforeMapRender = metadataRequests.length;
      await fetchMapHtml(app.baseUrl);
      assert.equal(
        metadataRequests.length,
        requestsBeforeMapRender,
        '/map 的 SSR 渲染不允许再回源元信息',
      );
      await stopStandalone(app);
      app = null;

      // 场景 2：显式格式，验证 React 自动提升后不会与手写 <link> 重复。
      metadataDelayMs = 0;
      const deadPort = await getFreePort();
      explicitApp = startStandalone(serverEntry, await getFreePort(), {
        YCT_UNMINED_MAP_BASE_URL: `http://127.0.0.1:${deadPort}/`,
        YCT_UNMINED_TILE_FORMAT: 'webp',
        YCT_TILE_SAFE_HTTPS_STATIC_TEMPLATE: '',
      });
      const explicitProbe = await waitForMapPage(explicitApp.baseUrl);
      const explicitPreloads = parseImagePreloads(explicitProbe.html);
      assert.equal(
        explicitPreloads.tags.length,
        9,
        `显式格式下 preload 标签应为 9 个，实际 ${explicitPreloads.tags.length} 个（重复说明提升与手写叠加）`,
      );
      assert.equal(explicitPreloads.uniqueHrefs.length, 9, '显式格式下唯一 href 必须为 9');
      await stopStandalone(explicitApp);
      explicitApp = null;

      // 场景 3：先 503，再恢复，验证 30 秒重试后自动回到 9 张 preload。
      metadataHealthy = false;
      metadataDelayMs = 0;
      const recoveringPort = await getFreePort();
      recoveringApp = startStandalone(serverEntry, recoveringPort, {
        YCT_UNMINED_MAP_BASE_URL: metadataBaseUrl,
        YCT_UNMINED_TILE_FORMAT: '',
        YCT_TILE_SAFE_HTTPS_STATIC_TEMPLATE: '',
      });
      const degraded = await waitForMapPage(recoveringApp.baseUrl);
      assert.equal(
        parseImagePreloads(degraded.html).uniqueHrefs.length,
        0,
        '元信息不可达时必须降级为 0 张 preload，避免 9 个 404',
      );
      assert.ok(
        readPreconnectOrigins(degraded.html).includes(`http://127.0.0.1:${metadataPort}`),
        '降级时仍必须输出 preconnect',
      );

      metadataHealthy = true;
      const recoveryStartedAt = Date.now();
      const recovered = await waitForPreloadCount(recoveringApp.baseUrl, 9, 45_000);
      const recoveryMs = Date.now() - recoveryStartedAt;
      log(`瓦片源恢复后 ${recoveryMs}ms 重新出现 9 张 preload`);
      assert.ok(
        recoveryMs >= 20_000 && recoveryMs <= 45_000,
        `30 秒重试窗口异常：恢复耗时 ${recoveryMs}ms`,
      );
      assert.equal(parseImagePreloads(recovered.probe.html).uniqueHrefs.length, 9);
    } finally {
      await stopStandalone(controlApp);
      await stopStandalone(app);
      await stopStandalone(explicitApp);
      await stopStandalone(recoveringApp);
      await closeServer(metadataServer);
    }
  },
);
