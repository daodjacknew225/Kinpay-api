# Déploiement de KinPay sur le VPS

Le VPS (Debian 13) est géré par **ISPConfig** et héberge déjà d'autres sites, un serveur mail et le DNS de `kinpay.cd`.
KinPay s'y intègre comme les autres projets : un **site ISPConfig par environnement**, sans Docker
(voir [DECISIONS.md](DECISIONS.md), D13 à D17).

|                | Recette                                 | Production                   |
| -------------- | --------------------------------------- | ---------------------------- |
| Adresse        | https://recette.kinpay.cd               | https://admin.kinpay.cd      |
| Branche        | `develop`                               | `main` (après approbation)   |
| Site ISPConfig | `web9`                                  | `web10`                      |
| Dossier        | `/var/www/recette.kinpay.cd`            | `/var/www/admin.kinpay.cd`   |
| API (PM2)      | `kinpay-api-recette`, port 3101         | `kinpay-api-prod`, port 3100 |
| Base MariaDB   | créée dans ISPConfig, rattachée au site | idem                         |

```
Navigateur ──HTTPS──▶ Apache (ISPConfig) ──▶ <site>/web              (front Angular)
                              └── /api ──▶ 127.0.0.1:<port> (PM2, Node) ──▶ MariaDB + <site>/private/storage
```

Contenu du dossier d'un site :

```
web/                    front Angular (publié par GitHub Actions)
private/api/releases/   versions de l'API (les 5 dernières)
private/api/current     → version en service
private/api/shared/.env secrets de l'environnement (jamais dans les dépôts)
private/front/releases/ versions du front (pour revenir en arrière)
private/storage/        documents KYC (jamais servis par Apache)
```

## 1. DNS — fait

Enregistrements `A` `recette` et `admin` dans la zone `kinpay.cd` (ISPConfig → DNS → Zones → kinpay.cd → Records),
vers l'adresse du VPS.

## 2. Sites ISPConfig — fait

ISPConfig → Sites → Add new website, client « KIN PAY :: Admin » : `recette.kinpay.cd` puis `admin.kinpay.cd`,
avec SSL + Let's Encrypt cochés, PHP désactivé, Auto-Subdomain `None`.

## 3. Bases de données (pour chaque site)

ISPConfig → Sites → **Databases** → Add new Database :

| Champ         | Valeur                                                                        |
| ------------- | ----------------------------------------------------------------------------- |
| Site          | `recette.kinpay.cd` (puis `admin.kinpay.cd`)                                  |
| Database name | `kinpay_recette` (puis `kinpay_prod`) — ISPConfig peut ajouter un préfixe     |
| Database user | nouvel utilisateur `kinpay_recette` (puis `kinpay_prod`), mot de passe généré |
| Remote Access | non coché                                                                     |
| Charset       | `utf8mb4`                                                                     |

Noter le nom exact de la base, de l'utilisateur (avec préfixe éventuel) et le mot de passe : ils servent à l'étape 4.

## 4. Préparation du site (en root, une fois par site)

Dans la console du VPS :

```bash
apt-get install -y rsync
curl -fsSL https://raw.githubusercontent.com/daodjacknew225/Kinpay-api/develop/deploy/setup-site.sh -o /root/kinpay-setup-site.sh
bash /root/kinpay-setup-site.sh recette      # puis : bash /root/kinpay-setup-site.sh prod
```

Le script demande la base, l'utilisateur et le mot de passe de l'étape 3, vérifie la connexion, crée les dossiers
privés, génère `private/api/shared/.env` (secrets aléatoires), active le redémarrage automatique de PM2
(service `pm2-web9` / `pm2-web10`) et **affiche les directives Apache** de l'étape 5.

Compléter ensuite dans le `.env` : `SMTP_PASSWORD` (clé API Resend) et `SEED_ADMIN_*` (Super Admin initial).

```bash
nano /var/www/recette.kinpay.cd/private/api/shared/.env
```

## 5. Directives Apache (pour chaque site)

ISPConfig → Sites → le site → onglet **Options** → champ **Apache Directives** : coller le bloc affiché par le script
(relais `/api` vers le bon port, routage Angular, en-têtes de sécurité). Dans l'onglet **Redirect**, cocher
**Rewrite HTTP to HTTPS**. Enregistrer : ISPConfig régénère la configuration d'Apache.

## 6. Utilisateur SSH de déploiement (pour chaque site)

ISPConfig → Sites → **Command Line → SSH/SFTP-User** → Add :

| Champ              | Valeur                                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Site               | `recette.kinpay.cd` (puis `admin.kinpay.cd`)                                                                                        |
| Username           | `deploy_recette` (puis `deploy_admin`) — nom réel sur le système : `client_kinpaydeploy_recette` (puis `client_kinpaydeploy_admin`) |
| Password           | mot de passe long et aléatoire (la clé SSH est utilisée à la place)                                                                 |
| Chroot Shell       | **None** (le déploiement a besoin de Node, npm et PM2)                                                                              |
| SSH-RSA Public Key | clé publique de l'environnement (`~/.ssh/kinpay_recette_deploy.pub`, puis `kinpay_admin_deploy.pub`)                                |

## 7. GitHub (dans chacun des deux dépôts)

**Settings → Environments** : créer `recette` et `production`.

- `production` : **Required reviewers** (vous-même), branches de déploiement limitées à `main`.
- `recette` : branches limitées à `develop`.

Secrets de chaque environnement :

| Secret            | Recette                                   | Production                              |
| ----------------- | ----------------------------------------- | --------------------------------------- |
| `SSH_HOST`        | `213.156.134.135`                         | `213.156.134.135`                       |
| `SSH_USER`        | `client_kinpaydeploy_recette`             | `client_kinpaydeploy_admin`             |
| `SSH_PRIVATE_KEY` | contenu de `~/.ssh/kinpay_recette_deploy` | contenu de `~/.ssh/kinpay_admin_deploy` |
| `SSH_KNOWN_HOSTS` | sortie de `ssh-keyscan 213.156.134.135`   | idem                                    |

Variable facultative `SSH_PORT` si SSH n'écoute pas sur le port 22.
**Settings → Branches** : protéger `main` et `develop` (pull request obligatoire, statut « Lint et tests » requis).

## 8. Premier déploiement

1. Relancer le workflow sur `develop` (onglet **Actions** → « Re-run ») dans les deux dépôts.
2. Données de départ de la recette (une seule fois), dans la console du VPS :

   ```bash
   su -s /bin/bash web9 -c 'cd /var/www/recette.kinpay.cd/private/api/current && set -a && . /var/www/recette.kinpay.cd/private/api/shared/.env && set +a && ./node_modules/.bin/tsx prisma/seed.ts'
   ```

3. Ouvrir https://recette.kinpay.cd/admin/connexion.
4. Plus tard : fusionner `develop` dans `main`, approuver le déploiement dans **Actions**, puis lancer le seed
   de la production de la même façon (`web10`, `/var/www/admin.kinpay.cd`).

`seed:demo` (données fictives) ne doit jamais être lancé en production.

## Ce que fait un déploiement

**API** ([deploy/deploy-api.sh](../deploy/deploy-api.sh)) : copie de la version dans `private/api/releases/<date>-<commit>`,
`npm ci --omit=dev`, `prisma migrate deploy`, bascule du lien `current`, redémarrage PM2, contrôle de santé
(`/api/health`). En cas d'échec du contrôle, retour automatique à la version précédente.

**Front** : copie dans `private/front/releases/<date>-<commit>`, puis publication dans `web/`
(sans toucher aux dossiers `error/` et `stats/` d'ISPConfig).

> Les migrations doivent rester compatibles avec la version précédente du code : le retour automatique
> revient au code précédent, pas au schéma de base précédent.

## Exploitation

```bash
su -s /bin/bash web10                                     # devenir l'utilisateur du site de production
export PM2_HOME=/var/www/admin.kinpay.cd/private/.pm2
pm2 status                                                # état de l'API
pm2 logs kinpay-api-prod --lines 100                      # journaux
ls -1t /var/www/admin.kinpay.cd/private/api/releases      # versions disponibles

# Revenir manuellement à une version précédente de l'API
ln -sfn /var/www/admin.kinpay.cd/private/api/releases/<version> /var/www/admin.kinpay.cd/private/api/current
pm2 reload kinpay-api-prod
```

## Sauvegardes

Activer les sauvegardes ISPConfig des deux sites (onglet **Backup** du site : fichiers + bases de données).
Elles couvrent la base, les documents KYC (`private/storage`) et le `.env`. Conserver une copie hors du VPS.
