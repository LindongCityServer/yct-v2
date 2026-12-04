/**
 * 地铁查询（现实查询）：机器人侧只读调用网页端 `GET /api/metro/query`。
 *
 * 数据来自 CGo OpenMap（AGPL-3.0 / ODbL），不编造班次时刻和直通运行关系。
 * 这里不 import 网页端 TS，直接按接口契约用 fetch；网页侧接口未上线时由测试用 mock 覆盖，
 * 联调时只要 baseUrl 指向网页服务即可。
 */
import {
  getMaterialSourceConfig,
  MATERIAL_SOURCE_OPENMAP,
} from './material-sources.mjs';
import { loadQiuwenMetroTrainMedia, loadQiuwenSubjectMedia } from './railway.mjs';

const METRO_QUERY_PATH = '/api/metro/query';
const DEFAULT_TIMEOUT_MS = 15000;
/** 线路站序最多展示 40 站，超出时省略中间区段并注明。 */
const MAX_LINE_STATIONS = 40;
/** 车站出入口最多展示 8 个，其余用数量说明。 */
const MAX_EXITS = 8;
const MAX_TRANSFER_STATIONS = 12;
/** 首末班最多展示 6 条方向，超出提示“其余方向略”。 */
const MAX_TIMETABLE_DIRECTIONS = 6;
/** 首末班说明、数据质量备注的截断长度，避免 QQ 单条消息过长。 */
const TIMETABLE_NOTE_MAX_CHARS = 110;
const DATA_NOTE_MAX_CHARS = 70;
const MAX_DATA_NOTES = 2;
const MAX_THROUGH_SERVICES = 3;
/** 贯通/共线覆盖：最多 3 条，相关线路查询结果按 1 小时缓存。 */
const MAX_COVERAGE_ENTRIES = 3;
const COVERAGE_LINE_CACHE_TTL_MS = 60 * 60 * 1000;
const coverageLineCache = new Map();
/** 跨城冲突选择 pending：group 按群、c2c 按用户；10 分钟过期、最多 200 条。 */
const METRO_PENDING_TTL_MS = 10 * 60 * 1000;
const METRO_PENDING_LIMIT = 200;
const metroPendingChoices = new Map();

export const metroCommands = ['metroquery', 'metrostation', 'metroline'];

/** 人工白名单里的直通/共线类型 → 用户可读标签，不从城市名硬编码。 */
const THROUGH_SERVICE_LABELS = {
  'through-running': '贯通运行',
  'shared-track': '共线运行',
  'cross-city-transfer': '换乘对接（不是直通）',
};
const GENERIC_THROUGH_NOTE = '若列车为直通运行，线路归属以车内报站或官方信息为准。';
const TIMETABLE_UNAVAILABLE_FALLBACK = '该城市暂未收录首末班数据，以车站现场/官网为准。';

const USAGE = [
  '地铁查询用法（数据来自 CGo OpenMap，AGPL-3.0 / ODbL）：',
  '/地铁 站 沈阳 青年大街      查车站：所属线路、换乘、出入口、首末班',
  '/地铁 线路 沈阳 1号线       查线路：站序、换乘站、首末站、首末班',
  '/地铁 沈阳 青年大街          带城市和站名时自动识别（出现 1号线/S2 等按线路查）',
  '/地铁查询 …、/地铁站 …、/地铁线 … 也可以',
  '城市可省略：本群「/数据源」只启用 1 个 OpenMap 城市时自动使用；否则跨城搜索，同名冲突时回编号选择。',
  '首末班只在部分城市（大连、长春、呼和浩特等）收录；不含班次/票价，直通/共线以官方信息为准。',
].join('\n');

/** 这些参数是物料盲盒的写法，`/地铁 <这些词>` 保持原物料行为。 */
const METRO_MATERIAL_ARGS = new Set([
  '物料',
  '盲盒',
  '随机',
  '随机物料',
  '物料盲盒',
  '地铁盲盒',
  '地铁物料',
  '数据源',
  '签到',
]);
const METRO_STATION_HEADS = new Set(['站', '车站', '站点', 'station']);
const METRO_LINE_HEADS = new Set(['线路', '线', 'line', '线路图']);
const METRO_QUERY_HEADS = new Set(['查询', '查', 'query']);

/**
 * `/地铁 <args>` 的分流：保持「/地铁 无参数 = 随机物料」，带参数时按查询处理。
 * 返回 { command, args, label } 或 null（保持物料/交给其它逻辑）。
 */
export function routeMetroQueryArgs(rawArgs) {
  const args = String(rawArgs ?? '').trim();
  if (!args) {
    return null;
  }
  const [headRaw = ''] = args.split(/\s+/u);
  const head = headRaw.toLowerCase();
  const rest = args.slice(headRaw.length).trim();
  if (METRO_MATERIAL_ARGS.has(head)) {
    return null;
  }
  if (METRO_STATION_HEADS.has(head)) {
    return { command: 'metrostation', args: rest, label: '/地铁 站' };
  }
  if (METRO_LINE_HEADS.has(head)) {
    return { command: 'metroline', args: rest, label: '/地铁 线路' };
  }
  if (METRO_QUERY_HEADS.has(head)) {
    return { command: 'metroquery', args: rest, label: '/地铁 查询' };
  }
  // 没有「站/线路/查询」关键字时自动识别：出现线路名/线路 id 按线路，否则按车站。
  if (looksLikeMetroLineArgs(args)) {
    return { command: 'metroline', args, label: '/地铁 线路' };
  }
  return { command: 'metrostation', args, label: '/地铁 站' };
}

/** 线路写法：1号线/一号线/有轨5号线、1路、S2线、M1、SH11、L11、line-14 等。 */
function looksLikeMetroLineArgs(text) {
  const value = String(text ?? '');
  return (
    /(?:\d+|[一二三四五六七八九十]+)号线/u.test(value) ||
    /\d+路/u.test(value) ||
    /(?:^|[\s，,、])(?:sh|s|m|l)\s*-?\s*\d+线?/iu.test(value) ||
    /line[-\s]?\d+/iu.test(value)
  );
}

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
  context,
  materialSourceStore,
} = {}) {
  const baseUrl = String(config?.yct?.baseUrl ?? '')
    .trim()
    .replace(/\/+$/u, '');
  if (!baseUrl) {
    return { handled: true, reply: '地铁查询还没有配置网页服务地址，请联系机器人管理员。' };
  }
  const client = createMetroClient({ baseUrl, fetchImpl, logger, timeoutMs });
  try {
    return await runMetroQuery({
      command,
      args: String(args ?? '').trim(),
      client,
      context,
      config,
      materialSourceStore,
      fetchImpl,
      logger,
    });
  } catch (error) {
    logger?.warn?.(`地铁查询失败：${error?.message ?? error}`);
    return { handled: true, reply: '地铁查询暂时连不上网页服务，请稍后再试。' };
  }
}

/**
 * 城市省略时的默认城市：本群 `/数据源` 恰好启用 1 个 OpenMap 城市时优先使用。
 * 返回城市 id/名称；多个城市或非 OpenMap 时返回空串，交回现有的“唯一城市/提示补城市”逻辑。
 */
function preferredCityFromDataSource({ context, config, store }) {
  const groupId = context?.kind === 'group' ? String(context.groupId ?? '').trim() : '';
  if (!groupId) {
    return '';
  }
  try {
    const sourceConfig = store?.getSourceConfig
      ? store.getSourceConfig(groupId)
      : getMaterialSourceConfig(groupId, config, store);
    if (sourceConfig?.source !== MATERIAL_SOURCE_OPENMAP) {
      return '';
    }
    const cities = Array.isArray(sourceConfig.cities)
      ? sourceConfig.cities.filter((city) => typeof city === 'string' && city.trim())
      : [];
    return cities.length === 1 ? cities[0].trim() : '';
  } catch {
    return '';
  }
}

async function runMetroQuery({
  command,
  args,
  client,
  context,
  config,
  materialSourceStore,
  fetchImpl,
  logger,
}) {
  const parsed = parseMetroArgs(command, args);
  if (!parsed.name) {
    return { handled: true, reply: USAGE };
  }

  // 跨城冲突后用户回「/地铁 1」「/地铁 选择 1」「/地铁 沈阳」时先解析 pending。
  const pendingChoice = await resolveMetroPendingSelection({
    rawArgs: args,
    context,
    client,
    config,
    fetchImpl,
    logger,
  });
  if (pendingChoice) {
    return pendingChoice;
  }
  // 明确带城市的查询视为放弃上一次跨城选择。
  if (readMetroPendingChoice(context) && parsed.cityToken) {
    clearMetroPendingChoice(context);
  }

  let cityId = parsed.cityToken;
  let cityName = parsed.cityToken;
  if (!cityId) {
    const preferred = preferredCityFromDataSource({
      context,
      config,
      store: materialSourceStore,
    });
    if (preferred) {
      cityId = preferred;
      cityName = preferred;
    }
  }
  if (!cityId) {
    // 城市省略且无本群默认城市：先走跨城搜索，只有同名冲突时才让用户选。
    const crossParams =
      parsed.kind === 'line'
        ? { line: parsed.name }
        : parsed.kind === 'station'
          ? { station: parsed.name }
          : { q: parsed.name };
    const crossResult = await client.query(crossParams);
    if (crossResult.ok && crossResult.data?.kind === 'cross-city') {
      return handleCrossCityResult(crossResult.data, {
        parsed,
        client,
        context,
        config,
        fetchImpl,
        logger,
      });
    }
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
  const rendered = await renderResolvedDetail(data, {
    client,
    cityId,
    cityName,
    config,
    fetchImpl,
    logger,
    queryName: parsed.name,
  });
  return { handled: true, ...rendered };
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

/**
 * 求闻百科随机图：沿用铁路 railway.stationMedia 开关；QQ_BOT_METRO_MEDIA=0 可单独关闭。
 * 失败/关闭都返回 null（卡片照常无图）。
 */
function metroMediaEnabled(config) {
  if (String(process.env.QQ_BOT_METRO_MEDIA ?? '').trim() === '0') {
    return false;
  }
  return config?.railway?.stationMedia === true;
}

async function loadMetroStationMedia(data, { config, fetchImpl, logger, cityName }) {
  if (!metroMediaEnabled(config)) {
    return null;
  }
  const station = data?.station;
  if (!station?.name) {
    return null;
  }
  try {
    return await loadQiuwenSubjectMedia({
      config,
      fetchImpl,
      logger,
      subjectKind: 'station',
      name: station.name,
      city: cityLabel(data.city) || cityName,
    });
  } catch {
    return null;
  }
}

async function loadMetroLineMedia(data, { config, fetchImpl, logger, cityName }) {
  if (!metroMediaEnabled(config)) {
    return null;
  }
  const line = data?.line;
  if (!line?.name) {
    return null;
  }
  const city = cityLabel(data.city) || cityName;
  const picked = pickLineStations(line);
  try {
    // 线路卡优先用“线路所用列车”的百科图；没有列车照片再回退线路/沿线车站图。
    const trainMedia = await loadQiuwenMetroTrainMedia({
      config,
      fetchImpl,
      logger,
      city,
      lineName: line.name,
    });
    if (trainMedia?.imageDataUri) {
      return trainMedia;
    }
    return await loadQiuwenSubjectMedia({
      config,
      fetchImpl,
      logger,
      subjectKind: 'line',
      name: line.name,
      city,
      stationCandidates: picked.stations.map((station) => station.name),
    });
  } catch {
    return null;
  }
}

/** 文字回复里的图片来源行（可选；无图时不输出）。 */
function formatMediaText(media) {
  if (!media?.imageDataUri) {
    return '';
  }
  const credit = String(media.credit ?? '').replace(/^图\s*/u, '');
  return `图/文：求闻百科${media.caption ? ` · ${media.caption}` : ''}${
    credit ? ` · ${credit}` : ''
  }`;
}

/**
 * 贯通/共线覆盖：对 throughServices 里 through-running / shared-track 的关系，
 * 查相关线路的站名并与本线站序求交集；cross-city-transfer 不生成覆盖。
 */
async function buildLineCoverage(line, { client, cityId, cityName, logger }) {
  const services = Array.isArray(line?.throughServices) ? line.throughServices : [];
  if (services.length === 0) {
    return [];
  }
  const currentStations = pickLineStations(line).stations.map((station) => station.name);
  if (currentStations.length === 0) {
    return [];
  }
  const currentSet = new Set(currentStations);
  const coverage = [];
  for (const service of services) {
    if (service?.kind !== 'through-running' && service?.kind !== 'shared-track') {
      continue;
    }
    const relatedNames = normalizeStringList(service.relatedLines);
    let resolved = null;
    for (const relatedName of relatedNames) {
      const candidate = await resolveRelatedLine({
        client,
        cityId,
        cityName,
        relatedName,
        logger,
      });
      if (!candidate) {
        continue;
      }
      // 白名单 relatedLines 通常同时列出两条线路，跳过指向本线的名字。
      if (candidate.name === line.name) {
        continue;
      }
      resolved = candidate;
      break;
    }
    if (!resolved) {
      continue;
    }
    const relatedSet = new Set(resolved.stations);
    const shared = currentStations.filter(
      (stationName) => relatedSet.has(stationName) && currentSet.has(stationName),
    );
    if (shared.length === 0) {
      continue;
    }
    // 相关线路里不在本线的站：作为贯通区段的延伸部分展示（例如 13 号线在九里接 3 号线支线，
    // 3 号线支线继续到十九局…开发区）。只按相关线路自身站序过滤，不编造跨线关系。
    const extensionStations = resolved.stations.filter(
      (stationName) => !currentSet.has(stationName),
    );
    let junction = '';
    let terminal = '';
    if (extensionStations.length > 0) {
      const extensionSet = new Set(extensionStations);
      const sharedSet = new Set(shared);
      for (let index = 0; index < resolved.stations.length; index += 1) {
        if (!extensionSet.has(resolved.stations[index])) {
          continue;
        }
        const previous = resolved.stations[index - 1];
        const next = resolved.stations[index + 1];
        if (previous && sharedSet.has(previous)) {
          junction = previous;
          break;
        }
        if (next && sharedSet.has(next)) {
          junction = next;
          break;
        }
      }
      junction = junction || shared[shared.length - 1] || shared[0] || '';
      terminal = extensionStations[extensionStations.length - 1] ?? '';
    }
    const color = normalizeCardColor(resolved.color);
    const range = shared.length > 1 ? `${shared[0]}—${shared[shared.length - 1]}` : shared[0];
    const extensionNote =
      extensionStations.length > 0 && junction && terminal
        ? `；${resolved.name} 延伸 ${junction}—${terminal}`
        : '';
    const junctionIndex = junction ? currentStations.indexOf(junction) : -1;
    const side =
      extensionStations.length > 0 && junctionIndex >= 0
        ? junctionIndex <= (currentStations.length - 1) / 2
          ? 'head'
          : 'tail'
        : undefined;
    coverage.push({
      lineName: resolved.name || relatedNames[0] || '',
      ...(color ? { color } : {}),
      stations: shared,
      ...(extensionStations.length > 0
        ? { extensionStations, junction, terminal, ...(side ? { side } : {}) }
        : {}),
      note: `${range}（${line.name}↔${resolved.name}）${extensionNote}`,
    });
    if (coverage.length >= MAX_COVERAGE_ENTRIES) {
      break;
    }
  }
  return coverage;
}

/** relatedLines 可能带「大连地铁」等前缀，按多种写法尝试查同城线路；结果缓存 1 小时。 */
async function resolveRelatedLine({ client, cityId, cityName, relatedName, logger }) {
  const raw = String(relatedName ?? '').trim();
  if (!raw) {
    return null;
  }
  for (const candidate of relatedLineCandidates(raw, cityName)) {
    const key = `${cityId}|${candidate}`;
    const now = Date.now();
    const cached = coverageLineCache.get(key);
    if (cached && cached.expiresAt > now) {
      if (cached.line) {
        return cached.line;
      }
      continue;
    }
    let resolved = null;
    try {
      const result = await client.query({ city: cityId, line: candidate });
      if (result.ok && result.data?.line) {
        const line = result.data.line;
        resolved = {
          name: String(line.name ?? candidate),
          color: String(line.color ?? ''),
          stations: pickLineStations(line).stations.map((station) => station.name),
        };
      }
    } catch (error) {
      logger?.warn?.(`贯通线路查询失败（${candidate}）：`, error?.message ?? error);
    }
    coverageLineCache.set(key, {
      expiresAt: now + COVERAGE_LINE_CACHE_TTL_MS,
      line: resolved,
    });
    trimCoverageCache();
    if (resolved) {
      return resolved;
    }
  }
  return null;
}

function relatedLineCandidates(name, cityName) {
  const text = String(name ?? '').trim();
  if (!text) {
    return [];
  }
  const city = String(cityName ?? '').trim();
  const candidates = new Set([text]);
  const stripPrefixes = (value) => {
    let output = value;
    for (const prefix of [
      city,
      city ? `${city}市` : '',
      '城市轨道交通',
      '轨道交通',
      '地铁',
      '轻轨',
    ]) {
      if (prefix && output.startsWith(prefix)) {
        output = output.slice(prefix.length);
      }
    }
    return output.trim();
  };
  candidates.add(stripPrefixes(text));
  // 「北京地铁1号线」这类带城市+地铁前缀的写法，去掉到「地铁」之后。
  const metroIndex = text.indexOf('地铁');
  if (metroIndex >= 0) {
    candidates.add(text.slice(metroIndex + 2).trim());
  }
  return [...candidates].filter(Boolean);
}

function trimCoverageCache() {
  if (coverageLineCache.size <= 200) {
    return;
  }
  const oldest = coverageLineCache.keys().next().value;
  coverageLineCache.delete(oldest);
}

async function renderResolvedDetail(data, { client, cityId, cityName, config, fetchImpl, logger, queryName }) {
  const mediaDeps = { config, fetchImpl, logger, cityName };
  if (data?.kind === 'search') {
    const candidates = normalizeCandidates(data);
    if (candidates.length === 1) {
      const detail = await loadCandidateDetail(client, cityId, candidates[0], queryName);
      if (detail && detail.station) {
        const media = await loadMetroStationMedia(detail, mediaDeps);
        return renderStation(detail, media);
      }
      if (detail && detail.line) {
        const [media, coverage] = await Promise.all([
          loadMetroLineMedia(detail, mediaDeps),
          buildLineCoverage(detail.line, { client, cityId, cityName, logger }),
        ]);
        return renderLine(detail, media, coverage);
      }
    }
    return { reply: searchReply(queryName, data) };
  }
  if (isAmbiguous(data)) {
    return { reply: ambiguousReply(queryName, data) };
  }
  if (data?.station && typeof data.station === 'object') {
    const media = await loadMetroStationMedia(data, mediaDeps);
    return renderStation(data, media);
  }
  if (data?.line && typeof data.line === 'object') {
    const [media, coverage] = await Promise.all([
      loadMetroLineMedia(data, mediaDeps),
      buildLineCoverage(data.line, { client, cityId, cityName, logger }),
    ]);
    return renderLine(data, media, coverage);
  }
  return {
    reply: '地铁查询没有返回可读结果，请换个写法再试（例如「/地铁查询 站 沈阳 青年大街」）。',
  };
}

/** 跨城候选统一清洗：城市/类型/名称/线路/开通状态。 */
function normalizeCrossCityCandidates(data) {
  const list = Array.isArray(data?.candidates) ? data.candidates : [];
  const candidates = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const citySource = item.city && typeof item.city === 'object' ? item.city : null;
    const city = citySource
      ? {
          id: String(citySource.id ?? '').trim(),
          name: String(citySource.name ?? citySource.id ?? '').trim(),
          ...(citySource.status ? { status: String(citySource.status) } : {}),
        }
      : null;
    const type = item.type === 'line' ? 'line' : item.type === 'station' ? 'station' : '';
    const name = String(item.name ?? '').trim();
    if (!city?.name || !type || !name) {
      continue;
    }
    candidates.push({
      city,
      type,
      name,
      lines: normalizeStringList(item.lines),
      opened: item.opened !== false,
      match: String(item.match ?? ''),
    });
  }
  return candidates;
}

function formatCrossCityCandidate(candidate, index) {
  const cityLabel =
    candidate.city.status && candidate.city.status !== 'active'
      ? `${candidate.city.name}（${candidate.city.status}）`
      : candidate.city.name;
  if (candidate.type === 'line') {
    const status = candidate.opened === false ? '（未开通）' : '';
    return `${index + 1}. ${cityLabel} · ${truncateText(candidate.name, 20)}${status}`;
  }
  const lines = candidate.lines.length > 0 ? `（${candidate.lines.join('、')}）` : '';
  const status = candidate.opened === false ? ' · 未开通' : '';
  return `${index + 1}. ${cityLabel} · ${truncateText(candidate.name, 20)}${lines}${status}`;
}

/**
 * 跨城搜索结果处理：唯一候选直接查详情；多个同名候选列编号并保存 pending；
 * 0 个候选给现有“没有匹配”话术；partial 标注部分城市未加载完。
 */
async function handleCrossCityResult(data, { parsed, client, context, config, fetchImpl, logger }) {
  const candidates = normalizeCrossCityCandidates(data);
  // 有完全匹配时只列完全匹配：避免「人民广场」冲突列表里混进「吴江人民广场」这类近似名；
  // 没有完全匹配时才回退展示前缀/包含候选。
  const exactCandidates = candidates.filter((candidate) => candidate.match === 'exact');
  const effectiveCandidates = exactCandidates.length > 0 ? exactCandidates : candidates;
  const omittedApproximate = candidates.length - effectiveCandidates.length;
  const totalFromApi = Number(data?.total);
  const total = Number.isFinite(totalFromApi) ? totalFromApi : candidates.length;
  const partialNote = data?.partial ? '（部分城市尚未加载完，先列出已找到的结果）' : '';
  if (effectiveCandidates.length === 0) {
    return {
      handled: true,
      reply: `没有找到「${truncateText(parsed.name, 20)}」相关的地铁车站或线路${partialNote}。可以补城市再查，例如「/地铁 站 沈阳 青年大街」。`,
    };
  }
  if (effectiveCandidates.length === 1) {
    const candidate = effectiveCandidates[0];
    const detail = await loadCandidateDetail(
      client,
      candidate.city.id || candidate.city.name,
      { type: candidate.type, name: candidate.name },
      parsed.name,
    );
    if (detail && (detail.station || detail.line)) {
      clearMetroPendingChoice(context);
      const rendered = await renderResolvedDetail(detail, {
        client,
        cityId: candidate.city.id || candidate.city.name,
        cityName: candidate.city.name,
        config,
        fetchImpl,
        logger,
        queryName: candidate.name,
      });
      return {
        handled: true,
        reply: `跨城匹配：${candidate.city.name}${partialNote}。\n${rendered.reply}`,
        ...(rendered.card ? { card: rendered.card } : {}),
      };
    }
  }

  const kinds = new Set(effectiveCandidates.map((candidate) => candidate.type));
  const kindLabel = kinds.size > 1 ? '地铁站或线路' : kinds.has('line') ? '地铁线路' : '地铁站';
  const shown = effectiveCandidates.slice(0, 10);
  const lines = [
    `「${truncateText(parsed.name, 20)}」在 ${Math.min(effectiveCandidates.length, 20)} 个城市匹配到${kindLabel}${partialNote}：`,
    ...shown.map((candidate, index) => formatCrossCityCandidate(candidate, index)),
  ];
  const remaining = effectiveCandidates.length - shown.length;
  if (remaining > 0) {
    lines.push(`……还有 ${remaining} 个候选，请补城市缩小范围。`);
  }
  if (omittedApproximate > 0) {
    lines.push(`（另有 ${omittedApproximate} 个名称相近的候选未列出，可补城市或写完整站名。）`);
  }
  lines.push('回复「/地铁 1」或「/地铁 沈阳 人民广场」继续查询。');
  saveMetroPendingChoice(context, {
    query: parsed.name,
    candidates: effectiveCandidates.slice(0, 10),
  });
  return { handled: true, reply: lines.join('\n') };
}

/** 跨城冲突后的选择消息：纯数字/「选择 1」按编号，城市名匹配候选城市。 */
async function resolveMetroPendingSelection({
  rawArgs,
  context,
  client,
  config,
  fetchImpl,
  logger,
}) {
  const entry = readMetroPendingChoice(context);
  if (!entry) {
    return null;
  }
  const raw = String(rawArgs ?? '').trim();
  if (!raw) {
    return null;
  }
  let index = -1;
  const numeric = /^(?:选择\s*|选\s*)?(\d{1,2})$/u.exec(raw);
  if (numeric) {
    index = Number(numeric[1]) - 1;
  } else {
    index = entry.candidates.findIndex(
      (candidate) =>
        candidate.city.name === raw ||
        candidate.city.id === raw ||
        `${candidate.city.name}市` === raw,
    );
  }
  if (index < 0) {
    return null;
  }
  if (index >= entry.candidates.length) {
    return {
      handled: true,
      reply: `编号 ${index + 1} 超出范围，当前只有 ${entry.candidates.length} 个候选。请重新回复「/地铁 1」…「/地铁 ${entry.candidates.length}」。`,
    };
  }
  const candidate = entry.candidates[index];
  const detail = await loadCandidateDetail(
    client,
    candidate.city.id || candidate.city.name,
    { type: candidate.type, name: candidate.name },
    entry.query,
  );
  if (!detail || (!detail.station && !detail.line)) {
    return {
      handled: true,
      reply: '这个候选暂时查不到详情，请补城市重试，例如「/地铁 站 沈阳 青年大街」。',
    };
  }
  clearMetroPendingChoice(context);
  const rendered = await renderResolvedDetail(detail, {
    client,
    cityId: candidate.city.id || candidate.city.name,
    cityName: candidate.city.name,
    config,
    fetchImpl,
    logger,
    queryName: candidate.name,
  });
  return {
    handled: true,
    reply: `已选择 ${candidate.city.name} · ${candidate.name}。\n${rendered.reply}`,
    ...(rendered.card ? { card: rendered.card } : {}),
  };
}

function metroPendingKey(context) {
  if (!context) {
    return '';
  }
  if (context.kind === 'group') {
    return `group:${String(context.groupId ?? '').trim()}`;
  }
  if (context.kind === 'c2c') {
    return `c2c:${String(context.userId ?? '').trim()}`;
  }
  return '';
}

/** 当前会话是否有未过期的跨城选择（bot.mjs 纯数字分流用）。 */
export function hasPendingMetroChoice(context) {
  return readMetroPendingChoice(context) !== null;
}

export function clearMetroPendingChoice(context) {
  const key = metroPendingKey(context);
  if (key) {
    metroPendingChoices.delete(key);
  }
}

function readMetroPendingChoice(context) {
  const key = metroPendingKey(context);
  if (!key) {
    return null;
  }
  const entry = metroPendingChoices.get(key);
  if (!entry) {
    return null;
  }
  if (Date.now() - entry.createdAt > METRO_PENDING_TTL_MS) {
    metroPendingChoices.delete(key);
    return null;
  }
  return entry;
}

function saveMetroPendingChoice(context, { query, candidates }) {
  const key = metroPendingKey(context);
  if (!key) {
    return;
  }
  metroPendingChoices.delete(key);
  metroPendingChoices.set(key, { query, candidates, createdAt: Date.now() });
  while (metroPendingChoices.size > METRO_PENDING_LIMIT) {
    const oldest = metroPendingChoices.keys().next().value;
    metroPendingChoices.delete(oldest);
  }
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

function renderStation(data, media) {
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
  appendTimetableBlock(out, {
    timetable: station.timetable,
    available: station.timetableAvailable,
    note: station.timetableNote,
    officialQueryUrl: station.officialQueryUrl,
    includeLineName: true,
  });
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
  appendDataNotes(out, data);
  const mediaText = formatMediaText(media);
  if (mediaText) {
    out.push(mediaText);
  }
  out.push(sourceLine(data.source));
  return { reply: out.join('\n'), card: buildStationCard(data, media) };
}

function renderLine(data, media, coverage = []) {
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
  appendTimetableBlock(out, {
    timetable: line.timetable,
    available: line.timetableAvailable,
    note: line.timetableNote,
    includeLineName: false,
  });
  appendThroughServices(out, line.throughServices);
  if (Array.isArray(coverage) && coverage.length > 0) {
    const currentFirst = String(line.first ?? line.firstStation ?? '');
    const currentLast = String(line.last ?? line.lastStation ?? '');
    const ranges = coverage.map((item) => {
      const own = currentFirst && currentLast ? `${line.name} ${currentFirst}—${currentLast}` : line.name;
      if (Array.isArray(item.extensionStations) && item.extensionStations.length > 0) {
        const extension = [item.junction, item.terminal].filter(Boolean).join('—');
        return `${own}；${item.lineName} ${extension}`;
      }
      const shared = Array.isArray(item.stations) ? item.stations : [];
      const sharedRange =
        shared.length > 1 ? `${shared[0]}—${shared[shared.length - 1]}` : shared[0] || '';
      return `${own}；${item.lineName} ${sharedRange}`;
    });
    out.push(`贯通区段：${ranges.join('；')}`);
  }
  appendDataNotes(out, data, { throughServices: line.throughServices });
  const mediaText = formatMediaText(media);
  if (mediaText) {
    out.push(mediaText);
  }
  out.push(sourceLine(data.source));
  return { reply: out.join('\n'), card: buildLineCard(data, media, coverage) };
}

/** 首末班方向记录里需要透传给卡片的时间/标签字段。 */
const TIMETABLE_DIRECTION_FIELDS = [
  'first',
  'last',
  'firstWorkday',
  'firstRestday',
  'firstSummer',
  'firstWinter',
  'lastWorkday',
  'lastRestday',
  'lastSummer',
  'lastWinter',
  'serviceLabel',
];

/** 把接口首末班方向清洗成卡片字段（时间只保留 HH:MM，兼容 task-11 的新季节字段）。 */
function mapTimetableDirections(value, limit) {
  const list = Array.isArray(value) ? value : [];
  const mapped = [];
  for (const direction of list) {
    if (!isTimetableDirection(direction)) {
      continue;
    }
    const item = { destination: String(direction.destination ?? '').trim() || '未知方向' };
    if (typeof direction.lineName === 'string' && direction.lineName.trim()) {
      item.lineName = direction.lineName.trim();
    }
    if (direction.direction === 'up' || direction.direction === 'down') {
      item.direction = direction.direction;
    }
    for (const key of TIMETABLE_DIRECTION_FIELDS) {
      if (key === 'serviceLabel') {
        if (typeof direction.serviceLabel === 'string' && direction.serviceLabel.trim()) {
          item.serviceLabel = direction.serviceLabel.trim();
        }
        continue;
      }
      const time = normalizeTimetableTime(direction[key]);
      if (time) {
        item[key] = time;
      }
    }
    mapped.push(item);
    if (mapped.length >= limit) {
      break;
    }
  }
  return mapped;
}

function formatCardUpdatedAt(value) {
  const text = String(value ?? '').trim();
  if (!text) {
    return '';
  }
  const match = /^(\d{4}-\d{2}-\d{2})/u.exec(text);
  return match ? `采集 ${match[1]}` : '';
}

/**
 * 车站卡（metro-station）：参照铁路车站档案卡版式。
 * 线路色图标块 + 色带 + meta + 所属线路色点 + 车站档案网格 + 首末班方向表。
 */
function buildStationCard(data, media) {
  const station = data?.station;
  if (!station || typeof station !== 'object') {
    return undefined;
  }
  const city = cityLabel(data.city);
  const name = String(station.name ?? station.stationName ?? '未命名车站');
  const lines = normalizeLines(station.lines);
  const lineNames = unique(lines.map((line) => line.name).filter(Boolean));
  const transfer = unique(normalizeStringList(station.transfer));
  const transferOthers = transfer.filter((lineName) => !lineNames.includes(lineName));
  const operators = unique([
    ...normalizeStringList(station.operators),
    ...lines.map((line) => line.operator).filter(Boolean),
  ]);
  const exits = normalizeExits(station.exits);
  const directions = mapTimetableDirections(station.timetable?.directions, 6);
  const timetableAvailable = directions.length > 0;
  const firstLineColor =
    lines.map((line) => normalizeCardColor(line.color)).find(Boolean) ?? '';
  const updatedAt = formatCardUpdatedAt(
    data?.source?.fetchedAt ?? station.timetable?.retrievedAt,
  );

  return {
    type: 'metro-station',
    city: city || '地铁',
    name,
    ...(firstLineColor ? { color: firstLineColor } : {}),
    status: station.opened === false ? '未开通' : '已开通',
    lines: lines.slice(0, 6).map((line) => {
      const color = normalizeCardColor(line.color);
      return {
        name: line.name,
        ...(color ? { color } : {}),
        ...(line.operator ? { operator: line.operator } : {}),
      };
    }),
    transfer: transferOthers,
    operators,
    exits: {
      count: exits.length,
      codes: exits
        .slice(0, 4)
        .map((exit) => exit.code)
        .filter(Boolean),
      available: station.exitsAvailable !== false,
    },
    dataSource: String(data?.source?.name ?? 'CGo OpenMap'),
    ...(updatedAt ? { updatedAt } : {}),
    timetableAvailable,
    ...(timetableAvailable && station.timetable?.source
      ? { timetableSource: String(station.timetable.source) }
      : {}),
    ...(!timetableAvailable && station.timetableNote
      ? { timetableNote: String(station.timetableNote) }
      : {}),
    directions,
    ...(station.officialQueryUrl
      ? { officialQueryUrl: String(station.officialQueryUrl) }
      : {}),
    ...(media?.imageDataUri
      ? {
          imageDataUri: media.imageDataUri,
          ...(media.credit ? { imageCredit: String(media.credit) } : {}),
          ...(media.caption ? { imageCaption: String(media.caption) } : {}),
          ...(media.sourceUrl ? { imageSourceUrl: String(media.sourceUrl) } : {}),
        }
      : {}),
    footer: 'CGo OpenMap · AGPL-3.0 / ODbL',
  };
}

/**
 * 线路卡（metro-line）：参照火车班次卡版式。
 * 线路色带 + meta + 首末班摘要 + 纵向站序时间轴 + 贯通覆盖配色 + 直通/共线紧凑说明。
 */
function buildLineCard(data, media, coverage = []) {
  const line = data?.line;
  if (!line || typeof line !== 'object') {
    return undefined;
  }
  const city = cityLabel(data.city);
  const name = String(line.name ?? line.lineName ?? '未命名线路');
  const picked = pickLineStations(line);
  const transferSet = new Set(normalizeStringList(line.transferStations));
  const stations = picked.stations.slice(0, 60).map((station) => ({
    name: station.name,
    ...(station.transferLines.length > 0 ? { transfer: station.transferLines } : {}),
    ...(station.transfer || transferSet.has(station.name) ? { isTransfer: true } : {}),
    opened: station.opened !== false,
  }));
  const first = String(line.first ?? line.firstStation ?? picked.stations[0]?.name ?? '');
  const last = String(
    line.last ?? line.lastStation ?? picked.stations[picked.stations.length - 1]?.name ?? '',
  );
  const status = lineStatusLabel(line, picked.stations);
  const color = normalizeCardColor(line.color);
  const directions = mapTimetableDirections(line.timetable?.directions, 4);
  const timetableAvailable = directions.length > 0;
  const operator = String(line.operator ?? normalizeStringList(line.operators)[0] ?? '').trim();

  const notes = [];
  for (const service of Array.isArray(line.throughServices) ? line.throughServices : []) {
    const label = THROUGH_SERVICE_LABELS[service?.kind] ?? '直通/共线关系';
    const related = normalizeStringList(service?.relatedLines);
    notes.push(`直通/共线：${label}${related.length > 0 ? ` · ${related.join('、')}` : ''}`);
    if (notes.length >= 2) {
      break;
    }
  }

  return {
    type: 'metro-line',
    city: city || '地铁',
    name,
    ...(color ? { color } : {}),
    eyebrow: `${city || '地铁'} · 地铁线路`,
    status,
    firstStation: first,
    lastStation: last,
    stationCount: Number(line.stationCount) || stations.length,
    ...(operator ? { operator } : {}),
    stations,
    timetableAvailable,
    ...(timetableAvailable && line.timetable?.source
      ? { timetableSource: String(line.timetable.source) }
      : {}),
    ...(!timetableAvailable && line.timetableNote
      ? { timetableNote: String(line.timetableNote) }
      : {}),
    directions,
    ...(notes.length > 0 ? { notes } : {}),
    ...(Array.isArray(coverage) && coverage.length > 0 ? { coverage } : {}),
    ...(media?.imageDataUri
      ? {
          imageDataUri: media.imageDataUri,
          ...(media.credit ? { imageCredit: String(media.credit) } : {}),
          ...(media.caption ? { imageCaption: String(media.caption) } : {}),
          ...(media.sourceUrl ? { imageSourceUrl: String(media.sourceUrl) } : {}),
        }
      : {}),
    footer: 'CGo OpenMap · AGPL-3.0 / ODbL',
  };
}

function lineStatusLabel(line, stations) {
  if (line.isLoop) {
    return '环线';
  }
  if (line.status === 'unopened' || line.opened === false) {
    const anyOpened = stations.some((station) => station.opened !== false);
    return line.status === 'partial' || anyOpened ? '部分区段未开通' : '未开通';
  }
  return '已开通';
}

function normalizeCardColor(value) {
  const text = String(value ?? '').trim();
  return /^#[0-9a-f]{6}$/iu.test(text) ? text : '';
}

/**
 * 车站/线路首末班块：有数据逐方向输出并标注来源/说明，无数据输出稳定说明。
 * 有 `firstWorkday/firstRestday` 时保留「工作日/休息日」标签，
 * 有 `lastSummer/lastWinter`（或 `lastWorkday/lastRestday`）时保留对应标签。
 */
function appendTimetableBlock(
  out,
  { timetable, available, note, officialQueryUrl, includeLineName = false } = {},
) {
  const directions = Array.isArray(timetable?.directions)
    ? timetable.directions.filter(isTimetableDirection)
    : [];
  if (directions.length > 0) {
    const shown = directions
      .slice(0, MAX_TIMETABLE_DIRECTIONS)
      .map((direction) => formatTimetableDirection(direction, { includeLineName }));
    const more = directions.length > shown.length ? '（其余方向略）' : '';
    out.push(`首末班：${shown.join('；')}${more}`);
    const source = truncateText(timetable.source, 80);
    if (source) {
      out.push(`首末班来源：${source}`);
    }
    const timetableNote = truncateText(timetable.note, TIMETABLE_NOTE_MAX_CHARS);
    if (timetableNote) {
      out.push(`首末班说明：${timetableNote}`);
    }
    return;
  }
  const unavailableNote =
    sanitizeTimetableNote(truncateText(note, 130)) || TIMETABLE_UNAVAILABLE_FALLBACK;
  out.push(`首末班：${unavailableNote}`);
  const url = String(officialQueryUrl ?? '').trim();
  if (url && /^https?:\/\//iu.test(url)) {
    out.push(`官网查询：${url}`);
  }
}

function isTimetableDirection(direction) {
  return Boolean(
    direction &&
    typeof direction === 'object' &&
    (direction.destination ||
      direction.first ||
      direction.last ||
      direction.firstWorkday ||
      direction.firstRestday ||
      direction.firstSummer ||
      direction.firstWinter ||
      direction.lastWorkday ||
      direction.lastRestday ||
      direction.lastSummer ||
      direction.lastWinter),
  );
}

function formatTimetableDirection(direction, { includeLineName = false } = {}) {
  const parts = [];
  const lineName = includeLineName ? String(direction.lineName ?? '').trim() : '';
  if (lineName) {
    parts.push(lineName);
  }
  // 车站示例按「线路 往X 首班…」展示，同一线路的方向靠终点区分；线路查询才加“上行/下行”。
  if (!includeLineName) {
    if (direction.direction === 'up') {
      parts.push('上行');
    } else if (direction.direction === 'down') {
      parts.push('下行');
    }
  }
  const destination = String(direction.destination ?? '').trim();
  if (destination) {
    parts.push(`往${destination}`);
  }
  const serviceLabel = String(direction.serviceLabel ?? '').trim();
  if (serviceLabel) {
    parts.push(`（${serviceLabel}）`);
  }
  const head = parts.join(' ');
  const times = [formatFirstTime(direction), formatLastTime(direction)].filter(Boolean).join(' ');
  return [head, times].filter(Boolean).join(' ');
}

function formatFirstTime(direction) {
  const workday = normalizeTimetableTime(direction.firstWorkday);
  const restday = normalizeTimetableTime(direction.firstRestday);
  if (workday || restday) {
    const fallback = normalizeTimetableTime(direction.first) || '—';
    return `首班 工作日${workday || fallback} / 休息日${restday || fallback}`;
  }
  const first = normalizeTimetableTime(direction.first);
  return first ? `首班${first}` : '';
}

function formatLastTime(direction) {
  const summer = normalizeTimetableTime(direction.lastSummer);
  const winter = normalizeTimetableTime(direction.lastWinter);
  if (summer || winter) {
    const fallback = normalizeTimetableTime(direction.last) || '—';
    return `末班 夏季${summer || fallback} / 冬季${winter || fallback}`;
  }
  const workday = normalizeTimetableTime(direction.lastWorkday);
  const restday = normalizeTimetableTime(direction.lastRestday);
  if (workday || restday) {
    const fallback = normalizeTimetableTime(direction.last) || '—';
    return `末班 工作日${workday || fallback} / 休息日${restday || fallback}`;
  }
  const last = normalizeTimetableTime(direction.last);
  return last ? `末班${last}` : '';
}

function normalizeTimetableTime(value) {
  const text = String(value ?? '').trim();
  return /^\d{1,2}:\d{2}$/u.test(text) ? text : '';
}

/**
 * 直通/共线提示：只读 `line.throughServices` 的 kind/relatedLines/note/source，不按城市硬编码。
 * 没有白名单关系时保留原来的通用提示。
 */
function appendThroughServices(out, value) {
  const services = Array.isArray(value)
    ? value.filter((service) => service && typeof service === 'object')
    : [];
  if (services.length === 0) {
    out.push(GENERIC_THROUGH_NOTE);
    return;
  }
  out.push('直通/共线：');
  for (const service of services.slice(0, MAX_THROUGH_SERVICES)) {
    const kind = String(service.kind ?? '').trim();
    const kindLabel = THROUGH_SERVICE_LABELS[kind] ?? '直通/共线关系';
    const related = normalizeStringList(service.relatedLines);
    const effectiveFrom = String(service.effectiveFrom ?? '').trim();
    let line = `· ${kindLabel}：${related.length > 0 ? related.join('、') : (service.id ?? '相关线路')}`;
    if (effectiveFrom) {
      line += `（${effectiveFrom} 起）`;
    }
    const note = truncateText(service.note, 90);
    if (note) {
      line += `；${note.replace(/[。；]\s*$/u, '')}`;
    }
    const source = truncateText(service.source, 45);
    if (source) {
      line += `；来源：${source}`;
    }
    out.push(line);
  }
}

/** 顶层 notes（数据集说明/线路提示/车站提示）最多展示 3 条；与直通块重复的整段跳过。 */
function appendDataNotes(out, data, { throughServices } = {}) {
  const notes = Array.isArray(data?.notes) ? data.notes : [];
  const services = Array.isArray(throughServices) ? throughServices : [];
  const shown = new Set();
  for (const raw of notes) {
    if (typeof raw !== 'string' || !raw.trim()) {
      continue;
    }
    const text = raw.trim();
    if (isThroughServiceNoteText(text, services)) {
      continue;
    }
    const clipped = truncateText(sanitizeDataNote(text), DATA_NOTE_MAX_CHARS);
    if (!clipped || shown.has(clipped)) {
      continue;
    }
    shown.add(clipped);
    out.push(`备注：${clipped}`);
    if (shown.size >= MAX_DATA_NOTES) {
      break;
    }
  }
}

/** 数据源内部解析/读取报错对 QQ 用户没有意义，收成一句数据质量说明。 */
function sanitizeDataNote(text) {
  if (/(?:无法解析|解析失败|读取失败|偏移\s*\d|unexpected|json)/iu.test(text)) {
    return '数据源有部分字段解析失败，相关数据可能缺失，以官方信息为准。';
  }
  return text;
}

/** 顶层 notes 里的直通提示是 `${service.note}（来源：…）`，避免和直通块重复展示。 */
function isThroughServiceNoteText(text, services) {
  return services.some((service) => {
    const note = String(service?.note ?? '').trim();
    if (!note) {
      return false;
    }
    const prefix = note.slice(0, 34);
    return prefix.length >= 12 && text.includes(prefix);
  });
}

function truncateText(value, maxChars) {
  const text = String(value ?? '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!text) {
    return '';
  }
  return text.length > maxChars ? `${text.slice(0, Math.max(1, maxChars - 1))}…` : text;
}

/** 服务端 timetableNote 里可能带 internal 变量名，展示前清掉。 */
function sanitizeTimetableNote(text) {
  return String(text ?? '')
    .replace(/[（(]\s*officialQueryUrl\s*[）)]/giu, '')
    .replace(/officialQueryUrl/giu, '')
    .replace(/\s{2,}/gu, ' ')
    .trim();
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
          return { name: item.trim(), operator: '', color: '' };
        }
        return {
          name: String(item?.name ?? item?.lineName ?? '').trim(),
          operator: String(item?.operator ?? item?.operators ?? '').trim(),
          color: String(item?.color ?? '').trim(),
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
