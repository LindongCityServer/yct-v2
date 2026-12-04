/**
 * 地铁查询（现实查询）：机器人侧只读调用网页端 `GET /api/metro/query`。
 *
 * 数据来自 CGo OpenMap（AGPL-3.0 / ODbL），不编造班次时刻和直通运行关系。
 * 这里不 import 网页端 TS，直接按接口契约用 fetch；网页侧接口未上线时由测试用 mock 覆盖，
 * 联调时只要 baseUrl 指向网页服务即可。
 */
const METRO_QUERY_PATH = '/api/metro/query';
const DEFAULT_TIMEOUT_MS = 15000;
/** 线路站序最多展示 40 站，超出时省略中间区段并注明。 */
const MAX_LINE_STATIONS = 40;
/** 车站出入口最多展示 8 个，其余用数量说明。 */
const MAX_EXITS = 8;
const MAX_TRANSFER_STATIONS = 12;

export const metroCommands = ['metroquery', 'metrostation', 'metroline'];

const USAGE = [
  '地铁查询用法（数据来自 CGo OpenMap，AGPL-3.0 / ODbL）：',
  '/地铁查询 站 沈阳 青年大街   查车站所属线路、换乘、出入口',
  '/地铁查询 线路 沈阳 1号线    查线路站序、换乘站、首末站',
  '地铁站 沈阳 青年大街          同“站”',
  '地铁线路 沈阳 1号线           同“线路”',
  '城市可省略：只有一个可用城市时自动使用，多个城市会提示补充。',
  '线路数据没有班次时刻；直通运行以车内报站或官方信息为准。',
].join('\n');

/**
 * 指令入口。返回 { handled: true, reply }；command 来自 commands.mjs 的别名解析。
 */
export async function handleMetroCommand({
  command = '',
  args = '',
  config,
  fetchImpl = fetch,
  logger,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const baseUrl = String(config?.yct?.baseUrl ?? '')
    .trim()
    .replace(/\/+$/u, '');
  if (!baseUrl) {
    return { handled: true, reply: '地铁查询还没有配置网页服务地址，请联系机器人管理员。' };
  }
  const client = createMetroClient({ baseUrl, fetchImpl, logger, timeoutMs });
  try {
    return await runMetroQuery({ command, args: String(args ?? '').trim(), client });
  } catch (error) {
    logger?.warn?.(`地铁查询失败：${error?.message ?? error}`);
    return { handled: true, reply: '地铁查询暂时连不上网页服务，请稍后再试。' };
  }
}

async function runMetroQuery({ command, args, client }) {
  const parsed = parseMetroArgs(command, args);
  if (!parsed.name) {
    return { handled: true, reply: USAGE };
  }

  let cityId = parsed.cityToken;
  let cityName = parsed.cityToken;
  if (!cityId) {
    const cities = await loadCities(client);
    if (!cities.ok) {
      return { handled: true, reply: '地铁查询暂时拿不到可用城市列表，请稍后再试。' };
    }
    if (cities.list.length === 0) {
      return { handled: true, reply: '地铁查询暂时没有可用的城市数据，请稍后再试。' };
    }
    if (cities.list.length > 1) {
      return { handled: true, reply: multiCityReply(cities.list) };
    }
    cityId = cities.list[0].id || cities.list[0].name;
    cityName = cities.list[0].name || cityId;
  }

  const params = { city: cityId };
  if (parsed.kind === 'station') {
    params.station = parsed.name;
  } else if (parsed.kind === 'line') {
    params.line = parsed.name;
  } else {
    // /地铁查询 不带“站/线路”时用站名/线路名混合模糊，避免瞎猜类型。
    params.q = parsed.name;
  }

  const result = await client.query(params);
  if (!result.ok) {
    return {
      handled: true,
      reply: metroErrorReply(result.error, {
        kind: parsed.kind,
        name: parsed.name,
        cityLabel: cityName,
        data: result.data,
      }),
    };
  }

  const data = result.data;
  if (data.kind === 'search') {
    // 模糊查询只返回候选；唯一候选时再按类型取一次详情，直接给出可读结果。
    const candidates = normalizeCandidates(data);
    if (candidates.length === 1) {
      const detail = await loadCandidateDetail(client, cityId, candidates[0], parsed.name);
      if (detail && detail.station) {
        return { handled: true, reply: renderStation(detail) };
      }
      if (detail && detail.line) {
        return { handled: true, reply: renderLine(detail) };
      }
    }
    return { handled: true, reply: searchReply(parsed.name, data) };
  }
  if (isAmbiguous(data)) {
    return { handled: true, reply: ambiguousReply(parsed.name, data) };
  }
  if (data.station && typeof data.station === 'object') {
    return { handled: true, reply: renderStation(data) };
  }
  if (data.line && typeof data.line === 'object') {
    return { handled: true, reply: renderLine(data) };
  }
  return {
    handled: true,
    reply: '地铁查询没有返回可读结果，请换个写法再试（例如「/地铁查询 站 沈阳 青年大街」）。',
  };
}

/** 模糊查询唯一候选时补一次详情请求；失败就退回候选摘要。 */
async function loadCandidateDetail(client, cityId, candidate, fallbackName) {
  const name = candidate.name || fallbackName;
  if (!name) {
    return null;
  }
  const params = { city: cityId };
  if (candidate.type === 'line') {
    params.line = name;
  } else if (candidate.type === 'station') {
    params.station = name;
  } else {
    return null;
  }
  const result = await client.query(params);
  if (!result.ok) {
    return null;
  }
  return result.data;
}

function parseMetroArgs(command, args) {
  const tokens = args.split(/\s+/u).filter(Boolean);
  let kind = command === 'metrostation' ? 'station' : command === 'metroline' ? 'line' : '';
  const head = tokens[0];
  if (head) {
    if (!kind && ['站', '车站', '站点', 'station'].includes(head.toLowerCase())) {
      kind = 'station';
      tokens.shift();
    } else if (!kind && ['线路', '线', 'line'].includes(head.toLowerCase())) {
      kind = 'line';
      tokens.shift();
    }
  }
  if (tokens.length === 0) {
    return { kind, name: '', cityToken: '' };
  }
  // 约定：两个及以上词时第一个词是城市，其余是站名/线路名；只有一个词时城市可省略。
  if (tokens.length >= 2) {
    return { kind, cityToken: tokens[0], name: tokens.slice(1).join(' ') };
  }
  return { kind, cityToken: '', name: tokens[0] };
}

function createMetroClient({ baseUrl, fetchImpl, logger, timeoutMs }) {
  const request = async (params) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : '';
    const url = `${baseUrl}${METRO_QUERY_PATH}${query}`;
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout?.(timeoutMs),
      });
    } catch (error) {
      logger?.warn?.(`地铁查询请求失败：${error?.message ?? error}`);
      return { ok: false, error: 'network' };
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      return { ok: false, error: data?.error || `http_${response.status}`, data };
    }
    if (!data || typeof data !== 'object') {
      return { ok: false, error: 'unavailable' };
    }
    if (data.ok === false) {
      return { ok: false, error: data.error || 'unavailable', data };
    }
    return { ok: true, data };
  };
  return {
    fetchCities: () => request(null),
    query: (params) => request(params),
  };
}

async function loadCities(client) {
  const result = await client.fetchCities();
  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  // 只把“可用且未下线”的城市当作可自动选择的城市；offline 的规划线网不参与。
  const list = normalizeCities(result.data).filter(
    (city) => city.available !== false && city.status !== 'offline',
  );
  return { ok: true, list };
}

function normalizeCities(data) {
  const raw = Array.isArray(data?.cities)
    ? data.cities
    : Array.isArray(data?.data?.cities)
      ? data.data.cities
      : Array.isArray(data)
        ? data
        : [];
  const list = [];
  const seen = new Set();
  for (const item of raw) {
    const city =
      typeof item === 'string'
        ? { id: item, name: item }
        : {
            id: String(item?.id ?? item?.cityId ?? item?.slug ?? '').trim(),
            name: String(item?.name ?? item?.label ?? '').trim(),
            status: String(item?.status ?? '').trim(),
            available: item?.available,
          };
    if (!city.id && !city.name) {
      continue;
    }
    const key = city.id || city.name;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    list.push(city);
  }
  return list;
}

function multiCityReply(cities) {
  const names = unique(cities.map((city) => city.name || city.id).filter(Boolean));
  const shown = names.slice(0, 10);
  const more = names.length > shown.length ? ` 等 ${names.length} 个` : '';
  return [
    `地铁查询需要先指定城市。可用城市：${shown.join('、')}${more}。`,
    `例如「/地铁查询 站 ${shown[0] ?? '沈阳'} 青年大街」。`,
  ].join('\n');
}

function isAmbiguous(data) {
  if (data?.kind === 'ambiguous') {
    return true;
  }
  return (
    !data?.station &&
    !data?.line &&
    (Array.isArray(data?.candidates) || Array.isArray(data?.results))
  );
}

function ambiguousReply(name, data) {
  const candidates = normalizeCandidates(data);
  const head = `「${name}」匹配到多个结果，请写得更具体一些（例如加上城市或完整线路名）。`;
  if (candidates.length === 0) {
    return head;
  }
  return `${head}\n候选：${formatCandidates(candidates)}`;
}

/** 模糊查询候选：唯一时由调用方补详情，多个时列出来让用户写清楚。 */
function searchReply(name, data) {
  const candidates = normalizeCandidates(data);
  if (candidates.length === 0) {
    return `没有找到「${name}」相关的地铁车站或线路，请换个写法再试。`;
  }
  const head = `「${name}」匹配到多个结果，请写得更具体一些（例如加上城市或完整线路名）：`;
  return `${head}\n候选：${formatCandidates(candidates)}`;
}

function formatCandidates(candidates) {
  return candidates
    .slice(0, 8)
    .map((candidate) => {
      const type =
        candidate.type === 'line' ? '线路' : candidate.type === 'station' ? '车站' : '结果';
      const lines =
        candidate.lines.length > 0
          ? `（${candidate.type === 'line' ? '线路' : '途经'}${candidate.lines.join('、')}）`
          : '';
      return `${candidate.name}（${type}${lines}）`;
    })
    .join('、');
}

function normalizeCandidates(data) {
  const raw = Array.isArray(data?.candidates)
    ? data.candidates
    : Array.isArray(data?.results)
      ? data.results
      : [];
  const list = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item === 'string') {
      if (!seen.has(item)) {
        seen.add(item);
        list.push({ name: item, type: '', lines: [] });
      }
      continue;
    }
    const name = String(item?.name ?? item?.lineName ?? item?.stationName ?? '').trim();
    if (!name || seen.has(name)) {
      continue;
    }
    seen.add(name);
    list.push({
      name,
      type: String(item?.type ?? item?.kind ?? '').toLowerCase(),
      lines: normalizeStringList(item?.lines),
    });
  }
  return list;
}

function metroErrorReply(code, { kind, name, cityLabel, data } = {}) {
  switch (code) {
    case 'city_not_found': {
      const cities = normalizeCities(data).filter(
        (city) => city.available !== false && city.status !== 'offline',
      );
      const names = unique(cities.map((city) => city.name || city.id)).slice(0, 8);
      const hint =
        names.length > 0
          ? `可用城市：${names.join('、')} 等。`
          : '可以先用「/地铁查询」查看可用城市。';
      return `没有找到城市「${cityLabel || '未知'}」。${hint}`;
    }
    case 'city_unavailable':
      return `「${cityLabel || '该城市'}」的地铁数据暂时不可用，请换一个城市或稍后再试。`;
    case 'not_found':
      return kind === 'line'
        ? `没有找到「${name}」这条地铁线路，线路名可以写「1号线」「一号线」或城市里的完整名称。`
        : `没有找到「${name}」这个地铁站，站名可以写全称，或换一个写法再试。`;
    case 'ambiguous':
      return `「${name}」匹配到多个结果，请写得更具体一些（例如加上城市或完整线路名）。`;
    case 'invalid_request':
      return '地铁查询参数不对，请按「/地铁查询 站 城市 站名」或「/地铁查询 线路 城市 线路名」发送。';
    case 'network':
      return '地铁查询暂时连不上网页服务，请稍后再试。';
    default:
      return '地铁查询暂时不可用，请稍后再试。';
  }
}

function renderStation(data) {
  const station = data.station ?? {};
  const name = String(station.name ?? station.stationName ?? '未命名车站');
  const city = cityLabel(data.city);
  const lines = normalizeLines(station.lines);
  const lineNames = unique(lines.map((line) => line.name).filter(Boolean));
  const transfer = unique(normalizeStringList(station.transfer));
  const transferNames = transfer.length ? transfer : lineNames;
  const operators = unique([
    ...normalizeStringList(station.operators),
    ...lines.map((line) => line.operator).filter(Boolean),
  ]);
  const exits = normalizeExits(station.exits);

  const out = [`「${name}」地铁站${city ? `（${city}）` : ''}`];
  out.push(`所属线路：${lineNames.length > 0 ? lineNames.join('、') : '未标注'}`);
  if (transferNames.length > 1) {
    out.push(`换乘线路：${transferNames.join('、')}`);
  }
  if (operators.length > 0) {
    out.push(`运营单位：${operators.join('；')}`);
  }
  if (exits.length > 0) {
    const shown = exits.slice(0, MAX_EXITS).map(formatExit);
    const more = exits.length > shown.length ? ` 等 ${exits.length} 个出入口` : '';
    out.push(`出入口：${shown.join('、')}${more}`);
  }
  // accessibilityKnown=false 表示 OpenMap 没有该城市的无障碍字段，不能写成“没有无障碍设施”。
  if (station.accessible === true) {
    out.push('无障碍：有无障碍设施');
  } else if (station.accessibilityKnown === true) {
    out.push('无障碍：未标注无障碍设施');
  }
  if (station.opened === false) {
    out.push('开通状态：未开通');
  } else if (typeof station.operationStatus === 'string' && station.operationStatus.trim()) {
    out.push(`开通状态：${station.operationStatus.trim()}`);
  }
  appendDataNote(out, data);
  out.push(sourceLine(data.source));
  return out.join('\n');
}

function renderLine(data) {
  const line = data.line ?? {};
  const name = String(line.name ?? line.lineName ?? '未命名线路');
  const city = cityLabel(data.city);
  const picked = pickLineStations(line);
  const stations = picked.stations;
  const stationNames = unique(stations.map((station) => station.name).filter(Boolean));
  const transferStations = stations.filter((station) => station.transfer);

  const out = [`「${name}」地铁线${city ? `（${city}${line.isLoop ? '，环线' : ''}）` : ''}`];
  if (stationNames.length > 0) {
    const first = String(line.first ?? line.firstStation ?? stationNames[0]);
    const last = String(line.last ?? line.lastStation ?? stationNames[stationNames.length - 1]);
    out.push(`首末站：${first} — ${last}`);
    const lineStationCount = Number(line.stationCount) || 0;
    const countSuffix =
      lineStationCount > 0 && lineStationCount !== stationNames.length
        ? `，全线 ${lineStationCount} 站`
        : '';
    out.push(
      `站序（共 ${stationNames.length} 站${countSuffix}）：${formatStationSequence(stationNames)}`,
    );
  }
  if (picked.wayCount > 1) {
    out.push(
      `（该线有 ${picked.wayCount} 种交路，本次展示${
        picked.wayName ? `「${picked.wayName}」` : '主要交路'
      }，站序可能与现场不同）`,
    );
  }
  if (transferStations.length > 0) {
    const shown = transferStations
      .slice(0, MAX_TRANSFER_STATIONS)
      .map((station) =>
        station.transferLines.length > 0
          ? `${station.name}（换乘 ${station.transferLines.join('、')}）`
          : station.name,
      );
    const more = transferStations.length > shown.length ? ' 等' : '';
    out.push(`换乘站：${shown.join('、')}${more}`);
  }
  const operator = String(line.operator ?? '').trim();
  const operators = operator ? [operator] : normalizeStringList(line.operators);
  if (operators.length > 0) {
    out.push(`运营单位：${operators.join('；')}`);
  }
  if (line.opened === false) {
    const anyOpened = stations.some((station) => station.opened !== false);
    out.push(
      line.status === 'partial' || anyOpened ? '开通状态：部分区段未开通' : '开通状态：未开通',
    );
  }
  const unopenedStations = stations.filter((station) => station.opened === false);
  const unopenedCount = Number(line.unopenedStationCount) || unopenedStations.length;
  if (unopenedStations.length > 0) {
    const names = unopenedStations
      .slice(0, 6)
      .map((station) => station.name)
      .join('、');
    out.push(
      `未开通车站：${names}${unopenedStations.length > 6 ? ' 等' : ''}（共 ${unopenedCount} 站）`,
    );
  } else if (unopenedCount > 0) {
    out.push(`未开通车站：共 ${unopenedCount} 站`);
  }
  const unopened = unique(
    normalizeStringList(line.unopenedSections ?? line.unopened ?? line.closedSections),
  );
  if (unopened.length > 0) {
    out.push(`未开通区段：${unopened.join('、')}`);
  }
  appendDataNote(out, data);
  out.push('若列车为直通运行，线路归属以车内报站或官方信息为准。');
  out.push(sourceLine(data.source));
  return out.join('\n');
}

/** 演示/更新中的数据质量提示：只带第一条，避免回复过长。 */
function appendDataNote(out, data) {
  const notes = Array.isArray(data?.notes) ? data.notes : [];
  const note = notes.find((item) => typeof item === 'string' && item.trim());
  if (note) {
    out.push(`备注：${note.trim().slice(0, 80)}`);
  }
}

function pickLineStations(line) {
  const ways = Array.isArray(line.ways) ? line.ways : [];
  const usable = ways.filter((way) => Array.isArray(way?.stations) && way.stations.length > 0);
  if (usable.length === 0) {
    return { stations: normalizeStations(line.stations), wayCount: 0, wayName: '' };
  }
  const firstStation = String(line.first ?? line.firstStation ?? '').trim();
  const lastStation = String(line.last ?? line.lastStation ?? '').trim();
  const containsCanonical = (way) => {
    if (!firstStation || !lastStation) {
      return false;
    }
    const names = normalizeStations(way.stations).map((station) => station.name);
    return names.includes(firstStation) && names.includes(lastStation);
  };
  const main =
    usable.find((way) => way.key === 'main') ??
    usable.find(containsCanonical) ??
    usable.reduce((best, way) => (way.stations.length >= best.stations.length ? way : best));
  return {
    stations: normalizeStations(main.stations),
    wayCount: usable.length,
    wayName: String(main.name ?? '').trim(),
  };
}

function formatStationSequence(names) {
  if (names.length <= MAX_LINE_STATIONS) {
    return names.join(' → ');
  }
  const head = names.slice(0, Math.floor(MAX_LINE_STATIONS / 2));
  const tail = names.slice(-Math.floor(MAX_LINE_STATIONS / 2));
  return `${head.join(' → ')} → …（中间省略 ${names.length - MAX_LINE_STATIONS} 站）→ ${tail.join(' → ')}`;
}

function normalizeLines(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') {
          return { name: item.trim(), operator: '' };
        }
        return {
          name: String(item?.name ?? item?.lineName ?? '').trim(),
          operator: String(item?.operator ?? item?.operators ?? '').trim(),
        };
      })
      .filter((line) => line.name);
  }
  return [];
}

function normalizeStations(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => {
      if (typeof item === 'string') {
        return { name: item.trim(), transfer: false, transferLines: [], opened: true };
      }
      const rawTransfer = item?.transfer ?? item?.transfers ?? item?.transferLines;
      let transferLines = [];
      let transfer = false;
      if (Array.isArray(rawTransfer)) {
        transferLines = normalizeStringList(rawTransfer);
        transfer = transferLines.length > 0;
      } else if (typeof rawTransfer === 'boolean') {
        transfer = rawTransfer;
      } else if (typeof rawTransfer === 'string' && rawTransfer.trim()) {
        transfer = true;
        transferLines = [rawTransfer.trim()];
      }
      return {
        name: String(item?.name ?? item?.stationName ?? '').trim(),
        transfer,
        transferLines,
        opened: item?.opened !== false,
      };
    })
    .filter((station) => station.name);
}

function normalizeExits(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') {
          return { code: '', description: item.trim(), landmarks: [] };
        }
        return {
          code: String(item?.code ?? item?.exitCode ?? '').trim(),
          description: String(item?.description ?? item?.name ?? '').trim(),
          landmarks: normalizeStringList(item?.landmarks),
        };
      })
      .filter((exit) => exit.code || exit.description);
  }
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .map(([code, description]) => ({
        code,
        description: typeof description === 'string' ? description : '',
        landmarks: [],
      }))
      .filter((exit) => exit.code || exit.description);
  }
  return [];
}

function formatExit(exit) {
  const details = unique([
    exit.description,
    ...exit.landmarks.slice(0, 2).map((landmark) => `地标：${landmark}`),
  ])
    .filter(Boolean)
    .slice(0, 2)
    .join('；');
  if (exit.code && details) {
    return `${exit.code}（${details}）`;
  }
  return exit.code || details || '未标注';
}

/** 统一来源标注，服务端没带 source 时也保证机器人侧有许可说明。 */
function sourceLine(source) {
  const name =
    typeof source?.name === 'string' && source.name.trim() ? source.name.trim() : 'CGo OpenMap';
  const license =
    typeof source?.license === 'string' && source.license.trim()
      ? source.license.trim()
      : 'AGPL-3.0 / ODbL';
  return `来源：${name}（${license}）`;
}

function cityLabel(city) {
  if (typeof city === 'string') {
    return city.trim();
  }
  if (city && typeof city === 'object') {
    return String(city.name ?? city.id ?? '').trim();
  }
  return '';
}

function normalizeStringList(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : String(item?.name ?? '').trim()))
      .filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return [value.trim()];
  }
  return [];
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}
