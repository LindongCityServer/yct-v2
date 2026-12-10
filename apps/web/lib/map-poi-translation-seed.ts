import type { EntityTranslationRecord, LocalizedLabelMap } from '@yct/contracts';
import seedJson from './data/map-poi-translations.seed.json';

/**
 * 生产端地图 POI 初级翻译种子。
 *
 * 由 `pnpm map:pois:sync -- --write-seed` 生成，运行时由翻译仓储在首次读取时
 * 增量导入 `.yct-data/entity-translation-store.json`。种子只补缺失键，不覆盖
 * 管理员已经保存的译名；后续重新生成并更新 `generatedAt` 时，只导入新增键。
 */

interface MapPoiTranslationSeedFile {
  version: number;
  generatedAt: string;
  sourceUrl: string;
  records: Array<{
    entityKind: 'map_marker';
    entityId: string;
    sourceText: string;
    localizedLabels: LocalizedLabelMap;
    roadSignPinyin?: string;
  }>;
}

const seed = seedJson as MapPoiTranslationSeedFile;

export const mapPoiTranslationSeedRevision = seed.generatedAt;
export const mapPoiTranslationSeedSourceUrl = seed.sourceUrl;

export function listMapPoiTranslationSeedRecords(): EntityTranslationRecord[] {
  const updatedAt = seed.generatedAt || new Date(0).toISOString();
  return seed.records.flatMap((record) => {
    if (!record.entityId || !record.sourceText) {
      return [];
    }
    return [
      {
        entityKind: 'map_marker',
        entityId: record.entityId,
        sourceText: record.sourceText,
        localizedLabels: record.localizedLabels,
        ...(record.roadSignPinyin ? { roadSignPinyin: record.roadSignPinyin } : {}),
        updatedBy: 'seed:production-map-poi',
        updatedAt,
      },
    ];
  });
}
