/**
 * 群聊「铁路漫游」：全群共享一条旅程。
 *
 * 规则摘要：
 * - 基地城市 = 群默认天气城市；任何人可从基地城市候选站找最近一班车（≥10 分钟）；
 * - 所有人可抢操作，到站前最后一条指令生效；动作默认在下一停靠站执行，也可指定前方下车站，发「留在车上」可撤单；
 * - 下车在站内等待（≥10 分钟可再上车；再上车时从当前站和同城候选站里挑随机班次）；
 * - 换乘 = 同站 ≥5 分钟后最近一班；返航 = 同站往基地城市或铁路枢纽方向的最近一班；
 * - 在基地城市下车、坐到重复车次、管理员结束、等待超时都会结算；
 * - 机器人不能主动发消息，所有推进都在收到指令时按当前时间懒结算。
 *
 * 数据来源：12306 车站大屏（最近发车）、RailGo 车次时刻 / EMU 车组、本地车站快照。
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  loadStationCoverForName,
  loadTrainModelCoverForCarType,
  resolveTrainLiveryForCard,
} from './railway.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const journeyCommands = [
  'journeyGuide',
  'journeyStart',
  'journeyStatus',
  'journeyAlight',
  'journeyTransfer',
  'journeyReturn',
  'journeyStay',
  'journeyBoard',
  'journeyEnd',
];

export const journeyHelpLine =
  '铁路漫游：发送「漫游介绍」看玩法与计分；上车 → 行程 → 下车 / 换乘 / 返航 [下车站] → 留在车上 / 旅行榜（群里 @我 发送，/模块 开 铁路漫游 后可用）';

const BOT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STATION_SNAPSHOT_PATH = join(BOT_ROOT, 'data', 'railway-stations.json');
const DEFAULT_STATE_PATH = join(BOT_ROOT, 'state', 'railway-journeys.json');
const UPSTREAM_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const LEAD_BOARD_MS = 10 * 60 * 1000;
const LEAD_TRANSFER_MS = 5 * 60 * 1000;
const WAIT_LIMIT_MS = 24 * 60 * 60 * 1000;
const BOARD_TTL_MS = 6 * 60 * 60 * 1000;
const TRAIN_TTL_MS = 5 * 60 * 1000;
const EMU_TTL_MS = 15 * 60 * 1000;
const MAX_CANDIDATE_STATIONS = 6;
const MAX_REPLAY_LEGS = 10;
const MAX_REPLY_CHARS = 700;
const HUB_CITIES = new Set([
  '北京',
  '天津',
  '秦皇岛',
  '沈阳',
  '哈尔滨',
  '济南',
  '郑州',
  '徐州',
  '上海',
  '武汉',
  '南昌',
  '广州',
  '西安',
  '杭州',
  '南京',
  '大同',
  '兰州',
]);

let stationIndexCache = null;
const boardCache = new Map();
const trainCache = new Map();
const emuCache = new Map();
let activeRandom = Math.random;

// ---------------------------------------------------------------------------
// 时间 / 文本 / 状态
// ---------------------------------------------------------------------------

function textValue(value) {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
}

function clipText(value, maxLength) {
  const text = textValue(value).replace(/\s+/gu, ' ').trim();
  return text.length <= maxLength ? text : `${text.slice(0, Math.max(1, maxLength - 1))}…`;
}

function toNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function beijingParts(ms) {
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
  };
}

function beijingDateKey(ms) {
  const { year, month, day } = beijingParts(ms);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function beijingTime(ms) {
  const { hour, minute } = beijingParts(ms);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function beijingDateTime(ms, nowMs = Date.now()) {
  const key = beijingDateKey(ms);
  const clock = beijingTime(ms);
  return key === beijingDateKey(nowMs) ? clock : `${key.slice(5)} ${clock}`;
}

function shiftDateKey(dateKey, days) {
  const [year, month, day] = dateKey.split('-').map(Number);
  return beijingDateKey(Date.UTC(year, month - 1, day) + days * 86_400_000 + 12 * 3_600_000);
}

function epochFromDateTime(dateKey, timeText) {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(textValue(timeText));
  if (!match) {
    return null;
  }
  const [year, month, day] = dateKey.split('-').map(Number);
  return Date.UTC(year, month - 1, day, Number(match[1]), Number(match[2])) - BEIJING_OFFSET_MS;
}

function minuteText(value) {
  const raw = textValue(value);
  const match = /(\d{1,2}):?(\d{2})/u.exec(raw);
  if (!match) {
    return '';
  }
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function resolveNow(now) {
  if (typeof now === 'function') {
    return Number(now());
  }
  if (Number.isFinite(now)) {
    return Number(now);
  }
  return Date.now();
}

function durationText(ms) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} 小时 ${minutes % 60} 分` : `${minutes} 分`;
}

function actionLabel(type) {
  return { alight: '下车', transfer: '换乘', return: '返航' }[type] || type;
}

function finishReasonText(reason) {
  return (
    {
      base: '回到基地城市，完赛',
      repeat: '坐到了重复车次，旅程结束',
      timeout: '在站等待超过 24 小时，旅程结束',
      manual: '管理员结束了旅程',
    }[reason] || '旅程结束'
  );
}

// ---------------------------------------------------------------------------
// 车站快照
// ---------------------------------------------------------------------------

function loadStationIndex() {
  if (stationIndexCache) {
    return stationIndexCache;
  }
  try {
    const payload = JSON.parse(readFileSync(STATION_SNAPSHOT_PATH, 'utf8'));
    const rows = Array.isArray(payload?.stations) ? payload.stations : [];
    const byName = new Map();
    const byCode = new Map();
    const byCity = new Map();
    for (const row of rows) {
      const [name, code, pinyin, short, cityCode, city, tmis, province, bureau] = row;
      const station = {
        name: textValue(name),
        code: textValue(code),
        pinyin: textValue(pinyin),
        short: textValue(short),
        cityCode: textValue(cityCode),
        city: textValue(city),
        tmis: textValue(tmis),
        province: textValue(province),
        bureau: textValue(bureau),
      };
      if (!station.name || !station.code) {
        continue;
      }
      byName.set(station.name, station);
      byCode.set(station.code, station);
      const list = byCity.get(station.city) ?? [];
      list.push(station);
      byCity.set(station.city, list);
    }
    stationIndexCache = { byName, byCode, byCity };
    return stationIndexCache;
  } catch {
    return null;
  }
}

function findStationByName(name) {
  const index = loadStationIndex();
  if (!index) {
    return null;
  }
  const text = textValue(name);
  return text
    ? (index.byName.get(text) ?? index.byName.get(text.replace(/站$/u, '')) ?? null)
    : null;
}

function cityOfStationName(name) {
  return findStationByName(name)?.city ?? '';
}

function candidateStationsForCity(city) {
  const index = loadStationIndex();
  if (!index) {
    return [];
  }
  const stations = index.byCity.get(city) ?? [];
  const preferred = stations.filter((station) => station.name.startsWith(city));
  const rest = stations.filter((station) => !station.name.startsWith(city));
  return [...preferred, ...rest].slice(0, MAX_CANDIDATE_STATIONS);
}

/**
 * 下车等待后再次「上车」的候选站：当前站 + 当前站所在城市的候选站。
 *
 * 用户要求（2026-12-03）：等待后可以上同城多站的随机班次；换乘 / 返航仍保持「同站」，
 * 不经过这里（见 applyAlightAction）。上限比首次上车多 1 个，保证当前站即使被
 * MAX_CANDIDATE_STATIONS 截断也不会丢；候选站太多会放大 12306 大屏请求，因此不放开全城。
 */
function waitingBoardStations(station) {
  const city = textValue(station?.city);
  const candidates = city ? candidateStationsForCity(city) : [];
  const merged = [];
  const seen = new Set();
  for (const item of [station, ...candidates]) {
    if (!item?.name) {
      continue;
    }
    const key = `${item.code || ''}|${item.name}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(item);
  }
  return merged.slice(0, MAX_CANDIDATE_STATIONS + 1);
}

// ---------------------------------------------------------------------------
// 上游请求与缓存
// ---------------------------------------------------------------------------

async function fetchJson(
  fetchImpl,
  url,
  { method = 'GET', body, timeoutMs = 10_000, headers } = {},
) {
  const response = await fetchImpl(url, {
    method,
    body,
    headers: {
      'User-Agent': UPSTREAM_USER_AGENT,
      Accept: 'application/json',
      ...(headers ?? {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response || response.ok === false) {
    throw new Error(`上游返回 HTTP ${response?.status ?? '错误'}`);
  }
  return response.json();
}

function readCache(cache, key) {
  const entry = cache.get(key);
  if (!entry) {
    return null;
  }
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function writeCache(cache, key, value, ttlMs) {
  if (cache.size > 200) {
    cache.clear();
  }
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

function railgoBase(config) {
  return textValue(config?.railway?.railgoBase) || 'https://rg-api.zenglingkun.cn';
}

function railgoEmuBase(config) {
  return textValue(config?.railway?.railgoEmuBase) || 'https://emu.railgo.zenglingkun.cn';
}

function rail12306Base(config) {
  return textValue(config?.railway?.rail12306MobileBase) || 'https://mobile.12306.cn';
}

function parseOriginDateKey(value) {
  const text = textValue(value);
  const match = /^(\d{4})(\d{2})(\d{2})$/u.exec(text);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : '';
}

/** 车站当日大屏：返回该站所有有开点的列车，按发车时刻升序；缓存 6 小时。 */
async function loadStationBoard({ fetchImpl, config, station, dateKey }) {
  const cacheKey = `${station.code}|${dateKey}`;
  const cached = readCache(boardCache, cacheKey);
  if (cached) {
    return cached;
  }
  const url = `${rail12306Base(config)}/wxxcx/wechat/bigScreen/queryTrainByStation`;
  const body = `train_start_date=${dateKey.replace(/-/gu, '')}&train_station_code=${encodeURIComponent(
    station.code,
  )}`;
  const payload = await fetchJson(fetchImpl, url, {
    method: 'POST',
    body,
    timeoutMs: 12_000,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: 'https://mobile.12306.cn/wxxcx/',
      Origin: 'https://mobile.12306.cn',
      'X-Requested-With': 'XMLHttpRequest',
    },
  });
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const departures = [];
  for (const row of rows) {
    const trainCode = textValue(row?.station_train_code);
    const startTime = minuteText(row?.start_time);
    if (!trainCode || !startTime) {
      continue;
    }
    const arriveTime = minuteText(row?.arrive_time);
    const endStation = textValue(row?.end_station_name);
    // 终到本站的「到达行」在 12306 大屏里 start_time 与 arrive_time 相同（如 G712 大连北 16:03），
    // 这种不能当作可上车班次；终到站就是本站的行也排除。
    if (arriveTime && arriveTime === startTime) {
      continue;
    }
    if (endStation && endStation === station.name) {
      continue;
    }
    departures.push({
      trainCode,
      startTime,
      arriveTime,
      startStation: textValue(row?.start_station_name),
      endStation,
      carType: textValue(row?.train_style) || textValue(row?.jiaolu_train_style),
      originDateKey: parseOriginDateKey(row?.start_train_date ?? row?.start_date) || dateKey,
    });
  }
  departures.sort((left, right) => left.startTime.localeCompare(right.startTime, 'en'));
  return writeCache(boardCache, cacheKey, departures, BOARD_TTL_MS);
}

/** RailGo 车次时刻，用于当前列车到站/终点判断。 */
async function loadRailgoTimetable({ fetchImpl, config, trainCode }) {
  const cacheKey = `railgo:train:${trainCode}`;
  const cached = readCache(trainCache, cacheKey);
  if (cached) {
    return cached;
  }
  const url = `${railgoBase(config)}/api/v2/getTrainMain?trainNum=${encodeURIComponent(trainCode)}`;
  const payload = await fetchJson(fetchImpl, url, { timeoutMs: 10_000 });
  if (payload?.success === false) {
    throw new Error(textValue(payload?.msg) || '车次数据返回失败');
  }
  const timetable = Array.isArray(payload?.data?.timetable) ? payload.data.timetable : [];
  const stops = timetable
    .map((row) => ({
      station: textValue(row?.station),
      stationCode: textValue(row?.stationTelecode),
      arrival: minuteText(row?.arrive),
      departure: minuteText(row?.depart),
      day: Math.max(0, toNumber(row?.day)),
      stopTime: Math.max(0, toNumber(row?.stopTime)),
    }))
    .filter((stop) => stop.station);
  if (stops.length === 0) {
    throw new Error('车次时刻为空');
  }
  return writeCache(
    trainCache,
    cacheKey,
    { trainCode, carType: textValue(payload?.data?.car), stops },
    TRAIN_TTL_MS,
  );
}

/** 12306 备用时刻：RailGo 查不到时用，覆盖普速/城际更全。 */
async function load12306Timetable({ fetchImpl, config, trainCode, originDateKey }) {
  const dateKey = textValue(originDateKey) || beijingDateKey(Date.now());
  const cacheKey = `12306:train:${trainCode}:${dateKey}`;
  const cached = readCache(trainCache, cacheKey);
  if (cached) {
    return cached;
  }
  const body = new URLSearchParams({
    trainCode,
    startDay: dateKey.replace(/-/gu, ''),
    startTime: '',
    endDay: '',
    endTime: '',
  });
  const payload = await fetchJson(
    fetchImpl,
    `${rail12306Base(config)}/wxxcx/wechat/main/travelServiceQrcodeTrainInfo`,
    {
      method: 'POST',
      body: body.toString(),
      timeoutMs: 10_000,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: 'https://mobile.12306.cn/wxxcx/',
        Origin: 'https://mobile.12306.cn',
        'X-Requested-With': 'XMLHttpRequest',
      },
    },
  );
  if (!payload || payload.status === false) {
    throw new Error(textValue(payload?.msg) || '12306 车次时刻返回失败');
  }
  const timetable = Array.isArray(payload?.data?.trainDetail?.stopTime)
    ? payload.data.trainDetail.stopTime
    : [];
  const stops = timetable
    .map((row) => ({
      station: textValue(row?.stationName),
      stationCode: textValue(row?.stationTelecode),
      arrival: minuteText(row?.arriveTime),
      departure: minuteText(row?.startTime),
      day: Math.max(0, toNumber(row?.dayDifference)),
      stopTime: Math.max(0, toNumber(row?.stopover_time)),
    }))
    .filter((stop) => stop.station);
  if (stops.length === 0) {
    throw new Error('12306 车次时刻为空');
  }
  const rawCarType = textValue(timetable[0]?.train_style);
  return writeCache(
    trainCache,
    cacheKey,
    {
      trainCode,
      carType: rawCarType.split('_')[0] || '',
      stops,
      source: '12306',
    },
    TRAIN_TTL_MS,
  );
}

/** 当前列车时刻：RailGo 优先，失败时退回 12306。 */
async function loadTrainTimetable({ fetchImpl, config, trainCode, originDateKey }) {
  const cacheKey = `train:${trainCode}`;
  const cached = readCache(trainCache, cacheKey);
  if (cached) {
    return cached;
  }
  let timetable;
  try {
    timetable = await loadRailgoTimetable({ fetchImpl, config, trainCode });
  } catch (railgoError) {
    try {
      timetable = await load12306Timetable({ fetchImpl, config, trainCode, originDateKey });
    } catch {
      throw railgoError;
    }
  }
  return writeCache(trainCache, cacheKey, timetable, TRAIN_TTL_MS);
}

/** 当前列车最新担当车组号；普速通常没有，失败静默为空。 */
async function loadTrainUnit({ fetchImpl, config, trainCode }) {
  const cacheKey = `emu:${trainCode}`;
  const cached = readCache(emuCache, cacheKey);
  if (cached !== null) {
    return cached;
  }
  try {
    const url = `${railgoEmuBase(config)}/api/query?keyword=${encodeURIComponent(trainCode)}`;
    const payload = await fetchJson(fetchImpl, url, { timeoutMs: 8_000 });
    const rows = Array.isArray(payload?.data) ? payload.data : [];
    const matched = rows
      .filter((row) => {
        const codes = Array.isArray(row?.trainNum) ? row.trainNum : [row?.trainNum];
        return codes
          .flatMap((item) => textValue(item).split('/'))
          .map((item) => item.trim().toUpperCase())
          .includes(trainCode.toUpperCase());
      })
      .sort((left, right) =>
        textValue(right?.runDate).localeCompare(textValue(left?.runDate), 'en'),
      );
    const units =
      matched.length > 0
        ? (Array.isArray(matched[0]?.trainCode) ? matched[0].trainCode : [matched[0]?.trainCode])
            .map((item) => textValue(item).toUpperCase())
            .filter(Boolean)
        : [];
    return writeCache(emuCache, cacheKey, units.join('/'), EMU_TTL_MS);
  } catch {
    return writeCache(emuCache, cacheKey, '', EMU_TTL_MS);
  }
}

// ---------------------------------------------------------------------------
// 找车
// ---------------------------------------------------------------------------

async function findNextDeparture({
  fetchImpl,
  config,
  stations,
  afterMs,
  targetCities,
  excludeTrainCodes = [],
  randomWindowMs = 0,
  random = activeRandom,
}) {
  const exclude = new Set(excludeTrainCodes.map((code) => code.toUpperCase()));
  let dateKey = beijingDateKey(afterMs);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const candidates = [];
    for (const station of stations) {
      let departures;
      try {
        departures = await loadStationBoard({ fetchImpl, config, station, dateKey });
      } catch {
        continue;
      }
      for (const departure of departures) {
        const epoch = epochFromDateTime(dateKey, departure.startTime);
        if (epoch === null || epoch < afterMs) {
          continue;
        }
        if (exclude.has(departure.trainCode.toUpperCase())) {
          continue;
        }
        if (targetCities && targetCities.size > 0) {
          const endCity = cityOfStationName(departure.endStation);
          if (!endCity || !targetCities.has(endCity)) {
            continue;
          }
        }
        candidates.push({ station, departure, departureEpoch: epoch, dateKey });
      }
    }
    if (candidates.length > 0) {
      candidates.sort((left, right) => left.departureEpoch - right.departureEpoch);
      // 上车/换乘：从最近可用班次起，在 30 分钟窗口内随机挑一班；返航（窗口 0）保持最近一班。
      if (randomWindowMs > 0) {
        const firstEpoch = candidates[0].departureEpoch;
        const pool = candidates.filter(
          (candidate) => candidate.departureEpoch < firstEpoch + randomWindowMs,
        );
        const index = Math.min(pool.length - 1, Math.floor(random() * pool.length));
        return pool[Math.max(0, index)] ?? candidates[0];
      }
      return candidates[0];
    }
    dateKey = shiftDateKey(dateKey, 1);
  }
  return null;
}

/**
 * 找一班「能取到时刻表」的车：先按规则选，选中的车次如果 RailGo / 12306 都查不到，
 * 就排除它再选，最多尝试 3 次。这样不会上到一辆之后完全无法推进的车。
 */
async function findTrackableDeparture(options) {
  const tried = new Set();
  const baseExcluded = options.excludeTrainCodes ?? [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const found = await findNextDeparture({
      ...options,
      excludeTrainCodes: [...baseExcluded, ...tried],
    });
    if (!found) {
      return null;
    }
    try {
      const timetable = await loadTrainTimetable({
        fetchImpl: options.fetchImpl,
        config: options.config,
        trainCode: found.departure.trainCode,
        originDateKey: found.departure.originDateKey,
      });
      return { ...found, timetable };
    } catch {
      tried.add(found.departure.trainCode);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 状态存储
// ---------------------------------------------------------------------------

function resolveStatePath(config) {
  return textValue(config?.journey?.statePath) || DEFAULT_STATE_PATH;
}

function loadState(config) {
  try {
    const payload = JSON.parse(readFileSync(resolveStatePath(config), 'utf8'));
    if (payload && typeof payload === 'object') {
      // 旧状态可能保存了同一个群的多段旅程；只保留排序后的第一条（最好成绩）。
      const seenGroups = new Set();
      const leaderboard = (Array.isArray(payload.leaderboard) ? payload.leaderboard : [])
        .slice()
        .sort((left, right) => (right.score ?? 0) - (left.score ?? 0))
        .filter((entry) => {
          if (!entry?.groupId || seenGroups.has(entry.groupId)) {
            return false;
          }
          seenGroups.add(entry.groupId);
          return true;
        });
      return {
        version: 1,
        groups: payload.groups && typeof payload.groups === 'object' ? payload.groups : {},
        leaderboard,
      };
    }
  } catch {
    // 文件不存在或损坏时从空状态开始。
  }
  return { version: 1, groups: {}, leaderboard: [] };
}

function saveState(config, state) {
  try {
    const path = resolveStatePath(config);
    mkdirSync(dirname(path), { recursive: true });
    const tempPath = `${path}.tmp`;
    writeFileSync(tempPath, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tempPath, path);
  } catch {
    // 写盘失败时保留内存状态。
  }
}

function groupMask(groupId) {
  const text = textValue(groupId);
  return text.length <= 6 ? text : `群 ${text.slice(-4)}`;
}

// ---------------------------------------------------------------------------
// 旅程模型
// ---------------------------------------------------------------------------

function newJourney(groupId, baseCity, actor, nowMs) {
  return {
    groupId,
    baseCity,
    status: 'riding',
    createdAt: nowMs,
    createdBy: actor,
    statusSince: nowMs,
    current: null,
    currentView: null,
    pending: null,
    waiting: null,
    lastBoarding: null,
    legs: [],
    trainCodes: [],
    visitedStations: [],
    visitedCities: [],
    hubs: [],
    transfers: 0,
    participants: {},
    lastActor: actor,
    autoNote: '',
    finishReason: '',
    finishedAt: 0,
    score: 0,
  };
}

function noteActor(journey, actor) {
  if (!actor?.userId) {
    return;
  }
  const entry = journey.participants[actor.userId] ?? { name: actor.name || '群成员', ops: 0 };
  entry.name = actor.name || entry.name;
  entry.ops += 1;
  journey.participants[actor.userId] = entry;
  journey.lastActor = { userId: actor.userId, name: entry.name };
}

function actorFromContext(context) {
  return {
    userId: textValue(context?.userId),
    name: textValue(context?.userName) || '群成员',
  };
}

function stationOfStop(stop) {
  const found = findStationByName(stop.station);
  return {
    name: stop.station,
    code: stop.stationCode || found?.code || '',
    city: found?.city || '',
  };
}

function recordVisit(journey, station) {
  if (!station?.name) {
    return;
  }
  if (!journey.visitedStations.includes(station.name)) {
    journey.visitedStations.push(station.name);
  }
  if (station.city && !journey.visitedCities.includes(station.city)) {
    journey.visitedCities.push(station.city);
  }
  if (station.city && HUB_CITIES.has(station.city) && !journey.hubs.includes(station.city)) {
    journey.hubs.push(station.city);
  }
}

function beginLeg(
  journey,
  { trainCode, originDateKey, carType, unit, station, boardEpoch, endStation },
) {
  journey.current = {
    trainCode,
    originDateKey,
    carType: carType || '',
    unit: unit || '',
    boardStation: station,
    boardEpoch,
    endStation: endStation || '',
  };
  journey.currentView = null;
  journey.status = 'riding';
  journey.statusSince = boardEpoch;
  journey.pending = null;
  journey.waiting = null;
  if (!journey.trainCodes.includes(trainCode.toUpperCase())) {
    journey.trainCodes.push(trainCode.toUpperCase());
  }
  recordVisit(journey, station);
}

function recordLeg(journey, { from, to, alightEpoch, passedStops }) {
  if (!journey.current) {
    return;
  }
  journey.legs.push({
    trainCode: journey.current.trainCode,
    carType: journey.current.carType,
    unit: journey.current.unit,
    from,
    to,
    boardEpoch: journey.current.boardEpoch,
    alightEpoch,
    passedStops,
  });
  recordVisit(journey, to);
}

function baseScore(journey) {
  return (
    journey.visitedStations.length * 10 +
    journey.visitedCities.length * 20 +
    journey.hubs.length * 25 +
    journey.legs.length * 15 +
    journey.legs.reduce((sum, leg) => sum + (leg.passedStops || 0), 0) * 2 +
    journey.transfers * 5
  );
}

function settleJourney(state, journey, reason, nowMs) {
  journey.status = 'finished';
  journey.finishedAt = nowMs;
  journey.finishReason = reason;
  journey.finishedAt = nowMs;
  journey.score =
    reason === 'base'
      ? baseScore(journey) + 100
      : Math.max(0, baseScore(journey) - (reason === 'timeout' ? 20 : 0));
  // 每个群只保留历史最好成绩，避免同一群刷屏占满跨群榜。
  const entry = {
    groupId: journey.groupId,
    groupMask: groupMask(journey.groupId),
    score: journey.score,
    reason,
    baseCity: journey.baseCity,
    at: nowMs,
    rides: journey.legs.length,
    stations: journey.visitedStations.length,
    cities: journey.visitedCities.length,
    hubs: journey.hubs.length,
    passStopCount: journey.legs.reduce((sum, leg) => sum + (leg.passedStops || 0), 0),
    durationMs: Math.max(0, nowMs - journey.createdAt),
    participants: Object.values(journey.participants).reduce((sum, item) => sum + item.ops, 0),
  };
  const previousBest = state.leaderboard.find((item) => item.groupId === journey.groupId);
  if (!previousBest || entry.score > previousBest.score) {
    state.leaderboard = state.leaderboard.filter((item) => item.groupId !== journey.groupId);
    state.leaderboard.push(entry);
  }
  state.leaderboard.sort((left, right) => right.score - left.score || left.at - right.at);
  state.leaderboard = state.leaderboard.slice(0, 100);
}

function stopEpochs(leg, stops) {
  return stops
    .map((stop) => {
      const time = stop.arrival || stop.departure;
      const base = epochFromDateTime(leg.originDateKey, time);
      return {
        ...stop,
        epoch: base === null ? Number.NaN : base + stop.day * 86_400_000,
      };
    })
    .filter((stop) => Number.isFinite(stop.epoch));
}

/** 懒结算：把旅程推进到 nowMs，返回 { changed, note }。 */
async function advanceJourney({ fetchImpl, config, state, journey, nowMs }) {
  let changed = false;
  for (let guard = 0; guard < MAX_REPLAY_LEGS; guard += 1) {
    if (journey.status === 'finished') {
      return { changed, note: '', justSettled: journey.finishReason };
    }
    if (journey.status === 'waiting') {
      const waiting = journey.waiting;
      if (!waiting) {
        return { changed, note: '' };
      }
      if (nowMs - waiting.since >= WAIT_LIMIT_MS) {
        settleJourney(state, journey, 'timeout', nowMs);
        state.groups[journey.groupId] = journey;
        return { changed: true, note: '在站等待超过 24 小时，旅程结束。', justSettled: 'timeout' };
      }
      return { changed, note: '' };
    }
    if (journey.status !== 'riding' || !journey.current) {
      return { changed, note: '' };
    }
    const leg = journey.current;
    let timetable;
    try {
      timetable = await loadTrainTimetable({
        fetchImpl,
        config,
        trainCode: leg.trainCode,
        originDateKey: leg.originDateKey,
      });
    } catch {
      return { changed, note: '车次时刻暂时取不到，稍后再试。' };
    }
    const stops = stopEpochs(leg, timetable.stops);
    if (stops.length === 0) {
      return { changed, note: '车次时刻暂时取不到，稍后再试。' };
    }
    if (!leg.carType) {
      leg.carType = timetable.carType || '';
    }
    if (!leg.unit) {
      leg.unit = await loadTrainUnit({ fetchImpl, config, trainCode: leg.trainCode });
    }
    const boardIndex = Math.max(
      0,
      stops.findIndex((stop) => stop.epoch >= leg.boardEpoch - 60_000),
    );
    const endIndex = stops.length - 1;
    // 上车站本身不能作为「下一停靠站」执行下车/换乘/返航；从上车站之后开始找。
    const passed = stops
      .slice(boardIndex + 1)
      .map((stop, offset) => ({ stop, index: boardIndex + 1 + offset }))
      .filter((item) => item.stop.epoch <= nowMs);
    // 边角情况：上车站就是终点站（数据异常或短途），按终到处理。
    if (boardIndex >= endIndex) {
      const stop = stops[endIndex];
      if (stop.epoch > nowMs) {
        journey.currentView = {
          trainCode: leg.trainCode,
          carType: leg.carType,
          unit: leg.unit,
          boardIndex,
          endIndex,
          nextIndex: endIndex,
          stops,
        };
        return { changed, note: '' };
      }
      const from = leg.boardStation;
      const to = stationOfStop(stop);
      recordLeg(journey, { from, to, alightEpoch: stop.epoch, passedStops: 0 });
      journey.pending = null;
      if (to.city === journey.baseCity) {
        settleJourney(state, journey, 'base', nowMs);
        state.groups[journey.groupId] = journey;
        return { changed: true, note: '在基地城市下车，旅程完赛。', justSettled: 'base' };
      }
      journey.status = 'waiting';
      journey.waiting = { station: to, since: stop.epoch, by: journey.lastActor };
      journey.current = null;
      journey.currentView = null;
      journey.autoNote = `已在终点站 ${to.name} 自动下车`;
      state.groups[journey.groupId] = journey;
      return { changed: true, note: '' };
    }
    journey.currentView = {
      trainCode: leg.trainCode,
      carType: leg.carType,
      unit: leg.unit,
      boardIndex,
      endIndex,
      nextIndex:
        passed.length > 0
          ? Math.min(endIndex, passed[passed.length - 1].index + 1)
          : Math.min(endIndex, boardIndex + 1),
      stops,
    };
    if (passed.length === 0) {
      return { changed, note: '' };
    }
    let acted = false;
    for (const { stop, index } of passed) {
      const isTerminus = index === endIndex;
      const pending = journey.pending;
      const hasTargetStop = pending && Number.isInteger(pending.targetIndex);
      const pendingApplies =
        pending &&
        stop.epoch <= nowMs + 1_000 &&
        (hasTargetStop ? index >= pending.targetIndex : stop.epoch >= pending.at - 1_000);
      if (pendingApplies) {
        const from = leg.boardStation;
        const to = stationOfStop(stop);
        recordLeg(journey, {
          from,
          to,
          alightEpoch: stop.epoch,
          passedStops: Math.max(0, index - boardIndex),
        });
        journey.pending = null;
        if (to.city === journey.baseCity) {
          settleJourney(state, journey, 'base', nowMs);
          state.groups[journey.groupId] = journey;
          return { changed: true, note: '在基地城市下车，旅程完赛。', justSettled: 'base' };
        }
        await applyAlightAction({
          fetchImpl,
          config,
          state,
          journey,
          station: to,
          stop,
          nowMs,
          action: pending.type,
          actor: pending.by,
        });
        if (journey.status === 'finished') {
          state.groups[journey.groupId] = journey;
          return {
            changed: true,
            note: finishReasonText(journey.finishReason),
            justSettled: journey.finishReason,
          };
        }
        changed = true;
        acted = true;
        break;
      }
      if (isTerminus) {
        const from = leg.boardStation;
        const to = stationOfStop(stop);
        recordLeg(journey, {
          from,
          to,
          alightEpoch: stop.epoch,
          passedStops: Math.max(0, index - boardIndex),
        });
        journey.pending = null;
        if (to.city === journey.baseCity) {
          settleJourney(state, journey, 'base', nowMs);
          state.groups[journey.groupId] = journey;
          return { changed: true, note: '在基地城市下车，旅程完赛。', justSettled: 'base' };
        }
        journey.status = 'waiting';
        journey.waiting = { station: to, since: stop.epoch, by: journey.lastActor };
        journey.current = null;
        journey.currentView = null;
        journey.autoNote = `已在终点站 ${to.name} 自动下车`;
        changed = true;
        acted = true;
        break;
      }
    }
    if (!acted) {
      return { changed, note: '' };
    }
  }
  return { changed, note: '推进层数过多，发送「行程」查看当前状态。' };
}

async function applyAlightAction({
  fetchImpl,
  config,
  state,
  journey,
  station,
  stop,
  nowMs,
  action,
  actor,
}) {
  if (action === 'alight') {
    journey.status = 'waiting';
    journey.waiting = { station, since: stop.epoch, by: actor };
    journey.current = null;
    journey.currentView = null;
    journey.autoNote = `在 ${station.name} 下车等待`;
    return;
  }
  const targetCities = action === 'return' ? new Set([journey.baseCity, ...HUB_CITIES]) : null;
  const found = await findTrackableDeparture({
    fetchImpl,
    config,
    stations: [station],
    afterMs: stop.epoch + LEAD_TRANSFER_MS,
    targetCities,
    excludeTrainCodes: journey.current ? [journey.current.trainCode] : [],
    // 换乘随机 30 分钟窗口；返航随机窗为 0（取最近一班）。
    randomWindowMs: action === 'transfer' ? 30 * 60 * 1000 : 0,
  });
  const currentCode = journey.current ? journey.current.trainCode : '';
  if (!found) {
    journey.status = 'waiting';
    journey.waiting = { station, since: stop.epoch, by: actor };
    journey.current = null;
    journey.currentView = null;
    journey.autoNote =
      action === 'return'
        ? `${station.name} 暂时没有往基地/枢纽方向的车，已下车等待`
        : `${station.name} 暂时没有可换乘的车，已下车等待`;
    return;
  }
  if (journey.trainCodes.includes(found.departure.trainCode.toUpperCase())) {
    journey.current = null;
    settleJourney(state, journey, 'repeat', nowMs);
    return;
  }
  if (action === 'transfer') {
    journey.transfers += 1;
  }
  const unit = await loadTrainUnit({ fetchImpl, config, trainCode: found.departure.trainCode });
  beginLeg(journey, {
    trainCode: found.departure.trainCode,
    originDateKey: found.departure.originDateKey,
    carType: found.departure.carType,
    unit,
    station,
    boardEpoch: found.departureEpoch,
    endStation: found.departure.endStation,
  });
  journey.autoNote = `${
    action === 'return' ? '已下单返航' : '已换乘'
  }：${found.departure.trainCode} ${beijingDateTime(found.departureEpoch, nowMs)} 开`;
  // 换乘/返航成功时记下新一段的上车信息，下一条指令里用它出「换乘上车卡」。
  journey.lastBoarding = {
    station,
    trainCode: found.departure.trainCode,
    originDateKey: found.departure.originDateKey,
    carType: found.departure.carType,
    unit,
    endStation: found.departure.endStation,
    boardEpoch: found.departureEpoch,
    action: action === 'return' ? 'return' : 'transfer',
  };
  void currentCode;
}

// ---------------------------------------------------------------------------
// 文案与卡片
// ---------------------------------------------------------------------------

/** 限时加载车站封面图：慢或失败都返回 null，不阻塞指令。 */
async function loadCoverFast({ fetchImpl, config, logger, stationName }) {
  try {
    const result = await Promise.race([
      loadStationCoverForName({ config, fetchImpl, logger, stationName }),
      new Promise((resolve) => {
        // 求闻百科偶尔较慢；给封面多留一点时间，避免整张卡静默丢图。
        const timer = setTimeout(() => resolve(null), 4000);
        timer.unref?.();
      }),
    ]);
    if (!result?.imageDataUri) {
      logger?.info?.(`铁路漫游车站封面暂不可用：${stationName}`);
      return null;
    }
    return result;
  } catch {
    return null;
  }
}

/** 限时加载车型百科封面：慢或失败都返回 null，不阻塞行程卡。 */
async function loadTrainMediaFast({ fetchImpl, config, logger, carType, unit }) {
  if (!textValue(carType) && !textValue(unit)) {
    return null;
  }
  try {
    const result = await Promise.race([
      loadTrainModelCoverForCarType({ config, fetchImpl, logger, carType, unit }),
      new Promise((resolve) => {
        // 车型封面是锦上添花：给 1.8 秒，超时就先出卡（下次命中缓存）。
        const timer = setTimeout(() => resolve(null), 1800);
        timer.unref?.();
      }),
    ]);
    return result?.imageDataUri ? result : null;
  } catch {
    return null;
  }
}

function buildNoticeCard({
  icon,
  title,
  eyebrow,
  meta,
  description,
  cover,
  footer,
  stops,
  stopsTitle,
  stopsNote,
}) {
  return {
    type: 'notice',
    icon,
    title,
    eyebrow,
    color: '#168F78',
    imageDataUri: cover?.imageDataUri ?? '',
    imageCredit: cover?.credit ?? '',
    meta: meta.filter(Boolean),
    description,
    stops: Array.isArray(stops) ? stops : [],
    stopsTitle: stopsTitle || '',
    stopsNote: stopsNote || '',
    footer,
  };
}

/** 上车卡上的经停站预览：从上车站开始，最多 14 行，末尾标注还有多少站。 */
function buildBoardingStops({ timetable, stationName, originDateKey, boardEpoch }) {
  const stops = Array.isArray(timetable?.stops) ? timetable.stops : [];
  if (stops.length === 0) {
    return { rows: [], note: '' };
  }
  let boardIndex = stops.findIndex((stop) => stop.station === stationName);
  if (boardIndex < 0) {
    boardIndex = Math.max(
      0,
      stops.findIndex((stop) => stop.departure && stop.departure === beijingTime(boardEpoch)),
    );
  }
  const upcoming = stops.slice(Math.max(0, boardIndex));
  const shown = upcoming.slice(0, 14);
  const dateKey = textValue(originDateKey) || beijingDateKey(boardEpoch);
  const boardClock = beijingTime(boardEpoch);
  const rows = shown.map((stop, index) => {
    const isBoard = index === 0;
    const isLast = index === shown.length - 1 && upcoming.length <= shown.length;
    const dayOffset = Math.max(0, Number(stop.day) || 0) * 86_400_000;
    const base = (value) => {
      const epoch = epochFromDateTime(dateKey, value);
      return epoch === null ? null : epoch + dayOffset;
    };
    const middleTimes = [stop.arrival, stop.departure].filter(Boolean);
    const timeText = isBoard
      ? boardClock
      : isLast
        ? stop.arrival || stop.departure
        : middleTimes.join('/');
    const epoch = isBoard
      ? boardEpoch
      : base(isLast ? stop.arrival || stop.departure : stop.arrival || stop.departure);
    const detailParts = [];
    if (isBoard) {
      detailParts.push('上车站');
    }
    if (isLast) {
      detailParts.push('终到');
    }
    if (!isBoard && stop.stopTime > 0) {
      detailParts.push(`停 ${stop.stopTime} 分`);
    }
    return {
      label: stop.station,
      detail: detailParts.join(' · '),
      time:
        isBoard || isLast
          ? epoch === null
            ? timeText
            : beijingDateTime(epoch, boardEpoch)
          : `${stop.day > 0 ? `+${stop.day} ` : ''}${timeText}`,
    };
  });
  return {
    rows,
    note:
      upcoming.length > shown.length
        ? `另有 ${upcoming.length - shown.length} 站，发送「行程」查看完整时间轴`
        : '',
  };
}

/** 上车提示卡：车站封面 + 登录图标 + 本车经停站时刻。 */
async function buildBoardNotice({
  fetchImpl,
  config,
  logger,
  baseCity,
  station,
  trainCode,
  carType,
  unit,
  endStation,
  boardEpoch,
  nowMs,
  timetable,
  originDateKey,
  title = `已上车 ${trainCode}`,
  cover: providedCover,
}) {
  const cover =
    providedCover === undefined
      ? await loadCoverFast({
          fetchImpl,
          config,
          logger,
          stationName: station.name,
        })
      : providedCover;
  const boarding = buildBoardingStops({
    timetable,
    stationName: station.name,
    originDateKey,
    boardEpoch,
  });
  return buildNoticeCard({
    icon: 'login',
    title,
    eyebrow: `铁路漫游 · 基地 ${baseCity}`,
    meta: [
      `${station.name} ${beijingDateTime(boardEpoch, nowMs)} 开`,
      carType,
      unit ? `车组 ${unit}` : '',
      endStation ? `终到 ${endStation}` : '',
    ],
    description: [
      boarding.rows.length > 0
        ? '本车经停站与时刻如下；发送「行程」查看实时进度，或决定下车 / 换乘 / 返航。'
        : '发送「行程」查看下一站，或决定下车 / 换乘 / 返航。',
    ],
    stops: boarding.rows,
    stopsTitle: '经停站',
    stopsNote: boarding.note,
    cover,
    footer: `数据：12306 大屏 · ${beijingTime(nowMs)}`,
  });
}

/** 换乘/返航上车卡：复用上车卡版式，保留换乘站封面和本车经停站。 */
async function buildTransferNotice({ fetchImpl, config, logger, journey, boarding, nowMs }) {
  // 封面和时刻并行取，减少换乘卡的总等待时间。
  const [timetable, cover] = await Promise.all([
    loadTrainTimetable({
      fetchImpl,
      config,
      trainCode: boarding.trainCode,
      originDateKey: boarding.originDateKey,
    }).catch(() => null),
    loadCoverFast({
      fetchImpl,
      config,
      logger,
      stationName: boarding.station.name,
    }),
  ]);
  return buildBoardNotice({
    fetchImpl,
    config,
    logger,
    baseCity: journey.baseCity,
    station: boarding.station,
    trainCode: boarding.trainCode,
    carType: boarding.carType,
    unit: boarding.unit,
    endStation: boarding.endStation,
    boardEpoch: boarding.boardEpoch,
    nowMs,
    timetable,
    originDateKey: boarding.originDateKey,
    cover,
    title:
      boarding.action === 'return'
        ? `已返航 ${boarding.trainCode}`
        : `已换乘 ${boarding.trainCode}`,
  });
}

/** 下车提示卡：车站封面 + 登出图标。 */
async function buildAlightNotice({
  fetchImpl,
  config,
  logger,
  baseCity,
  station,
  title,
  description,
  nowMs,
}) {
  const cover = await loadCoverFast({
    fetchImpl,
    config,
    logger,
    stationName: station.name,
  });
  return buildNoticeCard({
    icon: 'logout',
    title,
    eyebrow: `铁路漫游 · 基地 ${baseCity}`,
    meta: [station.name],
    description,
    cover,
    footer: `铁路漫游 · ${beijingTime(nowMs)}`,
  });
}

function pendingActionText(journey, nowMs) {
  const pending = journey.pending;
  if (!pending) {
    return '无待定指令，到站继续乘坐';
  }
  if (pending.targetStation) {
    return `待定「${actionLabel(pending.type)}」将于 ${pending.targetStation.name} ${beijingDateTime(
      pending.targetEpoch,
      nowMs,
    )} 执行`;
  }
  return `待定「${actionLabel(pending.type)}」，将在下一停靠站执行`;
}

/** 当前车次前方还没到的停靠站（含终点站）。 */
function upcomingTargetStops(journey, nowMs) {
  const view = journey.currentView;
  if (!view) {
    return [];
  }
  const list = [];
  for (let index = view.boardIndex + 1; index <= view.endIndex; index += 1) {
    const stop = view.stops[index];
    if (!stop || stop.epoch <= nowMs) {
      continue;
    }
    list.push({ index, stop, station: stationOfStop(stop) });
  }
  return list;
}

function resolveTargetStop(journey, targetName, nowMs) {
  const name = textValue(targetName).replace(/站$/u, '');
  const candidates = upcomingTargetStops(journey, nowMs);
  const exact = candidates.filter((item) => item.station.name.replace(/站$/u, '') === name);
  const matches =
    exact.length > 0 ? exact : candidates.filter((item) => item.station.name.includes(name));
  return { matches, candidates };
}

function autoNodeText(journey, nowMs) {
  if (journey.status === 'waiting' && journey.waiting) {
    return `等待中：${beijingDateTime(journey.waiting.since + WAIT_LIMIT_MS, nowMs)} 前无人上车将结算（超时）`;
  }
  if (journey.status === 'riding' && journey.current) {
    const view = journey.currentView;
    const nextStop = view && view.stops[view.nextIndex] ? view.stops[view.nextIndex] : null;
    const terminus = view && view.stops[view.endIndex] ? view.stops[view.endIndex] : null;
    const pendingText = pendingActionText(journey, nowMs);
    const parts = [];
    if (nextStop) {
      parts.push(`下一站 ${nextStop.station} ${beijingDateTime(nextStop.epoch, nowMs)} 到`);
    }
    if (terminus) {
      parts.push(
        `终点 ${terminus.station} ${beijingDateTime(terminus.epoch, nowMs)} 到，终到自动下车`,
      );
    }
    parts.push(pendingText);
    return parts.join('；');
  }
  return '';
}

function formatLegLine(leg, index, nowMs) {
  return `${index + 1}. ${leg.trainCode} ${leg.from.name} → ${leg.to.name}（${beijingDateTime(
    leg.boardEpoch,
    nowMs,
  )} → ${beijingDateTime(leg.alightEpoch, nowMs)}）`;
}

function buildStatusReply(journey, nowMs) {
  const lines = [];
  if (journey.status === 'riding' && journey.current) {
    const current = journey.current;
    lines.push(
      `当前车次：${current.trainCode} · ${current.boardStation.name} 上车${
        current.carType ? ` · ${current.carType}` : ''
      }${current.unit ? ` · 车组 ${current.unit}` : ''}`,
    );
    lines.push(`基地城市：${journey.baseCity}`);
    if (!journey.currentView) {
      lines.push('车次时刻暂时取不到，正在自动重试；稍后再发「行程」即可。');
    }
    lines.push(autoNodeText(journey, nowMs));
  } else if (journey.status === 'waiting' && journey.waiting) {
    lines.push(`状态：在 ${journey.waiting.station.name} 等待上车`);
    lines.push(`基地城市：${journey.baseCity}`);
    lines.push(autoNodeText(journey, nowMs));
  } else {
    lines.push(
      `状态：已结算（${finishReasonText(journey.finishReason)}），综合分 ${journey.score ?? 0}`,
    );
  }
  if (journey.legs.length > 0) {
    lines.push('历史乘车：');
    for (const [index, leg] of journey.legs.slice(-5).entries()) {
      lines.push(formatLegLine(leg, index, nowMs));
    }
  }
  return lines.join('\n');
}

async function buildStatusCard(journey, nowMs, mediaOptions = {}) {
  if (journey.status === 'riding' && journey.current && journey.currentView) {
    const view = journey.currentView;
    const rows = [];
    for (let index = view.boardIndex; index <= view.endIndex; index += 1) {
      const stop = view.stops[index];
      const isBoard = index === view.boardIndex;
      const isNext = index === view.nextIndex;
      const isEnd = index === view.endIndex;
      const detailParts = [];
      if (isBoard) {
        detailParts.push('上车站');
      }
      if (isNext) {
        detailParts.push('下一站');
      }
      if (isEnd) {
        detailParts.push('终点站');
      }
      if (stop.stopTime > 0 && !isBoard) {
        detailParts.push(`停 ${stop.stopTime} 分`);
      }
      const time =
        index === view.boardIndex
          ? stop.departure || stop.arrival
          : isEnd
            ? stop.arrival || stop.departure
            : [stop.arrival, stop.departure].filter(Boolean).join('/');
      rows.push({
        label: stop.station,
        detail: detailParts.join(' · '),
        time,
      });
      if (rows.length >= 40) {
        break;
      }
    }
    const livery = resolveTrainLiveryForCard({
      carType: journey.current.carType,
      trainCode: journey.current.trainCode,
      unit: journey.current.unit,
    });
    // 行程卡也展示当前车次的车型百科封面（按车型匹配；车组号只用于明确的覆盖/同车组照片）。
    const trainMedia = await loadTrainMediaFast({
      fetchImpl: mediaOptions.fetchImpl,
      config: mediaOptions.config,
      logger: mediaOptions.logger,
      carType: journey.current.carType,
      unit: journey.current.unit,
    });
    const viewStops = view.stops;
    const nextStop = viewStops[view.nextIndex] ?? null;
    const endStop = viewStops[view.endIndex] ?? null;
    const title = nextStop
      ? nextStop === endStop || view.nextIndex >= view.endIndex
        ? `终点站 ${endStop.station}`
        : `下一站 ${nextStop.station}`
      : `${journey.current.trainCode} 行程`;
    return {
      type: 'train',
      title,
      eyebrow: `当前车次 ${journey.current.trainCode} · 铁路漫游 · 基地 ${journey.baseCity}`,
      color: livery.color,
      tile: livery.tile,
      band: livery.band,
      glyph: livery.glyph,
      icon: livery.icon,
      ...(trainMedia?.imageDataUri
        ? {
            imageDataUri: trainMedia.imageDataUri,
            imageCredit: trainMedia.imageCredit,
            imageCaption: trainMedia.imageCaption,
            imageSourceUrl: trainMedia.imageSourceUrl,
          }
        : {}),
      meta: [
        journey.current.carType,
        journey.current.unit ? `车组 ${journey.current.unit}` : '',
        journey.pending
          ? journey.pending.targetStation
            ? `待定 ${actionLabel(journey.pending.type)} @ ${journey.pending.targetStation.name}`
            : `待定 ${actionLabel(journey.pending.type)}`
          : '继续乘坐',
      ].filter(Boolean),
      schedule: [
        view.stops[view.nextIndex]
          ? `下一站 ${view.stops[view.nextIndex].station} ${beijingDateTime(
              view.stops[view.nextIndex].epoch,
              nowMs,
            )} 到`
          : '',
        view.stops[view.endIndex]
          ? `终点 ${view.stops[view.endIndex].station} ${beijingDateTime(
              view.stops[view.endIndex].epoch,
              nowMs,
            )} 到`
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
      rows,
      recentUnits: journey.legs
        .slice(-10)
        .reverse()
        .map((leg) => ({
          date: beijingDateKey(leg.boardEpoch).slice(5),
          unit: `${leg.trainCode} ${leg.from.name}→${leg.to.name}`,
        })),
      historyTitle: '本段旅程',
      footer: `数据：12306 大屏 / RailGo · ${beijingTime(nowMs)}`,
    };
  }
  if (journey.status === 'riding' && journey.current) {
    const current = journey.current;
    return {
      type: 'action',
      icon: 'train',
      title: `当前车次 ${current.trainCode}`,
      eyebrow: `铁路漫游 · 基地 ${journey.baseCity}`,
      color: '#168F78',
      meta: [
        `${current.boardStation.name} 上车`,
        current.endStation ? `终到 ${current.endStation}` : '',
        journey.pending ? `待定 ${actionLabel(journey.pending.type)}` : '继续乘坐',
      ].filter(Boolean),
      description: [
        '车次时刻暂时取不到，正在自动重试；稍后发送「行程」即可继续。',
        '如果持续取不到，可让管理员发送「结束旅行」结束本段旅程。',
      ],
      rows: journey.legs.slice(-6).map((leg) => ({
        label: leg.trainCode,
        detail: `${leg.from.name} → ${leg.to.name}`,
        value: beijingDateTime(leg.boardEpoch, nowMs),
      })),
      footer: `铁路漫游 · ${beijingTime(nowMs)}`,
    };
  }
  return {
    type: 'action',
    icon: 'train',
    title: journey.status === 'waiting' ? '站内等待' : '旅程已结算',
    eyebrow: `铁路漫游 · 基地 ${journey.baseCity}`,
    color: '#168F78',
    meta: [
      journey.status === 'waiting'
        ? journey.waiting?.station?.name
        : finishReasonText(journey.finishReason),
      `综合分 ${journey.score ?? 0}`,
    ].filter(Boolean),
    description: [autoNodeText(journey, nowMs)].filter(Boolean),
    rows: journey.legs.slice(-6).map((leg) => ({
      label: leg.trainCode,
      detail: `${leg.from.name} → ${leg.to.name}`,
      value: beijingDateTime(leg.boardEpoch, nowMs),
    })),
    footer: `铁路漫游 · ${beijingTime(nowMs)}`,
  };
}

function clipReply(text) {
  const value = String(text ?? '');
  return value.length <= MAX_REPLY_CHARS ? value : `${value.slice(0, MAX_REPLY_CHARS - 1)}…`;
}

function buildSettlementText(journey) {
  return `综合分 ${journey.score ?? 0}，乘车 ${journey.legs.length} 段，到访 ${journey.visitedStations.length} 站、${journey.visitedCities.length} 城，经过 ${journey.legs.reduce(
    (sum, leg) => sum + (leg.passedStops || 0),
    0,
  )} 站。`;
}

const JOURNEY_GUIDE_TEXT = [
  '铁路漫游是全群共享一条旅程的小游戏，默认关闭：群主或管理员发送 /模块 开 铁路漫游 开启，依赖「铁路查询」模块。',
  '玩法：上车从本群默认城市（基地城市）挑 10 分钟后最近的一班，并在最近班次起 30 分钟内随机一班；换乘同样随机，返航取最近一班。下车等待后再次上车，会从当前站和同城其它候选站里一起挑（仍在 30 分钟内随机）；换乘/返航仍严格限定当前站。在基地城市下车、坐到重复车次、在站等待超过 24 小时或管理员结束旅行时结算。',
  '指令：上车、行程、下车 [站名]、换乘 [站名]、返航 [站名]、留在车上、旅行榜、结束旅行（群主/管理员）。下车/换乘/返航默认在下一停靠站执行，也可以指定前方车站；发「留在车上」可撤单。',
  '计分：完赛 +100；独特到访车站 ×10、城市 ×20、到达铁路枢纽 ×25、乘车次数 ×15、经过停靠站 ×2、换乘 ×5；超时 −20（最低 0 分）。到访车站/城市按上下车站去重，排行榜每群保留历史最好成绩。',
  '上车卡会列出本车经停站和时刻；如果上段旅程已经自动结算但还没出结算卡，发「上车」会先结算再立刻开始新旅程。',
].join('\n');

function buildJourneyGuideCard(ctx) {
  return {
    type: 'action',
    icon: 'train',
    title: '铁路漫游使用说明',
    eyebrow: `铁路漫游 · ${beijingDateKey(ctx.clock())}`,
    color: '#168F78',
    meta: ['默认关闭', '全群共享旅程', '跨群旅行榜'],
    description: [
      '基地城市 = 本群默认天气/数据源城市；基地城市内下车即完赛，注意同城换乘也会直接结算。',
      '综合分：完赛 +100；独特车站 ×10、城市 ×20、枢纽 ×25、乘车 ×15、经过停靠站 ×2、换乘 ×5；超时 −20（最低 0 分）。',
      '机器人不能主动发消息，所有到站/超时都在下一条指令时懒结算；上车卡会列出经停站与时刻。',
    ],
    rows: [
      { label: '上车', detail: '从基地城市或等待站（含同城候选站）找车', value: '开始' },
      { label: '行程', detail: '当前车次、下一站、待定动作与历史', value: '查看' },
      { label: '下车 / 换乘 / 返航', detail: '可带站名，如 下车 济南西', value: '到站执行' },
      { label: '留在车上', detail: '撤销待定的下车/换乘/返航', value: '撤单' },
      { label: '旅行榜', detail: '跨群综合分排行与本群最好成绩', value: '排行' },
      { label: '结束旅行', detail: '群主或管理员手动结算', value: '管理' },
    ],
    footer: `${HUB_CITIES.size} 个铁路枢纽 · 发送「漫游介绍」`,
  };
}

function buildSettlementCard(journey, nowMs) {
  const passedStops = journey.legs.reduce((sum, leg) => sum + (leg.passedStops || 0), 0);
  const durationMs = Math.max(0, (journey.finishedAt || nowMs) - journey.createdAt);
  return {
    type: 'journey',
    title: '旅程结算',
    eyebrow: `铁路漫游 · 基地 ${journey.baseCity}`,
    color: '#168F78',
    meta: [finishReasonText(journey.finishReason), `用时 ${durationText(durationMs)}`],
    stats: [
      { label: '综合分', value: String(journey.score ?? 0) },
      { label: '乘车', value: `${journey.legs.length} 段` },
      { label: '到访车站', value: `${journey.visitedStations.length} 站` },
      { label: '到访城市', value: `${journey.visitedCities.length} 城` },
      { label: '经过停靠站', value: `${passedStops} 站` },
      { label: '到达枢纽', value: `${journey.hubs.length} 个` },
    ],
    legs: journey.legs.slice(0, 40).map((leg) => ({
      code: leg.trainCode,
      carType: leg.carType,
      from: leg.from.name,
      to: leg.to.name,
      board: `${beijingDateTime(leg.boardEpoch, nowMs)} 开`,
      alight: `${beijingDateTime(leg.alightEpoch, nowMs)} 到`,
    })),
    footer: `铁路漫游 · ${beijingTime(nowMs)}`,
  };
}

function buildLeaderboardCard(state, groupId) {
  const rows = state.leaderboard.slice(0, 10).map((entry, index) => ({
    label: `${index + 1}. ${entry.groupMask}`,
    detail: `${entry.rides} 段 · ${entry.stations} 站 · ${entry.cities} 城`,
    value: `${entry.score} 分`,
  }));
  const own = state.leaderboard.find((entry) => entry.groupId === groupId);
  return {
    type: 'action',
    icon: 'train',
    title: '铁路漫游榜',
    eyebrow: '铁路漫游 · 综合分',
    color: '#168F78',
    meta: [
      `已收录 ${state.leaderboard.length} 个群的最好成绩`,
      own ? `本群最好 ${own.score} 分` : '本群暂无成绩',
    ],
    description: rows.length === 0 ? ['还没有完成的旅程，发送「上车」开始第一段。'] : [],
    rows,
    footer: `铁路漫游 · ${beijingTime(Date.now())}`,
  };
}

function buildLeaderboardReply(state, groupId) {
  if (state.leaderboard.length === 0) {
    return '还没有完成的旅程，发送「上车」开始第一段。';
  }
  const lines = ['铁路漫游榜（综合分）：'];
  for (const [index, entry] of state.leaderboard.slice(0, 10).entries()) {
    lines.push(
      `${index + 1}. ${entry.groupMask} ${entry.score} 分 · ${entry.rides} 段 · ${entry.stations} 站 · ${
        entry.reason === 'base'
          ? '完赛'
          : entry.reason === 'repeat'
            ? '重复车次'
            : entry.reason === 'timeout'
              ? '超时'
              : '手动'
      }`,
    );
  }
  const ownBest = state.leaderboard.find((entry) => entry.groupId === groupId);
  if (ownBest) {
    lines.push(`本群最好成绩：${ownBest.score} 分（${beijingDateKey(ownBest.at).slice(5)}）`);
  }
  return clipReply(lines.join('\n'));
}

// ---------------------------------------------------------------------------
// 指令处理
// ---------------------------------------------------------------------------

async function settleCurrent({ fetchImpl, config, state, groupId, nowMs }) {
  const journey = state.groups[groupId];
  if (!journey || journey.status === 'finished' || journey.status === 'idle') {
    return { journey: journey ?? null, note: '', justSettled: '' };
  }
  const result = await advanceJourney({ fetchImpl, config, state, journey, nowMs });
  state.groups[groupId] = journey;
  const boarding = journey.lastBoarding ?? null;
  if (boarding) {
    delete journey.lastBoarding;
  }
  return {
    journey,
    note: result.note,
    justSettled: result.justSettled || '',
    boarding,
  };
}

async function handleStartJourney({
  fetchImpl,
  config,
  context,
  state,
  groupId,
  baseCity,
  nowMs,
  logger,
}) {
  const city = textValue(baseCity) || textValue(config?.weather?.city);
  if (!city) {
    return { reply: '还没有配置本群的默认天气城市，先设置天气默认城市后再上车。' };
  }
  const stations = candidateStationsForCity(city);
  if (stations.length === 0) {
    return { reply: `车站快照里没有「${city}」的车站，无法上车。` };
  }
  const actor = actorFromContext(context);
  const found = await findTrackableDeparture({
    fetchImpl,
    config,
    stations,
    afterMs: nowMs + LEAD_BOARD_MS,
    randomWindowMs: 30 * 60 * 1000,
  });
  if (!found) {
    return {
      reply: `基地城市 ${city} 今明两天暂时没有能取到时刻的车次（候车室可以稍后再试）。`,
    };
  }
  const journey = newJourney(groupId, city, actor, nowMs);
  const [unit, cover] = await Promise.all([
    loadTrainUnit({ fetchImpl, config, trainCode: found.departure.trainCode }),
    loadCoverFast({ fetchImpl, config, logger, stationName: found.station.name }),
  ]);
  beginLeg(journey, {
    trainCode: found.departure.trainCode,
    originDateKey: found.departure.originDateKey,
    carType: found.departure.carType,
    unit,
    station: { name: found.station.name, code: found.station.code, city: found.station.city },
    boardEpoch: found.departureEpoch,
    endStation: found.departure.endStation,
  });
  noteActor(journey, actor);
  state.groups[groupId] = journey;
  return {
    reply: clipReply(
      [
        `已上车：${found.departure.trainCode} ${found.station.name} ${beijingDateTime(
          found.departureEpoch,
          nowMs,
        )} 开 → ${found.departure.endStation || '未知终点'}`,
        found.departure.carType ? `车型：${found.departure.carType}` : '',
        unit ? `车组：${unit}` : '',
        '发送「行程」查看下一站，或「下车 / 换乘 / 返航」决定到站后怎么办。',
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    card: await buildBoardNotice({
      fetchImpl,
      config,
      logger,
      baseCity: city,
      station: { name: found.station.name, code: found.station.code, city: found.station.city },
      trainCode: found.departure.trainCode,
      carType: found.departure.carType,
      unit,
      endStation: found.departure.endStation,
      boardEpoch: found.departureEpoch,
      nowMs,
      timetable: found.timetable,
      originDateKey: found.departure.originDateKey,
      cover,
    }),
  };
}

async function handleWaitingBoard({
  fetchImpl,
  config,
  context,
  state,
  groupId,
  journey,
  nowMs,
  logger,
}) {
  const waitingStation = journey.waiting?.station;
  if (!waitingStation) {
    return { reply: '当前没有可上车的车站，发送「行程」查看状态。' };
  }
  // 等待后再上车：从「当前站 + 同城候选站」里挑班次，30 分钟窗口内随机；
  // 换乘/返航仍由 applyAlightAction 固定在当前站，不经过这条分支。
  const stations = waitingBoardStations(waitingStation);
  const found = await findTrackableDeparture({
    fetchImpl,
    config,
    stations,
    afterMs: nowMs + LEAD_BOARD_MS,
    randomWindowMs: 30 * 60 * 1000,
  });
  if (!found) {
    return {
      reply: `${waitingStation.name} 及同城车站今明两天暂时没有能取到时刻的车次，稍后再试。`,
    };
  }
  if (journey.trainCodes.includes(found.departure.trainCode.toUpperCase())) {
    settleJourney(state, journey, 'repeat', nowMs);
    state.groups[groupId] = journey;
    return {
      reply: `又坐到了 ${found.departure.trainCode}（本段旅程已坐过），旅程结束。${buildSettlementText(journey)}`,
      card: buildSettlementCard(journey, nowMs),
    };
  }
  const boardStation = {
    name: found.station.name,
    code: found.station.code,
    city: found.station.city,
  };
  const switchedStation = boardStation.name !== waitingStation.name;
  const actor = actorFromContext(context);
  const [unit, cover] = await Promise.all([
    loadTrainUnit({ fetchImpl, config, trainCode: found.departure.trainCode }),
    loadCoverFast({ fetchImpl, config, logger, stationName: boardStation.name }),
  ]);
  beginLeg(journey, {
    trainCode: found.departure.trainCode,
    originDateKey: found.departure.originDateKey,
    carType: found.departure.carType,
    unit,
    station: boardStation,
    boardEpoch: found.departureEpoch,
    endStation: found.departure.endStation,
  });
  noteActor(journey, actor);
  const switchedText = switchedStation
    ? `（同城换站：从 ${waitingStation.name} 到 ${boardStation.name} 上车）`
    : '';
  return {
    reply: `已上车：${found.departure.trainCode} ${boardStation.name} ${beijingDateTime(
      found.departureEpoch,
      nowMs,
    )} 开。${switchedText}`,
    card: await buildBoardNotice({
      fetchImpl,
      config,
      logger,
      baseCity: journey.baseCity,
      station: boardStation,
      trainCode: found.departure.trainCode,
      carType: found.departure.carType,
      unit,
      endStation: found.departure.endStation,
      boardEpoch: found.departureEpoch,
      nowMs,
      timetable: found.timetable,
      originDateKey: found.departure.originDateKey,
      cover,
    }),
  };
}

export async function handleJourneyCommand({
  text,
  args,
  command,
  config,
  context,
  fetchImpl = fetch,
  logger,
  now = Date.now,
  baseCity = '',
  random = Math.random,
} = {}) {
  void text;
  void args;
  try {
    const nowMs = resolveNow(now);
    const ctx = {
      clock: () => nowMs,
      context: context && typeof context === 'object' ? context : {},
    };
    const mediaOptions = { fetchImpl, config, logger };
    if (command === 'journeyGuide') {
      return {
        handled: true,
        reply: clipReply(JOURNEY_GUIDE_TEXT),
        card: buildJourneyGuideCard(ctx),
      };
    }
    if (context?.kind !== 'group' || !context.groupId) {
      return { handled: true, reply: '铁路漫游只能在群里玩，先在群里 @我 使用。' };
    }
    const groupId = String(context.groupId);
    activeRandom = typeof random === 'function' ? random : Math.random;
    const state = loadState(config);
    const settled = await settleCurrent({ fetchImpl, config, state, groupId, nowMs });
    const journey = settled.journey;
    const boarding = settled.boarding ?? null;
    if (boarding) {
      // 先把「已换乘」落盘，避免 journeyBoard 等不写状态的分支重复出换乘卡。
      saveState(config, state);
    }
    const transferCard =
      boarding && command !== 'journeyBoard' && command !== 'journeyEnd'
        ? await buildTransferNotice({
            fetchImpl,
            config,
            logger,
            journey,
            boarding,
            nowMs,
          })
        : null;
    const transferText = boarding
      ? `已在 ${boarding.station.name} ${
          boarding.action === 'return' ? '返航' : '换乘'
        } ${boarding.trainCode} ${beijingDateTime(boarding.boardEpoch, nowMs)} 开。`
      : '';
    const useTransfer = (result) =>
      transferCard
        ? {
            ...result,
            reply: clipReply(`${transferText}\n${result.reply}`),
            card: transferCard,
          }
        : result;
    if (settled.justSettled) {
      const previous = journey;
      const settlementText = `${finishReasonText(previous.finishReason)} ${buildSettlementText(
        previous,
      )}`;
      // 旅程已经自动结束但结算卡还没发出去时，直接「上车」应当先结算、再立刻开新旅程，
      // 不让玩家还要再发一次「上车」。
      if (command === 'journeyStart') {
        const result = await handleStartJourney({
          fetchImpl,
          config,
          context,
          state,
          groupId,
          baseCity,
          nowMs,
          logger,
        });
        saveState(config, state);
        const started = state.groups[groupId];
        const startedNew = started && started.status !== 'finished';
        return {
          handled: true,
          reply: clipReply(
            `上段旅程已结算：${settlementText}\n${
              startedNew ? '已开始新旅程。' : ''
            }\n${result.reply}`,
          ),
          card: result.card || buildSettlementCard(previous, nowMs),
        };
      }
      saveState(config, state);
      return {
        handled: true,
        reply: `${settlementText}\n发送「上车」可直接开始新旅程。`,
        card: buildSettlementCard(previous, nowMs),
      };
    }
    if (command === 'journeyStatus') {
      if (!journey) {
        saveState(config, state);
        return { handled: true, reply: '本群还没有进行中的旅程，发送「上车」从基地城市出发。' };
      }
      saveState(config, state);
      const card =
        journey.status === 'waiting' && journey.waiting
          ? await buildAlightNotice({
              fetchImpl,
              config,
              logger,
              baseCity: journey.baseCity,
              station: journey.waiting.station,
              title: `已在 ${journey.waiting.station.name} 下车`,
              description: [autoNodeText(journey, nowMs)].filter(Boolean),
              nowMs,
            })
          : await buildStatusCard(journey, nowMs, mediaOptions);
      return useTransfer({
        handled: true,
        reply: clipReply(buildStatusReply(journey, nowMs)),
        card,
      });
    }
    if (command === 'journeyBoard') {
      return {
        handled: true,
        reply: buildLeaderboardReply(state, groupId),
        card: buildLeaderboardCard(state, groupId),
      };
    }
    if (command === 'journeyStart') {
      if (journey && journey.status === 'waiting') {
        const result = await handleWaitingBoard({
          fetchImpl,
          config,
          context,
          state,
          groupId,
          journey,
          nowMs,
          logger,
        });
        saveState(config, state);
        return { handled: true, ...result };
      }
      if (journey && journey.status !== 'finished') {
        saveState(config, state);
        return useTransfer({
          handled: true,
          reply: `本群已经有一段进行中的旅程：${buildStatusReply(journey, nowMs)}`,
          card: await buildStatusCard(journey, nowMs, mediaOptions),
        });
      }
      const result = await handleStartJourney({
        fetchImpl,
        config,
        context,
        state,
        groupId,
        baseCity,
        nowMs,
        logger,
      });
      saveState(config, state);
      return { handled: true, ...result };
    }
    if (command === 'journeyEnd') {
      if (!journey || journey.status === 'finished') {
        return { handled: true, reply: '当前没有进行中的旅程。' };
      }
      const role = textValue(context?.role);
      if (role !== 'owner' && role !== 'admin') {
        return { handled: true, reply: '只有群主或管理员可以结束旅程。' };
      }
      settleJourney(state, journey, 'manual', nowMs);
      state.groups[groupId] = journey;
      saveState(config, state);
      return {
        handled: true,
        reply: `旅程已结束（管理员操作）。${buildSettlementText(journey)}`,
        card: buildSettlementCard(journey, nowMs),
      };
    }
    if (!journey || journey.status === 'finished') {
      return { handled: true, reply: '当前没有进行中的旅程，发送「上车」开始。' };
    }
    if (journey.status === 'waiting') {
      return {
        handled: true,
        reply: '已经下车了，发送「上车」从当前站继续；「旅行榜」查看排行榜。',
      };
    }
    if (command === 'journeyStay') {
      if (!journey.pending) {
        return useTransfer({
          handled: true,
          reply: '当前没有待定的下车 / 换乘 / 返航指令，继续在车上即可。',
          card: await buildStatusCard(journey, nowMs, mediaOptions),
        });
      }
      const label = actionLabel(journey.pending.type);
      journey.pending = null;
      noteActor(journey, actorFromContext(context));
      state.groups[groupId] = journey;
      saveState(config, state);
      return {
        handled: true,
        reply: `已取消「${label}」，继续留在车上。`,
        card: await buildStatusCard(journey, nowMs, mediaOptions),
      };
    }
    const type = { journeyAlight: 'alight', journeyTransfer: 'transfer', journeyReturn: 'return' }[
      command
    ];
    if (!type) {
      return { handled: true, reply: '未知动作，发送「行程」查看可用操作。' };
    }
    const actor = actorFromContext(context);
    const targetName = textValue(args);
    let targetInfo = null;
    const pending = { type, by: actor, at: nowMs };
    if (targetName) {
      if (!journey.currentView) {
        return {
          handled: true,
          reply:
            '当前车次的时刻还没取到，暂时不能指定下车站；稍后再试，或直接发「下车」在下一站下。',
        };
      }
      const { matches, candidates } = resolveTargetStop(journey, targetName, nowMs);
      if (matches.length === 0) {
        const options = candidates
          .slice(0, 6)
          .map((item) => item.station.name)
          .join('、');
        return {
          handled: true,
          reply: `「${targetName}」不在当前车次前方停靠站里。${options ? `可选：${options}` : ''}`,
        };
      }
      if (matches.length > 1) {
        return {
          handled: true,
          reply: `「${targetName}」匹配到多个站：${matches
            .map((item) => item.station.name)
            .join('、')}，请写完整站名。`,
        };
      }
      targetInfo = matches[0];
      pending.targetIndex = targetInfo.index;
      pending.targetStation = targetInfo.station;
      pending.targetEpoch = targetInfo.stop.epoch;
    }
    journey.pending = pending;
    noteActor(journey, actor);
    let warning = '';
    if (targetInfo?.station.city === journey.baseCity) {
      warning = `\n注意：${targetInfo.station.name} 在基地城市，到达即结算完赛${
        type === 'alight' ? '' : '，不会执行换乘 / 返航'
      }。`;
    } else if (!targetInfo && (type === 'transfer' || type === 'return') && journey.currentView) {
      const view = journey.currentView;
      const nextStop = view.stops[view.nextIndex] ?? view.stops[view.endIndex];
      const nextStation = nextStop ? stationOfStop(nextStop) : null;
      if (nextStation?.city === journey.baseCity) {
        warning = `\n注意：下一站 ${nextStation.name} 在基地城市，到达即结算完赛，不会执行换乘 / 返航。`;
      }
    }
    state.groups[groupId] = journey;
    saveState(config, state);
    let card = await buildStatusCard(journey, nowMs, mediaOptions);
    if (type === 'alight' && journey.currentView) {
      const view = journey.currentView;
      const alightStop = targetInfo
        ? targetInfo.stop
        : (view.stops[view.nextIndex] ?? view.stops[view.endIndex]);
      if (alightStop) {
        const station = targetInfo ? targetInfo.station : stationOfStop(alightStop);
        card = await buildAlightNotice({
          fetchImpl,
          config,
          logger,
          baseCity: journey.baseCity,
          station,
          title: targetInfo ? `将在 ${station.name} 下车` : `将在下一站 ${station.name} 下车`,
          description: [
            `预计 ${beijingDateTime(alightStop.epoch, nowMs)} 到达；到站前可以改主意。`,
          ],
          nowMs,
        });
      }
    }
    const actionResult = {
      handled: true,
      reply: targetInfo
        ? `已记录「${actionLabel(type)}」：${targetInfo.station.name} ${beijingDateTime(
            targetInfo.stop.epoch,
            nowMs,
          )} 执行；到站前发「留在车上」可取消。${warning}`
        : `已记录「${actionLabel(type)}」，将在下一停靠站执行；到站前发「留在车上」可取消。${warning}`,
      card,
    };
    // 刚换乘完又下「下车」时保留下车卡；换乘/返航待定则用换乘上车卡。
    if (type === 'alight') {
      return transferCard
        ? { ...actionResult, reply: clipReply(`${transferText}\n${actionResult.reply}`) }
        : actionResult;
    }
    return useTransfer(actionResult);
  } catch (error) {
    logger?.warn?.('铁路漫游指令执行失败：', error?.message ?? error);
    return { handled: true, reply: '铁路漫游暂时出错了，稍后再试。' };
  }
}

export function clearJourneyCaches() {
  stationIndexCache = null;
  boardCache.clear();
  trainCache.clear();
  emuCache.clear();
}
