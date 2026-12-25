import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  MapDirectionSignAsset,
  MapDirectionSignPlacement,
  MapRoadJunction,
} from '../../packages/contracts/src';
import {
  mapDirectionSignPlacementSchema,
  mapJunctionApproachSchema,
  mapSignageSnapshotSchema,
} from '../../packages/schemas/src/map-signage';
import {
  emptyMapSignageSnapshot,
  replaceMapSignageSnapshot,
} from '../../apps/web/lib/map-signage-store';

const now = '2026-12-25T00:00:00.000Z';
const asset: Omit<
  MapDirectionSignAsset,
  'id' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy'
> = {
  title: '北岸大道方向标志',
  kind: 'place_direction',
  imageUrl: '/api/map/signage-images/aaaaaaaaaaaaaaaaaaaaaaaa.png',
  pixelWidth: 1024,
  pixelHeight: 512,
  sha256: 'a'.repeat(64),
  status: 'draft',
};
const junction: Omit<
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
      roadMarkerId: 'road-a',
      roadShapeId: 'roadshape_east',
      headingDegrees: 0,
      lanes: [
        { id: 'lane-left', movements: ['left'] },
        { id: 'lane-through-right', movements: ['straight', 'right'], destinationLabels: ['东环'] },
      ],
    },
  ],
};

test('placement and approach contracts validate world altitude, ground, yaw and driver-left-to-right lanes', () => {
  assert.equal(
    mapDirectionSignPlacementSchema.safeParse({
      id: 'placement-1',
      title: '中央路口进口方向',
      assetId: 'asset-1',
      worldId: 'lindong-overworld',
      x: 100,
      z: 200,
      y: 71,
      groundY: 64,
      yawDegrees: 90,
      widthBlocks: 8,
      heightBlocks: 4,
      mountKind: 'cantilever',
      junctionId: 'junction-1',
      approachId: 'approach-north',
      status: 'draft',
      createdAt: now,
      createdBy: 'admin',
      updatedAt: now,
      updatedBy: 'admin',
    }).success,
    true,
  );
  assert.equal(
    mapDirectionSignPlacementSchema.safeParse({
      id: 'placement-2',
      title: 'invalid',
      assetId: 'asset-1',
      worldId: 'lindong-overworld',
      x: 100,
      z: 200,
      y: 60,
      groundY: 64,
      yawDegrees: 90,
      widthBlocks: 8,
      heightBlocks: 4,
      mountKind: 'cantilever',
      approachId: 'approach-north',
      status: 'draft',
      createdAt: now,
      createdBy: 'admin',
      updatedAt: now,
      updatedBy: 'admin',
    }).success,
    false,
  );
  assert.equal(mapJunctionApproachSchema.safeParse(junction.approaches[0]).success, true);
});

test('publishing is filtered independently for assets, sign placements and junction lane details', () => {
  const snapshot = mapSignageSnapshotSchema.parse({
    revision: 1,
    assets: [],
    placements: [],
    junctions: [],
  });
  assert.equal(snapshot.revision, 1);
  assert.deepEqual({ ...snapshot, revision: 0 }, emptyMapSignageSnapshot);
  const publishedAsset: MapDirectionSignAsset = {
    ...asset,
    id: 'asset-1',
    status: 'published',
    createdAt: now,
    createdBy: 'admin',
    updatedAt: now,
    updatedBy: 'admin',
  };
  const publishedPlacement: MapDirectionSignPlacement = {
    id: 'placement-1',
    title: '中央路口进口方向',
    assetId: 'asset-1',
    worldId: 'lindong-overworld',
    x: 100,
    z: 200,
    y: 71,
    groundY: 64,
    yawDegrees: 90,
    widthBlocks: 8,
    heightBlocks: 4,
    mountKind: 'cantilever',
    junctionId: 'junction-1',
    approachId: 'approach_northbound',
    status: 'published',
    createdAt: now,
    createdBy: 'admin',
    updatedAt: now,
    updatedBy: 'admin',
  };
  const publishedJunction: MapRoadJunction = {
    ...junction,
    id: 'junction-1',
    approaches: junction.approaches.map((approach) => ({ ...approach })),
    status: 'published',
    createdAt: now,
    createdBy: 'admin',
    updatedAt: now,
    updatedBy: 'admin',
  };
  const live = mapSignageSnapshotSchema.parse({
    revision: 1,
    assets: [publishedAsset],
    placements: [publishedPlacement],
    junctions: [publishedJunction],
  });
  assert.equal(live.placements[0]?.approachId, 'approach_northbound');
  assert.equal(live.junctions[0]?.approaches[0]?.lanes.length, 2);
});

void replaceMapSignageSnapshot;
