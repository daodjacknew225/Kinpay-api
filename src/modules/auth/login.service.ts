import { formatTime } from '../../domain';
import type { Admin } from '@prisma/client';
import { AppError } from '../../lib/app-error';
import { verifyDummyPassword, verifyPassword } from '../../lib/crypto';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { recordAudit } from '../audit/audit.service';

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_DURATION_MS = 30 * 60 * 1000;

/**
 * Résultat de l'étape de connexion.
 * Isolée dans ce service pour pouvoir ajouter une double authentification sans refonte :
 * il suffira de renvoyer { kind: 'second-factor-required', … } avant d'émettre les jetons.
 */
export type LoginResult = { kind: 'success'; admin: Admin };

/**
 * Vérifie l'e-mail et le mot de passe.
 * - Message d'erreur identique que l'e-mail existe ou non (INVALID_CREDENTIALS).
 * - 5 échecs consécutifs → compte bloqué 30 minutes.
 * - Chaque tentative (réussie ou non) est écrite dans le journal d'audit.
 */
export async function verifyCredentials(
  email: string,
  password: string,
  ctx: RequestContext,
): Promise<LoginResult> {
  const db = prisma();
  const admin = await db.admin.findUnique({ where: { email } });
  const now = new Date();

  // Un invité se connecte avec le mot de passe temporaire reçu par e-mail, tant que l'invitation n'a pas expiré.
  const invited = admin?.status === 'INVITED';
  const invitationValid =
    invited &&
    (await db.adminToken.count({
      where: { adminId: admin!.id, type: 'INVITE', usedAt: null, expiresAt: { gt: now } },
    })) > 0;

  // E-mail inconnu, invitation expirée ou compte désactivé
  if (!admin || !admin.passwordHash || (admin.status !== 'ACTIVE' && !invitationValid)) {
    await verifyDummyPassword(password);
    await db.$transaction((tx) =>
      recordAudit(tx, ctx, {
        adminId: null,
        action: 'LOGIN_FAILED',
        targetType: admin ? 'ADMIN' : 'ADMIN_EMAIL',
        targetId: admin?.id,
        targetLabel: email,
        detail: !admin ? 'E-mail inconnu' : invited ? 'Invitation expirée' : 'Compte désactivé',
      }),
    );
    throw AppError.unauthorized('INVALID_CREDENTIALS');
  }

  // Compte bloqué : on refuse même un mot de passe correct, avec le même message
  if (admin.lockedUntil && admin.lockedUntil > now) {
    await verifyDummyPassword(password);
    await db.$transaction((tx) =>
      recordAudit(tx, ctx, {
        adminId: null,
        action: 'LOGIN_FAILED',
        targetType: 'ADMIN',
        targetId: admin.id,
        targetLabel: email,
        detail: `Compte bloqué jusqu'à ${formatTime(admin.lockedUntil!)}`,
      }),
    );
    throw AppError.unauthorized('INVALID_CREDENTIALS');
  }

  const valid = await verifyPassword(admin.passwordHash, password);

  if (!valid) {
    await db.$transaction(async (tx) => {
      // Si un blocage précédent a expiré, le compteur repart de zéro.
      const base = admin.lockedUntil ? 0 : admin.failedLoginCount;
      const attempts = base + 1;
      const lock = attempts >= MAX_FAILED_ATTEMPTS;
      await tx.admin.update({
        where: { id: admin.id },
        data: lock
          ? { failedLoginCount: 0, lockedUntil: new Date(now.getTime() + LOCK_DURATION_MS) }
          : { failedLoginCount: attempts, lockedUntil: null },
      });
      await recordAudit(tx, ctx, {
        adminId: null,
        action: 'LOGIN_FAILED',
        targetType: 'ADMIN',
        targetId: admin.id,
        targetLabel: email,
        detail: attempts === 1 ? '1er essai incorrect' : `${attempts}e essai incorrect`,
      });
      if (lock) {
        await recordAudit(tx, ctx, {
          adminId: null,
          action: 'ADMIN_LOCKED',
          targetType: 'ADMIN',
          targetId: admin.id,
          targetLabel: email,
          detail: `${MAX_FAILED_ATTEMPTS} essais incorrects : blocage de 30 minutes`,
        });
      }
    });
    throw AppError.unauthorized('INVALID_CREDENTIALS');
  }

  const updated = await db.$transaction(async (tx) => {
    const a = await tx.admin.update({
      where: { id: admin.id },
      data: {
        failedLoginCount: 0,
        lockedUntil: null,
        lastLoginAt: now,
        lastActiveAt: now,
        status: invited ? 'ACTIVE' : undefined,
      },
    });
    if (invited) {
      // Première connexion d'un invité : le compte devient actif (changement de mot de passe exigé ensuite).
      await tx.adminToken.updateMany({
        where: { adminId: admin.id, type: 'INVITE', usedAt: null },
        data: { usedAt: now },
      });
      await recordAudit(tx, ctx, {
        adminId: admin.id,
        action: 'INVITE_ACCEPTED',
        targetType: 'ADMIN',
        targetId: admin.id,
        targetLabel: email,
        detail: 'Première connexion avec le mot de passe temporaire',
        before: { status: 'INVITED' },
        after: { status: 'ACTIVE' },
      });
    }
    await recordAudit(tx, ctx, {
      adminId: admin.id,
      action: 'LOGIN_SUCCEEDED',
      targetType: 'ADMIN',
      targetId: admin.id,
      targetLabel: '—',
      detail: 'Identifiants corrects',
    });
    return a;
  });

  return { kind: 'success', admin: updated };
}
