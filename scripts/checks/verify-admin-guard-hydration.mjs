import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { yctSessionCookieName } from '../../apps/web/lib/yct-session';

const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');

async function read(relativePath) {
  return readFile(join(webRoot, relativePath), 'utf8');
}

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

test('后台布局在服务端完成鉴权，未通过不渲染后台内容', async () => {
  const layout = await read('app/admin/layout.tsx');
  assert.match(layout, /readAdminAccessState\(\)/);
  assert.match(layout, /access !== 'authenticated'/);
  assert.match(layout, /<AdminAccessFallback state=\{access\} \/>/);
  assert.doesNotMatch(layout, /AdminLoginRequiredGuard/);
  assert.doesNotMatch(layout, /AdminLoginRequired\b/);
  await assert.rejects(stat(join(webRoot, 'components/admin-login-required-guard.tsx')));
  await assert.rejects(stat(join(webRoot, 'components/admin-login-required.tsx')));
});

test('服务端守卫同时校验管理员成员身份，而不是只看登录', async () => {
  const access = await read('lib/admin-access.ts');
  assert.match(access, /resolveYctAdminMembershipForLdpassUser\(session\.user\)/);
  assert.match(access, /'forbidden'/);
  assert.match(access, /'unavailable'/);
  assert.doesNotMatch(access, /catch \{\s*return 'anonymous';\s*\}/);
});

test('会话存储损坏与“无会话”区分开', async () => {
  const store = await read('lib/yct-server-session-store.ts');
  assert.match(store, /export async function readYctServerSessionState/);
  assert.match(store, /status: 'corrupted'/);
  assert.match(store, /status: 'unavailable'/);
  // 普通读取失败要降级，不能把 /account 打成 500。
  assert.match(store, /catch \{\s*\/\/[^]*?return undefined;\s*\}/);

  const access = await read('lib/admin-access.ts');
  assert.match(access, /lookup\.status === 'corrupted' \|\| lookup\.status === 'unavailable'/);
  assert.match(access, /return 'unavailable'/);
});

test('会话存储写盘是原子的，主题 cookie 在 https 下带 Secure', async () => {
  const store = await read('lib/yct-server-session-store.ts');
  assert.match(store, /rename\(tempPath, storePath\)/);
  assert.match(store, /\.tmp`/);
  // 会话文件含凭证，写盘后权限必须是 0600。
  assert.match(store, /mode: 0o600/);
  assert.match(store, /chmod\(storePath, 0o600\)/);

  const cookie = await read('lib/theme-preference-cookie.ts');
  assert.match(cookie, /samesite=lax\$\{secure\}/);
  assert.match(cookie, /location\.protocol==='https:'\?';secure':''/);
});

test('会话文件权限保持 0600', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'yct-session-mode-'));
  const storePath = join(directory, 'sessions.json');
  const previousStorePath = process.env.YCT_SESSION_STORE_PATH;
  process.env.YCT_SESSION_STORE_PATH = storePath;
  t.after(async () => {
    if (previousStorePath === undefined) {
      delete process.env.YCT_SESSION_STORE_PATH;
    } else {
      process.env.YCT_SESSION_STORE_PATH = previousStorePath;
    }
    await rm(directory, { force: true, recursive: true }).catch(() => undefined);
  });

  const { createYctServerSession } = await import('../../apps/web/lib/yct-server-session-store.ts');
  await createYctServerSession({
    ldpassSession: { authenticated: true, user: { id: 'mode-probe', username: 'probe' } },
    snapshot: {},
  });

  const mode = (await stat(storePath)).mode & 0o777;
  assert.equal(mode.toString(8), '600', `会话文件权限为 ${mode.toString(8)}，应为 600`);
});

test('主题偏好在 cookie 与 localStorage 之间双向收敛', async () => {
  const layout = await read('app/layout.tsx');
  assert.match(layout, /themePreferenceCookieName/);
  assert.match(layout, /data-color-scheme=\{themeMode\}/);
  assert.match(layout, /themePreferenceBootstrapScript/);

  const cookie = await read('lib/theme-preference-cookie.ts');
  assert.match(cookie, /export function readThemePreferenceCookie/);
  assert.match(cookie, /export function writeThemePreferenceCookie/);

  const bridge = await read('components/preference-bridge.tsx');
  assert.match(bridge, /writeThemePreferenceCookie\(mode\)/);
  // localStorage 丢失时必须回退 cookie，否则水合后主题会被重置成 system。
  assert.match(bridge, /return readThemePreferenceCookie\(\) \?\? 'system';/);
});

test('登录引导不再使用延时跳转', async () => {
  const bridge = await read('components/login-required-bridge.tsx');
  assert.match(bridge, /window\.location\.replace\(/);
  assert.doesNotMatch(bridge, /setTimeout\(/);
});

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
  const candidates = [
    join(webRoot, 'node_modules', 'next', 'dist', 'bin', 'next'),
    join(webRoot, '..', '..', 'node_modules', 'next', 'dist', 'bin', 'next'),
  ];
  let nextBin;
  for (const candidate of candidates) {
    if (await pathExists(candidate)) {
      nextBin = candidate;
      break;
    }
  }
  assert.ok(nextBin, '找不到 next 可执行文件，请先 pnpm install');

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

  return { url, stop: () => child.kill('SIGTERM') };
}

test('RSC 请求未登录时也只下发后台兜底，不下发页面树', async (t) => {
  if (!(await pathExists(join(webRoot, '.next', 'BUILD_ID')))) {
    const message = '缺少 .next 构建产物，先运行 pnpm --filter @yct/web build';
    if (process.env.CI === 'true') {
      assert.fail(message);
    }
    t.skip(message);
    return;
  }

  const server = await startServer(3459);
  t.after(() => server.stop());

  const response = await fetch(`${server.url}/admin/operations`, {
    headers: { RSC: '1' },
    redirect: 'manual',
  });
  assert.equal(response.status, 200, `RSC 请求期望 200，实际 ${response.status}`);
  const payload = await response.text();

  // 布局在服务端判定的结果直接出现在 flight 数据里。
  assert.match(
    payload,
    /"state":"anonymous"/,
    'RSC 载荷没有体现服务端的未登录判定，后台守卫可能只在客户端生效',
  );
  // 页面组件如果仍被渲染，它的客户端组件引用会进入 flight 数据。
  assert.doesNotMatch(
    payload,
    /"AdminOperationsPanel"/,
    'RSC 载荷仍然包含后台页面树，布局与页面守卫没有阻止页面下发',
  );
});

const probeSessionId = 'yct-admin-guard-probe';

async function createSessionStore(t, sessions) {
  const directory = await mkdtemp(join(tmpdir(), 'yct-admin-guard-'));
  const storePath = join(directory, 'sessions.json');
  await writeFile(storePath, JSON.stringify({ version: 1, sessions }, null, 2), 'utf8');
  t.after(() => rm(directory, { force: true, recursive: true }));
  return storePath;
}

function buildProbeSession() {
  const now = new Date();
  return {
    id: probeSessionId,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
    ldpassSession: {
      authenticated: true,
      user: {
        id: 'probe-normal-user',
        username: 'probe',
        serverAccountVerified: false,
      },
    },
    snapshot: {},
  };
}

test('已登录但非管理员：服务端返回 forbidden，不放行后台框架', async (t) => {
  if (!(await pathExists(join(webRoot, '.next', 'BUILD_ID')))) {
    const message = '缺少 .next 构建产物，先运行 pnpm --filter @yct/web build';
    if (process.env.CI === 'true') {
      assert.fail(message);
    }
    t.skip(message);
    return;
  }

  const storePath = await createSessionStore(t, [buildProbeSession()]);
  const server = await startServer(3461, { YCT_SESSION_STORE_PATH: storePath });
  t.after(() => server.stop());

  const response = await fetch(`${server.url}/admin/operations`, {
    headers: { Cookie: `${yctSessionCookieName}=${probeSessionId}`, RSC: '1' },
    redirect: 'manual',
  });
  assert.equal(response.status, 200, `后台页面期望 200，实际 ${response.status}`);
  const payload = await response.text();
  assert.match(payload, /"state":"forbidden"/, '普通账号未被判定为 forbidden');
  assert.doesNotMatch(payload, /"AdminOperationsPanel"/, '非管理员仍拿到了后台页面树');
});

test('会话存储损坏返回 unavailable，而不是当成未登录', async (t) => {
  if (!(await pathExists(join(webRoot, '.next', 'BUILD_ID')))) {
    const message = '缺少 .next 构建产物，先运行 pnpm --filter @yct/web build';
    if (process.env.CI === 'true') {
      assert.fail(message);
    }
    t.skip(message);
    return;
  }

  const directory = await mkdtemp(join(tmpdir(), 'yct-admin-corrupt-'));
  const storePath = join(directory, 'sessions.json');
  await writeFile(storePath, '{ this is not json', 'utf8');
  t.after(() => rm(directory, { force: true, recursive: true }));

  const server = await startServer(3462, { YCT_SESSION_STORE_PATH: storePath });
  t.after(() => server.stop());

  const response = await fetch(`${server.url}/admin/operations`, {
    headers: { Cookie: `${yctSessionCookieName}=${probeSessionId}`, RSC: '1' },
    redirect: 'manual',
  });
  assert.equal(response.status, 200, `后台页面期望 200，实际 ${response.status}`);
  const payload = await response.text();
  assert.match(payload, /"state":"unavailable"/, '会话存储损坏没有被识别为 unavailable');
  assert.doesNotMatch(payload, /"state":"anonymous"/, '会话存储损坏被误判成未登录');
});

test('会话存储 IO 错误不让 /account 500，后台降级为 unavailable', async (t) => {
  if (!(await pathExists(join(webRoot, '.next', 'BUILD_ID')))) {
    const message = '缺少 .next 构建产物，先运行 pnpm --filter @yct/web build';
    if (process.env.CI === 'true') {
      assert.fail(message);
    }
    t.skip(message);
    return;
  }

  // 用目录当存储路径：readFile 返回 EISDIR（非 ENOENT 的 IO 错误）。
  const directory = await mkdtemp(join(tmpdir(), 'yct-admin-ioerror-'));
  const storePath = join(directory, 'sessions.json');
  await mkdir(storePath);
  t.after(() => rm(directory, { force: true, recursive: true }));

  const server = await startServer(3463, { YCT_SESSION_STORE_PATH: storePath });
  t.after(() => server.stop());

  const accountResponse = await fetch(`${server.url}/account`, {
    headers: { Cookie: `${yctSessionCookieName}=${probeSessionId}` },
    redirect: 'manual',
  });
  assert.notEqual(accountResponse.status, 500, '/account 在会话存储 IO 错误时不应 500');
  assert.ok(accountResponse.status < 500, `期望降级响应，实际 ${accountResponse.status}`);

  const adminResponse = await fetch(`${server.url}/admin/operations`, {
    headers: { Cookie: `${yctSessionCookieName}=${probeSessionId}`, RSC: '1' },
    redirect: 'manual',
  });
  assert.equal(adminResponse.status, 200, `后台页面期望 200，实际 ${adminResponse.status}`);
  assert.match(await adminResponse.text(), /"state":"unavailable"/);
});
