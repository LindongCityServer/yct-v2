import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  MapDirectionSignAsset,
  MapDirectionSignPlacement,
  MapRoadJunction,
} from '../../packages/contracts/src';
import {
  mapDirectionSignAssetSchema,
  mapDirectionSignPlacementSchema,
  mapJunctionApproachSchema,
  mapRoadJunctionSchema,
  mapSignageSnapshotSchema,
  mapSignageUpdateSchema,
} from '../../packages/schemas/src/map-signage';
import {
  emptyMapSignageSnapshot,
  filterPublishedMapSignageSnapshot,
  resolveMapSignageWriteResult,
} from '../../apps/web/lib/map-signage-store';

const now = '2026-12-25T13:00:00.000Z';
const stamp = (id: string) => ({
  id,
  createdAt: now,
  createdBy: 'admin-a',
  updatedAt: now,
  updatedBy: 'admin-a',
});
const draftAsset: Omit<
  MapDirectionSignAsset,
  'id' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy'
> = {
  title: '示例方向标志',
  kind: 'place_direction',
  imageUrl: `/api/map/signage-images/${'a'.repeat(24)}.png`,
  pixelWidth: 1200,
  pixelHeight: 600,
  sha256: 'a'.repeat(64),
  status: 'draft',
};
const draftJunction: Omit<
  MapRoadJunction,
  'id' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy'
> = {
  title: '中央路口',
  worldId: 'lindong-overworld',
  x: 100,
  z: 200,
  status: 'draft',
  approaches: [
    {
      id: 'approach_northbound',
      roadMarkerId: 'road-main',
      roadShapeId: 'road_shape_main',
      headingDegrees: 0,
      lanes: [
        { id: 'lane-left', movements: ['left'] },
        { id: 'lane-through-right', movements: ['straight', 'right'], destinationLabels: ['东环'] },
      ],
    },
  ],
};
const draftPlacement: Omit<
  MapDirectionSignPlacement,
  'id' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy'
> = {
  title: '北进口地点方向',
  assetId: 'asset-1',
  worldId: 'lindong-overworld',
  x: 100,
  z: 190,
  y: 72,
  groundY: 64,
  yawDegrees: 0,
  widthBlocks: 8,
  heightBlocks: 4,
  mountKind: 'cantilever',
  junctionId: 'junction-1',
  approachId: 'approach_northbound',
  status: 'draft',
};

test('sign asset and placement schemas enforce hash paths, dimensions, altitude and approach parent', () => {
  const asset: MapDirectionSignAsset = { ...draftAsset, ...stamp('asset-1') };
  assert.equal(mapDirectionSignAssetSchema.safeParse(asset).success, true);
  assert.equal(mapDirectionSignAssetSchema.safeParse({ ...asset, sha256: 'bad' }).success, false);
  assert.equal(mapDirectionSignAssetSchema.safeParse({ ...asset, pixelWidth: 20 }).success, false);
  const placement: MapDirectionSignPlacement = { ...draftPlacement, ...stamp('placement-1') };
  assert.equal(mapDirectionSignPlacementSchema.safeParse(placement).success, true);
  assert.equal(mapDirectionSignPlacementSchema.safeParse({ ...placement, y: 63 }).success, false);
  assert.equal(
    mapDirectionSignPlacementSchema.safeParse({ ...placement, junctionId: undefined }).success,
    false,
  );
});

test('junction approach lane order, movements and cardinal bearing round-trip through the schema', () => {
  const approach = draftJunction.approaches[0]!;
  assert.equal(mapJunctionApproachSchema.safeParse(approach).success, true);
  assert.equal(
    mapJunctionApproachSchema.safeParse({ ...approach, headingDegrees: 360 }).success,
    false,
  );
  assert.equal(mapJunctionApproachSchema.safeParse({ ...approach, lanes: [] }).success, false);
  assert.equal(
    mapRoadJunctionSchema.safeParse({ ...draftJunction, ...stamp('junction-1') }).success,
    true,
  );
});

test('update schema does not accept client-created timestamps or trusted image metadata', () => {
  assert.equal(
    mapSignageUpdateSchema.safeParse({
      baseRevision: 0,
      assets: [draftAsset],
      placements: [],
      junctions: [],
    }).success,
    false,
  );
  const parsed = mapSignageUpdateSchema.safeParse({
    baseRevision: 0,
    assets: [{ ...draftAsset, id: 'asset-1', createdAt: now }],
    placements: [],
    junctions: [],
  });
  assert.equal(parsed.success, true);
  if (parsed.success) assert.equal('createdAt' in parsed.data.assets[0]!, false);
});

test('empty snapshot schema is explicit and the shared empty value is stable', () => {
  const parsed = mapSignageSnapshotSchema.parse(emptyMapSignageSnapshot);
  assert.deepEqual(parsed, emptyMapSignageSnapshot);
  assert.equal(mapSignageSnapshotSchema.safeParse({ revision: 2 }).success, false);
});

const registered = { ...emptyMapSignageSnapshot, assets: [{ ...draftAsset, ...stamp('asset-1') }] };

test('placement references require a known asset, junction, and approach', () => {
  const input = {
    baseRevision: 0,
    assets: [{ ...draftAsset, id: 'asset-1' }],
    placements: [{ ...draftPlacement, junctionId: 'junction-1' }],
    junctions: [{ ...draftJunction, id: 'junction-1' }],
  };
  const success = resolveMapSignageWriteResult({
    current: registered,
    update: input,
    actorId: 'admin-a',
    now,
  });
  assert.equal(success.ok, true);
  if (!success.ok) return;
  assert.equal(success.snapshot.revision, 1);
  assert.equal(success.snapshot.assets[0]?.id, 'asset-1');
  assert.equal(success.snapshot.placements[0]?.assetId, 'asset-1');
  assert.equal(success.snapshot.placements[0]?.approachId, 'approach_northbound');
  const wrongApproach = resolveMapSignageWriteResult({
    current: registered,
    update: { ...input, placements: [{ ...draftPlacement, approachId: 'missing' }] },
    actorId: 'admin-a',
    now,
  });
  assert.deepEqual(wrongApproach, {
    ok: false,
    reason: 'invalid_reference',
    snapshot: registered,
  });
  const wrongAsset = resolveMapSignageWriteResult({
    current: registered,
    update: { ...input, placements: [{ ...draftPlacement, assetId: 'missing' }] },
    actorId: 'admin-a',
    now,
  });
  assert.deepEqual(wrongAsset, {
    ok: false,
    reason: 'invalid_reference',
    snapshot: registered,
  });
});

test('stale base revision is rejected before constructing or writing new records', () => {
  const current = { ...emptyMapSignageSnapshot, revision: 4 };
  assert.deepEqual(
    resolveMapSignageWriteResult({
      current,
      update: { baseRevision: 3, assets: registered.assets, placements: [], junctions: [] },
      actorId: 'admin-a',
      now,
    }),
    { ok: false, reason: 'revision_conflict', snapshot: current },
  );
});

test('public snapshot excludes draft and archived assets and orphan placements', () => {
  const stampAll = (id: string) => stamp(id);
  const publishedAsset: MapDirectionSignAsset = {
    ...draftAsset,
    ...stampAll('asset-live'),
    status: 'published',
  };
  const draftAssetRecord: MapDirectionSignAsset = {
    ...draftAsset,
    ...stampAll('asset-draft'),
    imageUrl: `/api/map/signage-images/${'b'.repeat(24)}.jpg`,
    sha256: 'b'.repeat(64),
  };
  const livePlacement: MapDirectionSignPlacement = {
    ...draftPlacement,
    ...stampAll('placement-live'),
    assetId: 'asset-live',
    status: 'published',
  };
  const orphanPlacement: MapDirectionSignPlacement = {
    ...draftPlacement,
    ...stampAll('placement-draft'),
    assetId: 'asset-draft',
    status: 'published',
  };
  const junction: MapRoadJunction = {
    ...draftJunction,
    ...stampAll('junction-1'),
    status: 'published',
  };
  const publicSnapshot = filterPublishedMapSignageSnapshot({
    revision: 7,
    assets: [publishedAsset, draftAssetRecord],
    placements: [livePlacement, orphanPlacement],
    junctions: [junction],
  });
  assert.deepEqual(
    publicSnapshot.assets.map((item) => item.id),
    ['asset-live'],
  );
  assert.deepEqual(
    publicSnapshot.placements.map((item) => item.id),
    ['placement-live'],
  );
  assert.deepEqual(
    publicSnapshot.junctions.map((item) => item.id),
    ['junction-1'],
  );
  assert.equal(publicSnapshot.revision, 7);
});

test('pure update builder rejects duplicate IDs for an existing asset', () => {
  const duplicate = resolveMapSignageWriteResult({
    current: registered,
    update: {
      baseRevision: 0,
      assets: [
        { ...draftAsset, id: 'asset-1' },
        { ...draftAsset, id: 'asset-1' },
      ],
      placements: [],
      junctions: [],
    },
    actorId: 'admin-a',
    now,
  });
  assert.deepEqual(duplicate, {
    ok: false,
    reason: 'duplicate_id',
    snapshot: registered,
  });
});

test('PUT cannot register an asset or replace a trusted image, and new placements start as drafts', () => {
  const update = {
    baseRevision: 0,
    assets: registered.assets,
    placements: [
      { ...draftPlacement, status: undefined, approachId: undefined, junctionId: undefined },
    ],
    junctions: [],
  };
  const input = { current: registered, update, actorId: 'tester', now };
  for (const change of [
    { id: 'fake' },
    { imageUrl: `/api/map/signage-images/${'b'.repeat(24)}.png` },
    { sha256: 'b'.repeat(64) },
    { kind: 'traffic_signal' as const },
    { pixelWidth: 500 },
    { pixelHeight: 200 },
  ]) {
    assert.equal(
      resolveMapSignageWriteResult({
        ...input,
        update: { ...update, assets: [{ ...registered.assets[0]!, ...change }] },
      }).ok,
      false,
    );
  }
  const result = resolveMapSignageWriteResult(input);
  assert.ok(result.ok);
  assert.equal(result.snapshot.placements[0]?.status, 'draft');
  assert.equal(result.snapshot.placements[0]?.createdAt, now);
  assert.equal(result.snapshot.placements[0]?.updatedBy, 'tester');
  assert.deepEqual(result.snapshot.assets, registered.assets);
});
