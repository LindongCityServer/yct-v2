/**
 * POI 投稿图片公开缓存隐私回归。
 *
 * 覆盖：published+public → 200 immutable；pending/rejected/private/archived → 404 no-store；
 * 状态仓储查询抛错 → 404 no-store（fail closed）。
 *
 * 运行：pnpm poi:image-cache:check
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import type { PoiSubmission } from '../../packages/contracts/src';
import { GET } from '../../apps/web/app/api/map/poi-submission-images/[imageId]/route';
import { isPublishedPublicPoiSubmissionImage } from '../../apps/web/lib/poi-submission-image-access';
import { listPublishedPublicPoiSubmissions } from '../../apps/web/lib/poi-submission-store';

const tempDir = await mkdtemp(path.join(os.tmpdir(), 'yct-poi-image-cache-'));
const uploadDir = path.join(tempDir, 'images');
const storePath = path.join(tempDir, 'poi-submission-store.json');
process.env.YCT_POI_SUBMISSION_IMAGE_UPLOAD_DIR = uploadDir;
process.env.YCT_POI_SUBMISSION_STORE_PATH = storePath;

const imageFileName = '0123456789abcdef01234567.png';
const imagePublicPath = `/api/map/poi-submission-images/${imageFileName}`;
const immutableCacheControl = 'public, max-age=31536000, immutable';

await mkdir(uploadDir, { recursive: true });
await writeFile(
  path.join(uploadDir, imageFileName),
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
);

after(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

function buildSubmission(
  id: string,
  patch: Partial<PoiSubmission> = {},
  imageUrls: string[] = [imagePublicPath],
): PoiSubmission {
  return {
    id,
    profileId: 'default',
    title: id,
    categoryId: 'commerce',
    imageUrls,
    geometry: { type: 'Rectangle', bounds: { minX: 0, minZ: 0, maxX: 10, maxZ: 10 } },
    visibility: 'public',
    status: 'published',
    submittedBy: 'tester',
    ...patch,
  };
}

async function writeStore(submissions: unknown[]): Promise<void> {
  await writeFile(storePath, JSON.stringify({ version: 1, submissions }, null, 2), 'utf8');
}

async function requestImage(fileName = imageFileName): Promise<Response> {
  return GET(new Request(`https://yct.local${imagePublicPath}`), {
    params: Promise.resolve({ imageId: fileName }),
  });
}

async function assertNotCachedNotFound(response: Response, label: string): Promise<void> {
  assert.equal(response.status, 404, label);
  assert.equal(response.headers.get('cache-control'), 'no-store', label);
}

test('POI 投稿图片公开缓存只对已发布公开投稿生效', async (t) => {
  await t.test('published + public → 200 immutable', async () => {
    await writeStore([buildSubmission('poi_published')]);

    const response = await requestImage();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), immutableCacheControl);
    assert.equal(response.headers.get('content-type'), 'image/png');
  });

  await t.test('绝对 URL 引用同样命中公开缓存', async () => {
    await writeStore([
      buildSubmission('poi_published_absolute', {}, [
        `https://yct.example/api/map/poi-submission-images/${imageFileName}`,
      ]),
    ]);

    const response = await requestImage();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), immutableCacheControl);
  });

  await t.test('pending_review → 404 no-store', async () => {
    await writeStore([buildSubmission('poi_pending', { status: 'pending_review' })]);

    await assertNotCachedNotFound(await requestImage(), 'pending_review');
  });

  await t.test('rejected → 404 no-store', async () => {
    await writeStore([buildSubmission('poi_rejected', { status: 'rejected' })]);

    await assertNotCachedNotFound(await requestImage(), 'rejected');
  });

  await t.test('private → 404 no-store', async () => {
    await writeStore([buildSubmission('poi_private', { visibility: 'private' })]);

    await assertNotCachedNotFound(await requestImage(), 'private');
  });

  await t.test('archived → 404 no-store', async () => {
    await writeStore([buildSubmission('poi_archived', { status: 'archived' })]);

    await assertNotCachedNotFound(await requestImage(), 'archived');
  });

  await t.test('仅被其他图片的公开投稿引用时 → 404 no-store', async () => {
    await writeStore([
      buildSubmission('poi_other_image', {}, [
        '/api/map/poi-submission-images/ffffffffffffffffffffffff.jpg',
      ]),
    ]);

    await assertNotCachedNotFound(await requestImage(), 'unreferenced image');
  });

  await t.test('状态仓储查询抛错 → 404 no-store（fail closed）', async () => {
    // submittedAt 非字符串会让 listPublishedPublicPoiSubmissions 的排序抛错。
    await writeStore([
      buildSubmission('poi_broken_a', { submittedAt: 1 as never }),
      buildSubmission('poi_broken_b', { submittedAt: 2 as never }),
    ]);
    await assert.rejects(() => listPublishedPublicPoiSubmissions());

    await assertNotCachedNotFound(await requestImage(), 'query failure');
  });

  await t.test('状态查询依赖抛错时访问判定返回 false', async () => {
    const visible = await isPublishedPublicPoiSubmissionImage(imageFileName, async () => {
      throw new Error('store unavailable');
    });
    assert.equal(visible, false);
  });
});
