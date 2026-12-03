/**
 * 雨城通铁路查询共享层（POC：车站快照 + 车站档案解析）。
 *
 * 设计目标：
 * - QQ 机器人（纯 Node ESM）和网页问一问（Next server runtime）共用同一份车站索引；
 * - 快照数据随包发布，避免网页部署依赖机器人目录；
 * - 只提供纯只读查询，不发网络请求、不渲染卡片，QQ 排版留在机器人侧。
 *
 * 后续车次 / 大屏 / 车组查询会继续加到本包，机器人只保留 QQ 文案和卡片适配。
 */
import stationSnapshot from '../data/railway-stations.json' with { type: 'json' };

const SNAPSHOT_RETRY_MS = 60_000;
const STATION_FIELDS = [
  'name',
  'code',
  'pinyin',
  'short',
  'cityCode',
  'city',
  'tmis',
  'province',
  'bureau',
];

let stationStore = { index: null, retryAt: 0, warned: false };

function textValue(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function toHalfWidth(value) {
  return textValue(value)
    .replace(/[\uFF01-\uFF5E]/gu, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/gu, ' ');
}

/** 读取并缓存本地车站快照；缺失/损坏时 60 秒后可重试。 */
export function loadStationIndex(logger) {
  if (stationStore.index) {
    return stationStore.index;
  }
  const stamp = Date.now();
  if (stationStore.retryAt > stamp) {
    return null;
  }
  try {
    const index = buildStationIndex(stationSnapshot);
    if (index.stations.length === 0) {
      throw new Error('车站快照为空');
    }
    stationStore.index = index;
    return index;
  } catch (error) {
    stationStore.retryAt = stamp + SNAPSHOT_RETRY_MS;
    if (!stationStore.warned) {
      stationStore.warned = true;
      logger?.warn?.('铁路车站快照读取失败：', error?.message ?? error);
    }
    return null;
  }
}

export function clearStationIndexCache() {
  stationStore = { index: null, retryAt: 0, warned: false };
}

/** 原始快照（同步脚本或诊断用；正常运行请用 loadStationIndex）。 */
export function readStationSnapshot() {
  return stationSnapshot;
}

export function buildStationIndex(payload) {
  const fields =
    Array.isArray(payload?.fields) && payload.fields.length > 0
      ? payload.fields.map(textValue).filter(Boolean)
      : STATION_FIELDS;
  const rows = Array.isArray(payload?.stations) ? payload.stations : [];
  const stations = [];
  for (const row of rows) {
    let station = null;
    if (Array.isArray(row)) {
      station = {};
      fields.forEach((field, index) => {
        station[field] = textValue(row[index]);
      });
    } else if (row && typeof row === 'object') {
      station = {};
      for (const field of STATION_FIELDS) {
        station[field] = textValue(row[field]);
      }
    }
    if (!station?.name) {
      continue;
    }
    station.code = station.code.toUpperCase();
    station.pinyin = station.pinyin.toLowerCase();
    station.short = station.short.toLowerCase();
    stations.push(station);
  }
  const byName = new Map();
  const byCode = new Map();
  const byPinyin = new Map();
  const byShort = new Map();
  const byCity = new Map();
  for (const station of stations) {
    if (!byName.has(station.name)) {
      byName.set(station.name, station);
    }
    if (station.code && !byCode.has(station.code)) {
      byCode.set(station.code, station);
    }
    appendMapList(byPinyin, station.pinyin, station);
    appendMapList(byShort, station.short, station);
    appendMapList(byCity, station.city, station);
  }
  const byCityInsertion = new Map([...byCity].map(([city, list]) => [city, [...list]]));
  for (const list of byCity.values()) {
    list.sort((left, right) => compareStationNames(left.name, right.name));
  }
  return {
    stations,
    byName,
    byCode,
    byPinyin,
    byShort,
    byCity,
    byCityInsertion,
    version: textValue(payload?.version),
    generatedAt: textValue(payload?.generatedAt),
    sources: payload?.sources && typeof payload.sources === 'object' ? payload.sources : {},
  };
}

function appendMapList(map, key, value) {
  if (!key) {
    return;
  }
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}

function compareStationNames(left, right) {
  return String(left).localeCompare(String(right), 'zh-Hans-CN');
}

export function normalizeStationQuery(query) {
  let value = toHalfWidth(query).replace(/\s+/gu, '').trim();
  if (value.length > 1 && value.endsWith('站')) {
    value = value.slice(0, -1);
  }
  return value;
}

/** 依次按站名 / 电报码 / 拼音 / 站名前缀 / 城市名解析。返回 { list, kind, city }。 */
export function resolveStations(index, query, { limit = 5 } = {}) {
  const normalized = normalizeStationQuery(query);
  const empty = { list: [], kind: 'none', city: '' };
  if (!index || !normalized) {
    return empty;
  }
  const exact = index.byName.get(normalized);
  if (exact) {
    return { list: [exact], kind: 'name', city: exact.city };
  }
  if (/^[A-Za-z]{3}$/u.test(normalized)) {
    const codeHit = index.byCode.get(normalized.toUpperCase());
    if (codeHit) {
      return { list: [codeHit], kind: 'code', city: codeHit.city };
    }
  }
  const lower = normalized.toLowerCase();
  const pinyinMatches = uniqueStations([
    ...(index.byPinyin.get(lower) ?? []),
    ...(index.byShort.get(lower) ?? []),
  ]);
  if (pinyinMatches.length > 0) {
    return {
      list: pinyinMatches.slice(0, limit),
      kind: 'pinyin',
      city: pinyinMatches[0]?.city ?? '',
    };
  }
  const prefixMatches = index.stations
    .filter((station) => station.name.startsWith(normalized))
    .slice(0, 5);
  if (prefixMatches.length > 0) {
    return { list: prefixMatches, kind: 'prefix', city: prefixMatches[0]?.city ?? '' };
  }
  if (index.byCity.has(normalized)) {
    return { list: [], kind: 'city', city: normalized };
  }
  return empty;
}

export function uniqueStations(list) {
  const seen = new Set();
  const result = [];
  for (const station of list) {
    if (!station || seen.has(station.name)) {
      continue;
    }
    seen.add(station.name);
    result.push(station);
  }
  return result;
}

export {
  findStopDelay,
  formatStopTimes,
  queryTrain,
  trainDisplayCode,
  trainEndpointLabel,
} from './train.mjs';
export {
  clearPrefixBookCache,
  findPrefixEntry,
  loadPrefixBook,
  normalizePrefixBook,
  readPrefixSnapshot,
} from './prefix.mjs';
export { queryEmu } from './emu.mjs';
export { queryStationBoard } from './board.mjs';
export { clearRailwayQueryCache } from './http.mjs';
