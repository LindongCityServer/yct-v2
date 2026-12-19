import type { TileZoomRange } from '@yct/contracts';
import {
  buildMapTileUrl,
  getMapTileIndex,
  getMapTileZoom,
  mapTileDefaultView,
} from './map-tile-coordinates';
import {
  buildUnminedTileTemplate,
  defaultUnminedTileImageFormat,
  normalizeUnminedTileImageFormat,
  readTileTemplateImageFormat,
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
/** 预热失败后的重试间隔：一次抖动不应让整个进程生命周期都没有 preload。 */
const metadataWarmRetryDelayMs = 30 * 1000;
/** 与区域索引一致：源站不可达时尽快失败，不拖住地图与工作台首屏。 */
const metadataTimeoutMs = 3000;
/**
 * 预热专用的超时预算：预热不在请求链路上，可以用更宽的预算。
 * 3 秒是给按需路径的上限，启动期事件循环繁忙时预热很容易撞上它，
 * 于是把「站点其实能用」误判成失败（#169 的 jpeg 404 回归就是这么来的）。
 */
const metadataWarmTimeoutMs = 10_000;
/** 元信息读不到时直接探测一张真实瓦片的扩展名，失败也不能拖住后台。 */
const metadataFormatProbeTimeoutMs = 2000;

interface UnminedMapMetadataCacheEntry {
  expiresAt: number;
  fetchedAt: number;
  value: UnminedMapMetadata | null;
}

interface UnminedTileFormatProbeEntry {
  expiresAt: number;
  value: UnminedTileImageFormat | null;
}

interface UnminedMapMetadataStore {
  cache: Map<string, UnminedMapMetadataCacheEntry>;
  pending: Map<string, Promise<UnminedMapMetadata | null>>;
  formatProbeCache: Map<string, UnminedTileFormatProbeEntry>;
  formatProbePending: Map<string, Promise<UnminedTileImageFormat | null>>;
  warmRetryTimers: Map<string, ReturnType<typeof setTimeout>>;
}

/**
 * instrumentation 与 Route/Page 在构建产物里可能被拆成不同的模块实例（standalone 尤其明显），
 * 模块级 `Map` 不会共享，导致 `/map` 的 peek 永远读不到启动预热的结果。
 * 用 `Symbol.for` 挂到 `globalThis`，保证同一进程内所有实例读写同一份缓存。
 */
const metadataStoreKey = Symbol.for('yct.unmined-map-metadata.store.v1');

function getMetadataStore(): UnminedMapMetadataStore {
  const host = globalThis as typeof globalThis & {
    [key: symbol]: UnminedMapMetadataStore | undefined;
  };
  const existing = host[metadataStoreKey];
  if (existing) {
    return existing;
  }
  const created: UnminedMapMetadataStore = {
    cache: new Map(),
    formatProbeCache: new Map(),
    formatProbePending: new Map(),
    pending: new Map(),
    warmRetryTimers: new Map(),
  };
  host[metadataStoreKey] = created;
  return created;
}

export interface UnminedMapMetadataPeek {
  /** 最近一次成功/失败缓存的值；从未预热时为 null。 */
  value: UnminedMapMetadata | null;
  /** 距最近一次回源的时间；从未预热时为 null。 */
  ageMs: number | null;
  /** 缓存已过期或从未预热；调用方不应据此等待网络。 */
  stale: boolean;
}

/**
 * 只读内存快照：同步返回，不发请求、不 await。
 *
 * SSR（`/map` 的 page.tsx）只允许用这个函数读取元信息，避免 properties 探测把
 * HTML TTFB 拉长到秒级；数据由 `warmUnminedMapMetadata` 在启动阶段后台预热。
 */
export function peekUnminedMapMetadata(baseUrl: string): UnminedMapMetadataPeek {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) {
    return { ageMs: null, stale: true, value: null };
  }

  const cached = getMetadataStore().cache.get(normalized);
  if (!cached) {
    return { ageMs: null, stale: true, value: null };
  }

  const now = Date.now();
  return {
    ageMs: Math.max(0, now - cached.fetchedAt),
    stale: cached.expiresAt <= now,
    value: cached.value,
  };
}

/**
 * 启动预热：后台刷新元信息，成功才写缓存。
 *
 * 预热与按需读取完全解耦：预热有自己的超时预算，失败**不写负缓存**、也不占用按需读取的
 * pending。否则一次启动期抖动就会让 `/api/map/tile-providers` 在 30 秒内读不到格式，
 * 回退成错误的扩展名（生产表现为整层瓦片 404）。
 */
export function warmUnminedMapMetadata(baseUrl: string): Promise<void> {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) {
    return Promise.resolve();
  }
  return warmMetadata(normalized);
}

async function warmMetadata(normalized: string): Promise<void> {
  const value = await fetchUnminedMapMetadata(normalized, metadataWarmTimeoutMs);
  if (value) {
    writeMetadataCache(normalized, value);
    clearWarmRetry(normalized);
    return;
  }
  scheduleWarmRetry(normalized);
}

/** 失败后 30 秒重试；同一站点只保留一个定时器，避免请求抖动堆积。 */
function scheduleWarmRetry(normalized: string): void {
  const store = getMetadataStore();
  if (store.warmRetryTimers.has(normalized)) {
    return;
  }
  const timer = setTimeout(() => {
    store.warmRetryTimers.delete(normalized);
    void warmMetadata(normalized);
  }, metadataWarmRetryDelayMs) as ReturnType<typeof setTimeout> & { unref?: () => void };
  timer.unref?.();
  store.warmRetryTimers.set(normalized, timer);
}

function clearWarmRetry(normalized: string): void {
  const store = getMetadataStore();
  const timer = store.warmRetryTimers.get(normalized);
  if (!timer) {
    return;
  }
  clearTimeout(timer);
  store.warmRetryTimers.delete(normalized);
}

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

  const store = getMetadataStore();
  const cached = store.cache.get(normalized);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const pending = store.pending.get(normalized);
  if (pending) {
    return pending;
  }

  const task = fetchUnminedMapMetadata(normalized, metadataTimeoutMs)
    .then((value) => {
      writeMetadataCache(normalized, value);
      return value;
    })
    .finally(() => {
      store.pending.delete(normalized);
    });

  store.pending.set(normalized, task);
  return task;
}

function writeMetadataCache(normalized: string, value: UnminedMapMetadata | null): void {
  const now = Date.now();
  getMetadataStore().cache.set(normalized, {
    expiresAt: now + (value ? metadataCacheTtlMs : metadataFailureTtlMs),
    fetchedAt: now,
    value,
  });
}

/** 探测顺序：uNmINeD 新导出的默认格式在前；三者只会有一个存在。 */
const tileFormatProbeOrder: UnminedTileImageFormat[] = ['webp', 'png', 'jpeg'];

/**
 * 元信息读不到时，直接探测站点真实瓦片的扩展名。
 *
 * 回退格式不能凭空写死：静态站重新导出成 webp 后，写死 jpeg 会让整层瓦片 404。
 * 这里按地图默认中心取一张真实瓦片，并发的三次探测只会命中一个真实格式，
 * 结果按站点缓存，正常路径（元信息可用）不会走到这里。
 */
export async function probeUnminedTileImageFormat(
  baseUrl: string,
): Promise<UnminedTileImageFormat | null> {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) {
    return null;
  }

  const store = getMetadataStore();
  const cached = store.formatProbeCache.get(normalized);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const pending = store.formatProbePending.get(normalized);
  if (pending) {
    return pending;
  }

  const task = probeTileFormat(normalized)
    .then((value) => {
      store.formatProbeCache.set(normalized, {
        expiresAt: Date.now() + (value ? metadataCacheTtlMs : metadataFailureTtlMs),
        value,
      });
      return value;
    })
    .finally(() => {
      store.formatProbePending.delete(normalized);
    });

  store.formatProbePending.set(normalized, task);
  return task;
}

async function probeTileFormat(baseUrl: string): Promise<UnminedTileImageFormat | null> {
  const zoom = getMapTileZoom(mapTileDefaultView.zoom);
  const tileX = getMapTileIndex(mapTileDefaultView.centerX, zoom);
  const tileZ = getMapTileIndex(mapTileDefaultView.centerZ, zoom);
  const results = await Promise.all(
    tileFormatProbeOrder.map(async (format) => {
      const url = buildMapTileUrl(buildUnminedTileTemplate(baseUrl, format), zoom, tileX, tileZ);
      try {
        const response = await fetch(url, {
          cache: 'no-store',
          signal: AbortSignal.timeout(metadataFormatProbeTimeoutMs),
        });
        await response.body?.cancel();
        return response.ok ? format : null;
      } catch {
        return null;
      }
    }),
  );

  return results.find((format): format is UnminedTileImageFormat => format !== null) ?? null;
}

/**
 * 显式配置优先，其次跟随站点 `imageFormat`，最后用调用方给出的回退格式。
 *
 * 回退默认仍是 jpeg（历史行为），但服务端与 SSR 都会先尝试更可靠的来源：
 * 真实瓦片探测结果、或较新瓦片源模板的扩展名，避免生产环境的 webp 站点回退成 jpeg。
 */
export function pickUnminedTileImageFormat(
  configured: string | null | undefined,
  metadata: UnminedMapMetadata | null,
  fallback: UnminedTileImageFormat = defaultUnminedTileImageFormat,
): UnminedTileImageFormat {
  return normalizeUnminedTileImageFormat(configured) ?? metadata?.imageFormat ?? fallback;
}

export interface UnminedTileFormatResolutionInput {
  baseUrl: string | null | undefined;
  configured: string | null | undefined;
  /** 元信息读不到时的扩展名提示：较新瓦片源模板，默认已经是 `.webp`。 */
  hintTemplate?: string | null;
  metadata: UnminedMapMetadata | null;
}

/**
 * 服务端（Provider 与瓦片代理）的格式解析：显式配置 > 站点 properties > 真实瓦片探测 >
 * 扩展名提示 > jpeg。
 *
 * 预热或 properties 读取失败时不能直接回退 jpeg：生产静态站已用 webp 导出，
 * 写死 jpeg 会让整层瓦片 404、底图约 34 秒不可用（#169）。
 */
export async function resolveUnminedTileImageFormat(
  input: UnminedTileFormatResolutionInput,
): Promise<UnminedTileImageFormat> {
  const configured = normalizeUnminedTileImageFormat(input.configured);
  if (configured) {
    return configured;
  }
  if (input.metadata?.imageFormat) {
    return input.metadata.imageFormat;
  }

  const probed = input.baseUrl ? await probeUnminedTileImageFormat(input.baseUrl) : null;
  return (
    probed ??
    readTileTemplateImageFormat(input.hintTemplate) ??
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

async function fetchUnminedMapMetadata(
  baseUrl: string,
  timeoutMs: number,
): Promise<UnminedMapMetadata | null> {
  try {
    const response = await fetch(new URL('unmined.map.properties.js', baseUrl), {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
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
