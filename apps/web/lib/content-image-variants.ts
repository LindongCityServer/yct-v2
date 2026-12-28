import { appBasePath } from './app-paths';
import manifest from './data/content-image-variants.json';

/** 与 scripts/generate-content-image-variants.mjs 的产物结构保持一致。 */
export interface ContentImageVariantManifestEntry {
  hash: string;
  width?: number;
  height?: number;
  variants: Record<string, string>;
}

export interface ContentImageVariantManifest {
  generatedAt: string;
  widths: number[];
  sources: Record<string, ContentImageVariantManifestEntry>;
}

export interface ContentImageVariantEntry {
  width: number;
  src: string;
}

export interface ContentImageVariantOptions {
  /** 测试或多站点部署时可注入 manifest；默认使用仓库内生成的 manifest。 */
  manifest?: ContentImageVariantManifest;
  /** 默认取构建期的 NEXT_PUBLIC_YCT_BASE_PATH。 */
  basePath?: string;
}

// 首期只治理首页封面目录，其他站内图片仍走原有链路。
const contentBannerPrefix = '/legacy-assets/data/content_banner/';
const lqipWidth = 32;

const defaultManifest = manifest as ContentImageVariantManifest;

/**
 * 返回指定宽度的静态 WebP 变体地址。来源不在首页封面目录、缺档或路径不合法时返回
 * undefined，调用方应保持原有图片行为，避免发出必然 404 的请求。
 */
export function buildContentImageVariantSrc(
  src: string,
  width: number,
  options: ContentImageVariantOptions = {},
): string | undefined {
  const key = toContentImageKey(src, resolveBasePath(options));
  if (!key) {
    return undefined;
  }

  const entry = (options.manifest ?? defaultManifest).sources[key];
  const variant = entry?.variants[String(width)];
  if (!variant) {
    return undefined;
  }

  return toPublicUrl(variant, resolveBasePath(options));
}

/**
 * 生成升序、去重的 srcSet。32px 只用于 LQIP，永远不进入前景 srcSet。
 */
export function buildContentImageSrcSet(
  src: string,
  widths: readonly number[],
  options: ContentImageVariantOptions = {},
): string | undefined {
  const entries = resolveContentImageVariants(src, widths, options);
  if (entries.length === 0) {
    return undefined;
  }

  return entries.map((entry) => `${entry.src} ${entry.width}w`).join(', ');
}

/** 用于 ProgressiveImage 选择最小前景档与 LQIP 档。 */
export function resolveContentImageVariants(
  src: string,
  widths: readonly number[],
  options: ContentImageVariantOptions = {},
): ContentImageVariantEntry[] {
  const key = toContentImageKey(src, resolveBasePath(options));
  if (!key) {
    return [];
  }

  const entry = (options.manifest ?? defaultManifest).sources[key];
  if (!entry) {
    return [];
  }

  const uniqueWidths = [...new Set(widths)]
    .filter((width) => Number.isInteger(width) && width > 0 && width !== lqipWidth)
    .sort((left, right) => left - right);

  // 生成时用 withoutEnlargement，超过源图宽度的档位会被压到源图实际宽度；
  // 因此 srcSet 的 w 必须写实际像素，否则浏览器会按虚高描述符选择，甚至把同一张图列成多个 w。
  const sourceWidth = entry.width;
  const seenWidths = new Set<number>();
  const entries: ContentImageVariantEntry[] = [];

  for (const width of uniqueWidths) {
    const variant = entry.variants[String(width)];
    if (!variant) {
      continue;
    }

    const actualWidth = sourceWidth ? Math.min(width, sourceWidth) : width;
    if (seenWidths.has(actualWidth)) {
      continue;
    }
    seenWidths.add(actualWidth);
    entries.push({ width: actualWidth, src: toPublicUrl(variant, resolveBasePath(options)) });
  }

  return entries;
}

/** 首页封面的预生成 32px LQIP；没有变体时返回 undefined，由调用方回退占位接口。 */
export function resolveContentImageLqipSrc(
  src: string,
  options: ContentImageVariantOptions = {},
): string | undefined {
  return buildContentImageVariantSrc(src, lqipWidth, options);
}

function resolveBasePath(options: ContentImageVariantOptions): string {
  return options.basePath ?? appBasePath;
}

/**
 * 把调用方传入的展示地址归一成 manifest 的 source key。
 * 只接受 content_banner 下的本地路径；远程 URL、SVG、data/blob 与已优化地址一律拒绝。
 */
function toContentImageKey(src: string, basePath: string): string | undefined {
  const trimmed = src.trim();
  if (!trimmed || !trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return undefined;
  }
  if (/\.svg(?:[?#]|$)/i.test(trimmed) || trimmed.includes('/_next/image')) {
    return undefined;
  }

  let pathname: string;
  try {
    // 用固定 origin 解析，顺带去掉查询串与 hash，并保留百分号编码。
    pathname = new URL(trimmed, 'https://yct.local').pathname;
  } catch {
    return undefined;
  }

  const withoutBasePath =
    basePath && (pathname === basePath || pathname.startsWith(`${basePath}/`))
      ? pathname.slice(basePath.length) || '/'
      : pathname;
  const decoded = safeDecodeURIComponent(withoutBasePath);

  return decoded.startsWith(contentBannerPrefix) ? decoded : undefined;
}

/** manifest 里存的是解码后的文件系统相对路径，输出 URL 时按段重新编码。 */
function toPublicUrl(variantPath: string, basePath: string): string {
  const normalized = variantPath.startsWith('/') ? variantPath : `/${variantPath}`;
  const encoded = normalized
    .split('/')
    .map((segment, index) => (index === 0 ? '' : encodeURIComponent(segment)))
    .join('/');

  return basePath ? `${basePath}${encoded}` : encoded;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
