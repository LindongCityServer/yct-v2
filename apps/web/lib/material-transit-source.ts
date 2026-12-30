import type {
  MaterialTransitNetworkSnapshot,
  MaterialTemplateField,
  TransitLineRouteMode,
  TransitLineRouteNodeSnapshot,
  TransitLineSegmentPathSnapshot,
  TransitOperationStatus,
} from '@yct/contracts';
import { toUppercasePinyin, toUppercaseRoadPinyin } from './chinese-pinyin';
import {
  dedupeMaterialTransitLineNumbers,
  getMaterialTransitLineSuffix,
  parseMaterialTransitLineDisplay,
} from './material-line-display';
import {
  findMaterialRoadAtCoordinate,
  listMaterialMapMarkers,
  listMaterialLocations,
  type MaterialLocationOption,
} from './material-location-source';
import { findMaterialTransitLineNumber } from './entity-translation-store';
import { readMapSpatialProfile } from './map-spatial-profile-store';
import { readMaterialTransitOverview } from './transit-data';
// 与物料面板的「首班 / 末班」输入共用同一套格式，避免手填值与服务器线网生成值样式不一致。
import { formatServiceTimeRange } from './material-service-time';
import {
  findMaterialTransitNetworkLine,
  findMaterialTransitNetworkLineByKey,
  findMaterialTransitNetworkNodeByName,
  findMaterialTransitNetworkPath,
  getMaterialTransitNetworkEdgePoints,
  listMaterialTransitNetworkLineStations,
  resolveMaterialTransitNetworkRoute,
  type MaterialTransitNetworkLineMatch,
  type MaterialTransitNetworkRoute,
} from './rmp-transit-network';
import { resolveLineMapTransfers } from './line-map-transfers';
import { resolveMetroLineEnglishName } from './metro-wayfinding-import';
import { buildVisualRoadGraph, resolveVisualRoute } from './transit-line-visual-routing';
import {
  buildBusEntranceIndex,
  findBusEntrance,
  getBusStopBindingIds,
} from './transit-bus-entrance';
import type { TransitLineStopSummary, TransitLineSummary, TransitOverview } from './legacy-transit';
import { getTransitStopLocationMarkerIdsForDirection } from './transit-stop-location';
import {
  collectTransitRouteMapContextRoads,
  TRANSIT_ROUTE_MAP_MAXIMUM_CONTEXT_ROADS,
  type TransitRouteMapLayoutSize,
} from './transit-route-map-view';

export type MaterialTransitDirection = 'east' | 'west' | 'north' | 'south';
export type MaterialTransitTerminalRole = 'origin' | 'terminal';
export type MaterialTransitTravelDirection = 'forward' | 'reverse';
type MaterialTransitLineDirection = MaterialTransitDirection | 'unknown';

export interface MaterialTransitLineOption {
  id: string;
  name: string;
  mode: string;
  operationStatus: TransitOperationStatus;
  color?: string;
  operator?: string;
  stationCount: number;
  stations: Array<{
    stationSourceId: string;
    stationName: string;
  }>;
}

export interface MaterialTransitStationLineOption {
  id: string;
  lineId: string;
  travelDirection: MaterialTransitTravelDirection;
  name: string;
  operator?: string;
  firstLastBus: string;
  firstBus?: string;
  lastBus?: string;
  destinationName: string;
  stationNames: string[];
  currentStationIndex: number;
  nextStationName?: string;
  direction: MaterialTransitLineDirection;
  isOriginAtStation: boolean;
  isTerminalAtStation: boolean;
}

export interface MaterialTransitStationOption {
  markerId: string;
  stationSourceId: string;
  stationName: string;
  coordinate?: [number, number];
  directionOptions: Array<{ value: MaterialTransitDirection; label: string }>;
  lines: MaterialTransitStationLineOption[];
}

/** 同一批线网派生的站表与目录；机器人候选池复用它，避免 prepare 再冷读整张站表。 */
export interface MaterialTransitStationSourceContext {
  readonly stations: readonly MaterialTransitStationOption[];
  readonly overview: TransitOverview;
}

interface TransitStationLineCandidate extends Omit<MaterialTransitStationLineOption, 'direction'> {
  stationStopIndex: number;
}

export async function listMaterialTransitLines(): Promise<MaterialTransitLineOption[]> {
  const overview = await readMaterialTransitOverview();
  return overview.lines
    .map((line) => ({
      id: line.id,
      name: line.name,
      mode: line.mode,
      operationStatus: line.operationStatus,
      color: line.color,
      operator: line.operator,
      stationCount: line.stationCount,
      stations: line.stationStops.flatMap((stop) =>
        stop.stationSourceId
          ? [{ stationSourceId: stop.stationSourceId, stationName: stop.stationName }]
          : [],
      ),
    }))
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
}

/**
 * 以公交站标记点为入口组织可用线路。方向按道路主走向归为东西或南北；
 * 无法获得相邻站点或道路坐标时保留为 unknown，不与已识别方向混选。
 */
export async function listMaterialTransitStations(
  options: { overview?: TransitOverview } = {},
): Promise<MaterialTransitStationOption[]> {
  const [overview, locations] = await Promise.all([
    options.overview ?? readMaterialTransitOverview(),
    listMaterialLocations(),
  ]);
  const busStopLocations = locations.filter(
    (location) => location.categoryId.trim().toLowerCase() === 'bus-stop',
  );
  const locationByMarkerId = new Map(
    busStopLocations.map((location) => [getMarkerId(location.id), location] as const),
  );
  const locationByName = new Map(
    busStopLocations.map((location) => [normalizeStationName(location.label), location] as const),
  );
  const coordinateByStationSourceId = new Map<string, [number, number]>();

  for (const line of overview.lines) {
    if (line.mode !== 'bus') {
      continue;
    }
    for (const stop of line.stationStops) {
      if (!stop.stationSourceId || coordinateByStationSourceId.has(stop.stationSourceId)) {
        continue;
      }
      const location = findBusStopLocation(stop, 'forward', locationByMarkerId, locationByName);
      if (location?.coordinate) {
        coordinateByStationSourceId.set(stop.stationSourceId, location.coordinate);
      }
    }
  }

  const candidateByMarkerId = new Map<
    string,
    {
      marker: MaterialLocationOption;
      stationSourceId: string;
      stationName: string;
      candidates: TransitStationLineCandidate[];
    }
  >();

  for (const line of overview.lines) {
    if (line.mode !== 'bus') {
      continue;
    }
    line.stationStops.forEach((stop, stationStopIndex) => {
      if (!stop.stationSourceId) {
        return;
      }
      for (const lineCandidate of createTransitStationLineCandidates(line, stationStopIndex)) {
        const location = findBusStopLocation(
          stop,
          lineCandidate.travelDirection,
          locationByMarkerId,
          locationByName,
        );
        if (!location) {
          continue;
        }
        const markerId = getMarkerId(location.id);
        const current = candidateByMarkerId.get(markerId) ?? {
          marker: location,
          stationSourceId: stop.stationSourceId,
          stationName: stop.stationName,
          candidates: [],
        };
        if (!current.candidates.some((candidate) => candidate.id === lineCandidate.id)) {
          current.candidates.push(lineCandidate);
        }
        candidateByMarkerId.set(markerId, current);
      }
    });
  }

  const stations = await Promise.all(
    Array.from(candidateByMarkerId.entries()).map(async ([markerId, candidate]) => {
      const road = candidate.marker.coordinate
        ? await findMaterialRoadAtCoordinate(candidate.marker.coordinate)
        : undefined;
      const lines = candidate.candidates
        .map(({ stationStopIndex, travelDirection, ...line }) => ({
          ...line,
          travelDirection,
          direction: resolveTransitLineDirection({
            line: overview.lines.find((item) => item.id === line.lineId),
            stationStopIndex,
            travelDirection,
            stationCoordinate: candidate.marker.coordinate,
            coordinateByStationSourceId,
            road,
          }),
        }))
        .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
      return {
        markerId,
        stationSourceId: candidate.stationSourceId,
        stationName: candidate.stationName,
        coordinate: candidate.marker.coordinate,
        directionOptions: resolveMaterialTransitDirectionOptions(road),
        lines,
      };
    }),
  );

  return stations.sort(
    (left, right) =>
      left.stationName.localeCompare(right.stationName, 'zh-CN') ||
      left.markerId.localeCompare(right.markerId),
  );
}

/** 方向/站名版式的公共派生：按行车方向取终点与下一站。 */
function resolveMetroSignStations(input: {
  stationNames: string[];
  stationPinyin: string[];
  currentIndex: number;
  travelDirection: 'first' | 'last';
}): {
  terminalName: string;
  terminalNamePinyin: string;
  nextStationName: string;
  nextStationPinyin: string;
} {
  const lastIndex = Math.max(input.stationNames.length - 1, 0);
  const index = Math.min(Math.max(input.currentIndex, 0), lastIndex);
  const terminalIndex = input.travelDirection === 'first' ? 0 : lastIndex;
  const nextIndex = input.travelDirection === 'first' ? index - 1 : index + 1;
  const isTerminal = nextIndex < 0 || nextIndex > lastIndex;
  return {
    terminalName: input.stationNames[terminalIndex] ?? '',
    terminalNamePinyin: input.stationPinyin[terminalIndex] ?? '',
    nextStationName: isTerminal ? '终点站' : (input.stationNames[nextIndex] ?? ''),
    nextStationPinyin: isTerminal ? 'Terminal' : (input.stationPinyin[nextIndex] ?? ''),
  };
}

export async function resolveTransitLineMaterialInput(input: {
  lineId: string;
  stationSourceId?: string;
  networkLineKey?: string;
  networkNodeId?: string;
  fields: MaterialTemplateField[];
  networkGeometry?: MaterialTransitNetworkSnapshot;
  /** 用户在数据来源模式下显式覆盖的字段（如行车方向），参与下一站与终点派生。 */
  overrides?: Record<string, string>;
}): Promise<{ values: Record<string, string>; sourceRef: string }> {
  if (input.networkLineKey && input.networkGeometry) {
    return resolveProjectTransitLineMaterialInput({
      lineKey: input.networkLineKey,
      nodeId: input.networkNodeId,
      fields: input.fields,
      networkGeometry: input.networkGeometry,
      overrides: input.overrides,
    });
  }
  const overview = await readMaterialTransitOverview();
  const line = overview.lines.find((item) => item.id === input.lineId);
  if (!line) {
    throw new Error('所选线路不存在或尚未发布。');
  }
  const selectedStop = input.stationSourceId
    ? line.stationStops.find((item) => item.stationSourceId === input.stationSourceId)
    : line.stationStops[0];
  if (input.stationSourceId && !selectedStop) {
    throw new Error('所选站点不属于当前线路或尚未发布。');
  }
  const destination = line.lastStationName ?? line.stationNames.at(-1) ?? '';
  const candidates: Record<string, string> = {
    lineName: line.name,
    stationName: selectedStop?.stationName ?? line.firstStationName ?? '',
    destinationName: destination,
    operator: line.operator ?? '',
    roadName: line.name,
    roadNameEn: '',
    direction: `${line.firstStationName ?? ''} - ${destination}`.trim(),
  };
  // 站名 / 方向版式需要的派生值：拼音、下一站、开往终点与线路编号。
  const travelDirection = input.overrides?.travelDirection === 'first' ? 'first' : 'last';
  const serviceStationPinyin = line.stationNames.map((name) => toUppercasePinyin(name));
  const lineDisplay = parseMaterialTransitLineDisplay(line.name);
  Object.assign(
    candidates,
    resolveMetroSignStations({
      stationNames: line.stationNames,
      stationPinyin: serviceStationPinyin,
      currentIndex: Math.max(selectedStop ? line.stationStops.indexOf(selectedStop) : 0, 0),
      travelDirection,
    }),
    {
      stationNamePinyin: toUppercasePinyin(candidates.stationName ?? ''),
      lineLabel: lineDisplay.number || line.name,
      lineEnglishLabel: lineDisplay.number
        ? `Line ${lineDisplay.number}`
        : resolveMetroLineEnglishName(line.name) || line.name,
    },
  );
  const networkLineMatch = input.networkGeometry
    ? findMaterialTransitNetworkLine(input.networkGeometry, {
        name: line.name,
        color: line.color,
        stationNames: line.stationNames,
      })
    : undefined;
  candidates.accentColor = networkLineMatch?.color ?? line.color ?? '';
  if (input.fields.some((field) => field.key === 'routeStations')) {
    // 地铁横版 / 竖版线路图以整条线路为输入，站序、当前站与换乘线路都由所选线路派生。
    candidates.routeStations = line.stationNames.join('\n');
    candidates.currentStationIndex = String(
      Math.max(selectedStop ? line.stationStops.indexOf(selectedStop) : 0, 0),
    );
    if (input.fields.some((field) => field.key === 'transferLines')) {
      // 换乘推导走独立的线路解析层：服务端与工作台共用同一套规则，
      // 不再在这里维护第二份「同名站点 + 同类型线路」遍历。
      candidates.transferLines = resolveLineMapTransfers({
        source: 'server',
        line: toLineMapServerLine(line),
        lines: overview.lines.map(toLineMapServerLine),
      }).transferLines;
    }
  }
  return {
    values: mapTemplateFields(input.fields, candidates),
    sourceRef: appendTransitNetworkSourceRef(
      `transit_line:${line.id}${selectedStop?.stationSourceId ? `:${selectedStop.stationSourceId}` : ''}`,
      input.networkGeometry,
      Boolean(networkLineMatch),
    ),
  };
}

function resolveProjectTransitLineMaterialInput(input: {
  lineKey: string;
  nodeId?: string;
  fields: MaterialTemplateField[];
  networkGeometry: MaterialTransitNetworkSnapshot;
  overrides?: Record<string, string>;
}): { values: Record<string, string>; sourceRef: string } {
  const line = findMaterialTransitNetworkLineByKey(input.networkGeometry, input.lineKey);
  if (!line) {
    throw new Error('所选项目线路不存在。');
  }
  const stations = listMaterialTransitNetworkLineStations(input.networkGeometry, input.lineKey);
  if (!stations.length) {
    throw new Error('所选项目线路没有可用站点。');
  }
  const currentStationIndex = Math.max(
    stations.findIndex((station) => station.id === input.nodeId),
    0,
  );
  const nodeById = new Map(input.networkGeometry.nodes.map((node) => [node.id, node] as const));
  // 换乘推导交给线路解析层：一次判定整条线路，索引（节点 → 线路键、站名 → 线路键）
  // 在那里统一构建，避免这里每个站再遍历一遍整张线网。
  const transferLines = resolveLineMapTransfers({
    source: 'rmp',
    lineKey: input.lineKey,
    snapshot: input.networkGeometry,
  }).transferLines;
  const candidates: Record<string, string> = {
    lineName: line.lineName ?? line.lineKey,
    stationName: stations[currentStationIndex]?.name ?? '',
    destinationName: stations.at(-1)?.name ?? '',
    accentColor: line.color,
    routeStations: stations.map((station) => station.name).join('\n'),
    currentStationIndex: String(currentStationIndex),
    transferLines,
  };
  // 站名 / 方向版式：拼音优先使用 RMP 的第二语言名（意译英文），缺失时才回退拼音。
  const stationPinyin = stations.map((station) => {
    const node = nodeById.get(station.id);
    return node?.names[1] ?? toUppercasePinyin(node?.names[0] ?? station.name);
  });
  const lineDisplay = parseMaterialTransitLineDisplay(line.lineName ?? line.lineKey);
  Object.assign(
    candidates,
    resolveMetroSignStations({
      stationNames: stations.map((station) => station.name),
      stationPinyin,
      currentIndex: currentStationIndex,
      travelDirection: input.overrides?.travelDirection === 'first' ? 'first' : 'last',
    }),
    {
      stationNamePinyin:
        stationPinyin[currentStationIndex] ?? toUppercasePinyin(candidates.stationName ?? ''),
      lineLabel: lineDisplay.number || line.lineName || line.lineKey,
      lineEnglishLabel:
        line.secondaryLineName ||
        (lineDisplay.number
          ? `Line ${lineDisplay.number}`
          : resolveMetroLineEnglishName(line.lineName ?? '') || line.lineName || line.lineKey),
    },
  );
  return {
    values: mapTemplateFields(input.fields, candidates),
    sourceRef: `transit_network_project_line:v${input.networkGeometry.version};line=${input.lineKey};station=${input.nodeId ?? ''}`,
  };
}

/** 服务器线路 → 换乘解析层输入：站序、类型、编号与颜色口径都在解析层统一处理。 */
function toLineMapServerLine(line: TransitLineSummary) {
  return {
    id: line.id,
    name: line.name,
    mode: line.mode,
    color: line.color,
    stationNames: line.stationNames,
  };
}

export async function resolveTransitStationMaterialInput(
  input: {
    terminalRole?: MaterialTransitTerminalRole;
    fields: MaterialTemplateField[];
    networkGeometry?: MaterialTransitNetworkSnapshot;
  } & (
    | {
        stationMarkerId: string;
        direction: MaterialTransitDirection;
        lineIds: string[];
      }
    | {
        networkNodeId: string;
        lineSelections: Array<{
          lineKey: string;
          direction: MaterialTransitDirection;
        }>;
      }
  ),
  sourceContext?: MaterialTransitStationSourceContext,
): Promise<{ values: Record<string, string>; sourceRef: string }> {
  if ('networkNodeId' in input) {
    return resolveTransitNetworkStationMaterialInput(input);
  }
  // 机器人传入与候选池相同的快照；工作台不传时保留实时解析行为。
  // 线路编号人工覆盖、需要 routeMapData 时的道路图仍按原逻辑读取。
  const [stations, overview] = sourceContext
    ? ([sourceContext.stations, sourceContext.overview] as const)
    : await Promise.all([listMaterialTransitStations(), readMaterialTransitOverview()]);
  const station = stations.find((item) => item.markerId === input.stationMarkerId);
  if (!station) {
    throw new Error('所选公交站标记点不存在或未关联已发布的公交线路。');
  }
  const selectableLines = station.lines.filter((line) => line.direction === input.direction);
  const selectedLines = input.lineIds.map((lineId) => {
    const line = selectableLines.find((candidate) => candidate.id === lineId);
    if (!line) {
      throw new Error('所选线路不经过当前站点，或与选择的道路方向不符。');
    }
    return line;
  });
  if (new Set(input.lineIds).size !== input.lineIds.length) {
    throw new Error('公交线路不能重复选择。');
  }
  const maximumLineCount = resolveTemplateLineCapacity(input.fields);
  const requiresTerminalRole = input.fields.some((field) => field.key === 'terminalRole');
  if (requiresTerminalRole && !input.terminalRole) {
    throw new Error('始发终点模板必须选择始发站或终点站。');
  }
  if (
    input.terminalRole &&
    selectedLines.some((line) =>
      input.terminalRole === 'origin' ? !line.isOriginAtStation : !line.isTerminalAtStation,
    )
  ) {
    throw new Error(
      input.terminalRole === 'origin' ? '所选线路并非在当前站始发。' : '所选线路并非在当前站终到。',
    );
  }

  const candidates: Record<string, string> = {
    stationName: station.stationName,
    stationNamePinyin: toUppercaseRoadPinyin(station.stationName),
  };
  const lineDisplays = await Promise.all(
    selectedLines.map((line) => resolveMaterialTransitLineDisplay(line.lineId, line.name)),
  );
  // 线路概览等多槽位版式只写线路编号：同一编号的上下行重复记录、区间 / 支线
  // （`152路` 与 `152路区间` 都显示为「152」）只占一个槽位，避免自动套用出重复编号。
  const resolvedSlots = selectedLines.map((line, index) => ({
    line,
    display: lineDisplays[index]!,
  }));
  const slots =
    maximumLineCount > 1
      ? dedupeMaterialTransitLineNumbers(
          resolvedSlots,
          (slot) => slot.display.number || slot.line.name,
        )
      : resolvedSlots;
  if (slots.length > maximumLineCount) {
    throw new Error(`当前模板最多支持 ${maximumLineCount} 条公交线路。`);
  }
  const sourceSelectionRef = `marker=${station.markerId};direction=${input.direction};lines=${slots
    .map((slot) => slot.line.id)
    .join(',')}`;
  const primaryLine = slots[0]?.line;
  const primaryOverviewLine = primaryLine
    ? overview.lines.find((line) => line.id === primaryLine.lineId)
    : undefined;
  const usesRouteMapData = input.fields.some((field) => field.key === 'routeMapData');
  const routeMapLayout = resolveTransitRouteMapLayout(input.fields);
  const routeMap =
    primaryLine && usesRouteMapData
      ? await createTransitRouteMapData({
          line: primaryOverviewLine,
          travelDirection: primaryLine.travelDirection,
          currentStationIndex: primaryLine.currentStationIndex,
          networkGeometry: input.networkGeometry,
          layout: routeMapLayout,
        })
      : { data: '', usedImportedGeometry: false };
  const networkLineMatch =
    input.networkGeometry && primaryOverviewLine
      ? findMaterialTransitNetworkLine(input.networkGeometry, {
          name: primaryOverviewLine.name,
          color: primaryOverviewLine.color,
          stationNames: primaryOverviewLine.stationNames,
        })
      : undefined;
  candidates.accentColor = networkLineMatch?.color ?? primaryOverviewLine?.color ?? '';
  slots.forEach(({ line, display: lineDisplay }, index) => {
    const slot = index + 1;
    const lineNumber = lineDisplay?.number ?? '';
    candidates[`route${slot}Number`] = lineNumber;
    candidates[`route${slot}FirstLast`] = line.firstLastBus;
    if (index === 0) {
      candidates.routeNumber = lineNumber;
      candidates.routeSuffix = lineDisplay?.suffix ?? '路';
      candidates.routeFirstLast = line.firstLastBus;
      candidates.nextStation = line.isTerminalAtStation ? '终 点 站' : (line.nextStationName ?? '');
      candidates.routeStationState = line.isTerminalAtStation ? 'terminal_station' : 'next_station';
      candidates.routeOrigin = line.stationNames[0] ?? '';
      candidates.routeTerminal = line.destinationName;
      candidates.routeStations = line.stationNames.join('\n');
      candidates.currentStationIndex = String(line.currentStationIndex);
      candidates.routeServiceTime = formatServiceTimeRange(line.firstBus, line.lastBus);
      candidates.operator = line.operator ?? '';
      candidates.footerText = line.destinationName ? `开往 ${line.destinationName}` : '';
      candidates.routeMapData = routeMap.data;
    }
  });
  if (input.terminalRole) {
    candidates.terminalRole = input.terminalRole === 'origin' ? '始发站' : '终点站';
  }
  return {
    values: mapTemplateFields(input.fields, candidates),
    sourceRef: appendTransitNetworkSourceRef(
      `transit_station:${sourceSelectionRef}${input.terminalRole ? `;terminal=${input.terminalRole}` : ''}`,
      input.networkGeometry,
      usesRouteMapData ? routeMap.usedImportedGeometry : Boolean(networkLineMatch),
    ),
  };
}

function resolveTransitNetworkStationMaterialInput(input: {
  networkNodeId: string;
  lineSelections: Array<{
    lineKey: string;
    direction: MaterialTransitDirection;
  }>;
  terminalRole?: MaterialTransitTerminalRole;
  fields: MaterialTemplateField[];
  networkGeometry?: MaterialTransitNetworkSnapshot;
}): { values: Record<string, string>; sourceRef: string } {
  const snapshot = input.networkGeometry;
  if (!snapshot) {
    throw new Error('项目站点选择缺少导入的线网数据。');
  }
  const station = snapshot.nodes.find(
    (node) => node.id === input.networkNodeId && node.kind === 'station' && node.names.length,
  );
  if (!station) {
    throw new Error('所选项目站点不存在。');
  }
  if (
    new Set(input.lineSelections.map((selection) => selection.lineKey)).size !==
    input.lineSelections.length
  ) {
    throw new Error('项目线路不能重复选择。');
  }
  const maximumLineCount = resolveTemplateLineCapacity(input.fields);

  const routes = input.lineSelections.map((selection) => {
    const route = resolveMaterialTransitNetworkRoute(snapshot, {
      nodeId: station.id,
      lineKey: selection.lineKey,
      direction: selection.direction,
    });
    if (!route) {
      throw new Error('所选项目线路不经过当前站点，或与选择的图上方向不符。');
    }
    const orderedStations = route.nodeIds.flatMap((nodeId) => {
      const node = snapshot.nodes.find((candidate) => candidate.id === nodeId);
      return node?.kind === 'station' && node.names.length ? [node] : [];
    });
    const currentStationIndex = orderedStations.findIndex((node) => node.id === station.id);
    if (currentStationIndex < 0) {
      throw new Error('无法在项目线路中定位当前站点。');
    }
    return { route, orderedStations, currentStationIndex, selection };
  });
  // 与服务器线网同一口径：概览牌一个槽位只写一个编号，区间 / 支线等同号线路只保留第一条。
  const resolvedSlots = routes.map((route) => {
    const lineName =
      route.route.line.lineName ??
      route.route.line.lineKey.split(':').at(-1) ??
      route.route.line.lineKey;
    return { ...route, lineName, display: parseMaterialTransitLineDisplay(lineName) };
  });
  const slots =
    maximumLineCount > 1
      ? dedupeMaterialTransitLineNumbers(
          resolvedSlots,
          (slot) => slot.display.number || slot.lineName,
        )
      : resolvedSlots;
  if (slots.length > maximumLineCount) {
    throw new Error(`当前模板最多支持 ${maximumLineCount} 条公交线路。`);
  }

  const candidates: Record<string, string> = {
    stationName: station.names[0] ?? '',
    stationNamePinyin: station.names[1] ?? toUppercaseRoadPinyin(station.names[0] ?? ''),
  };
  slots.forEach(({ route, orderedStations, currentStationIndex, display: lineDisplay }, index) => {
    const slot = index + 1;
    candidates[`route${slot}Number`] = lineDisplay.number;
    candidates[`route${slot}FirstLast`] = '';
    if (index !== 0) return;

    const destinationName = orderedStations.at(-1)?.names[0] ?? '';
    const nextStationName = orderedStations[currentStationIndex + 1]?.names[0] ?? '';
    const isTerminal = currentStationIndex === orderedStations.length - 1;
    candidates.accentColor = route.line.color;
    candidates.routeNumber = lineDisplay.number;
    candidates.routeSuffix = lineDisplay.suffix;
    candidates.routeFirstLast = '';
    candidates.nextStation = isTerminal ? '终 点 站' : nextStationName;
    candidates.routeStationState = isTerminal ? 'terminal_station' : 'next_station';
    candidates.routeOrigin = orderedStations[0]?.names[0] ?? '';
    candidates.routeTerminal = destinationName;
    candidates.routeStations = orderedStations.map((node) => node.names[0] ?? '').join('\n');
    candidates.currentStationIndex = String(currentStationIndex);
    candidates.routeServiceTime = '';
    candidates.operator = '';
    candidates.footerText = destinationName ? `开往 ${destinationName}` : '';
    candidates.routeMapData = createProjectTransitRouteMapData({
      snapshot,
      route,
      orderedStations,
      currentStationIndex,
      layout: resolveTransitRouteMapLayout(input.fields),
    });
  });
  if (input.terminalRole) {
    candidates.terminalRole = input.terminalRole === 'origin' ? '始发站' : '终点站';
  }
  return {
    values: mapTemplateFields(input.fields, candidates),
    sourceRef: `transit_network_project:v${snapshot.version};station=${station.id};lines=${slots
      .map((slot) => `${slot.selection.lineKey}@${slot.selection.direction}`)
      .join(',')}`,
  };
}

const defaultTransitRouteMapLayout: TransitRouteMapLayoutSize = { width: 72, height: 106 };

/** 走向图版位：数据层按它和渲染层用同一套视野取周边道路。 */
function resolveTransitRouteMapLayout(fields: MaterialTemplateField[]): TransitRouteMapLayoutSize {
  const glyph = fields.find((field) => field.key === 'routeMapData')?.glyph;
  return glyph
    ? { width: glyph.layoutWidth, height: glyph.layoutHeight }
    : defaultTransitRouteMapLayout;
}

function createProjectTransitRouteMapData(input: {
  snapshot: MaterialTransitNetworkSnapshot;
  route: MaterialTransitNetworkRoute;
  orderedStations: MaterialTransitNetworkSnapshot['nodes'];
  currentStationIndex: number;
  layout: TransitRouteMapLayoutSize;
}): string {
  const routeCoordinates: Array<[number, number]> = [];
  for (const step of input.route.steps) {
    appendRouteCoordinates(
      routeCoordinates,
      getMaterialTransitNetworkEdgePoints(input.snapshot, step.edge, step.reverse),
    );
  }
  const transfers = input.orderedStations.flatMap((node, index) => {
    const colors = Array.from(
      new Set(node.lineColors.filter((color) => color !== input.route.line.color)),
    ).slice(0, 8);
    return colors.length
      ? [
          [roundMapNumber(node.x), roundMapNumber(node.y), index, colors] as [
            number,
            number,
            number,
            string[],
          ],
        ]
      : [];
  });
  const sampledRoute = sampleRouteCoordinates(routeCoordinates, 120).map(roundCoordinate);
  const payload: TransitRouteMapPayload = {
    route: sampledRoute,
    roads: createImportedNetworkContextSegments({
      snapshot: input.snapshot,
      selectedLine: input.route.line,
      route: sampledRoute,
      layout: input.layout,
    }),
    stations: input.orderedStations.map((node, index) => [
      roundMapNumber(node.x),
      roundMapNumber(node.y),
      index,
    ]),
    transfers,
    currentStationIndex: input.currentStationIndex,
  };
  return serializeTransitRouteMapPayload(payload);
}

interface TransitRouteMapPayload {
  route: Array<[number, number]>;
  roads: Array<[number, number, number, number]>;
  stations: Array<[number, number, number]>;
  transfers?: Array<[number, number, number, string[]]>;
  currentStationIndex: number;
}

async function createTransitRouteMapData(input: {
  line: TransitLineSummary | undefined;
  travelDirection: MaterialTransitTravelDirection;
  currentStationIndex: number;
  networkGeometry?: MaterialTransitNetworkSnapshot;
  layout: TransitRouteMapLayoutSize;
}): Promise<{ data: string; usedImportedGeometry: boolean }> {
  if (!input.line) {
    return { data: '', usedImportedGeometry: false };
  }
  if (input.networkGeometry) {
    const imported = createImportedTransitRouteMapData({
      line: input.line,
      travelDirection: input.travelDirection,
      currentStationIndex: input.currentStationIndex,
      networkGeometry: input.networkGeometry,
      layout: input.layout,
    });
    if (imported) {
      return { data: imported, usedImportedGeometry: true };
    }
  }
  const [locations, markers, mapSpatialProfile] = await Promise.all([
    listMaterialLocations(),
    listMaterialMapMarkers(),
    readMapSpatialProfile(),
  ]);
  // 物料选择器使用 poi:…，地图与公交绑定使用 poi-…；保留原选择器 ID。
  const mapId = (id: string) => (id.startsWith('poi:') ? `poi-${id.slice(4)}` : getMarkerId(id));
  const locationByMarkerId = new Map(
    locations.flatMap((location) =>
      [getMarkerId(location.id), mapId(location.id)].map((id) => [id, location] as const),
    ),
  );
  const locationByName = new Map(
    locations.map((location) => [normalizeStationName(location.label), location] as const),
  );
  const orderedStops =
    input.travelDirection === 'forward'
      ? input.line.stationStops
      : [...input.line.stationStops].reverse();
  const entranceIndex =
    input.line.mode === 'bus' && input.line.routeMode !== 'straight'
      ? buildBusEntranceIndex(markers.map((marker) => ({ ...marker, id: mapId(marker.id) })))
      : undefined;
  const locatedStops = orderedStops.map((stop, index) => {
    const location = findBusStopLocation(
      stop,
      input.travelDirection,
      locationByMarkerId,
      locationByName,
    );
    const ids = getBusStopBindingIds(stop, input.travelDirection).map(mapId);
    if (!ids.length && location) ids.push(mapId(location.id));
    const entrance =
      entranceIndex &&
      location?.coordinate &&
      findBusEntrance(entranceIndex, ids, location.coordinate);
    return { coordinate: location?.coordinate, entrance, index, stop };
  });
  const graph = buildVisualRoadGraph(markers, mapSpatialProfile.roadTiming.junctionSnapTolerance, {
    defaultY: mapSpatialProfile.defaultY,
    verticalTolerance: mapSpatialProfile.verticalTolerance,
    worldId: mapSpatialProfile.worldId,
  });
  const route: Array<[number, number]> = [];
  const controls: Array<[number, number]> = [];
  const entrances = new Map<number, [number, number]>();
  const flushRoad = () => {
    if (!controls.length) return;
    appendRouteCoordinates(
      route,
      resolveVisualRoute(
        controls,
        'road',
        graph,
        input.line?.mode === 'coach' ? 'coach' : 'bus',
        entrances,
      ).coordinates,
    );
    controls.length = 0;
    entrances.clear();
  };
  for (let index = 1; index < locatedStops.length; index += 1) {
    const previous = locatedStops[index - 1];
    const current = locatedStops[index];
    if (!previous?.coordinate || !current?.coordinate) {
      flushRoad();
      continue;
    }
    const configuredSegment = getConfiguredTransitSegment(
      input.line,
      previous.stop,
      current.stop,
      input.travelDirection,
    );
    const waypoints = configuredSegment?.waypoints ?? [];
    const mode =
      input.line.routeMode ??
      configuredSegment?.mode ??
      (input.line.mode === 'bus' || input.line.mode === 'coach' ? 'road' : 'straight');
    if (mode === 'straight') {
      flushRoad();
      appendRouteCoordinates(route, [previous.coordinate, ...waypoints, current.coordinate]);
      continue;
    }
    if (!controls.length) {
      if (previous.entrance) entrances.set(0, previous.entrance);
      controls.push(previous.coordinate);
    }
    controls.push(...waypoints);
    if (current.entrance) entrances.set(controls.length, current.entrance);
    controls.push(current.coordinate);
  }
  flushRoad();
  if (!route.length) {
    appendRouteCoordinates(
      route,
      locatedStops.flatMap((stop) => (stop.coordinate ? [stop.coordinate] : [])),
    );
  }
  if (route.length < 2) {
    return { data: '', usedImportedGeometry: false };
  }

  const sampledRoute = sampleRouteCoordinates(route, 120).map(roundCoordinate);
  const roads = graph
    ? collectTransitRouteMapContextRoads({
        segments: graph.roadSegments.map(
          (segment) =>
            [segment.start[0], segment.start[1], segment.end[0], segment.end[1]] as [
              number,
              number,
              number,
              number,
            ],
        ),
        route: sampledRoute,
        layout: input.layout,
        maximumCount: TRANSIT_ROUTE_MAP_MAXIMUM_CONTEXT_ROADS,
      })
    : [];
  const payload: TransitRouteMapPayload = {
    route: sampledRoute,
    roads,
    stations: locatedStops.flatMap((stop) =>
      stop.coordinate
        ? [[roundMapNumber(stop.coordinate[0]), roundMapNumber(stop.coordinate[1]), stop.index]]
        : [],
    ),
    currentStationIndex: input.currentStationIndex,
  };
  return { data: serializeTransitRouteMapPayload(payload), usedImportedGeometry: false };
}

function createImportedTransitRouteMapData(input: {
  line: TransitLineSummary;
  travelDirection: MaterialTransitTravelDirection;
  currentStationIndex: number;
  networkGeometry: MaterialTransitNetworkSnapshot;
  layout: TransitRouteMapLayoutSize;
}): string | undefined {
  const lineMatch = findMaterialTransitNetworkLine(input.networkGeometry, {
    name: input.line.name,
    color: input.line.color,
    stationNames: input.line.stationNames,
  });
  if (!lineMatch) return undefined;
  const orderedStops =
    input.travelDirection === 'forward'
      ? input.line.stationStops
      : [...input.line.stationStops].reverse();
  const locatedStops = orderedStops.map((stop, index) => ({
    index,
    node: findMaterialTransitNetworkNodeByName(
      input.networkGeometry,
      stop.stationName,
      lineMatch.nodeIds,
    ),
  }));
  if (locatedStops.filter((stop) => stop.node).length < 2) return undefined;

  const route: Array<[number, number]> = [];
  for (let index = 1; index < locatedStops.length; index += 1) {
    const previous = locatedStops[index - 1]?.node;
    const current = locatedStops[index]?.node;
    if (!previous || !current) return undefined;
    const path = findMaterialTransitNetworkPath(
      input.networkGeometry,
      lineMatch.edgeIds,
      previous.id,
      current.id,
    );
    if (!path) return undefined;
    for (const step of path) {
      appendRouteCoordinates(
        route,
        getMaterialTransitNetworkEdgePoints(input.networkGeometry, step.edge, step.reverse),
      );
    }
  }
  if (route.length < 2) return undefined;

  const sampledRoute = sampleRouteCoordinates(route, 120).map(roundCoordinate);
  const roads = createImportedNetworkContextSegments({
    snapshot: input.networkGeometry,
    selectedLine: lineMatch,
    route: sampledRoute,
    layout: input.layout,
  });
  const transfers = locatedStops.flatMap((stop) => {
    if (!stop.node) return [];
    const colors = stop.node.lineColors.filter((color) => color !== lineMatch.color);
    return colors.length
      ? [
          [
            roundMapNumber(stop.node.x),
            roundMapNumber(stop.node.y),
            stop.index,
            Array.from(new Set(colors)).slice(0, 8),
          ] as [number, number, number, string[]],
        ]
      : [];
  });
  const payload: TransitRouteMapPayload = {
    route: sampledRoute,
    roads,
    stations: locatedStops.flatMap((stop) =>
      stop.node ? [[roundMapNumber(stop.node.x), roundMapNumber(stop.node.y), stop.index]] : [],
    ),
    transfers,
    currentStationIndex: input.currentStationIndex,
  };
  return serializeTransitRouteMapPayload(payload);
}

function createImportedNetworkContextSegments(input: {
  snapshot: MaterialTransitNetworkSnapshot;
  selectedLine: MaterialTransitNetworkLineMatch;
  route: Array<[number, number]>;
  layout: TransitRouteMapLayoutSize;
}): Array<[number, number, number, number]> {
  const segments: Array<[number, number, number, number]> = [];
  for (const edge of input.snapshot.edges) {
    if (input.selectedLine.edgeIds.has(edge.id)) continue;
    const points = getMaterialTransitNetworkEdgePoints(input.snapshot, edge);
    for (let index = 1; index < points.length; index += 1) {
      const previous = points[index - 1];
      const current = points[index];
      if (!previous || !current) continue;
      segments.push([previous[0], previous[1], current[0], current[1]]);
    }
  }
  return collectTransitRouteMapContextRoads({
    segments,
    route: input.route,
    layout: input.layout,
    maximumCount: TRANSIT_ROUTE_MAP_MAXIMUM_CONTEXT_ROADS,
  });
}

/**
 * 控制 routeMapData 体积：模板字段上限 16000 字符，
 * 超出时按「离线路由近到远」的顺序丢弃远处道路，避免整份数据校验失败。
 */
function serializeTransitRouteMapPayload(payload: TransitRouteMapPayload): string {
  const maximumLength = 15_600;
  let data = JSON.stringify(payload);
  if (data.length <= maximumLength || payload.roads.length === 0) {
    return data;
  }
  const roads = payload.roads.slice();
  while (roads.length > 0 && data.length > maximumLength) {
    roads.length = Math.max(0, roads.length - Math.max(1, Math.ceil(roads.length / 8)));
    data = JSON.stringify({ ...payload, roads });
  }
  return data;
}

function appendTransitNetworkSourceRef(
  sourceRef: string,
  snapshot: MaterialTransitNetworkSnapshot | undefined,
  matched: boolean,
): string {
  if (!snapshot) return sourceRef;
  return `${sourceRef};network=rmp:v${snapshot.version}:${matched ? 'matched' : 'fallback'}`;
}

function getConfiguredTransitSegment(
  line: TransitLineSummary,
  previous: TransitLineStopSummary,
  current: TransitLineStopSummary,
  direction: MaterialTransitTravelDirection,
): { mode: TransitLineRouteMode; waypoints: Array<[number, number]> } | undefined {
  const fromStationSourceId = previous.stationSourceId;
  const toStationSourceId = current.stationSourceId;
  if (!fromStationSourceId || !toStationSourceId) {
    return undefined;
  }

  let segmentStartId: string | undefined;
  let pendingWaypoints: TransitLineRouteNodeSnapshot[] = [];
  for (const node of line.routeNodes ?? []) {
    if (node.kind === 'waypoint') {
      pendingWaypoints.push(node);
      continue;
    }
    if (segmentStartId === fromStationSourceId && node.stationSourceId === toStationSourceId) {
      return {
        mode: line.routeMode ?? 'straight',
        waypoints: filterRouteNodeWaypoints(pendingWaypoints, direction),
      };
    }
    if (segmentStartId === toStationSourceId && node.stationSourceId === fromStationSourceId) {
      return {
        mode: line.routeMode ?? 'straight',
        waypoints: filterRouteNodeWaypoints(pendingWaypoints, direction).reverse(),
      };
    }
    segmentStartId = node.stationSourceId;
    pendingWaypoints = [];
  }

  const directPath = (line.segmentPaths ?? []).find(
    (path) =>
      path.fromStationSourceId === fromStationSourceId &&
      path.toStationSourceId === toStationSourceId,
  );
  const reversePath = directPath
    ? undefined
    : (line.segmentPaths ?? []).find(
        (path) =>
          path.fromStationSourceId === toStationSourceId &&
          path.toStationSourceId === fromStationSourceId,
      );
  const configuredPath = directPath ?? reversePath;
  if (!configuredPath) {
    return undefined;
  }
  const waypoints = filterSegmentWaypoints(configuredPath.waypoints, direction).map(
    (waypoint) => [waypoint.x, waypoint.z] as [number, number],
  );
  return { mode: configuredPath.mode, waypoints: reversePath ? waypoints.reverse() : waypoints };
}

function filterSegmentWaypoints(
  waypoints: TransitLineSegmentPathSnapshot['waypoints'],
  direction: MaterialTransitTravelDirection,
): TransitLineSegmentPathSnapshot['waypoints'] {
  return waypoints.filter((waypoint) =>
    isMaterialRouteDirectionIncluded(waypoint.direction, direction),
  );
}

function filterRouteNodeWaypoints(
  nodes: TransitLineRouteNodeSnapshot[],
  direction: MaterialTransitTravelDirection,
): Array<[number, number]> {
  return nodes.flatMap((node) =>
    node.kind === 'waypoint' && isMaterialRouteDirectionIncluded(node.direction, direction)
      ? [[node.x, node.z] as [number, number]]
      : [],
  );
}

function isMaterialRouteDirectionIncluded(
  scope: 'both' | 'up' | 'down' | undefined,
  direction: MaterialTransitTravelDirection,
): boolean {
  return !scope || scope === 'both' || scope === (direction === 'forward' ? 'down' : 'up');
}

function isMaterialStopDirectionIncluded(
  stopDirections: { down: boolean; up: boolean } | undefined,
  direction: MaterialTransitTravelDirection,
): boolean {
  if (!stopDirections) return true;
  return direction === 'forward' ? stopDirections.down : stopDirections.up;
}

function appendRouteCoordinates(
  target: Array<[number, number]>,
  coordinates: Array<[number, number]>,
): void {
  for (const coordinate of coordinates) {
    const previous = target.at(-1);
    if (!previous || previous[0] !== coordinate[0] || previous[1] !== coordinate[1]) {
      target.push(coordinate);
    }
  }
}

function sampleRouteCoordinates(
  coordinates: Array<[number, number]>,
  maximumCount: number,
): Array<[number, number]> {
  if (coordinates.length <= maximumCount) {
    return coordinates;
  }
  const sampled: Array<[number, number]> = [];
  for (let index = 0; index < maximumCount; index += 1) {
    const sourceIndex = Math.round((index / (maximumCount - 1)) * (coordinates.length - 1));
    const coordinate = coordinates[sourceIndex];
    if (coordinate) {
      appendRouteCoordinates(sampled, [coordinate]);
    }
  }
  return sampled;
}

function roundCoordinate(coordinate: [number, number]): [number, number] {
  return [roundMapNumber(coordinate[0]), roundMapNumber(coordinate[1])];
}

function roundMapNumber(value: number): number {
  return Math.round(value * 10) / 10;
}

function findBusStopLocation(
  stop: TransitLineStopSummary,
  direction: MaterialTransitTravelDirection,
  locationByMarkerId: Map<string, MaterialLocationOption>,
  locationByName: Map<string, MaterialLocationOption>,
): MaterialLocationOption | undefined {
  const configuredLocationMarkerIds = new Set(
    (stop.stopLocationRefs ?? []).map((ref) => ref.markerId),
  );
  const markerIds = [
    ...getTransitStopLocationMarkerIdsForDirection(stop.stopLocationRefs, direction),
    ...(stop.stationMarkerIds ?? []).filter(
      (markerId) => !configuredLocationMarkerIds.has(markerId),
    ),
  ];
  for (const markerId of markerIds) {
    const location = locationByMarkerId.get(markerId);
    if (location) {
      return location;
    }
  }
  return locationByName.get(normalizeStationName(stop.stationName));
}

function createTransitStationLineCandidates(
  line: TransitLineSummary,
  stationStopIndex: number,
): TransitStationLineCandidate[] {
  const stationNames = line.stationStops.map((stop) => stop.stationName);
  const directions: MaterialTransitTravelDirection[] =
    stationNames.length > 1 ? ['forward', 'reverse'] : ['forward'];
  return directions.flatMap((travelDirection) => {
    const stop = line.stationStops[stationStopIndex];
    if (
      stop &&
      (!isMaterialRouteDirectionIncluded(stop.oneWay, travelDirection) ||
        !isMaterialStopDirectionIncluded(stop.stopDirections, travelDirection))
    ) {
      return [];
    }
    const orderedStationNames =
      travelDirection === 'forward' ? stationNames : [...stationNames].reverse();
    const currentStationIndex =
      travelDirection === 'forward'
        ? stationStopIndex
        : orderedStationNames.length - stationStopIndex - 1;
    return [
      {
        id: `${line.id}:${travelDirection}`,
        lineId: line.id,
        travelDirection,
        name: line.name,
        operator: line.operator,
        firstLastBus: formatFirstLastBus(line),
        firstBus: line.firstLastBus?.first?.trim(),
        lastBus: line.firstLastBus?.last?.trim(),
        destinationName: orderedStationNames.at(-1) ?? '',
        stationNames: orderedStationNames,
        currentStationIndex,
        nextStationName: orderedStationNames[currentStationIndex + 1],
        isOriginAtStation: currentStationIndex === 0,
        isTerminalAtStation: currentStationIndex === orderedStationNames.length - 1,
        stationStopIndex,
      },
    ];
  });
}

function resolveTransitLineDirection(input: {
  line: TransitLineSummary | undefined;
  stationStopIndex: number;
  travelDirection: MaterialTransitTravelDirection;
  stationCoordinate: [number, number] | undefined;
  coordinateByStationSourceId: Map<string, [number, number]>;
  road: Awaited<ReturnType<typeof findMaterialRoadAtCoordinate>>;
}): MaterialTransitLineDirection {
  if (!input.line || !input.stationCoordinate || !input.road) {
    return 'unknown';
  }
  const step = input.travelDirection === 'forward' ? 1 : -1;
  const nextStop = input.line.stationStops[input.stationStopIndex + step];
  const previousStop = input.line.stationStops[input.stationStopIndex - step];
  const nextCoordinate = nextStop?.stationSourceId
    ? input.coordinateByStationSourceId.get(nextStop.stationSourceId)
    : undefined;
  const previousCoordinate = previousStop?.stationSourceId
    ? input.coordinateByStationSourceId.get(previousStop.stationSourceId)
    : undefined;
  const lineVectorX = nextCoordinate
    ? nextCoordinate[0] - input.stationCoordinate[0]
    : previousCoordinate
      ? input.stationCoordinate[0] - previousCoordinate[0]
      : 0;
  const lineVectorZ = nextCoordinate
    ? nextCoordinate[1] - input.stationCoordinate[1]
    : previousCoordinate
      ? input.stationCoordinate[1] - previousCoordinate[1]
      : 0;
  if (!nextCoordinate && !previousCoordinate) {
    return 'unknown';
  }
  const roadVectorX = input.road.projection.segmentEnd[0] - input.road.projection.segmentStart[0];
  const roadVectorZ = input.road.projection.segmentEnd[1] - input.road.projection.segmentStart[1];
  const roadRunsNorthSouth = Math.abs(roadVectorZ) > Math.abs(roadVectorX);
  const axisDelta = roadRunsNorthSouth ? lineVectorZ : lineVectorX;
  if (Math.abs(axisDelta) < 0.001) {
    return 'unknown';
  }
  if (roadRunsNorthSouth) {
    // 地图坐标的 Z 轴向南递增。
    return axisDelta < 0 ? 'north' : 'south';
  }
  return axisDelta < 0 ? 'west' : 'east';
}

function resolveMaterialTransitDirectionOptions(
  road: Awaited<ReturnType<typeof findMaterialRoadAtCoordinate>>,
): Array<{ value: MaterialTransitDirection; label: string }> {
  if (!road) {
    return [];
  }
  const deltaX = road.projection.segmentEnd[0] - road.projection.segmentStart[0];
  const deltaZ = road.projection.segmentEnd[1] - road.projection.segmentStart[1];
  return Math.abs(deltaZ) > Math.abs(deltaX)
    ? [
        { value: 'north', label: '向北' },
        { value: 'south', label: '向南' },
      ]
    : [
        { value: 'east', label: '向东' },
        { value: 'west', label: '向西' },
      ];
}

function resolveTemplateLineCapacity(fields: MaterialTemplateField[]): number {
  const numberedSlots = fields
    .map((field) => field.key.match(/^route(\d+)Number$/)?.[1])
    .filter((value): value is string => Boolean(value))
    .map(Number);
  if (numberedSlots.length > 0) {
    return Math.max(...numberedSlots);
  }
  return fields.some((field) => field.key === 'routeNumber') ? 1 : 1;
}

function formatFirstLastBus(line: TransitLineSummary): string {
  const first = line.firstLastBus?.first?.trim();
  const last = line.firstLastBus?.last?.trim();
  if (first && last) {
    return `首 ${first} 末 ${last}`;
  }
  if (first) {
    return `首 ${first}`;
  }
  if (last) {
    return `末 ${last}`;
  }
  return '';
}

async function resolveMaterialTransitLineDisplay(
  lineId: string,
  lineName: string,
): Promise<{ number: string; suffix: string }> {
  const override = await findMaterialTransitLineNumber(lineId);
  if (override) {
    const normalizedOverride = override.trim();
    return /^[0-9０-９]+$/u.test(normalizedOverride)
      ? { number: normalizedOverride, suffix: getMaterialTransitLineSuffix(lineName) }
      : parseMaterialTransitLineDisplay(normalizedOverride);
  }
  return parseMaterialTransitLineDisplay(lineName);
}

function getMarkerId(locationId: string): string {
  return locationId.startsWith('marker:') ? locationId.slice('marker:'.length) : locationId;
}

function normalizeStationName(value: string): string {
  return value
    .replace(/[\s\u3000]+/g, '')
    .trim()
    .toLocaleLowerCase();
}

function mapTemplateFields(
  fields: MaterialTemplateField[],
  candidates: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(fields.map((field) => [field.key, candidates[field.key] ?? '']));
}
