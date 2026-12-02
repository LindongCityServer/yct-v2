/**
 * 校验 CGo OpenMap 城市运营单位的近似 wordmark 种子。
 *
 * 这些字标由我们按公开资料描制（不是官方素材），会进入导视牌「运营单位标志」元素；
 * 这里保证种子结构、SVG 安全限制与 logo 裁剪框在入库前就是合法的。
 * 2026-12-02 起允许「只提供 logoSvg + 中英文名」的种子（由统一版式自动拼版），
 * 免费图标（simple-icons CC0）可以先用上，不必等完整字标。
 *
 * 运行：pnpm operator:wordmarks:check
 */
import { cgoCityOperatorWordmarkSeeds } from '../../apps/web/lib/data/cgo-city-operator-wordmarks';
import {
  createOperatorProfileFromSeed,
  findBuiltinOperatorBrand,
  sanitizeOperatorSvgSource,
} from '../../apps/web/lib/metro-operator-brand';

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail?: string) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function parseViewBox(value: string): { width: number; height: number } | null {
  const match = /\bviewBox\s*=\s*"([^"]+)"/u.exec(value);
  if (!match) {
    return null;
  }
  const parts = match[1]!
    .trim()
    .split(/[\s,]+/u)
    .map((item) => Number(item));
  if (parts.length !== 4 || parts.some((item) => !Number.isFinite(item))) {
    return null;
  }
  const [, , width, height] = parts as [number, number, number, number];
  if (width <= 0 || height <= 0) {
    return null;
  }
  return { width, height };
}

function main() {
  console.log('── 1. CGo OpenMap 运营单位近似 wordmark 种子 ─────');

  check('种子列表可读', Array.isArray(cgoCityOperatorWordmarkSeeds));
  if (!Array.isArray(cgoCityOperatorWordmarkSeeds)) {
    return;
  }

  const seenIds = new Set<string>();
  for (const seed of cgoCityOperatorWordmarkSeeds) {
    const label = seed.id || '(缺少 id)';
    check(
      `${label}：id 合法且唯一`,
      /^[a-z0-9][a-z0-9-]{2,60}$/u.test(seed.id) && !seenIds.has(seed.id),
    );
    seenIds.add(seed.id);
    check(`${label}：公司全称非空`, Boolean(seed.name?.trim()));
    check(
      `${label}：来源/近似说明已填写`,
      typeof seed.sourceNote === 'string' && seed.sourceNote.trim().length > 0,
      '请补充官方来源或描制依据，便于后续复核与上游交接',
    );

    const hasWordmark = typeof seed.wordmarkSvg === 'string' && seed.wordmarkSvg.trim().length > 0;
    const hasLogo = typeof seed.logoSvg === 'string' && seed.logoSvg.trim().length > 0;
    check(`${label}：至少提供 wordmarkSvg 或 logoSvg`, hasWordmark || hasLogo);
    if (hasWordmark) {
      const sanitized = sanitizeOperatorSvgSource(seed.wordmarkSvg!);
      check(
        `${label}：wordmark SVG 通过安全检查`,
        sanitized.ok,
        sanitized.ok ? undefined : sanitized.message,
      );
      let viewBox: { width: number; height: number } | null = null;
      if (sanitized.ok) {
        viewBox = parseViewBox(sanitized.svg);
        check(`${label}：wordmark SVG 带合法 viewBox`, Boolean(viewBox));
        check(
          `${label}：wordmark 文字 / 单色图形使用 currentColor`,
          sanitized.svg.includes('currentColor') || /(?:fill|stroke)\s*=\s*"#/u.test(sanitized.svg),
        );
      }
      if (seed.wordmarkLogoBox) {
        const box = seed.wordmarkLogoBox;
        check(`${label}：logo 裁剪框为正向尺寸`, box.width > 0 && box.height > 0);
        if (viewBox) {
          check(
            `${label}：logo 裁剪框在 viewBox 范围内`,
            box.x >= 0 &&
              box.y >= 0 &&
              box.x + box.width <= viewBox.width + 0.5 &&
              box.y + box.height <= viewBox.height + 0.5,
            `viewBox ${viewBox.width}×${viewBox.height}，裁剪框 ${box.x},${box.y} ${box.width}×${box.height}`,
          );
        }
      }
    }
    if (hasLogo) {
      const sanitized = sanitizeOperatorSvgSource(seed.logoSvg!);
      check(
        `${label}：logoSvg 通过安全检查`,
        sanitized.ok,
        sanitized.ok ? undefined : sanitized.message,
      );
      if (sanitized.ok) {
        check(`${label}：logoSvg 带合法 viewBox`, Boolean(parseViewBox(sanitized.svg)));
        check(`${label}：logoSvg 使用 currentColor`, sanitized.svg.includes('currentColor'));
      }
      check(
        `${label}：提供 logoSvg 时中英文品牌名完整`,
        Boolean(seed.name?.trim()) && Boolean((seed.wordmarkNameEn ?? seed.nameEn)?.trim()),
      );
    }

    // 无论哪种来源，最终生成的完整 wordmark 必须通过同一套 SVG 安全检查。
    try {
      const composed = createOperatorProfileFromSeed(seed);
      const composedSanitized = sanitizeOperatorSvgSource(composed.wordmark.svg);
      check(
        `${label}：生成的完整 wordmark 通过安全检查`,
        composedSanitized.ok,
        composedSanitized.ok ? undefined : composedSanitized.message,
      );
    } catch (error) {
      check(`${label}：生成的完整 wordmark 不抛异常`, false, String(error));
    }

    const matched = findBuiltinOperatorBrand(seed.name);
    check(
      `${label}：公司全称能命中内置品牌目录`,
      matched?.id === seed.id,
      matched ? `命中了 ${matched.id}` : 'OpenMap company 全称与 name 不一致时不会使用该字标',
    );
    for (const alias of seed.aliases ?? []) {
      check(`${label}：别名「${alias}」能命中`, findBuiltinOperatorBrand(alias)?.id === seed.id);
    }
  }

  console.log('');
  console.log(`通过 ${passed}，失败 ${failed}（种子 ${cgoCityOperatorWordmarkSeeds.length} 条）`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main();
