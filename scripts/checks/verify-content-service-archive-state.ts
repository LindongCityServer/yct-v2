import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  transitionContentAssetStatus,
  transitionContentRevisionStatus,
} from '../../packages/domain/src/index.ts';

async function withEnv(
  values: Record<string, string | undefined>,
  run: () => Promise<void>,
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

async function writeContentStore(status: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-content-archive-'));
  const storePath = path.join(directory, 'content-store.json');
  await writeFile(
    storePath,
    `${JSON.stringify({
      version: 1,
      records: [
        {
          contentId: 'content-1',
          revision: { id: 'revision-1', status },
          metadata: { showInBanner: false },
          createdAt: '2026-12-15T00:00:00.000Z',
          updatedAt: '2026-12-15T00:00:00.000Z',
        },
      ],
    })}\n`,
    'utf8',
  );
  return storePath;
}

async function writeServiceEntryStore(status: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-service-archive-'));
  const storePath = path.join(directory, 'service-entry-store.json');
  await writeFile(
    storePath,
    `${JSON.stringify({
      version: 1,
      entries: [{ id: 'service-1', status, categoryId: 'travel', title: '测试入口' }],
    })}\n`,
    'utf8',
  );
  return storePath;
}

test('内容归档拒绝已归档内容并返回 409', async () => {
  const storePath = await writeContentStore('archived');
  await withEnv({ YCT_CONTENT_STORE_PATH: storePath }, async () => {
    const { archiveContentRevision } = await import('../../apps/web/lib/content-workflow.ts');
    const result = await archiveContentRevision({ contentId: 'content-1', actorId: 'test-admin' });
    assert.equal(result.ok, false);
    assert.equal(result.status, 409);
    assert.match(result.message ?? '', /已归档/);
  });
});

test('内容归档遇到非法状态返回 409，而不是 TypeError/500', async () => {
  const storePath = await writeContentStore('bogus_status');
  await withEnv({ YCT_CONTENT_STORE_PATH: storePath }, async () => {
    const { archiveContentRevision } = await import('../../apps/web/lib/content-workflow.ts');
    const result = await archiveContentRevision({ contentId: 'content-1', actorId: 'test-admin' });
    assert.equal(result.ok, false);
    assert.equal(result.status, 409);
    assert.match(result.message ?? '', /状态数据不合法/);
  });
});

test('服务条目归档拒绝已归档条目并返回 409', async () => {
  const storePath = await writeServiceEntryStore('archived');
  await withEnv({ YCT_SERVICE_ENTRY_STORE_PATH: storePath }, async () => {
    const { archiveServiceEntry } = await import('../../apps/web/lib/service-entry-workflow.ts');
    const result = await archiveServiceEntry({
      serviceEntryId: 'service-1',
      actorId: 'test-admin',
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 409);
    assert.match(result.message ?? '', /已归档/);
  });
});

test('服务条目归档遇到非法状态返回 409，而不是 TypeError/500', async () => {
  const storePath = await writeServiceEntryStore('bogus_status');
  await withEnv({ YCT_SERVICE_ENTRY_STORE_PATH: storePath }, async () => {
    const { archiveServiceEntry } = await import('../../apps/web/lib/service-entry-workflow.ts');
    const result = await archiveServiceEntry({
      serviceEntryId: 'service-1',
      actorId: 'test-admin',
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 409);
    assert.match(result.message ?? '', /状态数据不合法/);
  });
});

test('内容状态机读取非法状态时返回受控失败，不再索引 undefined', () => {
  const revision = transitionContentRevisionStatus('bogus_status' as never, 'archived');
  assert.equal(revision.ok, false);
  assert.match(revision.reason ?? '', /状态数据不合法/);

  const asset = transitionContentAssetStatus('bogus_status' as never, 'archived');
  assert.equal(asset.ok, false);
  assert.match(asset.reason ?? '', /状态数据不合法/);
});
