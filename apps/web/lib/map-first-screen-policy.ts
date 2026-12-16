/**
 * 地图首屏分级超时。
 *
 * 底图决定用户是否“看到地图”，给最短的 5s；标记需要首次构建道路图与线路投影，
 * 放宽到 12s；POI 分类、空间参数、行政区属于非关键路径，8s 超时后静默降级。
 * 任一级超时只影响自己，不再让整屏一起等到 20s。
 */
export const mapFirstScreenTimeouts = {
  tiles: 5_000,
  markers: 12_000,
  deferred: 8_000,
} as const;
