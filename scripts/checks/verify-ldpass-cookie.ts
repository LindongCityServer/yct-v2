/**
 * #76 B1：生产临东通会话 Cookie 属性核验。
 *
 * yct 的敏感操作复核依赖浏览器把 `ldpass_session` 带到本站。
 * 上线前必须确认 ldpass 生产环境确实下发了父域 Cookie：
 *
 *   AUTH_COOKIE_DOMAIN=.shangxiaoguan.top
 *   AUTH_COOKIE_SECURE=true（HTTPS）
 *
 * 用法（把浏览器 DevTools 里登录响应的 Set-Cookie 原样粘贴进来）：
 *   pnpm exec tsx scripts/checks/verify-ldpass-cookie.ts 'ldpass_session=...; Domain=.shangxiaoguan.top; Path=/; Secure; HttpOnly; SameSite=Lax'
 *
 * 只想检查线上实际值而不提供样例时，按 docs/DEPLOYMENT.md 的「上线前实测项」操作。
 */
import process from 'node:process';

const sample = process.argv[2] ?? process.env.YCT_LDPASS_SET_COOKIE_SAMPLE ?? '';
const expectedDomain = (
  process.env.YCT_LDPASS_EXPECTED_COOKIE_DOMAIN ?? '.shangxiaoguan.top'
).trim();

if (!sample.trim()) {
  console.error(
    [
      '未提供 Set-Cookie 样例。',
      '请先登录一次 ldpass，在 DevTools → Network 中复制包含 ldpass_session 的 Set-Cookie，',
      "然后执行：pnpm exec tsx scripts/checks/verify-ldpass-cookie.ts '<Set-Cookie>'",
    ].join('\n'),
  );
  process.exit(2);
}

if (!/ldpass_session=/u.test(sample)) {
  console.error('样例里没有 ldpass_session，无法核验。');
  process.exit(1);
}

const attributes = new Map<string, string>();
for (const part of sample.split(';').slice(1)) {
  const [rawKey, ...rest] = part.split('=');
  attributes.set(rawKey.trim().toLowerCase(), rest.join('=').trim());
}

const problems: string[] = [];
const domain = attributes.get('domain') ?? '(未设置，host-only)';
if (normalizeDomain(domain) !== normalizeDomain(expectedDomain)) {
  problems.push(
    `Domain=${domain}，期望 ${expectedDomain}。ldpass 生产需要设置 AUTH_COOKIE_DOMAIN=${expectedDomain}，否则本站读不到该 Cookie。`,
  );
}

const cookiePath = attributes.get('path') ?? '(未设置，默认当前路径)';
if (cookiePath !== '/') {
  problems.push(`Path=${cookiePath}，期望 /。`);
}

if (!attributes.has('secure')) {
  problems.push('缺少 Secure；HTTPS 生产环境必须设置 AUTH_COOKIE_SECURE=true。');
}

const sameSite = attributes.get('samesite');
if (!sameSite) {
  problems.push('缺少 SameSite；普通网页端应为 Lax，跨站 iframe 需 None（同时必须 Secure）。');
} else if (!['lax', 'none', 'strict'].includes(sameSite.toLowerCase())) {
  problems.push(`SameSite=${sameSite} 无法识别。`);
}

console.log(
  JSON.stringify(
    {
      domain,
      path: cookiePath,
      secure: attributes.has('secure'),
      httpOnly: attributes.has('httponly'),
      sameSite: sameSite ?? null,
      expectedDomain,
    },
    null,
    2,
  ),
);

if (problems.length > 0) {
  console.error('\nCookie 前置未满足：');
  for (const problem of problems) {
    console.error(`- ${problem}`);
  }
  console.error(
    '\n可恢复路径：修好 ldpass Cookie 配置后用户重新登录即可；在此之前敏感写会返回可恢复的 401，本地会话不会被吊销。',
  );
  process.exit(1);
}

console.log('\nCookie 前置满足，yct 可以读取 ldpass_session 并执行敏感操作复核。');

function normalizeDomain(value: string): string {
  return value.trim().toLowerCase().replace(/^\./u, '');
}
