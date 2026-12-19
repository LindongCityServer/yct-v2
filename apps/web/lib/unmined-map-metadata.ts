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
/** 预热失败后的重试间隔：一次抖动不应让整个进程生命周期都没有 preload。 */
const metadataWarmRetryDelayMs = 30 * 1000;
/** 与区域索引一致：源站不可达时尽快失败，不拖住地图与工作台首屏。 */
const metadataTimeoutMs = 3000;

interface UnminedMapMetadataCacheEntry {
  expiresAt: number;
  fetchedAt: number;
  value: UnminedMapMetadata | null;
}

interface UnminedMapMetadataStore {
  cache: Map<string, UnminedMapMetadataCacheEntry>;
  pending: Map<string, Promise<UnminedMapMetadata | null>>;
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
 * 启动预热：复用 `readUnminedMapMetadata` 的 TTL 与并发合并，后台刷新元信息。
 *
 * 返回的 Promise 只用于让 instrumentation 设定启动等待预算；失败按现有负缓存重试，
 * 调用方也可以完全不 await（fire-and-forget），不影响 SSR 读取内存 peek。
 */
export function warmUnminedMapMetadata(baseUrl: string): Promise<void> {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) {
    return Promise.resolve();
  }
  return warmMetadata(normalized);
}

async function warmMetadata(normalized: string): Promise<void> {
  const value = await readUnminedMapMetadata(normalized);
  if (value) {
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
    const cached = store.cache.get(normalized);
    if (cached?.value === null) {
      // 负缓存与重试间隔同为 30s，定时器可能早于 TTL 到期几毫秒；先清掉失败缓存再回源。
      store.cache.delete(normalized);
    }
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

  const task = fetchUnminedMapMetadata(normalized)
    .then((value) => {
      const now = Date.now();
      store.cache.set(normalized, {
        expiresAt: now + (value ? metadataCacheTtlMs : metadataFailureTtlMs),
        fetchedAt: now,
        value,
      });
      return value;
    })
    .finally(() => {
      store.pending.delete(normalized);
    });

  store.pending.set(normalized, task);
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
