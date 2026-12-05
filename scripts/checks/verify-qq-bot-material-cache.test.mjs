/**
 * Isolated material cache regression; never reads runtime configuration or business stores.
 * Run: node --import tsx --test scripts/checks/verify-qq-bot-material-cache.test.mjs
 * TSX_DISABLE_CACHE=1 also avoids the TypeScript loader's temporary disk cache.
 */
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

function fixture() {
  const locations = ['甲站', '乙站', '丙站'].map((label, index) => ({
    id: `marker:stop${index}`,
    label,
    categoryId: 'bus-stop',
    coordinate: [index * 100, 0],
  }));
  const lines = [1, 2].map((number) => ({
    id: `bus${number}`,
    name: `${number}路`,
    mode: 'bus',
    stationCount: locations.length,
    stationNames: locations.map((location) => location.label),
    firstStationName: locations[0].label,
    lastStationName: locations.at(-1).label,
    stationStops: locations.map((location, index) => ({
      stationSourceId: `station${index}`,
      stationName: location.label,
      stationMarkerIds: [`stop${index}`],
    })),
  }));
  return { locations, overview: { lines } };
}

function snapshot(counts) {
  return { ...counts };
}

function delta(counts, before) {
  return Object.fromEntries(Object.keys(counts).map((key) => [key, counts[key] - before[key]]));
}

test('bus preparation reuses the candidate pool snapshot and preserves resolver fields', async (t) => {
  const data = fixture();
  const counts = { locations: 0, overview: 0, road: 0, markers: 0, profile: 0, render: 0 };
  let forbidSnapshotReads = false;
  let allowRouteMapReads = false;
  let locationDelayMs = 0;
  const originalLoad = Module._load;
  const stubs = {
    'runtime-config': {
      readRuntimeConfig() {
        throw new Error('Regression forbids runtime configuration reads');
      },
    },
    'material-location-source': {
      async listMaterialLocations() {
        counts.locations += 1;
        assert.ok(
          !forbidSnapshotReads || allowRouteMapReads,
          'prepare must reuse cached locations',
        );
        if (locationDelayMs) await new Promise((resolve) => setTimeout(resolve, locationDelayMs));
        return data.locations;
      },
      async findMaterialRoadAtCoordinate() {
        counts.road += 1;
        assert.equal(
          forbidSnapshotReads,
          false,
          'prepare must not rebuild every station road match',
        );
        return {
          id: 'road',
          label: '测试路',
          projection: { segmentStart: [0, 0], segmentEnd: [300, 0] },
        };
      },
      async listMaterialMapMarkers() {
        counts.markers += 1;
        return [];
      },
    },
    'transit-data': {
      async readMaterialTransitOverview() {
        counts.overview += 1;
        assert.equal(
          forbidSnapshotReads,
          false,
          'prepare must use the overview that built its stations',
        );
        return data.overview;
      },
    },
    'entity-translation-store': {
      async findMaterialTransitLineNumber() {
        return undefined;
      },
    },
    'transit-station-details': {
      async readTransitStationDetails() {
        return { items: [] };
      },
    },
    'map-spatial-profile-store': {
      async readMapSpatialProfile() {
        counts.profile += 1;
        return {
          roadTiming: { junctionSnapTolerance: 2 },
          defaultY: 64,
          verticalTolerance: 8,
          worldId: 'fixture',
        };
      },
    },
    'material-renderer': {
      async renderMaterialTemplateToPng() {
        counts.render += 1;
        return { png: Buffer.from('fixture'), widthPx: 640, heightPx: 640 };
      },
    },
  };
  t.mock.method(Module, '_load', function (request, parent, isMain) {
    const base = request.replace(/\\/gu, '/').split('/').at(-1).replace(/\.ts$/u, '');
    return Object.hasOwn(stubs, base)
      ? stubs[base]
      : originalLoad.call(this, request, parent, isMain);
  });

  // Load the real core and real resolver, replacing only their external data/render leaves.
  const material = require('../../apps/web/lib/qq-bot-material.ts');
  const source = require('../../apps/web/lib/material-transit-source.ts');
  const ids = require('../../apps/web/lib/material-template-ids.ts');
  const templateIds = [
    ids.BUS_STOP_TERMINAL_TEMPLATE_ID,
    ids.BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID,
    ids.BUS_STOP_OVERVIEW_TEMPLATE_ID,
    ids.BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID,
    ids.BUS_STOP_DETAIL_TEMPLATE_ID,
    ids.BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID,
  ];

  for (const [index, templateId] of templateIds.entries()) {
    await t.test(`cached ${templateId} avoids full station and overview reloads`, async () => {
      forbidSnapshotReads = false;
      const request = { kind: 'bus_stop', dataSource: 'server', templateId, seed: 'cache-test' };
      const first = await material.renderQqBotMaterial(request);
      if (index === 0) {
        assert.equal(counts.locations, 1, 'pool construction loads locations once');
        assert.equal(counts.overview, 1, 'pool construction captures one overview');
        assert.equal(
          counts.road,
          data.locations.length,
          'roads are matched only while building the pool',
        );
      }
      const before = snapshot(counts);
      forbidSnapshotReads = true;
      allowRouteMapReads = templateId === ids.BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID;
      const second = await material.renderQqBotMaterial(request);
      const reads = delta(counts, before);
      assert.equal(reads.overview, 0);
      assert.equal(reads.road, 0);
      assert.equal(reads.render, 1);
      // The horizontal directory still rebuilds its route-map context; keep that limit explicit.
      assert.equal(reads.locations, allowRouteMapReads ? 1 : 0);
      assert.equal(reads.markers, allowRouteMapReads ? 1 : 0);
      assert.equal(reads.profile, allowRouteMapReads ? 1 : 0);
      assert.deepEqual(
        second.input,
        first.input,
        'same seed and snapshot preserve all render fields',
      );
      t.diagnostic(JSON.stringify({ templateId, cachedReads: reads }));
    });
  }

  await t.test('optional context preserves the default workbench resolver result', async () => {
    forbidSnapshotReads = false;
    allowRouteMapReads = false;
    const stations = await source.listMaterialTransitStations({ overview: data.overview });
    const station = stations[0];
    const line = station.lines.find(
      (candidate) => candidate.isOriginAtStation && candidate.direction !== 'unknown',
    );
    assert.ok(line);
    const template = material.resolveQqBotMaterialTemplate(ids.BUS_STOP_TERMINAL_TEMPLATE_ID);
    const input = {
      stationMarkerId: station.markerId,
      direction: line.direction,
      lineIds: [line.id],
      terminalRole: 'origin',
      fields: template.fields,
    };
    const beforeDefault = snapshot(counts);
    locationDelayMs = 25;
    const startedAt = performance.now();
    const defaultResult = await source.resolveTransitStationMaterialInput(input);
    const defaultMs = performance.now() - startedAt;
    const defaultReads = delta(counts, beforeDefault);
    assert.equal(defaultReads.locations, 1);
    assert.equal(defaultReads.overview, 2);
    assert.equal(defaultReads.road, data.locations.length);

    forbidSnapshotReads = true;
    const beforeContext = snapshot(counts);
    const contextualResult = await source.resolveTransitStationMaterialInput(input, {
      stations,
      overview: data.overview,
    });
    assert.deepEqual(contextualResult, defaultResult);
    assert.deepEqual(delta(counts, beforeContext), {
      locations: 0,
      overview: 0,
      road: 0,
      markers: 0,
      profile: 0,
      render: 0,
    });
    t.diagnostic(
      JSON.stringify({
        defaultReads,
        simulatedLocationDelayMs: locationDelayMs,
        defaultMs: Math.round(defaultMs),
      }),
    );
  });
});
