import type { LocaleCode } from '@yct/contracts';
import type { RoutePlanOption } from '../map-route-plan/types';
import { getNavigationModeForRouteOption } from './eligibility';

export type NavigationRouteMode = 'walk' | 'taxi';

export interface MapNavigationRouteIntent {
  destination: [number, number];
  destinationId?: string;
  destinationLabel: string;
  /** 起点是当前账号位置时，准备页主推实时导航；只是意图提示，不携带实时坐标。 */
  live?: boolean;
  mode: NavigationRouteMode;
  optionId: string;
  origin: [number, number];
  originId?: string;
  originLabel: string;
}

/**
 * 路线导航 URL 只描述“要导航哪条已有方案”，不携带折线、动作点或播放状态。
 * 参数名沿用 /map 的路线分享链接，方便退出导航时直接回到原路线卡。
 */
export function readMapNavigationRouteIntent(
  searchParams: Pick<URLSearchParams, 'get'>,
): MapNavigationRouteIntent | null {
  const origin = parseCoordinatePair(searchParams.get('o') ?? searchParams.get('origin'));
  const destination = parseCoordinatePair(searchParams.get('d') ?? searchParams.get('destination'));
  if (!origin || !destination) {
    return null;
  }
  const modeValue = searchParams.get('tm') ?? searchParams.get('mode');
  const mode = modeValue === 'walk' || modeValue === 'taxi' ? modeValue : undefined;
  const optionId = (searchParams.get('op') ?? searchParams.get('option'))?.trim();
  if (!mode || !optionId) {
    return null;
  }

  const live = searchParams.get('live') === '1' || searchParams.get('live') === 'true';
  return {
    mode,
    optionId,
    ...(live ? { live: true } : {}),
    originLabel:
      readLabel(searchParams.get('ol') ?? searchParams.get('originLabel')) ??
      formatCoordinateLabel(origin),
    origin,
    originId: readMarkerId(searchParams.get('oi') ?? searchParams.get('originId')),
    destinationLabel:
      readLabel(searchParams.get('dl') ?? searchParams.get('destinationLabel')) ??
      formatCoordinateLabel(destination),
    destination,
    destinationId: readMarkerId(searchParams.get('di') ?? searchParams.get('destinationId')),
  };
}

/** 与 /map 现有路线分享链接保持同一套可读参数。 */
export function buildMapNavigationSearchParams(intent: MapNavigationRouteIntent): URLSearchParams {
  const params = new URLSearchParams();
  params.set('r', '1');
  params.set('o', formatCoordinateForUrl(intent.origin));
  params.set('d', formatCoordinateForUrl(intent.destination));
  params.set('ol', intent.originLabel);
  params.set('dl', intent.destinationLabel);
  params.set('tm', intent.mode);
  params.set('op', intent.optionId);
  if (intent.originId) {
    params.set('oi', intent.originId);
  }
  if (intent.destinationId) {
    params.set('di', intent.destinationId);
  }
  if (intent.live) {
    params.set('live', '1');
  }
  return params;
}

export function buildMapNavigationPath(intent: MapNavigationRouteIntent): string {
  return `/map/navigate?${buildMapNavigationSearchParams(intent).toString()}`;
}

/** 从共享的路线意图拼出可直接打开原路线卡的 /map 链接；live 只是导航页偏好，不带回地图。 */
export function buildMapRoutePlanPath(intent: MapNavigationRouteIntent): string {
  const params = buildMapNavigationSearchParams(intent);
  params.delete('live');
  return `/map?${params.toString()}`;
}

function parseCoordinatePair(value: string | null): [number, number] | null {
  if (!value) {
    return null;
  }
  const [rawX, rawZ, ...rest] = value.split(',');
  if (rest.length > 0) {
    return null;
  }
  const x = Number(rawX);
  const z = Number(rawZ);
  return Number.isFinite(x) && Number.isFinite(z) ? [x, z] : null;
}

function readLabel(value: string | null): string | undefined {
  const label = value?.trim();
  return label || undefined;
}

/**
 * 玩家位置标记来自实时快照，不在静态路线规划快照里。
 * 导航只拿坐标与名称，避免服务端因为找不到临时玩家标记而拒绝整条路线。
 */
function readMarkerId(value: string | null): string | undefined {
  const markerId = value?.trim();
  if (!markerId || markerId.startsWith('player-location-')) {
    return undefined;
  }
  return markerId;
}

function formatCoordinateForUrl([x, z]: [number, number]): string {
  return `${Number.isInteger(x) ? x : x.toFixed(2)},${Number.isInteger(z) ? z : z.toFixed(2)}`;
}

function formatCoordinateLabel([x, z]: [number, number]): string {
  return `${formatCoordinateForUrl([x, z])}`;
}

export function resolveNavigationLocale(locale: LocaleCode | undefined): LocaleCode {
  return locale ?? 'zh-CN';
}

/**
 * 为一条路线方案生成可打开的模拟导航链接；方案不可导航（多模式、依赖直线估算等）时返回 undefined。
 * 与地图页「开始导航」按钮共用同一套判断与 URL 参数，避免两个入口出现不同的可导航口径。
 */
export function buildMapNavigationOptionPath(input: {
  origin: { id?: string; label: string; coordinate: [number, number] };
  destination: { id?: string; label: string; coordinate: [number, number] };
  option: Pick<RoutePlanOption, 'id' | 'modes' | 'navigation'>;
}): string | undefined {
  const mode = getNavigationModeForRouteOption(input.option);
  if (!mode) {
    return undefined;
  }
  const originId = markerIdForNavigation(input.origin.id);
  const destinationId = markerIdForNavigation(input.destination.id);
  return buildMapNavigationPath({
    origin: input.origin.coordinate,
    destination: input.destination.coordinate,
    ...(originId ? { originId } : {}),
    ...(destinationId ? { destinationId } : {}),
    originLabel: input.origin.label,
    destinationLabel: input.destination.label,
    mode,
    optionId: input.option.id,
  });
}

/** 玩家位置标记来自实时快照，不写进导航链接，与解析导航链接时的处理保持一致。 */
function markerIdForNavigation(value: string | undefined): string | undefined {
  const markerId = value?.trim();
  if (!markerId || markerId.startsWith('player-location-')) {
    return undefined;
  }
  return markerId;
}
