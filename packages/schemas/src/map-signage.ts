import { z } from 'zod';
import type {
  MapDirectionSignAsset,
  MapDirectionSignPlacement,
  MapRoadJunction,
  MapSignageSnapshot,
} from '@yct/contracts';

const idSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9_:-]+$/);
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const worldIdSchema = z.string().trim().min(1).max(120);
const titleSchema = z.string().trim().min(1).max(240);
const coordinateSchema = z.number().finite().min(-29_999_984).max(29_999_984);
const statusSchema = z.enum(['draft', 'published', 'archived']);
const imageUrlSchema = z
  .string()
  .regex(/^\/api\/map\/signage-images\/[a-f0-9]{24}\.(?:png|jpg|webp)$/);

export const mapSignageKindSchema = z.enum([
  'place_direction',
  'exit_direction',
  'road_guide',
  'bus_stop',
  'traffic_signal',
]);

export const mapSignageLicenseSchema = z.strictObject({
  licenseName: z.string().trim().min(1).max(120),
  licenseUrl: z
    .string()
    .trim()
    .max(512)
    .url()
    .refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password;
      } catch {
        return false;
      }
    }),
  attribution: z.string().trim().min(1).max(240),
  rightsConfirmed: z.literal(true),
});

export const ldSignalDevices = [
  'lds:round',
  'lds:left',
  'lds:through',
  'lds:right',
  'lds:uturn',
  'lds:ped',
  'lds:timer',
  'lds:bike',
  'lds:bike_left',
  'lds:screen',
  'lds:ped_button',
  'lds:tram',
  'lds:led_pole',
  'lds:led_arm',
  'lds:led_tile',
  'lds:road_stud',
  'lds:ped_column',
] as const;
export const ldSignalVersions = z.enum(['1.4.4', '1.6.7', '1.6.17', '1.8.7']);
export const ldSignVersions = z.enum(['1.22.14', '1.22.17']);
export const ldGuideDepth = z.literal([1, 2, 3, 8, 16]);
export const ldBusServiceSchema = z.strictObject({
  routeKey: z.string().regex(/^[0-9a-f]{16}$/),
  stopIndex: z.number().int().nonnegative(),
  origin: z.boolean(),
});
// LDSign 1.22.14 menu/grid: these are design sizes, not world positions.
const guideLayouts: Record<string, readonly [number, number]> = Object.create(null);
for (const [width, height, ids] of [
  [1, 1, '68 36'],
  [1, 2, 'F'],
  [2, 1, '5 26 41'],
  [3, 1, '6 9 10 11 37 7 AJ'],
  [2, 3, '53 66 71'],
  [3, 2, '69'],
  [3, 3, '42 43 44 45 46 55 56 57 58 59 60 61 70 48 47 50'],
  [4, 2, '54 旅2 T 33 34 35'],
  [4, 3, '2 3 旅1 8 38 39 40 29 30 31 32'],
  [5, 3, '24 51'],
  [6, 3, '1 4 49 75 76'],
  [6, 4, 'LD'],
] as const)
  for (const id of ids.split(' ')) guideLayouts[id] = [width, height];
export const ldGuideLayouts = Object.freeze(guideLayouts);
// Keep the legacy menu distinct: AJ2 and the studio recipes did not exist in 1.22.14.
export const ldGuideLayouts17 = Object.freeze<Readonly<Record<string, readonly [number, number]>>>({
  ...ldGuideLayouts,
  AJ2: [3, 2],
});
export const ldGuideTemplate = z
  .string()
  .refine((id) => Object.hasOwn(ldGuideLayouts17, id), '不支持该 LDSign 版式');

const guideText = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\p{Cc}\p{Cf}§]+$/u);
const guideSemantics = z.strictObject({
  straight: guideText.optional(),
  left: guideText.optional(),
  right: guideText.optional(),
  crossRoads: z.array(guideText).min(1).max(2).optional(),
  deadEnds: z
    .array(z.enum(['straight', 'left', 'right']))
    .min(1)
    .max(3)
    .optional(),
  restrictedRoad: guideText.optional(),
  roadName: guideText.optional(),
  backRoadName: guideText.optional(),
});

const signSource = mapSignageLicenseSchema.extend({
  sourceRecordId: idSchema,
  moduleId: z.literal('LDSign'),
  moduleVersion: ldSignVersions,
  repositoryUrl: z.literal('https://github.com/LindongCityServer/LDSign'),
});
export const mapSignageSourceSchema = z
  .discriminatedUnion('type', [
    signSource.extend({
      type: z.literal('guide'),
      templateId: ldGuideTemplate,
      depth: ldGuideDepth,
      semantics: guideSemantics.optional(),
    }),
    signSource.extend({
      type: z.literal('bus'),
      station: titleSchema,
      intercity: z.boolean(),
      services: z.array(ldBusServiceSchema).min(1).max(6),
    }),
    mapSignageLicenseSchema.extend({
      sourceRecordId: idSchema,
      moduleId: z.literal('LDSignal'),
      moduleVersion: ldSignalVersions,
      repositoryUrl: z.literal('https://github.com/LindongCityServer/LDSignal'),
      type: z.literal('signal'),
      blockId: z.enum([...ldSignalDevices, 'lds:box', 'lds:large_box', 'lds:solar']),
      channel: z
        .string()
        .regex(/^[A-H]$/)
        .optional(),
      pole: z.number().int().min(0).max(99).optional(),
    }),
  ])
  .refine(
    (s) =>
      s.type !== 'bus' ||
      ((!s.intercity || s.services.length <= 2) &&
        new Set(s.services.map((item) => item.routeKey)).size === s.services.length),
    '公交方向重复或数量超限',
  )
  .refine((source) => {
    if (source.type !== 'guide') return true;
    const { templateId, moduleVersion, semantics: s } = source;
    if (templateId === 'AJ2' && moduleVersion !== '1.22.17') return false;
    if (!s) return true;
    if (s.backRoadName && !(templateId === 'AJ' && moduleVersion === '1.22.17')) return false;
    if (s.restrictedRoad && templateId !== 'LD') return false;
    if (s.deadEnds?.some((direction) => s[direction])) return false;
    return (
      templateId === '1' ||
      templateId === 'LD' ||
      !(s.straight || s.left || s.right || s.crossRoads || s.deadEnds)
    );
  }, '指路牌语义与版式或显示方向不符')
  .refine((source) => {
    if (source.type !== 'signal') return true;
    const idx = ldSignalDevices.findIndex((id) => id === source.blockId);
    if (idx < 0) return source.channel === undefined && source.pole === undefined;
    if (idx >= 12 && (idx !== 16 || source.moduleVersion === '1.4.4')) return false;
    return source.channel !== undefined && source.pole !== undefined;
  }, '信号设备版本或通道不符');

export function moduleAssetKind(
  source: NonNullable<MapDirectionSignPlacement['source']>,
): MapDirectionSignAsset['kind'] {
  if (source.type === 'signal') return 'traffic_signal';
  if (source.type === 'bus') return 'bus_stop';
  return ldGuideAssetKind(source.templateId);
}

export function ldGuideAssetKind(templateId: string): MapDirectionSignAsset['kind'] {
  if (['33', '34', '35'].includes(templateId)) return 'place_direction';
  if (['43', '45', '47', '48', '51'].includes(templateId)) return 'exit_direction';
  return 'road_guide';
}

export const mapDirectionSignAssetSchema = z.object({
  id: idSchema,
  title: titleSchema,
  kind: mapSignageKindSchema,
  imageUrl: imageUrlSchema,
  pixelWidth: z.number().int().min(64).max(8192),
  pixelHeight: z.number().int().min(32).max(8192),
  sha256: hashSchema,
  status: statusSchema,
  createdAt: z.string().datetime(),
  createdBy: idSchema,
  updatedAt: z.string().datetime(),
  updatedBy: idSchema,
}) satisfies z.ZodType<MapDirectionSignAsset>;

const mapDirectionSignPlacementBaseSchema = z.object({
  id: idSchema,
  title: titleSchema,
  assetId: idSchema,
  backAssetId: idSchema.optional(),
  source: mapSignageSourceSchema.optional(),
  worldId: worldIdSchema,
  x: coordinateSchema,
  z: coordinateSchema,
  y: z.number().finite().min(-4096).max(4096),
  groundY: z.number().finite().min(-4096).max(4096),
  yawDegrees: z.number().finite().min(0).max(359.999999),
  widthBlocks: z.number().finite().min(0.5).max(200),
  heightBlocks: z.number().finite().min(0.25).max(100),
  mountKind: z.enum(['wall', 'pole', 'cantilever', 'gantry', 'unknown']),
  markerId: idSchema.optional(),
  junctionId: idSchema.optional(),
  approachId: idSchema.optional(),
  status: statusSchema,
  createdAt: z.string().datetime(),
  createdBy: idSchema,
  updatedAt: z.string().datetime(),
  updatedBy: idSchema,
});

export const mapDirectionSignPlacementSchema = mapDirectionSignPlacementBaseSchema
  .refine((value) => !value.approachId || Boolean(value.junctionId), {
    path: ['junctionId'],
    message: '方向标志关联进口时必须同时指定路口 ID',
  })
  .refine((value) => value.y >= value.groundY, {
    path: ['y'],
    message: '标志中心高度不能低于地面高度',
  }) satisfies z.ZodType<MapDirectionSignPlacement>;

const roadLaneMovementSchema = z.enum([
  'left',
  'straight',
  'right',
  'uturn',
  'merge_left',
  'merge_right',
]);

export const mapRoadLaneDefinitionSchema = z.object({
  id: idSchema,
  movements: z.array(roadLaneMovementSchema).min(1).max(6),
  destinationLabels: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
});

export const mapJunctionApproachSchema = z
  .object({
    id: idSchema,
    roadMarkerId: idSchema,
    roadShapeId: idSchema.optional(),
    /** Heading toward the junction, clockwise from north. */
    headingDegrees: z.number().finite().min(0).max(359.999999),
    lanesPending: z.boolean().optional(),
    /** Drivers' left-to-right lane order. Only an explicitly unsurveyed approach may be empty. */
    lanes: z.array(mapRoadLaneDefinitionSchema).max(16),
  })
  .refine((a) => (a.lanesPending ? a.lanes.length === 0 : a.lanes.length > 0), {
    path: ['lanes'],
    message: '请登记实际车道，或将空的车道分布标为待核实',
  }) satisfies z.ZodType<MapRoadJunction['approaches'][number]>;

export const mapRoadJunctionSchema = z.object({
  id: idSchema,
  title: titleSchema,
  worldId: worldIdSchema,
  x: coordinateSchema,
  z: coordinateSchema,
  groundY: z.number().finite().min(-4096).max(4096).optional(),
  approaches: z.array(mapJunctionApproachSchema).min(1).max(8),
  status: statusSchema,
  createdAt: z.string().datetime(),
  createdBy: idSchema,
  updatedAt: z.string().datetime(),
  updatedBy: idSchema,
}) satisfies z.ZodType<MapRoadJunction>;

export const mapSignageSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  updatedAt: z.string().datetime().optional(),
  updatedBy: idSchema.optional(),
  assets: z.array(mapDirectionSignAssetSchema).max(10_000),
  placements: z.array(mapDirectionSignPlacementSchema).max(50_000),
  junctions: z.array(mapRoadJunctionSchema).max(25_000),
}) satisfies z.ZodType<MapSignageSnapshot>;

const editableAssetSchema = mapDirectionSignAssetSchema
  .omit({
    createdAt: true,
    createdBy: true,
    updatedAt: true,
    updatedBy: true,
  })
  .extend({ status: statusSchema.optional() });
const editablePlacementSchema = mapDirectionSignPlacementBaseSchema
  .omit({
    createdAt: true,
    createdBy: true,
    updatedAt: true,
    updatedBy: true,
  })
  .extend({ id: idSchema.optional(), status: statusSchema.optional() })
  .refine((value) => !value.approachId || Boolean(value.junctionId), {
    path: ['junctionId'],
    message: '方向标志关联进口时必须同时指定路口 ID',
  })
  .refine((value) => value.y >= value.groundY, {
    path: ['y'],
    message: '标志中心高度不能低于地面高度',
  });
const editableJunctionSchema = mapRoadJunctionSchema
  .omit({
    createdAt: true,
    createdBy: true,
    updatedAt: true,
    updatedBy: true,
  })
  .extend({ id: idSchema.optional(), status: statusSchema.optional() });

export const mapSignageUpdateSchema = z.object({
  baseRevision: z.number().int().nonnegative(),
  assets: z.array(editableAssetSchema).max(10_000),
  placements: z.array(editablePlacementSchema).max(50_000),
  junctions: z.array(editableJunctionSchema).max(25_000),
});
export type MapSignageUpdateInput = z.infer<typeof mapSignageUpdateSchema>;

export const mapSignageAssetUploadSchema = z.object({
  title: titleSchema,
  kind: mapSignageKindSchema,
});
