import { networkInterfaces } from 'node:os';
import { createReleaseManifest } from '../../scripts/release-manifest.mjs';

const rawBasePath = process.env.NEXT_PUBLIC_YCT_BASE_PATH ?? process.env.YCT_BASE_PATH ?? '';
const normalizedBasePath = normalizeBasePath(rawBasePath);
const releaseManifest = createReleaseManifest({
  buildId: process.env.NEXT_PUBLIC_YCT_BUILD_ID ?? process.env.YCT_BUILD_ID,
  requirePreparedRelease: process.env.YCT_REQUIRE_PREPARED_RELEASE === 'true',
});

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // 玩家别名等由部署环境提供，不能把打包机的运行数据追踪进 standalone。
  outputFileTracingExcludes: { '/*': ['.yct-data/**/*', '../../.yct-data/**/*'] },
  reactStrictMode: true,
  // Next 16 默认拦截局域网 IP 对 /_next 资源与 HMR 的跨源请求。
  // 自动收集本机网卡 IPv4，并允许用 YCT_DEV_ORIGINS（逗号分隔）追加其他主机。
  allowedDevOrigins: resolveAllowedDevOrigins(),
  images: {
    // LQIP 阶梯使用 32/64/128/256/512/1024；512 与 1024 需要显式加入允许宽度。
    deviceSizes: [512, 640, 750, 828, 1024, 1080, 1200, 1920, 2048, 3840],
    // 远程内容图只放行已知来源，避免把优化器变成开放图片代理。
    remotePatterns: [
      { protocol: 'https', hostname: 'minotar.net' },
      { protocol: 'https', hostname: 'mc-heads.net' },
      { protocol: 'https', hostname: 'shangxiaoguan.top' },
      { protocol: 'https', hostname: '**.shangxiaoguan.top' },
    ],
  },
  poweredByHeader: false,
  // sharp 是原生模块：交给 Node 运行时直接 require，避免被打进 server bundle。
  serverExternalPackages: ['@resvg/resvg-js', 'sharp'],
  assetPrefix: normalizedBasePath || undefined,
  env: {
    NEXT_PUBLIC_YCT_BASE_PATH: normalizedBasePath,
    NEXT_PUBLIC_YCT_RELEASE_VERSION: releaseManifest.currentVersion,
    YCT_RELEASE_MANIFEST: JSON.stringify(releaseManifest),
  },
  async headers() {
    const serviceWorkerHeaders = [
      {
        key: 'Cache-Control',
        value: 'no-store, max-age=0, must-revalidate',
      },
      {
        key: 'Pragma',
        value: 'no-cache',
      },
      {
        key: 'Expires',
        value: '0',
      },
    ];

    const securityHeaders = [
      {
        key: 'X-Content-Type-Options',
        value: 'nosniff',
      },
      {
        key: 'Referrer-Policy',
        value: 'strict-origin-when-cross-origin',
      },
      {
        // 站点会被 FluentOS / KJ OS 跨站 iframe 嵌入，不能使用 X-Frame-Options
        // 的 DENY / SAMEORIGIN；点击劫持防护交给白名单化的 frame-ancestors。
        key: 'Content-Security-Policy',
        value: buildContentSecurityPolicy(),
      },
    ];
    if (process.env.NODE_ENV === 'production') {
      securityHeaders.push({
        key: 'Strict-Transport-Security',
        value: 'max-age=31536000; includeSubDomains',
      });
    }

    return [
      {
        // 全站安全响应头：HSTS 只在生产构建注入，避免本地 http 调试被升级。
        source: '/(.*)',
        headers: securityHeaders,
      },
      {
        source: '/sw.js',
        headers: serviceWorkerHeaders,
      },
      {
        source: '/:path*/sw.js',
        headers: serviceWorkerHeaders,
      },
    ];
  },
};

export default nextConfig;

/**
 * 保守 CSP：只声明不影响现有页面资源的四条指令。
 *
 * - `frame-ancestors`：白名单化跨站嵌入宿主，替代会破坏 iframe 的 X-Frame-Options；
 * - `base-uri` / `object-src`：收紧 <base> 注入与插件内容；
 * - `upgrade-insecure-requests` 仅生产启用，避免本地 http 调试被强制升级。
 *
 * 刻意不写 `default-src` / `script-src`：本仓大量内联样式、外部地图与图片源，
 * 盲加 script-src 会直接打挂页面，需要单独的兼容性评估。
 */
function buildContentSecurityPolicy() {
  const configuredEmbedOrigins = (process.env.NEXT_PUBLIC_YCT_EMBED_HOST_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  // 与 embedded-hosts 适配器保持一致：配置了就用配置值，否则用两个内置宿主。
  const embedOrigins =
    configuredEmbedOrigins.length > 0
      ? configuredEmbedOrigins
      : ['https://yoyopan1115.github.io', 'https://kj.sgguo.com'];
  const frameAncestors = [...new Set(["'self'", ...embedOrigins])].join(' ');
  const directives = [`frame-ancestors ${frameAncestors}`, "base-uri 'self'", "object-src 'none'"];
  if (process.env.NODE_ENV === 'production') {
    directives.push('upgrade-insecure-requests');
  }
  return directives.join('; ');
}

function resolveAllowedDevOrigins() {
  const configured = (process.env.YCT_DEV_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  // 本机用 127.0.0.1 / localhost 访问时也要允许 dev 资源与 HMR，
  // 否则 Next 会拒绝 HMR WebSocket，页面可能停在未 hydrate 状态。
  const localOrigins = ['localhost', '127.0.0.1'];
  const localAddresses = Object.values(networkInterfaces())
    .flat()
    .filter(
      (address) =>
        address && !address.internal && (address.family === 'IPv4' || address.family === 4),
    )
    .map((address) => address.address)
    .filter((address) => !address.startsWith('169.254.'));

  return [...new Set([...localOrigins, ...configured, ...localAddresses])];
}

function normalizeBasePath(value) {
  const trimmed = value.trim().replace(/\/+$/g, '');
  if (!trimmed || trimmed === '/') {
    return '';
  }

  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}
