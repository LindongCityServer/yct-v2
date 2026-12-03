import type {
  MaterialTransitNetworkOperators,
  MaterialTransitNetworkSnapshot,
  MaterialTransitNetworkSupplement,
} from '@yct/contracts';
import { cgoCityLogoPaths } from './data/cgo-city-logo-paths';
import {
  buildOpenMapCityOperators,
  type MetroWayfindingOperatorBrand,
  toMetroWayfindingOperatorBrand,
} from './metro-operator-brand';
import {
  buildOpenMapCityStatusModel,
  parseOpenMapNotOpenLineIds,
  parseOpenMapOffStationPlatformIds,
  parseOpenMapOpeningHistory,
  parseOpenMapOpeningSchedule,
} from './openmap-opening-schedule';
import {
  buildOpenMapStationProfileResult,
  parseOpenMapCityStationExits,
  parseOpenMapCityStationFacilities,
} from './openmap-station-profiles';
import {
  buildOpenMapSnapshotWithMeta,
  parseOpenMapCityLines,
  parseOpenMapCityRegistry,
  parseOpenMapCityStations,
  type OpenMapCityRegistryEntry,
} from './openmap-transit-network';

/**
 * CGo OpenMap 官方城市数据源。
 *
 * 官方站是 `https://centralgo.site/dev/openmap/`，仓库是
 * `https://github.com/CGo-Project/CGo-OpenMap`。城市目录直接随仓库部署：
 * - `city/data.js`：城市注册表（id / 名称 / 状态 / 官方外链 / 主理人）；
 * - `city/<id>/data_stations.js`：车站（中英文名 + 示意图坐标 + 类型）；
 * - `city/<id>/data_lines.js`：线路（名称 / 颜色 / 站序 / 运营公司）；
 * - 站内资料与时间语义（**全部可选**，缺失视为该城市没有这项数据、不报错）：
 *   `data_exits.js`（出入口）、`data_facilities.js`（设施）、`data_opening.js`
 *   （开通时刻表）、`data_notopen.js`（未开通区段）、`data_opening_history.js`
 *   （开通沿革 + 幽灵站台点）。
 *
 * 这里统一走服务端拉取（浏览器直连会遇到 CORS 与跨域限制），
 * 并带 1 小时进程内缓存；官方站不可达时回落到 jsDelivr 的仓库镜像。
 *
 * 缓存按「数据源根地址 + 城市」分开，管理员本地联调数据不会污染官方源缓存；本地源
 * （显式 `baseUrl`）请求另外带 `cache: 'no-store'`，不写 Next data cache。管理员身份判定在
 * `openmap-local-source.ts` + API 路由层，本模块不读取 cookie/session。
 */
export const OPENMAP_OFFICIAL_BASE_URL =
  process.env.YCT_OPENMAP_BASE_URL?.trim().replace(/\/+$/u, '') ??
  'https://centralgo.site/dev/openmap';
export const OPENMAP_GITHUB_FALLBACK_BASE_URL =
  'https://cdn.jsdelivr.net/gh/CGo-Project/CGo-OpenMap@main';
export const OPENMAP_LICENSE_NAME = 'AGPL-3.0 / ODbL';
export const OPENMAP_LICENSE_URL = 'https://github.com/CGo-Project/CGo-OpenMap/blob/main/LICENSE';

const OPENMAP_SOURCE_TIMEOUT_MS = 15_000;
const OPENMAP_CACHE_TTL_MS = 60 * 60 * 1000;

export interface OpenMapCitySummary {
  id: string;
  name: string;
  status?: string;
  stationCount?: number;
  themeColor?: string;
  officialMapUrl?: string;
  maintainers?: Array<{ name?: string; role?: string; github?: string }>;
  /** 官方源是否可加载该城市（注册表存在即有数据文件）。 */
  available: boolean;
}

/** 附加数据文件是否真的从数据源读到（false = 城市项目没有这项数据，不是错误）。 */
export interface OpenMapCityDataFileAvailability {
  exits: boolean;
  facilities: boolean;
  openingSchedule: boolean;
  notOpenLines: boolean;
  openingHistory: boolean;
}

/** 当前状态口径的审计信息：开通时刻应用情况、被排除对象、降级输入。 */
export interface OpenMapCityDataStatus {
  /** 判定「当前时刻」的基准（ISO）。默认快照的排除口径以它为准。 */
  now: string;
  /** 已到点并应用的 `data_opening.js` 条目 id。 */
  appliedOpeningScheduleIds: string[];
  /** 还没到点、保持未开通的条目 id（不抢跑）。 */
  pendingOpeningScheduleIds: string[];
  /** `data_notopen.js` 里仍然生效的未开通区段（已扣除 notOpenLines 撤销）。 */
  unopenedLineIds: string[];
  /** 因 holdStations 仍保持未开通的车站。 */
  heldStationIds: string[];
  /** 已关闭/拆除/仅沿革演示，两种视图都不出现的车站。 */
  excludedStationIds: string[];
  /** 已关闭/拆除，两种视图都不出现的线路。 */
  excludedLineIds: string[];
  /** 仅用于动态沿革演示的幽灵站台点。 */
  historyOnlyStationIds: string[];
  /** 该城市实际解析到的出口总数 / 带无障碍电梯推导的出口数。 */
  exitCount: number;
  accessibleExitCount: number;
  /** 数据降级说明（可选文件网络失败、沿革文件解析失败等），不阻断加载。 */
  degradedInputs: string[];
}

export interface OpenMapCityBundle {
  city: OpenMapCityRegistryEntry;
  snapshot: MaterialTransitNetworkSnapshot;
  /** 站内资料（出入口 + 无障碍电梯 + 运营单位），按 `snapshot.nodes[].id` 键。 */
  supplement?: MaterialTransitNetworkSupplement;
  operators?: MaterialTransitNetworkOperators;
  /** 供导视牌编辑器直接使用的已解析品牌（服务端不渲染，仅机器人/工作台复用）。 */
  operatorBrands?: MetroWayfindingOperatorBrand[];
  lineCompanies: Array<{ lineKey: string; company?: string }>;
  skippedStationCount: number;
  /** 完整拓扑里 `operationStatus: 'planned'` 的未开通车站数。 */
  unopenedStationCount: number;
  licenseName: string;
  licenseUrl: string;
  /** 实际命中的官方文件根地址（官方站 / 镜像 / 管理员本地源），供审计与卡片标注。 */
  sourceUrl: string;
  fetchedAt: string;
  dataFiles: OpenMapCityDataFileAvailability;
  dataStatus: OpenMapCityDataStatus;
}

/** `loadOpenMapCityBundle` 的可选参数。 */
export interface LoadOpenMapCityBundleOptions {
  /**
   * 覆盖数据源根地址（如本地管理员联调用的 `http://localhost:3000`）。
   * 提供后**只**从该地址读取，不再回落官方站/镜像；缓存键也按该地址隔离。
   */
  baseUrl?: string;
  /** 注入「当前时刻」以便离线测试开通时刻口径；提供时跳过缓存。 */
  now?: Date;
  /**
   * 可选中止信号：物料渲染超时 / 机器人断开时，用它停掉正在进行的城市数据请求，
   * 避免请求被放弃后仍在后台等 15 s×回退源的网络超时。
   * 缓存写入仍以「本次加载是否成功完成」为准，不因调用方中止而写入半成品。
   */
  signal?: AbortSignal;
}

/** 一个城市目录下会被读取的原始文件文本。 */
export interface OpenMapCitySourceFiles {
  stations: string;
  lines: string;
  exits?: string;
  facilities?: string;
  openingSchedule?: string;
  notOpenLines?: string;
  openingHistory?: string;
}

/** 由原始文件文本直接构建 bundle（离线测试 / 未来本地目录缓存复用）。 */
export interface BuildOpenMapCityBundleInput {
  city: OpenMapCityRegistryEntry;
  files: OpenMapCitySourceFiles;
  /** 实际命中的文件根地址，写入 `sourceUrl`。 */
  sourceUrl: string;
  /** 判定「当前时刻」的基准时间，缺省 `new Date()`。 */
  now?: Date;
  /** 拉取时间戳（ISO），缺省 `new Date().toISOString()`。 */
  fetchedAt?: string;
  /** 拉取阶段已经发现的降级说明（附加文件网络失败等）。 */
  degradedInputs?: readonly string[];
}

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const registryCache = new Map<string, CacheEntry<OpenMapCityRegistryEntry[]>>();
const cityCache = new Map<string, CacheEntry<OpenMapCityBundle>>();

/** 清空官方源缓存（校验脚本 / 运维排查用）。 */
export function clearOpenMapCitySourceCache(): void {
  registryCache.clear();
  cityCache.clear();
}

export function isOpenMapCityId(value: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,40}$/u.test(value);
}

/** 城市 id 是否在官方注册表里。不联网，只做语法校验的便利函数。 */
export function normalizeOpenMapCityId(value: string): string | undefined {
  const trimmed = value.trim().toLowerCase();
  if (!isOpenMapCityId(trimmed)) return undefined;
  return trimmed;
}

/** 列出官方源注册的全部城市项目。 */
export async function listOpenMapCities(options?: {
  baseUrl?: string;
  signal?: AbortSignal;
}): Promise<OpenMapCitySummary[]> {
  const entries = await loadOpenMapCityRegistry(options);
  return entries.map((entry) => ({
    id: entry.id,
    name: entry.name,
    status: entry.status,
    stationCount: entry.stationCount,
    themeColor: entry.themeColor,
    officialMapUrl: entry.officialMapUrl,
    maintainers: entry.maintainers,
    available: true,
  }));
}

/** 读取官方城市注册表（服务端缓存 1 小时，按数据源根地址分开缓存）。 */
export async function loadOpenMapCityRegistry(options?: {
  baseUrl?: string;
  signal?: AbortSignal;
}): Promise<OpenMapCityRegistryEntry[]> {
  const baseUrl = normalizeBaseUrl(options?.baseUrl);
  const cacheKey = baseUrl ?? 'official';
  const cached = readCache(registryCache, cacheKey);
  if (cached) return cached;
  const file = await fetchRequiredOpenMapFile('city/data.js', baseUrl, options?.signal);
  const entries = parseOpenMapCityRegistry(file.text);
  writeCache(registryCache, cacheKey, entries);
  return entries;
}

/**
 * 加载一个官方城市项目的完整数据：快照 + 站内资料 + 运营单位 + 许可 + 来源。
 * 城市不存在、**必需**数据文件缺失或拓扑不可用时抛出可读错误；
 * 站内资料/开通语义等可选文件缺失一律视为该城市没有这项数据，不报错。
 */
export async function loadOpenMapCityBundle(
  cityIdInput: string,
  options: LoadOpenMapCityBundleOptions = {},
): Promise<OpenMapCityBundle> {
  const cityId = normalizeOpenMapCityId(cityIdInput);
  if (!cityId) {
    throw new Error('城市标识不合法。');
  }
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const now = options.now;
  // 管理员本地源与官方源分开缓存；注入 now 的离线调用不走缓存（时间口径不同）。
  const cacheKey = `${baseUrl ?? 'official'}::${cityId}`;
  if (!now) {
    const cached = readCache(cityCache, cacheKey);
    if (cached) return cached;
  }
  const registry = await loadOpenMapCityRegistry(
    baseUrl ? { baseUrl, signal: options.signal } : { signal: options.signal },
  );
  const city = registry.find((entry) => entry.id === cityId);
  if (!city) {
    throw new Error(`CGo OpenMap 数据源里没有城市「${cityIdInput}」。`);
  }
  let stationsFile: FetchedOpenMapFile;
  let linesFile: FetchedOpenMapFile;
  try {
    [stationsFile, linesFile] = await Promise.all([
      fetchRequiredOpenMapFile(`city/${cityId}/data_stations.js`, baseUrl, options.signal),
      fetchRequiredOpenMapFile(`city/${cityId}/data_lines.js`, baseUrl, options.signal),
    ]);
  } catch (error) {
    throw new Error(`无法读取 CGo OpenMap 城市「${city.name}」的数据文件：${describeError(error)}`);
  }
  const optionalFiles = await Promise.all([
    fetchOptionalOpenMapFile(`city/${cityId}/data_exits.js`, baseUrl, options.signal),
    fetchOptionalOpenMapFile(`city/${cityId}/data_facilities.js`, baseUrl, options.signal),
    fetchOptionalOpenMapFile(`city/${cityId}/data_opening.js`, baseUrl, options.signal),
    fetchOptionalOpenMapFile(`city/${cityId}/data_notopen.js`, baseUrl, options.signal),
    fetchOptionalOpenMapFile(`city/${cityId}/data_opening_history.js`, baseUrl, options.signal),
  ]);
  const optionalFileNames = [
    'data_exits.js',
    'data_facilities.js',
    'data_opening.js',
    'data_notopen.js',
    'data_opening_history.js',
  ] as const;
  const degradedInputs: string[] = [];
  const textOf = (index: number): string | undefined => {
    const result = optionalFiles[index];
    if (result?.file) return result.file.text;
    if (result && !result.missing) {
      degradedInputs.push(
        `可选文件 ${optionalFileNames[index]} 读取失败（按该城市没有该项数据处理）：${result.errors.join('；')}`,
      );
    }
    return undefined;
  };
  const bundle = buildOpenMapCityBundleFromSources({
    city,
    files: {
      stations: stationsFile.text,
      lines: linesFile.text,
      exits: textOf(0),
      facilities: textOf(1),
      openingSchedule: textOf(2),
      notOpenLines: textOf(3),
      openingHistory: textOf(4),
    },
    sourceUrl: stationsFile.baseUrl,
    ...(now ? { now } : {}),
    degradedInputs,
  });
  if (!now) writeCache(cityCache, cacheKey, bundle);
  return bundle;
}

/**
 * 由已读取的原始文件文本构建城市 bundle（纯函数，不联网）。
 *
 * 这是离线校验脚本真正测试的入口：`loadOpenMapCityBundle` 只负责「拉取 + 缓存 +
 * 把可选文件的缺失/失败记成降级说明」，解析与排除口径都在这里。
 */
export function buildOpenMapCityBundleFromSources(
  input: BuildOpenMapCityBundleInput,
): OpenMapCityBundle {
  const cityId = input.city.id;
  const now = input.now ?? new Date();
  const stations = parseOpenMapCityStations(input.files.stations);
  const lines = parseOpenMapCityLines(input.files.lines);
  const exits = parseOpenMapCityStationExits(input.files.exits);
  const facilities = parseOpenMapCityStationFacilities(input.files.facilities);
  const openingSchedule = parseOpenMapOpeningSchedule(input.files.openingSchedule);
  const openingHistory = parseOpenMapOpeningHistory(input.files.openingHistory);
  const degradedInputs = [...(input.degradedInputs ?? [])];
  if (openingHistory.error) degradedInputs.push(openingHistory.error);
  const status = buildOpenMapCityStatusModel({
    now,
    stations,
    lines,
    openingSchedule,
    openingHistory: openingHistory.events,
    offStationPlatformIds: parseOpenMapOffStationPlatformIds(input.files.openingHistory),
    notOpenLineIds: parseOpenMapNotOpenLineIds(input.files.notOpenLines),
    degradedInputs,
  });
  const built = buildOpenMapSnapshotWithMeta({
    cityId,
    stations,
    lines,
    status,
  });
  if (!built) {
    throw new Error(`CGo OpenMap 城市「${input.city.name}」没有可用的线路拓扑。`);
  }
  const operators = buildOpenMapCityOperators({
    cityId,
    cityName: input.city.name,
    cityLogoPath: cgoCityLogoPaths[cityId],
    // CGoUI 未收录该城市时，用 CGo OpenMap 注册表的 `svglogo` 兜底。
    cityLogoSvg: input.city.svgLogo,
    lines: built.lineCompanies,
  });
  const operatorBrands = (operators?.operators ?? [])
    .map(toMetroWayfindingOperatorBrand)
    .filter((brand): brand is MetroWayfindingOperatorBrand => Boolean(brand));
  // 站内资料与快照同一口径：已关闭/拆除/仅沿革演示/被合并的车站不生成资料。
  const profileResult = buildOpenMapStationProfileResult({
    cityId,
    stations,
    lines,
    exits,
    facilities,
    excludedStationIds: status.excludedStationIds,
    excludedLineIds: status.excludedLineIds,
  });
  const supplement: MaterialTransitNetworkSupplement | undefined =
    profileResult.profiles.length || operators
      ? {
          ...(profileResult.profiles.length ? { stations: profileResult.profiles } : {}),
          ...(operators ? { operators } : {}),
        }
      : undefined;
  return {
    city: input.city,
    snapshot: built.snapshot,
    ...(supplement ? { supplement } : {}),
    ...(operators ? { operators } : {}),
    ...(operatorBrands.length ? { operatorBrands } : {}),
    lineCompanies: built.lineCompanies,
    skippedStationCount: built.skippedStationCount,
    unopenedStationCount: built.unopenedStationCount,
    licenseName: OPENMAP_LICENSE_NAME,
    licenseUrl: OPENMAP_LICENSE_URL,
    sourceUrl: input.sourceUrl,
    fetchedAt: input.fetchedAt ?? new Date().toISOString(),
    dataFiles: {
      exits: Boolean(input.files.exits?.trim()),
      facilities: Boolean(input.files.facilities?.trim()),
      openingSchedule: Boolean(input.files.openingSchedule?.trim()),
      notOpenLines: Boolean(input.files.notOpenLines?.trim()),
      openingHistory: Boolean(input.files.openingHistory?.trim()),
    },
    dataStatus: {
      now: status.now,
      appliedOpeningScheduleIds: status.appliedScheduleIds,
      pendingOpeningScheduleIds: status.pendingScheduleIds,
      unopenedLineIds: status.unopenedLineIds,
      heldStationIds: status.heldStationIds,
      excludedStationIds: [...status.excludedStationIds],
      excludedLineIds: [...status.excludedLineIds],
      historyOnlyStationIds: [...status.historyOnlyStationIds],
      exitCount: profileResult.exitCount,
      accessibleExitCount: profileResult.accessibleExitCount,
      degradedInputs: status.degradedInputs,
    },
  };
}

export interface FetchedOpenMapFile {
  text: string;
  baseUrl: string;
  url: string;
}

/** 单文件拉取结果：404（城市没有这项数据）与网络失败分开表达，便于可选文件降级。 */
export interface FetchOpenMapFileResult {
  file?: FetchedOpenMapFile;
  /** 所有候选源都返回 404：该城市项目没有提供这个文件（正常数据缺口）。 */
  missing: boolean;
  errors: string[];
}

/** 先官方站、后 jsDelivr 镜像；命中后记住该源，避免每次都先等官方站超时。 */
let preferredBaseUrl: string | undefined;

/** 规范化数据源根地址：去尾部斜杠；只接受 http(s)。 */
function normalizeBaseUrl(value: string | undefined): string | undefined {
  const trimmed = value?.trim().replace(/\/+$/u, '');
  if (!trimmed) return undefined;
  if (!/^https?:\/\/[^\s]+$/u.test(trimmed)) {
    throw new Error('OpenMap 数据源地址不合法（需要 http/https 开头）。');
  }
  return trimmed;
}

function resolveBaseUrlList(baseUrlOverride: string | undefined): string[] {
  if (baseUrlOverride) return [baseUrlOverride];
  const bases = [
    preferredBaseUrl,
    OPENMAP_OFFICIAL_BASE_URL,
    OPENMAP_GITHUB_FALLBACK_BASE_URL,
  ].filter((base): base is string => Boolean(base));
  return [...new Set(bases)];
}

/**
 * 拉取 CGo OpenMap 数据源里的单个文件（相对数据源根，如 `city/shenyang/data_exits.js`）。
 *
 * 供管理员本地联调等高级调用方复用：`options.baseUrl` 指定时只读该根地址（如
 * `http://localhost:3000`）；不指定时按「记住的可用源 → 官方站 → jsDelivr 镜像」回退。
 * 404 与网络失败通过返回值区分，不抛异常。
 */
export async function fetchOpenMapFile(
  relativePath: string,
  options: { baseUrl?: string; signal?: AbortSignal } = {},
): Promise<FetchOpenMapFileResult> {
  const path = relativePath.trim().replace(/^\/+/u, '');
  if (!path) throw new Error('OpenMap 文件路径不能为空。');
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  return fetchOpenMapFileResult(path, baseUrl, options.signal);
}

/**
 * 把「单文件 15 秒超时」和调用方传入的中止信号合并成一个信号。
 * 任一触发都立即中断 fetch；用于物料渲染超时 / 机器人断开时及时释放连接。
 */
function resolveOpenMapFetchSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(OPENMAP_SOURCE_TIMEOUT_MS);
  if (!signal) return timeoutSignal;
  return AbortSignal.any([signal, timeoutSignal]);
}

async function fetchOpenMapFileResult(
  relativePath: string,
  baseUrlOverride?: string,
  signal?: AbortSignal,
): Promise<FetchOpenMapFileResult> {
  const errors: string[] = [];
  for (const baseUrl of resolveBaseUrlList(baseUrlOverride)) {
    if (signal?.aborted) {
      throw createOpenMapAbortError();
    }
    const url = `${baseUrl}/${relativePath}`;
    try {
      const response = await fetch(url, {
        signal: resolveOpenMapFetchSignal(signal),
        // 管理员本地联调源（显式 baseUrl）不写 Next data cache：本地数据随时会改，
        // 也不能让本地响应进入官方源可复用的缓存入口；官方源仍保持 1 小时 revalidate。
        ...(baseUrlOverride ? { cache: 'no-store' as const } : { next: { revalidate: 60 * 60 } }),
        headers: { 'User-Agent': 'yuchengtong-material-bot' },
      } as RequestInit);
      if (!response.ok) {
        errors.push(`${url} → HTTP ${response.status}`);
        continue;
      }
      const text = await response.text();
      if (!text.trim()) {
        errors.push(`${url} → 空响应`);
        continue;
      }
      if (!baseUrlOverride) preferredBaseUrl = baseUrl;
      return { file: { text, baseUrl, url }, missing: false, errors };
    } catch (error) {
      // 调用方中止时不再尝试回退源，直接把中止语义抛给上层（物料侧会映射成超时）。
      if (signal?.aborted) {
        throw createOpenMapAbortError();
      }
      errors.push(`${url} → ${describeError(error)}`);
    }
  }
  const missing = errors.length > 0 && errors.every((error) => /HTTP 404\b/u.test(error));
  return { missing, errors };
}

/** 调用方中止时的稳定错误：名称保持 AbortError，便于物料侧统一识别。 */
function createOpenMapAbortError(): Error {
  const error = new Error('CGo OpenMap 请求已被调用方中止。');
  error.name = 'AbortError';
  return error;
}

/** 拉取必需文件（车站/线路/注册表）；缺失或不可达抛出可读错误。 */
async function fetchRequiredOpenMapFile(
  relativePath: string,
  baseUrlOverride?: string,
  signal?: AbortSignal,
): Promise<FetchedOpenMapFile> {
  const result = await fetchOpenMapFileResult(relativePath, baseUrlOverride, signal);
  if (result.file) return result.file;
  if (result.missing) {
    throw new Error(`CGo OpenMap 数据源里没有必需文件 ${relativePath}。`);
  }
  throw new Error(`无法从 CGo OpenMap 数据源读取 ${relativePath}：${result.errors.join('；')}`);
}

/**
 * 拉取可选文件（出入口/设施/开通语义）。
 * 404 = 该城市没有这个文件（哈尔滨没有 facilities/opening、呼和浩特没有 opening 等），
 * 按空数据处理；网络失败也不阻断城市加载，只记降级说明。
 */
async function fetchOptionalOpenMapFile(
  relativePath: string,
  baseUrlOverride?: string,
  signal?: AbortSignal,
): Promise<FetchOpenMapFileResult> {
  return fetchOpenMapFileResult(relativePath, baseUrlOverride, signal);
}

function readCache<T>(map: Map<string, CacheEntry<T>>, key: string): T | undefined {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    map.delete(key);
    return undefined;
  }
  return entry.value;
}

function writeCache<T>(map: Map<string, CacheEntry<T>>, key: string, value: T): void {
  map.set(key, { expiresAt: Date.now() + OPENMAP_CACHE_TTL_MS, value });
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 供 API/未来管理员联调展示：当前进程记住的可用官方源（不含管理员本地覆盖）。 */
export function getPreferredOpenMapBaseUrl(): string {
  return preferredBaseUrl ?? OPENMAP_OFFICIAL_BASE_URL;
}
