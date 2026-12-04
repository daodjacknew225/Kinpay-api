import { accountDisplayName, kycRequestLabel, permissionKey } from '../../domain';
import type {
  DashboardAccountsDto,
  DashboardDto,
  DashboardKycDto,
  DashboardKycItemDto,
  Screen,
} from '../../domain';
import { prisma } from '../../lib/prisma';
import type { AuthenticatedAdmin } from '../../types/express';
import { OPEN_KYC_STATUSES } from '../accounts/accounts.repository';
import * as auditRepo from '../audit/audit.repository';
import { toAuditLogDto } from '../audit/audit.service';

const OLDEST_KYC = 5;
const RECENT_ACTIONS = 3;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Au moins un dossier KYC ouvert (en attente ou en attente de complément). */
const OPEN_FILE = { some: { status: { in: [...OPEN_KYC_STATUSES] } } };

/** Compteurs des comptes (D8) et répartition des clients par statut. */
async function accountCounters(now: Date): Promise<DashboardAccountsDto> {
  const db = prisma();
  const activeClient = { type: 'CLIENT', status: 'ACTIVE' } as const;
  const [
    clients,
    newClients,
    agents,
    activeAgents,
    merchants,
    activating,
    verified,
    pending,
    none,
    blocked,
  ] = await Promise.all([
    db.account.count({ where: { type: 'CLIENT' } }),
    db.account.count({
      where: { type: 'CLIENT', createdAt: { gte: new Date(now.getTime() - WEEK_MS) } },
    }),
    db.account.count({ where: { type: 'AGENT' } }),
    db.account.count({ where: { type: 'AGENT', status: 'ACTIVE' } }),
    db.account.count({ where: { type: 'MERCHANT' } }),
    db.account.count({ where: { type: 'MERCHANT', kycSubmissions: OPEN_FILE } }),
    db.account.count({
      where: { ...activeClient, kycLevel: { gte: 1 }, NOT: { kycSubmissions: OPEN_FILE } },
    }),
    db.account.count({ where: { ...activeClient, kycSubmissions: OPEN_FILE } }),
    db.account.count({
      where: { ...activeClient, kycLevel: 0, NOT: { kycSubmissions: OPEN_FILE } },
    }),
    db.account.count({ where: { type: 'CLIENT', status: 'BLOCKED' } }),
  ]);
  return {
    clients: { total: clients, newThisWeek: newClients },
    agents: { total: agents, active: activeAgents },
    merchants: { total: merchants, activating },
    clientsByStatus: { verified, pending, none, blocked },
  };
}

/** Dossiers en attente : le nombre (comme la pastille du menu) et les plus anciens. */
async function kycQueue(): Promise<DashboardKycDto> {
  const db = prisma();
  const where = { status: 'PENDING' } as const;
  const [pending, rows] = await Promise.all([
    db.kycSubmission.count({ where }),
    db.kycSubmission.findMany({
      where,
      include: {
        account: {
          select: {
            id: true,
            type: true,
            firstName: true,
            lastName: true,
            businessName: true,
            phone: true,
          },
        },
      },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: OLDEST_KYC,
    }),
  ]);
  const oldest = rows.map((s): DashboardKycItemDto => ({
    id: s.id,
    profile: s.profile,
    requestLabel: kycRequestLabel(s.profile, s.requestedLevel),
    submittedAt: s.updatedAt.toISOString(),
    account: {
      id: s.account.id,
      displayName: accountDisplayName(s.account),
      type: s.account.type,
      phone: s.account.phone,
    },
  }));
  return { pending, oldest };
}

/**
 * GET /api/admin/dashboard (SPECS écran 2, D38). Chaque bloc n'est calculé que si l'administrateur
 * peut voir l'écran correspondant ; sinon il vaut null et la console le masque.
 */
export async function buildDashboard(
  admin: AuthenticatedAdmin,
  now = new Date(),
): Promise<DashboardDto> {
  const can = (screen: Screen) => admin.permissions.has(permissionKey(screen, 'VIEW'));
  const [accounts, kyc, recent] = await Promise.all([
    can('ACCOUNTS') ? accountCounters(now) : null,
    can('KYC') ? kycQueue() : null,
    can('AUDIT') ? auditRepo.findRecentActions(prisma(), RECENT_ACTIONS) : null,
  ]);
  return {
    generatedAt: now.toISOString(),
    accounts,
    kyc,
    recentActivity: recent ? recent.map(toAuditLogDto) : null,
  };
}
