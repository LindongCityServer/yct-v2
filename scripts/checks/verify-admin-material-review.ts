/**
 * 后台物料审核校验：批量通过 / 驳回接口与单个草稿 PNG 预览。
 *
 * 运行：pnpm admin:materials:review:check
 *
 * 覆盖：
 * 1. 批量审核 schema：draftIds 去重、数量上限、决定与原因校验；
 * 2. 批量审核 workflow：全部成功、部分失败（不存在 / 非待审核）、状态写入与
 *    MaterialDraftReviewed 事件，重复 draftId 只审核一次；
 * 3. 批量审核路由：requireYctAdmin 鉴权、中文校验报错与 issues、成功响应结构；
 * 4. 草稿预览 workflow：草稿不存在 404、允许未发布模板版本、系统模板真实出图且
 *    尺寸与画布一致、字段 / 画布校验失败返回 400；
 * 5. 草稿预览路由：image/png 与 no-store、宽高响应头、PNG 字节与尺寸头一致；
 *    预览不写导出审计、不发事件。
 *
 * 所有仓储都指向临时目录，不读写真实运行数据。
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { MaterialDraft, MaterialTemplateRecord } from '@yct/contracts';
import {
  BUS_STOP_TERMINAL_TEMPLATE_ID,
  ROAD_NAME_DIRECTION_TEMPLATE_ID,
} from '../../apps/web/lib/material-template-ids';
// 从源码相对路径导入：根目录脚本无法解析 workspace 包名，但相对路径会沿用包内依赖。
import { materialBatchReviewSchema } from '../../packages/schemas/src/materials';

const tempDir = path.join(tmpdir(), `yct-admin-material-review-${process.pid}-${Date.now()}`);
const templateStorePath = path.join(tempDir, 'material-template-store.json');
const draftStorePath = path.join(tempDir, 'material-draft-store.json');
const outboxPath = path.join(tempDir, 'event-outbox-store.json');
const auditStorePath = path.join(tempDir, 'material-export-audit-store.json');
const adminApiTokenStorePath = path.join(tempDir, 'admin-api-tokens.json');

// 必须先于业务模块加载：所有仓储都落到临时目录，隔离真实数据。
process.env.YCT_RUNTIME_ROOT = tempDir;
process.env.YCT_MATERIAL_TEMPLATE_STORE_PATH = templateStorePath;
process.env.YCT_MATERIAL_DRAFT_STORE_PATH = draftStorePath;
process.env.YCT_EVENT_OUTBOX_STORE_PATH = outboxPath;
process.env.YCT_MATERIAL_EXPORT_AUDIT_STORE_PATH = auditStorePath;
process.env.YCT_ADMIN_API_TOKEN_STORE_PATH = adminApiTokenStorePath;
process.env.YCT_ADMIN_API_TOKEN = 'yct_admin_material_review_check_token_0123456789';

const { findMaterialDraft, writeMaterialDraft } =
  await import('../../apps/web/lib/material-draft-store');
const { listMaterialExportAuditRecords } =
  await import('../../apps/web/lib/material-export-audit-store');
const { writeMaterialTemplateRecord } = await import('../../apps/web/lib/material-template-store');
const { prepareAdminMaterialDraftPreview, reviewManualMaterialDrafts } =
  await import('../../apps/web/lib/material-workflow');
const { POST: batchReviewRoute } =
  await import('../../apps/web/app/api/admin/materials/drafts/batch-review/route');
const { GET: draftPreviewRoute } =
  await import('../../apps/web/app/api/admin/materials/drafts/[draftId]/preview/route');

type BatchRouteRequest = Parameters<typeof batchReviewRoute>[0];
type PreviewRouteRequest = Parameters<typeof draftPreviewRoute>[0];

const adminId = 'remote-admin-api';
const adminToken = process.env.YCT_ADMIN_API_TOKEN ?? '';
const batchRouteUrl = 'http://localhost/api/admin/materials/drafts/batch-review';
const invalidAdminToken = 'yct_invalid_material_review_check_token_0123456789';
const timestamp = '2026-01-01T00:00:00.000Z';

const roadInput: Record<string, string> = {
  signColor: '#004796',
  roadName: '临东大道',
  roadNamePinyin: 'LINDONG DADAO',
  directionMode: 'east_west',
  arrowMode: 'dual_arrow',
};
const roadCanvas = {
  widthM: 2,
  heightM: 1,
  pxPerMeter: 128,
  alignToTile: true,
  tileSizePx: 128,
};

const unpublishedTemplateId = 'check_material_unpublished_preview';
const unpublishedTemplate: MaterialTemplateRecord = {
  id: unpublishedTemplateId,
  versions: [
    {
      version: 1,
      status: 'draft',
      title: '校验用未发布模板',
      family: 'custom',
      source:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 64"><rect width="128" height="64" fill="#004796"/><text x="64" y="38" fill="#ffffff" font-family="HarmonyOS Sans SC, sans-serif" font-size="20" font-weight="700" text-anchor="middle">{{title}}</text></svg>',
      fields: [{ key: 'title', label: '标题', kind: 'text', required: true, maxLength: 24 }],
      defaultCanvas: {
        widthM: 1,
        heightM: 0.5,
        pxPerMeter: 128,
        alignToTile: false,
        tileSizePx: 128,
      },
      createdBy: 'check-admin-material-review',
      createdAt: timestamp,
    },
  ],
};

before(async () => {
  await mkdir(tempDir, { recursive: true });
});

after(async () => {
  await rm(tempDir, { force: true, recursive: true });
});

beforeEach(async () => {
  await rm(templateStorePath, { force: true });
  await rm(draftStorePath, { force: true });
  await rm(outboxPath, { force: true });
  await rm(auditStorePath, { force: true });
  await rm(adminApiTokenStorePath, { force: true });
});

function makeDraft(
  overrides: Partial<MaterialDraft> & Pick<MaterialDraft, 'id' | 'status'>,
): MaterialDraft {
  return {
    templateId: ROAD_NAME_DIRECTION_TEMPLATE_ID,
    templateVersion: 1,
    input: { ...roadInput },
    canvas: { ...roadCanvas },
    createdBy: 'material_user_1',
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

async function seedDraft(
  overrides: Partial<MaterialDraft> & Pick<MaterialDraft, 'id' | 'status'>,
): Promise<MaterialDraft> {
  const draft = makeDraft(overrides);
  await writeMaterialDraft(draft);
  return draft;
}

interface OutboxEventRecord {
  type: string;
  status?: string;
  event: {
    type: string;
    actor: { type: string; id?: string };
    payload: {
      draftId?: string;
      decision?: string;
      reviewerId?: string;
      reviewedAt?: string;
      reason?: string;
    };
  };
}

async function readOutboxRecords(): Promise<OutboxEventRecord[]> {
  try {
    const snapshot = JSON.parse(await readFile(outboxPath, 'utf8')) as {
      records?: OutboxEventRecord[];
    };
    return snapshot.records ?? [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

async function readReviewedEvents(): Promise<OutboxEventRecord[]> {
  return (await readOutboxRecords()).filter((record) => record.type === 'MaterialDraftReviewed');
}

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** 直接读 PNG 文件头（签名 + IHDR），不依赖图像库。 */
function assertPngDimensions(png: Buffer, widthPx: number, heightPx: number): void {
  assert.equal(Buffer.isBuffer(png), true, '预览结果应是 PNG Buffer');
  assert.ok(png.length > 32, 'PNG 数据不应为空');
  assert.deepEqual([...png.subarray(0, 8)], pngSignature, 'PNG 文件头签名不正确');
  assert.equal(png.subarray(12, 16).toString('ascii'), 'IHDR', 'PNG 第一块应是 IHDR');
  assert.equal(png.readUInt32BE(16), widthPx, 'PNG 实际宽度应与返回宽度一致');
  assert.equal(png.readUInt32BE(20), heightPx, 'PNG 实际高度应与返回高度一致');
}

function createRouteRequest<T>(input: {
  method: 'GET' | 'POST';
  url: string;
  token?: string;
  body?: unknown;
}): T {
  const headers = new Headers();
  if (input.body !== undefined) {
    headers.set('content-type', 'application/json');
  }
  if (input.token) {
    headers.set('x-yct-admin-api-token', input.token);
  }
  const request = new Request(input.url, {
    method: input.method,
    headers,
    body: input.body === undefined ? undefined : JSON.stringify(input.body),
  });
  return request as unknown as T;
}

test('批量审核 schema：draftIds 去重，并校验数量、决定与原因', () => {
  const parsed = materialBatchReviewSchema.safeParse({
    draftIds: ['draft_1', 'draft_1', ' draft_2 '],
    decision: 'approved',
    reason: '  内容合规  ',
  });
  assert.equal(parsed.success, true);
  if (!parsed.success) return;
  assert.deepEqual(parsed.data.draftIds, ['draft_1', 'draft_2']);
  assert.equal(parsed.data.decision, 'approved');
  assert.equal(parsed.data.reason, '内容合规');

  const empty = materialBatchReviewSchema.safeParse({ draftIds: [], decision: 'approved' });
  assert.equal(empty.success, false);
  if (!empty.success) {
    assert.match(empty.error.issues[0]?.message ?? '', /至少需要选择一条物料草稿/);
  }

  const tooMany = materialBatchReviewSchema.safeParse({
    draftIds: Array.from({ length: 101 }, (_, index) => `draft_${index}`),
    decision: 'rejected',
  });
  assert.equal(tooMany.success, false);
  if (!tooMany.success) {
    assert.match(tooMany.error.issues[0]?.message ?? '', /一次最多审核 100 条物料草稿/);
  }

  for (const decision of ['pending', 'approve', '', undefined, 1]) {
    const invalidDecision = materialBatchReviewSchema.safeParse({
      draftIds: ['draft_1'],
      decision,
    });
    assert.equal(invalidDecision.success, false, `decision=${String(decision)} 应被拒绝`);
  }

  const missingIds = materialBatchReviewSchema.safeParse({ decision: 'approved' });
  assert.equal(missingIds.success, false);

  const longReason = materialBatchReviewSchema.safeParse({
    draftIds: ['draft_1'],
    decision: 'rejected',
    reason: '原'.repeat(501),
  });
  assert.equal(longReason.success, false);
  if (!longReason.success) {
    assert.match(longReason.error.issues[0]?.message ?? '', /审核原因不能超过 500 个字符/);
  }
});

test('批量审核通过：逐条写入 reviewed 状态，重复 ID 不重复审核或写事件', async () => {
  await seedDraft({ id: 'draft_a', status: 'pending_review' });
  await seedDraft({ id: 'draft_b', status: 'pending_review' });

  const result = await reviewManualMaterialDrafts({
    draftIds: ['draft_a', 'draft_a', 'draft_b'],
    decision: 'approved',
    reason: '  内容合规  ',
    actorId: adminId,
  });

  assert.equal(result.ok, true);
  assert.equal(result.decision, 'approved');
  assert.deepEqual(result.failed, []);
  assert.deepEqual(
    result.reviewed.map((draft) => draft.id),
    ['draft_a', 'draft_b'],
  );

  for (const draftId of ['draft_a', 'draft_b']) {
    const stored = await findMaterialDraft(draftId);
    assert.ok(stored, `${draftId} 应写入草稿仓储`);
    assert.equal(stored.status, 'approved');
    assert.equal(stored.reviewedBy, adminId);
    assert.equal(stored.reviewReason, '内容合规');
    assert.ok(stored.reviewedAt);
    assert.equal(
      result.reviewed.find((draft) => draft.id === draftId)?.reviewedAt,
      stored.reviewedAt,
      '返回值应与仓储中的审核时间一致',
    );
  }

  const events = await readReviewedEvents();
  assert.equal(events.length, 2, '两条草稿各写一条审核事件，重复 ID 不重复写');
  for (const event of events) {
    assert.equal(event.status, 'dispatched');
    assert.equal(event.event.actor.type, 'admin');
    assert.equal(event.event.actor.id, adminId);
  }
  const payloads = events
    .map((event) => event.event.payload)
    .sort((left, right) => (left.draftId ?? '').localeCompare(right.draftId ?? ''));
  assert.deepEqual(
    payloads.map((payload) => payload.draftId),
    ['draft_a', 'draft_b'],
  );
  for (const payload of payloads) {
    assert.equal(payload.decision, 'approved');
    assert.equal(payload.reviewerId, adminId);
    assert.equal(payload.reason, '内容合规');
    assert.ok(payload.reviewedAt);
  }
});

test('批量审核部分失败：不存在与非待审核草稿按 draftId 报告，不中断其余草稿', async () => {
  await seedDraft({ id: 'draft_ok_1', status: 'pending_review' });
  await seedDraft({ id: 'draft_ok_2', status: 'pending_review' });
  await seedDraft({
    id: 'draft_already_approved',
    status: 'approved',
    reviewedBy: 'previous_admin',
    reviewedAt: '2025-12-01T00:00:00.000Z',
    reviewReason: '此前已通过',
  });
  await seedDraft({ id: 'draft_not_submitted', status: 'draft' });

  const result = await reviewManualMaterialDrafts({
    draftIds: [
      'draft_ok_1',
      'draft_missing',
      'draft_already_approved',
      'draft_ok_2',
      'draft_ok_1',
      'draft_not_submitted',
    ],
    decision: 'rejected',
    reason: ' 文案不符合规范 ',
    actorId: adminId,
  });

  assert.equal(result.ok, true);
  assert.equal(result.decision, 'rejected');
  assert.deepEqual(
    result.reviewed.map((draft) => draft.id),
    ['draft_ok_1', 'draft_ok_2'],
  );
  assert.deepEqual(result.failed, [
    { draftId: 'draft_missing', message: '物料草稿不存在。' },
    { draftId: 'draft_already_approved', message: '只有待审核物料草稿可以审核。' },
    { draftId: 'draft_not_submitted', message: '只有待审核物料草稿可以审核。' },
  ]);

  for (const draftId of ['draft_ok_1', 'draft_ok_2']) {
    const stored = await findMaterialDraft(draftId);
    assert.ok(stored);
    assert.equal(stored.status, 'rejected');
    assert.equal(stored.reviewedBy, adminId);
    assert.ok(stored.reviewedAt);
    assert.equal(stored.reviewReason, '文案不符合规范');
  }

  const untouchedApproved = await findMaterialDraft('draft_already_approved');
  assert.equal(untouchedApproved?.status, 'approved');
  assert.equal(untouchedApproved?.reviewedBy, 'previous_admin');
  assert.equal(untouchedApproved?.reviewReason, '此前已通过');
  const untouchedDraft = await findMaterialDraft('draft_not_submitted');
  assert.equal(untouchedDraft?.status, 'draft');
  assert.equal(untouchedDraft?.reviewedBy, undefined);

  const events = await readReviewedEvents();
  assert.equal(events.length, 2, '失败项不应写审核事件');
  for (const event of events) {
    assert.equal(event.status, 'dispatched');
    assert.equal(event.event.payload.decision, 'rejected');
    assert.equal(event.event.payload.reason, '文案不符合规范');
    assert.equal(event.event.payload.reviewerId, adminId);
  }
});

test('草稿预览：草稿不存在与模板版本缺失都返回 404', async () => {
  const missing = await prepareAdminMaterialDraftPreview({ draftId: 'draft_missing' });
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.equal(missing.status, 404);
  assert.equal(missing.error, 'material_not_found');
  assert.equal(missing.message, '物料草稿不存在。');

  await seedDraft({
    id: 'draft_unknown_template',
    status: 'pending_review',
    templateId: 'template_missing',
  });
  const templateMissing = await prepareAdminMaterialDraftPreview({
    draftId: 'draft_unknown_template',
  });
  assert.equal(templateMissing.ok, false);
  if (templateMissing.ok) return;
  assert.equal(templateMissing.status, 404);
  assert.equal(templateMissing.error, 'material_not_found');
  assert.equal(templateMissing.message, '模板版本不存在。');
});

test('草稿预览：系统模板真实出图，尺寸与画布一致，不写审计与事件', async () => {
  await seedDraft({ id: 'draft_road_preview', status: 'pending_review' });

  const result = await prepareAdminMaterialDraftPreview({ draftId: 'draft_road_preview' });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  // 2m × 1m @ 128 px/m，对齐 128 像素 → 256 × 128。
  assert.equal(result.widthPx, 256);
  assert.equal(result.heightPx, 128);
  assertPngDimensions(result.png, result.widthPx, result.heightPx);

  assert.deepEqual(await listMaterialExportAuditRecords(), [], '后台预览不应写导出审计');
  assert.deepEqual(await readOutboxRecords(), [], '后台预览不应写事件');
});

test('草稿预览：允许未发布模板版本，且不要求草稿处于待审核状态', async () => {
  assert.equal(unpublishedTemplate.versions[0]?.status, 'draft');
  await writeMaterialTemplateRecord(unpublishedTemplate);
  await seedDraft({
    id: 'draft_unpublished_preview',
    status: 'draft',
    templateId: unpublishedTemplateId,
    templateVersion: 1,
    input: { title: '临东大道' },
    canvas: { widthM: 1, heightM: 0.5, pxPerMeter: 128, alignToTile: false, tileSizePx: 128 },
  });

  const result = await prepareAdminMaterialDraftPreview({ draftId: 'draft_unpublished_preview' });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.widthPx, 128);
  assert.equal(result.heightPx, 64);
  assertPngDimensions(result.png, result.widthPx, result.heightPx);

  assert.deepEqual(await listMaterialExportAuditRecords(), []);
  assert.deepEqual(await readOutboxRecords(), []);
});

test('草稿预览：字段缺失与画布锁定分别返回 400 invalid_material_input', async () => {
  await seedDraft({
    id: 'draft_missing_field',
    status: 'pending_review',
    input: { ...roadInput, roadName: '' },
  });
  const missingField = await prepareAdminMaterialDraftPreview({ draftId: 'draft_missing_field' });
  assert.equal(missingField.ok, false);
  if (missingField.ok) return;
  assert.equal(missingField.status, 400);
  assert.equal(missingField.error, 'invalid_material_input');
  assert.match(missingField.message ?? '', /道路主名称不能为空/);

  await seedDraft({
    id: 'draft_bad_canvas',
    status: 'pending_review',
    templateId: BUS_STOP_TERMINAL_TEMPLATE_ID,
    templateVersion: 2,
    input: {},
    canvas: { widthM: 5, heightM: 1, pxPerMeter: 128, alignToTile: true, tileSizePx: 128 },
  });
  const badCanvas = await prepareAdminMaterialDraftPreview({ draftId: 'draft_bad_canvas' });
  assert.equal(badCanvas.ok, false);
  if (badCanvas.ok) return;
  assert.equal(badCanvas.status, 400);
  assert.equal(badCanvas.error, 'invalid_material_input');
  assert.match(badCanvas.message ?? '', /画布宽度固定，不能修改/);

  assert.deepEqual(await listMaterialExportAuditRecords(), []);
  assert.deepEqual(await readOutboxRecords(), []);
});

test('批量审核路由：鉴权、中文校验报错与 issues、成功响应结构', async () => {
  const unauthorized = await batchReviewRoute(
    createRouteRequest<BatchRouteRequest>({
      method: 'POST',
      url: batchRouteUrl,
      token: invalidAdminToken,
      body: { draftIds: ['draft_a'], decision: 'approved' },
    }),
  );
  assert.equal(unauthorized.status, 401);
  assert.equal(
    ((await unauthorized.json()) as { error?: string }).error,
    'invalid_admin_api_token',
  );

  const invalid = await batchReviewRoute(
    createRouteRequest<BatchRouteRequest>({
      method: 'POST',
      url: batchRouteUrl,
      token: adminToken,
      body: { draftIds: [], decision: 'approved' },
    }),
  );
  assert.equal(invalid.status, 400);
  const invalidBody = (await invalid.json()) as {
    error?: string;
    message?: string;
    issues?: unknown[];
  };
  assert.equal(invalidBody.error, 'invalid_material_batch_review');
  assert.match(invalidBody.message ?? '', /^批量审核参数不符合要求：/);
  assert.match(invalidBody.message ?? '', /至少需要选择一条物料草稿/);
  assert.equal(Array.isArray(invalidBody.issues), true);
  assert.ok((invalidBody.issues?.length ?? 0) >= 1, '校验失败应返回 issues');

  const malformed = await batchReviewRoute(
    new Request(batchRouteUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-yct-admin-api-token': adminToken },
      body: '{not-json',
    }) as unknown as BatchRouteRequest,
  );
  assert.equal(malformed.status, 400);
  const malformedBody = (await malformed.json()) as { error?: string; message?: string };
  assert.equal(malformedBody.error, 'invalid_material_batch_review');
  assert.match(malformedBody.message ?? '', /不是有效的 JSON/);

  await seedDraft({ id: 'route_draft_a', status: 'pending_review' });
  await seedDraft({ id: 'route_draft_b', status: 'pending_review' });

  const response = await batchReviewRoute(
    createRouteRequest<BatchRouteRequest>({
      method: 'POST',
      url: batchRouteUrl,
      token: adminToken,
      body: {
        draftIds: ['route_draft_a', 'route_missing', 'route_draft_a', 'route_draft_b'],
        decision: 'rejected',
        reason: '  封面信息不符  ',
      },
    }),
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    ok?: boolean;
    decision?: string;
    reviewed?: Array<{
      id: string;
      status: string;
      reviewedBy?: string;
      reviewedAt?: string;
      reviewReason?: string;
    }>;
    reviewedCount?: number;
    failed?: Array<{ draftId: string; message: string }>;
  };
  assert.equal(body.ok, true);
  assert.equal(body.decision, 'rejected');
  assert.deepEqual(
    body.reviewed?.map((draft) => draft.id),
    ['route_draft_a', 'route_draft_b'],
  );
  assert.equal(body.reviewedCount, 2);
  assert.deepEqual(body.failed, [{ draftId: 'route_missing', message: '物料草稿不存在。' }]);
  for (const draft of body.reviewed ?? []) {
    assert.equal(draft.status, 'rejected');
    assert.equal(draft.reviewedBy, adminId);
    assert.equal(draft.reviewReason, '封面信息不符');
    assert.ok(draft.reviewedAt);
  }

  const events = await readReviewedEvents();
  assert.equal(events.length, 2);
  assert.equal(
    events.every((event) => event.event.payload.decision === 'rejected'),
    true,
  );
});

test('草稿预览路由：PNG 响应头与字节、404 / 400 JSON、鉴权', async () => {
  const previewUrl = (draftId: string) =>
    `http://localhost/api/admin/materials/drafts/${encodeURIComponent(draftId)}/preview`;

  const unauthorized = await draftPreviewRoute(
    createRouteRequest<PreviewRouteRequest>({
      method: 'GET',
      url: previewUrl('route_draft_preview'),
      token: invalidAdminToken,
    }),
    { params: Promise.resolve({ draftId: 'route_draft_preview' }) },
  );
  assert.equal(unauthorized.status, 401);
  assert.equal(
    ((await unauthorized.json()) as { error?: string }).error,
    'invalid_admin_api_token',
  );

  const missing = await draftPreviewRoute(
    createRouteRequest<PreviewRouteRequest>({
      method: 'GET',
      url: previewUrl('route_missing'),
      token: adminToken,
    }),
    { params: Promise.resolve({ draftId: 'route_missing' }) },
  );
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('content-type') ?? '', /^application\/json/);
  assert.deepEqual(await missing.json(), {
    error: 'material_not_found',
    message: '物料草稿不存在。',
  });
  assert.deepEqual(await readOutboxRecords(), []);

  await seedDraft({ id: 'route_draft_preview', status: 'pending_review' });
  const success = await draftPreviewRoute(
    createRouteRequest<PreviewRouteRequest>({
      method: 'GET',
      url: previewUrl('route_draft_preview'),
      token: adminToken,
    }),
    { params: Promise.resolve({ draftId: 'route_draft_preview' }) },
  );
  assert.equal(success.status, 200);
  assert.match(success.headers.get('content-type') ?? '', /^image\/png\b/);
  assert.equal(success.headers.get('cache-control'), 'no-store');
  const widthHeader = success.headers.get('x-yct-material-preview-width');
  const heightHeader = success.headers.get('x-yct-material-preview-height');
  assert.equal(widthHeader, '256');
  assert.equal(heightHeader, '128');
  const png = Buffer.from(await success.arrayBuffer());
  assertPngDimensions(png, Number(widthHeader), Number(heightHeader));
  assert.deepEqual(await listMaterialExportAuditRecords(), [], '预览路由不应写导出审计');
  assert.deepEqual(await readOutboxRecords(), [], '预览路由不应写事件');

  await seedDraft({
    id: 'route_draft_invalid',
    status: 'pending_review',
    input: { ...roadInput, roadName: '' },
  });
  const invalid = await draftPreviewRoute(
    createRouteRequest<PreviewRouteRequest>({
      method: 'GET',
      url: previewUrl('route_draft_invalid'),
      token: adminToken,
    }),
    { params: Promise.resolve({ draftId: 'route_draft_invalid' }) },
  );
  assert.equal(invalid.status, 400);
  assert.match(invalid.headers.get('content-type') ?? '', /^application\/json/);
  const invalidBody = (await invalid.json()) as { error?: string; message?: string };
  assert.equal(invalidBody.error, 'invalid_material_input');
  assert.match(invalidBody.message ?? '', /道路主名称不能为空/);
  assert.equal(Object.keys(invalidBody).sort().join(','), 'error,message');
});
