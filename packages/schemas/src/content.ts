import { z } from 'zod';
import { isIiiaRating, normalizeIiiaRating, type IiiaRating } from '@yct/contracts';
import {
  idSchema,
  isoDateTimeSchema,
  markdownSchema,
  nonEmptyTextSchema,
  urlSchema,
} from './common';

export const contentRevisionStatusSchema = z.enum([
  'draft',
  'pending_review',
  'approved',
  'rejected',
  'published',
  'archived',
]);

export const contentAssetStatusSchema = z.enum([
  'pending_review',
  'approved',
  'rejected',
  'archived',
]);
export const contentAssetKindSchema = z.enum(['image', 'attachment']);
export const contentPublishModeSchema = z.enum(['immediate', 'scheduled']);

/**
 * 运营内容元数据中的可选自评指数。接受 IIIA4、4、IIIA-4 等输入并统一为规范标签；
 * 空字符串和 null 按未填写处理，非法档位直接拒绝。
 */
export const iiiaRatingSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (typeof value === 'string') {
      if (value.trim() === '') {
        return undefined;
      }
      // 非法档位保留原值交给 custom 拒绝，不能归一化成 undefined 后被当作“未填写”。
      return normalizeIiiaRating(value) ?? value;
    }
    return value;
  },
  z
    .custom<IiiaRating>((value) => isIiiaRating(value), {
      message: 'AI 参与指数必须是有效的 IIIA 档位，例如 IIIA4、IIIA13 或 IIIA4*。',
    })
    .optional(),
);

export const contentRevisionDraftSchema = z.object({
  title: nonEmptyTextSchema,
  categoryId: idSchema,
  markdown: markdownSchema,
  assetIds: z.array(idSchema).max(80).default([]),
  scheduledAt: isoDateTimeSchema.optional(),
});

export const contentReviewDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(500).optional(),
});

export const contentAssetBatchReviewSchema = contentReviewDecisionSchema.extend({
  assetIds: z
    .array(idSchema)
    .min(1)
    .max(100)
    .transform((ids) => [...new Set(ids)]),
});

export const contentPublishRequestSchema = z
  .object({
    mode: contentPublishModeSchema,
    scheduledAt: isoDateTimeSchema.optional(),
    /** 定时发布时是否在发布前展示倒计时入口；立即发布时服务端会强制关闭。 */
    showEarlyEntry: z.boolean().optional(),
  })
  .refine((value) => value.mode === 'immediate' || Boolean(value.scheduledAt), {
    message: '定时发布必须提供 scheduledAt',
    path: ['scheduledAt'],
  });

export const contentAssetUploadSchema = z.object({
  kind: contentAssetKindSchema,
  fileName: nonEmptyTextSchema,
  mimeType: z.string().trim().min(1).max(120),
  sizeBytes: z
    .number()
    .int()
    .positive()
    .max(20 * 1024 * 1024),
  url: urlSchema,
  sourceUrl: urlSchema.optional(),
});

export type ContentRevisionDraftInput = z.infer<typeof contentRevisionDraftSchema>;
export type ContentReviewDecisionInput = z.infer<typeof contentReviewDecisionSchema>;
export type ContentPublishRequestInput = z.infer<typeof contentPublishRequestSchema>;
export type ContentAssetUploadInput = z.infer<typeof contentAssetUploadSchema>;
