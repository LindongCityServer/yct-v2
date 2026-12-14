/**
 * 校验交通线路把区域几何站点解析成连线坐标的回归行为。
 *
 * 背景：`/api/map/markers` 的 1 号线曾只有 8 段/9 个坐标点，最后一段「忌城路→冰岭西路」
 * 丢失。根因是站点坐标查找只接受 `Point`，而冰岭西路的站点标记
 * `unmined-marker-360-1776-391` 是 Polygon 站台面，导致该站被跳过。
 *
 * 期望：Point 站点保持原行为；Rectangle / MultiRectangle / Polygon / MultiPolygon 站点用
 * 包围盒中心作为代表点参与连线；显式 stopLocationRefs 指向区域标记时同样生效；反向站序
 * 与方向化途经点顺序保持正确。
 *
 * 运行：pnpm exec tsx scripts/checks/verify-transit-line-area-stations.ts
 */
import assert from 'node:assert/strict';
import type { MapGeometry, MapMarkerSnapshot, TransitLineStopLocationRef } from '@yct/contracts';
import {
  buildTransitStationCoordinateIndex,
  collectTransitLineControlCoordinates,
} from '../../apps/web/lib/map-transit-line-coordinates';
import type { TransitLineStopSummary, TransitLineSummary } from '../../apps/web/lib/legacy-transit';

type Marker = MapMarkerSnapshot['markers'][number];

function createMarker(input: {
  id: string;
  label: string;
  geometry: MapGeometry;
  categoryId?: string;
  iconFileName?: string;
}): Marker {
  return {
    id: input.id,
    label: input.label,
    categoryId: input.categoryId ?? 'metro-station',
    iconFileName: input.iconFileName ?? 'lindong-metro.png',
    geometry: input.geometry,
  };
}

function createStop(input: {
  stationName: string;
  sequence: number;
  stationSourceId?: string;
  stationMarkerIds?: string[];
  stopLocationRefs?: TransitLineStopLocationRef[];
  oneWay?: 'up' | 'down';
}): TransitLineStopSummary {
  return {
    stationName: input.stationName,
    sequence: input.sequence,
    stationSourceId: input.stationSourceId ?? `station:${input.stationName}`,
    operationStatus: 'operating',
    stationMarkerIds: input.stationMarkerIds,
    stopLocationRefs: input.stopLocationRefs,
    oneWay: input.oneWay,
  };
}

function createLine(input: {
  stops: TransitLineStopSummary[];
  segmentPaths?: TransitLineSummary['segmentPaths'];
  routeNodes?: TransitLineSummary['routeNodes'];
  mode?: TransitLineSummary['mode'];
}): TransitLineSummary {
  return {
    id: 'metro:0:测试线',
    mode: input.mode ?? 'metro',
    name: '测试线',
    operationStatus: 'operating',
    stationCount: input.stops.length,
    stopMetadataCount: input.stops.length,
    stationNames: input.stops.map((stop) => stop.stationName),
    stationStops: input.stops,
    segmentPaths: input.segmentPaths,
    routeNodes: input.routeNodes,
  };
}

function assertCoordinateClose(
  actual: [number, number] | undefined,
  expected: [number, number],
  message: string,
): void {
  assert.ok(actual, `${message}：没有解析出坐标`);
  assert.ok(
    Math.abs(actual[0] - expected[0]) < 1e-6 && Math.abs(actual[1] - expected[1]) < 1e-6,
    `${message}：期望 [${expected.join(', ')}]，实际 [${actual.join(', ')}]`,
  );
}

let failedCount = 0;
function check(name: string, run: () => void): void {
  try {
    run();
    console.log(`✓ ${name}`);
  } catch (error) {
    failedCount += 1;
    console.error(`✗ ${name}`);
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  }
}

// 场景 1：Point 站点保持原行为，按站序两两连线。
check('Point 站点按站序解析', () => {
  const markers = [
    createMarker({
      id: 'point-a',
      label: '临北路',
      geometry: { type: 'Point', coordinates: [0, 0] },
    }),
    createMarker({
      id: 'point-b',
      label: '江阳路',
      geometry: { type: 'Point', coordinates: [10, 0] },
    }),
    createMarker({
      id: 'point-c',
      label: '度假基地',
      geometry: { type: 'Point', coordinates: [20, 5] },
    }),
  ];
  const line = createLine({
    stops: [
      createStop({ stationName: '临北路', sequence: 0 }),
      createStop({ stationName: '江阳路', sequence: 1 }),
      createStop({ stationName: '度假基地', sequence: 2 }),
    ],
  });
  const collected = collectTransitLineControlCoordinates(
    line,
    'forward',
    buildTransitStationCoordinateIndex(markers),
  );
  assert.deepEqual(collected.coordinates, [
    [0, 0],
    [10, 0],
    [20, 5],
  ]);
  assert.deepEqual(
    collected.stationPositions.map((position) => position.index),
    [0, 1, 2],
  );
  assert.equal(collected.stationPositions[2]?.stop.stationName, '度假基地');
});

// 场景 2：生产环境冰岭西路站台面（Polygon），包围盒中心约 [1775.66, 407.06]。
// 该站通过 stationMarkerIds（PublishedTransitStation.boundPoiMarkerId）绑定标记。
check('Polygon 站台面（冰岭西路）用包围盒中心参与连线', () => {
  const binglingxiluPolygon: MapGeometry = {
    type: 'Polygon',
    coordinates: [
      [
        [1692.69, 367.56],
        [1859.96, 367.92],
        [1862.49, 384.2],
        [1862.37, 405.3],
        [1857.91, 420.38],
        [1796.28, 419.05],
        [1774.09, 427.25],
        [1766.38, 434.49],
        [1758.54, 437.38],
        [1743.58, 440.88],
        [1688.96, 446.55],
        [1688.83, 383.23],
      ],
    ],
  };
  const markers = [
    createMarker({
      id: 'unmined-marker-361-745-184',
      label: '忌城路',
      geometry: { type: 'Point', coordinates: [745, 184] },
    }),
    createMarker({
      id: 'unmined-marker-360-1776-391',
      label: '冰岭西路',
      geometry: binglingxiluPolygon,
    }),
  ];
  const line = createLine({
    stops: [
      createStop({ stationName: '忌城路', sequence: 8 }),
      createStop({
        stationName: '冰岭西路',
        sequence: 9,
        stationMarkerIds: ['unmined-marker-360-1776-391'],
      }),
    ],
  });
  const collected = collectTransitLineControlCoordinates(
    line,
    'forward',
    buildTransitStationCoordinateIndex(markers),
  );
  assert.equal(collected.coordinates.length, 2, '两站都应解析出坐标，最后一段不应丢失');
  assert.deepEqual(
    collected.stationPositions.map((position) => position.stop.stationName),
    ['忌城路', '冰岭西路'],
  );
  assert.deepEqual(collected.coordinates[0], [745, 184]);
  assertCoordinateClose(collected.coordinates[1], [1775.66, 407.055], '冰岭西路代表点');
});

// 场景 3：显式 stopLocationRefs 指向区域标记时优先于同名 Point 兜底匹配。
check('显式 stopLocationRefs 支持区域几何并优先于站名兜底', () => {
  const markers = [
    createMarker({
      id: 'label-point',
      label: '冰岭西路',
      geometry: { type: 'Point', coordinates: [0, 0] },
    }),
    createMarker({
      id: 'jicheng-road-point',
      label: '忌城路',
      geometry: { type: 'Point', coordinates: [100, 100] },
    }),
    createMarker({
      id: 'polygon-platform',
      label: '冰岭西路站台',
      geometry: {
        type: 'Rectangle',
        bounds: { minX: 10, minZ: 10, maxX: 30, maxZ: 20 },
      },
    }),
  ];
  const line = createLine({
    stops: [
      createStop({ stationName: '忌城路', sequence: 0 }),
      createStop({
        stationName: '冰岭西路',
        sequence: 1,
        stopLocationRefs: [
          {
            scope: 'both',
            markerId: 'polygon-platform',
            label: '冰岭西路站台',
            categoryId: 'metro-station',
          },
        ],
      }),
    ],
  });
  const collected = collectTransitLineControlCoordinates(
    line,
    'forward',
    buildTransitStationCoordinateIndex(markers),
  );
  assertCoordinateClose(collected.coordinates[1], [20, 15], '冰岭西路显式绑定站台代表点');
});

// 场景 4：stopLocationRefs 带方向作用域时，正反方向使用各自的区域标记。
check('方向化 stopLocationRefs 正反方向各取所属区域标记', () => {
  const markers = [
    createMarker({
      id: 'platform-down',
      label: '下行站台',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [2, 0],
            [2, 2],
            [0, 2],
          ],
        ],
      },
    }),
    createMarker({
      id: 'platform-up',
      label: '上行站台',
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [10, 10],
              [14, 10],
              [14, 14],
              [10, 14],
            ],
          ],
        ],
      },
    }),
    createMarker({
      id: 'point-a',
      label: '临北路',
      geometry: { type: 'Point', coordinates: [100, 100] },
    }),
  ];
  const line = createLine({
    stops: [
      createStop({ stationName: '临北路', sequence: 0 }),
      createStop({
        stationName: '冰岭西路',
        sequence: 1,
        stopLocationRefs: [
          { scope: 'down', markerId: 'platform-down', label: '下行站台' },
          { scope: 'up', markerId: 'platform-up', label: '上行站台' },
        ],
      }),
    ],
  });
  const index = buildTransitStationCoordinateIndex(markers);
  const forward = collectTransitLineControlCoordinates(line, 'forward', index);
  assertCoordinateClose(forward.coordinates[1], [1, 1], '正方向应使用下行站台');
  const reverse = collectTransitLineControlCoordinates(line, 'reverse', index);
  assertCoordinateClose(reverse.coordinates[0], [12, 12], '反方向应使用上行站台');
  assert.deepEqual(
    reverse.coordinates.map((coordinate) => coordinate[0]),
    [12, 100],
  );
});

// 场景 5：反向站序时，站点顺序与区间途经点顺序都要一起反转。
check('反向站点顺序与途经点顺序正确', () => {
  const markers = ['临北路', '江阳路', '度假基地'].map((label, index) =>
    createMarker({
      id: `point-${index}`,
      label,
      geometry: { type: 'Point', coordinates: [index * 100, 0] },
    }),
  );
  const line = createLine({
    stops: [
      createStop({ stationName: '临北路', sequence: 0 }),
      createStop({ stationName: '江阳路', sequence: 1 }),
      createStop({ stationName: '度假基地', sequence: 2 }),
    ],
    segmentPaths: [
      {
        fromStationSourceId: 'station:临北路',
        toStationSourceId: 'station:江阳路',
        mode: 'straight',
        waypoints: [{ x: 50, z: 10, direction: 'both' }],
      },
      {
        fromStationSourceId: 'station:江阳路',
        toStationSourceId: 'station:度假基地',
        mode: 'straight',
        waypoints: [{ x: 150, z: 10, direction: 'both' }],
      },
    ],
  });
  const index = buildTransitStationCoordinateIndex(markers);
  const forward = collectTransitLineControlCoordinates(line, 'forward', index);
  assert.deepEqual(forward.coordinates, [
    [0, 0],
    [50, 10],
    [100, 0],
    [150, 10],
    [200, 0],
  ]);
  const reverse = collectTransitLineControlCoordinates(line, 'reverse', index);
  assert.deepEqual(reverse.coordinates, [
    [200, 0],
    [150, 10],
    [100, 0],
    [50, 10],
    [0, 0],
  ]);
});

// 场景 6：routeNodes 途经点按方向过滤，反向时整体反转（含仅下行的途经点）。
check('routeNodes 方向化途经点在反向时被排除并反转', () => {
  const markers = [
    createMarker({
      id: 'point-a',
      label: '临北路',
      geometry: { type: 'Point', coordinates: [0, 0] },
    }),
    createMarker({
      id: 'point-b',
      label: '度假基地',
      geometry: { type: 'Point', coordinates: [200, 0] },
    }),
  ];
  const line = createLine({
    stops: [
      createStop({ stationName: '临北路', sequence: 0 }),
      createStop({ stationName: '度假基地', sequence: 1 }),
    ],
    routeNodes: [
      { kind: 'station', stationSourceId: 'station:临北路', direction: 'both' },
      { kind: 'waypoint', x: 100, z: 10, direction: 'down' },
      { kind: 'station', stationSourceId: 'station:度假基地', direction: 'both' },
    ],
  });
  const index = buildTransitStationCoordinateIndex(markers);
  const forward = collectTransitLineControlCoordinates(line, 'forward', index);
  assert.deepEqual(forward.coordinates, [
    [0, 0],
    [100, 10],
    [200, 0],
  ]);
  const reverse = collectTransitLineControlCoordinates(line, 'reverse', index);
  assert.deepEqual(reverse.coordinates, [
    [200, 0],
    [0, 0],
  ]);
});

// 场景 7：Rectangle / MultiRectangle / MultiPolygon 的代表点都取包围盒中心。
check('Rectangle / MultiRectangle / MultiPolygon 代表点', () => {
  const markers = [
    createMarker({
      id: 'rect',
      label: '矩形站',
      geometry: { type: 'Rectangle', bounds: { minX: 0, minZ: 0, maxX: 10, maxZ: 20 } },
    }),
    createMarker({
      id: 'multi-rect',
      label: '多矩形站',
      geometry: {
        type: 'MultiRectangle',
        rectangles: [
          { minX: 0, minZ: 0, maxX: 2, maxZ: 2 },
          { minX: 10, minZ: 10, maxX: 20, maxZ: 20 },
        ],
      },
    }),
    createMarker({
      id: 'multi-polygon',
      label: '多边形站',
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [0, 0],
              [4, 0],
              [4, 6],
              [0, 6],
            ],
          ],
          [
            [
              [10, 10],
              [14, 10],
              [14, 16],
              [10, 16],
            ],
          ],
        ],
      },
    }),
  ];
  const line = createLine({
    stops: [
      createStop({ stationName: '矩形站', sequence: 0 }),
      createStop({ stationName: '多矩形站', sequence: 1 }),
      createStop({ stationName: '多边形站', sequence: 2 }),
    ],
  });
  const collected = collectTransitLineControlCoordinates(
    line,
    'forward',
    buildTransitStationCoordinateIndex(markers),
  );
  assertCoordinateClose(collected.coordinates[0], [5, 10], 'Rectangle 代表点');
  assertCoordinateClose(collected.coordinates[1], [10, 10], 'MultiRectangle 代表点');
  assertCoordinateClose(collected.coordinates[2], [7, 8], 'MultiPolygon 代表点');
});

// 场景 8：不兼容交通方式的区域标记仍会被跳过，不改变原有兼容性判断。
check('不兼容 mode 的区域标记不参与站点解析', () => {
  const markers = [
    createMarker({
      id: 'bus-stop-platform',
      label: '某站',
      categoryId: 'bus-stop',
      iconFileName: 'bus.png',
      geometry: {
        type: 'Rectangle',
        bounds: { minX: 0, minZ: 0, maxX: 10, maxZ: 10 },
      },
    }),
  ];
  const line = createLine({ stops: [createStop({ stationName: '某站', sequence: 0 })] });
  const collected = collectTransitLineControlCoordinates(
    line,
    'forward',
    buildTransitStationCoordinateIndex(markers),
  );
  assert.equal(collected.coordinates.length, 0, '公交站标记不应作为地铁站的坐标来源');
  assert.equal(collected.stationPositions.length, 0);
});

// 场景 9：同名点标记与区域标记共存时优先点标记，保持区域几何上线前的站点坐标。
// 生产数据里「九二八商场」同时有 bus-stop 点标记与 commerce 矩形（business.png 会被宽松
// 的 /bus/ 规则误判为公交兼容），若不优先点标记，多条公交线会改用商圈中心而改变走向。
check('同名 Point 标记优先于区域标记', () => {
  const markers = [
    createMarker({
      id: 'unmined-marker-347--963--5041',
      label: '九二八商场',
      categoryId: 'commerce',
      iconFileName: 'business.png',
      geometry: {
        type: 'Rectangle',
        bounds: { minX: -963, minZ: -5041, maxX: -940, maxZ: -5036 },
      },
    }),
    createMarker({
      id: 'unmined-marker-468--1120--5103',
      label: '九二八商场',
      categoryId: 'bus-stop',
      iconFileName: 'bus-stop.png',
      geometry: { type: 'Point', coordinates: [-1120, -5103] },
    }),
  ];
  const line = createLine({
    mode: 'bus',
    stops: [createStop({ stationName: '九二八商场', sequence: 0 })],
  });
  const collected = collectTransitLineControlCoordinates(
    line,
    'forward',
    buildTransitStationCoordinateIndex(markers),
  );
  assert.deepEqual(collected.coordinates, [[-1120, -5103]], '应保留点状公交站坐标');
});

if (failedCount > 0) {
  console.error(`区域几何站点坐标解析校验失败：${failedCount} 个场景未通过。`);
  process.exit(1);
}

console.log(
  '区域几何站点坐标解析校验通过：Point、Polygon（冰岭西路）、显式 stopLocationRefs、' +
    '方向化绑定、反向站序、routeNodes 途经点、Rectangle/MultiRectangle/MultiPolygon、' +
    '不兼容 mode、同名 Point 优先。',
);
