import { AUDIT_ACTIONS, auditActionLabel, maskIp, shortName } from '../../domain';
import type { AuditAction, AuditLogDto } from '../../domain';
import type { Prisma } from '@prisma/client';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { signedFileUrl } from '../../lib/storage';
import type { AuditLogWithAdmin } from './audit.repository';

export interface AuditEntry {
  action: AuditAction;
  targetType?: string;
  targetId?: string;
  targetLabel?: string;
  detail?: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  /** Remplace l'auteur du contexte (ex. null pour un échec de connexion). */
  adminId?: string | null;
}

/**
 * Écrit une ligne dans le journal d'audit.
 * Doit être appelé avec le client de la transaction qui effectue la modification (règle métier n° 2).
 */
export async function recordAudit(tx: Tx, ctx: RequestContext, entry: AuditEntry): Promise<void> {
  const definition = AUDIT_ACTIONS[entry.action];
  await tx.auditLog.create({
    data: {
      adminId: entry.adminId === undefined ? ctx.adminId : entry.adminId,
      type: definition.type,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      targetLabel: entry.targetLabel,
      detail: entry.detail,
      before: entry.before,
      after: entry.after,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    },
  });
}

/** Ligne du journal telle que la console l'affiche (journal d'audit, tableau de bord). */
export function toAuditLogDto(l: AuditLogWithAdmin): AuditLogDto {
  return {
    id: l.id,
    createdAt: l.createdAt.toISOString(),
    adminId: l.adminId,
    adminName: l.admin ? shortName(l.admin.firstName, l.admin.lastName) : null,
    adminPhotoUrl: l.admin?.photoKey ? signedFileUrl(l.admin.photoKey).url : null,
    type: l.type,
    action: l.action,
    actionLabel: auditActionLabel(l.action),
    targetType: l.targetType,
    targetId: l.targetId,
    targetLabel: l.targetLabel,
    detail: l.detail,
    ip: maskIp(l.ip),
  };
}
