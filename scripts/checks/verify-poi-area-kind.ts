/**
 * 区域 POI 显式院落/楼栋（spatial.areaKind）的离线校验：
 * schema 约束、显式优先于启发式、楼栋默认高度与几何切换清理。
 *
 * 运行：pnpm poi:area-kind:check
 */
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
import { buildCourtyardAreaIndex } from '../../apps/web/lib/map-area-poi-kind';
import { getDefaultBuildingHeightBlocks } from '../../apps/web/lib/map-extrusion';
import {
  buildMapVolumeFromGeometry,
  synchronizePoiVolumeGeometry,
} from '../../apps/web/lib/poi-volume';

const first = { minX: 0, minZ: 0, maxX: 40, maxZ: 30 };
const second = { minX: 50, minZ: 0, maxX: 80, maxZ: 30 };
const ring = ({ minX, minZ, maxX, maxZ }: typeof first): Array<[number, number]> => [
  [minX, minZ],
  [maxX, minZ],
  [maxX, maxZ],
  [minX, maxZ],
  [minX, minZ],
];
const rectangle: MapGeometry = { type: 'Rectangle', bounds: first };
const regions: MapGeometry[] = [
  rectangle,
  { type: 'MultiRectangle', rectangles: [first, second] },
  { type: 'Polygon', coordinates: [ring(first)] },
  { type: 'MultiPolygon', coordinates: [[ring(first)], [ring(second)]] },
];
const point: MapGeometry = { type: 'Point', coordinates: [0, 0] };
const line: MapGeometry = {
  type: 'LineString',
  coordinates: [
    [0, 0],
    [10, 10],
  ],
};

function payload(geometry: MapGeometry | undefined, spatial?: MapMarkerSpatialMetadata) {
  return {
    title: 'Area kind review',
    label: 'Area kind review',
    categoryId: 'park',
    visibility: 'private',
    geometry,
    spatial,
  };
}

const schemas = [
  ['public', poiSubmissionSchema],
  ['admin create', poiSubmissionAdminCreateSchema],
  ['admin update', poiSubmissionAdminUpdateSchema],
  ['legacy update', legacyMapMarkerAdminUpdateSchema],
] as const;

for (const [name, schema] of schemas) {
  test(`${name}: areaKind is accepted for every region geometry`, () => {
    for (const geometry of regions) {
      for (const areaKind of ['courtyard', 'building'] as const) {
        assert.equal(
          schema.safeParse(payload(geometry, { areaKind })).success,
          true,
          `${name} / ${geometry.type} / ${areaKind}`,
        );
      }
    }
  });

  test(`${name}: areaKind is rejected for point and line geometries`, () => {
    for (const geometry of [point, line]) {
      assert.equal(schema.safeParse(payload(geometry, { areaKind: 'building' })).success, false);
    }
  });

  test(`${name}: courtyard cannot carry an explicit volume`, () => {
    const volume = buildMapVolumeFromGeometry(rectangle, 64, 84)!;
    assert.equal(
      schema.safeParse(payload(rectangle, { areaKind: 'courtyard', volume })).success,
      false,
    );
    assert.equal(
      schema.safeParse(payload(rectangle, { areaKind: 'building', volume })).success,
      true,
    );
  });
}

test('areaKind is persisted by the spatial schema', () => {
  const parsed = mapMarkerSpatialMetadataSchema.parse({
    areaKind: 'courtyard',
    style: { fillColor: '#123456' },
  });
  assert.equal(parsed.areaKind, 'courtyard');
});

test('explicit areaKind overrides the category / children / volume heuristic', () => {
  const children = [
    {
      id: 'child-1',
      geometry: { type: 'Rectangle', bounds: { minX: 10, minZ: 10, maxX: 12, maxZ: 12 } },
    },
    {
      id: 'child-2',
      geometry: { type: 'Rectangle', bounds: { minX: 20, minZ: 10, maxX: 22, maxZ: 12 } },
    },
  ] as const;
  const parent = { id: 'parent', categoryId: 'commerce', geometry: rectangle };
  const volume = buildMapVolumeFromGeometry(rectangle, 64, 84)!;

  // 自动：场地类目 → 院落；普通类目 + 2 个嵌套区域 → 院落。
  assert.equal(buildCourtyardAreaIndex([{ ...parent, categoryId: 'park' }]).has('parent'), true);
  assert.equal(
    buildCourtyardAreaIndex([parent, ...children]).has('parent'),
    true,
    '嵌套 ≥2 个区域应判院落',
  );
  assert.equal(buildCourtyardAreaIndex([parent]).has('parent'), false);

  // 显式 building：场地类目 + 嵌套区域 + volume 都不再判院落。
  for (const marker of [
    { ...parent, categoryId: 'park', spatial: { areaKind: 'building' as const } },
    { ...parent, spatial: { areaKind: 'building' as const } },
    { ...parent, categoryId: 'park', spatial: { areaKind: 'building' as const, volume } },
  ]) {
    assert.equal(
      buildCourtyardAreaIndex([marker, ...children]).has('parent'),
      false,
      '显式楼栋必须覆盖启发式',
    );
  }

  // 显式 courtyard：普通类目、带 volume 的旧数据也按院落。
  for (const spatial of [
    { areaKind: 'courtyard' as const },
    { areaKind: 'courtyard' as const, volume },
  ]) {
    assert.equal(
      buildCourtyardAreaIndex([{ ...parent, spatial }]).has('parent'),
      true,
      '显式院落必须覆盖启发式',
    );
  }

  // 自动 + volume 仍是楼栋（兼容现有数据）。
  assert.equal(buildCourtyardAreaIndex([{ ...parent, spatial: { volume } }]).has('parent'), false);
});

test('explicit building forces a non-zero default height for site categories', () => {
  assert.equal(getDefaultBuildingHeightBlocks('park', 4000, 1), 0);
  assert.ok(getDefaultBuildingHeightBlocks('park', 4000, 1, { forceBuilding: true }) > 0);
  assert.ok(getDefaultBuildingHeightBlocks('park', 4000, 1, { forceBuilding: false }) === 0);
});

test('switching to a point/line clears both areaKind and volume', () => {
  const volume = buildMapVolumeFromGeometry(rectangle, 64, 84)!;
  for (const geometry of [point, line]) {
    const next = synchronizePoiVolumeGeometry(
      { areaKind: 'building', volume, defaultY: 64 },
      geometry,
    )!;
    assert.equal(next.areaKind, undefined);
    assert.equal(next.volume, undefined);
    assert.equal(next.defaultY, 64);
  }
  const areaNext = synchronizePoiVolumeGeometry({ areaKind: 'building' }, rectangle)!;
  assert.equal(areaNext.areaKind, 'building');
});
