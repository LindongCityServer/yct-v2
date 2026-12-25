import type { MapDirectionSignPlacement } from '@yct/contracts';

export const MAP_SIGN_NEAR_DISTANCE = 3000;
export const MAP_SIGN_CULL_DISTANCE = 100;
export const MAP_SIGN_FADE_DISTANCE = 60;

export function shouldRenderMapSign(
  placement: MapDirectionSignPlacement,
  view: { distance: number; flat: boolean },
): boolean {
  return placement.status === 'published' && !view.flat && view.distance <= MAP_SIGN_NEAR_DISTANCE;
}

export function isMapSignWithinCullDistance(
  placement: Pick<MapDirectionSignPlacement, 'x' | 'z'>,
  center: { x: number; z: number },
): boolean {
  return Math.hypot(placement.x - center.x, placement.z - center.z) <= MAP_SIGN_CULL_DISTANCE;
}

export function getMapSignOpacity(distance: number): number {
  if (distance <= MAP_SIGN_FADE_DISTANCE) return 1;
  return Math.max(
    0,
    Math.min(
      1,
      (MAP_SIGN_NEAR_DISTANCE - distance) / (MAP_SIGN_NEAR_DISTANCE - MAP_SIGN_FADE_DISTANCE),
    ),
  );
}

/** outward normal yaw: 0=north (-Z), 90=east (+X), 180=south (+Z), 270=west (-X). */
export function getMapSignPlaneYawRadians(yawDegrees: number): number {
  return (-yawDegrees * Math.PI) / 180;
}

export function moveMapSignLane<T>(lanes: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (index < 0 || index >= lanes.length || target < 0 || target >= lanes.length) return [...lanes];
  const result = [...lanes];
  [result[index], result[target]] = [result[target]!, result[index]!];
  return result;
}

export function getMapSignSceneY(
  placement: Pick<MapDirectionSignPlacement, 'y' | 'groundY'>,
): number {
  return placement.y - placement.groundY;
}
