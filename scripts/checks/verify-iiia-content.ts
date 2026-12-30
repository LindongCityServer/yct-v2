/**
 * 运营消息可选自评字段的离线校验。
 *
 * 覆盖：
 * - IIIA 1.1 合法档位（含两位档与 AI 主题星号）及输入归一化；
 * - 标签配色级别按规范取较高一维，并覆盖组件与 CSS 的六档色阶；
 * - 后台草稿 schema 允许省略该字段，并拒绝非法档位；
 * - 编辑器草稿与保存 payload 的双向映射保留/清空该字段。
 *
 * 运行：pnpm operations:iiia:check
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  IIIA_BASE_RATINGS,
  IIIA_LEVELS,
  IIIA_RATINGS,
  buildIiiaRating,
  describeIiiaRating,
  getIiiaBaseRating,
  getIiiaLevel,
  isIiiaAiTheme,
  normalizeIiiaRating,
} from '../../packages/contracts/src';
import { adminContentDraftSchema } from '../../apps/web/lib/admin-content-draft-schema';
import {
  createContentEditorDraft,
  toContentDraftPayload,
} from '../../apps/web/lib/content-editor-draft';
import type { AdminContentRecord } from '../../apps/web/lib/content-workflow';
import { readOperationDetail, readOperationsFeed } from '../../apps/web/lib/operations-content';

const draftInput = {
  title: '测试运营消息',
  categoryId: '运营信息',
  markdown: '正文',
  assetIds: [],
  showInBanner: false,
  relatedPoiMarkerIds: [],
};

test('IIIA 档位集合覆盖全部单数字与两位组合，并支持主题星号', () => {
  assert.equal(IIIA_BASE_RATINGS.length, 26);
  assert.equal(IIIA_RATINGS.length, 52);
  assert.equal(new Set(IIIA_RATINGS).size, 52);
  assert.ok(IIIA_BASE_RATINGS.includes('IIIA4'));
  assert.ok(IIIA_BASE_RATINGS.includes('IIIA02'));
  assert.ok(IIIA_RATINGS.includes('IIIA24*'));
  assert.ok(!IIIA_BASE_RATINGS.includes('IIIA23' as never));
});

test('输入归一化接受常见写法并拒绝非法档位', () => {
  assert.equal(normalizeIiiaRating('IIIA4'), 'IIIA4');
  assert.equal(normalizeIiiaRating('4'), 'IIIA4');
  assert.equal(normalizeIiiaRating('iiia-24*'), 'IIIA24*');
  assert.equal(normalizeIiiaRating(' IIIA 02 '), 'IIIA02');
  assert.equal(normalizeIiiaRating('IIIA23'), undefined);
  assert.equal(normalizeIiiaRating('IIIA6'), undefined);
  assert.equal(normalizeIiiaRating(''), undefined);
  assert.equal(normalizeIiiaRating(null), undefined);
});

test('档位文案与星号拆分', () => {
  assert.equal(describeIiiaRating('IIIA4'), 'AI 主导，人打下手');
  assert.equal(describeIiiaRating('IIIA24'), '主旨思路 2 · 实现过程 4');
  assert.equal(describeIiiaRating('IIIA4*'), 'AI 主导，人打下手；主题围绕 AI');
  assert.equal(getIiiaBaseRating('IIIA24*'), 'IIIA24');
  assert.equal(isIiiaAiTheme('IIIA4*'), true);
  assert.equal(isIiiaAiTheme('IIIA4'), false);
  assert.equal(buildIiiaRating('IIIA13', true), 'IIIA13*');
  assert.equal(buildIiiaRating('', true), undefined);
});

test('配色级别按规范取较高一维，星号不改变级别', () => {
  assert.deepEqual([...IIIA_LEVELS], [0, 1, 2, 3, 4, 5]);
  assert.equal(getIiiaLevel('IIIA0'), 0);
  assert.equal(getIiiaLevel('IIIA1'), 1);
  assert.equal(getIiiaLevel('IIIA3'), 3);
  assert.equal(getIiiaLevel('IIIA4'), 4);
  assert.equal(getIiiaLevel('IIIA5'), 5);
  // 两位档取主旨思路 / 实现过程中较大的一维，与 IIIA 规范页取色一致。
  assert.equal(getIiiaLevel('IIIA20'), 2);
  assert.equal(getIiiaLevel('IIIA24'), 4);
  assert.equal(getIiiaLevel('IIIA24*'), 4);
  assert.equal(getIiiaLevel('IIIA05'), 5);
  assert.equal(getIiiaLevel('IIIA13*'), 3);
  assert.equal(getIiiaLevel('IIIA52'), 5);
  for (const rating of IIIA_RATINGS) {
    assert.ok(IIIA_LEVELS.includes(getIiiaLevel(rating)), rating);
  }
});

test('IIIA 标签组件与样式覆盖六档配色', async () => {
  const badgeSource = await readFile(
    path.join(process.cwd(), 'apps/web/components/iia-rating-badge.tsx'),
    'utf8',
  );
  assert.equal(badgeSource.match(/data-iiia-level=\{getIiiaLevel\(rating\)\}/g)?.length, 2);

  const css = await readFile(path.join(process.cwd(), 'apps/web/app/styles/10-base.css'), 'utf8');
  // 与 IIIA 规范页 --c0..--c5 对齐；任意一档都不能回退成统一的 4 级紫色。
  const palette: Record<string, string> = {
    '0': '#fbb47e',
    '1': '#d39390',
    '2': '#b660a8',
    '3': '#b84ccc',
    '4': '#8e61e5',
    '5': '#4d6bfe',
  };
  for (const [level, color] of Object.entries(palette)) {
    const rule = new RegExp(
      `\\.iia-rating-badge\\[data-iiia-level='${level}'\\]\\s*\\{\\s*--iia-rating-accent:\\s*${color};\\s*\\}`,
    );
    assert.match(css, rule, `缺少 ${level} 级配色`);
  }
});

test('后台 schema 中 IIIA 字段可选、归一化并拒绝非法值', () => {
  const omitted = adminContentDraftSchema.parse(draftInput);
  assert.equal(omitted.iiiaRating, undefined);

  const empty = adminContentDraftSchema.parse({ ...draftInput, iiiaRating: '' });
  assert.equal(empty.iiiaRating, undefined);

  const normalized = adminContentDraftSchema.parse({
    ...draftInput,
    iiiaRating: 'IIIA-24*',
  });
  assert.equal(normalized.iiiaRating, 'IIIA24*');

  for (const invalid of ['IIIA23', 'IIIA6', 'not-iiia']) {
    const parsed = adminContentDraftSchema.safeParse({ ...draftInput, iiiaRating: invalid });
    assert.equal(parsed.success, false, invalid);
  }
});

test('编辑器草稿与保存 payload 保留可选 IIIA 字段', () => {
  const record = {
    contentId: 'test-content',
    sourceKind: 'local_content_store',
    revision: {
      id: 'test-revision',
      contentId: 'test-content',
      title: '测试运营消息',
      categoryId: '运营信息',
      markdown: '正文',
      status: 'published',
      assetIds: [],
    },
    metadata: {
      showInBanner: false,
      iiiaRating: 'IIIA13*',
    },
    createdAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T00:00:00.000Z',
  } as AdminContentRecord;

  const editorDraft = createContentEditorDraft(record);
  assert.equal(editorDraft.metadata.iiiaRating, 'IIIA13*');
  assert.equal(toContentDraftPayload(editorDraft).iiiaRating, 'IIIA13*');

  const withoutRating = createContentEditorDraft({
    ...record,
    metadata: { showInBanner: false },
  });
  assert.equal(withoutRating.metadata.iiiaRating, undefined);
  assert.equal(toContentDraftPayload(withoutRating).iiiaRating, undefined);
});

test('运营 feed 与详情只在字段存在时输出 IIIA 标签', async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'yct-iiia-content-'));
  const storePath = path.join(temporaryDirectory, 'content-store.json');
  const previousStorePath = process.env.YCT_CONTENT_STORE_PATH;
  const previousLegacySource = process.env.YCT_LEGACY_DATA_SOURCE;
  const previousLegacyDir = process.env.YCT_LEGACY_DATA_DIR;

  const record = (contentId: string, metadata: Record<string, unknown>) => ({
    contentId,
    revision: {
      id: `revision-${contentId}`,
      contentId,
      title: `测试消息 ${contentId}`,
      categoryId: '运营信息',
      markdown: '正文',
      status: 'published',
      assetIds: [],
      publishedAt: '2026-12-29T00:00:00.000Z',
    },
    metadata: { showInBanner: false, ...metadata },
    createdAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T00:00:00.000Z',
  });

  process.env.YCT_CONTENT_STORE_PATH = storePath;
  process.env.YCT_LEGACY_DATA_SOURCE = 'local';
  delete process.env.YCT_LEGACY_DATA_DIR;

  try {
    await writeFile(
      storePath,
      JSON.stringify({
        version: 1,
        records: [record('rated-content', { iiiaRating: 'IIIA4*' }), record('unrated-content', {})],
      }),
      'utf8',
    );

    const feed = await readOperationsFeed();
    const rated = feed.items.find((item) => item.id === 'rated-content');
    const unrated = feed.items.find((item) => item.id === 'unrated-content');
    assert.equal(rated?.iiiaRating, 'IIIA4*');
    assert.equal(unrated?.iiiaRating, undefined);

    const detail = await readOperationDetail('rated-content');
    assert.equal(detail.item?.iiiaRating, 'IIIA4*');
  } finally {
    if (previousStorePath === undefined) delete process.env.YCT_CONTENT_STORE_PATH;
    else process.env.YCT_CONTENT_STORE_PATH = previousStorePath;
    if (previousLegacySource === undefined) delete process.env.YCT_LEGACY_DATA_SOURCE;
    else process.env.YCT_LEGACY_DATA_SOURCE = previousLegacySource;
    if (previousLegacyDir === undefined) delete process.env.YCT_LEGACY_DATA_DIR;
    else process.env.YCT_LEGACY_DATA_DIR = previousLegacyDir;
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
