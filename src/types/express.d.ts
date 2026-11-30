import type { PermissionKey } from '../domain';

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
}

declare global {
  namespace Express {
    interface Request {
      admin?: AuthenticatedAdmin;
    }
  }
}

export {};
