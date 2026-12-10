'use client';

import type { MapGeometry, MapMarkerSnapshot, MapMarkerSpatialMetadata } from '@yct/contracts';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import {
  BUILDING_ROOF_COLOR,
  EXTRUSION_TOP_SHIFT_X,
  EXTRUSION_TOP_SHIFT_Y,
  getDefaultBuildingHeightBlocks,
  getExtrusionPalette,
  getExtrusionRoofOpacity,
  getRingFootprintMetrics,
  resolveExtrusionHeightPx,
} from '../lib/map-extrusion';
import { resolvePoiSemanticColor } from '../lib/map-poi-semantic-colors';

type Marker = MapMarkerSnapshot['markers'][number];

interface Map25DView {
  centerX: number;
  centerZ: number;
  zoom: number;
}

interface Map25DViewportSize {
  width: number;
  height: number;
}

interface Map25DOverlayProps {
  markers: readonly Marker[];
  areaColorByCategory: ReadonlyMap<string, string>;
  courtyardAreaIds: ReadonlySet<string>;
  focusedMarkerId: string | null;
  hoveredMarkerId: string | null;
  mapView: Map25DView;
  viewportSize: Map25DViewportSize;
  visible: boolean;
}

interface VolumeRingSet {
  markerId: string;
  categoryId?: string;
  height: number;
  rings: Array<Array<[number, number]>>;
  roofColor: string;
  roofStrokeColor: string;
  wallColors: readonly [string, string, string, string];
  roofOpacity: number;
  wallOpacity: number;
  dimmed: boolean;
}

const map25DMaxWallOpacity = 0.84;

function isAreaGeometry(geometry: MapGeometry): boolean {
  return (
    geometry.type === 'Rectangle' ||
    geometry.type === 'MultiRectangle' ||
    geometry.type === 'Polygon' ||
    geometry.type === 'MultiPolygon'
  );
}

function getGeometryShapeRings(geometry: MapGeometry): Array<Array<Array<[number, number]>>> {
  switch (geometry.type) {
    case 'Rectangle':
      return [
        [
          [
            [geometry.bounds.minX, geometry.bounds.minZ],
            [geometry.bounds.maxX, geometry.bounds.minZ],
            [geometry.bounds.maxX, geometry.bounds.maxZ],
            [geometry.bounds.minX, geometry.bounds.maxZ],
          ],
        ],
      ];
    case 'MultiRectangle':
      return geometry.rectangles.map((bounds) => [
        [
          [bounds.minX, bounds.minZ],
          [bounds.maxX, bounds.minZ],
          [bounds.maxX, bounds.maxZ],
          [bounds.minX, bounds.maxZ],
        ],
      ]);
    case 'Polygon':
      return [geometry.coordinates as Array<Array<[number, number]>>];
    case 'MultiPolygon':
      return geometry.coordinates as Array<Array<Array<[number, number]>>>;
    default:
      return [];
  }
}

function getExplicitHeight(
  spatial: MapMarkerSpatialMetadata | undefined,
  shapeIndex: number,
): number | undefined {
  const volume = spatial?.volume;
  if (!volume) return undefined;
  if (volume.type === 'ExtrudedRectangle' || volume.type === 'ExtrudedPolygon') {
    return Math.max(0, volume.maxY - volume.minY);
  }
  const item = volume.volumes[shapeIndex] ?? volume.volumes[0];
  return item ? Math.max(0, item.maxY - item.minY) : undefined;
}

function signedArea(ring: Array<[number, number]>): number {
  let area = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const current = ring[index];
    const next = ring[(index + 1) % ring.length];
    if (!current || !next) continue;
    area += current[0] * next[1] - next[0] * current[1];
  }
  return area / 2;
}

function orientRing(ring: Array<[number, number]>, clockwise: boolean): Array<[number, number]> {
  const area = signedArea(ring);
  if ((area > 0) === clockwise) {
    return [...ring].reverse();
  }
  return ring;
}

function buildVolumeRings(
  markers: readonly Marker[],
  options: {
    areaColorByCategory: ReadonlyMap<string, string>;
    courtyardAreaIds: ReadonlySet<string>;
    focusedMarkerId: string | null;
  },
): VolumeRingSet[] {
  const volumes: VolumeRingSet[] = [];
  for (const marker of markers) {
    if (!isAreaGeometry(marker.geometry)) continue;
    const shapeSets = getGeometryShapeRings(marker.geometry);
    if (shapeSets.length === 0) continue;
    const isCourtyard = options.courtyardAreaIds.has(marker.id);
    if (isCourtyard) continue;
    const selected = marker.id === options.focusedMarkerId;
    const semanticColor = resolvePoiSemanticColor(
      marker.categoryId,
      options.areaColorByCategory,
    );
    const baseColor = marker.spatial?.style?.fillColor ?? BUILDING_ROOF_COLOR;
    const palette = getExtrusionPalette(selected ? semanticColor : baseColor);
    shapeSets.forEach((rings, shapeIndex) => {
      const cleanRings = rings
        .map((ring) =>
          ring.filter(
            ([x, z]) => Number.isFinite(x) && Number.isFinite(z),
          ),
        )
        .filter((ring) => ring.length >= 3);
      const outer = cleanRings[0];
      if (!outer || outer.length < 3) return;
      const footprint = getRingFootprintMetrics(outer);
      if (!Number.isFinite(footprint.area) || footprint.area <= 0) return;
      const explicitHeight = getExplicitHeight(marker.spatial, shapeIndex);
      const height =
        explicitHeight !== undefined
          ? explicitHeight
          : getDefaultBuildingHeightBlocks(
              marker.categoryId,
              footprint.area,
              footprint.aspect,
            );
      if (!(height > 0) || !Number.isFinite(height)) return;
      const dimmed = Boolean(options.focusedMarkerId) && !selected;
      volumes.push({
        markerId: marker.id,
        categoryId: marker.categoryId,
        height,
        rings: cleanRings.map((ring, ringIndex) => orientRing(ring, ringIndex === 0)),
        roofColor: palette.roof,
        roofStrokeColor: palette.roofStroke,
        wallColors: palette.walls,
        roofOpacity: selected
          ? 0.86
          : getExtrusionRoofOpacity(marker.spatial?.style?.fillOpacity),
        wallOpacity: dimmed ? 0.3 : map25DMaxWallOpacity,
        dimmed,
      });
    });
  }
  return volumes;
}

function wallTone(
  from: [number, number],
  to: [number, number],
): number {
  const edgeX = to[0] - from[0];
  const edgeZ = to[1] - from[1];
  const length = Math.hypot(edgeX, edgeZ) || 1;
  const normalX = edgeZ / length;
  const normalZ = -edgeX / length;
  const brightness = 0.6 + 0.2 * normalX - 0.04 * normalZ;
  return Math.max(0, Math.min(3, Math.round((brightness - 0.5) / 0.1)));
}

function buildVolumeGeometry(volume: VolumeRingSet): {
  roof: THREE.BufferGeometry;
  walls: THREE.BufferGeometry;
  edges: THREE.BufferGeometry;
} {
  const outer = volume.rings[0] ?? [];
  const holes = volume.rings.slice(1);
  const contour = outer.map(([x, z]) => new THREE.Vector2(x, z));
  const holeVectors = holes.map((ring) => ring.map(([x, z]) => new THREE.Vector2(x, z)));
  const triangles = THREE.ShapeUtils.triangulateShape(contour, holeVectors);
  const allRingPoints = [contour, ...holeVectors].flat();
  const roofPositions: number[] = [];
  const roofColors: number[] = [];
  const roofColor = new THREE.Color(volume.roofColor);
  for (const points of allRingPoints) {
    roofPositions.push(points.x, volume.height, points.y);
    roofColors.push(roofColor.r, roofColor.g, roofColor.b);
  }
  const indices: number[] = [];
  for (const triangle of triangles) {
    indices.push(triangle[0], triangle[1], triangle[2]);
  }
  const roof = new THREE.BufferGeometry();
  roof.setAttribute('position', new THREE.Float32BufferAttribute(roofPositions, 3));
  roof.setAttribute('color', new THREE.Float32BufferAttribute(roofColors, 3));
  roof.setIndex(indices);
  roof.computeVertexNormals();

  const wallPositions: number[] = [];
  const wallColors: number[] = [];
  const pushWallVertex = (x: number, y: number, z: number, color: THREE.Color) => {
    wallPositions.push(x, y, z);
    wallColors.push(color.r, color.g, color.b);
  };
  const wallColorCache = volume.wallColors.map((hex) => new THREE.Color(hex));
  for (const ring of volume.rings) {
    for (let index = 0; index < ring.length; index += 1) {
      const from = ring[index];
      const to = ring[(index + 1) % ring.length];
      if (!from || !to) continue;
      if (Math.abs(to[0] - from[0]) + Math.abs(to[1] - from[1]) < 0.01) continue;
      const color = wallColorCache[wallTone(from, to)] ?? wallColorCache[0]!;
      const [x1, z1] = from;
      const [x2, z2] = to;
      pushWallVertex(x1, 0, z1, color);
      pushWallVertex(x2, 0, z2, color);
      pushWallVertex(x2, volume.height, z2, color);
      pushWallVertex(x1, 0, z1, color);
      pushWallVertex(x2, volume.height, z2, color);
      pushWallVertex(x1, volume.height, z1, color);
    }
  }
  const walls = new THREE.BufferGeometry();
  walls.setAttribute('position', new THREE.Float32BufferAttribute(wallPositions, 3));
  walls.setAttribute('color', new THREE.Float32BufferAttribute(wallColors, 3));
  walls.computeVertexNormals();

  // 棱线：顶面轮廓 + 每个角点的竖棱，参与深度测试，体块相交处会被正确遮挡。
  const edgePositions: number[] = [];
  for (const ring of volume.rings) {
    for (let index = 0; index < ring.length; index += 1) {
      const from = ring[index];
      const to = ring[(index + 1) % ring.length];
      if (!from || !to) continue;
      edgePositions.push(from[0], volume.height, from[1], to[0], volume.height, to[1]);
      edgePositions.push(from[0], 0, from[1], from[0], volume.height, from[1]);
    }
  }
  const edges = new THREE.BufferGeometry();
  edges.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3));

  return { roof, walls, edges };
}

function buildProjectionMatrix(
  mapView: Map25DView,
  viewportSize: Map25DViewportSize,
): THREE.Matrix4 {
  const width = Math.max(1, viewportSize.width);
  const height = Math.max(1, viewportSize.height);
  const scale = 2 ** mapView.zoom;
  const pxPerBlock = resolveExtrusionHeightPx(1, scale);
  const sx = (2 * scale) / width;
  const sy = (-2 * scale) / height;
  // NDC 的 y 轴朝上，屏幕坐标的 top 越往上越小，因此这里要取竖直抬升的相反数。
  const shearY = (-EXTRUSION_TOP_SHIFT_Y * pxPerBlock * 2) / height;
  const shearX = (EXTRUSION_TOP_SHIFT_X * pxPerBlock * 2) / width;
  // 深度范围按当前可视范围放宽，缩得很小时也不会把远处体块裁掉。
  const worldSpan = Math.max(width, height) / Math.max(scale, 1e-6);
  const range = Math.max(4000, worldSpan * 3);
  const depthFactor = 2 / range;
  const matrix = new THREE.Matrix4();
  // ndc.x = sx * (x - centerX) + shearX * y
  // ndc.y = sy * (z - centerZ) + shearY * y
  // ndc.z = -depthFactor * ((x - centerX) + (z - centerZ))
  matrix.set(
    sx,
    shearX,
    0,
    -sx * mapView.centerX,
    0,
    shearY,
    sy,
    -sy * mapView.centerZ,
    -depthFactor,
    0,
    -depthFactor,
    depthFactor * (mapView.centerX + mapView.centerZ),
    0,
    0,
    0,
    1,
  );
  return matrix;
}

export default function Map25DOverlay({
  markers,
  areaColorByCategory,
  courtyardAreaIds,
  focusedMarkerId,
  hoveredMarkerId,
  mapView,
  viewportSize,
  visible,
}: Map25DOverlayProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.Camera | null>(null);
  const volumeGroupRef = useRef<THREE.Group | null>(null);
  const renderRef = useRef<() => void>(() => {});

  const volumes = useMemo(
    () =>
      buildVolumeRings(markers, {
        areaColorByCategory,
        courtyardAreaIds,
        focusedMarkerId,
      }),
    [areaColorByCategory, courtyardAreaIds, focusedMarkerId, markers],
  );

  // 初始化 WebGL 渲染器；画布透明，叠在 2D 瓦片地图上。
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setClearColor(0x000000, 0);
    renderer.sortObjects = false;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.domElement.className = 'map-25d-canvas';
    container.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.Camera();
    camera.matrixAutoUpdate = false;
    camera.matrixWorldAutoUpdate = false;
    camera.matrixWorld.identity();
    camera.matrixWorldInverse.identity();
    const volumeGroup = new THREE.Group();
    scene.add(volumeGroup);
    rendererRef.current = renderer;
    sceneRef.current = scene;
    cameraRef.current = camera;
    volumeGroupRef.current = volumeGroup;
    const render = () => {
      const currentRenderer = rendererRef.current;
      const currentScene = sceneRef.current;
      const currentCamera = cameraRef.current;
      if (!currentRenderer || !currentScene || !currentCamera) return;
      currentRenderer.render(currentScene, currentCamera);
    };
    renderRef.current = render;
    return () => {
      renderer.dispose();
      renderer.domElement.remove();
      rendererRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
      volumeGroupRef.current = null;
      renderRef.current = () => {};
    };
  }, []);

  // 尺寸与投影矩阵：每帧地图平移/缩放只更新矩阵，不重建几何。
  useEffect(() => {
    const renderer = rendererRef.current;
    const camera = cameraRef.current;
    if (!renderer || !camera) return;
    const width = Math.max(1, Math.round(viewportSize.width));
    const height = Math.max(1, Math.round(viewportSize.height));
    renderer.setSize(width, height, false);
    const matrix = buildProjectionMatrix(mapView, viewportSize);
    camera.projectionMatrix.copy(matrix);
    camera.projectionMatrixInverse.copy(matrix).invert();
    if (visible) {
      renderRef.current();
    }
  }, [mapView, viewportSize, visible]);

  // 体块几何：选中/悬停/标记数据变化时重建，颜色随之更新。
  useEffect(() => {
    const volumeGroup = volumeGroupRef.current;
    if (!volumeGroup) return;
    for (const child of [...volumeGroup.children]) {
      volumeGroup.remove(child);
      const mesh = child as THREE.Mesh | THREE.LineSegments;
      mesh.geometry?.dispose();
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((material) => material.dispose());
      } else {
        mesh.material?.dispose();
      }
    }
    for (const volume of volumes) {
      const { roof, walls, edges } = buildVolumeGeometry(volume);
      const dimmed = volume.dimmed;
      const hovered = volume.markerId === hoveredMarkerId;
      const selected = volume.markerId === focusedMarkerId;
      const roofMaterial = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: true,
        depthTest: true,
        opacity: dimmed ? 0.2 : roofOpacityFor(volume.roofOpacity, selected, hovered),
        side: THREE.DoubleSide,
      });
      const wallMaterial = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: true,
        depthTest: true,
        opacity: dimmed ? 0.16 : wallOpacityFor(volume.wallOpacity, hovered),
        side: THREE.DoubleSide,
      });
      const edgeMaterial = new THREE.LineBasicMaterial({
        color: volume.roofStrokeColor,
        transparent: true,
        opacity: dimmed ? 0.18 : 0.72,
        depthWrite: false,
        depthTest: true,
      });
      const roofMesh = new THREE.Mesh(roof, roofMaterial);
      roofMesh.frustumCulled = false;
      roofMesh.userData.markerId = volume.markerId;
      const wallMesh = new THREE.Mesh(walls, wallMaterial);
      wallMesh.frustumCulled = false;
      wallMesh.userData.markerId = volume.markerId;
      const edgeLines = new THREE.LineSegments(edges, edgeMaterial);
      edgeLines.frustumCulled = false;
      edgeLines.userData.markerId = volume.markerId;
      volumeGroup.add(wallMesh, roofMesh, edgeLines);
    }
    renderRef.current();
  }, [focusedMarkerId, hoveredMarkerId, volumes]);

  useEffect(() => {
    const container = containerRef.current;
    if (container) {
      container.style.display = visible ? 'block' : 'none';
    }
    if (visible) {
      renderRef.current();
    }
  }, [visible]);

  return <div className="map-25d-overlay" ref={containerRef} aria-hidden="true" />;
}

function roofOpacityFor(base: number, selected: boolean, hovered: boolean): number {
  if (selected) return Math.min(0.94, base + 0.16);
  if (hovered) return Math.min(0.9, base + 0.1);
  return base;
}

function wallOpacityFor(base: number, hovered: boolean): number {
  return hovered ? Math.min(0.98, base + 0.1) : base;
}
