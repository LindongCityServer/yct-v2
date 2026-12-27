import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import type { MapDirectionSignAsset, MapSignageSnapshot } from '../../packages/contracts/src';
import { appPath } from '../../apps/web/lib/app-paths';
import { createMapSignageLayer } from '../../apps/web/lib/map-signage-layer';
import {
  buildMapSignIndex,
  getMapSignOpacity,
  getMapSignPlaneYawRadians,
  getMapSignSceneY,
  getNearbyMapSigns,
  moveMapSignLane,
  MAP_SIGN_NEAR_DISTANCE,
  MAP_SIGN_CULL_DISTANCE,
} from '../../apps/web/lib/map-signage-renderer';

// Three is a web dependency. Exercise its actual geometry and raycaster without WebGL or network I/O.
const web = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const THREE = await import(new URL('./three.module.js', pathToFileURL(web.resolve('three'))).href);
const stamp = {
  status: 'published',
  createdAt: '2026-12-25T00:00:00.000Z',
  createdBy: 'admin',
  updatedAt: '2026-12-25T00:00:00.000Z',
  updatedBy: 'admin',
} as const;
const front: MapDirectionSignAsset = {
  ...stamp,
  id: 'asset-1',
  title: '正面',
  kind: 'bus_stop',
  imageUrl: `/api/map/signage-images/${'a'.repeat(24)}.png`,
  pixelWidth: 900,
  pixelHeight: 600,
  sha256: 'a'.repeat(64),
};
const back = {
  ...front,
  id: 'asset-2',
  title: '背面',
  imageUrl: `/api/map/signage-images/${'b'.repeat(24)}.webp`,
  sha256: 'b'.repeat(64),
};
const placement = {
  ...stamp,
  id: 'sign-1',
  title: '方向',
  assetId: front.id,
  worldId: 'lindong-overworld',
  markerId: 'poi-1',
  x: 1,
  z: 2,
  y: 72,
  groundY: 64,
  yawDegrees: 0,
  widthBlocks: 8,
  heightBlocks: 4,
  mountKind: 'pole',
} as const;
const snapshot: MapSignageSnapshot = {
  revision: 5,
  assets: [front, back],
  placements: [placement],
  junctions: [],
};
const world = placement.worldId;
const view = { x: 1, z: 2, flat: false, distance: 60 };

test('3D sign altitude and clockwise bearings correspond to the actual +Z plane normal', () => {
  assert.equal(getMapSignSceneY(placement), 8);
  for (const [bearing, x, z] of [
    [0, 0, -1],
    [90, 1, 0],
    [180, 0, 1],
    [270, -1, 0],
  ]) {
    const normal = new THREE.Vector3(0, 0, 1).applyAxisAngle(
      new THREE.Vector3(0, 1, 0),
      getMapSignPlaneYawRadians(bearing),
    );
    assert.ok(Math.abs(normal.x - x) < 1e-8 && Math.abs(normal.z - z) < 1e-8);
  }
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

test('the index accepts only this world, published placements and every explicitly referenced published face', () => {
  const input: MapSignageSnapshot = {
    ...snapshot,
    assets: [
      front,
      back,
      { ...front, id: 'draft', status: 'draft' },
      { ...back, id: 'old', status: 'archived' },
    ],
    placements: [
      { ...placement, backAssetId: back.id },
      { ...placement, id: 'other', worldId: 'other' },
      { ...placement, id: 'draft', status: 'draft' },
      { ...placement, id: 'retired', status: 'archived' },
      { ...placement, id: 'draft-front', assetId: 'draft' },
      { ...placement, id: 'archived-back', backAssetId: 'old' },
      { ...placement, id: 'draft-back', backAssetId: 'draft' },
      { ...placement, id: 'missing-back', backAssetId: 'none' },
      { ...placement, id: 'missing-front', assetId: 'none' },
    ],
  };
  assert.equal(buildMapSignIndex(input, '').size, 0);
  assert.deepEqual(
    [...getNearbyMapSigns(buildMapSignIndex(input, world), view).keys()],
    [
      {
        placement: input.placements[0],
        frontUrl: appPath(front.imageUrl),
        backUrl: appPath(back.imageUrl),
      },
    ],
  );
  for (const imageUrl of [
    'https://example.org/a.png',
    '//example.org/a.png',
    '/api/map/signage-images/no.png',
    `${front.imageUrl}?preview=1`,
    front.imageUrl.replace('.png', '.gif'),
  ]) {
    assert.equal(
      buildMapSignIndex({ ...snapshot, assets: [{ ...front, imageUrl }] }, world).size,
      0,
    );
  }
});

test('both zoom and ground radius fade at 60–100 blocks, including negative and diagonal cells', () => {
  assert.equal(MAP_SIGN_NEAR_DISTANCE, 100);
  assert.equal(MAP_SIGN_CULL_DISTANCE, 100);
  assert.deepEqual([30, 60, 80, 100, 900].map(getMapSignOpacity), [1, 1, 0.5, 0, 0]);
  const cells = buildMapSignIndex(snapshot, world);
  const opacities = (change: Partial<typeof view>) => [
    ...getNearbyMapSigns(cells, { ...view, ...change }).values(),
  ];
  assert.deepEqual(opacities({}), [1]);
  assert.deepEqual(opacities({ flat: true }), []);
  assert.deepEqual(opacities({ distance: 80 }), [0.5]);
  assert.deepEqual(opacities({ distance: 100 }), []);
  assert.deepEqual(opacities({ x: -47, z: -62 }), [0.5]);
  assert.deepEqual(opacities({ x: 100 }), [0.025]);
  assert.deepEqual(opacities({ x: 101 }), []);
  assert.deepEqual(opacities({ x: 81, z: 82 }), []);
  assert.deepEqual(opacities({ x: 10000 }), []);
});

function makeLayer() {
  const requests: { url: string; complete: () => void }[] = [];
  const released: string[] = [];
  const layer = createMapSignageLayer({
    load(url, onLoad) {
      const texture = new THREE.Texture();
      texture.name = url;
      texture.addEventListener('dispose', () => released.push(url));
      requests.push({
        url,
        complete: () => {
          texture.image = {};
          onLoad?.(texture);
        },
      });
      return texture;
    },
  });
  const ray = (side: -1 | 1) =>
    new THREE.Raycaster(new THREE.Vector3(1, 8, 2 + side * 10), new THREE.Vector3(0, 0, -side));
  const pick = (side: -1 | 1) => {
    layer.group.updateMatrixWorld(true);
    return layer.pickMarkerId(ray(side));
  };
  return { layer, requests, released, pick, ray };
}

test('fixed-size single-sided planes pick only loaded faces, and a rear image reads in its own orientation', () => {
  const { layer, requests, pick, ray } = makeLayer();
  const twoSided = { ...snapshot, placements: [{ ...placement, backAssetId: back.id }] };
  layer.update(twoSided, world, view);
  assert.equal(pick(-1), undefined);
  assert.equal(pick(1), undefined);
  requests[0]!.complete();
  layer.update(twoSided, world, view);
  assert.equal(pick(-1), placement.markerId);
  assert.equal(pick(1), undefined);
  requests[1]!.complete();
  layer.update(twoSided, world, { ...view, distance: 80 });
  assert.equal(pick(1), placement.markerId);
  for (const side of [-1, 1] as const) {
    const [hit] = ray(side).intersectObject(layer.group, true);
    const { geometry, material } = hit.object;
    assert.equal(material.side, THREE.FrontSide);
    assert.equal(material.map.name, appPath(side === -1 ? front.imageUrl : back.imageUrl));
    assert.equal(material.opacity, 0.5);
    assert.deepEqual([geometry.parameters.width, geometry.parameters.height], [8, 4]);
    assert.deepEqual(hit.object.scale.toArray(), [1, 1, 1]);
    assert.equal(hit.point.y, 8);
  }
  layer.update(twoSided, world, { ...view, distance: 99 });
  assert.equal(pick(-1), undefined);
  layer.update(snapshot, world, view);
  requests[2]!.complete();
  layer.update(snapshot, world, view);
  assert.equal(pick(-1), placement.markerId);
  assert.equal(pick(1), undefined);
  layer.dispose();
});

test('only nearby textures load; sharing, 2D, world, revision and history switches release stale resources', () => {
  const { layer, requests, released, pick } = makeLayer();
  const data: MapSignageSnapshot = {
    ...snapshot,
    placements: [
      placement,
      { ...placement, id: 'second', x: 50 },
      { ...placement, id: 'far', x: 1000, assetId: back.id },
    ],
  };
  layer.update(data, undefined, view);
  layer.update(data, world, { ...view, flat: true });
  layer.update(data, world, { ...view, distance: 900 });
  assert.equal(requests.length, 0);
  layer.update(data, world, view);
  assert.equal(layer.group.children.length, 2);
  assert.equal(requests.length, 1);
  layer.update(data, world, { ...view, x: 105 });
  assert.equal(layer.group.children.length, 1);
  assert.equal(released.length, 0);
  layer.update(data, world, { ...view, x: 1000 });
  assert.deepEqual(released, [appPath(front.imageUrl)]);
  assert.equal(requests[1]!.url, appPath(back.imageUrl));
  layer.update(data, world, { ...view, flat: true });
  requests[0]!.complete();
  assert.equal(layer.group.visible, false);
  assert.equal(layer.group.children.length, 0);
  layer.update(data, world, view);
  requests[2]!.complete();
  layer.update(data, world, view);
  assert.equal(pick(-1), placement.markerId);
  layer.update(data, 'other', view);
  assert.equal(pick(-1), undefined);
  layer.update(data, world, view);
  layer.update(null, world, view);
  assert.equal(layer.group.children.length, 0);
  layer.update(data, world, view);
  assert.equal(layer.group.children.length, 2);
  data.revision++;
  data.placements = [];
  layer.update(data, world, view);
  assert.equal(layer.group.children.length, 0);
  assert.equal(released.length, requests.length);
  layer.dispose();
});

test('a traffic signal is one static texture, without generated lamp states or animated meshes', () => {
  const { layer, requests, released } = makeLayer();
  const data: MapSignageSnapshot = {
    ...snapshot,
    assets: [{ ...front, kind: 'traffic_signal' }],
    placements: [{ ...placement, mountKind: 'unknown' }],
  };
  layer.update(data, world, view);
  requests[0]!.complete();
  layer.update(data, world, view);
  assert.equal(layer.group.children[0]!.children.length, 1);
  assert.equal(requests.length, 1);
  layer.dispose();
  assert.deepEqual(released, [appPath(front.imageUrl)]);
});
