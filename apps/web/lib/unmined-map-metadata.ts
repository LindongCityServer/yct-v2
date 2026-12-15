import type { TileZoomRange } from '@yct/contracts';
import {
  defaultUnminedTileImageFormat,
  normalizeUnminedTileImageFormat,
  type UnminedTileImageFormat,
} from './map-tile-templates';

/** `unmined.map.properties.js` 中本服务关心的字段。 */
export interface UnminedMapMetadata {
  minZoom: number | null;
  maxZoom: number | null;
  imageFormat: UnminedTileImageFormat | null;
}

const metadataCacheTtlMs = 5 * 60 * 1000;
/** 失败只短暂缓存：站点恢复后要尽快回到正确格式，又不至于每次请求都回源。 */
const metadataFailureTtlMs = 30 * 1000;
/** 与区域索引一致：源站不可达时尽快失败，不拖住地图与工作台首屏。 */
const metadataTimeoutMs = 3000;

const metadataCache = new Map<string, { expiresAt: number; value: UnminedMapMetadata | null }>();
const pendingMetadata = new Map<string, Promise<UnminedMapMetadata | null>>();

/**
 * 读取 uNmINeD 静态站元信息（缩放范围与瓦片图片格式）。
 *
 * `imageFormat` 决定瓦片模板的扩展名：站点用 webp 重新导出后，
 * 模板必须跟着变成 `.webp`。结果按站点缓存 5 分钟、失败结果只缓存 30 秒，
 * 并合并并发请求，避免每张瓦片都回源读一次 properties。
 */
export async function readUnminedMapMetadata(baseUrl: string): Promise<UnminedMapMetadata | null> {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) {
    return null;
  }

  const cached = metadataCache.get(normalized);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const pending = pendingMetadata.get(normalized);
  if (pending) {
    return pending;
  }

  const task = fetchUnminedMapMetadata(normalized)
    .then((value) => {
      metadataCache.set(normalized, {
        expiresAt: Date.now() + (value ? metadataCacheTtlMs : metadataFailureTtlMs),
        value,
      });
      return value;
    })
    .finally(() => {
      pendingMetadata.delete(normalized);
    });

  pendingMetadata.set(normalized, task);
  return task;
}

/** 显式配置优先，其次跟随站点 `imageFormat`，最后回退历史默认 jpeg。 */
export function pickUnminedTileImageFormat(
  configured: string | null | undefined,
  metadata: UnminedMapMetadata | null,
): UnminedTileImageFormat {
  return (
    normalizeUnminedTileImageFormat(configured) ??
    metadata?.imageFormat ??
    defaultUnminedTileImageFormat
  );
}

/** properties 缺少缩放字段或区间非法时返回 undefined，交给前端不限层级。 */
export function zoomRangeFromMetadata(
  metadata: UnminedMapMetadata | null,
): TileZoomRange | undefined {
  if (!metadata || metadata.minZoom === null || metadata.maxZoom === null) {
    return undefined;
  }
  if (metadata.minZoom > metadata.maxZoom) {
    return undefined;
  }

  return { maxZoom: metadata.maxZoom, minZoom: metadata.minZoom };
}

function normalizeBaseUrl(baseUrl: string): string | null {
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    return url.toString().endsWith('/') ? url.toString() : `${url.toString()}/`;
  } catch {
    return null;
  }
}

async function fetchUnminedMapMetadata(baseUrl: string): Promise<UnminedMapMetadata | null> {
  try {
    const response = await fetch(new URL('unmined.map.properties.js', baseUrl), {
      cache: 'no-store',
      signal: AbortSignal.timeout(metadataTimeoutMs),
    });
    if (!response.ok) {
      return null;
    }

    const source = await response.text();
    return {
      minZoom: readNumberProperty(source, 'minZoom'),
      maxZoom: readNumberProperty(source, 'maxZoom'),
      imageFormat: normalizeUnminedTileImageFormat(readStringProperty(source, 'imageFormat')),
    };
  } catch {
    return null;
  }
}

function readNumberProperty(source: string, propertyName: string): number | null {
  const match = new RegExp(`${propertyName}:\\s*(-?\\d+)`).exec(source);
  return match ? Number.parseInt(match[1] ?? '', 10) : null;
}

function readStringProperty(source: string, propertyName: string): string | null {
  const match = new RegExp(`${propertyName}:\\s*"([^"]+)"`).exec(source);
  return match?.[1] ?? null;
}
