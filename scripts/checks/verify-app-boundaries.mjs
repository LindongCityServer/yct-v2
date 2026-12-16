import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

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
});

test('根布局不再整站 force-dynamic', async () => {
  const layout = await read('app/layout.tsx');
  assert.doesNotMatch(layout, /export const dynamic = 'force-dynamic'/);
});
