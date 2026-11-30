/**
 * OpenMap 城市数据解析/排除口径的**离线精简 fixture**（不联网、不依赖 tmp/）。
 *
 * 来源：2026-11-29 从 CGo OpenMap 官方仓库抓取的真实城市数据快照
 * （`tmp/openmap-data/city__<city>__data_*.js`，本地侦察文件，已 gitignore）。
 * 这里按「字段形状完全真实、条目数量裁剪」的原则手工摘录，用于回归：
 * - 沈阳：出入口字段（name/lines/pos/desc/roads/bearing/landmarks/closed、无坐标口、多线共用口）+
 *   设施位置段（`地面-站厅 X出入口` 能推无障碍电梯、`站厅-站台` 不能）+ 装饰线路 Rwy +
 *   整线未开通 SYM06 + 有轨 HNT5（保留）；
 * - 长春：开通时刻表（已过点/未到点、stationIds 单站补开）+ 沿革终态（removed 永不复活、
 *   suspended 无后续 open、suspended 后 open）+ `CGO_OFFSTATION_PLATFORMS` 幽灵点 + 部分未开通线路；
 * - 大连：`data_exits.js` 没有 `lines` 字段、设施位置段没有出口编号（真实数据缺口）+ 4 号线部分未开通；
 * - 哈尔滨：**缺** data_facilities/data_opening/data_notopen/data_opening_history（真实缺口，不得报错）；
 * - 呼和浩特：`data_opening_history.js` 用了字符串拼接（安全字面量解析器不支持 → 降级为空沿革）。
 *
 * 需要调整断言时优先改这些 fixture，不要去读 tmp/ 下的 500 KB 原始数据。
 */

export interface OpenMapCityFixture {
  city: {
    id: string;
    name: string;
    status?: string;
    stationCount?: number;
    themeColor?: string;
  };
  files: {
    stations: string;
    lines: string;
    exits?: string;
    facilities?: string;
    openingSchedule?: string;
    notOpenLines?: string;
    openingHistory?: string;
  };
}

export const shenyangFixture: OpenMapCityFixture = {
  // 截取自 tmp/openmap-data/city__shenyang__data_{stations,lines,exits,facilities,opening,notopen,opening_history}.js
  city: {
    id: 'shenyang',
    name: '沈阳',
    status: 'active',
    stationCount: 224,
    themeColor: '#CF3517',
  },
  files: {
    stations: `
const stationsData = {
  "0101": { type: "dot", x: 410, y: 460, cn: "十三号街", en: "SHISANHAOJIE" },
  "0102": { type: "dot", x: 410, y: 520, cn: "重工街", en: "ZHONGGONGJIE" },
  "0103": { type: "tsf", x: 410, y: 580, cn: "青年大街", en: "QINGNIANDAJIE" },
  "0104": { type: "dot", x: 470, y: 640, cn: "李达", en: "LIDA" },
  "0105": { type: "dot", x: 530, y: 640, cn: "余良", en: "YULIANG" },
  "0601": { type: "no", x: 1140, y: 320, cn: "鸭绿江北街", en: "YALUJIANG BEIJIE" },
  "0602": { type: "no", x: 1140, y: 380, cn: "沙柳路", en: "SHALIU LU" },
  "R01": { type: "rdot", x: 700, y: 900, cn: "沈阳站", en: "SHENYANG RAILWAY STATION" },
  "R02": { type: "rdot", x: 800, y: 900, cn: "沈阳北站", en: "SHENYANG NORTH RAILWAY STATION" },
  "T01": { type: "dot", x: 0, y: 1200, cn: "奥体中心", en: "AOTIZHONGXIN" },
  "T02": { type: "dot", x: 120, y: 1200, cn: "浑南实验学校", en: "HUNNAN SHIYAN XUEXIAO" },
};
`,
    lines: `
const linesData = [
  { id: "Rwy", name: "中国铁路", color: "#bdcbd2", company: "中国铁路沈阳局", stationIds: ["R01", "R02"], isPointOnly: true },
  { id: "SYM01", name: "1号线", color: "#CF3517", company: "沈阳地铁集团有限公司运营一分公司", stationIds: ["0101", "0102", "0103"] },
  { id: "SYM02", name: "2号线", color: "#EE782D", company: "沈阳地铁集团有限公司运营一分公司", stationIds: ["0102", "0103"] },
  { id: "SYM03", name: "3号线", color: "#E668A0", company: "沈阳地铁集团有限公司运营二分公司", stationIds: ["0104", "0105"] },
  { id: "SYM06", name: "6号线", color: "#FFCC00", company: "沈阳地铁集团有限公司", stationIds: ["0601", "0602"] },
  { id: "HNT5", name: "有轨5号线", color: "#1c5ac6", company: "沈阳浑南现代有轨电车运营有限公司", stationIds: ["T01", "T02"] },
];
`,
    exits: `
const SHENYANG_STATION_EXITS = {
  "0101": [
    { name: "A", lines: ["1号线"], pos: "123.348531,41.864817", desc: "北口", geoDesc: "元江街×赤山路 路口北侧", roads: ["元江街 路东", "赤山路 路北"], bearing: "北", landmarks: ["沈阳工业大学"] },
    { name: "B", lines: ["1号线"], pos: "123.347933,41.864743", desc: "中华路 路北/胜利北街 路东", roads: ["中华路 路北"], bearing: "东南" },
    { name: "C", lines: ["1号线"], desc: "预留应急口", closed: true, landmarks: ["兴华公园"] },
  ],
  "0102": [
    { name: "A", lines: ["1号线", "2号线"], pos: "123.360000,41.870000", desc: "东北口", bearing: "东北" },
    { name: "D", lines: ["1号线", "2号线"], pos: "123.360100,41.869900", desc: "西南口", bearing: "西南", landmarks: ["铁西广场"] },
  ],
  "0103": [
    { name: "A", lines: ["1号线", "2号线"], pos: "123.362000,41.872000", desc: "青年大街 路东", bearing: "东" },
  ],
};
`,
    facilities: `
const SHENYANG_STATION_FACILITIES = {
  "0101": [
    { type: "service_center", location: ["站厅层 A、B出入口附近"] },
    { type: "elevator", location: ["地面-站厅 A出入口附近", "站厅-站台 站厅中部位置"] },
    { type: "escalator_up", location: ["站厅层 B出入口"] },
  ],
  "0102": [
    { type: "elevator", location: ["地面-过街通道-站厅 D出入口附近", "站厅-站台 站厅中部位置"] },
  ],
  "0103": [
    { type: "elevator", location: [{ line: "SYM01", text: "站厅-站台 A出入口附近" }] },
  ],
};
`,
    openingSchedule: `
const CGO_OPENING_SCHEDULE = [];
`,
    notOpenLines: `
const NOT_OPEN_LINES = [
  { lineId: "SYM06", points: [{ x: 1140, y: 320 }, { x: 1140, y: 380 }] },
];
`,
    openingHistory: `
const CGO_OPENING_HISTORY = [
  { date: "2010-09-27", lineId: "SYM01", kind: "line-state", from: "0101", to: "0102" },
];
`,
  },
};

export const changchunFixture: OpenMapCityFixture = {
  // 截取自 tmp/openmap-data/city__changchun__data_*.js（开通时刻 + 沿革 + 幽灵点）
  city: {
    id: 'changchun',
    name: '长春',
    status: 'active',
    stationCount: 203,
    themeColor: '#E50011',
  },
  files: {
    stations: `
const stationsData = {
  "0125": { type: "tsf", x: 1080, y: 180, cn: "长春站", en: "Changchun Railway Station" },
  "0126": { type: "dot", x: 1080, y: 240, cn: "胜利公园", en: "Shengli Park" },
  "0321": { type: "tsf", x: 1080, y: 300, cn: "伪满皇宫", en: "Wei Huanggong" },
  "0322": { type: "dot", x: 1080, y: 360, cn: "东广场", en: "Dongguangchang" },
  "0323": { type: "dot", x: 1080, y: 420, cn: "辽宁路", en: "Liaoning Lu" },
  "0324": { type: "dot", x: 1080, y: 480, cn: "芙蓉桥", en: "Furong Qiao" },
  "0325": { type: "dot", x: 1080, y: 540, cn: "西安桥", en: "Xi'an Qiao" },
  "0401": { type: "no", x: 1200, y: 600, cn: "天工路", en: "Tiangong Lu" },
  "0402": { type: "dot", x: 1260, y: 600, cn: "车场", en: "Chechang" },
  "0501": { type: "dot", x: 1200, y: 900, cn: "东大桥", en: "Dongdaqiao" },
  "0508": { type: "no", x: 1260, y: 900, cn: "长影旧址博物馆", en: "Changying Museum" },
  "0124A": { type: "dot", x: 1000, y: 180, cn: "长春站北", en: "Changchun Railway Station North" },
};
`,
    lines: `
const linesData = [
  { id: "CCM03", name: "3号线", color: "#009943", company: "长春市轨道交通集团有限公司", stationIds: ["0125", "0126", "0321", "0322", "0323", "0324", "0325"] },
  { id: "CCM04", name: "4号线", color: "#7D4697", company: "长春市轨道交通集团有限公司", stationIds: ["0402", "0401"] },
  { id: "CCM05", name: "5号线", color: "#A57823", company: "长春市轨道交通集团有限公司", stationIds: ["0501", "0508"] },
];
`,
    exits: `
const CHANGCHUN_STATION_EXITS = {
  "0125": [
    { name: "A", lines: ["3号线"], pos: "125.323812,43.948567", desc: "北人民大街（东侧），北环城路（南侧）", bearing: "北" },
    { name: "B", lines: ["3号线", "1号线"], pos: "125.325006,43.949097", desc: "北人民大街（东侧），万兴路（北侧）", bearing: "东北" },
  ],
};
`,
    facilities: `
const CHANGCHUN_STATION_FACILITIES = {
  "0125": [
    { type: "toilet", location: ["站厅层 A出入口附近"] },
    { type: "elevator", location: ["站台层 站台两端位置附近"] },
  ],
};
`,
    openingSchedule: `
const CGO_OPENING_SCHEDULE = [
  {
    id: "CCM04-past",
    lineId: "CCM04",
    name: "4号线南延",
    opensAt: "2020-01-01T05:00+08:00",
    opensAs: "dot",
    notOpenLines: ["CCM04"],
  },
  {
    id: "CCM05-future",
    lineId: "CCM05",
    name: "5号线一期工程",
    opensAt: "2027-09-28T07:58+08:00",
    opensAs: "dot",
    holdStations: ["0508"],
    notOpenLines: ["CCM05"],
  },
];
`,
    notOpenLines: `
const NOT_OPEN_LINES = [
  { lineId: "CCM05", points: [{ x: 1200, y: 900 }, { x: 1260, y: 900 }] },
];
`,
    openingHistory: `
const CGO_OPENING_HISTORY = [
  { date: "2018-01-01", lineId: "CCM03", kind: "station-state", state: "suspended", stations: ["0324"] },
  { date: "2019-01-01", lineId: "CCM03", kind: "station-state", state: "suspended", stations: ["0325"] },
  { date: "2020-01-01", lineId: "CCM03", kind: "station-state", state: "open", stations: ["0325"] },
  {
    date: "2021-03-08",
    title: "3号线长春站—湖西桥段停运，辽宁路站拆除",
    ops: [
      {
        kind: "line-state",
        lineId: "CCM03",
        state: "suspended",
        from: "0125",
        to: "0323",
        except: [{ sid: "0323", state: "removed" }],
      },
    ],
  },
  {
    date: "2021-12-31",
    lineId: "CCM03",
    kind: "line-state",
    from: "0125",
    to: "0322",
  },
];
const CGO_OFFSTATION_PLATFORMS = [
  { id: "0124A", of: "0124", line: "CCM01" },
];
`,
  },
};

export const dalianFixture: OpenMapCityFixture = {
  // 截取自 tmp/openmap-data/city__dalian__data_*.js（data_exits.js 无 lines 字段；4 号线部分未开通）
  city: { id: 'dalian', name: '大连', status: 'active', stationCount: 156, themeColor: '#22AC38' },
  files: {
    stations: `
const stationsData = {
  "0101": { type: "dot", x: 300, y: 380, cn: "姚家", en: "Yaojia" },
  "0102": { type: "tsf", x: 360, y: 380, cn: "大连北站", en: "Dalian North Railway Station" },
  "0413": { type: "no", x: 420, y: 600, cn: "梭鱼湾南", en: "Suoyuwan South" },
  "0414": { type: "no", x: 480, y: 600, cn: "梭鱼湾", en: "Suoyuwan" },
};
`,
    lines: `
const linesData = [
  { id: "DLM04", name: "4号线", color: "#A0522D", company: "大连地铁四号线项目公司", stationIds: ["0101", "0102", "0413", "0414"] },
];
`,
    exits: `
const DALIAN_STATION_EXITS = {
  "0101": [
    { name: "A", pos: "121.600000,38.970000", desc: "姚家路（北侧）", bearing: "北", landmarks: ["姚家广场"] },
    { name: "B", pos: "121.600100,38.969900", desc: "姚家路（南侧）", bearing: "南" },
  ],
  "0102": [
    { name: "A", desc: "大连北站南广场", landmarks: ["大连北站"] },
    { name: "B", pos: "121.610000,38.980000", desc: "华北路（西侧）", bearing: "西" },
  ],
};
`,
    facilities: `
const DALIAN_STATION_FACILITIES = {
  "0101": [
    { type: "toilet", location: ["站厅东出入口旁"] },
    { type: "elevator", location: ["站厅西出入口旁"] },
  ],
};
`,
    notOpenLines: `
const NOT_OPEN_LINES = [
  { lineId: "DLM04", points: [{ x: 420, y: 600 }, { x: 480, y: 600 }] },
];
`,
  },
};

export const harbinFixture: OpenMapCityFixture = {
  // 截取自 tmp/openmap-data/city__harbin__data_stations.js / data_lines.js；
  // 该城市没有 data_facilities.js / data_opening.js / data_notopen.js（真实数据缺口）。
  city: { id: 'harbin', name: '哈尔滨', status: 'active', stationCount: 77, themeColor: '#E60012' },
  files: {
    stations: `
const stationsData = {
  JBDXC: { type: "dot", x: 240, y: 120, cn: "江北大学城", en: "Jiangbei University Town" },
  HEBB: { type: "dot", x: 280, y: 160, cn: "哈尔滨北站", en: "Harbin North Railway Station" },
  HEBN: { type: "dot", x: 320, y: 200, cn: "哈尔滨南站", en: "Harbin South Railway Station" },
  HEBD: { type: "dot", x: 360, y: 240, cn: "哈尔滨东站", en: "Harbin East Railway Station" },
};
`,
    lines: `
const linesData = [
  { id: "HBM01", name: "1号线", color: "#E60012", company: "哈尔滨地铁集团有限公司", stationIds: ["JBDXC", "HEBB", "HEBN", "HEBD"] },
];
`,
    exits: `
const HARBIN_STATION_EXITS = {
  JBDXC: [
    { name: "1", lines: ["1号线"], pos: "126.647254,45.615012", desc: "西南口", bearing: "西南", landmarks: ["哈尔滨北站"] },
  ],
};
`,
  },
};

export const hohhotFixture: OpenMapCityFixture = {
  // 截取自 tmp/openmap-data/city__hohhot__data_*.js；沿革文件用了字符串拼接（安全解析器不支持）。
  city: {
    id: 'hohhot',
    name: '呼和浩特',
    status: 'active',
    stationCount: 45,
    themeColor: '#BC3738',
  },
  files: {
    stations: `
const stationsData = {
  M101: { type: "dot", x: 80, y: 360, cn: "伊利健康谷", en: "YILI Health Valley" },
  M102: { type: "dot", x: 140, y: 360, cn: "西二环路", en: "XI'ERHUANLU" },
};
`,
    lines: `
const linesData = [
  { id: "M1", name: "1号线", color: "#BC3738", company: "呼和浩特城市交通投资建设集团有限公司", stationIds: ["M101", "M102"] },
];
`,
    exits: `
const HOHHOT_STATION_EXITS = {
  M101: [
    { name: "A", lines: ["1号线"], desc: "三间房车辆基地北", landmarks: ["三间房车辆基地"] },
    { name: "B", lines: ["1号线"], desc: "三间房车辆基地南" },
  ],
};
`,
    openingHistory: `
const CGO_OPENING_HISTORY = [
  {
    date: "2023-11-01",
    lineId: "M1",
    kind: "rename",
    title: "3 座车站更名",
    desc: "地铁集团 2023-10-25 公告，" + "2023-11-01 生效",
  },
];
`,
  },
};

export const openMapCityFixtures: Readonly<Record<string, OpenMapCityFixture>> = {
  shenyang: shenyangFixture,
  changchun: changchunFixture,
  dalian: dalianFixture,
  harbin: harbinFixture,
  hohhot: hohhotFixture,
};
