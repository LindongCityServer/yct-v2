import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, readdir, readFile, stat } from 'node:fs/promises';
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
// 合并 2.34.1 后实测约 334KB，留约 14% 余量；超过就说明有代码漏回首包。
const firstLoadBudgetBytes = 380 * 1024;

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

test('首次打开请求只消费一次，宿主消费后清空缓存', () => {
  assert.match(host, /onInitialRequestConsumed=\{handleInitialRequestConsumed\}/);
  assert.match(panel, /consumedInitialRequestRef/);
  assert.match(panel, /onInitialRequestConsumed\?\.\(\)/);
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
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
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

