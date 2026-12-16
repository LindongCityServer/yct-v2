import { NextResponse, type NextRequest } from 'next/server';
import { appBasePath } from './lib/app-paths';

const staticAssetPattern =
  /\.(?:avif|css|gif|ico|jpg|jpeg|js|json|map|png|svg|txt|webmanifest|webp|woff2?)$/i;

export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const rewrittenPathname = resolveRewrittenPathname(pathname);
  const response = rewrittenPathname
    ? NextResponse.rewrite(createRewriteUrl(request, rewrittenPathname))
    : NextResponse.next();
  const isServiceWorker = pathname.endsWith('/sw.js') || pathname === '/sw.js';
  const isAiPublicSurface = isPublicAiSurface(pathname);

  if (
    !isAiPublicSurface &&
    !isMapTileProxySurface(request) &&
    !isCacheableMapApiSurface(pathname) &&
    (isServiceWorker ||
      (!pathname.includes('/_next/static/') &&
        !pathname.includes('/_next/image') &&
        !staticAssetPattern.test(pathname)))
  ) {
    response.headers.set('Cache-Control', 'no-store, max-age=0, must-revalidate');
    response.headers.set('Pragma', 'no-cache');
  }

  return response;
}

function isPublicAiSurface(pathname: string): boolean {
  const publicApiPath = appBasePath ? `${appBasePath}/api/v1/public` : '/api/v1/public';
  const discoveryPaths = [
    appBasePath ? `${appBasePath}/robots.txt` : '/robots.txt',
    appBasePath ? `${appBasePath}/sitemap.xml` : '/sitemap.xml',
    appBasePath ? `${appBasePath}/llms.txt` : '/llms.txt',
  ];
  return (
    pathname === publicApiPath ||
    pathname.startsWith(`${publicApiPath}/`) ||
    discoveryPaths.includes(pathname)
  );
}

// 历史瓦片代理自带按版本区分的 Cache-Control/ETag，不能被全局 no-store 覆盖；
// 当前瓦片代理保持原有行为。
function isMapTileProxySurface(request: NextRequest): boolean {
  const tileProxyPath = appBasePath ? `${appBasePath}/api/map/tile-proxy` : '/api/map/tile-proxy';
  return request.nextUrl.pathname === tileProxyPath && request.nextUrl.searchParams.has('version');
}

// 地图标记与 POI 分类在 Route Handler 里自带短缓存（stale-while-revalidate），
// 不能被全局 no-store 覆盖，否则首屏每次都要重新下载几百 KB 标记。
function isCacheableMapApiSurface(pathname: string): boolean {
  return ['/api/map/markers', '/api/map/poi-categories'].some(
    (path) => pathname === `${appBasePath}${path}`,
  );
}

function resolveRewrittenPathname(pathname: string): string | undefined {
  if (!appBasePath) {
    return undefined;
  }

  if (pathname === appBasePath) {
    return '/';
  }

  if (pathname.startsWith(`${appBasePath}/`)) {
    return pathname.slice(appBasePath.length) || '/';
  }

  return undefined;
}

function createRewriteUrl(request: NextRequest, rewrittenPathname: string): URL {
  const rewriteUrl = request.nextUrl.clone();
  rewriteUrl.pathname = rewrittenPathname;
  return rewriteUrl;
}

export const config = {
  // 除静态资源外，必须排除 /_next/webpack-hmr：middleware 会打断 HMR 的
  // WebSocket Upgrade，导致客户端停在未 hydrate 状态。
  matcher: [
    '/((?!_next/static|_next/image|_next/webpack-hmr|favicon.ico|icons|legacy-assets|content-assets).*)',
  ],
};
