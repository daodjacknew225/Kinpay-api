import { z } from 'zod';
import {
  HOME_COUNTRY,
  HOSTED_METHODS,
  MOBILE_MONEY_DIRECTIONS,
  MOBILE_MONEY_OPERATORS,
  MOBILE_MONEY_STATUSES,
  PARTNER_METHODS,
  partnerCountry,
} from '../enums';
import { normalizePhone } from '../format';
import { phoneSchema } from './accounts';
import { pageSchema, pageSizeSchema, uuidSchema } from './common';
import { pinSchema } from './space';
import { currencySchema, idempotencyKeySchema, ledgerAmountSchema } from './transactions';

/** Opérateur choisi ; un opérateur que le partenaire ne prend pas en charge est refusé par l'API. */
const operatorSchema = z.enum(MOBILE_MONEY_OPERATORS, { error: 'Choisissez l’opérateur.' });

/** Pays du numéro mobile money (D47) : RDC par défaut. */
const countrySchema = z
  .string()
  .trim()
  .toUpperCase()
  .refine((c) => !!partnerCountry(c), 'Pays non couvert par le mobile money.')
  .default(HOME_COUNTRY);

/** Réseau du partenaire (ex. orange_ci) ; en RDC, l'opérateur suffit. */
const networkSchema = z.string().trim().min(1).max(30).optional();

/**
 * Numéro mobile money : RDC = numéro congolais ; autre pays = format international avec
 * l'indicatif du pays choisi (+225…).
 */
function checkCountryPhone(v: { country: string; phone: string }, ctx: z.RefinementCtx): void {
  if (v.country === HOME_COUNTRY) {
    if (!/^\+243[89]\d{8}$/.test(v.phone)) {
      ctx.addIssue({
        code: 'custom',
        path: ['phone'],
        message:
          'Numéro invalide : 9 chiffres après +243, commençant par 8 ou 9 (ex. +243 81 234 5678).',
      });
    }
    return;
  }
  const dial = partnerCountry(v.country)?.dialCode ?? '';
  if (!v.phone.startsWith(dial) || !/^\+\d{8,15}$/.test(v.phone)) {
    ctx.addIssue({
      code: 'custom',
      path: ['phone'],
      message: `Numéro invalide : format international avec l’indicatif du pays (${dial}…).`,
    });
  }
}

const optionalNote = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().max(500, '500 caractères au plus.').optional(),
);

/** Frais d'une opération mobile money, affichés avant la confirmation (D45). */
export const mobileMoneyQuoteQuerySchema = z.object({
  direction: z.enum(MOBILE_MONEY_DIRECTIONS),
  /** Moyen de paiement (D46) : mobile money par défaut. */
  method: z.enum(PARTNER_METHODS).default('MOBILE_MONEY'),
  /** Pays du numéro (D47) ; le montant est dans la devise de ce pays. */
  country: countrySchema,
  /** Devise du portefeuille crédité ou débité. */
  currency: currencySchema,
  amount: ledgerAmountSchema,
});
export type MobileMoneyQuoteQuery = z.infer<typeof mobileMoneyQuoteQuerySchema>;

/**
 * Espace client : « Ajouter de l'argent » depuis son mobile money (D45). Hors RDC (D47) : montant
 * dans la devise du pays, `currency` = portefeuille crédité ; réseau du partenaire obligatoire.
 */
const spaceMobileMoneyFields = {
  country: countrySchema,
  network: networkSchema,
  operator: operatorSchema.optional(),
  currency: currencySchema,
  amount: ledgerAmountSchema,
  phone: z.string({ error: 'Le numéro de téléphone est obligatoire.' }).transform(normalizePhone),
  idempotencyKey: idempotencyKeySchema,
};
/** Code de paiement pré-généré (Orange Côte d'Ivoire, Burkina) : jamais enregistré. */
const otpSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z]{3,12}$/, 'Code de paiement invalide.')
    .optional(),
);
export const spaceMobileMoneyDepositSchema = z
  .object({ ...spaceMobileMoneyFields, otp: otpSchema })
  .superRefine(checkCountryPhone);
export type SpaceMobileMoneyDepositInput = z.infer<typeof spaceMobileMoneyDepositSchema>;

/** Espace client : « Vers mobile money », confirmé par le code PIN (D45). */
export const spaceMobileMoneyWithdrawalSchema = z
  .object({ ...spaceMobileMoneyFields, pin: pinSchema, note: optionalNote })
  .superRefine(checkCountryPhone);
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
