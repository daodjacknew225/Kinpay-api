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
    // 6 décimales suffisent pour une monnaie (la colonne en accepte 8)
    rate: String(Number(value.toFixed(6))),
    providerUpdatedAt: data.providerUpdatedAt,
    provider: MARKET_RATE_PROVIDER,
    providerUrl: MARKET_RATE_PROVIDER_URL,
  };
}

/**
 * Cours moyens de toutes les devises en `quote`, en un seul appel (D48) : « 1 XOF = 4,8 CDF ».
 * Le fournisseur donne « 1 quote = r devise » : on prend l'inverse.
 */
export async function marketRatesInto(
  quote: string,
): Promise<{ rates: Record<string, number>; providerUpdatedAt: string }> {
  const data = await fetchRates(quote);
  const rates: Record<string, number> = {};
  for (const [code, value] of Object.entries(data.rates)) {
    if (code !== quote && typeof value === 'number' && Number.isFinite(value) && value > 0) {
      rates[code] = 1 / value;
    }
  }
  return { rates, providerUpdatedAt: data.providerUpdatedAt };
}

// ── Cryptomonnaies (D31) ──────────────────────────────────────
// CoinGecko (accès public sans clé) donne le cours en USD, pas en CDF : on le multiplie par
// le cours USD → CDF d'ExchangeRate-API. Le symbole (« USDT ») est rattaché à la crypto
// la mieux classée qui porte exactement ce symbole.

export const CRYPTO_RATE_PROVIDER = 'CoinGecko';
export const CRYPTO_RATE_PROVIDER_URL = 'https://www.coingecko.com';
const CRYPTO_PRICE_TTL_MS = 10 * 60 * 1000;
const CRYPTO_ID_TTL_MS = 24 * 60 * 60 * 1000;

interface SearchResponse {
  coins?: { id: string; name: string; symbol: string; market_cap_rank: number | null }[];
}
type PriceResponse = Record<string, { usd?: number; last_updated_at?: number }>;

const coinIds = new Map<string, { id: string; name: string; fetchedAt: number }>();
const coinPrices = new Map<string, { usd: number; updatedAt: string; fetchedAt: number }>();

async function getJson<T>(url: string, what: Record<string, string>): Promise<T> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } catch (err) {
    logger.warn({ err, ...what }, 'Cours crypto indisponible');
    throw new AppError(502, 'MARKET_RATE_UNAVAILABLE');
  }
}

/** Identifiant CoinGecko d'un symbole (« USDT » → « tether »). */
async function coinId(symbol: string): Promise<{ id: string; name: string }> {
  const hit = coinIds.get(symbol);
  if (hit && Date.now() - hit.fetchedAt < CRYPTO_ID_TTL_MS) return hit;
  const base = env().CRYPTO_RATE_API_URL.replace(/\/$/, '');
  const body = await getJson<SearchResponse>(`${base}/search?query=${encodeURIComponent(symbol)}`, {
    symbol,
  });
  const match = (body.coins ?? [])
    .filter((c) => c.symbol.toUpperCase() === symbol)
    .sort((a, b) => (a.market_cap_rank ?? Infinity) - (b.market_cap_rank ?? Infinity))[0];
  if (!match) throw new AppError(502, 'MARKET_RATE_UNAVAILABLE');
  const entry = { id: match.id, name: match.name, fetchedAt: Date.now() };
  coinIds.set(symbol, entry);
  return entry;
}

async function coinUsdPrice(id: string): Promise<{ usd: number; updatedAt: string }> {
  const hit = coinPrices.get(id);
  if (hit && Date.now() - hit.fetchedAt < CRYPTO_PRICE_TTL_MS) return hit;
  const base = env().CRYPTO_RATE_API_URL.replace(/\/$/, '');
  const body = await getJson<PriceResponse>(
    `${base}/simple/price?ids=${encodeURIComponent(id)}&vs_currencies=usd&include_last_updated_at=true`,
    { id },
  );
  const usd = body[id]?.usd;
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) {
    throw new AppError(502, 'MARKET_RATE_UNAVAILABLE');
  }
  const updatedAt = new Date((body[id]?.last_updated_at ?? Date.now() / 1000) * 1000).toISOString();
  const entry = { usd, updatedAt, fetchedAt: Date.now() };
  coinPrices.set(id, entry);
  return entry;
}

/** Cours « 1 crypto → quote » (ex. 1 BTC → CDF) : prix CoinGecko en USD × taux USD → quote. */
export async function cryptoMarketRate(symbol: string, quote: string): Promise<MarketRate> {
  const coin = await coinId(symbol);
  const price = await coinUsdPrice(coin.id);
  const usdRate = quote === 'USD' ? null : await marketRate('USD', quote);
  const value = price.usd * (usdRate ? Number(usdRate.rate) : 1);
  return {
    base: symbol,
    quote,
    // 10 chiffres significatifs, 8 décimales au plus (colonne taux_change, DECIMAL(28,8))
    rate: String(Number(value.toPrecision(10)).toFixed(8)).replace(/\.?0+$/, ''),
    providerUpdatedAt: price.updatedAt,
    provider: `${CRYPTO_RATE_PROVIDER} (${coin.name})`,
    providerUrl: CRYPTO_RATE_PROVIDER_URL,
  };
}

/** Réservé aux tests. */
export function clearMarketRateCache(): void {
  cache.clear();
  coinIds.clear();
  coinPrices.clear();
}
