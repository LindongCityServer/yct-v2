import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareRoutePlanOptions,
  getRouteDetourRatio,
  getRoutePlanScore,
} from '../../apps/web/lib/map-route-plan/scoring.ts';
import type { RoutePlanOption } from '../../apps/web/lib/map-route-plan/types.ts';

function option(overrides: Partial<RoutePlanOption>): RoutePlanOption {
  return {
    id: overrides.id ?? 'option',
    title: overrides.title ?? '方案',
    summary: '测试方案',
    icon: 'directions_bus',
    color: '#123456',
    coordinates: overrides.coordinates ?? [
      [0, 0],
      [10, 0],
    ],
    markerIds: [],
    modes: overrides.modes ?? ['bus'],
    estimatedDistance: overrides.estimatedDistance ?? 10,
    estimatedMinutes: overrides.estimatedMinutes ?? 10,
    transferCount: overrides.transferCount ?? 0,
    walkingDistance: overrides.walkingDistance ?? 0,
    steps: [],
    note: '测试',
    ...overrides,
  };
}

test('detour ratio is总里程除以起终点直线距离', () => {
  const direct = option({
    coordinates: [
      [0, 0],
      [10, 0],
    ],
    estimatedDistance: 10,
  });
  assert.equal(getRouteDetourRatio(direct), 1);

  const detour = option({
    coordinates: [
      [0, 0],
      [10, 0],
    ],
    estimatedDistance: 25,
  });
  assert.equal(getRouteDetourRatio(detour), 2.5);
});

test('detour ratio 起终点重合时按 1 处理，避免除零', () => {
  const samePoint = option({
    coordinates: [
      [3, 3],
      [3, 3],
    ],
    estimatedDistance: 8,
  });
  assert.equal(getRouteDetourRatio(samePoint), 1);
});

test('时间排序把换乘惩罚计入分值', () => {
  const direct = option({ id: 'direct', estimatedMinutes: 30, transferCount: 0 });
  const transfer = option({ id: 'transfer', estimatedMinutes: 25, transferCount: 1 });
  // 25 + 8 = 33 > 30，直达应排前面。
  assert.ok(compareRoutePlanOptions(direct, transfer, 'time') < 0);
});

test('过度绕行会拉低时间排序分值', () => {
  const normal = option({ id: 'normal', estimatedMinutes: 20, estimatedDistance: 20 });
  const detour = option({
    id: 'detour',
    estimatedMinutes: 20,
    estimatedDistance: 100,
    coordinates: [
      [0, 0],
      [10, 0],
    ],
  });
  assert.ok(getRoutePlanScore(detour, 'time') > getRoutePlanScore(normal, 'time'));
  assert.ok(compareRoutePlanOptions(normal, detour, 'time') < 0);
});

test('步行与换乘排序使用各自的统一分值', () => {
  const walker = option({ id: 'walker', walkingDistance: 300, estimatedMinutes: 25 });
  const rider = option({ id: 'rider', walkingDistance: 50, estimatedMinutes: 40 });
  assert.ok(compareRoutePlanOptions(walker, rider, 'walking') > 0);

  const fewerTransfers = option({ id: 'fewer', transferCount: 0, estimatedMinutes: 50 });
  const moreTransfers = option({ id: 'more', transferCount: 2, estimatedMinutes: 30 });
  assert.ok(compareRoutePlanOptions(fewerTransfers, moreTransfers, 'transfers') < 0);
});
