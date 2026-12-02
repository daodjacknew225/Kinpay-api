import { Router } from 'express';
import { authenticate } from './middlewares/authenticate';
import { requireAnyPermission, requirePermission } from './middlewares/require-permission';
import * as admins from './modules/admins/admins.controller';
import * as audit from './modules/audit/audit.controller';
import * as authController from './modules/auth/auth.controller';
import { authRoutes } from './modules/auth/auth.routes';
import * as files from './modules/files/files.controller';
import * as publicController from './modules/public/public.controller';
import * as roles from './modules/roles/roles.controller';
import * as settings from './modules/settings/settings.controller';

/** Table de routage de l'API. Chaque route /api/admin/* exige un JWT et la permission requise. */
export function apiRoutes(): Router {
  const api = Router();

  // ── Public ──────────────────────────────────────────────
  api.get('/public/site-settings', publicController.siteSettings);

  // ── Documents privés (lien signé de 5 min, voir lib/storage.ts) ──
  api.get('/files/*key', files.download);

  // ── Authentification ────────────────────────────────────
  api.use('/admin/auth', authRoutes());
  api.get('/admin/me', authenticate({ allowPasswordChangeRequired: true }), authController.me);

  // ── Routes protégées ────────────────────────────────────
  const admin = Router();
  admin.use(authenticate());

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

  admin.get('/audit', requirePermission('AUDIT', 'VIEW'), audit.list);
  admin.get('/audit/export.csv', requirePermission('AUDIT', 'VIEW'), audit.exportCsv);

  api.use('/admin', admin);
  return api;
}
