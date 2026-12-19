import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { readAppStyleFile, readAppStyles } from './app-styles';

// 反向用例：用临时目录模拟「样式移入子目录 / 目标文件缺失」，证明守卫会失败而不是空跑通过。
function createStylesFixture(files: Record<string, string>): { url: URL; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'yct-app-styles-'));
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return {
    url: pathToFileURL(join(dir, '')),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('反向用例：样式目录一个 .css 都没有时 readAppStyles 必须失败', () => {
  const fixture = createStylesFixture({});
  try {
    assert.throws(() => readAppStyles(fixture.url), /没有任何 \.css 文件/);
  } finally {
    fixture.cleanup();
  }
});

test('反向用例：20-layout.css 缺失时 readAppStyleFile 必须失败，且子目录中的同名文件可被递归读取', () => {
  const nested = createStylesFixture({
    'home/10-base.css': ':root { --fixture-token: 1; }',
    'home/20-layout.css': '.fixture-layout { display: grid; }',
  });
  try {
    const allStyles = readAppStyles(nested.url);
    assert.match(allStyles, /--fixture-token/);
    assert.match(allStyles, /\.fixture-layout/);
    assert.match(readAppStyleFile('20-layout.css', nested.url), /\.fixture-layout/);
  } finally {
    nested.cleanup();
  }

  const missing = createStylesFixture({ 'home/10-base.css': ':root { --fixture-token: 1; }' });
  try {
    assert.throws(() => readAppStyleFile('20-layout.css', missing.url), /找不到 20-layout\.css/);
  } finally {
    missing.cleanup();
  }
});
