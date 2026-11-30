import { z } from 'zod';
import { passwordProblem } from '../password-policy';

export const emailSchema = z
  .string({ error: "L'adresse e-mail est obligatoire." })
  .trim()
  .toLowerCase()
  .max(254, "L'adresse e-mail est trop longue.")
  .pipe(z.email({ error: 'Adresse e-mail invalide.' }));

/** Politique de mot de passe des administrateurs. */
export const passwordSchema = z
  .string({ error: 'Le mot de passe est obligatoire.' })
  .superRefine((value, ctx) => {
    const problem = passwordProblem(value);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

export const uuidSchema = z.uuid({ error: 'Identifiant invalide.' });

export const pageSchema = z.coerce.number().int().min(1).default(1);
export const pageSizeSchema = z.coerce.number().int().min(1).max(100).default(20);

export const personNameSchema = z
  .string({ error: 'Ce champ est obligatoire.' })
  .trim()
  .min(1, 'Ce champ est obligatoire.')
  .max(80, 'Ce champ ne doit pas dépasser 80 caractères.');
