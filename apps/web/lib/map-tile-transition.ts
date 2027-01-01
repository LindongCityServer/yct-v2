import { fillMapTileTemplate } from './map-tile-templates';

export const tileFadeMs = 220;

export function buildTransitionTileUrl(
  template: string,
  zoom: number,
  x: number,
  z: number,
): string {
  const url = fillMapTileTemplate(template, {
    z: String(zoom),
    x: String(x),
    y: String(z),
    xd: String(Math.floor(x / 10)),
    yd: String(Math.floor(z / 10)),
  });
  // img / TextureLoader 看不到 X-YCT-Tile-Empty，不能把代理的透明占位图当成新图。
  return url.startsWith('/') && url.includes('/api/map/tile-proxy?source=')
    ? `${url}&empty=error`
    : url;
}

export interface MapTile {
  id: string;
  url: string;
  zoom: number;
  x: number;
  z: number;
}

export type TilePhase = 'pending' | 'fading' | 'visible' | 'missing' | 'leaving';

export interface TileFrame {
  tile: MapTile;
  phase: TilePhase;
}

export interface TileStack {
  backdrop: TileFrame[];
  current: TileFrame[];
  /** 已离开当前视野、但仍需从当前不透明度淡出的瓦片。 */
  departing: TileFrame[];
}

// 两个层级的网格严格嵌套。负坐标也要向下取整，不能截断到零。
function overlaps(a: MapTile, b: MapTile): boolean {
  const parent = a.zoom < b.zoom ? a : b;
  const child = parent === a ? b : a;
  const ratio = 2 ** (child.zoom - parent.zoom);
  return Math.floor(child.x / ratio) === parent.x && Math.floor(child.z / ratio) === parent.z;
}

/** 仅保留仍有区域未被新图完全覆盖的旧瓦片，不为旧层发起任何新请求。 */
function pruneBackdrop(backdrop: TileFrame[], current: TileFrame[]): TileFrame[] {
  if (!backdrop.length) return backdrop;
  const uncovered = current.filter((frame) => frame.phase !== 'visible');
  return backdrop.filter(({ tile }) => uncovered.some((next) => overlaps(tile, next.tile)));
}

function dedupeFrames(frames: TileFrame[]): TileFrame[] {
  return [...new Map(frames.map((frame) => [frame.tile.id, frame])).values()];
}

export function updateTileStack(
  previous: TileStack,
  tiles: MapTile[],
  reducedMotion = false,
): TileStack {
  const currentIds = new Set(tiles.map((tile) => tile.id));
  const existing = new Map(previous.current.map((frame) => [frame.tile.id, frame]));
  const changedZoom = previous.current[0]?.tile.zoom !== tiles[0]?.zoom;
  if (changedZoom) {
    // 连续跨级时保留已画出的中间层；反向缩放直接复用原图，不再等待第二次 load。
    for (const frame of previous.backdrop) existing.set(frame.tile.id, frame);
  }
  // 淡出途中重新进入视野的瓦片无需重新下载，直接从当前不透明度淡回。
  for (const frame of previous.departing) {
    if (!existing.has(frame.tile.id)) existing.set(frame.tile.id, frame);
  }
  let current = tiles.map((tile): TileFrame => {
    const frame = existing.get(tile.id);
    if (!frame) return { tile, phase: 'pending' };
    if (frame.phase !== 'leaving') return frame;
    return { tile: frame.tile, phase: reducedMotion ? 'visible' : 'fading' };
  });
  let backdrop = changedZoom
    ? [
        ...previous.backdrop.filter(({ tile }) => tile.zoom !== tiles[0]?.zoom),
        ...previous.current.filter(({ phase }) => phase === 'visible' || phase === 'fading'),
      ].filter(({ tile }) => !currentIds.has(tile.id))
    : previous.backdrop.filter(({ tile }) => !currentIds.has(tile.id));
  backdrop = dedupeFrames(backdrop);
  if (changedZoom && !reducedMotion && backdrop.length) {
    // 反向缩放时，缓存中的目标瓦片虽然已经加载，仍要覆盖在上一级旧图上淡入。
    for (let index = 0; index < current.length; index += 1) {
      const frame = current[index];
      if (frame.phase === 'visible' && backdrop.some(({ tile }) => overlaps(tile, frame.tile))) {
        current[index] = { tile: frame.tile, phase: 'fading' };
      }
    }
  }
  backdrop = pruneBackdrop(backdrop, current);

  if (reducedMotion) return { current, backdrop, departing: [] };
  const retainedIds = new Set([
    ...current.map(({ tile }) => tile.id),
    ...backdrop.map(({ tile }) => tile.id),
  ]);
  const departing = new Map(
    previous.departing
      .filter(({ tile }) => !retainedIds.has(tile.id))
      .map((frame) => [frame.tile.id, frame]),
  );
  // 已显示或正在淡入的瓦片离开视野时先淡出；从未显示的请求直接取消。
  for (const frame of [...previous.current, ...previous.backdrop]) {
    if (frame.phase !== 'visible' && frame.phase !== 'fading') continue;
    if (retainedIds.has(frame.tile.id)) continue;
    departing.set(frame.tile.id, { tile: frame.tile, phase: 'leaving' });
  }
  return { current, backdrop, departing: [...departing.values()] };
}

export function tileReadyPhase(reducedMotion: boolean): TilePhase {
  return reducedMotion ? 'visible' : 'fading';
}

export function prefersReducedTileMotion(): boolean {
  return (
    document.documentElement.dataset.motion === 'reduced' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function setTilePhase(stack: TileStack, tile: MapTile, phase: TilePhase): TileStack {
  // 用对象身份而不是 URL 匹配，避免迟到的回调接管已离开视野又重新进入的瓦片。
  const index = stack.current.findIndex((frame) => frame.tile === tile);
  if (index < 0) {
    if (phase !== 'visible' || !stack.backdrop.some((frame) => frame.tile === tile)) return stack;
    const backdrop = stack.backdrop.map((frame) => (frame.tile === tile ? { tile, phase } : frame));
    return { ...stack, backdrop };
  }
  const current = stack.current.slice();
  current[index] = { tile, phase };
  if (phase !== 'visible' || !stack.backdrop.length) return { ...stack, current };
  // 只检查刚被覆盖的旧瓦片。缩小时一张新图可以直接替换多张旧图。
  const backdrop = stack.backdrop.filter(({ tile: old }) => {
    if (!overlaps(old, tile)) return true;
    return (
      old.zoom < tile.zoom &&
      current.some((next) => next.phase !== 'visible' && overlaps(old, next.tile))
    );
  });
  return { ...stack, current, backdrop };
}

export function removeLeavingTile(stack: TileStack, tile: MapTile): TileStack {
  const departing = stack.departing.filter((frame) => frame.tile !== tile);
  return departing.length === stack.departing.length ? stack : { ...stack, departing };
}
