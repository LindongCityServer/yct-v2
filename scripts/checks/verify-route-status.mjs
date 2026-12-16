import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');
const standaloneRoot = join(webRoot, '.next', 'standalone', 'apps', 'web');
const nextBinCandidates = [
  join(webRoot, 'node_modules', 'next', 'dist', 'bin', 'next'),
  join(webRoot, '..', '..', 'node_modules', 'next', 'dist', 'bin', 'next'),
];
// 默认构建不带 basePath；用 NEXT_PUBLIC_YCT_BASE_PATH 构建后可用该变量复跑同一套断言。
const basePath = normalizeBasePath(process.env.YCT_STATUS_CHECK_BASE_PATH ?? '');

function normalizeBasePath(value) {
  const trimmed = value.trim().replace(/\/+$/g, '');
  if (!trimmed || trimmed === '/') {
    return '';
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function withBasePath(pathname) {
  return basePath ? `${basePath}${pathname === '/' ? '/' : pathname}` : pathname;
}

async function resolveNextBin() {
  for (const candidate of nextBinCandidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // 继续找下一个候选路径。
    }
  }
  throw new Error('找不到 next 可执行文件，请先 pnpm install');
}

async function waitForServer(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/offline`, { redirect: 'manual' });
      if (response.status > 0) {
        return;
      }
    } catch {
      // 服务器还没起来。
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`服务器在 ${timeoutMs}ms 内未就绪：${url}`);
}

function collectServer(port, child) {
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });

  return {
    url: `http://127.0.0.1:${port}`,
    output: () => output,
    stop: () => child.kill('SIGTERM'),
  };
}

async function startServer(port, extraEnv = {}) {
  const nextBin = await resolveNextBin();
  const child = spawn(process.execPath, [nextBin, 'start', '-p', String(port)], {
    cwd: webRoot,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const server = collectServer(port, child);

  try {
    await waitForServer(server.url);
  } catch (error) {
    child.kill('SIGTERM');
    throw new Error(`${error.message}\n${server.output().slice(-2000)}`);
  }

  return server;
}

/**
 * 按部署包实际的启动方式拉起 standalone 产物。
 * 与 next start 的区别在于入口是 `.next/standalone/apps/web/server.js`，
 * 依赖、工作目录与 PORT/HOSTNAME 解析都和线上包一致。
 * 静态资源目录不参与状态码与响应头断言，这里不做拷贝。
 */
async function startStandalone(port, extraEnv = {}) {
  const serverEntry = join(standaloneRoot, 'server.js');
  await access(serverEntry);
  const child = spawn(process.execPath, [serverEntry], {
    cwd: standaloneRoot,
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: '1',
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const server = collectServer(port, child);

  try {
    await waitForServer(server.url);
  } catch (error) {
    child.kill('SIGTERM');
    throw new Error(`${error.message}\n${server.output().slice(-2000)}`);
  }

  return server;
}

async function assertStatusContract(server) {
  const notFoundCases = [
    '/map/lines/__yct_status_missing_line__',
    '/operations/__yct_status_missing_operation__',
  ];
  for (const pathname of notFoundCases) {
    const response = await fetch(`${server.url}${withBasePath(pathname)}`, { redirect: 'manual' });
    assert.equal(response.status, 404, `${pathname} 期望 404，实际 ${response.status}`);
  }

  // 失败分支：上游不可用时必须是 5xx + no-store，且 HEAD 与 GET 同语义。
  const failureGet = await fetch(`${server.url}${withBasePath('/api/map/markers')}`);
  const failureHead = await fetch(`${server.url}${withBasePath('/api/map/markers')}`, {
    method: 'HEAD',
  });
  const failureGetCacheControl = failureGet.headers.get('cache-control') ?? '';
  const failureHeadCacheControl = failureHead.headers.get('cache-control') ?? '';
  assert.equal(
    failureHeadCacheControl,
    failureGetCacheControl,
    `HEAD 与 GET 的 Cache-Control 不一致：${failureHeadCacheControl} vs ${failureGetCacheControl}`,
  );
  assert.ok(
    /public|no-store/.test(failureGetCacheControl),
    `/api/map/markers 缺少明确的 Cache-Control：${failureGetCacheControl}`,
  );
  if (failureGet.status >= 500) {
    assert.match(
      failureGetCacheControl,
      /no-store/,
      `失败响应必须 no-store，实际 ${failureGet.status} ${failureGetCacheControl}`,
    );
  }

  // 成功分支：可缓存接口必须给出 public 缓存策略，不能被代理层统一覆盖成 no-store。
  const successGet = await fetch(`${server.url}${withBasePath('/api/travel/schedules')}`);
  const successHead = await fetch(`${server.url}${withBasePath('/api/travel/schedules')}`, {
    method: 'HEAD',
  });
  assert.equal(
    successGet.status,
    200,
    `班次查询在空数据源下应返回 200，实际 ${successGet.status}`,
  );
  const successCacheControl = successGet.headers.get('cache-control') ?? '';
  const successHeadCacheControl = successHead.headers.get('cache-control') ?? '';
  assert.match(
    successCacheControl,
    /public,\s*max-age=\d+,\s*s-maxage=\d+,\s*stale-while-revalidate=\d+/,
    `成功响应缺少 public/max-age/s-maxage 缓存策略：${successCacheControl}`,
  );
  assert.equal(
    successHeadCacheControl,
    successCacheControl,
    `HEAD 与 GET 的成功响应缓存策略不一致：${successHeadCacheControl} vs ${successCacheControl}`,
  );
}

for (const [label, start, basePort] of [
  ['next start', startServer, 3411],
  ['standalone', startStandalone, 3421],
]) {
  test(`404/500 状态码与缓存头回归（${label}）`, async (t) => {
    const server = await start(basePort);
    t.after(() => server.stop());
    await assertStatusContract(server);

    // 用非法站点地址触发服务端渲染异常，确认错误页不再被根级 loading 降级为 200。
    const brokenServer = await start(basePort + 1, { YCT_PUBLIC_SITE_URL: 'not a url' });
    t.after(() => brokenServer.stop());
    const errorResponse = await fetch(`${brokenServer.url}${withBasePath('/offline')}`, {
      redirect: 'manual',
    });
    assert.notEqual(errorResponse.status, 200, '服务端渲染异常不应返回 200');
    assert.ok(
      errorResponse.status >= 500,
      `服务端渲染异常期望 5xx，实际 ${errorResponse.status}`,
    );
  });
}

test('生产构建存在（状态码回归依赖构建产物）', async () => {
  await readFile(join(webRoot, '.next', 'BUILD_ID'), 'utf8');
});
