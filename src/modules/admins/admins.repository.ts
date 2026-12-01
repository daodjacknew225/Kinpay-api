import type { AdminStatus, Prisma, PrismaClient } from '@prisma/client';
import type { Tx } from '../../lib/prisma';

type Db = PrismaClient | Tx;

export const adminInclude = {
  role: { select: { id: true, name: true, key: true } },
  // Dernier lien d'invitation encore utilisable (pour afficher son expiration)
  tokens: {
    where: { type: 'INVITE', usedAt: null },
    orderBy: { expiresAt: 'desc' },
    take: 1,
    select: { expiresAt: true },
  },
} satisfies Prisma.AdminInclude;

export interface AdminFilter {
  roleId?: string;
  status?: AdminStatus;
  q?: string;
}

export function listAdmins(db: Db, filter: AdminFilter) {
  const q = filter.q?.trim();
  return db.admin.findMany({
    where: {
      roleId: filter.roleId,
      status: filter.status,
      // Collation utf8mb4_unicode_ci : recherche insensible à la casse et aux accents
      OR: q
        ? [
            { firstName: { contains: q } },
            { lastName: { contains: q } },
            { email: { contains: q } },
          ]
        : undefined,
    },
    include: adminInclude,
    orderBy: [{ status: 'asc' }, { lastName: 'asc' }, { firstName: 'asc' }],
  });
}

export function findAdmin(db: Db, id: string) {
  return db.admin.findUnique({ where: { id }, include: adminInclude });
}

export function findAdminByEmail(db: Db, email: string) {
  return db.admin.findUnique({ where: { email }, include: adminInclude });
}

export function countActiveSuperAdmins(db: Db, excludeId?: string) {
  return db.admin.count({
    where: {
      status: 'ACTIVE',
      role: { key: 'SUPER_ADMIN' },
      id: excludeId ? { not: excludeId } : undefined,
    },
  });
}

export type AdminWithRole = NonNullable<Awaited<ReturnType<typeof findAdmin>>>;
