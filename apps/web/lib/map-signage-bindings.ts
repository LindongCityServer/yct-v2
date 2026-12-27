import type {
  MapJunctionApproach,
  MapMarkerSnapshot,
  MapRoadJunction,
  MapSignageSnapshot,
} from '@yct/contracts';
import { getPoiLineShapes } from './map-poi-geometry-shapes';
import { isMapRoadGeometryMarker } from './map-road-geometry';

type Marker = MapMarkerSnapshot['markers'][number];
type Junction = Pick<MapRoadJunction, 'worldId' | 'title' | 'approaches' | 'status'>;
type RoadSelection = Pick<MapJunctionApproach, 'roadMarkerId' | 'roadShapeId'>;

// Same ID alphabet as the signage schema. Keep getPoiLineShapes' positional fallback out of saved bindings.
const bindingId = /^[a-zA-Z0-9_:-]{1,160}$/;

function roadShapes(marker: Marker) {
  const { geometry, spatial } = marker;
  const lines =
    geometry.type === 'MultiPoint'
      ? [
          {
            coordinates: geometry.coordinates,
            meta: { id: undefined },
            roadRole: 'main' as const,
            direction: spatial?.direction ?? 'both',
            isLoop: false,
          },
        ]
      : getPoiLineShapes(geometry, spatial);
  const ids = lines.map(({ meta }) => meta.id);
  const counts = new Map<string, number>();
  for (const id of ids) if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  return lines.map(({ coordinates, direction, roadRole, isLoop }, i) => {
    const id = ids[i];
    let problem: string | undefined;
    const first = coordinates[0];
    const last = coordinates.at(-1);
    if (
      !first ||
      !last ||
      !coordinates.every(([x, z]) => Number.isFinite(x) && Number.isFinite(z)) ||
      new Set(coordinates.map(([x, z]) => `${x}:${z}`)).size < (isLoop ? 3 : 2)
    ) {
      problem = '坐标不足以构成道路';
    } else if (id === undefined) {
      if (lines.length > 1) problem = '缺少稳定子线 ID';
    } else if (!bindingId.test(id) || /^legacy-line-\d+$/.test(id)) {
      problem = '子线 ID 无效';
    } else if (counts.get(id)! > 1) {
      problem = '子线 ID 重复';
    }
    return { id, problem, first, last, direction, roadRole, isLoop };
  });
}

export type SignageRoad = { marker: Marker; shapes: ReturnType<typeof roadShapes> };

/** Missing spatial.worldId on old POIs means the current map world, not every world. */
export function indexMapSignageRoads(markers: readonly Marker[], worldId: string) {
  const roads = new Map<string, SignageRoad>();
  const seen = new Set<string>();
  for (const marker of markers) {
    if ((marker.spatial?.worldId ?? worldId) !== worldId) continue;
    if (seen.has(marker.id)) {
      // Never resolve an ambiguous marker ID by taking the first or last name match.
      roads.delete(marker.id);
      continue;
    }
    seen.add(marker.id);
    if (!isMapRoadGeometryMarker(marker) || !bindingId.test(marker.id)) continue;
    const shapes = roadShapes(marker);
    if (shapes.length) roads.set(marker.id, { marker, shapes });
  }
  return roads;
}

/** Called only on a user-initiated road change, never as a side effect of loading data. */
export function selectSignageRoad(road: SignageRoad | undefined): RoadSelection {
  const single = road?.shapes.length === 1 ? road.shapes[0] : undefined;
  return {
    roadMarkerId: road?.marker.id ?? '',
    roadShapeId: single?.problem ? undefined : single?.id,
  };
}

export function signageRoadBindingIssue(
  { roadMarkerId, roadShapeId }: RoadSelection,
  road: SignageRoad | undefined,
): string | undefined {
  if (!roadMarkerId) return '请选择进口道路。';
  if (!road || road.marker.id !== roadMarkerId)
    return `道路 ${roadMarkerId} 不存在、ID 重复、不是道路或不在当前世界。`;
  if (roadShapeId === undefined) {
    if (road.shapes.length === 1) return road.shapes[0]!.problem;
    if (road.shapes.some((s) => !s.problem)) return '此道路有多条子线，请明确选择进口子线。';
    return '道路缺少可用的稳定子线 ID，请先在 POI 编辑器补齐后发布。';
  }
  const selected = road.shapes.find((s) => s.id === roadShapeId);
  if (!selected) return `道路 ${roadMarkerId} 上找不到稳定子线 ID ${roadShapeId}，请重新核对。`;
  return selected.problem;
}

/** Only new/changed published bindings require a live road snapshot. A removed road must not
 * prevent its own withdrawal or unrelated asset repairs. Audit timestamps do not affect this. */
export function changedPublishedRoadBindings(
  previous: MapSignageSnapshot,
  next: MapSignageSnapshot,
) {
  const prior = new Map(previous.junctions.map((j) => [j.id, j]));
  const oldPlacements = new Map(previous.placements.map((p) => [p.id, p]));
  const linked = new Set<string>();
  for (const p of next.placements) {
    if (p.status !== 'published' || !p.junctionId || !p.approachId) continue;
    const old = oldPlacements.get(p.id);
    if (
      old?.status !== 'published' ||
      old.junctionId !== p.junctionId ||
      old.approachId !== p.approachId
    )
      linked.add(p.junctionId);
  }
  return next.junctions.filter((j) => {
    if (j.status !== 'published') return false;
    const old = prior.get(j.id);
    return (
      linked.has(j.id) ||
      !old ||
      old.status !== 'published' ||
      old.worldId !== j.worldId ||
      j.x !== old.x ||
      j.z !== old.z ||
      j.groundY !== old.groundY ||
      (old.approaches !== j.approaches &&
        JSON.stringify(old.approaches) !== JSON.stringify(j.approaches))
    );
  });
}

/** Share one marker lookup across all candidate junctions when preparing a route. */
export function createMapSignageRoadValidator(markers: readonly Marker[], worldId: string) {
  const roads = indexMapSignageRoads(markers, worldId);
  return (junction: Junction): string | undefined => {
    if (junction.status !== 'published') return;
    if (!worldId || junction.worldId !== worldId)
      return `路口「${junction.title}」不属于当前地图世界。`;
    for (const [index, approach] of junction.approaches.entries()) {
      const reason = signageRoadBindingIssue(approach, roads.get(approach.roadMarkerId));
      if (reason) return `路口「${junction.title}」进口 ${index + 1}（${approach.id}）：${reason}`;
    }
  };
}

export function validateMapSignageRoadBindings(
  junctions: readonly Junction[],
  markers: readonly MapMarkerSnapshot['markers'][number][],
  worldId: string,
): string | undefined {
  if (!junctions.some((j) => j.status === 'published')) return;
  const validate = createMapSignageRoadValidator(markers, worldId);
  for (const junction of junctions) {
    const issue = validate(junction);
    if (issue) return issue;
  }
}

/** An approach ID is local to its junction. Never drop a matching ID from a different junction. */
export function removeSignageBindingTarget(
  snapshot: MapSignageSnapshot,
  junctionId: string,
  approachId?: string,
): Pick<MapSignageSnapshot, 'junctions' | 'placements'> {
  const junctions =
    approachId === undefined
      ? snapshot.junctions.filter((j) => j.id !== junctionId)
      : snapshot.junctions.map((j) =>
          j.id === junctionId
            ? { ...j, approaches: j.approaches.filter((a) => a.id !== approachId) }
            : j,
        );
  const placements = snapshot.placements.map((p) => {
    if (p.junctionId !== junctionId || (approachId !== undefined && p.approachId !== approachId))
      return p;
    const updated = { ...p };
    delete updated.approachId;
    if (approachId === undefined) delete updated.junctionId;
    return updated;
  });
  return { junctions, placements };
}
