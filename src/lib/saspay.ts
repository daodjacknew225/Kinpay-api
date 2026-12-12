/**
 * Client du partenaire de paiement SasPay (D45) : encaissement (softpay) et retrait (payout) mobile
 * money, vérification du statut, signature des notifications.
 *
 * La clé secrète ne sort jamais du serveur. Chaque demande porte un en-tête Idempotency-Key (l'id
 * de l'opération KinPay) : la renvoyer après une coupure réseau ne crée pas une seconde opération.
 * Documentation : https://docs.saspay.me
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';
import { logger } from './logger';

export type PartnerStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

/** Refus définitif du partenaire (4xx) : l'opération n'existe pas chez lui. */
export class PartnerRejected extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PartnerRejected';
  }
}

/** Partenaire injoignable ou réponse incertaine (réseau, 5xx, 429, 409) : réessayer avec la même clé. */
export class PartnerUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PartnerUnavailable';
  }
}

export interface PartnerConfig {
  url: string;
  secretKey: string;
  /** API réelle (argent réel), par opposition au sandbox. */
  live: boolean;
  /**
   * Garde-fous hors production : montant maximum (CDF), et numéros autorisés si une liste est
   * donnée (null = tous les numéros).
   */
  maxAmount: number | null;
  allowedPhones: string[] | null;
  /**
   * Carte et crypto (USD, D46) ouvertes : toujours en production ; hors production, seulement avec
   * un plafond en dollars (SASPAY_TEST_MAX_AMOUNT_USD).
   */
  hosted: boolean;
  maxAmountUsd: number | null;
}

let warned = false;

/**
 * Configuration du partenaire, ou null si le mobile money est désactivé : pas de clé, ou API réelle
 * hors production sans montant maximum. La liste de numéros autorisés est facultative.
 */
export function partnerConfig(): PartnerConfig | null {
  const e = env();
  if (!e.SASPAY_SECRET_KEY) return null;
  const live = !e.SASPAY_API_URL.includes('sandbox');
  const phones = e.SASPAY_TEST_ALLOWED_PHONES?.split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const guarded = e.APP_ENV !== 'production' && live;
  if (guarded && !e.SASPAY_TEST_MAX_AMOUNT) {
    if (!warned) {
      warned = true;
      logger.warn(
        'Mobile money désactivé : API SasPay réelle hors production sans SASPAY_TEST_MAX_AMOUNT.',
      );
    }
    return null;
  }
  return {
    url: e.SASPAY_API_URL.replace(/\/$/, ''),
    secretKey: e.SASPAY_SECRET_KEY,
    live,
    maxAmount: guarded ? (e.SASPAY_TEST_MAX_AMOUNT ?? null) : null,
    allowedPhones: guarded && phones?.length ? phones : null,
    hosted: !guarded || !!e.SASPAY_TEST_MAX_AMOUNT_USD,
    maxAmountUsd: guarded ? (e.SASPAY_TEST_MAX_AMOUNT_USD ?? null) : null,
  };
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
const defaultFetch: FetchLike = (input, init) => fetch(input, init);
let fetchImpl: FetchLike = defaultFetch;

/** Réservé aux tests : remplace l'appel réseau (null = fetch réel). */
export function setPartnerFetch(f: FetchLike | null): void {
  fetchImpl = f ?? defaultFetch;
}

const TIMEOUT_MS = 20_000;

async function call<T>(
  cfg: PartnerConfig,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  idempotencyKey?: string,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${cfg.secretKey}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new PartnerUnavailable(`SasPay injoignable : ${(err as Error).message}`);
  }
  const json = (await res.json().catch(() => null)) as {
    success?: boolean;
    data?: unknown;
    error?: { code?: string; message?: string } & Record<string, unknown>;
    message?: string;
    code?: string;
  } | null;
  if (res.ok && json?.success !== false) return (json?.data ?? json) as T;

  const code = json?.error?.code ?? json?.code ?? `http_${res.status}`;
  const message = json?.error?.message ?? json?.message ?? JSON.stringify(json?.error ?? {});
  // 409 : même clé en cours de traitement ; 429 : débit ; 5xx : panne → réessayer plus tard
  if (res.status >= 500 || res.status === 429 || res.status === 409 || res.status === 401) {
    throw new PartnerUnavailable(`SasPay ${res.status} ${code} : ${message}`);
  }
  throw new PartnerRejected(res.status, code, message);
}

/** Statut du partenaire ramené aux trois statuts de KinPay (CANCELLED = échec). */
function toStatus(value: unknown): PartnerStatus {
  if (value === 'SUCCESS') return 'SUCCESS';
  if (value === 'FAILED' || value === 'CANCELLED') return 'FAILED';
  return 'PENDING';
}

export interface PartnerResult {
  id: string;
  status: PartnerStatus;
  /** Page de paiement à ouvrir (certains opérateurs ne poussent rien sur le téléphone). */
  checkoutUrl: string | null;
}

export interface PartnerCheck {
  status: PartnerStatus;
  reference: string | null;
  /** Frais facturés par le partenaire. */
  fee: string | null;
}

interface RawTransaction {
  id?: string;
  status?: string;
  checkout_url?: string;
  reference?: string;
  client_fee?: string;
}

export interface CollectInput {
  amount: string;
  currency: string;
  /** Pays du réseau (D47) : SasPay refuse un réseau hors de son pays (invalid_method). */
  country: string;
  network: string;
  /** Code de paiement généré par le client avant de payer (Orange Côte d'Ivoire, Burkina). */
  otp?: string | null;
  phone: string;
  email: string;
  firstName: string;
  lastName: string;
  description: string;
  metadata: Record<string, string>;
  /** Page de retour après paiement sur la page hébergée (carte, crypto). */
  returnUrl?: string | null;
}

/**
 * Encaissement : demande de paiement poussée sur le téléphone du client. Les frais du partenaire
 * sont déduits de ce que KinPay reçoit (DEDUCTED) : le client paie exactement le montant.
 */
export async function collect(
  cfg: PartnerConfig,
  input: CollectInput,
  idempotencyKey: string,
): Promise<PartnerResult> {
  const data = await call<RawTransaction>(
    cfg,
    'POST',
    '/payments/softpay/',
    {
      amount: input.amount,
      currency: input.currency,
      country: input.country,
      network: input.network,
      ...(input.otp ? { otp: input.otp } : {}),
      description: input.description,
      // Obligatoire pour la carte et la crypto : retour chez KinPay après paiement (D46)
      ...(input.returnUrl ? { return_url: input.returnUrl } : {}),
      customer: {
        email: input.email,
        first_name: input.firstName,
        last_name: input.lastName,
        phone: input.phone,
      },
      metadata: input.metadata,
      fee_charge_mode: 'DEDUCTED',
    },
    idempotencyKey,
  );
  if (!data.id) throw new PartnerUnavailable('Réponse SasPay sans identifiant.');
  return { id: data.id, status: toStatus(data.status), checkoutUrl: data.checkout_url || null };
}

export interface PayoutInput {
  amount: string;
  currency: string;
  /** Pays du réseau (D47). */
  country: string;
  network: string;
  phone: string;
  description: string;
  metadata: Record<string, string>;
}

/**
 * Retrait : le partenaire paie le numéro depuis le solde KinPay chez lui. Ses frais s'ajoutent au
 * montant débité chez lui (ADD_ON) : le bénéficiaire reçoit exactement le montant.
 */
export async function payout(
  cfg: PartnerConfig,
  input: PayoutInput,
  idempotencyKey: string,
): Promise<PartnerResult> {
  const data = await call<RawTransaction>(
    cfg,
    'POST',
    '/payouts/initialize/',
    {
      amount: input.amount,
      currency: input.currency,
      country: input.country,
      method: input.network,
      description: input.description,
      customer: { phone: input.phone },
      recipient: { msisdn: input.phone },
      metadata: input.metadata,
      fee_charge_mode: 'ADD_ON',
    },
    idempotencyKey,
  );
  if (!data.id) throw new PartnerUnavailable('Réponse SasPay sans identifiant.');
  return { id: data.id, status: toStatus(data.status), checkoutUrl: null };
}

/** Ouverture d'un réseau chez le partenaire, pour ce compte marchand (GET /pricing/my-rates/). */
export interface PartnerNetworkRate {
  network: string;
  country: string;
  deposit: boolean;
  withdrawal: boolean;
  /** Code de paiement à générer avant de payer, et comment l'obtenir. */
  otpRequired: boolean;
  otpInstructions: string | null;
}

interface RawRate {
  country_code?: string;
  network_code?: string;
  payin?: { available?: boolean; otp_required?: boolean; otp_instructions?: string } | null;
  payout?: { available?: boolean } | null;
}

/** Réseaux ouverts pour ce compte marchand, par sens, avec l'OTP pré-paiement éventuel (D47). */
export async function networkRates(cfg: PartnerConfig): Promise<PartnerNetworkRate[]> {
  const data = await call<RawRate[]>(cfg, 'GET', '/pricing/my-rates/');
  if (!Array.isArray(data)) throw new PartnerUnavailable('Réponse SasPay inattendue (tarifs).');
  return data
    .filter((r) => r.network_code)
    .map((r) => ({
      network: r.network_code!,
      country: r.country_code ?? '',
      deposit: r.payin?.available === true,
      withdrawal: r.payout?.available === true,
      otpRequired: r.payin?.otp_required === true,
      otpInstructions: r.payin?.otp_instructions?.trim() || null,
    }));
}

/** Statut réel d'une opération, revérifié par le partenaire auprès de l'opérateur. */
export async function verify(
  cfg: PartnerConfig,
  kind: 'DEPOSIT' | 'WITHDRAWAL',
  id: string,
): Promise<PartnerCheck> {
  const path =
    kind === 'DEPOSIT'
      ? `/payments/${encodeURIComponent(id)}/verify/`
      : `/payouts/${encodeURIComponent(id)}/verify/`;
  const data = await call<RawTransaction>(cfg, 'GET', path);
  return {
    status: toStatus(data.status),
    reference: data.reference || null,
    fee: data.client_fee ?? null,
  };
}

/** Tolérance sur l'horodatage d'une notification (rejeu d'une notification interceptée). */
const WEBHOOK_TOLERANCE_SECONDS = 300;

/**
 * Notification authentique : HMAC-SHA256 hexadécimal de « horodatage.corps brut » avec le secret
 * de signature, horodatage à moins de 5 minutes. Comparaison en temps constant.
 */
export function validWebhookSignature(
  rawBody: Buffer,
  signature: string | undefined,
  timestamp: string | undefined,
  secret: string,
  now = Date.now(),
): boolean {
  if (!signature || !timestamp || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) {
    return false;
  }
  const expected = createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`), rawBody]))
    .digest('hex');
  const a = Buffer.from(signature.toLowerCase());
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
