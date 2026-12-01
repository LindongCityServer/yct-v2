import type {
  MaterialCanvasConfig,
  MaterialTransitNetworkSnapshot,
  MaterialTransitStationProfile,
} from '@yct/contracts';

const DATABASE_NAME = 'yct-material-offline-v1';
const STORE_NAME = 'drafts';
const FALLBACK_STORAGE_KEY = 'yct.materialOfflineDrafts.v1';

export type MaterialOfflineDraftSyncStatus = 'local' | 'syncing' | 'synced' | 'failed' | 'conflict';

export interface MaterialOfflineDraftTransitSelection {
  stationMarkerId?: string;
  importedStationNodeId?: string;
  direction?: 'east' | 'west' | 'north' | 'south';
  lineIds?: string[];
  projectLineKey?: string;
  projectNodeId?: string;
  terminalRole?: 'origin' | 'terminal' | '';
  /**
   * 线路图换乘字段的来源：`true` 表示用户手改过，恢复时原样保留；
   * 缺省 / `false` 表示自动推导，恢复时按「数据源 + 线路 + RMP 快照」重建。
   */
  transferLinesManual?: boolean;
}

export interface MaterialOfflineDraftRecord {
  localDraftId: string;
  studioId: string;
  templateId: string;
  templateVersion: number;
  input: Record<string, string>;
  canvas: MaterialCanvasConfig;
  mode: 'manual' | 'server';
  transitNetworkSource: 'server' | 'rmp';
  /**
   * 自定义线网的来源细分（示例 / 导入 / 官方城市）。
   * 旧草稿没有这个字段：恢复时按快照特征推断（见下方的
   * `inferRestoredTransitProjectOrigin`），仅影响「示例线网 / 自定义项目」文案与模板过滤，不改数据。
   */
  transitProjectOrigin?: 'none' | 'sample' | 'imported' | 'openmap';
  /**
   * 上次数据来源对应的城市（示例线网 = 沈阳；OpenMap 官方城市 = 城市目录 id / 中文名）。
   * 旧草稿没有这个字段；恢复时可由快照推断城市 id，名称再从城市目录补。
   */
  transitSourceCity?: { id: string; name: string };
  importedTransitNetwork?: MaterialTransitNetworkSnapshot;
  /** 自定义线网的车站资料；本机草稿也要能回填出口/结构。 */
  stationProfiles?: MaterialTransitStationProfile[];
  /** 上次套用的车站 / 方向 / 线路，用于「模板库」预填。 */
  transitSelection?: MaterialOfflineDraftTransitSelection;
  createdAt: string;
  updatedAt: string;
  syncStatus: MaterialOfflineDraftSyncStatus;
  serverDraftId?: string;
  errorMessage?: string;
}

export function createMaterialOfflineDraftId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `local_material_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

export async function readLatestMaterialOfflineDraft(
  studioId: string,
): Promise<MaterialOfflineDraftRecord | undefined> {
  if (!isBrowser()) {
    return undefined;
  }

  try {
    const records = await readIndexedRecords();
    return records
      .filter((record) => record.studioId === studioId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
  } catch {
    return readFallbackRecords()
      .filter((record) => record.studioId === studioId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
  }
}

/** 指定模板最近一次的本机草稿：切换模板时用来恢复该模板上次的编辑内容。 */
export async function readMaterialOfflineDraftForTemplate(
  studioId: string,
  templateId: string,
): Promise<MaterialOfflineDraftRecord | undefined> {
  if (!isBrowser()) {
    return undefined;
  }
  const pick = (records: MaterialOfflineDraftRecord[]) =>
    records
      .filter((record) => record.studioId === studioId && record.templateId === templateId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];

  try {
    return pick(await readIndexedRecords());
  } catch {
    return pick(readFallbackRecords());
  }
}

export async function upsertMaterialOfflineDraft(
  record: MaterialOfflineDraftRecord,
): Promise<void> {
  if (!isBrowser()) {
    return;
  }

  try {
    const database = await openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).put(record);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('本机草稿保存失败。'));
        transaction.onabort = () => reject(transaction.error ?? new Error('本机草稿保存失败。'));
      });
    } finally {
      database.close();
    }
  } catch {
    const records = readFallbackRecords();
    writeFallbackRecords([
      ...records.filter((item) => item.localDraftId !== record.localDraftId),
      record,
    ]);
  }
}

async function readIndexedRecords(): Promise<MaterialOfflineDraftRecord[]> {
  const database = await openDatabase();
  return new Promise<MaterialOfflineDraftRecord[]>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const request = transaction.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => {
      database.close();
      resolve(Array.isArray(request.result) ? request.result : []);
    };
    request.onerror = () => {
      database.close();
      reject(request.error ?? new Error('本机草稿读取失败。'));
    };
  });
}

function openDatabase(): Promise<IDBDatabase> {
  if (!isBrowser() || !('indexedDB' in window)) {
    return Promise.reject(new Error('当前浏览器不支持 IndexedDB。'));
  }

  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = window.indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'localDraftId' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('本机草稿数据库打开失败。'));
    request.onblocked = () => reject(new Error('本机草稿数据库被占用。'));
  });
}

function readFallbackRecords(): MaterialOfflineDraftRecord[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(FALLBACK_STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as MaterialOfflineDraftRecord[]) : [];
  } catch {
    return [];
  }
}

function writeFallbackRecords(records: MaterialOfflineDraftRecord[]): void {
  try {
    window.localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // 浏览器存储空间不足时保留当前页面状态，下一次仍可继续尝试保存。
  }
}

function isBrowser(): boolean {
  return typeof window !== 'undefined';
}

/** 示例线网城市（沈阳）：旧草稿推断时用，不在文件里散落字符串。 */
const SHENYANG_CITY = { id: 'shenyang', name: '沈阳' } as const;

function resolveSnapshotLineKeyPrefixes(
  snapshot: Pick<MaterialTransitNetworkSnapshot, 'lineNames'>,
): Set<string> {
  const prefixes = new Set<string>();
  for (const line of snapshot.lineNames ?? []) {
    const prefix = line.lineKey.split(':')[0]?.trim();
    if (prefix) prefixes.add(prefix);
  }
  return prefixes;
}

/**
 * 旧草稿没记录来源细分时，按快照特征推断真实来源。
 *
 * - 线路键全部是 `shenyang:*` → 示例线网（RMP 时代 `shenyang:sy*` / OpenMap 时代 `shenyang:SYM*`）；
 * - OpenMap 快照且线路键是**城市前缀**（如 `beijing:BJ1`）→ 官方城市；
 *   OpenMap 工程导入的线路键带 `openmap:` 前缀，仍算「导入工程」；
 * - 其余（RMP 快照 / 混合前缀）→ 导入工程。
 *
 * 关键教训：不能「拿不到细分就当示例线网」——以前草稿恢复会先回落到示例线网（沈阳），
 * 导致其它城市的数据被误判成沈阳、模板库不出现本地样式还原。
 */
export function inferRestoredTransitProjectOrigin(
  snapshot: Pick<MaterialTransitNetworkSnapshot, 'format' | 'lineNames'>,
): 'sample' | 'imported' | 'openmap' {
  const prefixes = resolveSnapshotLineKeyPrefixes(snapshot);
  if (prefixes.size === 1 && prefixes.has(SHENYANG_CITY.id)) return 'sample';
  if (snapshot.format === 'openmap' && prefixes.size === 1) {
    const [prefix] = [...prefixes];
    if (prefix && prefix !== 'openmap') return 'openmap';
  }
  return 'imported';
}

/** 旧草稿没记录城市时，按快照线路键前缀推断城市；官方城市只知道 id，名称由调用方补。 */
export function inferRestoredTransitSourceCity(
  snapshot: Pick<MaterialTransitNetworkSnapshot, 'lineNames'>,
): { id: string; name: string } | undefined {
  const prefixes = resolveSnapshotLineKeyPrefixes(snapshot);
  if (prefixes.size !== 1) return undefined;
  const [prefix] = [...prefixes];
  if (!prefix) return undefined;
  if (prefix === SHENYANG_CITY.id) return { ...SHENYANG_CITY };
  if (prefix === 'openmap') return undefined;
  return { id: prefix, name: '' };
}
