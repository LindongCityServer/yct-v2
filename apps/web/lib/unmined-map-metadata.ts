import type { TileZoomRange } from '@yct/contracts';
import { detectImageMimeType } from './image-signature';
import {
  buildUnminedTileTemplate,
  defaultUnminedTileImageFormat,
  fillMapTileTemplate,
  normalizeUnminedTileImageFormat,
  type UnminedTileImageFormat,
} from './map-tile-templates';

/** `unmined.map.properties.js` 中本服务关心的字段。 */
export interface UnminedMapMetadata {
  minZoom: number | null;
  maxZoom: number | null;
  imageFormat: UnminedTileImageFormat | null;
}

export type UnminedTileFormatSource =
  | 'configured'
  | 'probe'
  | 'last-success'
  | 'declared'
  | 'unresolved';

/** 瓦片格式选型结果；`last-success` / `declared` 都表示本轮探测全失败后的兜底。 */
export interface UnminedTileFormatResolution {
  format: UnminedTileImageFormat | null;
  source: UnminedTileFormatSource;
  /** 本轮实际尝试过的候选格式，便于日志、测试与线上排查。 */
  attempted: UnminedTileImageFormat[];
}

export interface ResolveUnminedTileFormatOptions {
  /** 用户点击重试时绕过 30 秒失败负缓存。 */
  force?: boolean;
  /** 单次候选探测上限，默认 1.2s。 */
  probeTimeoutMs?: number;
  /** 整条候选链的总预算，默认 2.5s。 */
  probeBudgetMs?: number;
  /** 测试用时钟；生产默认 Date.now。 */
  now?: () => number;
}

interface RawUnminedMapMetadata extends UnminedMapMetadata {
  /** 探测坐标需要，但不属于对外元信息，避免改变既有 deepEqual 契约。 */
  defaultZoom: number | null;
  centerX: number | null;
  centerZ: number | null;
}

const metadataCacheTtlMs = 5 * 60 * 1000;
/** 失败只短暂缓存：站点恢复后要尽快回到正确格式，又不至于每次请求都回源。 */
const metadataFailureTtlMs = 30 * 1000;
/** 与区域索引一致：源站不可达时尽快失败，不拖住地图与工作台首屏。 */
const metadataTimeoutMs = 3000;
/** 预热失败后的重试间隔：一次抖动不应让整个进程生命周期都没有 preload。 */
const metadataWarmRetryDelayMs = 30 * 1000;
/**
 * 预热专用的超时预算：预热不在请求链路上，可以用更宽的预算。
 * 3 秒是给按需路径的上限，启动期事件循环繁忙时预热很容易撞上它，
 * 于是把「站点其实能用」误判成失败（#169 的 jpeg 404 回归就是这么来的）。
 */
const metadataWarmTimeoutMs = 10_000;

interface UnminedMapMetadataCacheEntry {
  expiresAt: number;
  fetchedAt: number;
  value: RawUnminedMapMetadata | null;
}

interface UnminedMapMetadataStore {
  cache: Map<string, UnminedMapMetadataCacheEntry>;
  pending: Map<string, Promise<RawUnminedMapMetadata | null>>;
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

/**
 * 候选链固定按线上实测顺序排列：上游只导出 webp 时 jpeg/png 都会 404。
 * 有探测结果时用它替代“未知格式 → jpeg”的单点回退；全失败时仍由现有
 * pick 调用方保留历史 jpeg 默认，真正的不盲退留给后续 degraded PR。
 */
const tileFormatCandidates: readonly UnminedTileImageFormat[] = ['webp', 'jpeg', 'png'];
/** 单次探测上限与整链总预算，避免 177 张瓦片各自等待。 */
const tileFormatProbeTimeoutMs = 1200;
const tileFormatProbeBudgetMs = 2500;
/** 探测成功沿用 5 分钟；全部候选失败（含上次成功兜底）只负缓存 30 秒。 */
const tileFormatCacheTtlMs = metadataCacheTtlMs;
const tileFormatFailureTtlMs = 30 * 1000;
/** 与前端 `buildVisibleTiles` 保持一致：uNmINeD 瓦片 256 像素，`xd/yd` 每 10 张分组。 */
const unminedTileSize = 256;
const unminedTileGroupSize = 10;

const formatResolutionCache = new Map<
  string,
  { expiresAt: number; resolution: UnminedTileFormatResolution }
>();
const pendingFormatResolution = new Map<string, Promise<UnminedTileFormatResolution>>();
/** 进程内记住每个站点最后一次探测成功的格式，供本轮候选链全失败时兜底。 */
const lastSuccessfulFormat = new Map<string, UnminedTileImageFormat>();

/**
 * 读取 uNmINeD 静态站元信息（缩放范围与瓦片图片格式）。
 *
 * `imageFormat` 决定瓦片模板的扩展名：站点用 webp 重新导出后，
 * 模板必须跟着变成 `.webp`。properties 没有声明格式（或声明了未知格式），
 * 甚至 properties 本身 5xx/超时时，都会按 webp → jpeg → png 探测真实瓦片，
 * 用探测结果替代直接盲退 jpeg；只有 properties 和三种候选瓦片全部不可达
 * 才返回 null。探测全失败但站点可达时返回 `imageFormat: null`，现有
 * `pickUnminedTileImageFormat` 仍保留历史 jpeg 默认，真正进入 degraded 由后续 PR 接入。
 * 结果按站点缓存 5 分钟、失败结果只缓存 30 秒，并合并并发请求。
 */
export async function readUnminedMapMetadata(baseUrl: string): Promise<UnminedMapMetadata | null> {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) {
    return null;
  }

  const raw = await readRawUnminedMapMetadata(normalized);

  // properties 读不到（5xx/超时/404）时不能早退，否则 tile-proxy 仍会盲退 jpeg。
  // buildProbeTile 会在缺少中心点时退回 (0,0)，仍然能探到真实可用的 webp。
  // 显式配置优先且必须能绕过探测；这里读取同一条环境变量，保证旧调用方
  // （tile-providers / tile-proxy）不改代码也能获得止血能力。
  // properties 声明的格式也走候选链校验：声明与实际文件不一致时以探测结果为准。
  const resolution = await resolveUnminedTileImageFormat(
    normalized,
    process.env.YCT_UNMINED_TILE_FORMAT,
  );

  // 站点连 properties 和三种候选瓦片都不可达时保持旧契约返回 null；
  // 只要有任一候选可用（含上次成功兜底），就必须把真实格式交给上层。
  if (!raw && resolution.source === 'unresolved') {
    return null;
  }

  return {
    imageFormat: resolution.format,
    maxZoom: raw?.maxZoom ?? null,
    minZoom: raw?.minZoom ?? null,
  };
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
 * 预热与按需读取完全解耦：预热有自己的 10 秒预算，失败**不写负缓存**、也不占用按需读取的
 * pending，更不会写入 #158 格式解析的 30 秒失败结论。否则一次启动期抖动就会让
 * `/api/map/tile-providers` 在 30 秒内读不到格式，回退成错误的扩展名（生产表现为整层瓦片 404）。
 * 预热成功后写入的同一份 properties 会被随后的按需 `resolveUnminedTileImageFormat` 复用。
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
 * 解析 uNmINeD 瓦片格式：显式配置优先，否则按 webp → jpeg → png 依次短超时探测。
 *
 * 探测成功缓存 5 分钟；全部候选失败只负缓存 30 秒，随后允许重试。
 * 若该站点曾经探测成功过，则用上次成功的格式兜底，避免短暂抖动把整层底图打空。
 * 返回值中的 `unresolved` 供上层进入 degraded；当前旧调用方尚未消费该状态，
 * 因此全失败时仍会走现有 jpeg 默认，不在本 PR 内伪装成已修复。
 */
export async function resolveUnminedTileImageFormat(
  baseUrl: string,
  configured: string | null | undefined,
  options: ResolveUnminedTileFormatOptions = {},
): Promise<UnminedTileFormatResolution> {
  const configuredFormat = normalizeUnminedTileImageFormat(configured);
  if (configuredFormat) {
    return { attempted: [], format: configuredFormat, source: 'configured' };
  }

  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) {
    return { attempted: [], format: null, source: 'unresolved' };
  }

  const now = options.now ?? Date.now;
  const cached = formatResolutionCache.get(normalized);
  if (!options.force && cached && cached.expiresAt > now()) {
    return cached.resolution;
  }

  const pending = pendingFormatResolution.get(normalized);
  if (pending) {
    return pending;
  }

  const task = probeUnminedTileImageFormat(normalized, options)
    .then((resolution) => {
      // 只有探测成功才长缓存；沿用上次成功格式仍算本轮探测失败，30 秒后重试。
      const ttl = resolution.source === 'probe' ? tileFormatCacheTtlMs : tileFormatFailureTtlMs;
      formatResolutionCache.set(normalized, {
        expiresAt: now() + ttl,
        resolution,
      });
      return resolution;
    })
    .finally(() => {
      pendingFormatResolution.delete(normalized);
    });

  pendingFormatResolution.set(normalized, task);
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

async function readRawUnminedMapMetadata(
  normalizedBaseUrl: string,
): Promise<RawUnminedMapMetadata | null> {
  const store = getMetadataStore();
  const cached = store.cache.get(normalizedBaseUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const pending = store.pending.get(normalizedBaseUrl);
  if (pending) {
    return pending;
  }

  const task = fetchUnminedMapMetadata(normalizedBaseUrl)
    .then((value) => {
      writeMetadataCache(normalizedBaseUrl, value);
      return value;
    })
    .finally(() => {
      store.pending.delete(normalizedBaseUrl);
    });

  store.pending.set(normalizedBaseUrl, task);
  return task;
}

function writeMetadataCache(normalized: string, value: RawUnminedMapMetadata | null): void {
  const now = Date.now();
  getMetadataStore().cache.set(normalized, {
    expiresAt: now + (value ? metadataCacheTtlMs : metadataFailureTtlMs),
    fetchedAt: now,
    value,
  });
}

async function fetchUnminedMapMetadata(
  baseUrl: string,
  timeoutMs = metadataTimeoutMs,
): Promise<RawUnminedMapMetadata | null> {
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
      defaultZoom: readNumberProperty(source, 'defaultZoom'),
      centerX: readNumberProperty(source, 'centerX'),
      centerZ: readNumberProperty(source, 'centerZ'),
    };
  } catch {
    return null;
  }
}

async function probeUnminedTileImageFormat(
  baseUrl: string,
  options: ResolveUnminedTileFormatOptions,
): Promise<UnminedTileFormatResolution> {
  const now = options.now ?? Date.now;
  const metadata = await readRawUnminedMapMetadata(baseUrl);
  const probeTile = buildProbeTile(metadata);
  const budgetMs = options.probeBudgetMs ?? tileFormatProbeBudgetMs;
  const perAttemptMs = options.probeTimeoutMs ?? tileFormatProbeTimeoutMs;
  const deadline = now() + budgetMs;
  const attempted: UnminedTileImageFormat[] = [];

  for (const format of tileFormatCandidates) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) {
      break;
    }

    attempted.push(format);
    const available = await probeTileUrl(
      baseUrl,
      format,
      probeTile,
      Math.min(perAttemptMs, remainingMs),
    );
    if (available) {
      lastSuccessfulFormat.set(baseUrl, format);
      return { attempted, format, source: 'probe' };
    }
  }

  const lastSuccess = lastSuccessfulFormat.get(baseUrl);
  if (lastSuccess) {
    return { attempted, format: lastSuccess, source: 'last-success' };
  }

  // 没有历史成功记录时，properties 自己声明的格式仍可作为最后兜底；
  // 但绝不能再把“未知格式”直接当成 jpeg。
  if (metadata?.imageFormat) {
    return { attempted, format: metadata.imageFormat, source: 'declared' };
  }

  return { attempted, format: null, source: 'unresolved' };
}

/**
 * 用 properties 的默认缩放与中心点推导一张真实存在的瓦片，避免拿地图外的 (0,0)
 * 误判格式不可用。properties 读不到时才退回原点。
 */
function buildProbeTile(metadata: RawUnminedMapMetadata | null): {
  z: number;
  x: number;
  y: number;
  xd: number;
  yd: number;
} {
  let zoom = metadata?.defaultZoom ?? 0;
  if (
    metadata?.minZoom !== null &&
    metadata?.minZoom !== undefined &&
    metadata.maxZoom !== null &&
    metadata.maxZoom !== undefined &&
    metadata.minZoom <= metadata.maxZoom
  ) {
    zoom = Math.max(metadata.minZoom, Math.min(metadata.maxZoom, zoom));
  }

  const scale = 2 ** zoom;
  const tileX = Math.floor(((metadata?.centerX ?? 0) * scale) / unminedTileSize);
  const tileY = Math.floor(((metadata?.centerZ ?? 0) * scale) / unminedTileSize);
  return {
    x: tileX,
    xd: Math.floor(tileX / unminedTileGroupSize),
    y: tileY,
    yd: Math.floor(tileY / unminedTileGroupSize),
    z: zoom,
  };
}

async function probeTileUrl(
  baseUrl: string,
  format: UnminedTileImageFormat,
  tile: { z: number; x: number; y: number; xd: number; yd: number },
  timeoutMs: number,
): Promise<boolean> {
  const url = fillMapTileTemplate(buildUnminedTileTemplate(baseUrl, format), {
    x: String(tile.x),
    xd: String(tile.xd),
    y: String(tile.y),
    yd: String(tile.yd),
    z: String(tile.z),
  });

  try {
    // 只取文件头即可判断格式，避免为三张候选瓦片各拉一整张图。
    const response = await fetch(url, {
      cache: 'no-store',
      headers: { Range: 'bytes=0-31' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      if (response.body) {
        await response.body.cancel().catch(() => {});
      }
      return false;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return false;
    }

    try {
      // 不能只听静态站的 Content-Type：有的站点会用 200 + text/html 占位图冒充图片。
      // 统一按 magic bytes 判定，直到拿满 24 字节或流结束。
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < 24) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }

      const signature = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        signature.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return detectImageMimeType(signature) !== undefined;
    } finally {
      await reader.cancel().catch(() => {});
    }
  } catch {
    return false;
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
