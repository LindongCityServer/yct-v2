/**
 * POI 投稿图片访问控制与缓存隐私回归。
 *
 * 覆盖：
 * - 匿名：published+public → 200 immutable；pending/rejected/private/archived → 404 no-store；
 * - 管理员：任意投稿图片 → 200 private, no-store；不存在 → 404 no-store；
 * - 状态仓储查询抛错 → 404 no-store（fail closed）；
 * - 低清占位接口同样按发布态判定，管理员预览走私有缓存；
 * - 发布态集合进程内 TTL 缓存命中与主动失效。
 *
 * 运行：pnpm poi:image-cache:check
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import type { NextRequest } from 'next/server';
import type { PoiSubmission } from '../../packages/contracts/src';
import { GET as imagePlaceholderRoute } from '../../apps/web/app/api/image-placeholder/route';
import { GET as poiSubmissionImageRoute } from '../../apps/web/app/api/map/poi-submission-images/[imageId]/route';
import {
  clearPublishedPublicPoiSubmissionImageCache,
  isPublishedPublicPoiSubmissionImage,
  publishedPoiSubmissionImageCacheTtlMs,
} from '../../apps/web/lib/poi-submission-image-access';
import {
  listPublishedPublicPoiSubmissions,
  updateLocalPoiSubmission,
} from '../../apps/web/lib/poi-submission-store';

const tempDir = await mkdtemp(path.join(os.tmpdir(), 'yct-poi-image-cache-'));
const uploadDir = path.join(tempDir, 'images');
const storePath = path.join(tempDir, 'poi-submission-store.json');
process.env.YCT_POI_SUBMISSION_IMAGE_UPLOAD_DIR = uploadDir;
process.env.YCT_POI_SUBMISSION_STORE_PATH = storePath;
process.env.YCT_IMAGE_PLACEHOLDER_CACHE_DIR = path.join(tempDir, 'placeholders');

const imageFileName = '0123456789abcdef01234567.png';
const missingImageFileName = 'ffffffffffffffffffffffff.png';
const imagePublicPath = `/api/map/poi-submission-images/${imageFileName}`;
const immutableCacheControl = 'public, max-age=31536000, immutable';

// 1×1 透明 PNG，保证 sharp 能生成低清占位。
const imageBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const adminApiToken = 'yct_admin_test_0123456789abcdef';
process.env.YCT_ADMIN_API_TOKEN = adminApiToken;

await mkdir(uploadDir, { recursive: true });
await writeFile(path.join(uploadDir, imageFileName), imageBytes);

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
  clearPublishedPublicPoiSubmissionImageCache();
  await writeStoreWithoutInvalidatingCache(submissions);
}

async function writeStoreWithoutInvalidatingCache(submissions: unknown[]): Promise<void> {
  await writeFile(storePath, JSON.stringify({ version: 1, submissions }, null, 2), 'utf8');
}

function createRequest(url: string, options: { admin?: boolean } = {}): NextRequest {
  const headers = new Headers();
  if (options.admin) {
    headers.set('x-yct-admin-api-token', adminApiToken);
  }
  const request = new Request(url, { headers });
  return Object.assign(request, {
    nextUrl: new URL(url),
    cookies: { get: () => undefined },
  }) as unknown as NextRequest;
}

async function requestImage(
  fileName = imageFileName,
  options: { admin?: boolean } = {},
): Promise<Response> {
  return poiSubmissionImageRoute(createRequest(`https://yct.local${imagePublicPath}`, options), {
    params: Promise.resolve({ imageId: fileName }),
  });
}

async function requestPlaceholder(
  fileName = imageFileName,
  options: { admin?: boolean } = {},
): Promise<Response> {
  const url = new URL('https://yct.local/api/image-placeholder');
  url.searchParams.set('url', `/api/map/poi-submission-images/${fileName}`);
  url.searchParams.set('w', '32');
  return imagePlaceholderRoute(createRequest(url.toString(), options));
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
        `/api/map/poi-submission-images/${missingImageFileName}`,
      ]),
    ]);

    await assertNotCachedNotFound(await requestImage(), 'unreferenced image');
  });

  await t.test('仓储损坏时记录日志且不泄露图片', async (t) => {
    const warn = t.mock.method(console, 'warn', () => undefined);
    await writeFile(storePath, '{ invalid json', 'utf8');
    clearPublishedPublicPoiSubmissionImageCache();

    await assertNotCachedNotFound(await requestImage(), 'corrupt store');
    assert.ok(warn.mock.callCount() > 0, '仓储读取失败应留下日志');
  });

  await t.test('状态仓储查询抛错 → 404 no-store（fail closed）', async () => {
    // submittedAt 非字符串会让 listPublishedPublicPoiSubmissions 的排序抛错。
    await writeStore([
      buildSubmission('poi_broken_a', { submittedAt: 1 as never }),
      buildSubmission('poi_broken_b', { submittedAt: 2 as never }),
    ]);
    await assert.rejects(() => listPublishedPublicPoiSubmissions());
    assert.equal(await isPublishedPublicPoiSubmissionImage(imageFileName), false);

    await assertNotCachedNotFound(await requestImage(), 'query failure');
  });
});

test('管理员可读取未发布投稿图片，响应不进入公共缓存', async (t) => {
  await t.test('管理员取 pending_review → 200 private, no-store；匿名同图 → 404 no-store', async () => {
    await writeStore([buildSubmission('poi_pending_review', { status: 'pending_review' })]);

    const adminResponse = await requestImage(imageFileName, { admin: true });
    assert.equal(adminResponse.status, 200);
    assert.equal(adminResponse.headers.get('cache-control'), 'private, no-store');

    await assertNotCachedNotFound(await requestImage(), 'anonymous pending_review');
  });

  await t.test('管理员取不存在图片 → 404 no-store', async () => {
    await writeStore([buildSubmission('poi_pending_review', { status: 'pending_review' })]);

    await assertNotCachedNotFound(
      await requestImage(missingImageFileName, { admin: true }),
      'admin missing image',
    );
  });

  await t.test('管理员取已发布公开图片同样是 private, no-store', async () => {
    await writeStore([buildSubmission('poi_published')]);

    const response = await requestImage(imageFileName, { admin: true });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
  });
});

test('低清占位接口不绕过投稿图片发布态', async (t) => {
  await t.test('匿名取 pending_review 占位图 → 404 no-store', async () => {
    await writeStore([buildSubmission('poi_pending_review', { status: 'pending_review' })]);

    await assertNotCachedNotFound(await requestPlaceholder(), 'anonymous placeholder');
  });

  await t.test('管理员取 pending_review 占位图 → 200 private, no-store', async () => {
    await writeStore([buildSubmission('poi_pending_review', { status: 'pending_review' })]);

    const response = await requestPlaceholder(imageFileName, { admin: true });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('content-type'), 'image/webp');
  });

  await t.test('匿名取 published + public 占位图 → 200', async () => {
    await writeStore([buildSubmission('poi_published')]);

    const response = await requestPlaceholder();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/webp');
  });
});

test('发布态缓存主动失效与 TTL 兜底', async (t) => {
  await t.test('缓存为 published 后转 private → 主动失效立即 404', async () => {
    await writeStore([buildSubmission('poi_becoming_private')]);
    assert.equal((await requestImage()).status, 200);

    // 走真实状态写入路径：writeSnapshot 递增 storeRevision，下一次读取立即重建。
    await updateLocalPoiSubmission('poi_becoming_private', (current) => ({
      ...current,
      visibility: 'private',
    }));

    await assertNotCachedNotFound(await requestImage(), 'after visibility update');
  });

  await t.test(
    `绕过仓储写入时旧判据最长存活 ${publishedPoiSubmissionImageCacheTtlMs}ms`,
    async (t) => {
      t.mock.timers.enable({ apis: ['Date'] });
      await writeStore([buildSubmission('poi_published')]);
      assert.equal((await requestImage()).status, 200);

      // 直接改文件不会递增 storeRevision，只能依赖 TTL 兜底。
      await writeStoreWithoutInvalidatingCache([
        buildSubmission('poi_pending_review', { status: 'pending_review' }),
      ]);
      assert.equal((await requestImage()).status, 200, 'TTL 内仍命中旧判据');

      t.mock.timers.tick(publishedPoiSubmissionImageCacheTtlMs + 1);
      await assertNotCachedNotFound(await requestImage(), 'after ttl');
    },
  );
});
