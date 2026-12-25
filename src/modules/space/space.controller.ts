import {
  activateSchema,
  changePinSchema,
  savedRecipientSchema,
  savedRecipientUpdateSchema,
  signupSchema,
  spaceLoginSchema,
  spaceTransactionsQuerySchema,
  transferPreviewSchema,
  transferSchema,
} from '../../domain';
import type { SpaceLoginResponse } from '../../domain';
import type { Account } from '@prisma/client';
import type { CookieOptions, Request, Response } from 'express';
import { env } from '../../config/env';
import { AppError } from '../../lib/app-error';
import { randomToken } from '../../lib/crypto';
import { prisma } from '../../lib/prisma';
import { param, parse, requestContext } from '../../lib/request';
import { SPACE_CSRF_COOKIE } from '../../middlewares/csrf';
import type { AuthenticatedAccount } from '../../types/express';
import * as auth from './space-auth.service';
import * as space from './space.service';
import * as transfers from './transfers.service';
import {
  issueAccountSession,
  revokeAccountSession,
  rotateAccountSession,
  signAccountAccessToken,
} from './space-token.service';
import type { IssuedSession } from './space-token.service';

export const SPACE_REFRESH_COOKIE = 'kp_space';
const SPACE_REFRESH_COOKIE_PATH = '/api/me/auth';

function cookieBase(): CookieOptions {
  return { secure: env().COOKIE_SECURE, sameSite: 'strict' };
}

function setSessionCookies(res: Response, session: IssuedSession): void {
  res.cookie(SPACE_REFRESH_COOKIE, session.token, {
    ...cookieBase(),
    httpOnly: true,
    path: SPACE_REFRESH_COOKIE_PATH,
    expires: session.expiresAt,
  });
  // Cookie CSRF lisible par le front (double soumission)
  res.cookie(SPACE_CSRF_COOKIE, randomToken(24), {
    ...cookieBase(),
    httpOnly: false,
    path: '/',
    expires: session.expiresAt,
  });
}

function clearSessionCookies(res: Response): void {
  res.clearCookie(SPACE_REFRESH_COOKIE, {
    ...cookieBase(),
    httpOnly: true,
    path: SPACE_REFRESH_COOKIE_PATH,
  });
  res.clearCookie(SPACE_CSRF_COOKIE, { ...cookieBase(), path: '/' });
}

async function sessionResponse(
  account: Account,
  session: IssuedSession,
): Promise<SpaceLoginResponse> {
  const access = signAccountAccessToken(account.id, session.familyId);
  const me = auth.toSpaceMe(account, await auth.spacePhotoUrl(account));
  return { accessToken: access.token, expiresIn: access.expiresIn, me };
}

async function openSession(req: Request, res: Response, account: Account): Promise<void> {
  const session = await issueAccountSession(account.id, requestContext(req));
  setSessionCookies(res, session);
  res.json(await sessionResponse(account, session));
}

function currentAccount(req: Request): AuthenticatedAccount {
  if (!req.account) throw AppError.unauthorized();
  return req.account;
}

// ── /api/me/auth ──────────────────────────────────────────────

export async function signup(req: Request, res: Response): Promise<void> {
  await auth.signup(parse(signupSchema, req.body), requestContext(req));
  res.status(204).end();
}

export async function activate(req: Request, res: Response): Promise<void> {
  const account = await auth.activate(parse(activateSchema, req.body), requestContext(req));
  await openSession(req, res, account);
}

export async function login(req: Request, res: Response): Promise<void> {
  const account = await auth.login(parse(spaceLoginSchema, req.body), requestContext(req));
  await openSession(req, res, account);
}

export async function refresh(req: Request, res: Response): Promise<void> {
  const token: unknown = req.cookies?.[SPACE_REFRESH_COOKIE];
  if (typeof token !== 'string' || !token) {
    clearSessionCookies(res);
    throw AppError.unauthorized('REFRESH_INVALID');
  }
  try {
    const { accountId, session } = await rotateAccountSession(token, requestContext(req));
    const account = await prisma().account.findUniqueOrThrow({ where: { id: accountId } });
    setSessionCookies(res, session);
    res.json(await sessionResponse(account, session));
  } catch (err) {
    clearSessionCookies(res);
    throw err;
  }
}

export async function logout(req: Request, res: Response): Promise<void> {
  const token: unknown = req.cookies?.[SPACE_REFRESH_COOKIE];
  if (typeof token === 'string' && token) await revokeAccountSession(token);
  clearSessionCookies(res);
  res.status(204).end();
}

// ── /api/me ───────────────────────────────────────────────────

export async function me(req: Request, res: Response): Promise<void> {
  const account = await prisma().account.findUnique({ where: { id: currentAccount(req).id } });
  if (!account) throw AppError.unauthorized();
  res.json(auth.toSpaceMe(account, await auth.spacePhotoUrl(account)));
}

export async function changePin(req: Request, res: Response): Promise<void> {
  const { id, sessionFamilyId } = currentAccount(req);
  await auth.changePin(id, sessionFamilyId, parse(changePinSchema, req.body), requestContext(req));
  res.status(204).end();
}

export async function wallets(req: Request, res: Response): Promise<void> {
  res.json(await space.spaceWallets(currentAccount(req).id));
}

export async function transactions(req: Request, res: Response): Promise<void> {
  const q = parse(spaceTransactionsQuerySchema, req.query);
  res.json(await space.spaceTransactions(currentAccount(req).id, q));
}

export async function transaction(req: Request, res: Response): Promise<void> {
  res.json(await space.spaceTransaction(currentAccount(req).id, param(req, 'id')));
}

// ── Envois entre clients et carnet (C1) ───────────────────────

export async function transferPreview(req: Request, res: Response): Promise<void> {
  const input = parse(transferPreviewSchema, req.body);
  res.json(await transfers.previewTransfer(currentAccount(req).id, input));
}

export async function transfer(req: Request, res: Response): Promise<void> {
  const input = parse(transferSchema, req.body);
  res
    .status(201)
    .json(await transfers.transfer(currentAccount(req).id, input, requestContext(req)));
}

export async function recipients(req: Request, res: Response): Promise<void> {
  res.json(await transfers.listRecipients(currentAccount(req).id));
}

export async function addRecipient(req: Request, res: Response): Promise<void> {
  const input = parse(savedRecipientSchema, req.body);
  res.status(201).json(await transfers.addRecipient(currentAccount(req).id, input));
}

export async function updateRecipient(req: Request, res: Response): Promise<void> {
  const input = parse(savedRecipientUpdateSchema, req.body);
  res.json(await transfers.updateRecipient(currentAccount(req).id, param(req, 'id'), input));
}

export async function removeRecipient(req: Request, res: Response): Promise<void> {
  await transfers.removeRecipient(currentAccount(req).id, param(req, 'id'));
  res.status(204).end();
}
