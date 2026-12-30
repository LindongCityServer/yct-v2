import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  loadLegacyStationDetails,
  loadLineMarkers,
  loadLineProfile,
  loadLineRevision,
  loadLineTiles,
} from '../../apps/web/lib/line-editor-loader';

test('只请求指定版本，地图挂起时仍可取得工作台核心数据；离开后能取消请求', async (t) => {
  const controller = new AbortController();
  const revisionId = 'rev:/+ 1';
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', (path: string, init: RequestInit) => {
    paths.push(path);
    assert.equal(init.cache, 'no-store');
    if (path.includes('/datasets?')) {
      assert.equal(
        new URL(path, 'https://example.invalid').searchParams.get('editorRevisionId'),
        revisionId,
      );
      return Response.json({ revision: { revisionId, stations: [], lines: [] } });
    }
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  });
  const markers = loadLineMarkers(controller.signal);
  const tiles = loadLineTiles(controller.signal);
  const revision = await loadLineRevision(revisionId, controller.signal);
  assert.equal(revision.revisionId, revisionId);
  assert.equal(paths.length, 3);
  assert.ok(paths.some((path) => path.endsWith('/api/map/markers?view=editor')));
  controller.abort();
  await Promise.all([
    assert.rejects(markers, { name: 'AbortError' }),
    assert.rejects(tiles, { name: 'AbortError' }),
  ]);
});

test('拒绝缺失空间参数、降级标记、错误版本及无效底图，并保留服务端错误', async (t) => {
  const { signal } = new AbortController();
  const responses = [
    Response.json({ profile: { worldId: 'demo' } }),
    Response.json({ partial: true, snapshot: { markers: [] } }),
    Response.json({ revision: { revisionId: 'old' } }),
    Response.json({ items: [] }),
    Response.json({ message: '请先登录' }, { status: 401 }),
  ];
  t.mock.method(globalThis, 'fetch', () => responses.shift());
  await assert.rejects(loadLineProfile(signal), /空间配置不完整/);
  await assert.rejects(loadLineMarkers(signal), /地图标记不完整/);
  await assert.rejects(loadLineRevision('current', signal), /版本读取失败/);
  await assert.rejects(loadLineTiles(signal), /暂无可用底图/);
  await assert.rejects(loadLineRevision('current', signal), /请先登录/);
});

test('辅助图层可独立取得，零容差有效，站内设施不请求全部数据版本', async (t) => {
  const { signal } = new AbortController();
  const profile = {
    worldId: 'world',
    defaultY: 64,
    verticalTolerance: 0,
    roadTiming: { junctionSnapTolerance: 0 },
  };
  t.mock.method(globalThis, 'fetch', (path: string) => {
    if (path.endsWith('/spatial-profile')) return Response.json({ profile });
    if (path.endsWith('/markers?view=editor'))
      return Response.json({ snapshot: { markers: [{ id: 'point' }] } });
    if (path.endsWith('/tile-providers'))
      return Response.json({
        items: [{ sourceKind: 'safe-https-static', tileTemplate: '/tiles' }],
      });
    assert.ok(path.endsWith('/datasets?editorLegacyDetails=1'));
    return Response.json({ items: [{ stationName: '测试站' }] });
  });
  assert.deepEqual(await loadLineProfile(signal), profile);
  assert.equal((await loadLineMarkers(signal)).markers[0]?.id, 'point');
  assert.equal((await loadLineTiles(signal)).tileTemplate, '/tiles');
  assert.equal((await loadLegacyStationDetails(signal))[0]?.stationName, '测试站');
});
