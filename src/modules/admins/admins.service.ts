import { SUPER_ADMIN_ROLE_KEY, fullName, shortName } from '../../domain';
import type { AdminDto, InviteAdminInput, UpdateAdminInput } from '../../domain';
import { env } from '../../config/env';
import { AppError } from '../../lib/app-error';
import { invitationEmail } from '../../lib/mail-templates';
import { sendMail } from '../../lib/mailer';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import type { AuthenticatedAdmin } from '../../types/express';
import { recordAudit } from '../audit/audit.service';
import { INVITE_TTL_MS, createAdminToken } from '../auth/password.service';
import * as repo from './admins.repository';
import type { AdminWithRole } from './admins.repository';

function toDto(a: AdminWithRole): AdminDto {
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
  };
}

export async function listAdmins(filter: { roleId?: string }): Promise<AdminDto[]> {
  return (await repo.listAdmins(prisma(), filter)).map(toDto);
}

/**
 * Invite un administrateur : lien à usage unique valable 48 h envoyé par e-mail.
 * Une nouvelle invitation pour une adresse déjà invitée remplace la précédente.
 */
export async function inviteAdmin(
  input: InviteAdminInput,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<AdminDto> {
  const { admin, token, roleName } = await prisma().$transaction(async (tx) => {
    const role = await tx.role.findUnique({ where: { id: input.roleId } });
    if (!role)
      throw AppError.badRequest('VALIDATION_ERROR', 'Ce rôle n’existe pas.', {
        roleId: 'Rôle inconnu.',
      });
    if (role.key === SUPER_ADMIN_ROLE_KEY && !actor.isSuperAdmin)
      throw AppError.forbidden('SUPER_ADMIN_PROTECTED');

    const existing = await repo.findAdminByEmail(tx, input.email);
    if (existing && existing.status !== 'INVITED') throw AppError.conflict('EMAIL_ALREADY_USED');

    const saved = existing
      ? await tx.admin.update({
          where: { id: existing.id },
          data: { firstName: input.firstName, lastName: input.lastName, roleId: role.id },
          include: { role: { select: { id: true, name: true, key: true } } },
        })
      : await tx.admin.create({
          data: {
            firstName: input.firstName,
            lastName: input.lastName,
            email: input.email,
            roleId: role.id,
            status: 'INVITED',
          },
          include: { role: { select: { id: true, name: true, key: true } } },
        });

    const t = await createAdminToken(tx, saved.id, 'INVITE', INVITE_TTL_MS, actor.id);
    await recordAudit(tx, ctx, {
      action: 'ADMIN_INVITED',
      targetType: 'ADMIN',
      targetId: saved.id,
      targetLabel: shortName(saved.firstName, saved.lastName),
      detail: `Rôle : ${role.name}${existing ? ' (invitation renvoyée)' : ''}`,
      after: { email: saved.email, roleId: role.id, status: saved.status },
    });
    return { admin: saved, token: t, roleName: role.name };
  });

  const url = `${env().WEB_ORIGIN}/admin/invitation?token=${encodeURIComponent(token)}`;
  await sendMail(
    invitationEmail({
      to: admin.email,
      firstName: admin.firstName,
      roleName,
      invitedBy: fullName(actor.firstName, actor.lastName),
      url,
    }),
  );
  return toDto(admin);
}

/**
 * Modifie le statut ou le rôle d'un administrateur.
 * Règles : pas de modification de son propre rôle ; un Super Admin n'est modifiable que par un Super Admin ;
 * il reste toujours au moins un Super Admin actif.
 */
export async function updateAdmin(
  id: string,
  input: UpdateAdminInput,
  actor: AuthenticatedAdmin,
  ctx: RequestContext,
): Promise<AdminDto> {
  return prisma().$transaction(async (tx) => {
    const target = await repo.findAdmin(tx, id);
    if (!target) throw AppError.notFound();

    const roleChange = input.roleId !== undefined && input.roleId !== target.roleId;
    const statusChange = input.status !== undefined && input.status !== target.status;

    if (roleChange && target.id === actor.id) throw AppError.forbidden('SELF_ROLE_CHANGE');
    if (statusChange && input.status === 'DISABLED' && target.id === actor.id)
      throw AppError.forbidden('SELF_DISABLE');

    const targetIsSuperAdmin = target.role.key === SUPER_ADMIN_ROLE_KEY;
    if ((roleChange || statusChange) && targetIsSuperAdmin && !actor.isSuperAdmin) {
      throw AppError.forbidden('SUPER_ADMIN_PROTECTED');
    }

    const newRole = roleChange ? await tx.role.findUnique({ where: { id: input.roleId! } }) : null;
    if (roleChange && !newRole)
      throw AppError.badRequest('VALIDATION_ERROR', 'Ce rôle n’existe pas.', {
        roleId: 'Rôle inconnu.',
      });
    if (newRole?.key === SUPER_ADMIN_ROLE_KEY && !actor.isSuperAdmin)
      throw AppError.forbidden('SUPER_ADMIN_PROTECTED');

    if (statusChange && target.status === 'INVITED' && input.status === 'ACTIVE') {
      throw AppError.conflict('INVITED_ADMIN_STATUS');
    }

    const losesSuperAdmin =
      targetIsSuperAdmin &&
      target.status === 'ACTIVE' &&
      ((statusChange && input.status === 'DISABLED') ||
        (roleChange && newRole?.key !== SUPER_ADMIN_ROLE_KEY));
    if (losesSuperAdmin && (await repo.countActiveSuperAdmins(tx, target.id)) === 0) {
      throw AppError.conflict('LAST_SUPER_ADMIN');
    }

    const updated = await tx.admin.update({
      where: { id },
      data: {
        roleId: roleChange ? input.roleId : undefined,
        status: statusChange ? input.status : undefined,
      },
      include: { role: { select: { id: true, name: true, key: true } } },
    });

    const label = shortName(target.firstName, target.lastName);

    if (statusChange) {
      if (input.status === 'DISABLED') {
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
        action: input.status === 'DISABLED' ? 'ADMIN_DISABLED' : 'ADMIN_ENABLED',
        targetType: 'ADMIN',
        targetId: id,
        targetLabel: label,
        detail: input.status === 'DISABLED' ? 'Sessions ouvertes fermées' : undefined,
        before: { status: target.status },
        after: { status: updated.status },
      });
    }

    if (roleChange) {
      await recordAudit(tx, ctx, {
        action: 'ADMIN_ROLE_CHANGED',
        targetType: 'ADMIN',
        targetId: id,
        targetLabel: label,
        detail: `${target.role.name} → ${updated.role.name}`,
        before: { roleId: target.roleId, roleName: target.role.name },
        after: { roleId: updated.roleId, roleName: updated.role.name },
      });
    }

    return toDto(updated);
  });
}
