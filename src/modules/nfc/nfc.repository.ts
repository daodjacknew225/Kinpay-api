import { NFC_CHIP_STATUSES } from '../../domain';
import type { ListNfcChipsQuery, ListNfcTransactionsQuery, NfcChipStatus } from '../../domain';
import type { Prisma, PrismaClient } from '@prisma/client';
import { normalizeNfcUid } from '../../domain';
import type { Tx } from '../../lib/prisma';

type Db = PrismaClient | Tx;
export type ChipFilter = Omit<ListNfcChipsQuery, 'page' | 'pageSize'>;
export type TransactionFilter = Omit<ListNfcTransactionsQuery, 'page' | 'pageSize'>;

/**
 * Recherche : identifiant (même partiel, séparateurs ignorés), nom, raison sociale ou téléphone
 * du client.
 */
function searchWhere(q: string | undefined): Prisma.NfcChipWhereInput[] {
  if (!q) return [];
  const uid = normalizeNfcUid(q);
  const digits = q.replace(/\D/g, '').replace(/^(00243|243|0)/, '');
  const or: Prisma.NfcChipWhereInput[] = [
    { account: { firstName: { contains: q } } },
    { account: { lastName: { contains: q } } },
    { account: { businessName: { contains: q } } },
  ];
  if (/^[0-9A-F]{2,}$/.test(uid)) or.push({ uid: { contains: uid } });
  if (digits.length >= 3) or.push({ account: { phone: { contains: digits } } });
  return [{ OR: or }];
}

function chipWhere(f: ChipFilter, withStatus = true): Prisma.NfcChipWhereInput {
  return {
    status: withStatus ? f.status : undefined,
    accountId: f.accountId,
    AND: searchWhere(f.q),
  };
}

export const chipInclude = {
  account: {
    select: {
      id: true,
      type: true,
      firstName: true,
      lastName: true,
      businessName: true,
      phone: true,
      status: true,
    },
  },
} satisfies Prisma.NfcChipInclude;

export function findChips(db: Db, f: ChipFilter, skip: number, take: number) {
  return db.nfcChip.findMany({
    where: chipWhere(f),
    include: chipInclude,
    // Puces utilisables d'abord, puis les plus récentes
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }, { id: 'asc' }],
    skip,
    take,
  });
}
export type ChipRow = Awaited<ReturnType<typeof findChips>>[number];

export function findChip(db: Db, id: string) {
  return db.nfcChip.findUnique({ where: { id }, include: chipInclude });
}

export async function countByStatus(db: Db, f: ChipFilter): Promise<Record<NfcChipStatus, number>> {
  const rows = await db.nfcChip.groupBy({
    by: ['status'],
    where: chipWhere(f, false),
    _count: { _all: true },
  });
  const counts = Object.fromEntries(NFC_CHIP_STATUSES.map((s) => [s, 0])) as Record<
    NfcChipStatus,
    number
  >;
  for (const r of rows) counts[r.status] = r._count._all;
  return counts;
}

function transactionWhere(f: TransactionFilter): Prisma.NfcTransactionWhereInput {
  return {
    status: f.status,
    chipId: f.chipId,
    accountId: f.accountId,
    fee: f.withFees ? { gt: 0 } : undefined,
    createdAt:
      f.from || f.to
        ? { gte: f.from ? new Date(f.from) : undefined, lte: f.to ? new Date(f.to) : undefined }
        : undefined,
  };
}

const partySelect = {
  select: { id: true, type: true, firstName: true, lastName: true, businessName: true },
} as const;

export function findTransactions(db: Db, f: TransactionFilter, skip: number, take: number) {
  return db.nfcTransaction.findMany({
    where: transactionWhere(f),
    include: {
      chip: { select: { id: true, uid: true, label: true } },
      account: partySelect,
      merchant: partySelect,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    skip,
    take,
  });
}
export type TransactionRow = Awaited<ReturnType<typeof findTransactions>>[number];

export function countTransactions(db: Db, f: TransactionFilter) {
  return db.nfcTransaction.count({ where: transactionWhere(f) });
}

/** Frais prélevés par devise : paiements réussis seulement. */
export function feeTotals(db: Db, f: TransactionFilter) {
  return db.nfcTransaction.groupBy({
    by: ['currency'],
    where: { ...transactionWhere(f), status: 'SUCCEEDED' },
    _sum: { fee: true },
    orderBy: { currency: 'asc' },
  });
}

/** Historique d'une puce : entrées du journal qui la ciblent. */
export function chipHistory(db: Db, chipId: string) {
  return db.auditLog.findMany({
    where: { targetType: 'NFC_CHIP', targetId: chipId },
    include: { admin: { select: { firstName: true, lastName: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
}
