import assert from 'node:assert/strict';
import test from 'node:test';
import type { MapMarkerSnapshot, TransitStationSnapshot } from '../../packages/contracts/src';
import {
  buildCurrentLocationRouteReferences,
  buildDestinationRouteReference,
  buildMapRoutePlanReferences,
} from '../../apps/web/lib/assistant/extra-retrieval';
import { findNearestPlaceLabel } from '../../apps/web/lib/assistant/retrieval';
import {
  createRoadEndpointEntries,
  findNearestMaterialRoad,
} from '../../apps/web/lib/material-location-source';
import {
  getTransitStationExitMarkerCoordinate,
  listTransitStationExitLocationCandidates,
  resolveTransitStationExitRoadSide,
} from '../../apps/web/lib/transit-station-exits';
import { buildStationLocations } from '../../apps/web/lib/travel-journey-transfers';

type Marker = MapMarkerSnapshot['markers'][number];
const origin: Marker = {
  id: 'poi-origin',
  label: '起始地点',
  categoryId: 'facility',
  geometry: {
    type: 'MultiPoint',
    coordinates: [
      [10, 20],
      [1000, 1000],
    ],
  },
};
const destination: Marker = {
  id: 'poi-destination',
  label: '目的地点',
  categoryId: 'metro-station',
  geometry: {
    type: 'MultiPoint',
    coordinates: [
      [30, 40],
      [2000, 2000],
    ],
  },
};
const legacyRoad: Marker = {
  id: 'road-endpoints-legacy',
  label: '旧道路',
  categoryId: 'road',
  geometry: {
    type: 'MultiPoint',
    coordinates: [
      [0, 0],
      [100, 0],
    ],
  },
};
const transitLine: Marker = {
  id: 'transit-line-legacy',
  label: '旧线路',
  categoryId: 'transit-line',
  geometry: {
    type: 'MultiPoint',
    coordinates: [
      [0, 0],
      [100, 0],
    ],
  },
};
const roads: Marker = {
  id: 'road-multi',
  label: '多线道路',
  categoryId: 'road',
  geometry: {
    type: 'MultiLineString',
    coordinates: [
      [
        [0, 0],
        [100, 0],
      ],
      [
        [0, 100],
        [100, 100],
      ],
    ],
    shapeMeta: [{ roadRole: 'main' }, { roadRole: 'ramp' }],
  },
};
const station = (x: number, z: number): TransitStationSnapshot =>
  ({
    sourceId: 'station',
    name: '测试车站',
    aliases: [],
    x,
    z,
  }) as TransitStationSnapshot;

function hrefParams(href: string | undefined): URLSearchParams {
  assert.ok(href);
  return new URL(href, 'https://yct.test').searchParams;
}

test('assistant route links preserve POI IDs and use the first actual MultiPoint coordinate', () => {
  const refs = buildMapRoutePlanReferences('从起始地点到目的地点怎么走', [
    origin,
    destination,
    legacyRoad,
    transitLine,
  ]);
  const params = hrefParams(refs[0]?.href);
  assert.equal(params.get('oi'), origin.id);
  assert.equal(params.get('di'), destination.id);
  assert.equal(params.get('o'), '10, 20');
  assert.equal(params.get('d'), '30, 40');
  const current = buildCurrentLocationRouteReferences('从当前位置到目的地点', [destination], {
    playerName: 'tester',
    x: 1,
    z: 2,
  });
  assert.equal(hrefParams(current[0]?.href).get('d'), '30, 40');
  const fallback = buildDestinationRouteReference('怎么去目的地点', [destination]);
  assert.equal(hrefParams(fallback[0]?.href).get('x'), '30');
  assert.equal(buildDestinationRouteReference('怎么去旧道路', [legacyRoad]).length, 0);
  assert.equal(buildDestinationRouteReference('怎么去旧线路', [transitLine]).length, 0);
});

test('nearest-place privacy lookup keeps upgraded points and excludes linear road or transit groups', () => {
  assert.equal(
    findNearestPlaceLabel({ x: 10, z: 20 }, [legacyRoad, transitLine, origin]),
    origin.label,
  );
  assert.equal(findNearestPlaceLabel({ x: 1000, z: 1000 }, [origin]), undefined);
  assert.equal(findNearestPlaceLabel({ x: 0, z: 0 }, [legacyRoad, transitLine]), undefined);
});

test('journey station fallback uses representative points while published coordinates remain authoritative', () => {
  const snapshot: MapMarkerSnapshot = {
    fetchedAt: '',
    markers: [origin, destination, legacyRoad, transitLine],
  };
  const locations = buildStationLocations(
    [origin.label, destination.label, legacyRoad.label, transitLine.label],
    snapshot,
    undefined,
  );
  assert.deepEqual(locations.get(origin.label)?.coordinate, [10, 20]);
  assert.deepEqual(locations.get(destination.label)?.coordinate, [30, 40]);
  assert.equal(locations.has(legacyRoad.label), false);
  assert.equal(locations.has(transitLine.label), false);
  const published = {
    stations: [{ name: destination.label, aliases: [], x: 70, z: 80 }],
  } as NonNullable<Parameters<typeof buildStationLocations>[2]>;
  assert.deepEqual(
    buildStationLocations([destination.label], snapshot, published).get(destination.label)
      ?.coordinate,
    [70, 80],
  );
});

test('material source aggregation keeps upgraded singleton road points and skips road lines', () => {
  const entries = [
    {
      id: 'marker:source-a',
      label: '源点道路',
      categoryId: 'road',
      geometry: { type: 'Point' as const, coordinates: [0, 0] as [number, number] },
    },
    {
      id: 'marker:source-b',
      label: '源点道路',
      categoryId: 'road',
      geometry: { type: 'MultiPoint' as const, coordinates: [[100, 0] as [number, number]] },
    },
    { ...legacyRoad, categoryId: 'road', label: '源点道路' },
    { ...roads, categoryId: 'road', label: '源点道路' },
  ];
  const grouped = createRoadEndpointEntries(entries);
  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0]?.geometry, {
    type: 'MultiPoint',
    coordinates: [
      [0, 0],
      [100, 0],
    ],
  });
});

test('material road matching considers every line without connecting separate shapes', () => {
  const entry = { ...roads, categoryId: 'road' };
  const nearest = findNearestMaterialRoad([40, 102], [entry]);
  assert.equal(nearest?.entry.id, roads.id);
  assert.deepEqual(nearest?.projection.coordinate, [40, 100]);
  assert.equal(nearest?.projection.distance, 2);
  const gap = findNearestMaterialRoad([50, 50], [entry]);
  assert.equal(gap?.projection.distance, 50);
  assert.ok(gap?.coordinates.every((point) => point[1] === gap.coordinates[0]?.[1]));
  const old = findNearestMaterialRoad([20, 3], [{ ...legacyRoad, categoryId: 'road' }]);
  assert.deepEqual(old?.projection.coordinate, [20, 0]);
});

test('material and station exit projections include implicit closing edges', () => {
  const loop: Marker = {
    id: 'road-loop',
    label: '闭合道路',
    categoryId: 'road',
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [100, 0],
        [100, 100],
      ],
      shapeMeta: { isLoop: true },
    },
  };
  assert.equal(
    findNearestMaterialRoad([40, 40], [{ ...loop, categoryId: 'road' }])?.projection.distance,
    0,
  );
  const candidate = listTransitStationExitLocationCandidates({
    station: station(40, 40),
    markers: [loop],
    radius: 10,
  })[0];
  assert.deepEqual(candidate?.coordinate, [40, 40]);
  assert.equal(candidate?.distance, 0);
});

test('station exit candidates and side labels use the nearest road subline', () => {
  const candidate = listTransitStationExitLocationCandidates({
    station: station(40, 102),
    markers: [roads],
    radius: 10,
  })[0];
  assert.equal(candidate?.id, roads.id);
  assert.deepEqual(candidate?.coordinate, [40, 100]);
  assert.equal(candidate?.distance, 2);
  const vertical: Marker = {
    ...roads,
    geometry: {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [100, 0],
        ],
        [
          [100, 50],
          [100, 150],
        ],
      ],
    },
  };
  assert.equal(candidate?.orientation, '路南');
  assert.equal(resolveTransitStationExitRoadSide(vertical, [95, 100]), '路西');
  assert.equal(resolveTransitStationExitRoadSide(vertical, [105, 100]), '路东');
  assert.equal(resolveTransitStationExitRoadSide(roads, [40, 98]), '路北');
  assert.deepEqual(getTransitStationExitMarkerCoordinate(origin), [10, 20]);
});
