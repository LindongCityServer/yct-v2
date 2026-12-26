import { fillMapTileTemplate } from './map-tile-templates';

/** 与地图组件一致的瓦片尺寸与缩放边界；SSR preload 与客户端必须共用。 */
export const mapTileSize = 256;
export const mapTileZoomBounds = { min: -7, max: 3 } as const;

/** 无深链参数时的初始视图，与 map-stage 的 mapDefaults 保持一致。 */
export const mapTileDefaultView = {
  centerX: -945,
  centerZ: -876,
  zoom: 0,
} as const;

export interface MapTileView {
  centerX: number;
  centerZ: number;
  zoom: number;
}

/** 与地图组件一致的层级换算：先取整，再夹到 [-7, 3]。 */
export function getMapTileZoom(zoom: number): number {
  return Math.max(mapTileZoomBounds.min, Math.min(mapTileZoomBounds.max, Math.round(zoom)));
}

export function getMapTileScale(zoom: number): number {
  return 2 ** zoom;
}

/** 世界坐标在指定瓦片层级的瓦片下标；与 buildVisibleTiles 的 floor 公式一致。 */
export function getMapTileIndex(coordinate: number, tileZoom: number): number {
  return Math.floor((coordinate * getMapTileScale(tileZoom)) / mapTileSize);
}

/** 填充瓦片模板；{z}/{x}/{y}/{xd}/{yd} 的语义与地图组件一致。 */
export function buildMapTileUrl(
  template: string,
  zoom: number,
  tileX: number,
  tileZ: number,
): string {
  return fillMapTileTemplate(template, {
    z: String(zoom),
    x: String(tileX),
    y: String(tileZ),
    xd: String(Math.floor(tileX / 10)),
    yd: String(Math.floor(tileZ / 10)),
  });
}

/**
 * SSR 首屏 3×3 preload：以中心瓦片为原点取邻域。
 *
 * 只依赖同步输入，不发请求；视口尺寸未知时固定 9 张，超出视口的瓦片作为预取。
 */
export function buildMapTilePreloadUrls(input: {
  radius?: number;
  template: string;
  view: MapTileView;
}): string[] {
  const tileZoom = getMapTileZoom(input.view.zoom);
  const centerTileX = getMapTileIndex(input.view.centerX, tileZoom);
  const centerTileZ = getMapTileIndex(input.view.centerZ, tileZoom);
  const radius = Math.max(0, Math.min(2, Math.trunc(input.radius ?? 1)));
  const urls: string[] = [];
  for (let deltaX = -radius; deltaX <= radius; deltaX += 1) {
    for (let deltaZ = -radius; deltaZ <= radius; deltaZ += 1) {
      urls.push(
        buildMapTileUrl(
          input.template,
          tileZoom,
          centerTileX + deltaX,
          centerTileZ + deltaZ,
        ),
      );
    }
  }
  return urls;
}

/**
 * 从深链解析 SSR preload 用的视图：只读 `?x=&z=`（分享卡片/线路详情）与历史视图的
 * `?hx=&hz=`。全部为同步字符串解析，不读取任何接口。
 *
 * 不读取 `?zoom=` / `?hzoom=`：客户端从来不应用这两个参数——单点取景走
 * `fitCoordinatesToMapView`，其 `getZoomToFitCoordinates` 对单点固定返回
 * `max(fallbackZoom, 0)`，即默认层级 0；按 `?zoom=` 预加载会和客户端实际视图错层。
 * 历史图层（`?hv=`）由 page.tsx 直接跳过 preload，`hzoom` 同样没有意义。
 */
export function readMapTileViewFromSearchParams(params: {
  get(name: string): string | null;
}): MapTileView {
  const centerX =
    parseFiniteNumber(params.get('x')) ??
    parseFiniteNumber(params.get('hx')) ??
    mapTileDefaultView.centerX;
  const centerZ =
    parseFiniteNumber(params.get('z')) ??
    parseFiniteNumber(params.get('hz')) ??
    mapTileDefaultView.centerZ;
  return { centerX, centerZ, zoom: mapTileDefaultView.zoom };
}

function parseFiniteNumber(value: string | null): number | null {
  if (value === null || value.trim() === '') {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
