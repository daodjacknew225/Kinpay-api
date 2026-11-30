#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Installation initiale du VPS KinPay (Ubuntu 22.04 / 24.04), à lancer UNE FOIS en root :
#
#   sudo LETSENCRYPT_EMAIL=vous@exemple.com bash provision-vps.sh
#
# Installe nginx, MySQL, Node.js 20, PM2 et certbot ; crée l'utilisateur « kinpay »,
# les dossiers, les bases et utilisateurs MySQL des deux environnements, leurs fichiers .env
# (secrets générés aléatoirement) et les sites nginx. Le script peut être relancé :
# il ne remplace ni les bases, ni les fichiers .env existants.
# Voir docs/DEPLOIEMENT.md.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

DOMAIN_RECETTE="${DOMAIN_RECETTE:-recette-kinpay.cd}"
DOMAIN_PROD="${DOMAIN_PROD:-prod-kinpay.cd}"
LETSENCRYPT_EMAIL="${LETSENCRYPT_EMAIL:-}"
DEPLOY_USER="kinpay"
HOME_DIR="/srv/kinpay"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

[ "$(id -u)" -eq 0 ] || { echo "À lancer en root (sudo)." >&2; exit 1; }
[ -f "$SCRIPT_DIR/nginx-site.conf.template" ] || { echo "nginx-site.conf.template introuvable à côté du script." >&2; exit 1; }

rand() { openssl rand -base64 "$1" | tr -d '\n=' | tr '+/' '-_'; }

echo "▶ Paquets système"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl gnupg rsync ufw nginx mysql-server certbot python3-certbot-nginx

if ! command -v node >/dev/null || ! node -v | grep -q '^v20\.'; then
  echo "▶ Node.js 20 (NodeSource)"
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
npm install -g pm2@latest

echo "▶ Configuration MySQL"
cat > /etc/mysql/mysql.conf.d/kinpay.cnf <<'EOF'
[mysqld]
# Nécessaire pour que les migrations créent les triggers du journal d'audit
log_bin_trust_function_creators = 1
character-set-server = utf8mb4
collation-server = utf8mb4_0900_ai_ci
default-time-zone = '+00:00'
bind-address = 127.0.0.1
EOF
systemctl restart mysql

echo "▶ Utilisateur de déploiement « $DEPLOY_USER »"
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  useradd --create-home --home-dir "$HOME_DIR" --shell /bin/bash "$DEPLOY_USER"
fi
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$HOME_DIR/.ssh"
touch "$HOME_DIR/.ssh/authorized_keys"
chown "$DEPLOY_USER:$DEPLOY_USER" "$HOME_DIR/.ssh/authorized_keys"
chmod 600 "$HOME_DIR/.ssh/authorized_keys"
chmod 755 "$HOME_DIR"

setup_env() {
  local env_name="$1" domain="$2" app_env="$3"
  local db="kinpay_${env_name}" db_user="kp_${env_name}"
  local api="$HOME_DIR/api/$env_name" web="$HOME_DIR/web/$env_name"
  local storage="/var/lib/kinpay/$env_name/storage"

  echo "▶ Environnement $env_name ($domain)"
  install -d -m 755 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$HOME_DIR/api" "$HOME_DIR/web" "$api" "$api/releases" "$web" "$web/releases"
  install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$api/shared" "$api/shared/logs"
  install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "/var/lib/kinpay/$env_name" "$storage"

  if [ ! -f "$api/shared/.env" ]; then
    local db_password
    db_password="$(rand 24)"
    mysql <<SQL
CREATE DATABASE IF NOT EXISTS \`$db\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS '$db_user'@'localhost' IDENTIFIED BY '$db_password';
ALTER USER '$db_user'@'localhost' IDENTIFIED BY '$db_password';
GRANT ALL PRIVILEGES ON \`$db\`.* TO '$db_user'@'localhost';
FLUSH PRIVILEGES;
SQL
    cat > "$api/shared/.env" <<EOF
# KinPay API — $env_name ($domain). Fichier créé par provision-vps.sh : ne pas committer.
NODE_ENV=production
APP_ENV=$app_env
LOG_LEVEL=info
DATABASE_URL=mysql://$db_user:$db_password@127.0.0.1:3306/$db
WEB_ORIGIN=https://$domain
JWT_ACCESS_SECRET=$(rand 48)
JWT_ACCESS_TTL_SECONDS=900
REFRESH_TOKEN_TTL_DAYS=7
COOKIE_SECURE=true
AUTH_RATE_LIMIT_MAX=20
TRUST_PROXY=1
KYC_ENCRYPTION_KEY=$(openssl rand -base64 32)
STORAGE_DIR=$storage
FILE_URL_SECRET=$(rand 48)
FILE_URL_TTL_SECONDS=300
# Resend : remplacer SMTP_PASSWORD par la clé API Resend et vérifier le domaine $domain dans Resend
SMTP_HOST=smtp.resend.com
SMTP_PORT=465
SMTP_USER=resend
SMTP_PASSWORD=A_RENSEIGNER
SMTP_FROM="KinPay <no-reply@$domain>"
# Super Admin initial (npm run db:seed) : à renseigner avant le premier seed
SEED_ADMIN_FIRSTNAME=A_RENSEIGNER
SEED_ADMIN_LASTNAME=A_RENSEIGNER
SEED_ADMIN_EMAIL=A_RENSEIGNER
SEED_ADMIN_PASSWORD=A_RENSEIGNER
EOF
    chown "$DEPLOY_USER:$DEPLOY_USER" "$api/shared/.env"
    chmod 600 "$api/shared/.env"
    echo "  ✔ base $db, utilisateur $db_user et $api/shared/.env créés"
  else
    echo "  • $api/shared/.env existe déjà : inchangé"
  fi

  # Page d'attente tant que le premier déploiement du front n'a pas eu lieu
  if [ ! -e "$web/current" ]; then
    install -d -m 755 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$web/releases/initial"
    echo "<!doctype html><meta charset=utf-8><title>KinPay</title><p>KinPay — déploiement en attente.</p>" > "$web/releases/initial/index.html"
    chown -R "$DEPLOY_USER:$DEPLOY_USER" "$web/releases/initial"
    ln -sfn "$web/releases/initial" "$web/current"
  fi

  local port extra=""
  if [ "$env_name" = "prod" ]; then port=3000; else port=3001; extra='  add_header X-Robots-Tag "noindex, nofollow" always;'; fi
  sed -e "s|__DOMAIN__|$domain|g" -e "s|__ENV__|$env_name|g" -e "s|__PORT__|$port|g" -e "s|__EXTRA_HEADERS__|$extra|" \
    "$SCRIPT_DIR/nginx-site.conf.template" > "/etc/nginx/sites-available/kinpay-$env_name.conf"
  ln -sfn "/etc/nginx/sites-available/kinpay-$env_name.conf" "/etc/nginx/sites-enabled/kinpay-$env_name.conf"
}

setup_env recette "$DOMAIN_RECETTE" recette
setup_env prod "$DOMAIN_PROD" production

rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx

echo "▶ Pare-feu"
ufw allow OpenSSH
ufw allow 'Nginx Full'
ufw --force enable

echo "▶ Démarrage automatique de PM2"
env PATH="$PATH:/usr/bin" pm2 startup systemd -u "$DEPLOY_USER" --hp "$HOME_DIR" >/dev/null

if [ -n "$LETSENCRYPT_EMAIL" ]; then
  echo "▶ Certificats HTTPS (les domaines doivent déjà pointer vers ce serveur)"
  certbot --nginx --non-interactive --agree-tos --redirect -m "$LETSENCRYPT_EMAIL" -d "$DOMAIN_RECETTE" -d "$DOMAIN_PROD" \
    || echo "⚠ certbot a échoué : vérifiez les DNS puis relancez « certbot --nginx -d $DOMAIN_RECETTE -d $DOMAIN_PROD »."
else
  echo "⚠ LETSENCRYPT_EMAIL non fourni : HTTPS non configuré. Lancez ensuite : certbot --nginx -d $DOMAIN_RECETTE -d $DOMAIN_PROD"
fi

cat <<EOF

✔ VPS prêt. Étapes suivantes (docs/DEPLOIEMENT.md) :
  1. Ajouter la clé publique de déploiement GitHub dans $HOME_DIR/.ssh/authorized_keys
  2. Compléter SMTP_PASSWORD et SEED_ADMIN_* dans :
       $HOME_DIR/api/recette/shared/.env
       $HOME_DIR/api/prod/shared/.env
  3. Pousser sur develop (recette) puis main (production) : GitHub Actions déploie.
  4. Après le premier déploiement de l'API, créer les données de départ :
       sudo -iu $DEPLOY_USER bash -c 'cd ~/api/recette/current && set -a && . ../shared/.env && set +a && npx tsx prisma/seed.ts'
EOF
