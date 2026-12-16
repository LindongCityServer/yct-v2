import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { contentRevisionStatusSchema } from '../../packages/schemas/src/content';
import {
  canPublishContentRevision,
  quoteTransitRouteFare,
  transitionContentRevisionStatus,
} from '../../packages/domain/src';

const storeDir = await mkdtemp(path.join(tmpdir(), 'yct-content-store-'));
const storePath = path.join(storeDir, 'content-store.json');
process.env.YCT_CONTENT_STORE_PATH = storePath;

const {
  createContentRecord,
  listContentRecords,
  listPublishedContentRecords,
  updateContentRecord,
} = await import('../../apps/web/lib/content-store');

let passed = 0;
function check(name: string, run: () => void | Promise<void>): Promise<void> {
  return (async () => {
    await run();
    passed += 1;
    console.log(`✅ ${name}`);
  })();
}

async function writeStoreJson(value: unknown): Promise<void> {
  await writeFile(storePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function readStoreJson(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(storePath, 'utf8')) as Record<string, unknown>;
}

function buildStoredRecord(input: {
  contentId: string;
  status: 'published' | 'scheduled';
  scheduledAt?: string;
  publishedAt?: string;
}): Record<string, unknown> {
  const timestamp = '2026-01-01T00:00:00.000Z';
  return {
    contentId: input.contentId,
    revision: {
      id: `revision_${input.contentId}`,
      contentId: input.contentId,
      title: input.contentId,
      categoryId: '运营信息',
      markdown: '正文',
      status: input.status,
      assetIds: [],
      scheduledAt: input.scheduledAt,
      publishedAt: input.publishedAt,
    },
    metadata: { showInBanner: false },
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function buildCreateInput(contentId: string) {
  return {
    contentId,
    title: contentId,
    categoryId: '运营信息',
    markdown: '正文',
    assetIds: [],
    metadata: { showInBanner: false },
    actorId: 'contract-check',
  };
}

const repoRoot = path.resolve(import.meta.dirname, '../..');
const contentStoreModuleUrl = pathToFileURL(
  path.resolve(repoRoot, 'apps/web/lib/content-store.ts'),
).href;

/** 用独立 Node 进程写入，验证 .lock 文件能跨进程互斥。 */
function runConcurrentWriter(prefix: string): Promise<void> {
  const code = `
    const { createContentRecord } = await import(${JSON.stringify(contentStoreModuleUrl)});
    const prefix = process.env.YCT_WRITER_PREFIX;
    if (!prefix) throw new Error('缺少 YCT_WRITER_PREFIX');
    for (let index = 0; index < 20; index += 1) {
      await createContentRecord({
        contentId: prefix + '_' + index,
        title: prefix,
        categoryId: '运营信息',
        markdown: '正文',
        assetIds: [],
        metadata: { showInBanner: false },
        actorId: 'cross-process-check',
      });
    }
  `;

  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', code],
      {
        cwd: repoRoot,
        env: { ...process.env, YCT_WRITER_PREFIX: prefix },
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('exit', (exitCode) => {
      if (exitCode === 0) {
        resolve();
        return;
      }
      reject(new Error(`写入进程 ${prefix} 退出 ${exitCode}：${stderr}`));
    });
  });
}

try {
  await check('内容状态 schema 包含 scheduled 且拒绝未知状态', () => {
    assert.equal(contentRevisionStatusSchema.parse('scheduled'), 'scheduled');
    assert.throws(() => contentRevisionStatusSchema.parse('pending_schedule'));
  });

  await check('内容状态机支持 approved → scheduled，到期不依赖状态迁移', () => {
    assert.equal(transitionContentRevisionStatus('approved', 'scheduled').status, 'scheduled');
    assert.equal(transitionContentRevisionStatus('scheduled', 'published').ok, false);
    assert.equal(transitionContentRevisionStatus('scheduled', 'draft').ok, true);
    assert.equal(transitionContentRevisionStatus('scheduled', 'archived').ok, true);
    assert.equal(transitionContentRevisionStatus('scheduled', 'pending_review').ok, false);
  });

  await check('定时发布按 scheduledAt 返回 scheduled 或 published', () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const base = {
      revisionStatus: 'approved' as const,
      assetStatuses: [],
      publishMode: 'scheduled' as const,
    };

    assert.equal(canPublishContentRevision({ ...base, scheduledAt: future }).status, 'scheduled');
    assert.equal(canPublishContentRevision({ ...base, scheduledAt: past }).status, 'published');
    assert.equal(canPublishContentRevision(base).ok, false);
    assert.equal(
      canPublishContentRevision({ ...base, publishMode: 'immediate' }).status,
      'published',
    );
  });

  await check('轮渡优先使用配置票价，缺失时回落到默认票价', () => {
    const configured = quoteTransitRouteFare([
      {
        mode: 'ferry',
        lineId: 'ferry_1',
        lineName: '轮渡一号线',
        distanceBlocks: 0,
        configuredFareText: '5元',
      },
    ]);
    assert.equal(configured.totalAmount, 5);
    assert.equal(configured.status, 'exact');
    assert.equal(configured.breakdown[0]?.rule, 'ferry_configured');

    const fallback = quoteTransitRouteFare(
      [{ mode: 'ferry', lineId: 'ferry_2', lineName: '轮渡二号线', distanceBlocks: 0 }],
      {
        busDefaultFareCents: 200,
        ferryDefaultFareCents: 350,
        railDistanceBands: [{ maximumDistanceMeters: 6_000, fareCents: 200 }],
      },
    );
    assert.equal(fallback.totalAmount, 3.5);
    assert.equal(fallback.breakdown[0]?.rule, 'ferry_flat');
  });

  await check('单段轨道线路优先使用配置票价，未配置时按里程计价', () => {
    const configured = quoteTransitRouteFare([
      {
        mode: 'metro',
        lineId: 'metro_1',
        lineName: '地铁一号线',
        distanceBlocks: 5_000,
        configuredFareText: '3元',
      },
    ]);
    assert.equal(configured.totalAmount, 3);
    assert.equal(configured.status, 'exact');
    assert.equal(configured.breakdown[0]?.rule, 'rail_configured');

    const byDistance = quoteTransitRouteFare([
      { mode: 'metro', lineId: 'metro_2', lineName: '地铁二号线', distanceBlocks: 5_000 },
    ]);
    assert.equal(byDistance.totalAmount, 2);
    assert.equal(byDistance.status, 'estimated');
    assert.equal(byDistance.breakdown[0]?.rule, 'rail_distance');
  });

  await check('跨线连续轨道保持按合计里程计价', () => {
    const quote = quoteTransitRouteFare([
      {
        mode: 'metro',
        lineId: 'metro_1',
        lineName: '地铁一号线',
        distanceBlocks: 3_000,
        configuredFareText: '3元',
      },
      {
        mode: 'tram',
        lineId: 'tram_1',
        lineName: '有轨一号线',
        distanceBlocks: 4_000,
        configuredFareText: '2元',
      },
    ]);
    assert.equal(quote.breakdown.length, 1);
    assert.equal(quote.breakdown[0]?.rule, 'rail_distance');
    assert.equal(quote.totalAmount, 3);
  });

  await check('公交与铁路配置票价行为保持不变', () => {
    const bus = quoteTransitRouteFare([
      { mode: 'bus', lineId: 'bus_1', lineName: '公交一号线', distanceBlocks: 1_000 },
    ]);
    assert.equal(bus.totalAmount, 2);
    assert.equal(bus.breakdown[0]?.rule, 'bus_default_flat');

    const railway = quoteTransitRouteFare([
      {
        mode: 'railway',
        lineId: 'railway_1',
        lineName: '市域铁路',
        distanceBlocks: 20_000,
        configuredFareText: '12.5元',
      },
    ]);
    assert.equal(railway.totalAmount, 12.5);
    assert.equal(railway.breakdown[0]?.rule, 'configured');
  });

  await check('内容存储读取实际 version 并在写入时递增 revision', async () => {
    await writeStoreJson({ version: 1, records: [] });
    await createContentRecord(buildCreateInput('content_v1'));
    const first = await readStoreJson();
    assert.equal(first.version, 1);
    assert.equal(first.revision, 1);

    await updateContentRecord('content_v1', (record) => ({
      ...record,
      revision: { ...record.revision, title: '更新标题' },
    }));
    const second = await readStoreJson();
    assert.equal(second.version, 1);
    assert.equal(second.revision, 2);
  });

  await check('无 version 的历史快照迁移后仍可读写', async () => {
    await writeStoreJson({ records: [] });
    assert.deepEqual(await listContentRecords(), []);

    await createContentRecord(buildCreateInput('content_legacy'));
    const stored = await readStoreJson();
    assert.equal(stored.version, 1);
    assert.equal(stored.revision, 1);
  });

  await check('未知或过新的存储版本直接报错', async () => {
    await writeStoreJson({ version: 2, records: [] });
    await assert.rejects(() => listContentRecords(), /高于当前支持版本/);

    await writeStoreJson({ version: '1', records: [] });
    await assert.rejects(() => listContentRecords(), /version 非法/);
  });

  await check('并发的读改写不会互相覆盖', async () => {
    await writeStoreJson({ version: 1, records: [] });
    await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        createContentRecord(buildCreateInput(`content_concurrent_${index}`)),
      ),
    );
    const records = await listContentRecords();
    assert.equal(records.length, 5);
    const stored = await readStoreJson();
    assert.equal(stored.revision, 5);
  });

  await check('定时内容到期后才进入公开列表', async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await writeStoreJson({
      version: 1,
      revision: 0,
      records: [
        buildStoredRecord({
          contentId: 'content_scheduled_future',
          status: 'scheduled',
          scheduledAt: future,
          publishedAt: future,
        }),
        buildStoredRecord({
          contentId: 'content_scheduled_due',
          status: 'scheduled',
          scheduledAt: past,
          publishedAt: past,
        }),
        buildStoredRecord({
          contentId: 'content_published',
          status: 'published',
          publishedAt: past,
        }),
      ],
    });

    const publishedIds = (await listPublishedContentRecords()).map((record) => record.contentId);
    assert.deepEqual(publishedIds.sort(), ['content_published', 'content_scheduled_due']);
  });

  await check('定时内容缺少或非法 scheduledAt 时保持不可见', async () => {
    const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await writeStoreJson({
      version: 1,
      revision: 0,
      records: [
        buildStoredRecord({
          contentId: 'scheduled_missing',
          status: 'scheduled',
          publishedAt: past,
        }),
        buildStoredRecord({
          contentId: 'scheduled_invalid',
          status: 'scheduled',
          scheduledAt: 'not-a-date',
          publishedAt: past,
        }),
      ],
    });

    assert.deepEqual(await listPublishedContentRecords(), []);
  });

  await check('跨进程并发写入不会丢失', async () => {
    await writeStoreJson({ version: 1, revision: 0, records: [] });
    await Promise.all([runConcurrentWriter('proc_a'), runConcurrentWriter('proc_b')]);

    const records = await listContentRecords();
    assert.equal(records.length, 40);
    const stored = await readStoreJson();
    assert.equal(stored.revision, 40);
  });

  console.log(`\n通过 ${passed} 项契约与领域一致性检查。`);
} finally {
  await rm(storeDir, { recursive: true, force: true });
}
