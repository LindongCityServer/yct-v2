/**
 * 轻量坐标网格索引：按固定边长分桶，查询时只遍历查询点所在格及相邻格，
 * 再用原始距离函数做精确判定。网格只负责缩小候选集，不改变距离语义。
 */
export interface SpatialCoordinateGrid {
  cellSize: number;
  coordinates: Array<[number, number]>;
  cells: Map<string, number[]>;
}

export function createSpatialCoordinateGrid(
  coordinates: Array<[number, number]>,
  cellSize: number,
): SpatialCoordinateGrid {
  const cells = new Map<string, number[]>();
  coordinates.forEach((coordinate, index) => {
    const key = coordinateCellKey(coordinate, cellSize);
    const bucket = cells.get(key);
    if (bucket) {
      bucket.push(index);
    } else {
      cells.set(key, [index]);
    }
  });
  return { cellSize, coordinates, cells };
}

/**
 * 返回半径内所有坐标的下标，按原始下标升序排列。
 * 升序保证调用方的遍历顺序与原全量过滤完全一致，避免分类计数等
 * 依赖插入顺序的结果出现漂移。
 */
export function collectNearbyCoordinateIndices(
  grid: SpatialCoordinateGrid,
  coordinate: [number, number],
  radius: number,
): number[] {
  const result: number[] = [];
  forEachNearbyCellIndex(grid, coordinate, radius, (index) => {
    if (coordinateDistance(coordinate, grid.coordinates[index]) <= radius) {
      result.push(index);
    }
  });
  return result.sort((left, right) => left - right);
}

export function hasNearbyCoordinate(
  grid: SpatialCoordinateGrid,
  coordinate: [number, number],
  radius: number,
): boolean {
  let found = false;
  forEachNearbyCellIndex(grid, coordinate, radius, (index) => {
    if (!found && coordinateDistance(coordinate, grid.coordinates[index]) <= radius) {
      found = true;
    }
  });
  return found;
}

function forEachNearbyCellIndex(
  grid: SpatialCoordinateGrid,
  coordinate: [number, number],
  radius: number,
  visit: (index: number) => void,
): void {
  if (grid.coordinates.length === 0) {
    return;
  }
  const centerX = Math.floor(coordinate[0] / grid.cellSize);
  const centerZ = Math.floor(coordinate[1] / grid.cellSize);
  const cellRadius = Math.max(1, Math.ceil(radius / grid.cellSize));
  for (let offsetX = -cellRadius; offsetX <= cellRadius; offsetX += 1) {
    for (let offsetZ = -cellRadius; offsetZ <= cellRadius; offsetZ += 1) {
      const bucket = grid.cells.get(`${centerX + offsetX},${centerZ + offsetZ}`);
      if (!bucket) {
        continue;
      }
      for (const index of bucket) {
        visit(index);
      }
    }
  }
}

function coordinateCellKey(coordinate: [number, number], cellSize: number): string {
  return `${Math.floor(coordinate[0] / cellSize)},${Math.floor(coordinate[1] / cellSize)}`;
}

function coordinateDistance(left: [number, number], right: [number, number]): number {
  return Math.hypot(left[0] - right[0], left[1] - right[1]);
}
