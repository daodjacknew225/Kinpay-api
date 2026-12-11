/**
 * Mobile money par le partenaire de paiement SasPay (D45).
 *
 * - Dépôt (« Ajouter de l'argent », console « Via SasPay ») : la demande est poussée sur le
 *   téléphone du client ; rien n'est écrit au grand livre avant que le partenaire confirme le
 *   paiement. Écriture : « Fonds chez le partenaire » − montant, compte + (montant − frais),
 *   « Frais encaissés » + frais.
 * - Retrait (« Vers mobile money », console) : l'argent est réservé dès la demande (écriture de
 *   retrait : compte − (montant + frais), partenaire + montant, frais + frais), puis le partenaire
 *   paie le numéro ; en cas d'échec, l'écriture est contre-passée et le client remboursé.
 *
 * Frais du partenaire à la charge de KinPay (choix du porteur, 1b) ; CDF seulement. Le statut
 * arrive par notification signée (webhook) ; à défaut, il est revérifié à la demande et toutes les
 * minutes. Après le délai (15 min), un dépôt sans réponse est déclaré échoué ; un retrait reste en
 * attente tant que le partenaire ne donne pas d'issue (le rembourser risquerait un double paiement).
 */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { Account, MobileMoneyOperation } from '@prisma/client';
import {
  HOSTED_CURRENCY,
  HOSTED_METHODS,
  PARTNER_CURRENCY,
  PARTNER_METHOD_LABELS,
  PARTNER_OPERATORS,
  accountDisplayName,
  formatMoney,
  formatPhone,
} from '../../domain';
import type {
  AdminMobileMoneyInput,
  AdminMobileMoneyOperationDto,
  ListMobileMoneyQuery,
  MobileMoneyAvailabilityDto,
  MobileMoneyDirection,
  MobileMoneyOperationDto,
  MobileMoneyOperationListResponse,
  MobileMoneyQuoteQuery,
  FeeQuoteDto,
  HostedMethod,
  PartnerMethod,
  PartnerOperator,
} from '../../domain';
import { env } from '../../config/env';
import { AppError } from '../../lib/app-error';
import { logger } from '../../lib/logger';
import { prisma } from '../../lib/prisma';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import * as partner from '../../lib/saspay';
import type { PartnerCheck, PartnerConfig } from '../../lib/saspay';
import { recordAudit } from '../audit/audit.service';
import {
  ensureWallet,
  operationCurrency,
  operationFee,
  postTransaction,
  retryOnDeadlock,
  toAmount,
} from '../transactions/ledger';
import { kinshasaToday, kycLimits, reference } from '../transactions/transactions.service';

/** Code réseau du partenaire pour chaque opérateur pris en charge. */
const NETWORKS: Record<PartnerOperator, string> = {
  MPESA: 'vodacom_cd',
  ORANGE_MONEY: 'orange_cd',
  AIRTEL_MONEY: 'airtel_cd',
};

const FEE_OPERATION = {
  DEPOSIT: 'MOBILE_MONEY_DEPOSIT',
  WITHDRAWAL: 'MOBILE_MONEY_WITHDRAWAL',
} as const;

/** Ligne de la grille de frais d'un dépôt selon le moyen de paiement (D46). */
const DEPOSIT_FEE = {
  MOBILE_MONEY: 'MOBILE_MONEY_DEPOSIT',
  CARD: 'CARD_DEPOSIT',
  CRYPTO: 'CRYPTO_DEPOSIT',
} as const;

/** Code réseau du partenaire pour la carte et la crypto (réseaux globaux, USD). */
const HOSTED_NETWORKS: Record<HostedMethod, string> = { CARD: 'card', CRYPTO: 'crypto' };

/** Contexte des mises à jour automatiques (notification, vérification périodique). */
const SYSTEM: RequestContext = { adminId: null, ip: null, userAgent: 'KinPay (mobile money)' };

const ZERO = new Prisma.Decimal(0);

const withRelations = {
  account: true,
  transaction: { select: { number: true, createdAt: true } },
} as const;
type OperationRow = Prisma.MobileMoneyOperationGetPayload<{ include: typeof withRelations }>;

// ── Configuration et contrôles ─────────────────────────────────

function config(): PartnerConfig {
  const cfg = partner.partnerConfig();
  if (!cfg) throw new AppError(503, 'MOBILE_MONEY_UNAVAILABLE');
  return cfg;
}

export function availability(): MobileMoneyAvailabilityDto {
  const cfg = partner.partnerConfig();
  return {
    enabled: !!cfg,
    currency: PARTNER_CURRENCY,
    operators: [...PARTNER_OPERATORS],
    testMaxAmount: cfg?.maxAmount != null ? String(cfg.maxAmount) : null,
    hosted: {
      methods: cfg?.hosted ? [...HOSTED_METHODS] : [],
      currency: HOSTED_CURRENCY,
      testMaxAmount: cfg?.maxAmountUsd != null ? String(cfg.maxAmountUsd) : null,
    },
  };
}

function partnerOperator(operator: string): PartnerOperator {
  if (!(PARTNER_OPERATORS as readonly string[]).includes(operator)) {
    throw AppError.badRequest('MOBILE_MONEY_OPERATOR_UNSUPPORTED');
  }
  return operator as PartnerOperator;
}

/** Garde-fous d'un environnement de test branché sur l'API réelle (argent réel). */
function checkGuards(cfg: PartnerConfig, amount: Prisma.Decimal, phone: string): void {
  if (cfg.maxAmount != null && amount.greaterThan(cfg.maxAmount)) {
    throw AppError.conflict('MOBILE_MONEY_TEST_RESTRICTED');
  }
  if (cfg.allowedPhones && !cfg.allowedPhones.includes(phone)) {
    throw AppError.conflict('MOBILE_MONEY_TEST_RESTRICTED');
  }
}

async function partnerCurrency(code: string) {
  if (code !== PARTNER_CURRENCY) throw AppError.badRequest('MOBILE_MONEY_CURRENCY_UNSUPPORTED');
  return operationCurrency(prisma(), code);
}

function eligibleAccount(account: Account | null): Account {
  if (!account) throw AppError.notFound();
  if (account.type === 'AGENT') throw AppError.conflict('MOBILE_MONEY_ACCOUNT_TYPE');
  if (account.status !== 'ACTIVE') throw AppError.conflict('ACCOUNT_BLOCKED_OPERATION');
  return account;
}

/** Frais KinPay d'une opération mobile money, affichés avant la confirmation. */
export async function quote(q: MobileMoneyQuoteQuery): Promise<FeeQuoteDto> {
  const hosted = q.method !== 'MOBILE_MONEY';
  if (hosted && (q.direction !== 'DEPOSIT' || q.currency !== HOSTED_CURRENCY)) {
    throw AppError.badRequest('ONLINE_PAYMENT_CURRENCY_UNSUPPORTED');
  }
  const currency = hosted
    ? await operationCurrency(prisma(), HOSTED_CURRENCY)
    : await partnerCurrency(q.currency);
  const amount = toAmount(q.amount, currency.decimals);
  const operation = q.direction === 'DEPOSIT' ? DEPOSIT_FEE[q.method] : FEE_OPERATION.WITHDRAWAL;
  const fee = await operationFee(prisma(), operation, currency, amount);
  const accountAmount = q.direction === 'DEPOSIT' ? amount.minus(fee) : amount.plus(fee);
  return { fee: fee.toFixed(), accountAmount: accountAmount.toFixed() };
}

/**
 * Plafonds KYC d'un dépôt, contrôlés à la demande (l'argent n'est pas encore là) : par opération,
 * par jour (dépôts en attente compris) et solde maximum une fois crédité.
 */
async function depositLimits(
  tx: Tx,
  account: Account,
  currency: string,
  amount: Prisma.Decimal,
  credited: Prisma.Decimal,
): Promise<void> {
  const limit = await tx.kycLevelLimit.findUnique({
    where: { level_currency: { level: account.kycLevel, currency } },
  });
  if (!limit) return;
  if (limit.perTransaction && amount.greaterThan(limit.perTransaction)) {
    throw AppError.conflict('KYC_LIMIT_TRANSACTION');
  }
  const pending = await tx.mobileMoneyOperation.aggregate({
    _sum: { amount: true },
    where: { accountId: account.id, currency, direction: 'DEPOSIT', status: 'PENDING' },
  });
  const pendingAmount = pending._sum.amount ?? ZERO;
  if (limit.perDay) {
    const today = await tx.ledgerTransaction.aggregate({
      _sum: { amount: true },
      where: {
        accountId: account.id,
        currency,
        type: { in: ['DEPOSIT', 'WITHDRAWAL', 'TRANSFER'] },
        reversal: null,
        createdAt: { gte: kinshasaToday() },
      },
    });
    const total = (today._sum.amount ?? ZERO).plus(pendingAmount).plus(amount);
    if (total.greaterThan(limit.perDay)) throw AppError.conflict('KYC_LIMIT_DAY');
  }
  if (limit.maxBalance) {
    const wallet = await tx.wallet.findUnique({
      where: { accountId_currency: { accountId: account.id, currency } },
    });
    const after = (wallet?.balance ?? ZERO).plus(pendingAmount).plus(credited);
    if (after.greaterThan(limit.maxBalance)) throw AppError.conflict('KYC_LIMIT_BALANCE');
  }
}

/** Même clé déjà utilisée : la même demande est renvoyée, une demande différente est refusée. */
async function existingRequest(
  key: string,
  expected: { accountId: string; direction: MobileMoneyDirection; amount: Prisma.Decimal },
): Promise<OperationRow | null> {
  const op = await prisma().mobileMoneyOperation.findUnique({
    where: { idempotencyKey: key },
    include: withRelations,
  });
  if (!op) return null;
  if (
    op.accountId !== expected.accountId ||
    op.direction !== expected.direction ||
    !op.amount.equals(expected.amount)
  ) {
    throw AppError.conflict('IDEMPOTENCY_CONFLICT');
  }
  return op;
}

// ── Demandes ───────────────────────────────────────────────────

interface OperationRequest {
  accountId: string;
  currency: string;
  amount: string;
  operator: string;
  phone: string;
  note?: string | undefined;
  idempotencyKey: string;
}

function moneyText(
  v: Prisma.Decimal,
  currency: { code: string; symbol: string; decimals: number },
) {
  return formatMoney(v.toFixed(), currency.code, currency.symbol, currency.decimals);
}

/** Dépôt : demande de paiement poussée sur le téléphone ; le compte est crédité à la confirmation. */
export async function requestDeposit(
  input: OperationRequest,
  ctx: RequestContext,
): Promise<OperationRow> {
  const cfg = config();
  const currency = await partnerCurrency(input.currency);
  const amount = toAmount(input.amount, currency.decimals);
  const operator = partnerOperator(input.operator);
  checkGuards(cfg, amount, input.phone);
  return createDeposit(
    {
      accountId: input.accountId,
      method: 'MOBILE_MONEY',
      currency,
      amount,
      operator,
      phone: input.phone,
      note: input.note ?? null,
      idempotencyKey: input.idempotencyKey,
      returnOrigin: null,
    },
    ctx,
  );
}

/**
 * Dépôt par carte bancaire ou en crypto (D46), en USD : le client paie sur la page du partenaire,
 * qui le ramène ensuite sur `returnUrl` ; le compte est crédité à la confirmation.
 */
export async function requestHostedDeposit(
  input: {
    accountId: string;
    method: HostedMethod;
    currency: string;
    amount: string;
    idempotencyKey: string;
    /** Adresse de l'espace client (https://…) où le partenaire ramène le client. */
    returnOrigin: string;
  },
  ctx: RequestContext,
): Promise<OperationRow> {
  const cfg = config();
  if (!cfg.hosted) throw new AppError(503, 'MOBILE_MONEY_UNAVAILABLE');
  if (input.currency !== HOSTED_CURRENCY) {
    throw AppError.badRequest('ONLINE_PAYMENT_CURRENCY_UNSUPPORTED');
  }
  const currency = await operationCurrency(prisma(), HOSTED_CURRENCY);
  const amount = toAmount(input.amount, currency.decimals);
  if (cfg.maxAmountUsd != null && amount.greaterThan(cfg.maxAmountUsd)) {
    throw AppError.conflict('MOBILE_MONEY_TEST_RESTRICTED');
  }
  if (cfg.allowedPhones) {
    // Hors production : seuls les comptes dont le numéro est dans la liste de test
    const owner = await prisma().account.findUnique({ where: { id: input.accountId } });
    if (!owner || !cfg.allowedPhones.includes(owner.phone)) {
      throw AppError.conflict('MOBILE_MONEY_TEST_RESTRICTED');
    }
  }
  return createDeposit(
    {
      accountId: input.accountId,
      method: input.method,
      currency,
      amount,
      operator: null,
      phone: null,
      note: null,
      idempotencyKey: input.idempotencyKey,
      returnOrigin: input.returnOrigin,
    },
    ctx,
  );
}

async function createDeposit(
  d: {
    accountId: string;
    method: PartnerMethod;
    currency: { code: string; symbol: string; decimals: number };
    amount: Prisma.Decimal;
    operator: PartnerOperator | null;
    phone: string | null;
    note: string | null;
    idempotencyKey: string;
    returnOrigin: string | null;
  },
  ctx: RequestContext,
): Promise<OperationRow> {
  const { currency, amount } = d;
  const id = randomUUID();
  const already = await existingRequest(d.idempotencyKey, {
    accountId: d.accountId,
    direction: 'DEPOSIT',
    amount,
  });
  if (already) return already;

  const op = await retryOnDeadlock(() =>
    prisma().$transaction(async (tx) => {
      const account = eligibleAccount(await tx.account.findUnique({ where: { id: d.accountId } }));
      const fee = await operationFee(tx, DEPOSIT_FEE[d.method], currency, amount);
      if (fee.greaterThanOrEqualTo(amount)) throw AppError.conflict('FEE_EXCEEDS_AMOUNT');
      await depositLimits(tx, account, currency.code, amount, amount.minus(fee));
      const created = await tx.mobileMoneyOperation.create({
        data: {
          id,
          direction: 'DEPOSIT',
          method: d.method,
          accountId: account.id,
          currency: currency.code,
          amount,
          fee,
          operator: d.operator,
          phone: d.phone,
          note: d.note,
          idempotencyKey: d.idempotencyKey,
          returnUrl: d.returnOrigin ? defaultReturnUrl(id, d.returnOrigin) : null,
          createdById: ctx.adminId,
        },
      });
      await recordAudit(tx, ctx, {
        action: 'MOBILE_MONEY_DEPOSIT_REQUESTED',
        targetType: 'ACCOUNT',
        targetId: account.id,
        targetLabel: accountDisplayName(account),
        detail: [
          moneyText(amount, currency),
          meansLabel(created),
          ...(fee.isZero() ? [] : [`Frais : ${moneyText(fee, currency)}`]),
          ...(d.note ? [d.note] : []),
        ].join(' · '),
        after: { operationId: created.id, amount: amount.toFixed(), fee: fee.toFixed() },
      });
      return created;
    }),
  );
  await submit(op.id);
  return load(op.id);
}

/** « Airtel Money +243 99 … », « Carte bancaire », « Crypto ». */
function meansLabel(op: Pick<MobileMoneyOperation, 'method' | 'operator' | 'phone'>): string {
  if (op.method !== 'MOBILE_MONEY') return PARTNER_METHOD_LABELS[op.method];
  return `${operatorLabel(op.operator ?? '')} ${op.phone ? formatPhone(op.phone) : ''}`.trim();
}

/** Retrait : l'argent est réservé tout de suite, puis le partenaire paie le numéro. */
export async function requestWithdrawal(
  input: OperationRequest,
  ctx: RequestContext,
): Promise<OperationRow> {
  const cfg = config();
  const currency = await partnerCurrency(input.currency);
  const amount = toAmount(input.amount, currency.decimals);
  const operator = partnerOperator(input.operator);
  checkGuards(cfg, amount, input.phone);
  const already = await existingRequest(input.idempotencyKey, {
    accountId: input.accountId,
    direction: 'WITHDRAWAL',
    amount,
  });
  if (already) return already;

  const op = await retryOnDeadlock(() =>
    prisma().$transaction(async (tx) => {
      const account = eligibleAccount(
        await tx.account.findUnique({ where: { id: input.accountId } }),
      );
      const fee = await operationFee(tx, FEE_OPERATION.WITHDRAWAL, currency, amount);
      const wallet = await ensureWallet(tx, { accountId: account.id }, currency.code);
      const partnerWallet = await ensureWallet(
        tx,
        { internalKind: 'PAYMENT_PARTNER' },
        currency.code,
      );
      const check = await kycLimits(tx, account, {
        currency: currency.code,
        amount,
        walletId: wallet,
        initiated: true,
        credited: false,
      });
      const created = await tx.mobileMoneyOperation.create({
        data: {
          direction: 'WITHDRAWAL',
          accountId: account.id,
          currency: currency.code,
          amount,
          fee,
          operator,
          phone: input.phone,
          note: input.note ?? null,
          idempotencyKey: input.idempotencyKey,
          createdById: ctx.adminId,
        },
      });
      const legs = [
        { walletId: wallet, amount: amount.plus(fee).negated() },
        { walletId: partnerWallet, amount },
      ];
      if (!fee.isZero()) {
        legs.push({
          walletId: await ensureWallet(tx, { internalKind: 'FEES' }, currency.code),
          amount: fee,
        });
      }
      const t = await postTransaction(tx, {
        type: 'WITHDRAWAL',
        currency: currency.code,
        amount,
        fee,
        accountId: account.id,
        channel: 'MOBILE_MONEY',
        operator,
        reason: input.note ?? null,
        idempotencyKey: created.id,
        createdById: ctx.adminId,
        legs,
        check,
      });
      await tx.mobileMoneyOperation.update({
        where: { id: created.id },
        data: { transactionId: t.id },
      });
      await recordAudit(tx, ctx, {
        action: 'MOBILE_MONEY_WITHDRAWAL_REQUESTED',
        targetType: 'ACCOUNT',
        targetId: account.id,
        targetLabel: accountDisplayName(account),
        detail: [
          reference(t),
          moneyText(amount, currency),
          `Vers ${operatorLabel(operator)} ${formatPhone(input.phone)}`,
          ...(fee.isZero() ? [] : [`Frais : ${moneyText(fee, currency)}`]),
          ...(input.note ? [input.note] : []),
        ].join(' · '),
        after: { operationId: created.id, transactionId: t.id, amount: amount.toFixed() },
      });
      return created;
    }),
  );
  await submit(op.id);
  return load(op.id);
}

function operatorLabel(operator: PartnerOperator | string): string {
  return (
    { MPESA: 'M-Pesa', ORANGE_MONEY: 'Orange Money', AIRTEL_MONEY: 'Airtel Money' }[
      operator as PartnerOperator
    ] ?? operator
  );
}

/** Adresse e-mail demandée par le partenaire : celle du titulaire, sinon l'expéditeur de KinPay. */
function customerEmail(account: Account): string {
  if (account.email) return account.email;
  const from = /<([^>]+)>/.exec(env().SMTP_FROM)?.[1] ?? env().SMTP_FROM;
  return from.includes('@') ? from.trim() : 'no-reply@kinpay.local';
}

/** Retour après paiement sur la page du partenaire, à défaut d'adresse fournie par l'espace client. */
export function defaultReturnUrl(operationId: string, origin = env().WEB_ORIGIN): string {
  return `${origin.replace(/\/$/, '')}/client/ajouter?operation=${encodeURIComponent(operationId)}`;
}

/**
 * Envoi de la demande au partenaire (clé d'idempotence = id de l'opération : un nouvel envoi après
 * une coupure ne crée pas de doublon). Refus définitif → échec ; partenaire injoignable → la
 * vérification périodique renverra la demande.
 */
async function submit(id: string): Promise<void> {
  const cfg = partner.partnerConfig();
  if (!cfg) return;
  const op = await prisma().mobileMoneyOperation.findUniqueOrThrow({
    where: { id },
    include: { account: true },
  });
  if (op.providerId || op.status !== 'PENDING') return;
  const hosted = op.method !== 'MOBILE_MONEY';
  const network =
    op.method === 'MOBILE_MONEY'
      ? NETWORKS[op.operator as PartnerOperator]
      : HOSTED_NETWORKS[op.method];
  const metadata = { kinpay_operation: op.id };
  try {
    const result =
      op.direction === 'DEPOSIT'
        ? await partner.collect(
            cfg,
            {
              amount: op.amount.toFixed(),
              currency: op.currency,
              network,
              // Carte et crypto : pas de numéro à débiter, celui du titulaire est transmis
              phone: op.phone ?? op.account.phone,
              email: customerEmail(op.account),
              firstName: op.account.firstName ?? op.account.businessName ?? 'Client',
              lastName: op.account.lastName ?? 'KinPay',
              description: hosted
                ? `KinPay Cash : ajout d’argent (${PARTNER_METHOD_LABELS[op.method].toLowerCase()})`
                : 'KinPay Cash : ajout d’argent',
              metadata,
              returnUrl: hosted ? (op.returnUrl ?? defaultReturnUrl(op.id)) : null,
            },
            op.id,
          )
        : await partner.payout(
            cfg,
            {
              amount: op.amount.toFixed(),
              currency: op.currency,
              network,
              phone: op.phone ?? '',
              description: 'KinPay Cash : retrait vers mobile money',
              metadata,
            },
            op.id,
          );
    await prisma().mobileMoneyOperation.update({
      where: { id },
      data: { providerId: result.id, checkoutUrl: result.checkoutUrl, lastCheckedAt: new Date() },
    });
    if (result.status !== 'PENDING') {
      await settle(id, { status: result.status, reference: null, fee: null });
    }
  } catch (err) {
    if (err instanceof partner.PartnerRejected) {
      logger.warn({ operationId: id, code: err.code }, 'Opération mobile money refusée par SasPay');
      await settle(id, { status: 'FAILED', reference: null, fee: null }, refusal(err, op.method));
      return;
    }
    if (err instanceof partner.PartnerUnavailable) {
      logger.warn({ operationId: id, err: err.message }, 'SasPay injoignable, nouvel essai prévu');
      await prisma().mobileMoneyOperation.update({
        where: { id },
        data: { lastCheckedAt: new Date() },
      });
      return;
    }
    throw err;
  }
}

/** Motif d'échec lisible, sans détail technique superflu. */
function refusal(err: partner.PartnerRejected, method: PartnerMethod): string {
  // Moyen non activé sur la boutique SasPay (ex. card_payments_disabled) : message pour le client
  if (/_payments?_disabled$/.test(err.code)) {
    return `Le paiement par ${PARTNER_METHOD_LABELS[method].toLowerCase()} n’est pas encore disponible. Essayez un autre moyen.`;
  }
  const known: Record<string, string> = {
    insufficient_balance: 'Solde insuffisant chez le partenaire de paiement.',
    invalid_customer: 'Numéro refusé par l’opérateur.',
    invalid_method: 'Opérateur indisponible.',
    no_route_available: 'Opérateur momentanément indisponible.',
    ip_not_whitelisted: 'Serveur non autorisé chez le partenaire (liste blanche IP).',
    payout_not_enabled: 'Retraits non activés chez le partenaire.',
  };
  return (known[err.code] ?? `Refusé par le partenaire (${err.code}).`).slice(0, 255);
}

// ── Issue d'une opération ──────────────────────────────────────

/**
 * Applique l'issue donnée par le partenaire, une seule fois (ligne verrouillée) :
 * dépôt réussi → crédit du compte ; retrait échoué → contre-passation (remboursement).
 * Un dépôt déclaré échoué après le délai reste créditable si le partenaire confirme ensuite le
 * paiement (l'argent a bien été reçu).
 */
export async function settle(
  id: string,
  check: PartnerCheck,
  failureReason?: string,
): Promise<void> {
  if (check.status === 'PENDING') {
    await prisma().mobileMoneyOperation.update({
      where: { id },
      data: { lastCheckedAt: new Date() },
    });
    return;
  }
  await retryOnDeadlock(() =>
    prisma().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM operations_mobile_money WHERE id = ${id} FOR UPDATE`;
      const op = await tx.mobileMoneyOperation.findUniqueOrThrow({
        where: { id },
        include: { account: true },
      });
      const now = new Date();
      const providerData = {
        lastCheckedAt: now,
        providerRef: check.reference ?? op.providerRef,
        providerFee: check.fee != null ? new Prisma.Decimal(check.fee) : op.providerFee,
      };
      if (op.status === 'SUCCESS') return;
      if (check.status === 'SUCCESS') {
        if (op.direction === 'WITHDRAWAL' && op.status === 'FAILED') {
          // Ne doit pas arriver : un retrait remboursé puis payé. À traiter à la main.
          logger.error({ operationId: id }, 'Retrait mobile money payé après remboursement');
          return;
        }
        let transactionId = op.transactionId;
        if (op.direction === 'DEPOSIT') {
          transactionId = (await postDeposit(tx, op, check.reference)).id;
        }
        await tx.mobileMoneyOperation.update({
          where: { id },
          data: { ...providerData, status: 'SUCCESS', transactionId, completedAt: now },
        });
        await audit(tx, op, 'MOBILE_MONEY_SUCCEEDED', check.reference);
        return;
      }
      if (op.status === 'FAILED') return;
      if (op.direction === 'WITHDRAWAL' && op.transactionId) {
        await refundWithdrawal(tx, op.transactionId, op.id);
      }
      await tx.mobileMoneyOperation.update({
        where: { id },
        data: {
          ...providerData,
          status: 'FAILED',
          completedAt: now,
          failureReason: (failureReason ?? 'Paiement refusé ou annulé.').slice(0, 255),
        },
      });
      await audit(tx, op, 'MOBILE_MONEY_FAILED', failureReason ?? null);
    }),
  );
}

/** Crédit d'un dépôt confirmé : partenaire − montant, compte + (montant − frais), frais + frais. */
async function postDeposit(tx: Tx, op: MobileMoneyOperation, providerRef: string | null) {
  const wallet = await ensureWallet(tx, { accountId: op.accountId }, op.currency);
  const partnerWallet = await ensureWallet(tx, { internalKind: 'PAYMENT_PARTNER' }, op.currency);
  const legs = [
    { walletId: partnerWallet, amount: op.amount.negated() },
    { walletId: wallet, amount: op.amount.minus(op.fee) },
  ];
  if (!op.fee.isZero()) {
    legs.push({
      walletId: await ensureWallet(tx, { internalKind: 'FEES' }, op.currency),
      amount: op.fee,
    });
  }
  return postTransaction(tx, {
    type: 'DEPOSIT',
    currency: op.currency,
    amount: op.amount,
    fee: op.fee,
    accountId: op.accountId,
    channel: op.method,
    operator: op.operator,
    externalRef: (providerRef ?? op.providerRef ?? op.providerId)?.slice(0, 100) ?? null,
    reason: op.note,
    idempotencyKey: op.id,
    createdById: op.createdById,
    legs,
  });
}

/** Remboursement d'un retrait échoué : écritures inverses du retrait réservé. */
async function refundWithdrawal(tx: Tx, transactionId: string, operationId: string) {
  const original = await tx.ledgerTransaction.findUniqueOrThrow({ where: { id: transactionId } });
  if (await tx.ledgerTransaction.findUnique({ where: { reversesId: transactionId } })) return;
  const entries = await tx.ledgerEntry.findMany({ where: { transactionId } });
  await postTransaction(tx, {
    type: 'REVERSAL',
    currency: original.currency,
    amount: original.amount,
    fee: original.fee,
    accountId: original.accountId,
    channel: original.channel,
    operator: original.operator,
    externalRef: original.externalRef,
    reason: 'Retrait mobile money échoué : remboursement automatique.',
    reversesId: original.id,
    idempotencyKey: `${operationId}-r`,
    createdById: null,
    legs: entries.map((e) => ({ walletId: e.walletId, amount: e.amount.negated() })),
  });
}

async function audit(
  tx: Tx,
  op: MobileMoneyOperation & { account: Account },
  action: 'MOBILE_MONEY_SUCCEEDED' | 'MOBILE_MONEY_FAILED',
  detail: string | null,
): Promise<void> {
  const currency = await tx.currency.findUniqueOrThrow({ where: { code: op.currency } });
  await recordAudit(tx, SYSTEM, {
    action,
    targetType: 'ACCOUNT',
    targetId: op.accountId,
    targetLabel: accountDisplayName(op.account),
    detail: [
      op.direction === 'DEPOSIT' ? 'Dépôt' : 'Retrait',
      moneyText(op.amount, currency),
      meansLabel(op),
      ...(detail ? [detail] : []),
    ].join(' · '),
    after: { operationId: op.id },
  });
}

/**
 * Revérifie une opération en attente auprès du partenaire (demande non transmise → renvoyée).
 * `minAgeMs` évite d'interroger le partenaire à chaque rafraîchissement d'écran.
 */
export async function refresh(id: string, minAgeMs = 0): Promise<void> {
  const cfg = partner.partnerConfig();
  if (!cfg) return;
  const op = await prisma().mobileMoneyOperation.findUnique({ where: { id } });
  if (!op || op.status === 'SUCCESS') return;
  if (op.status === 'FAILED' && op.direction === 'WITHDRAWAL') return;
  if (op.lastCheckedAt && Date.now() - op.lastCheckedAt.getTime() < minAgeMs) return;
  if (!op.providerId) {
    if (op.status === 'PENDING') await submit(id);
    return;
  }
  // Un dépôt échoué n'est revérifié que s'il a été déclaré échoué faute de réponse (délai)
  if (op.status === 'FAILED' && !op.failureReason?.startsWith('Délai')) return;
  try {
    const check = await partner.verify(cfg, op.direction, op.providerId);
    await settle(id, check);
  } catch (err) {
    if (err instanceof partner.PartnerUnavailable || err instanceof partner.PartnerRejected) {
      logger.warn({ operationId: id, err: err.message }, 'Vérification SasPay impossible');
      return;
    }
    throw err;
  }
}

/** Notification du partenaire : retrouve l'opération et revérifie son statut réel. */
export async function onPartnerEvent(
  providerId: string,
  reported: partner.PartnerStatus,
): Promise<void> {
  const op = await prisma().mobileMoneyOperation.findUnique({ where: { providerId } });
  if (!op) return; // Opération d'un autre environnement (même compte SasPay) : ignorée
  const cfg = partner.partnerConfig();
  if (!cfg) return;
  try {
    await settle(op.id, await partner.verify(cfg, op.direction, providerId));
  } catch (err) {
    if (!(err instanceof partner.PartnerUnavailable)) throw err;
    // Vérification impossible : la notification est signée, son statut fait foi
    await settle(op.id, { status: reported, reference: null, fee: null });
  }
}

/**
 * Vérification périodique (toutes les minutes) des opérations en attente ; après le délai, un
 * dépôt sans réponse est déclaré échoué (un retrait continue d'être suivi, voir l'en-tête).
 */
export async function sweep(now = new Date()): Promise<void> {
  if (!partner.partnerConfig()) return;
  const timeoutMs = env().MOBILE_MONEY_TIMEOUT_MINUTES * 60_000;
  const pending = await prisma().mobileMoneyOperation.findMany({
    where: {
      status: 'PENDING',
      OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: new Date(now.getTime() - 50_000) } }],
    },
    orderBy: { createdAt: 'asc' },
    take: 25,
  });
  for (const op of pending) {
    try {
      await refresh(op.id);
      const late = now.getTime() - op.createdAt.getTime() > timeoutMs;
      if (late && op.direction === 'DEPOSIT') {
        const current = await prisma().mobileMoneyOperation.findUniqueOrThrow({
          where: { id: op.id },
        });
        if (current.status === 'PENDING') {
          await settle(
            op.id,
            { status: 'FAILED', reference: null, fee: null },
            `Délai dépassé : aucune confirmation après ${env().MOBILE_MONEY_TIMEOUT_MINUTES} minutes.`,
          );
        }
      }
    } catch (err) {
      logger.error({ operationId: op.id, err }, 'Vérification mobile money en erreur');
    }
  }
}

let timer: NodeJS.Timeout | null = null;

/** Lance la vérification périodique (serveur uniquement, pas pendant les tests). */
export function startSweeper(intervalMs = 60_000): void {
  if (timer) return;
  timer = setInterval(() => void sweep().catch(() => undefined), intervalMs);
  timer.unref();
}

export function stopSweeper(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

// ── Lecture ────────────────────────────────────────────────────

async function load(id: string): Promise<OperationRow> {
  return prisma().mobileMoneyOperation.findUniqueOrThrow({ where: { id }, include: withRelations });
}

export function toDto(op: OperationRow): MobileMoneyOperationDto {
  const accountAmount =
    op.direction === 'DEPOSIT' ? op.amount.minus(op.fee) : op.amount.plus(op.fee);
  return {
    id: op.id,
    direction: op.direction,
    status: op.status,
    method: op.method,
    currency: op.currency,
    amount: op.amount.toFixed(),
    fee: op.fee.toFixed(),
    accountAmount: accountAmount.toFixed(),
    operator: op.operator,
    phone: op.phone,
    checkoutUrl: op.status === 'PENDING' ? op.checkoutUrl : null,
    failureReason: op.failureReason,
    note: op.note,
    transactionId: op.transactionId,
    transactionRef: op.transaction ? reference(op.transaction) : null,
    createdAt: op.createdAt.toISOString(),
    completedAt: op.completedAt?.toISOString() ?? null,
  };
}

async function toAdminDtos(rows: OperationRow[]): Promise<AdminMobileMoneyOperationDto[]> {
  const adminIds = [...new Set(rows.map((r) => r.createdById).filter((v): v is string => !!v))];
  const admins = adminIds.length
    ? await prisma().admin.findMany({
        where: { id: { in: adminIds } },
        select: { id: true, firstName: true, lastName: true },
      })
    : [];
  const names = new Map(admins.map((a) => [a.id, `${a.firstName} ${a.lastName}`]));
  return rows.map((op) => ({
    ...toDto(op),
    account: {
      id: op.account.id,
      name: accountDisplayName(op.account),
      type: op.account.type,
      phone: op.account.phone,
    },
    providerId: op.providerId,
    providerRef: op.providerRef,
    providerFee: op.providerFee?.toFixed() ?? null,
    createdBy: op.createdById ? (names.get(op.createdById) ?? 'Administrateur') : null,
  }));
}

/** Opération du titulaire (revérifiée si elle est en attente). */
export async function spaceOperation(
  accountId: string,
  id: string,
): Promise<MobileMoneyOperationDto> {
  const op = await prisma().mobileMoneyOperation.findUnique({ where: { id } });
  if (!op || op.accountId !== accountId) throw AppError.notFound();
  if (op.status === 'PENDING') await refresh(id, 5_000);
  return toDto(await load(id));
}

export async function adminOperation(id: string): Promise<AdminMobileMoneyOperationDto> {
  const op = await prisma().mobileMoneyOperation.findUnique({ where: { id } });
  if (!op) throw AppError.notFound();
  if (op.status === 'PENDING') await refresh(id, 5_000);
  return (await toAdminDtos([await load(id)]))[0]!;
}

export async function listOperations(
  q: ListMobileMoneyQuery,
): Promise<MobileMoneyOperationListResponse> {
  const where: Prisma.MobileMoneyOperationWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.direction ? { direction: q.direction } : {}),
    ...(q.accountId ? { accountId: q.accountId } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma().mobileMoneyOperation.count({ where }),
    prisma().mobileMoneyOperation.findMany({
      where,
      include: withRelations,
      orderBy: { createdAt: 'desc' },
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  return { items: await toAdminDtos(rows), total, page: q.page, pageSize: q.pageSize };
}

// ── Points d'entrée ────────────────────────────────────────────

export async function spaceDeposit(
  accountId: string,
  input: {
    currency: string;
    amount: string;
    operator: string;
    phone: string;
    idempotencyKey: string;
  },
  ctx: RequestContext,
): Promise<MobileMoneyOperationDto> {
  return toDto(await requestDeposit({ ...input, accountId }, { ...ctx, adminId: null }));
}

export async function spaceHostedDeposit(
  accountId: string,
  input: { method: HostedMethod; currency: string; amount: string; idempotencyKey: string },
  returnOrigin: string,
  ctx: RequestContext,
): Promise<MobileMoneyOperationDto> {
  return toDto(
    await requestHostedDeposit({ ...input, accountId, returnOrigin }, { ...ctx, adminId: null }),
  );
}

export async function spaceWithdrawal(
  accountId: string,
  input: {
    currency: string;
    amount: string;
    operator: string;
    phone: string;
    note?: string | undefined;
    idempotencyKey: string;
  },
  ctx: RequestContext,
): Promise<MobileMoneyOperationDto> {
  return toDto(await requestWithdrawal({ ...input, accountId }, { ...ctx, adminId: null }));
}

export async function adminDeposit(
  input: AdminMobileMoneyInput,
  ctx: RequestContext,
): Promise<AdminMobileMoneyOperationDto> {
  const op = await requestDeposit({ ...input, note: input.reason }, ctx);
  return (await toAdminDtos([op]))[0]!;
}

export async function adminWithdrawal(
  input: AdminMobileMoneyInput,
  ctx: RequestContext,
): Promise<AdminMobileMoneyOperationDto> {
  const op = await requestWithdrawal({ ...input, note: input.reason }, ctx);
  return (await toAdminDtos([op]))[0]!;
}
