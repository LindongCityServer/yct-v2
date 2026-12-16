import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');

async function read(relativePath) {
  return readFile(join(webRoot, relativePath), 'utf8');
}

test('后台布局在服务端完成鉴权，未登录不渲染后台内容', async () => {
  const layout = await read('app/admin/layout.tsx');
  assert.match(layout, /readAdminAccessState\(\)/);
  assert.match(layout, /access !== 'authenticated'/);
  assert.match(layout, /<AdminLoginRequired \/>/);
  assert.doesNotMatch(layout, /AdminLoginRequiredGuard/);
  await assert.rejects(stat(join(webRoot, 'components/admin-login-required-guard.tsx')));
});

test('主题偏好由 cookie 带到服务端首屏', async () => {
  const layout = await read('app/layout.tsx');
  assert.match(layout, /themePreferenceCookieName/);
  assert.match(layout, /data-color-scheme=\{themeMode\}/);
  assert.match(layout, /themePreferenceBootstrapScript/);

  const bridge = await read('components/preference-bridge.tsx');
  assert.match(bridge, /writeThemePreferenceCookie\(mode\)/);
});

test('登录引导不再使用延时跳转', async () => {
  const bridge = await read('components/login-required-bridge.tsx');
  assert.match(bridge, /window\.location\.replace\(/);
  assert.doesNotMatch(bridge, /setTimeout\(/);
});
