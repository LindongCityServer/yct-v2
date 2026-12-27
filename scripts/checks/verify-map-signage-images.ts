import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { POST as upload } from '../../apps/web/app/api/admin/map/signage/upload/route';
import { GET as readImage } from '../../apps/web/app/api/map/signage-images/[imageId]/route';
import { GET as readPoiImage } from '../../apps/web/app/api/map/poi-submission-images/[imageId]/route';
import {
  addDraftMapSignageAsset,
  readMapSignageSnapshot,
  replaceMapSignageSnapshot,
} from '../../apps/web/lib/map-signage-store';
import { clearPublishedPublicPoiSubmissionImageCache } from '../../apps/web/lib/poi-submission-image-access';

// Windows 下避免在同一进程加载仓库根目录与 web 的两版 libvips。
const sharp = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  'sharp',
) as typeof import('sharp').default;
const root = await mkdtemp(path.join(os.tmpdir(), 'yct-signage-images-'));
const adminToken = randomUUID();
const originalEnv = process.env;
let imageDir: string;
let poiDir: string;

beforeEach(async () => {
  const dir = await mkdtemp(path.join(root, 'case-'));
  imageDir = path.join(dir, 'signage');
  poiDir = path.join(dir, 'poi');
  process.env = {
    ...originalEnv,
    YCT_RUNTIME_ROOT: dir,
    YCT_ADMIN_API_TOKEN: adminToken,
    YCT_MAP_SIGNAGE_STORE_PATH: path.join(dir, 'snapshot.json'),
    YCT_MAP_SIGNAGE_IMAGE_DIR: imageDir,
    YCT_POI_SUBMISSION_IMAGE_UPLOAD_DIR: poiDir,
    YCT_POI_SUBMISSION_STORE_PATH: path.join(dir, 'poi.json'),
    YCT_EVENT_OUTBOX_STORE_PATH: path.join(dir, 'outbox.json'),
    YCT_SESSION_STORE_PATH: path.join(dir, 'sessions.json'),
  };
  clearPublishedPublicPoiSubmissionImageCache();
  assert.equal((await readMapSignageSnapshot()).revision, 0);
});

after(async () => {
  process.env = originalEnv;
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('yct-signage-images-'));
  await rm(root, { recursive: true, force: true });
});

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const fixture = (width = 128, height = 64) =>
  sharp({ create: { width, height, channels: 3, background: '#125f28' } });

function request(url: string, admin: boolean, body?: FormData | string) {
  const headers = new Headers();
  if (admin) headers.set('x-yct-admin-api-token', adminToken);
  return Object.assign(
    new Request(`https://yct.local${url}`, { headers, method: body ? 'POST' : 'GET', body }),
    {
      cookies: { get: () => undefined },
    },
  ) as unknown as Parameters<typeof upload>[0];
}

function post(
  bytes: Buffer,
  type: string,
  { admin = true, name = '非哈希的客户端文件名.jpg', kind = 'exit_direction' } = {},
) {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(bytes)], name, { type }));
  form.set('title', '东出口');
  form.set('kind', kind);
  return upload(request('/api/admin/map/signage/upload', admin, form));
}

function get(imageId: string, admin = false) {
  return readImage(request(`/api/map/signage-images/${imageId}`, admin), {
    params: Promise.resolve({ imageId }),
  });
}

function missing(response: Response) {
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('cache-control'), 'no-store');
}

async function visible(response: Response, bytes: Buffer, type = 'image/png') {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('content-type'), type);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
}

async function setStatus(id: string, status: 'published' | 'archived') {
  const current = await readMapSignageSnapshot();
  const target = current.assets.find((asset) => asset.id === id);
  assert.ok(target);
  assert.notEqual(target.status, status);
  const result = await replaceMapSignageSnapshot({
    actorId: 'tester',
    update: {
      baseRevision: current.revision,
      assets: current.assets.map((asset) => (asset.id === id ? { ...asset, status } : asset)),
      placements: [],
      junctions: [],
    },
  });
  assert.ok(result.ok);
  const saved = await readMapSignageSnapshot();
  assert.equal(saved.revision, current.revision + 1);
  assert.equal(saved.assets.find((asset) => asset.id === id)?.status, status);
}

for (const [format, extension] of [
  ['png', 'png'],
  ['jpeg', 'jpg'],
  ['webp', 'webp'],
] as const) {
  test(`${format}: 上传使用真实尺寸、原始字节哈希和专用目录；重复上传不增加修订`, async () => {
    const bytes = await fixture()[format]().toBuffer();
    const sha256 = digest(bytes);
    const fileName = `${sha256.slice(0, 24)}.${extension}`;
    const type = `image/${format}`;
    const first = await post(bytes, type);
    assert.equal(first.status, 201);
    const { asset, snapshotRevision, created } = await first.json();
    assert.equal(created, true);
    assert.equal(snapshotRevision, 1);
    assert.equal(asset.status, 'draft');
    assert.equal(asset.imageUrl, `/api/map/signage-images/${fileName}`);
    assert.equal(asset.sha256, sha256);
    assert.equal(asset.pixelWidth, 128);
    assert.equal(asset.pixelHeight, 64);
    assert.deepEqual((await readMapSignageSnapshot()).assets, [asset]);
    assert.deepEqual(await readFile(path.join(imageDir, fileName)), bytes);
    await assert.rejects(readdir(poiDir), { code: 'ENOENT' });
    const again = await post(bytes, type, { name: 'another.png' });
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), { asset, snapshotRevision, created: false });
    assert.equal((await readMapSignageSnapshot()).revision, 1);
    assert.deepEqual(await readdir(imageDir), [fileName]);
    missing(await get(fileName));
    await visible(await get(fileName, true), bytes, type);
    await setStatus(asset.id, 'published');
    await visible(await get(fileName), bytes, type);
    await setStatus(asset.id, 'archived');
    missing(await get(fileName));
  });
}

test('LDSign、LDSignal 可复用同一图片，公开权限取决于是否还有已发布的资产', async () => {
  const bytes = await fixture(64, 32).png().toBuffer();
  const imageId = `${digest(bytes).slice(0, 24)}.png`;
  for (const kind of ['road_guide', 'traffic_signal']) {
    const before = await readMapSignageSnapshot();
    const response = await post(bytes, 'image/png', { kind });
    assert.equal(response.status, 201);
    const { asset } = await response.json();
    assert.equal(asset.kind, kind);
    assert.equal(asset.imageUrl, `/api/map/signage-images/${imageId}`);
    assert.equal((await readMapSignageSnapshot()).revision, before.revision + 1);
  }
  const { assets } = await readMapSignageSnapshot();
  assert.equal(assets.length, 2);
  assert.deepEqual(await readdir(imageDir), [imageId]);
  await setStatus(assets[1].id, 'published');
  await visible(await get(imageId), bytes);
  await setStatus(assets[0].id, 'published');
  await setStatus(assets[1].id, 'archived');
  await visible(await get(imageId), bytes);
  await setStatus(assets[0].id, 'archived');
  missing(await get(imageId));
});

test('未授权、无效请求、伪造类型、截断像素数据和越界尺寸均不能写入', async () => {
  const png = await fixture().png().toBuffer();
  assert.equal((await post(png, 'image/png', { admin: false })).status, 401);
  assert.equal((await post(png, 'image/png', { kind: 'invalid' })).status, 400);
  assert.equal(
    (await upload(request('/api/admin/map/signage/upload', true, 'invalid'))).status,
    400,
  );
  const truncated = png.subarray(0, png.length - 35);
  assert.equal((await sharp(truncated).metadata()).width, 128, '已能读头部，仍必须验证像素');
  for (const [bytes, type] of [
    [png, 'image/jpeg'],
    [truncated, 'image/png'],
    [Buffer.alloc(0), 'image/png'],
    [Buffer.alloc(8 * 1024 * 1024 + 1), 'image/png'],
    [await fixture(63).png().toBuffer(), 'image/png'],
    [await fixture(128, 31).webp().toBuffer(), 'image/webp'],
    [await fixture(8193).jpeg().toBuffer(), 'image/jpeg'],
    [await fixture().gif().toBuffer(), 'image/png'],
  ] as const) {
    const response = await post(bytes, type);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'invalid_signage_image');
    assert.equal((await readMapSignageSnapshot()).revision, 0);
  }
  await assert.rejects(readdir(imageDir), { code: 'ENOENT' });
  await assert.rejects(readdir(poiDir), { code: 'ENOENT' });
});

test('旧版只允许读取已登记且内容匹配的标志，不改变普通 POI 权限', async () => {
  const bytes = await fixture(96, 32).png().toBuffer();
  const sha256 = digest(bytes);
  const imageId = `${sha256.slice(0, 24)}.png`;
  const legacy = path.join(poiDir, imageId);
  await mkdir(poiDir);
  await writeFile(legacy, bytes);
  missing(await get(imageId, true));
  missing(await get(imageId));
  for (const invalid of ['%xx', `../${imageId}`, `${imageId}.gif`])
    missing(await get(invalid, true));
  const draft = await addDraftMapSignageAsset({
    actorId: 'tester',
    title: '旧版',
    kind: 'place_direction',
    sha256,
    imageUrl: `/api/map/signage-images/${imageId}`,
    pixelWidth: 96,
    pixelHeight: 32,
  });
  assert.ok(draft.created);
  assert.equal(draft.snapshot.revision, 1);
  assert.deepEqual((await readMapSignageSnapshot()).assets, [draft.asset]);
  missing(await get(imageId));
  await visible(await get(imageId, true), bytes);
  await setStatus(draft.asset.id, 'published');
  await visible(await get(imageId), bytes);
  missing(
    await readPoiImage(request(`/api/map/poi-submission-images/${imageId}`, false), {
      params: Promise.resolve({ imageId }),
    }),
  );
  const different = await fixture(96, 32).png({ compressionLevel: 9 }).toBuffer();
  assert.notEqual(digest(different), sha256);
  await writeFile(legacy, different);
  missing(await get(imageId));
  missing(await get(imageId, true));
  await writeFile(legacy, bytes);
  await mkdir(imageDir);
  await writeFile(path.join(imageDir, imageId), 'damaged');
  missing(await get(imageId)); // 不能在新目录出错时悄悄回退到 POI。
});

test('旧记录仅有哈希前缀正确或尺寸不符均拒绝读取', async () => {
  await mkdir(poiDir);
  for (const mismatch of ['digest', 'dimensions']) {
    const bytes = await fixture(mismatch === 'digest' ? 96 : 128, 48)
      .webp()
      .toBuffer();
    const sha256 = digest(bytes);
    const imageId = `${sha256.slice(0, 24)}.webp`;
    await writeFile(path.join(poiDir, imageId), bytes);
    const current = await readMapSignageSnapshot();
    const draft = await addDraftMapSignageAsset({
      actorId: 'tester',
      title: '不一致的旧版记录',
      kind: 'place_direction',
      sha256: mismatch === 'digest' ? `${sha256.slice(0, 24)}${'0'.repeat(40)}` : sha256,
      imageUrl: `/api/map/signage-images/${imageId}`,
      pixelWidth: 96,
      pixelHeight: 48,
    });
    assert.ok(draft.created);
    assert.equal((await readMapSignageSnapshot()).revision, current.revision + 1);
    await setStatus(draft.asset.id, 'published');
    missing(await get(imageId));
    missing(await get(imageId, true));
  }
});

test('存储失败按服务端错误处理且不返回路径', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  await writeFile(imageDir, 'not a directory');
  const response = await post(await fixture().png().toBuffer(), 'image/png');
  assert.equal(response.status, 500);
  const result = await response.json();
  assert.equal(result.error, 'signage_upload_failed');
  assert.ok(!result.message.includes(root));
  assert.equal((await readMapSignageSnapshot()).revision, 0);
});

test('客户端文件名不可信：按内容落盘为 sha256 前 24 位，并按落盘名回读', async () => {
  const bytes = await fixture(128, 64).jpeg().toBuffer();
  const sha256 = digest(bytes);
  const storedName = `${sha256.slice(0, 24)}.jpg`;
  // 客户端声明 .PNG，但内容与类型都是 JPEG：落盘名与 imageUrl 只能用内容推导。
  const response = await post(bytes, 'image/jpeg', { name: '出口指路牌.PNG' });
  assert.equal(response.status, 201);
  const { asset } = await response.json();
  assert.equal(asset.imageUrl, `/api/map/signage-images/${storedName}`);
  assert.equal(asset.sha256, sha256);
  assert.deepEqual(await readdir(imageDir), [storedName]);
  // 客户端原始文件名既不能落盘，也不能当作读取路径。
  missing(
    await readImage(
      request(`/api/map/signage-images/${encodeURIComponent('出口指路牌.PNG')}`, false),
      { params: Promise.resolve({ imageId: encodeURIComponent('出口指路牌.PNG') }) },
    ),
  );
  missing(await get(storedName));
  await setStatus(asset.id, 'published');
  await visible(await get(storedName), bytes, 'image/jpeg');
});

test('资产写入失败时清理本次刚落盘的图片，不留孤儿文件', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const bytes = await fixture().png().toBuffer();
  // 仓储路径指向目录：图片能落盘，但快照读取/写入必然失败。
  const storePath = path.join(path.dirname(imageDir), 'store-as-directory');
  await mkdir(storePath);
  process.env.YCT_MAP_SIGNAGE_STORE_PATH = storePath;
  const response = await post(bytes, 'image/png');
  assert.equal(response.status, 500);
  const result = await response.json();
  assert.equal(result.error, 'signage_upload_failed');
  assert.ok(!result.message.includes(root));
  assert.deepEqual(await readdir(imageDir), []);
});
