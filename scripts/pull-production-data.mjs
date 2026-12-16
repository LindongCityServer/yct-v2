#!/usr/bin/env node
/**
 * 从生产端只读拉取地图与出行基础数据，生成本地可核对的快照。
 *
 * 覆盖范围：
 *   - 地图 POI：公开地图标记快照（静态标记 + 已发布公开 POI + 线路型 POI），
 *     以及后台已发布 POI 投稿原始记录；
 *   - POI 分类：公开分类接口 + 后台分类/图标覆盖配置；
 *   - 线路：已发布交通数据修订中的线路、站点、站点详情；
 *   - 线路内班次：线路上的首末班、发车时刻、发车规则、特殊班次与运营日期规则；
 *   - 班次：已发布统一班次修订中的服务与行程（客运大巴、航班等）。
 *
 * 安全边界：
 *   - 只发 GET 请求，不写生产端；
 *   - Token 从文件或环境变量读取，不写进任何快照、日志或摘要；
 *   - 快照默认写入 artifacts/（已在 .gitignore 中）。
 *
 * 用法：
 *   node scripts/pull-production-data.mjs                 # 走生产端后台接口拉全量
 *   node scripts/pull-production-data.mjs --public-only   # 不带 Token，只用公开接口
 *   node scripts/pull-production-data.mjs --only routes,schedules
 *   node scripts/pull-production-data.mjs --out artifacts/production-pull-manual
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const defaultProductionBase = process.env.YCT_PRODUCTION_ORIGIN ?? 'https://yct.shangxiaoguan.top';
const defaultTokenFile =
  process.env.YCT_PRODUCTION_ADMIN_TOKEN_FILE ?? '.tmp/secrets/production-admin-token.txt';
const allScopes = ['pois', 'categories', 'routes', 'schedules'];
const requestTimeoutMs = Number(process.env.YCT_PRODUCTION_PULL_TIMEOUT_MS) || 120_000;
const maxAttempts = 3;

class HttpError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

function parseArgs(argv) {
  const options = {
    productionBase: defaultProductionBase,
    tokenFile: defaultTokenFile,
    out: undefined,
    only: [...allScopes],
    publicOnly: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => argv[++index];
    switch (arg) {
      case '--production-base':
        options.productionBase = next() ?? options.productionBase;
        break;
      case '--token-file':
        options.tokenFile = next() ?? options.tokenFile;
        break;
      case '--out':
        options.out = next();
        break;
      case '--only': {
        const raw = next() ?? '';
        const scopes = raw
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);
        const unknown = scopes.filter((scope) => !allScopes.includes(scope));
        if (unknown.length > 0) {
          throw new Error(
            `--only 不支持的取值：${unknown.join(', ')}（可选 ${allScopes.join('/')}）`,
          );
        }
        options.only = scopes;
        break;
      }
      case '--public-only':
        options.publicOnly = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  if (options.only.length === 0) {
    throw new Error('--only 至少需要一个取值。');
  }
  return options;
}

function printUsage() {
  console.log(`从生产端只读拉取地图 POI、分类、线路、线路内班次与统一班次

用法：
  node scripts/pull-production-data.mjs [选项]

选项：
  --production-base <url>  生产端地址，默认 ${defaultProductionBase}
  --token-file <path>      远程管理 Token 文件，默认 ${defaultTokenFile}
  --out <dir>              输出目录，默认 artifacts/production-pull-<时间戳>
  --only <list>            只拉指定范围：pois,categories,routes,schedules（逗号分隔）
  --public-only            不使用 Token，只读公开接口
  --help                   显示本帮助

Token：
  - 优先读取环境变量 YCT_PRODUCTION_ADMIN_TOKEN；
  - 否则读取 --token-file，忽略空行与 # 开头的注释行，取第一行有效内容；
  - Token 格式为 yct_admin_<随机串>，或生产端 .env 里的全局引导 Token。`);
}

function formatStamp(date) {
  const pad = (value, length = 2) => String(value).padStart(length, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
  ].join('');
}

function normalizeTokenLine(line) {
  let value = line.trim();
  if (!value || value.startsWith('#')) {
    return '';
  }
  if (/^authorization\s*:/iu.test(value)) {
    value = value.replace(/^authorization\s*:/iu, '').trim();
  }
  if (/^bearer\s+/iu.test(value)) {
    value = value.replace(/^bearer\s+/iu, '').trim();
  }
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }
  if (/[=:]/u.test(value) && /token/iu.test(value.slice(0, value.search(/[=:]/u)))) {
    value = value.slice(value.search(/[=:]/u) + 1).trim();
  }
  return value;
}

async function loadToken(tokenFile) {
  const fromEnv = process.env.YCT_PRODUCTION_ADMIN_TOKEN?.trim();
  if (fromEnv) {
    return { token: fromEnv, source: 'env:YCT_PRODUCTION_ADMIN_TOKEN' };
  }
  const resolved = path.resolve(tokenFile);
  let content;
  try {
    content = await readFile(resolved, 'utf8');
  } catch {
    throw new Error(
      `找不到 Token 文件：${resolved}\n` +
        `请把远程管理 Token 粘贴到该文件，或设置环境变量 YCT_PRODUCTION_ADMIN_TOKEN。`,
    );
  }
  const token = content
    .split(/\r?\n/u)
    .map(normalizeTokenLine)
    .find((line) => line.length > 0);
  if (!token) {
    throw new Error(
      `Token 文件还是空的：${resolved}\n` +
        `请把远程管理 Token 粘贴进去（只保留一行，不要带 Bearer 前缀也可以）。`,
    );
  }
  if (token.length < 16) {
    throw new Error(`Token 长度只有 ${token.length} 位，看起来不像有效的远程管理 Token。`);
  }
  if (/\s/u.test(token)) {
    throw new Error('Token 中含空白字符，请检查是否粘贴了多余内容。');
  }
  return { token, source: `file:${path.relative(process.cwd(), resolved)}` };
}

function joinUrl(base, requestPath) {
  return `${base.replace(/\/+$/u, '')}${requestPath}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url, token) {
  const headers = { accept: 'application/json' };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const startedAt = Date.now();
    try {
      const response = await fetch(url, {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      const text = await response.text();
      const durationMs = Date.now() - startedAt;
      if (!response.ok) {
        const detail = describeErrorBody(text);
        if ((response.status >= 500 || response.status === 429) && attempt < maxAttempts) {
          lastError = new HttpError(
            `HTTP ${response.status}${detail ? `：${detail}` : ''}`,
            response.status,
          );
          await sleep(attempt * 1_500);
          continue;
        }
        throw new HttpError(
          `HTTP ${response.status}${detail ? `：${detail}` : ''}（${url}）`,
          response.status,
        );
      }
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`响应不是 JSON（HTTP ${response.status}，${text.length} 字符）：${url}`);
      }
      return { json, status: response.status, bytes: Buffer.byteLength(text), durationMs };
    } catch (error) {
      if (error instanceof HttpError) {
        throw error;
      }
      lastError = error;
      if (attempt < maxAttempts) {
        await sleep(attempt * 1_500);
        continue;
      }
    }
  }
  throw new Error(
    `请求失败：${url}（${lastError instanceof Error ? lastError.message : String(lastError)}）`,
  );
}

function describeErrorBody(text) {
  try {
    const body = JSON.parse(text);
    const message = body?.message ?? body?.error;
    if (typeof message === 'string' && message.trim()) {
      return message.trim().slice(0, 200);
    }
  } catch {
    // 非 JSON 错误页，退回纯文本
  }
  return text.trim().replace(/\s+/gu, ' ').slice(0, 200);
}

async function writeJson(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function pickPublishedRevision(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return undefined;
  }
  return items
    .filter((item) => item?.status === 'published')
    .sort((left, right) =>
      String(right.publishedAt ?? right.importedAt ?? '').localeCompare(
        String(left.publishedAt ?? left.importedAt ?? ''),
      ),
    )[0];
}

function summarizeRevisions(items) {
  if (!Array.isArray(items)) {
    return [];
  }
  return items.map((item) => ({
    revisionId: item?.revisionId,
    status: item?.status,
    importedAt: item?.importedAt,
    publishedAt: item?.publishedAt ?? undefined,
  }));
}

function countBy(items, keyOf) {
  const counts = {};
  for (const item of items) {
    const key = keyOf(item) ?? 'unknown';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function sortCounts(counts) {
  return Object.fromEntries(
    Object.entries(counts).sort(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
    ),
  );
}

function extractLineTimetable(line) {
  const timetable = {
    lineId: line.lineSourceId ?? line.id ?? line.sourceId,
    lineName: line.name,
    mode: line.mode,
    operationStatus: line.operationStatus,
  };
  if (line.firstLastBus) {
    timetable.firstLastBus = line.firstLastBus;
  }
  if (Array.isArray(line.departureTimes) && line.departureTimes.length > 0) {
    timetable.departureTimes = line.departureTimes;
  }
  if (line.departureTimesByDirection) {
    timetable.departureTimesByDirection = line.departureTimesByDirection;
  }
  if (line.departureRules) {
    timetable.departureRules = line.departureRules;
  }
  if (line.departureRulesByDirection) {
    timetable.departureRulesByDirection = line.departureRulesByDirection;
  }
  if (line.specialTripsByDirection) {
    timetable.specialTripsByDirection = line.specialTripsByDirection;
  }
  if (line.tripLabelsByDirection) {
    timetable.tripLabelsByDirection = line.tripLabelsByDirection;
  }
  if (line.operatingDateRule) {
    timetable.operatingDateRule = line.operatingDateRule;
  }
  return timetable;
}

function countDepartureTimes(timetable) {
  const seen = new Set();
  const push = (values) => {
    for (const value of values ?? []) {
      if (typeof value === 'string' && value.trim()) {
        seen.add(value.trim());
      }
    }
  };
  push(timetable.departureTimes);
  for (const values of Object.values(timetable.departureTimesByDirection ?? {})) {
    push(values);
  }
  for (const values of Object.values(timetable.departureRulesByDirection ?? {})) {
    for (const rule of values ?? []) {
      const match = /^(\d{2}:\d{2})\s*\+\s*(\d{2}:\d{2})\s*\*\s*(\d+)$/u.exec(String(rule).trim());
      if (match) {
        seen.add(`${rule}#${match[3]}`);
      } else if (String(rule).trim()) {
        seen.add(String(rule).trim());
      }
    }
  }
  return seen.size;
}

function buildSummary({ scope, snapshots, normalized, warnings, tokenSource }) {
  const lines = normalized.lines ?? [];
  const stations = normalized.stations ?? [];
  const trips = normalized.trips ?? [];
  const markers = normalized.markers ?? [];
  const categories = normalized.categories ?? [];
  const timetables = normalized.lineTimetables ?? [];

  const linesByMode = sortCounts(countBy(lines, (line) => line.mode));
  const tripsByKind = sortCounts(countBy(trips, (trip) => trip.serviceKind));
  const markersByCategory = sortCounts(countBy(markers, (marker) => marker.categoryId));
  const linesWithDepartureTimes = timetables.filter((item) => countDepartureTimes(item) > 0).length;
  const totalDepartureTimes = timetables.reduce((sum, item) => sum + countDepartureTimes(item), 0);

  return {
    generatedAt: new Date().toISOString(),
    productionBase: snapshots.productionBase,
    tokenSource,
    scope,
    sources: snapshots.sources,
    warnings,
    counts: {
      markers: markers.length,
      publishedPois: (normalized.publishedPois ?? []).length,
      categories: categories.length,
      lines: lines.length,
      stations: stations.length,
      stationDetails: (normalized.stationDetails ?? []).length,
      trips: trips.length,
      services: (normalized.services ?? []).length,
      linesWithDepartureTimes,
      totalDepartureTimes,
    },
    breakdown: {
      linesByMode,
      tripsByKind,
      markersByCategory,
    },
    revisions: {
      routes: snapshots.routesRevision,
      schedules: snapshots.schedulesRevision,
      routesStatuses: snapshots.routesRevisionStatuses,
      schedulesStatuses: snapshots.schedulesRevisionStatuses,
    },
  };
}

function buildSummaryMarkdown(summary, publicCounts) {
  const lines = [];
  lines.push('# 生产端数据拉取摘要', '');
  lines.push(`- 拉取时间：${summary.generatedAt}`);
  lines.push(`- 生产端：${summary.productionBase}`);
  lines.push(`- Token 来源：${summary.tokenSource ?? '未使用（public-only）'}`);
  lines.push(`- 范围：${summary.scope.join(', ')}`);
  lines.push('', '## 数据量', '');
  lines.push('| 数据 | 数量 |', '| --- | --- |');
  lines.push(`| 地图标记（合并视图） | ${summary.counts.markers} |`);
  lines.push(`| 已发布公开 POI | ${summary.counts.publishedPois} |`);
  lines.push(`| POI 分类 | ${summary.counts.categories} |`);
  lines.push(`| 线路 | ${summary.counts.lines} |`);
  lines.push(`| 站点 | ${summary.counts.stations} |`);
  lines.push(`| 站点详情 | ${summary.counts.stationDetails} |`);
  lines.push(`| 班次行程 | ${summary.counts.trips} |`);
  lines.push(`| 班次服务 | ${summary.counts.services} |`);
  lines.push(`| 含发车时刻的线路 | ${summary.counts.linesWithDepartureTimes} |`);
  lines.push(`| 线路内班次时刻（去重） | ${summary.counts.totalDepartureTimes} |`);
  lines.push('', '### 线路按交通方式', '');
  for (const [mode, count] of Object.entries(summary.breakdown.linesByMode)) {
    lines.push(`- ${mode}：${count}`);
  }
  lines.push('', '### 班次按服务类型', '');
  for (const [kind, count] of Object.entries(summary.breakdown.tripsByKind)) {
    lines.push(`- ${kind}：${count}`);
  }
  lines.push('', '### 标记按分类', '');
  for (const [category, count] of Object.entries(summary.breakdown.markersByCategory).slice(
    0,
    30,
  )) {
    lines.push(`- ${category}：${count}`);
  }

  if (publicCounts) {
    lines.push('', '## 与公开接口核对', '');
    lines.push('| 项目 | 本次快照 | 公开接口 | 一致 |', '| --- | --- | --- | --- |');
    const rows = [
      ['线路', summary.counts.lines, publicCounts.lines],
      ['班次行程', summary.counts.trips, publicCounts.trips],
      ['地图标记', summary.counts.markers, publicCounts.markers],
      ['POI 分类', summary.counts.categories, publicCounts.categories],
    ];
    for (const [label, local, remote] of rows) {
      const same = local === remote ? '是' : '否';
      lines.push(`| ${label} | ${local} | ${remote} | ${same} |`);
    }
  }

  if (summary.revisions.routes || summary.revisions.schedules) {
    lines.push('', '## 修订版本', '');
    if (summary.revisions.routes) {
      lines.push(`- 线路修订：${summary.revisions.routes}`);
    }
    if (summary.revisions.schedules) {
      lines.push(`- 班次修订：${summary.revisions.schedules}`);
    }
  }

  if (summary.warnings.length > 0) {
    lines.push('', '## 警告', '');
    for (const warning of summary.warnings) {
      lines.push(`- ${warning}`);
    }
  }

  lines.push('', '## 文件', '');
  lines.push('- `raw/`：各接口原始响应，便于复核；');
  lines.push('- `data/poi/`：地图标记、已发布 POI、分类；');
  lines.push('- `data/routes/`：线路、站点、站点详情、线路内班次；');
  lines.push('- `data/schedules/`：服务、行程（含客运与航班）、服务公告；');
  lines.push('- `summary.json` / `summary.md`：本摘要。');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  const startedAt = new Date();
  const outDir = path.resolve(options.out ?? `artifacts/production-pull-${formatStamp(startedAt)}`);
  const rawDir = path.join(outDir, 'raw');
  const dataDir = path.join(outDir, 'data');
  await mkdir(rawDir, { recursive: true });

  const scope = new Set(options.only);
  const warnings = [];
  const sources = {};
  const requestLog = [];

  console.log(`生产端：${options.productionBase}`);
  console.log(`输出目录：${path.relative(process.cwd(), outDir)}`);
  console.log(`范围：${options.only.join(', ')}`);

  let token;
  let tokenSource;
  if (!options.publicOnly) {
    const loaded = await loadToken(options.tokenFile);
    token = loaded.token;
    tokenSource = loaded.source;
    console.log(`Token：已从 ${tokenSource} 读取（${token.length} 字符，不回显）`);
  } else {
    console.log('Token：未使用（public-only）');
  }

  if (token) {
    try {
      const probe = await fetchJson(
        joinUrl(options.productionBase, '/api/admin/remote/batch'),
        token,
      );
      await writeJson(path.join(rawDir, 'admin-remote-batch-catalog.json'), probe.json);
      requestLog.push({
        path: '/api/admin/remote/batch',
        status: probe.status,
        bytes: probe.bytes,
      });
      console.log(
        `Token 校验：OK（远程批量接口开放 ${probe.json?.resources?.length ?? '?'} 类资源）`,
      );
    } catch (error) {
      if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
        throw new Error(
          `Token 校验失败（HTTP ${error.status}）：${error.message}\n` +
            '请确认 Token 未过期、未被撤销，并且确实属于生产端管理员。',
        );
      }
      warnings.push(`远程批量接口目录不可用：${error.message}`);
      console.log(`Token 校验：跳过（${error.message}）`);
    }
  }

  const adminRequests = [
    { key: 'admin-poi-submissions', path: '/api/admin/map/poi-submissions', scope: 'pois' },
    { key: 'admin-poi-categories', path: '/api/admin/map/poi-categories', scope: 'categories' },
    { key: 'admin-transit-datasets', path: '/api/admin/transit/datasets', scope: 'routes' },
    {
      key: 'admin-transit-mode-profiles',
      path: '/api/admin/transit/mode-profiles',
      scope: 'routes',
    },
    {
      key: 'admin-travel-schedule-revisions',
      path: '/api/admin/travel/schedule-revisions',
      scope: 'schedules',
    },
    {
      key: 'admin-travel-service-profiles',
      path: '/api/admin/travel/service-profiles',
      scope: 'schedules',
    },
    { key: 'admin-map-spatial-profile', path: '/api/admin/map/spatial-profile', scope: 'pois' },
  ];
  const publicRequests = [
    { key: 'public-markers', path: '/api/map/markers', scope: 'pois' },
    { key: 'public-poi-categories', path: '/api/map/poi-categories', scope: 'categories' },
    { key: 'public-transit-overview', path: '/api/v1/public/transit/overview', scope: 'routes' },
    { key: 'public-travel-schedules', path: '/api/v1/public/travel/schedules', scope: 'schedules' },
  ];

  const raw = {};
  const adminAvailable = new Set();
  const adminFailed = new Map();

  for (const request of adminRequests) {
    if (!scope.has(request.scope) || !token) {
      continue;
    }
    const url = joinUrl(options.productionBase, request.path);
    try {
      const result = await fetchJson(url, token);
      raw[request.key] = result.json;
      adminAvailable.add(request.key);
      sources[request.key] = { path: request.path, status: result.status, bytes: result.bytes };
      requestLog.push({ path: request.path, status: result.status, bytes: result.bytes });
      console.log(`  已拉取 ${request.path}（${(result.bytes / 1024).toFixed(1)} KB）`);
      await writeJson(path.join(rawDir, `${request.key}.json`), result.json);
    } catch (error) {
      if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
        throw new Error(`${request.path} 鉴权失败（HTTP ${error.status}）：${error.message}`);
      }
      adminFailed.set(request.key, error);
      warnings.push(`${request.path} 拉取失败：${error.message}`);
      console.log(`  跳过 ${request.path}：${error.message}`);
    }
  }

  for (const request of publicRequests) {
    if (!scope.has(request.scope)) {
      continue;
    }
    const url = joinUrl(options.productionBase, request.path);
    try {
      const result = await fetchJson(url, undefined);
      raw[request.key] = result.json;
      sources[request.key] = { path: request.path, status: result.status, bytes: result.bytes };
      requestLog.push({ path: request.path, status: result.status, bytes: result.bytes });
      console.log(`  已拉取 ${request.path}（${(result.bytes / 1024).toFixed(1)} KB）`);
      await writeJson(path.join(rawDir, `${request.key}.json`), result.json);
    } catch (error) {
      warnings.push(`公开接口 ${request.path} 拉取失败：${error.message}`);
      console.log(`  跳过 ${request.path}：${error.message}`);
    }
  }

  // ---- 归一化 ----

  const normalized = {};
  const snapshots = {
    productionBase: options.productionBase,
    sources,
    routesRevision: undefined,
    schedulesRevision: undefined,
  };
  let publicCounts;

  if (scope.has('pois')) {
    const publicMarkers = raw['public-markers']?.snapshot?.markers ?? [];
    const adminItems = raw['admin-poi-submissions']?.items ?? [];
    const publishedPois = adminItems.filter((item) => item?.status === 'published');
    normalized.markers = publicMarkers;
    normalized.publishedPois = publishedPois;
    await writeJson(path.join(dataDir, 'poi', 'markers.json'), {
      fetchedAt: raw['public-markers']?.snapshot?.fetchedAt,
      generatedAt: new Date().toISOString(),
      count: publicMarkers.length,
      markers: publicMarkers,
    });
    if (adminItems.length > 0) {
      await writeJson(path.join(dataDir, 'poi', 'poi-submissions.json'), {
        generatedAt: new Date().toISOString(),
        count: adminItems.length,
        items: adminItems,
      });
    }
    if (publishedPois.length > 0) {
      await writeJson(path.join(dataDir, 'poi', 'published.json'), {
        generatedAt: new Date().toISOString(),
        count: publishedPois.length,
        items: publishedPois,
      });
    }
  }

  if (scope.has('categories')) {
    const adminCategories = raw['admin-poi-categories']?.items ?? [];
    const publicCategories = raw['public-poi-categories']?.items ?? [];
    const categories = adminCategories.length > 0 ? adminCategories : publicCategories;
    normalized.categories = categories;
    await writeJson(path.join(dataDir, 'poi', 'categories.json'), {
      generatedAt: new Date().toISOString(),
      source: adminCategories.length > 0 ? 'admin' : 'public',
      iconBaseUrl: raw['public-poi-categories']?.iconBaseUrl,
      count: categories.length,
      items: categories,
    });
  }

  if (scope.has('routes')) {
    const revisions = raw['admin-transit-datasets']?.items ?? [];
    snapshots.routesRevisionStatuses = summarizeRevisions(revisions);
    const published = pickPublishedRevision(revisions);
    let lines = [];
    let stations = [];
    let stationDetails = [];
    if (published) {
      lines = published.lines ?? [];
      stations = published.stations ?? [];
      stationDetails = published.stationDetails ?? [];
      snapshots.routesRevision = `${published.revisionId}（published）`;
    } else {
      const overview = raw['public-transit-overview']?.data;
      lines = overview?.lines ?? [];
      stationDetails = overview?.stationDetails ?? [];
      snapshots.routesRevision = 'public-transit-overview';
      if (revisions.length > 0) {
        warnings.push(
          `后台线路修订没有已发布版本（现有：${revisions
            .map((item) => `${item.revisionId}=${item.status}`)
            .join('、')}），线路以生产端公开实时数据为准。`,
        );
      }
    }
    const timetables = lines.map(extractLineTimetable);
    normalized.lines = lines;
    normalized.stations = stations;
    normalized.stationDetails = stationDetails;
    normalized.lineTimetables = timetables;
    await writeJson(path.join(dataDir, 'routes', 'lines.json'), {
      generatedAt: new Date().toISOString(),
      revision: snapshots.routesRevision,
      count: lines.length,
      items: lines,
    });
    if (stations.length > 0) {
      await writeJson(path.join(dataDir, 'routes', 'stations.json'), {
        generatedAt: new Date().toISOString(),
        count: stations.length,
        items: stations,
      });
    }
    if (stationDetails.length > 0) {
      await writeJson(path.join(dataDir, 'routes', 'station-details.json'), {
        generatedAt: new Date().toISOString(),
        count: stationDetails.length,
        items: stationDetails,
      });
    }
    const withTimetable = timetables.filter((item) => countDepartureTimes(item) > 0);
    await writeJson(path.join(dataDir, 'routes', 'line-timetables.json'), {
      generatedAt: new Date().toISOString(),
      revision: snapshots.routesRevision,
      count: timetables.length,
      linesWithDepartureTimes: withTimetable.length,
      totalDepartureTimes: timetables.reduce((sum, item) => sum + countDepartureTimes(item), 0),
      items: timetables,
    });
    if (raw['public-transit-overview']) {
      await writeJson(
        path.join(dataDir, 'routes', 'public-overview.json'),
        raw['public-transit-overview'],
      );
    }
  }

  if (scope.has('schedules')) {
    const revisions = raw['admin-travel-schedule-revisions']?.items ?? [];
    snapshots.schedulesRevisionStatuses = summarizeRevisions(revisions);
    const published = pickPublishedRevision(revisions);
    let services = [];
    let trips = [];
    let serviceNotices = [];
    if (published) {
      services = published.services ?? [];
      trips = published.trips ?? [];
      serviceNotices = published.serviceNotices ?? [];
      snapshots.schedulesRevision = `${published.revisionId}（published）`;
    } else {
      const publicSchedules = raw['public-travel-schedules']?.data;
      services = publicSchedules?.services ?? [];
      trips = publicSchedules?.trips ?? [];
      serviceNotices = publicSchedules?.serviceNotices ?? [];
      snapshots.schedulesRevision = 'public-travel-schedules';
      if (revisions.length > 0) {
        warnings.push(
          `后台班次修订没有已发布版本（现有：${revisions
            .map((item) => `${item.revisionId}=${item.status}`)
            .join('、')}），班次以生产端公开实时数据为准。`,
        );
      }
    }
    normalized.services = services;
    normalized.trips = trips;
    await writeJson(path.join(dataDir, 'schedules', 'services.json'), {
      generatedAt: new Date().toISOString(),
      revision: snapshots.schedulesRevision,
      count: services.length,
      items: services,
    });
    await writeJson(path.join(dataDir, 'schedules', 'trips.json'), {
      generatedAt: new Date().toISOString(),
      revision: snapshots.schedulesRevision,
      count: trips.length,
      items: trips,
    });
    for (const kind of ['coach', 'flight']) {
      const items = trips.filter((trip) => trip?.serviceKind === kind);
      if (items.length > 0) {
        await writeJson(path.join(dataDir, 'schedules', `${kind}-trips.json`), {
          generatedAt: new Date().toISOString(),
          revision: snapshots.schedulesRevision,
          serviceKind: kind,
          count: items.length,
          items,
        });
      }
    }
    if (serviceNotices.length > 0) {
      await writeJson(path.join(dataDir, 'schedules', 'service-notices.json'), {
        generatedAt: new Date().toISOString(),
        count: serviceNotices.length,
        items: serviceNotices,
      });
    }
    if (raw['public-travel-schedules']) {
      await writeJson(
        path.join(dataDir, 'schedules', 'public-schedules.json'),
        raw['public-travel-schedules'],
      );
    }
  }

  if (raw['public-transit-overview'] || raw['public-travel-schedules'] || raw['public-markers']) {
    publicCounts = {
      lines: raw['public-transit-overview']?.data?.lines?.length ?? 0,
      trips: raw['public-travel-schedules']?.data?.trips?.length ?? 0,
      markers: raw['public-markers']?.snapshot?.markers?.length ?? 0,
      categories: raw['public-poi-categories']?.items?.length ?? 0,
    };
  }

  const summary = buildSummary({
    scope: options.only,
    snapshots,
    normalized,
    warnings,
    tokenSource,
  });
  summary.requests = requestLog;
  summary.adminUnavailable = [...adminFailed.keys()];
  await writeJson(path.join(outDir, 'summary.json'), summary);
  await writeJson(path.join(outDir, 'meta.json'), {
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    productionBase: options.productionBase,
    scope: options.only,
    publicOnly: options.publicOnly,
    tokenSource,
    requests: requestLog,
    warnings,
  });
  await writeFile(
    path.join(outDir, 'summary.md'),
    buildSummaryMarkdown(summary, publicCounts),
    'utf8',
  );

  // ---- 控制台摘要 ----
  console.log('\n拉取完成');
  console.log(`  输出        ${path.relative(process.cwd(), outDir)}`);
  console.log(`  地图标记    ${summary.counts.markers}`);
  console.log(`  已发布 POI  ${summary.counts.publishedPois}`);
  console.log(`  分类        ${summary.counts.categories}`);
  console.log(
    `  线路        ${summary.counts.lines}（${Object.entries(summary.breakdown.linesByMode)
      .map(([mode, count]) => `${mode}=${count}`)
      .join(' ')}）`,
  );
  console.log(`  站点        ${summary.counts.stations}`);
  console.log(
    `  线路内班次  ${summary.counts.totalDepartureTimes} 个时刻，覆盖 ${summary.counts.linesWithDepartureTimes} 条线路`,
  );
  console.log(
    `  班次行程    ${summary.counts.trips}（${Object.entries(summary.breakdown.tripsByKind)
      .map(([kind, count]) => `${kind}=${count}`)
      .join(' ')}）`,
  );
  if (publicCounts) {
    console.log(
      `  公开核对    线路 ${publicCounts.lines} / 班次 ${publicCounts.trips} / 标记 ${publicCounts.markers} / 分类 ${publicCounts.categories}`,
    );
  }
  if (summary.warnings.length > 0) {
    console.log('\n警告：');
    for (const warning of summary.warnings) {
      console.log(`  - ${warning}`);
    }
  }
  console.log(`\n摘要：${path.relative(process.cwd(), path.join(outDir, 'summary.md'))}`);
}

main().catch((error) => {
  console.error(`\n拉取失败：${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
