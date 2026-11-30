import { permissionKey } from '../domain';
import type { PermissionAction, Screen } from '../domain';
import type { RequestHandler } from 'express';
import { AppError } from '../lib/app-error';

/** Refuse la requête (403) si le rôle de l'administrateur n'a pas la permission écran × action. */
export function requirePermission(screen: Screen, action: PermissionAction): RequestHandler {
  const key = permissionKey(screen, action);
  return (req, _res, next) => {
    if (!req.admin) throw AppError.unauthorized();
    if (!req.admin.permissions.has(key)) throw AppError.forbidden();
    next();
  };
}

/** Variante : au moins une des permissions. */
export function requireAnyPermission(...refs: [Screen, PermissionAction][]): RequestHandler {
  const keys = refs.map(([s, a]) => permissionKey(s, a));
  return (req, _res, next) => {
    if (!req.admin) throw AppError.unauthorized();
    if (!keys.some((k) => req.admin!.permissions.has(k))) throw AppError.forbidden();
    next();
  };
}
