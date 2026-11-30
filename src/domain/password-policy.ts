/**
 * Politique de mot de passe des administrateurs — source unique pour l'API (schéma Zod) et le front (validateur).
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const PASSWORD_HINT = '12 caractères minimum, avec au moins une lettre et un chiffre.';

/** Renvoie le premier problème du mot de passe, ou null s'il respecte la politique. */
export function passwordProblem(value: string): string | null {
  if (value.length < PASSWORD_MIN_LENGTH)
    return 'Le mot de passe doit contenir au moins 12 caractères.';
  if (value.length > PASSWORD_MAX_LENGTH)
    return 'Le mot de passe ne doit pas dépasser 128 caractères.';
  if (!/\p{L}/u.test(value)) return 'Le mot de passe doit contenir au moins une lettre.';
  if (!/\d/.test(value)) return 'Le mot de passe doit contenir au moins un chiffre.';
  return null;
}
