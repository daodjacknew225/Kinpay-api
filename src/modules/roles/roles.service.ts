import {
  PERMISSION_ACTION_LABELS,
  SCREEN_LABELS,
  SUPER_ADMIN_ROLE_KEY,
  parsePermissionKey,
  permissionKey,
} from '../../domain';
import type {
  CreateRoleInput,
  PermissionKey,
  RoleDto,
  UpdateRolePermissionsInput,
} from '../../domain';
import { AppError } from '../../lib/app-error';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { recordAudit } from '../audit/audit.service';
import * as repo from './roles.repository';
import type { RoleWithPermissions } from './roles.repository';

function keysOf(role: RoleWithPermissions): PermissionKey[] {
  return role.permissions
    .map((rp) => permissionKey(rp.permission.screen, rp.permission.action))
    .sort();
}

function toDto(role: RoleWithPermissions): RoleDto {
  return {
    id: role.id,
    key: role.key,
    name: role.name,
    description: role.description,
    isSystem: role.isSystem,
    adminCount: role._count.admins,
    permissions: keysOf(role),
  };
}

function describe(key: PermissionKey): string {
  const { screen, action } = parsePermissionKey(key);
  return `${SCREEN_LABELS[screen]} : ${PERMISSION_ACTION_LABELS[action].toLocaleLowerCase('fr')}`;
}

export async function listRoles(): Promise<RoleDto[]> {
  return (await repo.listRoles(prisma())).map(toDto);
}

export async function createRole(input: CreateRoleInput, ctx: RequestContext): Promise<RoleDto> {
  return prisma().$transaction(async (tx) => {
    if (await repo.findRoleByName(tx, input.name)) throw AppError.conflict('ROLE_NAME_TAKEN');
    const role = await repo.createRole(tx, input);
    await recordAudit(tx, ctx, {
      action: 'ROLE_CREATED',
      targetType: 'ROLE',
      targetId: role.id,
      targetLabel: `Rôle ${role.name}`,
      detail: role.description ?? undefined,
      after: { name: role.name, description: role.description },
    });
    return toDto(role);
  });
}

export async function updateRolePermissions(
  roleId: string,
  input: UpdateRolePermissionsInput,
  ctx: RequestContext,
): Promise<RoleDto> {
  return prisma().$transaction(async (tx) => {
    const role = await repo.findRole(tx, roleId);
    if (!role) throw AppError.notFound();
    if (role.key === SUPER_ADMIN_ROLE_KEY) throw AppError.conflict('SYSTEM_ROLE_LOCKED');

    const before = keysOf(role);
    const after = [
      ...new Set(input.permissions.map((p) => permissionKey(p.screen, p.action))),
    ].sort();
    const added = after.filter((k) => !before.includes(k));
    const removed = before.filter((k) => !after.includes(k));

    await repo.replaceRolePermissions(tx, roleId, after.map(parsePermissionKey));

    if (added.length > 0 || removed.length > 0) {
      const detail = [
        ...added.map((k) => `+ ${describe(k)}`),
        ...removed.map((k) => `− ${describe(k)}`),
      ].join(' ; ');
      await recordAudit(tx, ctx, {
        action: 'ROLE_PERMISSIONS_UPDATED',
        targetType: 'ROLE',
        targetId: role.id,
        targetLabel: `Rôle ${role.name}`,
        detail,
        before: { permissions: before },
        after: { permissions: after },
      });
    }

    const updated = await repo.findRole(tx, roleId);
    return toDto(updated!);
  });
}
