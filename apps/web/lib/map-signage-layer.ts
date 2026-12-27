import type { PublicMapSignageSnapshot } from '@yct/contracts';
import * as THREE from 'three';
import {
  buildMapSignIndex,
  getMapSignPlaneYawRadians,
  getMapSignSceneY,
  getNearbyMapSigns,
  isMapSignNearView,
  type MapSignEntry,
  type MapSignView,
} from './map-signage-renderer';

type SignMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

/** 在牌面局部坐标内安装支架，整组绕 Y 轴旋转；宽高始终使用游戏格数，不随镜头缩放。 */
function createSignNode(entry: MapSignEntry, getTexture: (url: string) => THREE.Texture) {
  const { placement, frontUrl, backUrl } = entry;
  const { widthBlocks: width, heightBlocks: height, mountKind } = placement;
  const y = getMapSignSceneY(placement);
  const group = new THREE.Group();
  group.position.set(placement.x, 0, placement.z);
  group.rotation.y = getMapSignPlaneYawRadians(placement.yawDegrees);
  const meshes: SignMesh[] = [];
  const add = (mesh: SignMesh, x: number, y: number, z = 0) => {
    mesh.position.set(x, y, z);
    group.add(mesh);
    meshes.push(mesh);
  };
  const face = (url: string, back: boolean) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({
        map: getTexture(url),
        side: THREE.FrontSide,
        transparent: true,
        alphaTest: 0.01,
      }),
    );
    // 两个单面平面各自使用正常 UV，未提供背面时从背后不会读到镜像文字。
    if (back) mesh.rotation.y = Math.PI;
    mesh.userData.markerId = placement.markerId;
    mesh.renderOrder = 4;
    add(mesh, 0, y);
  };
  face(frontUrl, false);
  if (backUrl) face(backUrl, true);

  const support = (geometry: THREE.BufferGeometry, x: number, y: number, z = 0) => {
    const material = new THREE.MeshBasicMaterial({ color: 0x68737b, transparent: true });
    add(new THREE.Mesh(geometry, material), x, y, z);
  };
  const pole = (x: number, h: number) => {
    if (h > 0) support(new THREE.CylinderGeometry(0.13, 0.13, h, 8), x, h / 2);
  };
  const top = y + height / 2;
  if (mountKind === 'pole') {
    pole(0, y - height / 2);
  } else if (mountKind === 'wall') {
    support(new THREE.BoxGeometry(0.25, 0.25, 0.6), 0, y, -0.3);
  } else if (mountKind === 'cantilever' || mountKind === 'gantry') {
    const offset = width / 2 + 0.2;
    pole(-offset, top + 0.1);
    if (mountKind === 'gantry') pole(offset, top + 0.1);
    support(new THREE.BoxGeometry(2 * offset, 0.2, 0.2), 0, top + 0.1);
  }
  return { group, meshes };
}

/** 每个场景独立持有近景网格和纹理；不要复用底图瓦片的缓存、权限或生命周期。 */
export function createMapSignageLayer(loader: Pick<THREE.TextureLoader, 'load'>) {
  const group = new THREE.Group();
  const active = new Map<MapSignEntry, ReturnType<typeof createSignNode>>();
  const textures = new Map<string, THREE.Texture>();
  let snapshot: PublicMapSignageSnapshot | null = null;
  let revision: number | undefined;
  let worldId: string | undefined;
  let index: ReturnType<typeof buildMapSignIndex> | undefined;
  let lastView: MapSignView | undefined;

  const getTexture = (url: string) => {
    const cached = textures.get(url);
    if (cached) return cached;
    const texture = loader.load(url, () => {
      // 失效的异步加载不得重新显示旧世界或旧修订的牌面。
      if (textures.get(url) === texture) lastView = undefined;
    });
    texture.colorSpace = THREE.SRGBColorSpace;
    textures.set(url, texture);
    return texture;
  };

  const remove = (entry: MapSignEntry, node: ReturnType<typeof createSignNode>) => {
    group.remove(node.group);
    for (const mesh of node.meshes) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    active.delete(entry);
  };

  const clear = () => {
    for (const [entry, node] of active) remove(entry, node);
    for (const texture of textures.values()) texture.dispose();
    textures.clear();
    group.visible = false;
    lastView = undefined;
  };

  const update = (
    next: PublicMapSignageSnapshot | null,
    nextWorldId: string | undefined,
    view: MapSignView,
  ) => {
    if (next !== snapshot || next?.revision !== revision || nextWorldId !== worldId) {
      clear();
      snapshot = next;
      revision = next?.revision;
      worldId = nextWorldId;
      index = undefined;
    }
    if (!snapshot || !worldId || !isMapSignNearView(view)) {
      if (group.visible) clear();
      return;
    }
    if (
      lastView &&
      lastView.x === view.x &&
      lastView.z === view.z &&
      lastView.distance === view.distance
    )
      return;
    lastView = { ...view };
    group.visible = true;
    index ??= buildMapSignIndex(snapshot, worldId);
    const nearby = getNearbyMapSigns(index, view);
    for (const [entry, node] of active) {
      if (!nearby.has(entry)) remove(entry, node);
    }
    const used = new Set<string>();
    for (const [entry, opacity] of nearby) {
      used.add(entry.frontUrl);
      if (entry.backUrl) used.add(entry.backUrl);
      let node = active.get(entry);
      if (!node) {
        node = createSignNode(entry, getTexture);
        group.add(node.group);
        active.set(entry, node);
      }
      // TextureLoader 完成前 image 为空，失败时也不展示空白牌或留下虚假命中区。
      node.group.visible = false;
      for (const mesh of node.meshes) {
        const { material } = mesh;
        material.opacity = opacity;
        mesh.visible = !material.map || Boolean(material.map.image);
        if (material.map && mesh.visible) node.group.visible = true;
      }
    }
    for (const [url, texture] of textures) {
      if (!used.has(url)) {
        texture.dispose();
        textures.delete(url);
      }
    }
  };

  const pickMarkerId = (raycaster: THREE.Raycaster): string | undefined => {
    // Raycaster 不检查父层 visible，也不会排除透明、正在加载或无贴图的支架。
    if (!group.visible) return undefined;
    const faces: SignMesh[] = [];
    for (const node of active.values()) {
      if (!node.group.visible) continue;
      for (const mesh of node.meshes) {
        const { material } = mesh;
        if (mesh.visible && material.visible && material.map?.image && material.opacity > 0.06) {
          faces.push(mesh);
        }
      }
    }
    return raycaster.intersectObjects(faces, false)[0]?.object.userData.markerId;
  };

  return { group, update, pickMarkerId, dispose: clear };
}
