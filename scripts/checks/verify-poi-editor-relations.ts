import assert from 'node:assert/strict';
import test from 'node:test';
import type { MapMarkerSnapshot, PoiSubmission } from '@yct/contracts';
import {
  changePoiOwner,
  mergeEditablePoiMarkers,
  poiAncestorIds,
  selectedPoiChildren,
  wouldCreatePoiCycle,
} from '../../apps/web/lib/poi-editor-relations';
import { createPoiDuplicateCheck } from '../../apps/web/lib/poi-duplicate-check';

type Marker = MapMarkerSnapshot['markers'][number];
function point(id: string, x = 0): Marker {
  return {
    id,
    label: '商店',
    categoryId: 'shop',
    geometry: { type: 'Point', coordinates: [x, 0] },
  };
}
const item = { ...point('s'), title: '商店', status: 'pending_review' } as PoiSubmission;
const check = (markers: Marker[]) =>
  createPoiDuplicateCheck(markers, (g) => (g.type === 'Point' ? g.coordinates : null));

test('管理员投稿覆盖旧缓存、保留草稿与区域、过滤临时车站', () => {
  const m = mergeEditablePoiMarkers(
    [point('poi-s'), point('transit-station-temp')],
    [{ ...item, status: 'draft', parentMarkerId: 'p', boundRegionMarkerIds: ['p', 'r'] }],
  );
  assert.equal(m.length, 1);
  assert.deepEqual(selectedPoiChildren(m, 'p', new Map()), ['poi-s']);
  assert.deepEqual(selectedPoiChildren(m, 'r', new Map()), ['poi-s']);
  assert.deepEqual(selectedPoiChildren(mergeEditablePoiMarkers(m, [item]), 'p', new Map()), []);
});

test('延迟读到的关系不会被误删；增删不波及其他归属', () => {
  const changes = new Map([
    ['old', false],
    ['new', true],
  ]);
  const late = { ...point('late'), boundRegionMarkerIds: ['p'] };
  assert.deepEqual(
    selectedPoiChildren([late, { ...point('old'), parentMarkerId: 'p' }], 'p', changes),
    ['late', 'new'],
  );
  assert.deepEqual(
    changePoiOwner({ parentMarkerId: 'other', boundRegionMarkerIds: ['r'] }, 'p', true, true),
    { parentMarkerId: 'other', boundRegionMarkerIds: ['r', 'p'] },
  );
  assert.deepEqual(
    changePoiOwner({ parentMarkerId: 'other', boundRegionMarkerIds: ['r', 'p'] }, 'p', false, true),
    { parentMarkerId: 'other', boundRegionMarkerIds: ['r'] },
  );
  assert.deepEqual(
    changePoiOwner({ parentMarkerId: 'p', boundRegionMarkerIds: ['r', 'p'] }, 'p', false, true),
    { parentMarkerId: '', boundRegionMarkerIds: ['r'] },
  );
});

test('跨父地点和绑定区域检查祖先，历史环不会无限遍历', () => {
  const markers = [
    { ...point('p'), parentMarkerId: 'a' },
    { ...point('a'), boundRegionMarkerIds: ['r', 'p'] },
  ];
  assert.deepEqual(poiAncestorIds(markers, 'p'), new Set(['p', 'a', 'r']));
});

test('同一次编辑中修改上级与子地点，写入前拒绝组合产生的新循环', () => {
  const markers = [point('p'), { ...point('a'), boundRegionMarkerIds: ['r'] }, point('r')];
  assert.equal(
    wouldCreatePoiCycle(markers, 'p', { parentMarkerId: 'a' }, new Map([['r', true]])),
    true,
  );
  assert.equal(wouldCreatePoiCycle(markers, 'p', { boundRegionMarkerIds: ['p'] }, new Map()), true);
  assert.equal(
    wouldCreatePoiCycle(markers, 'p', { parentMarkerId: 'r' }, new Map([['a', true]])),
    false,
  );
  assert.equal(wouldCreatePoiCycle(markers, 'r', { parentMarkerId: 'a' }, new Map()), true);
});

test('查重排除纯近邻、远处同名、其他楼层、道路、自己和已有关系', () => {
  const hints = check([
    point('poi-s'),
    point('d', 30),
    { ...point('near'), label: '餐厅' },
    point('far', 500),
    { ...point('up'), floorLabel: '2F' },
    { ...point('road'), categoryId: 'road' },
    { ...point('child'), boundRegionMarkerIds: ['poi-s'] },
    point('area'),
  ])({ ...item, floorLabel: '1F', boundRegionMarkerIds: ['area'] }, []);
  assert.deepEqual(
    hints.map((h) => h.marker.id),
    ['d'],
  );
});

test('忽略项退出警告，待合并即使已移走仍可见、可重置', () => {
  const find = check([point('d')]);
  const decisions = [
    { markerId: 'd', decision: 'ignored' as const },
    { markerId: 'lost', decision: 'duplicate' as const },
  ];
  assert.deepEqual(
    find(item, decisions).map((h) => h.marker.id),
    ['lost'],
  );
  assert.equal(find(item, decisions, true).length, 2);
  assert.equal(find({ ...item, status: 'published' }, []).length, 0);
  assert.equal(find({ ...item, status: 'published' }, [], true).length, 1);
});
