import { createHash, createHmac, randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { canEdit } from './module-command.mjs';
import { shanghaiDateKey } from './community.mjs';
import { maskOpenId } from './log.mjs';
import {
  MATERIAL_SHENYANG_CITY_ID,
  MATERIAL_SOURCE_MAX_OPENMAP_CITIES,
  MATERIAL_SOURCE_OPENMAP,
  MATERIAL_SOURCE_SAMPLE,
  getMaterialSourceConfig,
  hasNonShenyangOpenMapCity,
  materialSourceStoreFor,
} from './material-sources.mjs';

/**
 * 随机物料（M3）：`/物料`、`/盲盒`、`/路牌`、`/楼牌`、`/站牌`、`/地铁`、`/数据源`。
 *
 * 出图在网页端完成：机器人用 HMAC 调 `POST /api/qq-bot/materials/render`，
 * 拿到 PNG（base64）+ card 元数据 + shareUrl，再在本地拼一张 `signage` 卡片
 * （牌面 + 标题/属性 + 编号 + 二维码）。这样机器人不用打包字体和模板渲染器，
 * 牌面比例、裁切、示例线网许可都由网页端统一处理。
 *
 * 数据源口径：`server` 全模板；`sample`（沈阳示例）与仅沈阳的 `openmap` 只开放地铁物料；
 * `openmap` 按城市分别收敛——沈阳城市出全部地铁模板，沈阳以外城市只出本地样式导视牌，
 * 沈阳可与其它城市混选（随机物料按站抽取，`/盲盒` / `/地铁` 的 kind 不再整单降级，
 * 只有「全是非沈阳城市」时 `/地铁` 才改成 custom 并提示只出导视牌）。
 */

/** 网页端签名头；格式见 apps/web/lib/qq-bot-material.ts 的 createQqBotMaterialSignature。 */
export const MATERIAL_SIGNATURE_HEADER = 'x-yct-bot-signature';

/**
 * 默认渲染超时；可用 QQ_BOT_MATERIAL_TIMEOUT_MS 改。
 *
 * 网页端首次出图要加载地图标记、线网数据和字体，冷启动实测 4–16 秒，
 * 8 秒的旧默认值会让「第一次 /盲盒」几乎必然超时；20 秒覆盖冷启动，
 * 失败时仍由 renderMaterial 给出可读提示。
 */
export const DEFAULT_MATERIAL_TIMEOUT_MS = 20_000;

/**
 * 示例线网的强制许可标注（方案 4.6：卡片、文字、落地页都必须展示）。
 *
 * 示例线网已从 RMP 画廊沈阳 JSON（CC BY-NC-SA 4.0 · railmapgen.org）切到 CGo OpenMap
 * 沈阳城市数据，许可与来源站必须与网页端 / openmap 口径一致：AGPL-3.0 / ODbL · centralgo.site。
 */
export const SAMPLE_LICENSE_TEXT = 'CGo OpenMap 沈阳示例线网 · AGPL-3.0 / ODbL · centralgo.site';

/** 示例线网下本地就拦掉的非地铁族指令。 */
export const SAMPLE_SCOPE_LIMIT_TEXT = [
  '当前群使用示例线网，只支持地铁物料。',
  '发送「/地铁」或「/盲盒」可以抽地铁物料；群主或管理员可以发送「/数据源 服务器」切回全部模板。',
].join('\n');

export const SAMPLE_LICENSE_MISSING_TEXT =
  '示例线网数据缺少许可信息，暂时不能生成物料，请稍后再试。';

/** CGo OpenMap 官方城市数据的强制许可标注（方案 4.6：卡片、文字、落地页都必须展示）。 */
export const OPENMAP_LICENSE_TEXT = 'CGo OpenMap · AGPL-3.0 / ODbL · centralgo.site';

/** openmap 下本地就拦掉的非地铁族指令。 */
export const OPENMAP_SCOPE_LIMIT_TEXT = [
  '当前群使用 CGo OpenMap 官方城市数据，只支持地铁物料。',
  '发送「/地铁」或「/盲盒」可以抽地铁物料；群主或管理员可以发送「/数据源 服务器」切回全部模板。',
].join('\n');

export const OPENMAP_LICENSE_MISSING_TEXT =
  'CGo OpenMap 官方城市数据缺少许可信息，暂时不能生成物料，请稍后再试。';

/**
 * 沈阳以外 OpenMap 城市：只出导视牌并套本地样式。
 *
 * 依据：本地样式还原目前只覆盖导视牌（北京经典**近似**还原，效果会有折损），
 * 线路图 / 站牌 / 路牌等尚未覆盖，所以这些城市默认不抽其它模板；以后补齐后会按模板逐个放开。
 * 多城混合时只限制非沈阳城市，沈阳仍出全部地铁模板（服务端按城市分别收敛）。
 */
export const OPENMAP_WAYFINDING_ONLY_TEXT =
  '本群启用了沈阳以外的 CGo OpenMap 城市：这些城市只出导视牌并套当地本地样式（近似还原、效果会有折损，与当地正式物料存在差异）。线路图 / 站牌 / 路牌等的本地样式还原补齐前不变；把沈阳一起选入时，沈阳仍可出全部地铁模板，随机物料按站抽取、按城市分别收敛。随机物料只从已有本地样式（或已确认可直接复用其他城市样式）的城市抽取。';

/**
 * 本群数据源是否含「沈阳以外的 OpenMap 城市」。
 * 只用于提示文案与提前收敛请求，不再代表整单限制；sample / server 永不触发。
 */
export function isOpenMapWayfindingOnlySource(sourceConfig) {
  return (
    sourceConfig?.source === MATERIAL_SOURCE_OPENMAP &&
    hasNonShenyangOpenMapCity(sourceConfig.cities)
  );
}

export const OPENMAP_UNAVAILABLE_TEXT =
  'CGo OpenMap 官方城市数据暂时不可用，请稍后再试。群主或管理员可以发送「/数据源 服务器」切回服务器线网。';

export const OPENMAP_CITIES_DIRECTORY_UNAVAILABLE_TEXT =
  'CGo OpenMap 官方城市目录暂时无法加载，请稍后再试。';

export const OPENMAP_EMPTY_CITIES_TEXT =
  '本群的 CGo OpenMap 数据源还没有选择城市，群主或管理员可发送「/数据源 北京」启用城市。';

/**
 * 随机物料的 OpenMap 数据源**只从「已有本地样式 / 已确认可直接复用其他城市样式」的城市抽取**。
 * 城市目录接口用 `localStyleSupported` 下发支持情况；目录不可用或旧版接口缺字段时，
 * 下面这句兜底文案保证提示可读。
 *
 * 2026-12-02 用户反馈：沈阳与其它城市混选时按城市分别收敛，随机物料按站抽取，
 * 沈阳出全部地铁模板、非沈阳城市出本地样式导视牌；不再要求「沈阳请使用示例线网」。
 */
export const OPENMAP_CITY_UNSUPPORTED_TEXT =
  'CGo OpenMap 随机物料只从已有本地样式（或已确认可直接复用其他城市样式）的城市抽取：北京、大连、长春、哈尔滨、呼和浩特、上海、香港、南京、福州、沈阳（沈阳可与其它城市混选；只选沈阳时等价于「示例线网」）。群主或管理员可发送「/数据源」改选支持的城市，或切回服务器线网。';

const MATERIAL_FOOTER = '雨城通 · 随机生成，非正式物料';
/** 卡面主题色兜底：与站内项目强调色一致。 */
const MATERIAL_PROJECT_ACCENT = '#168F78';

/** 指令 → 网页渲染 kind / 本地卡片兜底样式。 */
const renderCommandSpecs = {
  blindbox: { kind: 'random', title: '随机物料', icon: 'auto_awesome' },
  roadsign: { kind: 'road_sign', title: '随机路牌', icon: 'explore' },
  buildingsign: { kind: 'address_sign', title: '随机楼牌', icon: 'location_on' },
  stopsign: { kind: 'bus_stop', title: '随机站牌', icon: 'public' },
  metro: { kind: 'metro_line', title: '随机地铁', icon: 'assignment' },
};

/** 全部物料指令 id；commands.mjs 用它判断是否交给本模块。 */
export const signageCommands = [
  'materials',
  'blindbox',
  'roadsign',
  'buildingsign',
  'stopsign',
  'metro',
  'materialsource',
];

const iconByKind = {
  road_sign: 'explore',
  address_sign: 'location_on',
  bus_stop: 'public',
  metro_line: 'assignment',
  custom: 'edit_note',
};

/**
 * 物料指令入口：由 commands.mjs 的 switch 调用，也可在测试里直接调用。
 * 返回 { handled: true, reply, card? }，card 只在真正出图时出现。
 */
export async function handleSignageCommand({
  command,
  args = '',
  config,
  context,
  fetchImpl = fetch,
  logger,
  moduleStore,
  materialSourceStore,
} = {}) {
  const action = String(command ?? '').trim();
  const store = materialSourceStore ?? materialSourceStoreFor(config);

  if (action === 'materials') {
    return materialMenu({ config, context, store });
  }

  // 过渡开关和缺 secret 时，除帮助菜单外的物料指令都只给提示，不发请求。
  if (config?.materials?.enabled === false) {
    return { handled: true, reply: '物料盲盒功能暂时关闭了，请联系管理员。' };
  }
  if (!materialSecret(config)) {
    return { handled: true, reply: '物料功能还没有配置完成，请联系管理员。' };
  }

  if (action === 'materialsource') {
    return handleMaterialSource({
      args,
      config,
      context,
      logger,
      moduleStore,
      store,
      fetchImpl,
    });
  }

  const spec = renderCommandSpecs[action];
  if (!spec) {
    return { handled: false };
  }
  return renderMaterial({
    command: action,
    spec,
    config,
    context,
    fetchImpl,
    logger,
    store,
  });
}

function materialMenu({ config, context, store }) {
  const groupId = context?.kind === 'group' ? String(context.groupId ?? '') : '';
  const sourceConfig = getMaterialSourceConfig(groupId, config, store);
  const lines = [
    '城市物料盲盒：从站内真实数据里随机抽一张牌面，随机生成、非正式物料。',
    '/盲盒   从 19 个系统模板里随机一张',
    '/路牌   道路路名方向牌',
    '/楼牌   楼栋地名标志（默认 / 怀旧随机）',
    '/站牌   公交站牌（6 种版式随机）',
    '/地铁   地铁线路图 / 站名 / 方向 / 站台牌 / 导视牌',
    '/数据源 查看或切换本群线网来源（默认服务器线网，也可切到 CGo OpenMap 官方城市数据）',
    '每张物料带编号（如 LD-7F3A）和二维码，30 天内可扫码在雨城通工作台继续编辑。',
  ];
  if (config?.materials?.enabled === false) {
    lines.push('物料盲盒现在未开启，请联系管理员。');
  } else if (!materialSecret(config)) {
    lines.push('物料功能还没有配置完成，请联系管理员。');
  } else if (groupId) {
    lines.push(`本群数据源：${describeSourceForMenu(sourceConfig)}`);
  }
  return { handled: true, reply: lines.join('\n') };
}

function describeSourceForMenu(sourceConfig) {
  if (sourceConfig.source === MATERIAL_SOURCE_SAMPLE) {
    return '沈阳示例线网（只开放地铁物料）';
  }
  if (sourceConfig.source === MATERIAL_SOURCE_OPENMAP) {
    return isOpenMapWayfindingOnlySource(sourceConfig)
      ? `CGo OpenMap 官方城市数据（${sourceConfig.cities.length} 城，沈阳以外城市只出本地样式导视牌，近似还原、效果会有折损）`
      : `CGo OpenMap 官方城市数据（${sourceConfig.cities.length} 城，只开放地铁物料）`;
  }
  return '服务器线网';
}

/**
 * `/数据源`：查看 / 切换本群物料数据源。
 *
 * 支持（2026-11-30 起「开放地图 城市」合并为直接写城市名）：
 * - `/数据源`：查看当前来源；openmap 时附带已启用城市（中文名 + id）；
 * - `/数据源 服务器`、`/数据源 示例`（`沈阳` 为别名）：保持原有行为；
 * - `/数据源 北京`、`/数据源 北京 大连`：按 CGo OpenMap 官方城市目录解析城市名 / id，
 *   保存 1..12 个城市；解析失败、超过上限、城市没有本地样式或目录不可用时**不写配置**；
 * - `/数据源 开放地图 北京`：兼容旧前缀；`/数据源 开放地图`（无城市）只回用法；
 * - `/数据源 全部`：取官方源 status !== 'offline' **且有本地样式**的城市，超过 12 个提示选择；
 * - 沈阳单城（`/数据源 沈阳` 或 `开放地图 沈阳`）统一存为沈阳示例线网，避免双份配置。
 */
async function handleMaterialSource({
  args,
  config,
  context,
  logger,
  moduleStore,
  store,
  fetchImpl = fetch,
}) {
  if (context?.kind !== 'group' || !context.groupId) {
    return {
      handled: true,
      reply: '物料数据源按群保存，只能在群里 @我 查看或切换；单聊沿用服务器线网。',
    };
  }
  const groupId = String(context.groupId);
  const current = getMaterialSourceConfig(groupId, config, store);
  const requested = parseMaterialSourceArgs(args);

  if (requested.error) {
    return { handled: true, reply: materialSourceUsage(current) };
  }
  if (!requested.source) {
    return {
      handled: true,
      reply: await describeMaterialSource(current, { config, fetchImpl, logger }),
    };
  }

  // openmap 无城市参数：只回用法与示例，不写配置（不能默认启用 40 城）。
  if (requested.source === MATERIAL_SOURCE_OPENMAP && !requested.all && !requested.cities.length) {
    return { handled: true, reply: openMapSourceUsage(current) };
  }

  let targetSource = requested.source;
  let targetCities = [];
  let targetCityItems = [];
  let targetDroppedCityItems = [];
  if (requested.source === MATERIAL_SOURCE_OPENMAP) {
    // 先解析目标城市：这样「重复启用同一批城市」对普通成员也能提示「已经是」。
    const resolved = await resolveRequestedOpenMapCities({
      requested,
      config,
      fetchImpl,
      logger,
    });
    if (!resolved.ok) {
      return { handled: true, reply: resolved.reply };
    }
    targetCities = resolved.cities;
    targetCityItems = resolved.cityItems;
    targetDroppedCityItems = Array.isArray(resolved.droppedCityItems)
      ? resolved.droppedCityItems
      : [];
    // 沈阳单城 ≡ 沈阳示例线网：统一按 sample 保存，避免同一座城市两套配置 / 两种牌面。
    if (targetCities.length === 1 && targetCities[0] === MATERIAL_SHENYANG_CITY_ID) {
      targetSource = MATERIAL_SOURCE_SAMPLE;
      targetCities = [];
      targetCityItems = [];
    } else if (
      current.source === MATERIAL_SOURCE_OPENMAP &&
      sameCityList(current.cities, targetCities)
    ) {
      return {
        handled: true,
        reply: [
          `本群物料数据源已经是「CGo OpenMap 官方城市数据」了（${formatCityItems(targetCityItems)}）。`,
          ...(targetDroppedCityItems.length ? [droppedCitiesNotice(targetDroppedCityItems)] : []),
        ].join('\n'),
      };
    }
  }

  // 非 OpenMap 目标（服务器 / 示例 / 沈阳单城）与当前一致时只提示「已经是」。
  if (targetSource !== MATERIAL_SOURCE_OPENMAP && targetSource === current.source) {
    return {
      handled: true,
      reply: [
        `本群物料数据源已经是「${sourceLabel(current.source)}」了。`,
        ...(targetDroppedCityItems.length ? [droppedCitiesNotice(targetDroppedCityItems)] : []),
      ].join('\n'),
    };
  }

  if (!canEditMaterialSource({ context, config, moduleStore, groupId })) {
    return { handled: true, reply: materialSourcePermissionDenied(context) };
  }

  const result = store.setSource(
    groupId,
    targetSource,
    {
      role: context.role,
      name: context.userName,
    },
    targetCities,
  );
  if (!result.ok) {
    logger?.warn(`物料数据源保存失败：${result.reason ?? 'unknown'}`);
    return { handled: true, reply: '数据源切换没有保存成功，请稍后再试。' };
  }

  const record = {
    event: 'material.source_change',
    group: maskOpenId(groupId),
    groupHash: createHash('sha256').update(groupId, 'utf8').digest('hex').slice(0, 16),
    role: normalizeRole(context.role),
    before: result.before,
    after: result.source,
    ...(result.source === MATERIAL_SOURCE_OPENMAP ? { cities: result.cities } : {}),
  };
  logger?.info(`物料数据源已切换：${JSON.stringify(record)}`);

  if (result.source === MATERIAL_SOURCE_OPENMAP) {
    const includesShenyang = targetCities.some(
      (cityId) => String(cityId).trim().toLowerCase() === MATERIAL_SHENYANG_CITY_ID,
    );
    const hasNonShenyang = hasNonShenyangOpenMapCity(targetCities);
    const lines = [
      '已把本群物料数据源切到「CGo OpenMap 官方城市数据」：只开放地铁物料。',
      `已启用城市：${formatCityItems(targetCityItems)}`,
      ...(targetDroppedCityItems.length ? [droppedCitiesNotice(targetDroppedCityItems)] : []),
      `许可与来源：${OPENMAP_LICENSE_TEXT}`,
    ];
    // 只在新城市列表含沈阳以外城市时追加；沈阳单城已被归一为示例线网，走不到这里。
    if (hasNonShenyang) {
      lines.push(OPENMAP_WAYFINDING_ONLY_TEXT);
    }
    if (includesShenyang && hasNonShenyang) {
      lines.push(
        '已把沈阳和其它城市一起启用：随机物料按站抽取，会同时包含沈阳的全部地铁模板和其它城市的本地样式导视牌。',
      );
    }
    lines.push(
      '群主或管理员可直接发送「/数据源 北京 大连」调整城市，或「/数据源 服务器」切回服务器线网。',
    );
    return { handled: true, reply: lines.join('\n') };
  }
  if (result.source === MATERIAL_SOURCE_SAMPLE) {
    return {
      handled: true,
      reply: [
        '已把本群物料数据源切到「沈阳示例线网」：只开放地铁物料，路牌 / 楼牌 / 站牌暂不可用。',
        '/盲盒 只在地铁模板里抽，示例线网物料必须标注：',
        SAMPLE_LICENSE_TEXT,
        ...(targetDroppedCityItems.length ? [droppedCitiesNotice(targetDroppedCityItems)] : []),
      ].join('\n'),
    };
  }
  return {
    handled: true,
    reply: '已把本群物料数据源切到「服务器线网」：路牌、楼牌、公交站牌和地铁物料都恢复可用。',
  };
}

/**
 * 解析 `/数据源` 参数。
 *
 * 语法（合并后）：
 * - 空：查看当前来源；
 * - `服务器` / `示例`（`沈阳` 是 `示例` 的别名）；
 * - `北京`、`北京 大连`：直接写城市名 / 城市 id，切到 CGo OpenMap 官方城市（1..12 个）；
 * - `全部`：官方源全部可用城市（≤12，超限提示）；
 * - `开放地图 北京`：兼容旧写法，前缀可省。
 *
 * 返回 `{ source, cities, all }`、`{ source: '', cities: [], all: false }`（查看）
 * 或 `{ error: true }`（用法提示）。
 */
function parseMaterialSourceArgs(raw) {
  const text = String(raw ?? '')
    .trim()
    .replace(/[?？!！。]+$/u, '')
    .trim();
  if (!text) {
    return { source: '', cities: [], all: false };
  }
  if (/^(?:帮助|用法|help|\?|？)$/iu.test(text)) {
    return { error: true };
  }
  const cleaned = text
    .replace(
      /^(?:请)?(?:把本群)?(?:的)?(?:物料)?(?:数据源)?(?:切换到|切到|切换为|换成|换到|设为|设置为|改到|使用|用)/u,
      '',
    )
    .trim();
  const sourceText = cleaned || text;

  // 服务器 / 示例（含「沈阳」别名）先认，避免和城市名混淆。
  const source = normalizeMaterialSourceArg(sourceText.replace(/\s+/gu, ''));
  if (source) {
    return { source, cities: [], all: false };
  }

  // 「开放地图」前缀仍兼容；直接写城市名 / 全部 也认。
  const openMapMatch =
    /^(?:cgo[\s_-]*openmap|openmap|cgo|开放地图|官方地图|官方城市数据|官方城市|开放数据源)/iu.exec(
      sourceText,
    );
  const remainder = openMapMatch ? sourceText.slice(openMapMatch[0].length).trim() : sourceText;
  const tokens = splitSourceArgs(remainder);
  if (!tokens.length) {
    // 只有「开放地图」前缀、没有城市：回用法；既没前缀也没城市按非法参数处理。
    return openMapMatch
      ? { source: MATERIAL_SOURCE_OPENMAP, cities: [], all: false }
      : { error: true };
  }
  if (tokens.length === 1 && /^(?:全部|所有|all|\*)$/iu.test(tokens[0])) {
    return { source: MATERIAL_SOURCE_OPENMAP, cities: [], all: true };
  }
  return { source: MATERIAL_SOURCE_OPENMAP, cities: tokens, all: false };
}

/** 城市参数可能用空格 / 顿号 / 逗号 / 斜杠分隔。 */
function splitSourceArgs(value) {
  return String(value ?? '')
    .split(/[\s,，、/]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeMaterialSourceArg(value) {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (['服务器', '服务器线网', '真实', '真实线网', 'server'].includes(text)) {
    return 'server';
  }
  if (['示例', '示例线网', '沈阳', '沈阳示例线网', 'sample'].includes(text)) {
    return 'sample';
  }
  return '';
}

/**
 * CGo OpenMap 官方城市目录的进程内缓存。
 *
 * 网页端 `/api/materials/openmap-cities` 自己缓存 10 分钟，但机器人侧可能被多个群同时触发
 * （`/数据源` 查看、`/天气` 的默认地点解析都会读城市目录），再缓存一层避免每次命令都发请求。
 * 缓存按 fetchImpl（函数身份）分桶：生产环境用全局 fetch，所有群共用一份；
 * 测试注入的 fetchImpl 各不相同，不会跨用例污染。只缓存成功结果，失败下次重试。
 */
const openMapCityDirectoryCache = new WeakMap();
const openMapCityDirectoryTtlMs = 10 * 60 * 1000;

function openMapCityDirectoryBucket(fetchImpl) {
  const cacheable =
    typeof fetchImpl === 'function' || (typeof fetchImpl === 'object' && fetchImpl !== null);
  if (!cacheable) {
    return null;
  }
  let bucket = openMapCityDirectoryCache.get(fetchImpl);
  if (!bucket) {
    bucket = new Map();
    openMapCityDirectoryCache.set(fetchImpl, bucket);
  }
  return bucket;
}

/**
 * 读取 CGo OpenMap 官方城市目录（公开接口，网页端缓存 10 分钟；机器人侧再缓存 10 分钟）。
 * 天气默认地点解析与 `/数据源` 共用这一份缓存，返回值 `{ ok, cities }` 或 `{ ok:false, reply }`。
 */
export async function fetchOpenMapCityDirectory({
  config,
  fetchImpl = fetch,
  logger,
  now = Date.now,
} = {}) {
  const baseUrl = String(config?.yct?.baseUrl ?? '').replace(/\/+$/, '');
  if (!baseUrl) {
    return { ok: false, reply: '物料服务地址还没有配置，请联系管理员。' };
  }
  const bucket = openMapCityDirectoryBucket(fetchImpl);
  const timestamp = now();
  const cached = bucket?.get(baseUrl);
  if (cached && cached.expiresAt > timestamp) {
    return { ok: true, cities: cached.cities };
  }
  const timeoutMs = Math.min(materialTimeoutMs(config), 15_000);
  let response;
  try {
    response = await fetchImpl(`${baseUrl}/api/materials/openmap-cities`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    logger?.warn('读取 CGo OpenMap 官方城市目录失败：', error);
    return { ok: false, reply: OPENMAP_CITIES_DIRECTORY_UNAVAILABLE_TEXT };
  }
  if (!response?.ok) {
    logger?.warn(`CGo OpenMap 官方城市目录返回 ${response?.status ?? 'unknown'}。`);
    return { ok: false, reply: OPENMAP_CITIES_DIRECTORY_UNAVAILABLE_TEXT };
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const cities = [];
  const seen = new Set();
  for (const item of items) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const id = typeof item.id === 'string' ? item.id.trim().toLowerCase() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!id || !name || !/^[a-z0-9][a-z0-9_-]{0,40}$/u.test(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    cities.push({
      id,
      name,
      status: typeof item.status === 'string' ? item.status.trim().toLowerCase() : '',
      // 缺字段（旧版接口 / 测试夹具）按支持处理：真正拦截在网页端候选池，
      // 这里只负责尽早给用户可读提示。
      localStyleSupported: item.localStyleSupported !== false,
    });
  }
  if (!cities.length) {
    return { ok: false, reply: OPENMAP_CITIES_DIRECTORY_UNAVAILABLE_TEXT };
  }
  bucket?.set(baseUrl, { expiresAt: timestamp + openMapCityDirectoryTtlMs, cities });
  return { ok: true, cities };
}

/**
 * 把用户输入的城市名 / id 解析成官方源城市列表。
 * 只接受中文名精确、id 精确或唯一模糊匹配；找不到 / 多义时给可读提示并列出候选。
 */
async function resolveRequestedOpenMapCities({ requested, config, fetchImpl, logger }) {
  const directory = await fetchOpenMapCityDirectory({ config, fetchImpl, logger });
  if (!directory.ok) {
    return directory;
  }
  const cities = directory.cities;
  // 2026-12-01 用户要求：随机物料的 OpenMap 数据源只从「已有本地样式」或
  // 「已确认可直接复用其他城市样式」的城市抽取；目录里的 localStyleSupported 由网页端下发。
  const supported = cities.filter((city) => city.localStyleSupported);
  if (requested.all) {
    const available = supported.filter((city) => city.status !== 'offline');
    if (!available.length) {
      return {
        ok: false,
        reply: [
          'CGo OpenMap 官方源目前没有可用于随机物料的城市（需要已有本地样式）。',
          OPENMAP_CITY_UNSUPPORTED_TEXT,
        ].join('\n'),
      };
    }
    if (available.length > MATERIAL_SOURCE_MAX_OPENMAP_CITIES) {
      return {
        ok: false,
        reply: [
          `CGo OpenMap 目前有 ${available.length} 个可用于随机物料的城市（已有本地样式），超过一次最多 ${MATERIAL_SOURCE_MAX_OPENMAP_CITIES} 个的上限，请选择城市：`,
          formatCityList(available),
          '示例：/数据源 北京 大连',
        ].join('\n'),
      };
    }
    return {
      ok: true,
      cities: available.map((city) => city.id),
      cityItems: available,
    };
  }

  const picked = [];
  const unsupportedPicked = [];
  const missing = [];
  const ambiguous = [];
  for (const token of requested.cities) {
    const matched = matchOpenMapCity(cities, token);
    if (!matched.length) {
      missing.push(String(token).trim());
      continue;
    }
    if (matched.length > 1) {
      ambiguous.push({ token, matches: matched });
      continue;
    }
    const city = matched[0];
    if (!city.localStyleSupported) {
      if (!unsupportedPicked.some((item) => item.id === city.id)) unsupportedPicked.push(city);
      continue;
    }
    if (!picked.some((item) => item.id === city.id)) {
      picked.push(city);
    }
  }
  // 2026-12-02 用户反馈：混选里个别城市暂无本地样式时不再整单拒绝——随机物料按站抽取、
  // 按城市分别收敛，支持城市的随机池不受影响，忽略这些城市并在成功回复里提示即可。
  const lines = [];
  if (unsupportedPicked.length) {
    lines.push(
      `这些城市暂无本地样式，随机物料不会从它们抽取：${formatCityItems(unsupportedPicked)}。`,
    );
    lines.push(OPENMAP_CITY_UNSUPPORTED_TEXT);
  }
  if (missing.length) {
    lines.push(`没有找到城市：${missing.join('、')}。`);
  }
  if (ambiguous.length) {
    lines.push(
      ambiguous
        .map(
          (item) =>
            `「${item.token}」匹配到多个城市：${item.matches
              .map((city) => `${city.name}（${city.id}）`)
              .join('、')}`,
        )
        .join('\n'),
    );
  }
  // 只有「找不到城市 / 多义」这类输入错误才整单拒绝；暂无本地样式的城市直接跳过。
  if (missing.length || ambiguous.length || !picked.length) {
    lines.push(`当前可用于随机物料的城市（${supported.length} 个）：${formatCityList(supported)}`);
    lines.push('用法：/数据源 北京 大连（可直接写城市名或 id，1-12 个；「开放地图」前缀可省）');
    return { ok: false, reply: lines.join('\n') };
  }
  if (picked.length > MATERIAL_SOURCE_MAX_OPENMAP_CITIES) {
    return {
      ok: false,
      reply: `一次最多启用 ${MATERIAL_SOURCE_MAX_OPENMAP_CITIES} 个城市，你选了 ${picked.length} 个，请减少后再试。`,
    };
  }
  return {
    ok: true,
    cities: picked.map((city) => city.id),
    cityItems: picked,
    droppedCityItems: unsupportedPicked,
  };
}

function normalizeOpenMapCityToken(value) {
  return String(value ?? '')
    .trim()
    .replace(/[（(].*?[)）]/gu, '')
    .replace(/市$/u, '')
    .trim()
    .toLowerCase();
}

/** 城市 token → 候选城市：中文名 / id 精确优先，其次唯一模糊匹配。 */
function matchOpenMapCity(cities, token) {
  const normalized = normalizeOpenMapCityToken(token);
  if (!normalized) {
    return [];
  }
  // 混选列表里的「示例 / 示例线网 / 沈阳示例」等价于沈阳城市（单写「示例」仍切换示例线网）。
  if (normalizeMaterialSourceArg(token) === MATERIAL_SOURCE_SAMPLE) {
    const shenyang = cities.filter((city) => city.id === MATERIAL_SHENYANG_CITY_ID);
    if (shenyang.length) {
      return shenyang;
    }
  }
  const exact = cities.filter(
    (city) => city.id === normalized || normalizeOpenMapCityToken(city.name) === normalized,
  );
  if (exact.length) {
    return exact;
  }
  return cities.filter(
    (city) =>
      city.id.startsWith(normalized) || normalizeOpenMapCityToken(city.name).includes(normalized),
  );
}

function formatCityItems(cityItems) {
  return cityItems.map((city) => `${city.name}（${city.id}）`).join('、');
}

/** 混选里被跳过的「暂无本地样式」城市提示（2026-12-02 起不再整单拒绝）。 */
function droppedCitiesNotice(cityItems) {
  return `已忽略暂无本地样式的城市：${formatCityItems(cityItems)}，它们不会进入随机抽取。`;
}

/** 错误提示里最多列 8 个城市 + 「等 N 个」。 */
function formatCityList(cities, limit = 8) {
  const shown = cities.slice(0, limit).map((city) => `${city.name}（${city.id}）`);
  return cities.length > limit
    ? `${shown.join('、')} 等 ${cities.length} 个城市`
    : shown.join('、');
}

function sameCityList(left, right) {
  return left.length === right.length && left.every((cityId, index) => cityId === right[index]);
}

/** openmap 已保存 id → 中文名（目录不可用时只显示 id）。 */
function formatEnabledCities(cityIds, directoryCities) {
  const nameById = new Map(
    (Array.isArray(directoryCities) ? directoryCities : []).map((city) => [city.id, city.name]),
  );
  return cityIds
    .map((cityId) => {
      const name = nameById.get(cityId);
      return name ? `${name}（${cityId}）` : cityId;
    })
    .join('、');
}

async function describeMaterialSource(current, { config, fetchImpl, logger }) {
  if (current.source === MATERIAL_SOURCE_SAMPLE) {
    return [
      '本群物料数据源：沈阳示例线网。',
      '只开放地铁物料（线路图、站名、方向、站台牌、导视牌），必须标注：',
      SAMPLE_LICENSE_TEXT,
      '群主或管理员可发送「/数据源 服务器」切回服务器线网。',
    ].join('\n');
  }
  if (current.source === MATERIAL_SOURCE_OPENMAP) {
    const directory = await fetchOpenMapCityDirectory({ config, fetchImpl, logger });
    const wayfindingOnly = isOpenMapWayfindingOnlySource(current);
    const supportedCities = directory.ok
      ? directory.cities.filter((city) => city.localStyleSupported)
      : [];
    const unsupportedSavedCities =
      directory.ok && supportedCities.length
        ? current.cities.filter((cityId) => !supportedCities.some((city) => city.id === cityId))
        : [];
    const lines = [
      '本群物料数据源：CGo OpenMap 官方城市数据。',
      `已启用城市：${formatEnabledCities(current.cities, directory.ok ? directory.cities : [])}`,
      wayfindingOnly
        ? OPENMAP_WAYFINDING_ONLY_TEXT
        : '只开放地铁物料（线路图、站名、方向、站台牌、导视牌），中国铁路 / 有轨电车等非地铁线路不会抽到。',
      `许可与来源：${OPENMAP_LICENSE_TEXT}`,
      '群主或管理员可直接发送「/数据源 北京 大连」调整城市，或「/数据源 服务器」切回服务器线网。',
    ];
    if (unsupportedSavedCities.length) {
      lines.push(
        `注意：已启用城市里 ${unsupportedSavedCities.join('、')} 暂无本地样式，随机物料不会从它们抽取；当前可抽取城市：${formatCityList(supportedCities)}。`,
      );
    } else if (supportedCities.length) {
      lines.push(`随机物料当前可抽取城市：${formatCityList(supportedCities)}。`);
    }
    if (!directory.ok) {
      lines.push('（官方城市目录暂时不可用，暂只显示已保存的城市 id。）');
    }
    return lines.join('\n');
  }
  return [
    '本群物料数据源：服务器线网。',
    '19 个系统模板都可用（路牌 / 楼牌 / 公交站牌 / 地铁）。',
    '群主或管理员可发送「/数据源 示例」切到沈阳示例线网（只开放地铁物料）。',
    '也可以直接发送「/数据源 北京 大连」切到 CGo OpenMap 官方城市数据（1-12 个城市，只开放地铁物料）。',
  ].join('\n');
}

function materialSourceUsage(current) {
  const lines = [`本群物料数据源：${sourceLabel(current.source)}。`];
  if (current.source === MATERIAL_SOURCE_OPENMAP) {
    lines.push(
      '用法：/数据源 查看；/数据源 北京 大连（可用中文名或城市 id，1-12 个，可直接写城市名）；/数据源 沈阳 北京（沈阳可与其它城市混选，沈阳出全部地铁模板，其它城市出本地样式导视牌）；/数据源 全部（最多 12 个）；/数据源 服务器、/数据源 示例 切换（仅群主或管理员）。',
    );
  } else {
    lines.push(
      '用法：/数据源 查看；/数据源 服务器、/数据源 示例 切换；/数据源 北京 大连 可切到 CGo OpenMap 官方城市数据（沈阳可与其它城市混选，仅群主或管理员）。',
    );
  }
  return lines.join('\n');
}

/** `/数据源 开放地图` 无城市参数时的用法与示例。 */
function openMapSourceUsage(current) {
  const lines = [];
  if (current.source === MATERIAL_SOURCE_OPENMAP && current.cities.length) {
    lines.push(`当前已启用城市：${current.cities.join('、')}。`);
  }
  lines.push(
    '用法：/数据源 北京 大连（1-12 个城市，可直接写城市名或 id；「开放地图」前缀可省）',
    '示例：/数据源 北京；/数据源 沈阳 北京（沈阳与其它城市混选）；/数据源 全部（启用官方源里已有本地样式、可抽随机物料的城市，最多 12 个）',
    `许可与来源：${OPENMAP_LICENSE_TEXT}`,
    '只开放地铁物料；沈阳以外的城市只出导视牌并套本地样式（近似还原，效果会有折损），沈阳可与它们混选且仍出全部地铁模板。混选遇到暂无本地样式的城市会被忽略并在成功回复里提示。群主或管理员可用「/数据源 服务器」切回服务器线网。',
  );
  return lines.join('\n');
}

function materialSourcePermissionDenied(context) {
  if (normalizeRole(context?.role) === 'unknown') {
    return '暂时无法确认你的群身份，请联系机器人管理员切换本群物料数据源。';
  }
  return '只有群主或管理员可以切换本群物料数据源。';
}

function canEditMaterialSource({ context, config, moduleStore, groupId }) {
  if (moduleStore && typeof moduleStore.findGroupKey === 'function') {
    return canEdit(context, config, moduleStore, groupId);
  }
  // 直接调用（没有模块存储）时退回角色判断，与 canEdit 的默认值一致。
  const editors = config?.modules?.editors ?? ['owner', 'admin'];
  const role = normalizeRole(context?.role);
  return role !== 'unknown' && editors.includes(role);
}

function sourceLabel(source) {
  if (source === MATERIAL_SOURCE_SAMPLE) {
    return '沈阳示例线网';
  }
  if (source === MATERIAL_SOURCE_OPENMAP) {
    return 'CGo OpenMap 官方城市数据';
  }
  return '服务器线网';
}

async function renderMaterial({ command, spec, config, context, fetchImpl, logger, store }) {
  const groupId = context?.kind === 'group' ? String(context.groupId ?? '') : '';
  const sourceConfig = getMaterialSourceConfig(groupId, config, store);
  const dataSource = sourceConfig.source;

  // 示例线网 / OpenMap 官方城市数据只开放地铁族：在本地拦掉，避免白跑网页渲染再拿 400。
  if (
    (dataSource === MATERIAL_SOURCE_SAMPLE || dataSource === MATERIAL_SOURCE_OPENMAP) &&
    ['roadsign', 'buildingsign', 'stopsign'].includes(command)
  ) {
    return {
      handled: true,
      reply:
        dataSource === MATERIAL_SOURCE_OPENMAP ? OPENMAP_SCOPE_LIMIT_TEXT : SAMPLE_SCOPE_LIMIT_TEXT,
    };
  }
  if (dataSource === MATERIAL_SOURCE_OPENMAP && !sourceConfig.cities.length) {
    return { handled: true, reply: OPENMAP_EMPTY_CITIES_TEXT };
  }

  // 沈阳以外的 OpenMap 城市只出「本地样式」模板（当前＝导视牌）。
  // 多城混选不整单限制：含沈阳时 /地铁 仍出线路图（沈阳部分），非沈阳城市由服务端按城市收敛；
  // 只有非沈阳城市时把 /地铁 改成 custom，保证 /地铁 仍能出本地样式导视牌。
  const hasNonShenyangCity = isOpenMapWayfindingOnlySource(sourceConfig);
  const hasShenyangCity =
    sourceConfig.source === MATERIAL_SOURCE_OPENMAP &&
    sourceConfig.cities.some(
      (cityId) => String(cityId).trim().toLowerCase() === MATERIAL_SHENYANG_CITY_ID,
    );
  const kind =
    hasNonShenyangCity && !hasShenyangCity && spec.kind === 'metro_line' ? 'custom' : spec.kind;
  const baseUrl = String(config?.yct?.baseUrl ?? '').replace(/\/+$/, '');
  if (!baseUrl) {
    return { handled: true, reply: '物料服务地址还没有配置，请联系管理员。' };
  }
  const timeoutMs = materialTimeoutMs(config);
  const secret = materialSecret(config);
  const requestBody = {
    kind,
    dataSource,
    ...(dataSource === MATERIAL_SOURCE_OPENMAP ? { cities: sourceConfig.cities } : {}),
  };
  const body = JSON.stringify(requestBody);
  const signature = createMaterialSignature(secret, body);

  let response;
  let payload = null;
  let requestStage = 'headers';
  const requestSignal = AbortSignal.timeout(timeoutMs);
  const requestStartedAt = Date.now();
  try {
    response = await fetchImpl(`${baseUrl}/api/qq-bot/materials/render`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        [MATERIAL_SIGNATURE_HEADER]: signature,
      },
      body,
      signal: requestSignal,
    });
    requestStage = 'body';
    try {
      payload = await response.json();
    } catch (error) {
      // fetch 在收到响应头时就会完成；读 PNG JSON 期间仍可能被同一个截止信号中止。
      if (requestSignal.aborted || isTimeoutError(error)) throw error;
      payload = null;
    }
  } catch (error) {
    const elapsedMs = Date.now() - requestStartedAt;
    logger?.warn(
      `${spec.title} 请求物料服务失败（耗时 ${elapsedMs}ms，超时 ${timeoutMs}ms，目标 ${baseUrl}）：阶段 ${requestStage}，请求 ${response?.headers?.get?.('x-yct-material-request-id') ?? 'unknown'}`,
      error,
    );
    return {
      handled: true,
      reply:
        requestSignal.aborted || isTimeoutError(error)
          ? '物料生成超时了，请稍后再试。'
          : '暂时连不上物料服务，请稍后再试。',
    };
  }

  const requestId = response.headers?.get?.('x-yct-material-request-id') ?? 'unknown';
  const elapsedMs = Date.now() - requestStartedAt;
  if (!response.ok) {
    logger?.warn(
      `物料服务返回 ${response.status}（${payload?.error ?? 'unknown'}）：${payload?.message ?? ''}（耗时 ${elapsedMs}ms，超时 ${timeoutMs}ms，请求 ${requestId}）`,
    );
    return {
      handled: true,
      reply: describeRenderFailure({ status: response.status, payload, dataSource }),
    };
  }
  if (payload?.ok !== true) {
    logger?.warn(`物料服务返回了无法识别的数据：${JSON.stringify(payload?.error ?? payload)}`);
    return {
      handled: true,
      reply: describeRenderFailure({ status: 200, payload, dataSource }),
    };
  }

  const parsed = normalizeRenderPayload(payload, dataSource);
  if (!parsed.ok) {
    logger?.warn(`物料响应缺少必要字段：${parsed.reason}`);
    return { handled: true, reply: parsed.reply };
  }

  logger?.info(
    `物料服务出图完成（耗时 ${elapsedMs}ms，请求 ${requestId}，模板 ${payload.template?.id ?? 'unknown'}，数据源 ${dataSource}）`,
  );
  const qrDataUrl = parsed.shareUrl ? await createQrDataUrl(parsed.shareUrl, logger) : '';
  const card = buildSignageCard({
    spec,
    context,
    payload: parsed,
    qrDataUrl,
  });
  return {
    handled: true,
    reply: buildRenderReply({
      command,
      payload: parsed,
      dataSource,
      localStyleOnly: hasNonShenyangCity,
    }),
    card,
  };
}

function normalizeRenderPayload(payload, dataSource) {
  const pngBase64 = typeof payload?.pngBase64 === 'string' ? payload.pngBase64.trim() : '';
  if (!pngBase64) {
    return { ok: false, reason: '缺 pngBase64', reply: '物料服务没有返回图片，请稍后再试。' };
  }
  const widthPx = toPositiveInteger(payload.widthPx);
  const heightPx = toPositiveInteger(payload.heightPx);
  if (!widthPx || !heightPx) {
    return { ok: false, reason: '缺尺寸', reply: '物料服务返回的图片尺寸不完整，请稍后再试。' };
  }
  const card = payload.card && typeof payload.card === 'object' ? payload.card : null;
  if (!card) {
    return { ok: false, reason: '缺 card', reply: '物料服务返回的卡片信息不完整，请稍后再试。' };
  }
  const source = normalizeSourceDescriptor(payload.source, dataSource);
  if (dataSource === MATERIAL_SOURCE_SAMPLE || dataSource === MATERIAL_SOURCE_OPENMAP) {
    // 缺许可就不出图：示例线网 / OpenMap 官方城市数据必须能标注来源与许可（方案 4.6）。
    if (
      source.kind !== dataSource ||
      !String(source.licenseName ?? '').trim() ||
      !String(source.licenseUrl ?? '').trim()
    ) {
      return {
        ok: false,
        reason: `${dataSource} 缺许可字段`,
        reply:
          dataSource === MATERIAL_SOURCE_OPENMAP
            ? OPENMAP_LICENSE_MISSING_TEXT
            : SAMPLE_LICENSE_MISSING_TEXT,
      };
    }
  }
  const shareUrl = typeof payload.shareUrl === 'string' ? payload.shareUrl.trim() : '';
  const code = typeof payload.code === 'string' ? payload.code.trim() : '';
  const template =
    payload.template && typeof payload.template === 'object'
      ? {
          title: String(payload.template.title ?? '').slice(0, 40),
          version: toPositiveInteger(payload.template.version) || 1,
        }
      : { title: '', version: 1 };
  return {
    ok: true,
    pngBase64,
    widthPx,
    heightPx,
    card,
    source,
    shareUrl,
    code,
    template,
  };
}

function normalizeSourceDescriptor(source, dataSource) {
  const kind =
    source?.kind === MATERIAL_SOURCE_SAMPLE
      ? MATERIAL_SOURCE_SAMPLE
      : source?.kind === MATERIAL_SOURCE_OPENMAP
        ? MATERIAL_SOURCE_OPENMAP
        : 'server';
  const fallbackName =
    dataSource === MATERIAL_SOURCE_SAMPLE
      ? '沈阳示例线网'
      : dataSource === MATERIAL_SOURCE_OPENMAP
        ? 'CGo OpenMap 官方城市数据'
        : '临东市线网';
  return {
    kind:
      dataSource === MATERIAL_SOURCE_SAMPLE || dataSource === MATERIAL_SOURCE_OPENMAP
        ? kind
        : 'server',
    name: String(source?.name ?? fallbackName)
      .trim()
      .slice(0, 60),
    licenseName: String(source?.licenseName ?? '').trim(),
    licenseUrl: String(source?.licenseUrl ?? '').trim(),
  };
}

function buildSignageCard({ spec, context, payload, qrDataUrl }) {
  const card = payload.card;
  const kind = normalizeKind(card.kind, spec.kind);
  const meta = buildCardMeta({ card, payload, kind });
  const shareUrl = payload.shareUrl || '';
  return {
    type: 'signage',
    title: cleanText(card.title, 24) || spec.title,
    eyebrow: cleanText(card.eyebrow, 40) || `城市物料盲盒 · ${displayDate(context)}`,
    color: normalizeColor(card.color) ?? MATERIAL_PROJECT_ACCENT,
    icon: iconByKind[kind] ?? spec.icon,
    headline: cleanText(card.headline, 40) || spec.title,
    subline: cleanText(card.subline, 60),
    meta,
    imageDataUri: `data:image/png;base64,${payload.pngBase64}`,
    imageWidthPx: payload.widthPx,
    imageHeightPx: payload.heightPx,
    qrDataUrl: qrDataUrl || undefined,
    shareUrl: shareUrl || undefined,
    date: context?.date || shanghaiDateKey(),
    footer: cleanText(card.footer, 80) || MATERIAL_FOOTER,
  };
}

/**
 * 卡片 meta：网页端已给编号 / 数据源 / 模板；示例线网与 OpenMap 官方城市数据再补一条
 * 许可标注，渲染器最多显示 4 条，所以把许可放在第 2 条，避免被截掉。
 */
function buildCardMeta({ card, payload, kind }) {
  const lines = Array.isArray(card.meta)
    ? card.meta.map((line) => cleanText(line, 80)).filter(Boolean)
    : [];
  const meta = [];
  const codeLine =
    lines[0] ??
    [
      payload.code ? `编号 ${payload.code}` : '',
      `数据来自${describeSourceLabel(kind, payload.source)}`,
    ]
      .filter(Boolean)
      .join(' · ');
  if (codeLine) {
    meta.push(codeLine);
  }
  if (payload.source.kind === MATERIAL_SOURCE_SAMPLE && !lines.some(isLicenseLine)) {
    meta.push(SAMPLE_LICENSE_TEXT);
  }
  if (payload.source.kind === MATERIAL_SOURCE_OPENMAP && !lines.some(isOpenMapLicenseLine)) {
    meta.push(OPENMAP_LICENSE_TEXT);
  }
  for (const line of lines.slice(1)) {
    if (meta.length >= 4) {
      break;
    }
    if (line && !meta.includes(line)) {
      meta.push(line);
    }
  }
  if (meta.length < 4 && payload.template.title) {
    const templateLine = `模板：${payload.template.title}（v${payload.template.version}）`;
    if (!meta.includes(templateLine)) {
      meta.push(templateLine);
    }
  }
  return meta.slice(0, 4);
}

function buildRenderReply({ command, payload, dataSource, localStyleOnly = false }) {
  const { card, source } = payload;
  const title = cleanText(card.title, 24) || renderCommandSpecs[command]?.title || '随机物料';
  const headline = cleanText(card.headline, 40);
  const lines = [headline ? `${title}：${headline}` : title];
  const subline = cleanText(card.subline, 60);
  if (subline) {
    lines.push(subline);
  }
  const codeAndTemplate = [
    payload.code ? `编号：${payload.code}` : '',
    payload.template.title ? `模板：${payload.template.title}（v${payload.template.version}）` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  if (codeAndTemplate) {
    lines.push(codeAndTemplate);
  }
  lines.push(`数据源：${source.name || sourceLabel(dataSource)}`);
  if (source.kind === MATERIAL_SOURCE_SAMPLE) {
    lines.push(SAMPLE_LICENSE_TEXT);
  } else if (source.kind === MATERIAL_SOURCE_OPENMAP) {
    lines.push(OPENMAP_LICENSE_TEXT);
  }
  if (localStyleOnly) {
    // 只在真正抽到物料后追加：前置的 scope 拦截已由本地 / 服务端错误提示覆盖。
    lines.push(OPENMAP_WAYFINDING_ONLY_TEXT);
  }
  if (payload.shareUrl) {
    lines.push('扫码或打开链接，30 天内可在雨城通工作台继续编辑：');
    lines.push(payload.shareUrl);
  }
  lines.push(MATERIAL_FOOTER);
  return lines.join('\n');
}

function describeSourceLabel(kind, source) {
  if (source.kind === MATERIAL_SOURCE_SAMPLE) {
    // 示例线网已切到 CGo OpenMap 沈阳（AGPL-3.0 / ODbL），来源站不再是 railmapgen.org；
    // 许可名仍取网页端返回的 source.licenseName，不在机器人侧写死。
    return `${source.name} · ${source.licenseName} · centralgo.site`;
  }
  if (source.kind === MATERIAL_SOURCE_OPENMAP) {
    return `${source.name} · ${source.licenseName} · centralgo.site`;
  }
  const labels = {
    road_sign: '临东市地图道路标记',
    address_sign: '临东市地图地点与已发布 POI 地址',
    bus_stop: '临东市已发布公交线路与站点',
    metro_line: '临东市已发布地铁线路与站点',
    custom: '临东市已发布地铁线路与站点（导视牌示例）',
  };
  return labels[kind] ?? '临东市线网';
}

function describeRenderFailure({ status, payload, dataSource }) {
  const code = typeof payload?.error === 'string' ? payload.error : '';
  if (code === 'invalid_signature' || (!code && status === 403)) {
    return '物料功能还没有配置完成，请联系管理员。';
  }
  if (code === 'rate_limited' || (!code && status === 429)) {
    const seconds = Number(payload?.retryAfterSeconds);
    return Number.isFinite(seconds) && seconds > 0
      ? `物料生成得有点快，请 ${Math.ceil(seconds)} 秒后再试。`
      : '物料生成得有点快，请稍后再试。';
  }
  if (code === 'source_scope_limited') {
    return dataSource === MATERIAL_SOURCE_OPENMAP
      ? OPENMAP_SCOPE_LIMIT_TEXT
      : SAMPLE_SCOPE_LIMIT_TEXT;
  }
  if (code === 'no_candidate' || (!code && status === 404)) {
    return dataSource === MATERIAL_SOURCE_OPENMAP
      ? '暂时没有抽到可用的 CGo OpenMap 地铁物料数据，换个城市或稍后再试。'
      : '暂时没有抽到可用的物料数据，换个指令或稍后再试。';
  }
  if (code === 'sample_unavailable') {
    return '示例线网暂时不可用，请稍后再试。群主或管理员可以发送「/数据源 服务器」切回服务器线网。';
  }
  if (code === 'openmap_unavailable') {
    return OPENMAP_UNAVAILABLE_TEXT;
  }
  if (code === 'openmap_city_unsupported') {
    const message = typeof payload?.message === 'string' ? payload.message.trim() : '';
    return message || OPENMAP_CITY_UNSUPPORTED_TEXT;
  }
  if (code === 'source_unavailable' || (!code && status === 503)) {
    if (dataSource === MATERIAL_SOURCE_SAMPLE) {
      return '示例线网暂时不可用，请稍后再试。群主或管理员可以发送「/数据源 服务器」切回服务器线网。';
    }
    if (dataSource === MATERIAL_SOURCE_OPENMAP) {
      return OPENMAP_UNAVAILABLE_TEXT;
    }
    return '物料数据源暂时不可用，请稍后再试。';
  }
  if (code === 'invalid_request' || (!code && status === 400)) {
    return '物料请求没有通过校验，请稍后再试。';
  }
  // 网页端有自己的软超时（小于机器人请求超时）：拿到 504 render_timeout 说明是服务端
  // 出图慢，不是连接问题；给和机器人侧超时一致的文案，避免误导成「出图失败」。
  if (code === 'render_timeout' || (!code && status === 504)) {
    return '物料生成超时了，请稍后再试。';
  }
  if (status >= 500) {
    return '出图失败，请稍后再试。';
  }
  return '物料生成没有成功，请稍后再试。';
}

/**
 * 生成 `x-yct-bot-signature` 头：`<unix秒>.<nonce>.<hex(HMAC-SHA256(secret, "<unix秒>.<nonce>.<sha256(body)>"))>`。
 * 网页端实现见 apps/web/lib/qq-bot-signature.ts，两边必须保持一致；每次请求生成新 nonce 供服务端去重。
 */
export function createMaterialSignature(secret, body, timestampSeconds, nonce) {
  const timestamp =
    Number.isInteger(timestampSeconds) && timestampSeconds > 0
      ? timestampSeconds
      : Math.floor(Date.now() / 1000);
  const requestNonce =
    typeof nonce === 'string' && nonce.trim() ? nonce.trim() : randomBytes(16).toString('hex');
  const bodyHash = createHash('sha256').update(String(body), 'utf8').digest('hex');
  const signature = createHmac('sha256', String(secret))
    .update(`${timestamp}.${requestNonce}.${bodyHash}`, 'utf8')
    .digest('hex');
  return `${timestamp}.${requestNonce}.${signature}`;
}

async function createQrDataUrl(text, logger) {
  try {
    return await QRCode.toDataURL(text, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 104,
      color: { dark: '#263c3a', light: '#ffffff' },
    });
  } catch (error) {
    logger?.warn('生成物料二维码失败：', error);
    return '';
  }
}

function materialSecret(config) {
  return String(config?.materials?.secret ?? '').trim();
}

function materialTimeoutMs(config) {
  const value = Number(config?.materials?.timeoutMs);
  return Number.isFinite(value) && value >= 1000 ? Math.round(value) : DEFAULT_MATERIAL_TIMEOUT_MS;
}

function isTimeoutError(error) {
  return (
    error?.name === 'TimeoutError' ||
    error?.name === 'AbortError' ||
    error?.code === 'ABORT_ERR' ||
    error?.code === 'ETIMEDOUT'
  );
}

function normalizeKind(value, fallback) {
  const kind = String(value ?? '').trim();
  if (['road_sign', 'address_sign', 'bus_stop', 'metro_line', 'custom'].includes(kind)) {
    return kind;
  }
  return fallback === 'random' ? 'custom' : fallback;
}

function normalizeColor(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^#[0-9a-fA-F]{6}$/u.test(text) ? text : '';
}

/**
 * 许可行识别：示例线网已从 RMP 画廊（CC BY-NC-SA 4.0 · railmapgen.org）切到
 * CGo OpenMap 沈阳（AGPL-3.0 / ODbL · centralgo.site）。新旧文本都要认：
 * 网页端已给许可行时不重复追加，旧卡片 / 旧数据也不能漏标。
 */
function isLicenseLine(line) {
  const text = String(line ?? '');
  return (
    text.includes('CC BY-NC-SA') ||
    text.includes('railmapgen.org') ||
    text.includes('AGPL-3.0 / ODbL') ||
    text.includes('centralgo.site')
  );
}

/** 网页端 openmap 卡片的 meta 首行已带许可与来源站，避免重复追加。 */
function isOpenMapLicenseLine(line) {
  return (
    String(line ?? '').includes('AGPL-3.0 / ODbL') || String(line ?? '').includes('centralgo.site')
  );
}

function toPositiveInteger(value) {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

function cleanText(value, maxLength) {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, maxLength);
}

function displayDate(context) {
  const date = context?.date || shanghaiDateKey();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  return match ? `${match[1]}年${match[2]}月${match[3]}日` : date;
}

function normalizeRole(value) {
  const role = String(value ?? '').toLowerCase();
  return role === 'owner' || role === 'admin' || role === 'member' ? role : 'unknown';
}
