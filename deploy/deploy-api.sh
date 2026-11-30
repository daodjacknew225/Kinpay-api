#!/usr/bin/env bash
# Déploiement d'une version de l'API sur le VPS. Lancé par GitHub Actions, en SSH,
# avec l'utilisateur SSH du site ISPConfig de l'environnement.
#   deploy-api.sh <recette|prod> <identifiant-de-version>
# La version a déjà été copiée dans /var/www/<domaine>/private/api/releases/<identifiant>.
set -euo pipefail

ENV_NAME="${1:?environnement attendu : recette ou prod}"
RELEASE="${2:?identifiant de version attendu}"
case "$ENV_NAME" in
  recette) DOMAIN="recette.kinpay.cd"; PORT=3101 ;;
  prod) DOMAIN="admin.kinpay.cd"; PORT=3100 ;;
  *) echo "Environnement inconnu : $ENV_NAME" >&2; exit 1 ;;
esac

SITE="$(readlink -f "/var/www/$DOMAIN")"
BASE="$SITE/private/api"
DIR="$BASE/releases/$RELEASE"
APP="kinpay-api-$ENV_NAME"
PREVIOUS="$(readlink -f "$BASE/current" 2>/dev/null || true)"
# Même PM2 que le service systemd pm2-<utilisateur> créé par setup-site.sh (le dossier du site appartient à root)
export PM2_HOME="$SITE/private/.pm2"

echo "▶ Déploiement de $RELEASE sur $ENV_NAME ($DOMAIN)"
cd "$DIR"

echo "▶ Dépendances de production"
npm ci --omit=dev --no-audit --no-fund

echo "▶ Client Prisma et migrations"
set -a
# shellcheck disable=SC1091
. "$BASE/shared/.env"
set +a
npx prisma generate
npx prisma migrate deploy

echo "▶ Bascule vers la nouvelle version"
ln -sfn "$DIR" "$BASE/current"
mkdir -p "$BASE/shared/logs"
pm2 startOrReload "$DIR/deploy/ecosystem.config.cjs" --only "$APP" --update-env

echo "▶ Vérification de santé"
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null; then
    pm2 save >/dev/null
    echo "✔ $APP répond sur le port $PORT"
    # On garde les 5 dernières versions pour pouvoir revenir en arrière.
    ls -1dt "$BASE"/releases/* | tail -n +6 | xargs -r rm -rf
    exit 0
  fi
  sleep 2
done

echo "✖ L'API ne répond pas : retour à la version précédente" >&2
if [ -n "$PREVIOUS" ] && [ -d "$PREVIOUS" ]; then
  ln -sfn "$PREVIOUS" "$BASE/current"
  pm2 startOrReload "$PREVIOUS/deploy/ecosystem.config.cjs" --only "$APP" --update-env
fi
pm2 logs "$APP" --lines 50 --nostream || true
exit 1
