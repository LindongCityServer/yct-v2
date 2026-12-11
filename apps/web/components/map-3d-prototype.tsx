'use client';

import type { MapMarkerSnapshot, PoiCategory } from '@yct/contracts';
import { useEffect, useMemo, useState } from 'react';
import { buildCourtyardAreaIndex } from '../lib/map-area-poi-kind';
import { Map3DView } from './map-3d-scene';

interface TileProviderDescriptor {
  id: string;
  tileTemplate: string;
}

export function Map3DPrototype() {
  const [markers, setMarkers] = useState<MapMarkerSnapshot['markers'] | null>(null);
  const [tileTemplate, setTileTemplate] = useState('');
  const [categories, setCategories] = useState<PoiCategory[]>([]);
  const [error, setError] = useState('');
  const [browseMode, setBrowseMode] = useState<'satellite' | 'road-network'>('satellite');
  const [prototypePitch, setPrototypePitch] = useState(88);
  const [prototypeHeading, setPrototypeHeading] = useState(0);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('mode') === 'road') {
      setBrowseMode('road-network');
    }
    if (params.get('pitch')) setPrototypePitch(Number(params.get('pitch')));
    if (params.get('heading')) setPrototypeHeading(Number(params.get('heading')));
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [markerResponse, categoryResponse, tileResponse] = await Promise.all([
          fetch('/api/map/markers', { cache: 'no-store' }),
          fetch('/api/map/poi-categories', { cache: 'no-store' }),
          fetch('/api/map/tile-providers', { cache: 'no-store' }),
        ]);
        const markerData = (await markerResponse.json()) as {
          snapshot?: { markers?: MapMarkerSnapshot['markers'] };
        };
        const categoryData = (await categoryResponse.json()) as { items?: PoiCategory[] };
        const tileData = (await tileResponse.json()) as { items?: TileProviderDescriptor[] };
        if (cancelled) return;
        setMarkers(markerData.snapshot?.markers ?? []);
        setCategories(categoryData.items ?? []);
        setTileTemplate(tileData.items?.[0]?.tileTemplate ?? '');
      } catch (loadError) {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : String(loadError));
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

  if (error) {
    return <div className="map-3d-prototype-status">加载失败：{error}</div>;
  }
  if (!markers) {
    return <div className="map-3d-prototype-status">正在加载地图数据…</div>;
  }

  return (
    <div className="map-3d-prototype">
      <Map3DView
        areaColorByCategory={areaColorByCategory}
        browseMode={browseMode}
        courtyardAreaIds={courtyardAreaIds}
        focusedMarkerId={null}
        initialCenterX={-945}
        initialCenterZ={-876}
        initialHeading={prototypeHeading}
        initialPitch={prototypePitch}
        initialZoom={0}
        key={`${browseMode}:${prototypePitch}:${prototypeHeading}`}
        markers={markers}
        onClose={() => {}}
        onSelectMarker={() => {}}
        tileTemplate={tileTemplate}
      />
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
      </div>
    </div>
  );
}
