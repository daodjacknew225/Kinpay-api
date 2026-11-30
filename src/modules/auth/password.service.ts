import type { AdminTokenType } from '@prisma/client';
import { env } from '../../config/env';
import { AppError } from '../../lib/app-error';
import { hashPassword, randomToken, sha256, verifyPassword } from '../../lib/crypto';
import { passwordResetEmail } from '../../lib/mail-templates';
import { sendMail } from '../../lib/mailer';
import { prisma } from '../../lib/prisma';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { recordAudit } from '../audit/audit.service';

export const INVITE_TTL_MS = 48 * 3_600_000;
export const PASSWORD_RESET_TTL_MS = 3_600_000;

/** Crée un lien à usage unique ; les liens précédents du même type sont invalidés. */
export async function createAdminToken(
  tx: Tx,
  adminId: string,
  type: AdminTokenType,
  ttlMs: number,
  createdById: string | null,
): Promise<string> {
  await tx.adminToken.updateMany({
    where: { adminId, type, usedAt: null },
    data: { usedAt: new Date() },
  });
  const token = randomToken(32);
  await tx.adminToken.create({
    data: {
      adminId,
      type,
      hash: sha256(token),
      expiresAt: new Date(Date.now() + ttlMs),
      createdById,
    },
  });
  return token;
}

/** Consomme un lien valide (non expiré, non utilisé) ; sinon INVALID_TOKEN. */
async function consumeAdminToken(tx: Tx, token: string, type: AdminTokenType) {
  const record = await tx.adminToken.findUnique({
    where: { hash: sha256(token) },
    include: { admin: true },
  });
  if (!record || record.type !== type || record.usedAt || record.expiresAt <= new Date()) {
    throw AppError.badRequest('INVALID_TOKEN');
  }
  const { count } = await tx.adminToken.updateMany({
    where: { id: record.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (count === 0) throw AppError.badRequest('INVALID_TOKEN');
  return record;
}

/**
 * Mot de passe oublié : réponse identique que l'e-mail existe ou non.
 * Un e-mail n'est envoyé qu'aux administrateurs actifs.
 */
export async function requestPasswordReset(email: string, ctx: RequestContext): Promise<void> {
  const admin = await prisma().admin.findUnique({ where: { email } });
  if (!admin || admin.status !== 'ACTIVE') return;

  const token = await prisma().$transaction(async (tx) => {
    const t = await createAdminToken(tx, admin.id, 'PASSWORD_RESET', PASSWORD_RESET_TTL_MS, null);
    await recordAudit(tx, ctx, {
      adminId: null,
      action: 'PASSWORD_RESET_REQUESTED',
      targetType: 'ADMIN',
      targetId: admin.id,
      targetLabel: admin.email,
      detail: 'Lien envoyé par e-mail (valable 1 h)',
    });
    return t;
  });

  const url = `${env().WEB_ORIGIN}/admin/reinitialiser?token=${encodeURIComponent(token)}`;
  await sendMail(passwordResetEmail({ to: admin.email, firstName: admin.firstName, url }));
}

export async function resetPassword(
  token: string,
  password: string,
  ctx: RequestContext,
): Promise<void> {
  const passwordHash = await hashPassword(password);
  await prisma().$transaction(async (tx) => {
    const record = await consumeAdminToken(tx, token, 'PASSWORD_RESET');
    if (record.admin.status !== 'ACTIVE') throw AppError.badRequest('INVALID_TOKEN');
    await tx.admin.update({
      where: { id: record.adminId },
      data: { passwordHash, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null },
    });
    // Toutes les sessions ouvertes sont fermées.
    await tx.refreshToken.updateMany({
      where: { adminId: record.adminId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await recordAudit(tx, ctx, {
      adminId: record.adminId,
      action: 'PASSWORD_RESET',
      targetType: 'ADMIN',
      targetId: record.adminId,
      targetLabel: record.admin.email,
      detail: 'Sessions ouvertes fermées',
    });
  });
}

export async function acceptInvite(
  token: string,
  password: string,
  ctx: RequestContext,
): Promise<void> {
  const passwordHash = await hashPassword(password);
  await prisma().$transaction(async (tx) => {
    const record = await consumeAdminToken(tx, token, 'INVITE');
    if (record.admin.status !== 'INVITED') throw AppError.badRequest('INVALID_TOKEN');
    await tx.admin.update({
      where: { id: record.adminId },
      data: { passwordHash, status: 'ACTIVE', mustChangePassword: false },
    });
    await recordAudit(tx, ctx, {
      adminId: record.adminId,
      action: 'INVITE_ACCEPTED',
      targetType: 'ADMIN',
      targetId: record.adminId,
      targetLabel: record.admin.email,
      detail: 'Compte activé',
      before: { status: 'INVITED' },
      after: { status: 'ACTIVE' },
    });
  });
}

export async function changePassword(
  adminId: string,
  currentPassword: string,
  newPassword: string,
  ctx: RequestContext,
): Promise<void> {
  const admin = await prisma().admin.findUniqueOrThrow({ where: { id: adminId } });
  if (!admin.passwordHash || !(await verifyPassword(admin.passwordHash, currentPassword))) {
    throw AppError.badRequest('INVALID_CURRENT_PASSWORD', undefined, {
      currentPassword: 'Le mot de passe actuel est incorrect.',
    });
  }
  if (await verifyPassword(admin.passwordHash, newPassword)) {
    throw AppError.badRequest('PASSWORD_REUSE', undefined, {
      newPassword: "Le nouveau mot de passe doit être différent de l'actuel.",
    });
  }
  const passwordHash = await hashPassword(newPassword);
  await prisma().$transaction(async (tx) => {
    await tx.admin.update({
      where: { id: adminId },
      data: { passwordHash, mustChangePassword: false },
    });
    await recordAudit(tx, ctx, {
      action: 'PASSWORD_CHANGED',
      targetType: 'ADMIN',
      targetId: adminId,
      targetLabel: admin.email,
      detail: admin.mustChangePassword
        ? 'Changement obligatoire à la première connexion'
        : 'Changement volontaire',
    });
  });
}
