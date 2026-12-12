'use client';

import type { MapMarkerSnapshot, PoiCategory } from '@yct/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildCourtyardAreaIndex } from '../lib/map-area-poi-kind';
import { Map3DView, type Map3DRoutePlanOverlay, type Map3DViewController } from './map-3d-scene';

interface TileProviderDescriptor {
  id: string;
  tileTemplate: string;
  zoomRange?: { minZoom: number; maxZoom: number };
}

type BrowseMode = 'satellite' | 'road-network' | 'traffic';

/** 默认视角：与 2D 地图常用市中心位置对齐，便于截图对比。 */
const defaultCenterX = -945;
const defaultCenterZ = -876;
const defaultZoom = 0;

/** 只接受合法数字，避免 ?x=abc 把视角写成 NaN。 */
function readNumberParam(params: URLSearchParams, name: string) {
  const raw = params.get(name);
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function Map3DPrototype() {
  const [markers, setMarkers] = useState<MapMarkerSnapshot['markers'] | null>(null);
  const [tileTemplate, setTileTemplate] = useState('');
  const [tileZoomRange, setTileZoomRange] = useState<
    { minZoom: number; maxZoom: number } | undefined
  >();
  const [iconBaseUrl, setIconBaseUrl] = useState('');
  const controllerRef = useRef<Map3DViewController | null>(null);
  const [categories, setCategories] = useState<PoiCategory[]>([]);
  const [error, setError] = useState('');
  const [browseMode, setBrowseMode] = useState<BrowseMode>('satellite');
  const [prototypePitch, setPrototypePitch] = useState(88);
  const [prototypeHeading, setPrototypeHeading] = useState(0);
  const [centerX, setCenterX] = useState(defaultCenterX);
  const [centerZ, setCenterZ] = useState(defaultCenterZ);
  const [zoom, setZoom] = useState(defaultZoom);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    if (mode === 'road') setBrowseMode('road-network');
    if (mode === 'traffic') setBrowseMode('traffic');
    const pitch = readNumberParam(params, 'pitch');
    if (pitch !== null) setPrototypePitch(pitch);
    const heading = readNumberParam(params, 'heading');
    if (heading !== null) setPrototypeHeading(heading);
    const x = readNumberParam(params, 'x');
    if (x !== null) setCenterX(x);
    const z = readNumberParam(params, 'z');
    if (z !== null) setCenterZ(z);
    const nextZoom = readNumberParam(params, 'zoom');
    if (nextZoom !== null) setZoom(nextZoom);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [markerResponse, categoryResponse, tileResponse, playerResponse] = await Promise.all([
          fetch('/api/map/markers', { cache: 'no-store' }),
          fetch('/api/map/poi-categories', { cache: 'no-store' }),
          fetch('/api/map/tile-providers', { cache: 'no-store' }),
          fetch('/api/map/player-locations', { cache: 'no-store' }),
        ]);
        const markerData = (await markerResponse.json()) as {
          snapshot?: { markers?: MapMarkerSnapshot['markers'] };
          iconBaseUrl?: string;
        };
        const categoryData = (await categoryResponse.json()) as { items?: PoiCategory[] };
        const tileData = (await tileResponse.json()) as { items?: TileProviderDescriptor[] };
        const playerData = (await playerResponse.json()) as {
          snapshot?: { markers?: MapMarkerSnapshot['markers'] };
        };
        if (cancelled) return;
        setMarkers([
          ...(markerData.snapshot?.markers ?? []),
          ...(playerData.snapshot?.markers ?? []),
        ]);
        setIconBaseUrl(markerData.iconBaseUrl ?? '');
        setCategories(categoryData.items ?? []);
        setTileTemplate(tileData.items?.[0]?.tileTemplate ?? '');
        setTileZoomRange(tileData.items?.[0]?.zoomRange);
      } catch (loadError) {
        if (!cancelled)
          setError(loadError instanceof Error ? loadError.message : String(loadError));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const areaColorByCategory = useMemo(() => {
    const colors = new Map<string, string>();
    for (const category of categories) {
      if (category.color) colors.set(category.id, category.color);
    }
    return colors;
  }, [categories]);

  const courtyardAreaIds = useMemo(
    () => (markers ? buildCourtyardAreaIndex(markers) : new Set<string>()),
    [markers],
  );

  // 测试页支持点击选中 POI（看悬停/选中体块配色）、?focus=标记id 预置选中、
  // 以及 ?route=1 的路线规划演示。
  const [focusedMarkerId, setFocusedMarkerId] = useState<string | null>(null);
  const [routeDemoEnabled, setRouteDemoEnabled] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setRouteDemoEnabled(params.get('route') === '1');
    const focus = params.get('focus');
    if (focus) setFocusedMarkerId(focus);
  }, []);
  const demoRoutePlan = useMemo<Map3DRoutePlanOverlay | null>(() => {
    if (!routeDemoEnabled || !markers) return null;
    const origin: [number, number] = [centerX - 320, centerZ - 220];
    const destination: [number, number] = [centerX + 420, centerZ + 260];
    const middleA: [number, number] = [origin[0] + 260, origin[1] + 60];
    const middleB: [number, number] = [middleA[0], destination[1] - 140];
    /** 找离演示节点最近的 POI，让 3D 的「强制保留文字标签」规则可被验证。 */
    const nearestMarkerId = (coordinate: [number, number]): string[] => {
      let bestId: string | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const marker of markers) {
        if (marker.geometry.type !== 'Point') continue;
        const [x, z] = marker.geometry.coordinates;
        const distance = Math.hypot(x - coordinate[0], z - coordinate[1]);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestId = marker.id;
        }
      }
      return bestId ? [bestId] : [];
    };
    const forcedIds = Array.from(
      new Set([
        ...nearestMarkerId(origin),
        ...nearestMarkerId(destination),
        ...nearestMarkerId(middleA),
        ...nearestMarkerId(middleB),
      ]),
    );
    return {
      segments: [
        {
          coordinates: [origin, middleA],
          color: '#168f78',
          kind: 'walk',
        },
        {
          coordinates: [middleA, middleB],
          color: '#e60012',
          kind: 'transit',
        },
        {
          coordinates: [middleB, destination],
          color: '#168f78',
          kind: 'walk',
        },
      ],
      origin: { coordinates: origin, label: '演示起点' },
      destination: { coordinates: destination, label: '演示终点' },
      roadLabels: [{ coordinates: [middleA, middleB], label: '演示线路', color: '#e60012' }],
      markerIds: forcedIds,
      forceLabelMarkerIds: forcedIds,
      color: '#e60012',
    };
  }, [centerX, centerZ, markers, routeDemoEnabled]);

  if (error) {
    return <div className="map-3d-prototype-status">加载失败：{error}</div>;
  }
  if (!markers || loading) {
    return <div className="map-3d-prototype-status">正在加载地图数据…</div>;
  }

  return (
    <div className="map-3d-prototype">
      <Map3DView
        areaColorByCategory={areaColorByCategory}
        browseMode={browseMode}
        courtyardAreaIds={courtyardAreaIds}
        focusedMarkerId={focusedMarkerId}
        initialCenterX={centerX}
        initialCenterZ={centerZ}
        initialHeading={prototypeHeading}
        initialPitch={prototypePitch}
        initialZoom={zoom}
        markerIconBaseUrl={iconBaseUrl}
        markers={markers}
        onClose={() => {}}
        onControllerReady={(controller) => {
          controllerRef.current = controller;
        }}
        onSelectMarker={(marker) => {
          setFocusedMarkerId((current) => (current === marker.id ? null : marker.id));
        }}
        routePlan={demoRoutePlan}
        tileTemplate={tileTemplate}
        tileZoomRange={tileZoomRange}
      />
      <div className="map-3d-control-bar" role="group" aria-label="3D 地图">
        <button
          type="button"
          aria-label="逆时针旋转"
          onClick={() => controllerRef.current?.rotateBy(-15)}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            rotate_left
          </span>
        </button>
        <button
          type="button"
          aria-label="减小仰角"
          onClick={() => controllerRef.current?.pitchBy(-8)}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            keyboard_arrow_down
          </span>
        </button>
        <button
          type="button"
          aria-label="重置视角"
          onClick={() => controllerRef.current?.resetView()}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            restart_alt
          </span>
        </button>
        <button
          type="button"
          aria-label="增大仰角"
          onClick={() => controllerRef.current?.pitchBy(8)}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            keyboard_arrow_up
          </span>
        </button>
        <button
          type="button"
          aria-label="顺时针旋转"
          onClick={() => controllerRef.current?.rotateBy(15)}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            rotate_right
          </span>
        </button>
      </div>
      <div className="map-3d-prototype-modes">
        <button
          type="button"
          onClick={() => setBrowseMode('satellite')}
          aria-pressed={browseMode === 'satellite'}
        >
          卫星
        </button>
        <button
          type="button"
          onClick={() => setBrowseMode('road-network')}
          aria-pressed={browseMode === 'road-network'}
        >
          路网
        </button>
        <button
          type="button"
          onClick={() => setBrowseMode('traffic')}
          aria-pressed={browseMode === 'traffic'}
        >
          交通
        </button>
      </div>
    </div>
  );
}
