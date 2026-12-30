/**
 * 运营消息“提前显示入口”独立验收：数据读取、发布工作流与公开泄露面。
 *
 * 覆盖：
 * - 未来定时内容开启/关闭开关时，items / earlyEntries / readOperationEntry /
 *   readOperationDetail 的行为，以及同 ID 旧站数据的穿透与归档；
 * - 到点后同一记录公开、入口移除；无效发布时间的旧行为；
 * - 后台草稿 schema 默认值、发布请求 schema、编辑器草稿双向映射；
 * - publishContentRevision 的 scheduled / immediate / 省略字段兼容，以及已发布
 *   定时内容通过更新草稿反复切换开关；
 * - 公开 v1 API、首页 feed API、sitemap、assistant 工具的行为级防泄露；
 * - 详情页 countdown 分支、倒计时组件 props、公开读取入口的静态审计；
 * - Service Worker 对 operations 导航与 RSC 刷新保持网络优先；
 * - 第二轮反馈：首页未发布卡片与正式卡片同构且不展示倒计时、仅“全部”可见、
 *   空态计入未发布入口；详情倒计时去装饰化；badge 三语言文案与 CSS 清理审计。
 *
 * 只读验证业务实现，不修改任何业务文件，也不依赖真实网络或真实等待。
 *
 * 运行：pnpm operations:early-entry:check
 *     或 pnpm exec tsx --test scripts/checks/verify-operations-early-entry.ts
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import vm from 'node:vm';
import type { ContentRevisionStatus } from '@yct/contracts';
import { parseLegacyContentSource } from '../../packages/legacy-import/src/content';
import { contentPublishRequestSchema } from '../../packages/schemas/src/content';
import type { StoredContentMetadata, StoredContentRecord } from '../../apps/web/lib/content-store';

const HOUR_MS = 60 * 60 * 1000;

function iso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

const root = await mkdtemp(path.join(tmpdir(), 'yct-operations-early-entry-'));
assert.equal(path.dirname(root), path.resolve(tmpdir()));
assert.ok(path.basename(root).startsWith('yct-operations-early-entry-'));

const storePath = path.join(root, 'content-store.json');
const legacyDir = path.join(root, 'legacy');
await mkdir(legacyDir, { recursive: true });

Object.assign(process.env, {
  YCT_RUNTIME_ROOT: root,
  YCT_CONTENT_STORE_PATH: storePath,
  YCT_CONTENT_ASSET_STORE_PATH: path.join(root, 'content-asset-store.json'),
  YCT_CONTENT_ASSET_UPLOAD_DIR: path.join(root, 'content-assets'),
  YCT_EVENT_OUTBOX_STORE_PATH: path.join(root, 'event-outbox-store.json'),
  YCT_OPERATIONS_REMINDER_RULE_STORE_PATH: path.join(root, 'operations-reminder-rules.json'),
  YCT_OPERATIONS_REMINDER_SOURCE_STATE_STORE_PATH: path.join(root, 'reminder-source-state.json'),
  YCT_ADMIN_ACTIVITY_NOTIFICATION_STORE_PATH: path.join(root, 'admin-activity.json'),
  YCT_POI_SUBMISSION_STORE_PATH: path.join(root, 'poi-submission-store.json'),
  YCT_LEGACY_DATA_SOURCE: 'local',
  YCT_LEGACY_DATA_DIR: legacyDir,
  YCT_PUBLIC_SITE_URL: 'https://yct.example.test',
  YCT_ANALYTICS_ENABLED: 'false',
});

after(async () => {
  assert.ok(path.resolve(root).startsWith(path.resolve(tmpdir())));
  await rm(root, { recursive: true, force: true });
});

const contentStore = await import('../../apps/web/lib/content-store');
const workflow = await import('../../apps/web/lib/content-workflow');
const {
  readLocalOperationsFeed,
  readOperationDetail,
  readOperationEntry,
  readOperationsDetails,
  readOperationsFeed,
} = await import('../../apps/web/lib/operations-content');
const { adminContentDraftSchema } = await import('../../apps/web/lib/admin-content-draft-schema');
const { createContentEditorDraft, toContentDraftPayload } =
  await import('../../apps/web/lib/content-editor-draft');

type OperationsFeed = Awaited<ReturnType<typeof readOperationsFeed>>;
type EarlyEntry = OperationsFeed['earlyEntries'][number];

interface MakeRecordOptions {
  title?: string;
  categoryId?: string;
  markdown?: string;
  status?: ContentRevisionStatus;
  /** 传 null 表示省略 publishedAt 字段。 */
  publishedAt?: string | null;
  scheduledAt?: string | null;
  metadata?: Partial<StoredContentMetadata>;
  updatedAt?: string;
}

function makeRecord(contentId: string, options: MakeRecordOptions = {}): StoredContentRecord {
  const {
    title = '运营消息',
    categoryId = '运营信息',
    markdown = '正文内容',
    status = 'published',
    publishedAt = iso(-2 * HOUR_MS),
    scheduledAt,
    metadata = {},
    updatedAt,
  } = options;
  return {
    contentId,
    revision: {
      id: `revision-${contentId}`,
      contentId,
      title,
      categoryId,
      markdown,
      status,
      assetIds: [],
      ...(publishedAt === null ? {} : { publishedAt }),
      ...(scheduledAt ? { scheduledAt } : {}),
    },
    metadata: { showInBanner: false, ...metadata },
    createdAt: iso(-2 * HOUR_MS),
    updatedAt: updatedAt ?? iso(-2 * HOUR_MS),
  };
}

async function resetContent(records: StoredContentRecord[] = []): Promise<void> {
  await writeFile(storePath, `${JSON.stringify({ version: 1, records }, null, 2)}\n`, 'utf8');
}

interface LegacySeed {
  title: string;
  summary?: string;
  date?: string;
  category?: string;
  showInBanner?: boolean;
}

/**
 * 写入本地旧站内容数据，并返回解析后的条目（含以 `content:<index>:<title>` 生成的
 * sourceId），用它对齐本地 contentId，即可构造“同 ID 旧站数据”穿透场景。
 */
async function resetLegacy(items: LegacySeed[] = []) {
  const legacySourcePath = path.join(legacyDir, 'content_data.js');
  const records = items.map((item) => ({
    image: '',
    link: '',
    date: iso(-2 * HOUR_MS).slice(0, 10),
    category: '运营信息',
    showInBanner: false,
    ...item,
  }));
  const source = [
    '// 提前入口验收测试使用的本地旧站内容数据',
    `const contentData = ${JSON.stringify(records, null, 2)};`,
    '',
  ].join('\n');
  await writeFile(legacySourcePath, source, 'utf8');
  return parseLegacyContentSource(source, legacySourcePath);
}

async function readSource(relativePath: string): Promise<string> {
  return readFile(path.join(process.cwd(), relativePath), 'utf8');
}

async function readTreeSources(
  relativeDir: string,
): Promise<Array<{ file: string; source: string }>> {
  const absoluteDirectory = path.join(process.cwd(), relativeDir);
  const entries = await readdir(absoluteDirectory, { withFileTypes: true });
  const results: Array<{ file: string; source: string }> = [];
  for (const entry of entries) {
    const relativePath = path.join(relativeDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await readTreeSources(relativePath)));
    } else if (/\.(?:ts|tsx|mjs|js)$/.test(entry.name)) {
      results.push({
        file: relativePath.split(path.sep).join('/'),
        source: await readSource(relativePath),
      });
    }
  }
  return results;
}

function assertNoSecret(haystack: string, secrets: readonly string[], label: string): void {
  for (const secret of secrets) {
    assert.equal(haystack.includes(secret), false, `${label} 不应包含未公开内容「${secret}」`);
  }
}

/** 提前入口只允许 id 与 publishAt 两个字段，且必须是字符串。 */
function assertEarlyEntryShape(entry: EarlyEntry, label: string): void {
  assert.deepEqual(Object.keys(entry).sort(), ['id', 'publishAt'], `${label} 字段集合`);
  assert.equal(typeof entry.id, 'string', `${label}.id`);
  assert.equal(typeof entry.publishAt, 'string', `${label}.publishAt`);
}

async function createApprovedDraft(input: {
  contentId?: string;
  title: string;
  markdown?: string;
  metadata?: Partial<StoredContentMetadata>;
}): Promise<string> {
  const record = await contentStore.createContentRecord({
    ...(input.contentId ? { contentId: input.contentId } : {}),
    title: input.title,
    categoryId: '运营信息',
    markdown: input.markdown ?? `正文：${input.title}`,
    assetIds: [],
    metadata: { showInBanner: false, ...input.metadata },
    actorId: 'verify-early-entry',
  });
  const submitted = await workflow.submitContentRevision({
    contentId: record.contentId,
    actorId: 'verify-early-entry',
  });
  assert.equal(submitted.ok, true, submitted.message);
  const reviewed = await workflow.reviewContentRevision({
    contentId: record.contentId,
    actorId: 'verify-early-entry',
    decision: 'approved',
  });
  assert.equal(reviewed.ok, true, reviewed.message);
  return record.contentId;
}

/** 按 admin PUT 路由的映射方式，把编辑器草稿 payload 交给 schema 校验并保存。 */
async function saveDraftThroughAdminSchema(
  contentId: string,
  payload: Record<string, unknown>,
): Promise<Awaited<ReturnType<typeof workflow.updateContentDraft>>> {
  const parsed = adminContentDraftSchema.parse(payload);
  return workflow.updateContentDraft({
    contentId,
    title: parsed.title,
    categoryId: parsed.categoryId,
    markdown: parsed.markdown,
    assetIds: parsed.assetIds,
    scheduledAt: parsed.scheduledAt,
    actorId: 'verify-early-entry',
    metadata: {
      excerpt: parsed.excerpt,
      showInBanner: parsed.showInBanner,
      showEarlyEntry: parsed.showEarlyEntry,
      bannerSortOrder: parsed.bannerSortOrder,
      customTags: parsed.customTags,
      iiiaRating: parsed.iiiaRating,
      coverColor: parsed.coverColor,
      coverImageUrl: parsed.coverImageUrl,
      expiresAt: parsed.expiresAt,
      relatedPoiMarkerIds: parsed.relatedPoiMarkerIds,
    },
  });
}

/** 从编辑器草稿生成 PUT payload；omitShowEarlyEntry=true 模拟旧客户端不传该字段。 */
function buildEditorPayload(
  record: StoredContentRecord,
  showEarlyEntry: boolean | 'omit',
): Record<string, unknown> {
  const draft = createContentEditorDraft({
    ...record,
    sourceKind: 'local_content_store',
  });
  if (showEarlyEntry !== 'omit') {
    draft.metadata.showEarlyEntry = showEarlyEntry;
  }
  const payload: Record<string, unknown> = { ...toContentDraftPayload(draft) };
  if (showEarlyEntry === 'omit') {
    delete payload.showEarlyEntry;
  }
  return payload;
}

const DRAFT_INPUT = {
  title: '测试运营消息',
  categoryId: '运营信息',
  markdown: '正文',
  assetIds: [],
  showInBanner: false,
  relatedPoiMarkerIds: [],
};

// ---------------------------------------------------------------------------
// 1. schema 契约
// ---------------------------------------------------------------------------

test('adminContentDraftSchema 的 showEarlyEntry 省略时为 false，并拒绝非法类型', () => {
  const omitted = adminContentDraftSchema.parse(DRAFT_INPUT);
  assert.equal(omitted.showEarlyEntry, false);

  const enabled = adminContentDraftSchema.parse({ ...DRAFT_INPUT, showEarlyEntry: true });
  assert.equal(enabled.showEarlyEntry, true);

  const disabled = adminContentDraftSchema.parse({ ...DRAFT_INPUT, showEarlyEntry: false });
  assert.equal(disabled.showEarlyEntry, false);

  for (const invalid of ['true', 1, null]) {
    const parsed = adminContentDraftSchema.safeParse({ ...DRAFT_INPUT, showEarlyEntry: invalid });
    assert.equal(parsed.success, false, `showEarlyEntry=${String(invalid)} 应被拒绝`);
  }
});

test('contentPublishRequestSchema 支持可选的 showEarlyEntry，并保持定时发布约束', () => {
  const scheduledAt = iso(2 * HOUR_MS);

  const immediateOmitted = contentPublishRequestSchema.parse({ mode: 'immediate' });
  assert.equal(immediateOmitted.showEarlyEntry, undefined);

  const immediateEnabled = contentPublishRequestSchema.parse({
    mode: 'immediate',
    showEarlyEntry: true,
  });
  assert.equal(immediateEnabled.showEarlyEntry, true, 'schema 允许携带，由服务端强制关闭');

  const scheduledOmitted = contentPublishRequestSchema.parse({ mode: 'scheduled', scheduledAt });
  assert.equal(scheduledOmitted.showEarlyEntry, undefined);

  const scheduledEnabled = contentPublishRequestSchema.parse({
    mode: 'scheduled',
    scheduledAt,
    showEarlyEntry: true,
  });
  assert.equal(scheduledEnabled.showEarlyEntry, true);

  assert.equal(
    contentPublishRequestSchema.safeParse({ mode: 'scheduled' }).success,
    false,
    '定时发布缺少 scheduledAt 应拒绝',
  );
  assert.equal(
    contentPublishRequestSchema.safeParse({ mode: 'scheduled', scheduledAt, showEarlyEntry: 'yes' })
      .success,
    false,
  );
});

test('content-editor-draft 双向映射保留 showEarlyEntry，缺省视为 false', () => {
  const baseRecord = {
    contentId: 'editor-draft-content',
    sourceKind: 'local_content_store',
    revision: {
      id: 'editor-draft-revision',
      contentId: 'editor-draft-content',
      title: '编辑器草稿',
      categoryId: '运营信息',
      markdown: '正文',
      status: 'published',
      assetIds: [],
      publishedAt: iso(2 * HOUR_MS),
      scheduledAt: iso(2 * HOUR_MS),
    },
    createdAt: iso(-HOUR_MS),
    updatedAt: iso(-HOUR_MS),
  } as const;

  const enabled = createContentEditorDraft({
    ...baseRecord,
    metadata: { showInBanner: false, showEarlyEntry: true },
  } as never);
  assert.equal(enabled.metadata.showEarlyEntry, true);
  assert.equal(toContentDraftPayload(enabled).showEarlyEntry, true);

  const disabled = createContentEditorDraft({
    ...baseRecord,
    metadata: { showInBanner: false, showEarlyEntry: false },
  } as never);
  assert.equal(disabled.metadata.showEarlyEntry, false);
  assert.equal(toContentDraftPayload(disabled).showEarlyEntry, false);

  const omitted = createContentEditorDraft({
    ...baseRecord,
    metadata: { showInBanner: false },
  } as never);
  assert.equal(omitted.metadata.showEarlyEntry, false);
  assert.equal(toContentDraftPayload(omitted).showEarlyEntry, false);

  // payload 可直接通过后台 schema，且解析后开关值不变。
  const payload = { ...toContentDraftPayload(enabled), scheduledAt: enabled.scheduledAt };
  assert.equal(adminContentDraftSchema.parse(payload).showEarlyEntry, true);
  assert.equal(
    adminContentDraftSchema.parse({ ...payload, showEarlyEntry: false }).showEarlyEntry,
    false,
  );
});

// ---------------------------------------------------------------------------
// 2. 数据读取：未来 / 关闭 / 到点 / 归档
// ---------------------------------------------------------------------------

test('未来定时 + 开启提前入口：items 与详情无内容，earlyEntries 只含 id/publishAt', async () => {
  const future = iso(2 * HOUR_MS);
  const [legacyCollision] = await resetLegacy([
    { title: '旧站同号内容', summary: '旧站同号摘要不应出现' },
  ]);
  const earlyId = legacyCollision.sourceId;

  const secrets = [
    '提前入口机密标题',
    '提前入口机密摘要',
    '提前入口机密正文',
    '提前入口机密标签',
    '#123456',
    '/content-assets/secret-cover.png',
    'secret-poi',
    '旧站同号摘要不应出现',
  ];

  await resetContent([
    makeRecord('public-item', {
      title: '已公开消息',
      markdown: '已公开正文',
      metadata: { excerpt: '已公开摘要', showInBanner: true, customTags: ['公开'] },
    }),
    makeRecord(earlyId, {
      title: '提前入口机密标题',
      markdown: '提前入口机密正文',
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: {
        excerpt: '提前入口机密摘要',
        showInBanner: true,
        showEarlyEntry: true,
        customTags: ['提前入口机密标签'],
        coverColor: '#123456',
        coverImageUrl: '/content-assets/secret-cover.png',
        relatedPoiMarkerIds: ['secret-poi'],
      },
    }),
  ]);

  const feed = await readOperationsFeed();
  const localFeed = await readLocalOperationsFeed();
  assert.deepEqual(Object.keys(feed).sort(), ['earlyEntries', 'items', 'meta']);

  for (const [label, candidate] of [
    ['readOperationsFeed', feed],
    ['readLocalOperationsFeed', localFeed],
  ] as const) {
    assert.deepEqual(
      candidate.items.map((item) => item.id),
      ['public-item'],
      `${label} items 只应包含当前已公开内容（同 ID 旧站数据也不得穿透）`,
    );
    assert.deepEqual(
      candidate.earlyEntries,
      [{ id: earlyId, publishAt: future }],
      `${label} earlyEntries 应只含开启开关的未来发布内容`,
    );
    assertEarlyEntryShape(candidate.earlyEntries[0], `${label}.earlyEntries[0]`);

    const earlySerialized = JSON.stringify(candidate.earlyEntries);
    for (const field of [
      'title',
      'excerpt',
      'markdown',
      'coverImageUrl',
      'coverColor',
      'categoryId',
      'tags',
      'customTags',
      'showInBanner',
      'iiiaRating',
      'relatedPoiMarkerIds',
      'sourceKind',
      'legacyLink',
    ]) {
      assert.equal(
        earlySerialized.includes(`"${field}"`),
        false,
        `${label}.earlyEntries 不应带出字段 ${field}`,
      );
    }
    assertNoSecret(JSON.stringify(candidate), secrets, label);
  }

  // 详情入口：只给倒计时安全入口，不返回任何内容对象。
  const entry = await readOperationEntry(earlyId);
  assert.equal(entry.entry?.kind, 'countdown');
  assert.ok(entry.entry?.kind === 'countdown', '未来开启入口的详情应为 countdown');
  assert.deepEqual(entry.entry.earlyEntry, { id: earlyId, publishAt: future });
  assertEarlyEntryShape(entry.entry.earlyEntry, 'readOperationEntry.earlyEntry');
  const entrySerialized = JSON.stringify(entry);
  assertNotContains(entrySerialized, [
    '"item"',
    '"title"',
    '"excerpt"',
    '"markdown"',
    '"categoryId"',
    '"coverImageUrl"',
    '"coverColor"',
    '"customTags"',
    '"showInBanner"',
  ]);
  assertNoSecret(entrySerialized, secrets, 'readOperationEntry(countdown)');

  const detail = await readOperationDetail(earlyId);
  assert.equal(detail.item, undefined, 'readOperationDetail 不得返回未公开内容');
  assertNoSecret(JSON.stringify(detail), secrets, 'readOperationDetail(countdown)');

  // 只含已公开 items 的读取（v1 API / sitemap 等使用）同样不能看到它。
  const details = await readOperationsDetails();
  assert.deepEqual(
    details.items.map((item) => item.id),
    ['public-item'],
  );
  assertNoSecret(JSON.stringify(details), secrets, 'readOperationsDetails');

  // 公开内容的行为保持不变。
  const publicEntry = await readOperationEntry('public-item');
  assert.equal(publicEntry.entry?.kind, 'published');
  assert.equal(
    publicEntry.entry?.kind === 'published' ? publicEntry.entry.item.title : undefined,
    '已公开消息',
  );
  assert.equal((await readOperationDetail('public-item')).item?.title, '已公开消息');
});

function assertNotContains(haystack: string, needles: readonly string[], label: string): void {
  for (const needle of needles) {
    assert.equal(haystack.includes(needle), false, `${label} 不应包含 ${needle}`);
  }
}

test('关闭提前入口开关：earlyEntries 为空，详情无 item，同 ID 旧站数据不穿透', async () => {
  const future = iso(2 * HOUR_MS);
  const [legacyOff, legacyOmitted, legacyOnly] = await resetLegacy([
    { title: '旧站同号关闭', summary: '旧站同号关闭摘要' },
    { title: '旧站同号缺省', summary: '旧站同号缺省摘要' },
    { title: '旧站独立消息', summary: '旧站独立正文' },
  ]);

  const secrets = [
    '未开启入口的机密标题',
    '未开启入口的机密摘要',
    '未开启入口的机密正文',
    '未开启入口标签',
    '缺省开关的机密标题',
    '缺省开关的机密摘要',
    '缺省开关的机密正文',
    '旧站同号关闭摘要',
    '旧站同号缺省摘要',
    '旧站同号关闭',
    '旧站同号缺省',
  ];

  await resetContent([
    makeRecord(legacyOff.sourceId, {
      title: '未开启入口的机密标题',
      markdown: '未开启入口的机密正文',
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: {
        excerpt: '未开启入口的机密摘要',
        showInBanner: true,
        showEarlyEntry: false,
        customTags: ['未开启入口标签'],
      },
    }),
    makeRecord(legacyOmitted.sourceId, {
      title: '缺省开关的机密标题',
      markdown: '缺省开关的机密正文',
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: { excerpt: '缺省开关的机密摘要' },
    }),
    makeRecord('public-item', {
      title: '已公开消息',
      markdown: '已公开正文',
      metadata: { excerpt: '已公开摘要' },
    }),
  ]);

  const feed = await readOperationsFeed();
  assert.deepEqual(feed.earlyEntries, [], '关闭开关与缺省开关都不应生成 earlyEntries');
  assert.deepEqual(
    feed.items.map((item) => item.id).sort(),
    ['public-item', legacyOnly.sourceId].sort(),
    'items 只应含当前公开内容和未被本地记录覆盖的旧站内容',
  );
  assertNoSecret(JSON.stringify(feed), secrets, 'readOperationsFeed');

  for (const contentId of [legacyOff.sourceId, legacyOmitted.sourceId]) {
    const entry = await readOperationEntry(contentId);
    assert.equal(entry.entry, undefined, `${contentId} 不应有入口（包括旧站回退）`);
    assertNoSecret(JSON.stringify(entry), secrets, `readOperationEntry(${contentId})`);
    assert.equal((await readOperationDetail(contentId)).item, undefined);
  }

  // 未与本地记录冲突的旧站内容仍按原有行为公开展示。
  const legacyEntry = await readOperationEntry(legacyOnly.sourceId);
  assert.equal(legacyEntry.entry?.kind, 'published');
  assert.equal(
    legacyEntry.entry?.kind === 'published' ? legacyEntry.entry.item.title : undefined,
    '旧站独立消息',
  );
  assert.equal((await readOperationDetail(legacyOnly.sourceId)).item?.title, '旧站独立消息');
  assert.equal((await readOperationEntry('missing-content-id')).entry, undefined);
});

test('到点后同一记录进入 items、earlyEntries 移除、详情返回已发布全文；无效时间沿用旧行为', async () => {
  const future = iso(2 * HOUR_MS);
  const past = iso(-2 * HOUR_MS);
  const [legacyCollision] = await resetLegacy([
    { title: '旧站同号到点', summary: '旧站同号到点摘要' },
  ]);
  const contentId = legacyCollision.sourceId;
  // 本地记录沿用旧站 sourceId（`content:<index>:<title>`），ID 本身必然含旧站标题，
  // 因此只把旧站摘要视为未公开内容；旧站标题是否被当作正文使用由 title 断言覆盖。
  const secrets = ['旧站同号到点摘要'];

  await resetContent([
    makeRecord(contentId, {
      title: '到点后公开的标题',
      markdown: '## 到点后公开正文',
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: {
        excerpt: '到点后公开的摘要',
        showEarlyEntry: true,
        showInBanner: true,
        customTags: ['到点标签'],
        coverColor: '#abcdef',
        coverImageUrl: '/content-assets/at-point.png',
      },
    }),
    // 无效日期的已发布内容：沿用旧行为（视为已公开），且永远不算未来入口。
    makeRecord('invalid-published-at', {
      title: '无效发布时间的旧行为消息',
      markdown: '无效发布时间正文',
      publishedAt: 'not-a-date',
      metadata: { showEarlyEntry: true },
    }),
  ]);

  const before = await readOperationsFeed();
  assert.deepEqual(before.earlyEntries, [{ id: contentId, publishAt: future }]);
  assert.deepEqual(
    before.items.map((item) => item.id).sort(),
    ['invalid-published-at'].sort(),
    '到点前 items 不应含未来记录',
  );
  assert.equal((await readOperationDetail(contentId)).item, undefined);
  const beforeEntry = await readOperationEntry(contentId);
  assert.equal(beforeEntry.entry?.kind, 'countdown');

  // 模拟时间到达：把同一记录的发布时间改到过去（不等待真实时间）。
  const shifted = await contentStore.updateContentRecord(contentId, (record) => ({
    ...record,
    revision: {
      ...record.revision,
      publishedAt: past,
      scheduledAt: past,
    },
  }));
  assert.equal(shifted?.revision.publishedAt, past);

  const after = await readOperationsFeed();
  assert.deepEqual(after.earlyEntries, [], '到点后 earlyEntries 必须移除该条');
  assert.equal(
    after.items.some((item) => item.id === 'invalid-published-at'),
    true,
  );

  const published = after.items.find((item) => item.id === contentId);
  assert.ok(published, '到点后同一记录应进入 items');
  assert.equal(published.title, '到点后公开的标题');
  assert.equal(published.excerpt, '到点后公开的摘要');
  assert.equal(published.categoryId, '运营信息');
  assert.deepEqual(published.customTags, ['到点标签']);
  assert.equal(published.coverColor, '#abcdef');
  assert.equal(published.coverImageUrl, '/content-assets/at-point.png');
  assert.equal(published.showInBanner, true);
  assertNoSecret(JSON.stringify(after), secrets, '到点后 readOperationsFeed');

  const entry = await readOperationEntry(contentId);
  assert.equal(entry.entry?.kind, 'published');
  assert.equal(
    entry.entry?.kind === 'published' ? entry.entry.item.markdown : undefined,
    '## 到点后公开正文',
  );
  const detail = await readOperationDetail(contentId);
  assert.equal(detail.item?.title, '到点后公开的标题');
  assert.equal(detail.item?.markdown, '## 到点后公开正文');
  assert.equal(detail.item?.sourceKind, 'local_content_store');
  assert.deepEqual(
    (await readOperationsDetails()).items.map((item) => item.id).sort(),
    [contentId, 'invalid-published-at'].sort(),
  );
});

test('归档后完全不可见：future/已发布都移除入口与内容，同 ID 旧站数据不回流', async () => {
  const future = iso(2 * HOUR_MS);
  const [legacyFuture, legacyPast] = await resetLegacy([
    { title: '旧站同号归档甲', summary: '旧站同号归档摘要甲' },
    { title: '旧站同号归档乙', summary: '旧站同号归档摘要乙' },
  ]);

  const secrets = [
    '归档前提前入口机密标题',
    '归档前提前入口机密正文',
    '归档前公开机密标题',
    '归档前公开机密正文',
    '旧站同号归档摘要甲',
    '旧站同号归档摘要乙',
    '旧站同号归档甲',
    '旧站同号归档乙',
  ];

  await resetContent([
    makeRecord(legacyFuture.sourceId, {
      title: '归档前提前入口机密标题',
      markdown: '归档前提前入口机密正文',
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: { showEarlyEntry: true, excerpt: '归档前提前入口机密摘要' },
    }),
    makeRecord(legacyPast.sourceId, {
      title: '归档前公开机密标题',
      markdown: '归档前公开机密正文',
      metadata: { excerpt: '归档前公开机密摘要', showEarlyEntry: true },
    }),
    makeRecord('public-item', { title: '已公开消息', markdown: '已公开正文' }),
  ]);

  const before = await readOperationsFeed();
  assert.deepEqual(before.earlyEntries, [{ id: legacyFuture.sourceId, publishAt: future }]);
  assert.deepEqual(
    before.items.map((item) => item.id).sort(),
    [legacyPast.sourceId, 'public-item'].sort(),
  );

  for (const contentId of [legacyFuture.sourceId, legacyPast.sourceId]) {
    const archived = await workflow.archiveContentRevision({
      contentId,
      actorId: 'verify-early-entry',
    });
    assert.equal(archived.ok, true, archived.message);
    assert.equal(archived.record?.revision.status, 'archived');
  }

  const after = await readOperationsFeed();
  assert.deepEqual(after.earlyEntries, [], '归档后提前入口必须消失');
  assert.deepEqual(
    after.items.map((item) => item.id),
    ['public-item'],
  );
  assertNoSecret(JSON.stringify(after), secrets, '归档后 readOperationsFeed');
  for (const contentId of [legacyFuture.sourceId, legacyPast.sourceId]) {
    assert.equal((await readOperationEntry(contentId)).entry, undefined);
    assert.equal((await readOperationDetail(contentId)).item, undefined);
    assertNoSecret(
      JSON.stringify(await readOperationEntry(contentId)),
      secrets,
      `归档后 readOperationEntry(${contentId})`,
    );
  }
  assertNoSecret(
    JSON.stringify(await readOperationsDetails()),
    secrets,
    '归档后 readOperationsDetails',
  );

  // 非 published 状态（含 future + 开关开启）一律不生成提前入口、不公开。
  await resetLegacy();
  await resetContent([
    makeRecord('draft-future', {
      title: '草稿机密标题',
      markdown: '草稿机密正文',
      status: 'draft',
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: { showEarlyEntry: true, excerpt: '草稿机密摘要' },
    }),
    makeRecord('pending-future', {
      title: '待审机密标题',
      markdown: '待审机密正文',
      status: 'pending_review',
      publishedAt: future,
      updatedAt: future,
      metadata: { showEarlyEntry: true },
    }),
    makeRecord('approved-future', {
      title: '待发布机密标题',
      markdown: '待发布机密正文',
      status: 'approved',
      publishedAt: future,
      updatedAt: future,
      metadata: { showEarlyEntry: true },
    }),
    makeRecord('archived-future', {
      title: '已归档机密标题',
      markdown: '已归档机密正文',
      status: 'archived',
      publishedAt: future,
      updatedAt: future,
      metadata: { showEarlyEntry: true },
    }),
    makeRecord('public-item', { title: '已公开消息', markdown: '已公开正文' }),
  ]);

  const mixed = await readOperationsFeed();
  assert.deepEqual(mixed.earlyEntries, [], '只有 published 才可能生成提前入口');
  assert.deepEqual(
    mixed.items.map((item) => item.id),
    ['public-item'],
  );
  const mixedSecrets = ['草稿机密', '待审机密', '待发布机密', '已归档机密'];
  assertNoSecret(JSON.stringify(mixed), mixedSecrets, '非 published 状态 readOperationsFeed');
  for (const contentId of [
    'draft-future',
    'pending-future',
    'approved-future',
    'archived-future',
  ]) {
    assert.equal((await readOperationEntry(contentId)).entry, undefined, contentId);
    assert.equal((await readOperationDetail(contentId)).item, undefined, contentId);
  }
});

// ---------------------------------------------------------------------------
// 3. 后台工作流：发布与切换
// ---------------------------------------------------------------------------

test('publishContentRevision：scheduled 保留提前入口并同时写入 scheduledAt 与 publishedAt', async () => {
  await resetContent();
  await resetLegacy();

  const futureA = iso(2 * HOUR_MS);
  const futureB = iso(3 * HOUR_MS);
  const futureC = iso(4 * HOUR_MS);
  const futureD = iso(5 * HOUR_MS);

  // a) 显式开启
  const enabledId = await createApprovedDraft({
    title: '定时提前入口消息',
    metadata: { showEarlyEntry: false },
  });
  const enabled = await workflow.publishContentRevision({
    contentId: enabledId,
    actorId: 'verify-early-entry',
    mode: 'scheduled',
    scheduledAt: futureA,
    showEarlyEntry: true,
  });
  assert.equal(enabled.ok, true, enabled.message);
  assert.equal(enabled.record?.revision.status, 'published');
  assert.equal(enabled.record?.metadata.showEarlyEntry, true);
  assert.equal(enabled.record?.revision.scheduledAt, futureA);
  assert.equal(enabled.record?.revision.publishedAt, futureA, 'scheduledAt 与 publishedAt 应一致');

  // b) 省略字段 + 草稿已开启：兼容旧客户端，保留开启
  const compatId = await createApprovedDraft({
    title: '旧客户端定时消息',
    metadata: { showEarlyEntry: true },
  });
  const compat = await workflow.publishContentRevision({
    contentId: compatId,
    actorId: 'verify-early-entry',
    mode: 'scheduled',
    scheduledAt: futureB,
  });
  assert.equal(compat.ok, true, compat.message);
  assert.equal(compat.record?.metadata.showEarlyEntry, true, '省略时应沿用草稿中的开启状态');
  assert.equal(compat.record?.revision.scheduledAt, futureB);
  assert.equal(compat.record?.revision.publishedAt, futureB);

  // c) 省略字段 + 草稿未开启：保持关闭
  const offId = await createApprovedDraft({ title: '未开启定时消息' });
  const off = await workflow.publishContentRevision({
    contentId: offId,
    actorId: 'verify-early-entry',
    mode: 'scheduled',
    scheduledAt: futureC,
  });
  assert.equal(off.ok, true, off.message);
  assert.equal(off.record?.metadata.showEarlyEntry, false);
  assert.equal(off.record?.revision.scheduledAt, futureC);
  assert.equal(off.record?.revision.publishedAt, futureC);

  // d) 显式关闭覆盖草稿中的开启
  const forceOffId = await createApprovedDraft({
    title: '显式关闭定时消息',
    metadata: { showEarlyEntry: true },
  });
  const forceOff = await workflow.publishContentRevision({
    contentId: forceOffId,
    actorId: 'verify-early-entry',
    mode: 'scheduled',
    scheduledAt: futureD,
    showEarlyEntry: false,
  });
  assert.equal(forceOff.ok, true, forceOff.message);
  assert.equal(forceOff.record?.metadata.showEarlyEntry, false);
  assert.equal(forceOff.record?.revision.scheduledAt, futureD);
  assert.equal(forceOff.record?.revision.publishedAt, futureD);

  const feed = await readOperationsFeed();
  assert.deepEqual(
    feed.earlyEntries,
    [
      { id: enabledId, publishAt: futureA },
      { id: compatId, publishAt: futureB },
    ].sort((left, right) => Date.parse(left.publishAt) - Date.parse(right.publishAt)),
  );
  assert.equal(
    feed.earlyEntries.some((entry) => entry.id === offId),
    false,
  );
  assert.equal(
    feed.earlyEntries.some((entry) => entry.id === forceOffId),
    false,
  );
  assert.equal(feed.items.length, 0, '定时未来内容均不应进入 items');
  assertNoSecret(
    JSON.stringify(feed),
    ['定时提前入口消息', '旧客户端定时消息', '未开启定时消息', '显式关闭定时消息'],
    '定时发布后的 feed',
  );
  assert.equal((await readOperationEntry(enabledId)).entry?.kind, 'countdown');
  assert.equal((await readOperationEntry(compatId)).entry?.kind, 'countdown');
  assert.equal((await readOperationEntry(offId)).entry, undefined);
  assert.equal((await readOperationEntry(forceOffId)).entry, undefined);
});

test('publishContentRevision：immediate 强制关闭提前入口并立即公开', async () => {
  await resetContent();
  await resetLegacy();

  // a) 显式传 true 也会被强制关闭
  const explicitId = await createApprovedDraft({
    title: '立即发布显式开启消息',
    metadata: { showEarlyEntry: true },
  });
  const beforeExplicit = Date.now();
  const explicit = await workflow.publishContentRevision({
    contentId: explicitId,
    actorId: 'verify-early-entry',
    mode: 'immediate',
    showEarlyEntry: true,
  });
  const afterExplicit = Date.now();
  assert.equal(explicit.ok, true, explicit.message);
  assert.equal(explicit.record?.metadata.showEarlyEntry, false, 'immediate 必须强制关闭');
  assert.equal(explicit.record?.revision.scheduledAt, undefined);
  const explicitPublishedAt = Date.parse(explicit.record?.revision.publishedAt ?? '');
  assert.ok(
    explicitPublishedAt >= beforeExplicit && explicitPublishedAt <= afterExplicit,
    'immediate 的 publishedAt 应为当前时间',
  );

  // b) 省略字段时同样强制关闭（即使草稿曾开启）
  const omittedId = await createApprovedDraft({
    title: '立即发布省略字段消息',
    metadata: { showEarlyEntry: true },
  });
  const omitted = await workflow.publishContentRevision({
    contentId: omittedId,
    actorId: 'verify-early-entry',
    mode: 'immediate',
  });
  assert.equal(omitted.ok, true, omitted.message);
  assert.equal(omitted.record?.metadata.showEarlyEntry, false);

  // c) 草稿关闭但请求传 true，也不得开启
  const forcedId = await createApprovedDraft({
    title: '立即发布草稿关闭消息',
    metadata: { showEarlyEntry: false },
  });
  const forced = await workflow.publishContentRevision({
    contentId: forcedId,
    actorId: 'verify-early-entry',
    mode: 'immediate',
    showEarlyEntry: true,
  });
  assert.equal(forced.ok, true, forced.message);
  assert.equal(forced.record?.metadata.showEarlyEntry, false);

  const feed = await readOperationsFeed();
  assert.deepEqual(feed.earlyEntries, [], 'immediate 发布不得产生 earlyEntries');
  assert.deepEqual(
    feed.items.map((item) => item.id).sort(),
    [explicitId, omittedId, forcedId].sort(),
  );
  for (const contentId of [explicitId, omittedId, forcedId]) {
    const entry = await readOperationEntry(contentId);
    assert.equal(entry.entry?.kind, 'published', contentId);
    assert.equal((await readOperationDetail(contentId)).item?.id, contentId);
  }
});

test('updateContentDraft：已发布定时内容可反复切换开关；PUT 省略字段默认关闭且不泄露旧站数据', async () => {
  await resetContent();
  const future = iso(2 * HOUR_MS);
  const [legacyCollision] = await resetLegacy([
    { title: '旧站同号切换', summary: '旧站同号切换摘要' },
  ]);
  const contentId = legacyCollision.sourceId;
  const secrets = ['可切换的定时机密标题', '可切换的定时机密正文', '旧站同号切换摘要'];

  const draftId = await createApprovedDraft({
    contentId,
    title: '可切换的定时机密标题',
    markdown: '可切换的定时机密正文',
    metadata: { showEarlyEntry: true },
  });
  const published = await workflow.publishContentRevision({
    contentId: draftId,
    actorId: 'verify-early-entry',
    mode: 'scheduled',
    scheduledAt: future,
    showEarlyEntry: true,
  });
  assert.equal(published.ok, true, published.message);
  const initial = published.record!;
  assert.equal(initial.metadata.showEarlyEntry, true);

  // 开启状态：只暴露入口，不输出旧站同号内容。
  const opened = await readOperationsFeed();
  assert.deepEqual(opened.earlyEntries, [{ id: contentId, publishAt: future }]);
  assert.deepEqual(opened.items, []);
  assertNoSecret(JSON.stringify(opened), secrets, '切换前 readOperationsFeed');
  assert.equal((await readOperationEntry(contentId)).entry?.kind, 'countdown');
  assert.equal((await readOperationDetail(contentId)).item, undefined);

  // PUT 关闭：经编辑器草稿 → payload → admin schema → updateContentDraft。
  const closeResult = await saveDraftThroughAdminSchema(
    contentId,
    buildEditorPayload(initial, false),
  );
  assert.equal(closeResult.ok, true, closeResult.message);
  assert.equal(closeResult.record?.metadata.showEarlyEntry, false);
  assert.equal(closeResult.record?.revision.scheduledAt, future, '关闭开关不得改变定时时间');
  assert.equal(closeResult.record?.revision.publishedAt, future);
  assert.equal(closeResult.record?.revision.status, 'published');

  const closedFeed = await readOperationsFeed();
  assert.deepEqual(closedFeed.earlyEntries, [], '关闭后 earlyEntries 应为空');
  assert.deepEqual(closedFeed.items, [], '未到点内容仍不得进入 items');
  assertNoSecret(JSON.stringify(closedFeed), secrets, '关闭后 readOperationsFeed');
  assert.equal((await readOperationEntry(contentId)).entry, undefined, '关闭后不得回退旧站内容');
  assert.equal((await readOperationDetail(contentId)).item, undefined);
  assertNoSecret(
    JSON.stringify(await readOperationEntry(contentId)),
    secrets,
    '关闭后 readOperationEntry',
  );

  // PUT 重新开启。
  const reopenResult = await saveDraftThroughAdminSchema(
    contentId,
    buildEditorPayload(closeResult.record!, true),
  );
  assert.equal(reopenResult.ok, true, reopenResult.message);
  assert.equal(reopenResult.record?.metadata.showEarlyEntry, true);
  const reopenedFeed = await readOperationsFeed();
  assert.deepEqual(reopenedFeed.earlyEntries, [{ id: contentId, publishAt: future }]);
  assert.equal((await readOperationEntry(contentId)).entry?.kind, 'countdown');
  assert.equal((await readOperationDetail(contentId)).item, undefined);
  assertNoSecret(JSON.stringify(reopenedFeed), secrets, '重新开启后 readOperationsFeed');

  // 旧客户端 PUT 不传 showEarlyEntry：schema 默认 false，等同关闭。
  const omittedPayload = buildEditorPayload(reopenResult.record!, 'omit');
  assert.equal('showEarlyEntry' in omittedPayload, false);
  assert.equal(adminContentDraftSchema.parse(omittedPayload).showEarlyEntry, false);
  const omittedResult = await saveDraftThroughAdminSchema(contentId, omittedPayload);
  assert.equal(omittedResult.ok, true, omittedResult.message);
  assert.equal(omittedResult.record?.metadata.showEarlyEntry, false);
  assert.equal(omittedResult.record?.revision.scheduledAt, future);
  assert.deepEqual((await readOperationsFeed()).earlyEntries, []);
  assert.equal((await readOperationEntry(contentId)).entry, undefined);
  assert.equal((await readOperationDetail(contentId)).item, undefined);
});

// ---------------------------------------------------------------------------
// 4. 公开 API / sitemap / assistant 行为级防泄露
// ---------------------------------------------------------------------------

test('公开 v1 API：列表与详情只基于已公开结果，到点后同一记录正常公开', async () => {
  const future = iso(2 * HOUR_MS);
  const past = iso(-2 * HOUR_MS);
  const [legacyEarly, legacyHidden, legacyOnly] = await resetLegacy([
    { title: '旧站同号甲', summary: '旧站同号甲摘要' },
    { title: '旧站同号乙', summary: '旧站同号乙摘要' },
    { title: '旧站独有消息', summary: '旧站独有消息摘要' },
  ]);

  const secrets = [
    '提前入口机密标题',
    '提前入口机密摘要',
    '提前入口机密正文',
    '提前入口机密标签',
    '/content-assets/early-secret.png',
    '关闭开关的机密标题',
    '关闭开关的机密摘要',
    '关闭开关的机密正文',
    '旧站同号甲',
    '旧站同号甲摘要',
    '旧站同号乙',
    '旧站同号乙摘要',
  ];

  await resetContent([
    makeRecord(legacyEarly.sourceId, {
      title: '提前入口机密标题',
      markdown: '提前入口机密正文',
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: {
        excerpt: '提前入口机密摘要',
        showEarlyEntry: true,
        customTags: ['提前入口机密标签'],
        coverImageUrl: '/content-assets/early-secret.png',
      },
    }),
    makeRecord(legacyHidden.sourceId, {
      title: '关闭开关的机密标题',
      markdown: '关闭开关的机密正文',
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: { excerpt: '关闭开关的机密摘要', showEarlyEntry: false },
    }),
    makeRecord('public-item', {
      title: '已公开消息',
      markdown: '已公开正文',
      metadata: { excerpt: '已公开摘要' },
    }),
  ]);

  const listRoute = await import('../../apps/web/app/api/v1/public/operations/route');
  const detailRoute = await import('../../apps/web/app/api/v1/public/operations/[id]/route');

  const requestDetail = (id: string) =>
    detailRoute.GET(
      new Request(`https://yct.example.test/api/v1/public/operations/${encodeURIComponent(id)}`),
      { params: Promise.resolve({ id }) },
    );

  const listResponse = await listRoute.GET(
    new Request('https://yct.example.test/api/v1/public/operations'),
  );
  assert.equal(listResponse.status, 200);
  const listText = await listResponse.text();
  const listBody = JSON.parse(listText) as {
    data: Array<{ id: string; title: string }>;
    earlyEntries?: unknown;
  };
  assert.equal('earlyEntries' in listBody, false, 'v1 列表不应输出 earlyEntries');
  assert.equal(listText.includes('"earlyEntries"'), false);
  const listCacheControl = listResponse.headers.get('cache-control') ?? '';
  assert.match(listCacheControl, /max-age=0\b/, 'v1 列表应逐次校验，不缓存旧状态');
  assert.equal(
    /stale-while-revalidate/.test(listCacheControl),
    false,
    'v1 列表不应带 stale-while-revalidate，避免到点后仍返回旧列表',
  );
  assert.deepEqual(
    listBody.data.map((item) => item.id).sort(),
    ['public-item', legacyOnly.sourceId].sort(),
    'v1 列表只含已公开内容与未被覆盖的旧站内容',
  );
  assertNoSecret(listText, secrets, 'v1 列表');

  // 未来 + 开启入口：v1 详情 404，且不泄露任何内容（包括同 ID 旧站数据）。
  const earlyDetailResponse = await requestDetail(legacyEarly.sourceId);
  assert.equal(earlyDetailResponse.status, 404);
  assert.match(
    earlyDetailResponse.headers.get('cache-control') ?? '',
    /max-age=0\b/,
    'v1 详情 404 不应缓存，到点后需立即变为 200',
  );
  const earlyDetailText = await earlyDetailResponse.text();
  assertNoSecret(earlyDetailText, secrets, 'v1 详情（提前入口）');
  assert.equal(earlyDetailText.includes('"earlyEntries"'), false);
  assert.equal(earlyDetailText.includes('countdown'), false, 'v1 详情不应暴露倒计时入口结构');

  // 未来 + 关闭开关：v1 详情 404，旧站同 ID 内容不得穿透。
  const hiddenDetailResponse = await requestDetail(legacyHidden.sourceId);
  assert.equal(hiddenDetailResponse.status, 404);
  assertNoSecret(await hiddenDetailResponse.text(), secrets, 'v1 详情（关闭开关）');

  // 已公开与旧站独立内容正常返回。
  const publicDetailResponse = await requestDetail('public-item');
  assert.equal(publicDetailResponse.status, 200);
  assert.match(
    publicDetailResponse.headers.get('cache-control') ?? '',
    /max-age=0\b/,
    'v1 详情 200 同样逐次校验',
  );
  const publicDetail = (await publicDetailResponse.json()) as {
    data: { title: string; markdown: string; earlyEntries?: unknown };
  };
  assert.equal(publicDetail.data.title, '已公开消息');
  assert.equal(publicDetail.data.markdown, '已公开正文');
  assert.equal('earlyEntries' in publicDetail.data, false);

  const legacyDetailResponse = await requestDetail(legacyOnly.sourceId);
  assert.equal(legacyDetailResponse.status, 200);
  assert.equal(
    ((await legacyDetailResponse.json()) as { data: { title: string } }).data.title,
    '旧站独有消息',
  );

  // 到点后：v1 列表与详情返回本地完整内容，旧站同 ID 内容不再出现。
  await contentStore.updateContentRecord(legacyEarly.sourceId, (record) => ({
    ...record,
    revision: { ...record.revision, publishedAt: past, scheduledAt: past },
  }));
  const listAfter = await listRoute.GET(
    new Request('https://yct.example.test/api/v1/public/operations'),
  );
  const listAfterText = await listAfter.text();
  const listAfterBody = JSON.parse(listAfterText) as { data: Array<{ id: string; title: string }> };
  const promoted = listAfterBody.data.find((item) => item.id === legacyEarly.sourceId);
  assert.equal(promoted?.title, '提前入口机密标题', '到点后 v1 列表应返回本地内容');
  assert.equal(
    listAfterBody.data.some((item) => item.title === '旧站同号甲'),
    false,
    '到点后旧站同 ID 标题不得作为独立条目出现',
  );
  assert.equal(listAfterText.includes('旧站同号甲摘要'), false);

  const detailAfter = await requestDetail(legacyEarly.sourceId);
  assert.equal(detailAfter.status, 200);
  const detailAfterText = await detailAfter.text();
  const detailAfterBody = JSON.parse(detailAfterText) as {
    data: { title: string; markdown: string };
  };
  assert.equal(detailAfterBody.data.title, '提前入口机密标题');
  assert.equal(detailAfterBody.data.markdown, '提前入口机密正文');
  assert.equal(detailAfterText.includes('旧站同号甲摘要'), false);
});

test('首页 /api/operations/feed：只输出安全 earlyEntries、items 不含未来内容且禁止缓存', async () => {
  const future = iso(2 * HOUR_MS);
  await resetLegacy();
  await resetContent([
    makeRecord('public-item', { title: '已公开消息', markdown: '已公开正文' }),
    makeRecord('future-early', {
      title: '首页机密标题',
      markdown: '首页机密正文',
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: {
        excerpt: '首页机密摘要',
        showEarlyEntry: true,
        coverImageUrl: '/content-assets/feed-secret.png',
        customTags: ['首页机密标签'],
      },
    }),
  ]);

  const feedRoute = await import('../../apps/web/app/api/operations/feed/route');
  const response = await feedRoute.GET();
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get('cache-control') ?? '',
    /no-store/,
    'feed 响应应禁止 HTTP 缓存',
  );
  const text = await response.text();
  const body = JSON.parse(text) as {
    items: Array<{ id: string }>;
    earlyEntries: EarlyEntry[];
  };
  assert.deepEqual(body.earlyEntries, [{ id: 'future-early', publishAt: future }]);
  assertEarlyEntryShape(body.earlyEntries[0], 'feed.earlyEntries[0]');
  assert.deepEqual(
    body.items.map((item) => item.id),
    ['public-item'],
  );
  assertNoSecret(
    text,
    [
      '首页机密标题',
      '首页机密正文',
      '首页机密摘要',
      '首页机密标签',
      '/content-assets/feed-secret.png',
    ],
    '/api/operations/feed',
  );
});

test('sitemap 只输出当前公开的运营内容，不包含 future/archived 记录', async () => {
  const future = iso(2 * HOUR_MS);
  await resetLegacy();
  await resetContent([
    makeRecord('public-item', { title: '已公开消息', markdown: '已公开正文' }),
    makeRecord('future-early', {
      title: 'sitemap机密标题',
      markdown: 'sitemap机密正文',
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: { showEarlyEntry: true, excerpt: 'sitemap机密摘要' },
    }),
    makeRecord('future-hidden', {
      title: 'sitemap未开启机密标题',
      markdown: 'sitemap未开启机密正文',
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: { showEarlyEntry: false },
    }),
    makeRecord('archived-future', {
      title: 'sitemap归档机密标题',
      markdown: 'sitemap归档机密正文',
      status: 'archived',
      publishedAt: future,
      updatedAt: future,
      metadata: { showEarlyEntry: true },
    }),
  ]);

  const { default: sitemap } = await import('../../apps/web/app/sitemap');
  const entries = await sitemap();
  const operationUrls = entries
    .map((entry) => entry.url)
    .filter((url) => decodeURIComponent(url).includes('/operations/'));

  assert.equal(operationUrls.length, 1, 'sitemap 的运营详情 URL 只应包含公开内容');
  assert.ok(operationUrls[0].includes('public-item'));
  assert.equal(
    operationUrls.some((url) => url.includes('future-early')),
    false,
  );
  assert.equal(
    operationUrls.some((url) => url.includes('future-hidden')),
    false,
  );
  assert.equal(
    operationUrls.some((url) => url.includes('archived-future')),
    false,
  );
  assertNoSecret(
    operationUrls.join('\n'),
    ['sitemap机密', 'sitemap未开启机密', 'sitemap归档机密'],
    'sitemap',
  );
});

test('assistant 工具：提前入口内容不可被检索/读取，到点后可正常返回', async () => {
  const future = iso(2 * HOUR_MS);
  const past = iso(-2 * HOUR_MS);
  const contentId = 'future-assistant-entry';
  const title = '松山湖有轨电车改造计划公布';
  const excerpt = 'assistant机密摘要';
  const markdown = 'assistant机密正文';
  await resetLegacy();
  await resetContent([
    makeRecord(contentId, {
      title,
      markdown,
      publishedAt: future,
      scheduledAt: future,
      updatedAt: future,
      metadata: { excerpt, showEarlyEntry: true, categoryId: '运营信息' },
    }),
  ]);

  const { operationDetailTool, searchSiteContentTool } =
    await import('../../apps/web/lib/assistant/tools/site');
  const secrets = [title, excerpt, markdown];

  const futureDetail = await operationDetailTool.run({ id: contentId });
  assert.deepEqual(futureDetail.references, []);
  assertNoSecret(JSON.stringify(futureDetail), secrets, 'assistant 详情（提前入口）');
  assert.match(futureDetail.summary, /没有找到/, '提前入口内容对 assistant 详情应等同不存在');

  const futureSearch = await searchSiteContentTool.run({
    query: title,
    scope: 'operations',
    limit: 6,
  });
  assert.deepEqual(futureSearch.references, []);
  // 未命中时摘要会复述查询词本身，因此这里只检查未公开的摘要/正文与运营条目。
  assertNoSecret(
    JSON.stringify(futureSearch),
    [excerpt, markdown, '[运营]'],
    'assistant 搜索（提前入口）',
  );
  assert.match(futureSearch.summary, /没有检索到/, '提前入口内容不应被搜索命中');

  // 到点后同一记录应可被检索与读取（正对照，证明上面的查询确实能命中该标题）。
  await contentStore.updateContentRecord(contentId, (record) => ({
    ...record,
    revision: { ...record.revision, publishedAt: past, scheduledAt: past },
  }));
  const publishedDetail = await operationDetailTool.run({ id: contentId });
  assert.match(
    publishedDetail.summary,
    /松山湖有轨电车改造计划公布/,
    '到点后 assistant 应能读取全文',
  );
  assert.match(publishedDetail.summary, /assistant机密正文/);
  assert.ok(publishedDetail.references.some((reference) => reference.title === title));

  const publishedSearch = await searchSiteContentTool.run({
    query: title,
    scope: 'operations',
    limit: 6,
  });
  assert.deepEqual(futureSearch.references, []);
  assert.ok(
    publishedSearch.references.some((reference) => reference.title === title),
    '到点后 assistant 搜索应能命中同一标题',
  );
  assert.equal(JSON.stringify(publishedSearch).includes('earlyEntries'), false);
});

// ---------------------------------------------------------------------------
// 5. 静态防泄露审计
// ---------------------------------------------------------------------------

test('详情页静态审计：countdown 分支只渲染安全组件，generateMetadata 使用通用标题并 noIndex', async () => {
  const pageSource = await readSource('apps/web/app/operations/[id]/page.tsx');
  assert.match(
    pageSource,
    /\breadOperationEntry\b/,
    '详情页应通过 readOperationEntry 获取倒计时入口',
  );
  assert.equal(
    /\breadOperationDetail\b/.test(pageSource),
    false,
    '详情页不应使用只返回 item 的旧读取',
  );

  const metadataBlock = extractBraceBlock(pageSource, "if (entry.kind === 'countdown')");
  assert.match(metadataBlock.text, /noIndex:\s*true/, 'countdown 元数据必须 noIndex');
  assert.match(
    metadataBlock.text,
    /pageMetadata\.operations(?:EarlyEntry|\.earlyEntry)\.title\[locale\]/,
    'countdown 元数据应使用通用标题',
  );
  assert.match(
    metadataBlock.text,
    /pageMetadata\.operations(?:EarlyEntry|\.earlyEntry)\.description\[locale\]/,
    'countdown 元数据应使用通用描述',
  );
  assert.equal(/\bitem\b/.test(metadataBlock.text), false, 'countdown 元数据不得读取 item');
  assert.equal(
    /entry\.(?:earlyEntry|item)\b/.test(metadataBlock.text),
    false,
    'countdown 元数据不得使用入口 id 或内容拼接标题/描述',
  );

  // 通用标题/描述本身是静态三语文案，并默认 noIndex（行为模块的配置审计）。
  const siteMetadataSource = await readSource('apps/web/lib/site-metadata.ts');
  const earlyMetadataBlock = extractBraceBlock(siteMetadataSource, 'operationsEarlyEntry:');
  assert.match(earlyMetadataBlock.text, /noIndex:\s*true/, '通用提前入口元数据应默认 noIndex');
  assert.match(earlyMetadataBlock.text, /title:\s*localized\(/, '通用标题应为静态三语文案');
  assert.match(earlyMetadataBlock.text, /description:\s*localized\(/, '通用描述应为静态三语文案');

  const bodyStart = pageSource.indexOf('export default async function OperationDetailPage');
  assert.notEqual(bodyStart, -1);
  const countdownBranch = extractBraceBlock(
    pageSource,
    "if (entry.kind === 'countdown')",
    bodyStart,
  );
  const safeBlock = stripSourceComments(countdownBranch.text);

  // 仅允许 SecondaryShell 与 OperationReleaseGate 两个组件出现在 countdown 分支。
  const componentTags = [
    ...new Set([...safeBlock.matchAll(/<([A-Z][A-Za-z0-9_]*)\b/g)].map((match) => match[1])),
  ].sort();
  assert.deepEqual(componentTags, ['OperationReleaseGate', 'SecondaryShell']);

  const forbiddenInCountdown: ReadonlyArray<readonly [string, RegExp]> = [
    ['MarkdownBlocks', /\bMarkdownBlocks\b/],
    ['AdminEditLink', /\bAdminEditLink\b/],
    ['OperationTableOfContents', /\bOperationTableOfContents\b/],
    ['OperationRelatedPois', /\bOperationRelatedPois\b/],
    ['OperationTagList', /\bOperationTagList\b/],
    ['IiaRatingTag', /\bIiaRatingTag\b/],
    ['TitleWithBreaks', /\bTitleWithBreaks\b/],
    ['serializeJsonLd', /\bserializeJsonLd\b/],
    ['application/ld+json', /application\/ld\+json/],
    ['dangerouslySetInnerHTML', /\bdangerouslySetInnerHTML\b/],
    ['<script>', /<script\b/],
    ['item', /\bitem\b/],
    ['entry.item', /entry\.item\b/],
  ];
  for (const [label, pattern] of forbiddenInCountdown) {
    assert.equal(pattern.test(safeBlock), false, `countdown 分支不应渲染/读取 ${label}`);
  }

  // 倒计时组件只接收安全入口与服务器时间锚点。
  const gateTag = /<OperationReleaseGate\b[\s\S]*?\/>/.exec(safeBlock)?.[0];
  assert.ok(gateTag, 'countdown 分支应渲染 OperationReleaseGate');
  const gateProps = [...gateTag.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)=\{/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(gateProps.sort(), ['entry', 'serverNow']);
  assert.ok(gateTag.includes('entry={entry.earlyEntry}'));
  assert.ok(gateTag.includes('serverNow={meta.generatedAt}'));

  const shellTag = /<SecondaryShell\b[^>]*>/.exec(safeBlock)?.[0];
  assert.ok(shellTag, 'countdown 分支应使用 SecondaryShell 外壳');
  assert.ok(shellTag.includes('title="运营信息"'), '外壳只能使用通用栏目标题');
  assert.equal(/title=\{/.test(shellTag), false, '外壳标题不得来自内容');
  assert.equal(
    shellTag.includes('secondaryActions'),
    false,
    'countdown 分支不应带管理入口/目录侧栏',
  );

  // countdown 分支必须先于 item 解构返回，避免未来内容继续走发布详情渲染。
  const itemDeclaration = pageSource.indexOf('const item = entry.item', bodyStart);
  assert.ok(itemDeclaration > countdownBranch.start, '发布内容渲染应在 countdown 分支之后');
  assert.ok(countdownBranch.end <= itemDeclaration, 'countdown 分支必须在解构 item 前 return');
});

test('倒计时组件静态审计：只接收安全入口，仅消费 id/publishAt，并包含到点刷新逻辑', async () => {
  const source = await readSource('apps/web/components/operations-release-countdown.tsx');
  assert.match(source, /^'use client';/);

  const gateStart = source.indexOf('export function OperationReleaseGate(');
  assert.notEqual(gateStart, -1, '应导出 OperationReleaseGate');
  const gateEnd = source.indexOf('\n  const ', gateStart);
  assert.notEqual(gateEnd, -1);
  const gateSignature = source.slice(gateStart, gateEnd);
  assert.ok(gateSignature.includes('entry: OperationsEarlyEntry;'), '只接收 OperationsEarlyEntry');
  assert.ok(gateSignature.includes('serverNow: string;'), '只接收 serverNow 字符串');
  for (const forbidden of [
    'title',
    'excerpt',
    'markdown',
    'content',
    'cover',
    'category',
    'tags',
    'item',
  ]) {
    assert.equal(
      new RegExp(`\\b${forbidden}\\b`).test(gateSignature),
      false,
      `OperationReleaseGate 不应接收 ${forbidden} 字段`,
    );
  }

  const listStart = source.indexOf('export function OperationsEarlyEntryList(');
  assert.notEqual(listStart, -1, '应导出 OperationsEarlyEntryList');
  const listEnd = source.indexOf('\n  if (', listStart);
  assert.notEqual(listEnd, -1);
  const listSignature = source.slice(listStart, listEnd);
  assert.ok(listSignature.includes('entries: OperationsEarlyEntry[];'));
  assert.ok(listSignature.includes('serverNow: string;'));
  for (const forbidden of [
    'title',
    'excerpt',
    'markdown',
    'content',
    'cover',
    'category',
    'tags',
    'item',
  ]) {
    assert.equal(
      new RegExp(`\\b${forbidden}\\b`).test(listSignature),
      false,
      `OperationsEarlyEntryList 不应接收 ${forbidden} 字段`,
    );
  }

  // 组件里对 entry 的访问只允许 id 与 publishAt，杜绝渲染未公开内容。
  const usedEntryFields = new Set(
    [...source.matchAll(/\bentry\.([A-Za-z_$][\w$]*)/g)].map((match) => match[1]),
  );
  assert.deepEqual([...usedEntryFields].sort(), ['id', 'publishAt']);
  assert.equal(source.includes('entry.title'), false);
  assert.equal(source.includes('entry.excerpt'), false);
  assert.equal(source.includes('entry.markdown'), false);
  assert.equal(source.includes('entry.cover'), false);
  assert.equal(source.includes('entry.category'), false);
  assert.equal(source.includes('entry.tags'), false);
  assert.equal(/\bOperationsContentDetail\b|\bOperationsFeedItem\b/.test(source), false);

  // 到点后自动 router.refresh 并约每秒重试；唤醒事件补刷；服务端时钟锚定。
  assert.match(source, /router\.refresh\(\)/, '到点后应调用 router.refresh()');
  assert.match(source, /setInterval\(/, '到点后应保留重试定时器');
  for (const eventName of ['visibilitychange', 'focus', 'online']) {
    assert.ok(source.includes(`'${eventName}'`), `应监听 ${eventName} 以在唤醒时补刷`);
  }
  assert.ok(source.includes('performance.now()'), '倒计时应基于 performance.now 的单调计时');
  assert.equal(source.includes('Date.now('), false, '首帧不得依赖客户端 Date.now');
  assert.equal(source.includes('localStorage'), false, '不得把倒计时/内容持久化到 localStorage');
});

test('公开读取入口静态审计：v1 API / sitemap / search / assistant 不读取或输出 earlyEntries', async () => {
  const scanned = [
    ...(await readTreeSources('apps/web/app/api/v1/public/operations')),
    ...(await readTreeSources('apps/web/lib/assistant')),
    ...(await readTreeSources('apps/web/app/api/assistant')),
    { file: 'apps/web/app/sitemap.ts', source: await readSource('apps/web/app/sitemap.ts') },
    {
      file: 'apps/web/app/search/page.tsx',
      source: await readSource('apps/web/app/search/page.tsx'),
    },
    {
      file: 'apps/web/components/search-page-client.tsx',
      source: await readSource('apps/web/components/search-page-client.tsx'),
    },
  ];
  assert.ok(scanned.length > 8, '静态审计应覆盖到多个公开读取文件');

  for (const { file, source } of scanned) {
    assert.equal(/\bearlyEntries\b/.test(source), false, `${file} 不应读取或输出 earlyEntries`);
    assert.equal(
      /\breadOperationsEarlyEntries\b/.test(source),
      false,
      `${file} 不应调用提前入口专用读取`,
    );
    assert.equal(
      /\breadOperationEntry\b/.test(source),
      false,
      `${file} 不应使用 countdown 入口读取（应只用已公开 item）`,
    );
    assert.equal(
      /operations-release-countdown/.test(source),
      false,
      `${file} 不应渲染提前入口倒计时组件`,
    );
  }

  const listSource = await readSource('apps/web/app/api/v1/public/operations/route.ts');
  assert.match(listSource, /\breadOperationsDetails\b/, 'v1 列表应使用只含已公开 items 的读取');
  assert.equal(/\breadOperationsFeed\b/.test(listSource), false);

  const detailSource = await readSource('apps/web/app/api/v1/public/operations/[id]/route.ts');
  assert.match(detailSource, /\breadOperationDetail\b/, 'v1 详情应使用只返回已公开 item 的读取');

  const sitemapSource = await readSource('apps/web/app/sitemap.ts');
  assert.match(sitemapSource, /\breadOperationsDetails\b/);
  assert.equal(/\breadOperationsFeed\b/.test(sitemapSource), false);

  const searchPageSource = await readSource('apps/web/app/search/page.tsx');
  assert.match(searchPageSource, /\breadOperationsFeed\b/);
  assert.equal(/\breadOperationEntry\b/.test(searchPageSource), false);

  const searchClientSource = await readSource('apps/web/components/search-page-client.tsx');
  assert.match(searchClientSource, /\bfeed\.items\b/, '搜索只从 feed.items 构建结果');
  assert.equal(/\bfeed\.earlyEntries\b/.test(searchClientSource), false);

  const assistantRetrievalSource = await readSource('apps/web/lib/assistant/retrieval.ts');
  assert.match(
    assistantRetrievalSource,
    /operationsResult\.value\.items/,
    'assistant 检索只读取 items',
  );
  const assistantSiteToolSource = await readSource('apps/web/lib/assistant/tools/site.ts');
  assert.match(assistantSiteToolSource, /feed\.items/, 'assistant 站内搜索只读取 items');
});

// ---------------------------------------------------------------------------
// 6. Service Worker 到点刷新不被缓存阻挡
// ---------------------------------------------------------------------------

function extractBraceBlock(
  source: string,
  anchor: string,
  fromIndex = 0,
): { text: string; start: number; end: number } {
  const anchorIndex = source.indexOf(anchor, fromIndex);
  assert.notEqual(anchorIndex, -1, `未找到源码锚点：${anchor}`);
  const openIndex = source.indexOf('{', anchorIndex + anchor.length);
  assert.notEqual(openIndex, -1, `锚点后缺少代码块：${anchor}`);
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];
    if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return {
          text: source.slice(anchorIndex, index + 1),
          start: anchorIndex,
          end: index + 1,
        };
      }
    }
  }
  throw new Error(`代码块未闭合：${anchor}`);
}

function stripSourceComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
}

test('sw.js 行为审计：operations 导航与 RSC 刷新保持网络优先，到点后拿到新响应', async () => {
  const source = await readSource('apps/web/public/sw.js');
  const version = /const YCT_SW_VERSION = '([^']+)'/.exec(source)?.[1];
  assert.ok(version, 'sw.js 应包含 YCT_SW_VERSION');
  const runtimeCacheName = `yct-runtime-${version}`;
  const shellCacheName = `yct-shell-${version}`;
  const networkLabel = 'network-fresh-response';

  interface FakeResponse {
    ok: boolean;
    status: number;
    label: string;
    url: string;
    clone(): FakeResponse;
  }
  interface FakeRequest {
    method: string;
    url: string;
    mode: string;
  }
  interface FakeFetchEvent {
    request: FakeRequest;
    respondWith(promise: Promise<FakeResponse>): void;
    waitUntil(promise: Promise<unknown>): void;
  }

  const listeners: Record<string, (event: FakeFetchEvent) => void> = {};
  const cacheStores = new Map<string, Map<FakeRequest, FakeResponse>>();
  const fetchCalls: string[] = [];
  const makeResponse = (label: string, url = ''): FakeResponse => {
    const response: FakeResponse = {
      ok: true,
      status: 200,
      label,
      url,
      clone: () => makeResponse(label, url),
    };
    return response;
  };

  const cacheApi = {
    async open(name: string) {
      let store = cacheStores.get(name);
      if (!store) {
        store = new Map<FakeRequest, FakeResponse>();
        cacheStores.set(name, store);
      }
      const openedStore = store;
      return {
        async put(request: FakeRequest, response: FakeResponse) {
          openedStore.set(request, response);
        },
        async match(request: FakeRequest) {
          return openedStore.get(request);
        },
      };
    },
    async match(request: FakeRequest) {
      for (const store of cacheStores.values()) {
        const hit = store.get(request);
        if (hit) return hit;
      }
      return undefined;
    },
    async keys() {
      return [...cacheStores.keys()];
    },
    async delete(name: string) {
      return cacheStores.delete(name);
    },
  };

  const context = vm.createContext({
    self: {
      location: {
        hostname: 'yct.example.test',
        href: 'https://yct.example.test/sw.js',
        origin: 'https://yct.example.test',
      },
      addEventListener(type: string, listener: (event: FakeFetchEvent) => void) {
        listeners[type] = listener;
      },
      skipWaiting: async () => undefined,
      clients: {
        claim: async () => undefined,
        matchAll: async () => [],
        openWindow: async () => undefined,
      },
      registration: { showNotification: async () => undefined, unregister: async () => undefined },
    },
    caches: cacheApi,
    fetch: async (input: FakeRequest | string) => {
      const url = typeof input === 'string' ? input : input.url;
      fetchCalls.push(url);
      return makeResponse(networkLabel, url);
    },
    Response: { error: () => makeResponse('response-error') },
    URL,
    console,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(source, context, { filename: 'apps/web/public/sw.js' });

  const onFetch = listeners.fetch;
  assert.equal(typeof onFetch, 'function', 'sw.js 应注册 fetch 监听');

  const seedStale = (cacheName: string, request: FakeRequest) => {
    let store = cacheStores.get(cacheName);
    if (!store) {
      store = new Map<FakeRequest, FakeResponse>();
      cacheStores.set(cacheName, store);
    }
    store.set(request, makeResponse('stale-cached-response', request.url));
  };

  const dispatchFetch = async (request: FakeRequest) => {
    fetchCalls.length = 0;
    let responded = false;
    let responsePromise: Promise<FakeResponse> | undefined;
    const waitUntilPromises: Array<Promise<unknown>> = [];
    onFetch({
      request,
      respondWith(promise: Promise<FakeResponse>) {
        responded = true;
        responsePromise = Promise.resolve(promise);
      },
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(Promise.resolve(promise));
      },
    });
    const response = responsePromise ? await responsePromise : undefined;
    await Promise.allSettled(waitUntilPromises);
    return { responded, response, fetchCalls: [...fetchCalls] };
  };

  // 1) 导航到 /operations/<id>：即便运行时缓存里有旧 HTML，也必须先走网络。
  const navigationRequest: FakeRequest = {
    method: 'GET',
    url: 'https://yct.example.test/operations/early-entry-id',
    mode: 'navigate',
  };
  seedStale(runtimeCacheName, navigationRequest);
  const navigation = await dispatchFetch(navigationRequest);
  assert.equal(navigation.responded, true, 'operations 导航应被 SW 接管');
  assert.equal(
    navigation.response?.label,
    networkLabel,
    'operations 导航必须网络优先，不能返回缓存里的旧页面',
  );
  assert.ok(navigation.fetchCalls.some((url) => url.includes('/operations/early-entry-id')));

  // 2) 倒计时到点后 router.refresh() 发出的 RSC 请求：同样网络优先。
  const rscRequest: FakeRequest = {
    method: 'GET',
    url: 'https://yct.example.test/operations/early-entry-id?_rsc=refresh-1',
    mode: 'cors',
  };
  seedStale(runtimeCacheName, rscRequest);
  const rsc = await dispatchFetch(rscRequest);
  assert.equal(rsc.responded, true, 'RSC 刷新 operations 详情应被 SW 接管');
  assert.equal(
    rsc.response?.label,
    networkLabel,
    'RSC 刷新必须网络优先，到点后能立即拿到已发布内容',
  );

  // 3) 首页 RSC 刷新：不得被旧缓存直接返回；未被接管（浏览器直接走网络）或网络优先均可。
  const homeRscRequest: FakeRequest = {
    method: 'GET',
    url: 'https://yct.example.test/?_rsc=refresh-2',
    mode: 'cors',
  };
  seedStale(shellCacheName, homeRscRequest);
  const homeRsc = await dispatchFetch(homeRscRequest);
  assert.ok(
    !homeRsc.responded || homeRsc.response?.label === networkLabel,
    '首页 RSC 刷新不得被旧缓存挡住',
  );
  if (homeRsc.responded) {
    assert.ok(homeRsc.fetchCalls.length > 0, '首页 RSC 刷新被接管时必须发出网络请求');
  }

  // 4) 首页整页导航：流式首屏也必须先走网络，不能返回缓存的旧首页。
  const homeNavigationRequest: FakeRequest = {
    method: 'GET',
    url: 'https://yct.example.test/',
    mode: 'navigate',
  };
  seedStale(shellCacheName, homeNavigationRequest);
  const homeNavigation = await dispatchFetch(homeNavigationRequest);
  assert.equal(homeNavigation.responded, true);
  assert.equal(
    homeNavigation.response?.label,
    networkLabel,
    '首页导航应先走网络，避免到点后刷新仍看到旧入口',
  );

  // 5) 首页数据接口 /api/operations/feed 也必须网络优先：旧缓存里的 earlyEntries
  //    不能让到点后的列表继续显示倒计时，也不能把旧 items 推迟到下一次请求。
  const dataCacheName = `yct-data-${version}`;
  const feedRequest: FakeRequest = {
    method: 'GET',
    url: 'https://yct.example.test/api/operations/feed',
    mode: 'cors',
  };
  seedStale(dataCacheName, feedRequest);
  const feedResult = await dispatchFetch(feedRequest);
  assert.equal(feedResult.responded, true, '/api/operations/feed 应被 SW 接管');
  assert.equal(
    feedResult.response?.label,
    networkLabel,
    '/api/operations/feed 必须网络优先，不得先返回旧缓存',
  );
});

// ---------------------------------------------------------------------------
// 7. 第二轮反馈：统一入口样式、简化倒计时
// ---------------------------------------------------------------------------

/** 取顶层函数（含函数体）的源码片段：从 anchor 起，到下一个顶层 function 声明为止。 */
function extractTopLevelFunction(source: string, anchor: string): string {
  const start = source.indexOf(anchor);
  assert.notEqual(start, -1, `未找到顶层函数：${anchor}`);
  const rest = source.slice(start + anchor.length);
  const nextFunction = /\n(?:export\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*/.exec(rest);
  return source.slice(
    start,
    nextFunction ? start + anchor.length + nextFunction.index : source.length,
  );
}

test('首页未发布入口与正式资讯卡片同构：复用 feed-item 结构，仅标“未发布”，不泄露真实内容', async () => {
  const source = await readSource('apps/web/components/operations-release-countdown.tsx');
  const listBody = extractTopLevelFunction(source, 'function EarlyEntryListBody(');

  // 直接返回 fragment，不再有独立的 section/ul/li 预告区块或旧花哨类。
  assert.match(listBody, /return\s*\(\s*<>/, 'EarlyEntryListBody 应直接返回 fragment');
  for (const forbiddenTag of ['<section', '<ul', '<li', '<article', '<header']) {
    assert.equal(
      listBody.includes(forbiddenTag),
      false,
      `未发布入口不应再渲染 ${forbiddenTag} 区块`,
    );
  }
  for (const oldClass of [
    'operations-early-entry',
    'operations-countdown',
    'operation-release-gate-card',
    'operation-release-gate-icon',
    'operation-release-gate-title',
    'operation-release-gate-date',
  ]) {
    assert.equal(source.includes(oldClass), false, `组件不应再使用旧样式类 ${oldClass}`);
  }

  // 与正式资讯卡片同构：同一 Link / cover / copy / meta 结构，仅多一个“未发布”徽标。
  const componentTags = [
    ...new Set([...listBody.matchAll(/<([A-Z][A-Za-z0-9_]*)\b/g)].map((match) => match[1])),
  ];
  assert.deepEqual(componentTags, ['Link'], '列表卡片只应渲染 Link，不引入倒计时/内容组件');
  assert.ok(
    listBody.includes('className="operations-feed-item is-unpublished"'),
    '未发布卡片应复用 operations-feed-item 并仅追加 is-unpublished',
  );
  for (const className of [
    'feed-item-cover',
    'feed-item-copy',
    'feed-item-meta',
    'feed-item-unpublished',
  ]) {
    assert.ok(listBody.includes(className), `未发布卡片应复用正式卡片结构 ${className}`);
  }
  assert.ok(
    listBody.includes("aria-label={t('operations.earlyEntry.cardAria', { date: publishDate })}"),
  );
  // 不渲染真实封面图/封面颜色/分类/标签/标题/摘要。
  assert.equal(
    /<img\b|<ProgressiveImage\b|style=\{\{/.test(listBody),
    false,
    '未发布卡片不得渲染真实封面',
  );
  assert.equal(/\bitem\./.test(listBody), false, '未发布卡片不得引用公开内容对象 item');
  for (const forbidden of [
    'entry.title',
    'entry.excerpt',
    'entry.markdown',
    'entry.cover',
    'entry.coverImageUrl',
    'entry.coverColor',
    'entry.categoryId',
    'entry.tags',
    'entry.customTags',
    'coverImageUrl',
    'formatOperationsCategoryLabel',
    'ProgressiveImage',
    'IiaRatingTag',
    'TitleWithBreaks',
  ]) {
    assert.equal(listBody.includes(forbidden), false, `未发布卡片不得读取/渲染 ${forbidden}`);
  }

  // 标题、描述、徽标与发布时间提示全部为通用文案；旧“独立预告区块”文案不再使用。
  assert.ok(listBody.includes("<h2>{t('operations.earlyEntry.title')}</h2>"), '标题应为通用文案');
  assert.ok(
    listBody.includes("<p>{t('operations.earlyEntry.description')}</p>"),
    '摘要应为通用说明',
  );
  assert.ok(listBody.includes("{t('operations.earlyEntry.badge')}"), '应渲染通用“未发布”徽标');
  assert.ok(
    listBody.includes("t('operations.earlyEntry.publishAt', { date: publishDate })"),
    '只展示通用预计发布时间',
  );
  for (const oldCopy of ['earlyEntry.regionTitle', 'earlyEntry.listAria', 'earlyEntry.open']) {
    assert.equal(listBody.includes(oldCopy), false, `列表卡片不应再使用旧预告文案 ${oldCopy}`);
  }
});

test('首页未发布入口不展示倒计时：列表分支不渲染倒计时数字，到点刷新与唤醒逻辑保留', async () => {
  const source = await readSource('apps/web/components/operations-release-countdown.tsx');
  const listBody = extractTopLevelFunction(source, 'function EarlyEntryListBody(');
  const publicList = extractTopLevelFunction(source, 'export function OperationsEarlyEntryList(');

  // 列表相关函数/分支不得引用任何倒计时渲染或倒计时单位文案。
  const countdownOnlyTokens = [
    'ReleaseStatus',
    'ReleaseCountdownLine',
    'ReleaseCountdown',
    'ReleaseRefreshing',
    'CountdownUnit',
    'operations-release-countdown',
    'operations-release-spinner',
    'splitRemaining',
    'countdownAria',
    'earlyEntry.remaining',
    'earlyEntry.unit.',
  ];
  for (const token of countdownOnlyTokens) {
    assert.equal(listBody.includes(token), false, `首页入口列表不应渲染/引用 ${token}`);
    assert.equal(
      publicList.includes(token),
      false,
      `OperationsEarlyEntryList 不应渲染/引用 ${token}`,
    );
  }
  // 列表以 display=false 的发布时钟只安排到点刷新，不做每秒倒计时显示。
  assert.ok(
    listBody.includes('useReleaseClock(deadlines, serverNow);'),
    '列表应以非展示模式（display=false）使用发布时钟',
  );
  assert.equal(
    /useReleaseClock\([^)]*,\s*true\s*\)/.test(listBody),
    false,
    '列表不得以 display=true 驱动倒计时显示',
  );
  assert.equal(listBody.includes('Date.now('), false, '列表首帧不得依赖客户端 Date.now');

  // 到点自动刷新逻辑保留：列表仍共用 useReleaseClock 的刷新/重试/唤醒循环。
  assert.match(source, /router\.refresh\(\)/, '到点后应调用 router.refresh()');
  assert.match(source, /setInterval\(refreshOnce, REFRESH_RETRY_MS\)/, '到点后应保留每秒重试');
  for (const eventName of ['visibilitychange', 'focus', 'online']) {
    assert.ok(source.includes(`'${eventName}'`), `应保留 ${eventName} 唤醒补刷`);
  }
  assert.ok(source.includes('performance.now()'), '倒计时应基于 performance.now 的单调计时');
});

test('首页接入：未发布入口与正式卡片并列于 .operations-feed-list，仅“全部”可见且空态计入', async () => {
  const source = await readSource('apps/web/components/operations-home.tsx');
  const homeBlock = extractTopLevelFunction(source, 'export function OperationsHome(');
  const feedListBlock = extractTopLevelFunction(source, 'function FeedList(');

  // 全文件只有一处渲染未发布入口，且位于 FeedList 内，无法脱离 .operations-feed-list 单独成区。
  assert.equal(
    (source.match(/<OperationsEarlyEntryList\b/g) ?? []).length,
    1,
    '未发布入口只应通过 FeedList 渲染一次',
  );
  assert.ok(feedListBlock.includes('<OperationsEarlyEntryList'), 'FeedList 应渲染未发布入口');
  const containerIndex = feedListBlock.indexOf('<div className="operations-feed-list">');
  const earlyIndex = feedListBlock.indexOf('<OperationsEarlyEntryList');
  const formalCardsIndex = feedListBlock.indexOf('{items.map((item) => (');
  assert.ok(containerIndex !== -1, 'FeedList 应使用 .operations-feed-list 容器');
  assert.ok(earlyIndex > containerIndex, '未发布入口应位于 .operations-feed-list 内');
  assert.ok(formalCardsIndex > earlyIndex, '未发布入口应与正式卡片并列渲染（先入口、后正式卡片）');
  assert.ok(
    feedListBlock.includes(
      '<OperationsEarlyEntryList entries={earlyEntries} serverNow={serverNow} />',
    ),
  );
  assert.ok(feedListBlock.includes('className="operations-feed-item"'), '正式卡片沿用同一卡片结构');
  assert.match(
    feedListBlock,
    /\{earlyEntries\.length > 0 && serverNow \? \(/,
    '只有存在未发布入口与 serverNow 时才渲染',
  );

  // 仅“全部”分类可见：feed.earlyEntries 只经过 activeCategory === 'all' 过滤一次。
  assert.match(
    homeBlock,
    /const visibleEarlyEntries = activeCategory === 'all' \? feed\.earlyEntries : \[\];/,
    '未发布入口只在“全部”分类可见，分类筛选时为空数组',
  );
  assert.equal(
    (homeBlock.match(/feed\.earlyEntries/g) ?? []).length,
    1,
    '组件只能通过统一的可见性过滤读取 feed.earlyEntries',
  );
  assert.equal(
    (homeBlock.match(/earlyEntries=\{visibleEarlyEntries\}/g) ?? []).length,
    1,
    '只向主 FeedList 传入可见的未发布入口',
  );
  assert.ok(
    homeBlock.includes('serverNow={feed.meta.generatedAt}'),
    '首页入口应使用响应生成时间作为到点锚点',
  );

  // 空态判断与主列表渲染条件都包含未发布入口（只有入口时也不显示空态）。
  assert.match(
    homeBlock,
    /currentItems\.length > 0 \|\| expiredItems\.length > 0 \|\| visibleEarlyEntries\.length > 0 \?/,
    '空态判断必须包含未发布入口',
  );
  assert.match(
    homeBlock,
    /\{currentItems\.length > 0 \|\| visibleEarlyEntries\.length > 0 \? \(/,
    '只有未发布入口时也应渲染 FeedList',
  );

  // “过期消息”折叠分组不展示未发布入口。
  const expiredBlock = /<details className="expired-feed-group">[\s\S]*?<\/details>/.exec(
    homeBlock,
  )?.[0];
  assert.ok(expiredBlock, '过期消息分组应保留');
  assert.equal(expiredBlock.includes('earlyEntries'), false, '过期分组不应展示未发布入口');
  assert.equal(expiredBlock.includes('OperationsEarlyEntryList'), false);
});

test('详情倒计时去装饰化：复用 operation-detail 排版与一行简洁倒计时，不残留旧卡片/图标/分格样式', async () => {
  const source = await readSource('apps/web/components/operations-release-countdown.tsx');
  const gateBlock = extractTopLevelFunction(source, 'export function OperationReleaseGate(');
  const gate = stripSourceComments(gateBlock);

  // 复用正式详情的文章头部排版，不用独立方盒卡片。
  assert.ok(
    gate.includes('className="operation-detail operation-release-gate"'),
    '倒计时占位应复用 operation-detail 排版',
  );
  assert.ok(
    gate.includes('<header className="operation-detail-header">'),
    '倒计时占位应复用 operation-detail-header 头部',
  );
  assert.ok(gate.includes("<h1>{t('operations.earlyEntry.title')}</h1>"), '标题应为通用文案');
  assert.ok(gate.includes("<p>{t('operations.earlyEntry.description')}</p>"), '说明应为通用文案');
  assert.ok(gate.includes("{t('operations.earlyEntry.badge')}"), '应只标通用“未发布”');
  assert.ok(gate.includes('feed-item-unpublished'), '徽标复用 .feed-item-unpublished');
  assert.ok(
    gate.includes('<ReleaseStatus deadlineMs={deadlineMs} nowMs={nowMs} t={t} />'),
    '详情下方只保留一行简洁倒计时',
  );
  assert.ok(gate.includes("t('operations.earlyEntry.publishAt', { date: publishDate })"));

  // 去装饰化：旧方盒卡片、圆形图标、渐变、分格倒计时类均不得回流。
  for (const forbidden of [
    'operation-release-gate-card',
    'operation-release-gate-icon',
    'operation-release-gate-title',
    'operation-release-gate-description',
    'operation-release-gate-date',
    'operations-countdown',
    'operations-early-entry',
    'hourglass_top',
    'event_upcoming',
  ]) {
    assert.equal(source.includes(forbidden), false, `倒计时组件不应残留旧装饰 ${forbidden}`);
  }
  assert.equal(source.toLowerCase().includes('gradient'), false, '倒计时组件不应使用渐变');
  assert.equal(
    gate.includes('material-symbols-outlined'),
    false,
    '详情倒计时占位不应再渲染圆形/沙漏图标',
  );

  // 新的简洁倒计时类名与分段结构。
  assert.ok(source.includes('className="operations-release-countdown"'));
  assert.ok(source.includes('className="operations-release-countdown is-refreshing"'));
  for (const part of [
    'operations-release-countdown-label',
    'operations-release-countdown-time',
    'operations-release-countdown-unit',
    'operations-release-countdown-value',
  ]) {
    assert.ok(source.includes(part), `简洁倒计时应保留 ${part}`);
  }
  assert.equal(
    source.includes('operations-countdown'),
    false,
    '不得残留旧 operations-countdown 类',
  );
  assert.equal(
    source.includes('operations-countdown-unit'),
    false,
    '不得残留旧方盒分格类 operations-countdown-unit',
  );
});

test('入口文案：badge 三语言为 未发布 / 未發布 / Unpublished，通用标题与说明保留', async () => {
  const catalogSource = await readSource('apps/web/lib/i18n-catalog.ts');
  const badgeValues = [
    ...catalogSource.matchAll(/['"]operations\.earlyEntry\.badge['"]:\s*'([^']*)'/g),
  ].map((match) => match[1]);
  assert.deepEqual(
    badgeValues,
    ['未发布', '未發布', 'Unpublished'],
    '未发布入口徽标的三语文案应分别为 未发布 / 未發布 / Unpublished',
  );

  for (const key of [
    'operations.earlyEntry.title',
    'operations.earlyEntry.description',
    'operations.earlyEntry.publishAt',
    'operations.earlyEntry.cardAria',
    'operations.earlyEntry.gateAria',
  ]) {
    assert.ok(catalogSource.includes(`'${key}'`), `i18n 应保留通用文案键 ${key}`);
  }
});

test('CSS 静态审计：移除旧预告/倒计时花哨样式，保留未发布徽标、简洁倒计时与 reduced-motion spinner', async () => {
  const layoutCss = await readSource('apps/web/app/styles/20-layout.css');
  const oldClasses = [
    '.operations-early-entry-',
    '.operations-countdown',
    '.operation-release-gate-card',
    '.operation-release-gate-icon',
    '.operation-release-gate-title',
    '.operation-release-gate-date',
  ];
  for (const oldClass of oldClasses) {
    assert.equal(layoutCss.includes(oldClass), false, `20-layout.css 不应残留旧样式 ${oldClass}`);
  }
  // 旧类也不得散落在其它样式表中。
  const styleDirectory = path.join(process.cwd(), 'apps/web/app/styles');
  const styleFiles = (await readdir(styleDirectory)).filter((name) => name.endsWith('.css'));
  assert.ok(styleFiles.length > 0, '应能读取到站点样式表');
  for (const file of styleFiles) {
    if (file === '20-layout.css') continue;
    const css = await readSource(`apps/web/app/styles/${file}`);
    for (const oldClass of [
      '.operations-early-entry-',
      '.operations-countdown',
      '.operation-release-gate-card',
    ]) {
      assert.equal(css.includes(oldClass), false, `${file} 不应残留旧样式 ${oldClass}`);
    }
  }

  // 新的未发布徽标与简洁倒计时样式存在。
  assert.match(layoutCss, /\.feed-item-unpublished\s*\{/, '应定义 .feed-item-unpublished');
  assert.match(
    layoutCss,
    /\.operations-release-countdown\s*\{/,
    '应定义 .operations-release-countdown',
  );
  assert.match(layoutCss, /\.operations-release-spinner\s*\{/, '应保留刷新 spinner 样式');
  assert.match(layoutCss, /@keyframes\s+operations-release-spin\s*\{/, '应保留 spinner 动画关键帧');

  // 简洁倒计时规则是一行文本布局，不再有背景/渐变/方盒阴影/分格。
  const countdownRule = /\.operations-release-countdown\s*\{([^}]*)\}/.exec(layoutCss)?.[1];
  assert.ok(countdownRule, '应能提取 .operations-release-countdown 规则');
  for (const decorative of [
    'background',
    'gradient',
    'display: grid',
    'border-radius',
    'box-shadow',
    'animation:',
  ]) {
    assert.equal(
      countdownRule.includes(decorative),
      false,
      `.operations-release-countdown 不应包含装饰属性 ${decorative}`,
    );
  }
  assert.match(countdownRule, /display:\s*flex/, '简洁倒计时应为文本行布局');

  // 保留 reduced-motion spinner 规则（系统偏好与站内设置两条路径）。
  assert.match(
    layoutCss,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*:root:not\(\[data-motion='full'\]\)\s*\.operations-release-spinner\s*\{\s*animation:\s*none;/,
    'prefers-reduced-motion 下应停止 spinner 动画',
  );
  assert.match(
    layoutCss,
    /:root\[data-motion='reduced'\]\s*\.operations-release-spinner\s*\{\s*animation:\s*none;/,
    '站内 reduced 动效设置下应停止 spinner 动画',
  );
});
