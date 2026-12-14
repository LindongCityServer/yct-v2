'use client';

import type { MapMarkerSnapshot } from '@yct/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useI18n } from '../lib/client-i18n';
import {
  buildMap3DShapes,
  getMap3DMarkerCenter,
  isMap3DAreaGeometry,
  type Map3DShape,
} from '../lib/map-3d';
import {
  isMapRoadGeometryMarker,
  orderMapRoadCoordinates,
  projectPointOntoMapRoad,
} from '../lib/map-road-geometry';
import {
  getMarkerPriorityForBrowseMode,
  highPriorityTransitCategoryIds,
  isHighwayIconFileName,
  isNumberedEntranceMarker,
  isTransparentRoadIcon,
  resolveMarkerDynamicSymbol,
  shouldShowMarkerLabelForBrowseMode,
  type MapBrowseMode,
  type MapDynamicSymbol,
} from '../lib/map-marker-presentation';
import { resolveMapMarkerIconUrl } from '../lib/map-marker-icon-url';
import { resolvePoiSemanticColor } from '../lib/map-poi-semantic-colors';
import { getTransitPoiMarkerModes } from '../lib/transit-station-mode';
import { getTransitStationNameMatchKeys } from '../lib/transit-station-detail-match';

type MapMarker = MapMarkerSnapshot['markers'][number];

/** 与 2D 地图一致的标记名称清洗规则。 */
function formatMarkerDisplayName(value: string): string {
  const normalized = value
    .replace(/[|｜]+/g, '')
    .replace(/[\s\u3000]+/g, ' ')
    .trim();
  return normalized || value.trim();
}

// ---------------------------------------------------------------------------
// 画布纹理：标签 / 编号徽标 / 图标纹理
// ---------------------------------------------------------------------------

const tileSize = 256;
const cameraFov = 50;
const minPitch = 12;
const maxPitch = 88;
const maxTileCountPerAxis = 15;
/** 3D 视图里的高度夸张系数；真实 1 格高度在俯视城市尺度下太薄。 */
const volumeHeightScale = 1.9;
/** 道路最小世界宽度（1 单位≈1 米）：近景按真实路宽绘制，远景再退回最小屏幕像素宽度。 */
const minRoadWorldWidth = 10;

/** 2D 地图 .map-marker-label 字号：标签纹理按 32px 绘制后缩放到 12px 屏幕高度。 */
const LABEL_FONT_SIZE = 32;
const LABEL_SCREEN_FONT_SIZE = 12;
/** 图标与文字之间的间距（屏幕像素，对应 2D margin-left: 4px）。 */
const ICON_TEXT_GAP = 4;
/** 道路名逐字摆放时字与字的屏幕间距。 */
const ROAD_TOKEN_GAP = 4;
/** 标签纹理内部留白：普通态 / 悬停态（对应 2D 悬停内边距）。 */
const LABEL_PADDING_X = 8;
const LABEL_PADDING_Y = 10;
const LABEL_HOVER_PADDING_X = 12;
const LABEL_HOVER_PADDING_Y = 12;

const projectFontFamily = '"HarmonyOS Sans SC", "Microsoft YaHei", sans-serif';
const symbolFontFamily = '"Material Symbols Outlined"';
/** Material Symbols FILL:1 字形路径（viewBox 0 -960 960 960），用于路线起终点填充图标。 */
const filledRouteSymbolPaths = {
  pin: 'M536.5-503.5Q560-527 560-560t-23.5-56.5Q513-640 480-640t-56.5 23.5Q400-593 400-560t23.5 56.5Q447-480 480-480t56.5-23.5ZM480-80Q319-217 239.5-334.5T160-552q0-150 96.5-239T480-880q127 0 223.5 89T800-552q0 100-79.5 217.5T480-80Z',
  flag: 'M200-120v-680h360l16 80h224v400H520l-16-80H280v280h-80Z',
} as const;

/** 字体是否已就绪：纹理只在 HarmonyOS Sans SC 可用后生成并写入缓存。 */
let projectFontsLoaded = false;
let projectFontsPromise: Promise<void> | null = null;

function notifyTextureCachesInvalidated(): void {
  labelTextureCacheInvalidatedFlag = true;
}

/**
 * 显式加载标签/编号需要的字重，再清空纹理缓存重建。
 * 只依赖 document.fonts.ready 会在字体尚未被任何 DOM 元素请求时过早 resolve，
 * 结果画布用回退字体烘焙出「系统字体」的标签和出口编号。
 */
function ensureProjectFontsLoaded(): Promise<void> {
  if (projectFontsPromise) return projectFontsPromise;
  if (typeof document === 'undefined' || !document.fonts) {
    projectFontsPromise = Promise.resolve();
    return projectFontsPromise;
  }
  projectFontsPromise = (async () => {
    try {
      await Promise.all([
        document.fonts.load(`900 ${LABEL_FONT_SIZE}px "HarmonyOS Sans SC"`),
        document.fonts.load('700 22px "HarmonyOS Sans SC"'),
        document.fonts.load(`400 40px ${symbolFontFamily}`),
      ]);
      await document.fonts.ready;
    } catch {
      // 字体加载失败时保留回退字体，至少不阻塞地图渲染。
    }
    projectFontsLoaded = true;
    invalidateAllTextureCaches();
  })();
  return projectFontsPromise;
}

/** 图标图片缓存：undefined = 加载中；null = 加载失败或无图标；Texture = 已就绪。 */
const iconTextureCache = new Map<string, { texture: THREE.Texture; aspect: number } | null>();
const iconTextureLoading = new Set<string>();
let iconLoadListeners: Array<() => void> = [];
let labelTextureCacheInvalidatedFlag = false;

function requestIconTexture(
  url: string,
): { texture: THREE.Texture; aspect: number } | null | undefined {
  const cached = iconTextureCache.get(url);
  if (cached !== undefined) return cached;
  if (!iconTextureLoading.has(url)) {
    iconTextureLoading.add(url);
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      const texture = new THREE.Texture(image);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.needsUpdate = true;
      iconTextureCache.set(url, {
        texture,
        aspect: image.naturalWidth / Math.max(1, image.naturalHeight),
      });
      iconTextureLoading.delete(url);
      for (const listener of iconLoadListeners) listener();
    };
    image.onerror = () => {
      iconTextureCache.set(url, null);
      iconTextureLoading.delete(url);
      for (const listener of iconLoadListeners) listener();
    };
    image.src = url;
  }
  return undefined;
}

interface CanvasTextureAsset {
  texture: THREE.CanvasTexture;
  aspect: number;
  /** 纹理在屏幕上应有的高度（CSS 像素）。 */
  screenHeight: number;
}

const labelTextureCache = new Map<string, CanvasTextureAsset>();
const badgeTextureCache = new Map<string, CanvasTextureAsset>();
const symbolTextureCache = new Map<string, CanvasTextureAsset>();
const avatarTextureCache = new Map<string, CanvasTextureAsset>();
const plannedStationTextureCache = new Map<string, CanvasTextureAsset>();
/** 路线起终点：实心 pin / flag 图标纹理。 */
const routeSymbolTextureCache = new Map<string, CanvasTextureAsset>();
/** POI 悬停时图标背后的圆角框纹理。 */
const iconHoverFrameTextureCache = new Map<string, CanvasTextureAsset>();

function invalidateAllTextureCaches(): void {
  for (const entry of labelTextureCache.values()) entry.texture.dispose();
  labelTextureCache.clear();
  for (const entry of badgeTextureCache.values()) entry.texture.dispose();
  badgeTextureCache.clear();
  for (const entry of symbolTextureCache.values()) entry.texture.dispose();
  symbolTextureCache.clear();
  for (const entry of avatarTextureCache.values()) entry.texture.dispose();
  avatarTextureCache.clear();
  for (const entry of plannedStationTextureCache.values()) entry.texture.dispose();
  plannedStationTextureCache.clear();
  for (const entry of routeSymbolTextureCache.values()) entry.texture.dispose();
  routeSymbolTextureCache.clear();
  for (const entry of iconHoverFrameTextureCache.values()) entry.texture.dispose();
  iconHoverFrameTextureCache.clear();
  themeColorCache.clear();
  notifyTextureCachesInvalidated();
}

/** 与 2.5D 地图标签保持一致：描边取地图主题的完全不透明卡片色。 */
function getMapLabelStrokeColor(): string {
  if (typeof document === 'undefined') return '#ffffff';
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue('--map-poi-label-stroke-solid')
    .trim();
  return value || '#ffffff';
}

function getMapPanelColor(): string {
  const value = getMapLabelStrokeColor();
  return value || '#ffffff';
}

const themeColorCache = new Map<string, string>();

/** 读取当前主题下的设计 token 颜色；主题切换时由 invalidateAllTextureCaches 清空。 */
function readThemeColor(variableName: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  const key = `${isDarkTheme() ? 'dark' : 'light'}|${variableName}`;
  const cached = themeColorCache.get(key);
  if (cached) return cached;
  const value = getComputedStyle(document.documentElement).getPropertyValue(variableName).trim();
  const resolved = value || fallback;
  themeColorCache.set(key, resolved);
  return resolved;
}

/** 兜底强调色：优先主题强调色，其次主题主色，最后灰色（不再硬编码青绿色）。 */
function getMapAccentColor(): string {
  return readThemeColor('--yct-color-accent', readThemeColor('--yct-color-primary', '#7A8684'));
}

function readCssColor(value: string | undefined, fallback: string): string {
  const candidate = value?.trim();
  return candidate ? candidate : fallback;
}

let measureContext: CanvasRenderingContext2D | null = null;

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureContext) return measureContext;
  if (typeof document === 'undefined') return null;
  measureContext = document.createElement('canvas').getContext('2d');
  return measureContext;
}

/** 以 32px 纹理字号测量文字宽度，再换算成 12px 屏幕宽度。 */
function measureLabelScreenWidth(text: string, letterSpacing = 0): number {
  const context = getMeasureContext();
  const characters = Array.from(text);
  let width = 0;
  if (context) {
    context.font = `900 ${LABEL_FONT_SIZE}px ${projectFontFamily}`;
    width = characters.reduce((sum, character) => sum + context.measureText(character).width, 0);
  } else {
    width = characters.length * LABEL_FONT_SIZE;
  }
  const textureWidth = width + letterSpacing * Math.max(0, characters.length - 1);
  return (textureWidth * LABEL_SCREEN_FONT_SIZE) / LABEL_FONT_SIZE;
}

/** 把标签文字（含描边、可选悬停底色）画到 canvas 纹理上。 */
function getLabelTexture(
  text: string,
  color: string,
  letterSpacing: number,
  hovered: boolean,
): CanvasTextureAsset {
  const strokeColor = getMapLabelStrokeColor();
  const cacheKey = `${strokeColor}|${color}|${letterSpacing}|${hovered ? 'h' : ''}|${text}`;
  const cached = labelTextureCache.get(cacheKey);
  if (cached) return cached;

  const paddingX = hovered ? LABEL_HOVER_PADDING_X : LABEL_PADDING_X;
  const paddingY = hovered ? LABEL_HOVER_PADDING_Y : LABEL_PADDING_Y;
  const font = `900 ${LABEL_FONT_SIZE}px ${projectFontFamily}`;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) {
    const texture = new THREE.CanvasTexture(canvas);
    return { texture, aspect: 1, screenHeight: LABEL_SCREEN_FONT_SIZE };
  }
  context.font = font;
  const characters = Array.from(text);
  const characterWidths = characters.map((character) => context.measureText(character).width);
  const textWidth = Math.ceil(
    characterWidths.reduce((sum, width, index) => sum + width + (index > 0 ? letterSpacing : 0), 0),
  );
  canvas.width = Math.max(8, textWidth + paddingX * 2);
  canvas.height = LABEL_FONT_SIZE + paddingY * 2;
  if (hovered) {
    const radius = 10;
    const width = canvas.width;
    const height = canvas.height;
    context.beginPath();
    context.moveTo(radius, 0);
    context.arcTo(width, 0, width, height, radius);
    context.arcTo(width, height, 0, height, radius);
    context.arcTo(0, height, 0, 0, radius);
    context.arcTo(0, 0, width, 0, radius);
    context.closePath();
    const tint = new THREE.Color(color);
    context.fillStyle = `rgba(${Math.round(tint.r * 255)}, ${Math.round(tint.g * 255)}, ${Math.round(tint.b * 255)}, 0.16)`;
    context.fill();
  }
  context.font = font;
  context.textBaseline = 'middle';
  context.textAlign = 'left';
  context.lineJoin = 'round';
  context.strokeStyle = strokeColor;
  context.lineWidth = 8;
  const baselineY = canvas.height / 2;
  let cursorX = paddingX;
  if (letterSpacing <= 0) {
    context.strokeText(text, cursorX, baselineY);
    context.fillStyle = color;
    context.fillText(text, cursorX, baselineY);
  } else {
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
  const asset: CanvasTextureAsset = {
    texture,
    aspect: canvas.width / canvas.height,
    screenHeight: (LABEL_SCREEN_FONT_SIZE / LABEL_FONT_SIZE) * canvas.height,
  };
  if (projectFontsLoaded) labelTextureCache.set(cacheKey, asset);
  return asset;
}

function roundRectPath(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  radius: number,
): void {
  context.beginPath();
  context.moveTo(radius, 0);
  context.arcTo(width, 0, width, height, radius);
  context.arcTo(width, height, 0, height, radius);
  context.arcTo(0, height, 0, 0, radius);
  context.arcTo(0, 0, width, 0, radius);
  context.closePath();
}

/**
 * POI 图标悬停框：只有描边、不填充背景的圆角方框。
 * 白色外描边 + 强调色内描边，保证在浅色瓦片与深色体块上都能看清。
 */
function getIconHoverFrameTexture(): CanvasTextureAsset {
  const cacheKey = `outline|${getMapAccentColor()}`;
  const cached = iconHoverFrameTextureCache.get(cacheKey);
  if (cached) return cached;

  const size = 96;
  const pad = 8;
  const box = size - pad * 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) {
    const asset = { texture: new THREE.CanvasTexture(canvas), aspect: 1, screenHeight: size };
    iconHoverFrameTextureCache.set(cacheKey, asset);
    return asset;
  }
  context.clearRect(0, 0, size, size);
  context.save();
  context.translate(pad, pad);
  roundRectPath(context, box, box, 20);
  // 只描边：先白色外框，再强调色内框，不填充任何背景色。
  context.lineWidth = 7;
  context.strokeStyle = 'rgba(255,255,255,0.92)';
  context.stroke();
  context.lineWidth = 3.5;
  context.strokeStyle = getMapAccentColor();
  context.stroke();
  context.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const asset: CanvasTextureAsset = { texture, aspect: 1, screenHeight: size };
  iconHoverFrameTextureCache.set(cacheKey, asset);
  return asset;
}

/**
 * 编号徽标纹理：与 2D `.map-dynamic-symbol` 的三种形态一致。
 * - metro_exit：白底灰边灰字，只显示出口编号；
 * - road_ref：黄底黑边黑字（省道/县道等）；
 * - highway_ref：绿底浅边白字，左上角黄色条（G 字头高速为红色条）。
 */
function getBadgeTexture(symbol: MapDynamicSymbol): CanvasTextureAsset {
  const kind = symbol.kind;
  const ref = symbol.ref.trim().toUpperCase();
  const cacheKey = `${kind}|${ref}|${symbol.backgroundColor ?? ''}|${symbol.textColor ?? ''}`;
  const cached = badgeTextureCache.get(cacheKey);
  if (cached) return cached;

  const isHighway = kind === 'highway_ref';
  const isGHighway = isHighway && ref.startsWith('G');
  const scale = 3;
  const heightPx = isHighway || kind === 'road_ref' ? 22 : 22;
  const minWidthPx = isHighway || kind === 'road_ref' ? 28 : 22;
  const fontSizePx = 11;
  const badgeBackground = readCssColor(
    symbol.backgroundColor,
    kind === 'metro_exit' ? '#ffffff' : kind === 'road_ref' ? '#f2b233' : '#2f7040',
  );
  const badgeColor = readCssColor(
    symbol.textColor,
    kind === 'metro_exit' ? '#707780' : kind === 'road_ref' ? '#111111' : '#ffffff',
  );
  const borderColor =
    kind === 'metro_exit' ? '#9aa1a8' : kind === 'road_ref' ? '#111111' : '#e8f4eb';
  const borderRadius = kind === 'metro_exit' ? 5 : 3;

  const font = `850 ${fontSizePx * scale}px ${projectFontFamily}`;
  const measure = getMeasureContext();
  let textWidthPx = minWidthPx;
  if (measure) {
    measure.font = font;
    textWidthPx = Math.max(
      minWidthPx,
      Math.ceil(measure.measureText(ref).width / scale) + (isHighway ? 12 : 10),
    );
  }
  const widthPx = textWidthPx;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(widthPx * scale);
  canvas.height = Math.ceil(heightPx * scale);
  const context = canvas.getContext('2d');
  if (!context) {
    const texture = new THREE.CanvasTexture(canvas);
    return { texture, aspect: 1, screenHeight: heightPx };
  }
  context.scale(scale, scale);
  roundRectPath(context, widthPx, heightPx, borderRadius);
  context.fillStyle = badgeBackground;
  context.fill();
  context.lineWidth = 2;
  context.strokeStyle = borderColor;
  context.stroke();
  if (isHighway) {
    context.fillStyle = isGHighway ? '#e60012' : '#fff900';
    context.fillRect(2, 1, widthPx - 4, 5);
  }
  context.font = `850 ${fontSizePx}px ${projectFontFamily}`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillStyle = badgeColor;
  context.fillText(ref, widthPx / 2, heightPx / 2 + (isHighway ? 3 : 1));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const asset: CanvasTextureAsset = {
    texture,
    aspect: widthPx / heightPx,
    screenHeight: heightPx,
  };
  if (projectFontsLoaded) badgeTextureCache.set(cacheKey, asset);
  return asset;
}

/** 没有图片图标时，用 Material Symbols 字形兜底（与 2D MarkerListIcon 一致）。 */
function getSymbolTexture(name: string, color: string): CanvasTextureAsset | null {
  if (!projectFontsLoaded) return null;
  const cacheKey = `${name}|${color}`;
  const cached = symbolTextureCache.get(cacheKey);
  if (cached) return cached;
  const size = 120;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.font = `400 ${size - 12}px ${symbolFontFamily}`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillStyle = color;
  context.fillText(name, size / 2, size / 2 + 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const asset: CanvasTextureAsset = { texture, aspect: 1, screenHeight: 20 };
  symbolTextureCache.set(cacheKey, asset);
  return asset;
}

/** 玩家头像：圆角正方形裁切 + 在线/离线/当前账号描边（区别于 POI 图标，玩家标记统一为圆角方块）。 */
function getAvatarTexture(
  url: string,
  presence: 'online' | 'offline',
  isCurrentAccount: boolean,
): CanvasTextureAsset | null {
  const ringColor =
    presence === 'offline' ? '#9aa1a8' : isCurrentAccount ? getMapAccentColor() : '#ffffff';
  const cacheKey = `${url}|${presence}|${isCurrentAccount}`;
  const cached = avatarTextureCache.get(cacheKey);
  if (cached) return cached;
  const image = new Image();
  image.crossOrigin = 'anonymous';
  const size = 96;
  const inset = 6;
  const box = size - inset * 2;
  const radius = 20;
  const finish = (canvas: HTMLCanvasElement) => {
    const canvasTexture = new THREE.CanvasTexture(canvas);
    canvasTexture.colorSpace = THREE.SRGBColorSpace;
    canvasTexture.minFilter = THREE.LinearFilter;
    canvasTexture.magFilter = THREE.LinearFilter;
    const asset: CanvasTextureAsset = { texture: canvasTexture, aspect: 1, screenHeight: 24 };
    avatarTextureCache.set(cacheKey, asset);
    notifyTextureCachesInvalidated();
  };
  /** 头像跨域加载失败时用「彩色圆角方块 + 人形图标」兜底，避免玩家标记整体消失。 */
  const drawFallback = () => {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.save();
    context.translate(inset, inset);
    if (presence === 'offline') context.globalAlpha = 0.66;
    roundRectPath(context, box, box, radius);
    context.fillStyle = ringColor === '#ffffff' ? getMapAccentColor() : ringColor;
    context.fill();
    context.lineWidth = 6;
    context.strokeStyle = '#ffffff';
    context.stroke();
    if (projectFontsLoaded) {
      context.globalAlpha = presence === 'offline' ? 0.8 : 1;
      context.font = `400 ${box * 0.62}px ${symbolFontFamily}`;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillStyle = '#ffffff';
      context.fillText('person', box / 2, box / 2 + 2);
    }
    context.restore();
    finish(canvas);
  };
  const draw = () => {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.save();
    context.translate(inset, inset);
    roundRectPath(context, box, box, radius);
    context.clip();
    if (presence === 'offline') context.globalAlpha = 0.58;
    const ratio = Math.max(
      box / Math.max(1, image.naturalWidth),
      box / Math.max(1, image.naturalHeight),
    );
    const width = image.naturalWidth * ratio;
    const height = image.naturalHeight * ratio;
    context.drawImage(image, (box - width) / 2, (box - height) / 2, width, height);
    context.restore();
    context.save();
    context.translate(inset, inset);
    roundRectPath(context, box, box, radius);
    context.lineWidth = 6;
    context.strokeStyle = ringColor;
    context.stroke();
    context.restore();
    finish(canvas);
  };
  image.onload = draw;
  image.onerror = drawFallback;
  if (!url) {
    // 没有头像的玩家：直接用兜底圆角方块 + 人形图标。
    drawFallback();
    return avatarTextureCache.get(cacheKey) ?? null;
  }
  image.src = url;
  // 头像域被网络策略卡住时 onload/onerror 都可能很久不触发：1.2s 后先用兜底图标占位。
  window.setTimeout(() => {
    if (!avatarTextureCache.has(cacheKey)) drawFallback();
  }, 1200);
  return null;
}

/** 规划中车站：灰色描边空心圆，对应 2D `.map-transit-planned-station`。 */
function getPlannedStationTexture(): CanvasTextureAsset {
  const cacheKey = getMapPanelColor();
  const cached = plannedStationTextureCache.get(cacheKey);
  if (cached) return cached;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  const asset: CanvasTextureAsset = {
    texture: new THREE.CanvasTexture(canvas),
    aspect: 1,
    screenHeight: 16,
  };
  if (context) {
    context.beginPath();
    context.arc(size / 2, size / 2, size / 2 - 8, 0, Math.PI * 2);
    context.fillStyle = cacheKey;
    context.fill();
    context.lineWidth = 12;
    context.strokeStyle = '#5f6b67';
    context.stroke();
  }
  asset.texture.colorSpace = THREE.SRGBColorSpace;
  asset.texture.minFilter = THREE.LinearFilter;
  asset.texture.magFilter = THREE.LinearFilter;
  plannedStationTextureCache.set(cacheKey, asset);
  return asset;
}

/**
 * 路线起点/终点图标：使用 Material Symbols 的 location_on / flag 字形，
 * 与项目统一图标体系一致（不再自绘路径）。
 */
function getRouteSymbolTexture(kind: 'pin' | 'flag', color: string): CanvasTextureAsset | null {
  const cacheKey = `${kind}|${color}`;
  const cached = routeSymbolTextureCache.get(cacheKey);
  if (cached) return cached;
  const size = 120;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) {
    // Material Symbols 的 FILL:1 轮廓路径（Canvas2D 不支持可变字体 FILL 轴，
    // 这里直接使用同一套填充字形路径，效果等价于 FILL:1）。
    const path = new Path2D(filledRouteSymbolPaths[kind]);
    const scale = size / 960;
    context.save();
    context.translate(0, size);
    context.scale(scale, scale);
    context.lineJoin = 'round';
    context.lineWidth = 56;
    context.strokeStyle = '#ffffff';
    context.stroke(path);
    context.fillStyle = color;
    context.fill(path);
    context.restore();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const asset: CanvasTextureAsset = { texture, aspect: 1, screenHeight: 34 };
  routeSymbolTextureCache.set(cacheKey, asset);
  return asset;
}

const currentLocationDotTextureCache = new Map<string, CanvasTextureAsset>();

type SkyPhase = 'dawn' | 'day' | 'dusk' | 'night';

/** 城市坐标：用于按真实日出日落时间切换天空。 */
const SKY_LATITUDE = 41.8;
const SKY_LONGITUDE = 123.5;

/** 用经纬度计算当地日出/日落时刻（本地小时，小数），不依赖外部库。 */
function getSkySunTimes(date: Date): { sunrise: number; sunset: number } {
  const yearStart = Date.UTC(date.getFullYear(), 0, 0);
  const dayOfYear = Math.floor(
    (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - yearStart) / 86400000,
  );
  const latitude = (SKY_LATITUDE * Math.PI) / 180;
  const declination = ((23.44 * Math.PI) / 180) * Math.sin((2 * Math.PI * (dayOfYear - 81)) / 365);
  const b = (2 * Math.PI * (dayOfYear - 81)) / 364;
  const equationOfTime = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
  // 太阳正午（UTC 分钟）：经度越靠东越早。
  const solarNoonUtcMinutes = 720 - 4 * SKY_LONGITUDE - equationOfTime;
  const cosHourAngle = -Math.tan(latitude) * Math.tan(declination);
  const hourAngleDegrees = (Math.acos(Math.max(-1, Math.min(1, cosHourAngle))) * 180) / Math.PI;
  const sunriseUtcMinutes = solarNoonUtcMinutes - 4 * hourAngleDegrees;
  const sunsetUtcMinutes = solarNoonUtcMinutes + 4 * hourAngleDegrees;
  const toLocalHour = (utcMinutes: number): number => {
    const moment = new Date(
      Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) + utcMinutes * 60000,
    );
    return moment.getHours() + moment.getMinutes() / 60;
  };
  return { sunrise: toLocalHour(sunriseUtcMinutes), sunset: toLocalHour(sunsetUtcMinutes) };
}

function resolveSkyPhase(date: Date = new Date()): SkyPhase {
  const { sunrise, sunset } = getSkySunTimes(date);
  const hour = date.getHours() + date.getMinutes() / 60;
  const transition = 0.75;
  if (hour >= sunrise - transition && hour <= sunrise + transition) return 'dawn';
  if (hour >= sunset - transition && hour <= sunset + transition) return 'dusk';
  if (hour > sunrise + transition && hour < sunset - transition) return 'day';
  return 'night';
}

/** 深浅色模式优先：浅色模式不出现深夜天空（夜间按黄昏处理），暗色模式保持暗色调。 */
function resolveThemedSkyPhase(phase: SkyPhase, dark: boolean): SkyPhase {
  if (dark) return phase;
  return phase === 'night' ? 'dusk' : phase;
}

/**
 * 天空三段渐变色：天顶（top）/ 中天（mid）/ 地平线（horizon）。
 * 三段之间用 smoothstep 连续插值，不产生分层色带。
 * 配色取 Minecraft 原版天色：白天蓝、日出橙紫、日落橙红、夜晚深蓝；深色主题用更暗的一套。
 * 关键约束：horizon 同时是远景雾色，因此「天空在地平线处的颜色」与「地面在地平线处的颜色」严格相等。
 */
interface SkyPalette {
  top: string;
  mid: string;
  horizon: string;
}

function getSkyPalette(phase: SkyPhase, dark: boolean): SkyPalette {
  const lightPalettes: Record<SkyPhase, SkyPalette> = {
    // 白天：Minecraft 原版蓝天天顶 #78A7FF，向地平线逐渐变浅。
    day: { top: '#78a7ff', mid: '#a6c8ff', horizon: '#cbe3ff' },
    // 日出：地平线暖橙，中天偏紫，天顶仍是深蓝。
    dawn: { top: '#4a5a96', mid: '#a98ac0', horizon: '#ffc08d' },
    // 日落：地平线橙红，中天橙粉，天顶蓝紫。
    dusk: { top: '#3f4478', mid: '#c77b92', horizon: '#f79c66' },
    // 浅色主题夜间按 dusk 呈现，此配色仅作兜底。
    night: { top: '#0a1122', mid: '#131d33', horizon: '#1a2740' },
  };
  const darkPalettes: Record<SkyPhase, SkyPalette> = {
    day: { top: '#16213a', mid: '#243452', horizon: '#3d5a86' },
    dawn: { top: '#1a2038', mid: '#37283f', horizon: '#6f4a52' },
    dusk: { top: '#131a2e', mid: '#2c2338', horizon: '#55323c' },
    night: { top: '#04070e', mid: '#0a1220', horizon: '#101b30' },
  };
  return (dark ? darkPalettes : lightPalettes)[phase];
}

/** 2D 视图里的「白边蓝点」当前位置标记（当前账号玩家位置/默认位置）。 */
function getCurrentLocationDotTexture(): CanvasTextureAsset {
  const cached = currentLocationDotTextureCache.get('dot');
  if (cached) return cached;
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) {
    const center = size / 2;
    // 外圈浅蓝光晕
    context.beginPath();
    context.arc(center, center, 33, 0, Math.PI * 2);
    context.fillStyle = 'rgba(26, 115, 232, 0.28)';
    context.fill();
    // 白边 + 蓝色圆点
    context.beginPath();
    context.arc(center, center, 23, 0, Math.PI * 2);
    context.fillStyle = '#1a73e8';
    context.fill();
    context.lineWidth = 10;
    context.strokeStyle = '#ffffff';
    context.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const asset: CanvasTextureAsset = { texture, aspect: 1, screenHeight: 20 };
  currentLocationDotTextureCache.set('dot', asset);
  return asset;
}

// ---------------------------------------------------------------------------
// 道路/线路几何工具
// ---------------------------------------------------------------------------

function isDarkTheme(): boolean {
  const root = document.documentElement;
  return (
    root.dataset.colorScheme === 'dark' ||
    (root.dataset.colorScheme !== 'light' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches)
  );
}

function buildTileUrl(template: string, zoom: number, tileX: number, tileZ: number): string {
  return template
    .replaceAll('{z}', String(zoom))
    .replaceAll('{xd}', String(Math.floor(tileX / 10)))
    .replaceAll('{yd}', String(Math.floor(tileZ / 10)))
    .replaceAll('{x}', String(tileX))
    .replaceAll('{y}', String(tileZ));
}

/** 兼容旧数据：道路既可能是 LineString，也可能是散点 MultiPoint（需按最近邻排序）。 */
function getRoadPathCoordinates(marker: MapMarker): Array<[number, number]> | null {
  if (marker.geometry.type === 'LineString') return marker.geometry.coordinates;
  if (marker.geometry.type === 'MultiPoint') {
    return orderMapRoadCoordinates(marker.geometry.coordinates);
  }
  return null;
}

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

/** 把折线按「实线段 / 间隔」切成多段，用于路线与规划线路的虚线渲染。 */
function buildDashedPolyline(
  coordinates: Array<[number, number]>,
  dashLength: number,
  gapLength: number,
): Array<Array<[number, number]>> {
  const path = buildRoadPath(coordinates);
  if (!path) return [];
  const parts: Array<Array<[number, number]>> = [];
  const step = Math.max(1, dashLength + gapLength);
  for (let start = 0; start < path.totalLength; start += step) {
    const from = pointAtDistance(path, start);
    const to = pointAtDistance(path, Math.min(path.totalLength, start + dashLength));
    if (from && to) parts.push([from.point, to.point]);
  }
  return parts;
}

/** 只收集真正的交叉路口（多条道路共享的拐点），道路自身拐点不再阻挡标签。 */
function collectRoadIntersections(lineMarkers: MapMarker[]): Array<[number, number]> {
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
  // 短路段至少放得下一个标签：步长不超过可用区间。
  const step = Math.max(40, Math.min(spacing, end - start));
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

/**
 * 路名候选锚点：沿整条道路均匀撒点（不是只从起点取两个），供「按可视范围挑插入位置」使用。
 * 返回数量受 maxCount 限制，并避开真正的交叉路口。
 */
function collectRoadLabelCandidates(
  path: RoadPath,
  spacing: number,
  intersectionClearance: number,
  intersections: Array<[number, number]>,
  maxCount: number,
): Array<{ distance: number; point: [number, number]; direction: [number, number] }> {
  const endMargin = Math.min(140, Math.max(36, path.totalLength * 0.18));
  const start = endMargin;
  const end = path.totalLength - endMargin;
  if (end <= start) return [];
  const step = Math.max(40, spacing);
  const total = Math.max(1, Math.floor((end - start) / step) + 1);
  const count = Math.min(maxCount, total);
  const candidates: Array<{
    distance: number;
    point: [number, number];
    direction: [number, number];
  }> = [];
  for (let index = 0; index < count; index += 1) {
    const ratio = count === 1 ? 0.5 : index / (count - 1);
    const target = start + (end - start) * ratio;
    const sample = pointAtDistance(path, target);
    if (!sample) continue;
    const blocked = intersections.some(
      (intersection) =>
        Math.hypot(intersection[0] - sample.point[0], intersection[1] - sample.point[1]) <
        intersectionClearance,
    );
    if (blocked) continue;
    candidates.push({ distance: target, point: sample.point, direction: sample.direction });
  }
  return candidates;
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

/** 交通模式优先保留的站点名称（部分 POI 分类字段不准确，用名称兜底）。 */
const transitStationLabelPattern =
  /(地铁站|火车站|客运站|汽车站|公交站|公交枢纽|轻轨站|有轨电车站|轨道站)/;

function isTransitStationLabel(label: string): boolean {
  return transitStationLabelPattern.test(label);
}

/**
 * 默认（未聚焦）也绘制走向的线路：地铁/有轨/轮渡/地方铁路数量少，走向本身就是地图信息。
 * 公交与客运线路数量多（本地数据 50+ 条），只在「交通」模式或聚焦单条线路时绘制，
 * 避免一次铺满整张图、压住路网与 POI。
 */
const alwaysVisibleTransitLineModes = new Set(['metro', 'tram', 'ferry', 'railway']);

/** 兼容没有新字段的旧快照：从 id 前缀或描述里的模式名反推线路方式。 */
const transitLineModeByDescriptionLabel: Readonly<Record<string, string>> = {
  地铁: 'metro',
  有轨: 'tram',
  公交: 'bus',
  客运: 'coach',
  轮渡: 'ferry',
  地方铁路: 'railway',
  铁路: 'railway',
};

function resolveTransitLineMode(marker: MapMarker): string | null {
  if (marker.transitLineMode) return marker.transitLineMode;
  const idPrefix = /^transit-line-([a-z][a-z-]*):/.exec(marker.id)?.[1];
  if (idPrefix) return idPrefix === 'local-railway' ? 'railway' : idPrefix;
  const descriptionLabel = (marker.description ?? '').split(' · ')[0]?.trim();
  return descriptionLabel ? (transitLineModeByDescriptionLabel[descriptionLabel] ?? null) : null;
}

function isAlwaysVisibleTransitLine(marker: MapMarker): boolean {
  const mode = resolveTransitLineMode(marker);
  return Boolean(mode && alwaysVisibleTransitLineModes.has(mode));
}

// ---------------------------------------------------------------------------
// 标注数据结构
// ---------------------------------------------------------------------------

interface Map3DIconSpec {
  kind: 'image' | 'badge' | 'symbol' | 'avatar' | 'planned' | 'pin' | 'flag';
  url?: string;
  symbol?: MapDynamicSymbol;
  name?: string;
  color?: string;
  presence?: 'online' | 'offline';
  isCurrentAccount?: boolean;
  /** 图标在屏幕上的高度（CSS 像素）；与 2D 图标尺寸对齐。 */
  screenSize: number;
}

interface Map3DLabelEntry {
  id: string;
  markerId: string;
  marker: MapMarker;
  /** 文字；null 表示只有图标（编号出入口、道路编号等）。 */
  text: string | null;
  textColor: string;
  letterSpacing: number;
  icon: Map3DIconSpec | null;
  /** 世界坐标锚点。 */
  world: [number, number, number];
  priority: number;
  focused: boolean;
  /** 道路逐字 token / 路线标签分组，碰撞时整组一起显隐。 */
  groupKey?: string;
  /** 是否为可点击的规划路线端点（用于渲染顺序上的强调）。 */
  routeEndpoint?: boolean;
  /** 玩家标记：不参与碰撞隐藏，也不占用其它标签的位置。 */
  ignoreCollision?: boolean;
  /** 淡化图标（路线规划/线路聚焦时弱化无关 POI）。 */
  dimmed?: boolean;
  /** 强制隐藏文字标签（弱化 POI 时使用）。 */
  suppressText?: boolean;
  /** 强制保留文字标签（路线起终点、上下车站、线路沿途车站）。 */
  forceText?: boolean;
  /** 强制可见（选中道路的路名：只要在屏幕内就不被碰撞隐藏）。 */
  forceVisible?: boolean;

  /** 淡化文字（路线规划时插空显示其它 POI 标签）。 */
  dimText?: boolean;
}

/** 路线规划结果覆盖层：由 /map 主页面传入，3D 视图只负责渲染。 */
export interface Map3DRoutePlanOverlay {
  segments: Array<{
    coordinates: Array<[number, number]>;
    color: string;
    kind: 'walk' | 'taxi' | 'transit' | 'transfer';
  }>;
  origin: { coordinates: [number, number]; label: string } | null;
  destination: { coordinates: [number, number]; label: string } | null;
  roadLabels?: Array<{ coordinates: Array<[number, number]>; label: string; color?: string }>;
  /** 路线涉及的地图标记 id；有值时只显示这些标记的文字标签。 */
  markerIds?: string[];
  /** 路线规划结果本身列出的沿途经停站 POI id（按顺序），用于保留这些站的图标。 */
  stopMarkerIds?: string[];
  /** 必须保留文字标签的标记 id（起终点、各段上下车站点）。 */
  forceLabelMarkerIds?: string[];
  /** 选中线路颜色（用于路线整体强调）。 */
  color?: string;
}

/** 聚焦线路的站点清单（与侧栏线路详情的停站列表一致），供 3D 精确高亮沿途车站。 */
export interface Map3DFocusedTransitLineInfo {
  mode: string;
  stationNames: string[];
  /** 线路明确绑定的停靠 POI 标记 id（stopLocationRefs / stationMarkerIds）。 */
  stationMarkerIds?: string[];
}

/** 外部（/map 主页面控件）驱动 3D 相机的接口。 */
export interface Map3DViewController {
  zoomBy(delta: number): void;
  panByScreenDelta(deltaX: number, deltaY: number): void;
  rotateBy(degrees: number): void;
  pitchBy(degrees: number): void;
  resetView(): void;
  /** 跳到指定坐标（「回到当前位置」）：只移动中心并恢复默认缩放。 */
  focusLocation(x: number, z: number): void;
  /** 当前期望朝向/俯仰角，供页面渲染指北针等指示器。 */
  getOrientation(): { heading: number; pitch: number };
}

interface Map3DViewProps {
  markers: MapMarkerSnapshot['markers'];
  areaColorByCategory: ReadonlyMap<string, string>;
  courtyardAreaIds: ReadonlySet<string>;
  focusedMarkerId: string | null;
  /** 当前聚焦的线路（含停站清单）；用于让 3D 沿途车站与线路详情列表保持一致。 */
  focusedTransitLineInfo?: Map3DFocusedTransitLineInfo | null;
  /** 页面侧（搜索/列表）悬停的 POI：3D 视图同步高亮对应标记/区域/体块。 */
  hoveredMarkerId?: string | null;
  /** 光标在 3D 画布上移动时回报地面坐标（X/Z）；移出画布回报 null。 */
  onCursorWorldChange?: (point: { x: number; z: number } | null) => void;
  initialCenterX: number;
  initialCenterZ: number;
  initialZoom: number;
  tileTemplate: string;
  /** 当前瓦片源支持的缩放层级（不同来源最大层级不同，越界会请求不到瓦片）。 */
  tileZoomRange?: { minZoom: number; maxZoom: number };
  /** 支持 3D 的设备在 2D 模式下也由 3D 相机渲染：俯仰 90°、体块拍平。 */
  flatView?: boolean;
  /** 2D 视图里的「白边蓝点」当前位置（当前账号玩家位置或默认位置）。 */
  currentLocation?: { x: number; z: number; label: string } | null;
  /** 俯视 2D 模式下把相机中心/缩放同步回页面，供 2D 覆盖层与点击拾取对齐。 */
  onViewChange?: (view: { x: number; z: number; zoom: number }) => void;
  /** 图标 URL 前缀，与 2D 地图 markerIconBaseUrl 一致。 */
  markerIconBaseUrl?: string;
  /** 与 2D 地图一致：卫星模式铺瓦片，路网/交通模式用纯色底 + 区域染色 + 道路线。 */
  browseMode?: MapBrowseMode;
  initialPitch?: number;
  initialHeading?: number;
  /** 与地图页图层开关对齐：标记点/玩家/线要素。 */
  showMarkers?: boolean;
  showPlayers?: boolean;
  showLinearFeatures?: boolean;
  /** 路线规划结果（/map 通过侧栏规划时传入）。 */
  routePlan?: Map3DRoutePlanOverlay | null;
  /** /map 主页面侧栏等浮层占据的屏幕安全区内边距（CSS 像素）。 */
  safeInset?: { left: number; right: number; top: number; bottom: number };
  /** 由 /map 主页面工具栏/快捷键接管相机时置 true：组件不再自行处理平移/缩放键。 */
  externalControls?: boolean;
  /** 3D/2D 切换退场：保持挂载播放淡出动画。 */
  leaving?: boolean;
  onClose: () => void;
  onSelectMarker: (marker: MapMarkerSnapshot['markers'][number]) => void;
  /** 相机控制器就绪/销毁回调；/map 主页面用它把工具栏接进 3D 视图。 */
  onControllerReady?: (controller: Map3DViewController | null) => void;
}

interface LabelSpriteSet {
  entry: Map3DLabelEntry;
  iconMain: THREE.Sprite | null;
  iconGhost: THREE.Sprite | null;
  /** 悬停时给图标补的圆角框（位于图标之后、文字之前）。 */
  iconHoverFrame: THREE.Sprite | null;
  /** 悬停框相对图标四周外扩的世界尺寸（跟随图标尺寸）。 */
  hoverFramePad: number;
  /** 图标是否以中心点对齐 POI 锚点（路线 pin/flag 仍用底部锚点）。 */
  iconCentered: boolean;
  textMain: THREE.Sprite | null;
  textGhost: THREE.Sprite | null;
  iconVersion: number;
  textVersion: number;
  textHovered: boolean;
  /** 淡入淡出透明度（0~1）：标签显隐与锚点/形态变化时做过渡。 */
  alpha: number;
  targetVisible: boolean;
  iconVisible: boolean;
  textVisible: boolean;
  /** 已从标签列表移除，等待淡出后销毁。 */
  retired: boolean;
  /** 用于检测标签形态（文字/图标）变化的签名。 */
  signature: string;
  /** 平滑跟随的显示位置（道路锚点重算时避免跳变）。 */
  displayIcon: THREE.Vector3;
  displayText: THREE.Vector3;
  desiredIcon: [number, number, number];
  desiredText: [number, number, number];
}

function createSprite(
  texture: THREE.Texture | null,
  renderOrder: number,
  options: { depthTest: boolean; opacity?: number; centerX: number; centerY: number },
): THREE.Sprite {
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: options.depthTest,
    depthWrite: false,
    opacity: options.opacity ?? 1,
  });
  const sprite = new THREE.Sprite(material);
  sprite.center.set(options.centerX, options.centerY);
  sprite.renderOrder = renderOrder;
  return sprite;
}

// ---------------------------------------------------------------------------
// 楼体几何
// ---------------------------------------------------------------------------

function pushVertex(
  positions: number[],
  colors: number[],
  x: number,
  y: number,
  z: number,
  color: THREE.Color,
): void {
  positions.push(x, y, z);
  colors.push(color.r, color.g, color.b);
}

function buildVolumeMesh(shape: Map3DShape): THREE.Mesh | null {
  const outer = shape.rings[0];
  if (!outer || outer.length < 3) return null;
  const positions: number[] = [];
  const colors: number[] = [];
  const height = shape.height * volumeHeightScale;
  const contour = outer.map(([x, z]) => new THREE.Vector2(x, z));

  if (height <= 0.01) {
    // 选中态：平面院落/场地直接染成分类色并提高不透明度。
    const color = new THREE.Color(shape.selected ? shape.selectionColor : shape.flatColor);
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
    // 选中态：整个体块（顶面 + 墙面）染成该分类的地图色，与 2D 选中体块配色对应。
    const selectionColor = new THREE.Color(shape.selectionColor);
    const shadowColor = new THREE.Color(0x0b1220);
    // 体块配色随主题调整：浅色模式比背景更深，深色模式比背景略浅。
    const volumeDark = isDarkTheme();
    const roofColor = shape.selected
      ? selectionColor.clone().lerp(new THREE.Color(0xffffff), 0.08)
      : volumeDark
        ? new THREE.Color(shape.roofColor).lerp(new THREE.Color(0x0f1415), 0.92)
        : new THREE.Color(shape.roofColor).lerp(new THREE.Color(0x7b878c), 0.52);
    const wallTint = volumeDark ? new THREE.Color(0x0e1416) : new THREE.Color(0x3f4b50);
    const wallBlend = volumeDark ? 0.82 : 0.54;
    const wallColors = shape.selected
      ? ([0, 0.18, 0.34, 0.5].map((amount) =>
          selectionColor.clone().lerp(shadowColor, amount),
        ) as unknown as [THREE.Color, THREE.Color, THREE.Color, THREE.Color])
      : shape.wallColors.map((item) => new THREE.Color(item).lerp(wallTint, wallBlend));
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
    opacity: flat
      ? shape.selected
        ? Math.max(0.42, shape.flatOpacity + 0.2)
        : Math.max(0.18, shape.flatOpacity)
      : shape.selected
        ? 0.9
        : 0.74,
    depthWrite: true,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 2;
  mesh.userData.markerId = shape.markerId;
  mesh.userData.baseOpacity = material.opacity;
  if (!flat) {
    // 楼体轮廓线：让墙角和相交棱在 WebGL 里也能读出来。
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry, 24),
      new THREE.LineBasicMaterial({
        color: shape.selected ? 0x0f766e : 0x1e293b,
        transparent: true,
        opacity: shape.selected ? 0.8 : 0.55,
      }),
    );
    edges.renderOrder = 3;
    mesh.add(edges);
  }
  return mesh;
}

// ---------------------------------------------------------------------------
// 组件
// ---------------------------------------------------------------------------

export function Map3DView({
  markers,
  areaColorByCategory,
  courtyardAreaIds,
  focusedMarkerId,
  focusedTransitLineInfo = null,
  hoveredMarkerId = null,
  onCursorWorldChange,
  initialCenterX,
  initialCenterZ,
  initialZoom,
  tileTemplate,
  tileZoomRange,
  markerIconBaseUrl = '',
  browseMode = 'satellite',
  initialPitch = 88,
  initialHeading = 0,
  showMarkers = true,
  showPlayers = true,
  showLinearFeatures = true,
  routePlan = null,
  safeInset,
  externalControls = false,
  leaving = false,
  flatView = false,
  currentLocation = null,
  onViewChange,
  onClose,
  onSelectMarker,
  onControllerReady,
}: Map3DViewProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [ready, setReady] = useState(false);
  const flatViewRef = useRef(flatView);
  flatViewRef.current = flatView;
  const currentLocationRef = useRef(currentLocation);
  currentLocationRef.current = currentLocation;
  const onViewChangeRef = useRef(onViewChange);
  const hoveredMarkerIdRef = useRef<string | null>(hoveredMarkerId);
  hoveredMarkerIdRef.current = hoveredMarkerId;
  const onCursorWorldChangeRef = useRef(onCursorWorldChange);
  onCursorWorldChangeRef.current = onCursorWorldChange;
  onViewChangeRef.current = onViewChange;
  const apiRef = useRef<{
    rebuildVolumes: () => void;
    rebuildLines: () => void;
    rebuildRoute: () => void;
    fitRoute: () => void;
    applyMode: () => void;
    applyTheme: () => void;
    refreshLabels: (force?: boolean) => void;
  } | null>(null);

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

  // 与 2D `shouldRenderAsPointPoi` 对齐：道路类点位由线要素层负责，玩家单独一层。
  const pointMarkers = useMemo(
    () =>
      markers.filter(
        (marker) =>
          marker.geometry.type === 'Point' &&
          !marker.playerLocation &&
          marker.transitOperationStatus !== 'closed' &&
          (marker.categoryId !== 'road' || Boolean(marker.spatial?.hideMarkerIcon)),
      ),
    [markers],
  );
  const playerMarkers = useMemo(
    () =>
      showPlayers
        ? markers.filter(
            (marker) => marker.geometry.type === 'Point' && Boolean(marker.playerLocation),
          )
        : [],
    [markers, showPlayers],
  );
  const roadMarkers = useMemo(
    () =>
      markers.filter(
        (marker) => isMapRoadGeometryMarker(marker) && marker.geometry.type !== 'Point',
      ),
    [markers],
  );
  // 全部交通线路（地铁/有轨/公交/轮渡/地方铁路/客运）。具体是否绘制由 mode 与聚焦状态决定：
  // 常显方式见 `alwaysVisibleTransitLineModes`，其余在「交通」模式或聚焦时展示。
  const transitLineMarkers = useMemo(
    () => markers.filter((marker) => marker.categoryId === 'transit-line'),
    [markers],
  );

  const markerRef = useRef(markers);
  const pointMarkersRef = useRef(pointMarkers);
  const playerMarkersRef = useRef(playerMarkers);
  const roadMarkersRef = useRef(roadMarkers);
  const transitLineMarkersRef = useRef(transitLineMarkers);
  const shapesRef = useRef(shapes);
  const markerByIdRef = useRef(markerById);
  const areaColorRef = useRef(areaColorByCategory);
  const courtyardAreaIdsRef = useRef(courtyardAreaIds);
  const focusedMarkerIdRef = useRef(focusedMarkerId);
  const focusedTransitLineInfoRef = useRef(focusedTransitLineInfo);
  const showMarkersRef = useRef(showMarkers);
  const showPlayersRef = useRef(showPlayers);
  const showLinearFeaturesRef = useRef(showLinearFeatures);
  const browseModeRef = useRef<MapBrowseMode>(browseMode);
  const routePlanRef = useRef(routePlan);
  const safeInsetRef = useRef(safeInset);
  const markerIconBaseUrlRef = useRef(markerIconBaseUrl);
  const tileTemplateRef = useRef(tileTemplate);
  const tileZoomRangeRef = useRef(tileZoomRange);
  const onSelectMarkerRef = useRef(onSelectMarker);
  const onControllerReadyRef = useRef(onControllerReady);
  /** 场景初始化后写入的相机控制器；键盘旋转/俯仰直接复用。 */
  const viewControllerRef = useRef<Map3DViewController | null>(null);
  markerRef.current = markers;
  pointMarkersRef.current = pointMarkers;
  playerMarkersRef.current = playerMarkers;
  roadMarkersRef.current = roadMarkers;
  transitLineMarkersRef.current = transitLineMarkers;
  shapesRef.current = shapes;
  markerByIdRef.current = markerById;
  areaColorRef.current = areaColorByCategory;
  courtyardAreaIdsRef.current = courtyardAreaIds;
  focusedMarkerIdRef.current = focusedMarkerId;
  focusedTransitLineInfoRef.current = focusedTransitLineInfo;
  showMarkersRef.current = showMarkers;
  showPlayersRef.current = showPlayers;
  showLinearFeaturesRef.current = showLinearFeatures;
  browseModeRef.current = browseMode;
  routePlanRef.current = routePlan;
  safeInsetRef.current = safeInset;
  markerIconBaseUrlRef.current = markerIconBaseUrl;
  tileTemplateRef.current = tileTemplate;
  tileZoomRangeRef.current = tileZoomRange;
  onSelectMarkerRef.current = onSelectMarker;
  onControllerReadyRef.current = onControllerReady;

  // 字体就绪后清空纹理缓存：避免首帧用回退字体烘焙标签/编号。
  useEffect(() => {
    void ensureProjectFontsLoaded();
    const listener = () => notifyTextureCachesInvalidated();
    iconLoadListeners.push(listener);
    return () => {
      iconLoadListeners = iconLoadListeners.filter((item) => item !== listener);
    };
  }, []);

  // 选中取景：仅在「选中项变化」或「选中项位置变化」时派发一次，场景内负责平滑过渡。
  const focusedMarkerFitKey = useMemo(() => {
    if (!focusedMarkerId) return '';
    const marker = markerById.get(focusedMarkerId);
    if (!marker) return '';
    const [x, z] = getMap3DMarkerCenter(marker);
    return `${focusedMarkerId}:${x.toFixed(2)}:${z.toFixed(2)}`;
  }, [focusedMarkerId, markerById]);
  useEffect(() => {
    if (!focusedMarkerFitKey) return;
    containerRef.current?.dispatchEvent(
      new CustomEvent('yct:map3d-focus-fit', {
        detail: { markerId: focusedMarkerId, key: focusedMarkerFitKey },
      }),
    );
  }, [focusedMarkerFitKey, focusedMarkerId]);

  // 主渲染循环只初始化一次；数据/模式变化通过 apiRef 里的重建函数响应。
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
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(cameraFov, 1, 5, 120000);
    const groundGroup = new THREE.Group();
    const lineGroup = new THREE.Group();
    const routeGroup = new THREE.Group();
    const volumeGroup = new THREE.Group();
    const labelGroup = new THREE.Group();
    /** 悬停线性要素（道路/地铁线）时的路径高亮层，与常规线层分离便于整体重建。 */
    const hoverLineGroup = new THREE.Group();
    scene.add(groundGroup, lineGroup, routeGroup, volumeGroup, labelGroup, hoverLineGroup);

    // ------------------------- 天空穹顶 -------------------------
    // 用 shader 按「视线方向仰角」逐像素插值的穹顶代替静态天空贴图：
    // 天色随相机 pitch / heading / 视口宽高比逐帧正确变化；地平线以下恒为地平线色，
    // 与远景雾色严格相等，因此天地交界处不会出现硬边。
    const skyUniforms = {
      topColor: { value: new THREE.Color('#78a7ff') },
      midColor: { value: new THREE.Color('#a6c8ff') },
      horizonColor: { value: new THREE.Color('#cbe3ff') },
    };
    const skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(100, 32, 16),
      new THREE.ShaderMaterial({
        uniforms: skyUniforms,
        vertexShader: `
          varying vec3 vWorldPosition;
          void main() {
            vec4 worldPosition = modelMatrix * vec4(position, 1.0);
            vWorldPosition = worldPosition.xyz;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform vec3 topColor;
          uniform vec3 midColor;
          uniform vec3 horizonColor;
          varying vec3 vWorldPosition;

          // 交错梯度噪声：给 8bit 输出加约 ±0.5 LSB 的抖动，打散连续渐变上的色带。
          float skyDither(vec2 position) {
            return fract(52.9829189 * fract(dot(position, vec2(0.06711056, 0.00583715))));
          }

          void main() {
            // 视线方向由世界方向决定：穹顶跟随相机平移，因此与地图位置无关；
            // elevation 对任意 pitch / heading / 视口宽高比都对应真实几何地平线。
            vec3 direction = normalize(vWorldPosition - cameraPosition);
            float elevation = clamp(direction.y, -1.0, 1.0);
            float height = clamp(elevation, 0.0, 1.0);
            // 连续三段渐变（地平线 → 中天 → 天顶）：smoothstep 两端导数为 0，不产生分层色带。
            // 低俯仰时可见天空只有地平线以上十几度，过渡带因此压在低仰角区，
            // 保证「橙 → 粉 → 紫」在可见范围内是连续渐变而不是一段纯色。
            float lower = smoothstep(0.0, 0.3, height);
            float upper = smoothstep(0.1, 0.55, height);
            vec3 color = mix(horizonColor, midColor, lower);
            color = mix(color, topColor, upper);
            if (elevation < 0.0) {
              // 地平线以下恒为地平线色（= 远景雾色）：远裁剪/底板边缘造成的空隙也看不出接缝。
              color = horizonColor;
            }
            gl_FragColor = vec4(color, 1.0);
            #include <colorspace_fragment>
            // 抖动放在颜色编码之后：只打散色带，不改变整体颜色。
            gl_FragColor.rgb += (skyDither(gl_FragCoord.xy) - 0.5) / 255.0;
          }
        `,
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        fog: false,
      }),
    );
    skyDome.frustumCulled = false;
    skyDome.renderOrder = -1000;
    scene.add(skyDome);

    /** 当前天空地平线色：同时作为远景雾色，保证天空与地面在地平线处的颜色完全一致。 */
    const skyHorizonColor = new THREE.Color(0xcbe3ff);
    // 地面底板只按主题取地图底色（不随天空染色），远处由雾过渡到地平线色。
    const basePlane = new THREE.Mesh(
      // 足够大：任意视角下远裁剪面之外的地面都已完全被雾染色，看不到底板边缘。
      // 不用无限大平面：过大的三角形会让深度插值精度变差，和瓦片/地面色块打架。
      new THREE.PlaneGeometry(400000, 400000),
      new THREE.MeshBasicMaterial({ color: 0x202827 }),
    );
    basePlane.rotation.x = -Math.PI / 2;
    basePlane.position.y = -0.4;
    scene.add(basePlane);

    const textureLoader = new THREE.TextureLoader();
    textureLoader.setCrossOrigin('anonymous');
    const tileTextureCache = new Map<string, THREE.Texture | null>();

    /**
     * 瓦片贴图烘焙：部分瓦片源（如「较新瓦片」）是带透明通道的图，2D 地图里透明区域会露出
     * 地图底色；3D 渲染器里地面材质走不透明通道，透明像素会被当成黑色不透明像素渲染，
     * 表现为黑块、边缘发黑。这里先把瓦片合成到「地面底色」上再上传，3D 里就能看到正确效果。
     */
    const bakeTileTexture = (image: CanvasImageSource): THREE.CanvasTexture | null => {
      const sourceWidth =
        (image as HTMLImageElement).naturalWidth || (image as HTMLImageElement).width || tileSize;
      const sourceHeight =
        (image as HTMLImageElement).naturalHeight || (image as HTMLImageElement).height || tileSize;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, sourceWidth);
      canvas.height = Math.max(1, sourceHeight);
      const context = canvas.getContext('2d');
      if (!context) return null;
      const dark = isDarkTheme();
      // 与地面底板同色，保证半透明边缘与地面无缝衔接。
      context.fillStyle = `#${new THREE.Color(
        browseModeRef.current === 'satellite'
          ? dark
            ? 0x101517
            : 0xeef2f3
          : dark
            ? 0x171d1e
            : 0xe6ebec,
      ).getHexString()}`;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      return texture;
    };

    let width = Math.max(1, container.clientWidth);
    let height = Math.max(1, container.clientHeight);
    // *Ref = 期望视角（交互/控制器直接写），currentView = 实际渲染视角（逐帧平滑逼近）。
    /** 2D 平视模式：接近 90° 的俯视（严格 90° 会让 lookAt 上方向退化）。 */
    const flatCameraPitch = 89.5;
    let flatMode = flatViewRef.current;
    /** 体块生长/收缩进度（2D↔3D 切换动画），0=完全拍平，1=完整体块。 */
    let volumeProgress = flatMode ? 0 : 1;
    /** 远视图（可见跨度 >= 5km）：隐藏体块/院落色块，标签按高度 0 处理。 */
    let farOutMode = false;
    let flatGroundApplied = flatMode;
    let enter3DRequested = false;
    /** 3D 下继续增大俯仰角的累计行程，达到阈值后切回 2D 视图。 */
    let exit3DTravel = 0;
    let exit3DRequested = false;
    /** 平视模式下通过降低俯仰角的手势/键盘进入 3D：带一小段触发行程。 */
    const requestEnter3D = () => {
      if (!flatMode || enter3DRequested) return;
      if (pitchRef.current > flatCameraPitch - 6) return;
      enter3DRequested = true;
      window.dispatchEvent(new CustomEvent('yct:map3d-enter-3d'));
    };
    const startupPitch = flatMode ? flatCameraPitch : initialPitch;
    const distanceRef = { current: 900 };
    const targetRef = { current: { x: initialCenterX, z: initialCenterZ } };
    const pitchRef = { current: startupPitch };
    const headingRef = { current: initialHeading };
    const initialDistance = Math.max(
      60,
      Math.min(30000, height / (2 * Math.tan((cameraFov * Math.PI) / 360) * 2 ** initialZoom)),
    );
    distanceRef.current = initialDistance;
    /**
     * 用户手动控制的基准视角。实际 pitchRef/distanceRef = 基准值 + 构图联动补偿：
     * - framingPitchAssist（度）：顶部空档过大、用户继续缩小时自动抬高的俯仰角；
     * - framingZoomAssist（log）：顶部空档过大、用户继续压低视角时自动拉近的距离。
     * 反向操作时优先回退这些补偿，保证镜头不会被联动「永久锁死」，死区见 FRAMING_* 常量。
     */
    const basePitchRef = { current: startupPitch };
    const baseDistanceRef = { current: initialDistance };
    let framingPitchAssist = 0;
    let framingZoomAssist = 0;
    const applyEffectiveCamera = () => {
      pitchRef.current = Math.max(
        minPitch,
        Math.min(maxPitch, basePitchRef.current + framingPitchAssist),
      );
      distanceRef.current = Math.max(
        60,
        Math.min(30000, baseDistanceRef.current * Math.exp(-framingZoomAssist)),
      );
    };
    /** 取景/复位等直接改写相机后调用：把当前视角当作新的用户基准并清空补偿。 */
    const resetFramingAssist = () => {
      framingPitchAssist = 0;
      framingZoomAssist = 0;
      basePitchRef.current = Math.max(minPitch, Math.min(maxPitch, pitchRef.current));
      baseDistanceRef.current = Math.max(60, Math.min(30000, distanceRef.current));
    };
    const initialView = {
      distance: initialDistance,
      pitch: startupPitch,
      heading: initialHeading,
      x: initialCenterX,
      z: initialCenterZ,
    };
    const currentView = {
      distance: initialDistance,
      pitch: startupPitch,
      heading: initialHeading,
      x: initialCenterX,
      z: initialCenterZ,
    };
    const shortestAngleDelta = (from: number, to: number): number => {
      let delta = ((((to - from) % 360) + 540) % 360) - 180;
      if (!Number.isFinite(delta)) delta = 0;
      return delta;
    };
    /** 逐帧把实际视角平滑逼近期望视角；视角切换、选中取景与滚轮缩放都有过渡。 */
    const advanceView = (dt: number) => {
      // 设置里关闭动态效果时，视角切换与标签过渡都直接跳变。
      const reduceMotion =
        document.documentElement.dataset.motion === 'reduced' ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduceMotion) {
        currentView.x = targetRef.current.x;
        currentView.z = targetRef.current.z;
        currentView.distance = distanceRef.current;
        currentView.pitch = pitchRef.current;
        currentView.heading = headingRef.current;
        return;
      }
      const k = 1 - Math.exp(-dt * 11);
      currentView.x += (targetRef.current.x - currentView.x) * k;
      currentView.z += (targetRef.current.z - currentView.z) * k;
      currentView.distance += (distanceRef.current - currentView.distance) * k;
      currentView.pitch += (pitchRef.current - currentView.pitch) * k;
      currentView.heading += shortestAngleDelta(currentView.heading, headingRef.current) * k;
      if (Math.abs(targetRef.current.x - currentView.x) < 0.05) currentView.x = targetRef.current.x;
      if (Math.abs(targetRef.current.z - currentView.z) < 0.05) currentView.z = targetRef.current.z;
      if (Math.abs(distanceRef.current - currentView.distance) < 0.1) {
        currentView.distance = distanceRef.current;
      }
      if (Math.abs(pitchRef.current - currentView.pitch) < 0.02) {
        currentView.pitch = pitchRef.current;
      }
      if (Math.abs(shortestAngleDelta(currentView.heading, headingRef.current)) < 0.05) {
        currentView.heading = headingRef.current;
      }
    };
    const clock = new THREE.Clock();

    /**
     * 锚点在画面中的高度比例（0=底边，1=顶边），规则明确为线性过渡：
     * 2D 俯视（pitch≈90°）时锚点落在画面正中（0.5），俯仰角降到最低时线性下移，
     * 最大下移量为屏高 1/6，即锚点最低停在距底边 1/3 处。
     */
    const ANCHOR_MAX_DOWN_FRACTION = 1 / 6;
    const anchorScreenFractionForPitch = (pitch: number): number => {
      const t = Math.max(0, Math.min(1, (maxPitch - pitch) / (maxPitch - minPitch)));
      return 0.5 - ANCHOR_MAX_DOWN_FRACTION * t;
    };
    const worldUp = new THREE.Vector3(0, 1, 0);
    const cameraForward = new THREE.Vector3();
    const cameraRight = new THREE.Vector3();
    const cameraSideUp = new THREE.Vector3();
    const cameraLookTarget = new THREE.Vector3();

    const updateCamera = () => {
      const distance = currentView.distance;
      const pitchRadians = (currentView.pitch * Math.PI) / 180;
      const headingRadians = (currentView.heading * Math.PI) / 180;
      camera.position.set(
        currentView.x + distance * Math.cos(pitchRadians) * Math.sin(headingRadians),
        distance * Math.sin(pitchRadians),
        currentView.z + distance * Math.cos(pitchRadians) * Math.cos(headingRadians),
      );
      // 俯视 2D 模式接近 90° 时默认上方向会退化：改用水平方向作为相机 up。
      if (currentView.pitch >= 89) {
        camera.up.set(-Math.sin(headingRadians), 0, -Math.cos(headingRadians));
      } else {
        camera.up.set(0, 1, 0);
      }
      if (flatMode) {
        camera.lookAt(currentView.x, 0, currentView.z);
      } else {
        // 3D 透视：把视线从锚点向上抬一点（抬升角随俯仰角动态变化），让「当前位置锚点」
        // 落在画面底部 1/4~1/5（近俯视时回到居中）处，把更多屏幕留给前方视野。
        cameraForward.set(currentView.x, 0, currentView.z).sub(camera.position).normalize();
        cameraRight.crossVectors(cameraForward, worldUp).normalize();
        cameraSideUp.crossVectors(cameraRight, cameraForward).normalize();
        const anchorFraction = anchorScreenFractionForPitch(currentView.pitch);
        const anchorTilt = Math.atan(
          (1 - 2 * anchorFraction) * Math.tan((cameraFov * Math.PI) / 360),
        );
        const focusDistance = camera.position.distanceTo(
          cameraLookTarget.set(currentView.x, 0, currentView.z),
        );
        cameraLookTarget
          .copy(cameraForward)
          .multiplyScalar(Math.cos(anchorTilt))
          .addScaledVector(cameraSideUp, Math.sin(anchorTilt))
          .multiplyScalar(Math.max(1, focusDistance))
          .add(camera.position);
        camera.lookAt(cameraLookTarget);
      }
      camera.updateMatrixWorld();
      // 天空穹顶跟随相机，只由视线方向决定颜色，不随地图位置平移。
      skyDome.position.copy(camera.position);
    };
    updateCamera();

    // 2D 视图里的白边蓝点：当前位置标记（当前账号玩家位置/默认位置），只画圆点、不带文字。
    const guideGroup = new THREE.Group();
    scene.add(guideGroup);
    const locationDot = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: getCurrentLocationDotTexture().texture,
        depthTest: false,
        transparent: true,
      }),
    );
    locationDot.renderOrder = 12;
    guideGroup.add(locationDot);
    const updateGuideMarker = () => {
      const location = currentLocationRef.current;
      const visible = Boolean(location);
      locationDot.visible = visible;
      if (!location) return;
      const depth = Math.max(60, viewDepth(location.x, 8, location.z));
      const dotWorld = worldHeightForPixels(depth, 20);
      locationDot.scale.set(dotWorld, dotWorld, 1);
      locationDot.position.set(location.x, 8, location.z);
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

    /** 相机空间深度：文字/图标按视深换算世界尺寸，屏幕上恒定像素大小。 */
    const viewDepth = (x: number, y: number, z: number): number => {
      const point = new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse);
      return Math.max(1, -point.z);
    };
    const worldHeightForPixels = (depth: number, pixels: number): number =>
      (pixels * 2 * Math.tan((cameraFov * Math.PI) / 360) * depth) / Math.max(1, height);
    const worldPerPixelAtDepth = (depth: number): number =>
      (2 * Math.tan((cameraFov * Math.PI) / 360) * depth) / Math.max(1, height);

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

    // ------------------------- 地面：瓦片 / 路网底色 -------------------------

    const getMapZoom = (): number => {
      const scale = height / (2 * currentView.distance * Math.tan((cameraFov * Math.PI) / 360));
      const raw = Math.round(Math.log2(Math.max(scale, 1e-6)));
      const range = tileZoomRangeRef.current;
      const minZoom = range?.minZoom ?? -8;
      const maxZoom = range?.maxZoom ?? 3;
      // 不能超过瓦片源支持的层级，否则近处瓦片会请求不到（表现为「加载不出来」）。
      return Math.max(minZoom, Math.min(maxZoom, raw));
    };

    let lastTileKey = '';
    let lastTileRefresh = 0;
    /** 俯仰角越小，视线越贴地，需要向地平线方向多铺几圈瓦片。 */
    const getHorizonFactor = (): number => {
      const pitchRadians = (pitchRef.current * Math.PI) / 180;
      return Math.min(3.6, Math.max(1, 1 / Math.max(0.26, Math.sin(pitchRadians))));
    };
    const refreshTiles = (force = false) => {
      const template = tileTemplateRef.current;
      if (!template) return;
      const now = performance.now();
      if (!force && now - lastTileRefresh < 220) return;
      const tileZoom = getMapZoom();
      const worldTileSize = tileSize / 2 ** tileZoom;
      const horizonFactor = getHorizonFactor();
      const radius = Math.min(
        8192,
        Math.max(worldTileSize * 2, currentView.distance * 1.2 * horizonFactor),
      );
      // 把瓦片中心向视线方向偏移，低俯仰时地平线一侧也能提前铺好。
      const cameraX = camera.position.x;
      const cameraZ = camera.position.z;
      const forwardX = targetRef.current.x - cameraX;
      const forwardZ = targetRef.current.z - cameraZ;
      const forwardLength = Math.hypot(forwardX, forwardZ) || 1;
      const horizonShift = currentView.distance * 0.35 * (horizonFactor - 1);
      const centerX = targetRef.current.x + (forwardX / forwardLength) * horizonShift;
      const centerZ = targetRef.current.z + (forwardZ / forwardLength) * horizonShift;
      const minX = Math.floor((centerX - radius) / worldTileSize);
      const maxX = Math.floor((centerX + radius) / worldTileSize);
      const minZ = Math.floor((centerZ - radius) / worldTileSize);
      const maxZ = Math.floor((centerZ + radius) / worldTileSize);
      // 网格以视野中心为中心裁剪：低俯仰需要铺很远时，裁掉的应该是两侧而不是近处。
      const centerTileX = Math.floor(centerX / worldTileSize);
      const centerTileZ = Math.floor(centerZ / worldTileSize);
      const countX = Math.min(maxTileCountPerAxis, Math.max(1, maxX - minX + 1));
      const countZ = Math.min(maxTileCountPerAxis, Math.max(1, maxZ - minZ + 1));
      const startX = centerTileX - Math.floor(countX / 2);
      const startZ = centerTileZ - Math.floor(countZ / 2);
      const key = `${tileZoom}:${startX}:${startZ}:${countX}:${countZ}:${template}`;
      if (!force && key === lastTileKey) return;
      lastTileKey = key;
      lastTileRefresh = now;

      disposeGroup(groundGroup);

      for (let tileX = startX; tileX < startX + countX; tileX += 1) {
        for (let tileZ = startZ; tileZ < startZ + countZ; tileZ += 1) {
          const url = buildTileUrl(template, tileZoom, tileX, tileZ);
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

          const cached = tileTextureCache.get(url);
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
              // 先把可能带透明通道的瓦片合成到地面底色上，再上传（见 bakeTileTexture），
              // 避免透明像素在 3D 地图里被当成黑色不透明像素、或半透明边缘发黑。
              const baked = bakeTileTexture(texture.image as CanvasImageSource);
              const tileTexture = baked ?? texture;
              if (baked) texture.dispose();
              tileTexture.colorSpace = THREE.SRGBColorSpace;
              tileTexture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
              tileTextureCache.set(url, tileTexture);
              if (mesh.parent) {
                material.map = tileTexture;
                material.needsUpdate = true;
                mesh.visible = true;
              }
            },
            undefined,
            () => {
              tileTextureCache.set(url, null);
            },
          );
        }
      }
    };

    // 路网/交通模式：纯色底 + 区域染色，与 2D 地图的道路模式观感对齐。
    const buildRoadGround = () => {
      disposeGroup(groundGroup);
      // 2D 平视模式：建筑体块拍平后也要画出轮廓色块（3D 模式下由体块负责）。
      const includeBuildings = flatMode;
      const buildingColor = new THREE.Color(isDarkTheme() ? '#394447' : '#cdd6d9');
      for (const shape of shapesRef.current) {
        const isBuilding = shape.height > 0.01;
        if (isBuilding && !includeBuildings) continue;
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
        const selected = shape.markerId === focusedMarkerIdRef.current;
        const material = new THREE.MeshBasicMaterial({
          color: isBuilding
            ? selected
              ? new THREE.Color(shape.selectionColor)
              : buildingColor
            : new THREE.Color(selected ? shape.selectionColor : shape.flatColor),
          transparent: true,
          opacity: isBuilding
            ? 1
            : selected
              ? Math.max(0.4, shape.flatOpacity + 0.18)
              : Math.max(0.12, shape.flatOpacity),
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.userData.markerId = shape.markerId;
        mesh.userData.baseColor = material.color.getHex();
        mesh.userData.baseOpacity = material.opacity;
        mesh.renderOrder = 1;
        groundGroup.add(mesh);
      }
    };

    // ------------------------- 线要素：道路 / 地铁线路 -------------------------

    // 折线加粗成带状面：每段用自己的法线偏移成矩形，拐角外侧用「棱台」（bevel 斜切）
    // 补一个平切三角形把缺口填满：既不会出现缺口，也不会像斜接那样在锐角处拉出长尖。
    const pushRibbon = (
      positions: number[],
      colors: number[],
      coordinates: Array<[number, number]>,
      ribbonWidth: number,
      color: THREE.Color,
      y: number,
      dashed = false,
      /** 虚线节拍（世界单位）：默认短线，轮渡/未开通线路用中长虚线。 */
      dashPattern?: { dash: number; gap: number },
    ) => {
      const halfWidth = Math.max(0.04, ribbonWidth / 2);
      const pushTriangle = (a: [number, number], b: [number, number], c: [number, number]) => {
        for (const point of [a, b, c]) {
          positions.push(point[0], y, point[1]);
          colors.push(color.r, color.g, color.b);
        }
      };
      const source = dashed
        ? buildDashedPolyline(coordinates, dashPattern?.dash ?? 7, dashPattern?.gap ?? 6)
        : [coordinates];
      for (const part of source) {
        // 去掉相邻重复点，避免零长线段产生 NaN 法线。
        const points: Array<[number, number]> = [];
        for (const point of part) {
          const last = points[points.length - 1];
          if (!last || Math.hypot(point[0] - last[0], point[1] - last[1]) >= 0.01) {
            points.push(point);
          }
        }
        if (points.length < 2) continue;
        // 每段的左法线。
        const normals: Array<[number, number]> = [];
        for (let index = 1; index < points.length; index += 1) {
          const from = points[index - 1]!;
          const to = points[index]!;
          const dx = to[0] - from[0];
          const dz = to[1] - from[1];
          const length = Math.hypot(dx, dz);
          normals.push([-dz / length, dx / length]);
        }
        // 每段独立成矩形带：端点都用本段法线，拐角两侧的带宽保持完整。
        for (let index = 1; index < points.length; index += 1) {
          const from = points[index - 1]!;
          const to = points[index]!;
          const normal = normals[index - 1]!;
          const offsetX = normal[0] * halfWidth;
          const offsetZ = normal[1] * halfWidth;
          const p1: [number, number] = [from[0] + offsetX, from[1] + offsetZ];
          const p2: [number, number] = [from[0] - offsetX, from[1] - offsetZ];
          const p3: [number, number] = [to[0] - offsetX, to[1] - offsetZ];
          const p4: [number, number] = [to[0] + offsetX, to[1] + offsetZ];
          pushTriangle(p1, p2, p3);
          pushTriangle(p1, p3, p4);
        }
        // 拐角棱台：相邻两段矩形在外侧留下的三角形缺口，用平切三角补齐（斜切拐角）。
        for (let index = 1; index < points.length - 1; index += 1) {
          const previous = points[index - 1]!;
          const vertex = points[index]!;
          const next = points[index + 1]!;
          const incomingX = vertex[0] - previous[0];
          const incomingZ = vertex[1] - previous[1];
          const outgoingX = next[0] - vertex[0];
          const outgoingZ = next[1] - vertex[1];
          // 二维叉积：>0 左转（缺口在右侧），<0 右转（缺口在左侧）。
          const cross = incomingX * outgoingZ - incomingZ * outgoingX;
          if (Math.abs(cross) < 1e-6) continue;
          const outerSign = cross > 0 ? -1 : 1;
          const incomingNormal = normals[index - 1]!;
          const outgoingNormal = normals[index]!;
          const outerA: [number, number] = [
            vertex[0] + outerSign * incomingNormal[0] * halfWidth,
            vertex[1] + outerSign * incomingNormal[1] * halfWidth,
          ];
          const outerB: [number, number] = [
            vertex[0] + outerSign * outgoingNormal[0] * halfWidth,
            vertex[1] + outerSign * outgoingNormal[1] * halfWidth,
          ];
          pushTriangle(vertex, outerA, outerB);
        }
      }
    };

    const buildLineMesh = (
      positions: number[],
      colors: number[],
      opacity: number,
      renderOrder: number,
      depthTest = true,
    ): THREE.Mesh | null => {
      if (positions.length === 0) return null;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      const material = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity,
        depthWrite: false,
        depthTest,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = renderOrder;
      return mesh;
    };

    const getLineStyle = (): { roadWidth: number; roadOpacity: number } => {
      const mode = browseModeRef.current;
      if (mode === 'traffic') return { roadWidth: 4, roadOpacity: 0.34 };
      if (mode === 'satellite') return { roadWidth: 4, roadOpacity: 0.28 };
      return { roadWidth: 6, roadOpacity: 0.82 };
    };

    /**
     * 线宽换算：按屏幕像素定义宽度，再换算成世界单位。
     * 这样地图缩小时线条不会跟着等比变细（地铁线/道路/路线在总览视角也能看清）。
     */
    const lineWidthForScreenPixels = (pixels: number): number =>
      pixels * worldPerPixelAtDepth(currentView.distance);

    const buildLines = () => {
      disposeGroup(lineGroup);
      const focusedId = focusedMarkerIdRef.current;
      const focusedTransitLine =
        (focusedId
          ? transitLineMarkersRef.current.find((marker) => marker.id === focusedId)
          : undefined) ?? null;
      const focusedRoad =
        (focusedId
          ? roadMarkersRef.current.find((marker) => marker.id === focusedId)
          : undefined) ?? null;
      const mode = browseModeRef.current;
      const lineStyle = getLineStyle();
      // 路网/卫星模式下即使关闭「线条与标签」，道路骨架线也要保留（标签仍然隐藏）。
      {
        const roadPositions: number[] = [];
        const roadColors: number[] = [];
        for (const marker of roadMarkersRef.current) {
          const coordinates = getRoadPathCoordinates(marker);
          if (!coordinates) continue;
          const label = marker.label;
          const isHighway =
            marker.spatial?.networkKind !== 'pedestrian' &&
            (label.includes('高速') ||
              label.includes('快速') ||
              isHighwayIconFileName(marker.iconFileName ?? ''));
          // 与 2D `projectRoadTraceMarkers` 一致：优先用标记自带色，其次高速/普通道路兜底色。
          const color = new THREE.Color(marker.accentColor ?? (isHighway ? '#c2552d' : '#65706d'));
          const screenPixels = isHighway
            ? Math.max(lineStyle.roadWidth + 2, 6.5)
            : Math.max(lineStyle.roadWidth, 4.5);
          const roadScreenPixels =
            mode === 'traffic' || mode === 'satellite' ? screenPixels * 0.8 : screenPixels;
          // 道路按真实世界宽度绘制：至少 10m（1 单位≈1 米）；地图缩小到远景时再退回
          // 按屏幕像素换算，保证总览视角下路网不会细到看不见（比纯世界宽度缩小得更慢）。
          const roadWorldWidth = Math.max(
            minRoadWorldWidth,
            roadScreenPixels * worldPerPixelAtDepth(currentView.distance),
          );
          pushRibbon(roadPositions, roadColors, coordinates, roadWorldWidth, color, 0.1);
        }
        const roads = buildLineMesh(roadPositions, roadColors, lineStyle.roadOpacity, 1);
        if (roads) lineGroup.add(roads);
      }

      const linearVisible =
        showLinearFeaturesRef.current || Boolean(focusedTransitLine) || Boolean(focusedRoad);
      if (!linearVisible) return;

      // 线路走向：常显方式（地铁/有轨/轮渡/地方铁路）用线路色绘制；公交/客运线路数量多，
      // 只在「交通」模式或聚焦单条线路时绘制，并降低线宽与不透明度，避免一次铺满全图。
      const operatingPositions: number[] = [];
      const operatingColors: number[] = [];
      const minorOperatingPositions: number[] = [];
      const minorOperatingColors: number[] = [];
      const plannedPositions: number[] = [];
      const plannedColors: number[] = [];
      const selectedPositions: number[] = [];
      const selectedColors: number[] = [];
      const selectedCasingPositions: number[] = [];
      const selectedCasingColors: number[] = [];
      const transitNormalPixels = mode === 'traffic' ? 7 : 5;
      const plannedColor = new THREE.Color(0x7a8380);
      // 未开通线路/区段：灰色中长虚线；轮渡运营线：长虚线（与道路/轨道区分）。
      const plannedDash = { dash: 26, gap: 14 };
      const ferryDash = { dash: 34, gap: 18 };
      const showAllTransitLines = mode === 'traffic';
      for (const marker of transitLineMarkersRef.current) {
        const isFocused = marker.id === focusedId;
        const isAlwaysVisible = isAlwaysVisibleTransitLine(marker);
        const lineMode = resolveTransitLineMode(marker);
        if (!isFocused) {
          if (!showLinearFeaturesRef.current) continue;
          // 公交线在交通模式下可批量显示；客运班线只跟随选中态，避免 17 条班线同时铺图。
          const showInTraffic = showAllTransitLines && lineMode === 'bus';
          if (!isAlwaysVisible && !showInTraffic) continue;
        }
        // 公交这类次要线路：交通模式下细一些、淡一些；聚焦时仍走选中高亮。
        const isMinorLine = !isFocused && !isAlwaysVisible;
        const isFerryLine = lineMode === 'ferry';
        const accent = marker.accentColor?.trim();
        const color = new THREE.Color(accent || getMapAccentColor());
        const segments = marker.transitLineSegments;
        const pushSegments = (
          coordinates: Array<[number, number]>,
          segmentColor: THREE.Color,
          dashed: boolean,
          normalPixels: number,
          dashPattern?: { dash: number; gap: number },
        ) => {
          if (coordinates.length < 2) return;
          // 轮渡等线路即使「运营段」也要画长虚线：用 dashPattern 而不只靠 dashed。
          const useDash = dashed || Boolean(dashPattern);
          if (isFocused) {
            // 选中线路：线宽提高到常规的 3~4 倍；总览视角下仍保证足够屏幕宽度。
            const wpp = Math.max(1e-6, worldPerPixelAtDepth(currentView.distance));
            const naturalPixels = (transitNormalPixels * 3.4) / wpp;
            const selectedPixels = Math.min(26, Math.max(8, naturalPixels));
            const selectedWorldWidth = selectedPixels * wpp;
            const casingColor = new THREE.Color(isDarkTheme() ? 0xf8fafc : 0xffffff);
            pushRibbon(
              selectedCasingPositions,
              selectedCasingColors,
              coordinates,
              selectedWorldWidth + 6,
              casingColor,
              0.2,
              useDash,
              dashPattern,
            );
            pushRibbon(
              selectedPositions,
              selectedColors,
              coordinates,
              selectedWorldWidth,
              segmentColor,
              0.22,
              useDash,
              dashPattern,
            );
            return;
          }
          const width = Math.max(normalPixels, normalPixels * 1.1);
          if (dashed) {
            pushRibbon(
              plannedPositions,
              plannedColors,
              coordinates,
              lineWidthForScreenPixels(width),
              plannedColor,
              0.16,
              true,
              plannedDash,
            );
          } else {
            pushRibbon(
              isMinorLine ? minorOperatingPositions : operatingPositions,
              isMinorLine ? minorOperatingColors : operatingColors,
              coordinates,
              lineWidthForScreenPixels(width),
              segmentColor,
              0.16,
              useDash,
              dashPattern,
            );
          }
        };
        const normalPixels = isMinorLine ? 3.5 : transitNormalPixels;
        if (segments && segments.length > 0) {
          for (const segment of segments) {
            const isPlanned = segment.operationStatus === 'planned';
            pushSegments(
              segment.coordinates,
              color,
              isPlanned,
              normalPixels,
              isFerryLine && !isPlanned ? ferryDash : undefined,
            );
          }
        } else if (
          marker.geometry.type === 'MultiPoint' &&
          marker.geometry.coordinates.length >= 2
        ) {
          pushSegments(
            marker.geometry.coordinates,
            color,
            false,
            normalPixels,
            isFerryLine ? ferryDash : undefined,
          );
        }
      }
      const operating = buildLineMesh(
        operatingPositions,
        operatingColors,
        mode === 'traffic' ? 0.92 : 0.8,
        2,
      );
      if (operating) lineGroup.add(operating);
      const minorOperating = buildLineMesh(minorOperatingPositions, minorOperatingColors, 0.46, 2);
      if (minorOperating) lineGroup.add(minorOperating);
      const planned = buildLineMesh(plannedPositions, plannedColors, 0.72, 2);
      if (planned) lineGroup.add(planned);

      // 选中道路：加粗并用强调色覆盖（与 2D 选中道路描边同色）。
      if (focusedRoad) {
        const coordinates = getRoadPathCoordinates(focusedRoad);
        if (coordinates && coordinates.length >= 2) {
          const accent = new THREE.Color(readThemeColor('--yct-color-accent', '#168F78'));
          const casing = new THREE.Color(isDarkTheme() ? 0xf8fafc : 0xffffff);
          const positions: number[] = [];
          const colors: number[] = [];
          const casingPositions: number[] = [];
          const casingColors: number[] = [];
          const width = lineWidthForScreenPixels(Math.max(10, (getLineStyle().roadWidth + 2) * 3));
          pushRibbon(casingPositions, casingColors, coordinates, width + 7, casing, 0.21);
          pushRibbon(positions, colors, coordinates, width, accent, 0.23);
          const casingMesh = buildLineMesh(casingPositions, casingColors, 0.9, 3);
          if (casingMesh) lineGroup.add(casingMesh);
          const mesh = buildLineMesh(positions, colors, 1, 4);
          if (mesh) lineGroup.add(mesh);
          // 被体块遮挡时用穿透的淡显层托底，避免高亮线被直接裁掉。
          const ghost = buildLineMesh(positions, colors, 0.32, 6, false);
          if (ghost) lineGroup.add(ghost);
        }
      }

      const selectedCasing = buildLineMesh(selectedCasingPositions, selectedCasingColors, 0.9, 3);
      if (selectedCasing) lineGroup.add(selectedCasing);
      const selected = buildLineMesh(selectedPositions, selectedColors, 1, 4);
      if (selected) lineGroup.add(selected);
      const selectedGhost = buildLineMesh(selectedPositions, selectedColors, 0.32, 6, false);
      if (selectedGhost) lineGroup.add(selectedGhost);
    };

    // ------------------------- 楼体 -------------------------

    const buildVolumes = () => {
      disposeGroup(volumeGroup);
      const roadMode = browseModeRef.current !== 'satellite';
      for (const shape of shapesRef.current) {
        // 路网模式的地面区域由 buildRoadGround 负责，避免与平面体块重叠。
        if (roadMode && shape.height <= 0.01) continue;
        const mesh = buildVolumeMesh(shape);
        if (!mesh) continue;
        mesh.userData.baseScaleY = mesh.scale.y;
        mesh.scale.y = mesh.scale.y * volumeProgress;
        mesh.visible = volumeProgress > 0.01;
        volumeGroup.add(mesh);
      }
    };

    /** 逐帧应用体块生长/收缩进度。 */
    const applyVolumeProgress = () => {
      for (const child of volumeGroup.children) {
        const mesh = child as THREE.Mesh;
        const base = Number(mesh.userData.baseScaleY ?? 1);
        mesh.scale.y = base * volumeProgress;
        mesh.visible = volumeProgress > 0.01;
      }
      volumeGroup.visible = !farOutMode && volumeProgress > 0.01;
    };

    /** 远视图切换：隐藏/恢复体块与院落色块，并让标签按高度 0 重新加载。 */
    const applyFarOutMode = (next: boolean) => {
      if (next === farOutMode) return;
      farOutMode = next;
      volumeGroup.visible = !farOutMode && volumeProgress > 0.01;
      groundGroup.visible = !(farOutMode && browseModeRef.current !== 'satellite');
      refreshLabels(true);
    };

    /** 3D ↔ 2D 平视切换：2D 模式俯仰 90°、朝向 0，体块做生长/收缩动画。 */
    const applyFlatView = (flat: boolean) => {
      flatMode = flat;
      enter3DRequested = false;
      exit3DTravel = 0;
      exit3DRequested = false;
      if (flat) {
        // 进入 2D 平视：强制压平成俯视并回正朝向。
        pitchRef.current = flatCameraPitch;
        headingRef.current = 0;
      } else {
        // 进入 3D 只让体块长起来，不切换到某个「特定视角」：
        // 保留当前俯仰/朝向（手势与快捷键进入时就是用户刚调到的角度，按钮进入时仍是
        // 2D 俯视），只需把接近 90° 的平视角度收进 3D 的俯仰上限内。
        pitchRef.current = Math.max(minPitch, Math.min(maxPitch, pitchRef.current));
      }
      // 2D/3D 切换后旧的构图补偿不再适用，把当前视角作为新的用户基准。
      resetFramingAssist();
      if (!flat) {
        // 从拍平进入 3D：先构建体块（从 0 进度开始生长），地面暂时保留拍平轮廓。
        buildVolumes();
      }
      buildLines();
      refreshLabels(true);
    };

    // ------------------------- 构图联动：顶部空档约束 -------------------------
    /**
     * 「顶部空档」= 画面内容（地平线/体块顶面）最上缘到安全区顶边的屏幕距离。
     * 俯仰角越低、缩得越远，空档越大：
     * - 缩小 / 抬高俯仰用更小的阈值 `FRAMING_GAP_SHRINK`：空档一出现就抬镜头；
     * - 放大 / 压低俯仰用 `FRAMING_GAP_ENLARGE`：空档更大时才拉近，避免近距离频繁联动。
     * 反向操作会按比例回退自动补偿，形成带死区的对称联动。
     */
    const FRAMING_GAP_SHRINK = 0.06;
    const FRAMING_GAP_ENLARGE = 0.12;
    /** 空档超过阈值后再增加这么多屏高，补偿权重到 1。 */
    const FRAMING_GAP_SPAN = 0.28;
    /** 每 1 个对数缩放单位折合的俯仰角补偿（度）。 */
    const FRAMING_PITCH_PER_LOG = 42;
    const FRAMING_MAX_PITCH_ASSIST = 28;
    const FRAMING_MAX_ZOOM_ASSIST = Math.log(2);
    const framingProbeCamera = new THREE.PerspectiveCamera(cameraFov, 1, 5, 120000);
    const framingForward = new THREE.Vector3();
    const framingRight = new THREE.Vector3();
    const framingSideUp = new THREE.Vector3();
    const framingLookTarget = new THREE.Vector3();
    const framingProbePoint = new THREE.Vector3();
    let framingProbeSource: readonly Map3DShape[] | null = null;
    let framingProbes: Array<[number, number, number]> = [];

    /** 体块顶面采样点：每个体块取包围盒 4 个角，最多 160 个体块，够判断内容上缘。 */
    const ensureFramingProbes = () => {
      if (framingProbeSource === shapesRef.current) return;
      framingProbeSource = shapesRef.current;
      framingProbes = [];
      const volumetric = shapesRef.current.filter((shape) => shape.height > 0.5);
      if (volumetric.length === 0) return;
      const stride = Math.max(1, Math.ceil(volumetric.length / 160));
      for (let index = 0; index < volumetric.length; index += stride) {
        const shape = volumetric[index]!;
        const outer = shape.rings[0];
        if (!outer || outer.length < 3) continue;
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (const [x, z] of outer) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
        const topY = Math.max(4, shape.height * volumeHeightScale + 4);
        framingProbes.push(
          [minX, topY, minZ],
          [maxX, topY, minZ],
          [minX, topY, maxZ],
          [maxX, topY, maxZ],
        );
      }
    };

    /** 地平线在屏幕上的 Y（像素，向下为正）；高于画面顶部时为负。 */
    const horizonScreenYForPitch = (pitch: number): number => {
      const tanHalfFov = Math.tan((cameraFov * Math.PI) / 360);
      const anchorFraction = anchorScreenFractionForPitch(pitch);
      const anchorTilt = Math.atan((1 - 2 * anchorFraction) * tanHalfFov);
      const fraction = 0.5 + (0.5 * Math.tan((pitch * Math.PI) / 180 - anchorTilt)) / tanHalfFov;
      return (1 - fraction) * height;
    };

    /** 当前视角下顶部空档占画面高度的比例（负值表示内容已铺到顶部之外）。 */
    const computeFramingGap = (pitch: number, distance: number): number => {
      const safeTop = Math.max(2, safeInsetRef.current?.top ?? 0);
      let topY = Infinity;
      ensureFramingProbes();
      if (framingProbes.length > 0 && volumeGroup.visible && !flatMode) {
        const pitchRadians = (pitch * Math.PI) / 180;
        const headingRadians = (headingRef.current * Math.PI) / 180;
        framingProbeCamera.aspect = width / Math.max(1, height);
        framingProbeCamera.updateProjectionMatrix();
        framingProbeCamera.position.set(
          targetRef.current.x + distance * Math.cos(pitchRadians) * Math.sin(headingRadians),
          distance * Math.sin(pitchRadians),
          targetRef.current.z + distance * Math.cos(pitchRadians) * Math.cos(headingRadians),
        );
        framingProbeCamera.up.set(0, 1, 0);
        framingForward
          .set(
            -Math.cos(pitchRadians) * Math.sin(headingRadians),
            -Math.sin(pitchRadians),
            -Math.cos(pitchRadians) * Math.cos(headingRadians),
          )
          .normalize();
        framingRight.crossVectors(framingForward, worldUp).normalize();
        framingSideUp.crossVectors(framingRight, framingForward).normalize();
        const anchorFraction = anchorScreenFractionForPitch(pitch);
        const anchorTilt = Math.atan(
          (1 - 2 * anchorFraction) * Math.tan((cameraFov * Math.PI) / 360),
        );
        framingLookTarget
          .copy(framingForward)
          .multiplyScalar(Math.cos(anchorTilt))
          .addScaledVector(framingSideUp, Math.sin(anchorTilt))
          .multiplyScalar(Math.max(1, distance))
          .add(framingProbeCamera.position);
        framingProbeCamera.lookAt(framingLookTarget);
        framingProbeCamera.updateMatrixWorld();
        for (const [x, y, z] of framingProbes) {
          framingProbePoint.set(x, y, z).project(framingProbeCamera);
          if (framingProbePoint.z < -1 || framingProbePoint.z > 1) continue;
          if (framingProbePoint.x < -1 || framingProbePoint.x > 1) continue;
          topY = Math.min(topY, (-framingProbePoint.y * 0.5 + 0.5) * height);
        }
      }
      // 没有可见体块时（远视图/平视）用地平线代表内容上缘。
      if (!Number.isFinite(topY)) topY = horizonScreenYForPitch(pitch);
      return (topY - safeTop) / Math.max(1, height);
    };

    const framingOverflowForGap = (gap: number, threshold: number): number =>
      Math.max(0, Math.min(1, (gap - threshold) / FRAMING_GAP_SPAN));

    /**
     * 统一的缩放入口（zoomLog > 0 表示拉远/缩小，< 0 表示拉近/放大）。
     * 顶部空档过大时，继续拉远的行程会有一部分转成抬高俯仰角；
     * 拉近时优先回退此前自动抬高的俯仰角。
     */
    const applyZoomLog = (zoomLog: number) => {
      if (!Number.isFinite(zoomLog) || Math.abs(zoomLog) < 1e-6) return;
      if (flatMode) {
        baseDistanceRef.current = Math.max(
          60,
          Math.min(30000, baseDistanceRef.current * Math.exp(zoomLog)),
        );
        // 平视 2D 由页面覆盖层负责缩放，俯仰保持 89.5°，不要走 3D 的有效视角钳制。
        distanceRef.current = baseDistanceRef.current;
        return;
      }
      if (zoomLog > 0) {
        let remaining = zoomLog;
        // 手动拉远先回退「压低视角自动拉近」的补偿。
        if (framingZoomAssist > 0.001) {
          const release = Math.min(framingZoomAssist, remaining);
          framingZoomAssist -= release;
          remaining -= release;
          applyEffectiveCamera();
        }
        if (remaining > 1e-4) {
          const gap = computeFramingGap(pitchRef.current, distanceRef.current);
          // 空档越大，越多缩放行程被换成抬高俯仰：接近满溢时几乎只抬镜头不拉远。
          const pitchGain =
            remaining * framingOverflowForGap(gap, FRAMING_GAP_SHRINK) * FRAMING_PITCH_PER_LOG;
          if (pitchGain > 1e-3) {
            const budget = Math.max(
              0,
              Math.min(maxPitch - pitchRef.current, FRAMING_MAX_PITCH_ASSIST - framingPitchAssist),
            );
            const applied = Math.min(pitchGain, budget);
            if (applied > 0) {
              framingPitchAssist += applied;
              remaining -= applied / FRAMING_PITCH_PER_LOG;
              applyEffectiveCamera();
            }
          }
        }
        baseDistanceRef.current = Math.max(
          60,
          Math.min(30000, baseDistanceRef.current * Math.exp(remaining)),
        );
        applyEffectiveCamera();
        return;
      }
      let remaining = zoomLog;
      // 拉近时按比例回退系统自动抬高的俯仰角，让镜头随放大逐步回到用户原来的平视角度。
      if (framingPitchAssist > 0.001) {
        const gap = computeFramingGap(pitchRef.current, distanceRef.current);
        // 死区（空档 < LOW）内回退更快，否则只做温和回退，避免来回拉扯。
        const releaseRate = gap < FRAMING_GAP_ENLARGE ? 0.75 : 0.35;
        const release = Math.min(
          framingPitchAssist,
          -remaining * FRAMING_PITCH_PER_LOG * releaseRate,
        );
        framingPitchAssist -= release;
        remaining += release / FRAMING_PITCH_PER_LOG;
        applyEffectiveCamera();
      }
      baseDistanceRef.current = Math.max(
        60,
        Math.min(30000, baseDistanceRef.current * Math.exp(remaining)),
      );
      applyEffectiveCamera();
    };

    /**
     * 统一的俯仰入口（delta < 0 表示压低视角/更接近平视）。
     * 顶部空档过大时，继续压低的行程会有一部分转成拉近（放大）。
     */
    const applyPitchInput = (delta: number) => {
      if (!Number.isFinite(delta) || Math.abs(delta) < 1e-6) return;
      if (flatMode) {
        applyPitchDelta(delta);
        return;
      }
      if (delta < 0) {
        let remaining = delta;
        // 先消耗系统自动抬高的角度，用户仍能按自己的节奏压回平视。
        if (framingPitchAssist > 0.001) {
          const consume = Math.min(framingPitchAssist, -remaining);
          framingPitchAssist -= consume;
          remaining += consume;
          applyEffectiveCamera();
        }
        if (remaining < -1e-4) {
          const gap = computeFramingGap(pitchRef.current, distanceRef.current);
          const overflow = framingOverflowForGap(gap, FRAMING_GAP_ENLARGE);
          if (overflow > 0 && framingZoomAssist < FRAMING_MAX_ZOOM_ASSIST - 1e-4) {
            const zoomAdd = Math.min(
              (-remaining * 0.9 * overflow) / FRAMING_PITCH_PER_LOG,
              FRAMING_MAX_ZOOM_ASSIST - framingZoomAssist,
            );
            if (zoomAdd > 1e-4) {
              framingZoomAssist += zoomAdd;
              remaining += zoomAdd * FRAMING_PITCH_PER_LOG;
              applyEffectiveCamera();
            }
          }
          if (remaining < -1e-4) applyPitchDelta(remaining);
        }
        return;
      }
      // 抬高视角：按比例回退「压低视角自动拉近」的补偿。
      applyPitchDelta(delta);
      if (framingZoomAssist > 0.001) {
        const gap = computeFramingGap(pitchRef.current, distanceRef.current);
        const releaseRate = gap < FRAMING_GAP_SHRINK ? 0.75 : 0.35;
        const release = Math.min(framingZoomAssist, (delta / FRAMING_PITCH_PER_LOG) * releaseRate);
        framingZoomAssist -= release;
        applyEffectiveCamera();
      }
    };

    /** 统一的俯仰角变化入口：平视时降低俯仰可进入 3D；3D 已到最大俯仰继续增大则切回 2D。 */
    const applyPitchDelta = (delta: number) => {
      const before = pitchRef.current;
      if (flatMode) {
        pitchRef.current = Math.max(
          flatCameraPitch - 30,
          Math.min(flatCameraPitch, before + delta),
        );
        requestEnter3D();
        return;
      }
      basePitchRef.current = Math.max(minPitch, Math.min(maxPitch, basePitchRef.current + delta));
      applyEffectiveCamera();
      if (delta > 0) {
        if (before >= maxPitch - 0.01) {
          exit3DTravel += delta;
          if (exit3DTravel >= 6 && !exit3DRequested) {
            exit3DRequested = true;
            window.dispatchEvent(new CustomEvent('yct:map3d-exit-3d'));
          }
        } else {
          exit3DTravel = Math.max(0, exit3DTravel - delta);
        }
      } else {
        exit3DTravel = 0;
      }
    };

    // ------------------------- 路线规划覆盖层 -------------------------

    const routeSegmentWidths: Record<'walk' | 'taxi' | 'transit' | 'transfer', number> = {
      // 高亮线路按用户要求加粗到常规线宽的 3~4 倍。
      transit: 26,
      walk: 13,
      taxi: 15,
      transfer: 13,
    };
    /** 高亮线路的最小屏幕宽度：路网很长时按世界单位换算会变得太细。 */
    const routeMinScreenWidths: Record<'walk' | 'taxi' | 'transit' | 'transfer', number> = {
      transit: 14,
      walk: 8,
      taxi: 9,
      transfer: 8,
    };
    /** 高亮线路的白色描边衬底宽度（比主线略宽即可，避免盖住线路本色）。 */
    const routeCasingExtra = 5;

    const buildRoute = () => {
      disposeGroup(routeGroup);
      const plan = routePlanRef.current;
      if (!plan) return;
      const casingPositions: number[] = [];
      const casingColors: number[] = [];
      const positions: number[] = [];
      const colors: number[] = [];
      for (const segment of plan.segments) {
        if (segment.coordinates.length < 2) continue;
        const color = new THREE.Color(segment.color || plan.color || getMapAccentColor());
        const kind = segment.kind ?? 'walk';
        // 世界宽度与最小屏幕宽度取较大值：总览视角下高亮线路依然醒目。
        const width = Math.max(
          routeSegmentWidths[kind] ?? 11,
          (routeMinScreenWidths[kind] ?? 8) * worldPerPixelAtDepth(distanceRef.current),
        );
        // 打车路径用实线；步行/换乘段保留虚线，公交/轨道段用实线。
        const dashed = kind === 'walk' || kind === 'transfer';
        // 白色描边衬底：让高亮线路在深色底图/瓦片上都能看清。
        const casingColor = new THREE.Color(isDarkTheme() ? 0xf8fafc : 0xffffff);
        pushRibbon(
          casingPositions,
          casingColors,
          segment.coordinates,
          width + routeCasingExtra,
          casingColor,
          0.18,
          dashed,
        );
        pushRibbon(positions, colors, segment.coordinates, width, color, 0.2, dashed);
      }
      const casing = buildLineMesh(casingPositions, casingColors, 0.72, 4);
      if (casing) routeGroup.add(casing);
      const mesh = buildLineMesh(positions, colors, 0.98, 5);
      if (mesh) routeGroup.add(mesh);
      // 路线被体块遮挡时同样淡显托底，不直接裁剪。
      const ghost = buildLineMesh(positions, colors, 0.3, 6, false);
      if (ghost) routeGroup.add(ghost);
    };

    // ------------------------- 标签 / 标记精灵 -------------------------

    const labelSprites = new Map<string, LabelSpriteSet>();
    const disposeLabelSet = (set: LabelSpriteSet) => {
      for (const sprite of [
        set.iconMain,
        set.iconGhost,
        set.iconHoverFrame,
        set.textMain,
        set.textGhost,
      ]) {
        if (!sprite) continue;
        labelGroup.remove(sprite);
        const material = sprite.material as THREE.SpriteMaterial;
        if (material.map) {
          // 纹理归缓存所有，这里只释放材质。
        }
        material.dispose();
      }
    };

    const getIconPart = (entry: Map3DLabelEntry): THREE.Texture | null => {
      const icon = entry.icon;
      if (!icon) return null;
      if (icon.kind === 'badge' && icon.symbol) {
        return getBadgeTexture(icon.symbol).texture;
      }
      if (icon.kind === 'image' && icon.url) {
        const cached = requestIconTexture(icon.url);
        return cached ? cached.texture : null;
      }
      if (icon.kind === 'symbol' && icon.name) {
        const asset = getSymbolTexture(icon.name, icon.color ?? getMapAccentColor());
        return asset ? asset.texture : null;
      }
      if (icon.kind === 'avatar' && icon.url) {
        const asset = getAvatarTexture(
          icon.url,
          icon.presence ?? 'online',
          Boolean(icon.isCurrentAccount),
        );
        return asset ? asset.texture : null;
      }
      if (icon.kind === 'planned') {
        return getPlannedStationTexture().texture;
      }
      if ((icon.kind === 'pin' || icon.kind === 'flag') && icon.color) {
        return getRouteSymbolTexture(icon.kind, icon.color)?.texture ?? null;
      }
      return null;
    };

    const getIconAsset = (entry: Map3DLabelEntry): CanvasTextureAsset | null => {
      const icon = entry.icon;
      if (!icon) return null;
      if (icon.kind === 'badge' && icon.symbol) return getBadgeTexture(icon.symbol);
      if (icon.kind === 'symbol' && icon.name) {
        return getSymbolTexture(icon.name, icon.color ?? getMapAccentColor());
      }
      if (icon.kind === 'avatar' && icon.url) {
        return getAvatarTexture(
          icon.url,
          icon.presence ?? 'online',
          Boolean(icon.isCurrentAccount),
        );
      }
      if (icon.kind === 'planned') return getPlannedStationTexture();
      if ((icon.kind === 'pin' || icon.kind === 'flag') && icon.color) {
        return getRouteSymbolTexture(icon.kind, icon.color);
      }
      return null;
    };

    const getTextAsset = (entry: Map3DLabelEntry, hovered: boolean): CanvasTextureAsset | null => {
      if (!entry.text) return null;
      return getLabelTexture(entry.text, entry.textColor, entry.letterSpacing, hovered);
    };

    const labelSignature = (entry: Map3DLabelEntry): string =>
      [
        entry.text ?? '',
        entry.icon?.kind ?? '',
        entry.icon?.symbol?.ref ?? entry.icon?.name ?? entry.icon?.url ?? '',
      ].join('|');

    /** 标签重算不再按时间限制：视角一变就允许在下一帧重算，视角静止时不重复重建。 */

    const syncLabelSprites = (entries: Map3DLabelEntry[]) => {
      if (labelTextureCacheInvalidatedFlag) {
        for (const set of labelSprites.values()) disposeLabelSet(set);
        labelSprites.clear();
        labelTextureCacheInvalidatedFlag = false;
      }
      const keep = new Set(entries.map((entry) => entry.id));
      for (const [id, set] of labelSprites) {
        if (keep.has(id)) continue;
        // 先淡出再销毁：移除的标签不要瞬间消失。
        set.retired = true;
        set.targetVisible = false;
      }
      for (const entry of entries) {
        let set = labelSprites.get(entry.id);
        if (!set) {
          const displayIcon = new THREE.Vector3(entry.world[0], entry.world[1], entry.world[2]);
          const displayText = displayIcon.clone();
          set = {
            entry,
            iconMain: null,
            iconGhost: null,
            iconHoverFrame: null,
            hoverFramePad: 0,
            iconCentered: entry.icon?.kind !== 'pin' && entry.icon?.kind !== 'flag',
            textMain: null,
            textGhost: null,
            iconVersion: -1,
            textVersion: -1,
            textHovered: false,
            alpha: 0,
            targetVisible: true,
            iconVisible: false,
            textVisible: false,
            retired: false,
            signature: labelSignature(entry),
            displayIcon,
            displayText,
            desiredIcon: [...entry.world],
            desiredText: [...entry.world],
          };
          if (entry.icon) {
            const iconTexture = getIconPart(entry);
            // POI 图标以中心对齐锚点（标签/图标整体上下居中于 POI 位置）；
            // 路线 pin / flag 仍用底部锚点，尖端指向位置点。
            const iconCentered = set.iconCentered;
            const iconGhost = createSprite(iconTexture, 8, {
              depthTest: false,
              opacity: entry.dimmed ? 0.14 : 0.32,
              centerX: 0.5,
              centerY: iconCentered ? 0.5 : 0,
            });
            iconGhost.userData.markerId = entry.markerId;
            iconGhost.userData.kind = 'icon';
            labelGroup.add(iconGhost);
            set.iconGhost = iconGhost;
            const iconSprite = createSprite(iconTexture, 12, {
              depthTest: true,
              centerX: 0.5,
              centerY: iconCentered ? 0.5 : 0,
            });
            iconSprite.userData.markerId = entry.markerId;
            iconSprite.userData.kind = 'icon';
            labelGroup.add(iconSprite);
            set.iconMain = iconSprite;
            // 悬停框：位于图标之后，默认隐藏，悬停时按图标尺寸居中铺开。
            const hoverFrame = createSprite(getIconHoverFrameTexture().texture, 13, {
              depthTest: false,
              opacity: 0.96,
              centerX: 0.5,
              centerY: 0.5,
            });
            hoverFrame.userData.markerId = entry.markerId;
            hoverFrame.userData.kind = 'icon-frame';
            hoverFrame.visible = false;
            labelGroup.add(hoverFrame);
            set.iconHoverFrame = hoverFrame;
          }
          if (entry.text) {
            // 文字与 2D 一致：被体块遮挡时用半透明幽灵层保持可读。
            const ghost = createSprite(null, 9, {
              depthTest: false,
              opacity: 0.34,
              centerX: 0,
              centerY: 0.5,
            });
            ghost.userData.markerId = entry.markerId;
            ghost.userData.kind = 'text';
            labelGroup.add(ghost);
            const main = createSprite(null, 10, {
              depthTest: true,
              centerX: 0,
              centerY: 0.5,
            });
            main.userData.markerId = entry.markerId;
            main.userData.kind = 'text';
            labelGroup.add(main);
            set.textGhost = ghost;
            set.textMain = main;
          }
          labelSprites.set(entry.id, set);
        }
        // 标签形态变化（纯文字 ↔ 图标、徽标切换等）时从透明重新淡入。
        const nextSignature = labelSignature(entry);
        if (set.signature !== nextSignature) {
          set.signature = nextSignature;
          set.alpha = 0;
        }
        set.retired = false;
        set.targetVisible = true;
        set.entry = entry;
        set.iconCentered = entry.icon?.kind !== 'pin' && entry.icon?.kind !== 'flag';
        for (const sprite of [set.iconMain, set.iconGhost]) {
          if (sprite) sprite.center.set(0.5, set.iconCentered ? 0.5 : 0);
        }

        if (set.iconMain) {
          const texture = getIconPart(entry);
          for (const sprite of [set.iconMain, set.iconGhost]) {
            if (!sprite) continue;
            const material = sprite.material as THREE.SpriteMaterial;
            if (material.map !== texture) {
              material.map = texture;
              material.needsUpdate = true;
            }
            if (!texture) sprite.visible = false;
          }
        }
        if (set.textMain && set.textGhost) {
          const asset = getTextAsset(entry, set.textHovered);
          if (!asset) {
            set.textMain.visible = false;
            set.textGhost.visible = false;
            continue;
          }
          const assetKey = set.textVersion;
          const nextKey = asset.texture.id;
          if (assetKey !== nextKey) {
            for (const sprite of [set.textMain, set.textGhost]) {
              const material = sprite.material as THREE.SpriteMaterial;
              material.map = asset.texture;
              material.needsUpdate = true;
            }
            set.textVersion = nextKey;
          }
          set.textMain.userData.aspect = asset.aspect;
          set.textMain.userData.screenHeight = asset.screenHeight;
          set.textGhost.userData.aspect = asset.aspect;
          set.textGhost.userData.screenHeight = asset.screenHeight;
        }
      }
    };

    /** 悬停某个 POI 时，其所有文字标签切换到 2D 一致的 16% 底色态。 */
    let hoveredMarkerId: string | null = null;
    const setLabelsHovered = (markerId: string | null) => {
      for (const set of labelSprites.values()) {
        const shouldHover = markerId !== null && set.entry.markerId === markerId;
        if (set.textHovered === shouldHover) continue;
        set.textHovered = shouldHover;
        const asset = getTextAsset(set.entry, shouldHover);
        if (!asset) continue;
        for (const sprite of [set.textMain, set.textGhost]) {
          if (!sprite) continue;
          const material = sprite.material as THREE.SpriteMaterial;
          material.map = asset.texture;
          material.needsUpdate = true;
        }
        set.textVersion = asset.texture.id;
        if (set.textMain) {
          set.textMain.userData.aspect = asset.aspect;
          set.textMain.userData.screenHeight = asset.screenHeight;
        }
        if (set.textGhost) {
          set.textGhost.userData.aspect = asset.aspect;
          set.textGhost.userData.screenHeight = asset.screenHeight;
        }
      }
    };

    // ------------------------- 标签数据构建 -------------------------

    const isAreaLabelTextFits = (
      shapeRings: Array<Array<[number, number]>>,
      worldY: number,
      textWidthPx: number,
      textHeightPx: number,
      centerX: number,
      centerZ: number,
    ): boolean => {
      const outer = shapeRings[0];
      if (!outer || outer.length < 3) return false;
      const projected: Array<{ x: number; y: number }> = [];
      for (const [x, z] of outer) {
        const point = new THREE.Vector3(x, worldY, z).project(camera);
        if (point.z < -1 || point.z > 1) return false;
        projected.push({ x: (point.x * 0.5 + 0.5) * width, y: (-point.y * 0.5 + 0.5) * height });
      }
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const point of projected) {
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minY = Math.min(minY, point.y);
        maxY = Math.max(maxY, point.y);
      }
      if (maxX - minX < textWidthPx * 1.06 || maxY - minY < textHeightPx * 2.4) return false;
      const centerPoint = new THREE.Vector3(centerX, worldY, centerZ).project(camera);
      const screenCenter = {
        x: (centerPoint.x * 0.5 + 0.5) * width,
        y: (-centerPoint.y * 0.5 + 0.5) * height,
      };
      return pointInScreenRing(screenCenter, projected);
    };

    interface LabelEmphasisContext {
      plan: Map3DRoutePlanOverlay | null;
      /** 路线规划必须保留文字标签的 POI。 */
      forcedIds: ReadonlySet<string>;
      /** 当前聚焦的线路（聚焦线路时进入「线路高亮」模式）。 */
      focusedTransitLine: MapMarker | null;
      /** 聚焦线路沿途车站：强制保留文字标签。 */
      lineStationIds: ReadonlySet<string>;
      /** 当前聚焦的道路 POI（道路高亮模式）。 */
      focusedRoad: MapMarker | null;
      /** 是否处于「线状要素聚焦」状态：无关 POI 隐藏文字并淡化图标。 */
      linearFocus: boolean;
      /** 路线经过的出入口/经停站：保留图标（不淡化、不被挤掉）。 */
      routeAdjacentIds: ReadonlySet<string>;
    }

    const stationCategoryIds = new Set([
      'metro-station',
      'tram-station',
      'railway-station',
      'coach-station',
      'ferry-port',
      'airport',
      // 公交站也是线路停站：聚焦公交线路时要沿线路保留站名。
      'bus-stop',
    ]);

    const emphasisState: { current: LabelEmphasisContext | null } = { current: null };
    const getEmphasisContext = (): LabelEmphasisContext => {
      const plan = routePlanRef.current;
      const focusedId = focusedMarkerIdRef.current;
      const focusedTransitLine =
        (focusedId
          ? transitLineMarkersRef.current.find((marker) => marker.id === focusedId)
          : undefined) ?? null;
      const focusedRoad =
        (focusedId
          ? roadMarkersRef.current.find((marker) => marker.id === focusedId)
          : undefined) ?? null;
      const lineStationIds = new Set<string>();
      if (focusedTransitLine) {
        const coordinates =
          focusedTransitLine.transitLineSegments?.flatMap((segment) => segment.coordinates) ??
          (focusedTransitLine.geometry.type === 'MultiPoint'
            ? focusedTransitLine.geometry.coordinates
            : []);
        if (coordinates.length >= 2) {
          // 沿途车站以线路详情的停站列表为准（名称 + 明确绑定标记 + 交通方式兼容），
          // 避免只按几何距离把别的线路同名站/邻近站也点亮；没有站点清单时退回距离判断。
          const lineInfo = focusedTransitLineInfoRef.current;
          const lineMode = lineInfo?.mode ?? resolveTransitLineMode(focusedTransitLine);
          const stationTolerance = lineMode === 'bus' || lineMode === 'coach' ? 30 : 24;
          const stationNameKeys = new Set(
            (lineInfo?.stationNames ?? []).flatMap(getTransitStationNameMatchKeys),
          );
          const boundStationMarkerIds = new Set(lineInfo?.stationMarkerIds ?? []);
          for (const marker of markerRef.current) {
            if (marker.transitOperationStatus === 'closed') continue;
            if (!stationCategoryIds.has(marker.categoryId ?? '')) continue;
            const [x, z] = getMap3DMarkerCenter(marker);
            const projection = projectPointOntoMapRoad([x, z], coordinates);
            const nearLine = Boolean(projection && projection.distance <= stationTolerance);
            // 区域几何站点（例如 1 号线冰岭西路的 Polygon 站台面）也用代表点参与判断。
            if (!lineInfo) {
              if (nearLine) lineStationIds.add(marker.id);
              continue;
            }
            const explicitlyBound = boundStationMarkerIds.has(marker.id);
            const modeCompatible =
              !lineMode || getTransitPoiMarkerModes(marker).some((mode) => mode === lineMode);
            const nameMatched =
              stationNameKeys.size > 0 &&
              getTransitStationNameMatchKeys(marker.label).some((key) => stationNameKeys.has(key));
            // 同名站可能在别处有重名：名称命中时要求离线路不太远（90 格内）。
            if (
              explicitlyBound ||
              (modeCompatible && nameMatched && Boolean(projection) && projection!.distance <= 90)
            ) {
              lineStationIds.add(marker.id);
            }
          }
        }
      }
      // 路线经过的站点/出入口：②优先级，只保留图标。
      // 沿途各站以路线规划结果本身列出的经过站（plan.stopMarkerIds）为准，
      // 再补充上下车/换乘站点附近 45 格内的带编号出入口。
      const routeAdjacentIds = new Set<string>();
      if (plan) {
        const stopIds = new Set(plan.stopMarkerIds ?? []);
        for (const marker of pointMarkersRef.current) {
          if (marker.geometry.type !== 'Point') continue;
          if (stopIds.has(marker.id)) routeAdjacentIds.add(marker.id);
        }
        const boardingCoordinates: Array<[number, number]> = [];
        for (const id of plan.forceLabelMarkerIds ?? []) {
          const marker = markerByIdRef.current.get(id);
          if (marker?.geometry.type === 'Point')
            boardingCoordinates.push(marker.geometry.coordinates);
        }
        if (boardingCoordinates.length > 0) {
          for (const marker of pointMarkersRef.current) {
            if (routeAdjacentIds.has(marker.id)) continue;
            if (marker.geometry.type !== 'Point' || !isNumberedEntranceMarker(marker)) continue;
            const [x, z] = marker.geometry.coordinates;
            if (
              boardingCoordinates.some(
                ([boardingX, boardingZ]) => Math.hypot(boardingX - x, boardingZ - z) <= 45,
              )
            ) {
              routeAdjacentIds.add(marker.id);
            }
          }
        }
      }
      return {
        plan,
        forcedIds: new Set(plan?.forceLabelMarkerIds ?? []),
        focusedTransitLine,
        lineStationIds,
        focusedRoad,
        linearFocus: Boolean(focusedTransitLine || focusedRoad),
        routeAdjacentIds,
      };
    };

    /** 世界坐标投影到屏幕像素（用于按实际投影动态调整逐字标签间距）。 */
    const projectWorldToScreen = (x: number, y: number, z: number) => {
      const projected = new THREE.Vector3(x, y, z).project(camera);
      return {
        x: (projected.x * 0.5 + 0.5) * width,
        y: (-projected.y * 0.5 + 0.5) * height,
      };
    };

    /**
     * 沿路径逐字摆字：每一步按“字宽 + 字距”的屏幕像素需求换算世界距离，
     * 再根据实际投影校正，保证透视/低俯仰下相邻字至少不重叠。
     */
    const layoutPathLabelTokens = (
      path: RoadPath,
      distance: number,
      sign: 1 | -1,
      tokens: string[],
    ): Array<{ point: [number, number] } | null> => {
      const samples: Array<{ point: [number, number] } | null> = [];
      let offsetWorld = 0;
      let previousWidthPx = 0;
      let previousPoint: [number, number] | null = null;
      for (const token of tokens) {
        const tokenWidthPx = measureLabelScreenWidth(token, 0);
        if (!previousPoint) {
          const sample = pointAtDistance(path, distance);
          if (!sample) break;
          samples.push(sample);
          previousPoint = sample.point;
          previousWidthPx = tokenWidthPx;
          continue;
        }
        const requiredPx = (previousWidthPx + ROAD_TOKEN_GAP) / 2 + tokenWidthPx / 2;
        const depth = Math.max(1, viewDepth(previousPoint[0], 2, previousPoint[1]));
        let advanceWorld = requiredPx * worldPerPixelAtDepth(depth);
        let sample = pointAtDistance(path, distance + sign * (offsetWorld + advanceWorld));
        for (let attempt = 0; attempt < 3 && sample; attempt += 1) {
          const previousScreen = projectWorldToScreen(previousPoint[0], 2, previousPoint[1]);
          const currentScreen = projectWorldToScreen(sample.point[0], 2, sample.point[1]);
          const actualPx = Math.hypot(
            currentScreen.x - previousScreen.x,
            currentScreen.y - previousScreen.y,
          );
          if (actualPx >= requiredPx * 0.98) break;
          advanceWorld *= Math.min(6, requiredPx / Math.max(0.5, actualPx));
          sample = pointAtDistance(path, distance + sign * (offsetWorld + advanceWorld));
        }
        if (!sample) break;
        offsetWorld += advanceWorld;
        samples.push(sample);
        previousPoint = sample.point;
        previousWidthPx = tokenWidthPx;
      }
      return samples;
    };

    const buildPointLabelEntries = (
      centerX: number,
      centerZ: number,
      radius: number,
      emphasis: LabelEmphasisContext,
    ): Map3DLabelEntry[] => {
      const entries: Map3DLabelEntry[] = [];
      const mode = browseModeRef.current;
      const source = [...pointMarkersRef.current, ...playerMarkersRef.current];
      const focusedId = focusedMarkerIdRef.current;
      for (const marker of source) {
        if (marker.geometry.type !== 'Point') continue;
        const isPlayer = Boolean(marker.playerLocation);
        const isFocused = marker.id === focusedId;
        // 2D：标记点开关控制普通 POI；玩家由玩家图层单独控制。
        if (!isPlayer && !showMarkersRef.current && !isFocused) continue;
        const [x, z] = marker.geometry.coordinates;
        const isRouteForced = Boolean(emphasis.plan && emphasis.forcedIds.has(marker.id));
        const isLineStation = emphasis.lineStationIds.has(marker.id);
        const forceInclude = isFocused || isRouteForced || isLineStation || isPlayer;
        if (!forceInclude && Math.hypot(x - centerX, z - centerZ) > radius) continue;
        // 路线规划/线状要素聚焦时：无关 POI 隐藏文字并淡化图标。
        const isRouteAdjacent = emphasis.routeAdjacentIds.has(marker.id);
        // 路线规划：①起终/上下车点、②沿途站点/出入口之外的 POI 直接隐藏，避免干扰视觉。
        if (emphasis.plan && !isRouteForced && !isRouteAdjacent && !isPlayer) continue;
        const dimmed =
          !isPlayer &&
          !isFocused &&
          (Boolean(emphasis.plan) || emphasis.linearFocus) &&
          !isRouteForced &&
          !isLineStation &&
          !isRouteAdjacent;
        // 路线上被经过的出入口/经停站只保留图标；强制保留的 POI 图标+文字都保留。
        const planDimText = Boolean(emphasis.plan) && !isRouteForced && !isRouteAdjacent;
        const suppressText = dimmed || (Boolean(emphasis.plan) && !isRouteForced);
        const forceText = isRouteForced || isLineStation || isFocused;
        const semanticColor = resolvePoiSemanticColor(marker.categoryId, areaColorRef.current);
        const basePriority = getMarkerPriorityForBrowseMode(marker, mode);
        const localizedBoost =
          (marker as MapMarker & { hasCurrentLanguageLabel?: boolean }).hasCurrentLanguageLabel ===
          false
            ? 0
            : 18;
        let priority = basePriority + localizedBoost + (isFocused ? 1000 : 0);
        if (emphasis.plan) {
          // 路线规划优先级：起终/上下车点 > 沿途站点/出入口 > 其它 POI 插空。
          priority = isRouteForced ? 3000 : isRouteAdjacent ? 2200 : 240;
        }
        // 模式偏好：交通模式优先保留火车站/地铁站/公交站的文字标签（部分数据分类不准，按名称兜底）。
        if (
          mode === 'traffic' &&
          (highPriorityTransitCategoryIds.has(marker.categoryId ?? '') ||
            marker.categoryId === 'bus-stop' ||
            isTransitStationLabel(marker.label ?? ''))
        ) {
          priority += 90;
        }
        if (forceText && !isFocused) priority += 260;
        // 路线经过的出入口/经停站图标：提高优先级，尽量不被其它标签挤掉。
        if (isRouteAdjacent && !forceText) priority += 60;
        const normalText = isPlayer
          ? false
          : Boolean(marker.spatial?.hideMarkerIcon)
            ? true
            : isNumberedEntranceMarker(marker)
              ? false
              : shouldShowMarkerLabelForBrowseMode(marker, mode, priority);
        const showText = suppressText ? false : normalText || forceText || planDimText;
        const icon = resolveMarkerIcon(marker, semanticColor);
        if (!icon && !showText) continue;
        if (icon?.kind === 'avatar' && icon.url) {
          // 头像纹理异步加载，先占位保证位置稳定。
          getAvatarTexture(icon.url, icon.presence ?? 'online', Boolean(icon.isCurrentAccount));
        }
        entries.push({
          id: marker.id,
          markerId: marker.id,
          marker,
          text: showText ? formatMarkerDisplayName(marker.label) : null,
          textColor: semanticColor,
          letterSpacing: 0,
          icon,
          world: [x, isPlayer ? 4 : 6, z],
          priority,
          focused: isFocused,
          ignoreCollision: isPlayer,
          dimmed: isPlayer ? false : dimmed,
          dimText: planDimText,
          suppressText,
          forceText,
        });
      }
      return entries;
    };

    const resolveMarkerIcon = (marker: MapMarker, semanticColor: string): Map3DIconSpec | null => {
      if (marker.spatial?.hideMarkerIcon) return null;
      if (marker.playerLocation) {
        // 玩家统一用圆角正方形标记；没有头像时由纹理层绘制人形兜底。
        return {
          kind: 'avatar',
          url: marker.playerLocation.avatarUrl ?? '',
          presence: marker.playerLocation.presence,
          isCurrentAccount: marker.playerLocation.isCurrentAccount,
          screenSize: 24,
        };
      }
      if (marker.transitOperationStatus === 'planned') {
        return { kind: 'planned', screenSize: 16 };
      }
      const symbol = resolveMarkerDynamicSymbol(marker);
      if (symbol) {
        return { kind: 'badge', symbol, screenSize: 22 };
      }
      const iconUrl = resolveMapMarkerIconUrl(marker.iconFileName, markerIconBaseUrlRef.current);
      if (iconUrl && !isTransparentRoadIcon(marker.iconFileName ?? '')) {
        return { kind: 'image', url: iconUrl, screenSize: 21 };
      }
      return {
        kind: 'symbol',
        name: marker.symbolIcon ?? 'location_on',
        color: semanticColor,
        screenSize: 20,
      };
    };

    const buildAreaLabelEntries = (
      centerX: number,
      centerZ: number,
      radius: number,
      emphasis: LabelEmphasisContext,
    ): Map3DLabelEntry[] => {
      const entries: Map3DLabelEntry[] = [];
      const focusedId = focusedMarkerIdRef.current;
      if (!showMarkersRef.current && !focusedId) return entries;
      const mode = browseModeRef.current;
      // 路网/卫星模式优先保留院落（区域）POI 标签。
      const areaLabelModeBoost = mode === 'road-network' || mode === 'satellite' ? 120 : 0;
      const labelSource = new Map<string, Map3DShape>();
      for (const shape of shapesRef.current) {
        const previous = labelSource.get(shape.markerId);
        if (!previous || shape.height > previous.height) labelSource.set(shape.markerId, shape);
      }
      for (const [markerId, shape] of labelSource) {
        if (!showMarkersRef.current && markerId !== focusedId) continue;
        const marker = markerByIdRef.current.get(markerId);
        if (!marker) continue;
        const isFocused = markerId === focusedId;
        // 聚焦线路沿途的区域几何站点（如 1 号线冰岭西路的 Polygon 站台面）：
        // 它们的名字走区域标签，需要和点状站点一样在「线路聚焦」时强制保留。
        const isLineStation = emphasis.lineStationIds.has(markerId);
        const isForced = isFocused || emphasis.forcedIds.has(markerId) || isLineStation;
        const distance = Math.hypot(shape.center[0] - centerX, shape.center[1] - centerZ);
        if (!isForced && distance > radius) continue;
        // 路线规划：无关院落/楼栋标签直接隐藏，只保留路线起终点/上下车点。
        if (emphasis.plan && !isForced) continue;
        const areaDimText = Boolean(emphasis.plan) && !isForced;
        const suppressText = !isForced && emphasis.linearFocus;
        const semanticColor = resolvePoiSemanticColor(marker.categoryId, areaColorRef.current);
        const label = formatMarkerDisplayName(marker.label);
        if (!label) continue;
        const letterSpacing = 0;
        const icon = resolveMarkerIcon(marker, semanticColor);
        const labelWidthPx = measureLabelScreenWidth(label, letterSpacing);
        const labelHeightPx =
          (LABEL_SCREEN_FONT_SIZE / LABEL_FONT_SIZE) * (LABEL_FONT_SIZE + LABEL_PADDING_Y * 2);
        // 与 2D 一致：文字能完整落在院落/楼栋轮廓内时用纯文字标签，否则退回图标标签。
        const rings = shapesRef.current
          .filter((item) => item.markerId === markerId)
          .flatMap((item) => item.rings);
        // 拍平模式/远视图：标签直接贴地，不再按体块高度抬升。
        const labelFlat = flatMode || farOutMode;
        const areaCourtyard = shape.height <= 0.01;
        const labelY = labelFlat ? 3 : Math.max(8, shape.height * volumeHeightScale + 8);
        const textFits =
          !icon ||
          isAreaLabelTextFits(
            rings,
            labelFlat ? 0.1 : Math.max(0.1, shape.height * volumeHeightScale),
            labelWidthPx,
            labelHeightPx,
            shape.center[0],
            shape.center[1],
          );
        const textOnly = textFits;
        entries.push({
          id: `area:${markerId}`,
          markerId,
          marker,
          text: label,
          textColor: semanticColor,
          letterSpacing: textOnly ? letterSpacing : 0,
          icon: textOnly ? null : icon,
          world: [shape.center[0], labelY, shape.center[1]],
          priority: emphasis.plan
            ? isForced
              ? 3000
              : areaCourtyard
                ? 320
                : 300
            : (textOnly ? 500 : 18) +
              areaLabelModeBoost +
              (mode === 'traffic' && isTransitStationLabel(label) ? 120 : 0) +
              (isFocused ? 1000 : 0) +
              (isForced ? 260 : 0),
          focused: isFocused,
          suppressText,
          forceText: isForced,
          dimText: areaDimText,
        });
      }
      return entries;
    };

    const buildRoadLabelEntries = (
      centerX: number,
      centerZ: number,
      radius: number,
      emphasis: LabelEmphasisContext,
    ): Map3DLabelEntry[] => {
      const entries: Map3DLabelEntry[] = [];
      // 路线规划/线路聚焦时只保留各自的高亮要素，普通路名不再抢标签。
      if (emphasis.plan || emphasis.focusedTransitLine) return entries;
      // 选中道路时即使「线要素」图层关闭也要显示它的路名。
      if (!showLinearFeaturesRef.current && !emphasis.focusedRoad) return entries;
      const mode = browseModeRef.current;
      if (mode === 'traffic') return entries;
      const focusedId = focusedMarkerIdRef.current;
      const focusedRoad = emphasis.focusedRoad;
      const intersections = collectRoadIntersections(roadMarkersRef.current);
      const worldPerPixelAtTarget = worldPerPixelAtDepth(distanceRef.current);
      const roadSpacing = Math.max(90, 260 * worldPerPixelAtTarget);
      // 路名必须完整落在「可视范围」内：扣除侧栏/浮层安全区，任何一字被裁切就不放。
      const safeInset = safeInsetRef.current;
      const visibleLeft = Math.max(2, safeInset?.left ?? 0);
      const visibleTop = Math.max(2, safeInset?.top ?? 0);
      const visibleRight = Math.max(visibleLeft + 60, width - Math.max(2, safeInset?.right ?? 0));
      const visibleBottom = Math.max(visibleTop + 60, height - Math.max(2, safeInset?.bottom ?? 0));

      /** 整组路名按屏幕矩形判断能否完整显示（文字是屏幕固定字号，与相机远近无关）。 */
      const labelRowFitsViewport = (
        tokens: string[],
        tokenSamples: Array<{ point: [number, number] } | null>,
      ): boolean => {
        for (let index = 0; index < tokens.length; index += 1) {
          const sample = tokenSamples[index];
          if (!sample) return false;
          const screen = projectWorldToScreen(sample.point[0], 3, sample.point[1]);
          if (!Number.isFinite(screen.x) || !Number.isFinite(screen.y)) return false;
          const halfWidth = (measureLabelScreenWidth(tokens[index]!, 0) + LABEL_PADDING_X * 2) / 2;
          const halfHeight = LABEL_SCREEN_FONT_SIZE / 2 + LABEL_PADDING_Y;
          if (
            screen.x - halfWidth < visibleLeft ||
            screen.x + halfWidth > visibleRight ||
            screen.y - halfHeight < visibleTop ||
            screen.y + halfHeight > visibleBottom
          ) {
            return false;
          }
        }
        return true;
      };

      /**
       * 在可视范围内收集多个可用的路名插入位置（不再死守一个固定锚点）：
       * 沿整条道路撒较密的候选点，按「离屏幕中心近→远」排序，保留最多 maxPlacements 个
       * 能完整显示、且彼此屏幕距离足够的位置；最终由 updateLabels 的优先级/碰撞决定显示哪个。
       * avoidPoints：编号道路的编号徽标位置，路名候选会避开它们，实现「编号/路名空间交替」。
       */
      const collectRoadLabelPlacements = (
        path: RoadPath,
        tokens: string[],
        isFocusedRoad: boolean,
        maxPlacements: number,
        avoidPoints: Array<[number, number]> = [],
      ): Array<{
        anchor: { distance: number; point: [number, number]; direction: [number, number] };
        tokenSamples: Array<{ point: [number, number] } | null>;
        sign: 1 | -1;
        index: number;
      }> => {
        const placements: Array<{
          anchor: { distance: number; point: [number, number]; direction: [number, number] };
          tokenSamples: Array<{ point: [number, number] } | null>;
          sign: 1 | -1;
          index: number;
        }> = [];
        const candidates = collectRoadLabelCandidates(
          path,
          Math.max(60, roadSpacing * 0.5),
          26,
          intersections,
          isFocusedRoad ? 30 : 22,
        )
          .filter(
            (candidate) =>
              Math.hypot(candidate.point[0] - centerX, candidate.point[1] - centerZ) <= radius,
          )
          .map((candidate) => {
            const screen = projectWorldToScreen(candidate.point[0], 3, candidate.point[1]);
            return {
              candidate,
              centerDistance: Math.hypot(screen.x - width / 2, screen.y - height / 2),
              onScreen:
                Number.isFinite(screen.x) &&
                screen.x >= visibleLeft &&
                screen.x <= visibleRight &&
                screen.y >= visibleTop &&
                screen.y <= visibleBottom,
            };
          })
          .filter((item) => item.onScreen)
          .sort((left, right) => left.centerDistance - right.centerDistance);
        const evaluateCandidate = (index: number) => {
          const anchor = candidates[index]!.candidate;
          // 依据相机朝向决定阅读方向：始终向画面右侧或下方排字。
          const ahead = pointAtDistance(path, Math.min(path.totalLength, anchor.distance + 40));
          const behind = pointAtDistance(path, Math.max(0, anchor.distance - 40));
          let sign: 1 | -1 = 1;
          if (ahead && behind) {
            const start = projectWorldToScreen(behind.point[0], 2, behind.point[1]);
            const end = projectWorldToScreen(ahead.point[0], 2, ahead.point[1]);
            const dx = end.x - start.x;
            const dy = end.y - start.y;
            // projectWorldToScreen 的 y 是屏幕坐标（向下为正），与 NDC 的 y 相反，
            // 所以「向下排字」要判断 dy > 0，否则竖直道路的逐字路名会整个反序。
            const rightward = dx > 0 && Math.abs(dx) >= Math.abs(dy);
            const downward = dy > 0 && Math.abs(dy) > Math.abs(dx);
            sign = rightward || downward ? 1 : -1;
          }
          const tokenSamples = layoutPathLabelTokens(path, anchor.distance, sign, tokens);
          if (tokenSamples.length < tokens.length) return null;
          if (tokenSamples.some((sample) => sample === null)) return null;
          return { anchor, tokenSamples, sign, index: index + 1 };
        };
        // 先收集所有可用位置（完整落在可视区、避开编号徽标）。
        const feasible: Array<{
          placement: {
            anchor: { distance: number; point: [number, number]; direction: [number, number] };
            tokenSamples: Array<{ point: [number, number] } | null>;
            sign: 1 | -1;
            index: number;
          };
          startScreen: [number, number];
          centerDistance: number;
        }> = [];
        for (let index = 0; index < candidates.length; index += 1) {
          const placement = evaluateCandidate(index);
          if (!placement) continue;
          if (!labelRowFitsViewport(tokens, placement.tokenSamples)) continue;
          const firstPoint = placement.tokenSamples[0]!.point;
          const firstScreen = projectWorldToScreen(firstPoint[0], 3, firstPoint[1]);
          // 编号道路：路名放在编号徽标之外（空间交替）。
          if (
            avoidPoints.some(
              ([screenX, screenY]) =>
                Math.hypot(screenX - firstScreen.x, screenY - firstScreen.y) < 170,
            )
          ) {
            continue;
          }
          feasible.push({
            placement,
            startScreen: [firstScreen.x, firstScreen.y],
            centerDistance: candidates[index]!.centerDistance,
          });
        }
        // 同一条路最多 maxPlacements 个路名：先取离画面中心最近的，再贪心挑「离已选位置最远」的。
        if (feasible.length > 0) {
          const ordered = [...feasible].sort(
            (left, right) => left.centerDistance - right.centerDistance,
          );
          const chosen = [ordered[0]!];
          while (chosen.length < maxPlacements) {
            let best: (typeof feasible)[number] | null = null;
            let bestDistance = -1;
            for (const item of ordered) {
              if (chosen.includes(item)) continue;
              const minDistance = Math.min(
                ...chosen.map(({ startScreen: [screenX, screenY] }) =>
                  Math.hypot(screenX - item.startScreen[0], screenY - item.startScreen[1]),
                ),
              );
              if (minDistance > bestDistance) {
                bestDistance = minDistance;
                best = item;
              }
            }
            // 两个路名必须明显分开，否则只保留一个。
            if (!best || bestDistance < 140) break;
            chosen.push(best);
          }
          for (const item of chosen) placements.push(item.placement);
        }
        // 选中道路：实在放不下完整路名时，兜底保留一个最靠近画面中心的候选位置。
        if (isFocusedRoad && placements.length === 0) {
          for (let index = 0; index < candidates.length; index += 1) {
            const placement = evaluateCandidate(index);
            if (placement) {
              placements.push(placement);
              break;
            }
          }
        }
        return placements;
      };

      for (const marker of roadMarkersRef.current) {
        // 选中道路：只保留它的路名，其它道路标签让位。
        if (focusedRoad && marker.id !== focusedRoad.id) continue;
        const isFocusedRoad = Boolean(focusedRoad && marker.id === focusedRoad.id);
        const coordinates = getRoadPathCoordinates(marker);
        if (!coordinates) continue;
        const path = buildRoadPath(coordinates);
        // 短路段（如正阳街 150 格）也要保留按字摆放的路名标签。
        if (!path || path.totalLength < 90) continue;
        const semanticColor = resolvePoiSemanticColor(marker.categoryId, areaColorRef.current);
        const symbol = resolveMarkerDynamicSymbol(marker);
        const isHighway = isHighwayIconFileName(marker.iconFileName ?? '');
        if (symbol || isHighway) {
          // 编号道路（省道/高速）：编号徽标与路名在「空间上」交替出现——沿道路隔一段放编号、
          // 隔一段放路名，而不是按时间切换；编号最多放两个，其余位置留给路名。
          const badgeScreenPoints: Array<[number, number]> = [];
          const badgeCandidates = collectRoadLabelCandidates(
            path,
            Math.max(90, roadSpacing * 0.9),
            26,
            intersections,
            12,
          )
            .filter(
              (candidate) =>
                Math.hypot(candidate.point[0] - centerX, candidate.point[1] - centerZ) <= radius,
            )
            .map((candidate) => {
              const screen = projectWorldToScreen(candidate.point[0], 4, candidate.point[1]);
              return {
                candidate,
                screen,
                centerDistance: Math.hypot(screen.x - width / 2, screen.y - height / 2),
                onScreen:
                  Number.isFinite(screen.x) &&
                  screen.x >= visibleLeft &&
                  screen.x <= visibleRight &&
                  screen.y >= visibleTop &&
                  screen.y <= visibleBottom,
              };
            })
            .filter((item) => item.onScreen)
            .sort((left, right) => left.centerDistance - right.centerDistance);
          // 同一条路的编号最多两个，且尽量远：先取离画面中心最近的，再取离它最远的那个。
          if (badgeCandidates.length > 2) {
            const first = badgeCandidates[0]!;
            let farthest: (typeof badgeCandidates)[number] | null = null;
            let farthestDistance = -1;
            for (const item of badgeCandidates.slice(1)) {
              const distance = Math.hypot(
                item.screen.x - first.screen.x,
                item.screen.y - first.screen.y,
              );
              if (distance > farthestDistance) {
                farthestDistance = distance;
                farthest = item;
              }
            }
            badgeCandidates.length = 0;
            badgeCandidates.push(first);
            if (farthest && farthestDistance >= 240) badgeCandidates.push(farthest);
          }
          for (const item of badgeCandidates) {
            if (badgeScreenPoints.length >= 2) break;
            if (
              badgeScreenPoints.some(
                ([screenX, screenY]) =>
                  Math.hypot(screenX - item.screen.x, screenY - item.screen.y) < 240,
              )
            ) {
              continue;
            }
            badgeScreenPoints.push([item.screen.x, item.screen.y]);
            entries.push({
              id: `road-badge:${marker.id}:${badgeScreenPoints.length}`,
              markerId: marker.id,
              marker,
              text: null,
              textColor: semanticColor,
              letterSpacing: 0,
              icon: {
                kind: 'badge',
                symbol: symbol ?? {
                  kind: 'highway_ref',
                  ref: (marker.iconFileName ?? '')
                    .replace(/^.*highway-/i, '')
                    .replace(/\.[^.]+$/, '')
                    .toUpperCase(),
                },
                screenSize: 22,
              },
              world: [item.candidate.point[0], 4, item.candidate.point[1]],
              priority:
                (isHighwayRef(symbol) ? 40 : 30) +
                (isFocusedRoad ? 2200 : 0) +
                (marker.id === focusedId ? 1000 : 0) -
                badgeScreenPoints.length,
              focused: marker.id === focusedId,
              forceText: isFocusedRoad,
              forceVisible: isFocusedRoad,
            });
          }
          const numberedTokens = splitRoadLabelTokens(formatMarkerDisplayName(marker.label));
          if (numberedTokens.length === 0) continue;
          const numberedPlacements = collectRoadLabelPlacements(
            path,
            numberedTokens,
            isFocusedRoad,
            2,
            badgeScreenPoints,
          );
          for (const placement of numberedPlacements) {
            const numberedGroupKey = `${marker.id}::anchor${placement.index}`;
            placement.tokenSamples.forEach((tokenSample, tokenIndex) => {
              if (!tokenSample) return;
              entries.push({
                id: `${numberedGroupKey}::${tokenIndex}`,
                markerId: marker.id,
                marker,
                text: numberedTokens[tokenIndex]!,
                textColor: semanticColor,
                letterSpacing: 0,
                icon: null,
                world: [tokenSample.point[0], 3, tokenSample.point[1]],
                priority: 22 + (isFocusedRoad ? 2200 : 0) + (marker.id === focusedId ? 1000 : 0),
                focused: marker.id === focusedId,
                forceText: isFocusedRoad,
                forceVisible: isFocusedRoad,
                groupKey: numberedGroupKey,
              });
            });
          }
          continue;
        }
        const tokens = splitRoadLabelTokens(formatMarkerDisplayName(marker.label));
        if (tokens.length === 0) continue;
        // 同一条路最多两个路名，且尽量分开放（编号道路的编号单独计算，见上）。
        const placements = collectRoadLabelPlacements(path, tokens, isFocusedRoad, 2);
        for (const placement of placements) {
          const groupKey = `${marker.id}::anchor${placement.index}`;
          placement.tokenSamples.forEach((tokenSample, tokenIndex) => {
            if (!tokenSample) return;
            entries.push({
              id: `${groupKey}::${tokenIndex}`,
              markerId: marker.id,
              marker,
              text: tokens[tokenIndex]!,
              textColor: semanticColor,
              letterSpacing: 0,
              icon: null,
              world: [tokenSample.point[0], 3, tokenSample.point[1]],
              priority: 22 + (isFocusedRoad ? 2200 : 0) + (marker.id === focusedId ? 1000 : 0),
              focused: marker.id === focusedId,
              forceText: isFocusedRoad,
              forceVisible: isFocusedRoad,
              groupKey,
            });
          });
        }
      }
      return entries;
    };

    const buildTransitLabelEntries = (
      centerX: number,
      centerZ: number,
      radius: number,
      emphasis: LabelEmphasisContext,
    ): Map3DLabelEntry[] => {
      const entries: Map3DLabelEntry[] = [];
      // 路线规划/道路聚焦优先：不再显示其它线路的名称标签。
      if (emphasis.plan || emphasis.focusedRoad) return entries;
      if (!showLinearFeaturesRef.current && !emphasis.focusedTransitLine) return entries;
      const mode = browseModeRef.current;
      const focusedId = focusedMarkerIdRef.current;
      const intersections = collectRoadIntersections(roadMarkersRef.current);
      const wppAtTarget = worldPerPixelAtDepth(distanceRef.current);
      const showAllTransitLines = mode === 'traffic';
      // 聚焦线路优先；其余按「离画面中心近→远」排序，并限制条数，
      // 避免交通模式下 60+ 条公交线同时生成几百个逐字精灵。
      const labelCandidates = transitLineMarkersRef.current
        .filter((marker) => {
          if (marker.id === focusedId) return true;
          if (emphasis.focusedTransitLine) return false;
          if (!showLinearFeaturesRef.current) return false;
          if (isAlwaysVisibleTransitLine(marker)) return true;
          // 客运班线只在选中态显示名称；公交在交通模式下可批量显示。
          return showAllTransitLines && resolveTransitLineMode(marker) === 'bus';
        })
        .map((marker) => {
          const [x, z] = getMap3DMarkerCenter(marker);
          return { marker, distance: Math.hypot(x - centerX, z - centerZ) };
        })
        .sort((left, right) => {
          if ((left.marker.id === focusedId) !== (right.marker.id === focusedId)) {
            return left.marker.id === focusedId ? -1 : 1;
          }
          return left.distance - right.distance;
        })
        .slice(0, 24)
        .map((item) => item.marker);
      for (const marker of labelCandidates) {
        const focused = marker.id === focusedId;
        const coordinates =
          marker.transitLineSegments?.flatMap((segment) => segment.coordinates) ??
          (marker.geometry.type === 'MultiPoint' ? marker.geometry.coordinates : []);
        if (coordinates.length < 2) continue;
        const path = buildRoadPath(coordinates);
        if (!path) continue;
        const tokens = splitRoadLabelTokens(formatMarkerDisplayName(marker.label));
        if (tokens.length === 0) continue;
        // 与道路标签一致：按线路走向逐字摆放，颜色取线路标识色。
        const accent = marker.accentColor?.trim() || getMapAccentColor();
        const spacing = Math.max(90, 260 * wppAtTarget);
        const anchors = pickRoadLabelAnchors(
          path,
          spacing,
          18,
          [],
          focused ? 3 : showAllTransitLines ? 2 : 1,
        );
        const nearbyIntersections = intersections;
        let anchorIndex = 0;
        for (const anchor of anchors) {
          if (
            !focused &&
            Math.hypot(anchor.point[0] - centerX, anchor.point[1] - centerZ) > radius
          ) {
            continue;
          }
          // 交叉路口附近让位，避免线路名压住路名。
          if (
            nearbyIntersections.some(
              (intersection) =>
                Math.hypot(intersection[0] - anchor.point[0], intersection[1] - anchor.point[1]) <
                30,
            )
          ) {
            continue;
          }
          anchorIndex += 1;
          const ahead = pointAtDistance(path, Math.min(path.totalLength, anchor.distance + 40));
          const behind = pointAtDistance(path, Math.max(0, anchor.distance - 40));
          let sign = 1;
          if (ahead && behind) {
            const start = new THREE.Vector3(behind.point[0], 2, behind.point[1]).project(camera);
            const end = new THREE.Vector3(ahead.point[0], 2, ahead.point[1]).project(camera);
            const dx = end.x - start.x;
            const dy = end.y - start.y;
            const rightward = dx > 0 && Math.abs(dx) >= Math.abs(dy);
            const downward = dy < 0 && Math.abs(dy) > Math.abs(dx);
            sign = rightward || downward ? 1 : -1;
          }
          const groupKey = `transit:${marker.id}::anchor${anchorIndex}`;
          const tokenSamples = layoutPathLabelTokens(path, anchor.distance, sign as 1 | -1, tokens);
          if (tokenSamples.length < tokens.length) continue;
          if (tokenSamples.some((sample) => sample === null)) continue;
          tokens.forEach((token, tokenIndex) => {
            const sample = tokenSamples[tokenIndex];
            if (!sample) return;
            entries.push({
              id: `${groupKey}::${tokenIndex}`,
              markerId: marker.id,
              marker,
              text: token,
              textColor: accent,
              letterSpacing: 0,
              icon: null,
              world: [sample.point[0], 6, sample.point[1]],
              priority: (showAllTransitLines ? 34 : 12) + (focused ? 1000 : 0),
              focused,
              forceText: focused,
              // 线路名整组优先显示：避免被沿线车站/POI 图标挤掉。
              forceVisible: focused || showAllTransitLines,
              groupKey,
            });
          });
        }
      }
      return entries;
    };

    const buildRouteLabelEntries = (): Map3DLabelEntry[] => {
      const entries: Map3DLabelEntry[] = [];
      const plan = routePlanRef.current;
      if (!plan) return entries;
      // 起终点只放实心 pin / flag，不再额外加「起点/终点」文字（POI 自身标签会被强制保留）。
      const pushEndpoint = (
        endpoint: { coordinates: [number, number]; label: string } | null,
        kind: 'origin' | 'destination',
      ) => {
        if (!endpoint) return;
        const color = kind === 'origin' ? '#078616' : '#ffa800';
        const marker = (() => {
          const found = markerRef.current.find((item) => {
            const center = getMap3DMarkerCenter(item);
            return (
              Math.hypot(center[0] - endpoint.coordinates[0], center[1] - endpoint.coordinates[1]) <
              2
            );
          });
          return found ?? null;
        })();
        entries.push({
          id: `route:${kind}`,
          markerId: marker?.id ?? `route:${kind}`,
          marker:
            marker ??
            ({
              id: `route:${kind}`,
              label: endpoint.label,
              geometry: { type: 'Point', coordinates: endpoint.coordinates },
            } as MapMarker),
          text: null,
          textColor: '#334155',
          letterSpacing: 0,
          icon: {
            kind: kind === 'origin' ? 'pin' : 'flag',
            color,
            screenSize: 30,
          },
          world: [endpoint.coordinates[0], 10, endpoint.coordinates[1]],
          priority: 950,
          focused: true,
          routeEndpoint: true,
        });
      };
      pushEndpoint(plan.origin, 'origin');
      pushEndpoint(plan.destination, 'destination');
      // 沿途道路名尽量多放：与普通路名一致，按“每个字/数字段”沿路径分字摆放。
      plan.roadLabels?.forEach((roadLabel, index) => {
        if (roadLabel.coordinates.length < 2) return;
        const path = buildRoadPath(roadLabel.coordinates);
        if (!path) return;
        const tokens = splitRoadLabelTokens(roadLabel.label);
        if (tokens.length === 0) return;
        // 路线规划沿途的路名统一用黑字：之前跟随路线色（尤其打车）在浅色路面上对比不足。
        const textColor = '#000000';
        const widthPx = measureLabelScreenWidth(roadLabel.label, 0);
        const spacingWorld = Math.max(
          120,
          (widthPx * 2.4) / worldPerPixelAtDepth(distanceRef.current),
        );
        const count = Math.max(1, Math.min(4, Math.floor(path.totalLength / spacingWorld)));
        for (let slot = 0; slot < count; slot += 1) {
          const distance = path.totalLength * ((slot + 0.5) / count);
          const sample = pointAtDistance(path, distance);
          if (!sample) continue;
          // 阅读方向与普通路名一致：始终向画面右侧或下方排字。
          const ahead = pointAtDistance(path, Math.min(path.totalLength, distance + 40));
          const behind = pointAtDistance(path, Math.max(0, distance - 40));
          let sign: 1 | -1 = 1;
          if (ahead && behind) {
            const start = new THREE.Vector3(behind.point[0], 2, behind.point[1]).project(camera);
            const end = new THREE.Vector3(ahead.point[0], 2, ahead.point[1]).project(camera);
            const dx = end.x - start.x;
            const dy = end.y - start.y;
            const rightward = dx > 0 && Math.abs(dx) >= Math.abs(dy);
            const downward = dy < 0 && Math.abs(dy) > Math.abs(dx);
            sign = rightward || downward ? 1 : -1;
          }
          const groupKey = `route-road:${index}::anchor${slot}`;
          const tokenSamples = layoutPathLabelTokens(path, distance, sign, tokens);
          if (tokenSamples.length < tokens.length) continue;
          if (tokenSamples.some((tokenSample) => tokenSample === null)) continue;
          tokens.forEach((token, tokenIndex) => {
            const tokenSample = tokenSamples[tokenIndex];
            if (!tokenSample) return;
            entries.push({
              id: `${groupKey}::${tokenIndex}`,
              markerId: groupKey,
              marker: routeRoadLabelMarker(roadLabel.label, tokenSample.point),
              text: token,
              textColor,
              letterSpacing: 0,
              icon: null,
              world: [tokenSample.point[0], 12, tokenSample.point[1]],
              priority: 1800 - slot,
              focused: false,
              groupKey,
            });
          });
        }
      });
      return entries;
    };

    // 路线路名标签只用于展示/点击选中，不需要原 marker，占位一个最小对象。
    const routeRoadLabelMarker = (label: string, coordinates: [number, number]): MapMarker =>
      ({
        id: `route-road-label:${label}`,
        label,
        geometry: { type: 'Point', coordinates },
      }) as MapMarker;

    const isHighwayRef = (symbol: MapDynamicSymbol | undefined): boolean =>
      symbol?.kind === 'highway_ref';

    /** 该点是否在投影后的折线/多边形内（射线法）。 */
    const pointInScreenRing = (
      point: { x: number; y: number },
      ring: Array<{ x: number; y: number }>,
    ): boolean => {
      let inside = false;
      for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
        const currentPoint = ring[index];
        const previousPoint = ring[previous];
        if (!currentPoint || !previousPoint) continue;
        const intersects =
          currentPoint.y > point.y !== previousPoint.y > point.y &&
          point.x <
            ((previousPoint.x - currentPoint.x) * (point.y - currentPoint.y)) /
              (previousPoint.y - currentPoint.y) +
              currentPoint.x;
        if (intersects) inside = !inside;
      }
      return inside;
    };

    // ------------------------- 每帧：标签尺寸/位置/碰撞 -------------------------

    const CAMERA_RIGHT = new THREE.Vector3();
    let labelEntries: Map3DLabelEntry[] = [];
    /**
     * 上一次重建标签时的相机状态。不做时间节流：视角一有可见变化就立刻重算，
     * 只跳过亚像素级抖动，避免每一帧都为同一构图反复重建。
     */
    let lastLabelCameraState: {
      x: number;
      z: number;
      distance: number;
      pitch: number;
      heading: number;
    } | null = null;
    let labelRefreshCount = 0;
    let lastLabelKey = '';

    /** 按优先级裁剪每一类标签数量，避免远景一次性创建过多精灵。 */
    const takeTopEntries = (entries: Map3DLabelEntry[], limit: number) =>
      entries
        .sort((left, right) => {
          if (left.focused !== right.focused) return left.focused ? -1 : 1;
          return right.priority - left.priority;
        })
        .slice(0, limit);

    /** 视角变化是否足以需要重算标签锚点（不做时间限制）。 */
    const cameraMovedForLabelRebuild = (): boolean => {
      const previous = lastLabelCameraState;
      if (!previous) return true;
      const distance = currentView.distance;
      const worldPerPixel = Math.max(1e-6, worldPerPixelAtDepth(distance));
      const movedPixels =
        Math.hypot(currentView.x - previous.x, currentView.z - previous.z) / worldPerPixel;
      return (
        movedPixels > 4 ||
        Math.abs(distance - previous.distance) / Math.max(1, previous.distance) > 0.015 ||
        Math.abs(currentView.pitch - previous.pitch) > 0.8 ||
        Math.abs(shortestAngleDelta(previous.heading, currentView.heading)) > 1.5
      );
    };

    const refreshLabels = (force = false) => {
      // 视角一有可见变化就重算；静止/亚像素变化不重复重建，也不做时间节流。
      if (!force && !cameraMovedForLabelRebuild()) return;
      lastLabelCameraState = {
        x: currentView.x,
        z: currentView.z,
        distance: currentView.distance,
        pitch: currentView.pitch,
        heading: currentView.heading,
      };
      labelRefreshCount += 1;
      const centerX = targetRef.current.x;
      const centerZ = targetRef.current.z;
      const radius = Math.min(2200, Math.max(260, distanceRef.current * 0.9));
      // 线要素（道路/地铁）跨度远大于 POI，标签允许在更大的世界半径内保留。
      const lineRadius = Math.min(7000, Math.max(radius, distanceRef.current * 1.8));
      const emphasis = getEmphasisContext();
      const entries: Map3DLabelEntry[] = [
        ...takeTopEntries(buildPointLabelEntries(centerX, centerZ, radius, emphasis), 240),
        ...takeTopEntries(buildAreaLabelEntries(centerX, centerZ, radius, emphasis), 140),
        ...takeTopEntries(buildRoadLabelEntries(centerX, centerZ, lineRadius, emphasis), 220),
        ...buildTransitLabelEntries(centerX, centerZ, lineRadius, emphasis),
        ...buildRouteLabelEntries(),
      ];
      // 聚焦标记即使超出半径/被过滤也要保留标签（与 2D 一致）。
      const focusedId = focusedMarkerIdRef.current;
      if (focusedId && !entries.some((entry) => entry.markerId === focusedId)) {
        const focusedMarker = markerByIdRef.current.get(focusedId);
        if (focusedMarker) {
          const [x, z] = getMap3DMarkerCenter(focusedMarker);
          const semanticColor = resolvePoiSemanticColor(
            focusedMarker.categoryId,
            areaColorRef.current,
          );
          entries.unshift({
            id: `focus:${focusedId}`,
            markerId: focusedId,
            marker: focusedMarker,
            text: formatMarkerDisplayName(focusedMarker.label),
            textColor: semanticColor,
            letterSpacing: 0,
            icon: resolveMarkerIcon(focusedMarker, semanticColor),
            world: [x, 12, z],
            priority: 1200,
            focused: true,
          });
        }
      }
      entries.sort((left, right) => {
        if (left.focused !== right.focused) return left.focused ? -1 : 1;
        if (left.priority !== right.priority) return right.priority - left.priority;
        return (
          Math.hypot(left.world[0] - centerX, left.world[2] - centerZ) -
          Math.hypot(right.world[0] - centerX, right.world[2] - centerZ)
        );
      });
      const nextKey = entries
        .map(
          (entry) =>
            `${entry.id}@${entry.world[0].toFixed(1)},${entry.world[2].toFixed(1)}|${entry.text ?? ''}|${entry.icon?.kind ?? ''}|${entry.icon?.symbol?.ref ?? entry.icon?.name ?? ''}`,
        )
        .join('|');
      if (nextKey === lastLabelKey && !labelTextureCacheInvalidatedFlag) return;
      lastLabelKey = nextKey;
      labelEntries = entries;
      syncLabelSprites(entries);
    };

    const projectedLabel = new THREE.Vector3();
    const updateLabels = (dt: number) => {
      CAMERA_RIGHT.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      type LabelRect = { left: number; right: number; top: number; bottom: number };
      const accepted: LabelRect[] = [];
      /** 已接受标签的附加信息：判定「同一条路两个路名之间是否夹着其它标签」。 */
      const acceptedMeta: Array<{
        markerId: string;
        isRoadName: boolean;
        centerX: number;
        centerY: number;
        rect: LabelRect;
      }> = [];
      const groupRects = new Map<string, LabelRect[]>();
      const groupBlocked = new Set<string>();
      /** 选中道路的路名组：只要还在屏幕内就不被碰撞隐藏。 */
      const forcedGroups = new Set<string>();
      /** 图标/文字底面离地的高度：远处屏幕像素换算出的世界尺寸很大，避免沉入地面。 */
      const groundLift = 3;
      // 页面侧（列表/搜索）悬停优先；没有页面悬停时使用画布内的悬停标记，
      // 这样鼠标/触屏悬停也能点亮图标框与文字底。
      const hoveredId = hoveredMarkerIdRef.current ?? hoveredMarkerId;

      const sorted = [...labelEntries].sort((left, right) => {
        // 页面侧（列表/搜索结果）悬停的条目优先排版：先占位，其它标签给它让位。
        const leftHovered = hoveredId !== null && left.markerId === hoveredId;
        const rightHovered = hoveredId !== null && right.markerId === hoveredId;
        if (leftHovered !== rightHovered) return leftHovered ? -1 : 1;
        if (left.focused !== right.focused) return left.focused ? -1 : 1;
        return right.priority - left.priority;
      });

      const overlaps = (left: LabelRect, right: LabelRect) =>
        left.left < right.right &&
        left.right > right.left &&
        left.top < right.bottom &&
        left.bottom > right.top;

      /** 显隐不再直接切换，而是设置目标状态由过渡函数做淡入淡出。 */
      const hideEntry = (set: LabelSpriteSet, visible: boolean) => {
        set.targetVisible = visible;
        if (!visible) {
          set.iconVisible = false;
          set.textVisible = false;
          if (set.iconHoverFrame) set.iconHoverFrame.visible = false;
        }
      };

      for (const entry of sorted) {
        const set = labelSprites.get(entry.id);
        if (!set) continue;
        // 悬停框每帧先隐藏，只有真正悬停且图标可用时再显示。
        if (set.iconHoverFrame) set.iconHoverFrame.visible = false;
        const hoveredEntry = hoveredId !== null && entry.markerId === hoveredId;
        // 默认可见，碰撞/离屏/文字被抑制时再逐个关掉。
        set.targetVisible = true;
        set.iconVisible = false;
        set.textVisible = false;
        projectedLabel.set(entry.world[0], entry.world[1], entry.world[2]).project(camera);
        const behind = projectedLabel.z < -1 || projectedLabel.z > 1;
        const screenX = (projectedLabel.x * 0.5 + 0.5) * width;
        const anchorY = (-projectedLabel.y * 0.5 + 0.5) * height;
        const offscreen =
          behind ||
          screenX < -220 ||
          screenX > width + 220 ||
          anchorY < -160 ||
          anchorY > height + 160;
        if (offscreen) {
          hideEntry(set, false);
          if (entry.groupKey) groupBlocked.add(entry.groupKey);
          continue;
        }
        const depth = Math.max(1, viewDepth(entry.world[0], entry.world[1], entry.world[2]));
        const hasIcon = Boolean(entry.icon);
        const iconReady = Boolean(
          set.iconMain && (set.iconMain.material as THREE.SpriteMaterial).map,
        );
        const iconScreenSize = entry.icon?.screenSize ?? 0;
        const iconWidthPx = (() => {
          if (!hasIcon) return 0;
          if (entry.icon?.kind === 'image' && entry.icon.url) {
            const cached = requestIconTexture(entry.icon.url);
            return cached ? cached.aspect * iconScreenSize : iconScreenSize;
          }
          const asset = getIconAsset(entry);
          return asset ? asset.aspect * iconScreenSize : iconScreenSize;
        })();
        const iconWorldHeight = iconReady ? worldHeightForPixels(depth, iconScreenSize) : 0;
        const iconScaleWidth =
          iconWorldHeight * (iconScreenSize > 0 ? iconWidthPx / iconScreenSize : 1);
        for (const iconSprite of [set.iconMain, set.iconGhost]) {
          if (!iconSprite) continue;
          iconSprite.scale.set(iconScaleWidth, iconWorldHeight, 1);
        }
        set.iconVisible = iconReady;
        // POI 图标按屏幕像素抬升：中心抬高半个图标高度，底边始终落在锚点上，
        // 远近图标都不会因为固定世界高度而在远处沉进地面。
        set.desiredIcon = [
          entry.world[0],
          entry.world[1] + groundLift + (set.iconCentered ? iconWorldHeight / 2 : 0),
          entry.world[2],
        ];
        // 悬停时把图标提到最前并关闭深度测试，避免被体块边缘裁掉。
        if (set.iconMain) {
          const material = set.iconMain.material as THREE.SpriteMaterial;
          material.depthTest = !(hoveredEntry && iconReady);
          set.iconMain.renderOrder = hoveredEntry && iconReady ? 14 : 12;
        }
        if (hoveredEntry && iconReady && set.iconHoverFrame) {
          // 只记录外扩量；具体锚点/缩放由过渡循环直接复刻图标精灵，避免任何独立换算误差。
          set.hoverFramePad = worldHeightForPixels(depth, 9);
          set.iconHoverFrame.visible = true;
        }

        const showText = Boolean(entry.text) && !entry.suppressText;
        const textAsset = showText && entry.text ? getTextAsset(entry, set.textHovered) : null;
        if (!textAsset || !set.textMain || !set.textGhost || (hasIcon && !iconReady)) {
          // 纯图标标签：玩家标记不参与碰撞，其余图标过密时整项隐藏（与 2D 默认行为一致）。
          if (entry.ignoreCollision) continue;
          if (!iconReady) continue;
          const iconRect: LabelRect = {
            left: screenX - iconWidthPx / 2 - 2,
            right: screenX + iconWidthPx / 2 + 2,
            top: anchorY - iconScreenSize,
            bottom: anchorY,
          };
          if (entry.groupKey) {
            const rects = groupRects.get(entry.groupKey) ?? [];
            rects.push(iconRect);
            groupRects.set(entry.groupKey, rects);
            continue;
          }
          const collides =
            iconRect.left < 2 ||
            iconRect.right > width - 2 ||
            iconRect.top < 2 ||
            iconRect.bottom > height - 2 ||
            accepted.some((other) => overlaps(iconRect, other));
          if (collides && !entry.focused && !entry.forceText && !hoveredEntry) {
            hideEntry(set, false);
          } else {
            accepted.push(iconRect);
            acceptedMeta.push({
              markerId: entry.markerId,
              isRoadName: false,
              centerX: (iconRect.left + iconRect.right) / 2,
              centerY: (iconRect.top + iconRect.bottom) / 2,
              rect: iconRect,
            });
          }
          continue;
        }

        const textScreenHeight = textAsset.screenHeight;
        const textWidthPx = textAsset.aspect * textScreenHeight;
        const textWorldHeight = worldHeightForPixels(depth, textScreenHeight);
        const iconHeightPx = iconReady ? iconScreenSize : 0;
        // 图标和文字必须同显同隐：图标未就绪/被隐藏时文字不单独出现、也不预留图标偏移。
        const hasVisibleIcon = hasIcon && iconReady;
        const textLeftOffsetPx = hasVisibleIcon
          ? iconWidthPx / 2 + ICON_TEXT_GAP
          : -textWidthPx / 2;
        const textWorldOffset = worldHeightForPixels(depth, textLeftOffsetPx);
        // 文字与图标一起抬升：图标+文字以图标中心对齐；纯文字标签也做较轻的
        // 屏幕像素抬升（4px），避免远处文字贴地/沉入地面。
        const textOnlyLiftPx = 4;
        const textOnlyLiftWorld = worldHeightForPixels(depth, textOnlyLiftPx);
        const textWorldY =
          entry.world[1] + groundLift + (hasVisibleIcon ? iconWorldHeight / 2 : textOnlyLiftWorld);
        for (const sprite of [set.textMain, set.textGhost]) {
          sprite.scale.set(textWorldHeight * textAsset.aspect, textWorldHeight, 1);
        }
        set.textVisible = true;
        set.desiredText = [
          entry.world[0] + CAMERA_RIGHT.x * textWorldOffset,
          textWorldY,
          entry.world[2] + CAMERA_RIGHT.z * textWorldOffset,
        ];
        const textLeft = screenX + textLeftOffsetPx;
        const textCenterY = hasVisibleIcon ? anchorY - iconHeightPx / 2 : anchorY - textOnlyLiftPx;
        const iconTop = hasVisibleIcon
          ? anchorY - iconHeightPx
          : textCenterY - textScreenHeight / 2;
        const iconBottom = hasVisibleIcon ? anchorY : textCenterY + textScreenHeight / 2;
        const rect: LabelRect = {
          left:
            (hasIcon && iconReady ? Math.min(screenX - iconWidthPx / 2, textLeft) : textLeft) - 2,
          right:
            (hasIcon && iconReady
              ? Math.max(screenX + iconWidthPx / 2, textLeft + textWidthPx)
              : textLeft + textWidthPx) + 2,
          top: Math.min(iconTop, textCenterY - textScreenHeight / 2) - 2,
          bottom: Math.max(iconBottom, textCenterY + textScreenHeight / 2) + 2,
        };
        if (entry.ignoreCollision) {
          // 玩家标记：文字层（若有）始终显示，也不占用其它标签的空间。
          set.textVisible = true;
          continue;
        }
        if (entry.groupKey) {
          const rects = groupRects.get(entry.groupKey) ?? [];
          rects.push(rect);
          groupRects.set(entry.groupKey, rects);
          if (entry.forceVisible || hoveredEntry) forcedGroups.add(entry.groupKey);
          continue;
        }
        const outOfBounds =
          rect.left < 2 || rect.right > width - 2 || rect.top < 2 || rect.bottom > height - 2;
        const collides =
          outOfBounds ||
          (!(entry.forceVisible || hoveredEntry) &&
            accepted.some((other) => overlaps(rect, other)));
        if (collides && !entry.focused && !entry.forceText && !hoveredEntry) {
          hideEntry(set, false);
        } else {
          hideEntry(set, true);
          accepted.push(rect);
          acceptedMeta.push({
            markerId: entry.markerId,
            isRoadName: false,
            centerX: (rect.left + rect.right) / 2,
            centerY: (rect.top + rect.bottom) / 2,
            rect,
          });
        }
      }

      // 逐字道路名 / 线路名：整组一起显隐；道路名还要满足「同一条路的两个路名标签之间
      // 必须夹着其它 POI 标签（其它道路标签、同一条路的编号等都算）」的规则：
      // 不满足时只保留离屏幕中心更近的那个，并把让出的空间重新分配给之前被挤掉的道路标签组。
      const roadMarkerIds = new Set(roadMarkersRef.current.map((marker) => marker.id));
      const groupInfos = [...groupRects.entries()]
        .map(([groupKey, rects]) => {
          const union = rects.reduce<LabelRect>(
            (total, rect) => ({
              left: Math.min(total.left, rect.left),
              right: Math.max(total.right, rect.right),
              top: Math.min(total.top, rect.top),
              bottom: Math.max(total.bottom, rect.bottom),
            }),
            { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity },
          );
          const owner = labelEntries.find((entry) => entry.groupKey === groupKey);
          const centerX = (union.left + union.right) / 2;
          const centerY = (union.top + union.bottom) / 2;
          return {
            groupKey,
            union,
            markerId: owner?.markerId ?? '',
            isRoadName: Boolean(owner?.text) && roadMarkerIds.has(owner?.markerId ?? ''),
            centerX,
            centerY,
            centerDistance: Math.hypot(centerX - width / 2, centerY - height / 2),
            blocked: false,
          };
        })
        .sort((left, right) => left.centerDistance - right.centerDistance);
      const setGroupVisible = (groupKey: string, visible: boolean) => {
        for (const entry of labelEntries) {
          if (entry.groupKey !== groupKey) continue;
          const set = labelSprites.get(entry.id);
          if (set) hideEntry(set, visible);
        }
      };
      const unionOutOfBounds = (union: LabelRect) =>
        union.right < -20 ||
        union.left > width + 20 ||
        union.bottom < -20 ||
        union.top > height + 20;
      const groupIsBlocked = (info: (typeof groupInfos)[number]) => {
        if (unionOutOfBounds(info.union)) return true;
        if (forcedGroups.has(info.groupKey)) return false;
        return (
          groupBlocked.has(info.groupKey) ||
          info.union.left < 2 ||
          info.union.right > width - 2 ||
          info.union.top < 2 ||
          info.union.bottom > height - 2 ||
          accepted.some((other) => overlaps(info.union, other))
        );
      };
      /** 两个路名标签之间是否夹着其它已接受的标签（排除同一条路的另一个路名标签本身）。 */
      const hasInterveningLabel = (
        previous: { centerX: number; centerY: number },
        current: { centerX: number; centerY: number },
        markerId: string,
      ) =>
        acceptedMeta.some((meta) => {
          if (meta.isRoadName && meta.markerId === markerId) return false;
          return (
            meta.centerX >= Math.min(previous.centerX, current.centerX) - 40 &&
            meta.centerX <= Math.max(previous.centerX, current.centerX) + 40 &&
            meta.centerY >= Math.min(previous.centerY, current.centerY) - 40 &&
            meta.centerY <= Math.max(previous.centerY, current.centerY) + 40
          );
        });
      const visibleRoadNames = new Map<string, { centerX: number; centerY: number }>();
      for (const info of groupInfos) {
        let blocked = groupIsBlocked(info);
        if (
          !blocked &&
          info.isRoadName &&
          visibleRoadNames.has(info.markerId) &&
          !hasInterveningLabel(visibleRoadNames.get(info.markerId)!, info, info.markerId)
        ) {
          // 同一条路的两个路名之间没有其它标签：隐藏离屏幕中心更远的这个。
          blocked = true;
        }
        if (blocked) {
          setGroupVisible(info.groupKey, false);
          info.blocked = true;
          continue;
        }
        setGroupVisible(info.groupKey, true);
        accepted.push(info.union);
        acceptedMeta.push({
          markerId: info.markerId,
          isRoadName: info.isRoadName,
          centerX: info.centerX,
          centerY: info.centerY,
          rect: info.union,
        });
        if (info.isRoadName && !visibleRoadNames.has(info.markerId)) {
          visibleRoadNames.set(info.markerId, { centerX: info.centerX, centerY: info.centerY });
        }
      }
      // 让出空间后重算：之前被碰撞挤掉的道路标签组，如果现在放得下就补显出来。
      for (let pass = 0; pass < 3; pass += 1) {
        let changed = false;
        for (const info of groupInfos) {
          if (!info.blocked) continue;
          if (groupIsBlocked(info)) continue;
          if (
            info.isRoadName &&
            visibleRoadNames.has(info.markerId) &&
            !hasInterveningLabel(visibleRoadNames.get(info.markerId)!, info, info.markerId)
          ) {
            continue;
          }
          setGroupVisible(info.groupKey, true);
          accepted.push(info.union);
          acceptedMeta.push({
            markerId: info.markerId,
            isRoadName: info.isRoadName,
            centerX: info.centerX,
            centerY: info.centerY,
            rect: info.union,
          });
          if (info.isRoadName && !visibleRoadNames.has(info.markerId)) {
            visibleRoadNames.set(info.markerId, { centerX: info.centerX, centerY: info.centerY });
          }
          info.blocked = false;
          changed = true;
        }
        if (!changed) break;
      }

      // 过渡：标签显隐做淡入淡出，锚点位置变化做平滑跟随；减少动态效果时立即生效。
      const reducedMotion =
        document.documentElement.dataset.motion === 'reduced' ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const alphaK = reducedMotion ? 1 : 1 - Math.exp(-dt * 16);
      const positionK = reducedMotion ? 1 : 1 - Math.exp(-dt * 12);
      for (const [id, set] of labelSprites) {
        const target = set.retired ? 0 : set.targetVisible ? 1 : 0;
        set.alpha += (target - set.alpha) * alphaK;
        if (set.alpha < 0.02 && target === 0) {
          set.alpha = 0;
          if (set.retired) {
            disposeLabelSet(set);
            labelSprites.delete(id);
            continue;
          }
        }
        if (set.alpha > 0.985) set.alpha = 1;
        set.displayIcon.x += (set.desiredIcon[0] - set.displayIcon.x) * positionK;
        set.displayIcon.y += (set.desiredIcon[1] - set.displayIcon.y) * positionK;
        set.displayIcon.z += (set.desiredIcon[2] - set.displayIcon.z) * positionK;
        set.displayText.x += (set.desiredText[0] - set.displayText.x) * positionK;
        set.displayText.y += (set.desiredText[1] - set.displayText.y) * positionK;
        set.displayText.z += (set.desiredText[2] - set.displayText.z) * positionK;
        const dimmed = Boolean(set.entry.dimmed);
        const iconHasMap = Boolean(
          (set.iconMain?.material as THREE.SpriteMaterial | undefined)?.map,
        );
        const textHasMap = Boolean(
          (set.textMain?.material as THREE.SpriteMaterial | undefined)?.map,
        );
        for (const iconSprite of [set.iconMain, set.iconGhost]) {
          if (!iconSprite) continue;
          iconSprite.position.copy(set.displayIcon);
          const material = iconSprite.material as THREE.SpriteMaterial;
          const isGhost = iconSprite === set.iconGhost;
          material.opacity = (isGhost ? (dimmed ? 0.14 : 0.32) : dimmed ? 0.4 : 1) * set.alpha;
          iconSprite.visible = set.alpha > 0.015 && set.iconVisible && iconHasMap;
        }
        // 悬停框严格复用图标的同一世界锚点与缩放：POI 图标本身已中心对齐锚点，
        // 这里只需把外扩后的框同样居中，避免透视产生径向偏移。
        if (set.iconHoverFrame?.visible && set.iconMain) {
          set.iconHoverFrame.position.copy(set.iconMain.position);
          if (!set.iconCentered) set.iconHoverFrame.position.y += set.iconMain.scale.y / 2;
          set.iconHoverFrame.center.set(0.5, 0.5);
          set.iconHoverFrame.scale.set(
            set.iconMain.scale.x + set.hoverFramePad,
            set.iconMain.scale.y + set.hoverFramePad,
            1,
          );
        }
        for (const textSprite of [set.textMain, set.textGhost]) {
          if (!textSprite) continue;
          textSprite.position.copy(set.displayText);
          const material = textSprite.material as THREE.SpriteMaterial;
          const dimTextFactor = set.entry.dimText ? 0.55 : 1;
          material.opacity = (textSprite === set.textGhost ? 0.34 : 1) * set.alpha * dimTextFactor;
          textSprite.visible = set.alpha > 0.015 && set.textVisible && textHasMap;
        }
      }
    };

    // ------------------------- 悬停与拾取 -------------------------

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const setPointerFromEvent = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    };

    // 光标处的地面坐标：3D 渲染器接管指针事件后，页面 HUD 的「查看坐标」chip 依赖这里回报。
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const cursorWorldPoint = new THREE.Vector3();
    let lastCursorReportAt = 0;
    const reportCursorWorld = (clientX: number, clientY: number) => {
      const report = onCursorWorldChangeRef.current;
      if (!report) return;
      const now = performance.now();
      if (now - lastCursorReportAt < 60) return;
      lastCursorReportAt = now;
      setPointerFromEvent(clientX, clientY);
      raycaster.setFromCamera(pointer, camera);
      if (raycaster.ray.intersectPlane(groundPlane, cursorWorldPoint)) {
        report({ x: cursorWorldPoint.x, z: cursorWorldPoint.z });
      } else {
        report(null);
      }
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

    /**
     * 线性要素（道路 / 地铁线）悬停高亮：把对应路径重画一遍更粗的白色描边 + 强调色线。
     * 与标签悬停底色配合，让「悬停的是哪条线」一目了然（画布悬停与搜索列表悬停共用）。
     */
    const rebuildHoverLine = (markerId: string | null) => {
      disposeGroup(hoverLineGroup);
      if (!markerId) return;
      const worldPerPixel = Math.max(1e-6, worldPerPixelAtDepth(currentView.distance));
      const casingColor = new THREE.Color(isDarkTheme() ? 0xf8fafc : 0xffffff);
      const addHighlight = (
        coordinatesList: Array<Array<[number, number]>>,
        color: THREE.Color,
        ribbonWidth: number,
      ) => {
        const casingPositions: number[] = [];
        const casingColors: number[] = [];
        const positions: number[] = [];
        const colors: number[] = [];
        for (const coordinates of coordinatesList) {
          if (coordinates.length < 2) continue;
          pushRibbon(
            casingPositions,
            casingColors,
            coordinates,
            ribbonWidth + 7,
            casingColor,
            0.26,
          );
          pushRibbon(positions, colors, coordinates, ribbonWidth, color, 0.27);
        }
        const casing = buildLineMesh(casingPositions, casingColors, 0.9, 7);
        if (casing) hoverLineGroup.add(casing);
        const mesh = buildLineMesh(positions, colors, 0.98, 8);
        if (mesh) hoverLineGroup.add(mesh);
        // 被体块遮挡时淡显托底，保证悬停路径始终可见。
        const ghost = buildLineMesh(positions, colors, 0.32, 9, false);
        if (ghost) hoverLineGroup.add(ghost);
      };
      const hoveredRoad = roadMarkersRef.current.find((marker) => marker.id === markerId);
      if (hoveredRoad) {
        const coordinates = getRoadPathCoordinates(hoveredRoad);
        if (coordinates) {
          addHighlight(
            [coordinates],
            new THREE.Color(readThemeColor('--yct-color-accent', '#168F78')),
            Math.max(minRoadWorldWidth, 6 * worldPerPixel) + 6,
          );
        }
        return;
      }
      const hoveredTransit = transitLineMarkersRef.current.find((marker) => marker.id === markerId);
      if (!hoveredTransit) return;
      const coordinatesList: Array<Array<[number, number]>> = [];
      if (hoveredTransit.transitLineSegments && hoveredTransit.transitLineSegments.length > 0) {
        for (const segment of hoveredTransit.transitLineSegments) {
          coordinatesList.push(segment.coordinates);
        }
      } else if (
        hoveredTransit.geometry.type === 'MultiPoint' &&
        hoveredTransit.geometry.coordinates.length >= 2
      ) {
        coordinatesList.push(hoveredTransit.geometry.coordinates);
      }
      if (coordinatesList.length === 0) return;
      // 与选中线路同款：屏幕宽度夹在 8~26px，再按取景距离换算成世界宽度。
      const selectedPixels = Math.min(26, Math.max(8, (5 * 3.4) / worldPerPixel));
      addHighlight(
        coordinatesList,
        new THREE.Color(hoveredTransit.accentColor?.trim() || getMapAccentColor()),
        Math.max(10, selectedPixels * worldPerPixel),
      );
    };

    // 悬停：体块在 2D 选中色的基础上提亮为白色；选中态保留分类地图色。
    const highlightMarker = (markerId: string | null) => {
      if (markerId === hoveredMarkerId) return;
      if (hoveredMarkerId) {
        for (const mesh of meshesForMarker(hoveredMarkerId)) {
          const material = mesh.material as THREE.MeshBasicMaterial;
          if (mesh.userData.baseColor !== undefined) {
            material.color.setHex(mesh.userData.baseColor as number);
          } else {
            material.color.set(0xffffff);
          }
          if (mesh.userData.baseOpacity !== undefined) {
            material.opacity = mesh.userData.baseOpacity as number;
          }
        }
      }
      hoveredMarkerId = markerId;
      setLabelsHovered(markerId);
      rebuildHoverLine(markerId);
      canvas.style.cursor = markerId ? 'pointer' : '';
      if (!markerId) return;
      for (const mesh of meshesForMarker(markerId)) {
        const material = mesh.material as THREE.MeshBasicMaterial;
        if (mesh.userData.baseColor === undefined)
          mesh.userData.baseColor = material.color.getHex();
        if (mesh.userData.baseOpacity === undefined) mesh.userData.baseOpacity = material.opacity;
        // 顶点色材质：把 material.color 提到 1 以上等价于把整块提亮为白色。
        material.color.setRGB(3.2, 3.2, 3.2);
        material.opacity = Math.min(0.98, (mesh.userData.baseOpacity as number) + 0.14);
      }
    };

    /** 被碰撞隐藏（透明度淡出/不可见）的标签不应参与悬停与点击命中。 */
    const isLabelSpritePickable = (object: THREE.Object3D): boolean => {
      const sprite = object as THREE.Sprite;
      if (!sprite.visible) return false;
      const material = sprite.material as THREE.SpriteMaterial | undefined;
      return (
        Boolean(material?.visible) && Boolean(material?.map) && (material?.opacity ?? 0) > 0.06
      );
    };
    const pickableLabelSprites = () => labelGroup.children.filter(isLabelSpritePickable);

    const updateHover = (clientX: number, clientY: number) => {
      setPointerFromEvent(clientX, clientY);
      raycaster.setFromCamera(pointer, camera);
      const labelHit = raycaster.intersectObjects(pickableLabelSprites(), false)[0];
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
      // 页面侧列表悬停优先，避免画布 hover 把列表悬停的高亮清掉。
      highlightMarker(hoveredMarkerIdRef.current ?? markerId);
    };

    const pick = (clientX: number, clientY: number) => {
      picks += 1;
      lastPickId = null;
      setPointerFromEvent(clientX, clientY);
      raycaster.setFromCamera(pointer, camera);
      const labelHit = raycaster.intersectObjects(pickableLabelSprites(), false)[0];
      if (labelHit) {
        const labelMarkerId = labelHit.object.userData.markerId as string | undefined;
        const labelMarker = labelMarkerId ? markerByIdRef.current.get(labelMarkerId) : undefined;
        if (labelMarker) {
          lastPickId = labelMarker.id;
          const [x, z] = getMap3DMarkerCenter(labelMarker);
          targetRef.current = { x, z };
          onSelectMarkerRef.current(labelMarker);
        }
        return;
      }
      const hits = raycaster.intersectObjects(volumeGroup.children, false);
      let markerId = hits[0]?.object.userData.markerId as string | undefined;
      if (!markerId) {
        // 路网模式下的平面区域在 groundGroup 里，也要能点选。
        const groundHits = raycaster.intersectObjects(
          groundGroup.children.filter((child) => Boolean(child.userData.markerId)),
          false,
        );
        markerId = groundHits[0]?.object.userData.markerId as string | undefined;
      }
      if (!markerId) return;
      const marker = markerByIdRef.current.get(markerId);
      if (!marker) return;
      lastPickId = marker.id;
      const [x, z] = getMap3DMarkerCenter(marker);
      targetRef.current = { x, z };
      onSelectMarkerRef.current(marker);
    };

    // ------------------------- 指针 / 触摸 / 滚轮交互 -------------------------

    let dragging = false;
    let orbiting = false;
    let moved = 0;
    let lastX = 0;
    let lastY = 0;
    let pointerDowns = 0;
    let pointerUps = 0;
    let picks = 0;
    let lastPickId: string | null = null;
    const activePointers = new Map<number, { x: number; y: number; pointerType: string }>();
    let twoFingerState: {
      centerX: number;
      centerY: number;
      angle: number;
      distance: number;
    } | null = null;
    // 触屏交互：单指长按才触发 POI 详情，双指手势不触发；双指距离变化用于缩放。
    const LONG_PRESS_MS = 500;
    let longPressTimer: number | null = null;
    let longPressPointerId: number | null = null;
    let longPressFired = false;
    let longPressStartX = 0;
    let longPressStartY = 0;
    const cancelLongPress = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      longPressPointerId = null;
    };

    const beginTwoFingerState = () => {
      const points = [...activePointers.values()].filter((item) => item.pointerType === 'touch');
      if (points.length < 2) return;
      const first = points[0]!;
      const second = points[1]!;
      twoFingerState = {
        centerX: (first.x + second.x) / 2,
        centerY: (first.y + second.y) / 2,
        angle: Math.atan2(second.y - first.y, second.x - first.x),
        distance: Math.hypot(second.x - first.x, second.y - first.y),
      };
      dragging = false;
      orbiting = false;
      cancelLongPress();
    };

    const onPointerDown = (event: PointerEvent) => {
      pointerDowns += 1;
      activePointers.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
        pointerType: event.pointerType,
      });
      const touchCount = [...activePointers.values()].filter(
        (item) => item.pointerType === 'touch',
      ).length;
      if (touchCount >= 2) {
        beginTwoFingerState();
        activePointers.forEach((_, pointerId) => {
          try {
            canvas.setPointerCapture(pointerId);
          } catch {
            // 某些指针已被释放，忽略。
          }
        });
        return;
      }
      // 按住鼠标滚轮（中键）或 Shift + 左键拖动 = 环绕视角。
      if (event.button === 1 || (event.button === 0 && event.shiftKey)) {
        orbiting = true;
      } else if (event.button === 0) {
        dragging = true;
      } else {
        return;
      }
      moved = 0;
      lastX = event.clientX;
      lastY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
      event.preventDefault();
      // 触屏：单指长按 500ms 才触发 POI 详情，避免拖动/误触选中。
      if (event.pointerType === 'touch' && !flatMode && !orbiting) {
        cancelLongPress();
        longPressFired = false;
        longPressPointerId = event.pointerId;
        // 必须记录按下位置：pointermove 用它判断手指是否移动超过阈值。
        // 之前只存了局部变量 pressX/pressY，longPressStartX/Y 一直是 0，
        // 触屏上第一次 pointermove 就会被误判成「移动过远」而取消长按。
        longPressStartX = event.clientX;
        longPressStartY = event.clientY;
        const pressX = longPressStartX;
        const pressY = longPressStartY;
        longPressTimer = window.setTimeout(() => {
          longPressTimer = null;
          if (longPressPointerId !== event.pointerId) return;
          // 长按期间手指移动超过阈值就当作拖动，不进入详情。
          if (moved > 8) return;
          longPressFired = true;
          pick(pressX, pressY);
        }, LONG_PRESS_MS);
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (
        longPressTimer !== null &&
        Math.hypot(event.clientX - longPressStartX, event.clientY - longPressStartY) > 8
      ) {
        cancelLongPress();
      }
      activePointers.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
        pointerType: event.pointerType,
      });
      const touchPointers = [...activePointers.values()].filter(
        (item) => item.pointerType === 'touch',
      );
      if (touchPointers.length >= 2) {
        if (!twoFingerState) beginTwoFingerState();
        if (!twoFingerState) return;
        const first = touchPointers[0]!;
        const second = touchPointers[1]!;
        const centerX = (first.x + second.x) / 2;
        const centerY = (first.y + second.y) / 2;
        const angle = Math.atan2(second.y - first.y, second.x - first.x);
        const deltaY = centerY - twoFingerState.centerY;
        const currentDistance = Math.hypot(second.x - first.x, second.y - first.y);
        // 双指距离变化 = 缩放：张开手指放大、捏合缩小。
        if (currentDistance > 12 && twoFingerState.distance > 12) {
          const ratio = twoFingerState.distance / currentDistance;
          if (Number.isFinite(ratio) && ratio > 0) {
            applyZoomLog(Math.log(Math.max(0.85, Math.min(1.18, ratio))));
          }
        }
        let deltaAngle = ((angle - twoFingerState.angle) * 180) / Math.PI;
        if (deltaAngle > 180) deltaAngle -= 360;
        if (deltaAngle < -180) deltaAngle += 360;
        twoFingerState = { centerX, centerY, angle, distance: currentDistance };
        // 双指上下移动调俯仰，双指旋转调朝向；平视模式下向上滑动可进入 3D。
        applyPitchInput(-deltaY * 0.25);
        if (!flatMode) headingRef.current = (headingRef.current + deltaAngle) % 360;
        event.preventDefault();
        return;
      }
      if (!dragging && !orbiting) {
        if (event.pointerType === 'mouse') reportCursorWorld(event.clientX, event.clientY);
        updateHover(event.clientX, event.clientY);
        return;
      }
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      if (orbiting && !flatMode) {
        headingRef.current = (headingRef.current + dx * 0.35 + 360) % 360;
        applyPitchInput(-dy * 0.28);
        return;
      }
      // 平视模式下按住滚轮/Shift+左键向上拖动 = 降低俯仰角进入 3D（带触发行程）。
      if (orbiting && flatMode) {
        applyPitchDelta(-dy * 0.28);
        return;
      }
      const worldPerPixel = worldPerPixelAtDepth(distanceRef.current);
      const headingRadians = (headingRef.current * Math.PI) / 180;
      const rightX = Math.cos(headingRadians);
      const rightZ = -Math.sin(headingRadians);
      const forwardX = -Math.sin(headingRadians);
      const forwardZ = -Math.cos(headingRadians);
      targetRef.current = {
        x: targetRef.current.x - (dx * rightX - dy * forwardX) * worldPerPixel,
        z: targetRef.current.z - (dx * rightZ - dy * forwardZ) * worldPerPixel,
      };
      // 平移后画面内容分布已变，旧的构图补偿不再适用，把当前视角收为用户基准。
      resetFramingAssist();
    };

    const onPointerUp = (event: PointerEvent) => {
      pointerUps += 1;
      activePointers.delete(event.pointerId);
      const remainingTouches = [...activePointers.values()].filter(
        (item) => item.pointerType === 'touch',
      ).length;
      if (remainingTouches < 2) twoFingerState = null;
      // 触屏只认单指长按；鼠标保留点击选中。
      const wasTouch = event.pointerType === 'touch';
      const wasClick = !orbiting && !wasTouch && moved < 5 && !longPressFired;
      if (wasTouch) {
        cancelLongPress();
        if (longPressFired) {
          longPressFired = false;
          event.preventDefault();
        }
      }
      dragging = false;
      orbiting = false;
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
      if (wasClick && event.button === 0) pick(event.clientX, event.clientY);
    };

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      // 滚轮向上（deltaY<0）拉近；向下拉远。构图联动由 applyZoomLog 统一处理。
      applyZoomLog(event.deltaY * 0.0012);
    };
    const onAuxClick = (event: MouseEvent) => {
      if (event.button === 1) event.preventDefault();
    };
    const onContextMenu = (event: MouseEvent) => event.preventDefault();
    const onPointerLeave = () => {
      onCursorWorldChangeRef.current?.(null);
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('auxclick', onAuxClick);
    canvas.addEventListener('contextmenu', onContextMenu);

    // ------------------------- 主题切换 -------------------------

    let lastSkySignature = '';
    let lastSkyPhaseCheckAt = 0;
    /**
     * 只更新天空配色与雾色（主题或时段变化时调用）。
     * 天空穹顶的渐变完全由 shader 按视线方向计算，这里只改「颜色」不重建纹理，
     * 因此换色后任意视角、宽高比下都立即正确。
     */
    const applySky = () => {
      const dark = isDarkTheme();
      // 主题优先：浅色模式夜间按 dusk 呈现，暗色模式保持夜间/暗色调。
      const phase = resolveThemedSkyPhase(resolveSkyPhase(), dark);
      const palette = getSkyPalette(phase, dark);
      skyUniforms.topColor.value.set(palette.top);
      skyUniforms.midColor.value.set(palette.mid);
      // 地平线色 = 远景雾色：天空在地平线处的输出与地面雾化后的颜色严格相等。
      skyHorizonColor.set(palette.horizon);
      skyUniforms.horizonColor.value.copy(skyHorizonColor);
      // 清屏色兜底（穹顶会覆盖整个视口），几何体缺口处也保持地平线色。
      scene.background = skyHorizonColor.clone();
      lastSkySignature = `${phase}|${dark}`;
      applyFog();
    };

    const applyTheme = () => {
      applySky();
      // 地面底板取主题地图底色（与楼体体块配色一致），不随天空染色：
      // 近处保持地图底色，远处由雾逐渐过渡到地平线色。
      const dark = isDarkTheme();
      const baseMaterial = basePlane.material as THREE.MeshBasicMaterial;
      baseMaterial.color.setHex(
        browseModeRef.current === 'satellite'
          ? dark
            ? 0x101517
            : 0xeef2f3
          : dark
            ? 0x171d1e
            : 0xe6ebec,
      );
      // 瓦片未加载（或瓦片源不可用）时，地面底板仍要兜底，避免整个场景悬空。
      basePlane.visible = true;
      invalidateAllTextureCaches();
    };
    /**
     * 远景雾：颜色恒等于天空地平线色，任意视角下地面在到达几何地平线之前都已被完全
     * 染成同一颜色，所以天空与地面交界处不会出现硬边/亮线；near/far 随相机距离与
     * 俯仰角缩放，低俯仰时饱和带足够宽，近处体块/地面仍然清晰。
     */
    const applyFog = () => {
      const fog = scene.fog instanceof THREE.Fog ? scene.fog : new THREE.Fog(0x000000, 1, 2);
      scene.fog = fog;
      fog.color.copy(skyHorizonColor);
      const horizonFactor = getHorizonFactor();
      fog.near = currentView.distance * 1.15;
      // far 保持在远裁剪面以内：远裁剪处地面已完全变成地平线色，裁切线不可见。
      fog.far = Math.min(
        currentView.distance * (1.9 + 1.1 * (horizonFactor - 1)),
        camera.far * 0.72,
      );
    };
    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-color-scheme'],
    });

    // ------------------------- 各层重建 / 对外 API -------------------------

    const applyMode = () => {
      applyTheme();
      if (browseModeRef.current === 'satellite') {
        refreshTiles(true);
      } else {
        buildRoadGround();
      }
      buildLines();
      buildVolumes();
      refreshLabels(true);
    };

    const rebuildRoute = () => {
      // 先取景再建线：线宽按取景后的距离换算屏幕像素，长路线在总览视角也能保持足够醒目。
      fitRoute();
      buildRoute();
      refreshLabels(true);
    };

    /** /map 侧栏等浮层占用的安全区（CSS 像素），取景时按可用区域计算。 */
    const getSafeViewport = () => {
      const inset = safeInsetRef.current;
      const left = Math.max(0, inset?.left ?? 0);
      const right = Math.max(0, inset?.right ?? 0);
      const top = Math.max(0, inset?.top ?? 0);
      const bottom = Math.max(0, inset?.bottom ?? 0);
      return {
        availableWidth: Math.max(240, width - left - right),
        availableHeight: Math.max(240, height - top - bottom),
        /** 安全区中心相对画布中心的水平像素偏移（正值表示安全区偏右）。 */
        centerOffsetX: (left - right) / 2,
      };
    };

    /** 把世界坐标范围居中到安全区：相机 target 沿相机右向量反向偏移。 */
    const setCameraTargetForBounds = (centerX: number, centerZ: number, distance: number): void => {
      const { centerOffsetX } = getSafeViewport();
      const rightX = Math.cos((headingRef.current * Math.PI) / 180);
      const rightZ = -Math.sin((headingRef.current * Math.PI) / 180);
      const offsetWorld = centerOffsetX * worldPerPixelAtDepth(distance);
      targetRef.current = {
        x: centerX - rightX * offsetWorld,
        z: centerZ - rightZ * offsetWorld,
      };
    };

    /** 相机距离：让给定地面范围完整落在安全区（视口内留边距）。 */
    const fitDistanceForGroundBounds = (
      minX: number,
      maxX: number,
      minZ: number,
      maxZ: number,
      padding: number,
      objectHeight = 0,
    ): number => {
      const tanVertical = Math.tan((cameraFov * Math.PI) / 360);
      const { availableWidth, availableHeight } = getSafeViewport();
      // 体块高度也会占用屏幕竖直空间：把高度折算进纵向范围，避免高层体块溢出安全区。
      const depth = Math.max(120, maxZ - minZ) + Math.max(0, objectHeight) * 2.1;
      const horizontal = Math.max(120, maxX - minX);
      // 世界单位投影到屏幕像素的统一比例：height / (2 * distance * tanV)。
      const scale = Math.max(1, height);
      const distanceByDepth = (depth * scale * padding) / (2 * tanVertical * availableHeight);
      const distanceByWidth = (horizontal * scale * padding) / (2 * tanVertical * availableWidth);
      return Math.max(180, Math.min(30000, Math.max(distanceByDepth, distanceByWidth)));
    };

    /** 体块选中取景探针：按当前俯仰角/朝向/动态锚点精确投影体块包围盒。 */
    const volumeFitCamera = new THREE.PerspectiveCamera(cameraFov, 1, 5, 120000);
    const volumeFitForward = new THREE.Vector3();
    const volumeFitRight = new THREE.Vector3();
    const volumeFitSideUp = new THREE.Vector3();
    const volumeFitLookTarget = new THREE.Vector3();
    const volumeFitCorner = new THREE.Vector3();
    /**
     * 选中体块「不溢出画面」的最大放大倍数（等价于最小相机距离）：
     * 用当前俯仰角、朝向和随俯仰角变化的锚点重建探针相机，把体块包围盒（地面范围 × 高度）
     * 的 8 个角投影到安全区，迭代逼近「刚好完整显示」的距离。
     */
    const fitDistanceForVolumeBounds = (
      bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
      objectHeight: number,
    ): number => {
      const inset = safeInsetRef.current;
      const marginLeft = Math.max(0, inset?.left ?? 0);
      const marginTop = Math.max(0, inset?.top ?? 0);
      const marginRight = Math.max(marginLeft + 160, width - Math.max(0, inset?.right ?? 0));
      const marginBottom = Math.max(marginTop + 160, height - Math.max(0, inset?.bottom ?? 0));
      const safeWidth = marginRight - marginLeft;
      const safeHeight = marginBottom - marginTop;
      // 安全区内再留 14% 内边距，避免贴边。
      const padX = safeWidth * 0.07;
      const padY = safeHeight * 0.07;
      const centerX = (bounds.minX + bounds.maxX) / 2;
      const centerZ = (bounds.minZ + bounds.maxZ) / 2;
      const pitch = Math.max(minPitch, Math.min(maxPitch, pitchRef.current));
      const pitchRadians = (pitch * Math.PI) / 180;
      const headingRadians = (headingRef.current * Math.PI) / 180;
      const anchorFraction = anchorScreenFractionForPitch(pitch);
      const anchorTilt = Math.atan(
        (1 - 2 * anchorFraction) * Math.tan((cameraFov * Math.PI) / 360),
      );
      const heightWorld = Math.max(8, objectHeight);
      const corners: THREE.Vector3[] = [];
      for (const x of [bounds.minX, bounds.maxX]) {
        for (const z of [bounds.minZ, bounds.maxZ]) {
          corners.push(new THREE.Vector3(x, 0, z), new THREE.Vector3(x, heightWorld, z));
        }
      }
      const evaluate = (distance: number): { fits: boolean; overflow: number } => {
        volumeFitCamera.aspect = width / Math.max(1, height);
        volumeFitCamera.updateProjectionMatrix();
        volumeFitCamera.position.set(
          centerX + distance * Math.cos(pitchRadians) * Math.sin(headingRadians),
          distance * Math.sin(pitchRadians),
          centerZ + distance * Math.cos(pitchRadians) * Math.cos(headingRadians),
        );
        volumeFitCamera.up.set(0, 1, 0);
        // 与 updateCamera 完全一致：锚点视线再按动态锚点比例向上抬 anchorTilt。
        volumeFitForward
          .set(
            -Math.cos(pitchRadians) * Math.sin(headingRadians),
            -Math.sin(pitchRadians),
            -Math.cos(pitchRadians) * Math.cos(headingRadians),
          )
          .normalize();
        volumeFitRight.crossVectors(volumeFitForward, worldUp).normalize();
        volumeFitSideUp.crossVectors(volumeFitRight, volumeFitForward).normalize();
        volumeFitLookTarget
          .copy(volumeFitForward)
          .multiplyScalar(Math.cos(anchorTilt))
          .addScaledVector(volumeFitSideUp, Math.sin(anchorTilt))
          .multiplyScalar(distance)
          .add(volumeFitCamera.position);
        volumeFitCamera.lookAt(volumeFitLookTarget);
        volumeFitCamera.updateMatrixWorld();
        let overflow = -Infinity;
        for (const corner of corners) {
          volumeFitCorner.copy(corner).project(volumeFitCamera);
          if (volumeFitCorner.z < -1 || volumeFitCorner.z > 1) {
            overflow = Math.max(overflow, 1000);
            continue;
          }
          const screenX = (volumeFitCorner.x * 0.5 + 0.5) * width;
          const screenY = (-volumeFitCorner.y * 0.5 + 0.5) * height;
          overflow = Math.max(
            overflow,
            marginLeft + padX - screenX,
            screenX - (marginRight - padX),
            marginTop + padY - screenY,
            screenY - (marginBottom - padY),
          );
        }
        return { fits: overflow <= 0, overflow };
      };
      // 达标就继续放大一点，溢出就按溢出比例拉远，逼近「刚好不溢出」的距离。
      let distance = Math.max(220, Math.min(30000, distanceRef.current));
      for (let iteration = 0; iteration < 12; iteration += 1) {
        const { fits, overflow } = evaluate(distance);
        if (fits) {
          const closer = distance * 0.84;
          if (closer < 220) break;
          distance = closer;
          continue;
        }
        distance *= 1 + Math.min(0.7, Math.max(0.05, overflow / Math.max(160, safeHeight)));
        if (distance >= 30000) return 30000;
      }
      return Math.max(220, Math.min(30000, distance));
    };

    /** 路线规划结果变化时把相机取景到整条路线上。 */
    const fitRoute = () => {
      const plan = routePlanRef.current;
      if (!plan) return;
      const coordinates: Array<[number, number]> = [];
      for (const segment of plan.segments) coordinates.push(...segment.coordinates);
      if (plan.origin) coordinates.push(plan.origin.coordinates);
      if (plan.destination) coordinates.push(plan.destination.coordinates);
      if (coordinates.length === 0) return;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const [x, z] of coordinates) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      const distance = fitDistanceForGroundBounds(minX, maxX, minZ, maxZ, 1.55);
      distanceRef.current = distance;
      setCameraTargetForBounds((minX + maxX) / 2, (minZ + maxZ) / 2, distance);
      // 展示路线规划结果时用最大俯仰角 + 正北朝向；之后用户自行调整不再强制。
      if (!flatMode) {
        pitchRef.current = maxPitch;
        headingRef.current = 0;
      }
      resetFramingAssist();
    };

    /** 标记几何在平面上的包围盒（体块选中取景用）。 */ const getMarkerGroundBounds = (
      marker: MapMarker,
    ): { minX: number; maxX: number; minZ: number; maxZ: number } | null => {
      const points: Array<[number, number]> = [];
      const geometry = marker.geometry;
      if (geometry.type === 'Point') {
        points.push(geometry.coordinates);
      } else if (geometry.type === 'MultiPoint' || geometry.type === 'LineString') {
        points.push(...geometry.coordinates);
      } else if (geometry.type === 'Rectangle') {
        points.push(
          [geometry.bounds.minX, geometry.bounds.minZ],
          [geometry.bounds.maxX, geometry.bounds.maxZ],
        );
      } else if (geometry.type === 'MultiRectangle') {
        for (const bounds of geometry.rectangles) {
          points.push([bounds.minX, bounds.minZ], [bounds.maxX, bounds.maxZ]);
        }
      } else if (geometry.type === 'Polygon') {
        for (const ring of geometry.coordinates) points.push(...ring);
      } else {
        for (const polygon of geometry.coordinates) {
          for (const ring of polygon) points.push(...ring);
        }
      }
      if (points.length === 0) return null;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const [x, z] of points) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      return { minX, maxX, minZ, maxZ };
    };

    /**
     * 选中取景：只在「选中项变化」或「选中项位置变化」（玩家）时触发。
     * 体块/院落按占地范围取景并适当压低俯仰角，点状 POI 放大到固定舒适距离。
     */
    const fitMarker = (marker: MapMarker) => {
      const transitLine = transitLineMarkersRef.current.find((item) => item.id === marker.id);
      if (transitLine) {
        const coordinates =
          transitLine.transitLineSegments?.flatMap((segment) => segment.coordinates) ??
          (transitLine.geometry.type === 'MultiPoint' ? transitLine.geometry.coordinates : []);
        if (coordinates.length > 1) {
          const bounds = getMarkerGroundBounds({
            ...transitLine,
            geometry: { type: 'MultiPoint', coordinates },
          } as MapMarker);
          if (bounds) {
            const distance = fitDistanceForGroundBounds(
              bounds.minX,
              bounds.maxX,
              bounds.minZ,
              bounds.maxZ,
              1.32,
            );
            distanceRef.current = distance;
            setCameraTargetForBounds(
              (bounds.minX + bounds.maxX) / 2,
              (bounds.minZ + bounds.maxZ) / 2,
              distance,
            );
            if (!flatMode && pitchRef.current > 66) pitchRef.current = 58;
            resetFramingAssist();
            return;
          }
        }
      }
      // 道路 POI：按整条道路范围取景，保证路名有足够空间完整显示。
      const focusedRoad = roadMarkersRef.current.find((item) => item.id === marker.id);
      if (focusedRoad) {
        const coordinates = getRoadPathCoordinates(focusedRoad);
        if (coordinates && coordinates.length > 1) {
          const bounds = getMarkerGroundBounds({
            ...focusedRoad,
            geometry: { type: 'MultiPoint', coordinates },
          } as MapMarker);
          if (bounds) {
            const distance = fitDistanceForGroundBounds(
              bounds.minX,
              bounds.maxX,
              bounds.minZ,
              bounds.maxZ,
              1.3,
            );
            distanceRef.current = distance;
            setCameraTargetForBounds(
              (bounds.minX + bounds.maxX) / 2,
              (bounds.minZ + bounds.maxZ) / 2,
              distance,
            );
            if (!flatMode && pitchRef.current > 70) pitchRef.current = 60;
            resetFramingAssist();
            return;
          }
        }
      }
      const center = getMap3DMarkerCenter(marker);
      const bounds = getMarkerGroundBounds(marker);
      const extent = bounds ? Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) : 0;
      if (extent > 30 && bounds) {
        // 体块/院落：把体块高度也算进取景范围，避免高层体块顶面超出安全区。
        const markerHeight = shapesRef.current
          .filter((shape) => shape.markerId === marker.id)
          .reduce((max, shape) => Math.max(max, shape.height * volumeHeightScale), 0);
        if (flatMode) {
          const distance = fitDistanceForGroundBounds(
            bounds.minX,
            bounds.maxX,
            bounds.minZ,
            bounds.maxZ,
            1.45,
            markerHeight,
          );
          distanceRef.current = distance;
        } else {
          // 3D 透视：按当前俯仰角 + 动态锚点，计算体块不溢出画面的最大放大倍数。
          if (pitchRef.current > 62) pitchRef.current = 58;
          distanceRef.current = fitDistanceForVolumeBounds(bounds, markerHeight);
        }
        setCameraTargetForBounds(center[0], center[1], distanceRef.current);
      } else {
        // 点状 POI：放大到能看清周边街区的距离；玩家 POI 位置会变化，同样走这里。
        const distance = marker.playerLocation ? 420 : 360;
        distanceRef.current = distance;
        setCameraTargetForBounds(center[0], center[1], distance);
        if (!flatMode && pitchRef.current > 72) pitchRef.current = 60;
      }
      resetFramingAssist();
    };

    // 选中项变化或选中项位置变化时触发取景（组件侧只负责派发，去重与取景在场景内完成）。
    let lastFocusFitKey = '';
    const focusFitHandler = (event: Event) => {
      const detail = (event as CustomEvent<{ markerId: string; key: string }>).detail;
      if (!detail || detail.key === lastFocusFitKey) return;
      const marker = markerByIdRef.current.get(detail.markerId);
      if (!marker) return;
      lastFocusFitKey = detail.key;
      fitMarker(marker);
    };
    container.addEventListener('yct:map3d-focus-fit', focusFitHandler);

    // 3D ↔ 2D 平视切换：页面切换时调整俯仰角并重建拍平后的地景。
    const flatChangeHandler = (event: Event) => {
      const detail = (event as CustomEvent<{ flat?: boolean }>).detail;
      const nextFlat = Boolean(detail?.flat);
      // 初始挂载时页面会派发一次当前状态，若与场景初始状态一致则不要覆盖取景/俯仰角。
      if (nextFlat === flatMode) return;
      applyFlatView(nextFlat);
    };
    container.addEventListener('yct:map3d-flat-change', flatChangeHandler);

    // 页面侧列表悬停同步：页面 hover 优先于画布 hover。
    let hoveredFromPage: string | null = null;
    const syncHoveredFromPage = () => {
      const markerId = hoveredMarkerIdRef.current;
      if (markerId === hoveredFromPage) return;
      hoveredFromPage = markerId;
      highlightMarker(hoveredMarkerIdRef.current ?? markerId);
    };
    const hoveredPageHandler = () => syncHoveredFromPage();
    container.addEventListener('yct:map3d-hover', hoveredPageHandler);
    syncHoveredFromPage();

    applyTheme();
    if (browseModeRef.current === 'satellite') {
      refreshTiles(true);
    } else {
      buildRoadGround();
    }
    buildLines();
    buildVolumes();
    buildRoute();
    refreshLabels(true);

    // 首次挂载时如果已经有选中项（深链/侧栏聚焦），先完成一次取景（此时监听已就绪）。
    const initialFocusedId = focusedMarkerIdRef.current;
    if (initialFocusedId) {
      const initialFocusedMarker = markerByIdRef.current.get(initialFocusedId);
      if (initialFocusedMarker) {
        fitMarker(initialFocusedMarker);
        // 取景距离变化后重画线要素，保证选中线路/路线按最终距离换算线宽。
        buildLines();
        buildRoute();
      }
    }

    // 开发调试：把标签/精灵状态挂到 window 上，便于无头浏览器核对 2D 对齐情况。
    if (process.env.NODE_ENV !== 'production') {
      (window as unknown as { __yctMap3d?: unknown }).__yctMap3d = {
        getLabelEntries: () => labelEntries,
        getSpriteCount: () => labelSprites.size,
        getMode: () => browseModeRef.current,
        getFocusedMarkerId: () => focusedMarkerIdRef.current,
        getGuideMarker: () => ({
          dotVisible: locationDot.visible,
          dotPosition: locationDot.position.toArray(),
          dotScale: locationDot.scale.toArray(),
        }),
        getRouteSpriteInfo: () =>
          labelEntries
            .filter((entry) => (entry.id || '').startsWith('route:'))
            .map((entry) => {
              const set = labelSprites.get(entry.id);
              return {
                id: entry.id,
                text: entry.text,
                textVisible: set?.textVisible ?? null,
                iconVisible: set?.iconVisible ?? null,
                iconMapId: set?.iconMain
                  ? ((set.iconMain.material as THREE.SpriteMaterial).map?.uuid ?? null)
                  : null,
                iconPosition: set?.iconMain ? set.iconMain.position.toArray() : null,
                iconScale: set?.iconMain ? set.iconMain.scale.toArray() : null,
              };
            }),
        getRouteStopDebug: () => {
          const plan = routePlanRef.current;
          const stopIds = plan?.stopMarkerIds ?? [];
          return {
            stopIds,
            resolved: stopIds.map((id) => {
              const marker = markerByIdRef.current.get(id);
              const point = pointMarkersRef.current.find((item) => item.id === id);
              return {
                id,
                inMarkers: Boolean(marker),
                inPoints: Boolean(point),
                category: marker?.categoryId ?? null,
                geometry: marker?.geometry.type ?? null,
                transitStatus: marker?.transitOperationStatus ?? null,
              };
            }),
            pointCount: pointMarkersRef.current.length,
          };
        },
        getEmphasisDebug: () => ({
          planActive: Boolean(emphasisState.current?.plan),
          stopIds: emphasisState.current?.plan?.stopMarkerIds ?? [],
          adjacent: [...(emphasisState.current?.routeAdjacentIds ?? [])],
        }),
        getSkyDebug: () => {
          const dark = isDarkTheme();
          const rawPhase = resolveSkyPhase();
          const phase = resolveThemedSkyPhase(rawPhase, dark);
          const fog = scene.fog instanceof THREE.Fog ? scene.fog : null;
          return {
            rawPhase,
            phase,
            dark,
            palette: getSkyPalette(phase, dark),
            horizonColor: `#${skyHorizonColor.getHexString()}`,
            fog: fog
              ? {
                  color: `#${fog.color.getHexString()}`,
                  near: fog.near,
                  far: fog.far,
                }
              : null,
            sun: getSkySunTimes(new Date()),
          };
        },
        getVolumeProgress: () => volumeProgress,
        getViewStats: () => ({
          farOut: farOutMode,
          groundVisible: groundGroup.visible,
          volumeVisible: volumeGroup.visible,
          span: 2 * currentView.distance * Math.tan((cameraFov * Math.PI) / 360),
          lineMeshes: lineGroup.children.length,
          routeMeshes: routeGroup.children.length,
        }),
        getDebugStats: () => ({ pointerDowns, pointerUps, picks, lastPickId }),
        /** 开发调试：当前显示悬停框的图标。 */
        getHoverFrameDebug: () =>
          [...labelSprites.values()]
            .filter((set) => set.iconHoverFrame?.visible)
            .map((set) => set.entry.markerId),
        /** 开发调试：标签重算节流状态。 */
        getLabelDebug: () => ({
          lastCamera: lastLabelCameraState,
          refreshCount: labelRefreshCount,
          entryCount: labelEntries.length,
        }),
        /** 开发调试：构图联动的空档与补偿状态。 */
        getFramingDebug: () => ({
          gap: computeFramingGap(pitchRef.current, distanceRef.current),
          pitch: pitchRef.current,
          distance: distanceRef.current,
          assistPitch: framingPitchAssist,
          assistZoom: framingZoomAssist,
          anchorFraction: anchorScreenFractionForPitch(pitchRef.current),
          gapShrinkThreshold: FRAMING_GAP_SHRINK,
          gapEnlargeThreshold: FRAMING_GAP_ENLARGE,
          probeCount: framingProbes.length,
          shapeCount: shapesRef.current.length,
          volumetricShapeCount: shapesRef.current.filter((shape) => shape.height > 0.5).length,
          volumeVisible: volumeGroup.visible,
          farOut: farOutMode,
        }),
        /** 开发调试：可视标签的屏幕坐标，便于无头浏览器核对点击/长按命中。 */
        getLabelScreenPositions: () =>
          labelEntries.flatMap((entry) => {
            const set = labelSprites.get(entry.id);
            if (!set || (!set.textVisible && !set.iconVisible)) return [];
            const projected = new THREE.Vector3(...entry.world).project(camera);
            if (projected.z < -1 || projected.z > 1) return [];
            return [
              {
                id: entry.id,
                markerId: entry.markerId,
                text: entry.text,
                hasIcon: Boolean(entry.icon),
                x: (projected.x * 0.5 + 0.5) * width,
                y: (-projected.y * 0.5 + 0.5) * height,
              },
            ];
          }),
        getSpriteStates: () =>
          [...labelSprites.entries()]
            .filter(([, set]) => set.entry.icon?.kind === 'avatar')
            .map(([id, set]) => ({
              id,
              iconVisible: set.iconMain?.visible ?? false,
              hasMap: Boolean((set.iconMain?.material as THREE.SpriteMaterial | undefined)?.map),
              ghostVisible: set.iconGhost?.visible ?? false,
              scale: set.iconMain ? set.iconMain.scale.toArray() : null,
              position: set.iconMain ? set.iconMain.position.toArray() : null,
            })),
        getGroupStats: () => ({
          ground: groundGroup.children.length,
          groundWithMap: groundGroup.children.filter((child) =>
            Boolean(
              (child as THREE.Mesh).material &&
              ((child as THREE.Mesh).material as THREE.MeshBasicMaterial).map,
            ),
          ).length,
          groundVisible: groundGroup.children.filter((child) => child.visible).length,
          lines: lineGroup.children.length,
          route: routeGroup.children.length,
          volumes: volumeGroup.children.length,
          labels: labelGroup.children.length,
        }),
        /** 开发调试：页面侧悬停是否传到 3D 场景（prop ref / 场景内部 hover 状态）。 */
        getHoverDebug: () => ({
          fromPage: hoveredMarkerIdRef.current,
          sceneHovered: hoveredMarkerId,
          cursor: canvas.style.cursor,
        }),
        getCamera: () => ({
          target: { x: currentView.x, z: currentView.z },
          distance: currentView.distance,
          pitch: currentView.pitch,
          heading: currentView.heading,
        }),
      };
    }

    const api = {
      rebuildVolumes: () => {
        buildVolumes();
      },
      rebuildLines: () => {
        buildLines();
      },
      rebuildRoute,
      fitRoute,
      applyMode,
      applyTheme,
      refreshLabels,
    };
    apiRef.current = api;
    const controller: Map3DViewController = {
      zoomBy: (delta: number) => {
        // delta > 0 = 拉近；统一走构图联动的缩放入口。
        applyZoomLog(-delta * Math.LN2);
      },
      panByScreenDelta: (deltaX: number, deltaY: number) => {
        const worldPerPixel = worldPerPixelAtDepth(distanceRef.current);
        const headingRadians = (headingRef.current * Math.PI) / 180;
        const rightX = Math.cos(headingRadians);
        const rightZ = -Math.sin(headingRadians);
        const forwardX = -Math.sin(headingRadians);
        const forwardZ = -Math.cos(headingRadians);
        targetRef.current = {
          x: targetRef.current.x - (deltaX * rightX - deltaY * forwardX) * worldPerPixel,
          z: targetRef.current.z - (deltaX * rightZ - deltaY * forwardZ) * worldPerPixel,
        };
        resetFramingAssist();
      },
      rotateBy: (degrees: number) => {
        if (flatMode) return;
        headingRef.current = (headingRef.current + degrees + 360) % 360;
      },
      pitchBy: (degrees: number) => {
        applyPitchInput(degrees);
      },
      // 重置视角只恢复俯仰角与朝向；位置与缩放保持不变。
      resetView: () => {
        if (flatMode) return;
        pitchRef.current = initialView.pitch;
        headingRef.current = initialView.heading;
        resetFramingAssist();
      },
      focusLocation: (x: number, z: number) => {
        targetRef.current = { x, z };
        distanceRef.current = initialView.distance;
        resetFramingAssist();
      },
      getOrientation: () => ({ heading: headingRef.current, pitch: pitchRef.current }),
    };
    viewControllerRef.current = controller;
    onControllerReadyRef.current?.(controller);
    setReady(true);

    let frame = 0;
    let lastLineBuildDistance = currentView.distance;
    let lastLineBuildAt = 0;
    let lastViewReportAt = 0;
    let lastReportedView = { x: currentView.x, z: currentView.z, zoom: initialZoom };
    const animate = () => {
      frame = requestAnimationFrame(animate);
      const dt = Math.min(0.06, clock.getDelta());
      advanceView(dt);
      updateCamera();
      updateGuideMarker();
      applyFog();
      // 2D/3D 切换：体块从地面生长/收缩；动画完成后切换地面形态（拍平轮廓 ↔ 3D 地面）。
      const volumeTarget = flatMode ? 0 : 1;
      if (Math.abs(volumeProgress - volumeTarget) > 0.0005) {
        const reduceMotion =
          document.documentElement.dataset.motion === 'reduced' ||
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const k = reduceMotion ? 1 : 1 - Math.exp(-dt * 9);
        volumeProgress += (volumeTarget - volumeProgress) * k;
        if (Math.abs(volumeTarget - volumeProgress) < 0.004) volumeProgress = volumeTarget;
        applyVolumeProgress();
      }
      if (browseModeRef.current !== 'satellite') {
        if (flatMode && volumeProgress <= 0.01 && !flatGroundApplied) {
          flatGroundApplied = true;
          buildRoadGround();
        } else if (!flatMode && volumeProgress >= 0.99 && flatGroundApplied) {
          flatGroundApplied = false;
          buildRoadGround();
        }
      }
      // 可见跨度超过 5km 时：隐藏体块与院落色块（标签按高度 0 加载）。
      const viewSpan = 2 * currentView.distance * Math.tan((cameraFov * Math.PI) / 360);
      applyFarOutMode(viewSpan >= 5000);
      // 线条宽度按屏幕像素换算，缩放变化后需要重建几何；节流避免拖动时频繁重建。
      const now = performance.now();
      if (now - lastLineBuildAt > 240) {
        const ratio = currentView.distance / Math.max(1, lastLineBuildDistance);
        if (ratio < 0.86 || ratio > 1.16) {
          lastLineBuildDistance = currentView.distance;
          lastLineBuildAt = now;
          buildLines();
          if (routePlanRef.current) buildRoute();
        }
      }
      // 把相机中心/缩放同步回页面：2D 平视下保证覆盖层跟手，3D 下让比例尺等 HUD 按时更新。
      if (onViewChangeRef.current && now - lastViewReportAt > 120) {
        const zoom = Math.log2(
          height / (2 * Math.tan((cameraFov * Math.PI) / 360) * Math.max(1, currentView.distance)),
        );
        if (
          Math.abs(zoom - lastReportedView.zoom) > 0.002 ||
          Math.hypot(currentView.x - lastReportedView.x, currentView.z - lastReportedView.z) > 0.5
        ) {
          lastReportedView = { x: currentView.x, z: currentView.z, zoom };
          lastViewReportAt = now;
          onViewChangeRef.current({ x: currentView.x, z: currentView.z, zoom });
        }
      }
      // 时段跨过日出/日落边界时实时刷新天空配色（主题变化由 MutationObserver 处理）。
      if (now - lastSkyPhaseCheckAt > 30000) {
        lastSkyPhaseCheckAt = now;
        const signature = `${resolveThemedSkyPhase(resolveSkyPhase(), isDarkTheme())}|${isDarkTheme()}`;
        if (signature !== lastSkySignature) applySky();
      }
      if (browseModeRef.current === 'satellite') refreshTiles();
      refreshLabels();
      updateLabels(dt);
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      themeObserver.disconnect();
      container.removeEventListener('yct:map3d-focus-fit', focusFitHandler);
      container.removeEventListener('yct:map3d-flat-change', flatChangeHandler);
      container.removeEventListener('yct:map3d-hover', hoveredPageHandler);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('auxclick', onAuxClick);
      canvas.removeEventListener('contextmenu', onContextMenu);
      for (const texture of tileTextureCache.values()) texture?.dispose();
      tileTextureCache.clear();
      disposeGroup(groundGroup);
      disposeGroup(lineGroup);
      disposeGroup(routeGroup);
      disposeGroup(volumeGroup);
      disposeGroup(hoverLineGroup);
      for (const set of labelSprites.values()) disposeLabelSet(set);
      labelSprites.clear();
      basePlane.geometry.dispose();
      (basePlane.material as THREE.Material).dispose();
      skyDome.geometry.dispose();
      (skyDome.material as THREE.Material).dispose();
      renderer.dispose();
      apiRef.current = null;
      viewControllerRef.current = null;
      onControllerReadyRef.current?.(null);
    };
    // 场景只初始化一次；数据/模式变化由上面的 effect 通过 apiRef 触发重建。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 楼体与标记数据变化 → 重建楼体；标记开关只影响标签。
  useEffect(() => {
    apiRef.current?.rebuildVolumes();
    apiRef.current?.refreshLabels(true);
  }, [shapes, showMarkers]);

  // 地图模式变化 → 瓦片/路网底色、线要素形态、POI 标签规则全部跟随。
  useEffect(() => {
    apiRef.current?.applyMode();
  }, [browseMode]);

  // 瓦片源切换：卫星模式立即换图。
  useEffect(() => {
    apiRef.current?.applyMode();
  }, [tileTemplate]);

  // 路网模式下区域数据变化：平面区域染色由地面层负责，需要一起重建。
  useEffect(() => {
    if (browseMode !== 'satellite') apiRef.current?.applyMode();
  }, [browseMode, shapes]);

  // 线要素开关 / 数据变化。
  useEffect(() => {
    apiRef.current?.rebuildLines();
    apiRef.current?.refreshLabels(true);
  }, [roadMarkers, transitLineMarkers, showLinearFeatures]);

  // 选中线路时需要重画加粗高亮，并且线宽要按选中取景后的相机距离换算。
  useEffect(() => {
    apiRef.current?.rebuildLines();
  }, [focusedMarkerId]);

  // 点标记 / 玩家 / 选中态 / 分类色变化。
  useEffect(() => {
    apiRef.current?.refreshLabels(true);
  }, [
    pointMarkers,
    playerMarkers,
    showPlayers,
    focusedMarkerId,
    // 注意：这里必须是变量引用，写成 (hoveredMarkerId = null) 会把组件内的
    // hoveredMarkerId 重置为 null，并让下面的页面侧悬停 effect 永远拿到 null。
    hoveredMarkerId,
    areaColorByCategory,
    courtyardAreaIds,
  ]);

  // 路线规划覆盖层。
  useEffect(() => {
    apiRef.current?.rebuildRoute();
    apiRef.current?.fitRoute();
  }, [routePlan, safeInset]);

  // 页面侧搜索/列表悬停：同步到 3D 场景的标记/区域/体块高亮。
  useEffect(() => {
    containerRef.current?.dispatchEvent(
      new CustomEvent('yct:map3d-hover', { detail: { markerId: hoveredMarkerId } }),
    );
  }, [hoveredMarkerId]);

  // 3D/2D 平视切换：通知场景调整俯仰角并重建拍平地景。
  useEffect(() => {
    containerRef.current?.dispatchEvent(
      new CustomEvent('yct:map3d-flat-change', { detail: { flat: flatView } }),
    );
  }, [flatView]);

  // 键盘：旋转/俯仰始终由 3D 视图处理；/map 主页面接管平移与缩放时跳过 WASD/+/-。
  useEffect(() => {
    const rotateStep = 15;
    const pitchStep = 8;
    const panStep = 64;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      if (event.isComposing) return;
      if (event.target instanceof HTMLElement) {
        if (
          event.target.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)
        ) {
          return;
        }
      }
      const controller = viewControllerRef.current;
      if (!controller) return;
      const key = event.key.toLowerCase();
      if (key === 'q' || key === 'home') {
        controller.rotateBy(-rotateStep);
        event.preventDefault();
        return;
      }
      if (key === 'e' || key === 'end') {
        controller.rotateBy(rotateStep);
        event.preventDefault();
        return;
      }
      if (key === 'r' || key === 'pageup') {
        controller.pitchBy(pitchStep);
        event.preventDefault();
        return;
      }
      if (key === 'v' || key === 'pagedown') {
        controller.pitchBy(-pitchStep);
        event.preventDefault();
        return;
      }
      if (externalControls) return;
      let deltaX = 0;
      let deltaY = 0;
      if (key === 'w' || key === 'arrowup') {
        deltaY = panStep;
      } else if (key === 's' || key === 'arrowdown') {
        deltaY = -panStep;
      } else if (key === 'a' || key === 'arrowleft') {
        deltaX = panStep;
      } else if (key === 'd' || key === 'arrowright') {
        deltaX = -panStep;
      } else {
        return;
      }
      event.preventDefault();
      controller.panByScreenDelta(deltaX, deltaY);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [externalControls]);

  // Esc 退出 3D 视图。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className={['map-3d-view', leaving ? 'is-leaving' : ''].filter(Boolean).join(' ')}
      aria-busy={!ready}
      aria-label={t('map.3d.title')}
      ref={containerRef}
    >
      <canvas className="map-3d-canvas" ref={canvasRef} />
    </div>
  );
}
