'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Map25DOverlay from './map-25d-overlay';

interface PrototypeMarker {
  id: string;
  label: string;
  categoryId: string;
  accentColor: string;
  geometry: {
    type: 'Rectangle';
    bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  };
  spatial?: {
    volume: { type: 'ExtrudedRectangle'; minY: number; maxY: number };
  };
}

const prototypeMarkers: PrototypeMarker[] = [
  {
    id: 'proto-north',
    label: '北侧低楼',
    categoryId: 'commerce',
    accentColor: '#2563eb',
    geometry: { type: 'Rectangle', bounds: { minX: -30, minZ: -60, maxX: -10, maxZ: -40 } },
    spatial: { volume: { type: 'ExtrudedRectangle', minY: 0, maxY: 6 } },
  },
  {
    id: 'proto-north-tall',
    label: '北侧高楼',
    categoryId: 'commerce',
    accentColor: '#dc2626',
    geometry: { type: 'Rectangle', bounds: { minX: 10, minZ: -60, maxX: 30, maxZ: -40 } },
    spatial: { volume: { type: 'ExtrudedRectangle', minY: 0, maxY: 20 } },
  },
  {
    id: 'proto-south',
    label: '南侧裙房',
    categoryId: 'residence',
    accentColor: '#16a34a',
    geometry: { type: 'Rectangle', bounds: { minX: -12, minZ: 10, maxX: 12, maxZ: 30 } },
    spatial: { volume: { type: 'ExtrudedRectangle', minY: 0, maxY: 4 } },
  },
  {
    id: 'proto-overlap-a',
    label: '相交块 A',
    categoryId: 'facility',
    accentColor: '#d97706',
    geometry: { type: 'Rectangle', bounds: { minX: 40, minZ: -10, maxX: 56, maxZ: 6 } },
    spatial: { volume: { type: 'ExtrudedRectangle', minY: 0, maxY: 8 } },
  },
  {
    id: 'proto-overlap-b',
    label: '相交块 B',
    categoryId: 'facility',
    accentColor: '#7c3aed',
    geometry: { type: 'Rectangle', bounds: { minX: 48, minZ: -18, maxX: 64, maxZ: -2 } },
    spatial: { volume: { type: 'ExtrudedRectangle', minY: 0, maxY: 14 } },
  },
];

const gridStep = 10;
const gridExtent = 120;

export function Map25DPrototype() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState({ width: 1, height: 1 });
  const mapView = useMemo(() => ({ centerX: 0, centerZ: 0, zoom: 1 }), []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const update = () => {
      const rect = container.getBoundingClientRect();
      setViewportSize({ width: Math.max(1, rect.width), height: Math.max(1, rect.height) });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const scale = 2 ** mapView.zoom;
  const gridLines: React.ReactNode[] = [];
  for (let value = -gridExtent; value <= gridExtent; value += gridStep) {
    const x = viewportSize.width / 2 + (value - mapView.centerX) * scale;
    const z = viewportSize.height / 2 + (value - mapView.centerZ) * scale;
    gridLines.push(
      <div
        className="map-25d-proto-grid-line is-vertical"
        key={`v-${value}`}
        style={{ left: x }}
      />,
      <div
        className="map-25d-proto-grid-line is-horizontal"
        key={`h-${value}`}
        style={{ top: z }}
      />,
    );
    if (value % 40 === 0) {
      gridLines.push(
        <span
          className="map-25d-proto-coordinate"
          key={`c-${value}`}
          style={{ left: x + 4, top: 8 }}
        >
          x={value}
        </span>,
        <span
          className="map-25d-proto-coordinate"
          key={`cz-${value}`}
          style={{ left: 8, top: z + 2 }}
        >
          z={value}
        </span>,
      );
    }
  }

  return (
    <div className="map-25d-proto" ref={containerRef}>
      <div className="map-25d-proto-grid">{gridLines}</div>
      <Map25DOverlay
        areaColorByCategory={
          new Map([
            ['commerce', '#2563eb'],
            ['residence', '#16a34a'],
            ['facility', '#d97706'],
          ])
        }
        courtyardAreaIds={new Set()}
        focusedMarkerId={null}
        hoveredMarkerId={null}
        markers={prototypeMarkers as never}
        mapView={mapView}
        viewportSize={viewportSize}
        visible
      />
      <div className="map-25d-proto-note">
        10 格网格；北侧两块在 z=-60，南侧裙房在
        z=10，右侧两块相交。体块应贴合网格、南侧压北侧、相交块按深度遮挡。
      </div>
    </div>
  );
}
