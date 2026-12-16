import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');
const nextBinCandidates = [
  join(webRoot, 'node_modules', 'next', 'dist', 'bin', 'next'),
  join(webRoot, '..', '..', 'node_modules', 'next', 'dist', 'bin', 'next'),
];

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

async function startServer(port, extraEnv = {}) {
  const nextBin = await resolveNextBin();
  const child = spawn(process.execPath, [nextBin, 'start', '-p', String(port)], {
    cwd: webRoot,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });

  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForServer(url);
  } catch (error) {
    child.kill('SIGTERM');
    throw new Error(`${error.message}\n${output.slice(-2000)}`);
  }

  return {
    url,
    stop: () => child.kill('SIGTERM'),
  };
}

test('生产构建存在（状态码回归依赖 next start）', async () => {
  await readFile(join(webRoot, '.next', 'BUILD_ID'), 'utf8');
});

test('404/500 状态码与缓存头回归', async (t) => {
  const server = await startServer(3411);
  t.after(() => server.stop());

  const notFoundCases = [
    '/map/lines/__yct_status_missing_line__',
    '/operations/__yct_status_missing_operation__',
  ];
  for (const pathname of notFoundCases) {
    const response = await fetch(`${server.url}${pathname}`, { redirect: 'manual' });
    assert.equal(response.status, 404, `${pathname} 期望 404，实际 ${response.status}`);
  }

  // HEAD 与 GET 必须共享同一份缓存语义；失败响应必须是 no-store。
  const getResponse = await fetch(`${server.url}/api/map/markers`);
  const headResponse = await fetch(`${server.url}/api/map/markers`, { method: 'HEAD' });
  const getCacheControl = getResponse.headers.get('cache-control') ?? '';
  const headCacheControl = headResponse.headers.get('cache-control') ?? '';
  assert.equal(
    headCacheControl,
    getCacheControl,
    `HEAD 与 GET 的 Cache-Control 不一致：${headCacheControl} vs ${getCacheControl}`,
  );
  assert.ok(
    /public|no-store/.test(getCacheControl),
    `/api/map/markers 缺少明确的 Cache-Control：${getCacheControl}`,
  );
  if (getResponse.status >= 500) {
    assert.match(
      getCacheControl,
      /no-store/,
      `失败响应必须 no-store，实际 ${getResponse.status} ${getCacheControl}`,
    );
  }

  // 用非法站点地址触发服务端渲染异常，确认错误页不再被根级 loading 降级为 200。
  const brokenServer = await startServer(3412, { YCT_PUBLIC_SITE_URL: 'not a url' });
  t.after(() => brokenServer.stop());
  const errorResponse = await fetch(`${brokenServer.url}/offline`, { redirect: 'manual' });
  assert.notEqual(errorResponse.status, 200, '服务端渲染异常不应返回 200');
  assert.ok(
    errorResponse.status >= 500,
    `服务端渲染异常期望 5xx，实际 ${errorResponse.status}`,
  );
});
