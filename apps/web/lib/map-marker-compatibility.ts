import type { MapGeometry, MapMarkerSnapshot } from '@yct/contracts';
import { getPoiLineShapeClosedCoordinates, getPoiLineShapes } from './map-poi-geometry-shapes';

type Marker = MapMarkerSnapshot['markers'][number];
type Coordinate = [number, number];

export function normalizeMapMarkerLabel(value: string): string {
  return value
    .replace(/[\s\u3000]+/g, '')
    .replace(/[|｜]+/g, '')
    .trim();
}

export function getLegacyRoadEndpointGroupId(label: string): string {
  const normalized = normalizeMapMarkerLabel(label);
  const id =
    encodeURIComponent(normalized.toLowerCase()).replace(/%/g, '-').slice(0, 120) || 'unnamed';
  return `road-endpoints-${id}`;
}

/** 编辑后的旧 unmined 单点仍是聚合源点，其他 MultiPoint 保持原有点族或线性语义。 */
export function getLegacyRoadEndpointCoordinate(marker: Marker): Coordinate | undefined {
  if (!isLegacyRoadMarker(marker)) {
    return undefined;
  }
  if (marker.geometry.type === 'Point') {
    return marker.geometry.coordinates;
  }
  if (
    marker.id.startsWith('unmined-marker-') &&
    marker.geometry.type === 'MultiPoint' &&
    marker.geometry.coordinates.length === 1
  ) {
    return marker.geometry.coordinates[0];
  }
  return undefined;
}

export function collectLegacyRoadEndpointGroups(markers: readonly Marker[]): Map<string, Marker[]> {
  const groups = new Map<string, Marker[]>();
  for (const marker of markers) {
    if (!getLegacyRoadEndpointCoordinate(marker)) {
      continue;
    }
    const label = normalizeMapMarkerLabel(marker.label);
    if (!label) {
      continue;
    }
    const group = groups.get(label) ?? [];
    group.push(marker);
    groups.set(label, group);
  }
  return groups;
}

/** 与 markers API 共用实际聚合实现，保留旧点组 ID、详情和坐标高度顺序。 */
export function groupRoadEndpointMarkers(snapshot: MapMarkerSnapshot): MapMarkerSnapshot {
  const endpointMarkers: Marker[] = [];
  const existingIds = new Set(snapshot.markers.map((marker) => marker.id));
  for (const [label, markers] of collectLegacyRoadEndpointGroups(snapshot.markers)) {
    if (markers.length < 2) {
      continue;
    }
    const id = getLegacyRoadEndpointGroupId(label);
    if (existingIds.has(id)) {
      continue;
    }
    const markerByCoordinate = new Map<string, Marker>();
    const sourceCoordinates: Coordinate[] = [];
    for (const marker of markers) {
      const coordinate = getLegacyRoadEndpointCoordinate(marker);
      if (coordinate) {
        markerByCoordinate.set(`${coordinate[0]}:${coordinate[1]}`, marker);
        sourceCoordinates.push(coordinate);
      }
    }
    const coordinates = orderRoadCoordinates(dedupeCoordinates(sourceCoordinates));
    if (coordinates.length < 2) {
      continue;
    }
    const imageUrls = Array.from(
      new Set(
        markers.flatMap((marker) => [
          ...(marker.imageUrls ?? []),
          ...(marker.imageUrl ? [marker.imageUrl] : []),
        ]),
      ),
    ).filter(Boolean);
    endpointMarkers.push({
      id,
      label,
      categoryId: 'road',
      geometry: { type: 'MultiPoint', coordinates },
      spatial: {
        networkKind: 'road',
        direction: 'both',
        coordinateY: coordinates.map((coordinate) => {
          const marker = markerByCoordinate.get(`${coordinate[0]}:${coordinate[1]}`);
          return marker?.spatial?.coordinateY?.[0] ?? marker?.spatial?.defaultY ?? null;
        }),
      },
      iconFileName: markers.find((marker) => marker.iconFileName)?.iconFileName,
      accentColor: markers.find((marker) => marker.accentColor)?.accentColor,
      description: markers.find((marker) => marker.description)?.description,
      imageUrls: imageUrls.length > 0 ? imageUrls : undefined,
      imageUrl: imageUrls[0],
      address: markers.find((marker) => marker.address)?.address,
      openingHours: markers.find((marker) => marker.openingHours)?.openingHours,
      floorLabel: markers.find((marker) => marker.floorLabel)?.floorLabel,
      href: markers.find((marker) => marker.href)?.href,
      facilities: markers.find((marker) => marker.facilities?.length)?.facilities,
    });
    existingIds.add(id);
  }
  return { ...snapshot, markers: [...snapshot.markers, ...endpointMarkers] };
}

export type V1CompatibleMapMarker = Marker & {
  /** 旧消费者的几何仅提供最长实际子线的近似锚点。 */
  approx?: true;
  sourceGeometry?: Extract<MapGeometry, { type: 'MultiLineString' }>;
};

export type V1CompatibleMapMarkerSnapshot = Omit<MapMarkerSnapshot, 'markers'> & {
  markers: V1CompatibleMapMarker[];
};

/**
 * v1 的旧消费者仅认识 LineString。多线 POI 保留一个原 ID，geometry 使用最长
 * 实际子线，并标记 approx。sourceGeometry 保留完整几何，绝不连接断开的子线。
 * 投影只用于 v1 响应，原生 markers 和持久快照保持原几何。
 */
export function projectMapMarkerSnapshotForV1(
  snapshot: MapMarkerSnapshot,
): V1CompatibleMapMarkerSnapshot {
  return {
    ...snapshot,
    markers: snapshot.markers.map((marker): V1CompatibleMapMarker => {
      if (marker.geometry.type !== 'MultiLineString' && marker.geometry.type !== 'LineString') {
        return marker;
      }
      const shapes = getPoiLineShapes(marker.geometry, marker.spatial);
      let selected = shapes[0];
      let longestLength = -1;
      for (const shape of shapes) {
        const coordinates = getPoiLineShapeClosedCoordinates(shape.coordinates, shape.meta);
        const length = coordinates.reduce((total, coordinate, index) => {
          const previous = coordinates[index - 1];
          return total + (previous ? Math.sqrt(squaredDistance(previous, coordinate)) : 0);
        }, 0);
        if (length > longestLength) {
          selected = shape;
          longestLength = length;
        }
      }
      const coordinates = selected
        ? getPoiLineShapeClosedCoordinates(selected.coordinates, selected.meta)
        : [];
      const coordinateY = selected?.coordinateYs
        ? coordinates.map(
            (_, index) => selected.coordinateYs?.[index % selected.coordinates.length] ?? null,
          )
        : marker.spatial?.coordinateY
          ? []
          : undefined;
      return {
        ...marker,
        geometry: { type: 'LineString', coordinates, shapeMeta: selected?.meta },
        spatial: {
          ...marker.spatial,
          direction: selected?.direction ?? marker.spatial?.direction ?? 'both',
          ...(coordinateY ? { coordinateY } : {}),
        },
        ...(marker.geometry.type === 'MultiLineString'
          ? { approx: true, sourceGeometry: marker.geometry }
          : {}),
      };
    }),
  };
}

function isLegacyRoadMarker(marker: Marker): boolean {
  const iconBaseName =
    marker.iconFileName
      ?.trim()
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.[^.]+$/, '')
      .toLowerCase() ?? '';
  return ['road', 'roadpoint', 'highway-s1', 'toll-gate'].some(
    (category) => marker.categoryId === category || iconBaseName === category,
  );
}

function dedupeCoordinates(coordinates: Coordinate[]): Coordinate[] {
  const seen = new Set<string>();
  return coordinates.filter((coordinate) => {
    const key = `${coordinate[0]}:${coordinate[1]}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function orderRoadCoordinates(coordinates: Coordinate[]): Coordinate[] {
  if (coordinates.length < 3) {
    return coordinates;
  }
  const remaining = [...coordinates];
  const xValues = remaining.map(([x]) => x);
  const zValues = remaining.map(([, z]) => z);
  const preferX =
    Math.max(...xValues) - Math.min(...xValues) >= Math.max(...zValues) - Math.min(...zValues);
  const firstIndex = remaining.reduce((bestIndex, coordinate, index) => {
    const best = remaining[bestIndex];
    if (!best) {
      return index;
    }
    return coordinate[preferX ? 0 : 1] < best[preferX ? 0 : 1] ? index : bestIndex;
  }, 0);
  const first = remaining.splice(firstIndex, 1)[0];
  const ordered = first ? [first] : [];
  while (remaining.length > 0) {
    const previous = ordered.at(-1);
    if (!previous) {
      break;
    }
    const nearestIndex = remaining.reduce((bestIndex, coordinate, index) => {
      const best = remaining[bestIndex];
      return !best || squaredDistance(previous, coordinate) < squaredDistance(previous, best)
        ? index
        : bestIndex;
    }, 0);
    const next = remaining.splice(nearestIndex, 1)[0];
    if (next) {
      ordered.push(next);
    }
  }
  return ordered;
}

function squaredDistance(left: Coordinate, right: Coordinate): number {
  return (left[0] - right[0]) ** 2 + (left[1] - right[1]) ** 2;
}
