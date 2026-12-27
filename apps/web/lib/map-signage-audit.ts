import { z } from 'zod';
import type { MapSignageSnapshot } from '@yct/contracts';
import { ldGuideRowSchema, previewSignageImport } from './map-signage-import';

const point = z.tuple([
  z.int(),
  z.int().min(-29999984).max(29999984),
  z.int().min(-4096).max(4096),
  z.int().min(-29999984).max(29999984),
]);
export type AuditSign = {
  slot: number;
  origin: z.infer<typeof point>;
  row: z.infer<typeof ldGuideRowSchema>;
};
export const auditId = (s: AuditSign) => `gb:${s.origin.join(':')}`;
const slotErrors = new Set(['索引不一致', '异常贴图', '多余槽位']);
const pointErrors = new Set([
  '固化缺块',
  '失效槽位',
  '残留或异常实体',
  '预览缺块',
  '待核对旧版预览',
  '疑似孤立底板',
]);

/** gb_city.audit still emits a 固化 row on incomplete carriers. Never discard its error list. */
export function parseGuideAudit(input: unknown) {
  if (
    !input ||
    typeof input !== 'object' ||
    !('signs' in input) ||
    !('errors' in input) ||
    !Array.isArray(input.signs) ||
    !Array.isArray(input.errors)
  )
    throw Error('巡检报告须包含原始 signs 和 errors 数组');
  if (input.signs.length > 10000 || input.errors.length > 10000)
    throw Error('单次最多核对 10000 条巡检记录和 10000 条异常，请分批导出');
  const badSlots = new Set<number>(),
    badOrigins = new Set<string>();
  for (const error of input.errors) {
    if (!Array.isArray(error) || !Number.isSafeInteger(error[1]))
      throw Error('巡检异常格式错误，请核对原始报告');
    const [kind, slot, at] = error;
    if (slotErrors.has(kind)) badSlots.add(slot);
    else if (pointErrors.has(kind) && point.safeParse(at).success) {
      badOrigins.add(at.join(':'));
      if (kind === '失效槽位') badSlots.add(slot);
    } else throw Error('巡检异常无法定位，请处理异常后重新导出');
  }
  const rows: AuditSign[] = [];
  const skipped = {
    preview: 0,
    index: 0,
    otherDimension: 0,
    invalid: 0,
    duplicate: 0,
    affected: 0,
  };
  const origins = new Set<string>(),
    duplicates = new Set<string>();
  const designs = new Map<number, string>();
  for (const sign of input.signs) {
    if (!Array.isArray(sign) || sign.length !== 4) {
      skipped.invalid++;
      continue;
    }
    const [kind, slot, at, value] = sign;
    if (kind === '预览') {
      skipped.preview++;
      continue;
    }
    if (kind === '索引' || !at) {
      skipped.index++;
      continue;
    }
    const pos = point.safeParse(at);
    if (kind !== '固化' || !pos.success || !Number.isSafeInteger(slot) || slot < 1) {
      skipped.invalid++;
      continue;
    }
    if (pos.data[0] !== 0) {
      skipped.otherDimension++;
      continue;
    }
    const key = pos.data.join(':');
    if (origins.has(key)) duplicates.add(key);
    origins.add(key);
    const parsed = ldGuideRowSchema.safeParse(value);
    if (!parsed.success) {
      badSlots.add(slot);
      skipped.invalid++;
      continue;
    }
    const fingerprint = JSON.stringify(parsed.data);
    if (designs.has(slot) && designs.get(slot) !== fingerprint) badSlots.add(slot);
    designs.set(slot, fingerprint);
    rows.push({ slot, origin: pos.data, row: parsed.data });
  }
  const signs = rows.filter(({ slot, origin }) => {
    const key = origin.join(':');
    if (duplicates.has(key)) {
      skipped.duplicate++;
      return false;
    }
    if (badSlots.has(slot) || badOrigins.has(key)) {
      skipped.affected++;
      return false;
    }
    return true;
  });
  return { signs, skipped, errors: input.errors.length };
}

/** Use only a validated, selectable report entry, never a palette index or assigned array index alone. */
export function previewGuideAudit(
  report: ReturnType<typeof parseGuideAudit>,
  selection: {
    id: string;
    moduleVersion: string;
    assetId: string;
    backAssetId?: string;
    groundY: number;
    license: unknown;
  },
  snapshot: MapSignageSnapshot,
  worldId: string,
) {
  const sign = report.signs.find((s) => auditId(s) === selection.id);
  if (!sign) throw Error('请选择一条可用的主世界固化牌');
  const { moduleVersion, assetId, backAssetId, groundY, license } = selection;
  const asset = snapshot.assets.find((a) => a.id === assetId);
  if (!asset) throw Error('请选择已上传的正面图片');
  const [, x, y, z] = sign.origin;
  return previewSignageImport(
    {
      format: 'yct.facilities.v1',
      moduleId: 'LDSign',
      moduleVersion,
      dimension: 'minecraft:overworld',
      worldId,
      license,
      records: [
        {
          type: 'guide',
          sourceRecordId: auditId(sign),
          title: asset.title,
          anchor: [x, y, z],
          row: sign.row,
          assetId,
          backAssetId,
          groundY,
        },
      ],
    },
    snapshot,
    worldId,
  );
}
