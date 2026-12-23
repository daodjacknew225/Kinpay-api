/**
 * Client de l'API ZiiroPay (D51) : cartes virtuelles Visa en dollars.
 * Doc : https://ziiropay.readme.io (copie du 17/12/2026).
 *
 * - Tous les paramètres sont documentés « en query » (clé comprise, `public_key`) ; un POST les
 *   envoie aussi dans le corps (formulaire), la photo de la pièce seulement dans le corps.
 * - `mode=sandbox` = environnement de test ; absent = réel.
 * - Formes des réponses presque pas documentées : lecture défensive (premier champ trouvé).
 * - Jamais de journalisation des réponses de carte : elles contiennent le numéro complet et le CVV.
 */
import { env } from '../config/env';
import { logger } from './logger';

/** Refus de ZiiroPay (requête invalide, solde insuffisant, carte inconnue…). */
export class ZiiroRejected extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ZiiroRejected';
  }
}

/** ZiiroPay injoignable, en panne ou clé refusée : issue inconnue, à vérifier plus tard. */
export class ZiiroUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZiiroUnavailable';
  }
}

export interface ZiiroConfig {
  url: string;
  key: string;
  sandbox: boolean;
  /** Plafond par chargement (USD) : mode live hors production seulement. */
  maxAmountUsd: number | null;
}

let warned = false;

/**
 * Configuration ZiiroPay, ou null si les cartes sont fermées : pas de clé, ou mode live hors
 * production sans plafond (ZIIROPAY_TEST_MAX_AMOUNT_USD).
 */
export function ziiroConfig(): ZiiroConfig | null {
  const e = env();
  if (!e.ZIIROPAY_SECRET_KEY) return null;
  const sandbox = e.ZIIROPAY_MODE === 'sandbox';
  const guarded = e.APP_ENV !== 'production' && !sandbox;
  if (guarded && !e.ZIIROPAY_TEST_MAX_AMOUNT_USD) {
    if (!warned) {
      warned = true;
      logger.warn(
        'Cartes virtuelles fermées : ZiiroPay en mode live hors production sans plafond.',
      );
    }
    return null;
  }
  return {
    url: e.ZIIROPAY_API_URL.replace(/\/$/, ''),
    key: e.ZIIROPAY_SECRET_KEY,
    sandbox,
    maxAmountUsd: guarded ? (e.ZIIROPAY_TEST_MAX_AMOUNT_USD ?? null) : null,
  };
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
const defaultFetch: FetchLike = (input, init) => fetch(input, init);
let fetchImpl: FetchLike = defaultFetch;

/** Réservé aux tests : remplace l'appel réseau (null = fetch réel). */
export function setZiiroFetch(f: FetchLike | null): void {
  fetchImpl = f ?? defaultFetch;
}

const TIMEOUT_MS = 30_000;

type Json = Record<string, unknown>;
type Params = Record<string, string | number | null | undefined>;

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Détail par champ d'une erreur de validation (`errors: { champ: [messages] }`), ou null. */
function fieldErrors(json: Json): string | null {
  const errors = json['errors'];
  if (!isObject(errors)) return null;
  const parts = Object.entries(errors)
    .map(([field, v]) => {
      const text = Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(' ') : v;
      return typeof text === 'string' && text ? `${field} : ${text}` : null;
    })
    .filter((x): x is string => x !== null);
  return parts.length ? parts.join(' ; ') : null;
}

/** Message d'erreur lisible d'une réponse (message, error, errors…), détail des champs compris. */
function errorMessage(json: Json | null, status: number): string {
  if (!json) return `HTTP ${status}`;
  const m = json['message'] ?? json['error'] ?? json['msg'];
  const text = typeof m === 'string' && m ? m.trim().replace(/\.+$/, '') : null;
  const detail = fieldErrors(json);
  if (text && detail) return `${text} (${detail})`.slice(0, 300);
  return (text ?? detail ?? `HTTP ${status}`).slice(0, 300);
}

async function call(
  cfg: ZiiroConfig,
  method: 'GET' | 'POST',
  path: string,
  params: Params = {},
  bodyOnly: Params = {},
): Promise<Json> {
  const query = new URLSearchParams({ public_key: cfg.key });
  if (cfg.sandbox) query.set('mode', 'sandbox');
  for (const [k, v] of Object.entries(params)) {
    if (v != null) query.set(k, String(v));
  }
  let body: URLSearchParams | undefined;
  if (method === 'POST') {
    body = new URLSearchParams(query);
    for (const [k, v] of Object.entries(bodyOnly)) {
      if (v != null) body.set(k, String(v));
    }
  }
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.url}/${path}?${query.toString()}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new ZiiroUnavailable(`ZiiroPay injoignable : ${(err as Error).message}`);
  }
  const json = (await res.json().catch(() => null)) as unknown;
  const obj = isObject(json) ? json : null;
  // Refus de conformité (pays non pris en charge…) : définitif, jamais réessayé
  if (res.status === 403 && COMPLIANCE.test(errorMessage(obj, res.status))) {
    throw new ZiiroRejected(res.status, errorMessage(obj, res.status));
  }
  if (res.status >= 500 || res.status === 429 || res.status === 401 || res.status === 403) {
    throw new ZiiroUnavailable(`ZiiroPay ${res.status} : ${errorMessage(obj, res.status)}`);
  }
  if (!res.ok || !obj) throw new ZiiroRejected(res.status, errorMessage(obj, res.status));
  const failed =
    obj['success'] === false ||
    obj['status'] === false ||
    (typeof obj['status'] === 'string' && /^(error|failed?)$/i.test(obj['status']));
  if (failed) throw new ZiiroRejected(res.status, errorMessage(obj, res.status));
  return obj;
}

/** Refus de conformité de l'émetteur (403) : pays ou profil non pris en charge. */
const COMPLIANCE = /compliance|not supported/i;

/** Refus pour pays de résidence non pris en charge (texte de l'émetteur). */
export function isCountryRefusal(message: string): boolean {
  return /country\b.*not supported/i.test(message);
}

/** Premier objet de données de la réponse : `response`, `data`, ou la réponse elle-même. */
function payload(json: Json): Json {
  for (const k of ['response', 'data', 'result']) {
    const v = json[k];
    if (isObject(v)) return v;
  }
  return json;
}

/** Valeur du premier champ trouvé, en profondeur (3 niveaux), parmi les noms donnés. */
function find(obj: unknown, names: readonly string[], depth = 3): unknown {
  if (!isObject(obj) || depth < 0) return undefined;
  for (const n of names) {
    const v = obj[n];
    if (v != null && v !== '' && !isObject(v)) return v;
  }
  for (const v of Object.values(obj)) {
    if (isObject(v)) {
      const found = find(v, names, depth - 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function str(v: unknown): string | null {
  return v == null || v === '' ? null : String(v);
}

/** Clés de premier niveau d'une réponse (journal de diagnostic, sans valeurs). */
export function shape(json: Json): string {
  const p = payload(json);
  return `${Object.keys(json).join(',')} / ${Object.keys(p).join(',')}`;
}

// ── Vérification d'identité du titulaire (KYC carte) ───────────

export interface CardKycInput {
  firstName: string;
  lastName: string;
  email: string;
  /** Numéro international sans « + » (ex. 243812345678). */
  phoneNumber: string;
  dialCode: string;
  dateOfBirth: string;
  placeOfBirth: string;
  idType: string;
  idNumber: string;
  idFrontImage: string;
  line1: string;
  city: string;
  state: string;
  postalCode: string;
  /** Code pays à 3 lettres (COD). */
  country: string;
  occupation: string;
  employmentStatus: string;
  accountPurpose: string;
  annualSalary: string;
  expectedMonthlyVolume: string;
}

export type ZiiroKycStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface ZiiroKyc {
  status: ZiiroKycStatus;
  customerId: string | null;
  reason: string | null;
  /** Lien où le titulaire termine sa vérification (http ou https), renvoyé au dépôt. */
  completionLink?: string | null;
}

/**
 * Lien web (http ou https, jamais javascript: ni data:), 1000 caractères au plus ; un chemin
 * relatif est complété avec l'adresse de l'émetteur.
 */
function webLink(raw: unknown, base?: string): string | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 1000) return null;
  try {
    const url = new URL(raw.trim(), base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Lien de fin de vérification brut : texte, ou objet portant `url` / `link` / `href`. */
function rawCompletionLink(json: Json): unknown {
  const raw = payload(json)['completion_link'] ?? payload(json)['completionLink'];
  if (isObject(raw)) return raw['url'] ?? raw['link'] ?? raw['href'] ?? raw;
  return raw;
}

/** Forme du lien reçu, pour le journal (jamais le chemin ni le jeton). */
function describeLink(raw: unknown): string {
  if (raw == null || raw === '') return 'absent';
  if (isObject(raw)) return `objet (${Object.keys(raw).join(',')})`;
  if (typeof raw !== 'string') return `non-texte (${typeof raw})`;
  if (raw.length > 1000) return `trop long (${raw.length})`;
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host} (${raw.length} car.)`;
  } catch {
    return `relatif (${raw.length} car.)`;
  }
}

function kycStatus(raw: unknown): ZiiroKycStatus {
  const s = String(raw ?? '').toLowerCase();
  if (['approved', 'verified', 'active', 'success', 'completed'].includes(s)) return 'APPROVED';
  if (['rejected', 'declined', 'failed', 'denied'].includes(s)) return 'REJECTED';
  return 'PENDING';
}

function toKyc(json: Json): ZiiroKyc {
  const p = payload(json);
  return {
    status: kycStatus(find(p, ['status', 'kyc_status'])),
    customerId: str(find(p, ['customer_id', 'customerId'])),
    reason: str(find(p, ['reason', 'rejection_reason', 'comment'])),
    completionLink: webLink(rawCompletionLink(json)),
  };
}

/** Dépôt de la vérification d'identité (photo du recto de la pièce en base64). */
export async function submitKyc(cfg: ZiiroConfig, k: CardKycInput): Promise<ZiiroKyc> {
  const json = await call(
    cfg,
    'POST',
    'bitvcard/cardkyc',
    {
      first_name: k.firstName,
      last_name: k.lastName,
      email: k.email,
      phone_number: k.phoneNumber,
      dial_code: k.dialCode,
      date_of_birth: k.dateOfBirth,
      place_of_birth: k.placeOfBirth,
      id_type: k.idType,
      id_number: k.idNumber,
      line1: k.line1,
      city: k.city,
      state: k.state,
      postal_code: k.postalCode,
      country: k.country,
      occupation: k.occupation,
      employment_status: k.employmentStatus,
      account_purpose: k.accountPurpose,
      annual_salary: k.annualSalary,
      expected_monthly_volume: k.expectedMonthlyVolume,
    },
    { id_front_image: k.idFrontImage },
  );
  const kyc = toKyc(json);
  const rawLink = rawCompletionLink(json);
  kyc.completionLink = webLink(rawLink, new URL(cfg.url).origin);
  logger.info(
    {
      shape: shape(json),
      status: String(find(payload(json), ['status', 'kyc_status']) ?? ''),
      completionLink: describeLink(rawLink),
    },
    'ZiiroPay : vérification d’identité déposée',
  );
  return kyc;
}

/** État de la vérification d'identité, par adresse e-mail. */
export async function kycStatusOf(cfg: ZiiroConfig, email: string): Promise<ZiiroKyc> {
  return toKyc(await call(cfg, 'GET', 'bitvcard/cardkycstatus', { email }));
}

// ── Cartes ─────────────────────────────────────────────────────

export type ZiiroCardStatus = 'ACTIVE' | 'FROZEN' | 'TERMINATED' | 'PENDING';

/** Carte chez ZiiroPay, sans numéro complet ni CVV (voir `revealCard`). */
export interface ZiiroCard {
  cardId: string;
  status: ZiiroCardStatus;
  customerId: string | null;
  brand: string | null;
  last4: string | null;
  expiry: string | null;
  holderName: string | null;
  balance: string | null;
}

function cardStatus(raw: unknown): ZiiroCardStatus {
  const s = String(raw ?? '').toLowerCase();
  if (['active', 'activated', 'completed', 'success'].includes(s)) return 'ACTIVE';
  if (['frozen', 'freeze', 'inactive', 'blocked'].includes(s)) return 'FROZEN';
  if (['terminated', 'terminate', 'deleted', 'closed', 'cancelled', 'canceled'].includes(s)) {
    return 'TERMINATED';
  }
  return 'PENDING';
}

function cardDetail(json: Json): Json {
  const p = payload(json);
  const d = p['card_detail'] ?? p['card'] ?? p['card_details'];
  return isObject(d) ? d : p;
}

function toCard(d: Json, fallbackId?: string): ZiiroCard {
  const balance = find(d, ['balance', 'card_balance', 'amount_available']);
  const last4 = str(find(d, ['last4', 'lastFour', 'last_four']));
  return {
    cardId: str(find(d, ['card_id', 'cardId'])) ?? fallbackId ?? '',
    status: cardStatus(find(d, ['card_status', 'status'])),
    customerId: str(find(d, ['customer_id', 'customerId'])),
    brand: str(find(d, ['card_brand', 'cardBrand', 'brand'])),
    last4: last4 ? last4.slice(-4) : null,
    expiry: str(find(d, ['expiry', 'expiry_date'])),
    holderName: str(find(d, ['card_holder_name', 'card_name', 'name_on_card'])),
    balance: balance == null ? null : String(balance),
  };
}

/** Création d'une carte pour un titulaire vérifié ; montant chargé en USD (0 : carte vide). */
export async function createCard(
  cfg: ZiiroConfig,
  input: { name: string; customerId: string; amount: string },
): Promise<{ cardId: string | null; reference: string | null }> {
  const json = await call(cfg, 'POST', 'bitvcard/create-nfc-card', {
    name: input.name,
    customer_id: input.customerId,
    amount: input.amount,
  });
  logger.info({ shape: shape(json) }, 'ZiiroPay : carte créée');
  const p = payload(json);
  return {
    // « id » seul peut être le numéro interne de ZiiroPay : en dernier recours seulement
    cardId: str(find(p, ['card_id', 'cardId']) ?? find(p, ['id'])),
    reference: str(find(p, ['reference', 'ref'])),
  };
}

/** État et solde d'une carte (le numéro et le CVV reçus ne sont pas gardés). */
export async function getCard(cfg: ZiiroConfig, cardId: string): Promise<ZiiroCard> {
  const json = await call(cfg, 'GET', 'bitvcard/fetch-nfccard-detail', { card_id: cardId });
  return toCard(cardDetail(json), cardId);
}

/** Numéro complet, CVV et expiration, pour un affichage immédiat : jamais enregistrés. */
export async function revealCard(
  cfg: ZiiroConfig,
  cardId: string,
): Promise<{ number: string | null; cvv: string | null; expiry: string | null }> {
  const d = cardDetail(
    await call(cfg, 'GET', 'bitvcard/fetch-nfccard-detail', { card_id: cardId }),
  );
  return {
    number: str(find(d, ['card_number', 'number', 'pan'])),
    cvv: str(find(d, ['cvv', 'cvc'])),
    expiry: str(find(d, ['expiry', 'expiry_date'])),
  };
}

/** Chargement (fund) ou retrait (withdraw) d'un montant en dollars. */
export async function moveFunds(
  cfg: ZiiroConfig,
  cardId: string,
  type: 'fund' | 'withdraw',
  amount: string,
): Promise<{ reference: string | null }> {
  const json = await call(cfg, 'POST', 'bitvcard/fund-withdraw-nfccard', {
    card_id: cardId,
    amount,
    type,
  });
  logger.info({ shape: shape(json), type }, 'ZiiroPay : mouvement de carte');
  return { reference: str(find(payload(json), ['reference', 'ref', 'transaction_id'])) };
}

export async function setCardStatus(
  cfg: ZiiroConfig,
  cardId: string,
  status: 'active' | 'frozen',
): Promise<void> {
  await call(cfg, 'POST', 'bitvcard/nfc-cards/status', { card_id: cardId, status });
}

export async function terminateCard(cfg: ZiiroConfig, cardId: string): Promise<void> {
  await call(cfg, 'POST', 'bitvcard/cards/terminate', { card_id: cardId });
}

export interface ZiiroCardTransaction {
  id: string | null;
  date: string | null;
  description: string;
  amount: string;
  /** Débit (achat, retrait) ou crédit (chargement, remboursement). */
  type: 'DEBIT' | 'CREDIT';
  status: string | null;
  merchant: string | null;
}

function firstArray(obj: unknown, depth = 3): unknown[] {
  if (Array.isArray(obj)) return obj;
  if (!isObject(obj) || depth < 0) return [];
  for (const v of Object.values(obj)) {
    if (Array.isArray(v)) return v;
  }
  for (const v of Object.values(obj)) {
    const found = firstArray(v, depth - 1);
    if (found.length) return found;
  }
  return [];
}

/** Mouvements de la carte (achats, chargements…), les plus récents d'abord. */
export async function cardTransactions(
  cfg: ZiiroConfig,
  cardId: string,
): Promise<ZiiroCardTransaction[]> {
  const json = await call(cfg, 'GET', 'bitvcard/nfc-card-transactions', { card_id: cardId });
  return firstArray(json)
    .filter(isObject)
    .slice(0, 100)
    .map((t) => {
      const kind = String(find(t, ['type', 'transaction_type', 'drcr']) ?? '').toLowerCase();
      const credit = /credit|fund|deposit|refund|top/.test(kind);
      const amount = String(find(t, ['amount', 'centAmount']) ?? '0').replace(/^-/, '');
      return {
        id: str(find(t, ['id', 'reference', 'transaction_id'])),
        date: str(find(t, ['created_at', 'date', 'timestamp', 'transaction_date'])),
        description: String(find(t, ['description', 'narrative', 'narration']) ?? '').slice(0, 200),
        amount,
        type: credit ? 'CREDIT' : 'DEBIT',
        status: str(find(t, ['status'])),
        merchant: str(find(t, ['merchant_name', 'merchant'])),
      } satisfies ZiiroCardTransaction;
    });
}

/** Solde principal du compte ZiiroPay de KinPay (USD), d'où partent les chargements. */
export async function mainBalance(cfg: ZiiroConfig): Promise<string | null> {
  const json = await call(cfg, 'GET', 'wallet/balance/USD');
  const b = find(json, ['balance', 'available_balance']);
  return b == null ? null : String(b);
}
