#!/usr/bin/env node
/**
 * 同步铁路车站快照：以 12306 车站码表为主表，用 rail.re 车站表补 TMIS 与省份。
 *
 * rail.re 车站表自 2023-03 起没有更新，新站（如北京通州）会缺少 TMIS/省份；
 * 脚本会按城市多数票补路局/省份，并支持 data/railway-station-overrides.json 手工补齐。
 * rail.re 不可用时不再整单失败，只用 12306 生成快照，缺失字段留空。
 *
 * 用法（在 integrations/qq-bot 目录下执行）：
 *   node scripts/sync-railway-stations.mjs
 *
 * 产物：packages/railway-query/data/railway-stations.json（单行压缩 JSON，UTF-8 无 BOM），
 * 由机器人共享查询包 @yct/railway-query 与网页问一问共用。
 * 只用 Node 内置模块和原生 fetch，不依赖第三方包。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_12306 = 'https://kyfw.12306.cn/otn/resources/js/framework/station_name.js';
const SOURCE_RAILRE = 'https://rail.re/station.js';
const SOURCE_RAILRE_VERSION = 'https://rail.re/version.js';
const PACKAGE_OUTPUT_PATH = fileURLToPath(
  new URL('../../../packages/railway-query/data/railway-stations.json', import.meta.url),
);
const OVERRIDES_PATH = fileURLToPath(
  new URL('../data/railway-station-overrides.json', import.meta.url),
);
const REQUEST_TIMEOUT_MS = 20_000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/124.0.0.0 Safari/537.36';

// 快照每行的字段顺序，与 SPEC §2.1 的 fields 保持一致。
const FIELDS = [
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

// 电报码末位字母 → 路局（见 SPEC §2.3）；12306 电报码末位即路局代码。
const BUREAU_BY_CODE_SUFFIX = {
  A: '广铁集团',
  B: '哈尔滨局',
  C: '呼和浩特局',
  D: '沈阳局（锦）',
  E: '成都局',
  F: '郑州局',
  G: '南昌局',
  H: '上海局',
  I: '口岸站',
  J: '兰州局',
  K: '济南局',
  L: '沈阳局（吉）',
  M: '昆明局',
  N: '武汉局',
  O: '青藏公司',
  P: '北京局',
  Q: '广铁集团',
  R: '乌鲁木齐局',
  S: '南昌局（福）',
  T: '沈阳局',
  U: '上海局',
  V: '太原局',
  W: '成都局',
  X: '哈尔滨局',
  Y: '西安局',
  Z: '南宁局',
  '-': '其他',
};

const CHINESE_CHARACTER = /[\u4e00-\u9fff]/;
const FULLWIDTH_CHARACTER = /[\uff01-\uff5e]/g;
const PARENTHESIZED_CONTENT = /[（(][^（()）]*[）)]/g;

async function fetchText(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return { text: await response.text(), lastModified: response.headers.get('last-modified') };
}

function errorReason(error) {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return '请求超时';
    }
    if (error.cause?.code) {
      return String(error.cause.code);
    }
    return error.message;
  }
  return String(error);
}

async function fetchSource(url, label) {
  try {
    return await fetchText(url);
  } catch (error) {
    throw new Error(`${label}下载失败：${errorReason(error)}`);
  }
}

// 从 `var xxx = '...'` 里取单引号内容，按 @ 拆记录、| 拆字段。
function extractRows(text, variableName) {
  const pattern = new RegExp(`var ${variableName}\\s*=\\s*'([^']*)'`);
  const matched = pattern.exec(text);
  if (!matched) {
    throw new Error(`响应里找不到 ${variableName} 数据`);
  }
  return matched[1]
    .split('@')
    .filter(Boolean)
    .map((record) => record.split('|'));
}

// 12306 行：拼音简码|站名|电报码|全拼|首字母|序号|城市码|城市名（前 8 段有效）。
function parseSource12306(rows) {
  const stations = [];
  for (const parts of rows) {
    if (parts.length < 8) {
      continue;
    }
    const [short, name, code, pinyin, , , cityCode, city] = parts;
    stations.push({ name, code, pinyin, short, cityCode, city });
  }
  return stations;
}

// rail.re 行：拼音缩写|站名|电报码|TMIS|省级简称+办理限制。
function parseSourceRailre(rows) {
  const patches = [];
  for (const parts of rows) {
    if (parts.length < 5) {
      continue;
    }
    const tmis = /^\d{5}$/.test(parts[3]) ? parts[3] : '';
    const province = CHINESE_CHARACTER.exec(parts[4])?.[0] ?? '';
    patches.push({ name: parts[1], code: parts[2], tmis, province });
  }
  return patches;
}

// 站名归一化：去掉所有空白、去掉括号及其内容、全角转半角。
function normalizeStationName(name) {
  return name
    .replace(/\s+/g, '')
    .replace(PARENTHESIZED_CONTENT, '')
    .replace(FULLWIDTH_CHARACTER, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0));
}

function indexPatches(patches) {
  const index = new Map();
  for (const patch of patches) {
    const key = normalizeStationName(patch.name);
    if (!key) {
      continue;
    }
    const candidates = index.get(key);
    if (candidates) {
      candidates.push(patch);
    } else {
      index.set(key, [patch]);
    }
  }
  return index;
}

// 归一后可能撞名（如「广州南」与「广州南(水)」）：优先电报码一致、其次有 TMIS 的候选。
function pickPatch(candidates, code) {
  let picked = null;
  let pickedScore = -1;
  for (const candidate of candidates) {
    const score =
      (candidate.code === code ? 4 : 0) + (candidate.tmis ? 2 : 0) + (candidate.province ? 1 : 0);
    if (score > pickedScore) {
      picked = candidate;
      pickedScore = score;
    }
  }
  return picked;
}

function buildStationRows(stations, patchIndex) {
  return stations.map((station) => {
    const candidates = patchIndex.get(normalizeStationName(station.name)) ?? [];
    const patch = pickPatch(candidates, station.code);
    return {
      row: [
        station.name,
        station.code,
        station.pinyin,
        station.short,
        station.cityCode,
        station.city,
        patch?.tmis ?? '',
        patch?.province ?? '',
        // 新站电报码末位不一定还遵循旧路局规则：BUI 北京通州、BII 北辰、DPI 大埔
        // 都以 I 结尾但都不是口岸站。I 结尾一律留给下面的城市多数票。
        station.code.endsWith('I') ? '' : (BUREAU_BY_CODE_SUFFIX[station.code.slice(-1)] ?? ''),
      ],
    };
  });
}

// 城市多数票：rail.re 未收录的新站通常和高铁新线一起出现，同城既有站的路局/省份最可靠。
function buildCityMajority(rows) {
  const stats = new Map();
  for (const entry of rows) {
    const [, , , , , city, , province, bureau] = entry.row;
    if (!city) {
      continue;
    }
    const bucket = stats.get(city) ?? { bureau: new Map(), province: new Map() };
    if (bureau && bureau !== '口岸站') {
      bucket.bureau.set(bureau, (bucket.bureau.get(bureau) ?? 0) + 1);
    }
    if (province) {
      bucket.province.set(province, (bucket.province.get(province) ?? 0) + 1);
    }
    stats.set(city, bucket);
  }
  const majority = (counts) =>
    [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? '';
  const result = new Map();
  for (const [city, bucket] of stats) {
    result.set(city, {
      bureau: majority(bucket.bureau),
      province: majority(bucket.province),
    });
  }
  return result;
}

function applyCityFallbacks(rows) {
  const cityMajority = buildCityMajority(rows);
  let filledBureau = 0;
  let filledProvince = 0;
  for (const entry of rows) {
    const [, , , , , city, , , bureau] = entry.row;
    const fallback = cityMajority.get(city);
    if (!fallback) {
      continue;
    }
    if (!bureau && fallback.bureau) {
      entry.row[8] = fallback.bureau;
      filledBureau += 1;
    }
    if (!entry.row[7] && fallback.province) {
      entry.row[7] = fallback.province;
      filledProvince += 1;
    }
  }
  return { filledBureau, filledProvince };
}

function loadOverrides(logger) {
  if (!existsSync(OVERRIDES_PATH)) {
    return { list: [], warning: '' };
  }
  try {
    const payload = JSON.parse(readFileSync(OVERRIDES_PATH, 'utf8'));
    const list = (Array.isArray(payload?.stations) ? payload.stations : [])
      .map((item) => ({
        name: normalizeStationName(String(item?.name ?? '')),
        code: String(item?.code ?? '')
          .trim()
          .toUpperCase(),
        tmis: String(item?.tmis ?? '').trim(),
        province: String(item?.province ?? '').trim(),
        bureau: String(item?.bureau ?? '').trim(),
      }))
      .filter((item) => item.name);
    return { list, warning: '' };
  } catch (error) {
    return { list: [], warning: `手工补丁读取失败：${errorReason(error)}` };
  }
}

function applyOverrides(rows, overrides) {
  let applied = 0;
  const missed = [];
  for (const patch of overrides) {
    const entry = rows.find(
      (item) =>
        normalizeStationName(item.row[0]) === patch.name &&
        (!patch.code || String(item.row[1]).toUpperCase() === patch.code),
    );
    if (!entry) {
      missed.push(patch.name);
      continue;
    }
    if (patch.tmis) entry.row[6] = patch.tmis;
    if (patch.province) entry.row[7] = patch.province;
    if (patch.bureau) entry.row[8] = patch.bureau;
    applied += 1;
  }
  return { applied, missed };
}

// 按站名的 Unicode 码点排序，保证重复运行的输出完全一致。
function compareByName(left, right) {
  if (left[0] === right[0]) {
    return 0;
  }
  return left[0] < right[0] ? -1 : 1;
}

function shanghaiDateKey(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

function toIsoString(value) {
  if (!value) {
    return '';
  }
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? '' : new Date(timestamp).toISOString();
}

// 版本号只是元信息，取不到不影响快照生成。
async function fetchRailreVersion() {
  try {
    const { text } = await fetchText(SOURCE_RAILRE_VERSION);
    return /\d{4}-\d{2}-\d{2}/.exec(text)?.[0] ?? '';
  } catch {
    return '';
  }
}

async function main() {
  console.log('开始同步铁路车站快照…');
  const source12306 = await fetchSource(SOURCE_12306, '12306 车站码表');
  const stations12306 = parseSource12306(extractRows(source12306.text, 'station_names'));
  if (stations12306.length === 0) {
    throw new Error('12306 车站码表解析结果为空');
  }
  // rail.re 车站表停留在 2023-03，且可能维护/宕机；失败时只用 12306 继续生成，不再整单失败。
  let sourceRailre = null;
  let railreVersion = '';
  let railreWarning = '';
  try {
    sourceRailre = await fetchSource(SOURCE_RAILRE, 'rail.re 车站表');
    railreVersion = await fetchRailreVersion();
  } catch (error) {
    railreWarning = errorReason(error);
    console.warn(`rail.re 车站表不可用，将只使用 12306 生成：${railreWarning}`);
  }

  let patches = [];
  if (sourceRailre) {
    try {
      patches = parseSourceRailre(extractRows(sourceRailre.text, 'stationNames'));
    } catch (error) {
      railreWarning = `rail.re 车站表解析失败：${errorReason(error)}`;
      sourceRailre = null;
      console.warn(`rail.re 车站表不可用，将只使用 12306 生成：${railreWarning}`);
    }
  }

  const entries = buildStationRows(stations12306, indexPatches(patches));
  const fallback = applyCityFallbacks(entries);
  const overrides = loadOverrides();
  if (overrides.warning) {
    console.warn(overrides.warning);
  }
  const applied = applyOverrides(entries, overrides.list);
  if (applied.missed.length > 0) {
    console.warn(
      `手工补丁有 ${applied.missed.length} 条没有匹配到车站：${applied.missed.join('、')}`,
    );
  }
  const rows = entries.map((entry) => entry.row).sort(compareByName);
  const tmisCount = rows.filter((row) => row[6]).length;
  const bureauCount = rows.filter((row) => row[8]).length;

  const now = new Date();
  const snapshot = {
    version: shanghaiDateKey(now),
    generatedAt: now.toISOString(),
    sources: {
      12306: {
        url: SOURCE_12306,
        lastModified: toIsoString(source12306.lastModified),
        count: stations12306.length,
      },
      railre: {
        url: SOURCE_RAILRE,
        version: railreVersion,
        count: patches.length,
        available: Boolean(sourceRailre),
        ...(railreWarning ? { error: railreWarning } : {}),
      },
    },
    inferred: {
      bureau: fallback.filledBureau,
      province: fallback.filledProvince,
      overrides: applied.applied,
    },
    fields: FIELDS,
    stations: rows,
  };

  // 12306 成功即可落盘；rail.re 失败时缺失字段留空，避免留下半成品或旧数据覆盖。
  const json = JSON.stringify(snapshot);
  // 车站快照只有共享查询包一份，机器人、网页问一问和 MCP 共用。
  mkdirSync(dirname(PACKAGE_OUTPUT_PATH), { recursive: true });
  writeFileSync(PACKAGE_OUTPUT_PATH, json, 'utf8');

  console.log(
    `12306 车站 ${stations12306.length} 条，rail.re 车站 ${patches.length} 条${
      sourceRailre ? '' : '（不可用）'
    }`,
  );
  console.log(
    `匹配到 TMIS ${tmisCount} 条；城市多数票补路局 ${fallback.filledBureau} 条、补省份 ${fallback.filledProvince} 条；手工补丁 ${applied.applied} 条`,
  );
  console.log(`推导出路局 ${bureauCount} 条`);
  console.log(
    `已写入 ${PACKAGE_OUTPUT_PATH}（${Buffer.byteLength(json, 'utf8')} 字节，版本 ${snapshot.version}）`,
  );
}

main().catch((error) => {
  console.error(`同步失败：${errorReason(error)}`);
  process.exitCode = 1;
});
