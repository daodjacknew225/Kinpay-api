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
