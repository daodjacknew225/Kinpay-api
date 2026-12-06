import { Prisma } from '@prisma/client';
import type { LedgerTransaction } from '@prisma/client';
import {
  INTERNAL_WALLET_LABELS,
  accountDisplayName,
  formatMoney,
  parseTransactionReference,
  shortName,
  transactionReference,
} from '../../domain';
import type {
  AccountWalletsDto,
  AdjustmentInput,
  AgentFundingInput,
  LedgerCheckDto,
  LedgerEntryDto,
  LedgerOperationResultDto,
  LedgerTransactionDetailDto,
  LedgerTransactionDto,
  LedgerTransactionListResponse,
  ListTransactionsQuery,
  ReversalInput,
  WalletDto,
} from '../../domain';
import { AppError } from '../../lib/app-error';
import { prisma } from '../../lib/prisma';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { recordAudit } from '../audit/audit.service';
import {
  ensureWallet,
  findIdempotent,
  retryOnDeadlock,
  operationCurrency,
  postTransaction,
  toAmount,
  uniqueViolation,
} from './ledger';
import type { IdempotencyFingerprint } from './ledger';

/** Nombre de transactions récentes affichées sur la fiche d'un compte. */
const RECENT_ON_ACCOUNT = 10;

const accountSelect = {
  id: true,
  type: true,
  firstName: true,
  lastName: true,
  businessName: true,
} as const;

const refSelect = { id: true, number: true, createdAt: true } as const;

const listInclude = {
  account: { select: accountSelect },
  reverses: { select: refSelect },
  reversal: { select: refSelect },
  // Écriture du compte concerné : son signe donne le sens (crédit ou débit)
  entries: {
    where: { wallet: { accountId: { not: null } } },
    select: { amount: true, wallet: { select: { accountId: true } } },
  },
} satisfies Prisma.LedgerTransactionInclude;

type ListRow = Prisma.LedgerTransactionGetPayload<{ include: typeof listInclude }>;

const reference = (t: { number: number; createdAt: Date }) =>
  transactionReference(t.number, t.createdAt);

async function authorNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (unique.length === 0) return new Map();
  const admins = await prisma().admin.findMany({
    where: { id: { in: unique } },
    select: { id: true, firstName: true, lastName: true },
  });
  return new Map(admins.map((a) => [a.id, shortName(a.firstName, a.lastName)]));
}

function toDto(t: ListRow, authors: Map<string, string>): LedgerTransactionDto {
  const own = t.entries.find((e) => e.wallet.accountId === t.accountId);
  return {
    id: t.id,
    reference: reference(t),
    type: t.type,
    currency: t.currency,
    amount: t.amount.toFixed(),
    fee: t.fee.toFixed(),
    commission: t.commission.toFixed(),
    direction: own ? (own.amount.isNegative() ? 'DEBIT' : 'CREDIT') : null,
    account: t.account
      ? { id: t.account.id, displayName: accountDisplayName(t.account), type: t.account.type }
      : null,
    externalRef: t.externalRef,
    reason: t.reason,
    createdAt: t.createdAt.toISOString(),
    createdBy: t.createdById ? (authors.get(t.createdById) ?? null) : null,
    reverses: t.reverses ? { id: t.reverses.id, reference: reference(t.reverses) } : null,
    reversedBy: t.reversal ? { id: t.reversal.id, reference: reference(t.reversal) } : null,
  };
}

async function toDtos(rows: ListRow[]): Promise<LedgerTransactionDto[]> {
  const authors = await authorNames(rows.map((r) => r.createdById));
  return rows.map((r) => toDto(r, authors));
}

/** Jour de Kinshasa (UTC+1, sans heure d'été) → instant de début. */
const kinshasaDayStart = (day: string) => new Date(`${day}T00:00:00+01:00`);

function listWhere(q: ListTransactionsQuery): Prisma.LedgerTransactionWhereInput {
  const where: Prisma.LedgerTransactionWhereInput = {
    type: q.type,
    currency: q.currency,
    accountId: q.accountId,
  };
  if (q.from || q.to) {
    where.createdAt = {
      gte: q.from ? kinshasaDayStart(q.from) : undefined,
      lt: q.to ? new Date(kinshasaDayStart(q.to).getTime() + 86_400_000) : undefined,
    };
  }
  if (q.q) {
    const number = parseTransactionReference(q.q);
    const contains = q.q;
    const digits = q.q.replace(/\D/g, '');
    where.OR = [
      ...(number ? [{ number }] : []),
      { externalRef: { contains } },
      {
        account: {
          OR: [
            { firstName: { contains } },
            { lastName: { contains } },
            { businessName: { contains } },
            ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
          ],
        },
      },
    ];
  }
  return where;
}

// ── Lecture ───────────────────────────────────────────────────

export async function listTransactions(
  q: ListTransactionsQuery,
): Promise<LedgerTransactionListResponse> {
  const db = prisma();
  const where = listWhere(q);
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
  return { items: await toDtos(rows), page: q.page, pageSize: q.pageSize, total };
}

function walletLabel(w: {
  internalKind: keyof typeof INTERNAL_WALLET_LABELS | null;
  account: Parameters<typeof accountDisplayName>[0] | null;
}): string {
  if (w.account) return accountDisplayName(w.account);
  return w.internalKind ? INTERNAL_WALLET_LABELS[w.internalKind] : '—';
}

export async function getTransaction(id: string): Promise<LedgerTransactionDetailDto> {
  const db = prisma();
  const row = await db.ledgerTransaction.findUnique({ where: { id }, include: listInclude });
  if (!row) throw AppError.notFound();
  const [[dto], entries] = await Promise.all([
    toDtos([row]),
    db.ledgerEntry.findMany({
      where: { transactionId: id },
      include: { wallet: { include: { account: { select: accountSelect } } } },
      orderBy: { amount: 'asc' },
    }),
  ]);
  return {
    ...dto!,
    entries: entries.map((e): LedgerEntryDto => ({
      id: e.id,
      wallet: {
        id: e.wallet.id,
        label: walletLabel(e.wallet),
        accountId: e.wallet.accountId,
        internalKind: e.wallet.internalKind,
      },
      amount: e.amount.toFixed(),
      balanceAfter: e.balanceAfter.toFixed(),
    })),
  };
}

/** Soldes du compte (une ligne par monnaie active, plus toute devise où il garde un solde). */
export async function accountWallets(accountId: string): Promise<AccountWalletsDto> {
  const db = prisma();
  const account = await db.account.findUnique({ where: { id: accountId }, select: { id: true } });
  if (!account) throw AppError.notFound();
  const [wallets, recent] = await Promise.all([
    db.wallet.findMany({ where: { accountId } }),
    db.ledgerTransaction.findMany({
      where: { accountId },
      include: listInclude,
      orderBy: [{ createdAt: 'desc' }, { number: 'desc' }],
      take: RECENT_ON_ACCOUNT,
    }),
  ]);
  const byCurrency = new Map(wallets.map((w) => [w.currency, w]));
  const currencies = await db.currency.findMany({
    where: {
      OR: [
        { kind: 'FIAT', isActive: true },
        { code: { in: wallets.filter((w) => !w.balance.isZero()).map((w) => w.currency) } },
      ],
    },
    orderBy: [{ isDefault: 'desc' }, { code: 'asc' }],
  });
  return {
    wallets: currencies.map((c): WalletDto => ({
      currency: c.code,
      symbol: c.symbol,
      decimals: c.decimals,
      balance: (byCurrency.get(c.code)?.balance ?? new Prisma.Decimal(0)).toFixed(),
      currencyActive: c.isActive,
    })),
    recent: await toDtos(recent),
  };
}

/**
 * Contrôle d'équilibre (à la demande) : la somme de tous les soldes vaut zéro dans chaque devise,
 * chaque solde égale la somme de ses écritures et chaque transaction est équilibrée.
 */
export async function ledgerCheck(): Promise<LedgerCheckDto> {
  const db = prisma();
  const [totals, mismatches, unbalanced] = await Promise.all([
    db.$queryRaw<{ devise: string; total: Prisma.Decimal }[]>`
      SELECT devise, SUM(solde) AS total FROM portefeuilles GROUP BY devise ORDER BY devise`,
    db.$queryRaw<{ id: string; devise: string; solde: Prisma.Decimal; total: Prisma.Decimal }[]>`
      SELECT p.id, p.devise, p.solde, COALESCE(SUM(e.montant), 0) AS total
      FROM portefeuilles p LEFT JOIN ecritures e ON e.portefeuille_id = p.id
      GROUP BY p.id, p.devise, p.solde
      HAVING p.solde <> COALESCE(SUM(e.montant), 0)`,
    db.$queryRaw<{ id: string; numero: number; cree_le: Date }[]>`
      SELECT t.id, t.numero, t.cree_le
      FROM transactions t JOIN ecritures e ON e.transaction_id = t.id
      GROUP BY t.id, t.numero, t.cree_le
      HAVING SUM(e.montant) <> 0
      ORDER BY t.numero`,
  ]);
  const wallets = mismatches.length
    ? await db.wallet.findMany({
        where: { id: { in: mismatches.map((m) => m.id) } },
        include: { account: { select: accountSelect } },
      })
    : [];
  const labels = new Map(wallets.map((w) => [w.id, walletLabel(w)]));
  const currencies = totals.map((t) => {
    const total = new Prisma.Decimal(t.total);
    return { currency: t.devise, total: total.toFixed(), ok: total.isZero() };
  });
  return {
    ok: currencies.every((c) => c.ok) && mismatches.length === 0 && unbalanced.length === 0,
    checkedAt: new Date().toISOString(),
    currencies,
    mismatches: mismatches.map((m) => ({
      walletId: m.id,
      label: labels.get(m.id) ?? '—',
      currency: m.devise,
      balance: new Prisma.Decimal(m.solde).toFixed(),
      entriesTotal: new Prisma.Decimal(m.total).toFixed(),
    })),
    unbalancedTransactions: unbalanced.map((u) => ({
      id: u.id,
      reference: transactionReference(Number(u.numero), u.cree_le),
    })),
  };
}

// ── Opérations ────────────────────────────────────────────────

const result = (t: LedgerTransaction): LedgerOperationResultDto => ({
  id: t.id,
  reference: reference(t),
});

/**
 * Exécute une opération une seule fois par clé : un nouvel envoi avec la même clé renvoie la
 * transaction déjà enregistrée, même si les deux envois arrivent en même temps.
 */
async function once(
  key: string,
  fingerprint: IdempotencyFingerprint,
  run: (tx: Tx) => Promise<LedgerTransaction>,
): Promise<LedgerOperationResultDto> {
  try {
    const t = await retryOnDeadlock(() =>
      prisma().$transaction(async (tx) => (await findIdempotent(tx, key, fingerprint)) ?? run(tx)),
    );
    return result(t);
  } catch (err) {
    const violation = uniqueViolation(err);
    if (violation === 'IDEMPOTENCY') {
      const existing = await findIdempotent(prisma(), key, fingerprint);
      if (existing) return result(existing);
    }
    if (violation === 'REVERSAL') throw AppError.conflict('TRANSACTION_ALREADY_REVERSED');
    throw err;
  }
}

/**
 * Approvisionnement d'un agent : KinPay a reçu l'argent (versement, référence obligatoire) et
 * crédite la monnaie électronique correspondante sur le portefeuille de l'agent.
 */
export async function fundAgent(
  input: AgentFundingInput,
  ctx: RequestContext,
): Promise<LedgerOperationResultDto> {
  const currency = await operationCurrency(prisma(), input.currency);
  const amount = toAmount(input.amount, currency.decimals);
  return once(
    input.idempotencyKey,
    { type: 'AGENT_FUNDING', accountId: input.agentId, currency: currency.code, amount },
    async (tx) => {
      const agent = await tx.account.findUnique({ where: { id: input.agentId } });
      if (!agent) throw AppError.notFound();
      if (agent.type !== 'AGENT' || agent.status !== 'ACTIVE' || agent.kycLevel < 2) {
        throw AppError.conflict('AGENT_NOT_ELIGIBLE');
      }
      const treasury = await ensureWallet(tx, { internalKind: 'TREASURY' }, currency.code);
      const wallet = await ensureWallet(tx, { accountId: agent.id }, currency.code);
      const t = await postTransaction(tx, {
        type: 'AGENT_FUNDING',
        currency: currency.code,
        amount,
        accountId: agent.id,
        externalRef: input.externalRef,
        reason: input.reason ?? null,
        idempotencyKey: input.idempotencyKey,
        createdById: ctx.adminId,
        legs: [
          { walletId: treasury, amount: amount.negated() },
          { walletId: wallet, amount },
        ],
      });
      const money = formatMoney(
        amount.toFixed(),
        currency.code,
        currency.symbol,
        currency.decimals,
      );
      await recordAudit(tx, ctx, {
        action: 'TRANSACTION_AGENT_FUNDED',
        targetType: 'ACCOUNT',
        targetId: agent.id,
        targetLabel: accountDisplayName(agent),
        detail: `${reference(t)} · ${money} · Versement : ${input.externalRef}${input.reason ? ` · ${input.reason}` : ''}`,
        after: { transactionId: t.id, currency: currency.code, amount: amount.toFixed() },
      });
      return t;
    },
  );
}

/** Ajustement : crédit ou débit correctif, contrepartie sur le compte interne « Ajustements ». */
export async function adjust(
  input: AdjustmentInput,
  ctx: RequestContext,
): Promise<LedgerOperationResultDto> {
  const currency = await operationCurrency(prisma(), input.currency);
  const amount = toAmount(input.amount, currency.decimals);
  return once(
    input.idempotencyKey,
    { type: 'ADJUSTMENT', accountId: input.accountId, currency: currency.code, amount },
    async (tx) => {
      const account = await tx.account.findUnique({ where: { id: input.accountId } });
      if (!account) throw AppError.notFound();
      const internal = await ensureWallet(tx, { internalKind: 'ADJUSTMENTS' }, currency.code);
      const wallet = await ensureWallet(tx, { accountId: account.id }, currency.code);
      const credit = input.direction === 'CREDIT';
      const t = await postTransaction(tx, {
        type: 'ADJUSTMENT',
        currency: currency.code,
        amount,
        accountId: account.id,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
        createdById: ctx.adminId,
        legs: [
          { walletId: internal, amount: credit ? amount.negated() : amount },
          { walletId: wallet, amount: credit ? amount : amount.negated() },
        ],
      });
      const money = formatMoney(
        amount.toFixed(),
        currency.code,
        currency.symbol,
        currency.decimals,
      );
      await recordAudit(tx, ctx, {
        action: 'TRANSACTION_ADJUSTED',
        targetType: 'ACCOUNT',
        targetId: account.id,
        targetLabel: accountDisplayName(account),
        detail: `${reference(t)} · ${credit ? 'Crédit' : 'Débit'} de ${money} · Motif : ${input.reason}`,
        after: {
          transactionId: t.id,
          direction: input.direction,
          currency: currency.code,
          amount: amount.toFixed(),
        },
      });
      return t;
    },
  );
}

/**
 * Contre-passation : écritures inverses de la transaction d'origine, qui reste visible.
 * Refusée si le compte n'a plus le solde nécessaire (l'agent a déjà distribué l'argent).
 */
export async function reverse(
  id: string,
  input: ReversalInput,
  ctx: RequestContext,
): Promise<LedgerOperationResultDto> {
  const original = await prisma().ledgerTransaction.findUnique({ where: { id } });
  if (!original) throw AppError.notFound();
  return once(
    input.idempotencyKey,
    { type: 'REVERSAL', accountId: original.accountId, reversesId: original.id },
    async (tx) => {
      if (original.type === 'REVERSAL') throw AppError.conflict('TRANSACTION_NOT_REVERSIBLE');
      if (
        await tx.ledgerTransaction.findUnique({ where: { reversesId: id }, select: { id: true } })
      ) {
        throw AppError.conflict('TRANSACTION_ALREADY_REVERSED');
      }
      const entries = await tx.ledgerEntry.findMany({ where: { transactionId: id } });
      const t = await postTransaction(tx, {
        type: 'REVERSAL',
        currency: original.currency,
        amount: original.amount,
        fee: original.fee,
        commission: original.commission,
        accountId: original.accountId,
        externalRef: original.externalRef,
        reason: input.reason,
        reversesId: original.id,
        idempotencyKey: input.idempotencyKey,
        createdById: ctx.adminId,
        legs: entries.map((e) => ({ walletId: e.walletId, amount: e.amount.negated() })),
      });
      const account = original.accountId
        ? await tx.account.findUnique({ where: { id: original.accountId } })
        : null;
      const currency = await tx.currency.findUniqueOrThrow({ where: { code: original.currency } });
      const money = formatMoney(
        original.amount.toFixed(),
        currency.code,
        currency.symbol,
        currency.decimals,
      );
      await recordAudit(tx, ctx, {
        action: 'TRANSACTION_REVERSED',
        targetType: account ? 'ACCOUNT' : 'TRANSACTION',
        targetId: account?.id ?? original.id,
        targetLabel: account ? accountDisplayName(account) : reference(original),
        detail: `${reference(t)} annule ${reference(original)} · ${money} · Motif : ${input.reason}`,
        after: { transactionId: t.id, reversesId: original.id },
      });
      return t;
    },
  );
}
