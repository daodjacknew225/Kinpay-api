import type { RequestHandler } from 'express';
import { AppError } from '../lib/app-error';
import { safeEqual } from '../lib/crypto';

export const CSRF_COOKIE = 'kp_csrf';
/** Cookie CSRF des espaces des titulaires (D43) : distinct, pour ne pas mêler les deux sessions. */
export const SPACE_CSRF_COOKIE = 'kp_space_csrf';
export const CSRF_HEADER = 'x-csrf-token';

/**
 * Protection CSRF par double soumission pour les routes qui utilisent un cookie de rafraîchissement :
 * l'en-tête X-CSRF-Token doit être égal au cookie CSRF (lisible uniquement par notre origine).
 */
export function csrfGuard(cookieName: string): RequestHandler {
  return (req, _res, next) => {
    const cookie: unknown = req.cookies?.[cookieName];
    const header = req.get(CSRF_HEADER);
    if (typeof cookie !== 'string' || !header || !safeEqual(cookie, header)) {
      throw AppError.forbidden('CSRF_INVALID');
    }
    next();
  };
}

export const requireCsrf: RequestHandler = csrfGuard(CSRF_COOKIE);
