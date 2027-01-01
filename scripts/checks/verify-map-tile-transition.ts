import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildTransitionTileUrl,
  removeLeavingTile,
  setTilePhase,
  tileReadyPhase,
  updateTileStack,
  type MapTile,
  type TileStack,
} from '../../apps/web/lib/map-tile-transition.ts';

const tile = (zoom: number, x: number, z = 0): MapTile => ({
  zoom,
  x,
  z,
  id: `${zoom}:${x}:${z}`,
  url: `/${zoom}/${x}/${z}`,
});

function visible(...tiles: MapTile[]): TileStack {
  return {
    current: tiles.map((tile) => ({ tile, phase: 'visible' })),
    backdrop: [],
    departing: [],
  };
}

test('放大：子图逐张淡入，最后一张完成前父图不消失，失败保留原图', () => {
  const parent = tile(-1, -1, -1);
  const sibling = tile(-1, 0, 0);
  const children = [tile(0, -2, -2), tile(0, -1, -2), tile(0, -2, -1), tile(0, -1, -1)];
  let stack = updateTileStack(visible(parent, sibling), children);
  assert.deepEqual(
    stack.backdrop.map((item) => item.tile),
    [parent],
  );
  assert.deepEqual(
    stack.departing.map((item) => [item.tile, item.phase]),
    [[sibling, 'leaving']],
  );
  for (const child of children.slice(0, 3)) {
    assert.equal(tileReadyPhase(false), 'fading');
    stack = setTilePhase(stack, child, 'visible');
  }
  const last = children[3];
  assert.equal(setTilePhase(stack, last, 'missing').backdrop.length, 1);
  stack = setTilePhase(stack, last, 'fading');
  assert.equal(stack.backdrop.length, 1);
  assert.equal(setTilePhase(stack, last, 'visible').backdrop.length, 0);
  assert.equal(stack.departing.length, 1);
  assert.equal(removeLeavingTile(stack, sibling).departing.length, 0);
});

test('缩小：按覆盖范围释放多张旧图，平移复用重叠网格', () => {
  const left = tile(0, 0);
  let stack = updateTileStack(visible(tile(1, 0), tile(1, 1), tile(1, 2)), [left, tile(0, 1)]);
  stack = setTilePhase(stack, left, 'visible');
  assert.deepEqual(
    stack.backdrop.map((item) => item.tile.x),
    [2],
  );
  assert.equal(tileReadyPhase(false), 'fading');
  stack = updateTileStack(stack, [tile(0, 1), tile(0, 2)]);
  assert.deepEqual(
    stack.current.map((item) => item.phase),
    ['pending', 'pending'],
  );
  assert.deepEqual(
    stack.departing.map((item) => [item.tile, item.phase]),
    [[left, 'leaving']],
  );
  assert.equal(updateTileStack(stack, [tile(0, 2)]).backdrop.length, 0);
});

test('快速跨级、反向缩放、迟到回调不会丢失旧图或重复挂载', () => {
  const original = tile(-2, 0);
  const intermediate = tile(-1, 0);
  let stack = updateTileStack(visible(original), [intermediate, tile(-1, 1)]);
  stack = setTilePhase(stack, intermediate, 'fading');
  stack = updateTileStack(stack, [tile(1, 0)]);
  assert.deepEqual(
    stack.backdrop.map((frame) => frame.tile),
    [original, intermediate],
  );
  stack = setTilePhase(stack, intermediate, 'visible');
  stack = updateTileStack(stack, [tile(-2, 0)]);
  assert.equal(stack.current[0].tile, original);
  assert.equal(stack.current[0].phase, 'fading');
  assert.deepEqual(
    stack.backdrop.map((frame) => frame.tile),
    [intermediate],
  );
  assert.equal(setTilePhase(stack, intermediate, 'missing'), stack);
  stack = setTilePhase(stack, original, 'visible');
  assert.equal(stack.backdrop.length, 0);
  const emptied = updateTileStack(stack, []);
  assert.deepEqual(emptied.current, []);
  assert.deepEqual(emptied.backdrop, []);
  assert.deepEqual(
    emptied.departing.map((frame) => [frame.tile, frame.phase]),
    [[original, 'leaving']],
  );
});

test('反向缩放：已缓存的旧层级重新淡入，旧图只在新图就绪后释放', () => {
  const coarse = tile(0, 0);
  const fine = tile(1, 0);
  // 新一级尚未加载时返回，应直接复用原图，不显示无垫底的淡化。
  const pending = updateTileStack(visible(coarse), [fine]);
  let back = updateTileStack(pending, [coarse]);
  assert.equal(back.current[0].phase, 'visible');
  assert.equal(back.backdrop.length, 0);

  // 上一级已显示后，已缓存的粗图需要重新挂载，就绪时仍以旧图垫底。
  let stack = updateTileStack(visible(coarse), [fine]);
  stack = setTilePhase(stack, fine, 'visible');
  assert.equal(stack.backdrop.length, 0);
  back = updateTileStack(stack, [coarse]);
  assert.equal(back.current[0].phase, 'pending');
  assert.equal(tileReadyPhase(false), 'fading');
  back = setTilePhase(back, coarse, 'fading');
  assert.equal(back.backdrop.length, 1);
  assert.equal(setTilePhase(back, coarse, 'visible').backdrop.length, 0);

  // 上一级正在淡入时立即反向缩放，保留粗图帧并重新从透明淡入，覆盖在当前旧图之上。
  const fadingFine = setTilePhase(updateTileStack(visible(coarse), [fine]), fine, 'fading');
  back = updateTileStack(fadingFine, [coarse]);
  assert.equal(back.current[0].tile, coarse);
  assert.equal(back.current[0].phase, 'fading');
  assert.deepEqual(
    back.backdrop.map((frame) => frame.tile),
    [fine],
  );
  back = setTilePhase(back, coarse, 'fading');
  assert.equal(back.backdrop.length, 1);
  back = setTilePhase(back, coarse, 'visible');
  assert.equal(back.backdrop.length, 0);
});

test('没有旧图垫底的新瓦片也淡入；移出的可见瓦片先淡出，完成后才移除', () => {
  const left = tile(0, 0);
  const center = tile(0, 1);
  const right = tile(0, 2);
  let stack = updateTileStack(visible(left, center), [center, right]);
  assert.deepEqual(
    stack.current.map((frame) => [frame.tile, frame.phase]),
    [
      [center, 'visible'],
      [right, 'pending'],
    ],
  );
  assert.deepEqual(
    stack.departing.map((frame) => [frame.tile, frame.phase]),
    [[left, 'leaving']],
  );
  assert.equal(tileReadyPhase(false), 'fading');
  stack = setTilePhase(stack, right, 'fading');
  assert.equal(stack.backdrop.length, 0);
  stack = setTilePhase(stack, right, 'visible');
  assert.equal(stack.current[1].phase, 'visible');
  assert.equal(stack.departing.length, 1);
  assert.equal(removeLeavingTile(stack, left).departing.length, 0);
});

test('淡出途中返回视野：取消移除并复用原帧重新淡入，快速缩放不丢退出层', () => {
  const left = tile(0, 0);
  const center = tile(0, 1);
  const right = tile(0, 2);
  let stack = updateTileStack(visible(left, center), [center, right]);
  stack = updateTileStack(stack, [left, center, right]);
  assert.equal(stack.current[0].tile, left);
  assert.equal(stack.current[0].phase, 'fading');
  assert.equal(stack.departing.length, 0);
  assert.equal(removeLeavingTile(stack, left), stack);

  stack = updateTileStack(visible(left, center), [center, right]);
  stack = updateTileStack(stack, [tile(-1, 0)]);
  assert.deepEqual(
    stack.departing.map((frame) => [frame.tile, frame.phase]),
    [[left, 'leaving']],
  );
});

test('减少动态效果：保留等待就绪的行为，但出现和消失都不淡入淡出', () => {
  const next = tile(2, 0);
  const stack = updateTileStack(visible(tile(0, 0)), [next], true);
  assert.equal(stack.current[0].phase, 'pending');
  assert.equal(stack.backdrop.length, 1);
  assert.equal(tileReadyPhase(true), 'visible');
  assert.equal(tileReadyPhase(false), 'fading');

  const panned = updateTileStack(visible(tile(0, 0), tile(0, 1)), [tile(0, 1)], true);
  assert.deepEqual(
    panned.current.map((frame) => frame.phase),
    ['visible'],
  );
  assert.equal(panned.departing.length, 0);
});

test('只有普通代理瓦片请求显式缺图信号，静态及历史模板保持不变', () => {
  const proxy = '/app/api/map/tile-proxy?source=fresh-http&z={z}&x={x}&y={y}';
  assert.equal(
    buildTransitionTileUrl(proxy, -1, 2, 3),
    '/app/api/map/tile-proxy?source=fresh-http&z=-1&x=2&y=3&empty=error',
  );
  assert.equal(buildTransitionTileUrl('/{xd}/{yd}/{x}/{y}', 0, -1, -11), '/-1/-2/-1/-11');
  const history = '/api/map/tile-proxy?version=v1&x={x}';
  assert.equal(buildTransitionTileUrl(history, 1, 2, 3), '/api/map/tile-proxy?version=v1&x=2');
});
