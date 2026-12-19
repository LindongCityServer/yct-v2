import type { ReactNode } from 'react';

interface MapStageSkeletonProps {
  ariaLabel: string;
  /** 可读状态文案；由 loader 注入，保留原来的 role=status 语义。 */
  status?: ReactNode;
}

/**
 * 地图首屏骨架：纯展示、无状态，可由服务端渲染进 `/map` 的 HTML。
 *
 * 尺寸与真实 `.map-stage` 共用同一组 CSS 变量；瓦片、工具栏、HUD、侧栏只做占位，
 * 不包含任何地图数据或网络请求。
 */
export function MapStageSkeleton({ ariaLabel, status }: MapStageSkeletonProps) {
  return (
    <section
      className="map-stage map-stage-skeleton"
      aria-label={ariaLabel}
      aria-busy="true"
      data-testid="map-stage-skeleton"
    >
      <div className="map-skeleton-canvas" aria-hidden="true">
        <div className="map-skeleton-tiles">
          {Array.from({ length: 9 }, (_, index) => (
            <span key={index} className="map-skeleton-tile" />
          ))}
        </div>
        <div className="map-skeleton-toolbar">
          <span className="map-skeleton-pill" />
          <span className="map-skeleton-pill map-skeleton-pill-short" />
        </div>
        <div className="map-skeleton-sidebar">
          <span className="map-skeleton-line map-skeleton-line-title" />
          <span className="map-skeleton-line" />
          <span className="map-skeleton-line map-skeleton-line-short" />
          <span className="map-skeleton-card" />
          <span className="map-skeleton-card" />
        </div>
        <div className="map-skeleton-hud">
          <span className="map-skeleton-pill map-skeleton-pill-hud" />
        </div>
      </div>
      {status}
    </section>
  );
}
