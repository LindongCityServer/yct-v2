/**
 * 地图 POI 翻译种子与多形状区域角色的离线校验。
 *
 * 运行：pnpm map:pois:check
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  mapMarkerLabelTranslationEntityId,
  normalizeTranslationLabel,
  roadNameTranslationEntityId,
} from '../../apps/web/lib/entity-translation-keys';
import { mapGeometrySchema } from '../../packages/schemas/src/map';
import englishDictionary from '../../apps/web/lib/data/map-poi-translations.en.json';

const seedPath = path.resolve('apps/web/lib/data/map-poi-translations.seed.json');

interface SeedRecord {
  entityKind: string;
  entityId: string;
  sourceText: string;
  localizedLabels: { en?: string; 'zh-Hant'?: string };
  roadSignPinyin?: string;
}

interface SeedFile {
  version: number;
  generatedAt: string;
  totalLabels: number;
  preservedLabels: number;
  dictionaryLabels: number;
  fallbackLabels: number;
  records: SeedRecord[];
}

const seed = JSON.parse(await readFile(seedPath, 'utf8')) as SeedFile;
const dictionary = englishDictionary as Record<string, string>;

assert.equal(seed.version, 1, '种子版本必须是 1');
assert.ok(seed.records.length >= 700, `翻译种子过少：${seed.records.length}`);
assert.equal(seed.records.length >= seed.totalLabels, true, '每个可翻译名称都应至少有一条记录');
assert.ok(Object.keys(dictionary).length >= 700, '一次性英文译名表过少');
assert.equal(
  seed.preservedLabels + seed.dictionaryLabels + seed.fallbackLabels,
  seed.totalLabels,
  '生产译名 / 一次性译名表 / 规则兜底应覆盖全部名称',
);
assert.equal(seed.fallbackLabels, 0, '当前全部名称都应来自一次性译名表，不应回落到规则');

const seen = new Set<string>();
for (const record of seed.records) {
  assert.equal(record.entityKind, 'map_marker');
  assert.ok(record.sourceText.trim(), 'sourceText 不能为空');
  assert.ok(record.localizedLabels.en?.trim(), `${record.sourceText} 缺少英文`);
  assert.ok(record.localizedLabels['zh-Hant']?.trim(), `${record.sourceText} 缺少繁体`);
  assert.ok(record.entityId.length <= 128, `${record.entityId} 超过 128 字符`);
  assert.ok(
    record.entityId.startsWith('label:') || record.entityId.startsWith('road-name:'),
    `静态 POI 翻译键必须以 label:/road-name: 开头：${record.entityId}`,
  );
  assert.ok(!seen.has(record.entityId), `重复翻译键：${record.entityId}`);
  seen.add(record.entityId);
}

// 生产端已有的人工译名必须保留，不能被初级规则覆盖。
const xingwan = seed.records.find((record) => record.sourceText === '星湾路');
assert.equal(xingwan?.localizedLabels.en, 'Xingwan Rd.');
const municipal = seed.records.find((record) => record.sourceText === '临东市政府');
assert.equal(municipal?.localizedLabels.en, 'Municipal Government');

// 一次性英文译名表必须真正被种子消费，而不是只存放文件。
for (const label of ['临东大学-生活区', '铁工二街', '临东机场高速', '百鸟公园-C出口']) {
  const record = seed.records.find((item) => item.sourceText === label);
  assert.ok(record, `种子缺少 ${label}`);
  assert.equal(record?.localizedLabels.en, dictionary[label], `${label} 未使用一次性译名表`);
}

// 快照 id 会随重拉变化，名称键必须跨快照稳定，并归一化全角/半角。
assert.equal(
  mapMarkerLabelTranslationEntityId('ＳＢ大厦'),
  mapMarkerLabelTranslationEntityId('SB大厦'),
);
assert.equal(normalizeTranslationLabel('  A•B™  '), 'A·B');
assert.equal(roadNameTranslationEntityId('星湾路'), roadNameTranslationEntityId(' 星湾路 '));

// 道路记录必须带路牌拼音，且至少包含一个已知样例。
const roadRecord = seed.records.find((record) => record.sourceText === '星湾路');
assert.ok(roadRecord?.roadSignPinyin?.includes('XINGWAN'), '道路记录缺少大写路牌拼音');

// 多形状区域的正向/负向角色。
const multiRectangle = mapGeometrySchema.safeParse({
  type: 'MultiRectangle',
  rectangles: [
    { minX: 0, minZ: 0, maxX: 10, maxZ: 10 },
    { minX: 2, minZ: 2, maxX: 4, maxZ: 4 },
  ],
  shapeRoles: ['add', 'subtract'],
});
assert.equal(multiRectangle.success, true, '多矩形应支持 shapeRoles');
const multiPolygon = mapGeometrySchema.safeParse({
  type: 'MultiPolygon',
  coordinates: [
    [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
    ],
    [
      [
        [2, 2],
        [4, 2],
        [4, 4],
        [2, 4],
        [2, 2],
      ],
    ],
  ],
  shapeRoles: ['add', 'subtract'],
});
assert.equal(multiPolygon.success, true, '多重多边形应支持 shapeRoles');
const invalidRole = mapGeometrySchema.safeParse({
  type: 'MultiRectangle',
  rectangles: [{ minX: 0, minZ: 0, maxX: 10, maxZ: 10 }],
  shapeRoles: ['hole'],
});
assert.equal(invalidRole.success, false, '非法 shapeRoles 必须被拒绝');

console.log(
  `地图 POI 翻译种子校验通过：${seed.records.length} 条记录，${seed.generatedAt}，` +
    '多形状 shapeRoles 与稳定翻译键均可用。',
);
