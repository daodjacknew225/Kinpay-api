/**
 * Code PIN et code d'activation des titulaires (espaces web, D43) — source unique pour l'API
 * (schémas Zod) et le front (validateurs).
 */
export const PIN_LENGTH = 6;
/** Code d'activation remis en main propre par un agent ou l'administration. */
export const ACTIVATION_CODE_LENGTH = 8;
export const PIN_HINT = `${PIN_LENGTH} chiffres, ni identiques ni qui se suivent (pas 111111 ni 123456).`;

/** Code PIN trop facile à deviner : chiffres identiques ou suite (« 123456 », « 987654 »). */
export function weakPin(pin: string): boolean {
  if (/^(\d)\1+$/.test(pin)) return true;
  const digits = [...pin].map(Number);
  const steps = new Set(digits.slice(1).map((d, i) => d - digits[i]!));
  return steps.size === 1 && (steps.has(1) || steps.has(-1));
}

/** Renvoie le problème d'un nouveau code PIN, ou null s'il convient. */
export function pinProblem(value: string): string | null {
  if (!new RegExp(`^\\d{${PIN_LENGTH}}$`).test(value))
    return `Le code PIN compte ${PIN_LENGTH} chiffres.`;
  if (weakPin(value))
    return 'Code PIN trop simple : évitez les chiffres identiques et les suites (123456).';
  return null;
}
