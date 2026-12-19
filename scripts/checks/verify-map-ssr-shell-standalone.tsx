/**
 * 针对构建产物的 `/map` SSR 集成检查（#152 / #169）。
 *
 * 为什么必须跑构建产物：standalone 会把 `instrumentation` 与页面拆成不同的模块实例，
 * 模块级缓存不共享，单元测试无法复现。本检查会：
 * 1. 构建 `@yct/web` 的 standalone 产物；
 * 2. 用本地假瓦片站提供 `unmined.map.properties.js`（imageFormat=webp），不配置显式格式；
 * 3. 启动 standalone，请求 `/map`，断言 SSR HTML 里有 9 张 preload，且 SSR 期间元信息回源次数不增加；
 * 4. 再用不可达的元信息站点启动一次，断言降级为 0 张 preload + preconnect。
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

async function waitForMapPage(baseUrl: string, timeoutMs = 60_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/map`, { redirect: 'manual' });
      if (response.status === 200) {
        return await response.text();
      }
      lastError = new Error(`/map 返回 ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`等待 ${baseUrl}/map 超时：${String(lastError)}`);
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

function countPreloads(html: string): string[] {
  return [...html.matchAll(/<link[^>]+rel="preload"[^>]+as="image"[^>]+href="([^"]+)"/g)].map(
    (match) => match[1] ?? '',
  );
}

function readPreconnectOrigins(html: string): string[] {
  return [...html.matchAll(/<link[^>]+rel="preconnect"[^>]+href="([^"]+)"/g)].map(
    (match) => match[1] ?? '',
  );
}

test(
  'standalone /map：预热缓存跨实例共享、输出 9 张 preload 且 SSR 零出网',
  { timeout: 600_000 },
  async () => {
    runWebBuild();
    prepareStandaloneAssets();
    const serverEntry = findStandaloneServerEntry();
    assert.ok(readFileSync(serverEntry, 'utf8').length > 0, 'standalone 入口必须存在且非空');

    const metadataRequests: string[] = [];
    const metadataServer = createServer((request, response) => {
      metadataRequests.push(request.url ?? '');
      if (request.url?.endsWith('unmined.map.properties.js')) {
        response.writeHead(200, { 'content-type': 'application/javascript' });
        response.end('minZoom: -7\nmaxZoom: 3\nimageFormat: "webp"');
        return;
      }
      response.writeHead(404);
      response.end();
    });
    const metadataPort = await listen(metadataServer);

    let app: RunningApp | null = null;
    let deadApp: RunningApp | null = null;
    try {
      const appPort = await getFreePort();
      app = startStandalone(serverEntry, appPort, {
        YCT_UNMINED_MAP_BASE_URL: `http://127.0.0.1:${metadataPort}/`,
        YCT_UNMINED_TILE_FORMAT: '',
        YCT_TILE_SAFE_HTTPS_STATIC_TEMPLATE: '',
      });
      const html = await waitForMapPage(app.baseUrl);

      assert.ok(html.includes('map-stage-skeleton'), 'SSR HTML 必须包含地图骨架');
      assert.ok(
        metadataRequests.some((url) => url.endsWith('unmined.map.properties.js')),
        '启动预热必须回源读取元信息（否则本检查无法验证缓存共享）',
      );

      const requestsBeforeMapRender = metadataRequests.length;
      const renderedHtml = await (await fetch(`${app.baseUrl}/map`)).text();
      assert.equal(
        metadataRequests.length,
        requestsBeforeMapRender,
        '/map 的 SSR 渲染不允许再回源元信息',
      );
      assert.ok(renderedHtml.includes('map-stage-skeleton'));

      const preloadUrls = countPreloads(renderedHtml);
      assert.equal(
        preloadUrls.length,
        9,
        `格式已由预热确定为 webp，SSR 必须输出 9 张 preload，实际 ${preloadUrls.length} 张；` +
          '若为 0 张通常说明 instrumentation 与页面读到了不同的模块缓存',
      );
      assert.equal(new Set(preloadUrls).size, 9, '9 张 preload 不允许重复');
      assert.ok(
        preloadUrls.every((url) => url.endsWith('.webp')),
        'preload 扩展名必须跟随预热得到的 webp 格式',
      );
      const preconnects = readPreconnectOrigins(renderedHtml);
      assert.ok(
        preconnects.includes(`http://127.0.0.1:${metadataPort}`),
        'SSR 必须输出瓦片源 preconnect',
      );

      await stopStandalone(app);
      app = null;

      const deadPort = await getFreePort();
      const deadAppPort = await getFreePort();
      deadApp = startStandalone(serverEntry, deadAppPort, {
        YCT_UNMINED_MAP_BASE_URL: `http://127.0.0.1:${deadPort}/`,
        YCT_UNMINED_TILE_FORMAT: '',
        YCT_TILE_SAFE_HTTPS_STATIC_TEMPLATE: '',
      });
      const degradedHtml = await waitForMapPage(deadApp.baseUrl);
      assert.equal(
        countPreloads(degradedHtml).length,
        0,
        '元信息不可达时必须降级为 0 张 preload，避免 9 个 404',
      );
      assert.ok(
        readPreconnectOrigins(degradedHtml).includes(`http://127.0.0.1:${deadPort}`),
        '降级时仍必须输出 preconnect',
      );
      assert.ok(degradedHtml.includes('map-stage-skeleton'), '降级时骨架仍要输出');
    } finally {
      await stopStandalone(app);
      await stopStandalone(deadApp);
      await closeServer(metadataServer);
    }
  },
);
