import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');

async function read(relativePath) {
  return readFile(join(webRoot, relativePath), 'utf8');
}

test('匿名请求语言偏好返回默认值而不是 401', async () => {
  const route = await read('app/api/account/locale-preference/route.ts');
  assert.match(route, /user\.response\.status === 401/);
  assert.match(route, /createDefaultLocalePreference\(/);
  // 默认值分支必须在返回原始 401 响应之前。
  assert.ok(
    route.indexOf('createDefaultLocalePreference(') < route.indexOf('return user.response;'),
    '匿名默认值分支应位于 401 返回之前',
  );

  // 匿名默认值不能覆盖访客本地语言偏好。
  const client = await read('lib/client-locale-preference.ts');
  assert.match(client, /anonymous !== true/);
});

test('物料草稿读取遇到 401 会统一弹出登录引导', async () => {
  const panel = await read('components/material-studio-panel.tsx');
  assert.match(
    panel,
    /fetch\(appPath\('\/api\/materials\/drafts'\), \{ cache: 'no-store' \}\)[\s\S]{0,200}publishLoginRequiredForResponse\(response\)/,
  );
});

test('导视画布舞台不再把 390px 视口撑出横向滚动', async () => {
  const styles = await read('app/styles/50-materials.css');
  assert.match(styles, /\.metro-wayfinding-canvas-stage \{[^}]*max-width: 100%;/);
  assert.match(styles, /\.metro-wayfinding-canvas-stage \{[^}]*min-width: 0;/);
});
