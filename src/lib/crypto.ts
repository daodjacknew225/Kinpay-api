import argon2 from 'argon2';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import { env } from '../config/env';

// ── Mots de passe : Argon2id ──────────────────────────────────

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456, // 19 Mio (recommandation OWASP)
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;
/** Hachage factice : rend le temps de réponse identique que l'e-mail existe ou non. */
export async function verifyDummyPassword(password: string): Promise<void> {
  dummyHash ??= argon2.hash('kinpay-dummy-password-for-timing', ARGON2_OPTIONS);
  await verifyPassword(await dummyHash, password);
}

// ── Jetons opaques (rafraîchissement, invitations, réinitialisation) ──

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

const TEMP_LETTERS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const TEMP_DIGITS = '23456789';

/**
 * Mot de passe temporaire envoyé dans l'e-mail d'invitation : 12 caractères aléatoires
 * (sans caractères ambigus 0/O, 1/l/I), avec au moins une lettre et un chiffre.
 */
export function generateTemporaryPassword(length = 12): string {
  const all = TEMP_LETTERS + TEMP_DIGITS;
  const chars = [
    TEMP_LETTERS[randomInt(TEMP_LETTERS.length)]!,
    TEMP_DIGITS[randomInt(TEMP_DIGITS.length)]!,
  ];
  while (chars.length < length) chars.push(all[randomInt(all.length)]!);
  // Mélange de Fisher-Yates : la lettre et le chiffre imposés ne sont pas toujours en tête
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join('');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// ── Numéros de pièce d'identité : AES-256-GCM ─────────────────

function key(): Buffer {
  return Buffer.from(env().KYC_ENCRYPTION_KEY, 'base64');
}

/** Chiffre une valeur ; format de sortie « iv.tag.chiffré » (base64). */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map((b) => b.toString('base64')).join('.');
}

export function decrypt(payload: string): string {
  const [iv, tag, data] = payload.split('.').map((p) => Buffer.from(p, 'base64'));
  if (!iv || !tag || !data) throw new Error('Format chiffré invalide');
  const decipher = createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
