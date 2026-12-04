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
 * 10. 文档同步：接口/许可/直通说明写在 docs/OPENMAP_DATA_SOURCE.md。
 *
 * 全程不联网：城市数据来自 `fixtures/openmap-city-fixtures.ts` + 本文件内联的精简交路样本。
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
import {
  changchunFixture,
  dalianFixture,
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

/**
 * 构造离线数据集：bundle（当前状态/出入口/来源）+ 原始 stations/lines 文本。
 * 与 `loadMetroCityDataset` 的组装方式一致，只是不联网。
 */
function buildDataset(fixture: OpenMapCityFixture): MetroCityDataset {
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

const shenyang = buildDataset(shenyangFixture);
const changchun = buildDataset(changchunFixture);
const dalian = buildDataset(dalianFixture);
const shanghaiWay = buildDataset(shanghaiWayFixture);
const inspection = buildDataset(inspectionFixture);
const beijing = buildDataset(beijingFixture);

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
  const ambiguousStation = queryMetroStation(inspection, '乙站');
  check('同名车站 → ambiguous', !ambiguousStation.ok && ambiguousStation.error === 'ambiguous');
  checkEqual(
    '同名车站候选数',
    !ambiguousStation.ok ? ambiguousStation.candidates?.length : undefined,
    2,
  );
  check(
    '候选带所属线路便于区分',
    !ambiguousStation.ok &&
      ambiguousStation.candidates?.every((candidate) => (candidate.lines?.length ?? 0) > 0) ===
        true,
    !ambiguousStation.ok ? ambiguousStation.candidates : undefined,
  );

  const search = searchMetro(inspection, '乙站');
  check('模糊搜索返回候选列表', search.ok && search.kind === 'search');
  if (search.ok && search.kind === 'search') {
    checkEqual('模糊搜索候选数', search.candidates.length, 2);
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
    '白名单至少覆盖 4 组已确认关系',
    OPENMAP_METRO_THROUGH_SERVICE_NOTES.length >= 4,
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
  const autoCity = await runMetroQuery({ station: '青年大街' }, { deps: singleCityDeps });
  check('只有一个城市时省略 city 自动使用', autoCity.ok && autoCity.kind === 'station');

  const missingCity = await runMetroQuery({ station: '青年大街' }, { deps });
  check(
    '多城市省略 city → invalid_request',
    !missingCity.ok && missingCity.error === 'invalid_request',
  );
  checkEqual('invalid_request HTTP 400', metroQueryHttpStatus(missingCity), 400);
  check('缺少城市时返回城市列表', !missingCity.ok && (missingCity.cities?.length ?? 0) === 3);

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
      `工具 ${tool.name} 说明标注来源与不含时刻表`,
      tool.description.includes('CGo OpenMap') && tool.description.includes('不含时刻表'),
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
console.log('\n── 11. 文档同步（接口/许可/直通限制）───────────────');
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
  check('文档写明不含时刻表/票价', doc.includes('时刻表') && doc.includes('票价'));
}

// ---------------------------------------------------------------------------
console.log(`\n结果：${passed} 通过，${failed} 失败（共 ${passed + failed} 项）`);
if (failed > 0) {
  process.exitCode = 1;
}
