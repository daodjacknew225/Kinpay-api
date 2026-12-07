import type { AccountType, PermissionKey } from '../domain';

export interface AuthenticatedAdmin {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  roleId: string;
  roleKey: string | null;
  roleName: string;
  permissions: ReadonlySet<PermissionKey>;
  mustChangePassword: boolean;
  isSuperAdmin: boolean;
  /** Photo de profil (clé du stockage privé), null = initiales (D35). */
  photoKey: string | null;
}

/** Titulaire connecté à son espace web (D43). */
export interface AuthenticatedAccount {
  id: string;
  type: AccountType;
  /** Famille de la session (jeton de rafraîchissement) qui a émis le jeton d'accès. */
  sessionFamilyId: string;
}

declare global {
  namespace Express {
    interface Request {
      admin?: AuthenticatedAdmin;
      account?: AuthenticatedAccount;
    }
  }
}

export {};
