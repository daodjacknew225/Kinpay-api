import { z } from 'zod';
import { phoneSchema } from './accounts';
import { emailSchema, personNameSchema } from './common';
import { ACTIVATION_CODE_LENGTH, PIN_LENGTH, weakPin } from '../pin-policy';
import { listTransactionsQuerySchema } from './transactions';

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
