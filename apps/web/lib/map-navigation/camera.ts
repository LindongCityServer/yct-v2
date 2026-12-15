import {
  getNavigationHeadingAtDistance,
  getNavigationPointAtDistance,
  getNavigationView,
  type NavigationIndex,
} from './progress';
import { clamp } from './progress';

export type NavigationViewMode = '2d-north' | '2d-route' | '3d-route';

export interface NavigationFollowCamera {
  distance: number;
  heading: number;
  /** 到达画面：以完整尾段整体取景，而不是把锚点压在屏幕下方。 */
  overview?: boolean;
  pitch?: number;
  x: number;
  z: number;
}

export interface NavigationDistanceRange {
  endDistance: number;
  startDistance: number;
}

/**
 * 找出路线末尾仍需要步行的完整“不沿路”路段（虚线尾段）。
 * 优先使用 leg 上的 trailingOffRoadWalk；没有时退回最后一个贴到终点的 offRoadRanges。
 */
export function getNavigationArrivalOffRoadRange(
  index: NavigationIndex,
): NavigationDistanceRange | undefined {
  const total = index.totalDistance;
  const lastLeg = index.legs.at(-1);
  if (!lastLeg || total <= 0.01) return undefined;
  const tail = lastLeg.leg.trailingOffRoadWalk;
  if (tail && tail.distance > 0.01) {
    const startDistance = Math.max(
      lastLeg.startDistance,
      lastLeg.startDistance + tail.startDistance,
    );
    if (total - startDistance > 0.01) {
      return { endDistance: total, startDistance };
    }
  }
  const ranges = lastLeg.leg.offRoadRanges ?? [];
  for (let rangeIndex = ranges.length - 1; rangeIndex >= 0; rangeIndex -= 1) {
    const range = ranges[rangeIndex]!;
    if (
      Math.abs(range.endDistance - lastLeg.leg.distance) <= 0.5 &&
      range.endDistance - range.startDistance > 0.01
    ) {
      return {
        endDistance: total,
        startDistance: lastLeg.startDistance + range.startDistance,
      };
    }
  }
  return undefined;
}

/**
 * 导航结束取景：完整框住最后仍需步行的不沿路尾段，并保留周边建筑作环境参照。
 * 3D 用较高的俯视与居中构图；2D 正北/沿路仍保持对应朝向。
 */
export function getNavigationArrivalCamera(
  index: NavigationIndex,
  viewMode: NavigationViewMode,
  viewportAspect: number,
): NavigationFollowCamera {
  const safetyAspect = clamp(Number.isFinite(viewportAspect) ? viewportAspect : 1, 0.35, 3);
  const range = getNavigationArrivalOffRoadRange(index);
  const endDistance = range?.endDistance ?? index.totalDistance;
  const startDistance = range?.startDistance ?? Math.max(0, index.totalDistance - 180);
  const span = Math.max(0, endDistance - startDistance);
  const sampleCount = Math.max(2, Math.min(48, Math.ceil(span / 12) + 1));
  const samples = Array.from({ length: sampleCount }, (_, sampleIndex) =>
    getNavigationPointAtDistance(
      index,
      startDistance + (span * sampleIndex) / Math.max(1, sampleCount - 1),
    ),
  );
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  const deltaX = last.x - first.x;
  const deltaZ = last.z - first.z;
  const hasDirection = Math.hypot(deltaX, deltaZ) > 0.5;
  const heading =
    viewMode === '2d-north'
      ? 0
      : hasDirection
        ? (Math.atan2(-deltaX, -deltaZ) * 180) / Math.PI
        : getNavigationHeadingAtDistance(index, startDistance);

  // 以尾段外包框中心作为取景中心，而不是终点单点。
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const sample of samples) {
    minX = Math.min(minX, sample.x);
    maxX = Math.max(maxX, sample.x);
    minZ = Math.min(minZ, sample.z);
    maxZ = Math.max(maxZ, sample.z);
  }
  const centerX = (minX + maxX) / 2;
  const centerZ = (minZ + maxZ) / 2;
  const radians = (heading * Math.PI) / 180;
  const forwardX = -Math.sin(radians);
  const forwardZ = -Math.cos(radians);
  const rightX = Math.cos(radians);
  const rightZ = -Math.sin(radians);
  let minForward = Number.POSITIVE_INFINITY;
  let maxForward = Number.NEGATIVE_INFINITY;
  let minRight = Number.POSITIVE_INFINITY;
  let maxRight = Number.NEGATIVE_INFINITY;
  for (const sample of samples) {
    const offsetX = sample.x - centerX;
    const offsetZ = sample.z - centerZ;
    const forward = offsetX * forwardX + offsetZ * forwardZ;
    const right = offsetX * rightX + offsetZ * rightZ;
    minForward = Math.min(minForward, forward);
    maxForward = Math.max(maxForward, forward);
    minRight = Math.min(minRight, right);
    maxRight = Math.max(maxRight, right);
  }
  const forwardSpan = Math.max(0, maxForward - minForward);
  const rightSpan = Math.max(0, maxRight - minRight);
  const is3D = viewMode === '3d-route';
  const pitch = is3D ? 50 : 89.5;
  const tanHalfFov = Math.tan((50 * Math.PI) / 360);
  const sinPitch = Math.max(0.2, Math.sin((pitch * Math.PI) / 180));
  // 留出底部到达面板与顶部安全区，取景中心落在面板上方。
  const safeFraction = is3D ? 0.4 : 0.48;
  const fitForward = forwardSpan / (2 * tanHalfFov * safeFraction * Math.max(0.5, 1 / sinPitch));
  const fitRight = rightSpan / (2 * tanHalfFov * safeFraction * safetyAspect);
  const fittedDistance = Math.max(fitForward, fitRight, is3D ? 300 : 260);
  return {
    distance: clamp(fittedDistance * (is3D ? 1.12 : 1), 200, 2400),
    heading,
    overview: true,
    pitch: is3D ? pitch : undefined,
    x: centerX,
    z: centerZ,
  };
}

/**
 * 计算导航跟随相机。沿路视角把当前位置保持在屏幕下 1/5 附近，给前方道路留出空间；
 * 临近路口时推近并抬高 3D 俯仰角，让路口更醒目。2D 正北保留“当前点与下一动作同框”的前视。
 * 不依赖任何设备像素或 DOM，便于在模拟和其他位置源间共用。
 */
export function getNavigationFollowCamera(
  index: NavigationIndex,
  distanceAlongRoute: number,
  viewMode: NavigationViewMode,
  viewportAspect: number,
): NavigationFollowCamera {
  const safetyAspect = clamp(Number.isFinite(viewportAspect) ? viewportAspect : 1, 0.35, 3);
  const view = getNavigationView(index, distanceAlongRoute);
  const is3D = viewMode === '3d-route';
  const isNorthUp = viewMode === '2d-north';
  const isRouteUp = is3D || viewMode === '2d-route';
  const legMode = view.leg.leg.mode;
  const baseDistance =
    (is3D ? (legMode === 'walk' ? 340 : 600) : legMode === 'walk' ? 300 : 560) *
    (safetyAspect < 1 ? clamp(0.8 / safetyAspect, 1, 2.2) : 1);

  const nextAction = view.nextAction;
  const actionDistance = nextAction
    ? Math.max(0, nextAction.globalDistance - distanceAlongRoute)
    : Number.POSITIVE_INFINITY;
  const approachRange = legMode === 'walk' ? 110 : 320;
  const actionFactor =
    actionDistance > 0 && Number.isFinite(actionDistance)
      ? clamp(1 - actionDistance / approachRange, 0, 1)
      : 0;
  // 3D 常态更贴近地面；临近路口再额外推近，配合俯仰角抬高形成放大强调。
  const actionZoomFactor = is3D ? 0.24 : 0.16;
  const distance = baseDistance * (1 - actionZoomFactor * actionFactor);

  const heading = isNorthUp ? 0 : getNavigationHeadingAtDistance(index, distanceAlongRoute);
  let target: { x: number; z: number };
  if (isRouteUp) {
    /*
     * 沿路跟随：取景目标沿「当前行驶方向」前视固定比例，而不是沿路线折线前视。
     * 这样即使路口临近，当前光标也始终稳定在画面下 1/5 附近；若沿折线取景，目标越过
     * 前方路口后会把当前位置拉回画面中部甚至偏移到一侧，路口反而看不清。
     * 3D 有锚点下移，前视比例略小即可让光标落在同一位置。路口强调交给推近与抬角完成。
     */
    const current = getNavigationPointAtDistance(index, distanceAlongRoute);
    const targetAhead = distance * (is3D ? 0.25 : 0.28);
    const radians = (heading * Math.PI) / 180;
    target = {
      x: current.x - Math.sin(radians) * targetAhead,
      z: current.z - Math.cos(radians) * targetAhead,
    };
  } else {
    // 2D 正北保留原有“当前点与下一动作同框”的前视逻辑。
    const minAhead = distance * 0.12;
    const maxAhead = distance * 0.22;
    const estimatedAhead = nextAction ? actionDistance * 0.4 : Number.POSITIVE_INFINITY;
    const targetAhead = nextAction ? clamp(estimatedAhead, minAhead, maxAhead) : maxAhead;
    target = getNavigationPointAtDistance(
      index,
      Math.min(index.totalDistance, distanceAlongRoute + targetAhead),
    );
  }

  return {
    distance,
    heading,
    // 3D 沿路常态压低到 38°；临近路口抬到最高 48°，正面看到路口并配合推近强调。
    pitch: is3D ? 38 + 10 * actionFactor : undefined,
    x: target.x,
    z: target.z,
  };
}
