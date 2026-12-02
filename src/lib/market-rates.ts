import { env } from '../config/env';
import { AppError } from './app-error';
import { logger } from './logger';

/**
 * Taux du marché (D28) : ExchangeRate-API, accès libre sans clé (https://www.exchangerate-api.com),
 * mis à jour une fois par jour. Ses conditions demandent d'en citer la source à l'écran.
 * Les réponses sont gardées en mémoire 1 h par devise de base.
 */
export const MARKET_RATE_PROVIDER = 'ExchangeRate-API';
export const MARKET_RATE_PROVIDER_URL = 'https://www.exchangerate-api.com';

const CACHE_TTL_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 8000;

interface ProviderResponse {
  result?: string;
  time_last_update_unix?: number;
  rates?: Record<string, number>;
}

interface CachedRates {
  rates: Record<string, number>;
  providerUpdatedAt: string;
  fetchedAt: number;
}

const cache = new Map<string, CachedRates>();

export interface MarketRate {
  base: string;
  quote: string;
  /** 1 base = rate quote (cours moyen du marché), en chaîne décimale. */
  rate: string;
  /** Date de mise à jour annoncée par le fournisseur. */
  providerUpdatedAt: string;
  provider: string;
  providerUrl: string;
}

async function fetchRates(base: string): Promise<CachedRates> {
  const hit = cache.get(base);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) return hit;

  const url = `${env().RATE_API_URL.replace(/\/$/, '')}/${encodeURIComponent(base)}`;
  let body: ProviderResponse;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = (await res.json()) as ProviderResponse;
  } catch (err) {
    logger.warn({ err, base }, 'Taux du marché indisponible');
    throw new AppError(502, 'MARKET_RATE_UNAVAILABLE');
  }
  if (body.result !== 'success' || !body.rates) {
    logger.warn({ base, result: body.result }, 'Réponse inattendue du fournisseur de taux');
    throw new AppError(502, 'MARKET_RATE_UNAVAILABLE');
  }
  const entry: CachedRates = {
    rates: body.rates,
    providerUpdatedAt: new Date(
      (body.time_last_update_unix ?? Date.now() / 1000) * 1000,
    ).toISOString(),
    fetchedAt: Date.now(),
  };
  cache.set(base, entry);
  return entry;
}

/** Cours moyen « 1 base → quote » (ex. 1 USD → CDF). */
export async function marketRate(base: string, quote: string): Promise<MarketRate> {
  const data = await fetchRates(base);
  const value = data.rates[quote];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new AppError(502, 'MARKET_RATE_UNAVAILABLE');
  }
  return {
    base,
    quote,
    // 6 décimales au plus, comme la colonne taux_change.achat / vente
    rate: String(Number(value.toFixed(6))),
    providerUpdatedAt: data.providerUpdatedAt,
    provider: MARKET_RATE_PROVIDER,
    providerUrl: MARKET_RATE_PROVIDER_URL,
  };
}

/** Réservé aux tests. */
export function clearMarketRateCache(): void {
  cache.clear();
}
