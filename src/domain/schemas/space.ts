import { z } from 'zod';
import { phoneSchema } from './accounts';
import { emailSchema, personNameSchema } from './common';
import { ACTIVATION_CODE_LENGTH, PIN_LENGTH, weakPin } from '../pin-policy';
import {
  currencySchema,
  idempotencyKeySchema,
  ledgerAmountSchema,
  listTransactionsQuerySchema,
} from './transactions';

export const pinSchema = z
  .string({ error: 'Saisissez votre code PIN.' })
  .regex(new RegExp(`^\\d{${PIN_LENGTH}}$`), `Le code PIN compte ${PIN_LENGTH} chiffres.`);

/** Nouveau code PIN : 6 chiffres, ni identiques ni en suite. */
export const newPinSchema = pinSchema.refine(
  (v) => !weakPin(v),
  'Code PIN trop simple : évitez les chiffres identiques et les suites (123456).',
);

/** Code d'activation : 8 chiffres ; espaces et tirets ignorés (« 1234-5678 »). */
export const activationCodeSchema = z
  .string({ error: 'Saisissez le code d’activation.' })
  .transform((v) => v.replace(/[\s-]/g, ''))
  .pipe(
    z
      .string()
      .regex(
        new RegExp(`^\\d{${ACTIVATION_CODE_LENGTH}}$`),
        `Le code d’activation compte ${ACTIVATION_CODE_LENGTH} chiffres.`,
      ),
  );

/** Inscription en ligne d'un client (D43) : le compte attend ensuite son code d'activation. */
export const signupSchema = z.object({
  firstName: personNameSchema,
  lastName: personNameSchema,
  phone: phoneSchema,
  email: z.preprocess((v) => (v === '' ? undefined : v), emailSchema.optional()),
});
export type SignupInput = z.infer<typeof signupSchema>;

/** Première connexion (ou après un code PIN oublié) : code d'activation, puis choix du code PIN. */
export const activateSchema = z.object({
  phone: phoneSchema,
  code: activationCodeSchema,
  pin: newPinSchema,
});
export type ActivateInput = z.infer<typeof activateSchema>;

export const spaceLoginSchema = z.object({
  phone: phoneSchema,
  pin: pinSchema,
});
export type SpaceLoginInput = z.infer<typeof spaceLoginSchema>;

export const changePinSchema = z
  .object({ currentPin: pinSchema, newPin: newPinSchema })
  .refine((v) => v.currentPin !== v.newPin, {
    path: ['newPin'],
    message: 'Le nouveau code PIN doit être différent de l’actuel.',
  });
export type ChangePinInput = z.infer<typeof changePinSchema>;

/** Historique du titulaire : mêmes filtres que la console, sans recherche ni choix du compte. */
export const spaceTransactionsQuerySchema = listTransactionsQuerySchema.omit({
  accountId: true,
  q: true,
});
export type SpaceTransactionsQuery = z.infer<typeof spaceTransactionsQuerySchema>;

// ── Envoi d'argent entre clients (C1) ─────────────────────────

/** Note facultative à l'attention du destinataire. */
const transferNoteSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().max(140, '140 caractères au plus.').optional(),
);

/** Aperçu avant confirmation : destinataire, frais et total débité. */
export const transferPreviewSchema = z.object({
  phone: phoneSchema,
  currency: currencySchema,
  amount: ledgerAmountSchema,
});
export type TransferPreviewInput = z.infer<typeof transferPreviewSchema>;

/** Envoi confirmé par le code PIN ; la clé d'opération évite un double envoi. */
export const transferSchema = transferPreviewSchema.extend({
  pin: pinSchema,
  note: transferNoteSchema,
  saveRecipient: z.boolean().optional().default(false),
  idempotencyKey: idempotencyKeySchema,
});
export type TransferInput = z.infer<typeof transferSchema>;

/** Surnom d'un destinataire enregistré (facultatif). */
const nicknameSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string().trim().max(60, '60 caractères au plus.').nullable().optional(),
);

export const savedRecipientSchema = z.object({
  phone: phoneSchema,
  nickname: nicknameSchema,
});
export type SavedRecipientInput = z.infer<typeof savedRecipientSchema>;

export const savedRecipientUpdateSchema = z.object({ nickname: nicknameSchema });
export type SavedRecipientUpdateInput = z.infer<typeof savedRecipientUpdateSchema>;
