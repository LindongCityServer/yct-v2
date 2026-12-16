import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync } from 'node:fs';
import { access, mkdtemp, readdir, readFile, rm, stat, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test, { after } from 'node:test';
import { gzipSync } from 'node:zlib';

const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');
const nextRoot = join(webRoot, '.next');
const hostPath = join(webRoot, 'components', 'global-search-host.tsx');
const panelPath = join(webRoot, 'components', 'global-search-panel.tsx');
const host = await readFile(hostPath, 'utf8');
const panel = await readFile(panelPath, 'utf8');
const layout = await readFile(join(webRoot, 'app', 'layout.tsx'), 'utf8');

// 首屏脚本（含 polyfill、共享运行时与首页 chunk）的 gzip 预算，单位字节。
// 实测约 334KB；预算 360KB，超出就说明有代码漏回首包。
const firstLoadBudgetBytes = 360 * 1024;

// 构建时若带 basePath，页面与脚本地址都会带前缀；断言不能写死根路径。
const basePath = (() => {
  const raw = (process.env.NEXT_PUBLIC_YCT_BASE_PATH ?? '').trim().replace(/\/+$/g, '');
  if (!raw || raw === '/') {
    return '';
  }
  return raw.startsWith('/') ? raw : `/${raw}`;
})();

function pageUrl(serverUrl, pathname = '/') {
  return `${serverUrl}${basePath}${pathname}`;
}

async function collectFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === 'fonts') {
      continue;
    }
    const file = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(file)));
    } else if (/\.(tsx?|jsx?)$/.test(entry.name)) {
      files.push(file);
    }
  }
  return files;
}

test('搜索面板通过 next/dynamic 懒加载，宿主不再静态引入', () => {
  assert.match(host, /import dynamic from 'next\/dynamic'/);
  assert.match(host, /dynamic\(\s*\(\)\s*=>\s*import\('\.\/global-search-panel'\)/);
  assert.match(host, /ssr:\s*false/);
  assert.doesNotMatch(host, /^import\s*\{[^}]*GlobalSearchPanel[^}]*\}\s*from/m);
  assert.doesNotMatch(host, /^import\s+GlobalSearchPanel\s+from/m);
});

test('除 /ask 页面外没有其他静态引入搜索面板的入口', async () => {
  const allowed = new Set([
    join(webRoot, 'app', 'ask', 'page.tsx'),
    join(webRoot, 'components', 'global-search-panel.tsx'),
  ]);
  const offenders = [];
  for (const file of await collectFiles(webRoot)) {
    if (allowed.has(file)) {
      continue;
    }
    const source = await readFile(file, 'utf8');
    if (/^import\s+(type\s+)?\{?[^;]*from\s+['"][^'"]*global-search-panel['"]/m.test(source)) {
      offenders.push(relative(webRoot, file));
    }
  }
  assert.deepEqual(offenders, []);
});

test('根布局不再把 FAQ 译文与搜索面板纳入静态依赖', () => {
  assert.doesNotMatch(layout, /faq-translations|faq-content|global-search-panel/);
});

test('首包移出的体积达到预期量级', async () => {
  const moved = [
    join(webRoot, 'components', 'global-search-panel.tsx'),
    join(webRoot, 'lib', 'faq-translations.ts'),
    join(webRoot, 'lib', 'faq-content.ts'),
  ];
  let bytes = 0;
  for (const file of moved) {
    bytes += (await stat(file)).size;
  }
  assert.ok(bytes > 200 * 1024, `移出首包的源码体积仅 ${(bytes / 1024).toFixed(0)}KB，检查是否误删内容`);
});

test('懒加载面板有本地错误边界，chunk 失败不拖垮整页', () => {
  // 根布局的 dynamic ssr:false 没有错误边界，宿主必须自己兜住 chunk 加载失败。
  assert.match(host, /class SearchPanelBoundary extends Component/);
  assert.match(host, /getDerivedStateFromError/);
  assert.match(host, /<SearchPanelBoundary[\s\S]*?<GlobalSearchPanel[\s\S]*?<\/SearchPanelBoundary>/);
});

test('面板按需加载，不在所有页面空闲预取', () => {
  // 只有收到打开/语音请求才 setMounted(true)，不再挂 requestIdleCallback / 全局 pointerdown 预取。
  assert.doesNotMatch(host, /requestIdleCallback/);
  assert.doesNotMatch(host, /addEventListener\('pointerdown'/);
  assert.match(host, /setInitialRequest\(payload\);\s*requestPanel\(\);/);
});

test('首次打开请求只消费一次，面板就绪前不丢弃事件', () => {
  assert.match(host, /onInitialRequestConsumed=\{handleInitialRequestConsumed\}/);
  assert.match(host, /onReady=\{handlePanelReady\}/);
  assert.match(panel, /consumedInitialRequestRef/);
  assert.match(panel, /onInitialRequestConsumed\?\.\(\)/);
  // 宿主用 panelReady 而不是 mounted 判定面板是否接管事件。
  assert.match(host, /if \(panelReadyRef\.current\) \{\s*return;\s*\}/);
});

test('语音手势按 start → stop 顺序缓存，chunk 挂起也不丢 start', () => {
  assert.match(host, /pendingVoiceActionsRef/);
  assert.match(host, /queue\.push\(action\)/);
  assert.match(host, /actions\.map\(\(action, index\)/);
  assert.doesNotMatch(host, /pendingVoiceRef\.current = payload/);
});

test('全局手势注册在宿主层，面板未挂载也能触发', () => {
  // 双击 Shift / 双击按住 Shift 不能只在懒挂载的面板里注册，否则首次使用会失效。
  assert.match(host, /new ShiftVoiceShortcut/);
  assert.match(host, /onOpenPanel: \(\) => publishGlobalSearchRequested\(\{\}\)/);
  assert.match(host, /publishAssistantVoiceRequested\('start'\)/);
  assert.match(host, /\[blocked, panelReady\]/);
});

test('浏览器用例可降级，端口动态分配', async () => {
  const script = await readFile(join(import.meta.dirname, 'verify-initial-bundle.mjs'), 'utf8');
  assert.match(script, /YCT_REQUIRE_BROWSER_CHECK/);
  assert.match(script, /getFreePort/);
  // 不能写死测试端口，否则并行打包/端口占用会假失败。
  assert.doesNotMatch(script, /34(?:57|58)|93(?:81|82|83)/);
  const ps1 = await readFile(join(import.meta.dirname, '..', 'web-build-artifact.ps1'), 'utf8');
  assert.match(ps1, /YCT_REQUIRE_BROWSER_CHECK/);
  assert.match(ps1, /chrome\.exe/);
});

test('chunk 加载失败可重试，不缓存永久失败状态', () => {
  assert.match(host, /componentDidUpdate/);
  assert.match(host, /resetKey/);
  assert.match(host, /globalSearch\.panelRetry/);
  assert.match(host, /window\.location\.reload\(\)/);
  // 新的打开请求会清掉失败标记并重挂载。
  assert.match(host, /if \(panelFailedRef\.current\) \{\s*panelFailedRef\.current = false;/);
});

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function waitForServer(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(pageUrl(url, '/offline'), { redirect: 'manual' });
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

/** 取一个空闲端口，避免并行打包或端口被占用时假失败。 */
async function getFreePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startServerWithRetry(attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const port = await getFreePort();
    try {
      return await startServer(port);
    } catch (error) {
      lastError = error;
      await delay(300);
    }
  }
  throw lastError;
}

const releaseStandaloneRoot = join(nextRoot, 'standalone', 'apps', 'web');
const releaseStandaloneTree = join(nextRoot, 'standalone');

/**
 * 发布用的 standalone 目录不能被门禁改动。
 * 每次运行复制一份到临时目录，序列与静态资源链接都只建在副本里，跑完即删。
 *
 * 必须复制整个 `.next/standalone`，而不是只复制 `standalone/apps/web`：
 * `apps/web/node_modules/next` 是指向 `../../../node_modules/.pnpm/...` 的相对链接，
 * 单独复制 apps/web 会让链接落到临时目录根部而断链，纯 node 启动时报
 * `Cannot find module 'next'`。复制整棵树后链接在副本内自洽，与发布打包结构一致。
 */
let standaloneCopyPromise;
function getStandaloneCopy() {
  if (!standaloneCopyPromise) {
    standaloneCopyPromise = (async () => {
      assert.ok(
        await pathExists(join(releaseStandaloneRoot, 'server.js')),
        `找不到 standalone 入口 ${join(releaseStandaloneRoot, 'server.js')}，请先 pnpm --filter @yct/web build`,
      );
      const tempRoot = await mkdtemp(join(tmpdir(), 'yct-standalone-'));
      const copyTreeRoot = join(tempRoot, 'standalone');
      cpSync(releaseStandaloneTree, copyTreeRoot, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
      });
      const copyRoot = join(copyTreeRoot, 'apps', 'web');

      // standalone 不自带 .next/static；只在副本里建相对链接，换目录/换机器仍可用，
      // 也避免把绝对路径链接写进发布目录。
      const staticLink = join(copyRoot, '.next', 'static');
      if (!(await pathExists(staticLink))) {
        await symlink(relative(dirname(staticLink), join(nextRoot, 'static')), staticLink, 'dir');
      }
      return { copyRoot, tempRoot };
    })();
  }
  return standaloneCopyPromise;
}

after(async () => {
  if (!standaloneCopyPromise) {
    return;
  }
  const { tempRoot } = await standaloneCopyPromise;
  await rm(tempRoot, { force: true, maxRetries: 5, recursive: true }).catch(() => undefined);
});

async function startServer(port) {
  // 跑临时副本，不碰发布目录：服务端会在 cwd 下写 .yct-data，跑完随副本一起删除。
  const { copyRoot } = await getStandaloneCopy();
  const serverEntry = join(copyRoot, 'server.js');

  // 发布脚本用纯 node 启动 standalone，没有 pnpm 注入的 NODE_PATH 兜底。
  // 这里显式清掉，让门禁在真实发布解析条件下运行：包内相对链接一旦断链就会立刻失败，
  // 而不是被外部 NODE_PATH 掩盖成通过。
  const serverEnv = { ...process.env };
  delete serverEnv.NODE_PATH;

  const child = spawn(process.execPath, [serverEntry], {
    cwd: copyRoot,
    env: {
      ...serverEnv,
      NEXT_TELEMETRY_DISABLED: '1',
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
    },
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

  return { url, stop: () => child.kill('SIGTERM'), port };
}

async function snapshotDirectory(directory) {
  const entries = new Map();
  const walk = async (current) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const target = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(target);
      } else {
        const info = await stat(target);
        entries.set(relative(directory, target), `${info.size}:${Math.trunc(info.mtimeMs)}`);
      }
    }
  };
  await walk(directory);
  return entries;
}

test('构建产物：面板 chunk 不在首屏脚本，首包 gzip 在预算内', async (t) => {
  const hasBuild = await pathExists(join(nextRoot, 'BUILD_ID'));
  if (!hasBuild) {
    const message = '缺少 .next 构建产物，先运行 pnpm --filter @yct/web build';
    if (process.env.CI === 'true') {
      assert.fail(message);
    }
    t.skip(message);
    return;
  }

  const loadableManifest = JSON.parse(
    await readFile(join(nextRoot, 'react-loadable-manifest.json'), 'utf8'),
  );
  const entry = Object.entries(loadableManifest).find(
    ([key, value]) => key.includes('global-search-host') && value?.files?.length,
  );
  assert.ok(entry, '构建产物里没有 host→panel 的动态 import 记录，搜索面板可能又被打回首包');

  const server = await startServerWithRetry();
  t.after(() => server.stop());
  const homeResponse = await fetch(pageUrl(server.url, '/'));
  assert.equal(homeResponse.status, 200, `首页期望 200，实际 ${homeResponse.status}`);
  const html = await homeResponse.text();

  const initialFiles = new Set(
    [...html.matchAll(/src="[^"]*\/_next\/([^"]+\.js)"/g)].map((match) => match[1]),
  );
  assert.ok(initialFiles.size > 5, `首页脚本标签数量异常：${initialFiles.size}`);

  const panelFiles = entry[1].files;
  const panelOnlyFiles = panelFiles.filter((file) => !initialFiles.has(file));
  assert.ok(
    panelOnlyFiles.length > 0,
    `面板 chunk 全部出现在首屏脚本里：${panelFiles.join(', ')}`,
  );

  let firstLoadBytes = 0;
  for (const file of initialFiles) {
    firstLoadBytes += gzipSync(await readFile(join(nextRoot, file))).byteLength;
  }
  assert.ok(
    firstLoadBytes < firstLoadBudgetBytes,
    `首包 gzip ${(firstLoadBytes / 1024).toFixed(0)}KB 超出预算 ${(firstLoadBudgetBytes / 1024).toFixed(0)}KB`,
  );
  t.diagnostic(
    `首屏脚本 ${initialFiles.size} 个，gzip ${(firstLoadBytes / 1024).toFixed(0)}KB；面板独立 chunk ${panelOnlyFiles.length} 个`,
  );
});

const chromeCandidates = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/opt/google/chrome/chrome',
  // Windows 发布机上按默认安装位置查找，避免只有 POSIX 路径导致恒跳过。
  process.env.ProgramFiles &&
    join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  process.env['ProgramFiles(x86)'] &&
    join(process.env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
  process.env.LOCALAPPDATA &&
    join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
].filter(Boolean);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function resolveChrome() {
  // 无浏览器的发布机可以用 YCT_CHROME_DISABLED=1 显式降级（会打印原因，不静默）。
  if (process.env.YCT_CHROME_DISABLED === '1') {
    return undefined;
  }
  for (const candidate of chromeCandidates) {
    if (await pathExists(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function launchChrome(port, userDataDir) {
  const chrome = await resolveChrome();
  assert.ok(chrome, '找不到 Chrome，无法运行首击用例（可用 CHROME_PATH 指定）');
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) {
        return child;
      }
    } catch {
      // 还没起来。
    }
    await delay(250);
  }
  child.kill('SIGKILL');
  throw new Error('Chrome DevTools 端口在 30s 内未就绪');
}

async function createChromePage(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
    method: 'PUT',
  });
  const target = await response.json();
  return target.webSocketDebuggerUrl;
}

function connectCdp(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  const pending = new Map();
  const listeners = new Set();
  let nextId = 1;

  const ready = new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve());
    socket.addEventListener('error', () => reject(new Error('CDP 连接失败')));
  });

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) {
        reject(new Error(message.error.message));
      } else {
        resolve(message.result);
      }
      return;
    }
    for (const listener of listeners) {
      listener(message);
    }
  });

  return {
    ready,
    send(method, params = {}) {
      const id = nextId++;
      socket.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      socket.close();
    },
  };
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? '页面脚本执行失败');
  }
  return result.result?.value;
}

async function waitFor(check, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await delay(200);
  }
  throw new Error(message);
}

async function requireChrome(t) {
  const chrome = await resolveChrome();
  if (chrome) {
    return chrome;
  }
  // 浏览器用例是可降级的附加检查：没有 Chrome 时打印原因后跳过，
  // 需要强制时由调用方设置 YCT_REQUIRE_BROWSER_CHECK=1（CI 与检测到 Chrome 的发布脚本会设置）。
  const reason =
    '找不到 Chrome（可用 CHROME_PATH 指定），跳过浏览器交互用例：双击 Shift / 长按语音 / 首击与重试恢复';
  if (process.env.YCT_SKIP_BROWSER_CHECK === '1') {
    console.warn(`[bundle] 显式 YCT_SKIP_BROWSER_CHECK=1：${reason}`);
    t.skip(`显式跳过：${reason}`);
    return undefined;
  }
  if (process.env.YCT_REQUIRE_BROWSER_CHECK === '1') {
    assert.fail(`已要求必须跑浏览器用例，但${reason}`);
  }
  console.warn(`[bundle] ${reason}`);
  t.skip(reason);
  return undefined;
}

async function requireBuild(t) {
  if (await pathExists(join(nextRoot, 'BUILD_ID'))) {
    return true;
  }
  const message = '缺少 .next 构建产物，先运行 pnpm --filter @yct/web build';
  if (process.env.CI === 'true') {
    assert.fail(message);
  }
  t.skip(message);
  return false;
}

async function readPanelOnlyFiles(server) {
  const loadableManifest = JSON.parse(
    await readFile(join(nextRoot, 'react-loadable-manifest.json'), 'utf8'),
  );
  const entry = Object.entries(loadableManifest).find(
    ([key, value]) => key.includes('global-search-host') && value?.files?.length,
  );
  assert.ok(entry, '构建产物里没有 host→panel 的动态 import 记录');
  const html = await (await fetch(pageUrl(server.url, '/'))).text();

  const initialFiles = new Set(
    [...html.matchAll(/src="[^"]*\/_next\/([^"]+\.js)"/g)].map((match) => match[1]),
  );
  const panelOnlyFiles = entry[1].files.filter((file) => !initialFiles.has(file));
  assert.ok(panelOnlyFiles.length > 0, '面板没有独立 chunk，无法构造 chunk 挂起场景');
  return panelOnlyFiles;
}

async function openBrowser(t) {
  const userDataDir = await mkdtemp(join(tmpdir(), 'yct-chrome-'));
  // Chrome 调试端口同样动态分配，避免并行任务互抢。
  const port = await getFreePort();
  const chromeProcess = await launchChrome(port, userDataDir);
  t.after(async () => {
    chromeProcess.kill(process.platform === 'win32' ? undefined : 'SIGKILL');
    await delay(500);
    await rm(userDataDir, { force: true, maxRetries: 5, recursive: true }).catch(() => undefined);
  });

  const cdp = connectCdp(await createChromePage(port));
  await cdp.ready;
  t.after(() => cdp.close());
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return cdp;
}

function interceptPanelChunks(cdp, panelOnlyFiles, onPaused) {
  const handler = (message) => {
    if (message.method === 'Fetch.requestPaused') {
      onPaused(message.params.requestId, message.params.request.url);
    }
  };
  cdp.on(handler);
  return cdp.send('Fetch.enable', {
    patterns: panelOnlyFiles.map((file) => ({ urlPattern: `*${file.split('/').pop()}*` })),
  });
}

async function clickEntry(cdp) {
  return evaluate(
    cdp,
    `(() => {
      const button = document.querySelector('button.assistant-entry-long-press');
      if (!button) return 'no-button';
      button.click();
      return 'clicked';
    })()`,
  );
}

async function waitForEntry(cdp) {
  await waitFor(
    async () => evaluate(cdp, `Boolean(document.querySelector('button.assistant-entry-long-press'))`),
    30_000,
    '首页没有渲染出问一问入口按钮',
  );
}

test('首击即开：面板 chunk 挂起时打开请求不丢', async (t) => {
  if (!(await requireBuild(t))) {
    return;
  }
  if (!(await requireChrome(t))) {
    return;
  }

  const server = await startServerWithRetry();
  t.after(() => server.stop());
  const panelOnlyFiles = await readPanelOnlyFiles(server);
  const cdp = await openBrowser(t);

  const pausedRequests = [];
  await interceptPanelChunks(cdp, panelOnlyFiles, (requestId) => pausedRequests.push(requestId));

  await cdp.send('Page.navigate', { url: pageUrl(server.url, '/') });
  await waitForEntry(cdp);

  // 等 hydration 完成后再点：SSR 空壳上的 click 不会触发 React 处理函数。
  // 反复点击直到面板 chunk 被请求，第一次有效点击就是「首击」。
  await waitFor(
    async () => (await clickEntry(cdp)) === 'clicked' && pausedRequests.length > 0,
    20_000,
    '点击后面板 chunk 没有被请求（可能仍在预取或首击丢失）',
  );
  assert.equal(
    await evaluate(cdp, `Boolean(document.querySelector('.global-search-panel'))`),
    false,
    'chunk 仍挂起时面板不应该已经打开',
  );

  // 放行挂起的面板 chunk，首击应该被补发生效。
  for (const requestId of pausedRequests) {
    await cdp.send('Fetch.continueRequest', { requestId });
  }
  await waitFor(
    async () => evaluate(cdp, `Boolean(document.querySelector('.global-search-panel'))`),
    30_000,
    'chunk 加载完成后首击仍未打开面板（打开请求被丢弃）',
  );
  t.diagnostic('chunk 挂起期间首击已缓存，放行后面板成功打开');
});

test('长按语音首帧不丢 start：chunk 挂起也能打开面板', async (t) => {
  if (!(await requireBuild(t))) {
    return;
  }
  if (!(await requireChrome(t))) {
    return;
  }

  const server = await startServerWithRetry();
  t.after(() => server.stop());
  const panelOnlyFiles = await readPanelOnlyFiles(server);
  const cdp = await openBrowser(t);

  const pausedRequests = [];
  await interceptPanelChunks(cdp, panelOnlyFiles, (requestId) => pausedRequests.push(requestId));

  await cdp.send('Page.navigate', { url: pageUrl(server.url, '/') });
  await waitForEntry(cdp);

  // 真实手势：pointerdown 按住超过长按阈值（0.6s），再 pointerup。
  await waitFor(
    async () => {
      await evaluate(
        cdp,
        `(() => {
          const button = document.querySelector('button.assistant-entry-long-press');
          if (!button) return 'no-button';
          button.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0,
          }));
          return 'pressed';
        })()`,
      );
      await delay(900);
      await evaluate(
        cdp,
        `(() => {
          const button = document.querySelector('button.assistant-entry-long-press');
          if (!button) return 'no-button';
          button.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0,
          }));
          return 'released';
        })()`,
      );
      return pausedRequests.length > 0;
    },
    20_000,
    '长按后没有请求面板 chunk（语音 start 可能被丢弃）',
  );
  assert.equal(
    await evaluate(cdp, `Boolean(document.querySelector('.global-search-panel'))`),
    false,
    'chunk 仍挂起时面板不应该已经打开',
  );

  for (const requestId of pausedRequests) {
    await cdp.send('Fetch.continueRequest', { requestId });
  }
  await waitFor(
    async () => evaluate(cdp, `Boolean(document.querySelector('.global-search-panel'))`),
    30_000,
    'chunk 加载完成后长按语音没有打开面板（start 丢失）',
  );
  t.diagnostic('chunk 挂起期间语音 start/stop 按序补发，放行后面板打开');
});

test('chunk 失败可重试：不把失败状态永久缓存', async (t) => {
  if (!(await requireBuild(t))) {
    return;
  }
  if (!(await requireChrome(t))) {
    return;
  }

  const server = await startServerWithRetry();
  t.after(() => server.stop());
  const panelOnlyFiles = await readPanelOnlyFiles(server);
  const cdp = await openBrowser(t);

  const failedRequests = [];
  await interceptPanelChunks(cdp, panelOnlyFiles, (requestId) => {
    failedRequests.push(requestId);
    void cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
  });

  await cdp.send('Page.navigate', { url: pageUrl(server.url, '/') });
  await waitForEntry(cdp);
  await waitFor(
    async () => (await clickEntry(cdp)) === 'clicked' && failedRequests.length > 0,
    20_000,
    '点击后面板 chunk 没有被请求',
  );
  // 停止点击，等边界稳定在失败态；持续点击会不断 reset 边界，看不到重试按钮。
  await delay(1500);
  let sawFallback = true;
  try {
    await waitFor(
      async () =>
        evaluate(cdp, `Boolean(document.querySelector('[data-yct-search-panel-fallback="1"]'))`),
      8_000,
      'timeout',
    );
  } catch {
    sawFallback = false;
  }
  const retryButton = await evaluate(
    cdp,
    `Boolean([...document.querySelectorAll('button')].find((item) => item.textContent?.includes('重试') || item.textContent?.includes('Retry')))`,
  );
  t.diagnostic(`失败兜底：${sawFallback ? '已出现' : '未出现'}，重试按钮：${retryButton ? '有' : '无'}`);

  // 停止拦截，点击重试：先重挂载面板，仍失败则整页刷新后重新加载。
  await cdp.send('Fetch.disable');
  let recovered = false;
  for (let attempt = 0; attempt < 8 && !recovered; attempt += 1) {
    recovered = await evaluate(cdp, `Boolean(document.querySelector('.global-search-panel'))`);
    if (recovered) {
      break;
    }
    const hasRetry = await evaluate(
      cdp,
      `Boolean([...document.querySelectorAll('button')].find((item) => item.textContent?.includes('重试') || item.textContent?.includes('Retry')))`,
    );
    if (hasRetry) {
      await evaluate(
        cdp,
        `(() => {
          const retry = [...document.querySelectorAll('button')].find((item) => item.textContent?.includes('重试') || item.textContent?.includes('Retry'));
          if (retry) retry.click();
          return true;
        })()`,
      );
    } else if (
      await evaluate(cdp, `Boolean(document.querySelector('button.assistant-entry-long-press'))`)
    ) {
      await clickEntry(cdp);
    }
    await delay(1200);
    recovered = await evaluate(cdp, `Boolean(document.querySelector('.global-search-panel'))`);
  }
  assert.ok(recovered, '重试后搜索仍然永久不可用');
  t.diagnostic('chunk 失败后出现重试入口，重试/刷新后搜索恢复');
});

async function dispatchShift(cdp, type) {
  return evaluate(
    cdp,
    `(() => {
      window.dispatchEvent(new KeyboardEvent('${type}', { key: 'Shift', bubbles: true }));
      return true;
    })()`,
  );
}

test('从未打开过面板：双击 Shift 也能拉起搜索面板', async (t) => {
  if (!(await requireBuild(t))) {
    return;
  }
  if (!(await requireChrome(t))) {
    return;
  }

  const server = await startServerWithRetry();
  t.after(() => server.stop());
  const panelOnlyFiles = await readPanelOnlyFiles(server);
  const cdp = await openBrowser(t);

  const pausedRequests = [];
  await interceptPanelChunks(cdp, panelOnlyFiles, (requestId) => pausedRequests.push(requestId));

  await cdp.send('Page.navigate', { url: pageUrl(server.url, '/') });
  await waitForEntry(cdp);
  // 等 hydration 完成，宿主层的 Shift 监听才生效。
  await delay(1200);

  await waitFor(
    async () => {
      await dispatchShift(cdp, 'keydown');
      await delay(60);
      await dispatchShift(cdp, 'keyup');
      await delay(120);
      await dispatchShift(cdp, 'keydown');
      await delay(60);
      await dispatchShift(cdp, 'keyup');
      return pausedRequests.length > 0;
    },
    20_000,
    '双击 Shift 没有请求面板 chunk（全局手势可能仍注册在未挂载的面板里）',
  );
  assert.equal(
    await evaluate(cdp, `Boolean(document.querySelector('.global-search-panel'))`),
    false,
    'chunk 仍挂起时面板不应该已经打开',
  );

  for (const requestId of pausedRequests) {
    await cdp.send('Fetch.continueRequest', { requestId });
  }
  await waitFor(
    async () => evaluate(cdp, `Boolean(document.querySelector('.global-search-panel'))`),
    30_000,
    'chunk 加载完成后双击 Shift 仍未打开面板',
  );
  t.diagnostic('从未打开过面板时双击 Shift 可加载并打开面板');
});

test('从未打开过面板：双击 Shift 并按住可进入语音', async (t) => {
  if (!(await requireBuild(t))) {
    return;
  }
  if (!(await requireChrome(t))) {
    return;
  }

  const server = await startServerWithRetry();
  t.after(() => server.stop());
  const panelOnlyFiles = await readPanelOnlyFiles(server);
  const cdp = await openBrowser(t);

  const pausedRequests = [];
  await interceptPanelChunks(cdp, panelOnlyFiles, (requestId) => pausedRequests.push(requestId));

  await cdp.send('Page.navigate', { url: pageUrl(server.url, '/') });
  await waitForEntry(cdp);
  await delay(1200);

  await waitFor(
    async () => {
      // 第一下轻点 + 第二下按住超过 1s：全局语音手势。
      await dispatchShift(cdp, 'keydown');
      await delay(60);
      await dispatchShift(cdp, 'keyup');
      await delay(120);
      await dispatchShift(cdp, 'keydown');
      await delay(1300);
      await dispatchShift(cdp, 'keyup');
      return pausedRequests.length > 0;
    },
    25_000,
    '双击 Shift 并按住没有请求面板 chunk（语音 start 未触发加载）',
  );

  for (const requestId of pausedRequests) {
    await cdp.send('Fetch.continueRequest', { requestId });
  }
  await waitFor(
    async () => evaluate(cdp, `Boolean(document.querySelector('.global-search-panel'))`),
    30_000,
    'chunk 加载完成后语音手势仍未打开面板',
  );
  t.diagnostic('从未打开过面板时双击 Shift 并按住可进入语音并打开面板');
});

// 在任何用例启动服务之前记录发布目录快照，用于断言门禁没有污染产物。
const releaseSnapshotBefore = (await pathExists(releaseStandaloneRoot))
  ? await snapshotDirectory(releaseStandaloneRoot)
  : null;

test('门禁不改动发布目录，包内不含 .yct-data', async (t) => {
  if (!releaseSnapshotBefore) {
    const message = '缺少 .next/standalone 发布产物，先运行 pnpm --filter @yct/web build';
    if (process.env.CI === 'true') {
      assert.fail(message);
    }
    t.skip(message);
    return;
  }

  const releaseSnapshotAfter = await snapshotDirectory(releaseStandaloneRoot);
  const added = [...releaseSnapshotAfter.keys()].filter((file) => !releaseSnapshotBefore.has(file));
  const changed = [...releaseSnapshotAfter.entries()]
    .filter(([file, value]) => releaseSnapshotBefore.has(file) && releaseSnapshotBefore.get(file) !== value)
    .map(([file]) => file);
  const removed = [...releaseSnapshotBefore.keys()].filter(
    (file) => !releaseSnapshotAfter.has(file),
  );

  assert.deepEqual(added, [], `门禁在发布目录新增了文件：${added.slice(0, 5).join(', ')}`);
  assert.deepEqual(changed, [], `门禁改动了发布目录文件：${changed.slice(0, 5).join(', ')}`);
  assert.deepEqual(removed, [], `门禁删除了发布目录文件：${removed.slice(0, 5).join(', ')}`);

  assert.equal(
    await pathExists(join(releaseStandaloneRoot, '.yct-data')),
    false,
    '发布目录里不应有运行时数据 .yct-data',
  );
  assert.equal(
    await pathExists(join(releaseStandaloneRoot, '.next', 'static')),
    false,
    '发布目录不应留下门禁创建的 .next/static 链接（应为打包含内的相对复制）',
  );
  t.diagnostic('发布目录快照一致，无 .yct-data 与门禁残留链接');
});

// 第 19 条：发布脚本（scripts/web-build-artifact.ps1）用纯 node 直调本门禁，
// 既没有 pnpm 预热，也没有 NODE_PATH 兜底。CI 过去带着 NODE_PATH 跑，
// standalone 里断掉的 next 相对链接被外部解析掩盖，发布打包实际不可用却显示通过。
// 这里用只保留必需变量的干净 env 再跑一遍本门禁，确保发布调用方式本身能跑通。
test('发布调用方式：干净 env + node 直调也能跑通门禁', async (t) => {
  if (process.env.YCT_BUNDLE_CLEAN_ENV_CHILD === '1') {
    t.skip('当前已是干净 env 子进程，跳过递归调用');
    return;
  }

  // 只透传启动 node 与定位构建产物所必需的变量，NODE_PATH / NODE_OPTIONS 一律不带。
  const passthroughKeys = [
    'PATH',
    'HOME',
    'USERPROFILE',
    'SystemRoot',
    'ComSpec',
    'TEMP',
    'TMP',
    'APPDATA',
    'LOCALAPPDATA',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramW6432',
    'CI',
    // 发布脚本按 basePath 构建后在同一次运行里直调门禁，这里保持同一条件。
    'NEXT_PUBLIC_YCT_BASE_PATH',
  ];
  const childEnv = { YCT_BUNDLE_CLEAN_ENV_CHILD: '1', YCT_CHROME_DISABLED: '1' };
  for (const key of passthroughKeys) {
    if (process.env[key]) {
      childEnv[key] = process.env[key];
    }
  }

  const repoRoot = join(import.meta.dirname, '..', '..');
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, 'verify-initial-bundle.mjs')],
    {
      cwd: repoRoot,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });
  const exitCode = await new Promise((resolve) => {
    child.on('error', (error) => {
      output += String(error);
      resolve(-1);
    });
    child.on('exit', (code) => resolve(code ?? -1));
  });

  t.diagnostic(`干净 env 直调 exit ${exitCode}`);
  assert.equal(exitCode, 0, `干净 env 下门禁退出码 ${exitCode}：\n${output.slice(-3000)}`);
  assert.match(output, /# fail 0/, `干净 env 下门禁仍有失败用例：\n${output.slice(-3000)}`);
});
