/**
 * Pays du mobile money hors RDC (D47), dans la console : activation, taux « 1 devise du pays → CDF »
 * (historique, comme les devises des portefeuilles) et grilles de frais par pays (dépôt, retrait),
 * montants dans la devise du pays. La RDC garde la grille « Mobile money » des frais (D45).
 */
import type { ExchangeRate, PartnerCountryFee, PartnerCountryFeeTier } from '@prisma/client';
import {
  FOREIGN_AMOUNT_DECIMALS,
  HOME_COUNTRY,
  MOBILE_MONEY_DIRECTION_LABELS,
  PARTNER_COUNTRIES,
  PARTNER_CURRENCY,
  partnerCountry,
} from '../../domain';
import type {
  FeeTierDto,
  MobileMoneyDirection,
  PartnerCountry,
  PartnerCountryDto,
  PartnerCountryFeeDto,
  PartnerCountryFeesInput,
  PartnerCurrencyRateInput,
  UpdatePartnerCountryInput,
} from '../../domain';
import { AppError } from '../../lib/app-error';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { recordAudit } from '../audit/audit.service';
import {
  assertDecimals,
  authorNames,
  describeTiers,
  rate as rateText,
  sameTiers,
} from '../settings/settings.service';

type FeeWithTiers = PartnerCountryFee & { tiers: PartnerCountryFeeTier[] };

function foreignCountry(code: string): PartnerCountry {
  const country = partnerCountry(code.toUpperCase());
  if (!country) throw AppError.notFound();
  if (country.code === HOME_COUNTRY) throw AppError.badRequest('PARTNER_COUNTRY_UNKNOWN');
  return country;
}

function tierDtos(tiers: PartnerCountryFeeTier[]): FeeTierDto[] {
  return [...tiers]
    .sort((a, b) => a.from.comparedTo(b.from))
    .map((t) => ({ from: t.from.toString(), type: t.type, value: t.value.toString() }));
}

/** Monnaie d'une grille de pays (pour les contrôles et les textes du journal). */
function gridCurrency(country: PartnerCountry) {
  return { code: country.currency, symbol: country.currency, decimals: FOREIGN_AMOUNT_DECIMALS };
}

/** Tous les pays du catalogue, RDC d'abord, avec taux, grilles et disponibilité. */
export async function listCountries(): Promise<PartnerCountryDto[]> {
  const db = prisma();
  const [rows, rates, fees] = await Promise.all([
    db.partnerCountry.findMany(),
    db.exchangeRate.findMany({
      where: { quote: PARTNER_CURRENCY },
      orderBy: { createdAt: 'desc' },
    }),
    db.partnerCountryFee.findMany({ orderBy: { updatedAt: 'desc' }, include: { tiers: true } }),
  ]);
  const active = new Map(rows.map((r) => [r.code, r.isActive]));
  const latestRate = new Map<string, ExchangeRate>();
  for (const r of rates) if (!latestRate.has(r.base)) latestRate.set(r.base, r);
  const latestFee = new Map<string, FeeWithTiers>();
  for (const f of fees) {
    const key = `${f.country}:${f.direction}`;
    if (!latestFee.has(key)) latestFee.set(key, f);
  }
  const names = await authorNames(
    db,
    [...latestFee.values()].map((f) => f.updatedById),
  );
  const feeDto = (code: string, direction: MobileMoneyDirection): PartnerCountryFeeDto | null => {
    const f = latestFee.get(`${code}:${direction}`);
    return f
      ? {
          tiers: tierDtos(f.tiers),
          updatedAt: f.updatedAt.toISOString(),
          updatedBy: f.updatedById ? (names.get(f.updatedById) ?? null) : null,
        }
      : null;
  };
  const sorted = [
    ...PARTNER_COUNTRIES.filter((c) => c.code === HOME_COUNTRY),
    ...PARTNER_COUNTRIES.filter((c) => c.code !== HOME_COUNTRY).sort((a, b) =>
      a.name.localeCompare(b.name, 'fr'),
    ),
  ];
  return sorted.map((c) => {
    const home = c.code === HOME_COUNTRY;
    const r = home ? undefined : latestRate.get(c.currency);
    const isActive = home || (active.get(c.code) ?? false);
    return {
      code: c.code,
      name: c.name,
      currency: c.currency,
      dialCode: c.dialCode,
      networks: c.networks.map((n) => ({ ...n })),
      home,
      isActive,
      rate: r
        ? { buy: r.buy.toString(), sell: r.sell.toString(), updatedAt: r.createdAt.toISOString() }
        : null,
      fees: home
        ? { DEPOSIT: null, WITHDRAWAL: null }
        : { DEPOSIT: feeDto(c.code, 'DEPOSIT'), WITHDRAWAL: feeDto(c.code, 'WITHDRAWAL') },
      available: home || (isActive && !!r),
    };
  });
}

/** Active ou désactive un pays pour les clients (la RDC ne se désactive pas ici). */
export async function updateCountry(
  code: string,
  input: UpdatePartnerCountryInput,
  ctx: RequestContext,
): Promise<void> {
  const country = foreignCountry(code);
  await prisma().$transaction(async (tx) => {
    const before = await tx.partnerCountry.findUnique({ where: { code: country.code } });
    if (before?.isActive === input.isActive) return;
    await tx.partnerCountry.upsert({
      where: { code: country.code },
      create: { code: country.code, isActive: input.isActive, updatedById: ctx.adminId },
      update: { isActive: input.isActive, updatedById: ctx.adminId },
    });
    await recordAudit(tx, ctx, {
      action: 'PARTNER_COUNTRY_UPDATED',
      targetType: 'PARTNER_COUNTRY',
      targetId: country.code,
      targetLabel: country.name,
      detail: input.isActive ? 'Pays activé pour le mobile money' : 'Pays désactivé',
      before: { isActive: before?.isActive ?? false },
      after: { isActive: input.isActive },
    });
  });
}

/** Nouvelle version de la grille de frais d'un pays (dépôt ou retrait), si elle a changé. */
export async function updateCountryFees(
  code: string,
  input: PartnerCountryFeesInput,
  ctx: RequestContext,
): Promise<boolean> {
  const country = foreignCountry(code);
  const grid = gridCurrency(country);
  assertDecimals(
    grid,
    input.tiers.flatMap((t) => [t.from, t.type === 'FIXED' ? t.value : null]),
  );
  return prisma().$transaction(async (tx) => {
    const current = await tx.partnerCountryFee.findFirst({
      where: { country: country.code, direction: input.direction },
      orderBy: { updatedAt: 'desc' },
      include: { tiers: true },
    });
    const previous = current ? tierDtos(current.tiers) : [];
    const next: FeeTierDto[] = input.tiers.map((t) => ({
      from: t.from,
      type: t.type,
      value: t.value,
    }));
    if (sameTiers(previous, next)) return false;
    await tx.partnerCountryFee.create({
      data: {
        country: country.code,
        direction: input.direction,
        updatedById: ctx.adminId,
        tiers: { create: next.map((t) => ({ from: t.from, type: t.type, value: t.value })) },
      },
    });
    await recordAudit(tx, ctx, {
      action: 'FEES_UPDATED',
      targetType: 'PARTNER_COUNTRY',
      targetId: `${country.code}:${input.direction}`,
      targetLabel: `Mobile money ${country.name} : ${MOBILE_MONEY_DIRECTION_LABELS[input.direction].toLowerCase()} (${country.currency})`,
      detail: `${describeTiers(previous, grid)} → ${describeTiers(next, grid)}`,
      before: { tiers: previous.map(({ from, type, value }) => ({ from, type, value })) },
      after: { tiers: next.map(({ from, type, value }) => ({ from, type, value })) },
    });
    return true;
  });
}

/**
 * Nouveau taux « 1 devise du pays → CDF » (une ligne de plus dans l'historique, D4). Une devise
 * partagée par plusieurs pays (XOF, XAF) n'a qu'un taux.
 */
export async function setCurrencyRate(
  code: string,
  input: PartnerCurrencyRateInput,
  ctx: RequestContext,
): Promise<void> {
  const base = code.toUpperCase();
  if (!PARTNER_COUNTRIES.some((c) => c.code !== HOME_COUNTRY && c.currency === base)) {
    throw AppError.notFound();
  }
  await prisma().$transaction(async (tx) => {
    const previous = await tx.exchangeRate.findFirst({
      where: { base, quote: PARTNER_CURRENCY },
      orderBy: { createdAt: 'desc' },
    });
    if (previous && previous.buy.equals(input.buy) && previous.sell.equals(input.sell)) return;
    const created = await tx.exchangeRate.create({
      data: {
        base,
        quote: PARTNER_CURRENCY,
        buy: input.buy,
        sell: input.sell,
        source: 'MANUAL',
        createdById: ctx.adminId,
      },
    });
    await recordAudit(tx, ctx, {
      action: 'EXCHANGE_RATE_UPDATED',
      targetType: 'EXCHANGE_RATE',
      targetId: created.id,
      targetLabel: `1 ${base} → ${PARTNER_CURRENCY}`,
      detail: `Achat : ${previous ? rateText(previous.buy.toString()) : '—'} → ${rateText(
        input.buy,
      )} · Vente : ${previous ? rateText(previous.sell.toString()) : '—'} → ${rateText(input.sell)}`,
      before: previous
        ? { buy: previous.buy.toString(), sell: previous.sell.toString() }
        : undefined,
      after: { buy: created.buy.toString(), sell: created.sell.toString() },
    });
  });
}
