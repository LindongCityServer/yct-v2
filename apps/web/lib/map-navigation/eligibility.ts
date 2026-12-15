import type { RoutePlanOption } from '../map-route-plan/types';

/**
 * 判断 /map 的某个方案是否可进入路线导航：必须是单一步行/打车方案，
 * 整条路线都有道路几何，且不存在依赖直线估算的子段。
 */
export function getNavigationModeForRouteOption(
  option: Pick<RoutePlanOption, 'modes' | 'navigation'>,
): 'walk' | 'taxi' | null {
  if (option.modes.length !== 1) {
    return null;
  }
  const mode = option.modes[0];
  if (mode !== 'walk' && mode !== 'taxi') {
    return null;
  }
  const navigation = option.navigation;
  if (!navigation || navigation.legs.length === 0) {
    return null;
  }
  if (navigation.legs.some((leg) => leg.quality === 'direct')) {
    return null;
  }
  return navigation.legs.some((leg) => leg.quality === 'road' && leg.mode === mode) ? mode : null;
}
