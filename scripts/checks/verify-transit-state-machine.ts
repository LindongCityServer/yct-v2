import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  canRestoreTransitDataRevision,
  transitionTransitDataRevisionStatus,
} from '../../packages/domain/src/index.ts';
import { publishTransitDataRevisionAtomically } from '../../apps/web/lib/transit-data-store.ts';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('状态机允许 superseded 恢复到 published，archived 仍是终态', () => {
  assert.deepEqual(transitionTransitDataRevisionStatus('superseded', 'published'), { ok: true });
  assert.deepEqual(transitionTransitDataRevisionStatus('published', 'superseded'), { ok: true });

  const archivedToPublished = transitionTransitDataRevisionStatus('archived', 'published');
  assert.equal(archivedToPublished.ok, false);
  for (const next of ['imported', 'pending_review', 'approved', 'rejected', 'superseded'] as const) {
    assert.equal(transitionTransitDataRevisionStatus('archived', next).ok, false);
  }
});

test('恢复检查只接受 superseded，已归档版本不能恢复发布', () => {
  assert.deepEqual(
    canRestoreTransitDataRevision({ revisionStatus: 'superseded', validationErrorCount: 0 }),
    { ok: true },
  );
  assert.equal(
    canRestoreTransitDataRevision({ revisionStatus: 'archived', validationErrorCount: 0 }).ok,
    false,
  );
  assert.equal(
    canRestoreTransitDataRevision({ revisionStatus: 'published', validationErrorCount: 0 }).ok,
    false,
  );
});

test('原子发布在状态与期望不一致时拒绝写入，避免归档版本被并发写成发布态', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-transit-state-'));
  const storePath = path.join(directory, 'transit-store.json');
  await writeFile(
    storePath,
    `${JSON.stringify({
      version: 1,
      revisions: [
        {
          revisionId: 'revision-archived',
          datasetId: 'dataset-1',
          status: 'archived',
          importedAt: '2026-12-15T00:00:00.000Z',
        },
      ],
    })}\n`,
    'utf8',
  );

  const previousStorePath = process.env.YCT_TRANSIT_DATA_STORE_PATH;
  process.env.YCT_TRANSIT_DATA_STORE_PATH = storePath;
  try {
    const rejected = await publishTransitDataRevisionAtomically(
      'revision-archived',
      (current) => ({ ...current, status: 'published' }),
      { expectedStatus: 'superseded' },
    );
    assert.equal(rejected, undefined);

    const stored = JSON.parse(await readFile(storePath, 'utf8')) as {
      revisions: Array<{ status: string }>;
    };
    assert.equal(stored.revisions[0]?.status, 'archived');

    const accepted = await publishTransitDataRevisionAtomically(
      'revision-archived',
      (current) => ({ ...current, status: 'published' }),
      { expectedStatus: 'archived' },
    );
    assert.equal(accepted?.status, 'published');
  } finally {
    if (previousStorePath === undefined) {
      delete process.env.YCT_TRANSIT_DATA_STORE_PATH;
    } else {
      process.env.YCT_TRANSIT_DATA_STORE_PATH = previousStorePath;
    }
  }
});

test('恢复流程显式调用状态迁移并传入期望状态', async () => {
  const source = await readFile(
    path.join(repositoryRoot, 'apps/web/lib/transit-data-workflow.ts'),
    'utf8',
  );
  const restoreStart = source.indexOf('export async function restoreTransitDataRevision');
  assert.ok(restoreStart >= 0);
  const restoreEnd = source.indexOf('export async function archiveTransitDataRevision', restoreStart);
  assert.ok(restoreEnd > restoreStart);
  const restoreSource = source.slice(restoreStart, restoreEnd);
  assert.match(restoreSource, /transitionTransitDataRevisionStatus\(revision\.status, 'published'\)/);
  assert.match(restoreSource, /expectedStatus: revision\.status/);
});
