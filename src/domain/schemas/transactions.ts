import { z } from 'zod';
import {
  ADJUSTMENT_DIRECTIONS,
  LEDGER_CHANNELS,
  LEDGER_TRANSACTION_TYPES,
  MOBILE_MONEY_OPERATORS,
} from '../enums';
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
export const idempotencyKeySchema = z
  .string({ error: 'Clé d’opération manquante.' })
  .regex(/^[A-Za-z0-9-]{16,64}$/, 'Clé d’opération invalide.');

export const currencySchema = z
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

/** Référence obligatoire (versement, reçu…), 3 à 100 caractères. */
const referenceSchema = (what: string) =>
  z
    .string({ error: `Indiquez ${what}.` })
    .trim()
    .min(3, `Indiquez ${what} (3 caractères au moins).`)
    .max(100, '100 caractères au plus.');

/** Approvisionnement d'un agent : KinPay a reçu l'argent, l'agent reçoit la monnaie électronique. */
export const agentFundingSchema = z.object({
  agentId: uuidSchema,
  currency: currencySchema,
  amount: ledgerAmountSchema,
  externalRef: referenceSchema('la référence du versement'),
  reason: optionalText(500),
  idempotencyKey: idempotencyKeySchema,
});
export type AgentFundingInput = z.infer<typeof agentFundingSchema>;

/** Retrait d'un agent (D42) : KinPay lui remet du liquide, son solde électronique baisse. */
export const agentDefundingSchema = agentFundingSchema.extend({
  externalRef: referenceSchema('la référence du reçu de remise'),
});
export type AgentDefundingInput = z.infer<typeof agentDefundingSchema>;

/**
 * Dépôt ou retrait d'un client ou d'un marchand (D42) : chez un agent (agent obligatoire ; reçu
 * signé obligatoire pour un retrait) ou par mobile money (opérateur et référence obligatoires).
 */
const cashOperationSchema = (withdrawal: boolean) =>
  z
    .object({
      accountId: uuidSchema,
      currency: currencySchema,
      amount: ledgerAmountSchema,
      channel: z.enum(LEDGER_CHANNELS, { error: 'Choisissez le canal : agent ou mobile money.' }),
      agentId: z.preprocess((v) => (v === '' || v === null ? undefined : v), uuidSchema.optional()),
      operator: z.preprocess(
        (v) => (v === '' || v === null ? undefined : v),
        z.enum(MOBILE_MONEY_OPERATORS, { error: 'Choisissez l’opérateur.' }).optional(),
      ),
      externalRef: optionalText(100),
      reason: optionalText(500),
      idempotencyKey: idempotencyKeySchema,
    })
    .superRefine((v, ctx) => {
      if (v.channel === 'AGENT' && !v.agentId) {
        ctx.addIssue({ code: 'custom', path: ['agentId'], message: 'Choisissez l’agent.' });
      }
      if (v.channel === 'MOBILE_MONEY' && !v.operator) {
        ctx.addIssue({ code: 'custom', path: ['operator'], message: 'Choisissez l’opérateur.' });
      }
      const refRequired = v.channel === 'MOBILE_MONEY' || withdrawal;
      if (refRequired && (v.externalRef ?? '').length < 3) {
        ctx.addIssue({
          code: 'custom',
          path: ['externalRef'],
          message:
            v.channel === 'MOBILE_MONEY'
              ? 'Indiquez la référence de l’opération mobile money (3 caractères au moins).'
              : 'Indiquez la référence du reçu signé chez l’agent (3 caractères au moins).',
        });
      }
    });

export const depositSchema = cashOperationSchema(false);
export type DepositInput = z.infer<typeof depositSchema>;
export const withdrawalSchema = cashOperationSchema(true);
export type WithdrawalInput = z.infer<typeof withdrawalSchema>;

/** Frais d'un dépôt ou d'un retrait, affichés avant la confirmation. */
export const feeQuoteQuerySchema = z.object({
  type: z.enum(['DEPOSIT', 'WITHDRAWAL']),
  channel: z.enum(LEDGER_CHANNELS),
  currency: currencySchema,
  amount: ledgerAmountSchema,
});
export type FeeQuoteQuery = z.infer<typeof feeQuoteQuerySchema>;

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
