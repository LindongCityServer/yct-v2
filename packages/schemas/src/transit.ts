import { z } from 'zod';
import { optionalHttpUrlSchema } from './common';
import { idSchema } from './common';

const transitModeSchema = z.enum(['metro', 'tram', 'bus', 'coach', 'ferry', 'railway', 'custom']);
const ticketableServiceKindSchema = z.enum(['coach', 'ferry', 'flight', 'railway', 'custom']);
const travelTripAvailabilitySchema = z.enum([
  'query_only',
  'booking_reference',
  'ticketing_unavailable',
  'not_connected',
]);
const colorHexSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const materialSymbolNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9_]+$/);
const stationSourceIdSchema = z.string().trim().min(1).max(120);
const transitLineStopLocationRefSchema = z.object({
  scope: z.enum(['both', 'up', 'down']),
  markerId: z.string().trim().min(1).max(220),
  label: z.string().trim().min(1).max(160),
  categoryId: z.string().trim().min(1).max(80).optional(),
});
const transitLineSegmentPathSchema = z
  .object({
    fromStationSourceId: stationSourceIdSchema,
    toStationSourceId: stationSourceIdSchema,
    mode: z.enum(['straight', 'road']),
    operationStatus: z.enum(['operating', 'planned', 'closed']).default('operating'),
    travelMinutes: z
      .number()
      .finite()
      .positive()
      .max(24 * 60)
      .optional(),
    waypoints: z
      .array(
        z.object({
          x: z.number().finite(),
          z: z.number().finite(),
          direction: z.enum(['both', 'up', 'down']).optional(),
          boundPoiMarkerId: z.string().trim().min(1).max(220).optional(),
          boundPoiLabel: z.string().trim().min(1).max(160).optional(),
        }),
      )
      .max(256),
    note: z.string().trim().max(120).optional(),
  })
  .superRefine((path, context) => {
    if (
      path.mode === 'road' &&
      path.waypoints.length === 0 &&
      path.operationStatus === 'operating'
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: '沿道路走行的站间路径至少需要 1 个途径点。',
        path: ['waypoints'],
      });
    }
  });

const transitLineRouteNodeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('station'),
    stationSourceId: stationSourceIdSchema,
    direction: z.enum(['both', 'up', 'down']).default('both'),
  }),
  z.object({
    kind: z.literal('waypoint'),
    x: z.number().finite(),
    z: z.number().finite(),
    direction: z.enum(['both', 'up', 'down']).default('both'),
    boundPoiMarkerId: z.string().trim().min(1).max(220).optional(),
    boundPoiLabel: z.string().trim().min(1).max(160).optional(),
  }),
]);

const transitVisualStationDraftSchema = z.object({
  clientId: z.string().trim().min(1).max(80),
  createPoi: z.boolean().optional(),
  name: z.string().trim().min(1).max(120),
  x: z.number().finite(),
  z: z.number().finite(),
  operationStatus: z.enum(['operating', 'planned', 'closed']).optional(),
  boundPoiMarkerId: z.string().trim().min(1).max(220).optional(),
  boundPoiLabel: z.string().trim().min(1).max(160).optional(),
  boundPoiCategoryId: z.string().trim().min(1).max(80).optional(),
  boundPoiRefs: z
    .array(
      z.object({
        markerId: z.string().trim().min(1).max(220),
        label: z.string().trim().min(1).max(160),
        categoryId: z.string().trim().max(80).optional(),
      }),
    )
    .max(12)
    .optional(),
});

const transitDepartureScheduleRuleSchema = z.object({
  sourceText: z.string().trim().min(1).max(80),
  startTime: z
    .string()
    .trim()
    .regex(/^\d{2}:\d{2}$/),
  intervalMinutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .optional(),
  additionalDepartures: z.number().int().min(1).max(512).optional(),
});

const transitStationFacilitySchema = z.object({
  type: z.string().trim().min(1).max(80),
  location: z
    .number()
    .finite()
    .refine((value) => Number.isInteger(value * 4), '设施位置必须精确到四分之一车厢')
    .optional(),
  floor: z.string().trim().max(40).optional(),
  endFloor: z.string().trim().max(40).optional(),
  direction: z.string().trim().max(80).optional(),
  oneWay: z.string().trim().max(40).optional(),
  orientation: z.string().trim().max(80).optional(),
});

export const transitDataImportSchema = z.object({
  sourceProviderId: idSchema.default('legacy-yct'),
});

export const transitDataReviewDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(500).optional(),
});

export const transitItemApprovalActionSchema = z.object({
  action: z.enum(['submit', 'approve', 'reject', 'publish', 'archive']),
  reason: z.string().trim().max(500).optional(),
});

export const transitLineApprovalActionSchema = z.union([
  transitItemApprovalActionSchema,
  z.object({
    action: z.literal('approve_publish'),
    expectedPoiIds: z.array(idSchema).max(256),
  }),
]);

export const transitModeProfileSchema = z.object({
  mode: transitModeSchema,
  label: z.string().trim().min(1).max(40),
  color: colorHexSchema,
  icon: materialSymbolNameSchema,
  sortOrder: z.number().int().min(0).max(999),
  enabled: z.boolean().default(true),
  showPlannedSegments: z.boolean().default(false),
});

export const transitModeProfileUpdateSchema = z.object({
  modes: z.array(transitModeProfileSchema).min(1).max(16),
});

export const transitTripLabelPoolSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(40),
  labels: z.array(z.string().trim().min(1).max(40)).max(2000),
  ruleText: z.string().trim().max(120).optional(),
  maxConsecutiveTrips: z.number().int().min(0).max(999).optional(),
  maxContinuousWorkMinutes: z
    .number()
    .int()
    .min(0)
    .max(24 * 60)
    .optional(),
  mandatoryRestMinutes: z
    .number()
    .int()
    .min(0)
    .max(24 * 60)
    .optional(),
});

export const transitTripLabelPoolsUpdateSchema = z.object({
  pools: z.array(transitTripLabelPoolSchema).max(64),
});

const transitTripLabelSelectionSchema = z.object({
  poolIds: z.array(idSchema).max(16),
  mode: z.enum(['sequential', 'random']),
});

export const travelScheduleServiceProfileSchema = z.object({
  kind: ticketableServiceKindSchema,
  label: z.string().trim().min(1).max(40),
  color: colorHexSchema,
  icon: materialSymbolNameSchema,
  sortOrder: z.number().int().min(0).max(999),
  enabled: z.boolean().default(true),
});

export const travelScheduleServiceProfileUpdateSchema = z.object({
  services: z.array(travelScheduleServiceProfileSchema).min(1).max(16),
});

export const travelScheduleRevisionImportSchema = z.object({
  sourceProviderId: idSchema.default('runtime-travel-schedules'),
});

export const transitLineDirectionLabelsSchema = z.object({
  down: z.string().trim().max(40).optional(),
  up: z.string().trim().max(40).optional(),
});

export const transitLineDraftSchema = z.object({
  clientMutationId: z.string().trim().min(1).max(80).optional(),
  mode: transitModeSchema,
  name: z.string().trim().min(1).max(120),
  operationStatus: z.enum(['operating', 'planned', 'closed']).default('operating'),
  color: colorHexSchema.optional(),
  maxCarCount: z.number().int().min(1).max(64).optional(),
  routeMode: z.enum(['straight', 'road']).optional(),
  routeNodes: z.array(transitLineRouteNodeSchema).min(2).max(512).optional(),
  stationSourceIds: z.array(stationSourceIdSchema).min(2).max(256),
  oneWayStops: z
    .array(
      z.object({
        stationSourceId: stationSourceIdSchema,
        oneWay: z.enum(['up', 'down']).nullable().optional(),
      }),
    )
    .max(256)
    .optional(),
  stopDirections: z
    .array(
      z.object({
        stationSourceId: stationSourceIdSchema,
        down: z.boolean().default(true),
        up: z.boolean().default(true),
      }),
    )
    .max(256)
    .optional(),
  stopLocationRefs: z
    .array(
      z.object({
        stationSourceId: stationSourceIdSchema,
        refs: z.array(transitLineStopLocationRefSchema).max(12),
      }),
    )
    .max(256)
    .optional(),
  segmentPaths: z.array(transitLineSegmentPathSchema).max(255).optional(),
  operator: z.string().trim().max(120).optional(),
  operatorUrl: optionalHttpUrlSchema,
  directionLabels: transitLineDirectionLabelsSchema.optional(),
  fare: z.string().trim().max(80).optional(),
  firstBus: z.string().trim().max(40).optional(),
  lastBus: z.string().trim().max(40).optional(),
  departureTimes: z.array(z.string().trim().min(1).max(40)).optional(),
  departureRules: z.array(transitDepartureScheduleRuleSchema).optional(),
  departureTimesByDirection: z
    .object({
      down: z.array(z.string().trim().min(1).max(40)).optional(),
      up: z.array(z.string().trim().min(1).max(40)).optional(),
    })
    .optional(),
  departureRulesByDirection: z
    .object({
      down: z.array(transitDepartureScheduleRuleSchema).optional(),
      up: z.array(transitDepartureScheduleRuleSchema).optional(),
    })
    .optional(),
  tripLabelConfigByDirection: z
    .object({
      down: transitTripLabelSelectionSchema.optional(),
      up: transitTripLabelSelectionSchema.optional(),
    })
    .optional(),
  tripLabelsByDirection: z
    .object({
      down: z
        .record(z.string().regex(/^\d{1,2}:\d{2}$/u), z.string().trim().min(1).max(40))
        .optional(),
      up: z
        .record(z.string().regex(/^\d{1,2}:\d{2}$/u), z.string().trim().min(1).max(40))
        .optional(),
    })
    .optional(),
  specialTripsByDirection: z
    .object({
      down: z
        .record(
          z.string().regex(/^\d{1,2}:\d{2}$/u),
          z.object({
            serviceNature: z.string().trim().max(20).optional(),
            routeNote: z.string().trim().max(200).optional(),
            stationNames: z.array(z.string().trim().min(1).max(80)).min(2).max(80).optional(),
          }),
        )
        .optional(),
      up: z
        .record(
          z.string().regex(/^\d{1,2}:\d{2}$/u),
          z.object({
            serviceNature: z.string().trim().max(20).optional(),
            routeNote: z.string().trim().max(200).optional(),
            stationNames: z.array(z.string().trim().min(1).max(80)).min(2).max(80).optional(),
          }),
        )
        .optional(),
    })
    .optional(),
  operatingDateRule: z.string().trim().max(240).optional(),
  bookingUrl: z.string().trim().max(500).optional(),
  stationDrafts: z.array(transitVisualStationDraftSchema).max(128).optional(),
  stationUpdates: z
    .array(
      transitVisualStationDraftSchema
        .pick({
          x: true,
          z: true,
          operationStatus: true,
          boundPoiRefs: true,
        })
        .extend({ stationSourceId: stationSourceIdSchema }),
    )
    .max(256)
    .optional(),
});

const travelOperatingDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期需为 YYYY-MM-DD（Asia/Shanghai）')
  .refine(isRealCalendarDate, '日期不存在，请检查年月日');

const travelOperatingPatternSchema = z.enum(['WORKDAY', 'WEEKEND', 'HOLIDAY', 'MAKEUP_WORKDAY']);

const travelOperatingBufferDaySchema = z
  .object({
    from: travelOperatingDateSchema,
    to: travelOperatingDateSchema.optional(),
    mode: z.enum(['closed', 'holiday']),
    anchor: z.string().trim().max(120).optional(),
  })
  .refine((value) => !value.to || value.from <= value.to, '结束日期不能早于开始日期。');

const travelOperatingOverrideSchema = z
  .object({
    date: travelOperatingDateSchema.optional(),
    from: travelOperatingDateSchema.optional(),
    to: travelOperatingDateSchema.optional(),
    mode: z.enum(['open', 'closed']),
  })
  .refine((value) => Boolean(value.date) !== Boolean(value.from), '请选择单日或日期区间中的一种。')
  .refine((value) => !value.date || !value.to, '单日指定不能再填写结束日期。')
  .refine(
    (value) => !value.to || (value.from && value.from <= value.to),
    '结束日期不能早于开始日期。',
  );

export const travelOperatingCalendarSchema = z
  .object({
    version: z.literal(1),
    patterns: z
      .array(travelOperatingPatternSchema)
      .min(1)
      .max(4)
      .refine((patterns) => new Set(patterns).size === patterns.length, '运营日类型不能重复。'),
    bufferDays: z.array(travelOperatingBufferDaySchema).max(60).optional(),
    overrides: z.array(travelOperatingOverrideSchema).max(60).optional(),
    updatedAt: z.string().trim().max(40).optional(),
  })
  .superRefine((calendar, ctx) => {
    const modesByDate = new Map<string, 'open' | 'closed'>();
    const conflicts = new Set<string>();

    const record = (date: string, mode: 'open' | 'closed') => {
      const previous = modesByDate.get(date);
      if (previous && previous !== mode) {
        conflicts.add(date);
        return;
      }

      modesByDate.set(date, mode);
    };

    for (const bufferDay of calendar.bufferDays ?? []) {
      for (const date of expandOperatingDateRange(bufferDay.from, bufferDay.to)) {
        record(date, bufferDay.mode === 'closed' ? 'closed' : 'open');
      }
    }

    for (const override of calendar.overrides ?? []) {
      if (override.date) {
        record(override.date, override.mode);
        continue;
      }

      for (const date of expandOperatingDateRange(override.from, override.to)) {
        record(date, override.mode);
      }
    }

    for (const date of conflicts) {
      ctx.addIssue({
        code: 'custom',
        path: ['overrides'],
        message: `${date} 同时被设为营业和停运，请保留一条。`,
      });
    }
  });

export const travelScheduleTripUpdateSchema = z.object({
  tripCode: z.string().trim().max(80).optional(),
  serviceKind: ticketableServiceKindSchema.optional(),
  serviceNature: z.string().trim().max(20).optional(),
  departureTime: z.string().trim().min(1).max(40).optional(),
  arrivalTime: z.string().trim().max(40).optional(),
  arrivalDayOffset: z.number().int().min(0).max(7).optional(),
  lineName: z.string().trim().min(1).max(120).optional(),
  routeNote: z.string().trim().max(200).optional(),
  stationNames: z.array(z.string().trim().min(1).max(80)).min(1).max(80).optional(),
  stopTimes: z
    .array(
      z.object({
        stationName: z.string().trim().min(1).max(80),
        isStop: z.boolean(),
        arrivalTime: z.string().trim().max(40).optional(),
        departureTime: z.string().trim().max(40).optional(),
        arrivalDayOffset: z.number().int().min(0).max(7).optional(),
        departureDayOffset: z.number().int().min(0).max(7).optional(),
        dwellMinutes: z
          .number()
          .int()
          .min(0)
          .max(24 * 60)
          .optional(),
      }),
    )
    .min(1)
    .max(80)
    .optional(),
  timingSource: z.enum(['manual', 'road_segment']).optional(),
  originStationName: z.string().trim().max(80).optional(),
  destinationStationName: z.string().trim().max(80).optional(),
  fareText: z.string().trim().max(80).optional(),
  operator: z.string().trim().max(80).optional(),
  bookingUrl: z.string().trim().max(500).optional(),
  runtimeText: z.string().trim().max(120).optional(),
  gateText: z.string().trim().max(80).optional(),
  vehicleTypeText: z.string().trim().max(80).optional(),
  vehicleModelText: z.string().trim().max(80).optional(),
  operatingDays: z.array(z.string().trim().min(1).max(40)).max(31).optional(),
  operatingCalendar: travelOperatingCalendarSchema.nullable().optional(),
  availability: travelTripAvailabilitySchema.optional(),
  sourcePath: z.string().trim().max(240).optional(),
});

export const travelScheduleTripDraftSchema = travelScheduleTripUpdateSchema.extend({
  serviceKind: ticketableServiceKindSchema,
  departureTime: z.string().trim().min(1).max(40),
  lineName: z.string().trim().min(1).max(120),
  stationNames: z.array(z.string().trim().min(1).max(80)).min(1).max(80),
  availability: travelTripAvailabilitySchema.default('ticketing_unavailable'),
});

export const travelScheduleTripBatchMutationSchema = z.object({
  updates: z
    .array(
      z.object({
        tripInstanceId: z.string().trim().min(1).max(120),
        patch: travelScheduleTripUpdateSchema,
      }),
    )
    .max(500)
    .optional(),
  // 工作台一次提交整条线路的新增班次，单方向全天可达 100+ 班，
  // 200 条会挡住双向同时追加的常规排班，这里放宽到 1000 条。
  creates: z.array(travelScheduleTripDraftSchema).max(1000).optional(),
});

export const travelScheduleTripBatchApprovalSchema = z.object({
  tripInstanceIds: z.array(z.string().trim().min(1).max(120)).min(1).max(500),
  action: z.enum(['submit', 'approve', 'reject', 'publish', 'archive']),
  reason: z.string().trim().max(240).optional(),
});

export const transitLineBatchApprovalSchema = z.object({
  lineSourceIds: z.array(z.string().trim().min(1).max(160)).min(1).max(500),
  action: z.enum(['submit', 'approve', 'reject', 'publish', 'archive']),
  reason: z.string().trim().max(240).optional(),
});

export const transitStationCoordinateUpdateSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite().optional(),
  z: z.number().finite(),
  operationStatus: z.enum(['operating', 'planned', 'closed']).default('operating'),
  boundPoiRefs: z
    .array(
      z.object({
        markerId: z.string().trim().min(1).max(160),
        label: z.string().trim().min(1).max(120),
        categoryId: z.string().trim().max(80).optional(),
      }),
    )
    .max(12)
    .optional(),
  boundPoiMarkerId: z.string().trim().max(160).optional().nullable(),
  boundPoiLabel: z.string().trim().max(120).optional().nullable(),
});

export const transitStationDetailUpdateSchema = z.object({
  lineSourceId: z.string().trim().min(1).max(120).optional(),
  stationSourceId: z.string().trim().min(1).max(120).optional(),
  overGround: z.boolean().optional(),
  platformSide: z.enum(['left', 'right', 'both', 'none']).optional(),
  layers: z
    .array(
      z.object({
        floor: z.string().trim().min(1).max(40),
        type: z.string().trim().min(1).max(80),
        order: z.number().int().nonnegative().optional(),
      }),
    )
    .max(64),
  facilities: z.array(transitStationFacilitySchema).max(256),
  facilitiesUpwards: z.array(transitStationFacilitySchema).max(256).optional(),
  transfers: z
    .array(
      z.object({
        line: z.string().trim().min(1).max(80),
        floor: z.string().trim().max(40).optional(),
        direction: z.string().trim().max(80).optional(),
        location: z.number().finite().optional(),
        transferDirection: z.enum(['upwards', 'downwards']).optional(),
      }),
    )
    .max(64),
  exits: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(40),
        description: z.string().trim().max(300).optional(),
        floor: z.string().trim().max(40).optional(),
        direction: z.enum(['upwards', 'downwards']).optional(),
        orientation: z.string().trim().max(80).optional(),
        placeMarkerId: z.string().trim().min(1).max(220).optional(),
        roadMarkerIds: z.array(z.string().trim().min(1).max(220)).max(2).optional(),
      }),
    )
    .max(256),
  surroundingStationNames: z.array(z.string().trim().min(1).max(120)).max(80),
  swapExitLayers: z
    .tuple([z.string().trim().min(1).max(40), z.string().trim().min(1).max(40)])
    .optional(),
  flipTemplateForUpwards: z.boolean().optional(),
});

function isRealCalendarDate(value: string): boolean {
  const [yearText, monthText, dayText] = value.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }

  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/** 展开闭区间内的日期；区间倒置或年月日非法时返回空数组。 */
function expandOperatingDateRange(from: string | undefined, to?: string): string[] {
  if (!from || !isRealCalendarDate(from)) {
    return [];
  }

  const start = Date.parse(`${from}T00:00:00Z`);
  const endText = to && to >= from && isRealCalendarDate(to) ? to : from;
  const end = Date.parse(`${endText}T00:00:00Z`);
  const dates: string[] = [];
  for (let value = start; value <= end && dates.length < 366; value += 24 * 60 * 60 * 1000) {
    dates.push(new Date(value).toISOString().slice(0, 10));
  }
  return dates;
}

export const transitLineStationOrderUpdateSchema = z.object({
  stationSourceIds: z.array(z.string().trim().min(1).max(120)).min(2).max(256),
});

export type TransitDataImportInput = z.infer<typeof transitDataImportSchema>;
export type TransitDataReviewDecisionInput = z.infer<typeof transitDataReviewDecisionSchema>;
export type TransitItemApprovalActionInput = z.infer<typeof transitItemApprovalActionSchema>;
export type TransitModeProfileUpdateInput = z.infer<typeof transitModeProfileUpdateSchema>;
export type TravelScheduleServiceProfileUpdateInput = z.infer<
  typeof travelScheduleServiceProfileUpdateSchema
>;
export type TravelScheduleRevisionImportInput = z.infer<typeof travelScheduleRevisionImportSchema>;
export type TransitLineDraftInput = z.infer<typeof transitLineDraftSchema>;
export type TravelScheduleTripDraftInput = z.infer<typeof travelScheduleTripDraftSchema>;
export type TravelScheduleTripUpdateInput = z.infer<typeof travelScheduleTripUpdateSchema>;
export type TransitStationCoordinateUpdateInput = z.infer<
  typeof transitStationCoordinateUpdateSchema
>;
export type TransitStationDetailUpdateInput = z.infer<typeof transitStationDetailUpdateSchema>;
export type TransitLineStationOrderUpdateInput = z.infer<
  typeof transitLineStationOrderUpdateSchema
>;
