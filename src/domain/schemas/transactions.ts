import { z } from 'zod';
import { ADJUSTMENT_DIRECTIONS, LEDGER_TRANSACTION_TYPES } from '../enums';
import { pageSchema, pageSizeSchema, uuidSchema } from './common';

/** Montant positif en texte (jamais en nombre à virgule flottante) : « 1500 », « 12.50 ». */
export const ledgerAmountSchema = z
  .string({ error: 'Indiquez le montant.' })
  .trim()
  .transform((v) => v.replace(/\s/g, '').replace(',', '.'))
  .pipe(
    z
      .string()
      .regex(/^\d{1,20}(\.\d{1,8})?$/, 'Montant invalide.')
      .refine((v) => Number(v) > 0, 'Le montant doit être supérieur à zéro.'),
  );

/** Clé d'idempotence générée par la console à l'ouverture de la fenêtre. */
const idempotencyKeySchema = z
  .string({ error: 'Clé d’opération manquante.' })
  .regex(/^[A-Za-z0-9-]{16,64}$/, 'Clé d’opération invalide.');

const currencySchema = z
  .string({ error: 'Choisissez la devise.' })
  .trim()
  .toUpperCase()
  .min(2, 'Choisissez la devise.')
  .max(10);

const reasonSchema = z
  .string({ error: 'Indiquez le motif.' })
  .trim()
  .min(5, 'Indiquez le motif (5 caractères au moins).')
  .max(500, 'Le motif ne doit pas dépasser 500 caractères.');

const optionalText = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().max(max, `${max} caractères au plus.`).optional(),
  );

/** Approvisionnement d'un agent : KinPay a reçu l'argent, l'agent reçoit la monnaie électronique. */
export const agentFundingSchema = z.object({
  agentId: uuidSchema,
  currency: currencySchema,
  amount: ledgerAmountSchema,
  externalRef: z
    .string({ error: 'Indiquez la référence du versement.' })
    .trim()
    .min(3, 'Indiquez la référence du versement (3 caractères au moins).')
    .max(100, '100 caractères au plus.'),
  reason: optionalText(500),
  idempotencyKey: idempotencyKeySchema,
});
export type AgentFundingInput = z.infer<typeof agentFundingSchema>;

/** Ajustement : crédit ou débit correctif sur le portefeuille d'un compte. */
export const adjustmentSchema = z.object({
  accountId: uuidSchema,
  currency: currencySchema,
  direction: z.enum(ADJUSTMENT_DIRECTIONS, { error: 'Choisissez crédit ou débit.' }),
  amount: ledgerAmountSchema,
  reason: reasonSchema,
  idempotencyKey: idempotencyKeySchema,
});
export type AdjustmentInput = z.infer<typeof adjustmentSchema>;

/** Contre-passation : écritures inverses de la transaction annulée. */
export const reversalSchema = z.object({
  reason: reasonSchema,
  idempotencyKey: idempotencyKeySchema,
});
export type ReversalInput = z.infer<typeof reversalSchema>;

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide (AAAA-MM-JJ).')
  .optional();

export const listTransactionsQuerySchema = z.object({
  type: z.enum(LEDGER_TRANSACTION_TYPES).optional(),
  currency: currencySchema.optional(),
  accountId: uuidSchema.optional(),
  /** Référence (« KP-20261206-000123 »), nom ou téléphone du compte. */
  q: z.string().trim().max(100).optional(),
  /** Jours de Kinshasa, bornes comprises. */
  from: dateSchema,
  to: dateSchema,
  page: pageSchema,
  pageSize: pageSizeSchema,
});
export type ListTransactionsQuery = z.infer<typeof listTransactionsQuerySchema>;
