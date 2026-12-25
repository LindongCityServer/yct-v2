import type { MapMarkerSnapshot } from '@yct/contracts';

import { getMapRoadMarkerKind as getRoadMarkerKind } from './map-road-geometry';

export type MapBrowseMode = 'satellite' | 'road-network' | 'traffic';

type MapMarker = MapMarkerSnapshot['markers'][number];

export type MapDynamicSymbol = NonNullable<NonNullable<MapMarker['spatial']>['dynamicSymbol']>;

export function getMarkerIconBaseName(fileName?: string): string {
  return (
    fileName
      ?.trim()
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.[^.]+$/, '')
      .toLowerCase() ?? ''
  );
}

export function isExitMarkerIcon(fileName?: string): boolean {
  return getMarkerIconBaseName(fileName).startsWith('exit');
}

export function isWayAccessMarkerIcon(fileName?: string): boolean {
  const baseName = getMarkerIconBaseName(fileName);
  return baseName === 'way-in' || baseName === 'way-out';
}

export function isTransparentRoadIcon(fileName: string): boolean {
  const baseName = getMarkerIconBaseName(fileName);

  return ['road', 'roadpoint', 'highway-s1', 'toll-gate'].includes(baseName);
}

/** 编号徽标仍由 resolveMarkerDynamicSymbol 优先决定；这里仅选择可见的图片。 */
export function resolvePoiIconFileName(file?: string, fallback?: string): string | undefined {
  const explicit = file?.trim();
  if (explicit && !isTransparentRoadIcon(explicit)) return explicit;
  const defaultFile = fallback?.trim();
  return defaultFile && !isTransparentRoadIcon(defaultFile) ? defaultFile : undefined;
}

export function isHighwayIconFileName(fileName: string): boolean {
  const baseName = getMarkerIconBaseName(fileName);

  return /^highway-[a-z0-9-]+$/i.test(baseName);
}

export function parseRoadReference(label: string): string | undefined {
  const normalized = label.replace(/[\s\u3000]+/g, '').toUpperCase();
  const match =
    /(?:^|[^A-Z0-9])(?:国道|省道|县道|乡道)?([GSXY])[-:]?(\d+[A-Z]?)(?=$|[^A-Z0-9])/.exec(
      normalized,
    );
  return match?.[1] && match[2] ? `${match[1]}${match[2]}` : undefined;
}

export function resolveMarkerDynamicSymbol(
  marker: Pick<MapMarker, 'categoryId' | 'iconFileName' | 'label' | 'spatial'>,
): MapDynamicSymbol | undefined {
  if (marker.spatial?.dynamicSymbol) {
    return marker.spatial.dynamicSymbol;
  }
  const baseName = getMarkerIconBaseName(marker.iconFileName);
  const metroExit = /^exit-([a-z0-9-]+)$/i.exec(baseName);
  if (metroExit?.[1]) {
    return { kind: 'metro_exit', ref: metroExit[1].toUpperCase() };
  }
  const highwayRef = /^highway-([a-z0-9-]+)$/i.exec(baseName);
  if (highwayRef?.[1]) {
    return { kind: 'highway_ref', ref: highwayRef[1].toUpperCase() };
  }

  const roadKind = getRoadMarkerKind(marker);
  const roadReference = parseRoadReference(marker.label);
  if (roadKind && roadReference) {
    return {
      kind: roadKind === 'highway' ? 'highway_ref' : 'road_ref',
      ref: roadReference,
    };
  }
  return undefined;
}

export const highPriorityTransitCategoryIds = new Set([
  'metro-station',
  'tram-station',
  'railway-station',
  'coach-station',
  'ferry-port',
  'airport',
]);

export const lowPriorityTrafficCategoryIds = new Set([
  'bus-stop',
  'residence',
  'industry',
  'facility',
]);

export function getMarkerPriorityForBrowseMode(
  marker: Pick<MapMarker, 'categoryId' | 'iconFileName' | 'label' | 'spatial'>,
  browseMode: MapBrowseMode,
): number {
  const categoryId = marker.categoryId ?? '';
  const roadKind = getRoadMarkerKind(marker);

  if (roadKind === 'highway') {
    return 40;
  }

  if (roadKind === 'road') {
    return browseMode === 'traffic' ? 8 : 28;
  }

  if (browseMode === 'traffic' && highPriorityTransitCategoryIds.has(categoryId)) {
    return 34;
  }

  if (categoryId === 'bus-stop') {
    return browseMode === 'traffic' ? 12 : 5;
  }

  if (browseMode === 'traffic' && lowPriorityTrafficCategoryIds.has(categoryId)) {
    return 2;
  }

  if (highPriorityTransitCategoryIds.has(categoryId)) {
    return 24;
  }

  return marker.iconFileName && !isTransparentRoadIcon(marker.iconFileName) ? 16 : 8;
}

/** 带编号的出入口（地铁 A/B/C 口等）只显示编号图标，不再额外显示名称文字。 */
export function isNumberedEntranceMarker(
  marker: Pick<MapMarker, 'categoryId' | 'iconFileName' | 'label' | 'spatial'>,
): boolean {
  if (marker.categoryId !== 'metro-entrance' && marker.categoryId !== 'ordinary-entrance') {
    return false;
  }
  const symbol = resolveMarkerDynamicSymbol(marker);
  return symbol?.kind === 'metro_exit' && Boolean(symbol.ref);
}

export function shouldShowMarkerLabelForBrowseMode(
  marker: Pick<MapMarker, 'categoryId' | 'iconFileName' | 'label' | 'spatial'>,
  browseMode: MapBrowseMode,
  priority: number,
): boolean {
  const categoryId = marker.categoryId ?? '';

  if (categoryId === 'bus-stop' || isNumberedEntranceMarker(marker)) {
    return false;
  }

  if (browseMode === 'traffic') {
    return priority >= 16 && !lowPriorityTrafficCategoryIds.has(categoryId);
  }

  if (browseMode === 'road-network') {
    return priority >= 12;
  }

  return priority >= 10;
}
