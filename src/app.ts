import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env';
import { logger } from './lib/logger';
import { prisma } from './lib/prisma';
import { saspayWebhook, webhookAlive } from './modules/mobile-money/mobile-money.controller';
import { fondekaWebhook } from './modules/mobile-money/crypto.controller';
import { ziiroWebhook } from './modules/cards/cards.controller';
import { errorHandler, notFoundHandler } from './middlewares/error-handler';
import { apiRoutes } from './routes';

/** Dépôt d'un dossier KYC : POST /api/admin/accounts/:id/kyc. */
const KYC_UPLOAD_PATH = /^\/api\/(admin\/accounts\/[^/]+|me)\/kyc$/;

export function createApp(): express.Express {
  const e = env();
  const app = express();

  const trustProxy = /^\d+$/.test(e.TRUST_PROXY) ? Number(e.TRUST_PROXY) : e.TRUST_PROXY;
  app.set('trust proxy', trustProxy);
  app.disable('x-powered-by');

  app.use(helmet());
  app.use(
    cors({
      origin: e.WEB_ORIGIN,
      credentials: true,
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
    }),
  );
  app.use(
    pinoHttp({
      logger,
      // Ni corps, ni paramètres d'URL (qui peuvent contenir un téléphone ou un e-mail recherché)
      serializers: {
        req: (req: { method: string; url: string }) => ({
          method: req.method,
          path: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url === '/api/health' },
    }),
  );
  // Notifications du partenaire de paiement : corps brut (signature calculée dessus, D45)
  app.post(
    '/api/webhooks/saspay',
    express.raw({ type: () => true, limit: '100kb' }),
    saspayWebhook,
  );
  app.get('/api/webhooks/saspay', webhookAlive);
  // Crypto money par Fondeka (D50) : même principe
  app.post(
    '/api/webhooks/fondeka',
    express.raw({ type: () => true, limit: '100kb' }),
    fondekaWebhook,
  );
  app.get('/api/webhooks/fondeka', webhookAlive);
  // Cartes virtuelles par ZiiroPay (D51) : notifications non signées, carte relue chez l'émetteur
  app.post(
    '/api/webhooks/ziiropay',
    express.raw({ type: () => true, limit: '100kb' }),
    ziiroWebhook,
  );
  app.get('/api/webhooks/ziiropay', webhookAlive);
  // JSON limité à 100 Ko, sauf le dépôt d'un dossier KYC (photos en base64, D36, D52) : 16 Mo
  const smallJson = express.json({ limit: '100kb' });
  const kycJson = express.json({ limit: '16mb' });
  app.use((req, res, next) =>
    KYC_UPLOAD_PATH.test(req.path) ? kycJson(req, res, next) : smallJson(req, res, next),
  );
  app.use(cookieParser());

  app.get('/api/health', async (_req, res) => {
    await prisma().$queryRaw`SELECT 1`;
    res.json({ status: 'ok' });
  });

  app.use('/api', apiRoutes());
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
