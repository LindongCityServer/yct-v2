import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { MapGeometry, MapMarkerSnapshot } from '../../packages/contracts/src';
import {
  collectLegacyRoadEndpointGroups,
  getLegacyRoadEndpointCoordinate,
  getLegacyRoadEndpointGroupId,
  groupRoadEndpointMarkers,
  projectMapMarkerSnapshotForV1,
  type V1CompatibleMapMarkerSnapshot,
} from '../../apps/web/lib/map-marker-compatibility';
import {
  applyLegacyMapMarkerOverrideRecords,
  type LegacyMapMarkerOverride,
} from '../../apps/web/lib/legacy-map-marker-override-store';
import { upgradePoiGeometryToMultiShapes } from '../../apps/web/lib/poi-geometry-format';

type Marker = MapMarkerSnapshot['markers'][number];

function sourceMarker(overrides: Partial<Marker> = {}): Marker {
  return {
    id: 'unmined-marker-0-0-0',
    label: '兼容路',
    categoryId: 'road',
    geometry: { type: 'Point', coordinates: [0, 0] },
    ...overrides,
  };
}

function snapshot(markers: Marker[]): MapMarkerSnapshot {
  return { fetchedAt: '2026-12-25T05:00:00.000Z', markers };
}

function applyMarkerPipeline(
  input: MapMarkerSnapshot,
  overrides: LegacyMapMarkerOverride[],
): MapMarkerSnapshot {
  const points = applyLegacyMapMarkerOverrideRecords(input, overrides, {
    hideRoadPointGroupSources: false,
  });
  return applyLegacyMapMarkerOverrideRecords(groupRoadEndpointMarkers(points), overrides, {
    hideRoadPointGroupSources: true,
  });
}

test('only edited legacy unmined singleton MultiPoint joins Point endpoint sources', () => {
  const edited = sourceMarker({ geometry: { type: 'MultiPoint', coordinates: [[2, 3]] } });
  assert.deepEqual(getLegacyRoadEndpointCoordinate(edited), [2, 3]);
  assert.deepEqual(getLegacyRoadEndpointCoordinate(sourceMarker()), [0, 0]);
  for (const marker of [
    sourceMarker({ id: 'poi-local-road', geometry: edited.geometry }),
    sourceMarker({ id: 'road-endpoints-group', geometry: edited.geometry }),
    sourceMarker({
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [0, 0],
          [10, 0],
        ],
      },
    }),
    sourceMarker({ geometry: { type: 'MultiPoint', coordinates: [] } }),
    sourceMarker({ categoryId: 'dining', geometry: edited.geometry }),
    sourceMarker({
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [10, 0],
        ],
      },
    }),
  ]) {
    assert.equal(getLegacyRoadEndpointCoordinate(marker), undefined, marker.id);
  }
});

test('legacy road category and icon matching share endpoint grouping rules', () => {
  for (const category of ['road', 'roadpoint', 'highway-s1', 'toll-gate']) {
    const geometry: MapGeometry = { type: 'MultiPoint', coordinates: [[1, 2]] };
    assert.deepEqual(
      getLegacyRoadEndpointCoordinate(sourceMarker({ categoryId: category, geometry })),
      [1, 2],
    );
    assert.deepEqual(
      getLegacyRoadEndpointCoordinate(
        sourceMarker({
          categoryId: 'map-marker',
          iconFileName: `icons\\${category.toUpperCase()}.PNG`,
          geometry,
        }),
      ),
      [1, 2],
    );
  }
});

test('actual aggregation survives Point editor upgrade and keeps ID, details, and coordinate Y', () => {
  const original = snapshot([
    sourceMarker({
      id: 'unmined-marker-0-20-0',
      label: ' 兼 容｜路 ',
      geometry: { type: 'Point', coordinates: [20, 0] },
      spatial: { defaultY: 66 },
      description: '道路详情',
      imageUrls: ['a.png', 'b.png'],
      openingHours: '全天',
      facilities: [{ symbolIcon: 'wc', description: '卫生间' }],
    }),
    sourceMarker({
      id: 'unmined-marker-1-0-0',
      geometry: { type: 'Point', coordinates: [0, 0] },
      spatial: { coordinateY: [64] },
      imageUrl: 'b.png',
      address: '地址',
    }),
    sourceMarker({
      id: 'unmined-marker-2-10-0',
      geometry: { type: 'Point', coordinates: [10, 0] },
      spatial: { coordinateY: [65] },
      imageUrl: 'c.png',
    }),
  ]);
  const originalJson = JSON.stringify(original);
  const originalGroup = groupRoadEndpointMarkers(original).markers.at(-1)!;
  const edited = applyMarkerPipeline(original, [
    {
      markerId: original.markers[1]!.id,
      status: 'active',
      patch: {
        label: '兼容路',
        geometry: upgradePoiGeometryToMultiShapes(original.markers[1]!.geometry),
        spatial: original.markers[1]!.spatial,
      },
    },
  ]);
  const group = edited.markers.find((marker) => marker.id === originalGroup.id)!;
  assert.deepEqual(group, originalGroup);
  assert.equal(group.id, getLegacyRoadEndpointGroupId('兼容路'));
  assert.deepEqual(group.geometry, {
    type: 'MultiPoint',
    coordinates: [
      [0, 0],
      [10, 0],
      [20, 0],
    ],
  });
  assert.deepEqual(group.spatial?.coordinateY, [64, 65, 66]);
  assert.equal(group.description, '道路详情');
  assert.equal(group.address, '地址');
  assert.equal(group.openingHours, '全天');
  assert.deepEqual(group.imageUrls, ['a.png', 'b.png', 'c.png']);
  assert.deepEqual(group.facilities, [{ symbolIcon: 'wc', description: '卫生间' }]);
  assert.equal(JSON.stringify(original), originalJson);
});

test('two edited unmined singleton endpoints produce the same existing road group', () => {
  const input = snapshot([
    sourceMarker({ geometry: { type: 'MultiPoint', coordinates: [[0, 0]] } }),
    sourceMarker({
      id: 'unmined-marker-1-10-0',
      geometry: { type: 'MultiPoint', coordinates: [[10, 0]] },
    }),
  ]);
  const grouped = groupRoadEndpointMarkers(input);
  assert.equal(grouped.markers.length, 3);
  assert.deepEqual(grouped.markers[2]?.geometry, {
    type: 'MultiPoint',
    coordinates: [
      [0, 0],
      [10, 0],
    ],
  });
  assert.deepEqual(groupRoadEndpointMarkers(grouped), grouped);
});

test('true road MultiPoint and local singleton never contribute coordinates to endpoint groups', () => {
  const trueRoad = sourceMarker({
    id: 'unmined-marker-9-30-0',
    geometry: {
      type: 'MultiPoint',
      coordinates: [
        [30, 0],
        [40, 0],
      ],
    },
  });
  const localSingleton = sourceMarker({
    id: 'poi-new-road',
    geometry: { type: 'MultiPoint', coordinates: [[50, 0]] },
  });
  const input = snapshot([
    sourceMarker(),
    sourceMarker({
      id: 'unmined-marker-1-10-0',
      geometry: { type: 'MultiPoint', coordinates: [[10, 0]] },
    }),
    trueRoad,
    localSingleton,
  ]);
  assert.equal(collectLegacyRoadEndpointGroups(input.markers).get('兼容路')?.length, 2);
  const result = groupRoadEndpointMarkers(input);
  assert.deepEqual(result.markers.at(-1)?.geometry, {
    type: 'MultiPoint',
    coordinates: [
      [0, 0],
      [10, 0],
    ],
  });
  assert.strictEqual(
    result.markers.find((marker) => marker.id === trueRoad.id),
    trueRoad,
  );
  assert.strictEqual(
    result.markers.find((marker) => marker.id === localSingleton.id),
    localSingleton,
  );
});

test('duplicate or lone coordinates never create an invalid synthetic road', () => {
  for (const markers of [
    [sourceMarker()],
    [
      sourceMarker(),
      sourceMarker({
        id: 'unmined-marker-1-0-0',
        geometry: { type: 'MultiPoint', coordinates: [[0, 0]] },
      }),
    ],
  ]) {
    assert.deepEqual(groupRoadEndpointMarkers(snapshot(markers)).markers, markers);
  }
});

test('actual two-pass group override hides edited and original sources while keeping true roads', () => {
  const groupId = getLegacyRoadEndpointGroupId('兼容路');
  const trueRoad = sourceMarker({
    id: 'unmined-marker-9-40-0',
    geometry: {
      type: 'MultiPoint',
      coordinates: [
        [40, 0],
        [50, 0],
      ],
    },
  });
  const localSingleton = sourceMarker({
    id: 'poi-local',
    geometry: { type: 'MultiPoint', coordinates: [[60, 0]] },
  });
  const input = snapshot([
    sourceMarker(),
    sourceMarker({
      id: 'unmined-marker-1-10-0',
      geometry: { type: 'Point', coordinates: [10, 0] },
    }),
    trueRoad,
    localSingleton,
  ]);
  const geometry: MapGeometry = {
    type: 'MultiLineString',
    coordinates: [
      [
        [1, 1],
        [11, 1],
      ],
      [
        [100, 1],
        [110, 1],
      ],
    ],
  };
  const result = applyMarkerPipeline(input, [
    {
      markerId: input.markers[0]!.id,
      status: 'active',
      patch: { label: '兼容路', geometry: { type: 'MultiPoint', coordinates: [[1, 0]] } },
    },
    { markerId: groupId, status: 'active', patch: { label: '改名后的道路', geometry } },
  ]);
  assert.deepEqual(
    result.markers.map((marker) => marker.id),
    [trueRoad.id, localSingleton.id, groupId],
  );
  assert.equal(result.markers.at(-1)?.label, '改名后的道路');
  assert.deepEqual(result.markers.at(-1)?.geometry, geometry);
  assert.strictEqual(result.markers[0], trueRoad);
});

test('edited source label is applied before the real grouping and group override', () => {
  const input = snapshot([
    sourceMarker({ label: '旧 名' }),
    sourceMarker({
      id: 'unmined-marker-1-10-0',
      geometry: { type: 'Point', coordinates: [10, 0] },
    }),
  ]);
  const groupId = getLegacyRoadEndpointGroupId('兼容路');
  const result = applyMarkerPipeline(input, [
    {
      markerId: input.markers[0]!.id,
      status: 'active',
      patch: { label: '兼容路', geometry: { type: 'MultiPoint', coordinates: [[0, 0]] } },
    },
    { markerId: groupId, status: 'active', patch: { label: '最终名称' } },
  ]);
  assert.equal(result.markers.length, 1);
  assert.equal(result.markers[0]?.id, groupId);
  assert.equal(result.markers[0]?.label, '最终名称');
  assert.deepEqual(result.markers[0]?.geometry, {
    type: 'MultiPoint',
    coordinates: [
      [0, 0],
      [10, 0],
    ],
  });
});

test('archiving an overridden group hides all legacy sources after singleton upgrade', () => {
  const input = snapshot([
    sourceMarker({ geometry: { type: 'MultiPoint', coordinates: [[0, 0]] } }),
    sourceMarker({
      id: 'unmined-marker-1-10-0',
      geometry: { type: 'Point', coordinates: [10, 0] },
    }),
    sourceMarker({ id: 'poi-visible', categoryId: 'dining' }),
  ]);
  const result = applyMarkerPipeline(input, [
    { markerId: getLegacyRoadEndpointGroupId('兼容路'), status: 'archived' },
  ]);
  assert.deepEqual(
    result.markers.map((marker) => marker.id),
    ['poi-visible'],
  );
});

const multipleLines: Marker = {
  id: 'poi-multi-road',
  label: '多线道路',
  categoryId: 'road',
  geometry: {
    type: 'MultiLineString',
    coordinates: [
      [
        [0, 0],
        [2, 0],
      ],
      [
        [110, 20],
        [100, 20],
        [90, 20],
      ],
    ],
    shapeMeta: [{ direction: 'forward' }, { direction: 'reverse', roadRole: 'ramp' }],
  },
  spatial: { worldId: 'world', defaultY: 64, coordinateY: [60, 61, 70, 71, 72], direction: 'both' },
};

// 与旧 LD-Core 的线性锚点能力相同，仅接受旧 Point / MultiPoint / LineString。
function legacyLinearAnchor(geometry: MapGeometry): [number, number] | null {
  if (geometry.type === 'Point') return geometry.coordinates;
  if (geometry.type !== 'MultiPoint' && geometry.type !== 'LineString') return null;
  if (!geometry.coordinates.length) return null;
  return [
    geometry.coordinates.reduce((total, coordinate) => total + coordinate[0], 0) /
      geometry.coordinates.length,
    geometry.coordinates.reduce((total, coordinate) => total + coordinate[1], 0) /
      geometry.coordinates.length,
  ];
}

test('v1 selects the longest actual subline with one original POI ID and a usable old anchor', () => {
  const input = snapshot([multipleLines]);
  const serialized = JSON.stringify(input);
  assert.equal(legacyLinearAnchor(multipleLines.geometry), null);
  const projected = projectMapMarkerSnapshotForV1(input);
  assert.equal(projected.markers.length, 1);
  const marker = projected.markers[0]!;
  assert.equal(marker.id, multipleLines.id);
  assert.equal(marker.approx, true);
  assert.deepEqual(marker.sourceGeometry, multipleLines.geometry);
  assert.deepEqual(marker.geometry, {
    type: 'LineString',
    coordinates: [
      [110, 20],
      [100, 20],
      [90, 20],
    ],
    shapeMeta: { direction: 'reverse', roadRole: 'ramp' },
  });
  assert.deepEqual(marker.spatial, {
    worldId: 'world',
    defaultY: 64,
    coordinateY: [70, 71, 72],
    direction: 'reverse',
  });
  assert.deepEqual(legacyLinearAnchor(marker.geometry), [100, 20]);
  assert.equal(JSON.stringify(input), serialized);
});

test('v1 longest subline uses geometric length, includes implicit loop closure, and aligns Y', () => {
  const marker: Marker = {
    ...multipleLines,
    geometry: {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [2, 0],
          [3, 0],
        ],
        [
          [100, 0],
          [106, 0],
          [106, 6],
        ],
      ],
      shapeMeta: [{}, { isLoop: true }],
    },
    spatial: { coordinateY: [1, 2, 3, 4, 70, null, 72], direction: 'forward' },
  };
  const projected = projectMapMarkerSnapshotForV1(snapshot([marker])).markers[0]!;
  assert.deepEqual(projected.geometry, {
    type: 'LineString',
    coordinates: [
      [100, 0],
      [106, 0],
      [106, 6],
      [100, 0],
    ],
    shapeMeta: { isLoop: true },
  });
  assert.deepEqual(projected.spatial?.coordinateY, [70, null, 72, 70]);
  assert.equal(projected.spatial?.direction, 'forward');
});

test('v1 ties retain source shape order and legacy closed lines do not duplicate endpoints', () => {
  const marker: Marker = {
    ...multipleLines,
    geometry: {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [4, 0],
          [0, 0],
        ],
        [
          [100, 0],
          [108, 0],
        ],
      ],
    },
    spatial: { coordinateY: [60, 61, 60, 70, 71] },
  };
  const projected = projectMapMarkerSnapshotForV1(snapshot([marker])).markers[0]!;
  assert.deepEqual(projected.geometry, {
    type: 'LineString',
    coordinates: [
      [0, 0],
      [4, 0],
      [0, 0],
    ],
    shapeMeta: {},
  });
  assert.deepEqual(projected.spatial?.coordinateY, [60, 61, 60]);
  assert.equal(projected.spatial?.direction, 'both');
});

test('v1 fills omitted coordinate Y values and repeats the first Y on an implicit closure', () => {
  const marker: Marker = {
    ...multipleLines,
    geometry: {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
      ],
      shapeMeta: [{ isLoop: true }],
    },
    spatial: { defaultY: 64, coordinateY: [70] },
  };
  const result = projectMapMarkerSnapshotForV1(snapshot([marker])).markers[0]!;
  assert.deepEqual(result.spatial?.coordinateY, [70, null, null, 70]);
  assert.equal(result.spatial?.defaultY, 64);
});

test('v1 keeps nonline marker identity and closes an existing single line for old consumers', () => {
  const point = sourceMarker({ categoryId: 'dining' });
  const oldRoad = sourceMarker({
    id: 'road-endpoints-old',
    geometry: {
      type: 'MultiPoint',
      coordinates: [
        [0, 0],
        [10, 0],
      ],
    },
  });
  const line: Marker = {
    ...multipleLines,
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
      shapeMeta: { isLoop: true },
    },
    spatial: { coordinateY: [64, 65, 66] },
  };
  const result = projectMapMarkerSnapshotForV1(snapshot([point, oldRoad, line]));
  assert.strictEqual(result.markers[0], point);
  assert.strictEqual(result.markers[1], oldRoad);
  assert.deepEqual(result.markers[2]?.geometry, {
    type: 'LineString',
    coordinates: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ],
    shapeMeta: { isLoop: true },
  });
  assert.deepEqual(result.markers[2]?.spatial?.coordinateY, [64, 65, 66, 64]);
  assert.equal(result.markers[2]?.approx, undefined);
});

test('v1 persisted route projects response only and leaves the native snapshot intact', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'yct-poi-marker-compat-'));
  const snapshotPath = path.join(temporary, 'public-map-snapshot.json');
  const previous = process.env.YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH;
  process.env.YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH = snapshotPath;
  try {
    const record = {
      version: 1,
      refreshedAt: '2026-12-25T05:00:00.000Z',
      meta: { generatedAt: '2026-12-25T05:00:00.000Z', sourceStatus: 'ready' },
      snapshot: snapshot([multipleLines]),
      iconBaseUrl: 'https://markers.example.test/',
    };
    const original = JSON.stringify(record);
    await writeFile(snapshotPath, original, 'utf8');
    const { GET } = await import('../../apps/web/app/api/v1/public/map/markers/route');
    const response = await GET(new Request('https://example.test/api/v1/public/map/markers'));
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      data: V1CompatibleMapMarkerSnapshot & { iconBaseUrl: string };
    };
    assert.equal(body.data.iconBaseUrl, record.iconBaseUrl);
    assert.equal(body.data.fetchedAt, record.snapshot.fetchedAt);
    assert.equal(body.data.markers.length, 1);
    assert.equal(body.data.markers[0]?.id, multipleLines.id);
    assert.equal(body.data.markers[0]?.geometry.type, 'LineString');
    assert.equal(body.data.markers[0]?.approx, true);
    assert.deepEqual(body.data.markers[0]?.sourceGeometry, multipleLines.geometry);
    assert.deepEqual(legacyLinearAnchor(body.data.markers[0]!.geometry), [100, 20]);
    assert.equal(await readFile(snapshotPath, 'utf8'), original);
  } finally {
    if (previous === undefined) delete process.env.YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH;
    else process.env.YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH = previous;
    // 路径来自本测试刚创建的临时目录，只删除该目录。
    assert.equal(path.dirname(snapshotPath), temporary);
    assert.equal(path.basename(temporary).startsWith('yct-poi-marker-compat-'), true);
    await rm(temporary, { recursive: true, force: true });
  }
});
