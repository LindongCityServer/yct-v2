import { createRequire } from 'node:module';
import type { LocalizedLabelMap } from '@yct/contracts';
import { pinyin } from 'pinyin-pro';
import {
  mapMarkerLabelTranslationEntityId,
  roadNameTranslationEntityId,
} from './entity-translation-keys';
import { toUppercaseRoadPinyin } from './chinese-pinyin';
import englishDictionaryJson from './data/map-poi-translations.en.json';

/**
 * 一次性英文译名表：`源名称 -> English label`。
 *
 * 初版 POI 数量不多时，直接对全量名称做一次人工/大模型翻译，比维护复杂翻译引擎更划算。
 * 这里作为「首选英文译名」使用；只有新出现、表里没有的名称才回落到规则生成。
 */
const englishDictionary = englishDictionaryJson as Record<string, string>;

/**
 * 生产端地图 POI 的初级翻译生成器。
 *
 * 目标不是替代人工审校，而是让当前语言不是简体中文时，地图上的 POI 至少有一个
 * 可读的英文/繁体名称，并把生产端已经存在的人工译名原样保留下来。
 *
 * 规则：
 * - 已有 `localizedLabels` 的语种一律优先使用，不覆盖人工译名；
 * - 繁体中文使用 OpenCC 标准简繁转换（不转换地区用词）；
 * - 英文优先采用「地名拼音 + 类别英文后缀」，与现有地图译名（如 `Huapu St.`）保持同一风格；
 * - 站名/地铁站等交通导视沿用生产端的大写拼音习惯。
 *
 * 生成结果写入 `map-poi-translations.seed.json`，运行时由翻译仓储导入；不要在前端引用本模块。
 */

export interface ProductionMapPoiMarker {
  id: string;
  label: string;
  categoryId?: string;
  localizedLabels?: LocalizedLabelMap;
}

export interface MapPoiTranslationSeedRecord {
  entityKind: 'map_marker';
  entityId: string;
  sourceText: string;
  localizedLabels: LocalizedLabelMap;
  roadSignPinyin?: string;
}

export interface MapPoiTranslationSeed {
  version: 1;
  generatedAt: string;
  sourceUrl: string;
  totalMarkers: number;
  totalLabels: number;
  preservedLabels: number;
  generatedLabels: number;
  /** 来自 `map-poi-translations.en.json` 一次性译名表的名称数。 */
  dictionaryLabels: number;
  /** 表里没有、只能回落到规则生成的新名称数。 */
  fallbackLabels: number;
  records: MapPoiTranslationSeedRecord[];
}

export interface BuildMapPoiTranslationSeedInput {
  markers: ProductionMapPoiMarker[];
  generatedAt?: string;
  sourceUrl?: string;
}

const openCcConverter = createOpenCcConverter();

export function buildMapPoiTranslationSeed(
  input: BuildMapPoiTranslationSeedInput,
): MapPoiTranslationSeed {
  const labels = collectTranslationLabels(input.markers);
  const records: MapPoiTranslationSeedRecord[] = [];
  let preservedLabels = 0;
  let generatedLabels = 0;
  let dictionaryLabels = 0;
  let fallbackLabels = 0;

  for (const entry of labels) {
    const existing = entry.localizedLabels;
    const generated = buildHeuristicLabels(entry.label, entry.categoryId);
    const dictionaryEnglish = englishDictionary[entry.label]?.trim();
    if (dictionaryEnglish) {
      generated.en = dictionaryEnglish;
      if (!existing?.en) {
        dictionaryLabels += 1;
      }
    } else if (!existing?.en) {
      fallbackLabels += 1;
    }
    const localizedLabels: LocalizedLabelMap = {
      ...generated,
      ...(existing?.['zh-Hant'] ? { 'zh-Hant': existing['zh-Hant'] } : {}),
      ...(existing?.en ? { en: existing.en } : {}),
    };
    if (existing?.en || existing?.['zh-Hant']) {
      preservedLabels += 1;
    } else {
      generatedLabels += 1;
    }
    if (!localizedLabels.en && !localizedLabels['zh-Hant']) {
      continue;
    }
    const isRoad = entry.categoryId === 'road';
    const buildRecord = (
      entityId: string,
      includeRoadPinyin: boolean,
      labels: LocalizedLabelMap = localizedLabels,
    ) => {
      const record: MapPoiTranslationSeedRecord = {
        entityKind: 'map_marker',
        entityId,
        sourceText: entry.label,
        localizedLabels: labels,
      };
      if (includeRoadPinyin) {
        const roadSignPinyin = toUppercaseRoadPinyin(entry.label);
        if (roadSignPinyin) {
          record.roadSignPinyin = roadSignPinyin;
        }
      }
      return record;
    };
    records.push(
      buildRecord(
        isRoad
          ? roadNameTranslationEntityId(entry.label)
          : mapMarkerLabelTranslationEntityId(entry.label),
        isRoad,
      ),
    );
    // 同名道路与车站/建筑共用名称时，额外保留道路键，避免道路侧翻译失配。
    // 道路侧英文改用道路写法（如 临北路 -> Lin N. Rd.），不能复用车站的大写连写拼音。
    if (!isRoad && entry.hasRoad) {
      const roadEnglish = translateRoadName(entry.label);
      records.push(
        buildRecord(
          roadNameTranslationEntityId(entry.label),
          true,
          roadEnglish ? { ...localizedLabels, en: roadEnglish } : localizedLabels,
        ),
      );
    }
  }

  return {
    version: 1,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    sourceUrl: input.sourceUrl ?? '',
    totalMarkers: input.markers.length,
    totalLabels: labels.length,
    preservedLabels,
    generatedLabels,
    dictionaryLabels,
    fallbackLabels,
    records: records.sort(
      (left, right) =>
        left.sourceText.localeCompare(right.sourceText, 'zh-CN') ||
        left.entityId.localeCompare(right.entityId),
    ),
  };
}

interface LabelEntry {
  label: string;
  categoryId?: string;
  localizedLabels?: LocalizedLabelMap;
  /** 同名既出现在道路、又出现在车站/建筑时，需要同时生成道路键记录。 */
  hasRoad: boolean;
}

function collectTranslationLabels(markers: ProductionMapPoiMarker[]): LabelEntry[] {
  const byLabel = new Map<string, LabelEntry>();
  for (const marker of markers) {
    if (!isTranslatableMapMarker(marker)) {
      continue;
    }
    const label = normalizeSourceLabel(marker.label);
    if (!label) {
      continue;
    }
    const existing = byLabel.get(label);
    if (!existing) {
      byLabel.set(label, {
        label,
        categoryId: marker.categoryId,
        localizedLabels: marker.localizedLabels,
        hasRoad: marker.categoryId === 'road',
      });
      continue;
    }
    existing.hasRoad ||= marker.categoryId === 'road';
    // 同一名称可能同时出现在多个类别（例如地铁站与公交站）。类别优先保留
    // 有明确 POI 语义的一侧；译名按语种合并，先出现的非空值优先。
    if (!existing.categoryId || existing.categoryId === 'road') {
      existing.categoryId = marker.categoryId;
    }
    existing.localizedLabels = mergeLocalizedLabels(
      existing.localizedLabels,
      marker.localizedLabels,
    );
  }
  return [...byLabel.values()];
}

function isTranslatableMapMarker(marker: ProductionMapPoiMarker): boolean {
  if (!marker.label?.trim()) {
    return false;
  }
  if (marker.categoryId === 'player' || marker.categoryId === 'transit-line') {
    return false;
  }
  // 线路型标记复用线路译名，不在这里生成 POI 译名。
  if (marker.id.startsWith('transit-line-')) {
    return false;
  }
  return true;
}

function mergeLocalizedLabels(
  left: LocalizedLabelMap | undefined,
  right: LocalizedLabelMap | undefined,
): LocalizedLabelMap | undefined {
  if (!left && !right) {
    return undefined;
  }
  return {
    ...(left?.['zh-Hant'] ? { 'zh-Hant': left['zh-Hant'] } : {}),
    ...(right?.['zh-Hant'] && !left?.['zh-Hant'] ? { 'zh-Hant': right['zh-Hant'] } : {}),
    ...(left?.en ? { en: left.en } : {}),
    ...(right?.en && !left?.en ? { en: right.en } : {}),
  };
}

export function buildHeuristicLabels(
  rawLabel: string,
  categoryId?: string,
): Required<Pick<LocalizedLabelMap, 'zh-Hant' | 'en'>> {
  const label = normalizeSourceLabel(rawLabel);
  return {
    'zh-Hant': toTraditionalChinese(label),
    en: translateMapPoiLabelToEnglish(label, categoryId),
  };
}

export function toTraditionalChinese(label: string): string {
  const normalized = normalizeSourceLabel(label);
  if (!normalized) {
    return '';
  }
  return openCcConverter(normalized);
}

export function translateMapPoiLabelToEnglish(rawLabel: string, categoryId?: string): string {
  const label = normalizeSourceLabel(rawLabel);
  if (!label) {
    return '';
  }
  if (categoryId === 'metro-station') {
    return toUppercaseConcatenatedPinyin(label);
  }
  if (categoryId === 'road') {
    return translateRoadName(label);
  }
  if (isEntranceCategory(categoryId)) {
    return translateEntranceName(label);
  }
  return translatePlaceName(label, categoryId);
}

function isEntranceCategory(categoryId?: string): boolean {
  return categoryId === 'metro-entrance' || categoryId === 'ordinary-entrance';
}

function createOpenCcConverter(): (value: string) => string {
  try {
    const require = createRequire(import.meta.url);
    const OpenCC = require('opencc-js') as {
      Converter: (options: { from: 'cn'; to: 't' }) => (value: string) => string;
    };
    return OpenCC.Converter({ from: 'cn', to: 't' });
  } catch {
    // 没有安装转换包时退化为原文，至少不阻断生成流程。
    return (value) => value;
  }
}

function normalizeSourceLabel(rawLabel: string): string {
  return toHalfwidth(String(rawLabel ?? ''))
    .replace(/[™®©]/gu, '')
    .replace(/[•·]/gu, '·')
    .replace(/[\s\u3000]+/gu, ' ')
    .trim();
}

function toHalfwidth(value: string): string {
  return value.replace(/[\uFF01-\uFF5E]/gu, (character) => {
    const code = character.codePointAt(0) ?? 0;
    return String.fromCodePoint(code - 0xfee0);
  });
}

function toUppercaseConcatenatedPinyin(value: string): string {
  const converted = pinyin(value, { toneType: 'none', type: 'array', nonZh: 'consecutive' })
    .join('')
    .replace(/[^A-Za-z0-9]/gu, '')
    .toUpperCase();
  return converted || value.toUpperCase();
}

interface SuffixRule {
  suffix: string;
  english: string;
}

const roadSuffixRules: SuffixRule[] = [
  { suffix: '环城高速公路', english: 'Ring Expwy.' },
  { suffix: '高速公路', english: 'Expwy.' },
  { suffix: '机场高速', english: 'Airport Expwy.' },
  { suffix: '高速', english: 'Expwy.' },
  { suffix: '高架路', english: 'Elevated Rd.' },
  { suffix: '快速路', english: 'Expwy.' },
  { suffix: '立交桥', english: 'Interchange' },
  { suffix: '大道', english: 'Ave.' },
  { suffix: '大街', english: 'Ave.' },
  { suffix: '大路', english: 'Ave.' },
  { suffix: '公路', english: 'Rd.' },
  { suffix: '北路', english: 'N. Rd.' },
  { suffix: '南路', english: 'S. Rd.' },
  { suffix: '东路', english: 'E. Rd.' },
  { suffix: '西路', english: 'W. Rd.' },
  { suffix: '环路', english: 'Ring Rd.' },
  { suffix: '隧道', english: 'Tunnel' },
  { suffix: '胡同', english: 'Hutong' },
  { suffix: '巷', english: 'Ln.' },
  { suffix: '弄', english: 'Ln.' },
  { suffix: '路', english: 'Rd.' },
  { suffix: '街', english: 'St.' },
  { suffix: '道', english: 'Rd.' },
  { suffix: '桥', english: 'Bridge' },
  { suffix: '线', english: 'Line' },
  { suffix: '收费站', english: 'Toll Gate' },
];

const directionSuffixes: Array<{ suffix: string; english: string }> = [
  { suffix: '东北', english: 'NE' },
  { suffix: '东南', english: 'SE' },
  { suffix: '西北', english: 'NW' },
  { suffix: '西南', english: 'SW' },
  { suffix: '东', english: 'E.' },
  { suffix: '南', english: 'S.' },
  { suffix: '西', english: 'W.' },
  { suffix: '北', english: 'N.' },
];

const directionWordByChinese: Record<string, string> = {
  东北: 'Northeast',
  东南: 'Southeast',
  西北: 'Northwest',
  西南: 'Southwest',
  东: 'East',
  南: 'South',
  西: 'West',
  北: 'North',
};

export function translateRoadName(rawLabel: string): string {
  const label = normalizeSourceLabel(rawLabel);
  if (!label) {
    return '';
  }
  const direct = roadAddressTranslation(label);
  if (direct) {
    return direct;
  }
  const rule = roadSuffixRules.find((item) => label.endsWith(item.suffix));
  if (!rule) {
    return titleCasePinyin(label);
  }
  let base = label.slice(0, -rule.suffix.length).trim();
  let direction = '';
  if (
    rule.english.includes('Rd.') ||
    rule.english.includes('St.') ||
    rule.english.endsWith('Ln.')
  ) {
    const directionRule = directionSuffixes.find((item) => base.endsWith(item.suffix));
    if (directionRule) {
      base = base.slice(0, -directionRule.suffix.length).trim();
      direction = directionRule.english;
    }
  }
  const proper = titleCasePinyin(base);
  if (rule.suffix === '街') {
    const ordinalMatch = /^(.{2,})([二三四五六七八九十])$/u.exec(base);
    const ordinal = ordinalMatch ? chineseOrdinalSuffix(ordinalMatch[2] ?? '') : '';
    if (ordinalMatch && proper) {
      const street = titleCasePinyin(ordinalMatch[1] ?? '');
      return `${street} ${ordinal} St.`.trim();
    }
  }
  if (!proper) {
    return direction ? `${direction} ${rule.english}` : rule.english;
  }
  return direction ? `${proper} ${direction} ${rule.english}` : `${proper} ${rule.english}`;
}

function chineseOrdinalSuffix(value: string): string {
  return (
    {
      二: '2nd',
      三: '3rd',
      四: '4th',
      五: '5th',
      六: '6th',
      七: '7th',
      八: '8th',
      九: '9th',
      十: '10th',
    }[value] ?? ''
  );
}

function roadAddressTranslation(label: string): string | null {
  const numbered = /^(.+?)(\d+)([甲乙丙丁]?)号$/u.exec(label);
  if (numbered) {
    const [, road, number, suffix] = numbered;
    return `No.${number}${toLatinUnitSuffix(suffix)} ${translateRoadName(road ?? '')}`.trim();
  }
  const lane = /^(.+?)(\d+)([甲乙丙丁]?)$/u.exec(label);
  if (lane && roadSuffixRules.some((rule) => lane[1]?.endsWith(rule.suffix))) {
    const [, road, number, suffix] = lane;
    return `${translateRoadName(road ?? '')} No.${number}${toLatinUnitSuffix(suffix)}`.trim();
  }
  const laneSuffix = /^(.+?)(\d+)巷$/u.exec(label);
  if (laneSuffix) {
    const [, road, number] = laneSuffix;
    return `${translateRoadName(road ?? '')} Ln. No.${number}`.trim();
  }
  return null;
}

function toLatinUnitSuffix(value: string | undefined): string {
  return { 甲: 'A', 乙: 'B', 丙: 'C', 丁: 'D' }[value ?? ''] ?? value ?? '';
}

const placeSuffixRules: SuffixRule[] = [
  { suffix: '国际机场', english: "Int'l Airport" },
  { suffix: '通用机场', english: 'Airport' },
  { suffix: '机场', english: 'Airport' },
  { suffix: '客运枢纽站', english: 'Coach Hub' },
  { suffix: '客运站', english: 'Coach Station' },
  { suffix: '公交枢纽', english: 'Bus Hub' },
  { suffix: '公交停车场', english: 'Bus Parking Lot' },
  { suffix: '停车场', english: 'Parking Lot' },
  { suffix: '地下车库', english: 'Underground Garage' },
  { suffix: '车库', english: 'Garage' },
  { suffix: '收费站', english: 'Toll Gate' },
  { suffix: '消防救援站', english: 'Fire Rescue Station' },
  { suffix: '消防站', english: 'Fire Station' },
  { suffix: '街道办事处', english: 'Subdistrict Office' },
  { suffix: '社区服务中心', english: 'Community Service Center' },
  { suffix: '服务中心', english: 'Service Center' },
  { suffix: '派出所', english: 'Police Station' },
  { suffix: '人民法院', english: "People's Court" },
  { suffix: '法院', english: 'Court' },
  { suffix: '检察院', english: 'Procuratorate' },
  { suffix: '人民政府', english: 'Government' },
  { suffix: '市政府', english: 'Municipal Government' },
  { suffix: '区政府', english: 'District Government' },
  { suffix: '乡政府', english: 'Township Government' },
  { suffix: '政府', english: 'Government' },
  { suffix: '生态环境局', english: 'Ecology and Environment Bureau' },
  { suffix: '文化旅游和广播电视局', english: 'Culture, Tourism and Broadcasting Bureau' },
  { suffix: '文旅广电局', english: 'Culture, Tourism and Broadcasting Bureau' },
  { suffix: '体育局', english: 'Sports Bureau' },
  { suffix: '数据局', english: 'Data Bureau' },
  { suffix: '委员会', english: 'Committee' },
  { suffix: '管理局', english: 'Administration' },
  { suffix: '局', english: 'Bureau' },
  { suffix: '有限公司', english: 'Co., Ltd.' },
  { suffix: '集团', english: 'Group' },
  { suffix: '公司', english: 'Company' },
  { suffix: '热电厂', english: 'Thermal Power Plant' },
  { suffix: '车辆段', english: 'Depot' },
  { suffix: '机务段', english: 'Locomotive Depot' },
  { suffix: '车辆制造', english: 'Vehicle Manufacturing' },
  { suffix: '物流', english: 'Logistics' },
  { suffix: '加油站', english: 'Gas Station' },
  { suffix: '充电站', english: 'Charging Station' },
  { suffix: '充电桩', english: 'Charging Pile' },
  { suffix: '奥体中心', english: 'Olympic Sports Center' },
  { suffix: '体育场', english: 'Stadium' },
  { suffix: '体育馆', english: 'Gymnasium' },
  { suffix: '游泳馆', english: 'Natatorium' },
  { suffix: '滑冰馆', english: 'Ice Rink' },
  { suffix: '文化宫', english: 'Cultural Palace' },
  { suffix: '生活区', english: 'Living Area' },
  { suffix: '教学区', english: 'Teaching Area' },
  { suffix: '实验楼', english: 'Laboratory Building' },
  { suffix: '主楼', english: 'Main Building' },
  { suffix: '图书馆', english: 'Library' },
  { suffix: '美术馆', english: 'Art Museum' },
  { suffix: '博物馆', english: 'Museum' },
  { suffix: '展览馆', english: 'Exhibition Hall' },
  { suffix: '科技馆', english: 'Science Museum' },
  { suffix: '大剧院', english: 'Grand Theatre' },
  { suffix: '医科大学', english: 'Medical University' },
  { suffix: '职业技术学院', english: 'Vocational Technical College' },
  { suffix: '大学', english: 'University' },
  { suffix: '学院', english: 'College' },
  { suffix: '高级中学', english: 'Senior High School' },
  { suffix: '中学', english: 'Middle School' },
  { suffix: '小学', english: 'Primary School' },
  { suffix: '幼儿园', english: 'Kindergarten' },
  { suffix: '驾校', english: 'Driving School' },
  { suffix: '学校', english: 'School' },
  { suffix: '医院', english: 'Hospital' },
  { suffix: '公园', english: 'Park' },
  { suffix: '乐园', english: 'Amusement Park' },
  { suffix: '广场', english: 'Square' },
  { suffix: '中心', english: 'Center' },
  { suffix: '大厦', english: 'Building' },
  { suffix: '大楼', english: 'Building' },
  { suffix: '公寓', english: 'Apartments' },
  { suffix: '小区', english: 'Residential Area' },
  { suffix: '社区', english: 'Community' },
  { suffix: '新村', english: 'Village' },
  { suffix: '村', english: 'Village' },
  { suffix: '屯', english: 'Village' },
  { suffix: '庄', english: 'Village' },
  { suffix: '苑', english: 'Garden' },
  { suffix: '草地', english: 'Lawn' },
  { suffix: '镇', english: 'Town' },
  { suffix: '市场', english: 'Market' },
  { suffix: '夜市', english: 'Night Market' },
  { suffix: '区', english: 'District' },
  { suffix: '市', english: 'City' },
  { suffix: '酒店', english: 'Hotel' },
  { suffix: '饭店', english: 'Restaurant' },
  { suffix: '餐厅', english: 'Restaurant' },
  { suffix: '食堂', english: 'Canteen' },
  { suffix: '超市', english: 'Supermarket' },
  { suffix: '商场', english: 'Mall' },
  { suffix: '商厦', english: 'Commercial Building' },
  { suffix: '银行', english: 'Bank' },
  { suffix: '支行', english: 'Branch' },
  { suffix: '营业部', english: 'Business Department' },
  { suffix: '营业厅', english: 'Service Hall' },
  { suffix: '服务站', english: 'Service Station' },
  { suffix: '受理中心', english: 'Service Center' },
  { suffix: '书店', english: 'Bookstore' },
  { suffix: '美发', english: 'Hair Salon' },
  { suffix: '数码城', english: 'Digital Plaza' },
  { suffix: '汽配城', english: 'Auto Parts City' },
  { suffix: '店', english: 'Shop' },
  { suffix: '客运港', english: 'Passenger Port' },
  { suffix: '码头', english: 'Pier' },
  { suffix: '港', english: 'Port' },
  { suffix: '地铁站', english: 'Metro Station' },
  { suffix: '公交站', english: 'Bus Stop' },
  { suffix: '火车站', english: 'Railway Station' },
  { suffix: '站', english: 'Station' },
  { suffix: '出入口', english: 'Entrance' },
  { suffix: '铁道口', english: 'Railway Crossing' },
  { suffix: '道口', english: 'Crossing' },
  { suffix: '雕塑', english: 'Sculpture' },
  { suffix: '服务用房', english: 'Service Building' },
  { suffix: '公厕', english: 'Public Restroom' },
  { suffix: '交谈之地', english: 'Chatting Area' },
  { suffix: '乒乓球台', english: 'Table Tennis Table' },
  { suffix: '网球场', english: 'Tennis Court' },
  { suffix: '篮球场', english: 'Basketball Court' },
  { suffix: '门', english: 'Gate' },
  { suffix: '出口', english: 'Exit' },
  { suffix: '入口', english: 'Entrance' },
  { suffix: '进站口', english: 'Entrance' },
  { suffix: '出站口', english: 'Exit' },
  { suffix: '省', english: 'Province' },
];

const exactEnglishTranslations: Record<string, string> = {
  市政府: 'Municipal Government',
  市府广场: 'Municipal Square',
  市电视台: 'City Television Station',
  市第一高中: 'Municipal No.1 Senior High School',
  会展中心: 'Exhibition Center',
  出生点: 'Spawn Point',
  喷水池: 'Fountain',
  喷泉广场: 'Fountain Square',
  观景台: 'Observation Deck',
  清真寺: 'Mosque',
  南牌坊: 'South Archway',
  北牌坊: 'North Archway',
  小鸡雕塑: 'Chick Sculpture',
  小猫雕塑: 'Kitten Sculpture',
  狮子雕塑: 'Lion Sculpture',
  大狗雕塑: 'Dog Sculpture',
  临东万岁雕塑: 'Long Live Lindong Sculpture',
  麦当劳: "McDonald's",
  蜜雪冰城: 'Mixue Ice Cream & Tea',
  华为: 'Huawei',
  TENHONG汉堡店: 'TENHONG Burger',
  CT中心: 'CT Center',
  'ＥＶＥＲＧＲＥＥＮ常青树超市(临大店)': 'EVERGREEN Supermarket (Lindong University)',
  出入口: 'Entrance',
  '“7·12”特别重大安全事故发生地': '7·12 Major Safety Accident Site',
  M奥火炬传递起点: 'M-Ao Torch Relay Start',
  sls滑冰馆: 'SLS Ice Rink',
};

const brandPrefixTranslations: Array<{ prefix: string; english: string }> = [
  { prefix: '麦当劳', english: "McDonald's" },
  { prefix: '蜜雪冰城', english: 'Mixue Ice Cream & Tea' },
  { prefix: '临东银行', english: 'Bank of Lindong' },
  { prefix: '锦州银行', english: 'Bank of Jinzhou' },
  { prefix: '尚瑞超市', english: 'Shangrui Supermarket' },
  { prefix: '乐哈哈超市', english: 'Lehaha Supermarket' },
  { prefix: '爱临丁香超市', english: 'Ailin Dingxiang Supermarket' },
  { prefix: '雨城通', english: 'Yuchengtong' },
  { prefix: '临东大学', english: 'Lindong University' },
  { prefix: '临东职业技术学院', english: 'Lindong Vocational Technical College' },
  { prefix: '临东医科大学', english: 'Lindong Medical University' },
];

export function translatePlaceName(rawLabel: string, categoryId?: string): string {
  const label = normalizeSourceLabel(rawLabel);
  if (!label) {
    return '';
  }
  if (isLatinText(label)) {
    return label;
  }
  const exact = exactEnglishTranslations[label];
  if (exact) {
    return exact;
  }
  const roadAddress = roadAddressTranslation(label);
  if (roadAddress) {
    return roadAddress;
  }
  if (isNumericChinese(label)) {
    return chineseNumberToDigits(label);
  }
  if (label.startsWith('地铁') && label.length >= 5) {
    const withoutMetro = label.slice(2).trim();
    if (withoutMetro && !/^(大厦|站|口|出入口)$/u.test(withoutMetro)) {
      return translatePlaceName(withoutMetro, categoryId);
    }
  }
  const parenthetical = splitTrailingParenthetical(label);
  if (parenthetical) {
    const base = translatePlaceName(parenthetical.base, categoryId);
    const detail = translateParentheticalDetail(parenthetical.detail);
    return detail ? `${base} (${detail})` : base;
  }
  // 「临东大学-食堂」「百鸟公园-雕塑」这类组合名称逐段翻译，避免整段拼音。
  if (/[-·•]/u.test(label)) {
    const parts = label
      .split(/\s*[-·•]\s*/u)
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length > 1) {
      return parts
        .map((part) => translatePlaceName(part, categoryId))
        .filter(Boolean)
        .join(' ');
    }
  }
  const gate = translateDirectionalGate(label);
  if (gate) {
    return gate;
  }
  const tower = /^(.+?)([A-Za-z])座$/u.exec(label);
  if (tower) {
    const base = translatePlaceName(tower[1] ?? '');
    return `${base ? `${base} ` : ''}Tower ${tower[2]?.toUpperCase()}`.trim();
  }
  const roadIntersection = splitRoadIntersection(label);
  if (roadIntersection) {
    return `${translateRoadName(roadIntersection.first)} & ${translateRoadName(
      roadIntersection.second,
    )}`;
  }
  if (/^\d+栋$/u.test(label)) {
    return `Building ${label.slice(0, -1)}`;
  }
  if (/^[一二三四五六七八九十百〇零]+区$/u.test(label)) {
    return `Zone ${chineseNumberToDigits(label.slice(0, -1))}`;
  }

  const brand = brandPrefixTranslations.find((item) => label.startsWith(item.prefix));
  if (brand) {
    const rest = label.slice(brand.prefix.length).trim();
    const translatedRest = rest ? translatePlaceName(rest, categoryId) : '';
    return translatedRest ? `${brand.english} ${translatedRest}` : brand.english;
  }

  const rule = placeSuffixRules.find((item) => label.endsWith(item.suffix));
  if (!rule) {
    return titleCasePinyin(label);
  }
  const base = label.slice(0, -rule.suffix.length).trim();
  if (!base) {
    return rule.english;
  }
  if (rule.suffix === '区' && isNumericChinese(base)) {
    return `Zone ${chineseNumberToDigits(base)}`;
  }
  if (rule.suffix === '区') {
    const directionRule = directionSuffixes.find((item) => base.endsWith(item.suffix));
    const withoutDirection = directionRule
      ? base.slice(0, -directionRule.suffix.length).trim()
      : '';
    if (directionRule && [...withoutDirection].length >= 2) {
      const translatedDirection = translatePlaceName(withoutDirection, categoryId);
      if (translatedDirection) {
        return `${translatedDirection} ${
          directionWordByChinese[directionRule.suffix] ?? ''
        } District`.trim();
      }
    }
  }
  if (rule.suffix === '门') {
    const directionRule = directionSuffixes.find((item) => base.endsWith(item.suffix));
    if (directionRule) {
      const withoutDirection = base.slice(0, -directionRule.suffix.length).trim();
      const translatedDirection = translatePlaceName(withoutDirection, categoryId);
      if (translatedDirection) {
        return `${translatedDirection} ${
          directionWordByChinese[directionRule.suffix] ?? ''
        } Gate`.trim();
      }
    }
  }
  const translatedBase = isRoadLike(base)
    ? translateRoadName(base)
    : hasPlaceSuffix(base)
      ? translatePlaceName(base, categoryId)
      : translateProperNoun(base);
  return translatedBase ? `${translatedBase} ${rule.english}` : rule.english;
}

function hasPlaceSuffix(value: string): boolean {
  return placeSuffixRules.some((rule) => value.endsWith(rule.suffix));
}

function isRoadLike(value: string): boolean {
  return roadSuffixRules.some((rule) => value.endsWith(rule.suffix));
}

function splitRoadIntersection(label: string): { first: string; second: string } | null {
  const match = /^(.{2,}?(?:路|街|大道|大街|巷|弄))(.{2,}?(?:路|街|大道|大街|巷|弄))$/u.exec(label);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  if (!isRoadLike(match[1]) || !isRoadLike(match[2])) {
    return null;
  }
  return { first: match[1], second: match[2] };
}

function translateDirectionalGate(label: string): string | null {
  const match = /^(东北|东南|西北|西南|东|南|西|北|正)?门$/u.exec(label);
  if (!match) {
    return null;
  }
  const direction = match[1] ?? '';
  const directionEnglish: Record<string, string> = {
    东: 'East',
    南: 'South',
    西: 'West',
    北: 'North',
    东北: 'Northeast',
    东南: 'Southeast',
    西北: 'Northwest',
    西南: 'Southwest',
    正: 'Main',
  };
  return `${directionEnglish[direction] ?? 'Main'} Gate`;
}

function splitTrailingParenthetical(label: string): { base: string; detail: string } | null {
  const match = /^(.+?)\(([^()]+)\)$/u.exec(label);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  return { base: match[1].trim(), detail: match[2].trim() };
}

function translateParentheticalDetail(detail: string): string {
  const translated = translatePlaceName(detail);
  if (translated) {
    return translated;
  }
  return titleCasePinyin(detail);
}

function translateProperNoun(value: string): string {
  const normalized = value.replace(/[·•]/gu, ' ').trim();
  if (!normalized) {
    return '';
  }
  if (isNumericChinese(normalized)) {
    return chineseNumberToDigits(normalized);
  }
  // 「临东市第二十二中学」这类市名 + 序号结构：市名不单独译出 City。
  const cityNumbered = /^(.+?)市第([一二三四五六七八九十百〇零\d]+)(.*)$/u.exec(normalized);
  if (cityNumbered) {
    const [, city, number, rest] = cityNumbered;
    const prefix = titleCasePinyin(city ?? '');
    const ordinal = chineseNumberToDigits(number ?? '');
    const suffix = rest ? translatePlaceName(rest) : '';
    return `${prefix} No.${ordinal}${suffix ? ` ${suffix}` : ''}`.trim();
  }
  const numbered = /^第([一二三四五六七八九十百〇零\d]+)(.*)$/u.exec(normalized);
  if (numbered) {
    const [, number, rest] = numbered;
    const ordinal = chineseNumberToDigits(number ?? '');
    const suffix = rest ? translatePlaceName(rest) : '';
    return `No.${ordinal}${suffix ? ` ${suffix}` : ''}`.trim();
  }
  return titleCasePinyin(normalized);
}

function isNumericChinese(value: string): boolean {
  return /^[一二三四五六七八九十百〇零\d]+$/u.test(value);
}

function chineseNumberToDigits(value: string): string {
  if (/^\d+$/u.test(value)) {
    return value;
  }
  const digits: Record<string, number> = {
    〇: 0,
    零: 0,
    一: 1,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  if (!/[十百]/u.test(value)) {
    return [...value].map((character) => digits[character] ?? '').join('');
  }
  let total = 0;
  let current = 0;
  for (const character of value) {
    if (character === '百') {
      total += (current || 1) * 100;
      current = 0;
    } else if (character === '十') {
      total += (current || 1) * 10;
      current = 0;
    } else if (digits[character] !== undefined) {
      current = digits[character];
    }
  }
  return String(total + current);
}

function isLatinText(value: string): boolean {
  return /^[\x20-\x7E]+$/u.test(value) && /[A-Za-z]/u.test(value);
}

function titleCasePinyin(value: string): string {
  const normalized = value
    .replace(/[·•]/gu, ' - ')
    .replace(/[^A-Za-z0-9\u3400-\u9fff-]+/gu, ' ')
    .trim();
  if (!normalized) {
    return '';
  }
  return normalized
    .split(/\s*-\s*|\s+/u)
    .filter(Boolean)
    .map((word) => {
      const syllables = pinyin(word, {
        toneType: 'none',
        type: 'array',
        nonZh: 'consecutive',
      });
      const joined = syllables.join('').replace(/[^A-Za-z0-9]/gu, '');
      if (!joined) {
        return '';
      }
      return joined.charAt(0).toUpperCase() + joined.slice(1);
    })
    .filter(Boolean)
    .join(' ');
}

export function translateEntranceName(rawLabel: string): string {
  const label = normalizeSourceLabel(rawLabel);
  if (!label) {
    return '';
  }
  if (label === 'metro-entrance' || label === 'ordinary-entrance') {
    return label === 'metro-entrance' ? 'Metro Entrance' : 'Entrance';
  }
  const access = /^(.*?)[-－]?\s*出入口$/u.exec(label);
  if (access) {
    return formatEntranceLabel(access[1] ?? '', '', 'Entrance');
  }
  const directional = /^(.*?)(东北|东南|西北|西南|东|南|西|北)(进站口|出站口|出口|入口)$/u.exec(
    label,
  );
  if (directional) {
    const [, base = '', direction, kind] = directional;
    const directionEnglish: Record<string, string> = {
      东: 'East',
      南: 'South',
      西: 'West',
      北: 'North',
      东北: 'Northeast',
      东南: 'Southeast',
      西北: 'Northwest',
      西南: 'Southwest',
    };
    const kindEnglish = kind === '进站口' || kind === '入口' ? 'Entrance' : 'Exit';
    const translatedBase = base.trim() ? translatePlaceName(base) : '';
    return `${translatedBase ? `${translatedBase} ` : ''}${
      directionEnglish[direction ?? ''] ?? ''
    } ${kindEnglish}`.trim();
  }
  const gate = /^(.*?)[-－]?\s*([A-Za-z]?\d{0,2}[A-Za-z]?)出口$/u.exec(label);
  if (gate) {
    return formatEntranceLabel(gate[1] ?? '', gate[2] ?? '', 'Exit');
  }
  const shortGate = /^(.*?)[-－]?\s*([A-Za-z]?\d{1,2}[A-Za-z]?|[A-Za-z])口$/u.exec(label);
  if (shortGate) {
    return formatEntranceLabel(shortGate[1] ?? '', shortGate[2] ?? '', 'Exit');
  }
  const entrance = /^(.*?)[-－]?\s*([A-Za-z]?\d{0,2}[A-Za-z]?)入口$/u.exec(label);
  if (entrance) {
    return formatEntranceLabel(entrance[1] ?? '', entrance[2] ?? '', 'Entrance');
  }
  return translatePlaceName(label, 'metro-entrance');
}

function formatEntranceLabel(base: string, code: string, kind: 'Exit' | 'Entrance'): string {
  const trimmedBase = base.trim();
  const translatedBase = trimmedBase
    ? isRoadLike(trimmedBase)
      ? translateRoadName(trimmedBase)
      : translatePlaceName(trimmedBase)
    : '';
  const normalizedCode = code.trim().toUpperCase();
  return `${translatedBase ? `${translatedBase} ` : ''}${kind}${
    normalizedCode ? ` ${normalizedCode}` : ''
  }`.trim();
}
