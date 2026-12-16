import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync } from 'node:fs';
import { access, mkdtemp, readdir, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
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
  assert.match(host, /<SearchPanelBoundary>[\s\S]*?<GlobalSearchPanel[\s\S]*?<\/SearchPanelBoundary>/);
});

test('面板按需加载，不在所有页面空闲预取', () => {
  // 只有收到打开/语音请求才 setMounted(true)，不再挂 requestIdleCallback / 全局 pointerdown 预取。
  assert.doesNotMatch(host, /requestIdleCallback/);
  assert.doesNotMatch(host, /addEventListener\('pointerdown'/);
  assert.match(host, /setInitialRequest\(payload\);\s*setMounted\(true\);/);
});

test('首次打开请求只消费一次，面板就绪前不丢弃事件', () => {
  assert.match(host, /onInitialRequestConsumed=\{handleInitialRequestConsumed\}/);
  assert.match(host, /onReady=\{handlePanelReady\}/);
  assert.match(panel, /consumedInitialRequestRef/);
  assert.match(panel, /onInitialRequestConsumed\?\.\(\)/);
  // 宿主用 panelReady 而不是 mounted 判定面板是否接管事件。
  assert.match(host, /if \(panelReadyRef\.current\) \{\s*return;\s*\}/);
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

async function startServer(port) {
  // 直接跑部署产物入口，而不是 `next start`：首包门禁要和真正上线的 standalone 一致。
  const standaloneRoot = join(nextRoot, 'standalone', 'apps', 'web');
  const serverEntry = join(standaloneRoot, 'server.js');
  assert.ok(
    await pathExists(serverEntry),
    `找不到 standalone 入口 ${serverEntry}，请先 pnpm --filter @yct/web build`,
  );

  // standalone 不自带 .next/static，部署时会单独拷贝；不补这一步浏览器拿不到 JS，
  // 页面不会 hydration，首击用例就会假失败。
  const standaloneStatic = join(standaloneRoot, '.next', 'static');
  if (!(await pathExists(standaloneStatic))) {
    try {
      await symlink(join(nextRoot, 'static'), standaloneStatic, 'dir');
    } catch {
      cpSync(join(nextRoot, 'static'), standaloneStatic, { recursive: true });
    }
  }

  const child = spawn(process.execPath, [serverEntry], {
    cwd: standaloneRoot,
    env: {
      ...process.env,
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

  return { url, stop: () => child.kill('SIGTERM') };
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

  const server = await startServer(3457);
  t.after(() => server.stop());
  const homeResponse = await fetch(`${server.url}/`);
  assert.equal(homeResponse.status, 200, `首页期望 200，实际 ${homeResponse.status}`);
  const html = await homeResponse.text();

  const initialFiles = new Set(
    [...html.matchAll(/src="\/_next\/([^"]+\.js)"/g)].map((match) => match[1]),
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
].filter(Boolean);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function resolveChrome() {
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

test('首击即开：面板 chunk 挂起时打开请求不丢', async (t) => {
  if (!(await pathExists(join(nextRoot, 'BUILD_ID')))) {
    const message = '缺少 .next 构建产物，先运行 pnpm --filter @yct/web build';
    if (process.env.CI === 'true') {
      assert.fail(message);
    }
    t.skip(message);
    return;
  }

  const chrome = await resolveChrome();
  if (!chrome) {
    const message = '本机没有 Chrome，跳过首击用例（可用 CHROME_PATH 指定）';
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
  assert.ok(entry, '构建产物里没有 host→panel 的动态 import 记录');

  const server = await startServer(3458);
  t.after(() => server.stop());

  const initialHtml = await (await fetch(`${server.url}/`)).text();
  const initialFiles = new Set(
    [...initialHtml.matchAll(/src="\/_next\/([^"]+\.js)"/g)].map((match) => match[1]),
  );
  const panelOnlyFiles = entry[1].files.filter((file) => !initialFiles.has(file));
  assert.ok(panelOnlyFiles.length > 0, '面板没有独立 chunk，无法构造 chunk 挂起场景');

  const userDataDir = await mkdtemp(join(tmpdir(), 'yct-chrome-'));
  const chromeProcess = await launchChrome(9381, userDataDir);
  t.after(async () => {
    chromeProcess.kill('SIGKILL');
    await delay(500);
    await rm(userDataDir, { force: true, maxRetries: 5, recursive: true }).catch(() => undefined);
  });

  const cdp = connectCdp(await createChromePage(9381));
  await cdp.ready;
  t.after(() => cdp.close());
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Fetch.enable', {
    patterns: panelOnlyFiles.map((file) => ({ urlPattern: `*${file.split('/').pop()}*` })),
  });
  const pausedRequests = [];
  cdp.on((message) => {
    if (message.method === 'Fetch.requestPaused') {
      pausedRequests.push(message.params.requestId);
    }
  });

  await cdp.send('Page.navigate', { url: `${server.url}/` });
  await waitFor(
    async () => evaluate(cdp, `Boolean(document.querySelector('button.assistant-entry-long-press'))`),
    30_000,
    '首页没有渲染出问一问入口按钮',
  );

  // 等 hydration 完成后再点：SSR 空壳上的 click 不会触发 React 处理函数。
  // 反复点击直到面板 chunk 被请求，第一次有效点击就是「首击」。
  await waitFor(
    async () => {
      const result = await evaluate(
        cdp,
        `(() => {
          const button = document.querySelector('button.assistant-entry-long-press');
          if (!button) return 'no-button';
          button.click();
          return 'clicked';
        })()`,
      );
      return result === 'clicked' && pausedRequests.length > 0;
    },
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

