import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { MapSignageSnapshot, MapDirectionSignKind } from '../../packages/contracts/src';
import { ldGuideLayouts, mapSignageUpdateSchema } from '../../packages/schemas/src/map-signage';
import { decodeSignalPages, previewSignageImport } from '../../apps/web/lib/map-signage-import';
import { buildMapSignIndex, getNearbyMapSigns } from '../../apps/web/lib/map-signage-renderer';
import {
  addDraftMapSignageAsset,
  filterPublishedMapSignageSnapshot,
  readMapSignageSnapshot,
  replaceMapSignageSnapshot,
  resolveMapSignageWriteResult,
} from '../../apps/web/lib/map-signage-store';

const worldId = 'test-overworld';
const now = '2026-12-27T00:00:00.000Z';
const license = {
  licenseName: 'test fixtures only',
  licenseUrl: 'https://example.org/rights',
  rightsConfirmed: true,
  attribution: 'fixture',
};
const base = { format: 'yct.facilities.v1', worldId, dimension: 'minecraft:overworld', license };
const signs = { ...base, moduleId: 'LDSign', moduleVersion: '1.22.14' };
const signals = { ...base, moduleId: 'LDSignal', moduleVersion: '1.6.7' as const };
const station = {
  type: 'bus',
  sourceRecordId: 'stop-1',
  title: '测试站',
  assetId: 'bus',
  backAssetId: 'rear',
  base: [2, 64, -1],
  groundY: 64,
  dir: 1,
  widthBlocks: 1,
  layers: [
    [2, 1],
    [3, 0],
    [4, 2],
  ],
  head: 8,
};
const services = [
  ['0123456789abcdef', 2, false],
  ['fedcba9876543210', 0, true],
];
const busIndex = {
  slots: [
    ['', []],
    ['测试站', services, 'intercity'],
  ],
  owners: [
    [0, 0, 0],
    [2, 3, 4],
  ],
  panels: [
    [0, 0, 0],
    [1, 0, 2],
  ],
  heads: [0, 8],
  active: [0, 1],
};
const guide = {
  type: 'guide',
  sourceRecordId: 'g-1',
  title: '测试路口',
  assetId: 'guide',
  anchor: [-5, 68, 12],
  groundY: 64,
  row: ['1', ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'], 0, 0, 16],
};
const busBundle = { ...signs, busIndex, records: [station] };
const fixture = (id: string, kind: MapDirectionSignKind, hex: string) => ({
  id,
  kind,
  title: id,
  pixelWidth: 256,
  pixelHeight: 128,
  sha256: hex.repeat(64),
  imageUrl: `/api/map/signage-images/${hex.repeat(24)}.png`,
  status: 'draft' as const,
  createdBy: 'test',
  updatedBy: 'test',
  createdAt: now,
  updatedAt: now,
});
const current: MapSignageSnapshot = {
  revision: 8,
  placements: [],
  junctions: [],
  assets: [
    fixture('bus', 'bus_stop', '1'),
    fixture('rear', 'bus_stop', '2'),
    fixture('guide', 'road_guide', '3'),
    fixture('exit', 'exit_direction', '4'),
    fixture('place', 'place_direction', '5'),
    fixture('light', 'traffic_signal', '6'),
  ],
};
const preview = (input: unknown) => previewSignageImport(input, current, worldId).drafts;

test('LDSign: 54 templates + four legacy IDs, anchor vs centered carrier and bit 29 exit boards', () => {
  assert.equal(Object.keys(ldGuideLayouts).length, 58);
  const [g] = preview({ ...signs, records: [guide] });
  assert.deepEqual(
    [g.x, g.y, g.z, g.widthBlocks, g.heightBlocks, g.yawDegrees, g.status],
    [-7, 69.5, 12.5, 6, 3, 0, 'draft'],
  );
  assert.equal(g.source?.type, 'guide');
  const from = (row: unknown[], assetId = 'guide') =>
    preview({ ...signs, records: [{ ...guide, assetId, row }] })[0]!;
  const small = from(['5', ['008'], 3, 3, 16]);
  assert.deepEqual(
    [small.widthBlocks, small.heightBlocks, small.x, small.y, small.z, small.yawDegrees],
    [1.875, 0.9375, -4.5, 68.5, 12.5, 90],
  );
  const wall = from(['33', ['A', 'B'], 0, 1, 8], 'place');
  assert.deepEqual([wall.z, wall.yawDegrees, wall.mountKind], [14, 270, 'wall']);
  const exit = from(['43', ['a', 'b', 'c', 'd', 'e'], 1, 2, 16, 1 << 29], 'exit');
  assert.deepEqual([exit.yawDegrees, exit.heightBlocks, exit.y], [180, 2, 69]);
  assert.equal(from(['43', ['a', 'b', 'c', 'd', 'e'], 1, 2, 16, 0], 'exit').heightBlocks, 3);
  assert.throws(() => from(['unknown', ['a'], 1, 2, 16]));
  assert.throws(() => from(['5', ['008'], 3, 4, 16]));
  assert.throws(() => from(['5', ['008'], 3, 0, 4]));
});

test('LDSign: bus identity requires the three ordered pairs and matching head, never a POI guess', () => {
  const [p] = preview(busBundle);
  assert.deepEqual(
    [p.x, p.y, p.z, p.yawDegrees, p.heightBlocks, p.backAssetId, p.markerId],
    [2.5, 66.5, -0.5, 270, 5, 'rear', undefined],
  );
  const s = p.source;
  assert.ok(s?.type === 'bus' && s.intercity);
  assert.deepEqual(
    s.services.map((v) => [v.routeKey, v.stopIndex, v.origin]),
    services,
  );
  for (const patch of [
    { head: 7 },
    {
      layers: [
        [2, 2],
        [3, 0],
        [4, 2],
      ],
    },
    { backAssetId: 'light' },
    { backAssetId: 'missing' },
  ]) {
    assert.throws(() => preview({ ...busBundle, records: [{ ...station, ...patch }] }));
  }
  assert.throws(() => preview({ ...busBundle, busIndex: { ...busIndex, active: [0] } }));
  assert.throws(() =>
    preview({
      ...busBundle,
      busIndex: {
        ...busIndex,
        slots: [
          ['', []],
          ['s', [...services, services[0]], 'intercity'],
        ],
      },
    }),
  );
});

// Reference vectors packed according to the two released BP/scripts/main.js layout() implementations.
// Section -1,4,2 slot 291 = block (-13,65,34), not the LDSign subchunk order.
const pages = (layout: string, large = 0, solar = false) => ({
  'ls1:minecraft:overworld:-1,4,2': JSON.stringify([
    [layout],
    { '291': [0, '35 GRGGRRRR', 0, 0, true, large, ...(solar ? [1] : [])] },
  ]),
});
const lamp = {
  type: 'signal',
  sourceRecordId: 's-1',
  assetId: 'light',
  title: '静态设备',
  groundY: 64,
  block: [-11, 70, 31],
  blockId: 'lds:through',
  facing: 'east',
  size: [0.75, 1.875],
};
test('LDSignal: narrow, !, ?, ~ and # records, signed coordinates and large boxes', () => {
  for (const [layout, large, key, blockId, channel, pole] of [
    ['2g3mt4p', 0, '-11,70,31', 'lds:through', 'E', 7],
    ['!06ul4puz', 0, '-12,67,37', 'lds:bike_left', 'C', 55],
    ['?0q5lw7vr', 1, '-15,68,30', 'lds:tram', 'B', 11],
    ['~0aydeg6b020b6qwagf', 0, '-11,70,31', 'lds:ped', 'D', 3],
    ['#12may5oj02111y0o3j', 1, '-15,68,30', 'lds:ped_column', 'H', 11],
  ] as const) {
    const m = decodeSignalPages({ ...signals, pages: pages(layout, large) });
    assert.equal(m.size, 2);
    assert.deepEqual(m.get(key), { blockId, channel, pole });
    assert.equal(m.get('-13,65,34')?.blockId, large ? 'lds:large_box' : 'lds:box');
  }
  const [p] = preview({
    ...signals,
    moduleVersion: '1.4.4',
    pages: pages('2g3mt4p'),
    records: [lamp],
  });
  assert.deepEqual([p.x, p.y, p.z, p.yawDegrees, p.status], [-10.5, 70.5, 31.5, 90, 'draft']);
  assert.ok(p.source?.type === 'signal' && p.source.channel === 'E');
  assert.doesNotMatch(JSON.stringify(p), /GRGGRRRR|ls1:|pattern|offset|phase/);
  assert.equal(
    decodeSignalPages({ ...signals, pages: pages('', 0, true) }).get('-13,65,34')?.blockId,
    'lds:solar',
  );
});

test('LDSignal: invalid equipment, dimensions, prefixes, sections and truncated records fail closed', () => {
  const data = { ...signals, pages: pages('2g3mt4p'), records: [lamp] };
  for (const patch of [
    { records: [{ ...lamp, blockId: 'lds:left' }] },
    { records: [{ ...lamp, block: [2, 0, 3] }] },
    { records: [{ ...lamp, phase: 'green' }] },
    { moduleVersion: '1.4.4', pages: pages('~0aydeg6b020b6qwagf') },
    { pages: { 'ls1:minecraft:nether:-1,4,2': '[[],{}]' } },
    ...['!12', '~0aydeg6b0', '2g3mt4!', 'zzzzzzz', '2g3mt4p2g3mt4p'].map((layout) => ({
      pages: pages(layout),
    })),
  ])
    assert.throws(() => preview({ ...data, ...patch }));
});

test('preview rejects unsupported sources, unconfirmed rights, duplicates and arbitrary URLs', () => {
  for (const patch of [
    { license: { ...license, rightsConfirmed: false } },
    { license: { ...license, licenseUrl: 'file:///not-allowed' } },
    { dimension: 'minecraft:nether' },
    { worldId: 'other' },
    { moduleVersion: '1.23.0' },
    { records: [station, station] },
    { records: [station, { ...station, sourceRecordId: 'different' }] },
    { records: [{ ...station, status: 'published' }] },
    { records: [{ ...station, imageUrl: 'https://example.org/1.png' }] },
  ])
    assert.throws(() => preview({ ...busBundle, ...patch }));
  const drafts = preview(busBundle);
  assert.equal(current.placements.length, 0);
  assert.throws(
    () => previewSignageImport(busBundle, { ...current, placements: drafts }, worldId),
    /重复/,
  );
});

function save(snapshot: MapSignageSnapshot, placements: MapSignageSnapshot['placements']) {
  const update = mapSignageUpdateSchema.parse({
    ...snapshot,
    baseRevision: snapshot.revision,
    placements,
  });
  return resolveMapSignageWriteResult({ current: snapshot, update, actorId: 'tester', now });
}
test('save draft → review → publish both faces → near-world index → revoke; imported identity is immutable', () => {
  const [p] = preview(busBundle);
  assert.equal(save(current, [{ ...p, status: 'published' }]).ok, false);
  const first = save(current, [p]);
  assert.ok(first.ok);
  const s = first.snapshot;
  assert.equal(s.placements[0]?.createdBy, 'tester');
  assert.equal(filterPublishedMapSignageSnapshot(s).placements.length, 0);
  for (const change of [
    { source: undefined },
    { source: { ...p.source, attribution: 'other' } },
    { assetId: 'rear' },
    { backAssetId: undefined },
    { worldId: 'other' },
  ])
    assert.equal(save(s, [{ ...p, ...change }]).ok, false);
  const published = save(s, [{ ...p, status: 'published' }]);
  assert.ok(published.ok);
  const snapshot = structuredClone(published.snapshot);
  snapshot.assets[0]!.status = 'published';
  assert.equal(filterPublishedMapSignageSnapshot(snapshot).placements.length, 0);
  snapshot.assets[1]!.status = 'published';
  const live = filterPublishedMapSignageSnapshot(snapshot);
  const nearby = getNearbyMapSigns(buildMapSignIndex(live, worldId), {
    x: 2,
    z: -1,
    flat: false,
    distance: 60,
  });
  assert.equal(nearby.size, 1);
  snapshot.assets[1]!.status = 'archived';
  assert.equal(filterPublishedMapSignageSnapshot(snapshot).placements.length, 0);
});

test('the documented examples require confirmation and preview against matching fixture assets', async () => {
  const documentation = await readFile(
    new URL('../../docs/MAP_SIGNAGE_IMPLEMENTATION.md', import.meta.url),
    'utf8',
  );
  const examples = [...documentation.matchAll(/```json\s*([\s\S]*?)```/g)].map((match) =>
    JSON.parse(match[1]!),
  );
  assert.equal(examples.length, 2);
  const types = examples.flatMap((sample) => {
    assert.throws(() => previewSignageImport(sample, current, sample.worldId));
    sample.license.rightsConfirmed = true;
    return previewSignageImport(sample, current, sample.worldId).drafts.map((p) => p.source?.type);
  });
  assert.deepEqual(types, ['guide', 'bus', 'signal']);
});

test('disk: concurrent uploads serialize, one revision wins, corrupt storage is never silently reset', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'yct-module-test-'));
  const store = path.join(dir, 'snapshot.json');
  const before = process.env.YCT_MAP_SIGNAGE_STORE_PATH;
  process.env.YCT_MAP_SIGNAGE_STORE_PATH = store;
  try {
    await Promise.all(
      current.assets.map((a) => addDraftMapSignageAsset({ ...a, actorId: 'tester' })),
    );
    const snapshot = await readMapSignageSnapshot();
    assert.equal(snapshot.revision, current.assets.length);
    const update = { ...snapshot, baseRevision: snapshot.revision };
    const results = await Promise.all(
      ['one', 'two'].map((actorId) => replaceMapSignageSnapshot({ actorId, update })),
    );
    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.equal(
      results.some((r) => !r.ok && r.reason === 'revision_conflict'),
      true,
    );
    await writeFile(store, '{broken');
    await assert.rejects(addDraftMapSignageAsset({ ...current.assets[0]!, actorId: 'tester' }));
    assert.equal(await readFile(store, 'utf8'), '{broken');
  } finally {
    if (before === undefined) delete process.env.YCT_MAP_SIGNAGE_STORE_PATH;
    else process.env.YCT_MAP_SIGNAGE_STORE_PATH = before;
    assert.equal(path.dirname(dir), path.resolve(tmpdir()));
    assert.ok(path.basename(dir).startsWith('yct-module-test-'));
    await rm(dir, { recursive: true, force: true });
  }
});
