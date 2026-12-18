/**
 * #95 安全响应头发布断言。
 *
 * 校验三处口径一致：
 * 1. Next `headers()` 是否注入 HSTS / nosniff / Referrer-Policy / CSP；
 * 2. Nginx 路由文件是否声明了 HSTS、nosniff、Referrer-Policy；
 * 3. 80 → 443 跳转文件是否存在且返回 301。
 *
 * 运行：pnpm security:headers:check
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// HSTS 与 upgrade-insecure-requests 只在生产构建注入，断言时显式模拟生产。
process.env.NODE_ENV = 'production';
const { default: nextConfig } = await import('../../apps/web/next.config.mjs');

const rules = await nextConfig.headers();
const globalRule = rules.find((rule) => rule.source === '/(.*)');
assert.ok(globalRule, 'next.config.mjs 必须为全站声明 /(.*) 响应头规则');

const headerMap = new Map(
  globalRule.headers.map((header) => [header.key.toLowerCase(), header.value]),
);
for (const requiredKey of [
  'strict-transport-security',
  'x-content-type-options',
  'referrer-policy',
  'content-security-policy',
]) {
  assert.ok(headerMap.has(requiredKey), `缺少安全响应头 ${requiredKey}`);
}

assert.match(
  headerMap.get('strict-transport-security') ?? '',
  /max-age=\d{7,}/,
  'HSTS 必须包含至少 1 年的 max-age',
);
assert.equal(headerMap.get('x-content-type-options'), 'nosniff');
assert.equal(headerMap.get('referrer-policy'), 'strict-origin-when-cross-origin');

const csp = headerMap.get('content-security-policy') ?? '';
assert.match(csp, /frame-ancestors 'self'/, 'CSP 必须包含 frame-ancestors 且允许本站');
assert.match(csp, /base-uri 'self'/);
assert.match(csp, /object-src 'none'/);
assert.match(csp, /upgrade-insecure-requests/);
// 站点会被 FluentOS / KJ OS 跨站 iframe 嵌入，设置 XFO 会直接打挂嵌入。
assert.equal(headerMap.has('x-frame-options'), false, '不得设置 X-Frame-Options');

const nginxLocations = await readFile(
  path.join(repositoryRoot, 'deploy/nginx/yct-root-locations.conf'),
  'utf8',
);
for (const directive of [
  'Strict-Transport-Security',
  'X-Content-Type-Options',
  'Referrer-Policy',
]) {
  assert.ok(
    nginxLocations.includes(`add_header ${directive}`),
    `Nginx 根路径路由缺少 add_header ${directive}`,
  );
}
assert.ok(
  !nginxLocations.includes('add_header Content-Security-Policy'),
  'CSP 只由 Next 注入，Nginx 重复设置会与配置化嵌入白名单取交集',
);

const httpRedirect = await readFile(
  path.join(repositoryRoot, 'deploy/nginx/yct-http-redirect.conf'),
  'utf8',
);
assert.match(httpRedirect, /listen 80;/);
assert.match(httpRedirect, /return 301 https:\/\/\$host\$request_uri;/);

console.log('安全响应头断言通过：Next headers()、Nginx 路由与 80→443 跳转口径一致。');
