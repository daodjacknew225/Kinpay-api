#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Préparation d'un site ISPConfig pour KinPay — à lancer UNE FOIS par environnement, en root :
#
#   bash setup-site.sh recette      # recette.kinpay.cd  (API sur le port 3101)
#   bash setup-site.sh prod         # admin.kinpay.cd    (API sur le port 3100)
#
# Prérequis, créés dans ISPConfig (voir docs/DEPLOIEMENT.md) :
#   - le site web (SSL + Let's Encrypt, PHP désactivé) ;
#   - la base de données MariaDB et son utilisateur, rattachés au site.
#
# Le script crée les dossiers privés de l'API, du front et des documents KYC,
# génère le fichier .env (secrets aléatoires), vérifie l'accès à la base,
# configure le redémarrage automatique de PM2 et affiche les directives Apache à coller dans ISPConfig.
# Il ne remplace jamais un .env existant.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

ENV_NAME="${1:-}"
case "$ENV_NAME" in
  recette) DOMAIN="recette.kinpay.cd"; PORT=3101; APP_ENV="recette" ;;
  prod) DOMAIN="admin.kinpay.cd"; PORT=3100; APP_ENV="production" ;;
  *) echo "Usage : bash setup-site.sh recette|prod" >&2; exit 1 ;;
esac

[ "$(id -u)" -eq 0 ] || { echo "À lancer en root." >&2; exit 1; }
[ -L "/var/www/$DOMAIN" ] || [ -d "/var/www/$DOMAIN" ] || { echo "Site /var/www/$DOMAIN introuvable : créez-le d'abord dans ISPConfig." >&2; exit 1; }

SITE="$(readlink -f "/var/www/$DOMAIN")"
OWNER="$(stat -c %U "$SITE/web")"
GROUP="$(stat -c %G "$SITE/web")"
PRIVATE="$SITE/private"
API="$PRIVATE/api"
ENV_FILE="$API/shared/.env"

rand() { openssl rand -base64 "$1" | tr -d '\n=' | tr '+/' '-_'; }

echo "▶ Site $DOMAIN : $SITE (utilisateur $OWNER, groupe $GROUP)"

echo "▶ Dossiers"
install -d -m 750 -o "$OWNER" -g "$GROUP" "$PRIVATE" "$API" "$API/releases" "$API/shared" "$API/shared/logs" \
  "$PRIVATE/front" "$PRIVATE/front/releases"
install -d -m 700 -o "$OWNER" -g "$GROUP" "$PRIVATE/storage"

if [ -f "$ENV_FILE" ]; then
  echo "• $ENV_FILE existe déjà : inchangé"
else
  echo "▶ Base de données (créée dans ISPConfig → Sites → Databases)"
  read -r -p "  Nom de la base     : " DB_NAME
  read -r -p "  Utilisateur        : " DB_USER
  read -r -s -p "  Mot de passe       : " DB_PASSWORD; echo
  if ! MYSQL_PWD="$DB_PASSWORD" mariadb -h 127.0.0.1 -u "$DB_USER" "$DB_NAME" -e "SELECT 1" >/dev/null 2>&1; then
    echo "✖ Connexion impossible avec ces identifiants. Vérifiez-les dans ISPConfig puis relancez." >&2
    exit 1
  fi
  echo "  ✔ connexion à la base réussie"
  DB_PASSWORD_URL="$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$DB_PASSWORD")"

  umask 077
  cat > "$ENV_FILE" <<EOF
# KinPay API — $ENV_NAME ($DOMAIN). Créé par setup-site.sh : ne jamais committer ce fichier.
NODE_ENV=production
APP_ENV=$APP_ENV
LOG_LEVEL=info
DATABASE_URL=mysql://$DB_USER:$DB_PASSWORD_URL@127.0.0.1:3306/$DB_NAME
WEB_ORIGIN=https://$DOMAIN
JWT_ACCESS_SECRET=$(rand 48)
JWT_ACCESS_TTL_SECONDS=900
REFRESH_TOKEN_TTL_DAYS=7
COOKIE_SECURE=true
AUTH_RATE_LIMIT_MAX=20
TRUST_PROXY=1
KYC_ENCRYPTION_KEY=$(openssl rand -base64 32)
STORAGE_DIR=$PRIVATE/storage
FILE_URL_SECRET=$(rand 48)
FILE_URL_TTL_SECONDS=300
# E-mails par Resend : remplacer SMTP_PASSWORD par la clé API Resend
SMTP_HOST=smtp.resend.com
SMTP_PORT=465
SMTP_USER=resend
SMTP_PASSWORD=A_RENSEIGNER
SMTP_FROM="KinPay Cash <no-reply@kinpay.cd>"
# Super Admin initial (npm run db:seed) — à renseigner avant le premier seed
SEED_ADMIN_FIRSTNAME=A_RENSEIGNER
SEED_ADMIN_LASTNAME=A_RENSEIGNER
SEED_ADMIN_EMAIL=A_RENSEIGNER
SEED_ADMIN_PASSWORD=A_RENSEIGNER
EOF
  chown "$OWNER:$GROUP" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "  ✔ $ENV_FILE créé (secrets générés)"
fi

echo "▶ Redémarrage automatique de PM2 pour $OWNER"
# Le dossier racine du site appartient à root : l'état de PM2 est rangé dans private/.pm2
env PATH="$PATH:/usr/bin" pm2 startup systemd -u "$OWNER" --hp "$PRIVATE" >/dev/null
systemctl daemon-reload
systemctl enable "pm2-$OWNER" >/dev/null 2>&1 || true
echo "  ✔ service pm2-$OWNER"

cat <<EOF

✔ Site $DOMAIN prêt pour les déploiements.

À faire maintenant :
  1. Compléter SMTP_PASSWORD et SEED_ADMIN_* :   nano $ENV_FILE
  2. Dans ISPConfig → Sites → $DOMAIN → Options → « Apache Directives », coller :

──────────────── début ────────────────
# Redirection HTTP → HTTPS (sauf la validation Let's Encrypt, qui passe en HTTP)
RewriteEngine On
RewriteCond %{HTTPS} !=on
RewriteCond %{REQUEST_URI} !^/\.well-known/acme-challenge/
RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [R=301,L]

# KinPay — relais de l'API (PM2, port $PORT) et application Angular
ProxyRequests Off
ProxyPreserveHost On
ProxyPass /api/ http://127.0.0.1:$PORT/api/ retry=0 timeout=60
ProxyPassReverse /api/ http://127.0.0.1:$PORT/api/
RequestHeader set X-Forwarded-Proto "https"

# Routage côté client : les URL de l'application renvoient index.html
FallbackResource /index.html
# Chemin tel que déclaré par ISPConfig (lien /var/www/<domaine>), pas le chemin réel
<Directory /var/www/$DOMAIN/web>
  Options -Indexes
</Directory>

Header always set X-Content-Type-Options "nosniff"
Header always set X-Frame-Options "DENY"
Header always set Referrer-Policy "strict-origin-when-cross-origin"
Header always set Permissions-Policy "camera=(), microphone=(), geolocation=()"
Header always set Strict-Transport-Security "max-age=31536000"
Header always set X-Robots-Tag "noindex, nofollow"
Header always set Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"

<FilesMatch "\.(js|css|woff2?|ico|svg|png|jpg|webp)$">
  Header set Cache-Control "public, max-age=31536000, immutable"
</FilesMatch>
<Files "index.html">
  Header set Cache-Control "no-cache"
</Files>
──────────────── fin ────────────────
EOF
