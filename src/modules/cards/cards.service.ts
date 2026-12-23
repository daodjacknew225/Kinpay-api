/**
 * Cartes virtuelles Visa en dollars par l'émetteur ZiiroPay (D51).
 *
 * - Activer : le client (KYC KinPay niveau 2) complète les informations demandées par l'émetteur ;
 *   seuls les frais « Activation » sont prélevés tout de suite sur son portefeuille (dollars, ou
 *   francs au cours KinPay). L'émetteur vérifie ensuite son identité (suivie chaque minute), puis
 *   la carte est créée vide. Refus → remboursement automatique. Le client la charge ensuite.
 * - Recharger : réservé tout de suite (montant + frais « Recharge »), puis chargé sur la carte.
 * - Retirer : le solde de la carte revient sur le portefeuille choisi, crédité à la confirmation.
 * - Écritures : compte − (contre-valeur + frais), « Fonds cartes » + contre-valeur, frais + frais ;
 *   retrait : « Fonds cartes » − contre-valeur, compte + contre-valeur (canal « Carte virtuelle »).
 * - L'émetteur n'a pas de clé d'idempotence : une demande transmise n'est jamais renvoyée
 *   automatiquement. Sans réponse (panne, délai), l'opération reste en attente et se régularise
 *   depuis la console, après contrôle chez l'émetteur.
 * - Jamais de numéro complet ni de CVV en base ni dans les journaux.
 */
import { readFile } from 'node:fs/promises';
import { Prisma } from '@prisma/client';
import type {
  Account,
  CardHolder,
  VirtualCard,
  VirtualCardOperation,
  VirtualCardOperationKind,
} from '@prisma/client';
import {
  CARD_HOLDER_ID_TYPES,
  DEFAULT_VIRTUAL_CARD_SETTINGS,
  VIRTUAL_CARD_CURRENCY,
  VIRTUAL_CARD_ISSUER_COSTS,
  VIRTUAL_CARD_MIN_KYC_LEVEL,
  VIRTUAL_CARD_OPERATION_LABELS,
  VIRTUAL_CARD_STATUSES,
  VIRTUAL_CARD_WALLET_CURRENCIES,
  accountDisplayName,
  formatMoney,
} from '../../domain';
import type {
  AdminCardActionInput,
  AdminVirtualCardDto,
  AdminVirtualCardOperationDto,
  CardHolderDto,
  CardHolderInput,
  CardQuoteDto,
  CardQuoteQuery,
  CardRevealDto,
  CardSettingsDto,
  CardSettingsInput,
  CardTransactionDto,
  IdType,
  ListCardsQuery,
  ResolveCardOperationInput,
  SpaceCardMoveInput,
  SpaceCardRequestInput,
  SpaceCardsDto,
  VirtualCardDto,
  VirtualCardListResponse,
  VirtualCardOperationDto,
  VirtualCardStatus,
} from '../../domain';
import { AppError } from '../../lib/app-error';
import { decrypt } from '../../lib/crypto';
import { logger } from '../../lib/logger';
import { prisma } from '../../lib/prisma';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { storagePath } from '../../lib/storage';
import * as ziiro from '../../lib/ziiropay';
import type { ZiiroCard, ZiiroConfig } from '../../lib/ziiropay';
import { recordAudit } from '../audit/audit.service';
import { cdfRate } from '../mobile-money/mobile-money.service';
import {
  ensureWallet,
  operationCurrency,
  operationFee,
  postTransaction,
  retryOnDeadlock,
  toAmount,
} from '../transactions/ledger';
import { kycLimits, reference } from '../transactions/transactions.service';

/** Contexte des mises à jour automatiques (notification, vérification périodique). */
const SYSTEM: RequestContext = { adminId: null, ip: null, userAgent: 'KinPay (cartes virtuelles)' };

const ZERO = new Prisma.Decimal(0);
const ONE = new Prisma.Decimal(1);

/** Cartes qui comptent pour « une carte à la fois ». */
const LIVE_STATUSES = ['PENDING', 'ACTIVE', 'FROZEN'] as const;

const FEE_OPERATION = { ISSUE: 'VIRTUAL_CARD_ISSUE', FUND: 'VIRTUAL_CARD_FUNDING' } as const;

const withOps = {
  operations: {
    orderBy: { createdAt: 'desc' },
    include: { transaction: { select: { number: true, createdAt: true } } },
  },
} as const;
type CardRow = Prisma.VirtualCardGetPayload<{ include: typeof withOps }>;
type OpRow = CardRow['operations'][number];

// ── Configuration et réglages ──────────────────────────────────

const KEYS = {
  enabled: 'cards.enabled',
  multipleCards: 'cards.multiple',
  minFundAmount: 'cards.min_fund',
} as const;

interface Settings {
  enabled: boolean;
  multipleCards: boolean;
  minFundAmount: string;
}

async function settings(): Promise<Settings> {
  const rows = await prisma().siteSetting.findMany({
    where: { key: { in: Object.values(KEYS) } },
  });
  const get = (k: string) => rows.find((r) => r.key === k)?.value ?? null;
  const flag = (k: string, d: boolean) => (get(k) == null ? d : get(k) === 'true');
  return {
    enabled: flag(KEYS.enabled, DEFAULT_VIRTUAL_CARD_SETTINGS.enabled),
    multipleCards: flag(KEYS.multipleCards, DEFAULT_VIRTUAL_CARD_SETTINGS.multipleCards),
    minFundAmount: get(KEYS.minFundAmount) ?? DEFAULT_VIRTUAL_CARD_SETTINGS.minFundAmount,
  };
}

/** Émetteur configuré, service ouvert dans la console. */
async function openConfig(): Promise<{ cfg: ZiiroConfig; s: Settings }> {
  const cfg = ziiro.ziiroConfig();
  const s = await settings();
  if (!cfg || !s.enabled) throw new AppError(503, 'VIRTUAL_CARD_UNAVAILABLE');
  return { cfg, s };
}

function config(): ZiiroConfig {
  const cfg = ziiro.ziiroConfig();
  if (!cfg) throw new AppError(503, 'VIRTUAL_CARD_UNAVAILABLE');
  return cfg;
}

export async function cardSettings(): Promise<CardSettingsDto> {
  const cfg = ziiro.ziiroConfig();
  const s = await settings();
  const db = prisma();
  const [live, pending] = await Promise.all([
    db.virtualCard.aggregate({
      _sum: { balance: true },
      _count: true,
      where: { status: { in: ['ACTIVE', 'FROZEN'] } },
    }),
    db.virtualCardOperation.count({ where: { status: 'PENDING', submittedAt: { not: null } } }),
  ]);
  let mainBalance: string | null = null;
  if (cfg) {
    try {
      mainBalance = await ziiro.mainBalance(cfg);
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'ZiiroPay : solde principal indisponible');
    }
  }
  return {
    ...s,
    configured: !!cfg,
    sandbox: cfg?.sandbox ?? false,
    issuerCosts: {
      issue: { ...VIRTUAL_CARD_ISSUER_COSTS.issue },
      funding: { ...VIRTUAL_CARD_ISSUER_COSTS.funding },
    },
    mainBalance,
    cardsBalance: (live._sum.balance ?? ZERO).toFixed(2),
    activeCards: live._count,
    pendingOperations: pending,
  };
}

export async function updateCardSettings(
  input: CardSettingsInput,
  ctx: RequestContext,
): Promise<CardSettingsDto> {
  const before = await settings();
  const after: Settings = {
    enabled: input.enabled,
    multipleCards: input.multipleCards,
    minFundAmount: new Prisma.Decimal(input.minFundAmount).toFixed(),
  };
  await prisma().$transaction(async (tx) => {
    for (const [field, key] of Object.entries(KEYS) as [keyof Settings, string][]) {
      const value = String(after[field]);
      await tx.siteSetting.upsert({
        where: { key },
        create: { key, value, updatedById: ctx.adminId },
        update: { value, updatedById: ctx.adminId },
      });
    }
    await recordAudit(tx, ctx, {
      action: 'VIRTUAL_CARD_SETTINGS_UPDATED',
      targetType: 'SETTINGS',
      targetId: KEYS.enabled,
      targetLabel: 'Cartes virtuelles',
      detail: [
        after.enabled ? 'Service ouvert' : 'Service fermé',
        after.multipleCards ? 'Plusieurs cartes par client' : 'Une carte à la fois',
        `Recharge minimum : ${after.minFundAmount} $`,
      ].join(' · '),
      before: { ...before },
      after: { ...after },
    });
  });
  return cardSettings();
}

// ── Contrôles ──────────────────────────────────────────────────

function eligible(account: Account | null): Account {
  if (!account) throw AppError.notFound();
  if (account.type !== 'CLIENT') throw AppError.forbidden();
  if (account.status !== 'ACTIVE') throw AppError.conflict('ACCOUNT_BLOCKED_OPERATION');
  if (account.kycLevel < VIRTUAL_CARD_MIN_KYC_LEVEL) {
    throw AppError.conflict('VIRTUAL_CARD_KYC_REQUIRED');
  }
  return account;
}

/** Montant en dollars de la carte, minimum et plafond de test. */
async function cardAmountOf(
  tx: Tx,
  value: string,
  kind: VirtualCardOperationKind,
  s: Settings,
  cfg: ZiiroConfig,
): Promise<Prisma.Decimal> {
  const usd = await operationCurrency(tx, VIRTUAL_CARD_CURRENCY);
  const amount = toAmount(value, usd.decimals);
  const min = kind === 'FUND' ? s.minFundAmount : null;
  if (min && amount.lessThan(min)) throw AppError.badRequest('VIRTUAL_CARD_AMOUNT_TOO_LOW');
  if (kind !== 'UNLOAD' && cfg.maxAmountUsd != null && amount.greaterThan(cfg.maxAmountUsd)) {
    throw AppError.conflict('MOBILE_MONEY_TEST_RESTRICTED');
  }
  return amount;
}

interface Conversion {
  wallet: { code: string; symbol: string; decimals: number };
  rate: Prisma.Decimal;
  /** Contre-valeur du montant de la carte dans la devise du portefeuille. */
  amount: Prisma.Decimal;
  fee: Prisma.Decimal;
}

/**
 * Contre-valeur au cours KinPay : chargement = KinPay vend des dollars (cours de vente, arrondi
 * au-dessus) ; retrait = KinPay achète des dollars (cours d'achat, arrondi au-dessous).
 */
async function convert(
  tx: Tx,
  kind: VirtualCardOperationKind,
  walletCurrency: string,
  cardAmount: Prisma.Decimal,
): Promise<Conversion> {
  if (!(VIRTUAL_CARD_WALLET_CURRENCIES as readonly string[]).includes(walletCurrency)) {
    throw AppError.badRequest('WALLET_CURRENCY_INVALID');
  }
  const wallet = await operationCurrency(tx, walletCurrency);
  let rate = ONE;
  let amount = cardAmount;
  if (wallet.code !== VIRTUAL_CARD_CURRENCY) {
    const [usd, w] = await Promise.all([
      cdfRate(tx, VIRTUAL_CARD_CURRENCY),
      cdfRate(tx, wallet.code),
    ]);
    if (!usd || !w) throw AppError.conflict('MOBILE_MONEY_RATE_MISSING');
    const load = kind !== 'UNLOAD';
    rate = (load ? usd.sell.dividedBy(w.buy) : usd.buy.dividedBy(w.sell)).toDecimalPlaces(12);
    amount = cardAmount
      .times(rate)
      .toDecimalPlaces(wallet.decimals, load ? Prisma.Decimal.ROUND_UP : Prisma.Decimal.ROUND_DOWN);
    // Activation : rien n'est chargé sur la carte, seuls les frais sont prélevés
    if (!amount.greaterThan(0) && !cardAmount.isZero()) {
      throw AppError.badRequest('MOBILE_MONEY_AMOUNT_TOO_SMALL');
    }
  }
  const fee =
    kind === 'UNLOAD' ? ZERO : await operationFee(tx, FEE_OPERATION[kind], wallet, amount);
  return { wallet, rate, amount, fee };
}

export async function cardQuote(accountId: string, q: CardQuoteQuery): Promise<CardQuoteDto> {
  const { cfg, s } = await openConfig();
  const db = prisma();
  eligible(await db.account.findUnique({ where: { id: accountId } }));
  let cardAmount = ZERO;
  if (q.kind !== 'ISSUE') {
    if (q.amount == null) throw AppError.badRequest('VALIDATION_ERROR');
    cardAmount = await cardAmountOf(db, q.amount, q.kind, s, cfg);
  }
  const c = await convert(db, q.kind, q.currency, cardAmount);
  return {
    kind: q.kind,
    cardAmount: cardAmount.toFixed(),
    currency: c.wallet.code,
    amount: c.amount.toFixed(),
    fee: c.fee.toFixed(),
    accountAmount: (q.kind === 'UNLOAD' ? c.amount : c.amount.plus(c.fee)).toFixed(),
    rate: c.rate.toFixed(),
  };
}

function money(v: Prisma.Decimal, c: { code: string; symbol: string; decimals: number }) {
  return formatMoney(v.toFixed(), c.code, c.symbol, c.decimals);
}

function usd(v: Prisma.Decimal | string): string {
  return formatMoney(new Prisma.Decimal(v).toFixed(), 'USD', '$', 2);
}

function cardLabel(card: Pick<VirtualCard, 'last4'>): string {
  return card.last4 ? `carte •••• ${card.last4}` : 'carte virtuelle';
}

/** Nom sur la carte : prénom et nom sans accents (les réseaux de cartes n'en acceptent pas). */
function embossName(account: Account): string {
  const name = [account.firstName, account.lastName].filter(Boolean).join(' ') || 'KinPay Client';
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z '-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 26);
}

/** Même clé déjà utilisée : la même demande est renvoyée, une demande différente est refusée. */
async function existingOperation(
  key: string,
  expected: { accountId: string; kind: VirtualCardOperationKind; cardAmount: Prisma.Decimal },
): Promise<VirtualCardOperation | null> {
  const op = await prisma().virtualCardOperation.findUnique({ where: { idempotencyKey: key } });
  if (!op) return null;
  if (
    op.accountId !== expected.accountId ||
    op.kind !== expected.kind ||
    !op.cardAmount.equals(expected.cardAmount)
  ) {
    throw AppError.conflict('IDEMPOTENCY_CONFLICT');
  }
  return op;
}

/**
 * Réserve un chargement : compte − (contre-valeur + frais), « Fonds cartes » +, frais +.
 * Activation (rien à charger) : compte − frais, frais + frais, enregistrée comme un retrait du
 * montant des frais (une transaction a toujours un montant positif) ; sans frais, aucune écriture.
 */
async function reserveLoad(
  tx: Tx,
  account: Account,
  op: VirtualCardOperation,
  c: Conversion,
  reason: string,
  ctx: RequestContext,
) {
  if (c.amount.isZero() && c.fee.isZero()) return null;
  const feeOnly = c.amount.isZero();
  const amount = feeOnly ? c.fee : c.amount;
  const fee = feeOnly ? ZERO : c.fee;
  const wallet = await ensureWallet(tx, { accountId: account.id }, c.wallet.code);
  const check = await kycLimits(tx, account, {
    currency: c.wallet.code,
    amount,
    walletId: wallet,
    initiated: true,
    credited: false,
  });
  const legs = [{ walletId: wallet, amount: c.amount.plus(c.fee).negated() }];
  if (!c.amount.isZero()) {
    legs.push({
      walletId: await ensureWallet(tx, { internalKind: 'CARD_ISSUER' }, c.wallet.code),
      amount: c.amount,
    });
  }
  if (!c.fee.isZero()) {
    legs.push({
      walletId: await ensureWallet(tx, { internalKind: 'FEES' }, c.wallet.code),
      amount: c.fee,
    });
  }
  const t = await postTransaction(tx, {
    type: 'WITHDRAWAL',
    currency: c.wallet.code,
    amount,
    fee,
    accountId: account.id,
    channel: 'VIRTUAL_CARD',
    reason,
    idempotencyKey: op.id,
    createdById: ctx.adminId,
    legs,
    check,
  });
  await tx.virtualCardOperation.update({ where: { id: op.id }, data: { transactionId: t.id } });
  return t;
}

// ── Titulaire : vérification d'identité de l'émetteur ──────────

/** Dossier KYC validé (niveau 2) avec le recto de la pièce, repris pour l'émetteur. */
async function approvedKyc(tx: Tx, accountId: string) {
  return tx.kycSubmission.findFirst({
    where: {
      accountId,
      status: 'APPROVED',
      requestedLevel: { gte: VIRTUAL_CARD_MIN_KYC_LEVEL },
      documents: { some: { kind: 'ID_FRONT' } },
    },
    orderBy: { reviewedAt: 'desc' },
    include: { documents: { where: { kind: 'ID_FRONT' }, take: 1 } },
  });
}

function holderData(h: CardHolderInput) {
  return {
    email: h.email,
    placeOfBirth: h.placeOfBirth,
    occupation: h.occupation,
    employmentStatus: h.employmentStatus,
    accountPurpose: h.accountPurpose,
    annualSalary: h.annualSalary,
    expectedMonthlyVolume: h.expectedMonthlyVolume,
    line1: h.line1,
    city: h.city,
    state: h.state,
    postalCode: h.postalCode,
  };
}

/** Informations nouvelles ou corrigées : vérification d'identité à refaire (sauf si validée). */
async function saveHolder(tx: Tx, accountId: string, h: CardHolderInput): Promise<CardHolder> {
  const current = await tx.cardHolder.findUnique({ where: { accountId } });
  if (current?.status === 'APPROVED') return current;
  const data = { ...holderData(h), status: 'PENDING' as const, rejectionReason: null };
  return tx.cardHolder.upsert({
    where: { accountId },
    create: { accountId, ...data },
    update: { ...data, submittedAt: null, checkedAt: null, completionLink: null },
  });
}

function occupationCode(v: string): string {
  return (
    v
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'other'
  );
}

async function kycInput(holder: CardHolder): Promise<ziiro.CardKycInput> {
  const db = prisma();
  const account = await db.account.findUniqueOrThrow({ where: { id: holder.accountId } });
  const kyc = await approvedKyc(db, holder.accountId);
  const doc = kyc?.documents[0];
  if (!kyc || !doc) throw AppError.conflict('VIRTUAL_CARD_ID_DOCUMENT_MISSING');
  if (!account.birthDate) throw AppError.conflict('VIRTUAL_CARD_BIRTH_DATE_MISSING');
  const image = await readFile(storagePath(doc.storageKey));
  return {
    firstName: account.firstName ?? '',
    lastName: account.lastName ?? '',
    email: holder.email,
    phoneNumber: account.phone.replace(/^\+/, ''),
    dialCode: '+243',
    dateOfBirth: account.birthDate.toISOString().slice(0, 10),
    placeOfBirth: holder.placeOfBirth,
    idType: CARD_HOLDER_ID_TYPES[kyc.idType as IdType],
    idNumber: decrypt(kyc.idNumberEncrypted),
    idFrontImage: image.toString('base64'),
    line1: holder.line1,
    city: holder.city,
    state: holder.state,
    postalCode: holder.postalCode,
    country: 'COD',
    occupation: occupationCode(holder.occupation),
    employmentStatus: holder.employmentStatus,
    accountPurpose: holder.accountPurpose,
    annualSalary: trancheAmount(holder.annualSalary),
    expectedMonthlyVolume: trancheAmount(holder.expectedMonthlyVolume),
  };
}

/**
 * L'émetteur attend un nombre (dollars) pour le revenu annuel et le volume mensuel : borne haute
 * de la tranche (« 0-5000 » → 5000), ou borne basse de la dernière (« 50000+ » → 50000).
 */
function trancheAmount(range: string): string {
  return range.split('-').pop()!.replace('+', '');
}

async function saveKyc(holder: CardHolder, k: ziiro.ZiiroKyc, submitted: boolean) {
  return prisma().cardHolder.update({
    where: { id: holder.id },
    data: {
      status: k.status,
      customerId: k.customerId ?? holder.customerId,
      completionLink: k.completionLink ?? holder.completionLink,
      rejectionReason:
        k.status === 'REJECTED' ? (k.reason ?? 'Refus de l’émetteur.').slice(0, 255) : null,
      checkedAt: new Date(),
      ...(submitted ? { submittedAt: new Date() } : {}),
    },
  });
}

/** Motif de refus montré au titulaire : le pays refusé en clair, sinon le texte de l'émetteur. */
function rejectionReason(message: string): string {
  return ziiro.isCountryRefusal(message)
    ? 'pays de résidence non pris en charge par l’émetteur'
    : message;
}

/** Émetteur injoignable ou état illisible : nouvel essai espacé, pour ne pas insister. */
const RETRY_AFTER_MS = 5 * 60_000;

/**
 * Avance la vérification d'identité : dépôt du dossier s'il n'est pas transmis, sinon lecture de
 * son état. Émetteur injoignable ou état illisible → null (nouvel essai plus tard, espacé).
 */
async function progressHolder(cfg: ZiiroConfig, holder: CardHolder): Promise<CardHolder | null> {
  if (holder.status === 'REJECTED') return holder;
  if (holder.status === 'APPROVED' && holder.customerId) return holder;
  try {
    if (!holder.submittedAt && holder.status === 'PENDING') {
      try {
        holder = await saveKyc(holder, await ziiro.submitKyc(cfg, await kycInput(holder)), true);
        // La réponse au dépôt ne donne pas toujours l'identifiant client : lu dans la foulée
        if (holder.status === 'REJECTED' || holder.customerId) return holder;
      } catch (err) {
        if (!(err instanceof ziiro.ZiiroRejected)) throw err;
        // Dossier déjà déposé pour cette adresse, ou refusé : son état chez l'émetteur fait foi
        logger.warn(
          { accountId: holder.accountId, detail: err.message },
          'KYC carte refusé au dépôt',
        );
        try {
          return await saveKyc(holder, await ziiro.kycStatusOf(cfg, holder.email), true);
        } catch {
          return saveKyc(
            holder,
            { status: 'REJECTED', customerId: null, reason: rejectionReason(err.message) },
            true,
          );
        }
      }
    }
    return await saveKyc(holder, await ziiro.kycStatusOf(cfg, holder.email), false);
  } catch (err) {
    if (err instanceof ziiro.ZiiroUnavailable || err instanceof ziiro.ZiiroRejected) {
      logger.warn(
        { accountId: holder.accountId, err: err.message },
        'KYC carte : vérification impossible',
      );
      return null;
    }
    throw err;
  }
}

// ── Demandes ───────────────────────────────────────────────────

/**
 * Activer une carte : informations du titulaire, frais d'activation prélevés tout de suite. La
 * carte est créée vide chez l'émetteur ; le client la charge ensuite (recharge).
 */
export async function requestCard(
  accountId: string,
  input: Omit<SpaceCardRequestInput, 'pin'>,
  ctx: RequestContext,
): Promise<VirtualCardDto> {
  const { s } = await openConfig();
  const db = prisma();
  const cardAmount = ZERO;
  const already = await existingOperation(input.idempotencyKey, {
    accountId,
    kind: 'ISSUE',
    cardAmount,
  });
  if (already) return cardDto(await loadCard(already.cardId));

  const op = await retryOnDeadlock(() =>
    db.$transaction(async (tx) => {
      // Verrou du compte : deux demandes simultanées ne créent pas deux cartes
      await tx.$queryRaw`SELECT id FROM comptes WHERE id = ${accountId} FOR UPDATE`;
      const account = eligible(await tx.account.findUnique({ where: { id: accountId } }));
      if (!(await approvedKyc(tx, accountId))) {
        throw AppError.conflict('VIRTUAL_CARD_ID_DOCUMENT_MISSING');
      }
      // Compte inscrit en ligne : date de naissance demandée à l'activation, puis gardée
      const declaredBirthDate = !account.birthDate && input.birthDate ? input.birthDate : null;
      if (!account.birthDate && !declaredBirthDate) {
        throw AppError.conflict('VIRTUAL_CARD_BIRTH_DATE_MISSING');
      }
      if (declaredBirthDate) {
        await tx.account.update({
          where: { id: accountId },
          data: { birthDate: new Date(`${declaredBirthDate}T00:00:00Z`) },
        });
      }
      if (!s.multipleCards) {
        const live = await tx.virtualCard.count({
          where: { accountId, status: { in: [...LIVE_STATUSES] } },
        });
        if (live > 0) throw AppError.conflict('VIRTUAL_CARD_LIMIT');
      }
      await saveHolder(tx, accountId, input.holder);
      const c = await convert(tx, 'ISSUE', input.currency, cardAmount);
      const card = await tx.virtualCard.create({
        data: { accountId, holderName: embossName(account) },
      });
      const created = await tx.virtualCardOperation.create({
        data: {
          cardId: card.id,
          accountId,
          kind: 'ISSUE',
          cardAmount,
          currency: c.wallet.code,
          amount: c.amount,
          fee: c.fee,
          rate: c.rate,
          idempotencyKey: input.idempotencyKey,
          createdById: ctx.adminId,
        },
      });
      const t = await reserveLoad(tx, account, created, c, 'Activation de la carte virtuelle', ctx);
      await recordAudit(tx, ctx, {
        action: 'VIRTUAL_CARD_REQUESTED',
        targetType: 'ACCOUNT',
        targetId: account.id,
        targetLabel: accountDisplayName(account),
        detail: [
          ...(t ? [reference(t)] : []),
          c.fee.isZero()
            ? 'Sans frais d’activation'
            : `Frais d’activation : ${money(c.fee, c.wallet)}`,
          ...(declaredBirthDate ? [`Date de naissance déclarée : ${declaredBirthDate}`] : []),
        ].join(' · '),
        after: { cardId: card.id, operationId: created.id, transactionId: t?.id ?? null },
      });
      return created;
    }),
  );
  await advanceIssue(op.id);
  return cardDto(await loadCard(op.cardId));
}

/** Recharger une carte active depuis le portefeuille (dollars, ou francs au cours KinPay). */
export async function requestFunding(
  accountId: string,
  cardId: string,
  input: Omit<SpaceCardMoveInput, 'pin'>,
  ctx: RequestContext,
): Promise<VirtualCardOperationDto> {
  const { cfg, s } = await openConfig();
  const db = prisma();
  const card = await ownCard(accountId, cardId);
  if (card.status !== 'ACTIVE' || !card.providerId)
    throw AppError.conflict('VIRTUAL_CARD_NOT_ACTIVE');
  const cardAmount = await cardAmountOf(db, input.amount, 'FUND', s, cfg);
  const already = await existingOperation(input.idempotencyKey, {
    accountId,
    kind: 'FUND',
    cardAmount,
  });
  if (already) return opDto(await loadOp(already.id));

  const op = await retryOnDeadlock(() =>
    db.$transaction(async (tx) => {
      const account = eligible(await tx.account.findUnique({ where: { id: accountId } }));
      const c = await convert(tx, 'FUND', input.currency, cardAmount);
      const created = await tx.virtualCardOperation.create({
        data: {
          cardId: card.id,
          accountId,
          kind: 'FUND',
          cardAmount,
          currency: c.wallet.code,
          amount: c.amount,
          fee: c.fee,
          rate: c.rate,
          idempotencyKey: input.idempotencyKey,
          createdById: ctx.adminId,
        },
      });
      // Recharge : montant toujours positif, donc une écriture
      const t = (await reserveLoad(
        tx,
        account,
        created,
        c,
        `Recharge de la ${cardLabel(card)}`,
        ctx,
      ))!;
      await recordAudit(tx, ctx, {
        action: 'VIRTUAL_CARD_FUNDING_REQUESTED',
        targetType: 'ACCOUNT',
        targetId: account.id,
        targetLabel: accountDisplayName(account),
        detail: [
          reference(t),
          `${usd(cardAmount)} sur la ${cardLabel(card)}`,
          ...(c.wallet.code !== VIRTUAL_CARD_CURRENCY
            ? [`Débité : ${money(c.amount, c.wallet)}`]
            : []),
          ...(c.fee.isZero() ? [] : [`Frais : ${money(c.fee, c.wallet)}`]),
        ].join(' · '),
        after: { cardId: card.id, operationId: created.id, transactionId: t.id },
      });
      return created;
    }),
  );
  await submitMove(op.id);
  return opDto(await loadOp(op.id));
}

/** Retirer de l'argent de la carte vers le portefeuille choisi, crédité à la confirmation. */
export async function requestUnload(
  accountId: string,
  cardId: string,
  input: Omit<SpaceCardMoveInput, 'pin'>,
  ctx: RequestContext,
): Promise<VirtualCardOperationDto> {
  const { cfg, s } = await openConfig();
  const db = prisma();
  let card = await ownCard(accountId, cardId);
  if (card.status !== 'ACTIVE' || !card.providerId)
    throw AppError.conflict('VIRTUAL_CARD_NOT_ACTIVE');
  const cardAmount = await cardAmountOf(db, input.amount, 'UNLOAD', s, cfg);
  const already = await existingOperation(input.idempotencyKey, {
    accountId,
    kind: 'UNLOAD',
    cardAmount,
  });
  if (already) return opDto(await loadOp(already.id));
  card = await refreshCard(card);
  if (cardAmount.greaterThan(card.balance)) throw AppError.conflict('VIRTUAL_CARD_BALANCE_TOO_LOW');

  const op = await retryOnDeadlock(() =>
    db.$transaction(async (tx) => {
      const account = eligible(await tx.account.findUnique({ where: { id: accountId } }));
      const c = await convert(tx, 'UNLOAD', input.currency, cardAmount);
      const wallet = await ensureWallet(tx, { accountId }, c.wallet.code);
      // Plafonds contrôlés avant l'envoi : une fois l'argent sorti de la carte, le crédit est dû
      const check = await kycLimits(tx, account, {
        currency: c.wallet.code,
        amount: c.amount,
        walletId: wallet,
        initiated: true,
        credited: true,
      });
      const current = await tx.wallet.findUniqueOrThrow({ where: { id: wallet } });
      check?.(new Map([[wallet, current.balance.plus(c.amount)]]));
      const created = await tx.virtualCardOperation.create({
        data: {
          cardId: card.id,
          accountId,
          kind: 'UNLOAD',
          cardAmount,
          currency: c.wallet.code,
          amount: c.amount,
          rate: c.rate,
          idempotencyKey: input.idempotencyKey,
          createdById: ctx.adminId,
        },
      });
      await recordAudit(tx, ctx, {
        action: 'VIRTUAL_CARD_UNLOAD_REQUESTED',
        targetType: 'ACCOUNT',
        targetId: account.id,
        targetLabel: accountDisplayName(account),
        detail: [
          `${usd(cardAmount)} de la ${cardLabel(card)}`,
          `Vers le portefeuille ${c.wallet.code} : ${money(c.amount, c.wallet)}`,
        ].join(' · '),
        after: { cardId: card.id, operationId: created.id },
      });
      return created;
    }),
  );
  await submitMove(op.id);
  return opDto(await loadOp(op.id));
}

// ── Envoi à l'émetteur et issue ────────────────────────────────

/**
 * Création de la carte, une fois l'identité du titulaire vérifiée. Marquée transmise AVANT
 * l'appel : sans réponse, elle n'est pas renvoyée (pas de doublon de carte).
 */
export async function advanceIssue(opId: string): Promise<void> {
  const cfg = ziiro.ziiroConfig();
  if (!cfg) return;
  const db = prisma();
  const op = await db.virtualCardOperation.findUniqueOrThrow({
    where: { id: opId },
    include: { card: true },
  });
  if (op.kind !== 'ISSUE' || op.status !== 'PENDING' || op.submittedAt) return;
  await db.virtualCardOperation.update({
    where: { id: op.id },
    data: { lastCheckedAt: new Date() },
  });
  let holder = await db.cardHolder.findUnique({ where: { accountId: op.accountId } });
  if (!holder) return;
  const progressed = await progressHolder(cfg, holder);
  if (!progressed) {
    // Nouvel essai espacé : ni l'affichage de la page ni le passage périodique n'insistent
    await db.virtualCardOperation.update({
      where: { id: op.id },
      data: { lastCheckedAt: new Date(Date.now() + RETRY_AFTER_MS) },
    });
    return;
  }
  holder = progressed;
  if (holder.status === 'REJECTED') {
    await fail(
      op.id,
      `Identité refusée par l’émetteur : ${(holder.rejectionReason ?? 'motif non précisé').replace(/\.+$/, '')}.`,
    );
    return;
  }
  if (holder.status !== 'APPROVED' || !holder.customerId) return;

  const claimed = await db.virtualCardOperation.updateMany({
    where: { id: op.id, status: 'PENDING', submittedAt: null },
    data: { submittedAt: new Date() },
  });
  if (claimed.count === 0) return; // Déjà transmise par un autre passage
  try {
    const created = await ziiro.createCard(cfg, {
      name: op.card.holderName,
      customerId: holder.customerId,
      amount: op.cardAmount.toFixed(2),
    });
    if (!created.cardId) {
      // Réponse sans identifiant : la notification « carte créée » ou la console prendra le relais
      logger.warn(
        { operationId: op.id },
        'ZiiroPay : carte créée sans identifiant dans la réponse',
      );
      return;
    }
    await attachCard(op.id, created.cardId, created.reference);
  } catch (err) {
    if (err instanceof ziiro.ZiiroRejected) {
      logger.warn({ operationId: op.id, detail: err.message }, 'Création de carte refusée');
      await fail(op.id, `Création refusée par l’émetteur : ${err.message}`);
      return;
    }
    if (err instanceof ziiro.ZiiroUnavailable) {
      logger.warn({ operationId: op.id, err: err.message }, 'Création de carte : issue inconnue');
      return;
    }
    throw err;
  }
}

/** Carte créée chez l'émetteur : identifiant enregistré, état lu, opération réussie. */
async function attachCard(opId: string, providerId: string, providerRef: string | null) {
  const db = prisma();
  const op = await db.virtualCardOperation.findUniqueOrThrow({ where: { id: opId } });
  await db.virtualCard.update({
    where: { id: op.cardId },
    data: { providerId, status: 'ACTIVE', activatedAt: new Date(), balance: op.cardAmount },
  });
  await succeed(op.id, providerRef);
  const card = await db.virtualCard.findUniqueOrThrow({ where: { id: op.cardId } });
  await refreshCard(card).catch(() => undefined);
}

/** Recharge ou retrait : une seule transmission ; sans réponse, à régulariser. */
async function submitMove(opId: string): Promise<void> {
  const cfg = config();
  const db = prisma();
  const op = await db.virtualCardOperation.findUniqueOrThrow({
    where: { id: opId },
    include: { card: true },
  });
  if (op.status !== 'PENDING' || op.submittedAt || !op.card.providerId) return;
  const claimed = await db.virtualCardOperation.updateMany({
    where: { id: op.id, status: 'PENDING', submittedAt: null },
    data: { submittedAt: new Date(), lastCheckedAt: new Date() },
  });
  if (claimed.count === 0) return;
  try {
    const r = await ziiro.moveFunds(
      cfg,
      op.card.providerId,
      op.kind === 'FUND' ? 'fund' : 'withdraw',
      op.cardAmount.toFixed(2),
    );
    await succeed(op.id, r.reference);
    await refreshCard(op.card).catch(() => undefined);
  } catch (err) {
    if (err instanceof ziiro.ZiiroRejected) {
      logger.warn({ operationId: op.id, detail: err.message }, 'Opération de carte refusée');
      await fail(op.id, `Refusé par l’émetteur : ${err.message}`);
      return;
    }
    if (err instanceof ziiro.ZiiroUnavailable) {
      logger.warn({ operationId: op.id, err: err.message }, 'Opération de carte : issue inconnue');
      return;
    }
    throw err;
  }
}

/** Remboursement d'un chargement échoué : écritures inverses de la réservation. */
async function refund(tx: Tx, op: VirtualCardOperation, reason: string): Promise<void> {
  if (!op.transactionId) return;
  if (await tx.ledgerTransaction.findUnique({ where: { reversesId: op.transactionId } })) return;
  const original = await tx.ledgerTransaction.findUniqueOrThrow({
    where: { id: op.transactionId },
  });
  const entries = await tx.ledgerEntry.findMany({ where: { transactionId: op.transactionId } });
  await postTransaction(tx, {
    type: 'REVERSAL',
    currency: original.currency,
    amount: original.amount,
    fee: original.fee,
    accountId: original.accountId,
    channel: original.channel,
    reason,
    reversesId: original.id,
    idempotencyKey: `${op.id}-r`,
    createdById: null,
    legs: entries.map((e) => ({ walletId: e.walletId, amount: e.amount.negated() })),
  });
}

/** Retrait confirmé : « Fonds cartes » − contre-valeur, compte + contre-valeur. */
async function creditUnload(tx: Tx, op: VirtualCardOperation & { card: VirtualCard }) {
  const wallet = await ensureWallet(tx, { accountId: op.accountId }, op.currency);
  const issuer = await ensureWallet(tx, { internalKind: 'CARD_ISSUER' }, op.currency);
  return postTransaction(tx, {
    type: 'DEPOSIT',
    currency: op.currency,
    amount: op.amount,
    accountId: op.accountId,
    channel: 'VIRTUAL_CARD',
    reason: `Retrait de la ${cardLabel(op.card)}`,
    externalRef: op.providerRef,
    idempotencyKey: op.id,
    createdById: op.createdById,
    legs: [
      { walletId: issuer, amount: op.amount.negated() },
      { walletId: wallet, amount: op.amount },
    ],
  });
}

async function lockOp(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM operations_cartes WHERE id = ${id} FOR UPDATE`;
  return tx.virtualCardOperation.findUniqueOrThrow({
    where: { id },
    include: { card: true, account: true },
  });
}

async function succeed(id: string, providerRef: string | null, ctx = SYSTEM, note?: string) {
  await retryOnDeadlock(() =>
    prisma().$transaction(async (tx) => {
      const op = await lockOp(tx, id);
      if (op.status !== 'PENDING') return;
      const ref = providerRef?.slice(0, 100) ?? op.providerRef;
      let transactionId = op.transactionId;
      if (op.kind === 'UNLOAD') {
        transactionId = (await creditUnload(tx, { ...op, providerRef: ref })).id;
      }
      await tx.virtualCardOperation.update({
        where: { id },
        data: { status: 'SUCCESS', providerRef: ref, transactionId, completedAt: new Date() },
      });
      await audit(
        tx,
        op,
        ctx,
        note ? 'VIRTUAL_CARD_OPERATION_RESOLVED' : 'VIRTUAL_CARD_OPERATION_SUCCEEDED',
        note ?? null,
      );
    }),
  );
}

async function fail(id: string, reason: string, ctx = SYSTEM, resolved = false) {
  await retryOnDeadlock(() =>
    prisma().$transaction(async (tx) => {
      const op = await lockOp(tx, id);
      if (op.status !== 'PENDING') return;
      const text = reason.slice(0, 255);
      await refund(
        tx,
        op,
        op.kind === 'ISSUE'
          ? 'Carte virtuelle non créée : remboursement automatique.'
          : 'Recharge de carte échouée : remboursement automatique.',
      );
      await tx.virtualCardOperation.update({
        where: { id },
        data: { status: 'FAILED', failureReason: text, completedAt: new Date() },
      });
      if (op.kind === 'ISSUE' && !op.card.providerId) {
        await tx.virtualCard.update({
          where: { id: op.cardId },
          data: { status: 'FAILED', statusReason: text },
        });
      }
      await audit(
        tx,
        op,
        ctx,
        resolved ? 'VIRTUAL_CARD_OPERATION_RESOLVED' : 'VIRTUAL_CARD_OPERATION_FAILED',
        text,
      );
    }),
  );
}

async function audit(
  tx: Tx,
  op: VirtualCardOperation & { card: VirtualCard; account: Account },
  ctx: RequestContext,
  action:
    | 'VIRTUAL_CARD_OPERATION_SUCCEEDED'
    | 'VIRTUAL_CARD_OPERATION_FAILED'
    | 'VIRTUAL_CARD_OPERATION_RESOLVED',
  detail: string | null,
) {
  await recordAudit(tx, ctx, {
    action,
    targetType: 'ACCOUNT',
    targetId: op.accountId,
    targetLabel: accountDisplayName(op.account),
    detail: [
      VIRTUAL_CARD_OPERATION_LABELS[op.kind],
      usd(op.cardAmount),
      cardLabel(op.card),
      ...(detail ? [detail] : []),
    ].join(' · '),
    after: { operationId: op.id, cardId: op.cardId },
  });
}

// ── État des cartes ────────────────────────────────────────────

const STATUS_FROM_ISSUER = {
  ACTIVE: 'ACTIVE',
  FROZEN: 'FROZEN',
  TERMINATED: 'TERMINATED',
} as const;

/** Relit la carte chez l'émetteur (état, solde, fin du numéro) ; garde l'état connu sinon. */
async function refreshCard<T extends VirtualCard>(card: T): Promise<T> {
  const cfg = ziiro.ziiroConfig();
  if (!cfg || !card.providerId || card.status === 'TERMINATED') return card;
  let remote: ZiiroCard;
  try {
    remote = await ziiro.getCard(cfg, card.providerId);
  } catch (err) {
    if (err instanceof ziiro.ZiiroUnavailable || err instanceof ziiro.ZiiroRejected) {
      logger.warn(
        { cardId: card.id, err: err.message },
        'Carte : lecture chez l’émetteur impossible',
      );
      return card;
    }
    throw err;
  }
  const status = remote.status === 'PENDING' ? card.status : STATUS_FROM_ISSUER[remote.status];
  const terminatedNow = status === 'TERMINATED';
  const updated = await prisma().virtualCard.update({
    where: { id: card.id },
    data: {
      status,
      brand: remote.brand?.slice(0, 20) ?? card.brand,
      last4: remote.last4 ?? card.last4,
      expiry: remote.expiry?.slice(0, 7) ?? card.expiry,
      // À la résiliation, le dernier solde connu est gardé pour la régularisation
      ...(remote.balance != null && !terminatedNow
        ? { balance: new Prisma.Decimal(remote.balance), balanceCheckedAt: new Date() }
        : {}),
      ...(terminatedNow
        ? { terminatedAt: new Date(), statusReason: 'Résiliée par l’émetteur.' }
        : {}),
    },
  });
  if (terminatedNow) await onIssuerTermination(updated);
  return { ...card, ...updated };
}

/**
 * Carte résiliée par l'émetteur (ex. : trop de paiements refusés) : le dernier solde connu est à
 * reverser au client ; une opération de retrait en attente est ouverte pour la console, qui la
 * confirme après contrôle chez l'émetteur.
 */
async function onIssuerTermination(card: VirtualCard): Promise<void> {
  logger.warn({ cardId: card.id }, 'Carte résiliée par l’émetteur');
  if (!card.balance.greaterThan(0)) return;
  await prisma().virtualCardOperation.upsert({
    where: { idempotencyKey: `${card.id}-terminated` },
    create: {
      cardId: card.id,
      accountId: card.accountId,
      kind: 'UNLOAD',
      cardAmount: card.balance,
      currency: VIRTUAL_CARD_CURRENCY,
      amount: card.balance,
      idempotencyKey: `${card.id}-terminated`,
      submittedAt: new Date(),
      failureReason: null,
    },
    update: {},
  });
}

async function ownCard(accountId: string, cardId: string): Promise<VirtualCard> {
  const card = await prisma().virtualCard.findUnique({ where: { id: cardId } });
  if (!card || card.accountId !== accountId) throw AppError.notFound();
  return card;
}

async function loadCard(id: string): Promise<CardRow> {
  return prisma().virtualCard.findUniqueOrThrow({ where: { id }, include: withOps });
}

async function loadOp(id: string): Promise<OpRow> {
  return prisma().virtualCardOperation.findUniqueOrThrow({
    where: { id },
    include: withOps.operations.include,
  });
}

function opDto(op: OpRow): VirtualCardOperationDto {
  return {
    id: op.id,
    cardId: op.cardId,
    kind: op.kind,
    status: op.status,
    cardAmount: op.cardAmount.toFixed(),
    currency: op.currency,
    amount: op.amount.toFixed(),
    fee: op.fee.toFixed(),
    accountAmount: (op.kind === 'UNLOAD' ? op.amount : op.amount.plus(op.fee)).toFixed(),
    rate: op.rate.toFixed(),
    failureReason: op.failureReason,
    transactionRef: op.transaction ? reference(op.transaction) : null,
    createdAt: op.createdAt.toISOString(),
    completedAt: op.completedAt?.toISOString() ?? null,
  };
}

function cardDto(card: CardRow): VirtualCardDto {
  const pending = card.operations.find((o) => o.status === 'PENDING');
  return {
    id: card.id,
    status: card.status,
    holderName: card.holderName,
    brand: card.brand,
    last4: card.last4,
    expiry: card.expiry,
    balance: card.balance.toFixed(2),
    currency: VIRTUAL_CARD_CURRENCY,
    balanceCheckedAt: card.balanceCheckedAt?.toISOString() ?? null,
    statusReason: card.statusReason,
    createdAt: card.createdAt.toISOString(),
    activatedAt: card.activatedAt?.toISOString() ?? null,
    terminatedAt: card.terminatedAt?.toISOString() ?? null,
    pendingOperation: pending ? opDto(pending) : null,
  };
}

function holderDto(h: CardHolder): CardHolderDto {
  return {
    status: h.status,
    email: h.email,
    rejectionReason: h.rejectionReason,
    // Seulement tant que la vérification est en cours
    completionLink: h.status === 'PENDING' ? h.completionLink : null,
    placeOfBirth: h.placeOfBirth,
    occupation: h.occupation,
    employmentStatus: h.employmentStatus,
    accountPurpose: h.accountPurpose,
    annualSalary: h.annualSalary,
    expectedMonthlyVolume: h.expectedMonthlyVolume,
    line1: h.line1,
    city: h.city,
    state: h.state,
    postalCode: h.postalCode,
  };
}

/** Lecture chez l'émetteur au plus toutes les 30 s par carte (affichage du solde). */
const REFRESH_MS = 30_000;

// ── Espace client ──────────────────────────────────────────────

export async function spaceCards(accountId: string): Promise<SpaceCardsDto> {
  const cfg = ziiro.ziiroConfig();
  const s = await settings();
  const db = prisma();
  const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
  // Création en attente : vérification d'identité relue (au plus toutes les 5 s)
  const waiting = await db.virtualCardOperation.findMany({
    where: { accountId, kind: 'ISSUE', status: 'PENDING', submittedAt: null },
  });
  for (const op of waiting) {
    if (!op.lastCheckedAt || Date.now() - op.lastCheckedAt.getTime() > 5_000) {
      await advanceIssue(op.id).catch((err) =>
        logger.error({ err, operationId: op.id }, 'Carte : suivi en erreur'),
      );
    }
  }
  const cards = await db.virtualCard.findMany({
    where: { accountId },
    include: withOps,
    orderBy: { createdAt: 'desc' },
  });
  for (const [i, card] of cards.entries()) {
    const stale =
      !card.balanceCheckedAt || Date.now() - card.balanceCheckedAt.getTime() > REFRESH_MS;
    if ((card.status === 'ACTIVE' || card.status === 'FROZEN') && stale) {
      cards[i] = await refreshCard(card);
    }
  }
  const holder = await db.cardHolder.findUnique({ where: { accountId } });
  const enabled = !!cfg && s.enabled;
  const live = cards.filter((c) => (LIVE_STATUSES as readonly string[]).includes(c.status)).length;
  const kycOk = account.kycLevel >= VIRTUAL_CARD_MIN_KYC_LEVEL;
  const currencies = await db.currency.findMany({
    where: { code: { in: [...VIRTUAL_CARD_WALLET_CURRENCIES] }, kind: 'FIAT', isActive: true },
    select: { code: true },
  });
  return {
    enabled,
    sandbox: cfg?.sandbox ?? false,
    kycLevel: account.kycLevel,
    requiredKycLevel: VIRTUAL_CARD_MIN_KYC_LEVEL,
    canRequest: enabled && kycOk && account.status === 'ACTIVE' && (s.multipleCards || live === 0),
    multipleCards: s.multipleCards,
    minFundAmount: s.minFundAmount,
    currency: VIRTUAL_CARD_CURRENCY,
    walletCurrencies: VIRTUAL_CARD_WALLET_CURRENCIES.filter((c) =>
      currencies.some((x) => x.code === c),
    ),
    testMaxAmount: cfg?.maxAmountUsd != null ? String(cfg.maxAmountUsd) : null,
    holder: holder ? holderDto(holder) : null,
    prefill: { email: account.email, line1: account.address, city: account.city },
    birthDateRequired: !account.birthDate,
    // Cartes non créées : seulement les 7 derniers jours, et pas celles retirées de la liste
    cards: cards
      .filter(
        (c) =>
          c.status !== 'FAILED' ||
          (!c.hiddenAt && Date.now() - c.createdAt.getTime() < 7 * 86_400_000),
      )
      .map(cardDto),
  };
}

export async function spaceOperation(
  accountId: string,
  id: string,
): Promise<VirtualCardOperationDto> {
  const op = await prisma().virtualCardOperation.findUnique({ where: { id } });
  if (!op || op.accountId !== accountId) throw AppError.notFound();
  return opDto(await loadOp(id));
}

/** Numéro complet, CVV et expiration, lus chez l'émetteur (PIN vérifié par le contrôleur). */
export async function revealCard(
  accountId: string,
  cardId: string,
  ctx: RequestContext,
): Promise<CardRevealDto> {
  const cfg = config();
  const card = await ownCard(accountId, cardId);
  if (!card.providerId || !['ACTIVE', 'FROZEN'].includes(card.status)) {
    throw AppError.conflict('VIRTUAL_CARD_NOT_ACTIVE');
  }
  let details: Awaited<ReturnType<typeof ziiro.revealCard>>;
  try {
    details = await ziiro.revealCard(cfg, card.providerId);
  } catch (err) {
    throw partnerError(err);
  }
  const account = await prisma().account.findUniqueOrThrow({ where: { id: accountId } });
  await recordAudit(
    prisma(),
    { ...ctx, adminId: null },
    {
      action: 'VIRTUAL_CARD_REVEALED',
      targetType: 'ACCOUNT',
      targetId: accountId,
      targetLabel: accountDisplayName(account),
      detail: `Numéro affiché par le titulaire · ${cardLabel(card)}`,
      after: { cardId: card.id },
    },
  );
  return { ...details, holderName: card.holderName };
}

export async function cardTransactions(
  accountId: string | null,
  cardId: string,
): Promise<CardTransactionDto[]> {
  const cfg = config();
  const card = accountId
    ? await ownCard(accountId, cardId)
    : await prisma().virtualCard.findUnique({ where: { id: cardId } });
  if (!card) throw AppError.notFound();
  if (!card.providerId) return [];
  try {
    return await ziiro.cardTransactions(cfg, card.providerId);
  } catch (err) {
    throw partnerError(err);
  }
}

function partnerError(err: unknown): unknown {
  if (err instanceof ziiro.ZiiroUnavailable || err instanceof ziiro.ZiiroRejected) {
    logger.warn({ err: err.message }, 'ZiiroPay : lecture impossible');
    return new AppError(503, 'VIRTUAL_CARD_UNAVAILABLE');
  }
  return err;
}

// ── Gel, dégel, résiliation ────────────────────────────────────

async function changeStatus(
  card: VirtualCard,
  to: 'ACTIVE' | 'FROZEN',
  reason: string,
  ctx: RequestContext,
): Promise<VirtualCard> {
  const cfg = config();
  const expected = to === 'FROZEN' ? 'ACTIVE' : 'FROZEN';
  if (card.status !== expected || !card.providerId) {
    throw AppError.conflict(
      to === 'FROZEN' ? 'VIRTUAL_CARD_NOT_ACTIVE' : 'VIRTUAL_CARD_NOT_FROZEN',
    );
  }
  try {
    await ziiro.setCardStatus(cfg, card.providerId, to === 'FROZEN' ? 'frozen' : 'active');
  } catch (err) {
    throw partnerError(err);
  }
  return prisma().$transaction(async (tx) => {
    const updated = await tx.virtualCard.update({
      where: { id: card.id },
      data: { status: to, statusReason: to === 'FROZEN' ? reason.slice(0, 255) : null },
    });
    const account = await tx.account.findUniqueOrThrow({ where: { id: card.accountId } });
    await recordAudit(tx, ctx, {
      action: to === 'FROZEN' ? 'VIRTUAL_CARD_FROZEN' : 'VIRTUAL_CARD_UNFROZEN',
      targetType: 'ACCOUNT',
      targetId: card.accountId,
      targetLabel: accountDisplayName(account),
      detail: `${cardLabel(card)} · ${reason}`,
      before: { status: card.status },
      after: { status: to, cardId: card.id },
    });
    return updated;
  });
}

export async function spaceFreeze(
  accountId: string,
  cardId: string,
  freeze: boolean,
  ctx: RequestContext,
): Promise<VirtualCardDto> {
  const card = await ownCard(accountId, cardId);
  await changeStatus(
    card,
    freeze ? 'FROZEN' : 'ACTIVE',
    freeze ? 'Gelée par le titulaire.' : 'Dégelée par le titulaire.',
    { ...ctx, adminId: null },
  );
  return cardDto(await loadCard(cardId));
}

/** Carte non créée retirée de « Mes cartes » par le titulaire (reste visible dans la console). */
export async function spaceHide(
  accountId: string,
  cardId: string,
  ctx: RequestContext,
): Promise<void> {
  const card = await ownCard(accountId, cardId);
  if (card.status !== 'FAILED') throw AppError.conflict('VIRTUAL_CARD_NOT_FAILED');
  if (card.hiddenAt) return;
  const account = await prisma().account.findUniqueOrThrow({ where: { id: accountId } });
  await prisma().$transaction(async (tx) => {
    await tx.virtualCard.update({ where: { id: card.id }, data: { hiddenAt: new Date() } });
    await recordAudit(
      tx,
      { ...ctx, adminId: null },
      {
        action: 'VIRTUAL_CARD_HIDDEN',
        targetType: 'ACCOUNT',
        targetId: accountId,
        targetLabel: accountDisplayName(account),
        detail: `Carte non créée retirée de la liste par le titulaire · ${cardLabel(card)}`,
        after: { cardId: card.id },
      },
    );
  });
}

async function adminCard(id: string): Promise<VirtualCard> {
  const card = await prisma().virtualCard.findUnique({ where: { id } });
  if (!card) throw AppError.notFound();
  return card;
}

export async function adminFreeze(
  id: string,
  freeze: boolean,
  input: AdminCardActionInput,
  ctx: RequestContext,
): Promise<AdminVirtualCardDto> {
  await changeStatus(await adminCard(id), freeze ? 'FROZEN' : 'ACTIVE', input.reason, ctx);
  return adminCardDetail(id);
}

/**
 * Résiliation (console) : le solde restant est d'abord retiré vers le portefeuille en dollars du
 * client, puis la carte est résiliée chez l'émetteur.
 */
export async function adminTerminate(
  id: string,
  input: AdminCardActionInput,
  ctx: RequestContext,
): Promise<AdminVirtualCardDto> {
  const cfg = config();
  let card = await adminCard(id);
  if (!card.providerId || !['ACTIVE', 'FROZEN'].includes(card.status)) {
    throw AppError.conflict('VIRTUAL_CARD_NOT_ACTIVE');
  }
  card = await refreshCard(card);
  if (card.status === 'TERMINATED') return adminCardDetail(id);
  if (card.balance.greaterThan(0)) {
    if (card.status === 'FROZEN') {
      try {
        await ziiro.setCardStatus(cfg, card.providerId!, 'active');
      } catch (err) {
        throw partnerError(err);
      }
    }
    const key = `${card.id}-close`;
    const existing = await prisma().virtualCardOperation.findUnique({
      where: { idempotencyKey: key },
    });
    const op =
      existing ??
      (await prisma().virtualCardOperation.create({
        data: {
          cardId: card.id,
          accountId: card.accountId,
          kind: 'UNLOAD',
          cardAmount: card.balance,
          currency: VIRTUAL_CARD_CURRENCY,
          amount: card.balance,
          idempotencyKey: key,
          createdById: ctx.adminId,
        },
      }));
    await submitMove(op.id);
    const after = await prisma().virtualCardOperation.findUniqueOrThrow({ where: { id: op.id } });
    if (after.status !== 'SUCCESS') throw new AppError(503, 'VIRTUAL_CARD_UNAVAILABLE');
  }
  try {
    await ziiro.terminateCard(cfg, card.providerId!);
  } catch (err) {
    throw partnerError(err);
  }
  await prisma().$transaction(async (tx) => {
    await tx.virtualCard.update({
      where: { id },
      data: {
        status: 'TERMINATED',
        statusReason: input.reason.slice(0, 255),
        terminatedAt: new Date(),
        balance: 0,
      },
    });
    const account = await tx.account.findUniqueOrThrow({ where: { id: card.accountId } });
    await recordAudit(tx, ctx, {
      action: 'VIRTUAL_CARD_TERMINATED',
      targetType: 'ACCOUNT',
      targetId: card.accountId,
      targetLabel: accountDisplayName(account),
      detail: [
        cardLabel(card),
        ...(card.balance.greaterThan(0) ? [`Solde reversé : ${usd(card.balance)}`] : []),
        input.reason,
      ].join(' · '),
      before: { status: card.status },
      after: { status: 'TERMINATED', cardId: card.id },
    });
  });
  return adminCardDetail(id);
}

/**
 * Régularisation d'une opération en attente (console, après contrôle chez l'émetteur) :
 * réussie → chargement acquis ou retrait crédité ; échouée → chargement remboursé.
 */
export async function resolveOperation(
  id: string,
  input: ResolveCardOperationInput & { providerCardId?: string | undefined },
  ctx: RequestContext,
): Promise<AdminVirtualCardDto> {
  const op = await prisma().virtualCardOperation.findUnique({
    where: { id },
    include: { card: true },
  });
  if (!op) throw AppError.notFound();
  if (op.status !== 'PENDING') throw AppError.conflict('VIRTUAL_CARD_OPERATION_NOT_PENDING');
  const note = `Régularisée : ${input.reason}`;
  if (input.outcome === 'FAILED') {
    await fail(op.id, note, ctx, true);
  } else if (op.kind === 'ISSUE' && !op.card.providerId) {
    // La carte existe chez l'émetteur : son identifiant est vérifié avant d'être rattaché
    const providerId = input.providerCardId?.trim();
    if (!providerId) throw AppError.badRequest('VALIDATION_ERROR');
    await checkCardOwner(op.accountId, providerId);
    await prisma().virtualCard.update({
      where: { id: op.cardId },
      data: { providerId, status: 'ACTIVE', activatedAt: new Date(), balance: op.cardAmount },
    });
    await succeed(op.id, null, ctx, note);
    await refreshCard(await adminCard(op.cardId)).catch(() => undefined);
  } else {
    await succeed(op.id, null, ctx, note);
  }
  return adminCardDetail(op.cardId);
}

/** La carte de l'émetteur appartient bien au titulaire (même identifiant client). */
async function checkCardOwner(accountId: string, providerId: string): Promise<ZiiroCard> {
  const holder = await prisma().cardHolder.findUnique({ where: { accountId } });
  let remote: ZiiroCard;
  try {
    remote = await ziiro.getCard(config(), providerId);
  } catch (err) {
    throw partnerError(err);
  }
  if (!holder?.customerId || remote.customerId !== holder.customerId) {
    throw AppError.conflict('VIRTUAL_CARD_OWNER_MISMATCH');
  }
  return remote;
}

// ── Console : lecture ──────────────────────────────────────────

async function adminDtos(
  cards: (CardRow & { account: Account })[],
): Promise<AdminVirtualCardDto[]> {
  const adminIds = [
    ...new Set(
      cards.flatMap((c) => c.operations.map((o) => o.createdById)).filter((v): v is string => !!v),
    ),
  ];
  const admins = adminIds.length
    ? await prisma().admin.findMany({
        where: { id: { in: adminIds } },
        select: { id: true, firstName: true, lastName: true },
      })
    : [];
  const names = new Map(admins.map((a) => [a.id, `${a.firstName} ${a.lastName}`]));
  const holders = await prisma().cardHolder.findMany({
    where: { accountId: { in: [...new Set(cards.map((c) => c.accountId))] } },
    select: { accountId: true, status: true },
  });
  return cards.map((card) => ({
    ...cardDto(card),
    account: {
      id: card.account.id,
      name: accountDisplayName(card.account),
      phone: card.account.phone,
    },
    providerId: card.providerId,
    holderStatus: holders.find((h) => h.accountId === card.accountId)?.status ?? null,
    operations: card.operations.map((o): AdminVirtualCardOperationDto => ({
      ...opDto(o),
      submittedAt: o.submittedAt?.toISOString() ?? null,
      providerRef: o.providerRef,
      createdBy: o.createdById ? (names.get(o.createdById) ?? 'Administrateur') : null,
    })),
  }));
}

export async function listCards(q: ListCardsQuery): Promise<VirtualCardListResponse> {
  const where: Prisma.VirtualCardWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.accountId ? { accountId: q.accountId } : {}),
    ...(q.pending ? { operations: { some: { status: 'PENDING' } } } : {}),
  };
  const db = prisma();
  const scope: Prisma.VirtualCardWhereInput = q.accountId ? { accountId: q.accountId } : {};
  const [total, rows, groups, toResolve] = await Promise.all([
    db.virtualCard.count({ where }),
    db.virtualCard.findMany({
      where,
      include: { ...withOps, account: true },
      orderBy: { createdAt: 'desc' },
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    db.virtualCard.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
    db.virtualCard.count({ where: { ...scope, operations: { some: { status: 'PENDING' } } } }),
  ]);
  const counts = Object.fromEntries(VIRTUAL_CARD_STATUSES.map((s) => [s, 0])) as Record<
    VirtualCardStatus,
    number
  >;
  for (const g of groups) counts[g.status] = g._count._all;
  return {
    items: await adminDtos(rows),
    total,
    page: q.page,
    pageSize: q.pageSize,
    counts,
    toResolve,
  };
}

export async function adminCardDetail(id: string): Promise<AdminVirtualCardDto> {
  const card = await prisma().virtualCard.findUnique({
    where: { id },
    include: { ...withOps, account: true },
  });
  if (!card) throw AppError.notFound();
  return (await adminDtos([card]))[0]!;
}

// ── Notification de l'émetteur et suivi périodique ─────────────

/**
 * Notification ZiiroPay (non signée : son contenu n'est jamais cru, la carte est relue chez
 * l'émetteur). « Carte créée » sans réponse à la création : rattachée à la seule demande en
 * attente du même titulaire et du même montant.
 */
export async function onZiiroEvent(event: Record<string, unknown>): Promise<void> {
  const type = typeof event['event'] === 'string' ? event['event'] : '';
  const providerId = typeof event['cardId'] === 'string' ? event['cardId'] : null;
  if (!type.startsWith('virtualcard.') || !providerId) return;
  const db = prisma();
  const card = await db.virtualCard.findUnique({ where: { providerId } });
  if (card) {
    await refreshCard(card);
    return;
  }
  if (type !== 'virtualcard.created.complete') return;
  const cfg = ziiro.ziiroConfig();
  if (!cfg) return;
  const remote = await ziiro.getCard(cfg, providerId); // Carte inconnue chez l'émetteur → erreur
  const candidates = await db.virtualCardOperation.findMany({
    where: {
      kind: 'ISSUE',
      status: 'PENDING',
      submittedAt: { not: null },
      card: { providerId: null },
    },
    include: { account: { include: { cardHolder: true } } },
  });
  const matching = candidates.filter(
    (o) => !!remote.customerId && o.account.cardHolder?.customerId === remote.customerId,
  );
  if (matching.length !== 1) {
    logger.warn(
      { candidates: matching.length },
      'Carte créée : demande correspondante introuvable',
    );
    return;
  }
  await attachCard(
    matching[0]!.id,
    providerId,
    typeof event['reference'] === 'string' ? event['reference'] : null,
  );
}

/** Toutes les minutes : vérifications d'identité en cours et créations de carte qui en dépendent. */
export async function sweepCards(now = new Date()): Promise<void> {
  if (!ziiro.ziiroConfig()) return;
  const waiting = await prisma().virtualCardOperation.findMany({
    where: {
      kind: 'ISSUE',
      status: 'PENDING',
      submittedAt: null,
      OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: new Date(now.getTime() - 50_000) } }],
    },
    orderBy: { createdAt: 'asc' },
    take: 25,
  });
  for (const op of waiting) {
    try {
      await advanceIssue(op.id);
    } catch (err) {
      logger.error({ operationId: op.id, err }, 'Carte virtuelle : suivi en erreur');
    }
  }
}

let timer: NodeJS.Timeout | null = null;

export function startCardSweeper(intervalMs = 60_000): void {
  if (timer) return;
  timer = setInterval(() => void sweepCards().catch(() => undefined), intervalMs);
  timer.unref();
}

export function stopCardSweeper(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
