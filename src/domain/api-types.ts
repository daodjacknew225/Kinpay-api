/**
 * Formes des réponses de l'API (DTO), partagées avec le front.
 */
import type {
  AdminStatus,
  AuditType,
  CurrencyCode,
  FeeOperation,
  FeePayer,
  FeeTierType,
  KycLevel,
  RateSource,
} from './enums';
import type { PermissionKey } from './permissions';

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface MeResponse {
  id: string;
  firstName: string;
  lastName: string;
  /** « Chadrack KALUME » */
  fullName: string;
  /** « CK » */
  initials: string;
  email: string;
  role: { id: string; name: string; key: string | null };
  permissions: PermissionKey[];
  mustChangePassword: boolean;
  /** Pastilles du menu latéral ; null si l'administrateur n'a pas la permission de voir l'écran. */
  counters: { kycPending: number | null };
}

export interface LoginResponse {
  accessToken: string;
  /** Durée de validité du jeton d'accès, en secondes. */
  expiresIn: number;
  me: MeResponse;
}

export type RefreshResponse = LoginResponse;

export interface RoleDto {
  id: string;
  key: string | null;
  name: string;
  description: string | null;
  isSystem: boolean;
  adminCount: number;
  permissions: PermissionKey[];
}

export interface AdminDto {
  id: string;
  firstName: string;
  lastName: string;
  shortName: string;
  email: string;
  status: AdminStatus;
  role: { id: string; name: string };
  lastLoginAt: string | null;
  lastActiveAt: string | null;
  createdAt: string;
  /** Fin du blocage après 5 essais incorrects ; null si le compte n'est pas bloqué. */
  lockedUntil: string | null;
  /** Expiration du mot de passe temporaire de l'invitation (statut INVITED) ; null sinon. */
  invitationExpiresAt: string | null;
  /** Vrai tant que l'invité ne s'est jamais connecté : l'invitation peut être annulée. */
  canDelete: boolean;
}

export interface AuditLogDto {
  id: string;
  createdAt: string;
  /** « C. Kalume », ou null si l'action n'a pas d'auteur identifié (« Inconnu »). */
  adminName: string | null;
  adminId: string | null;
  type: AuditType;
  action: string;
  actionLabel: string;
  targetType: string | null;
  targetId: string | null;
  targetLabel: string | null;
  detail: string | null;
  /** Adresse IP masquée au dernier octet. */
  ip: string;
}

export interface AuditListResponse extends Paginated<AuditLogDto> {
  /** Administrateurs proposés dans le filtre. */
  admins: { id: string; name: string }[];
}

// ── Paramètres : devises, taux, frais, plafonds KYC, modules ──
// Les montants sont des chaînes décimales (« 2850.5 ») pour ne rien perdre en précision ; null = à définir.

export interface CurrencyDto {
  code: CurrencyCode;
  name: string;
  symbol: string;
  isDefault: boolean;
  isActive: boolean;
}

export interface ExchangeRateDto {
  base: CurrencyCode;
  quote: CurrencyCode;
  buy: string;
  sell: string;
  source: RateSource;
  createdAt: string;
  /** Nom complet de l'auteur, null si inconnu. */
  createdBy: string | null;
}

/** Plage de frais (D29) : à partir de `from`, frais `value` en % ou fixe. */
export interface FeeTierDto {
  from: string;
  type: FeeTierType;
  value: string;
}

export interface FeeDto {
  operation: FeeOperation;
  currency: CurrencyCode;
  /** Plages triées par seuil ; vide = frais à définir. */
  tiers: FeeTierDto[];
  payer: FeePayer;
  updatedAt: string;
  updatedBy: string | null;
}

export interface KycLimitDto {
  level: KycLevel;
  currency: CurrencyCode;
  perTransaction: string | null;
  perDay: string | null;
  maxBalance: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

export interface ModuleDto {
  key: string;
  name: string;
  phase: number;
  enabled: boolean;
  updatedAt: string;
  updatedBy: string | null;
}

/** Taux du marché (ExchangeRate-API, D28) : 1 base = rate quote. */
export interface MarketRateDto {
  base: CurrencyCode;
  quote: CurrencyCode;
  rate: string;
  providerUpdatedAt: string;
  provider: string;
  providerUrl: string;
}

/**
 * GET /admin/settings/currencies/:code — tout ce qui concerne une devise (fenêtres « Taux & Frais »
 * et « Plafonds KYC »). rate vaut null pour la devise de référence ; fees et limits valent null
 * sans la permission « Frais et limites : voir ».
 */
export interface CurrencyDetailDto {
  currency: CurrencyDto;
  /** Devise de référence (CDF) : pas de taux. */
  isReference: boolean;
  rate: { current: ExchangeRateDto | null; history: ExchangeRateDto[] } | null;
  fees: FeeDto[] | null;
  limits: KycLimitDto[] | null;
}

/** GET /admin/settings — une section vaut null si le rôle n'a pas la permission « Voir » correspondante. */
export interface SettingsResponse {
  /** Devises et taux : écran CURRENCIES. */
  currencies: CurrencyDto[] | null;
  exchangeRate: { current: ExchangeRateDto | null; history: ExchangeRateDto[] } | null;
  /** Frais et plafonds KYC : écran FEES. */
  fees: FeeDto[] | null;
  limits: KycLimitDto[] | null;
  /** Modules : écran MODULES. */
  modules: ModuleDto[] | null;
}
