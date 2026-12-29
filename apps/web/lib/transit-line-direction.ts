import type { TransitLineSnapshot, TransitLineStopSnapshot } from '@yct/contracts';
import type { CommonMessageKey } from './client-i18n';

type Translate = (key: CommonMessageKey, values?: Record<string, string | number>) => string;
type DirectionalStop = Pick<TransitLineStopSnapshot, 'oneWay' | 'stopDirections'> & {
  stationSourceId?: string;
  stationName: string;
  displayStationName?: string;
};

interface DirectionalLine extends Pick<TransitLineSnapshot, 'circularDirection' | 'directionLabels'> {
  id?: string;
  sourceId?: string;
  mode?: string;
  firstStationName?: string;
  lastStationName?: string;
  displayFirstStationName?: string;
  displayLastStationName?: string;
  stationSourceIds?: readonly string[];
  stationNames?: readonly string[];
  displayStationNames?: readonly string[];
  /** 公开读模型和编辑预览均按线路原始站序提供。 */
  stationStops?: readonly DirectionalStop[];
}

export type TransitLineTravelDirection = 'forward' | 'reverse';
export type TransitLineDirectionScope = 'both' | 'up' | 'down';

export function getTransitLineDirectionScope(
  direction: TransitLineTravelDirection,
): Exclude<TransitLineDirectionScope, 'both'> {
  return direction === 'forward' ? 'down' : 'up';
}

export function isTransitLineDirectionIncluded(
  scope: TransitLineDirectionScope | undefined,
  direction: TransitLineTravelDirection,
): boolean {
  return !scope || scope === 'both' || scope === getTransitLineDirectionScope(direction);
}

export function isTransitLineStopInDirection(
  stop: Pick<DirectionalStop, 'oneWay' | 'stopDirections'>,
  direction: TransitLineTravelDirection,
): boolean {
  return (
    isTransitLineDirectionIncluded(stop.oneWay, direction) &&
    stop.stopDirections?.[getTransitLineDirectionScope(direction)] !== false
  );
}

export function getAvailableTransitLineDirections(
  line: DirectionalLine,
): TransitLineTravelDirection[] {
  const directions: TransitLineTravelDirection[] = ['forward', 'reverse'];
  const stops = line.stationStops;
  if (!stops?.length) {
    const stations = line.stationSourceIds ?? line.stationNames;
    return stations?.length && new Set(stations).size < 2 ? [] : directions;
  }
  // 不依赖时刻表。闭环首末两次停靠同一个共用站，不能单独构成反向区间。
  return directions.filter((direction) => {
    let first: DirectionalStop | undefined;
    for (const stop of stops) {
      if (!isTransitLineStopInDirection(stop, direction)) continue;
      if (!first) first = stop;
      else if (!isSameStation(first, stop)) return true;
    }
    return false;
  });
}

function isSameStation(a: DirectionalStop, b: DirectionalStop) {
  return a.stationSourceId && b.stationSourceId
    ? a.stationSourceId === b.stationSourceId
    : a.stationName === b.stationName;
}

// 旧版 bus_data.js 中明确声明过环向、但首批已发布快照漏存的线路。
// 只匹配完整旧源 ID；不根据线路名或不完整的站点几何推断。
const legacyBusCircularDirections = new Map<
  string,
  NonNullable<TransitLineSnapshot['circularDirection']>
>([
  ['bus:35:902路', 'counterclockwise'],
  ['bus:36:903路', 'counterclockwise'],
  ['bus:52:V108路', 'clockwise'],
  ['bus:53:临东站东西专线', 'clockwise'],
  ['bus:55:观光一线', 'clockwise'],
]);

export function resolveTransitCircularDirection(line: DirectionalLine) {
  if (line.circularDirection) return line.circularDirection;
  if (line.mode !== 'bus' || !isClosedTransitLine(line)) return undefined;
  return legacyBusCircularDirections.get(line.sourceId ?? line.id ?? '');
}

function isClosedTransitLine(line: DirectionalLine): boolean {
  const ids = line.stationSourceIds;
  if (ids?.length) {
    return ids.length > 1 && ids[0] === ids.at(-1);
  }
  const stops = line.stationStops;
  const start = stops?.[0];
  const end = stops?.at(-1);
  if (stops && start?.stationSourceId && end?.stationSourceId) {
    return stops.length > 1 && isSameStation(start, end);
  }
  const first =
    line.firstStationName ?? line.stationNames?.[0] ?? line.stationStops?.[0]?.stationName;
  const last =
    line.lastStationName ?? line.stationNames?.at(-1) ?? line.stationStops?.at(-1)?.stationName;
  const count = line.stationNames?.length ?? line.stationStops?.length ?? 2;
  return Boolean(first && first === last && count > 1);
}

/** 自定义和环向都是完整标签，不能套用“开往 / 方向 / toward”站名模板。 */
export function getTransitLineDirectionOverride(
  line: DirectionalLine,
  direction: TransitLineTravelDirection,
  t: Translate,
): string | undefined {
  const custom = line.directionLabels?.[getTransitLineDirectionScope(direction)]?.trim();
  if (custom) return custom;
  const circular = resolveTransitCircularDirection(line);
  if (circular) {
    const inner = (circular === 'clockwise') === (direction === 'forward');
    return t(inner ? 'lineDetail.innerLoop' : 'lineDetail.outerLoop');
  }
  if (isClosedTransitLine(line)) {
    return t(direction === 'forward' ? 'lineDetail.loopForward' : 'lineDetail.loopReverse');
  }
  return undefined;
}

export function getTransitLineTerminal(line: DirectionalLine, direction: TransitLineTravelDirection) {
  const forward = direction === 'forward';
  const index = forward ? -1 : 0;
  const stops = line.stationStops;
  const stop = stops?.filter((item) => isTransitLineStopInDirection(item, direction)).at(index);
  const terminal =
    stop?.displayStationName ??
    (stop && stop !== stops?.at(index) ? stop.stationName : undefined) ??
    (forward ? line.displayLastStationName : line.displayFirstStationName) ??
    line.displayStationNames?.at(index) ??
    stop?.stationName ??
    (forward ? line.lastStationName : line.firstStationName) ??
    line.stationNames?.at(index);
  return terminal?.replace(/[|｜]+/g, '').replace(/\s+/g, ' ').trim() || undefined;
}

export function getTransitLineDirectionLabel(
  line: DirectionalLine,
  direction: TransitLineTravelDirection,
  t: Translate,
): string {
  return (
    getTransitLineDirectionOverride(line, direction, t) ??
    t('lineDetail.directionTo', {
      station:
        getTransitLineTerminal(line, direction) ??
        t(direction === 'forward' ? 'lineDetail.lastStation' : 'lineDetail.firstStation'),
    })
  );
}

export function formatTransitLineEndpoints(line: DirectionalLine, t: Translate, separator = ' → ') {
  const first = line.displayFirstStationName ?? line.firstStationName;
  const last = line.displayLastStationName ?? line.lastStationName;
  if (!first || !last) return undefined;
  if (!isClosedTransitLine(line)) return `${first}${separator}${last}`;
  const labels = getAvailableTransitLineDirections(line).map((direction) =>
    getTransitLineDirectionLabel(line, direction, t),
  );
  return labels.length ? `${first} · ${labels.join(' / ')}` : first;
}
