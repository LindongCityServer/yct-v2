import assert from 'node:assert/strict';
import test from 'node:test';
import type { MapSignageSnapshot } from '../../packages/contracts/src';
import { auditId, parseGuideAudit, previewGuideAudit } from '../../apps/web/lib/map-signage-audit';
import { mapSignageUpdateSchema } from '../../packages/schemas/src/map-signage';

const worldId = 'test-world';
const now = '2026-12-27T08:00:00.000Z';
const snapshot: MapSignageSnapshot = {
  revision: 7,
  junctions: [],
  placements: [],
  assets: ['front', 'back'].map((id, i) => ({
    id,
    kind: 'road_guide',
    title: `牌面 ${id}`,
    status: 'draft',
    createdBy: 'test',
    updatedBy: 'test',
    createdAt: now,
    updatedAt: now,
    pixelWidth: 192,
    pixelHeight: 128,
    sha256: String(i).repeat(64),
    imageUrl: `/api/map/signage-images/${String(i).repeat(24)}.png`,
  })),
};
const selection = {
  id: 'gb:0:-6:67:15',
  moduleVersion: '1.22.17',
  assetId: 'front',
  groundY: 64,
  license: {
    licenseName: 'test',
    licenseUrl: 'https://example.org/license',
    attribution: 'demo',
    rightsConfirmed: true,
  },
};
const row = ['1', ['北站', '南桥', '公园', '中街', '北', '', '', '', '', '', ''], 0, 0, 16];
const at = [0, -6, 67, 15],
  other = [0, 99, 70, 20];
const entry = ['固化', 42, at, row],
  second = ['固化', 42, other, row];
const report = (signs: unknown[], errors: unknown[] = []) =>
  parseGuideAudit({ active: 3, signs, errors });

test('gb_city: 仅保留有坐标的主世界固化记录，不把同槽的不同原点合并', () => {
  const result = report([
    entry,
    second,
    ['预览', 0, at, row],
    ['索引', 42, null, row],
    ['固化', 42, null, row],
    ['固化', 42, [1, -6, 67, 15], row],
    ['固化', 42, [0, 3.5, 65, 3], row],
    ['固化', 50, other.slice(0, 2), row],
  ]);
  assert.deepEqual(result.skipped, {
    preview: 1,
    index: 2,
    otherDimension: 1,
    invalid: 2,
    duplicate: 0,
    affected: 0,
  });
  assert.deepEqual(result.signs.map(auditId), [selection.id, 'gb:0:99:70:20']);
  const { drafts } = previewGuideAudit(result, selection, snapshot, worldId);
  assert.equal(drafts.length, 1);
  const p = drafts[0]!;
  assert.equal(p.source?.type, 'guide');
  assert.deepEqual(
    [p.id, p.assetId, p.title, p.x, p.y, p.z, p.groundY, p.status],
    ['module:LDSign:gb:0:-6:67:15', 'front', '牌面 front', -8, 68.5, 15.5, 64, 'draft'],
  );
  assert.equal(snapshot.placements.length, 0);
  assert.throws(
    () => previewGuideAudit(result, selection, { ...snapshot, placements: drafts }, worldId),
    /重复/,
  );
});

test('gb_city: 缺块精确拦截原点，索引与贴图异常隔离整个槽位，重复原点两条都不选', () => {
  const missing = report([entry, second], [['固化缺块', 42, at]]);
  assert.equal(missing.errors, 1);
  assert.equal(missing.skipped.affected, 1);
  assert.throws(() => previewGuideAudit(missing, selection, snapshot, worldId));
  assert.equal(missing.signs[0]?.origin[1], 99);
  for (const issue of [
    ['索引不一致', 42],
    ['异常贴图', 42, 'private path'],
    ['多余槽位', 42],
    ['失效槽位', 42, at],
  ]) {
    assert.equal(report([entry, second], [issue]).signs.length, 0);
  }
  assert.equal(report([entry, ['固化', 43, at, row]]).skipped.duplicate, 2);
  assert.equal(
    report([entry, ['固化', 42, other, ['6', ['别的牌'], 0, 0, 16]]]).skipped.affected,
    2,
  );
  assert.throws(() => report([entry], [['未知异常', 42]]));
  assert.throws(() => report([entry], [['固化缺块', 42]]));
  assert.throws(() => parseGuideAudit({ signs: [entry] }));
  assert.throws(() => report(Array(10001).fill(entry)));
  assert.throws(() => report([entry], Array(10001).fill(['多余槽位', 88])));
});

test('gb_city: 选中和上传授权均须显式校验，不补推地面和背面，拒绝不同版本', () => {
  const dual = [
    'AJ',
    ['前街', '', '东'],
    5,
    1,
    16,
    0,
    null,
    { name: '样牌', size: '4×2', back: ['后街', '', '西'] },
  ];
  const result = report([['固化', 1, at, dual]]);
  const valid = { ...selection, backAssetId: 'back' };
  const [p] = previewGuideAudit(result, valid, snapshot, worldId).drafts;
  assert.deepEqual([p?.widthBlocks, p?.heightBlocks, p?.backAssetId], [4, 2, 'back']);
  for (const patch of [
    { id: 'other' },
    { assetId: 'unknown' },
    { backAssetId: undefined },
    { backAssetId: 'unknown' },
    { groundY: undefined },
    { groundY: 80 },
    { moduleVersion: '1.22.14' },
    { moduleVersion: '1.22.18' },
    { license: { ...valid.license, rightsConfirmed: false } },
    { license: { ...valid.license, licenseUrl: 'http://example.org/' } },
  ]) {
    assert.throws(() =>
      previewGuideAudit(result, { ...valid, ...patch } as typeof valid, snapshot, worldId),
    );
  }
  const archived = {
    ...snapshot,
    assets: snapshot.assets.map((a) => ({ ...a, status: 'archived' as const })),
  };
  assert.throws(() => previewGuideAudit(result, valid, archived, worldId));
});

test('路口 groundY 写入和旧快照均可解析，非法高度不能提交', () => {
  const junction = {
    id: 'cross',
    title: '校准路口',
    x: 1,
    z: 2,
    worldId,
    approaches: [
      {
        id: 'north',
        headingDegrees: 0,
        roadMarkerId: 'road',
        lanes: [{ id: 'a', movements: ['straight'] }],
      },
    ],
  };
  const update = (groundY?: number) =>
    mapSignageUpdateSchema.parse({
      baseRevision: 1,
      assets: [],
      placements: [],
      junctions: [{ ...junction, groundY }],
    });
  assert.equal(update(64.5).junctions[0]?.groundY, 64.5);
  assert.equal(update().junctions[0]?.groundY, undefined);
  for (const y of [NaN, Infinity, 4097, -4097]) assert.throws(() => update(y));
});
