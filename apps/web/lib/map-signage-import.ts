import { z } from 'zod';
import type {
  MapDirectionSignPlacement,
  MapSignageSnapshot,
  MapGuideSemantics,
} from '@yct/contracts';
import {
  ldGuideDepth,
  ldGuideLayouts17,
  ldGuideTemplate,
  ldSignVersions,
  ldSignalDevices,
  ldSignalVersions,
  mapDirectionSignPlacementSchema,
  mapSignageLicenseSchema,
  moduleAssetKind,
} from '@yct/schemas';

// YCT interchange envelope, not a native server API. Only the normalized metadata is saved.
const id = z
  .string()
  .trim()
  .regex(/^[\w:-]{1,120}$/);
const pos = z.tuple([z.int(), z.int(), z.int()]);
const face = z.int().min(0).max(3);
const size = z.tuple([z.number().positive(), z.number().positive()]);
const natural = z.int().nonnegative();
const common = z.strictObject({
  sourceRecordId: id,
  title: z.string().trim().min(1).max(240),
  groundY: z.number(),
  assetId: z.string().min(1).max(160),
  markerId: z.string().min(1).max(160).optional(),
});
const studioText = z
  .string()
  .max(40)
  .regex(/^[^\p{Cc}\p{Cf}§]*$/u);
const studioFace = z.tuple([
  studioText.trim().min(1),
  studioText,
  z.enum(['', '东', '南', '西', '北']),
]);
const offset = z.int().min(-32).max(32).optional();
const studio = z.strictObject({
  name: studioText.trim().min(1),
  size: z.enum(['3×1', '3×2', '4×2', '5×2']),
  back: studioFace.optional(),
  finish: z.enum(['new', 'faded', 'dirty']).optional(),
  reflect: z.boolean().optional(),
  hardware: z.boolean().optional(),
  route: z
    .string()
    .regex(/^(?:[GSXY]\d{1,4})?$/)
    .optional(),
  x: offset,
  y: offset,
  arrow: offset,
  gap: offset,
});
const fields = [
  ldGuideTemplate,
  z.array(z.string().max(64)).min(1).max(64),
  z.int().min(0).max(5),
  face,
  ldGuideDepth,
] as const;
const mask = natural.max(2 ** 30 - 1);
const custom = z
  .array(z.union([z.string().max(64), natural]))
  .min(10)
  .max(12);
// dist/gb/index.json[j][0], NOT an item ID or a palette slot. A studio recipe is not a custom overlay.
export const ldGuideRowSchema = z.union([
  z.tuple(fields),
  z.tuple([...fields, mask]),
  z.tuple([...fields, mask, custom]),
  z
    .tuple([
      z.literal('AJ'),
      studioFace,
      z.literal([0, 1, 2, 5]),
      face,
      ldGuideDepth,
      z.literal(0),
      z.null(),
      studio,
    ])
    .refine((r) => !r[7].hardware || (!r[7].back && r[4] === 16)),
]);
type GuideRow = z.infer<typeof ldGuideRowSchema>;
const guide = common
  .extend({
    type: z.literal('guide'),
    anchor: pos,
    row: ldGuideRowSchema,
    backAssetId: z.string().min(1).max(160).optional(),
  })
  .refine(
    (record) => Boolean(record.row[7]?.back) === Boolean(record.backAssetId),
    '双面 AJ 必须单独指定背面图片；单面记录不能指定背面',
  );

/** Extract only visible native fields. For custom overlays the original values are placeholders. */
export function getGuideSemantics(row: GuideRow): MapGuideSemantics | undefined {
  const [id, values, , , , hidden = 0, overlay, design] = row;
  if (overlay) return;
  const visible = (i: number) => {
    if (hidden & (1 << i)) return;
    const value = values[i]?.trim();
    return value && !/[\p{Cc}\p{Cf}§]/u.test(value) ? value : undefined;
  };
  const result: MapGuideSemantics = {};
  if (id === '1' || id === 'LD') {
    const count = id === 'LD' ? 12 : 11;
    if (values.length !== count && values.length !== count + 7) return;
    for (const [j, direction] of (['straight', 'left', 'right'] as const).entries()) {
      if (hidden & (1 << j)) continue;
      const name = visible(j);
      if (hidden & (1 << (25 + j)) || name === '此路不通') (result.deadEnds ??= []).push(direction);
      else if (name) result[direction] = name;
    }
    const roads = [visible(3), visible(count + 3)].filter((v): v is string => Boolean(v));
    if (roads.length)
      result.crossRoads =
        roads.length === 1 && /^\S+\s+\S+$/u.test(roads[0]!) ? roads[0]!.split(/\s+/u) : roads;
    const restricted = id === 'LD' ? visible(11) : undefined;
    if (restricted) result.restrictedRoad = restricted;
  } else {
    const name = ['44', '45'].includes(id)
      ? visible(3)
      : ['6', '7', '37', '31', '56', '58', '60', 'AJ', 'AJ2'].includes(id)
        ? visible(0)
        : undefined;
    if (name) result.roadName = name;
    if (design?.back) result.backRoadName = design.back[0];
  }
  return Object.keys(result).length ? result : undefined;
}
const panel = z.int().min(0).max(7);
const layer = z.tuple([natural, panel]);
const bus = common.extend({
  type: z.literal('bus'),
  base: pos,
  dir: face,
  widthBlocks: z.number().positive(),
  backAssetId: z.string().min(1).max(160).optional(),
  layers: z.tuple([layer, layer, layer]),
  head: natural,
});
const busIndex = z.object({
  slots: z
    .array(
      z.union([
        z.tuple([
          z.string(),
          z.array(z.tuple([z.string().regex(/^[a-f0-9]{16}$/), natural, z.boolean()])).max(6),
        ]),
        z.tuple([
          z.string(),
          z.array(z.tuple([z.string().regex(/^[a-f0-9]{16}$/), natural, z.boolean()])).max(2),
          z.literal('intercity'),
        ]),
      ]),
    )
    .max(50000),
  owners: z.array(pos),
  panels: z.array(z.tuple([panel, panel, panel])),
  heads: z.array(natural),
  active: z.array(natural),
});
const signal = common.extend({
  type: z.literal('signal'),
  block: pos,
  blockId: z.enum([...ldSignalDevices, 'lds:box', 'lds:large_box', 'lds:solar']),
  // The controller property does not contain the actual viewing direction.
  facing: z.enum(['north', 'west', 'south', 'east']),
  size,
});
const commonBundle = z.strictObject({
  format: z.literal('yct.facilities.v1'),
  worldId: z.string().trim().min(1).max(120),
  dimension: z.literal('minecraft:overworld'),
  license: mapSignageLicenseSchema,
});
const manifest = z.discriminatedUnion('moduleId', [
  commonBundle.extend({
    moduleId: z.literal('LDSign'),
    moduleVersion: ldSignVersions,
    busIndex: busIndex.optional(),
    records: z
      .array(z.discriminatedUnion('type', [guide, bus]))
      .min(1)
      .max(500),
  }),
  commonBundle.extend({
    moduleId: z.literal('LDSignal'),
    moduleVersion: ldSignalVersions,
    pages: z.record(z.string().min(1).max(180), z.string().min(1).max(32000)),
    records: z.array(signal).min(1).max(500),
  }),
]);

const normals = [
  [0, -1],
  [-1, 0],
  [0, 1],
  [1, 0],
] as const;
const bearings = [0, 270, 180, 90] as const;
function guideGeometry(record: z.infer<typeof guide>) {
  const [x, y, z] = record.anchor;
  const [templateId, , , dir, depth, mask] = record.row;
  const design = record.row[7];
  const [w, h] = design
    ? ([Number(design.size[0]), Number(design.size[2])] as const)
    : ldGuideLayouts17[templateId]!;
  const small = w * h <= 3;
  const scale = small ? Math.min(1, 1.875 / Math.max(w, h)) : 1;
  const separate =
    Number(templateId) >= 42 &&
    Number(templateId) <= 51 &&
    typeof mask === 'number' &&
    (mask & (1 << 29)) !== 0;
  const height = separate ? 2 : h;
  const [nx, nz] = normals[dir]!;
  const shift = small ? 0 : (w - 1) / 2;
  // Match gb.js move() and the 0.75/16-thick plate's midplane in gb_pack.py.
  const setback = depth === 16 ? 0 : (16 - (depth === 1 ? 0.625 : depth) - 0.375) / 16;
  return {
    x: x + 0.5 + nz * shift - nx * setback,
    z: z + 0.5 - nx * shift - nz * setback,
    y: y + (small ? 0.5 : height / 2),
    widthBlocks: w * scale,
    heightBlocks: height * scale,
    yawDegrees: bearings[dir]!,
    mountKind:
      depth === 8 ? ('wall' as const) : depth === 16 ? ('unknown' as const) : ('pole' as const),
  };
}

function indexBusLayers(index: z.infer<typeof busIndex> | undefined) {
  const byLayers = new Map<string, number>();
  if (!index) return byLayers;
  const { slots, owners, panels, heads, active } = index;
  if ([owners, panels, heads].some((a) => a.length !== slots.length))
    throw Error('公交索引各表长度不一致');
  for (const n of active) {
    if (n === 0) continue;
    if (!slots[n] || owners[n]!.some((v) => v < 0)) throw Error('公交索引引用无效槽位');
    const key = [...owners[n]!, ...panels[n]!].join(',');
    if (byLayers.has(key)) throw Error('公交索引的三层方块组合有歧义');
    byLayers.set(key, n);
  }
  return byLayers;
}

const pageSchema = z.tuple([
  z.array(z.string().max(1600)),
  z.record(
    z.string().regex(/^(?:0|[1-9]\d{0,3})$/),
    z
      .tuple(
        [z.int().min(0).max(3), z.string(), z.number(), natural, z.boolean()],
        z.literal([0, 1]),
      )
      .refine((row) => row.length <= 7),
  ),
]);
type Device = { blockId: string; channel?: string; pole?: number };

/** LDSignal BP/scripts/main.js, ls1 pages. Ignore timing, captions and countdowns. */
export function decodeSignalPages(bundle: {
  dimension: string;
  moduleVersion: z.infer<typeof ldSignalVersions>;
  pages: Record<string, string>;
}) {
  if (!ldSignalVersions.safeParse(bundle.moduleVersion).success)
    throw Error('不支持该 LDSignal 版本');
  const result = new Map<string, Device>();
  const add = (xyz: number[], device: Device) => {
    const key = xyz.join(',');
    if (result.has(key)) throw Error(`信号设备坐标重复：${key}`);
    if (result.size >= 50000) throw Error('请分批导出信号区段');
    result.set(key, device);
  };
  for (const [section, raw] of Object.entries(bundle.pages)) {
    const prefix = `ls1:${bundle.dimension}:`;
    if (
      !section.startsWith(prefix) ||
      !/^(-?\d{1,7},){2}-?\d{1,7}$/.test(section.slice(prefix.length))
    )
      throw Error(`信号区段维度或坐标不匹配：${section}`);
    const [sx, sy, sz] = section.slice(prefix.length).split(',').map(Number) as [
      number,
      number,
      number,
    ];
    if (raw.length > 32000) throw Error('信号区段记录过大');
    const page = pageSchema.safeParse(JSON.parse(raw));
    if (!page.success) throw Error(`无效的信号区段：${section}`);
    const [templates, rows] = page.data;
    for (const [slot, row] of Object.entries(rows)) {
      // S1 only changes the timing string, not the device layout. Never simulate the plan.
      if (/^S\d+:/.test(row[1])) {
        if (bundle.moduleVersion !== '1.8.7' || !row[1].startsWith('S1:') || row[1].length > 512)
          throw Error('简易配时与信号版本不匹配');
        const timing: unknown = JSON.parse(row[1].slice(3));
        if (!Array.isArray(timing) || timing.length !== 17 || !timing.every(Number.isSafeInteger))
          throw Error('无效的 S1 配时记录');
      }
      const n = Number(slot),
        large = row[5] === 1,
        solar = row[6] === 1;
      const encoded = templates[row[3]];
      if (n > 4095 || encoded === undefined || (solar && (large || encoded.length !== 0)))
        throw Error('无效的信号控制箱记录');
      const x = sx * 16 + (n & 15),
        y = sy * 16 + (n >> 8),
        z = sz * 16 + ((n >> 4) & 15);
      add([x, y, z], { blockId: solar ? 'lds:solar' : large ? 'lds:large_box' : 'lds:box' });
      const r = large ? 72 : 48,
        base = 2 * r + 1;
      const kinds =
        ({ '!': 10, '?': 12, '~': 16, '#': 17 } as Record<string, number>)[encoded.charAt(0)] ?? 7;
      if (kinds > 12 && bundle.moduleVersion === '1.4.4') throw Error('信号布局版本不匹配');
      const wide = kinds !== 7;
      let cursor = wide ? 1 : 0,
        count = 0;
      function take(width: number) {
        const digits = encoded!.slice(cursor, cursor + width);
        cursor += width;
        if (digits.length !== width || !/^[0-9a-z]+$/.test(digits)) throw Error('信号布局编码损坏');
        return parseInt(digits, 36);
      }
      while (cursor < encoded.length) {
        if (++count > (large && bundle.moduleVersion !== '1.4.4' ? 128 : 64))
          throw Error('超出控制箱设备上限');
        const bits = Math.floor(take(wide ? 8 : 7) / (wide ? 2 : 1));
        const channel = 'ABCDEFGH'.charAt(Math.floor(bits / 2) % 8),
          pole = Math.floor(bits / 16) % 100;
        const packed = Math.floor(bits / 1600),
          kind = packed % kinds;
        const xyz = Math.floor(packed / kinds);
        const dx = Math.floor(xyz / (base * base)) - r,
          dy = (Math.floor(xyz / base) % base) - r,
          dz = (xyz % base) - r;
        if (Math.hypot(dx, dy, dz) > r) throw Error('信号设备超出控制箱范围');
        // Spans are not vertical sign faces. Consume their suffix without shifting later devices.
        if (kind >= 12 && kind < 16) {
          take(2);
          continue;
        }
        add([x + dx, y + dy, z + dz], { blockId: ldSignalDevices[kind]!, channel, pole });
      }
    }
  }
  return result;
}

export const SIGNAGE_IMPORT_MAX_BYTES = 4 * 1024 * 1024;

/** Pure, append-only preview. Applying the preview does not write or publish anything. */
export function previewSignageImport(
  value: unknown,
  snapshot: MapSignageSnapshot,
  worldId: string,
) {
  // Reject oversized arrays before Zod traverses their contents or collects per-item errors.
  if (value && typeof value === 'object') {
    if ('records' in value && Array.isArray(value.records) && value.records.length > 500)
      throw Error('清单超过 500 条，请分批导入');
    if (
      'busIndex' in value &&
      value.busIndex &&
      typeof value.busIndex === 'object' &&
      Object.values(value.busIndex).some((a) => Array.isArray(a) && a.length > 50000)
    )
      throw Error('公交索引过大');
    if (
      'pages' in value &&
      value.pages &&
      typeof value.pages === 'object' &&
      Object.keys(value.pages).length > 4096
    )
      throw Error('信号区段太多，请分批导入');
  }
  const parsed = manifest.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw Error(`${issue.path.join('.') || '清单'}：${issue.message}`);
  }
  const bundle = parsed.data;
  if (bundle.worldId !== worldId) throw Error('清单与当前地图世界不符，请核对世界和维度映射');
  const assets = new Map(snapshot.assets.map((a) => [a.id, a]));
  const busData = bundle.moduleId === 'LDSign' ? bundle.busIndex : undefined;
  const buses = indexBusLayers(busData);
  const devices = bundle.moduleId === 'LDSignal' ? decodeSignalPages(bundle) : undefined;
  const seen = new Set(
    snapshot.placements.flatMap((p) =>
      p.source && p.worldId === worldId ? [`${p.source.moduleId}:${p.source.sourceRecordId}`] : [],
    ),
  );
  const ids = new Set(snapshot.placements.map((p) => p.id));
  const drafts: MapDirectionSignPlacement[] = [];
  const locations = new Set<string>();
  const now = new Date().toISOString();
  if (snapshot.placements.length + bundle.records.length > 50000) throw Error('摆放数量超过上限');
  for (const record of bundle.records) {
    const key = `${bundle.moduleId}:${record.sourceRecordId}`;
    if (seen.has(key)) throw Error(`来源重复，未覆盖现有记录：${key}`);
    seen.add(key);
    const point =
      record.type === 'guide' ? record.anchor : record.type === 'bus' ? record.base : record.block;
    const location = point.join(',');
    if (locations.has(location)) throw Error(`${key}：本批清单重复使用同一安装格 ${location}`);
    locations.add(location);
    const sourceId = `module:${key}`;
    if (ids.has(sourceId)) throw Error(`摆放 ID 冲突：${sourceId}`);
    const commonSource = {
      ...bundle.license,
      moduleId: bundle.moduleId,
      moduleVersion: bundle.moduleVersion,
      sourceRecordId: record.sourceRecordId,
      repositoryUrl: `https://github.com/LindongCityServer/${bundle.moduleId}`,
    };
    const base = {
      id: sourceId,
      title: record.title,
      worldId,
      groundY: record.groundY,
      assetId: record.assetId,
      markerId: record.markerId,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
      createdBy: 'current-admin',
      updatedBy: 'current-admin',
    };
    let candidate;
    if (record.type === 'guide') {
      if ((record.row[0] === 'AJ2' || record.row[7]) && bundle.moduleVersion !== '1.22.17')
        throw Error(`${key}：AJ2 和离线设计需要 LDSign 1.22.17`);
      const semantics = getGuideSemantics(record.row);
      candidate = {
        ...base,
        ...guideGeometry(record),
        ...(record.backAssetId ? { backAssetId: record.backAssetId } : {}),
        source: {
          ...commonSource,
          type: 'guide',
          templateId: record.row[0],
          depth: record.row[4],
          ...(semantics ? { semantics } : {}),
        },
      };
    } else if (record.type === 'bus') {
      const slot = buses.get(
        [...record.layers.map((l) => l[0]), ...record.layers.map((l) => l[1])].join(','),
      );
      if (slot === undefined || !busData || busData.heads[slot] !== record.head)
        throw Error(`${key}：站杆三层面板或牌头与活动索引不匹配`);
      const [station, services, mode] = busData.slots[slot]!;
      const [x, y, z] = record.base;
      candidate = {
        ...base,
        x: x + 0.5,
        y: y + 2.5,
        z: z + 0.5,
        mountKind: 'unknown',
        widthBlocks: record.widthBlocks,
        heightBlocks: 5,
        yawDegrees: bearings[record.dir],
        backAssetId: record.backAssetId,
        source: {
          ...commonSource,
          type: 'bus',
          station,
          intercity: mode === 'intercity',
          services: services.map(([routeKey, stopIndex, origin]) => ({
            routeKey,
            stopIndex,
            origin,
          })),
        },
      };
    } else {
      const device = devices?.get(record.block.join(','));
      if (!device || device.blockId !== record.blockId)
        throw Error(`${key}：控制箱索引与现场方块不符，不能推测灯型`);
      const [x, y, z] = record.block;
      candidate = {
        ...base,
        x: x + 0.5,
        y: y + (record.blockId === 'lds:solar' ? 0.9 : 0.5),
        z: z + 0.5,
        mountKind: 'unknown',
        widthBlocks: record.size[0],
        heightBlocks: record.size[1],
        yawDegrees: { north: 0, west: 270, south: 180, east: 90 }[record.facing],
        source: { ...commonSource, type: 'signal', ...device },
      };
    }
    const draft = mapDirectionSignPlacementSchema.safeParse(candidate);
    if (!draft.success)
      throw Error(`${key}：${draft.error.issues[0]?.path.join('.')} 不符合摆放要求`);
    const kind = moduleAssetKind(draft.data.source!);
    for (const assetId of [draft.data.assetId, draft.data.backAssetId]) {
      if (!assetId) continue;
      const asset = assets.get(assetId);
      if (asset?.kind !== kind || asset.status === 'archived')
        throw Error(`${key}：请先上传 ${kind} 图片并核对资产 ID ${assetId}`);
    }
    drafts.push(draft.data);
  }
  return { dimension: bundle.dimension, worldId, license: bundle.license, drafts };
}
