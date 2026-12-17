import express, { Router } from 'express';
import {
  ACCOUNT_PHOTO_MAX_BYTES,
  ACCOUNT_PHOTO_TYPES,
  CURRENCY_LOGO_MAX_BYTES,
  CURRENCY_LOGO_TYPES,
} from './domain';
import { authenticate } from './middlewares/authenticate';
import { requireAnyPermission, requirePermission } from './middlewares/require-permission';
import * as accounts from './modules/accounts/accounts.controller';
import * as admins from './modules/admins/admins.controller';
import * as audit from './modules/audit/audit.controller';
import * as authController from './modules/auth/auth.controller';
import { authRoutes } from './modules/auth/auth.routes';
import * as dashboard from './modules/dashboard/dashboard.controller';
import * as files from './modules/files/files.controller';
import * as kyc from './modules/kyc/kyc.controller';
import * as nfc from './modules/nfc/nfc.controller';
import * as publicController from './modules/public/public.controller';
import * as roles from './modules/roles/roles.controller';
import * as settings from './modules/settings/settings.controller';
import { spaceRoutes } from './modules/space/space.routes';
import * as mobileMoney from './modules/mobile-money/mobile-money.controller';
import * as crypto from './modules/mobile-money/crypto.controller';
import * as cards from './modules/cards/cards.controller';
import * as transactions from './modules/transactions/transactions.controller';

/** Table de routage de l'API. Chaque route /api/admin/* exige un JWT et la permission requise. */
export function apiRoutes(): Router {
  const api = Router();

  // ── Public ──────────────────────────────────────────────
  api.get('/public/site-settings', publicController.siteSettings);
  api.get('/public/currencies/:code/logo', publicController.currencyLogo);
  api.get('/public/crypto/:asset/logo', publicController.cryptoLogo);

  // ── Documents privés (lien signé de 5 min, voir lib/storage.ts) ──
  api.get('/files/*key', files.download);

  // ── Authentification ────────────────────────────────────
  api.use('/admin/auth', authRoutes());
  api.get('/admin/me', authenticate({ allowPasswordChangeRequired: true }), authController.me);
  // Sa propre photo de profil (D35) : image envoyée telle quelle, 1 Mo au plus
  const photoBody = express.raw({ type: [...ACCOUNT_PHOTO_TYPES], limit: ACCOUNT_PHOTO_MAX_BYTES });
  api.put('/admin/me/photo', authenticate(), photoBody, admins.uploadMyPhoto);
  api.delete('/admin/me/photo', authenticate(), admins.removeMyPhoto);

  // ── Espaces web des titulaires (D43) ────────────────────
  api.use('/me', spaceRoutes());

  // ── Routes protégées ────────────────────────────────────
  const admin = Router();
  admin.use(authenticate());

  // Tableau de bord (SPECS écran 2, D38) : chaque bloc suit en plus la permission de son écran
  admin.get('/dashboard', requirePermission('DASHBOARD', 'VIEW'), dashboard.get);

  // Aussi lisible avec « Administrateurs : voir » : la page Administrateurs filtre et attribue les rôles (D21).
  admin.get('/roles', requireAnyPermission(['ROLES', 'VIEW'], ['ADMINS', 'VIEW']), roles.list);
  admin.post('/roles', requirePermission('ROLES', 'EDIT'), roles.create);
  admin.put('/roles/:id/permissions', requirePermission('ROLES', 'EDIT'), roles.updatePermissions);

  admin.get('/admins', requirePermission('ADMINS', 'VIEW'), admins.list);
  admin.post('/admins/invite', requirePermission('ADMINS', 'EDIT'), admins.invite);
  admin.patch('/admins/:id', requirePermission('ADMINS', 'EDIT'), admins.update);
  admin.delete('/admins/:id', requirePermission('ADMINS', 'DELETE'), admins.cancelInvite);
  admin.post('/admins/:id/resend-invite', requirePermission('ADMINS', 'EDIT'), admins.resendInvite);
  admin.post('/admins/:id/unlock', requirePermission('ADMINS', 'EDIT'), admins.unlock);
  admin.put(
    '/admins/:id/photo',
    requirePermission('ADMINS', 'EDIT'),
    photoBody,
    admins.uploadPhoto,
  );
  admin.delete('/admins/:id/photo', requirePermission('ADMINS', 'EDIT'), admins.removePhoto);
  admin.post(
    '/admins/:id/send-password-reset',
    requirePermission('ADMINS', 'EDIT'),
    admins.sendPasswordReset,
  );

  // Paramètres (D3 : devises et taux, frais et plafonds KYC, modules ; D24)
  admin.get(
    '/settings',
    requireAnyPermission(['CURRENCIES', 'VIEW'], ['FEES', 'VIEW'], ['MODULES', 'VIEW']),
    settings.get,
  );
  admin.post(
    '/settings/currencies',
    requirePermission('CURRENCIES', 'EDIT'),
    settings.createCurrency,
  );
  admin.get(
    '/settings/currencies/:code',
    requirePermission('CURRENCIES', 'VIEW'),
    settings.currencyDetail,
  );
  // Logo (D31) : l'image est envoyée telle quelle (corps brut), 200 Ko au plus
  admin.put(
    '/settings/currencies/:code/logo',
    requirePermission('CURRENCIES', 'EDIT'),
    express.raw({ type: [...CURRENCY_LOGO_TYPES], limit: CURRENCY_LOGO_MAX_BYTES }),
    settings.uploadLogo,
  );
  admin.delete(
    '/settings/currencies/:code/logo',
    requirePermission('CURRENCIES', 'EDIT'),
    settings.removeLogo,
  );
  admin.get(
    '/settings/currencies/:code/market-rate',
    requirePermission('CURRENCIES', 'VIEW'),
    settings.marketRate,
  );
  admin.patch(
    '/settings/currencies/:code',
    requirePermission('CURRENCIES', 'EDIT'),
    settings.updateCurrency,
  );
  admin.post(
    '/settings/exchange-rates',
    requirePermission('CURRENCIES', 'EDIT'),
    settings.createExchangeRate,
  );
  admin.put('/settings/fees', requirePermission('FEES', 'EDIT'), settings.updateFees);
  admin.put('/settings/limits', requirePermission('FEES', 'EDIT'), settings.updateLimits);
  admin.put('/settings/modules/:key', requirePermission('MODULES', 'EDIT'), settings.updateModule);
  // Cours automatiques (D48) : marché ± marge, chaque jour
  admin.get(
    '/settings/rate-automation',
    requirePermission('CURRENCIES', 'VIEW'),
    settings.rateAutomation,
  );
  admin.put(
    '/settings/rate-automation',
    requirePermission('CURRENCIES', 'EDIT'),
    settings.updateRateAutomation,
  );
  admin.post(
    '/settings/rate-automation/run',
    requirePermission('CURRENCIES', 'EDIT'),
    settings.runRateAutomation,
  );
  // Crypto money (D50) : paires crypto / réseau proposées aux clients
  admin.get('/settings/crypto-offers', requirePermission('CURRENCIES', 'VIEW'), crypto.offers);
  admin.put(
    '/settings/crypto-offers',
    requirePermission('CURRENCIES', 'EDIT'),
    crypto.updateOffers,
  );
  // Logo d'une crypto (commun à ses réseaux) : image envoyée telle quelle, 200 Ko au plus
  admin.put(
    '/settings/crypto-offers/logos/:asset',
    requirePermission('CURRENCIES', 'EDIT'),
    express.raw({ type: [...CURRENCY_LOGO_TYPES], limit: CURRENCY_LOGO_MAX_BYTES }),
    crypto.uploadLogo,
  );
  admin.delete(
    '/settings/crypto-offers/logos/:asset',
    requirePermission('CURRENCIES', 'EDIT'),
    crypto.removeLogo,
  );
  // Cartes virtuelles (D51) : ouverture du service, une ou plusieurs cartes, minimums
  admin.get('/settings/virtual-cards', requirePermission('MODULES', 'VIEW'), cards.settings);
  admin.put('/settings/virtual-cards', requirePermission('MODULES', 'EDIT'), cards.updateSettings);
  // Mobile money hors RDC (D47) : pays, taux de leur devise, grilles de frais par pays
  admin.get(
    '/settings/partner-countries',
    requireAnyPermission(['CURRENCIES', 'VIEW'], ['FEES', 'VIEW']),
    mobileMoney.partnerCountries,
  );
  admin.patch(
    '/settings/partner-countries/:code',
    requirePermission('CURRENCIES', 'EDIT'),
    mobileMoney.updatePartnerCountry,
  );
  admin.put(
    '/settings/partner-countries/:code/fees',
    requirePermission('FEES', 'EDIT'),
    mobileMoney.updatePartnerCountryFees,
  );
  admin.post(
    '/settings/partner-currencies/:code/rate',
    requirePermission('CURRENCIES', 'EDIT'),
    mobileMoney.setPartnerCurrencyRate,
  );

  // Comptes : clients, agents, marchands (SPECS écrans 3 et 4 ; D3 : PIN et blocage = modifier)
  admin.get('/accounts', requirePermission('ACCOUNTS', 'VIEW'), accounts.list);
  admin.get('/accounts/export.csv', requirePermission('ACCOUNTS', 'VIEW'), accounts.exportCsv);
  admin.post('/accounts', requirePermission('ACCOUNTS', 'EDIT'), accounts.create);
  admin.get('/accounts/:id', requirePermission('ACCOUNTS', 'VIEW'), accounts.detail);
  admin.post('/accounts/:id/block', requirePermission('ACCOUNTS', 'EDIT'), accounts.block);
  admin.post('/accounts/:id/unblock', requirePermission('ACCOUNTS', 'EDIT'), accounts.unblock);
  admin.post('/accounts/:id/reset-pin', requirePermission('ACCOUNTS', 'EDIT'), accounts.resetPin);
  // Code d'activation de l'espace web, remis en main propre (D43)
  admin.post(
    '/accounts/:id/activation-code',
    requirePermission('ACCOUNTS', 'EDIT'),
    accounts.activationCode,
  );
  // Photo du compte (D33) : l'image est envoyée telle quelle (corps brut), 1 Mo au plus
  admin.put(
    '/accounts/:id/photo',
    requirePermission('ACCOUNTS', 'EDIT'),
    express.raw({ type: [...ACCOUNT_PHOTO_TYPES], limit: ACCOUNT_PHOTO_MAX_BYTES }),
    accounts.uploadPhoto,
  );
  admin.delete('/accounts/:id/photo', requirePermission('ACCOUNTS', 'EDIT'), accounts.removePhoto);
  admin.get('/accounts/:id/notes', requirePermission('ACCOUNTS', 'VIEW'), accounts.notes);
  admin.post('/accounts/:id/notes', requirePermission('ACCOUNTS', 'EDIT'), accounts.addNote);

  // Validation KYC (SPECS écran 5, D36) : examen « voir », décision « valider »,
  // demande de complément et dépôt d'un dossier « modifier »
  admin.get('/kyc', requirePermission('KYC', 'VIEW'), kyc.list);
  admin.get('/kyc/:id', requirePermission('KYC', 'VIEW'), kyc.detail);
  admin.get('/kyc/:id/documents/:docId/url', requirePermission('KYC', 'VIEW'), kyc.documentUrl);
  admin.post('/kyc/:id/approve', requirePermission('KYC', 'APPROVE'), kyc.approve);
  admin.post('/kyc/:id/reject', requirePermission('KYC', 'APPROVE'), kyc.reject);
  admin.post('/kyc/:id/request-info', requirePermission('KYC', 'EDIT'), kyc.requestInfo);
  admin.post('/accounts/:id/kyc', requirePermission('KYC', 'EDIT'), kyc.submit);

  // Puces NFC (D34) : consultation « voir », toute modification « modifier »
  admin.get('/nfc/chips', requirePermission('NFC', 'VIEW'), nfc.listChips);
  admin.post('/nfc/chips', requirePermission('NFC', 'EDIT'), nfc.registerChip);
  admin.get('/nfc/chips/:id', requirePermission('NFC', 'VIEW'), nfc.getChip);
  admin.patch('/nfc/chips/:id', requirePermission('NFC', 'EDIT'), nfc.updateChip);
  admin.post('/nfc/chips/:id/uid', requirePermission('NFC', 'EDIT'), nfc.changeUid);
  admin.post('/nfc/chips/:id/replace', requirePermission('NFC', 'EDIT'), nfc.replaceChip);
  admin.post('/nfc/chips/:id/status', requirePermission('NFC', 'EDIT'), nfc.changeStatus);
  admin.get('/nfc/transactions', requirePermission('NFC', 'VIEW'), nfc.listTransactions);

  // Portefeuilles et grand livre (D41) : consultation « voir », approvisionnement « modifier »,
  // ajustement et contre-passation « valider »
  const tx = (action: 'VIEW' | 'EDIT' | 'APPROVE') => requirePermission('TRANSACTIONS', action);
  admin.get('/transactions', tx('VIEW'), transactions.list);
  admin.get('/transactions/ledger-check', tx('VIEW'), transactions.ledgerCheck);
  admin.get('/transactions/fee-quote', tx('EDIT'), transactions.feeQuote);
  // Mobile money par le partenaire de paiement SasPay (D45)
  admin.get('/transactions/mobile-money', tx('VIEW'), mobileMoney.list);
  admin.get('/transactions/mobile-money/availability', tx('VIEW'), mobileMoney.availability);
  admin.get('/transactions/mobile-money/:id', tx('VIEW'), mobileMoney.detail);
  admin.post('/transactions/mobile-money/deposits', tx('EDIT'), mobileMoney.adminDeposit);
  admin.post('/transactions/mobile-money/withdrawals', tx('EDIT'), mobileMoney.adminWithdrawal);
  // Cartes virtuelles (D51) : consultation « voir », gel « modifier », résiliation et
  // régularisation d'une opération sans réponse de l'émetteur « valider »
  admin.get('/transactions/virtual-cards', tx('VIEW'), cards.adminList);
  admin.get('/transactions/virtual-cards/:id', tx('VIEW'), cards.adminDetail);
  admin.get('/transactions/virtual-cards/:id/movements', tx('VIEW'), cards.adminTransactions);
  admin.post('/transactions/virtual-cards/:id/freeze', tx('EDIT'), cards.adminFreeze);
  admin.post('/transactions/virtual-cards/:id/unfreeze', tx('EDIT'), cards.adminUnfreeze);
  admin.post('/transactions/virtual-cards/:id/terminate', tx('APPROVE'), cards.adminTerminate);
  admin.post('/transactions/virtual-card-operations/:id/resolve', tx('APPROVE'), cards.resolve);
  admin.get('/transactions/:id', tx('VIEW'), transactions.detail);
  admin.post('/transactions/agent-funding', tx('EDIT'), transactions.fundAgent);
  admin.post('/transactions/agent-defunding', tx('EDIT'), transactions.defundAgent);
  admin.post('/transactions/deposits', tx('EDIT'), transactions.deposit);
  admin.post('/transactions/withdrawals', tx('EDIT'), transactions.withdraw);
  admin.post('/transactions/adjustments', tx('APPROVE'), transactions.adjust);
  admin.post('/transactions/:id/reverse', tx('APPROVE'), transactions.reverse);
  admin.get('/accounts/:id/wallets', tx('VIEW'), transactions.accountWallets);

  admin.get('/audit', requirePermission('AUDIT', 'VIEW'), audit.list);
  admin.get('/audit/export.csv', requirePermission('AUDIT', 'VIEW'), audit.exportCsv);

  api.use('/admin', admin);
  return api;
}
