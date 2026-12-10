'use client';

import type { MapMarkerSnapshot } from '@yct/contracts';
import type { CSSProperties } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { appPath } from '../lib/app-paths';
import { useI18n } from '../lib/client-i18n';
import {
  buildMap3DShapes,
  getMap3DMarkerCenter,
  isMap3DAreaGeometry,
  type Map3DShape,
} from '../lib/map-3d';
import { isMapRoadGeometryMarker, orderMapRoadCoordinates } from '../lib/map-road-geometry';
import { resolvePoiSemanticColor } from '../lib/map-poi-semantic-colors';

/** 与 map-stage.tsx 中同名函数保持一致，但单独在此声明避免跨组件耦合。 */
function toMarkerIconUrl(fileName: string, baseUrl: string): string {
  if (!fileName) return '';
  if (/^https?:\/\//i.test(fileName)) return fileName;
  if (fileName.startsWith('/')) return appPath(fileName);
  if (!baseUrl) return fileName;
  return new URL(fileName.replace(/^\/+/, ''), baseUrl).toString();
}

/**
 * 字体是否已加载完毕。模块级单次判断，确保纹理只在 HarmonyOS Sans SC 可用后生成。
 * document.fonts.ready 在首帧之后才 resolve，所以默认值为 false。
 */
let fontsLoaded = false;

/** 图标图片缓存：undefined = 未启动加载；null = 加载失败或无图标；HTMLImageElement = 已就绪。 */
const iconImageCache = new Map<string, HTMLImageElement | null>();
/** 正在加载中的图标 URL，避免重复发起请求。 */
const iconLoadingUrls = new Set<string>();
/** 图标加载完成后需要重绘标签的回调。 */
let iconLoadListeners: Array<() => void> = [];
/**
 * invalidateLabelTextureCache() 被调用后置 true；syncLabelSprites 看到此标志后
 * 先销毁全部旧 sprite 再重建，保证主题切换/图标到达后纹理全部更新。
 */
let labelTextureCacheInvalidatedFlag = false;

/**
 * 请求加载图标；返回当前缓存状态。
 * - 返回 undefined：图标正在加载，调用方应跳过本帧并等待通知重建。
 * - 返回 null：没有图标（空文件名 / 加载失败），直接文字渲染。
 * - 返回 HTMLImageElement：图标已就绪，合并进纹理。
 */
function requestMarkerIconImage(
  fileName: string | undefined,
  baseUrl: string,
): HTMLImageElement | null | undefined {
  const url = fileName ? toMarkerIconUrl(fileName, baseUrl) : '';
  if (!url) return null; // 无图标 → null，直接文字渲染
  const cached = iconImageCache.get(url);
  if (cached !== undefined) return cached;
  if (!iconLoadingUrls.has(url)) {
    iconLoadingUrls.add(url);
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      iconImageCache.set(url, image);
      iconLoadingUrls.delete(url);
      for (const listener of iconLoadListeners) listener();
    };
    image.onerror = () => {
      iconImageCache.set(url, null); // 失败 → null
      iconLoadingUrls.delete(url);
      for (const listener of iconLoadListeners) listener();
    };
    image.src = url;
  }
  return undefined; // 加载中
}



const tileSize = 256;
const tilePixelSize = 256;
const cameraFov = 50;
const minPitch = 12;
const maxPitch = 88;
const maxTileCountPerAxis = 9;
/** 3D 视图里的高度夸张系数；真实 1 格高度在俯视城市尺度下太薄。 */
const volumeHeightScale = 1.9;

interface Map3DViewProps {
  markers: MapMarkerSnapshot['markers'];
  areaColorByCategory: ReadonlyMap<string, string>;
  courtyardAreaIds: ReadonlySet<string>;
  focusedMarkerId: string | null;
  initialCenterX: number;
  initialCenterZ: number;
  initialZoom: number;
  tileTemplate: string;
  /** 图标 URL 前缀，与 2D 地图 markerIconBaseUrl 一致。 */
  markerIconBaseUrl?: string;
  /** 与 2D 地图一致：卫星模式铺瓦片，路网/交通模式用纯色底 + 区域染色 + 道路线。 */
  browseMode?: 'satellite' | 'road-network' | 'traffic';
  initialPitch?: number;
  initialHeading?: number;
  /** 与地图页图层开关对齐：标记点/玩家/线要素。 */
  showMarkers?: boolean;
  showPlayers?: boolean;
  showLinearFeatures?: boolean;
  onClose: () => void;
  onSelectMarker: (marker: MapMarkerSnapshot['markers'][number]) => void;
}

interface LabelEntry {
  /** 标签实例 id；道路名可能沿同一条路生成多个实例。 */
  id: string;
  /** 实际 POI marker id，点击/选中用。 */
  markerId: string;
  label: string;
  color: string;
  world: [number, number, number];
  marker: MapMarkerSnapshot['markers'][number];
  /** 道路名优先级低于 POI，碰撞时让 POI 标签先保留。 */
  kind?: 'poi' | 'road';
  /** 道路/院落标签使用更大的字距。 */
  letterSpacing?: number;
  /** 道路标签沿道路方向的采样切线（世界 X/Z），用于旋转文字。 */
  direction?: [number, number];
  /** 同一个道路名的逐字 token 共享 groupKey，碰撞时整组一起显隐。 */
  groupKey?: string;
  /** 编号出入口徽标：显示图标而不是文字。 */
  badge?: boolean;
  badgeColor?: string;
  /** 预加载完毕的图标图片，纹理生成时用于图标 + 文字合成。 */
  iconImage?: HTMLImageElement | null;
}

/** 道路名按“每个汉字 / 每段数字或字母”切分，逐字做锚点。 */
function splitRoadLabelTokens(label: string): string[] {
  const tokens: string[] = [];
  let buffer = '';
  for (const character of Array.from(label)) {
    if (/[0-9A-Za-z]/.test(character)) {
      buffer += character;
      continue;
    }
    if (buffer) {
      tokens.push(buffer);
      buffer = '';
    }
    tokens.push(character);
  }
  if (buffer) tokens.push(buffer);
  return tokens;
}

/** 估算 token 在屏幕上的宽度，用于沿道路排布锚点。 */
function estimateLabelTokenScreenWidth(token: string): number {
  let width = 0;
  for (const character of Array.from(token)) {
    if (/[\u3000-\u9fff\uff00-\uffef]/.test(character)) {
      width += 21;
    } else if (/[0-9A-Za-z]/.test(character)) {
      width += 12;
    } else {
      width += 10;
    }
  }
  return width;
}

/** 与 2D 地图一致的动态符号解析：出入口图标名会生成编号徽标。 */
function resolveMarkerDynamicSymbol(
  marker: MapMarkerSnapshot['markers'][number],
): NonNullable<NonNullable<MapMarkerSnapshot['markers'][number]['spatial']>['dynamicSymbol']> | undefined {
  if (marker.spatial?.dynamicSymbol) return marker.spatial.dynamicSymbol;
  const iconBase = (marker.iconFileName ?? '')
    .trim()
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.[^.]+$/, '')
    .toLowerCase();
  const metroExit = /^exit-([a-z0-9-]+)$/.exec(iconBase ?? '');
  if (metroExit?.[1]) return { kind: 'metro_exit', ref: metroExit[1].toUpperCase() };
  return undefined;
}

/** 编号出入口只保留图标，不在 3D 视图里显示文字标签。 */
function isNumberedEntranceMarker(marker: MapMarkerSnapshot['markers'][number]): boolean {
  if (marker.categoryId !== 'metro-entrance' && marker.categoryId !== 'ordinary-entrance') {
    return false;
  }
  const symbol = resolveMarkerDynamicSymbol(marker);
  return symbol?.kind === 'metro_exit' && Boolean(symbol.ref);
}

/** 兼容旧数据：道路既可能是 LineString，也可能是散点 MultiPoint（需按最近邻排序）。 */
function getRoadPathCoordinates(
  marker: MapMarkerSnapshot['markers'][number],
): Array<[number, number]> | null {
  if (marker.geometry.type === 'LineString') return marker.geometry.coordinates;
  if (marker.geometry.type === 'MultiPoint') {
    return orderMapRoadCoordinates(marker.geometry.coordinates);
  }
  return null;
}

/** 道路折线：累计长度用于沿轨迹按距离取点，而不是绑在固定拐点上。 */
interface RoadPath {
  points: Array<[number, number]>;
  cumulative: number[];
  totalLength: number;
}

function buildRoadPath(coordinates: Array<[number, number]>): RoadPath | null {
  if (coordinates.length < 2) return null;
  const cumulative: number[] = [0];
  for (let index = 1; index < coordinates.length; index += 1) {
    const previous = coordinates[index - 1];
    const current = coordinates[index];
    if (!previous || !current) return null;
    const previousDistance = cumulative[index - 1] ?? 0;
    cumulative.push(
      previousDistance + Math.hypot(current[0] - previous[0], current[1] - previous[1]),
    );
  }
  const totalLength = cumulative[cumulative.length - 1] ?? 0;
  if (totalLength < 1) return null;
  return { points: coordinates, cumulative, totalLength };
}

/** 沿道路取指定距离处的点和切线。 */
function pointAtDistance(
  path: RoadPath,
  distance: number,
): { point: [number, number]; direction: [number, number] } | null {
  if (distance < 0 || distance > path.totalLength) return null;
  for (let index = 1; index < path.points.length; index += 1) {
    const end = path.cumulative[index] ?? 0;
    if (distance > end) continue;
    const start = path.cumulative[index - 1] ?? 0;
    const from = path.points[index - 1];
    const to = path.points[index];
    if (!from || !to) return null;
    const length = end - start;
    const ratio = length > 0 ? Math.min(1, Math.max(0, (distance - start) / length)) : 0;
    return {
      point: [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio],
      direction: length > 0 ? [(to[0] - from[0]) / length, (to[1] - from[1]) / length] : [1, 0],
    };
  }
  return null;
}

/** 只收集真正的交叉路口（多条道路共享的拐点），道路自身拐点不再阻挡标签。 */
function collectRoadIntersections(
  lineMarkers: MapMarkerSnapshot['markers'],
): Array<[number, number]> {
  const vertexOwners = new Map<string, { point: [number, number]; owners: Set<string> }>();
  for (const marker of lineMarkers) {
    const coordinates = getRoadPathCoordinates(marker);
    if (!coordinates) continue;
    for (const coordinate of coordinates) {
      const key = `${coordinate[0].toFixed(1)}:${coordinate[1].toFixed(1)}`;
      const entry = vertexOwners.get(key) ?? {
        point: [coordinate[0], coordinate[1]] as [number, number],
        owners: new Set<string>(),
      };
      entry.owners.add(marker.id);
      vertexOwners.set(key, entry);
    }
  }
  const intersections: Array<[number, number]> = [];
  for (const entry of vertexOwners.values()) {
    if (entry.owners.size >= 2) intersections.push(entry.point);
  }
  return intersections;
}

/**
 * 沿道路自动选标签锚点：按间距取点、避开道路两端，并远离真正的交叉路口；
 * 道路自身的拐点不再限制锚点位置，拐点之间也可以放标签。
 */
function pickRoadLabelAnchors(
  path: RoadPath,
  spacing: number,
  intersectionClearance: number,
  intersections: Array<[number, number]>,
  maxCount: number,
): Array<{ distance: number; point: [number, number]; direction: [number, number] }> {
  const anchors: Array<{ distance: number; point: [number, number]; direction: [number, number] }> =
    [];
  const endMargin = Math.min(140, Math.max(36, path.totalLength * 0.18));
  const start = endMargin;
  const end = path.totalLength - endMargin;
  if (end <= start) return anchors;
  const step = Math.max(70, spacing);
  for (let target = start + step / 2; target <= end && anchors.length < maxCount; target += step) {
    const sample = pointAtDistance(path, target);
    if (!sample) continue;
    const blocked = intersections.some(
      (intersection) =>
        Math.hypot(intersection[0] - sample.point[0], intersection[1] - sample.point[1]) <
        intersectionClearance,
    );
    if (blocked) continue;
    anchors.push({ distance: target, point: sample.point, direction: sample.direction });
  }
  return anchors;
}

function isDarkTheme(): boolean {
  const root = document.documentElement;
  return (
    root.dataset.colorScheme === 'dark' ||
    (root.dataset.colorScheme !== 'light' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches)
  );
}

function buildTileUrl(template: string, zoom: number, tileX: number, tileZ: number): string {  return template
    .replaceAll('{z}', String(zoom))
    .replaceAll('{xd}', String(Math.floor(tileX / 10)))
    .replaceAll('{yd}', String(Math.floor(tileZ / 10)))
    .replaceAll('{x}', String(tileX))
    .replaceAll('{y}', String(tileZ));
}

function pushVertex(
  positions: number[],
  colors: number[],
  x: number,
  y: number,
  z: number,
  color: THREE.Color,
) {
  positions.push(x, y, z);
  colors.push(color.r, color.g, color.b);
}

const labelTextureCache = new Map<string, { texture: THREE.CanvasTexture; aspect: number }>();

/** 主题切换时清空纹理缓存，确保描边色重建。由 Map3DView 在深色/浅色切换时调用。 */
function invalidateLabelTextureCache(): void {
  for (const entry of labelTextureCache.values()) entry.texture.dispose();
  labelTextureCache.clear();
  labelTextureCacheInvalidatedFlag = true;
}

/** 把标签文字画到 canvas 纹理上，作为参与深度测试的 3D sprite 使用。 */
/** 与 2.5D 地图标签保持一致：描边取地图主题的完全不透明卡片色。 */
function getMapLabelStrokeColor(): string {
  if (typeof document === 'undefined') return '#ffffff';
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue('--map-poi-label-stroke-solid')
    .trim();
  return value || '#ffffff';
}

/**
 * 生成文字标签纹理（带图标前缀）。
 * - 缓存键包含描边色，主题切换后 invalidateLabelTextureCache() 令旧纹理失效。
 * - 只有在 fontsLoaded 为 true 时才写入缓存；字体尚未就绪时每次重新绘制。
 * - iconImage 存在时在文字左侧绘制图标。
 */
function getLabelTexture(
  label: string,
  color: string,
  letterSpacing = 0,
  iconImage?: HTMLImageElement | null,
  hovered = false,
): {
  texture: THREE.CanvasTexture;
  aspect: number;
} {
  const strokeColor = getMapLabelStrokeColor();
  // null = icon failed → text-only, cached with '' key suffix
  // HTMLImageElement = icon ready → cached with 'icon' key suffix
  // (undefined = still loading → caller should not call this function)
  const iconSuffix = iconImage instanceof HTMLImageElement ? 'icon' : '';
  const cacheKey = `${strokeColor}|${color}|${letterSpacing}|${label}|${iconSuffix}|${hovered ? 'h' : ''}`;
  const cached = labelTextureCache.get(cacheKey);
  if (cached) return cached;
  const fontSize = 32;
  // 悬停态参考 2D 标签：分类色 16% 底 + 额外内边距 + 圆角。
  const paddingX = hovered ? 12 : 8;
  const paddingY = hovered ? 12 : 10;
  const iconSize = iconImage ? fontSize : 0;
  const iconGap = iconImage ? 6 : 0;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) {
    const texture = new THREE.CanvasTexture(canvas);
    return { texture, aspect: 1 };
  }
  const font = `900 ${fontSize}px "HarmonyOS Sans SC", "Microsoft YaHei", sans-serif`;
  context.font = font;
  const characters = Array.from(label);
  const characterWidths = characters.map((character) => context.measureText(character).width);
  const textWidth = Math.ceil(
    characterWidths.reduce((sum, width, index) => sum + width + (index > 0 ? letterSpacing : 0), 0),
  );
  canvas.width = Math.max(8, iconSize + iconGap + textWidth + paddingX * 2);
  canvas.height = fontSize + paddingY * 2;
  // 悬停底色：分类色 16% 不透明，圆角与 2D 一致的 4px 观感（按纹理比例放大）。
  if (hovered) {
    const radius = 10;
    const w = canvas.width;
    const h = canvas.height;
    context.beginPath();
    context.moveTo(radius, 0);
    context.arcTo(w, 0, w, h, radius);
    context.arcTo(w, h, 0, h, radius);
    context.arcTo(0, h, 0, 0, radius);
    context.arcTo(0, 0, w, 0, radius);
    context.closePath();
    const bg = new THREE.Color(color);
    context.fillStyle = `rgba(${Math.round(bg.r * 255)}, ${Math.round(bg.g * 255)}, ${Math.round(bg.b * 255)}, 0.16)`;
    context.fill();
  }
  context.font = font;
  context.textBaseline = 'middle';
  context.textAlign = 'left';
  context.lineJoin = 'round';
  context.strokeStyle = strokeColor;
  context.lineWidth = 8;
  const baselineY = canvas.height / 2;
  // 图标
  if (iconImage) {
    context.drawImage(iconImage, paddingX, paddingY, iconSize, iconSize);
  }
  let cursorX = paddingX + iconSize + iconGap;
  if (letterSpacing <= 0) {
    context.strokeText(label, cursorX, baselineY);
    context.fillStyle = color;
    context.fillText(label, cursorX, baselineY);
  } else {
    // 逐字绘制并加字距；道路名和院落名用更大的字距，避免挤在一起。
    characters.forEach((character, index) => {
      context.strokeText(character, cursorX, baselineY);
      context.fillStyle = color;
      context.fillText(character, cursorX, baselineY);
      cursorX += (characterWidths[index] ?? 0) + letterSpacing;
    });
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const result = { texture, aspect: canvas.width / canvas.height };
  // 只有字体已加载时才写入长期缓存；否则本次纹理不缓存，下帧用真实字体重绘。
  if (fontsLoaded) {
    labelTextureCache.set(cacheKey, result);
  }
  return result;
}

const badgeTextureCache = new Map<string, { texture: THREE.CanvasTexture; aspect: number }>();

/** 编号出入口徽标：白底、灰边、灰字，只显示编号不显示文字。 */
function getBadgeTexture(ref: string): { texture: THREE.CanvasTexture; aspect: number } {
  const cacheKey = ref;
  const cached = badgeTextureCache.get(cacheKey);
  if (cached) return cached;
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) {
    const texture = new THREE.CanvasTexture(canvas);
    return { texture, aspect: 1 };
  }
  const radius = 22;
  context.beginPath();
  context.moveTo(radius, 2);
  context.arcTo(size - 2, 2, size - 2, size - 2, radius);
  context.arcTo(size - 2, size - 2, 2, size - 2, radius);
  context.arcTo(2, size - 2, 2, 2, radius);
  context.arcTo(2, 2, size - 2, 2, radius);
  context.closePath();
  context.fillStyle = '#ffffff';
  context.fill();
  context.lineWidth = 8;
  context.strokeStyle = '#94a3b8';
  context.stroke();
  context.font = '900 58px "HarmonyOS Sans SC", "Microsoft YaHei", sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillStyle = '#64748b';
  context.fillText(ref, size / 2, size / 2 + 4);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const result = { texture, aspect: 1 };
  badgeTextureCache.set(cacheKey, result);
  return result;
}

function buildVolumeMesh(shape: Map3DShape): THREE.Mesh | null {
  const outer = shape.rings[0];
  if (!outer || outer.length < 3) return null;
  const positions: number[] = [];
  const colors: number[] = [];
  const height = shape.height * volumeHeightScale;
  const contour = outer.map(([x, z]) => new THREE.Vector2(x, z));

  if (height <= 0.01) {
    const color = new THREE.Color(shape.flatColor);
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    for (const face of faces) {
      const [a, b, c] = face;
      const pointA = contour[a];
      const pointB = contour[b];
      const pointC = contour[c];
      if (!pointA || !pointB || !pointC) continue;
      pushVertex(positions, colors, pointA.x, 0.06, pointA.y, color);
      pushVertex(positions, colors, pointB.x, 0.06, pointB.y, color);
      pushVertex(positions, colors, pointC.x, 0.06, pointC.y, color);
    }
  } else {
    const roofColor = new THREE.Color(shape.roofColor).lerp(
      new THREE.Color(0x94a3b8),
      shape.selected ? 0 : 0.22,
    );
    const wallTint = new THREE.Color(0x1f2937);
    const wallColors = shape.wallColors.map((item) => new THREE.Color(item).lerp(wallTint, 0.45));
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    for (const face of faces) {
      const [a, b, c] = face;
      const pointA = contour[a];
      const pointB = contour[b];
      const pointC = contour[c];
      if (!pointA || !pointB || !pointC) continue;
      pushVertex(positions, colors, pointA.x, height, pointA.y, roofColor);
      pushVertex(positions, colors, pointB.x, height, pointB.y, roofColor);
      pushVertex(positions, colors, pointC.x, height, pointC.y, roofColor);
    }
    for (const ring of shape.rings) {
      for (let index = 0; index < ring.length; index += 1) {
        const [x1, z1] = ring[index]!;
        const [x2, z2] = ring[(index + 1) % ring.length]!;
        const edgeX = x2 - x1;
        const edgeZ = z2 - z1;
        const length = Math.hypot(edgeX, edgeZ);
        if (length < 0.01) continue;
        const normalX = edgeZ / length;
        const normalZ = -edgeX / length;
        const brightness = 0.6 + 0.2 * normalX - 0.04 * normalZ;
        const tone = Math.max(0, Math.min(3, Math.round((brightness - 0.5) / 0.1)));
        const color = wallColors[tone] ?? wallColors[0]!;
        pushVertex(positions, colors, x1, 0, z1, color);
        pushVertex(positions, colors, x2, 0, z2, color);
        pushVertex(positions, colors, x2, height, z2, color);
        pushVertex(positions, colors, x1, 0, z1, color);
        pushVertex(positions, colors, x2, height, z2, color);
        pushVertex(positions, colors, x1, height, z1, color);
      }
    }
  }

  if (positions.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  const flat = height <= 0.01;
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    // 体块半透明：仍写深度，保证前后遮挡关系稳定。
    opacity: flat ? Math.max(0.18, shape.flatOpacity) : shape.selected ? 0.9 : 0.74,
    depthWrite: true,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 2;
  mesh.userData.markerId = shape.markerId;
  if (!flat) {
    // 楼体轮廓线：让墙角和相交棱在 WebGL 里也能读出来。
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry, 24),
      new THREE.LineBasicMaterial({
        color: 0x1e293b,
        transparent: true,
        opacity: 0.55,
      }),
    );
    edges.renderOrder = 3;
    mesh.add(edges);
  }
  return mesh;
}

export function Map3DView({
  markers,
  areaColorByCategory,
  courtyardAreaIds,
  focusedMarkerId,
  initialCenterX,
  initialCenterZ,
  initialZoom,
  tileTemplate,
  markerIconBaseUrl = '',
  browseMode = 'satellite',
  initialPitch = 88,
  initialHeading = 0,
  showMarkers = true,
  showPlayers = true,
  showLinearFeatures = true,
  onClose,
  onSelectMarker,
}: Map3DViewProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const labelElementsRef = useRef(new Map<string, HTMLButtonElement>());
  const [pitch, setPitch] = useState(initialPitch);
  const [heading, setHeading] = useState(initialHeading);
  const [labelEntries, setLabelEntries] = useState<LabelEntry[]>([]);
  const [ready, setReady] = useState(false);

  const pitchRef = useRef(pitch);
  const headingRef = useRef(heading);
  pitchRef.current = pitch;
  headingRef.current = heading;

  const targetRef = useRef({ x: initialCenterX, z: initialCenterZ });
  const distanceRef = useRef(900);
  const markerById = useMemo(
    () => new Map(markers.map((marker) => [marker.id, marker])),
    [markers],
  );

  const shapes = useMemo(() => {
    const areas = markers.filter((marker) => isMap3DAreaGeometry(marker.geometry));
    return buildMap3DShapes(areas, {
      areaColorByCategory,
      courtyardAreaIds,
      focusedMarkerId,
    });
  }, [areaColorByCategory, courtyardAreaIds, focusedMarkerId, markers]);

  const pointMarkers = useMemo(
    () => markers.filter((marker) => marker.geometry.type === 'Point'),
    [markers],
  );
  const lineMarkers = useMemo(
    () =>
      markers.filter(
        (marker) =>
          marker.geometry.type === 'LineString' ||
          (marker.geometry.type === 'MultiPoint' && isMapRoadGeometryMarker(marker)),
      ),
    [markers],
  );

  // 动画循环里的回调只读这些 ref，避免闭包捕获首次渲染的旧数据。
  const shapesRef = useRef(shapes);
  const pointMarkersRef = useRef(pointMarkers);
  const lineMarkersRef = useRef(lineMarkers);
  const markerByIdRef = useRef(markerById);
  const focusedMarkerIdRef = useRef(focusedMarkerId);
  const areaColorRef = useRef(areaColorByCategory);
  const courtyardAreaIdsRef = useRef(courtyardAreaIds);
  const showMarkersRef = useRef(showMarkers);
  const showPlayersRef = useRef(showPlayers);
  const showLinearFeaturesRef = useRef(showLinearFeatures);
  const onSelectMarkerRef = useRef(onSelectMarker);
  const markerIconBaseUrlRef = useRef(markerIconBaseUrl);
  const labelEntriesRef = useRef<LabelEntry[]>([]);
  shapesRef.current = shapes;
  pointMarkersRef.current = pointMarkers;
  lineMarkersRef.current = lineMarkers;
  markerByIdRef.current = markerById;
  focusedMarkerIdRef.current = focusedMarkerId;
  areaColorRef.current = areaColorByCategory;
  courtyardAreaIdsRef.current = courtyardAreaIds;
  showMarkersRef.current = showMarkers;
  showPlayersRef.current = showPlayers;
  showLinearFeaturesRef.current = showLinearFeatures;
  onSelectMarkerRef.current = onSelectMarker;
  markerIconBaseUrlRef.current = markerIconBaseUrl;

  // 字体加载完成后置位并强制重建纹理缓存：避免首帧用回退字体烘焙标签。
  useEffect(() => {
    if (typeof document === 'undefined' || !document.fonts) return undefined;
    let cancelled = false;
    document.fonts.ready.then(() => {
      if (cancelled) return;
      fontsLoaded = true;
      invalidateLabelTextureCache();
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 主题（深色/浅色）切换时清空标签纹理缓存，描边色要跟随主题。
  useEffect(() => {
    const observer = new MutationObserver(() => {
      invalidateLabelTextureCache();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-color-scheme'],
    });
    return () => observer.disconnect();
  }, []);

  // 图标加载完成 → 标签纹理缓存里没有图标的版本全部失效重建。
  useEffect(() => {
    const listener = () => {
      invalidateLabelTextureCache();
    };
    iconLoadListeners.push(listener);
    return () => {
      iconLoadListeners = iconLoadListeners.filter((item) => item !== listener);
    };
  }, []);

  // 选中某个 POI 时把 3D 相机中心移过去。
  useEffect(() => {
    if (!focusedMarkerId) return;
    const marker = markerById.get(focusedMarkerId);
    if (!marker) return;
    const [x, z] = getMap3DMarkerCenter(marker);
    targetRef.current = { x, z };
  }, [focusedMarkerId, markerById]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return undefined;

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      logarithmicDepthBuffer: true,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    const roadMode = browseMode !== 'satellite';
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(
      roadMode
        ? isDarkTheme()
          ? 0x202827
          : 0xc7d0d3
        : isDarkTheme()
          ? 0x14191c
          : 0xdfe5e8,
    );
    const camera = new THREE.PerspectiveCamera(cameraFov, 1, 5, 40000);
    const groundGroup = new THREE.Group();
    const volumeGroup = new THREE.Group();
    const labelGroup = new THREE.Group();
    scene.add(groundGroup, volumeGroup, labelGroup);

    const basePlane = new THREE.Mesh(
      new THREE.PlaneGeometry(60000, 60000),
      new THREE.MeshBasicMaterial({ color: isDarkTheme() ? 0x202827 : 0xc7d0d3 }),
    );
    basePlane.rotation.x = -Math.PI / 2;
    basePlane.position.y = -0.4;
    scene.add(basePlane);

    const textureLoader = new THREE.TextureLoader();
    textureLoader.setCrossOrigin('anonymous');
    const textureCache = new Map<string, THREE.Texture | null>();
    const target = targetRef.current;

    let width = Math.max(1, container.clientWidth);
    let height = Math.max(1, container.clientHeight);
    distanceRef.current = height / (2 * Math.tan((cameraFov * Math.PI) / 360) * 2 ** initialZoom);
    distanceRef.current = Math.max(60, Math.min(30000, distanceRef.current));

    const updateCamera = () => {
      const currentTarget = targetRef.current;
      const distance = distanceRef.current;
      const pitchRadians = (pitchRef.current * Math.PI) / 180;
      const headingRadians = (headingRef.current * Math.PI) / 180;
      camera.position.set(
        currentTarget.x + distance * Math.cos(pitchRadians) * Math.sin(headingRadians),
        distance * Math.sin(pitchRadians),
        currentTarget.z + distance * Math.cos(pitchRadians) * Math.cos(headingRadians),
      );
      camera.lookAt(currentTarget.x, 0, currentTarget.z);
      camera.updateMatrixWorld();
    };

    const resize = () => {
      width = Math.max(1, container.clientWidth);
      height = Math.max(1, container.clientHeight);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    // 根据相机距离估算当前 2D 地图风格的缩放级别，用来选瓦片层级。
    const getMapZoom = () => {
      const scale = height / (2 * distanceRef.current * Math.tan((cameraFov * Math.PI) / 360));
      return Math.max(-8, Math.min(3, Math.round(Math.log2(Math.max(scale, 1e-6)))));
    };

    const disposeGroup = (group: THREE.Group) => {
      for (const child of [...group.children]) {
        group.remove(child);
        child.traverse((object) => {
          if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
            object.geometry.dispose();
            const material = object.material;
            if (Array.isArray(material)) material.forEach((item) => item.dispose());
            else material.dispose();
          }
        });
      }
    };

    let lastTileKey = '';
    let lastTileRefresh = 0;
    const refreshTiles = (force = false) => {
      const now = performance.now();
      if (!force && now - lastTileRefresh < 220) return;
      const tileZoom = getMapZoom();
      const worldTileSize = tileSize / 2 ** tileZoom;
      const radius = Math.min(4096, Math.max(worldTileSize * 2, distanceRef.current * 1.1));
      const centerX = targetRef.current.x;
      const centerZ = targetRef.current.z;
      const minX = Math.floor((centerX - radius) / worldTileSize);
      const maxX = Math.floor((centerX + radius) / worldTileSize);
      const minZ = Math.floor((centerZ - radius) / worldTileSize);
      const maxZ = Math.floor((centerZ + radius) / worldTileSize);
      const countX = Math.min(maxTileCountPerAxis, maxX - minX + 1);
      const countZ = Math.min(maxTileCountPerAxis, maxZ - minZ + 1);
      const key = `${tileZoom}:${Math.floor(centerX / worldTileSize)}:${Math.floor(centerZ / worldTileSize)}:${countX}:${countZ}`;
      if (!force && key === lastTileKey) return;
      lastTileKey = key;
      lastTileRefresh = now;

      disposeGroup(groundGroup);

      const startX = Math.floor((centerX - radius) / worldTileSize);
      const startZ = Math.floor((centerZ - radius) / worldTileSize);
      for (let tileX = startX; tileX < startX + countX; tileX += 1) {
        for (let tileZ = startZ; tileZ < startZ + countZ; tileZ += 1) {
          const url = buildTileUrl(tileTemplate, tileZoom, tileX, tileZ);
          const geometry = new THREE.PlaneGeometry(worldTileSize, worldTileSize);
          // 地面必须走不透明通道：透明瓦片会和半透明楼体抢排序，导致楼体被盖住。
          const material = new THREE.MeshBasicMaterial({ depthWrite: true });
          const mesh = new THREE.Mesh(geometry, material);
          mesh.rotation.x = -Math.PI / 2;
          mesh.position.set(
            tileX * worldTileSize + worldTileSize / 2,
            0,
            tileZ * worldTileSize + worldTileSize / 2,
          );
          mesh.renderOrder = 0;
          mesh.visible = false;
          groundGroup.add(mesh);

          const cached = textureCache.get(url);
          if (cached !== undefined) {
            if (cached) {
              material.map = cached;
              material.needsUpdate = true;
              mesh.visible = true;
            }
            continue;
          }
          textureLoader.load(
            url,
            (texture) => {
              texture.colorSpace = THREE.SRGBColorSpace;
              texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
              textureCache.set(url, texture);
              if (mesh.parent) {
                material.map = texture;
                material.needsUpdate = true;
                mesh.visible = true;
              }
            },
            undefined,
            () => {
              textureCache.set(url, null);
            },
          );
        }
      }
    };
    if (!roadMode) {
      refreshTiles(true);
    }

    // 楼体。
    const buildVolumes = () => {
      disposeGroup(volumeGroup);
      for (const shape of shapesRef.current) {
        const mesh = buildVolumeMesh(shape);
        if (mesh) {
          mesh.userData.height = shape.height;
          volumeGroup.add(mesh);
        }
      }
    };
    buildVolumes();
    (container as HTMLDivElement & { __buildVolumes?: () => void }).__buildVolumes = buildVolumes;

    // 路网/交通模式：纯色底 + 区域染色 + 道路线，与 2D 地图的道路模式观感对齐。
    const buildRoadGround = () => {
      disposeGroup(groundGroup);
      for (const shape of shapesRef.current) {
        const outer = shape.rings[0];
        if (!outer || outer.length < 3) continue;
        const contour = outer.map(([x, z]) => new THREE.Vector2(x, z));
        const holes = shape.rings
          .slice(1)
          .map((ring) => ring.map(([x, z]) => new THREE.Vector2(x, z)));
        const triangles = THREE.ShapeUtils.triangulateShape(contour, holes);
        const ringPoints = [contour, ...holes].flat();
        const positions: number[] = [];
        for (const triangle of triangles) {
          for (const index of triangle) {
            const point = ringPoints[index];
            if (!point) continue;
            positions.push(point.x, 0.08, point.y);
          }
        }
        if (positions.length === 0) continue;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        const material = new THREE.MeshBasicMaterial({
          color: new THREE.Color(shape.flatColor),
          transparent: true,
          opacity: Math.max(0.12, shape.flatOpacity),
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.userData.markerId = shape.markerId;
        mesh.renderOrder = 1;
        groundGroup.add(mesh);
      }

      const positions: number[] = [];
      const colors: number[] = [];
      const pushRoadVertex = ([x, z]: [number, number], color: THREE.Color) => {
        positions.push(x, 0.12, z);
        colors.push(color.r, color.g, color.b);
      };
      for (const marker of lineMarkersRef.current) {
        if (!showLinearFeaturesRef.current) break;
        const coordinates = getRoadPathCoordinates(marker);
        if (!coordinates) continue;
        const color = new THREE.Color(
          resolvePoiSemanticColor(marker.categoryId, areaColorRef.current),
        );
        const roadWidth = 6;
        for (let index = 1; index < coordinates.length; index += 1) {
          const from = coordinates[index - 1];
          const to = coordinates[index];
          if (!from || !to) continue;
          const dx = to[0] - from[0];
          const dz = to[1] - from[1];
          const length = Math.hypot(dx, dz);
          if (length < 0.01) continue;
          const normalX = (-dz / length) * (roadWidth / 2);
          const normalZ = (dx / length) * (roadWidth / 2);
          const p1: [number, number] = [from[0] + normalX, from[1] + normalZ];
          const p2: [number, number] = [from[0] - normalX, from[1] - normalZ];
          const p3: [number, number] = [to[0] - normalX, to[1] - normalZ];
          const p4: [number, number] = [to[0] + normalX, to[1] + normalZ];
          pushRoadVertex(p1, color);
          pushRoadVertex(p2, color);
          pushRoadVertex(p3, color);
          pushRoadVertex(p1, color);
          pushRoadVertex(p3, color);
          pushRoadVertex(p4, color);
        }
      }
      if (positions.length > 0) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
        const material = new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.86,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const roads = new THREE.Mesh(geometry, material);
        roads.renderOrder = 2;
        groundGroup.add(roads);
      }
    };
    (container as HTMLDivElement & { __buildRoadGround?: () => void }).__buildRoadGround =
      buildRoadGround;
    if (roadMode) {
      buildRoadGround();
    }

    // 标签以 3D sprite 渲染，深度测试天然让更近的体块盖住标签，而不是把标签隐藏。
    interface LabelPair {
      main: THREE.Sprite;
      ghost: THREE.Sprite;
      entry: LabelEntry;
    }
    const labelSprites = new Map<string, LabelPair>();
    const disposeLabelPair = (pair: LabelPair) => {
      labelGroup.remove(pair.main, pair.ghost);
      pair.main.material.dispose();
      pair.ghost.material.dispose();
    };
    const applyLabelTexture = (pair: LabelPair, hovered: boolean) => {
      const { entry } = pair;
      const { texture, aspect } = entry.badge
        ? getBadgeTexture(entry.label)
        : getLabelTexture(
            entry.label,
            entry.color,
            entry.letterSpacing ?? 0,
            entry.iconImage,
            hovered,
          );
      pair.main.material.map = texture;
      pair.main.material.needsUpdate = true;
      pair.ghost.material.map = texture;
      pair.ghost.material.needsUpdate = true;
      pair.main.userData.aspect = aspect;
      pair.ghost.userData.aspect = aspect;
      pair.main.userData.hovered = hovered;
    };
    const syncLabelSprites = (entries: LabelEntry[]) => {
      // 缓存失效（主题切换、图标到达、字体加载）时销毁全部旧 sprite 重建。
      if (labelTextureCacheInvalidatedFlag) {
        for (const pair of labelSprites.values()) disposeLabelPair(pair);
        labelSprites.clear();
        labelTextureCacheInvalidatedFlag = false;
      }
      const keep = new Set(entries.map((entry) => entry.id));
      for (const [id, pair] of labelSprites) {
        if (keep.has(id)) continue;
        disposeLabelPair(pair);
        labelSprites.delete(id);
      }
      for (const entry of entries) {
        // 图标还在加载中：跳过本帧，图标到达后 iconLoadListeners 触发 cache-invalidate，
        // 下次 syncLabelSprites 会用真实纹理重建。
        if (entry.iconImage === undefined && !entry.badge) continue;
        let pair = labelSprites.get(entry.id);
        if (!pair) {
          const { texture, aspect } = entry.badge
            ? getBadgeTexture(entry.label)
            : getLabelTexture(
                entry.label,
                entry.color,
                entry.letterSpacing ?? 0,
                entry.iconImage,
              );
          const main = new THREE.Sprite(
            new THREE.SpriteMaterial({
              map: texture,
              transparent: true,
              depthTest: true,
              depthWrite: false,
            }),
          );
          main.center.set(0.5, 0);
          main.renderOrder = 10;
          main.userData.markerId = entry.markerId;
          main.userData.aspect = aspect;
          // 被体块盖住的部分降低不透明度显示，而不是直接裁掉。
          const ghost = new THREE.Sprite(
            new THREE.SpriteMaterial({
              map: texture,
              transparent: true,
              opacity: 0.34,
              depthTest: false,
              depthWrite: false,
            }),
          );
          ghost.center.set(0.5, 0);
          ghost.renderOrder = 9;
          ghost.userData.markerId = entry.markerId;
          ghost.userData.aspect = aspect;
          labelGroup.add(ghost, main);
          pair = { main, ghost, entry };
          labelSprites.set(entry.id, pair);
        } else {
          pair.entry = entry;
        }
        pair.main.position.set(entry.world[0], entry.world[1], entry.world[2]);
        pair.ghost.position.set(entry.world[0], entry.world[1], entry.world[2]);
      }
    };
    /** 悬停某个 POI 时，其所有文字标签切换到 2D 一致的 16% 底色态。 */
    const setLabelsHovered = (markerId: string | null) => {
      for (const pair of labelSprites.values()) {
        const shouldHover = markerId !== null && pair.entry.markerId === markerId;
        if (Boolean(pair.main.userData.hovered) !== shouldHover) {
          applyLabelTexture(pair, shouldHover);
        }
      }
    };
    // 标签：点标记 + 区域中心标记。每帧做屏幕空间碰撞；遮挡交给 sprite 深度测试。
    let lastLabelRefresh = 0;
    let lastLabelKey = '';
    const refreshLabels = (force = false) => {
      const now = performance.now();
      if (!force && now - lastLabelRefresh < 400) return;
      lastLabelRefresh = now;
      const centerX = targetRef.current.x;
      const centerZ = targetRef.current.z;
      const radius = Math.min(1500, Math.max(220, distanceRef.current * 0.8));
      const entries: LabelEntry[] = [];
      const seen = new Set<string>();
      for (const marker of pointMarkersRef.current) {
        if (!showMarkersRef.current) continue;
        if (marker.geometry.type !== 'Point') continue;
        if (!showPlayersRef.current && marker.playerLocation) continue;
        const [x, z] = marker.geometry.coordinates;
        if (isNumberedEntranceMarker(marker)) {
          const symbol = resolveMarkerDynamicSymbol(marker);
          seen.add(marker.id);
          entries.push({
            id: marker.id,
            markerId: marker.id,
            label: symbol?.ref ?? '',
            color: symbol?.textColor ?? '#ffffff',
            world: [x, 10, z],
            marker,
            badge: true,
            badgeColor:
              symbol?.backgroundColor ??
              resolvePoiSemanticColor(marker.categoryId, areaColorRef.current),
          });
          continue;
        }
        const distance = Math.hypot(x - centerX, z - centerZ);
        if (distance > radius) continue;
        seen.add(marker.id);
        const iconImage = requestMarkerIconImage(
          marker.iconFileName,
          markerIconBaseUrlRef.current,
        );
        entries.push({
          id: marker.id,
          markerId: marker.id,
          label: marker.label,
          color: resolvePoiSemanticColor(marker.categoryId, areaColorRef.current),
          world: [x, 8, z],
          marker,
          iconImage,
        });
      }
      for (const shape of shapesRef.current) {
        if (!showMarkersRef.current) break;
        if (seen.has(shape.markerId)) continue;
        const marker = markerByIdRef.current.get(shape.markerId);
        if (!marker) continue;
        const distance = Math.hypot(shape.center[0] - centerX, shape.center[1] - centerZ);
        if (distance > radius) continue;
        seen.add(shape.markerId);
        const shapeIconImage = requestMarkerIconImage(
          marker.iconFileName,
          markerIconBaseUrlRef.current,
        );
        entries.push({
          id: shape.markerId,
          markerId: shape.markerId,
          label: marker.label,
          color: resolvePoiSemanticColor(marker.categoryId, areaColorRef.current),
          world: [shape.center[0], shape.height * volumeHeightScale + 6, shape.center[1]],
          letterSpacing: courtyardAreaIdsRef.current.has(marker.id) ? 12 : 0,
          marker,
          iconImage: shapeIconImage,
        });
      }
      const worldPerPixel =
        (2 * distanceRef.current * Math.tan((cameraFov * Math.PI) / 360)) / Math.max(1, height);
      const roadSpacing = Math.max(80, 320 * worldPerPixel);
      const roadIntersections = collectRoadIntersections(lineMarkersRef.current);
      const projectToScreen = (x: number, z: number) => {
        const point = new THREE.Vector3(x, 2, z).project(camera);
        return {
          x: (point.x * 0.5 + 0.5) * width,
          y: (-point.y * 0.5 + 0.5) * height,
        };
      };
      for (const marker of lineMarkersRef.current) {
        if (!showLinearFeaturesRef.current) break;
        const roadCoordinates = getRoadPathCoordinates(marker);
        if (!roadCoordinates) continue;
        const path = buildRoadPath(roadCoordinates);
        if (!path || path.totalLength < 160) continue;
        const tokens = splitRoadLabelTokens(marker.label);
        if (tokens.length === 0) continue;
        // 锚点由道路当前位置动态选出：避开两端、路口和拐点。
        const anchors = pickRoadLabelAnchors(path, roadSpacing, 30, roadIntersections, 2);
        let anchorIndex = 0;
        for (const anchor of anchors) {
          if (Math.hypot(anchor.point[0] - centerX, anchor.point[1] - centerZ) > radius) continue;
          anchorIndex += 1;
          // 依据相机当前朝向决定阅读方向：始终向画面右侧或下方排字。
          const ahead = pointAtDistance(path, Math.min(path.totalLength, anchor.distance + 40));
          const behind = pointAtDistance(path, Math.max(0, anchor.distance - 40));
          let sign = 1;
          if (ahead && behind) {
            const startScreen = projectToScreen(behind.point[0], behind.point[1]);
            const endScreen = projectToScreen(ahead.point[0], ahead.point[1]);
            const dx = endScreen.x - startScreen.x;
            const dy = endScreen.y - startScreen.y;
            const rightward = dx > 0 && Math.abs(dx) >= Math.abs(dy);
            const downward = dy > 0 && Math.abs(dy) > Math.abs(dx);
            sign = rightward || downward ? 1 : -1;
          }
          const anchorDistance = camera.position.distanceTo(
            new THREE.Vector3(anchor.point[0], 2, anchor.point[1]),
          );
          const anchorWorldPerPixel =
            (2 * anchorDistance * Math.tan((cameraFov * Math.PI) / 360)) / Math.max(1, height);
          const groupKey = `${marker.id}::anchor${anchorIndex}`;
          let screenOffset = 0;
          const tokenPositions: Array<{ point: [number, number] } | null> = [];
          for (const token of tokens) {
            const tokenWidth = estimateLabelTokenScreenWidth(token);
            const centerOffset = (screenOffset + tokenWidth / 2) * anchorWorldPerPixel;
            tokenPositions.push(pointAtDistance(path, anchor.distance + sign * centerOffset));
            screenOffset += tokenWidth + 10;
          }
          // 整条道路名必须能完整沿道路放下；放不下就整组不显示。
          if (tokenPositions.some((position) => position === null)) continue;
          tokens.forEach((token, tokenIndex) => {
            const position = tokenPositions[tokenIndex];
            if (!position) return;
            entries.push({
              id: `${groupKey}::${tokenIndex}`,
              markerId: marker.id,
              label: token,
              color: resolvePoiSemanticColor(marker.categoryId, areaColorRef.current),
              world: [position.point[0], 2, position.point[1]],
              marker,
              kind: 'road',
              groupKey,
              iconImage: null, // 道路名不显示图标
            });
          });
        }
      }
      entries.sort(
        (left, right) =>
          Math.hypot(left.world[0] - centerX, left.world[2] - centerZ) -
          Math.hypot(right.world[0] - centerX, right.world[2] - centerZ),
      );
      const limited = entries.slice(0, 300);
      const focusedId = focusedMarkerIdRef.current;
      if (focusedId) {
        const focused = markerByIdRef.current.get(focusedId);
        if (focused && !limited.some((entry) => entry.markerId === focused.id)) {
          const [x, z] = getMap3DMarkerCenter(focused);
          const focusedIconImage = requestMarkerIconImage(
            focused.iconFileName,
            markerIconBaseUrlRef.current,
          );
          limited.unshift({
            id: focused.id,
            markerId: focused.id,
            label: focused.label,
            color: resolvePoiSemanticColor(focused.categoryId, areaColorRef.current),
            world: [x, 14, z],
            marker: focused,
            iconImage: focusedIconImage,
          });
        }
      }
      const nextKey = limited
        .map(
          (entry) =>
            `${entry.id}@${entry.world[0].toFixed(1)},${entry.world[1].toFixed(1)},${entry.world[2].toFixed(1)}`,
        )
        .join('|');
      // 缓存失效时强制重建（即使坐标/顺序没变化）。
      if (nextKey === lastLabelKey && !labelTextureCacheInvalidatedFlag) return;
      lastLabelKey = nextKey;
      labelEntriesRef.current = limited;
      syncLabelSprites(limited);
      setLabelEntries(limited);
    };
    refreshLabels(true);

    const projected = new THREE.Vector3();
    const labelWorldPosition = new THREE.Vector3();
    const tangentProjected = new THREE.Vector3();
    const labelScreenHeight = 20;

    const updateLabels = () => {
      const focusedId = focusedMarkerIdRef.current;
      const labels = [...labelEntriesRef.current].sort((left, right) => {
        const leftFocused = left.markerId === focusedId ? 0 : 1;
        const rightFocused = right.markerId === focusedId ? 0 : 1;
        if (leftFocused !== rightFocused) return leftFocused - rightFocused;
        const leftKind = left.kind === 'road' ? 1 : 0;
        const rightKind = right.kind === 'road' ? 1 : 0;
        if (leftKind !== rightKind) return leftKind - rightKind;
        return (
          Math.hypot(left.world[0] - camera.position.x, left.world[2] - camera.position.z) -
          Math.hypot(right.world[0] - camera.position.x, right.world[2] - camera.position.z)
        );
      });
      type LabelRect = { left: number; right: number; top: number; bottom: number };
      const accepted: LabelRect[] = [];
      const worldPerPixel =
        (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / Math.max(1, height);
      const projectedData = new Map<
        string,
        { main: THREE.Sprite; ghost: THREE.Sprite; rect: LabelRect }
      >();
      const groupMembers = new Map<
        string,
        Array<{ main: THREE.Sprite; ghost: THREE.Sprite; rect: LabelRect }>
      >();
      const blockedGroups = new Set<string>();
      for (const entry of labels) {
        const pair = labelSprites.get(entry.id);
        if (!pair) continue;
        const { main, ghost } = pair;
        labelWorldPosition.set(entry.world[0], entry.world[1], entry.world[2]);
        projected.copy(labelWorldPosition).project(camera);
        if (projected.z < -1 || projected.z > 1) {
          main.visible = false;
          ghost.visible = false;
          if (entry.groupKey) blockedGroups.add(entry.groupKey);
          continue;
        }
        const screenX = (projected.x * 0.5 + 0.5) * width;
        const screenY = (-projected.y * 0.5 + 0.5) * height;
        const distance = camera.position.distanceTo(labelWorldPosition);
        const worldHeight = labelScreenHeight * distance * worldPerPixel;
        const aspect = (main.userData.aspect as number) || 1;
        main.scale.set(worldHeight * aspect, worldHeight, 1);
        ghost.scale.set(worldHeight * aspect, worldHeight, 1);
        let rotation = 0;
        if (entry.direction) {
          // 道路名沿道路方向旋转；统一选择向右或向下的阅读方向。
          tangentProjected
            .set(
              entry.world[0] + entry.direction[0] * 20,
              entry.world[1],
              entry.world[2] + entry.direction[1] * 20,
            )
            .project(camera);
          let angle = Math.atan2(
            -(tangentProjected.y - projected.y),
            tangentProjected.x - projected.x,
          );
          if (Math.cos(angle) < 0) angle += Math.PI;
          if (Math.abs(Math.cos(angle)) < 0.2 && Math.sin(angle) < 0) angle += Math.PI;
          rotation = -angle;
        }
        main.material.rotation = rotation;
        ghost.material.rotation = rotation;
        if (
          screenX < -160 ||
          screenX > width + 160 ||
          screenY < -80 ||
          screenY > height + 80
        ) {
          main.visible = false;
          ghost.visible = false;
          if (entry.groupKey) blockedGroups.add(entry.groupKey);
          continue;
        }
        const rect: LabelRect = {
          left: screenX - (labelScreenHeight * aspect) / 2 - 3,
          right: screenX + (labelScreenHeight * aspect) / 2 + 3,
          top: screenY - labelScreenHeight - 3,
          bottom: screenY + 2,
        };
        projectedData.set(entry.id, { main, ghost, rect });
        if (entry.groupKey) {
          const members = groupMembers.get(entry.groupKey) ?? [];
          members.push({ main, ghost, rect });
          groupMembers.set(entry.groupKey, members);
        }
      }
      const overlaps = (left: LabelRect, right: LabelRect) =>
        left.left < right.right &&
        left.right > right.left &&
        left.top < right.bottom &&
        left.bottom > right.top;
      const groupDecisions = new Map<string, boolean>();
      for (const entry of labels) {
        const data = projectedData.get(entry.id);
        if (!data) continue;
        if (entry.groupKey) {
          if (groupDecisions.has(entry.groupKey)) {
            const visible = groupDecisions.get(entry.groupKey) ?? false;
            data.main.visible = visible;
            data.ghost.visible = visible;
            continue;
          }
          // 同一条道路名的逐字 token 整组一起显隐，避免只缺几个字。
          const members = groupMembers.get(entry.groupKey) ?? [];
          let union: LabelRect | null = null;
          for (const member of members) {
            union = union
              ? {
                  left: Math.min(union.left, member.rect.left),
                  right: Math.max(union.right, member.rect.right),
                  top: Math.min(union.top, member.rect.top),
                  bottom: Math.max(union.bottom, member.rect.bottom),
                }
              : member.rect;
          }
          const collides =
            blockedGroups.has(entry.groupKey) ||
            !union ||
            union.left < -4 ||
            union.right > width + 4 ||
            union.top < -4 ||
            union.bottom > height + 4 ||
            accepted.some((other) => overlaps(union, other));
          groupDecisions.set(entry.groupKey, !collides);
          for (const member of members) {
            member.main.visible = !collides;
            member.ghost.visible = !collides;
          }
          if (!collides && union) accepted.push(union);
          continue;
        }
        const collides = accepted.some((other) => overlaps(data.rect, other));
        data.main.visible = !collides;
        data.ghost.visible = !collides;
        if (!collides) accepted.push(data.rect);
      }
    };

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let dragging = false;
    let orbiting = false;
    let moved = 0;
    let lastX = 0;
    let lastY = 0;
    let hoveredMarkerId: string | null = null;

    const setPointerFromEvent = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    };

    const meshesForMarker = (markerId: string): THREE.Mesh[] => {
      const meshes: THREE.Mesh[] = [];
      for (const group of [volumeGroup, groundGroup]) {
        for (const child of group.children) {
          if (child.userData.markerId !== markerId) continue;
          const mesh = child as THREE.Mesh;
          if (!mesh.material) continue;
          meshes.push(mesh);
        }
      }
      return meshes;
    };

    // 悬停时同一 POI 的所有体块/区域一起染成它的分类地图色。
    const highlightMarker = (markerId: string | null) => {
      if (markerId === hoveredMarkerId) return;
      if (hoveredMarkerId) {
        for (const mesh of meshesForMarker(hoveredMarkerId)) {
          const material = mesh.material as THREE.MeshBasicMaterial;
          if (mesh.userData.baseColor !== undefined) {
            material.color.setHex(mesh.userData.baseColor as number);
          }
          if (mesh.userData.baseOpacity !== undefined) {
            material.opacity = mesh.userData.baseOpacity as number;
          }
        }
      }
      hoveredMarkerId = markerId;
      // 标签底色跟随悬停状态（悬停体块时标签也亮起，反之亦然）。
      setLabelsHovered(markerId);
      if (!markerId) return;
      const marker = markerByIdRef.current.get(markerId);
      if (!marker) return;
      const highlightColor = resolvePoiSemanticColor(marker.categoryId, areaColorRef.current);
      for (const mesh of meshesForMarker(markerId)) {
        const material = mesh.material as THREE.MeshBasicMaterial;
        if (mesh.userData.baseColor === undefined) mesh.userData.baseColor = material.color.getHex();
        if (mesh.userData.baseOpacity === undefined) mesh.userData.baseOpacity = material.opacity;
        material.color.set(highlightColor);
        material.opacity = Math.min(0.98, (mesh.userData.baseOpacity as number) + 0.16);
      }
    };

    const updateHover = (clientX: number, clientY: number) => {
      setPointerFromEvent(clientX, clientY);
      raycaster.setFromCamera(pointer, camera);
      const labelHit = raycaster.intersectObjects(labelGroup.children, false)[0];
      const volumeHit = raycaster.intersectObjects(volumeGroup.children, false)[0];
      let markerId =
        (labelHit?.object.userData.markerId as string | undefined) ??
        (volumeHit?.object.userData.markerId as string | undefined) ??
        null;
      if (!markerId && !volumeHit) {
        const groundHits = raycaster.intersectObjects(
          groundGroup.children.filter((child) => Boolean(child.userData.markerId)),
          false,
        );
        markerId = (groundHits[0]?.object.userData.markerId as string | undefined) ?? null;
      }
      canvas.style.cursor = markerId ? 'pointer' : '';
      highlightMarker(markerId);
    };

    const pick = (clientX: number, clientY: number) => {
      setPointerFromEvent(clientX, clientY);
      raycaster.setFromCamera(pointer, camera);
      const labelHits = raycaster.intersectObjects(labelGroup.children, false);
      const labelHit = labelHits[0];
      if (labelHit) {
        const labelMarkerId = labelHit.object.userData.markerId as string | undefined;
        const labelMarker = labelMarkerId
          ? markerByIdRef.current.get(labelMarkerId)
          : undefined;
        if (labelMarker) {
          const [x, z] = getMap3DMarkerCenter(labelMarker);
          targetRef.current = { x, z };
          onSelectMarkerRef.current(labelMarker);
        }
        return;
      }
      const hits = raycaster.intersectObjects(volumeGroup.children, false);
      const hit = hits[0];
      if (!hit) return;
      const markerId = hit.object.userData.markerId as string | undefined;
      if (!markerId) return;
      const marker = markerByIdRef.current.get(markerId);
      if (!marker) return;
      const [x, z] = getMap3DMarkerCenter(marker);
      targetRef.current = { x, z };
      onSelectMarkerRef.current(marker);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button === 2 || event.shiftKey || event.ctrlKey) {
        orbiting = true;
      } else {
        dragging = true;
      }
      moved = 0;
      lastX = event.clientX;
      lastY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
      event.preventDefault();
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!dragging && !orbiting) {
        updateHover(event.clientX, event.clientY);
        return;
      }
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      if (orbiting) {
        setHeading((current) => (current + dx * 0.35 + 360) % 360);
        setPitch((current) => Math.max(minPitch, Math.min(maxPitch, current - dy * 0.28)));
        return;
      }
      const worldPerPixel =
        (2 * distanceRef.current * Math.tan((cameraFov * Math.PI) / 360)) / height;
      const headingRadians = (headingRef.current * Math.PI) / 180;
      const rightX = Math.cos(headingRadians);
      const rightZ = -Math.sin(headingRadians);
      const forwardX = -Math.sin(headingRadians);
      const forwardZ = -Math.cos(headingRadians);
      targetRef.current = {
        x: targetRef.current.x - (dx * rightX - dy * forwardX) * worldPerPixel,
        z: targetRef.current.z - (dx * rightZ - dy * forwardZ) * worldPerPixel,
      };
    };
    const onPointerUp = (event: PointerEvent) => {
      const wasClick = !orbiting && moved < 5;
      dragging = false;
      orbiting = false;
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
      if (wasClick) pick(event.clientX, event.clientY);
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const factor = Math.exp(event.deltaY * 0.0012);
      distanceRef.current = Math.max(60, Math.min(30000, distanceRef.current * factor));
    };
    const onContextMenu = (event: MouseEvent) => event.preventDefault();
    const onPointerDownStop = (event: Event) => event.stopPropagation();

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContextMenu);
    container.addEventListener('pointerdown', onPointerDownStop);

    let frame = 0;
    const animate = () => {
      frame = requestAnimationFrame(animate);
      updateCamera();
      if (!roadMode) {
        refreshTiles();
      }
      refreshLabels();
      updateLabels();
      renderer.render(scene, camera);
    };
    animate();
    setReady(true);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      container.removeEventListener('pointerdown', onPointerDownStop);
      for (const texture of textureCache.values()) texture?.dispose();
      textureCache.clear();
      disposeGroup(groundGroup);
      disposeGroup(volumeGroup);
      for (const pair of labelSprites.values()) disposeLabelPair(pair);
      labelSprites.clear();
      basePlane.geometry.dispose();
      (basePlane.material as THREE.Material).dispose();
      renderer.dispose();
    };
    // 场景只初始化一次；标记/选中变化由下面的 effect 重建楼体。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 标记或选中态变化时重建楼体；道路模式同时重建区域染色和道路线。
  useEffect(() => {
    const container = containerRef.current as
      | (HTMLDivElement & {
          __buildVolumes?: () => void;
          __buildRoadGround?: () => void;
        })
      | null;
    container?.__buildVolumes?.();
    container?.__buildRoadGround?.();
  }, [lineMarkers, shapes, showLinearFeatures]);

  // 键盘 Esc 退出。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const resetView = () => {
    setPitch(initialPitch);
    setHeading(initialHeading);
    targetRef.current = { x: initialCenterX, z: initialCenterZ };
    distanceRef.current = Math.max(
      60,
      Math.min(
        30000,
        (containerRef.current?.clientHeight ?? 800) /
          (2 * Math.tan((cameraFov * Math.PI) / 360) * 2 ** initialZoom),
      ),
    );
  };

  return (
    <div className="map-3d-view" aria-busy={!ready} ref={containerRef}>
      <canvas className="map-3d-canvas" ref={canvasRef} />
      <div className="map-3d-pitch-panel" role="group" aria-label={t('map.3d.title')}>
        <button
          type="button"
          aria-label={t('map.3d.rotateLeft')}
          title={t('map.3d.rotateLeft')}
          onClick={() => setHeading((current) => (current + 345) % 360)}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            rotate_left
          </span>
        </button>
        <button
          type="button"
          aria-label={t('map.3d.pitchDown')}
          title={t('map.3d.pitchDown')}
          onClick={() => setPitch((current) => Math.max(minPitch, current - 8))}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            keyboard_arrow_down
          </span>
        </button>
        <button
          type="button"
          aria-label={t('map.3d.reset')}
          title={t('map.3d.reset')}
          onClick={resetView}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            restart_alt
          </span>
        </button>
        <button
          type="button"
          aria-label={t('map.3d.pitchUp')}
          title={t('map.3d.pitchUp')}
          onClick={() => setPitch((current) => Math.min(maxPitch, current + 8))}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            keyboard_arrow_up
          </span>
        </button>
        <button
          type="button"
          aria-label={t('map.3d.rotateRight')}
          title={t('map.3d.rotateRight')}
          onClick={() => setHeading((current) => (current + 15) % 360)}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            rotate_right
          </span>
        </button>
      </div>
      <div className="map-3d-label-layer">
        {labelEntries.map((entry) => (
          <button
            className="map-3d-label"
            key={entry.id}
            ref={(element) => {
              if (element) labelElementsRef.current.set(entry.id, element);
              else labelElementsRef.current.delete(entry.id);
            }}
            style={{ '--map-3d-label-color': entry.color } as CSSProperties}
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              const [x, z] = getMap3DMarkerCenter(entry.marker);
              targetRef.current = { x, z };
              onSelectMarker(entry.marker);
            }}
          >
            {entry.label}
          </button>
        ))}
      </div>
    </div>
  );
}









