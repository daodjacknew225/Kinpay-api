import type { PrismaClient } from '@prisma/client';
import type { Tx } from '../../lib/prisma';

type Db = PrismaClient | Tx;

const adminInclude = { role: { select: { id: true, name: true, key: true } } } as const;

export function listAdmins(db: Db, filter: { roleId?: string }) {
  return db.admin.findMany({
    where: { roleId: filter.roleId },
    include: adminInclude,
    orderBy: [{ status: 'asc' }, { lastName: 'asc' }],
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
