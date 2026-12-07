import { Router } from 'express';
import { authenticateAccount, requireAccountType } from '../../middlewares/authenticate-account';
import { SPACE_CSRF_COOKIE, csrfGuard } from '../../middlewares/csrf';
import { authRateLimits } from '../../middlewares/rate-limit';
import * as space from './space.controller';

/**
 * Espaces web des titulaires (D43) : /api/me/*. Sessions distinctes de celles des administrateurs
 * (audience JWT et cookies propres) ; chaque titulaire ne voit que ses propres données.
 */
export function spaceRoutes(): Router {
  const router = Router();
  const limit = authRateLimits();
  const csrf = csrfGuard(SPACE_CSRF_COOKIE);

  router.post('/auth/signup', limit.credentials, space.signup);
  router.post('/auth/activate', limit.credentials, space.activate);
  router.post('/auth/login', limit.credentials, space.login);
  router.post('/auth/refresh', limit.session, csrf, space.refresh);
  router.post('/auth/logout', limit.session, csrf, space.logout);

  router.get('/', authenticateAccount, space.me);
  router.put('/pin', limit.credentials, authenticateAccount, space.changePin);
  router.get('/wallets', authenticateAccount, space.wallets);
  router.get('/transactions', authenticateAccount, space.transactions);
  router.get('/transactions/:id', authenticateAccount, space.transaction);

  // Espace client : envois entre clients et carnet de destinataires (C1)
  const client = [authenticateAccount, requireAccountType('CLIENT')];
  router.post('/transfers/preview', limit.session, ...client, space.transferPreview);
  router.post('/transfers', limit.session, ...client, space.transfer);
  router.get('/recipients', ...client, space.recipients);
  router.post('/recipients', limit.session, ...client, space.addRecipient);
  router.put('/recipients/:id', ...client, space.updateRecipient);
  router.delete('/recipients/:id', ...client, space.removeRecipient);

  return router;
}
