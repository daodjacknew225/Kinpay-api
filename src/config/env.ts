import { z } from 'zod';

const base64Key32 = z.string().refine((v) => Buffer.from(v, 'base64').length === 32, {
  message: 'doit contenir 32 octets encodés en base64',
});

/** Variable facultative : une valeur vide vaut « absente ». */
const optional = <T extends z.ZodType>(type: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), type.optional());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Nom de l'environnement hébergé (affiché dans les journaux) : local, recette, production. */
  APP_ENV: z.enum(['local', 'recette', 'production']).default('local'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().startsWith('mysql://', 'doit être une URL MySQL (mysql://…)'),
  WEB_ORIGIN: z.url(),

  JWT_ACCESS_SECRET: z.string().min(32, 'doit contenir au moins 32 caractères'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  COOKIE_SECURE: z.stringbool().default(true),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  TRUST_PROXY: z.string().default('1'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  KYC_ENCRYPTION_KEY: base64Key32,

  // Stockage privé des documents KYC sur le disque du serveur (docs/DECISIONS.md, D17)
  STORAGE_DIR: z.string().min(1).default('./storage'),
  FILE_URL_SECRET: z.string().min(32, 'doit contenir au moins 32 caractères'),
  FILE_URL_TTL_SECONDS: z.coerce.number().int().positive().default(300),

  // E-mails : Mailpit en local, Resend (SMTP) en recette et en production
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().positive(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().min(1),

  // Taux du marché (D28) : ExchangeRate-API, accès libre sans clé
  RATE_API_URL: z.url().default('https://open.er-api.com/v6/latest'),
  // Cours des cryptomonnaies (D31) : CoinGecko, accès public sans clé
  CRYPTO_RATE_API_URL: z.url().default('https://api.coingecko.com/api/v3'),

  // Mobile money par le partenaire SasPay (D45). Sans clé secrète, la fonction est désactivée.
  SASPAY_API_URL: z.url().default('https://api.saspay.me/api/v1'),
  SASPAY_SECRET_KEY: optional(z.string().min(10)),
  SASPAY_WEBHOOK_SECRET: optional(z.string().min(10)),
  // Garde-fous hors production quand l'API appelée est la vraie (argent réel) : montant maximum
  // par opération et numéros autorisés (séparés par des virgules, format +243…)
  SASPAY_TEST_MAX_AMOUNT: optional(z.coerce.number().positive()),
  /** Plafond par opération en USD (carte, crypto) hors production ; sans lui, carte et crypto restent fermées. */
  SASPAY_TEST_MAX_AMOUNT_USD: optional(z.coerce.number().positive()),
  SASPAY_TEST_ALLOWED_PHONES: optional(z.string()),
  // Crypto money par le partenaire Fondeka (D50). Sans clé ni identifiant Business : désactivée.
  FONDEKA_API_URL: z.url().default('https://api.fondeka.com'),
  FONDEKA_BUSINESS_ID: optional(z.string().regex(/^\d+$/)),
  FONDEKA_API_KEY: optional(z.string().min(10)),
  FONDEKA_WEBHOOK_SECRET: optional(z.string().min(10)),
  /** Plafond par opération en USD avec une clé LIVE hors production ; sans lui, crypto fermée. */
  FONDEKA_TEST_MAX_AMOUNT_USD: optional(z.coerce.number().positive()),
  /** Clé LIVE hors production SANS plafond : choix explicite du porteur (opérations réelles). */
  FONDEKA_ALLOW_LIVE_UNCAPPED: optional(z.stringbool()),
  // Cartes virtuelles par l'émetteur ZiiroPay (D51). Sans clé secrète, le service est fermé.
  ZIIROPAY_API_URL: z.url().default('https://www.ziiropay.com/api'),
  ZIIROPAY_SECRET_KEY: optional(z.string().min(10)),
  /** sandbox (test, argent fictif) ou live ; live hors production exige un plafond. */
  ZIIROPAY_MODE: z.enum(['sandbox', 'live']).default('sandbox'),
  /** Plafond par chargement de carte (USD) en mode live hors production ; sans lui, service fermé. */
  ZIIROPAY_TEST_MAX_AMOUNT_USD: optional(z.coerce.number().positive()),
  // Délai après lequel une opération sans réponse est revérifiée puis, si besoin, déclarée échouée
  MOBILE_MONEY_TIMEOUT_MINUTES: z.coerce.number().int().positive().default(15),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Variables d'environnement validées (lève une erreur explicite au démarrage si invalides). */
export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')} : ${i.message}`)
      .join('\n');
    throw new Error(`Configuration invalide. Vérifiez le fichier .env :\n${details}`);
  }
  cached = parsed.data;
  return cached;
}

/** Réservé aux tests : force la relecture de process.env. */
export function resetEnvCache(): void {
  cached = undefined;
}
