import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

// 首页 content_banner 封面的响应式变体：按展示尺寸预生成 WebP，避免浏览器直接下载
// 数 MB 的 PNG 原图，也避免把 4K 原图丢给 Next 运行时优化器（冷缓存会超时 500）。
//
// 产物：
//   apps/web/public/legacy-assets/__variants__/<width>/data/content_banner/<name>.<hash8>.webp
//   apps/web/lib/data/content-image-variants.json
//
// 用法：
//   node scripts/generate-content-image-variants.mjs
//   node scripts/generate-content-image-variants.mjs --check
//   node scripts/generate-content-image-variants.mjs --prune
const root = path.resolve(import.meta.dirname, '..');
const sourceDirectory = path.join(root, 'apps/web/public/legacy-assets/data/content_banner');
const publicDirectory = path.join(root, 'apps/web/public');
const variantsDirectory = path.join(publicDirectory, 'legacy-assets/__variants__');
const manifestPath = path.join(root, 'apps/web/lib/data/content-image-variants.json');

// 390/768/1440 覆盖移动/平板/桌面三档视口；720 精确兜住 390 视口 DPR2（358×2=716），
// 1080 兜住 390 视口 DPR3（358×3=1074）；32 只用于 LQIP，160 用于 390 DPR2 的 76px 信息流缩略图，
// 240 用于 390 DPR3（76×3=228），320 仅兜底更高 DPR。
// 质量 62 是在 390px 首屏真实总量（hero+信息流+LQIP）压到 250KB 以内的实测取值。
const widths = [32, 160, 240, 320, 390, 720, 768, 1080, 1440];
const variantWidths = widths.filter((width) => width !== 32);
const webpQuality = 62;
const imageExtensions = /\.(?:jpe?g|png|webp)$/i;

const checkOnly = process.argv.includes('--check');
const prune = process.argv.includes('--prune');

if (checkOnly && prune) {
  throw new Error('--check 与 --prune 不能同时使用。');
}

const sources = (await readdir(sourceDirectory))
  .filter((name) => imageExtensions.test(name))
  .sort((left, right) => left.localeCompare(right, 'zh-Hans-CN'));

if (sources.length === 0) {
  throw new Error(`未找到任何首页封面：${sourceDirectory}`);
}

const nextManifest = {
  generatedAt: new Date().toISOString(),
  widths,
  sources: {},
};

let generated = 0;
let skipped = 0;

for (const name of sources) {
  const sourcePath = path.join(sourceDirectory, name);
  const sourceBytes = await readFile(sourcePath);
  const hash = createHash('sha256').update(sourceBytes).digest('hex').slice(0, 8);
  const sourceStat = await stat(sourcePath);
  const metadata = await sharp(sourceBytes).metadata();
  const manifestKey = `/legacy-assets/data/content_banner/${name}`;
  const variants = {};

  for (const width of widths) {
    const relativePath = `/legacy-assets/__variants__/${width}/data/content_banner/${name}.${hash}.webp`;
    const outputPath = path.join(publicDirectory, relativePath.slice(1));
    variants[String(width)] = relativePath;

    if (checkOnly) {
      await assertVariantExists(outputPath, manifestKey, width);
      continue;
    }

    if (await isFreshVariant(outputPath, sourceStat.mtimeMs)) {
      skipped += 1;
      continue;
    }

    await mkdir(path.dirname(outputPath), { recursive: true });
    await sharp(sourceBytes)
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: webpQuality, effort: 4 })
      .toFile(outputPath);
    generated += 1;
  }

  nextManifest.sources[manifestKey] = {
    hash,
    width: metadata.width,
    height: metadata.height,
    variants,
  };
}

if (checkOnly) {
  const existingManifest = await readManifest();
  assertManifestMatches(existingManifest, nextManifest);
} else {
  await mkdir(path.dirname(manifestPath), { recursive: true });
  await writeFile(
    manifestPath,
    `${JSON.stringify(nextManifest, null, 2)}\n`,
    'utf8',
  );
}

if (prune && !checkOnly) {
  const removed = await pruneStaleVariants(nextManifest);
  if (removed > 0) {
    console.log(`已清理过期变体：${removed} 个`);
  }
}

console.log(
  checkOnly
    ? `封面变体校验通过：${sources.length} 个源 × ${widths.length} 档`
    : `封面变体生成完成：${sources.length} 个源，写入 ${generated} 个文件，跳过 ${skipped} 个已存在文件`,
);

async function assertVariantExists(outputPath, manifestKey, width) {
  try {
    await stat(outputPath);
  } catch {
    throw new Error(`缺少变体：${manifestKey} @ ${width}px（${outputPath}）`);
  }
}

async function readManifest() {
  try {
    return JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch {
    throw new Error(`缺少 manifest：${manifestPath}，请先运行 content:images:variants。`);
  }
}

function assertManifestMatches(existing, next) {
  if (JSON.stringify(existing.widths) !== JSON.stringify(next.widths)) {
    throw new Error('manifest 的宽度档位与生成脚本不一致，请重新生成变体。');
  }

  for (const [source, entry] of Object.entries(next.sources)) {
    const existingEntry = existing.sources?.[source];
    if (!existingEntry) {
      throw new Error(`manifest 缺少封面：${source}`);
    }
    if (existingEntry.hash !== entry.hash) {
      throw new Error(`封面哈希已变化，请重新生成变体：${source}`);
    }
    for (const width of next.widths) {
      if (existingEntry.variants?.[String(width)] !== entry.variants[String(width)]) {
        throw new Error(`manifest 变体映射过期：${source} @ ${width}px`);
      }
    }
  }

  for (const source of Object.keys(existing.sources ?? {})) {
    if (!next.sources[source]) {
      throw new Error(`manifest 存在已删除封面的陈旧条目：${source}`);
    }
  }
}

async function isFreshVariant(outputPath, sourceMtimeMs) {
  try {
    const outputStat = await stat(outputPath);
    return outputStat.mtimeMs >= sourceMtimeMs;
  } catch {
    return false;
  }
}

async function pruneStaleVariants(manifest) {
  const referenced = new Set();
  for (const entry of Object.values(manifest.sources)) {
    for (const relativePath of Object.values(entry.variants)) {
      referenced.add(path.join(publicDirectory, relativePath.slice(1)));
    }
  }

  let removed = 0;
  for (const width of widths) {
    const directory = path.join(variantsDirectory, String(width));
    for (const filePath of await walkFiles(directory)) {
      if (!referenced.has(filePath)) {
        await rm(filePath, { force: true });
        removed += 1;
      }
    }
  }

  return removed;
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
