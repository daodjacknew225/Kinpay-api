import type { AuditType } from './enums';

/**
 * Codes stables des actions du journal d'audit, avec leur type et leur libellé français.
 * Ajouter ici toute nouvelle action : l'API refuse d'écrire un code inconnu.
 */
export const AUDIT_ACTIONS = {
  // Connexion et comptes administrateurs
  LOGIN_SUCCEEDED: { type: 'AUTH', label: 'Connexion réussie' },
  LOGIN_FAILED: { type: 'AUTH', label: 'Échec de connexion' },
  ADMIN_LOCKED: { type: 'AUTH', label: 'Compte administrateur bloqué 30 min' },
  LOGOUT: { type: 'AUTH', label: 'Déconnexion' },
  REFRESH_TOKEN_REUSED: { type: 'AUTH', label: 'Réutilisation de session détectée' },
  PASSWORD_CHANGED: { type: 'AUTH', label: 'Mot de passe modifié' },
  PASSWORD_RESET_REQUESTED: { type: 'AUTH', label: 'Réinitialisation demandée' },
  PASSWORD_RESET: { type: 'AUTH', label: 'Mot de passe réinitialisé' },
  INVITE_ACCEPTED: { type: 'AUTH', label: 'Invitation acceptée' },

  // Rôles et administrateurs
  ROLE_CREATED: { type: 'ROLES', label: 'Rôle créé' },
  ROLE_PERMISSIONS_UPDATED: { type: 'ROLES', label: 'Permissions modifiées' },
  ADMIN_INVITED: { type: 'ROLES', label: 'Administrateur invité' },
  ADMIN_ROLE_CHANGED: { type: 'ROLES', label: "Rôle d'un administrateur modifié" },
  ADMIN_DISABLED: { type: 'ROLES', label: 'Administrateur désactivé' },
  ADMIN_ENABLED: { type: 'ROLES', label: 'Administrateur réactivé' },
  ADMIN_UPDATED: { type: 'ROLES', label: "Identité d'un administrateur modifiée" },
  ADMIN_INVITE_RESENT: { type: 'ROLES', label: 'Invitation renvoyée' },
  ADMIN_INVITE_CANCELLED: { type: 'ROLES', label: 'Invitation annulée' },
  ADMIN_UNLOCKED: { type: 'ROLES', label: 'Administrateur débloqué' },
  ADMIN_PASSWORD_RESET_SENT: { type: 'ROLES', label: 'Lien de réinitialisation envoyé' },
  ADMIN_PHOTO_UPDATED: { type: 'ROLES', label: "Photo d'un administrateur modifiée" },
  /** Invitation ou lien de mot de passe : l'e-mail n'a pas pu partir (D37). */
  EMAIL_NOT_SENT: { type: 'AUTH', label: 'E-mail non envoyé' },

  // Comptes (sprint 2)
  ACCOUNT_CREATED: { type: 'ACCOUNT', label: 'Compte créé' },
  ACCOUNT_BLOCKED: { type: 'ACCOUNT', label: 'Compte bloqué' },
  ACCOUNT_UNBLOCKED: { type: 'ACCOUNT', label: 'Compte débloqué' },
  ACCOUNT_PIN_RESET: { type: 'ACCOUNT', label: 'Code PIN réinitialisé' },
  ACCOUNT_SIGNED_UP: { type: 'ACCOUNT', label: 'Inscription en ligne' },
  ACCOUNT_ACTIVATION_CODE_ISSUED: { type: 'ACCOUNT', label: 'Code d’activation remis' },
  ACCOUNT_ACTIVATED: { type: 'ACCOUNT', label: 'Espace activé (code PIN choisi)' },
  ACCOUNT_PIN_CHANGED: { type: 'ACCOUNT', label: 'Code PIN modifié par le titulaire' },
  ACCOUNT_LOGIN_LOCKED: { type: 'ACCOUNT', label: 'Connexion bloquée 30 minutes' },
  ACCOUNT_SESSION_REUSED: { type: 'ACCOUNT', label: 'Sessions du titulaire fermées' },
  ACCOUNT_NOTE_ADDED: { type: 'ACCOUNT', label: 'Note interne ajoutée' },
  ACCOUNTS_EXPORTED: { type: 'ACCOUNT', label: 'Comptes exportés (CSV)' },
  ACCOUNT_PHOTO_UPDATED: { type: 'ACCOUNT', label: 'Photo ou logo du compte modifié' },

  // KYC (sprint 2)
  KYC_SUBMITTED: { type: 'KYC', label: 'Dossier déposé' },
  KYC_RESUBMITTED: { type: 'KYC', label: 'Complément déposé' },
  KYC_SELF_SUBMITTED: { type: 'KYC', label: 'Dossier déposé par le titulaire' },
  KYC_SELF_RESUBMITTED: { type: 'KYC', label: 'Complément déposé par le titulaire' },
  KYC_APPROVED: { type: 'KYC', label: 'Dossier validé' },
  KYC_REJECTED: { type: 'KYC', label: 'Dossier refusé' },
  KYC_INFO_REQUESTED: { type: 'KYC', label: 'Complément demandé' },

  // Puces NFC (D34)
  NFC_CHIP_REGISTERED: { type: 'NFC', label: 'Puce NFC enregistrée' },
  NFC_CHIP_LABEL_UPDATED: { type: 'NFC', label: 'Libellé de puce NFC modifié' },
  NFC_CHIP_UID_CHANGED: { type: 'NFC', label: 'Identifiant NFC modifié' },
  NFC_CHIP_REPLACED: { type: 'NFC', label: 'Puce NFC remplacée' },
  NFC_CHIP_SUSPENDED: { type: 'NFC', label: 'Puce NFC suspendue' },
  NFC_CHIP_REACTIVATED: { type: 'NFC', label: 'Puce NFC réactivée' },
  NFC_CHIP_BLOCKED: { type: 'NFC', label: 'Puce NFC bloquée' },
  NFC_CHIP_UNBLOCKED: { type: 'NFC', label: 'Puce NFC débloquée' },
  NFC_CHIP_DEACTIVATED: { type: 'NFC', label: 'Puce NFC désactivée définitivement' },

  // Portefeuilles et grand livre (D41)
  TRANSACTION_DEPOSITED: { type: 'TRANSACTION', label: 'Dépôt enregistré' },
  TRANSACTION_WITHDRAWN: { type: 'TRANSACTION', label: 'Retrait enregistré' },
  TRANSACTION_AGENT_FUNDED: { type: 'TRANSACTION', label: 'Agent approvisionné' },
  TRANSACTION_AGENT_DEFUNDED: { type: 'TRANSACTION', label: 'Retrait d’agent enregistré' },
  TRANSACTION_ADJUSTED: { type: 'TRANSACTION', label: 'Portefeuille ajusté' },
  TRANSACTION_REVERSED: { type: 'TRANSACTION', label: 'Transaction contre-passée' },
  TRANSACTION_TRANSFERRED: { type: 'TRANSACTION', label: 'Envoi entre clients' },
  MOBILE_MONEY_DEPOSIT_REQUESTED: { type: 'TRANSACTION', label: 'Dépôt mobile money demandé' },
  MOBILE_MONEY_WITHDRAWAL_REQUESTED: { type: 'TRANSACTION', label: 'Retrait mobile money demandé' },
  CRYPTO_DEPOSIT_REQUESTED: { type: 'TRANSACTION', label: 'Dépôt crypto demandé' },
  CRYPTO_WITHDRAWAL_REQUESTED: { type: 'TRANSACTION', label: 'Envoi de crypto demandé' },
  CRYPTO_OFFERS_UPDATED: { type: 'SETTINGS', label: 'Cryptos proposées modifiées' },
  CRYPTO_LOGO_UPDATED: { type: 'SETTINGS', label: 'Logo de crypto modifié' },
  VIRTUAL_CARD_REQUESTED: { type: 'TRANSACTION', label: 'Carte virtuelle demandée' },
  VIRTUAL_CARD_FUNDING_REQUESTED: { type: 'TRANSACTION', label: 'Recharge de carte demandée' },
  VIRTUAL_CARD_UNLOAD_REQUESTED: { type: 'TRANSACTION', label: 'Retrait de carte demandé' },
  VIRTUAL_CARD_OPERATION_SUCCEEDED: { type: 'TRANSACTION', label: 'Opération de carte réussie' },
  VIRTUAL_CARD_OPERATION_FAILED: { type: 'TRANSACTION', label: 'Opération de carte échouée' },
  VIRTUAL_CARD_OPERATION_RESOLVED: {
    type: 'TRANSACTION',
    label: 'Opération de carte régularisée',
  },
  VIRTUAL_CARD_FROZEN: { type: 'TRANSACTION', label: 'Carte virtuelle gelée' },
  VIRTUAL_CARD_UNFROZEN: { type: 'TRANSACTION', label: 'Carte virtuelle dégelée' },
  VIRTUAL_CARD_TERMINATED: { type: 'TRANSACTION', label: 'Carte virtuelle résiliée' },
  VIRTUAL_CARD_REVEALED: { type: 'TRANSACTION', label: 'Numéro de carte affiché' },
  VIRTUAL_CARD_HIDDEN: { type: 'TRANSACTION', label: 'Carte non créée retirée de la liste' },
  VIRTUAL_CARD_SETTINGS_UPDATED: { type: 'SETTINGS', label: 'Réglages des cartes modifiés' },
  MOBILE_MONEY_SUCCEEDED: { type: 'TRANSACTION', label: 'Opération mobile money réussie' },
  MOBILE_MONEY_FAILED: { type: 'TRANSACTION', label: 'Opération mobile money échouée' },

  // Paramètres (sprint 3)
  CURRENCY_CREATED: { type: 'SETTINGS', label: 'Devise ajoutée' },
  CURRENCY_UPDATED: { type: 'SETTINGS', label: 'Devise modifiée' },
  CURRENCY_TOGGLED: { type: 'SETTINGS', label: 'Devise activée ou désactivée' },
  EXCHANGE_RATE_UPDATED: { type: 'SETTINGS', label: 'Taux modifié' },
  EXCHANGE_RATES_AUTO_UPDATED: { type: 'SETTINGS', label: 'Cours mis à jour automatiquement' },
  RATE_AUTOMATION_UPDATED: { type: 'SETTINGS', label: 'Cours automatiques modifiés' },
  FEES_UPDATED: { type: 'SETTINGS', label: 'Frais modifiés' },
  LIMITS_UPDATED: { type: 'SETTINGS', label: 'Plafonds modifiés' },
  MODULE_TOGGLED: { type: 'SETTINGS', label: 'Module modifié' },
  // Mobile money hors RDC (D47)
  PARTNER_COUNTRY_UPDATED: { type: 'SETTINGS', label: 'Pays mobile money modifié' },
} as const satisfies Record<string, { type: AuditType; label: string }>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export function auditActionLabel(action: string): string {
  return (AUDIT_ACTIONS as Record<string, { label: string }>)[action]?.label ?? action;
}
