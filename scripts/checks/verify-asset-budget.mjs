import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');
const stylesPath = join(webRoot, 'app', 'styles', '10-base.css');
const publicRoot = join(webRoot, 'public');
const operationsHomePath = join(webRoot, 'components', 'operations-home.tsx');

const styles = await readFile(stylesPath, 'utf8');
const operationsHome = await readFile(operationsHomePath, 'utf8');

const fontFaces = [...styles.matchAll(/@font-face\s*\{([\s\S]*?)\}/g)].map((match) => match[1]);
/** Material Symbols 是图标字体，故意用 block 防止图标闪烁，单独豁免。 */
const textFontFaces = fontFaces.filter((block) => !/Material Symbols/.test(block));

function firstFontUrl(block) {
  return block.match(/url\((['"]?)([^'")]+)\1\)/)?.[2];
}

function resolveFontUrl(url) {
  return url.startsWith('/')
    ? resolve(publicRoot, `.${url}`)
    : resolve(dirname(stylesPath), url);
}

test('所有正文字体优先使用 woff2 并带 font-display: swap', () => {
  assert.ok(textFontFaces.length >= 6, '正文字体数量异常');
  for (const block of textFontFaces) {
    const family = block.match(/font-family:\s*'([^']+)'/)?.[1] ?? block.trim();
    const url = firstFontUrl(block) ?? '';
    assert.match(url, /\.woff2$/i, `${family} 的第一个 src 不是 woff2：${url}`);
    assert.match(block, /font-display:\s*swap/, `${family} 缺少 font-display: swap`);
  }
});

test('浏览器实际加载的字体体积在 25MB 预算内', async () => {
  const files = new Set(
    textFontFaces
      .flatMap((block) => [...block.matchAll(/url\((['"]?)([^'")]+)\1\)/g)].map((match) => match[2]))
      .filter((url) => /\.woff2$/i.test(url))
      .map(resolveFontUrl),
  );

  let total = 0;
  for (const file of files) {
    total += (await stat(file)).size;
  }

  const totalMb = total / (1024 * 1024);
  assert.ok(totalMb <= 25, `woff2 字体合计 ${totalMb.toFixed(1)}MB，超出 25MB 预算`);
});

test('public 目录体积不超过 100MB', async () => {
  let total = 0;
  const walk = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(file);
      } else {
        total += (await stat(file)).size;
      }
    }
  };
  await walk(publicRoot);
  const totalMb = total / (1024 * 1024);
  assert.ok(totalMb <= 100, `apps/web/public 合计 ${totalMb.toFixed(1)}MB，超出 100MB 预算`);
});

test('首页横幅与信息流封面走图片优化器，不再原图直出', () => {
  assert.match(
    operationsHome,
    /className="hero-feature-image"[\s\S]{0,400}?maxDisplayWidth=\{1920\}/,
  );
  assert.match(operationsHome, /maxDisplayWidth=\{640\}/);
});
