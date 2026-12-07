import { Prisma } from '@prisma/client';
import { accountDisplayName } from '../../domain';
import type {
  SpaceTransactionDetailDto,
  SpaceTransactionDto,
  SpaceTransactionListResponse,
  SpaceTransactionsQuery,
  SpaceWalletsDto,
} from '../../domain';
import { AppError } from '../../lib/app-error';
import { prisma } from '../../lib/prisma';
import {
  concerning,
  listInclude,
  listWhere,
  reference,
  walletDtos,
} from '../transactions/transactions.service';
import type { ListRow } from '../transactions/transactions.service';

/** Transactions récentes sur l'accueil de l'espace. */
const RECENT_IN_SPACE = 5;
const ZERO = new Prisma.Decimal(0);

/**
 * Transaction vue par le titulaire (D43) : sans auteur ni motif interne. Le montant net est la
 * somme de ses propres écritures (un retrait débite montant + frais) ; l'autre partie est l'agent
 * pour un client, le client servi pour un agent.
 */
function toSpaceDto(t: ListRow, accountId: string): SpaceTransactionDto {
  const own = t.entries.filter((e) => e.wallet.accountId === accountId);
  const net = own.reduce((s, e) => s.plus(e.amount), ZERO);
  const other = t.accountId === accountId ? t.agent : t.agentId === accountId ? t.account : null;
  return {
    id: t.id,
    reference: reference(t),
    type: t.type,
    currency: t.currency,
    amount: t.amount.toFixed(),
    fee: t.fee.toFixed(),
    net: net.abs().toFixed(),
    direction: own.length === 0 || net.isZero() ? null : net.isNegative() ? 'DEBIT' : 'CREDIT',
    channel: t.channel,
    operator: t.operator,
    counterpart: other ? accountDisplayName(other) : null,
    externalRef: t.externalRef,
    createdAt: t.createdAt.toISOString(),
    reversed: !!t.reversal,
    reverses: t.reverses ? reference(t.reverses) : null,
  };
}

export async function spaceWallets(accountId: string): Promise<SpaceWalletsDto> {
  const [wallets, recent] = await Promise.all([
    walletDtos(accountId),
    prisma().ledgerTransaction.findMany({
      where: concerning(accountId),
      include: listInclude,
      orderBy: [{ createdAt: 'desc' }, { number: 'desc' }],
      take: RECENT_IN_SPACE,
    }),
  ]);
  return { wallets, recent: recent.map((t) => toSpaceDto(t, accountId)) };
}

export async function spaceTransactions(
  accountId: string,
  q: SpaceTransactionsQuery,
): Promise<SpaceTransactionListResponse> {
  const db = prisma();
  const where = listWhere({ ...q, accountId });
  const [rows, total] = await Promise.all([
    db.ledgerTransaction.findMany({
      where,
      include: listInclude,
      orderBy: [{ createdAt: 'desc' }, { number: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    db.ledgerTransaction.count({ where }),
  ]);
  return {
    items: rows.map((t) => toSpaceDto(t, accountId)),
    page: q.page,
    pageSize: q.pageSize,
    total,
  };
}

/**
 * Solde après la transaction : les écritures d'une même transaction sur un portefeuille
 * s'enchaînent ; le solde final est le seul « solde après » qui n'est le « solde avant » d'aucune.
 */
function finalBalance(entries: { amount: Prisma.Decimal; balanceAfter: Prisma.Decimal }[]) {
  const befores = entries.map((e) => e.balanceAfter.minus(e.amount).toFixed());
  const last = entries.find((e) => !befores.includes(e.balanceAfter.toFixed()));
  return (last ?? entries.at(-1))?.balanceAfter.toFixed() ?? null;
}

/** Détail d'une transaction du titulaire ; celle d'un autre compte répond « introuvable ». */
export async function spaceTransaction(
  accountId: string,
  id: string,
): Promise<SpaceTransactionDetailDto> {
  const db = prisma();
  const row = await db.ledgerTransaction.findFirst({
    where: { id, ...concerning(accountId) },
    include: listInclude,
  });
  if (!row) throw AppError.notFound();
  const entries = await db.ledgerEntry.findMany({
    where: { transactionId: id, wallet: { accountId } },
    select: { amount: true, balanceAfter: true },
  });
  return { ...toSpaceDto(row, accountId), balanceAfter: finalBalance(entries) };
}
