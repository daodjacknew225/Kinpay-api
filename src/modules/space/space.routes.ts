import { Router } from 'express';
import { authenticateAccount, requireAccountType } from '../../middlewares/authenticate-account';
import { SPACE_CSRF_COOKIE, csrfGuard } from '../../middlewares/csrf';
import { authRateLimits } from '../../middlewares/rate-limit';
import * as mobileMoney from '../mobile-money/mobile-money.controller';
import * as crypto from '../mobile-money/crypto.controller';
import * as cards from '../cards/cards.controller';
import * as kyc from '../kyc/kyc.controller';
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

  // Vérification d'identité : dossier KYC déposé par le titulaire (D52), examiné dans la console
  router.get('/kyc', authenticateAccount, kyc.spaceKyc);
  router.post('/kyc', limit.session, authenticateAccount, kyc.spaceSubmit);

  // Espace client : envois entre clients et carnet de destinataires (C1)
  const client = [authenticateAccount, requireAccountType('CLIENT')];
  router.post('/transfers/preview', limit.session, ...client, space.transferPreview);
  router.post('/transfers', limit.session, ...client, space.transfer);
  router.get('/recipients', ...client, space.recipients);
  router.post('/recipients', limit.session, ...client, space.addRecipient);
  router.put('/recipients/:id', ...client, space.updateRecipient);
  router.delete('/recipients/:id', ...client, space.removeRecipient);

  // Espace client : mobile money par le partenaire de paiement SasPay (D45)
  router.get('/mobile-money/availability', ...client, mobileMoney.availability);
  router.get('/mobile-money/quote', ...client, mobileMoney.quote);
  router.post('/mobile-money/deposits', limit.session, ...client, mobileMoney.spaceDeposit);
  router.post(
    '/mobile-money/hosted-deposits',
    limit.session,
    ...client,
    mobileMoney.spaceHostedDeposit,
  );
  router.post(
    '/mobile-money/withdrawals',
    limit.credentials,
    ...client,
    mobileMoney.spaceWithdrawal,
  );
  router.get('/mobile-money/operations/:id', ...client, mobileMoney.spaceOperation);

  // Espace client : crypto money par le partenaire Fondeka (D50) ; suivi par /mobile-money/operations
  router.get('/crypto/availability', ...client, crypto.availability);
  router.get('/crypto/quote', ...client, crypto.quote);
  router.get('/crypto/prices', ...client, crypto.prices);
  router.get('/crypto/chart', ...client, crypto.chart);
  router.post('/crypto/deposits', limit.session, ...client, crypto.spaceDeposit);
  router.post('/crypto/withdrawals', limit.credentials, ...client, crypto.spaceWithdrawal);

  // Espace client : cartes virtuelles par l'émetteur ZiiroPay (D51)
  router.get('/cards', ...client, cards.list);
  router.get('/cards/quote', ...client, cards.quote);
  router.get('/cards/operations/:id', ...client, cards.operation);
  router.post('/cards', limit.credentials, ...client, cards.request);
  router.post('/cards/:id/fund', limit.credentials, ...client, cards.fund);
  router.post('/cards/:id/unload', limit.credentials, ...client, cards.unload);
  router.post('/cards/:id/freeze', limit.session, ...client, cards.freeze);
  router.post('/cards/:id/unfreeze', limit.credentials, ...client, cards.unfreeze);
  router.post('/cards/:id/reveal', limit.credentials, ...client, cards.reveal);
  router.post('/cards/:id/hide', limit.session, ...client, cards.hide);
  router.get('/cards/:id/transactions', ...client, cards.transactions);

  return router;
}
