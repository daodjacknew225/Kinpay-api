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
  FOREIGN_AMOUNT_DECIMALS,
  HOME_COUNTRY,
  HOME_NETWORK_OPERATORS,
  MOBILE_MONEY_OPERATOR_LABELS,
  comparePartnerCountries,
  HOSTED_CURRENCY,
  HOSTED_METHODS,
  PARTNER_COUNTRIES,
  PARTNER_CURRENCY,
  PARTNER_METHOD_LABELS,
  PARTNER_OPERATORS,
  accountDisplayName,
  formatMoney,
  formatPhone,
  partnerCountry,
  CRYPTO_ASSETS,
  CRYPTO_NETWORKS,
} from '../../domain';
import type {
  AdminMobileMoneyInput,
  AdminMobileMoneyOperationDto,
  ListMobileMoneyQuery,
  MobileMoneyAvailabilityDto,
  MobileMoneyCountryDto,
  MobileMoneyQuoteDto,
  PartnerCountry,
  MobileMoneyDirection,
  MobileMoneyOperationDto,
  MobileMoneyOperationListResponse,
  MobileMoneyQuoteQuery,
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
import * as crypto from './crypto.service';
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
  AFRICELL_MONEY: 'afrimoney_cd',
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

export const withRelations = {
  account: true,
  transaction: { select: { number: true, createdAt: true } },
} as const;
export type OperationRow = Prisma.MobileMoneyOperationGetPayload<{ include: typeof withRelations }>;

// ── Configuration et contrôles ─────────────────────────────────

function config(): PartnerConfig {
  const cfg = partner.partnerConfig();
  if (!cfg) throw new AppError(503, 'MOBILE_MONEY_UNAVAILABLE');
  return cfg;
}

/** Pays dont au moins un réseau est ouvert (la RD Congo toujours). */
function countriesWithNetworks(
  list: PartnerCountry[],
  rates: Map<string, partner.PartnerNetworkRate> | null,
): MobileMoneyCountryDto[] {
  return list
    .map((c) => countryDto(c, rates))
    .filter((c) => c.code === HOME_COUNTRY || c.networks.some((n) => n.deposit || n.withdrawal));
}

export async function availability(): Promise<MobileMoneyAvailabilityDto> {
  const cfg = partner.partnerConfig();
  const db = prisma();
  const [active, rated, currencies] = await Promise.all([
    db.partnerCountry.findMany({ where: { isActive: true }, select: { code: true } }),
    db.exchangeRate.findMany({
      where: { quote: PARTNER_CURRENCY },
      select: { base: true },
      distinct: ['base'],
    }),
    db.currency.findMany({
      where: { kind: 'FIAT', isActive: true },
      select: { code: true },
      orderBy: [{ isDefault: 'desc' }, { code: 'asc' }],
    }),
  ]);
  const activeCodes = new Set(active.map((c) => c.code));
  const ratedCodes = new Set(rated.map((r) => r.base));
  const open = PARTNER_COUNTRIES.filter(
    (c) => c.code !== HOME_COUNTRY && activeCodes.has(c.code) && ratedCodes.has(c.currency),
  ).sort(comparePartnerCountries);
  const home = PARTNER_COUNTRIES.find((c) => c.code === HOME_COUNTRY)!;
  return {
    enabled: !!cfg,
    currency: PARTNER_CURRENCY,
    countries: cfg ? countriesWithNetworks([home, ...open], await networkRates()) : [],
    // Toutes les monnaies actives convertibles (cours saisi ou automatique, D48)
    walletCurrencies: currencies
      .map((c) => c.code)
      .filter((c) => c === PARTNER_CURRENCY || ratedCodes.has(c)),
    operators: [...PARTNER_OPERATORS],
    testMaxAmount: cfg?.maxAmount != null ? String(cfg.maxAmount) : null,
    hosted: {
      // Carte par SasPay ; crypto par Fondeka (D50) : « Ajouter » renvoie vers sa propre page
      methods: [
        ...(cfg?.hosted ? HOSTED_METHODS.filter((m) => m !== 'CRYPTO') : []),
        ...((await crypto.cryptoDepositOpen()) ? (['CRYPTO'] as const) : []),
      ],
      currency: HOSTED_CURRENCY,
      testMaxAmount: cfg?.maxAmountUsd != null ? String(cfg.maxAmountUsd) : null,
    },
  };
}

// ── Réseaux ouverts chez le partenaire (D47) ───────────────────

/** Réseaux pour lesquels SasPay demande un code de paiement avant de payer (repli hors ligne). */
const OTP_NETWORKS: Record<string, string | null> = {
  orange_ci:
    'Sur votre téléphone, composez #144*82# puis choisissez l’option 2 pour obtenir votre code de paiement.',
  orange_bf: null,
};
const NETWORK_RATES_TTL_MS = 15 * 60 * 1000;
let networkCache: { at: number; rates: Map<string, partner.PartnerNetworkRate> | null } | null =
  null;

/** Réservé aux tests. */
export function clearNetworkCache(): void {
  networkCache = null;
}

/**
 * Ouverture des réseaux pour ce compte marchand, gardée 15 min. Null si le partenaire ne répond
 * pas : tous les réseaux du catalogue sont alors proposés (le partenaire refusera au besoin).
 */
async function networkRates(): Promise<Map<string, partner.PartnerNetworkRate> | null> {
  const cfg = partner.partnerConfig();
  if (!cfg) return null;
  if (networkCache && Date.now() - networkCache.at < NETWORK_RATES_TTL_MS) {
    return networkCache.rates;
  }
  let rates: Map<string, partner.PartnerNetworkRate> | null = null;
  try {
    rates = new Map((await partner.networkRates(cfg)).map((r) => [r.network, r]));
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Réseaux SasPay : liste indisponible');
  }
  networkCache = { at: Date.now(), rates };
  return rates;
}

/** État d'un réseau : ouvert au dépôt, au retrait, code de paiement. */
function networkState(code: string, rates: Map<string, partner.PartnerNetworkRate> | null) {
  if (!rates) {
    const otp = code in OTP_NETWORKS;
    return {
      deposit: true,
      withdrawal: true,
      otpRequired: otp,
      otpInstructions: otp ? (OTP_NETWORKS[code] ?? null) : null,
    };
  }
  const r = rates.get(code);
  return {
    deposit: r?.deposit ?? false,
    withdrawal: r?.withdrawal ?? false,
    otpRequired: r?.otpRequired ?? false,
    otpInstructions: r?.otpInstructions ?? null,
  };
}

/** Réseau fermé chez le partenaire, ou code de paiement manquant : refus avant tout envoi. */
async function checkNetworkOpen(
  network: string,
  direction: MobileMoneyDirection,
  otp: string | undefined,
): Promise<void> {
  const state = networkState(network, await networkRates());
  if (!(direction === 'DEPOSIT' ? state.deposit : state.withdrawal)) {
    throw AppError.badRequest('MOBILE_MONEY_NETWORK_UNAVAILABLE');
  }
  if (direction === 'DEPOSIT' && state.otpRequired && !otp) {
    throw AppError.badRequest('MOBILE_MONEY_OTP_REQUIRED');
  }
}

function countryDto(
  c: PartnerCountry,
  rates: Map<string, partner.PartnerNetworkRate> | null,
): MobileMoneyCountryDto {
  return {
    code: c.code,
    name: c.name,
    currency: c.currency,
    dialCode: c.dialCode,
    networks: c.networks.map((n) => ({ ...n, ...networkState(n.code, rates) })),
  };
}

function partnerOperator(operator: string): PartnerOperator {
  if (!(PARTNER_OPERATORS as readonly string[]).includes(operator)) {
    throw AppError.badRequest('MOBILE_MONEY_OPERATOR_UNSUPPORTED');
  }
  return operator as PartnerOperator;
}

/**
 * Garde-fous d'un environnement de test branché sur l'API réelle (argent réel) : contre-valeur
 * plafonnée dans la devise du portefeuille (CDF ou USD ; autre monnaie : sa contre-valeur en CDF
 * sous le plafond en CDF), numéros autorisés si une liste est donnée.
 */
function checkGuards(cfg: PartnerConfig, c: Conversion, phone: string): void {
  if (cfg.maxAmount != null) {
    const code = c.wallet.code;
    let amount = c.amount;
    let cap: Prisma.Decimal.Value | null = null;
    if (code === HOSTED_CURRENCY) cap = cfg.maxAmountUsd;
    else if (code === PARTNER_CURRENCY) cap = cfg.maxAmount;
    else if (c.walletCdf) {
      cap = cfg.maxAmount;
      amount = c.amount.times(c.walletCdf);
    }
    if (cap == null || amount.greaterThan(cap)) {
      throw AppError.conflict('MOBILE_MONEY_TEST_RESTRICTED');
    }
  }
  if (cfg.allowedPhones && !cfg.allowedPhones.includes(phone)) {
    throw AppError.conflict('MOBILE_MONEY_TEST_RESTRICTED');
  }
}

export function eligibleAccount(account: Account | null): Account {
  if (!account) throw AppError.notFound();
  if (account.type === 'AGENT') throw AppError.conflict('MOBILE_MONEY_ACCOUNT_TYPE');
  if (account.status !== 'ACTIVE') throw AppError.conflict('ACCOUNT_BLOCKED_OPERATION');
  return account;
}

// ── Pays et conversion (D47) ───────────────────────────────────

type Money = { code: string; symbol: string; decimals: number };

const ONE = new Prisma.Decimal(1);

function countryOf(code: string | undefined): PartnerCountry {
  const country = partnerCountry(code ?? HOME_COUNTRY);
  if (!country) throw AppError.badRequest('PARTNER_COUNTRY_UNKNOWN');
  return country;
}

/** Taux « 1 devise → CDF » le plus récent (CDF : 1) ; null s'il n'a jamais été saisi. */
export async function cdfRate(
  tx: Tx,
  code: string,
): Promise<{ buy: Prisma.Decimal; sell: Prisma.Decimal } | null> {
  if (code === PARTNER_CURRENCY) return { buy: ONE, sell: ONE };
  const rate = await tx.exchangeRate.findFirst({
    where: { base: code, quote: PARTNER_CURRENCY },
    orderBy: { createdAt: 'desc' },
  });
  return rate && rate.buy.greaterThan(0) && rate.sell.greaterThan(0)
    ? { buy: rate.buy, sell: rate.sell }
    : null;
}

/** Pays ouvert aux clients : la RDC toujours ; un autre pays s'il est actif et que sa devise a un taux. */
async function openCountry(tx: Tx, code: string | undefined): Promise<PartnerCountry> {
  const country = countryOf(code);
  if (country.code === HOME_COUNTRY) return country;
  const row = await tx.partnerCountry.findUnique({ where: { code: country.code } });
  if (!row?.isActive || !(await cdfRate(tx, country.currency))) {
    throw AppError.conflict('MOBILE_MONEY_COUNTRY_UNAVAILABLE');
  }
  return country;
}

/** Devise des montants saisis : CDF en RDC, devise du pays ailleurs (montants entiers). */
async function localMoney(tx: Tx, country: PartnerCountry): Promise<Money> {
  if (country.code === HOME_COUNTRY) return operationCurrency(tx, PARTNER_CURRENCY);
  return { code: country.currency, symbol: country.currency, decimals: FOREIGN_AMOUNT_DECIMALS };
}

/** Réseau du partenaire : en RDC, l'opérateur suffit ; ailleurs, un réseau du pays. */
function resolveNetwork(
  country: PartnerCountry,
  network: string | undefined,
  operator: string | undefined,
): { network: string; operator: PartnerOperator | null } {
  if (country.code === HOME_COUNTRY) {
    if (operator) {
      const op = partnerOperator(operator);
      return { network: NETWORKS[op], operator: op };
    }
    const op = network ? HOME_NETWORK_OPERATORS[network] : undefined;
    if (!network || !op) throw AppError.badRequest('MOBILE_MONEY_OPERATOR_UNSUPPORTED');
    return { network, operator: op };
  }
  if (!network || !country.networks.some((n) => n.code === network)) {
    throw AppError.badRequest('MOBILE_MONEY_NETWORK_UNSUPPORTED');
  }
  return { network, operator: null };
}

/**
 * Taux appliqué (1 unité de la devise du pays = r unités de la devise du portefeuille) : KinPay
 * achète la devise qu'il reçoit et vend celle qu'il remet. Dépôt : achat(pays) / vente(portefeuille) ;
 * retrait : vente(pays) / achat(portefeuille). Même devise : 1.
 */
async function conversionRate(
  tx: Tx,
  direction: MobileMoneyDirection,
  local: string,
  wallet: string,
): Promise<Prisma.Decimal> {
  if (local === wallet) return ONE;
  const [l, w] = await Promise.all([cdfRate(tx, local), cdfRate(tx, wallet)]);
  if (!l || !w) throw AppError.conflict('MOBILE_MONEY_RATE_MISSING');
  const rate = direction === 'DEPOSIT' ? l.buy.dividedBy(w.sell) : l.sell.dividedBy(w.buy);
  return rate.toDecimalPlaces(12);
}

/** Frais d'un pays hors RDC : dernière grille du pays, dans sa devise (montants entiers). */
async function countryFee(
  tx: Tx,
  country: string,
  direction: MobileMoneyDirection,
  amount: Prisma.Decimal,
): Promise<Prisma.Decimal> {
  const fee = await tx.partnerCountryFee.findFirst({
    where: { country, direction },
    orderBy: { updatedAt: 'desc' },
    include: { tiers: { where: { from: { lte: amount } }, orderBy: { from: 'desc' }, take: 1 } },
  });
  const tier = fee?.tiers[0];
  if (!tier) return ZERO;
  const value = tier.type === 'PERCENT' ? amount.times(tier.value).dividedBy(100) : tier.value;
  return value.toDecimalPlaces(FOREIGN_AMOUNT_DECIMALS);
}

interface Conversion {
  wallet: Money;
  localFee: Prisma.Decimal;
  rate: Prisma.Decimal;
  /** Contre-valeur du montant du pays, dans la devise du portefeuille (grand livre) */
  amount: Prisma.Decimal;
  /** Frais dans la devise du portefeuille */
  fee: Prisma.Decimal;
  /** 1 unité du portefeuille en CDF (cours de vente), null si inconnu */
  walletCdf: Prisma.Decimal | null;
}

/**
 * Montant saisi dans la devise du pays → contre-valeur et frais côté portefeuille. Dépôt : crédit
 * arrondi vers le bas ; retrait : débit arrondi vers le haut.
 */
async function convert(
  tx: Tx,
  direction: MobileMoneyDirection,
  country: PartnerCountry,
  local: Money,
  localAmount: Prisma.Decimal,
  walletCurrency: string,
): Promise<Conversion> {
  const wallet = await operationCurrency(tx, walletCurrency);
  const localFee =
    country.code === HOME_COUNTRY
      ? await operationFee(tx, FEE_OPERATION[direction], local, localAmount)
      : await countryFee(tx, country.code, direction, localAmount);
  if (direction === 'DEPOSIT' && localFee.greaterThanOrEqualTo(localAmount)) {
    throw AppError.conflict('FEE_EXCEEDS_AMOUNT');
  }
  const rate = await conversionRate(tx, direction, local.code, wallet.code);
  const walletCdf = (await cdfRate(tx, wallet.code))?.sell ?? null;
  if (local.code === wallet.code) {
    return { wallet, localFee, rate, amount: localAmount, fee: localFee, walletCdf };
  }
  const dp = wallet.decimals;
  if (direction === 'DEPOSIT') {
    const gross = localAmount.times(rate).toDecimalPlaces(dp, Prisma.Decimal.ROUND_DOWN);
    const credited = localAmount
      .minus(localFee)
      .times(rate)
      .toDecimalPlaces(dp, Prisma.Decimal.ROUND_DOWN);
    if (!credited.greaterThan(0)) throw AppError.badRequest('MOBILE_MONEY_AMOUNT_TOO_SMALL');
    return { wallet, localFee, rate, amount: gross, fee: gross.minus(credited), walletCdf };
  }
  const gross = localAmount.times(rate).toDecimalPlaces(dp, Prisma.Decimal.ROUND_UP);
  const debited = localAmount
    .plus(localFee)
    .times(rate)
    .toDecimalPlaces(dp, Prisma.Decimal.ROUND_UP);
  return { wallet, localFee, rate, amount: gross, fee: debited.minus(gross), walletCdf };
}

/** Champs « côté pays » d'une opération : seulement quand la devise diffère du portefeuille. */
function localFields(local: Money, localAmount: Prisma.Decimal, c: Conversion) {
  return local.code === c.wallet.code
    ? {}
    : { localCurrency: local.code, localAmount, localFee: c.localFee, rate: c.rate };
}

/** Frais KinPay et conversion d'une opération, affichés avant la confirmation. */
export async function quote(q: MobileMoneyQuoteQuery): Promise<MobileMoneyQuoteDto> {
  const db = prisma();
  if (q.method !== 'MOBILE_MONEY') {
    if (q.direction !== 'DEPOSIT' || q.currency !== HOSTED_CURRENCY) {
      throw AppError.badRequest('ONLINE_PAYMENT_CURRENCY_UNSUPPORTED');
    }
    const currency = await operationCurrency(db, HOSTED_CURRENCY);
    const amount = toAmount(q.amount, currency.decimals);
    const fee = await operationFee(db, DEPOSIT_FEE[q.method], currency, amount);
    return {
      fee: fee.toFixed(),
      accountAmount: amount.minus(fee).toFixed(),
      currency: currency.code,
      localCurrency: currency.code,
      localFee: fee.toFixed(),
      rate: '1',
    };
  }
  const country = await openCountry(db, q.country);
  const local = await localMoney(db, country);
  const localAmount = toAmount(q.amount, local.decimals);
  const c = await convert(db, q.direction, country, local, localAmount, q.currency);
  const accountAmount = q.direction === 'DEPOSIT' ? c.amount.minus(c.fee) : c.amount.plus(c.fee);
  return {
    fee: c.fee.toFixed(),
    accountAmount: accountAmount.toFixed(),
    currency: c.wallet.code,
    localCurrency: local.code,
    localFee: c.localFee.toFixed(),
    rate: c.rate.toFixed(),
  };
}

/**
 * Plafonds KYC d'un dépôt, contrôlés à la demande (l'argent n'est pas encore là) : par opération,
 * par jour (dépôts en attente compris) et solde maximum une fois crédité.
 */
export async function depositLimits(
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

/**
 * Même clé déjà utilisée : la même demande est renvoyée, une demande différente est refusée. Le
 * montant comparé est celui saisi (devise du pays).
 */
export async function existingRequest(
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
    !(op.localAmount ?? op.amount).equals(expected.amount)
  ) {
    throw AppError.conflict('IDEMPOTENCY_CONFLICT');
  }
  return op;
}

// ── Demandes ───────────────────────────────────────────────────

interface OperationRequest {
  accountId: string;
  /** Pays du numéro (D47) ; RDC par défaut. */
  country?: string | undefined;
  /** Réseau du partenaire ; en RDC, l'opérateur suffit. */
  network?: string | undefined;
  operator?: string | undefined;
  /** Devise du portefeuille crédité ou débité. */
  currency: string;
  /** Montant dans la devise du pays (RDC : CDF). */
  amount: string;
  phone: string;
  note?: string | undefined;
  /** Code de paiement pré-généré (dépôt, réseaux qui l'exigent). */
  otp?: string | undefined;
  idempotencyKey: string;
}

export function moneyText(
  v: Prisma.Decimal,
  currency: { code: string; symbol: string; decimals: number },
) {
  return formatMoney(v.toFixed(), currency.code, currency.symbol, currency.decimals);
}

/** « 10 000 XOF → 16,40 $ » ; même devise : « 10 000 FC ». */
function amountText(local: Money, localAmount: Prisma.Decimal, c: Conversion): string {
  const text = moneyText(localAmount, local);
  return local.code === c.wallet.code ? text : `${text} → ${moneyText(c.amount, c.wallet)}`;
}

/** Dépôt : demande de paiement poussée sur le téléphone ; le compte est crédité à la confirmation. */
export async function requestDeposit(
  input: OperationRequest,
  ctx: RequestContext,
): Promise<OperationRow> {
  const cfg = config();
  const country = await openCountry(prisma(), input.country);
  const { network, operator } = resolveNetwork(country, input.network, input.operator);
  await checkNetworkOpen(network, 'DEPOSIT', input.otp);
  const local = await localMoney(prisma(), country);
  return createDeposit(
    {
      accountId: input.accountId,
      method: 'MOBILE_MONEY',
      country,
      network,
      operator,
      local,
      localAmount: toAmount(input.amount, local.decimals),
      walletCurrency: input.currency,
      phone: input.phone,
      note: input.note ?? null,
      idempotencyKey: input.idempotencyKey,
      returnOrigin: null,
      otp: input.otp ?? null,
      guard: (c) => checkGuards(cfg, c, input.phone),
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
  // Crypto : par Fondeka depuis D50 (POST /me/crypto/deposits), plus par la page SasPay
  if (!cfg.hosted || input.method === 'CRYPTO') {
    throw new AppError(503, 'MOBILE_MONEY_UNAVAILABLE');
  }
  if (input.currency !== HOSTED_CURRENCY) {
    throw AppError.badRequest('ONLINE_PAYMENT_CURRENCY_UNSUPPORTED');
  }
  const currency = await operationCurrency(prisma(), HOSTED_CURRENCY);
  const amount = toAmount(input.amount, currency.decimals);
  if (cfg.maxAmountUsd != null && amount.greaterThan(cfg.maxAmountUsd)) {
    throw AppError.conflict('MOBILE_MONEY_TEST_RESTRICTED');
  }
  if (cfg.allowedPhones) {
    // Hors production, avec une liste de numéros : seuls les comptes dont le numéro y figure
    const owner = await prisma().account.findUnique({ where: { id: input.accountId } });
    if (!owner || !cfg.allowedPhones.includes(owner.phone)) {
      throw AppError.conflict('MOBILE_MONEY_TEST_RESTRICTED');
    }
  }
  return createDeposit(
    {
      accountId: input.accountId,
      method: input.method,
      country: countryOf(HOME_COUNTRY),
      network: null,
      operator: null,
      local: currency,
      localAmount: amount,
      walletCurrency: HOSTED_CURRENCY,
      phone: null,
      note: null,
      idempotencyKey: input.idempotencyKey,
      returnOrigin: input.returnOrigin,
      guard: null,
    },
    ctx,
  );
}

async function createDeposit(
  d: {
    accountId: string;
    method: PartnerMethod;
    country: PartnerCountry;
    network: string | null;
    operator: PartnerOperator | null;
    local: Money;
    localAmount: Prisma.Decimal;
    walletCurrency: string;
    phone: string | null;
    note: string | null;
    idempotencyKey: string;
    returnOrigin: string | null;
    /** Garde-fous de recette, sur la contre-valeur (mobile money). */
    guard: ((c: Conversion) => void) | null;
    /** Code de paiement pré-généré, transmis au partenaire, jamais enregistré. */
    otp?: string | null;
  },
  ctx: RequestContext,
): Promise<OperationRow> {
  const { local, localAmount } = d;
  const id = randomUUID();
  const already = await existingRequest(d.idempotencyKey, {
    accountId: d.accountId,
    direction: 'DEPOSIT',
    amount: localAmount,
  });
  if (already) return already;

  const op = await retryOnDeadlock(() =>
    prisma().$transaction(async (tx) => {
      const account = eligibleAccount(await tx.account.findUnique({ where: { id: d.accountId } }));
      const c =
        d.method === 'MOBILE_MONEY'
          ? await convert(tx, 'DEPOSIT', d.country, local, localAmount, d.walletCurrency)
          : await hostedConversion(tx, d.method, localAmount);
      d.guard?.(c);
      await depositLimits(tx, account, c.wallet.code, c.amount, c.amount.minus(c.fee));
      const created = await tx.mobileMoneyOperation.create({
        data: {
          id,
          direction: 'DEPOSIT',
          method: d.method,
          accountId: account.id,
          currency: c.wallet.code,
          amount: c.amount,
          fee: c.fee,
          operator: d.operator,
          country: d.country.code,
          network: d.network,
          ...localFields(local, localAmount, c),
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
          amountText(local, localAmount, c),
          meansLabel(created),
          ...(c.fee.isZero() ? [] : [`Frais : ${moneyText(c.fee, c.wallet)}`]),
          ...(d.note ? [d.note] : []),
        ].join(' · '),
        after: { operationId: created.id, amount: c.amount.toFixed(), fee: c.fee.toFixed() },
      });
      return created;
    }),
  );
  await submit(op.id, d.otp ?? null);
  return load(op.id);
}

/** Carte ou crypto : USD sans conversion, frais de la grille du moyen (D46). */
async function hostedConversion(
  tx: Tx,
  method: PartnerMethod,
  amount: Prisma.Decimal,
): Promise<Conversion> {
  const wallet = await operationCurrency(tx, HOSTED_CURRENCY);
  const fee = await operationFee(tx, DEPOSIT_FEE[method], wallet, amount);
  if (fee.greaterThanOrEqualTo(amount)) throw AppError.conflict('FEE_EXCEEDS_AMOUNT');
  return { wallet, localFee: fee, rate: ONE, amount, fee, walletCdf: null };
}

/** Nom du réseau d'une opération : opérateur en RDC, réseau du catalogue ailleurs. */
function networkName(op: Pick<MobileMoneyOperation, 'country' | 'network' | 'operator'>): string {
  if (op.operator) return operatorLabel(op.operator);
  const country = partnerCountry(op.country);
  return country?.networks.find((n) => n.code === op.network)?.name ?? op.network ?? '';
}

/** « Airtel Money +243 99 … », « Orange Money (Côte d’Ivoire) +225 … », « Carte bancaire ». */
export function meansLabel(
  op: Pick<
    MobileMoneyOperation,
    'method' | 'operator' | 'phone' | 'country' | 'network' | 'cryptoCurrency' | 'cryptoAddress'
  >,
): string {
  if (op.cryptoCurrency) {
    // Crypto money (D50) : « USDT · Tron (TRC20) · TXyz…abcd »
    const network = CRYPTO_NETWORKS[op.network ?? '']?.name ?? op.network ?? '';
    const address = op.cryptoAddress
      ? ` · ${op.cryptoAddress.slice(0, 6)}…${op.cryptoAddress.slice(-4)}`
      : '';
    return `${op.cryptoCurrency} · ${network}${address}`;
  }
  if (op.method !== 'MOBILE_MONEY') return PARTNER_METHOD_LABELS[op.method];
  const where =
    op.country !== HOME_COUNTRY ? ` (${partnerCountry(op.country)?.name ?? op.country})` : '';
  return `${networkName(op)}${where} ${op.phone ? formatPhone(op.phone) : ''}`.trim();
}

/** Motif au grand livre d'une opération hors RDC (à défaut de note) : pays, réseau, montant local. */
function foreignReason(op: MobileMoneyOperation): string | null {
  if (!op.localCurrency || !op.localAmount) return null;
  const country = partnerCountry(op.country)?.name ?? op.country;
  const local = formatMoney(op.localAmount.toFixed(), op.localCurrency, op.localCurrency, 0);
  return `Mobile money ${country} · ${networkName(op)} · ${local}`;
}

/** Retrait : l'argent est réservé tout de suite, puis le partenaire paie le numéro. */
export async function requestWithdrawal(
  input: OperationRequest,
  ctx: RequestContext,
): Promise<OperationRow> {
  const cfg = config();
  const country = await openCountry(prisma(), input.country);
  const { network, operator } = resolveNetwork(country, input.network, input.operator);
  await checkNetworkOpen(network, 'WITHDRAWAL', undefined);
  const local = await localMoney(prisma(), country);
  const localAmount = toAmount(input.amount, local.decimals);
  const already = await existingRequest(input.idempotencyKey, {
    accountId: input.accountId,
    direction: 'WITHDRAWAL',
    amount: localAmount,
  });
  if (already) return already;

  const op = await retryOnDeadlock(() =>
    prisma().$transaction(async (tx) => {
      const account = eligibleAccount(
        await tx.account.findUnique({ where: { id: input.accountId } }),
      );
      const c = await convert(tx, 'WITHDRAWAL', country, local, localAmount, input.currency);
      checkGuards(cfg, c, input.phone);
      const { amount, fee, wallet: currency } = c;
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
          country: country.code,
          network,
          ...localFields(local, localAmount, c),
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
        reason: input.note ?? foreignReason(created),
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
          amountText(local, localAmount, c),
          `Vers ${meansLabel(created)}`,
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
  return MOBILE_MONEY_OPERATOR_LABELS[operator as PartnerOperator] ?? operator;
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
async function submit(id: string, otp: string | null = null): Promise<void> {
  const cfg = partner.partnerConfig();
  if (!cfg) return;
  const op = await prisma().mobileMoneyOperation.findUniqueOrThrow({
    where: { id },
    include: { account: true },
  });
  if (op.provider !== 'SASPAY' || op.providerId || op.status !== 'PENDING') return;
  const hosted = op.method !== 'MOBILE_MONEY';
  const network =
    op.method === 'MOBILE_MONEY'
      ? (op.network ?? NETWORKS[op.operator as PartnerOperator])
      : HOSTED_NETWORKS[op.method];
  // Montant et devise du pays (D47) ; même devise que le portefeuille sinon
  const amount = (op.localAmount ?? op.amount).toFixed();
  const currency = op.localCurrency ?? op.currency;
  const metadata = { kinpay_operation: op.id };
  try {
    const result =
      op.direction === 'DEPOSIT'
        ? await partner.collect(
            cfg,
            {
              amount,
              currency,
              country: op.country,
              network,
              otp,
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
              amount,
              currency,
              country: op.country,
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
      logger.warn(
        { operationId: id, code: err.code, status: err.httpStatus, detail: err.message },
        'Opération mobile money refusée par SasPay',
      );
      await settle(
        id,
        { status: 'FAILED', reference: null, fee: null },
        refusal(err, op.method, op.direction),
      );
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
function refusal(
  err: partner.PartnerRejected,
  method: PartnerMethod,
  direction: MobileMoneyDirection,
): string {
  // Moyen non activé sur la boutique SasPay (ex. card_payments_disabled) : message pour le client
  if (/_payments?_disabled$/.test(err.code)) {
    return `Le paiement par ${PARTNER_METHOD_LABELS[method].toLowerCase()} n’est pas encore disponible. Essayez un autre moyen.`;
  }
  // Envoi : solde SasPay du pays de destination vide ou trop bas (un solde par pays chez SasPay) ;
  // SasPay répond alors insufficient_balance ou no_route_available (constaté le 17/12/2026)
  if (
    direction === 'WITHDRAWAL' &&
    ['insufficient_balance', 'no_route_available'].includes(err.code)
  ) {
    return 'Envoi momentanément indisponible vers ce pays. Réessayez plus tard.';
  }
  const known: Record<string, string> = {
    insufficient_balance: 'Solde insuffisant chez le partenaire de paiement.',
    invalid_customer: 'Numéro refusé par l’opérateur.',
    invalid_method:
      'Ce réseau n’est pas ouvert pour le moment chez notre partenaire. Choisissez un autre réseau.',
    prepayment_otp_missing:
      'Code de paiement manquant : générez-le sur votre téléphone puis réessayez.',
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
  check: PartnerCheck & {
    /** Dépôt crypto (D50) : montant réellement reçu, à créditer s'il diffère de la facture. */
    settledAmount?: string | null;
  },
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
          const received = await crypto.reconcileDeposit(tx, op, check.settledAmount ?? null);
          transactionId = (await postDeposit(tx, received, check.reference)).id;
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
        await refundWithdrawal(tx, op.transactionId, op.id, op.method);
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
    reason: op.note ?? foreignReason(op),
    idempotencyKey: op.id,
    createdById: op.createdById,
    legs,
  });
}

/** Remboursement d'un retrait échoué : écritures inverses du retrait réservé. */
async function refundWithdrawal(
  tx: Tx,
  transactionId: string,
  operationId: string,
  method: PartnerMethod,
) {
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
    reason:
      method === 'CRYPTO'
        ? 'Envoi de crypto échoué : remboursement automatique.'
        : 'Retrait mobile money échoué : remboursement automatique.',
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
      ...(op.localCurrency && op.localAmount
        ? [formatMoney(op.localAmount.toFixed(), op.localCurrency, op.localCurrency, 0)]
        : []),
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
  const op = await prisma().mobileMoneyOperation.findUnique({ where: { id } });
  if (op?.provider === 'FONDEKA') return crypto.refreshCrypto(op, minAgeMs);
  const cfg = partner.partnerConfig();
  if (!cfg) return;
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
  // Opération d'un autre environnement (même compte SasPay) : ignorée
  if (!op || op.provider !== 'SASPAY') return;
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
  if (!partner.partnerConfig() && !crypto.cryptoConfigured()) return;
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
      // Facture crypto : son expiration (Fondeka) fait foi, pas le délai du mobile money
      if (late && op.direction === 'DEPOSIT' && op.provider === 'SASPAY') {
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

export async function load(id: string): Promise<OperationRow> {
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
    country: op.country,
    network:
      op.network ??
      (op.method === 'MOBILE_MONEY' && op.operator
        ? (NETWORKS[op.operator as PartnerOperator] ?? null)
        : null),
    networkName: op.method === 'MOBILE_MONEY' ? networkName(op) || null : null,
    localCurrency: op.localCurrency ?? op.currency,
    localAmount: (op.localAmount ?? op.amount).toFixed(),
    localFee: (op.localFee ?? op.fee).toFixed(),
    rate: (op.rate ?? ONE).toFixed(),
    checkoutUrl: op.status === 'PENDING' ? op.checkoutUrl : null,
    crypto: op.cryptoCurrency
      ? {
          asset: op.cryptoCurrency,
          assetName: CRYPTO_ASSETS[op.cryptoCurrency] ?? op.cryptoCurrency,
          network: op.network ?? '',
          networkName: CRYPTO_NETWORKS[op.network ?? '']?.name ?? op.network ?? '',
          address: op.cryptoAddress,
          amount: op.cryptoAmount ? op.cryptoAmount.toFixed() : null,
          expiresAt: op.expiresAt?.toISOString() ?? null,
          invoiceUrl: op.status === 'PENDING' ? op.checkoutUrl : null,
        }
      : null,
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
  input: Omit<OperationRequest, 'accountId' | 'note'>,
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
  input: Omit<OperationRequest, 'accountId'>,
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
