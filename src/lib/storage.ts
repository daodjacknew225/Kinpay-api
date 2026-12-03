import { createHmac } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import type { ReadStream } from 'node:fs';
import { env } from '../config/env';
import { safeEqual } from './crypto';

/**
 * Stockage privé des documents KYC sur le disque du serveur (docs/DECISIONS.md, D17).
 * - Le dossier STORAGE_DIR est hors de la racine web : Apache ne le sert jamais.
 * - L'API délivre des liens signés (HMAC-SHA256) valables FILE_URL_TTL_SECONDS (5 min par défaut).
 */

/** Clé de stockage autorisée : segments alphanumériques séparés par « / », extension simple. */
const KEY_PATTERN = /^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*\.[a-z0-9]{2,5}$/i;

function root(): string {
  const dir = env().STORAGE_DIR;
  return isAbsolute(dir) ? dir : resolve(process.cwd(), dir);
}

/** Chemin absolu d'une clé, en refusant toute sortie du dossier de stockage. */
export function storagePath(key: string): string {
  if (!KEY_PATTERN.test(key)) throw new Error('Clé de stockage invalide');
  const base = root();
  const full = resolve(base, key);
  if (!full.startsWith(base + sep)) throw new Error('Clé de stockage invalide');
  return full;
}

export async function saveFile(key: string, body: Buffer): Promise<void> {
  const path = storagePath(key);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, body, { mode: 0o600 });
}

/** Supprime un fichier (sans erreur s'il n'existe plus). */
export async function deleteFile(key: string): Promise<void> {
  await rm(storagePath(key), { force: true });
}

function signature(key: string, expires: number): string {
  return createHmac('sha256', env().FILE_URL_SECRET)
    .update(`${key}\n${expires}`)
    .digest('base64url');
}

/** Lien de lecture signé, relatif à l'origine du front (Apache relaie /api vers l’API). */
export function signedFileUrl(key: string, now = Date.now()): { url: string; expiresIn: number } {
  storagePath(key); // valide la clé
  const expiresIn = env().FILE_URL_TTL_SECONDS;
  const expires = Math.floor(now / 1000) + expiresIn;
  const query = new URLSearchParams({
    expires: String(expires),
    signature: signature(key, expires),
  });
  return { url: `/api/files/${key}?${query.toString()}`, expiresIn };
}

/** Vérifie la signature et l'expiration d'un lien. */
export function verifyFileSignature(
  key: string,
  expires: string | undefined,
  sig: string | undefined,
  now = Date.now(),
): boolean {
  if (!expires || !sig || !/^\d+$/.test(expires) || !KEY_PATTERN.test(key)) return false;
  if (Number(expires) * 1000 < now) return false;
  return safeEqual(signature(key, Number(expires)), sig);
}

export async function openFile(key: string): Promise<{ stream: ReadStream; size: number } | null> {
  try {
    const path = storagePath(key);
    const info = await stat(path);
    if (!info.isFile()) return null;
    return { stream: createReadStream(path), size: info.size };
  } catch {
    return null;
  }
}
