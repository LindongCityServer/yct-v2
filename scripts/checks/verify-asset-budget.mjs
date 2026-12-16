import assert from 'node:assert/strict';
import { access, readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { buildProgressiveImageOptimizerSrc } from '../../apps/web/lib/progressive-image-source.ts';

const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');
const stylesPath = join(webRoot, 'app', 'styles', '10-base.css');
const publicRoot = join(webRoot, 'public');
const nextRoot = join(webRoot, '.next');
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

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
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

// public 里包含 legacy-assets、内容素材与多套字体，96MB 实测距旧阈值只有 4MB 余量；
// 该目录增长来自真实素材而非代码，阈值放宽到 110MB 并保留回归信号。
test('public 目录体积不超过 110MB', async () => {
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
  assert.ok(totalMb <= 110, `apps/web/public 合计 ${totalMb.toFixed(1)}MB，超出 110MB 预算`);
});

test('金书宋不再声明浏览器字体（源文件 format 14 cmap 不合法，OTS 拒绝）', async () => {
  assert.doesNotMatch(styles, /YctChillJinshuSong/);
  assert.equal(
    await pathExists(join(webRoot, 'app', 'fonts', 'chill-jinshu-song-wide-bold.woff2')),
    false,
    '不合法的金书宋 woff2 仍留在仓库里，会白下载 8.4MB',
  );
  // 服务端导出仍需要 public 里的 OTF，不能一起删。
  assert.equal(await pathExists(join(publicRoot, 'fonts', 'chill-jinshu-song-wide-bold.otf')), true);
});

test('首页横幅与信息流封面走图片优化器，不再原图直出', () => {
  assert.match(
    operationsHome,
    /className="hero-feature-image"[\s\S]{0,400}?maxDisplayWidth=\{1920\}/,
  );
  assert.match(operationsHome, /maxDisplayWidth=\{640\}/);
});

test('/content-assets 封面统一走优化器，SSR 与 CSR 用同一站点地址', () => {
  const previousSiteUrl = process.env.NEXT_PUBLIC_YCT_PUBLIC_SITE_URL;
  try {
    const withOrigin = buildProgressiveImageOptimizerSrc('/content-assets/cover.jpg', 640, {
      origin: 'https://shangxiaoguan.top',
    });
    assert.ok(withOrigin?.startsWith('/_next/image?'), 'content-assets 没有生成优化器地址');
    assert.match(
      decodeURIComponent(withOrigin),
      /url=https:\/\/shangxiaoguan\.top\/content-assets\/cover\.jpg/,
    );

    // 服务端没有 window.location，只能靠构建期注入的同一个地址，结果必须一致。
    process.env.NEXT_PUBLIC_YCT_PUBLIC_SITE_URL = 'https://shangxiaoguan.top';
    assert.equal(
      buildProgressiveImageOptimizerSrc('/content-assets/cover.jpg', 640),
      withOrigin,
      'SSR 缺少 window 时生成的优化地址与 CSR 不一致',
    );

    // 未配置站点地址时两边都回退原图，而不是一边原图一边优化图。
    process.env.NEXT_PUBLIC_YCT_PUBLIC_SITE_URL = '';
    assert.equal(buildProgressiveImageOptimizerSrc('/content-assets/cover.jpg', 640), undefined);
  } finally {
    if (previousSiteUrl === undefined) {
      delete process.env.NEXT_PUBLIC_YCT_PUBLIC_SITE_URL;
    } else {
      process.env.NEXT_PUBLIC_YCT_PUBLIC_SITE_URL = previousSiteUrl;
    }
  }
});

test('构建产物：CSS 引用的字体/静态资源都存在，且 .next/static 在预算内', async (t) => {
  if (!(await pathExists(join(nextRoot, 'BUILD_ID')))) {
    const message = '缺少 .next 构建产物，先运行 pnpm --filter @yct/web build';
    if (process.env.CI === 'true') {
      assert.fail(message);
    }
    t.skip(message);
    return;
  }

  const cssDirectory = join(nextRoot, 'static', 'css');
  const cssFiles = await readdir(cssDirectory);
  let total = 0;
  for (const file of cssFiles) {
    total += (await stat(join(cssDirectory, file))).size;
  }

  const staticRoot = join(nextRoot, 'static');
  let staticBytes = 0;
  const walk = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const target = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(target);
      } else {
        staticBytes += (await stat(target)).size;
      }
    }
  };
  await walk(staticRoot);

  const staticMb = staticBytes / (1024 * 1024);
  // 构建产物同时保留 woff2 与 ttf/otf 回退，实测约 46MB；阈值留 8MB 余量。
  assert.ok(staticMb <= 55, `.next/static 合计 ${staticMb.toFixed(1)}MB，超出 55MB 预算`);
  assert.ok(cssFiles.length > 0, '构建产物里没有 CSS');

  const missing = [];
  for (const file of cssFiles) {
    const css = await readFile(join(cssDirectory, file), 'utf8');
    assert.doesNotMatch(css, /chill-jinshu-song-wide-bold\.woff2/, '构建后的 CSS 仍引用不合法字体');
    for (const match of css.matchAll(/url\(\/_next\/([^)'"]+)\)/g)) {
      if (!(await pathExists(join(nextRoot, match[1])))) {
        missing.push(match[1]);
      }
    }
  }
  assert.deepEqual(missing, [], `构建后的 CSS 引用了不存在的资源：${missing.join(', ')}`);
  t.diagnostic(`.next/static ${staticMb.toFixed(1)}MB，CSS ${(total / 1024).toFixed(0)}KB`);
});
