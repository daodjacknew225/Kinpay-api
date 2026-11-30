import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate';
import { requireCsrf } from '../../middlewares/csrf';
import { authRateLimits } from '../../middlewares/rate-limit';
import * as auth from './auth.controller';

/** Routes /api/admin/auth/* — toutes soumises à une limitation de débit. */
export function authRoutes(): Router {
  const router = Router();
  const limit = authRateLimits();

  router.post('/login', limit.credentials, auth.login);
  router.post('/forgot-password', limit.credentials, auth.forgotPassword);
  router.post('/reset-password', limit.credentials, auth.resetPassword);
  router.post('/accept-invite', limit.credentials, auth.acceptInvite);
  router.post(
    '/change-password',
    limit.credentials,
    authenticate({ allowPasswordChangeRequired: true }),
    auth.changePassword,
  );

  router.post('/refresh', limit.session, requireCsrf, auth.refresh);
  router.post('/logout', limit.session, requireCsrf, auth.logout);

  return router;
}
