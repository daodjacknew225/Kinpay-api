/**
 * Énumérations métier partagées. Les valeurs sont identiques aux enums Prisma (apps/api/prisma/schema.prisma).
 */

export const ADMIN_STATUSES = ['ACTIVE', 'INVITED', 'DISABLED'] as const;
export type AdminStatus = (typeof ADMIN_STATUSES)[number];
export const ADMIN_STATUS_LABELS: Record<AdminStatus, string> = {
  ACTIVE: 'Actif',
  INVITED: 'Invitation envoyée',
  DISABLED: 'Désactivé',
};

export const ACCOUNT_TYPES = ['CLIENT', 'AGENT', 'MERCHANT'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  CLIENT: 'Client',
  AGENT: 'Agent',
  MERCHANT: 'Marchand',
};
export const ACCOUNT_TYPE_PLURAL_LABELS: Record<AccountType, string> = {
  CLIENT: 'Clients',
  AGENT: 'Agents',
  MERCHANT: 'Marchands',
};

export const ACCOUNT_STATUSES = ['ACTIVE', 'BLOCKED'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];
export const ACCOUNT_STATUS_LABELS: Record<AccountStatus, string> = {
  ACTIVE: 'Actif',
  BLOCKED: 'Bloqué',
};

export const KYC_LEVELS = [0, 1, 2] as const;
export type KycLevel = (typeof KYC_LEVELS)[number];

export const KYC_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'INFO_REQUESTED'] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];
export const KYC_STATUS_LABELS: Record<KycStatus, string> = {
  PENDING: 'En attente',
  APPROVED: 'Validé',
  REJECTED: 'Refusé',
  INFO_REQUESTED: 'Complément demandé',
};

/** Profil d'un dossier KYC : fixe les documents demandés (voir docs/DECISIONS.md, D7). */
export const KYC_PROFILES = ['CLIENT', 'AGENT', 'MERCHANT'] as const;
export type KycProfile = (typeof KYC_PROFILES)[number];

export const KYC_DOCUMENT_KINDS = ['ID_FRONT', 'ID_BACK', 'SELFIE', 'RCCM'] as const;
export type KycDocumentKind = (typeof KYC_DOCUMENT_KINDS)[number];
export const KYC_DOCUMENT_KIND_LABELS: Record<KycDocumentKind, string> = {
  ID_FRONT: 'Pièce recto',
  ID_BACK: 'Pièce verso',
  SELFIE: 'Selfie',
  RCCM: 'RCCM',
};
export const KYC_REQUIRED_DOCUMENTS: Record<KycProfile, readonly KycDocumentKind[]> = {
  CLIENT: ['ID_FRONT', 'ID_BACK', 'SELFIE'],
  AGENT: ['ID_FRONT', 'ID_BACK', 'SELFIE'],
  MERCHANT: ['ID_FRONT', 'ID_BACK', 'SELFIE', 'RCCM'],
};

export const ID_TYPES = ['VOTER_CARD', 'PASSPORT', 'DRIVER_LICENSE'] as const;
export type IdType = (typeof ID_TYPES)[number];
export const ID_TYPE_LABELS: Record<IdType, string> = {
  VOTER_CARD: "Carte d'électeur",
  PASSPORT: 'Passeport',
  DRIVER_LICENSE: 'Permis de conduire',
};

export const KYC_REASONS = [
  'ILLEGIBLE_PHOTO',
  'EXPIRED_ID',
  'SELFIE_MISMATCH',
  'INCONSISTENT_INFO',
] as const;
export type KycReason = (typeof KYC_REASONS)[number];
export const KYC_REASON_LABELS: Record<KycReason, string> = {
  ILLEGIBLE_PHOTO: 'Photo illisible',
  EXPIRED_ID: 'Pièce expirée',
  SELFIE_MISMATCH: 'Selfie non conforme',
  INCONSISTENT_INFO: 'Informations incohérentes',
};

export const KYC_CHECKLIST_ITEMS = [
  'photosReadable',
  'nameMatches',
  'idValid',
  'selfieMatches',
] as const;
export type KycChecklistItem = (typeof KYC_CHECKLIST_ITEMS)[number];
export const KYC_CHECKLIST_LABELS: Record<KycChecklistItem, string> = {
  photosReadable: 'Photos lisibles et non retouchées',
  nameMatches: 'Nom identique sur la pièce',
  idValid: 'Pièce en cours de validité',
  selfieMatches: 'Le selfie correspond à la pièce',
};

export const RATE_SOURCES = ['MANUAL', 'API'] as const;
export type RateSource = (typeof RATE_SOURCES)[number];
export const RATE_SOURCE_LABELS: Record<RateSource, string> = {
  MANUAL: 'Saisie manuelle',
  API: 'API de taux (automatique)',
};

export const FEE_OPERATIONS = [
  'P2P_TRANSFER',
  'MERCHANT_PAYMENT',
  'MOBILE_MONEY_DEPOSIT',
  'MOBILE_MONEY_WITHDRAWAL',
  'AGENT_WITHDRAWAL',
  'CURRENCY_EXCHANGE',
  'BILL_PAYMENT',
  'AIRTIME',
] as const;
export type FeeOperation = (typeof FEE_OPERATIONS)[number];
export const FEE_OPERATION_LABELS: Record<FeeOperation, string> = {
  P2P_TRANSFER: 'Transfert entre clients',
  MERCHANT_PAYMENT: 'Paiement marchand (QR)',
  MOBILE_MONEY_DEPOSIT: 'Dépôt par mobile money',
  MOBILE_MONEY_WITHDRAWAL: 'Retrait vers mobile money',
  AGENT_WITHDRAWAL: 'Retrait chez un agent',
  CURRENCY_EXCHANGE: 'Change CDF ↔ USD',
  BILL_PAYMENT: 'Paiement de facture',
  AIRTIME: 'Recharge mobile',
};

/** Type de frais d'une plage (D29) : pourcentage du montant ou montant fixe. */
export const FEE_TIER_TYPES = ['PERCENT', 'FIXED'] as const;
export type FeeTierType = (typeof FEE_TIER_TYPES)[number];
export const FEE_TIER_TYPE_LABELS: Record<FeeTierType, string> = {
  PERCENT: 'Pourcentage',
  FIXED: 'Montant fixe',
};
/** Nombre maximum de plages par opération. */
export const MAX_FEE_TIERS = 20;

export const FEE_PAYERS = ['SENDER', 'MERCHANT', 'CLIENT'] as const;
export type FeePayer = (typeof FEE_PAYERS)[number];
/** Qui paie les frais de chaque opération (identique pour toutes les devises). */
export const DEFAULT_FEE_PAYER: Record<FeeOperation, FeePayer> = {
  P2P_TRANSFER: 'SENDER',
  MERCHANT_PAYMENT: 'MERCHANT',
  MOBILE_MONEY_DEPOSIT: 'CLIENT',
  MOBILE_MONEY_WITHDRAWAL: 'CLIENT',
  AGENT_WITHDRAWAL: 'CLIENT',
  CURRENCY_EXCHANGE: 'CLIENT',
  BILL_PAYMENT: 'CLIENT',
  AIRTIME: 'CLIENT',
};
export const FEE_PAYER_LABELS: Record<FeePayer, string> = {
  SENDER: 'Expéditeur',
  MERCHANT: 'Marchand',
  CLIENT: 'Client',
};

export const AUDIT_TYPES = ['AUTH', 'KYC', 'ACCOUNT', 'SETTINGS', 'ROLES'] as const;
export type AuditType = (typeof AUDIT_TYPES)[number];
export const AUDIT_TYPE_LABELS: Record<AuditType, string> = {
  AUTH: 'Connexion',
  KYC: 'KYC',
  ACCOUNT: 'Compte',
  SETTINGS: 'Paramètres',
  ROLES: 'Rôles',
};

/** Devise par défaut : toujours active, monnaie de référence (D24, D25). */
export const DEFAULT_CURRENCY = 'CDF';
/** Code ISO 4217 à 3 lettres (« CDF », « USD », « EUR »…) : les devises se gèrent dans la console (D25). */
export type CurrencyCode = string;
export const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

export const SITE_SETTING_KEYS = [
  'PRICING_GRID',
  'BCC_LICENSE_REFERENCE',
  'ADDRESS',
  'SUPPORT_PHONE',
  'SUPPORT_EMAIL',
] as const;
export type SiteSettingKey = (typeof SITE_SETTING_KEYS)[number];
/** Texte affiché entre crochets tant que la valeur n'est pas renseignée. */
export const SITE_SETTING_PLACEHOLDERS: Record<SiteSettingKey, string> = {
  PRICING_GRID: '[GRILLE TARIFAIRE À PUBLIER]',
  BCC_LICENSE_REFERENCE: "[RÉFÉRENCE DE L'AGRÉMENT BANQUE CENTRALE DU CONGO]",
  ADDRESS: '[ADRESSE À KINSHASA]',
  SUPPORT_PHONE: '[TÉLÉPHONE DU SUPPORT]',
  SUPPORT_EMAIL: '[E-MAIL DU SUPPORT]',
};
