import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  canRestoreTransitDataRevision,
  transitionPoiSubmissionStatus,
  transitionTransitDataRevisionStatus,
  transitionTravelScheduleRevisionStatus,
} from '../../packages/domain/src/index.ts';
import {
  publishTransitDataRevisionAtomically,
  updateTransitDataRevision,
} from '../../apps/web/lib/transit-data-store.ts';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('状态机允许 superseded 恢复到 published，archived 仍是终态', () => {
  assert.deepEqual(transitionTransitDataRevisionStatus('superseded', 'published'), { ok: true });
  assert.deepEqual(transitionTransitDataRevisionStatus('published', 'superseded'), { ok: true });

  const archivedToPublished = transitionTransitDataRevisionStatus('archived', 'published');
  assert.equal(archivedToPublished.ok, false);
  for (const next of [
    'imported',
    'pending_review',
    'approved',
    'rejected',
    'superseded',
  ] as const) {
    assert.equal(transitionTransitDataRevisionStatus('archived', next).ok, false);
  }
});

test('非法交通版本状态返回受控失败，不抛 TypeError', () => {
  const result = transitionTransitDataRevisionStatus('unknown' as never, 'archived');
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.reason, /状态不合法/);

  const sameInvalid = transitionTransitDataRevisionStatus('unknown' as never, 'unknown' as never);
  assert.equal(sameInvalid.ok, false);
});

test('POI 与班次状态机对非法状态同样返回受控失败', () => {
  const poi = transitionPoiSubmissionStatus('bogus' as never, 'archived');
  assert.equal(poi.ok, false);
  assert.match(poi.ok ? '' : poi.reason, /状态不合法/);

  const schedule = transitionTravelScheduleRevisionStatus('' as never, 'archived');
  assert.equal(schedule.ok, false);
  assert.match(schedule.ok ? '' : schedule.reason, /状态不合法/);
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
          lines: [],
          stations: [],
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

test('普通状态更新在期望状态不一致时拒绝写入', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-transit-update-'));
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
          lines: [],
          stations: [],
        },
      ],
    })}\n`,
    'utf8',
  );

  const previousStorePath = process.env.YCT_TRANSIT_DATA_STORE_PATH;
  process.env.YCT_TRANSIT_DATA_STORE_PATH = storePath;
  try {
    const rejected = await updateTransitDataRevision(
      'revision-archived',
      (current) => ({ ...current, status: 'archived' }),
      { expectedStatus: 'imported' },
    );
    assert.equal(rejected, undefined);
  } finally {
    if (previousStorePath === undefined) {
      delete process.env.YCT_TRANSIT_DATA_STORE_PATH;
    } else {
      process.env.YCT_TRANSIT_DATA_STORE_PATH = previousStorePath;
    }
  }
});

test('调用归档工作流归档已归档版本会被拒绝，不再接受 archived→archived', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-transit-archive-'));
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
          lines: [],
          stations: [],
        },
      ],
    })}\n`,
    'utf8',
  );

  const previousStorePath = process.env.YCT_TRANSIT_DATA_STORE_PATH;
  process.env.YCT_TRANSIT_DATA_STORE_PATH = storePath;
  try {
    const { archiveTransitDataRevision } =
      await import('../../apps/web/lib/transit-data-workflow.ts');
    const result = await archiveTransitDataRevision({
      revisionId: 'revision-archived',
      actorId: 'test-admin',
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 409);
    assert.match(result.message ?? '', /已归档/);
  } finally {
    if (previousStorePath === undefined) {
      delete process.env.YCT_TRANSIT_DATA_STORE_PATH;
    } else {
      process.env.YCT_TRANSIT_DATA_STORE_PATH = previousStorePath;
    }
  }
});

test('状态机对相同状态直接放行，归档入口必须显式拒绝 archived→archived', async () => {
  // 这是状态机的既有语义：current === next 直接 ok，因此归档动作不能只依赖状态机。
  assert.deepEqual(transitionTransitDataRevisionStatus('archived', 'archived'), { ok: true });

  const source = await readFile(
    path.join(repositoryRoot, 'apps/web/lib/transit-data-workflow.ts'),
    'utf8',
  );
  const archiveStart = source.indexOf('export async function archiveTransitDataRevision');
  assert.ok(archiveStart >= 0);
  const archiveEnd = source.indexOf(
    'export async function updateTransitStationCoordinate',
    archiveStart,
  );
  assert.ok(archiveEnd > archiveStart);
  const archiveSource = source.slice(archiveStart, archiveEnd);
  assert.match(archiveSource, /revision\.status === 'archived'/);
  assert.match(archiveSource, /expectedStatus: revision\.status/);
});

test('存储损坏时拒绝写入，不把现有数据覆盖为空', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-transit-corrupt-'));
  const storePath = path.join(directory, 'transit-store.json');
  await writeFile(storePath, '{broken', 'utf8');

  const previousStorePath = process.env.YCT_TRANSIT_DATA_STORE_PATH;
  process.env.YCT_TRANSIT_DATA_STORE_PATH = storePath;
  try {
    await assert.rejects(
      updateTransitDataRevision('any', (current) => current),
      /不是合法 JSON/,
    );
    assert.equal(await readFile(storePath, 'utf8'), '{broken');
  } finally {
    if (previousStorePath === undefined) {
      delete process.env.YCT_TRANSIT_DATA_STORE_PATH;
    } else {
      process.env.YCT_TRANSIT_DATA_STORE_PATH = previousStorePath;
    }
  }
});

test('并发归档与取代只有一次写入生效，归档不会被静默覆盖', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-transit-concurrent-'));
  const storePath = path.join(directory, 'transit-store.json');
  const previousStorePath = process.env.YCT_TRANSIT_DATA_STORE_PATH;
  process.env.YCT_TRANSIT_DATA_STORE_PATH = storePath;

  try {
    for (let round = 0; round < 10; round += 1) {
      await writeFile(
        storePath,
        `${JSON.stringify({
          version: 1,
          revisions: [
            {
              revisionId: 'revision-published',
              datasetId: 'dataset-1',
              status: 'published',
              title: '初始标题',
              importedAt: '2026-12-15T00:00:00.000Z',
              lines: [],
              stations: [],
            },
          ],
        })}\n`,
        'utf8',
      );

      const [archived, superseded] = await Promise.all([
        updateTransitDataRevision(
          'revision-published',
          (current) => ({ ...current, status: 'archived' }),
          { expectedStatus: 'published' },
        ),
        updateTransitDataRevision(
          'revision-published',
          (current) => ({ ...current, status: 'superseded' }),
          { expectedStatus: 'published' },
        ),
      ]);

      assert.equal(
        [archived, superseded].filter(Boolean).length,
        1,
        '并发的两个状态迁移必须只有一个成功，另一个返回空结果',
      );
      const stored = JSON.parse(await readFile(storePath, 'utf8')) as {
        revisions: Array<{ status: string }>;
      };
      assert.equal(
        stored.revisions[0]?.status,
        archived ? 'archived' : 'superseded',
        '最终状态必须与唯一成功的调用一致',
      );
    }
  } finally {
    if (previousStorePath === undefined) {
      delete process.env.YCT_TRANSIT_DATA_STORE_PATH;
    } else {
      process.env.YCT_TRANSIT_DATA_STORE_PATH = previousStorePath;
    }
  }
});

test('跨进程并发归档与取代同样只有一个成功（文件锁）', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-transit-cross-process-'));
  const storePath = path.join(directory, 'transit-store.json');
  const workerPath = path.join(directory, 'worker.mts');
  await writeFile(
    storePath,
    `${JSON.stringify({
      version: 1,
      revisions: [
        {
          revisionId: 'revision-published',
          datasetId: 'dataset-1',
          status: 'published',
          title: '初始标题',
          importedAt: '2026-12-15T00:00:00.000Z',
          lines: [],
          stations: [],
        },
      ],
    })}\n`,
    'utf8',
  );
  await writeFile(
    workerPath,
    `import { updateTransitDataRevision } from ${JSON.stringify(
      path.join(repositoryRoot, 'apps/web/lib/transit-data-store.ts'),
    )};
const [storePath, role] = process.argv.slice(2);
process.env.YCT_TRANSIT_DATA_STORE_PATH = storePath;
const result =
  role === 'archive'
    ? await updateTransitDataRevision('revision-published', (current) => ({ ...current, status: 'archived' }), { expectedStatus: 'published' })
    : await updateTransitDataRevision('revision-published', (current) => ({ ...current, status: 'superseded' }), { expectedStatus: 'published' });
console.log(JSON.stringify({ ok: Boolean(result) }));
`,
    'utf8',
  );

  const runWorker = (role: string) =>
    new Promise<boolean>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', workerPath, storePath, role], {
        cwd: repositoryRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      let errorOutput = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (errorOutput += chunk));
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code !== 0) {
          reject(new Error(`worker ${role} 退出码 ${code}: ${errorOutput}`));
          return;
        }
        resolve(output.includes('"ok":true'));
      });
    });

  const results = await Promise.all([runWorker('archive'), runWorker('supersede')]);
  assert.equal(results.filter(Boolean).length, 1, '跨进程并发只能有一个调用成功');
  const stored = JSON.parse(await readFile(storePath, 'utf8')) as {
    revisions: Array<{ status: string }>;
  };
  assert.equal(
    stored.revisions[0]?.status,
    results[0] ? 'archived' : 'superseded',
    '最终状态必须与唯一成功的进程一致',
  );
});

test('恢复流程显式调用状态迁移并传入期望状态', async () => {
  const source = await readFile(
    path.join(repositoryRoot, 'apps/web/lib/transit-data-workflow.ts'),
    'utf8',
  );
  const restoreStart = source.indexOf('export async function restoreTransitDataRevision');
  assert.ok(restoreStart >= 0);
  const restoreEnd = source.indexOf(
    'export async function archiveTransitDataRevision',
    restoreStart,
  );
  assert.ok(restoreEnd > restoreStart);
  const restoreSource = source.slice(restoreStart, restoreEnd);
  assert.match(
    restoreSource,
    /transitionTransitDataRevisionStatus\(revision\.status, 'published'\)/,
  );
  assert.match(restoreSource, /expectedStatus: revision\.status/);
});
