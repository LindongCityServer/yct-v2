/**
 * 铁路查询：车站档案、电报码、同城车站、车次字头、车次时刻（含交路车底）、车组。
 *
 * 数据来源：
 * - 本地快照：data/railway-stations.json（12306 站名表 + rail.re 补丁）、data/railway-prefixes.json；
 * - RailGo：V2 车次主数据 / 正晚点 / EMU query、car query（P1 主源）；
 * - 12306 微信小程序：非当日车次的时刻备用；
 * - rail.re：交路 / 车组备用。
 *
 * 所有外部请求都带超时、缓存、单飞、熔断和限流；任何失败只降级成文案，不向上抛异常。
 */

import { readFileSync } from 'node:fs';

export const railwayCommands = [
  'railwayguide',
  'station',
  'randomstation',
  'telecode',
  'citystations',
  'trainprefix',
  'train',
  'bigscreen',
  'emu',
];

export const railwayHelpLine =
  '铁路：发送「铁路介绍」查看用法；车站 北京南、随机车站、车次 G1、大屏 上海虹桥、车组 CR400BF-A-5057、电报码 VNP、同城 北京、字头 V（加不加 / 都可以）';

const MAX_REPLY_LENGTH = 700;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const SNAPSHOT_RETRY_MS = 60_000;
const BREAKER_THRESHOLD = 3;
const BREAKER_OPEN_MS = 300_000;
const RATE_WINDOW_MS = 60_000;
const NETWORK_PAGE_SIZE = 10;
const BOARD_PAGE_SIZE = 10;
const BOARD_DATE_MAX_OFFSET = 2;
const BOARD_USAGE =
  '用法：/大屏 上海虹桥 [出发|到达|全部] [今天|明天|后天] [#2]，例如 /大屏 北京南 到达；「全部」合并到发，可再加「出发」或「到达」只看单向';
const BOARD_FAILURE_REPLY = '车站大屏暂时不可用（12306 大屏接口没有响应），稍后再试。';
const RANDOMSTATION_NO_MATCH = '没找到符合条件的车站，试试 /随机车站 或 /随机车站 沈阳';
const BOARD_NO_ROWS_REPLY = '大屏里暂时没有符合条件的车次。';
const TRAIN_DATE_MIN_OFFSET = -1;
const TRAIN_DATE_MAX_OFFSET = 14;
const UPSTREAM_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';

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

const STATION_SNAPSHOT_URL = new URL('../data/railway-stations.json', import.meta.url);
const PREFIX_SNAPSHOT_URL = new URL('../data/railway-prefixes.json', import.meta.url);

const STATION_MISSING_REPLY =
  '车站数据还没有生成，请管理员先运行 scripts/sync-railway-stations.mjs';
const STATION_USAGE = '发送 /车站 北京南、/车站 VNP 或 /车站 bjn';
const TELECODE_USAGE = '发送 /电报码 VNP 或 /电报码 北京南';
const CITYSTATIONS_USAGE = '发送 /同城 北京 一次列出该城市全部同城车站，不再分页';
const TRAIN_USAGE = '用法：/车次 G1，可加日期（明天、后天、2026-12-05、+2）或页码（#2）';
const EMU_USAGE = '用法：/车组 CR400BF-A-5057（加 #2 查看下一页）';
const PREFIX_USAGE = '用法：/字头 V 查看字头规则，/字头 G1 解读车次号';
const PREFIX_UNKNOWN_REPLY =
  '这个字头还没有收录，可能已改名（2026-11-25 后 T→N、K→V），以 12306 为准';
const TRAIN_NOT_FOUND_REPLY =
  '没查到 {code} 在 {date} 的运行数据：可能是车次号不对、当日不开行，或车次已改名（2026-11-25 后 T→N、K→V）。';
const TRAIN_FAILURE_REPLY =
  '车次数据暂时取不到（RailGo / 12306 都没有响应），稍后再试；车站信息仍可用 /车站 查询。';
const TRAIN_DATE_RANGE_REPLY = '12306 预售期约 15 天，只能查今天到 14 天后的车次';
const EMU_FAILURE_REPLY = '车组数据暂时取不到（RailGo / rail.re 都没有响应），稍后再试。';

const commandAliases = {
  铁路: 'railwayguide',
  铁路查询: 'railwayguide',
  铁路介绍: 'railwayguide',
  铁路帮助: 'railwayguide',
  铁路指令: 'railwayguide',
  railwayguide: 'railwayguide',
  车站: 'station',
  随机车站: 'randomstation',
  随机站: 'randomstation',
  抽车站: 'randomstation',
  randomstation: 'randomstation',
  电报码: 'telecode',
  同城: 'citystations',
  车次号: 'trainprefix',
  字头: 'trainprefix',
  车次: 'train',
  大屏: 'bigscreen',
  车站大屏: 'bigscreen',
  电子屏: 'bigscreen',
  bigscreen: 'bigscreen',
  交路: 'train',
  车底: 'train',
  车组: 'emu',
};

const relativeDayWords = new Map([
  ['今天', 0],
  ['今日', 0],
  ['明天', 1],
  ['明日', 1],
  ['后天', 2],
]);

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

const fallbackPrefixEntries = [
  { prefix: 'G', kind: '高速动车组', note: '高铁/城际高速，编号 1–9999' },
  { prefix: 'D', kind: '动车组', note: '时速 160–250 km/h 的动车组' },
  { prefix: 'C', kind: '城际动车组', note: '城际线路，京津/沪宁等' },
  { prefix: 'S', kind: '市域列车', note: '市域/市郊铁路' },
  { prefix: 'X', kind: '高速动车组（2026 新增）', note: '2026 年 12 月下旬起启用，更高速度等级' },
  { prefix: 'Z', kind: '直达特快', note: '普速，2026-11-25 后保留 Z 字头' },
  { prefix: 'N', kind: '特快', note: '2026-11-25 起替代原 T 字头' },
  { prefix: 'V', kind: '快速', note: '2026-11-25 起替代原 K 字头及无字头普速' },
  { prefix: 'Y', kind: '旅游列车', note: '普速旅游专列' },
  { prefix: 'B', kind: '货运班列', note: '货运，不办理客运' },
  { prefix: 'K', kind: '快速（旧字头）', note: '2026-11-25 前使用，现已并入 V' },
  { prefix: 'T', kind: '特快（旧字头）', note: '2026-11-25 前使用，现已并入 N' },
  { prefix: 'L', kind: '临时旅客列车', note: '节假日加开，历史常见' },
];

const fallbackPrefixNotes = [
  '2026-11-25 0 时起普速旅客列车启用新字头：原 T→N，原 K 及无字头数字→V，Z 保留；普速旅游 Y；货运班列 B。',
  '动车组车次暂时不变，计划 2026 年 12 月下旬变更（新增 X 等字头）。',
  '车次号规则以中国铁路 12306 公告为准。',
];

const fallbackPrefixBook = {
  prefixes: fallbackPrefixEntries
    .slice()
    .sort((left, right) => left.prefix.localeCompare(right.prefix, 'en')),
  notes: fallbackPrefixNotes.slice(),
};

// 本地快照：进程内缓存，缺失时 60 秒后可重试（sync 脚本可能在机器人运行期间生成文件）。
const stationStore = { index: null, retryAt: 0, warned: false };
const prefixStore = { book: null, retryAt: 0, warned: false, fallback: false };

// 网络请求缓存 / 单飞 / 熔断 / 限流，全部模块内自实现。
const requestCache = new Map();
const inflightRequests = new Map();
const breakerStates = new Map();
const rateBuckets = new Map();
// 车站封面图 / 简介缓存（独立于 JSON 请求缓存，因为要存 data URI）。
const stationMediaCache = new Map();
const stationMediaInflight = new Map();
const cityMediaCache = new Map();
const cityMediaInflight = new Map();

/** 铁路指令统一入口：始终返回 { handled: true, reply, card? }，不抛异常。 */
export async function handleRailwayCommand({
  text,
  args,
  command,
  config,
  context,
  fetchImpl = fetch,
  logger,
  now = Date.now,
  random = Math.random,
} = {}) {
  try {
    const rail = resolveRailConfig(config);
    if (!rail.enabled) {
      return { handled: true, reply: '铁路功能还没有开启。' };
    }
    const ctx = {
      rail,
      clock: resolveClock(now),
      fetchImpl,
      logger,
      context: context && typeof context === 'object' ? context : {},
      random: typeof random === 'function' ? random : Math.random,
      rawArgs:
        typeof args === 'string'
          ? args
          : extractArgsFromText(text) || (args == null ? '' : String(args)),
    };
    const commandId = resolveCommandName(command, text);
    let result;
    switch (commandId) {
      case 'railwayguide':
        result = handleRailwayGuide(ctx);
        break;
      case 'station':
        result = await handleStation(ctx);
        break;
      case 'randomstation':
        result = await handleRandomStation(ctx);
        break;
      case 'telecode':
        result = await handleTelecode(ctx);
        break;
      case 'citystations':
        result = await handleCityStations(ctx);
        break;
      case 'trainprefix':
        result = handleTrainPrefix(ctx);
        break;
      case 'train':
        result = await handleTrain(ctx);
        break;
      case 'bigscreen':
        result = await handleBigScreen(ctx);
        break;
      case 'emu':
        result = await handleEmu(ctx);
        break;
      default:
        result = { reply: railwayHelpLine };
    }
    return finishReply(result);
  } catch (error) {
    logger?.warn?.('铁路指令执行失败：', error?.message ?? error);
    return { handled: true, reply: '铁路查询暂时出错了，稍后再试。' };
  }
}

/** 测试辅助：清空网络缓存、熔断、限流与本地快照缓存。 */
/**
 * 给铁路漫游等外部模块用的车次涂装：车型优先、有车组号时再套特殊涂装。
 * 返回卡片需要的 tile/band/glyph/icon 和晕染色。
 */
export function resolveTrainLiveryForCard({ carType = '', trainCode = '', unit = '' } = {}) {
  const base = resolveTrainLivery({ carType, trainCode });
  const livery = unit ? resolveUnitLivery(unit, base) : base;
  return {
    tile: livery.tile,
    band: livery.band,
    glyph: livery.glyph,
    icon: livery.icon,
    color: railCardTint(livery),
  };
}

/** 给铁路漫游等外部模块用的车站封面图（求闻百科，失败返回 null）。 */
export async function loadStationCoverForName({
  config,
  fetchImpl = fetch,
  logger,
  stationName,
} = {}) {
  const name = textValue(stationName);
  if (!name) {
    return null;
  }
  const rail = resolveRailConfig(config);
  if (!rail.stationMedia) {
    return null;
  }
  try {
    const media = await loadStationMedia({ rail, fetchImpl, logger, clock: Date.now }, { name });
    if (!media?.imageDataUri) {
      return null;
    }
    const updated = formatQiuwenDate(media.imageUpdatedAt);
    // 上车/换乘卡只显示车站封面，不需要「文 求闻百科」这一半署名。
    const imageCredit = textValue(media.credit)
      .split(' · ')
      .filter((part) => !part.startsWith('文 '))
      .join(' · ');
    return {
      imageDataUri: media.imageDataUri,
      credit: [imageCredit, updated ? `图片更新 ${updated}` : ''].filter(Boolean).join(' · '),
    };
  } catch {
    return null;
  }
}

export function clearRailwayCache() {
  requestCache.clear();
  inflightRequests.clear();
  breakerStates.clear();
  rateBuckets.clear();
  stationMediaCache.clear();
  stationMediaInflight.clear();
  cityMediaCache.clear();
  cityMediaInflight.clear();
  stationStore.index = null;
  stationStore.retryAt = 0;
  stationStore.warned = false;
  prefixStore.book = null;
  prefixStore.retryAt = 0;
  prefixStore.warned = false;
  prefixStore.fallback = false;
}

// ---------------------------------------------------------------------------
// 配置 / 参数 / 时间
// ---------------------------------------------------------------------------

function resolveRailConfig(config) {
  const rail =
    config && typeof config === 'object' && config.railway && typeof config.railway === 'object'
      ? config.railway
      : {};
  const cache = rail.cache && typeof rail.cache === 'object' ? rail.cache : {};
  return {
    enabled: rail.enabled !== false,
    providerPref: textValue(rail.provider) || 'auto',
    timeoutMs: clampNumber(rail.timeoutMs, 500, 30_000, 8_000),
    cacheTtl: {
      trainMs: clampNumber(cache.trainMs, 1_000, 86_400_000, 300_000),
      delayMs: clampNumber(cache.delayMs, 1_000, 86_400_000, 120_000),
      emuMs: clampNumber(cache.emuMs, 1_000, 86_400_000, 900_000),
      unitMs: clampNumber(cache.unitMs, 1_000, 86_400_000, 86_400_000),
      stationMediaMs: clampNumber(cache.stationMediaMs, 3_600_000, 2_592_000_000, 604_800_000),
      boardMs: clampNumber(cache.boardMs, 10_000, 3_600_000, 90_000),
    },
    maxStops: clampNumber(rail.maxStops, 1, 15, 12),
    ratePerMin: clampNumber(rail.ratePerGroupPerMin, 0, 100, 8),
    railgoBase: resolveBaseUrl(rail.railgoBase, 'https://rg-api.zenglingkun.cn'),
    railgoEmuBase: resolveBaseUrl(rail.railgoEmuBase, 'https://emu.railgo.zenglingkun.cn'),
    railreBase: resolveBaseUrl(rail.railreBase, 'https://api.rail.re'),
    rail12306Base: resolveBaseUrl(rail.rail12306MobileBase, 'https://mobile.12306.cn'),
    stationMedia: rail.stationMedia === true,
    qiuwenBase: resolveBaseUrl(rail.qiuwenBase, 'https://www.qiuwenbaike.cn'),
  };
}

function resolveClock(now) {
  if (typeof now === 'function') {
    return now;
  }
  if (Number.isFinite(now)) {
    const fixed = Number(now);
    return () => fixed;
  }
  return Date.now;
}

function clampNumber(value, min, max, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, numeric));
}

function resolveBaseUrl(value, fallback) {
  const raw = textValue(value).replace(/\/+$/u, '');
  return /^https?:\/\//u.test(raw) ? raw : fallback;
}

function resolveCommandName(command, text) {
  const id = textValue(command);
  if (railwayCommands.includes(id)) {
    return id;
  }
  const match = /^\s*\/\s*([^\s/]+)/u.exec(textValue(text));
  return commandAliases[match?.[1] ?? ''] ?? '';
}

function extractArgsFromText(text) {
  return textValue(text)
    .replace(/^\s*\/[^\s]+/u, '')
    .trim();
}

function normalizeArgs(value) {
  return toHalfWidth(value).trim();
}

function toHalfWidth(value) {
  return textValue(value)
    .replace(/[\uFF01-\uFF5E]/gu, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/gu, ' ');
}

function textValue(value) {
  return Array.isArray(value) ? textValue(value[0]) : String(value ?? '').trim();
}

function clipText(value, limit) {
  const chars = Array.from(textValue(value));
  if (chars.length <= limit) {
    return chars.join('');
  }
  return `${chars.slice(0, Math.max(0, limit - 1)).join('')}…`;
}

function clipReply(value) {
  return clipText(textValue(value) || ' ', MAX_REPLY_LENGTH);
}

function finishReply(result) {
  const reply = clipReply(result?.reply);
  if (result?.card && typeof result.card === 'object') {
    return { handled: true, reply, card: result.card };
  }
  return { handled: true, reply };
}

// 车型涂装色板：车身底色 tile + 裙边/腰带 band + 车头图标色 glyph + 图标名。
// 颜色按车迷常用涂装描述设定（25T 白皮、25K 蓝皮、25G 红皮、绿皮等），只取颜色值，不复制图片素材。
// 图标用 Material Symbols（Apache-2.0）：X/G/T 用 directions_railway_2，K/C/S/D 用 directions_railway，其余用 directions_subway。
const TRAIN_LIVERY_BY_MODEL = [
  {
    name: 'CR450AF',
    pattern: /^CR450AF/u,
    tile: '#cd0f1b',
    band: '#ff6118',
    glyph: '#ffffff',
    icon: 'directions_railway_2',
  },
  {
    name: 'CR450BF',
    pattern: /^CR450BF/u,
    tile: '#cd0f1b',
    band: '#000000',
    glyph: '#ffffff',
    icon: 'directions_railway_2',
  },
  {
    // 复兴号智能动车组「瑞龙智行」：银灰底、朱红飘带、金色标识。
    name: 'CR400AF-Z 瑞龙智行',
    pattern: /^CR400AF-?B?Z/u,
    tile: '#d6d9dc',
    band: '#d21f2e',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    // 复兴号智能动车组「龙凤呈祥」：银灰底、故宫红、祥龙黄；与普通 CR400BF 金凤凰区分。
    name: 'CR400BF-Z 龙凤呈祥',
    pattern: /^CR400BF-?B?Z/u,
    tile: '#d9dde0',
    band: '#b01c2e',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    name: 'CR400AF',
    pattern: /^CR400AF/u,
    tile: '#dbdee1',
    band: '#cd0f1b',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    name: 'CR400BF',
    pattern: /^CR400BF/u,
    tile: '#f4f4f4',
    band: '#ac710a',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    name: 'CR300AF',
    pattern: /^CR300AF/u,
    tile: '#d0e4fb',
    band: '#cd0f1b',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    name: 'CR300BF',
    pattern: /^CR300BF/u,
    tile: '#d0e4fb',
    band: '#ac710a',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    name: 'CRH380',
    pattern: /^CRH380/u,
    tile: '#dbe0e1',
    band: '#013e97',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    name: 'CRH3A / CJ6',
    pattern: /^(?:CRH3A|CJ6)/u,
    tile: '#f4f4f4',
    band: '#3db7f0',
    glyph: '#0530a8',
    icon: 'directions_railway',
  },
  {
    name: 'CRH1/2/3/5',
    pattern: /^CRH[1235]/u,
    tile: '#f4f4f4',
    band: '#013e97',
    glyph: '#000000',
    icon: 'directions_railway',
  },
  {
    // 中老铁路「澜沧号」：白底 + 老挝国旗红蓝带；车型号可能带 L 前缀（LCR200J3-B）。
    name: '澜沧号 LCR200J3-B',
    pattern: /^L?CR200J3-B/u,
    tile: '#f4f4f4',
    band: '#ce1126',
    glyph: '#002868',
    icon: 'directions_railway',
  },
  {
    name: 'CR220J',
    pattern: /^CR220J/u,
    tile: '#f4f4f4',
    band: '#000000',
    glyph: '#32c5c7',
    icon: 'directions_railway',
  },
  {
    // CR200J 1/2/3 型的 -C/-D 改进型：绿底 + 红裙 + 白车标。
    name: 'CR200J C/D 型',
    pattern: /^CR200J[0-9]?-[CD]/u,
    tile: '#08803e',
    band: '#cd0f1b',
    glyph: '#ffffff',
    icon: 'directions_railway',
  },
  {
    name: 'CR200J',
    pattern: /^CR200J/u,
    tile: '#12a719',
    band: '#000000',
    glyph: '#f5d000',
    icon: 'directions_railway',
  },
  {
    name: '25T 白皮',
    pattern: /^25T/u,
    tile: '#f4f4f4',
    band: '#db050f',
    glyph: '#092f67',
    icon: 'directions_subway',
  },
  {
    name: '25K 蓝皮',
    pattern: /^25K/u,
    tile: '#195cc1',
    band: '#db050f',
    glyph: '#ffffff',
    icon: 'directions_subway',
  },
  {
    name: '25G 红皮',
    pattern: /^25G/u,
    tile: '#f4f4f4',
    band: '#ec6941',
    glyph: '#bf1f06',
    icon: 'directions_subway',
  },
  {
    name: '绿皮',
    pattern: /^(?:22|25B|18|19)/u,
    tile: '#035e2c',
    band: '#91949b',
    glyph: '#f5d000',
    icon: 'directions_subway',
  },
];
const liveryByName = new Map(TRAIN_LIVERY_BY_MODEL.map((entry) => [entry.name, entry]));
const TRAIN_LIVERY_BY_PREFIX = {
  X: liveryByName.get('CR450AF'),
  G: liveryByName.get('CR400AF'),
  T: liveryByName.get('CRH380'),
  K: liveryByName.get('CRH1/2/3/5'),
  C: liveryByName.get('CRH3A / CJ6'),
  S: liveryByName.get('CRH3A / CJ6'),
  D: liveryByName.get('CR200J'),
  Z: liveryByName.get('25T 白皮'),
  N: liveryByName.get('25K 蓝皮'),
  V: liveryByName.get('25G 红皮'),
};
// 特殊涂装无法只靠车型字符串区分时，按车组号白名单覆盖（数据核对自 china-emu.cn 车型页与公开资料）。
// 目前只用于 /车组 卡片（有车组号）；/车次 卡片拿不到车组号，暂不区分。
const SPECIAL_LIVERY_BY_UNIT = {
  // 京张高铁冬奥「瑞雪迎春」：共 1 列；同型 CR400BF-C-5144/5145 仍是金凤凰。
  'CR400BF-C-5162': {
    name: '瑞雪迎春 冬奥',
    tile: '#f4f4f4',
    band: '#4fa8d8',
    glyph: '#1f6fa8',
    icon: 'directions_railway',
  },
  // 杭州亚运「润泽江南」：CR400BF-Z-0524，共 1 列，虹韵紫底 + 深紫裙 + 白车标。
  'CR400BF-Z-0524': {
    name: '虹韵紫 亚运',
    tile: '#7b4fa8',
    band: '#5e3a8c',
    glyph: '#ffffff',
    icon: 'directions_railway_2',
  },
};
// 港铁「动感号」：CRH380A-0251~0259（9 列），银色底 + 红头橙波浪。按车号段匹配。
const VIBRANT_EXPRESS_LIVERY = {
  name: '动感号',
  tile: '#d9dde0',
  band: '#e4572e',
  glyph: '#000000',
  icon: 'directions_railway_2',
};
const VIBRANT_EXPRESS_PATTERN = /^CRH380A-025[1-9]$/u;
const DEFAULT_TRAIN_LIVERY = {
  name: '雨城通',
  tile: '#f4f4f4',
  band: '#168f78',
  glyph: '#0e8384',
  icon: 'directions_subway',
};

function resolveTrainLivery({ carType = '', trainCode = '' } = {}) {
  const car = textValue(carType).toUpperCase();
  for (const entry of TRAIN_LIVERY_BY_MODEL) {
    if (entry.pattern.test(car)) {
      return entry;
    }
  }
  const prefix = /^[A-Z]/u.exec(textValue(trainCode).toUpperCase())?.[0] ?? '';
  return TRAIN_LIVERY_BY_PREFIX[prefix] ?? DEFAULT_TRAIN_LIVERY;
}

/** 卡片晕染/名次圆点用色：优先涂装色带，纯黑色带改用车身底色。 */
function railCardTint(livery) {
  return livery.band === '#000000' ? livery.tile : livery.band;
}

/** 有车组号时优先匹配特殊涂装白名单（冬奥 5162、亚运 0524、动感号车号段等）。 */
function resolveUnitLivery(unitId, fallback) {
  const unit = textValue(unitId).toUpperCase();
  if (SPECIAL_LIVERY_BY_UNIT[unit]) {
    return SPECIAL_LIVERY_BY_UNIT[unit];
  }
  if (VIBRANT_EXPRESS_PATTERN.test(unit)) {
    return VIBRANT_EXPRESS_LIVERY;
  }
  return fallback;
}

function railwayCard({
  icon,
  title,
  eyebrow,
  color = '#168F78',
  meta = [],
  description = [],
  rows = [],
  footer = '',
}) {
  const metaItems = (Array.isArray(meta) ? meta : [])
    .filter((item) => typeof item === 'string' && item)
    .map((item) => clipText(item, 32))
    .slice(0, 4);
  const descriptionItems = (Array.isArray(description) ? description : [description])
    .filter((item) => typeof item === 'string' && item)
    .map((item) => clipText(item, 180));
  const rowItems = (Array.isArray(rows) ? rows : [])
    .filter((row) => row && typeof row === 'object')
    .slice(0, 10)
    .map((row) => ({
      label: clipText(row.label || '—', 24),
      detail: clipText(row.detail ?? '', 40),
      value: clipText(row.value ?? '', 30),
    }));
  return {
    type: 'action',
    icon,
    title: clipText(title, 30),
    eyebrow: clipText(eyebrow, 40),
    color,
    meta: metaItems,
    description: descriptionItems,
    rows: rowItems,
    footer: clipText(footer, 80),
  };
}

function contextDateLabel(context, nowMs) {
  const value = textValue(context?.date);
  return /^\d{4}-\d{2}-\d{2}$/u.test(value) ? value : beijingDateKey(nowMs);
}

function beijingParts(nowMs) {
  const stamp = Number.isFinite(nowMs) ? nowMs : Date.now();
  const date = new Date(stamp + BEIJING_OFFSET_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
  };
}

function beijingDateKey(nowMs) {
  const { year, month, day } = beijingParts(nowMs);
  return formatDateKey(year, month, day);
}

function beijingClock(nowMs) {
  const { hour, minute } = beijingParts(nowMs);
  return `${pad2(hour)}:${pad2(minute)}`;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatDateKey(year, month, day) {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

function dateKeyToUtc(key) {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(textValue(key));
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = Date.UTC(year, month - 1, day);
  const date = new Date(utc);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return utc;
}

function addDaysToDateKey(key, delta) {
  const utc = dateKeyToUtc(key);
  if (utc === null) {
    return key;
  }
  const date = new Date(utc + delta * 86_400_000);
  return formatDateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function dayOffsetFromToday(dateKey, todayKey) {
  const target = dateKeyToUtc(dateKey);
  const today = dateKeyToUtc(todayKey);
  if (target === null || today === null) {
    return null;
  }
  return Math.round((target - today) / 86_400_000);
}

function parseDateToken(token, nowMs) {
  const value = textValue(token).replace(/\s+/gu, '');
  if (!value) {
    return null;
  }
  if (relativeDayWords.has(value)) {
    return addDaysToDateKey(beijingDateKey(nowMs), relativeDayWords.get(value));
  }
  const relative = /^([+-])(\d{1,2})$/u.exec(value);
  if (relative) {
    const amount = Number(relative[2]);
    return addDaysToDateKey(beijingDateKey(nowMs), relative[1] === '-' ? -amount : amount);
  }
  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(value);
  if (full) {
    const key = formatDateKey(Number(full[1]), Number(full[2]), Number(full[3]));
    return dateKeyToUtc(key) === null ? null : key;
  }
  const short = /^(\d{1,2})-(\d{1,2})$/u.exec(value);
  if (short) {
    const today = beijingParts(nowMs);
    let key = formatDateKey(today.year, Number(short[1]), Number(short[2]));
    if (dateKeyToUtc(key) === null) {
      return null;
    }
    const offset = dayOffsetFromToday(key, beijingDateKey(nowMs));
    if (offset !== null && offset < -180) {
      key = formatDateKey(today.year + 1, Number(short[1]), Number(short[2]));
    }
    return key;
  }
  return null;
}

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

function parseClockMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(textValue(value));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function formatDuration(totalMinutes, { compact = false } = {}) {
  const numeric = Math.round(Number(totalMinutes));
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return '';
  }
  const hours = Math.floor(numeric / 60);
  const minutes = numeric % 60;
  const space = compact ? '' : ' ';
  if (hours <= 0) {
    return `${minutes}${space}分`;
  }
  if (minutes === 0) {
    return `${hours}${space}小时`;
  }
  return `${hours}${space}小时${space}${minutes}${space}分`;
}

function formatClock(value) {
  const raw = textValue(value);
  if (!raw) {
    return '';
  }
  const colon = /^(\d{1,2}):(\d{2})$/u.exec(raw);
  if (colon) {
    return `${pad2(Number(colon[1]))}:${colon[2]}`;
  }
  const digits = raw.replace(/\D/gu, '');
  if (digits.length === 3) {
    return `${pad2(Number(digits.slice(0, 1)))}:${digits.slice(1)}`;
  }
  if (digits.length === 4 || digits.length === 6) {
    return `${digits.slice(0, 2)}:${digits.slice(2, 4)}`;
  }
  return '';
}

function nullableNumber(value) {
  const raw = textValue(value);
  if (!raw) {
    return null;
  }
  const numeric = Number(raw);
  return Number.isFinite(numeric) ? numeric : null;
}

// ---------------------------------------------------------------------------
// 本地快照：车站
// ---------------------------------------------------------------------------

function loadStationIndex(logger) {
  if (stationStore.index) {
    return stationStore.index;
  }
  const stamp = Date.now();
  if (stationStore.retryAt > stamp) {
    return null;
  }
  try {
    const raw = readFileSync(STATION_SNAPSHOT_URL, 'utf8');
    const index = buildStationIndex(JSON.parse(raw));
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

function buildStationIndex(payload) {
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

function normalizeStationQuery(query) {
  let value = toHalfWidth(query).replace(/\s+/gu, '').trim();
  if (value.length > 1 && value.endsWith('站')) {
    value = value.slice(0, -1);
  }
  return value;
}

/** 依次按站名 / 电报码 / 拼音 / 站名前缀 / 城市名解析。 */
function resolveStations(index, query, { limit = 5 } = {}) {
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

function uniqueStations(list) {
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

function formatStationCandidate(station) {
  return station.code ? `${station.name} ${station.code}` : station.name;
}

function buildStationPinyinLabel(station) {
  const full = station.pinyin;
  const short = station.short && station.short !== full ? station.short : '';
  if (full && short) {
    return `${full} / ${short}`;
  }
  return full || short;
}

function buildPinyinCardLine(station) {
  if (station.pinyin && station.short && station.short !== station.pinyin) {
    return `拼音 ${station.pinyin}（${station.short}）`;
  }
  if (station.pinyin) {
    return `拼音 ${station.pinyin}`;
  }
  if (station.short) {
    return `简码 ${station.short}`;
  }
  return '';
}

function buildStationDetailLines(index, station) {
  const lines = [];
  const summary = [
    station.code ? `电报码 ${station.code}` : '',
    buildStationPinyinLabel(station) ? `拼音 ${buildStationPinyinLabel(station)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  if (summary) {
    lines.push(summary);
  }
  const meta = [
    station.bureau,
    station.city,
    station.cityCode ? `城市码 ${station.cityCode}` : '',
    `TMIS ${station.tmis || '暂无'}`,
  ].filter(Boolean);
  if (meta.length > 0) {
    lines.push(meta.join(' · '));
  }
  const cityCount = station.city ? (index.byCity.get(station.city)?.length ?? 0) : 0;
  if (station.city && cityCount > 1) {
    lines.push(`同城 ${cityCount} 站，发送 /同城 ${station.city} 查看全部`);
  }
  if (index.version) {
    lines.push(`数据快照：${index.version}`);
  }
  return lines;
}

const QIUWEN_MEDIA_UPSTREAM = 'qiuwen-media';

async function requestQiuwenPage(ctx, title) {
  const payload = await fetchUpstreamJson({
    url: buildUpstreamUrl(`${ctx.rail.qiuwenBase}/api.php`, '', {
      action: 'query',
      titles: title,
      prop: 'extracts|pageimages|info|categories|pageprops',
      exintro: '1',
      explaintext: '1',
      piprop: 'thumbnail|name',
      pithumbsize: '640',
      inprop: 'url',
      ppprop: 'disambiguation',
      cllimit: 'max',
      redirects: '1',
      format: 'json',
      formatversion: '2',
    }),
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  if (payload?.error) {
    throw new Error(textValue(payload.error.info) || '求闻百科返回错误');
  }
  return payload;
}

/** 求闻百科搜索：精确条目缺失或撞到消歧义页时，用「站名 + 城市 + 铁路车站」找回真正的车站条目。 */
async function searchQiuwenStationTitle(ctx, station) {
  const base = textValue(station?.name).replace(/站$/u, '');
  if (!base) {
    return '';
  }
  const city = textValue(station?.city);
  const queries = [`${base}站 ${city} 铁路车站`.trim(), `${base}站 铁路车站`.trim()].filter(
    (query, index, list) => query && list.indexOf(query) === index,
  );
  for (const query of queries) {
    const payload = await fetchUpstreamJson({
      url: buildUpstreamUrl(`${ctx.rail.qiuwenBase}/api.php`, '', {
        action: 'query',
        list: 'search',
        srsearch: query,
        srlimit: '10',
        format: 'json',
        formatversion: '2',
      }),
      timeoutMs: ctx.rail.timeoutMs,
      fetchImpl: ctx.fetchImpl,
    });
    if (payload?.error) {
      throw new Error(textValue(payload.error.info) || '求闻百科搜索失败');
    }
    const results = Array.isArray(payload?.query?.search) ? payload.query.search : [];
    const titles = results.map((item) => textValue(item?.title)).filter(Boolean);
    const exact = titles.filter((title) => title === `${base}站`);
    const qualified = titles.filter(
      (title) =>
        title.startsWith(`${base}站（`) || title.startsWith(`${base}站(`) || title === `${base}站`,
    );
    const found = exact[0] || qualified.sort((left, right) => left.length - right.length)[0];
    if (found) {
      return found;
    }
  }
  return '';
}

function qiuwenPageIsDisambiguation(page) {
  if (page?.pageprops?.disambiguation !== undefined) {
    return true;
  }
  const categories = Array.isArray(page?.categories) ? page.categories : [];
  return categories.some((item) => textValue(item?.title).includes('消歧义'));
}

/** 只接受明确的车站条目：标题必须是「站名站」或带括号消歧义的同名站，且不能是线路/城市条目。 */
function qiuwenPageLooksLikeStation(page, stationName) {
  const base = textValue(stationName).replace(/站$/u, '');
  const title = textValue(page?.title);
  if (!base || !title) {
    return false;
  }
  if (title === `${base}站` || title.startsWith(`${base}站（`) || title.startsWith(`${base}站(`)) {
    return true;
  }
  const categories = Array.isArray(page?.categories) ? page.categories : [];
  const categoryText = categories.map((item) => textValue(item?.title)).join(' ');
  return title === base && categoryText.includes('铁路车站');
}

/** 城市封面：依次尝试城市名、XX 市 / 地区 / 自治州条目；失败返回 null。 */
async function fetchCityMedia(ctx, city) {
  const name = textValue(city);
  if (!name) {
    return null;
  }
  const titles = [...new Set([name, `${name}市`, `${name}地区`, `${name}自治州`])];
  for (const title of titles) {
    let payload;
    try {
      payload = await requestQiuwenPage(ctx, title);
    } catch (error) {
      recordBreakerFailure(QIUWEN_MEDIA_UPSTREAM, ctx.clock());
      ctx.logger?.warn?.(`城市封面获取失败（${title}）：`, error?.message ?? error);
      continue;
    }
    const page = payload?.query?.pages?.[0];
    if (!page || page.missing || qiuwenPageIsDisambiguation(page)) {
      continue;
    }
    const pageImage = textValue(page.pageimage);
    const thumbUrl = textValue(page.thumbnail?.source);
    if (!thumbUrl) {
      continue;
    }
    recordBreakerSuccess(QIUWEN_MEDIA_UPSTREAM);
    let artist = '';
    let license = '';
    let imageUpdatedAt = '';
    if (pageImage) {
      try {
        const meta = await requestQiuwenImageInfo(ctx, pageImage);
        artist = meta.artist;
        license = meta.license;
        imageUpdatedAt = meta.timestamp;
      } catch (error) {
        ctx.logger?.warn?.('城市封面授权信息获取失败：', error?.message ?? error);
      }
    }
    try {
      const image = await fetchUpstreamBytes({
        url: thumbUrl,
        timeoutMs: ctx.rail.timeoutMs,
        fetchImpl: ctx.fetchImpl,
      });
      return {
        imageDataUri: image.dataUri,
        credit: `图 ${artist || '求闻百科'}（${license || 'CC BY-SA 4.0'}）`,
        sourceUrl:
          textValue(page.fullurl) || `${ctx.rail.qiuwenBase}/wiki/${encodeURIComponent(title)}`,
        pageUpdatedAt: textValue(page.touched),
        imageUpdatedAt,
      };
    } catch (error) {
      ctx.logger?.warn?.('城市封面图片下载失败：', error?.message ?? error);
    }
  }
  return null;
}

/** 供同城车站卡调用：限时返回城市封面，慢或失败都不阻塞指令。 */
async function loadCityCoverFast(ctx, city) {
  if (!ctx.rail.stationMedia) {
    return null;
  }
  const key = textValue(city);
  if (!key) {
    return null;
  }
  const now = ctx.clock();
  const cached = cityMediaCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  const inflight = cityMediaInflight.get(key);
  if (inflight) {
    return inflight;
  }
  const task = (async () => {
    try {
      const value = await Promise.race([
        fetchCityMedia(ctx, key),
        new Promise((resolve) => {
          const timer = setTimeout(() => resolve(null), 2500);
          timer.unref?.();
        }),
      ]);
      if (value) {
        cityMediaCache.set(key, { expiresAt: now + ctx.rail.cacheTtl.stationMediaMs, value });
      }
      return value;
    } catch (error) {
      recordBreakerFailure(QIUWEN_MEDIA_UPSTREAM, ctx.clock());
      ctx.logger?.warn?.('城市封面加载失败：', error?.message ?? error);
      return null;
    } finally {
      cityMediaInflight.delete(key);
    }
  })();
  cityMediaInflight.set(key, task);
  return task;
}

async function requestQiuwenImageInfo(ctx, fileName) {
  const payload = await fetchUpstreamJson({
    url: buildUpstreamUrl(`${ctx.rail.qiuwenBase}/api.php`, '', {
      action: 'query',
      titles: `File:${fileName}`,
      prop: 'imageinfo',
      iiprop: 'extmetadata|timestamp',
      format: 'json',
      formatversion: '2',
    }),
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  const info = payload?.query?.pages?.[0]?.imageinfo?.[0];
  const meta = info?.extmetadata ?? {};
  const strip = (value) =>
    textValue(value)
      .replace(/<[^>]*>/gu, '')
      .replace(/\s+/gu, ' ')
      .trim();
  return {
    artist: clipText(strip(meta.Artist?.value ?? meta.Credit?.value), 40),
    license: clipText(strip(meta.LicenseShortName?.value ?? meta.UsageTerms?.value), 24),
    timestamp: textValue(info?.timestamp),
  };
}

/** 求闻百科时间戳转北京时间日期；页面 touched 和图片 timestamp 都用这个格式。 */
function formatQiuwenDate(value) {
  const stamp = Date.parse(textValue(value));
  if (!Number.isFinite(stamp)) {
    return '';
  }
  const date = new Date(stamp + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function buildMediaUpdatedText(media) {
  const parts = [];
  const pageDate = formatQiuwenDate(media?.pageUpdatedAt);
  const imageDate = formatQiuwenDate(media?.imageUpdatedAt);
  if (pageDate) {
    parts.push(`百科选段更新 ${pageDate}`);
  }
  if (imageDate) {
    parts.push(`图片更新 ${imageDate}`);
  }
  return parts.join(' · ');
}

function buildStationIntro(extract) {
  const plain = textValue(extract)
    .replace(/\[\d+\]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!plain) {
    return '';
  }
  const limit = 160;
  if (plain.length <= limit) {
    return plain;
  }
  const slice = plain.slice(0, limit);
  const sentenceEnd = Math.max(
    slice.lastIndexOf('。'),
    slice.lastIndexOf('；'),
    slice.lastIndexOf('！'),
    slice.lastIndexOf('？'),
  );
  if (sentenceEnd >= 60) {
    return slice.slice(0, sentenceEnd + 1);
  }
  return `${slice.replace(/[，、,；;：:]$/u, '')}…`;
}

async function fetchStationMedia(ctx, station) {
  const name = textValue(station?.name);
  if (!name) {
    return null;
  }
  const base = name.replace(/站$/u, '');
  let page = null;
  let pageTitle = '';
  const readPage = async (title) => {
    try {
      const payload = await requestQiuwenPage(ctx, title);
      const found = payload?.query?.pages?.[0];
      if (!found || found.missing || qiuwenPageIsDisambiguation(found)) {
        return null;
      }
      if (!qiuwenPageLooksLikeStation(found, name)) {
        return null;
      }
      return { page: found, title };
    } catch (error) {
      recordBreakerFailure(QIUWEN_MEDIA_UPSTREAM, ctx.clock());
      ctx.logger?.warn?.(`车站配图/简介获取失败（${title}）：`, error?.message ?? error);
      return null;
    }
  };
  // 先试精确条目：大成站（不存在）→ 大成（消歧义页，跳过），再走搜索找回「大成站（辽宁省）」。
  for (const title of [...new Set([`${base}站`, base])]) {
    const found = await readPage(title);
    if (found) {
      page = found.page;
      pageTitle = found.title;
      break;
    }
  }
  if (!page) {
    let searchTitle = '';
    try {
      searchTitle = await searchQiuwenStationTitle(ctx, station);
    } catch (error) {
      recordBreakerFailure(QIUWEN_MEDIA_UPSTREAM, ctx.clock());
      ctx.logger?.warn?.('车站条目搜索失败：', error?.message ?? error);
    }
    if (searchTitle) {
      const found = await readPage(searchTitle);
      if (found) {
        page = found.page;
        pageTitle = found.title;
      }
    }
  }
  if (!page) {
    return null;
  }
  recordBreakerSuccess(QIUWEN_MEDIA_UPSTREAM);
  const intro = buildStationIntro(page.extract);
  const pageImage = textValue(page.pageimage);
  const thumbUrl = textValue(page.thumbnail?.source);
  const sourceUrl =
    textValue(page.fullurl) ||
    `${ctx.rail.qiuwenBase}/wiki/${encodeURIComponent(pageTitle || name)}`;
  let imageDataUri = '';
  let artist = '';
  let license = '';
  let imageUpdatedAt = '';
  if (pageImage) {
    try {
      const meta = await requestQiuwenImageInfo(ctx, pageImage);
      artist = meta.artist;
      license = meta.license;
      imageUpdatedAt = meta.timestamp;
    } catch (error) {
      ctx.logger?.warn?.('车站封面图片授权信息获取失败：', error?.message ?? error);
    }
  }
  if (thumbUrl) {
    try {
      const image = await fetchUpstreamBytes({
        url: thumbUrl,
        timeoutMs: ctx.rail.timeoutMs,
        fetchImpl: ctx.fetchImpl,
      });
      imageDataUri = image.dataUri;
    } catch (error) {
      ctx.logger?.warn?.('车站封面图片下载失败：', error?.message ?? error);
    }
  }
  if (!intro && !imageDataUri) {
    return null;
  }
  const creditParts = [];
  if (imageDataUri) {
    creditParts.push(`图 ${artist || '求闻百科'}（${license || 'CC BY-SA 4.0'}）`);
  }
  if (intro) {
    creditParts.push('文 求闻百科（CC BY-SA 4.0）');
  }
  return {
    intro,
    imageDataUri,
    credit: creditParts.join(' · '),
    sourceUrl,
    pageUpdatedAt: textValue(page.touched),
    imageUpdatedAt,
  };
}

/** 车站封面图 + 简介：求闻百科 API（文字 CC BY-SA 4.0），失败时静默降级为纯色车站牌。 */
async function loadStationMedia(ctx, station) {
  if (!ctx.rail.stationMedia) {
    return null;
  }
  const name = textValue(station?.name);
  if (!name) {
    return null;
  }
  const now = ctx.clock();
  const cached = stationMediaCache.get(name);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  if (isBreakerOpen(QIUWEN_MEDIA_UPSTREAM, now)) {
    return null;
  }
  const inflight = stationMediaInflight.get(name);
  if (inflight) {
    return inflight;
  }
  const task = (async () => {
    try {
      const value = await fetchStationMedia(ctx, station);
      if (value) {
        stationMediaCache.set(name, { expiresAt: now + ctx.rail.cacheTtl.stationMediaMs, value });
        if (stationMediaCache.size > 500) {
          const oldest = stationMediaCache.keys().next().value;
          stationMediaCache.delete(oldest);
        }
      }
      return value;
    } catch (error) {
      recordBreakerFailure(QIUWEN_MEDIA_UPSTREAM, ctx.clock());
      ctx.logger?.warn?.('车站配图/简介加载失败：', error?.message ?? error);
      return null;
    } finally {
      stationMediaInflight.delete(name);
    }
  })();
  stationMediaInflight.set(name, task);
  return task;
}

function buildStationCard(ctx, index, station, { eyebrow, media }) {
  const cityCount = station.city ? (index.byCity.get(station.city)?.length ?? 0) : 0;
  return {
    type: 'station',
    name: station.name,
    eyebrow: `${eyebrow} · ${contextDateLabel(ctx.context, ctx.clock())}`,
    color: '#168F78',
    telecode: station.code,
    pinyin: station.pinyin,
    shortPinyin: station.short,
    bureau: station.bureau,
    city: station.city,
    cityCode: station.cityCode,
    tmis: station.tmis,
    sameCityName: cityCount > 1 ? station.city : '',
    sameCityCount: cityCount > 1 ? cityCount : 0,
    intro: media?.intro ?? '',
    imageDataUri: media?.imageDataUri ?? '',
    mediaCredit: media?.credit ?? '',
    mediaUpdated: buildMediaUpdatedText(media),
    mediaSourceUrl: media?.sourceUrl ?? '',
    footer: `12306 · rail.re · /大屏 ${station.name}`,
  };
}

async function buildStationReply(ctx, index, station, { eyebrow, header }) {
  const lines = [header, ...buildStationDetailLines(index, station)];
  const media = await loadStationMedia(ctx, station);
  if (media?.sourceUrl) {
    lines.push(`图/文：求闻百科 · ${media.credit} · ${media.sourceUrl}`);
    const updated = buildMediaUpdatedText(media);
    if (updated) {
      lines.push(updated);
    }
  }
  lines.push(`查实时到发大屏：/大屏 ${station.name}`);
  return {
    reply: lines.join('\n'),
    card: buildStationCard(ctx, index, station, { eyebrow, media }),
  };
}

function formatStationCandidates(list) {
  return [
    `找到 ${list.length} 个车站：`,
    ...list.slice(0, 5).map(formatStationCandidate),
    '发送 /车站 站名 查看详情',
  ].join('\n');
}

async function formatStationResolution(ctx, index, resolution, query, { eyebrow }) {
  if (resolution.list.length === 1) {
    const station = resolution.list[0];
    return buildStationReply(ctx, index, station, {
      eyebrow,
      header: `车站档案：${station.name}`,
    });
  }
  if (resolution.list.length > 1) {
    return { reply: formatStationCandidates(resolution.list) };
  }
  if (resolution.kind === 'city') {
    const cityStations = index.byCity.get(resolution.city) ?? [];
    if (cityStations.length > 0) {
      return {
        reply: [
          `「${resolution.city}」共有 ${cityStations.length} 个同城车站：`,
          ...cityStations.slice(0, 5).map(formatStationCandidate),
          `发送 /同城 ${resolution.city} 查看全部`,
        ].join('\n'),
      };
    }
  }
  return {
    reply: `没找到「${query}」这个车站，试试站名、电报码或拼音（如 /车站 北京南）`,
  };
}

// ---------------------------------------------------------------------------
// 本地快照：字头
// ---------------------------------------------------------------------------

function loadPrefixBook(logger) {
  if (prefixStore.book && !prefixStore.fallback) {
    return prefixStore.book;
  }
  const stamp = Date.now();
  if (prefixStore.book && prefixStore.retryAt > stamp) {
    return prefixStore.book;
  }
  try {
    const book = normalizePrefixBook(JSON.parse(readFileSync(PREFIX_SNAPSHOT_URL, 'utf8')));
    if (book.prefixes.length === 0) {
      throw new Error('字头表为空');
    }
    prefixStore.book = book;
    prefixStore.fallback = false;
    prefixStore.retryAt = 0;
    return book;
  } catch (error) {
    prefixStore.retryAt = stamp + SNAPSHOT_RETRY_MS;
    prefixStore.fallback = true;
    if (!prefixStore.warned) {
      prefixStore.warned = true;
      logger?.warn?.('铁路字头表读取失败，使用内置兜底：', error?.message ?? error);
    }
    prefixStore.book = {
      prefixes: fallbackPrefixBook.prefixes.map((item) => ({ ...item })),
      notes: fallbackPrefixBook.notes.slice(),
    };
    return prefixStore.book;
  }
}

function normalizePrefixBook(payload) {
  const seen = new Set();
  const prefixes = [];
  for (const item of Array.isArray(payload?.prefixes) ? payload.prefixes : []) {
    const prefix = textValue(item?.prefix).toUpperCase();
    if (!prefix || seen.has(prefix)) {
      continue;
    }
    seen.add(prefix);
    prefixes.push({
      prefix,
      kind: textValue(item?.kind),
      note: textValue(item?.note),
    });
  }
  prefixes.sort((left, right) => left.prefix.localeCompare(right.prefix, 'en'));
  const notes = (Array.isArray(payload?.notes) ? payload.notes : []).map(textValue).filter(Boolean);
  return { prefixes, notes };
}

// ---------------------------------------------------------------------------
// 本地命令：/车站 /电报码 /同城 /车次号
// ---------------------------------------------------------------------------

function handleRailwayGuide(ctx) {
  const index = loadStationIndex(ctx.logger);
  const snapshot = index?.version ? `车站快照 ${index.version}（${index.stations.length} 站）` : '';
  const lines = [
    '铁路查询：在群里 @我 发送，加不加 / 都可以。',
    '车站档案：车站 北京南 / 车站 VNP / 车站 bjn',
    '同城车站：同城 北京（一次列出全部同城站，不分页）',
    '电报码：电报码 VNP（反查站名）',
    '随机车站：随机车站 / 随机车站 沈阳',
    '车次时刻：车次 G1 [明天|后天|MM-DD]（含经停站、正晚点和近期车底）',
    '车站大屏：大屏 上海虹桥 [出发|到达|全部] [今天|明天|后天] [#2]',
    '车组：车组 CR400BF-A-5057；车次号：车次号 G1；字头：字头 V',
    snapshot,
    '数据：车站来自 12306 + rail.re 本地快照；车次/大屏来自 RailGo 与 12306；交路/车组 rail.re 兜底。均为非官方接口，可能延迟或缺失，实际以 12306 App 为准。',
  ].filter(Boolean);
  return {
    reply: clipReply(lines.join('\n')),
    card: {
      type: 'action',
      icon: 'train',
      title: '铁路查询使用说明',
      eyebrow: `铁路查询 · ${contextDateLabel(ctx.context, ctx.clock())}`,
      color: '#168F78',
      meta: [snapshot, '8 类查询入口', '默认开启'].filter(Boolean),
      description: [
        '车站档案、同城车站和电报码读本地快照，断网也能查；车次、大屏、车组和交路需要联网。',
        '群主或管理员可用 /模块 关 铁路查询 按群关闭；铁路漫游另需 /模块 开 铁路漫游。',
      ],
      rows: [
        { label: '车站 / 电报码', detail: '车站 北京南 · 电报码 VNP', value: '离线' },
        { label: '同城 / 随机车站', detail: '同城 北京 · 随机车站 沈阳', value: '离线' },
        { label: '车次', detail: '车次 G1 明天（含经停站与车底）', value: '联网' },
        { label: '车站大屏', detail: '大屏 上海虹桥 出发 / 到达 / 全部', value: '联网' },
        { label: '车组 / 字头', detail: '车组 CR400BF-A-5057 · 字头 V', value: '联网' },
      ],
      footer: `12306 · rail.re · ${index?.version || '本地快照'}`,
    },
  };
}

async function handleStation(ctx) {
  const index = loadStationIndex(ctx.logger);
  if (!index) {
    return { reply: STATION_MISSING_REPLY };
  }
  const query = normalizeStationQuery(ctx.rawArgs);
  if (!query) {
    return { reply: STATION_USAGE };
  }
  const resolution = resolveStations(index, query);
  return formatStationResolution(ctx, index, resolution, query, { eyebrow: '车站档案' });
}

/** 随机车站：可带城市/站名关键词过滤，例如 /随机车站 沈阳。 */
async function handleRandomStation(ctx) {
  const index = loadStationIndex(ctx.logger);
  if (!index) {
    return { reply: STATION_MISSING_REPLY };
  }
  const query = normalizeStationQuery(ctx.rawArgs);
  let pool = index.stations;
  if (query) {
    const resolution = resolveStations(index, query);
    if (resolution.list.length === 1) {
      pool = resolution.list;
    } else if (resolution.city) {
      pool = index.byCity.get(resolution.city) ?? [];
    } else {
      pool = index.stations.filter((station) => station.name.includes(query));
    }
  }
  pool = pool.filter((station) => station.name && station.code);
  if (pool.length === 0) {
    return { reply: RANDOMSTATION_NO_MATCH };
  }
  const random = typeof ctx.random === 'function' ? ctx.random : Math.random;
  const station = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
  const result = await buildStationReply(ctx, index, station, {
    eyebrow: '随机车站',
    header: `随机车站：${station.name}（${station.code}）`,
  });
  return {
    ...result,
    reply: [result.reply, '再抽一个：/随机车站；查实时到发：/大屏 ' + station.name].join('\n'),
  };
}

async function handleTelecode(ctx) {
  const index = loadStationIndex(ctx.logger);
  if (!index) {
    return { reply: STATION_MISSING_REPLY };
  }
  const query = normalizeStationQuery(ctx.rawArgs);
  if (!query) {
    return { reply: TELECODE_USAGE };
  }
  if (/^[A-Za-z]{3}$/u.test(query)) {
    const station = index.byCode.get(query.toUpperCase());
    if (station) {
      return buildStationReply(ctx, index, station, {
        eyebrow: '电报码反查',
        header: `车站档案：${station.name}`,
      });
    }
  }
  const resolution = resolveStations(index, query);
  if (resolution.list.length === 1) {
    const station = resolution.list[0];
    return {
      reply: `${station.name} → ${station.code || '—'}`,
      card: buildStationCard(ctx, index, station, { eyebrow: '电报码' }),
    };
  }
  if (resolution.list.length > 1) {
    return { reply: formatStationCandidates(resolution.list) };
  }
  if (/^[A-Za-z]{3}$/u.test(query)) {
    return { reply: `没找到 ${query.toUpperCase()} 对应的车站` };
  }
  return { reply: `没找到「${query}」这个车站` };
}

function parseCityStationsArgs(rawArgs) {
  const tokens = normalizeArgs(rawArgs).split(/\s+/u).filter(Boolean);
  let page = 1;
  const queryTokens = [];
  for (const token of tokens) {
    const hash = /^#(\d{1,3})$/u.exec(token);
    if (hash) {
      page = Math.max(1, Number(hash[1]));
      continue;
    }
    queryTokens.push(token);
  }
  if (queryTokens.length >= 2 && /^\d{1,3}$/u.test(queryTokens[1])) {
    page = Math.max(1, Number(queryTokens[1]));
    queryTokens.length = 1;
  }
  return { page, query: normalizeStationQuery(queryTokens.join('')) };
}

/** 同城列表里的站名统一带「站」字，已经是「XX站」的不重复追加。 */
function formatStationDisplayName(name) {
  const text = textValue(name);
  return text.endsWith('站') ? text : `${text}站`;
}

async function handleCityStations(ctx) {
  const index = loadStationIndex(ctx.logger);
  if (!index) {
    return { reply: STATION_MISSING_REPLY };
  }
  const parsed = parseCityStationsArgs(ctx.rawArgs);
  if (!parsed.query) {
    return { reply: CITYSTATIONS_USAGE };
  }
  const resolution = resolveStations(index, parsed.query);
  const city = resolution.city;
  if (!city) {
    return { reply: `没找到「${parsed.query}」这个车站或城市，试试 /车站 北京南` };
  }
  const list = index.byCity.get(city) ?? [];
  if (list.length === 0) {
    return { reply: `没找到「${city}」的同城车站` };
  }
  const names = list.map((station) => formatStationDisplayName(station.name));
  const cover = await loadCityCoverFast(ctx, city);
  const coverPageUpdated = formatQiuwenDate(cover?.pageUpdatedAt);
  const coverUpdated = formatQiuwenDate(cover?.imageUpdatedAt);
  const card = {
    type: 'station-list',
    city,
    title: `${city} 同城车站`,
    eyebrow: `同城车站 · ${contextDateLabel(ctx.context, ctx.clock())}`,
    color: '#168F78',
    count: list.length,
    imageDataUri: cover?.imageDataUri ?? '',
    imageCredit: [
      cover?.credit,
      coverPageUpdated ? `百科页更新 ${coverPageUpdated}` : '',
      coverUpdated ? `图片更新 ${coverUpdated}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    imageSourceUrl: cover?.sourceUrl ?? '',
    stations: list.map((station, index0) => ({
      name: names[index0],
      code: station.code || '',
    })),
    footer: `12306 · rail.re · ${index.version || '未知'}`,
  };
  // 文字回复保持单行「XX站、XX站……」，不再分页。
  return {
    reply: clipReply(`${city} 同城车站（${list.length}）：${names.join('、')}`),
    card,
  };
}

function handleTrainPrefix(ctx) {
  const book = loadPrefixBook(ctx.logger);
  const argsText = normalizeArgs(ctx.rawArgs);
  if (!argsText) {
    return buildPrefixOverview(ctx, book);
  }
  const arg = argsText.split(/\s+/u).filter(Boolean)[0] ?? '';
  const codeMatch = /^([A-Za-z]{1,2})(\d{1,4})$/u.exec(arg);
  if (codeMatch) {
    return buildTrainCodeExplain(ctx, book, arg.toUpperCase());
  }
  if (/^[A-Za-z]$/u.test(arg)) {
    return buildPrefixDetail(ctx, book, arg.toUpperCase());
  }
  if (/^[A-Za-z]{2}$/u.test(arg)) {
    return { reply: PREFIX_UNKNOWN_REPLY };
  }
  return { reply: PREFIX_USAGE };
}

function buildPrefixOverview(ctx, book) {
  const prefixes = book.prefixes.slice(0, 13);
  const lines = [`车次字头（${book.prefixes.length}）`];
  for (const item of prefixes) {
    lines.push(`${item.prefix} ${item.kind || '未分类'}`);
  }
  lines.push('发送 /字头 V 查看字头详情');
  const card = railwayCard({
    icon: 'translate',
    title: '车次字头',
    eyebrow: `字头规则 · ${contextDateLabel(ctx.context, ctx.clock())}`,
    color: '#168F78',
    meta: [`共 ${book.prefixes.length} 个`],
    description: book.notes.slice(0, 3),
    rows: prefixes.slice(0, 10).map((item) => ({
      label: `${item.prefix} ${item.kind || '未分类'}`,
      detail: clipText(item.note || '', 24),
      value: '',
    })),
    footer: '规则：中国铁路 12306 公告',
  });
  return { reply: lines.join('\n'), card };
}

function buildPrefixDetail(ctx, book, prefix) {
  const entry = book.prefixes.find((item) => item.prefix === prefix);
  if (!entry) {
    return { reply: PREFIX_UNKNOWN_REPLY };
  }
  const notes = book.notes.slice(0, 3);
  const lines = [
    `${entry.prefix} ${entry.kind || '字头'}`,
    entry.note,
    ...notes,
    `查询实时数据请发送 /车次 车次号（例如 /车次 G1）`,
  ].filter(Boolean);
  const card = railwayCard({
    icon: 'translate',
    title: `${entry.prefix} ${entry.kind || '字头'}`,
    eyebrow: `车次字头 · ${contextDateLabel(ctx.context, ctx.clock())}`,
    color: '#168F78',
    meta: [`字头 ${entry.prefix}`, entry.kind].filter(Boolean),
    description: [entry.note, ...notes].filter(Boolean),
    rows: [{ label: '查询方式', detail: '/车次 车次号', value: '例如 /车次 G1' }],
    footer: '规则：中国铁路 12306 公告',
  });
  return { reply: lines.join('\n'), card };
}

function buildTrainCodeExplain(ctx, book, trainCode) {
  const letters = /^[A-Z]+/u.exec(trainCode)?.[0] ?? '';
  const entry =
    book.prefixes.find((item) => item.prefix === letters) ??
    book.prefixes.find((item) => item.prefix === letters.slice(0, 2)) ??
    book.prefixes.find((item) => item.prefix === letters.slice(0, 1));
  if (!entry) {
    return { reply: `${PREFIX_UNKNOWN_REPLY}\n查询实时数据仍可发送 /车次 ${trainCode}` };
  }
  const lines = [
    `${trainCode} 属于 ${entry.prefix} 字头（${entry.kind || '未分类'}）`,
    entry.note,
    `查询实时数据请发送 /车次 ${trainCode}`,
  ].filter(Boolean);
  const card = railwayCard({
    icon: 'translate',
    title: `${trainCode} · ${entry.prefix} 字头`,
    eyebrow: `车次号解读 · ${contextDateLabel(ctx.context, ctx.clock())}`,
    color: '#168F78',
    meta: [`字头 ${entry.prefix}`, entry.kind].filter(Boolean),
    description: [entry.note].filter(Boolean),
    rows: [{ label: '实时查询', detail: trainCode, value: `/车次 ${trainCode}` }],
    footer: '规则：中国铁路 12306 公告',
  });
  return { reply: lines.join('\n'), card };
}

// ---------------------------------------------------------------------------
// 网络基础设施：缓存 / 单飞 / 熔断 / 限流
// ---------------------------------------------------------------------------

class UpstreamError extends Error {
  constructor(upstream, message) {
    super(message);
    this.name = 'UpstreamError';
    this.upstream = upstream;
  }
}

async function fetchUpstreamJson({ url, init, timeoutMs, fetchImpl }) {
  let response;
  try {
    response = await fetchImpl(url, {
      ...(init ?? {}),
      headers: {
        Accept: 'application/json',
        'User-Agent': UPSTREAM_USER_AGENT,
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`请求失败：${error?.message ?? '网络错误'}`);
  }
  if (!response) {
    throw new Error('上游没有返回响应');
  }
  if (typeof response.json !== 'function') {
    return response;
  }
  if (response.ok === false) {
    throw new Error(`上游返回 HTTP ${response.status ?? '错误'}`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error('上游返回了无法解析的数据');
  }
}

async function fetchUpstreamBytes({ url, timeoutMs, fetchImpl, maxBytes = 900_000 }) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: 'image/*', 'User-Agent': UPSTREAM_USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`图片请求失败：${error?.message ?? '网络错误'}`);
  }
  if (!response) {
    throw new Error('图片上游没有返回响应');
  }
  if (response.ok === false) {
    throw new Error(`图片上游返回 HTTP ${response.status ?? '错误'}`);
  }
  const contentType = String(response.headers?.get?.('content-type') ?? 'image/jpeg');
  if (!/^image\//u.test(contentType)) {
    throw new Error('图片上游返回的不是图片');
  }
  if (typeof response.arrayBuffer !== 'function') {
    throw new Error('图片上游响应不支持二进制读取');
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength === 0 || buffer.byteLength > maxBytes) {
    throw new Error('图片过大或为空');
  }
  return {
    dataUri: `data:${contentType.split(';')[0].trim()};base64,${buffer.toString('base64')}`,
    bytes: buffer.byteLength,
  };
}

function buildUpstreamUrl(base, path, params) {
  const url = new URL(`${base}${path}`);
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined || value === null || value === '') {
      continue;
    }
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function isBreakerOpen(upstream, nowMs) {
  const state = breakerStates.get(upstream);
  if (!state || !state.openedUntil) {
    return false;
  }
  if (state.openedUntil > nowMs) {
    return true;
  }
  breakerStates.delete(upstream);
  return false;
}

function recordBreakerSuccess(upstream) {
  breakerStates.delete(upstream);
}

function recordBreakerFailure(upstream, nowMs) {
  const state = breakerStates.get(upstream) ?? { failures: 0, openedUntil: 0 };
  state.failures += 1;
  if (state.failures >= BREAKER_THRESHOLD) {
    state.openedUntil = nowMs + BREAKER_OPEN_MS;
    state.failures = 0;
  }
  breakerStates.set(upstream, state);
}

async function cachedUpstream({ cacheKey, ttlMs, upstream, clock, load }) {
  const nowMs = clock();
  const cached = requestCache.get(cacheKey);
  if (cached && cached.expiresAt > nowMs) {
    return cached.value;
  }
  const pending = inflightRequests.get(cacheKey);
  if (pending) {
    return pending;
  }
  if (isBreakerOpen(upstream, nowMs)) {
    throw new UpstreamError(upstream, `${upstream} 暂时不可用`);
  }
  const promise = (async () => {
    try {
      const value = await load();
      if (value !== null && value !== undefined) {
        requestCache.set(cacheKey, { expiresAt: clock() + ttlMs, value });
        pruneRequestCache();
      }
      recordBreakerSuccess(upstream);
      return value;
    } catch (error) {
      recordBreakerFailure(upstream, clock());
      throw error instanceof UpstreamError
        ? error
        : new UpstreamError(upstream, error?.message ?? '请求失败');
    } finally {
      inflightRequests.delete(cacheKey);
    }
  })();
  inflightRequests.set(cacheKey, promise);
  return promise;
}

function pruneRequestCache() {
  if (requestCache.size <= 400) {
    return;
  }
  const stamp = Date.now();
  for (const [key, entry] of requestCache) {
    if (entry.expiresAt <= stamp) {
      requestCache.delete(key);
    }
  }
}

function takeRateLimit(ctx) {
  const { rail, clock, context } = ctx;
  if (!(rail.ratePerMin > 0)) {
    return { allowed: true };
  }
  const nowMs = clock();
  const bucketKey = String(context?.groupId ?? context?.userId ?? 'c2c');
  const windowStart = Math.floor(nowMs / RATE_WINDOW_MS) * RATE_WINDOW_MS;
  const bucket = rateBuckets.get(bucketKey);
  if (!bucket || bucket.windowStart !== windowStart) {
    rateBuckets.set(bucketKey, { windowStart, count: 1 });
    pruneRateBuckets(windowStart);
    return { allowed: true };
  }
  if (bucket.count >= rail.ratePerMin) {
    const waitSeconds = Math.max(
      1,
      Math.ceil((bucket.windowStart + RATE_WINDOW_MS - nowMs) / 1000),
    );
    return { allowed: false, reply: `铁路查询有点频繁，请 ${waitSeconds} 秒后再试` };
  }
  bucket.count += 1;
  return { allowed: true };
}

function pruneRateBuckets(windowStart) {
  if (rateBuckets.size <= 200) {
    return;
  }
  for (const [key, bucket] of rateBuckets) {
    if (bucket.windowStart < windowStart) {
      rateBuckets.delete(key);
    }
  }
}

// ---------------------------------------------------------------------------
// 上游请求封装
// ---------------------------------------------------------------------------

async function requestRailGoPayload(ctx, path, params) {
  const payload = await fetchUpstreamJson({
    url: buildUpstreamUrl(ctx.rail.railgoBase, path, params),
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  if (payload?.success === false) {
    throw new Error(textValue(payload?.msg) || 'RailGo 返回失败');
  }
  return payload;
}

async function requestRailGoEmuPayload(ctx, path, params) {
  const payload = await fetchUpstreamJson({
    url: buildUpstreamUrl(ctx.rail.railgoEmuBase, path, params),
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  if (payload?.success === false || payload?.error) {
    throw new Error(textValue(payload?.error) || textValue(payload?.msg) || 'RailGo EMU 返回失败');
  }
  return payload;
}

async function request12306Train(ctx, trainCode, dateKey) {
  const body = new URLSearchParams({
    trainCode,
    startDay: dateKey.replace(/-/gu, ''),
    startTime: '',
    endDay: '',
    endTime: '',
  });
  const payload = await fetchUpstreamJson({
    url: buildUpstreamUrl(
      ctx.rail.rail12306Base,
      '/wxxcx/wechat/main/travelServiceQrcodeTrainInfo',
    ),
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
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  if (payload?.status === false) {
    throw new Error(textValue(payload?.msg) || '12306 返回失败');
  }
  return payload;
}

/** 12306 车站大屏：按车站电报码 + 服务日期查当日到发班次。 */
async function request12306Board(ctx, stationCode, dateKey) {
  const body = new URLSearchParams({
    train_start_date: dateKey.replace(/-/gu, ''),
    train_station_code: stationCode,
  });
  const payload = await fetchUpstreamJson({
    url: buildUpstreamUrl(ctx.rail.rail12306Base, '/wxxcx/wechat/bigScreen/queryTrainByStation'),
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
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  if (payload?.status === false) {
    throw new Error(textValue(payload?.msg) || '12306 大屏返回失败');
  }
  return payload;
}

async function requestRailReRecords(ctx, kind, keyword) {
  return fetchUpstreamJson({
    url: `${ctx.rail.railreBase}/${kind}/${encodeURIComponent(keyword)}`,
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
}

async function loadRailGoTrain(ctx, { trainCode, dateKey, isToday }) {
  const payload = await cachedUpstream({
    cacheKey: `railgo:main:${trainCode}:${dateKey}`,
    ttlMs: ctx.rail.cacheTtl.trainMs,
    upstream: 'railgo',
    clock: ctx.clock,
    load: () =>
      requestRailGoPayload(ctx, '/api/v2/getTrainMain', {
        trainNum: trainCode,
        date: isToday ? '' : dateKey,
      }),
  });
  return normalizeRailGoTrain(payload, { trainCode, dateKey });
}

async function loadRailGoDelays(ctx, trainCode) {
  try {
    const payload = await cachedUpstream({
      cacheKey: `railgo:delay:${trainCode}`,
      ttlMs: ctx.rail.cacheTtl.delayMs,
      upstream: 'railgo',
      clock: ctx.clock,
      load: () =>
        requestRailGoPayload(ctx, '/api/v2/getTrainDelayAll', {
          trainNum: trainCode,
        }),
    });
    return normalizeDelayEntries(payload?.data);
  } catch (error) {
    ctx.logger?.warn?.('铁路正晚点获取失败：', error?.message ?? error);
    return null;
  }
}

async function load12306Train(ctx, { trainCode, dateKey }) {
  const payload = await cachedUpstream({
    cacheKey: `12306:train:${trainCode}:${dateKey}`,
    ttlMs: ctx.rail.cacheTtl.trainMs,
    upstream: '12306',
    clock: ctx.clock,
    load: () => request12306Train(ctx, trainCode, dateKey),
  });
  return normalize12306Train(payload, { trainCode, dateKey });
}

/** 大屏时间：支持 "16:03" 或 "1603" 或 "----"。 */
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

async function load12306Board(ctx, station, dateKey) {
  const payload = await cachedUpstream({
    cacheKey: `12306:board:${station.code}:${dateKey}`,
    ttlMs: ctx.rail.cacheTtl.boardMs,
    upstream: '12306',
    clock: ctx.clock,
    load: () => request12306Board(ctx, station.code, dateKey),
  });
  return normalizeBoardRows(payload);
}

/** 从大屏行里挑出发/到达事件；出发列表排除「终到本站」的到达行。 */
function buildBoardEntries(board, direction, stationName, afterClock = '') {
  const events = [];
  const push = (item, kind, time, otherStation) => {
    if (!time) {
      return;
    }
    if (afterClock && time < afterClock) {
      return;
    }
    const status = boardStatus(item, kind, time);
    events.push({
      time,
      trainCode: item.trainCode,
      carType: item.carType,
      platform: item.platform,
      kind,
      otherStation,
      startStation: item.startStation,
      endStation: item.endStation,
      status,
    });
  };
  if (direction === 'departure' || direction === 'all') {
    for (const item of board.departures) {
      // 终到本站的到达行 start_time 与 arrive_time 相同，不能算作出行。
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
      // 始发站就是本站的行不存在到达；12306 里始发行的到达时间通常是空。
      if (item.startStation === stationName && item.arrivalTime === item.departureTime) {
        continue;
      }
      push(item, 'arrival', item.arrivalTime, item.startStation);
    }
  }
  events.sort((left, right) => left.time.localeCompare(right.time, 'en'));
  return events;
}

/** 由大屏实际到发时间与图定时刻推导状态；大屏没有直接的状态字段。 */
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
  // 大屏实际时间偶有跨日/脏数据，偏差过大时宁可不显示状态。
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

/** 经停站摘要：首3个中间站 + 「等N站」。 */
function summarizeBoardStops(stops, startName, endName) {
  const names = (Array.isArray(stops) ? stops : [])
    .map((stop) => textValue(stop?.station))
    .filter(Boolean);
  if (names.length <= 2) {
    return '';
  }
  let from = startName ? names.indexOf(startName) : 0;
  let to = endName ? names.lastIndexOf(endName) : names.length - 1;
  if (from < 0) {
    from = 0;
  }
  if (to <= from) {
    to = names.length - 1;
  }
  const middle = names.slice(from + 1, to);
  if (middle.length === 0) {
    return '';
  }
  const shown = middle.slice(0, 3);
  return middle.length > 3 ? `${shown.join('、')} 等${middle.length}站` : shown.join('、');
}

async function loadBoardStopSummary(ctx, event, currentStation) {
  const payload = await cachedUpstream({
    cacheKey: `board:stops:${event.trainCode}`,
    ttlMs: 30 * 60 * 1000,
    upstream: 'railgo',
    clock: ctx.clock,
    load: () => requestRailGoPayload(ctx, '/api/v2/getTrainMain', { trainNum: event.trainCode }),
  });
  const timetable = Array.isArray(payload?.data?.timetable) ? payload.data.timetable : [];
  // 出发行只看本站之后到终到站；到达行只看始发站到本站之前，避免把已经过站或还没到的站列进来。
  const startName = event.kind === 'arrival' ? event.startStation : currentStation;
  const endName = event.kind === 'arrival' ? currentStation : event.endStation;
  return summarizeBoardStops(timetable, startName, endName);
}

async function mapWithLimit(items, limit, task) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await task(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

function parseBoardArgs(rawArgs, nowMs) {
  const tokens = normalizeArgs(rawArgs).split(/\s+/u).filter(Boolean);
  let direction = 'departure';
  let offset = null;
  let page = 1;
  const stationTokens = [];
  for (const token of tokens) {
    if (/^(?:出发|出站)$/u.test(token)) {
      direction = 'departure';
      continue;
    }
    if (/^(?:到达|到站|进站)$/u.test(token)) {
      direction = 'arrival';
      continue;
    }
    if (/^(?:全部|到发)$/u.test(token)) {
      direction = 'all';
      continue;
    }
    if (/^(?:今天|今日)$/u.test(token)) {
      offset = 0;
      continue;
    }
    if (/^(?:明天|明日)$/u.test(token)) {
      offset = 1;
      continue;
    }
    if (/^(?:后天)$/u.test(token)) {
      offset = 2;
      continue;
    }
    const hash = /^#(\d{1,2})$/u.exec(token);
    if (hash) {
      page = Math.max(1, Number(hash[1]));
      continue;
    }
    if (stationTokens.length > 0 && /^\d{1,2}$/u.test(token)) {
      page = Math.max(1, Number(token));
      continue;
    }
    stationTokens.push(token);
  }
  if (stationTokens.length === 0) {
    return { usage: true };
  }
  const dateKey =
    offset === null
      ? ''
      : beijingDateKey(nowMs + Math.max(0, Math.min(BOARD_DATE_MAX_OFFSET, offset)) * 86_400_000);
  return {
    direction,
    page,
    dateKey,
    query: normalizeStationQuery(stationTokens.join('')),
  };
}

function boardDirectionLabel(direction) {
  return direction === 'arrival' ? '到达' : direction === 'all' ? '到发' : '出发';
}

function boardEventText(event) {
  const other =
    event.kind === 'departure'
      ? event.otherStation
        ? `终到 ${event.otherStation}`
        : ''
      : event.otherStation
        ? `始发 ${event.otherStation}`
        : '';
  return [event.time, event.trainCode, other, event.carType].filter(Boolean).join(' ');
}

async function handleBigScreen(ctx) {
  const parsed = parseBoardArgs(ctx.rawArgs, ctx.clock());
  if (parsed.usage) {
    return { reply: BOARD_USAGE };
  }
  const index = loadStationIndex(ctx.logger);
  if (!index) {
    return { reply: STATION_MISSING_REPLY };
  }
  const resolution = resolveStations(index, parsed.query);
  if (resolution.list.length === 0) {
    return {
      reply: `没找到「${parsed.query}」这个车站，试试站名、电报码或拼音（如 /大屏 上海虹桥）`,
    };
  }
  if (resolution.list.length > 1) {
    return {
      reply: `${formatStationCandidates(resolution.list)}\n大屏需要先确定车站，发送 /大屏 完整站名`,
    };
  }
  const station = resolution.list[0];
  const limit = takeRateLimit(ctx);
  if (!limit.allowed) {
    return { reply: limit.reply };
  }
  const nowMs = ctx.clock();
  const todayKey = beijingDateKey(nowMs);
  let dateKey = parsed.dateKey || todayKey;
  let board;
  try {
    board = await load12306Board(ctx, station, dateKey);
  } catch (error) {
    ctx.logger?.warn?.('车站大屏获取失败：', error?.message ?? error);
    return { reply: BOARD_FAILURE_REPLY };
  }
  let afterClock = dateKey === todayKey ? beijingClock(nowMs) : '';
  let entries = buildBoardEntries(board, parsed.direction, station.name, afterClock);
  let fallbackTomorrow = false;
  if (entries.length === 0 && !parsed.dateKey) {
    // 今天没有后续车次时自动看明天。
    const tomorrowKey = beijingDateKey(nowMs + 86_400_000);
    try {
      board = await load12306Board(ctx, station, tomorrowKey);
      dateKey = tomorrowKey;
      afterClock = '';
      entries = buildBoardEntries(board, parsed.direction, station.name, '');
      fallbackTomorrow = entries.length > 0;
    } catch {
      // 明天失败就按今天无车处理。
    }
  }
  if (entries.length === 0) {
    return { reply: BOARD_NO_ROWS_REPLY };
  }
  const pageSize = BOARD_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  const page = Math.min(parsed.page, totalPages);
  const pageEntries = entries.slice((page - 1) * pageSize, page * pageSize);
  const directionLabel = boardDirectionLabel(parsed.direction);
  const dateLabel = fallbackTomorrow ? '明天' : dateKey === todayKey ? '今天' : dateKey;
  const header = `${station.name} ${directionLabel}大屏（${dateLabel} · ${beijingClock(nowMs)}，共 ${entries.length} 趟，第 ${page}/${totalPages} 页）`;
  // 只给当前页的行补经停站摘要（RailGo 时刻表，30 分钟缓存）；失败就留空。
  const stopSummaries = await mapWithLimit(pageEntries, 4, async (event) => {
    try {
      return await loadBoardStopSummary(ctx, event, station.name);
    } catch {
      return '';
    }
  });
  const lines = [header];
  for (const event of pageEntries) {
    lines.push(boardEventText(event));
  }
  if (page < totalPages) {
    lines.push(
      `发送 /大屏 ${station.name} ${boardDirectionLabel(parsed.direction)} #${page + 1} 看下一页`,
    );
  }
  if (parsed.direction === 'all') {
    lines.push(`可加「出发」或「到达」只看单向，例如 /大屏 ${station.name} 到达`);
  }
  lines.push(`查车站档案：/车站 ${station.name} · 查车次时刻：/车次 车次号`);
  const card = {
    type: 'station-board',
    station: station.name,
    direction: parsed.direction,
    dateLabel,
    clock: beijingClock(nowMs),
    page,
    totalPages,
    total: entries.length,
    entries: pageEntries.map((event, index) => ({
      time: event.time,
      code: event.trainCode,
      startStation: event.startStation,
      endStation: event.endStation,
      destination: event.otherStation,
      stops: stopSummaries[index] || '',
      status: event.status?.text ?? '',
      statusTone: event.status?.tone ?? 'unknown',
      carType: event.carType,
      kind: event.kind,
    })),
    footer: `数据：12306 车站大屏 · ${beijingClock(nowMs)} · /车站 站名 · /车次 G1`,
  };
  return { reply: lines.join('\n'), card };
}

async function loadRailGoEmuRecords(ctx, { keyword, cachePrefix, ttlMs }) {
  const payload = await cachedUpstream({
    cacheKey: `railgo-emu:${cachePrefix}:${keyword}`,
    ttlMs,
    upstream: 'railgo-emu',
    clock: ctx.clock,
    load: async () => {
      const response = await requestRailGoEmuPayload(ctx, '/api/query', { keyword });
      return Array.isArray(response?.data) ? response.data : [];
    },
  });
  return Array.isArray(payload) ? payload : [];
}

async function loadRailGoEmuCars(ctx, keyword) {
  const payload = await cachedUpstream({
    cacheKey: `railgo-emu:car:${keyword}`,
    ttlMs: ctx.rail.cacheTtl.unitMs,
    upstream: 'railgo-emu',
    clock: ctx.clock,
    load: async () => {
      const response = await requestRailGoEmuPayload(ctx, '/api/car/query', { keyword });
      return Array.isArray(response?.data) ? response.data : [];
    },
  });
  return Array.isArray(payload) ? payload : [];
}

async function loadRailReRecords(ctx, kind, keyword) {
  const cacheKey = `railre:${kind}:${keyword}`;
  const payload = await cachedUpstream({
    cacheKey,
    ttlMs: ctx.rail.cacheTtl.emuMs,
    upstream: 'railre',
    clock: ctx.clock,
    load: async () => {
      const response = await requestRailReRecords(ctx, kind, keyword);
      return Array.isArray(response) ? response : [];
    },
  });
  return Array.isArray(payload) ? payload : [];
}

// ---------------------------------------------------------------------------
// 车次数据归一化
// ---------------------------------------------------------------------------

function splitTrainNumbers(value) {
  const list = Array.isArray(value) ? value : [value];
  return list
    .flatMap((item) => textValue(item).split('/'))
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
}

/** 车次号归一化：去「次」、全角转半角、去空格并转大写。 */
function normalizeTrainCode(value) {
  const text = normalizeArgs(value).replace(/次/gu, '').replace(/\s+/gu, '');
  return /^[A-Z]{1,2}\d{1,4}$/u.test(text) ? text.toUpperCase() : '';
}

/** 从逐站车次号中按出现顺序收集不重复的车次号（直通/成对车次会有两个）。 */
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
      wicket: '',
      waitingRoom: '',
      trainCode: textValue(item?.trainCode).toUpperCase(),
    }))
    .filter((stop) => stop.station);
  if (stops.length === 0) {
    return null;
  }
  // 直通/成对车次（如 V546/V547）会在同一份运行图里出现两个车次号，标题要一起展示。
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
      wicket: textValue(item?.wicket),
      waitingRoom: textValue(item?.waitingRoom),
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

function resolveDelayStatus(status, code) {
  const text = `${textValue(status)}${textValue(code)}`;
  if (/早|EARLY/iu.test(text)) {
    return '早点';
  }
  if (/晚|LATE/iu.test(text)) {
    return '晚点';
  }
  if (/正点|准点|ONTIME|ON TIME/iu.test(text)) {
    return '正点';
  }
  return textValue(status);
}

function normalizeDelayEntries(list) {
  return (Array.isArray(list) ? list : [])
    .map((item) => ({
      station: textValue(item?.stationName),
      telecode: textValue(item?.stationTelecode).toUpperCase(),
      status: resolveDelayStatus(item?.delayStatus, item?.delayStatusCode),
      delayTime: nullableNumber(item?.delayTime) ?? 0,
    }))
    .filter((item) => item.station || item.telecode);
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

function findStopDelay(stop, delays) {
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

function delayLine(stop, delays) {
  const delay = findStopDelay(stop, delays);
  if (!delay || !(delay.delayTime > 0)) {
    return '';
  }
  if (delay.status === '早点') {
    return `早点 ${delay.delayTime} 分`;
  }
  if (delay.status === '晚点') {
    return `晚点 ${delay.delayTime} 分`;
  }
  return '';
}

function totalRunMinutes(model) {
  const stops = model?.stops;
  if (!Array.isArray(stops) || stops.length === 0) {
    return 0;
  }
  const last = stops[stops.length - 1];
  if (last?.runTime > 0) {
    return last.runTime;
  }
  const first = stops[0];
  const start = parseClockMinutes(first?.depart || first?.arrive);
  const end = parseClockMinutes(last?.arrive || last?.depart);
  if (start === null || end === null) {
    return 0;
  }
  let minutes = end - start;
  while (minutes < 0) {
    minutes += 1440;
  }
  return minutes;
}

function formatStopTimes(stop) {
  const arrive = stop?.arrive ?? '';
  const depart = stop?.depart ?? '';
  if (arrive && depart) {
    return arrive === depart ? arrive : `${arrive}/${depart}`;
  }
  if (arrive) {
    return `${arrive} 到`;
  }
  if (depart) {
    return `${depart} 开`;
  }
  return '';
}

// ---------------------------------------------------------------------------
// /车次
// ---------------------------------------------------------------------------

function parseTrainArgs(rawArgs, nowMs) {
  const normalized = normalizeArgs(rawArgs).replace(/次/gu, ' ');
  const tokens = normalized.split(/\s+/u).filter(Boolean);
  const todayKey = beijingDateKey(nowMs);
  let page = 1;
  let dateKey = todayKey;
  let trainCode = '';
  for (const token of tokens) {
    const hash = /^#(\d{1,3})$/u.exec(token);
    if (hash) {
      page = Math.max(1, Number(hash[1]));
      continue;
    }
    const dateToken = parseDateToken(token, nowMs);
    if (dateToken) {
      dateKey = dateToken;
      continue;
    }
    if (!trainCode && /^[A-Za-z]{1,2}\d{1,4}$/u.test(token)) {
      trainCode = token.toUpperCase();
      continue;
    }
    if (trainCode && /^\d{1,3}$/u.test(token)) {
      page = Math.max(1, Number(token));
      continue;
    }
    return { usage: TRAIN_USAGE };
  }
  if (!trainCode) {
    return { usage: TRAIN_USAGE };
  }
  const offset = dayOffsetFromToday(dateKey, todayKey);
  if (offset === null || offset < TRAIN_DATE_MIN_OFFSET || offset > TRAIN_DATE_MAX_OFFSET) {
    return { outOfRange: true };
  }
  return { trainCode, dateKey, page };
}

async function fetchTrainModel(ctx, { trainCode, dateKey, isToday }) {
  const pref = ctx.rail.providerPref;
  const attempts = [];
  if (pref === 'railgo') {
    attempts.push('railgo');
  } else if (pref === '12306') {
    attempts.push('12306');
  } else if (isToday) {
    attempts.push('railgo', '12306');
  } else {
    attempts.push('12306');
  }
  let sawEmpty = false;
  for (const provider of attempts) {
    try {
      const model =
        provider === 'railgo'
          ? await loadRailGoTrain(ctx, { trainCode, dateKey, isToday })
          : await load12306Train(ctx, { trainCode, dateKey });
      if (model) {
        return { model };
      }
      sawEmpty = true;
    } catch (error) {
      ctx.logger?.warn?.(`铁路车次数据获取失败（${provider}）：`, error?.message ?? error);
    }
  }
  return { model: null, sawEmpty };
}

async function handleTrain(ctx) {
  const parsed = parseTrainArgs(ctx.rawArgs, ctx.clock());
  if (parsed.usage) {
    return { reply: parsed.usage };
  }
  if (parsed.outOfRange) {
    return { reply: TRAIN_DATE_RANGE_REPLY };
  }
  const limit = takeRateLimit(ctx);
  if (!limit.allowed) {
    return { reply: limit.reply };
  }
  const isToday = parsed.dateKey === beijingDateKey(ctx.clock());
  const { model, sawEmpty } = await fetchTrainModel(ctx, {
    trainCode: parsed.trainCode,
    dateKey: parsed.dateKey,
    isToday,
  });
  if (!model) {
    if (sawEmpty) {
      return {
        reply: TRAIN_NOT_FOUND_REPLY.replace('{code}', parsed.trainCode).replace(
          '{date}',
          parsed.dateKey,
        ),
      };
    }
    return { reply: TRAIN_FAILURE_REPLY };
  }
  if (model.source === 'railgo') {
    const delays = await loadRailGoDelays(ctx, parsed.trainCode);
    model.delays = delays ?? [];
    model.delaysKnown = delays !== null;
  }
  // 交路并入车次：拿到最新担当车组号，用来匹配特殊涂装（冬奥 5162、亚运 0524 等）。
  const jiaolu = await fetchJiaoluRows(ctx, parsed.trainCode);
  if (jiaolu.rows.length > 0) {
    model.jiaolu = jiaolu;
    model.latestUnit = jiaolu.rows[0].units[0] || '';
    model.latestUnitDate = jiaolu.rows[0].date || '';
    model.recentUnits = jiaolu.rows.slice(0, 10);
  }
  return buildTrainReply(ctx, model, parsed.page);
}

function buildTrainReply(ctx, model, page) {
  const stops = model.stops;
  const pageSize = Math.max(1, Math.min(ctx.rail.maxStops, 15));
  const totalPages = Math.max(1, Math.ceil(stops.length / pageSize));
  if (page > totalPages) {
    return {
      reply: `没有第 ${page} 段了（${model.trainCode} 共 ${stops.length} 站，${totalPages} 段）`,
    };
  }
  const startIndex = (page - 1) * pageSize;
  const pageStops = stops.slice(startIndex, startIndex + pageSize);
  const firstStop = stops[0];
  const lastStop = stops[stops.length - 1];
  const firstStation = firstStop?.station ?? '';
  const lastStation = lastStop?.station ?? '';
  // 直通/成对车次（如 V546/V547）用「/」拼出完整车次号；分页提示仍用用户输入的那个号。
  const pairedCodes = Array.isArray(model.trainCodes) ? model.trainCodes : [];
  const displayCode = pairedCodes.length > 1 ? pairedCodes.join('/') : model.trainCode;
  const depart = firstStop?.depart || firstStop?.arrive || '';
  const arrive = lastStop?.arrive || lastStop?.depart || '';
  const runMinutes = totalRunMinutes(model);
  const scheduleLine = [
    depart ? `${depart} 开` : '',
    arrive ? `${arrive} 到` : '',
    runMinutes > 0 ? `全程 ${formatDuration(runMinutes)}` : '',
  ]
    .filter(Boolean)
    .join('，');
  const header = [
    `${displayCode} ${firstStation} → ${lastStation}（${model.date}）`,
    pairedCodes.length > 1 ? `直通运行，途中车次号在 ${pairedCodes.join(' / ')} 之间变更` : '',
    model.latestUnit
      ? `车底 ${model.latestUnit}${model.latestUnitDate ? `（${model.latestUnitDate}）` : ''}`
      : '',
    [
      model.trainType,
      model.carType,
      model.runner ? `担当 ${model.runner}` : '',
      model.carOwner ? `配属 ${model.carOwner}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    scheduleLine,
  ].filter(Boolean);
  if (page === 1 && Array.isArray(model.recentUnits) && model.recentUnits.length > 1) {
    const recent = model.recentUnits
      .slice(0, 3)
      .map((row) => `${row.date} ${row.units.join('/') || '—'}`)
      .join('、');
    header.push(`近期车底：${recent}（卡片含最近 ${model.recentUnits.length} 次）`);
  }

  const lines = [...header, ''];
  for (const stop of pageStops) {
    const isFirst = stop === firstStop;
    const isLast = stop === lastStop;
    const schedule = isFirst
      ? depart
        ? `${depart} 开`
        : ''
      : isLast
        ? arrive
          ? `${arrive} 到`
          : ''
        : formatStopTimes(stop);
    let line = [stop.station, schedule].filter(Boolean).join(' ');
    if (stop.stopTime > 0) {
      line += `（停 ${stop.stopTime} 分）`;
    }
    const delay = delayLine(stop, model.delays);
    if (delay) {
      line += line.endsWith('）') ? delay : ` ${delay}`;
    }
    lines.push(line);
  }
  if (page < totalPages) {
    lines.push(`…共 ${stops.length} 站，发送 /车次 ${model.trainCode} ${page + 1} 看下一段`);
  }
  if (firstStation) {
    lines.push(`查车站档案：/车站 ${firstStation}`);
  }

  const sourceLabel = model.source === 'railgo' ? 'RailGo' : '中国铁路 12306';
  // 涂装颜色优先按最新担当车组号匹配（可识别冬奥/亚运等特殊涂装），没有交路再按车型。
  const baseLivery = resolveTrainLivery({ carType: model.carType, trainCode: model.trainCode });
  const livery = model.latestUnit ? resolveUnitLivery(model.latestUnit, baseLivery) : baseLivery;
  const cardSchedule = [
    depart ? `${depart} 开` : '',
    arrive ? `${arrive} 到` : '',
    runMinutes > 0 ? `全程 ${formatDuration(runMinutes, { compact: true })}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const cardRows = stops
    .slice(0, 120)
    .map((stop) =>
      buildTrainCardRow(stop, { firstStop, lastStop, delays: model.delays, depart, arrive }),
    );
  // 倒数第二站到/开时刻相同（只显示一个时刻）时，终到时刻也放进发时列，让相邻两行的时间列对齐。
  if (cardRows.length >= 2) {
    const penultimate = cardRows[cardRows.length - 2];
    const terminus = cardRows[cardRows.length - 1];
    if (!penultimate.arrive && penultimate.depart && terminus.arrive && !terminus.depart) {
      terminus.depart = terminus.arrive;
      delete terminus.arrive;
      terminus.time = terminus.depart;
    }
  }
  const card = {
    type: 'train',
    title: `${displayCode} ${firstStation} → ${lastStation}`,
    eyebrow: `车次时刻 · ${model.date}${pairedCodes.length > 1 ? ' · 直通' : ''} · 共 ${stops.length} 站`,
    color: railCardTint(livery),
    tile: livery.tile,
    band: livery.band,
    glyph: livery.glyph,
    icon: livery.icon,
    meta: [
      model.latestUnit ? `车底 ${model.latestUnit}` : '',
      model.carType,
      model.runner ? `担当 ${model.runner}` : '',
      model.carOwner ? `配属 ${model.carOwner}` : '',
    ].filter(Boolean),
    schedule: cardSchedule,
    // 卡片直接放完整经停表（站多时渲染器自动分 2~3 栏并压缩行高），文字回复仍按 #N 分页。
    rows: cardRows,
    // 最近 10 次担当车底，放卡片底部；文字回复只列前 3 条。
    recentUnits: (model.recentUnits ?? []).map((row) => ({
      date: row.date,
      unit: row.units.join('/'),
      coupling: row.coupling,
    })),
    footer:
      stops.length > 120
        ? `卡片仅显示前 120 站（共 ${stops.length} 站）· 数据：${sourceLabel} · ${beijingClock(ctx.clock())}`
        : `数据：${sourceLabel} · ${beijingClock(ctx.clock())} · /车站 ${firstStation}`,
  };
  return { reply: lines.join('\n').trimEnd(), card };
}

/** 车次卡的单行：右侧显示到发时刻，下方用颜色标注早点/晚点。 */
function buildTrainCardRow(stop, { firstStop, lastStop, delays, depart, arrive }) {
  const isFirst = stop === firstStop;
  const isLast = stop === lastStop;
  const detailParts = [];
  if (isFirst) {
    detailParts.push('始发');
  } else if (isLast) {
    detailParts.push('终到');
  } else if (stop.stopTime > 0) {
    detailParts.push(`停 ${stop.stopTime} 分`);
  }
  if (stop.day > 0) {
    detailParts.push(`第 ${stop.day + 1} 天`);
  }
  const delay = findStopDelay(stop, delays);
  let delayText = '';
  let tone = '';
  if (delay && delay.delayTime > 0) {
    if (delay.status === '早点') {
      delayText = `早 ${delay.delayTime} 分`;
      tone = 'early';
    } else if (delay.status === '晚点') {
      delayText = `晚 ${delay.delayTime} 分`;
      tone = 'late';
    }
  } else if (delay && delay.status === '正点') {
    delayText = '正点';
    tone = 'ontime';
  }
  const arriveTime = isFirst ? '' : textValue(stop.arrive);
  const departTime = isLast ? '' : textValue(stop.depart);
  // 到点和开点相同（技术停车/数据缺失）时只显示一次，避免一列里重复两个相同时间。
  const sameTime = Boolean(arriveTime && departTime && arriveTime === departTime);
  return {
    label: stop.station,
    detail: detailParts.join(' · '),
    time: formatStopCardTime(stop, { isFirst, isLast, depart, arrive }),
    // 到时 / 发时拆成两列，卡片里左右对齐显示（始发无到时、终到无发时）。
    ...(sameTime || !arriveTime ? {} : { arrive: arriveTime }),
    ...(departTime ? { depart: departTime } : {}),
    delay: delayText,
    tone,
  };
}

/** 右侧时刻：始发显示开点、终到显示到点、中途显示「到/开」。 */
function formatStopCardTime(stop, { isFirst, isLast, depart, arrive }) {
  const stopDepart = textValue(stop.depart);
  const stopArrive = textValue(stop.arrive);
  if (isFirst) {
    return stopDepart || depart || stopArrive;
  }
  if (isLast) {
    return stopArrive || arrive || stopDepart;
  }
  if (stopArrive && stopDepart && stopArrive !== stopDepart) {
    return `${stopArrive}/${stopDepart}`;
  }
  return stopDepart || stopArrive;
}

// ---------------------------------------------------------------------------
// 交路数据（车次卡）与 /车组
// ---------------------------------------------------------------------------

function normalizeJiaoluRailGoRows(records, trainCode) {
  const rows = [];
  const seen = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    if (!splitTrainNumbers(record?.trainNum).includes(trainCode)) {
      continue;
    }
    const date = formatMonthDay(record?.runDate);
    const units = (Array.isArray(record?.trainCode) ? record.trainCode : [record?.trainCode])
      .map((item) => textValue(item).toUpperCase())
      .filter(Boolean);
    const key = `${date}|${units.join('/')}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    rows.push({
      date,
      sortKey: sortableDate(record?.runDate),
      units,
      coupling: Boolean(record?.coupling),
    });
  }
  return sortRowsByDateDesc(rows);
}

function normalizeRailReJiaoluRows(records, trainCode) {
  const rows = [];
  const seen = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    if (!splitTrainNumbers(record?.train_no).includes(trainCode)) {
      continue;
    }
    const units = [textValue(record?.emu_no).toUpperCase()].filter(Boolean);
    const date = formatMonthDay(record?.date);
    const key = `${date}|${units.join('/')}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    rows.push({
      date,
      sortKey: sortableDate(record?.date),
      units,
      coupling: false,
    });
  }
  return sortRowsByDateDesc(rows);
}

function sortRowsByDateDesc(rows) {
  return rows.sort((left, right) => {
    if (left.sortKey === right.sortKey) {
      return 0;
    }
    return left.sortKey < right.sortKey ? 1 : -1;
  });
}

async function fetchJiaoluRows(ctx, trainCode) {
  const { rail } = ctx;
  const pref = rail.providerPref;
  const order =
    pref === 'railgo' ? ['railgo'] : pref === 'railre' ? ['railre'] : ['railgo', 'railre'];
  let sawEmpty = false;
  for (const provider of order) {
    try {
      if (provider === 'railgo') {
        const records = await loadRailGoEmuRecords(ctx, {
          keyword: trainCode,
          cachePrefix: 'query',
          ttlMs: rail.cacheTtl.emuMs,
        });
        const rows = normalizeJiaoluRailGoRows(records, trainCode);
        if (rows.length > 0) {
          return { source: 'RailGo', rows };
        }
        sawEmpty = true;
      } else {
        const records = await loadRailReRecords(ctx, 'train', trainCode);
        const rows = normalizeRailReJiaoluRows(records, trainCode);
        if (rows.length > 0) {
          return { source: 'rail.re', rows };
        }
        sawEmpty = true;
      }
    } catch (error) {
      ctx.logger?.warn?.(`铁路交路数据获取失败（${provider}）：`, error?.message ?? error);
    }
  }
  return { source: '', rows: [], sawEmpty };
}

function parseEmuArgs(rawArgs) {
  const tokens = normalizeArgs(rawArgs).split(/\s+/u).filter(Boolean);
  let page = 1;
  const queryTokens = [];
  for (const token of tokens) {
    const hash = /^#(\d{1,3})$/u.exec(token);
    if (hash) {
      page = Math.max(1, Number(hash[1]));
      continue;
    }
    queryTokens.push(token);
  }
  const input = queryTokens
    .join('')
    .replace(/[^A-Za-z0-9-]/gu, '')
    .toUpperCase();
  const compact = input.replace(/[^A-Za-z0-9]/gu, '');
  return { page, input, compact };
}

function normalizeCompactUnit(value) {
  return textValue(value)
    .toUpperCase()
    .replace(/[^A-Z0-9]/gu, '');
}

function buildEmuCarQueries(input, compact) {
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

async function loadEmuCarInfo(ctx, { input, compact }) {
  for (const keyword of buildEmuCarQueries(input, compact)) {
    let cars;
    try {
      cars = await loadRailGoEmuCars(ctx, keyword);
    } catch (error) {
      ctx.logger?.warn?.('铁路车组配属获取失败：', error?.message ?? error);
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

async function safeEmuCarInfo(ctx, query) {
  try {
    return await loadEmuCarInfo(ctx, query);
  } catch (error) {
    ctx.logger?.warn?.('铁路车组配属获取失败：', error?.message ?? error);
    return null;
  }
}

function normalizeEmuRailGoRows(records, compact) {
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

function normalizeEmuRailReRows(records) {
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

async function fetchEmuReport(ctx, { input, compact }) {
  const { rail } = ctx;
  const pref = rail.providerPref;
  let sawEmpty = false;
  let carInfo = null;
  let displayId = '';
  if (pref !== 'railre') {
    try {
      const directRecords = await loadRailGoEmuRecords(ctx, {
        keyword: input,
        cachePrefix: 'query',
        ttlMs: rail.cacheTtl.emuMs,
      });
      const direct = normalizeEmuRailGoRows(directRecords, compact);
      if (direct.rows.length > 0) {
        carInfo = await safeEmuCarInfo(ctx, { input, compact });
        return {
          source: 'RailGo',
          displayId: direct.displayId || input,
          rows: direct.rows,
          car: carInfo,
          sawEmpty,
        };
      }
      sawEmpty = true;
      carInfo = await safeEmuCarInfo(ctx, { input, compact });
      if (carInfo?.id) {
        displayId = carInfo.id;
        const records = await loadRailGoEmuRecords(ctx, {
          keyword: carInfo.id,
          cachePrefix: 'query',
          ttlMs: rail.cacheTtl.emuMs,
        });
        const report = normalizeEmuRailGoRows(records, compact);
        if (report.rows.length > 0) {
          return {
            source: 'RailGo',
            displayId: carInfo.id,
            rows: report.rows,
            car: carInfo,
            sawEmpty,
          };
        }
      }
    } catch (error) {
      ctx.logger?.warn?.('铁路车组数据获取失败（railgo-emu）：', error?.message ?? error);
    }
  }
  if (pref !== 'railgo') {
    try {
      const records = await loadRailReRecords(ctx, 'emu', compact);
      const rows = normalizeEmuRailReRows(records);
      if (rows.length > 0) {
        return {
          source: 'rail.re',
          displayId: carInfo?.id || input || compact,
          rows,
          car: carInfo,
          sawEmpty,
        };
      }
      sawEmpty = true;
    } catch (error) {
      ctx.logger?.warn?.('铁路车组数据获取失败（rail.re）：', error?.message ?? error);
    }
  }
  return { source: '', displayId: carInfo?.id || displayId, rows: [], car: carInfo, sawEmpty };
}

function buildEmuCarLines(car) {
  if (!car) {
    return [];
  }
  const parts = [car.bureau, car.depot, car.model ? `车型 ${car.model}` : ''].filter(Boolean);
  return parts.length > 0 ? [`配属：${parts.join(' · ')}`] : [];
}

function buildEmuReply(ctx, parsed, report) {
  const rows = report.rows;
  const totalPages = Math.max(1, Math.ceil(rows.length / NETWORK_PAGE_SIZE));
  if (parsed.page > totalPages) {
    return { reply: `没有第 ${parsed.page} 页了（共 ${rows.length} 条）` };
  }
  const startIndex = (parsed.page - 1) * NETWORK_PAGE_SIZE;
  const pageRows = rows.slice(startIndex, startIndex + NETWORK_PAGE_SIZE);
  const displayId = report.displayId || parsed.input;
  const sourceLabel = report.source === 'RailGo' ? 'RailGo' : 'rail.re';
  const lines = [`${displayId} 运用（${sourceLabel}）`, ...buildEmuCarLines(report.car)];
  for (const row of pageRows) {
    lines.push(`${row.date}  ${row.trainNum}${row.coupling ? '（重联）' : ''}`);
  }
  if (parsed.page < totalPages) {
    lines.push(`共 ${rows.length} 条，发送 /车组 ${parsed.input} #${parsed.page + 1} 查看下一页`);
  }
  const card = railwayCard({
    icon: 'restart_alt',
    title: `${displayId} 运用`,
    eyebrow: `车组运用 · ${contextDateLabel(ctx.context, ctx.clock())}`,
    color: railCardTint(
      resolveUnitLivery(displayId, resolveTrainLivery({ carType: report.car?.model || displayId })),
    ),
    meta: [
      report.car?.bureau ? `配属 ${report.car.bureau}` : '',
      report.car?.depot,
      report.car?.model ? `车型 ${report.car.model}` : '',
      `数据 ${sourceLabel}`,
    ].filter(Boolean),
    description: [`近期担当 ${rows.length} 条`],
    rows: pageRows.map((row) => ({
      label: row.date,
      detail: row.coupling ? '重联' : '',
      value: row.trainNum,
    })),
    footer: `数据：${sourceLabel} · ${beijingClock(ctx.clock())}`,
  });
  return { reply: lines.join('\n'), card };
}

async function handleEmu(ctx) {
  const parsed = parseEmuArgs(ctx.rawArgs);
  if (!parsed.input || parsed.compact.length < 4) {
    return { reply: EMU_USAGE };
  }
  const limit = takeRateLimit(ctx);
  if (!limit.allowed) {
    return { reply: limit.reply };
  }
  const report = await fetchEmuReport(ctx, parsed);
  if (report.rows.length === 0) {
    if (report.car) {
      const displayId = report.displayId || parsed.input;
      const lines = [
        `${displayId} 运用（${report.source || 'RailGo'}）`,
        ...buildEmuCarLines(report.car),
        '近期暂无担当记录',
      ];
      const card = railwayCard({
        icon: 'restart_alt',
        title: `${displayId} 运用`,
        eyebrow: `车组运用 · ${contextDateLabel(ctx.context, ctx.clock())}`,
        color: railCardTint(
          resolveUnitLivery(
            displayId,
            resolveTrainLivery({ carType: report.car.model || displayId }),
          ),
        ),
        meta: [
          report.car.bureau ? `配属 ${report.car.bureau}` : '',
          report.car.depot,
          report.car.model ? `车型 ${report.car.model}` : '',
        ].filter(Boolean),
        description: ['近期暂无担当记录'],
        footer: `数据：${report.source === 'rail.re' ? 'rail.re' : 'RailGo'}`,
      });
      return { reply: lines.join('\n'), card };
    }
    if (report.sawEmpty) {
      return {
        reply: `没查到车组「${parsed.input}」。试试完整车组号（如 CR400BF-A-5057、CR400BFA5066）。`,
      };
    }
    return { reply: EMU_FAILURE_REPLY };
  }
  return buildEmuReply(ctx, parsed, report);
}
