/** OpenMap 图坐标：X 向右、Y 向下（向南），不是经纬度。 */
export type OpenMapLoopDirection = 'clockwise' | 'counterclockwise' | 'unknown';

/** 按原始站序的闭合多边形有向面积判定；缺坐标或退化时不猜方向。 */
export function inferOpenMapLoopDirection(
  points: ReadonlyArray<{ x: number; y: number } | undefined>,
): OpenMapLoopDirection {
  if (
    points.length < 3 ||
    points.some((point) => !point || !Number.isFinite(point.x) || !Number.isFinite(point.y))
  ) {
    return 'unknown';
  }
  const valid = points as ReadonlyArray<{ x: number; y: number }>;
  if (new Set(valid.map(({ x, y }) => `${x},${y}`)).size < 3) return 'unknown';
  const origin = valid[0]!;
  let twiceArea = 0;
  let scale = 0;
  for (let index = 0; index < valid.length; index += 1) {
    const point = valid[index]!;
    const next = valid[(index + 1) % valid.length]!;
    const x = point.x - origin.x;
    const y = point.y - origin.y;
    const nextX = next.x - origin.x;
    const nextY = next.y - origin.y;
    twiceArea += x * nextY - nextX * y;
    scale = Math.max(scale, Math.abs(x), Math.abs(y));
  }
  if (Math.abs(twiceArea) <= Math.max(1, scale * scale) * 1e-10) return 'unknown';
  return twiceArea > 0 ? 'clockwise' : 'counterclockwise';
}
