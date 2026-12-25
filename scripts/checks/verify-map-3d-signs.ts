import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getMapSignOpacity,
  isMapSignWithinCullDistance,
  getMapSignPlaneYawRadians,
  getMapSignSceneY,
  moveMapSignLane,
  MAP_SIGN_NEAR_DISTANCE,
  MAP_SIGN_CULL_DISTANCE,
  shouldRenderMapSign,
} from '../../apps/web/lib/map-signage-renderer';

const placement = {
  id: 'sign-1',
  title: '方向',
  assetId: 'asset-1',
  worldId: 'lindong-overworld',
  x: 1,
  z: 2,
  y: 72,
  groundY: 64,
  yawDegrees: 90,
  widthBlocks: 8,
  heightBlocks: 4,
  mountKind: 'pole',
  status: 'published',
  createdAt: '2026-12-25T00:00:00.000Z',
  createdBy: 'admin',
  updatedAt: '2026-12-25T00:00:00.000Z',
  updatedBy: 'admin',
} as const;

test('3D sign yaw and altitude use explicit world metadata', () => {
  assert.equal(getMapSignSceneY(placement), 8);
  assert.ok(Math.abs(getMapSignPlaneYawRadians(0)) < 1e-8);
  assert.ok(Math.abs(getMapSignPlaneYawRadians(90) + Math.PI / 2) < 1e-8);
});

test('left-to-right lane ordering can move one lane without mutating IDs or contents', () => {
  const lanes = [
    { id: 'left', movement: 'left' },
    { id: 'right', movement: 'right' },
  ];
  assert.deepEqual(moveMapSignLane(lanes, 0, 1), [lanes[1], lanes[0]]);
  assert.deepEqual(
    lanes.map((lane) => lane.id),
    ['left', 'right'],
  );
  assert.deepEqual(moveMapSignLane(lanes, 0, -1), lanes);
});

test('3D sign visibility is limited to non-flat near view with a fade band', () => {
  assert.equal(shouldRenderMapSign(placement, { flat: false, distance: 900 }), true);
  assert.equal(shouldRenderMapSign(placement, { flat: true, distance: 900 }), false);
  assert.equal(
    shouldRenderMapSign(placement, { flat: false, distance: MAP_SIGN_NEAR_DISTANCE + 1 }),
    false,
  );
  assert.equal(getMapSignOpacity(30), 1);
  assert.ok(getMapSignOpacity(80) < 1 && getMapSignOpacity(80) > 0);
  assert.equal(MAP_SIGN_CULL_DISTANCE, 100);
  assert.equal(isMapSignWithinCullDistance(placement, { x: 100, z: 2 }), true);
  assert.equal(isMapSignWithinCullDistance(placement, { x: 102, z: 2 }), false);
});
