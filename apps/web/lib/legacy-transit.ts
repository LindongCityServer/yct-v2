import type {
  ApiMeta,
  LocalizedLabelMap,
  TransitModeProfile,
  TransitLineRouteMode,
  TransitLineRouteNodeSnapshot,
  TransitLineSegmentPathSnapshot,
  TransitLineSnapshot,
  TransitLineSpecialTripSnapshot,
  TransitLineStopLocationRef,
  TransitOperationStatus,
  TransitModeSnapshotSummary,
  TransitStationDetailSnapshot,
  TransitStationSnapshot,
} from '@yct/contracts';
import {
  normalizeLegacyCoachStationName,
  parseLegacyMetroStationDetailSource,
  parseLegacyCoachRouteSource,
  parseLegacyTransitSource,
  type LegacyTransitMode,
} from '@yct/legacy-import';
import { createApiMeta } from './api-meta';
import {
  isLegacyDataSourceConfigured,
  LegacyDataSourceNotConfiguredError,
  readLegacyDataSourceFile,
  readLegacyPublicFile,
} from './legacy-data-source';
import { readRuntimeConfig, type RuntimeConfig } from './runtime-config';
import { createTimedCache } from './server-cache';
import { resolveDirectionalDepartureTimes } from './transit-departure-editor';
import { resolveTransitCircularDirection } from './transit-line-direction';
import type { TransitTripInstance } from './transit-realtime';

export interface TransitLineSummary extends Pick<
  TransitLineSnapshot,
  'circularDirection' | 'directionLabels'
> {
  id: string;
  mode: LegacyTransitMode;
  name: string;
  operationStatus: TransitOperationStatus;
  localizedName?: LocalizedLabelMap;
  color?: string;
  maxCarCount?: number;
  operator?: string;
  operatorUrl?: string;
  fare?: string;
  firstLastBus?: {
    first?: string;
    last?: string;
  };
  departureTimes?: string[];
  /** 按线路站序（down）与反向站序（up）分别记录的首站发车时刻。 */
  departureTimesByDirection?: {
    down?: string[];
    up?: string[];
  };
  /** 班次标签池引用与抽取方式；供服务端计算当日班次标签使用。 */
  tripLabelConfigByDirection?: {
    down?: { poolIds: string[]; mode: 'sequential' | 'random' };
    up?: { poolIds: string[]; mode: 'sequential' | 'random' };
  };
  /** 当日已解析的班次标签：键为首站发车时刻（HH:mm）。 */
  tripLabelsByDirection?: {
    down?: Record<string, string>;
    up?: Record<string, string>;
  };
  /** 线路规则中的特殊班次标注：键为首站发车时刻（HH:mm）。 */
  specialTripsByDirection?: {
    down?: Record<string, TransitLineSpecialTripSnapshot>;
    up?: Record<string, TransitLineSpecialTripSnapshot>;
  };
  /** 已发布班次实例（仅实时公交接口附加），供到站与车辆位置按实际停站推算。 */
  tripInstances?: TransitTripInstance[];
  bookingUrl?: string;
  routeMode?: TransitLineRouteMode;
  routeNodes?: TransitLineRouteNodeSnapshot[];
  segmentPaths?: TransitLineSegmentPathSnapshot[];
  stationCount: number;
  stopMetadataCount: number;
  stationNames: string[];
  stationStops: TransitLineStopSummary[];
  firstStationName?: string;
  lastStationName?: string;
  sourcePath?: string;
}

export interface TransitLineStopSummary {
  stationSourceId?: string;
  stationName: string;
  operationStatus: TransitOperationStatus;
  localizedStationName?: LocalizedLabelMap;
  stationMarkerIds?: string[];
  stopLocationRefs?: TransitLineStopLocationRef[];
  sequence: number;
  oneWay?: 'up' | 'down';
  stopDirections?: {
    down: boolean;
    up: boolean;
  };
  status?: string;
  travelTime?: number;
  platformSide?: string;
}

export interface TransitModeSummary {
  mode: LegacyTransitMode;
  label: string;
  lineCount: number;
  stationCount: number;
}

export interface TransitOverview {
  meta: ApiMeta;
  summary: TransitModeSummary[];
  lines: TransitLineSummary[];
  stationDetails?: TransitStationDetailSnapshot[];
  modeProfiles?: TransitModeProfile[];
}

export interface LegacyTransitSnapshot {
  sourceProviderId: string;
  sourcePath: string;
  sourceFiles: string[];
  summary: TransitModeSnapshotSummary[];
  lines: TransitLineSnapshot[];
  stations: TransitStationSnapshot[];
  stationDetails: TransitStationDetailSnapshot[];
}

interface LegacyTransitSource {
  kind: 'js';
  mode: LegacyTransitMode;
  label: string;
  fileName: string;
  exportExpression: string;
  sourcePrefix: string;
}

interface LegacyCoachRouteSource {
  kind: 'coach_route';
  mode: 'coach';
  label: string;
  fileName: string;
  sourcePrefix: string;
}

type LegacyTransitSourceConfig = LegacyTransitSource | LegacyCoachRouteSource;
type LegacyTransitSnapshotResult = {
  meta: ApiMeta;
  snapshot?: LegacyTransitSnapshot;
};

type ParsedLegacyTransitSourceResult =
  | {
      source: LegacyTransitSourceConfig;
      sourcePath: string;
      parsed: ReturnType<typeof parseLegacyTransitSource>;
    }
  | {
      source: LegacyTransitSourceConfig;
      error: unknown;
    };

const legacyTransitSnapshotCache = createTimedCache<LegacyTransitSnapshotResult>(5 * 60 * 1000);

const legacyTransitSources: LegacyTransitSourceConfig[] = [
  {
    kind: 'js',
    mode: 'metro',
    label: '地铁',
    fileName: 'metro_data.js',
    exportExpression: 'lines',
    sourcePrefix: 'metro',
  },
  {
    kind: 'js',
    mode: 'tram',
    label: '有轨电车',
    fileName: 'tram_data.js',
    exportExpression: 'tramLines',
    sourcePrefix: 'tram',
  },
  {
    kind: 'js',
    mode: 'bus',
    label: '公交',
    fileName: 'bus_data.js',
    exportExpression: '__legacy_default__',
    sourcePrefix: 'bus',
  },
  {
    kind: 'js',
    mode: 'railway',
    label: '地方铁路',
    fileName: 'local_railway_data.js',
    exportExpression: 'localRailways',
    sourcePrefix: 'local-railway',
  },
  {
    kind: 'coach_route',
    mode: 'coach',
    label: '客运',
    fileName: 'ltcx/route.txt',
    sourcePrefix: 'coach',
  },
];

export async function readLegacyTransitSnapshot(): Promise<{
  meta: ApiMeta;
  snapshot?: LegacyTransitSnapshot;
}> {
  const config = readRuntimeConfig();
  return legacyTransitSnapshotCache.read(createLegacyTransitCacheKey(config), () =>
    readLegacyTransitSnapshotUncached(config),
  );
}

async function readLegacyTransitSnapshotUncached(
  config: RuntimeConfig,
): Promise<LegacyTransitSnapshotResult> {
  if (!isLegacyDataSourceConfigured(config)) {
    return {
      meta: createApiMeta('not_configured', '旧线路数据目录尚未配置。'),
    };
  }

  const summary: TransitModeSnapshotSummary[] = [];
  const lines: TransitLineSnapshot[] = [];
  const stationMap = new Map<string, TransitStationSnapshot>();
  const sourceFiles: string[] = [];
  const stationDetailsResult = await readLegacyMetroStationDetails(config);
  let stationDetails = stationDetailsResult?.items ?? [];
  if (stationDetailsResult?.sourcePath) {
    sourceFiles.push(stationDetailsResult.sourcePath);
  }
  const maxCarCountByLine = new Map(
    stationDetails
      .filter((detail) => detail.maxCarCount !== undefined)
      .map((detail) => [detail.lineName, detail.maxCarCount] as const),
  );
  const parsedSources = await Promise.all(
    legacyTransitSources.map((source) => readAndParseLegacyTransitSource(config, source)),
  );

  for (const result of parsedSources) {
    if ('error' in result) {
      if (result.error instanceof LegacyDataSourceNotConfiguredError) {
        return {
          meta: createApiMeta('not_configured', result.error.message),
        };
      }

      continue;
    }

    sourceFiles.push(result.sourcePath);

    for (const station of result.parsed.stations) {
      const existing = stationMap.get(station.sourceId);
      stationMap.set(station.sourceId, {
        sourceId: station.sourceId,
        name: existing?.name ?? station.name,
        aliases: mergeAliases(existing?.aliases ?? [], station.aliases),
        diagramX: existing?.diagramX ?? station.diagramX,
        diagramY: existing?.diagramY ?? station.diagramY,
        x: existing?.x ?? station.x,
        z: existing?.z ?? station.z,
        sourcePath: existing?.sourcePath ?? station.sourcePath,
      });
    }

    summary.push({
      mode: result.source.mode,
      label: result.source.label,
      lineCount: result.parsed.lines.length,
      stationCount: result.parsed.stations.length,
    });

    for (const line of result.parsed.lines) {
      lines.push({
        sourceId: line.sourceId,
        mode: line.mode,
        name: line.name,
        circularDirection: line.circularDirection,
        directionLabels: line.directionLabels,
        stationSourceIds: line.stationSourceIds,
        stops: line.stops ?? [],
        color: line.color,
        maxCarCount: line.maxCarCount ?? maxCarCountByLine.get(line.name),
        operator: line.operator,
        operatorUrl: line.operatorUrl,
        fare: line.fare,
        firstLastBus: line.firstLastBus,
        departureTimes: line.departureTimes,
        bookingUrl: line.bookingUrl,
        sourcePath: line.sourcePath,
      });
    }
  }

  if (lines.length === 0) {
    return {
      meta: createApiMeta('unavailable', '未能从旧线路数据目录读取可用线路。'),
    };
  }

  stationDetails = stationDetails.map((detail) => {
    const line = lines.find((candidate) => candidate.name === detail.lineName);
    const stationId = line?.stationSourceIds.find(
      (candidate) => stationMap.get(candidate)?.name === detail.stationName,
    );
    const stop = line?.stops.find((candidate) => candidate.stationSourceId === stationId);
    return stop?.platformSide
      ? { ...detail, platformSide: normalizePlatformSide(stop.platformSide) }
      : detail;
  });

  return {
    meta: createApiMeta('ready'),
    snapshot: {
      sourceProviderId: 'legacy-yct',
      sourcePath:
        config.legacyDataSource === 'local' && config.legacyDataDir
          ? config.legacyDataDir
          : config.legacyDataRemoteBaseUrl,
      sourceFiles,
      summary,
      lines,
      stations: Array.from(stationMap.values()),
      stationDetails: stationDetails.map(({ maxCarCount: _maxCarCount, ...detail }) => detail),
    },
  };
}

async function readLegacyMetroStationDetails(config: RuntimeConfig): Promise<{
  sourcePath: string;
  items: Array<TransitStationDetailSnapshot & { maxCarCount?: number }>;
} | null> {
  try {
    const legacyFile = await readLegacyDataSourceFile(config, 'metro_station_detail.js');
    return {
      sourcePath: legacyFile.sourcePath,
      items: parseLegacyMetroStationDetailSource({
        source: legacyFile.source,
        sourcePath: legacyFile.sourcePath,
        sourcePrefix: 'metro-station-detail',
      }) as Array<TransitStationDetailSnapshot & { maxCarCount?: number }>,
    };
  } catch (error) {
    if (error instanceof LegacyDataSourceNotConfiguredError) {
      return null;
    }
    return null;
  }
}

async function readAndParseLegacyTransitSource(
  config: RuntimeConfig,
  source: LegacyTransitSourceConfig,
): Promise<ParsedLegacyTransitSourceResult> {
  try {
    const legacyFile =
      source.kind === 'coach_route'
        ? await readLegacyPublicFile(config, source.fileName)
        : await readLegacyDataSourceFile(config, source.fileName);
    const sourcePath = legacyFile.sourcePath;
    const parsed =
      source.kind === 'coach_route'
        ? parseLegacyCoachRouteSource({
            source: legacyFile.source,
            sourcePath,
            sourcePrefix: source.sourcePrefix,
          })
        : parseLegacyTransitSource({
            source: legacyFile.source,
            sourcePath,
            mode: source.mode,
            exportExpression: source.exportExpression,
            sourcePrefix: source.sourcePrefix,
          });

    return {
      source,
      sourcePath,
      parsed,
    };
  } catch (error) {
    return {
      source,
      error,
    };
  }
}

function createLegacyTransitCacheKey(config: RuntimeConfig): string {
  return [
    config.legacyDataSource,
    config.legacyDataDir ?? '',
    config.legacyDataRemoteBaseUrl,
    config.legacyPublicBaseUrl,
    config.legacyDataFetchTimeoutMs,
  ].join('|');
}

export async function readLegacyTransitOverview(): Promise<TransitOverview> {
  const result = await readLegacyTransitSnapshot();

  if (!result.snapshot) {
    return {
      meta: result.meta,
      summary: [],
      lines: [],
    };
  }

  return buildTransitOverview(result.snapshot, result.meta);
}

export function buildTransitOverview(
  snapshot: Pick<LegacyTransitSnapshot, 'summary' | 'lines' | 'stations'> &
    Partial<Pick<LegacyTransitSnapshot, 'stationDetails'>>,
  meta: ApiMeta,
): TransitOverview {
  const stationById = new Map(snapshot.stations.map((station) => [station.sourceId, station]));
  const lines = snapshot.lines.map((line) => {
    const firstStation = stationById.get(line.stationSourceIds[0] ?? '');
    const lastStation = stationById.get(
      line.stationSourceIds[line.stationSourceIds.length - 1] ?? '',
    );
    const stationNames = line.stationSourceIds
      .map((stationSourceId) =>
        normalizeTransitStationName(line.mode, stationById.get(stationSourceId)?.name),
      )
      .filter((stationName): stationName is string => Boolean(stationName));
    const stationStops = buildTransitLineStopSummaries(line, stationById);

    return {
      id: line.sourceId,
      mode: line.mode,
      name: line.name,
      circularDirection: resolveTransitCircularDirection({ ...line, stationNames }),
      directionLabels: line.directionLabels,
      operationStatus: line.operationStatus ?? 'operating',
      maxCarCount: line.maxCarCount,
      color: line.color,
      operator: line.operator,
      operatorUrl: line.operatorUrl,
      fare: line.fare,
      firstLastBus: line.firstLastBus,
      departureTimes: line.departureTimes,
      departureTimesByDirection: resolveTransitDepartureTimesByDirection(line),
      tripLabelConfigByDirection: line.tripLabelConfigByDirection,
      tripLabelsByDirection: line.tripLabelsByDirection,
      specialTripsByDirection: line.specialTripsByDirection,
      bookingUrl: line.bookingUrl,
      routeMode: line.routeMode,
      routeNodes: line.routeNodes,
      segmentPaths: line.segmentPaths,
      stationCount: line.stationSourceIds.length,
      stopMetadataCount: countStopMetadata(line.stops),
      stationNames,
      stationStops,
      firstStationName: normalizeTransitStationName(line.mode, firstStation?.name),
      lastStationName: normalizeTransitStationName(line.mode, lastStation?.name),
      sourcePath: line.sourcePath,
    };
  });

  return {
    meta,
    summary: snapshot.summary,
    lines,
    stationDetails: snapshot.stationDetails,
  };
}

function resolveTransitDepartureTimesByDirection(
  line: TransitLineSnapshot,
): TransitLineSummary['departureTimesByDirection'] {
  const directional = resolveDirectionalDepartureTimes(line);
  const down = normalizeDepartureTimes(directional.down);
  const up = normalizeDepartureTimes(directional.up);
  // 分方向配置存在时保留空对象，避免下游把"显式清空"误判为无方向数据而回退旧字段。
  if (line.departureTimesByDirection || line.departureRulesByDirection) {
    return { ...(down ? { down } : {}), ...(up ? { up } : {}) };
  }
  return down ? { down } : undefined;
}

function normalizeDepartureTimes(values: string[] | undefined): string[] | undefined {
  const normalized = (values ?? []).map((value) => value.trim()).filter(Boolean);
  return normalized.length > 0 ? normalized : undefined;
}

function buildTransitLineStopSummaries(
  line: TransitLineSnapshot,
  stationById: Map<string, TransitStationSnapshot>,
): TransitLineStopSummary[] {
  const stops: TransitLineSnapshot['stops'] =
    line.stops.length > 0
      ? line.stops
      : line.stationSourceIds.map((stationSourceId, sequence) => ({
          stationSourceId,
          sequence,
        }));

  return stops
    .map((stop): TransitLineStopSummary | undefined => {
      const stationName = normalizeTransitStationName(
        line.mode,
        stationById.get(stop.stationSourceId)?.name,
      );
      if (!stationName) {
        return undefined;
      }

      return {
        stationSourceId: stop.stationSourceId,
        stationName,
        operationStatus: stationById.get(stop.stationSourceId)?.operationStatus ?? 'operating',
        stationMarkerIds: getTransitStationMarkerIds(
          stationById.get(stop.stationSourceId),
          stop.stopLocationRefs,
        ),
        stopLocationRefs: stop.stopLocationRefs,
        sequence: stop.sequence,
        oneWay: stop.oneWay,
        stopDirections: stop.stopDirections,
        status: stop.status,
        travelTime: stop.travelTime,
        platformSide: stop.platformSide,
      };
    })
    .filter((stop): stop is TransitLineStopSummary => Boolean(stop))
    .sort((left, right) => left.sequence - right.sequence);
}

function getTransitStationMarkerIds(
  station: TransitStationSnapshot | undefined,
  stopLocationRefs: TransitLineStopLocationRef[] | undefined,
): string[] {
  if (!station) {
    return [];
  }

  return Array.from(
    new Set(
      [
        ...(stopLocationRefs ?? []).map((ref) => ref.markerId),
        station.boundPoiMarkerId,
        ...(station.boundPoiRefs ?? []).map((ref) => ref.markerId),
      ].filter((markerId): markerId is string => Boolean(markerId?.trim())),
    ),
  );
}

function normalizeTransitStationName(
  mode: LegacyTransitMode,
  stationName: string | undefined,
): string | undefined {
  if (!stationName) {
    return undefined;
  }

  return mode === 'coach' ? normalizeLegacyCoachStationName(stationName) : stationName;
}

function mergeAliases(left: string[], right: string[]): string[] {
  return Array.from(new Set([...left, ...right].filter(Boolean)));
}

function normalizePlatformSide(
  value: string,
): TransitStationDetailSnapshot['platformSide'] | undefined {
  return value === 'left' || value === 'right' || value === 'both' || value === 'none'
    ? value
    : undefined;
}

function countStopMetadata(lineStops: TransitLineSnapshot['stops']): number {
  return (
    lineStops?.filter(
      (stop) =>
        stop.oneWay ||
        (stop.stopDirections && (!stop.stopDirections.down || !stop.stopDirections.up)) ||
        stop.status ||
        stop.travelTime !== undefined ||
        stop.platformSide ||
        stop.fareZone ||
        stop.labelOffset ||
        stop.trainPosition !== undefined,
    ).length ?? 0
  );
}
