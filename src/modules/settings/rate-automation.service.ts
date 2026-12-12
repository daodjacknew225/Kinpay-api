import { Prisma } from '@prisma/client';
import { DEFAULT_CURRENCY, HOME_COUNTRY, PARTNER_COUNTRIES } from '../../domain';
import type { RateAutomationDto, RateAutomationInput } from '../../domain';
import { AppError } from '../../lib/app-error';
import { logger } from '../../lib/logger';
import { marketRatesInto } from '../../lib/market-rates';
import { prisma } from '../../lib/prisma';
import type { RequestContext } from '../../lib/request';
import { recordAudit } from '../audit/audit.service';
import { rate as rateText } from './settings.service';

/**
 * Cours automatiques (D48) : chaque jour, le cours du marché (ExchangeRate-API, un seul appel) du
 * dollar et des devises des pays du mobile money, moins la marge à l'achat, plus la marge à la
 * vente. Une ligne d'historique (source API) n'est ajoutée que si le cours change. Réglages rangés
 * dans la table clé / valeur `parametres_site` (clés hors site public).
 */

type Tx = Prisma.TransactionClient;

const KEYS = {
  enabled: 'rates.auto.enabled',
  margin: 'rates.auto.margin',
  lastRunAt: 'rates.auto.lastRunAt',
  lastError: 'rates.auto.lastError',
} as const;

/** Réglage par défaut, choisi par le porteur du projet (12/12/2026). */
export const DEFAULT_RATE_MARGIN = '2';
const STALE_MS = 3 * 24 * 60 * 60 * 1000;
/** Vérification toutes les 6 h ; le fournisseur met ses cours à jour une fois par jour. */
const RUN_EVERY_MS = 6 * 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 60 * 1000;
const SYSTEM: RequestContext = { adminId: null, ip: null, userAgent: null };
const ONE = new Prisma.Decimal(1);

async function readSettings(db: Tx | ReturnType<typeof prisma> = prisma()) {
  const rows = await db.siteSetting.findMany({ where: { key: { in: Object.values(KEYS) } } });
  const value = (key: string) => rows.find((r) => r.key === key)?.value ?? null;
  return {
    enabled: value(KEYS.enabled) !== '0',
    margin: value(KEYS.margin) ?? DEFAULT_RATE_MARGIN,
    lastRunAt: value(KEYS.lastRunAt),
    lastError: value(KEYS.lastError),
  };
}

async function write(db: Tx, key: string, value: string | null, adminId: string | null) {
  await db.siteSetting.upsert({
    where: { key },
    create: { key, value, updatedById: adminId },
    update: { value, updatedById: adminId },
  });
}

/** Dollar (et autres monnaies actives) puis devises des pays du mobile money. */
async function targetCurrencies(): Promise<string[]> {
  const active = await prisma().currency.findMany({
    where: { kind: 'FIAT', isActive: true, isDefault: false },
    select: { code: true },
    orderBy: { code: 'asc' },
  });
  const partner = PARTNER_COUNTRIES.filter((c) => c.code !== HOME_COUNTRY)
    .map((c) => c.currency)
    .sort();
  return [...new Set([...active.map((c) => c.code), ...partner])];
}

export async function getAutomation(): Promise<RateAutomationDto> {
  const s = await readSettings();
  const last = s.lastRunAt ? new Date(s.lastRunAt).getTime() : null;
  return {
    enabled: s.enabled,
    margin: s.margin,
    currencies: await targetCurrencies(),
    lastRunAt: s.lastRunAt,
    lastError: s.lastError,
    stale: s.enabled && (last === null || Date.now() - last > STALE_MS),
  };
}

export async function updateAutomation(
  input: RateAutomationInput,
  ctx: RequestContext,
): Promise<RateAutomationDto> {
  const margin = new Prisma.Decimal(input.margin).toFixed();
  await prisma().$transaction(async (tx) => {
    const before = await readSettings(tx);
    if (before.enabled === input.enabled && Number(before.margin) === Number(margin)) return;
    await write(tx, KEYS.enabled, input.enabled ? '1' : '0', ctx.adminId);
    await write(tx, KEYS.margin, margin, ctx.adminId);
    await recordAudit(tx, ctx, {
      action: 'RATE_AUTOMATION_UPDATED',
      targetType: 'EXCHANGE_RATE',
      targetLabel: 'Cours automatiques',
      detail: `${before.enabled ? 'Activés' : 'Désactivés'}, marge ${before.margin} % → ${
        input.enabled ? 'activés' : 'désactivés'
      }, marge ${margin} %`,
      before: { enabled: before.enabled, margin: before.margin },
      after: { enabled: input.enabled, margin },
    });
  });
  // Activés : mise à jour immédiate (un échec est affiché, sans bloquer l'enregistrement)
  if (input.enabled) await runRateUpdate(ctx).catch(() => undefined);
  return getAutomation();
}

/**
 * Met à jour les cours depuis le marché, marge comprise. Renvoie les devises dont le cours a
 * changé. Fournisseur injoignable : erreur MARKET_RATE_UNAVAILABLE, notée pour la console.
 */
export async function runRateUpdate(ctx: RequestContext = SYSTEM): Promise<{ changed: string[] }> {
  const settings = await readSettings();
  const margin = new Prisma.Decimal(settings.margin).div(100);
  const codes = await targetCurrencies();
  let market: Awaited<ReturnType<typeof marketRatesInto>>;
  try {
    market = await marketRatesInto(DEFAULT_CURRENCY);
  } catch (err) {
    await prisma().$transaction((tx) =>
      write(tx, KEYS.lastError, 'Fournisseur de taux injoignable.', ctx.adminId),
    );
    throw err instanceof AppError ? err : new AppError(502, 'MARKET_RATE_UNAVAILABLE');
  }
  const changed: { code: string; buy: string; sell: string }[] = [];
  const missing: string[] = [];
  await prisma().$transaction(async (tx) => {
    for (const code of codes) {
      const value = market.rates[code];
      if (!value) {
        missing.push(code);
        continue;
      }
      const mid = new Prisma.Decimal(value.toPrecision(15));
      const buy = mid.times(ONE.minus(margin)).toDecimalPlaces(6);
      const sell = mid.times(ONE.plus(margin)).toDecimalPlaces(6);
      const previous = await tx.exchangeRate.findFirst({
        where: { base: code, quote: DEFAULT_CURRENCY },
        orderBy: { createdAt: 'desc' },
      });
      if (previous?.source === 'API' && previous.buy.equals(buy) && previous.sell.equals(sell)) {
        continue;
      }
      await tx.exchangeRate.create({
        data: {
          base: code,
          quote: DEFAULT_CURRENCY,
          buy,
          sell,
          source: 'API',
          createdById: ctx.adminId,
        },
      });
      changed.push({ code, buy: buy.toFixed(), sell: sell.toFixed() });
    }
    if (changed.length) {
      await recordAudit(tx, ctx, {
        action: 'EXCHANGE_RATES_AUTO_UPDATED',
        targetType: 'EXCHANGE_RATE',
        targetLabel: `${changed.length} devise${changed.length > 1 ? 's' : ''} → ${DEFAULT_CURRENCY}`,
        detail: `Marché ± ${settings.margin} % · ${changed
          .map((c) => `${c.code} : ${rateText(c.buy)} / ${rateText(c.sell)}`)
          .join(' · ')}`,
        after: Object.fromEntries(changed.map((c) => [c.code, { buy: c.buy, sell: c.sell }])),
      });
    }
    await write(tx, KEYS.lastRunAt, new Date().toISOString(), ctx.adminId);
    await write(
      tx,
      KEYS.lastError,
      missing.length ? `Cours absent chez le fournisseur : ${missing.join(', ')}.` : null,
      ctx.adminId,
    );
  });
  return { changed: changed.map((c) => c.code) };
}

let timer: NodeJS.Timeout | null = null;

async function scheduledRun(): Promise<void> {
  if (!(await readSettings()).enabled) return;
  try {
    const { changed } = await runRateUpdate();
    if (changed.length) logger.info({ changed }, 'Cours automatiques mis à jour');
  } catch (err) {
    logger.warn({ err }, 'Cours automatiques : mise à jour impossible');
  }
}

/** Lance la mise à jour périodique (serveur uniquement, pas pendant les tests). */
export function startRateUpdater(): void {
  if (timer) return;
  const run = () => void scheduledRun().catch(() => undefined);
  setTimeout(run, FIRST_RUN_DELAY_MS).unref();
  timer = setInterval(run, RUN_EVERY_MS);
  timer.unref();
}

export function stopRateUpdater(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
