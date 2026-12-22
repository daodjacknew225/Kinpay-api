import { z } from 'zod';
import { ACCOUNT_STATUSES, ACCOUNT_TYPES } from '../enums';
import { normalizePhone } from '../format';
import { emailSchema, pageSchema, pageSizeSchema, personNameSchema } from './common';

/** Champ texte facultatif : une chaîne vide vaut « non renseigné ». */
function optionalText(max: number, label: string) {
  return z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().max(max, `${label} : ${max} caractères au maximum.`).optional(),
  );
}

/** Numéro congolais : saisi librement (« 081 234 5678 », « +243812345678 »), stocké en E.164. */
export const phoneSchema = z
  .string({ error: 'Le numéro de téléphone est obligatoire.' })
  .transform(normalizePhone)
  .pipe(
    z
      .string()
      .regex(
        /^\+243[89]\d{8}$/,
        'Numéro invalide : 9 chiffres après +243, commençant par 8 ou 9 (ex. +243 81 234 5678).',
      ),
  );

/** Périodes du filtre « Inscrit depuis », en jours. */
export const ACCOUNT_SINCE_DAYS = ['7', '30'] as const;

export const listAccountsQuerySchema = z.object({
  type: z.enum(ACCOUNT_TYPES).default('CLIENT'),
  status: z.enum(ACCOUNT_STATUSES).optional(),
  kycLevel: z.coerce.number().int().min(0).max(2).optional(),
  since: z.enum(ACCOUNT_SINCE_DAYS).optional(),
  /** Recherche sur le nom, la raison sociale, le téléphone ou l'e-mail. */
  q: z.string().trim().max(100).optional(),
  page: pageSchema,
  pageSize: pageSizeSchema,
});
export type ListAccountsQuery = z.infer<typeof listAccountsQuerySchema>;

export const birthDateSchema = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.iso
    .date({ error: 'Date de naissance invalide (format AAAA-MM-JJ).' })
    .refine((v) => v >= '1900-01-01' && new Date(v) < new Date(), {
      message: 'Date de naissance invalide.',
    })
    .optional(),
);

export const createAccountSchema = z
  .object({
    type: z.enum(ACCOUNT_TYPES, { error: 'Choisissez le type de compte.' }),
    firstName: z.preprocess((v) => (v === '' ? undefined : v), personNameSchema.optional()),
    lastName: z.preprocess((v) => (v === '' ? undefined : v), personNameSchema.optional()),
    businessName: optionalText(120, 'Raison sociale'),
    phone: phoneSchema,
    email: z.preprocess((v) => (v === '' ? undefined : v), emailSchema.optional()),
    birthDate: birthDateSchema,
    address: optionalText(255, 'Adresse'),
    commune: optionalText(80, 'Commune'),
    city: optionalText(80, 'Ville'),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'MERCHANT') {
      if (!v.businessName)
        ctx.addIssue({
          code: 'custom',
          path: ['businessName'],
          message: 'La raison sociale est obligatoire.',
        });
      return;
    }
    for (const key of ['firstName', 'lastName'] as const) {
      if (!v[key])
        ctx.addIssue({ code: 'custom', path: [key], message: 'Ce champ est obligatoire.' });
    }
  });
export type CreateAccountInput = z.infer<typeof createAccountSchema>;

export const blockAccountSchema = z.object({
  reason: z
    .string({ error: 'Indiquez le motif du blocage.' })
    .trim()
    .min(5, 'Indiquez le motif du blocage (5 caractères au moins).')
    .max(500, 'Le motif ne doit pas dépasser 500 caractères.'),
});
export type BlockAccountInput = z.infer<typeof blockAccountSchema>;

/** Déblocage et réinitialisation du PIN : commentaire facultatif, repris dans le journal. */
export const accountActionCommentSchema = z.object({
  reason: optionalText(500, 'Le commentaire'),
});
export type AccountActionCommentInput = z.infer<typeof accountActionCommentSchema>;

export const createNoteSchema = z.object({
  body: z
    .string({ error: 'La note est vide.' })
    .trim()
    .min(1, 'La note est vide.')
    .max(2000, 'La note ne doit pas dépasser 2 000 caractères.'),
});
export type CreateNoteInput = z.infer<typeof createNoteSchema>;
