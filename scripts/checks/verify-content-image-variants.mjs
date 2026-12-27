import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {
  buildContentImageSrcSet,
  buildContentImageVariantSrc,
  resolveContentImageVariants,
} from '../../apps/web/lib/content-image-variants.ts';

const root = path.resolve(import.meta.dirname, '../..');
const sourceDirectory = path.join(root, 'apps/web/public/legacy-assets/data/content_banner');
const publicDirectory = path.join(root, 'apps/web/public');
const variantsDirectory = path.join(publicDirectory, 'legacy-assets/__variants__');
const manifestPath = path.join(root, 'apps/web/lib/data/content-image-variants.json');
const expectedWidths = [32, 160, 240, 320, 390, 720, 768, 1080, 1440];
const foregroundWidths = [160, 240, 320, 390, 720, 768, 1080, 1440];
const imageExtensions = /\.(?:jpe?g|png|webp)$/i;

// 单档体积上限按 390px 首屏实测最大值留约 5–10% 余量（q62）；
// 真正不可突破的验收线是下面 390px DPR3 的真实总量 ≤250KB。
const widthLimits = {
  32: 2 * 1024,
  160: 8 * 1024,
  240: 14 * 1024,
  320: 24 * 1024,
  390: 36 * 1024,
  720: 100 * 1024,
  768: 110 * 1024,
  1080: 180 * 1024,
  1440: 280 * 1024,
};
const mobileImageBudget = 250 * 1024;

const manifest = await readManifest();
const sources = await listSourceFiles();

test('manifest 覆盖 content_banner 全部封面且哈希与源文件一致', async () => {
  assert.deepEqual(manifest.widths, expectedWidths, 'manifest 宽度档位应与生成脚本一致');
  assert.ok(
    sources.length >= 13,
    `content_banner 至少应有 13 张封面，实际 ${sources.length}`,
  );

  const manifestSources = Object.keys(manifest.sources).sort();
  const expectedSources = sources.map((name) => `/legacy-assets/data/content_banner/${name}`).sort();
  assert.deepEqual(manifestSources, expectedSources, 'manifest 源文件清单应与磁盘一致');
});

test('每张封面的全部宽度档变体都存在且哈希文件名正确', async () => {
  for (const name of sources) {
    const sourceKey = `/legacy-assets/data/content_banner/${name}`;
    const entry = manifest.sources[sourceKey];
    assert.ok(entry, `manifest 缺少 ${sourceKey}`);

    const hash = createHash('sha256')
      .update(await readFile(path.join(sourceDirectory, name)))
      .digest('hex')
      .slice(0, 8);
    assert.equal(entry.hash, hash, `${sourceKey} 的哈希与源文件不一致，请重新生成变体`);

    for (const width of expectedWidths) {
      const variant = entry.variants[String(width)];
      assert.ok(variant, `${sourceKey} 缺少 ${width}px 变体`);
      assert.match(variant, new RegExp(`/${width}/`), `${sourceKey} 的 ${width}px 变体路径档位错误`);
      assert.ok(variant.endsWith(`.${hash}.webp`), `${sourceKey} 的 ${width}px 变体未带内容哈希`);
      await assertFileExists(path.join(publicDirectory, variant.slice(1)), `${sourceKey} @ ${width}px`);
    }
  }
});

test('单档变体体积不超过预算', async () => {
  for (const width of expectedWidths) {
    for (const name of sources) {
      const sourceKey = `/legacy-assets/data/content_banner/${name}`;
      const variant = manifest.sources[sourceKey].variants[String(width)];
      const fileStat = await stat(path.join(publicDirectory, variant.slice(1)));
      assert.ok(
        fileStat.size <= widthLimits[width],
        `${sourceKey} @ ${width}px 为 ${fileStat.size}B，超过上限 ${widthLimits[width]}B`,
      );
    }
  }
});

test('390px 视口 DPR2/DPR3 首页图片真实总量不超过 250KB', async () => {
  // 真实口径（对齐 390px 实测 321.7KB）：hero 取 DPR 命中的最大档，
  // 信息流取 76px×DPR 命中的档（DPR2→160，DPR3→240），
  // 加上全部封面的 32px LQIP，以及 hero 的一档中间过渡（hero/8）。
  const lqipBytes = await sumWidthBytes(32);
  const cases = [
    { dpr: 2, heroWidth: 720, feedWidth: 160 },
    { dpr: 3, heroWidth: 1080, feedWidth: 240 },
  ];

  for (const { dpr, heroWidth, feedWidth } of cases) {
    const heroBytes = await maxWidthBytes(heroWidth);
    const feedBytes = await sumWidthBytes(feedWidth);
    const total = heroBytes + feedBytes + lqipBytes + heroBytes / 8;
    assert.ok(
      total <= mobileImageBudget,
      `390px DPR${dpr} 真实总量 ${Math.round(total / 1024)}KB（hero@${heroWidth} + feed@${feedWidth} + LQIP），超过 250KB`,
    );
  }
});

test('变体目录没有未被 manifest 引用的过期文件', async () => {
  const referenced = new Set();
  for (const entry of Object.values(manifest.sources)) {
    for (const variant of Object.values(entry.variants)) {
      referenced.add(path.join(publicDirectory, variant.slice(1)));
    }
  }

  const files = await walkFiles(variantsDirectory);
  const stale = files.filter((file) => !referenced.has(file));
  assert.deepEqual(stale, [], `存在过期变体，请运行 content:images:variants --prune：${stale.join(', ')}`);
});

test('已知封面生成升序 srcSet，且 src 取最小前景档', () => {
  const source = Object.keys(manifest.sources)[0];
  const sourceWidth = manifest.sources[source].width ?? Number.POSITIVE_INFINITY;
  // 超过源图宽度的档位实际就是源图宽度，描述符要去重后仍保持升序。
  const expectedDescriptors = [...new Set(foregroundWidths.map((width) => Math.min(width, sourceWidth)))];
  const entries = resolveContentImageVariants(source, foregroundWidths, { basePath: '' });
  const srcSet = buildContentImageSrcSet(source, foregroundWidths, { basePath: '' });

  assert.deepEqual(
    entries.map((entry) => entry.width),
    expectedDescriptors,
    'srcSet 档位应按升序输出且为实际像素',
  );
  assert.ok(srcSet, '已知封面应生成 srcSet');
  assert.equal(srcSet.split(', ').length, expectedDescriptors.length);
  assert.match(srcSet, / 160w/);
  assert.match(srcSet, new RegExp(` ${expectedDescriptors.at(-1)}w$`));
  assert.equal(buildContentImageVariantSrc(source, 160, { basePath: '' }), entries[0].src);
});

test('srcSet 的 w 描述符与变体文件实际像素宽度一致', async () => {
  for (const name of sources) {
    const sourceKey = `/legacy-assets/data/content_banner/${name}`;
    const entries = resolveContentImageVariants(sourceKey, foregroundWidths, { basePath: '' });
    assert.ok(entries.length > 0, `${sourceKey} 应至少有一个前景变体`);

    for (const entry of entries) {
      const relative = decodeURIComponent(entry.src).replace(/^\//, '');
      const metadata = await sharp(path.join(publicDirectory, relative)).metadata();
      assert.equal(
        entry.width,
        metadata.width,
        `${sourceKey} 的描述符 ${entry.width}w 与文件实际像素 ${metadata.width} 不一致`,
      );
    }
  }
});

test('未知站内路径、远程 URL、SVG、data、优化地址与 content-assets 一律返回 undefined', () => {
  const unsupported = [
    '/legacy-assets/data/content_banner/not-found.png',
    '/legacy-assets/other/cover.png',
    'https://example.com/cover.png',
    '/legacy-assets/data/content_banner/cover.svg',
    'data:image/png;base64,AAAA',
    '/_next/image?url=%2Flegacy-assets%2Fdata%2Fcontent_banner%2Fcover.png&w=160',
    '/content-assets/cover.png',
  ];

  for (const src of unsupported) {
    assert.equal(buildContentImageVariantSrc(src, 160), undefined, `${src} 不应命中变体`);
    assert.equal(buildContentImageSrcSet(src, foregroundWidths), undefined, `${src} 不应生成 srcSet`);
  }
});

test('basePath 只剥离一次并重新加一次前缀', () => {
  const source = Object.keys(manifest.sources)[0];
  const src = buildContentImageVariantSrc(`/v2${source}`, 160, {
    basePath: '/v2',
  });

  assert.ok(src, 'basePath 下应命中变体');
  assert.match(src, /^\/v2\/legacy-assets\/__variants__\/160\//);
  assert.ok(!src.startsWith('/v2/v2/'), 'basePath 不应重复前缀');
});

test('中文、空格、#、? 文件名按解码后的 key 查表并正确编码', () => {
  const key = '/legacy-assets/data/content_banner/海报 #1?.png';
  const fakeManifest = {
    generatedAt: 'test',
    widths: [160],
    sources: {
      [key]: {
        hash: 'deadbeef',
        variants: {
          160: `/legacy-assets/__variants__/160/data/content_banner/海报 #1?.png.deadbeef.webp`,
        },
      },
    },
  };
  const src = buildContentImageVariantSrc(
    '/legacy-assets/data/content_banner/%E6%B5%B7%E6%8A%A5%20%231%3F.png',
    160,
    { manifest: fakeManifest, basePath: '' },
  );

  assert.ok(src, '编码后的中文文件名应命中 manifest');
  assert.equal(
    src,
    '/legacy-assets/__variants__/160/data/content_banner/%E6%B5%B7%E6%8A%A5%20%231%3F.png.deadbeef.webp',
  );
});

test('中文封面文件名生成编码正确的变体地址且对应文件存在', async () => {
  const chineseSource = Object.keys(manifest.sources).find((key) => /[\u3400-\u9fff]/.test(key));
  assert.ok(chineseSource, 'manifest 应至少包含一个中文封面');

  for (const width of expectedWidths) {
    const src = buildContentImageVariantSrc(chineseSource, width, { basePath: '' });
    assert.ok(src, `${chineseSource} @ ${width}px 应生成变体地址`);
    assert.ok(
      /%[0-9A-F]{2}/i.test(src),
      `${chineseSource} @ ${width}px 的中文路径应按段百分号编码`,
    );

    const manifestVariant = manifest.sources[chineseSource].variants[String(width)];
    const expected = manifestVariant
      .split('/')
      .map((segment, index) => (index === 0 ? '' : encodeURIComponent(segment)))
      .join('/');
    assert.equal(src, expected, `${chineseSource} @ ${width}px 的编码地址应与 manifest 一致`);
    await assertFileExists(
      path.join(publicDirectory, manifestVariant.slice(1)),
      `${chineseSource} @ ${width}px`,
    );
  }
});

test('manifest 缺档时省略该档且不产生非法描述符', () => {
  const source = Object.keys(manifest.sources)[0];
  const partialManifest = {
    generatedAt: 'test',
    widths: [160],
    sources: {
      [source]: {
        hash: manifest.sources[source].hash,
        variants: {
          160: manifest.sources[source].variants['160'],
        },
      },
    },
  };
  const srcSet = buildContentImageSrcSet(source, [160, 768], {
    manifest: partialManifest,
    basePath: '',
  });

  assert.equal(srcSet?.split(', ').length, 1);
  assert.match(srcSet, /\/160\/.*155%E8%B7%AF.*\.webp 160w$/);
  assert.ok(!srcSet.includes('undefined'));
});

test('32px 仅用于 LQIP，不进入前景 srcSet', () => {
  const source = Object.keys(manifest.sources)[0];
  const srcSet = buildContentImageSrcSet(source, [32, 160], { basePath: '' });
  assert.equal(srcSet?.split(', ').length, 1);
  assert.match(srcSet, / 160w$/);
  assert.ok(!srcSet.includes(' 32w'));
});

async function readManifest() {
  try {
    return JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch {
    throw new Error(`缺少 manifest：${manifestPath}`);
  }
}

async function listSourceFiles() {
  const names = await readdir(sourceDirectory).catch(() => []);
  return names.filter((name) => imageExtensions.test(name)).sort();
}

async function assertFileExists(filePath, label) {
  try {
    await stat(filePath);
  } catch {
    assert.fail(`缺少变体文件：${label}（${filePath}）`);
  }
}

async function sumWidthBytes(width) {
  let total = 0;
  for (const name of sources) {
    const variant = manifest.sources[`/legacy-assets/data/content_banner/${name}`].variants[String(width)];
    total += (await stat(path.join(publicDirectory, variant.slice(1)))).size;
  }
  return total;
}

async function maxWidthBytes(width) {
  let max = 0;
  for (const name of sources) {
    const variant = manifest.sources[`/legacy-assets/data/content_banner/${name}`].variants[String(width)];
    const fileStat = await stat(path.join(publicDirectory, variant.slice(1)));
    max = Math.max(max, fileStat.size);
  }
  return max;
}

async function walkFiles(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }

  const files = [];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(entryPath)));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }

  return files;
}
