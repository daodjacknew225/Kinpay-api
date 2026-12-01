import { z } from 'zod';
import { PERMISSION_ACTIONS, SCREENS } from '../permissions';
import { emailSchema, personNameSchema, uuidSchema } from './common';

export const createRoleSchema = z.object({
  name: z
    .string({ error: 'Le nom du rôle est obligatoire.' })
    .trim()
    .min(2, 'Le nom du rôle doit contenir au moins 2 caractères.')
    .max(60, 'Le nom du rôle ne doit pas dépasser 60 caractères.'),
  description: z
    .string()
    .trim()
    .max(200, 'La description ne doit pas dépasser 200 caractères.')
    .optional(),
});
export type CreateRoleInput = z.infer<typeof createRoleSchema>;

export const permissionRefSchema = z.object({
  screen: z.enum(SCREENS),
  action: z.enum(PERMISSION_ACTIONS),
});

export const updateRolePermissionsSchema = z.object({
  permissions: z.array(permissionRefSchema).max(SCREENS.length * PERMISSION_ACTIONS.length),
});
export type UpdateRolePermissionsInput = z.infer<typeof updateRolePermissionsSchema>;

export const inviteAdminSchema = z.object({
  firstName: personNameSchema,
  lastName: personNameSchema,
  email: emailSchema,
  roleId: uuidSchema,
});
export type InviteAdminInput = z.infer<typeof inviteAdminSchema>;

export const updateAdminSchema = z
  .object({
    firstName: personNameSchema.optional(),
    lastName: personNameSchema.optional(),
    status: z.enum(['ACTIVE', 'DISABLED']).optional(),
    roleId: uuidSchema.optional(),
  })
  .refine((v) => Object.values(v).some((value) => value !== undefined), {
    message: 'Indiquez au moins un changement (prénom, nom, rôle ou statut).',
  });
export type UpdateAdminInput = z.infer<typeof updateAdminSchema>;

export const listAdminsQuerySchema = z.object({
  roleId: uuidSchema.optional(),
  status: z.enum(['ACTIVE', 'INVITED', 'DISABLED']).optional(),
  /** Recherche sur le prénom, le nom ou l'e-mail. */
  q: z.string().trim().max(100).optional(),
});
export type ListAdminsQuery = z.infer<typeof listAdminsQuerySchema>;
