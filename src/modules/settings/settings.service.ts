import { Prisma } from '@prisma/client';
import type { Currency, ExchangeRate, Fee, FeeTier, KycLevelLimit } from '@prisma/client';
import {
  EDITABLE_FEE_PAYERS,
  FEE_PAYER_LABELS,
  CURRENCY_KIND_LABELS,
  DEFAULT_CURRENCY,
  DEFAULT_FEE_PAYER,
  FEE_OPERATIONS,
  FEE_OPERATION_LABELS,
  KYC_LEVELS,
  formatMoney,
  formatNumber,
  fullName,
  permissionKey,
} from '../../domain';
import type {
  CreateCurrencyInput,
  CreateExchangeRateInput,
  CurrencyCode,
  CurrencyDetailDto,
  CurrencyDto,
  ExchangeRateDto,
  FeeDto,
  FeeOperation,
  FeeTierDto,
  KycLevel,
  KycLimitDto,
  MarketRateDto,
  ModuleDto,
  SettingsResponse,
  UpdateCurrencyInput,
  UpdateFeesInput,
  UpdateLimitsInput,
} from '../../domain';
import { AppError } from '../../lib/app-error';
import { logoStorageKey, logoUrl, validateLogo } from '../../lib/currency-logo';
import { logger } from '../../lib/logger';
import { cryptoMarketRate, marketRate } from '../../lib/market-rates';
import { prisma } from '../../lib/prisma';
import type { Tx } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { deleteFile, saveFile } from '../../lib/storage';
import type { AuthenticatedAdmin } from '../../types/express';
import { recordAudit } from '../audit/audit.service';

/** Taux affiché et modifié dans la console : 1 USD → CDF. */
/** Taux affiché par GET /admin/settings (historique de D24) ; chaque devise a le sien (D28). */
const RATE_BASE: CurrencyCode = 'USD';
const RATE_QUOTE: CurrencyCode = DEFAULT_CURRENCY;
const RATE_HISTORY_SIZE = 10;

type Db = ReturnType<typeof prisma> | Tx;

// ── Conversions ───────────────────────────────────────────────

const dec = (v: Prisma.Decimal | null): string | null => (v === null ? null : v.toString());

/** Égalité de deux montants (chaînes décimales ou null) : « 2500 » = « 2500.00 ». */
function sameAmount(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return new Prisma.Decimal(a).equals(b);
}

/** Devise d'une grille (frais, plafonds) : symbole et décimales pour le journal et les contrôles. */
export interface GridCurrency {
  code: CurrencyCode;
  symbol: string;
  decimals: number;
}

const money = (v: string | null, c: GridCurrency) =>
  v === null ? '—' : formatMoney(v, c.code, c.symbol, c.decimals);

/** Nombre de décimales d'une chaîne décimale : « 0.00012 » → 5 (les zéros finaux ne comptent pas). */
function fractionDigits(value: string): number {
  const fraction = value.split('.')[1] ?? '';
  return fraction.replace(/0+$/, '').length;
}

/** Refuse un montant plus précis que la devise (2 décimales pour CDF, 8 pour BTC ; D31). */
export function assertDecimals(c: GridCurrency, values: (string | null)[]): void {
  if (values.some((v) => v !== null && fractionDigits(v) > c.decimals)) {
    const limit =
      c.decimals === 0
        ? 'pas de décimales'
        : `${c.decimals} décimale${c.decimals > 1 ? 's' : ''} au plus`;
    throw AppError.badRequest('CURRENCY_DECIMALS', `${c.code} : ${limit}.`);
  }
}
const percent = (v: string | null) => (v === null ? '—' : `${formatNumber(Number(v))} %`);
export const rate = (v: string) =>
  new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 6 }).format(Number(v));

/** « Fixe : — → 500 FC · Minimum : 0 FC → 100 FC » (seulement les champs modifiés). */
function describeChanges(
  fields: {
    label: string;
    before: string | null;
    after: string | null;
    show: (v: string | null) => string;
  }[],
): string {
  return fields
    .filter((f) => !sameAmount(f.before, f.after))
    .map((f) => `${f.label} : ${f.show(f.before)} → ${f.show(f.after)}`)
    .join(' · ');
}

/** Noms des auteurs des modifications (les tables de paramètres ne gardent que l'identifiant). */
export async function authorNames(db: Db, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (unique.length === 0) return new Map();
  const admins = await db.admin.findMany({
    where: { id: { in: unique } },
    select: { id: true, firstName: true, lastName: true },
  });
  return new Map(admins.map((a) => [a.id, fullName(a.firstName, a.lastName)]));
}

/** Dernière version de chaque ligne de frais (D4 : une ligne par modification). */
type FeeWithTiers = Fee & { tiers: FeeTier[] };

async function currentFees(db: Db, currency?: CurrencyCode): Promise<FeeWithTiers[]> {
  const rows = await db.fee.findMany({
    where: { currency },
    orderBy: [{ updatedAt: 'desc' }],
    include: { tiers: { orderBy: { from: 'asc' } } },
  });
  const latest = new Map<string, FeeWithTiers>();
  for (const row of rows) {
    const key = `${row.operation}:${row.currency}`;
    if (!latest.has(key)) latest.set(key, row);
  }
  return [...latest.values()];
}

/** Devise active (sinon 404 ou CURRENCY_INACTIVE), avec son symbole et ses décimales. */
async function activeCurrency(db: Db, code: CurrencyCode): Promise<GridCurrency> {
  const currency = await db.currency.findUnique({ where: { code } });
  if (!currency) throw AppError.notFound();
  if (!currency.isActive) throw AppError.conflict('CURRENCY_INACTIVE');
  return { code: currency.code, symbol: currency.symbol, decimals: currency.decimals };
}

type AuthorOf = (id: string | null) => string | null;

function toRateDto(r: ExchangeRate, by: AuthorOf): ExchangeRateDto {
  return {
    base: r.base,
    quote: r.quote,
    buy: r.buy.toString(),
    sell: r.sell.toString(),
    source: r.source,
    createdAt: r.createdAt.toISOString(),
    createdBy: by(r.createdById),
  };
}

const OPERATION_ORDER = Object.keys(FEE_OPERATION_LABELS);

function toTierDtos(tiers: FeeTier[]): FeeTierDto[] {
  return [...tiers]
    .sort((a, b) => a.from.comparedTo(b.from))
    .map((t) => ({ from: t.from.toString(), type: t.type, value: t.value.toString() }));
}

function toFeeDto(f: FeeWithTiers, by: AuthorOf): FeeDto {
  return {
    operation: f.operation,
    currency: f.currency,
    tiers: toTierDtos(f.tiers),
    payer: f.payer,
    updatedAt: f.updatedAt.toISOString(),
    updatedBy: by(f.updatedById),
  };
}

function toLimitDto(l: KycLevelLimit, by: AuthorOf): KycLimitDto {
  return {
    level: l.level as KycLevel,
    currency: l.currency,
    perTransaction: dec(l.perTransaction),
    perDay: dec(l.perDay),
    maxBalance: dec(l.maxBalance),
    updatedAt: l.updatedAt.toISOString(),
    updatedBy: by(l.updatedById),
  };
}

export function toCurrencyDto(c: Currency): CurrencyDto {
  return {
    code: c.code,
    kind: c.kind,
    name: c.name,
    symbol: c.symbol,
    decimals: c.decimals,
    logoUrl: logoUrl(c.code, c.logoKey),
    isDefault: c.isDefault,
    isActive: c.isActive,
  };
}

// ── Lecture ───────────────────────────────────────────────────

export async function getSettings(actor: AuthenticatedAdmin): Promise<SettingsResponse> {
  const db = prisma();
  const can = (screen: 'CURRENCIES' | 'FEES' | 'MODULES') =>
    actor.permissions.has(permissionKey(screen, 'VIEW'));

  const [currencies, rates, fees, limits, modules] = await Promise.all([
    can('CURRENCIES')
      ? db.currency.findMany({
          orderBy: [{ isDefault: 'desc' }, { kind: 'asc' }, { code: 'asc' }],
        })
      : null,
    can('CURRENCIES')
      ? db.exchangeRate.findMany({
          where: { base: RATE_BASE, quote: RATE_QUOTE },
          orderBy: { createdAt: 'desc' },
          take: RATE_HISTORY_SIZE,
        })
      : null,
    can('FEES') ? currentFees(db) : null,
    can('FEES')
      ? db.kycLevelLimit.findMany({ orderBy: [{ currency: 'asc' }, { level: 'asc' }] })
      : null,
    can('MODULES') ? db.module.findMany({ orderBy: [{ phase: 'asc' }, { name: 'asc' }] }) : null,
  ]);

  const names = await authorNames(db, [
    ...(rates ?? []).map((r) => r.createdById),
    ...(fees ?? []).map((f) => f.updatedById),
    ...(limits ?? []).map((l) => l.updatedById),
    ...(modules ?? []).map((m) => m.updatedById),
  ]);
  const by: AuthorOf = (id) => (id ? (names.get(id) ?? null) : null);
  const rateDtos = (rates ?? []).map((r) => toRateDto(r, by));

  return {
    currencies: currencies?.map(toCurrencyDto) ?? null,
    exchangeRate: rates ? { current: rateDtos[0] ?? null, history: rateDtos } : null,
    fees:
      fees
        ?.sort(
          (a, b) =>
            a.currency.localeCompare(b.currency) ||
            OPERATION_ORDER.indexOf(a.operation) - OPERATION_ORDER.indexOf(b.operation),
        )
        .map((f) => toFeeDto(f, by)) ?? null,
    limits: limits?.map((l) => toLimitDto(l, by)) ?? null,
    modules:
      modules?.map((m): ModuleDto => ({
        key: m.key,
        name: m.name,
        phase: m.phase,
        enabled: m.enabled,
        updatedAt: m.updatedAt.toISOString(),
        updatedBy: by(m.updatedById),
      })) ?? null,
  };
}

/** Une devise avec son taux vers CDF (et son historique), ses frais et ses plafonds KYC (D28). */
export async function getCurrencyDetail(
  code: CurrencyCode,
  actor: AuthenticatedAdmin,
): Promise<CurrencyDetailDto> {
  const db = prisma();
  const currency = await db.currency.findUnique({ where: { code } });
  if (!currency) throw AppError.notFound();
  const isReference = currency.isDefault;
  const canFees = actor.permissions.has(permissionKey('FEES', 'VIEW'));

  const [rates, fees, limits] = await Promise.all([
    isReference
      ? null
      : db.exchangeRate.findMany({
          where: { base: code, quote: DEFAULT_CURRENCY },
          orderBy: { createdAt: 'desc' },
          take: RATE_HISTORY_SIZE,
        }),
    canFees ? currentFees(db, code) : null,
    canFees
      ? db.kycLevelLimit.findMany({ where: { currency: code }, orderBy: { level: 'asc' } })
      : null,
  ]);
  const names = await authorNames(db, [
    ...(rates ?? []).map((r) => r.createdById),
    ...(fees ?? []).map((f) => f.updatedById),
    ...(limits ?? []).map((l) => l.updatedById),
  ]);
  const by: AuthorOf = (id) => (id ? (names.get(id) ?? null) : null);
  const history = (rates ?? []).map((r) => toRateDto(r, by));

  return {
    currency: toCurrencyDto(currency),
    isReference,
    rate: rates ? { current: history[0] ?? null, history } : null,
    fees:
      fees
        ?.sort(
          (a, b) => OPERATION_ORDER.indexOf(a.operation) - OPERATION_ORDER.indexOf(b.operation),
        )
        .map((f) => toFeeDto(f, by)) ?? null,
    limits: limits?.map((l) => toLimitDto(l, by)) ?? null,
  };
}

/** Taux du marché 1 code → CDF : ExchangeRate-API pour une monnaie (D28), CoinGecko pour une crypto (D31). */
export async function getMarketRate(code: CurrencyCode): Promise<MarketRateDto> {
  const currency = await prisma().currency.findUnique({ where: { code } });
  if (!currency) throw AppError.notFound();
  if (currency.isDefault) throw AppError.badRequest('REFERENCE_CURRENCY_RATE');
  return currency.kind === 'CRYPTO'
    ? cryptoMarketRate(code, DEFAULT_CURRENCY)
    : marketRate(code, DEFAULT_CURRENCY);
}

// ── Devises ───────────────────────────────────────────────────

/**
 * Ajoute une monnaie ou une crypto (D25, D31), active d'emblée, avec sa grille de frais et ses
 * plafonds KYC vides (« à définir »). Type, code et décimales ne changent plus ensuite.
 */
export async function createCurrency(
  input: CreateCurrencyInput,
  ctx: RequestContext,
): Promise<void> {
  await prisma().$transaction(async (tx) => {
    if (await tx.currency.findUnique({ where: { code: input.code } })) {
      throw AppError.conflict('CURRENCY_CODE_TAKEN');
    }
    await tx.currency.create({
      data: {
        code: input.code,
        kind: input.kind,
        name: input.name,
        symbol: input.symbol,
        decimals: input.decimals,
        isActive: true,
      },
    });
    await tx.fee.createMany({
      data: FEE_OPERATIONS.map((operation) => ({
        operation,
        currency: input.code,
        payer: DEFAULT_FEE_PAYER[operation],
        updatedById: ctx.adminId,
      })),
    });
    await tx.kycLevelLimit.createMany({
      data: KYC_LEVELS.map((level) => ({ level, currency: input.code, updatedById: ctx.adminId })),
    });
    await recordAudit(tx, ctx, {
      action: 'CURRENCY_CREATED',
      targetType: 'CURRENCY',
      targetId: input.code,
      targetLabel: `${input.code} · ${input.name}`,
      detail: `${CURRENCY_KIND_LABELS[input.kind]} · symbole : ${input.symbol} · ${input.decimals} décimale${
        input.decimals > 1 ? 's' : ''
      } · frais et plafonds à définir`,
      after: {
        code: input.code,
        kind: input.kind,
        name: input.name,
        symbol: input.symbol,
        decimals: input.decimals,
        isActive: true,
      },
    });
  });
}

/**
 * Modifie le nom, le symbole ou l'état d'une devise. Le code ne change jamais ;
 * la devise par défaut (CDF) reste toujours active. Aucune devise n'est supprimée (D25).
 */
export async function updateCurrency(
  code: CurrencyCode,
  input: UpdateCurrencyInput,
  ctx: RequestContext,
): Promise<void> {
  await prisma().$transaction(async (tx) => {
    const currency = await tx.currency.findUnique({ where: { code } });
    if (!currency) throw AppError.notFound();

    const name = input.name ?? currency.name;
    const symbol = input.symbol ?? currency.symbol;
    const identityChanged = name !== currency.name || symbol !== currency.symbol;
    const toggled = input.isActive !== undefined && input.isActive !== currency.isActive;
    if (toggled && currency.isDefault && input.isActive === false) {
      throw AppError.conflict('DEFAULT_CURRENCY_REQUIRED');
    }
    if (!identityChanged && !toggled) return;

    await tx.currency.update({
      where: { code },
      data: { name, symbol, isActive: toggled ? input.isActive : undefined },
    });
    const targetLabel = `${code} · ${name}`;
    if (identityChanged) {
      const parts = [
        name !== currency.name ? `Nom : ${currency.name} → ${name}` : null,
        symbol !== currency.symbol ? `Symbole : ${currency.symbol} → ${symbol}` : null,
      ].filter(Boolean);
      await recordAudit(tx, ctx, {
        action: 'CURRENCY_UPDATED',
        targetType: 'CURRENCY',
        targetId: code,
        targetLabel,
        detail: parts.join(' · '),
        before: { name: currency.name, symbol: currency.symbol },
        after: { name, symbol },
      });
    }
    if (toggled) {
      await recordAudit(tx, ctx, {
        action: 'CURRENCY_TOGGLED',
        targetType: 'CURRENCY',
        targetId: code,
        targetLabel,
        detail: input.isActive ? 'Devise activée' : 'Devise désactivée',
        before: { isActive: currency.isActive },
        after: { isActive: input.isActive },
      });
    }
  });
}

// ── Logo ──────────────────────────────────────────────────────

/** Remplace le logo d'une devise (D31) ; l'ancien fichier est supprimé une fois la base à jour. */
export async function setCurrencyLogo(
  code: CurrencyCode,
  contentType: string | undefined,
  body: unknown,
  ctx: RequestContext,
): Promise<CurrencyDto> {
  const type = validateLogo(contentType, body);
  const currency = await prisma().currency.findUnique({ where: { code } });
  if (!currency) throw AppError.notFound();
  const key = logoStorageKey(code, type);
  await saveFile(key, body as Buffer);
  const updated = await prisma().$transaction(async (tx) => {
    const saved = await tx.currency.update({ where: { code }, data: { logoKey: key } });
    await recordAudit(tx, ctx, {
      action: 'CURRENCY_UPDATED',
      targetType: 'CURRENCY',
      targetId: code,
      targetLabel: `${code} · ${currency.name}`,
      detail: currency.logoKey ? 'Logo remplacé' : 'Logo ajouté',
      before: { logo: currency.logoKey },
      after: { logo: key },
    });
    return saved;
  });
  await removeLogoFile(currency.logoKey);
  return toCurrencyDto(updated);
}

export async function removeCurrencyLogo(code: CurrencyCode, ctx: RequestContext): Promise<void> {
  const currency = await prisma().currency.findUnique({ where: { code } });
  if (!currency) throw AppError.notFound();
  if (!currency.logoKey) return;
  await prisma().$transaction(async (tx) => {
    await tx.currency.update({ where: { code }, data: { logoKey: null } });
    await recordAudit(tx, ctx, {
      action: 'CURRENCY_UPDATED',
      targetType: 'CURRENCY',
      targetId: code,
      targetLabel: `${code} · ${currency.name}`,
      detail: 'Logo retiré',
      before: { logo: currency.logoKey },
      after: { logo: null },
    });
  });
  await removeLogoFile(currency.logoKey);
}

async function removeLogoFile(key: string | null): Promise<void> {
  if (!key) return;
  try {
    await deleteFile(key);
  } catch (err) {
    logger.warn({ err, key }, 'Ancien logo non supprimé');
  }
}

/** Clé du logo d'une devise (null s'il n'y en a pas), pour la route publique. */
export async function currencyLogoKey(code: CurrencyCode): Promise<string | null> {
  const currency = await prisma().currency.findUnique({
    where: { code },
    select: { logoKey: true },
  });
  return currency?.logoKey ?? null;
}

// ── Taux de change ────────────────────────────────────────────

/**
 * Nouveau taux « 1 base → CDF » : une ligne de plus dans l'historique (D4), jamais de modification.
 * La devise de référence n'a pas de taux ; une devise désactivée ne se modifie pas.
 */
export async function createExchangeRate(
  input: CreateExchangeRateInput,
  ctx: RequestContext,
): Promise<void> {
  const base = input.base;
  const quote = DEFAULT_CURRENCY;
  await prisma().$transaction(async (tx) => {
    const currency = await tx.currency.findUnique({ where: { code: base } });
    if (!currency) throw AppError.notFound();
    if (currency.isDefault) throw AppError.badRequest('REFERENCE_CURRENCY_RATE');
    if (!currency.isActive) throw AppError.conflict('CURRENCY_INACTIVE');

    const previous = await tx.exchangeRate.findFirst({
      where: { base, quote },
      orderBy: { createdAt: 'desc' },
    });
    if (
      previous &&
      previous.source === input.source &&
      previous.buy.equals(input.buy) &&
      previous.sell.equals(input.sell)
    ) {
      return; // rien n'a changé
    }
    const created = await tx.exchangeRate.create({
      data: {
        base,
        quote,
        buy: input.buy,
        sell: input.sell,
        source: input.source,
        createdById: ctx.adminId,
      },
    });
    const before = previous
      ? { buy: previous.buy.toString(), sell: previous.sell.toString() }
      : null;
    const after = { buy: created.buy.toString(), sell: created.sell.toString() };
    await recordAudit(tx, ctx, {
      action: 'EXCHANGE_RATE_UPDATED',
      targetType: 'EXCHANGE_RATE',
      targetId: created.id,
      targetLabel: `1 ${base} → ${quote}`,
      detail: `Achat : ${before ? rate(before.buy) : '—'} → ${rate(after.buy)} · Vente : ${
        before ? rate(before.sell) : '—'
      } → ${rate(after.sell)}${input.source === 'API' ? ' · taux du marché' : ''}`,
      before: before ?? undefined,
      after,
    });
  });
}

// ── Frais ─────────────────────────────────────────────────────

/** Plages identiques (seuil, type, valeur) ? « 500 » = « 500.00 ». */
export function sameTiers(a: FeeTierDto[], b: FeeTierDto[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (t, i) =>
        t.type === b[i]!.type && sameAmount(t.from, b[i]!.from) && sameAmount(t.value, b[i]!.value),
    )
  );
}

/** « 0 : 500 FC · dès 10 000 FC : 1,5 % », ou « à définir ». */
export function describeTiers(tiers: FeeTierDto[], c: GridCurrency): string {
  if (tiers.length === 0) return 'à définir';
  return tiers
    .map((t) => {
      const start = Number(t.from) === 0 ? '0' : `dès ${money(t.from, c)}`;
      const value = t.type === 'PERCENT' ? percent(t.value) : money(t.value, c);
      return `${start} : ${value}`;
    })
    .join(' · ');
}

/**
 * Enregistre les plages de frais d'une devise (D29) : chaque opération modifiée crée une nouvelle
 * version (D4) avec ses plages, et une entrée au journal d'audit. Renvoie le nombre d'opérations modifiées.
 */
export async function updateFees(input: UpdateFeesInput, ctx: RequestContext): Promise<number> {
  const { currency } = input;
  return prisma().$transaction(async (tx) => {
    const grid = await activeCurrency(tx, currency);
    assertDecimals(
      grid,
      input.fees.flatMap((row) =>
        row.tiers.flatMap((t) => [t.from, t.type === 'FIXED' ? t.value : null]),
      ),
    );
    const current = new Map((await currentFees(tx, currency)).map((f) => [f.operation, f]));
    let changed = 0;
    for (const row of input.fees) {
      const before = current.get(row.operation);
      if (!before) throw AppError.notFound();
      const previous = toTierDtos(before.tiers);
      const next: FeeTierDto[] = row.tiers.map((t) => ({
        from: t.from,
        type: t.type,
        value: t.value,
      }));
      const op = row.operation as FeeOperation;
      const payer = row.payer ?? before.payer;
      if (payer !== before.payer && !EDITABLE_FEE_PAYERS[op]?.includes(payer)) {
        throw AppError.badRequest('FEE_PAYER_LOCKED');
      }
      const payerChanged = payer !== before.payer;
      if (sameTiers(previous, next) && !payerChanged) continue;
      changed += 1;
      await tx.fee.create({
        data: {
          operation: row.operation,
          currency,
          payer,
          updatedById: ctx.adminId,
          tiers: { create: next.map((t) => ({ from: t.from, type: t.type, value: t.value })) },
        },
      });
      await recordAudit(tx, ctx, {
        action: 'FEES_UPDATED',
        targetType: 'FEE',
        targetId: `${row.operation}:${currency}`,
        targetLabel: `${FEE_OPERATION_LABELS[row.operation as FeeOperation]} (${currency})`,
        detail: [
          sameTiers(previous, next)
            ? null
            : `${describeTiers(previous, grid)} → ${describeTiers(next, grid)}`,
          payerChanged
            ? `Payé par : ${FEE_PAYER_LABELS[before.payer]} → ${FEE_PAYER_LABELS[payer]}`
            : null,
        ]
          .filter(Boolean)
          .join(' · '),
        before: {
          payer: before.payer,
          tiers: previous.map(({ from, type, value }) => ({ from, type, value })),
        },
        after: { payer, tiers: next.map(({ from, type, value }) => ({ from, type, value })) },
      });
    }
    return changed;
  });
}

// ── Plafonds KYC ──────────────────────────────────────────────

/** Enregistre les plafonds KYC d'une devise (une ligne par niveau). Renvoie le nombre de niveaux modifiés. */
export async function updateLimits(input: UpdateLimitsInput, ctx: RequestContext): Promise<number> {
  const { currency } = input;
  return prisma().$transaction(async (tx) => {
    const grid = await activeCurrency(tx, currency);
    assertDecimals(
      grid,
      input.limits.flatMap((l) => [l.perTransaction, l.perDay, l.maxBalance]),
    );
    const rows = await tx.kycLevelLimit.findMany({ where: { currency } });
    const current = new Map<number, KycLevelLimit>(rows.map((l) => [l.level, l]));
    let changed = 0;
    for (const row of input.limits) {
      const before = current.get(row.level);
      const previous = {
        perTransaction: dec(before?.perTransaction ?? null),
        perDay: dec(before?.perDay ?? null),
        maxBalance: dec(before?.maxBalance ?? null),
      };
      const show = (v: string | null) => money(v, grid);
      const detail = describeChanges([
        {
          label: 'Par transaction',
          before: previous.perTransaction,
          after: row.perTransaction,
          show,
        },
        { label: 'Par jour', before: previous.perDay, after: row.perDay, show },
        { label: 'Solde maximum', before: previous.maxBalance, after: row.maxBalance, show },
      ]);
      if (!detail) continue;
      changed += 1;
      const data = {
        perTransaction: row.perTransaction,
        perDay: row.perDay,
        maxBalance: row.maxBalance,
        updatedById: ctx.adminId,
      };
      await tx.kycLevelLimit.upsert({
        where: { level_currency: { level: row.level, currency } },
        update: data,
        create: { level: row.level, currency, ...data },
      });
      await recordAudit(tx, ctx, {
        action: 'LIMITS_UPDATED',
        targetType: 'KYC_LIMIT',
        targetId: `${row.level}:${currency}`,
        targetLabel: `Niveau ${row.level} (${currency})`,
        detail,
        before: previous,
        after: {
          perTransaction: row.perTransaction,
          perDay: row.perDay,
          maxBalance: row.maxBalance,
        },
      });
    }
    return changed;
  });
}

// ── Modules ───────────────────────────────────────────────────

export async function setModuleEnabled(
  key: string,
  enabled: boolean,
  ctx: RequestContext,
): Promise<void> {
  await prisma().$transaction(async (tx) => {
    const mod = await tx.module.findUnique({ where: { key } });
    if (!mod) throw AppError.notFound();
    if (mod.enabled === enabled) return;
    await tx.module.update({ where: { key }, data: { enabled, updatedById: ctx.adminId } });
    await recordAudit(tx, ctx, {
      action: 'MODULE_TOGGLED',
      targetType: 'MODULE',
      targetId: key,
      targetLabel: mod.name,
      detail: enabled ? 'Module activé' : 'Module désactivé',
      before: { enabled: mod.enabled },
      after: { enabled },
    });
  });
}
