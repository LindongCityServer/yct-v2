/**
 * 全国铁路车组（动车组）运用查询（POC：RailGo EMU 主源 + rail.re 备用）。
 *
 * 返回结构化数据，不生成 QQ/网页文案；机器人 /车组 与网页 railway_emu 共用。
 */
import { buildUrl, cachedValue, fetchJson, pad2, resolveBaseUrl, textValue } from './http.mjs';

const RAILGO_EMU_BASE = 'https://emu.railgo.zenglingkun.cn';
const RAILRE_BASE = 'https://api.rail.re';
const EMU_TTL_MS = 15 * 60 * 1000;
const UNIT_TTL_MS = 24 * 60 * 60 * 1000;

function formatMonthDay(value) {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})/u.exec(textValue(value));
  if (!match) {
    const raw = textValue(value);
    return raw ? raw.slice(0, 5) : '—';
  }
  return `${pad2(Number(match[2]))}-${pad2(Number(match[3]))}`;
}

function sortableDate(value) {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})/u.exec(textValue(value));
  return match ? `${match[1]}-${pad2(Number(match[2]))}-${pad2(Number(match[3]))}` : '';
}

function sortRowsByDateDesc(rows) {
  return rows.sort((left, right) => {
    if (left.sortKey === right.sortKey) {
      return 0;
    }
    return left.sortKey < right.sortKey ? 1 : -1;
  });
}

/** 车次号可能成对出现（如 G1956/G1957），拆成数组。 */
function splitTrainNumbers(value) {
  const list = Array.isArray(value) ? value : [value];
  return list
    .flatMap((item) => textValue(item).split('/'))
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
}

/** 车组号归一化：去空格/连字符等，只留大写字母数字，用于「带不带连字符都能查」。 */
function normalizeCompactUnit(value) {
  return textValue(value)
    .toUpperCase()
    .replace(/[^A-Z0-9]/gu, '');
}

/** 用户输入 → 原始写法（保留连字符）+ 比较用的紧凑写法。 */
function normalizeUnitQuery(value) {
  const input = textValue(value)
    .toUpperCase()
    .replace(/[^A-Z0-9-]/gu, '');
  return { input, compact: normalizeCompactUnit(input) };
}

/** RailGo car/query 的关键词候选：完整车组号、紧凑车组号、补连字符的型号+序号、纯型号。 */
function buildUnitCarQueries(input, compact) {
  const candidates = [];
  const push = (value) => {
    const keyword = textValue(value).toUpperCase();
    if (keyword && !candidates.includes(keyword)) {
      candidates.push(keyword);
    }
  };
  push(input);
  const serial = /^(.+?)(\d{4})$/u.exec(compact);
  const body = serial ? serial[1] : compact;
  push(body);
  const base = /^([A-Z]{2,3}\d{1,4}[A-Z]{1,2})/u.exec(body)?.[1] ?? '';
  if (base && base.length < body.length) {
    push(`${base}-${body.slice(base.length)}`);
  }
  if (base) {
    push(base);
  }
  return candidates.slice(0, 4);
}

async function requestRailGoEmuPayload({ base, path, params, fetchImpl, timeoutMs }) {
  const payload = await fetchJson(buildUrl(resolveBaseUrl(base, RAILGO_EMU_BASE), path, params), {
    fetchImpl,
    timeoutMs,
  });
  if (payload?.success === false || payload?.error) {
    throw new Error(textValue(payload?.error) || textValue(payload?.msg) || 'RailGo EMU 返回失败');
  }
  return payload;
}

async function loadRailGoEmuRecords({ base, keyword, fetchImpl, timeoutMs, ttlMs }) {
  const payload = await cachedValue(`railgo-emu:query:${keyword}`, ttlMs, async () => {
    const response = await requestRailGoEmuPayload({
      base,
      path: '/api/query',
      params: { keyword },
      fetchImpl,
      timeoutMs,
    });
    return Array.isArray(response?.data) ? response.data : [];
  });
  return Array.isArray(payload) ? payload : [];
}

async function loadRailGoEmuCars({ base, keyword, fetchImpl, timeoutMs, ttlMs }) {
  const payload = await cachedValue(`railgo-emu:car:${keyword}`, ttlMs, async () => {
    const response = await requestRailGoEmuPayload({
      base,
      path: '/api/car/query',
      params: { keyword },
      fetchImpl,
      timeoutMs,
    });
    return Array.isArray(response?.data) ? response.data : [];
  });
  return Array.isArray(payload) ? payload : [];
}

async function loadRailReRecords({ base, kind, keyword, fetchImpl, timeoutMs, ttlMs }) {
  const payload = await cachedValue(`railre:${kind}:${keyword}`, ttlMs, () =>
    fetchJson(
      buildUrl(resolveBaseUrl(base, RAILRE_BASE), `/${kind}/${encodeURIComponent(keyword)}`),
      {
        fetchImpl,
        timeoutMs,
      },
    ),
  );
  return Array.isArray(payload) ? payload : [];
}

/** 配属（路局 / 动车所 / 车型）：按候选关键词逐个查，命中后返回。失败静默返回 null。 */
async function loadEmuCarInfo({ input, compact, base, fetchImpl, timeoutMs, ttlMs }) {
  for (const keyword of buildUnitCarQueries(input, compact)) {
    let cars;
    try {
      cars = await loadRailGoEmuCars({ base, keyword, fetchImpl, timeoutMs, ttlMs });
    } catch {
      return null;
    }
    const match = cars.find((car) => normalizeCompactUnit(car?.id) === compact);
    if (match) {
      return {
        id: textValue(match.id),
        bureau: textValue(match.bureau),
        depot: textValue(match.depot),
        model: textValue(match.model),
      };
    }
  }
  return null;
}

/** RailGo EMU 记录 → 某车组的近期担当（日期 + 车次号，重联标记）。 */
function normalizeRailGoRows(records, compact) {
  const rows = [];
  const seen = new Set();
  let displayId = '';
  for (const record of Array.isArray(records) ? records : []) {
    const units = (Array.isArray(record?.trainCode) ? record.trainCode : [record?.trainCode])
      .map((item) => textValue(item).toUpperCase())
      .filter(Boolean);
    const matched = units.find((unit) => normalizeCompactUnit(unit) === compact) ?? '';
    if (!matched) {
      continue;
    }
    if (!displayId) {
      displayId = matched;
    }
    const date = formatMonthDay(record?.runDate);
    const trainNum = splitTrainNumbers(record?.trainNum).join('/');
    const key = `${date}|${trainNum}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    rows.push({
      date,
      sortKey: sortableDate(record?.runDate),
      trainNum,
      coupling: Boolean(record?.coupling),
    });
  }
  return { displayId, rows: sortRowsByDateDesc(rows) };
}

/** rail.re 记录 → 近期担当。 */
function normalizeRailReRows(records) {
  const rows = [];
  const seen = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    const trainNum = splitTrainNumbers(record?.train_no).join('/');
    if (!trainNum) {
      continue;
    }
    const date = formatMonthDay(record?.date);
    const key = `${date}|${trainNum}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    rows.push({ date, sortKey: sortableDate(record?.date), trainNum, coupling: false });
  }
  return sortRowsByDateDesc(rows);
}

/**
 * 查询一个车组的配属与近期担当。
 * @returns {Promise<{unit: string, source: 'railgo'|'railre'|'', rows: object[], car: object|null, sawEmpty: boolean, errors: string[]}>}
 */
export async function queryEmu({
  unit,
  provider = 'auto',
  fetchImpl = fetch,
  timeoutMs = 8_000,
  railgoEmuBase = RAILGO_EMU_BASE,
  railreBase = RAILRE_BASE,
  emuTtlMs = EMU_TTL_MS,
  unitTtlMs = UNIT_TTL_MS,
} = {}) {
  const { input, compact } = normalizeUnitQuery(unit);
  if (!input || compact.length < 4) {
    throw new Error('车组号不合法，例如 CR400BF-A-5057、CR400BFA5066。');
  }
  const errors = [];
  let sawEmpty = false;
  let car = null;
  let displayId = '';
  // RailGo EMU 主源：先按输入查「担当记录」，命中就顺便补配属；没命中再用配属库里的标准号重查。
  if (provider !== 'railre') {
    try {
      const directRecords = await loadRailGoEmuRecords({
        base: railgoEmuBase,
        keyword: input,
        fetchImpl,
        timeoutMs,
        ttlMs: emuTtlMs,
      });
      const direct = normalizeRailGoRows(directRecords, compact);
      if (direct.rows.length > 0) {
        car = await loadEmuCarInfo({
          input,
          compact,
          base: railgoEmuBase,
          fetchImpl,
          timeoutMs,
          ttlMs: unitTtlMs,
        });
        return {
          unit: direct.displayId || input,
          source: 'railgo',
          rows: direct.rows,
          car,
          sawEmpty,
          errors,
        };
      }
      sawEmpty = true;
      car = await loadEmuCarInfo({
        input,
        compact,
        base: railgoEmuBase,
        fetchImpl,
        timeoutMs,
        ttlMs: unitTtlMs,
      });
      if (car?.id) {
        displayId = car.id;
        const records = await loadRailGoEmuRecords({
          base: railgoEmuBase,
          keyword: car.id,
          fetchImpl,
          timeoutMs,
          ttlMs: emuTtlMs,
        });
        const report = normalizeRailGoRows(records, compact);
        if (report.rows.length > 0) {
          return {
            unit: car.id,
            source: 'railgo',
            rows: report.rows,
            car,
            sawEmpty,
            errors,
          };
        }
      }
    } catch (error) {
      errors.push(`railgo-emu: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // rail.re 备用：按紧凑车组号查担当记录（没有配属信息）。
  if (provider !== 'railgo') {
    try {
      const records = await loadRailReRecords({
        base: railreBase,
        kind: 'emu',
        keyword: compact,
        fetchImpl,
        timeoutMs,
        ttlMs: emuTtlMs,
      });
      const rows = normalizeRailReRows(records);
      if (rows.length > 0) {
        return {
          unit: car?.id || input || compact,
          source: 'railre',
          rows,
          car,
          sawEmpty,
          errors,
        };
      }
      sawEmpty = true;
    } catch (error) {
      errors.push(`railre: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { unit: car?.id || displayId, source: '', rows: [], car, sawEmpty, errors };
}
