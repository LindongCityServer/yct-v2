import assert from 'node:assert/strict';
import test from 'node:test';
import type { MapGeometry, MapMarkerSpatialMetadata } from '../../packages/contracts/src';
import { mapGeometrySchema, poiSubmissionAdminUpdateSchema } from '../../packages/schemas/src/map';
import {
  buildMapGeometryFromDraft,
  createPoiGeometryDraft,
  type PoiGeometryDraft,
} from '../../apps/web/components/admin-poi-panel';
import {
  upgradePoiGeometryAndSpatial,
  upgradePoiGeometryToMultiShapes,
} from '../../apps/web/lib/poi-geometry-format';

const coordinateY = [64, 65, 66, 70, 71, 72];

test('MultiPoint accepts one coordinate and round-trips through the editor draft', () => {
  const geometry: MapGeometry = { type: 'MultiPoint', coordinates: [[3, 4]] };
  assert.equal(mapGeometrySchema.safeParse(geometry).success, true);
  const draft = createPoiGeometryDraft(geometry, [72]);
  assert.equal(draft.type, 'MultiPoint');
  assert.deepEqual(buildMapGeometryFromDraft(draft).geometry, geometry);
});

test('MultiLineString preserves line order, Y order, metadata and implicit loop closure', () => {
  const geometry: MapGeometry = {
    type: 'MultiLineString',
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
      ],
      [
        [20, 20],
        [30, 20],
        [30, 30],
        [20, 20],
      ],
    ],
    shapeMeta: [{ direction: 'forward', roadRole: 'auxiliary' }, { isLoop: true }],
  };
  const draft = createPoiGeometryDraft(geometry, coordinateY);
  assert.equal(draft.type, 'MultiLineString');
  if (draft.type !== 'MultiLineString') return;
  assert.equal(draft.lines.length, 2);
  assert.deepEqual(
    draft.lines[0]?.coordinates.map((item) => item.y),
    ['64', '65', '66'],
  );
  assert.deepEqual(
    draft.lines[1]?.coordinates.map((item) => item.y),
    ['70', '71', '72'],
  );
  assert.equal(draft.lines[1]?.shapeMeta.isLoop, true);
  const rebuilt = buildMapGeometryFromDraft(draft).geometry;
  assert.equal(rebuilt?.type, 'MultiLineString');
  if (rebuilt?.type !== 'MultiLineString') return;
  assert.deepEqual(rebuilt.coordinates, [geometry.coordinates[0], geometry.coordinates[1].slice(0, 3)]);
  assert.equal(rebuilt.shapeMeta?.[0]?.direction, 'forward');
  assert.equal(rebuilt.shapeMeta?.[0]?.roadRole, 'auxiliary');
  assert.equal(rebuilt.shapeMeta?.[1]?.isLoop, true);
  assert.ok(rebuilt.shapeMeta?.every((meta) => Boolean(meta.id)), '编辑保存应为每条线生成稳定 ID');
});

test('closing a line does not duplicate the closing coordinate when re-opened', () => {
  const geometry: MapGeometry = {
    type: 'LineString',
    coordinates: [
      [0, 0],
      [5, 0],
      [5, 5],
      [0, 0],
    ],
  };
  const draft = createPoiGeometryDraft(geometry);
  assert.equal(draft.type, 'LineString');
  if (draft.type !== 'LineString') return;
  assert.equal(draft.coordinates.length, 3);
  assert.equal(draft.shapeMeta.isLoop, true);
  const rebuilt = buildMapGeometryFromDraft(draft).geometry;
  assert.equal(rebuilt?.type, 'LineString');
  if (rebuilt?.type !== 'LineString') return;
  assert.deepEqual(rebuilt.coordinates, [[0, 0], [5, 0], [5, 5]]);
  assert.equal(rebuilt.shapeMeta?.isLoop, true);
  assert.ok(rebuilt.shapeMeta?.id);
});

test('single geometry writes upgrade to Multi* while preserving spatial Y metadata', () => {
  const spatial: MapMarkerSpatialMetadata = { coordinateY: [64, 65], direction: 'reverse' };
  const upgraded = upgradePoiGeometryAndSpatial(
    {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
    spatial,
  );
  assert.equal(upgraded.geometry.type, 'MultiLineString');
  if (upgraded.geometry.type !== 'MultiLineString') return;
  assert.deepEqual(upgraded.geometry.coordinates, [[[0, 0], [1, 1]]]);
  assert.ok(upgraded.geometry.shapeMeta?.[0]?.id);
  assert.deepEqual(upgraded.spatial, spatial);
  assert.deepEqual(upgradePoiGeometryToMultiShapes({ type: 'Point', coordinates: [1, 2] }), {
    type: 'MultiPoint',
    coordinates: [[1, 2]],
  });
});

test('accessPathMarkerId requires metro entrance category', () => {
  const base = {
    title: '出口',
    categoryId: 'metro-entrance',
    geometry: { type: 'Point', coordinates: [1, 2] } as const,
    accessPathMarkerId: 'path-1',
    visibility: 'private' as const,
  };
  assert.equal(poiSubmissionAdminUpdateSchema.safeParse(base).success, true);
  assert.equal(
    poiSubmissionAdminUpdateSchema.safeParse({ ...base, categoryId: 'dining' }).success,
    false,
  );
  assert.equal(
    poiSubmissionAdminUpdateSchema.safeParse({
      ...base,
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      },
    }).success,
    false,
  );
});

void (undefined as unknown as PoiGeometryDraft);
