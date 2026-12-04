import {
  AUDIT_TYPE_LABELS,
  auditActionLabel,
  auditQuerySchema,
  formatDateTime,
  maskIp,
  shortName,
} from '../../domain';
import type { AuditListResponse, AuditLogDto } from '../../domain';
import type { Request, Response } from 'express';
import { toCsv } from '../../lib/csv';
import { prisma } from '../../lib/prisma';
import { signedFileUrl } from '../../lib/storage';
import { parse } from '../../lib/request';
import * as repo from './audit.repository';
import type { AuditLogWithAdmin } from './audit.repository';

const EXPORT_MAX_ROWS = 50_000;

function toDto(l: AuditLogWithAdmin): AuditLogDto {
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

/** GET /api/admin/audit — lecture seule ; aucune route ne modifie ni ne supprime le journal. */
export async function list(req: Request, res: Response): Promise<void> {
  const q = parse(auditQuerySchema, req.query);
  const db = prisma();
  const [total, logs, authors] = await Promise.all([
    repo.countLogs(db, q),
    repo.findLogs(db, q, (q.page - 1) * q.pageSize, q.pageSize),
    repo.listAuthors(db),
  ]);
  const body: AuditListResponse = {
    items: logs.map(toDto),
    page: q.page,
    pageSize: q.pageSize,
    total,
    admins: authors.map((a) => ({ id: a.id, name: shortName(a.firstName, a.lastName) })),
  };
  res.json(body);
}

/** GET /api/admin/audit/export.csv — mêmes filtres, adresses IP masquées. */
export async function exportCsv(req: Request, res: Response): Promise<void> {
  const q = parse(auditQuerySchema, req.query);
  const logs = await repo.findLogs(prisma(), q, 0, EXPORT_MAX_ROWS);
  const csv = toCsv(
    [
      'Date et heure (Kinshasa)',
      'Administrateur',
      'Type',
      'Action',
      'Cible',
      'Détail',
      'Adresse IP',
    ],
    logs.map((l) => {
      const d = toDto(l);
      return [
        formatDateTime(l.createdAt),
        d.adminName ?? 'Inconnu',
        AUDIT_TYPE_LABELS[d.type],
        d.actionLabel,
        d.targetLabel ?? '—',
        d.detail ?? '',
        d.ip,
      ];
    }),
  );
  const date = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="journal-audit-${date}.csv"`);
  res.send(csv);
}
