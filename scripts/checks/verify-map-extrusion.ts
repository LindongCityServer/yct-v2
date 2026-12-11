/**
 * 俯视 2.5D 体块的离线校验：默认高度、像素换算、墙面可见性与配色。
 *
 * 运行：pnpm map:extrusion:check
 */
import assert from 'node:assert/strict';
import {
  buildExtrusionWalls,
  EXTRUSION_MAX_HEIGHT_PX,
  EXTRUSION_MIN_HEIGHT_PX,
  EXTRUSION_PERSPECTIVE_MAX_RATIO,
  EXTRUSION_VERTICAL_EXAGGERATION,
  getDefaultBuildingHeightBlocks,
  getExtrusionPalette,
  getExtrusionPerspectiveRatio,
  getExtrusionRoofOpacity,
  getExtrusionShift,
  getRingFootprintArea,
  projectExtrusionTop,
  resolveExtrusionHeightPx,
  type ExtrusionPoint,
} from '../../apps/web/lib/map-extrusion';

const nodeCount = (path: string) => (path.match(/M /g) ?? []).length;

// 1. 平面类目绝不挤出：道路、场地、交通站场保持地面。
for (const categoryId of [
  'road',
  'park',
  'parking',
  'airport',
  'railway-station',
  'coach-station',
  'metro-station',
  'scenery',
]) {
  assert.equal(getDefaultBuildingHeightBlocks(categoryId, 4000), 0, `${categoryId} 不应默认挤出`);
}

// 2. 双峰高度：细小物体约 20m、房间约 5m、写字楼截面积峰值约 200m、大占地回落 5-6m。
const thinObject = getDefaultBuildingHeightBlocks('commerce', 1, 1);
const room = getDefaultBuildingHeightBlocks('commerce', 25, 1);
const officePeak = getDefaultBuildingHeightBlocks('commerce', 2000, 1);
const largeFootprint = getDefaultBuildingHeightBlocks('commerce', 30_000, 1);
assert.ok(thinObject >= 17 && thinObject <= 22, `细小物体应在 20m 左右：${thinObject}`);
assert.ok(room >= 4.5 && room <= 6, `房间大小体块应在 5m 左右：${room}`);
assert.ok(officePeak >= 190 && officePeak <= 205, `写字楼截面积峰值应在 200m 左右：${officePeak}`);
assert.ok(largeFootprint >= 4 && largeFootprint <= 7, `大占地应回落到 5-6m：${largeFootprint}`);
assert.ok(thinObject > room, '细小物体应高于房间');
assert.ok(officePeak > thinObject, '写字楼峰值应高于细小物体');

// 3. 类目加权：商业最高，设施、公共服务、教育、产业、餐饮依次更低。
const facilityPeak = getDefaultBuildingHeightBlocks('facility', 2000, 1);
const publicServicePeak = getDefaultBuildingHeightBlocks('public-service', 2000, 1);
const educationPeak = getDefaultBuildingHeightBlocks('education', 2000, 1);
const industryPeak = getDefaultBuildingHeightBlocks('industry', 2000, 1);
const diningPeak = getDefaultBuildingHeightBlocks('dining', 2000, 1);
assert.ok(facilityPeak > publicServicePeak, '设施类峰值应高于公共服务类');
assert.ok(publicServicePeak > educationPeak, '公共服务类峰值应高于教育类');
assert.ok(educationPeak > industryPeak, '教育类峰值应高于产业类');
assert.ok(industryPeak > diningPeak, '产业类峰值应高于餐饮类');

// 4. 细长形状不参与主峰和细小物体尖峰。
const square = getDefaultBuildingHeightBlocks('commerce', 2000, 1);
const strip = getDefaultBuildingHeightBlocks('commerce', 2000, 8);
assert.ok(strip < square * 0.5, `细长形状应明显更矮：${strip} < ${square}×0.5`);
const longWall = getDefaultBuildingHeightBlocks('commerce', 100, 20);
assert.ok(longWall < 10, `长条墙不应被拔高：${longWall}`);

// 5. 未知类目给出保守默认值，非法面积不产生 NaN。
assert.ok(getDefaultBuildingHeightBlocks('unknown-category', 1500) > 0);
assert.ok(Number.isFinite(getDefaultBuildingHeightBlocks(undefined, Number.NaN)));

// 6. 屏幕抬升：随缩放线性增长，缩到很小仍保留最小高度，放到很大有上限。
const heightPxAtZoom0 = resolveExtrusionHeightPx(12, 1);
assert.ok(
  Math.abs(heightPxAtZoom0 - 12 * EXTRUSION_VERTICAL_EXAGGERATION) < 1e-6,
  `zoom 0 的抬升应为 12×${EXTRUSION_VERTICAL_EXAGGERATION}，实际 ${heightPxAtZoom0}`,
);
assert.ok(resolveExtrusionHeightPx(12, 2) > heightPxAtZoom0, '放大后抬升应变大');
assert.equal(resolveExtrusionHeightPx(12, 0.001), EXTRUSION_MIN_HEIGHT_PX);
assert.equal(resolveExtrusionHeightPx(1000, 8), EXTRUSION_MAX_HEIGHT_PX);
assert.equal(resolveExtrusionHeightPx(0, 1), 0);
assert.equal(resolveExtrusionHeightPx(-5, 1), 0);

// 6. 顶面朝左上让位，等价于相机在东南上方。
const shift = getExtrusionShift(20);
assert.ok(shift.left < 0 && shift.top < 0, '顶面应向左上偏移');
assert.ok(Math.abs(shift.top) > Math.abs(shift.left), '竖直位移应大于水平位移');

// 6b. 单点透视：画面中心只保留竖直抬起；离中心越远，顶面越向外放大。
const perspectiveOrigin = { left: 500, top: 400 };
const shift40 = getExtrusionShift(40);
const centerTop = projectExtrusionTop({ left: 500, top: 400 }, 40, perspectiveOrigin);
assert.ok(Math.abs(centerTop.left - (500 + shift40.left)) < 1e-6);
assert.ok(Math.abs(centerTop.top - (400 + shift40.top)) < 1e-6);
const rightTop = projectExtrusionTop({ left: 900, top: 400 }, 40, perspectiveOrigin);
assert.ok(rightTop.left > 900 + shift40.left, '右侧楼体的顶面应向右放大');
const leftTop = projectExtrusionTop({ left: 100, top: 400 }, 40, perspectiveOrigin);
assert.ok(leftTop.left < 100 + shift40.left, '左侧楼体的顶面应向左放大');
assert.ok(
  getExtrusionPerspectiveRatio(60) > getExtrusionPerspectiveRatio(10),
  '越高的楼体透视放大率越大',
);
assert.equal(getExtrusionPerspectiveRatio(0), 0);
assert.ok(getExtrusionPerspectiveRatio(100_000) <= EXTRUSION_PERSPECTIVE_MAX_RATIO);
assert.ok(
  getExtrusionPerspectiveRatio(120, 0.5) < getExtrusionPerspectiveRatio(120, 1),
  '缩小时透视强度应更轻',
);
assert.ok(
  getExtrusionPerspectiveRatio(120, 1.25) > getExtrusionPerspectiveRatio(120, 1),
  '放大时透视强度应更强',
);

// 6c. 传入逐顶点顶面位置时，墙面必须使用透视后的坐标。
const perspectiveRectangle: ExtrusionPoint[] = [
  { left: 0, top: 0 },
  { left: 100, top: 0 },
  { left: 100, top: 60 },
  { left: 0, top: 60 },
];
const perspectiveTops = perspectiveRectangle.map((point) => ({
  left: point.left + 5,
  top: point.top - 10,
}));
const perspectiveWalls = buildExtrusionWalls([
  { points: perspectiveRectangle, heightPx: 30, topPoints: perspectiveTops },
]);
assert.equal(
  perspectiveWalls.reduce((sum, wall) => sum + nodeCount(wall.d), 0),
  2,
  '透视顶面同样只生成两面墙',
);
assert.match(
  perspectiveWalls.map((wall) => wall.d).join(' '),
  /105 50/,
  '墙面路径应使用传入的透视顶点',
);

// 7. 矩形只有朝东南的两条边可见；顶点顺序不影响结果。
const rectangle: ExtrusionPoint[] = [
  { left: 0, top: 0 },
  { left: 100, top: 0 },
  { left: 100, top: 60 },
  { left: 0, top: 60 },
];
const walls = buildExtrusionWalls([{ points: rectangle, heightPx: 30 }]);
assert.equal(
  walls.reduce((sum, wall) => sum + nodeCount(wall.d), 0),
  2,
  '矩形应只生成南、东两面墙',
);
const reversedWalls = buildExtrusionWalls([{ points: [...rectangle].reverse(), heightPx: 30 }]);
assert.equal(
  reversedWalls.reduce((sum, wall) => sum + nodeCount(wall.d), 0),
  2,
  '反向顶点应得到同样的两面墙',
);
assert.equal(buildExtrusionWalls([{ points: rectangle, heightPx: 0 }]).length, 0);

// 8. 内环/负向图形：看到的是洞内侧朝南、朝东的两面墙（外环则是朝南、朝东的外墙，
//    但内环的可见边与法线方向相反，不能复用外环的结论）。
const holeWalls = buildExtrusionWalls([{ points: rectangle, heightPx: 30, inverted: true }]);
assert.equal(
  holeWalls.reduce((sum, wall) => sum + nodeCount(wall.d), 0),
  2,
  '内环应生成朝洞内的两面墙',
);
assert.notEqual(
  holeWalls.map((wall) => wall.d).join(''),
  buildExtrusionWalls([{ points: rectangle, heightPx: 30 }])
    .map((wall) => wall.d)
    .join(''),
  '内环可见墙不能与外环完全相同',
);

// 9. 近白楼栋 → 浅灰蓝屋顶 + 灰阶墙面，避免顶面和白色道路糊在一起。
const palette = getExtrusionPalette('#ffffff');
assert.notEqual(palette.roof, '#ffffff', '白色楼栋应使用浅灰屋顶而不是纯白');
const roofChannelSum =
  Number.parseInt(palette.roof.slice(1, 3), 16) +
  Number.parseInt(palette.roof.slice(3, 5), 16) +
  Number.parseInt(palette.roof.slice(5, 7), 16);
assert.ok(roofChannelSum > 630, `浅灰屋顶仍应足够亮：${palette.roof}`);
const channelSum = (hex: string) =>
  Number.parseInt(hex.slice(1, 3), 16) +
  Number.parseInt(hex.slice(3, 5), 16) +
  Number.parseInt(hex.slice(5, 7), 16);
assert.ok(channelSum(palette.walls[0]!) < channelSum(palette.walls[3]!), 'tone 越大应越亮');
for (const color of [palette.roof, palette.roofStroke, ...palette.walls]) {
  assert.match(color, /^#[0-9a-f]{6}$/, `非法颜色：${color}`);
}

// 11. 语义色楼栋会得到同色系屋顶，不会一律变白。
const coloredPalette = getExtrusionPalette('#2563eb');
assert.notEqual(coloredPalette.roof, '#ffffff');
assert.notEqual(coloredPalette.walls[3], palette.walls[3]);

// 12. 顶面不透明度：未设置时用默认值，显式值仍保留半透明。
assert.equal(getExtrusionRoofOpacity(undefined), 0.6);
assert.equal(getExtrusionRoofOpacity(0.1), 0.42);
assert.equal(getExtrusionRoofOpacity(0.99), 0.82);

// 13. 占地估算忽略非法坐标，退化数据不产生 NaN。
assert.equal(getRingFootprintArea([]), 0);
assert.ok(
  getRingFootprintArea([
    [0, 0],
    [10, 0],
    [10, 20],
    [0, 20],
  ]) === 200,
);
assert.equal(
  getRingFootprintArea([
    [0, 0],
    [Number.NaN, 0],
    [10, 10],
  ]),
  100,
);

console.log(
  `2.5D 体块校验通过：细小物体 ${thinObject}m，房间 ${room}m，写字楼峰值 ${officePeak}m，` +
    `大占地 ${largeFootprint}m；12 blocks @ zoom0 = ${heightPxAtZoom0.toFixed(1)}px，` +
    `墙面色调 ${palette.walls.join(' / ')}。`,
);
