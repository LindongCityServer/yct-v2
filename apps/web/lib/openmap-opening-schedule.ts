import { parseJsAssignmentLiteral } from './js-literal';
import type { OpenMapLineRecord, OpenMapStationRecord } from './openmap-transit-network';

/**
 * CGo OpenMap 城市数据的「当前状态」判定：开通时刻表 + 开通沿革 + 未开通区段。
 *
 * 为什么需要这一层：城市数据文件只描述**底图**，三个附加文件负责表达时间语义——
 * 1. `data_opening.js`（`CGO_OPENING_SCHEDULE`）：**开通时刻表**。到点自动转正
 *    （`opensAs`）、未开通站并入既有站（`merge`/`mergedAs`）、暂缓站继续不开通
 *    （`holdStations`）、撤销未开通区段（`notOpenLines`）。**没到点的条目保持未开通，
 *    不抢跑**；
 * 2. `data_opening_history.js`（`CGO_OPENING_HISTORY`）：线网发展史动态演示数据。
 *    终态 `removed` 的对象（线路/车站）**永不复活**；`suspended` 可被更晚的 `open`
 *    覆盖；`CGO_OFFSTATION_PLATFORMS`（幽灵站台点）只用于演示，不属于当前线网；
 * 3. `data_notopen.js`（`NOT_OPEN_LINES`）：未开通区段的叠线走向。车站是否未开通以
 *    `data_stations.js` 的 `type: "no"` 为准，这里只用来核对「哪些线路还有未开通区段」。
 *
 * 本模块只做纯函数解析与状态推导，不联网、不依赖地图渲染；输出
 * {@link OpenMapCityStatusModel} 供 `openmap-transit-network.ts` 的**城市数据投影**
 * 与 `openmap-station-profiles.ts` 的出入口资料生成共用。
 *
 * 口径边界（写进 docs/OPENMAP_DATA_SOURCE.md）：
 * - 判定基准是「当前时刻」（测试可注入 `now`）；只应用 `opensAt`/`date` 不晚于现在的条目；
 * - 已关闭/拆除/仅演示对象在**已开通视图和完整拓扑（计入未开通区段）里都不出现**；
 * - `suspended` 是「当前状态」而非历史镜头：终态 suspended 视为关闭；项目里没有
 *   「同站一条线停运、另一条线照常」的现行数据，若将来出现，应由城市数据用
 *   `line-state` 的 `except` 或补 `station-state{open}` 表达（本口径偏保守，宁可少算）；
 * - 呼和浩特 `data_opening_history.js` 使用了字符串拼接（`"a" + "b"`），安全字面量解析器
 *   不支持该语法 → 解析失败时**降级为空沿革**（不阻断城市加载），由 `degradedInputs` 记录。
 */

/** `data_opening.js` 里的一条开通时刻。 */
export interface OpenMapOpeningScheduleEntry {
  id?: string;
  lineId?: string;
  name?: string;
  /** 带时区偏移的 ISO 8601，如 `"2026-09-28T07:58+08:00"`。 */
  opensAt?: string;
  /** 未开通车站开通后的站型，缺省 `dot`。 */
  opensAs?: string;
  /** 被并入的既有站升级后的站型，缺省 `tsf`。 */
  mergedAs?: string;
  /** 未开通站 → 既有站的合并映射。 */
  merge?: Record<string, string>;
  /** 所在区段开通后仍保持未开通的暂缓站。 */
  holdStations?: string[];
  /** 需要撤销的 `data_notopen.js` 条目（按 lineId 匹配）。 */
  notOpenLines?: string[];
  /** 只对指定车站生效的开通（单站补开）。 */
  stationIds?: string[];
}

/** 沿革里的单个操作（事件自带 `ops` 时展开后的每一项）。 */
export interface OpenMapOpeningOperation {
  /** 事件日期 `YYYY-MM-DD`。 */
  date: string;
  kind?: string;
  state?: string;
  lineId?: string;
  from?: string;
  to?: string;
  segments?: Array<{ from?: string; to?: string }>;
  stations?: string[];
  except?: Array<{ sid?: string; state?: string }>;
}

/** `data_opening_history.js` 的一条事件（未展开 `ops` 的原始形状）。 */
export interface OpenMapOpeningHistoryEvent {
  date?: string;
  kind?: string;
  state?: string;
  lineId?: string;
  from?: string;
  to?: string;
  segments?: Array<{ from?: string; to?: string }>;
  stations?: string[];
  except?: Array<{ sid?: string; state?: string }>;
  /** 一条事件可含多个操作（各演一拍）。 */
  ops?: OpenMapOpeningHistoryEvent[];
}

/** 沿革解析结果：失败不抛异常，交给调用方降级并记录。 */
export interface OpenMapOpeningHistoryParseResult {
  events: OpenMapOpeningHistoryEvent[];
  error?: string;
}

/**
 * 城市数据「当前状态」模型：开通时刻已应用、沿革终态已标注。
 * 投影层（openmap-transit-network.ts）只消费这个模型，不再重复判断时间。
 */
export interface OpenMapCityStatusModel {
  /** 判定基准时间（ISO），用于审计与文档。 */
  now: string;
  /** 应用开通时刻后的站型；未列出的车站沿用 `data_stations.js` 的 `type`。 */
  stationTypeById: ReadonlyMap<string, string>;
  /** 开通后并入既有站的车站 id → 既有站 id（线路站序里的旧 id 要改指）。 */
  stationIdAliases: ReadonlyMap<string, string>;
  /** 已关闭 / 已拆除 / 仅动态沿革演示的车站：已开通视图与完整拓扑都不出现。 */
  excludedStationIds: ReadonlySet<string>;
  /** 已关闭 / 已拆除的线路：已开通视图与完整拓扑都不出现。 */
  excludedLineIds: ReadonlySet<string>;
  /** 沿革终态 removed 的车站（excludedStationIds 的子集，便于审计/测试）。 */
  removedStationIds: ReadonlySet<string>;
  /** 沿革终态 suspended 且没有更晚 open 的车站。 */
  suspendedStationIds: ReadonlySet<string>;
  /** 仅用于动态沿革演示的幽灵站台点（`CGO_OFFSTATION_PLATFORMS`）。 */
  historyOnlyStationIds: ReadonlySet<string>;
  /** 开通后并入既有站、不再单独存在的车站（投影时不作为节点）。 */
  mergedStationIds: ReadonlySet<string>;
  /** 沿革终态 removed / suspended 的线路。 */
  removedLineIds: ReadonlySet<string>;
  suspendedLineIds: ReadonlySet<string>;
  /** 已应用 / 未到点（未来）的开通时刻条目 id。 */
  appliedScheduleIds: string[];
  pendingScheduleIds: string[];
  /** `data_notopen.js` 里仍然生效的未开通区段（已扣除 `notOpenLines` 撤销的条目）。 */
  unopenedLineIds: string[];
  /** 因暂缓（holdStations）而仍保持未开通的车站。 */
  heldStationIds: string[];
  /** 数据降级说明（解析失败/网络失败等），只记录、不阻断加载。 */
  degradedInputs: string[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.flatMap((item) =>
    typeof item === 'string' && item.trim() ? [item.trim()] : [],
  );
  return items.length ? items : undefined;
}

function readSegments(value: unknown): Array<{ from?: string; to?: string }> | undefined {
  if (!Array.isArray(value)) return undefined;
  const segments = value.flatMap((item) => {
    const record = asRecord(item);
    if (!record) return [];
    const from = readString(record.from);
    const to = readString(record.to);
    return from || to ? [{ ...(from ? { from } : {}), ...(to ? { to } : {}) }] : [];
  });
  return segments.length ? segments : undefined;
}

function readExcept(value: unknown): Array<{ sid?: string; state?: string }> | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.flatMap((item) => {
    const record = asRecord(item);
    if (!record) return [];
    const sid = readString(record.sid);
    const state = readString(record.state);
    return sid ? [{ sid, ...(state ? { state } : {}) }] : [];
  });
  return items.length ? items : undefined;
}

/** 解析 `data_opening.js`；缺失/格式不对都返回空数组，不抛异常。 */
export function parseOpenMapOpeningSchedule(
  source: string | undefined,
): OpenMapOpeningScheduleEntry[] {
  if (!source?.trim()) return [];
  let literal: unknown;
  try {
    literal = parseJsAssignmentLiteral(source, 'CGO_OPENING_SCHEDULE');
  } catch {
    return [];
  }
  if (!Array.isArray(literal)) return [];
  const entries: OpenMapOpeningScheduleEntry[] = [];
  for (const item of literal) {
    const record = asRecord(item);
    if (!record) continue;
    const mergeRecord = asRecord(record.merge);
    const merge = mergeRecord
      ? Object.fromEntries(
          Object.entries(mergeRecord)
            .map(([from, to]) => [from.trim(), readString(to)] as const)
            .filter((entry): entry is [string, string] => Boolean(entry[0] && entry[1])),
        )
      : undefined;
    entries.push({
      id: readString(record.id),
      lineId: readString(record.lineId),
      name: readString(record.name),
      opensAt: readString(record.opensAt),
      opensAs: readString(record.opensAs),
      mergedAs: readString(record.mergedAs),
      ...(merge && Object.keys(merge).length ? { merge } : {}),
      holdStations: readStringArray(record.holdStations),
      notOpenLines: readStringArray(record.notOpenLines),
      stationIds: readStringArray(record.stationIds),
    });
  }
  return entries;
}

/**
 * 解析 `data_opening_history.js` 的 `CGO_OPENING_HISTORY`。
 * 解析失败（例如呼和浩特用了字符串拼接）时返回 `{ events: [], error }`，不抛异常。
 */
export function parseOpenMapOpeningHistory(
  source: string | undefined,
): OpenMapOpeningHistoryParseResult {
  if (!source?.trim()) return { events: [] };
  let literal: unknown;
  try {
    literal = parseJsAssignmentLiteral(source, 'CGO_OPENING_HISTORY');
  } catch (error) {
    return {
      events: [],
      error: `data_opening_history.js 的 CGO_OPENING_HISTORY 无法解析：${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  if (!Array.isArray(literal)) {
    return { events: [], error: 'data_opening_history.js 的 CGO_OPENING_HISTORY 不是数组。' };
  }
  const events: OpenMapOpeningHistoryEvent[] = [];
  for (const item of literal) {
    const record = asRecord(item);
    if (!record) continue;
    const ops = Array.isArray(record.ops)
      ? record.ops.flatMap((op) => {
          const opRecord = asRecord(op);
          return opRecord ? [readHistoryEventRecord(opRecord)] : [];
        })
      : undefined;
    events.push({ ...readHistoryEventRecord(record), ...(ops?.length ? { ops } : {}) });
  }
  return { events };
}

function readHistoryEventRecord(record: Record<string, unknown>): OpenMapOpeningHistoryEvent {
  return {
    date: readString(record.date),
    kind: readString(record.kind),
    state: readString(record.state),
    lineId: readString(record.lineId),
    from: readString(record.from),
    to: readString(record.to),
    segments: readSegments(record.segments),
    stations: readStringArray(record.stations),
    except: readExcept(record.except),
  };
}

/** 解析 `data_notopen.js`，返回未开通区段所属线路 id（只用于核对，不承担车站状态）。 */
export function parseOpenMapNotOpenLineIds(source: string | undefined): string[] {
  if (!source?.trim()) return [];
  let literal: unknown;
  try {
    literal = parseJsAssignmentLiteral(source, 'NOT_OPEN_LINES');
  } catch {
    return [];
  }
  if (!Array.isArray(literal)) return [];
  const lineIds: string[] = [];
  for (const item of literal) {
    const lineId = readString(asRecord(item)?.lineId);
    if (lineId && !lineIds.includes(lineId)) lineIds.push(lineId);
  }
  return lineIds;
}

/** 解析 `data_opening_history.js` 里的幽灵站台点，返回站点 id。 */
export function parseOpenMapOffStationPlatformIds(source: string | undefined): string[] {
  if (!source?.trim()) return [];
  let literal: unknown;
  try {
    literal = parseJsAssignmentLiteral(source, 'CGO_OFFSTATION_PLATFORMS');
  } catch {
    return [];
  }
  if (!Array.isArray(literal)) return [];
  const ids: string[] = [];
  for (const item of literal) {
    const id = readString(asRecord(item)?.id);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** 把沿革事件展开成按日期排序的操作流（同日保持数组顺序：后写的操作覆盖先写的）。 */
export function flattenOpenMapOpeningHistory(
  events: readonly OpenMapOpeningHistoryEvent[],
): OpenMapOpeningOperation[] {
  const operations: Array<OpenMapOpeningOperation & { order: number }> = [];
  let order = 0;
  for (const event of events) {
    const date = event.date?.trim() ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) continue;
    const ops = event.ops?.length ? event.ops : [event];
    for (const op of ops) {
      operations.push({
        date,
        kind: op.kind,
        state: op.state,
        lineId: op.lineId,
        from: op.from,
        to: op.to,
        segments: op.segments,
        stations: op.stations,
        except: op.except,
        order: order++,
      });
    }
  }
  operations.sort((left, right) =>
    left.date === right.date ? left.order - right.order : left.date.localeCompare(right.date),
  );
  return operations.map(({ order: _order, ...operation }) => operation);
}

/** `YYYY-MM-DD` → UTC 零点毫秒；非法日期返回 undefined。 */
function readHistoryDateMs(date: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  if (!match) return undefined;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

interface SegmentResolutionInput {
  lineStationIds: ReadonlyMap<string, readonly string[]>;
  lineId: string | undefined;
  from: string | undefined;
  to: string | undefined;
  segments: ReadonlyArray<{ from?: string; to?: string }> | undefined;
}

/** 把 `from`/`to` 或 `segments` 解析成该线路站序上的车站 id 列表（含端点）。 */
function resolveLineStateStationIds(input: SegmentResolutionInput): string[] {
  const order = input.lineId ? (input.lineStationIds.get(input.lineId) ?? []) : [];
  const resolveRange = (from: string | undefined, to: string | undefined): string[] => {
    if (!from || !to || !order.length) return [];
    const start = order.indexOf(from);
    const end = order.indexOf(to);
    if (start < 0 || end < 0) return [];
    const [low, high] = start <= end ? [start, end] : [end, start];
    return order.slice(low, high + 1);
  };
  if (input.segments?.length) {
    return input.segments.flatMap((segment) => resolveRange(segment.from, segment.to));
  }
  return resolveRange(input.from, input.to);
}

function normalizeHistoryState(
  value: string | undefined,
): 'open' | 'suspended' | 'removed' | undefined {
  if (value === 'open' || value === 'suspended' || value === 'removed') return value;
  // 缺省 state 的 line-state 表示「开通 / 恢复通车」（见 data_opening_history.js 文件头）。
  return value === undefined ? 'open' : undefined;
}

/**
 * 由底图 + 三个附加文件推导「当前状态」模型。
 *
 * 调用方（`openmap-city-source.ts`）负责把文件文本解析成结构化数组；本函数不再处理字符串。
 * 缺任何一项都按空处理，绝不抛异常——哈尔滨没有 `data_facilities.js`/`data_opening.js`、
 * 呼和浩特没有 `data_opening.js` 都属于正常数据缺口。
 */
export function buildOpenMapCityStatusModel(input: {
  now: Date;
  stations: readonly OpenMapStationRecord[];
  lines: readonly OpenMapLineRecord[];
  openingSchedule?: readonly OpenMapOpeningScheduleEntry[];
  openingHistory?: readonly OpenMapOpeningHistoryEvent[];
  offStationPlatformIds?: readonly string[];
  notOpenLineIds?: readonly string[];
  degradedInputs?: readonly string[];
}): OpenMapCityStatusModel {
  const nowMs = input.now.getTime();
  const stationIds = new Set(
    input.stations.flatMap((station) => (station.id.trim() ? [station.id.trim()] : [])),
  );
  const lineById = new Map(input.lines.map((line) => [line.id.trim(), line] as const));
  const lineStationIds = new Map<string, readonly string[]>(
    input.lines.map((line) => [
      line.id.trim(),
      line.stationIds.flatMap((id) => (id.trim() ? [id.trim()] : [])),
    ]),
  );
  const typeById = new Map<string, string>();
  for (const station of input.stations) {
    const id = station.id.trim();
    if (id && station.type) typeById.set(id, station.type);
  }

  const stationIdAliases = new Map<string, string>();
  const mergedStationIds = new Set<string>();
  const appliedScheduleIds: string[] = [];
  const pendingScheduleIds: string[] = [];
  const heldCandidates = new Set<string>();
  const revokedNotOpenLineIds = new Set<string>();

  const schedule = [...(input.openingSchedule ?? [])].sort((left, right) => {
    const leftMs = left.opensAt ? Date.parse(left.opensAt) : Number.NaN;
    const rightMs = right.opensAt ? Date.parse(right.opensAt) : Number.NaN;
    if (!Number.isFinite(leftMs) || !Number.isFinite(rightMs)) return 0;
    return leftMs - rightMs;
  });
  for (const entry of schedule) {
    const scheduleKey = entry.id ?? `${entry.lineId ?? '?'}@${entry.opensAt ?? '?'}`;
    const opensAtMs = entry.opensAt ? Date.parse(entry.opensAt) : Number.NaN;
    // 未到点（或缺少有效开通时刻）的条目保持未开通，不抢跑。
    if (!Number.isFinite(opensAtMs) || opensAtMs > nowMs) {
      pendingScheduleIds.push(scheduleKey);
      continue;
    }
    appliedScheduleIds.push(scheduleKey);
    // 1) merge：未开通站并入既有站。源站可能已被城市项目删掉（幂等兜底），
    //    所以即使源站不存在也照样登记别名/升级目标站型。
    for (const [from, to] of Object.entries(entry.merge ?? {})) {
      if (!stationIds.has(to)) continue;
      stationIdAliases.set(from, to);
      mergedStationIds.add(from);
      const mergedAs = entry.mergedAs ?? 'tsf';
      typeById.set(to, mergedAs);
    }
    // 2) 单站补开 / 指定车站转正。
    const opensAs = entry.opensAs ?? 'dot';
    let convertedStation = false;
    for (const id of entry.stationIds ?? []) {
      if (!stationIds.has(id) || mergedStationIds.has(id)) continue;
      typeById.set(id, opensAs);
      convertedStation = true;
    }
    // 3) 按线路整段转正：只转仍是 type "no" 的站，且跳过 merge 源站与 holdStations。
    const holdStations = new Set(entry.holdStations ?? []);
    for (const id of holdStations) {
      if (stationIds.has(id)) heldCandidates.add(id);
    }
    if (!convertedStation && entry.lineId) {
      for (const id of lineStationIds.get(entry.lineId) ?? []) {
        if (holdStations.has(id) || mergedStationIds.has(id)) continue;
        if (typeById.get(id) !== 'no') continue;
        typeById.set(id, opensAs);
      }
    }
    // 4) notOpenLines：撤销对应的 data_notopen 条目（区段已开通，不再画未开通镂空）。
    for (const lineId of entry.notOpenLines ?? []) revokedNotOpenLineIds.add(lineId);
  }

  // ---------------------------------------------------------------------
  // 开通沿革：逐操作按日期推导车站/线路终态。
  // 语义：removed 是终态（永不复活）；suspended 可被更晚的 open 覆盖；
  //       interchange（站内换乘启用）不改变运营状态，忽略。
  // ---------------------------------------------------------------------
  const operations = flattenOpenMapOpeningHistory(input.openingHistory ?? []);
  const stationStates = new Map<string, 'open' | 'suspended' | 'removed'>();
  const lineStates = new Map<string, 'open' | 'suspended' | 'removed'>();
  const setStationState = (id: string, state: 'open' | 'suspended' | 'removed'): void => {
    if (stationStates.get(id) === 'removed') return;
    stationStates.set(id, state);
  };
  const setLineState = (lineId: string, state: 'open' | 'suspended' | 'removed'): void => {
    if (lineStates.get(lineId) === 'removed') return;
    lineStates.set(lineId, state);
  };
  for (const operation of operations) {
    const operationDateMs = readHistoryDateMs(operation.date);
    // 未来日期的沿革操作不应用到「当前」快照。
    if (operationDateMs === undefined || operationDateMs > nowMs) continue;
    if (operation.kind === 'station-state') {
      const state = normalizeHistoryState(operation.state);
      if (!state) continue;
      for (const id of operation.stations ?? []) setStationState(id, state);
      continue;
    }
    if (operation.kind !== 'line-state') continue;
    const state = normalizeHistoryState(operation.state);
    if (!state) continue;
    if (operation.lineId) setLineState(operation.lineId, state);
    const affected = resolveLineStateStationIds({
      lineStationIds,
      lineId: operation.lineId,
      from: operation.from,
      to: operation.to,
      segments: operation.segments,
    });
    for (const id of affected) setStationState(id, state);
    // except 是逐站豁免：`removed` 同样是终态；缺省 state 表示 open（恢复停靠）。
    for (const item of operation.except ?? []) {
      if (!item.sid) continue;
      setStationState(item.sid, normalizeHistoryState(item.state) ?? 'open');
    }
  }

  const removedStationIds = new Set<string>();
  const suspendedStationIds = new Set<string>();
  for (const [id, state] of stationStates) {
    if (state === 'removed') removedStationIds.add(id);
    else if (state === 'suspended') suspendedStationIds.add(id);
  }
  const removedLineIds = new Set<string>();
  const suspendedLineIds = new Set<string>();
  for (const [id, state] of lineStates) {
    if (state === 'removed') removedLineIds.add(id);
    else if (state === 'suspended') suspendedLineIds.add(id);
  }

  const historyOnlyStationIds = new Set(
    (input.offStationPlatformIds ?? []).filter((id) => stationIds.has(id)),
  );
  // 合并后不再单独存在的车站也按「不进入节点」处理（投影层统一用 excluded + alias）。
  const excludedStationIds = new Set<string>([
    ...removedStationIds,
    ...suspendedStationIds,
    ...mergedStationIds,
  ]);
  // 幽灵站台点不属于当前线网，两种视图都不出现。
  for (const id of historyOnlyStationIds) excludedStationIds.add(id);

  const effectiveNotOpenLineIds = (input.notOpenLineIds ?? []).filter(
    (lineId) => !revokedNotOpenLineIds.has(lineId),
  );
  const heldStationIds = [...heldCandidates].filter((id) => typeById.get(id) === 'no');

  return {
    now: input.now.toISOString(),
    stationTypeById: typeById,
    stationIdAliases,
    excludedStationIds,
    excludedLineIds: new Set([...removedLineIds, ...suspendedLineIds]),
    removedStationIds,
    suspendedStationIds,
    historyOnlyStationIds,
    mergedStationIds,
    removedLineIds,
    suspendedLineIds,
    appliedScheduleIds,
    pendingScheduleIds,
    unopenedLineIds: effectiveNotOpenLineIds,
    heldStationIds,
    degradedInputs: [...(input.degradedInputs ?? [])],
  };
}
