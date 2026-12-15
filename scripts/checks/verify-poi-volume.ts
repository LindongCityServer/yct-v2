import assert from 'node:assert/strict';
import test from 'node:test';
import type { MapGeometry, MapMarkerSpatialMetadata } from '../../packages/contracts/src';
import {
  legacyMapMarkerAdminUpdateSchema,
  mapMarkerSpatialMetadataSchema,
  poiSubmissionAdminCreateSchema,
  poiSubmissionAdminUpdateSchema,
  poiSubmissionSchema,
} from '../../packages/schemas/src/map';
import {
  buildMapVolumeFromGeometry,
  getPerShapeVolumeBounds,
  getPoiVolumeHeight,
  getPoiVolumeHeightError,
  getPoiVolumeHeightInputError,
  getPoiVolumeShapeIndexForLayer,
  synchronizePoiVolumeGeometry,
  withPoiVolumeHeight,
  withUniformPoiVolumeHeight,
} from '../../apps/web/lib/poi-volume';
import {
  buildMap3DShapes,
  getMap3DShapeHeights,
  MAP_3D_MIN_BUILDING_HEIGHT,
} from '../../apps/web/lib/map-3d';
import {
  getDefaultBuildingHeightBlocks,
  getRingFootprintMetrics,
} from '../../apps/web/lib/map-extrusion';

const first = { minX: 0, minZ: 0, maxX: 40, maxZ: 30 };
const second = { minX: 50, minZ: 0, maxX: 80, maxZ: 30 };
const rectangle: MapGeometry = { type: 'Rectangle', bounds: first };
const ring = ({ minX, minZ, maxX, maxZ }: typeof first): Array<[number, number]> => [
  [minX, minZ],
  [maxX, minZ],
  [maxX, maxZ],
  [minX, maxZ],
  [minX, minZ],
];
const regions: MapGeometry[] = [
  rectangle,
  { type: 'MultiRectangle', rectangles: [first, second] },
  { type: 'Polygon', coordinates: [ring(first)] },
  { type: 'MultiPolygon', coordinates: [[ring(first)], [ring(second)]] },
];
const schemas = [
  ['public', poiSubmissionSchema],
  ['admin create', poiSubmissionAdminCreateSchema],
  ['admin update', poiSubmissionAdminUpdateSchema],
  ['legacy update', legacyMapMarkerAdminUpdateSchema],
] as const;
const payload = (geometry?: MapGeometry, spatial?: MapMarkerSpatialMetadata) => ({
  title: 'Review building',
  label: 'Review building',
  categoryId: 'commerce',
  visibility: 'private',
  geometry,
  spatial,
});

test('#60 single volume preserves the edited bound instead of swapping fields', () => {
  for (const geometry of [regions[0]!, regions[2]!]) {
    const volume = buildMapVolumeFromGeometry(geometry, 128, 68)!;
    assert.ok(volume.type === 'ExtrudedRectangle' || volume.type === 'ExtrudedPolygon');
    assert.deepEqual({ minY: volume.minY, maxY: volume.maxY }, { minY: 128, maxY: 68 });
    const parsed = mapMarkerSpatialMetadataSchema.safeParse({ volume });
    assert.equal(parsed.success, false);
    if (!parsed.success) assert.deepEqual(parsed.error.issues[0]!.path, ['volume', 'maxY']);
  }
});

test('#60 incomplete, nonfinite and equal heights cannot be saved; decimals are valid', () => {
  for (const bounds of [
    { minY: Number.NaN, maxY: 68 },
    { minY: 64, maxY: Infinity },
    { minY: 68, maxY: 68 },
    { minY: 128, maxY: 68 },
  ])
    assert.ok(getPoiVolumeHeightError([bounds]));
  assert.equal(getPoiVolumeHeightError([{ minY: -3.5, maxY: 0.25 }]), undefined);
});

test('editing one multi-volume height preserves the other component and its footprint', () => {
  for (const geometry of [regions[1]!, regions[3]!]) {
    const original = buildMapVolumeFromGeometry(geometry, 64, 84, [
      { minY: 64, maxY: 68 },
      { minY: 64, maxY: 84 },
    ])!;
    assert.ok(
      original.type === 'MultiExtrudedRectangle' || original.type === 'MultiExtrudedPolygon',
    );
    const heights = getPerShapeVolumeBounds(original, 2, 64);
    heights[0]!.minY = 65;
    const next = buildMapVolumeFromGeometry(geometry, 65, 68, heights)!;
    assert.ok(next.type === 'MultiExtrudedRectangle' || next.type === 'MultiExtrudedPolygon');
    assert.deepEqual(next.volumes[1], original.volumes[1]);
    assert.deepEqual(
      next.volumes.map((v) => v.maxY - v.minY),
      [3, 20],
    );
  }
});

for (const [name, schema] of schemas) {
  test(`#62 ${name}: all matching region/volume types are accepted`, () => {
    for (const geometry of regions) {
      const volume = buildMapVolumeFromGeometry(geometry, 64, 84)!;
      assert.equal(schema.safeParse(payload(geometry, { volume })).success, true);
    }
  });
  test(`#62 ${name}: mismatched footprints, type, count, order and absent geometry rejected`, () => {
    const volume = buildMapVolumeFromGeometry(rectangle, 64, 84)!;
    const badGeometry: MapGeometry = { type: 'Rectangle', bounds: second };
    for (const input of [
      payload(badGeometry, { volume }),
      payload({ type: 'Polygon', coordinates: [ring(first)] }, { volume }),
      payload({ type: 'Point', coordinates: [0, 0] }, { volume }),
      payload(undefined, { volume }),
    ])
      assert.equal(schema.safeParse(input).success, false);
    for (const geometry of [regions[1]!, regions[3]!]) {
      const multi = buildMapVolumeFromGeometry(geometry, 64, 84)!;
      assert.ok(multi.type === 'MultiExtrudedRectangle' || multi.type === 'MultiExtrudedPolygon');
      const reversed = { ...multi, volumes: [...multi.volumes].reverse() };
      const missing = { ...multi, volumes: multi.volumes.slice(0, 1) };
      assert.equal(
        schema.safeParse(payload(geometry, { volume: reversed as typeof multi })).success,
        false,
      );
      assert.equal(
        schema.safeParse(payload(geometry, { volume: missing as typeof multi })).success,
        false,
      );
    }
  });
}

test('#62 existing volume is synchronized to a moved footprint with heights preserved', () => {
  for (const geometry of regions) {
    const volume = buildMapVolumeFromGeometry(geometry, 64, 84, [
      { minY: 64, maxY: 68 },
      { minY: 70, maxY: 90 },
    ])!;
    const spatial = { volume, defaultY: 64, worldId: 'world', style: { fillColor: '#123456' } };
    const moved = JSON.parse(JSON.stringify(geometry).replaceAll('40', '45')) as MapGeometry;
    const next = synchronizePoiVolumeGeometry(spatial, moved)!;
    assert.deepEqual(
      getPerShapeVolumeBounds(next.volume, 2, 64),
      getPerShapeVolumeBounds(volume, 2, 64),
    );
    assert.equal(next.worldId, spatial.worldId);
    assert.deepEqual(next.style, spatial.style);
    assert.equal(poiSubmissionSchema.safeParse(payload(moved, next)).success, true);
    assert.equal(JSON.stringify(spatial.volume), JSON.stringify(volume), 'original not mutated');
  }
});

test('#62 old single-height volume expands to multi-shape region on edit/save', () => {
  const next = synchronizePoiVolumeGeometry(
    { volume: buildMapVolumeFromGeometry(rectangle, 64, 84) },
    regions[1]!,
  )!;
  assert.deepEqual(getPerShapeVolumeBounds(next.volume, 2, 64), [
    { minY: 64, maxY: 84 },
    { minY: 64, maxY: 84 },
  ]);
  assert.equal(poiSubmissionSchema.safeParse(payload(regions[1]!, next)).success, true);
});

test('#62 switching to a non-area removes volume; ordinary POIs remain accepted', () => {
  const point: MapGeometry = { type: 'Point', coordinates: [0, 0] };
  const next = synchronizePoiVolumeGeometry(
    { defaultY: 64, volume: buildMapVolumeFromGeometry(rectangle, 64, 84) },
    point,
  )!;
  assert.equal(next.volume, undefined);
  assert.equal(next.defaultY, 64);
  assert.equal(poiSubmissionSchema.safeParse(payload(point, next)).success, true);
});

test('height field derives from bounds and moves only the top Y', () => {
  assert.equal(getPoiVolumeHeight({ minY: 64, maxY: 84 }), 20);
  assert.deepEqual(withPoiVolumeHeight({ minY: 64, maxY: 68 }, 20), { minY: 64, maxY: 84 });
  assert.deepEqual(withPoiVolumeHeight({ minY: -3.5, maxY: 0.25 }, 3.75), {
    minY: -3.5,
    maxY: 0.25,
  });
});

test('uniform height keeps each shape base Y', () => {
  assert.deepEqual(
    withUniformPoiVolumeHeight(
      [
        { minY: 64, maxY: 68 },
        { minY: 70, maxY: 90 },
      ],
      10,
    ),
    [
      { minY: 64, maxY: 74 },
      { minY: 70, maxY: 80 },
    ],
  );
  assert.deepEqual(withUniformPoiVolumeHeight([], 10), []);
});

test('workspace layer path maps to the right shape index for every region type', () => {
  assert.equal(getPoiVolumeShapeIndexForLayer('Rectangle', '0:0'), 0);
  assert.equal(getPoiVolumeShapeIndexForLayer('MultiRectangle', '2:0'), 2);
  assert.equal(getPoiVolumeShapeIndexForLayer('Polygon', '0:1'), 0);
  assert.equal(getPoiVolumeShapeIndexForLayer('MultiPolygon', '1:0'), 1);
  assert.equal(getPoiVolumeShapeIndexForLayer('Point', '0:0'), null);
  assert.equal(getPoiVolumeShapeIndexForLayer('LineString', '0:0'), null);
});

test('height input rejects empty, zero, negative and inconsistent values', () => {
  const bounds = [{ minY: 64, maxY: 84 }];
  assert.ok(getPoiVolumeHeightInputError(bounds, [Number.NaN]));
  assert.ok(getPoiVolumeHeightInputError(bounds, [0]));
  assert.ok(getPoiVolumeHeightInputError(bounds, [-1]));
  assert.ok(getPoiVolumeHeightInputError(bounds, [16]));
  assert.equal(getPoiVolumeHeightInputError(bounds, [20]), undefined);
  assert.equal(getPoiVolumeHeightInputError([{ minY: -3.5, maxY: 0.25 }], [3.75]), undefined);
});

test('workbench prefill reads the same per-shape heights as the 3D map', () => {
  // 显式体块逐形状取 maxY - minY，后台输入应与地图完全一致。
  const multiVolume = buildMapVolumeFromGeometry(regions[1]!, 64, 84, [
    { minY: 64, maxY: 68 },
    { minY: 70, maxY: 90 },
  ])!;
  assert.deepEqual(getMap3DShapeHeights(regions[1]!, { volume: multiVolume }, 'commerce'), [4, 20]);
  const shapes = buildMap3DShapes(
    [
      {
        id: 'multi',
        label: 'multi',
        categoryId: 'commerce',
        geometry: regions[1]!,
        spatial: { volume: multiVolume },
      },
    ],
    { courtyardAreaIds: new Set(), areaColorByCategory: new Map() },
  );
  assert.deepEqual(
    shapes.map((shape) => shape.height),
    getMap3DShapeHeights(regions[1]!, { volume: multiVolume }, 'commerce'),
  );

  // 没有显式体块时按类目 + 占地估算，并套用 3D 视图的 10 格下限。
  const footprint = getRingFootprintMetrics(ring(first));
  assert.deepEqual(getMap3DShapeHeights(regions[0]!, undefined, 'facility'), [
    Math.max(
      MAP_3D_MIN_BUILDING_HEIGHT,
      getDefaultBuildingHeightBlocks('facility', footprint.area, footprint.aspect),
    ),
  ]);
  // 场地类目默认保持平面（院落）；显式楼栋才走通用楼栋曲线。
  assert.equal(getMap3DShapeHeights(regions[0]!, undefined, 'metro-station')[0], 10);
  assert.ok(getMap3DShapeHeights(regions[0]!, { areaKind: 'building' }, 'metro-station')[0]! > 10);
  // 院落恒为 0，点和线没有体块高度。
  assert.deepEqual(
    getMap3DShapeHeights(regions[1]!, undefined, 'commerce', { isCourtyard: true }),
    [0, 0],
  );
  assert.deepEqual(
    getMap3DShapeHeights({ type: 'Point', coordinates: [0, 0] }, undefined, 'commerce'),
    [],
  );
});
