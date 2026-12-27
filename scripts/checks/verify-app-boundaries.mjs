import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');

async function read(relativePath) {
  return readFile(join(webRoot, relativePath), 'utf8');
}

async function exists(relativePath) {
  try {
    await stat(join(webRoot, relativePath));
    return true;
  } catch {
    return false;
  }
}

test('App Router 错误边界文件齐备，且根级 loading 不降级状态码', async () => {
  for (const file of ['error.tsx', 'global-error.tsx', 'not-found.tsx']) {
    const source = await read(join('app', file));
    assert.match(source, /export default function/, `${file} 缺少默认导出`);
  }

  // 根级 loading.tsx 会让首屏先输出 200 流，之后 notFound()/异常无法再改状态码；
  // 404/500 回归要求它保持不存在（加载态改由页面/分组级承担）。
  assert.equal(
    await exists(join('app', 'loading.tsx')),
    false,
    '根级 app/loading.tsx 会让 404/500 首屏返回 200，请勿添加',
  );
});

test('error.tsx 提供重试入口，global-error 自带 html/body', async () => {
  const appError = await read('app/error.tsx');
  assert.match(appError, /^'use client';/);
  assert.match(appError, /reset\(\)/);
  assert.match(appError, /role="alert"/);

  const globalError = await read('app/global-error.tsx');
  assert.match(globalError, /^'use client';/);
  assert.match(globalError, /<html[\s>]/);
  assert.match(globalError, /<body[\s>]/);
});

test('错误页返回首页按 basePath 生成，不写死根路径', async () => {
  for (const file of ['app/not-found.tsx', 'app/error.tsx', 'app/global-error.tsx']) {
    const source = await read(file);
    assert.match(source, /appPath\('\/'\)/, `${file} 的首页链接应使用 appPath('/')`);
    assert.doesNotMatch(source, /(?:href|backHref)="\/"/, `${file} 仍写死根路径 /`);
  }

  // 真正跑一次 appPath：确认 basePath 构建下首页链接落到 /yct/，而不是写死的 /。
  const repoRoot = join(webRoot, '..', '..');
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      '--experimental-strip-types',
      '-e',
      [
        "import('./apps/web/lib/app-paths.ts').then((module) => {",
        "  process.stdout.write(JSON.stringify([module.appPath('/'), module.appPath('/map')]));",
        '});',
      ].join('\n'),
    ],
    { cwd: repoRoot, env: { ...process.env, NEXT_PUBLIC_YCT_BASE_PATH: '/yct' } },
  );
  assert.deepEqual(JSON.parse(stdout), ['/yct/', '/yct/map']);
});

test('公开只读接口从代理层 no-store 中豁免并自行声明缓存', async () => {
  const proxy = await read('proxy.ts');
  const cacheablePaths = ['/api/map/markers', '/api/map/poi-categories', '/api/travel/schedules'];

  for (const pathname of cacheablePaths) {
    assert.ok(proxy.includes(`'${pathname}'`), `proxy 未登记可缓存路径 ${pathname}`);
  }

  // HEAD 必须与 GET 一致：Next 直接用 GET 处理 HEAD，缓存语义不能一半 public 一半 no-store。
  assert.match(proxy, /request\.method !== 'GET' && request\.method !== 'HEAD'/);

  const routes = {
    'app/api/map/markers/route.ts': { public: 2, noStore: 1 },
    'app/api/map/poi-categories/route.ts': { public: 1, noStore: 1 },
    'app/api/travel/schedules/route.ts': { public: 1, noStore: 1 },
  };
  for (const [file, expected] of Object.entries(routes)) {
    const source = await read(file);
    const publicCalls = source.match(/markResponsePubliclyCacheable\(/g) ?? [];
    const noStoreCalls = source.match(/markResponseNoStore\(/g) ?? [];
    assert.equal(publicCalls.length, expected.public, `${file} 的成功响应缓存声明数量不符`);
    assert.equal(noStoreCalls.length, expected.noStore, `${file} 缺少失败响应的 no-store 声明`);
  }

  // 成功响应必须同时给出 max-age 与 s-maxage，CDN 才不会退回默认缓存策略。
  const httpCache = await read('lib/http-cache.ts');
  assert.match(
    httpCache,
    /public, max-age=\$\{maxAgeSeconds\}, s-maxage=\$\{maxAgeSeconds\}/,
    '公开缓存头缺少 s-maxage',
  );
});

test('根布局不再整站 force-dynamic', async () => {
  const layout = await read('app/layout.tsx');
  assert.doesNotMatch(layout, /export const dynamic = 'force-dynamic'/);
});
