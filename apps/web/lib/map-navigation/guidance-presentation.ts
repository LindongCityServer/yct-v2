import type { MapRoadLaneMovement } from '@yct/contracts';
import type {
  RouteNavigationAction,
  RouteNavigationGuidance,
  RouteNavigationLeg,
  Translate,
} from '../map-route-plan/types';

type Lanes = NonNullable<RouteNavigationGuidance['lanes']>;
const movementKeys = {
  left: 'map.navigation.action.verb.left',
  straight: 'map.navigation.action.verb.straight',
  right: 'map.navigation.action.verb.right',
  uturn: 'map.navigation.guidance.uturn',
  merge_left: 'map.navigation.guidance.mergeLeft',
  merge_right: 'map.navigation.guidance.mergeRight',
} as const satisfies Record<MapRoadLaneMovement, Parameters<Translate>[0]>;

/** Use the incoming road, never the adjacent walking leg or a terminal action. */
export function actionGuidance(
  action: RouteNavigationAction,
  leg: Pick<RouteNavigationLeg, 'mode' | 'quality'>,
): RouteNavigationGuidance | undefined {
  const data = action.guidance;
  if (
    !data ||
    leg.quality !== 'road' ||
    action.kind === 'pickup' ||
    action.kind === 'dropoff' ||
    action.kind === 'arrive'
  )
    return;
  const destination = data.destination?.trim();
  const lanes = leg.mode === 'taxi' && data.lanes?.length ? data.lanes : undefined;
  if (!data.signalized && !destination && !lanes) return;
  return { signalized: data.signalized, destination, lanes };
}

/** A route remains usable after GPS stops, but its next approach is no longer a reliable prompt. */
export function canPresentGuidance(
  source: 'simulation' | 'live',
  hud: {
    status: string;
    offRoute: boolean;
    suspectedWrongWay: boolean;
    ageMs: number;
    receivedAt: number;
    staleAfterMs: number;
  } | null,
  nowMs: number,
  replanning: boolean,
): boolean {
  if (source !== 'live') return true;
  return (
    !!hud &&
    hud.status === 'ready' &&
    !hud.offRoute &&
    !hud.suspectedWrongWay &&
    !replanning &&
    hud.ageMs + Math.max(0, nowMs - hud.receivedAt) <= hud.staleAfterMs
  );
}

export function presentGuidance(data: RouteNavigationGuidance, t: Translate) {
  const signal = data.signalized ? t('map.navigation.guidance.signal') : undefined;
  const toward = data.destination
    ? t('map.navigation.guidance.toward', { destination: data.destination })
    : undefined;
  const lanes = (data.lanes ?? []).map(({ movements, recommended }, i) => {
    const turns = Array.from(new Set(movements));
    const label = t(
      recommended ? 'map.navigation.guidance.recommendedLane' : 'map.navigation.guidance.lane',
      {
        number: i + 1,
        turns: turns.map((m) => t(movementKeys[m])).join(t('map.navigation.guidance.join')),
      },
    );
    return { movements: turns, recommended, label };
  });
  // The parent is a button with an explicit accessible name. Nesting aria-labels alone would lose the lane semantics.
  const label = [signal, toward, ...lanes.map((l) => l.label)].filter(Boolean).join('; ');
  return { signal, toward, lanes, label };
}

/** Count a contiguous edge only. Never announce a shared lane as dedicated or bridge gaps. */
export function recommendedLaneText(lanes: Lanes, t: Translate): string | undefined {
  const selected = lanes.flatMap((lane, i) => (lane.recommended ? [i + 1] : []));
  const count = selected.length;
  if (!count || count === lanes.length) return;
  if (selected[count - 1] === count)
    return count === 1
      ? t('map.navigation.guidance.leftLane')
      : t('map.navigation.guidance.leftLanes', { count });
  if (selected[0] === lanes.length - count + 1)
    return count === 1
      ? t('map.navigation.guidance.rightLane')
      : t('map.navigation.guidance.rightLanes', { count });
  // For many disjoint choices, suggest one valid lane rather than reading a long list over the turn cue.
  if (count === 1 || count > 3)
    return t('map.navigation.guidance.numberedLane', { number: selected[0]! });
  return t('map.navigation.guidance.numberedLanes', {
    numbers: selected.join(t('map.navigation.guidance.or')),
  });
}

export type GuidancePresentation = ReturnType<typeof presentGuidance>;

/** Only the matched action is enriched. Never synthesize signal state or overwrite a turn. */
export function guidedInstruction(
  base: string,
  action: RouteNavigationAction,
  guidance: RouteNavigationGuidance,
  t: Translate,
  options: { near: boolean; prefix: 'normal' | 'roadEnd' | 'counted'; short: boolean },
) {
  let text = base;
  if (guidance.signalized && options.prefix !== 'counted') {
    text = t(
      options.prefix === 'roadEnd'
        ? 'map.navigation.guidance.endSignal'
        : 'map.navigation.guidance.atSignal',
      { action: base },
    );
  }
  const destination = guidance.destination;
  // Keep the maneuver first, even if a sign contains a long place list. Full text stays on the HUD.
  if (
    !options.short &&
    destination &&
    destination !== action.roadLabel?.trim() &&
    (!options.near || Array.from(destination).length <= 24)
  ) {
    text = t('map.navigation.guidance.signedAction', { action: text, destination });
  }
  const lanes = guidance.lanes && recommendedLaneText(guidance.lanes, t);
  return lanes && !options.short
    ? t('map.navigation.guidance.laneAction', { action: text, lanes })
    : text;
}
