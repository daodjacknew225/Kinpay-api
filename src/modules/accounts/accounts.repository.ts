import { ACCOUNT_TYPES } from '../../domain';
import type { AccountType, ListAccountsQuery } from '../../domain';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { Tx } from '../../lib/prisma';

type Db = PrismaClient | Tx;
export type AccountFilter = Omit<ListAccountsQuery, 'page' | 'pageSize'>;

/** Dossiers KYC qui attendent une décision de l'équipe. */
export const OPEN_KYC_STATUSES = ['PENDING', 'INFO_REQUESTED'] as const;

/**
 * Recherche : chaque mot doit se retrouver dans le prénom, le nom, la raison sociale ou l'e-mail ;
 * une saisie numérique (3 chiffres au moins) cherche aussi dans le téléphone (« 0812… » ⇒ « 812… »).
 */
function searchWhere(q: string | undefined): Prisma.AccountWhereInput[] {
  if (!q) return [];
  const words = q.split(/\s+/).filter(Boolean).slice(0, 5);
  const digits = q.replace(/\D/g, '').replace(/^(00243|243|0)/, '');
  const conditions: Prisma.AccountWhereInput[] = words.map((w) => ({
    OR: [
      { firstName: { contains: w } },
      { lastName: { contains: w } },
      { businessName: { contains: w } },
      { email: { contains: w } },
    ],
  }));
  if (digits.length >= 3 && /^[\d\s+().-]+$/.test(q)) {
    return [{ phone: { contains: digits } }];
  }
  return conditions;
}

function where(f: AccountFilter, now: Date, withType = true): Prisma.AccountWhereInput {
  return {
    type: withType ? f.type : undefined,
    status: f.status,
    kycLevel: f.kycLevel,
    createdAt: f.since
      ? { gte: new Date(now.getTime() - Number(f.since) * 24 * 3600 * 1000) }
      : undefined,
    AND: searchWhere(f.q),
  };
}

const listSelect = {
  id: true,
  type: true,
  firstName: true,
  lastName: true,
  businessName: true,
  email: true,
  phone: true,
  kycLevel: true,
  status: true,
  createdAt: true,
  photoKey: true,
  pinHash: true,
  kycSubmissions: {
    where: { status: { in: [...OPEN_KYC_STATUSES] } },
    select: { id: true },
    take: 1,
  },
} satisfies Prisma.AccountSelect;

export function findAccounts(db: Db, f: AccountFilter, now: Date, skip: number, take: number) {
  return db.account.findMany({
    where: where(f, now),
    select: listSelect,
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    skip,
    take,
  });
}
export type AccountListRow = Awaited<ReturnType<typeof findAccounts>>[number];

/** Selfie du dernier dossier KYC validé de chaque compte (photo par défaut, D33). */
export async function approvedSelfies(db: Db, accountIds: string[]): Promise<Map<string, string>> {
  if (accountIds.length === 0) return new Map();
  const docs = await db.kycDocument.findMany({
    where: {
      kind: 'SELFIE',
      submission: { status: 'APPROVED', accountId: { in: accountIds } },
    },
    select: { storageKey: true, submission: { select: { accountId: true } } },
    orderBy: { submission: { reviewedAt: 'desc' } },
  });
  const selfies = new Map<string, string>();
  for (const d of docs) {
    if (!selfies.has(d.submission.accountId)) selfies.set(d.submission.accountId, d.storageKey);
  }
  return selfies;
}

/** Nombre de comptes par type avec les autres filtres : compteurs des onglets. */
export async function countByType(
  db: Db,
  f: AccountFilter,
  now: Date,
): Promise<Record<AccountType, number>> {
  const rows = await db.account.groupBy({
    by: ['type'],
    where: where(f, now, false),
    _count: { _all: true },
  });
  const counts = Object.fromEntries(ACCOUNT_TYPES.map((t) => [t, 0])) as Record<
    AccountType,
    number
  >;
  for (const r of rows) counts[r.type] = r._count._all;
  return counts;
}

export function findAccountDetail(db: Db, id: string) {
  return db.account.findUnique({
    where: { id },
    include: {
      kycSubmissions: {
        orderBy: { createdAt: 'desc' },
        include: {
          reviewedBy: { select: { firstName: true, lastName: true } },
          documents: { orderBy: { kind: 'asc' } },
        },
      },
      notes: {
        orderBy: { createdAt: 'desc' },
        include: { author: { select: { firstName: true, lastName: true } } },
      },
      nfcChips: { select: { id: true } },
      activationCodes: {
        where: { usedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { expiresAt: true },
      },
    },
  });
}
export type AccountDetailRow = NonNullable<Awaited<ReturnType<typeof findAccountDetail>>>;

/** Historique administratif : actions sur le compte, ses dossiers KYC et ses puces NFC. */
export function findHistory(
  db: Db,
  accountId: string,
  submissionIds: string[],
  chipIds: string[] = [],
  take = 50,
) {
  return db.auditLog.findMany({
    where: {
      OR: [
        { targetType: 'ACCOUNT', targetId: accountId },
        ...(submissionIds.length
          ? [{ targetType: 'KYC_SUBMISSION', targetId: { in: submissionIds } }]
          : []),
        ...(chipIds.length ? [{ targetType: 'NFC_CHIP', targetId: { in: chipIds } }] : []),
      ],
    },
    include: { admin: { select: { firstName: true, lastName: true } } },
    orderBy: { createdAt: 'desc' },
    take,
  });
}
