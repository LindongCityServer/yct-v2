/**
 * 12306 车站大屏查询（POC）：按车站电报码 + 日期拉取到发班次，结构化返回。
 */
import { buildUrl, cachedValue, fetchJson, pad2, resolveBaseUrl, textValue } from './http.mjs';

const BOARD_TTL_MS = 90 * 1000;
const RAIL12306_BASE = 'https://mobile.12306.cn';

function boardMinute(value) {
  const match = /(\d{1,2}):?(\d{2})/u.exec(textValue(value));
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : '';
}

function normalizeBoardRows(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const departures = [];
  const arrivals = [];
  for (const row of rows) {
    const trainCode = textValue(row?.station_train_code);
    if (!trainCode) {
      continue;
    }
    const arrival = boardMinute(row?.arrive_time);
    const departure = boardMinute(row?.start_time);
    const item = {
      trainCode,
      startStation: textValue(row?.start_station_name),
      endStation: textValue(row?.end_station_name),
      arrivalTime: arrival,
      departureTime: departure,
      updateArrivalTime: boardMinute(row?.update_arrive_time),
      updateDepartureTime: boardMinute(row?.update_start_time),
      carType: textValue(row?.train_style) || textValue(row?.jiaolu_train_style),
      platform: textValue(row?.platform_no),
    };
    if (departure) {
      departures.push(item);
    }
    if (arrival) {
      arrivals.push(item);
    }
  }
  return { departures, arrivals };
}

async function requestBoard({ stationCode, dateKey, fetchImpl, timeoutMs, base = RAIL12306_BASE }) {
  const body = new URLSearchParams({
    train_start_date: dateKey.replace(/-/gu, ''),
    train_station_code: stationCode,
  });
  const payload = await fetchJson(
    buildUrl(resolveBaseUrl(base, RAIL12306_BASE), '/wxxcx/wechat/bigScreen/queryTrainByStation'),
    {
      fetchImpl,
      timeoutMs,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: 'https://mobile.12306.cn/wxxcx/',
          Origin: 'https://mobile.12306.cn',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: body.toString(),
      },
    },
  );
  if (payload?.status === false) {
    throw new Error(textValue(payload?.msg) || '12306 大屏返回失败');
  }
  return payload;
}

function boardStatus(item, kind, scheduledTime) {
  const update =
    kind === 'departure'
      ? item.updateDepartureTime || item.updateArrivalTime
      : item.updateArrivalTime || item.updateDepartureTime;
  if (!update || !/^\d{2}:\d{2}$/u.test(update) || !/^\d{2}:\d{2}$/u.test(scheduledTime)) {
    return { text: '—', tone: 'unknown' };
  }
  const toMinutes = (value) => {
    const [hour, minute] = value.split(':').map(Number);
    return hour * 60 + minute;
  };
  const diff = toMinutes(update) - toMinutes(scheduledTime);
  if (Math.abs(diff) > 180) {
    return { text: '—', tone: 'unknown' };
  }
  if (diff === 0) {
    return { text: '正点', tone: 'ontime' };
  }
  if (diff > 0) {
    return { text: `晚点${diff}分`, tone: 'late' };
  }
  return { text: `早点${-diff}分`, tone: 'early' };
}

function buildBoardEntries(board, direction, stationName) {
  const events = [];
  const push = (item, kind, time, otherStation) => {
    if (!time) {
      return;
    }
    events.push({
      time,
      trainCode: item.trainCode,
      carType: item.carType,
      platform: item.platform,
      kind,
      otherStation,
      startStation: item.startStation,
      endStation: item.endStation,
      status: boardStatus(item, kind, time),
    });
  };
  if (direction === 'departure' || direction === 'all') {
    for (const item of board.departures) {
      if (item.arrivalTime && item.arrivalTime === item.departureTime) {
        continue;
      }
      if (item.endStation && item.endStation === stationName) {
        continue;
      }
      push(item, 'departure', item.departureTime, item.endStation);
    }
  }
  if (direction === 'arrival' || direction === 'all') {
    for (const item of board.arrivals) {
      if (item.startStation === stationName && item.arrivalTime === item.departureTime) {
        continue;
      }
      push(item, 'arrival', item.arrivalTime, item.startStation);
    }
  }
  events.sort((left, right) => left.time.localeCompare(right.time, 'en'));
  return events;
}

/**
 * 查询车站大屏。
 * @param station 车站快照对象（至少含 name/code）
 */
export async function queryStationBoard({
  station,
  dateKey,
  direction = 'departure',
  fetchImpl = fetch,
  timeoutMs = 8_000,
  rail12306Base = RAIL12306_BASE,
  ttlMs = BOARD_TTL_MS,
} = {}) {
  const code = textValue(station?.code).toUpperCase();
  const name = textValue(station?.name);
  if (!code) {
    throw new Error('车站缺少电报码，无法查询大屏。');
  }
  const day = /^\d{4}-\d{2}-\d{2}$/u.test(textValue(dateKey))
    ? textValue(dateKey)
    : (() => {
        const date = new Date(Date.now() + 8 * 60 * 60 * 1000);
        return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
      })();
  const dir = ['departure', 'arrival', 'all'].includes(direction) ? direction : 'departure';
  const payload = await cachedValue(`12306:board:${code}:${day}`, ttlMs, () =>
    requestBoard({ stationCode: code, dateKey: day, fetchImpl, timeoutMs, base: rail12306Base }),
  );
  const board = normalizeBoardRows(payload);
  return {
    station: { name, code },
    date: day,
    direction: dir,
    rows: buildBoardEntries(board, dir, name),
    fetchedAt: new Date().toISOString(),
  };
}
