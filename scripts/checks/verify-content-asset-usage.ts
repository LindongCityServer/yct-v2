/** pnpm exec tsx --test scripts/checks/verify-content-asset-usage.ts */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { StoredContentAssetRecord } from '../../apps/web/lib/content-asset-store';

const root = await mkdtemp(path.join(tmpdir(), 'yct-content-usage-'));
after(async () => {
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  assert.ok(path.basename(root).startsWith('yct-content-usage-'));
  await rm(root, { recursive: true, force: true });
});
Object.assign(process.env, {
  YCT_RUNTIME_ROOT: root,
  YCT_CONTENT_STORE_PATH: path.join(root, 'content.json'),
  YCT_CONTENT_ASSET_STORE_PATH: path.join(root, 'assets.json'),
  YCT_EVENT_OUTBOX_STORE_PATH: path.join(root, 'outbox.json'),
  YCT_OPERATIONS_REMINDER_RULE_STORE_PATH: path.join(root, 'reminders.json'),
  NEXT_PUBLIC_YCT_BASE_PATH: '/yct',
});

const { writeContentAssetRecords } = await import('../../apps/web/lib/content-asset-store');
const { createContentAssetUsageLookup, getContentAssetUsage } =
  await import('../../apps/web/lib/content-asset-usage');
const { createContentDraft, publishContentRevision, updateContentDraft } =
  await import('../../apps/web/lib/content-workflow');
const { findContentRecord, updateContentRecord, withRevisionStatus } =
  await import('../../apps/web/lib/content-store');

function asset(
  id: string,
  status: StoredContentAssetRecord['asset']['status'],
): StoredContentAssetRecord {
  const pdf = id === 'attachment';
  const fileName = `${id}.${pdf ? 'pdf' : 'png'}`;
  const now = new Date().toISOString();
  return {
    asset: {
      id,
      fileName,
      status,
      url: `/content-assets/${fileName}`,
      kind: pdf ? 'attachment' : 'image',
      mimeType: pdf ? 'application/pdf' : 'image/png',
      sizeBytes: 10,
      uploadedBy: 'test',
      uploadedAt: now,
    },
    sourceKind: 'upload',
    references: [],
    createdAt: now,
    updatedAt: now,
  };
}

const old = asset('old', 'rejected');
const next = asset('new', 'approved');
const pdf = asset('attachment', 'pending_review');
const base = {
  actorId: 'test',
  title: '素材测试',
  categoryId: '运营信息',
  markdown: '正文',
  assetIds: ['old', 'missing-spare'],
  metadata: { showInBanner: false, coverImageUrl: next.asset.url },
};

test('识别封面、旧站图片、带前缀的图片和附件，排除行内及围栏代码', () => {
  const lookup = createContentAssetUsageLookup(
    [
      '![](/yct/content-assets/new.png?v=1)',
      '原始图片：/legacy-assets/测试.png',
      '引用 [附件](/content-assets/attachment.pdf#page=1)',
      '- [附件](/yct/content-assets/attachment.pdf)',
      '> [附件](/content-assets/attachment.pdf)',
      '`[样例](/content-assets/old.png)`',
      '```md\n![样例](/content-assets/old.png)\n```',
    ].join('\n\n'),
    'https://example.invalid/yct/content-assets/new.png',
  );
  assert.deepEqual(lookup(next.asset.url), { cover: true, bodyCount: 1 });
  assert.equal(lookup(pdf.asset.url).bodyCount, 3);
  assert.equal(lookup('/legacy-assets/%E6%B5%8B%E8%AF%95.png').bodyCount, 1);
  assert.equal(lookup(old.asset.url).bodyCount, 0);
  assert.equal(
    getContentAssetUsage('![图](/content-assets/new.png "图")', undefined, next.asset.url)
      .bodyCount,
    1,
  );
});

test('已发布文章保留未使用的驳回和缺失关联；单改封面也要重查，审核状态立即生效', async () => {
  await writeContentAssetRecords([old, next, pdf]);
  const draft = await createContentDraft(base);
  const contentId = draft.record!.contentId;
  assert.deepEqual(draft.record?.revision.assetIds, ['old', 'missing-spare', 'new']);
  await updateContentRecord(contentId, (record) => withRevisionStatus(record, 'approved'));
  const result = await publishContentRevision({ contentId, actorId: 'test', mode: 'immediate' });
  assert.equal(result.ok, true, result.message);
  const input = { ...base, contentId, assetIds: result.record!.revision.assetIds };
  const coverChange = { ...input, metadata: { ...input.metadata, coverImageUrl: old.asset.url } };
  const denied = await updateContentDraft(coverChange);
  assert.equal(denied.error, 'content_asset_review_required');
  assert.match(denied.message!, /封面素材.*old.png.*已驳回/);
  assert.equal((await findContentRecord(contentId))?.metadata.coverImageUrl, next.asset.url);
  await writeContentAssetRecords([asset('old', 'approved'), next, pdf]);
  assert.equal((await updateContentDraft(coverChange)).ok, true);
  const removed = await updateContentDraft({ ...input, assetIds: [] });
  assert.deepEqual(removed.record?.revision.assetIds, ['new']);
});

test('正文引用不能靠删 ID 略过；待审核的实际附件允许暂存但不能发布', async () => {
  await writeContentAssetRecords([old, next, pdf]);
  const draft = await createContentDraft({
    ...base,
    assetIds: [],
    markdown: `[附件](${pdf.asset.url})`,
  });
  const contentId = draft.record!.contentId;
  assert.deepEqual(draft.record?.revision.assetIds, ['new', 'attachment']);
  await updateContentRecord(contentId, (record) =>
    withRevisionStatus(record, 'approved', { assetIds: [] }),
  );
  const denied = await publishContentRevision({ contentId, actorId: 'test', mode: 'immediate' });
  assert.equal(denied.error, 'content_asset_review_required');
  assert.match(denied.message!, /正文素材.*attachment.pdf.*待审核/);
  await updateContentRecord(contentId, (record) => withRevisionStatus(record, 'published'));
  const edit = { ...base, contentId, assetIds: [] };
  assert.match(
    (await updateContentDraft({ ...edit, markdown: `![图](${old.asset.url})` })).message!,
    /old.png.*已驳回/,
  );
  assert.match(
    (await updateContentDraft({ ...edit, markdown: '[失效](/content-assets/gone.pdf)' })).message!,
    /gone.pdf.*未找到/,
  );
  assert.equal(
    (await updateContentDraft({ ...edit, markdown: '[正常链接](https://example.invalid/report)' }))
      .ok,
    true,
  );
});
