/**
 * CGo OpenMap 城市地铁查询（`/api/metro/query` + 问一问 metro 工具）离线回归。
 *
 * 覆盖：
 * 1. 原始 `data_lines.js` 交路解析（`stationIds-wayN` / `wayNames` / `foreign` / `isPointOnly`）；
 * 2. 数据集构建：**投影会丢的交路线路**（模拟北京 M1、上海 SH11）能被还原；装饰线、跨城线路、
 *    已关闭/拆除车站与线路按物料投影口径过滤；未开通车站/区段保留并标注；
 * 3. 车站查询：中英文名/前缀/「XX站」匹配、换乘、出入口（含无障碍电梯推导）、运营单位、开通状态；
 * 4. 线路查询：线路名归一化（`1号线`/`一号线`/`地铁1号线`/`1`/线路 id）、交路站序、换乘站、
 *    首末站、未开通区段、找不到时的相近线路提示；
 * 5. 歧义处理：同名车站/同名线路返回 `ambiguous` + 候选，不瞎猜；
 * 6. 直通/共线人工白名单：北京 1↔八通、4↔大兴、上海 3/4 共线、上海 11↔苏州 11 花桥换乘，
 *    来源可追溯；非白名单线路只给通用降级提示；
 * 7. `/api/metro/query` 统一入口与 HTTP 状态、参数长度/非法字符/互斥校验、城市中英文名解析；
 * 8. 路由层（只测非法参数路径，不触发网络）；
 * 9. 问一问工具注册（scope=reality）、输入 schema 一致性、scope 拦截、summary/references 格式化；
 * 10. **首末班**：大连（含 13↔3 支线贯通合并、工作日/休息日）、长春（ccLine 不 eval 提取、
 *     首班工作日/休息日、夏/冬季末班、line-first/line-last 解析、辽宁路剔除）、呼和浩特
 *     （directions）、沈阳（官网查询入口 + 如实无数据）、哈尔滨（空骨架）；线路端点首末班
 *     与车站首末班一致；无数据城市 `timetableAvailable=false` 且不出现空对象/不编造；
 * 11. 文档同步：接口/许可/直通/首末班说明写在 docs/OPENMAP_DATA_SOURCE.md，契约写在
 *     tmp/feature-interface.md 第 5 节；
 * 12. **跨城搜索（不带 city）**：多城同名冲突、同城同名站合并、exact>prefix>contains 排序、
 *     offline/规划城市跳过、`station=`/`line=` 类型限定、合法空结果、partial deadline、
 *     并发上限、10 分钟缓存/TTL/clear、候选 20 条上限（全部用注入 loader，不联网）。
 *
 * 全程不联网：城市数据来自 `fixtures/openmap-city-fixtures.ts` + 本文件内联的精简样本。
 * 运行：node_modules\.bin\tsx.CMD scripts\checks\verify-metro-query.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOpenMapCityBundleFromSources } from '../../apps/web/lib/openmap-city-source';
import {
  METRO_GENERIC_THROUGH_NOTE,
  METRO_QUERY_DISCLAIMER,
  METRO_QUERY_MAX_PARAM_LENGTH,
  METRO_CROSS_CITY_CONCURRENCY,
  OPENMAP_METRO_THROUGH_SERVICE_NOTES,
  buildMetroCityDataset,
  findMetroThroughServiceNotes,
  metroQueryHttpStatus,
  normalizeMetroLineName,
  parseMetroQuerySearchParams,
  parseOpenMapMetroLineSource,
  queryMetroLine,
  queryMetroStation,
  runMetroQuery,
  searchMetro,
  clearMetroCrossCityIndexCache,
  isMetroCrossCitySearchableCity,
  searchMetroAcrossCities,
  buildMetroCrossCityCityIndexFromSources,
  waitForMetroCrossCityBackgroundFill,
  METRO_TIMETABLE_UNAVAILABLE_NOTE,
  detectMetroTimetableFormat,
  extractChangchunCcLineCalls,
  normalizeTimetableTime,
  resolveMetroTimetableSeason,
  type MetroCityDataset,
  type MetroCitySummary,
  type MetroQueryDependencies,
  type MetroQueryResponse,
} from '../../apps/web/lib/openmap-metro-query';
import {
  assertToolSchema,
  getAssistantTool,
  runAssistantTool,
} from '../../apps/web/lib/assistant/tools/index';
import { metroToolFormattingForTests } from '../../apps/web/lib/assistant/tools/metro';
import type { MetroStationTransferInfo } from '../../apps/web/lib/openmap-metro-transfer-policy';
import {
  changchunFixture,
  dalianFixture,
  harbinFixture,
  openMapCityFixtures,
  shenyangFixture,
  type OpenMapCityFixture,
} from './fixtures/openmap-city-fixtures';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}${detail === undefined ? '' : ` → ${describe(detail)}`}`);
  }
}
function checkEqual(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(name, ok, ok ? undefined : `实际 ${describe(actual)} / 期望 ${describe(expected)}`);
}
function describe(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

interface BuildDatasetOptions {
  timetableSource?: string;
  stacardSource?: string;
  now?: Date;
}

/**
 * 构造离线数据集：bundle（当前状态/出入口/来源）+ 原始 stations/lines 文本。
 * 与 `loadMetroCityDataset` 的组装方式一致，只是不联网。
 * 第二个参数兼容旧写法（直接传 timetableSource 字符串）。
 */
function buildDataset(
  fixture: OpenMapCityFixture,
  timetableSourceOrOptions?: string | BuildDatasetOptions,
): MetroCityDataset {
  const options: BuildDatasetOptions =
    typeof timetableSourceOrOptions === 'string'
      ? { timetableSource: timetableSourceOrOptions }
      : (timetableSourceOrOptions ?? {});
  const bundle = buildOpenMapCityBundleFromSources({
    city: {
      id: fixture.city.id,
      name: fixture.city.name,
      ...(fixture.city.status ? { status: fixture.city.status } : {}),
      ...(fixture.city.themeColor ? { themeColor: fixture.city.themeColor } : {}),
    },
    files: {
      stations: fixture.files.stations,
      lines: fixture.files.lines,
      ...(fixture.files.exits !== undefined ? { exits: fixture.files.exits } : {}),
      ...(fixture.files.facilities !== undefined ? { facilities: fixture.files.facilities } : {}),
      ...(fixture.files.openingSchedule !== undefined
        ? { openingSchedule: fixture.files.openingSchedule }
        : {}),
      ...(fixture.files.notOpenLines !== undefined
        ? { notOpenLines: fixture.files.notOpenLines }
        : {}),
      ...(fixture.files.openingHistory !== undefined
        ? { openingHistory: fixture.files.openingHistory }
        : {}),
    },
    sourceUrl: 'https://centralgo.site/dev/openmap',
    now: options.now ?? new Date('2026-07-15T08:00:00+08:00'),
  });
  return buildMetroCityDataset({
    city: {
      id: bundle.city.id,
      name: bundle.city.name,
      ...(bundle.city.status ? { status: bundle.city.status } : {}),
      ...(bundle.city.themeColor ? { themeColor: bundle.city.themeColor } : {}),
    },
    stationsSource: fixture.files.stations,
    linesSource: fixture.files.lines,
    ...(options.timetableSource ? { timetableSource: options.timetableSource } : {}),
    ...(options.stacardSource ? { stacardSource: options.stacardSource } : {}),
    now: options.now ?? new Date('2026-07-15T08:00:00+08:00'),
    bundle,
  });
}

// ---------------------------------------------------------------------------
// 内联 fixture：交路 / 跨城 / 同名站 / 已关闭站 / 北京直通
// ---------------------------------------------------------------------------

/** 模拟上海 11 号线：多交路 + wayNames + 跨城 foreign 线路（苏州 11 号线只是示意）。 */
const shanghaiWayFixture: OpenMapCityFixture = {
  city: { id: 'shanghai', name: '上海', status: 'active' },
  files: {
    stations: `
const stationsData = {
  "SH_1114": { type: "tsf", x: 0, y: 0, cn: "花桥", en: "Huaqiao" },
  "SH_1113": { type: "dot", x: 1, y: 0, cn: "龙溪路", en: "Longxi Road" },
  "SH_1112": { type: "dot", x: 2, y: 0, cn: "迪士尼", en: "Disney Resort" },
  "SH_1115": { type: "dot", x: 3, y: 0, cn: "嘉定北", en: "Jiading North" },
  "SH_0301": { type: "dot", x: 4, y: 0, cn: "宝山路", en: "Baoshan Road" },
  "SH_0302": { type: "dot", x: 5, y: 0, cn: "宜山路", en: "Yishan Road" },
};
`,
    lines: `
const linesData = [
  {
    id: "SH11", name: "11号线", color: "#871c2b", company: "上海轨道交通", hasbranch: true,
    wayNames: { way1: "花桥—迪士尼", way2: "嘉定北—迪士尼" },
    "stationIds-way1": ["SH_1114", "SH_1113", "SH_1112"],
    "stationIds-way2": ["SH_1115", "SH_1113", "SH_1112"],
  },
  { id: "SH3", name: "3号线", color: "#fcd600", company: "上海轨道交通", stationIds: ["SH_0301", "SH_0302"] },
  { id: "SH4", name: "4号线", color: "#461d84", company: "上海轨道交通", stationIds: ["SH_0302", "SH_0301"] },
  {
    id: "SZ11", name: "苏州轨道交通11号线", color: "#f1c6a7", company: "苏州市轨道交通集团",
    foreign: "suzhou", stationIds: ["SH_1114"],
  },
];
`,
  },
};

/** 同名站、同名线路、装饰线、交路独占线、已关闭站。 */
const inspectionFixture: OpenMapCityFixture = {
  city: { id: 'testcity', name: '测试城', status: 'active' },
  files: {
    stations: `
const stationsData = {
  "W1": { type: "dot", x: 0, y: 0, cn: "甲站", en: "Jia" },
  "W2": { type: "dot", x: 1, y: 0, cn: "乙站", en: "Yi" },
  "W3": { type: "dot", x: 2, y: 0, cn: "丙站", en: "Bing" },
  "W4": { type: "dot", x: 3, y: 0, cn: "丁站", en: "Ding" },
  "W5": { type: "dot", x: 4, y: 0, cn: "戊站", en: "Wu" },
  "W6": { type: "no", x: 5, y: 0, cn: "未开站", en: "Unopened" },
  "W7": { type: "dot", x: 6, y: 0, cn: "乙站", en: "Yi Two" },
  "W8": { type: "dot", x: 7, y: 0, cn: "己站", en: "Ji" },
  "W9": { type: "dot", x: 8, y: 0, cn: "关闭站", en: "Closed" },
  "R1": { type: "rdot", x: 9, y: 0, cn: "国铁站", en: "Railway" },
};
`,
    lines: `
const linesData = [
  { id: "T1", name: "1号线", color: "#aa0000", company: "测试运营", stationIds: ["W1", "W2", "W3"] },
  {
    id: "T2", name: "2号线", color: "#00aa00", company: "测试运营", hasbranch: true,
    wayNames: { way1: "乙站—丁站", way2: "乙站—戊站" },
    "stationIds-way1": ["W2", "W3", "W4"], "stationIds-way2": ["W2", "W5"],
  },
  {
    id: "T3", name: "3号线", color: "#0000aa", company: "测试运营", hasbranch: true,
    "stationIds-way1": ["W4", "W6"],
  },
  { id: "T4", name: "4号线", color: "#444444", company: "测试运营", "stationIds-way1": ["W6"] },
  { id: "T5", name: "1号线", color: "#aa0001", company: "测试运营", stationIds: ["W7", "W8"] },
  { id: "T6", name: "6号线", color: "#666666", company: "测试运营", stationIds: ["W9", "W1"] },
  {
    id: "Rwy", name: "中国铁路", color: "#bdcbd2", company: "中国铁路",
    isPointOnly: true, stationIds: ["R1"],
  },
];
`,
    openingHistory: `
const CGO_OPENING_HISTORY = [
  { date: "2020-01-01", lineId: "T6", kind: "station-state", state: "removed", stations: ["W9"] },
];
`,
  },
};

/** 模拟北京 M1（交路）+ 八通线 / 4 号线 + 大兴线（直通白名单）。 */
const beijingFixture: OpenMapCityFixture = {
  city: { id: 'beijing', name: '北京', status: 'demo' },
  files: {
    stations: `
const stationsData = {
  "M101": { type: "dot", x: 0, y: 0, cn: "苹果园", en: "Pingguoyuan" },
  "M102": { type: "dot", x: 1, y: 0, cn: "古城", en: "Gucheng" },
  "M103": { type: "tsf", x: 2, y: 0, cn: "四惠", en: "Sihui" },
  "M104": { type: "dot", x: 3, y: 0, cn: "四惠东", en: "Sihui East" },
  "M105": { type: "dot", x: 4, y: 0, cn: "高碑店", en: "Gaobeidian" },
  "M401": { type: "dot", x: 5, y: 0, cn: "公益西桥", en: "Gongyixiqiao" },
  "M402": { type: "dot", x: 6, y: 0, cn: "新宫", en: "Xingong" },
  "M403": { type: "dot", x: 7, y: 0, cn: "西红门", en: "Xihongmen" },
};
`,
    lines: `
const linesData = [
  {
    id: "M1", name: "1号线", color: "#c23a30", company: "北京地铁", hasbranch: true,
    "stationIds-way1": ["M101", "M102", "M103"],
    "stationIds-way2": ["M104", "M102", "M103"],
  },
  { id: "M1E", name: "八通线", color: "#c23a30", company: "北京地铁", stationIds: ["M103", "M105"] },
  { id: "M4", name: "4号线", color: "#008e9c", company: "京港地铁", stationIds: ["M401", "M402"] },
  { id: "M4S", name: "大兴线", color: "#008e9c", company: "京港地铁", stationIds: ["M402", "M403"] },
];
`,
  },
};

/** 模拟大连：13 号线与 3 号线支线贯通区段 + 工作日/休息日不同的首末班。 */
const dalianTimetableFixture: OpenMapCityFixture = {
  city: { id: 'dalian', name: '大连', status: 'active', themeColor: '#22AC38' },
  files: {
    stations: `
const stationsData = {
  "0320": { type: "tsf", x: 0, y: 0, cn: "九里", en: "Jiuli" },
  "0319": { type: "dot", x: 1, y: 0, cn: "十九局", en: "Shijiuju" },
  "0308": { type: "tsf", x: 2, y: 0, cn: "开发区", en: "Kaifaqu" },
  "1321": { type: "dot", x: 3, y: 0, cn: "十三里", en: "Shisanli" },
  "1336": { type: "dot", x: 4, y: 0, cn: "普兰店振兴街", en: "Pulandian Zhenxing Street" },
  "0301": { type: "dot", x: 5, y: 0, cn: "大连站", en: "Dalian Railway Station" },
  "0311": { type: "dot", x: 6, y: 0, cn: "金石滩", en: "Jinshitan" },
};
`,
    lines: `
const linesData = [
  { id: "DLM99", name: "3号线支线", color: "#E4007F", company: "大连地铁三号线分公司", stationIds: ["0320", "0319", "0308"] },
  { id: "DLM13", name: "13号线", color: "#FDD000", company: "大连地铁十三号线分公司", stationIds: ["0320", "1321", "1336"] },
  { id: "DLM03", name: "3号线", color: "#E4007F", company: "大连地铁三号线分公司", stationIds: ["0301", "0308", "0311"] },
];
`,
  },
};

const dalianTimetableSource = `
const DALIAN_TIMETABLE_DATA = {
  "0320": {
    "DLM99": {
      lineNo: "3", lineName: "3号线支线", stationName: "九里",
      schedules: [
        { includeWeekdays: [2,3,4,5,6], trainTypeName: "全程车", directions: [
          { direction: "up", destinationStationId: "line-last", destinationName: "开发区", first: "05:55", last: "20:15" } ] },
        { includeWeekdays: [7,1], trainTypeName: "全程车", directions: [
          { direction: "up", destinationStationId: "line-last", destinationName: "开发区", first: "06:05", last: "20:20" } ] }
      ]
    },
    "DLM13": {
      lineNo: "13", lineName: "13号线", stationName: "九里",
      schedules: [
        { includeWeekdays: [2,3,4,5,6], trainTypeName: "全程车", directions: [
          { direction: "up", destinationStationId: "line-last", destinationName: "普兰店振兴街", first: "06:46", last: "20:11" },
          { direction: "down", destinationStationId: "0308", destinationName: "开发区", first: "06:55", last: "20:15" } ] },
        { includeWeekdays: [7,1], trainTypeName: "全程车", directions: [
          { direction: "up", destinationStationId: "line-last", destinationName: "普兰店振兴街", first: "06:46", last: "20:11" },
          { direction: "down", destinationStationId: "0308", destinationName: "开发区", first: "07:00", last: "20:20" } ] }
      ]
    }
  },
  "0319": {
    "DLM99": {
      lineNo: "3", lineName: "3号线支线", stationName: "十九局",
      schedules: [
        { includeWeekdays: [2,3,4,5,6], trainTypeName: "全程车", directions: [
          { direction: "up", destinationStationId: "line-last", destinationName: "开发区", first: "05:58", last: "20:18" },
          { direction: "down", destinationStationId: "line-first", destinationName: "九里", first: "06:17", last: "20:37" } ] }
      ]
    },
    "DLM13": {
      lineNo: "13", lineName: "13号线", stationName: "十九局",
      schedules: [
        { includeWeekdays: [2,3,4,5,6], trainTypeName: "全程车", directions: [
          { direction: "up", destinationStationId: "line-last", destinationName: "普兰店振兴街", first: "06:42", last: "20:07" } ] }
      ]
    }
  },
  "0308": {
    "DLM03": {
      lineNo: "3", lineName: "3号线", stationName: "开发区",
      schedules: [
        { includeWeekdays: [2,3,4,5,6], trainTypeName: "全程车", directions: [
          { direction: "up", destinationStationId: "line-first", destinationName: "大连站", first: "06:03", last: "21:33" },
          { direction: "down", destinationStationId: "line-last", destinationName: "金石滩", first: "06:32", last: "20:02" } ] }
      ]
    },
    "DLM99": {
      lineNo: "3", lineName: "3号线支线", stationName: "开发区",
      schedules: [
        { includeWeekdays: [2,3,4,5,6], trainTypeName: "全程车", directions: [
          { direction: "down", destinationStationId: "line-first", destinationName: "九里", first: "06:00", last: "20:20" } ] }
      ]
    },
    "DLM13": {
      lineNo: "13", lineName: "13号线", stationName: "开发区",
      schedules: [
        { includeWeekdays: [2,3,4,5,6], trainTypeName: "全程车", directions: [
          { direction: "up", destinationStationId: "line-last", destinationName: "普兰店振兴街", first: "06:25", last: "19:50" } ] }
      ]
    }
  },
  "1321": {
    "DLM13": {
      lineNo: "13", lineName: "13号线", stationName: "十三里",
      schedules: [
        { includeWeekdays: [2,3,4,5,6], trainTypeName: "全程车", directions: [
          { direction: "up", destinationStationId: "line-last", destinationName: "普兰店振兴街", first: "06:51", last: "20:16" },
          { direction: "down", destinationStationId: "0308", destinationName: "开发区", first: "06:50", last: "20:10" } ] }
      ]
    }
  },
  "1336": {
    "DLM13": {
      lineNo: "13", lineName: "13号线", stationName: "普兰店振兴街",
      schedules: [
        { includeWeekdays: [2,3,4,5,6], trainTypeName: "全程车", directions: [
          { direction: "down", destinationStationId: "0308", destinationName: "开发区", first: "06:10", last: "19:30" } ] }
      ]
    }
  },
  "0301": {
    "DLM03": {
      lineNo: "3", lineName: "3号线", stationName: "大连站",
      schedules: [
        { includeWeekdays: [2,3,4,5,6], trainTypeName: "全程车", directions: [
          { direction: "up", destinationStationId: "0309", destinationName: "保税区", first: "06:00", last: "21:30" },
          { direction: "down", destinationStationId: "line-last", destinationName: "金石滩", first: "06:00", last: "19:30" } ] }
      ]
    }
  },
  "0311": {
    "DLM03": {
      lineNo: "3", lineName: "3号线", stationName: "金石滩",
      schedules: [
        { includeWeekdays: [2,3,4,5,6], trainTypeName: "全程车", directions: [
          { direction: "up", destinationStationId: "line-first", destinationName: "大连站", first: "06:05", last: "21:40" } ] }
      ]
    }
  }
};
const DALIAN_TIMETABLE_SOURCE = {
  provider: "大连公共交通建设投资集团",
  endpoint: "https://www.dltransgrp.com/hb-air-api/site/ShowSite.do",
  retrievedAt: "2026-09-28"
};
const DALIAN_TIMETABLE_THROUGH_GROUPS = [
  { id: "DLM13-DLM99", lineIds: ["DLM13", "DLM99"], stationIds: ["0320", "0319", "0308"] },
  { id: "DLM03-DLM99", lineIds: ["DLM03", "DLM99", "DLM13"], stationIds: ["0308"] }
];
const DALIAN_STATION_DETAIL_URL = "https://www.dltransgrp.com/hb-air-web/html/wxgo/stationDetail.jsp?siteId=";
const DALIAN_STATION_DETAIL_SITE_ID = { "0320": 92, "0308": 48 };
`;

/** 模拟长春：ccLine helper 构建的首末班（工作日/休息日 + 夏/冬季末班 + 辽宁路剔除）。 */
const changchunTimetableFixture: OpenMapCityFixture = {
  city: { id: 'changchun', name: '长春', status: 'active', themeColor: '#E50011' },
  files: {
    stations: `
const stationsData = {
  "A1": { type: "dot", x: 0, y: 0, cn: "红嘴子", en: "Hongzuizi" },
  "A2": { type: "dot", x: 1, y: 0, cn: "胜利公园", en: "Shengli Park" },
  "0323": { type: "dot", x: 2, y: 0, cn: "辽宁路", en: "Liaoning Lu" },
  "A3": { type: "tsf", x: 3, y: 0, cn: "北环城路", en: "Beihuanchenglu" },
};
`,
    lines: `
const linesData = [
  { id: "CCM01", name: "1号线", color: "#E50011", company: "长春市轨道交通集团有限公司", stationIds: ["A1", "A2", "0323", "A3"] },
];
`,
    openingHistory: `
const CGO_OPENING_HISTORY = [
  { date: "2021-03-08", lineId: "CCM01", kind: "station-state", state: "removed", stations: ["0323"] },
];
`,
  },
};

const changchunTimetableSource = `
const CHANGCHUN_OFFICIAL_MAP_URL = "http://www.ccqg.com/metro-map/metromap_new/ccSubwayMap1.html";
const GLOBAL_SCHEDULE_DATA = {};
const CHANGCHUN_TIMETABLE_DATA = {};
const CC_TIMETABLE_SKIPPED_STATIONS = new Set(["0323"]);
const ccLine = (lineId, firstDestination, firstRows, lastDestination, lastRows) => {
  // 真实文件里这个 helper 会按 data_lines 站序展开；校验脚本只验证解析器能提取调用，不执行它。
  void lineId; void firstDestination; void firstRows; void lastDestination; void lastRows;
};
ccLine("CCM01", "line-last", [
  "5:50,22:35,22:05", "5:51/5:55,22:36,22:06", "5:44,22:37/23:01,22:07"
], "line-first", [
  "5:55,22:30,22:00", "5:56,22:32,22:02", "5:43,22:33,22:03"
]);
`;

/** 模拟呼和浩特：GLOBAL_SCHEDULE_DATA[lineId][stationId].directions。 */
const hohhotTimetableFixture: OpenMapCityFixture = {
  city: { id: 'hohhot', name: '呼和浩特', status: 'active', themeColor: '#BC3738' },
  files: {
    stations: `
const stationsData = {
  "M101": { type: "dot", x: 0, y: 0, cn: "伊利健康谷", en: "YILI Health Valley" },
  "M102": { type: "dot", x: 1, y: 0, cn: "新华广场", en: "Xinhua Square" },
  "M103": { type: "dot", x: 2, y: 0, cn: "白塔", en: "Baita" },
};
`,
    lines: `
const linesData = [
  { id: "M1", name: "1号线", color: "#BC3738", company: "呼和浩特城市交通投资建设集团", stationIds: ["M101", "M102", "M103"] },
];
`,
  },
};

const hohhotTimetableSource = `
const OFFICIAL_QUERY_BASE = "https://hhhtmetro.com/site/site_sel_index?site_name=";
const GLOBAL_SCHEDULE_DATA = {
  "M1": {
    "M101": {
      cn: "伊利健康谷",
      source: "呼和浩特地铁官网「列车时刻表」",
      directions: { "白塔": { first: "6:00", last: "22:09" } }
    },
    "M102": {
      cn: "新华广场",
      source: "呼和浩特地铁官网「列车时刻表」",
      directions: {
        "白塔": { first: "6:17", last: "22:28" },
        "伊利健康谷": { first: "6:25", last: "22:28" }
      }
    },
    "M103": {
      cn: "白塔",
      source: "呼和浩特地铁官网「列车时刻表」",
      directions: { "伊利健康谷": { first: "6:00", last: "22:01" } }
    }
  }
};
`;

/** 模拟沈阳：没有逐站首末班，只有官网站点查询入口 + 编号规则。 */
const shenyangTimetableSource = `
const SYMTC_STATION_INFO_BASE = "https://www.symtc.com/wwmhm/stationInfo2";
const SYMTC_OFFICIAL_STATION_ID_RULES = {
  "SYM01": [ { fromIndex: 0, officialStationId: 121, step: 2 } ]
};
const GLOBAL_SCHEDULE_DATA = {};
`;

/** 模拟哈尔滨：空骨架（不得编造时刻）。 */
const harbinTimetableSource = `
/**
 * CGo OpenMap - 哈尔滨首末班车与官网查询入口 【骨架阶段】
 */
const GLOBAL_SCHEDULE_DATA = {};
const HARBIN_TIMETABLE_DATA = {};
`;

/**
 * 模拟沈阳车站卡片 `stacard/data.js`：逐站夏/冬季首末班 + line-first/line-last + 显式站点终点。
 * 数据形状与官方源一致（摘取 SYM01/SYM02/SYM03/SYM10 的若干站，包含换乘站、区间车终到甘官）。
 */
const shenyangStacardFixture: OpenMapCityFixture = {
  city: { id: 'shenyang', name: '沈阳', status: 'active', themeColor: '#CF3517' },
  files: {
    stations: `
const stationsData = {
  "0101": { type: "dot", x: 0, y: 0, cn: "十三号街", en: "SHISANHAOJIE" },
  "0102": { type: "dot", x: 1, y: 0, cn: "中央大街", en: "ZHONGYANGDAJIE" },
  "0117": { type: "tsf", x: 2, y: 0, cn: "青年大街", en: "QINGNIANDAJIE" },
  "0132": { type: "dot", x: 3, y: 0, cn: "双马", en: "SHUANGMA" },
  "0257": { type: "dot", x: 4, y: 0, cn: "蒲田路", en: "PUTIANLU" },
  "0226": { type: "dot", x: 5, y: 0, cn: "桃仙机场", en: "TAOXIANJICHANG" },
  "0301": { type: "dot", x: 6, y: 0, cn: "李达", en: "LIDA" },
  "0310": { type: "dot", x: 7, y: 0, cn: "甘官", en: "GANGUAN" },
  "0311": { type: "dot", x: 8, y: 0, cn: "千岛湖街", en: "QIANDAOHUJIE" },
  "0327": { type: "dot", x: 9, y: 0, cn: "方家栏", en: "FANGJIALAN" },
  "1001": { type: "dot", x: 10, y: 0, cn: "丁香湖", en: "DINGXIANGHU" },
  "1017": { type: "tsf", x: 11, y: 0, cn: "江东街", en: "JIANGDONGJIE" },
  "1036": { type: "dot", x: 12, y: 0, cn: "大格", en: "DAGE" },
  "T501": { type: "dot", x: 13, y: 0, cn: "奥体中心", en: "AOTIZHONGXIN" },
  "T502": { type: "dot", x: 14, y: 0, cn: "李石寨", en: "LISHIZHAI" },
};
`,
    lines: `
const linesData = [
  { id: "SYM01", name: "1号线", color: "#CF3517", company: "沈阳地铁集团有限公司运营一分公司", stationIds: ["0101", "0102", "0117", "0132"] },
  { id: "SYM02", name: "2号线", color: "#EE782D", company: "沈阳地铁集团有限公司运营一分公司", stationIds: ["0257", "0117", "0226"] },
  { id: "SYM03", name: "3号线", color: "#E668A0", company: "沈阳地铁集团有限公司运营二分公司", stationIds: ["0301", "0310", "0311", "0327"] },
  { id: "SYM10", name: "10号线", color: "#F5A623", company: "沈阳地铁集团有限公司", stationIds: ["1001", "1017", "1036"] },
  { id: "HNT5", name: "有轨5号线", color: "#1C5AC6", company: "沈阳浑南现代有轨电车运营有限公司", stationIds: ["T501", "T502"] },
];
`,
  },
};

const shenyangStacardSource = `
const SHENYANG_STACARD_DATA = {
  "0101": {
    SYM01: {
      location: "十三号街与开发大路交叉路口处",
      serviceHours: [
        { destination: "line-last", summer: { first: "05:30", last: "22:30" }, winter: { first: "05:30", last: "22:20" } }
      ]
    }
  },
  "0102": {
    SYM01: {
      location: "中央大街与开发大路交叉路口处",
      serviceHours: [
        { destination: "line-first", summer: { first: "06:28", last: "00:14" }, winter: { first: "06:28", last: "23:34" } },
        { destination: "line-last", summer: { first: "05:32", last: "23:02" }, winter: { first: "05:32", last: "22:22" } }
      ]
    }
  },
  "0117": {
    SYM01: {
      location: "青年大街与十一纬路交叉路口处",
      serviceHours: [
        { destination: "line-first", summer: { first: "06:09", last: "23:39" }, winter: { first: "06:09", last: "22:59" } },
        { destination: "line-last", summer: { first: "06:07", last: "23:37" }, winter: { first: "06:07", last: "22:57" } }
      ]
    },
    SYM02: {
      location: "青年大街与十一纬路交叉路口处",
      serviceHours: [
        { destination: "line-first", summer: { first: "05:59", last: "23:29" }, winter: { first: "05:50", last: "23:00" } },
        { destination: "line-last", summer: { first: "06:05", last: "23:35" }, winter: { first: "06:05", last: "23:05" } }
      ]
    }
  },
  "0132": {
    SYM01: {
      location: "规划双马地块北侧",
      serviceHours: [
        { destination: "line-first", summer: { first: "05:30", last: "23:00" }, winter: { first: "05:30", last: "22:20" } }
      ]
    }
  },
  "0257": {
    SYM02: {
      location: "蒲田路",
      serviceHours: [
        { destination: "line-last", summer: { first: "06:00", last: "23:00" }, winter: { first: "06:00", last: "22:20" } }
      ]
    }
  },
  "0226": {
    SYM02: {
      location: "桃仙机场",
      serviceHours: [
        { destination: "line-first", summer: { first: "05:40", last: "23:00" }, winter: { first: "05:40", last: "22:20" } }
      ]
    }
  },
  "0301": {
    SYM03: {
      location: "李达",
      serviceHours: [
        { destination: "line-last", summer: { first: "05:56", last: "23:00" }, winter: { first: "05:56", last: "22:20" } }
      ]
    }
  },
  "0311": {
    SYM03: {
      location: "千岛湖街",
      serviceHours: [
        { destination: "line-first", summer: { first: "06:10", last: "22:08" }, winter: { first: "06:10", last: "22:08" } },
        { destination: "0310", summer: { first: "06:02", last: "23:02" }, winter: { first: "06:02", last: "22:22" } },
        { destination: "line-last", summer: { first: "05:56", last: "23:00" }, winter: { first: "05:56", last: "22:20" } }
      ]
    }
  },
  "0327": {
    SYM03: {
      location: "方家栏",
      serviceHours: [
        { destination: "line-first", summer: { first: "06:00", last: "23:00" }, winter: { first: "06:00", last: "22:20" } }
      ]
    }
  },
  "1017": {
    SYM10: {
      location: "江东街",
      serviceHours: [
        { destination: "line-first", summer: { first: "05:50", last: "23:20" }, winter: { first: "05:50", last: "22:40" } },
        { destination: "line-last", summer: { first: "06:00", last: "23:30" }, winter: { first: "06:00", last: "22:50" } }
      ]
    }
  }
};
`;

/** 跨城搜索样本：甲城（同城同名站合并）、乙城（demo）、丙城（updating）、离线城市与规划城市。 */
const crossCityAlphaFixture: OpenMapCityFixture = {
  city: { id: 'alpha', name: '甲城', status: 'active' },
  files: {
    stations: `
const stationsData = {
  "A1": { type: "tsf", x: 0, y: 0, cn: "人民广场", en: "RENMIN GUANGCHANG" },
  "A2": { type: "dot", x: 1, y: 0, cn: "人民广场", en: "RENMIN GUANGCHANG" },
  "A3": { type: "dot", x: 2, y: 0, cn: "人民广场北", en: "RENMIN GUANGCHANG NORTH" },
  "A4": { type: "dot", x: 3, y: 0, cn: "中山路", en: "ZHONGSHANLU" },
  "A5": { type: "dot", x: 4, y: 0, cn: "解放路", en: "JIEFANGLU" },
};
`,
    lines: `
const linesData = [
  { id: "AL1", name: "1号线", color: "#CF3517", company: "甲城地铁", stationIds: ["A1", "A3", "A4"] },
  { id: "AL2", name: "2号线", color: "#EE782D", company: "甲城地铁", stationIds: ["A2", "A5"] },
];
`,
  },
};

const crossCityBetaFixture: OpenMapCityFixture = {
  city: { id: 'beta', name: '乙城', status: 'demo' },
  files: {
    stations: `
const stationsData = {
  "B1": { type: "tsf", x: 0, y: 0, cn: "人民广场", en: "RENMIN GUANGCHANG" },
  "B2": { type: "dot", x: 1, y: 0, cn: "广场东", en: "GUANGCHANG EAST" },
};
`,
    lines: `
const linesData = [
  { id: "BL1", name: "1号线", color: "#006098", company: "乙城地铁", stationIds: ["B1", "B2"] },
];
`,
  },
};

const crossCityGammaFixture: OpenMapCityFixture = {
  city: { id: 'gamma', name: '丙城', status: 'updating' },
  files: {
    stations: `
const stationsData = {
  "G1": { type: "dot", x: 0, y: 0, cn: "人民广场", en: "RENMIN GUANGCHANG" },
  "G2": { type: "dot", x: 1, y: 0, cn: "人民路", en: "RENMINLU" },
  "G3": { type: "dot", x: 2, y: 0, cn: "新人民广场", en: "NEW RENMIN GUANGCHANG" },
};
`,
    lines: `
const linesData = [
  { id: "GL1", name: "3号线", color: "#E4007F", company: "丙城地铁", stationIds: ["G1", "G2", "G3"] },
];
`,
  },
};

const crossCityOfflineFixture: OpenMapCityFixture = {
  city: { id: 'omega', name: '欧城', status: 'offline' },
  files: {
    stations: `
const stationsData = {
  "O1": { type: "dot", x: 0, y: 0, cn: "人民广场", en: "RENMIN GUANGCHANG" },
  "O2": { type: "dot", x: 1, y: 0, cn: "人民广场东", en: "RENMIN GUANGCHANG EAST" },
};
`,
    lines: `
const linesData = [
  { id: "OL1", name: "1号线", color: "#333333", company: "欧城地铁", stationIds: ["O1", "O2"] },
];
`,
  },
};

/** id 以 `_plan` 结尾的规划线网城市：即使状态正常也不参与跨城搜索。 */
const crossCityPlanFixture: OpenMapCityFixture = {
  city: { id: 'beijing_plan', name: '北京规划', status: 'active' },
  files: {
    stations: `
const stationsData = {
  "P1": { type: "dot", x: 0, y: 0, cn: "人民广场", en: "RENMIN GUANGCHANG" },
  "P2": { type: "dot", x: 1, y: 0, cn: "人民广场北", en: "RENMIN GUANGCHANG NORTH" },
};
`,
    lines: `
const linesData = [
  { id: "PL1", name: "1号线", color: "#999999", company: "规划", stationIds: ["P1", "P2"] },
];
`,
  },
};

const shenyang = buildDataset(shenyangFixture);
const changchun = buildDataset(changchunFixture);
const dalian = buildDataset(dalianFixture);
const shanghaiWay = buildDataset(shanghaiWayFixture);
const inspection = buildDataset(inspectionFixture);
const beijing = buildDataset(beijingFixture);
// 首末班样本（全部离线、无网络）：
const dalianTimetable = buildDataset(dalianTimetableFixture, dalianTimetableSource);
const changchunTimetable = buildDataset(changchunTimetableFixture, changchunTimetableSource);
const hohhotTimetable = buildDataset(hohhotTimetableFixture, hohhotTimetableSource);
const shenyangWithTimetable = buildDataset(shenyangFixture, shenyangTimetableSource);
const harbinTimetable = buildDataset(harbinFixture, harbinTimetableSource);
// 沈阳车站卡片（stacard/data.js）：同一份数据按注入的「当前时刻」生成夏/冬两套响应。
const shenyangStacardSummer = buildDataset(shenyangStacardFixture, {
  stacardSource: shenyangStacardSource,
  now: new Date('2026-07-15T08:00:00+08:00'),
});
const shenyangStacardWinter = buildDataset(shenyangStacardFixture, {
  stacardSource: shenyangStacardSource,
  now: new Date('2026-01-15T08:00:00+08:00'),
});
// 北京时间 4/1 00:30（UTC 3/31 16:30）应为夏季；北京时间 11/1 00:30（UTC 10/31 16:30）应为冬季。
const shenyangStacardBoundarySummer = buildDataset(shenyangStacardFixture, {
  stacardSource: shenyangStacardSource,
  now: new Date('2026-03-31T16:30:00Z'),
});
const shenyangStacardBoundaryWinter = buildDataset(shenyangStacardFixture, {
  stacardSource: shenyangStacardSource,
  now: new Date('2026-10-31T16:30:00Z'),
});
// 生产环境的沈阳同时有 data_timetable.js（官网入口）与 stacard/data.js（逐站首末班）。
const shenyangStacardWithOfficial = buildDataset(shenyangStacardFixture, {
  timetableSource: shenyangTimetableSource,
  stacardSource: shenyangStacardSource,
  now: new Date('2026-07-15T08:00:00+08:00'),
});
// 跨城搜索数据集（含 offline / 规划城市：它们不在跨城搜索范围，loader 不应被调用）。
const crossCityAlpha = buildDataset(crossCityAlphaFixture);
const crossCityBeta = buildDataset(crossCityBetaFixture);
const crossCityGamma = buildDataset(crossCityGammaFixture);
const crossCityOmega = buildDataset(crossCityOfflineFixture);
const crossCityPlan = buildDataset(crossCityPlanFixture);
const crossCityDatasets = new Map<string, MetroCityDataset>([
  ['alpha', crossCityAlpha],
  ['beta', crossCityBeta],
  ['gamma', crossCityGamma],
  ['omega', crossCityOmega],
  ['beijing_plan', crossCityPlan],
]);
const crossCityCities: MetroCitySummary[] = [
  { id: 'alpha', name: '甲城', status: 'active', available: true },
  { id: 'beta', name: '乙城', status: 'demo', available: true },
  { id: 'gamma', name: '丙城', status: 'updating', available: true },
  { id: 'omega', name: '欧城', status: 'offline', available: true },
  { id: 'beijing_plan', name: '北京规划', status: 'active', available: true },
];
let crossCityLoadedCityIds: string[] = [];
const crossCityLoader = async (cityId: string): Promise<MetroCityDataset> => {
  crossCityLoadedCityIds.push(cityId);
  const dataset = crossCityDatasets.get(cityId);
  if (!dataset) throw new Error(`没有城市 ${cityId}`);
  return dataset;
};

// ---------------------------------------------------------------------------
console.log('── 1. 原始 data_lines.js 交路解析 ────────────────────');
// ---------------------------------------------------------------------------
{
  const source = `
const linesData = [
  {
    id: "SH11", name: "11号线", color: "#871c2b", company: "上海轨道交通", hasbranch: true,
    wayNames: { way1: "花桥—迪士尼", way2: "嘉定北—迪士尼" },
    "stationIds-way1": ["A", "B", "C"],
    "stationIds-way2": ["D", "B", "C"],
  },
  { id: "SH1", name: "1号线", color: "#e3002b", stationIds: ["E", "F"] },
  {
    id: "SZ11", name: "苏州轨道交通11号线", color: "#f1c6a7", company: "苏州市轨道交通集团",
    foreign: "suzhou", stationIds: ["C"],
  },
  { id: "Rwy", name: "中国铁路", color: "#bdcbd2", isPointOnly: true, stationIds: ["G"] },
];
`;
  const lines = parseOpenMapMetroLineSource(source);
  checkEqual('解析出 4 条线路', lines.length, 4);
  const sh11 = lines.find((line) => line.id === 'SH11')!;
  checkEqual('SH11 保留两条交路', sh11.ways.length, 2);
  checkEqual('交路 way1 站序', sh11.ways[0]!.stationIds, ['A', 'B', 'C']);
  checkEqual('wayNames 写入交路名', sh11.ways[0]!.name, '花桥—迪士尼');
  check('交路多的线路不写 stationIds', sh11.stationIds.length === 0);
  const sh1 = lines.find((line) => line.id === 'SH1')!;
  checkEqual(
    '单站序线路回退成 main 交路',
    sh1.ways.map((way) => way.key),
    ['main'],
  );
  const foreign = lines.find((line) => line.id === 'SZ11')!;
  checkEqual('foreign 字段被保留', foreign.foreign, 'suzhou');
  check('cross-city 线路有单站序', foreign.ways[0]!.stationIds.length === 1);
  check('isPointOnly 被保留', lines.find((line) => line.id === 'Rwy')!.isPointOnly === true);
  check(
    'way 交路按数字排序（way2 在 way1 之后）',
    parseOpenMapMetroLineSource(`
const linesData = [
  { id: "X", name: "X线", color: "#112233", hasbranch: true,
    "stationIds-way2": ["B", "C"], "stationIds-way1": ["A", "B"] },
];`)[0]!
      .ways.map((way) => way.key)
      .join(','),
    'way1,way2',
  );
}

// ---------------------------------------------------------------------------
console.log('\n── 2. 数据集：交路线路还原 / 过滤口径 / 当前状态 ──────');
// ---------------------------------------------------------------------------
{
  // 沈阳：装饰线 Rwy 过滤、整线未开通 SYM06 保留并标注、9 个参与线路的车站（Rwy 散点不进索引）。
  checkEqual('沈阳本地线路数（Rwy 被过滤）', shenyang.lines.length, 5);
  check('沈阳线路里没有 Rwy', !shenyang.lines.some((line) => line.id === 'Rwy'));
  checkEqual(
    '沈阳线路 id 清单',
    shenyang.lines.map((line) => line.id),
    ['SYM01', 'SYM02', 'SYM03', 'SYM06', 'HNT5'],
  );
  checkEqual('沈阳 6 号线整线未开通', shenyang.lineById.get('SYM06')!.status, 'unopened');
  check('沈阳站（只在装饰线里）没有进入车站索引', !shenyang.stationById.has('R01'));
  checkEqual('沈阳车站索引数', shenyang.stations.length, 9);

  // 上海样样本：SH11 只有交路 + 跨城 foreign。
  checkEqual('SH11 两条交路', shanghaiWay.lineById.get('SH11')!.ways.length, 2);
  checkEqual(
    'SH11 交路名来自 wayNames',
    shanghaiWay.lineById.get('SH11')!.ways.map((way) => way.name),
    ['花桥—迪士尼', '嘉定北—迪士尼'],
  );
  checkEqual(
    '跨城示意线路单独存放',
    shanghaiWay.foreignLines.map((line) => line.id),
    ['SZ11'],
  );
  check('foreign 线路不计入本城线路', !shanghaiWay.lines.some((line) => line.id === 'SZ11'));
  check('检测到交路独占线路并写数据说明', shanghaiWay.hasWayOnlyLines);
  check(
    '数据集备注说明交路站序已还原',
    shanghaiWay.notes.some((note) => note.includes('交路')),
    shanghaiWay.notes,
  );
  const sh11 = shanghaiWay.lineById.get('SH11')!;
  checkEqual('SH11 去重站序', sh11.stationIds, ['SH_1114', 'SH_1113', 'SH_1112', 'SH_1115']);
  checkEqual('SH11 状态 open', sh11.status, 'open');

  // 大连：部分未开通线路。
  checkEqual('大连 4 号线部分未开通', dalian.lineById.get('DLM04')!.status, 'partial');
  checkEqual('大连 4 号线未开通站数', dalian.lineById.get('DLM04')!.unopenedStationCount, 2);

  // 长春：开通时刻表已过点 → 4 号线整线开通；未到点 → 5 号线未开通；沿革 removed 站被排除。
  checkEqual('长春 4 号线（已过点）状态 open', changchun.lineById.get('CCM04')!.status, 'open');
  checkEqual(
    '长春 5 号线（未到点 + data_notopen 生效）状态 unopened',
    changchun.lineById.get('CCM05')!.status,
    'unopened',
  );
  check(
    '整段未开通线路的独占车站同步标未开通',
    changchun.stationById.get('0501')?.opened === false,
  );
  check(
    '长春沿革 removed 的辽宁路站不在索引',
    !changchun.stations.some((station) => station.names.includes('辽宁路')),
  );
  check(
    '长春被 hold 的长影旧址博物馆仍在索引但未开通',
    changchun.stationById.get('0508')?.opened === false,
  );

  // 北京模拟数据：M1 只有交路（投影会丢），查询索引必须还原。
  const bjM1 = beijing.lineById.get('M1')!;
  checkEqual('北京 M1 两条交路被还原', bjM1.ways.length, 2);
  checkEqual('北京 M1 去重站序', bjM1.stationIds, ['M101', 'M102', 'M103', 'M104']);
  check(
    '北京 M1 独占站（苹果园）进入车站索引',
    beijing.stationById.get('M101')?.names.includes('苹果园') === true,
  );
  check(
    '北京 demo 状态写入数据集备注',
    beijing.notes.some((note) => note.includes('demo')),
    beijing.notes,
  );
}

// ---------------------------------------------------------------------------
console.log('\n── 3. 车站查询 ─────────────────────────────────────');
// ---------------------------------------------------------------------------
{
  const result = queryMetroStation(shenyang, '青年大街');
  check('沈阳·青年大街命中', result.ok && result.kind === 'station');
  if (result.ok && result.kind === 'station') {
    const station = result.station;
    checkEqual('车站名', station.name, '青年大街');
    checkEqual(
      '所属线路',
      station.lines.map((line) => line.name),
      ['1号线', '2号线'],
    );
    checkEqual(
      '线路颜色',
      station.lines.map((line) => line.color),
      ['#CF3517', '#EE782D'],
    );
    checkEqual(
      '线路运营单位',
      station.lines.map((line) => line.operator),
      ['沈阳地铁集团有限公司运营一分公司', '沈阳地铁集团有限公司运营一分公司'],
    );
    check('是换乘站', station.isTransfer);
    checkEqual('换乘线路', station.transfer, ['1号线', '2号线']);
    checkEqual('站点 id', station.id, '0103');
    check('已开通', station.opened && station.status === 'open');
    checkEqual('出入口 1 个', station.exits.length, 1);
    checkEqual('出入口编号', station.exits[0]!.code, 'A');
    check('出入口可用', station.exitsAvailable);
    check('无障碍信息可判定', station.accessibilityKnown);
    check('站厅-站台电梯不误判为无障碍出口', station.accessible === false);
    checkEqual('运营单位汇总', station.operators, ['沈阳地铁集团有限公司运营一分公司']);
    checkEqual('来源名称', result.source.name, 'CGo OpenMap');
    checkEqual('来源许可', result.source.license, 'AGPL-3.0 / ODbL');
    check('来源 URL 可追溯', /^https?:\/\//u.test(result.source.sourceUrl));
    check(
      '来源拉取时间',
      typeof result.source.fetchedAt === 'string' && result.source.fetchedAt.length > 0,
    );
    check('响应带免责说明', result.disclaimer === METRO_QUERY_DISCLAIMER);
    check('响应可 JSON 序列化', typeof JSON.stringify(result) === 'string');
  }

  const shisan = queryMetroStation(shenyang, '十三号街');
  check('沈阳·十三号街命中', shisan.ok && shisan.kind === 'station');
  if (shisan.ok && shisan.kind === 'station') {
    check('十三号街出口 3 个（含暂停使用）', shisan.station.exits.length === 3);
    const closed = shisan.station.exits.find((exit) => exit.code === 'C');
    checkEqual('C 口暂停使用', closed?.status, 'closed');
    const exitA = shisan.station.exits.find((exit) => exit.code === 'A');
    check('A 口无障碍电梯推导', exitA?.accessible === true);
    checkEqual('方位北 → N', exitA?.orientation, 'N');
    check(
      '方位占位「北口」改用道路信息',
      exitA?.description === '元江街 路东，赤山路 路北',
      exitA?.description,
    );
    check('车站整体 accessible=true', shisan.station.accessible === true);
    check('单线站不是换乘站', shisan.station.isTransfer === false);
    checkEqual('单线站换乘列表为空', shisan.station.transfer, []);
  }

  // 英文名 / 前缀 / 「站」后缀。
  check('英文大站名精确匹配', queryMetroStation(shenyang, 'QINGNIANDAJIE').ok === true);
  check('英文小写匹配', queryMetroStation(shenyang, 'qingniandajie').ok === true);
  check('前缀匹配唯一时自动命中', queryMetroStation(shenyang, '青年大').ok === true);
  check('「青年大街站」去尾匹配', queryMetroStation(shenyang, '青年大街站').ok === true);

  // 找不到 / 装饰线车站 / 已关闭站。
  const missing = queryMetroStation(shenyang, '不存在站');
  check('不存在的车站 → not_found', !missing.ok && missing.error === 'not_found');
  checkEqual('not_found HTTP 404', metroQueryHttpStatus(missing), 404);
  const rwyStation = queryMetroStation(shenyang, '沈阳站');
  check('只在装饰线里的车站 → not_found', !rwyStation.ok && rwyStation.error === 'not_found');
  const removedStation = queryMetroStation(inspection, '关闭站');
  check(
    '沿革 removed 的车站 → not_found',
    !removedStation.ok && removedStation.error === 'not_found',
  );

  // 未开通车站：保留 + 显式标注。
  const unopened = queryMetroStation(shenyang, '鸭绿江北街');
  check('未开通车站仍可查询', unopened.ok && unopened.kind === 'station');
  if (unopened.ok && unopened.kind === 'station') {
    check('未开通车站 opened=false', unopened.station.opened === false);
    checkEqual('未开通车站 status', unopened.station.status, 'unopened');
    checkEqual(
      '未开通车站所属线路',
      unopened.station.lines.map((line) => line.name),
      ['6号线'],
    );
    checkEqual('所属线路状态 unopened', unopened.station.lines[0]!.status, 'unopened');
    check(
      '未开通车站带提示',
      (unopened.station.note ?? '').includes('未开通'),
      unopened.station.note,
    );
  }
}

// ---------------------------------------------------------------------------
console.log('\n── 4. 线路查询 ─────────────────────────────────────');
// ---------------------------------------------------------------------------
{
  for (const query of ['1号线', '一号线', '地铁1号线', '1', 'SYM01']) {
    const result = queryMetroLine(shenyang, query);
    check(
      `线路名归一化「${query}」→ 1号线`,
      result.ok && result.kind === 'line' && result.line.id === 'SYM01',
      result.ok ? result.line.id : result.error,
    );
  }
  const line = queryMetroLine(shenyang, '1号线');
  check('沈阳 1 号线命中', line.ok && line.kind === 'line');
  if (line.ok && line.kind === 'line') {
    checkEqual(
      '站序（单交路 main）',
      line.line.stations.map((station) => station.name),
      ['十三号街', '重工街', '青年大街'],
    );
    checkEqual('首站', line.line.firstStation, '十三号街');
    checkEqual('末站', line.line.lastStation, '青年大街');
    checkEqual('站数', line.line.stationCount, 3);
    checkEqual('换乘站', line.line.transferStations, ['重工街', '青年大街']);
    check('单交路也输出 ways 数组', line.line.ways.length === 1);
    checkEqual('交路名由首末站推导', line.line.ways[0]!.name, '十三号街—青年大街');
    checkEqual('线路颜色大写', line.line.color, '#CF3517');
    checkEqual('线路运营单位', line.line.operator, '沈阳地铁集团有限公司运营一分公司');
    checkEqual('线路状态', line.line.status, 'open');
    check('线路已开通', line.line.opened === true);
    check(
      '非白名单线路附通用直通降级提示',
      line.line.notes.some((note) => note.includes('直通')),
      line.line.notes,
    );
    check(
      '通用直通文案不重复塞进顶层 notes（机器人侧会自补）',
      !line.notes.includes(METRO_GENERIC_THROUGH_NOTE),
      line.notes,
    );
  }

  // 有轨 / 找不到时的相近线路提示。
  const tram = queryMetroLine(shenyang, '有轨5号线');
  check('有轨 5 号线命中', tram.ok && tram.kind === 'line' && tram.line.id === 'HNT5');
  const missingLine = queryMetroLine(shenyang, '5号线');
  check('沈阳没有 5 号线 → not_found', !missingLine.ok && missingLine.error === 'not_found');
  check(
    'not_found 给出相近线路「有轨5号线」',
    !missingLine.ok &&
      (missingLine.candidates ?? []).some((candidate) => candidate.name === '有轨5号线'),
    !missingLine.ok ? missingLine.candidates : undefined,
  );
  const unknownLine = queryMetroLine(shenyang, '99号线');
  check('不存在的线路 → not_found', !unknownLine.ok && unknownLine.error === 'not_found');
  checkEqual('not_found HTTP 404', metroQueryHttpStatus(unknownLine), 404);

  // 整线未开通：保留并标注。
  const unopenedLine = queryMetroLine(shenyang, '6号线');
  check('未开通的 6 号线可查询', unopenedLine.ok && unopenedLine.kind === 'line');
  if (unopenedLine.ok && unopenedLine.kind === 'line') {
    checkEqual('6 号线状态 unopened', unopenedLine.line.status, 'unopened');
    check('未开通线路 opened=false', unopenedLine.line.opened === false);
    check(
      '未开通线路站序标注 opened=false',
      unopenedLine.line.stations.every((station) => station.opened === false),
    );
    check(
      '未开通线路带提示',
      unopenedLine.line.notes.some((note) => note.includes('未开通')),
      unopenedLine.line.notes,
    );
    check(
      '未开通提示同步到顶层 notes（供机器人直接展示）',
      unopenedLine.notes.some((note) => note.includes('未开通')),
      unopenedLine.notes,
    );
    check(
      '未开通区段单独标注（unopenedSections）',
      unopenedLine.line.unopenedSections.length > 0 &&
        unopenedLine.line.unopenedSections[0]!.includes('鸭绿江北街'),
      unopenedLine.line.unopenedSections,
    );
  }

  // 交路站序（上海样本：多交路 + wayNames）。
  const sh11 = queryMetroLine(shanghaiWay, '11号线');
  check('上海 11 号线（交路）命中', sh11.ok && sh11.kind === 'line');
  if (sh11.ok && sh11.kind === 'line') {
    checkEqual(
      '交路站序',
      sh11.line.ways.map((way) => way.stations.map((station) => station.name)),
      [
        ['花桥', '龙溪路', '迪士尼'],
        ['嘉定北', '龙溪路', '迪士尼'],
      ],
    );
    checkEqual(
      '交路名',
      sh11.line.ways.map((way) => way.name),
      ['花桥—迪士尼', '嘉定北—迪士尼'],
    );
    checkEqual(
      '去重完整站序',
      sh11.line.stations.map((station) => station.name),
      ['花桥', '龙溪路', '迪士尼', '嘉定北'],
    );
    checkEqual(
      '首末站（主交路两端）',
      [sh11.line.firstStation, sh11.line.lastStation],
      ['花桥', '迪士尼'],
    );
    checkEqual('各交路端点', sh11.line.terminals, ['花桥', '迪士尼', '嘉定北']);
  }

  // 跨城示意线路不作为本城线路回答。
  const foreignLine = queryMetroLine(shanghaiWay, '苏州轨道交通11号线');
  check('foreign 线路不作为本城线路回答', !foreignLine.ok && foreignLine.error === 'not_found');
  check(
    'foreign 线路 not_found 文案说明跨城示意',
    !foreignLine.ok && foreignLine.message.includes('跨城'),
    !foreignLine.ok ? foreignLine.message : undefined,
  );

  // 同名线路：返回歧义而不是随便挑一条。
  const ambiguousLine = queryMetroLine(inspection, '1号线');
  check('同名线路 → ambiguous', !ambiguousLine.ok && ambiguousLine.error === 'ambiguous');
  checkEqual('同名线路候选数', !ambiguousLine.ok ? ambiguousLine.candidates?.length : undefined, 2);
  checkEqual('ambiguous HTTP 400', metroQueryHttpStatus(ambiguousLine), 400);

  // 交路独占线的部分未开通（T3: 丁站 + 未开站）与整线未开通（T4）。
  const t3 = queryMetroLine(inspection, '3号线');
  check('交路独占线可查询', t3.ok && t3.kind === 'line');
  if (t3.ok && t3.kind === 'line') {
    checkEqual('交路独占线状态 partial', t3.line.status, 'partial');
    checkEqual('未开通站数', t3.line.unopenedStationCount, 1);
    check(
      '未开通站 opened=false',
      t3.line.stations.find((station) => station.name === '未开站')?.opened === false,
    );
  }
  const t4 = queryMetroLine(inspection, '4号线');
  check(
    '仅未开通站组成的线路状态 unopened',
    t4.ok && t4.kind === 'line' && t4.line.status === 'unopened',
  );
}

// ---------------------------------------------------------------------------
console.log('\n── 5. 歧义与模糊搜索 ───────────────────────────────');
// ---------------------------------------------------------------------------
{
  const mergedStation = queryMetroStation(inspection, '乙站');
  check('不同地铁线路的同名站合并详情', mergedStation.ok && mergedStation.kind === 'station');
  checkEqual(
    '合并站保留两个原始站区',
    mergedStation.ok ? mergedStation.station.stationAreas?.map((area) => area.id) : undefined,
    ['W2', 'W7'],
  );
  checkEqual(
    '合并站保留全部所属线路',
    mergedStation.ok ? mergedStation.station.lines.map((line) => line.id) : undefined,
    ['T1', 'T2', 'T5'],
  );
  const ambiguousStation = queryMetroStation(inspection, '站');
  check(
    '仍有多个不同站匹配时返回歧义',
    !ambiguousStation.ok && ambiguousStation.error === 'ambiguous',
  );

  const search = searchMetro(inspection, '乙站');
  check('模糊搜索返回候选列表', search.ok && search.kind === 'search');
  if (search.ok && search.kind === 'search') {
    checkEqual('同名站的模糊搜索只返回一个合并候选', search.candidates.length, 1);
    check(
      '候选类型是车站',
      search.candidates.every((candidate) => candidate.type === 'station'),
    );
    check('响应带 disclaimer', search.disclaimer === METRO_QUERY_DISCLAIMER);
  }
  const emptySearch = searchMetro(inspection, '不存在');
  check(
    '模糊搜索无结果也返回 ok（空候选）',
    emptySearch.ok && emptySearch.kind === 'search' && emptySearch.candidates.length === 0,
  );
}

// ---------------------------------------------------------------------------
console.log('\n── 6. 直通 / 共线白名单与降级文案 ──────────────────');
// ---------------------------------------------------------------------------
{
  check(
    '白名单覆盖 7 组已确认关系（北京 2 + 上海共线 + 沪苏 2 条 + 大连 + 南京）',
    OPENMAP_METRO_THROUGH_SERVICE_NOTES.length === 7,
    OPENMAP_METRO_THROUGH_SERVICE_NOTES.length,
  );
  check(
    '白名单每条都可追溯（来源说明 + 为准文案 + http 链接）',
    OPENMAP_METRO_THROUGH_SERVICE_NOTES.every(
      (rule) =>
        rule.source.trim().length > 0 &&
        /^https?:\/\//u.test(rule.sourceUrl) &&
        rule.note.includes('为准'),
    ),
  );
  checkEqual(
    '大连 13 号线 → 3 支线贯通',
    findMetroThroughServiceNotes({ cityId: 'dalian', lineId: 'DLM13' }).map((rule) => rule.id),
    ['dalian-line13-branch3-through-running'],
  );
  checkEqual(
    '大连 3 号线支线 → 13 号线贯通（反向）',
    findMetroThroughServiceNotes({ cityId: 'dalian', lineId: 'DLM99' }).map((rule) => rule.id),
    ['dalian-line13-branch3-through-running'],
  );
  checkEqual(
    '大连九里站 → 贯通提示',
    findMetroThroughServiceNotes({ cityId: 'dalian', stationName: '九里' }).map(
      (rule) => rule.kind,
    ),
    ['through-running'],
  );
  checkEqual(
    '南京 S2 线 → 宁马线同线分段',
    findMetroThroughServiceNotes({ cityId: 'nanjing', lineName: 'S2线' }).map((rule) => rule.id),
    ['nanjing-s2-ningma-through-running'],
  );
  checkEqual(
    '南京铜井站 → 宁马线提示',
    findMetroThroughServiceNotes({ cityId: 'nanjing', stationName: '铜井' }).map((rule) => rule.id),
    ['nanjing-s2-ningma-through-running'],
  );
  const dalianLine13 = queryMetroLine(dalianTimetable, '13号线');
  check(
    '大连 13 号线结果带贯通提示（九里—开发区）',
    dalianLine13.ok &&
      dalianLine13.kind === 'line' &&
      dalianLine13.line.notes.some((note) => note.includes('九里') && note.includes('开发区')),
    dalianLine13.ok && dalianLine13.kind === 'line' ? dalianLine13.line.notes : undefined,
  );
  checkEqual(
    '大连 13 号线 throughServices.kind',
    dalianLine13.ok && dalianLine13.kind === 'line'
      ? dalianLine13.line.throughServices?.map((item) => item.kind)
      : undefined,
    ['through-running'],
  );
  const kinds = new Set(OPENMAP_METRO_THROUGH_SERVICE_NOTES.map((rule) => rule.kind));
  check(
    '涵盖直通/共线/跨城换乘三类',
    ['through-running', 'shared-track', 'cross-city-transfer'].every((kind) =>
      kinds.has(kind as never),
    ),
  );
  checkEqual(
    '北京 1 号线 → 1↔八通 直通',
    findMetroThroughServiceNotes({ cityId: 'beijing', lineId: 'M1' }).map((rule) => rule.id),
    ['beijing-m1-batong'],
  );
  checkEqual(
    '北京八通线（M1E）同样提示 1↔八通',
    findMetroThroughServiceNotes({ cityId: 'beijing', lineId: 'M1E' }).map((rule) => rule.id),
    ['beijing-m1-batong'],
  );
  checkEqual(
    '北京大兴线（M4S）→ 4↔大兴 直通',
    findMetroThroughServiceNotes({ cityId: 'beijing', lineId: 'M4S' }).map((rule) => rule.id),
    ['beijing-m4-daxing'],
  );
  checkEqual(
    '上海 3 号线 → 3/4 共线',
    findMetroThroughServiceNotes({ cityId: 'shanghai', lineId: 'SH3' }).map((rule) => rule.kind),
    ['shared-track'],
  );
  checkEqual(
    '上海花桥站 → 跨城换乘提示',
    findMetroThroughServiceNotes({ cityId: 'shanghai', stationName: '花桥' }).map(
      (rule) => rule.kind,
    ),
    ['cross-city-transfer'],
  );
  checkEqual(
    '无白名单关系的线路不提示',
    findMetroThroughServiceNotes({ cityId: 'shenyang', lineId: 'SYM01' }),
    [],
  );

  // 北京：线路结果带结构化 throughServices + 文案。
  const bjLine1 = queryMetroLine(beijing, '1号线');
  check('北京模拟 1 号线命中', bjLine1.ok && bjLine1.kind === 'line');
  if (bjLine1.ok && bjLine1.kind === 'line') {
    checkEqual('1 号线交路站序', bjLine1.line.ways.length, 2);
    check(
      '1 号线结果带 1↔八通 直通提示',
      bjLine1.line.notes.some((note) => note.includes('八通线')),
      bjLine1.line.notes,
    );
    checkEqual(
      '结构化 throughServices.kind',
      bjLine1.line.throughServices?.map((item) => item.kind),
      ['through-running'],
    );
    check(
      'throughServices 带生效日期与来源',
      bjLine1.line.throughServices?.[0]?.effectiveFrom === '2021-08-29' &&
        /^https?:\/\//u.test(bjLine1.line.throughServices?.[0]?.sourceUrl ?? ''),
    );
    check(
      '1 号线顶层 notes 带白名单提示（供机器人直接展示）',
      bjLine1.notes.some((note) => note.includes('八通线')),
      bjLine1.notes,
    );
  }
  const bjLineBatong = queryMetroLine(beijing, '八通线');
  check(
    '八通线结果反向提示 1 号线直通',
    bjLineBatong.ok &&
      bjLineBatong.kind === 'line' &&
      bjLineBatong.line.notes.some((note) => note.includes('1 号线')),
    bjLineBatong.ok && bjLineBatong.kind === 'line' ? bjLineBatong.line.notes : undefined,
  );
  const bjLine4 = queryMetroLine(beijing, '4号线');
  check(
    '4 号线结果提示 4↔大兴 直通',
    bjLine4.ok &&
      bjLine4.kind === 'line' &&
      bjLine4.line.notes.some((note) => note.includes('大兴线')),
    bjLine4.ok && bjLine4.kind === 'line' ? bjLine4.line.notes : undefined,
  );

  const shStation = queryMetroStation(shanghaiWay, '花桥');
  check('上海花桥站命中', shStation.ok && shStation.kind === 'station');
  if (shStation.ok && shStation.kind === 'station') {
    const foreignLineInfo = shStation.station.lines.find((line) => line.foreign === true);
    check('花桥站展示跨城示意线路', foreignLineInfo?.name === '苏州轨道交通11号线');
    checkEqual('跨城线路 foreignFrom', foreignLineInfo?.foreignFrom, 'suzhou');
    check(
      '花桥站提示是换乘对接而非直通',
      (shStation.station.note ?? '').includes('换乘对接'),
      shStation.station.note,
    );
    check(
      '花桥换乘提示写明空中连廊与开通日期（2023-06-24）',
      (shStation.station.note ?? '').includes('空中连廊') &&
        (shStation.station.note ?? '').includes('2023-06-24'),
      shStation.station.note,
    );
    check(
      '花桥站提示同步到顶层 notes（供机器人直接展示）',
      shStation.notes.some((note) => note.includes('换乘对接')),
      shStation.notes,
    );
  }
}

// ---------------------------------------------------------------------------
console.log('\n── 7. 统一入口 / 城市解析 / HTTP 状态 ──────────────');
// ---------------------------------------------------------------------------
{
  const datasets = new Map<string, MetroCityDataset>([
    ['shenyang', shenyang],
    ['changchun', changchun],
    ['shanghai', shanghaiWay],
  ]);
  const cities: MetroCitySummary[] = [
    { id: 'shenyang', name: '沈阳', available: true, status: 'active' },
    { id: 'changchun', name: '长春', available: true, status: 'active' },
    { id: 'shanghai', name: '上海', available: true, status: 'active' },
  ];
  const deps: MetroQueryDependencies = {
    listCities: async () => cities,
    loadDataset: async (cityId) => {
      const dataset = datasets.get(cityId);
      if (!dataset) throw new Error(`CGo OpenMap 数据源里没有城市「${cityId}」。`);
      return dataset;
    },
  };

  const citiesResponse = await runMetroQuery({}, { deps });
  check('无参数 → 城市列表', citiesResponse.ok && citiesResponse.kind === 'cities');
  if (citiesResponse.ok && citiesResponse.kind === 'cities') {
    checkEqual('城市列表数量', citiesResponse.count, 3);
    const firstCity = citiesResponse.cities[0];
    checkEqual('城市条目 id', firstCity?.id, 'shenyang');
    checkEqual('城市条目名称', firstCity?.name, '沈阳');
    checkEqual('城市条目状态', firstCity?.status, 'active');
    checkEqual('城市条目可用', firstCity?.available, true);
  }

  const stationResponse = await runMetroQuery({ city: '沈阳市', station: '青年大街' }, { deps });
  check('城市中文名（含「市」）可解析', stationResponse.ok && stationResponse.kind === 'station');

  const singleCityDeps: MetroQueryDependencies = {
    listCities: async () => [cities[0]!],
    loadDataset: deps.loadDataset,
  };
  // 不带 city + 查询 → 跨城搜索（唯一匹配也返回候选，由机器人直接选取后带 city 取详情）。
  clearMetroCrossCityIndexCache();
  const autoCity = await runMetroQuery(
    { station: '青年大街' },
    { deps: singleCityDeps, crossCity: { cacheKey: 'test-single-city' } },
  );
  check('只有一个城市时省略 city → 跨城搜索', autoCity.ok && autoCity.kind === 'cross-city');
  if (autoCity.ok && autoCity.kind === 'cross-city') {
    checkEqual('单城市跨城搜索候选数', autoCity.candidates.length, 1);
    checkEqual('单城市跨城搜索结果城市', autoCity.candidates[0]?.city.id, 'shenyang');
    checkEqual('单城市跨城搜索 scannedCityCount', autoCity.scannedCityCount, 1);
    check('单城市跨城搜索不 partial', autoCity.partial === false);
    checkEqual('跨城搜索 HTTP 200', metroQueryHttpStatus(autoCity), 200);
  }

  clearMetroCrossCityIndexCache();
  const missingCity = await runMetroQuery(
    { station: '青年大街' },
    { deps, crossCity: { cacheKey: 'test-multi-city' } },
  );
  check('多城市省略 city → 跨城搜索', missingCity.ok && missingCity.kind === 'cross-city');
  if (missingCity.ok && missingCity.kind === 'cross-city') {
    checkEqual('跨城搜索合并同名站后候选数', missingCity.total, 1);
    checkEqual('跨城搜索扫描城市数', missingCity.scannedCityCount, 3);
    check('跨城搜索非 partial', missingCity.partial === false);
    checkEqual('跨城候选城市名', missingCity.candidates[0]?.city.name, '沈阳');
  }

  const unknownCity = await runMetroQuery({ city: '火星', station: 'x' }, { deps });
  check('未知城市 → city_not_found', !unknownCity.ok && unknownCity.error === 'city_not_found');
  checkEqual('city_not_found HTTP 404', metroQueryHttpStatus(unknownCity), 404);

  const cityOverview = await runMetroQuery({ city: 'shenyang' }, { deps });
  check('只传 city → 城市概览', cityOverview.ok && cityOverview.kind === 'city');
  if (cityOverview.ok && cityOverview.kind === 'city') {
    checkEqual('城市概览线路数', cityOverview.lineCount, 5);
    checkEqual('城市概览站数', cityOverview.stationCount, 9);
    check(
      '城市概览线路带状态',
      cityOverview.lines.every((line) => ['open', 'partial', 'unopened'].includes(line.status)),
    );
  }

  const unavailableDeps: MetroQueryDependencies = {
    listCities: async () => cities,
    loadDataset: async () => {
      throw new Error('数据源超时');
    },
  };
  const unavailable = await runMetroQuery(
    { city: 'shenyang', line: '1号线' },
    { deps: unavailableDeps },
  );
  check(
    '数据源失败 → city_unavailable',
    !unavailable.ok && unavailable.error === 'city_unavailable',
  );
  checkEqual('city_unavailable HTTP 502', metroQueryHttpStatus(unavailable), 502);
  check('错误响应可 JSON 序列化', typeof JSON.stringify(unavailable) === 'string');

  // 所有成功响应都带来源、许可、免责与数据说明。
  for (const response of [citiesResponse, stationResponse, cityOverview]) {
    check(
      `响应（${response.ok ? response.kind : 'error'}）带来源/许可以及免责说明`,
      response.ok &&
        response.source.name === 'CGo OpenMap' &&
        response.source.license === 'AGPL-3.0 / ODbL' &&
        response.disclaimer === METRO_QUERY_DISCLAIMER,
    );
  }
}

// ---------------------------------------------------------------------------
console.log('\n── 8. 查询参数校验 ─────────────────────────────────');
// ---------------------------------------------------------------------------
{
  const valid = parseMetroQuerySearchParams(new URLSearchParams('city=shenyang&station=青年大街'));
  check('合法参数解析', valid.ok === true);
  if (valid.ok) {
    checkEqual('参数值保留', valid.params, { city: 'shenyang', station: '青年大街' });
  }
  const mutual = parseMetroQuerySearchParams(new URLSearchParams('city=shenyang&station=a&line=b'));
  check(
    'station/line 同时传 → invalid_request',
    !mutual.ok && mutual.error.error === 'invalid_request',
  );
  const mutualQ = parseMetroQuerySearchParams(new URLSearchParams('q=a&line=b'));
  check(
    'line/q 同时传 → invalid_request',
    !mutualQ.ok && mutualQ.error.error === 'invalid_request',
  );
  const emptyStation = parseMetroQuerySearchParams(new URLSearchParams('station='));
  check(
    '空 station → invalid_request',
    !emptyStation.ok && emptyStation.error.error === 'invalid_request',
  );
  const emptyCity = parseMetroQuerySearchParams(new URLSearchParams('city=&station=青年大街'));
  check('空 city 视为未提供', emptyCity.ok === true);
  const tooLong = parseMetroQuerySearchParams(
    new URLSearchParams({
      city: 'shenyang',
      station: '站'.repeat(METRO_QUERY_MAX_PARAM_LENGTH + 1),
    }),
  );
  check('超长参数 → invalid_request', !tooLong.ok && tooLong.error.message.includes('过长'));
  const control = parseMetroQuerySearchParams(new URLSearchParams('city=shenyang&q=test%01'));
  check('控制字符 → invalid_request', !control.ok && control.error.message.includes('非法字符'));
  const angle = parseMetroQuerySearchParams(new URLSearchParams('q=<script>'));
  check('尖括号 → invalid_request', !angle.ok && angle.error.message.includes('非法字符'));
}

// ---------------------------------------------------------------------------
console.log('\n── 9. 路由层（只测不联网的非法参数路径）────────────');
// ---------------------------------------------------------------------------
{
  const { GET: metroQueryRoute } = await import('../../apps/web/app/api/metro/query/route');
  const invalid = await metroQueryRoute(
    new Request('http://localhost/api/metro/query?station=青年大街&line=1号线'),
  );
  checkEqual('路由：station+line 同时传 → 400', invalid.status, 400);
  const invalidPayload = (await invalid.json()) as { ok?: boolean; error?: string };
  checkEqual('路由错误码 invalid_request', invalidPayload.error, 'invalid_request');
  const empty = await metroQueryRoute(
    new Request('http://localhost/api/metro/query?city=shenyang&station='),
  );
  checkEqual('路由：空 station → 400', empty.status, 400);
  const invalidStation = await metroQueryRoute(
    new Request('http://localhost/api/metro/query?station=a&q=b'),
  );
  checkEqual('路由：station+q 同时传 → 400', invalidStation.status, 400);
}

// ---------------------------------------------------------------------------
console.log('\n── 10. 问一问工具注册 / scope / 格式化 ─────────────');
// ---------------------------------------------------------------------------
{
  const stationTool = getAssistantTool('metro_station');
  const lineTool = getAssistantTool('metro_line');
  check('metro_station 已注册', Boolean(stationTool));
  check('metro_line 已注册', Boolean(lineTool));
  checkEqual('metro_station scope', stationTool?.scope, 'reality');
  checkEqual('metro_line scope', lineTool?.scope, 'reality');
  check(
    'metro 工具没有不必要的外部鉴权标记',
    stationTool?.requiresAuth !== true && lineTool?.requiresAuth !== true,
  );
  for (const tool of [stationTool, lineTool]) {
    if (!tool) continue;
    checkEqual(`工具 ${tool.name} 输入 schema 一致`, assertToolSchema(tool.inputSchema), []);
    check(
      `工具 ${tool.name} 说明标注来源、首末班边界与不含班次`,
      tool.description.includes('CGo OpenMap') &&
        tool.description.includes('首末班') &&
        tool.description.includes('不含班次'),
    );
  }

  // scope 拦截：群里关了现实查询范围时，工具注册表与执行入口都要拦住。
  const blocked = await runAssistantTool(
    'metro_station',
    { city: '沈阳', station: '青年大街' },
    {
      locale: 'zh-CN',
      authenticated: true,
      allowedScopes: ['basics'],
    },
  );
  check('关闭 reality 范围后 metro_station 被拦截', blocked.isError === true);
  check('拦截文案可读', blocked.result.summary.includes('未开启'), blocked.result.summary);

  // 格式化：直接用离线数据构造响应，不经过工具网络路径。
  const stationResponse = queryMetroStation(shenyang, '青年大街');
  const lineResponse = queryMetroLine(shanghaiWay, '11号线');
  check('离线构造车站响应用于格式化', stationResponse.ok && stationResponse.kind === 'station');
  check('离线构造线路响应用于格式化', lineResponse.ok && lineResponse.kind === 'line');
  if (stationResponse.ok && stationResponse.kind === 'station') {
    const summary = metroToolFormattingForTests.formatStationSummary(stationResponse);
    check('车站 summary 含站名与线路', summary.includes('青年大街') && summary.includes('1号线'));
    check('车站 summary 含换乘信息', summary.includes('换乘'));
    check('车站 summary 标注来源许可', summary.includes('AGPL-3.0 / ODbL'));
  }
  if (lineResponse.ok && lineResponse.kind === 'line') {
    const summary = metroToolFormattingForTests.formatLineSummary(lineResponse);
    check('线路 summary 含交路/站序', summary.includes('花桥') && summary.includes('迪士尼'));
    check('线路 summary 含来源许可', summary.includes('AGPL-3.0 / ODbL'));
  }

  // 站外换乘/国铁接驳：复用 QQ 车站卡已有的 transferInfo，不让问一问和 MCP 只剩线路名。
  const transferInfo: MetroStationTransferInfo[] = [
    {
      kind: 'out-of-station',
      farePolicy: 'conditional',
      lineNames: ['1号线', '3号线'],
      counterparts: [
        { name: '大连站', lines: ['3号线'] },
        { name: '大连火车站', lines: [], railway: true },
      ],
      summary: '免费出站换乘',
      conditions: ['限同一卡码 30 分钟内换线；单程票或超时需重新购票。'],
    },
  ];
  const transferText = metroToolFormattingForTests.formatStationTransferInfo(transferInfo);
  check(
    '换乘方式含免费/付费规则、具名对端站与国铁接驳',
    transferText.includes('免费出站换乘') &&
      transferText.includes('对端站') &&
      transferText.includes('大连站（3号线）') &&
      transferText.includes('国铁大连火车站') &&
      transferText.includes('限同一卡码 30 分钟内换线'),
    transferText,
  );
  const plainStation = metroToolFormattingForTests.formatStationTransferInfo(undefined);
  check('无换乘方式时不输出空标签', plainStation === '');

  // 首末班格式化：有数据时 summary 带方向/首末班/来源；无数据时给稳定说明。
  const timetabledStation = queryMetroStation(dalianTimetable, '九里');
  const timetabledLine = queryMetroLine(dalianTimetable, '13号线');
  const noTimetableStation = queryMetroStation(shenyang, '青年大街');
  if (timetabledStation.ok && timetabledStation.kind === 'station') {
    const summary = metroToolFormattingForTests.formatStationSummary(timetabledStation);
    check(
      '车站 summary 含首末班方向与来源',
      summary.includes('首末班') &&
        summary.includes('普兰店振兴街') &&
        summary.includes('06:46') &&
        summary.includes('大连公共交通建设投资集团'),
      summary,
    );
    check(
      '车站 summary 保留工作日/休息日标签',
      summary.includes('工作日') && summary.includes('休息日'),
      summary,
    );
  }
  if (timetabledLine.ok && timetabledLine.kind === 'line') {
    const summary = metroToolFormattingForTests.formatLineSummary(timetabledLine);
    check(
      '线路 summary 含首末班（上行/下行终点）',
      summary.includes('首末班') && summary.includes('开发区') && summary.includes('06:10'),
      summary,
    );
  }
  if (noTimetableStation.ok && noTimetableStation.kind === 'station') {
    const summary = metroToolFormattingForTests.formatStationSummary(noTimetableStation);
    check(
      '无首末班城市 summary 给稳定说明（不编造时刻）',
      summary.includes('首末班：') && summary.includes('暂未收录'),
      summary,
    );
  }
  const errorSummary = metroToolFormattingForTests.formatMetroQueryError({
    ok: false,
    error: 'not_found',
    message: '没有找到车站「不存在站」。',
    candidates: [{ type: 'station', id: 'X', name: '相近站', lines: ['1号线'] }],
  });
  check(
    '错误格式化含候选与来源',
    errorSummary.includes('相近站') && errorSummary.includes('CGo OpenMap'),
    errorSummary,
  );
}

// ---------------------------------------------------------------------------
console.log('\n── 11. 首末班数据（大连 / 长春 / 呼和浩特 / 沈阳 / 哈尔滨）──');
// ---------------------------------------------------------------------------
{
  // 0) 格式识别与时间归一化（纯函数，不联网、不 eval）。
  checkEqual('识别大连首末班格式', detectMetroTimetableFormat(dalianTimetableSource), 'dalian');
  checkEqual(
    '识别长春首末班格式',
    detectMetroTimetableFormat(changchunTimetableSource),
    'changchun',
  );
  checkEqual('识别呼和浩特首末班格式', detectMetroTimetableFormat(hohhotTimetableSource), 'hohhot');
  checkEqual(
    '识别沈阳首末班格式（官网查询入口）',
    detectMetroTimetableFormat(shenyangTimetableSource),
    'shenyang',
  );
  checkEqual('识别哈尔滨空骨架', detectMetroTimetableFormat(harbinTimetableSource), 'empty');
  checkEqual(
    '注释里的 directions 不把南京空骨架误判为呼和浩特',
    detectMetroTimetableFormat(
      '/** 结构参考合肥：directions: { 终点: { first,last } } */\nconst GLOBAL_SCHEDULE_DATA = {};',
    ),
    'empty',
  );
  checkEqual(
    '无法识别时标为 unsupported',
    detectMetroTimetableFormat('const X = 1;'),
    'unsupported',
  );
  checkEqual('没有首末班文件时标为 empty', detectMetroTimetableFormat(undefined), 'empty');
  checkEqual('时间归一化 5:50 → 05:50', normalizeTimetableTime('5:50'), '05:50');
  checkEqual('时间归一化 06:51 保持', normalizeTimetableTime('06:51'), '06:51');
  check('非法时间 24:01 → undefined', normalizeTimetableTime('24:01') === undefined);
  const ccCalls = extractChangchunCcLineCalls(changchunTimetableSource);
  checkEqual('长春 ccLine 调用提取数量', ccCalls.length, 1);
  checkEqual(
    '长春 ccLine 提取线路/方向/行数',
    [ccCalls[0]?.lineId, ccCalls[0]?.firstDestination, ccCalls[0]?.firstRows.length],
    ['CCM01', 'line-last', 3],
  );

  // 1) 大连：13 号线 / 3 号线支线贯通 + 工作日/休息日首末班。
  check('大连数据集解析到首末班', dalianTimetable.timetable.available === true);
  checkEqual('大连首末班格式', dalianTimetable.timetable.format, 'dalian');
  check(
    '大连首末班来源含官方接口与采集日期',
    (dalianTimetable.timetable.source ?? '').includes('大连公共交通建设投资集团') &&
      (dalianTimetable.timetable.source ?? '').includes('2026-09-28'),
    dalianTimetable.timetable.source,
  );
  const jiuli = queryMetroStation(dalianTimetable, '九里');
  check('大连九里站命中', jiuli.ok && jiuli.kind === 'station');
  if (jiuli.ok && jiuli.kind === 'station') {
    check('九里 timetableAvailable=true', jiuli.station.timetableAvailable === true);
    const timetable = jiuli.station.timetable;
    check(
      '九里同时展示 13 号线与 3 号线支线（贯通区段合并）',
      new Set(timetable?.directions.map((direction) => direction.lineName)).size === 2 &&
        timetable?.directions.some((direction) => direction.lineName === '13号线') === true &&
        timetable?.directions.some((direction) => direction.lineName === '3号线支线') === true,
      timetable?.directions.map((direction) => direction.lineName),
    );
    const up13 = timetable?.directions.find(
      (direction) => direction.lineName === '13号线' && direction.destination === '普兰店振兴街',
    );
    checkEqual(
      '13 号线上行首末班',
      [up13?.direction, up13?.first, up13?.last],
      ['up', '06:46', '20:11'],
    );
    const down13 = timetable?.directions.find(
      (direction) => direction.lineName === '13号线' && direction.destination === '开发区',
    );
    checkEqual(
      '13 号线下行分工作日/休息日首班',
      [down13?.first, down13?.firstWorkday, down13?.firstRestday],
      ['06:55', '06:55', '07:00'],
    );
    checkEqual(
      '13 号线下行分工作日/休息日末班',
      [down13?.last, down13?.lastWorkday, down13?.lastRestday],
      ['20:15', '20:15', '20:20'],
    );
    const branchUp = timetable?.directions.find(
      (direction) => direction.lineName === '3号线支线' && direction.destination === '开发区',
    );
    checkEqual(
      '3 号线支线首末班保留工作日/休息日',
      [
        branchUp?.firstWorkday,
        branchUp?.firstRestday,
        branchUp?.lastWorkday,
        branchUp?.lastRestday,
      ],
      ['05:55', '06:05', '20:15', '20:20'],
    );
    check(
      '大连九里官网查询入口（siteId）',
      (jiuli.station.officialQueryUrl ?? '').includes('siteId=92'),
      jiuli.station.officialQueryUrl,
    );
    check(
      '大连首末班说明含贯通区段',
      (timetable?.note ?? '').includes('贯通') && (timetable?.note ?? '').includes('九里'),
      timetable?.note,
    );
  }
  const shijiu = queryMetroStation(dalianTimetable, '十九局');
  check('大连十九局站命中', shijiu.ok && shijiu.kind === 'station');
  if (shijiu.ok && shijiu.kind === 'station') {
    check(
      '贯通区段车站（十九局）合并展示 13 号线时刻',
      shijiu.station.timetable?.directions.some((direction) => direction.lineName === '13号线') ===
        true,
      shijiu.station.timetable?.directions.map((direction) => direction.lineName),
    );
  }
  const kaifaqu = queryMetroStation(dalianTimetable, '开发区');
  check('大连开发区站命中', kaifaqu.ok && kaifaqu.kind === 'station');
  if (kaifaqu.ok && kaifaqu.kind === 'station') {
    check(
      '开发区合并展示 3 号线 / 3 支线 / 13 号线三套时刻',
      new Set(kaifaqu.station.timetable?.directions.map((direction) => direction.lineName)).size ===
        3,
      kaifaqu.station.timetable?.directions.map((direction) => direction.lineName),
    );
  }
  const dalianLine3 = queryMetroLine(dalianTimetable, '3号线');
  check(
    '大连 3 号线线路首末班可用',
    dalianLine3.ok && dalianLine3.kind === 'line' && dalianLine3.line.timetableAvailable === true,
  );
  if (dalianLine3.ok && dalianLine3.kind === 'line') {
    checkEqual(
      '3 号线方向（up=首站→末站 / down=末站→首站）',
      dalianLine3.line.timetable?.directions.map((direction) => direction.direction),
      ['up', 'down'],
    );
    const up = dalianLine3.line.timetable?.directions.find(
      (direction) => direction.direction === 'up',
    );
    checkEqual(
      '3 号线上行（大连站→金石滩）',
      [up?.destination, up?.first, up?.last],
      ['金石滩', '06:00', '19:30'],
    );
    const down = dalianLine3.line.timetable?.directions.find(
      (direction) => direction.direction === 'down',
    );
    checkEqual(
      '3 号线下行（金石滩→大连站）',
      [down?.destination, down?.first, down?.last],
      ['大连站', '06:05', '21:40'],
    );
  }
  const dalianLine13 = queryMetroLine(dalianTimetable, '13号线');
  check(
    '大连 13 号线线路首末班可用',
    dalianLine13.ok && dalianLine13.kind === 'line' && dalianLine13.line.timetableAvailable,
  );
  if (dalianLine13.ok && dalianLine13.kind === 'line') {
    const up = dalianLine13.line.timetable?.directions.find(
      (direction) => direction.direction === 'up',
    );
    const down = dalianLine13.line.timetable?.directions.find(
      (direction) => direction.direction === 'down',
    );
    checkEqual(
      '13 号线上行（九里→普兰店振兴街）',
      [up?.destination, up?.first, up?.last],
      ['普兰店振兴街', '06:46', '20:11'],
    );
    checkEqual(
      '13 号线下行贯通终点/首班（普兰店振兴街→开发区）',
      [down?.destination, down?.first],
      ['开发区', '06:10'],
    );
    check(
      '13 号线线路首末班与九里站首末班一致',
      up?.first ===
        (
          queryMetroStation(dalianTimetable, '九里') as {
            station?: {
              timetable?: {
                directions: Array<{ lineName: string; destination: string; first: string }>;
              };
            };
          }
        ).station?.timetable?.directions.find(
          (direction) =>
            direction.lineName === '13号线' && direction.destination === '普兰店振兴街',
        )?.first,
    );
    check(
      '13 号线线路末班与普兰店振兴街站首末班一致',
      down?.first ===
        (
          queryMetroStation(dalianTimetable, '普兰店振兴街') as {
            station?: { timetable?: { directions: Array<{ destination: string; first: string }> } };
          }
        ).station?.timetable?.directions.find((direction) => direction.destination === '开发区')
          ?.first,
    );
  }
  // 线路时刻必须说明具体发车站；未知对端不能被自动解释为贯通。
  const endpointFixture = queryMetroLine(dalianTimetable, '13号线');
  if (endpointFixture.ok && endpointFixture.kind === 'line') {
    checkEqual(
      '线路首末班保留发车站名',
      endpointFixture.line.timetable?.directions.map((d) => d.originStation),
      ['九里', '普兰店振兴街'],
    );
    check(
      '线路首末班保留发车站ID',
      endpointFixture.line.timetable?.directions.every((d) => Boolean(d.originStationId)) === true,
    );
  }
  const oneEndpoint = {
    ...dalianTimetable,
    timetable: {
      ...dalianTimetable.timetable,
      entriesByStationLine: new Map(
        [...dalianTimetable.timetable.entriesByStationLine].filter(
          ([key]) => !key.startsWith(`${dalianTimetable.lineById.get('DLM13')?.stationIds[0]}|`),
        ),
      ),
    },
  };
  const oneEndpointResult = queryMetroLine(oneEndpoint, '13号线');
  if (oneEndpointResult.ok && oneEndpointResult.kind === 'line') {
    check(
      '缺少首站时刻明确缺失站点',
      /未收录首站「九里」/.test(oneEndpointResult.line.timetable?.note ?? ''),
    );
    check(
      '不将未知端点时刻推断成贯通',
      !(oneEndpointResult.line.timetable?.note ?? '').includes('（贯通运行，'),
    );
  }
  const dalianBranch = queryMetroLine(dalianTimetable, '3号线支线');
  if (dalianBranch.ok && dalianBranch.kind === 'line') {
    const up = dalianBranch.line.timetable?.directions.find(
      (direction) => direction.direction === 'up',
    );
    const down = dalianBranch.line.timetable?.directions.find(
      (direction) => direction.direction === 'down',
    );
    checkEqual('3 支线上行（九里→开发区）', [up?.destination, up?.first], ['开发区', '05:55']);
    checkEqual('3 支线下行（开发区→九里）', [down?.destination, down?.first], ['九里', '06:00']);
  } else {
    check('大连 3 号线支线线路首末班可用', false);
  }

  // 2) 长春：ccLine 提取 + 辽宁路剔除 + 工作日/休息日首班 + 夏/冬季末班。
  check('长春数据集解析到首末班', changchunTimetable.timetable.available === true);
  checkEqual('长春首末班格式', changchunTimetable.timetable.format, 'changchun');
  check(
    '长春首末班来源为轨道交通集团首末班表',
    (changchunTimetable.timetable.source ?? '').includes('长春轨道交通集团'),
    changchunTimetable.timetable.source,
  );
  check(
    '长春站序剔除辽宁路（0323）',
    !changchunTimetable.lineById.get('CCM01')!.stationIds.includes('0323'),
    changchunTimetable.lineById.get('CCM01')!.stationIds,
  );
  const shengli = queryMetroStation(changchunTimetable, '胜利公园');
  check('长春胜利公园站命中', shengli.ok && shengli.kind === 'station');
  if (shengli.ok && shengli.kind === 'station') {
    const directions = shengli.station.timetable?.directions ?? [];
    checkEqual(
      '长春方向名由 line-first/line-last 解析成首末站名',
      directions.map((direction) => direction.destination).sort(),
      ['北环城路', '红嘴子'].sort(),
    );
    const toLast = directions.find((direction) => direction.destination === '北环城路');
    checkEqual(
      '长春首班工作日/休息日（往北环城路）',
      [toLast?.first, toLast?.firstWorkday, toLast?.firstRestday],
      ['05:51', '05:51', '05:55'],
    );
    checkEqual(
      '长春末班分夏/冬季',
      [toLast?.last, toLast?.lastSummer, toLast?.lastWinter],
      ['22:36', '22:36', '22:06'],
    );
    check(
      '长春车站官网查询入口（官方线路图）',
      (shengli.station.officialQueryUrl ?? '').includes('ccqg.com/metro-map'),
      shengli.station.officialQueryUrl,
    );
  }
  const beihuancheng = queryMetroStation(changchunTimetable, '北环城路');
  if (beihuancheng.ok && beihuancheng.kind === 'station') {
    checkEqual(
      '长春终点站只展示可乘坐方向（过滤「往本站」）',
      beihuancheng.station.timetable?.directions.map((direction) => direction.destination),
      ['红嘴子'],
    );
  } else {
    check('长春北环城路站命中', false);
  }
  const changchunLine1 = queryMetroLine(changchunTimetable, '1号线');
  check(
    '长春 1 号线线路首末班可用',
    changchunLine1.ok &&
      changchunLine1.kind === 'line' &&
      changchunLine1.line.timetableAvailable === true,
  );
  if (changchunLine1.ok && changchunLine1.kind === 'line') {
    const up = changchunLine1.line.timetable?.directions.find(
      (direction) => direction.direction === 'up',
    );
    const down = changchunLine1.line.timetable?.directions.find(
      (direction) => direction.direction === 'down',
    );
    checkEqual(
      '长春 1 号线上行（红嘴子→北环城路）',
      [up?.destination, up?.first],
      ['北环城路', '05:50'],
    );
    checkEqual(
      '长春 1 号线下行（北环城路→红嘴子）',
      [down?.destination, down?.first],
      ['红嘴子', '05:43'],
    );
  }

  // 3) 呼和浩特：directions（终点站名 → 首末班）。
  check('呼和浩特数据集解析到首末班', hohhotTimetable.timetable.available === true);
  checkEqual('呼和浩特首末班格式', hohhotTimetable.timetable.format, 'hohhot');
  check(
    '呼和浩特来源为官网时刻表',
    (hohhotTimetable.timetable.source ?? '').includes('呼和浩特地铁官网'),
    hohhotTimetable.timetable.source,
  );
  const yili = queryMetroStation(hohhotTimetable, '伊利健康谷');
  check('呼和浩特伊利健康谷站命中', yili.ok && yili.kind === 'station');
  if (yili.ok && yili.kind === 'station') {
    checkEqual(
      '呼和浩特单方向首末班',
      yili.station.timetable?.directions.map((direction) => [
        direction.destination,
        direction.first,
        direction.last,
      ]),
      [['白塔', '06:00', '22:09']],
    );
    check(
      '呼和浩特官网分站点查询入口',
      (yili.station.officialQueryUrl ?? '').includes('hhhtmetro.com/site/site_sel_index') &&
        (yili.station.officialQueryUrl ?? '').includes(encodeURIComponent('伊利健康谷')),
      yili.station.officialQueryUrl,
    );
  }
  const xinhua = queryMetroStation(hohhotTimetable, '新华广场');
  if (xinhua.ok && xinhua.kind === 'station') {
    checkEqual(
      '呼和浩特双向 directions',
      (xinhua.station.timetable?.directions ?? []).map((direction) => direction.destination).sort(),
      ['伊利健康谷', '白塔'].sort(),
    );
  } else {
    check('呼和浩特新华广场站命中', false);
  }
  const hohhotLine1 = queryMetroLine(hohhotTimetable, '1号线');
  check(
    '呼和浩特 1 号线线路首末班可用',
    hohhotLine1.ok && hohhotLine1.kind === 'line' && hohhotLine1.line.timetableAvailable,
  );
  if (hohhotLine1.ok && hohhotLine1.kind === 'line') {
    checkEqual(
      '呼和浩特线路两端首末班',
      hohhotLine1.line.timetable?.directions.map((direction) => [
        direction.direction,
        direction.destination,
        direction.first,
      ]),
      [
        ['up', '白塔', '06:00'],
        ['down', '伊利健康谷', '06:00'],
      ],
    );
  }

  // 4) 沈阳「只有 data_timetable.js、没有 stacard」的降级：如实无逐站数据 + 官网查询入口；不编造。
  check('沈阳（缺 stacard）没有逐站首末班', shenyangWithTimetable.timetable.available === false);
  checkEqual('沈阳（缺 stacard）首末班格式', shenyangWithTimetable.timetable.format, 'shenyang');
  const shenyangStation = queryMetroStation(shenyangWithTimetable, '重工街');
  check('沈阳重工街站命中', shenyangStation.ok && shenyangStation.kind === 'station');
  if (shenyangStation.ok && shenyangStation.kind === 'station') {
    check(
      '沈阳（缺 stacard）车站 timetableAvailable=false',
      shenyangStation.station.timetableAvailable === false,
    );
    check(
      '沈阳（缺 stacard）车站不返回空 timetable 对象',
      shenyangStation.station.timetable === undefined,
    );
    check(
      '沈阳（缺 stacard）车站给稳定说明',
      (shenyangStation.station.timetableNote ?? '').includes('未取到逐站首末班'),
      shenyangStation.station.timetableNote,
    );
    check(
      '沈阳车站官网查询入口按官网编号规则生成',
      (shenyangStation.station.officialQueryUrl ?? '').includes('stationId=0123') &&
        (shenyangStation.station.officialQueryUrl ?? '').includes('lineId=01'),
      shenyangStation.station.officialQueryUrl,
    );
  }
  const shenyangLine1 = queryMetroLine(shenyangWithTimetable, '1号线');
  if (shenyangLine1.ok && shenyangLine1.kind === 'line') {
    check(
      '沈阳（缺 stacard）线路 timetableAvailable=false',
      shenyangLine1.line.timetableAvailable === false,
    );
    check(
      '沈阳（缺 stacard）线路不返回空 timetable 对象',
      shenyangLine1.line.timetable === undefined,
    );
    check(
      '沈阳（缺 stacard）线路给稳定说明',
      (shenyangLine1.line.timetableNote ?? '').includes('未取到逐站首末班'),
      shenyangLine1.line.timetableNote,
    );
  } else {
    check('沈阳 1 号线命中', false);
  }
  // 没有 data_timetable.js 的城市：稳定说明为「该城市暂未收录首末班数据。」
  checkEqual(
    '无首末班文件城市的稳定说明',
    shenyang.timetable.unavailableNote,
    METRO_TIMETABLE_UNAVAILABLE_NOTE,
  );
  const noDataStation = queryMetroStation(shenyang, '青年大街');
  if (noDataStation.ok && noDataStation.kind === 'station') {
    check(
      '无首末班文件车站 timetableNote=稳定说明',
      noDataStation.station.timetableNote === METRO_TIMETABLE_UNAVAILABLE_NOTE,
    );
    check('无首末班文件车站不返回 timetable 对象', noDataStation.station.timetable === undefined);
  }
  // 哈尔滨：空骨架 → 如实无数据，不编造。
  check('哈尔滨空骨架不产生首末班', harbinTimetable.timetable.available === false);
  checkEqual('哈尔滨格式 empty', harbinTimetable.timetable.format, 'empty');
  const harbinStation = queryMetroStation(harbinTimetable, '江北大学城');
  if (harbinStation.ok && harbinStation.kind === 'station') {
    check(
      '哈尔滨车站 timetableAvailable=false',
      harbinStation.station.timetableAvailable === false,
    );
    check(
      '哈尔滨车站说明为暂未收录',
      (harbinStation.station.timetableNote ?? '').includes('暂未收录'),
      harbinStation.station.timetableNote,
    );
    check('哈尔滨不编造时刻（timetable 不存在）', harbinStation.station.timetable === undefined);
  } else {
    check('哈尔滨江北大学城站命中', false);
  }
  const harbinLine1 = queryMetroLine(harbinTimetable, '1号线');
  if (harbinLine1.ok && harbinLine1.kind === 'line') {
    check('哈尔滨线路 timetableAvailable=false', harbinLine1.line.timetableAvailable === false);
  } else {
    check('哈尔滨 1 号线命中', false);
  }
}

// ---------------------------------------------------------------------------
console.log('\n── 12. 沈阳车站卡片（stacard/data.js）逐站首末班 ────');
// ---------------------------------------------------------------------------
{
  // 0) 格式识别与北京时间季节口径（4–10 月夏季、其余冬季）。
  checkEqual(
    '识别沈阳 stacard 首末班格式',
    detectMetroTimetableFormat(shenyangStacardSource),
    'shenyang-stacard',
  );
  checkEqual(
    '7 月为夏季',
    resolveMetroTimetableSeason(new Date('2026-07-15T00:00:00+08:00')),
    'summer',
  );
  checkEqual(
    '1 月为冬季',
    resolveMetroTimetableSeason(new Date('2026-01-15T00:00:00+08:00')),
    'winter',
  );
  checkEqual(
    '北京时间 4 月 1 日 00:30 为夏季（UTC 仍是 3/31）',
    resolveMetroTimetableSeason(new Date('2026-03-31T16:30:00Z')),
    'summer',
  );
  checkEqual(
    '北京时间 11 月 1 日 00:30 为冬季（UTC 仍是 10/31）',
    resolveMetroTimetableSeason(new Date('2026-10-31T16:30:00Z')),
    'winter',
  );
  checkEqual(
    '10 月 31 日 23:59 仍为夏季',
    resolveMetroTimetableSeason(new Date('2026-10-31T23:59:00+08:00')),
    'summer',
  );

  // 1) 夏季数据集：逐站解析 + line-first/line-last + 显式站点终点 + 夏/冬字段。
  check(
    '沈阳 stacard 数据集 available=true（不再当无首末班）',
    shenyangStacardSummer.timetable.available === true,
  );
  checkEqual('沈阳 stacard 格式', shenyangStacardSummer.timetable.format, 'shenyang-stacard');
  check(
    '沈阳 stacard 来源与许可',
    (shenyangStacardSummer.timetable.source ?? '').includes('沈阳地铁官网车站卡片数据') &&
      (shenyangStacardSummer.timetable.source ?? '').includes('AGPL-3.0 / ODbL'),
    shenyangStacardSummer.timetable.source,
  );
  check(
    '沈阳 stacard note 说明夏季/冬季与季节口径',
    (shenyangStacardSummer.timetable.note ?? '').includes('夏季') &&
      (shenyangStacardSummer.timetable.note ?? '').includes('冬季') &&
      (shenyangStacardSummer.timetable.note ?? '').includes('4–10'),
    shenyangStacardSummer.timetable.note,
  );
  const sy0101 = queryMetroStation(shenyangStacardSummer, '十三号街');
  check('沈阳 stacard 十三号街站命中', sy0101.ok && sy0101.kind === 'station');
  if (sy0101.ok && sy0101.kind === 'station') {
    check('十三号街 timetableAvailable=true', sy0101.station.timetableAvailable === true);
    check('十三号街不再有「暂未收录」说明', sy0101.station.timetableNote === undefined);
    const direction = sy0101.station.timetable?.directions[0];
    checkEqual(
      'line-last → 线路末站名 双马 + 夏季默认值',
      [direction?.destination, direction?.first, direction?.last],
      ['双马', '05:30', '22:30'],
    );
    checkEqual(
      '末班保留夏季/冬季字段（首班相同则不拆）',
      [direction?.lastSummer, direction?.lastWinter, direction?.firstSummer],
      ['22:30', '22:20', undefined],
    );
    checkEqual('season 分列时 serviceLabel 标夏季/冬季', direction?.serviceLabel, '夏季/冬季');
  }
  const sy0102 = queryMetroStation(shenyangStacardSummer, '中央大街');
  if (sy0102.ok && sy0102.kind === 'station') {
    checkEqual(
      '同站同线多方向（中央大街：十三号街 / 双马）',
      (sy0102.station.timetable?.directions ?? []).map((item) => item.destination).sort(),
      ['十三号街', '双马'].sort(),
    );
  } else {
    check('沈阳 stacard 中央大街站命中', false);
  }
  const sy0117 = queryMetroStation(shenyangStacardSummer, '青年大街');
  check('沈阳 stacard 换乘站青年大街命中', sy0117.ok && sy0117.kind === 'station');
  if (sy0117.ok && sy0117.kind === 'station') {
    const lineNames = new Set(sy0117.station.timetable?.directions.map((item) => item.lineName));
    check('换乘站同时展示 1 号线与 2 号线首末班', lineNames.size === 2);
    const sy01Up = sy0117.station.timetable?.directions.find(
      (item) => item.lineName === '1号线' && item.destination === '十三号街',
    );
    checkEqual(
      '1 号线（青年大街→十三号街）夏季值',
      [sy01Up?.first, sy01Up?.last],
      ['06:09', '23:39'],
    );
    const sy02Up = sy0117.station.timetable?.directions.find(
      (item) => item.lineName === '2号线' && item.destination === '蒲田路',
    );
    checkEqual(
      '2 号线首班也分夏/冬季',
      [sy02Up?.first, sy02Up?.firstSummer, sy02Up?.firstWinter],
      ['05:59', '05:59', '05:50'],
    );
  }
  const sy0311 = queryMetroStation(shenyangStacardSummer, '千岛湖街');
  if (sy0311.ok && sy0311.kind === 'station') {
    const explicit = sy0311.station.timetable?.directions.find(
      (item) => item.destination === '甘官',
    );
    checkEqual(
      '显式站点 ID 终点（0310）解析成站名甘官',
      [explicit?.destination, explicit?.first, explicit?.last],
      ['甘官', '06:02', '23:02'],
    );
    const identicalSeason = sy0311.station.timetable?.directions.find(
      (item) => item.destination === '李达',
    );
    checkEqual(
      '夏/冬完全相同的方向只给 first/last',
      [identicalSeason?.first, identicalSeason?.last, identicalSeason?.lastSummer],
      ['06:10', '22:08', undefined],
    );
  } else {
    check('沈阳 stacard 千岛湖街站命中', false);
  }
  const syLine1 = queryMetroLine(shenyangStacardSummer, '1号线');
  check('沈阳 stacard 1 号线线路首末班可用', syLine1.ok && syLine1.kind === 'line');
  if (syLine1.ok && syLine1.kind === 'line') {
    check('1 号线 timetableAvailable=true', syLine1.line.timetableAvailable === true);
    const up = syLine1.line.timetable?.directions.find((item) => item.direction === 'up');
    const down = syLine1.line.timetable?.directions.find((item) => item.direction === 'down');
    checkEqual(
      '1 号线上行（首站→双马）',
      [up?.destination, up?.first, up?.last],
      ['双马', '05:30', '22:30'],
    );
    checkEqual(
      '1 号线下行（末站→十三号街）',
      [down?.destination, down?.first, down?.last],
      ['十三号街', '05:30', '23:00'],
    );
    const sy0101Direction =
      sy0101.ok && sy0101.kind === 'station' ? sy0101.station.timetable?.directions[0] : undefined;
    check(
      '线路首末班与端点车站一致（十三号街）',
      up?.first === sy0101Direction?.first && up?.last === sy0101Direction?.last,
    );
  }
  const syLine10 = queryMetroLine(shenyangStacardSummer, '10号线');
  if (syLine10.ok && syLine10.kind === 'line') {
    check('10 号线端点未收录时线路首末班如实不可用', syLine10.line.timetableAvailable === false);
    check(
      '10 号线不可用说明可读',
      (syLine10.line.timetableNote ?? '').includes('未收录本线首末班'),
      syLine10.line.timetableNote,
    );
  } else {
    check('沈阳 stacard 10 号线命中', false);
  }
  const tramStation = queryMetroStation(shenyangStacardSummer, '李石寨');
  if (tramStation.ok && tramStation.kind === 'station') {
    check(
      '有轨 HNT5 未收录 stacard 时如实无数据',
      tramStation.station.timetableAvailable === false,
    );
    check(
      '有轨 HNT5 车站说明为未收录',
      tramStation.station.timetableNote === 'OpenMap 未收录本站首末班数据。',
      tramStation.station.timetableNote,
    );
  } else {
    check('沈阳 stacard 李石寨站命中', false);
  }
  // 生产环境同时有 data_timetable.js（官网入口）+ stacard：官网查询入口保留。
  checkEqual(
    '同时有 timetable + stacard 时格式为 shenyang-stacard',
    shenyangStacardWithOfficial.timetable.format,
    'shenyang-stacard',
  );
  const syOfficial = queryMetroStation(shenyangStacardWithOfficial, '中央大街');
  if (syOfficial.ok && syOfficial.kind === 'station') {
    check(
      'stacard 数据下仍保留官网站点查询入口',
      (syOfficial.station.officialQueryUrl ?? '').includes('stationId=0123'),
      syOfficial.station.officialQueryUrl,
    );
    check('stacard 数据下车站首末班可用', syOfficial.station.timetableAvailable === true);
  } else {
    check('沈阳 stacard+官网入口 中央大街站命中', false);
  }

  // 2) 冬季数据集：同一份数据按注入时刻切到冬季时刻。
  const winter0101 = queryMetroStation(shenyangStacardWinter, '十三号街');
  if (winter0101.ok && winter0101.kind === 'station') {
    const direction = winter0101.station.timetable?.directions[0];
    checkEqual(
      '冬季默认取 winter（首/末班 + 夏/冬季字段）',
      [direction?.first, direction?.last, direction?.lastSummer, direction?.lastWinter],
      ['05:30', '22:20', '22:30', '22:20'],
    );
  } else {
    check('沈阳 stacard 冬季十三号街站命中', false);
  }
  const winter0117 = queryMetroStation(shenyangStacardWinter, '青年大街');
  if (winter0117.ok && winter0117.kind === 'station') {
    const sy01Up = winter0117.station.timetable?.directions.find(
      (item) => item.lineName === '1号线' && item.destination === '十三号街',
    );
    const sy02Up = winter0117.station.timetable?.directions.find(
      (item) => item.lineName === '2号线' && item.destination === '蒲田路',
    );
    checkEqual('冬季 1 号线末班为冬季值', [sy01Up?.last, sy01Up?.lastWinter], ['22:59', '22:59']);
    checkEqual('冬季 2 号线首班为冬季值', [sy02Up?.first, sy02Up?.firstWinter], ['05:50', '05:50']);
  } else {
    check('沈阳 stacard 冬季青年大街站命中', false);
  }

  // 3) 边界：北京时间进入 4 月/11 月的瞬间切换。
  const boundarySummer = queryMetroStation(shenyangStacardBoundarySummer, '十三号街');
  const boundaryWinter = queryMetroStation(shenyangStacardBoundaryWinter, '十三号街');
  checkEqual(
    '北京时间 4/1 00:30 按夏季（末班 22:30）',
    boundarySummer.ok && boundarySummer.kind === 'station'
      ? boundarySummer.station.timetable?.directions[0]?.last
      : undefined,
    '22:30',
  );
  checkEqual(
    '北京时间 11/1 00:30 按冬季（末班 22:20）',
    boundaryWinter.ok && boundaryWinter.kind === 'station'
      ? boundaryWinter.station.timetable?.directions[0]?.last
      : undefined,
    '22:20',
  );

  // 4) 问一问工具 summary 展示夏/冬季标签与来源。
  const stacardStationResponse = queryMetroStation(shenyangStacardSummer, '十三号街');
  const stacardLineResponse = queryMetroLine(shenyangStacardSummer, '1号线');
  if (stacardStationResponse.ok && stacardStationResponse.kind === 'station') {
    const summary = metroToolFormattingForTests.formatStationSummary(stacardStationResponse);
    check(
      '车站 summary 含沈阳 stacard 来源与夏/冬季标签',
      summary.includes('沈阳地铁官网车站卡片数据') &&
        summary.includes('夏季末') &&
        summary.includes('冬季末'),
      summary,
    );
  }
  if (stacardLineResponse.ok && stacardLineResponse.kind === 'line') {
    const summary = metroToolFormattingForTests.formatLineSummary(stacardLineResponse);
    check(
      '线路 summary 含首末班夏/冬季与来源',
      summary.includes('首末班') && summary.includes('夏季') && summary.includes('05:30'),
      summary,
    );
  }
}

// ---------------------------------------------------------------------------
console.log('\n── 13. 跨城搜索（不带 city）────────────────────────');
// ---------------------------------------------------------------------------
{
  clearMetroCrossCityIndexCache();
  crossCityLoadedCityIds = [];

  // 0) 城市范围：跳过 offline / 规划线网；demo/updating 保留并标注。
  check(
    '跨城搜索跳过 offline 城市',
    isMetroCrossCitySearchableCity({
      id: 'omega',
      name: '欧城',
      status: 'offline',
      available: true,
    }) === false,
  );
  check(
    '跨城搜索跳过 _plan 规划城市',
    isMetroCrossCitySearchableCity({
      id: 'beijing_plan',
      name: '北京规划',
      status: 'active',
      available: true,
    }) === false,
  );
  check(
    '跨城搜索保留 demo 城市（带 status）',
    isMetroCrossCitySearchableCity({
      id: 'beta',
      name: '乙城',
      status: 'demo',
      available: true,
    }) === true,
  );
  check(
    '跨城搜索保留 updating 城市',
    isMetroCrossCitySearchableCity({
      id: 'gamma',
      name: '丙城',
      status: 'updating',
      available: true,
    }) === true,
  );
  check(
    '跨城搜索跳过 available=false 城市',
    isMetroCrossCitySearchableCity({ id: 'x', name: 'X', available: false }) === false,
  );

  const crossDeps: MetroQueryDependencies = {
    listCities: async () => crossCityCities,
    loadDataset: crossCityLoader,
  };

  // 1) 无 city + station= → 跨城搜索；同城同名站合并、跨城同名返回多条。
  const exactResult = await runMetroQuery(
    { station: '人民广场' },
    { deps: crossDeps, crossCity: { cacheKey: 'test-cross-exact', deadlineMs: 5000 } },
  );
  check('无 city + station= → 跨城搜索', exactResult.ok && exactResult.kind === 'cross-city');
  if (exactResult.ok && exactResult.kind === 'cross-city') {
    checkEqual('跨城同名站候选数（含前缀/包含）', exactResult.total, 5);
    checkEqual(
      '跨城候选按匹配度/城市状态排序',
      exactResult.candidates.map((candidate) => candidate.city.id),
      ['alpha', 'gamma', 'beta', 'alpha', 'gamma'],
    );
    checkEqual(
      '跨城候选 match 排序 exact > prefix > contains',
      exactResult.candidates.map((candidate) => candidate.match),
      ['exact', 'exact', 'exact', 'prefix', 'contains'],
    );
    checkEqual('跨城扫描城市数（跳过 offline/规划）', exactResult.scannedCityCount, 3);
    check('跨城结果 non-partial', exactResult.partial === false);
    check(
      'offline/规划城市没有被加载',
      !crossCityLoadedCityIds.includes('omega') && !crossCityLoadedCityIds.includes('beijing_plan'),
      crossCityLoadedCityIds,
    );
    checkEqual(
      'demo 城市候选带 status=demo',
      exactResult.candidates.find((candidate) => candidate.city.id === 'beta')?.city.status,
      'demo',
    );
    checkEqual(
      'updating 城市候选带 status=updating',
      exactResult.candidates.find((candidate) => candidate.city.id === 'gamma')?.city.status,
      'updating',
    );
    const alphaCandidate = exactResult.candidates.find(
      (candidate) => candidate.city.id === 'alpha' && candidate.name === '人民广场',
    );
    checkEqual('同城同名站合并为一条 candidate', alphaCandidate?.id, 'A1');
    checkEqual(
      '同城同名站 lines 合并两条线路',
      (alphaCandidate?.lines ?? []).map((line) => line.name).sort(),
      ['1号线', '2号线'].sort(),
    );
    check(
      '合并候选项保留线路颜色',
      alphaCandidate?.lines?.every((line) => typeof line.color === 'string') === true,
    );
    check('合并候选项 opened=true', alphaCandidate?.opened === true);
    checkEqual('跨城候选保留英文名', alphaCandidate?.enName, 'RENMIN GUANGCHANG');
    check(
      '前缀候选（人民广场北）单独成条',
      exactResult.candidates.some(
        (candidate) => candidate.name === '人民广场北' && candidate.match === 'prefix',
      ),
    );
    check(
      '包含候选（新人民广场）stage=contains',
      exactResult.candidates.some(
        (candidate) => candidate.name === '新人民广场' && candidate.match === 'contains',
      ),
    );
    check('响应带 source 与 disclaimer', typeof exactResult.source.license === 'string');
  }

  // 2) 前缀/包含排序：完全匹配 > 前缀 > 包含。
  const prefixResult = await searchMetroAcrossCities({
    query: '人民',
    cities: crossCityCities,
    loadDataset: crossCityLoader,
    cacheKey: 'test-cross-prefix',
  });
  checkEqual('跨城「人民」候选数（前缀 5 + 包含 1）', prefixResult.total, 6);
  checkEqual(
    '跨城排序 prefix > contains',
    prefixResult.candidates.map((candidate) => candidate.match),
    ['prefix', 'prefix', 'prefix', 'prefix', 'prefix', 'contains'],
  );
  check(
    '包含候选「新人民广场」排最后',
    prefixResult.candidates.at(-1)?.name === '新人民广场',
    prefixResult.candidates.at(-1),
  );
  const containsResult = await searchMetroAcrossCities({
    query: '民广',
    cities: crossCityCities,
    loadDataset: crossCityLoader,
    cacheKey: 'test-cross-contains',
  });
  checkEqual('跨城包含匹配候选数', containsResult.total, 5);
  check(
    '包含匹配全部 match=contains',
    containsResult.candidates.every((candidate) => candidate.match === 'contains'),
  );

  // 3) 线路跨城冲突 + 线路名归一化；station= 限定只查车站。
  const lineResult = await runMetroQuery(
    { line: '一号线' },
    { deps: crossDeps, crossCity: { cacheKey: 'test-cross-line', deadlineMs: 5000 } },
  );
  check('无 city + line= → 跨城线路搜索', lineResult.ok && lineResult.kind === 'cross-city');
  if (lineResult.ok && lineResult.kind === 'cross-city') {
    checkEqual('跨城同名线路候选数（甲/乙）', lineResult.total, 2);
    check(
      '跨城线路候选 type=line',
      lineResult.candidates.every((candidate) => candidate.type === 'line'),
    );
    checkEqual(
      '线路归一化 一号线 → 1号线',
      lineResult.candidates.map((candidate) => candidate.name),
      ['1号线', '1号线'],
    );
    check(
      '线路候选带颜色',
      lineResult.candidates.every((candidate) => typeof candidate.color === 'string'),
    );
    checkEqual(
      '线路候选城市',
      lineResult.candidates.map((candidate) => candidate.city.id),
      ['alpha', 'beta'],
    );
  }
  const lineQResult = await searchMetroAcrossCities({
    query: '地铁1号线',
    cities: crossCityCities,
    loadDataset: crossCityLoader,
    cacheKey: 'test-cross-line-q',
  });
  checkEqual('地铁1号线 归一化匹配线路', lineQResult.total, 2);
  const stationOnlyResult = await runMetroQuery(
    { station: '1号线' },
    { deps: crossDeps, crossCity: { cacheKey: 'test-cross-station-only', deadlineMs: 5000 } },
  );
  if (stationOnlyResult.ok && stationOnlyResult.kind === 'cross-city') {
    checkEqual('station= 只查车站，不返回线路候选', stationOnlyResult.total, 0);
  } else {
    check('station= 限定返回 cross-city', false);
  }
  const mixedResult = await runMetroQuery(
    { q: '人民广场' },
    { deps: crossDeps, crossCity: { cacheKey: 'test-cross-mixed', deadlineMs: 5000 } },
  );
  if (mixedResult.ok && mixedResult.kind === 'cross-city') {
    checkEqual('q= 同城合并后候选数', mixedResult.total, 5);
    check(
      'q= 候选全部为车站（无同名线路）',
      mixedResult.candidates.every((candidate) => candidate.type === 'station'),
    );
  } else {
    check('q= 返回 cross-city', false);
  }

  // 4) 合法空结果：ok:true + total:0。
  const emptyResult = await searchMetroAcrossCities({
    query: '不存在',
    cities: crossCityCities,
    loadDataset: crossCityLoader,
    cacheKey: 'test-cross-empty',
  });
  check(
    '跨城合法空结果 ok:true,total:0',
    emptyResult.ok === true &&
      emptyResult.total === 0 &&
      emptyResult.candidates.length === 0 &&
      emptyResult.partial === false,
  );

  // 5) partial：慢城市超过 deadline（注入 30ms）时返回已完成部分。
  const slowCities: MetroCitySummary[] = [
    { id: 'alpha', name: '甲城', status: 'active', available: true },
    ...Array.from({ length: 5 }, (_, index) => ({
      id: `slow${index}`,
      name: `慢城${index}`,
      status: 'active' as const,
      available: true,
    })),
  ];
  const slowLoader = async (cityId: string): Promise<MetroCityDataset> => {
    if (cityId === 'alpha') return crossCityAlpha;
    await new Promise((resolve) => setTimeout(resolve, 200));
    return crossCityBeta;
  };
  const partialResult = await searchMetroAcrossCities({
    query: '人民广场',
    cities: slowCities,
    loadDataset: slowLoader,
    concurrency: 1,
    deadlineMs: 30,
    cacheKey: 'test-cross-deadline',
  });
  check('跨城慢城市超 deadline 标 partial', partialResult.partial === true);
  checkEqual('partial 时 scannedCityCount 只算已完成城市', partialResult.scannedCityCount, 1);
  checkEqual('partial 时 pendingCityCount', partialResult.pendingCityCount, 5);
  check(
    'partial 时仍返回已完成城市候选',
    partialResult.candidates.some((candidate) => candidate.city.id === 'alpha'),
  );
  checkEqual('partial 结果 total 只含已完成候选', partialResult.total, 2);

  // 6) 并发上限（注入 2）。
  let activeLoads = 0;
  let maxActiveLoads = 0;
  const concurrencyCities: MetroCitySummary[] = Array.from({ length: 6 }, (_, index) => ({
    id: `conc${index}`,
    name: `并发城${index}`,
    status: 'active' as const,
    available: true,
  }));
  const concurrencyLoader = async (): Promise<MetroCityDataset> => {
    activeLoads += 1;
    maxActiveLoads = Math.max(maxActiveLoads, activeLoads);
    await new Promise((resolve) => setTimeout(resolve, 20));
    activeLoads -= 1;
    return crossCityAlpha;
  };
  const concurrencyResult = await searchMetroAcrossCities({
    query: '人民广场',
    cities: concurrencyCities,
    loadDataset: concurrencyLoader,
    concurrency: 2,
    deadlineMs: 5000,
    cacheKey: 'test-cross-concurrency',
  });
  check('跨城并发上限生效（≤2）', maxActiveLoads <= 2, maxActiveLoads);
  checkEqual('跨城并发加载全部完成', concurrencyResult.scannedCityCount, 6);
  check('并发加载不 partial', concurrencyResult.partial === false);

  // 7) 10 分钟缓存 + TTL + clear。
  clearMetroCrossCityIndexCache();
  let cachedLoads = 0;
  const cacheCities: MetroCitySummary[] = [
    { id: 'alpha', name: '甲城', status: 'active', available: true },
  ];
  const cacheLoader = async (): Promise<MetroCityDataset> => {
    cachedLoads += 1;
    return crossCityAlpha;
  };
  await searchMetroAcrossCities({
    query: '人民广场',
    cities: cacheCities,
    loadDataset: cacheLoader,
    cacheKey: 'test-cross-cache',
  });
  await searchMetroAcrossCities({
    query: '人民广场',
    cities: cacheCities,
    loadDataset: cacheLoader,
    cacheKey: 'test-cross-cache',
  });
  checkEqual('跨城索引 10 分钟内复用缓存', cachedLoads, 1);
  clearMetroCrossCityIndexCache();
  await searchMetroAcrossCities({
    query: '人民广场',
    cities: cacheCities,
    loadDataset: cacheLoader,
    cacheKey: 'test-cross-cache',
  });
  checkEqual('clearMetroCrossCityIndexCache 后重新加载', cachedLoads, 2);
  let fakeNow = 1_000_000;
  let ttlLoads = 0;
  const ttlLoader = async (): Promise<MetroCityDataset> => {
    ttlLoads += 1;
    return crossCityAlpha;
  };
  const ttlOptions = {
    cities: cacheCities,
    loadDataset: ttlLoader,
    cacheKey: 'test-cross-ttl',
    now: () => fakeNow,
  };
  await searchMetroAcrossCities({ query: '人民广场', ...ttlOptions });
  await searchMetroAcrossCities({ query: '人民广场', ...ttlOptions });
  checkEqual('跨城索引 TTL 内复用', ttlLoads, 1);
  fakeNow += 11 * 60 * 1000;
  await searchMetroAcrossCities({ query: '人民广场', ...ttlOptions });
  checkEqual('超过 10 分钟 TTL 后重建索引', ttlLoads, 2);

  // 8) 候选上限 20（total 保留全量）。
  clearMetroCrossCityIndexCache();
  const manyCities: MetroCitySummary[] = [];
  const manyDatasets = new Map<string, MetroCityDataset>();
  for (let index = 0; index < 25; index += 1) {
    const id = `many${index}`;
    manyCities.push({ id, name: `多城${index}`, status: 'active', available: true });
    manyDatasets.set(
      id,
      buildDataset({
        city: { id, name: `多城${index}`, status: 'active' },
        files: {
          stations: `
const stationsData = {
  "S1": { type: "dot", x: 0, y: 0, cn: "人民广场", en: "RENMIN GUANGCHANG" },
  "S2": { type: "dot", x: 1, y: 0, cn: "广场东", en: "GUANGCHANG EAST" },
};
`,
          lines: `
const linesData = [
  { id: "L1", name: "1号线", color: "#123456", company: "多城地铁", stationIds: ["S1", "S2"] },
];
`,
        },
      }),
    );
  }
  const manyResult = await searchMetroAcrossCities({
    query: '人民广场',
    cities: manyCities,
    loadDataset: async (cityId) => manyDatasets.get(cityId)!,
    cacheKey: 'test-cross-limit',
  });
  checkEqual('跨城候选 total 为全量', manyResult.total, 25);
  checkEqual('跨城候选默认完整返回 25 条', manyResult.candidates.length, 25);
  const limitedResult = await searchMetroAcrossCities({
    query: '人民广场',
    cities: manyCities,
    loadDataset: async (cityId) => manyDatasets.get(cityId)!,
    cacheKey: 'test-cross-limit',
    limit: 7,
  });
  checkEqual(
    '显式 limit 只限制返回数，total 保持全量',
    [limitedResult.candidates.length, limitedResult.total],
    [7, 25],
  );
  checkEqual('跨城扫描 25 城', manyResult.scannedCityCount, 25);

  // 9) 轻量索引：只从 data_stations/data_lines 两文件构建（不依赖 bundle/全量 dataset）。
  const lightweightIndex = buildMetroCrossCityCityIndexFromSources({
    city: { id: 'lite', name: '轻量城', status: 'active', available: true },
    stationsSource: `
const stationsData = {
  "S1": { type: "dot", x: 0, y: 0, cn: "人民广场", en: "RENMIN GUANGCHANG" },
  "S2": { type: "dot", x: 1, y: 0, cn: "广场东", en: "GUANGCHANG EAST" },
  "N1": { type: "no", x: 2, y: 0, cn: "未开站", en: "UNOPENED" },
  "F1": { type: "dot", x: 3, y: 0, cn: "跨城站", en: "FOREIGN" },
  "D1": { type: "rdot", x: 4, y: 0, cn: "装饰站", en: "DECORATION" },
};
`,
    linesSource: `
const linesData = [
  { id: "L1", name: "1号线", color: "#CF3517", hasbranch: true,
    wayNames: { way1: "人民广场—未开站", way2: "人民广场—广场东" },
    "stationIds-way1": ["S1", "N1"], "stationIds-way2": ["S1", "S2"] },
  { id: "Rwy", name: "中国铁路", color: "#BDCBD2", isPointOnly: true, stationIds: ["D1"] },
  { id: "FOR", name: "跨城线", color: "#123456", foreign: "other", stationIds: ["F1"] },
];
`,
  });
  checkEqual('轻量索引城市信息', lightweightIndex.city.id, 'lite');
  checkEqual('轻量索引线路数（过滤装饰线/跨城线）', lightweightIndex.lines.length, 1);
  checkEqual('轻量索引线路含 way 交路站序', lightweightIndex.lines[0]?.id, 'L1');
  checkEqual('轻量索引线路首站', lightweightIndex.lines[0]?.firstStation, '人民广场');
  checkEqual(
    '轻量索引线路末站（way 合并站序末站）',
    lightweightIndex.lines[0]?.lastStation,
    '广场东',
  );
  checkEqual('轻量索引线路颜色', lightweightIndex.lines[0]?.color, '#CF3517');
  check('轻量索引线路 opened 近似', lightweightIndex.lines[0]?.opened === true);
  checkEqual('轻量索引车站数（只含线路引用站）', lightweightIndex.stations.length, 3);
  check(
    '轻量索引站名中英文与所属线路',
    lightweightIndex.stations.find((station) => station.id === 'S1')?.enName ===
      'RENMIN GUANGCHANG' &&
      lightweightIndex.stations
        .find((station) => station.id === 'S1')
        ?.lines.some((line) => line.name === '1号线') === true,
  );
  check(
    '轻量索引 opened 近似（type=no → false）',
    lightweightIndex.stations.find((station) => station.id === 'N1')?.opened === false,
  );
  check(
    '轻量索引过滤装饰线/跨城线的独有站',
    !lightweightIndex.stations.some((station) => ['D1', 'F1'].includes(station.id)),
  );
  // 依赖选择：只提供 loadCityIndex 时不得回退调用 loadDataset（轻量路径）。
  clearMetroCrossCityIndexCache();
  let datasetCalls = 0;
  const lightweightDeps: MetroQueryDependencies = {
    listCities: async () => [{ id: 'alpha', name: '甲城', status: 'active', available: true }],
    loadDataset: async () => {
      datasetCalls += 1;
      throw new Error('不应调用全量 dataset');
    },
    loadCityIndex: async (city) =>
      buildMetroCrossCityCityIndexFromSources({
        city,
        stationsSource: crossCityAlphaFixture.files.stations,
        linesSource: crossCityAlphaFixture.files.lines,
      }),
  };
  const lightweightResult = await runMetroQuery(
    { q: '人民广场' },
    { deps: lightweightDeps, crossCity: { cacheKey: 'test-cross-lightweight', deadlineMs: 5000 } },
  );
  check(
    '跨城搜索走轻量 loadCityIndex（不调用 loadDataset）',
    lightweightResult.ok && lightweightResult.kind === 'cross-city' && datasetCalls === 0,
    datasetCalls,
  );
  checkEqual(
    '轻量 loader 跨城结果候选数',
    lightweightResult.ok && lightweightResult.kind === 'cross-city'
      ? lightweightResult.total
      : undefined,
    2,
  );

  // 10) 40 城冷启动：注入 fake 轻量 loader，默认并发 10，应在 5 秒内扫完（不 partial）。
  clearMetroCrossCityIndexCache();
  const coldCities: MetroCitySummary[] = Array.from({ length: 40 }, (_, index) => ({
    id: `cold${index}`,
    name: `冷城${index}`,
    status: 'active' as const,
    available: true,
  }));
  const coldIndex = buildMetroCrossCityCityIndexFromSources({
    city: { id: 'cold', name: '冷城', status: 'active', available: true },
    stationsSource: `
const stationsData = {
  "C1": { type: "dot", x: 0, y: 0, cn: "人民广场", en: "RENMIN GUANGCHANG" },
  "C2": { type: "dot", x: 1, y: 0, cn: "广场东", en: "GUANGCHANG EAST" },
};
`,
    linesSource: `
const linesData = [
  { id: "CL1", name: "1号线", color: "#CF3517", stationIds: ["C1", "C2"] },
];
`,
  });
  let coldConcurrent = 0;
  let coldMaxConcurrent = 0;
  const coldStartAt = Date.now();
  const coldResult = await searchMetroAcrossCities({
    query: '人民广场',
    cities: coldCities,
    loadCityIndex: async (city) => {
      coldConcurrent += 1;
      coldMaxConcurrent = Math.max(coldMaxConcurrent, coldConcurrent);
      await new Promise((resolve) => setTimeout(resolve, 30));
      coldConcurrent -= 1;
      return { ...coldIndex, city: { id: city.id, name: city.name, status: city.status! } };
    },
    concurrency: 10,
    deadlineMs: 8000,
    cacheKey: 'test-cross-cold-40',
  });
  const coldElapsedMs = Date.now() - coldStartAt;
  checkEqual('40 城冷启动全部扫描', coldResult.scannedCityCount, 40);
  check('40 城冷启动不 partial', coldResult.partial === false);
  check('40 城冷启动 ≤5 秒', coldElapsedMs <= 5000, `${coldElapsedMs}ms`);
  check('40 城冷启动并发 ≤10', coldMaxConcurrent <= 10, coldMaxConcurrent);
  checkEqual('40 城同名站候选 total', coldResult.total, 40);
  checkEqual('40 城候选完整返回', coldResult.candidates.length, 40);

  // 11) 单城超时快速跳过（慢城市不拖住整批）。
  clearMetroCrossCityIndexCache();
  const timeoutCities: MetroCitySummary[] = [
    { id: 'slow0', name: '慢城0', status: 'active', available: true },
    ...Array.from({ length: 5 }, (_, index) => ({
      id: `fast${index}`,
      name: `快城${index}`,
      status: 'active' as const,
      available: true,
    })),
  ];
  const timeoutStartAt = Date.now();
  const timeoutResult = await searchMetroAcrossCities({
    query: '人民广场',
    cities: timeoutCities,
    loadCityIndex: async (city) => {
      if (city.id === 'slow0') await new Promise((resolve) => setTimeout(resolve, 300));
      return { ...coldIndex, city: { id: city.id, name: city.name, status: city.status! } };
    },
    concurrency: 6,
    cityTimeoutMs: 30,
    deadlineMs: 5000,
    cacheKey: 'test-cross-city-timeout',
  });
  const timeoutElapsedMs = Date.now() - timeoutStartAt;
  check('单城超时快速跳过（partial=true）', timeoutResult.partial === true);
  checkEqual('超时城市计入 pendingCityCount', timeoutResult.pendingCityCount, 1);
  checkEqual('其余城市仍完成扫描', timeoutResult.scannedCityCount, 5);
  check('单城超时不影响整体耗时（<500ms）', timeoutElapsedMs < 500, `${timeoutElapsedMs}ms`);

  // 12) 首次 partial 后后台补齐：等待后台任务后第二次搜索应完整。
  clearMetroCrossCityIndexCache();
  const backgroundCities: MetroCitySummary[] = Array.from({ length: 8 }, (_, index) => ({
    id: `bg${index}`,
    name: `后补城${index}`,
    status: 'active' as const,
    available: true,
  }));
  let backgroundLoads = 0;
  const backgroundLoader = async (city: MetroCitySummary) => {
    backgroundLoads += 1;
    await new Promise((resolve) => setTimeout(resolve, 25));
    return { ...coldIndex, city: { id: city.id, name: city.name, status: city.status! } };
  };
  const backgroundDeps: MetroQueryDependencies = {
    listCities: async () => backgroundCities,
    loadDataset: async () => {
      throw new Error('后台补齐不应使用全量 dataset');
    },
    loadCityIndex: backgroundLoader,
  };
  const firstPartial = await runMetroQuery(
    { q: '人民广场' },
    {
      deps: backgroundDeps,
      crossCity: {
        cacheKey: 'test-cross-background',
        concurrency: 1,
        deadlineMs: 12,
        cityTimeoutMs: 12,
        backgroundFill: true,
      },
    },
  );
  check(
    '首次请求 deadline 很小 → partial',
    firstPartial.ok && firstPartial.kind === 'cross-city' && firstPartial.partial === true,
  );
  check(
    '首次 partial 时 pendingCityCount=全部城市',
    firstPartial.ok && firstPartial.kind === 'cross-city' && firstPartial.pendingCityCount === 8,
    firstPartial.ok && firstPartial.kind === 'cross-city'
      ? firstPartial.pendingCityCount
      : undefined,
  );
  await waitForMetroCrossCityBackgroundFill('test-cross-background');
  const secondSearch = await runMetroQuery(
    { q: '人民广场' },
    {
      deps: backgroundDeps,
      crossCity: {
        cacheKey: 'test-cross-background',
        concurrency: 10,
        deadlineMs: 5000,
        backgroundFill: false,
      },
    },
  );
  check(
    '后台补齐后第二次搜索不 partial',
    secondSearch.ok && secondSearch.kind === 'cross-city' && secondSearch.partial === false,
  );
  checkEqual(
    '后台补齐后扫描城市数',
    secondSearch.ok && secondSearch.kind === 'cross-city'
      ? secondSearch.scannedCityCount
      : undefined,
    8,
  );
  checkEqual(
    '后台补齐后候选数',
    secondSearch.ok && secondSearch.kind === 'cross-city' ? secondSearch.total : undefined,
    8,
  );
  check('后台补齐走轻量 loader（累计加载 ≥8）', backgroundLoads >= 8, backgroundLoads);
}

// ---------------------------------------------------------------------------
console.log('\n── 14. 文档同步（接口/许可/直通/首末班/跨城）──────');
// ---------------------------------------------------------------------------
{
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const docPath = path.join(repoRoot, 'docs', 'OPENMAP_DATA_SOURCE.md');
  check('docs/OPENMAP_DATA_SOURCE.md 存在', fs.existsSync(docPath));
  const doc = fs.existsSync(docPath) ? fs.readFileSync(docPath, 'utf8') : '';
  check('文档包含 /api/metro/query 接口', doc.includes('/api/metro/query'));
  check('文档包含许可标注', doc.includes('AGPL-3.0 / ODbL'));
  check('文档说明直通运行限制', doc.includes('直通') && doc.includes('车内报站'));
  check('文档说明交路（stationIds-wayN）问题', doc.includes('stationIds-way'));
  check('文档列明花桥跨城换乘', doc.includes('花桥') && doc.includes('换乘'));
  check(
    '文档写明部分城市已收录首末班（大连/长春/呼和浩特/沈阳）',
    doc.includes('首末班') &&
      doc.includes('大连') &&
      doc.includes('长春') &&
      doc.includes('呼和浩特') &&
      doc.includes('沈阳'),
  );
  check(
    '文档写明沈阳 stacard 逐站首末班（夏/冬季 + 来源许可）',
    doc.includes('stacard') &&
      doc.includes('firstSummer') &&
      doc.includes('firstWinter') &&
      doc.includes('夏季') &&
      doc.includes('沈阳地铁官网车站卡片'),
  );
  check('文档写明哈尔滨等城市暂未收录首末班', doc.includes('哈尔滨') && doc.includes('暂未收录'));
  check('文档说明 timetableAvailable 契约', doc.includes('timetableAvailable'));
  check('文档写明不含班次/票价', doc.includes('班次') && doc.includes('票价'));
  check(
    '文档补充跨城搜索（范围/并发/deadline/缓存/partial）',
    doc.includes('cross-city') &&
      doc.includes('scannedCityCount') &&
      doc.includes('partial') &&
      doc.includes(`并发上限 ${METRO_CROSS_CITY_CONCURRENCY}`) &&
      doc.includes('8 秒') &&
      doc.includes('10 分钟'),
  );
  // CI 只依赖仓库内的正式契约；本地 tmp 验收材料不作为提交或执行前提。
  const interfacePath = path.join(repoRoot, 'docs', 'OPENMAP_DATA_SOURCE.md');
  check('正式接口契约文档存在', fs.existsSync(interfacePath));
  const interfaceDoc = fs.existsSync(interfacePath) ? fs.readFileSync(interfacePath, 'utf8') : '';
  check(
    '契约文档包含首末班字段与 data_timetable 文件',
    interfaceDoc.includes('timetableAvailable') &&
      interfaceDoc.includes('data_timetable') &&
      interfaceDoc.includes('DALIAN_TIMETABLE_DATA') &&
      interfaceDoc.includes('ccLine'),
  );
  check(
    '契约文档更新大连/南京直通白名单',
    interfaceDoc.includes('大连') && interfaceDoc.includes('宁马线'),
  );
  check(
    '契约文档包含跨城搜索契约',
    interfaceDoc.includes('cross-city') &&
      interfaceDoc.includes('scannedCityCount') &&
      interfaceDoc.includes('pendingCityCount') &&
      interfaceDoc.includes('partial'),
  );
}

// ---------------------------------------------------------------------------
console.log(`\n结果：${passed} 通过，${failed} 失败（共 ${passed + failed} 项）`);
if (failed > 0) {
  process.exitCode = 1;
}
