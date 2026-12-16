import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import test from 'node:test';

const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');
const hostPath = join(webRoot, 'components', 'global-search-host.tsx');
const host = await readFile(hostPath, 'utf8');
const layout = await readFile(join(webRoot, 'app', 'layout.tsx'), 'utf8');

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
