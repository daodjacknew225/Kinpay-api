import { fullName, initials } from '../../domain';
import type { MeResponse } from '../../domain';
import { prisma } from '../../lib/prisma';
import { signedFileUrl } from '../../lib/storage';
import type { AuthenticatedAdmin } from '../../types/express';

/** Profil de l'administrateur connecté (GET /api/admin/me). */
export async function buildMe(admin: AuthenticatedAdmin): Promise<MeResponse> {
  const canSeeKyc = admin.permissions.has('KYC:VIEW');
  const kycPending = canSeeKyc
    ? await prisma().kycSubmission.count({ where: { status: 'PENDING' } })
    : null;

  return {
    id: admin.id,
    firstName: admin.firstName,
    lastName: admin.lastName,
    fullName: fullName(admin.firstName, admin.lastName),
    initials: initials(admin.firstName, admin.lastName),
    email: admin.email,
    role: { id: admin.roleId, name: admin.roleName, key: admin.roleKey },
    permissions: [...admin.permissions].sort(),
    mustChangePassword: admin.mustChangePassword,
    photoUrl: admin.photoKey ? signedFileUrl(admin.photoKey).url : null,
    counters: { kycPending },
  };
}
