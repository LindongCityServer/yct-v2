import { z } from 'zod';
import { idSchema } from './common';

export const adminMembershipUpdateSchema = z.object({
  ldpassUserId: idSchema,
  role: z.enum(['admin', 'super_admin']),
  status: z.enum(['active', 'suspended']),
});

export type AdminMembershipUpdateInput = z.infer<typeof adminMembershipUpdateSchema>;

export const adminApiTokenCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** 0 或省略 = 永不过期；最多 3650 天。 */
  expiresInDays: z
    .union([z.number().int().min(0).max(3650), z.null()])
    .optional()
    .transform((value) => (value === null ? 0 : value)),
  /** 超级管理员可以为其他管理员创建 Token；普通管理员只能为自己创建。 */
  ownerLdpassUserId: z.string().trim().min(1).max(160).optional(),
});

export type AdminApiTokenCreateInput = z.infer<typeof adminApiTokenCreateSchema>;
