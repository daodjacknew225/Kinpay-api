/**
 * Formes des réponses de l'API (DTO), partagées avec le front.
 */
import type {
  AccountStatus,
  AccountType,
  AdminStatus,
  AuditType,
  CurrencyCode,
  CurrencyKind,
  FeeOperation,
  FeePayer,
  FeeTierType,
  HostedMethod,
  IdType,
  InternalWalletKind,
  KycChecklistItem,
  KycDocumentKind,
  KycLevel,
  KycProfile,
  KycReason,
  KycStatus,
  LedgerChannel,
  LedgerTransactionType,
  MobileMoneyDirection,
  MobileMoneyOperator,
  MobileMoneyStatus,
  NfcChipStatus,
  PartnerMethod,
  PartnerNetwork,
  PartnerOperator,
  NfcTransactionStatus,
  RateSource,
  CardHolderStatus,
  VirtualCardOperationKind,
  VirtualCardStatus,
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
  /** Photo de profil (lien signé de 5 min) ; null = initiales (D35). */
  photoUrl: string | null;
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
  /** Photo de profil (lien signé de 5 min) ; null = initiales (D35). */
  photoUrl: string | null;
}

/** Invitation, renvoi ou lien de mot de passe : l'e-mail est-il parti ? (D37) */
export interface AdminMailResultDto extends AdminDto {
  emailSent: boolean;
}

export interface AuditLogDto {
  id: string;
  createdAt: string;
  /** « C. Kalume », ou null si l'action n'a pas d'auteur identifié (« Inconnu »). */
  adminName: string | null;
  /** Photo de l'auteur (lien signé de 5 min) ; null = initiales. */
  adminPhotoUrl: string | null;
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
  /** Monnaie ou cryptomonnaie (D31). */
  kind: CurrencyKind;
  name: string;
  symbol: string;
  /** Décimales des montants (2 pour CDF, 8 pour BTC). */
  decimals: number;
  /** Adresse publique du logo (avec un numéro de version), null s'il n'y en a pas. */
  logoUrl: string | null;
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

/** Taux du marché (ExchangeRate-API pour une monnaie, CoinGecko pour une crypto ; D28, D31) : 1 base = rate quote. */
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

// ── Comptes : clients, agents, marchands (sprint 2) ──

/** Ligne du tableau des comptes. */
export interface AccountListItemDto {
  id: string;
  type: AccountType;
  /** Raison sociale d'un marchand, sinon « Prénom Nom ». */
  displayName: string;
  email: string | null;
  /** E.164 : « +243814452010 ». */
  phone: string;
  kycLevel: KycLevel;
  /** Un dossier KYC attend une décision (en attente ou complément demandé). */
  kycPending: boolean;
  status: AccountStatus;
  createdAt: string;
  /** Photo (logo pour un marchand, lien signé de 5 min), comme sur la fiche (D33, D40) ; null = initiales. */
  photoUrl: string | null;
  /** Le titulaire a activé son espace (code PIN choisi) (D43). */
  activated: boolean;
}

export interface AccountListResponse extends Paginated<AccountListItemDto> {
  /** Compteurs des onglets, avec les mêmes filtres (hors type). */
  counts: Record<AccountType, number>;
}

/** Ligne de l'historique administratif d'un compte (tiré du journal d'audit). */
export interface AccountHistoryEntryDto {
  id: string;
  createdAt: string;
  action: string;
  actionLabel: string;
  detail: string | null;
  /** « M. Lukusa » ; null = application mobile ou auteur inconnu. */
  author: string | null;
}

export interface InternalNoteDto {
  id: string;
  body: string;
  createdAt: string;
  /** « M. Lukusa ». */
  author: string;
}

/** Plafonds du niveau KYC du compte, pour une devise active ; null = à définir. */
export interface AccountLimitDto {
  currency: CurrencyCode;
  kind: CurrencyKind;
  name: string;
  symbol: string;
  logoUrl: string | null;
  /** Décimales de la devise, pour l'affichage. */
  decimals: number;
  perTransaction: string | null;
  perDay: string | null;
  maxBalance: string | null;
}

export interface AccountKycDocumentDto {
  kind: KycDocumentKind;
  label: string;
  /** Lien signé valable 5 minutes. */
  url: string;
}

/** Dernier dossier KYC validé. */
export interface AccountKycDto {
  level: KycLevel;
  idTypeLabel: string;
  /** « •••• 4821 » */
  idNumberMasked: string;
  approvedAt: string | null;
  approvedBy: string | null;
  /** null sans la permission « Validation KYC : voir ». */
  documents: AccountKycDocumentDto[] | null;
}

/** Espace web : dernier dossier KYC du titulaire (D52), sans photos ni numéro complet. */
export interface SpaceKycSubmissionDto {
  id: string;
  status: KycStatus;
  requestedLevel: number;
  idType: IdType;
  idTypeLabel: string;
  /** « •••• 4821 » */
  idNumberMasked: string;
  /** Motif d'un refus ou d'une demande de complément. */
  reason: KycReason | null;
  reasonLabel: string | null;
  submittedAt: string;
  reviewedAt: string | null;
  /** Documents au dossier (types seulement). */
  documents: { kind: KycDocumentKind; label: string }[];
}

/** GET /me/kyc — vérification d'identité du titulaire (D52). */
export interface SpaceKycDto {
  kycLevel: KycLevel;
  /** Niveaux qui peuvent être demandés (vide : niveau maximal atteint). */
  levels: (1 | 2)[];
  /** Photos demandées pour ce type de compte. */
  requiredDocuments: KycDocumentKind[];
  /** Le compte n'a pas de date de naissance : à indiquer avec le dossier. */
  birthDateRequired: boolean;
  /** Un dossier ou un complément peut être déposé maintenant. */
  canSubmit: boolean;
  /** Dernier dossier déposé, ou null. */
  submission: SpaceKycSubmissionDto | null;
}

/** GET /admin/accounts/:id */
/** Un dossier KYC dans la fiche d'un compte (D37) ; le détail s'ouvre dans « Validation KYC ». */
export interface AccountKycSubmissionDto {
  id: string;
  status: KycStatus;
  requestedLevel: number;
  /** « niveau 1 demandé », « niveau agent », « RCCM + identité » */
  requestLabel: string;
  submittedAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  reasonLabel: string | null;
}

export interface AccountDetailDto {
  id: string;
  type: AccountType;
  displayName: string;
  firstName: string | null;
  lastName: string | null;
  businessName: string | null;
  phone: string;
  email: string | null;
  /** AAAA-MM-JJ */
  birthDate: string | null;
  address: string | null;
  commune: string | null;
  city: string | null;
  status: AccountStatus;
  blockReason: string | null;
  blockedAt: string | null;
  kycLevel: KycLevel;
  kycPending: boolean;
  /** Dossier KYC qui attend une décision ou un complément (D36), sinon null. */
  openKyc: { id: string; status: 'PENDING' | 'INFO_REQUESTED' } | null;
  /** Le titulaire doit choisir un nouveau code PIN à sa prochaine connexion. */
  pinResetRequired: boolean;
  /** Espace activé : code PIN choisi (D43). */
  activated: boolean;
  activatedAt: string | null;
  /** Code d'activation remis et pas encore utilisé : date d'expiration, sinon null. */
  activationCodeExpiresAt: string | null;
  /** Connexion bloquée après 5 essais incorrects, jusqu'à cette date. */
  pinLockedUntil: string | null;
  createdAt: string;
  /** null = inscription par le titulaire lui-même (en ligne ou application mobile). */
  createdBy: string | null;
  /**
   * Photo (lien signé de 5 min) : téléversée par l'équipe, sinon selfie du dernier dossier KYC validé
   * (visible avec « Validation KYC : voir ») ; null = initiales (D33). Pour un marchand, c'est son
   * logo, toujours téléversé : jamais le selfie du gérant (D40).
   */
  photo: { url: string; source: 'UPLOAD' | 'KYC' } | null;
  lastLoginAt: string | null;
  kyc: AccountKycDto | null;
  /** Tous les dossiers KYC du compte, du plus récent au plus ancien (D37). */
  kycSubmissions: AccountKycSubmissionDto[];
  limits: AccountLimitDto[];
  history: AccountHistoryEntryDto[];
  notes: InternalNoteDto[];
}

// ── Puces NFC (D34) ──

/** Client titulaire d'une puce, tel qu'affiché dans les listes. */
export interface NfcChipOwnerDto {
  id: string;
  displayName: string;
  phone: string;
  status: AccountStatus;
}

export interface NfcChipDto {
  id: string;
  /** Hexadécimal majuscule sans séparateur (« 04A23B1C5D6E80 »). */
  uid: string;
  label: string | null;
  status: NfcChipStatus;
  /** Motif du dernier changement de statut. */
  statusReason: string | null;
  statusChangedAt: string | null;
  createdAt: string;
  /** « M. Lukusa » ; null si inconnu. */
  createdBy: string | null;
  account: NfcChipOwnerDto;
  /** Nouvelle puce, si celle-ci a été remplacée. */
  replacedBy: { id: string; uid: string } | null;
}

export interface NfcChipListResponse extends Paginated<NfcChipDto> {
  /** Nombre de puces par statut, avec les mêmes filtres (hors statut). */
  counts: Record<NfcChipStatus, number>;
}

/** GET /admin/nfc/chips/:id — la puce et son historique (journal d'audit). */
export interface NfcChipDetailDto extends NfcChipDto {
  history: AccountHistoryEntryDto[];
}

export interface NfcTransactionDto {
  id: string;
  createdAt: string;
  chip: { id: string; uid: string; label: string | null };
  account: { id: string; displayName: string };
  merchant: { id: string; displayName: string } | null;
  amount: string;
  currency: CurrencyCode;
  fee: string;
  feePayer: FeePayer;
  status: NfcTransactionStatus;
  failureReason: string | null;
}

export interface NfcTransactionListResponse extends Paginated<NfcTransactionDto> {
  /** Frais prélevés (paiements réussis) par devise, avec les mêmes filtres. */
  feeTotals: { currency: CurrencyCode; total: string }[];
}

// ── Validation KYC (D36) ──

/** Ligne de la file d'attente. */
export interface KycQueueItemDto {
  id: string;
  status: KycStatus;
  profile: KycProfile;
  requestedLevel: KycLevel;
  /** « niveau 1 demandé », « niveau agent », « RCCM + identité ». */
  requestLabel: string;
  /** Dépôt (ou dernier complément) : sert à l'ancienneté. */
  submittedAt: string;
  account: { id: string; displayName: string; type: AccountType };
}

export interface KycQueueResponse extends Paginated<KycQueueItemDto> {
  /** Dossiers par profil, avec le même statut. */
  counts: Record<KycProfile, number>;
}

export interface KycDocumentDto {
  id: string;
  kind: KycDocumentKind;
  label: string;
  /** Lien signé valable 5 minutes. */
  url: string;
}

/** GET /admin/kyc/:id — dossier complet pour l'examen. */
export interface KycSubmissionDto extends KycQueueItemDto {
  account: {
    id: string;
    displayName: string;
    type: AccountType;
    phone: string;
    kycLevel: KycLevel;
    createdAt: string;
    firstName: string | null;
    lastName: string | null;
    businessName: string | null;
    birthDate: string | null;
    commune: string | null;
    city: string | null;
  };
  idType: IdType;
  idTypeLabel: string;
  /** « •••• 4821 » */
  idNumberMasked: string;
  checklist: Record<KycChecklistItem, boolean>;
  reason: KycReason | null;
  reasonLabel: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  documents: KycDocumentDto[];
  history: AccountHistoryEntryDto[];
}

// ── Tableau de bord (Sprint 3, D38) ──

/** Dossier de la file KYC tel que le tableau de bord l'affiche (titulaire et téléphone). */
export interface DashboardKycItemDto {
  id: string;
  profile: KycProfile;
  /** « niveau 1 demandé », « niveau agent », « RCCM + identité ». */
  requestLabel: string;
  /** Dépôt (ou dernier complément) : sert à l'ancienneté. */
  submittedAt: string;
  account: { id: string; displayName: string; type: AccountType; phone: string };
}

/** Clients répartis par statut : chaque client compté une fois, un client bloqué l'est d'abord. */
export interface DashboardClientsByStatusDto {
  /** Niveau 1 ou 2, sans dossier ouvert. */
  verified: number;
  /** Un dossier en attente ou en attente de complément. */
  pending: number;
  /** Niveau 0, sans dossier ouvert. */
  none: number;
  blocked: number;
}

/** Inscriptions d'un jour (heure de Kinshasa), par type de compte. */
export interface DashboardSignupDayDto {
  /** « AAAA-MM-JJ ». */
  date: string;
  clients: number;
  agents: number;
  merchants: number;
}

export interface DashboardAccountsDto {
  /** newThisWeek : inscrits ces 7 derniers jours, aujourd'hui compris (heure de Kinshasa). */
  clients: { total: number; newThisWeek: number };
  /** Actifs = statut ACTIVE (D8). */
  agents: { total: number; active: number };
  /** En cours d'activation = dossier KYC en attente ou en attente de complément (D8). */
  merchants: { total: number; activating: number };
  clientsByStatus: DashboardClientsByStatusDto;
  /** Inscriptions des 30 derniers jours, du plus ancien à aujourd'hui. */
  signups: DashboardSignupDayDto[];
}

export interface DashboardKycDto {
  /** Dossiers en attente : même nombre que la pastille du menu. */
  pending: number;
  /** Dont en attente depuis plus de 48 h. */
  late: number;
  /** En attente d'un complément du titulaire. */
  infoRequested: number;
  /** Validés ces 7 derniers jours. */
  approvedThisWeek: number;
  /** Les 5 plus anciens de la file. */
  oldest: DashboardKycItemDto[];
}

/** Puces et paiements NFC (D34). */
export interface DashboardNfcDto {
  activeChips: number;
  /** Puces enregistrées ces 7 derniers jours. */
  newChipsThisWeek: number;
  payments: {
    /** Paiements réussis ces 7 derniers jours. */
    count: number;
    /** Paiements réussis les 7 jours d'avant (évolution). */
    previousCount: number;
    /** Montants des paiements réussis ces 7 derniers jours, par devise (chaînes décimales). */
    volumes: { currency: CurrencyCode; total: string }[];
  };
  /** 5 derniers paiements, tous statuts. */
  recentPayments: NfcTransactionDto[];
}

export interface DashboardDto {
  /** Heure du calcul. */
  generatedAt: string;
  /** null sans « Comptes : voir ». */
  accounts: DashboardAccountsDto | null;
  /** null sans « Validation KYC : voir ». */
  kyc: DashboardKycDto | null;
  /** null sans « Puces NFC : voir ». */
  nfc: DashboardNfcDto | null;
  /** 5 dernières actions des administrateurs, hors connexions ; null sans « Journal d'audit : voir ». */
  recentActivity: AuditLogDto[] | null;
}

// ── Portefeuilles et grand livre (D41) ──

/** Transaction du grand livre, vue d'une liste. */
export interface LedgerTransactionDto {
  id: string;
  /** « KP-20261206-000123 » */
  reference: string;
  type: LedgerTransactionType;
  currency: CurrencyCode;
  amount: string;
  fee: string;
  commission: string;
  /** Effet sur le compte concerné : crédit ou débit ; null si aucun compte n'est concerné. */
  direction: 'CREDIT' | 'DEBIT' | null;
  account: { id: string; displayName: string; type: AccountType } | null;
  /** Dépôt ou retrait : chez un agent ou par mobile money (D42). */
  channel: LedgerChannel | null;
  /** Agent chez qui le dépôt ou le retrait a eu lieu. */
  agent: { id: string; displayName: string } | null;
  /** Envoi entre clients (C1) : bénéficiaire (l'expéditeur est le compte concerné). */
  recipient: { id: string; displayName: string } | null;
  operator: MobileMoneyOperator | null;
  /** Référence du versement, du reçu signé, de l'opérateur… */
  externalRef: string | null;
  reason: string | null;
  createdAt: string;
  createdBy: string | null;
  /** Contre-passation : la transaction qu'elle annule. */
  reverses: { id: string; reference: string } | null;
  /** La contre-passation qui annule cette transaction. */
  reversedBy: { id: string; reference: string } | null;
}

export type LedgerTransactionListResponse = Paginated<LedgerTransactionDto>;

/** Écriture : mouvement signé sur un portefeuille (la somme d'une transaction vaut zéro). */
export interface LedgerEntryDto {
  id: string;
  wallet: {
    id: string;
    /** Nom du compte, ou du compte interne (« Trésorerie KinPay »…) */
    label: string;
    accountId: string | null;
    internalKind: InternalWalletKind | null;
  };
  amount: string;
  balanceAfter: string;
}

/** GET /admin/transactions/:id */
export interface LedgerTransactionDetailDto extends LedgerTransactionDto {
  entries: LedgerEntryDto[];
}

/** Solde d'un compte dans une devise (zéro tant qu'aucune opération n'a eu lieu). */
export interface WalletDto {
  currency: CurrencyCode;
  symbol: string;
  decimals: number;
  balance: string;
  /** Devise désactivée : solde conservé, plus aucune opération. */
  currencyActive: boolean;
}

/** GET /admin/accounts/:id/wallets — soldes et dernières transactions du compte. */
export interface AccountWalletsDto {
  wallets: WalletDto[];
  recent: LedgerTransactionDto[];
}

/** GET /admin/transactions/ledger-check — contrôle d'équilibre du grand livre. */
export interface LedgerCheckDto {
  ok: boolean;
  checkedAt: string;
  /** Somme de tous les soldes par devise : zéro si le grand livre est équilibré. */
  currencies: { currency: CurrencyCode; total: string; ok: boolean }[];
  /** Portefeuilles dont le solde diffère de la somme de leurs écritures. */
  mismatches: {
    walletId: string;
    label: string;
    currency: CurrencyCode;
    balance: string;
    entriesTotal: string;
  }[];
  /** Transactions dont les écritures ne s'annulent pas. */
  unbalancedTransactions: { id: string; reference: string }[];
}

/** GET /admin/transactions/fee-quote — frais d'un dépôt ou d'un retrait avant confirmation. */
export interface FeeQuoteDto {
  fee: string;
  /** Dépôt : montant crédité au compte (montant − frais) ; retrait : montant débité (montant + frais). */
  accountAmount: string;
}

/** Réponse d'une opération : la transaction créée (ou déjà créée avec la même clé). */
export interface LedgerOperationResultDto {
  id: string;
  reference: string;
}

// ── Espaces web des titulaires (D43) ─────────────────────────

/** POST /admin/accounts/:id/activation-code — code affiché une seule fois. */
export interface ActivationCodeDto {
  /** 8 chiffres */
  code: string;
  expiresAt: string;
}

/** Titulaire connecté à son espace. */
export interface SpaceMeDto {
  id: string;
  type: AccountType;
  displayName: string;
  firstName: string | null;
  lastName: string | null;
  businessName: string | null;
  phone: string;
  email: string | null;
  kycLevel: KycLevel;
  createdAt: string;
  /** Dernière connexion à l’espace (celle-ci comprise). */
  lastLoginAt: string | null;
  /**
   * Photo de profil (lien signé de 5 min), la même que sur la console : téléversée par l'équipe,
   * sinon selfie du dernier dossier KYC validé ; pour un marchand, son logo seulement (D33, D40) ;
   * null = initiales.
   */
  photoUrl: string | null;
}

export interface SpaceLoginResponse {
  accessToken: string;
  /** Durée de validité du jeton d'accès, en secondes. */
  expiresIn: number;
  me: SpaceMeDto;
}

/** Transaction vue par le titulaire : sans auteur, motif interne ni écritures de KinPay. */
export interface SpaceTransactionDto {
  id: string;
  reference: string;
  type: LedgerTransactionType;
  currency: string;
  /** Montant de l'opération. */
  amount: string;
  fee: string;
  /** Effet sur le portefeuille du titulaire : montant crédité ou débité (frais compris). */
  net: string;
  direction: 'CREDIT' | 'DEBIT' | null;
  channel: LedgerChannel | null;
  operator: MobileMoneyOperator | null;
  /**
   * Autre partie : l'agent pour un client, le client servi pour un agent ; pour un envoi, le
   * bénéficiaire (vu par l'expéditeur) ou l'expéditeur (vu par le bénéficiaire).
   */
  counterpart: string | null;
  /** Envoi entre clients : note de l'expéditeur. */
  note: string | null;
  externalRef: string | null;
  createdAt: string;
  /** Annulée par une contre-passation. */
  reversed: boolean;
  /** Référence de la transaction annulée (contre-passation). */
  reverses: string | null;
}

export interface SpaceTransactionDetailDto extends SpaceTransactionDto {
  /** Solde du portefeuille juste après la transaction. */
  balanceAfter: string | null;
}

export type SpaceTransactionListResponse = Paginated<SpaceTransactionDto>;

/** Entrées et sorties du mois en cours (jour de Kinshasa), par devise. */
export interface SpaceMonthTotalsDto {
  currency: string;
  /** Total crédité sur le portefeuille. */
  received: string;
  /** Total débité (frais compris). */
  sent: string;
}

export interface SpaceWalletsDto {
  wallets: WalletDto[];
  recent: SpaceTransactionDto[];
  /** Devises ayant eu un mouvement ce mois-ci (C1). */
  month: SpaceMonthTotalsDto[];
}

/** POST /me/transfers/preview : ce que le client confirme avec son code PIN. */
export interface TransferPreviewDto {
  recipient: { name: string; phone: string };
  currency: string;
  amount: string;
  fee: string;
  /** Montant débité : montant + frais. */
  total: string;
  /** Destinataire déjà dans le carnet. */
  saved: boolean;
}

/** Destinataire enregistré dans le carnet du client (C1). */
export interface SavedRecipientDto {
  id: string;
  name: string;
  phone: string;
  nickname: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

// ─── Mobile money par le partenaire de paiement (D45) ──────────

/** Disponibilité du mobile money par le partenaire, pour l'affichage des écrans. */
/** Pays proposé au client pour le mobile money (D47) : RDC d'abord, puis les pays ouverts. */
/** Réseau d'un pays, avec son ouverture chez le partenaire pour ce compte marchand (D47). */
export interface MobileMoneyNetworkDto extends PartnerNetwork {
  /** Ouvert à l'ajout d'argent. */
  deposit: boolean;
  /** Ouvert à l'envoi vers mobile money. */
  withdrawal: boolean;
  /** Code de paiement à générer sur le téléphone avant de payer (Orange Côte d'Ivoire…). */
  otpRequired: boolean;
  otpInstructions: string | null;
}

export interface MobileMoneyCountryDto {
  code: string;
  name: string;
  /** Devise du pays : le montant payé ou envoyé est dans cette devise. */
  currency: string;
  dialCode: string;
  networks: MobileMoneyNetworkDto[];
}

export interface MobileMoneyAvailabilityDto {
  enabled: boolean;
  /** Devise du mobile money en RDC (CDF). */
  currency: string;
  /** Pays ouverts (D47), RDC en premier. */
  countries: MobileMoneyCountryDto[];
  /** Portefeuilles que le client peut créditer ou débiter (monnaies actives). */
  walletCurrencies: string[];
  operators: PartnerOperator[];
  /** Garde-fous d'un environnement de test branché sur l'API réelle. */
  testMaxAmount: string | null;
  /** Dépôts par carte bancaire et en crypto, en USD, sur la page du partenaire (D46). */
  hosted: {
    methods: HostedMethod[];
    currency: string;
    testMaxAmount: string | null;
  };
}

/**
 * Crypto d'une opération (D50) : jeton et réseau ; adresse de la facture (dépôt) ou du destinataire
 * (envoi) ; quantité de jetons à payer ou envoyée (null tant que Fondeka ne l'a pas donnée).
 */
export interface CryptoDetailsDto {
  asset: string;
  assetName: string;
  network: string;
  networkName: string;
  address: string | null;
  amount: string | null;
  /** Expiration de la facture (dépôt) : ne plus payer après. */
  expiresAt: string | null;
  invoiceUrl: string | null;
}

/** Paire crypto / réseau proposée (D50). */
export interface CryptoOfferDto {
  /** « USDT:TRC20 » */
  code: string;
  asset: string;
  assetName: string;
  network: string;
  networkName: string;
  /** Aide au format d'adresse (« commence par T »). */
  addressHint: string;
  /** Logo de la crypto choisi dans la console (commun à ses réseaux) ; null = pastille par défaut. */
  logoUrl: string | null;
  /** Ouverte à la réception (« Recevoir », facture). */
  deposit: boolean;
  /** Ouverte à l'envoi vers une adresse. */
  withdrawal: boolean;
}

/** Devise possible pour un dépôt en crypto, avec son minimum (10 $ ou l'équivalent). */
export interface CryptoDepositCurrencyDto {
  currency: string;
  /** Minimum dans cette devise ; null si le cours du dollar n'est pas saisi (contrôle par le partenaire). */
  min: string | null;
}

/** Crypto money ouverte ou non, et paires proposées. */
export interface CryptoAvailabilityDto {
  enabled: boolean;
  /** Envoi et prix : dollars. */
  currency: string;
  /** Paires ouvertes à la réception ou à l'envoi (voir deposit / withdrawal). */
  offers: CryptoOfferDto[];
  /** Devises possibles pour « Recevoir » (portefeuille crédité). */
  depositCurrencies: CryptoDepositCurrencyDto[];
  /** Plafond par opération (clé réelle hors production), sinon null. */
  testMaxAmount: string | null;
  /** Environnement de test du partenaire (argent virtuel). */
  sandbox: boolean;
}

/** Frais d'une opération crypto, avant confirmation (montants dans `currency` : dollars ou francs). */
export interface CryptoQuoteDto {
  currency: string;
  amount: string;
  /** Frais du partenaire (Fondeka), payés par le client. */
  providerFee: string;
  /** Frais KinPay. */
  fee: string;
  /** Dépôt : crédité sur le compte (montant − frais KinPay) ; envoi : débité (montant + frais). */
  accountAmount: string;
  /** Dépôt : à payer en crypto, en dollars (montant + frais du partenaire) ; envoi : = montant. */
  payAmount: string;
}

/** Prix du marché d'une crypto, en dollars (CoinGecko). */
export interface CryptoPriceDto {
  asset: string;
  price: string;
  /** Variation sur 24 heures, en pourcentage (ex. « -1.25 ») ; null si inconnue. */
  change24h: string | null;
  updatedAt: string;
}

/** Prix des cryptos proposées aux clients (indicatifs : l'opération est en dollars). */
export interface CryptoPricesDto {
  currency: string;
  prices: CryptoPriceDto[];
  provider: string;
  providerUrl: string;
}

/** Courbe de prix d'une crypto : points (horodatage en ms, prix en dollars), du plus ancien au plus récent. */
export interface CryptoChartDto {
  asset: string;
  range: string;
  currency: string;
  points: { t: number; price: number }[];
}

/** Console : paires ouvertes et catalogue des paires possibles. */
export interface CryptoOffersSettingsDto {
  /** Ouvertes à la réception. */
  offers: string[];
  /** Ouvertes à l'envoi. */
  withdrawalOffers: string[];
  catalogue: CryptoOfferDto[];
}

/** Opération mobile money : encaissement (dépôt) ou retrait vers un numéro. */
export interface MobileMoneyOperationDto {
  id: string;
  direction: MobileMoneyDirection;
  status: MobileMoneyStatus;
  /** Mobile money, carte bancaire ou crypto (D46). */
  method: PartnerMethod;
  currency: string;
  amount: string;
  /** Frais KinPay, payés par le client. */
  fee: string;
  /** Dépôt : montant crédité (montant − frais) ; retrait : montant débité (montant + frais). */
  accountAmount: string;
  /** Mobile money seulement (opérateur : RDC seulement). */
  operator: MobileMoneyOperator | null;
  phone: string | null;
  /** Pays du numéro (D47) ; carte et crypto : CD. */
  country: string;
  /** Réseau du partenaire et son nom (ex. orange_ci, « Orange Money ») ; null : carte, crypto. */
  network: string | null;
  networkName: string | null;
  /**
   * Côté pays (D47) : devise, montant payé ou envoyé et frais dans cette devise ; taux appliqué
   * (1 unité de la devise du pays = `rate` unités de `currency`). Même devise : rate = « 1 ».
   * `currency`, `amount`, `fee`, `accountAmount` restent dans la devise du portefeuille.
   */
  localCurrency: string;
  localAmount: string;
  localFee: string;
  rate: string;
  /** Page de paiement à ouvrir (carte, crypto, ou opérateur qui ne pousse pas la demande). */
  checkoutUrl: string | null;
  /** Crypto money (D50) : instructions de la facture ou destinataire de l'envoi ; sinon null. */
  crypto: CryptoDetailsDto | null;
  failureReason: string | null;
  note: string | null;
  /** Transaction KinPay (dépôt confirmé, ou retrait réservé dès la demande). */
  transactionId: string | null;
  transactionRef: string | null;
  createdAt: string;
  completedAt: string | null;
}

/** Frais et conversion d'une opération mobile money avant confirmation (D45, D47). */
export interface MobileMoneyQuoteDto extends FeeQuoteDto {
  /** Devise du portefeuille (frais et montant du compte ci-dessus). */
  currency: string;
  localCurrency: string;
  /** Frais dans la devise du pays. */
  localFee: string;
  rate: string;
}

/**
 * Console : cours automatiques (D48). Chaque jour, le cours du marché (ExchangeRate-API) de chaque
 * devise, moins la marge à l'achat et plus la marge à la vente.
 */
export interface RateAutomationDto {
  enabled: boolean;
  /** Marge en %, appliquée de part et d'autre du cours du marché. */
  margin: string;
  /** Devises mises à jour : dollar et devises des pays du mobile money. */
  currencies: string[];
  /** Dernière mise à jour réussie (null : jamais). */
  lastRunAt: string | null;
  /** Échec de la dernière tentative (null : elle a réussi). */
  lastError: string | null;
  /** Activés mais sans mise à jour réussie depuis plus de 3 jours. */
  stale: boolean;
}

/** Console : pays du partenaire, avec son taux et ses grilles de frais (D47). */
export interface PartnerCountryDto {
  code: string;
  name: string;
  currency: string;
  dialCode: string;
  networks: PartnerNetwork[];
  /** RDC : toujours actif, frais de la grille « Mobile money », pas de taux. */
  home: boolean;
  isActive: boolean;
  /** Taux « 1 devise du pays → CDF » (null : pas encore saisi ; RDC : null). */
  rate: { buy: string; sell: string; updatedAt: string } | null;
  fees: {
    DEPOSIT: PartnerCountryFeeDto | null;
    WITHDRAWAL: PartnerCountryFeeDto | null;
  };
  /** Proposé aux clients : actif et taux saisi. */
  available: boolean;
}

export interface PartnerCountryFeeDto {
  tiers: FeeTierDto[];
  updatedAt: string;
  updatedBy: string | null;
}

/** Vue console : avec le compte, le partenaire et l'auteur de la demande. */
export interface AdminMobileMoneyOperationDto extends MobileMoneyOperationDto {
  account: { id: string; name: string; type: AccountType; phone: string };
  providerId: string | null;
  providerRef: string | null;
  providerFee: string | null;
  /** Administrateur à l'origine ; null = le client depuis son espace. */
  createdBy: string | null;
}

export type MobileMoneyOperationListResponse = Paginated<AdminMobileMoneyOperationDto>;

// ── Cartes virtuelles (D51) ──────────────────────────────────

/** Chargement (création, recharge) ou retrait d'une carte. */
export interface VirtualCardOperationDto {
  id: string;
  cardId: string;
  kind: VirtualCardOperationKind;
  status: MobileMoneyStatus;
  /** Montant chargé sur la carte ou retiré de la carte (USD). */
  cardAmount: string;
  /** Portefeuille débité ou crédité : devise, contre-valeur, frais KinPay. */
  currency: string;
  amount: string;
  fee: string;
  /** Chargement : montant débité (montant + frais) ; retrait : montant crédité. */
  accountAmount: string;
  /** 1 USD = `rate` unités de `currency`. */
  rate: string;
  failureReason: string | null;
  transactionRef: string | null;
  createdAt: string;
  completedAt: string | null;
}

/** Carte virtuelle Visa en dollars : jamais de numéro complet ni de CVV (voir CardRevealDto). */
export interface VirtualCardDto {
  id: string;
  status: VirtualCardStatus;
  holderName: string;
  brand: string | null;
  last4: string | null;
  /** « MM/AAAA » */
  expiry: string | null;
  /** Dernier solde connu chez l'émetteur (USD). */
  balance: string;
  currency: string;
  balanceCheckedAt: string | null;
  statusReason: string | null;
  createdAt: string;
  activatedAt: string | null;
  terminatedAt: string | null;
  /** Opération en cours (création, recharge, retrait), s'il y en a une. */
  pendingOperation: VirtualCardOperationDto | null;
}

/** Informations du titulaire transmises à l'émetteur pour vérifier son identité. */
export interface CardHolderDto {
  status: CardHolderStatus;
  email: string;
  rejectionReason: string | null;
  /** Vérification en cours : lien où le titulaire la termine chez l'émetteur (https), sinon null. */
  completionLink: string | null;
  placeOfBirth: string;
  occupation: string;
  employmentStatus: string;
  accountPurpose: string;
  annualSalary: string;
  expectedMonthlyVolume: string;
  line1: string;
  city: string;
  state: string;
  postalCode: string;
}

/** Espace client : rubrique « Mes cartes ». */
export interface SpaceCardsDto {
  /** Service ouvert (émetteur configuré et cartes ouvertes dans la console). */
  enabled: boolean;
  /** Émetteur en mode test : cartes fictives. */
  sandbox: boolean;
  kycLevel: number;
  requiredKycLevel: number;
  /** Une nouvelle carte peut être demandée maintenant. */
  canRequest: boolean;
  multipleCards: boolean;
  /** Recharge minimum en dollars. */
  minFundAmount: string;
  /** Devise des cartes (USD) et portefeuilles possibles (USD, CDF au cours KinPay). */
  currency: string;
  walletCurrencies: string[];
  /** Recette en mode réel : chargement maximum (USD) ; sinon null. */
  testMaxAmount: string | null;
  holder: CardHolderDto | null;
  /** Adresse du compte, pour préremplir le formulaire. */
  prefill: { email: string | null; line1: string | null; city: string | null };
  /** Le compte n'a pas de date de naissance : demandée à l'activation. */
  birthDateRequired: boolean;
  cards: VirtualCardDto[];
}

/** Montants d'une opération de carte, affichés avant la confirmation. */
export interface CardQuoteDto {
  kind: VirtualCardOperationKind;
  cardAmount: string;
  currency: string;
  amount: string;
  fee: string;
  accountAmount: string;
  rate: string;
}

/** Numéro complet, CVV et expiration : affichés une fois, jamais enregistrés. */
export interface CardRevealDto {
  number: string | null;
  cvv: string | null;
  expiry: string | null;
  holderName: string;
}

/** Mouvement d'une carte chez l'émetteur (achat, chargement…). */
export interface CardTransactionDto {
  id: string | null;
  date: string | null;
  description: string;
  amount: string;
  type: 'DEBIT' | 'CREDIT';
  status: string | null;
  merchant: string | null;
}

export interface AdminVirtualCardOperationDto extends VirtualCardOperationDto {
  submittedAt: string | null;
  providerRef: string | null;
  /** Administrateur à l'origine ; null = le client ou une mise à jour automatique. */
  createdBy: string | null;
}

/** Console : carte, avec le titulaire et ses opérations (détail). */
export interface AdminVirtualCardDto extends VirtualCardDto {
  account: { id: string; name: string; phone: string };
  providerId: string | null;
  holderStatus: CardHolderStatus | null;
  operations: AdminVirtualCardOperationDto[];
}

export type VirtualCardListResponse = Paginated<AdminVirtualCardDto> & {
  /** Cartes par statut (filtre « compte » appliqué, pas celui du statut), pour les filtres. */
  counts: Record<VirtualCardStatus, number>;
  /** Cartes ayant une opération en attente (« À régulariser »). */
  toResolve: number;
};

/** Console : réglages et état du service. */
export interface CardSettingsDto {
  enabled: boolean;
  multipleCards: boolean;
  minFundAmount: string;
  /** Clé de l'émetteur présente dans le .env du serveur. */
  configured: boolean;
  sandbox: boolean;
  /** Coûts de l'émetteur (forfait actuel), en dollars et pourcentage. */
  issuerCosts: {
    issue: { fixed: string; percent: string };
    funding: { fixed: string; percent: string };
  };
  /** Solde principal chez l'émetteur (null : inconnu). */
  mainBalance: string | null;
  /** Total des derniers soldes connus des cartes actives ou gelées. */
  cardsBalance: string;
  activeCards: number;
  /** Opérations sans réponse de l'émetteur, à régulariser. */
  pendingOperations: number;
}
