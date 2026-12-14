import { randomBytes } from 'node:crypto';
import { CURRENCY_LOGO_MAX_BYTES, CURRENCY_LOGO_TYPES } from '../domain';
import type { CurrencyLogoType } from '../domain';
import { AppError } from './app-error';
import { IMAGE_EXTENSIONS, acceptedImageType, imageTypeOfKey } from './images';

/**
 * Logos des devises (D31) : fichiers téléversés par l'admin, gardés dans le stockage privé
 * et servis par GET /api/public/currencies/:code/logo.
 */

/** Vérifie un logo reçu ; renvoie son type. */
export function validateLogo(contentType: string | undefined, body: unknown): CurrencyLogoType {
  const type = acceptedImageType(contentType, body, CURRENCY_LOGO_TYPES, CURRENCY_LOGO_MAX_BYTES);
  if (!type) throw AppError.badRequest('CURRENCY_LOGO_INVALID');
  return type;
}

/** Clé de stockage d'un nouveau logo : un nom neuf à chaque envoi (sert aussi de version d'URL). */
export function logoStorageKey(code: string, type: CurrencyLogoType): string {
  return `logos/devises/${code.toLowerCase()}-${randomBytes(6).toString('hex')}.${IMAGE_EXTENSIONS[type]}`;
}

export function logoContentType(key: string): CurrencyLogoType | null {
  return imageTypeOfKey(key);
}

/** Suffixe aléatoire de la clé : sert de version d'URL (cache navigateur). */
function keyVersion(key: string): string | undefined {
  return key.split('/').pop()!.split('.')[0]!.split('-').pop();
}

/** Adresse publique du logo ; le suffixe aléatoire de la clé sert de version (cache navigateur). */
export function logoUrl(code: string, key: string | null): string | null {
  if (!key) return null;
  return `/api/public/currencies/${encodeURIComponent(code)}/logo?v=${keyVersion(key)}`;
}

/** Logo d'une crypto de la crypto money (D50) : clé de stockage d'un nouvel envoi. */
export function cryptoLogoStorageKey(asset: string, type: CurrencyLogoType): string {
  return `logos/crypto/${asset.toLowerCase()}-${randomBytes(6).toString('hex')}.${IMAGE_EXTENSIONS[type]}`;
}

/** Adresse publique du logo d'une crypto (D50), versionnée comme celle des devises. */
export function cryptoLogoUrl(asset: string, key: string | null): string | null {
  if (!key) return null;
  return `/api/public/crypto/${encodeURIComponent(asset)}/logo?v=${keyVersion(key)}`;
}
