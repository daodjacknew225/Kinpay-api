/**
 * Écrans × actions de la matrice de permissions (maquette Roles.dc.html).
 * Source unique pour l'API (middleware requirePermission) et le front (masquage).
 */

export const SCREENS = [
  'DASHBOARD',
  'ACCOUNTS',
  'KYC',
  'CURRENCIES',
  'FEES',
  'MODULES',
  'ADMINS',
  'ROLES',
  'AUDIT',
  'SUPPORT',
  'SITE_CONTENT',
  'NFC',
  'TRANSACTIONS',
] as const;
export type Screen = (typeof SCREENS)[number];

export const SCREEN_LABELS: Record<Screen, string> = {
  DASHBOARD: 'Tableau de bord',
  ACCOUNTS: 'Comptes',
  KYC: 'Validation KYC',
  CURRENCIES: 'Devises et taux',
  FEES: 'Frais et limites',
  MODULES: 'Modules',
  ADMINS: 'Administrateurs',
  ROLES: 'Rôles et permissions',
  AUDIT: "Journal d'audit",
  SUPPORT: 'Support',
  SITE_CONTENT: 'Contenu du site',
  NFC: 'Puces NFC',
  TRANSACTIONS: 'Transactions',
};

export const PERMISSION_ACTIONS = ['VIEW', 'EDIT', 'APPROVE', 'DELETE'] as const;
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

export const PERMISSION_ACTION_LABELS: Record<PermissionAction, string> = {
  VIEW: 'Voir',
  EDIT: 'Créer / modifier',
  APPROVE: 'Valider',
  DELETE: 'Supprimer',
};

/** Clé compacte d'une permission, ex. « ACCOUNTS:EDIT ». */
export type PermissionKey = `${Screen}:${PermissionAction}`;

export interface PermissionRef {
  screen: Screen;
  action: PermissionAction;
}

export function permissionKey(screen: Screen, action: PermissionAction): PermissionKey {
  return `${screen}:${action}`;
}

export function parsePermissionKey(key: PermissionKey): PermissionRef {
  const [screen, action] = key.split(':') as [Screen, PermissionAction];
  return { screen, action };
}

/** Toutes les combinaisons écran × action (52). */
export const ALL_PERMISSIONS: readonly PermissionRef[] = SCREENS.flatMap((screen) =>
  PERMISSION_ACTIONS.map((action) => ({ screen, action })),
);

/** Clé du rôle système Super Admin. */
export const SUPER_ADMIN_ROLE_KEY = 'SUPER_ADMIN';
