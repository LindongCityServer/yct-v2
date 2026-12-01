import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * 按群保存的物料数据源。
 *
 * - `server`：服务器真实线网（默认），19 个系统模板都可用；
 * - `sample`：Rail Map Painter 沈阳示例线网，只开放地铁物料，必须带许可标注；
 * - `openmap`：CGo OpenMap 官方城市数据（1..12 个城市），只开放地铁物料，
 *   必须带 AGPL-3.0 / ODbL 许可与 centralgo.site 来源标注。
 *
 * 单独一个 JSON 文件（默认 `state/material-sources.json`），不跟模块开关混在一起：
 * 模块开关由 `/模块` 维护、这个值由 `/数据源` 维护，写坏一个不影响另一个。
 * 写入使用临时文件 + rename，读取在构造时完成；机器人是唯一写入者。
 *
 * 存储结构（在 version 1 上扩展 cities，旧文件继续可读）：
 * `{ version: 1, groups: { [groupId]: { source, cities?, updatedAt, updatedByRole, updatedByName } } }`。
 * 旧文件（没有 cities）继续可读：server / sample 视为空数组，openmap 缺城市则回退默认。
 */

export const MATERIAL_SOURCE_SERVER = 'server';
export const MATERIAL_SOURCE_SAMPLE = 'sample';
export const MATERIAL_SOURCE_OPENMAP = 'openmap';

export const materialSourceValues = [
  MATERIAL_SOURCE_SERVER,
  MATERIAL_SOURCE_SAMPLE,
  MATERIAL_SOURCE_OPENMAP,
];

/**
 * 示例线网对应的城市名：示例线网固定是沈阳示例线网。
 * 天气默认地点（`/天气` 不写城市时按本群数据源推断）等需要“城市中文名”的地方
 * 统一从这里取，避免「沈阳」硬编码散落到多个文件。
 */
export const MATERIAL_SAMPLE_CITY_NAME = '沈阳';

/**
 * 沈阳的 OpenMap 官方城市 id（官方城市目录里的 `shenyang`）。
 *
 * 只有它等同于「沈阳示例」：本地样式还原能力目前只覆盖沈阳，沈阳以外的 OpenMap
 * 城市随机物料只抽导视牌模板。与 `apps/web/lib/qq-bot-material.ts` 的
 * `QQ_BOT_MATERIAL_SHENYANG_CITY_ID` 必须保持一致。
 */
export const MATERIAL_SHENYANG_CITY_ID = 'shenyang';

/**
 * OpenMap 城市列表里是否包含沈阳以外的城市。
 *
 * 只用于提示文案与「仅非沈阳城市时把 /地铁 改成 custom」的提前收敛；
 * 多城混选（如 `['shenyang', 'beijing']`）不整单限制：随机物料按站抽取、按城市分别收敛，
 * 沈阳出全部地铁模板，非沈阳城市只出本地样式导视牌。只做城市列表判断；
 * 数据源是否为 openmap 由调用方负责。
 */
export function hasNonShenyangOpenMapCity(cities) {
  return (Array.isArray(cities) ? cities : []).some(
    (cityId) =>
      String(cityId ?? '')
        .trim()
        .toLowerCase() !== MATERIAL_SHENYANG_CITY_ID,
  );
}

export const materialSourceLabels = {
  [MATERIAL_SOURCE_SERVER]: '服务器线网',
  [MATERIAL_SOURCE_SAMPLE]: `${MATERIAL_SAMPLE_CITY_NAME}示例线网`,
  [MATERIAL_SOURCE_OPENMAP]: 'CGo OpenMap 官方城市数据',
};

/** 一次最多启用多少个 OpenMap 城市（与网页端 normalize 的上限一致）。 */
export const MATERIAL_SOURCE_MAX_OPENMAP_CITIES = 12;

/** 城市 id 口径：与 apps/web/lib/openmap-city-source.ts 的 isOpenMapCityId 保持一致。 */
const openMapCityIdPattern = /^[a-z0-9][a-z0-9_-]{0,40}$/u;

/** 把外部输入（配置 / 文件 / 命令参数）收敛成合法的数据源；非法值返回 ''。 */
export function normalizeMaterialSource(value) {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (
    text === MATERIAL_SOURCE_SERVER ||
    text === '真实' ||
    text === '服务器' ||
    text === '服务器线网'
  ) {
    return MATERIAL_SOURCE_SERVER;
  }
  if (
    text === MATERIAL_SOURCE_SAMPLE ||
    text === '示例' ||
    text === '示例线网' ||
    text === '沈阳' ||
    text === '沈阳示例线网'
  ) {
    return MATERIAL_SOURCE_SAMPLE;
  }
  if (
    text === MATERIAL_SOURCE_OPENMAP ||
    text === '开放地图' ||
    text === '官方地图' ||
    text === '官方城市' ||
    text === 'cgo' ||
    text === 'cgoopenmap' ||
    text === 'cgo openmap'
  ) {
    return MATERIAL_SOURCE_OPENMAP;
  }
  return '';
}

/**
 * 归一化 OpenMap 城市 id 列表：只保留合法 slug（小写、去重、保序），上限 12 个。
 * 非法项直接忽略，由调用方（指令）给用户可读提示。
 */
export function normalizeMaterialCities(value) {
  const list = Array.isArray(value) ? value : [];
  const cities = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== 'string') {
      continue;
    }
    const cityId = item.trim().toLowerCase();
    if (!openMapCityIdPattern.test(cityId) || seen.has(cityId)) {
      continue;
    }
    seen.add(cityId);
    cities.push(cityId);
    if (cities.length >= MATERIAL_SOURCE_MAX_OPENMAP_CITIES) {
      break;
    }
  }
  return cities;
}

export function materialSourceLabel(value) {
  return materialSourceLabels[normalizeMaterialSource(value)] ?? materialSourceLabels.server;
}

/** 是否是需要许可标注的示例线网。 */
export function isSampleMaterialSource(value) {
  return normalizeMaterialSource(value) === MATERIAL_SOURCE_SAMPLE;
}

/** 是否是需要许可标注的 CGo OpenMap 官方城市数据。 */
export function isOpenMapMaterialSource(value) {
  return normalizeMaterialSource(value) === MATERIAL_SOURCE_OPENMAP;
}

export class MaterialSourceStore {
  constructor({ path = '', logger } = {}) {
    this.path = path;
    this.logger = logger;
    this.data = emptyConfig();
    this.load();
  }

  load() {
    if (!this.path || !existsSync(this.path)) {
      this.data = emptyConfig();
      return this.data;
    }
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch (error) {
      // 文件损坏时回退默认（server），但不要删除文件：留给人工排查，下一次写入会覆盖。
      this.logger?.warn(`读取物料数据源配置失败，先按默认服务器线网处理：${error.message}`);
      this.data = emptyConfig();
      return this.data;
    }
    this.data = normalizeConfig(parsed, this.logger);
    return this.data;
  }

  getSource(groupId) {
    const entry = this.data.groups[String(groupId ?? '').trim()];
    return normalizeMaterialSource(entry?.source) || MATERIAL_SOURCE_SERVER;
  }

  /** 读取一个群的数据源配置：`{ source, cities }`；cities 只在 openmap 下非空。 */
  getSourceConfig(groupId) {
    const entry = this.data.groups[String(groupId ?? '').trim()];
    const source = normalizeMaterialSource(entry?.source) || MATERIAL_SOURCE_SERVER;
    return {
      source,
      cities: source === MATERIAL_SOURCE_OPENMAP ? normalizeMaterialCities(entry?.cities) : [],
    };
  }

  getEntry(groupId) {
    const entry = this.data.groups[String(groupId ?? '').trim()];
    return entry ? { ...entry, ...(entry.cities ? { cities: [...entry.cities] } : {}) } : null;
  }

  /**
   * 写入一个群的数据源。返回 { ok, changed, before, source, cities, entry }，
   * 由调用方负责权限校验和回复文案。
   *
   * openmap 必须同时给出 1..12 个合法城市 id；切换到 server / sample 时清空 cities。
   */
  setSource(groupId, source, actor = {}, cities = []) {
    const key = String(groupId ?? '').trim();
    if (!key) {
      return { ok: false, reason: 'missing_group' };
    }
    const next = normalizeMaterialSource(source);
    if (!next) {
      return { ok: false, reason: 'invalid_source' };
    }
    const nextCities = next === MATERIAL_SOURCE_OPENMAP ? normalizeMaterialCities(cities) : [];
    if (next === MATERIAL_SOURCE_OPENMAP && !nextCities.length) {
      return { ok: false, reason: 'missing_cities' };
    }
    const before = this.getSourceConfig(key);
    const sameCities =
      before.source === next &&
      (next !== MATERIAL_SOURCE_OPENMAP ||
        (before.cities.length === nextCities.length &&
          before.cities.every((cityId, index) => cityId === nextCities[index])));
    if (sameCities) {
      return {
        ok: true,
        changed: false,
        before: before.source,
        source: next,
        cities: [...before.cities],
        entry: this.getEntry(key),
      };
    }
    const entry = {
      source: next,
      ...(nextCities.length ? { cities: nextCities } : {}),
      updatedAt: new Date().toISOString(),
      updatedByRole: normalizeRole(actor.role),
      updatedByName: String(actor.name ?? '').slice(0, 40),
    };
    this.data.groups[key] = entry;
    this.persist();
    return {
      ok: true,
      changed: true,
      before: before.source,
      source: next,
      cities: nextCities,
      entry: { ...entry, ...(nextCities.length ? { cities: [...nextCities] } : {}) },
    };
  }

  /** 只读摘要，给 `--check` 和排障用；群号在这里保持原样，日志里再打码。 */
  describeGroups() {
    return Object.entries(this.data.groups).map(([key, entry]) => ({
      key,
      source: normalizeMaterialSource(entry.source) || MATERIAL_SOURCE_SERVER,
      cities: normalizeMaterialCities(entry.cities),
      updatedAt: entry.updatedAt ?? '',
      updatedByRole: entry.updatedByRole ?? '',
      updatedByName: entry.updatedByName ?? '',
    }));
  }

  persist() {
    if (!this.path) {
      return;
    }
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const temporary = `${this.path}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
      renameSync(temporary, this.path);
    } catch (error) {
      this.logger?.warn(`保存物料数据源配置失败：${error.message}`);
    }
  }
}

function emptyConfig() {
  return { version: 1, groups: {} };
}

/** 只接受已知字段和合法数据源；未知字段直接丢弃，避免手写 JSON 影响读取。 */
export function normalizeConfig(input, logger) {
  const data = emptyConfig();
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    logger?.warn('物料数据源配置不是 JSON 对象，已按默认服务器线网处理。');
    return data;
  }
  data.version = Number.isInteger(input.version) ? input.version : 1;
  const groups = input.groups;
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) {
    return data;
  }
  for (const [groupId, raw] of Object.entries(groups)) {
    const key = String(groupId ?? '').trim();
    if (!key || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
      continue;
    }
    const source = normalizeMaterialSource(raw.source);
    if (!source) {
      logger?.warn(`物料数据源配置里群 ${key} 的 source 不合法，已忽略该群。`);
      continue;
    }
    // 旧文件没有 cities：server / sample 视为空；openmap 缺城市不可用，回退默认。
    const cities = source === MATERIAL_SOURCE_OPENMAP ? normalizeMaterialCities(raw.cities) : [];
    if (source === MATERIAL_SOURCE_OPENMAP && !cities.length) {
      logger?.warn(
        `物料数据源配置里群 ${key} 的 openmap 城市列表缺失或不合法，已按默认服务器线网处理。`,
      );
      continue;
    }
    data.groups[key] = {
      source,
      ...(cities.length ? { cities } : {}),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      updatedByRole: typeof raw.updatedByRole === 'string' ? raw.updatedByRole : '',
      updatedByName: typeof raw.updatedByName === 'string' ? raw.updatedByName : '',
    };
  }
  return data;
}

function normalizeRole(value) {
  const role = String(value ?? '').toLowerCase();
  return role === 'owner' || role === 'admin' || role === 'member' ? role : 'unknown';
}

// ---------------------------------------------------------------------------
// 进程内实例：bot 会显式构造并传入 store；直接调用指令时按 config 复用。
// ---------------------------------------------------------------------------

const storesByConfig = new WeakMap();
let fallbackStore = null;

export function materialSourceStoreFor(config) {
  if (config && typeof config === 'object') {
    let store = storesByConfig.get(config);
    if (!store) {
      store = new MaterialSourceStore({
        path: config.materials?.sourcePath ?? '',
        logger: config.materials?.logger,
      });
      storesByConfig.set(config, store);
    }
    return store;
  }
  fallbackStore ??= new MaterialSourceStore({ path: '' });
  return fallbackStore;
}

/**
 * 读取一个群的数据源；不传 store 时按 config.materials.sourcePath 复用实例。
 * 默认值固定为 `server`。
 */
export function getMaterialSource(groupId, config, store) {
  return (store ?? materialSourceStoreFor(config)).getSource(groupId);
}

/** 读取一个群的完整数据源配置 `{ source, cities }`（cities 仅 openmap 非空）。 */
export function getMaterialSourceConfig(groupId, config, store) {
  return (store ?? materialSourceStoreFor(config)).getSourceConfig(groupId);
}

export function setMaterialSource(groupId, source, { config, store, actor, cities } = {}) {
  return (store ?? materialSourceStoreFor(config)).setSource(groupId, source, actor, cities);
}

/** 默认 state 路径下的文件位置；给测试和文档用。 */
export function defaultMaterialSourcePath(botRoot) {
  return join(botRoot, 'state', 'material-sources.json');
}
