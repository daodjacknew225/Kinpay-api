import { z } from 'zod';
import { AUDIT_TYPES } from '../enums';
import { pageSchema, pageSizeSchema, uuidSchema } from './common';

const isoDate = z.iso.datetime({ offset: true, error: 'Date invalide (format ISO 8601 attendu).' });

export const auditQuerySchema = z
  .object({
    adminId: uuidSchema.optional(),
    type: z.enum(AUDIT_TYPES).optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    page: pageSchema,
    pageSize: pageSizeSchema,
  })
  .refine((v) => !v.from || !v.to || new Date(v.from) <= new Date(v.to), {
    message: 'La date de début doit précéder la date de fin.',
    path: ['from'],
  });
export type AuditQuery = z.infer<typeof auditQuerySchema>;
