import pino from 'pino';

/**
 * Journal applicatif. Aucune donnée personnelle ni mot de passe :
 * pas de corps de requête, pas de paramètres d'URL, en-têtes sensibles masqués.
 */
export const logger = pino({
  level: process.env['LOG_LEVEL'] ?? (process.env['NODE_ENV'] === 'test' ? 'silent' : 'info'),
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-csrf-token"]',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.token',
      '*.email',
      '*.phone',
    ],
    censor: '[masqué]',
  },
});
