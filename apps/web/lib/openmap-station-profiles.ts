import type {
  MaterialTransitStationExit,
  MaterialTransitStationFacility,
  MaterialTransitStationLineGroup,
  MaterialTransitStationOrientation,
  MaterialTransitStationProfile,
} from '@yct/contracts';
import { parseJsAssignmentLiteral } from './js-literal';
import type { OpenMapLineRecord, OpenMapStationRecord } from './openmap-transit-network';

/**
 * CGo OpenMap 城市数据的**站内资料**解析：出入口 + 设施 → `MaterialTransitStationProfile`。
 *
 * 数据来源（详见 docs/OPENMAP_DATA_SOURCE.md）：
 * - `city/<id>/data_exits.js`：`<CITY>_STATION_EXITS = { 车站id: [出口, …] }`；
 *   出口字段 `name`（编号，不带「口」）、`lines`（所属线路**名**数组）、`pos`（"lng,lat"，
 *   没有坐标的联建口也保留）、`desc`（出口指示/方位）、`roads`（最多两条道路侧向）、
 *   `bearing`（8 向中文）、`landmarks`、`closed`（人工核定的暂停使用）。
 * - `city/<id>/data_facilities.js`：`<CITY>_STATION_FACILITIES = { 车站id: [设施, …] }`；
 *   设施 `type`（`elevator` / `escalator_up` / `escalator_down` / …）+ `location`
 *   （位置段数组，换乘站是 `{ line, text }`）。出口**没有**垂直交通字段，无障碍电梯
 *   只能从 `elevator` 的「地面-站厅 X出入口」/「地面层 X出入口」/「站厅-地面 X出入口」
 *   位置段推导——「站厅-站台 X出入口」这类站内段**不能**当成出口无障碍电梯。
 *
 * 口径说明：
 * - `name` → `code`，`desc` → `description`（方位占位「北口」之类若有人工道路信息则改用
 *   `roads`，把「北口」这种无信息量描述换成「元江街 路东」）；
 * - `bearing` → `orientation`（北→N …西北→NW）；
 * - 出口 `lines` 是线路**名**，用 `data_lines.js` 的 name→id 映射成 `${cityId}:${lineId}`；
 *   重名线路或找不到映射时**跳过该 lineKey**，不报错；
 * - `closed: true` → `status: 'closed'`，其余 `status: 'open'`；无坐标口照常保留；
 * - 多线共用口按 `lineGroups` 分组（平铺 `exits` 去重兜底）。`data_exits.js` **缺 `lines`
 *   字段的城市**（实测大连）无法把出口归到具体线路：单线站全部归该线；多线站按「共用口」
 *   给每条线各放一份（宁可重复展示，也不丢资料），数据缺口写进城市数据请求文档；
 * - `hasAccessibleElevator` / `facilities` 只补契约里的**可选字段**；扶梯方向不写
 *   —— `MaterialTransitStationExit.direction` 的仓库语义是「站厅侧（上行侧/下行侧）」，
 *   与扶梯上行/下行不是同一个概念，宁可不填也不能填反。
 */

/** `data_exits.js` 的单条出口（保留原始字段，解析时逐项校验）。 */
export interface OpenMapExitRecord {
  name?: string;
  lines?: string[];
  pos?: string;
  desc?: string;
  geoDesc?: string;
  roads?: string[];
  bearing?: string;
  landmarks?: string[];
  closed?: boolean;
}

/** 设施位置段：普通字符串，或换乘站的 `{ line, text }`。 */
export interface OpenMapFacilityLocationSegment {
  line?: string;
  text: string;
}

/** `data_facilities.js` 的单条设施。 */
export interface OpenMapFacilityRecord {
  type?: string;
  location: OpenMapFacilityLocationSegment[];
}

/** 出口编号 → 中文 8 向方位。 */
const BEARING_ORIENTATION: Readonly<Record<string, MaterialTransitStationOrientation>> = {
  北: 'N',
  东北: 'NE',
  东: 'E',
  东南: 'SE',
  南: 'S',
  西南: 'SW',
  西: 'W',
  西北: 'NW',
};

/** 只有方位、没有实际道路信息的「北口/南口」式占位描述。 */
const BEARING_PLACEHOLDER_DESCRIPTION = /^(?:东|南|西|北|东北|东南|西南|西北)口$/u;

const EXIT_FILE_VARIABLE_PATTERN = /(?:const|let|var)\s+([A-Za-z0-9_$]+_STATION_EXITS)\s*=/u;
const FACILITY_FILE_VARIABLE_PATTERN =
  /(?:const|let|var)\s+([A-Za-z0-9_$]+_STATION_FACILITIES)\s*=/u;

/**
 * 沈阳 3 号线李达—余良 9 站是地面站（与 shenyang-sample-station-exits.ts 的既有名单一致）。
 * 只有这些站能确定 `structure.position`，其余城市/车站不猜地下或高架。
 */
const SHENYANG_LINE3_GROUND_STATION_NAMES = new Set([
  '李达',
  '铁西汽车工厂',
  '马贝',
  '中德大街',
  '细河悠谷',
  '翟家',
  '工业大学',
  '宁官',
  '余良',
]);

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
  const items = value.flatMap((item) => {
    const text = readString(item);
    return text ? [text] : [];
  });
  return items.length ? items : undefined;
}

/** 按文件里的变量名后缀（`_STATION_EXITS` / `_STATION_FACILITIES`）找到赋值并解析。 */
function parseSuffixedAssignment(
  source: string,
  pattern: RegExp,
  fallbackVariableName: string,
): unknown {
  const variableName = pattern.exec(source)?.[1] ?? fallbackVariableName;
  return parseJsAssignmentLiteral(source, variableName);
}

/** 解析 `data_exits.js`；缺失或格式不对都返回空对象，不抛异常。 */
export function parseOpenMapCityStationExits(
  source: string | undefined,
): Record<string, OpenMapExitRecord[]> {
  if (!source?.trim()) return {};
  let literal: unknown;
  try {
    literal = parseSuffixedAssignment(source, EXIT_FILE_VARIABLE_PATTERN, 'STATION_EXITS');
  } catch {
    return {};
  }
  const file = asRecord(literal);
  if (!file) return {};
  const result: Record<string, OpenMapExitRecord[]> = {};
  for (const [stationId, value] of Object.entries(file)) {
    if (!Array.isArray(value)) continue;
    const exits = value.flatMap((item) => {
      const record = asRecord(item);
      if (!record) return [];
      const name = readString(record.name);
      // 没有编号的条目无法渲染，直接跳过（正常数据里 name 必有）。
      if (!name) return [];
      return [
        {
          name,
          lines: readStringArray(record.lines),
          pos: readString(record.pos),
          desc: readString(record.desc),
          geoDesc: readString(record.geoDesc),
          roads: readStringArray(record.roads),
          bearing: readString(record.bearing),
          landmarks: readStringArray(record.landmarks),
          closed: record.closed === true,
        },
      ];
    });
    if (exits.length) result[stationId.trim()] = exits;
  }
  return result;
}

/** 解析 `data_facilities.js`；缺失（哈尔滨 404）或格式不对都返回空对象，不抛异常。 */
export function parseOpenMapCityStationFacilities(
  source: string | undefined,
): Record<string, OpenMapFacilityRecord[]> {
  if (!source?.trim()) return {};
  let literal: unknown;
  try {
    literal = parseSuffixedAssignment(source, FACILITY_FILE_VARIABLE_PATTERN, 'STATION_FACILITIES');
  } catch {
    return {};
  }
  const file = asRecord(literal);
  if (!file) return {};
  const result: Record<string, OpenMapFacilityRecord[]> = {};
  for (const [stationId, value] of Object.entries(file)) {
    if (!Array.isArray(value)) continue;
    const facilities = value.flatMap((item) => {
      const record = asRecord(item);
      if (!record) return [];
      const type = readString(record.type);
      const location = Array.isArray(record.location)
        ? record.location.flatMap((segment) => {
            if (typeof segment === 'string') {
              const text = segment.trim();
              return text ? [{ text }] : [];
            }
            const segmentRecord = asRecord(segment);
            const text = readString(segmentRecord?.text);
            if (!text) return [];
            const line = readString(segmentRecord?.line);
            return [{ text, ...(line ? { line } : {}) }];
          })
        : [];
      if (!type && !location.length) return [];
      return [{ ...(type ? { type } : {}), location }];
    });
    if (facilities.length) result[stationId.trim()] = facilities;
  }
  return result;
}

/** 中文 8 向 → `MaterialTransitStationOrientation`；未知返回 undefined。 */
export function mapOpenMapBearingToOrientation(
  bearing: string | undefined,
): MaterialTransitStationOrientation | undefined {
  const normalized = bearing?.trim();
  return normalized ? BEARING_ORIENTATION[normalized] : undefined;
}

/** 判断设施类型是否是「电梯 / 升降机」（不含扶梯）。 */
function isElevatorFacilityType(type: string | undefined): boolean {
  const normalized = type?.trim().toLowerCase() ?? '';
  if (!normalized || normalized.includes('escalator')) return false;
  return normalized.includes('elevator') || normalized.includes('lift');
}

/**
 * 判断一个设施位置段是否是「地面 ↔ 站厅」的竖向交通段（出口无障碍电梯的判据）。
 *
 * 实测沈阳的合格写法：
 * - `地面-站厅 A出入口附近`（150 段）
 * - `地面-过街通道-站厅 A出入口附近`（4 段）
 * - `地面层 A、D出入口`（无中间层）
 * - `站厅-地面 C出入口附近`（反向写法，1 段）
 *
 * 必须排除的站内段：`站厅-站台 A出入口附近`（152 段，出口编号只是换乘方向线索）、
 * `站厅-设备层 / 设备层-站台`（站内设备层，不服务地面进出）。
 */
function isGroundToConcourseAccessSegment(text: string): boolean {
  const normalized = text.normalize('NFKC').replace(/\s+/gu, '');
  if (!normalized.includes('出入口')) return false;
  // 「（出入口下段）」这类括号注释先去掉，避免干扰楼层判定。
  const withoutParentheses = normalized.replace(/（[^）]*）/gu, '').replace(/\([^)]*\)/gu, '');
  const firstToken = withoutParentheses.split(/[-－—–]/u)[0] ?? '';
  if (!firstToken) return false;
  if (firstToken.startsWith('地面')) return true;
  // 城市数据里偶见「地面」二字的编码损坏（U+FFFD），仍按地面层处理。
  if (/^地/u.test(firstToken) && /站厅/u.test(withoutParentheses)) return true;
  return /^站厅[-－—–]地面/u.test(withoutParentheses);
}

/** 从位置段里取出它提到的出口编号（用该站真实出口编号集合兜底校验）。 */
function extractExitCodesFromSegment(text: string, exitCodes: readonly string[]): string[] {
  const normalized = text.normalize('NFKC').replace(/\s+/gu, '');
  const withoutParentheses = normalized.replace(/（[^）]*）/gu, '').replace(/\([^)]*\)/gu, '');
  const entranceIndex = withoutParentheses.indexOf('出入口');
  if (entranceIndex < 0) return [];
  const beforeEntrance = withoutParentheses.slice(0, entranceIndex);
  const codeByNormalized = new Map(
    exitCodes.map((code) => [code.normalize('NFKC').toUpperCase(), code] as const),
  );
  const matched: string[] = [];
  const tokens = beforeEntrance.match(/[A-Za-z0-9]+/gu) ?? [];
  for (const token of tokens) {
    const code = codeByNormalized.get(token.toUpperCase());
    if (code && !matched.includes(code)) matched.push(code);
  }
  // 纯中文编号（如「航站楼」「正门」）没有拉丁字符可提取，按子串匹配。
  if (!tokens.length) {
    for (const code of exitCodes) {
      if (
        /[\u3400-\u9fff]/u.test(code) &&
        beforeEntrance.includes(code) &&
        !matched.includes(code)
      ) {
        matched.push(code);
      }
    }
  }
  return matched;
}

/**
 * 从设施推导「哪些出口带无障碍电梯」。
 *
 * 规则：`type` 含 elevator/lift 的设施，其 `location` 段若描述「地面 ↔ 站厅」的竖向交通，
 * 则段里点到编号的出口 `hasAccessibleElevator = true`。站内段（站厅-站台等）一律忽略。
 */
export function deriveAccessibleElevatorExitCodes(input: {
  facilities: readonly OpenMapFacilityRecord[] | undefined;
  exitCodes: readonly string[];
}): Set<string> {
  const result = new Set<string>();
  for (const facility of input.facilities ?? []) {
    if (!isElevatorFacilityType(facility.type)) continue;
    for (const segment of facility.location) {
      if (!isGroundToConcourseAccessSegment(segment.text)) continue;
      for (const code of extractExitCodesFromSegment(segment.text, input.exitCodes)) {
        result.add(code);
      }
    }
  }
  return result;
}

function clipText(value: string, maxLength: number): string {
  const trimmed = value.trim();
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength).trim() : trimmed;
}

/**
 * 出口描述：优先人工 `desc`；`desc` 只是「北口」这类方位占位时改用 `roads`
 * （「元江街 路东」这种才带实际信息）。两者都没有就留空，模板会显示「出口/EXIT」。
 */
function buildExitDescription(exit: OpenMapExitRecord): string | undefined {
  const desc = exit.desc?.trim() ?? '';
  const roadsText = (exit.roads ?? [])
    .map((road) => road.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join('，');
  if (!desc) return roadsText ? clipText(roadsText, 300) : undefined;
  if (BEARING_PLACEHOLDER_DESCRIPTION.test(desc) && roadsText) {
    return clipText(roadsText, 300);
  }
  return clipText(desc, 300);
}

/** 出口 → 契约类型；`lineKey` 由调用方按城市线路名映射传入（映射不到就不写）。 */
function buildMaterialTransitStationExit(input: {
  exit: OpenMapExitRecord;
  index: number;
  lineKeys: string[];
  hasAccessibleElevator: boolean;
}): MaterialTransitStationExit {
  const orientation = mapOpenMapBearingToOrientation(input.exit.bearing);
  const description = buildExitDescription(input.exit);
  const landmarks = (input.exit.landmarks ?? [])
    .map((landmark) => clipText(landmark, 120))
    .filter(Boolean)
    .slice(0, 12);
  return {
    code: clipText(input.exit.name ?? '', 40),
    order: input.index,
    status: input.exit.closed ? 'closed' : 'open',
    ...(description ? { description } : {}),
    ...(orientation ? { orientation } : {}),
    ...(input.lineKeys.length ? { lineKeys: input.lineKeys } : {}),
    ...(landmarks.length ? { landmarks } : {}),
    ...(input.hasAccessibleElevator
      ? {
          hasAccessibleElevator: true,
          facilities: [{ symbolIcon: 'elevator', description: '无障碍电梯（地面—站厅）' }],
        }
      : {}),
  };
}

interface StationLineEntry {
  lineKey: string;
  lineName?: string;
}

/**
 * OpenMap `data_facilities.js` 设施记录 → 契约设施。
 *
 * 只做「类型 + 位置段原文」的轻量归一化：图标映射、站台层 / 站台端等语义
 * 由导视牌模板库（`metro-wayfinding-examples.ts`）按城市样式消费，解析层不猜。
 */
function buildMaterialTransitStationFacilities(
  records: readonly OpenMapFacilityRecord[] | undefined,
): MaterialTransitStationFacility[] {
  const result: MaterialTransitStationFacility[] = [];
  for (const record of records ?? []) {
    const type = record.type?.trim();
    if (!type) continue;
    const locations = record.location
      .map((segment) => (typeof segment === 'string' ? segment : segment.text))
      .map((text) => clipText(text, 200))
      .filter(Boolean);
    result.push({ type, ...(locations.length ? { locations } : {}) });
  }
  return result;
}

/** 站内资料构建输入：底图 + 解析好的出入口/设施 + 当前状态排除集合。 */
export interface OpenMapStationProfileBuildInput {
  cityId: string;
  stations: readonly OpenMapStationRecord[];
  lines: readonly OpenMapLineRecord[];
  exits: Readonly<Record<string, readonly OpenMapExitRecord[]>>;
  facilities?: Readonly<Record<string, readonly OpenMapFacilityRecord[]>>;
  /** 已关闭/拆除/合并/仅沿革演示的车站：不生成站内资料。 */
  excludedStationIds?: ReadonlySet<string>;
  /** 已关闭/拆除的线路：不参与出口的 lineKeys / lineGroups。 */
  excludedLineIds?: ReadonlySet<string>;
}

/** 构建一个城市的站内资料。返回空数组表示该城市没有可用的出入口数据。 */
export function buildOpenMapStationProfiles(
  input: OpenMapStationProfileBuildInput,
): MaterialTransitStationProfile[] {
  return buildOpenMapStationProfileResult(input).profiles;
}

export interface OpenMapStationProfileBuildResult {
  profiles: MaterialTransitStationProfile[];
  /** 参与资料的出口总数（平铺去重后，含已关闭口），供导入摘要/审计。 */
  exitCount: number;
  /** 拥有出口资料的车站数。 */
  stationCount: number;
  /** 带无障碍电梯推导的出口数。 */
  accessibleExitCount: number;
}

/** 与 {@link buildOpenMapStationProfiles} 相同，但额外返回统计信息。 */
export function buildOpenMapStationProfileResult(
  input: OpenMapStationProfileBuildInput,
): OpenMapStationProfileBuildResult {
  const excludedStationIds = input.excludedStationIds ?? new Set<string>();
  const excludedLineIds = input.excludedLineIds ?? new Set<string>();
  const stationById = new Map<string, OpenMapStationRecord>();
  for (const station of input.stations) {
    const id = station.id.trim();
    if (id) stationById.set(id, station);
  }

  // 线路：出口所属线路以 data_lines.js 为真源；重名线路无法唯一映射 → 不映射。
  const lineIdByName = new Map<string, string[]>();
  const stationLines = new Map<string, StationLineEntry[]>();
  for (const line of input.lines) {
    const lineId = line.id.trim();
    if (!lineId) continue;
    const lineName = line.name?.trim();
    if (lineName) {
      lineIdByName.set(lineName, [...(lineIdByName.get(lineName) ?? []), lineId]);
    }
    // 装饰线（国铁徽标）与已关闭线路不参与站内资料分组。
    if (line.isPointOnly || excludedLineIds.has(lineId)) continue;
    const lineKey = `${input.cityId}:${lineId}`;
    const seen = new Set<string>();
    for (const rawStationId of line.stationIds) {
      const stationId = rawStationId.trim();
      if (!stationId || seen.has(stationId)) continue;
      seen.add(stationId);
      const entries = stationLines.get(stationId) ?? [];
      entries.push({ lineKey, ...(lineName ? { lineName } : {}) });
      stationLines.set(stationId, entries);
    }
  }
  const lineKeyByExitLineName = new Map<string, string>();
  for (const [lineName, lineIds] of lineIdByName) {
    if (lineIds.length !== 1) continue; // 重名线路：跳过该 lineKey，不猜
    const lineId = lineIds[0]!;
    if (excludedLineIds.has(lineId)) continue;
    const line = input.lines.find((candidate) => candidate.id.trim() === lineId);
    if (line?.isPointOnly) continue;
    lineKeyByExitLineName.set(lineName, `${input.cityId}:${lineId}`);
  }

  const profiles: MaterialTransitStationProfile[] = [];
  let exitCount = 0;
  let stationCount = 0;
  let accessibleExitCount = 0;

  for (const station of input.stations) {
    const stationId = station.id.trim();
    if (!stationId || excludedStationIds.has(stationId)) continue;
    const rawExits = input.exits[stationId] ?? [];
    if (!rawExits.length) continue;
    const stationName = (station.cn ?? station.en ?? '').trim();
    const exitCodes = rawExits.map((exit) => clipText(exit.name ?? '', 40)).filter(Boolean);

    const accessibleExitCodes = deriveAccessibleElevatorExitCodes({
      facilities: input.facilities?.[stationId],
      exitCodes,
    });

    // 平铺出口：按原始顺序、按编号去重（同一编号在线路组里复用同一对象引用）。
    const flatByCode = new Map<string, MaterialTransitStationExit>();
    const mappedExits: MaterialTransitStationExit[] = [];
    for (const [index, exit] of rawExits.entries()) {
      const lineKeys = (exit.lines ?? []).flatMap((lineName) => {
        // 有轨/国铁等不在 data_lines.js 的线路名直接跳过；重名线路也已跳过。
        const lineKey = lineKeyByExitLineName.get(lineName.trim());
        return lineKey ? [lineKey] : [];
      });
      const uniqueLineKeys = [...new Set(lineKeys)];
      const mapped = buildMaterialTransitStationExit({
        exit,
        index,
        lineKeys: uniqueLineKeys,
        hasAccessibleElevator: accessibleExitCodes.has(clipText(exit.name ?? '', 40)),
      });
      mappedExits.push(mapped);
      if (!flatByCode.has(mapped.code)) flatByCode.set(mapped.code, mapped);
    }

    const stationLineEntries = stationLines.get(stationId) ?? [];
    const lineGroups = buildStationLineGroups(stationLineEntries, mappedExits);
    const mappedFacilities = buildMaterialTransitStationFacilities(input.facilities?.[stationId]);

    const isGroundStation =
      input.cityId === 'shenyang' && SHENYANG_LINE3_GROUND_STATION_NAMES.has(stationName);
    const profile: MaterialTransitStationProfile = {
      nodeId: stationId,
      exits: [...flatByCode.values()],
      ...(lineGroups.length ? { lineGroups } : {}),
      ...(mappedFacilities.length ? { facilities: mappedFacilities } : {}),
      ...(isGroundStation
        ? {
            structure: {
              position: 'ground' as const,
              overGround: true,
              ...(lineGroups.length
                ? { platforms: lineGroups.map((group) => ({ lineKeys: [group.lineKey] })) }
                : {}),
            },
          }
        : {}),
    };
    profiles.push(profile);
    stationCount += 1;
    exitCount += flatByCode.size;
    accessibleExitCount += [...flatByCode.values()].filter(
      (exit) => exit.hasAccessibleElevator,
    ).length;
  }

  return { profiles, exitCount, stationCount, accessibleExitCount };
}

/**
 * 按线路分组出口（`lineGroups`）：
 * - 出口带 `lines` 信息：一条出口可以同时属于多条线路（共用口），在每条线路组里各出现一次；
 * - 出口没有 `lines` 信息（实测大连全城如此）：单线站全部归该线；多线站按「共用口」
 *   给每条线各放一份，宁可重复也不丢资料——数据缺口由城市数据请求文档跟进；
 * - 多线站里部分出口有归属、部分没有时，未归属的出口同样按共用口补进每个线路组。
 */
function buildStationLineGroups(
  stationLineEntries: readonly StationLineEntry[],
  mappedExits: readonly MaterialTransitStationExit[],
): MaterialTransitStationLineGroup[] {
  if (!stationLineEntries.length || !mappedExits.length) return [];
  const groups = new Map<string, MaterialTransitStationLineGroup>();
  const groupFor = (lineKey: string): MaterialTransitStationLineGroup => {
    const existing = groups.get(lineKey);
    if (existing) return existing;
    const entry = stationLineEntries.find((candidate) => candidate.lineKey === lineKey);
    const group: MaterialTransitStationLineGroup = {
      lineKey,
      ...(entry?.lineName ? { lineName: entry.lineName } : {}),
      exits: [],
    };
    groups.set(lineKey, group);
    return group;
  };
  // 先按 data_lines.js 的线路顺序建组，保证展示顺序稳定。
  for (const entry of stationLineEntries) groupFor(entry.lineKey);

  const unattributed: MaterialTransitStationExit[] = [];
  for (const exit of mappedExits) {
    // 出口自身的 lineKeys 已由 buildMaterialTransitStationExit 映射过（可能为空）。
    if (!exit.lineKeys?.length) {
      unattributed.push(exit);
      continue;
    }
    for (const lineKey of exit.lineKeys) {
      const group = groups.get(lineKey);
      if (group && !group.exits.some((item) => item.code === exit.code)) {
        group.exits.push(exit);
      }
    }
  }
  // 未归属出口：单线站归该线；多线站按共用口给每条线各放一份。
  for (const group of groups.values()) {
    for (const exit of unattributed) {
      if (!group.exits.some((item) => item.code === exit.code)) group.exits.push(exit);
    }
  }
  // 过滤掉没有任何出口的组（例如出口只提到已关闭线路）。
  return [...groups.values()].filter((group) => group.exits.length > 0);
}
