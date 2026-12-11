import { z } from 'zod';
import {
  HOSTED_METHODS,
  MOBILE_MONEY_DIRECTIONS,
  MOBILE_MONEY_OPERATORS,
  MOBILE_MONEY_STATUSES,
  PARTNER_METHODS,
} from '../enums';
import { phoneSchema } from './accounts';
import { pageSchema, pageSizeSchema, uuidSchema } from './common';
import { pinSchema } from './space';
import { currencySchema, idempotencyKeySchema, ledgerAmountSchema } from './transactions';

/** Opérateur choisi ; un opérateur que le partenaire ne prend pas en charge est refusé par l'API. */
const operatorSchema = z.enum(MOBILE_MONEY_OPERATORS, { error: 'Choisissez l’opérateur.' });

const optionalNote = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().max(500, '500 caractères au plus.').optional(),
);

/** Frais d'une opération mobile money, affichés avant la confirmation (D45). */
export const mobileMoneyQuoteQuerySchema = z.object({
  direction: z.enum(MOBILE_MONEY_DIRECTIONS),
  /** Moyen de paiement (D46) : mobile money par défaut. */
  method: z.enum(PARTNER_METHODS).default('MOBILE_MONEY'),
  currency: currencySchema,
  amount: ledgerAmountSchema,
});
export type MobileMoneyQuoteQuery = z.infer<typeof mobileMoneyQuoteQuerySchema>;

/** Espace client : « Ajouter de l'argent » depuis son mobile money (D45). */
export const spaceMobileMoneyDepositSchema = z.object({
  currency: currencySchema,
  amount: ledgerAmountSchema,
  operator: operatorSchema,
  phone: phoneSchema,
  idempotencyKey: idempotencyKeySchema,
});
export type SpaceMobileMoneyDepositInput = z.infer<typeof spaceMobileMoneyDepositSchema>;

/** Espace client : « Vers mobile money », confirmé par le code PIN (D45). */
export const spaceMobileMoneyWithdrawalSchema = spaceMobileMoneyDepositSchema.extend({
  pin: pinSchema,
  note: optionalNote,
});
export type SpaceMobileMoneyWithdrawalInput = z.infer<typeof spaceMobileMoneyWithdrawalSchema>;

/**
 * Espace client : « Ajouter de l'argent » par carte bancaire ou en crypto (D46), en USD, réglé sur
 * la page de paiement du partenaire.
 */
export const spaceHostedDepositSchema = z.object({
  method: z.enum(HOSTED_METHODS, { error: 'Choisissez le moyen de paiement.' }),
  currency: currencySchema,
  amount: ledgerAmountSchema,
  idempotencyKey: idempotencyKeySchema,
});
export type SpaceHostedDepositInput = z.infer<typeof spaceHostedDepositSchema>;

/** Console : dépôt ou retrait mobile money « Via SasPay » pour un client ou un marchand (D45). */
export const adminMobileMoneySchema = z.object({
  accountId: uuidSchema,
  currency: currencySchema,
  amount: ledgerAmountSchema,
  operator: operatorSchema,
  phone: phoneSchema,
  reason: optionalNote,
  idempotencyKey: idempotencyKeySchema,
});
export type AdminMobileMoneyInput = z.infer<typeof adminMobileMoneySchema>;

export const listMobileMoneyQuerySchema = z.object({
  status: z.enum(MOBILE_MONEY_STATUSES).optional(),
  direction: z.enum(MOBILE_MONEY_DIRECTIONS).optional(),
  accountId: uuidSchema.optional(),
  page: pageSchema,
  pageSize: pageSizeSchema,
});
export type ListMobileMoneyQuery = z.infer<typeof listMobileMoneyQuerySchema>;
