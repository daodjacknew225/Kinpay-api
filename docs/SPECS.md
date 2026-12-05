# Prompt — KinPay : site public + console d'administration (phase 1)

> À coller tel quel dans votre agent de code (Claude Code ou équivalent).

---

## Rôle

Tu es un développeur full-stack senior. Tu construis la première version de **KinPay**, un portefeuille mobile congolais (RDC) qui permet d'envoyer, recevoir et payer par QR code, en francs congolais (CDF) et en dollars (USD).

Cette première livraison couvre **uniquement** :

1. le **site web public** (page d'accueil) ;
2. la **console d'administration – phase 1** : connexion, tableau de bord, comptes, validation KYC, rôles et permissions, devises / taux / frais / modules, journal d'audit.

Le grand livre, les transactions, les applications mobiles client et agent viendront dans des phases suivantes : prévois l'architecture pour les accueillir, mais ne les développe pas.

---

## Stack imposée

- **Front** : Angular 18+ (composants _standalone_, signals, nouveau control flow `@if` / `@for`), TypeScript strict, SCSS, Angular Router avec _lazy loading_, Reactive Forms. Pas de bibliothèque d'UI lourde : composants maison qui suivent la charte ci-dessous (Angular CDK autorisé pour les menus, dialogues et l'accessibilité).
- **API** : Node.js 20 + Express + TypeScript, validation des entrées avec Zod, architecture en couches (routes → contrôleurs → services → dépôts).
- **Base de données** : PostgreSQL 16 avec Prisma (schéma + migrations + seed).
- **Authentification** : e-mail + mot de passe, hachage Argon2id, JWT d'accès court (15 min) + jeton de rafraîchissement en cookie `httpOnly`, `secure`, `sameSite=strict`, révocable en base.
- **Fichiers KYC** : stockage privé compatible S3 (MinIO en local), jamais servis publiquement ; accès par URL signée valable 5 minutes.
- **Outillage** : monorepo npm workspaces (`apps/web`, `apps/api`, `packages/shared` pour les types et schémas Zod partagés), ESLint + Prettier, Docker Compose (api, web, postgres, minio), tests Jest/Supertest côté API et tests de composants côté Angular.

---

## Charte graphique (reprendre exactement)

| Jeton                                  | Valeur                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------- |
| Police                                 | Inter (400, 500, 600, 700, 800)                                               |
| Bleu principal                         | `#1D5BD6` (survol `#1747A8`)                                                  |
| Bleu clair (fonds, badges)             | `#E8EFFD`                                                                     |
| Bleu nuit (menu latéral, pied de page) | `#0B1F44` ; bordures `#2E4677` ; texte `#C9D3E6` ; titres de groupe `#8FA3C7` |
| Fond de page                           | `#F5F7FB` ; cartes `#FFFFFF`, bordure `#E3E8F0`, séparateurs `#EEF1F6`        |
| Texte                                  | `#0F172A` ; secondaire `#5B6474`                                              |
| Succès                                 | texte `#0F6B41` sur `#E6F4EC` ; bouton `#0F7B4B`                              |
| Attention                              | texte `#7A4500` sur `#FFF4E0` ; pastille `#F59E0B`                            |
| Danger                                 | texte `#A31F14` sur `#FDECEA` ; bordure `#E8A39C`                             |
| Rayons                                 | 8 px (champs, boutons), 12 px (cartes), 999 px (badges)                       |

Règles : boutons et champs de 40 à 46 px de haut, contrastes AA, vraies balises `<button>`, `<a>`, `<label>`, navigation au clavier, `aria-label` sur les boutons à icône, mise en page responsive (le menu latéral passe au-dessus du contenu sur mobile, les tableaux défilent horizontalement dans leur cadre). Interface entièrement **en français**, montants formatés `fr-CD` (`25 000 FC`, `1 230 $`).

---

## 1. Site web public (`/`)

Une seule page, contenu en français, **sans faux témoignages ni chiffres inventés**.

1. **En-tête** : logo « K » + KinPay ; menu Particuliers, Marchands, Agents, Tarifs, Aide (ancres) ; bouton **« Connexion »** avec menu déroulant (CDK Menu, accessible clavier) contenant :
   - **Admin** — « Équipe KinPay » → `/admin/connexion`
   - **Agent** — « Dépôts, retraits et commissions » → `/agent` (page « Bientôt disponible »)
   - **Client** — « Mon portefeuille KinPay » → `/client` (page « Bientôt disponible »)

   puis bouton principal « Ouvrir un compte » (ancre vers le téléchargement).

2. **Bannière** : badge « Portefeuille mobile · CDF et USD », titre « Envoyez, recevez et payez en scannant un QR code. », texte d'accroche, boutons Google Play / App Store marqués « Bientôt sur », illustration d'un téléphone affichant un paiement QR.
3. **Services** (4 cartes) : transferts par QR ; dépôt et retrait mobile money (M-Pesa, Airtel Money, Orange Money, Afrimoney) ; factures et recharge ; CDF et USD.
4. **Ouvrir un compte en 3 étapes** : numéro + code SMS + PIN ; vérification d'identité ; alimenter et payer.
5. **Commerçants** (fond bleu nuit) et **Agents** (fond bleu clair), chacun avec un bouton vers le contact.
6. **Sécurité et transparence** : code PIN, frais affichés avant validation, référence d'agrément.
7. **FAQ** (`<details>`) et **Contact**.
8. **Pied de page** : © KinPay · Kinshasa, liens CGU, Confidentialité, Remboursement, « Connexion admin → ».

Les textes à fournir par KinPay restent des **variables de configuration** affichées entre crochets tant qu'elles sont vides : `[GRILLE TARIFAIRE À PUBLIER]`, `[RÉFÉRENCE DE L'AGRÉMENT BANQUE CENTRALE DU CONGO]`, `[ADRESSE À KINSHASA]`, `[TÉLÉPHONE DU SUPPORT]`, `[E-MAIL DU SUPPORT]`. Elles sont modifiables plus tard depuis l'admin (prévoir une table `site_settings`).

---

## 2. Console d'administration (`/admin`)

### Gabarit commun

- **Menu latéral bleu nuit** (240 px) : logo KinPay + étiquette « Admin » ; groupes _Pilotage_ (Tableau de bord), _Comptes_ (Clients, agents, marchands ; Validation KYC avec pastille orange du nombre de dossiers en attente), _Paramètres_ (Devises, taux et frais ; Modules), _Administration_ (Rôles et permissions ; Journal d'audit), _Autres_ (Support ; Contenu du site — pages « Bientôt disponible »). L'élément actif est sur fond bleu `#1D5BD6`.
- **Tout en bas du menu latéral** : bloc de l'utilisateur connecté — avatar avec ses initiales, **nom complet**, **nom du rôle**, puis bouton « Se déconnecter ». Ces informations viennent de `GET /api/admin/me`.
- Les entrées du menu et les boutons d'action sont **masqués** si l'utilisateur n'a pas la permission correspondante (et l'API refuse de toute façon, voir Règles).
- En-tête de page blanc : titre, sous-titre, actions à droite.

### Écrans

| #   | Route                                            | Contenu                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `/admin/connexion`                               | Panneau gauche bleu nuit (« Espace d'administration », rappel que tout est journalisé) ; formulaire e-mail + mot de passe, lien « Mot de passe oublié ? », bouton « Se connecter », mention « Après 5 essais incorrects, le compte est bloqué 30 minutes ». **Pas de double authentification dans cette version.**                                                                                                                                                    |
| 2   | `/admin`                                         | 4 indicateurs (clients, agents, marchands, dossiers KYC en attente en carte orange avec lien) ; tableau des dossiers KYC les plus anciens avec bouton « Examiner » ; répartition des clients par statut KYC en barres ; 3 dernières actions du journal d'audit ; encadré pointillé « Volumes et soldes en CDF / USD — branché sur le grand livre en phase 2 ».                                                                                                        |
| 3   | `/admin/comptes?type=clients\|agents\|marchands` | Un écran par type (« Comptes clients », « Agents », « Marchands » dans le menu, D39), sans onglets ; filtres recherche (nom, téléphone, e-mail), statut, niveau KYC, date d'inscription ; tableau paginé côté serveur (titulaire + e-mail, téléphone, badge niveau KYC, badge statut, date, « Voir la fiche ») ; boutons « Exporter (CSV) » et « + Créer un client / un agent / un marchand » (type fixé par l'écran).                                                |
| 4   | `/admin/comptes/:id`                             | Fil d'Ariane ; nom + badges type / statut / niveau KYC ; actions « Réinitialiser le code PIN », « Envoyer un SMS » (désactivé, phase 2), « Bloquer / Débloquer le compte » (motif obligatoire, confirmation) ; carte Identité ; carte KYC et plafonds (vignettes des documents via URL signée, tableau des plafonds CDF/USD du niveau) ; encadré pointillé portefeuilles « phase 2 » ; historique administratif du compte (tiré du journal d'audit) ; notes internes. |
| 5   | `/admin/kyc`                                     | File d'attente à gauche (filtre par type, ancienneté en rouge au-delà de 48 h) ; dossier sélectionné à droite : pièce recto, verso, selfie ; informations déclarées (numéro de pièce masqué sauf 4 derniers chiffres) ; liste de points de contrôle à cocher ; motif (photo illisible, pièce expirée, selfie non conforme, informations incohérentes) ; boutons « Refuser », « Demander un complément », « Valider le niveau N ».                                     |
| 6   | `/admin/roles`                                   | Liste des rôles avec nombre d'administrateurs ; matrice de permissions du rôle sélectionné (écrans × Voir / Créer-modifier / Valider / Supprimer) ; « Enregistrer » ; liste des administrateurs du rôle avec statut et dernière activité ; « Inviter un administrateur » (e-mail d'invitation avec lien à usage unique valable 48 h).                                                                                                                                 |
| 7   | `/admin/parametres`                              | Devises actives (CDF par défaut, USD) ; taux de change USD→CDF achat et vente, source (manuelle / API), date et auteur de la dernière mise à jour ; grille de frais par opération (frais fixe, %, minimum, maximum, payé par) ; interrupteurs des modules avec la phase prévue. Toute modification passe par une fenêtre de confirmation qui montre l'ancienne et la nouvelle valeur.                                                                                 |
| 8   | `/admin/audit`                                   | Filtres administrateur, type d'action, période ; tableau date/heure, administrateur, badge type + action, cible, détail, adresse IP (masquée au dernier octet) ; export CSV ; mention « ne peut être ni modifié ni supprimé ».                                                                                                                                                                                                                                        |

---

## 3. Modèle de données (Prisma)

- `Admin` (id, nom, prénom, email unique, passwordHash, roleId, statut actif/invité/désactivé, failedLoginCount, lockedUntil, lastLoginAt, createdAt)
- `Role` (id, nom unique, description, isSystem) ; `Permission` (id, screen, action `VIEW|EDIT|APPROVE|DELETE`) ; `RolePermission` (roleId, permissionId)
- `RefreshToken` (id, adminId, hash, expiresAt, revokedAt, ip, userAgent)
- `Account` (id, type `CLIENT|AGENT|MERCHANT`, nom, prénom ou raison sociale, téléphone E.164 unique, email nullable, dateNaissance, adresse, commune, statut `ACTIVE|BLOCKED`, blockReason, kycLevel 0–2, createdAt, lastLoginAt)
- `KycSubmission` (id, accountId, requestedLevel, statut `PENDING|APPROVED|REJECTED|INFO_REQUESTED`, idType, idNumberEncrypted, idLast4, checklist JSON, reason, reviewedById, reviewedAt, createdAt) ; `KycDocument` (id, submissionId, kind `ID_FRONT|ID_BACK|SELFIE|RCCM`, storageKey, mimeType, size)
- `KycLevelLimit` (level, currency, perTransaction, perDay, maxBalance) — valeurs nulles par défaut, saisies par KinPay
- `Currency` (code, nom, symbole, isDefault, isActive) ; `ExchangeRate` (id, base, quote, buy, sell, source, createdById, createdAt — historique conservé, jamais écrasé)
- `Fee` (id, operation, fixed, percent, min, max, payer, currency, updatedById, updatedAt)
- `Module` (key, nom, phase, enabled)
- `InternalNote` (id, accountId, authorId, body, createdAt)
- `AuditLog` (id, adminId nullable, type `AUTH|KYC|ACCOUNT|SETTINGS|ROLES`, action, targetType, targetId, before JSON, after JSON, ip, userAgent, createdAt) — **append-only** : aucun endpoint de modification ou de suppression, et un trigger PostgreSQL qui refuse `UPDATE` et `DELETE` sur la table.
- `SiteSetting` (key, value)

Montants stockés en `Decimal(18,2)`, jamais en flottant. Toutes les dates en UTC, affichées en heure de Kinshasa (`Africa/Kinshasa`).

---

## 4. API (`/api`)

Toutes les routes `/api/admin/*` exigent un JWT valide **et** la permission requise (middleware `requirePermission(screen, action)`).

- Auth : `POST /admin/auth/login`, `POST /admin/auth/refresh`, `POST /admin/auth/logout`, `POST /admin/auth/forgot-password`, `POST /admin/auth/reset-password`, `POST /admin/auth/accept-invite`, `GET /admin/me` (nom, prénom, initiales, rôle, permissions)
- Tableau de bord : `GET /admin/dashboard`
- Comptes : `GET /admin/accounts?type&status&kycLevel&since&q&page&pageSize`, `GET /admin/accounts/export.csv`, `POST /admin/accounts`, `GET /admin/accounts/:id`, `POST /admin/accounts/:id/block`, `POST /admin/accounts/:id/unblock`, `POST /admin/accounts/:id/reset-pin`, `GET|POST /admin/accounts/:id/notes`
- KYC : `GET /admin/kyc?type&status`, `GET /admin/kyc/:id`, `GET /admin/kyc/:id/documents/:docId/url`, `POST /admin/kyc/:id/approve`, `POST /admin/kyc/:id/reject`, `POST /admin/kyc/:id/request-info`
- Rôles : `GET|POST /admin/roles`, `PUT /admin/roles/:id/permissions`, `GET /admin/admins`, `POST /admin/admins/invite`, `PATCH /admin/admins/:id`
- Paramètres : `GET /admin/settings`, `POST /admin/settings/exchange-rates`, `PUT /admin/settings/fees`, `PUT /admin/settings/modules/:key`, `PUT /admin/settings/limits`
- Audit : `GET /admin/audit?adminId&type&from&to&page`, `GET /admin/audit/export.csv`
- Public : `GET /public/site-settings`

Format d'erreur unique : `{ "error": { "code": "…", "message": "…" } }` en français.

---

## 5. Règles métier et sécurité

1. **Permissions vérifiées côté serveur** sur chaque route ; le front ne fait que masquer.
2. **Chaque action qui modifie quelque chose** (connexion réussie ou échouée, KYC, blocage, PIN, note, taux, frais, module, rôle, invitation) écrit une ligne dans `AuditLog`, dans la **même transaction** que la modification, avec l'avant / après.
3. **Verrouillage** : 5 échecs de connexion → compte bloqué 30 minutes ; message identique que l'e-mail existe ou non.
4. **Pas de double authentification** dans cette version, mais isoler l'étape de connexion dans un service pour pouvoir l'ajouter sans refonte.
5. **KYC** : un dossier ne peut être validé que si tous les points de contrôle sont cochés ; le refus et la demande de complément exigent un motif ; la validation met à jour `Account.kycLevel` ; le numéro de pièce est chiffré (AES-256-GCM, clé en variable d'environnement) et seuls les 4 derniers chiffres sont affichés.
6. **Blocage de compte** : motif obligatoire ; un Super Admin ne peut pas être désactivé par un rôle inférieur ; un administrateur ne peut pas modifier son propre rôle.
7. **Taux et frais** : chaque changement crée une nouvelle ligne d'historique ; validation Zod (pourcentage entre 0 et 100, min ≤ max, taux > 0).
8. Sécurité HTTP : Helmet, CORS limité au domaine du front, limitation de débit sur `/auth/*`, protection CSRF pour les routes qui utilisent le cookie, logs applicatifs sans données personnelles ni mots de passe.

---

## 6. Données de départ (seed)

- Rôles : **Super Admin** (toutes permissions), **Opérations**, **Conformité** (voir tableau de bord, comptes + modifier, KYC voir/modifier/valider, devises et frais en lecture, journal d'audit en lecture, support voir/modifier), **Finance**, **Support**.
- Un Super Admin dont le nom, l'e-mail et le mot de passe initial viennent de variables d'environnement (`SEED_ADMIN_FIRSTNAME`, `SEED_ADMIN_LASTNAME`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`), avec changement de mot de passe forcé à la première connexion.
- Devises CDF (par défaut) et USD ; modules de la phase 2+ désactivés.
- Un script séparé `seed:demo` (jamais lancé en production) crée des comptes et dossiers KYC fictifs pour les démonstrations.

---

## 7. Livrables attendus

1. Le monorepo complet, qui démarre avec `docker compose up` puis `npm run db:migrate && npm run db:seed`.
2. Un `README.md` en français : installation, variables d'environnement (`.env.example`), commandes, structure du code.
3. Une collection d'API (fichier OpenAPI 3 généré ou écrit à la main).
4. Des tests : auth (connexion, verrouillage, rafraîchissement, déconnexion), permissions (un rôle sans droit reçoit 403), KYC (validation impossible sans checklist complète), audit (chaque mutation crée une ligne, la table refuse UPDATE/DELETE).

## 8. Critères d'acceptation (par sprint)

- **Sprint 1 — Accès et sécurité** : un administrateur se connecte, voit son nom et son rôle en bas du menu, ne voit que les écrans autorisés, et chaque action apparaît dans le journal d'audit.
- **Sprint 2 — Comptes et KYC** : un dossier KYC peut être validé, refusé ou mis en attente de complément de bout en bout, et le niveau du compte se met à jour.
- **Sprint 3 — Paramètres et pilotage** : devises, taux, frais et modules sont modifiables avec confirmation et historique ; le tableau de bord affiche les vrais compteurs ; le site public est en ligne avec son menu Connexion.

Travaille par petites étapes : propose d'abord l'arborescence et le schéma Prisma, attends ma validation, puis développe sprint par sprint en t'arrêtant à la fin de chacun pour que je teste.
