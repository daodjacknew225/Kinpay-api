/**
 * Client de la Fondeka Business API (D50) : crypto money, encaissement par facture crypto et envoi
 * vers une adresse externe, réglés en dollars sur le portefeuille Fondeka de KinPay.
 * Doc : https://web.fondeka.com/docs/business-api/README.md (OpenAPI v1).
 *
 * Même adresse en sandbox et en réel : la clé API détermine l'environnement. Montants toujours en
 * monnaie (USD), jamais en jetons ; la quantité de jetons vient de `cryptoDetails`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';
import { logger } from './logger';

/** Refus définitif de Fondeka (requête invalide, moyen fermé, solde insuffisant…). */
export class FondekaRejected extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'FondekaRejected';
  }
}

/** Fondeka injoignable ou indisponible pour le moment : à réessayer plus tard. */
export class FondekaUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FondekaUnavailable';
  }
}

export interface FondekaConfig {
  url: string;
  businessId: string;
  apiKey: string;
  /** Environnement de test (argent virtuel), selon le préfixe de la clé. */
  sandbox: boolean;
  /** Plafond par opération (USD) : clé LIVE hors production seulement. */
  maxAmountUsd: number | null;
}

const SANDBOX_PREFIXES = ['fdk_sandbox_', 'fdk_biz_sandbox_', 'fdk_biz_test_'];

let warned = false;

/**
 * Configuration Fondeka, ou null si la crypto money est désactivée : pas de clé ou d'identifiant
 * Business, ou clé LIVE hors production sans plafond (FONDEKA_TEST_MAX_AMOUNT_USD), sauf choix
 * explicite FONDEKA_ALLOW_LIVE_UNCAPPED=true.
 */
export function fondekaConfig(): FondekaConfig | null {
  const e = env();
  if (!e.FONDEKA_API_KEY || !e.FONDEKA_BUSINESS_ID) return null;
  const sandbox = SANDBOX_PREFIXES.some((p) => e.FONDEKA_API_KEY!.startsWith(p));
  const guarded = e.APP_ENV !== 'production' && !sandbox;
  if (guarded && !e.FONDEKA_TEST_MAX_AMOUNT_USD && e.FONDEKA_ALLOW_LIVE_UNCAPPED !== true) {
    if (!warned) {
      warned = true;
      logger.warn('Crypto money désactivée : clé Fondeka LIVE hors production sans plafond.');
    }
    return null;
  }
  return {
    url: e.FONDEKA_API_URL.replace(/\/$/, ''),
    businessId: e.FONDEKA_BUSINESS_ID,
    apiKey: e.FONDEKA_API_KEY,
    sandbox,
    maxAmountUsd: guarded ? (e.FONDEKA_TEST_MAX_AMOUNT_USD ?? null) : null,
  };
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
const defaultFetch: FetchLike = (input, init) => fetch(input, init);
let fetchImpl: FetchLike = defaultFetch;

/** Réservé aux tests : remplace l'appel réseau (null = fetch réel). */
export function setFondekaFetch(f: FetchLike | null): void {
  fetchImpl = f ?? defaultFetch;
}

const TIMEOUT_MS = 20_000;

async function call<T>(
  cfg: FondekaConfig,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  idempotencyKey?: string,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.url}/business-api/v1/businesses/${cfg.businessId}${path}`, {
      method,
      headers: {
        'X-API-Key': cfg.apiKey,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new FondekaUnavailable(`Fondeka injoignable : ${(err as Error).message}`);
  }
  const json = (await res.json().catch(() => null)) as
    ({ errorCode?: string; message?: string } & Record<string, unknown>) | null;
  if (res.ok) return json as T;
  const code = json?.errorCode ?? `HTTP_${res.status}`;
  const message = json?.message ?? '';
  // 5xx : panne ; 429 : débit dépassé ; 401 : clé refusée (configuration) → réessayer plus tard
  if (res.status >= 500 || res.status === 429 || res.status === 401) {
    throw new FondekaUnavailable(`Fondeka ${res.status} ${code} : ${message}`);
  }
  throw new FondekaRejected(res.status, code, message);
}

/** Statut public d'un paiement Fondeka. */
export type FondekaStatus = 'ACCEPTED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface FondekaCryptoDetails {
  address?: string | null;
  amountInCrypto?: number | string | null;
  cryptoCurrency?: string | null;
  network?: string | null;
  expiresAt?: string | null;
  invoiceUrl?: string | null;
}

/** Paiement Fondeka (ressource compacte des soumissions, lectures et webhooks). */
export interface FondekaPayment {
  fondekaReference: string;
  status: FondekaStatus;
  environment?: 'LIVE' | 'SANDBOX';
  /** Montant net en monnaie ; collecte terminée : crédit réellement reçu. */
  amount?: number | string | null;
  fee?: number | string | null;
  grossAmount?: number | string | null;
  currency?: string | null;
  orderReference?: string | null;
  failureCode?: string | null;
  failureMessage?: string | null;
  cryptoDetails?: FondekaCryptoDetails | null;
}

export interface FondekaQuote {
  amount: string;
  fee: string;
  grossAmount: string;
}

/** Demande de paiement crypto : montant en monnaie, crypto et réseau, adresse pour un envoi. */
export interface CryptoPaymentInput {
  amount: string;
  currency: string;
  asset: string;
  network: string;
  /** Adresse du destinataire (envoi) ; absente pour une facture. */
  address?: string | null;
  orderReference?: string;
  /** Envoi : montant brut maximum accepté (refuse une hausse de prix depuis le devis). */
  maxGrossAmount?: string | null;
}

function body(input: CryptoPaymentInput) {
  return {
    amount: Number(input.amount),
    currency: input.currency,
    paymentMethodName: input.asset,
    networkName: input.network,
    ...(input.address ? { accountRef: input.address } : {}),
    ...(input.orderReference ? { orderReference: input.orderReference } : {}),
    // Montant net demandé, frais Fondeka ajoutés (payés par le client)
    feeApplicationMode: 'EXCLUSIVE',
    ...(input.maxGrossAmount ? { maxGrossAmount: Number(input.maxGrossAmount) } : {}),
  };
}

const text = (v: number | string | null | undefined) => (v == null ? '0' : String(v));

/** Devis Fondeka (frais et montant brut), sans paiement ni réservation. */
export async function quote(
  cfg: FondekaConfig,
  direction: 'DEPOSIT' | 'WITHDRAWAL',
  input: CryptoPaymentInput,
): Promise<FondekaQuote> {
  const path = direction === 'DEPOSIT' ? '/collections/quote' : '/payouts/quote';
  const q = await call<{ amount?: number; fee?: number; grossAmount?: number }>(
    cfg,
    'POST',
    path,
    body(input),
  );
  return { amount: text(q.amount), fee: text(q.fee), grossAmount: text(q.grossAmount) };
}

/** Facture crypto : les instructions (adresse, jetons) arrivent ensuite par la lecture. */
export function createCollection(
  cfg: FondekaConfig,
  input: CryptoPaymentInput,
  idempotencyKey: string,
): Promise<FondekaPayment> {
  return call<FondekaPayment>(cfg, 'POST', '/collections', body(input), idempotencyKey);
}

/** Envoi vers une adresse : Fondeka débite le brut du portefeuille de KinPay dès l'acceptation. */
export function createPayout(
  cfg: FondekaConfig,
  input: CryptoPaymentInput,
  idempotencyKey: string,
): Promise<FondekaPayment> {
  return call<FondekaPayment>(cfg, 'POST', '/payouts', body(input), idempotencyKey);
}

/** État courant d'un paiement. */
export function getPayment(cfg: FondekaConfig, reference: string): Promise<FondekaPayment> {
  return call<FondekaPayment>(cfg, 'GET', `/transactions/${encodeURIComponent(reference)}`);
}

/** Tolérance sur l'horodatage d'une notification (rejeu d'une notification interceptée). */
const WEBHOOK_TOLERANCE_SECONDS = 300;

/**
 * Notification authentique : `v1=` + HMAC-SHA256 hexadécimal de « horodatage.corps brut » avec le
 * secret de signature, horodatage à moins de 5 minutes. Comparaison en temps constant.
 */
export function validWebhookSignature(
  secret: string,
  timestamp: string | undefined,
  signature: string | undefined,
  rawBody: Buffer,
  now = Date.now(),
): boolean {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return false;
  const given = signature.trim().replace(/^v1=/, '');
  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest('hex');
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
