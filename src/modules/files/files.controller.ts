import type { Request, Response } from 'express';
import { AppError } from '../../lib/app-error';
import { openFile, verifyFileSignature } from '../../lib/storage';

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

/**
 * GET /api/files/<clé>?expires=…&signature=… — lecture d'un document privé par lien signé (5 min).
 * Pas de JWT : le lien est utilisé directement dans <img src> ; la signature HMAC fait office d'autorisation.
 */
export async function download(req: Request, res: Response): Promise<void> {
  const raw = req.params['key'];
  const key = Array.isArray(raw) ? raw.join('/') : String(raw ?? '');
  const expires = typeof req.query['expires'] === 'string' ? req.query['expires'] : undefined;
  const sig = typeof req.query['signature'] === 'string' ? req.query['signature'] : undefined;

  if (!verifyFileSignature(key, expires, sig)) throw AppError.forbidden('INVALID_TOKEN');

  const file = await openFile(key);
  if (!file) throw AppError.notFound();

  const extension = key.split('.').pop()!.toLowerCase();
  res.setHeader('Content-Type', MIME_BY_EXTENSION[extension] ?? 'application/octet-stream');
  res.setHeader('Content-Length', String(file.size));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', 'inline');
  file.stream.pipe(res);
}
