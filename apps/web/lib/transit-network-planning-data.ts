import { UnminedCustomMarkerProvider } from '@yct/adapters';
import type { MapGeometry, MapMarkerSnapshot, TransportMode } from '@yct/contracts';
import type { TransitLineStopSummary } from './legacy-transit';
import { listPublishedPublicPoiSubmissions } from './poi-submission-store';
import { readRuntimeConfig } from './runtime-config';
import { createTimedCache } from './server-cache';
import { isTransitPoiMarkerCompatibleWithStation } from './transit-station-mode';

type TransitMode = Exclude<TransportMode, 'walk'>;
type Marker = MapMarkerSnapshot['markers'][number];

export interface TransitNetworkPlanningPoint {
  id: string;
  label: string;
  categoryId?: string;
  coordinates: [number, number];
}

export interface TransitNetworkPlanningData {
  points: TransitNetworkPlanningPoint[];
  sourceMessage: string;
  staticSourceAvailable: boolean;
}

const planningDataCache = createTimedCache<TransitNetworkPlanningData>(5 * 60 * 1000);
/** 规划地点源失败后的负缓存时长：避免每个请求都重新等待远程超时，同时不长期掩盖源站恢复。 */
const planningDataFailureTtlMs = 60 * 1000;

interface PlanningFailureEntry {
  key: string;
  data: TransitNetworkPlanningData;
  expiresAt: number;
}

let planningFailure: PlanningFailureEntry | undefined;

const stationCategoriesByMode: Record<TransitMode, string[]> = {
  metro: ['metro-station', 'metro-entrance'],
  tram: ['tram-station'],
  bus: ['bus-stop'],
  coach: ['coach-station'],
  ferry: ['ferry-port'],
  railway: ['railway-station'],
  custom: [],
};

const genericStationCategories = new Set([
  'metro-station',
  'metro-entrance',
  'tram-station',
  'bus-stop',
  'coach-station',
  'ferry-port',
  'railway-station',
  'airport',
]);

export async function readTransitNetworkPlanningData(): Promise<TransitNetworkPlanningData> {
  const config = readRuntimeConfig();
  const cacheKey = [
    config.unminedMapBaseUrl,
    config.markerBdslmTimeoutMs,
    config.poiSubmissionStorePath,
  ].join('|');

  if (planningFailure?.key === cacheKey && planningFailure.expiresAt > Date.now()) {
    return planningFailure.data;
  }

  try {
    const data = await planningDataCache.read(cacheKey, () =>
      readTransitNetworkPlanningDataUncached(),
    );
    if (data.staticSourceAvailable) {
      planningFailure = undefined;
    } else {
      // 静态地图不可用时按较短 TTL 记录，避免 5 分钟缓存把源站恢复也一起挡住。
      planningDataCache.clear();
      planningFailure = { key: cacheKey, data, expiresAt: Date.now() + planningDataFailureTtlMs };
    }
    return data;
  } catch (error) {
    planningDataCache.clear();
    const data: TransitNetworkPlanningData = {
      points: [],
      sourceMessage: `规划地点源暂不可用：${error instanceof Error ? error.message : '未知错误'}`,
      staticSourceAvailable: false,
    };
    planningFailure = { key: cacheKey, data, expiresAt: Date.now() + planningDataFailureTtlMs };
    return data;
  }
}

export function clearTransitNetworkPlanningDataCache(): void {
  planningDataCache.clear();
  planningFailure = undefined;
}

export interface TransitNetworkPlanningPointIndexEntry {
  index: number;
  point: TransitNetworkPlanningPoint;
}

export interface TransitNetworkPlanningPointIndex {
  byId: Map<string, TransitNetworkPlanningPointIndexEntry[]>;
  byNormalizedLabel: Map<string, TransitNetworkPlanningPointIndexEntry[]>;
}

/** 一次构建站点坐标解析所需的 ID/名称索引，避免每个停靠点都全量扫描地点数组。 */
export function createTransitNetworkPlanningPointIndex(
  points: TransitNetworkPlanningPoint[],
): TransitNetworkPlanningPointIndex {
  const byId = new Map<string, TransitNetworkPlanningPointIndexEntry[]>();
  const byNormalizedLabel = new Map<string, TransitNetworkPlanningPointIndexEntry[]>();
  points.forEach((point, index) => {
    const entry = { index, point };
    appendIndexEntry(byId, point.id, entry);
    appendIndexEntry(byNormalizedLabel, normalizeMarkerLabel(point.label), entry);
  });
  return { byId, byNormalizedLabel };
}

function appendIndexEntry(
  index: Map<string, TransitNetworkPlanningPointIndexEntry[]>,
  key: string,
  entry: TransitNetworkPlanningPointIndexEntry,
): void {
  const entries = index.get(key);
  if (entries) {
    entries.push(entry);
  } else {
    index.set(key, [entry]);
  }
}

export function resolveTransitStationCoordinate(
  data: TransitNetworkPlanningData,
  input: {
    mode: TransitMode;
    stop: TransitLineStopSummary;
  },
  index?: TransitNetworkPlanningPointIndex,
): [number, number] | undefined {
  const markerIds = new Set(input.stop.stationMarkerIds ?? []);
  if (markerIds.size > 0) {
    if (index) {
      let boundEntry: TransitNetworkPlanningPointIndexEntry | undefined;
      for (const markerId of markerIds) {
        for (const entry of index.byId.get(markerId) ?? []) {
          if (
            isTransitPoiMarkerCompatibleWithStation(entry.point, [input.mode]) &&
            (!boundEntry || entry.index < boundEntry.index)
          ) {
            boundEntry = entry;
          }
        }
      }
      if (boundEntry) {
        return boundEntry.point.coordinates;
      }
    } else {
      const boundPoint = data.points.find(
        (point) =>
          markerIds.has(point.id) && isTransitPoiMarkerCompatibleWithStation(point, [input.mode]),
      );
      if (boundPoint) {
        return boundPoint.coordinates;
      }
    }
  }

  const stationName = normalizeMarkerLabel(input.stop.stationName);
  const candidates = index
    ? (index.byNormalizedLabel.get(stationName) ?? []).map((entry) => entry.point)
    : data.points.filter((point) => normalizeMarkerLabel(point.label) === stationName);
  const best = candidates
    .map((point) => ({ point, score: scoreStationPoint(point, input.mode) }))
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score)[0];
  return best?.point.coordinates;
}

async function readTransitNetworkPlanningDataUncached(): Promise<TransitNetworkPlanningData> {
  const config = readRuntimeConfig();
  const provider = new UnminedCustomMarkerProvider({
    id: 'transit-network-health-markers',
    name: '线网健康度地点快照',
    baseUrl: config.unminedMapBaseUrl,
    fetchTimeoutMs: config.markerBdslmTimeoutMs,
  });
  const [staticResult, localResult] = await Promise.allSettled([
    provider.fetchMarkers('default'),
    listPublishedPublicPoiSubmissions(),
  ]);
  const staticMarkers = staticResult.status === 'fulfilled' ? staticResult.value.markers : [];
  const localSubmissions = localResult.status === 'fulfilled' ? localResult.value : [];
  const staticPoints = staticMarkers.flatMap(markerToPlanningPoint);
  const localPoints = localSubmissions.flatMap((submission) => {
    const coordinates = geometryCenter(submission.geometry);
    return coordinates
      ? [
          {
            id: `poi-${submission.id}`,
            label: submission.title,
            categoryId: submission.categoryId,
            coordinates,
          },
        ]
      : [];
  });
  const sourceParts = [
    staticResult.status === 'fulfilled'
      ? `外部静态地图 ${staticPoints.length} 个地点`
      : '外部静态地图不可用',
    `本地已发布地点 ${localPoints.length} 个`,
  ];

  return {
    points: [...staticPoints, ...localPoints],
    sourceMessage: sourceParts.join('，'),
    staticSourceAvailable: staticResult.status === 'fulfilled',
  };
}

function markerToPlanningPoint(marker: Marker): TransitNetworkPlanningPoint[] {
  const coordinates = geometryCenter(marker.geometry);
  if (!coordinates) {
    return [];
  }
  return [
    {
      id: marker.id,
      label: marker.label,
      categoryId: marker.categoryId,
      coordinates,
    },
  ];
}

function geometryCenter(geometry: MapGeometry): [number, number] | undefined {
  switch (geometry.type) {
    case 'Point':
      return geometry.coordinates;
    case 'Rectangle':
      return [
        (geometry.bounds.minX + geometry.bounds.maxX) / 2,
        (geometry.bounds.minZ + geometry.bounds.maxZ) / 2,
      ];
    case 'MultiPoint':
    case 'LineString':
      return averageCoordinates(geometry.coordinates);
    case 'MultiLineString':
      return averageCoordinates(geometry.coordinates.flat());
    case 'MultiRectangle':
      return averageCoordinates(
        geometry.rectangles.map((rectangle) => [
          (rectangle.minX + rectangle.maxX) / 2,
          (rectangle.minZ + rectangle.maxZ) / 2,
        ]),
      );
    case 'Polygon':
      return averageCoordinates(geometry.coordinates.flat());
    case 'MultiPolygon':
      return averageCoordinates(geometry.coordinates.flat(2));
  }
}

function averageCoordinates(coordinates: Array<[number, number]>): [number, number] | undefined {
  if (coordinates.length === 0) {
    return undefined;
  }
  const [x, z] = coordinates.reduce(
    (total, coordinate) => [total[0] + coordinate[0], total[1] + coordinate[1]],
    [0, 0],
  );
  return [x / coordinates.length, z / coordinates.length];
}

function scoreStationPoint(point: TransitNetworkPlanningPoint, mode: TransitMode): number {
  const categoryId = point.categoryId?.toLowerCase() ?? '';
  if (stationCategoriesByMode[mode].includes(categoryId)) {
    return 100;
  }
  if (genericStationCategories.has(categoryId)) {
    return 0;
  }
  if (categoryId === 'road') {
    return 0;
  }
  return 0;
}

function normalizeMarkerLabel(value: string): string {
  return value
    .replace(/[\s\u3000|｜]+/g, '')
    .trim()
    .toLocaleLowerCase('zh-CN');
}
