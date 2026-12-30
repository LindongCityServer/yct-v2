import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readRuntimeConfig } from './runtime-config';

type Store = 'transit' | 'poi';
type Event = () => Promise<void>;
interface Snapshot {
  original: string | null;
  value: unknown;
  dirty: boolean;
}
interface Transaction {
  paths: Record<Store, string>;
  snapshots: Partial<Record<Store, Promise<Snapshot>>>;
  events: Event[];
}

// 多个 Next 路由可能分别打包此模块。同一 Node 进程内必须共用锁和事务上下文。
const runtime = globalThis as typeof globalThis & {
  yctTransitPoiState?: {
    context: AsyncLocalStorage<Transaction>;
    queue: Promise<void>;
    poiRevision: number;
  };
};
const state = (runtime.yctTransitPoiState ??= {
  context: new AsyncLocalStorage<Transaction>(),
  queue: Promise.resolve(),
  poiRevision: 0,
});

export function getCommittedPoiRevision(): number {
  return state.poiRevision;
}

function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = state.queue.then(fn);
  state.queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function storePaths() {
  const config = readRuntimeConfig();
  return {
    transit: path.resolve(/*turbopackIgnore: true*/ process.cwd(), config.transitDataStorePath),
    poi: path.resolve(/*turbopackIgnore: true*/ process.cwd(), config.poiSubmissionStorePath),
  };
}

async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function replaceFile(file: string, text: string) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, text, { flag: 'wx', flush: true });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

// 双文件提交时先写撤销日志，最后删除日志。进程中断后在首次访问任一仓储前恢复。
// 不信任日志中的路径，仅允许写回本次运行配置指定的两个文件。
async function recover(paths: Transaction['paths'], ownRollback = false) {
  const journal = `${paths.transit}.poi-rollback`;
  const source = await readOptional(journal);
  if (source === null) return;
  const backup = JSON.parse(source);
  // 不可把另一个仍在写入的服务进程误判为中断，尤其是开发环境热重载时。
  if (
    !ownRollback &&
    backup.writerPid !== process.pid &&
    Number.isSafeInteger(backup.writerPid) &&
    backup.writerPid > 0
  ) {
    try {
      process.kill(backup.writerPid, 0);
      throw new Error('另一服务进程正在保存线路与地点，请稍后重试。');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }
  if (
    backup.poiPath !== paths.poi ||
    backup.transitPath !== paths.transit ||
    ![backup.poi, backup.transit].every((value) => value === null || typeof value === 'string')
  ) {
    throw new Error('线路与 POI 恢复日志无效或仓储路径已变化，请检查配置。');
  }
  for (const store of ['poi', 'transit'] as const) {
    if ((await readOptional(paths[store])) === backup[store]) continue;
    if (backup[store] === null) await rm(paths[store], { force: true });
    else await replaceFile(paths[store], backup[store]);
  }
  await rm(journal);
}

async function commit({ paths, snapshots }: Transaction) {
  const poi = await snapshots.poi;
  const transit = await snapshots.transit;
  if (!poi?.dirty && !transit?.dirty) return;
  if (paths.transit === paths.poi) throw new Error('交通与 POI 仓储不能共用同一文件。');
  const journal = `${paths.transit}.poi-rollback`;
  const joint = poi?.dirty && transit?.dirty;
  if (joint) {
    await replaceFile(
      journal,
      JSON.stringify({
        writerPid: process.pid,
        poiPath: paths.poi,
        transitPath: paths.transit,
        poi: poi.original,
        transit: transit.original,
      }),
    );
  }
  try {
    if (poi?.dirty) await replaceFile(paths.poi, `${JSON.stringify(poi.value, null, 2)}\n`);
    if (transit?.dirty)
      await replaceFile(paths.transit, `${JSON.stringify(transit.value, null, 2)}\n`);
    if (joint) await rm(journal);
    if (poi?.dirty) state.poiRevision += 1;
  } catch (error) {
    if (joint) await recover(paths, true);
    throw error;
  }
}

export async function runTransitPoiTransaction<T extends { ok: boolean }>(
  fn: () => Promise<T>,
): Promise<T> {
  if (state.context.getStore()) return fn();
  const tx: Transaction = { paths: storePaths(), snapshots: {}, events: [] };
  const result = await exclusive(async () => {
    await recover(tx.paths);
    const value = await state.context.run(tx, fn);
    if (value.ok) await commit(tx);
    return value;
  });
  // 事件监听器可能再次读取或修改仓储，必须在提交且释放锁后运行。
  if (result.ok) {
    for (const event of tx.events) {
      try {
        await event();
      } catch (error) {
        console.error('[transit-poi] 数据已提交，发送变更事件失败。', error);
      }
    }
  }
  return result;
}

export async function deferTransitPoiEvent(fn: Event): Promise<void> {
  const tx = state.context.getStore();
  if (tx) tx.events.push(fn);
  else await fn();
}

/** 每个仓储在同一事务内只读一次；修改在同步回调中完成，避免并发追加互相覆盖。 */
export function createTransitPoiStore<S>(store: Store, parse: (source: string | null) => S) {
  function load(tx: Transaction): Promise<Snapshot> {
    return (tx.snapshots[store] ??= readOptional(tx.paths[store]).then((original) => ({
      original,
      value: parse(original),
      dirty: false,
    })));
  }
  return {
    async read(): Promise<S> {
      const tx = state.context.getStore();
      if (tx) return (await load(tx)).value as S;
      return exclusive(async () => {
        const paths = storePaths();
        await recover(paths);
        return parse(await readOptional(paths[store]));
      });
    },
    async update<R>(fn: (snapshot: S) => { next?: S; result: R }): Promise<R> {
      const outcome = await runTransitPoiTransaction(async () => {
        const snapshot = await load(state.context.getStore()!);
        const { next, result } = fn(snapshot.value as S);
        if (next !== undefined) {
          snapshot.value = next;
          snapshot.dirty = true;
        }
        return { ok: true, result };
      });
      return outcome.result;
    },
  };
}
