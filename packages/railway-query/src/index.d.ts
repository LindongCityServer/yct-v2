export interface RailwayStation {
  name: string;
  code: string;
  pinyin: string;
  short: string;
  cityCode: string;
  city: string;
  tmis: string;
  province: string;
  bureau: string;
}

export interface RailwayStationIndex {
  stations: RailwayStation[];
  byName: Map<string, RailwayStation>;
  byCode: Map<string, RailwayStation>;
  byPinyin: Map<string, RailwayStation[]>;
  byShort: Map<string, RailwayStation[]>;
  byCity: Map<string, RailwayStation[]>;
  /** 快照原始顺序的同城站；漫游首次上车依赖这个顺序（北京南不会因排序被截掉）。 */
  byCityInsertion: Map<string, RailwayStation[]>;
  version: string;
  generatedAt: string;
  sources: Record<string, string>;
}

export type RailwayStationResolutionKind = 'name' | 'code' | 'pinyin' | 'prefix' | 'city' | 'none';

export interface RailwayStationResolution {
  list: RailwayStation[];
  kind: RailwayStationResolutionKind;
  city: string;
}

export function loadStationIndex(logger?: {
  warn?: (...args: unknown[]) => void;
}): RailwayStationIndex | null;
export function clearStationIndexCache(): void;
export function readStationSnapshot(): unknown;
export function buildStationIndex(payload: unknown): RailwayStationIndex;
export function normalizeStationQuery(query: string): string;
export function resolveStations(
  index: RailwayStationIndex | null,
  query: string,
  options?: { limit?: number },
): RailwayStationResolution;
export function uniqueStations(list: RailwayStation[]): RailwayStation[];

export interface RailwayDelay {
  station: string;
  telecode: string;
  status: '正点' | '早点' | '晚点' | string;
  delayTime: number;
}

export interface RailwayTrainStop {
  station: string;
  telecode: string;
  arrive: string;
  depart: string;
  day: number;
  stopTime: number | null;
  runTime: number | null;
  trainCode: string;
  style?: string;
  delay?: RailwayDelay | null;
}

export interface RailwayTrain {
  source: 'railgo' | '12306';
  trainCode: string;
  trainCodes: string[];
  date: string;
  trainType: string;
  carType: string;
  runner: string;
  carOwner: string;
  stops: RailwayTrainStop[];
  delays: RailwayDelay[];
  delaysKnown: boolean;
  fetchedAt?: string;
}

export interface RailwayTrainQueryResult {
  model: RailwayTrain | null;
  sawEmpty: boolean;
  errors: string[];
}

export function queryTrain(options: {
  trainCode: string;
  dateKey?: string;
  provider?: 'auto' | 'railgo' | '12306';
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: number;
  includeDelays?: boolean;
  /** 上游根地址覆盖（机器人从环境变量读取，默认 RailGo / 12306 生产地址）。 */
  railgoBase?: string;
  rail12306Base?: string;
  /** 进程内缓存 TTL 覆盖（默认车次 5 分钟、正晚点 2 分钟）。 */
  trainTtlMs?: number;
  delayTtlMs?: number;
}): Promise<RailwayTrainQueryResult>;

export function findStopDelay(stop: RailwayTrainStop, delays: RailwayDelay[]): RailwayDelay | null;
export function formatStopTimes(
  stop: RailwayTrainStop,
  options?: { first?: boolean; last?: boolean },
): string;
export function trainDisplayCode(model: RailwayTrain): string;
export function trainEndpointLabel(model: RailwayTrain): {
  from: string;
  to: string;
  depart: string;
  arrive: string;
  stops: RailwayTrainStop[];
};

export interface RailwayBoardRow {
  time: string;
  trainCode: string;
  carType: string;
  platform: string;
  kind: 'departure' | 'arrival' | string;
  otherStation: string;
  startStation: string;
  endStation: string;
  status: { text: string; tone: string };
}

export interface RailwayBoardResult {
  station: { name: string; code: string };
  date: string;
  direction: 'departure' | 'arrival' | 'all' | string;
  rows: RailwayBoardRow[];
  fetchedAt: string;
}

export function queryStationBoard(options: {
  station: Pick<RailwayStation, 'name' | 'code'>;
  dateKey?: string;
  direction?: 'departure' | 'arrival' | 'all';
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** 12306 根地址覆盖（机器人从环境变量读取）。 */
  rail12306Base?: string;
  /** 进程内缓存 TTL 覆盖（默认 90 秒）。 */
  ttlMs?: number;
}): Promise<RailwayBoardResult>;

export interface RailwayEmuRow {
  /** 运用日期，格式 MM-DD，如 11-30。 */
  date: string;
  /** 可排序日期，格式 YYYY-MM-DD。 */
  sortKey: string;
  /** 车次号，成对车次用 / 连接，如 G1956/G1957。 */
  trainNum: string;
  coupling: boolean;
}

export interface RailwayEmuCar {
  id: string;
  bureau: string;
  depot: string;
  model: string;
}

export interface RailwayEmuResult {
  /** 规范化后的车组号（配属库命中时用配属库的标准号）。 */
  unit: string;
  source: 'railgo' | 'railre' | '';
  rows: RailwayEmuRow[];
  car: RailwayEmuCar | null;
  sawEmpty: boolean;
  errors: string[];
}

export function queryEmu(options: {
  unit: string;
  provider?: 'auto' | 'railgo' | 'railre';
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** 上游根地址覆盖（机器人从环境变量读取）。 */
  railgoEmuBase?: string;
  railreBase?: string;
  /** 运用记录缓存 TTL（默认 15 分钟）。 */
  emuTtlMs?: number;
  /** 配属信息缓存 TTL（默认 24 小时）。 */
  unitTtlMs?: number;
}): Promise<RailwayEmuResult>;

export interface RailwayPrefixEntry {
  prefix: string;
  kind: string;
  note: string;
}

export interface RailwayPrefixBook {
  prefixes: RailwayPrefixEntry[];
  notes: string[];
  version: string;
}

export function loadPrefixBook(logger?: { warn?: (...args: unknown[]) => void }): RailwayPrefixBook;
export function clearPrefixBookCache(): void;
export function readPrefixSnapshot(): unknown;
export function normalizePrefixBook(payload: unknown): RailwayPrefixBook;
/** 车次号 → 字头条目（整体字母 → 前 2 位 → 前 1 位）。 */
export function findPrefixEntry(
  book: RailwayPrefixBook,
  trainCode: string,
): RailwayPrefixEntry | null;

export function clearRailwayQueryCache(): void;
