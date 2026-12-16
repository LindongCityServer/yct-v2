/**
 * 地图首屏分级超时。
 *
 * 阈值来自生产实测（2026-12-16，`https://yct.shangxiaoguan.top`，各接口 10-20 次采样）：
 * - `/api/map/tile-providers`：TTFB P95 0.11s → 给 5s 只用于兜住冷启动/CDN 抖动；
 * - `/api/map/markers`（582KB，`no-store`）：TTFB P50 1.00s、P95 3.84s，总耗时 P95 4.25s
 *   → 取 8s，约为 P95 的 1.9 倍；本地 16.2s 是沙箱无法直连上游导致的超时，不是生产数据；
 * - POI 分类/空间参数/行政区：生产 P95 0.09s，且在标记之后加载（快照已热）→ 6s。
 * 标记超时后只重试一次（6s），最坏 8s + 6s = 14s，不再让整屏等到 20s。
 */
export const mapFirstScreenTimeouts = {
  tiles: 5_000,
  markers: 8_000,
  deferred: 6_000,
} as const;
