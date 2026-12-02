import { z } from 'zod';
import {
  CURRENCY_CODE_PATTERN,
  FEE_OPERATIONS,
  FEE_TIER_TYPES,
  KYC_LEVELS,
  MAX_FEE_TIERS,
} from '../enums';

/** Normalise une saisie décimale : « 2 850,50 » → « 2850.50 » ; nombre → chaîne ; vide → null. */
function normalizeDecimal(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : value;
  if (typeof value !== 'string') return value;
  // \s couvre aussi les espaces insécables (U+00A0, U+202F) d'une saisie « 2 850,50 »
  const cleaned = value.replace(/\s/g, '').replace(',', '.');
  return cleaned === '' ? null : cleaned;
}

function decimal(pattern: RegExp, message: string) {
  return z.preprocess(normalizeDecimal, z.string({ error: message }).regex(pattern, message));
}

function optionalDecimal(pattern: RegExp, message: string) {
  return z.preprocess(
    (v) => (v === undefined ? null : normalizeDecimal(v)),
    z.string({ error: message }).regex(pattern, message).nullable(),
  );
}

const AMOUNT = /^\d{1,16}(\.\d{1,2})?$/;
const AMOUNT_MESSAGE = 'Montant invalide : nombre positif, 2 décimales au plus.';
const PERCENT = /^\d{1,3}(\.\d{1,2})?$/;
const PERCENT_MESSAGE = 'Pourcentage invalide : entre 0 et 100, 2 décimales au plus.';
const RATE = /^\d{1,12}(\.\d{1,6})?$/;
const RATE_MESSAGE = 'Taux invalide : nombre positif, 6 décimales au plus.';

/** Montant facultatif (null = « à définir »), en chaîne décimale. */
export const optionalAmountSchema = optionalDecimal(AMOUNT, AMOUNT_MESSAGE);
/** Montant obligatoire, en chaîne décimale. */
export const amountSchema = decimal(AMOUNT, AMOUNT_MESSAGE);
export const optionalPercentSchema = optionalDecimal(PERCENT, PERCENT_MESSAGE).refine(
  (v) => v === null || Number(v) <= 100,
  PERCENT_MESSAGE,
);
export const rateSchema = decimal(RATE, RATE_MESSAGE).refine((v) => Number(v) > 0, {
  message: 'Le taux doit être supérieur à 0.',
});

export const currencyCodeSchema = z
  .string({ error: 'Le code de la devise est obligatoire.' })
  .trim()
  .toUpperCase()
  .regex(CURRENCY_CODE_PATTERN, 'Code ISO à 3 lettres, par exemple EUR.');

const currencyNameSchema = z
  .string({ error: 'Le nom de la devise est obligatoire.' })
  .trim()
  .min(2, 'Le nom doit contenir au moins 2 caractères.')
  .max(40, 'Le nom ne doit pas dépasser 40 caractères.');

const currencySymbolSchema = z
  .string({ error: 'Le symbole est obligatoire.' })
  .trim()
  .min(1, 'Le symbole est obligatoire.')
  .max(5, 'Le symbole ne doit pas dépasser 5 caractères.');

export const createCurrencySchema = z.object({
  code: currencyCodeSchema,
  name: currencyNameSchema,
  symbol: currencySymbolSchema,
});
export type CreateCurrencyInput = z.infer<typeof createCurrencySchema>;

/** Deux montants facultatifs : le premier ne dépasse pas le second. */
function notAbove(low: string | null, high: string | null): boolean {
  return low === null || high === null || Number(low) <= Number(high);
}

export const updateCurrencySchema = z
  .object({
    name: currencyNameSchema.optional(),
    symbol: currencySymbolSchema.optional(),
    isActive: z.boolean({ error: 'Indiquez si la devise est active.' }).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'Indiquez au moins un changement (nom, symbole ou état).',
  });
export type UpdateCurrencyInput = z.infer<typeof updateCurrencySchema>;

/** Nouveau taux « 1 base → CDF » ; source API = valeurs reprises du taux du marché (D28). */
export const createExchangeRateSchema = z
  .object({
    base: currencyCodeSchema,
    buy: rateSchema,
    sell: rateSchema,
    source: z.enum(['MANUAL', 'API']).default('MANUAL'),
  })
  .superRefine((v, ctx) => {
    if (Number(v.buy) > Number(v.sell)) {
      ctx.addIssue({
        code: 'custom',
        path: ['buy'],
        message: "Le taux d'achat doit être inférieur ou égal au taux de vente.",
      });
    }
  });
export type CreateExchangeRateInput = z.infer<typeof createExchangeRateSchema>;

/**
 * Plage de frais (D29) : à partir du montant `from` de l'opération, frais `value`
 * en pourcentage (0 à 100) ou en montant fixe.
 */
export const feeTierSchema = z
  .object({
    from: amountSchema,
    type: z.enum(FEE_TIER_TYPES, { error: 'Type de frais inconnu (pourcentage ou fixe).' }),
    value: amountSchema,
  })
  .refine((t) => t.type !== 'PERCENT' || Number(t.value) <= 100, {
    path: ['value'],
    message: 'Un pourcentage doit être compris entre 0 et 100.',
  });
export type FeeTierInput = z.infer<typeof feeTierSchema>;

/**
 * Plages d'une opération : la première commence à 0, les seuils sont strictement croissants
 * (chaque plage s'arrête où commence la suivante). Liste vide = frais à définir.
 */
export const feeRowSchema = z
  .object({
    operation: z.enum(FEE_OPERATIONS, { error: 'Opération inconnue.' }),
    tiers: z.array(feeTierSchema).max(MAX_FEE_TIERS, `${MAX_FEE_TIERS} plages au plus.`),
  })
  .superRefine((row, ctx) => {
    row.tiers.forEach((tier, index) => {
      if (index === 0 && Number(tier.from) !== 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['tiers', 0, 'from'],
          message: 'La première plage commence à 0.',
        });
      }
      const previous = row.tiers[index - 1];
      if (previous && Number(tier.from) <= Number(previous.from)) {
        ctx.addIssue({
          code: 'custom',
          path: ['tiers', index, 'from'],
          message: 'Chaque seuil doit être supérieur au précédent.',
        });
      }
    });
  });

export const updateFeesSchema = z.object({
  currency: currencyCodeSchema,
  fees: z
    .array(feeRowSchema)
    .min(1, 'Aucune ligne de frais.')
    .max(FEE_OPERATIONS.length)
    .refine((rows) => new Set(rows.map((r) => r.operation)).size === rows.length, {
      message: 'Une opération apparaît deux fois.',
    }),
});
export type UpdateFeesInput = z.infer<typeof updateFeesSchema>;

export const limitRowSchema = z
  .object({
    level: z.union(
      KYC_LEVELS.map((l) => z.literal(l)) as unknown as [
        z.ZodLiteral<0>,
        z.ZodLiteral<1>,
        z.ZodLiteral<2>,
      ],
      { error: 'Niveau KYC inconnu.' },
    ),
    perTransaction: optionalAmountSchema,
    perDay: optionalAmountSchema,
    maxBalance: optionalAmountSchema,
  })
  .refine((v) => notAbove(v.perTransaction, v.perDay), {
    path: ['perTransaction'],
    message: 'Le plafond par transaction ne peut pas dépasser le plafond par jour.',
  });

export const updateLimitsSchema = z.object({
  currency: currencyCodeSchema,
  limits: z
    .array(limitRowSchema)
    .min(1, 'Aucun plafond.')
    .max(KYC_LEVELS.length)
    .refine((rows) => new Set(rows.map((r) => r.level)).size === rows.length, {
      message: 'Un niveau apparaît deux fois.',
    }),
});
export type UpdateLimitsInput = z.infer<typeof updateLimitsSchema>;

export const updateModuleSchema = z.object({
  enabled: z.boolean({ error: 'Indiquez si le module est activé.' }),
});
export type UpdateModuleInput = z.infer<typeof updateModuleSchema>;
