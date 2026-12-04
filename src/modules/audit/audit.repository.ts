import type { AuditQuery } from '../../domain';
import type { Prisma, PrismaClient } from '@prisma/client';

type Filters = Pick<AuditQuery, 'adminId' | 'type' | 'from' | 'to'>;

function where(f: Filters): Prisma.AuditLogWhereInput {
  return {
    adminId: f.adminId,
    type: f.type,
    createdAt:
      f.from || f.to
        ? { gte: f.from ? new Date(f.from) : undefined, lte: f.to ? new Date(f.to) : undefined }
        : undefined,
  };
}

const include = {
  admin: { select: { firstName: true, lastName: true, photoKey: true } },
} as const;

export function countLogs(db: PrismaClient, f: Filters) {
  return db.auditLog.count({ where: where(f) });
}

export function findLogs(db: PrismaClient, f: Filters, skip: number, take: number) {
  return db.auditLog.findMany({
    where: where(f),
    include,
    orderBy: { createdAt: 'desc' },
    skip,
    take,
  });
}

export function listAuthors(db: PrismaClient) {
  return db.admin.findMany({
    select: { id: true, firstName: true, lastName: true },
    orderBy: { lastName: 'asc' },
  });
}

/** Dernières actions des administrateurs (tableau de bord, D38) : connexions et mots de passe exclus. */
export function findRecentActions(db: PrismaClient, take: number) {
  return db.auditLog.findMany({
    where: { type: { not: 'AUTH' } },
    include,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
  });
}

export type AuditLogWithAdmin = Awaited<ReturnType<typeof findLogs>>[number];
