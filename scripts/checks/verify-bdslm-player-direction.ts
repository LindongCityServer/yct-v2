import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { BdslmMarkerProvider } from '../../packages/adapters/src/marker-provider';
import { buildLiveLocation } from '../../apps/web/lib/map-navigation/live-location';
import {
  mergePlayerLocationObservation,
  readPlayerLocationSnapshot,
} from '../../apps/web/lib/player-location-store';

const provider = () =>
  new BdslmMarkerProvider({
    id: 'test',
    name: 'test',
    baseUrl: 'http://bdslm.example:19136',
  });

test('BDSLM_JS preserves independent rotation and converts cardinal directions', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return Response.json({
      playerMarkers: [
        { x: 10, z: 20, text: 'North', imageRotation: 0 },
        { x: 10, z: 20, text: 'East', imageRotation: Math.PI / 2 },
        { x: 10, z: 20, text: 'South', imageRotation: Math.PI },
        { x: 10, z: 20, text: 'West', imageRotation: Math.PI * 1.5 },
        { x: 10, z: 20, text: 'Invalid', imageRotation: true },
        { x: 10, z: 20, text: 'Missing' },
        null,
        { x: 'invalid', z: 20, text: 'Bad coordinate' },
      ],
    });
  }) as typeof fetch;
  try {
    const snapshot = await provider().fetchMarkers('default');
    assert.deepEqual(calls, ['http://bdslm.example:19136/api/map/getPlayerMarkers']);
    assert.equal(snapshot.markers.length, 6);
    assert.deepEqual(
      snapshot.markers.map((marker) => marker.playerLocation?.heading),
      [0, -90, -180, 90, undefined, undefined],
    );
    assert.equal(snapshot.markers[1]?.playerLocation?.rotationRadians, Math.PI / 2);
    assert.equal(snapshot.markers[4]?.playerLocation?.rotationRadians, undefined);
  } finally {
    globalThis.fetch = original;
  }
});

test('legacy BDSLM falls back on missing route and keeps markers without heading', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return calls.length === 1
      ? new Response('', { status: 404 })
      : Response.json([{ text: 'Legacy', x: 3, z: 4 }]);
  }) as typeof fetch;
  try {
    const snapshot = await provider().fetchMarkers('default');
    assert.deepEqual(calls, [
      'http://bdslm.example:19136/api/map/getPlayerMarkers',
      'http://bdslm.example:19136/api/getPlayerMarkers',
    ]);
    assert.equal(snapshot.markers[0]?.label, 'Legacy');
    assert.equal(snapshot.markers[0]?.playerLocation?.heading, undefined);
    await provider().fetchMarkers('default');
    assert.equal(calls.length, 3);
    assert.equal(
      calls[2],
      'http://bdslm.example:19136/api/getPlayerMarkers',
      'a known legacy source should skip repeated capability failures',
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('malformed response fails and a valid empty response never falls back to stale legacy data', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => Response.json({ error: 'bad payload' })) as typeof fetch;
    await assert.rejects(() => provider().fetchMarkers('default'), /unsupported format/);
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return Response.json({ playerMarkers: [] });
    }) as typeof fetch;
    assert.deepEqual((await provider().fetchMarkers('default')).markers, []);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test('in-place turning persists without location events and offline/stale fixes omit live heading', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'yct-facing-'));
  const previousStore = process.env.YCT_PLAYER_LOCATION_STORE_PATH;
  process.env.YCT_PLAYER_LOCATION_STORE_PATH = path.join(temporary, 'players.json');
  const now = Date.now();
  const firstAt = new Date(now - 1_000).toISOString();
  const secondAt = new Date(now).toISOString();
  try {
    await mergePlayerLocationObservation({
      observedAt: firstAt,
      latencyMs: 10,
      locations: [{ playerName: 'Alice', x: 1, z: 2, heading: 0, rotationRadians: 0 }],
    });
    const turned = await mergePlayerLocationObservation({
      observedAt: secondAt,
      latencyMs: 10,
      locations: [{ playerName: 'Alice', x: 1, z: 2, heading: -90, rotationRadians: Math.PI / 2 }],
    });
    assert.equal(turned.changed, false, 'turning should not publish position/presence changes');
    const record = (await readPlayerLocationSnapshot()).locations[0]!;
    assert.equal(record.heading, -90);
    assert.equal(record.rotationRadians, Math.PI / 2);
    const live = (overrides = {}) =>
      buildLiveLocation({
        playerName: 'Alice',
        locations: [record],
        sourceStatus: 'ready',
        nowMs: now,
        freshness: { warnAfterMs: 20_000, staleAfterMs: 30_000 },
        ...overrides,
      });
    assert.equal(live().heading, -90);
    assert.equal(live({ nowMs: now + 30_001 }).heading, undefined);
    assert.equal(live({ sourceStatus: 'unavailable' }).heading, undefined);
    assert.equal(live({ locations: [{ ...record, presence: 'offline' }] }).heading, undefined);
    await mergePlayerLocationObservation({
      observedAt: new Date(now + 1_000).toISOString(),
      latencyMs: 10,
      locations: [{ playerName: 'Alice', x: 1, z: 2 }],
    });
    assert.equal(
      (await readPlayerLocationSnapshot()).locations[0]?.heading,
      undefined,
      'a source without rotation must clear the previous heading',
    );
    const beforeMetadata = await readPlayerLocationSnapshot();
    const metadataOnly = await mergePlayerLocationObservation({
      observedAt: new Date(now + 2_000).toISOString(),
      latencyMs: 10,
      metadataWriteIntervalMs: 5_000,
      locations: [{ playerName: 'Alice', x: 1, z: 2, heading: 90, rotationRadians: Math.PI * 1.5 }],
    });
    assert.equal(metadataOnly.snapshot.locations[0]?.heading, 90, 'return the latest heading');
    assert.equal(
      (await readPlayerLocationSnapshot()).revision,
      beforeMetadata.revision,
      'coalesce metadata-only disk writes',
    );
  } finally {
    if (previousStore === undefined) delete process.env.YCT_PLAYER_LOCATION_STORE_PATH;
    else process.env.YCT_PLAYER_LOCATION_STORE_PATH = previousStore;
    await rm(temporary, { recursive: true, force: true });
  }
});
