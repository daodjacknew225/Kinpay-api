import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env';
import { AppError } from '../../lib/app-error';
import { randomToken, sha256 } from '../../lib/crypto';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { recordAudit } from '../audit/audit.service';

const ISSUER = 'kinpay-api';
const AUDIENCE = 'kinpay-admin';

export interface AccessTokenPayload {
  sub: string;
}

// ── Jeton d'accès (JWT court, 15 min) ─────────────────────────

export function signAccessToken(adminId: string): { token: string; expiresIn: number } {
  const expiresIn = env().JWT_ACCESS_TTL_SECONDS;
  const token = jwt.sign({}, env().JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    subject: adminId,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn,
  });
  return { token, expiresIn };
}

export function verifyAccessToken(token: string): AccessTokenPayload | null {
  try {
    const payload = jwt.verify(token, env().JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    if (typeof payload === 'string' || typeof payload.sub !== 'string') return null;
    return { sub: payload.sub };
  } catch {
    return null;
  }
}

// ── Jeton de rafraîchissement (opaque, haché en base, rotation) ──

export interface IssuedRefreshToken {
  token: string;
  expiresAt: Date;
}

export async function issueRefreshToken(
  adminId: string,
  ctx: RequestContext,
  familyId: string = randomUUID(),
): Promise<IssuedRefreshToken> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + env().REFRESH_TOKEN_TTL_DAYS * 86_400_000);
  await prisma().refreshToken.create({
    data: {
      adminId,
      hash: sha256(token),
      familyId,
      expiresAt,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    },
  });
  return { token, expiresAt };
}

/**
 * Échange un jeton de rafraîchissement contre un nouveau (rotation).
 * Un jeton déjà utilisé révoque toute sa famille : signe probable de vol.
 */
export async function rotateRefreshToken(
  token: string,
  ctx: RequestContext,
): Promise<{ adminId: string; refresh: IssuedRefreshToken }> {
  const db = prisma();
  const existing = await db.refreshToken.findUnique({ where: { hash: sha256(token) } });
  if (!existing) throw AppError.unauthorized('REFRESH_INVALID');

  if (existing.revokedAt) {
    await db.$transaction(async (tx) => {
      await tx.refreshToken.updateMany({
        where: { familyId: existing.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await recordAudit(tx, ctx, {
        adminId: existing.adminId,
        action: 'REFRESH_TOKEN_REUSED',
        targetType: 'ADMIN',
        targetId: existing.adminId,
        detail: 'Toutes les sessions de cette connexion ont été fermées',
      });
    });
    throw AppError.unauthorized('REFRESH_INVALID');
  }

  if (existing.expiresAt <= new Date()) throw AppError.unauthorized('REFRESH_INVALID');

  const admin = await db.admin.findUnique({
    where: { id: existing.adminId },
    select: { status: true },
  });
  if (admin?.status !== 'ACTIVE') throw AppError.unauthorized('REFRESH_INVALID');

  // Révocation conditionnelle : protège contre deux rafraîchissements simultanés du même jeton.
  const { count } = await db.refreshToken.updateMany({
    where: { id: existing.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count === 0) throw AppError.unauthorized('REFRESH_INVALID');

  const refresh = await issueRefreshToken(existing.adminId, ctx, existing.familyId);
  return { adminId: existing.adminId, refresh };
}

/** Révoque un jeton (déconnexion) ; renvoie l'administrateur concerné s'il existe. */
export async function revokeRefreshToken(token: string): Promise<string | null> {
  const existing = await prisma().refreshToken.findUnique({ where: { hash: sha256(token) } });
  if (!existing) return null;
  await prisma().refreshToken.updateMany({
    where: { familyId: existing.familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return existing.adminId;
}
