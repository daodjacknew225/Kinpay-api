# Déploiement de KinPay sur le VPS

Deux environnements sur le même VPS Ubuntu, sans Docker (voir [DECISIONS.md](DECISIONS.md), D14 à D17) :

|               | Recette                                     | Production                            |
| ------------- | ------------------------------------------- | ------------------------------------- |
| Adresse       | https://recette-kinpay.cd                   | https://prod-kinpay.cd                |
| Branche       | `develop`                                   | `main`                                |
| API (PM2)     | `kinpay-api-recette`, port 3001             | `kinpay-api-prod`, port 3000          |
| Base MySQL    | `kinpay_recette` (utilisateur `kp_recette`) | `kinpay_prod` (utilisateur `kp_prod`) |
| Secrets       | `/srv/kinpay/api/recette/shared/.env`       | `/srv/kinpay/api/prod/shared/.env`    |
| Documents KYC | `/var/lib/kinpay/recette/storage`           | `/var/lib/kinpay/prod/storage`        |
| Front         | `/srv/kinpay/web/recette/current`           | `/srv/kinpay/web/prod/current`        |

```
Navigateur ──HTTPS──▶ nginx ──▶ /srv/kinpay/web/<env>/current   (fichiers Angular)
                         └──/api──▶ 127.0.0.1:<port> (PM2, Node 20) ──▶ MySQL + dossier privé
```

## 1. DNS

Créer deux enregistrements `A` (et `AAAA` si IPv6) vers l'adresse du VPS :
`recette-kinpay.cd` et `prod-kinpay.cd`. Attendre leur propagation avant l'étape 2 (certbot en a besoin).

## 2. Installation du VPS (une seule fois)

Depuis votre poste, copier le dossier `deploy/` sur le VPS puis lancer le script en root :

```bash
scp -r deploy/ root@<ip-du-vps>:/root/kinpay-deploy
ssh root@<ip-du-vps>
LETSENCRYPT_EMAIL=vous@exemple.com bash /root/kinpay-deploy/provision-vps.sh
```

Le script installe nginx, MySQL, Node.js 20, PM2 et certbot ; crée l'utilisateur `kinpay`, les dossiers,
les bases et utilisateurs MySQL, les fichiers `.env` (secrets générés aléatoirement), les sites nginx,
le pare-feu et les certificats HTTPS. Il peut être relancé sans écraser les bases ni les `.env`.

Compléter ensuite, dans chacun des deux fichiers `.env` :

- `SMTP_PASSWORD` : clé API Resend ;
- `SEED_ADMIN_FIRSTNAME`, `SEED_ADMIN_LASTNAME`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` : Super Admin initial.

```bash
sudo -u kinpay nano /srv/kinpay/api/recette/shared/.env
sudo -u kinpay nano /srv/kinpay/api/prod/shared/.env
```

## 3. Resend

Dans le tableau de bord Resend, ajouter et vérifier les domaines `recette-kinpay.cd` et `prod-kinpay.cd`
(enregistrements DNS SPF, DKIM fournis par Resend), puis créer une clé API par environnement.
L'adresse d'envoi est `SMTP_FROM` (par défaut `no-reply@<domaine>`).

## 4. Clé SSH de déploiement

Sur votre poste :

```bash
ssh-keygen -t ed25519 -C "github-actions-kinpay" -f kinpay_deploy -N ""
```

- Contenu de `kinpay_deploy.pub` → à ajouter dans `/srv/kinpay/.ssh/authorized_keys` sur le VPS.
- Contenu de `kinpay_deploy` (clé privée) → secret GitHub `SSH_PRIVATE_KEY` (étape 5), puis supprimer le fichier local.
- Empreinte du serveur pour `SSH_KNOWN_HOSTS` : `ssh-keyscan -p 22 <ip-du-vps>`.

## 5. GitHub (pour chacun des deux dépôts)

**Settings → Environments** : créer `recette` et `production`.

- `production` : cocher **Required reviewers** (vous-même) et limiter les branches de déploiement à `main`.
- `recette` : limiter à `develop`.

Dans chaque environnement, ajouter les **secrets** :

| Secret            | Valeur                   |
| ----------------- | ------------------------ |
| `SSH_HOST`        | adresse IP ou nom du VPS |
| `SSH_USER`        | `kinpay`                 |
| `SSH_PRIVATE_KEY` | clé privée de l'étape 4  |
| `SSH_KNOWN_HOSTS` | sortie de `ssh-keyscan`  |

Variable facultative `SSH_PORT` si SSH n'écoute pas sur le port 22.

**Settings → Branches** : protéger `main` et `develop` (pull request obligatoire, statut « Lint et tests » requis).

## 6. Premier déploiement

1. Pousser `develop` sur les deux dépôts → GitHub Actions teste puis déploie en recette.
2. Créer les données de départ de la recette (une seule fois) :

   ```bash
   ssh kinpay@<ip-du-vps>
   cd ~/api/recette/current && set -a && . ../shared/.env && set +a && npx tsx prisma/seed.ts
   ```

3. Vérifier https://recette-kinpay.cd/admin/connexion.
4. Fusionner `develop` dans `main`, approuver le déploiement dans l'onglet **Actions**, puis lancer le seed de la production
   de la même façon (`~/api/prod/current`).

`seed:demo` (données fictives) ne doit jamais être lancé en production.

## Ce que fait un déploiement

**API** ([deploy/deploy-api.sh](../deploy/deploy-api.sh)) : copie de la version dans `releases/<date>-<commit>`,
`npm ci --omit=dev`, `prisma migrate deploy`, bascule du lien `current`, redémarrage PM2, contrôle de santé
(`/api/health`). En cas d'échec du contrôle, retour automatique à la version précédente.

**Front** : copie de `dist/web/browser` dans `releases/<date>-<commit>` puis bascule du lien `current`.

Les 5 dernières versions sont conservées.

> Les migrations doivent rester compatibles avec la version précédente du code : le retour automatique
> revient au code précédent, pas au schéma de base précédent.

## Exploitation

```bash
ssh kinpay@<ip-du-vps>
pm2 status                                    # état des deux API
pm2 logs kinpay-api-prod --lines 100          # journaux
ls -1t ~/api/prod/releases                    # versions disponibles

# Revenir manuellement à une version précédente de l'API
ln -sfn ~/api/prod/releases/<version> ~/api/prod/current && pm2 reload kinpay-api-prod
# … ou du front
ln -sfn ~/web/prod/releases/<version> ~/web/prod/current
```

## Sauvegardes (à planifier)

À sauvegarder chaque jour, hors du VPS : les bases `kinpay_prod` et `kinpay_recette`
(`mysqldump --single-transaction --routines --triggers`), les dossiers `/var/lib/kinpay/*/storage`
et les fichiers `/srv/kinpay/api/*/shared/.env`.
