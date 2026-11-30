import {
  acceptInviteSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
} from '../../domain';
import type { LoginResponse } from '../../domain';
import type { CookieOptions, Request, Response } from 'express';
import { env } from '../../config/env';
import { AppError } from '../../lib/app-error';
import { randomToken } from '../../lib/crypto';
import { prisma } from '../../lib/prisma';
import { currentAdmin, parse, requestContext } from '../../lib/request';
import { loadAuthenticatedAdmin } from '../../middlewares/authenticate';
import { CSRF_COOKIE } from '../../middlewares/csrf';
import { recordAudit } from '../audit/audit.service';
import { verifyCredentials } from './login.service';
import { buildMe } from './me.service';
import * as passwords from './password.service';
import {
  issueRefreshToken,
  revokeRefreshToken,
  rotateRefreshToken,
  signAccessToken,
} from './token.service';
import type { IssuedRefreshToken } from './token.service';

export const REFRESH_COOKIE = 'kp_refresh';
const REFRESH_COOKIE_PATH = '/api/admin/auth';

function cookieBase(): CookieOptions {
  return { secure: env().COOKIE_SECURE, sameSite: 'strict' };
}

function setSessionCookies(res: Response, refresh: IssuedRefreshToken): void {
  res.cookie(REFRESH_COOKIE, refresh.token, {
    ...cookieBase(),
    httpOnly: true,
    path: REFRESH_COOKIE_PATH,
    expires: refresh.expiresAt,
  });
  // Cookie CSRF lisible par le front (double soumission)
  res.cookie(CSRF_COOKIE, randomToken(24), {
    ...cookieBase(),
    httpOnly: false,
    path: '/',
    expires: refresh.expiresAt,
  });
}

function clearSessionCookies(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, { ...cookieBase(), httpOnly: true, path: REFRESH_COOKIE_PATH });
  res.clearCookie(CSRF_COOKIE, { ...cookieBase(), path: '/' });
}

async function sessionResponse(adminId: string): Promise<LoginResponse> {
  const admin = await loadAuthenticatedAdmin(adminId);
  if (!admin) throw AppError.unauthorized('REFRESH_INVALID');
  const access = signAccessToken(adminId);
  return { accessToken: access.token, expiresIn: access.expiresIn, me: await buildMe(admin) };
}

export async function login(req: Request, res: Response): Promise<void> {
  const { email, password } = parse(loginSchema, req.body);
  const ctx = requestContext(req);
  const result = await verifyCredentials(email, password, ctx);
  const refresh = await issueRefreshToken(result.admin.id, ctx);
  setSessionCookies(res, refresh);
  res.json(await sessionResponse(result.admin.id));
}

export async function refresh(req: Request, res: Response): Promise<void> {
  const token: unknown = req.cookies?.[REFRESH_COOKIE];
  if (typeof token !== 'string' || !token) {
    clearSessionCookies(res);
    throw AppError.unauthorized('REFRESH_INVALID');
  }
  try {
    const { adminId, refresh: next } = await rotateRefreshToken(token, requestContext(req));
    setSessionCookies(res, next);
    res.json(await sessionResponse(adminId));
  } catch (err) {
    clearSessionCookies(res);
    throw err;
  }
}

export async function logout(req: Request, res: Response): Promise<void> {
  const token: unknown = req.cookies?.[REFRESH_COOKIE];
  if (typeof token === 'string' && token) {
    const adminId = await revokeRefreshToken(token);
    if (adminId) {
      const ctx = { ...requestContext(req), adminId };
      await prisma().$transaction((tx) =>
        recordAudit(tx, ctx, {
          action: 'LOGOUT',
          targetType: 'ADMIN',
          targetId: adminId,
          targetLabel: '—',
        }),
      );
    }
  }
  clearSessionCookies(res);
  res.status(204).end();
}

export async function forgotPassword(req: Request, res: Response): Promise<void> {
  const { email } = parse(forgotPasswordSchema, req.body);
  await passwords.requestPasswordReset(email, requestContext(req));
  res.status(202).json({
    message:
      'Si un compte administrateur actif correspond à cette adresse, un e-mail de réinitialisation a été envoyé.',
  });
}

export async function resetPassword(req: Request, res: Response): Promise<void> {
  const { token, password } = parse(resetPasswordSchema, req.body);
  await passwords.resetPassword(token, password, requestContext(req));
  res.status(204).end();
}

export async function acceptInvite(req: Request, res: Response): Promise<void> {
  const { token, password } = parse(acceptInviteSchema, req.body);
  await passwords.acceptInvite(token, password, requestContext(req));
  res.status(204).end();
}

export async function changePassword(req: Request, res: Response): Promise<void> {
  const admin = currentAdmin(req);
  const { currentPassword, newPassword } = parse(changePasswordSchema, req.body);
  await passwords.changePassword(admin.id, currentPassword, newPassword, requestContext(req));
  const reloaded = await loadAuthenticatedAdmin(admin.id);
  if (!reloaded) throw AppError.unauthorized();
  res.json(await buildMe(reloaded));
}

export async function me(req: Request, res: Response): Promise<void> {
  res.json(await buildMe(currentAdmin(req)));
}
