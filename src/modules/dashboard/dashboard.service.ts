import { accountDisplayName, kycRequestLabel, permissionKey } from '../../domain';
import type {
  DashboardAccountsDto,
  DashboardDto,
  DashboardKycDto,
  DashboardKycItemDto,
  DashboardNfcDto,
  DashboardSignupDayDto,
  Screen,
} from '../../domain';
import { prisma } from '../../lib/prisma';
import type { AuthenticatedAdmin } from '../../types/express';
import { OPEN_KYC_STATUSES } from '../accounts/accounts.repository';
import * as auditRepo from '../audit/audit.repository';
import { toAuditLogDto } from '../audit/audit.service';
import * as nfcRepo from '../nfc/nfc.repository';
import type { TransactionFilter } from '../nfc/nfc.repository';
import { toTransactionDto } from '../nfc/nfc.service';

const OLDEST_KYC = 5;
const RECENT_ACTIONS = 5;
const RECENT_PAYMENTS = 5;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** Courbe des inscriptions : 30 jours, aujourd'hui compris. */
const SIGNUP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Kinshasa : UTC+1 toute l'année (pas d'heure d'été). */
const KINSHASA_OFFSET_MS = 60 * 60 * 1000;
/** Au-delà, un dossier en attente est « en retard » (comme l'écran KYC). */
const LATE_MS = 48 * 60 * 60 * 1000;

/** « AAAA-MM-JJ » du jour à Kinshasa. */
function kinshasaDay(d: Date): string {
  return new Date(d.getTime() + KINSHASA_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Inscriptions par jour (heure de Kinshasa) et par type sur les 30 derniers jours, du plus ancien
 * à aujourd'hui ; un jour sans inscription vaut 0.
 */
async function signupsByDay(now: Date): Promise<DashboardSignupDayDto[]> {
  const today = Date.parse(`${kinshasaDay(now)}T00:00:00Z`);
  const days = Array.from({ length: SIGNUP_DAYS }, (_, i) =>
    new Date(today - (SIGNUP_DAYS - 1 - i) * DAY_MS).toISOString().slice(0, 10),
  );
  const since = new Date(Date.parse(`${days[0]}T00:00:00Z`) - KINSHASA_OFFSET_MS);
  const rows = await prisma().$queryRaw<{ day: string; type: string; n: bigint | number }[]>`
    SELECT DATE_FORMAT(DATE_ADD(cree_le, INTERVAL 1 HOUR), '%Y-%m-%d') AS day, type, COUNT(*) AS n
    FROM comptes
    WHERE cree_le >= ${since}
    GROUP BY day, type`;
  const byDay = new Map(days.map((date) => [date, { date, clients: 0, agents: 0, merchants: 0 }]));
  const key = { CLIENT: 'clients', AGENT: 'agents', MERCHANT: 'merchants' } as const;
  for (const r of rows) {
    const day = byDay.get(r.day);
    const k = key[r.type as keyof typeof key];
    if (day && k) day[k] += Number(r.n);
  }
  return [...byDay.values()];
}

/** Au moins un dossier KYC ouvert (en attente ou en attente de complément). */
const OPEN_FILE = { some: { status: { in: [...OPEN_KYC_STATUSES] } } };

/** Compteurs des comptes (D8) et répartition des clients par statut. */
async function accountCounters(now: Date): Promise<DashboardAccountsDto> {
  const db = prisma();
  const activeClient = { type: 'CLIENT', status: 'ACTIVE' } as const;
  const [
    signups,
    clients,
    agents,
    activeAgents,
    merchants,
    activating,
    verified,
    pending,
    none,
    blocked,
  ] = await Promise.all([
    signupsByDay(now),
    db.account.count({ where: { type: 'CLIENT' } }),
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
    // 7 derniers jours de la courbe (aujourd'hui compris) : la carte et le graphique concordent
    clients: {
      total: clients,
      newThisWeek: signups.slice(-7).reduce((sum, d) => sum + d.clients, 0),
    },
    agents: { total: agents, active: activeAgents },
    merchants: { total: merchants, activating },
    clientsByStatus: { verified, pending, none, blocked },
    signups,
  };
}

/** Dossiers en attente : le nombre (comme la pastille du menu) et les plus anciens. */
async function kycQueue(now: Date): Promise<DashboardKycDto> {
  const db = prisma();
  const where = { status: 'PENDING' } as const;
  const [pending, late, infoRequested, approvedThisWeek, rows] = await Promise.all([
    db.kycSubmission.count({ where }),
    db.kycSubmission.count({
      where: { ...where, updatedAt: { lt: new Date(now.getTime() - LATE_MS) } },
    }),
    db.kycSubmission.count({ where: { status: 'INFO_REQUESTED' } }),
    db.kycSubmission.count({
      where: { status: 'APPROVED', reviewedAt: { gte: new Date(now.getTime() - WEEK_MS) } },
    }),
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
  return { pending, late, infoRequested, approvedThisWeek, oldest };
}

/**
 * Puces et paiements NFC (D34) : puces actives, nouvelles puces et paiements réussis sur 7 jours
 * (et les 7 jours d'avant, pour l'évolution), volumes par devise, derniers paiements.
 */
async function nfcActivity(now: Date): Promise<DashboardNfcDto> {
  const db = prisma();
  const weekAgo = new Date(now.getTime() - WEEK_MS);
  const twoWeeksAgo = new Date(now.getTime() - 2 * WEEK_MS);
  const succeeded = { status: 'SUCCEEDED' } as const;
  const [activeChips, newChips, payments, previous, volumes, recent] = await Promise.all([
    db.nfcChip.count({ where: { status: 'ACTIVE' } }),
    db.nfcChip.count({ where: { createdAt: { gte: weekAgo } } }),
    db.nfcTransaction.count({ where: { ...succeeded, createdAt: { gte: weekAgo } } }),
    db.nfcTransaction.count({
      where: { ...succeeded, createdAt: { gte: twoWeeksAgo, lt: weekAgo } },
    }),
    db.nfcTransaction.groupBy({
      by: ['currency'],
      where: { ...succeeded, createdAt: { gte: weekAgo } },
      _sum: { amount: true },
      orderBy: { currency: 'asc' },
    }),
    nfcRepo.findTransactions(db, { withFees: false } as TransactionFilter, 0, RECENT_PAYMENTS),
  ]);
  return {
    activeChips,
    newChipsThisWeek: newChips,
    payments: {
      count: payments,
      previousCount: previous,
      volumes: volumes.map((v) => ({
        currency: v.currency,
        total: (v._sum.amount ?? 0).toString(),
      })),
    },
    recentPayments: recent.map(toTransactionDto),
  };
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
  const [accounts, kyc, nfc, recent] = await Promise.all([
    can('ACCOUNTS') ? accountCounters(now) : null,
    can('KYC') ? kycQueue(now) : null,
    can('NFC') ? nfcActivity(now) : null,
    can('AUDIT') ? auditRepo.findRecentActions(prisma(), RECENT_ACTIONS) : null,
  ]);
  return {
    generatedAt: now.toISOString(),
    accounts,
    kyc,
    nfc,
    recentActivity: recent ? recent.map(toAuditLogDto) : null,
  };
}
