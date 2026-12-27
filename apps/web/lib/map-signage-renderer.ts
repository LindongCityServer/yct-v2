import type { MapDirectionSignPlacement, PublicMapSignageSnapshot } from '@yct/contracts';
import { appPath } from './app-paths';

export const MAP_SIGN_NEAR_DISTANCE = 100;
export const MAP_SIGN_CULL_DISTANCE = 100;
export const MAP_SIGN_FADE_DISTANCE = 60;

export interface MapSignView {
  x: number;
  z: number;
  distance: number;
  flat: boolean;
}

export interface MapSignEntry {
  placement: PublicMapSignageSnapshot['placements'][number];
  frontUrl: string;
  backUrl?: string;
}

export function isMapSignNearView(view: MapSignView): boolean {
  return !view.flat && view.distance >= 0 && view.distance < MAP_SIGN_NEAR_DISTANCE;
}

export function getMapSignOpacity(distance: number): number {
  if (distance <= MAP_SIGN_FADE_DISTANCE) return 1;
  return Math.max(
    0,
    (MAP_SIGN_NEAR_DISTANCE - distance) / (MAP_SIGN_NEAR_DISTANCE - MAP_SIGN_FADE_DISTANCE),
  );
}

/** PlaneGeometry 正面法线是 +Z；游戏以北 (-Z) 为 0°，顺时针转向东 (+X)。 */
export function getMapSignPlaneYawRadians(yawDegrees: number): number {
  return Math.PI - (yawDegrees * Math.PI) / 180;
}

export function getMapSignSceneY(
  placement: Pick<MapDirectionSignPlacement, 'y' | 'groundY'>,
): number {
  return placement.y - placement.groundY;
}

const signImagePath = /^\/api\/map\/signage-images\/[a-f0-9]{24}\.(?:png|jpg|webp)$/;
const cell = (value: number) => Math.floor(value / MAP_SIGN_CULL_DISTANCE);

/** 仅对当前世界的已发布记录建索引，不创建网格或加载图像。静态信号与其他牌面共用这一通道。 */
export function buildMapSignIndex(snapshot: PublicMapSignageSnapshot, worldId: string) {
  const cells = new Map<string, MapSignEntry[]>();
  if (!worldId) return cells;
  const images = new Map<string, string>();
  for (const asset of snapshot.assets) {
    if (asset.status === 'published' && signImagePath.test(asset.imageUrl)) {
      images.set(asset.id, appPath(asset.imageUrl));
    }
  }
  for (const placement of snapshot.placements) {
    if (placement.worldId !== worldId || placement.status !== 'published') continue;
    const frontUrl = images.get(placement.assetId);
    const backUrl =
      placement.backAssetId === undefined ? undefined : images.get(placement.backAssetId);
    if (!frontUrl || (placement.backAssetId !== undefined && !backUrl)) continue;
    const key = `${cell(placement.x)},${cell(placement.z)}`;
    const bucket = cells.get(key) ?? [];
    bucket.push({ placement, frontUrl, backUrl });
    cells.set(key, bucket);
  }
  return cells;
}

/** 格网边长等于裁剪半径，查询视图锚点所在格及相邻八格即可。 */
export function getNearbyMapSigns(
  cells: ReadonlyMap<string, MapSignEntry[]>,
  view: MapSignView,
): Map<MapSignEntry, number> {
  const nearby = new Map<MapSignEntry, number>();
  if (!isMapSignNearView(view)) return nearby;
  const x = cell(view.x);
  const z = cell(view.z);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const entries = cells.get(`${x + dx},${z + dz}`);
      if (!entries) continue;
      for (const entry of entries) {
        const { placement } = entry;
        const radius = Math.hypot(placement.x - view.x, placement.z - view.z);
        if (radius < MAP_SIGN_CULL_DISTANCE) {
          nearby.set(entry, getMapSignOpacity(Math.max(view.distance, radius)));
        }
      }
    }
  }
  return nearby;
}

export function moveMapSignLane<T>(lanes: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (index < 0 || index >= lanes.length || target < 0 || target >= lanes.length) return [...lanes];
  const result = [...lanes];
  [result[index], result[target]] = [result[target]!, result[index]!];
  return result;
}
