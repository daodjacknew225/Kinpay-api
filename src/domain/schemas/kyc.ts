import { z } from 'zod';
import {
  ID_TYPES,
  KYC_CHECKLIST_ITEMS,
  KYC_DOCUMENT_KINDS,
  KYC_DOCUMENT_TYPES,
  KYC_PROFILES,
  KYC_REASONS,
  KYC_STATUSES,
} from '../enums';
import { birthDateSchema } from './accounts';
import { pageSchema, pageSizeSchema } from './common';

export const listKycQuerySchema = z.object({
  type: z.enum(KYC_PROFILES).optional(),
  status: z.enum(KYC_STATUSES).default('PENDING'),
  page: pageSchema,
  pageSize: pageSizeSchema,
});
export type ListKycQuery = z.infer<typeof listKycQuerySchema>;

export const kycChecklistSchema = z.object(
  Object.fromEntries(KYC_CHECKLIST_ITEMS.map((k) => [k, z.boolean().default(false)])) as Record<
    (typeof KYC_CHECKLIST_ITEMS)[number],
    z.ZodDefault<z.ZodBoolean>
  >,
);

/** Validation : tous les points de contrôle doivent être cochés (vérifié par l'API). */
export const approveKycSchema = z.object({ checklist: kycChecklistSchema });
export type ApproveKycInput = z.infer<typeof approveKycSchema>;

/** Refus ou demande de complément : motif obligatoire (SPECS, règle 5). */
export const decideKycSchema = z.object({
  reason: z.enum(KYC_REASONS, { error: 'Choisissez un motif.' }),
  checklist: kycChecklistSchema.optional(),
});
export type DecideKycInput = z.infer<typeof decideKycSchema>;

/** Photo d'un document, en base64 (sans le préfixe « data: »). */
const documentSchema = z.object({
  kind: z.enum(KYC_DOCUMENT_KINDS, { error: 'Type de document inconnu.' }),
  mimeType: z.enum(KYC_DOCUMENT_TYPES, {
    error: 'Format non pris en charge : JPEG, PNG ou WebP.',
  }),
  data: z.string().min(1).max(5_000_000, 'Document trop lourd : 3 Mo au plus.'),
});

/**
 * Dépôt d'un dossier par l'équipe (D36), ex. au guichet : niveau demandé, pièce d'identité,
 * photos. Un complément remplace les documents fournis du dossier en attente de complément.
 */
export const submitKycSchema = z.object({
  requestedLevel: z.union([z.literal(1), z.literal(2)], { error: 'Niveau demandé : 1 ou 2.' }),
  idType: z.enum(ID_TYPES, { error: 'Choisissez le type de pièce.' }),
  idNumber: z
    .string({ error: 'Le numéro de pièce est obligatoire.' })
    .trim()
    .transform((v) => v.replace(/[\s-]/g, '').toUpperCase())
    .pipe(z.string().regex(/^[A-Z0-9]{4,30}$/, 'Numéro de pièce : 4 à 30 lettres ou chiffres.')),
  documents: z
    .array(documentSchema)
    .min(1, 'Ajoutez les photos du dossier.')
    .max(KYC_DOCUMENT_KINDS.length)
    .refine((docs) => new Set(docs.map((d) => d.kind)).size === docs.length, {
      message: 'Un document apparaît deux fois.',
    }),
});
export type SubmitKycInput = z.infer<typeof submitKycSchema>;

/**
 * Espace web : dépôt par le titulaire lui-même (D52). Mêmes pièces que la console ; la date de
 * naissance est demandée quand le compte n'en a pas (inscription en ligne).
 */
export const spaceSubmitKycSchema = submitKycSchema.extend({ birthDate: birthDateSchema });
export type SpaceSubmitKycInput = z.infer<typeof spaceSubmitKycSchema>;
