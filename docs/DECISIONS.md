# Décisions — KinPay phase 1

Ce fichier consigne les arbitrages pris en complément de `docs/SPECS.md` et des maquettes `design/*.dc.html`.
En cas de contradiction, **ce fichier prévaut**, puis `SPECS.md`, puis les maquettes.

Validé le 28/11/2026, révisé le 30/11/2026 (D12 à D18 : deux dépôts, MariaDB, hébergement sur le VPS ISPConfig, CI/CD).

---

## D1 — Structure du dépôt (**remplacée par D12**)

- Monorepo npm workspaces à la racine `KINPAY/` : `apps/web`, `apps/api`, `packages/shared`.
- L'ancien projet `KinPay-Front` (Angular 21) est déplacé dans `apps/web` en conservant son historique git.
- Le rendu côté serveur (SSR, `@angular/ssr`) est **retiré** : le front est une application statique servie par nginx, qui relaie `/api` vers l'API (même origine).
- Tests front avec Vitest (outil déjà en place dans le projet Angular), tests API avec Jest + Supertest.

## D2 — Modules

- On suit `SPECS.md` : **tous les modules de la phase 2 et au-delà sont désactivés** dans le seed, y compris « Inscription des clients ».
- La maquette `Frais.dc.html` (où ce module apparaît activé) est fictive sur ce point.

## D3 — Permissions du seed

Écrans : Tableau de bord, Comptes, Validation KYC, Devises et taux, Frais et limites, Modules, Administrateurs, Rôles et permissions, Journal d'audit, Support, Contenu du site.
Actions : Voir (`VIEW`), Créer / modifier (`EDIT`), Valider (`APPROVE`), Supprimer (`DELETE`).

| Rôle            | Permissions                                                                                                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Super Admin** | Toutes les permissions sur tous les écrans.                                                                                                                                                          |
| **Opérations**  | Tableau de bord (voir) ; Comptes (voir, modifier) ; KYC (voir) ; Devises et taux, Frais et limites, Modules (voir) ; Journal d'audit (voir) ; Support (voir, modifier).                              |
| **Finance**     | Tableau de bord (voir) ; Comptes (voir) ; Devises et taux, Frais et limites (voir, modifier) ; Modules (voir) ; Journal d'audit (voir).                                                              |
| **Support**     | Tableau de bord (voir) ; Comptes (voir) ; KYC (voir) ; Support (voir, modifier).                                                                                                                     |
| **Conformité**  | Comme `SPECS.md` : Tableau de bord (voir) ; Comptes (voir, modifier) ; KYC (voir, modifier, valider) ; Devises et taux, Frais et limites (voir) ; Journal d'audit (voir) ; Support (voir, modifier). |

Règles complémentaires :

- **Administrateurs** et **Rôles et permissions** : réservés au Super Admin. Aucun autre rôle du seed ne les voit.
- **Réinitialisation du code PIN** et **blocage / déblocage d'un compte** : exigent `Comptes : modifier`.
- Validation, refus et demande de complément KYC : exigent `KYC : valider`.
- Taux de change : `Devises et taux : modifier`. Frais et plafonds KYC : `Frais et limites : modifier`. Modules : `Modules : modifier`.
- Invitation et modification d'un administrateur : `Administrateurs : modifier`. Matrice des rôles : `Rôles et permissions : modifier`.

## D4 — Frais et plafonds par devise

- Écran `/admin/parametres` : un **sélecteur CDF / USD** au-dessus de la grille de frais ; une ligne par opération **et** par devise.
- Même principe pour les **plafonds KYC** (`KycLevelLimit`) : sélecteur CDF / USD, une ligne par niveau et par devise.
- Chaque modification de frais crée une nouvelle ligne (`Fee` en ajout seul) ; la grille courante est la dernière version par couple (opération, devise). Idem pour les taux (`ExchangeRate`).

## D5 — E-mails (**complétée par D16**)

- Développement : **Mailpit** dans Docker Compose (interface web sur `http://localhost:8025`).
- Production : variables `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`.
- Modèles d'e-mails en français : **invitation** d'un administrateur (lien à usage unique valable 48 h) et **mot de passe oublié**.

## D6 — Texte de l'écran KYC

La mention sous les boutons de décision devient :

> La décision est enregistrée dans le journal d'audit. La notification par SMS arrivera en phase 2.

## D7 — KYC des agents et marchands

- Même échelle de niveaux **0 à 2** pour tous les types de comptes.
- Un agent ou un marchand doit **atteindre le niveau 2 pour être activé**.
- `KycSubmission.profile` (`CLIENT | AGENT | MERCHANT`) fixe les documents demandés :
  - client ou agent : pièce recto, pièce verso, selfie ;
  - marchand : pièce recto, pièce verso, selfie **et RCCM**.
- Libellés de la file d'attente dérivés de ce champ : « niveau N demandé » (client), « niveau agent » (agent), « RCCM + identité » (marchand).
- Interprétation retenue pour « activé » : le statut du compte reste `ACTIVE | BLOCKED` (pas de nouveau statut) ; un agent ou un marchand est considéré **activé** quand `kycLevel = 2`. Les fonctions agent / marchand (phases suivantes) vérifieront ce niveau.

## D8 — Indicateurs du tableau de bord

- **Agents actifs** = agents au statut `ACTIVE`.
- **Marchands en cours d'activation** = marchands ayant un dossier KYC au statut `PENDING` ou `INFO_REQUESTED`.

## D9 — Ajouts au modèle de données (validés avec le schéma)

- `Admin.mustChangePassword` (changement forcé à la première connexion du Super Admin du seed), `Admin.lastActiveAt` (dernière activité).
- `AdminToken` : liens d'invitation et de réinitialisation de mot de passe (haché, usage unique, expiration).
- `Role.key` : identifie le rôle Super Admin (`SUPER_ADMIN`) indépendamment de son nom.
- `Account.pinHash`, `Account.pinResetRequired` : cible de « Réinitialiser le code PIN ».
- `Account.createdById` : `null` = compte créé depuis l'application mobile.
- `AuditLog.targetLabel`, `AuditLog.detail` : colonnes « Cible » et « Détail » du journal.
- `KycSubmission.profile` (voir D7).
- Adresse IP stockée complète dans `AuditLog`, **masquée au dernier octet** à l'affichage et dans l'export CSV.

## D10 — Écrans hors maquettes

Construits sur le gabarit de `Login.dc.html` : changement de mot de passe forcé, mot de passe oublié, réinitialisation, acceptation d'invitation.
Pages « Bientôt disponible » : `/agent`, `/client`, `/admin/support`, `/admin/contenu`.

## D11 — Sécurité (choix techniques)

- JWT d'accès 15 min en mémoire côté front ; jeton de rafraîchissement en cookie `httpOnly`, `secure`, `sameSite=strict`, haché en base, avec rotation et révocation de toute la famille en cas de réutilisation.
- Protection CSRF par double soumission (cookie `kp_csrf` lisible + en-tête `X-CSRF-Token`) sur les routes qui utilisent le cookie de rafraîchissement.
- Pas de double authentification dans cette version ; l'étape de connexion est isolée dans `login.service.ts`.

---

## D12 — Deux projets séparés (remplace D1)

- Deux dépôts GitHub indépendants :
  - **API** : `https://github.com/daodjacknew225/Kinpay-api` (Node 20, Express, Prisma, MariaDB) ;
  - **Front** : `https://github.com/daodjacknew225/Kinpay-front` (Angular 21, sans SSR), qui conserve l'historique git de `KinPay-Front`.
- Plus de monorepo ni de paquet partagé :
  - le contrat entre les deux projets est `docs/openapi.yaml` (dépôt API) ; le front génère ses types TypeScript depuis ce fichier (`npm run api:types`) ;
  - les énumérations et libellés français affichés à l'écran sont dans le front (`src/app/domain`) ; la validation (Zod) et les règles métier dans l'API (`src/domain`).
- `docs/SPECS.md` et ce fichier sont dans le dépôt API ; les maquettes `design/` dans le dépôt front.

## D13 — Base de données MariaDB (remplace PostgreSQL 16 de SPECS.md)

- **MariaDB 11.8**, déjà installé sur le VPS, utilisé aussi en développement local (Docker) et dans GitHub Actions, pour que les trois environnements soient identiques. Prisma l'utilise avec son pilote MySQL (MariaDB est compatible MySQL).
- Identifiants en `CHAR(36)` (UUID), montants en `DECIMAL(18,2)`, dates en `DATETIME(3)` UTC.
- Journal d'audit append-only : deux triggers (`BEFORE UPDATE`, `BEFORE DELETE`) refusent toute modification (`SIGNAL SQLSTATE '45000'`). Le journal binaire étant désactivé sur le VPS, aucun réglage serveur n'est nécessaire.
- Contraintes `CHECK` conservées. L'unicité de la devise par défaut (index partiel en PostgreSQL) est garantie par l'API.
- Bases : `kinpay` et `kinpay_test` (tests automatisés) en local ; une base par environnement sur le VPS, créée dans ISPConfig et rattachée au site.

## D14 — Environnements

|                | Recette                                      | Production                                                       |
| -------------- | -------------------------------------------- | ---------------------------------------------------------------- |
| Adresse        | `https://recette.kinpay.cd`                  | `https://admin.kinpay.cd`                                        |
| Branche Git    | `develop`                                    | `main`                                                           |
| Déploiement    | automatique après les tests                  | après approbation manuelle (environnement GitHub « production ») |
| Site ISPConfig | `web9` (`/var/www/recette.kinpay.cd`)        | `web10` (`/var/www/admin.kinpay.cd`)                             |
| API (PM2)      | `kinpay-api-recette`, port 3101              | `kinpay-api-prod`, port 3100                                     |
| Documents KYC  | `/var/www/recette.kinpay.cd/private/storage` | `/var/www/admin.kinpay.cd/private/storage`                       |

- Sous-domaines de `kinpay.cd` (zone DNS gérée dans ISPConfig) ; `kinpay.cd` reste réservé au site public.
- Développement local : Docker uniquement sur le poste du développeur (MariaDB + Mailpit).

## D15 — Hébergement sur le VPS existant (Debian 13, ISPConfig, sans Docker)

- Le VPS héberge déjà d'autres sites, un serveur mail et un DNS, gérés par **ISPConfig** : KinPay s'y intègre sans rien modifier d'autre (pas de nginx, pas de pare-feu, pas de nouveau service système hors PM2).
- Chaque environnement est **un site ISPConfig** (SSL Let's Encrypt, PHP désactivé), avec son utilisateur Unix, comme les autres projets du serveur :
  - `web/` : le front Angular, servi par Apache ;
  - `private/api/` : versions de l'API (`releases/`, lien `current`) et `shared/.env` (secrets, jamais dans les dépôts) ;
  - `private/storage/` : documents KYC, jamais servis par Apache.
- Apache relaie `/api` vers l'API (directives ajoutées dans ISPConfig → Options → Apache Directives).
- L'API tourne sous l'utilisateur du site avec son propre PM2, relancé au démarrage par le service `pm2-<utilisateur>`.
- GitHub Actions déploie par SSH avec un utilisateur SSH ISPConfig par site (une clé de déploiement par environnement) ; les 5 dernières versions sont conservées pour revenir en arrière.

## D16 — E-mails par Resend (complète D5)

- Recette et production envoient par **Resend**, via son serveur SMTP (`smtp.resend.com`, port 465, utilisateur `resend`, mot de passe = clé API Resend). Le code d'envoi ne dépend donc pas du fournisseur.
- Domaine d'envoi `kinpay.cd`, vérifié dans Resend (enregistrements DNS ajoutés dans la zone ISPConfig) ; adresse `no-reply@kinpay.cd`.
- Développement local : Mailpit.

## D17 — Stockage des documents KYC (remplace MinIO / S3 de SPECS.md)

- Les fichiers sont dans le **dossier privé du site** (`private/storage`), hors de la racine web, lisible uniquement par l'utilisateur du site.
- Ils ne sont jamais servis directement par Apache : l'API délivre un **lien signé (HMAC-SHA256) valable 5 minutes**, vérifié à chaque lecture (`GET /api/files/...`).
- Variables : `STORAGE_DIR`, `FILE_URL_SECRET`, `FILE_URL_TTL_SECONDS`.
- Sauvegarde : le dossier du site est inclus dans les sauvegardes ISPConfig, avec la base de données.

## D18 — Nommage

- L'environnement de test hébergé s'appelle **recette**, pour ne pas le confondre avec les tests automatisés.

## D19 — Longueur minimale des mots de passe administrateur

- À la demande du porteur du projet (01/12/2026), le minimum passe de 12 à **4 caractères** ; au moins une lettre et un chiffre restent obligatoires.
- Risque accepté : un mot de passe court se devine plus facilement (le blocage après 5 essais ne protège pas en cas de fuite des empreintes). Les recommandations usuelles (ANSSI, OWASP) sont d'au moins 8 caractères, 12 pour un compte administrateur.
- La valeur est une seule constante (`PASSWORD_MIN_LENGTH`, dans `src/domain/password-policy.ts` de l'API et `src/app/domain/password-policy.ts` du front) : à relever avant la mise en production si la politique change.

## D20 — Noms en français dans la base de données

- À la demande du porteur du projet (01/12/2026), toutes les **tables et colonnes** portent des noms français en `snake_case` (ex. `administrateurs.prenom`, `journal_audit.cree_le`), lisibles directement dans phpMyAdmin.
- Le code garde ses noms anglais (modèles Prisma, API, front) : la correspondance est faite dans `prisma/schema.prisma` par `@@map` (tables) et `@map` (colonnes). Les valeurs codées (`ACTIVE`, `PENDING`, `CLIENT`…) restent des codes en majuscules.
- Les tables existantes ont été renommées par la migration `20261201120000_noms_francais` (RENAME TABLE / RENAME COLUMN, sans perte de données) ; triggers du journal d'audit recréés (`journal_audit_sans_modification`, `journal_audit_sans_suppression`).
- Règle pour les prochaines tables : nom de table au pluriel en français, colonnes en français, `<entite>_id` pour les clés étrangères, `cree_le` / `modifie_le` pour les dates.

## D21 — Gestion des comptes administrateur

- À la demande du porteur du projet (01/12/2026), page dédiée **`/admin/administrateurs`** (menu _Administration_), écran `ADMINS` de la matrice D3. Pas de maquette : présentation reprise du tableau de `Comptes.dc.html`.
- L'écran **Rôles et permissions** ne montre plus la liste « Administrateurs avec ce rôle » ni le bouton « Inviter un administrateur » (SPECS §2, écran 6) : tout se fait depuis la page Administrateurs (demande du porteur du projet, 01/12/2026). Le nombre d'administrateurs par rôle reste affiché dans la liste des rôles.
- Liste de tous les administrateurs avec recherche (prénom, nom, e-mail) et filtres rôle / statut ; blocage en cours et validité du lien d'invitation affichés.
- Fenêtre « Gérer » — avec `Administrateurs : modifier` : modifier prénom, nom et rôle ; renvoyer l'invitation (nouveau lien de 48 h, l'ancien est invalidé) ; débloquer (blocage de 30 min après 5 essais) ; envoyer un lien de réinitialisation du mot de passe (1 h, sessions ouvertes fermées, jamais pour soi-même) ; désactiver / réactiver.
- **Suppression** : uniquement l'annulation d'une invitation jamais acceptée (aucun mot de passe choisi), avec `Administrateurs : supprimer`. Un administrateur qui s'est déjà connecté n'est jamais supprimé, seulement désactivé (traçabilité du journal d'audit).
- Réactiver un compte dont l'invitation n'a jamais été acceptée le remet au statut « Invitation envoyée » (il faut renvoyer l'invitation).
- Règles inchangées : pas de modification de son propre rôle ni de sa propre désactivation ; un Super Admin n'est modifiable que par un Super Admin ; il reste toujours un Super Admin actif.
- `GET /admin/roles` est aussi lisible avec `Administrateurs : voir` (filtre et choix du rôle sur la page Administrateurs) ; la modification des rôles exige toujours `Rôles et permissions : modifier`.
- Chaque action est journalisée : `ADMIN_UPDATED`, `ADMIN_INVITE_RESENT`, `ADMIN_INVITE_CANCELLED`, `ADMIN_UNLOCKED`, `ADMIN_PASSWORD_RESET_SENT` (en plus des actions existantes).

## D22 — Invitation par mot de passe temporaire

- À la demande du porteur du projet (01/12/2026), l'e-mail d'invitation contient un **mot de passe temporaire** au lieu d'un lien d'activation (remplace le lien « à usage unique valable 48 h » de SPECS §2, écran 6).
- Le mot de passe est **unique pour chaque invité** : 12 caractères aléatoires (lettres et chiffres, sans caractères ambigus), générés par l'API, stockés hachés (Argon2id), jamais affichés dans la console.
- Il est valable **48 heures** (expiration portée par un jeton `INVITE`). « Renvoyer l'invitation » en génère un nouveau ; l'ancien ne fonctionne plus.
- La première connexion avec ce mot de passe fait passer le compte de « Invitation envoyée » à « Actif » (`INVITE_ACCEPTED` au journal) et **impose de choisir un nouveau mot de passe** avant d'accéder à la console.
- Une invitation est « non acceptée » tant que l'invité ne s'est jamais connecté : c'est la condition pour l'annuler (D21).
- L'ancien parcours par lien (`POST /admin/auth/accept-invite`, page `/admin/invitation`) est supprimé.
- E-mails : Resend en SMTP (`SMTP_HOST=smtp.resend.com`, `SMTP_USER=resend`, `SMTP_PASSWORD` = clé API Resend, dans le `.env` du serveur uniquement) ; l'expéditeur `no-reply@kinpay.cd` exige que le domaine `kinpay.cd` soit vérifié dans Resend.

## D23 — Nom officiel : KinPay Cash

- Nom officiel de l'application communiqué par le porteur du projet (01/12/2026) : **KINPAY CASH**, écrit **« KinPay Cash »** dans l'interface et les e-mails (logo, titres d'onglet « KinPay Cash Admin · … », textes, e-mails, expéditeur `KinPay Cash <no-reply@kinpay.cd>`).
- Inchangés : noms de domaine (`kinpay.cd`), noms des dépôts, du code, des bases et des processus (`kinpay-api-*`). Les maquettes `design/*.dc.html` gardent « KinPay » : l'application les reprend avec le nouveau nom.

## D24 — Écran « Devises, taux et frais »

- À la demande du porteur du projet (02/12/2026), l'écran `/admin/parametres` (maquette `Frais.dc.html`) est livré avant le Sprint 2, en entier : devises, taux USD → CDF, grille de frais, **plafonds KYC** (D4) et **modules** (l'entrée « Modules » du menu mène à la section `#modules`).
- **Devises** : CDF reste la devise par défaut, toujours active ; **USD peut être désactivée**. Une devise désactivée disparaît des sélecteurs de frais et de plafonds, et l'API refuse de modifier ses frais et plafonds (`CURRENCY_INACTIVE`).
- **Taux** : saisie manuelle uniquement ; l'option « API de taux » est visible mais grisée (« bientôt disponible ») tant qu'aucun fournisseur n'est choisi. Chaque enregistrement ajoute une version (historique des 10 dernières valeurs affiché). Le taux d'achat ne peut pas dépasser le taux de vente.
- **Frais** : une ligne par opération et par devise (sélecteur CDF / USD) ; chaque ligne modifiée crée une nouvelle version (D4). « Payé par » n'est pas modifiable (comme la maquette). Case vide = montant à définir. Le minimum ne dépasse pas le maximum ; pourcentage entre 0 et 100.
- **Plafonds KYC** : par transaction, par jour et solde maximum, par niveau (0 à 2) et par devise ; le plafond par transaction ne dépasse pas le plafond par jour.
- **Enregistrement** : un seul bouton « Enregistrer les modifications » ; une fenêtre de confirmation liste chaque ancienne et nouvelle valeur ; chaque changement est inscrit au journal d'audit (`EXCHANGE_RATE_UPDATED`, `FEES_UPDATED`, `LIMITS_UPDATED`, `MODULE_TOGGLED`, `CURRENCY_TOGGLED`). Quitter la page avec des modifications non enregistrées demande confirmation.
- **Permissions** (D3) : devises et taux → `Devises et taux` ; frais et plafonds → `Frais et limites` ; modules → `Modules`. Sans « modifier », la section est en lecture seule ; sans « voir », elle n'est pas affichée.
- Saisie à la française acceptée (« 2 850,5 ») ; montants échangés en chaînes décimales pour ne rien perdre en précision.

## D25 — Gestion des devises (complète D24)

- À la demande du porteur du projet (02/12/2026), les devises se gèrent depuis la carte « Devises » de `/admin/parametres` (permission `Devises et taux : modifier`) : **ajouter**, **modifier le nom et le symbole**, **activer / désactiver**.
- **Ajout** : code ISO 4217 à 3 lettres (ex. EUR), fixé à la création ; nom et symbole. La devise est créée active, avec sa grille de frais (8 opérations, payeur par défaut) et ses plafonds KYC (niveaux 0 à 2) **à définir**.
- **Pas de taux de change** pour les devises ajoutées : seul le taux USD → CDF existe.
- **CDF reste la devise par défaut**, toujours active ; la devise par défaut n'est pas modifiable.
- **Aucune suppression** : une devise se désactive seulement (historique des frais, plafonds et journal d'audit conservé). Désactivée, elle disparaît des sélecteurs de frais et de plafonds ; ses valeurs reviennent si elle est réactivée.
- Les devises s'enregistrent tout de suite par leur propre fenêtre (l'ancienne valeur est affichée sous chaque champ modifié), indépendamment du bouton « Enregistrer les modifications » des taux, frais, plafonds et modules.
- Journal d'audit : `CURRENCY_CREATED`, `CURRENCY_UPDATED`, `CURRENCY_TOGGLED`.
- API : `POST /admin/settings/currencies`, `PATCH /admin/settings/currencies/:code` (remplace le `PUT` de D24).

## D26 — Finition visuelle de la console

- À la demande du porteur du projet (02/12/2026), la **console** est modernisée en gardant la **structure des maquettes** (organisation des écrans, textes, couleurs de marque bleu nuit / bleu KinPay) : les maquettes restent la référence de structure, plus de finition au pixel près.
- Style « relief doux », dans l'esprit des fenêtres : coins plus arrondis, ombres légères, dégradés très clairs, pastilles d'icône.
  - **Menu latéral** : dégradé bleu nuit, une icône par entrée, entrée active en relief, carte de l'utilisateur en bas ; largeur portée de 240 à 256 px.
  - **En-têtes de page** : pastille d'icône (la même que l'entrée du menu), fond en léger dégradé.
  - **Cartes, tableaux, barre de filtres** : panneaux arrondis et ombrés ; en-têtes de colonnes en petites capitales ; survol des lignes.
  - **Boutons et champs** : bouton principal en dégradé, anneau bleu au focus des champs.
  - **Fenêtres** : habillage commun (en-tête avec pastille, bouton fermer, pied gris, animation, fond flouté).
  - **Écrans à venir** et **accès limité** : état vide illustré.
- **Pages de connexion** (connexion, mot de passe oublié, nouveau mot de passe, changement de mot de passe) : même finition, ajoutée dans un second temps à la demande du porteur du projet (02/12/2026) — panneau bleu nuit en dégradé avec trois garanties illustrées, carte de formulaire avec pastille cadenas, mêmes champs et boutons que la console (`styles/_console.scss`, portée `.auth`).

## D27 — Écran « Devises » (remplace l'écran à sections de D24)

- À la demande du porteur du projet (02/12/2026), l'entrée du menu devient **« Devises »** et l'écran `/admin/parametres` n'affiche plus que **la liste des devises, en cartes** (code, nom, symbole, état ; carte « Ajouter une devise » ; bouton « Modifier » par carte). Permission : `Devises et taux`.
- **Retirés de l'écran pour l'instant** (en attendant que le porteur du projet précise où les placer) : taux de change USD → CDF, grille de frais, plafonds KYC et modules ; l'entrée « Modules » du menu est retirée.
- L'API, les données et le journal d'audit de ces réglages sont **conservés** (routes `/admin/settings/exchange-rates`, `/fees`, `/limits`, `/modules/:key`) : ils pourront être rebranchés sans perte. Le code front retiré reste dans l'historique Git.
- Règles des devises inchangées (D25).

## D28 — Options des devises et taux du marché

- À la demande du porteur du projet (02/12/2026), chaque carte de l'écran « Devises » (D27) porte un **interrupteur Activer / Désactiver** (CDF verrouillé ; la désactivation demande confirmation) et trois **options** : **Modifier** (nom, symbole), **Taux & Frais** et **Plafonds KYC**. Pour une devise désactivée, seule « Modifier » reste disponible.
- **Taux & Frais** (grande fenêtre) : taux « 1 XXX → CDF » (achat, vente, historique des 10 dernières valeurs) et grille des 8 frais de la devise ; récapitulatif avant → après avant d'enregistrer. CDF, devise de référence, n'a pas de taux (frais seulement). **Chaque devise a désormais son taux vers CDF** (remplace « pas de taux pour les devises ajoutées » de D25).
- **Taux du marché** : à la demande du porteur du projet, l'API **ExchangeRate-API** (https://www.exchangerate-api.com, accès libre sans clé, mis à jour une fois par jour, CDF disponible) fournit le cours moyen ; l'API KinPay l'interroge (`GET /admin/settings/currencies/:code/market-rate`, cache 1 h, adresse configurable `RATE_API_URL`) et la console propose « Utiliser ce taux » pour préremplir achat et vente. La source est citée à l'écran, comme l'exigent les conditions du fournisseur. Les taux repris du marché sont enregistrés avec la source `API` (« taux du marché » au journal d'audit). En cas d'indisponibilité, la saisie manuelle reste possible (`MARKET_RATE_UNAVAILABLE`).
- **Plafonds KYC** (fenêtre) : niveaux 0 à 2 de la devise, avec le même récapitulatif.
- API : `GET /admin/settings/currencies/:code` (détail : taux, frais, plafonds) ; `POST /admin/settings/exchange-rates` prend désormais `base` (devise) et accepte la source `API`.
- Ajustement (02/12/2026, à la demande du porteur du projet) : dans « Taux & Frais », **plus de saisie manuelle** du taux ni de mention de la source sous le taux du marché. Le taux se met à jour uniquement par « Utiliser ce taux » (achat = vente = cours du marché), avec « Annuler » pour revenir au taux enregistré ; la fenêtre affiche le taux enregistré et le nouveau taux en attente. La source reste citée sous les cartes de l'écran « Devises » (conditions d'ExchangeRate-API). Si l'API de taux est indisponible, le taux ne peut pas être modifié (les frais, si).

## D29 — Frais par plages

- À la demande du porteur du projet (02/12/2026), les frais de chaque opération se définissent **par plages de montant** (remplace la grille fixe / % / minimum / maximum de D4) : pour chaque plage, un **seuil « à partir de »** (montant de l'opération, dans la devise de la grille) et un frais **en pourcentage** (0 à 100) **ou en montant fixe**.
- Les plages se suivent : la **première commence à 0**, les seuils sont **strictement croissants**, chaque plage s'arrête où commence la suivante et la dernière vaut « et plus » (ni trou ni chevauchement possible). Pas de minimum ni de maximum par plage. 20 plages au plus par opération ; aucune plage = frais **à définir**.
- Données : table `plages_frais` (`frais_id`, `a_partir_de`, `type` PERCENT | FIXED, `valeur`) rattachée à chaque version de `frais` ; les colonnes `fixe`, `pourcentage`, `minimum`, `maximum` sont supprimées (migration `20261202180000_plages_frais` ; aucune valeur n'avait été saisie). Chaque enregistrement d'une opération crée une nouvelle version avec ses plages (historique, D4) et une entrée `FEES_UPDATED` au journal d'audit (« à définir → 0 : 500 FC · dès 10 000 FC : 1,5 % »).
- Console : dans « Taux & Frais », chaque opération affiche le résumé de ses plages ; « Définir / Modifier » déplie l'éditeur (à partir de, type, valeur, ajouter / supprimer une plage) ; récapitulatif avant → après avant d'enregistrer.

## D30 — Gestion des comptes (clients, agents, marchands)

- Écrans `/admin/comptes` et `/admin/comptes/:id` selon `Comptes.dc.html` et `FicheCompte.dc.html` (SPECS, écrans 3 et 4). L'onglet ouvert est gardé dans l'adresse (`?type=clients|agents|marchands`). Les compteurs des onglets appliquent les mêmes filtres que la liste (hors type).
- Choix par défaut, **à confirmer par le porteur du projet** :
  - **Création par l'équipe** (« + Créer un compte », `Comptes : modifier`) : prénom et nom obligatoires pour un client ou un agent, **raison sociale** pour un marchand (gérant facultatif) ; téléphone congolais obligatoire et unique (saisie libre, enregistré en E.164 `+243` + 9 chiffres commençant par 8 ou 9) ; e-mail, date de naissance, adresse, commune et ville facultatifs. Le compte démarre **actif, au niveau KYC 0**, sans code PIN : le titulaire le choisit à sa première connexion à l'application (`pinResetRequired`).
  - **Réinitialiser le code PIN** : efface le code actuel et impose d'en choisir un nouveau à la prochaine connexion ; commentaire facultatif repris au journal. Le SMS de prévenance arrivera en phase 2.
  - **Bloquer** : motif obligatoire (5 caractères au moins) et confirmation ; **débloquer** : commentaire facultatif. Le motif du blocage reste au journal après le déblocage.
  - **Notes internes** : 2 000 caractères au plus, ni modifiables ni supprimables, journalisées (`ACCOUNT_NOTE_ADDED`).
  - **Export CSV** : mêmes filtres que la liste ; l'export de données personnelles est **journalisé** (`ACCOUNTS_EXPORTED`).
  - **Vignettes KYC** de la fiche (dernier dossier validé) : visibles seulement avec `Validation KYC : voir` ; sinon la fiche indique le type de pièce et ses 4 derniers chiffres.
  - Badge KYC « **En attente** » dans la liste tant qu'un dossier est `PENDING` ou `INFO_REQUESTED`.
- Historique administratif de la fiche : entrées du journal ciblant le compte (`targetType = ACCOUNT`) et ses dossiers KYC (`targetType = KYC_SUBMISSION`, à utiliser par l'écran KYC). La création depuis l'application mobile, qui n'est pas au journal, est affichée « Compte créé · Application mobile ».
- `seed:demo` ajoute 35 comptes fictifs (24 clients, 6 agents, 5 marchands) avec dossiers KYC, vignettes d'illustration, blocages et notes.

## D31 — Monnaies et cryptomonnaies, logos

- À la demande du porteur du projet (03/12/2026), l'application gère **deux types de devises** : les **monnaies** (`FIAT`) et les **cryptomonnaies** (`CRYPTO`). Le type se choisit à l'ajout et ne change plus. L'écran « Devises » (D27) a **deux sections** : Monnaies, puis Cryptomonnaies ; chaque section a sa carte « Ajouter ».
- **Code** : 3 lettres ISO 4217 pour une monnaie (`EUR`) ; 2 à 10 lettres ou chiffres pour une crypto (`BTC`, `USDT`). Il ne change plus.
- **Décimales choisies par devise** (0 à 8), à l'ajout, puis fixes : 2 par défaut pour une monnaie, 8 pour une crypto. L'API refuse un frais fixe, un seuil de plage ou un plafond plus précis que la devise (`CURRENCY_DECIMALS`) ; les pourcentages gardent 2 décimales. Montants et taux passent en `DECIMAL(28,8)`, codes de devise en `VARCHAR(10)` (migration `20261203100000_devises_crypto`, qui élargit seulement : aucune donnée modifiée).
- **Logo** téléversé par l'admin (fenêtres Ajouter / Modifier) : PNG, JPEG, WebP ou SVG, **200 Ko au plus** ; le contenu est vérifié (signature du fichier ; SVG sans script ni lien externe). Stocké dans le stockage privé (D17), servi publiquement par `GET /api/public/currencies/:code/logo` (cache d'une journée, adresse versionnée ; SVG servi avec une politique de sécurité qui interdit tout script). Sans logo, la carte affiche une pastille avec le symbole (bleue pour une monnaie, orange pour une crypto). Ajout, remplacement et retrait du logo sont journalisés (`CURRENCY_UPDATED`).
- **Taux du marché d'une crypto** : **CoinGecko** (accès public sans clé, `CRYPTO_RATE_API_URL`) donne le cours en dollars, multiplié par le cours USD → CDF d'ExchangeRate-API (D28). Le symbole est rattaché à la crypto la mieux classée qui porte exactement ce symbole ; le nom retenu est affiché avec la source (« CoinGecko (Tether) »). Cache de 10 minutes. Même usage que pour les monnaies : « Utiliser ce taux ».

## D32 — Transactions en READ COMMITTED (MariaDB 11.8)

- Constat (03/12/2026) : la première action après une minute d'inactivité échouait (erreur 500), la deuxième passait. MariaDB 11.8 active par défaut `innodb_snapshot_isolation` : en REPEATABLE READ, une écriture qui dépend d'une ligne modifiée par une autre connexion depuis le début de la transaction est refusée (erreur 1020). La mise à jour de la « dernière activité » de l'administrateur, lancée en parallèle de l'action, modifiait la ligne référencée par le journal d'audit.
- Correction : toutes les transactions de l'API passent en **READ COMMITTED** (option par défaut du client Prisma) ; l'unicité et l'intégrité restent garanties par les contraintes de la base. La « dernière activité » est enregistrée **avant** l'action, plus en parallèle. Test de non-régression : `test/transactions.test.ts`.
- Concerne aussi la recette et la production (même version de MariaDB) : la correction part avec le prochain déploiement.

## D33 — Fiche d'un compte réorganisée, photo du titulaire

- À la demande du porteur du projet (03/12/2026), la fiche `/admin/comptes/:id` est réorganisée : **bandeau profil** (grande photo, nom, badges type / statut / KYC, téléphone, e-mail, date d'inscription, dernière connexion, actions), puis deux colonnes — **Identité** et **Vérification d'identité (KYC)** à gauche, **Notes internes** et **Historique administratif** à droite — et, en pleine largeur, les **plafonds du niveau** (une ligne par devise active, avec son logo ; remplace le tableau à une colonne par devise, illisible avec plusieurs devises) et l'encadré **Portefeuilles** (phase 2).
- **Photo du titulaire** : par défaut, le **selfie du dernier dossier KYC validé** (visible avec `Validation KYC : voir`, comme les autres documents) ; l'équipe peut la remplacer par une photo téléversée (`Comptes : modifier`, JPEG, PNG ou WebP, 1 Mo au plus ; la console la réduit à 512 px avant l'envoi). « Retirer la photo » revient au selfie. Sans photo : initiales. La photo reste **privée** (stockage privé, lien signé de 5 minutes, D17). Changements journalisés (`ACCOUNT_PHOTO_UPDATED`). Colonne `comptes.photo_cle` (migration `20261203120000_photo_compte`). La même photo (ou les initiales) s'affiche à côté du nom dans la liste des comptes.

## D34 — Gestion des puces NFC

- À la demande du porteur du projet (03/12/2026), nouvel écran **`/admin/nfc` « Puces NFC »** (menu _Comptes_) et nouvel écran **`NFC`** dans la matrice des permissions : `voir` pour consulter, `modifier` pour toute action. Droits par défaut : Super Admin (tout), Opérations et Conformité (voir, modifier), Finance et Support (voir) ; une migration les accorde aux rôles du seed existants (un rôle personnalisé n'est pas touché).
- **Puces** : réservées aux **comptes clients** ; **un client peut avoir plusieurs puces**. Identifiant (UID) de **4, 7 ou 10 octets** en hexadécimal, saisi avec ou sans séparateurs, enregistré en majuscules sans séparateur, affiché « 04:A2:3B:… ». **Unique pour toutes les puces, même désactivées** : une puce perdue ne peut pas être réattribuée à un autre client. Libellé facultatif (carte, bracelet…). Une puce enregistrée est **active d'emblée**.
- **Quatre statuts** : Active → **Suspendue** (temporaire, réactivable) ; **Bloquée** (perte ou fraude, immédiat ; débloquable après vérification) ; **Désactivée** (définitif, irréversible ; plus aucune modification). Chaque changement exige un **motif** et une **confirmation**, et s'inscrit au journal d'audit (nouveau type `NFC`) avec l'avant / après.
- **Identifiant** : « Modifier l'identifiant » corrige une erreur de saisie sur la même puce ; « Remplacer la puce » associe une nouvelle puce au client et désactive définitivement l'ancienne (qui pointe vers la nouvelle). Les deux exigent la **double saisie** du nouvel identifiant (vérifiée par l'API), un motif et une confirmation.
- **Frais** : nouvelle opération **« Paiement NFC »** dans « Taux & Frais » de chaque devise (mêmes plages % ou fixe, D29). Son **payeur se choisit : client ou marchand** (marchand par défaut) ; les autres opérations gardent leur payeur fixé (`FEE_PAYER_LOCKED`). Le changement de payeur crée une nouvelle version et s'inscrit au journal.
- **Transactions et frais prélevés** : conformément aux SPECS (transactions en phase 2), les écrans sont **construits mais vides** ; la table `transactions_nfc` (puce, client, marchand, montant, frais, payeur, résultat réussi / échoué / annulé) est prête pour le moteur de paiement, qui l'alimentera. Aucune donnée fictive.
- La fiche d'un client affiche ses puces (avec « Associer une puce » et « Gérer ») ; son historique administratif reprend les événements de ses puces. Migration `20261203140000_puces_nfc`.

## D35 — Photo de profil des administrateurs

- À la demande du porteur du projet (04/12/2026), chaque administrateur peut avoir une **photo de profil** : JPEG, PNG ou WebP, 1 Mo au plus (la console la réduit à 512 px avant l'envoi), contenu vérifié. Stockage privé, lien signé de 5 minutes (D17). Sans photo : initiales.
- **Qui la change** : chacun **sa propre photo**, sans permission particulière (clic sur sa photo en bas du menu, fenêtre « Ma photo ») ; celle d'un collègue avec `Administrateurs : modifier` (fenêtre « Gérer »), un Super Admin n'étant modifiable que par un Super Admin. Ajout, remplacement et retrait journalisés (`ADMIN_PHOTO_UPDATED`).
- **Où elle s'affiche** : carte de l'utilisateur en bas du menu, liste des administrateurs, en-tête de la fenêtre « Gérer », et à côté du nom de l'auteur dans le journal d'audit.
- Colonne `administrateurs.photo_cle` (migration `20261204090000_photo_administrateur`). Routes : `PUT|DELETE /admin/me/photo`, `PUT|DELETE /admin/admins/:id/photo`.

## D36 — Écran « Validation KYC »

- À la demande du porteur du projet (04/12/2026), l'écran **`/admin/kyc` « Validation KYC »** remplace la page d'attente. À gauche, la **file des dossiers** (filtres par type de compte et par statut ; en attente par défaut, **le plus ancien en premier** ; ancienneté en rouge au-delà de 48 h). À droite, le **dossier ouvert** : photos (lien signé de 5 minutes, D17), informations déclarées (numéro de pièce masqué, 4 derniers caractères), **4 points de contrôle**, motif, décision, historique du dossier. Adresse partageable : `?dossier=…&statut=…`.
- **Niveaux** : les niveaux 1 et 2 d'un client demandent **les mêmes pièces** (recto, verso, selfie) ; seuls les **plafonds** diffèrent. Un client demande un niveau supérieur au sien ; un agent ou un marchand demande toujours le niveau 2 (le marchand ajoute son RCCM).
- **Décisions** : « Valider le niveau N » exige les 4 points cochés et fixe le niveau KYC du compte ; « Refuser » et « Demander un complément » exigent un **motif** de la liste. Toute décision s'inscrit au journal d'audit (cible `KYC_SUBMISSION`, visible dans l'historique de la fiche). Permissions : valider et refuser = `Validation KYC : valider` ; demander un complément et déposer = `Validation KYC : modifier` ; consulter = `voir`.
- **Dépôt depuis la fiche du compte** (phase 1, l'application mobile ne déposant pas encore) : bouton « Déposer un dossier KYC » (type et numéro de pièce, photos JPEG, PNG ou WebP de 3 Mo au plus, réduites à 2000 px par la console, contenu vérifié). Un seul dossier ouvert par compte (`KYC_ALREADY_PENDING`). Si un complément est demandé, « Déposer le complément » remplace seulement les documents fournis et remet le dossier en attente. Journalisé (`KYC_SUBMITTED`, `KYC_RESUBMITTED`). Seule la route de dépôt accepte un corps JSON de 16 Mo ; les autres restent à 100 Ko.
- La **notification du client par SMS** arrivera en phase 2 (D6) : l'écran le rappelle sous les boutons. Aucune migration : les tables KYC existaient déjà.

## D37 — Sprint 2 : clôture et compléments

- À la date du 04/12/2026, le critère d'acceptation du Sprint 2 (SPECS §8) est atteint avec D30 et D36. Le porteur du projet **valide les choix par défaut de D30** (création par l'équipe au niveau 0 sans code PIN, motif de blocage de 5 caractères au moins, notes ni modifiables ni supprimables, export CSV journalisé, pièces visibles avec `Validation KYC : voir`) et le dépôt de dossier par l'équipe (D36). Il retient quatre compléments :
- **Visionneuse des pièces** (écran KYC et fiche d'un compte) : la vignette s'ouvre en grand dans la console au lieu d'un nouvel onglet. Zoom (100 à 400 %), image entière, rotation par quart de tour, glisser pour se déplacer, **comparaison côte à côte avec le selfie**, vignettes et clavier (← →, + −, 0, R, Échap). Si le lien signé (5 minutes, D17) a expiré, « Recharger les images » redemande des liens neufs.
- **Tous les dossiers KYC sur la fiche** (`kycSubmissions` dans `GET /admin/accounts/:id`), du plus récent au plus ancien : demande, date de dépôt, décision (date, auteur, motif) et lien « Voir » vers l'écran KYC (avec `Validation KYC : voir`).
- **E-mail qui ne part pas** : l'envoi est réessayé une fois après 2 secondes en cas d'erreur réseau passagère (constat du 04/12/2026 : résolution DNS ratée). S'il échoue encore, l'action reste enregistrée, l'échec est inscrit au journal (`EMAIL_NOT_SENT`, type Connexion) et l'invitation, le renvoi ou le lien de réinitialisation répondent `emailSent: false` : la console affiche une alerte qui invite à réessayer au lieu de « Invitation envoyée ». « Mot de passe oublié » garde la même réponse (pas d'indice sur l'existence du compte), seul le journal note l'échec.
- **Test front intermittent en CI** : deux causes. (1) Un fichier de test en importait un autre (`nfc-dialogs.spec.ts` prenait une fixture dans `nfc.page.spec.ts`) : selon la répartition des fichiers entre les processus de Vitest, les tests de la page NFC s'enregistraient dans l'autre fichier et le leur se retrouvait vide (« No test suite found »). La fixture est passée dans `src/app/testing/fixtures.ts`, et une règle ESLint interdit désormais d'importer un fichier de test. (2) Sur une machine très chargée, Vitest ne démarrait pas ses processus dans son délai fixe de 60 secondes : les tests tournent en fils d'exécution (`pool: 'threads'`), sur la moitié des cœurs au plus. En cas d'échec, la CI publie un extrait du journal Vitest en annotation (lisible sans accès aux journaux) : c'est ce qui a permis de trouver la cause (1).
- Aucune migration.

## D38 — Sprint 3 : tableau de bord

- À la demande du porteur du projet (04/12/2026), le Sprint 3 se limite au **tableau de bord** (`/admin`, SPECS écran 2) : devises, taux et frais sont jugés terminés (D24 à D29) ; le site public et l'écran « Contenu du site » ne sont pas retenus pour l'instant ; l'écran « Modules » reste retiré (D27).
- **Design d'après la maquette « Tableau de bord »** fournie par le porteur du projet le 05/12/2026 (après une version fidèle à `Main.dc.html`, puis une version « cartes enrichies »). La maquette montre des données de phase 2 (solde global, crypto, cartes virtuelles, transactions de tous types) : le porteur du projet a choisi de garder sa mise en page et son style, **remplis avec les données réelles** de la phase 1.
- API : `GET /admin/dashboard` (`Tableau de bord : voir`). Chaque bloc n'est calculé que si l'administrateur peut voir l'écran correspondant, sinon il vaut `null` et la console le masque : comptes, répartition et inscriptions avec `Comptes : voir` ; file KYC avec `Validation KYC : voir` ; puces et paiements NFC avec `Puces NFC : voir` ; dernières actions avec `Journal d'audit : voir`.
- **Disposition de la maquette** (corrigée le 05/12/2026 à la demande du porteur du projet) : les 4 cartes vedettes sur une seule ligne, puis une rangée de raccourcis (tuiles, icône au-dessus du libellé), puis trois colonnes « Évolution des comptes » (large), « Répartition des clients », « Résumé », puis « Derniers paiements NFC » et « Dossiers KYC à traiter », enfin « Dernières actions ». La disposition suit la largeur réelle de la zone (requêtes de conteneur, pas la taille de l'écran) : deux cartes par ligne et l'évolution seule sur sa ligne quand la zone est moyenne, tout en colonne sur téléphone ; jamais une carte seule sur une ligne.
- **En-tête** : la salutation, la date et l'heure de Kinshasa (UTC+1, mise à jour toutes les 30 secondes) et la cloche KYC sont désormais dans l'en-tête unique de la console, commun à tous les écrans (D39).
- **Cartes vedettes** (dégradés, chacune mène à son écran) : clients (total, « +N sur 7 jours », aujourd'hui compris) ; validation KYC (dossiers en attente, statut `PENDING`, même nombre que la pastille du menu ; pastilles « en retard », « à compléter » — statut `INFO_REQUESTED` — et « validés 7 j ») ; paiements NFC réussis sur 7 jours (évolution en % par rapport aux 7 jours d'avant, montants par devise) ; puces NFC actives (« +N enregistrées sur 7 jours »).
- **Actions rapides** : seulement celles que le rôle permet, aucune action factice. « Ajouter un client », « Ajouter un agent » et « Créer un marchand » (`Comptes : modifier`) ouvrent la fenêtre de création de compte puis la fiche du nouveau compte ; « Enregistrer une puce » (`Puces NFC : modifier`) ouvre la fenêtre d'enregistrement ; liens vers les puces NFC, la validation KYC, les devises et taux, le journal d'audit. Les actions tiennent sur une rangée ; quand la place manque, 4 puis 2 par rangée.
- **Évolution des comptes** : courbe du nombre total de comptes (clients, agents, marchands) à la fin de chaque jour, sur 7 ou 30 jours, reconstituée à partir du total actuel et des inscriptions du jour (`accounts.signups`, heure de Kinshasa). Une seule série, valeur du dernier jour en étiquette, détail du jour au survol ou au clavier (flèches), « Voir le tableau » pour tous les chiffres.
- **Répartition des clients** : barre segmentée (part en % dans les segments assez larges) et liste chiffrée, au lieu de l'anneau de la maquette (plus lisible pour comparer des parts). Chaque client est compté une seule fois : bloqué d'abord (quel que soit son niveau), puis « KYC en attente » (dossier en attente ou en attente de complément), « KYC validé » (niveau 1 ou 2) et « Sans KYC » (niveau 0).
- **Derniers paiements NFC** (à la place des « transactions récentes » de la maquette) : les 5 derniers paiements, quel que soit leur statut (client, marchand, montant, statut, date) ; « Voir tout » ouvre l'onglet Transactions de l'écran NFC.
- **Résumé** : une ligne par indicateur (clients, agents actifs, marchands en activation, puces actives, paiements NFC sur 7 jours, dossiers KYC en attente et en retard), chacune mène à son écran.
- **Dossiers KYC à traiter** : les 5 plus anciens de la file (titulaire, type, demande, téléphone, ancienneté en rouge au-delà de 48 h) ; « Examiner » ouvre le dossier dans l'écran KYC.
- **Dernières actions** : les 5 dernières lignes du journal d'audit, **hors type Connexion** (connexions, déconnexions, mots de passe), en frise ; lien vers le journal.
- Bandeau discret « Soldes et portefeuilles en CDF / USD » réservé au grand livre (phase 2).
- La liste des comptes accepte toujours `/admin/comptes?q=…` (recherche préremplie), même si le tableau de bord n'a plus de champ de recherche.
- Aucune migration.

## D39 — Nouveau menu latéral et en-tête unique

- D'après la maquette « menu » du porteur du projet (05/12/2026). Choix du porteur : entrées de phase 2 grisées « Bientôt » ; écrans d'administration dans un sous-menu « Paramètres » ; profil en haut à droite ; encart conservé.
- **Marque** : logo « K », « KinPay Cash », sous-titre « Plateforme d'Administration ».
- **Liste sans titres de section**, dans l'ordre de la maquette : Tableau de bord ; Comptes clients, Agents, Marchands (chacun ouvre son onglet de l'écran Comptes, `?type=clients|agents|marchands`) ; Puce NFC ; Cartes virtuelles, Portefeuilles Crypto, Transactions (grisés) ; KYC / Vérification (avec la pastille des dossiers en attente) ; Rapports & Statistiques, Support, Contenu du site (grisés) ; Paramètres.
- **Comptes clients, Agents, Marchands : trois écrans distincts** (demande du porteur : « Compte client c'est seulement pour la gestion des clients »). Chacun a son titre (« Comptes clients », « Agents », « Marchands »), ses filtres et son tableau, sans onglets vers les autres types. Le bouton de création crée un compte de ce type (« + Créer un client »…) : la fenêtre ne propose plus de choisir le type. Le fil d'Ariane d'une fiche ramène à l'écran de son type. L'adresse reste `/admin/comptes?type=…` ; l'API ne change pas (les compteurs par type qu'elle renvoie ne sont plus affichés).
- **Entrées « Bientôt »** : grisées, non cliquables et hors du parcours au clavier, visibles par tous les rôles.
- **Paramètres** se déplie : Devises et taux, Administrateurs, Rôles et permissions, Journal d'audit. Le sous-menu s'ouvre de lui-même sur l'un de ses écrans. Comme toute entrée, chaque écran n'apparaît qu'avec sa permission « Voir », et Paramètres disparaît s'il est vide.
- **Encart décoratif** « KinPay Cash — Votre argent vous accompagne partout » en bas, avec une carte illustrée marquée « KinPay » (pas « VISA »). Il est masqué si l'écran fait moins de 720 px de haut.
- **En-tête unique**, identique sur tous les écrans et fixé en haut (il ne défile pas avec la page) : « Bonjour Prénom, bienvenue sur KinPay Cash Admin. », date et heure de Kinshasa, cloche, profil. Sur petit écran, il porte aussi le bouton « Menu » ; la date disparaît sous 1 180 px de large, la salutation sous 900 px.
- **Cloche** : nombre de dossiers KYC en attente (le compteur du menu), lien vers l'écran KYC. Elle n'apparaît qu'avec « Validation KYC : voir ».
- **Profil** : photo, nom et rôle. Le menu propose « Modifier ma photo » (D35) et « Se déconnecter ». Sur téléphone, seule la photo est affichée.
- **Titre de l'écran** (icône, titre, sous-titre et boutons) sous l'en-tête, dans la page : il défile avec elle. Le tableau de bord n'a plus sa propre date ni sa propre cloche (D38) ; son sous-titre devient « Vue d'ensemble de l'activité de KinPay Cash. ».
- Aucune migration ; aucun changement d'API.

## D40 — Photo des agents, logo des marchands, dès la création

- À la demande du porteur du projet (05/12/2026) : les agents ont une photo, comme les clients, et les marchands un **logo**. Choix du porteur : le logo **remplace** la photo du marchand ; photo ou logo **facultatif dès la création**.
- **Logo du marchand** : même emplacement que la photo (colonne `comptes.photo_cle`, routes `PUT|DELETE /admin/accounts/:id/photo`, JPEG, PNG ou WebP, 1 Mo au plus, contenu vérifié, stockage privé). Le selfie du gérant ne le remplace jamais : sans logo, initiales. Affiché en carré arrondi, image entière (non rognée) sur fond blanc ; la console le réduit à 512 px en gardant la transparence (PNG). Journal : « Logo ajouté / remplacé / retiré ».
- **Fenêtres « Créer un client / un agent »** : champ « Photo (facultatif) » ; **« Créer un marchand »** : « Logo (facultatif) », avec aperçu. Le compte est créé, puis l'image est envoyée ; si l'envoi échoue, le compte reste créé et la console le signale (l'image peut être ajoutée depuis la fiche).
- Aucune migration.

## D41 — Portefeuilles et grand livre (sprint 4)

- Plan validé par le porteur du projet (06/12/2026) : la console saisira aussi dépôts et retraits (sprint 5) ; portefeuilles dans **toutes les monnaies actives** (pas les cryptomonnaies) ; ajustements par **un seul administrateur** (droit « Valider », motif obligatoire) ; commissions des agents dans ce module (sprint 5). Propositions validées : retrait = référence du reçu signé chez l'agent obligatoire ; commission = % des frais encaissés ; opération de frais « Dépôt chez un agent » à 0 par défaut (sprint 5) ; plafonds KYC en EUR à définir ou vérifier.
- **Portefeuilles** (`portefeuilles`) : un par compte et par monnaie active, créés pour les comptes existants par la migration, à la création d'un compte, et au besoin lors d'une opération (devise activée plus tard). **Comptes internes** de KinPay, un par devise : Trésorerie (contrepartie de la monnaie électronique émise, solde négatif normal), Frais encaissés, Commissions versées, Ajustements. Contraintes : un portefeuille appartient soit à un compte, soit à KinPay ; le solde d'un compte client, agent ou marchand n'est **jamais négatif** (CHECK). Un portefeuille ne se supprime pas (trigger).
- **Grand livre en partie double** : `transactions` (référence affichée « KP-AAAAMMJJ-numéro », date de Kinshasa) et `ecritures` (montant signé, solde après l'écriture). La somme des écritures d'une transaction vaut zéro. Transactions et écritures ne se modifient ni ne se suppriment (triggers) : une erreur se corrige par une **contre-passation** (écritures inverses, une seule par transaction, jamais d'une contre-passation, refusée si le compte n'a plus le solde).
- **Moteur** : soldes mis à jour dans la même transaction SQL que les écritures, portefeuilles verrouillés (`SELECT … FOR UPDATE`) dans l'ordre des identifiants ; une transaction annulée par MariaDB pour interblocage est rejouée (4 essais). **Idempotence** : chaque fenêtre de la console envoie une clé d'opération (UUID) ; un nouvel envoi avec la même clé renvoie la transaction déjà enregistrée, même en cas d'envois simultanés ; la même clé avec un autre contenu est refusée. Montants en chaînes décimales (jamais en nombres à virgule flottante), décimales limitées à celles de la devise.
- **Opérations du sprint 4** : approvisionnement d'un agent (Trésorerie → agent, référence du versement obligatoire, droit « Modifier ») ; ajustement crédit ou débit (contrepartie « Ajustements », motif obligatoire, droit « Valider ») ; contre-passation (droit « Valider »). Choix de l'équipe technique, à confirmer : seul un agent **actif de niveau KYC 2** peut être approvisionné ; les plafonds KYC ne s'appliquent pas au fonds de roulement des agents. Chaque opération est journalisée sur le compte concerné (« Agent approvisionné », « Portefeuille ajusté », « Transaction contre-passée », type « Transactions »).
- **Écran « Transactions »** (nouvelle ligne de la matrice des permissions) : Super Admin tout ; Finance voir et valider ; Opérations voir et modifier ; Conformité et Support voir. Liste filtrable (type, devise, dates, recherche par référence, nom, téléphone ou référence du versement), détail avec les écritures, **contrôle d'équilibre à la demande** (somme des soldes nulle par devise, soldes égaux à la somme des écritures, transactions équilibrées). Fiche d'un compte : soldes et 10 dernières transactions.
- Pas d'activation par module au sprint 4 : la console n'a pas encore d'écran « Modules » ; les opérations dépendent des seuls droits. Contrôle nocturne : sprint 5.
- Migration `20261206113357_portefeuilles_grand_livre`.

## D42 — Dépôts et retraits

- Demande du porteur du projet (06/12/2026) : « Ajouter de l'argent » et « Faire un retrait » pour **tous les comptes**, depuis l'écran Transactions **et** la fiche du compte, par deux canaux : « via API » et « en main propre à l'agent ». Choix du porteur : « via API » = **mobile money, référence saisie à la main** (connexion automatique aux opérateurs plus tard) ; dépôt chez un agent = **l'agent cède sa monnaie électronique** (refusé s'il n'a pas le solde) ; frais **selon la grille** (grille vide = pas de frais), commission de l'agent au sprint 5 ; pour un agent, « Ajouter de l'argent » = approvisionnement (D41) et « Faire un retrait » = KinPay lui remet du liquide.
- **Client ou marchand, chez un agent** : dépôt = agent − montant, compte + (montant − frais) ; retrait = compte − (montant + frais), agent + montant. L'agent doit être actif et de niveau KYC 2. Référence du reçu signé obligatoire pour un retrait, facultative pour un dépôt.
- **Client ou marchand, mobile money** (M-Pesa, Orange Money, Airtel Money, Afrimoney) : même calcul, contrepartie sur la Trésorerie (argent reçu ou envoyé par l'opérateur) ; opérateur et référence de l'opération obligatoires.
- **Frais** payés par le client, portés au compte interne « Frais encaissés » : lignes « Dépôt chez un agent » (nouvelle, sans plage par défaut), « Retrait chez un agent », « Dépôt / Retrait mobile money ». Plage applicable : la plus grande « à partir de » inférieure ou égale au montant ; pourcentage arrondi aux décimales de la devise. Un dépôt dont les frais atteignent le montant est refusé. La fenêtre affiche les frais avant la confirmation.
- **Retrait d'agent** (agent − montant, Trésorerie + montant), référence du reçu de remise obligatoire ; possible même si l'agent est bloqué, pour solder son compte.
- Refus : compte bloqué ; compte agent pour un dépôt ou un retrait client (utiliser approvisionnement ou retrait d'agent). Validé par le porteur du projet (07/12/2026) : **plafonds du niveau KYC** du compte appliqués quand ils sont renseignés (vides = non appliqués) : par transaction sur le montant, par jour sur le total des dépôts et retraits du jour de Kinshasa (hors transactions contre-passées), solde maximum après un dépôt.
- Une transaction garde son **canal**, son **agent** et son **opérateur** (repris par une contre-passation). L'historique d'un agent montre aussi les dépôts et retraits qu'il a servis, avec le sens vu depuis son solde. Recherche aussi par nom de l'agent. Journal : « Dépôt enregistré », « Retrait enregistré » (sur le compte et sur l'agent), « Retrait d'agent enregistré ».
- Droits : dépôts, retraits et retrait d'agent avec « Transactions : modifier » (comme l'approvisionnement).
- Migration `20261206142256_depots_retraits` (colonnes `canal`, `agent_id`, `operateur` ; types `DEPOSIT`, `WITHDRAWAL`, `AGENT_DEFUNDING` ; ligne de frais « Dépôt chez un agent » créée pour chaque devise).

## D43 — Espaces web des titulaires : fondations (sprint A)

- Demande du porteur du projet (07/12/2026) : des **espaces web pour les clients, les agents et les marchands**, avant les applications mobiles (même API ensuite), dans cet ordre, avant la fin du sprint 5. Choix du porteur : un client **s'inscrit seul en ligne** ; la première connexion se fait avec un **code d'activation remis en main propre** par un agent ou l'administration (pas de SMS) ; adresse **app.kinpay.cd** (recette : **recette-app.kinpay.cd**), la console reste sur admin.kinpay.cd. Tranché : un client inscrit en ligne reste **« à activer »** jusqu'à la remise de son code, après contrôle de sa pièce d'identité.
- **Inscription** (`POST /me/auth/signup`) : client seulement (prénom, nom, téléphone, e-mail facultatif), niveau KYC 0, portefeuilles créés, sans auteur (« inscription par le titulaire »). Numéro déjà utilisé refusé. Journal : « Inscription en ligne ». Pas d'activation par module (pas encore d'écran « Modules », comme en D41).
- **Code d'activation** (fiche du compte, bouton « Code d'activation », droit « Comptes : modifier ») : 8 chiffres, usage unique, valable 7 jours, affiché une seule fois (seule son empreinte argon2 est gardée). Un nouveau code remplace le précédent et lève le blocage après 5 essais incorrects. Il sert aussi pour un **code PIN oublié**. Refusé pour un compte bloqué. Journal : « Code d'activation remis ». L'agent pourra le remettre depuis son espace (sprint B).
- **Activation** : téléphone + code d'activation + choix du **code PIN à 6 chiffres** (ni identiques, ni en suite) ; le titulaire est connecté, les sessions ouvertes avec l'ancien code PIN sont fermées. Journal : « Espace activé ». Un compte est « activé » dès qu'il a un code PIN (comptes existants : date d'activation reprise de la création s'ils avaient déjà un code PIN).
- **Connexion** : téléphone + code PIN. Message identique que le numéro existe ou non ; **5 essais incorrects** (code PIN ou code d'activation) bloquent la connexion **30 minutes** (journal : « Connexion bloquée 30 minutes ») ; un compte bloqué ne l'apprend qu'après un code PIN correct et perd aussitôt l'accès. Les essais ordinaires ne sont pas journalisés (volume), seuls les blocages le sont.
- **Sessions séparées des administrateurs** : jeton d'accès d'audience distincte (`kinpay-account`), jeton de session opaque haché en rotation (table `sessions_comptes`), cookies `kp_space` (chemin /api/me/auth) et `kp_space_csrf`. Un jeton de titulaire n'ouvre pas la console et inversement. Blocage du compte et « Réinitialiser le PIN » ferment l'espace ; changement du code PIN depuis l'espace : code PIN actuel exigé, autres sessions fermées (journal : « Code PIN modifié par le titulaire »).
- **Lecture seule** (`/me`, `/me/wallets`, `/me/transactions`, `/me/transactions/:id`) : soldes, 5 dernières transactions, historique filtrable, détail avec le solde après l'opération. Le titulaire ne voit ni l'auteur, ni le motif interne, ni les écritures de KinPay ; montant net (frais compris) et sens vus depuis son portefeuille ; « autre partie » = l'agent pour un client, le client servi pour un agent. Une transaction qui ne le concerne pas répond « introuvable ».
- **Console** : liste des comptes et fiche indiquent « À activer » ; la fiche montre la date d'activation, le code en cours (expiration) et un éventuel blocage de connexion.
- Migration `20261207124123_espaces_comptes` (colonnes `echecs_pin`, `pin_bloque_jusqua`, `active_le` ; tables `codes_activation` et `sessions_comptes`).

## D44 — Espace client : envoyer et recevoir (lot C1)

- Demande du porteur du projet (07/12/2026) : avancer d'abord l'**espace client** à partir d'une liste de fonctions de référence, découpée en lots (C1 envoyer et recevoir, C2 change, paiement marchand, demande d'argent et notifications, C3 KYC en ligne, coordonnées et parrainage ; mobile money, factures, recharge et cartes attendent un partenaire). Choix validés pour C1 : envoi **dans la même devise** (le change viendra en C2) ; **frais payés par l'expéditeur** (grille « Transfert entre clients ») ; destinataire = **client KinPay actif** seulement ; « Ajouter de l'argent » en ligne **masqué** tant que les opérateurs ne sont pas connectés.
- **Envoi** (`POST /me/transfers/preview`, puis `POST /me/transfers`) : aperçu (nom du destinataire, frais, total débité), puis confirmation par le **code PIN**. Écritures : expéditeur − (montant + frais), destinataire + montant, « Frais encaissés » + frais. Transaction de type `TRANSFER` (« Envoi entre clients ») : compte concerné = expéditeur, nouvelle colonne `destinataire_id`. Note facultative (140 caractères) visible des deux clients. Clé d'opération : un double envoi ne crée qu'une transaction. Journal : « Envoi entre clients » sur l'expéditeur.
- **Code PIN** : un essai incorrect compte comme à la connexion ; au 5e, envois et connexion sont bloqués 30 minutes (journal : « Connexion bloquée 30 minutes »). La session ouverte reste en lecture.
- **Refus** : envoi à soi-même ; numéro inconnu, agent, marchand ou compte bloqué (même message « aucun client KinPay actif ») ; solde insuffisant ; cryptomonnaie. Réservé aux clients (un agent ou un marchand reçoit « réservé à l'espace client »).
- **Plafonds KYC** (quand ils sont renseignés) : par transaction et par jour pour l'expéditeur ; le total du jour compte désormais ses **dépôts, retraits et envois** (hors contre-passations) ; **solde maximum du destinataire** (message propre : « le destinataire ne peut pas recevoir ce montant »). Les envois reçus ne comptent pas dans le plafond journalier du destinataire.
- **Carnet de destinataires** (`/me/recipients`, table `destinataires_enregistres`) : ajout par numéro (mêmes règles que l'envoi), surnom facultatif, enregistrement possible au moment de l'envoi, derniers utilisés en tête. Chaque client ne voit que son carnet.
- **Recevoir** : page avec le numéro du client et un **QR code** (lien vers l'écran d'envoi, numéro prérempli), à copier ou partager.
- **Accueil** : entrées et sorties du **mois en cours** (Kinshasa) par devise, frais compris.
- **Console** : l'envoi apparaît dans Transactions (filtre « Envoi entre clients », recherche aussi par nom du bénéficiaire), le détail montre expéditeur et bénéficiaire ; une contre-passation annule l'envoi des deux côtés (refusée si le destinataire n'a plus le solde). Pas d'activation par module (comme D41, D43).
- Migration `20261207144321_envois_entre_clients`.

## D45 — Mobile money par le partenaire de paiement SasPay

- Demande du porteur du projet (11/12/2026) : brancher **SasPay** (agrégateur mobile money, docs.saspay.me) sur « Ajouter de l'argent » et « Vers mobile money » de l'espace client, et sur les dépôts et retraits mobile money de la console. Choix validés : **frais SasPay à la charge de KinPay** (le client ne voit que la grille KinPay « Dépôt par mobile money » / « Retrait vers mobile money ») ; envoi vers **n'importe quel numéro**, avec code PIN et plafonds KYC ; la console garde **deux modes** (« Via SasPay » et « Saisie manuelle », D42) ; délai de **15 minutes** ; **une seule boutique SasPay** pour la recette et la production (un webhook et un secret par environnement), sur l'API réelle.
- **Périmètre du partenaire** : **CDF** seulement ; M-Pesa (`vodacom_cd`), Orange Money (`orange_cd`), Airtel Money (`airtel_cd`). Africell n'est pas pris en charge. Comptes client et marchand actifs (pas les agents).
- **Ajout d'argent** (`POST /me/mobile-money/deposits`, console `POST /admin/transactions/mobile-money/deposits`) : demande de paiement poussée sur le téléphone (frais SasPay déduits de ce que KinPay reçoit). **Rien au grand livre avant la confirmation** ; à la confirmation : nouveau portefeuille interne « Fonds chez le partenaire » (`PAYMENT_PARTNER`) − montant, compte + (montant − frais), « Frais encaissés » + frais (transaction `DEPOSIT`, canal mobile money). Plafonds KYC contrôlés à la demande (dépôts en attente compris).
- **Vers mobile money** (`POST /me/mobile-money/withdrawals` avec le code PIN, console `…/withdrawals`) : le compte est **débité tout de suite** (montant + frais, partenaire + montant), puis SasPay paie le numéro (ses frais s'ajoutent chez lui). Échec ou annulation → **contre-passation automatique** : le client est remboursé, frais compris.
- **Suivi** : table `operations_mobile_money` (en attente, réussie, échouée ; identifiant, référence et frais SasPay). Clé d'idempotence SasPay = identifiant de l'opération (un nouvel envoi après une coupure ne crée pas de doublon). Statut reçu par **webhook signé** (`POST /api/webhooks/saspay`, HMAC-SHA256, 5 minutes de tolérance), toujours **revérifié auprès de SasPay** avant d'écrire ; une notification non signée ou inconnue (autre environnement) reçoit 200 sans effet. Revérification aussi à l'affichage et **toutes les minutes** (serveur).
- **Délai** : un dépôt sans réponse après 15 minutes est déclaré échoué (crédité quand même si SasPay confirme plus tard : l'argent a été reçu). Un **retrait** sans réponse **n'est jamais remboursé d'office** (risque de payer deux fois) : il reste en attente et suivi jusqu'à l'issue donnée par SasPay.
- **Garde-fous hors production** sur l'API réelle : sans montant maximum (`SASPAY_TEST_MAX_AMOUNT`) **et** liste de numéros autorisés (`SASPAY_TEST_ALLOWED_PHONES`), le mobile money reste désactivé. Clé et secrets uniquement dans le `.env` du serveur.
- **Pas encore** : comptabilisation des frais SasPay au grand livre (relevés seulement sur l'opération, `partenaire_frais`) et rapprochement avec le solde SasPay (sprint 5) ; carte bancaire (USD) ; Africell.
- Journal : « Dépôt mobile money demandé », « Retrait mobile money demandé », « Opération mobile money réussie / échouée ».
- Migration `20261211111727_operations_mobile_money`.

## D46 — Ajout d'argent par carte bancaire et en crypto (SasPay)

- Demande du porteur du projet (11/12/2026) : ajouter les deux moyens « globaux » de SasPay, **carte bancaire** (Visa/Mastercard) et **crypto** (stablecoins), d'abord ; l'ouverture des autres pays viendra ensuite. Choix validés : frais SasPay **absorbés par KinPay**, **espace client seulement** (pas dans la console).
- SasPay ne les accepte qu'en **encaissement** et en **USD**, uniquement sur sa **page de paiement** (pas d'envoi vers une carte). « Ajouter de l'argent » propose donc Mobile money (CDF), Carte bancaire et Crypto (USD) : le client est envoyé sur la page SasPay, qui le **ramène sur l'espace** (`/client/ajouter?operation=<id>`, adresse vue par le navigateur, sinon WEB_ORIGIN) ; le portefeuille **USD** est crédité à la confirmation, comme pour le mobile money (webhook signé, revérification, vérification périodique, délai). `POST /me/mobile-money/hosted-deposits`.
- Grand livre : nouveaux canaux **Carte bancaire** et **Crypto** (« Fonds chez le partenaire » − montant, compte + (montant − frais), frais + frais). Grille de frais : nouvelles lignes « Dépôt par carte bancaire » et « Dépôt en crypto », vides par défaut (aucun frais tant qu'elles ne sont pas renseignées). Les canaux d'un dépôt saisi à la console restent agent et mobile money.
- Recette (API réelle) : carte et crypto ouvertes seulement avec un plafond en dollars (`SASPAY_TEST_MAX_AMOUNT_USD`), et seulement pour les comptes dont le numéro est dans `SASPAY_TEST_ALLOWED_PHONES`.
- Table `operations_mobile_money` : colonne `moyen`, opérateur et numéro facultatifs, `lien_retour`. Migration `20261211170820_paiement_carte_crypto`.
- Pas encore : remboursement ou contestation d'un paiement par carte (à suivre chez SasPay) ; autres pays.

## D47 — Mobile money dans les autres pays SasPay

- Demande du porteur du projet (12/12/2026) : choisir le **pays** dès la première étape d'« Ajouter de l'argent » et de « Vers mobile money ». Choix validés : les **18 pays** du catalogue SasPay ; dépôt **et** retrait ; le client choisit le portefeuille crédité ou débité (CDF ou USD) ; une grille de frais **par pays** ; les soldes SasPay restent séparés par pays.
- Les montants du partenaire sont dans la **devise du pays** (XOF, XAF, GHS, KES…), le grand livre reste dans la devise du portefeuille : l'opération garde `montant`/`frais` côté portefeuille (limites KYC, écritures) et `montant_local`, `frais_local`, `devise_locale`, `taux` côté partenaire, avec `pays` (CD par défaut) et `reseau` (code SasPay, ex. `orange_ci`).
- Taux : le **cours KinPay** saisi à la console (`taux_change` base = devise locale, cotation CDF, achat/vente). Dépôt : taux = achat(locale) / vente(portefeuille), crédit arrondi vers le bas ; retrait : taux = vente(locale) / achat(portefeuille), débit arrondi vers le haut. Montants étrangers entiers.
- Un pays est proposé s'il est **actif** et que le **cours** de sa devise est saisi ; la RD Congo l'est toujours (grille de frais mobile money actuelle, en CDF). Les autres pays ont leur grille en devise locale (`frais_pays`, `plages_frais_pays`), vide = sans frais. Réseaux inactifs chez SasPay et virement bancaire nigérian exclus.
- Console : `GET /settings/partner-countries`, `PATCH /settings/partner-countries/:code` (activer), `PUT /settings/partner-countries/:code/fees`, `POST /settings/partner-currencies/:code/rate`.
- Recette : la liste de numéros `SASPAY_TEST_ALLOWED_PHONES` devient **facultative** (vide = tous les numéros) ; les plafonds restent (`SASPAY_TEST_MAX_AMOUNT` en CDF, `SASPAY_TEST_MAX_AMOUNT_USD` en USD, appliqués au montant côté portefeuille).
- Migration `20261211200000_paiement_pays`.
- Portefeuille (12/12/2026, demande du porteur) : **tous les portefeuilles** dont la monnaie est active et a un cours vers le CDF sont proposés (plus seulement CDF et USD) ; le client choisit celui qui est crédité ou débité (affichage en cadres avec logo et solde). Ajout : toutes ces monnaies, portefeuille ouvert au besoin ; envoi : ceux qu'il possède. En recette, une autre monnaie que CDF/USD est plafonnée par sa contre-valeur en CDF (`SASPAY_TEST_MAX_AMOUNT`).
- Correctif (12/12/2026) : le **pays de l'opération** est transmis à SasPay (encaissement et envoi) ; il était figé à `CD`, d'où le refus `invalid_method` (« Opérateur indisponible ») pour Orange Côte d'Ivoire. Réseaux proposés = ceux **ouverts sur le compte** SasPay dans le sens de l'opération (`GET /pricing/my-rates/`, cache 15 min, catalogue si l'appel échoue) ; un pays hors RD Congo sans réseau ouvert est masqué. Orange Côte d'Ivoire et Orange Burkina exigent un **code de paiement** généré par le client (CI : `#144*82#`, option 2) : saisi à l'étape « Vérification », transmis à SasPay, jamais enregistré.
- Africell et dollars en RD Congo (15/12/2026, demande du porteur, après l'ouverture des retraits SasPay) : **Afrimoney (Africell)** rejoint les opérateurs RDC (`afrimoney_cd`, opérateur `AFRICELL_MONEY`, même grille de frais en CDF). Le **mobile money en dollars** passe par le « pays » **XC** de SasPay (« RDC (USD) », réseaux `vodacom_cd_usd`, `orange_cd_usd`, `airtel_cd_usd`) : affiché « RD Congo (dollars) » juste après la RD Congo, traité comme un pays du catalogue (activation, grille de frais en USD, montants entiers), portefeuille en dollars par défaut et sans conversion. À activer dans la console (Pays du mobile money) : ligne absente = désactivé. Pas de migration.
- Solde SasPay insuffisant (17/12/2026, demande du porteur) : SasPay tient **un solde par pays** et paie un envoi depuis le solde du pays de destination ; s'il ne suffit pas (`insufficient_balance`, ou `no_route_available` constaté en recette le 17/12/2026 avec un solde Côte d'Ivoire vide ; envois seulement), le client lit « Envoi momentanément indisponible vers ce pays. Réessayez plus tard. » et son compte est remboursé (contre-passation). Le code SasPay reste dans le journal du serveur.

## D48 — Cours automatiques (marché ± marge)

- Demande du porteur du projet (12/12/2026) : ne plus saisir les cours à la main. Choix validés : mise à jour **automatique chaque jour**, **une seule marge** pour toutes les devises, **2 %** par défaut, le **dollar** compris.
- Source : ExchangeRate-API (le fournisseur déjà utilisé pour « Utiliser ce taux », D28), **un seul appel** (base CDF) pour toutes les devises. Achat = marché × (1 − marge), vente = marché × (1 + marge), 6 décimales. Devises : monnaies actives (USD) et devises des pays du mobile money (D47).
- Vérification toutes les 6 h (première une minute après le démarrage) ; une ligne d'historique (source API) n'est ajoutée que si le cours change, avec une entrée au journal d'audit par mise à jour. Fournisseur injoignable : les derniers cours restent en vigueur, l'échec est affiché dans la console, avec une alerte après 3 jours sans mise à jour.
- Console : activer / désactiver, marge (0 à 20 %), « Mettre à jour maintenant » (`GET`/`PUT /settings/rate-automation`, `POST /settings/rate-automation/run`). Activés, un cours saisi à la main est remplacé à la mise à jour suivante : pour garder un cours manuel, désactiver les cours automatiques.
- Réglages dans la table clé / valeur `parametres_site` (clés `rates.auto.*`, jamais exposées au site public) : pas de migration.

## D49 — Rubriques « Mobile money » et « Crypto money »

- Demande du porteur du projet (12/12/2026) : dans l'espace client, « Mobile money » et « Crypto money » ouvrent chacune une page à deux choix, « Ajouter de l'argent » et « Envoyer de l'argent » (menu et actions rapides de l'accueil). « Vers mobile money » rejoint la rubrique Mobile money.
- Routes : `/mobile-money` (choix), `/mobile-money/ajouter` (mobile money seul : pays, réseau, portefeuille), `/mobile-money/envoyer` ; `/crypto` (choix), `/crypto/ajouter` (crypto seule, en dollars). « Ajouter de l'argent » reste dans le menu avec tous les moyens (mobile money, carte bancaire, crypto) ; la carte bancaire n'est que là.
- Crypto : le dépôt crédite le **portefeuille en dollars** (pas de portefeuille crypto). L'envoi vers une adresse externe est affiché « Bientôt » : SasPay ne fait que des envois mobile money ; il faudra un partenaire crypto (choix du porteur), avec la sélection de la cryptomonnaie, du réseau et la vérification de l'adresse.

## D50 — Crypto money par Fondeka

- Choix du porteur du projet (13/12/2026) : la crypto money passe par l'API Business de **Fondeka** (compte Business 46491), pour l'ajout comme pour l'envoi. La crypto par la page SasPay est arrêtée (D46 ne garde que la carte bancaire).
- Paires proposées : **USDT sur TRC20 et BEP20** au départ, modifiables dans la console (Paramètres → Crypto money, permission Devises) parmi un catalogue fixe ; chaque paire doit aussi être ouverte chez Fondeka (pas d'API qui liste les moyens ouverts).
- Tout est en **dollars**, portefeuille USD (pas de portefeuille crypto) :
  - **Ajouter** : facture Fondeka (adresse, quantité de jetons, expiration, page de la facture). Frais Fondeka payés par le client **en plus** (mode EXCLUSIVE). À la confirmation, le compte est crédité du montant **réellement reçu** (sous- ou sur-paiement), moins les frais KinPay (grille « Dépôt en crypto ») recalculés sur ce montant. Facture expirée → échec, aucune écriture.
  - **Envoyer** : adresse vérifiée selon le réseau, PIN exigé. Le compte est débité tout de suite du montant + frais Fondeka (devis du moment, plafonné à l'envoi par `maxGrossAmount`) + frais KinPay (grille « Envoi de crypto », **0 par défaut**). Échec → contre-passation, client remboursé.
- Écritures : partenaire de paiement (wallet interne PAYMENT_PARTNER) comme pour SasPay ; les opérations sont rangées avec le mobile money (`partenaire` = FONDEKA, moyen CRYPTO), suivies par la même page d'opération.
- Statut : notification signée (`POST /api/webhooks/fondeka`, HMAC `v1=` sur « horodatage.corps », ±5 min), toujours revérifiée par `GET /transactions/{référence}` ; vérification périodique chaque minute ; demande non transmise (Fondeka injoignable) renvoyée avec la même clé d'idempotence (pas de doublon).
- Configuration dans le `.env` du serveur seulement : `FONDEKA_BUSINESS_ID`, `FONDEKA_API_KEY`, `FONDEKA_WEBHOOK_SECRET` (et `FONDEKA_API_URL`). Clé SANDBOX en recette ; clé LIVE hors production refusée sans plafond `FONDEKA_TEST_MAX_AMOUNT_USD`. Recette (13/12/2026, choix du porteur) : clé LIVE du compte, reprise aussi par Kin Facture (un seul jeu de clés LIVE par compte Fondeka, notifications vers Kin Facture), **sans plafond** par `FONDEKA_ALLOW_LIVE_UNCAPPED=true`. Dépôt en crypto : **10 $ minimum** (règle Fondeka).
- Espace client (14/12/2026, choix du porteur) : la rubrique liste une carte par paire proposée, avec son **prix indicatif** en dollars et sa variation sur 24 h ; un clic ouvre un panneau à droite avec la **courbe de prix** (1J, 1S, 1M, 1A) et les actions de l'application Fondeka : **Recevoir** (= ajouter de l'argent) et **Envoyer** ; **Acheter, Vendre et Swapper** sont affichés « Bientôt ». Prix et courbes : CoinGecko (`GET /api/me/crypto/prices`, `/api/me/crypto/chart`), cache commun de 2 et 10 minutes, indicatifs seulement.
- Acheter, vendre, swapper (étude du 14/12/2026, doc publique de la Business API v1.8.0) : **non proposés par l'API** — pas de solde crypto par client ni de garde, pas d'achat, de vente, de swap ni de prix ; seulement des factures ponctuelles (collections) et des envois (payouts), webhooks de fin de paiement uniquement. Il faudrait une API partenaire à demander à Fondeka, et des portefeuilles crypto par client côté KinPay (décision à part).
- Logos (14/12/2026, demande du porteur) : un logo par crypto (USDT, USDC, BTC, ETH, BNB), commun à ses réseaux, choisi dans la console (Paramètres → Devises → Crypto money, permission Devises en modification) ; mêmes règles que les logos des devises (PNG, JPEG, WebP ou SVG, 200 Ko au plus), clé gardée dans les paramètres (`crypto.logo.USDT`, pas de migration), servi par `GET /api/public/crypto/:asset/logo`. Sans logo : pastille colorée avec le code. Journal : « Logo de crypto modifié ».
- Recevoir et Envoyer séparés (14/12/2026, choix du porteur, après les devis de test Fondeka du 14/12) : chaque paire s'ouvre **à la réception** (`crypto.offers`) et **à l'envoi** (`crypto.offers.withdrawal`, **aucune par défaut**) par deux interrupteurs dans la console ; pas de migration. Paires par défaut : USDT TRC20 et ERC20 (BEP20 : factures désactivées chez Fondeka ; BTC, ETH, BNB : moyen indisponible ; envoi refusé pour toutes les paires tant que Fondeka n'ouvre pas les payouts). Dans l'espace client, une action fermée est grisée.
- Montant de « Recevoir » au choix (14/12/2026, choix du porteur, « lecture 1 ») : en **dollars** (portefeuille USD crédité), en **francs** (facture Fondeka en CDF, portefeuille CDF crédité, frais KinPay de la grille « Dépôt en crypto » en CDF) ou en **crypto** (quantité convertie au prix indicatif en dollars, la facture donne la quantité exacte). Minimum : 10 $ ou l'équivalent en francs au cours de vente du dollar, arrondi au supérieur. L'envoi reste en dollars ; les mêmes unités viendront quand Fondeka ouvrira les payouts.
- Réponse de Fondeka (15/12/2026) : **les envois crypto ne sont pas possibles par l'API** (« Envoi désactivé en LIVE ») ; le compte n'encaisse que USDT et USDC sur ERC-20 et TRC-20. Choix du porteur : « Envoyer » reste **grisé** (« Bientôt ») dans l'espace client, et le **catalogue est réduit à 4 paires** : USDT TRC20, USDT ERC20, USDC TRC20, USDC ERC20 (BTC, ETH, BNB et BEP20 retirés ; une paire retirée encore enregistrée dans les paramètres est ignorée). Les noms des réseaux et cryptos retirés restent connus pour l'historique des opérations.

## D51 — Cartes virtuelles par ZiiroPay

- Choix du porteur du projet (17/12/2026) : le client active lui-même une **carte virtuelle Visa en dollars** depuis son espace (« Mes cartes »), émise par **ZiiroPay** (compte business du porteur, doc https://ziiropay.readme.io). L'eSIM reste en attente.
- Conditions : **KYC KinPay niveau 2** (pièce validée reprise pour l'émetteur) ; **une carte à la fois**, plusieurs si la console l'autorise (Paramètres → Cartes virtuelles, permission Modules) ; service **fermé par défaut**, ouvert dans la console ; recharge minimum en dollars réglable, 5 $ par défaut.
- Vérification d'identité de l'émetteur : en plus du KYC KinPay, le client donne l'e-mail, le lieu de naissance, l'adresse (province, code postal facultatif), la profession, la situation professionnelle et l'usage prévu. Revenu annuel et volume mensuel : plus demandés (choix du porteur, 22/12/2026), tranche la plus basse envoyée sous forme de **nombre** comme l'exige l'émetteur (borne haute : 5000 $ par an, 500 $ par mois). Nom (date de naissance demandée si le compte n'en a pas), téléphone, type et numéro de pièce et photo du recto viennent du compte. Un refus de l'émetteur rembourse le client ; une nouvelle demande renvoie un dossier corrigé.
- **Activation séparée du chargement** (choix du porteur, 22/12/2026) : l'activation ne prélève que les frais « Activation de carte virtuelle » (portefeuille en dollars ou en francs ; écriture « Activation de la carte virtuelle » : compte − frais, frais + frais, enregistrée comme un retrait du montant des frais ; aucune écriture si la grille est vide) ; la carte est créée **vide** chez l'émetteur, puis le client la charge avec « Recharger ». Le réglage « premier chargement minimum » disparaît.
- Argent : chaque recharge est payée depuis le portefeuille **en dollars ou en francs, au cours de vente KinPay du dollar** ; le retrait de la carte va vers le portefeuille choisi (francs : cours d'achat). Frais KinPay : grilles « Activation de carte virtuelle » et « Recharge de carte virtuelle » (par devise, 0 tant qu'elles sont vides) ; pas de frais au retrait. La console affiche les coûts de l'émetteur du forfait actuel (création 2,50 $ + 2 %, chargement 1,50 $ + 2 %) pour que les frais les couvrent.
- Écritures (canal « Carte virtuelle ») : chargement = retrait du portefeuille réservé dès la demande (compte − (contre-valeur + frais), compte interne **« Fonds cartes (ZiiroPay) »** + contre-valeur, frais + frais), contre-passé si l'émetteur refuse ; retrait de la carte = dépôt au portefeuille à la confirmation (« Fonds cartes » − contre-valeur). Les achats faits avec la carte ne passent pas par le grand livre : ils se lisent chez l'émetteur (solde relu au plus toutes les 30 s, mouvements à la demande).
- Sécurité : **jamais de numéro complet ni de CVV** en base ou dans les journaux ; affichés à la demande du titulaire après son **PIN** (lus chez l'émetteur, `Cache-Control: no-store`), journal « Numéro de carte affiché ». PIN exigé aussi pour activer, recharger, retirer et dégeler.
- Émetteur sans clé d'idempotence : une demande transmise n'est **jamais renvoyée automatiquement** (pas de carte ni de chargement en double). Sans réponse, l'opération reste en attente ; la console la **régularise** (réussie ou échouée, motif obligatoire, permission Transactions : valider) après contrôle chez ZiiroPay ; une création réussie exige l'identifiant de la carte, vérifié (même titulaire chez l'émetteur).
- Notifications `POST /api/webhooks/ziiropay` **non signées** : elles ne servent qu'à relire la carte chez l'émetteur ; « carte créée » rattache une création restée sans réponse seulement si l'identifiant client de la carte est celui du titulaire. Vérification périodique chaque minute des dossiers d'identité en cours.
- Espace client « Mes cartes » (`/client/cartes`, menu à gauche) : présentation puis activation dans un panneau à droite (informations du titulaire préremplies, puis portefeuille qui paie les frais d'activation, frais affichés et PIN ; la recharge est proposée une fois la carte active) ; carte affichée sans numéro (4 derniers chiffres), actions Recharger, Retirer, Voir le numéro (masqué après 60 s), Geler ou Dégeler, derniers mouvements de la carte ; suivi automatique toutes les 5 s tant qu'une création ou une opération est en cours.
- Console : écran « Cartes virtuelles » du menu (`/admin/cartes`, permission Transactions) avec les réglages du service en tête (permission Modules) ; liste des cartes (Transactions), gel et dégel avec motif (modifier), **résiliation** avec motif (valider) : le solde restant est d'abord reversé au portefeuille en dollars, puis la carte est résiliée. Carte résiliée par l'émetteur : opération de retrait du dernier solde connu ouverte, à régulariser depuis la console.
- Configuration dans le `.env` du serveur seulement : `ZIIROPAY_SECRET_KEY` (clé « Secret API Key », envoyée comme `public_key`), `ZIIROPAY_MODE` (`sandbox` en recette d'abord), `ZIIROPAY_API_URL` ; en mode `live` hors production, plafond `ZIIROPAY_TEST_MAX_AMOUNT_USD` obligatoire.
- **Lien de fin de vérification** (constaté au premier essai, 22/12/2026) : au dépôt du dossier, l'émetteur renvoie un `completion_link` ; tant que le titulaire ne l'a pas ouvert, le dossier reste introuvable chez lui (« Card KYC record not found ») et la carte en attente. Le lien (http ou https ; chemin relatif complété avec l'adresse de l'émetteur) est gardé sur le titulaire (migration `lien_verification`) et « Mes cartes » affiche « Dernière étape : terminez la vérification de votre identité » avec le bouton « Terminer ma vérification » (nouvel onglet). Choix du porteur : migration et bouton. En sandbox, le lien arrive vide (23/12/2026).
- **Mode réel et pays** (23/12/2026, choix du porteur : recette en `live`, plafond 10 $) : en réel, l'émetteur refuse le dossier par un 403 « Compliance check failed: country "COD" is not supported » : **la RD Congo n'est pas prise en charge**. Un 403 de conformité est un refus définitif (carte non créée, sommes rendues, motif « pays de résidence non pris en charge par l'émetteur »), jamais réessayé. Émetteur injoignable ou état illisible pendant la vérification : nouvel essai espacé de 5 minutes (avant, chaque affichage de « Mes cartes » relançait le dépôt et l'émetteur a bloqué les appels : « Too many failed credential checks »). Suite à décider par le porteur : ouverture de la RD Congo par l'émetteur, ou autre émetteur.
- **Retirer de la liste** (23/12/2026, choix du porteur) : sur une carte non créée, le client peut la retirer de « Mes cartes » (`POST /me/cards/{id}/hide`, sans PIN, audit « Carte non créée retirée de la liste »). Rien n'est effacé : colonne `masquee_le` (migration `carte_masquee`), la carte reste dans la console. Sinon, une carte non créée disparaît d'elle-même 7 jours après la demande.
- À confirmer au premier essai en sandbox (formes de réponse peu documentées, lecture défensive) : format de la photo (base64 sans en-tête), téléphone (international sans « + »), identifiant client renvoyé, solde de la carte après les frais de l'émetteur.

## D52 — Vérification d'identité depuis l'espace web

- Choix du porteur (22/12/2026) : le titulaire **dépose lui-même son dossier KYC** depuis son espace (« Vérifier mon identité »), en plus du dépôt par l'équipe dans la console (D36), qui reste possible.
- `GET /me/kyc` : niveau actuel, niveaux qui peuvent être demandés, photos demandées (recto, verso, selfie ; RCCM pour un marchand), dernier dossier **sans photos ni numéro complet** (statut, niveau demandé, type de pièce, 4 derniers caractères, motif d'un refus ou d'un complément). `POST /me/kyc` : mêmes règles que D36 (niveau au-dessus du sien pour un client, 2 pour un agent ou un marchand ; un seul dossier en attente ; un complément ne fournit que les photos à remplacer ; photos JPEG, PNG ou WebP de 3 Mo au plus, réduites à 2000 px par le navigateur ; corps JSON de 16 Mo pour cette seule route).
- **Date de naissance** : un client inscrit en ligne n'en a pas, alors qu'elle sert à l'examen et à la carte virtuelle (D51). Elle est demandée avec le dossier si le compte n'en a pas, et modifiable tant que le compte est au niveau 0 ; elle figure au journal.
- Journal : « Dossier déposé par le titulaire » et « Complément déposé par le titulaire » (sans auteur, affichés « Le titulaire » dans la console). Le dossier arrive dans la file « Validation KYC » comme les autres ; la décision reste celle de l'équipe.
- Espace : écran « Vérifier mon identité » (`…/identite`), ouvert depuis le profil et depuis « Mes cartes ».
