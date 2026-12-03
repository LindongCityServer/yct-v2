/**
 * 全国铁路车次查询（POC：RailGo 主源 + 12306 微信小程序备用）。
 *
 * 返回结构化数据，不生成 QQ/网页文案；机器人、网页问一问和 MCP 共用。
 */
import {
  buildUrl,
  cachedValue,
  fetchJson,
  formatClock,
  nullableNumber,
  pad2,
  resolveBaseUrl,
  textValue,
} from './http.mjs';

const RAILGO_BASE = 'https://rg-api.zenglingkun.cn';
const RAIL12306_BASE = 'https://mobile.12306.cn';
const TRAIN_TTL_MS = 5 * 60 * 1000;
const DELAY_TTL_MS = 2 * 60 * 1000;

// 与 QQ 机器人 /字头 快照保持一致的旧字头称呼（T→N、K→V 之后仍可识别旧号）。
const trainTypeLabels = {
  G: '高速',
  D: '动车',
  C: '城际',
  S: '市域',
  X: '高速',
  Z: '直达',
  N: '特快',
  V: '快速',
  Y: '旅游',
  B: '货运',
  K: '快速',
  T: '特快',
  L: '临时',
};
function beijingDateKey(nowMs) {
  const date = new Date(nowMs + 8 * 60 * 60 * 1000);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function normalizeArgs(value) {
  return textValue(value)
    .replace(/[\uFF01-\uFF5E]/gu, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/gu, ' ');
}

function splitTrainNumbers(value) {
  const list = Array.isArray(value) ? value : [value];
  return list
    .flatMap((item) => textValue(item).split('/'))
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
}

function normalizeTrainCode(value) {
  const text = normalizeArgs(value).replace(/次/gu, '').replace(/\s+/gu, '');
  return /^[A-Z]{1,2}\d{1,4}$/u.test(text) ? text.toUpperCase() : '';
}

function collectTrainCodes(values) {
  const codes = [];
  for (const item of values) {
    for (const code of splitTrainNumbers(item)) {
      if (code && !codes.includes(code)) {
        codes.push(code);
      }
    }
  }
  return codes;
}

function trainTypeFromCode(trainCode) {
  const letters = /^[A-Z]+/u.exec(textValue(trainCode).toUpperCase())?.[0] ?? '';
  for (const length of [2, 1]) {
    const label = trainTypeLabels[letters.slice(0, length)];
    if (label) {
      return label;
    }
  }
  return '';
}

/** 车次种类字段（如 numberKind=G）：车次号与种类不一致时以种类为准，和机器人文案一致。 */
function trainTypeFromNumberKind(numberKind) {
  const value = textValue(numberKind);
  if (!value) {
    return '';
  }
  const letter = /^[A-Za-z]/u.exec(value)?.[0]?.toUpperCase() ?? '';
  return trainTypeLabels[letter] || value;
}

function normalizeRailGoTrain(payload, { trainCode, dateKey }) {
  const data = payload?.data;
  const timetable = Array.isArray(data?.timetable) ? data.timetable : [];
  if (!data || timetable.length === 0) {
    return null;
  }
  const stops = timetable
    .map((item) => ({
      station: textValue(item?.station),
      telecode: textValue(item?.stationTelecode).toUpperCase(),
      arrive: formatClock(item?.arrive),
      depart: formatClock(item?.depart),
      day: nullableNumber(item?.day) ?? 0,
      stopTime: nullableNumber(item?.stopTime),
      runTime: nullableNumber(item?.runTime),
      trainCode: textValue(item?.trainCode).toUpperCase(),
    }))
    .filter((stop) => stop.station);
  if (stops.length === 0) {
    return null;
  }
  const trainCodes = collectTrainCodes(stops.map((stop) => stop.trainCode));
  const resolvedCode = normalizeTrainCode(trainCode) || trainCodes[0] || '';
  return {
    source: 'railgo',
    trainCode: resolvedCode,
    trainCodes,
    date: dateKey,
    trainType: trainTypeFromNumberKind(data?.numberKind) || trainTypeFromCode(resolvedCode),
    carType: textValue(data?.car),
    runner: textValue(data?.runner),
    carOwner: textValue(data?.carOwner),
    stops,
    delays: [],
    delaysKnown: false,
  };
}

function parseDelayText(raw) {
  const value = textValue(raw);
  if (!value) {
    return null;
  }
  if (/正点|准点/u.test(value)) {
    return { status: '正点', delayTime: 0 };
  }
  const match = /(早|晚)\s*(?:点)?\s*(\d+)\s*分?/u.exec(value);
  if (!match) {
    return null;
  }
  return {
    status: match[1] === '早' ? '早点' : '晚点',
    delayTime: Number(match[2]),
  };
}

function normalize12306Train(payload, { trainCode, dateKey }) {
  const detail = payload?.data?.trainDetail;
  const stopList = Array.isArray(detail?.stopTime) ? detail.stopTime : [];
  if (!detail || stopList.length === 0) {
    return null;
  }
  const stops = stopList
    .map((item) => ({
      station: textValue(item?.stationName),
      telecode: textValue(item?.stationTelecode).toUpperCase(),
      arrive: formatClock(item?.arriveTime),
      depart: formatClock(item?.startTime),
      day: nullableNumber(item?.dayDifference) ?? 0,
      stopTime: nullableNumber(item?.stopover_time),
      runTime: nullableNumber(item?.runningTime),
      style: textValue(item?.train_style) || textValue(item?.jiaolu_train_style),
      runner: textValue(item?.jiaolu_corporation_code),
      owner: textValue(item?.jiaolu_dept_train),
      delayRaw: textValue(item?.fact_arraive_difference),
      trainCode:
        textValue(item?.stationTrainCode).toUpperCase() ||
        textValue(item?.dispTrainCode).toUpperCase(),
    }))
    .filter((stop) => stop.station);
  if (stops.length === 0) {
    return null;
  }
  const first = stops[0];
  const trainCodes = collectTrainCodes([
    ...stops.map((stop) => stop.trainCode),
    ...splitTrainNumbers(detail?.stationTrainCodeAll),
  ]);
  const resolvedCode = normalizeTrainCode(trainCode) || trainCodes[0] || '';
  const delays = [];
  for (const stop of stops) {
    const parsed = parseDelayText(stop.delayRaw);
    if (parsed) {
      delays.push({
        station: stop.station,
        telecode: stop.telecode,
        status: parsed.status,
        delayTime: parsed.delayTime,
      });
    }
  }
  return {
    source: '12306',
    trainCode: resolvedCode,
    trainCodes,
    date: dateKey,
    trainType: trainTypeFromCode(resolvedCode),
    carType: first?.style ?? '',
    runner: first?.runner ?? '',
    carOwner: first?.owner ?? '',
    stops,
    delays,
    delaysKnown: delays.length > 0,
  };
}

async function requestRailGoPayload({ path, params, fetchImpl, timeoutMs, base = RAILGO_BASE }) {
  const payload = await fetchJson(buildUrl(resolveBaseUrl(base, RAILGO_BASE), path, params), {
    fetchImpl,
    timeoutMs,
  });
  if (payload?.success === false) {
    throw new Error(textValue(payload?.msg) || 'RailGo 返回失败');
  }
  return payload;
}

async function loadRailGoTrain({
  trainCode,
  dateKey,
  isToday,
  fetchImpl,
  timeoutMs,
  base,
  ttlMs = TRAIN_TTL_MS,
}) {
  const payload = await cachedValue(`railgo:main:${trainCode}:${dateKey}`, ttlMs, () =>
    requestRailGoPayload({
      path: '/api/v2/getTrainMain',
      params: { trainNum: trainCode, date: isToday ? '' : dateKey },
      fetchImpl,
      timeoutMs,
      base,
    }),
  );
  return normalizeRailGoTrain(payload, { trainCode, dateKey });
}

async function loadRailGoDelays({ trainCode, fetchImpl, timeoutMs, base, ttlMs = DELAY_TTL_MS }) {
  try {
    const payload = await cachedValue(`railgo:delay:${trainCode}`, ttlMs, () =>
      requestRailGoPayload({
        path: '/api/v2/getTrainDelayAll',
        params: { trainNum: trainCode },
        fetchImpl,
        timeoutMs,
        base,
      }),
    );
    return (Array.isArray(payload?.data) ? payload.data : [])
      .map((item) => ({
        station: textValue(item?.stationName),
        telecode: textValue(item?.stationTelecode).toUpperCase(),
        status: /早|EARLY/iu.test(
          `${textValue(item?.delayStatus)}${textValue(item?.delayStatusCode)}`,
        )
          ? '早点'
          : /晚|LATE/iu.test(`${textValue(item?.delayStatus)}${textValue(item?.delayStatusCode)}`)
            ? '晚点'
            : '正点',
        delayTime: nullableNumber(item?.delayTime) ?? 0,
      }))
      .filter((item) => item.station || item.telecode);
  } catch {
    return null;
  }
}

async function request12306Train({
  trainCode,
  dateKey,
  fetchImpl,
  timeoutMs,
  base = RAIL12306_BASE,
}) {
  const body = new URLSearchParams({
    trainCode,
    startDay: dateKey.replace(/-/gu, ''),
    startTime: '',
    endDay: '',
    endTime: '',
  });
  const payload = await fetchJson(
    buildUrl(
      resolveBaseUrl(base, RAIL12306_BASE),
      '/wxxcx/wechat/main/travelServiceQrcodeTrainInfo',
    ),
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
    throw new Error(textValue(payload?.msg) || '12306 返回失败');
  }
  return payload;
}

async function load12306Train({
  trainCode,
  dateKey,
  fetchImpl,
  timeoutMs,
  base,
  ttlMs = TRAIN_TTL_MS,
}) {
  const payload = await cachedValue(`12306:train:${trainCode}:${dateKey}`, ttlMs, () =>
    request12306Train({ trainCode, dateKey, fetchImpl, timeoutMs, base }),
  );
  return normalize12306Train(payload, { trainCode, dateKey });
}

export function findStopDelay(stop, delays) {
  if (!stop || !Array.isArray(delays) || delays.length === 0) {
    return null;
  }
  return (
    delays.find((item) => {
      if (stop.telecode && item.telecode) {
        return item.telecode === stop.telecode;
      }
      return Boolean(stop.station && item.station === stop.station);
    }) ?? null
  );
}

/** 格式化经停站到发：10:20/10:22；终点只列到点，始发只列开点。 */
export function formatStopTimes(stop, { first = false, last = false } = {}) {
  const arrive = stop?.arrive ?? '';
  const depart = stop?.depart ?? '';
  if (first) {
    return depart || arrive;
  }
  if (last) {
    return arrive || depart;
  }
  if (arrive && depart) {
    return arrive === depart ? arrive : `${arrive}/${depart}`;
  }
  return arrive || depart;
}

/**
 * 查询一个车次的完整经停与正晚点。
 * @returns {Promise<{model: object|null, sawEmpty: boolean, errors: string[]}>}
 */
export async function queryTrain({
  trainCode: rawTrainCode,
  dateKey,
  provider = 'auto',
  fetchImpl = fetch,
  timeoutMs = 8_000,
  now = Date.now(),
  includeDelays = true,
  railgoBase = RAILGO_BASE,
  rail12306Base = RAIL12306_BASE,
  trainTtlMs = TRAIN_TTL_MS,
  delayTtlMs = DELAY_TTL_MS,
} = {}) {
  const trainCode = normalizeTrainCode(rawTrainCode);
  if (!trainCode) {
    throw new Error('车次号不合法，例如 G1、D7、K53。');
  }
  const day = /^\d{4}-\d{2}-\d{2}$/u.test(textValue(dateKey))
    ? textValue(dateKey)
    : beijingDateKey(now);
  const isToday = day === beijingDateKey(now);
  const attempts =
    provider === 'railgo'
      ? ['railgo']
      : provider === '12306'
        ? ['12306']
        : isToday
          ? ['railgo', '12306']
          : ['12306', 'railgo'];
  const errors = [];
  let sawEmpty = false;
  for (const source of attempts) {
    try {
      const model =
        source === 'railgo'
          ? await loadRailGoTrain({
              trainCode,
              dateKey: day,
              isToday,
              fetchImpl,
              timeoutMs,
              base: railgoBase,
              ttlMs: trainTtlMs,
            })
          : await load12306Train({
              trainCode,
              dateKey: day,
              fetchImpl,
              timeoutMs,
              base: rail12306Base,
              ttlMs: trainTtlMs,
            });
      if (!model) {
        sawEmpty = true;
        continue;
      }
      if (includeDelays && source === 'railgo') {
        const delays = await loadRailGoDelays({
          trainCode,
          fetchImpl,
          timeoutMs,
          base: railgoBase,
          ttlMs: delayTtlMs,
        });
        model.delays = delays ?? [];
        model.delaysKnown = delays !== null;
      }
      model.fetchedAt = new Date().toISOString();
      return { model, sawEmpty, errors };
    } catch (error) {
      errors.push(`${source}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { model: null, sawEmpty, errors };
}

export function trainDisplayCode(model) {
  const codes =
    Array.isArray(model?.trainCodes) && model.trainCodes.length > 0
      ? model.trainCodes
      : [model?.trainCode].filter(Boolean);
  return codes.join('/');
}

export function trainEndpointLabel(model) {
  const stops = Array.isArray(model?.stops) ? model.stops : [];
  const first = stops[0];
  const last = stops[stops.length - 1];
  return {
    from: first?.station ?? '',
    to: last?.station ?? '',
    depart: first?.depart || first?.arrive || '',
    arrive: last?.arrive || last?.depart || '',
    stops,
  };
}
