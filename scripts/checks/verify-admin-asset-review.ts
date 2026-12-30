/**
 * 运营素材批量审核校验：schema 去重、部分失败、幂等保护、事件与持久化、路由鉴权。
 *
 * 运行：pnpm admin:assets:review:check
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { contentAssetBatchReviewSchema } from '../../packages/schemas/src/content';

const tempDir = path.join(tmpdir(), `yct-admin-asset-review-${process.pid}-${Date.now()}`);
const assetStorePath = path.join(tempDir, 'content-asset-store.json');
const outboxPath = path.join(tempDir, 'event-outbox-store.json');
const adminApiTokenStorePath = path.join(tempDir, 'admin-api-tokens.json');
const adminToken = 'yct_admin_asset_review_check_token_0123456789';
const invalidAdminToken = 'yct_invalid_asset_review_check_token_0123456789';

// 必须先于业务模块加载：所有仓储都落到临时目录，隔离真实数据。
process.env.YCT_RUNTIME_ROOT = tempDir;
process.env.YCT_CONTENT_ASSET_STORE_PATH = assetStorePath;
process.env.YCT_EVENT_OUTBOX_STORE_PATH = outboxPath;
process.env.YCT_ADMIN_API_TOKEN_STORE_PATH = adminApiTokenStorePath;
process.env.YCT_ADMIN_API_TOKEN = adminToken;

const { listContentAssetRecords, writeContentAssetRecords } =
  await import('../../apps/web/lib/content-asset-store');
const { reviewContentAsset } = await import('../../apps/web/lib/content-asset-workflow');
const { POST: batchReviewRoute } =
  await import('../../apps/web/app/api/admin/operations/assets/batch-review/route');

type BatchRequest = Parameters<typeof batchReviewRoute>[0];
const batchUrl = 'http://localhost/api/admin/operations/assets/batch-review';
const timestamp = '2026-01-01T00:00:00.000Z';

function makeRecord(id: string, status: string, overrides: Record<string, unknown> = {}) {
  return {
    asset: {
      id,
      kind: 'image',
      fileName: `${id}.png`,
      mimeType: 'image/png',
      sizeBytes: 1024,
      url: `/content-assets/${id}.png`,
      status,
      uploadedBy: 'material_user_1',
      uploadedAt: timestamp,
      ...overrides,
    },
    sourceKind: 'upload',
    references: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

async function seed(records: ReturnType<typeof makeRecord>[]) {
  await writeContentAssetRecords(records);
}

async function readEvents(): Promise<
  Array<{ type: string; actor: { type: string; id?: string }; payload: Record<string, unknown> }>
> {
  try {
    const snapshot = JSON.parse(await readFile(outboxPath, 'utf8')) as {
      records?: Array<{
        type: string;
        event: {
          type: string;
          actor: { type: string; id?: string };
          payload: Record<string, unknown>;
        };
      }>;
    };
    return (snapshot.records ?? []).map((item) => item.event ?? (item as never));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function makeRequest(input: { token?: string; body?: unknown; rawBody?: string }): BatchRequest {
  const headers = new Headers();
  if (input.token) headers.set('x-yct-admin-api-token', input.token);
  if (input.body !== undefined || input.rawBody !== undefined) {
    headers.set('content-type', 'application/json');
  }
  return new Request(batchUrl, {
    method: 'POST',
    headers,
    body: input.rawBody ?? (input.body === undefined ? undefined : JSON.stringify(input.body)),
  }) as unknown as BatchRequest;
}

before(async () => {
  await mkdir(tempDir, { recursive: true });
});

after(async () => {
  await rm(tempDir, { force: true, recursive: true });
});

beforeEach(async () => {
  await rm(assetStorePath, { force: true });
  await rm(outboxPath, { force: true });
  await rm(adminApiTokenStorePath, { force: true });
});

test('批量审核 schema：去重 assetIds，拒绝空列表、超额与非法决定', () => {
  const parsed = contentAssetBatchReviewSchema.safeParse({
    assetIds: ['a1', ' a1 ', 'a2'],
    decision: 'approved',
  });
  assert.equal(parsed.success, true);
  if (!parsed.success) return;
  assert.deepEqual(parsed.data.assetIds, ['a1', 'a2']);

  for (const input of [
    { assetIds: [], decision: 'approved' },
    { assetIds: ['a'], decision: 'pending' },
    { assetIds: ['a'], decision: 'approved', reason: 'x'.repeat(501) },
    {
      assetIds: Array.from({ length: 101 }, (_, index) => `a${index}`),
      decision: 'approved',
    },
  ]) {
    assert.equal(contentAssetBatchReviewSchema.safeParse(input).success, false);
  }
});

test('单条审核重复提交返回 409，不覆盖已记录的审核人或驳回理由', async () => {
  await seed([makeRecord('asset_1', 'pending_review')]);
  const first = await reviewContentAsset({
    assetId: 'asset_1',
    actorId: 'admin_1',
    decision: 'rejected',
    reason: '图片不清晰',
  });
  assert.equal(first.ok, true);
  assert.equal(first.record?.asset.status, 'rejected');
  assert.equal(first.record?.asset.reviewReason, '图片不清晰');

  const second = await reviewContentAsset({
    assetId: 'asset_1',
    actorId: 'admin_2',
    decision: 'approved',
    reason: '想覆盖结果',
  });
  assert.equal(second.ok, false);
  assert.equal(second.status, 409);
  const [stored] = await listContentAssetRecords();
  assert.equal(stored.asset.status, 'rejected');
  assert.equal(stored.asset.reviewedBy, 'admin_1');
  assert.equal(stored.asset.reviewReason, '图片不清晰');
});

test('批量审核路由：部分失败按素材 ID 返回，成功项写入状态与事件', async () => {
  await seed([
    makeRecord('asset_pending_1', 'pending_review'),
    makeRecord('asset_pending_2', 'pending_review'),
    makeRecord('asset_done', 'approved', {
      reviewedBy: 'old_admin',
      reviewedAt: timestamp,
      reviewReason: '旧结果',
    }),
  ]);

  const response = await batchReviewRoute(
    makeRequest({
      token: adminToken,
      body: {
        assetIds: [
          'asset_pending_1',
          'asset_pending_2',
          'asset_done',
          'asset_missing',
          'asset_pending_1',
        ],
        decision: 'approved',
      },
    }),
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    ok: boolean;
    decision: string;
    reviewedCount: number;
    failed: Array<{ assetId: string; message: string }>;
  };
  assert.equal(body.ok, true);
  assert.equal(body.decision, 'approved');
  assert.equal(body.reviewedCount, 2);
  assert.deepEqual(
    body.failed.map((item) => item.assetId),
    ['asset_done', 'asset_missing'],
  );

  const records = await listContentAssetRecords();
  const byId = new Map(records.map((record) => [record.asset.id, record]));
  assert.equal(byId.get('asset_pending_1')?.asset.status, 'approved');
  assert.equal(byId.get('asset_pending_2')?.asset.status, 'approved');
  assert.equal(byId.get('asset_done')?.asset.status, 'approved');
  assert.equal(byId.get('asset_done')?.asset.reviewedBy, 'old_admin');
  assert.equal(byId.get('asset_done')?.asset.reviewReason, '旧结果');

  const events = (await readEvents()).filter((event) => event.type === 'ContentAssetReviewed');
  assert.deepEqual(events.map((event) => event.payload.assetId).sort(), [
    'asset_pending_1',
    'asset_pending_2',
  ]);
  assert.equal(
    events.every((event) => event.actor.id === 'remote-admin-api'),
    true,
  );
});

test('批量审核路由：驳回原因写入每个成功项，鉴权与非法请求返回可读错误', async () => {
  await seed([makeRecord('asset_1', 'pending_review'), makeRecord('asset_2', 'pending_review')]);
  const response = await batchReviewRoute(
    makeRequest({
      token: adminToken,
      body: { assetIds: ['asset_1', 'asset_2'], decision: 'rejected', reason: '  图片模糊  ' },
    }),
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as { reviewedCount: number; failed: unknown[] };
  assert.equal(body.reviewedCount, 2);
  assert.deepEqual(body.failed, []);
  const records = await listContentAssetRecords();
  assert.equal(
    records.every((record) => record.asset.status === 'rejected'),
    true,
  );
  assert.equal(
    records.every((record) => record.asset.reviewReason === '图片模糊'),
    true,
  );

  const unauthorized = await batchReviewRoute(
    makeRequest({
      token: invalidAdminToken,
      body: { assetIds: ['asset_1'], decision: 'approved' },
    }),
  );
  assert.equal(unauthorized.status, 401);
  assert.equal(
    ((await unauthorized.json()) as { error?: string }).error,
    'invalid_admin_api_token',
  );

  const malformed = await batchReviewRoute(
    makeRequest({ token: adminToken, rawBody: '{invalid-json' }),
  );
  assert.equal(malformed.status, 400);
  const malformedBody = (await malformed.json()) as { message?: string };
  assert.match(malformedBody.message ?? '', /批量审核参数不符合要求/);

  const empty = await batchReviewRoute(
    makeRequest({ token: adminToken, body: { assetIds: [], decision: 'approved' } }),
  );
  assert.equal(empty.status, 400);
});
