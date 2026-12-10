import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  EntityTranslationRecord,
  LocalizedLabelMap,
  TranslatableEntityKind,
} from '@yct/contracts';
import { readRuntimeConfig } from './runtime-config';
import { roadNameTranslationEntityId } from './entity-translation-keys';
import {
  listMapPoiTranslationSeedRecords,
  mapPoiTranslationSeedRevision,
} from './map-poi-translation-seed';

interface EntityTranslationStoreSnapshot {
  version: 1;
  items: EntityTranslationRecord[];
  /** 已导入的地图 POI 翻译种子版本；用于只补新增键、不覆盖管理员编辑。 */
  seedRevision?: string;
}

const emptySnapshot: EntityTranslationStoreSnapshot = { version: 1, items: [] };

export async function listEntityTranslations(): Promise<EntityTranslationRecord[]> {
  return (await readSnapshot()).items;
}

export async function findEntityTranslation(
  entityKind: TranslatableEntityKind,
  entityId: string,
): Promise<EntityTranslationRecord | undefined> {
  return (await readSnapshot()).items.find(
    (item) => item.entityKind === entityKind && item.entityId === entityId,
  );
}

export async function findRoadSignPinyin(roadName: string): Promise<string | undefined> {
  return (await findEntityTranslation('map_marker', roadNameTranslationEntityId(roadName)))
    ?.roadSignPinyin;
}

export async function findMaterialTransitLineNumber(lineId: string): Promise<string | undefined> {
  return (await findEntityTranslation('transit_line', lineId))?.materialLineNumber;
}

export async function upsertEntityTranslation(input: {
  entityKind: TranslatableEntityKind;
  entityId: string;
  sourceText: string;
  localizedLabels: LocalizedLabelMap;
  roadSignPinyin?: string;
  materialLineNumber?: string;
  actorId: string;
}): Promise<EntityTranslationRecord> {
  const snapshot = await readSnapshot();
  const previous = snapshot.items.find(
    (item) => item.entityKind === input.entityKind && item.entityId === input.entityId,
  );
  const updatedAt = new Date().toISOString();
  const record: EntityTranslationRecord = {
    entityKind: input.entityKind,
    entityId: input.entityId,
    sourceText: input.sourceText,
    localizedLabels: normalizeLocalizedLabels(input.localizedLabels),
    roadSignPinyin: Object.prototype.hasOwnProperty.call(input, 'roadSignPinyin')
      ? normalizeRoadSignPinyin(input.roadSignPinyin)
      : previous?.roadSignPinyin,
    materialLineNumber: Object.prototype.hasOwnProperty.call(input, 'materialLineNumber')
      ? normalizeMaterialTransitLineNumber(input.materialLineNumber)
      : previous?.materialLineNumber,
    updatedBy: input.actorId,
    updatedAt,
  };
  const nextItems = snapshot.items.filter(
    (item) => item.entityKind !== input.entityKind || item.entityId !== input.entityId,
  );
  const hasContent =
    Object.keys(record.localizedLabels).length > 0 ||
    Boolean(record.roadSignPinyin) ||
    Boolean(record.materialLineNumber);
  // 已有记录即使被清空也保留为墓碑，避免种子在下次版本变更时把用户删除的译名补回来。
  if (hasContent || previous) {
    nextItems.push(record);
  }
  await writeSnapshot({
    version: 1,
    items: nextItems.sort(compareTranslations),
    seedRevision: snapshot.seedRevision,
  });
  return record;
}

export function normalizeRoadSignPinyin(value: string | undefined): string | undefined {
  const normalized = value
    ?.trim()
    .replace(/[\s\u3000]+/gu, ' ')
    .toLocaleUpperCase('zh-CN');
  return normalized || undefined;
}

export function normalizeMaterialTransitLineNumber(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

export function buildEntityTranslationMap(
  items: EntityTranslationRecord[],
): Map<string, LocalizedLabelMap> {
  return new Map(
    items.map((item) => [
      entityTranslationKey(item.entityKind, item.entityId),
      item.localizedLabels,
    ]),
  );
}

export function entityTranslationKey(kind: TranslatableEntityKind, id: string): string {
  return `${kind}\u0000${id}`;
}

function normalizeLocalizedLabels(labels: LocalizedLabelMap): LocalizedLabelMap {
  const traditional = labels['zh-Hant']?.trim();
  const english = labels.en?.trim();
  return {
    ...(traditional ? { 'zh-Hant': traditional } : {}),
    ...(english ? { en: english } : {}),
  };
}

function compareTranslations(
  left: EntityTranslationRecord,
  right: EntityTranslationRecord,
): number {
  return (
    left.entityKind.localeCompare(right.entityKind) ||
    left.sourceText.localeCompare(right.sourceText, 'zh-CN') ||
    left.entityId.localeCompare(right.entityId)
  );
}

async function readSnapshot(): Promise<EntityTranslationStoreSnapshot> {
  let snapshot: EntityTranslationStoreSnapshot;
  try {
    const parsed = JSON.parse(
      await readFile(resolveStorePath(), 'utf8'),
    ) as Partial<EntityTranslationStoreSnapshot>;
    snapshot = {
      version: 1,
      items: Array.isArray(parsed.items) ? parsed.items : [],
      seedRevision: typeof parsed.seedRevision === 'string' ? parsed.seedRevision : undefined,
    };
  } catch {
    snapshot = { ...emptySnapshot };
  }
  if (snapshot.seedRevision === mapPoiTranslationSeedRevision) {
    return snapshot;
  }
  return importMapPoiTranslationSeed(snapshot);
}

/**
 * 把生产端地图 POI 的初级翻译种子增量导入仓储。
 *
 * - 只补缺失的 `(entityKind, entityId)`，已有记录（包括管理员编辑和清空后的墓碑）一律保留；
 * - 导入失败也不阻断读取：本次请求在内存中使用合并结果，下次读取再重试；
 * - 种子版本写入仓储后不再重复扫描，避免每次读取 800+ 条记录。
 */
async function importMapPoiTranslationSeed(
  snapshot: EntityTranslationStoreSnapshot,
): Promise<EntityTranslationStoreSnapshot> {
  const seedRecords = listMapPoiTranslationSeedRecords();
  const seedByKey = new Map(
    seedRecords.map(
      (record) => [entityTranslationKey(record.entityKind, record.entityId), record] as const,
    ),
  );
  const existingKeys = new Set(
    snapshot.items.map((item) => entityTranslationKey(item.entityKind, item.entityId)),
  );
  // 种子生成的记录在版本升级时跟随更新；管理员保存过的记录保留原值。
  const refreshed = snapshot.items.map((item) => {
    if (item.updatedBy === 'seed:production-map-poi') {
      return seedByKey.get(entityTranslationKey(item.entityKind, item.entityId)) ?? item;
    }
    const seedRecord = seedByKey.get(entityTranslationKey(item.entityKind, item.entityId));
    // 旧数据里常见「只保存了路牌拼音、没有译名」的道路记录。它们不是管理员
    // 主动清空译名的墓碑，可以用种子补上中英译名，同时保留拼音与操作者。
    if (
      seedRecord &&
      Object.keys(item.localizedLabels ?? {}).length === 0 &&
      (item.roadSignPinyin || item.materialLineNumber)
    ) {
      return {
        ...item,
        localizedLabels: seedRecord.localizedLabels,
        // 标记为种子补全，后续种子修正译名时可以继续跟随更新；
        // 管理员再次保存后会改回管理员 id，届时不再被种子覆盖。
        updatedBy: 'seed:production-map-poi',
      };
    }
    return item;
  });
  const additions = seedRecords.filter(
    (record) => !existingKeys.has(entityTranslationKey(record.entityKind, record.entityId)),
  );
  const merged: EntityTranslationStoreSnapshot = {
    version: 1,
    items: [...refreshed, ...additions].sort(compareTranslations),
    seedRevision: mapPoiTranslationSeedRevision,
  };
  try {
    await writeSnapshot(merged);
  } catch {
    // 只读磁盘或临时失败时保留内存合并结果。
  }
  return merged;
}

async function writeSnapshot(snapshot: EntityTranslationStoreSnapshot): Promise<void> {
  const storePath = resolveStorePath();
  await mkdir(path.dirname(storePath), { recursive: true });
  await writeFile(
    storePath,
    `${JSON.stringify(
      {
        version: 1,
        seedRevision: snapshot.seedRevision,
        items: snapshot.items,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
}

function resolveStorePath(): string {
  const configured = readRuntimeConfig().entityTranslationStorePath;
  return path.isAbsolute(configured)
    ? configured
    : path.join(/*turbopackIgnore: true*/ process.cwd(), configured);
}
