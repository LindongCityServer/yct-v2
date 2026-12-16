import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');

async function read(relativePath) {
  return readFile(join(webRoot, relativePath), 'utf8');
}

test('App Router 约定边界文件齐备', async () => {
  for (const file of ['error.tsx', 'global-error.tsx', 'not-found.tsx', 'loading.tsx']) {
    const source = await read(join('app', file));
    assert.match(source, /export default function/, `${file} 缺少默认导出`);
  }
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

  const routes = {
    'app/api/map/markers/route.ts': 2,
    'app/api/map/poi-categories/route.ts': 1,
    'app/api/travel/schedules/route.ts': 1,
  };
  for (const [file, expected] of Object.entries(routes)) {
    const source = await read(file);
    const calls = source.match(/markResponsePubliclyCacheable\(/g) ?? [];
    assert.equal(calls.length, expected, `${file} 的缓存声明数量不符`);
  }
});

test('根布局不再整站 force-dynamic', async () => {
  const layout = await read('app/layout.tsx');
  assert.doesNotMatch(layout, /export const dynamic = 'force-dynamic'/);
});
