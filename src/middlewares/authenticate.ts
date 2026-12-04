import { ALL_PERMISSIONS, SUPER_ADMIN_ROLE_KEY, permissionKey } from '../domain';
import type { PermissionKey } from '../domain';
import type { RequestHandler } from 'express';
import { AppError } from '../lib/app-error';
import { prisma } from '../lib/prisma';
import { verifyAccessToken } from '../modules/auth/token.service';
import type { AuthenticatedAdmin } from '../types/express';

const ACTIVITY_THROTTLE_MS = 60_000;

interface AuthenticateOptions {
  /** Autorise la route même si l'administrateur doit encore changer son mot de passe. */
  allowPasswordChangeRequired?: boolean;
}

/** Charge l'administrateur et ses permissions depuis la base (les changements de rôle s'appliquent immédiatement). */
export async function loadAuthenticatedAdmin(adminId: string): Promise<AuthenticatedAdmin | null> {
  const admin = await prisma().admin.findUnique({
    where: { id: adminId },
    include: { role: { include: { permissions: { include: { permission: true } } } } },
  });
  if (!admin || admin.status !== 'ACTIVE') return null;

  const isSuperAdmin = admin.role.key === SUPER_ADMIN_ROLE_KEY;
  const permissions = new Set<PermissionKey>(
    isSuperAdmin
      ? ALL_PERMISSIONS.map((p) => permissionKey(p.screen, p.action))
      : admin.role.permissions.map((rp) =>
          permissionKey(rp.permission.screen, rp.permission.action),
        ),
  );

  if (!admin.lastActiveAt || Date.now() - admin.lastActiveAt.getTime() > ACTIVITY_THROTTLE_MS) {
    // « Dernière activité » (au plus une fois par minute), enregistrée AVANT l'action :
    // faite en parallèle, elle entrait en conflit avec la transaction de l'action (erreur 1020).
    await prisma()
      .admin.update({ where: { id: admin.id }, data: { lastActiveAt: new Date() } })
      .catch(() => undefined);
  }

  return {
    id: admin.id,
    firstName: admin.firstName,
    lastName: admin.lastName,
    email: admin.email,
    roleId: admin.roleId,
    roleKey: admin.role.key,
    roleName: admin.role.name,
    permissions,
    mustChangePassword: admin.mustChangePassword,
    isSuperAdmin,
    photoKey: admin.photoKey,
  };
}

/** Exige un JWT d'accès valide (en-tête Authorization: Bearer …). */
export function authenticate(options: AuthenticateOptions = {}): RequestHandler {
  return async (req, _res, next) => {
    const header = req.get('authorization');
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) throw AppError.unauthorized();

    const payload = verifyAccessToken(token);
    if (!payload) throw AppError.unauthorized();

    const admin = await loadAuthenticatedAdmin(payload.sub);
    if (!admin) throw AppError.unauthorized();

    if (admin.mustChangePassword && !options.allowPasswordChangeRequired) {
      throw AppError.forbidden('PASSWORD_CHANGE_REQUIRED');
    }

    req.admin = admin;
    next();
  };
}
