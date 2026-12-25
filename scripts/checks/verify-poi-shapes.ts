import {
  createPoiGeometryDraft,
  remapPoiDraftVolume,
} from '../../apps/web/components/admin-poi-panel';
import {
  getFocusedPoiAccessPaths,
  getPoiAccessPathError,
} from '../../apps/web/lib/poi-access-path';
import { getTransitStationMarkerCoordinate } from '../../apps/web/lib/map-transit-line-coordinates';
import { resolvePoiIconFileName } from '../../apps/web/lib/map-marker-presentation';
import { buildMap3DShapes } from '../../apps/web/lib/map-3d';
import { isMapNetworkLineGeometryMarker } from '../../apps/web/lib/map-road-geometry';
import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  MapGeometry,
  MapMarkerSpatialMetadata,
  PoiCategory,
} from '../../packages/contracts/src';
import {
  mapGeometrySchema,
  poiCategoryProfileUpdateSchema,
  poiSubmissionAdminUpdateSchema,
} from '../../packages/schemas/src/map';
import {
  getPoiLineShapeClosedCoordinates,
  getPoiLineShapes,
  isPoiLineShapeLoop,
} from '../../apps/web/lib/map-poi-geometry-shapes';
import {
  createPoiSemanticColorOverrides,
  hasExplicitPoiIconColor,
  resolvePoiLinearStrokeColor,
  resolvePoiSemanticColor,
} from '../../apps/web/lib/map-poi-semantic-colors';
import {
  expandPointFamilyMarkers,
  getPointMarkerSourceId,
  isPointFamilyMarker,
  type MapMarker,
} from '../../apps/web/lib/map-point-markers';
import {
  upgradePoiGeometryAndSpatial,
  upgradePoiGeometryToMultiShapes,
} from '../../apps/web/lib/poi-geometry-format';

const first = { minX: 0, minZ: 0, maxX: 10, maxZ: 10 };

const multipleLines: MapGeometry = {
  type: 'MultiLineString',
  coordinates: [
    [
      [0, 0],
      [10, 0],
      [20, 0],
    ],
    [
      [0, 30],
      [10, 35],
      [20, 30],
    ],
  ],
  shapeMeta: [{ direction: 'forward' }, { isLoop: true }],
};

test('schema accepts MultiLineString with per-shape metadata and validates alignment', () => {
  assert.equal(mapGeometrySchema.safeParse(multipleLines).success, true);
  assert.equal(
    mapGeometrySchema.safeParse({
      ...multipleLines,
      shapeMeta: [{ direction: 'forward' }],
    }).success,
    false,
  );
  assert.equal(
    mapGeometrySchema.safeParse({
      ...multipleLines,
      shapeMeta: [{}, { isLoop: true }],
      coordinates: [
        [
          [0, 0],
          [1, 0],
        ],
        [
          [0, 2],
          [1, 2],
        ],
      ],
    }).success,
    false,
  );
});

test('line shapes inherit POI direction and preserve per-shape metadata', () => {
  const spatial: MapMarkerSpatialMetadata = {
    direction: 'reverse',
    coordinateY: [64, 65, 66, 70, 71, 72],
  };
  const shapes = getPoiLineShapes(
    {
      type: 'MultiLineString',
      coordinates: multipleLines.type === 'MultiLineString' ? multipleLines.coordinates : [],
      shapeMeta: [{}, { isLoop: true }],
    },
    spatial,
  );
  assert.equal(shapes.length, 2);
  assert.equal(shapes[0]?.direction, 'reverse');
  assert.equal(shapes[0]?.isLoop, false);
  assert.deepEqual(shapes[0]?.coordinateYs, [64, 65, 66]);
  assert.equal(shapes[1]?.isLoop, true);
  assert.deepEqual(shapes[1]?.coordinateYs, [70, 71, 72]);
  assert.equal(shapes[1]?.roadRole, 'main');
});

test('legacy first-last coordinate lines are treated as closed without duplicating the closing point', () => {
  const legacy = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 0],
  ] as Array<[number, number]>;
  assert.equal(isPoiLineShapeLoop(legacy), true);
  assert.deepEqual(getPoiLineShapeClosedCoordinates(legacy), legacy);
  const newLoop = [
    [0, 0],
    [10, 0],
    [10, 10],
  ] as Array<[number, number]>;
  assert.deepEqual(getPoiLineShapeClosedCoordinates(newLoop, { isLoop: true }), [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 0],
  ]);
});

function buildCategories(): PoiCategory[] {
  return [
    {
      id: 'dining',
      name: '餐饮',
      acceptsPublicSubmissions: true,
      sortOrder: 0,
      color: '#111111',
      iconMapping: {
        categoryId: 'dining',
        defaultIconFileName: 'cafe.png',
        iconFileNames: ['cafe.png', 'western-restaurant.png'],
        iconColors: {
          'cafe.png': '#E8580A',
          'western-restaurant.png': '#123456',
        },
      },
    },
    {
      id: 'road',
      name: '道路',
      acceptsPublicSubmissions: true,
      sortOrder: 1,
      color: '#777777',
      iconMapping: {
        categoryId: 'road',
        defaultIconFileName: 'road.png',
        iconFileNames: ['road.png'],
      },
    },
  ];
}

test('semantic colors resolve selected icon, default icon, category, and built-in fallbacks', () => {
  const overrides = createPoiSemanticColorOverrides(buildCategories());
  assert.equal(resolvePoiSemanticColor('dining', overrides, 'cafe.png'), '#E8580A');
  assert.equal(resolvePoiSemanticColor('dining', overrides, 'western-restaurant.png'), '#123456');
  assert.equal(resolvePoiSemanticColor('dining', overrides, 'custom.png'), '#111111');
  assert.equal(resolvePoiSemanticColor('dining', overrides), '#E8580A');
  assert.equal(resolvePoiSemanticColor('coach-station', overrides), '#DB1C1C');
  assert.equal(hasExplicitPoiIconColor('dining', 'cafe.png', overrides), true);
  assert.equal(hasExplicitPoiIconColor('dining', 'custom.png', overrides), false);
});

test('road stroke color prioritizes accentColor and explicit icon color before roadKind fallback', () => {
  const overrides = createPoiSemanticColorOverrides(buildCategories());
  const road = {
    categoryId: 'road',
    iconFileName: 'road.png',
    label: '环城高速',
    spatial: { networkKind: 'road' as const },
  };
  assert.equal(resolvePoiLinearStrokeColor(road, overrides), '#c2552d');
  assert.equal(
    resolvePoiLinearStrokeColor({ ...road, accentColor: '#ABCDEF' }, overrides),
    '#ABCDEF',
  );
  const categories = buildCategories();
  const mapping = categories[1]!.iconMapping;
  mapping.defaultIconFileName = 'visible.png';
  mapping.iconFileNames.push('visible.png');
  mapping.iconColors = { 'visible.png': '#00AA00', 'road.png': '#FF0000' };
  const coloredOverrides = createPoiSemanticColorOverrides(categories);
  assert.equal(resolvePoiLinearStrokeColor(road, coloredOverrides), '#00AA00');
});

test('new POI saves upgrade single geometry types to Multi* and synchronize volumes', () => {
  assert.deepEqual(upgradePoiGeometryToMultiShapes({ type: 'Point', coordinates: [1, 2] }), {
    type: 'MultiPoint',
    coordinates: [[1, 2]],
  });
  const upgradedLine = upgradePoiGeometryToMultiShapes({
    type: 'LineString',
    coordinates: [[0, 0], [1, 1]],
    shapeMeta: { direction: 'forward', id: 'roadshape-stable-1', speedLimitKmh: 40 },
  });
  assert.equal(upgradedLine.type, 'MultiLineString');
  if (upgradedLine.type !== 'MultiLineString') return;
  assert.deepEqual(upgradedLine.coordinates, [[[0, 0], [1, 1]]]);
  assert.equal(upgradedLine.shapeMeta?.[0]?.direction, 'forward');
  assert.equal(upgradedLine.shapeMeta?.[0]?.id, 'roadshape-stable-1');
  assert.equal(upgradedLine.shapeMeta?.[0]?.speedLimitKmh, 40);
  assert.deepEqual(upgradePoiGeometryToMultiShapes({ type: 'Rectangle', bounds: first }), {
    type: 'MultiRectangle',
    rectangles: [first],
  });

  const rectangle = { type: 'Rectangle' as const, bounds: first };
  const upgraded = upgradePoiGeometryAndSpatial(rectangle, {
    volume: { type: 'ExtrudedRectangle', bounds: first, minY: 64, maxY: 72 },
  });
  assert.equal(upgraded.geometry.type, 'MultiRectangle');
  assert.deepEqual(upgraded.spatial?.volume, {
    type: 'MultiExtrudedRectangle',
    volumes: [{ bounds: first, minY: 64, maxY: 72 }],
  });
});

test('point families expand one icon per point while road MultiPoint stays linear', () => {
  const point = {
    id: 'poi-point',
    label: '点',
    categoryId: 'dining',
    geometry: { type: 'Point', coordinates: [0, 0] },
  } as unknown as MapMarker;
  const multiPoint = {
    id: 'poi-group',
    label: '多点',
    categoryId: 'dining',
    geometry: {
      type: 'MultiPoint',
      coordinates: [
        [0, 0],
        [10, 10],
      ],
    },
  } as unknown as MapMarker;
  const roadMultiPoint = {
    id: 'road-group',
    label: '道路',
    categoryId: 'road',
    geometry: {
      type: 'MultiPoint',
      coordinates: [
        [0, 0],
        [10, 10],
      ],
    },
  } as unknown as MapMarker;

  assert.equal(isPointFamilyMarker(multiPoint), true);
  assert.equal(isPointFamilyMarker(roadMultiPoint), false);
  const expanded = expandPointFamilyMarkers([point, multiPoint, roadMultiPoint]);
  assert.deepEqual(
    expanded.map((marker) => [marker.id, marker.geometry.type]),
    [
      ['poi-point', 'Point'],
      ['poi-group#0', 'Point'],
      ['poi-group#1', 'Point'],
    ],
  );
  assert.deepEqual(
    expanded.map((marker) => getPointMarkerSourceId(marker)),
    ['poi-point', 'poi-group', 'poi-group'],
  );
});

test('accessPathMarkerId is only accepted for metro entrances', () => {
  const base = {
    title: '1 号口',
    categoryId: 'metro-entrance',
    imageUrls: [],
    boundRegionMarkerIds: [],
    accessPathMarkerId: 'poi-path-1',
  };
  assert.equal(poiSubmissionAdminUpdateSchema.safeParse(base).success, true);
  assert.equal(
    poiSubmissionAdminUpdateSchema.safeParse({ ...base, categoryId: 'dining' }).success,
    false,
  );
  assert.equal(
    poiSubmissionAdminUpdateSchema.safeParse({
      ...base,
      accessPathMarkerId: '',
      categoryId: 'dining',
    }).success,
    true,
  );
});

test('category icon color schema rejects colors for icons outside the category list', () => {
  const [category] = buildCategories();
  const parsed = poiCategoryProfileUpdateSchema.safeParse({
    categories: [
      {
        ...category,
        iconMapping: { ...category!.iconMapping, iconColors: { 'other.png': '#000000' } },
      },
    ],
  });
  assert.equal(parsed.success, false);
});

const entrance: MapMarker = {
  id: 'exit',
  label: 'A',
  categoryId: 'metro-entrance',
  geometry: { type: 'MultiPoint', coordinates: [[0, 0]] },
  parentMarkerId: 'station',
  accessPathMarkerId: 'path',
};
const station: MapMarker = {
  id: 'station',
  label: 'S',
  categoryId: 'metro-station',
  geometry: {
    type: 'MultiRectangle',
    rectangles: [
      { minX: 10, minZ: 0, maxX: 20, maxZ: 10 },
      { minX: 13, minZ: 3, maxX: 17, maxZ: 7 },
    ],
    shapeRoles: ['add', 'subtract'],
  },
};
const path: MapMarker = {
  id: 'path',
  label: '通道',
  geometry: {
    type: 'MultiLineString',
    coordinates: [
      [
        [1, 0],
        [10, 5],
      ],
    ],
  },
};
test('an access path is visible at its entrance and station, including a boundary endpoint', () => {
  const all = [entrance, path, station];
  assert.equal(getPoiAccessPathError(entrance, all), undefined);
  assert.deepEqual(getFocusedPoiAccessPaths(all, 'station'), [path]);
  assert.deepEqual(getFocusedPoiAccessPaths(all, 'exit'), [path]);
  assert.deepEqual(getFocusedPoiAccessPaths(all, 'other'), []);
  assert.deepEqual(getFocusedPoiAccessPaths([entrance, station], 'exit'), []);
  assert.equal(
    getPoiAccessPathError(
      { ...entrance, parentMarkerId: undefined, boundRegionMarkerIds: ['station'] },
      all,
    ),
    undefined,
  );
});
test('broken, reversed, closed, multi-line and out-of-region paths cannot bind', () => {
  const invalid: MapGeometry[] = [
    {
      type: 'LineString',
      coordinates: [
        [10, 5],
        [0, 0],
      ],
    },
    {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [15, 5],
      ],
    },
    {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [25, 0],
      ],
    },
    {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [10, 0],
        [10, 5],
      ],
      shapeMeta: { isLoop: true },
    },
    {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [10, 5],
        ],
        [
          [0, 0],
          [11, 5],
        ],
      ],
    },
    entrance.geometry,
  ];
  for (const geometry of invalid)
    assert.ok(getPoiAccessPathError(entrance, [station, { ...path, geometry }]));
  assert.ok(getPoiAccessPathError(entrance, [station]));
  assert.ok(getPoiAccessPathError(entrance, [path]));
  assert.ok(
    getPoiAccessPathError({ ...entrance, categoryId: 'ordinary-entrance' }, [station, path]),
  );
  assert.equal(
    getPoiAccessPathError({ ...entrance, accessPathMarkerId: undefined }, []),
    undefined,
  );
});
test('a point upgraded to MultiPoint remains a station but old transit geometry does not', () => {
  const point = {
    ...station,
    geometry: upgradePoiGeometryToMultiShapes({ type: 'Point', coordinates: [31, 42] }),
  };
  assert.equal(mapGeometrySchema.safeParse(point.geometry).success, true);
  assert.deepEqual(getTransitStationMarkerCoordinate(point), [31, 42]);
  assert.equal(
    getTransitStationMarkerCoordinate({ ...point, categoryId: 'transit-line' }),
    undefined,
  );
});
test('transparent placeholders defer to visible defaults and unselected buildings use their configured icon color', () => {
  assert.equal(resolvePoiIconFileName('road.png', 'other.png'), 'other.png');
  assert.equal(resolvePoiIconFileName('roadpoint.png', 'road.png'), undefined);
  const building = {
    id: 'building',
    label: 'B',
    categoryId: 'dining',
    iconFileName: 'western-restaurant.png',
    geometry: { type: 'Rectangle' as const, bounds: first },
  };
  const options = {
    areaColorByCategory: createPoiSemanticColorOverrides(buildCategories()),
    courtyardAreaIds: new Set<string>(),
    focusedMarkerId: null,
  };
  assert.equal(buildMap3DShapes([building], options)[0]?.flatColor, '#123456');
  assert.equal(
    buildMap3DShapes([{ ...building, spatial: { style: { fillColor: '#654321' } } }], {
      ...options,
      focusedMarkerId: building.id,
    })[0]?.flatColor,
    '#654321',
  );
});

test('saving implicit loops strips repeated endpoints, keeps roles and preserves following Y values', () => {
  const input: MapGeometry = {
    type: 'MultiLineString',
    coordinates: [
      [
        [0, 0],
        [5, 0],
        [5, 5],
        [0, 0],
      ],
      [
        [9, 8],
        [10, 8],
      ],
    ],
    shapeMeta: [{ roadRole: 'ramp', direction: 'reverse' }, { direction: 'forward' }],
  };
  const saved = upgradePoiGeometryAndSpatial(input, { coordinateY: [10, 20, 30, 10, 40, 50] });
  assert.equal(saved.geometry?.type, 'MultiLineString');
  if (saved.geometry?.type !== 'MultiLineString') return;
  assert.deepEqual(saved.geometry.coordinates, [
    [[0, 0], [5, 0], [5, 5]],
    [[9, 8], [10, 8]],
  ]);
  assert.equal(saved.geometry.shapeMeta?.[0]?.roadRole, 'ramp');
  assert.equal(saved.geometry.shapeMeta?.[0]?.direction, 'reverse');
  assert.equal(saved.geometry.shapeMeta?.[0]?.isLoop, true);
  assert.equal(saved.geometry.shapeMeta?.[1]?.direction, 'forward');
  assert.ok(saved.geometry.shapeMeta?.every((meta) => Boolean(meta.id)));
  assert.deepEqual(saved.spatial?.coordinateY, [10, 20, 30, 40, 50]);
  assert.deepEqual(upgradePoiGeometryAndSpatial(saved.geometry, saved.spatial), saved);
  assert.equal(
    mapGeometrySchema.safeParse({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [5, 0],
        [0, 0],
      ],
    }).success,
    false,
  );
});

test('rectangle deletion, reordering and duplication keep both height bounds with their owners', () => {
  const second = { minX: 20, minZ: 0, maxX: 32, maxZ: 12 };
  const previous = createPoiGeometryDraft({ type: 'MultiRectangle', rectangles: [first, second] });
  assert.ok(previous.type === 'MultiRectangle');
  const [a, b] = previous.rectangles;
  const spatial: MapMarkerSpatialMetadata = {
    volume: {
      type: 'MultiExtrudedRectangle',
      volumes: [
        { bounds: first, minY: 3, maxY: 12 },
        { bounds: second, minY: 10, maxY: 80 },
      ],
    },
  };
  const edit = (rectangles: typeof previous.rectangles) => {
    const volume = remapPoiDraftVolume(
      previous,
      { ...previous, rectangles, shapeRoles: rectangles.map(() => 'add') },
      spatial,
    )?.volume;
    assert.ok(volume?.type === 'MultiExtrudedRectangle');
    return volume.volumes.map(({ bounds, minY, maxY }) => [bounds.minX, minY, maxY]);
  };
  assert.deepEqual(edit([b!]), [[20, 10, 80]]);
  assert.deepEqual(edit([b!, a!]), [
    [20, 10, 80],
    [0, 3, 12],
  ]);
  assert.deepEqual(edit([a!, { ...a!, minX: '1' }, b!]), [
    [0, 3, 12],
    [1, 3, 12],
    [20, 10, 80],
  ]);
  assert.deepEqual(edit([a!, b!, { ...b!, minX: '21' }]), [
    [0, 3, 12],
    [20, 10, 80],
    [21, 10, 80],
  ]);
});
test('deleting a polygon preserves the remaining footprint and height', () => {
  const polygons: [number, number][][][] = [
    [
      [
        [0, 0],
        [8, 0],
        [0, 8],
        [0, 0],
      ],
    ],
    [
      [
        [20, 0],
        [28, 0],
        [20, 8],
        [20, 0],
      ],
    ],
  ];
  const previous = createPoiGeometryDraft({ type: 'MultiPolygon', coordinates: polygons });
  assert.ok(previous.type === 'MultiPolygon');
  const volume = remapPoiDraftVolume(
    previous,
    { ...previous, polygons: previous.polygons.slice(1), shapeRoles: ['add'] },
    {
      volume: {
        type: 'MultiExtrudedPolygon',
        volumes: polygons.map((coordinates, i) => ({
          coordinates,
          minY: 10 * i,
          maxY: 20 + 30 * i,
        })),
      },
    },
  )?.volume;
  assert.deepEqual(volume, {
    type: 'MultiExtrudedPolygon',
    volumes: [{ coordinates: polygons[1], minY: 10, maxY: 50 }],
  });
});

test('network line rendering includes pedestrian sublines and preserves road-only semantics', () => {
  const pedestrian: MapMarker = {
    id: 'pedestrian-multi',
    label: '步行通道',
    categoryId: 'pedestrian-path',
    geometry: multipleLines,
    spatial: { networkKind: 'pedestrian' },
  };
  assert.equal(isMapNetworkLineGeometryMarker(pedestrian), true);
  assert.equal(isMapNetworkLineGeometryMarker({ ...pedestrian, spatial: undefined }), false);
  assert.equal(
    isMapNetworkLineGeometryMarker({
      ...pedestrian,
      geometry: { type: 'Point', coordinates: [0, 0] },
    }),
    false,
  );
  assert.equal(
    isMapNetworkLineGeometryMarker({
      ...pedestrian,
      categoryId: 'road',
      spatial: undefined,
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [0, 0],
          [20, 0],
        ],
      },
    }),
    true,
  );
});
