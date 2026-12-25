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

export const mapDirectionSignAssetSchema = z.object({
  id: idSchema,
  title: titleSchema,
  kind: z.enum(['place_direction', 'exit_direction']),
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

export const mapJunctionApproachSchema = z.object({
  id: idSchema,
  roadMarkerId: idSchema,
  roadShapeId: idSchema.optional(),
  /** Heading toward the junction, clockwise from north. */
  headingDegrees: z.number().finite().min(0).max(359.999999),
  /** Drivers' left-to-right lane order. */
  lanes: z.array(mapRoadLaneDefinitionSchema).min(1).max(16),
}) satisfies z.ZodType<MapRoadJunction['approaches'][number]>;

export const mapRoadJunctionSchema = z.object({
  id: idSchema,
  title: titleSchema,
  worldId: worldIdSchema,
  x: coordinateSchema,
  z: coordinateSchema,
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
  .extend({ id: idSchema.optional(), status: statusSchema.optional() });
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
  kind: z.enum(['place_direction', 'exit_direction']),
});
