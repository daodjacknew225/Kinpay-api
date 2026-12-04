import { randomBytes } from 'node:crypto';
import {
  ACCOUNT_PHOTO_MAX_BYTES,
  ACCOUNT_PHOTO_TYPES,
  SUPER_ADMIN_ROLE_KEY,
  fullName,
  shortName,
} from '../../domain';
import type {
  AdminDto,
  AdminMailResultDto,
  InviteAdminInput,
  UpdateAdminInput,
} from '../../domain';
import { env } from '../../config/env';
import { AppError } from '../../lib/app-error';
import { generateTemporaryPassword, hashPassword } from '../../lib/crypto';
import { IMAGE_EXTENSIONS, acceptedImageType } from '../../lib/images';
import { logger } from '../../lib/logger';
import { invitationEmail, passwordResetEmail } from '../../lib/mail-templates';
import { sendMail } from '../../lib/mailer';
import { prisma } from '../../lib/prisma';
import { deleteFile, saveFile, signedFileUrl } from '../../lib/storage';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import type { AuthenticatedAdmin } from '../../types/express';
import { recordAudit } from '../audit/audit.service';
import { INVITE_TTL_MS, PASSWORD_RESET_TTL_MS, createAdminToken } from '../auth/password.service';
import * as repo from './admins.repository';
import type { AdminFilter, AdminWithRole } from './admins.repository';

function toDto(a: AdminWithRole, now = new Date()): AdminDto {
  const invite = a.status === 'INVITED' ? a.tokens[0] : undefined;
  return {
    id: a.id,
    firstName: a.firstName,
    lastName: a.lastName,
    shortName: shortName(a.firstName, a.lastName),
    email: a.email,
    status: a.status,
    role: { id: a.role.id, name: a.role.name },
    lastLoginAt: a.lastLoginAt?.toISOString() ?? null,
    lastActiveAt: a.lastActiveAt?.toISOString() ?? null,
    createdAt: a.createdAt.toISOString(),
    lockedUntil: a.lockedUntil && a.lockedUntil > now ? a.lockedUntil.toISOString() : null,
    invitationExpiresAt: invite?.expiresAt.toISOString() ?? null,
    canDelete: invitationPending(a),
    photoUrl: a.photoKey ? signedFileUrl(a.photoKey).url : null,
  };
}

const label = (a: { firstName: string; lastName: string }) => shortName(a.firstName, a.lastName);

/** Un Super Admin n'est modifiable que par un Super Admin (SPECS §5, règle 6). */
function assertCanManage(target: AdminWithRole, actor: AuthenticatedAdmin): void {
  if (target.role.key === SUPER_ADMIN_ROLE_KEY && !actor.isSuperAdmin) {
    throw AppError.forbidden('SUPER_ADMIN_PROTECTED');
  }
}

async function findOrFail(tx: Tx, id: string): Promise<AdminWithRole> {
  const admin = await repo.findAdmin(tx, id);
  if (!admin) throw AppError.notFound();
  return admin;
}

/** Invitation jamais acceptée : l'invité ne s'est encore jamais connecté (D22). */
function invitationPending(a: { status: string; lastLoginAt: Date | null }): boolean {
  return a.status !== 'ACTIVE' && a.lastLoginAt === null;
}

/**
 * Prépare l'invitation : nouveau mot de passe temporaire (à changer à la première connexion),
 * valable 48 h. L'expiration est portée par un jeton INVITE ; les précédents sont invalidés.
 */
async function issueInvitation(tx: Tx, adminId: string, actorId: string): Promise<string> {
  const temporaryPassword = generateTemporaryPassword();
  await tx.admin.update({
    where: { id: adminId },
    data: {
      passwordHash: await hashPassword(temporaryPassword),
      mustChangePassword: true,
      failedLoginCount: 0,
      lockedUntil: null,
    },
  });
  await createAdminToken(tx, adminId, 'INVITE', INVITE_TTL_MS, actorId);
  return temporaryPassword;
}

function sendInvitation(
  admin: AdminWithRole,
  temporaryPassword: string,
  actor: AuthenticatedAdmin,
): Promise<boolean> {
  return sendMail(
    invitationEmail({
      to: admin.email,
      firstName: admin.firstName,
      roleName: admin.role.name,
      invitedBy: fullName(actor.firstName, actor.lastName),
      loginUrl: `${env().WEB_ORIGIN}/admin/connexion`,
      temporaryPassword,
    }),
  );
}

/**
 * E-mail qui n'a pas pu partir (D37) : inscrit au journal (hors transaction, l'action est déjà
 * enregistrée) pour que l'équipe le voie, et signalé à la console par emailSent = false.
 */
async function withMailResult(
  admin: AdminWithRole,
  sent: boolean,
  what: string,
  ctx: RequestContext,
): Promise<AdminMailResultDto> {
  if (!sent) {
    await recordAudit(prisma(), ctx, {
      action: 'EMAIL_NOT_SENT',
      targetType: 'ADMIN',
      targetId: admin.id,
      targetLabel: label(admin),
      detail: `${what} : l'e-mail n'a pas pu partir (à renvoyer)`,
    });
  }
  return { ...toDto(admin), emailSent: sent };
}

export async function listAdmins(filter: AdminFilter): Promise<AdminDto[]> {
  const now = new Date();
  return (await repo.listAdmins(prisma(), filter)).map((a) => toDto(a, now));
}

/**
 * Invite un administrateur : lien à usage unique valable 48 h envoyé par e-mail.
 * Une nouvelle invitation pour une adresse déjà invitée remplace la précédente.
 */
export async function inviteAdmin(
  input: InviteAdminInput,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<AdminMailResultDto> {
  const { admin, temporaryPassword } = await prisma().$transaction(async (tx) => {
    const role = await tx.role.findUnique({ where: { id: input.roleId } });
    if (!role)
      throw AppError.badRequest('VALIDATION_ERROR', 'Ce rôle n’existe pas.', {
        roleId: 'Rôle inconnu.',
      });
    if (role.key === SUPER_ADMIN_ROLE_KEY && !actor.isSuperAdmin)
      throw AppError.forbidden('SUPER_ADMIN_PROTECTED');

    const existing = await repo.findAdminByEmail(tx, input.email);
    if (existing && existing.status !== 'INVITED') throw AppError.conflict('EMAIL_ALREADY_USED');
    if (existing) assertCanManage(existing, actor);

    const saved = existing
      ? await tx.admin.update({
          where: { id: existing.id },
          data: { firstName: input.firstName, lastName: input.lastName, roleId: role.id },
        })
      : await tx.admin.create({
          data: {
            firstName: input.firstName,
            lastName: input.lastName,
            email: input.email,
            roleId: role.id,
            status: 'INVITED',
          },
        });

    const temporaryPassword = await issueInvitation(tx, saved.id, actor.id);
    await recordAudit(tx, ctx, {
      action: 'ADMIN_INVITED',
      targetType: 'ADMIN',
      targetId: saved.id,
      targetLabel: label(saved),
      detail: `Rôle : ${role.name}${existing ? ' (invitation renvoyée)' : ''}`,
      after: { email: saved.email, roleId: role.id, status: saved.status },
    });
    return { admin: await findOrFail(tx, saved.id), temporaryPassword };
  });

  const sent = await sendInvitation(admin, temporaryPassword, actor);
  return withMailResult(admin, sent, 'Invitation', ctx);
}

/**
 * Modifie le prénom, le nom, le rôle ou le statut d'un administrateur.
 * Règles : pas de modification de son propre rôle ni de sa propre désactivation ;
 * un Super Admin n'est modifiable que par un Super Admin ; il reste toujours au moins un Super Admin actif.
 * Réactiver un compte dont l'invitation n'a jamais été acceptée le remet au statut « Invité ».
 */
export async function updateAdmin(
  id: string,
  input: UpdateAdminInput,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<AdminDto> {
  return prisma().$transaction(async (tx) => {
    const target = await findOrFail(tx, id);

    const firstName = input.firstName ?? target.firstName;
    const lastName = input.lastName ?? target.lastName;
    const nameChange = firstName !== target.firstName || lastName !== target.lastName;
    const roleChange = input.roleId !== undefined && input.roleId !== target.roleId;
    const wantsEnable = input.status === 'ACTIVE' && target.status === 'DISABLED';
    const wantsDisable = input.status === 'DISABLED' && target.status !== 'DISABLED';

    if (roleChange && target.id === actor.id) throw AppError.forbidden('SELF_ROLE_CHANGE');
    if (wantsDisable && target.id === actor.id) throw AppError.forbidden('SELF_DISABLE');
    if (input.status === 'ACTIVE' && target.status === 'INVITED') {
      throw AppError.conflict('INVITED_ADMIN_STATUS');
    }
    if (nameChange || roleChange || wantsEnable || wantsDisable) assertCanManage(target, actor);

    const newRole = roleChange ? await tx.role.findUnique({ where: { id: input.roleId! } }) : null;
    if (roleChange && !newRole)
      throw AppError.badRequest('VALIDATION_ERROR', 'Ce rôle n’existe pas.', {
        roleId: 'Rôle inconnu.',
      });
    if (newRole?.key === SUPER_ADMIN_ROLE_KEY && !actor.isSuperAdmin)
      throw AppError.forbidden('SUPER_ADMIN_PROTECTED');

    const losesSuperAdmin =
      target.role.key === SUPER_ADMIN_ROLE_KEY &&
      target.status === 'ACTIVE' &&
      (wantsDisable || (roleChange && newRole?.key !== SUPER_ADMIN_ROLE_KEY));
    if (losesSuperAdmin && (await repo.countActiveSuperAdmins(tx, target.id)) === 0) {
      throw AppError.conflict('LAST_SUPER_ADMIN');
    }

    // Un invité désactivé avant sa première connexion redevient « Invité » (invitation à renvoyer).
    const wasInvited =
      wantsEnable &&
      invitationPending(target) &&
      (await tx.adminToken.count({ where: { adminId: id, type: 'INVITE' } })) > 0;
    const newStatus = wantsDisable
      ? 'DISABLED'
      : wantsEnable
        ? wasInvited
          ? 'INVITED'
          : 'ACTIVE'
        : undefined;

    await tx.admin.update({
      where: { id },
      data: {
        firstName: nameChange ? firstName : undefined,
        lastName: nameChange ? lastName : undefined,
        roleId: roleChange ? input.roleId : undefined,
        status: newStatus,
      },
    });
    const updated = await findOrFail(tx, id);
    const targetLabel = label(updated);

    if (nameChange) {
      await recordAudit(tx, ctx, {
        action: 'ADMIN_UPDATED',
        targetType: 'ADMIN',
        targetId: id,
        targetLabel,
        detail: `${fullName(target.firstName, target.lastName)} → ${fullName(firstName, lastName)}`,
        before: { firstName: target.firstName, lastName: target.lastName },
        after: { firstName, lastName },
      });
    }

    if (newStatus) {
      if (newStatus === 'DISABLED') {
        await tx.refreshToken.updateMany({
          where: { adminId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await tx.adminToken.updateMany({
          where: { adminId: id, usedAt: null },
          data: { usedAt: new Date() },
        });
      }
      await recordAudit(tx, ctx, {
        action: newStatus === 'DISABLED' ? 'ADMIN_DISABLED' : 'ADMIN_ENABLED',
        targetType: 'ADMIN',
        targetId: id,
        targetLabel,
        detail:
          newStatus === 'DISABLED'
            ? 'Sessions ouvertes fermées'
            : newStatus === 'INVITED'
              ? 'Invitation à renvoyer'
              : undefined,
        before: { status: target.status },
        after: { status: newStatus },
      });
    }

    if (roleChange) {
      await recordAudit(tx, ctx, {
        action: 'ADMIN_ROLE_CHANGED',
        targetType: 'ADMIN',
        targetId: id,
        targetLabel,
        detail: `${target.role.name} → ${updated.role.name}`,
        before: { roleId: target.roleId, roleName: target.role.name },
        after: { roleId: updated.roleId, roleName: updated.role.name },
      });
    }

    return toDto(updated);
  });
}

/** Renvoie l'invitation d'un invité qui ne s'est pas encore connecté : nouveau mot de passe temporaire de 48 h, l'ancien ne fonctionne plus. */
export async function resendInvite(
  id: string,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<AdminMailResultDto> {
  const { admin, temporaryPassword } = await prisma().$transaction(async (tx) => {
    const target = await findOrFail(tx, id);
    assertCanManage(target, actor);
    if (target.status === 'ACTIVE') throw AppError.conflict('INVITATION_NOT_PENDING');
    if (target.status === 'DISABLED') throw AppError.conflict('INVITATION_DISABLED');

    const temporaryPassword = await issueInvitation(tx, id, actor.id);
    await recordAudit(tx, ctx, {
      action: 'ADMIN_INVITE_RESENT',
      targetType: 'ADMIN',
      targetId: id,
      targetLabel: label(target),
      detail: `Nouveau mot de passe temporaire envoyé à ${target.email} (valable 48 h)`,
    });
    return { admin: await findOrFail(tx, id), temporaryPassword };
  });

  const sent = await sendInvitation(admin, temporaryPassword, actor);
  return withMailResult(admin, sent, 'Invitation renvoyée', ctx);
}

/**
 * Annule une invitation jamais acceptée : l'administrateur est supprimé (ses jetons aussi, par cascade).
 * Un administrateur qui s'est déjà connecté n'est jamais supprimé, seulement désactivé.
 */
export async function cancelInvite(
  id: string,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<void> {
  await prisma().$transaction(async (tx) => {
    const target = await findOrFail(tx, id);
    assertCanManage(target, actor);
    if (!invitationPending(target)) throw AppError.conflict('INVITATION_NOT_PENDING');

    await tx.admin.delete({ where: { id } });
    await recordAudit(tx, ctx, {
      action: 'ADMIN_INVITE_CANCELLED',
      targetType: 'ADMIN',
      targetId: id,
      targetLabel: label(target),
      detail: `${target.email} · rôle ${target.role.name}`,
      before: { email: target.email, roleId: target.roleId, status: target.status },
    });
  });
}

/** Lève le blocage de 30 minutes posé après 5 essais incorrects. */
export async function unlockAdmin(
  id: string,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<AdminDto> {
  return prisma().$transaction(async (tx) => {
    const target = await findOrFail(tx, id);
    assertCanManage(target, actor);
    if (!target.lockedUntil || target.lockedUntil <= new Date()) {
      throw AppError.conflict('ADMIN_NOT_LOCKED');
    }
    await tx.admin.update({ where: { id }, data: { failedLoginCount: 0, lockedUntil: null } });
    await recordAudit(tx, ctx, {
      action: 'ADMIN_UNLOCKED',
      targetType: 'ADMIN',
      targetId: id,
      targetLabel: label(target),
      detail: 'Blocage levé avant son expiration',
      before: { lockedUntil: target.lockedUntil.toISOString() },
      after: { lockedUntil: null },
    });
    return toDto(await findOrFail(tx, id));
  });
}

/**
 * Envoie à un administrateur actif un lien de réinitialisation du mot de passe (valable 1 h)
 * et ferme ses sessions ouvertes. Son mot de passe actuel reste valable jusqu'à l'utilisation du lien.
 */
export async function sendPasswordReset(
  id: string,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<AdminMailResultDto> {
  const { admin, token } = await prisma().$transaction(async (tx) => {
    const target = await findOrFail(tx, id);
    if (target.id === actor.id) throw AppError.forbidden('SELF_PASSWORD_RESET');
    assertCanManage(target, actor);
    if (target.status !== 'ACTIVE') throw AppError.conflict('ADMIN_NOT_ACTIVE');

    const t = await createAdminToken(tx, id, 'PASSWORD_RESET', PASSWORD_RESET_TTL_MS, actor.id);
    await tx.refreshToken.updateMany({
      where: { adminId: id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await recordAudit(tx, ctx, {
      action: 'ADMIN_PASSWORD_RESET_SENT',
      targetType: 'ADMIN',
      targetId: id,
      targetLabel: label(target),
      detail: `Lien envoyé à ${target.email} (valable 1 h) · sessions ouvertes fermées`,
    });
    return { admin: target, token: t };
  });

  const sent = await sendMail(
    passwordResetEmail({
      to: admin.email,
      firstName: admin.firstName,
      url: `${env().WEB_ORIGIN}/admin/reinitialiser?token=${encodeURIComponent(token)}`,
      requestedBy: fullName(actor.firstName, actor.lastName),
    }),
  );
  return withMailResult(admin, sent, 'Lien de réinitialisation', ctx);
}

// ── Photo de profil (D35) ─────────────────────────────────────

async function removePhotoFile(key: string | null): Promise<void> {
  if (!key) return;
  try {
    await deleteFile(key);
  } catch (err) {
    logger.warn({ err, key }, 'Ancienne photo non supprimée');
  }
}

/**
 * Remplace la photo d'un administrateur : la sienne (tout administrateur), ou celle d'un collègue
 * (« Administrateurs : modifier », vérifié par la route ; un Super Admin n'est modifiable que par
 * un Super Admin). JPEG, PNG ou WebP, 1 Mo au plus ; l'ancien fichier est supprimé.
 */
export async function setAdminPhoto(
  id: string,
  contentType: string | undefined,
  body: unknown,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<AdminDto> {
  const type = acceptedImageType(contentType, body, ACCOUNT_PHOTO_TYPES, ACCOUNT_PHOTO_MAX_BYTES);
  if (!type) throw AppError.badRequest('ACCOUNT_PHOTO_INVALID');
  const target = await findOrFail(prisma(), id);
  if (id !== actor.id) assertCanManage(target, actor);
  const key = `administrateurs/photos/${id}-${randomBytes(6).toString('hex')}.${IMAGE_EXTENSIONS[type]}`;
  await saveFile(key, body as Buffer);
  const updated = await prisma().$transaction(async (tx) => {
    await tx.admin.update({ where: { id }, data: { photoKey: key } });
    await recordAudit(tx, ctx, {
      action: 'ADMIN_PHOTO_UPDATED',
      targetType: 'ADMIN',
      targetId: id,
      targetLabel: label(target),
      detail: `${target.photoKey ? 'Photo remplacée' : 'Photo ajoutée'}${id === actor.id ? ' (sa propre photo)' : ''}`,
    });
    return findOrFail(tx, id);
  });
  await removePhotoFile(target.photoKey);
  return toDto(updated);
}

export async function removeAdminPhoto(
  id: string,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<void> {
  const target = await findOrFail(prisma(), id);
  if (id !== actor.id) assertCanManage(target, actor);
  if (!target.photoKey) return;
  await prisma().$transaction(async (tx) => {
    await tx.admin.update({ where: { id }, data: { photoKey: null } });
    await recordAudit(tx, ctx, {
      action: 'ADMIN_PHOTO_UPDATED',
      targetType: 'ADMIN',
      targetId: id,
      targetLabel: label(target),
      detail: `Photo retirée${id === actor.id ? ' (sa propre photo)' : ''}`,
    });
  });
  await removePhotoFile(target.photoKey);
}
