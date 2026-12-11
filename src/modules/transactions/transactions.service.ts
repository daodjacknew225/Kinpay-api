import { Prisma } from '@prisma/client';
import type { Account, FeeOperation, LedgerTransaction } from '@prisma/client';
import type { ErrorCode } from '../../domain';
import {
  INTERNAL_WALLET_LABELS,
  LEDGER_CHANNEL_LABELS,
  MOBILE_MONEY_OPERATOR_LABELS,
  accountDisplayName,
  formatMoney,
  parseTransactionReference,
  shortName,
  transactionReference,
} from '../../domain';
import type {
  AccountWalletsDto,
  AdjustmentInput,
  AgentDefundingInput,
  AgentFundingInput,
  DepositInput,
  FeeQuoteDto,
  FeeQuoteQuery,
  LedgerCheckDto,
  LedgerEntryDto,
  LedgerOperationResultDto,
  LedgerTransactionDetailDto,
  LedgerTransactionDto,
  LedgerTransactionListResponse,
  ListTransactionsQuery,
  ReversalInput,
  WalletDto,
  WithdrawalInput,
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
  operationFee,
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

export const listInclude = {
  account: { select: accountSelect },
  agent: { select: accountSelect },
  recipient: { select: accountSelect },
  reverses: { select: refSelect },
  reversal: { select: refSelect },
  // Écritures des comptes (client, agent) : leur signe donne le sens (crédit ou débit)
  entries: {
    where: { wallet: { accountId: { not: null } } },
    select: { amount: true, wallet: { select: { accountId: true } } },
  },
} satisfies Prisma.LedgerTransactionInclude;

export type ListRow = Prisma.LedgerTransactionGetPayload<{ include: typeof listInclude }>;

export const reference = (t: { number: number; createdAt: Date }) =>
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

/**
 * `perspective` : compte dont on regarde l'historique. Un dépôt chez un agent crédite le client
 * mais débite l'agent : le sens affiché est celui du compte regardé.
 */
function toDto(
  t: ListRow,
  authors: Map<string, string>,
  perspective?: string,
): LedgerTransactionDto {
  const viewed = perspective ?? t.accountId;
  const own = t.entries.find((e) => e.wallet.accountId === viewed);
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
    channel: t.channel,
    agent: t.agent ? { id: t.agent.id, displayName: accountDisplayName(t.agent) } : null,
    recipient: t.recipient
      ? { id: t.recipient.id, displayName: accountDisplayName(t.recipient) }
      : null,
    operator: t.operator,
    externalRef: t.externalRef,
    reason: t.reason,
    createdAt: t.createdAt.toISOString(),
    createdBy: t.createdById ? (authors.get(t.createdById) ?? null) : null,
    reverses: t.reverses ? { id: t.reverses.id, reference: reference(t.reverses) } : null,
    reversedBy: t.reversal ? { id: t.reversal.id, reference: reference(t.reversal) } : null,
  };
}

async function toDtos(rows: ListRow[], perspective?: string): Promise<LedgerTransactionDto[]> {
  const authors = await authorNames(rows.map((r) => r.createdById));
  return rows.map((r) => toDto(r, authors, perspective));
}

/**
 * Transactions d'un compte : celles qui le concernent, pour un agent celles qu'il a servies, pour
 * un client les envois qu'il a reçus.
 */
export const concerning = (accountId: string): Prisma.LedgerTransactionWhereInput => ({
  OR: [{ accountId }, { agentId: accountId }, { recipientId: accountId }],
});

/** Jour de Kinshasa (UTC+1, sans heure d'été) → instant de début. */
const kinshasaDayStart = (day: string) => new Date(`${day}T00:00:00+01:00`);

export function listWhere(
  q: Omit<ListTransactionsQuery, 'page' | 'pageSize'>,
): Prisma.LedgerTransactionWhereInput {
  const where: Prisma.LedgerTransactionWhereInput = { type: q.type, currency: q.currency };
  const and: Prisma.LedgerTransactionWhereInput[] = [];
  if (q.accountId) and.push(concerning(q.accountId));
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
    const person: Prisma.AccountWhereInput = {
      OR: [
        { firstName: { contains } },
        { lastName: { contains } },
        { businessName: { contains } },
        ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
      ],
    };
    and.push({
      OR: [
        ...(number ? [{ number }] : []),
        { externalRef: { contains } },
        { account: person },
        { agent: person },
        { recipient: person },
      ],
    });
  }
  if (and.length) where.AND = and;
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
  return {
    items: await toDtos(rows, q.accountId),
    page: q.page,
    pageSize: q.pageSize,
    total,
  };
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

/** Soldes d'un compte : une ligne par monnaie active, plus toute devise où il garde un solde. */
export async function walletDtos(accountId: string): Promise<WalletDto[]> {
  const db = prisma();
  const wallets = await db.wallet.findMany({ where: { accountId } });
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
  return currencies.map((c): WalletDto => ({
    currency: c.code,
    symbol: c.symbol,
    decimals: c.decimals,
    balance: (byCurrency.get(c.code)?.balance ?? new Prisma.Decimal(0)).toFixed(),
    currencyActive: c.isActive,
  }));
}

/** Soldes du compte et ses dernières transactions (fiche du compte). */
export async function accountWallets(accountId: string): Promise<AccountWalletsDto> {
  const db = prisma();
  const account = await db.account.findUnique({ where: { id: accountId }, select: { id: true } });
  if (!account) throw AppError.notFound();
  const [wallets, recent] = await Promise.all([
    walletDtos(accountId),
    db.ledgerTransaction.findMany({
      where: concerning(accountId),
      include: listInclude,
      orderBy: [{ createdAt: 'desc' }, { number: 'desc' }],
      take: RECENT_ON_ACCOUNT,
    }),
  ]);
  return { wallets, recent: await toDtos(recent, accountId) };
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
export async function once(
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
        channel: original.channel,
        agentId: original.agentId,
        operator: original.operator,
        recipientId: original.recipientId,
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

// ── Dépôts et retraits (D42) ──────────────────────────────────

type CashType = 'DEPOSIT' | 'WITHDRAWAL';

/** Ligne de la grille de frais de chaque dépôt ou retrait. */
const FEE_OPERATION: Record<CashType, Record<'AGENT' | 'MOBILE_MONEY', FeeOperation>> = {
  DEPOSIT: { AGENT: 'AGENT_DEPOSIT', MOBILE_MONEY: 'MOBILE_MONEY_DEPOSIT' },
  WITHDRAWAL: { AGENT: 'AGENT_WITHDRAWAL', MOBILE_MONEY: 'MOBILE_MONEY_WITHDRAWAL' },
};

/** Frais d'un dépôt ou d'un retrait, affichés avant la confirmation. */
export async function feeQuote(q: FeeQuoteQuery): Promise<FeeQuoteDto> {
  const db = prisma();
  const currency = await operationCurrency(db, q.currency);
  const amount = toAmount(q.amount, currency.decimals);
  const fee = await operationFee(db, FEE_OPERATION[q.type][q.channel], currency, amount);
  const accountAmount = q.type === 'DEPOSIT' ? amount.minus(fee) : amount.plus(fee);
  return { fee: fee.toFixed(), accountAmount: accountAmount.toFixed() };
}

/** Début du jour en cours à Kinshasa. */
export const kinshasaToday = () =>
  kinshasaDayStart(new Date(Date.now() + 3_600_000).toISOString().slice(0, 10));

/** Début du mois en cours à Kinshasa. */
export const kinshasaMonthStart = () =>
  kinshasaDayStart(`${new Date(Date.now() + 3_600_000).toISOString().slice(0, 7)}-01`);

export type BalanceCheck = (balances: ReadonlyMap<string, Prisma.Decimal>) => void;

export interface KycLimitOptions {
  currency: string;
  amount: Prisma.Decimal;
  walletId: string;
  /**
   * Opération faite par le compte (dépôt, retrait, envoi) : plafonds par transaction et par jour.
   * Le total du jour compte ses dépôts, retraits et envois du jour (hors transactions contre-passées).
   */
  initiated: boolean;
  /** Le portefeuille est crédité : solde maximum contrôlé sous verrou (via `check`). */
  credited: boolean;
  /** Erreur si le solde maximum serait dépassé (le destinataire d'un envoi a la sienne). */
  balanceError?: ErrorCode;
}

/**
 * Plafonds du niveau KYC du compte, quand ils sont renseignés (un plafond vide n'est pas appliqué) :
 * par transaction sur le montant, par jour, solde maximum après un crédit.
 */
export async function kycLimits(
  tx: Tx,
  account: Account,
  o: KycLimitOptions,
): Promise<BalanceCheck | undefined> {
  const limit = await tx.kycLevelLimit.findUnique({
    where: { level_currency: { level: account.kycLevel, currency: o.currency } },
  });
  if (!limit) return undefined;
  if (o.initiated && limit.perTransaction && o.amount.greaterThan(limit.perTransaction)) {
    throw AppError.conflict('KYC_LIMIT_TRANSACTION');
  }
  if (o.initiated && limit.perDay) {
    const today = await tx.ledgerTransaction.aggregate({
      _sum: { amount: true },
      where: {
        accountId: account.id,
        currency: o.currency,
        type: { in: ['DEPOSIT', 'WITHDRAWAL', 'TRANSFER'] },
        reversal: null,
        createdAt: { gte: kinshasaToday() },
      },
    });
    if ((today._sum.amount ?? new Prisma.Decimal(0)).plus(o.amount).greaterThan(limit.perDay)) {
      throw AppError.conflict('KYC_LIMIT_DAY');
    }
  }
  const max = limit.maxBalance;
  if (!o.credited || !max) return undefined;
  return (balances) => {
    if (balances.get(o.walletId)!.greaterThan(max)) {
      throw AppError.conflict(o.balanceError ?? 'KYC_LIMIT_BALANCE');
    }
  };
}

/**
 * Dépôt ou retrait d'un client ou d'un marchand (D42), frais selon la grille, payés par le client :
 * - chez un agent : dépôt = l'agent cède sa monnaie électronique (agent − montant) ; retrait =
 *   l'agent la récupère en remettant le liquide (agent + montant) ;
 * - mobile money : contrepartie sur la trésorerie KinPay (argent reçu ou envoyé par l'opérateur).
 * Dépôt : compte + (montant − frais) ; retrait : compte − (montant + frais) ; frais au compte « Frais ».
 */
async function cashOperation(
  type: CashType,
  input: DepositInput | WithdrawalInput,
  ctx: RequestContext,
): Promise<LedgerOperationResultDto> {
  const currency = await operationCurrency(prisma(), input.currency);
  const amount = toAmount(input.amount, currency.decimals);
  const deposit = type === 'DEPOSIT';
  return once(
    input.idempotencyKey,
    { type, accountId: input.accountId, currency: currency.code, amount },
    async (tx) => {
      const account = await tx.account.findUnique({ where: { id: input.accountId } });
      if (!account) throw AppError.notFound();
      if (account.type === 'AGENT') throw AppError.conflict('AGENT_ACCOUNT_OPERATION');
      if (account.status !== 'ACTIVE') throw AppError.conflict('ACCOUNT_BLOCKED_OPERATION');

      let agent: Account | null = null;
      if (input.channel === 'AGENT') {
        agent = await tx.account.findUnique({ where: { id: input.agentId ?? '' } });
        if (!agent || agent.type !== 'AGENT' || agent.status !== 'ACTIVE' || agent.kycLevel < 2) {
          throw AppError.conflict('AGENT_NOT_ELIGIBLE');
        }
      }
      const fee = await operationFee(tx, FEE_OPERATION[type][input.channel], currency, amount);
      if (deposit && fee.greaterThanOrEqualTo(amount)) {
        throw AppError.conflict('FEE_EXCEEDS_AMOUNT');
      }

      const wallet = await ensureWallet(tx, { accountId: account.id }, currency.code);
      const counter = agent
        ? await ensureWallet(tx, { accountId: agent.id }, currency.code)
        : await ensureWallet(tx, { internalKind: 'TREASURY' }, currency.code);
      const check = await kycLimits(tx, account, {
        currency: currency.code,
        amount,
        walletId: wallet,
        initiated: true,
        credited: deposit,
      });
      const legs = deposit
        ? [
            { walletId: counter, amount: amount.negated() },
            { walletId: wallet, amount: amount.minus(fee) },
          ]
        : [
            { walletId: wallet, amount: amount.plus(fee).negated() },
            { walletId: counter, amount },
          ];
      if (!fee.isZero()) {
        legs.push({
          walletId: await ensureWallet(tx, { internalKind: 'FEES' }, currency.code),
          amount: fee,
        });
      }
      const operator = input.channel === 'MOBILE_MONEY' ? (input.operator ?? null) : null;
      const t = await postTransaction(tx, {
        type,
        currency: currency.code,
        amount,
        fee,
        accountId: account.id,
        channel: input.channel,
        agentId: agent?.id ?? null,
        operator,
        externalRef: input.externalRef ?? null,
        reason: input.reason ?? null,
        idempotencyKey: input.idempotencyKey,
        createdById: ctx.adminId,
        legs,
        insufficient: deposit && agent ? { [counter]: 'AGENT_INSUFFICIENT_FUNDS' } : undefined,
        check,
      });

      const money = (v: Prisma.Decimal) =>
        formatMoney(v.toFixed(), currency.code, currency.symbol, currency.decimals);
      const via = agent
        ? `Chez l’agent ${accountDisplayName(agent)}`
        : `${LEDGER_CHANNEL_LABELS.MOBILE_MONEY} ${operator ? MOBILE_MONEY_OPERATOR_LABELS[operator] : ''}`.trim();
      const detail = [
        reference(t),
        money(amount),
        via,
        ...(fee.isZero() ? [] : [`Frais : ${money(fee)}`]),
        ...(input.externalRef ? [`Réf. : ${input.externalRef}`] : []),
        ...(input.reason ? [input.reason] : []),
      ].join(' · ');
      const after = {
        transactionId: t.id,
        channel: input.channel,
        currency: currency.code,
        amount: amount.toFixed(),
        fee: fee.toFixed(),
      };
      const action = deposit ? 'TRANSACTION_DEPOSITED' : 'TRANSACTION_WITHDRAWN';
      await recordAudit(tx, ctx, {
        action,
        targetType: 'ACCOUNT',
        targetId: account.id,
        targetLabel: accountDisplayName(account),
        detail,
        after,
      });
      if (agent) {
        await recordAudit(tx, ctx, {
          action,
          targetType: 'ACCOUNT',
          targetId: agent.id,
          targetLabel: accountDisplayName(agent),
          detail: `${reference(t)} · ${money(amount)} · ${deposit ? 'Dépôt' : 'Retrait'} de ${accountDisplayName(account)}`,
          after,
        });
      }
      return t;
    },
  );
}

export const deposit = (input: DepositInput, ctx: RequestContext) =>
  cashOperation('DEPOSIT', input, ctx);

export const withdraw = (input: WithdrawalInput, ctx: RequestContext) =>
  cashOperation('WITHDRAWAL', input, ctx);

/**
 * Retrait d'un agent (D42) : KinPay lui remet du liquide contre sa monnaie électronique (agent −
 * montant, trésorerie + montant). Possible même si l'agent est bloqué, pour solder son compte.
 */
export async function defundAgent(
  input: AgentDefundingInput,
  ctx: RequestContext,
): Promise<LedgerOperationResultDto> {
  const currency = await operationCurrency(prisma(), input.currency);
  const amount = toAmount(input.amount, currency.decimals);
  return once(
    input.idempotencyKey,
    { type: 'AGENT_DEFUNDING', accountId: input.agentId, currency: currency.code, amount },
    async (tx) => {
      const agent = await tx.account.findUnique({ where: { id: input.agentId } });
      if (!agent) throw AppError.notFound();
      if (agent.type !== 'AGENT') throw AppError.conflict('AGENT_REQUIRED');
      const treasury = await ensureWallet(tx, { internalKind: 'TREASURY' }, currency.code);
      const wallet = await ensureWallet(tx, { accountId: agent.id }, currency.code);
      const t = await postTransaction(tx, {
        type: 'AGENT_DEFUNDING',
        currency: currency.code,
        amount,
        accountId: agent.id,
        externalRef: input.externalRef,
        reason: input.reason ?? null,
        idempotencyKey: input.idempotencyKey,
        createdById: ctx.adminId,
        legs: [
          { walletId: wallet, amount: amount.negated() },
          { walletId: treasury, amount },
        ],
      });
      const money = formatMoney(
        amount.toFixed(),
        currency.code,
        currency.symbol,
        currency.decimals,
      );
      await recordAudit(tx, ctx, {
        action: 'TRANSACTION_AGENT_DEFUNDED',
        targetType: 'ACCOUNT',
        targetId: agent.id,
        targetLabel: accountDisplayName(agent),
        detail: `${reference(t)} · ${money} · Reçu : ${input.externalRef}${input.reason ? ` · ${input.reason}` : ''}`,
        after: { transactionId: t.id, currency: currency.code, amount: amount.toFixed() },
      });
      return t;
    },
  );
}
