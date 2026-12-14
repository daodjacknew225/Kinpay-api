/**
 * Crypto money par le partenaire Fondeka (D50), en dollars, portefeuille en dollars.
 *
 * - Ajouter de l'argent : KinPay crée une facture crypto (montant en dollars, crypto et réseau
 *   choisis) ; Fondeka donne l'adresse, la quantité de jetons et l'expiration. Le client paie les
 *   frais Fondeka en plus (EXCLUSIVE) ; à la confirmation, le compte est crédité du montant
 *   réellement reçu, moins les frais KinPay (même écriture qu'un dépôt mobile money).
 * - Envoyer : l'argent est réservé tout de suite (montant + frais Fondeka + frais KinPay), Fondeka
 *   paie l'adresse ; en cas d'échec, l'écriture est contre-passée et le client remboursé.
 *
 * Les opérations sont rangées avec celles du mobile money (`partenaire` = FONDEKA) et suivent la
 * même issue (`settle`). Statut par notification signée, revérifié auprès de Fondeka, et toutes les
 * minutes par la vérification périodique.
 */
import { Prisma } from '@prisma/client';
import type { MobileMoneyOperation } from '@prisma/client';
import {
  CRYPTO_ASSETS,
  CRYPTO_CURRENCY,
  CRYPTO_DEPOSIT_CURRENCIES,
  CRYPTO_DEPOSIT_MIN,
  CRYPTO_NETWORKS,
  CRYPTO_OFFER_CATALOGUE,
  DEFAULT_CRYPTO_OFFERS,
  accountDisplayName,
  cryptoAddressValid,
} from '../../domain';
import type {
  CryptoAvailabilityDto,
  CryptoOfferCode,
  CryptoOfferDto,
  CryptoOffersInput,
  CryptoOffersSettingsDto,
  CryptoChartDto,
  CryptoChartQuery,
  CryptoPricesDto,
  CryptoQuoteDto,
  CryptoQuoteQuery,
  MobileMoneyDirection,
  MobileMoneyOperationDto,
  SpaceCryptoDepositInput,
  SpaceCryptoWithdrawalInput,
} from '../../domain';
import { AppError } from '../../lib/app-error';
import * as fondeka from '../../lib/fondeka';
import type { FondekaConfig, FondekaPayment } from '../../lib/fondeka';
import { cryptoLogoStorageKey, cryptoLogoUrl, validateLogo } from '../../lib/currency-logo';
import { logger } from '../../lib/logger';
import {
  CRYPTO_RATE_PROVIDER,
  CRYPTO_RATE_PROVIDER_URL,
  cryptoUsdChart,
  cryptoUsdPrices,
} from '../../lib/market-rates';
import { prisma } from '../../lib/prisma';
import { deleteFile, saveFile } from '../../lib/storage';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { recordAudit } from '../audit/audit.service';
import {
  ensureWallet,
  operationCurrency,
  operationFee,
  postTransaction,
  retryOnDeadlock,
  toAmount,
} from '../transactions/ledger';
import { kycLimits, reference } from '../transactions/transactions.service';
import * as mm from './mobile-money.service';
import type { OperationRow } from './mobile-money.service';

/** Paires ouvertes aux clients (console), dans la table clé / valeur `parametres_site`. */
const OFFERS_KEY = 'crypto.offers';
/** Paires ouvertes à l'envoi ; absent = aucune (fermé par défaut, en attente de Fondeka). */
const WITHDRAWAL_OFFERS_KEY = 'crypto.offers.withdrawal';

// ── Configuration et paires proposées ──────────────────────────

export function cryptoConfigured(): boolean {
  return !!fondeka.fondekaConfig();
}

function config(): FondekaConfig {
  const cfg = fondeka.fondekaConfig();
  if (!cfg) throw new AppError(503, 'CRYPTO_UNAVAILABLE');
  return cfg;
}

interface OpenOffers {
  deposit: readonly CryptoOfferCode[];
  withdrawal: readonly CryptoOfferCode[];
}

function offerDto(
  code: CryptoOfferCode,
  logos: ReadonlyMap<string, string>,
  open: OpenOffers,
): CryptoOfferDto {
  const [asset = '', network = ''] = code.split(':');
  const n = CRYPTO_NETWORKS[network];
  return {
    code,
    asset,
    assetName: CRYPTO_ASSETS[asset] ?? asset,
    network,
    networkName: n?.name ?? network,
    addressHint: n?.hint ?? '',
    logoUrl: cryptoLogoUrl(asset, logos.get(asset) ?? null),
    deposit: open.deposit.includes(code),
    withdrawal: open.withdrawal.includes(code),
  };
}

// ── Logos des cryptos (console) ────────────────────────────────
// Un logo par crypto (commun à ses réseaux), gardé dans le stockage privé ; sa clé est un
// paramètre « crypto.logo.USDT ». Sans logo, l'espace client affiche une pastille colorée.

const LOGO_PREFIX = 'crypto.logo.';

/** Clés des logos par crypto (une seule requête). */
async function cryptoLogoKeys(): Promise<Map<string, string>> {
  const rows = await prisma().siteSetting.findMany({
    where: { key: { startsWith: LOGO_PREFIX } },
  });
  return new Map(
    rows.flatMap((r) => (r.value ? [[r.key.slice(LOGO_PREFIX.length), r.value] as const] : [])),
  );
}

function assetParam(asset: string): string {
  const a = asset.trim().toUpperCase();
  if (!(a in CRYPTO_ASSETS)) throw AppError.notFound();
  return a;
}

/** Clé du logo d'une crypto (null sans logo), pour la route publique. */
export async function cryptoLogoKey(asset: string): Promise<string | null> {
  const a = asset.trim().toUpperCase();
  if (!(a in CRYPTO_ASSETS)) return null;
  const row = await prisma().siteSetting.findUnique({ where: { key: LOGO_PREFIX + a } });
  return row?.value ?? null;
}

/** Remplace le logo d'une crypto ; l'ancien fichier est supprimé une fois la base à jour. */
export async function setCryptoLogo(
  asset: string,
  contentType: string | undefined,
  body: unknown,
  ctx: RequestContext,
): Promise<CryptoOffersSettingsDto> {
  const a = assetParam(asset);
  const type = validateLogo(contentType, body);
  const before = await cryptoLogoKey(a);
  const key = cryptoLogoStorageKey(a, type);
  await saveFile(key, body as Buffer);
  await prisma().$transaction(async (tx) => {
    await tx.siteSetting.upsert({
      where: { key: LOGO_PREFIX + a },
      create: { key: LOGO_PREFIX + a, value: key, updatedById: ctx.adminId },
      update: { value: key, updatedById: ctx.adminId },
    });
    await recordAudit(tx, ctx, {
      action: 'CRYPTO_LOGO_UPDATED',
      targetType: 'SETTINGS',
      targetId: LOGO_PREFIX + a,
      targetLabel: `Crypto money · ${CRYPTO_ASSETS[a]}`,
      detail: before ? 'Logo remplacé' : 'Logo ajouté',
      before: { logo: before },
      after: { logo: key },
    });
  });
  await removeLogoFile(before);
  return offersSettings();
}

/** Retire le logo d'une crypto : retour à la pastille par défaut. */
export async function removeCryptoLogo(
  asset: string,
  ctx: RequestContext,
): Promise<CryptoOffersSettingsDto> {
  const a = assetParam(asset);
  const before = await cryptoLogoKey(a);
  if (before) {
    await prisma().$transaction(async (tx) => {
      await tx.siteSetting.delete({ where: { key: LOGO_PREFIX + a } });
      await recordAudit(tx, ctx, {
        action: 'CRYPTO_LOGO_UPDATED',
        targetType: 'SETTINGS',
        targetId: LOGO_PREFIX + a,
        targetLabel: `Crypto money · ${CRYPTO_ASSETS[a]}`,
        detail: 'Logo retiré',
        before: { logo: before },
        after: { logo: null },
      });
    });
    await removeLogoFile(before);
  }
  return offersSettings();
}

async function removeLogoFile(key: string | null): Promise<void> {
  if (!key) return;
  try {
    await deleteFile(key);
  } catch (err) {
    logger.warn({ err, key }, 'Ancien logo de crypto non supprimé');
  }
}

async function savedOffers(key: string, fallback: readonly CryptoOfferCode[]) {
  const row = await prisma().siteSetting.findUnique({ where: { key } });
  if (row?.value == null) return [...fallback];
  const saved = row.value.split(',').map((c) => c.trim());
  return CRYPTO_OFFER_CATALOGUE.filter((c) => saved.includes(c));
}

/** Paires ouvertes à la réception (« Recevoir ») et à l'envoi. */
export async function openOffers(): Promise<OpenOffers> {
  const [deposit, withdrawal] = await Promise.all([
    savedOffers(OFFERS_KEY, DEFAULT_CRYPTO_OFFERS),
    savedOffers(WITHDRAWAL_OFFERS_KEY, []),
  ]);
  return { deposit, withdrawal };
}

export async function offersSettings(): Promise<CryptoOffersSettingsDto> {
  const [logos, open] = await Promise.all([cryptoLogoKeys(), openOffers()]);
  return {
    offers: [...open.deposit],
    withdrawalOffers: [...open.withdrawal],
    catalogue: CRYPTO_OFFER_CATALOGUE.map((code) => offerDto(code, logos, open)),
  };
}

function offersText(list: readonly string[]): string {
  return list.length ? list.join(', ') : 'aucune';
}

export async function updateOffers(
  input: CryptoOffersInput,
  ctx: RequestContext,
): Promise<CryptoOffersSettingsDto> {
  const before = await openOffers();
  const deposit = CRYPTO_OFFER_CATALOGUE.filter((c) => input.offers.includes(c));
  const withdrawal = input.withdrawalOffers
    ? CRYPTO_OFFER_CATALOGUE.filter((c) => input.withdrawalOffers!.includes(c))
    : [...before.withdrawal];
  await prisma().$transaction(async (tx) => {
    for (const [key, list] of [
      [OFFERS_KEY, deposit],
      [WITHDRAWAL_OFFERS_KEY, withdrawal],
    ] as const) {
      await tx.siteSetting.upsert({
        where: { key },
        create: { key, value: list.join(','), updatedById: ctx.adminId },
        update: { value: list.join(','), updatedById: ctx.adminId },
      });
    }
    await recordAudit(tx, ctx, {
      action: 'CRYPTO_OFFERS_UPDATED',
      targetType: 'SETTINGS',
      targetId: OFFERS_KEY,
      targetLabel: 'Crypto money',
      detail: `Recevoir : ${offersText(deposit)} · Envoyer : ${offersText(withdrawal)}`,
      before: { offers: before.deposit, withdrawalOffers: before.withdrawal },
      after: { offers: deposit, withdrawalOffers: withdrawal },
    });
  });
  return offersSettings();
}

/** Minimum d'un dépôt dans la devise : 10 $, ou l'équivalent au cours de vente KinPay du dollar. */
async function depositMin(tx: Tx, currency: string): Promise<Prisma.Decimal | null> {
  const min = new Prisma.Decimal(CRYPTO_DEPOSIT_MIN);
  if (currency === CRYPTO_CURRENCY) return min;
  const rate = await mm.cdfRate(tx, CRYPTO_CURRENCY);
  const target = await mm.cdfRate(tx, currency);
  if (!rate || !target) return null;
  return min.times(rate.sell).dividedBy(target.buy).toDecimalPlaces(0, Prisma.Decimal.ROUND_UP);
}

/** Devises possibles pour « Recevoir » : actives, avec leur minimum. */
async function depositCurrencies(): Promise<{ currency: string; min: string | null }[]> {
  const db = prisma();
  const active = await db.currency.findMany({
    where: { code: { in: [...CRYPTO_DEPOSIT_CURRENCIES] }, kind: 'FIAT', isActive: true },
  });
  const codes = CRYPTO_DEPOSIT_CURRENCIES.filter((c) => active.some((a) => a.code === c));
  return Promise.all(
    codes.map(async (currency) => ({
      currency,
      min: (await depositMin(db, currency))?.toFixed() ?? null,
    })),
  );
}

export async function cryptoAvailability(): Promise<CryptoAvailabilityDto> {
  const cfg = fondeka.fondekaConfig();
  const open = cfg ? await openOffers() : { deposit: [], withdrawal: [] };
  const codes = CRYPTO_OFFER_CATALOGUE.filter(
    (c) => open.deposit.includes(c) || open.withdrawal.includes(c),
  );
  const logos = codes.length ? await cryptoLogoKeys() : new Map<string, string>();
  return {
    enabled: codes.length > 0,
    currency: CRYPTO_CURRENCY,
    offers: codes.map((code) => offerDto(code, logos, open)),
    depositCurrencies: open.deposit.length ? await depositCurrencies() : [],
    testMaxAmount: cfg?.maxAmountUsd != null ? String(cfg.maxAmountUsd) : null,
    sandbox: cfg?.sandbox ?? false,
  };
}

/** « Ajouter de l'argent » peut proposer la crypto : au moins une paire ouverte à la réception. */
export async function cryptoDepositOpen(): Promise<boolean> {
  return !!fondeka.fondekaConfig() && (await openOffers()).deposit.length > 0;
}

/** Cryptos proposées aux clients (une fois chacune, dans l'ordre du catalogue). */
async function offeredAssets(): Promise<string[]> {
  if (!fondeka.fondekaConfig()) return [];
  const open = await openOffers();
  return [
    ...new Set(
      CRYPTO_OFFER_CATALOGUE.filter(
        (c) => open.deposit.includes(c) || open.withdrawal.includes(c),
      ).map((code) => code.split(':')[0]!),
    ),
  ];
}

/** Prix indicatifs, en dollars, des cryptos proposées (D50). */
export async function cryptoPrices(): Promise<CryptoPricesDto> {
  const assets = await offeredAssets();
  return {
    currency: CRYPTO_CURRENCY,
    prices: assets.length ? await cryptoUsdPrices(assets) : [],
    provider: CRYPTO_RATE_PROVIDER,
    providerUrl: CRYPTO_RATE_PROVIDER_URL,
  };
}

/** Courbe de prix d'une crypto proposée (D50). */
export async function cryptoChart(q: CryptoChartQuery): Promise<CryptoChartDto> {
  if (!(await offeredAssets()).includes(q.asset)) {
    throw AppError.badRequest('CRYPTO_OFFER_UNAVAILABLE');
  }
  return {
    asset: q.asset,
    range: q.range,
    currency: CRYPTO_CURRENCY,
    points: await cryptoUsdChart(q.asset, q.range),
  };
}

async function checkOffer(
  direction: MobileMoneyDirection,
  asset: string,
  network: string,
): Promise<void> {
  const open = await openOffers();
  const list = direction === 'DEPOSIT' ? open.deposit : open.withdrawal;
  if (!list.includes(`${asset}:${network}` as CryptoOfferCode)) {
    throw AppError.badRequest(unavailableCode(direction));
  }
}

/** Dépôt : 10 $ au moins, ou l'équivalent (minimum Fondeka des factures crypto). */
async function checkMin(
  tx: Tx,
  direction: MobileMoneyDirection,
  currency: string,
  amount: Prisma.Decimal,
): Promise<void> {
  if (direction !== 'DEPOSIT') return;
  const min = await depositMin(tx, currency);
  if (min && amount.lessThan(min)) throw AppError.badRequest('CRYPTO_AMOUNT_TOO_LOW');
}

/** Plafond de test (dollars) : un montant en francs est converti au cours d'achat du dollar. */
async function checkMax(
  tx: Tx,
  cfg: FondekaConfig,
  currency: string,
  amount: Prisma.Decimal,
): Promise<void> {
  if (cfg.maxAmountUsd == null) return;
  let usd = amount;
  if (currency !== CRYPTO_CURRENCY) {
    const [rate, local] = await Promise.all([
      mm.cdfRate(tx, CRYPTO_CURRENCY),
      mm.cdfRate(tx, currency),
    ]);
    if (!rate || !local) throw AppError.conflict('MOBILE_MONEY_TEST_RESTRICTED');
    usd = amount.times(local.sell).dividedBy(rate.buy);
  }
  if (usd.greaterThan(cfg.maxAmountUsd)) throw AppError.conflict('MOBILE_MONEY_TEST_RESTRICTED');
}

// ── Frais et devis ─────────────────────────────────────────────

/** Frais KinPay : grille « Dépôt en crypto » ou « Envoi de crypto » (0 sans plage). */
async function kinpayFee(
  tx: Tx,
  direction: MobileMoneyDirection,
  currency: { code: string; decimals: number },
  amount: Prisma.Decimal,
): Promise<Prisma.Decimal> {
  const fee = await operationFee(
    tx,
    direction === 'DEPOSIT' ? 'CRYPTO_DEPOSIT' : 'CRYPTO_WITHDRAWAL',
    currency,
    amount,
  );
  if (direction === 'DEPOSIT' && fee.greaterThanOrEqualTo(amount)) {
    throw AppError.conflict('FEE_EXCEEDS_AMOUNT');
  }
  return fee;
}

/** Refus ou panne de Fondeka avant l'opération → erreur lisible pour le client. */
/** Paire fermée ou refusée par Fondeka : message propre à l'envoi (pas encore ouvert). */
function unavailableCode(direction: MobileMoneyDirection) {
  return direction === 'WITHDRAWAL' ? 'CRYPTO_WITHDRAWAL_UNAVAILABLE' : 'CRYPTO_OFFER_UNAVAILABLE';
}

function partnerError(err: unknown, direction: MobileMoneyDirection): unknown {
  if (err instanceof fondeka.FondekaUnavailable) {
    logger.warn({ err: err.message }, 'Fondeka injoignable');
    return new AppError(503, 'CRYPTO_UNAVAILABLE');
  }
  if (err instanceof fondeka.FondekaRejected) {
    logger.warn(
      { code: err.code, status: err.status, detail: err.message },
      'Demande refusée par Fondeka',
    );
    if (['CRYPTO_ADDRESS_INVALID', 'INVALID_DESTINATION'].includes(err.code)) {
      return AppError.badRequest('CRYPTO_ADDRESS_INVALID');
    }
    if (/minimum/i.test(err.message)) return AppError.badRequest('CRYPTO_AMOUNT_TOO_LOW');
    if (
      [
        'PAYMENT_METHOD_UNAVAILABLE',
        'CRYPTO_NETWORK_UNAVAILABLE',
        'CRYPTO_NETWORK_NOT_FOUND',
      ].includes(err.code)
    ) {
      return AppError.badRequest(unavailableCode(direction));
    }
    if (/PRICE|MAX_FEE|MAX_GROSS/.test(err.code)) return AppError.conflict('CRYPTO_PRICE_CHANGED');
    return new AppError(503, 'CRYPTO_UNAVAILABLE');
  }
  return err;
}

async function partnerQuote(
  cfg: FondekaConfig,
  direction: MobileMoneyDirection,
  input: fondeka.CryptoPaymentInput,
): Promise<Prisma.Decimal> {
  try {
    return new Prisma.Decimal((await fondeka.quote(cfg, direction, input)).fee);
  } catch (err) {
    throw partnerError(err, direction);
  }
}

/** Frais (Fondeka et KinPay) d'une opération crypto, affichés avant la confirmation. */
export async function cryptoQuote(q: CryptoQuoteQuery): Promise<CryptoQuoteDto> {
  const cfg = config();
  await checkOffer(q.direction, q.asset, q.network);
  const db = prisma();
  const currency = await operationCurrency(
    db,
    q.direction === 'DEPOSIT' ? q.currency : CRYPTO_CURRENCY,
  );
  const amount = toAmount(q.amount, currency.decimals);
  await checkMin(db, q.direction, currency.code, amount);
  const providerFee = await partnerQuote(cfg, q.direction, {
    amount: amount.toFixed(),
    currency: currency.code,
    asset: q.asset,
    network: q.network,
  });
  const fee = await kinpayFee(db, q.direction, currency, amount);
  const deposit = q.direction === 'DEPOSIT';
  return {
    currency: currency.code,
    amount: amount.toFixed(),
    providerFee: providerFee.toFixed(),
    fee: fee.toFixed(),
    accountAmount: (deposit ? amount.minus(fee) : amount.plus(providerFee).plus(fee)).toFixed(),
    payAmount: (deposit ? amount.plus(providerFee) : amount).toFixed(),
  };
}

// ── Demandes ───────────────────────────────────────────────────

function networkName(network: string): string {
  return CRYPTO_NETWORKS[network]?.name ?? network;
}

/** Ajouter de l'argent : facture crypto ; le compte est crédité à la confirmation. */
export async function requestCryptoDeposit(
  input: SpaceCryptoDepositInput & { accountId: string },
  ctx: RequestContext,
): Promise<OperationRow> {
  const cfg = config();
  await checkOffer('DEPOSIT', input.asset, input.network);
  const currency = await operationCurrency(prisma(), input.currency);
  const amount = toAmount(input.amount, currency.decimals);
  await checkMin(prisma(), 'DEPOSIT', currency.code, amount);
  await checkMax(prisma(), cfg, currency.code, amount);
  const already = await mm.existingRequest(input.idempotencyKey, {
    accountId: input.accountId,
    direction: 'DEPOSIT',
    amount,
  });
  if (already) return already;

  const op = await retryOnDeadlock(() =>
    prisma().$transaction(async (tx) => {
      const account = mm.eligibleAccount(
        await tx.account.findUnique({ where: { id: input.accountId } }),
      );
      const fee = await kinpayFee(tx, 'DEPOSIT', currency, amount);
      await mm.depositLimits(tx, account, currency.code, amount, amount.minus(fee));
      const created = await tx.mobileMoneyOperation.create({
        data: {
          direction: 'DEPOSIT',
          method: 'CRYPTO',
          provider: 'FONDEKA',
          accountId: account.id,
          currency: currency.code,
          amount,
          fee,
          network: input.network,
          cryptoCurrency: input.asset,
          idempotencyKey: input.idempotencyKey,
          createdById: ctx.adminId,
        },
      });
      await recordAudit(tx, ctx, {
        action: 'CRYPTO_DEPOSIT_REQUESTED',
        targetType: 'ACCOUNT',
        targetId: account.id,
        targetLabel: accountDisplayName(account),
        detail: [
          mm.moneyText(amount, currency),
          mm.meansLabel(created),
          ...(fee.isZero() ? [] : [`Frais : ${mm.moneyText(fee, currency)}`]),
        ].join(' · '),
        after: { operationId: created.id, amount: amount.toFixed(), fee: fee.toFixed() },
      });
      return created;
    }),
  );
  await submitCrypto(op.id);
  return mm.load(op.id);
}

/** Envoyer : l'argent est réservé tout de suite (frais compris), puis Fondeka paie l'adresse. */
export async function requestCryptoWithdrawal(
  input: Omit<SpaceCryptoWithdrawalInput, 'pin'> & { accountId: string },
  ctx: RequestContext,
): Promise<OperationRow> {
  const cfg = config();
  await checkOffer('WITHDRAWAL', input.asset, input.network);
  const address = input.address.trim();
  if (!cryptoAddressValid(input.network, address)) {
    throw AppError.badRequest('CRYPTO_ADDRESS_INVALID');
  }
  const currency = await operationCurrency(prisma(), CRYPTO_CURRENCY);
  const amount = toAmount(input.amount, currency.decimals);
  await checkMax(prisma(), cfg, currency.code, amount);
  const already = await mm.existingRequest(input.idempotencyKey, {
    accountId: input.accountId,
    direction: 'WITHDRAWAL',
    amount,
  });
  if (already) return already;
  // Frais Fondeka du moment, payés par le client ; l'envoi refusera un prix plus élevé
  const providerFee = await partnerQuote(cfg, 'WITHDRAWAL', {
    amount: amount.toFixed(),
    currency: currency.code,
    asset: input.asset,
    network: input.network,
    address,
  });

  const op = await retryOnDeadlock(() =>
    prisma().$transaction(async (tx) => {
      const account = mm.eligibleAccount(
        await tx.account.findUnique({ where: { id: input.accountId } }),
      );
      const kinpay = await kinpayFee(tx, 'WITHDRAWAL', currency, amount);
      const fee = kinpay.plus(providerFee);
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
          method: 'CRYPTO',
          provider: 'FONDEKA',
          accountId: account.id,
          currency: currency.code,
          amount,
          fee,
          providerFee,
          network: input.network,
          cryptoCurrency: input.asset,
          cryptoAddress: address,
          note: input.note ?? null,
          idempotencyKey: input.idempotencyKey,
          createdById: ctx.adminId,
        },
      });
      // Compte − (montant + frais) ; partenaire + (montant + frais Fondeka) ; frais KinPay
      const legs = [
        { walletId: wallet, amount: amount.plus(fee).negated() },
        { walletId: partnerWallet, amount: amount.plus(providerFee) },
      ];
      if (!kinpay.isZero()) {
        legs.push({
          walletId: await ensureWallet(tx, { internalKind: 'FEES' }, currency.code),
          amount: kinpay,
        });
      }
      const t = await postTransaction(tx, {
        type: 'WITHDRAWAL',
        currency: currency.code,
        amount,
        fee,
        accountId: account.id,
        channel: 'CRYPTO',
        operator: null,
        reason: input.note ?? `Envoi de ${input.asset} (${networkName(input.network)})`,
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
        action: 'CRYPTO_WITHDRAWAL_REQUESTED',
        targetType: 'ACCOUNT',
        targetId: account.id,
        targetLabel: accountDisplayName(account),
        detail: [
          reference(t),
          mm.moneyText(amount, currency),
          `Vers ${mm.meansLabel(created)}`,
          ...(fee.isZero() ? [] : [`Frais : ${mm.moneyText(fee, currency)}`]),
          ...(input.note ? [input.note] : []),
        ].join(' · '),
        after: { operationId: created.id, transactionId: t.id, amount: amount.toFixed() },
      });
      return created;
    }),
  );
  await submitCrypto(op.id);
  return mm.load(op.id);
}

// ── Envoi à Fondeka et suivi ───────────────────────────────────

/** Motif d'échec lisible (code Fondeka), sans détail technique superflu. */
function refusal(code: string | null | undefined, message?: string | null): string {
  const known: Record<string, string> = {
    CRYPTO_INVOICE_EXPIRED: 'Facture expirée : aucun paiement reçu à temps.',
    CRYPTO_ADDRESS_INVALID: 'Adresse refusée par le réseau : vérifiez-la.',
    INVALID_DESTINATION: 'Adresse refusée par le réseau : vérifiez-la.',
    CRYPTO_NETWORK_UNAVAILABLE: 'Réseau momentanément indisponible. Réessayez plus tard.',
    CRYPTO_TRANSFER_REJECTED: 'Envoi refusé par le partenaire.',
    INSUFFICIENT_FUNDS: 'Solde insuffisant chez le partenaire de paiement.',
    PAYMENT_METHOD_UNAVAILABLE: 'Cette crypto ou ce réseau n’est pas ouvert chez le partenaire.',
    BUSINESS_API_LIVE_PAYMENTS_DISABLED: 'Paiements réels désactivés chez le partenaire.',
    PROVIDER_UNAVAILABLE: 'Partenaire momentanément indisponible.',
  };
  const text = (code && known[code]) || message || `Refusé par le partenaire (${code ?? '?'}).`;
  return text.slice(0, 255);
}

/**
 * Envoi de la demande à Fondeka (clé d'idempotence dérivée de l'opération : un nouvel envoi après
 * une coupure ne crée pas de doublon). Refus → échec ; Fondeka injoignable → nouvel essai par la
 * vérification périodique.
 */
export async function submitCrypto(id: string): Promise<void> {
  const cfg = fondeka.fondekaConfig();
  if (!cfg) return;
  const op = await prisma().mobileMoneyOperation.findUniqueOrThrow({ where: { id } });
  if (op.provider !== 'FONDEKA' || op.providerId || op.status !== 'PENDING') return;
  const deposit = op.direction === 'DEPOSIT';
  const input: fondeka.CryptoPaymentInput = {
    amount: op.amount.toFixed(),
    currency: op.currency,
    asset: op.cryptoCurrency ?? '',
    network: op.network ?? '',
    address: deposit ? null : op.cryptoAddress,
    orderReference: op.id,
    maxGrossAmount: deposit ? null : op.amount.plus(op.providerFee ?? 0).toFixed(),
  };
  try {
    const payment = deposit
      ? await fondeka.createCollection(cfg, input, `${op.id}:collection`)
      : await fondeka.createPayout(cfg, input, `${op.id}:payout`);
    await apply(op, payment);
  } catch (err) {
    if (err instanceof fondeka.FondekaRejected) {
      logger.warn({ operationId: id, code: err.code }, 'Opération crypto refusée par Fondeka');
      await mm.settle(
        id,
        { status: 'FAILED', reference: null, fee: null },
        refusal(err.code, err.message),
      );
      return;
    }
    if (err instanceof fondeka.FondekaUnavailable) {
      logger.warn({ operationId: id, err: err.message }, 'Fondeka injoignable, nouvel essai prévu');
      await prisma().mobileMoneyOperation.update({
        where: { id },
        data: { lastCheckedAt: new Date() },
      });
      return;
    }
    throw err;
  }
}

const decimal = (v: number | string) => new Prisma.Decimal(String(v));

/** Enregistre l'état donné par Fondeka (instructions de la facture) puis l'issue, s'il y en a une. */
async function apply(op: MobileMoneyOperation, p: FondekaPayment): Promise<void> {
  const d = p.cryptoDetails;
  await prisma().mobileMoneyOperation.update({
    where: { id: op.id },
    data: {
      providerId: p.fondekaReference,
      lastCheckedAt: new Date(),
      ...(d?.address ? { cryptoAddress: d.address.slice(0, 128) } : {}),
      ...(d?.amountInCrypto != null ? { cryptoAmount: decimal(d.amountInCrypto) } : {}),
      ...(d?.expiresAt ? { expiresAt: new Date(d.expiresAt) } : {}),
      ...(d?.invoiceUrl ? { checkoutUrl: d.invoiceUrl } : {}),
    },
  });
  if (p.status === 'COMPLETED') {
    await mm.settle(op.id, {
      status: 'SUCCESS',
      reference: p.fondekaReference,
      fee: p.fee != null ? String(p.fee) : null,
      settledAmount: op.direction === 'DEPOSIT' && p.amount != null ? String(p.amount) : null,
    });
  } else if (p.status === 'FAILED') {
    await mm.settle(
      op.id,
      { status: 'FAILED', reference: p.fondekaReference, fee: null },
      refusal(p.failureCode, p.failureMessage),
    );
  }
}

/** Revérifie une opération Fondeka en attente (demande non transmise → renvoyée). */
export async function refreshCrypto(op: MobileMoneyOperation, minAgeMs = 0): Promise<void> {
  if (op.status !== 'PENDING' || !fondeka.fondekaConfig()) return;
  if (op.lastCheckedAt && Date.now() - op.lastCheckedAt.getTime() < minAgeMs) return;
  if (!op.providerId) {
    await submitCrypto(op.id);
    return;
  }
  try {
    await apply(op, await fondeka.getPayment(fondeka.fondekaConfig()!, op.providerId));
  } catch (err) {
    if (err instanceof fondeka.FondekaUnavailable || err instanceof fondeka.FondekaRejected) {
      logger.warn({ operationId: op.id, err: err.message }, 'Vérification Fondeka impossible');
      return;
    }
    throw err;
  }
}

/** Notification signée de Fondeka : retrouve l'opération et revérifie son état réel. */
export async function onFondekaEvent(payment: FondekaPayment): Promise<void> {
  if (!payment.fondekaReference) return;
  const op = await prisma().mobileMoneyOperation.findUnique({
    where: { providerId: payment.fondekaReference },
  });
  if (!op || op.provider !== 'FONDEKA') return; // Autre environnement ou autre application
  const cfg = fondeka.fondekaConfig();
  if (!cfg) return;
  try {
    await apply(op, await fondeka.getPayment(cfg, payment.fondekaReference));
  } catch (err) {
    if (!(err instanceof fondeka.FondekaUnavailable)) throw err;
    // Vérification impossible : la notification est signée, son contenu fait foi
    await apply(op, payment);
  }
}

/**
 * Dépôt crypto confirmé (appelé par `settle`, ligne verrouillée) : sous- ou sur-paiement, le compte
 * est crédité du montant réellement reçu, frais KinPay recalculés sur ce montant.
 */
export async function reconcileDeposit(
  tx: Tx,
  op: MobileMoneyOperation,
  settledAmount: string | null,
): Promise<MobileMoneyOperation> {
  if (op.provider !== 'FONDEKA' || !settledAmount) return op;
  const currency = await operationCurrency(tx, op.currency);
  const received = new Prisma.Decimal(settledAmount).toDecimalPlaces(
    currency.decimals,
    Prisma.Decimal.ROUND_DOWN,
  );
  if (received.equals(op.amount) || !received.greaterThan(0)) return op;
  const grid = await operationFee(tx, 'CRYPTO_DEPOSIT', currency, received);
  const fee = Prisma.Decimal.min(grid, received);
  logger.warn(
    { operationId: op.id, invoiced: op.amount.toFixed(), received: received.toFixed() },
    'Dépôt crypto : montant reçu différent de la facture',
  );
  return tx.mobileMoneyOperation.update({
    where: { id: op.id },
    data: { amount: received, fee },
  });
}

// ── Espace client ──────────────────────────────────────────────

export async function spaceCryptoDeposit(
  accountId: string,
  input: SpaceCryptoDepositInput,
  ctx: RequestContext,
): Promise<MobileMoneyOperationDto> {
  return mm.toDto(await requestCryptoDeposit({ ...input, accountId }, { ...ctx, adminId: null }));
}

export async function spaceCryptoWithdrawal(
  accountId: string,
  input: Omit<SpaceCryptoWithdrawalInput, 'pin'>,
  ctx: RequestContext,
): Promise<MobileMoneyOperationDto> {
  return mm.toDto(
    await requestCryptoWithdrawal({ ...input, accountId }, { ...ctx, adminId: null }),
  );
}
