#!/usr/bin/env node
/**
 * 校验 Web 字体分片生成物（issue #148）。
 *
 * 口径（唯一口径）：
 * - 产物必须是「全 cmap 覆盖的分片」：每个字重的 unicode-range 并集等于源字体 cmap，
 *   码点之间不重叠；字频只影响分桶顺序，不排除任何字形；
 * - 只允许 HarmonyOS Sans SC 三个字重与 Telegraph 两个字体；
 * - `chill-jinshu-song-wide-bold` 的 woff2 在 #127 因 format 14 cmap 不合法已删除，
 *   生成目录与 CSS 中都不得出现任何 Chill woff2；
 * - 单分片 ≤120KB，生成物总体积 ≤ 源字体的 60%；
 * - 生成 CSS 不得引用原始 .ttf/.otf。
 *
 * 接线守卫：尚未把 05-fonts.generated.css 接入 layout.tsx 时（等待 #127 让出 10-base.css），
 * 允许 10-base.css 继续声明原始 @font-face；一旦接入，就必须已经从 10-base.css 移除
 * HarmonyOS / Telegraph 的整文件声明，避免整文件 TTF 继续被下载。
 *
 * 用法：node scripts/checks/verify-web-font-subsets.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const workspaceRoot = resolve(import.meta.dirname, '..', '..');
const generatedDir = join(workspaceRoot, 'apps', 'web', 'app', 'fonts', 'generated');
const manifestPath = join(generatedDir, 'manifest.json');
const generatedCssPath = join(
  workspaceRoot,
  'apps',
  'web',
  'app',
  'styles',
  '05-fonts.generated.css',
);
const baseCssPath = join(workspaceRoot, 'apps', 'web', 'app', 'styles', '10-base.css');
const layoutPath = join(workspaceRoot, 'apps', 'web', 'app', 'layout.tsx');

const MAX_CHUNK_BYTES = 120 * 1024;
/** 生成脚本的内控上限：对外口径 120KB，内控 110KB，留出安全余量。 */
const INTERNAL_MAX_CHUNK_BYTES = 110 * 1024;
const MAX_TOTAL_RATIO = 0.6;
const ALLOWED_FAMILIES = new Set([
  'HarmonyOS Sans SC',
  'Telegraph Handwriting',
  'Telegraph Dot Matrix',
]);
const FORBIDDEN_MARKER = 'chill-jinshu-song';

let passed = 0;
const failures = [];

function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
    return true;
  }
  failures.push(name);
  console.log(`❌ ${name}${detail === undefined ? '' : `：${detail}`}`);
  return false;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * 读取 TrueType/OpenType 的 cmap 码点集合。
 *
 * 只读 cmap 的解析器：优先 (3,10)/(0,4) 的
 * format 12，退化到 (3,1)/(0,3) 的 format 4；映射到 .notdef（glyph 0）的码点与 U+0000
 * 会被跳过——生成脚本同样把这两类当作「预期忽略字形」。
 */
function readFontCmapCodePoints(filePath) {
  const buffer = readFileSync(filePath);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const numTables = view.getUint16(4);
  let cmapOffset = -1;
  for (let index = 0; index < numTables; index += 1) {
    const record = 12 + index * 16;
    const tag = String.fromCharCode(
      view.getUint8(record),
      view.getUint8(record + 1),
      view.getUint8(record + 2),
      view.getUint8(record + 3),
    );
    if (tag === 'cmap') {
      cmapOffset = view.getUint32(record + 8);
      break;
    }
  }
  if (cmapOffset < 0) {
    throw new Error(`${filePath} 缺少 cmap 表`);
  }

  const numSubtables = view.getUint16(cmapOffset + 2);
  const subtables = [];
  for (let index = 0; index < numSubtables; index += 1) {
    const record = cmapOffset + 4 + index * 8;
    const platformId = view.getUint16(record);
    const encodingId = view.getUint16(record + 2);
    const subtableOffset = cmapOffset + view.getUint32(record + 4);
    if (subtableOffset + 2 > buffer.byteLength) {
      continue;
    }
    const format = view.getUint16(subtableOffset);
    if (format === 4 || format === 12) {
      subtables.push({ platformId, encodingId, format, offset: subtableOffset });
    }
  }

  // 与 fontTools getBestCmap 的优先级一致：优先完整覆盖的 Unicode 子表。
  const priority = [
    (item) => item.platformId === 3 && item.encodingId === 10,
    (item) => item.platformId === 0 && item.encodingId >= 4,
    (item) => item.platformId === 3 && item.encodingId === 1,
    (item) => item.platformId === 0,
  ];
  let selected = null;
  for (const matcher of priority) {
    selected = subtables.find(matcher);
    if (selected) {
      break;
    }
  }
  if (!selected) {
    throw new Error(`${filePath} 没有可解析的 cmap 子表（format 4/12）`);
  }

  const codePoints = new Set();
  if (selected.format === 12) {
    const numGroups = view.getUint32(selected.offset + 12);
    for (let group = 0; group < numGroups; group += 1) {
      const offset = selected.offset + 16 + group * 12;
      const startChar = view.getUint32(offset);
      const endChar = view.getUint32(offset + 4);
      const startGlyph = view.getUint32(offset + 8);
      for (let codePoint = startChar; codePoint <= endChar; codePoint += 1) {
        // U+0000 是 NULL 占位，浏览器不会渲染，生成脚本按「预期忽略字形」排除。
        if (codePoint !== 0 && startGlyph + (codePoint - startChar) !== 0) {
          codePoints.add(codePoint);
        }
      }
    }
    return codePoints;
  }

  const segCount = view.getUint16(selected.offset + 6) / 2;
  const endCodesOffset = selected.offset + 14;
  const startCodesOffset = endCodesOffset + segCount * 2 + 2;
  const idDeltaOffset = startCodesOffset + segCount * 2;
  const idRangeOffsetOffset = idDeltaOffset + segCount * 2;
  for (let segment = 0; segment < segCount; segment += 1) {
    const endCode = view.getUint16(endCodesOffset + segment * 2);
    const startCode = view.getUint16(startCodesOffset + segment * 2);
    const idDelta = view.getInt16(idDeltaOffset + segment * 2);
    const idRangeOffset = view.getUint16(idRangeOffsetOffset + segment * 2);
    for (let codePoint = startCode; codePoint <= endCode; codePoint += 1) {
      if (codePoint === 0xffff || codePoint === 0) {
        continue;
      }
      let glyphId;
      if (idRangeOffset === 0) {
        glyphId = (codePoint + idDelta) & 0xffff;
      } else {
        const glyphOffset =
          idRangeOffsetOffset + segment * 2 + idRangeOffset + (codePoint - startCode) * 2;
        if (glyphOffset + 2 > buffer.byteLength) {
          continue;
        }
        glyphId = view.getUint16(glyphOffset);
        if (glyphId !== 0) {
          glyphId = (glyphId + idDelta) & 0xffff;
        }
      }
      if (glyphId !== 0) {
        codePoints.add(codePoint);
      }
    }
  }
  return codePoints;
}

function parseUnicodeRange(value) {
  const codePoints = new Set();
  for (const token of value.split(',')) {
    const trimmed = token.trim();
    if (!trimmed) {
      continue;
    }
    const match = /^U\+([0-9A-Fa-f]+)(?:-([0-9A-Fa-f]+))?$/.exec(trimmed);
    if (!match) {
      throw new Error(`无法解析 unicode-range 片段：${trimmed}`);
    }
    const start = Number.parseInt(match[1], 16);
    const end = match[2] ? Number.parseInt(match[2], 16) : start;
    if (end < start) {
      throw new Error(`unicode-range 区间倒置：${trimmed}`);
    }
    for (let codePoint = start; codePoint <= end; codePoint += 1) {
      codePoints.add(codePoint);
    }
  }
  return codePoints;
}

function listFiles(directory, extension) {
  const collected = [];
  if (!existsSync(directory)) {
    return collected;
  }
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const target = join(directory, entry.name);
    if (entry.isDirectory()) {
      collected.push(...listFiles(target, extension));
    } else if (entry.name.endsWith(extension)) {
      collected.push(target);
    }
  }
  return collected;
}

function parseGeneratedCss(cssText) {
  const rules = [];
  const pattern = /@font-face\s*\{([^}]*)\}/g;
  let match;
  while ((match = pattern.exec(cssText)) !== null) {
    const body = match[1];
    const family = /font-family:\s*'([^']+)'/.exec(body)?.[1];
    const src = /url\('([^']+)'\)/.exec(body)?.[1];
    const weight = /font-weight:\s*([^;]+);/.exec(body)?.[1]?.trim();
    const unicodeRange = /unicode-range:\s*([^;]+);/.exec(body)?.[1]?.trim();
    rules.push({ family, src, weight, unicodeRange });
  }
  return rules;
}

function main() {
  if (!existsSync(manifestPath)) {
    check(
      '生成 manifest.json 存在',
      false,
      '请先运行 pnpm fonts:web:sync（需要 Python + fonttools）',
    );
    return;
  }
  if (!existsSync(generatedCssPath)) {
    check('生成 05-fonts.generated.css 存在', false, '请先运行 pnpm fonts:web:sync');
    return;
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const cssText = readFileSync(generatedCssPath, 'utf8');
  const rules = parseGeneratedCss(cssText);

  check('manifest 版本号可识别', manifest.version === 1, `版本 ${manifest.version}`);
  check(
    'manifest 覆盖口径为 full-cmap',
    manifest.coverage === 'full-cmap',
    `coverage=${manifest.coverage}`,
  );
  check(
    'manifest 家族白名单只有 HarmonyOS / Telegraph',
    Array.isArray(manifest.families) &&
      manifest.families.length === 3 &&
      manifest.families.every((family) => ALLOWED_FAMILIES.has(family.family)),
    '家族数量或名称不符',
  );
  check(
    'manifest.maxChunkBytes 与内控上限一致（110KB）',
    manifest.maxChunkBytes === INTERNAL_MAX_CHUNK_BYTES,
    `清单 ${manifest.maxChunkBytes}，内控 ${INTERNAL_MAX_CHUNK_BYTES}`,
  );

  const forbiddenFiles = listFiles(generatedDir, '.woff2').filter((file) =>
    file.toLowerCase().includes(FORBIDDEN_MARKER),
  );
  check('生成目录不存在任何 Chill woff2', forbiddenFiles.length === 0, forbiddenFiles.join(', '));
  check(
    '生成 CSS 不包含 Chill 规则',
    !cssText.toLowerCase().includes(FORBIDDEN_MARKER),
    '05-fonts.generated.css 出现 chill-jinshu-song',
  );
  check(
    '生成 CSS 不引用原始 TTF/OTF',
    !/\.(ttf|otf)'/i.test(cssText),
    '05-fonts.generated.css 仍引用 .ttf/.otf',
  );

  const manifestChunks = [];
  let sourceBytes = 0;
  let generatedBytes = 0;
  for (const family of manifest.families ?? []) {
    for (const weight of family.weights ?? []) {
      const sourcePath = join(workspaceRoot, weight.source.path);
      if (!existsSync(sourcePath)) {
        check(`源字体存在：${weight.source.path}`, false, '源字体被移动或删除，服务端出图会失败');
        continue;
      }
      const sourceBuffer = readFileSync(sourcePath);
      sourceBytes += sourceBuffer.length;
      const sourceOk =
        sourceBuffer.length === weight.source.bytes &&
        sha256(sourceBuffer) === weight.source.sha256;
      check(
        `${family.family} ${weight.weight} 源字体未改动`,
        sourceOk,
        '源字体 SHA-256/体积与 manifest 不一致（原始字体必须原地保留）',
      );

      let sourceCmap;
      try {
        sourceCmap = readFontCmapCodePoints(sourcePath);
      } catch (error) {
        check(`${family.family} ${weight.weight} 源字体 cmap 可解析`, false, String(error));
        continue;
      }
      check(
        `${family.family} ${weight.weight} 源字体 cmap 码点数与 manifest 一致`,
        sourceCmap.size === weight.source.cmapCodepoints,
        `字体 ${sourceCmap.size}，manifest ${weight.source.cmapCodepoints}`,
      );

      const covered = new Map();
      let weightBytes = 0;
      let weightOk = true;
      for (const chunk of weight.chunks ?? []) {
        manifestChunks.push({ ...chunk, family: family.family, weight: weight.weight });
        const chunkPath = join(generatedDir, chunk.file);
        if (!existsSync(chunkPath)) {
          check(`分片存在：${chunk.file}`, false, 'manifest 记录的分片文件缺失');
          weightOk = false;
          continue;
        }
        const stats = statSync(chunkPath);
        weightBytes += stats.size;
        if (stats.size !== chunk.bytes) {
          check(
            `分片体积与 manifest 一致：${chunk.file}`,
            false,
            `文件 ${stats.size}，清单 ${chunk.bytes}`,
          );
          weightOk = false;
        }
        if (stats.size > MAX_CHUNK_BYTES) {
          check(`分片 ≤120KB：${chunk.file}`, false, `${stats.size} 字节`);
          weightOk = false;
        }
        if (stats.size > (manifest.maxChunkBytes ?? INTERNAL_MAX_CHUNK_BYTES)) {
          check(
            `分片 ≤内控上限（110KB）：${chunk.file}`,
            false,
            `${stats.size} 字节，超过 ${manifest.maxChunkBytes ?? INTERNAL_MAX_CHUNK_BYTES}`,
          );
          weightOk = false;
        }
        if (!chunk.sha256 || sha256(readFileSync(chunkPath)) !== chunk.sha256) {
          check(
            `分片内容哈希与 manifest 一致：${chunk.file}`,
            false,
            '同尺寸损坏/被替换的文件无法靠体积发现',
          );
          weightOk = false;
        }
        const chunkCodePoints = parseUnicodeRange(chunk.unicodeRange);
        if (chunkCodePoints.size !== chunk.codepoints) {
          check(
            `分片码点数与 unicode-range 一致：${chunk.file}`,
            false,
            `range ${chunkCodePoints.size}，清单 ${chunk.codepoints}`,
          );
          weightOk = false;
        }
        for (const codePoint of chunkCodePoints) {
          covered.set(codePoint, (covered.get(codePoint) ?? 0) + 1);
        }
      }
      generatedBytes += weightBytes;

      const duplicated = [...covered.entries()].filter(([, count]) => count > 1);
      const missing = [...sourceCmap].filter((codePoint) => !covered.has(codePoint));
      const extra = [...covered.keys()].filter((codePoint) => !sourceCmap.has(codePoint));
      check(
        `${family.family} ${weight.weight} unicode-range 并集等于源字体 cmap`,
        missing.length === 0 && extra.length === 0,
        `缺少 ${missing.length} 个码点（如 ${missing
          .slice(0, 5)
          .map((item) => `U+${item.toString(16).toUpperCase()}`)
          .join(' ')}），多余 ${extra.length} 个`,
      );
      check(
        `${family.family} ${weight.weight} 分片之间不重叠`,
        duplicated.length === 0,
        `${duplicated.length} 个码点被多个分片覆盖`,
      );
      check(
        `${family.family} ${weight.weight} 分片齐全`,
        (weight.chunks ?? []).length > 0 && weightOk,
        '存在缺失或体积异常的分片',
      );
    }
  }

  const ratio = sourceBytes > 0 ? generatedBytes / sourceBytes : Number.POSITIVE_INFINITY;
  check(
    '生成物总体积 ≤ 源字体 60%',
    ratio <= MAX_TOTAL_RATIO,
    `${generatedBytes} / ${sourceBytes} = ${(ratio * 100).toFixed(1)}%`,
  );

  const cssRuleKey = (rule) => `${rule.family}|${rule.weight}|${rule.src}`;
  const manifestRuleKey = (chunk) =>
    `${chunk.family}|${chunk.weight}|../fonts/generated/${chunk.file}`;
  const cssRulesByKey = new Map(rules.map((rule) => [cssRuleKey(rule), rule]));
  const missingRules = manifestChunks.filter((chunk) => !cssRulesByKey.has(manifestRuleKey(chunk)));
  const extraRules = rules.filter(
    (rule) =>
      !manifestChunks.some((chunk) => manifestRuleKey(chunk) === cssRuleKey(rule)) ||
      !ALLOWED_FAMILIES.has(rule.family),
  );
  check(
    '生成 CSS 为每个分片各写一条 @font-face',
    missingRules.length === 0 && extraRules.length === 0,
    `缺少 ${missingRules.length} 条，多余 ${extraRules.length} 条`,
  );
  const rangeMismatch = manifestChunks.filter((chunk) => {
    const rule = cssRulesByKey.get(manifestRuleKey(chunk));
    return !rule || rule.unicodeRange !== chunk.unicodeRange;
  });
  check(
    '生成 CSS 的 unicode-range 与 manifest 一致',
    rangeMismatch.length === 0,
    `${rangeMismatch.length} 条规则与 manifest 不一致`,
  );

  // 接线守卫：layout.tsx 是否已经引入生成 CSS。
  const layoutSource = readFileSync(layoutPath, 'utf8');
  const baseCss = readFileSync(baseCssPath, 'utf8');
  const wired = /styles\/05-fonts\.generated\.css/.test(layoutSource);
  // 10-base.css 里的整文件字体声明：.ttf/.otf/.woff2 都算整文件——
  // #127 会引入整文件 woff2 兜底，只禁 ttf/otf 会让十几 MB 的整文件继续被下载。
  const wholeFileFaces = [];
  const facePattern = /@font-face\s*\{([^}]*)\}/g;
  let faceMatch;
  while ((faceMatch = facePattern.exec(baseCss)) !== null) {
    const body = faceMatch[1];
    const family =
      /font-family:\s*'([^']+)'/.exec(body)?.[1] ??
      /font-family:\s*([^;]+);/.exec(body)?.[1]?.trim();
    const src = /url\(['"]?([^'")]+)['"]?\)/.exec(body)?.[1] ?? '';
    if (!family || !ALLOWED_FAMILIES.has(family) || src.includes('/fonts/generated/')) {
      continue;
    }
    if (!/\.(ttf|otf|woff2)(\?|$)/i.test(src)) {
      continue;
    }
    wholeFileFaces.push({ family, src });
  }
  const baseDeclaresHarmony = wholeFileFaces.some((face) => face.family === 'HarmonyOS Sans SC');
  const baseDeclaresTelegraph = wholeFileFaces.some((face) => face.family.startsWith('Telegraph'));

  if (wired) {
    const importIndex = layoutSource.indexOf('styles/05-fonts.generated.css');
    const baseIndex = layoutSource.indexOf('styles/10-base.css');
    check(
      '生成 CSS 在 10-base.css 之前引入',
      importIndex >= 0 && baseIndex >= 0 && importIndex < baseIndex,
      'layout.tsx 的 import 顺序不影响收益，但会改变级联顺序',
    );
    check(
      '已接线时 10-base.css 不再声明 HarmonyOS 整文件',
      !baseDeclaresHarmony,
      '10-base.css 仍声明 HarmonyOS 整文件（ttf/otf/woff2），浏览器会继续整文件下载',
    );
    check(
      '已接线时 10-base.css 不再声明 Telegraph 整文件',
      !baseDeclaresTelegraph,
      '10-base.css 仍声明 Telegraph 整文件（ttf/otf/woff2）',
    );
  } else {
    check(
      '未接线阶段 10-base.css 保留原始 @font-face',
      baseDeclaresHarmony && baseDeclaresTelegraph,
      '尚未接入生成 CSS，却把原始字体声明删掉了，页面会掉字',
    );
    console.log(
      'ℹ️ 05-fonts.generated.css 尚未接入 layout.tsx（等待 #127 让出 10-base.css 的字体声明），本阶段只校验生成物。',
    );
  }

  console.log(
    `\n共校验 ${passed + failures.length} 项：通过 ${passed} 项，失败 ${failures.length} 项；` +
      `生成分片 ${manifestChunks.length} 个、总体积 ${(generatedBytes / 1024 / 1024).toFixed(2)}MB` +
      '（不含 Material Symbols 312,308B 与 Chill 原 OTF，两者不计入本指标）。',
  );
  if (failures.length > 0) {
    process.exit(1);
  }
}

main();
