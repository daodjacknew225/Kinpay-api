import { ERROR_MESSAGES } from '../domain';
import type { ApiErrorBody } from '../domain';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';

function limiter(limit: number, skipSuccessfulRequests: boolean) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    skipSuccessfulRequests,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => {
      const body: ApiErrorBody = {
        error: { code: 'TOO_MANY_REQUESTS', message: ERROR_MESSAGES.TOO_MANY_REQUESTS },
      };
      res.status(429).json(body);
    },
  });
}

/**
 * Limitation de débit sur /api/admin/auth/*, par adresse IP et par fenêtre de 15 minutes.
 * - credentials : routes qui reçoivent un mot de passe ou un lien (AUTH_RATE_LIMIT_MAX, 20 par défaut) ;
 * - session : rafraîchissement et déconnexion, appelés à chaque rechargement de page (10 × plus large).
 */
export function authRateLimits() {
  const max = env().AUTH_RATE_LIMIT_MAX;
  return {
    credentials: limiter(max, false),
    session: limiter(max * 10, false),
  };
}
