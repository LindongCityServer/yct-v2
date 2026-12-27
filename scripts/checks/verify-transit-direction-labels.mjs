// node --import tsx --test scripts/checks/verify-transit-direction-*.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { parseLegacyTransitSource } from '../../packages/legacy-import/src/transit.ts';
import { createTranslator } from '../../apps/web/lib/i18n-catalog.ts';
import { buildTransitOverview } from '../../apps/web/lib/legacy-transit.ts';
import { getDirectionalLineStops } from '../../apps/web/lib/map-route-plan/helpers.ts';
import {
  formatTransitLineEndpoints,
  getAvailableTransitLineDirections,
  getTransitLineDirectionLabel,
} from '../../apps/web/lib/transit-line-direction.ts';
import {
  buildMarkerRoadAccessIndex,
  buildRoadRouteGraph,
  buildRoutePlanOptions,
} from '../../apps/web/lib/map-route-plan/engine.ts';

const t = createTranslator('zh-CN');
const labels = (line, translate = t) =>
  getAvailableTransitLineDirections(line).map((side) =>
    getTransitLineDirectionLabel(line, side, translate),
  );

function overviewLine(sourceId, stationSourceIds = ['A', 'B', 'C', 'A'], oneWay, fields = {}) {
  const snapshot = {
    summary: [],
    stations: ['A', 'B', 'C', 'D'].map((name) => ({ sourceId: name, name, aliases: [] })),
    lines: [
      {
        sourceId,
        name: sourceId.split(':').at(-1),
        mode: 'bus',
        stationSourceIds,
        stops: stationSourceIds.map((stationSourceId, sequence) => ({
          stationSourceId,
          sequence,
          oneWay,
        })),
        ...fields,
      },
    ],
  };
  const before = structuredClone(snapshot);
  const [line] = buildTransitOverview(snapshot, { sourceStatus: 'ready' }).lines;
  assert.deepEqual(snapshot, before, 'read-time compatibility must not modify stored snapshots');
  return line;
}

test('legacy import accepts declared directions, ignoring unknown values without losing the line', () => {
  const { lines } = parseLegacyTransitSource({
    source: `const lines = ['clockwise','counterclockwise','unknown'].map((circularDirection, i) => ({
      name: '线' + i, circularDirection, stations: ['甲','乙','丙','甲'],
      directionLabels: i === 2 ? { up: ' 环二路方向 ' } : undefined,
    }));`,
    sourcePath: 'fixture.js',
    mode: 'bus',
    sourcePrefix: 'bus',
    exportExpression: 'lines',
  });
  // The source is evaluated in a separate VM realm; compare a local array of primitives.
  assert.deepEqual(
    Array.from(lines, (line) => line.circularDirection),
    ['clockwise', 'counterclockwise', undefined],
  );
  assert.deepEqual(labels(lines[0]), ['内环', '外环']);
  assert.deepEqual(labels(lines[1]), ['外环', '内环']);
  assert.equal(lines[2].directionLabels.up, '环二路方向');
});

test('old published snapshots use only verified bus IDs, not names or geometry', () => {
  for (const id of ['bus:35:902路', 'bus:36:903路']) {
    const line = overviewLine(id);
    assert.equal(line.circularDirection, 'counterclockwise');
    assert.deepEqual(labels(line), ['外环', '内环']);
    assert.equal(formatTransitLineEndpoints(line, t), 'A · 外环 / 内环');
    assert.deepEqual(labels({ ...line, circularDirection: 'clockwise' }), ['内环', '外环']);
    assert.deepEqual(labels({ ...line, directionLabels: { up: '环二路方向' } }), [
      '外环',
      '环二路方向',
    ]);
  }
  for (const id of ['bus:52:V108路', 'bus:53:临东站东西专线', 'bus:55:观光一线']) {
    assert.deepEqual(labels(overviewLine(id, undefined, 'down')), ['内环']);
  }
  const unknown = overviewLine('manual:902路');
  assert.deepEqual(labels(unknown), ['环行（正向）', '环行（反向）']);
  assert.deepEqual(labels(overviewLine('bus:51:V105路', undefined, 'up')), ['环行（反向）']);
  const open = overviewLine('bus:54:环路', ['A', 'D']);
  assert.deepEqual(labels(open), ['D方向', 'A方向']);
  assert.deepEqual(labels({ ...open, directionLabels: { down: '环一路', up: '环二路' } }), [
    '环一路',
    '环二路',
  ]);
  const asymmetric = overviewLine('line', ['A', 'B', 'C', 'D']);
  asymmetric.stationStops[0].oneWay = 'down';
  asymmetric.stationStops[3].stopDirections = { down: false, up: true };
  assert.deepEqual(labels(asymmetric), ['C方向', 'B方向']);
});

test('a loop can reuse its first stop object at the end of the station list', () => {
  const start = { stationSourceId: 'a', stationName: 'A' };
  const middle = { stationSourceId: 'b', stationName: 'B' };
  assert.deepEqual(labels({ stationStops: [start, middle, start] }), [
    '环行（正向）',
    '环行（反向）',
  ]);
});

test('a direction needs two distinct served stations, not two visits to the shared terminus', () => {
  const line = overviewLine('loop', ['A', 'B', 'C', 'A']);
  line.stationStops[1].oneWay = 'up';
  line.stationStops[2].stopDirections = { down: false, up: true };
  assert.deepEqual(getAvailableTransitLineDirections(line), ['reverse']);
  assert.deepEqual(labels(line), ['环行（反向）']);
  assert.deepEqual(
    getAvailableTransitLineDirections({ stationStops: line.stationStops.slice(0, 2) }),
    ['reverse'],
  );
  assert.deepEqual(getAvailableTransitLineDirections({ stationStops: [line.stationStops[0]] }), []);
  line.stationStops[1].stopDirections = { down: true, up: false };
  line.stationStops[2].stopDirections.up = false;
  assert.deepEqual(getAvailableTransitLineDirections(line), []);
  // Distinct station IDs can have the same display name.
  line.stationStops[3].stationSourceId = 'another-A';
  assert.deepEqual(getAvailableTransitLineDirections(line), ['forward', 'reverse']);
});

test('standalone detail defaults to the only available direction, with reversed stops', async () => {
  const require = createRequire(new URL('../../apps/web/package.json', import.meta.url));
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { TransitLineDetailPanel } =
    await import('../../apps/web/components/transit-line-detail-panel.tsx');
  const line = overviewLine('bus:51:V105路', undefined, 'up');
  const previous = globalThis.React;
  globalThis.React = React;
  try {
    const html = renderToStaticMarkup(React.createElement(TransitLineDetailPanel, { line }));
    assert.equal(html.match(/role="tab"/g)?.length, 1);
    assert.match(html, /aria-selected="true">环行（反向）/);
    assert.ok(html.indexOf('>C<') >= 0 && html.indexOf('>C<') < html.indexOf('>B<'));
  } finally {
    globalThis.React = previous;
  }
});

// Keep stops farther apart than feeder walking range so the transfer must ride both services.
const pointMarkers = ['A', 'B', 'C', 'D'].map((label, index) => ({
  id: label,
  label,
  sourceLabel: label,
  categoryId: 'bus-stop',
  geometry: { type: 'Point', coordinates: [index * 2400, 0] },
}));
const roadGraph = buildRoadRouteGraph(
  [
    {
      id: 'road',
      label: 'Road',
      sourceLabel: 'Road',
      categoryId: 'road',
      geometry: {
        type: 'LineString',
        coordinates: pointMarkers.map((marker) => marker.geometry.coordinates),
      },
      spatial: { networkKind: 'road', direction: 'both', allowedModes: ['walk', 'bus'] },
    },
  ],
  2,
  64,
  2,
  'fixture',
);
const markerRoadAccessIndex = buildMarkerRoadAccessIndex(pointMarkers, roadGraph);
function plan(lines, from, to, translate) {
  const coordinate = (id) => pointMarkers.find((marker) => marker.id === id).geometry.coordinates;
  return buildRoutePlanOptions({
    draft: {
      origin: coordinate(from),
      destination: coordinate(to),
      originLabel: from,
      destinationLabel: to,
    },
    pointMarkers,
    transitLines: lines,
    t: translate,
    modeProfiles: [],
    traversalBarriers: [],
    defaultDrivingSpeedKmh: 30,
    enabledModes: { bus: true },
    roadGraph,
    markerRoadAccessIndex,
    secondaryPoiIndex: new Map(),
    secondaryPoiParentIndex: new Map(),
  });
}
const rides = (option) =>
  option.steps.filter((step) => step.kind === 'transit').map((step) => step.label);

test('changing labels preserves directional station visits, route geometry and source data', () => {
  const line = overviewLine('loop', ['A', 'B', 'C', 'B', 'A']);
  line.stationStops[1].oneWay = 'up';
  const before = structuredClone({ line, pointMarkers });
  const custom = { ...line, directionLabels: { down: '经丙方向', up: '经乙方向' } };
  for (const [direction, names, from, to] of [
    ['forward', ['A', 'C', 'B', 'A'], 'A', 'C'],
    ['reverse', ['A', 'B', 'C', 'B', 'A'], 'C', 'A'],
  ]) {
    const stops = getDirectionalLineStops(custom, direction);
    assert.deepEqual(
      stops.map((stop) => stop.stationName),
      names,
    );
    assert.deepEqual(stops, getDirectionalLineStops(line, direction));
    const [original] = plan([line], from, to, t);
    const [renamed] = plan([custom], from, to, t);
    assert.ok(original.coordinates.length > 1);
    assert.deepEqual(renamed.coordinates, original.coordinates);
    assert.deepEqual(renamed.markerIds, original.markerIds);
    assert.deepEqual(renamed.labelMarkerIds, original.labelMarkerIds);
    assert.notEqual(renamed.summary, original.summary);
  }
  assert.deepEqual({ line, pointMarkers }, before);
});

for (const [locale, outer, inner] of [
  ['zh-CN', '外环', '内环'],
  ['zh-Hant', '外環', '內環'],
  ['en', 'Outer loop', 'Inner loop'],
]) {
  test(`${locale}: direct trips, both transfer legs and ordinary reverse terminals`, () => {
    const translate = createTranslator(locale);
    const loop = overviewLine('bus:35:902路');
    const other = overviewLine('Next', ['D', 'B']);
    const custom = '港口 · 快线方向';
    const service = (line, label) =>
      locale === 'en' ? `${line} (${label})` : `${line}（${label}）`;
    for (const [from, to, direction] of [
      ['A', 'B', outer],
      ['B', 'A', inner],
    ]) {
      const [direct] = plan([loop], from, to, translate);
      const expected = service('902路', direction);
      assert.deepEqual(direct.serviceLabels, [expected]);
      assert.ok(direct.summary.startsWith(expected));
      assert.ok(rides(direct)[0].includes(expected));
    }
    const [transfer] = plan(
      [loop, { ...other, directionLabels: { up: custom } }],
      'A',
      'D',
      translate,
    );
    const services = [service('902路', outer), service('Next', custom)];
    assert.deepEqual(transfer.serviceLabels, [services.join(' → ')]);
    assert.ok(transfer.summary.startsWith(services.join(' → ')));
    const steps = rides(transfer);
    assert.equal(steps.length, 2);
    services.forEach((expected, i) => assert.ok(steps[i].includes(expected), steps[i]));
    for (const [from, to] of [
      ['B', 'D'],
      ['D', 'B'],
    ]) {
      const [normal] = plan([other], from, to, translate);
      assert.deepEqual(normal.serviceLabels, ['Next']);
      assert.ok(
        rides(normal)[0].includes(locale === 'en' ? `Next toward ${to},` : `Next（${to}方向）`),
      );
    }
    const upOnly = overviewLine('only', ['D', 'B'], 'up', { directionLabels: { up: custom } });
    assert.deepEqual(plan([upOnly], 'D', 'B', translate), []);
    assert.deepEqual(plan([upOnly], 'B', 'D', translate)[0].serviceLabels, [
      service('only', custom),
    ]);
  });
}
