import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { MaterialExportAuditRecord } from '@yct/contracts';
import { readRuntimeConfig } from './runtime-config';

interface MaterialExportAuditStoreSnapshot {
  version: 1;
  records: MaterialExportAuditRecord[];
}

const emptySnapshot: MaterialExportAuditStoreSnapshot = { version: 1, records: [] };
/** 预览出图很频繁，只保留最近一段记录，避免 JSON 仓储无限增长。 */
const maximumAuditRecordCount = 1000;

/**
 * 进程内写队列：读文件 → 改数组 → 整文件替换必须串行，
 * 否则并发导出会互相覆盖，出现漏记。
 *
 * 多实例部署时进程内队列无法跨实例互斥，需要换成追加写或数据库仓储。
 */
let mutationQueue: Promise<void> = Promise.resolve();

export async function listMaterialExportAuditRecords(): Promise<MaterialExportAuditRecord[]> {
  return (await readSnapshot()).records.sort((left, right) =>
    right.requestedAt.localeCompare(left.requestedAt),
  );
}

/**
 * 追加一条审计记录。
 *
 * 审计是导出流程的旁路：写入失败只记录告警，不把异常抛给调用方，
 * 避免「图片已经渲染成功，却因为审计落盘失败让用户拿不到结果」。
 */
export async function appendMaterialExportAuditRecord(
  record: MaterialExportAuditRecord,
): Promise<void> {
  const operation = mutationQueue.then(async () => {
    const snapshot = await readSnapshot();
    await writeSnapshot({
      version: 1,
      records: [...snapshot.records, record].slice(-maximumAuditRecordCount),
    });
  });

  mutationQueue = operation.catch(() => undefined);
  try {
    await operation;
  } catch (error) {
    console.warn('物料导出审计写入失败：', error);
  }
}

async function readSnapshot(): Promise<MaterialExportAuditStoreSnapshot> {
  const storePath = resolveStorePath();
  try {
    const source = await readFile(storePath, 'utf8');
    const parsed = JSON.parse(source) as MaterialExportAuditStoreSnapshot;
    return { version: 1, records: Array.isArray(parsed.records) ? parsed.records : [] };
  } catch {
    return emptySnapshot;
  }
}

async function writeSnapshot(snapshot: MaterialExportAuditStoreSnapshot): Promise<void> {
  const storePath = resolveStorePath();
  await mkdir(path.dirname(storePath), { recursive: true });
  // 先写同目录临时文件再 rename：rename 在同一文件系统内是原子的，
  // 进程中途退出时不会留下半截 JSON 让后续读取整体失败。
  const temporaryPath = `${storePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    await rename(temporaryPath, storePath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function resolveStorePath(): string {
  const config = readRuntimeConfig();
  return path.isAbsolute(config.materialExportAuditStorePath)
    ? config.materialExportAuditStorePath
    : path.join(/*turbopackIgnore: true*/ process.cwd(), config.materialExportAuditStorePath);
}
