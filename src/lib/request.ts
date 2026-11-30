import type { Request } from 'express';
import type { z } from 'zod';
import type { AuthenticatedAdmin } from '../types/express';
import { AppError } from './app-error';

export interface RequestContext {
  adminId: string | null;
  ip: string | null;
  userAgent: string | null;
}

/** Contexte d'audit d'une requête : auteur, adresse IP, navigateur. */
export function requestContext(req: Request): RequestContext {
  return {
    adminId: req.admin?.id ?? null,
    ip: req.ip ?? null,
    userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  };
}

/** Administrateur authentifié (le middleware authenticate garantit sa présence). */
export function currentAdmin(req: Request): AuthenticatedAdmin {
  if (!req.admin) throw AppError.unauthorized();
  return req.admin;
}

/** Valide une entrée avec Zod ; l'erreur est convertie en 400 par le gestionnaire d'erreurs. */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  return schema.parse(data);
}

/** Paramètre de route obligatoire (Express 5 peut typer les paramètres comme string | string[]). */
export function param(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string' || value.length === 0) throw AppError.notFound();
  return value;
}
