import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env';
import { AppError } from '../../lib/app-error';
import { randomToken, sha256 } from '../../lib/crypto';
import { prisma } from '../../lib/prisma';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { recordAudit } from '../audit/audit.service';

/**
 * Sessions des titulaires (D43) : même principe que celles des administrateurs (jeton d'accès
 * court + jeton de rafraîchissement opaque, haché, en rotation), mais une audience JWT distincte :
 * un jeton de titulaire n'ouvre jamais la console, et inversement.
 */
const ISSUER = 'kinpay-api';
const AUDIENCE = 'kinpay-account';

export interface AccountAccessPayload {
  accountId: string;
  familyId: string;
}

export function signAccountAccessToken(
  accountId: string,
  familyId: string,
): { token: string; expiresIn: number } {
  const expiresIn = env().JWT_ACCESS_TTL_SECONDS;
  const token = jwt.sign({ fid: familyId }, env().JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    subject: accountId,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn,
  });
  return { token, expiresIn };
}

export function verifyAccountAccessToken(token: string): AccountAccessPayload | null {
  try {
    const payload = jwt.verify(token, env().JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    if (typeof payload === 'string' || typeof payload.sub !== 'string') return null;
    const fid: unknown = payload['fid'];
    if (typeof fid !== 'string') return null;
    return { accountId: payload.sub, familyId: fid };
  } catch {
    return null;
  }
}

export interface IssuedSession {
  token: string;
  familyId: string;
  expiresAt: Date;
}

export async function issueAccountSession(
  accountId: string,
  ctx: RequestContext,
  familyId: string = randomUUID(),
): Promise<IssuedSession> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + env().REFRESH_TOKEN_TTL_DAYS * 86_400_000);
  await prisma().accountSession.create({
    data: {
      accountId,
      hash: sha256(token),
      familyId,
      expiresAt,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    },
  });
  return { token, familyId, expiresAt };
}

/** Ferme les sessions d'un titulaire (toutes, ou toutes sauf une famille). */
export async function revokeAccountSessions(
  tx: Tx,
  accountId: string,
  exceptFamilyId?: string,
): Promise<void> {
  const where: Prisma.AccountSessionWhereInput = { accountId, revokedAt: null };
  if (exceptFamilyId) where.familyId = { not: exceptFamilyId };
  await tx.accountSession.updateMany({ where, data: { revokedAt: new Date() } });
}

/**
 * Rotation du jeton de rafraîchissement. Un jeton déjà utilisé ferme toute sa famille
 * (signe probable de vol) ; un compte bloqué ou sans code PIN ne peut plus rafraîchir.
 */
export async function rotateAccountSession(
  token: string,
  ctx: RequestContext,
): Promise<{ accountId: string; session: IssuedSession }> {
  const db = prisma();
  const existing = await db.accountSession.findUnique({ where: { hash: sha256(token) } });
  if (!existing) throw AppError.unauthorized('REFRESH_INVALID');

  if (existing.revokedAt) {
    await db.$transaction(async (tx) => {
      const { count } = await tx.accountSession.updateMany({
        where: { familyId: existing.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count > 0) {
        await recordAudit(tx, ctx, {
          adminId: null,
          action: 'ACCOUNT_SESSION_REUSED',
          targetType: 'ACCOUNT',
          targetId: existing.accountId,
          detail: 'Jeton de session réutilisé : les sessions de cette connexion ont été fermées',
        });
      }
    });
    throw AppError.unauthorized('REFRESH_INVALID');
  }

  if (existing.expiresAt <= new Date()) throw AppError.unauthorized('REFRESH_INVALID');

  const account = await db.account.findUnique({
    where: { id: existing.accountId },
    select: { status: true, pinHash: true },
  });
  if (account?.status !== 'ACTIVE' || !account.pinHash) {
    throw AppError.unauthorized('REFRESH_INVALID');
  }

  // Révocation conditionnelle : protège contre deux rafraîchissements simultanés du même jeton.
  const { count } = await db.accountSession.updateMany({
    where: { id: existing.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count === 0) throw AppError.unauthorized('REFRESH_INVALID');

  const session = await issueAccountSession(existing.accountId, ctx, existing.familyId);
  return { accountId: existing.accountId, session };
}

/** Déconnexion : ferme la famille du jeton présenté. */
export async function revokeAccountSession(token: string): Promise<void> {
  const existing = await prisma().accountSession.findUnique({ where: { hash: sha256(token) } });
  if (!existing) return;
  await prisma().accountSession.updateMany({
    where: { familyId: existing.familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
