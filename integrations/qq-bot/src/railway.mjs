/**
 * 铁路查询：车站档案、电报码、同城车站、车次字头、车次时刻（含交路车底）、车站大屏、车组。
 *
 * 数据来源：
 * - 车站索引 / 车次 / 正晚点 / 车站大屏 / 车组查询 / 车次字头表：@yct/railway-query 共享包；
 * - 交路（车次卡的车底）仍由机器人自己取：RailGo EMU query 主源、rail.re 备用。
 *
 * 所有外部请求都带超时、缓存、单飞、熔断和限流；任何失败只降级成文案，不向上抛异常。
 */

import {
  clearPrefixBookCache,
  clearRailwayQueryCache,
  clearStationIndexCache,
  findPrefixEntry,
  findStopDelay,
  loadPrefixBook,
  loadStationIndex,
  normalizeStationQuery,
  queryEmu,
  queryStationBoard,
  queryTrain,
  resolveStations,
  uniqueStations,
} from '@yct/railway-query';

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
// 求闻百科选段「自 X 起未变」计算缓存（按站名，lastrevid 不变时复用）。
const stationExcerptCache = new Map();
// 车站多图随机：照片列表按站缓存（7 天，只存元数据），选中图按「站名+北京日期」缓存（24 小时，存 data URI）。
const stationPhotoListCache = new Map();
const stationPhotoChoiceCache = new Map();
// 每天每站的「下一张照片」游标：同一天连续查询按 0,1,2…轮换，跨天自动从头开始。
const stationPhotoSlotCursor = new Map();
// 地铁等外部模块复用的求闻主题媒体缓存（按主题+北京日期，24 小时）。
const metroSubjectMediaCache = new Map();
const metroSubjectMediaInflight = new Map();
const METRO_SUBJECT_MEDIA_TTL_MS = 24 * 60 * 60 * 1000;
const METRO_SUBJECT_MEDIA_TIMEOUT_MS = 6000;
// 车型百科封面缓存（按基础车型，如 CR400BF；7 天），以及「查不到」的负缓存（24 小时）。
const trainModelMediaCache = new Map();
const trainModelMediaInflight = new Map();
// 同一车型条目里按车组号匹配到的「特殊涂装/车组照片」缓存（按文件页，7 天）。
const trainModelUnitImageCache = new Map();
const trainModelUnitImageInflight = new Map();
const QIUWEN_TRAIN_MODEL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const QIUWEN_TRAIN_MODEL_NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000;
const QIUWEN_TRAIN_UPSTREAM = 'qiuwen-train-media';
// RailGo 和 rail.re 分别可能给出带连字符或紧凑的车组号，封面与图标共用车号边界。
const CJ1_UNIT_PATTERN = /^CRH3A-?0(?:302|502)$/u;
const VIBRANT_EXPRESS_PATTERN = /^CRH380A-?025[1-9]$/u;
const LANCANG_PATTERN = /^(?:LCR200J3-?B(?:-?\d{4})?|L?CR200J-?040[1-5])$/u;
const CROSS_BORDER_UNIT_PATTERN = /^CR200J(?:3-?B)?-?400[45]$/u;
/**
 * 车组号 → 车型百科页面覆盖：车组号与车型条目对不上、但有明确对应关系时才加。
 * - CRH3A-0302 / CRH3A-0502 是唯二 CJ1 车组（用户确认）；
 * - 港铁动感号 0251–0259 基于 CRH380A，但有自己的条目；
 * - 中老铁路澜沧号（LCR200J3-B）是 CR200J 平台的另一涂装，有独立条目。
 */
const TRAIN_COVER_UNIT_PAGE_OVERRIDES = [
  { pattern: CJ1_UNIT_PATTERN, pageTitle: '和谐号CJ1型电力动车组' },
  { pattern: VIBRANT_EXPRESS_PATTERN, pageTitle: '港鐵動感號高速電動列車' },
  { pattern: LANCANG_PATTERN, pageTitle: '磨万铁路澜沧号电力动车组' },
];
/** 车型字符串 → 页面覆盖（同平台不同涂装/子系列有独立条目时用）。 */
const TRAIN_COVER_MODEL_PAGE_OVERRIDES = [
  // 中老铁路澜沧号：白底 + 老挝国旗红蓝带，与国槐绿 CR200J 是两个条目。
  { pattern: LANCANG_PATTERN, pageTitle: '磨万铁路澜沧号电力动车组' },
];
/** 普速客车车型：车次卡也能加车型封面（25T/25K/25G/25B/22/19T…）。 */
const TRAIN_COVER_COACH_PATTERN = /^(25T|25K|25G|25B|22B|22|19T|18)(?:$|[^0-9A-Z])/u;
/**
 * 车型关键字 → 求闻百科页面里实际使用的车型关键字。
 * 只放「页面标题确实不带子型号、但同属一个车型」的已知情况；其它对不上就不显示，绝不猜。
 */
const EMU_MODEL_WIKI_ALIASES = { CRH6A: ['CRH6'], CRH6F: ['CRH6'] };
const QIUWEN_EXCERPT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const QIUWEN_PHOTO_LIST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const QIUWEN_PHOTO_CHOICE_TTL_MS = 24 * 60 * 60 * 1000;
const QIUWEN_PHOTO_CHOICE_LIMIT = 400;
const QIUWEN_HISTORY_PAGE_LIMIT = 2;
const QIUWEN_PARSE_CHECK_LIMIT = 3;
const QIUWEN_PHOTO_MIN_WIDTH = 640;
const QIUWEN_PHOTO_MIN_HEIGHT = 480;
const QIUWEN_PHOTO_MIN_RATIO = 0.42;
const QIUWEN_PHOTO_MAX_RATIO = 2.4;
/** 照片过滤：标题/分类命中这些词的排除（svg 图标、国旗、路徽、地图、线路图等）。 */
const QIUWEN_PHOTO_BLOCKED_KEYWORDS = [
  'logo',
  'icon',
  'flag',
  'emblem',
  'coat',
  'seal',
  'map',
  'locator',
  'diagram',
  'schematic',
  'route',
  'plan',
  'screenshot',
  'svg',
  'badge',
  'symbol',
  'mark',
  'disambig',
  'conversion',
  'nameboard',
  'signage',
  '地图',
  '线路图',
  '路线图',
  '标志',
  '图例',
  '示意',
  '平面图',
  '站牌',
  '截屏',
  '图标',
  '标识',
  '徽',
  '旗',
  '转换',
];
const QIUWEN_PHOTO_BLOCKED_CATEGORIES = [
  '文件重定向',
  '不可索引页面',
  '徽章',
  '旗帜',
  '地图',
  '标志',
  '图标',
  '线路图',
  '路线图',
  '图像转换',
  '繁简转换',
  '模板图标',
  '消歧义',
];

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

/**
 * 通用求闻媒体：给地铁等外部模块复用铁路的车站封面链路。
 *
 * - subjectKind 'station'：站名 → 条目（支持消歧义 `九里站（大连市）` → 搜索）；取当日稳定随机一张图。
 * - subjectKind 'line'：先试线路条目页图片；没有可用照片时，从沿线车站里稳定随机一个站取图，
 *   返回 caption「沿线车站：X站」。
 * 失败/超时/开关关闭都返回 null（调用方静默忽略），不会抛到指令层。
 */
export async function loadQiuwenSubjectMedia({
  config,
  fetchImpl = fetch,
  logger,
  subjectKind = 'station',
  name,
  city = '',
  stationCandidates = [],
} = {}) {
  const subjectName = textValue(name);
  if (!subjectName) {
    return null;
  }
  const rail = resolveRailConfig(config);
  if (!rail.stationMedia) {
    return null;
  }
  const ctx = { rail, fetchImpl, logger, clock: Date.now };
  const cityText = textValue(city);
  const dateKey = beijingDateKey(ctx.clock());
  const cacheKey = `${subjectKind}|${cityText}|${subjectName}|${dateKey}`;
  const now = ctx.clock();
  const cached = metroSubjectMediaCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  const inflight = metroSubjectMediaInflight.get(cacheKey);
  if (inflight) {
    return inflight;
  }
  const task = (async () => {
    try {
      const value = await Promise.race([
        subjectKind === 'line'
          ? loadMetroLineQiuwenMedia(ctx, {
              name: subjectName,
              city: cityText,
              stationCandidates: Array.isArray(stationCandidates) ? stationCandidates : [],
              dateKey,
            })
          : loadMetroStationQiuwenMedia(ctx, { name: subjectName, city: cityText, dateKey }),
        new Promise((resolve) => {
          const timer = setTimeout(() => resolve(null), METRO_SUBJECT_MEDIA_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
      if (value?.imageDataUri) {
        metroSubjectMediaCache.set(cacheKey, {
          expiresAt: ctx.clock() + METRO_SUBJECT_MEDIA_TTL_MS,
          value,
        });
        trimMediaCache(metroSubjectMediaCache, 300);
      }
      return value ?? null;
    } catch (error) {
      recordBreakerFailure(QIUWEN_MEDIA_UPSTREAM, ctx.clock());
      logger?.warn?.(`求闻媒体加载失败（${subjectName}）：`, error?.message ?? error);
      return null;
    } finally {
      metroSubjectMediaInflight.delete(cacheKey);
    }
  })();
  metroSubjectMediaInflight.set(cacheKey, task);
  return task;
}

async function loadMetroStationQiuwenMedia(ctx, { name, city, dateKey }) {
  const page = await resolveMetroStationQiuwenPage(ctx, name, city);
  if (!page) {
    return null;
  }
  const media = await loadQiuwenPhotoFromPage(
    ctx,
    page.title,
    `${city}|${name}|${page.title}`,
    dateKey,
  );
  if (!media?.imageDataUri) {
    return null;
  }
  return {
    ...media,
    sourceUrl: textValue(page.page.fullurl) || qiuwenPageUrl(ctx, page.title),
    pageUpdatedAt: formatQiuwenDate(page.page.touched),
  };
}

async function loadMetroLineQiuwenMedia(ctx, { name, city, stationCandidates, dateKey }) {
  const page = await resolveMetroLineQiuwenPage(ctx, name, city);
  if (page) {
    const media = await loadQiuwenPhotoFromPage(ctx, page.title, `${city}|${name}`, dateKey);
    if (media?.imageDataUri) {
      return {
        ...media,
        sourceUrl: textValue(page.page.fullurl) || qiuwenPageUrl(ctx, page.title),
        pageUpdatedAt: formatQiuwenDate(page.page.touched),
      };
    }
  }
  // 线路条目通常只有图标/地图照片；回退到沿线车站的百科图（同一天同一线路稳定）。
  const uniqueCandidates = [
    ...new Set(stationCandidates.map((item) => textValue(item)).filter(Boolean)),
  ];
  const seed = `${city}|${name}|${dateKey}`;
  const ordered = uniqueCandidates
    .map((stationName) => ({ stationName, order: qiuwenPhotoSeed(`${seed}|${stationName}`) }))
    .sort((left, right) => left.order - right.order)
    .slice(0, 3)
    .map((item) => item.stationName);
  for (const stationName of ordered) {
    const media = await loadMetroStationQiuwenMedia(ctx, { name: stationName, city, dateKey });
    if (media?.imageDataUri) {
      return { ...media, caption: `沿线车站：${stationName}站` };
    }
  }
  return null;
}

/**
 * 地铁线路封面的两个前置阶段（供 metro 侧按「线路页 → 沿线车站 → 列车」排序）：
 * - loadQiuwenMetroLinePageMedia：只取线路条目页照片；
 * - loadQiuwenMetroAlongLineMedia：取沿线随机车站照片。
 * 两者都失败时由调用方再取列车照片。
 */
export async function loadQiuwenMetroLinePageMedia({
  config,
  fetchImpl = fetch,
  logger,
  city = '',
  lineName = '',
} = {}) {
  return loadMetroLineStageMedia({
    kind: 'line-page',
    city,
    name: lineName,
    config,
    fetchImpl,
    logger,
    loader: async (ctx, { city: cityText, lineName: lineText, dateKey }) => {
      const page = await resolveMetroLineQiuwenPage(ctx, lineText, cityText);
      if (!page) {
        return null;
      }
      const media = await loadQiuwenPhotoFromPage(
        ctx,
        page.title,
        `${cityText}|${lineText}|line-page`,
        dateKey,
      );
      if (!media?.imageDataUri) {
        return null;
      }
      return {
        ...media,
        sourceUrl: textValue(page.page.fullurl) || qiuwenPageUrl(ctx, page.title),
        pageUpdatedAt: formatQiuwenDate(page.page.touched),
      };
    },
  });
}

export async function loadQiuwenMetroAlongLineMedia({
  config,
  fetchImpl = fetch,
  logger,
  city = '',
  lineName = '',
  stationCandidates = [],
} = {}) {
  const candidates = Array.isArray(stationCandidates) ? stationCandidates : [];
  return loadMetroLineStageMedia({
    kind: 'along-line',
    city,
    name: lineName,
    config,
    fetchImpl,
    logger,
    loader: async (ctx, { city: cityText, lineName: lineText, dateKey }) => {
      const uniqueCandidates = [
        ...new Set(candidates.map((item) => textValue(item)).filter(Boolean)),
      ];
      const seed = `${cityText}|${lineText}|${dateKey}`;
      const ordered = uniqueCandidates
        .map((stationName) => ({ stationName, order: qiuwenPhotoSeed(`${seed}|${stationName}`) }))
        .sort((left, right) => left.order - right.order)
        .slice(0, 3)
        .map((item) => item.stationName);
      for (const stationName of ordered) {
        const media = await loadMetroStationQiuwenMedia(ctx, {
          name: stationName,
          city: cityText,
          dateKey,
        });
        if (media?.imageDataUri) {
          return { ...media, caption: `沿线车站：${stationName}站` };
        }
      }
      return null;
    },
  });
}

async function loadMetroLineStageMedia({ kind, city, name, config, fetchImpl, logger, loader }) {
  const cityText = textValue(city);
  const nameText = textValue(name);
  if (!cityText || !nameText) {
    return null;
  }
  const rail = resolveRailConfig(config);
  if (!rail.stationMedia) {
    return null;
  }
  const ctx = { rail, fetchImpl, logger, clock: Date.now };
  const dateKey = beijingDateKey(ctx.clock());
  const cacheKey = `${kind}|${cityText}|${nameText}|${dateKey}`;
  const now = ctx.clock();
  const cached = metroSubjectMediaCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  const inflight = metroSubjectMediaInflight.get(cacheKey);
  if (inflight) {
    return inflight;
  }
  const task = (async () => {
    try {
      const value = await loader(ctx, { city: cityText, lineName: nameText, dateKey });
      if (value?.imageDataUri) {
        metroSubjectMediaCache.set(cacheKey, {
          expiresAt: ctx.clock() + METRO_SUBJECT_MEDIA_TTL_MS,
          value,
        });
        trimMediaCache(metroSubjectMediaCache, 300);
      }
      return value ?? null;
    } catch (error) {
      recordBreakerFailure(QIUWEN_MEDIA_UPSTREAM, ctx.clock());
      logger?.warn?.(`地铁线路媒体加载失败（${cityText}${nameText}）：`, error?.message ?? error);
      return null;
    } finally {
      metroSubjectMediaInflight.delete(cacheKey);
    }
  })();
  metroSubjectMediaInflight.set(cacheKey, task);
  return Promise.race([
    task,
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), METRO_SUBJECT_MEDIA_TIMEOUT_MS);
      timer.unref?.();
    }),
  ]);
}

/**
 * 地铁线路列车图：优先线路条目页/城市地铁条目页中的“列车”照片；
 * 文件名/分类能对上线路编号时优先（如上海地铁 Line 11 train），否则用城市地铁列车照并标注示意。
 * 找不到列车照片时返回 null，由调用方回退到线路页/沿线车站图。
 */
export async function loadQiuwenMetroTrainMedia({
  config,
  fetchImpl = fetch,
  logger,
  city = '',
  lineName = '',
} = {}) {
  const cityText = textValue(city);
  const lineText = textValue(lineName);
  if (!cityText || !lineText) {
    return null;
  }
  const rail = resolveRailConfig(config);
  if (!rail.stationMedia) {
    return null;
  }
  const ctx = { rail, fetchImpl, logger, clock: Date.now };
  const dateKey = beijingDateKey(ctx.clock());
  const cacheKey = `train|${cityText}|${lineText}|${dateKey}`;
  const now = ctx.clock();
  const cached = metroSubjectMediaCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  const inflight = metroSubjectMediaInflight.get(cacheKey);
  if (inflight) {
    return inflight;
  }
  const task = (async () => {
    try {
      const { lineMatched, train } = await collectMetroTrainPhotos(ctx, {
        city: cityText,
        lineName: lineText,
      });
      const pool = lineMatched.length > 0 ? lineMatched : train;
      if (pool.length === 0) {
        return null;
      }
      const seed = `${cityText}|${lineText}|train|${dateKey}`;
      const photo = selectQiuwenPhoto(pool, seed);
      const asset = await loadQiuwenPhotoChoice(ctx, seed, photo, dateKey, 0);
      if (!asset?.imageDataUri) {
        return null;
      }
      const matchedLine = lineMatched.length > 0;
      const value = {
        imageDataUri: asset.imageDataUri,
        credit: asset.imageCredit,
        caption: matchedLine ? `${lineText}列车` : `${cityText}地铁列车（示意，非本线实拍）`,
        sourceUrl: asset.imageSourceUrl,
        updatedAt: formatQiuwenDate(asset.imageUpdatedAt),
        imageUpdatedAt: asset.imageUpdatedAt,
        imageCaptureDate: asset.imageCaptureDate,
        imageCaptureDateSource: asset.imageCaptureDateSource,
        imageCaptureDateType: asset.imageCaptureDateType,
      };
      metroSubjectMediaCache.set(cacheKey, {
        expiresAt: ctx.clock() + METRO_SUBJECT_MEDIA_TTL_MS,
        value,
      });
      trimMediaCache(metroSubjectMediaCache, 300);
      return value;
    } catch (error) {
      recordBreakerFailure(QIUWEN_MEDIA_UPSTREAM, ctx.clock());
      logger?.warn?.(`地铁列车图加载失败（${cityText}${lineText}）：`, error?.message ?? error);
      return null;
    } finally {
      metroSubjectMediaInflight.delete(cacheKey);
    }
  })();
  metroSubjectMediaInflight.set(cacheKey, task);
  return Promise.race([
    task,
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), METRO_SUBJECT_MEDIA_TIMEOUT_MS);
      timer.unref?.();
    }),
  ]);
}

async function collectMetroTrainPhotos(ctx, { city, lineName }) {
  const lineMatched = [];
  const train = [];
  const pageTitles = [];
  const linePage = await resolveMetroLineQiuwenPage(ctx, lineName, city);
  if (linePage?.title) {
    pageTitles.push(linePage.title);
  }
  for (const title of [
    `${city}地铁`,
    `${city}轨道交通`,
    `${city}城市轨道交通`,
    `${city}地铁集团`,
  ]) {
    pageTitles.push(title);
  }
  for (const title of [...new Set(pageTitles)]) {
    const page = await readMetroQiuwenPage(ctx, title, {
      allowNonStation: true,
      mustContain: city,
    });
    if (!page) {
      continue;
    }
    let photos = [];
    try {
      photos = await loadQiuwenPhotoList(ctx, page.title, `train|${city}|${lineName}`);
    } catch (error) {
      ctx.logger?.warn?.(`地铁列车照片列表失败（${page.title}）：`, error?.message ?? error);
      continue;
    }
    for (const photo of photos) {
      if (!isQiuwenTrainPhoto(photo)) {
        continue;
      }
      if (qiuwenPhotoMatchesMetroLine(photo, lineName)) {
        lineMatched.push(photo);
      } else {
        train.push(photo);
      }
    }
    if (lineMatched.length > 0) {
      break;
    }
  }
  return { lineMatched, train };
}

function isQiuwenTrainPhoto(photo) {
  const haystack = `${textValue(photo?.fileName)} ${(Array.isArray(photo?.categories) ? photo.categories : []).join(' ')}`;
  return /train|列車|列车|车辆|车厢|车组|动车|emu|rolling[\s_-]?stock|metro[\s_-]?train|地铁列车|列车组/iu.test(
    haystack,
  );
}

function qiuwenPhotoMatchesMetroLine(photo, lineName) {
  const haystack =
    `${textValue(photo?.fileName)} ${(Array.isArray(photo?.categories) ? photo.categories : []).join(' ')}`.toLowerCase();
  const raw = textValue(lineName).toLowerCase();
  const digits = raw.match(/\d+/u)?.[0];
  if (digits) {
    const d = digits.replace(/^0+/u, '') || '0';
    const patterns = [`${d}号线`, `line ${d}`, `line${d}`, `l${d}`, `m${d}`];
    if (patterns.some((pattern) => haystack.includes(pattern))) {
      return true;
    }
  }
  const compact = raw.replace(/[^\da-z]/gu, '');
  return compact.length >= 2 && haystack.includes(compact);
}

function qiuwenPageUrl(ctx, title) {
  return `${ctx.rail.qiuwenBase}/wiki/${encodeURIComponent(textValue(title))}`;
}

async function resolveMetroStationQiuwenPage(ctx, name, city) {
  const base = textValue(name).replace(/站$/u, '');
  if (!base) {
    return null;
  }
  const citySuffixes = city ? [`${city}市`, `${city}`, `${city}地区`] : [];
  // OpenMap names such as 沈阳站 refer to a metro stop named after the national railway
  // station; its encyclopedia title is 沈阳站站. Do not collapse that identity to 沈阳站.
  const stationNames = [...new Set([textValue(name), base])];
  const titles = [
    // A metro stop named after a railway station has an exact double-站 title.
    // Try it before nonexistent city qualifiers consume the media time budget.
    ...(textValue(name).endsWith('站') ? [`${textValue(name)}站`] : []),
    ...stationNames.flatMap((stationName) => [
      ...citySuffixes.flatMap((suffix) => [
        `${stationName}站（${suffix}）`,
        `${stationName}站 (${suffix})`,
      ]),
      `${stationName}站`,
      stationName,
    ]),
  ].filter(Boolean);
  for (const title of [...new Set(titles)]) {
    const page = await readMetroQiuwenPage(ctx, title, { base, city });
    if (page) {
      return page;
    }
  }
  const queries = [
    city ? `${base}站 ${city} 地铁` : '',
    city ? `${base}站 ${city}` : '',
    `${base}站 地铁站`,
    `${base}站 铁路车站`,
  ].filter(Boolean);
  for (const query of [...new Set(queries)]) {
    const titlesFound = await searchQiuwenTitles(ctx, query);
    for (const candidate of titlesFound) {
      if (
        candidate === `${base}站` ||
        candidate.startsWith(`${base}站（`) ||
        candidate.startsWith(`${base}站(`)
      ) {
        const page = await readMetroQiuwenPage(ctx, candidate, { base, city });
        if (page) {
          return page;
        }
      }
    }
  }
  return null;
}

async function resolveMetroLineQiuwenPage(ctx, name, city) {
  const lineName = textValue(name);
  if (!lineName) {
    return null;
  }
  const titles = [
    lineName,
    city ? `${city}地铁${lineName}` : '',
    city ? `${city}${lineName}` : '',
    city ? `${lineName}（${city}市）` : '',
  ].filter(Boolean);
  for (const title of [...new Set(titles)]) {
    const page = await readMetroQiuwenPage(ctx, title, {
      allowNonStation: true,
      mustContain: lineName,
      city,
    });
    if (page) {
      return page;
    }
  }
  const queries = [city ? `${lineName} ${city} 地铁线路` : '', `${lineName} 地铁线路`].filter(
    Boolean,
  );
  for (const query of [...new Set(queries)]) {
    const titlesFound = await searchQiuwenTitles(ctx, query);
    for (const candidate of titlesFound) {
      if (!candidate.includes(lineName)) {
        continue;
      }
      const page = await readMetroQiuwenPage(ctx, candidate, {
        allowNonStation: true,
        mustContain: lineName,
        city,
      });
      if (page) {
        return page;
      }
    }
  }
  return null;
}

export function qiuwenMetroPageMatchesCity(page, city, isLine = false) {
  const normalize = (value) =>
    textValue(value).normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
  const cityName = normalize(city).replace(/市$/u, '');
  const title = normalize(page?.title);
  const intro = normalize(page?.extract).slice(0, 700);
  const categories = (Array.isArray(page?.categories) ? page.categories : [])
    .map((item) => normalize(item?.title))
    .join(' ');
  // Both the entity type and its city must be supported by this page, not the search query.
  // Intro/category evidence is needed for generic titles such as 人民广场站.
  const evidence = `${title} ${intro} ${categories}`;
  // A railway terminal may mention a connecting metro in its introduction. Require
  // an actual metro station definition or a metro-line station category instead.
  const firstSentence = intro.split(/[。！？]/u)[0];
  const nationalRailIdentity =
    /中国铁路[^。]{0,45}(?:管辖|车站|站)|铁路[局集团]+.*(?:管辖|车站)|(?:特等|一等|二等|三等)站/u.test(
      firstSentence,
    );
  const metroStationCategory =
    /(?:地铁|轨道交通|轻轨|有轨电车|捷运)[^ ]{0,35}(?:车站|車站|换乘站|轉乘站)/u.test(categories);
  const metroStationDefinition =
    /(?:是|为|為)[^。]{0,100}(?:地铁|轨道交通|轻轨|有轨电车|捷运)[^。]{0,45}(?:车站|車站|站点|站點)/u.test(
      firstSentence,
    ) || /^(?:[^。]{0,35})(?:地铁|轨道交通|轻轨|有轨电车|捷运)(?:车站|車站)/u.test(firstSentence);
  const transitEntity = isLine
    ? /地铁|轨道交通|轻轨|有轨电车/u.test(evidence)
    : !nationalRailIdentity && (metroStationCategory || metroStationDefinition);
  if (!transitEntity) return false;
  if (!cityName) return true;
  const qualifiedTitle = /[（(]([^）)]+)[）)]/u.exec(title);
  const qualifiedCity = qualifiedTitle?.[1]?.replace(/市$|地区$/u, '') === cityName;
  // A resolved title explicitly naming another place must never borrow a mention from elsewhere.
  if (
    qualifiedTitle &&
    !qualifiedCity &&
    !/^(地铁站|车站|铁路车站|地铁|轨道交通|轻轨|有轨电车)$/u.test(qualifiedTitle[1])
  )
    return false;
  return qualifiedCity || intro.includes(cityName) || categories.includes(cityName);
}

async function readMetroQiuwenPage(
  ctx,
  title,
  { base = '', city = '', allowNonStation = false, mustContain = '' } = {},
) {
  try {
    const payload = await requestQiuwenPage(ctx, title);
    const page = payload?.query?.pages?.[0];
    if (!page || page.missing || qiuwenPageIsDisambiguation(page)) {
      return null;
    }
    const pageTitle = textValue(page.title) || textValue(title);
    if (!allowNonStation) {
      const stationPrefix = base ? `${base}站` : '';
      const looksStation =
        !stationPrefix ||
        pageTitle === stationPrefix ||
        pageTitle === `${stationPrefix}站` ||
        pageTitle.startsWith(`${stationPrefix}（`) ||
        pageTitle.startsWith(`${stationPrefix}(`);
      if (!looksStation) {
        return null;
      }
    } else if (mustContain && !pageTitle.includes(mustContain)) {
      return null;
    }
    if (!qiuwenMetroPageMatchesCity(page, city, allowNonStation)) return null;
    recordBreakerSuccess(QIUWEN_MEDIA_UPSTREAM);
    return { page, title: pageTitle };
  } catch (error) {
    recordBreakerFailure(QIUWEN_MEDIA_UPSTREAM, ctx.clock());
    ctx.logger?.warn?.(`求闻条目获取失败（${title}）：`, error?.message ?? error);
    return null;
  }
}

async function searchQiuwenTitles(ctx, query) {
  try {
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
    return results.map((item) => textValue(item?.title)).filter(Boolean);
  } catch (error) {
    recordBreakerFailure(QIUWEN_MEDIA_UPSTREAM, ctx.clock());
    ctx.logger?.warn?.(`求闻搜索失败（${query}）：`, error?.message ?? error);
    return [];
  }
}

async function loadQiuwenPhotoFromPage(ctx, pageTitle, seedKey, dateKey) {
  try {
    const photos = await loadQiuwenPhotoList(ctx, pageTitle, seedKey);
    if (!photos.length) {
      return null;
    }
    const photo = selectQiuwenPhoto(photos, `${seedKey}|${dateKey}`);
    const asset = await loadQiuwenPhotoChoice(ctx, seedKey, photo, dateKey, 0);
    if (!asset?.imageDataUri) {
      return null;
    }
    return {
      imageDataUri: asset.imageDataUri,
      credit: asset.imageCredit,
      imageUpdatedAt: asset.imageUpdatedAt,
      imageCaptureDate: asset.imageCaptureDate,
      imageCaptureDateSource: asset.imageCaptureDateSource,
      imageCaptureDateType: asset.imageCaptureDateType,
      imageSourceUrl: asset.imageSourceUrl,
    };
  } catch (error) {
    ctx.logger?.warn?.('求闻主题图片加载失败：', error?.message ?? error);
    return null;
  }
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
    const media = await loadStationMedia(
      { rail, fetchImpl, logger, clock: Date.now },
      { name },
      {
        coverOnly: true,
      },
    );
    if (!media?.imageDataUri) {
      return null;
    }
    const imageDate = formatQiuwenImageDate(media);
    // 上车/换乘卡只显示车站封面，不需要「文 求闻百科」这一半署名。
    const imageCredit = textValue(media.credit)
      .split(' · ')
      .filter((part) => !part.startsWith('文 '))
      .join(' · ');
    return {
      imageDataUri: media.imageDataUri,
      credit: [imageCredit, imageDate.text].filter(Boolean).join(' · '),
      imageDateType: imageDate.type,
      imageCaptureDateType: media.imageCaptureDateType || '',
      imageCaptureDateSource: media.imageCaptureDateSource || '',
      imageCaptureDate: media.imageCaptureDate || '',
      imageUpdatedAt: media.imageUpdatedAt || '',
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
  clearRailwayQueryCache();
  stationMediaCache.clear();
  stationMediaInflight.clear();
  cityMediaCache.clear();
  cityMediaInflight.clear();
  stationExcerptCache.clear();
  stationPhotoListCache.clear();
  stationPhotoChoiceCache.clear();
  stationPhotoSlotCursor.clear();
  metroSubjectMediaCache.clear();
  metroSubjectMediaInflight.clear();
  trainModelMediaCache.clear();
  trainModelMediaInflight.clear();
  trainModelUnitImageCache.clear();
  trainModelUnitImageInflight.clear();
  clearStationIndexCache();
  clearPrefixBookCache();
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
    stationPhotos: rail.stationPhotos !== false,
    trainMedia: rail.trainMedia !== false,
    arknightsRuns: rail.arknightsRuns,
    // 每天每站最多缓存/轮换几张照片；1 = 旧版「每日一图」，默认 3。
    stationPhotoDailyCount: clampNumber(rail.stationPhotoDailyCount, 1, 6, 3),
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
// liveryId 选择标题 SVG。原色板继续用于时间轴、晕染和素材缺失时的车头。
// 图标用 Material Symbols（Apache-2.0）：X/G/T 用 directions_railway_2，K/C/S/D 用 directions_railway，其余用 directions_subway。
const TRAIN_LIVERY_BY_MODEL = [
  {
    name: 'CR450AF',
    liveryId: 'CR450AF',
    pattern: /^CR450AF/u,
    tile: '#cd0f1b',
    band: '#ff6118',
    glyph: '#ffffff',
    icon: 'directions_railway_2',
  },
  {
    name: 'CR450BF',
    liveryId: 'CR450BF',
    pattern: /^CR450BF/u,
    tile: '#cd0f1b',
    band: '#000000',
    glyph: '#ffffff',
    icon: 'directions_railway_2',
  },
  {
    // 复兴号智能动车组「瑞龙智行」：银灰底、朱红飘带、金色标识。
    name: 'CR400AF-Z 瑞龙智行',
    liveryId: 'CR400AF-Z',
    pattern: /^CR400AF-?[ABG]?Z/u,
    tile: '#d6d9dc',
    band: '#d21f2e',
    glyph: '#d4af37',
    icon: 'directions_railway_2',
  },
  {
    // 复兴号智能动车组「龙凤呈祥」：银灰底、故宫红、祥龙黄；与普通 CR400BF 金凤凰区分。
    name: 'CR400BF-Z 龙凤呈祥',
    liveryId: 'CR400BF-Z',
    pattern: /^CR400BF-?[ABG]?Z/u,
    tile: '#d9dde0',
    band: '#b01c2e',
    glyph: '#d4af37',
    icon: 'directions_railway_2',
  },
  {
    name: 'CR400AF',
    liveryId: 'CR400AF',
    pattern: /^CR400AF/u,
    tile: '#dbdee1',
    band: '#cd0f1b',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    name: 'CR400BF',
    liveryId: 'CR400BF',
    pattern: /^CR400BF/u,
    tile: '#f4f4f4',
    band: '#ac710a',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    name: 'CR300AF',
    liveryId: 'CR300AF',
    pattern: /^CR300AF/u,
    tile: '#d0e4fb',
    band: '#cd0f1b',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    name: 'CR300BF',
    liveryId: 'CR300BF',
    pattern: /^CR300BF/u,
    tile: '#d0e4fb',
    band: '#ac710a',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    name: 'CRH380',
    liveryId: 'CRH380',
    pattern: /^CRH380/u,
    tile: '#dbe0e1',
    band: '#013e97',
    glyph: '#000000',
    icon: 'directions_railway_2',
  },
  {
    name: 'CRH3A / CJ6',
    pattern: /^(?:CRH3A|CJ[16](?!\d)|CRH6)/u,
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
    // 老中铁路澜沧号；不带 L 的 CR200J3-B 还包括大量国内车组。
    name: '澜沧号 LCR200J3-B',
    liveryId: 'LCR200J3-B',
    pattern: LANCANG_PATTERN,
    tile: '#f4f4f4',
    band: '#ce1126',
    glyph: '#002868',
    icon: 'directions_railway',
  },
  {
    name: 'CR220J',
    liveryId: 'CR220J',
    pattern: /^CR220J/u,
    tile: '#f4f4f4',
    band: '#000000',
    glyph: '#32c5c7',
    icon: 'directions_railway',
  },
  {
    // CR200J 1/2/3 型的 -C/-D 改进型：绿底 + 红裙 + 白车标。
    name: 'CR200J C/D 型',
    liveryId: 'CR200J-C',
    pattern: /^CR200J[0-9]?-?[CD]/u,
    tile: '#08803e',
    band: '#cd0f1b',
    glyph: '#ffffff',
    icon: 'directions_railway',
  },
  {
    name: 'CR200J',
    liveryId: 'CR200J',
    pattern: /^CR200J/u,
    tile: '#12a719',
    band: '#000000',
    glyph: '#f5d000',
    icon: 'directions_railway',
  },
  {
    name: '25T 白皮',
    liveryId: '25T',
    pattern: /^25T/u,
    tile: '#f4f4f4',
    band: '#db050f',
    glyph: '#092f67',
    icon: 'directions_subway',
  },
  {
    name: '25K 蓝皮',
    liveryId: '25K',
    pattern: /^25K/u,
    tile: '#195cc1',
    band: '#db050f',
    glyph: '#ffffff',
    icon: 'directions_subway',
  },
  {
    name: '25G 红皮',
    liveryId: '25G',
    pattern: /^25G/u,
    tile: '#f4f4f4',
    band: '#ec6941',
    glyph: '#bf1f06',
    icon: 'directions_subway',
  },
  {
    name: '绿皮',
    liveryId: '25B',
    pattern: /^(?:25B|19T|22B|(?:18|22)(?![0-9A-Z]))/u,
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
// 车次、车组、铁路漫游共用；兼容 rail.re 省略连字符的车组号。
const SPECIAL_LIVERY_BY_UNIT = {
  // 京张高铁冬奥「瑞雪迎春」：共 1 列；同型 CR400BF-C-5144/5145 仍是金凤凰。
  CR400BFC5162: {
    name: '瑞雪迎春 冬奥',
    liveryId: 'CR400BF-C-5162',
    tile: '#f4f4f4',
    band: '#4fa8d8',
    glyph: '#1f6fa8',
    icon: 'directions_railway',
  },
  // 杭州亚运「润泽江南」：CR400BF-Z-0524，共 1 列，虹韵紫底 + 深紫裙 + 白车标。
  CR400BFZ0524: {
    name: '虹韵紫 亚运',
    liveryId: 'CR400BF-Z-0524',
    tile: '#7b4fa8',
    band: '#5e3a8c',
    glyph: '#ffffff',
    icon: 'directions_railway_2',
  },
};
// 港铁「动感号」：CRH380A-0251~0259（9 列），银色底 + 红头橙波浪。按车号段匹配。
const VIBRANT_EXPRESS_LIVERY = {
  name: '动感号',
  liveryId: 'CRH380A-MTR',
  tile: '#d9dde0',
  band: '#e4572e',
  glyph: '#000000',
  icon: 'directions_railway_2',
};
const DEFAULT_TRAIN_LIVERY = {
  name: '雨城通',
  tile: '#f4f4f4',
  band: '#168f78',
  glyph: '#0e8384',
  icon: 'directions_subway',
};

// 只在没有专属图标时按实际车次字头回退，不把车次等级当作实测速度。
const TRAIN_ICON_BY_PREFIX = {
  X: 'CR450AF',
  G: 'CR400AF',
  T: 'CRH1',
  K: 'CRH1',
  C: 'CRH2A',
  S: 'CRH6',
  D: 'CR200J',
  Z: '25T',
  N: '25K',
  V: '25G',
};

// RailGo 配属库 2026-12-27：交路常写 CR200J-xxxx，不含厂型与代号。
// 仅使用档案中能唯一确定涂装的短号；7001 / 8001 在 A、C 间重号，不能推断。
const CR200J_IMPROVED_SERIALS = [
  [501, 504],
  [1087, 1092],
  [1111, 1144],
  [2085, 2127],
  [2801, 2838],
  [5019, 5079],
  [6022, 6075],
  [7002, 7002],
  [8002, 8002],
];

function cr200jIcon(model, unit, trainCode) {
  // 没有交路时，只有 3-B 且为 D87/D88 才按跨国版处理。
  const id = unit || model;
  if (/^CR200J3-?B$/u.test(model) && /^D8[78]$/u.test(trainCode) && !unit) return 'CR200J3-B';
  const serial = /^CR200J-?(\d{4})$/u.exec(id)?.[1];
  const explicitModel = /^CR200J(?:S|[1-3]?-?[A-Z])/u;
  const type = explicitModel.test(model) ? model : unit;
  if (/^CR200JS/u.test(type)) return 'CR200JS';
  if (/^CR200J[1-3]?-?[CD]/u.test(type)) return 'CR200J-C';
  if (serial && !explicitModel.test(type)) {
    const number = Number(serial);
    if (number >= 2901 && number <= 2903) return 'CR200JS';
    if (CR200J_IMPROVED_SERIALS.some(([lo, hi]) => number >= lo && number <= hi)) return 'CR200J-C';
  }
  return 'CR200J';
}

function modelIcon(model, unit, trainCode, livery) {
  // 昆明配属的 4004/4005 是跨国版，不能将所有国铁 3-B 都视为跨国版。
  if (CROSS_BORDER_UNIT_PATTERN.test(unit || model)) return 'CR200J3-B';
  if (CJ1_UNIT_PATTERN.test(unit || model) || /^CJ1(?!\d)/u.test(model)) return 'CJ1';
  if (LANCANG_PATTERN.test(model)) return 'LCR200J3-B';
  if (/^CR200J/u.test(model)) return cr200jIcon(model, unit, trainCode);
  if (/^(?:CRH6|CJ6(?!\d))/u.test(model)) return 'CRH6';
  if (/^CRH(?:1|2[GE]|3[AC]|5E)/u.test(model)) return 'CRH1';
  if (/^CRH(?:2[AC]|5[AG])/u.test(model)) return 'CRH2A';
  return livery?.liveryId;
}

// 12306 的 train_style 可能含附加信息（如 CRH2E_642），选图只看前面的车型。
function cardModelKey(carType) {
  return textValue(carType).toUpperCase().replace(/\s+/gu, '').split('_', 1)[0];
}

// 复兴号智能动车组不只以 Z 结尾：S 为智能 2.0，X 为智能 3.0，另有 AX/AS/BS/GS/GX/EX/AE 等编组或卧铺型。
// 按车型族归到 AF-Z / BF-Z 的智能涂装；C 型普通车组（5144/5145 金凤凰）和 J 型检测车保留原回退。
const CR400_INTELLIGENT_SUFFIXES = new Map([
  ['AF', new Set(['C', 'Z', 'AZ', 'BZ', 'S', 'AS', 'BS', 'AE', 'X', 'AX', 'EX'])],
  ['BF', new Set(['Z', 'AZ', 'BZ', 'GZ', 'S', 'AS', 'BS', 'GS', 'X', 'AX', 'GX', 'BX'])],
]);

function cr400IntelligentFamily(model) {
  // 兼容 CR400BF-GX-5464、CR400BFGX5464 和 12306 的附加后缀；去掉连字符后提取车型字母段。
  const compact = textValue(model).toUpperCase().replaceAll('-', '');
  const match = /^CR400(AF|BF)([A-Z]+)(?:\d.*)?$/u.exec(compact);
  return match && CR400_INTELLIGENT_SUFFIXES.get(match[1])?.has(match[2]) ? match[1] : '';
}

// 不用经停、查询当天或模糊活动日期推测专列。始发日与首末站均取自整趟车。
function isArknightsRun(code, date, stops, runs) {
  if (!runs?.length || !date || !stops?.length) return false;
  const first = stops[0].station;
  const last = stops.at(-1).station;
  const route =
    (first === '广州白云' && last === '深圳东') || (first === '深圳东' && last === '广州白云');
  return route && runs.some((run) => run.code === code && run.from <= date && date <= run.to);
}

/** 车次、车组及漫游统一选图：特殊车组 → 车型 → 字头；色板独立保留。 */
export function resolveTrainLiveryForCard({
  carType = '',
  trainCode = '',
  unit = '',
  date,
  stops,
  arknightsRuns,
} = {}) {
  const car = cardModelKey(carType);
  const code = textValue(trainCode).toUpperCase();
  const id = textValue(unit).toUpperCase().replace(/\s+/gu, '');
  const unitKey = id || car;
  const special =
    SPECIAL_LIVERY_BY_UNIT[unitKey.replaceAll('-', '')] ??
    (VIBRANT_EXPRESS_PATTERN.test(unitKey) ? VIBRANT_EXPRESS_LIVERY : undefined);
  // 车型栏缺失或只有系列名时，用交路补全子型；不让短号盖过明确的 A/B/C/D 等型号。
  let model = car;
  let byModel = TRAIN_LIVERY_BY_MODEL.find((entry) => entry.pattern.test(model));
  const hasSubseries = /^CR400[AB]F$/u.test(car) && id.startsWith(car);
  if (id && (!byModel || LANCANG_PATTERN.test(id) || hasSubseries)) {
    model = id;
    byModel = TRAIN_LIVERY_BY_MODEL.find((entry) => entry.pattern.test(model));
  }
  const intelligentFamily = cr400IntelligentFamily(model);
  const modelLivery =
    intelligentFamily === 'AF'
      ? liveryByName.get('CR400AF-Z 瑞龙智行')
      : intelligentFamily === 'BF'
        ? liveryByName.get('CR400BF-Z 龙凤呈祥')
        : byModel;
  const livery = special ?? modelLivery ?? TRAIN_LIVERY_BY_PREFIX[code[0]] ?? DEFAULT_TRAIN_LIVERY;
  let liveryId =
    special?.liveryId ?? modelIcon(model, id, code, modelLivery) ?? TRAIN_ICON_BY_PREFIX[code[0]];
  if (
    byModel?.liveryId === '25T' &&
    !special &&
    (/^25T-(?:ARKNIGHTS|明日方舟)$/u.test(model) ||
      isArknightsRun(code, date, stops, arknightsRuns))
  ) {
    liveryId = '25T-arknights';
  }
  return {
    tile: livery.tile,
    band: livery.band,
    glyph: livery.glyph,
    icon: livery.icon,
    ...(liveryId ? { liveryId } : {}),
    color: livery.band === '#000000' ? livery.tile : livery.band,
  };
}

function railwayCard({
  icon,
  title,
  eyebrow,
  color = '#168F78',
  iconTile,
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
    ...(iconTile
      ? {
          iconTile: {
            tile: iconTile.tile,
            band: iconTile.band,
            glyph: iconTile.glyph,
            icon: iconTile.icon,
            ...(iconTile.liveryId ? { liveryId: iconTile.liveryId } : {}),
          },
        }
      : {}),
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
      // revisions(rvlimit=1) 只用来拿「整页最后编辑时间」作选段日期的降级，响应约多 150B。
      prop: 'extracts|pageimages|info|categories|pageprops|revisions',
      rvprop: 'ids|timestamp',
      rvlimit: '1',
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
    let imageCaptureDate = '';
    let imageCaptureDateSource = '';
    let imageCaptureDateType = '';
    if (pageImage) {
      try {
        const meta = await requestQiuwenImageInfo(ctx, pageImage);
        artist = meta.artist;
        license = meta.license;
        imageUpdatedAt = meta.timestamp;
        imageCaptureDate = meta.captureDate;
        imageCaptureDateSource = meta.captureDateSource;
        imageCaptureDateType = meta.captureDateType;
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
        imageCaptureDate,
        imageCaptureDateSource,
        imageCaptureDateType,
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
      iiprop: 'extmetadata|metadata|commonmetadata|timestamp',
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
    ...parseQiuwenCaptureMetadata(info),
  };
}

// ---------------------------------------------------------------------------
// 求闻百科：选段「自 X 起未变」与多图随机（2026-12-03）
//
// 现存问题：卡片上的「百科选段更新」用的是 page.touched（页面缓存刷新时间），
// 页面任何位置编辑/刷新都会推进它，和用户看到的简介无关。这里改为：
// - 拉首段历史（rvsection=0，一次最多 50 个修订）按「连续未变」找起点；
// - 源文本相同的组边界再用 action=parse&oldid 渲染校验一次，处理繁简/模板导致的
//   「源文本变了但显示没变」（上海虹桥站实测需要）；
// - 拿不到历史时按「页面最后编辑 → touched」逐级降级，文案明确语义。
// ---------------------------------------------------------------------------

/** 解码 segment 0 HTML 里常见的字符实体（够用于比对简介，不追求完整 HTML5 实体表）。 */
function decodeQiuwenHtmlEntities(source) {
  return textValue(source)
    .replace(/&#(\d+);/gu, (_match, code) => {
      const value = Number(code);
      return Number.isFinite(value) && value > 0 && value <= 0x10ffff
        ? String.fromCodePoint(value)
        : '';
    })
    .replace(/&#x([0-9a-f]+);/giu, (_match, code) => {
      const value = Number.parseInt(code, 16);
      return Number.isFinite(value) && value > 0 && value <= 0x10ffff
        ? String.fromCodePoint(value)
        : '';
    })
    .replace(/&nbsp;/gu, ' ')
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&apos;|&#39;/gu, "'");
}

/**
 * 把某版本的首段 wikitext 归一化成可跨版本比较的纯文本。
 * 只用于「版本之间是否相同」的判断，不要求和 TextExtracts 的输出逐字一致；
 * 需要精确渲染口径时走 action=parse&oldid。
 */
function normalizeQiuwenLeadSource(content) {
  let text = textValue(content);
  if (!text) {
    return '';
  }
  text = text.replace(/<!--[\s\S]*?-->/gu, ' ');
  text = text.replace(/<ref\b[^>]*\/>/giu, ' ');
  text = text.replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/giu, ' ');
  // 模板可能嵌套：有限次剥掉最内层占位，避免一次正则处理不干净。
  for (let round = 0; round < 6; round += 1) {
    const next = text.replace(/\{\{[^{}]*\}\}/gu, ' ');
    if (next === text) {
      break;
    }
    text = next;
  }
  text = text.replace(/\[\[(?:File|Image|文件|图像|圖片|档案):[^\]]*\]\]/giu, ' ');
  text = text.replace(/\[\[[^\]|]*\|([^\]]*)\]\]/gu, '$1');
  text = text.replace(/\[\[([^\]]*)\]\]/gu, '$1');
  text = text.replace(/\[https?:\/\/[^\s\]]+\s*([^\]]*)\]/gu, '$1');
  text = text.replace(/'''''?/gu, '');
  text = text.replace(/<[^>]+>/gu, ' ');
  text = text.replace(/^=+\s*|\s*=+$/gmu, ' ');
  text = text.replace(/\[[^\]]*\]/gu, ' ');
  text = text.replace(/\s+/gu, ' ').trim();
  return text;
}

/** 从 action=parse&section=0 的 HTML 里拼出首段纯文本（只取 <p>，与 TextExtracts 口径一致）。 */
function plainTextFromParsedIntro(html) {
  // 首段章节里可能混入信息框/导航盒/注释样式；TextExtracts 的 extracts 不含这些，先剔掉。
  const source = textValue(html)
    .replace(/<table\b[\s\S]*?<\/table>/giu, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/giu, ' ')
    .replace(/<script\b[\s\S]*?<\/script>/giu, ' ')
    .replace(/<figure\b[\s\S]*?<\/figure>/giu, ' ')
    .replace(/<div\b[^>]*(?:hatnote|ambox|metadata|navbox|mbox)[^>]*>[\s\S]*?<\/div>/giu, ' ');
  const paragraphs = source.match(/<p\b[^>]*>[\s\S]*?<\/p>/giu) ?? [];
  if (!paragraphs.length) {
    return '';
  }
  return buildStationIntro(
    decodeQiuwenHtmlEntities(
      // 行内标签（链接/加粗/引用角标）直接去掉，不要留空格：TextExtracts 的 extracts
      // 是「北京南站位于北京市」而不是「北京南站 位于 北京市」。
      paragraphs
        .map((block) => block.replace(/<br\s*\/?>/giu, ' ').replace(/<[^>]+>/gu, ''))
        .join('\n')
        .replace(/\s+/gu, ' ')
        .trim(),
    ),
  );
}

/** 拉某页面的首段历史（rvsection=0），最多 QIUWEN_HISTORY_PAGE_LIMIT 页（每页 50 个修订）。 */
async function requestQiuwenStationHistory(ctx, title) {
  const revisions = [];
  let continueToken = '';
  for (let page = 0; page < QIUWEN_HISTORY_PAGE_LIMIT; page += 1) {
    const payload = await fetchUpstreamJson({
      url: buildUpstreamUrl(`${ctx.rail.qiuwenBase}/api.php`, '', {
        action: 'query',
        titles: title,
        prop: 'revisions',
        rvprop: 'ids|timestamp|size|content',
        rvslots: 'main',
        rvsection: '0',
        rvlimit: '50',
        rvdir: 'older',
        ...(continueToken ? { rvcontinue: continueToken } : {}),
        format: 'json',
        formatversion: '2',
      }),
      timeoutMs: ctx.rail.timeoutMs,
      fetchImpl: ctx.fetchImpl,
    });
    if (payload?.error) {
      throw new Error(textValue(payload.error.info) || '求闻百科历史版本返回错误');
    }
    const pageData = payload?.query?.pages?.[0];
    const batch = Array.isArray(pageData?.revisions) ? pageData.revisions : [];
    for (const revision of batch) {
      const revid = Number(revision?.revid);
      if (!Number.isFinite(revid) || revid <= 0) {
        continue;
      }
      revisions.push({
        revid,
        timestamp: textValue(revision?.timestamp),
        content: textValue(revision?.slots?.main?.content ?? revision?.content),
      });
    }
    continueToken = textValue(payload?.continue?.rvcontinue);
    if (!continueToken || batch.length === 0) {
      break;
    }
  }
  return revisions;
}

/** 渲染某个历史版本的首段，返回与当前简介同口径的纯文本（用于边界校验）。 */
async function requestQiuwenParsedIntro(ctx, revid) {
  const payload = await fetchUpstreamJson({
    url: buildUpstreamUrl(`${ctx.rail.qiuwenBase}/api.php`, '', {
      action: 'parse',
      oldid: String(revid),
      prop: 'text|revid',
      section: '0',
      format: 'json',
      formatversion: '2',
    }),
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  if (payload?.error) {
    throw new Error(textValue(payload.error.info) || '求闻百科历史版本渲染返回错误');
  }
  return plainTextFromParsedIntro(payload?.parse?.text);
}

/**
 * 计算「用户当前看到的选段自何时起未变」。
 *
 * 返回 { excerptSince, method, lastrevid, checkedAt }：
 * - method='rendered'：用历史版本渲染校验过，最精确；
 * - method='source'：只做了首段源文本连续比对（文案用「至少自」）；
 * - method='lastrevid' / 'touched'：历史拿不到时的降级（页面最后编辑 / 页面刷新）。
 */
async function computeQiuwenExcerptSince(ctx, { page, currentIntro }) {
  const checkedAt = new Date(ctx.clock()).toISOString();
  const lastrevid = Number(page?.lastrevid) || 0;
  const fallback = {
    excerptSince: textValue(page?.revisions?.[0]?.timestamp),
    method: 'lastrevid',
    lastrevid,
    checkedAt,
  };
  if (!currentIntro) {
    return { ...fallback, method: 'touched' };
  }
  try {
    const revisions = await requestQiuwenStationHistory(ctx, page.title);
    if (!revisions.length) {
      throw new Error('历史版本为空');
    }
    // 按首段源文本分组，新→旧；同组内显示选段视为相同。
    // 每组记录 newest（组内最新版本）与 earliest（组内最早版本）：
    // - 校验边界时 parse newest（这个版本开始进入这一组，能否代表「显示选段未变」）；
    // - 校验通过后可以把 since 前推到 earliest。
    const groups = [];
    for (const revision of revisions) {
      const normalized = normalizeQiuwenLeadSource(revision.content);
      if (!normalized) {
        continue;
      }
      const last = groups[groups.length - 1];
      if (last && last.normalized === normalized) {
        last.earliest = revision;
      } else {
        groups.push({ normalized, newest: revision, earliest: revision });
      }
    }
    if (!groups.length) {
      throw new Error('首段历史为空');
    }
    let since = groups[0].earliest;
    let method = 'source';
    let parsedCount = 0;
    // 先验证「当前组最早版本」的渲染选段：相同则口径从 source 升级为 rendered。
    try {
      parsedCount += 1;
      const rendered = await requestQiuwenParsedIntro(ctx, groups[0].earliest.revid);
      if (rendered && rendered === currentIntro) {
        method = 'rendered';
      } else {
        // 当前组最早版本渲染出来都不是同一段简介（模板漂移等）：保持保守的 source 口径，不再往前推。
        return {
          excerptSince: textValue(since.timestamp),
          method,
          lastrevid,
          checkedAt,
        };
      }
    } catch (error) {
      ctx.logger?.warn?.('求闻选段历史渲染校验失败：', error?.message ?? error);
      return {
        excerptSince: textValue(since.timestamp),
        method,
        lastrevid,
        checkedAt,
      };
    }
    // 历史更早的组：parse 该组「最新版本」，和当前简介逐字比较；相同才把 since 前推到该组最早版本。
    for (let index = 1; index < groups.length; index += 1) {
      if (parsedCount >= QIUWEN_PARSE_CHECK_LIMIT) {
        break;
      }
      const group = groups[index];
      let rendered = '';
      parsedCount += 1;
      try {
        rendered = await requestQiuwenParsedIntro(ctx, group.newest.revid);
      } catch (error) {
        ctx.logger?.warn?.('求闻选段历史渲染校验失败：', error?.message ?? error);
        break;
      }
      if (!rendered || rendered !== currentIntro) {
        break;
      }
      since = group.earliest;
    }
    return {
      excerptSince: textValue(since.timestamp),
      method,
      lastrevid,
      checkedAt,
    };
  } catch (error) {
    ctx.logger?.warn?.('求闻选段历史获取失败，按页面编辑时间降级：', error?.message ?? error);
    return fallback;
  }
}

/** generator=images 的单张文件页 → 内部照片元数据；缺必要字段返回 null。 */
function mapQiuwenPhotoEntry(entry) {
  const title = textValue(entry?.title);
  const info = Array.isArray(entry?.imageinfo) ? entry.imageinfo[0] : null;
  if (!title || !info) {
    return null;
  }
  const fileName = title.replace(/^File:/iu, '').trim();
  const thumbUrl = textValue(info.thumburl || info.url);
  if (!fileName || !thumbUrl) {
    return null;
  }
  return {
    fileName,
    title,
    thumbUrl,
    descriptionUrl: textValue(info.descriptionurl),
    width: Number(info.width) || 0,
    height: Number(info.height) || 0,
    mime: textValue(info.mime).toLowerCase(),
    size: Number(info.size) || 0,
    categories: (Array.isArray(entry?.categories) ? entry.categories : [])
      .map((item) => textValue(item?.title))
      .filter(Boolean),
  };
}

/** 照片过滤：只要位图、够大、比例正常、标题/分类不含图标/地图/标志等关键词。 */
export function filterQiuwenPhotos(photos) {
  const seen = new Set();
  const result = [];
  for (const photo of Array.isArray(photos) ? photos : []) {
    if (!photo?.fileName || !photo?.thumbUrl) {
      continue;
    }
    const lowerName = photo.fileName.toLowerCase();
    if (!/\.(?:jpe?g|png|webp)$/u.test(lowerName)) {
      continue;
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(photo.mime)) {
      continue;
    }
    if (photo.width < QIUWEN_PHOTO_MIN_WIDTH || photo.height < QIUWEN_PHOTO_MIN_HEIGHT) {
      continue;
    }
    const ratio = photo.height > 0 ? photo.width / photo.height : 0;
    if (ratio < QIUWEN_PHOTO_MIN_RATIO || ratio > QIUWEN_PHOTO_MAX_RATIO) {
      continue;
    }
    const categoryText = photo.categories.join(' ');
    const haystack = `${lowerName} ${categoryText}`.toLowerCase();
    if (QIUWEN_PHOTO_BLOCKED_KEYWORDS.some((keyword) => haystack.includes(keyword))) {
      continue;
    }
    if (QIUWEN_PHOTO_BLOCKED_CATEGORIES.some((category) => categoryText.includes(category))) {
      continue;
    }
    const dedupeKey = `${photo.thumbUrl}|${photo.width}x${photo.height}:${photo.size}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    result.push(photo);
  }
  return result;
}

/** 照片相关度打分：分类含站名 +2、含站体/站台/大厅等 +1、含公交/地铁/车票等 -1。 */
export function scoreQiuwenPhoto(photo) {
  const categoryText = (Array.isArray(photo?.categories) ? photo.categories : []).join(' ');
  let score = 0;
  if (photo?.stationName && categoryText.includes(photo.stationName)) {
    score += 2;
  }
  if (
    /Platform|Concourse|Interior|Entrance|Square|Hall|Building|Station|站台|站房|大厅|广场|候车/iu.test(
      categoryText,
    )
  ) {
    score += 1;
  }
  if (/Bus|Coach|Metro|Route|Ticket|公交|地铁|车票|汽车站/iu.test(categoryText)) {
    score -= 1;
  }
  return score;
}

/** FNV-1a 32 位，用于「站名 + 日期」的稳定随机。 */
function qiuwenPhotoSeed(text) {
  let hash = 0x811c9dc5;
  for (const char of textValue(text)) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 从过滤后的照片池里按 seed 稳定选一张：优先相关度 ≥1 的池子，池子为空时退回全部。
 * 导出供测试直接验证「同 seed 同图 / 不同日期轮换」。
 */
export function selectQiuwenPhoto(photos, seedText) {
  const list = Array.isArray(photos) ? photos.filter(Boolean) : [];
  if (!list.length) {
    return null;
  }
  const preferred = list.filter((photo) => scoreQiuwenPhoto(photo) >= 1);
  const pool = preferred.length ? preferred : list;
  const index = qiuwenPhotoSeed(seedText) % pool.length;
  return pool[index] ?? null;
}

/**
 * 同一天同站的照片轮换池：按 seed 从候选池里稳定取 count 张且不重复。
 * 这样同一天多次查询会按 0→1→2…轮换，而不是永远同一张；跨天 seed 变化重新洗牌。
 */
export function selectQiuwenPhotoPool(photos, seedText, count) {
  const list = Array.isArray(photos) ? photos.filter(Boolean) : [];
  if (!list.length) {
    return [];
  }
  const preferred = list.filter((photo) => scoreQiuwenPhoto(photo) >= 1);
  const pool = preferred.length ? preferred : list;
  const size = Math.min(pool.length, Math.max(1, Math.floor(Number(count) || 1)));
  const start = qiuwenPhotoSeed(seedText) % pool.length;
  const result = [];
  for (let index = 0; index < size; index += 1) {
    result.push(pool[(start + index) % pool.length]);
  }
  return result;
}

/** 取「站名+北京日期」当天的下一张照片序号；同一天多次调用按 0,1,2…循环。 */
function takeNextStationPhotoSlot(name, dateKey, slotCount) {
  const key = `${name}|${dateKey}`;
  const current = stationPhotoSlotCursor.get(key) ?? 0;
  stationPhotoSlotCursor.set(key, current + 1);
  trimMediaCache(stationPhotoSlotCursor, 500);
  return slotCount > 0 ? current % slotCount : 0;
}

/** 冷加载已经下载了当天第 0 张，把游标推到 1，下一次查询轮换到第 1 张。 */
function markStationPhotoSlotLoaded(name, dateKey, loadedSlot) {
  const key = `${name}|${dateKey}`;
  const next = Math.max(0, Number(loadedSlot) + 1);
  const current = stationPhotoSlotCursor.get(key) ?? 0;
  stationPhotoSlotCursor.set(key, Math.max(current, next));
}

async function requestQiuwenPhotoList(ctx, title) {
  const payload = await fetchUpstreamJson({
    url: buildUpstreamUrl(`${ctx.rail.qiuwenBase}/api.php`, '', {
      action: 'query',
      titles: title,
      generator: 'images',
      gimlimit: '500',
      prop: 'imageinfo|categories',
      iiprop: 'url|size|mime',
      iiurlwidth: '640',
      cllimit: 'max',
      format: 'json',
      formatversion: '2',
    }),
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  if (payload?.error) {
    throw new Error(textValue(payload.error.info) || '求闻百科图片列表返回错误');
  }
  const pages = Array.isArray(payload?.query?.pages) ? payload.query.pages : [];
  const photos = pages
    .map((entry) => mapQiuwenPhotoEntry(entry))
    .filter(Boolean)
    .map((photo) => ({ ...photo, stationName: '' }));
  return filterQiuwenPhotos(photos);
}

/** 照片列表缓存（按条目名 7 天），失败不缓存，下一次再试。 */
async function loadQiuwenPhotoList(ctx, title, stationName) {
  const key = textValue(title);
  if (!key) {
    return [];
  }
  const now = ctx.clock();
  const cached = stationPhotoListCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.photos.map((photo) => ({ ...photo, stationName }));
  }
  const photos = await requestQiuwenPhotoList(ctx, key);
  stationPhotoListCache.set(key, {
    expiresAt: now + QIUWEN_PHOTO_LIST_TTL_MS,
    photos: photos.map((photo) => ({ ...photo, stationName: '' })),
  });
  return photos.map((photo) => ({ ...photo, stationName }));
}

/** 选中照片的 data URI + 署名缓存（按站名+北京日期+当天序号 24 小时），同一天重复查询不再下载。 */
async function loadQiuwenPhotoChoice(ctx, stationName, photo, dateKey, slot = 0) {
  if (!photo) {
    return null;
  }
  // 同名站、沿线回退和不同条目可能共用站名；缓存必须绑定实际图片身份。
  const key = `${stationName}|${photo.fileName}|${photo.thumbUrl}|${dateKey}|${slot}`;
  const now = ctx.clock();
  const cached = stationPhotoChoiceCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  let value = null;
  try {
    const meta = await requestQiuwenImageInfo(ctx, photo.fileName);
    const image = await fetchUpstreamBytes({
      url: photo.thumbUrl,
      timeoutMs: ctx.rail.timeoutMs,
      fetchImpl: ctx.fetchImpl,
    });
    value = {
      imageDataUri: image.dataUri,
      // 许可逐图取，找不到时不要默认写 CC BY-SA 4.0（求闻图片许可分布 2.5/3.0/4.0/GFDL/PD）。
      imageCredit: `图 ${meta.artist || '求闻百科'}（${meta.license || '许可见文件页'}）`,
      imageUpdatedAt: meta.timestamp,
      imageCaptureDate: meta.captureDate,
      imageCaptureDateSource: meta.captureDateSource,
      imageCaptureDateType: meta.captureDateType,
      imageSourceUrl: photo.descriptionUrl,
      photoTitle: photo.fileName,
    };
  } catch (error) {
    ctx.logger?.warn?.(`车站多图选图失败（${photo.fileName}）：`, error?.message ?? error);
    return null;
  }
  stationPhotoChoiceCache.set(key, { expiresAt: now + QIUWEN_PHOTO_CHOICE_TTL_MS, value });
  if (stationPhotoChoiceCache.size > QIUWEN_PHOTO_CHOICE_LIMIT) {
    const oldest = stationPhotoChoiceCache.keys().next().value;
    stationPhotoChoiceCache.delete(oldest);
  }
  return value;
}

/**
 * 从车型字符串里提取「基础车型」：CR400BF-C → CR400BF、CRH6A-A → CRH6A。
 * 车组号（CRH3A-0302）不在这里猜车型条目，由 `resolveTrainCoverTarget` 的少量车组覆盖表处理。
 */
export function normalizeEmuModelKey(carType) {
  const text = textValue(carType).toUpperCase().replace(/\s+/gu, '');
  if (!text) {
    return '';
  }
  // CRH 系列有 1 位数字车型（CRH1/2/3/5/6、CRH380…），CR 系列是 3 位（CR400/CR300/CR200/CR220/CR450），
  // 所以数字位宽用 1-4，不能写成 2-4，否则 CRH3A / CRH6A 这类常见车型会匹配不到。
  const match = /(?:CRH|CR)\d{1,4}[A-Z]*(?:-[A-Z]+)?|CJ\d+[A-Z]?/u.exec(text);
  if (!match) {
    return '';
  }
  return match[0].replace(/-[A-Z]+$/u, '');
}

/** 普速客车车型：25T / 25K / 25G / 25B / 22B / 22 / 19T / 18。 */
export function normalizeCoachTypeKey(carType) {
  const text = textValue(carType).toUpperCase().replace(/\s+/gu, '');
  const match = TRAIN_COVER_COACH_PATTERN.exec(text);
  return match ? match[1] : '';
}

/** 车组号末尾数字（CR400BF-C-5162 → 5162、CRH380A-0253 → 0253），用于找同车组涂装照片。 */
function resolveTrainCoverUnitNumber(unit) {
  const match = /(\d{3,5})$/u.exec(textValue(unit).toUpperCase());
  return match ? match[1] : '';
}

/**
 * 解析车次 / 行程卡要用的百科封面匹配目标；返回 null 表示不加封面。
 *
 * 顺序：车组号覆盖（CJ1 的 0302/0502、动感号 0251–0259）→ 车型页面覆盖（澜沧号）→
 * 动车组车型 → 普速客车车型。车组卡不调用这里。
 */
export function resolveTrainCoverTarget(carType, unit = '') {
  const unitText = textValue(unit).toUpperCase();
  for (const override of TRAIN_COVER_UNIT_PAGE_OVERRIDES) {
    if (override.pattern.test(unitText)) {
      return {
        kind: 'page',
        cacheKey: `page:${override.pageTitle}`,
        pageTitle: override.pageTitle,
        unitNumber: resolveTrainCoverUnitNumber(unit),
      };
    }
  }
  const typeText = cardModelKey(carType);
  for (const override of TRAIN_COVER_MODEL_PAGE_OVERRIDES) {
    if (override.pattern.test(typeText)) {
      return {
        kind: 'page',
        cacheKey: `page:${override.pageTitle}`,
        pageTitle: override.pageTitle,
        unitNumber: resolveTrainCoverUnitNumber(unit),
      };
    }
  }
  const modelKey = normalizeEmuModelKey(carType);
  if (modelKey) {
    return {
      kind: 'emu',
      cacheKey: `emu:${modelKey}`,
      modelKey,
      unitNumber: resolveTrainCoverUnitNumber(unit),
    };
  }
  const coachKey = normalizeCoachTypeKey(carType);
  if (coachKey) {
    return { kind: 'coach', cacheKey: `coach:${coachKey}`, coachKey };
  }
  return null;
}

function emuModelWikiCandidates(modelKey) {
  const candidates = [modelKey, ...(EMU_MODEL_WIKI_ALIASES[modelKey] ?? [])];
  // 求闻百科的车型条目通常只到「系列」层级：CRH380AL/BL/BG → CRH380A/B；CRH2A/2G/6F/1E/5G → CRH2/6/1/5。
  // 先精确匹配，命中不了再退系列条目；长编组/高寒等子型号用同系列条目是合理近似。
  for (const pattern of [/^(CRH380[A-D])[A-Z]+$/u, /^(CRH[1-6])[A-Z]+$/u]) {
    const match = pattern.exec(modelKey);
    if (match) {
      candidates.push(match[1]);
    }
  }
  return [...new Set(candidates.filter(Boolean))];
}

function qiuwenTitleContainsModel(title, modelKey) {
  const normalized = textValue(title).toUpperCase().replace(/\s+/gu, '');
  const escaped = modelKey.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?:^|[^A-Z0-9])${escaped}(?![A-Z0-9])`, 'u').test(normalized);
}

/** 只接受明确的动车组车型条目：标题含车型关键字 + 「动车组」，排除消歧义/线路/车次。 */
function looksLikeEmuModelPageTitle(title, modelKey) {
  const text = textValue(title);
  if (!text || !qiuwenTitleContainsModel(text, modelKey)) {
    return false;
  }
  if (!/动车组|动车/u.test(text)) {
    return false;
  }
  return !/消歧义|车次|线路/u.test(text);
}

/** 普速客车车型条目：标题含车型关键字 + 「客车」，排除消歧义/线路/车次。 */
function looksLikeCoachModelPageTitle(title, coachKey) {
  const text = textValue(title);
  if (!text || !qiuwenTitleContainsModel(text, coachKey)) {
    return false;
  }
  if (!/客车/u.test(text)) {
    return false;
  }
  return !/消歧义|车次|线路/u.test(text);
}

function qiuwenModelTitlePriority(title) {
  let score = 0;
  if (/^(和谐号|复兴号|中国铁路)/u.test(title)) {
    score += 3;
  }
  if (/型|系列/u.test(title)) {
    score += 1;
  }
  return score;
}

async function searchQiuwenByKeyword(ctx, keyword) {
  const payload = await fetchUpstreamJson({
    url: buildUpstreamUrl(`${ctx.rail.qiuwenBase}/api.php`, '', {
      action: 'query',
      list: 'search',
      srsearch: keyword,
      srlimit: '8',
      format: 'json',
      formatversion: '2',
    }),
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  if (payload?.error) {
    throw new Error(textValue(payload.error.info) || '求闻百科车型搜索失败');
  }
  return (Array.isArray(payload?.query?.search) ? payload.query.search : [])
    .map((item) => textValue(item?.title))
    .filter(Boolean);
}

/** 按「车型 + 动车组」搜索求闻百科，返回最可信的车型条目标题；搜不到返回空串。 */
export async function searchQiuwenEmuModelTitle(ctx, modelKey) {
  for (const candidate of emuModelWikiCandidates(modelKey)) {
    const titles = await searchQiuwenByKeyword(ctx, `${candidate} 动车组`);
    const matched = titles
      .filter((title) => looksLikeEmuModelPageTitle(title, candidate))
      .sort((left, right) => qiuwenModelTitlePriority(right) - qiuwenModelTitlePriority(left));
    if (matched[0]) {
      return matched[0];
    }
  }
  return '';
}

/** 按「客车车型」搜索求闻百科（中国铁路25G型客车等）；搜不到返回空串。 */
export async function searchQiuwenCoachModelTitle(ctx, coachKey) {
  for (const keyword of [`${coachKey}型客车`, `${coachKey} 客车`]) {
    const titles = await searchQiuwenByKeyword(ctx, keyword);
    const matched = titles
      .filter((title) => looksLikeCoachModelPageTitle(title, coachKey))
      .sort((left, right) => qiuwenModelTitlePriority(right) - qiuwenModelTitlePriority(left));
    if (matched[0]) {
      return matched[0];
    }
  }
  return '';
}

async function searchQiuwenModelPageTitle(ctx, target) {
  if (target.kind === 'page') {
    return target.pageTitle;
  }
  if (target.kind === 'coach') {
    return searchQiuwenCoachModelTitle(ctx, target.coachKey);
  }
  return searchQiuwenEmuModelTitle(ctx, target.modelKey);
}

/** 车型/客车条目的页面元数据：主图、图片列表、条目链接（不含图片二进制）。 */
async function fetchQiuwenModelPage(ctx, pageTitle) {
  const payload = await fetchUpstreamJson({
    url: buildUpstreamUrl(`${ctx.rail.qiuwenBase}/api.php`, '', {
      action: 'query',
      titles: pageTitle,
      prop: 'pageimages|images|info|pageprops',
      piprop: 'thumbnail|name',
      pithumbsize: '640',
      imlimit: '500',
      inprop: 'url',
      ppprop: 'disambiguation',
      redirects: '1',
      format: 'json',
      formatversion: '2',
    }),
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  if (payload?.error) {
    throw new Error(textValue(payload.error.info) || '求闻百科车型条目返回错误');
  }
  const page = payload?.query?.pages?.[0];
  if (!page || page.missing || page.pageprops?.disambiguation !== undefined) {
    return null;
  }
  const mainThumbUrl = textValue(page.thumbnail?.source);
  if (!mainThumbUrl) {
    return null;
  }
  return {
    pageTitle: textValue(page.title) || pageTitle,
    pageImage: textValue(page.pageimage),
    mainThumbUrl,
    images: (Array.isArray(page.images) ? page.images : [])
      .map((item) => textValue(item?.title))
      .filter(Boolean),
    sourceUrl:
      textValue(page.fullurl) || `${ctx.rail.qiuwenBase}/wiki/${encodeURIComponent(pageTitle)}`,
  };
}

/** 只信明确的拍摄/创建字段，不将 EXIF DateTime（文件修改）误标成拍摄。 */
export function parseQiuwenCaptureMetadata(info) {
  const ext = info?.extmetadata ?? {};
  const candidates = [];
  // All original capture timestamps outrank creation/digitization dates, irrespective of container.
  for (const key of [
    'DateTimeOriginal',
    'DateTimeDigitized',
    'CreateDate',
    'DateCreated',
    'DateTime',
  ]) {
    candidates.push([`extmetadata.${key}`, ext[key]?.value]);
    if (key === 'DateTime') continue; // Raw EXIF DateTime is modification time.
    for (const kind of ['metadata', 'commonmetadata']) {
      const entries = Array.isArray(info?.[kind]) ? info[kind] : [];
      const entry = entries.find((item) => String(item?.name).toLowerCase() === key.toLowerCase());
      candidates.push([`${kind}.${key}`, entry?.value]);
    }
  }
  for (const [source, value] of candidates) {
    const date = normalizeQiuwenCaptureDate(value);
    if (date)
      return {
        captureDate: date,
        captureDateSource: source,
        captureDateType: source.includes('Original') ? 'capture' : 'creation',
      };
  }
  return { captureDate: '', captureDateSource: '', captureDateType: '' };
}

/** 保留拍摄地点的日历日期，不将带时区的拍摄时刻转换到北京时间。 */
export function normalizeQiuwenCaptureDate(value) {
  const raw = textValue(value)
    .replace(/<[^>]*>/gu, '')
    .trim();
  const match = /^(\d{4})[-:](\d{1,2})[-:](\d{1,2})(?:$|[T\s])/u.exec(raw);
  if (!match) return '';
  const result = `${match[1]}-${pad2(Number(match[2]))}-${pad2(Number(match[3]))}`;
  return dateKeyToUtc(result) === null ? '' : result;
}

function parseQiuwenImageMetadata(meta) {
  const strip = (value) =>
    textValue(value)
      .replace(/<[^>]*>/gu, '')
      .replace(/\s+/gu, ' ')
      .trim();
  return {
    artist: clipText(strip(meta?.Artist?.value ?? meta?.Credit?.value), 40),
    license: clipText(strip(meta?.LicenseShortName?.value ?? meta?.UsageTerms?.value), 24),
    captureDate: textValue(meta?.DateTimeOriginal?.value ?? meta?.DateTime?.value),
    captureDateSource: meta?.DateTimeOriginal?.value
      ? 'DateTimeOriginal'
      : meta?.DateTime?.value
        ? 'DateTime'
        : '',
  };
}

/** 指定文件页的缩略图 + 许可（用于车组号匹配到的特殊涂装照片）。 */
async function fetchQiuwenModelUnitImage(ctx, fileName) {
  const payload = await fetchUpstreamJson({
    url: buildUpstreamUrl(`${ctx.rail.qiuwenBase}/api.php`, '', {
      action: 'query',
      titles: `File:${fileName}`,
      prop: 'imageinfo',
      iiprop: 'url|extmetadata|metadata|commonmetadata|timestamp',
      iiurlwidth: '640',
      format: 'json',
      formatversion: '2',
    }),
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  const page = payload?.query?.pages?.[0];
  const info = page?.imageinfo?.[0];
  const thumbUrl = textValue(info?.thumburl || info?.url);
  if (!thumbUrl || page?.missing) {
    return null;
  }
  const meta = {
    ...parseQiuwenImageMetadata(info?.extmetadata),
    ...parseQiuwenCaptureMetadata(info),
  };
  const image = await fetchUpstreamBytes({
    url: thumbUrl,
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  return {
    imageDataUri: image.dataUri,
    imageCredit: `图 ${meta.artist || '求闻百科'}（${meta.license || '许可见文件页'}）`,
    imageUpdatedAt: textValue(info?.timestamp),
    imageCaptureDate: meta.captureDate,
    imageCaptureDateSource: meta.captureDateSource,
    imageCaptureDateType: meta.captureDateType,
    imageSourceUrl: textValue(info?.descriptionurl),
    photoTitle: fileName,
  };
}

/** 主图（pageimages）+ 许可署名，缓存按页面。 */
async function fetchQiuwenModelMainImage(ctx, pageData) {
  let artist = '';
  let license = '';
  let imageUpdatedAt = '';
  let imageCaptureDate = '';
  let imageCaptureDateSource = '';
  let imageCaptureDateType = '';
  if (pageData.pageImage) {
    try {
      const meta = await requestQiuwenImageInfo(ctx, pageData.pageImage);
      artist = meta.artist;
      license = meta.license;
      imageUpdatedAt = meta.timestamp;
      imageCaptureDate = meta.captureDate;
      imageCaptureDateSource = meta.captureDateSource;
      imageCaptureDateType = meta.captureDateType;
    } catch (error) {
      ctx.logger?.warn?.('车型封面授权信息获取失败：', error?.message ?? error);
    }
  }
  const image = await fetchUpstreamBytes({
    url: pageData.mainThumbUrl,
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  return {
    imageDataUri: image.dataUri,
    imageCredit: `图 ${artist || '求闻百科'}（${license || '许可见文件页'}）`,
    imageUpdatedAt,
    imageCaptureDate,
    imageCaptureDateSource,
    imageCaptureDateType,
    imageSourceUrl: '',
    photoTitle: '',
  };
}

/**
 * 车型封面（车次卡 / 行程卡）：
 * - 按 target 缓存页面元数据 7 天、查不到负缓存 24 小时；
 * - 有车组号时，优先在该条目照片列表里找「同一车组号」的照片（冬奥 5162、动感号 0253 等），
 *   找不到再退回条目主图；图片说明统一为「车型示意图：<条目名>（非本趟实拍）」。
 */
async function loadTrainModelMedia(ctx, carType, unit = '') {
  if (!ctx.rail?.trainMedia) {
    return null;
  }
  const target = resolveTrainCoverTarget(carType, unit);
  if (!target) {
    return null;
  }
  const now = ctx.clock();
  const pageKey = target.cacheKey;
  let pageData = trainModelMediaCache.get(pageKey);
  if (!pageData || pageData.expiresAt <= now) {
    if (isBreakerOpen(QIUWEN_TRAIN_UPSTREAM, now)) {
      return null;
    }
    const inflight = trainModelMediaInflight.get(pageKey);
    if (inflight) {
      pageData = await inflight;
    } else {
      const task = (async () => {
        try {
          const pageTitle = await searchQiuwenModelPageTitle(ctx, target);
          if (!pageTitle) {
            return {
              expiresAt: now + QIUWEN_TRAIN_MODEL_NEGATIVE_TTL_MS,
              value: null,
            };
          }
          const value = await fetchQiuwenModelPage(ctx, pageTitle);
          if (!value) {
            return {
              expiresAt: now + QIUWEN_TRAIN_MODEL_NEGATIVE_TTL_MS,
              value: null,
            };
          }
          recordBreakerSuccess(QIUWEN_TRAIN_UPSTREAM);
          return { expiresAt: now + QIUWEN_TRAIN_MODEL_TTL_MS, value };
        } catch (error) {
          recordBreakerFailure(QIUWEN_TRAIN_UPSTREAM, ctx.clock());
          ctx.logger?.warn?.(
            `车型百科条目获取失败（${target.cacheKey}）：`,
            error?.message ?? error,
          );
          return { expiresAt: now + QIUWEN_TRAIN_MODEL_NEGATIVE_TTL_MS, value: null };
        } finally {
          trainModelMediaInflight.delete(pageKey);
        }
      })();
      trainModelMediaInflight.set(pageKey, task);
      pageData = await task;
    }
    trainModelMediaCache.set(pageKey, pageData);
    trimMediaCache(trainModelMediaCache, 300);
  }
  const page = pageData?.value;
  if (!page) {
    return null;
  }
  // 同车组号照片优先（只对 4 位车组号/特殊涂装有意义）。
  if (target.unitNumber) {
    const matchedFile = page.images.find((fileTitle) =>
      textValue(fileTitle).includes(target.unitNumber),
    );
    if (matchedFile) {
      const fileName = matchedFile.replace(/^File:/iu, '').trim();
      const unitKey = `${page.pageTitle}|${fileName}`;
      let cached = trainModelUnitImageCache.get(unitKey);
      if (!cached || cached.expiresAt <= ctx.clock()) {
        const inflight = trainModelUnitImageInflight.get(unitKey);
        const task =
          inflight ??
          (async () => {
            try {
              const value = await fetchQiuwenModelUnitImage(ctx, fileName);
              return { expiresAt: ctx.clock() + QIUWEN_TRAIN_MODEL_TTL_MS, value };
            } catch (error) {
              ctx.logger?.warn?.(
                `车组号封面照片获取失败（${fileName}）：`,
                error?.message ?? error,
              );
              return { expiresAt: ctx.clock() + QIUWEN_TRAIN_MODEL_NEGATIVE_TTL_MS, value: null };
            } finally {
              trainModelUnitImageInflight.delete(unitKey);
            }
          })();
        if (!inflight) {
          trainModelUnitImageInflight.set(unitKey, task);
        }
        cached = await task;
        trainModelUnitImageCache.set(unitKey, cached);
        trimMediaCache(trainModelUnitImageCache, 300);
      }
      if (cached?.value?.imageDataUri) {
        return {
          ...cached.value,
          imageCaption: page.pageTitle,
          pageTitle: page.pageTitle,
          imageSourceUrl: cached.value.imageSourceUrl || page.sourceUrl,
        };
      }
    }
  }
  // 主图图片按页面缓存（避免每次车次查询都下载一次）。
  const mainKey = `main:${page.pageTitle}`;
  let cachedMain = trainModelUnitImageCache.get(mainKey);
  if (!cachedMain || cachedMain.expiresAt <= ctx.clock()) {
    try {
      const value = await fetchQiuwenModelMainImage(ctx, page);
      cachedMain = { expiresAt: ctx.clock() + QIUWEN_TRAIN_MODEL_TTL_MS, value };
    } catch (error) {
      ctx.logger?.warn?.(`车型主图下载失败（${page.pageTitle}）：`, error?.message ?? error);
      return null;
    }
    trainModelUnitImageCache.set(mainKey, cachedMain);
    trimMediaCache(trainModelUnitImageCache, 300);
  }
  if (!cachedMain?.value?.imageDataUri) {
    return null;
  }
  return {
    ...cachedMain.value,
    imageCaption: page.pageTitle,
    pageTitle: page.pageTitle,
    imageSourceUrl: page.sourceUrl,
  };
}

/** 给铁路漫游等外部模块用的车型封面（车次 / 行程卡），失败返回 null。 */
export async function loadTrainModelCoverForCarType({
  config,
  fetchImpl = fetch,
  logger,
  carType,
  unit = '',
} = {}) {
  const rail = resolveRailConfig(config);
  if (!rail.trainMedia) {
    return null;
  }
  try {
    const media = await loadTrainModelMedia(
      { rail, fetchImpl, logger, clock: Date.now },
      carType,
      unit,
    );
    if (!media?.imageDataUri) {
      return null;
    }
    return {
      imageDataUri: media.imageDataUri,
      imageCredit: [media.imageCredit, formatQiuwenImageDate(media).text]
        .filter(Boolean)
        .join(' · '),
      imageCaption: media.imageCaption,
      imageSourceUrl: media.imageSourceUrl || '',
      imageCaptureDate: media.imageCaptureDate || '',
      imageCaptureDateSource: media.imageCaptureDateSource || '',
      imageCaptureDateType: media.imageCaptureDateType || '',
      imageUpdatedAt: media.imageUpdatedAt || '',
      pageTitle: media.pageTitle,
      photoTitle: media.photoTitle || '',
    };
  } catch {
    return null;
  }
}

/** 求闻百科时间戳转北京时间日期；页面 touched 和图片 timestamp 都用这个格式。 */
export function formatQiuwenDate(value) {
  const raw = textValue(value);
  const dateOnly = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(raw);
  if (dateOnly) {
    return `${dateOnly[1]}-${pad2(Number(dateOnly[2]))}-${pad2(Number(dateOnly[3]))}`;
  }
  const stamp = Date.parse(raw);
  if (!Number.isFinite(stamp)) {
    return '';
  }
  const date = new Date(stamp + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** 图片日期优先 EXIF/创建元数据；无元数据才明确回退到文件上传/版本时间。 */
export function formatQiuwenImageDate(media) {
  const capture = formatQiuwenDate(media?.imageCaptureDate);
  if (capture) {
    return {
      text: `拍摄/创建 ${capture}`,
      type:
        media?.imageCaptureDateType === 'creation' ||
        (!media?.imageCaptureDateType &&
          textValue(media?.imageCaptureDateSource) &&
          !textValue(media?.imageCaptureDateSource).includes('Original'))
          ? 'creation'
          : 'capture',
      source: textValue(media?.imageCaptureDateSource),
    };
  }
  const uploaded = formatQiuwenDate(media?.imageUpdatedAt);
  if (uploaded) {
    return { text: `上传/版本 ${uploaded}`, type: 'upload', source: 'imageinfo.timestamp' };
  }
  return { text: '', type: '', source: '' };
}

function buildMediaUpdatedText(media) {
  const parts = [];
  const method = textValue(media?.excerptSinceMethod);
  const excerptDate = formatQiuwenDate(media?.excerptSince);
  const pageDate = formatQiuwenDate(media?.pageUpdatedAt);
  const imageDate = formatQiuwenImageDate(media).text;
  if (excerptDate && (method === 'rendered' || method === 'source')) {
    // rendered=已经用历史版本渲染校验过；source=只比了首段源文本，用「至少自」不误导。
    parts.push(
      method === 'rendered' ? `选段自 ${excerptDate} 起未变` : `选段至少自 ${excerptDate} 起未变`,
    );
  } else if (excerptDate && method === 'lastrevid') {
    parts.push(`页面最后编辑 ${excerptDate}`);
  } else if (pageDate) {
    // touched 是页面缓存刷新时间，语义必须写清楚，不能写成「选段更新」。
    parts.push(`百科页更新 ${pageDate}`);
  }
  if (imageDate) {
    parts.push(imageDate);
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

async function fetchStationMedia(ctx, station, { coverOnly = false } = {}) {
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
  const now = ctx.clock();
  const dateKey = beijingDateKey(now);
  const intro = buildStationIntro(page.extract);
  const sourceUrl =
    textValue(page.fullurl) ||
    `${ctx.rail.qiuwenBase}/wiki/${encodeURIComponent(pageTitle || name)}`;
  let image = {
    imageDataUri: '',
    imageCredit: '',
    imageUpdatedAt: '',
    imageSourceUrl: '',
    photoTitle: '',
    photoChoiceDate: '',
    photoSlot: 0,
  };
  let photoPool = [];
  // 1) 车站卡多图：每天每站按「站名+北京日期」稳定取一组照片（默认 3 张），
  //    同一天多次查询按序号轮换，跨天重新洗牌；封面/漫游卡不走多图。
  if (!coverOnly && ctx.rail.stationPhotos) {
    try {
      photoPool = await loadQiuwenPhotoList(ctx, pageTitle || name, name);
      if (photoPool.length) {
        const dailyPhotos = selectQiuwenPhotoPool(
          photoPool,
          `${name}|${dateKey}`,
          ctx.rail.stationPhotoDailyCount,
        );
        const asset = await loadQiuwenPhotoChoice(ctx, name, dailyPhotos[0], dateKey, 0);
        if (asset?.imageDataUri) {
          image = { ...asset, photoChoiceDate: dateKey, photoSlot: 0 };
          markStationPhotoSlotLoaded(name, dateKey, 0);
        }
      }
    } catch (error) {
      ctx.logger?.warn?.('车站多图列表获取失败，退回主图：', error?.message ?? error);
    }
  }
  // 2) 回退页面主图（pageimages）：多图接口失败/被过滤/下载失败时保持原行为。
  if (!image.imageDataUri) {
    const pageImage = textValue(page.pageimage);
    const thumbUrl = textValue(page.thumbnail?.source);
    let artist = '';
    let license = '';
    let imageUpdatedAt = '';
    let imageCaptureDate = '';
    let imageCaptureDateSource = '';
    let imageCaptureDateType = '';
    if (pageImage) {
      try {
        const meta = await requestQiuwenImageInfo(ctx, pageImage);
        artist = meta.artist;
        license = meta.license;
        imageUpdatedAt = meta.timestamp;
        imageCaptureDate = meta.captureDate;
        imageCaptureDateSource = meta.captureDateSource;
        imageCaptureDateType = meta.captureDateType;
      } catch (error) {
        ctx.logger?.warn?.('车站封面图片授权信息获取失败：', error?.message ?? error);
      }
    }
    let imageDataUri = '';
    if (thumbUrl) {
      try {
        const downloaded = await fetchUpstreamBytes({
          url: thumbUrl,
          timeoutMs: ctx.rail.timeoutMs,
          fetchImpl: ctx.fetchImpl,
        });
        imageDataUri = downloaded.dataUri;
      } catch (error) {
        ctx.logger?.warn?.('车站封面图片下载失败：', error?.message ?? error);
      }
    }
    if (imageDataUri) {
      image = {
        imageDataUri,
        // 许可逐图读取；缺失时写「许可见文件页」，不默认 CC BY-SA 4.0。
        imageCredit: `图 ${artist || '求闻百科'}（${license || '许可见文件页'}）`,
        imageUpdatedAt,
        imageCaptureDate,
        imageCaptureDateSource,
        imageCaptureDateType,
        imageSourceUrl: '',
        photoTitle: '',
        photoChoiceDate: '',
        photoSlot: 0,
      };
    }
  }
  // 3) 选段「自 X 起未变」：只在完整车站卡模式计算；封面模式跳过，避免增加漫游卡时延。
  let excerpt = {
    excerptSince: '',
    excerptSinceMethod: 'touched',
    lastrevid: Number(page?.lastrevid) || 0,
    checkedAt: '',
  };
  if (!coverOnly && intro) {
    const lastrevid = Number(page?.lastrevid) || 0;
    const cached = stationExcerptCache.get(name);
    if (cached && cached.lastrevid === lastrevid && cached.expiresAt > now) {
      excerpt = cached;
    } else {
      const computed = await computeQiuwenExcerptSince(ctx, {
        page: { ...page, title: textValue(page.title) || pageTitle || name },
        currentIntro: intro,
      });
      excerpt = { ...computed, expiresAt: now + QIUWEN_EXCERPT_CACHE_TTL_MS };
      stationExcerptCache.set(name, excerpt);
      trimMediaCache(stationExcerptCache, 500);
    }
  }
  if (!intro && !image.imageDataUri) {
    return null;
  }
  const textCredit = intro ? '文 求闻百科（CC BY-SA 4.0）' : '';
  return {
    intro,
    imageDataUri: image.imageDataUri,
    imageCredit: image.imageCredit,
    textCredit,
    credit: [image.imageCredit, textCredit].filter(Boolean).join(' · '),
    sourceUrl,
    imageSourceUrl: image.imageSourceUrl || '',
    pageUpdatedAt: textValue(page.touched),
    imageUpdatedAt: image.imageUpdatedAt || '',
    imageCaptureDate: image.imageCaptureDate || '',
    imageCaptureDateSource: image.imageCaptureDateSource || '',
    imageCaptureDateType: image.imageCaptureDateType || '',
    excerptSince: textValue(excerpt.excerptSince),
    excerptSinceMethod: textValue(excerpt.method ?? excerpt.excerptSinceMethod),
    lastrevid: Number(excerpt.lastrevid) || 0,
    excerptCheckedAt: textValue(excerpt.checkedAt),
    photoPool,
    photoChoiceDate: image.photoChoiceDate || '',
    photoSlot: Number(image.photoSlot) || 0,
    photoTitle: image.photoTitle || '',
  };
}

/** 简单 FIFO 裁剪：这些进程内缓存都不需要 LRU，超出上限删最旧的即可。 */
function trimMediaCache(cache, limit) {
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) {
      return;
    }
    cache.delete(oldest);
  }
}

/**
 * 站点多图轮换：命中 7 天媒体缓存后，同一天内每次查询依次取当天第 0/1/2…张照片
 * （默认每天最多 3 张，可配 1–6），跨天重新洗牌；图片本身按「站名+日期+序号」缓存 24h，
 * 循环回同一张时不再下载。网络失败时保留当前图，不影响指令。
 */
async function resolveStationDisplayPhoto(ctx, name, value) {
  if (!ctx.rail.stationPhotos || !Array.isArray(value?.photoPool) || !value.photoPool.length) {
    return value;
  }
  try {
    const dateKey = beijingDateKey(ctx.clock());
    const dailyPhotos = selectQiuwenPhotoPool(
      value.photoPool,
      `${name}|${dateKey}`,
      ctx.rail.stationPhotoDailyCount,
    );
    if (!dailyPhotos.length) {
      return value;
    }
    const slot = takeNextStationPhotoSlot(name, dateKey, dailyPhotos.length);
    // 冷启动/循环回到当天第 0 张时，缓存里已经是同一张图，直接用。
    if (value.photoChoiceDate === dateKey && value.photoSlot === slot && value.imageDataUri) {
      return value;
    }
    const asset = await loadQiuwenPhotoChoice(ctx, name, dailyPhotos[slot], dateKey, slot);
    if (!asset?.imageDataUri) {
      return value;
    }
    const textCredit = textValue(value.textCredit);
    return {
      ...value,
      imageDataUri: asset.imageDataUri,
      imageCredit: asset.imageCredit,
      imageUpdatedAt: asset.imageUpdatedAt,
      imageCaptureDate: asset.imageCaptureDate,
      imageCaptureDateSource: asset.imageCaptureDateSource,
      imageCaptureDateType: asset.imageCaptureDateType,
      imageSourceUrl: asset.imageSourceUrl,
      photoTitle: asset.photoTitle,
      photoChoiceDate: dateKey,
      photoSlot: slot,
      credit: [asset.imageCredit, textCredit].filter(Boolean).join(' · '),
    };
  } catch (error) {
    ctx.logger?.warn?.('车站多图轮换失败，保留旧图：', error?.message ?? error);
    return value;
  }
}

/** 车站封面图 + 简介：求闻百科 API（文字 CC BY-SA 4.0），失败时静默降级为纯色车站牌。 */
async function loadStationMedia(ctx, station, { coverOnly = false } = {}) {
  if (!ctx.rail.stationMedia) {
    return null;
  }
  const name = textValue(station?.name);
  if (!name) {
    return null;
  }
  const now = ctx.clock();
  const fullKey = `${name}|full`;
  const coverKey = `${name}|cover`;
  const cacheKey = coverOnly ? coverKey : fullKey;
  // 封面优先复用完整车站卡缓存（同一张图，避免同一站两套缓存各下载一次）。
  if (coverOnly) {
    const full = stationMediaCache.get(fullKey);
    if (full && full.expiresAt > now) {
      return full.value;
    }
  }
  const cached = stationMediaCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return coverOnly ? cached.value : resolveStationDisplayPhoto(ctx, name, cached.value);
  }
  if (isBreakerOpen(QIUWEN_MEDIA_UPSTREAM, now)) {
    return null;
  }
  const inflight = stationMediaInflight.get(cacheKey);
  if (inflight) {
    return inflight;
  }
  const task = (async () => {
    try {
      const value = await fetchStationMedia(ctx, station, { coverOnly });
      if (value) {
        stationMediaCache.set(cacheKey, {
          expiresAt: now + ctx.rail.cacheTtl.stationMediaMs,
          value,
        });
        trimMediaCache(stationMediaCache, 500);
      }
      return value;
    } catch (error) {
      recordBreakerFailure(QIUWEN_MEDIA_UPSTREAM, ctx.clock());
      ctx.logger?.warn?.('车站配图/简介加载失败：', error?.message ?? error);
      return null;
    } finally {
      stationMediaInflight.delete(cacheKey);
    }
  })();
  stationMediaInflight.set(cacheKey, task);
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
    if (media.imageSourceUrl) {
      lines.push(`图片页：${media.imageSourceUrl}`);
    }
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
  const coverUpdated = formatQiuwenImageDate(cover).text;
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
      coverUpdated,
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
  const entry = findPrefixEntry(book, trainCode);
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

/**
 * 共享查询包（@yct/railway-query）负责请求、缓存与数据归一化，但没有机器人侧的熔断。
 * 这里用 fetch 适配器按上游根地址补上熔断，和 cachedUpstream 共用同一份熔断状态。
 */
function createRailwayQueryFetch(ctx) {
  const roots = [
    { upstream: 'railgo', base: ctx.rail.railgoBase },
    { upstream: 'railgo-emu', base: ctx.rail.railgoEmuBase },
    { upstream: 'railre', base: ctx.rail.railreBase },
    { upstream: '12306', base: ctx.rail.rail12306Base },
  ];
  return async (url, init) => {
    const text = String(url ?? '');
    const upstream = roots.find((item) => item.base && text.startsWith(item.base))?.upstream ?? '';
    if (upstream && isBreakerOpen(upstream, ctx.clock())) {
      throw new Error(`${upstream} 暂时不可用`);
    }
    try {
      const response = await ctx.fetchImpl(url, init);
      if (upstream) {
        if (response && response.ok === false) {
          recordBreakerFailure(upstream, ctx.clock());
        } else {
          recordBreakerSuccess(upstream);
        }
      }
      return response;
    } catch (error) {
      if (upstream) {
        recordBreakerFailure(upstream, ctx.clock());
      }
      throw error;
    }
  };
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

// 车次卡的「交路」（某车次最近由哪些车组担当）仍由机器人自己取：
// 共享包 queryEmu 是「车组 → 担当车次」，方向相反，而且卡片还要重联标记与 rail.re 兜底。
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

async function requestRailReRecords(ctx, kind, keyword) {
  return fetchUpstreamJson({
    url: `${ctx.rail.railreBase}/${kind}/${encodeURIComponent(keyword)}`,
    timeoutMs: ctx.rail.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
}

/** 交路数据：RailGo EMU 的原始记录（按车次号或车组号查）。 */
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

/** 交路备用：rail.re 原始记录。 */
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

/** 车站大屏：共享查询包统一请求、缓存和到发行整理；今天只看当前时刻之后由调用方过滤。 */
function loadBoard(ctx, station, dateKey, direction) {
  return queryStationBoard({
    station,
    dateKey,
    direction,
    fetchImpl: createRailwayQueryFetch(ctx),
    timeoutMs: ctx.rail.timeoutMs,
    rail12306Base: ctx.rail.rail12306Base,
    ttlMs: ctx.rail.cacheTtl.boardMs,
  });
}

/** 大屏行按当前时刻过滤：同一天只保留当前时刻之后的班次。 */
function boardEntriesAfter(rows, afterClock) {
  return afterClock ? rows.filter((row) => row.time >= afterClock) : rows;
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
    board = await loadBoard(ctx, station, dateKey, parsed.direction);
  } catch (error) {
    ctx.logger?.warn?.('车站大屏获取失败：', error?.message ?? error);
    return { reply: BOARD_FAILURE_REPLY };
  }
  // 今天只看当前时刻之后的班次；今天没有后续车次时自动看明天（和网页问一问同一套规则）。
  let entries = boardEntriesAfter(board.rows, dateKey === todayKey ? beijingClock(nowMs) : '');
  let fallbackTomorrow = false;
  if (entries.length === 0 && !parsed.dateKey) {
    const tomorrowKey = beijingDateKey(nowMs + 86_400_000);
    try {
      board = await loadBoard(ctx, station, tomorrowKey, parsed.direction);
      dateKey = tomorrowKey;
      entries = board.rows;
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

// ---------------------------------------------------------------------------
// 车次数据归一化（车次 / 正晚点 / 大屏已迁入 @yct/railway-query，这里只保留交路与车组）
// ---------------------------------------------------------------------------

function splitTrainNumbers(value) {
  const list = Array.isArray(value) ? value : [value];
  return list
    .flatMap((item) => textValue(item).split('/'))
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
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

/**
 * 共享查询包 provider 映射：railgo / 12306 单源；auto 与 railre（交路源）按日期自动选择。
 * 非当天只查 12306（和迁移前一致：RailGo 主数据只用于当天车次）。
 */
function resolveTrainProvider(providerPref, isToday) {
  if (providerPref === 'railgo' || providerPref === '12306') {
    return providerPref;
  }
  return isToday ? 'auto' : '12306';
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
  const nowMs = ctx.clock();
  const isToday = parsed.dateKey === beijingDateKey(nowMs);
  // 车次 / 经停 / 正晚点统一走共享查询包；provider 顺序和缓存 TTL 仍由机器人配置决定。
  const { model, sawEmpty, errors } = await queryTrain({
    trainCode: parsed.trainCode,
    dateKey: parsed.dateKey,
    provider: resolveTrainProvider(ctx.rail.providerPref, isToday),
    fetchImpl: createRailwayQueryFetch(ctx),
    timeoutMs: ctx.rail.timeoutMs,
    now: nowMs,
    railgoBase: ctx.rail.railgoBase,
    rail12306Base: ctx.rail.rail12306Base,
    trainTtlMs: ctx.rail.cacheTtl.trainMs,
    delayTtlMs: ctx.rail.cacheTtl.delayMs,
  });
  for (const line of errors) {
    ctx.logger?.warn?.(`铁路车次数据获取失败：${line}`);
  }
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
  // 交路仍由机器人自己取（RailGo EMU / rail.re），用来匹配特殊涂装。
  const jiaolu = await fetchJiaoluRows(ctx, parsed.trainCode);
  if (jiaolu.rows.length > 0) {
    model.jiaolu = jiaolu;
    model.latestUnit = jiaolu.rows[0].units[0] || '';
    model.latestUnitDate = jiaolu.rows[0].date || '';
    model.recentUnits = jiaolu.rows.slice(0, 10);
  }
  return buildTrainReply(ctx, model, parsed.page);
}

async function buildTrainReply(ctx, model, page) {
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
  const livery = resolveTrainLiveryForCard({
    carType: model.carType,
    trainCode: model.trainCode,
    unit: model.latestUnit,
    date: model.date,
    stops,
    arknightsRuns: ctx.rail.arknightsRuns,
  });
  // 车型百科封面：按车型匹配求闻百科条目；车组号只用于「CJ1 0302/0502、动感号 0251–0259」
  // 这类明确的覆盖和条目内同车组照片，不会把普通车组号当车型猜。车组卡不调用这里。
  const trainModelMedia = await loadTrainModelMedia(
    ctx,
    model.carType || model.trainType,
    model.latestUnit,
  );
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
    ...livery,
    ...(trainModelMedia?.imageDataUri
      ? {
          imageDataUri: trainModelMedia.imageDataUri,
          imageCredit: [trainModelMedia.imageCredit, formatQiuwenImageDate(trainModelMedia).text]
            .filter(Boolean)
            .join(' · '),
          imageCaption: trainModelMedia.imageCaption,
          imageSourceUrl: trainModelMedia.imageSourceUrl,
        }
      : {}),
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
  if (trainModelMedia?.imageDataUri) {
    // 文字版也保留车型出处 + 「非本趟实拍」说明：QQ_BOT_CARDS=0 或客户端不显示卡片时仍能看到来源。
    lines.push(
      `车型资料：求闻百科 · 车型示意图：${trainModelMedia.imageCaption}（非本趟实拍） · ${trainModelMedia.imageCredit} · ${trainModelMedia.imageSourceUrl}`,
    );
  }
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

/** 车组查询：共享包 queryEmu 负责 RailGo EMU / rail.re 的取数与归一化，这里只转成 QQ 文案要的字段。 */
async function fetchEmuReport(ctx, parsed) {
  const { rail } = ctx;
  const result = await queryEmu({
    unit: parsed.input,
    provider: rail.providerPref,
    fetchImpl: createRailwayQueryFetch(ctx),
    timeoutMs: rail.timeoutMs,
    railgoEmuBase: rail.railgoEmuBase,
    railreBase: rail.railreBase,
    emuTtlMs: rail.cacheTtl.emuMs,
    unitTtlMs: rail.cacheTtl.unitMs,
  });
  for (const line of result.errors) {
    ctx.logger?.warn?.(`铁路车组数据获取失败：${line}`);
  }
  return {
    source: result.source === 'railgo' ? 'RailGo' : result.source === 'railre' ? 'rail.re' : '',
    displayId: result.unit || parsed.input,
    rows: result.rows,
    car: result.car,
    sawEmpty: result.sawEmpty,
  };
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
  const livery = resolveTrainLiveryForCard({
    carType: report.car?.model,
    unit: displayId,
    trainCode: rows[0]?.trainNum,
  });
  const lines = [`${displayId} 运用（${sourceLabel}）`, ...buildEmuCarLines(report.car)];
  for (const row of pageRows) {
    lines.push(`${row.date}  ${row.trainNum}${row.coupling ? '（重联）' : ''}`);
  }
  if (parsed.page < totalPages) {
    lines.push(`共 ${rows.length} 条，发送 /车组 ${parsed.input} #${parsed.page + 1} 查看下一页`);
  }
  const card = railwayCard({
    icon: 'restart_alt',
    // 与 /车次 一样，优先使用车型 SVG，资源缺失时用程序绘制的涂装色块。
    iconTile: livery,
    title: `${displayId} 运用`,
    eyebrow: `车组运用 · ${contextDateLabel(ctx.context, ctx.clock())}`,
    color: livery.color,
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
      const livery = resolveTrainLiveryForCard({ carType: report.car.model, unit: displayId });
      const lines = [
        `${displayId} 运用（${report.source || 'RailGo'}）`,
        ...buildEmuCarLines(report.car),
        '近期暂无担当记录',
      ];
      const card = railwayCard({
        icon: 'restart_alt',
        iconTile: livery,
        title: `${displayId} 运用`,
        eyebrow: `车组运用 · ${contextDateLabel(ctx.context, ctx.clock())}`,
        color: livery.color,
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
