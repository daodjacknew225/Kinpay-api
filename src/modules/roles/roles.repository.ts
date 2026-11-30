import type { PermissionRef } from '../../domain';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { Tx } from '../../lib/prisma';

type Db = PrismaClient | Tx;

const roleInclude = {
  permissions: { include: { permission: true } },
  _count: { select: { admins: { where: { status: { in: ['ACTIVE', 'INVITED'] } } } } },
} satisfies Prisma.RoleInclude;

export function listRoles(db: Db) {
  return db.role.findMany({
    include: roleInclude,
    orderBy: [{ isSystem: 'desc' }, { createdAt: 'asc' }],
  });
}

export function findRole(db: Db, id: string) {
  return db.role.findUnique({ where: { id }, include: roleInclude });
}

export function findRoleByName(db: Db, name: string) {
  return db.role.findFirst({ where: { name } } /* collation MySQL insensible à la casse */);
}

export function createRole(db: Db, data: { name: string; description?: string }) {
  return db.role.create({
    data: { name: data.name, description: data.description || null },
    include: roleInclude,
  });
}

export async function replaceRolePermissions(
  db: Tx,
  roleId: string,
  refs: readonly PermissionRef[],
) {
  await db.rolePermission.deleteMany({ where: { roleId } });
  if (refs.length === 0) return;
  const permissions = await db.permission.findMany({
    where: { OR: refs.map((r) => ({ screen: r.screen, action: r.action })) },
    select: { id: true },
  });
  await db.rolePermission.createMany({
    data: permissions.map((p) => ({ roleId, permissionId: p.id })),
  });
}

export type RoleWithPermissions = NonNullable<Awaited<ReturnType<typeof findRole>>>;
