# KinPay — API (console d'administration, phase 1)

API du portefeuille mobile congolais KinPay (CDF et USD) : Node.js 20, Express 5, Prisma, **MariaDB 11.8** (compatible MySQL).
Le front Angular est dans un dépôt séparé : [Kinpay-front](https://github.com/daodjacknew225/Kinpay-front).

- Cahier des charges : [docs/SPECS.md](docs/SPECS.md)
- Décisions (prévalent sur le cahier des charges) : [docs/DECISIONS.md](docs/DECISIONS.md)
- Contrat d'API (OpenAPI 3) : [docs/openapi.yaml](docs/openapi.yaml) — le front en génère ses types
- Hébergement et CI/CD : [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md)

## Démarrer en local

Prérequis : Node.js ≥ 20.19, Docker Desktop (uniquement pour MariaDB et Mailpit en local).

```bash
cp .env.example .env      # puis remplacer chaque « change-me »
npm install
docker compose up -d      # MariaDB 11.8 (port 3306) + Mailpit (http://localhost:8025)
npm run db:migrate        # crée les tables, les triggers d'audit et les contraintes
npm run db:seed           # rôles, permissions, devises, modules, Super Admin initial
npm run seed:demo         # facultatif, jamais en production : un administrateur par rôle
npm run dev               # http://localhost:3000/api/health
```

Puis lancer le front (`npm start` dans Kinpay-front) : http://localhost:4200/admin/connexion.
Première connexion avec `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` : le changement de mot de passe est obligatoire.

## Commandes

| Commande                 | Rôle                                                                     |
| ------------------------ | ------------------------------------------------------------------------ |
| `npm run dev`            | API avec rechargement à chaud                                            |
| `npm run lint`           | Types TypeScript, ESLint, Prettier                                       |
| `npm test`               | Tests Jest + Supertest sur la base `kinpay_test` (MariaDB doit tourner)  |
| `npm run build`          | Compilation dans `dist/`                                                 |
| `npm run db:migrate`     | Applique les migrations                                                  |
| `npm run db:migrate:dev` | Crée une nouvelle migration après modification de `prisma/schema.prisma` |
| `npm run db:seed`        | Données de départ (idempotent)                                           |
| `npm run seed:demo`      | Données fictives (refusé si `NODE_ENV=production`)                       |
| `npm run db:studio`      | Explorer la base (Prisma Studio)                                         |

## Variables d'environnement

Toutes sont décrites dans [.env.example](.env.example) ; aucun secret n'est dans le code.

| Variable                                                                | Rôle                                                        |
| ----------------------------------------------------------------------- | ----------------------------------------------------------- |
| `DATABASE_URL`, `DATABASE_URL_TEST`                                     | Base MariaDB de l'environnement et base des tests           |
| `MYSQL_*`                                                               | Conteneur MariaDB local (docker-compose.yml)                |
| `WEB_ORIGIN`                                                            | Origine du front (CORS, liens des e-mails)                  |
| `JWT_ACCESS_SECRET`, `JWT_ACCESS_TTL_SECONDS`, `REFRESH_TOKEN_TTL_DAYS` | Sessions (15 min / 7 jours)                                 |
| `COOKIE_SECURE`, `AUTH_RATE_LIMIT_MAX`, `TRUST_PROXY`                   | Cookies, limitation de débit, proxy Apache                  |
| `KYC_ENCRYPTION_KEY`                                                    | Clé AES-256-GCM des numéros de pièce                        |
| `STORAGE_DIR`, `FILE_URL_SECRET`, `FILE_URL_TTL_SECONDS`                | Dossier privé des documents KYC et liens signés (5 min)     |
| `SMTP_*`                                                                | E-mails : Mailpit en local, Resend en recette et production |
| `SEED_ADMIN_*`, `SEED_DEMO_PASSWORD`                                    | Comptes créés par les seeds                                 |

## Structure

```
prisma/        schéma MariaDB/MySQL, migrations (+ triggers d'audit, contraintes CHECK), seeds
src/
  config/      variables d'environnement validées par Zod
  domain/      énumérations, permissions, erreurs, formatage, schémas Zod
  lib/         prisma, crypto (Argon2id, AES-GCM), e-mails, stockage privé, CSV
  middlewares/ authenticate, requirePermission, CSRF, limitation de débit, erreurs
  modules/     auth, roles, admins, audit, files, public — routes → contrôleurs → services → dépôts
test/          Jest + Supertest
deploy/        préparation d'un site ISPConfig, configuration PM2, script de déploiement
.github/       CI/CD (GitHub Actions)
```

## Branches et environnements

| Branche   | Environnement                        | Déploiement                    |
| --------- | ------------------------------------ | ------------------------------ |
| `develop` | Recette — https://recette.kinpay.cd  | automatique après lint + tests |
| `main`    | Production — https://admin.kinpay.cd | après approbation dans GitHub  |

Chaque pull request lance le lint et les tests. Détails : [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md).
