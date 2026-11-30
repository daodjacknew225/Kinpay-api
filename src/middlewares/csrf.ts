import type { RequestHandler } from 'express';
import { AppError } from '../lib/app-error';
import { safeEqual } from '../lib/crypto';

export const CSRF_COOKIE = 'kp_csrf';
export const CSRF_HEADER = 'x-csrf-token';

/**
 * Protection CSRF par double soumission pour les routes qui utilisent le cookie de rafraîchissement :
 * l'en-tête X-CSRF-Token doit être égal au cookie kp_csrf (lisible uniquement par notre origine).
 */
export const requireCsrf: RequestHandler = (req, _res, next) => {
  const cookie: unknown = req.cookies?.[CSRF_COOKIE];
  const header = req.get(CSRF_HEADER);
  if (typeof cookie !== 'string' || !header || !safeEqual(cookie, header)) {
    throw AppError.forbidden('CSRF_INVALID');
  }
  next();
};
