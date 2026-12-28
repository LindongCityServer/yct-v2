'use client';

import { useEffect, useRef, useState, type ImgHTMLAttributes } from 'react';
import { appBasePath, appPath } from '../lib/app-paths';
import {
  resolveContentImageLqipSrc,
  resolveContentImageVariants,
  type ContentImageVariantEntry,
} from '../lib/content-image-variants';
import { buildProgressiveImageOptimizerSrc } from '../lib/progressive-image-source';

type ProgressiveImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & {
  /**
   * 首屏前景图的最大展示宽度。设置后前景图改走 Next 优化器，避免直接下载原图；
   * 来源不可优化时仍回退到原始地址。
   */
  maxDisplayWidth?: number;
  /**
   * 首页封面的预生成响应式宽度。命中 manifest 时优先使用静态 WebP 变体并生成
   * srcSet，此时忽略 maxDisplayWidth，避免把原图交给运行时优化器。
   */
  responsiveWidths?: readonly number[];
  /**
   * 可选的自定义低清占位图。不传时使用站内低清占位接口生成 32px 快照。
   */
  placeholderSrc?: string;
  /** 是否在低清快照阶段显示右上角加载图标；头像等小图可关闭。 */
  showStatus?: boolean;
  /**
   * 越靠后的轮播项先不请求低清快照，等真正激活后再加载。
   * 首页 hero 一次会渲染多张，全部提前请求会把优化器与带宽打满。
   */
  deferPlaceholder?: boolean;
  /**
   * 是否允许走 Next 图片优化器。后台预览未发布投稿图时必须关闭：
   * 优化器内部取图不带管理员会话，会在图片路由上得到 404。
   */
  optimize?: boolean;
  /**
   * 非激活轮播项不加载前景大图，只保留 32px 静态占位；激活后再请求响应式变体。
   * 轮播项都在同一视口区域内，仅靠 loading="lazy" 无法阻止全部图片提前下载。
   */
  deferForeground?: boolean;
  src: string;
};

// 每一级都是上一级的两倍；取最后 3 档时，第一级天然是第二级的一半。
const ladderWidths = [32, 64, 128, 256, 512, 1024];
const maxLadderLevels = 3;
const maxPreviewWidth = 1024;
// 低清首档固定用 32px，保证占位请求本身足够小、生成足够快。
const firstPlaceholderWidth = 32;

/**
 * 内容图片的多级 LQIP 渐进加载：
 *
 * 1. 先用 32px 快照占位，并立即显示；
 * 2. 图片接近视口后，按渲染尺寸依次预加载 1–2 档中间分辨率（128 / 256 / 384 / 640 / 1080）；
 *   每一档就绪后就替换背景层，缩小“32px 直接跳原图”的落差；
 * 3. 原图始终通过原生 loading/decoding 正常加载，解码完成后覆盖背景层。
 *
 * 低清首档走站内 /api/image-placeholder，直接读本地文件并缓存，避免 Next 优化器
 * 在冷缓存时为生成缩略图去抓完整原图（大图会 7 秒超时并直接 500）。
 * 中间档仍走 Next 优化器；任意一档失败后立即停止，不连续触发多次超时请求。
 */
export function ProgressiveImage({
  className,
  decoding = 'async',
  deferForeground = false,
  deferPlaceholder = false,
  loading,
  maxDisplayWidth,
  onError,
  onLoad,
  optimize = true,
  placeholderSrc,
  responsiveWidths,
  showStatus = true,
  sizes,
  src,
  srcSet: explicitSrcSet,
  style,
  ...props
}: Readonly<ProgressiveImageProps>) {
  const imageRef = useRef<HTMLImageElement>(null);
  const loadedSrcRef = useRef<string | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

  // 首页封面命中预生成变体时，前景、srcSet 与低清占位都不再触碰原图。
  const responsiveEntries = responsiveWidths?.length
    ? resolveContentImageVariants(src, responsiveWidths)
    : [];
  const responsiveSrcSet =
    responsiveEntries.length > 0
      ? responsiveEntries.map((entry) => `${entry.src} ${entry.width}w`).join(', ')
      : undefined;
  const responsiveSrc = responsiveEntries[0]?.src;
  // 变体请求失败时退回原始地址重试一次，避免破图。
  const [responsiveFallbackSrc, setResponsiveFallbackSrc] = useState<string | null>(null);
  const responsiveFailed = responsiveFallbackSrc === src;
  const ladderBaseSrc = responsiveFailed ? src : (responsiveSrc ?? src);
  const responsiveLqipSrc = responsiveSrc ? resolveContentImageLqipSrc(src) : undefined;
  // 缺 32px 静态 LQIP 时退回最小静态变体：非激活轮播项仍只加载变体，不回退整张原图。
  const staticLqipSrc = responsiveLqipSrc ?? responsiveSrc;
  const [placeholder, setPlaceholder] = useState<{ src: string; url?: string }>(() => ({
    src,
    url: deferPlaceholder ? undefined : (placeholderSrc ?? staticLqipSrc),
  }));

  // 前景图使用展示宽度的优化图；无法优化时保持原图，避免出现必然 400 的请求。
  // optimize=false 时禁用优化器；静态变体优先于运行时优化器；非激活轮播项不加载大图。
  const optimizerSrc =
    optimize && !responsiveSrc && maxDisplayWidth && !deferForeground
      ? buildProgressiveImageOptimizerSrc(src, maxDisplayWidth)
      : undefined;
  // 优化器运行时失败（域名未放行、上游超时等）时退回原图重试一次，避免主图直接破图。
  const [optimizerFallbackSrc, setOptimizerFallbackSrc] = useState<string | null>(null);
  const fallbackSrc = optimizerFallbackSrc === src ? src : (optimizerSrc ?? src);
  const deferredForegroundSrc =
    staticLqipSrc ?? buildPlaceholderSrc(src, firstPlaceholderWidth);
  const foregroundSrc = deferForeground
    ? (responsiveFailed ? fallbackSrc : (deferredForegroundSrc ?? fallbackSrc))
    : responsiveSrc && !responsiveFailed
      ? responsiveSrc
      : fallbackSrc;
  const foregroundSrcSet =
    responsiveFailed || deferForeground ? undefined : responsiveSrcSet;
  const foregroundSizes = foregroundSrcSet ? (sizes ?? '100vw') : sizes;
  const loaded = loadedSrc === foregroundSrc;
  // SSR 阶段没有渲染尺寸，先给自定义占位或静态 32px 变体；挂载后再换成阶梯的第一档。
  const initialPlaceholder = deferPlaceholder
    ? undefined
    : (placeholderSrc ?? staticLqipSrc);
  const commitLoaded = () => {
    loadedSrcRef.current = foregroundSrc;
    setLoadedSrc(foregroundSrc);
  };
  // src 切换时不要短暂沿用上一张图的高清占位。
  const placeholderUrl = loaded
    ? undefined
    : placeholder.src === src
      ? placeholder.url
      : initialPlaceholder;

  useEffect(() => {
    const image = imageRef.current;
    if (!image) {
      return undefined;
    }

    if (loadedSrcRef.current === foregroundSrc) {
      return undefined;
    }

    // 命中缓存的图片不会再触发 load，挂载后同步一次并跳过分级预加载。
    if (image.complete && image.naturalWidth > 0) {
      loadedSrcRef.current = foregroundSrc;
      setLoadedSrc(foregroundSrc);
      return undefined;
    }

    // 非激活轮播项等激活后（deferPlaceholder 变为 false）再请求低清快照。
    if (deferPlaceholder || deferForeground) {
      return undefined;
    }

    const widths = resolveLadderWidths(image);
    let cancelled = false;
    let observer: IntersectionObserver | undefined;

    const startLadder = () => {
      // 命中预生成静态变体时，中间档直接走 WebP 变体，不再调用运行时图片优化器。
      const staticLadder = resolveStaticLadderSrcs(responsiveEntries, image);
      if (staticLadder.length > 0) {
        let staticIndex = 0;
        const loadNextStatic = () => {
          if (
            cancelled ||
            staticIndex >= staticLadder.length ||
            loadedSrcRef.current === foregroundSrc
          ) {
            return;
          }

          const nextUrl = staticLadder[staticIndex++];
          const preloader = new Image();
          preloader.decoding = 'async';
          preloader.onload = () => {
            if (cancelled || loadedSrcRef.current === foregroundSrc) {
              return;
            }
            setPlaceholder({ src, url: nextUrl });
            loadNextStatic();
          };
          preloader.onerror = () => {
            // 任意一档失败就停止，避免连续失败请求。
          };
          preloader.src = nextUrl;
        };

        loadNextStatic();
        return;
      }

      if (!optimize) {
        return;
      }
      let index = 0;
      const loadNext = () => {
        if (cancelled || index >= widths.length || loadedSrcRef.current === foregroundSrc) {
          return;
        }

        const width = widths[index++];
        const nextUrl = buildProgressiveImageOptimizerSrc(ladderBaseSrc, width);
        if (!nextUrl) {
          return;
        }

        const preloader = new Image();
        preloader.decoding = 'async';
        preloader.onload = () => {
          if (cancelled || loadedSrcRef.current === foregroundSrc) {
            return;
          }
          setPlaceholder({ src, url: nextUrl });
          loadNext();
        };
        preloader.onerror = () => {
          // 任意一档失败就停止；继续请求只会让同一张图反复触发服务端超时。
        };
        preloader.src = nextUrl;
      };

      loadNext();
    };

    const loadFirstPlaceholder = () => {
      const firstUrl =
        placeholderSrc ??
        staticLqipSrc ??
        buildPlaceholderSrc(ladderBaseSrc, firstPlaceholderWidth);
      if (!firstUrl) {
        startLadder();
        return;
      }

      const first = new Image();
      first.decoding = 'async';
      first.onload = () => {
        if (cancelled || loadedSrcRef.current === foregroundSrc) {
          return;
        }
        setPlaceholder({ src, url: firstUrl });
        startLadder();
      };
      first.onerror = () => {
        // 占位不可用时不再尝试中间档；前景变体继续加载，不回退原图。
        if (!cancelled) {
          setPlaceholder({ src, url: undefined });
        }
      };
      first.src = firstUrl;
    };

    const start = () => {
      observer?.disconnect();
      observer = undefined;
      loadFirstPlaceholder();
    };

    if (loading === 'lazy' && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            start();
          }
        },
        { rootMargin: '200px' },
      );
      observer.observe(image);
    } else {
      start();
    }

    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [
    deferForeground,
    deferPlaceholder,
    foregroundSrc,
    ladderBaseSrc,
    loading,
    optimize,
    placeholderSrc,
    responsiveSrcSet,
    src,
    staticLqipSrc,
  ]);

  // React 的 onError 只能覆盖 hydration 之后的失败；如果首屏前景变体在 hydration 前已经
  // 404，浏览器会停在 broken image。挂载后补一次 complete && naturalWidth === 0 探测，
  // 让 SSR 首屏前景失败也能切回原图；非激活项的 32px LQIP 失败不回退原图。
  useEffect(() => {
    const image = imageRef.current;
    if (!image || !image.complete || image.naturalWidth !== 0) {
      return;
    }

    if (!deferForeground && responsiveSrc && !responsiveFailed) {
      setResponsiveFallbackSrc(src);
      return;
    }
    if (optimizerSrc && foregroundSrc !== src && optimizerFallbackSrc !== src) {
      setOptimizerFallbackSrc(src);
    }
  }, [
    deferForeground,
    foregroundSrc,
    optimizerFallbackSrc,
    optimizerSrc,
    responsiveFailed,
    responsiveSrc,
    src,
  ]);

  return (
    <>
      <img
        {...props}
        ref={imageRef}
        className={['yct-progressive-image', loaded ? 'is-loaded' : '', className]
          .filter(Boolean)
          .join(' ')}
        decoding={decoding}
        loading={loading}
        sizes={foregroundSizes}
        src={foregroundSrc}
        srcSet={foregroundSrcSet ?? explicitSrcSet}
        style={
          placeholderUrl
            ? {
                ...style,
                backgroundImage: `url("${placeholderUrl}")`,
                backgroundPosition: 'center',
                backgroundRepeat: 'no-repeat',
                backgroundSize: 'cover',
              }
            : style
        }
        onError={(event) => {
          // 仅当前景静态变体失败时才退回原图；非激活轮播项的 32px LQIP 失败不再回退原图，
          // 等切换为激活项后自然改请求响应式变体，避免把整张原图拉下来。
          if (!deferForeground && responsiveSrc && !responsiveFailed) {
            setResponsiveFallbackSrc(src);
            return;
          }
          // 优化地址失败时先退回原图重试；原图也失败才按加载失败处理。
          if (optimizerSrc && foregroundSrc !== src && optimizerFallbackSrc !== src) {
            setOptimizerFallbackSrc(src);
            return;
          }
          commitLoaded();
          onError?.(event);
        }}
        onLoad={(event) => {
          const image = event.currentTarget;
          // 等浏览器真正解码完再移除低清层，避免高分辨率图尚未上屏时闪一下底色。
          if (typeof image.decode === 'function') {
            void image.decode().then(commitLoaded).catch(commitLoaded);
          } else {
            commitLoaded();
          }
          onLoad?.(event);
        }}
      />
      {showStatus && placeholderUrl ? (
        <span className="yct-progressive-status" aria-hidden="true">
          <span className="material-symbols-outlined">progress_activity</span>
        </span>
      ) : null}
    </>
  );
}

/**
 * 根据图片实际渲染宽度，从 32/64/128/256/512/1024 里取最后 3 档。
 * 因为每一档都是上一档的两倍，第一档天然是第二档的一半。
 */
function resolveLadderWidths(image: HTMLImageElement): number[] {
  const renderedWidth = image.clientWidth || image.getBoundingClientRect().width || 640;
  const targetWidth = Math.min(
    Math.max(renderedWidth * (window.devicePixelRatio || 1), ladderWidths[0]),
    2048,
  );
  const eligible = ladderWidths.filter(
    (width) =>
      width > firstPlaceholderWidth && width <= Math.min(targetWidth * 0.9, maxPreviewWidth),
  );

  return eligible.slice(-maxLadderLevels);
}

/**
 * 预生成静态变体的阶梯：按渲染尺寸取不超过上限的最后 3 档，直接复用 WebP 变体。
 * 没有任何一档落在上限内时，至少保留最小前景档，保证非激活/小视口也有静态占位。
 */
function resolveStaticLadderSrcs(
  entries: readonly ContentImageVariantEntry[],
  image: HTMLImageElement,
): string[] {
  if (entries.length === 0) {
    return [];
  }

  const renderedWidth = image.clientWidth || image.getBoundingClientRect().width || 640;
  const targetWidth = Math.min(
    Math.max(renderedWidth * (window.devicePixelRatio || 1), ladderWidths[0]),
    2048,
  );
  // 变体宽度本身就是精确档位，直接取不超过渲染目标与预览上限的档，再保留最后 3 档。
  const eligible = entries.filter((entry) => entry.width <= Math.min(targetWidth, maxPreviewWidth));
  const chosen = eligible.length > 0 ? eligible.slice(-maxLadderLevels) : entries.slice(0, 1);

  return chosen.map((entry) => entry.src);
}

/**
 * 低清首档：走站内占位接口，服务端直接读本地文件并缓存。
 */
function buildPlaceholderSrc(src: string, width: number): string | undefined {
  if (!src.startsWith('/') || src.startsWith('//')) {
    return undefined;
  }
  if (/\.svg(?:[?#]|$)/i.test(src) || src.includes('/_next/image')) {
    return undefined;
  }

  const params = new URLSearchParams({
    url: toOptimizerSource(src),
    w: String(width),
  });
  return appPath(`/api/image-placeholder?${params.toString()}`);
}

function toOptimizerSource(src: string): string {
  if (
    src.startsWith('/') &&
    appBasePath &&
    (src === appBasePath || src.startsWith(`${appBasePath}/`))
  ) {
    return src.slice(appBasePath.length) || '/';
  }

  return src;
}
