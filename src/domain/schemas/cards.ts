import { z } from 'zod';
import {
  CARD_ACCOUNT_PURPOSES,
  CARD_EMPLOYMENT_STATUSES,
  CARD_INCOME_RANGES,
  CARD_MONTHLY_VOLUMES,
  VIRTUAL_CARD_OPERATION_KINDS,
  VIRTUAL_CARD_STATUSES,
  VIRTUAL_CARD_WALLET_CURRENCIES,
} from '../enums';
import { birthDateSchema } from './accounts';
import { emailSchema, pageSchema, pageSizeSchema } from './common';
import { pinSchema } from './space';
import { idempotencyKeySchema, ledgerAmountSchema } from './transactions';

const text = (label: string, max: number) =>
  z
    .string({ error: `${label} : champ obligatoire.` })
    .trim()
    .min(2, `${label} : champ obligatoire.`)
    .max(max, `${label} : ${max} caractères au plus.`);

const choice = <T extends Record<string, string>>(values: T, message: string) =>
  z.enum(Object.keys(values) as [keyof T & string, ...(keyof T & string)[]], { error: message });

/** Portefeuille débité ou crédité : dollars par défaut, ou francs au cours KinPay. */
const walletCurrencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(z.enum(VIRTUAL_CARD_WALLET_CURRENCIES, { error: 'Devise non prise en charge.' }))
  .default('USD');

/**
 * Informations demandées par l'émetteur pour vérifier l'identité du titulaire, en plus du KYC
 * KinPay (nom, date de naissance et pièce d'identité sont repris du compte).
 */
export const cardHolderSchema = z.object({
  email: emailSchema,
  placeOfBirth: text('Lieu de naissance', 100),
  occupation: text('Profession', 100),
  employmentStatus: choice(CARD_EMPLOYMENT_STATUSES, 'Choisissez votre situation professionnelle.'),
  accountPurpose: choice(CARD_ACCOUNT_PURPOSES, 'Choisissez l’usage prévu de la carte.'),
  // Plus demandés au client (choix du porteur, 22/12/2026) : tranche la plus basse par défaut
  annualSalary: choice(CARD_INCOME_RANGES, 'Choisissez votre revenu annuel.').default('0-5000'),
  expectedMonthlyVolume: choice(
    CARD_MONTHLY_VOLUMES,
    'Choisissez le montant mensuel prévu.',
  ).default('0-500'),
  line1: text('Adresse', 255),
  city: text('Ville', 100),
  state: text('Province', 100),
  postalCode: z
    .string()
    .trim()
    .max(20, 'Code postal : 20 caractères au plus.')
    .transform((v) => v || '00000'),
});
export type CardHolderInput = z.infer<typeof cardHolderSchema>;

/** Montant chargé sur la carte (dollars) et portefeuille débité. */
const loadSchema = {
  amount: ledgerAmountSchema,
  currency: walletCurrencySchema,
};

/**
 * Espace client : activer une carte (vérification d'identité de l'émetteur). Seuls les frais
 * d'activation sont prélevés sur le portefeuille choisi ; la carte est chargée ensuite (recharge).
 */
export const spaceCardRequestSchema = z.object({
  holder: cardHolderSchema,
  /** Seulement si le compte n'a pas de date de naissance (inscription en ligne, D52). */
  birthDate: birthDateSchema,
  currency: walletCurrencySchema,
  pin: pinSchema,
  idempotencyKey: idempotencyKeySchema,
});
export type SpaceCardRequestInput = z.infer<typeof spaceCardRequestSchema>;

/** Espace client : recharger la carte, ou retirer vers le portefeuille (montant en dollars). */
export const spaceCardMoveSchema = z.object({
  ...loadSchema,
  pin: pinSchema,
  idempotencyKey: idempotencyKeySchema,
});
export type SpaceCardMoveInput = z.infer<typeof spaceCardMoveSchema>;

/** Montants affichés avant la confirmation. */
export const cardQuoteQuerySchema = z.object({
  kind: z.enum(VIRTUAL_CARD_OPERATION_KINDS),
  /** Sans objet pour l'activation (frais seuls) ; obligatoire pour une recharge ou un retrait. */
  amount: ledgerAmountSchema.optional(),
  currency: walletCurrencySchema,
});
export type CardQuoteQuery = z.infer<typeof cardQuoteQuerySchema>;

/** Code PIN seul (afficher le numéro, dégeler). */
export const cardPinSchema = z.object({ pin: pinSchema });

const reasonSchema = z
  .string({ error: 'Indiquez le motif.' })
  .trim()
  .min(3, 'Indiquez le motif.')
  .max(255, '255 caractères au plus.');

/** Console : geler, dégeler, résilier une carte (motif obligatoire). */
export const adminCardActionSchema = z.object({ reason: reasonSchema });
export type AdminCardActionInput = z.infer<typeof adminCardActionSchema>;

/** Console : issue d'une opération restée sans réponse de l'émetteur, constatée chez lui. */
export const resolveCardOperationSchema = z.object({
  outcome: z.enum(['SUCCESS', 'FAILED']),
  reason: reasonSchema,
  /** Création réussie chez l'émetteur sans réponse : identifiant de la carte (card_id). */
  providerCardId: z.string().trim().min(8).max(64).optional(),
});
export type ResolveCardOperationInput = z.infer<typeof resolveCardOperationSchema>;

export const listCardsQuerySchema = z.object({
  status: z.enum(VIRTUAL_CARD_STATUSES).optional(),
  accountId: z.uuid().optional(),
  /** Seulement les cartes ayant une opération en attente. */
  pending: z.stringbool().optional(),
  page: pageSchema,
  pageSize: pageSizeSchema,
});
export type ListCardsQuery = z.infer<typeof listCardsQuerySchema>;

/** Console : réglages du service. */
export const cardSettingsSchema = z.object({
  enabled: z.boolean(),
  multipleCards: z.boolean(),
  minFundAmount: ledgerAmountSchema,
});
export type CardSettingsInput = z.infer<typeof cardSettingsSchema>;
