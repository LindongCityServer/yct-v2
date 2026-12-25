import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import type { MapMarkerSnapshot } from '../../packages/contracts/src';
import { getRepresentativePointMarkers } from '../../apps/web/lib/map-point-markers';
import {
  getPoiLineShapeClosedCoordinates,
  getPoiLineShapes,
} from '../../apps/web/lib/map-poi-geometry-shapes';
import { upgradePoiGeometryToMultiShapes } from '../../apps/web/lib/poi-geometry-format';
import {
  buildVisualRoadGraph,
  isVisualRoadMarker,
  resolveVisualRoute,
} from '../../apps/web/lib/transit-line-visual-routing';
import { isTransitPoiMarkerCompatibleWithStation } from '../../apps/web/lib/transit-station-mode';

type Marker = MapMarkerSnapshot['markers'][number];
const source = await readFile(
  new URL('../../apps/web/components/admin-transit-line-map-editor.tsx', import.meta.url),
  'utf8',
);

function station(overrides: Partial<Marker> = {}): Marker {
  return {
    id: 'poi-station',
    label: '兼容站',
    categoryId: 'bus-stop',
    geometry: { type: 'Point', coordinates: [10, 20] },
    spatial: { coordinateY: [70], defaultY: 64 },
    ...overrides,
  };
}

function pointCandidates(markers: Marker[]) {
  return getRepresentativePointMarkers(markers)
    .filter((marker) => !isVisualRoadMarker(marker))
    .slice(0, 800);
}

test('edited singleton station keeps its original binding ID and coordinate in editor candidates', () => {
  const original = station();
  const upgraded = { ...original, geometry: upgradePoiGeometryToMultiShapes(original.geometry) };
  const before = JSON.stringify(upgraded);
  const candidates = pointCandidates([upgraded]);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0], original);
  assert.equal(isTransitPoiMarkerCompatibleWithStation(candidates[0]!, ['bus']), true);
  assert.equal(isTransitPoiMarkerCompatibleWithStation(candidates[0]!, ['metro']), false);
  assert.equal(candidates[0]?.id.includes('#'), false);
  assert.equal(JSON.stringify(upgraded), before);
});

test('ordinary MultiPoint station uses the first actual point with the one original POI ID', () => {
  const candidates = pointCandidates([
    station({
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [10, 20],
          [40, 50],
        ],
      },
    }),
  ]);
  assert.deepEqual(
    candidates.map((marker) => marker.id),
    ['poi-station'],
  );
  assert.deepEqual(candidates[0]?.geometry, { type: 'Point', coordinates: [10, 20] });
});

test('true road and transit MultiPoint stay outside station candidates', () => {
  const candidates = pointCandidates([
    station({ geometry: { type: 'MultiPoint', coordinates: [[10, 20]] } }),
    station({
      id: 'road-endpoints-old',
      categoryId: 'road',
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [0, 0],
          [10, 0],
        ],
      },
    }),
    station({
      id: 'unmined-marker-1',
      categoryId: 'road',
      geometry: { type: 'MultiPoint', coordinates: [[0, 0]] },
    }),
    station({
      id: 'transit-line-bus',
      categoryId: 'transit-line',
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [0, 0],
          [10, 0],
        ],
      },
    }),
    station({
      id: 'network-path',
      categoryId: 'pedestrian-path',
      spatial: { networkKind: 'pedestrian' },
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [0, 0],
          [10, 0],
        ],
      },
    }),
  ]);
  assert.deepEqual(
    candidates.map((marker) => marker.id),
    ['poi-station'],
  );
});

test('representative candidates leave all original road sublines and Y values available to the graph', () => {
  const road: Marker = {
    id: 'poi-road',
    label: '两段道路',
    categoryId: 'road',
    geometry: {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [20, 0],
        ],
        [
          [100, 0],
          [120, 0],
        ],
      ],
      shapeMeta: [{ direction: 'forward' }, { direction: 'reverse' }],
    },
    spatial: { networkKind: 'road', coordinateY: [64, 65, 70, 71] },
  };
  const markers = [station({ geometry: { type: 'MultiPoint', coordinates: [[10, 20]] } }), road];
  const before = JSON.stringify(markers);
  const graphBefore = buildVisualRoadGraph(markers, 0, { verticalTolerance: 10 });
  assert.ok(graphBefore);
  assert.equal(pointCandidates(markers).length, 1);
  const graphAfter = buildVisualRoadGraph(markers, 0, { verticalTolerance: 10 });
  assert.deepEqual(graphAfter, graphBefore);
  assert.equal(JSON.stringify(markers), before);
  assert.deepEqual(
    graphAfter?.roadSegments.map((segment) => [segment.startY, segment.endY]),
    [
      [64, 65],
      [70, 71],
    ],
  );
  assert.deepEqual(
    graphAfter?.roadSegments.map((segment) => segment.direction),
    ['forward', 'reverse'],
  );
  assert.equal(
    resolveVisualRoute(
      [
        [0, 0],
        [120, 0],
      ],
      'road',
      graphAfter,
    ).unresolvedSegmentCount,
    1,
  );
});

test('line shape helpers keep all editor road sublines separate and close each loop independently', () => {
  const marker: Marker = {
    id: 'poi-road',
    label: '多线道路',
    categoryId: 'road',
    geometry: {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [20, 0],
        ],
        [
          [100, 0],
          [120, 0],
          [120, 20],
        ],
      ],
      shapeMeta: [{ direction: 'forward' }, { isLoop: true, direction: 'reverse' }],
    },
  };
  const before = JSON.stringify(marker);
  const shapes = getPoiLineShapes(marker.geometry, marker.spatial).map((shape) =>
    getPoiLineShapeClosedCoordinates(shape.coordinates, shape.meta),
  );
  assert.deepEqual(shapes, [
    [
      [0, 0],
      [20, 0],
    ],
    [
      [100, 0],
      [120, 0],
      [120, 20],
      [100, 0],
    ],
  ]);
  const segments = shapes.flatMap((coordinates) =>
    coordinates.slice(1).map((to, index) => [coordinates[index], to]),
  );
  assert.equal(segments.length, 4);
  assert.equal(
    segments.some(([from, to]) => from?.[0] === 20 && to?.[0] === 100),
    false,
  );
  assert.equal(JSON.stringify(marker), before);
});

test('editor draws each road shape in its own polyline without dropping or flattening sublines', () => {
  const render = source.slice(
    source.indexOf('data.markers.filter(isRoadLinearMarker)'),
    source.indexOf('{resolvedRouteCoordinates.length'),
  );
  assert.match(render, /getLinearMarkerCoordinateSets\(marker\)\.map\(\(coordinates, shapeIndex\)/);
  assert.match(render, /projectCoordinateChain\(coordinates, mapView, viewportSize\)/);
  assert.match(render, /key=\{`\$\{marker\.id\}:\$\{shapeIndex\}`\}/);
  const helper = source.slice(
    source.indexOf('function getLinearMarkerCoordinateSets'),
    source.indexOf('const orderedRoadCoordinatesCache'),
  );
  assert.match(helper, /getPoiLineShapes\(marker\.geometry, marker\.spatial\)\.map/);
  assert.match(helper, /getPoiLineShapeClosedCoordinates\(shape\.coordinates, shape\.meta\)/);
  assert.doesNotMatch(helper, /coordinates\[0\]|\.flat\(/);
  assert.match(helper, /return \[orderRoadPoints\(marker\.geometry\.coordinates\)\]/);
});

test('editor source derives candidate list from representative markers and keeps raw graph input', () => {
  assert.match(
    source,
    /const representativePointMarkers = useMemo\([\s\S]*?getRepresentativePointMarkers\(data\?\.markers \?\? \[\]\)/,
  );
  assert.match(
    source,
    /const pointMarkers = useMemo\([\s\S]*?representativePointMarkers\.filter\(\(marker\) => !isVisualRoadMarker\(marker\)\)/,
  );
  assert.match(source, /buildVisualRoadGraph\(data\.markers, data\.junctionSnapTolerance/);
  assert.doesNotMatch(source, /const markers = getRepresentativePointMarkers/);
  assert.doesNotMatch(source, /filter\(hasPointGeometry\)/);
});

test('editor coordinate index, focus fallback and initial view all consume representative points', () => {
  const index = source.slice(
    source.indexOf('const markerCoordinateById'),
    source.indexOf('const selectedPlatformFacilities'),
  );
  assert.match(index, /for \(const marker of representativePointMarkers\)/);
  assert.match(
    index,
    /coordinates\.set\(marker\.id, formatCoordinate\(marker\.geometry\.coordinates\)\)/,
  );
  const focus = source.slice(source.indexOf('const focusNode'), source.indexOf('const moveNode'));
  assert.match(focus, /representativePointMarkers\.find\(/);
  assert.match(focus, /node\.coordinate \?\? boundMarker\?\.geometry\.coordinates/);
  assert.doesNotMatch(focus, /geometry\.type === 'Point'/);
  const fit = source.slice(
    source.indexOf('function fitEditorView'),
    source.indexOf('function buildEditorTiles'),
  );
  assert.match(
    fit,
    /getRepresentativePointMarkers\(markers\)\.map\(\(marker\) => marker\.geometry\.coordinates\)/,
  );
});

test('editor station snapping and click binding share the representative candidates without synthetic IDs', () => {
  const snapping = source.slice(
    source.indexOf('const stationSnapCandidates'),
    source.indexOf('const roadGraph'),
  );
  assert.match(snapping, /pointMarkers\.filter/);
  assert.match(snapping, /isTransitPoiMarkerCompatibleWithStation/);
  assert.match(source, /findNearestSnapMarker\([\s\S]*?stationSnapCandidates/);
  assert.match(source, /boundPoiMarkerId: snapMarker(?:\?)?\.id/);
});
