import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  MapMarkerSnapshot,
  MapRoadJunction,
  MapSignageSnapshot,
} from '../../packages/contracts/src';
import {
  changedPublishedRoadBindings,
  createMapSignageRoadValidator,
  indexMapSignageRoads,
  removeSignageBindingTarget,
  selectSignageRoad,
  validateMapSignageRoadBindings,
} from '../../apps/web/lib/map-signage-bindings';

type Marker = MapMarkerSnapshot['markers'][number];
const worldId = 'lindong-overworld';
const coordinates: Array<[number, number]> = [
  [12, 90],
  [12, 20],
];
const line: Marker = {
  id: 'road-a',
  label: '同名路',
  categoryId: 'road',
  geometry: { type: 'LineString', coordinates, shapeMeta: { id: 'one' } },
  spatial: { worldId },
};
const multi: Marker = {
  id: 'road-b',
  label: '同名路',
  geometry: {
    type: 'MultiLineString',
    coordinates: [
      coordinates,
      [
        [8, 90],
        [8, 20],
      ],
    ],
    shapeMeta: [{ id: 'main' }, { id: 'spur', roadRole: 'ramp' }],
  },
  spatial: { networkKind: 'road', worldId },
};
const old: Marker = {
  id: 'road-endpoints-abc',
  label: '同名路',
  categoryId: 'road',
  geometry: { type: 'MultiPoint', coordinates },
};
const closed: Marker = {
  id: 'road-c',
  label: '同名路',
  categoryId: 'road',
  geometry: { type: 'LineString', coordinates },
};
const stamp = {
  createdAt: '2026-12-27T00:00:00.000Z',
  createdBy: 'tester',
  updatedAt: '2026-12-27T00:00:00.000Z',
  updatedBy: 'tester',
  status: 'published' as const,
};
const junction = (roadMarkerId: string, roadShapeId?: string): MapRoadJunction => ({
  id: 'junction-a',
  title: '北路口',
  worldId,
  x: 12,
  z: 20,
  ...stamp,
  approaches: [
    {
      id: 'in-east',
      roadMarkerId,
      roadShapeId,
      headingDegrees: 90,
      lanes: [{ id: 'left', movements: ['left'] }],
    },
  ],
});

test('single roads and legacy endpoints accept omitted shape references, never a fallback graph ID', () => {
  const validate = createMapSignageRoadValidator([line, old, closed], worldId);
  for (const m of [line, old, closed]) {
    assert.equal(validate(junction(m.id)), undefined);
    assert.ok(validate(junction(m.id, 'legacy-line-0')));
    assert.ok(validate(junction(m.id, JSON.stringify([m.id, 'one']))));
  }
  assert.equal(validate(junction(line.id, 'one')), undefined);
  assert.ok(validate(junction(closed.id, 'one')));
  assert.ok(validate(junction(old.id, 'one')));
  const roads = indexMapSignageRoads([line, old, closed, multi], worldId);
  assert.deepEqual(selectSignageRoad(roads.get(line.id)), {
    roadMarkerId: 'road-a',
    roadShapeId: 'one',
  });
  for (const m of [old, closed, multi])
    assert.deepEqual(selectSignageRoad(roads.get(m.id)), {
      roadMarkerId: m.id,
      roadShapeId: undefined,
    });
  assert.deepEqual(selectSignageRoad(undefined), { roadMarkerId: '', roadShapeId: undefined });
});

test('only published junctions are checked; invalid worlds, missing markers, point POIs and ambiguous IDs fail closed', () => {
  const j = junction(line.id, 'one');
  const other = { ...line, spatial: { worldId: 'nether' } };
  assert.equal(
    validateMapSignageRoadBindings(
      [
        { ...j, status: 'draft' },
        { ...j, status: 'archived' },
      ],
      [],
      worldId,
    ),
    undefined,
  );
  assert.ok(validateMapSignageRoadBindings([{ ...j, worldId: 'nether' }], [other], worldId));
  assert.equal(validateMapSignageRoadBindings([j], [other, line], worldId), undefined);
  for (const markers of [
    [],
    [other],
    [multi, old],
    [line, line],
    [{ ...line, categoryId: 'transit-line' }],
    [{ ...line, geometry: { type: 'Point' as const, coordinates: [1, 2] as [number, number] } }],
  ]) {
    assert.match(validateMapSignageRoadBindings([j], markers, worldId)!, /北路口.*in-east.*road-a/);
  }
  for (const c of [
    [[0, 0]],
    [
      [0, 0],
      [0, 0],
    ],
  ] as [number, number][][]) {
    assert.ok(
      validateMapSignageRoadBindings(
        [junction(old.id)],
        [{ ...old, geometry: { type: 'MultiPoint', coordinates: c } }],
        worldId,
      ),
    );
  }
});

test('multiple sublines must bind exactly one explicit and unique shapeMeta.id, independent of array order', () => {
  const check = (marker: Marker, shapeId?: string) =>
    validateMapSignageRoadBindings([junction(multi.id, shapeId)], [marker, line], worldId);
  if (multi.geometry.type !== 'MultiLineString') throw Error('expected fixture multi');
  const geometry = multi.geometry;
  assert.match(check(multi)!, /明确选择/);
  assert.ok(check(multi, 'one'));
  assert.ok(check(multi, 'legacy-line-1'));
  assert.equal(check(multi, 'spur'), undefined);
  assert.equal(
    check(
      {
        ...multi,
        geometry: {
          ...geometry,
          coordinates: [...geometry.coordinates].reverse(),
          shapeMeta: [...geometry.shapeMeta!].reverse(),
        },
      },
      'spur',
    ),
    undefined,
  );
  const unnamed = { ...multi, geometry: { ...geometry, shapeMeta: undefined } };
  assert.match(check(unnamed)!, /补齐/);
  assert.ok(check(unnamed, 'legacy-line-0'));
  assert.ok(
    check(
      { ...multi, geometry: { ...geometry, shapeMeta: [{ id: 'spur' }, { id: 'spur' }] } },
      'spur',
    ),
  );
  assert.equal(
    check({ ...multi, geometry: { ...geometry, shapeMeta: [{}, { id: 'spur' }] } }, 'spur'),
    undefined,
  );
  assert.equal(
    check({
      ...multi,
      geometry: { ...geometry, shapeMeta: undefined, coordinates: [coordinates] },
    }),
    undefined,
  );
});

test('deleting an approach retains the parent and unrelated IDs; deleting a junction clears both without deleting placements', () => {
  const j = junction(line.id, 'one');
  j.approaches.push({ ...j.approaches[0]!, id: 'other' });
  const placement = {
    id: 'a',
    assetId: 'face',
    worldId,
    ...stamp,
    title: '标牌',
    x: 1,
    y: 70,
    z: 8,
    groundY: 64,
    yawDegrees: 270,
    widthBlocks: 3,
    heightBlocks: 2,
    mountKind: 'pole' as const,
    markerId: 'point',
    junctionId: j.id,
    approachId: 'in-east',
  };
  const snapshot: MapSignageSnapshot = {
    revision: 1,
    assets: [],
    junctions: [j, { ...j, id: 'junction-b' }],
    placements: [
      placement,
      { ...placement, id: 'b', approachId: 'other' },
      { ...placement, id: 'c', junctionId: 'junction-b' },
    ],
  };
  assert.deepEqual(changedPublishedRoadBindings(snapshot, structuredClone(snapshot)), []);
  const moved = structuredClone(snapshot);
  moved.placements[0]!.junctionId = 'junction-b';
  assert.deepEqual(
    changedPublishedRoadBindings(snapshot, moved).map((s) => s.id),
    ['junction-b'],
  );
  const partial = removeSignageBindingTarget(snapshot, j.id, 'in-east');
  assert.equal(partial.junctions[0]!.approaches.length, 1);
  assert.equal(partial.placements[0]!.junctionId, j.id);
  assert.equal(partial.placements[0]!.markerId, 'point');
  assert.equal(partial.placements[0]!.approachId, undefined);
  assert.equal(partial.placements[1]!.approachId, 'other');
  assert.equal(partial.placements[2]!, snapshot.placements[2]);
  const full = removeSignageBindingTarget({ ...snapshot, ...partial }, j.id);
  assert.equal(full.junctions.length, 1);
  assert.equal(full.placements.length, 3);
  for (const p of full.placements.slice(0, 2)) {
    assert.equal('junctionId' in p, false);
    assert.equal('approachId' in p, false);
  }
  assert.equal(full.placements[2]!, snapshot.placements[2]);
  assert.equal(snapshot.junctions[0]!.approaches.length, 2);
  assert.equal(snapshot.placements[0]!.approachId, 'in-east');
});
