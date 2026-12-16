import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AdministrativeArea } from '@yct/contracts';
import { readRuntimeConfig } from './runtime-config';

interface AdministrativeAreaStoreSnapshot {
  version: 1;
  areas: AdministrativeArea[];
}

const emptySnapshot: AdministrativeAreaStoreSnapshot = { version: 1, areas: [] };

export interface AdministrativeAreaStoreHealth {
  status: 'ready' | 'empty' | 'missing' | 'invalid';
  areaCount: number;
  publishedCount: number;
  message: string;
}

export async function listAdministrativeAreas(): Promise<AdministrativeArea[]> {
  return [...(await readSnapshot()).areas].sort(compareAreas);
}

/**
 * 行政区划数据源健康信息：区分「文件不存在」「JSON 损坏」「有数据但未发布」，
 * 避免公开接口静默返回空数组时无法判断是没数据还是配置/数据损坏。
 *
 * 健康检查本身不能抛异常，否则 /api/health 会 500；也不返回文件绝对路径，避免泄露部署目录。
 */
export async function readAdministrativeAreaStoreHealth(): Promise<AdministrativeAreaStoreHealth> {
  try {
    return await readHealth();
  } catch {
    return {
      status: 'invalid',
      areaCount: 0,
      publishedCount: 0,
      message: '行政区划健康检查失败。',
    };
  }
}

async function readHealth(): Promise<AdministrativeAreaStoreHealth> {
  let source: string;
  try {
    source = await readFile(resolveStorePath(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        status: 'missing',
        areaCount: 0,
        publishedCount: 0,
        message: '行政区划数据文件不存在。',
      };
    }
    return {
      status: 'invalid',
      areaCount: 0,
      publishedCount: 0,
      message: '行政区划数据文件读取失败。',
    };
  }

  let areas: unknown[];
  try {
    const parsed = JSON.parse(source) as unknown;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { areas?: unknown }).areas)) {
      return invalidHealth('行政区划数据文件结构不正确。');
    }
    areas = (parsed as { areas: unknown[] }).areas;
  } catch {
    return invalidHealth('行政区划数据文件不是合法 JSON。');
  }

  if (!areas.every(isAdministrativeAreaRecord)) {
    return invalidHealth('行政区划数据文件存在格式不正确的条目。');
  }

  const publishedCount = areas.filter((area) => area.status === 'published').length;
  return {
    status: publishedCount > 0 ? 'ready' : 'empty',
    areaCount: areas.length,
    publishedCount,
    message:
      publishedCount > 0
        ? `已发布 ${publishedCount} 个行政区划。`
        : areas.length > 0
          ? `有 ${areas.length} 个行政区划草稿，但没有已发布数据。`
          : '行政区划数据为空。',
  };
}

function invalidHealth(message: string): AdministrativeAreaStoreHealth {
  return { status: 'invalid', areaCount: 0, publishedCount: 0, message };
}

function isAdministrativeAreaRecord(value: unknown): value is AdministrativeArea {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const area = value as Partial<AdministrativeArea>;
  if (
    typeof area.id !== 'string' ||
    area.id.trim().length === 0 ||
    typeof area.code !== 'string' ||
    area.code.trim().length === 0 ||
    typeof area.name !== 'string' ||
    area.name.trim().length === 0 ||
    !['country', 'province', 'prefecture', 'county', 'township', 'custom'].includes(
      String(area.level),
    ) ||
    (area.status !== 'draft' && area.status !== 'published' && area.status !== 'archived')
  ) {
    return false;
  }

  // 只有状态没有边界/名称的占位记录不能算“已发布可用”，否则健康检查会误报 ready。
  return isBoundary(area.boundary);
}

function isBoundary(value: AdministrativeArea['boundary'] | undefined): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  switch (value.type) {
    case 'Rectangle':
      return isBounds(value.bounds);
    case 'MultiRectangle':
      return Array.isArray(value.rectangles) && value.rectangles.length > 0;
    case 'Polygon':
      return Array.isArray(value.coordinates) && value.coordinates.length > 0;
    case 'MultiPolygon':
      return Array.isArray(value.coordinates) && value.coordinates.length > 0;
    default:
      return false;
  }
}

function isBounds(value: { minX?: unknown; minZ?: unknown; maxX?: unknown; maxZ?: unknown } | undefined) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    [value.minX, value.minZ, value.maxX, value.maxZ].every(
      (item) => typeof item === 'number' && Number.isFinite(item),
    ),
  );
}

export async function listPublishedAdministrativeAreas(): Promise<AdministrativeArea[]> {
  return (await listAdministrativeAreas()).filter((area) => area.status === 'published');
}

export async function findAdministrativeArea(id: string): Promise<AdministrativeArea | undefined> {
  return (await readSnapshot()).areas.find((area) => area.id === id);
}

export async function saveAdministrativeArea(area: AdministrativeArea): Promise<void> {
  const snapshot = await readSnapshot();
  await writeSnapshot({
    version: 1,
    areas: [...snapshot.areas.filter((item) => item.id !== area.id), area].sort(compareAreas),
  });
}

async function readSnapshot(): Promise<AdministrativeAreaStoreSnapshot> {
  try {
    const source = await readFile(resolveStorePath(), 'utf8');
    const parsed = JSON.parse(source) as Partial<AdministrativeAreaStoreSnapshot>;
    return { version: 1, areas: Array.isArray(parsed.areas) ? parsed.areas : [] };
  } catch {
    return emptySnapshot;
  }
}

async function writeSnapshot(snapshot: AdministrativeAreaStoreSnapshot): Promise<void> {
  const storePath = resolveStorePath();
  await mkdir(path.dirname(storePath), { recursive: true });
  await writeFile(storePath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
}

function resolveStorePath(): string {
  const configured = readRuntimeConfig().administrativeAreaStorePath;
  return path.isAbsolute(configured)
    ? configured
    : path.join(/*turbopackIgnore: true*/ process.cwd(), configured);
}

function compareAreas(left: AdministrativeArea, right: AdministrativeArea): number {
  return left.level.localeCompare(right.level) || left.code.localeCompare(right.code, 'zh-CN');
}
