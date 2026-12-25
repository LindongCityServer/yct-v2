import { NextResponse } from 'next/server';
import { UnminedCustomMarkerProvider } from '@yct/adapters';
import type { EntityTranslationRecord, MapMarkerSnapshot, MapSpatialProfile } from '@yct/contracts';
import { createApiMeta } from '../../../../lib/api-meta';
import {
  roadNameTranslationEntityId,
  mapMarkerLabelTranslationEntityId,
} from '../../../../lib/entity-translation-keys';
import { isMapRoadGeometryMarker } from '../../../../lib/map-road-geometry';
import {
  groupRoadEndpointMarkers,
  normalizeMapMarkerLabel,
} from '../../../../lib/map-marker-compatibility';
import {
  buildEntityTranslationMap,
  entityTranslationKey,
  listEntityTranslations,
} from '../../../../lib/entity-translation-store';
import {
  buildTransitStationCoordinateIndex,
  collectTransitLineControlCoordinates,
  type TransitLineControlCollection,
} from '../../../../lib/map-transit-line-coordinates';
import { readTransitLinePoiMarkers } from '../../../../lib/map-transit-line-markers';
import { enrichMapMarkerPlaceRelations } from '../../../../lib/map-place-relations';
import { writePublicMapMarkerSnapshot } from '../../../../lib/map-marker-public-snapshot-store';
import { applyLegacyMapMarkerOverrides } from '../../../../lib/legacy-map-marker-override-store';
import { readMapSpatialProfile } from '../../../../lib/map-spatial-profile-store';
import {
  getTransitStationMapOperationStatus,
  getTransitStationMarkerOperationStatuses,
  type PublishedTransitEntitySnapshot,
  readPublishedTransitEntitySnapshot,
} from '../../../../lib/published-transit-read-model';
import { readPoiCategories } from '../../../../lib/poi-categories';
import { listPublishedPublicPoiSubmissions } from '../../../../lib/poi-submission-store';
import { readRuntimeConfig, type RuntimeConfig } from '../../../../lib/runtime-config';
import { createTimedCache } from '../../../../lib/server-cache';
import { readTransitOverview } from '../../../../lib/transit-data';
import {
  buildVisualRoadGraph,
  resolveVisualRoute,
} from '../../../../lib/transit-line-visual-routing';
import type {
  TransitLineStopSummary,
  TransitOverview,
  TransitLineSummary,
} from '../../../../lib/legacy-transit';

const providerMarkerSnapshotCache = createTimedCache<MapMarkerSnapshot>(60 * 1000);

export async function GET() {
  const config = readRuntimeConfig();
  const iconBaseUrl = config.unminedMapBaseUrl;
  const [
    categories,
    publishedPoiSubmissions,
    transitLinePoiMarkers,
    transitOverview,
    entityTranslations,
    mapSpatialProfile,
    publishedTransitSnapshot,
  ] = await Promise.all([
    readPoiCategories().catch(() => []),
    listPublishedPublicPoiSubmissions(),
    readTransitLinePoiMarkers().catch(() => []),
    readTransitOverview().catch(() => null),
    listEntityTranslations(),
    readMapSpatialProfile(),
    readPublishedTransitEntitySnapshot(),
  ]);

  try {
    const staticSnapshot = await readStaticMarkerSnapshot(config);
    // 先应用单点覆盖，再按覆盖后的名称重建道路点组；最后再应用点组覆盖。
    // 这样旧点被改名后仍能进入原点组，不会重新以独立 POI 出现。
    const staticSnapshotWithPointOverrides = await applyLegacyMapMarkerOverrides(staticSnapshot, {
      hideRoadPointGroupSources: false,
    });
    const staticSnapshotWithOverrides = await applyLegacyMapMarkerOverrides(
      groupRoadEndpointMarkers(staticSnapshotWithPointOverrides),
      { hideRoadPointGroupSources: true },
    );
    const routingMarkerSnapshot = applyTransitStationMapVisibility(
      mergeLocalMapMarkers(staticSnapshotWithOverrides, publishedPoiSubmissions, categories, []),
      publishedTransitSnapshot,
    );
    const resolvedTransitLineMarkers = resolveTransitLineMarkerCoordinates(
      transitLinePoiMarkers,
      transitOverview,
      routingMarkerSnapshot,
      mapSpatialProfile,
    );
    const mergedSnapshot = applyMapMarkerTranslations(
      enrichMapMarkerPlaceRelations(
        normalizeMarkerSnapshotText(
          applyTransitStationMapVisibility(
            mergeLocalMapMarkers(
              staticSnapshotWithOverrides,
              publishedPoiSubmissions,
              categories,
              resolvedTransitLineMarkers,
            ),
            publishedTransitSnapshot,
          ),
        ),
      ),
      entityTranslations,
    );

    const response = {
      meta: createApiMeta(
        'ready',
        [
          '当前读取 map.shangxiaoguan.top 的静态地点标记快照。',
          '玩家位置由独立实时位置接口提供。',
          localPoiMessage(publishedPoiSubmissions.length),
          transitLinePoiMessage(resolvedTransitLineMarkers.length),
        ]
          .filter(Boolean)
          .join(' '),
      ),
      snapshot: mergedSnapshot,
      iconBaseUrl,
    };
    await writePublicMapMarkerSnapshot(response).catch(() => undefined);
    return NextResponse.json(response);
  } catch (error) {
    const localSnapshot = applyMapMarkerTranslations(
      enrichMapMarkerPlaceRelations(
        normalizeMarkerSnapshotText(
          applyTransitStationMapVisibility(
            mergeLocalMapMarkers(
              {
                fetchedAt: new Date().toISOString(),
                markers: [],
              },
              publishedPoiSubmissions,
              categories,
              transitLinePoiMarkers,
            ),
            publishedTransitSnapshot,
          ),
        ),
      ),
      entityTranslations,
    );
    if (localSnapshot.markers.length > 0) {
      const response = {
        meta: createApiMeta(
          'ready',
          `外部标记源暂不可用，当前仅显示 ${localSnapshot.markers.length} 个本地地图对象。`,
        ),
        snapshot: localSnapshot,
        iconBaseUrl,
      };
      await writePublicMapMarkerSnapshot(response).catch(() => undefined);
      return NextResponse.json(response);
    }

    return NextResponse.json(
      {
        meta: createApiMeta(
          'unavailable',
          error instanceof Error ? error.message : '标记点源暂不可用。',
        ),
        snapshot: {
          fetchedAt: new Date().toISOString(),
          markers: [],
        } satisfies MapMarkerSnapshot,
        iconBaseUrl,
      },
      { status: 502 },
    );
  }
}

function applyMapMarkerTranslations(
  snapshot: MapMarkerSnapshot,
  translations: EntityTranslationRecord[],
): MapMarkerSnapshot {
  const translationMap = buildEntityTranslationMap(translations);
  return {
    ...snapshot,
    markers: snapshot.markers.map((marker) => {
      const lineId = marker.id.startsWith('transit-line-')
        ? marker.id.slice('transit-line-'.length)
        : undefined;
      const isRoad = marker.categoryId === 'road' || isMapRoadGeometryMarker(marker);
      const candidates = [
        translationMap.get(entityTranslationKey('map_marker', marker.id)),
        lineId ? translationMap.get(entityTranslationKey('transit_line', lineId)) : undefined,
        isRoad
          ? translationMap.get(
              entityTranslationKey('map_marker', roadNameTranslationEntityId(marker.label)),
            )
          : undefined,
        // 快照 id 含数组下标，重拉生产 POI 后会变化；名称键作为跨快照兜底。
        !lineId
          ? translationMap.get(
              entityTranslationKey('map_marker', mapMarkerLabelTranslationEntityId(marker.label)),
            )
          : undefined,
      ].filter((item): item is NonNullable<typeof item> => Boolean(item));
      const localizedLabels = mergeLocalizedLabels(candidates);
      return localizedLabels ? { ...marker, localizedLabels } : marker;
    }),
  };
}

function mergeLocalizedLabels(
  records: Array<Partial<Record<'zh-Hant' | 'en', string>>>,
): Partial<Record<'zh-Hant' | 'en', string>> | undefined {
  const merged: Partial<Record<'zh-Hant' | 'en', string>> = {};
  for (const record of records) {
    for (const locale of ['zh-Hant', 'en'] as const) {
      const value = record[locale]?.trim();
      if (value && !merged[locale]) {
        merged[locale] = value;
      }
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

type Marker = MapMarkerSnapshot['markers'][number];

function applyTransitStationMapVisibility(
  snapshot: MapMarkerSnapshot,
  transitSnapshot: PublishedTransitEntitySnapshot | undefined,
): MapMarkerSnapshot {
  if (!transitSnapshot) {
    return snapshot;
  }

  const statusByMarkerId = getTransitStationMarkerOperationStatuses(transitSnapshot);
  const annotatedMarkers = snapshot.markers.map((marker) => {
    const operationStatus = statusByMarkerId.get(marker.id);
    return operationStatus ? { ...marker, transitOperationStatus: operationStatus } : marker;
  });
  const existingMarkerIds = new Set(annotatedMarkers.map((marker) => marker.id));
  const syntheticStations = transitSnapshot.stations.flatMap((station): Marker[] => {
    const boundMarkerIds = [
      station.boundPoiMarkerId,
      ...(station.boundPoiRefs ?? []).map((ref) => ref.markerId),
    ].filter((markerId): markerId is string => Boolean(markerId));
    if (
      station.x === undefined ||
      station.z === undefined ||
      boundMarkerIds.some((markerId) => existingMarkerIds.has(markerId))
    ) {
      return [];
    }
    const operationStatus = getTransitStationMapOperationStatus(transitSnapshot, station.sourceId);
    const servingLine = transitSnapshot.lines.find(
      (line) =>
        line.stationSourceIds.includes(station.sourceId) &&
        (line.operationStatus ?? 'operating') !== 'closed',
    );
    return [
      {
        id: `transit-station-${stableMarkerId(station.sourceId)}`,
        label: station.name,
        categoryId: getTransitStationCategoryId(servingLine?.mode),
        geometry: { type: 'Point', coordinates: [station.x, station.z] },
        spatial: station.y === undefined ? undefined : { defaultY: station.y },
        symbolIcon: getTransitStationSymbolIcon(servingLine?.mode),
        accentColor: servingLine?.color,
        description: `${formatTransitModeName(servingLine?.mode)} · ${
          operationStatus === 'planned' ? '未开通' : '已开通'
        }`,
        transitOperationStatus: operationStatus,
      },
    ];
  });

  return {
    ...snapshot,
    markers: [...annotatedMarkers, ...syntheticStations],
  };
}

type PublishedTransitMode = PublishedTransitEntitySnapshot['lines'][number]['mode'];

function getTransitStationCategoryId(mode: PublishedTransitMode | undefined): string {
  return {
    metro: 'metro-station',
    tram: 'tram-station',
    bus: 'bus-stop',
    coach: 'coach-station',
    ferry: 'ferry-port',
    railway: 'railway-station',
    custom: 'map-marker',
  }[mode ?? 'custom'];
}

function getTransitStationSymbolIcon(mode: PublishedTransitMode | undefined): string {
  return {
    metro: 'subway',
    tram: 'tram',
    bus: 'directions_bus',
    coach: 'airport_shuttle',
    ferry: 'directions_boat',
    railway: 'train',
    custom: 'location_on',
  }[mode ?? 'custom'];
}

function formatTransitModeName(mode: PublishedTransitMode | undefined): string {
  return {
    metro: '地铁站',
    tram: '有轨电车站',
    bus: '公交站',
    coach: '客运站',
    ferry: '轮渡码头',
    railway: '铁路站',
    custom: '交通站点',
  }[mode ?? 'custom'];
}

async function readStaticMarkerSnapshot(config: RuntimeConfig): Promise<MapMarkerSnapshot> {
  const provider = new UnminedCustomMarkerProvider({
    id: 'unmined-custom-markers',
    name: 'uNmINeD 静态标记',
    baseUrl: config.unminedMapBaseUrl,
    fetchTimeoutMs: config.markerBdslmTimeoutMs,
  });

  return providerMarkerSnapshotCache.read(
    [provider.id, config.unminedMapBaseUrl, config.markerBdslmTimeoutMs].join('|'),
    async () => normalizeMarkerSnapshotText(await provider.fetchMarkers('default')),
  );
}

function resolveTransitLineMarkerCoordinates(
  markers: Marker[],
  overview: TransitOverview | null,
  markerSnapshot: MapMarkerSnapshot,
  spatialProfile: MapSpatialProfile,
): Marker[] {
  if (!overview) {
    return markers;
  }

  const lineById = new Map(overview.lines.map((line) => [line.id, line]));
  const stationCoordinateIndex = buildTransitStationCoordinateIndex(markerSnapshot.markers);
  const roadGraph = buildVisualRoadGraph(
    markerSnapshot.markers,
    spatialProfile.roadTiming.junctionSnapTolerance,
    {
      defaultY: spatialProfile.defaultY,
      verticalTolerance: spatialProfile.verticalTolerance,
      worldId: spatialProfile.worldId,
    },
  );

  return markers.map((marker) => {
    if (marker.categoryId !== 'transit-line' || marker.geometry.type !== 'MultiPoint') {
      return marker;
    }

    const lineId = marker.id.replace(/^transit-line-/, '');
    const line = lineById.get(lineId);
    if (!line) {
      return marker;
    }

    const collected = collectTransitLineControlCoordinates(line, 'forward', stationCoordinateIndex);
    if (collected.coordinates.length < 2) {
      return marker;
    }
    const routeMode =
      line.routeMode ?? (line.mode === 'bus' || line.mode === 'coach' ? 'road' : 'straight');
    const resolvedSegments = resolveTransitLineMarkerSegments(
      collected,
      line,
      routeMode,
      roadGraph,
      line.mode === 'coach' ? 'coach' : 'bus',
    );
    // 已关闭的线路/区段不进入地图几何：不能作为可绘制走向，也不能参与导航。
    // 未开通（planned）区段保留，前端用灰色中长虚线绘制。
    const visibleSegments = resolvedSegments.filter(
      (segment) => segment.operationStatus !== 'closed',
    );
    const coordinates = dedupeConsecutiveCoordinates(
      visibleSegments.flatMap((segment) => segment.coordinates),
    );
    if (coordinates.length < 2) {
      return {
        ...marker,
        geometry: { type: 'MultiPoint', coordinates: [] },
        transitLineSegments: [],
      };
    }
    // 分段几何需与整条线路一致地做道路投影，否则地图只画出站点间的原始直线。
    const unresolvedSegmentCount = visibleSegments.reduce(
      (total, segment) => total + segment.unresolvedSegmentCount,
      0,
    );

    return {
      ...marker,
      geometry: {
        type: 'MultiPoint',
        coordinates,
      },
      transitLineSegments: visibleSegments.map((segment) => ({
        coordinates: segment.coordinates,
        operationStatus: segment.operationStatus === 'planned' ? 'planned' : 'operating',
      })),
      description: describeTransitLineCoordinates(
        marker.description,
        coordinates.length,
        routeMode,
        unresolvedSegmentCount,
      ),
    };
  });
}

interface ResolvedTransitLineSegment {
  coordinates: Array<[number, number]>;
  operationStatus: 'operating' | 'planned' | 'closed';
  unresolvedSegmentCount: number;
}

function resolveTransitLineMarkerSegments(
  collected: TransitLineControlCollection,
  line: TransitLineSummary,
  routeMode: 'road' | 'straight',
  roadGraph: ReturnType<typeof buildVisualRoadGraph>,
  travelMode: 'bus' | 'coach',
): ResolvedTransitLineSegment[] {
  const segments: ResolvedTransitLineSegment[] = [];
  for (let index = 1; index < collected.stationPositions.length; index += 1) {
    const from = collected.stationPositions[index - 1];
    const to = collected.stationPositions[index];
    if (!from || !to) {
      continue;
    }
    const controlCoordinates = dedupeConsecutiveCoordinates(
      collected.coordinates.slice(from.index, to.index + 1),
    );
    if (controlCoordinates.length < 2) {
      continue;
    }
    const resolution = resolveVisualRoute(controlCoordinates, routeMode, roadGraph, travelMode);
    if (resolution.coordinates.length < 2) {
      continue;
    }
    segments.push({
      coordinates: resolution.coordinates,
      operationStatus: getTransitSegmentOperationStatus(line, from.stop, to.stop),
      unresolvedSegmentCount: resolution.unresolvedSegmentCount,
    });
  }
  if (segments.length > 0) {
    return segments;
  }

  // 站点坐标缺失时退化为整条线路一次性投影，至少保证线路连续可见。
  const resolution = resolveVisualRoute(
    dedupeConsecutiveCoordinates(collected.coordinates),
    routeMode,
    roadGraph,
    travelMode,
  );
  return resolution.coordinates.length < 2
    ? []
    : [
        {
          coordinates: resolution.coordinates,
          operationStatus: getTransitSegmentOperationStatus(line),
          unresolvedSegmentCount: resolution.unresolvedSegmentCount,
        },
      ];
}

function getTransitSegmentOperationStatus(
  line: TransitLineSummary,
  previous?: TransitLineStopSummary,
  current?: TransitLineStopSummary,
): 'operating' | 'planned' | 'closed' {
  const fromStationSourceId = previous?.stationSourceId;
  const toStationSourceId = current?.stationSourceId;
  const path =
    fromStationSourceId && toStationSourceId
      ? (line.segmentPaths ?? []).find(
          (candidate) =>
            (candidate.fromStationSourceId === fromStationSourceId &&
              candidate.toStationSourceId === toStationSourceId) ||
            (candidate.fromStationSourceId === toStationSourceId &&
              candidate.toStationSourceId === fromStationSourceId),
        )
      : undefined;
  const statuses = [line.operationStatus ?? 'operating', path?.operationStatus ?? 'operating'];
  return statuses.includes('closed')
    ? 'closed'
    : statuses.includes('planned')
      ? 'planned'
      : 'operating';
}

function describeTransitLineCoordinates(
  description: string | undefined,
  coordinateCount: number,
  routeMode: 'road' | 'straight',
  unresolvedSegmentCount: number,
): string {
  const coordinateText =
    routeMode === 'road'
      ? `道路投影 ${coordinateCount} 个点${unresolvedSegmentCount > 0 ? `，${unresolvedSegmentCount} 段回退直线` : ''}`
      : `折线连接 ${coordinateCount} 个点`;
  if (!description) {
    return coordinateText;
  }

  const parts = description.split(' · ');
  if (parts.length >= 3) {
    return [...parts.slice(0, 2), coordinateText].join(' · ');
  }

  return `${description} · ${coordinateText}`;
}

function normalizeMarkerSnapshotText(snapshot: MapMarkerSnapshot): MapMarkerSnapshot {
  return {
    ...snapshot,
    markers: snapshot.markers.map((marker) => {
      const label = normalizeMapMarkerLabel(marker.label);
      const secondary = parseSecondaryMarkerLabel(label);
      return {
        ...marker,
        label,
        parentLabel: marker.parentLabel ?? secondary?.parentLabel,
        secondaryLabel: marker.secondaryLabel ?? secondary?.secondaryLabel,
        description: marker.description
          ? normalizeMarkerDescriptionText(marker.description)
          : marker.description,
      };
    }),
  };
}

function normalizeMarkerDescriptionText(value: string): string {
  return value.replace(/\u3000/g, '').trim();
}

function parseSecondaryMarkerLabel(
  value: string,
): { parentLabel: string; secondaryLabel: string } | undefined {
  const [parentLabel, secondaryLabel] = value.split('-', 2).map((item) => item.trim());
  if (!parentLabel || !secondaryLabel) {
    return undefined;
  }

  return {
    parentLabel,
    secondaryLabel,
  };
}

function dedupeConsecutiveCoordinates(
  coordinates: Array<[number, number]>,
): Array<[number, number]> {
  return coordinates.filter((coordinate, index) => {
    const previous = coordinates[index - 1];
    return !previous || previous[0] !== coordinate[0] || previous[1] !== coordinate[1];
  });
}

function stableMarkerId(value: string): string {
  return (
    encodeURIComponent(value.trim().toLowerCase()).replace(/%/g, '-').slice(0, 120) || 'unnamed'
  );
}

function mergeLocalMapMarkers(
  snapshot: MapMarkerSnapshot,
  submissions: Awaited<ReturnType<typeof listPublishedPublicPoiSubmissions>>,
  categories: Awaited<ReturnType<typeof readPoiCategories>>,
  transitLineMarkers: Marker[],
): MapMarkerSnapshot {
  const localMarkers: Marker[] = submissions.map((submission) => {
    const category = categories.find((item) => item.id === submission.categoryId);
    return {
      id: `poi-${submission.id}`,
      label: submission.title,
      categoryId: submission.categoryId,
      description: submission.description,
      href: submission.href,
      imageUrls: submission.imageUrls,
      imageUrl: submission.imageUrl,
      geometry: submission.geometry,
      spatial: submission.spatial,
      iconFileName: submission.iconFileName ?? category?.iconMapping.defaultIconFileName,
      parentMarkerId: submission.parentMarkerId,
      floorLabel: submission.floorLabel,
      boundRegionMarkerIds: submission.boundRegionMarkerIds,
      openingHours: submission.openingHours,
      address: submission.address,
      addressRoadMarkerId: submission.addressRoadMarkerId,
      accessPathMarkerId: submission.accessPathMarkerId,
      facilities: submission.facilities,
    };
  });

  return {
    fetchedAt: new Date().toISOString(),
    markers: [...snapshot.markers, ...localMarkers, ...transitLineMarkers],
  };
}

function localPoiMessage(count: number): string | undefined {
  return count > 0 ? `已合并 ${count} 个本地已发布公开 POI。` : undefined;
}

function transitLinePoiMessage(count: number): string | undefined {
  return count > 0 ? `已合并 ${count} 个线路型 POI。` : undefined;
}
