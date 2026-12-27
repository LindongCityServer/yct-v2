import type {
  MapJunctionApproach,
  MapMarkerSnapshot,
  PublicMapSignageSnapshot,
} from '@yct/contracts';
import { createMapSignageRoadValidator } from '../map-signage-bindings';
import type {
  NavigationLegEnricher,
  RoadRouteInstructionSegment,
  RouteNavigationAction,
  RouteNavigationGuidance,
  RouteNavigationLeg,
} from '../map-route-plan/types';

type Junction = PublicMapSignageSnapshot['junctions'][number];
type Placement = PublicMapSignageSnapshot['placements'][number];
type Incoming = NonNullable<RouteNavigationAction['approach']>;
type Coordinate = [number, number];
type Candidate = { junction: Junction; approach: MapJunctionApproach; signs: Placement[] };
type Span = {
  roadId: string;
  shapeId?: string;
  start: Coordinate;
  end: Coordinate;
  startY: number;
  endY: number;
  from: number;
  to: number;
  heading: number;
};

// Tighter than the graph's endpoint snap tolerance: a nearby parallel street is not an entrance.
const junctionRadius = 8;
const levelTolerance = 2;
const bearingTolerance = 25;
const angle = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
const vehicleHeads = new Set([
  'lds:round',
  'lds:left',
  'lds:through',
  'lds:right',
  'lds:uturn',
  'lds:solar',
]);
const pedestrianHeads = new Set(['lds:ped', 'lds:ped_column']);

function indexFacilities(
  snapshot: PublicMapSignageSnapshot,
  markers: MapMarkerSnapshot['markers'],
  worldId: string,
) {
  const byRoad = new Map<string, Candidate[]>();
  if (!worldId || !snapshot.junctions.length) return byRoad;
  const validate = createMapSignageRoadValidator(markers, worldId);
  const byJunction = new Map<string, Map<string, Candidate>>();
  for (const junction of snapshot.junctions) {
    if (junction.status !== 'published' || junction.groundY === undefined || validate(junction))
      continue;
    const incoming = new Map<string, Candidate>();
    byJunction.set(junction.id, incoming);
    for (const approach of junction.approaches) {
      const candidate: Candidate = { junction, approach, signs: [] };
      const roads = byRoad.get(approach.roadMarkerId) ?? [];
      roads.push(candidate);
      byRoad.set(approach.roadMarkerId, roads);
      incoming.set(approach.id, candidate);
    }
  }
  const assets = new Map(
    snapshot.assets.filter((a) => a.status === 'published').map((a) => [a.id, a.kind]),
  );
  for (const sign of snapshot.placements) {
    if (
      sign.status !== 'published' ||
      sign.worldId !== worldId ||
      !sign.junctionId ||
      !sign.approachId
    )
      continue;
    const candidate = byJunction.get(sign.junctionId)?.get(sign.approachId);
    if (!candidate) continue;
    const { junction, approach } = candidate;
    const kind = assets.get(sign.assetId);
    if (!kind || (sign.backAssetId && assets.get(sign.backAssetId) !== kind)) continue;
    if (sign.source?.type === 'guide') {
      if (
        kind !== 'road_guide' ||
        !['1', 'LD'].includes(sign.source.templateId) ||
        !sign.source.semantics
      )
        continue;
    } else if (sign.source?.type !== 'signal' || kind !== 'traffic_signal') continue;
    if (Math.abs(junction.groundY! - sign.groundY) > levelTolerance) continue;
    // A plate normal faces the driver, not the driver's direction of travel. A solar unit is four-sided.
    const solar = sign.source.type === 'signal' && sign.source.blockId === 'lds:solar';
    if (!solar && angle((sign.yawDegrees + 180) % 360, approach.headingDegrees) > bearingTolerance)
      continue;
    candidate.signs.push(sign);
  }
  return byRoad;
}

/** Keep actual traversal order through reversed edges, partial first/last edges and same-name roads. */
function roadSpans(segments: readonly RoadRouteInstructionSegment[], offset: number) {
  const spans: Span[] = [];
  let distance = offset;
  for (const s of segments) {
    for (let i = 1; i < s.coordinates.length; i++) {
      const start = s.coordinates[i - 1]!,
        end = s.coordinates[i]!;
      const dx = end[0] - start[0],
        dz = end[1] - start[1];
      const length = Math.hypot(dx, dz);
      const from = distance;
      distance += length;
      if (
        s.kind !== 'road' ||
        !s.roadId ||
        s.startY === undefined ||
        s.endY === undefined ||
        length < 0.01 ||
        s.coordinates.length !== 2
      )
        continue;
      spans.push({
        roadId: s.roadId,
        shapeId: s.roadShapeId,
        start,
        end,
        startY: s.startY,
        endY: s.endY,
        from,
        to: distance,
        // Unlike the camera's counterclockwise heading, imported bearings are clockwise from -Z.
        heading: ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360,
      });
    }
  }
  return spans;
}

function connected(a: Span, b: Span) {
  return (
    a.roadId === b.roadId &&
    a.shapeId === b.shapeId &&
    Math.abs(a.to - b.from) < 0.01 &&
    Math.hypot(a.end[0] - b.start[0], a.end[1] - b.start[1]) < 0.01 &&
    Math.abs(a.endY - b.startY) <= levelTolerance
  );
}

function incomingAt(spans: Span[], i: number, at: number): Incoming | undefined {
  const edge = spans[i]!;
  let first = edge;
  // Compute only from the incoming tangent. A camera lookahead would already see the next road.
  while (
    i > 0 &&
    at - first.from < 160 &&
    connected(spans[i - 1]!, first) &&
    angle(edge.heading, spans[i - 1]!.heading) < 20
  ) {
    first = spans[--i]!;
  }
  const length = at - first.from;
  if (length < 3) return;
  const ratio = (at - edge.from) / (edge.to - edge.from);
  return {
    roadMarkerId: edge.roadId,
    roadShapeId: edge.shapeId,
    headingDegrees: edge.heading,
    groundY: edge.startY + (edge.endY - edge.startY) * ratio,
    length,
  };
}

function matches(c: Candidate, entry: Incoming, x: number, z: number) {
  const { junction: j, approach: a } = c;
  return (
    (!a.roadShapeId || a.roadShapeId === entry.roadShapeId) &&
    Math.abs(j.groundY! - entry.groundY) <= levelTolerance &&
    angle(a.headingDegrees, entry.headingDegrees) <= bearingTolerance &&
    Math.hypot(j.x - x, j.z - z) <= junctionRadius
  );
}

function guidanceFor(
  c: Candidate,
  entry: Incoming,
  kind: RouteNavigationAction['kind'],
  mode: RouteNavigationLeg['mode'],
): RouteNavigationGuidance | undefined {
  const movement = kind === 'straight' || kind === 'left' || kind === 'right' ? kind : undefined;
  const heading = (entry.headingDegrees * Math.PI) / 180;
  const ux = Math.sin(heading),
    uz = -Math.cos(heading);
  const destinations = new Set<string>();
  let signalized = false,
    conflict = false;
  for (const sign of c.signs) {
    const dx = sign.x - c.junction.x,
      dz = sign.z - c.junction.z;
    const along = dx * ux + dz * uz,
      cross = Math.abs(dx * uz - dz * ux);
    if (cross > 18 || Math.abs(sign.groundY - entry.groundY) > levelTolerance) continue;
    const source = sign.source;
    if (
      !(source?.type === 'signal' && source.blockId === 'lds:solar') &&
      angle((sign.yawDegrees + 180) % 360, entry.headingDegrees) > bearingTolerance
    )
      continue;
    if (source?.type === 'signal') {
      // One junction may have several lamp heads. Buttons, timers, poles and boxes are not lights.
      if (
        Math.abs(along) <= 30 &&
        (mode === 'walk' ? pedestrianHeads : vehicleHeads).has(source.blockId)
      )
        signalized = true;
    } else if (
      movement &&
      source?.type === 'guide' &&
      along <= junctionRadius &&
      along >= -Math.min(160, entry.length + junctionRadius)
    ) {
      const semantic = source.semantics;
      if (semantic?.deadEnds?.includes(movement)) conflict = true;
      const label = semantic?.[movement]?.trim();
      if (label) destinations.add(label);
    }
  }
  const result: RouteNavigationGuidance = {};
  if (signalized) result.signalized = true;
  if (!conflict && destinations.size === 1) result.destination = [...destinations][0];
  if (!conflict && movement && mode === 'taxi' && !c.approach.lanesPending) {
    const lanes = c.approach.lanes.map(({ movements }) => ({
      movements,
      recommended: movements.includes(movement),
    }));
    if (lanes.some((l) => l.recommended)) result.lanes = lanes;
  }
  return result.signalized || result.destination || result.lanes ? result : undefined;
}

/** Build once per navigation request, not per frame. No data or ambiguous matches keep old prompts. */
export function createFacilityGuidance(
  snapshot: PublicMapSignageSnapshot,
  markers: MapMarkerSnapshot['markers'],
  worldId: string,
): NavigationLegEnricher {
  const roads = indexFacilities(snapshot, markers, worldId);
  return (leg, segments, offset, t) => {
    if (leg.quality !== 'road' || !roads.size || leg.distance <= 0 || leg.durationSeconds <= 0)
      return leg;
    const spans = roadSpans(segments, offset);
    const actions = leg.actions.map((action) => {
      if (action.kind === 'pickup' || action.kind === 'dropoff' || action.kind === 'arrive')
        return action;
      const i = spans.findIndex((s) => Math.abs(s.to - action.distanceFromLegStart) < 0.01);
      if (i < 0) return action;
      const edge = spans[i]!;
      const { x, z } = action.point;
      // Short-connector compaction may displace an instruction. Do not borrow another junction's hint.
      if (Math.hypot(edge.end[0] - x, edge.end[1] - z) > junctionRadius) return action;
      const approach = incomingAt(spans, i, edge.to);
      if (!approach) return action;
      const possible = roads.get(edge.roadId)?.filter((c) => matches(c, approach, x, z));
      if (possible?.length !== 1) return action;
      const guidance = guidanceFor(possible[0]!, approach, action.kind, leg.mode);
      return guidance ? { ...action, approach, guidance } : action;
    });
    // Identically named roads are merged by the instruction builder. Preserve a straight cue only
    // when the same subshape actually continues through the calibrated point, well clear of turns.
    const extra: RouteNavigationAction[] = [];
    const clearance = Math.max(30, (leg.distance / leg.durationSeconds) * 25);
    const used = new Set<string>();
    for (const [i, edge] of spans.entries()) {
      const candidates = roads.get(edge.roadId);
      if (!candidates) continue;
      const dx = edge.end[0] - edge.start[0],
        dz = edge.end[1] - edge.start[1];
      const length = edge.to - edge.from;
      for (const c of candidates) {
        const j = c.junction;
        if (used.has(j.id)) continue;
        const ratio = ((j.x - edge.start[0]) * dx + (j.z - edge.start[1]) * dz) / (length * length);
        if (ratio <= 0 || ratio > 1) continue;
        const x = edge.start[0] + ratio * dx,
          z = edge.start[1] + ratio * dz,
          at = edge.from + ratio * length;
        if (Math.hypot(j.x - x, j.z - z) > 3 || at < clearance || at + clearance >= leg.distance)
          continue;
        if (
          actions.some((a) => Math.abs(a.distanceFromLegStart - at) < clearance) ||
          extra.some((a) => Math.abs(a.distanceFromLegStart - at) < clearance)
        )
          continue;
        const approach = incomingAt(spans, i, at);
        if (!approach || approach.length < 12 || !matches(c, approach, x, z)) continue;
        if (candidates.some((other) => other !== c && matches(other, approach, x, z))) continue;
        let next = i;
        while (
          spans[next]!.to - at < 12 &&
          spans[next + 1] &&
          connected(spans[next]!, spans[next + 1]!) &&
          angle(edge.heading, spans[next + 1]!.heading) < 15
        )
          next++;
        if (spans[next]!.to - at < 12) continue;
        const guidance = guidanceFor(c, approach, 'straight', leg.mode);
        if (
          !guidance ||
          (!guidance.signalized &&
            !guidance.destination &&
            !guidance.lanes?.some((l) => !l.recommended))
        )
          continue;
        used.add(j.id);
        const label = t('map.navigation.action.verb.straight');
        extra.push({
          id: `${leg.id}-through-${j.id}`,
          kind: 'straight',
          icon: 'straight',
          point: { x, y: approach.groundY, z },
          distanceFromLegStart: at,
          durationFromLegStartSeconds: (leg.durationSeconds * at) / leg.distance,
          baseLabel: label,
          label,
          approach,
          guidance,
          guidanceOnly: true,
        });
      }
    }
    if (!extra.length && actions.every((a, i) => a === leg.actions[i])) return leg;
    return {
      ...leg,
      actions: extra.length
        ? [...actions, ...extra].sort((a, b) => a.distanceFromLegStart - b.distanceFromLegStart)
        : actions,
    };
  };
}
