/**
 * Codes d'erreur de l'API et messages en français.
 * Format de réponse unique : { "error": { "code": "…", "message": "…" } }
 */

export const ERROR_MESSAGES = {
  VALIDATION_ERROR: 'Certaines informations sont invalides.',
  UNAUTHENTICATED: 'Votre session a expiré. Reconnectez-vous.',
  INVALID_CREDENTIALS:
    'E-mail ou mot de passe incorrect. Après 5 essais incorrects, le compte est bloqué 30 minutes.',
  PASSWORD_CHANGE_REQUIRED: 'Vous devez changer votre mot de passe avant de continuer.',
  INVALID_CURRENT_PASSWORD: 'Le mot de passe actuel est incorrect.',
  PASSWORD_REUSE: "Le nouveau mot de passe doit être différent de l'actuel.",
  INVALID_TOKEN: 'Ce lien est invalide ou a expiré.',
  REFRESH_INVALID: 'Votre session a expiré. Reconnectez-vous.',
  CSRF_INVALID: 'La requête a été refusée (protection CSRF).',
  FORBIDDEN: "Vous n'avez pas la permission d'effectuer cette action.",
  NOT_FOUND: "L'élément demandé est introuvable.",
  ROUTE_NOT_FOUND: "Cette adresse d'API n'existe pas.",
  CONFLICT: 'Cet élément existe déjà.',
  EMAIL_ALREADY_USED: 'Un administrateur utilise déjà cette adresse e-mail.',
  ROLE_NAME_TAKEN: 'Un rôle porte déjà ce nom.',
  SELF_ROLE_CHANGE: 'Vous ne pouvez pas modifier votre propre rôle.',
  SELF_DISABLE: 'Vous ne pouvez pas désactiver votre propre compte.',
  SUPER_ADMIN_PROTECTED: 'Seul un Super Admin peut modifier ou désactiver un Super Admin.',
  LAST_SUPER_ADMIN: 'Il doit rester au moins un Super Admin actif.',
  SYSTEM_ROLE_LOCKED: 'Les permissions du rôle Super Admin ne peuvent pas être modifiées.',
  INVITED_ADMIN_STATUS: 'Un administrateur invité devient actif à sa première connexion.',
  INVITATION_NOT_PENDING: "Cet administrateur s'est déjà connecté : son invitation est acceptée.",
  INVITATION_DISABLED: "Réactivez d'abord ce compte pour lui renvoyer une invitation.",
  ADMIN_NOT_ACTIVE: "Cette action n'est possible que pour un administrateur actif.",
  ADMIN_NOT_LOCKED: "Ce compte n'est pas bloqué.",
  SELF_PASSWORD_RESET:
    'Pour votre propre compte, utilisez « Changer mon mot de passe » dans le menu.',
  MARKET_RATE_UNAVAILABLE:
    'Le taux du marché est indisponible pour le moment. Saisissez le taux manuellement.',
  REFERENCE_CURRENCY_RATE:
    'CDF est la devise de référence : les taux des autres devises sont exprimés en CDF.',
  CURRENCY_CODE_TAKEN: 'Cette devise existe déjà.',
  DEFAULT_CURRENCY_REQUIRED: 'La devise par défaut ne peut pas être désactivée.',
  CURRENCY_INACTIVE:
    'Cette devise est désactivée : réactivez-la pour modifier ses frais et ses plafonds.',
  PHONE_ALREADY_USED: 'Un compte utilise déjà ce numéro de téléphone.',
  ACCOUNT_ALREADY_BLOCKED: 'Ce compte est déjà bloqué.',
  ACCOUNT_NOT_BLOCKED: "Ce compte n'est pas bloqué.",
  CURRENCY_DECIMALS:
    'Trop de décimales pour cette devise : voyez le nombre de décimales indiqué sur sa carte.',
  CURRENCY_LOGO_INVALID: 'Logo refusé : image PNG, JPEG, WebP ou SVG de 200 Ko au plus.',
  ACCOUNT_PHOTO_INVALID: 'Photo refusée : image JPEG, PNG ou WebP de 1 Mo au plus.',
  NFC_UID_TAKEN:
    'Cet identifiant NFC est déjà attribué à une puce (y compris désactivée) : une puce ne peut appartenir qu’à un seul client.',
  NFC_UID_CONFIRMATION: 'Les deux saisies du nouvel identifiant ne correspondent pas.',
  NFC_UID_UNCHANGED: 'Le nouvel identifiant est identique à l’actuel.',
  NFC_CHIP_TRANSITION: 'Cette action n’est pas possible pour une puce dans cet état.',
  NFC_CHIP_DEACTIVATED:
    'Cette puce est désactivée définitivement : elle ne peut plus être modifiée.',
  NFC_CLIENTS_ONLY: 'Les puces NFC sont réservées aux comptes clients.',
  FEE_PAYER_LOCKED: 'Le payeur de ces frais est fixé et ne peut pas être modifié.',
  KYC_CHECKLIST_INCOMPLETE: 'Cochez tous les points de contrôle avant de valider le dossier.',
  KYC_NOT_PENDING: 'Ce dossier n’attend plus de décision.',
  KYC_ALREADY_PENDING: 'Un dossier de ce compte attend déjà une décision.',
  KYC_LEVEL_INVALID: 'Ce niveau ne peut pas être demandé pour ce compte.',
  KYC_DOCUMENTS_MISSING: 'Il manque des documents pour ce dossier.',
  KYC_DOCUMENT_INVALID: 'Document refusé : photo JPEG, PNG ou WebP de 3 Mo au plus.',
  KYC_BIRTH_DATE_REQUIRED: 'Indiquez votre date de naissance.',
  WALLET_CURRENCY_INVALID:
    'Cette devise n’a pas de portefeuilles : choisissez une monnaie active (les cryptomonnaies viendront avec leur module).',
  AMOUNT_PRECISION: 'Trop de décimales pour cette devise.',
  INSUFFICIENT_FUNDS: 'Solde insuffisant pour cette opération.',
  AGENT_NOT_ELIGIBLE:
    'Seul un agent actif, dont l’identité est validée (niveau KYC 2), peut être approvisionné ou servir un client.',
  AGENT_REQUIRED: 'Cette opération est réservée aux comptes agents.',
  ACCOUNT_BLOCKED_OPERATION: 'Ce compte est bloqué : aucune opération d’argent n’est possible.',
  AGENT_ACCOUNT_OPERATION:
    'Pour un agent, utilisez « Ajouter de l’argent » (approvisionnement) ou « Faire un retrait » sur son propre compte.',
  AGENT_INSUFFICIENT_FUNDS:
    'L’agent n’a pas assez de solde pour ce dépôt : il doit d’abord être approvisionné.',
  FEE_EXCEEDS_AMOUNT: 'Les frais dépassent le montant déposé.',
  KYC_LIMIT_TRANSACTION: 'Montant supérieur au plafond par transaction du niveau KYC du compte.',
  KYC_LIMIT_DAY: 'Plafond journalier du niveau KYC du compte dépassé.',
  KYC_LIMIT_BALANCE: 'Le solde dépasserait le solde maximum du niveau KYC du compte.',
  SPACE_INVALID_CREDENTIALS:
    'Numéro ou code PIN incorrect. Après 5 essais incorrects, la connexion est bloquée 30 minutes.',
  ACTIVATION_CODE_INVALID:
    'Numéro ou code d’activation incorrect, ou code expiré. Après 5 essais incorrects, la connexion est bloquée 30 minutes.',
  SPACE_ACCOUNT_BLOCKED: 'Ce compte est bloqué. Contactez le service client de KinPay Cash.',
  INVALID_CURRENT_PIN: 'Le code PIN actuel est incorrect.',
  ACTIVATION_CODE_ACCOUNT_BLOCKED:
    'Débloquez d’abord ce compte pour remettre un code d’activation à son titulaire.',
  SPACE_CLIENT_ONLY: 'Cette fonction est réservée à l’espace client.',
  TRANSFER_PIN_INVALID:
    'Code PIN incorrect. Après 5 essais incorrects, les envois et la connexion sont bloqués 30 minutes.',
  TRANSFER_PIN_LOCKED:
    'Code PIN bloqué 30 minutes après 5 essais incorrects. Réessayez plus tard ou demandez un code d’activation.',
  TRANSFER_RECIPIENT_NOT_FOUND: 'Aucun client KinPay actif avec ce numéro.',
  TRANSFER_RECIPIENT_LIMIT:
    'Le destinataire ne peut pas recevoir ce montant : son solde dépasserait le plafond de son compte.',
  TRANSFER_SELF: 'Vous ne pouvez pas vous envoyer de l’argent à vous-même.',
  RECIPIENT_ALREADY_SAVED: 'Ce destinataire est déjà enregistré.',
  MOBILE_MONEY_UNAVAILABLE:
    'Le mobile money est momentanément indisponible. Réessayez dans quelques minutes.',
  MOBILE_MONEY_OPERATOR_UNSUPPORTED:
    'Cet opérateur n’est pas encore pris en charge : choisissez M-Pesa, Orange Money ou Airtel Money.',
  MOBILE_MONEY_CURRENCY_UNSUPPORTED:
    'Le mobile money n’est disponible qu’en francs congolais (CDF) pour le moment.',
  MOBILE_MONEY_TEST_RESTRICTED:
    'Recette : ce montant dépasse le plafond des opérations de test (ou ce numéro n’est pas autorisé).',
  MOBILE_MONEY_REJECTED:
    'L’opérateur a refusé l’opération. Vérifiez le numéro et l’opérateur, puis réessayez.',
  ONLINE_PAYMENT_CURRENCY_UNSUPPORTED:
    'La carte bancaire et la crypto ne sont disponibles qu’en dollars (USD) pour l’ajout d’argent.',
  MOBILE_MONEY_ACCOUNT_TYPE: 'Le mobile money n’est possible que pour un client ou un marchand.',
  MOBILE_MONEY_COUNTRY_UNAVAILABLE:
    'Le mobile money n’est pas disponible pour ce pays pour le moment. Choisissez un autre pays.',
  MOBILE_MONEY_NETWORK_UNSUPPORTED: 'Choisissez un réseau mobile money de ce pays.',
  MOBILE_MONEY_NETWORK_UNAVAILABLE:
    'Ce réseau n’est pas ouvert pour le moment chez notre partenaire. Choisissez un autre réseau.',
  CRYPTO_UNAVAILABLE:
    'La crypto money est momentanément indisponible. Réessayez dans quelques minutes.',
  CRYPTO_AMOUNT_TOO_LOW: 'Le dépôt en crypto est de 10 $ au minimum (ou l’équivalent en francs).',
  CRYPTO_OFFER_UNAVAILABLE: 'Cette crypto ou ce réseau n’est pas proposé pour le moment.',
  CRYPTO_WITHDRAWAL_UNAVAILABLE:
    'L’envoi de cette crypto n’est pas encore ouvert. Réessayez plus tard.',
  CRYPTO_ADDRESS_INVALID: 'Adresse invalide pour ce réseau : vérifiez-la avant d’envoyer.',
  CRYPTO_PRICE_CHANGED:
    'Les frais du réseau ont changé : vérifiez le nouveau montant puis réessayez.',
  MOBILE_MONEY_OTP_REQUIRED:
    'Saisissez le code de paiement généré sur votre téléphone (voir les instructions).',
  MOBILE_MONEY_RATE_MISSING:
    'Conversion impossible pour le moment : le taux de change n’est pas disponible.',
  MOBILE_MONEY_AMOUNT_TOO_SMALL: 'Montant trop faible une fois converti : augmentez le montant.',
  PARTNER_COUNTRY_UNKNOWN: 'Pays inconnu ou non couvert par le partenaire de paiement.',
  VIRTUAL_CARD_UNAVAILABLE:
    'Les cartes virtuelles sont momentanément indisponibles. Réessayez dans quelques minutes.',
  VIRTUAL_CARD_KYC_REQUIRED:
    'La carte virtuelle demande un compte vérifié (niveau 2) : complétez d’abord votre vérification d’identité.',
  VIRTUAL_CARD_LIMIT: 'Vous avez déjà une carte virtuelle : une seule carte à la fois.',
  VIRTUAL_CARD_AMOUNT_TOO_LOW: 'Montant inférieur au minimum demandé pour la carte.',
  VIRTUAL_CARD_NOT_ACTIVE: 'Cette opération n’est possible que sur une carte active.',
  VIRTUAL_CARD_NOT_FROZEN: 'Cette carte n’est pas gelée.',
  VIRTUAL_CARD_NOT_FAILED: 'Seule une carte non créée peut être retirée de la liste.',
  VIRTUAL_CARD_BALANCE_TOO_LOW: 'Le solde de la carte est insuffisant pour ce retrait.',
  VIRTUAL_CARD_HOLDER_REJECTED:
    'Votre identité a été refusée par l’émetteur des cartes. Vérifiez vos informations ou contactez le support.',
  VIRTUAL_CARD_ID_DOCUMENT_MISSING:
    'Pièce d’identité validée introuvable pour votre compte : contactez le service client KinPay Cash.',
  VIRTUAL_CARD_BIRTH_DATE_MISSING: 'Indiquez votre date de naissance pour activer la carte.',
  VIRTUAL_CARD_OPERATION_NOT_PENDING: 'Cette opération n’est plus en attente.',
  VIRTUAL_CARD_OWNER_MISMATCH:
    'Cette carte n’appartient pas à ce titulaire chez l’émetteur : vérifiez l’identifiant de la carte.',
  TRANSACTION_ALREADY_REVERSED: 'Cette transaction a déjà été contre-passée.',
  TRANSACTION_NOT_REVERSIBLE: 'Une contre-passation ne peut pas être elle-même contre-passée.',
  IDEMPOTENCY_CONFLICT:
    'Cette opération a déjà été enregistrée avec d’autres informations. Rouvrez la fenêtre et recommencez.',
  PAYLOAD_TOO_LARGE: 'Le fichier envoyé est trop volumineux.',
  TOO_MANY_REQUESTS: 'Trop de tentatives. Réessayez dans quelques minutes.',
  INTERNAL_ERROR: 'Une erreur inattendue est survenue. Réessayez plus tard.',
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    /** Détail des champs invalides (erreurs de validation uniquement). */
    fields?: Record<string, string>;
  };
}
