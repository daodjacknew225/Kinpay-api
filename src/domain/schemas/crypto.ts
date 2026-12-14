import { z } from 'zod';
import {
  CRYPTO_CHART_RANGES,
  CRYPTO_DEPOSIT_CURRENCIES,
  CRYPTO_NETWORKS,
  CRYPTO_OFFER_CATALOGUE,
  MOBILE_MONEY_DIRECTIONS,
  cryptoAddressValid,
} from '../enums';
import { pinSchema } from './space';
import { idempotencyKeySchema, ledgerAmountSchema } from './transactions';

/** Crypto choisie (code Fondeka : USDT…). */
const assetSchema = z.string().trim().toUpperCase().min(2).max(10);
/** Réseau blockchain (code Fondeka : TRC20…). */
const networkSchema = z
  .string()
  .trim()
  .toUpperCase()
  .refine((n) => n in CRYPTO_NETWORKS, 'Réseau non pris en charge.');

const addressSchema = z.string().trim().min(10, 'Indiquez l’adresse du destinataire.').max(128);

const optionalNote = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().max(500, '500 caractères au plus.').optional(),
);

/** Adresse au format du réseau choisi (sinon les fonds pourraient être perdus). */
function checkAddress(v: { network: string; address: string }, ctx: z.RefinementCtx): void {
  if (!cryptoAddressValid(v.network, v.address)) {
    const hint = CRYPTO_NETWORKS[v.network]?.hint;
    ctx.addIssue({
      code: 'custom',
      path: ['address'],
      message: `Adresse invalide pour ce réseau${hint ? ` (${hint})` : ''}.`,
    });
  }
}

/** Devise du dépôt (portefeuille crédité) : dollars par défaut, ou francs. */
const depositCurrencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(z.enum(CRYPTO_DEPOSIT_CURRENCIES, { error: 'Devise non prise en charge.' }))
  .default('USD');

/** Frais d'une opération crypto, affichés avant la confirmation (envoi : toujours en dollars). */
export const cryptoQuoteQuerySchema = z.object({
  direction: z.enum(MOBILE_MONEY_DIRECTIONS),
  asset: assetSchema,
  network: networkSchema,
  amount: ledgerAmountSchema,
  currency: depositCurrencySchema,
});
export type CryptoQuoteQuery = z.infer<typeof cryptoQuoteQuerySchema>;

/** Courbe de prix d'une crypto proposée (marché, en dollars). */
export const cryptoChartQuerySchema = z.object({
  asset: assetSchema,
  range: z.enum(CRYPTO_CHART_RANGES).default('1D'),
});
export type CryptoChartQuery = z.infer<typeof cryptoChartQuerySchema>;

/** Espace client : ajouter de l'argent en crypto (facture), portefeuille en dollars. */
export const spaceCryptoDepositSchema = z.object({
  asset: assetSchema,
  network: networkSchema,
  amount: ledgerAmountSchema,
  currency: depositCurrencySchema,
  idempotencyKey: idempotencyKeySchema,
});
export type SpaceCryptoDepositInput = z.infer<typeof spaceCryptoDepositSchema>;

/** Espace client : envoyer de la crypto vers une adresse externe, confirmé par le code PIN. */
export const spaceCryptoWithdrawalSchema = z
  .object({
    asset: assetSchema,
    network: networkSchema,
    address: addressSchema,
    amount: ledgerAmountSchema,
    pin: pinSchema,
    note: optionalNote,
    idempotencyKey: idempotencyKeySchema,
  })
  .superRefine(checkAddress);
export type SpaceCryptoWithdrawalInput = z.infer<typeof spaceCryptoWithdrawalSchema>;

/** Console : paires crypto / réseau ouvertes aux clients. */
const offerListSchema = z
  .array(z.enum(CRYPTO_OFFER_CATALOGUE, { error: 'Paire crypto inconnue.' }))
  .max(CRYPTO_OFFER_CATALOGUE.length);

/** Console : paires ouvertes à la réception (offers) et à l'envoi (withdrawalOffers, facultatif). */
export const cryptoOffersSchema = z.object({
  offers: offerListSchema,
  withdrawalOffers: offerListSchema.optional(),
});
export type CryptoOffersInput = z.infer<typeof cryptoOffersSchema>;
