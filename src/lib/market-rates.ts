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

// ── Prix et courbes des cryptos pour l'espace client (D50) ─────
// Indicatifs : l'opération se fait en dollars. Un cache commun limite les appels à CoinGecko
// (accès public : quelques dizaines d'appels par minute).

const CRYPTO_MARKET_TTL_MS = 2 * 60 * 1000;
const CRYPTO_CHART_TTL_MS = 10 * 60 * 1000;
const CHART_DAYS: Record<string, number> = { '1D': 1, '1W': 7, '1M': 30, '1Y': 365 };
/** Points d'une courbe au plus (la courbe d'un an en compte 365 chez CoinGecko). */
const CHART_MAX_POINTS = 120;

interface MarketEntry {
  usd: number;
  change24h: number | null;
  updatedAt: string;
  fetchedAt: number;
}
type MarketResponse = Record<
  string,
  { usd?: number; usd_24h_change?: number | null; last_updated_at?: number }
>;

const marketPrices = new Map<string, MarketEntry>();
const charts = new Map<string, { points: { t: number; price: number }[]; fetchedAt: number }>();

/** Prix à 10 chiffres significatifs, sans zéros inutiles. */
function priceString(value: number): string {
  return String(Number(value.toPrecision(10)));
}

export interface CryptoUsdPrice {
  asset: string;
  price: string;
  change24h: string | null;
  updatedAt: string;
}

/** Prix en dollars et variation sur 24 h des symboles donnés ; un symbole introuvable est omis. */
export async function cryptoUsdPrices(symbols: readonly string[]): Promise<CryptoUsdPrice[]> {
  const resolved = await Promise.allSettled(symbols.map((symbol) => coinId(symbol)));
  const ids = symbols.flatMap((asset, i) => {
    const r = resolved[i]!;
    return r.status === 'fulfilled' ? [{ asset, id: r.value.id }] : [];
  });
  if (symbols.length > 0 && ids.length === 0) throw new AppError(502, 'MARKET_RATE_UNAVAILABLE');
  const now = Date.now();
  const stale = ids.filter((x) => {
    const hit = marketPrices.get(x.id);
    return !hit || now - hit.fetchedAt >= CRYPTO_MARKET_TTL_MS;
  });
  if (stale.length > 0) {
    const base = env().CRYPTO_RATE_API_URL.replace(/\/$/, '');
    const list = [...new Set(stale.map((x) => x.id))].join(',');
    const body = await getJson<MarketResponse>(
      `${base}/simple/price?ids=${encodeURIComponent(list)}&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true`,
      { ids: list },
    );
    for (const { id } of stale) {
      const row = body[id];
      if (typeof row?.usd !== 'number' || !Number.isFinite(row.usd) || row.usd <= 0) continue;
      const change = row.usd_24h_change;
      marketPrices.set(id, {
        usd: row.usd,
        change24h: typeof change === 'number' && Number.isFinite(change) ? change : null,
        updatedAt: new Date((row.last_updated_at ?? now / 1000) * 1000).toISOString(),
        fetchedAt: now,
      });
    }
  }
  return ids.flatMap(({ asset, id }) => {
    const m = marketPrices.get(id);
    if (!m) return [];
    return [
      {
        asset,
        price: priceString(m.usd),
        change24h: m.change24h === null ? null : m.change24h.toFixed(2),
        updatedAt: m.updatedAt,
      },
    ];
  });
}

/** Garde au plus `max` points, régulièrement espacés, dont le dernier. */
function downsample<T>(points: T[], max: number): T[] {
  if (points.length <= max) return points;
  const step = points.length / max;
  const kept: T[] = [];
  for (let i = 0; i < max - 1; i += 1) kept.push(points[Math.floor(i * step)]!);
  kept.push(points[points.length - 1]!);
  return kept;
}

/** Courbe de prix en dollars d'un symbole sur la période (1D, 1W, 1M, 1Y). */
export async function cryptoUsdChart(
  symbol: string,
  range: string,
): Promise<{ t: number; price: number }[]> {
  const days = CHART_DAYS[range] ?? 1;
  const coin = await coinId(symbol);
  const key = `${coin.id}:${days}`;
  const hit = charts.get(key);
  if (hit && Date.now() - hit.fetchedAt < CRYPTO_CHART_TTL_MS) return hit.points;
  const base = env().CRYPTO_RATE_API_URL.replace(/\/$/, '');
  const body = await getJson<{ prices?: unknown }>(
    `${base}/coins/${encodeURIComponent(coin.id)}/market_chart?vs_currency=usd&days=${days}`,
    { id: coin.id, range },
  );
  const raw = Array.isArray(body.prices) ? (body.prices as unknown[]) : [];
  const points = raw.flatMap((p) => {
    if (!Array.isArray(p)) return [];
    const [t, price] = p as unknown[];
    return typeof t === 'number' && typeof price === 'number' && Number.isFinite(price) && price > 0
      ? [{ t: Math.round(t), price: Number(price.toPrecision(10)) }]
      : [];
  });
  if (points.length < 2) throw new AppError(502, 'MARKET_RATE_UNAVAILABLE');
  const kept = downsample(points, CHART_MAX_POINTS);
  charts.set(key, { points: kept, fetchedAt: Date.now() });
  return kept;
}

/** Réservé aux tests. */
export function clearMarketRateCache(): void {
  cache.clear();
  coinIds.clear();
  coinPrices.clear();
  marketPrices.clear();
  charts.clear();
}
