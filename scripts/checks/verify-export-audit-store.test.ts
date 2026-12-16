/**
 * #79 导出审计原子写、串行队列与限流覆盖回归校验。
 *
 * 运行：pnpm export:audit:check
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { MaterialExportAuditRecord } from '@yct/contracts';
import {
  appendMaterialExportAuditRecord,
  listMaterialExportAuditRecords,
} from '../../apps/web/lib/material-export-audit-store';

test('并发追加不会互相覆盖，最终记录数与写入次数一致', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-export-audit-'));
  process.env.YCT_MATERIAL_EXPORT_AUDIT_STORE_PATH = path.join(directory, 'audit.json');
  try {
    const total = 20;
    await Promise.all(
      Array.from({ length: total }, (_, index) =>
        appendMaterialExportAuditRecord(buildRecord(`record-${index}`)),
      ),
    );

    const records = await listMaterialExportAuditRecords();
    assert.equal(records.length, total);
    assert.equal(new Set(records.map((record) => record.id)).size, total);
    // 追加写完成后不应残留临时文件。
    const files = await readdir(directory);
    assert.deepEqual(files, ['audit.json']);
  } finally {
    delete process.env.YCT_MATERIAL_EXPORT_AUDIT_STORE_PATH;
    await rm(directory, { recursive: true, force: true });
  }
});

test('审计记录保留 requestId 与耗时字段', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-export-audit-fields-'));
  process.env.YCT_MATERIAL_EXPORT_AUDIT_STORE_PATH = path.join(directory, 'audit.json');
  try {
    await appendMaterialExportAuditRecord(
      buildRecord('record-fields', { requestId: 'req-123', durationMs: 456 }),
    );
    const [record] = await listMaterialExportAuditRecords();
    assert.equal(record?.requestId, 'req-123');
    assert.equal(record?.durationMs, 456);
  } finally {
    delete process.env.YCT_MATERIAL_EXPORT_AUDIT_STORE_PATH;
    await rm(directory, { recursive: true, force: true });
  }
});

test('审计落盘失败只告警，不阻断导出结果', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yct-export-audit-fail-'));
  // 让父路径是一个普通文件，mkdir / rename 必然失败。
  const blockingFile = path.join(directory, 'blocked');
  await writeFile(blockingFile, 'not-a-directory', 'utf8');
  process.env.YCT_MATERIAL_EXPORT_AUDIT_STORE_PATH = path.join(blockingFile, 'audit.json');
  try {
    await assert.doesNotReject(appendMaterialExportAuditRecord(buildRecord('record-fail')));
  } finally {
    delete process.env.YCT_MATERIAL_EXPORT_AUDIT_STORE_PATH;
    await rm(directory, { recursive: true, force: true });
  }
});

test('导出路由对所有模式限流，按账号/IP + 模式分桶', async () => {
  const route = await readFile('apps/web/app/api/materials/exports/route.ts', 'utf8');
  assert.ok(route.includes('}:${parsed.data.mode}'));
  assert.equal(route.includes("standardTier && parsed.data.mode === 'manual'"), false);
  assert.ok(route.includes('X-Yct-Request-Id'));
  assert.ok(route.includes('requestId,'));
});

function buildRecord(
  id: string,
  overrides: Partial<MaterialExportAuditRecord> = {},
): MaterialExportAuditRecord {
  return {
    id,
    kind: 'export',
    actorId: 'user-1',
    templateId: 'template-1',
    templateVersion: 1,
    sourceKind: 'manual',
    inputHash: 'hash',
    canvas: { preset: 'custom', widthPx: 800, heightPx: 600, metersPerPixel: 100 },
    outputWidthPx: 800,
    outputHeightPx: 600,
    outputSha256: 'sha',
    requestedAt: '2026-12-16T04:00:00.000Z',
    ...overrides,
  } as MaterialExportAuditRecord;
}
