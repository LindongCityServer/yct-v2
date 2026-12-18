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

// 瓦片代理自带按成功/缺图/故障分级的 Cache-Control，不能被全局 no-store 覆盖。
// 这里必须匹配整个 tile-proxy 路径（不只 version 历史模式），否则正常瓦片的 max-age=300 不生效。
export function isMapTileProxySurface(request: NextRequest): boolean {
  const tileProxyPath = appBasePath ? `${appBasePath}/api/map/tile-proxy` : '/api/map/tile-proxy';
  return request.nextUrl.pathname === tileProxyPath;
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
