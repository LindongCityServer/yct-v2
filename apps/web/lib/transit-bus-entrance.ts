import type { MapMarkerSnapshot, TransitLineStopLocationRef } from '@yct/contracts';
import { isWayAccessMarkerIcon } from './map-marker-presentation';
import { getTransitStopLocationMarkerIdsForDirection } from './transit-stop-location';

type Marker = MapMarkerSnapshot['markers'][number];
type Coordinate = [number, number];
export type BusEntranceIndex = ReadonlyMap<string, readonly Coordinate[]>;

export function getBusStopBindingIds(
  stop: { stopLocationRefs?: TransitLineStopLocationRef[]; stationMarkerIds?: string[] },
  direction: 'forward' | 'reverse',
): string[] {
  const selected = getTransitStopLocationMarkerIdsForDirection(stop.stopLocationRefs, direction);
  if (selected.length) return selected;
  const directional = new Set(stop.stopLocationRefs?.map((ref) => ref.markerId));
  return (stop.stationMarkerIds ?? []).filter((id) => !directional.has(id));
}

function isEntrance(marker: Marker): boolean {
  if (isWayAccessMarkerIcon(marker.iconFileName)) return true;
  const kind = [marker.categoryId, marker.iconFileName, marker.symbolIcon].join(' ');
  if (/entrance|exit|(?:^|[\s_-])gate(?:$|[\s_.-])|way-(in|out)\b/i.test(kind)) return true;
  // 不能因为站名叫「东门」或「隧道出口」就把普通站点当成必经出入口。
  return (
    marker.categoryId !== 'bus-stop' &&
    /出入口|入口|出口|[东西南北正侧大后]门|门岗/.test(marker.secondaryLabel || marker.label)
  );
}

/** 仅采用明确关联的点，不按名称、距离猜测父站，也不把其他设施当出入口。 */
export function buildBusEntranceIndex(markers: readonly Marker[]): BusEntranceIndex {
  const index = new Map<string, Coordinate[]>();
  for (const marker of markers) {
    if (marker.geometry.type !== 'Point' || !isEntrance(marker)) continue;
    const ids = [marker.id, marker.parentMarkerId, ...(marker.boundRegionMarkerIds ?? [])];
    for (const id of ids) {
      if (!id) continue;
      const points = index.get(id) ?? [];
      points.push(marker.geometry.coordinates);
      index.set(id, points);
    }
  }
  return index;
}

export function findBusEntrance(
  index: BusEntranceIndex,
  markerIds: readonly string[],
  coordinate: Coordinate,
): Coordinate | undefined {
  let best: Coordinate | undefined;
  let distance = Infinity;
  for (const id of markerIds) {
    for (const point of index.get(id) ?? []) {
      const d = Math.hypot(point[0] - coordinate[0], point[1] - coordinate[1]);
      if (d < distance) {
        best = point;
        distance = d;
      }
    }
  }
  return best;
}
