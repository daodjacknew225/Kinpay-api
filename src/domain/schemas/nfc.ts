import { z } from 'zod';
import { NFC_CHIP_ACTION_KEYS, NFC_CHIP_STATUSES, NFC_TRANSACTION_STATUSES } from '../enums';
import type { NfcChipAction } from '../enums';
import { normalizeNfcUid } from '../format';
import { pageSchema, pageSizeSchema, uuidSchema } from './common';

/** UID d'une puce : 4, 7 ou 10 octets en hexadécimal (séparateurs « : », « - », espaces acceptés). */
export const nfcUidSchema = z
  .string({ error: 'L’identifiant NFC est obligatoire.' })
  .transform(normalizeNfcUid)
  .pipe(
    z
      .string()
      .regex(
        /^([0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$/,
        'Identifiant NFC invalide : 8, 14 ou 20 caractères hexadécimaux (ex. 04:A2:3B:1C:5D:6E:80).',
      ),
  );

const labelSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().max(40, 'Le libellé ne doit pas dépasser 40 caractères.').optional(),
);

const reasonSchema = z
  .string({ error: 'Indiquez le motif.' })
  .trim()
  .min(5, 'Indiquez le motif (5 caractères au moins).')
  .max(500, 'Le motif ne doit pas dépasser 500 caractères.');

export const registerNfcChipSchema = z.object({
  accountId: uuidSchema,
  uid: nfcUidSchema,
  label: labelSchema,
});
export type RegisterNfcChipInput = z.infer<typeof registerNfcChipSchema>;

export const updateNfcChipSchema = z.object({ label: labelSchema });
export type UpdateNfcChipInput = z.infer<typeof updateNfcChipSchema>;

/** Nouvel identifiant saisi deux fois (confirmation exigée, D34). */
const sameUid = (v: { uid: string; confirmUid: string }) => v.uid === v.confirmUid;
const sameUidError = {
  path: ['confirmUid'],
  message: 'Les deux saisies du nouvel identifiant ne correspondent pas.',
};

/** Corrige l'identifiant d'une puce (même puce physique, erreur de saisie). */
export const changeNfcUidSchema = z
  .object({ uid: nfcUidSchema, confirmUid: nfcUidSchema, reason: reasonSchema })
  .refine(sameUid, sameUidError);
export type ChangeNfcUidInput = z.infer<typeof changeNfcUidSchema>;

/** Remplace la puce par une nouvelle : l'ancienne est désactivée définitivement. */
export const replaceNfcChipSchema = z
  .object({
    uid: nfcUidSchema,
    confirmUid: nfcUidSchema,
    reason: reasonSchema,
    label: labelSchema,
  })
  .refine(sameUid, sameUidError);
export type ReplaceNfcChipInput = z.infer<typeof replaceNfcChipSchema>;

export const nfcChipStatusSchema = z.object({
  action: z.enum(NFC_CHIP_ACTION_KEYS as [NfcChipAction, ...NfcChipAction[]], {
    error: 'Action inconnue.',
  }),
  reason: reasonSchema,
});
export type NfcChipStatusInput = z.infer<typeof nfcChipStatusSchema>;

export const listNfcChipsQuerySchema = z.object({
  status: z.enum(NFC_CHIP_STATUSES).optional(),
  accountId: uuidSchema.optional(),
  /** Identifiant (même partiel), nom ou téléphone du client. */
  q: z.string().trim().max(100).optional(),
  page: pageSchema,
  pageSize: pageSizeSchema,
});
export type ListNfcChipsQuery = z.infer<typeof listNfcChipsQuerySchema>;

const isoDate = z.iso.datetime({ offset: true, error: 'Date invalide (format ISO 8601 attendu).' });

export const listNfcTransactionsQuerySchema = z
  .object({
    status: z.enum(NFC_TRANSACTION_STATUSES).optional(),
    chipId: uuidSchema.optional(),
    accountId: uuidSchema.optional(),
    /** Seulement les paiements où des frais ont été prélevés (historique des frais). */
    withFees: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    page: pageSchema,
    pageSize: pageSizeSchema,
  })
  .refine((v) => !v.from || !v.to || new Date(v.from) <= new Date(v.to), {
    message: 'La date de début doit précéder la date de fin.',
    path: ['from'],
  });
export type ListNfcTransactionsQuery = z.infer<typeof listNfcTransactionsQuerySchema>;
