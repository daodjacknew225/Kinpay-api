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

/** Photo d'un compte téléversée par l'équipe (D33) : JPEG, PNG ou WebP, 1 Mo au plus. */
export const ACCOUNT_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const ACCOUNT_PHOTO_MAX_BYTES = 1024 * 1024;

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

/** Photo d'un document KYC déposée par l'équipe (D36) : JPEG, PNG ou WebP, 3 Mo au plus. */
export const KYC_DOCUMENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const KYC_DOCUMENT_MAX_BYTES = 3 * 1024 * 1024;

/** Libellé de la demande dans la file d'attente (D7) : « niveau 1 demandé », « niveau agent »… */
export function kycRequestLabel(profile: KycProfile, level: number): string {
  if (profile === 'AGENT') return 'niveau agent';
  if (profile === 'MERCHANT') return 'RCCM + identité';
  return `niveau ${level} demandé`;
}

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
  'CARD_DEPOSIT',
  'CRYPTO_DEPOSIT',
  'CRYPTO_WITHDRAWAL',
  'AGENT_DEPOSIT',
  'AGENT_WITHDRAWAL',
  'CURRENCY_EXCHANGE',
  'BILL_PAYMENT',
  'AIRTIME',
  'NFC_PAYMENT',
  'VIRTUAL_CARD_ISSUE',
  'VIRTUAL_CARD_FUNDING',
] as const;
export type FeeOperation = (typeof FEE_OPERATIONS)[number];
export const FEE_OPERATION_LABELS: Record<FeeOperation, string> = {
  P2P_TRANSFER: 'Transfert entre clients',
  MERCHANT_PAYMENT: 'Paiement marchand (QR)',
  MOBILE_MONEY_DEPOSIT: 'Dépôt par mobile money',
  MOBILE_MONEY_WITHDRAWAL: 'Retrait vers mobile money',
  CARD_DEPOSIT: 'Dépôt par carte bancaire',
  CRYPTO_DEPOSIT: 'Dépôt en crypto',
  CRYPTO_WITHDRAWAL: 'Envoi de crypto',
  AGENT_DEPOSIT: 'Dépôt chez un agent',
  AGENT_WITHDRAWAL: 'Retrait chez un agent',
  CURRENCY_EXCHANGE: 'Change CDF ↔ USD',
  BILL_PAYMENT: 'Paiement de facture',
  AIRTIME: 'Recharge mobile',
  NFC_PAYMENT: 'Paiement NFC',
  VIRTUAL_CARD_ISSUE: 'Activation de carte virtuelle',
  VIRTUAL_CARD_FUNDING: 'Recharge de carte virtuelle',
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
  CARD_DEPOSIT: 'CLIENT',
  CRYPTO_DEPOSIT: 'CLIENT',
  CRYPTO_WITHDRAWAL: 'CLIENT',
  AGENT_DEPOSIT: 'CLIENT',
  AGENT_WITHDRAWAL: 'CLIENT',
  CURRENCY_EXCHANGE: 'CLIENT',
  BILL_PAYMENT: 'CLIENT',
  AIRTIME: 'CLIENT',
  NFC_PAYMENT: 'MERCHANT',
  VIRTUAL_CARD_ISSUE: 'CLIENT',
  VIRTUAL_CARD_FUNDING: 'CLIENT',
};
/**
 * Opérations dont l'admin choisit qui paie les frais, et parmi quels payeurs (D34) ;
 * pour les autres, le payeur est fixé.
 */
export const EDITABLE_FEE_PAYERS: Partial<Record<FeeOperation, readonly FeePayer[]>> = {
  NFC_PAYMENT: ['CLIENT', 'MERCHANT'],
};
export const FEE_PAYER_LABELS: Record<FeePayer, string> = {
  SENDER: 'Expéditeur',
  MERCHANT: 'Marchand',
  CLIENT: 'Client',
};

export const AUDIT_TYPES = [
  'AUTH',
  'KYC',
  'ACCOUNT',
  'SETTINGS',
  'ROLES',
  'NFC',
  'TRANSACTION',
] as const;
export type AuditType = (typeof AUDIT_TYPES)[number];
export const AUDIT_TYPE_LABELS: Record<AuditType, string> = {
  AUTH: 'Connexion',
  KYC: 'KYC',
  ACCOUNT: 'Compte',
  SETTINGS: 'Paramètres',
  ROLES: 'Rôles',
  NFC: 'Puces NFC',
  TRANSACTION: 'Transactions',
};

// ── Puces NFC (D34) ──────────────────────────────────────────

export const NFC_CHIP_STATUSES = ['ACTIVE', 'SUSPENDED', 'BLOCKED', 'DEACTIVATED'] as const;
export type NfcChipStatus = (typeof NFC_CHIP_STATUSES)[number];
export const NFC_CHIP_STATUS_LABELS: Record<NfcChipStatus, string> = {
  ACTIVE: 'Active',
  SUSPENDED: 'Suspendue',
  BLOCKED: 'Bloquée',
  DEACTIVATED: 'Désactivée',
};

/** Changements de statut d'une puce : statuts de départ autorisés et statut d'arrivée. */
export const NFC_CHIP_ACTIONS = {
  SUSPEND: { from: ['ACTIVE'], to: 'SUSPENDED', label: 'Suspendre' },
  REACTIVATE: { from: ['SUSPENDED'], to: 'ACTIVE', label: 'Réactiver' },
  BLOCK: { from: ['ACTIVE', 'SUSPENDED'], to: 'BLOCKED', label: 'Bloquer' },
  UNBLOCK: { from: ['BLOCKED'], to: 'ACTIVE', label: 'Débloquer' },
  DEACTIVATE: {
    from: ['ACTIVE', 'SUSPENDED', 'BLOCKED'],
    to: 'DEACTIVATED',
    label: 'Désactiver définitivement',
  },
} as const satisfies Record<
  string,
  { from: readonly NfcChipStatus[]; to: NfcChipStatus; label: string }
>;
export type NfcChipAction = keyof typeof NFC_CHIP_ACTIONS;
export const NFC_CHIP_ACTION_KEYS = Object.keys(NFC_CHIP_ACTIONS) as NfcChipAction[];

export const NFC_TRANSACTION_STATUSES = ['SUCCEEDED', 'FAILED', 'CANCELLED'] as const;
export type NfcTransactionStatus = (typeof NFC_TRANSACTION_STATUSES)[number];
export const NFC_TRANSACTION_STATUS_LABELS: Record<NfcTransactionStatus, string> = {
  SUCCEEDED: 'Réussi',
  FAILED: 'Échoué',
  CANCELLED: 'Annulé',
};

/** Devise par défaut : toujours active, monnaie de référence (D24, D25). */
export const DEFAULT_CURRENCY = 'CDF';
/** Code d'une devise : ISO 4217 pour une monnaie (« CDF »), symbole pour une crypto (« USDT ») (D25, D31). */
export type CurrencyCode = string;
/** Tout code de devise accepté par l'API (monnaie ou crypto). */
export const CURRENCY_CODE_PATTERN = /^[A-Z0-9]{2,10}$/;

/** Monnaie (« fiat ») ou cryptomonnaie (D31). */
export const CURRENCY_KINDS = ['FIAT', 'CRYPTO'] as const;
export type CurrencyKind = (typeof CURRENCY_KINDS)[number];
export const CURRENCY_KIND_LABELS: Record<CurrencyKind, string> = {
  FIAT: 'Monnaie',
  CRYPTO: 'Cryptomonnaie',
};
export const CURRENCY_KIND_PLURAL_LABELS: Record<CurrencyKind, string> = {
  FIAT: 'Monnaies',
  CRYPTO: 'Cryptomonnaies',
};
/** Code d'une monnaie : ISO 4217 (3 lettres). Code d'une crypto : 2 à 10 lettres ou chiffres. */
export const CURRENCY_KIND_CODE_PATTERNS: Record<CurrencyKind, RegExp> = {
  FIAT: /^[A-Z]{3}$/,
  CRYPTO: /^[A-Z0-9]{2,10}$/,
};
/** Décimales des montants : 0 à 8 ; proposées par défaut à la création. */
export const MAX_CURRENCY_DECIMALS = 8;
export const DEFAULT_CURRENCY_DECIMALS: Record<CurrencyKind, number> = { FIAT: 2, CRYPTO: 8 };

/** Logo d'une devise : PNG, JPEG, WebP ou SVG, 200 Ko au plus. */
export const CURRENCY_LOGO_MAX_BYTES = 200 * 1024;
export const CURRENCY_LOGO_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
] as const;
export type CurrencyLogoType = (typeof CURRENCY_LOGO_TYPES)[number];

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

// ── Portefeuilles et grand livre (D41) ───────────────────────

export const LEDGER_TRANSACTION_TYPES = [
  'DEPOSIT',
  'WITHDRAWAL',
  'AGENT_FUNDING',
  'AGENT_DEFUNDING',
  'ADJUSTMENT',
  'REVERSAL',
  'TRANSFER',
] as const;
export type LedgerTransactionType = (typeof LEDGER_TRANSACTION_TYPES)[number];
export const LEDGER_TRANSACTION_TYPE_LABELS: Record<LedgerTransactionType, string> = {
  DEPOSIT: 'Dépôt',
  WITHDRAWAL: 'Retrait',
  AGENT_FUNDING: 'Approvisionnement d’agent',
  AGENT_DEFUNDING: 'Retrait d’agent',
  ADJUSTMENT: 'Ajustement',
  REVERSAL: 'Contre-passation',
  TRANSFER: 'Envoi entre clients',
};

/** Comptes internes de KinPay, un par devise. */
export const INTERNAL_WALLET_KINDS = [
  'TREASURY',
  'FEES',
  'COMMISSIONS',
  'ADJUSTMENTS',
  'PAYMENT_PARTNER',
  'CARD_ISSUER',
] as const;
export type InternalWalletKind = (typeof INTERNAL_WALLET_KINDS)[number];
export const INTERNAL_WALLET_LABELS: Record<InternalWalletKind, string> = {
  TREASURY: 'Trésorerie KinPay',
  FEES: 'Frais encaissés',
  COMMISSIONS: 'Commissions versées',
  ADJUSTMENTS: 'Ajustements',
  PAYMENT_PARTNER: 'Fonds chez le partenaire (SasPay)',
  CARD_ISSUER: 'Fonds cartes virtuelles',
};

/** Sens d'un ajustement : crédit (le solde augmente) ou débit. */
export const ADJUSTMENT_DIRECTIONS = ['CREDIT', 'DEBIT'] as const;
export type AdjustmentDirection = (typeof ADJUSTMENT_DIRECTIONS)[number];

/** Canal d'un dépôt ou d'un retrait (D42) ; carte et crypto par le partenaire de paiement (D46). */
export const LEDGER_CHANNELS = ['AGENT', 'MOBILE_MONEY', 'CARD', 'CRYPTO', 'VIRTUAL_CARD'] as const;
export type LedgerChannel = (typeof LEDGER_CHANNELS)[number];
export const LEDGER_CHANNEL_LABELS: Record<LedgerChannel, string> = {
  AGENT: 'Chez un agent',
  MOBILE_MONEY: 'Mobile money',
  CARD: 'Carte bancaire',
  CRYPTO: 'Crypto',
  VIRTUAL_CARD: 'Carte virtuelle',
};
/** Canaux d'un dépôt ou d'un retrait saisi à la console (D42). */
export const CASH_CHANNELS = ['AGENT', 'MOBILE_MONEY'] as const satisfies readonly LedgerChannel[];
export type CashChannel = (typeof CASH_CHANNELS)[number];

/** Opérateurs mobile money (D42) : référence saisie à la main, en attendant une connexion. */
export const MOBILE_MONEY_OPERATORS = [
  'MPESA',
  'ORANGE_MONEY',
  'AIRTEL_MONEY',
  'AFRICELL_MONEY',
] as const;
export type MobileMoneyOperator = (typeof MOBILE_MONEY_OPERATORS)[number];
export const MOBILE_MONEY_OPERATOR_LABELS: Record<MobileMoneyOperator, string> = {
  MPESA: 'M-Pesa',
  ORANGE_MONEY: 'Orange Money',
  AIRTEL_MONEY: 'Airtel Money',
  AFRICELL_MONEY: 'Afrimoney',
};

/** Opérateurs pris en charge par le partenaire de paiement SasPay en RDC (D45 ; Africell : 15/12/2026). */
export const PARTNER_OPERATORS = [
  'MPESA',
  'ORANGE_MONEY',
  'AIRTEL_MONEY',
  'AFRICELL_MONEY',
] as const;
export type PartnerOperator = (typeof PARTNER_OPERATORS)[number];

/** Devise du mobile money en RD Congo (pays CD) ; en dollars : pays HOME_USD_COUNTRY (XC). */
export const PARTNER_CURRENCY = 'CDF';

/**
 * Moyen de paiement par le partenaire (D45, D46) : mobile money (CDF, dépôt et retrait), carte
 * bancaire et crypto (USD, dépôt seulement, sur la page de paiement du partenaire).
 */
export const PARTNER_METHODS = ['MOBILE_MONEY', 'CARD', 'CRYPTO'] as const;
export type PartnerMethod = (typeof PARTNER_METHODS)[number];
export const PARTNER_METHOD_LABELS: Record<PartnerMethod, string> = {
  MOBILE_MONEY: 'Mobile money',
  CARD: 'Carte bancaire',
  CRYPTO: 'Crypto',
};
/** Moyens réglés sur la page de paiement du partenaire. */
export const HOSTED_METHODS = ['CARD', 'CRYPTO'] as const satisfies readonly PartnerMethod[];
export type HostedMethod = (typeof HOSTED_METHODS)[number];
/** Devise des dépôts par carte et en crypto : le partenaire ne les accepte qu'en dollars. */
export const HOSTED_CURRENCY = 'USD';

/**
 * Crypto money (D50) par le partenaire Fondeka : facture crypto (ajouter de l'argent) et envoi vers
 * une adresse externe, montants en dollars, portefeuille en dollars.
 */
export const CRYPTO_CURRENCY = 'USD';
/** Minimum d'un dépôt en crypto chez Fondeka (en dessous, la facture est refusée). */
export const CRYPTO_DEPOSIT_MIN = '10';
/**
 * Portefeuilles crédités par un dépôt en crypto (facture Fondeka dans cette devise ; test du
 * 14/12/2026). L'envoi reste en dollars : Fondeka refuse les envois crypto en francs.
 */
export const CRYPTO_DEPOSIT_CURRENCIES = ['USD', 'CDF'] as const;
export type CryptoDepositCurrency = (typeof CRYPTO_DEPOSIT_CURRENCIES)[number];

/** Réseau blockchain : nom affiché, format d'adresse (contrôle avant envoi) et exemple. */
export interface CryptoNetwork {
  name: string;
  address: RegExp;
  hint: string;
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const CRYPTO_NETWORKS: Record<string, CryptoNetwork> = {
  TRC20: { name: 'Tron (TRC20)', address: /^T[1-9A-HJ-NP-Za-km-z]{33}$/, hint: 'commence par T' },
  BEP20: { name: 'BNB Smart Chain (BEP20)', address: EVM_ADDRESS, hint: 'commence par 0x' },
  ERC20: { name: 'Ethereum (ERC20)', address: EVM_ADDRESS, hint: 'commence par 0x' },
  BTC: {
    name: 'Bitcoin',
    address: /^(bc1[02-9ac-hj-np-z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/,
    hint: 'commence par bc1, 1 ou 3',
  },
};

export const CRYPTO_ASSETS: Record<string, string> = {
  USDT: 'Tether (USDT)',
  USDC: 'USD Coin (USDC)',
  BTC: 'Bitcoin (BTC)',
  ETH: 'Ether (ETH)',
  BNB: 'BNB (BNB)',
};

/**
 * Paires crypto / réseau que la console peut ouvrir : celles que Fondeka encaisse sur le compte
 * (réponse de Fondeka du 15/12/2026, choix du porteur). BTC, ETH, BNB et le réseau BEP20 sont
 * retirés ; leurs noms restent ci-dessus pour l'historique des opérations.
 */
export const CRYPTO_OFFER_CATALOGUE = [
  'USDT:TRC20',
  'USDT:ERC20',
  'USDC:TRC20',
  'USDC:ERC20',
] as const;

/** Périodes de la courbe de prix d'une crypto (D50) : 1 jour, 1 semaine, 1 mois, 1 an. */
export const CRYPTO_CHART_RANGES = ['1D', '1W', '1M', '1Y'] as const;
export type CryptoChartRange = (typeof CRYPTO_CHART_RANGES)[number];
export type CryptoOfferCode = (typeof CRYPTO_OFFER_CATALOGUE)[number];
/**
 * Ouvertes par défaut à la réception : USDT sur Tron et Ethereum. L'envoi est fermé par défaut :
 * Fondeka n'envoie pas de crypto par l'API (réponse du 15/12/2026), « Envoyer » reste grisé.
 */
export const DEFAULT_CRYPTO_OFFERS: CryptoOfferCode[] = ['USDT:TRC20', 'USDT:ERC20'];

/** Adresse au format du réseau (espaces retirés) ; ne garantit pas qu'elle existe. */
export function cryptoAddressValid(network: string, address: string): boolean {
  const n = CRYPTO_NETWORKS[network];
  return !!n && n.address.test(address.trim());
}

/** Réseau mobile money du partenaire : code exact attendu par SasPay et nom affiché. */
export interface PartnerNetwork {
  code: string;
  name: string;
}

/** Pays couvert par le partenaire pour le mobile money (D47). */
export interface PartnerCountry {
  /** Code ISO à 2 lettres */
  code: string;
  name: string;
  /** Seule devise acceptée par le partenaire dans ce pays */
  currency: string;
  /** Indicatif téléphonique, avec « + » */
  dialCode: string;
  networks: readonly PartnerNetwork[];
}

/** Pays d'origine de KinPay : mobile money en CDF, frais de la grille « Mobile money » (D45). */
export const HOME_COUNTRY = 'CD';
/**
 * Mobile money en dollars en RD Congo (15/12/2026) : « pays » XC de SasPay (« RDC (USD) »), traité
 * comme un pays du catalogue (activation, cours et grille de frais en USD dans la console).
 */
export const HOME_USD_COUNTRY = 'XC';

/**
 * Pays et réseaux mobile money du partenaire (catalogue SasPay, docs.saspay.me, 11/12/2026), hors
 * réseaux inactifs et virement bancaire. Hors RDC, le montant est dans la devise du pays et
 * converti au taux KinPay vers le portefeuille choisi par le client (D47).
 */
export const PARTNER_COUNTRIES: readonly PartnerCountry[] = [
  {
    code: 'CD',
    name: 'RD Congo',
    currency: 'CDF',
    dialCode: '+243',
    networks: [
      { code: 'vodacom_cd', name: 'M-Pesa (Vodacom)' },
      { code: 'orange_cd', name: 'Orange Money' },
      { code: 'airtel_cd', name: 'Airtel Money' },
      { code: 'afrimoney_cd', name: 'Afrimoney (Africell)' },
    ],
  },
  {
    code: HOME_USD_COUNTRY,
    name: 'RD Congo (dollars)',
    currency: 'USD',
    dialCode: '+243',
    networks: [
      { code: 'vodacom_cd_usd', name: 'M-Pesa (Vodacom)' },
      { code: 'orange_cd_usd', name: 'Orange Money' },
      { code: 'airtel_cd_usd', name: 'Airtel Money' },
    ],
  },
  {
    code: 'BJ',
    name: 'Bénin',
    currency: 'XOF',
    dialCode: '+229',
    networks: [
      { code: 'celtiis_bj', name: 'Celtiis Cash' },
      { code: 'moov_bj', name: 'Moov Money' },
      { code: 'mtn_bj', name: 'MTN MoMo' },
    ],
  },
  {
    code: 'BF',
    name: 'Burkina Faso',
    currency: 'XOF',
    dialCode: '+226',
    networks: [
      { code: 'moov_bf', name: 'Moov Money' },
      { code: 'orange_bf', name: 'Orange Money' },
    ],
  },
  {
    code: 'CM',
    name: 'Cameroun',
    currency: 'XAF',
    dialCode: '+237',
    networks: [
      { code: 'mtn_cm', name: 'MTN MoMo' },
      { code: 'orange_cm', name: 'Orange Money' },
    ],
  },
  {
    code: 'CI',
    name: 'Côte d’Ivoire',
    currency: 'XOF',
    dialCode: '+225',
    networks: [
      { code: 'moov_ci', name: 'Moov Money' },
      { code: 'mtn_ci', name: 'MTN MoMo' },
      { code: 'orange_ci', name: 'Orange Money' },
      { code: 'wave_ci', name: 'Wave' },
    ],
  },
  {
    code: 'GH',
    name: 'Ghana',
    currency: 'GHS',
    dialCode: '+233',
    networks: [
      { code: 'mtn_gh', name: 'MTN MoMo' },
      { code: 'tigo_gh', name: 'AirtelTigo' },
      { code: 'vodafone_gh', name: 'Vodafone Cash' },
    ],
  },
  {
    code: 'GN',
    name: 'Guinée',
    currency: 'GNF',
    dialCode: '+224',
    networks: [{ code: 'mtn_gn', name: 'MTN MoMo' }],
  },
  {
    code: 'KE',
    name: 'Kenya',
    currency: 'KES',
    dialCode: '+254',
    networks: [{ code: 'mpesa_ke', name: 'M-Pesa' }],
  },
  {
    code: 'MW',
    name: 'Malawi',
    currency: 'MWK',
    dialCode: '+265',
    networks: [
      { code: 'airtel_mw', name: 'Airtel Money' },
      { code: 'tnm_mw', name: 'TNM Mpamba' },
    ],
  },
  {
    code: 'ML',
    name: 'Mali',
    currency: 'XOF',
    dialCode: '+223',
    networks: [
      { code: 'mobi_cash_ml', name: 'Mobi Cash' },
      { code: 'moov_ml', name: 'Moov Money' },
      { code: 'orange_ml', name: 'Orange Money' },
    ],
  },
  {
    code: 'NE',
    name: 'Niger',
    currency: 'XOF',
    dialCode: '+227',
    networks: [{ code: 'airtel_ne', name: 'Airtel Money' }],
  },
  {
    code: 'NG',
    name: 'Nigeria',
    currency: 'NGN',
    dialCode: '+234',
    networks: [
      { code: 'airtel_ng', name: 'Airtel Money' },
      { code: 'mtn_ng', name: 'MTN MoMo' },
    ],
  },
  {
    code: 'UG',
    name: 'Ouganda',
    currency: 'UGX',
    dialCode: '+256',
    networks: [
      { code: 'airtel_ug', name: 'Airtel Money' },
      { code: 'mtn_ug', name: 'MTN MoMo' },
    ],
  },
  {
    code: 'RW',
    name: 'Rwanda',
    currency: 'RWF',
    dialCode: '+250',
    networks: [
      { code: 'airtel_rw', name: 'Airtel Money' },
      { code: 'mtn_rw', name: 'MTN MoMo' },
    ],
  },
  {
    code: 'SN',
    name: 'Sénégal',
    currency: 'XOF',
    dialCode: '+221',
    networks: [
      { code: 'freemoney_sn', name: 'Free Money' },
      { code: 'orange_sn', name: 'Orange Money' },
      { code: 'wave_sn', name: 'Wave' },
      { code: 'wizall_sn', name: 'Wizall' },
    ],
  },
  {
    code: 'TZ',
    name: 'Tanzanie',
    currency: 'TZS',
    dialCode: '+255',
    networks: [
      { code: 'airtel_tz', name: 'Airtel Money' },
      { code: 'halopesa_tz', name: 'Halopesa' },
      { code: 'mpesa_tz', name: 'M-Pesa (Vodacom)' },
      { code: 'tigo_tz', name: 'Tigo Pesa' },
    ],
  },
  {
    code: 'TG',
    name: 'Togo',
    currency: 'XOF',
    dialCode: '+228',
    networks: [
      { code: 'moov_tg', name: 'Moov Money' },
      { code: 'togocel', name: 'Togocel Money' },
    ],
  },
  {
    code: 'ZM',
    name: 'Zambie',
    currency: 'ZMW',
    dialCode: '+260',
    networks: [
      { code: 'airtel_zm', name: 'Airtel Money' },
      { code: 'mtn_zm', name: 'MTN MoMo' },
      { code: 'zamtel_zm', name: 'Zamtel Kwacha' },
    ],
  },
];
export const PARTNER_COUNTRY_CODES = PARTNER_COUNTRIES.map((c) => c.code);

/** Ordre d'affichage des pays : RD Congo, RD Congo en dollars, puis les autres par nom. */
export function comparePartnerCountries(
  a: Pick<PartnerCountry, 'code' | 'name'>,
  b: Pick<PartnerCountry, 'code' | 'name'>,
): number {
  const rank = (c: string) => (c === HOME_COUNTRY ? 0 : c === HOME_USD_COUNTRY ? 1 : 2);
  return rank(a.code) - rank(b.code) || a.name.localeCompare(b.name, 'fr');
}

/** Pays du partenaire par code ISO (undefined s'il n'est pas couvert). */
export function partnerCountry(code: string): PartnerCountry | undefined {
  return PARTNER_COUNTRIES.find((c) => c.code === code);
}

/** Réseau RDC du partenaire ↔ opérateur KinPay (D45). */
export const HOME_NETWORK_OPERATORS: Record<string, PartnerOperator> = {
  vodacom_cd: 'MPESA',
  orange_cd: 'ORANGE_MONEY',
  airtel_cd: 'AIRTEL_MONEY',
  afrimoney_cd: 'AFRICELL_MONEY',
};

/**
 * Décimales des montants dans la devise d'un pays hors RDC : montants entiers (les opérateurs ne
 * gèrent pas les centimes pour ces devises).
 */
export const FOREIGN_AMOUNT_DECIMALS = 0;

/**
 * Opérateur probable d'un numéro congolais (E.164), d'après son préfixe : 81-83 Vodacom (M-Pesa),
 * 80, 84, 85, 89 Orange, 97-99 Airtel, 90-91 Africell. Le titulaire peut toujours le corriger.
 */
export function operatorFromPhone(phone: string): MobileMoneyOperator | null {
  const prefix = /^\+243(\d{2})/.exec(phone)?.[1];
  if (!prefix) return null;
  if (['81', '82', '83'].includes(prefix)) return 'MPESA';
  if (['80', '84', '85', '89'].includes(prefix)) return 'ORANGE_MONEY';
  if (['97', '98', '99'].includes(prefix)) return 'AIRTEL_MONEY';
  if (['90', '91'].includes(prefix)) return 'AFRICELL_MONEY';
  return null;
}

/** Opération mobile money par le partenaire (D45) : encaissement ou retrait. */
export const MOBILE_MONEY_DIRECTIONS = ['DEPOSIT', 'WITHDRAWAL'] as const;
export type MobileMoneyDirection = (typeof MOBILE_MONEY_DIRECTIONS)[number];
export const MOBILE_MONEY_DIRECTION_LABELS: Record<MobileMoneyDirection, string> = {
  DEPOSIT: 'Dépôt mobile money',
  WITHDRAWAL: 'Retrait mobile money',
};

export const MOBILE_MONEY_STATUSES = ['PENDING', 'SUCCESS', 'FAILED'] as const;
export type MobileMoneyStatus = (typeof MOBILE_MONEY_STATUSES)[number];
export const MOBILE_MONEY_STATUS_LABELS: Record<MobileMoneyStatus, string> = {
  PENDING: 'En attente',
  SUCCESS: 'Réussie',
  FAILED: 'Échouée',
};

/** Sens d'une opération d'argent : « Ajouter de l'argent » ou « Faire un retrait » (D42). */
export const CASH_DIRECTIONS = ['IN', 'OUT'] as const;
export type CashDirection = (typeof CASH_DIRECTIONS)[number];

// ── Cartes virtuelles (D51) : émetteur ZiiroPay ──────────────

/** Devise des cartes virtuelles : cartes Visa en dollars. */
export const VIRTUAL_CARD_CURRENCY = 'USD';
/** Portefeuilles débités (recharge) ou crédités (retrait) : dollars, ou francs au cours KinPay. */
export const VIRTUAL_CARD_WALLET_CURRENCIES = ['USD', 'CDF'] as const;
export type VirtualCardWalletCurrency = (typeof VIRTUAL_CARD_WALLET_CURRENCIES)[number];
/** Niveau KYC exigé pour activer une carte (choix du porteur, 17/12/2026). */
export const VIRTUAL_CARD_MIN_KYC_LEVEL = 2;

export const VIRTUAL_CARD_STATUSES = [
  'PENDING',
  'ACTIVE',
  'FROZEN',
  'TERMINATED',
  'FAILED',
] as const;
export type VirtualCardStatus = (typeof VIRTUAL_CARD_STATUSES)[number];
export const VIRTUAL_CARD_STATUS_LABELS: Record<VirtualCardStatus, string> = {
  PENDING: 'En cours de création',
  ACTIVE: 'Active',
  FROZEN: 'Gelée',
  TERMINATED: 'Résiliée',
  FAILED: 'Non créée',
};

/** Opération sur une carte : création (premier chargement), recharge, retrait vers le portefeuille. */
export const VIRTUAL_CARD_OPERATION_KINDS = ['ISSUE', 'FUND', 'UNLOAD'] as const;
export type VirtualCardOperationKind = (typeof VIRTUAL_CARD_OPERATION_KINDS)[number];
export const VIRTUAL_CARD_OPERATION_LABELS: Record<VirtualCardOperationKind, string> = {
  ISSUE: 'Activation de la carte',
  FUND: 'Recharge de la carte',
  UNLOAD: 'Retrait vers le portefeuille',
};

/** Vérification d'identité du titulaire chez l'émetteur (KYC carte). */
export const CARD_HOLDER_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type CardHolderStatus = (typeof CARD_HOLDER_STATUSES)[number];
export const CARD_HOLDER_STATUS_LABELS: Record<CardHolderStatus, string> = {
  PENDING: 'Vérification en cours',
  APPROVED: 'Identité vérifiée',
  REJECTED: 'Identité refusée',
};

/** Pièce d'identité KinPay → type attendu par ZiiroPay. */
export const CARD_HOLDER_ID_TYPES: Record<IdType, string> = {
  VOTER_CARD: 'voters_card',
  PASSPORT: 'passport',
  DRIVER_LICENSE: 'drivers_license',
};

/** Situation professionnelle (valeur envoyée à ZiiroPay → libellé). */
export const CARD_EMPLOYMENT_STATUSES = {
  employed: 'Salarié',
  self_employed: 'Indépendant / commerçant',
  student: 'Étudiant',
  unemployed: 'Sans emploi',
  retired: 'Retraité',
} as const;
export type CardEmploymentStatus = keyof typeof CARD_EMPLOYMENT_STATUSES;

/** Usage prévu de la carte (valeur envoyée à ZiiroPay → libellé). */
export const CARD_ACCOUNT_PURPOSES = {
  online_shopping: 'Achats en ligne',
  subscriptions: 'Abonnements (streaming, logiciels…)',
  travel: 'Voyages',
  business_expenses: 'Dépenses professionnelles',
  advertising: 'Publicité en ligne',
  other: 'Autre',
} as const;
export type CardAccountPurpose = keyof typeof CARD_ACCOUNT_PURPOSES;

/** Revenu annuel et volume mensuel prévu (tranches en dollars, valeur envoyée → libellé). */
export const CARD_INCOME_RANGES = {
  '0-5000': 'Moins de 5 000 $',
  '5000-20000': '5 000 à 20 000 $',
  '20000-50000': '20 000 à 50 000 $',
  '50000+': 'Plus de 50 000 $',
} as const;
export type CardIncomeRange = keyof typeof CARD_INCOME_RANGES;
export const CARD_MONTHLY_VOLUMES = {
  '0-500': 'Moins de 500 $',
  '500-2000': '500 à 2 000 $',
  '2000-5000': '2 000 à 5 000 $',
  '5000+': 'Plus de 5 000 $',
} as const;
export type CardMonthlyVolume = keyof typeof CARD_MONTHLY_VOLUMES;

/**
 * Coûts de l'émetteur (forfait ZiiroPay du porteur, 17/12/2026), affichés dans la console pour que
 * les frais KinPay les couvrent : création 2,50 $ + 2 %, chargement 1,50 $ + 2 %.
 */
export const VIRTUAL_CARD_ISSUER_COSTS = {
  issue: { fixed: '2.5', percent: '2' },
  funding: { fixed: '1.5', percent: '2' },
} as const;

/** Réglages par défaut du service (console) : fermé, une carte à la fois, minimums en dollars. */
export const DEFAULT_VIRTUAL_CARD_SETTINGS = {
  enabled: false,
  multipleCards: false,
  minIssueAmount: '5',
  minFundAmount: '5',
} as const;
