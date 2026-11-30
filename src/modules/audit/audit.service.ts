import { AUDIT_ACTIONS } from '../../domain';
import type { AuditAction } from '../../domain';
import type { Prisma } from '@prisma/client';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';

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
