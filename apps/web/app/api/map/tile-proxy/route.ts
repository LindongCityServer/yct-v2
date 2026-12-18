import { NextRequest, NextResponse } from 'next/server';
import {
  createHistoryTileEmptyResponse,
  createHistoryTileHeaders,
  isHistoryTileInCoverage,
  parseMapHistoryVersions,
} from '../../../../lib/map-history';
import {
  buildUnminedTileTemplate,
  fillMapTileTemplate,
  type MapTileProxySource,
} from '../../../../lib/map-tile-templates';
import { resolveTileImageResponse } from '../../../../lib/tile-image-response';
import {
  createTileResponseHeaders,
  emptyTileCacheControl,
  isTileCoordinateWithinBounds,
  isTileZoomWithinBounds,
  transparentTilePng,
} from '../../../../lib/tile-proxy-policy';
import {
  pickUnminedTileImageFormat,
  readUnminedMapMetadata,
} from '../../../../lib/unmined-map-metadata';
import { readRuntimeConfig } from '../../../../lib/runtime-config';

export const dynamic = 'force-dynamic';

const tileCoordinatePattern = /^-?\d+$/;
/** 上游瓦片超时：避免源站无响应时请求长期占住 Node 进程，拖慢工作台与地图打开。 */
const upstreamTileTimeoutMs = 10_000;

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const z = readTileCoordinate(searchParams.get('z'));
  const x = readTileCoordinate(searchParams.get('x'));
  const y = readTileCoordinate(searchParams.get('y'));
  const xd = readTileCoordinate(searchParams.get('xd')) ?? x;
  const yd = readTileCoordinate(searchParams.get('yd')) ?? y;
  const versionParam = searchParams.get('version');

  // version 一旦出现就必须按历史版本处理：非法或已下架也不能回退到当前瓦片。
  if (versionParam !== null) {
    if (!z || !x || !y || !xd || !yd) {
      return createHistoryTileEmptyResponse(null, 'invalid-coordinate');
    }
    return respondHistoryTile(versionParam, { z, x, y, xd, yd });
  }

  const source = readTileSource(searchParams.get('source'));
  if (!source || !z || !x || !y || !xd || !yd) {
    return NextResponse.json(
      {
        meta: {
          status: 'error',
          message: '瓦片请求缺少有效参数：需要 source、z、x、y（可选 xd、yd）。',
        },
      },
      { status: 400, headers: { 'Cache-Control': emptyTileCacheControl } },
    );
  }

  // uNmINeD 坐标允许负数，只拒绝超出合理量级的构造请求。
  if (
    !isTileZoomWithinBounds(z) ||
    ![x, y, xd, yd].every((coordinate) => isTileCoordinateWithinBounds(coordinate))
  ) {
    return NextResponse.json(
      { meta: { status: 'error', message: '瓦片坐标超出允许范围。' } },
      { status: 400, headers: { 'Cache-Control': emptyTileCacheControl } },
    );
  }

  const template = await resolveSourceTemplate(source);
  if (!template) {
    return NextResponse.json(
      { meta: { status: 'not_configured', message: '瓦片代理源尚未配置。' } },
      { status: 404, headers: { 'Cache-Control': emptyTileCacheControl } },
    );
  }

  const upstreamUrl = fillMapTileTemplate(template, { z, x, y, xd, yd });

  try {
    const upstreamResponse = await fetch(upstreamUrl, {
      cache: 'no-store',
      signal: AbortSignal.timeout(upstreamTileTimeoutMs),
    });
    if (upstreamResponse.status === 404 || upstreamResponse.status === 204) {
      return createTransparentTileResponse('not-found');
    }

    if (!upstreamResponse.ok || !upstreamResponse.body) {
      return createTransparentTileResponse(`upstream-${upstreamResponse.status}`);
    }

    const image = await resolveTileImageResponse(upstreamResponse);
    if (!image) {
      return createTransparentTileResponse('invalid-content-type');
    }

    return new Response(image.body, {
      status: 200,
      headers: createUpstreamTileHeaders(image.contentType, upstreamResponse.headers),
    });
  } catch {
    return createTransparentTileResponse('upstream-unavailable');
  }
}

const historyVersionIdPattern = /^[a-z0-9-]{1,64}$/;

async function respondHistoryTile(
  versionParam: string,
  coordinates: { z: string; x: string; y: string; xd: string; yd: string },
): Promise<Response> {
  const versionId = versionParam.trim();
  if (!historyVersionIdPattern.test(versionId)) {
    return createHistoryTileEmptyResponse(null, 'invalid-version');
  }

  const version = parseMapHistoryVersions(readRuntimeConfig().tileHistoryVersions).versions.find(
    (item) => item.id === versionId,
  );
  if (!version) {
    return createHistoryTileEmptyResponse(versionId, 'unknown-version');
  }
  if (version.status === 'archived') {
    return createHistoryTileEmptyResponse(versionId, 'archived-version');
  }

  // 手工构造 URL 也必须遵守版本声明的缩放与覆盖范围，避免代理被用来抓取上游任意瓦片。
  const tileZoom = Number(coordinates.z);
  const tileX = Number(coordinates.x);
  const tileZ = Number(coordinates.y);
  if (
    !Number.isSafeInteger(tileZoom) ||
    !Number.isSafeInteger(tileX) ||
    !Number.isSafeInteger(tileZ)
  ) {
    return createHistoryTileEmptyResponse(versionId, 'invalid-coordinate');
  }
  const minZoom = Math.min(version.zoomRange.minZoom, version.zoomRange.maxZoom);
  const maxZoom = Math.max(version.zoomRange.minZoom, version.zoomRange.maxZoom);
  if (tileZoom < minZoom || tileZoom > maxZoom) {
    return createHistoryTileEmptyResponse(versionId, 'zoom-out-of-range');
  }
  if (!isHistoryTileInCoverage(tileX, tileZ, tileZoom, version.coverage)) {
    return createHistoryTileEmptyResponse(versionId, 'out-of-coverage');
  }

  const upstreamUrl = fillMapTileTemplate(version.tileTemplate, coordinates);

  try {
    const upstreamResponse = await fetch(upstreamUrl, {
      cache: 'no-store',
      signal: AbortSignal.timeout(upstreamTileTimeoutMs),
    });
    if (upstreamResponse.status === 404 || upstreamResponse.status === 204) {
      return createHistoryTileEmptyResponse(versionId, 'not-found');
    }

    if (!upstreamResponse.ok || !upstreamResponse.body) {
      return createHistoryTileEmptyResponse(versionId, `upstream-${upstreamResponse.status}`);
    }

    const image = await resolveTileImageResponse(upstreamResponse);
    if (!image) {
      return createHistoryTileEmptyResponse(versionId, 'invalid-content-type');
    }

    return new Response(image.body, {
      status: 200,
      headers: createHistoryTileHeaders(versionId, {
        contentType: image.contentType,
        upstreamEtag: upstreamResponse.headers.get('etag'),
      }),
    });
  } catch {
    return createHistoryTileEmptyResponse(versionId, 'upstream-unavailable');
  }
}

function readTileSource(value: string | null): MapTileProxySource | null {
  if (value === 'fresh-http' || value === 'safe-https-static' || value === 'unmined-static') {
    return value;
  }

  return null;
}

function readTileCoordinate(value: string | null): string | null {
  const normalized = value?.trim();
  if (!normalized || !tileCoordinatePattern.test(normalized)) {
    return null;
  }

  return normalized;
}

async function resolveSourceTemplate(source: MapTileProxySource): Promise<string | null> {
  const config = readRuntimeConfig();

  if (source === 'fresh-http') {
    return config.tileFreshHttpTemplate ?? null;
  }

  if (source === 'safe-https-static') {
    return config.tileSafeHttpsStaticTemplate ?? null;
  }

  if (source === 'unmined-static') {
    if (!config.unminedMapBaseUrl) {
      return null;
    }
    // 代理自己也要跟随站点 imageFormat，否则 webp 站点经代理会全是 404。
    const metadata = await readUnminedMapMetadata(config.unminedMapBaseUrl);
    return buildUnminedTileTemplate(
      config.unminedMapBaseUrl,
      pickUnminedTileImageFormat(config.unminedTileFormat, metadata),
    );
  }

  return null;
}

function createUpstreamTileHeaders(contentType: string, upstreamHeaders: Headers): Headers {
  return createTileResponseHeaders({
    contentType,
    etag: upstreamHeaders.get('etag'),
    lastModified: upstreamHeaders.get('last-modified'),
  });
}

function createEmptyTileResponseHeaders(emptyReason: string): Headers {
  return createTileResponseHeaders({
    contentType: 'image/png',
    cacheControl: emptyTileCacheControl,
    emptyReason,
  });
}

function createTransparentTileResponse(emptyReason: string): Response {
  return new Response(transparentTilePng, {
    status: 200,
    headers: createEmptyTileResponseHeaders(emptyReason),
  });
}
