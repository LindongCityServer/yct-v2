import type { MapMarkerSnapshot } from '@yct/contracts';
import * as THREE from 'three';

type Marker = MapMarkerSnapshot['markers'][number];

/** Small facing indicator around the avatar. Avatar and label keep their normal orientation. */
export function createMapPlayerDirectionLayer(scene: THREE.Scene) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Player direction canvas is unavailable');
  context.beginPath();
  context.moveTo(48, 6);
  context.lineTo(59, 23);
  context.lineTo(48, 19);
  context.lineTo(37, 23);
  context.closePath();
  context.lineJoin = 'round';
  context.lineWidth = 5;
  context.strokeStyle = '#ffffff';
  context.stroke();
  context.fillStyle = '#008bdf';
  context.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const group = new THREE.Group();
  scene.add(group);
  const sprites = new Map<string, THREE.Sprite>();
  const anchor = new THREE.Vector3();
  const ahead = new THREE.Vector3();
  const direction = new THREE.Vector3();

  return {
    getDebugState() {
      return [...sprites.entries()].map(([id, sprite]) => ({
        id,
        visible: sprite.visible,
        rotation: (sprite.material as THREE.SpriteMaterial).rotation,
        position: sprite.position.toArray(),
      }));
    },
    update(input: {
      markers: readonly Marker[];
      camera: THREE.PerspectiveCamera;
      width: number;
      height: number;
      dt: number;
      nowMs: number;
      reducedMotion: boolean;
    }) {
      const active = new Set<string>();
      for (const marker of input.markers) {
        const location = marker.playerLocation;
        if (
          marker.geometry.type !== 'Point' ||
          location?.presence !== 'online' ||
          typeof location.rotationRadians !== 'number' ||
          !Number.isFinite(location.rotationRadians) ||
          !Number.isFinite(Date.parse(location.observedAt)) ||
          input.nowMs - Date.parse(location.observedAt) > 30_000
        )
          continue;
        const [x, z] = marker.geometry.coordinates;
        active.add(marker.id);
        let sprite = sprites.get(marker.id);
        if (!sprite) {
          sprite = new THREE.Sprite(
            new THREE.SpriteMaterial({
              map: texture,
              depthTest: false,
              depthWrite: false,
              transparent: true,
            }),
          );
          sprite.renderOrder = 13;
          sprites.set(marker.id, sprite);
          group.add(sprite);
        }
        // Match the avatar's ground anchor and half-height lift used by the scene.
        const depth = Math.max(
          1,
          direction.set(x, 4, z).applyMatrix4(input.camera.matrixWorldInverse).z * -1,
        );
        const worldPerPixel =
          (2 * Math.tan(THREE.MathUtils.degToRad(input.camera.fov) / 2) * depth) /
          Math.max(1, input.height);
        const y = 7 + worldPerPixel * 12;
        const facing = location.rotationRadians;
        anchor.set(x, y, z).project(input.camera);
        ahead.set(x + Math.sin(facing) * 10, y, z - Math.cos(facing) * 10).project(input.camera);
        const dx = (ahead.x - anchor.x) * input.width;
        const dy = -(ahead.y - anchor.y) * input.height;
        const targetRotation = Math.atan2(-dx, -dy);
        const material = sprite.material as THREE.SpriteMaterial;
        const previous = material.rotation;
        const delta = Math.atan2(
          Math.sin(targetRotation - previous),
          Math.cos(targetRotation - previous),
        );
        material.rotation =
          previous + delta * (input.reducedMotion ? 1 : 1 - Math.exp(-input.dt * 16));
        sprite.position.set(x, y, z);
        sprite.scale.setScalar(worldPerPixel * 56);
        sprite.visible = anchor.z >= -1 && anchor.z <= 1 && Math.hypot(dx, dy) > 0.001;
      }
      for (const [id, sprite] of sprites) {
        if (active.has(id)) continue;
        group.remove(sprite);
        (sprite.material as THREE.SpriteMaterial).dispose();
        sprites.delete(id);
      }
    },
    dispose() {
      for (const sprite of sprites.values()) (sprite.material as THREE.SpriteMaterial).dispose();
      sprites.clear();
      texture.dispose();
      scene.remove(group);
    },
  };
}
